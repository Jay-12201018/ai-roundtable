// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { createPublicMessagesBuilder } from '../../../src/main/context/wirePublicContext';
import { DiscussionExportService } from '../../../src/main/export/DiscussionExportService';
import { HostService } from '../../../src/main/host/HostService';
import { MockProvider } from '../../../src/main/providers/mock/MockProvider';
import { ProviderRegistry } from '../../../src/main/providers/ProviderRegistry';
import { KeyService } from '../../../src/main/security/KeyService';
import { RunService } from '../../../src/main/services/RunService';
import { SCENARIO_PRESETS } from '../../../src/shared/scenarios';
import { groupChatWorkflowSnapshot } from '../../../src/shared/schemas/groupChat';
import type { NormalizedChunk, StreamChatInput } from '../../../src/main/providers/types';
import type { MemberSnapshot } from '../../../src/shared/schemas/persistence';
import { mockModelBudget } from '../../../src/main/providers/mock/tokenBudget';

class SpyProvider extends MockProvider {
  readonly inputs: StreamChatInput[] = [];
  constructor(
    private readonly handler?: (input: StreamChatInput, index: number) => AsyncIterable<NormalizedChunk>,
  ) {
    super();
  }
  override async *streamChat(input: StreamChatInput) {
    const index = this.inputs.length;
    this.inputs.push(input);
    if (this.handler) {
      yield* this.handler(input, index);
      return;
    }
    yield* super.streamChat(input);
  }
}

async function createEnv(handler?: (input: StreamChatInput, index: number) => AsyncIterable<NormalizedChunk>) {
  const db = new Database(':memory:');
  await db.initialize();
  db.createProvider({
    id: 'mock',
    name: '演示',
    kind: 'mock',
    baseUrl: null,
    enabled: true,
    isDefault: true,
    defaultModelId: 'mock',
    customModels: [{ id: 'mock', name: 'Mock' }],
  });
  const provider = new SpyProvider(handler);
  const service = new RunService(
    db,
    provider,
    createPublicMessagesBuilder((modelId) => modelId === 'mock' ? mockModelBudget : {
      contextWindowTokens: 64_000,
      maxOutputTokens: 8192,
      counter: mockModelBudget.counter,
      imageSupport: 'yes',
    }),
  );
  const host = new HostService(db, service);
  const exporter = new DiscussionExportService(db, service);
  return { db, provider, service, host, exporter };
}

describe('D185 RunService.forkRun & continuation after branch', () => {
  it('forks a standalone group-chat run from a host interjection, continues via interject, preserves #1..#N context, and leaves original untouched', async () => {
    const { db, provider, service, host, exporter } = await createEnv(async function* (input) {
      yield { type: 'start', requestId: input.requestId };
      if (input.agentRole?.startsWith('chat:')) {
        const who = /现在由你（成员「([^」]+)」/u.exec(JSON.stringify(input.messages.at(-1)))?.[1] ?? '成员';
        const hasQueuePrompt = JSON.stringify(input.messages).includes('如果改用消息队列去重');
        const hasNewDirPrompt = JSON.stringify(input.messages).includes('只考虑 Redis Lua 原子脚本方案');
        yield {
          type: 'text_delta',
          requestId: input.requestId,
          text: hasNewDirPrompt
            ? `${who}：Redis Lua 脚本可实现原子幂等校验。`
            : hasQueuePrompt
              ? `${who}：队列消费仍需要幂等表。`
              : `${who}：建议落库唯一键兜底。`,
        };
      } else {
        yield { type: 'text_delta', requestId: input.requestId, text: '回复。' };
      }
      yield { type: 'finish', requestId: input.requestId, reason: 'stop' };
    });

    try {
      const lineupBefore = db.listAgentConfigurations('roundtable-lineup');
      const preset = SCENARIO_PRESETS[0]!;
      const standalone = db.createStandalone(
        { defaultMode: 'group-chat', members: [...preset.members], fallbackModel: { providerId: 'mock', modelId: 'mock' } },
        randomUUID,
      );
      expect(db.listAgentConfigurations('roundtable-lineup')).toEqual(lineupBefore);

      const started = await service.start({
        roomId: standalone.id,
        task: '评审支付回调幂等方案',
        workflowSnapshot: { ...groupChatWorkflowSnapshot },
      });
      await service.waitForIdle(started.runId);

      // Host interjects; round 2 runs and produces host interjection + agent replies.
      await host.command({
        runId: started.runId,
        clientRequestId: randomUUID(),
        kind: 'interject',
        content: '如果改用消息队列去重呢？',
      });
      await service.waitForIdle(started.runId);

      const originalBefore = service.getSnapshot(started.runId);
      const hostMsgIndex = originalBefore.messages.findIndex(m => m.content === '如果改用消息队列去重呢？');
      expect(hostMsgIndex).toBeGreaterThan(0);
      const targetMessage = originalBefore.messages[hostMsgIndex]!;
      const expectedForkedNumber = hostMsgIndex + 1;

      const forked = service.forkRun({ runId: started.runId, messageId: targetMessage.id });
      expect(forked.roomKind).toBe('standalone');
      expect(forked.roomId).not.toBe(standalone.id);
      expect(forked.snapshot.messages).toHaveLength(expectedForkedNumber);
      expect(forked.snapshot.forkedFrom).toMatchObject({
        runId: started.runId,
        roomId: standalone.id,
        messageId: targetMessage.id,
        messageNumber: expectedForkedNumber,
      });
      expect(forked.snapshot.usage).toEqual([]);

      // Immediately continue the forked group-chat run via interject.
      const beforeInputs = provider.inputs.length;
      await host.command({
        runId: forked.runId,
        clientRequestId: randomUUID(),
        kind: 'interject',
        content: '@顾言 只考虑 Redis Lua 原子脚本方案，怎么落地？',
      });
      await service.waitForIdle(forked.runId);

      const forkedAfter = service.getSnapshot(forked.runId);
      expect(forkedAfter.status).toBe('completed');
      expect(forkedAfter.messages.length).toBeGreaterThan(expectedForkedNumber + 1);
      expect(forkedAfter.messages.at(-1)?.content).toContain('Redis Lua 脚本可实现原子幂等校验');

      // Verify buildPublicContext on the continued forked run inherited #1..#N and excluded post-fork messages (#N+1..).
      const newInputJson = JSON.stringify(provider.inputs[beforeInputs]!.messages);
      expect(newInputJson).toContain('建议落库唯一键兜底');
      expect(newInputJson).toContain('如果改用消息队列去重呢');
      expect(newInputJson).not.toContain('队列消费仍需要幂等表');

      // Verify Markdown export includes branch provenance.
      const exported = exporter.formatMarkdown({ runId: forked.runId });
      expect(exported.markdown).toContain('- 分支来源：分叉自');
      expect(exported.markdown).toContain(`第 #${expectedForkedNumber} 条`);

      // Original discussion remains completely unchanged.
      const originalAfter = service.getSnapshot(started.runId);
      expect(originalAfter.messages).toEqual(originalBefore.messages);
      expect(originalAfter.turns).toEqual(originalBefore.turns);
      expect(originalAfter.usage).toEqual(originalBefore.usage);
    } finally {
      db.close();
    }
  });

  it('forks a standalone strict-workflow run (with edited message) and continues immediately via continueDiscussion', async () => {
    const { db, provider, service, host } = await createEnv(async function* (input) {
      yield { type: 'start', requestId: input.requestId };
      yield { type: 'text_delta', requestId: input.requestId, text: `严谨回应 ${input.turnIndex}` };
      yield { type: 'finish', requestId: input.requestId, reason: 'stop' };
    });

    try {
      const preset = SCENARIO_PRESETS[2]!; // prd-polish (review-revision)
      const standalone = db.createStandalone(
        { defaultMode: preset.recommendedMode, members: [...preset.members], fallbackModel: { providerId: 'mock', modelId: 'mock' } },
        randomUUID,
      );
      const members = db.listAgentConfigurations(standalone.id);
      const drafter = members[0]!;
      const critic = members[1]!;
      const preview = service.previewWorkflow({
        roomId: standalone.id,
        config: {
          version: 1,
          templateId: 'two-model-dialogue',
          stages: [{ id: 's1', kind: 'dialogue', memberIds: [drafter.id, critic.id], rounds: 1 }],
          endCondition: { type: 'plan_complete' },
          limits: { maxTurns: 12, maxDurationMs: 600_000, outputTokenLimit: 4096 },
        },
      });
      const started = await service.start({
        roomId: standalone.id,
        task: '双人推演登录风控策略',
        workflowPreviewId: preview.previewId,
        workflowConfig: preview.snapshot.config,
      });
      await service.waitForIdle(started.runId);

      // Edit message #1 before forking at message #2.
      const snap = service.getSnapshot(started.runId);
      await host.command({
        runId: started.runId,
        clientRequestId: randomUUID(),
        kind: 'editMessage',
        messageId: snap.messages[0]!.id,
        content: '主持人修订后的第一条风控基准',
      });
      const editedSnap = service.getSnapshot(started.runId);

      const forked = service.forkRun({
        runId: started.runId,
        messageId: editedSnap.messages[1]!.id,
      });
      expect(forked.roomKind).toBe('standalone');
      expect(forked.snapshot.messages).toHaveLength(2);
      expect(forked.snapshot.messages[0]!.content).toBe('主持人修订后的第一条风控基准');
      expect(forked.snapshot.workflow).toBeDefined();

      // Edited message without attempt in fork cleanly rejects regenerateMessage rather than corrupting turn history.
      await expect(host.command({
        runId: forked.runId,
        clientRequestId: randomUUID(),
        kind: 'regenerateMessage',
        messageId: forked.snapshot.messages[0]!.id,
      })).rejects.toMatchObject({ code: 'invalid_state' });

      // Continue discussion immediately in strict mode.
      const beforeInputs = provider.inputs.length;
      const cont = service.continueDiscussion({
        runId: forked.runId,
        clientRequestId: randomUUID(),
        content: '请聚焦短信验证码轰炸场景继续评估',
      });
      expect(cont.agentIds).toHaveLength(2);
      await service.waitForIdle(forked.runId);

      const forkedAfter = service.getSnapshot(forked.runId);
      expect(forkedAfter.status).toBe('completed');
      expect(forkedAfter.messages.length).toBeGreaterThan(2);
      const promptJson = JSON.stringify(provider.inputs[beforeInputs]!.messages);
      expect(promptJson).toContain('主持人修订后的第一条风控基准');
      expect(promptJson).toContain('请聚焦短信验证码轰炸场景继续评估');

      // Second-generation fork (fork from a fork) also validates ancestor workflow roomId and continues cleanly.
      const forked2 = service.forkRun({
        runId: forked.runId,
        messageId: forkedAfter.messages.at(-1)!.id,
        title: '风控二阶分支',
      });
      expect(forked2.snapshot.forkedFrom?.runId).toBe(forked.runId);
      const beforeInputs2 = provider.inputs.length;
      service.continueDiscussion({
        runId: forked2.runId,
        clientRequestId: randomUUID(),
        content: '再评估人机滑动验证码成本',
      });
      await service.waitForIdle(forked2.runId);
      expect(service.getSnapshot(forked2.runId).status).toBe('completed');
      expect(JSON.stringify(provider.inputs[beforeInputs2]!.messages)).toContain('再评估人机滑动验证码成本');
    } finally {
      db.close();
    }
  });

  it('forks a project discussion in the same project room preserving brief & documents, and rejects invalid/archived requests', async () => {
    const { db, provider, service } = await createEnv(async function* (input) {
      yield { type: 'start', requestId: input.requestId };
      yield { type: 'text_delta', requestId: input.requestId, text: '项目分支回复' };
      yield { type: 'finish', requestId: input.requestId, reason: 'stop' };
    });

    try {
      const room = db.createRoom({ id: 'proj-fork', name: '风控项目', objective: '', brief: '核心原则：零资金损失。', defaultMode: 'free-chat' });
      const a1 = db.createAgent({ id: 'p-a1', roomId: room.id, displayName: '顾言', roleTemplateId: '架构', systemPrompt: '', providerId: 'mock', modelId: 'mock', enabled: true, displayOrder: 0 });
      const a2 = db.createAgent({ id: 'p-a2', roomId: room.id, displayName: '阿哲', roleTemplateId: '审计', systemPrompt: '', providerId: 'mock', modelId: 'mock', enabled: true, displayOrder: 1 });
      const taskText = '文档正文：超时阈值 500ms';
      const taskDoc = db.insertDocument({
        id: randomUUID(),
        fileName: 'spec.md',
        kind: 'markdown',
        byteCount: Buffer.byteLength(taskText),
        charCount: taskText.length,
        sha256: 'a'.repeat(64),
        contentText: taskText,
        truncated: false,
        estimatedTokens: 12,
      });
      const projText = '项目参考规范：全链路追踪';
      const projDocRaw = db.insertDocument({
        id: randomUUID(),
        fileName: 'policy.txt',
        kind: 'text',
        byteCount: Buffer.byteLength(projText),
        charCount: projText.length,
        sha256: 'b'.repeat(64),
        contentText: projText,
        truncated: false,
        estimatedTokens: 12,
      });
      const projDoc = db.addProjectDocument(room.id, projDocRaw.id);
      expect(a1.id && a2.id).toBeTruthy();

      const started = await service.start({
        roomId: room.id,
        task: '评估风控网关方案',
        documentIds: [taskDoc.id],
        projectDocumentIds: [projDoc.id],
        maxTurns: 2,
        workflowSnapshot: {},
      });
      await service.waitForIdle(started.runId);
      const snap = service.getSnapshot(started.runId);

      // Fork at message #1 inside the same project room.
      const forked = service.forkRun({ runId: started.runId, messageId: snap.messages[0]!.id, title: '低延迟方向' });
      expect(forked.roomKind).toBe('project');
      expect(forked.roomId).toBe(room.id);
      expect(forked.title).toBe('低延迟方向');
      expect(forked.snapshot.messages).toHaveLength(1);
      expect(forked.snapshot.taskDocuments?.map(d => d.id)).toEqual([taskDoc.id]);
      expect(forked.snapshot.projectDocuments?.map(d => d.id)).toEqual([projDoc.id]);

      const beforeInputs = provider.inputs.length;
      service.continueDiscussion({
        runId: forked.runId,
        clientRequestId: randomUUID(),
        content: '按 200ms 极限指标继续推演',
      });
      await service.waitForIdle(forked.runId);
      const continuedPrompt = JSON.stringify(provider.inputs[beforeInputs]!.messages);
      expect(continuedPrompt).toContain('核心原则：零资金损失');
      expect(continuedPrompt).toContain('文档正文：超时阈值 500ms');
      expect(continuedPrompt).toContain('项目参考规范：全链路追踪');

      // Validation & state refusals.
      expect(() => service.forkRun({ runId: '', messageId: snap.messages[0]!.id })).toThrowError();
      expect(() => service.forkRun({ runId: randomUUID(), messageId: snap.messages[0]!.id })).toThrowError();
      expect(() => service.forkRun({ runId: started.runId, messageId: randomUUID() })).toThrowError();

      // Failed message cannot be forked.
      db.insertMessage({
        id: 'msg-failed',
        roomId: room.id,
        runId: started.runId,
        senderType: 'agent',
        senderName: '顾言',
        content: '',
        status: 'failed',
      });
      expect(() => service.forkRun({ runId: started.runId, messageId: 'msg-failed' })).toThrowError();

      // Archived room cannot be forked.
      db.archiveRoom(room.id, true);
      expect(() => service.forkRun({ runId: started.runId, messageId: snap.messages[0]!.id })).toThrowError();
    } finally {
      db.close();
    }
  });

  it('tracks no usage rows in forked runs even when real provider usage exists on source run', async () => {
    const db = new Database(':memory:');
    await db.initialize();
    const keys = new KeyService(db, {
      mode: 'memory',
      backend: 'memory',
      persistent: false,
      encrypt: async value => value,
      decrypt: async value => value,
    });
    const registry = new ProviderRegistry(db, keys);
    const provider = new SpyProvider();
    const service = new RunService(db, provider, createPublicMessagesBuilder(), registry);
    try {
      const p = db.createProvider({ id: 'p-real', name: 'DeepSeek', kind: 'compatible', baseUrl: 'https://api.deepseek.com', enabled: true, isDefault: true, defaultModelId: 'deepseek-flash', customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }] });
      const room = db.createRoom({ id: 'r-usage', name: '计费测试', objective: '' });
      const a1 = db.createAgent({ id: 'ag-1', roomId: room.id, displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: p.id, modelId: 'deepseek-flash', enabled: true, displayOrder: 0 });
      const membersSnapshot: MemberSnapshot[] = [{ agentId: a1.id, displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: p.id, modelId: 'deepseek-flash', displayOrder: 0 }];
      db.insertRun({ id: 'run-u', roomId: room.id, status: 'completed', workflowSnapshot: {}, task: '预算控制', membersSnapshot, nextTurnIndex: 0, elapsedExecutionMs: 500 });
      db.insertTurn({ id: 't-u', runId: 'run-u', agentId: a1.id, status: 'completed', requestId: 'req-u', turnIndex: 0 });
      db.insertMessage({ id: 'm-u', roomId: room.id, runId: 'run-u', turnId: 't-u', senderType: 'agent', senderName: '林舟', content: '预算分析正文', status: 'completed' });
      db.createAttempt({ requestId: 'req-u', runId: 'run-u', turnId: 't-u', messageId: 'm-u', attemptIndex: 0, status: 'running', inputSnapshot: { requestId: 'req-u', modelId: 'deepseek-flash', outputTokenLimit: 1024, messages: [{ role: 'user', content: 'hi' }] } });
      db.updateAttempt('req-u', { status: 'completed', finishReason: 'stop' });
      db.openUsage({ requestId: 'req-u', runId: 'run-u', agentId: a1.id, providerId: p.id, modelId: 'deepseek-flash', kind: 'turn' });
      db.closeUsage('req-u', { state: 'reported', inputTokens: 1200, outputTokens: 350 });

      const forked = service.forkRun({ runId: 'run-u', messageId: 'm-u' });
      expect(forked.snapshot.usage).toEqual([]);
      expect(db.listRunUsage(forked.runId)).toEqual([]);
      expect(db.listRunUsage('run-u')).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
