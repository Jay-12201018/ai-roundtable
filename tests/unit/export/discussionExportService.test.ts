// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ContractError } from '../../../src/shared/contracts/errors';
import { DiscussionExportService } from '../../../src/main/export/DiscussionExportService';
import { closeFixtures, hostFixture, members, roomId, ScriptedProvider, startFree } from '../../integration/host/fixtures';
import { text, validDocuments } from '../artifacts/fixtures';

const tempDirs: string[] = [];
afterEach(async () => {
  await closeFixtures();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('DiscussionExportService (D183)', () => {
  it('exports only active slot versions in order, preserves metadata, and guards reasoning/artifacts behind flags', async () => {
    const provider = new ScriptedProvider();
    provider.answers.set(0, '第一条原始草稿（不应出现在最终导出中）。');
    provider.answers.set(1, '第二条：建议控制单次配送半径。');
    provider.answers.set(2, '第三条：统一由综合者汇总。');

    const f = hostFixture(provider);
    const started = await f.run.start({ roomId, task: '请各位详细评估校园跑腿一期试点范围', workflowSnapshot: {}, mode: 'step', maxTurns: 3 });
    const runId = started.runId;
    await f.run.waitForIdle(runId);
    expect(f.run.getSnapshot(runId).status).toBe('paused');

    // Host interjects while paused (becomes slot #2), then step remaining 2 turns to completion.
    await f.command({ runId, kind: 'interject', content: '同意东区试点，补充一下配送时效要求。' });
    await f.run.resumeRun(runId);
    await f.run.waitForIdle(runId);
    expect(f.run.getSnapshot(runId).status).toBe('completed');

    // Rename discussion so title differs from raw task.
    f.run.renameRun({ runId, title: '校园跑腿一期试点' });

    const beforeEdit = f.run.getSnapshot(runId);
    const msg1 = beforeEdit.messages[0]!;
    const msg3 = beforeEdit.messages[2]!;

    // Persist reasoning on inactive draft #1 and active message #3.
    f.db.updateMessageReasoning(msg1.id, '旧草稿的内部推理（应被新版本取代）。');
    f.db.updateMessageReasoning(msg3.id, '先评估东区与西区宿舍楼日均订单密度，再决定试点范围。');

    // Edit #1 so old draft becomes inactive.
    await f.command({ runId, kind: 'editMessage', messageId: msg1.id, content: '第一条修订版：优先覆盖东区 1–3 号楼。' });

    // Generate a discussion summary covering slots 1..2 (summaries must NOT increment #N numbering).
    provider.answers.set(provider.inputs.length, '前两轮达成一致：先在东区 1–3 号楼试点并控制配送时效。');
    const sumPreview = f.run.previewSummary({ runId });
    expect(sumPreview.available).toBe(true);
    const sumGen = f.run.generateSummary({ runId, clientRequestId: 'sum-1', agentId: sumPreview.agentId!, throughSlotId: sumPreview.throughSlotId! });
    await f.run.waitForIdle(runId);
    f.run.confirmSummary({ runId, clientRequestId: 'sum-confirm-1', messageId: sumGen.messageId! });

    // Generate valid PRD + valid Actions + invalid Minutes (invalid must be excluded).
    provider.answers.set(provider.inputs.length, text(validDocuments.prd));
    const prdPreview = f.run.previewArtifact({ runId, kind: 'prd' });
    f.run.generateArtifact({ runId, clientRequestId: 'art-prd', kind: 'prd', agentId: prdPreview.agentId! });
    await f.run.waitForIdle(runId);

    provider.answers.set(provider.inputs.length, text(validDocuments.actions));
    const actPreview = f.run.previewArtifact({ runId, kind: 'actions' });
    f.run.generateArtifact({ runId, clientRequestId: 'art-act', kind: 'actions', agentId: actPreview.agentId! });
    await f.run.waitForIdle(runId);

    provider.answers.set(provider.inputs.length, '{"bad": true}');
    const minPreview = f.run.previewArtifact({ runId, kind: 'minutes' });
    f.run.generateArtifact({ runId, clientRequestId: 'art-min', kind: 'minutes', agentId: minPreview.agentId! });
    await f.run.waitForIdle(runId);

    const exporter = new DiscussionExportService(f.db, f.run);

    // Default: no reasoning, no artifacts.
    const plain = await exporter.exportMarkdown({ runId, target: 'clipboard' });
    expect(plain.saved).toBe(false);
    expect(plain.text).toBeDefined();
    const mdPlain = plain.text!;
    expect(mdPlain).toContain('# 校园跑腿一期试点');
    expect(mdPlain).toContain('- 所属项目：Host fixture');
    expect(mdPlain).toContain('- 原始讨论目标：请各位详细评估校园跑腿一期试点范围');
    expect(mdPlain).toContain('- 参与成员：成员 a（内置演示（Mock））、成员 b（内置演示（Mock））、成员 c（内置演示（Mock））');
    expect(mdPlain).toContain('## #1 成员 a（内置演示（Mock））');
    expect(mdPlain).toContain('第一条修订版：优先覆盖东区 1–3 号楼。');
    expect(mdPlain).not.toContain('第一条原始草稿（不应出现在最终导出中）');
    expect(mdPlain).toContain('## #2 主持人');
    expect(mdPlain).toContain('同意东区试点，补充一下配送时效要求。');
    expect(mdPlain).toContain('## #3 成员 b（内置演示（Mock））');
    expect(mdPlain).toContain('## #4 成员 c（内置演示（Mock））');
    expect(mdPlain).toContain('## 讨论摘要');
    expect(mdPlain).not.toContain('## #5');
    expect(mdPlain).not.toContain('<details>');
    expect(mdPlain).not.toContain('先评估东区与西区宿舍楼日均订单密度');
    expect(mdPlain).not.toContain('## 本场产物');

    // With reasoning + artifacts enabled.
    const rich = await exporter.exportMarkdown({
      runId,
      target: 'clipboard',
      includeReasoning: true,
      includeArtifacts: true,
    });
    const mdRich = rich.text!;
    expect(mdRich).toContain('<details>\n<summary>思考过程</summary>\n\n先评估东区与西区宿舍楼日均订单密度，再决定试点范围。\n\n</details>');
    expect(mdRich).not.toContain('旧草稿的内部推理');
    expect(mdRich).toContain('## 本场产物');
    expect(mdRich).toContain('# 校园跑腿平台');
    expect(mdRich).toContain('R1 下单');
    expect(mdRich).toContain('# 跑腿平台行动清单');
    expect(mdRich).toContain('| A1 | 调研同类产品 | 起草者 | 周五前 | 未开始 |');
    expect(mdRich).not.toContain('"bad"');
  });

  it('handles file target save/cancel cleanly without leaking directory paths and throws not_found for missing run', async () => {
    const f = hostFixture();
    const { runId } = await startFree(f, { mode: 'automatic', maxTurns: 1 });
    await f.run.waitForIdle(runId);

    const exporter = new DiscussionExportService(f.db, f.run);

    // Unknown runId throws ContractError('not_found').
    await expect(exporter.exportMarkdown({ runId: 'missing-run', target: 'clipboard' }))
      .rejects.toMatchObject({ code: 'not_found' } satisfies Partial<ContractError>);

    // Canceled file save writes nothing and returns saved: false.
    const canceled = await exporter.exportMarkdown({ runId, target: 'file' }, async () => undefined);
    expect(canceled).toEqual({ runId, target: 'file', saved: false });

    // Confirmed file save writes UTF-8 Markdown and returns only basename.
    const dir = mkdtempSync(join(tmpdir(), 'roundtable-export-'));
    tempDirs.push(dir);
    let suggestedName = '';
    const saved = await exporter.exportMarkdown({ runId, target: 'file' }, async defaultName => {
      suggestedName = defaultName;
      return join(dir, defaultName);
    });
    expect(suggestedName).toMatch(/\.md$/u);
    expect(saved).toEqual({ runId, target: 'file', saved: true, fileName: suggestedName });
    const written = readFileSync(join(dir, suggestedName), 'utf8');
    expect(written).toContain('# Trusted task');
    expect(written).toContain(`## #1 ${members[0]!.displayName}`);
  });
});
