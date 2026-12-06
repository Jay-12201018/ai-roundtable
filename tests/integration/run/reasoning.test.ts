// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { createPublicMessagesBuilder } from '../../../src/main/context/wirePublicContext';
import { HostService } from '../../../src/main/host/HostService';
import { MockProvider } from '../../../src/main/providers/mock/MockProvider';
import { RunService } from '../../../src/main/services/RunService';
import type { NormalizedChunk, StreamChatInput } from '../../../src/main/providers/types';
import type { RunEvent } from '../../../src/shared/types/run';

class ReasoningProvider extends MockProvider {
  readonly inputs: StreamChatInput[] = [];
  constructor(
    private readonly handler: (input: StreamChatInput, index: number) => AsyncIterable<NormalizedChunk>,
  ) {
    super();
  }
  override async *streamChat(input: StreamChatInput) {
    const index = this.inputs.length;
    this.inputs.push(input);
    yield* this.handler(input, index);
  }
}

function setup(
  handler: (input: StreamChatInput, index: number) => AsyncIterable<NormalizedChunk>,
) {
  const db = new Database(':memory:');
  db.initialize();
  const provider = new ReasoningProvider(handler);
  const service = new RunService(db, provider, createPublicMessagesBuilder());
  const host = new HostService(db, service);
  const roomId = service.createDemoRoom('D181 reasoning');
  return { db, provider, service, host, roomId };
}

describe('D181 RunService reasoning streaming, persistence, and public-context boundary', () => {
  it('streams reasoning_summary_delta, throttles persistence, preserves reasoning on reload, and keeps public context + summaries + artifacts clean', async () => {
    const longThoughtPart1 = '思考片段一：'.repeat(40); // 240 chars
    const longThoughtPart2 = '思考片段二：'.repeat(80); // 480 chars (crosses 400-char threshold)
    const thoughtTail = '最终思考收尾。';
    const seenReasons: string[] = [];
    let midRunDbReasoning: string | undefined;

    const { db, provider, service, roomId } = setup(async function* (input, index) {
      yield { type: 'start', requestId: input.requestId };
      if (index === 0) {
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: longThoughtPart1 };
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: longThoughtPart2 };
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: thoughtTail };
        yield { type: 'text_delta', requestId: input.requestId, text: '第一条公开回复。' };
      } else if (index === 1) {
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: '第二位成员的私有推演' };
        yield { type: 'text_delta', requestId: input.requestId, text: '第二条公开回复。' };
      } else if (input.agentRole === 'summary') {
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: '摘要思考不应进入摘要正文' };
        yield { type: 'text_delta', requestId: input.requestId, text: '公开讨论摘要。' };
      } else {
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: '产物思考不应进入产物JSON' };
        yield {
          type: 'text_delta',
          requestId: input.requestId,
          text: JSON.stringify({
            title: 'D181 会议纪要',
            summary: '确认边界安全',
            participants: ['起草者', '审查者'],
            conclusions: [{ text: '确认达成结论', sources: [1] }],
            decisions: [],
            openIssues: [],
          }),
        };
      }
      yield { type: 'finish', requestId: input.requestId, reason: 'stop' };
    });

    const spyUpdateReasoning = vi.spyOn(db, 'updateMessageReasoning');
    const off = service.onEvent((event: RunEvent) => {
      if (event.type === 'reasoning_summary_delta') {
        seenReasons.push(event.payload.text);
        const snap = service.getSnapshot(event.runId);
        const msg = snap.messages.find(m => m.id === event.payload.messageId);
        if (event.payload.text === longThoughtPart2) {
          midRunDbReasoning = msg?.reasoning;
        }
      }
    });

    try {
      const run = await service.start({ roomId, task: '验证思考持久化与边界', maxTurns: 2, workflowSnapshot: {} });
      await service.waitForIdle(run.runId);

      // Throttled mid-stream persistence happened without rewriting on every tiny chunk.
      expect(midRunDbReasoning).toBe(longThoughtPart1 + longThoughtPart2);
      // Wait for full reasoning persisted on transition/completion.
      const snapshot = service.getSnapshot(run.runId);
      const firstExpectedReasoning = longThoughtPart1 + longThoughtPart2 + thoughtTail;
      expect(snapshot.messages[0]).toMatchObject({
        content: '第一条公开回复。',
        reasoning: firstExpectedReasoning,
      });
      expect(snapshot.messages[1]).toMatchObject({
        content: '第二条公开回复。',
        reasoning: '第二位成员的私有推演',
      });
      // Throttled calls for message 0: first chunk + >=400 chunk + final tail on text_delta = 3 writes (not every delta).
      expect(spyUpdateReasoning).toHaveBeenCalledWith(snapshot.messages[0].id, firstExpectedReasoning);
      expect(seenReasons).toEqual([longThoughtPart1, longThoughtPart2, thoughtTail, '第二位成员的私有推演']);

      // Verify fresh DB reload (subscribe from cursor 0) carries persisted reasoning.
      const replayed = service.subscribe(run.runId, 0);
      expect(replayed.snapshot.messages[0].reasoning).toBe(firstExpectedReasoning);
      expect(replayed.snapshot.messages[1].reasoning).toBe('第二位成员的私有推演');

      // Boundary: second member's prompt never received first member's reasoning.
      const secondMemberPrompt = JSON.stringify(provider.inputs[1].messages);
      expect(secondMemberPrompt).toContain('第一条公开回复。');
      expect(secondMemberPrompt).not.toContain('思考片段一');
      expect(secondMemberPrompt).not.toContain('最终思考收尾');

      // Summary generation ignores reasoning_summary_delta and excludes prior reasoning from context.
      const agents = db.listAgents(roomId);
      const sumRes = service.generateSummary({
        runId: run.runId,
        agentId: agents[2].id,
        throughSlotId: snapshot.versions![1].slotId,
        clientRequestId: randomUUID(),
      });
      await service.waitForIdle(run.runId);
      const afterSum = service.getSnapshot(run.runId);
      const sumMsg = afterSum.messages.find(m => m.id === sumRes.messageId)!;
      expect(sumMsg.content).toBe('公开讨论摘要。');
      expect(sumMsg.reasoning).toBeUndefined();
      expect(JSON.stringify(provider.inputs[2].messages)).not.toContain('思考片段一');
      expect(JSON.stringify(provider.inputs[2].messages)).not.toContain('第二位成员的私有推演');

      // Artifact generation ignores reasoning_summary_delta and excludes prior reasoning from context.
      const artRes = service.generateArtifact({
        runId: run.runId,
        agentId: agents[2].id,
        kind: 'minutes',
        clientRequestId: randomUUID(),
      });
      await service.waitForIdle(run.runId);
      const artifact = db.listArtifacts(run.runId).find(item => item.id === artRes.artifactId)!;
      expect(artifact.versions[0].validation).toBe('valid');
      expect(JSON.stringify(artifact.versions[0])).not.toContain('产物思考不应进入产物JSON');
      expect(JSON.stringify(provider.inputs[3].messages)).not.toContain('思考片段一');
      expect(JSON.stringify(provider.inputs[3].messages)).not.toContain('第二位成员的私有推演');
    } finally {
      off();
      await service.shutdown();
      db.close();
    }
  });

  it('persists partial reasoning when stopped mid-thinking, when truncated by output limit, and during message regeneration', async () => {
    let releaseAbort!: () => void;
    let mode: 'abort' | 'length' | 'regen' = 'abort';
    const { db, service, host, roomId } = setup(async function* (input) {
      yield { type: 'start', requestId: input.requestId };
      if (mode === 'abort') {
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: '正在推演第一步，' };
        await new Promise<void>(resolve => { releaseAbort = resolve; });
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: '尚未完成的部分' };
        return;
      }
      if (mode === 'length') {
        yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: '额度耗尽前的思考步骤' };
        yield { type: 'finish', requestId: input.requestId, reason: 'length' };
        return;
      }
      yield { type: 'reasoning_summary_delta', requestId: input.requestId, text: '重生成版本的新思考' };
      yield { type: 'text_delta', requestId: input.requestId, text: '重生成后的正文' };
      yield { type: 'finish', requestId: input.requestId, reason: 'stop' };
    });

    try {
      // 1. Stop during thinking before any text_delta.
      let sawThinking = false;
      const off = service.onEvent(e => {
        if (e.type === 'reasoning_summary_delta') sawThinking = true;
      });
      const abortedRun = await service.start({ roomId, task: '中止思考测试', maxTurns: 1, workflowSnapshot: {} });
      await vi.waitFor(() => expect(sawThinking).toBe(true));
      const stopPromise = service.stop(abortedRun.runId);
      releaseAbort?.();
      await stopPromise;
      off();

      const abortedSnap = service.getSnapshot(abortedRun.runId);
      expect(abortedSnap.status).toBe('cancelled');
      expect(abortedSnap.messages[0]).toMatchObject({
        status: 'aborted',
        content: '',
        reasoning: '正在推演第一步，',
      });

      // 2. Truncated at length with no text output, then regenerated into a new version with its own reasoning.
      mode = 'length';
      const truncRun = await service.start({ roomId, task: '思考耗尽额度与重生成测试', maxTurns: 1, workflowSnapshot: {} });
      await service.waitForIdle(truncRun.runId);
      const truncSnap = service.getSnapshot(truncRun.runId);
      const originalMsg = truncSnap.messages[0];
      expect(originalMsg).toMatchObject({
        status: 'completed',
        content: '',
        reasoning: '额度耗尽前的思考步骤',
      });

      mode = 'regen';
      await host.command({ runId: truncRun.runId, kind: 'regenerateMessage', messageId: originalMsg.id, clientRequestId: randomUUID() });
      await service.waitForIdle(truncRun.runId);
      const regenSnap = service.getSnapshot(truncRun.runId);
      expect(regenSnap.messages).toHaveLength(2);
      expect(regenSnap.messages[0].reasoning).toBe('额度耗尽前的思考步骤');
      expect(regenSnap.messages[1]).toMatchObject({
        status: 'completed',
        content: '重生成后的正文',
        reasoning: '重生成版本的新思考',
      });
    } finally {
      await service.shutdown();
      db.close();
    }
  });
});
