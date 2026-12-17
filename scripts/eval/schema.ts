import { z } from 'zod';
import { serviceCatalog, type CatalogService, catalogHas, discoverable } from '../../src/shared/serviceCatalog';
import { looksLikeApiKey } from '../../src/shared/schemas/common';

export const evalCategoryValues = ['code-audit', 'prd-audit', 'open-tradeoff', 'simple-control'] as const;
export type EvalCategory = (typeof evalCategoryValues)[number];

export const evalBaselineValues = ['single-direct', 'single-critique', 'roundtable-blind'] as const;
export type EvalBaselineId = (typeof evalBaselineValues)[number];

export const evalModeValues = ['mock', 'paid'] as const;
export type EvalMode = (typeof evalModeValues)[number];

export const evalSeverityValues = ['high', 'medium'] as const;
export type EvalSeverity = (typeof evalSeverityValues)[number];

export const groundTruthDefectSchema = z.object({
  id: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  severity: z.enum(evalSeverityValues),
  /** 二维 AND-of-OR 技术信号组：所有内层组均至少命中一项才判为客观检出，防长度偏见。 */
  signalGroups: z.array(z.array(z.string().trim().min(1)).min(1)).min(2),
}).strict();
export type GroundTruthDefect = z.infer<typeof groundTruthDefectSchema>;

export const falsePositiveTrapSchema = z.object({
  id: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  /** 该安全/合理实现的核心标识词。 */
  targetSignals: z.array(z.string().trim().min(1)).min(1),
  /** 同一分句内指向故障/漏洞的指控词。 */
  accusationSignals: z.array(z.string().trim().min(1)).min(1),
  /** 同一分句内明确表示“安全/无需修改/不是漏洞”的豁免词（默认由计分器补充通用豁免词）。 */
  exonerationSignals: z.array(z.string().trim().min(1)).optional(),
}).strict();
export type FalsePositiveTrap = z.infer<typeof falsePositiveTrapSchema>;

export const rubricDimensionSchema = z.object({
  id: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  signalGroups: z.array(z.array(z.string().trim().min(1)).min(1)).min(1),
}).strict();
export type RubricDimension = z.infer<typeof rubricDimensionSchema>;

const baseCaseFields = {
  id: z.string().trim().regex(/^[CPTS]\d{2}$/u),
  title: z.string().trim().min(1),
  /** 用于 Mock 引擎与日志识别的题目原文唯一片段（必须是 prompt 的子串）。 */
  promptAnchor: z.string().trim().min(4),
  prompt: z.string().trim().min(20),
};

export const groundTruthAuditCaseSchema = z.object({
  ...baseCaseFields,
  category: z.enum(['code-audit', 'prd-audit']),
  groundTruthDefects: z.array(groundTruthDefectSchema).min(3).max(6),
  falsePositiveTraps: z.array(falsePositiveTrapSchema).min(1).max(3),
}).strict();

export const openOrSimpleCaseSchema = z.object({
  ...baseCaseFields,
  category: z.enum(['open-tradeoff', 'simple-control']),
  rubricDimensions: z.array(rubricDimensionSchema).min(3).max(6),
}).strict();

export type GroundTruthAuditCase = z.infer<typeof groundTruthAuditCaseSchema>;
export type OpenOrSimpleCase = z.infer<typeof openOrSimpleCaseSchema>;
export type BenchmarkCase = GroundTruthAuditCase | OpenOrSimpleCase;

export function isGroundTruthCase(item: BenchmarkCase): item is GroundTruthAuditCase {
  return item.category === 'code-audit' || item.category === 'prd-audit';
}

export const benchmarkCaseSchema: z.ZodType<BenchmarkCase> = z.union([
  groundTruthAuditCaseSchema,
  openOrSimpleCaseSchema,
]).superRefine((item, ctx) => {
  if (!item.prompt.includes(item.promptAnchor)) {
    ctx.addIssue({ code: 'custom', message: `题目 ${item.id} 的 promptAnchor 必须是 prompt 的子串` });
  }
});

export const benchmarkSuiteSchema = z.object({
  version: z.literal('1.0.0'),
  name: z.string().trim().min(1),
  description: z.string().trim().min(1),
  cases: z.array(benchmarkCaseSchema).length(24),
}).strict().superRefine((suite, ctx) => {
  const ids = new Set<string>();
  const anchors = new Set<string>();
  const counts: Record<EvalCategory, number> = {
    'code-audit': 0,
    'prd-audit': 0,
    'open-tradeoff': 0,
    'simple-control': 0,
  };
  for (const item of suite.cases) {
    if (ids.has(item.id)) {
      ctx.addIssue({ code: 'custom', message: `重复的题目编号: ${item.id}` });
    }
    ids.add(item.id);
    if (anchors.has(item.promptAnchor)) {
      ctx.addIssue({ code: 'custom', message: `重复的 promptAnchor: ${item.promptAnchor}` });
    }
    anchors.add(item.promptAnchor);
    counts[item.category] += 1;
  }
  if (counts['code-audit'] !== 7) ctx.addIssue({ code: 'custom', message: `code-audit 须为 7 题，当前 ${counts['code-audit']}` });
  if (counts['prd-audit'] !== 7) ctx.addIssue({ code: 'custom', message: `prd-audit 须为 7 题，当前 ${counts['prd-audit']}` });
  if (counts['open-tradeoff'] !== 6) ctx.addIssue({ code: 'custom', message: `open-tradeoff 须为 6 题，当前 ${counts['open-tradeoff']}` });
  if (counts['simple-control'] !== 4) ctx.addIssue({ code: 'custom', message: `simple-control 须为 4 题，当前 ${counts['simple-control']}` });
  const groundTruthCount = counts['code-audit'] + counts['prd-audit'];
  if (groundTruthCount < Math.ceil(suite.cases.length * 0.5)) {
    ctx.addIssue({ code: 'custom', message: `Ground-Truth 客观题占比不得低于 50%，当前 ${groundTruthCount}/${suite.cases.length}` });
  }
});
export type BenchmarkSuite = z.infer<typeof benchmarkSuiteSchema>;

/** 兼容用户传入的简写别名（如 zhipu -> glm, baidu -> ernie），并严格拒绝内置 8 家以外的服务。 */
const providerAliases: Readonly<Record<string, string>> = {
  deepseek: 'deepseek',
  doubao: 'doubao',
  qwen: 'qwen',
  kimi: 'kimi',
  glm: 'glm',
  zhipu: 'glm',
  ernie: 'ernie',
  baidu: 'ernie',
  hunyuan: 'hunyuan',
  minimax: 'minimax',
};

export function resolveCatalogService(rawProviderId: string): CatalogService | undefined {
  const normalized = rawProviderId.trim().toLowerCase();
  const canonicalId = providerAliases[normalized];
  if (!canonicalId) return undefined;
  return serviceCatalog.find(service => service.id === canonicalId);
}

export const SUPPORTED_EVAL_PROVIDERS_TEXT =
  'deepseek / doubao / qwen / kimi / glm(zhipu) / ernie(baidu) / hunyuan / minimax';

export type ParsedEvalCliOptions =
  | { kind: 'help' }
  | {
      kind: 'run';
      mode: EvalMode;
      providerId: string;
      modelId: string;
      maxTokens?: number;
      maxOutputTokens: number;
      cases?: string[];
      categories?: EvalCategory[];
      maxCases?: number;
      outPrefix?: string;
      apiKey?: string;
    };

export class EvalCliGateError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = 'EvalCliGateError';
  }
}

export const DEFAULT_MAX_OUTPUT_TOKENS = 1536;
export const EVAL_API_KEY_ENV = 'AI_ROUNDTABLE_EVAL_API_KEY';

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^\d+$/u.test(raw)) {
    throw new EvalCliGateError(`参数 ${flagName} 必须是正整数，当前收到 "${raw}"。`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new EvalCliGateError(`参数 ${flagName} 必须是正整数，当前收到 "${raw}"。`);
  }
  return value;
}

/**
 * 解析并强制执行 D194 外置评测 CLI 门禁：
 * - 不传 `--mock` 且不传 `--paid-ok`：拒绝，退出码 2，0 网络请求；
 * - 同时传 `--mock` 与 `--paid-ok`：拒绝，退出码 2，0 网络请求；
 * - 传 `--paid-ok` 时强制校验内置 8 家服务、`modelPattern`、`--max-tokens` 与环境变量 API Key；
 * - 严禁通过命令行参数传入裸 API Key（防进程参数与 shell 历史泄漏）。
 */
export function parseAndValidateCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParsedEvalCliOptions {
  if (argv.includes('--help') || argv.includes('-h')) {
    return { kind: 'help' };
  }

  let mock = false;
  let paidOk = false;
  let providerRaw: string | undefined;
  let modelRaw: string | undefined;
  let maxTokensRaw: string | undefined;
  let maxOutputTokensRaw: string | undefined;
  let casesRaw: string | undefined;
  let categoryRaw: string | undefined;
  let maxCasesRaw: string | undefined;
  let outRaw: string | undefined;

  const valueFlags = new Set([
    '--provider',
    '--model',
    '--max-tokens',
    '--max-output-tokens',
    '--cases',
    '--category',
    '--max-cases',
    '--out',
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--mock') {
      mock = true;
      continue;
    }
    if (arg === '--paid-ok') {
      paidOk = true;
      continue;
    }
    if (arg === '--api-key' || arg.startsWith('--api-key=')) {
      throw new EvalCliGateError(`禁止在命令行参数中直接传递明文 Key，请通过环境变量 ${EVAL_API_KEY_ENV} 提供。`);
    }
    let flag = arg;
    let inlineValue: string | undefined;
    const eqIndex = arg.indexOf('=');
    if (arg.startsWith('--') && eqIndex > 0) {
      flag = arg.slice(0, eqIndex);
      inlineValue = arg.slice(eqIndex + 1);
    }
    if (!valueFlags.has(flag)) {
      throw new EvalCliGateError(`未知参数 "${arg}"。请使用 --help 查看用法。`);
    }
    const nextValue = inlineValue ?? argv[++i];
    if (nextValue === undefined || (inlineValue === undefined && nextValue.startsWith('--'))) {
      throw new EvalCliGateError(`参数 ${flag} 缺少取值。`);
    }
    switch (flag) {
      case '--provider': providerRaw = nextValue.trim(); break;
      case '--model': modelRaw = nextValue.trim(); break;
      case '--max-tokens': maxTokensRaw = nextValue.trim(); break;
      case '--max-output-tokens': maxOutputTokensRaw = nextValue.trim(); break;
      case '--cases': casesRaw = nextValue.trim(); break;
      case '--category': categoryRaw = nextValue.trim(); break;
      case '--max-cases': maxCasesRaw = nextValue.trim(); break;
      case '--out': outRaw = nextValue.trim(); break;
    }
  }

  if (!mock && !paidOk) {
    throw new EvalCliGateError(
      '必须显式指定运行模式：--mock（离线零费用演练）或 --paid-ok（受控真实付费评测）。默认拒绝发起任何网络请求。',
    );
  }
  if (mock && paidOk) {
    throw new EvalCliGateError('--mock 与 --paid-ok 互斥，不能同时传入。');
  }

  const maxOutputTokens = maxOutputTokensRaw !== undefined
    ? parsePositiveInt(maxOutputTokensRaw, '--max-output-tokens')
    : DEFAULT_MAX_OUTPUT_TOKENS;
  const maxTokens = maxTokensRaw !== undefined ? parsePositiveInt(maxTokensRaw, '--max-tokens') : undefined;
  const maxCases = maxCasesRaw !== undefined ? parsePositiveInt(maxCasesRaw, '--max-cases') : undefined;

  let cases: string[] | undefined;
  if (casesRaw !== undefined) {
    cases = casesRaw.split(',').map(item => item.trim()).filter(Boolean);
    if (!cases.length) throw new EvalCliGateError('--cases 不能为空。');
  }

  let categories: EvalCategory[] | undefined;
  if (categoryRaw !== undefined) {
    const rawList = categoryRaw.split(',').map(item => item.trim()).filter(Boolean);
    if (!rawList.length) throw new EvalCliGateError('--category 不能为空。');
    for (const item of rawList) {
      if (!(evalCategoryValues as readonly string[]).includes(item)) {
        throw new EvalCliGateError(`不支持的类别 "${item}"，可选值为：${evalCategoryValues.join('、')}。`);
      }
    }
    categories = rawList as EvalCategory[];
  }

  if (mock) {
    const providerId = providerRaw ? (resolveCatalogService(providerRaw)?.id ?? 'deepseek') : 'deepseek';
    if (providerRaw && !resolveCatalogService(providerRaw)) {
      throw new EvalCliGateError(
        `不支持的服务 "${providerRaw}"。仅允许内置 8 家服务：${SUPPORTED_EVAL_PROVIDERS_TEXT}。`,
      );
    }
    const modelId = modelRaw || 'deepseek-flash';
    return {
      kind: 'run',
      mode: 'mock',
      providerId,
      modelId,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      maxOutputTokens,
      ...(cases ? { cases } : {}),
      ...(categories ? { categories } : {}),
      ...(maxCases !== undefined ? { maxCases } : {}),
      ...(outRaw ? { outPrefix: outRaw } : {}),
    };
  }

  // --paid-ok 强门禁校验
  if (!providerRaw) {
    throw new EvalCliGateError(`--paid-ok 模式必须指定 --provider <id>（可选：${SUPPORTED_EVAL_PROVIDERS_TEXT}）。`);
  }
  const service = resolveCatalogService(providerRaw);
  if (!service) {
    throw new EvalCliGateError(
      `服务 "${providerRaw}" 不在内置 8 家目录中（严禁 OpenAI / Anthropic / Gemini 或未登记端点）。可选服务：${SUPPORTED_EVAL_PROVIDERS_TEXT}。`,
    );
  }
  if (!modelRaw) {
    throw new EvalCliGateError(`--paid-ok 模式必须指定 --model <id>（需符合 ${service.name} 的命名规范）。`);
  }
  if (looksLikeApiKey(modelRaw) || /\s|\p{Cc}/u.test(modelRaw)) {
    throw new EvalCliGateError('传入的 --model 非法或疑似包含 API Key，已拒绝执行。');
  }
  if (!service.modelPattern.test(modelRaw) || (!catalogHas(service, modelRaw) && !discoverable(service, modelRaw))) {
    throw new EvalCliGateError(
      `模型 "${modelRaw}" 不符合服务 ${service.name}（${service.id}）的 modelPattern 或受限通用对话规则，已拒绝。`,
    );
  }
  if (maxTokens === undefined) {
    throw new EvalCliGateError('--paid-ok 模式必须传入正整数预算上限 --max-tokens <N>（例如 --max-tokens 120000）。');
  }
  const apiKey = env[EVAL_API_KEY_ENV]?.trim();
  if (!apiKey || /\s|\p{Cc}/u.test(apiKey)) {
    throw new EvalCliGateError(
      `--paid-ok 模式未检测到有效环境变量 ${EVAL_API_KEY_ENV}。评测工具绝不读取应用数据库或系统钥匙串。`,
    );
  }

  return {
    kind: 'run',
    mode: 'paid',
    providerId: service.id,
    modelId: modelRaw,
    maxTokens,
    maxOutputTokens,
    ...(cases ? { cases } : {}),
    ...(categories ? { categories } : {}),
    ...(maxCases !== undefined ? { maxCases } : {}),
    ...(outRaw ? { outPrefix: outRaw } : {}),
    apiKey,
  };
}

export function formatCliHelp(): string {
  return [
    'AI Roundtable 外置受控评测 CLI（D194 · Ground-Truth Rubric Benchmark）',
    '',
    '用法：',
    '  pnpm eval --mock [--out <路径前缀>] [--cases C01,P01] [--category code-audit] [--max-cases N] [--max-tokens N]',
    '  AI_ROUNDTABLE_EVAL_API_KEY=<你的Key> pnpm eval --paid-ok --provider <服务> --model <模型> --max-tokens <上限> [选项]',
    '',
    '必选模式（二选一，缺省或同传均拒绝，退出码 2）：',
    '  --mock                    离线确定性演练模式（0 网络请求、0 费用，验证评测管线与计分口径）',
    '  --paid-ok                 受控真实模型模式（必须同时提供 --provider、--model、--max-tokens 与环境变量 Key）',
    '',
    '受控与过滤选项：',
    `  --provider <id>           内置 8 家服务之一：${SUPPORTED_EVAL_PROVIDERS_TEXT}`,
    '  --model <id>              符合对应服务 modelPattern 的模型 ID',
    '  --max-tokens <N>          总 Token 预算上限（正整数；达到上限立即优雅熔断并停止后续题目）',
    '  --max-output-tokens <N>   单次调用输出上限，三组基线严格一致（默认 1536）',
    '  --cases <id1,id2>         只运行指定题号（如 C01,P01,S01）',
    '  --category <分类>         按类别过滤：code-audit | prd-audit | open-tradeoff | simple-control',
    '  --max-cases <N>           最多运行前 N 题',
    '  --out <路径前缀>          输出 <前缀>.json 与 <前缀>.md（禁止写入应用数据目录）',
    '  -h, --help                显示本说明',
  ].join('\n');
}

/** 防止错误、日志或报告意外回显 Key 或常见密钥格式。 */
export function sanitizeSensitiveText(text: string, secrets: readonly (string | undefined)[] = []): string {
  let sanitized = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      sanitized = sanitized.split(secret).join('[REDACTED]');
    }
  }
  return sanitized
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED]')
    .replace(/AIza[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
    .replace(/gh[pousr]_[A-Za-z0-9_]{20,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTED]');
}
