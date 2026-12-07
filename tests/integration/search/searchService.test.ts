// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import type { PrdContent } from '../../../src/shared/schemas/artifact';
import { SEARCH_MARK_CLOSE, SEARCH_MARK_OPEN } from '../../../src/shared/schemas/search';
import { ArtifactService } from '../../../src/main/artifact/ArtifactService';
import { SearchService, extractArtifactReadableText } from '../../../src/main/search/SearchService';
import { closeFixtures, hostFixture, members, roomId, ScriptedProvider } from '../host/fixtures';
import { text, validDocuments } from '../../unit/artifacts/fixtures';

afterEach(closeFixtures);

describe('SearchService (D183 FTS5 + LIKE)', () => {
  it('extracts clean readable text from all four structured artifact kinds without raw JSON braces', () => {
    const prdText = extractArtifactReadableText('prd', text(validDocuments.prd));
    expect(prdText.title).toBe('校园跑腿平台');
    expect(prdText.body).toContain('R1 下单');
    expect(prdText.body).toContain('学生可以发布跑腿订单');
    expect(prdText.body).not.toContain('{');
    expect(prdText.body).not.toContain('"acceptanceCriteria"');

    const minutesText = extractArtifactReadableText('minutes', text(validDocuments.minutes));
    expect(minutesText.title).toBe('跑腿平台讨论纪要');
    expect(minutesText.body).toContain('先做校内配送');
    expect(minutesText.body).not.toContain('{');

    const actionsText = extractArtifactReadableText('actions', text(validDocuments.actions));
    expect(actionsText.body).toContain('A1 调研同类产品');
    expect(actionsText.body).not.toContain('{');

    const codeText = extractArtifactReadableText('code', text(validDocuments.code));
    expect(codeText.body).toContain('src/order/validate.ts');
    expect(codeText.body).toContain('export const ok');
    expect(codeText.body).not.toContain('"files"');

    const generic = extractArtifactReadableText('minutes', JSON.stringify({
      title: '评审结论',
      summary: '确定采用双轨灰度上线。',
      sections: [{ heading: '风险兜底', content: '超时 15 分钟自动退单。' }],
    }));
    expect(generic.title).toBe('评审结论');
    expect(generic.body).toContain('确定采用双轨灰度上线');
    expect(generic.body).toContain('超时 15 分钟自动退单');
    expect(generic.body).not.toContain('{');
  });

  it('searches active messages and valid artifacts across 3+ char FTS5, 1-2 char LIKE, multi-term queries, and excludes inactive/archived rows', async () => {
    const provider = new ScriptedProvider();
    provider.answers.set(0, '第一轮草稿：唯一淘汰词旧版本。');
    provider.answers.set(1, '建议在东区设置超时赔付兜底机制，同时支持 30 分钟内免手续费退单。');

    const f = hostFixture(provider);
    const run1 = await f.run.start({ roomId, task: '校园跑腿试点规则', workflowSnapshot: {}, mode: 'automatic', maxTurns: 2 });
    await f.run.waitForIdle(run1.runId);
    f.run.renameRun({ runId: run1.runId, title: '试点规则方案' });

    // Edit message #1 -> old draft must disappear from search index.
    const snap1 = f.run.getSnapshot(run1.runId);
    await f.command({ runId: run1.runId, kind: 'editMessage', messageId: snap1.messages[0]!.id, content: '修订后首条发言：确认东区宿舍楼试行。' });

    // Create valid PRD v1, then edit to valid PRD v2 so only latest valid version is indexed.
    const artifacts = new ArtifactService(f.db, f.run);
    provider.answers.set(provider.inputs.length, text(validDocuments.prd));
    const prdPreview = f.run.previewArtifact({ runId: run1.runId, kind: 'prd' });
    const gen = f.run.generateArtifact({ runId: run1.runId, clientRequestId: 's-prd-1', kind: 'prd', agentId: prdPreview.agentId! });
    await f.run.waitForIdle(run1.runId);
    const basePrd = validDocuments.prd as PrdContent;
    const editedPrd: PrdContent = {
      ...basePrd,
      title: '校园跑腿二期 PRD',
      requirements: [{
        ...basePrd.requirements[0]!,
        description: '支持夜间宿舍楼加急配送与异常赔付核算。',
      }],
    };
    const v2 = artifacts.edit({ runId: run1.runId, clientRequestId: 's-prd-edit', versionId: gen.versionId, text: text(editedPrd) });

    // Standalone discussion message should also be searchable with roomKind: 'standalone'.
    f.db.createProvider({ id: 'mock-p', name: 'Mock', kind: 'mock', defaultModelId: 'mock', customModels: [{ id: 'mock', name: 'Mock' }] });
    let standaloneCounter = 0;
    const standaloneRoom = f.db.createStandalone({ fallbackModel: { providerId: 'mock-p', modelId: 'mock' } }, () => `standalone-room-${++standaloneCounter}`);
    const standaloneRun = await f.run.start({ roomId: standaloneRoom.id, task: '独立讨论搜索验证', workflowSnapshot: {}, mode: 'automatic', maxTurns: 1 });
    await f.run.waitForIdle(standaloneRun.runId);
    const standaloneMsg = f.run.getSnapshot(standaloneRun.runId).messages[0]!;
    f.db.updateMessage(standaloneMsg.id, '独立讨论里的专属关键词：灰度分流开关。', 'completed');

    // Create an archived room whose messages must stay excluded unless includeArchived is true.
    f.db.createRoom({ id: 'archived-room', name: '已归档项目', objective: '' });
    f.db.insertAgent({ ...members[0]!, id: 'arch-a', roomId: 'archived-room' });
    const archRun = await f.run.start({ roomId: 'archived-room', task: '归档讨论', workflowSnapshot: {}, mode: 'automatic', maxTurns: 1 });
    await f.run.waitForIdle(archRun.runId);
    const archMsgId = f.run.getSnapshot(archRun.runId).messages[0]!.id;
    f.db.updateMessage(archMsgId, '这是归档空间里的超时赔付记录。', 'completed');
    f.db.archiveRoom('archived-room', true);

    const search = new SearchService(f.db);

    // 1. FTS5 3+ char search hits active message with PUA highlight markers.
    const ftsRes = search.query({ query: '超时赔付' });
    expect(ftsRes.hits).toHaveLength(1);
    expect(ftsRes.hits[0]).toMatchObject({
      kind: 'message',
      runId: run1.runId,
      runTitle: '试点规则方案',
      roomKind: 'project',
      messageNumber: 2,
    });
    expect(ftsRes.hits[0]!.snippet).toContain(`${SEARCH_MARK_OPEN}超时赔付${SEARCH_MARK_CLOSE}`);

    // 2. Old edited-away draft never shows up.
    expect(search.query({ query: '唯一淘汰词' }).hits).toEqual([]);

    // 3. 1-2 char LIKE fallback finds short terms.
    const shortRes = search.query({ query: '兜底' });
    expect(shortRes.hits.some(hit => hit.kind === 'message' && hit.snippet.includes(`${SEARCH_MARK_OPEN}兜底${SEARCH_MARK_CLOSE}`))).toBe(true);

    // 4. Multi-term space-separated search works across message and latest valid artifact.
    const multiMsg = search.query({ query: '东区 退单' });
    expect(multiMsg.hits).toHaveLength(1);
    expect(multiMsg.hits[0]!.snippet).toContain(`${SEARCH_MARK_OPEN}东区${SEARCH_MARK_CLOSE}`);

    const artHit = search.query({ query: '加急配送' });
    expect(artHit.hits).toHaveLength(1);
    expect(artHit.hits[0]).toMatchObject({
      kind: 'artifact',
      runId: run1.runId,
      versionId: v2.versionId,
      artifactKind: 'prd',
      artifactTitle: '校园跑腿二期 PRD',
    });
    expect(artHit.hits[0]!.snippet).toContain(`${SEARCH_MARK_OPEN}加急配送${SEARCH_MARK_CLOSE}`);
    expect(artHit.hits[0]!.snippet).not.toContain('{');

    // Old v1 artifact text that was replaced in v2 does NOT appear.
    expect(search.query({ query: '学生可以发布跑腿订单' }).hits).toEqual([]);

    // 5. Standalone discussion returns roomKind: 'standalone'.
    const standaloneHits = search.query({ query: '灰度分流' }).hits;
    expect(standaloneHits).toHaveLength(1);
    expect(standaloneHits[0]).toMatchObject({ kind: 'message', roomKind: 'standalone', runId: standaloneRun.runId });

    // 6. Raw JSON schema keys never surface as false artifact matches.
    expect(search.query({ query: 'acceptanceCriteria' }).hits).toEqual([]);

    // 7. Empty string, punctuation, quotes, wildcards never throw.
    for (const q of ['', '   ', '"""', '()[]', '---', '%_\\']) {
      expect(() => search.query({ query: q })).not.toThrow();
    }
    expect(search.query({ query: '' }).hits).toEqual([]);

    // 8. Archived room hits only appear when includeArchived is true.
    expect(search.query({ query: '归档空间' }).hits).toEqual([]);
    expect(search.query({ query: '归档空间', includeArchived: true }).hits).toHaveLength(1);
  });
});
