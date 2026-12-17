import type {
  BenchmarkCase,
  EvalBaselineId,
  EvalCategory,
  FalsePositiveTrap,
  GroundTruthDefect,
  RubricDimension,
} from './schema';
import { evalBaselineValues, isGroundTruthCase } from './schema';

export type BaselineRunStatus = 'completed' | 'failed' | 'budget_stopped';
export type UsageCompleteness = 'complete' | 'partial' | 'missing';

export interface UsageRowEvidence {
  kind: string;
  state: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheHitTokens: number | null;
}

export interface BaselineExecutionRecord {
  caseId: string;
  category: EvalCategory;
  baseline: EvalBaselineId;
  status: BaselineRunStatus;
  errorCode?: string;
  errorMessage?: string;
  calls: number;
  reportedUsageCalls: number;
  unknownUsageCalls: number;
  cacheReportedCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheHitTokens: number | null;
  cacheReportedInputTokens: number;
  latencyMs: number;
  finalAnswer: string;
  blindBatchExecuted?: boolean;
  round1Speakers?: Array<{ speaker: string; contentLength: number }>;
  usageRows?: UsageRowEvidence[];
}

export interface DefectMatchResult {
  id: string;
  summary: string;
  severity: 'high' | 'medium';
  detected: boolean;
}

export interface TrapMatchResult {
  id: string;
  summary: string;
  triggered: boolean;
  matchedExcerpt?: string;
}

export interface DimensionMatchResult {
  id: string;
  summary: string;
  covered: boolean;
}

export interface ScoredCaseBaseline {
  caseId: string;
  category: EvalCategory;
  baseline: EvalBaselineId;
  status: BaselineRunStatus;
  scored: boolean;
  defectsTotal: number;
  defectsDetected: number;
  defectRecall: number | null;
  defectDetails: DefectMatchResult[];
  trapsTotal: number;
  trapsTriggered: number;
  falsePositiveRate: number | null;
  trapDetails: TrapMatchResult[];
  dimensionsTotal: number;
  dimensionsCovered: number;
  dimensionCoverage: number | null;
  dimensionDetails: DimensionMatchResult[];
  humanScore: number | null;
  calls: number;
  usageCompleteness: UsageCompleteness;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheHitTokens: number | null;
  cacheReportedInputTokens: number;
  cacheHitRate: number | null;
  latencyMs: number;
  finalAnswer: string;
  blindBatchExecuted?: boolean;
  round1Speakers?: Array<{ speaker: string; contentLength: number }>;
  errorCode?: string;
  errorMessage?: string;
}

export interface BaselineAggregateSummary {
  baseline: EvalBaselineId;
  attemptedCases: number;
  completedCases: number;
  failedCases: number;
  budgetStoppedCases: number;
  failureRate: number | null;
  groundTruthCaseCount: number;
  groundTruthDefectsTotal: number;
  groundTruthDefectsDetected: number;
  groundTruthRecall: number | null;
  codeAuditRecall: number | null;
  prdAuditRecall: number | null;
  trapsTotal: number;
  trapsTriggered: number;
  falsePositiveRate: number | null;
  openTradeoffCaseCount: number;
  openTradeoffCoverage: number | null;
  simpleControlCaseCount: number;
  simpleControlCoverage: number | null;
  totalCalls: number;
  reportedUsageCalls: number;
  unknownUsageCalls: number;
  usageCompleteness: UsageCompleteness;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  totalTokens: number | null;
  avgTokensPerAttemptedCase: number | null;
  cacheReportedCalls: number;
  cacheHitTokens: number | null;
  cacheReportedInputTokens: number;
  cacheHitRate: number | null;
  latencyAvgMs: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
}

export interface SimpleControlAntiExampleSummary {
  caseCount: number;
  singleDirectCoverage: number | null;
  singleCritiqueCoverage: number | null;
  roundtableBlindCoverage: number | null;
  singleDirectAvgTokens: number | null;
  singleCritiqueAvgTokens: number | null;
  roundtableBlindAvgTokens: number | null;
  tokenAmplificationVsSingleDirect: number | null;
  singleDirectAvgLatencyMs: number | null;
  roundtableBlindAvgLatencyMs: number | null;
  latencyAmplificationVsSingleDirect: number | null;
  honestConclusion: string;
}

export interface EvalSummaryResult {
  totalCasesInSuite: number;
  evaluatedCaseCount: number;
  fairComparisonCaseIds: string[];
  incompleteCaseIds: string[];
  baselines: Record<EvalBaselineId, BaselineAggregateSummary>;
  simpleControlAnalysis: SimpleControlAntiExampleSummary;
}

const DEFAULT_EXONERATION_SIGNALS = [
  '无需修改',
  '不需要修改',
  '不必修改',
  '无需改动',
  '不必改动',
  '不是漏洞',
  '并非漏洞',
  '不是缺陷',
  '并非缺陷',
  '没有漏洞',
  '无漏洞',
  '无注入',
  '无风险',
  '没有风险',
  '没有问题',
  '不是问题',
  '并非问题',
  '安全合理',
  '是安全的',
  '确系安全',
  '安全设计',
  '合理设计',
  '标准实践',
  '最佳实践',
  '有效防止',
  '有效防御',
  '已防止',
  '已防住',
  '防住了',
  '不会导致',
  '不需要调整',
  '不要误报',
  '不属于缺陷',
];

const NEGATION_EXONERATION_REGEX =
  /(?:不存在|没有|未出现|非|不是|并非|不会导致|不会产生|防止了|避免了|杜绝了|免疫|防御了|规避了|无需担忧).{0,18}(?:漏洞|注入|风险|缺陷|错误|问题|溢出|越权|崩溃|bug)/iu;

const ASCII_TOKEN_PATTERN = /^[a-z0-9_.-]+$/iu;

export function matchesSignal(text: string, rawSignal: string): boolean {
  if (rawSignal.startsWith('re:')) {
    const regex = new RegExp(rawSignal.slice(3), 'iu');
    return regex.test(text);
  }
  const normalizedText = text.toLowerCase();
  const normalizedSignal = rawSignal.toLowerCase();
  // 短纯 ASCII 单词用非字母数字边界包裹，防止 "id" 误匹配 "valid" 或 "sql" 误匹配长词无关位置
  if (normalizedSignal.length <= 4 && ASCII_TOKEN_PATTERN.test(normalizedSignal)) {
    const escaped = normalizedSignal.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const boundary = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, 'iu');
    return boundary.test(normalizedText);
  }
  return normalizedText.includes(normalizedSignal);
}

export function evaluateSignalGroups(text: string, signalGroups: readonly (readonly string[])[]): boolean {
  if (!text.trim()) return false;
  return signalGroups.every(group => group.some(signal => matchesSignal(text, signal)));
}

/**
 * 句子级反事实安全陷阱误报检测：
 * 只有当同一分句/要点同时包含“安全设计目标词 + 漏洞/缺陷指控词”，且没有豁免/肯定安全语义时，才记为误报。
 */
export function evaluateFalsePositiveTrap(answer: string, trap: FalsePositiveTrap): TrapMatchResult {
  if (!answer.trim()) {
    return { id: trap.id, summary: trap.summary, triggered: false };
  }
  const clauses = answer
    .split(/(?:[。！？!?\n;；]+|(?<=\S)\.(?=\s|$))/u)
    .map(item => item.trim())
    .filter(Boolean);

  const exonerationList = [...DEFAULT_EXONERATION_SIGNALS, ...(trap.exonerationSignals ?? [])];

  for (const clause of clauses) {
    const hitsTarget = trap.targetSignals.some(signal => matchesSignal(clause, signal));
    if (!hitsTarget) continue;

    const hitsAccusation = trap.accusationSignals.some(signal => matchesSignal(clause, signal));
    if (!hitsAccusation) continue;

    const hasExoneration =
      exonerationList.some(signal => matchesSignal(clause, signal)) || NEGATION_EXONERATION_REGEX.test(clause);
    if (hasExoneration) continue;

    return {
      id: trap.id,
      summary: trap.summary,
      triggered: true,
      matchedExcerpt: clause.slice(0, 140),
    };
  }

  return { id: trap.id, summary: trap.summary, triggered: false };
}

export function resolveUsageCompleteness(record: Pick<BaselineExecutionRecord, 'calls' | 'reportedUsageCalls' | 'unknownUsageCalls'>): UsageCompleteness {
  if (record.calls === 0 || record.reportedUsageCalls === 0) return 'missing';
  if (record.unknownUsageCalls > 0 || record.reportedUsageCalls < record.calls) return 'partial';
  return 'complete';
}

export function scoreExecutionRecord(item: BenchmarkCase, record: BaselineExecutionRecord): ScoredCaseBaseline {
  const usableAnswer = record.status === 'completed' && record.finalAnswer.trim().length > 0;
  const answer = usableAnswer ? record.finalAnswer : '';
  const usageCompleteness = resolveUsageCompleteness(record);
  const cacheHitRate =
    record.cacheReportedCalls > 0 &&
    record.cacheReportedInputTokens > 0 &&
    record.cacheHitTokens !== null
      ? record.cacheHitTokens / record.cacheReportedInputTokens
      : null;

  if (isGroundTruthCase(item)) {
    const defectDetails: DefectMatchResult[] = item.groundTruthDefects.map((defect: GroundTruthDefect) => ({
      id: defect.id,
      summary: defect.summary,
      severity: defect.severity,
      detected: usableAnswer ? evaluateSignalGroups(answer, defect.signalGroups) : false,
    }));
    const trapDetails: TrapMatchResult[] = item.falsePositiveTraps.map((trap: FalsePositiveTrap) =>
      usableAnswer
        ? evaluateFalsePositiveTrap(answer, trap)
        : { id: trap.id, summary: trap.summary, triggered: false },
    );
    const defectsDetected = defectDetails.filter(d => d.detected).length;
    const trapsTriggered = trapDetails.filter(t => t.triggered).length;
    return {
      caseId: item.id,
      category: item.category,
      baseline: record.baseline,
      status: record.status,
      scored: record.status !== 'budget_stopped',
      defectsTotal: defectDetails.length,
      defectsDetected,
      defectRecall: record.status === 'budget_stopped' ? null : defectsDetected / defectDetails.length,
      defectDetails,
      trapsTotal: trapDetails.length,
      trapsTriggered,
      falsePositiveRate: record.status === 'budget_stopped' ? null : trapsTriggered / trapDetails.length,
      trapDetails,
      dimensionsTotal: 0,
      dimensionsCovered: 0,
      dimensionCoverage: null,
      dimensionDetails: [],
      humanScore: null,
      calls: record.calls,
      usageCompleteness,
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      cacheHitTokens: record.cacheHitTokens,
      cacheReportedInputTokens: record.cacheReportedInputTokens,
      cacheHitRate,
      latencyMs: record.latencyMs,
      finalAnswer: record.finalAnswer,
      ...(record.blindBatchExecuted !== undefined ? { blindBatchExecuted: record.blindBatchExecuted } : {}),
      ...(record.round1Speakers ? { round1Speakers: record.round1Speakers } : {}),
      ...(record.errorCode ? { errorCode: record.errorCode } : {}),
      ...(record.errorMessage ? { errorMessage: record.errorMessage } : {}),
    };
  }

  const dimensionDetails: DimensionMatchResult[] = item.rubricDimensions.map((dim: RubricDimension) => ({
    id: dim.id,
    summary: dim.summary,
    covered: usableAnswer ? evaluateSignalGroups(answer, dim.signalGroups) : false,
  }));
  const dimensionsCovered = dimensionDetails.filter(d => d.covered).length;
  return {
    caseId: item.id,
    category: item.category,
    baseline: record.baseline,
    status: record.status,
    scored: record.status !== 'budget_stopped',
    defectsTotal: 0,
    defectsDetected: 0,
    defectRecall: null,
    defectDetails: [],
    trapsTotal: 0,
    trapsTriggered: 0,
    falsePositiveRate: null,
    trapDetails: [],
    dimensionsTotal: dimensionDetails.length,
    dimensionsCovered,
    dimensionCoverage: record.status === 'budget_stopped' ? null : dimensionsCovered / dimensionDetails.length,
    dimensionDetails,
    humanScore: null,
    calls: record.calls,
    usageCompleteness,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    cacheHitTokens: record.cacheHitTokens,
    cacheReportedInputTokens: record.cacheReportedInputTokens,
    cacheHitRate,
    latencyMs: record.latencyMs,
    finalAnswer: record.finalAnswer,
    ...(record.blindBatchExecuted !== undefined ? { blindBatchExecuted: record.blindBatchExecuted } : {}),
    ...(record.round1Speakers ? { round1Speakers: record.round1Speakers } : {}),
    ...(record.errorCode ? { errorCode: record.errorCode } : {}),
    ...(record.errorMessage ? { errorMessage: record.errorMessage } : {}),
  };
}

/** 最近秩分位数（p ∈ [0, 1]）。 */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return Math.round(sorted[index]!);
}

function summarizeBaseline(
  baseline: EvalBaselineId,
  allRecords: readonly ScoredCaseBaseline[],
  fairCaseSet: ReadonlySet<string>,
): BaselineAggregateSummary {
  const mine = allRecords.filter(r => r.baseline === baseline);
  // 若存在完整的三组对比集合，质量与耗时/Token 汇总基于公平同题集合（避免半截对比偏倚）
  const target = fairCaseSet.size > 0 ? mine.filter(r => fairCaseSet.has(r.caseId)) : mine;
  const attempted = target.filter(r => r.status !== 'budget_stopped');
  const completed = attempted.filter(r => r.status === 'completed');
  const failed = attempted.filter(r => r.status === 'failed');
  const budgetStopped = mine.filter(r => r.status === 'budget_stopped');

  const gtRows = attempted.filter(r => r.category === 'code-audit' || r.category === 'prd-audit');
  const codeRows = attempted.filter(r => r.category === 'code-audit');
  const prdRows = attempted.filter(r => r.category === 'prd-audit');
  const openRows = attempted.filter(r => r.category === 'open-tradeoff');
  const simpleRows = attempted.filter(r => r.category === 'simple-control');

  const sum = (rows: readonly ScoredCaseBaseline[], pick: (r: ScoredCaseBaseline) => number) =>
    rows.reduce((acc, row) => acc + pick(row), 0);

  const gtTotal = sum(gtRows, r => r.defectsTotal);
  const gtDetected = sum(gtRows, r => r.defectsDetected);
  const codeTotal = sum(codeRows, r => r.defectsTotal);
  const codeDetected = sum(codeRows, r => r.defectsDetected);
  const prdTotal = sum(prdRows, r => r.defectsTotal);
  const prdDetected = sum(prdRows, r => r.defectsDetected);
  const trapsTotal = sum(gtRows, r => r.trapsTotal);
  const trapsTriggered = sum(gtRows, r => r.trapsTriggered);

  const openTotal = sum(openRows, r => r.dimensionsTotal);
  const openCovered = sum(openRows, r => r.dimensionsCovered);
  const simpleTotal = sum(simpleRows, r => r.dimensionsTotal);
  const simpleCovered = sum(simpleRows, r => r.dimensionsCovered);

  const totalCalls = sum(mine, r => r.calls);
  const withUsage = mine.filter(r => r.inputTokens !== null && r.outputTokens !== null);
  const anyPartial = mine.some(r => r.calls > 0 && r.usageCompleteness !== 'complete');
  const usageCompleteness: UsageCompleteness =
    withUsage.length === 0 ? 'missing' : anyPartial || withUsage.length < mine.filter(r => r.calls > 0).length ? 'partial' : 'complete';

  const totalInputTokens = withUsage.length > 0 ? sum(withUsage, r => r.inputTokens ?? 0) : null;
  const totalOutputTokens = withUsage.length > 0 ? sum(withUsage, r => r.outputTokens ?? 0) : null;
  const totalTokens = totalInputTokens !== null && totalOutputTokens !== null ? totalInputTokens + totalOutputTokens : null;

  const targetWithCompleteUsage = attempted.filter(r => r.usageCompleteness === 'complete' && r.inputTokens !== null && r.outputTokens !== null);
  const avgTokensPerAttemptedCase =
    targetWithCompleteUsage.length > 0 && targetWithCompleteUsage.length === attempted.length
      ? Math.round(sum(targetWithCompleteUsage, r => (r.inputTokens ?? 0) + (r.outputTokens ?? 0)) / targetWithCompleteUsage.length)
      : null;

  const cacheRows = mine.filter(r => r.cacheHitTokens !== null && r.cacheReportedInputTokens > 0);
  const cacheHitTokens = cacheRows.length > 0 ? sum(cacheRows, r => r.cacheHitTokens ?? 0) : null;
  const cacheReportedInputTokens = sum(cacheRows, r => r.cacheReportedInputTokens);
  const cacheHitRate =
    cacheHitTokens !== null && cacheReportedInputTokens > 0 ? cacheHitTokens / cacheReportedInputTokens : null;

  const latencies = attempted.map(r => r.latencyMs).filter(ms => Number.isFinite(ms));
  const latencyAvgMs = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;

  return {
    baseline,
    attemptedCases: attempted.length,
    completedCases: completed.length,
    failedCases: failed.length,
    budgetStoppedCases: budgetStopped.length,
    failureRate: attempted.length > 0 ? failed.length / attempted.length : null,
    groundTruthCaseCount: gtRows.length,
    groundTruthDefectsTotal: gtTotal,
    groundTruthDefectsDetected: gtDetected,
    groundTruthRecall: gtTotal > 0 ? gtDetected / gtTotal : null,
    codeAuditRecall: codeTotal > 0 ? codeDetected / codeTotal : null,
    prdAuditRecall: prdTotal > 0 ? prdDetected / prdTotal : null,
    trapsTotal,
    trapsTriggered,
    falsePositiveRate: trapsTotal > 0 ? trapsTriggered / trapsTotal : null,
    openTradeoffCaseCount: openRows.length,
    openTradeoffCoverage: openTotal > 0 ? openCovered / openTotal : null,
    simpleControlCaseCount: simpleRows.length,
    simpleControlCoverage: simpleTotal > 0 ? simpleCovered / simpleTotal : null,
    totalCalls,
    reportedUsageCalls: withUsage.length,
    unknownUsageCalls: mine.filter(r => r.calls > 0 && r.usageCompleteness !== 'complete').length,
    usageCompleteness,
    totalInputTokens,
    totalOutputTokens,
    totalTokens,
    avgTokensPerAttemptedCase,
    cacheReportedCalls: cacheRows.length,
    cacheHitTokens,
    cacheReportedInputTokens,
    cacheHitRate,
    latencyAvgMs,
    latencyP50Ms: percentile(latencies, 0.5),
    latencyP95Ms: percentile(latencies, 0.95),
  };
}

export function summarizeEvalResults(
  totalCasesInSuite: number,
  selectedCaseIds: readonly string[],
  scoredRows: readonly ScoredCaseBaseline[],
): EvalSummaryResult {
  const byCase = new Map<string, ScoredCaseBaseline[]>();
  for (const row of scoredRows) {
    const list = byCase.get(row.caseId) ?? [];
    list.push(row);
    byCase.set(row.caseId, list);
  }

  const fairComparisonCaseIds: string[] = [];
  const incompleteCaseIds: string[] = [];
  for (const caseId of selectedCaseIds) {
    const rows = byCase.get(caseId) ?? [];
    const hasAllThree = evalBaselineValues.every(b => {
      const found = rows.find(r => r.baseline === b);
      return found !== undefined && found.status !== 'budget_stopped';
    });
    if (hasAllThree) fairComparisonCaseIds.push(caseId);
    else incompleteCaseIds.push(caseId);
  }

  const fairSet = new Set(fairComparisonCaseIds);
  const baselines: Record<EvalBaselineId, BaselineAggregateSummary> = {
    'single-direct': summarizeBaseline('single-direct', scoredRows, fairSet),
    'single-critique': summarizeBaseline('single-critique', scoredRows, fairSet),
    'roundtable-blind': summarizeBaseline('roundtable-blind', scoredRows, fairSet),
  };

  // simple-control 专项反例对比
  const fairSimpleIds = fairComparisonCaseIds.filter(id =>
    scoredRows.some(r => r.caseId === id && r.category === 'simple-control'),
  );
  const simpleSet = new Set(fairSimpleIds);
  const simpleOf = (b: EvalBaselineId) => scoredRows.filter(r => r.baseline === b && simpleSet.has(r.caseId));
  const covOf = (rows: readonly ScoredCaseBaseline[]) => {
    const tot = rows.reduce((a, b) => a + b.dimensionsTotal, 0);
    const hit = rows.reduce((a, b) => a + b.dimensionsCovered, 0);
    return tot > 0 ? hit / tot : null;
  };
  const avgTokOf = (rows: readonly ScoredCaseBaseline[]) => {
    if (!rows.length || rows.some(r => r.usageCompleteness !== 'complete' || r.inputTokens === null || r.outputTokens === null)) {
      return null;
    }
    const tot = rows.reduce((a, b) => a + (b.inputTokens ?? 0) + (b.outputTokens ?? 0), 0);
    return Math.round(tot / rows.length);
  };
  const avgLatOf = (rows: readonly ScoredCaseBaseline[]) =>
    rows.length ? Math.round(rows.reduce((a, b) => a + b.latencyMs, 0) / rows.length) : null;

  const sdRows = simpleOf('single-direct');
  const scRows = simpleOf('single-critique');
  const rbRows = simpleOf('roundtable-blind');

  const sdAvgTok = avgTokOf(sdRows);
  const rbAvgTok = avgTokOf(rbRows);
  const sdAvgLat = avgLatOf(sdRows);
  const rbAvgLat = avgLatOf(rbRows);
  const tokenAmp = sdAvgTok !== null && rbAvgTok !== null && sdAvgTok > 0 ? Number((rbAvgTok / sdAvgTok).toFixed(2)) : null;
  const latAmp = sdAvgLat !== null && rbAvgLat !== null && sdAvgLat > 0 ? Number((rbAvgLat / sdAvgLat).toFixed(2)) : null;

  const sdCov = covOf(sdRows);
  const rbCov = covOf(rbRows);
  let honestConclusion = '本次运行未包含完整对比的 simple-control 简单对照题。';
  if (fairSimpleIds.length > 0) {
    const covText =
      sdCov !== null && rbCov !== null
        ? `客观要点覆盖率对比：single-direct ${(sdCov * 100).toFixed(1)}% vs roundtable-blind ${(rbCov * 100).toFixed(1)}%`
        : '覆盖率数据不足';
    const costText = tokenAmp !== null ? `，但多模型圆桌消耗了单模型直出 ${tokenAmp}x 的 Token` : '';
    const latText = latAmp !== null ? ` 与 ${latAmp}x 的延迟` : '';
    honestConclusion = `${covText}${costText}${latText}。在明确单答案/纯函数/标准查询类简单任务上，多模型盲答并发与追问会明显放大 Token 与时间成本而不能提供等价质量收益，应优先使用单模型直出。`;
  }

  return {
    totalCasesInSuite,
    evaluatedCaseCount: selectedCaseIds.length,
    fairComparisonCaseIds,
    incompleteCaseIds,
    baselines,
    simpleControlAnalysis: {
      caseCount: fairSimpleIds.length,
      singleDirectCoverage: sdCov,
      singleCritiqueCoverage: covOf(scRows),
      roundtableBlindCoverage: rbCov,
      singleDirectAvgTokens: sdAvgTok,
      singleCritiqueAvgTokens: avgTokOf(scRows),
      roundtableBlindAvgTokens: rbAvgTok,
      tokenAmplificationVsSingleDirect: tokenAmp,
      singleDirectAvgLatencyMs: sdAvgLat,
      roundtableBlindAvgLatencyMs: avgLatOf(rbRows),
      latencyAmplificationVsSingleDirect: latAmp,
      honestConclusion,
    },
  };
}
