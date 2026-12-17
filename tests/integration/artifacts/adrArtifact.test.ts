// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactService } from '../../../src/main/artifact/ArtifactService';
import { Database } from '../../../src/main/database/Database';
import { DiscussionExportService } from '../../../src/main/export/DiscussionExportService';
import { MemoryService } from '../../../src/main/memory/MemoryService';
import { createPublicMessagesBuilder } from '../../../src/main/context/wirePublicContext';
import { SearchService } from '../../../src/main/search/SearchService';
import { RunService } from '../../../src/main/services/RunService';
import {
  artifactListSchema,
  artifactVersionDetailSchema,
  type AdrContent,
} from '../../../src/shared/schemas/artifact';
import { messageTextOf } from '../../../src/shared/schemas/provider';
import { SEARCH_MARK_CLOSE, SEARCH_MARK_OPEN } from '../../../src/shared/schemas/search';
import { closeFixtures, hostFixture, members, roomId, ScriptedProvider } from '../host/fixtures';
import { clone, text, validDocuments } from '../../unit/artifacts/fixtures';

afterEach(closeFixtures);

describe('ADR 5th artifact end-to-end backend integration (D193)', () => {
  it('supports generation, empty/invalid handling, source invalidation, host edit, regeneration, FTS5 search, and discussion export', async () => {
    const provider = new ScriptedProvider();
    const f = hostFixture(provider);
    const artifacts = new ArtifactService(f.db, f.run);
    const exporter = new DiscussionExportService(f.db, f.run);
    const search = new SearchService(f.db);

    const { runId } = await f.run.start({
      roomId,
      task: '敲定订单状态存储与首期履约边界',
      workflowSnapshot: {},
      mode: 'automatic',
      maxTurns: 3,
    });
    await f.run.waitForIdle(runId);

    // 1. Empty "nothing" response becomes status `empty` and refuses export, while host edit creates valid v2.
    provider.answers.set(provider.inputs.length, JSON.stringify({ nothing: '讨论尚未进入技术选型阶段。' }));
    const preview1 = f.run.previewArtifact({ runId, kind: 'adr' });
    expect(preview1.available).toBe(true);
    const emptyGen = f.run.generateArtifact({ runId, clientRequestId: 'adr-empty', kind: 'adr', agentId: preview1.agentId! });
    await f.run.waitForIdle(runId);

    const emptyDetail = artifacts.getVersion({ runId, versionId: emptyGen.versionId });
    expect(emptyDetail.version).toMatchObject({
      number: 1,
      status: 'empty',
      emptyReason: '讨论尚未进入技术选型阶段。',
      issues: [],
    });
    await expect(
      artifacts.export({ runId, clientRequestId: 'exp-empty', versionId: emptyGen.versionId, format: 'markdown', target: 'clipboard' }),
    ).rejects.toMatchObject({ code: 'invalid_state' });

    // 2. Host edits from empty state into a valid ADR v2 (and verifies invalid chosenOptionId is blocked first).
    const badAdr = clone(validDocuments.adr) as AdrContent;
    badAdr.decision.chosenOptionId = 'O9';
    expect(() =>
      artifacts.edit({ runId, clientRequestId: 'adr-edit-bad', versionId: emptyGen.versionId, text: text(badAdr) }),
    ).toThrowError(expect.objectContaining({ detail: expect.objectContaining({ code: 'invalid_input', field: 'text' }) }));

    const v1Adr = clone(validDocuments.adr) as AdrContent;
    v1Adr.title = '首期配送范围决策（初版）';
    v1Adr.decision.decidedBy = null;
    const editedV2 = artifacts.edit({
      runId,
      clientRequestId: 'adr-edit-ok',
      versionId: emptyGen.versionId,
      text: text(v1Adr),
    });
    expect(artifacts.getVersion({ runId, versionId: editedV2.versionId })).toMatchObject({
      kind: 'adr',
      version: { number: 2, origin: 'edit', status: 'valid', affectedNumbers: [] },
      content: { kind: 'adr', data: v1Adr },
    });

    // 3. Edit upstream message #1 -> ADR v2 becomes affected ([1]), and sources[0].active becomes false.
    const firstMsgId = f.run.getSnapshot(runId).turns[0]!.messageId!;
    await f.command({ runId, kind: 'editMessage', messageId: firstMsgId, content: '主持人修订第 1 条：首期仅在东区 1–2 号楼试跑。' });
    const affectedDetail = artifacts.getVersion({ runId, versionId: editedV2.versionId });
    expect(affectedDetail.version.affectedNumbers).toEqual([1]);
    expect(affectedDetail.sources[0]).toMatchObject({ messageId: firstMsgId, number: 1, active: false });

    // Discussion Markdown export with artifacts reflects the affected ADR cleanly with honest Unknown marker.
    const affectedExport = exporter.formatMarkdown({ runId, includeReasoning: false, includeArtifacts: true });
    expect(affectedExport.markdown).toContain('## 本场产物');
    expect(affectedExport.markdown).toContain('# 首期配送范围决策（初版）');
    expect(affectedExport.markdown).toContain('采纳方案：O1 仅限校内配送');
    expect(affectedExport.markdown).toContain('决定人：未知');
    expect(affectedExport.markdown).toContain('依据的部分发言后来被修改过，内容可能已经过时。');

    // 4. Regenerate v3 using latest transcript -> clears affectedNumbers and updates prompt cache prefix checks.
    const v3Adr = clone(validDocuments.adr) as AdrContent;
    v3Adr.title = '东区宿舍楼首期配送决策（定稿）';
    v3Adr.consequences.revisitConditions = ['东区连续两周履约稳定性达标后再扩展西区'];
    provider.answers.set(provider.inputs.length, text(v3Adr));
    const regen = f.run.generateArtifact({
      runId,
      clientRequestId: 'adr-regen',
      kind: 'adr',
      agentId: preview1.agentId!,
      artifactId: emptyGen.artifactId,
    });
    await f.run.waitForIdle(runId);

    const request = provider.inputs.at(-1)!;
    expect(request.agentRole).toBe('artifact:adr');
    const promptBody = messageTextOf(request.messages.at(-1)!.content);
    expect(promptBody).toContain('【整理要求 · 决策记录（ADR）】');
    expect(promptBody).toContain('主持人修订第 1 条：首期仅在东区 1–2 号楼试跑。');

    const v3Detail = artifacts.getVersion({ runId, versionId: regen.versionId });
    expect(artifactVersionDetailSchema.safeParse(v3Detail).success).toBe(true);
    expect(v3Detail.version).toMatchObject({
      number: 3,
      origin: 'regenerate',
      status: 'valid',
      affectedNumbers: [],
      firstNumber: 1,
      lastNumber: 3,
    });

    const list = artifacts.list({ runId });
    expect(artifactListSchema.safeParse(list).success).toBe(true);
    expect(list.artifacts).toHaveLength(1);
    expect(list.artifacts[0]!.versions.map(v => [v.number, v.origin, v.status])).toEqual([
      [1, 'generate', 'empty'],
      [2, 'edit', 'valid'],
      [3, 'regenerate', 'valid'],
    ]);

    // 5. FTS5 (3+ chars) and LIKE (1-2 chars) search hit only latest valid ADR v3, never stale v2 or JSON keys.
    const ftsHit = search.query({ query: '履约稳定性' });
    expect(ftsHit.hits).toHaveLength(1);
    expect(ftsHit.hits[0]).toMatchObject({
      kind: 'artifact',
      runId,
      artifactId: emptyGen.artifactId,
      versionId: regen.versionId,
      artifactKind: 'adr',
      artifactTitle: '东区宿舍楼首期配送决策（定稿）',
    });
    expect(ftsHit.hits[0]!.snippet).toContain(`${SEARCH_MARK_OPEN}履约稳定性${SEARCH_MARK_CLOSE}`);
    expect(ftsHit.hits[0]!.snippet).not.toContain('{');

    const shortHit = search.query({ query: '西区' });
    expect(shortHit.hits.some(hit => hit.kind === 'artifact' && hit.artifactKind === 'adr' && hit.versionId === regen.versionId)).toBe(true);

    expect(search.query({ query: '首期配送范围决策（初版）' }).hits).toEqual([]);
    expect(search.query({ query: 'revisitConditions' }).hits).toEqual([]);
    expect(search.query({ query: 'chosenOptionId' }).hits).toEqual([]);

    // 6. Clean discussion export includes updated ADR v3 without stale warning.
    const cleanExport = exporter.formatMarkdown({ runId, includeReasoning: false, includeArtifacts: true });
    expect(cleanExport.markdown).toContain('# 东区宿舍楼首期配送决策（定稿）');
    expect(cleanExport.markdown).toContain('东区连续两周履约稳定性达标后再扩展西区');
    expect(cleanExport.markdown).not.toContain('内容可能已经过时');
  });

  it('carries an effective project ADR into downstream discussions and artifact prompts (D173/D174)', async () => {
    const db = new Database(':memory:');
    db.initialize();
    const provider = new ScriptedProvider();
    const memory = new MemoryService(db);
    const readMemories = (targetRoomId: string) => memory.listForContext(targetRoomId);
    const readArtifacts = (targetRunId: string) => db.listDiscussionArtifacts(targetRunId);
    const run = new RunService(db, provider, createPublicMessagesBuilder(undefined, readMemories, readArtifacts), undefined, undefined, readMemories, readArtifacts);
    const artifacts = new ArtifactService(db, run);

    try {
      db.createRoom({ id: roomId, name: '技术架构治理项目', objective: '', brief: '统一记录技术选型结论。' });
      for (const member of members) db.insertAgent(member);

      // Discussion 1 creates and validates an ADR artifact.
      const run1 = await run.start({ roomId, task: '决定缓存层采用本地内存还是 SQLite 持久化', workflowSnapshot: {}, mode: 'automatic', maxTurns: 3 });
      await run.waitForIdle(run1.runId);
      provider.answers.set(provider.inputs.length, text(validDocuments.adr));
      const adrPreview = run.previewArtifact({ runId: run1.runId, kind: 'adr' });
      const adrGen = run.generateArtifact({ runId: run1.runId, clientRequestId: 'proj-adr-1', kind: 'adr', agentId: adrPreview.agentId! });
      await run.waitForIdle(run1.runId);

      // Project artifact directory lists the ADR cleanly.
      const projectArtifacts = artifacts.listProject({ projectRoomId: roomId });
      expect(projectArtifacts.artifacts).toEqual([
        expect.objectContaining({
          artifactId: adrGen.artifactId,
          versionId: adrGen.versionId,
          kind: 'adr',
          title: (validDocuments.adr as AdrContent).title,
        }),
      ]);

      // Discussion 2 carries the ADR version as project reference material.
      const run2 = await run.start({
        roomId,
        task: '基于既定范围决策拆解第一阶段行动清单',
        workflowSnapshot: {},
        mode: 'automatic',
        maxTurns: 1,
        artifactVersionIds: [adrGen.versionId],
      });
      await run.waitForIdle(run2.runId);

      const turnContext = provider.inputs.at(-1)!.messages.filter(m => m.role === 'system').map(m => messageTextOf(m.content)).join('\n');
      expect(turnContext).toContain('【项目成果 · 应用附上的参考材料】');
      expect(turnContext).toContain(`成果标题：${(validDocuments.adr as AdrContent).title}`);
      expect(turnContext).toContain('先验证核心履约链路与复购率');

      // Downstream artifact generation in Discussion 2 also carries the ADR reference before the task.
      provider.answers.set(provider.inputs.length, text(validDocuments.actions));
      const actPreview = run.previewArtifact({ runId: run2.runId, kind: 'actions' });
      run.generateArtifact({ runId: run2.runId, clientRequestId: 'proj-act-2', kind: 'actions', agentId: actPreview.agentId! });
      await run.waitForIdle(run2.runId);

      const actPrompt = messageTextOf(provider.inputs.at(-1)!.messages.at(-1)!.content);
      expect(actPrompt).toContain('【项目成果 · 应用附上的参考材料】');
      expect(actPrompt).toContain('首期配送范围决策');
      expect(actPrompt.indexOf('【项目成果 · 应用附上的参考材料】')).toBeLessThan(actPrompt.indexOf('【讨论任务 · 主持人设定】'));
    } finally {
      await run.shutdown();
      db.close();
    }
  });
});
