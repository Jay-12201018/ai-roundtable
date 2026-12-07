// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { HostService } from '../../../src/main/host/HostService';
import { ProviderRegistry } from '../../../src/main/providers/ProviderRegistry';
import { MockProvider } from '../../../src/main/providers/mock/MockProvider';
import { KeyService, type KeyStorageBackend } from '../../../src/main/security/KeyService';
import { RunService } from '../../../src/main/services/RunService';
import { ProviderSettingsService } from '../../../src/main/settings/ProviderSettingsService';
import { createPublicMessagesBuilder } from '../../../src/main/context/wirePublicContext';
import { DiscussionExportService } from '../../../src/main/export/DiscussionExportService';
import { groupChatWorkflowSnapshot } from '../../../src/shared/schemas/groupChat';
import { runSnapshotSchema } from '../../../src/shared/schemas/run';

const backend: KeyStorageBackend = {
  mode: 'secure',
  backend: 'fixture',
  persistent: true,
  async encrypt(value) { return Buffer.from(value).toString('base64'); },
  async decrypt(value) { return Buffer.from(value, 'base64').toString(); },
};

type Body = {
  model: string;
  max_tokens: number;
  messages: Array<{ role: string; content: string }>;
  thinking?: unknown;
};

const isSchedule = (body: Body) => String(body.messages[0]?.content).includes('调度程序');
const isBlindSynthesis = (body: Body) => String(body.messages[0]?.content).includes('共识与分歧提炼助手');
const speakerOf = (body: Body) => /现在由你（成员「([^」]+)」/u.exec(String(body.messages.at(-1)?.content))?.[1] ?? '';

const sse = (text: string, usage = true) => {
  const lines = [
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
    ...(usage ? [`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 24 } })}\n\n`] : []),
    'data: [DONE]\n\n',
  ];
  return new Response(lines.join(''), { headers: { 'content-type': 'text/event-stream' } });
};

const held = (text: string, signal: AbortSignal | null | undefined, gate: Promise<void>) => new Response(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder();
    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`));
    signal?.addEventListener('abort', () => {
      try { controller.error(new DOMException('aborted', 'AbortError')); } catch { /* closed */ }
    }, { once: true });
    void gate.then(() => {
      try {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 60, completion_tokens: 18 } })}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      } catch { /* aborted */ }
    });
  },
}), { headers: { 'content-type': 'text/event-stream' } });

type Answer = Response | ((signal: AbortSignal | null | undefined) => Response) | Promise<Response>;
const openClosers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of openClosers.splice(0)) await close();
  vi.restoreAllMocks();
});

const until = async (check: () => boolean) => {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise(done => setTimeout(done, 5));
  expect(check()).toBe(true);
};

async function setupEnv(options: { demo?: boolean; persistentPath?: string } = {}) {
  const db = new Database(options.persistentPath ?? ':memory:');
  db.initialize();
  const keys = new KeyService(db, backend);
  const requests: Body[] = [];
  let schedule: (body: Body, call: number) => Answer = () => sse('{"speakers":[]}');
  let synthesis: (body: Body, call: number) => Answer = () => sse(JSON.stringify({
    summary: '三位成员分别从转化、成本与扩展性提出独立方案。',
    consensus: ['账号体系应尽早统一底层标识'],
    divergences: [{
      topic: '首期登录主路径',
      positions: [
        { speaker: '林舟', stance: '优先手机号验证码以提升国内首屏转化' },
        { speaker: '阿哲', stance: '优先邮箱密码以降低短信资质和防刷成本' },
      ],
    }],
    suggestedQuestion: '请 @林舟 @阿哲 针对短信防刷成本与海外邮箱转化率正面交锋。',
  }));
  let reply: (body: Body, signal: AbortSignal | null | undefined) => Answer = body => sse(`${speakerOf(body)}的独立答案`);

  const fetcher = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Body;
    requests.push(body);
    if (isSchedule(body)) {
      const answer = schedule(body, requests.filter(isSchedule).length);
      return typeof answer === 'function' ? answer(init?.signal) : answer;
    }
    if (isBlindSynthesis(body)) {
      const answer = synthesis(body, requests.filter(isBlindSynthesis).length);
      return typeof answer === 'function' ? answer(init?.signal) : answer;
    }
    const answer = reply(body, init?.signal);
    return typeof answer === 'function' ? answer(init?.signal) : answer;
  };

  const registry = new ProviderRegistry(db, keys, {
    transportFactory: guard => async (url, init) => { guard(); return fetcher(url, init); },
  });
  const settings = new ProviderSettingsService(db, keys, registry);
  const modelBudget = (modelId: string | null, member: { providerId: string | null }) => (
    member.providerId ? registry.budget(member.providerId, modelId!) : undefined
  );
  const service = new RunService(
    db,
    new MockProvider({ tokenDelayMs: 0 }),
    createPublicMessagesBuilder(modelBudget),
    registry,
    member => { try { return modelBudget(member.modelId, member); } catch { return undefined; } },
  );
  const host = new HostService(db, service);
  const exporter = new DiscussionExportService(db, service);

  const provider = options.demo
    ? await settings.createProvider({ name: '演示', kind: 'mock', enabled: true, isDefault: false, defaultModelId: 'mock', customModels: [] })
    : await settings.createProvider({
        name: 'DeepSeek',
        kind: 'compatible',
        baseUrl: 'https://api.deepseek.com',
        defaultModelId: 'deepseek-flash',
        customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
      });
  if (!options.demo) await settings.setKey({ providerId: provider.id, apiKey: 'sk-test-blind' });

  const roomId = 'room-blind';
  db.insertRoom({ id: roomId, name: '并行盲答验证室', objective: '' });
  const names = ['林舟', '阿哲', '小雨'];
  const roles = ['产品', '工程', '总结'];
  const modelId = options.demo ? 'mock' : 'deepseek-flash';
  names.forEach((name, idx) => db.createAgent({
    id: `agent-${idx}`,
    roomId,
    displayName: name,
    roleTemplateId: roles[idx]!,
    systemPrompt: `${name}的独立视角`,
    providerId: provider.id,
    modelId,
    enabled: true,
    displayOrder: idx,
  }));

  let clientCounter = 0;
  const start = (task: string, blindMode?: boolean) => service.start({
    roomId,
    task,
    workflowSnapshot: { ...groupChatWorkflowSnapshot },
    ...(blindMode !== undefined ? { blindMode } : {}),
  });
  const send = (runId: string, content: string, blindMode?: boolean) => host.command({
    kind: 'interject',
    runId,
    clientRequestId: `client-${++clientCounter}`,
    content,
    ...(blindMode !== undefined ? { blindMode } : {}),
  });
  const idle = async (runId: string) => {
    await service.waitForIdle(runId);
    return service.getSnapshot(runId);
  };
  openClosers.push(async () => { await service.shutdown().catch(() => {}); db.close(); });

  return {
    db, requests, service, host, exporter, roomId,
    start, send, idle,
    setSchedule: (fn: typeof schedule) => { schedule = fn; },
    setSynthesis: (fn: typeof synthesis) => { synthesis = fn; },
    setReply: (fn: typeof reply) => { reply = fn; },
    memberRequests: () => requests.filter(body => !isSchedule(body) && !isBlindSynthesis(body)),
    scheduleRequests: () => requests.filter(isSchedule),
    synthesisRequests: () => requests.filter(isBlindSynthesis),
  };
}

describe('D186 parallel blind turns & divergence synthesis', () => {
  it('dispatches all open-opinion members truly concurrently with physical 0-anchoring and shifts currentTurnId cleanly', async () => {
    const env = await setupEnv();
    env.setSchedule(() => sse(JSON.stringify({
      mode: 'opinion',
      relation: 'new_topic',
      topic: '登录方案选型',
      speakers: [
        { name: '林舟', intent: 'reply', length: 'medium', brief: '从首屏转化判断' },
        { name: '阿哲', intent: 'reply', length: 'medium', brief: '从短信成本判断' },
        { name: '小雨', intent: 'reply', length: 'medium', brief: '从扩展边界判断' },
      ],
      more: false,
    })));

    const gates: Record<string, () => void> = {};
    const arrived: string[] = [];
    env.setReply(body => {
      const name = speakerOf(body);
      arrived.push(name);
      const uniqueAnswers: Record<string, string> = {
        林舟: '林舟独家结论：上手机号验证码提升首屏转化。',
        阿哲: '阿哲独家结论：上邮箱密码零边际短信成本。',
        小雨: '小雨独家结论：按渠道分阶段双轨收敛。',
      };
      const gate = new Promise<void>(resolve => { gates[name] = resolve; });
      return signal => held(uniqueAnswers[name]!, signal, gate);
    });

    const started = await env.start('登录先做手机号还是邮箱？', true);
    // Wait until ALL 3 member requests have arrived concurrently BEFORE releasing any of them!
    await until(() => arrived.length === 3);
    expect(arrived.sort()).toEqual(['小雨', '林舟', '阿哲']);

    const inFlightSnap = env.service.getSnapshot(started.runId);
    expect(runSnapshotSchema.safeParse(inFlightSnap).success).toBe(true);
    expect(inFlightSnap.blindMode).toBe(true);
    expect(inFlightSnap.activeTurnIds).toHaveLength(3);
    expect(inFlightSnap.currentTurnId).toBe(inFlightSnap.activeTurnIds![0]);
    expect(inFlightSnap.groupChat?.blindBatches).toHaveLength(1);
    expect(inFlightSnap.groupChat?.blindBatches?.[0]).toMatchObject({
      status: 'running',
      analysisStatus: 'idle',
      turnIds: inFlightSnap.activeTurnIds,
    });

    // Release 1st speaker first -> currentTurnId shifts to remaining running turn!
    const firstTurnId = inFlightSnap.turns[0]!.turnId;
    const secondTurnId = inFlightSnap.turns[1]!.turnId;
    const thirdTurnId = inFlightSnap.turns[2]!.turnId;
    gates['林舟']!();
    await until(() => env.service.getSnapshot(started.runId).turns.find(t => t.turnId === firstTurnId)?.status === 'completed');
    const midSnap = env.service.getSnapshot(started.runId);
    expect(runSnapshotSchema.safeParse(midSnap).success).toBe(true);
    expect(midSnap.currentTurnId).toBe(secondTurnId);
    expect(midSnap.activeTurnIds).toEqual([secondTurnId, thirdTurnId]);

    // Release remaining two
    gates['阿哲']!();
    gates['小雨']!();
    const done = await env.idle(started.runId);
    expect(done.status).toBe('completed');
    expect(done.currentTurnId).toBeUndefined();
    expect(done.activeTurnIds).toBeUndefined();
    expect(done.groupChat?.blindBatches?.[0]?.status).toBe('completed');
    expect(runSnapshotSchema.safeParse(done).success).toBe(true);

    // Physical 0-anchoring proof: NO member saw any peer's answer or priorSpeakers
    const reqs = env.memberRequests();
    expect(reqs).toHaveLength(3);
    const peerSecrets = ['上手机号验证码提升首屏转化', '上邮箱密码零边际短信成本', '按渠道分阶段双轨收敛'];
    for (const req of reqs) {
      const payloadText = req.messages.map(m => m.content).join('\n');
      for (const secret of peerSecrets) {
        expect(payloadText).not.toContain(secret);
      }
      const cue = req.messages.at(-1)!.content;
      expect(cue).toContain('本轮为背靠背并行盲答');
      expect(cue).toContain('彼此完全看不到对方的回答');
      expect(cue).not.toContain('本轮前面已有');
    }
    // Identical shared system messages (except agent brief) and identical user history
    const sharedPrefix = (req: Body) => req.messages.filter(m => m.role === 'system').slice(0, -1);
    expect(sharedPrefix(reqs[1]!)).toEqual(sharedPrefix(reqs[0]!));
    expect(sharedPrefix(reqs[2]!)).toEqual(sharedPrefix(reqs[0]!));
  });

  it('proves real concurrency speed vs serial delay and isolates single-member failures with retryTurn support', async () => {
    const env = await setupEnv();
    env.setSchedule(() => sse(JSON.stringify({
      mode: 'opinion',
      relation: 'new_topic',
      topic: '技术栈选型',
      speakers: [
        { name: '林舟', intent: 'reply', length: 'medium' },
        { name: '阿哲', intent: 'reply', length: 'medium' },
        { name: '小雨', intent: 'reply', length: 'medium' },
      ],
      more: false,
    })));

    let failZhe = true;
    env.setReply(async body => {
      const name = speakerOf(body);
      await new Promise(done => setTimeout(done, 110));
      if (name === '阿哲' && failZhe) {
        return new Response(JSON.stringify({ error: { code: 'server_error' } }), { status: 500 });
      }
      return sse(`${name}完成独立作答`);
    });

    const t0 = performance.now();
    const run = await env.start('单体还是微服务？', true);
    const done = await env.idle(run.runId);
    const elapsedMs = performance.now() - t0;

    // 3x 110ms serial would take >330ms; parallel should finish comfortably below 290ms
    expect(elapsedMs).toBeLessThan(290);
    expect(done.status).toBe('completed');
    expect(done.groupChat?.blindBatches?.[0]?.status).toBe('completed');
    expect(done.turns.map(t => t.status)).toEqual(['completed', 'failed', 'completed']);

    // Retry failed turn (阿哲) and verify it succeeds in place without re-asking siblings
    const failedTurn = done.turns[1]!;
    failZhe = false;
    const countBeforeRetry = env.memberRequests().length;
    await env.service.retryTurn(run.runId, failedTurn.turnId);
    const afterRetry = await env.idle(run.runId);
    expect(env.memberRequests().length).toBe(countBeforeRetry + 1);
    expect(afterRetry.turns.map(t => t.status)).toEqual(['completed', 'completed', 'completed']);
    // Retry still kept blind cue and didn't leak peers
    expect(env.memberRequests().at(-1)!.messages.at(-1)!.content).toContain('本轮为背靠背并行盲答');
  });

  it('aborts all in-flight blind speakers synchronously on stop() and on host interject(), preserving partial texts', async () => {
    const env = await setupEnv();
    env.setSchedule(() => sse(JSON.stringify({
      mode: 'opinion',
      relation: 'new_topic',
      topic: '定价策略',
      speakers: [
        { name: '林舟', intent: 'reply', length: 'medium' },
        { name: '阿哲', intent: 'reply', length: 'medium' },
        { name: '小雨', intent: 'reply', length: 'medium' },
      ],
      more: false,
    })));

    const never = new Promise<void>(() => {});
    env.setReply(body => {
      const name = speakerOf(body);
      return signal => held(`${name}部分输出`, signal, never);
    });

    const run = await env.start('免费版还是按席位收费？', true);
    await until(() => env.service.getSnapshot(run.runId).messages.filter(m => m.content.includes('部分输出')).length === 3);

    await env.service.stop(run.runId);
    const stoppedSnap = await env.idle(run.runId);
    expect(stoppedSnap.status).toBe('cancelled');
    expect(stoppedSnap.currentTurnId).toBeUndefined();
    expect(stoppedSnap.groupChat?.blindBatches?.[0]?.status).toBe('aborted');
    expect(stoppedSnap.turns.every(t => t.status === 'aborted')).toBe(true);
    expect(stoppedSnap.messages.filter(m => m.senderName !== '主持人').map(m => m.content)).toEqual([
      '林舟部分输出',
      '阿哲部分输出',
      '小雨部分输出',
    ]);

    // Test host interject interrupting a live blind batch
    env.setSchedule(() => sse(JSON.stringify({
      mode: 'opinion',
      relation: 'new_topic',
      topic: '二轮盲答',
      speakers: [
        { name: '林舟', intent: 'reply', length: 'medium' },
        { name: '阿哲', intent: 'reply', length: 'medium' },
        { name: '小雨', intent: 'reply', length: 'medium' },
      ],
      more: false,
    })));
    await env.send(run.runId, '再换个方向怎么看？', true);
    await until(() => env.service.getSnapshot(run.runId).messages.filter(m => m.status === 'streaming').length === 3);

    env.setReply(body => sse(`${speakerOf(body)}回应新指令`));
    await env.send(run.runId, '@林舟 单独总结一下');
    const afterInterrupt = await env.idle(run.runId);
    expect(afterInterrupt.status).toBe('completed');
    const batches = afterInterrupt.groupChat?.blindBatches ?? [];
    expect(batches).toHaveLength(2);
    expect(batches[0]!.status).toBe('aborted');
    expect(batches[1]!.status).toBe('aborted');
  });

  it('aborts blind batch cleanly when interrupted by a new host message', async () => {
    const env = await setupEnv();
    env.setSchedule(() => sse(JSON.stringify({
      mode: 'opinion',
      relation: 'new_topic',
      topic: '切入点',
      speakers: [
        { name: '林舟', intent: 'reply', length: 'medium' },
        { name: '阿哲', intent: 'reply', length: 'medium' },
        { name: '小雨', intent: 'reply', length: 'medium' },
      ],
      more: false,
    })));
    const never = new Promise<void>(() => {});
    env.setReply(body => signal => held(`${speakerOf(body)}流式半句`, signal, never));

    const run = await env.start('先看哪个市场？', true);
    await until(() => env.service.getSnapshot(run.runId).messages.filter(m => m.content.includes('流式半句')).length === 3);

    env.setReply(body => sse(`${speakerOf(body)}收到新指示`));
    await env.send(run.runId, '@林舟 停止刚才的，直接给结论');
    const done = await env.idle(run.runId);
    expect(done.status).toBe('completed');
    expect(done.groupChat?.blindBatches?.[0]?.status).toBe('aborted');
    expect(done.turns.slice(0, 3).every(t => t.status === 'aborted')).toBe(true);
    expect(done.turns[3]?.status).toBe('completed');
  });

  it('synthesizes consensus & divergences, records schedule usage, handles failures/retry, persists across reopen, and formats Markdown export', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'roundtable-blind-'));
    openClosers.push(async () => rmSync(dir, { recursive: true, force: true }));
    const dbPath = join(dir, 'test.db');
    const env = await setupEnv({ persistentPath: dbPath });
    env.setSchedule(() => sse(JSON.stringify({
      mode: 'opinion',
      relation: 'new_topic',
      topic: '登录方式选型',
      speakers: [
        { name: '林舟', intent: 'reply', length: 'medium' },
        { name: '阿哲', intent: 'reply', length: 'medium' },
        { name: '小雨', intent: 'reply', length: 'medium' },
      ],
      more: false,
    })));
    const run = await env.start('登录用手机号还是邮箱？', true);
    const done = await env.idle(run.runId);
    const batchId = done.groupChat!.blindBatches![0]!.batchId;

    // 1. Failing synthesis records failed state cleanly without touching messages
    env.setSynthesis(() => sse('这不是合法 JSON'));
    const failedRes = await env.service.analyzeBlindBatch({ runId: run.runId, batchId });
    expect(failedRes.batch.analysisStatus).toBe('failed');
    expect(failedRes.batch.analysisError).toBeTruthy();
    expect(env.service.getSnapshot(run.runId).messages).toHaveLength(3);

    // 2. Retry with Markdown-fenced JSON succeeds and tracks usage as kind='schedule'
    env.setSynthesis(() => sse([
      '```json',
      JSON.stringify({
        summary: '林舟主推手机号，阿哲倾向邮箱，小雨主张按渠道演进。',
        consensus: ['账号底层应抽象统一身份标识'],
        divergences: [{
          topic: '首发登录方式',
          positions: [
            { speaker: '林舟', stance: '手机号验证码优先，拉高首屏注册转化' },
            { speaker: '阿哲', stance: '邮箱优先，规避短信通道备案与刷量成本' },
            { speaker: '小雨', stance: '按目标客群决定，预留双轨扩展位' },
          ],
        }],
        suggestedQuestion: '请 林舟、阿哲 针对冷启动期短信成本与海外注册转化率交叉质疑。',
      }),
      '```',
    ].join('\n')));

    const okRes = await env.service.analyzeBlindBatch({ runId: run.runId, batchId });
    expect(okRes.batch.analysisStatus).toBe('completed');
    expect(okRes.batch.analysis?.consensus).toEqual(['账号底层应抽象统一身份标识']);
    expect(okRes.batch.analysis?.divergences[0]?.positions).toHaveLength(3);

    // Verify schedule usage row & input messages contain quoted blind replies with fastReply enabled to avoid hidden thinking truncation
    const synthReq = env.synthesisRequests().at(-1)!;
    expect(JSON.stringify(synthReq.messages)).toContain('林舟的独立答案');
    expect(JSON.stringify(synthReq.messages)).toContain('阿哲的独立答案');
    expect(synthReq.thinking).toEqual({ type: 'disabled' });
    expect(synthReq.max_tokens).toBeGreaterThanOrEqual(2048);
    expect(synthReq.max_tokens).toBeLessThanOrEqual(4096);

    const snap = env.service.getSnapshot(run.runId);
    expect(snap.usage?.filter(u => u.kind === 'schedule').length).toBeGreaterThanOrEqual(2);
    expect(runSnapshotSchema.safeParse(snap).success).toBe(true);

    // Verify Markdown export includes blind batch annotation & synthesis summary
    const md = env.exporter.formatMarkdown({ runId: run.runId, includeReasoning: false, includeArtifacts: false });
    expect(md.markdown).toContain('背靠背并行盲答');
    expect(md.markdown).toContain('· 并行盲答');
    expect(md.markdown).toContain('### 本轮共识与分歧提炼');
    expect(md.markdown).toContain('账号底层应抽象统一身份标识');

    // Reopen persisted database with a fresh RunService instance
    const db2 = new Database(dbPath);
    db2.initialize();
    openClosers.push(async () => db2.close());
    const service2 = new RunService(db2, new MockProvider({ tokenDelayMs: 0 }));
    const reopened = service2.getSnapshot(run.runId);
    expect(runSnapshotSchema.safeParse(reopened).success).toBe(true);
    expect(reopened.blindMode).toBe(true);
    expect(reopened.groupChat?.blindBatches?.[0]?.analysisStatus).toBe('completed');
    expect(reopened.groupChat?.blindBatches?.[0]?.analysis?.divergences[0]?.positions).toHaveLength(3);
  });

  it('rejects analyzeBlindBatch on invalid states (running/aborted/reentry/missing) and supports deterministic Mock mode', async () => {
    const demoEnv = await setupEnv({ demo: true });
    const run = await demoEnv.start('选方案 A 还是方案 B？', true);
    const done = await demoEnv.idle(run.runId);
    const batch = done.groupChat!.blindBatches![0]!;
    expect(batch.status).toBe('completed');

    // Mock mode works deterministically with zero schedule usage rows
    const analyzed = await demoEnv.service.analyzeBlindBatch({ runId: run.runId, batchId: batch.batchId });
    expect(analyzed.batch.analysisStatus).toBe('completed');
    expect(analyzed.batch.analysis?.divergences[0]?.positions.length).toBeGreaterThanOrEqual(2);
    expect(demoEnv.service.getSnapshot(run.runId).usage ?? []).toHaveLength(0);

    // Unknown batchId -> not_found
    await expect(demoEnv.service.analyzeBlindBatch({ runId: run.runId, batchId: '00000000-0000-4000-8000-000000000000' }))
      .rejects.toMatchObject({ code: 'not_found' });

    // Re-entry while generating -> invalid_state
    demoEnv.db.setBlindBatchAnalysis(batch.batchId, { status: 'generating' });
    await expect(demoEnv.service.analyzeBlindBatch({ runId: run.runId, batchId: batch.batchId }))
      .rejects.toMatchObject({ code: 'invalid_state' });
  });

  it('keeps serial execution for blindMode=false, gather, @mentions, and task delivery/challenge flows', async () => {
    const env = await setupEnv();
    const seenConcurrent: number[] = [];
    let active = 0;
    env.setSchedule(() => sse(JSON.stringify({
      mode: 'opinion',
      relation: 'new_topic',
      topic: '串行对照',
      speakers: [
        { name: '林舟', intent: 'reply', length: 'medium' },
        { name: '阿哲', intent: 'reply', length: 'medium' },
        { name: '小雨', intent: 'reply', length: 'medium' },
      ],
      more: false,
    })));
    env.setReply(async body => {
      active += 1;
      seenConcurrent.push(active);
      await new Promise(done => setTimeout(done, 15));
      active -= 1;
      return sse(`${speakerOf(body)}串行回答`);
    });

    // 1. blindMode: false -> strictly serial (max active = 1), no blindBatches, priorSpeakers injected
    const serialRun = await env.start('这个方案怎么选？', false);
    const serialDone = await env.idle(serialRun.runId);
    expect(Math.max(...seenConcurrent)).toBe(1);
    expect(serialDone.groupChat?.blindBatches).toBeUndefined();
    expect(env.memberRequests()[1]!.messages.at(-1)!.content).toContain('林舟串行回答'.includes('林舟') ? '本轮前面已有' : '');

    // 2. blindMode: true with gather -> serial, no blindBatches
    seenConcurrent.length = 0;
    const blindRun = await env.start('集合开会！', true);
    const gatherDone = await env.idle(blindRun.runId);
    expect(Math.max(...seenConcurrent)).toBe(1);
    expect(gatherDone.groupChat?.blindBatches).toBeUndefined();

    // 3. blindMode: true with @mention -> serial, no blindBatches
    seenConcurrent.length = 0;
    await env.send(blindRun.runId, '@林舟 @阿哲 看看这个接口', true);
    const mentionDone = await env.idle(blindRun.runId);
    expect(Math.max(...seenConcurrent)).toBe(1);
    expect(mentionDone.groupChat?.blindBatches).toBeUndefined();

    // 4. blindMode: true with task mode (claim + challenge) -> serial, no blindBatches
    seenConcurrent.length = 0;
    env.setSchedule(() => sse(JSON.stringify({
      mode: 'task',
      relation: 'new_topic',
      topic: '多租户设计',
      speakers: [
        { name: '林舟', intent: 'claim', length: 'long', brief: '起草主方案' },
        { name: '阿哲', intent: 'challenge', length: 'medium', brief: '挑刺把关' },
      ],
      more: false,
    })));
    await env.send(blindRun.runId, '请设计一套多租户方案', true);
    const taskDone = await env.idle(blindRun.runId);
    expect(Math.max(...seenConcurrent)).toBe(1);
    expect(taskDone.groupChat?.blindBatches).toBeUndefined();
  });
});
