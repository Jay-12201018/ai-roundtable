// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  adrContentSchema,
  adrStatusLabels,
  adrStatusValues,
  artifactSkeletons,
  type AdrContent,
} from '../../../src/shared/schemas/artifact';
import { parseArtifact } from '../../../src/shared/schemas/artifactParse';
import { jsonExport, markdownExport } from '../../../src/main/artifact/exportText';
import { extractArtifactReadableText } from '../../../src/main/search/SearchService';
import { clone, text, validDocuments } from './fixtures';

const fails = (raw: string, options?: Parameters<typeof parseArtifact>[2]) => {
  const result = parseArtifact('adr', raw, options);
  if (result.ok) throw new Error('expected ADR validation failure');
  return result;
};

describe('ADR 5th artifact schema, parser, export and search extraction (D193)', () => {
  it('accepts valid ADR documents across all status values and null chosenOptionId/decidedBy/sources', () => {
    for (const status of adrStatusValues) {
      const doc = clone(validDocuments.adr) as AdrContent;
      doc.status = status;
      if (status === 'proposed') {
        doc.decision.chosenOptionId = null;
        doc.decision.decidedBy = null;
        doc.decision.sources = null;
        doc.options[0]!.sources = null;
      }
      expect(adrContentSchema.safeParse(doc).success).toBe(true);
      const parsed = parseArtifact('adr', text(doc), { sourceNumbers: [1, 2, 3] });
      expect(parsed).toMatchObject({ ok: true, content: doc });
    }
    expect(adrContentSchema.safeParse(artifactSkeletons.adr).success).toBe(false);
  });

  it('rejects chosenOptionId referencing an unknown option id with Chinese field path and line number', () => {
    const doc = clone(validDocuments.adr) as AdrContent;
    doc.decision.chosenOptionId = 'O9';
    const result = fails(text(doc), { sourceNumbers: [1, 2, 3] });
    expect(result.issues).toEqual([
      expect.objectContaining({
        path: 'decision.chosenOptionId',
        label: '最终决策 › 采纳方案编号',
        message: '所选方案编号 O9 不在候选方案列表中',
        line: expect.any(Number),
        column: expect.any(Number),
      }),
    ]);
  });

  it('rejects duplicate options[].id and invalid id patterns', () => {
    const dup = clone(validDocuments.adr) as AdrContent;
    dup.options[1]!.id = 'O1';
    const dupRes = fails(text(dup));
    expect(dupRes.issues[0]).toMatchObject({
      path: 'options[1]',
      label: '候选方案 第 2 项',
      message: expect.stringContaining('方案编号重复'),
      line: expect.any(Number),
    });

    const badId = clone(validDocuments.adr) as AdrContent;
    badId.options[0]!.id = 'A1';
    badId.decision.chosenOptionId = null;
    const badRes = fails(text(badId));
    expect(badRes.issues[0]).toMatchObject({
      path: 'options[0].id',
      label: '候选方案 第 1 项 › 编号',
      message: '编号应写成 O1、O2 这样',
    });
  });

  it('rejects out-of-range sources on both options and decision', () => {
    const doc = clone(validDocuments.adr) as AdrContent;
    doc.options[0]!.sources = [1, 5];
    doc.decision.sources = [9];
    const res = fails(text(doc), { sourceNumbers: [1, 2, 3] });
    expect(res.issues).toEqual([
      expect.objectContaining({
        path: 'options[0].sources[1]',
        label: '候选方案 第 1 项 › 来源 第 2 项',
        message: '第 5 条不在这次依据的发言里（第 1–3 条）',
        line: expect.any(Number),
      }),
      expect.objectContaining({
        path: 'decision.sources[0]',
        label: '最终决策 › 来源 第 1 项',
        message: '第 9 条不在这次依据的发言里（第 1–3 条）',
        line: expect.any(Number),
      }),
    ]);
  });

  it('handles {"nothing": "..."} cleanly for model output only, never for host edits', () => {
    const nothing = JSON.stringify({ nothing: '本场只是同步进展，没有方案选型与决策权衡。' });
    expect(parseArtifact('adr', nothing, { allowNothing: true })).toEqual({
      ok: false,
      issues: [],
      nothing: '本场只是同步进展，没有方案选型与决策权衡。',
    });

    const editErr = fails(nothing);
    expect(editErr.issues[0]).toMatchObject({
      path: 'nothing',
      message: expect.stringContaining('你修改的版本要写出完整内容'),
    });
  });

  it('locates missing keys, invalid status enum, unknown words and extra fields with Chinese labels', () => {
    const raw = clone(validDocuments.adr) as Record<string, unknown> & {
      decision: Record<string, unknown>;
      consequences: Record<string, unknown>;
    };
    raw.status = 'pending';
    raw.decision.decidedBy = 'TBD';
    delete raw.decision.statement;
    raw.consequences.revisitConditions = '以后再看';
    raw.extraField = true;

    const res = fails(text(raw));
    expect(res.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'status',
          label: '状态',
          message: expect.stringContaining('proposed（提议中）'),
          line: expect.any(Number),
        }),
        expect.objectContaining({
          path: 'decision.statement',
          label: '最终决策 › 决策结论',
          message: expect.stringContaining('缺少这个字段'),
        }),
        expect.objectContaining({
          path: 'consequences.revisitConditions',
          label: '影响与后果 › 复核条件',
          message: '应该是列表',
          line: expect.any(Number),
        }),
        expect.objectContaining({
          path: 'extraField',
          message: expect.stringContaining('多出了不认识的字段：extraField'),
          line: expect.any(Number),
        }),
      ]),
    );

    const unknownWord = clone(validDocuments.adr) as AdrContent & { decision: { decidedBy: unknown } };
    unknownWord.decision.decidedBy = '待定';
    const parsed = parseArtifact('adr', text(unknownWord));
    expect(parsed.ok && (parsed.content as AdrContent).decision.decidedBy).toBeNull();
  });

  it('renders clean Markdown and JSON exports with chosen option name and honest unknown markers', () => {
    const md = markdownExport(validDocuments.adr as AdrContent, {
      kind: 'adr',
      versionNumber: 2,
      firstNumber: 1,
      lastNumber: 3,
      affected: true,
    });
    expect(md).toContain('# 首期配送范围决策');
    expect(md).toContain('**状态**：已采纳');
    expect(md).toContain('### O1 仅限校内配送（已采纳）');
    expect(md).toContain('采纳方案：O1 仅限校内配送');
    expect(md).toContain('决定人：主持人');
    expect(md).toContain('（来源：第 3 条发言）');
    expect(md).toContain('### 复核与回滚条件');
    expect(md).toContain('第 2 版，依据讨论第 1–3 条发言。依据的部分发言后来被修改过，内容可能已经过时。');

    const proposed = clone(validDocuments.adr) as AdrContent;
    proposed.status = 'proposed';
    proposed.options[0]!.supporters = [];
    proposed.decision.chosenOptionId = null;
    proposed.decision.decidedBy = null;
    proposed.decision.sources = null;
    const unknownMd = markdownExport(proposed, { kind: 'adr', versionNumber: 1, affected: false });
    expect(unknownMd).toContain('**状态**：提议中');
    expect(unknownMd).toContain('支持方：未记录');
    expect(unknownMd).toContain('采纳方案：未知');
    expect(unknownMd).toContain('决定人：未知');
    expect(unknownMd).toContain('（来源：未知）');

    const exportedJson = jsonExport(validDocuments.adr as AdrContent, {
      kind: 'adr',
      versionNumber: 1,
      firstNumber: 1,
      lastNumber: 3,
      affected: false,
    });
    expect(JSON.parse(exportedJson)).toEqual({
      format: 'ai-roundtable.artifact/v1',
      kind: 'adr',
      version: 1,
      basedOnMessages: { first: 1, last: 3 },
      affected: false,
      content: validDocuments.adr,
    });
  });

  it('extracts full readable ADR text for search indexing without falling through to CodeContent or leaking JSON braces', () => {
    const extracted = extractArtifactReadableText('adr', text(validDocuments.adr));
    expect(extracted.title).toBe('首期配送范围决策');
    expect(extracted.body).toContain(adrStatusLabels.accepted);
    expect(extracted.body).toContain('需要决定首期是否仅限校内配送以控制履约复杂度');
    expect(extracted.body).toContain('O1 仅限校内配送');
    expect(extracted.body).toContain('先覆盖校内宿舍与教学楼');
    expect(extracted.body).toContain('履约可控');
    expect(extracted.body).toContain('订单上限低');
    expect(extracted.body).toContain('支持方：产品');
    expect(extracted.body).toContain('O2 校内外同步开放');
    expect(extracted.body).toContain('采纳方案：O1 仅限校内配送');
    expect(extracted.body).toContain('首期仅开放校内配送');
    expect(extracted.body).toContain('先验证核心履约链路与复购率');
    expect(extracted.body).toContain('主持人');
    expect(extracted.body).toContain('超时率更可控');
    expect(extracted.body).toContain('冷启动营收规模受限');
    expect(extracted.body).toContain('校内日单量连续两周稳定超 500 单时重新评估 O2');
    expect(extracted.body).not.toContain('{');
    expect(extracted.body).not.toContain('chosenOptionId');
    expect(extracted.body).not.toContain('revisitConditions');

    // Malformed / partial JSON degrades gracefully without crashing as CodeContent.
    const partial = extractArtifactReadableText('adr', JSON.stringify({
      title: '草稿 ADR',
      context: '部分写入的背景信息',
      decision: { statement: '暂定保留旧接口', rationale: '减少迁移成本' },
    }));
    expect(partial.title).toBe('草稿 ADR');
    expect(partial.body).toContain('部分写入的背景信息');
    expect(partial.body).toContain('暂定保留旧接口');
  });
});
