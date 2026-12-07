// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { createPublicMessagesBuilder } from '../../../src/main/context/wirePublicContext';
import { HostService } from '../../../src/main/host/HostService';
import { KeyService, type KeyStorageBackend } from '../../../src/main/security/KeyService';
import { ProviderRegistry } from '../../../src/main/providers/ProviderRegistry';
import { ProviderSettingsService } from '../../../src/main/settings/ProviderSettingsService';
import { MockProvider } from '../../../src/main/providers/mock/MockProvider';
import { RunService } from '../../../src/main/services/RunService';
import { groupChatWorkflowSnapshot, isGroupChatSnapshot } from '../../../src/shared/schemas/groupChat';
import { serviceCatalog } from '../../../src/shared/serviceCatalog';
import type { NormalizedChunk, StreamChatInput } from '../../../src/main/providers/types';

class RecordingProvider extends MockProvider {
  readonly inputs: StreamChatInput[] = [];
  override async *streamChat(input: StreamChatInput): AsyncIterable<NormalizedChunk> {
    this.inputs.push(input);
    yield { type: 'start', requestId: input.requestId };
    yield { type: 'text_delta', requestId: input.requestId, text: `回复 #${this.inputs.length}` };
    yield { type: 'finish', requestId: input.requestId, reason: 'stop' };
  }
}

const backend: KeyStorageBackend = {
  mode: 'secure',
  backend: 'fixture',
  persistent: true,
  async encrypt(value) { return Buffer.from(value).toString('base64'); },
  async decrypt(value) { return Buffer.from(value, 'base64').toString(); },
};

describe('D182 RunService and HostService reasoningEffort propagation', () => {
  it('propagates reasoningEffort on start, non-group-chat interject, continueDiscussion, and persists across restart', async () => {
    const db = new Database(':memory:');
    db.initialize();
    const provider = new RecordingProvider();
    const service = new RunService(db, provider, createPublicMessagesBuilder());
    const host = new HostService(db, service);
    const roomId = service.createDemoRoom('测试思考强度');

    try {
      // 1. Start with explicit xhigh
      const started = await service.start({
        roomId,
        task: '评估技术方案',
        mode: 'step',
        maxTurns: 3,
        workflowSnapshot: {},
        reasoningEffort: 'xhigh',
      });
      expect(started.reasoningEffort).toBe('xhigh');
      await service.waitForIdle(started.runId);

      expect(provider.inputs[0]?.reasoningEffort).toBe('xhigh');
      expect(service.getSnapshot(started.runId).reasoningEffort).toBe('xhigh');

      // 2. Interject while paused with 'off' -> next step turn picks up 'off'
      await host.command({
        runId: started.runId,
        clientRequestId: randomUUID(),
        kind: 'interject',
        content: '请直接给结论',
        reasoningEffort: 'off',
      });
      expect(service.getSnapshot(started.runId).reasoningEffort).toBe('off');
      await service.step(started.runId);
      await service.waitForIdle(started.runId);
      expect(provider.inputs[1]?.reasoningEffort).toBe('off');

      // 3. Finish remaining turn, then continueDiscussion with 'low'
      await service.resumeRun(started.runId);
      await service.waitForIdle(started.runId);
      expect(service.getSnapshot(started.runId).status).toBe('completed');

      const agents = db.listAgents(roomId);
      service.continueDiscussion({
        runId: started.runId,
        clientRequestId: randomUUID(),
        content: '补充边界检查',
        agentId: agents[0]!.id,
        reasoningEffort: 'low',
      });
      await service.waitForIdle(started.runId);
      expect(provider.inputs[3]?.reasoningEffort).toBe('low');

      // 4. Fresh RunService on same DB restores latest reasoningEffort from persisted attempts
      const reloaded = new RunService(db, provider, createPublicMessagesBuilder());
      expect(reloaded.getSnapshot(started.runId).reasoningEffort).toBe('low');
    } finally {
      await service.shutdown();
      db.close();
    }
  });

  it('propagates reasoningEffort in group chat, keeps workflowSnapshot strict, and never overrides askSchedule fastReply', async () => {
    const db = new Database(':memory:');
    db.initialize();
    const keys = new KeyService(db, backend);
    const dispatchedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const deepseek = serviceCatalog.find(s => s.id === 'deepseek')!;
    const registry = new ProviderRegistry(db, keys, {
      transportFactory: () => (async (url, init) => {
        const body = JSON.parse(init!.body as string) as Record<string, unknown>;
        dispatchedBodies.push({ url: String(url), body });
        const sys = String((body.messages as Array<{ role: string; content: string }>)[0]?.content ?? '');
        const text = sys.includes('调度程序')
          ? JSON.stringify({
              mode: 'direct',
              relation: 'new_topic',
              topic: '群聊强度测试',
              speakers: [{ name: '林舟', intent: 'reply', length: 'short' }],
              more: false,
            })
          : '好的，收到。';
        const ssePayload = [
          `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}`,
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(ssePayload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }) as typeof fetch,
    });
    const settings = new ProviderSettingsService(db, keys, registry);
    const createdProvider = await settings.createProvider({
      name: 'DeepSeek',
      kind: 'compatible',
      baseUrl: deepseek.baseUrl,
      enabled: true,
      isDefault: true,
      defaultModelId: 'deepseek-flash',
      customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
    });
    await settings.setKey({ providerId: createdProvider.id, apiKey: 'fixture-key' });

    db.transaction(() => {
      db.insertRoom({ id: 'r-gc', name: '群聊房', objective: '' });
      db.createAgent({ id: 'a1', roomId: 'r-gc', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: createdProvider.id, modelId: 'deepseek-flash', enabled: true, displayOrder: 0 });
      db.createAgent({ id: 'a2', roomId: 'r-gc', displayName: '阿哲', roleTemplateId: '工程', systemPrompt: '', providerId: createdProvider.id, modelId: 'deepseek-flash', enabled: true, displayOrder: 1 });
    });

    const modelBudget = (modelId: string | null, member: { providerId: string | null }) =>
      member.providerId ? registry.budget(member.providerId, modelId!) : undefined;
    const service = new RunService(db, new MockProvider(), createPublicMessagesBuilder(modelBudget), registry);
    const host = new HostService(db, service);

    try {
      const started = await service.start({
        roomId: 'r-gc',
        task: '大家聊聊这个方案',
        workflowSnapshot: { ...groupChatWorkflowSnapshot },
        reasoningEffort: 'xhigh',
      });
      await service.waitForIdle(started.runId);

      // Strict group-chat workflowSnapshot preserved untouched
      const storedRun = db.getRun(started.runId)!;
      expect(storedRun.workflowSnapshot).toEqual({ templateId: 'group-chat', version: 1 });
      expect(isGroupChatSnapshot(storedRun.workflowSnapshot)).toBe(true);
      expect(Object.keys(storedRun.workflowSnapshot).sort().join()).toBe('templateId,version');

      // First request = askSchedule (must keep fastReply disabled-thinking body, NOT xhigh!)
      expect(dispatchedBodies[0]!.body).toMatchObject({ thinking: { type: 'disabled' } });
      expect(dispatchedBodies[0]!.body).not.toHaveProperty('reasoning_effort');

      // Second request = 林舟 reply (even though length=short, explicit xhigh overrides fastReply!)
      expect(dispatchedBodies[1]!.body).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'max' });

      // Host interjects and switches back to 'auto'
      await host.command({
        runId: started.runId,
        clientRequestId: randomUUID(),
        kind: 'interject',
        content: '@林舟 简短回复一下',
        reasoningEffort: 'auto',
      });
      await service.waitForIdle(started.runId);
      expect(service.getSnapshot(started.runId).reasoningEffort).toBe('auto');

      // Schedule + short reply with auto -> short reply uses fastReply again!
      const lastBody = dispatchedBodies.at(-1)!.body;
      expect(lastBody).toMatchObject({ thinking: { type: 'disabled' } });
      expect(lastBody).not.toHaveProperty('reasoning_effort');
    } finally {
      await service.shutdown();
      db.close();
    }
  });
});
