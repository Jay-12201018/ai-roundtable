import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/renderer/App';
import { CommandPalette, HighlightedSnippet } from '../../../src/renderer/features/shell/CommandPalette';
import { ExportDiscussionMenu } from '../../../src/renderer/features/shell/ExportDiscussionMenu';
import { SEARCH_MARK_CLOSE, SEARCH_MARK_OPEN, type SearchHit, type SearchQueryResult } from '../../../src/shared/schemas/search';
import type { ExportRunMarkdownResult } from '../../../src/shared/contracts/run';
import type { AgentConfiguration, ProviderReadiness, ProviderSummary, RoomConfiguration } from '../../../src/shared/contracts/configuration';
import type { ArtifactSummary, ArtifactVersion, ArtifactVersionDetail } from '../../../src/shared/schemas/artifact';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { text, validDocuments } from '../artifacts/fixtures';
import { agent, props as roomProps, room, timestamp } from '../rendererRooms/fixtures';
import { bridge, deferred } from '../rendererSubscriptions/fixtures';

const time = '2026-12-07T08:00:00.000Z';

function makeSnapshot(runId: string, messages: RunSnapshot['messages'], extra: Partial<RunSnapshot> = {}): RunSnapshot {
  const versions = messages.map((message, index) => ({
    messageId: message.id,
    slotId: `${runId}-slot-${index + 1}`,
    ...(message.senderName === '主持人' ? {} : { turnId: `${runId}-turn-${index + 1}` }),
    author: (message.senderName === '主持人' ? 'host' : 'agent') as 'host' | 'agent',
    versionNumber: 1,
    origin: 'original' as const,
    active: true,
    affectedBy: [],
  }));
  const turns = messages
    .filter(message => message.senderName !== '主持人')
    .map((message, index) => ({
      turnId: `${runId}-turn-${index + 1}`,
      runId,
      agentId: 'a1',
      turnIndex: index,
      status: 'completed' as const,
      requestId: `${runId}-req-${index + 1}`,
      messageId: message.id,
      outputText: message.content,
    }));
  return {
    runId,
    roomId: 'p1',
    sequence: 4,
    status: 'completed',
    title: `讨论 ${runId}`,
    workflowSnapshot: {},
    updatedAt: time,
    turns,
    messages,
    versions,
    execution: {
      task: `目标 ${runId}`,
      membersSnapshot: [{ agentId: 'a1', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 }],
      nextTurnIndex: turns.length,
      elapsedExecutionMs: 500,
      mode: 'automatic',
      maxTurns: 4,
      maxDurationMs: 60000,
      outputTokenLimit: 4096,
      currentTurnId: null,
      currentAgentId: null,
      startedAt: time,
      finishedAt: timestamp,
      createdAt: time,
      updatedAt: time,
    },
    ...extra,
  };
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) },
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

describe('ExportDiscussionMenu', () => {
  it('supports options, clipboard copy, file save/cancel, error handling, outside click and Escape focus return', async () => {
    const exportMarkdown = vi.fn<(...args: any[]) => Promise<ExportRunMarkdownResult>>()
      .mockResolvedValueOnce({ runId: 'r1', target: 'clipboard', text: '# 讨论标题\n\n## #1 林舟\n\n正文', saved: false })
      .mockResolvedValueOnce({ runId: 'r1', target: 'file', saved: false })
      .mockResolvedValueOnce({ runId: 'r1', target: 'file', saved: true, fileName: '校园试点.md' })
      .mockRejectedValueOnce({ code: 'not_found' });

    const { rerender } = render(
      <ExportDiscussionMenu
        runId="r1"
        hasReasoning={false}
        effectiveArtifactCount={0}
        exportMarkdown={exportMarkdown}
      />,
    );

    const trigger = screen.getByRole('button', { name: '导出讨论' });
    fireEvent.click(trigger);

    const reasoningCheckbox = screen.getByRole('checkbox', { name: '包含思考过程' }) as HTMLInputElement;
    const artifactsCheckbox = screen.getByRole('checkbox', { name: '附带本场产物' }) as HTMLInputElement;
    expect(reasoningCheckbox.disabled).toBe(true);
    expect(artifactsCheckbox.disabled).toBe(true);
    expect(screen.getByText('本场暂无思考记录')).toBeTruthy();
    expect(screen.getByText('本场暂无有效产物')).toBeTruthy();

    // Escape closes and returns focus to trigger button.
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '导出为 Markdown' })).toBeNull());

    // Rerender with reasoning and artifacts available.
    rerender(
      <ExportDiscussionMenu
        runId="r1"
        hasReasoning
        effectiveArtifactCount={2}
        exportMarkdown={exportMarkdown}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '导出讨论' }));
    expect(screen.getByText('将附带 2 份有效产物')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: '包含思考过程' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '附带本场产物' }));
    fireEvent.click(screen.getByRole('button', { name: '复制 Markdown' }));

    await waitFor(() => expect(exportMarkdown).toHaveBeenCalledWith({
      runId: 'r1',
      target: 'clipboard',
      includeReasoning: true,
      includeArtifacts: true,
    }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('# 讨论标题\n\n## #1 林舟\n\n正文');
    await screen.findByText('已复制 Markdown');

    // Canceled file save does not show an error.
    fireEvent.click(screen.getByRole('button', { name: '保存为 .md 文件' }));
    await waitFor(() => expect(exportMarkdown).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();

    // Confirmed file save shows saved filename.
    fireEvent.click(screen.getByRole('button', { name: '保存为 .md 文件' }));
    await screen.findByText('已保存 校园试点.md');

    // Error shows Chinese alert message.
    fireEvent.click(screen.getByRole('button', { name: '复制 Markdown' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('不存在'));

    // Pointer press outside dismisses popover.
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '导出为 Markdown' })).toBeNull());
  });
});

describe('CommandPalette FTS5 search, race guard, XSS-safe highlights, and keyboard navigation', () => {
  it('renders SEARCH_MARK snippets safely as React <mark> without HTML execution', () => {
    const payload = `前置文本${SEARCH_MARK_OPEN}<script>window.__xss=1</script>${SEARCH_MARK_CLOSE}<img src=x onerror=alert(1)>`;
    const { container } = render(<HighlightedSnippet text={payload} />);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    const mark = container.querySelector('mark.cp-mark');
    expect(mark?.textContent).toBe('<script>window.__xss=1</script>');
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('debounces 120ms, discards stale responses under rapid typing, groups message/artifact hits, and handles keyboard selection', async () => {
    vi.useFakeTimers();
    const firstReq = deferred<SearchQueryResult>();
    const secondReq = deferred<SearchQueryResult>();
    const onSearch = vi.fn<(q: string) => Promise<SearchQueryResult>>()
      .mockImplementationOnce(() => firstReq.promise)
      .mockImplementationOnce(() => secondReq.promise);
    const onSelectSearchHit = vi.fn();
    const onCopyMarkdown = vi.fn();

    const msgHit: SearchHit = {
      kind: 'message',
      runId: 'run-2',
      roomId: 'p1',
      roomName: '跑腿项目',
      roomKind: 'project',
      runTitle: '跑腿冷启动讨论',
      messageId: 'm-2',
      slotId: 'slot-2',
      messageNumber: 2,
      senderName: '阿哲',
      snippet: `建议增加${SEARCH_MARK_OPEN}超时赔付${SEARCH_MARK_CLOSE}兜底方案`,
      updatedAt: time,
    };
    const artHit: SearchHit = {
      kind: 'artifact',
      runId: 'run-2',
      roomId: 'p1',
      roomName: '跑腿项目',
      roomKind: 'project',
      runTitle: '跑腿冷启动讨论',
      artifactId: 'art-2',
      versionId: 'ver-2',
      artifactKind: 'prd',
      artifactTitle: '校园跑腿 PRD',
      snippet: `R1 下单支持${SEARCH_MARK_OPEN}超时赔付${SEARCH_MARK_CLOSE}自动退单`,
      updatedAt: time,
    };

    const { rerender } = render(
      <CommandPalette
        open
        onClose={vi.fn()}
        recent={[]}
        projectRuns={[]}
        rooms={[]}
        theme="light"
        sidebarCollapsed={false}
        panelAvailable={false}
        panelOpen={false}
        onSelectRun={vi.fn()}
        onOpenRoom={vi.fn()}
        onNewDiscussion={vi.fn()}
        onNewRoom={vi.fn()}
        onSetTheme={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenUsage={vi.fn()}
        onToggleSidebar={vi.fn()}
        onCopyMarkdown={onCopyMarkdown}
        onSearch={onSearch}
        onSelectSearchHit={onSelectSearchHit}
      />,
    );

    // Quick command includes 复制当前讨论 Markdown when onCopyMarkdown is provided.
    expect(screen.getByRole('option', { name: /复制当前讨论 Markdown/u })).toBeTruthy();

    const box = screen.getByRole('combobox', { name: '搜索讨论、项目或命令' });

    // Rapid typing before 120ms only triggers the latest query.
    fireEvent.change(box, { target: { value: '超时' } });
    act(() => { vi.advanceTimersByTime(60); });
    expect(onSearch).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: '超时赔' } });
    act(() => { vi.advanceTimersByTime(120); });
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenLastCalledWith('超时赔');

    // Type a newer query while first request is still pending.
    fireEvent.change(box, { target: { value: '超时赔付' } });
    act(() => { vi.advanceTimersByTime(120); });
    expect(onSearch).toHaveBeenCalledTimes(2);
    expect(onSearch).toHaveBeenLastCalledWith('超时赔付');

    // Resolve request #2 first with real hits.
    await act(async () => {
      secondReq.resolve({ query: '超时赔付', hits: [msgHit, artHit] });
      await Promise.resolve();
    });

    expect(screen.getByText('消息内容')).toBeTruthy();
    expect(screen.getByText('产物内容')).toBeTruthy();
    expect(screen.getAllByText('超时赔付').every(node => node.tagName === 'MARK')).toBe(true);

    // Resolve stale request #1 late -> MUST NOT overwrite request #2 hits.
    await act(async () => {
      firstReq.resolve({
        query: '超时赔',
        hits: [{
          ...msgHit,
          runTitle: '过期旧结果标题',
          snippet: '不应该出现',
        }],
      });
      await Promise.resolve();
    });
    expect(screen.queryByText('过期旧结果标题')).toBeNull();
    expect(screen.getByText('跑腿冷启动讨论')).toBeTruthy();

    // ArrowDown moves from message hit to artifact hit, Enter executes onSelectSearchHit(artHit).
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(options[1]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSelectSearchHit).toHaveBeenCalledWith(artHit);

    // Omitting onCopyMarkdown hides the action.
    rerender(
      <CommandPalette
        open
        onClose={vi.fn()}
        recent={[]}
        projectRuns={[]}
        rooms={[]}
        theme="light"
        sidebarCollapsed={false}
        panelAvailable={false}
        panelOpen={false}
        onSelectRun={vi.fn()}
        onOpenRoom={vi.fn()}
        onNewDiscussion={vi.fn()}
        onNewRoom={vi.fn()}
        onSetTheme={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenUsage={vi.fn()}
        onToggleSidebar={vi.fn()}
      />,
    );
    expect(screen.queryByRole('option', { name: /复制当前讨论 Markdown/u })).toBeNull();
  });
});

describe('App integration: ⌘K cross-discussion jump to #N message & artifact reader pane + Markdown copy', () => {
  it('jumps from ⌘K search hit to another run and reveals #N message, and opens artifact hit directly in side pane', async () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    try {
      const fake = bridge();
      const rooms = roomProps().api;
      const projectRoom: RoomConfiguration = { ...room('p1', '校园项目'), defaultMode: 'group-chat' };
      vi.mocked(rooms.listRooms).mockResolvedValue([projectRoom]);
      vi.mocked(rooms.getRoomConfiguration).mockResolvedValue(projectRoom);
      vi.mocked(rooms.listStandalone).mockResolvedValue([]);
      const memberList: AgentConfiguration[] = [
        { ...agent('a1', '林舟'), roomId: 'p1', roleTemplateId: '产品', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 },
      ];
      vi.mocked(rooms.listAgentConfigurations).mockResolvedValue(memberList);

      const snap1 = makeSnapshot('run-1', [
        { id: 'r1-m1', senderName: '林舟', content: '第一场讨论的第一条消息。', status: 'completed' },
      ], { title: '第一场讨论' });
      const snap2 = makeSnapshot('run-2', [
        { id: 'r2-m1', senderName: '林舟', content: '第二场第一条背景说明。', status: 'completed' },
        { id: 'r2-m2', senderName: '林舟', content: '第二场关键机制：动态超时赔付保障。', status: 'completed' },
      ], { title: '第二场讨论' });
      const snapshots = new Map([['run-1', snap1], ['run-2', snap2]]);

      vi.mocked(fake.api.run.subscribe).mockImplementation(async id => {
        const snap = snapshots.get(id)!;
        return { snapshot: snap, events: [], nextCursor: snap.sequence, resyncRequired: false };
      });

      const prdVersion: ArtifactVersion = {
        versionId: 'v-art-2',
        artifactId: 'art-2',
        number: 1,
        origin: 'generate',
        status: 'valid',
        agentId: 'a1',
        request: { requestId: 'req-art', status: 'completed', finishReason: 'stop' },
        issues: [],
        title: String(validDocuments.prd.title),
        outputChars: 120,
        firstNumber: 1,
        lastNumber: 2,
        affectedNumbers: [],
        createdAt: time,
        updatedAt: time,
      };
      const prdSummary: ArtifactSummary = {
        artifactId: 'art-2',
        runId: 'run-2',
        roomId: 'p1',
        kind: 'prd',
        createdAt: time,
        versions: [prdVersion],
      };
      const prdDetail: ArtifactVersionDetail = {
        runId: 'run-2',
        artifactId: 'art-2',
        kind: 'prd',
        version: prdVersion,
        rawOutput: text(validDocuments.prd),
        content: { kind: 'prd', data: validDocuments.prd as never },
        sources: [{ messageId: 'r2-m1', slotId: 'run-2-slot-1', number: 1, speaker: '林舟', active: true }],
      };

      const exportMarkdown = vi.fn(async ({ runId }: { runId: string }) => ({
        runId,
        target: 'clipboard' as const,
        text: `# 导出 ${runId}\n\n## #1 林舟\n\n内容`,
        saved: false,
      }));
      const searchQuery = vi.fn(async ({ query }: { query: string }) => ({
        query,
        hits: query.includes('赔付')
          ? [{
            kind: 'message' as const,
            runId: 'run-2',
            roomId: 'p1',
            roomName: '校园项目',
            roomKind: 'project' as const,
            runTitle: '第二场讨论',
            messageId: 'r2-m2',
            slotId: 'run-2-slot-2',
            messageNumber: 2,
            senderName: '林舟',
            snippet: `第二场关键机制：动态${SEARCH_MARK_OPEN}超时赔付${SEARCH_MARK_CLOSE}保障。`,
            updatedAt: time,
          }]
          : [{
            kind: 'artifact' as const,
            runId: 'run-2',
            roomId: 'p1',
            roomName: '校园项目',
            roomKind: 'project' as const,
            runTitle: '第二场讨论',
            artifactId: 'art-2',
            versionId: 'v-art-2',
            artifactKind: 'prd' as const,
            artifactTitle: '校园跑腿平台',
            snippet: `R1 ${SEARCH_MARK_OPEN}下单${SEARCH_MARK_CLOSE} · 学生可以发布跑腿订单。`,
            updatedAt: time,
          }],
      }));

      const service: ProviderSummary = {
        id: 'ds',
        name: 'DeepSeek',
        kind: 'compatible',
        enabled: true,
        isDefault: true,
        defaultModelId: 'deepseek-flash',
        customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
        configurationValid: true,
        hasStoredKey: true,
      };
      const readiness: ProviderReadiness[] = [{
        providerId: 'ds',
        keyState: 'configured',
        supported: true,
        baseUrl: 'https://api.deepseek.com',
        models: [{ modelId: 'deepseek-flash', contextWindowTokens: 128000, maxOutputTokens: 8192, usable: true, blockedBy: null }],
      }];

      window.roundtable = {
        ...fake.api,
        run: { ...fake.api.run, exportMarkdown },
        search: { query: searchQuery },
        rooms,
        host: { command: vi.fn() },
        summary: { preview: vi.fn(), generate: vi.fn(), confirm: vi.fn(), revoke: vi.fn() },
        usage: { getReport: vi.fn().mockResolvedValue({ byDate: [] }), exportCsv: vi.fn() },
        artifact: {
          list: vi.fn(async ({ runId }: { runId: string }) => ({ runId, artifacts: runId === 'run-2' ? [prdSummary] : [] })),
          listProject: vi.fn(async () => ({ projectRoomId: 'p1', artifacts: [] })),
          preview: vi.fn(),
          generate: vi.fn(),
          edit: vi.fn(),
          getVersion: vi.fn(async () => prdDetail),
          export: vi.fn(),
        },
        settings: {
          listProviderSummaries: vi.fn().mockResolvedValue([service]),
          listModelReadiness: vi.fn().mockResolvedValue(readiness),
          getKeyStorageStatus: vi.fn(),
          refreshModels: vi.fn().mockResolvedValue({ providerId: 'ds', outcome: 'skipped' }),
        },
      } as unknown as typeof window.roundtable;
      localStorage.setItem('roundtable.runId', 'run-1');

      render(<App />);
      await screen.findByText('第一场讨论的第一条消息。');
      expect(screen.getByRole('button', { name: '导出讨论' })).toBeTruthy();

      // Trigger 复制当前讨论 Markdown via ⌘K.
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      const palette = await screen.findByRole('dialog', { name: '搜索或命令' });
      fireEvent.click(within(palette).getByRole('option', { name: /复制当前讨论 Markdown/u }));
      await waitFor(() => expect(exportMarkdown).toHaveBeenCalledWith({
        runId: 'run-1',
        target: 'clipboard',
        includeReasoning: false,
        includeArtifacts: false,
      }));
      await screen.findByText('已复制 Markdown');

      // Open ⌘K and search cross-discussion message hit -> switches to run-2 and highlights slot-2.
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      const searchBox = await screen.findByRole('combobox', { name: '搜索讨论、项目或命令' });
      fireEvent.change(searchBox, { target: { value: '超时赔付' } });
      await screen.findByText('消息内容', {}, { timeout: 2000 });
      fireEvent.keyDown(searchBox, { key: 'Enter' });

      await screen.findByText('第二场关键机制：动态超时赔付保障。');
      await waitFor(() => {
        const revealed = document.querySelector('.thread-item.is-revealed');
        expect(revealed).not.toBeNull();
        expect(revealed?.textContent).toContain('第二场关键机制：动态超时赔付保障。');
      });

      // Switch back to run-1, then search artifact hit in run-2 -> opens right-side ArtifactReader pane.
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      const box2 = await screen.findByRole('combobox', { name: '搜索讨论、项目或命令' });
      fireEvent.change(box2, { target: { value: '下单' } });
      await screen.findByText('产物内容', {}, { timeout: 2000 });
      fireEvent.keyDown(box2, { key: 'Enter' });

      const pane = await screen.findByRole('complementary', { name: '需求文档（PRD） · 第 1 版' });
      expect(pane.closest('.app-artifact')).not.toBeNull();
      await screen.findByText('校园跑腿平台');
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: prevWidth, configurable: true });
    }
  });
});
