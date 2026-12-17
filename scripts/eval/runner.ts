import fs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { serviceCatalog } from '../../src/shared/serviceCatalog';
import {
  runRoundtableBlindBaseline,
  runSingleCritiqueBaseline,
  runSingleDirectBaseline,
  type BaselineRunnerConfig,
} from './baselines';
import { buildEvalReport, type EvalJsonReport, type EvalStopReason } from './report';
import {
  EvalCliGateError,
  benchmarkSuiteSchema,
  evalBaselineValues,
  formatCliHelp,
  parseAndValidateCliArgs,
  type BenchmarkCase,
  type BenchmarkSuite,
  type EvalBaselineId,
  type ParsedEvalCliOptions,
} from './schema';
import { scoreExecutionRecord, summarizeEvalResults, type BaselineExecutionRecord, type ScoredCaseBaseline } from './scorer';

export interface RunEvalContext {
  repoRoot?: string;
  benchmarkSuite?: BenchmarkSuite;
  mockOptions?: BaselineRunnerConfig['mockOptions'];
  baselineExecutors?: Partial<Record<EvalBaselineId, (item: BenchmarkCase, cfg: BaselineRunnerConfig) => Promise<BaselineExecutionRecord>>>;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export interface EvalRunOutput {
  report: EvalJsonReport;
  markdown: string;
  jsonPath: string;
  mdPath: string;
}

function defaultRepoRoot(): string {
  const cwd = process.cwd();
  if (fs.existsSync(join(cwd, 'docs/evaluations/benchmark-v1.json'))) return cwd;
  // 在 CommonJS 内存编译模式下 __dirname 可用
  if (typeof __dirname === 'string') {
    const candidate = resolve(__dirname, '../..');
    if (fs.existsSync(join(candidate, 'docs/evaluations/benchmark-v1.json'))) return candidate;
  }
  return cwd;
}

export function loadBenchmarkSuite(repoRoot: string): BenchmarkSuite {
  const filePath = join(repoRoot, 'docs/evaluations/benchmark-v1.json');
  const raw = fs.readFileSync(filePath, 'utf8');
  return benchmarkSuiteSchema.parse(JSON.parse(raw));
}

function appDataDir(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support');
  if (process.platform === 'win32') return process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  return process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
}

function protectedDataFolders(): string[] {
  const base = appDataDir();
  return ['ai-roundtable', 'ai-roundtable-trial'].flatMap(name => {
    const full = join(base, name);
    try {
      return [full, fs.realpathSync(full)];
    } catch {
      return [full];
    }
  });
}

export function assertSafeOutPrefix(outPrefix: string, repoRoot: string): string {
  const trimmed = outPrefix.trim();
  if (!trimmed || trimmed.endsWith('/') || trimmed.endsWith('\\')) {
    throw new EvalCliGateError('--out 必须是包含文件名前缀的路径（例如 docs/evaluations/mock-rehearsal-report）。');
  }
  const resolved = isAbsolute(trimmed) ? resolve(trimmed) : resolve(repoRoot, trimmed);
  const protectedDirs = protectedDataFolders();
  const isInside = (target: string) =>
    protectedDirs.some(folder => {
      const a = target.toLowerCase();
      const b = folder.toLowerCase();
      return a === b || a.startsWith(b + sep);
    });
  if (isInside(resolved)) {
    throw new EvalCliGateError('禁止将评测输出写入应用数据目录（ai-roundtable / ai-roundtable-trial）。');
  }
  const parent = dirname(resolved);
  if (fs.existsSync(parent)) {
    if (isInside(fs.realpathSync(parent))) {
      throw new EvalCliGateError('禁止通过符号链接将评测输出写入应用数据目录。');
    }
  }
  return resolved;
}

export function selectCases(
  suite: BenchmarkSuite,
  options: Extract<ParsedEvalCliOptions, { kind: 'run' }>,
): BenchmarkCase[] {
  let pool = [...suite.cases];

  if (options.cases) {
    const byId = new Map(suite.cases.map(item => [item.id, item]));
    const picked: BenchmarkCase[] = [];
    for (const id of options.cases) {
      const found = byId.get(id);
      if (!found) {
        throw new EvalCliGateError(`--cases 指定了不存在的题号 "${id}"。`);
      }
      if (!picked.some(item => item.id === found.id)) {
        picked.push(found);
      }
    }
    pool = picked;
  }

  if (options.categories) {
    const allowed = new Set(options.categories);
    pool = pool.filter(item => allowed.has(item.category));
  }

  if (options.maxCases !== undefined) {
    pool = pool.slice(0, options.maxCases);
  }

  if (pool.length === 0) {
    throw new EvalCliGateError('筛选后的评测题目数量为 0，请调整 --cases / --category / --max-cases 条件。');
  }

  return pool;
}

function makeBudgetStoppedRecord(item: BenchmarkCase, baseline: EvalBaselineId): BaselineExecutionRecord {
  return {
    caseId: item.id,
    category: item.category,
    baseline,
    status: 'budget_stopped',
    calls: 0,
    reportedUsageCalls: 0,
    unknownUsageCalls: 0,
    cacheReportedCalls: 0,
    inputTokens: null,
    outputTokens: null,
    cacheHitTokens: null,
    cacheReportedInputTokens: 0,
    latencyMs: 0,
    finalAnswer: '',
  };
}

export async function runEvaluation(
  options: Extract<ParsedEvalCliOptions, { kind: 'run' }>,
  ctx: RunEvalContext = {},
): Promise<EvalRunOutput> {
  const repoRoot = ctx.repoRoot ?? defaultRepoRoot();
  const suite = ctx.benchmarkSuite ?? loadBenchmarkSuite(repoRoot);
  const selectedCases = selectCases(suite, options);

  const defaultPrefix = join(
    tmpdir(),
    'ai-roundtable-eval',
    `eval-report-${new Date().toISOString().replace(/[:.]/g, '-')}`,
  );
  const resolvedPrefix = assertSafeOutPrefix(options.outPrefix ?? defaultPrefix, repoRoot);

  const runnerConfig: BaselineRunnerConfig = {
    mode: options.mode,
    providerId: options.providerId,
    modelId: options.modelId,
    maxOutputTokens: options.maxOutputTokens,
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    cases: selectedCases,
    ...(ctx.mockOptions ? { mockOptions: ctx.mockOptions } : {}),
  };

  const executors: Record<
    EvalBaselineId,
    (item: BenchmarkCase, cfg: BaselineRunnerConfig) => Promise<BaselineExecutionRecord>
  > = {
    'single-direct': ctx.baselineExecutors?.['single-direct'] ?? runSingleDirectBaseline,
    'single-critique': ctx.baselineExecutors?.['single-critique'] ?? runSingleCritiqueBaseline,
    'roundtable-blind': ctx.baselineExecutors?.['roundtable-blind'] ?? runRoundtableBlindBaseline,
  };

  let consumedTokens = 0;
  let stoppedReason: EvalStopReason = 'completed';
  const rawRecords: BaselineExecutionRecord[] = [];
  const startedCaseIds: string[] = [];
  const skippedCaseIds: string[] = [];

  for (let cIndex = 0; cIndex < selectedCases.length; cIndex += 1) {
    const item = selectedCases[cIndex]!;
    if (options.maxTokens !== undefined && consumedTokens >= options.maxTokens) {
      stoppedReason = 'token_budget_reached';
      skippedCaseIds.push(...selectedCases.slice(cIndex).map(c => c.id));
      break;
    }

    startedCaseIds.push(item.id);
    let abortedMidCase = false;

    for (let bIndex = 0; bIndex < evalBaselineValues.length; bIndex += 1) {
      const baseline = evalBaselineValues[bIndex]!;
      if (options.maxTokens !== undefined && consumedTokens >= options.maxTokens) {
        stoppedReason = 'token_budget_reached';
        rawRecords.push(makeBudgetStoppedRecord(item, baseline));
        abortedMidCase = true;
        continue;
      }

      const rec = await executors[baseline](item, runnerConfig);
      rawRecords.push(rec);
      consumedTokens += (rec.inputTokens ?? 0) + (rec.outputTokens ?? 0);

      if (options.maxTokens !== undefined && consumedTokens >= options.maxTokens) {
        stoppedReason = 'token_budget_reached';
        if (bIndex < evalBaselineValues.length - 1) {
          for (const restBaseline of evalBaselineValues.slice(bIndex + 1)) {
            rawRecords.push(makeBudgetStoppedRecord(item, restBaseline));
          }
          abortedMidCase = true;
        }
        break;
      }
    }

    if (abortedMidCase || (options.maxTokens !== undefined && consumedTokens >= options.maxTokens)) {
      stoppedReason = 'token_budget_reached';
      if (cIndex + 1 < selectedCases.length) {
        skippedCaseIds.push(...selectedCases.slice(cIndex + 1).map(c => c.id));
      }
      break;
    }
  }

  const caseMap = new Map(selectedCases.map(item => [item.id, item]));
  const scoredRows: ScoredCaseBaseline[] = rawRecords.map(rec =>
    scoreExecutionRecord(caseMap.get(rec.caseId)!, rec),
  );
  const summary = summarizeEvalResults(suite.cases.length, startedCaseIds, scoredRows);

  const serviceName = serviceCatalog.find(s => s.id === options.providerId)?.name ?? options.providerId;
  const providerLabel =
    options.mode === 'mock'
      ? `EvalMockProvider (模拟 ${serviceName} · 经 CompatibleProvider SSE 管线)`
      : `${serviceName} (${options.providerId})`;

  const { json, markdown } = buildEvalReport({
    mode: options.mode,
    benchmarkVersion: suite.version,
    benchmarkName: suite.name,
    totalCasesInSuite: suite.cases.length,
    providerId: options.providerId,
    providerLabel,
    modelId: options.mode === 'mock' ? `${options.modelId} [mock]` : options.modelId,
    maxOutputTokens: options.maxOutputTokens,
    maxTokensBudget: options.maxTokens ?? null,
    consumedTokens,
    stoppedReason,
    selectedCaseIds: selectedCases.map(c => c.id),
    skippedCaseIds,
    summary,
    results: scoredRows,
    caseMap,
    secrets: [options.apiKey],
  });

  const jsonPath = `${resolvedPrefix}.json`;
  const mdPath = `${resolvedPrefix}.md`;
  fs.mkdirSync(dirname(resolvedPrefix), { recursive: true });
  fs.writeFileSync(jsonPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
  fs.writeFileSync(mdPath, markdown, 'utf8');

  return { report: json, markdown, jsonPath, mdPath };
}

export async function runCli(
  argv: readonly string[],
  ctx: RunEvalContext = {},
): Promise<number> {
  const out = ctx.stdout ?? (line => console.log(line));
  const err = ctx.stderr ?? (line => console.error(line));

  let parsed: ParsedEvalCliOptions;
  try {
    parsed = parseAndValidateCliArgs(argv, process.env);
  } catch (error) {
    if (error instanceof EvalCliGateError) {
      err(`已拒绝：${error.message}`);
      err('');
      err(formatCliHelp());
      return error.exitCode;
    }
    throw error;
  }

  if (parsed.kind === 'help') {
    out(formatCliHelp());
    return 0;
  }

  try {
    const result = await runEvaluation(parsed, ctx);
    const { metadata, summary } = result.report;
    const pct = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);

    out(`【${metadata.mode === 'mock' ? 'MOCK 演练' : '真实受控评测'}】已完成`);
    out(`  模式声明：${metadata.modeBanner}`);
    out(`  停止原因：${metadata.stoppedReason}（累计消耗 ${metadata.consumedTokens} tokens）`);
    out(`  对照样本：${summary.fairComparisonCaseIds.length} 题完整对比，跳过 ${metadata.skippedCaseIds.length} 题`);
    for (const baseline of evalBaselineValues) {
      const s = summary.baselines[baseline];
      out(
        `  - ${baseline}: 缺陷检出 ${pct(s.groundTruthRecall)} (${s.groundTruthDefectsDetected}/${s.groundTruthDefectsTotal}) | 误报 ${pct(s.falsePositiveRate)} | 总Token ${s.totalTokens ?? '未上报'} | P50 ${s.latencyP50Ms ?? '—'}ms`,
      );
    }
    out(`  JSON 报告：${result.jsonPath}`);
    out(`  MD 报告：  ${result.mdPath}`);
    return 0;
  } catch (error) {
    if (error instanceof EvalCliGateError) {
      err(`已拒绝：${error.message}`);
      return error.exitCode;
    }
    err(`评测执行失败：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
