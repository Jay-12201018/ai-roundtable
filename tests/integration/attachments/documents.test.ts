// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentStore } from '../../../src/main/attachments/DocumentStore';
import { createPublicMessagesBuilder } from '../../../src/main/context/wirePublicContext';
import { Database } from '../../../src/main/database/Database';
import { HostService } from '../../../src/main/host/HostService';
import { MockProvider } from '../../../src/main/providers/mock/MockProvider';
import { ProviderRegistry } from '../../../src/main/providers/ProviderRegistry';
import { KeyService, type KeyStorageBackend } from '../../../src/main/security/KeyService';
import { RunService } from '../../../src/main/services/RunService';
import { ProviderSettingsService } from '../../../src/main/settings/ProviderSettingsService';
import { groupChatWorkflowSnapshot } from '../../../src/shared/schemas/groupChat';

type Body = { model: string; max_tokens: number; messages: Array<{ role: string; content: unknown }> };

const secureBackend: KeyStorageBackend = {
  mode: 'secure',
  backend: 'fixture',
  persistent: true,
  async encrypt(value) { return Buffer.from(value).toString('base64'); },
  async decrypt(value) { return Buffer.from(value, 'base64').toString(); },
};

const sse = (text: string) => new Response([
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n`,
  'data: [DONE]\n\n',
].join(''), { headers: { 'content-type': 'text/event-stream' } });

const cleanup: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(options: { dbFile?: string; replyText?: (body: Body, call: number) => string } = {}) {
  const db = new Database(options.dbFile ?? ':memory:');
  await db.initialize();
  const docs = new DocumentStore(db);
  const keys = new KeyService(db, secureBackend);
  const requests: Body[] = [];
  const roomId = randomUUID();
  const agentA = randomUUID();
  const agentB = randomUUID();

  db.createRoom({ id: roomId, name: '文档联调项目' });

  const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Body;
    requests.push(body);
    return sse(options.replyText?.(body, requests.length) ?? `第 ${requests.length} 条回复`);
  });

  const registry = new ProviderRegistry(db, keys, {
    transportFactory: guard => async (url, init) => { guard(); return transport(url, init); },
  });
  const settings = new ProviderSettingsService(db, keys, registry);
  const provider = await settings.createProvider({
    name: 'DeepSeek',
    kind: 'compatible',
    baseUrl: 'https://api.deepseek.com',
    defaultModelId: 'deepseek-flash',
    customModels: [
      { id: 'deepseek-flash', name: 'DeepSeek Flash' },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
    ],
  });
  await settings.setKey({ providerId: provider.id, apiKey: 'owned-fake-key' });
  db.createAgent({ id: agentA, roomId, displayName: '产品', roleTemplateId: '产品', systemPrompt: '', providerId: provider.id, modelId: 'deepseek-flash', displayOrder: 0 });
  db.createAgent({ id: agentB, roomId, displayName: '架构', roleTemplateId: '架构', systemPrompt: '', providerId: provider.id, modelId: 'deepseek-v4-pro', displayOrder: 1 });
  const providerId = provider.id;
  const budgetOf = (member: { providerId: string | null; modelId: string | null }) =>
    member.providerId ? registry.budget(member.providerId, member.modelId!) : undefined;
  const run = new RunService(db, new MockProvider({ tokenDelayMs: 0 }), createPublicMessagesBuilder((_m, member) => budgetOf(member)), registry, member => budgetOf(member));
  const host = new HostService(db, run);

  cleanup.push(() => run.shutdown(), () => db.close());
  return { db, docs, run, host, registry, keys, requests, roomId, providerId, agentA, agentB };
}

describe('document attachments & project ref library end-to-end backend (D184)', () => {
  it('auto-binds enabled project docs, supports explicit empty projectDocumentIds: [], counts tokens in contextPressure, and survives restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'roundtable-docs-e2e-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const dbFile = join(dir, 'db.sqlite');
    const f = await fixture({ dbFile });

    const enabledProj = await f.docs.addProjectDocument({
      projectRoomId: f.roomId,
      name: 'enabled-brief.md',
      bytes: Buffer.from(`# 核心约束\n必须满足 99.95% 可用性\n${'详细指标 '.repeat(220)}`, 'utf8'),
    });
    const disabledProj = await f.docs.addProjectDocument({
      projectRoomId: f.roomId,
      name: 'disabled-old.md',
      bytes: Buffer.from('已废弃的历史背景，不应自动进入新讨论。', 'utf8'),
    });
    f.docs.setProjectDocumentEnabled({ projectDocumentId: disabledProj.projectDocumentId, enabled: false });

    const taskDoc = await f.docs.addDocument({
      name: 'router.ts',
      bytes: Buffer.from('export const routePath = "/v1/documents";', 'utf8'),
    });

    // Run 1: omit projectDocumentIds -> auto-attaches ONLY enabled project docs + explicit task doc.
    const started1 = await f.run.start({
      roomId: f.roomId,
      task: '请根据参考文档与代码文件给出评审结论',
      workflowSnapshot: {},
      documentIds: [taskDoc.id],
      maxTurns: 1,
    });
    await f.run.waitForIdle(started1.runId);

    const req1 = f.requests[0]!;
    const sys1 = req1.messages.filter(m => m.role === 'system').map(m => String(m.content));
    const user1 = String(req1.messages.at(-1)?.content ?? '');
    const projIdx = sys1.findIndex(text => text.includes('enabled-brief.md'));
    const agentIdx = sys1.findIndex(text => text.includes('你的身份：'));
    expect(projIdx).toBeGreaterThan(-1);
    expect(agentIdx).toBeGreaterThan(projIdx);
    expect(sys1[projIdx]).toContain('> 必须满足 99.95% 可用性');
    expect(sys1.join('\n')).not.toContain('disabled-old.md');
    expect(user1).toContain('【附件文档：router.ts');
    expect(user1).toContain('> export const routePath = "/v1/documents";');

    const snap1 = await f.run.getSnapshot(started1.runId);
    expect(snap1.projectDocuments?.map(d => d.id)).toEqual([enabledProj.id]);
    expect(snap1.taskDocuments?.map(d => d.id)).toEqual([taskDoc.id]);
    expect(snap1.contextPressure?.usedTokens ?? 0).toBeGreaterThan(300);

    // Run 2: explicit projectDocumentIds: [] -> suppresses ALL project reference documents.
    const started2 = await f.run.start({
      roomId: f.roomId,
      task: '不带项目参考文档单独讨论',
      workflowSnapshot: {},
      projectDocumentIds: [],
      maxTurns: 1,
    });
    await f.run.waitForIdle(started2.runId);

    const req2 = f.requests[1]!;
    expect(req2.messages.map(m => String(m.content)).join('\n')).not.toContain('enabled-brief.md');
    const snap2 = await f.run.getSnapshot(started2.runId);
    expect(snap2.projectDocuments ?? []).toEqual([]);
    expect((snap2.contextPressure?.usedTokens ?? 0)).toBeLessThan(snap1.contextPressure?.usedTokens ?? 0);

    // Simulate process restart: new Database & RunService reload exact persisted document metadata.
    await f.run.shutdown();
    f.db.close();
    const db2 = new Database(dbFile);
    await db2.initialize();
    const run2 = new RunService(db2, new MockProvider({ tokenDelayMs: 0 }), createPublicMessagesBuilder(), f.registry);
    cleanup.push(() => run2.shutdown(), () => db2.close());
    const reloaded = await run2.getSnapshot(started1.runId);
    expect(reloaded.projectDocuments?.map(d => d.fileName)).toEqual(['enabled-brief.md']);
    expect(reloaded.taskDocuments?.map(d => d.fileName)).toEqual(['router.ts']);
  });

  it('supports doc-only interject, editMessage preserving documents, and idempotent/conflicting continueDiscussion', async () => {
    const f = await fixture();
    const interjectDoc = await f.docs.addDocument({
      name: 'hotfix.md',
      bytes: Buffer.from('紧急补丁说明：修复边界溢出', 'utf8'),
    });
    const followUpDoc = await f.docs.addDocument({
      name: 'bench.csv',
      bytes: Buffer.from('step,ms\nparse,14\n', 'utf8'),
    });

    const started = await f.run.start({
      roomId: f.roomId,
      task: '先开始两轮评审',
      workflowSnapshot: {},
      mode: 'step',
      maxTurns: 2,
    });
    await f.run.waitForIdle(started.runId);

    // Interject mid-run with document only (no text).
    await f.host.command({
      runId: started.runId,
      kind: 'interject',
      clientRequestId: randomUUID(),
      content: '',
      documentIds: [interjectDoc.id],
    });
    const afterInterject = await f.run.getSnapshot(started.runId);
    expect(afterInterject.messages.some(m => m.documents?.some(d => d.id === interjectDoc.id))).toBe(true);

    // Next turn sees the doc-only interjection quoted without an empty '>' line.
    await f.run.step(started.runId);
    await f.run.waitForIdle(started.runId);
    const turn2Prompt = String(f.requests[1]!.messages.at(-1)?.content ?? '');
    expect(turn2Prompt).toContain('hotfix.md');
    expect(turn2Prompt).toContain('> 紧急补丁说明：修复边界溢出');

    // Editing that host message creates a new version that preserves documents.
    const hostMsg = (await f.run.getSnapshot(started.runId)).messages.find(m => m.documents?.some(d => d.id === interjectDoc.id))!;
    await f.host.command({
      runId: started.runId,
      kind: 'editMessage',
      clientRequestId: randomUUID(),
      messageId: hostMsg.id,
      content: '补充：请重点看第二段',
    });
    const edited = await f.run.getSnapshot(started.runId);
    const newestVersion = edited.messages.at(-1)!;
    expect(newestVersion.documents?.map(d => d.id)).toEqual([interjectDoc.id]);

    // Continue after completion with a document attachment + verify idempotency and conflict check.
    const reqKey = randomUUID();
    const cont1 = await f.run.continueDiscussion({
      runId: started.runId,
      clientRequestId: reqKey,
      content: '',
      documentIds: [followUpDoc.id],
      agentId: f.agentA,
    });
    await f.run.waitForIdle(started.runId);

    const cont2 = await f.run.continueDiscussion({
      runId: started.runId,
      clientRequestId: reqKey,
      content: '',
      documentIds: [followUpDoc.id],
      agentId: f.agentA,
    });
    expect(cont2).toEqual({ ...cont1, duplicate: true });

    expect(() => f.run.continueDiscussion({
      runId: started.runId,
      clientRequestId: reqKey,
      content: '',
      documentIds: [interjectDoc.id],
      agentId: f.agentA,
    })).toThrow(expect.objectContaining({ code: 'invalid_input' }));

    const contPrompt = String(f.requests.at(-1)!.messages.at(-1)?.content ?? '');
    expect(contPrompt).toContain('bench.csv');
    expect(contPrompt).toContain('> step,ms');
  });

  it('sends only brief 120-char document excerpts to the group-chat scheduler while passing full body to speakers', async () => {
    const f = await fixture({
      replyText: body => {
        if (String(body.messages[0]?.content).includes('调度程序')) {
          return JSON.stringify({
            mode: 'opinion',
            relation: 'new_topic',
            topic: '按长文档给结论',
            speakers: [{ name: '产品', intent: 'reply', length: 'short', brief: '发表意见' }],
            more: false,
          });
        }
        return '产品已通读全文。';
      },
    });

    const tailSecret = 'TAIL_ONLY_MARKER_999';
    const longDoc = await f.docs.addDocument({
      name: 'long-prd.md',
      bytes: Buffer.from(`开头两行摘要信息。${'填充细节内容。'.repeat(200)}\n${tailSecret}`, 'utf8'),
    });

    const started = await f.run.start({
      roomId: f.roomId,
      task: '请群聊阅读附件后讨论',
      workflowSnapshot: { ...groupChatWorkflowSnapshot },
      documentIds: [longDoc.id],
    });
    await f.run.waitForIdle(started.runId);

    const scheduleBody = f.requests.find(b => String(b.messages[0]?.content).includes('调度程序'))!;
    const memberBody = f.requests.find(b => !String(b.messages[0]?.content).includes('调度程序'))!;
    expect(scheduleBody).toBeDefined();
    expect(memberBody).toBeDefined();

    const scheduleText = scheduleBody.messages.map(m => String(m.content)).join('\n');
    expect(scheduleText).toContain('long-prd.md');
    expect(scheduleText).not.toContain(tailSecret);

    const memberText = memberBody.messages.map(m => String(m.content)).join('\n');
    expect(memberText).toContain(tailSecret);
  });
});
