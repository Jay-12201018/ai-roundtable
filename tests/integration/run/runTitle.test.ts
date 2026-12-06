// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { HostService } from '../../../src/main/host/HostService';
import { MockProvider } from '../../../src/main/providers/mock/MockProvider';
import { ProviderRegistry } from '../../../src/main/providers/ProviderRegistry';
import { createPublicMessagesBuilder } from '../../../src/main/context/wirePublicContext';
import { KeyService, type KeyStorageBackend } from '../../../src/main/security/KeyService';
import { RunService } from '../../../src/main/services/RunService';
import { ProviderSettingsService } from '../../../src/main/settings/ProviderSettingsService';
import { groupChatWorkflowSnapshot } from '../../../src/shared/schemas/groupChat';
import { RUN_TITLE_MAX_CHARS } from '../../../src/shared/schemas/run';
import type { RunEvent } from '../../../src/shared/types/run';

const backend: KeyStorageBackend = {
  mode: 'secure',
  backend: 'fixture',
  persistent: true,
  async encrypt(value) { return Buffer.from(value).toString('base64'); },
  async decrypt(value) { return Buffer.from(value, 'base64').toString(); },
};

type Body = { messages: Array<{ role: string; content: string }> };
const isSchedule = (body: Body) => String(body.messages[0]?.content).includes('调度程序');
const speakerOf = (body: Body) => /现在由你（成员「([^」]+)」/u.exec(String(body.messages.at(-1)?.content))?.[1] ?? '';

const sse = (text: string) => new Response([
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 5 } })}\n\n`,
  'data: [DONE]\n\n',
].join(''), { headers: { 'content-type': 'text/event-stream' } });

const cleanupTasks: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanupTasks.splice(0)) await close();
});

async function setupFixture(options: { demo?: boolean } = {}) {
  const db = new Database(':memory:');
  db.initialize();
  const keys = new KeyService(db, backend);
  let scheduleReply: (body: Body, count: number) => Response = () => sse(JSON.stringify({
    mode: 'opinion',
    relation: 'new_topic',
    topic: '校园跑腿试点范围与风险',
    speakers: [{ name: '林舟', intent: 'reply', length: 'short' }],
    more: false,
  }));
  let scheduleCount = 0;

  const registry = new ProviderRegistry(db, keys, {
    transportFactory: guard => async (_url, init) => {
      guard();
      const body = JSON.parse(String(init?.body)) as Body;
      if (isSchedule(body)) {
        scheduleCount += 1;
        return scheduleReply(body, scheduleCount);
      }
      return sse(`${speakerOf(body) || '成员'}已回复`);
    },
  });
  const settings = new ProviderSettingsService(db, keys, registry);
  const modelBudget = (modelId: string | null, member: { providerId: string | null }) =>
    member.providerId ? registry.budget(member.providerId, modelId!) : undefined;
  const service = new RunService(
    db,
    new MockProvider({ tokenDelayMs: 0 }),
    createPublicMessagesBuilder(modelBudget),
    registry,
    member => { try { return modelBudget(member.modelId, member); } catch { return undefined; } },
  );
  const host = new HostService(db, service);

  const provider = options.demo
    ? await settings.createProvider({ name: '演示', kind: 'mock', enabled: true, isDefault: false, defaultModelId: 'mock', customModels: [] })
    : await settings.createProvider({ name: 'DeepSeek', kind: 'compatible', baseUrl: 'https://api.deepseek.com', defaultModelId: 'deepseek-flash', customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }] });
  if (!options.demo) await settings.setKey({ providerId: provider.id, apiKey: 'fixture-key' });

  const roomId = 'room-title';
  db.insertRoom({ id: roomId, name: '产品项目', objective: '' });
  const modelId = options.demo ? 'mock' : 'deepseek-flash';
  db.createAgent({ id: 'agent-1', roomId, displayName: '林舟', roleTemplateId: '产品', systemPrompt: '产品视角', providerId: provider.id, modelId, enabled: true, displayOrder: 0 });
  db.createAgent({ id: 'agent-2', roomId, displayName: '阿哲', roleTemplateId: '工程', systemPrompt: '工程视角', providerId: provider.id, modelId, enabled: true, displayOrder: 1 });

  cleanupTasks.push(async () => {
    await service.shutdown().catch(() => {});
    db.close();
  });

  return { db, service, host, roomId, setScheduleReply: (fn: typeof scheduleReply) => { scheduleReply = fn; } };
}

describe('RunService automatic title distillation & renameRun (D180)', () => {
  it('uses reading.topic from the first group-chat askSchedule at zero extra cost and emits run_title_updated', async () => {
    const f = await setupFixture();
    const events: RunEvent[] = [];
    const off = f.service.onEvent(event => events.push(event));
    const longTask = '请问各位，帮我分析一下下个月校园跑腿项目第一阶段试点的范围、楼栋优先级以及超时自动退单风控怎么落地？';

    try {
      const started = await f.service.start({ roomId: f.roomId, task: longTask, workflowSnapshot: { ...groupChatWorkflowSnapshot } });
      expect(started.title).toBeUndefined();
      await f.service.waitForIdle(started.runId);

      const snapshot = f.service.getSnapshot(started.runId);
      expect(snapshot.title).toBe('校园跑腿试点范围与风险');
      expect(snapshot.execution?.task).toBe(longTask);
      expect(events.some(event => event.type === 'run_title_updated' && event.payload.title === '校园跑腿试点范围与风险')).toBe(true);

      // Subsequent rounds with a new topic must never overwrite the established run title.
      f.setScheduleReply(() => sse(JSON.stringify({
        mode: 'direct',
        relation: 'follow_up',
        topic: '第二轮补充性能指标',
        speakers: [{ name: '阿哲', intent: 'reply', length: 'short' }],
        more: false,
      })));
      await f.host.command({ kind: 'interject', runId: started.runId, clientRequestId: 'req-2', content: '@阿哲 补充一下性能指标' });
      await f.service.waitForIdle(started.runId);
      expect(f.service.getSnapshot(started.runId).title).toBe('校园跑腿试点范围与风险');
    } finally {
      off();
    }
  });

  it('falls back to distillDiscussionTitle when group-chat schedule omits topic or fails, preserving raw task', async () => {
    const f = await setupFixture();
    f.setScheduleReply(() => sse(JSON.stringify({
      speakers: [{ name: '林舟', intent: 'reply', length: 'short' }],
    })));
    const events: RunEvent[] = [];
    const off = f.service.onEvent(event => events.push(event));
    const rawTask = '帮我梳理一下支付回调接口幂等性设计与重试策略';

    try {
      const started = await f.service.start({ roomId: f.roomId, task: rawTask, workflowSnapshot: { ...groupChatWorkflowSnapshot } });
      await f.service.waitForIdle(started.runId);

      const snapshot = f.service.getSnapshot(started.runId);
      expect(snapshot.title).toBe('支付回调接口幂等性设计与重试策略');
      expect(snapshot.execution?.task).toBe(rawTask);
      expect(events.some(event => event.type === 'run_title_updated' && event.payload.title === '支付回调接口幂等性设计与重试策略')).toBe(true);
    } finally {
      off();
    }
  });

  it('distills title immediately for non-group-chat runs and Mock group-chat runs while never overwriting manual renames', async () => {
    const f = await setupFixture({ demo: true });
    const started = await f.service.start({
      roomId: f.roomId,
      task: '麻烦我们一起讨论一下：周报系统权限升级方案，重点看如何平滑迁移历史三张旧表及定时任务兼容逻辑。',
      workflowSnapshot: { ...groupChatWorkflowSnapshot },
    });
    expect(started.title).toBe('周报系统权限升级方案');
    await f.service.waitForIdle(started.runId);

    const renamed = f.service.renameRun({ runId: started.runId, title: '主持人手工定名' });
    expect(renamed).toEqual({ runId: started.runId, title: '主持人手工定名' });
    expect(f.db.updateRunTitle(started.runId, '试图自动覆盖', { onlyIfUnset: true })).toBe(false);
    expect(f.service.getSnapshot(started.runId).title).toBe('主持人手工定名');
  });

  it('validates renameRun input, emits run_title_updated, and rejects archived rooms', async () => {
    const f = await setupFixture({ demo: true });
    const started = await f.service.start({
      roomId: f.roomId,
      task: '设计权限校验',
      workflowSnapshot: { templateId: 'free-chat', version: 1 },
      maxTurns: 1,
    });
    expect(started.title).toBe('设计权限校验');
    await f.service.waitForIdle(started.runId);

    const events: RunEvent[] = [];
    const off = f.service.onEvent(event => events.push(event));
    try {
      expect(() => f.service.renameRun({ runId: started.runId, title: '   ' })).toThrowError();
      expect(() => f.service.renameRun({ runId: started.runId, title: '字'.repeat(RUN_TITLE_MAX_CHARS + 1) })).toThrowError();
      expect(() => f.service.renameRun({ runId: 'missing-run', title: '有效标题' })).toThrowError();

      const updated = f.service.renameRun({ runId: started.runId, title: '  权限校验终版  ' });
      expect(updated.title).toBe('权限校验终版');
      expect(events.some(event => event.type === 'run_title_updated' && event.payload.title === '权限校验终版')).toBe(true);
      expect(f.service.getSnapshot(started.runId).title).toBe('权限校验终版');

      f.db.archiveRoom(f.roomId, true);
      expect(() => f.service.renameRun({ runId: started.runId, title: '归档后改名' })).toThrowError();
    } finally {
      off();
    }
  });
});
