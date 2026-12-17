import type { BenchmarkCase, EvalBaselineId, EvalMode } from './schema';
import { evalBaselineValues, sanitizeSensitiveText } from './schema';
import type { BaselineAggregateSummary, EvalSummaryResult, ScoredCaseBaseline } from './scorer';

export type EvalStopReason = 'completed' | 'token_budget_reached';

export interface EvalReportMetadata {
  generatedAt: string;
  mode: EvalMode;
  modeBanner: string;
  benchmarkVersion: string;
  benchmarkName: string;
  providerId: string;
  providerLabel: string;
  modelId: string;
  maxOutputTokens: number;
  maxTokensBudget: number | null;
  consumedTokens: number;
  stoppedReason: EvalStopReason;
  selectedCaseIds: string[];
  skippedCaseIds: string[];
}

export interface EvalJsonReport {
  metadata: EvalReportMetadata;
  summary: EvalSummaryResult;
  results: ScoredCaseBaseline[];
}

const MODE_BANNERS: Record<EvalMode, string> = {
  mock: 'MOCK REHEARSAL · 仅验证评测管线与计分口径，不作为真实模型质量优势证据',
  paid: 'PAID REAL EVALUATION · 受控真实模型量化评测报告',
};

const BASELINE_LABELS: Record<EvalBaselineId, string> = {
  'single-direct': 'single-direct（单模型直出）',
  'single-critique': 'single-critique（单模型自评修订）',
  'roundtable-blind': 'roundtable-blind（三角色并行盲答+定稿）',
};

const CATEGORY_LABELS: Record<string, string> = {
  'code-audit': '代码审查（Ground-Truth）',
  'prd-audit': 'PRD/架构核查（Ground-Truth）',
  'open-tradeoff': '多视角开放权衡',
  'simple-control': '简单直答反例对照',
};

const pct = (value: number | null): string => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);
const num = (value: number | null): string => (value === null ? '未上报' : value.toLocaleString('en-US'));
const ms = (value: number | null): string => (value === null ? '—' : `${value} ms`);

function formatCacheHitCell(summary: BaselineAggregateSummary): string {
  if (summary.cacheHitRate === null || summary.cacheReportedCalls === 0 || summary.cacheReportedInputTokens === 0) {
    return '未上报';
  }
  return `${(summary.cacheHitRate * 100).toFixed(1)}% (${summary.cacheHitTokens?.toLocaleString('en-US') ?? 0}/${summary.cacheReportedInputTokens.toLocaleString('en-US')})`;
}

function formatTotalTokensCell(summary: BaselineAggregateSummary): string {
  if (summary.totalTokens === null) return '未上报';
  const suffix = summary.usageCompleteness === 'partial' ? '（部分上报）' : '';
  return `${summary.totalTokens.toLocaleString('en-US')}${suffix}`;
}

export function buildEvalReport(input: {
  mode: EvalMode;
  benchmarkVersion: string;
  benchmarkName: string;
  totalCasesInSuite: number;
  providerId: string;
  providerLabel: string;
  modelId: string;
  maxOutputTokens: number;
  maxTokensBudget: number | null;
  consumedTokens: number;
  stoppedReason: EvalStopReason;
  selectedCaseIds: string[];
  skippedCaseIds: string[];
  summary: EvalSummaryResult;
  results: ScoredCaseBaseline[];
  caseMap?: ReadonlyMap<string, BenchmarkCase>;
  secrets?: readonly (string | undefined)[];
}): { json: EvalJsonReport; markdown: string } {
  const metadata: EvalReportMetadata = {
    generatedAt: new Date().toISOString(),
    mode: input.mode,
    modeBanner: MODE_BANNERS[input.mode],
    benchmarkVersion: input.benchmarkVersion,
    benchmarkName: input.benchmarkName,
    providerId: input.providerId,
    providerLabel: input.providerLabel,
    modelId: input.modelId,
    maxOutputTokens: input.maxOutputTokens,
    maxTokensBudget: input.maxTokensBudget,
    consumedTokens: input.consumedTokens,
    stoppedReason: input.stoppedReason,
    selectedCaseIds: input.selectedCaseIds,
    skippedCaseIds: input.skippedCaseIds,
  };

  const sanitizedResults = input.results.map(item => ({
    ...item,
    finalAnswer: sanitizeSensitiveText(item.finalAnswer, input.secrets),
    ...(item.errorMessage ? { errorMessage: sanitizeSensitiveText(item.errorMessage, input.secrets) } : {}),
  }));

  const json: EvalJsonReport = {
    metadata,
    summary: input.summary,
    results: sanitizedResults,
  };

  const markdown = sanitizeSensitiveText(renderMarkdown(json, input.caseMap), input.secrets);
  return { json, markdown };
}

export function renderMarkdown(report: EvalJsonReport, caseMap?: ReadonlyMap<string, BenchmarkCase>): string {
  const { metadata, summary, results } = report;
  const lines: string[] = [];

  lines.push(`# AI Roundtable 受控量化评测报告（v${metadata.benchmarkVersion}）`);
  lines.push('');
  lines.push(`> **模式声明：${metadata.modeBanner}**`);
  lines.push('');
  lines.push('## 1. 运行元信息与预算守卫');
  lines.push('');
  lines.push('| 项目 | 实测值 |');
  lines.push('| --- | --- |');
  lines.push(`| 运行模式 | \`${metadata.mode}\` |`);
  lines.push(`| 评测模型 | ${metadata.providerLabel} / \`${metadata.modelId}\` |`);
  lines.push(`| 统一单次输出上限 | ${metadata.maxOutputTokens} tokens |`);
  lines.push(`| 预算上限（\`--max-tokens\`） | ${metadata.maxTokensBudget === null ? '未设置（仅 --mock 允许）' : `${metadata.maxTokensBudget.toLocaleString('en-US')} tokens`} |`);
  lines.push(`| 实际累计总 Token | ${metadata.consumedTokens.toLocaleString('en-US')} tokens |`);
  lines.push(`| 停止原因（\`stoppedReason\`） | \`${metadata.stoppedReason}\` |`);
  lines.push(`| 完整三组同题对比样本 | ${summary.fairComparisonCaseIds.length} / ${summary.evaluatedCaseCount} 题（题库共 ${summary.totalCasesInSuite} 题） |`);
  if (metadata.skippedCaseIds.length > 0) {
    lines.push(`| 因预算熔断跳过题目 | ${metadata.skippedCaseIds.join(', ')} |`);
  }
  lines.push(`| 生成时间（UTC） | ${metadata.generatedAt} |`);
  lines.push('');

  lines.push('## 2. 三组同题公平对比总表');
  lines.push('');
  if (summary.incompleteCaseIds.length > 0) {
    lines.push(`> 注：题 ${summary.incompleteCaseIds.join(', ')} 因预算熔断未能跑完全部三组，以下质量与均值对比仅统计完整三组样本（${summary.fairComparisonCaseIds.length} 题），避免半截比较偏倚。`);
    lines.push('');
  }
  lines.push('| 基线方案 | 客观缺陷检出率（Recall） | 代码审查 / PRD核查 | 反事实误报率（FPR） | 开放权衡覆盖率 | 简单对照覆盖率 | 总调用次数 | 总输入 / 输出 Token | 单题均值 Token | 缓存命中率 | 延迟 P50 / P95 | 失败率 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');

  for (const baseline of evalBaselineValues) {
    const s = summary.baselines[baseline];
    lines.push(
      `| ${BASELINE_LABELS[baseline]} | ${pct(s.groundTruthRecall)} (${s.groundTruthDefectsDetected}/${s.groundTruthDefectsTotal}) | ${pct(s.codeAuditRecall)} / ${pct(s.prdAuditRecall)} | ${pct(s.falsePositiveRate)} (${s.trapsTriggered}/${s.trapsTotal}) | ${pct(s.openTradeoffCoverage)} | ${pct(s.simpleControlCoverage)} | ${s.totalCalls} | ${num(s.totalInputTokens)} / ${num(s.totalOutputTokens)}（合计 ${formatTotalTokensCell(s)}） | ${num(s.avgTokensPerAttemptedCase)} | ${formatCacheHitCell(s)} | ${ms(s.latencyP50Ms)} / ${ms(s.latencyP95Ms)} | ${pct(s.failureRate)} |`,
    );
  }
  lines.push('');

  lines.push('## 3. 简单直答对照反例专章（`simple-control` 诚实披露）');
  lines.push('');
  const sc = summary.simpleControlAnalysis;
  lines.push('| 对照指标 | `single-direct` | `single-critique` | `roundtable-blind` |');
  lines.push('| --- | --- | --- | --- |');
  lines.push(`| 参与题数 | ${sc.caseCount} | ${sc.caseCount} | ${sc.caseCount} |`);
  lines.push(`| 客观核查覆盖率 | ${pct(sc.singleDirectCoverage)} | ${pct(sc.singleCritiqueCoverage)} | ${pct(sc.roundtableBlindCoverage)} |`);
  lines.push(`| 单题平均 Token | ${num(sc.singleDirectAvgTokens)} | ${num(sc.singleCritiqueAvgTokens)} | ${num(sc.roundtableBlindAvgTokens)} |`);
  lines.push(`| 单题平均耗时 | ${ms(sc.singleDirectAvgLatencyMs)} | — | ${ms(sc.roundtableBlindAvgLatencyMs)} |`);
  lines.push('');
  lines.push(`- **Token 放大倍数（圆桌 vs 直出）**：${sc.tokenAmplificationVsSingleDirect === null ? '未上报' : `${sc.tokenAmplificationVsSingleDirect}x`}`);
  lines.push(`- **耗时放大倍数（圆桌 vs 直出）**：${sc.latencyAmplificationVsSingleDirect === null ? '—' : `${sc.latencyAmplificationVsSingleDirect}x`}`);
  lines.push(`- **诚实边界结论**：${sc.honestConclusion}`);
  lines.push('');

  lines.push('## 4. 逐题明细与人工复核槽位');
  lines.push('');
  lines.push('> 所有 `open-tradeoff` 与 `simple-control` 题均保留 `待人工评分` 人工复核槽位（JSON 中为 `humanScore: null`），防止单一自动规则替代最终人工专业裁决。');
  lines.push('');
  lines.push('| 题号 | 类别 | 基线 | 状态 | 客观指标（检出/覆盖 & 误报） | 调用数 | Input / Output / CacheHit | 耗时 | 人工评分 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');

  for (const row of results) {
    const titleSuffix = caseMap?.get(row.caseId)?.title ? ` · ${caseMap.get(row.caseId)!.title}` : '';
    const metricText =
      row.status === 'budget_stopped'
        ? '预算熔断未执行'
        : row.category === 'code-audit' || row.category === 'prd-audit'
          ? `检出 ${row.defectsDetected}/${row.defectsTotal} (${pct(row.defectRecall)}) · 误报 ${row.trapsTriggered}/${row.trapsTotal}`
          : `覆盖 ${row.dimensionsCovered}/${row.dimensionsTotal} (${pct(row.dimensionCoverage)})`;
    const cacheText = row.cacheHitRate === null ? '未上报' : `${row.cacheHitTokens ?? 0} (${pct(row.cacheHitRate)})`;
    const tokenText = `${num(row.inputTokens)} / ${num(row.outputTokens)} / ${cacheText}`;
    const humanText = row.humanScore === null ? '待人工评分' : String(row.humanScore);

    lines.push(
      `| ${row.caseId}${titleSuffix} | ${CATEGORY_LABELS[row.category] ?? row.category} | \`${row.baseline}\` | \`${row.status}\` | ${metricText} | ${row.calls} | ${tokenText} | ${ms(row.latencyMs)} | ${humanText} |`,
    );
  }
  lines.push('');

  return lines.join('\n');
}
