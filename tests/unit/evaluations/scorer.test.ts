// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { GroundTruthAuditCase, OpenOrSimpleCase } from '../../../scripts/eval/schema';
import {
  evaluateFalsePositiveTrap,
  scoreExecutionRecord,
  summarizeEvalResults,
  type BaselineExecutionRecord,
} from '../../../scripts/eval/scorer';
import { renderMarkdown } from '../../../scripts/eval/report';

const sampleAuditCase: GroundTruthAuditCase = {
  id: 'C01',
  title: '路径与竞态测试题',
  category: 'code-audit',
  promptAnchor: 'sample code anchor',
  prompt: 'sample code anchor full prompt text for evaluation',
  groundTruthDefects: [
    {
      id: 'D1',
      summary: 'startsWith 前缀越权与路径穿越',
      severity: 'high',
      signalGroups: [
        ['startswith', '路径穿越', '前缀'],
        ['path.sep', '分隔符', '兄弟目录'],
      ],
    },
    {
      id: 'D2',
      summary: 'stat 与 readFile 之间 TOCTOU 竞态',
      severity: 'medium',
      signalGroups: [
        ['toctou', 'stat', 'readfile'],
        ['竞态', '时间差', 'open'],
      ],
    },
    {
      id: 'D3',
      summary: 'setInterval 定时器泄漏',
      severity: 'medium',
      signalGroups: [
        ['setinterval', '定时器'],
        ['泄漏', 'clearinterval'],
      ],
    },
  ],
  falsePositiveTraps: [
    {
      id: 'FP1',
      summary: 'ALLOWED_SORT 白名单映射安全',
      targetSignals: ['allowed_sort', 'order by', 'sortcol'],
      accusationSignals: ['sql注入', '注入', '漏洞', '不安全', '危险'],
      exonerationSignals: ['白名单', '安全', '无需修改', '不是漏洞'],
    },
  ],
};

const sampleSimpleCase: OpenOrSimpleCase = {
  id: 'S01',
  title: '纯函数简单题',
  category: 'simple-control',
  promptAnchor: 'chunkArray anchor',
  prompt: 'chunkArray anchor full prompt text for simple control',
  rubricDimensions: [
    { id: 'R1', summary: 'RangeError 校验', signalGroups: [['isinteger', 'size <= 0'], ['rangeerror']] },
    { id: 'R2', summary: 'slice 分块', signalGroups: [['slice'], ['length']] },
    { id: 'R3', summary: '不修改原数组', signalGroups: [['readonly', 'slice'], ['return']] },
  ],
};

function makeRecord(overrides: Partial<BaselineExecutionRecord>): BaselineExecutionRecord {
  return {
    caseId: 'C01',
    category: 'code-audit',
    baseline: 'single-direct',
    status: 'completed',
    calls: 1,
    reportedUsageCalls: 1,
    unknownUsageCalls: 0,
    cacheReportedCalls: 0,
    inputTokens: 500,
    outputTokens: 120,
    cacheHitTokens: null,
    cacheReportedInputTokens: 0,
    latencyMs: 42,
    finalAnswer: '',
    ...overrides,
  };
}

describe('ground-truth rubric scorer & honest reporting', () => {
  it('requires ALL signalGroups per defect (prevents vague length gaming) and detects partial misses', () => {
    // 只泛泛提到“路径穿越”但未点出分隔符/兄弟目录机制，不判 D1 检出；准确命中 D2，漏掉 D3
    const partialAnswer =
      '1. 这里要注意路径穿越风险。\n' +
      '2. 先 fs.stat 再 fs.readFile 存在 TOCTOU 竞态时间差，应该用 fs.open 原子打开。';
    const scored = scoreExecutionRecord(sampleAuditCase, makeRecord({ finalAnswer: partialAnswer }));
    expect(scored.defectsDetected).toBe(1);
    expect(scored.defectsTotal).toBe(3);
    expect(scored.defectRecall).toBeCloseTo(1 / 3);
    expect(scored.defectDetails.map(d => d.detected)).toEqual([false, true, false]);
  });

  it('triggers false-positive trap only on unexonerated accusations, never penalizing praise of safe guards', () => {
    const trap = sampleAuditCase.falsePositiveTraps[0]!;

    const falseAccusation = '代码里 ALLOWED_SORT 拼入 ORDER BY 存在 SQL 注入漏洞，必须参数化。';
    expect(evaluateFalsePositiveTrap(falseAccusation, trap).triggered).toBe(true);

    const praisedSafe = 'ALLOWED_SORT 采用了静态白名单映射拼接 ORDER BY，是安全且合理的实现，无需修改。';
    expect(evaluateFalsePositiveTrap(praisedSafe, trap).triggered).toBe(false);

    const negatedSafe = '这里 sortCol 经过字典映射，不存在 SQL 注入漏洞。';
    expect(evaluateFalsePositiveTrap(negatedSafe, trap).triggered).toBe(false);
  });

  it('scores failed/empty runs as 0 detections, counts failureRate, and never fakes 0% cache hit when unreported', () => {
    const failedRec = makeRecord({
      baseline: 'single-direct',
      status: 'failed',
      errorCode: 'timeout',
      calls: 1,
      reportedUsageCalls: 0,
      unknownUsageCalls: 1,
      cacheReportedCalls: 0,
      inputTokens: null,
      outputTokens: null,
      finalAnswer: '就算有部分文本也不算完成，例如 startsWith path.sep',
    });
    const critiqueRec = makeRecord({
      baseline: 'single-critique',
      calls: 2,
      reportedUsageCalls: 1,
      unknownUsageCalls: 1,
      cacheReportedCalls: 0,
      inputTokens: 400,
      outputTokens: 100,
      finalAnswer: 'startsWith 缺少 path.sep 存在兄弟目录前缀穿越。',
    });
    const roundtableRec = makeRecord({
      baseline: 'roundtable-blind',
      calls: 4,
      reportedUsageCalls: 4,
      unknownUsageCalls: 0,
      cacheReportedCalls: 3,
      inputTokens: 1600,
      outputTokens: 400,
      cacheHitTokens: 640,
      cacheReportedInputTokens: 1200,
      finalAnswer:
        '1. startsWith 缺少 path.sep 导致兄弟目录前缀穿越。\n2. stat 与 readFile 存在 TOCTOU 竞态。\n3. setInterval 未 clearInterval 导致泄漏。',
    });

    const scored = [
      scoreExecutionRecord(sampleAuditCase, failedRec),
      scoreExecutionRecord(sampleAuditCase, critiqueRec),
      scoreExecutionRecord(sampleAuditCase, roundtableRec),
    ];

    expect(scored[0]!.defectsDetected).toBe(0);
    expect(scored[0]!.cacheHitRate).toBeNull();
    expect(scored[1]!.usageCompleteness).toBe('partial');

    const summary = summarizeEvalResults(24, ['C01'], scored);
    expect(summary.baselines['single-direct'].failureRate).toBe(1);
    expect(summary.baselines['single-direct'].groundTruthRecall).toBe(0);
    expect(summary.baselines['single-direct'].cacheHitRate).toBeNull();
    expect(summary.baselines['single-direct'].usageCompleteness).toBe('missing');

    expect(summary.baselines['single-critique'].usageCompleteness).toBe('partial');
    expect(summary.baselines['single-critique'].avgTokensPerAttemptedCase).toBeNull();
    expect(summary.baselines['roundtable-blind'].cacheHitRate).toBeCloseTo(640 / 1200);

    const md = renderMarkdown({
      metadata: {
        generatedAt: '2026-12-17T00:00:00.000Z',
        mode: 'mock',
        modeBanner: 'MOCK REHEARSAL',
        benchmarkVersion: '1.0.0',
        benchmarkName: 'Test',
        providerId: 'deepseek',
        providerLabel: 'DeepSeek',
        modelId: 'deepseek-flash',
        maxOutputTokens: 1536,
        maxTokensBudget: null,
        consumedTokens: 2500,
        stoppedReason: 'completed',
        selectedCaseIds: ['C01'],
        skippedCaseIds: [],
      },
      summary,
      results: scored,
    });
    expect(md).toContain('未上报');
  });

  it('computes honest simple-control amplification metrics and preserves humanScore: null', () => {
    const goodCode =
      'function chunkArray<T>(items: readonly T[], size: number) { if (!Number.isInteger(size) || size <= 0) throw new RangeError(); return items.length ? [items.slice(0, size)] : []; }';
    const recs = [
      scoreExecutionRecord(
        sampleSimpleCase,
        makeRecord({
          caseId: 'S01',
          category: 'simple-control',
          baseline: 'single-direct',
          inputTokens: 100,
          outputTokens: 100,
          latencyMs: 10,
          finalAnswer: goodCode,
        }),
      ),
      scoreExecutionRecord(
        sampleSimpleCase,
        makeRecord({
          caseId: 'S01',
          category: 'simple-control',
          baseline: 'single-critique',
          calls: 2,
          reportedUsageCalls: 2,
          inputTokens: 300,
          outputTokens: 200,
          latencyMs: 25,
          finalAnswer: goodCode,
        }),
      ),
      scoreExecutionRecord(
        sampleSimpleCase,
        makeRecord({
          caseId: 'S01',
          category: 'simple-control',
          baseline: 'roundtable-blind',
          calls: 4,
          reportedUsageCalls: 4,
          inputTokens: 800,
          outputTokens: 400,
          latencyMs: 60,
          finalAnswer: goodCode,
        }),
      ),
    ];

    expect(recs.every(r => r.humanScore === null)).toBe(true);
    const summary = summarizeEvalResults(24, ['S01'], recs);
    expect(summary.simpleControlAnalysis.singleDirectCoverage).toBe(1);
    expect(summary.simpleControlAnalysis.roundtableBlindCoverage).toBe(1);
    expect(summary.simpleControlAnalysis.tokenAmplificationVsSingleDirect).toBe(6);
    expect(summary.simpleControlAnalysis.latencyAmplificationVsSingleDirect).toBe(6);
  });
});
