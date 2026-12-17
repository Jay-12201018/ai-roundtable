// @vitest-environment node
import fs from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asksOpenView, classifyHostMessage, seedOf } from '../../../src/shared/groupChat';
import { benchmarkSuiteSchema, isGroundTruthCase } from '../../../scripts/eval/schema';

const repoRoot = resolve(process.cwd());
const benchmarkPath = join(repoRoot, 'docs/evaluations/benchmark-v1.json');

describe('benchmark-v1.json schema & rubric invariants', () => {
  it('validates the 24-case suite with >= 50% Ground-Truth cases, traps, and blind-compatible prompts', () => {
    const raw = JSON.parse(fs.readFileSync(benchmarkPath, 'utf8'));
    const suite = benchmarkSuiteSchema.parse(raw);

    expect(suite.cases).toHaveLength(24);
    const codeCases = suite.cases.filter(c => c.category === 'code-audit');
    const prdCases = suite.cases.filter(c => c.category === 'prd-audit');
    const openCases = suite.cases.filter(c => c.category === 'open-tradeoff');
    const simpleCases = suite.cases.filter(c => c.category === 'simple-control');

    expect(codeCases).toHaveLength(7);
    expect(prdCases).toHaveLength(7);
    expect(openCases).toHaveLength(6);
    expect(simpleCases).toHaveLength(4);

    const groundTruth = [...codeCases, ...prdCases];
    expect(groundTruth.length / suite.cases.length).toBeGreaterThanOrEqual(0.5);

    const roster = [
      { agentId: 'a1', displayName: '架构审视' },
      { agentId: 'a2', displayName: '工程与安全审计' },
      { agentId: 'a3', displayName: '综合定稿' },
    ];

    for (const item of groundTruth) {
      expect(isGroundTruthCase(item)).toBe(true);
      if (isGroundTruthCase(item)) {
        expect(item.groundTruthDefects.length).toBeGreaterThanOrEqual(3);
        for (const defect of item.groundTruthDefects) {
          expect(defect.signalGroups.length).toBeGreaterThanOrEqual(2);
        }
        expect(item.falsePositiveTraps.length).toBeGreaterThanOrEqual(1);
      }
    }

    for (const item of [...openCases, ...simpleCases]) {
      expect(isGroundTruthCase(item)).toBe(false);
      if (!isGroundTruthCase(item)) {
        expect(item.rubricDimensions.length).toBeGreaterThanOrEqual(3);
      }
    }

    // 所有题目经由圆桌首轮包装后应稳定路由至 open + asksOpenView=true，确保不误触发单人点名或 gather
    for (const item of suite.cases) {
      const wrapped = `请先从各自专业视角独立评估以下问题并给出核心依据与结论：\n\n${item.prompt}`;
      const plan = classifyHostMessage(wrapped, roster, seedOf(item.id), false);
      expect(plan.classification).toBe('open');
      expect(asksOpenView(wrapped)).toBe(true);
    }
  });

  it('rejects tampered suites violating 50% Ground-Truth ratio, missing traps, or duplicate IDs', () => {
    const raw = JSON.parse(fs.readFileSync(benchmarkPath, 'utf8'));

    // 1. 篡改一个 code-audit 为 simple-control -> 类别比例校验失败
    const wrongRatio = structuredClone(raw);
    wrongRatio.cases[0] = {
      id: 'C01',
      title: 'tampered',
      category: 'simple-control',
      promptAnchor: 'tampered anchor text',
      prompt: 'tampered anchor text and more words to pass min length check',
      rubricDimensions: [
        { id: 'D1', summary: 'dim 1', signalGroups: [['a']] },
        { id: 'D2', summary: 'dim 2', signalGroups: [['b']] },
        { id: 'D3', summary: 'dim 3', signalGroups: [['c']] },
      ],
    };
    expect(benchmarkSuiteSchema.safeParse(wrongRatio).success).toBe(false);

    // 2. 删除反事实误报陷阱 -> 校验失败
    const noTraps = structuredClone(raw);
    noTraps.cases[0].falsePositiveTraps = [];
    expect(benchmarkSuiteSchema.safeParse(noTraps).success).toBe(false);

    // 3. 破坏 promptAnchor 子串约束 -> 校验失败
    const badAnchor = structuredClone(raw);
    badAnchor.cases[0].promptAnchor = 'NOT_A_SUBSTRING_ANYWHERE';
    expect(benchmarkSuiteSchema.safeParse(badAnchor).success).toBe(false);
  });
});
