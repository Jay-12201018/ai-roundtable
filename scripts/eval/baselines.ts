import { randomUUID } from 'node:crypto';
import { createPublicMessagesBuilder } from '../../src/main/context/wirePublicContext';
import { Database } from '../../src/main/database/Database';
import { HostService } from '../../src/main/host/HostService';
import { ProviderRegistry } from '../../src/main/providers/ProviderRegistry';
import type { ProviderAdapter, ProviderMessage } from '../../src/main/providers/types';
import { KeyService, createMemoryKeyBackend } from '../../src/main/security/KeyService';
import { RunService } from '../../src/main/services/RunService';
import { ProviderSettingsService } from '../../src/main/settings/ProviderSettingsService';
import { groupChatWorkflowSnapshot } from '../../src/shared/schemas/groupChat';
import { catalogHas, serviceCatalog } from '../../src/shared/serviceCatalog';
import { EvalMockProvider, createEvalMockTransport } from './evalMockProvider';
import { sanitizeSensitiveText, type BenchmarkCase, type EvalMode } from './schema';
import type { BaselineExecutionRecord, UsageRowEvidence } from './scorer';

export interface BaselineRunnerConfig {
  mode: EvalMode;
  providerId: string;
  modelId: string;
  maxOutputTokens: number;
  apiKey?: string;
  cases: readonly BenchmarkCase[];
  mockOptions?: {
    tokenDelayMs?: number;
    omitCacheUsage?: boolean;
    failCaseIds?: ReadonlySet<string>;
  };
}

interface EnvBundle {
  db: Database;
  registry: ProviderRegistry;
  providerRecordId: string;
  effectiveOutputLimit: number;
  close: () => void;
}

const SINGLE_DIRECT_SYSTEM_PROMPT = [
  '你是一名严谨的资深软件架构师与质量评审专家。',
  '请严格依据用户提供的代码片段、PRD 文档或问题约束作答：',
  '1. 指出所有真实存在的缺陷、安全漏洞、并发竞态、数值矛盾或逻辑冲突；',
  '2. 对确系规范安全的实现明确说明原因或保持克制，切勿臆测或误报正常设计；',
  '3. 若为开放权衡题或直接工程实现题，直接给出结构化、可落地的精准答案。',
].join('\n');

const SINGLE_CRITIQUE_STEP2_SYSTEM_PROMPT = [
  '你是一名独立自检批判与修订助手。',
  '你的任务是严格复核上一轮初稿：',
  '1. 补充初稿遗漏的隐蔽缺陷、并发边界、算术/权限矛盾或关键权衡维度；',
  '2. 核实初稿指出的问题中是否有“将安全/合理实现误判为漏洞”的误报，如有则明确纠正并剔除；',
  '3. 输出一份完整、严谨、可直接交付的修订后最终结论。',
].join('\n');

const ROUNDTABLE_MEMBERS = [
  {
    displayName: '架构审视',
    roleTemplateId: '架构审视',
    systemPrompt:
      '负责从系统架构、业务契约、逻辑一致性与核心约束切入独立审视。只基于给定材料提出可验证判断，不杜撰不存在的问题。',
  },
  {
    displayName: '工程与安全审计',
    roleTemplateId: '工程与安全审计',
    systemPrompt:
      '负责从并发竞态、安全漏洞、资源泄漏、事务原子性、数值精度与性能指标边界切入独立审计；对确系规范安全的防御写法保持克制，不盲目误报。',
  },
  {
    displayName: '综合定稿',
    roleTemplateId: '综合定稿',
    systemPrompt:
      '首轮先从落地视角独立补充盲区；在被点名最终定稿时，综合三位成员的独立观点，交叉质疑并消除分歧、剔除无依据的误判，给出严谨可执行的最终定稿。',
  },
] as const;

async function createIsolatedProviderEnv(config: BaselineRunnerConfig): Promise<EnvBundle> {
  const service = serviceCatalog.find(item => item.id === config.providerId);
  if (!service) {
    throw new Error(`未知内置服务 ID: ${config.providerId}`);
  }
  const db = new Database(':memory:');
  await db.initialize();
  const keys = new KeyService(db, createMemoryKeyBackend());

  let registry: ProviderRegistry;
  if (config.mode === 'mock') {
    const mockProvider = new EvalMockProvider({
      cases: config.cases,
      tokenDelayMs: config.mockOptions?.tokenDelayMs ?? 1,
      omitCacheUsage: config.mockOptions?.omitCacheUsage ?? false,
      failCaseIds: config.mockOptions?.failCaseIds,
    });
    registry = new ProviderRegistry(db, keys, {
      transportFactory: createEvalMockTransport(mockProvider, {
        cases: config.cases,
        omitCacheUsage: config.mockOptions?.omitCacheUsage ?? false,
        failCaseIds: config.mockOptions?.failCaseIds,
      }),
    });
  } else {
    // --paid-ok 模式下强制走真实安全传输（createSafeFetch，只允许官方 8 家域名与公钥验证）
    registry = new ProviderRegistry(db, keys);
  }

  const settings = new ProviderSettingsService(db, keys, registry);
  const inCatalog = catalogHas(service, config.modelId);
  const created = await settings.createProvider({
    name: service.name,
    kind: 'compatible',
    baseUrl: service.baseUrl,
    defaultModelId: config.modelId,
    customModels: inCatalog ? [] : [{ id: config.modelId, name: config.modelId }],
  });
  if (!inCatalog) {
    db.saveModelDiscovery(created.id, 'listed', [config.modelId]);
  }
  const credential = config.mode === 'mock' ? 'eval-mock-memory-credential' : config.apiKey!;
  await settings.setKey({ providerId: created.id, apiKey: credential });

  const budget = registry.budget(created.id, config.modelId);
  const effectiveOutputLimit = Math.min(config.maxOutputTokens, budget.maxOutputTokens);

  return {
    db,
    registry,
    providerRecordId: created.id,
    effectiveOutputLimit,
    close: () => {
      db.close();
    },
  };
}

interface SingleCallResult {
  ok: boolean;
  text: string;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheHitTokens: number | null;
  errorCode?: string;
  errorMessage?: string;
}

async function runSingleStreamCall(
  adapter: ProviderAdapter,
  modelId: string,
  outputTokenLimit: number,
  messages: readonly ProviderMessage[],
  secrets: readonly (string | undefined)[],
): Promise<SingleCallResult> {
  const requestId = randomUUID();
  const startedAt = performance.now();
  let text = '';
  let finishReason: string | undefined;
  let usage: { inputTokens: number; outputTokens: number; cacheHitTokens?: number } | undefined;
  let errorCode: string | undefined;
  let errorMessage: string | undefined;

  try {
    for await (const chunk of adapter.streamChat({
      requestId,
      modelId,
      outputTokenLimit,
      messages: [...messages],
    })) {
      if (chunk.type === 'text_delta') {
        text += chunk.text;
      } else if (chunk.type === 'usage') {
        usage = {
          inputTokens: chunk.inputTokens,
          outputTokens: chunk.outputTokens,
          ...(chunk.cacheHitInputTokens !== undefined ? { cacheHitTokens: chunk.cacheHitInputTokens } : {}),
        };
      } else if (chunk.type === 'finish') {
        finishReason = chunk.reason;
      } else if (chunk.type === 'error') {
        errorCode = chunk.error.code;
        errorMessage = sanitizeSensitiveText(chunk.error.message, secrets);
      }
    }
  } catch (error) {
    errorCode = 'internal_error';
    errorMessage = sanitizeSensitiveText(error instanceof Error ? error.message : String(error), secrets);
  }

  const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
  const ok = !errorCode && finishReason !== undefined && finishReason !== 'content_filter';

  return {
    ok,
    text: sanitizeSensitiveText(text, secrets),
    latencyMs,
    inputTokens: usage ? usage.inputTokens : null,
    outputTokens: usage ? usage.outputTokens : null,
    cacheHitTokens: usage?.cacheHitTokens !== undefined ? usage.cacheHitTokens : null,
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
  };
}

export async function runSingleDirectBaseline(
  item: BenchmarkCase,
  config: BaselineRunnerConfig,
): Promise<BaselineExecutionRecord> {
  const secrets = [config.apiKey];
  const env = await createIsolatedProviderEnv(config);
  try {
    const adapter = env.registry.getAdapter(env.providerRecordId, config.modelId);
    const res = await runSingleStreamCall(
      adapter,
      config.modelId,
      env.effectiveOutputLimit,
      [
        { role: 'system', content: SINGLE_DIRECT_SYSTEM_PROMPT },
        { role: 'user', content: item.prompt },
      ],
      secrets,
    );
    const reportedUsageCalls = res.inputTokens !== null && res.outputTokens !== null ? 1 : 0;
    const cacheReportedCalls = res.cacheHitTokens !== null && (res.inputTokens ?? 0) > 0 ? 1 : 0;
    return {
      caseId: item.id,
      category: item.category,
      baseline: 'single-direct',
      status: res.ok ? 'completed' : 'failed',
      ...(res.errorCode ? { errorCode: res.errorCode } : {}),
      ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
      calls: 1,
      reportedUsageCalls,
      unknownUsageCalls: 1 - reportedUsageCalls,
      cacheReportedCalls,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      cacheHitTokens: res.cacheHitTokens,
      cacheReportedInputTokens: cacheReportedCalls ? (res.inputTokens ?? 0) : 0,
      latencyMs: res.latencyMs,
      finalAnswer: res.ok ? res.text : '',
    };
  } finally {
    env.close();
  }
}

export async function runSingleCritiqueBaseline(
  item: BenchmarkCase,
  config: BaselineRunnerConfig,
): Promise<BaselineExecutionRecord> {
  const secrets = [config.apiKey];
  const env = await createIsolatedProviderEnv(config);
  try {
    const adapter = env.registry.getAdapter(env.providerRecordId, config.modelId);
    const step1 = await runSingleStreamCall(
      adapter,
      config.modelId,
      env.effectiveOutputLimit,
      [
        { role: 'system', content: SINGLE_DIRECT_SYSTEM_PROMPT },
        { role: 'user', content: item.prompt },
      ],
      secrets,
    );

    if (!step1.ok) {
      const reported1 = step1.inputTokens !== null && step1.outputTokens !== null ? 1 : 0;
      const cache1 = step1.cacheHitTokens !== null && (step1.inputTokens ?? 0) > 0 ? 1 : 0;
      return {
        caseId: item.id,
        category: item.category,
        baseline: 'single-critique',
        status: 'failed',
        ...(step1.errorCode ? { errorCode: step1.errorCode } : {}),
        ...(step1.errorMessage ? { errorMessage: step1.errorMessage } : {}),
        calls: 1,
        reportedUsageCalls: reported1,
        unknownUsageCalls: 1 - reported1,
        cacheReportedCalls: cache1,
        inputTokens: step1.inputTokens,
        outputTokens: step1.outputTokens,
        cacheHitTokens: step1.cacheHitTokens,
        cacheReportedInputTokens: cache1 ? (step1.inputTokens ?? 0) : 0,
        latencyMs: step1.latencyMs,
        finalAnswer: '',
      };
    }

    const critiquePrompt = [
      `原始问题与材料：\n${item.prompt}`,
      `以下是你的初步回答（初稿）：\n${step1.text}`,
      '请对上述初稿进行严格自检与修订，补充遗漏问题并剔除无依据的误判，给出最终完整结论。',
    ].join('\n\n---\n\n');

    const step2 = await runSingleStreamCall(
      adapter,
      config.modelId,
      env.effectiveOutputLimit,
      [
        { role: 'system', content: SINGLE_CRITIQUE_STEP2_SYSTEM_PROMPT },
        { role: 'user', content: critiquePrompt },
      ],
      secrets,
    );

    const steps = [step1, step2];
    const reportedSteps = steps.filter(s => s.inputTokens !== null && s.outputTokens !== null);
    const cacheSteps = reportedSteps.filter(s => s.cacheHitTokens !== null && (s.inputTokens ?? 0) > 0);
    const inputTokens = reportedSteps.length > 0 ? reportedSteps.reduce((a, s) => a + (s.inputTokens ?? 0), 0) : null;
    const outputTokens = reportedSteps.length > 0 ? reportedSteps.reduce((a, s) => a + (s.outputTokens ?? 0), 0) : null;
    const cacheHitTokens = cacheSteps.length > 0 ? cacheSteps.reduce((a, s) => a + (s.cacheHitTokens ?? 0), 0) : null;
    const cacheReportedInputTokens = cacheSteps.reduce((a, s) => a + (s.inputTokens ?? 0), 0);

    return {
      caseId: item.id,
      category: item.category,
      baseline: 'single-critique',
      status: step2.ok ? 'completed' : 'failed',
      ...(step2.errorCode ? { errorCode: step2.errorCode } : {}),
      ...(step2.errorMessage ? { errorMessage: step2.errorMessage } : {}),
      calls: 2,
      reportedUsageCalls: reportedSteps.length,
      unknownUsageCalls: 2 - reportedSteps.length,
      cacheReportedCalls: cacheSteps.length,
      inputTokens,
      outputTokens,
      cacheHitTokens,
      cacheReportedInputTokens,
      latencyMs: step1.latencyMs + step2.latencyMs,
      finalAnswer: step2.ok ? step2.text : '',
    };
  } finally {
    env.close();
  }
}

export async function runRoundtableBlindBaseline(
  item: BenchmarkCase,
  config: BaselineRunnerConfig,
): Promise<BaselineExecutionRecord> {
  const secrets = [config.apiKey];
  const env = await createIsolatedProviderEnv(config);
  const modelBudget = (modelId: string | null, member: { providerId: string | null }) =>
    member.providerId ? env.registry.budget(member.providerId, modelId!) : undefined;

  const fallbackAdapter = new EvalMockProvider({
    cases: config.cases,
    tokenDelayMs: config.mockOptions?.tokenDelayMs ?? 1,
    omitCacheUsage: config.mockOptions?.omitCacheUsage ?? false,
    failCaseIds: config.mockOptions?.failCaseIds,
  });

  const runService = new RunService(
    env.db,
    fallbackAdapter,
    createPublicMessagesBuilder(modelBudget),
    env.registry,
    member => {
      try {
        return modelBudget(member.modelId, member);
      } catch {
        return undefined;
      }
    },
  );
  const hostService = new HostService(env.db, runService);

  const startedAt = performance.now();
  try {
    const roomId = `eval-room-${item.id}`;
    env.db.insertRoom({ id: roomId, name: `评测圆桌-${item.id}`, objective: item.title });
    ROUNDTABLE_MEMBERS.forEach((member, idx) => {
      env.db.createAgent({
        id: `eval-agent-${item.id}-${idx}`,
        roomId,
        displayName: member.displayName,
        roleTemplateId: member.roleTemplateId,
        systemPrompt: member.systemPrompt,
        providerId: env.providerRecordId,
        modelId: config.modelId,
        enabled: true,
        displayOrder: idx,
      });
    });

    // 首轮导语匹配 openView 语义，不带「大家/各位」避免触发 gather 而跳过盲答批处理
    const round1Task = `请先从各自专业视角独立评估以下问题并给出核心依据与结论：\n\n${item.prompt}`;
    const started = await runService.start({
      roomId,
      task: round1Task,
      workflowSnapshot: { ...groupChatWorkflowSnapshot },
      blindMode: true,
      outputTokenLimit: env.effectiveOutputLimit,
      maxDurationMs: 180_000,
    });
    await runService.waitForIdle(started.runId);

    const afterRound1 = runService.getSnapshot(started.runId);
    const round1DbMessages = env.db.readRunSnapshot(started.runId).messages;
    const round1AgentMessages = round1DbMessages.filter(
      m => m.senderType === 'agent' && m.status === 'completed' && m.content.trim().length > 0,
    );

    if (afterRound1.status === 'completed' && round1AgentMessages.length > 0) {
      await hostService.command({
        kind: 'interject',
        runId: started.runId,
        clientRequestId: `eval-round2-${started.runId}`,
        content: '@综合定稿 请综合以上独立观点、交叉质疑分歧并给出最终结论',
        blindMode: false,
      });
      await runService.waitForIdle(started.runId);
    }

    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    const finalSnapshot = runService.getSnapshot(started.runId);
    const finalDbMessages = env.db.readRunSnapshot(started.runId).messages;
    const usageRows = env.db.listRunUsage(started.runId);
    const usageEvidence: UsageRowEvidence[] = usageRows.map(row => ({
      kind: row.kind,
      state: row.state,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheHitTokens: row.cacheHitTokens,
    }));

    const reported = usageRows.filter(u => u.state === 'reported' && u.inputTokens !== null && u.outputTokens !== null);
    const unknown = usageRows.filter(u => u.state !== 'not_sent' && u.state !== 'reported');
    const cacheRows = reported.filter(u => u.cacheHitTokens !== null && (u.inputTokens ?? 0) > 0);

    const inputTokens = reported.length > 0 ? reported.reduce((a, r) => a + (r.inputTokens ?? 0), 0) : null;
    const outputTokens = reported.length > 0 ? reported.reduce((a, r) => a + (r.outputTokens ?? 0), 0) : null;
    const cacheHitTokens = cacheRows.length > 0 ? cacheRows.reduce((a, r) => a + (r.cacheHitTokens ?? 0), 0) : null;
    const cacheReportedInputTokens = cacheRows.reduce((a, r) => a + (r.inputTokens ?? 0), 0);

    const completedAgentMsgs = finalDbMessages.filter(
      m => m.senderType === 'agent' && m.status === 'completed' && m.content.trim().length > 0,
    );
    const round1Ids = new Set(round1AgentMessages.map(m => m.id));
    const round2SynthesisMsg =
      [...completedAgentMsgs].reverse().find(m => !round1Ids.has(m.id) && m.senderName === '综合定稿') ??
      [...completedAgentMsgs].reverse().find(m => !round1Ids.has(m.id));

    const blindBatchExecuted = (finalSnapshot.groupChat?.blindBatches?.length ?? 0) > 0;
    const round2Succeeded = finalSnapshot.status === 'completed' && round2SynthesisMsg !== undefined;

    return {
      caseId: item.id,
      category: item.category,
      baseline: 'roundtable-blind',
      status: round2Succeeded ? 'completed' : 'failed',
      ...(round2Succeeded
        ? {}
        : {
            errorCode: finalSnapshot.lastFailure?.code ?? 'run_failed',
            errorMessage: sanitizeSensitiveText(
              finalSnapshot.lastFailure?.message ?? '圆桌群聊未能完成首轮盲答与二轮定稿',
              secrets,
            ),
          }),
      calls: usageRows.length,
      reportedUsageCalls: reported.length,
      unknownUsageCalls: unknown.length,
      cacheReportedCalls: cacheRows.length,
      inputTokens,
      outputTokens,
      cacheHitTokens,
      cacheReportedInputTokens,
      latencyMs,
      finalAnswer: round2Succeeded ? sanitizeSensitiveText(round2SynthesisMsg.content, secrets) : '',
      blindBatchExecuted,
      round1Speakers: round1AgentMessages.map(m => ({
        speaker: m.senderName,
        contentLength: m.content.length,
      })),
      usageRows: usageEvidence,
    };
  } finally {
    await runService.shutdown().catch(() => {});
    env.close();
  }
}
