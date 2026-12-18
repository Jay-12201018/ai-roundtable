import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/renderer/App';
import { CommandPalette, matchPaletteScore } from '../../../src/renderer/features/shell/CommandPalette';
import { Sidebar } from '../../../src/renderer/features/shell/Sidebar';
import { Topbar } from '../../../src/renderer/features/shell/Topbar';
import { RoomPage } from '../../../src/renderer/features/rooms/RoomPage';
import { createRendererStore, selectTaskTitle } from '../../../src/renderer/store/rendererStore';
import { publicError } from '../../../src/shared/schemas/error';
import { RUN_TITLE_MAX_CHARS } from '../../../src/shared/schemas/run';
import type { RunEvent, RunSnapshot } from '../../../src/shared/types/run';
import type { RoomConfiguration, RunSummary, StandaloneDiscussion } from '../../../src/shared/contracts/configuration';
import { agent, props as roomProps, room, timestamp } from '../rendererRooms/fixtures';
import { bridge } from '../rendererSubscriptions/fixtures';

const time = '2026-12-06T08:00:00.000Z';
const later = '2026-12-06T08:00:02.000Z';

function makeSnapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    runId: 'run-1',
    roomId: 'p1',
    sequence: 2,
    status: 'completed',
    workflowSnapshot: {},
    updatedAt: time,
    turns: [],
    messages: [{ id: 'm1', senderName: '林舟', content: '已完成试点范围讨论。', status: 'completed' }],
    execution: {
      task: '请问各位，帮我详细分析校园跑腿第一阶段应该覆盖哪几栋楼？',
      membersSnapshot: null,
      nextTurnIndex: 1,
      elapsedExecutionMs: 1200,
      mode: 'automatic',
      maxTurns: 3,
      maxDurationMs: 60000,
      outputTokenLimit: 4096,
      currentTurnId: null,
      currentAgentId: null,
      startedAt: time,
      finishedAt: time,
      createdAt: time,
      updatedAt: time,
    },
    ...overrides,
  };
}

const project = (id: string, name: string, extra: Partial<RoomConfiguration> = {}): RoomConfiguration => ({
  id,
  name,
  objective: '',
  kind: 'project',
  brief: '',
  defaultMode: 'group-chat',
  archivedAt: null,
  createdAt: time,
  updatedAt: time,
  ...extra,
});

const runSummary = (id: string, roomId: string, task: string | null, extra: Partial<RunSummary> = {}): RunSummary => ({
  id,
  roomId,
  status: 'completed',
  task,
  createdAt: time,
  updatedAt: time,
  ...extra,
});

const standaloneItem = (id: string, task: string, members: string[], extra: Partial<RunSummary> = {}): StandaloneDiscussion => ({
  room: { ...project(`s-${id}`, '独立讨论'), kind: 'standalone' },
  run: runSummary(id, `s-${id}`, task, extra),
  members,
});

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('rendererStore title projection & run_title_updated delta', () => {
  it('prefers snapshot.title in selectTaskTitle and falls back cleanly for legacy snapshots', () => {
    const store = createRendererStore();
    store.getState().selectRun('run-1');
    store.getState().applySnapshot(makeSnapshot({ title: '校园跑腿试点范围' }), store.getState().generation);
    expect(selectTaskTitle(store.getState())).toBe('校园跑腿试点范围');

    store.getState().selectRun('run-legacy');
    store.getState().applySnapshot(makeSnapshot({ runId: 'run-legacy', title: undefined }), store.getState().generation);
    expect(selectTaskTitle(store.getState())).toBe('请问各位，帮我详细分析校园跑腿第一阶段应该覆盖哪几栋楼？');

    store.getState().selectRun('run-empty');
    store.getState().applySnapshot(makeSnapshot({ runId: 'run-empty', title: undefined, execution: undefined }), store.getState().generation);
    expect(selectTaskTitle(store.getState())).toBe('历史任务（目标未记录）');
  });

  it('applies run_title_updated delta in place without resetting messages or re-fetching snapshot', () => {
    const store = createRendererStore();
    store.getState().selectRun('run-1');
    store.getState().applySnapshot(makeSnapshot(), store.getState().generation);

    const delta: RunEvent = {
      version: 1,
      type: 'run_title_updated',
      runId: 'run-1',
      sequence: 3,
      timestamp: later,
      payload: { title: '跑腿试点楼栋方案' },
    };
    expect(store.getState().applyDeltas([delta], store.getState().generation)).toBe(true);
    expect(store.getState().snapshot?.title).toBe('跑腿试点楼栋方案');
    expect(store.getState().snapshot?.sequence).toBe(3);
    expect(store.getState().snapshot?.updatedAt).toBe(later);
    expect(store.getState().snapshot?.messages).toHaveLength(1);
    expect(selectTaskTitle(store.getState())).toBe('跑腿试点楼栋方案');
  });
});

describe('Topbar inline rename', () => {
  it('hides rename entry when onRename is omitted', () => {
    render(<Topbar title="新讨论" />);
    expect(screen.queryByRole('button', { name: '重命名讨论' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('新讨论');
  });

  it('supports entering edit mode via pencil button or double click, IME guard, validation, error preservation, and Escape focus return', async () => {
    const onRename = vi.fn().mockRejectedValueOnce(publicError('invalid_state')).mockResolvedValueOnce(undefined);
    render(<Topbar title="初始标题" onRename={onRename} renameKey="run-1" />);

    const editBtn = screen.getByRole('button', { name: '重命名讨论' });
    fireEvent.click(editBtn);

    const input = screen.getByRole('textbox', { name: '讨论标题' }) as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    // Empty title is rejected on the client without submitting.
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('不能为空');
    expect(onRename).not.toHaveBeenCalled();

    // Over-length title (> 60 chars) is rejected while keeping user input intact.
    const tooLong = '超'.repeat(RUN_TITLE_MAX_CHARS + 1);
    fireEvent.change(input, { target: { value: tooLong } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain(`${RUN_TITLE_MAX_CHARS}`);
    expect(input.value).toBe(tooLong);
    expect(onRename).not.toHaveBeenCalled();

    // Enter during IME composition must not submit.
    fireEvent.change(input, { target: { value: '拼音输入中' } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onRename).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);

    // Blur with modified text keeps the editor open so the user does not lose edits.
    fireEvent.blur(input);
    expect(screen.getByRole('textbox', { name: '讨论标题' })).toBeTruthy();

    // Backend failure shows concise Chinese error and preserves edited draft.
    fireEvent.click(screen.getByRole('button', { name: '保存标题' }));
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('拼音输入中'));
    await screen.findByRole('alert');
    expect((screen.getByRole('textbox', { name: '讨论标题' }) as HTMLInputElement).value).toBe('拼音输入中');

    // Escape cancels and returns focus to the rename trigger.
    fireEvent.keyDown(screen.getByRole('textbox', { name: '讨论标题' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: '讨论标题' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '重命名讨论' })));

    // Double click also opens inline editing, and blur without edits exits silently.
    fireEvent.doubleClick(screen.getByRole('heading', { level: 1 }));
    const reopened = screen.getByRole('textbox', { name: '讨论标题' });
    fireEvent.blur(reopened);
    expect(screen.queryByRole('textbox', { name: '讨论标题' })).toBeNull();

    // Successful submit via Enter calls onRename with trimmed text and closes editor.
    fireEvent.click(screen.getByRole('button', { name: '重命名讨论' }));
    const nextInput = screen.getByRole('textbox', { name: '讨论标题' });
    fireEvent.change(nextInput, { target: { value: '  新精炼标题  ' } });
    fireEvent.keyDown(nextInput, { key: 'Enter' });
    await waitFor(() => expect(onRename).toHaveBeenLastCalledWith('新精炼标题'));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '讨论标题' })).toBeNull());
  });
});

describe('Sidebar & RoomPage title priority', () => {
  it('displays distilled run.title with raw task in tooltip and renders the 搜索或命令 entry', () => {
    const onOpenPalette = vi.fn();
    render(
      <Sidebar
        rooms={[project('p1', '跑腿项目')]}
        runs={[runSummary('r1', 'p1', '帮我分析一下第一阶段试点范围和异常退单规则', { title: '第一阶段试点范围' })]}
        failed={false}
        recent={[standaloneItem('s1', '请问大家怎么设计登录缓存？', ['林舟', '阿哲'], { title: '登录缓存设计' })]}
        roomId="p1"
        runId="r1"
        page="discussion"
        ready
        onOpenRoom={vi.fn()}
        onSelectRun={vi.fn()}
        onNewDiscussion={vi.fn()}
        onNewRoom={vi.fn()}
        onOpenPalette={onOpenPalette}
        onOpenUsage={vi.fn()}
        onOpenSettings={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const projectRunBtn = within(screen.getByRole('list', { name: '跑腿项目 的讨论' })).getByRole('button');
    expect(projectRunBtn.textContent).toContain('第一阶段试点范围');
    expect(projectRunBtn.getAttribute('title')).toContain('第一阶段试点范围');
    expect(projectRunBtn.getAttribute('title')).toContain('帮我分析一下第一阶段试点范围和异常退单规则');

    const recentBtn = within(screen.getByRole('list', { name: '最近讨论' })).getAllByRole('button')[0]!;
    expect(recentBtn.textContent).toContain('登录缓存设计');
    expect(recentBtn.getAttribute('title')).toContain('请问大家怎么设计登录缓存？');

    fireEvent.click(screen.getByRole('button', { name: '搜索或命令' }));
    expect(onOpenPalette).toHaveBeenCalledTimes(1);
  });

  it('prefers run.title on RoomPage discussion cards', () => {
    const api = roomProps().api;
    vi.mocked(api.listAgentConfigurations).mockResolvedValue([]);
    render(
      <RoomPage
        api={api}
        room={project('p1', '跑腿项目')}
        providers={[]}
        readiness={undefined}
        runs={[runSummary('r1', 'p1', '超长原始目标文本', { title: '精炼卡片标题' })]}
        onNewDiscussion={vi.fn()}
        onOpenRun={vi.fn()}
        onOpenSettings={vi.fn()}
        onChanged={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );
    expect(screen.getByText('精炼卡片标题').getAttribute('title')).toContain('超长原始目标文本');
  });
});

describe('CommandPalette fuzzy search, keyboard navigation, IME guard & focus return', () => {
  it('scores Chinese substring, case-insensitive, and multi-token queries accurately', () => {
    expect(matchPaletteScore('', '任何标题', [])).toBe(0);
    expect(matchPaletteScore('试点', '校园跑腿试点', [])).toBeGreaterThan(matchPaletteScore('试点', '另外一场', ['补充试点'])!);
    expect(matchPaletteScore('跑腿 风险', '校园跑腿', ['第一阶段风险评估'])).not.toBeNull();
    expect(matchPaletteScore('DARK', '切换深色主题', ['dark theme'])).not.toBeNull();
    expect(matchPaletteScore('不存在词', '校园跑腿', ['试点'])).toBeNull();
  });

  it('filters discussions/projects/actions, navigates with ↑↓/Enter, ignores IME Enter, and restores focus on Escape', () => {
    const trigger = document.createElement('button');
    trigger.textContent = '触发按钮';
    document.body.appendChild(trigger);
    trigger.focus();

    const onClose = vi.fn();
    const onSelectRun = vi.fn();
    const onOpenRoom = vi.fn();
    const onSetTheme = vi.fn();
    const onNewDiscussion = vi.fn();

    const { rerender } = render(
      <CommandPalette
        open
        onClose={onClose}
        recent={[
          standaloneItem('s-1', '请大家评估校园跑腿冷启动补贴策略', ['林舟'], { title: '冷启动补贴策略' }),
        ]}
        projectRuns={[
          runSummary('p-run-1', 'p1', '排查登录会话过期与刷新竞态问题', { title: '登录会话刷新排查' }),
        ]}
        currentProject={project('p1', '架构专项', { brief: '后端网关与鉴权服务' })}
        rooms={[project('p1', '架构专项', { brief: '后端网关与鉴权服务' }), project('p2', '周报助手')]}
        theme="light"
        sidebarCollapsed={false}
        panelAvailable
        panelOpen
        onSelectRun={onSelectRun}
        onOpenRoom={onOpenRoom}
        onNewDiscussion={onNewDiscussion}
        onNewRoom={vi.fn()}
        onSetTheme={onSetTheme}
        onOpenSettings={vi.fn()}
        onOpenUsage={vi.fn()}
        onToggleSidebar={vi.fn()}
        onTogglePanel={vi.fn()}
      />,
    );

    const searchBox = screen.getByRole('combobox', { name: '搜索讨论、项目或命令' });
    expect(document.activeElement).toBe(searchBox);

    // Search by raw task text (not present in run.title) still matches the discussion and reveals original task.
    fireEvent.change(searchBox, { target: { value: '补贴' } });
    expect(screen.getByRole('option', { name: /冷启动补贴策略/u })).toBeTruthy();
    expect(screen.getByText(/原目标：请大家评估校园跑腿冷启动补贴策略/u)).toBeTruthy();

    // IME composition Enter must not execute the highlighted item.
    fireEvent.compositionStart(searchBox);
    fireEvent.keyDown(searchBox, { key: 'Enter', keyCode: 229 });
    expect(onSelectRun).not.toHaveBeenCalled();
    fireEvent.compositionEnd(searchBox);

    // Arrow navigation wraps around and Enter runs the highlighted item.
    fireEvent.change(searchBox, { target: { value: '主题' } });
    const options = screen.getAllByRole('option');
    expect(options.length).toBeGreaterThanOrEqual(3);
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(searchBox, { key: 'ArrowDown' });
    expect(options[1]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(searchBox, { key: 'ArrowUp' });
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(searchBox, { key: 'ArrowUp' });
    expect(options.at(-1)!.getAttribute('aria-selected')).toBe('true');
    // Reset back to second item (dark theme).
    fireEvent.keyDown(searchBox, { key: 'ArrowDown' });
    fireEvent.keyDown(searchBox, { key: 'ArrowDown' });
    fireEvent.keyDown(searchBox, { key: 'Enter' });
    expect(onSetTheme).toHaveBeenCalledWith('dark');
    expect(onClose).toHaveBeenCalled();

    // Escape closes and returns focus to trigger.
    onClose.mockClear();
    rerender(
      <CommandPalette
        open
        onClose={onClose}
        recent={[]}
        projectRuns={[]}
        rooms={[]}
        theme="light"
        sidebarCollapsed={false}
        panelAvailable={false}
        panelOpen={false}
        onSelectRun={onSelectRun}
        onOpenRoom={onOpenRoom}
        onNewDiscussion={onNewDiscussion}
        onNewRoom={vi.fn()}
        onSetTheme={onSetTheme}
        onOpenSettings={vi.fn()}
        onOpenUsage={vi.fn()}
        onToggleSidebar={vi.fn()}
      />,
    );
    fireEvent.keyDown(screen.getByRole('combobox', { name: '搜索讨论、项目或命令' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    trigger.remove();
  });

  it('clears query before reopen commit so fast re-entry of the same search term is never wiped', () => {
    const baseProps = {
      onClose: vi.fn(),
      recent: [standaloneItem('s-1', '测试热切换灰度开关', ['工程'], { title: '热切换灰度开关' })],
      projectRuns: [],
      rooms: [],
      theme: 'light' as const,
      sidebarCollapsed: false,
      panelAvailable: false,
      panelOpen: false,
      onSelectRun: vi.fn(),
      onOpenRoom: vi.fn(),
      onNewDiscussion: vi.fn(),
      onNewRoom: vi.fn(),
      onSetTheme: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenUsage: vi.fn(),
      onToggleSidebar: vi.fn(),
    };

    const { rerender } = render(<CommandPalette open {...baseProps} />);
    const firstInput = screen.getByRole('combobox', { name: '搜索讨论、项目或命令' }) as HTMLInputElement;
    fireEvent.change(firstInput, { target: { value: '热切换灰度开关' } });
    expect(firstInput.value).toBe('热切换灰度开关');

    // Close and immediately reopen ⌘K, then re-enter the exact same query on focus.
    rerender(<CommandPalette open={false} {...baseProps} />);
    rerender(<CommandPalette open {...baseProps} />);

    const reopenedInput = screen.getByRole('combobox', { name: '搜索讨论、项目或命令' }) as HTMLInputElement;
    expect(reopenedInput.value).toBe('');
    expect(document.activeElement).toBe(reopenedInput);
    fireEvent.change(reopenedInput, { target: { value: '热切换灰度开关' } });
    expect(reopenedInput.value).toBe('热切换灰度开关');
  });
});

describe('App global shortcuts & inline rename synchronization', () => {
  function setupApp(saved?: RunSnapshot) {
    const fake = bridge();
    const rooms = roomProps().api;
    const known = new Map<string, RoomConfiguration>([
      ['p1', { ...room('p1', '跑腿项目'), defaultMode: 'group-chat' }],
      ['s1', { ...room('s1', '独立讨论'), kind: 'standalone', defaultMode: 'group-chat' }],
    ]);
    let standaloneSeq = 1;
    let currentTitle = saved?.title;
    vi.mocked(rooms.listRooms).mockImplementation(async () => [...known.values()].filter(r => r.kind === 'project'));
    vi.mocked(rooms.getRoomConfiguration).mockImplementation(async ({ id }) => known.get(id)!);
    vi.mocked(rooms.createStandalone).mockImplementation(async () => {
      const id = `s-new-${++standaloneSeq}`;
      const next: RoomConfiguration = { ...room(id, '独立讨论'), kind: 'standalone', defaultMode: 'group-chat' };
      known.set(id, next);
      return next;
    });
    vi.mocked(rooms.listStandalone).mockImplementation(async () => []);
    vi.mocked(rooms.listAgentConfigurations).mockImplementation(async ({ roomId }) => [
      { ...agent(`${roomId}-a1`, '林舟'), roomId, providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 },
    ]);
    const rename = vi.fn(async ({ runId, title }: { runId: string; title: string }) => {
      currentTitle = title;
      return { runId, title };
    });
    if (saved) {
      localStorage.setItem('roundtable.runId', saved.runId);
      vi.mocked(fake.api.run.subscribe).mockImplementation(async () => ({
        snapshot: { ...saved, ...(currentTitle ? { title: currentTitle } : {}) },
        events: [],
        nextCursor: saved.sequence,
        resyncRequired: false,
      }));
    }
    const service = { id: 'ds', name: 'DeepSeek', kind: 'compatible' as const, enabled: true, isDefault: true, defaultModelId: 'deepseek-flash', customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }], configurationValid: true, hasStoredKey: true };
    const readiness = [{ providerId: 'ds', keyState: 'configured' as const, supported: true, baseUrl: 'https://api.deepseek.com', models: [{ modelId: 'deepseek-flash', contextWindowTokens: 128000, maxOutputTokens: 8192, usable: true, blockedBy: null }] }];

    window.roundtable = {
      ...fake.api,
      run: { ...fake.api.run, rename },
      rooms,
      host: { command: vi.fn() },
      summary: { preview: vi.fn(), generate: vi.fn(), confirm: vi.fn(), revoke: vi.fn() },
      usage: { getReport: vi.fn().mockResolvedValue({ byDate: [] }), exportCsv: vi.fn() },
      settings: {
        listProviderSummaries: vi.fn().mockResolvedValue([service]),
        listModelReadiness: vi.fn().mockResolvedValue(readiness),
        getKeyStorageStatus: vi.fn(),
        refreshModels: vi.fn().mockResolvedValue({ providerId: 'ds', outcome: 'skipped' }),
      },
    } as unknown as typeof window.roundtable;
    return { fake, rooms, rename };
  }

  it('handles ⌘K/Ctrl+K palette, ⌘\\ sidebar collapse, ⌘. panel toggle, ⌘N new discussion, and blocks shortcuts behind open modal', async () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    try {
      const saved = makeSnapshot({ title: '自动提炼标题' });
      const { rooms, rename } = setupApp(saved);
      render(<App />);

      await screen.findByRole('heading', { level: 1, name: '自动提炼标题' });

      // Inline rename updates snapshot title via run.rename + synchronize.
      fireEvent.click(screen.getByRole('button', { name: '重命名讨论' }));
      const renameInput = screen.getByRole('textbox', { name: '讨论标题' });
      fireEvent.change(renameInput, { target: { value: '人工重命名标题' } });
      fireEvent.keyDown(renameInput, { key: 'Enter' });
      await waitFor(() => expect(rename).toHaveBeenCalledWith({ runId: 'run-1', title: '人工重命名标题' }));
      await screen.findByRole('heading', { level: 1, name: '人工重命名标题' });

      // ⌘\ toggles sidebar collapse.
      expect(document.querySelector('.app-side')).not.toBeNull();
      fireEvent.keyDown(window, { key: '\\', code: 'Backslash', metaKey: true });
      await waitFor(() => expect(document.querySelector('.app-side')).toBeNull());
      fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true });
      await waitFor(() => expect(document.querySelector('.app-side')).not.toBeNull());

      // ⌘. toggles right-hand 本场信息 panel (defaults to collapsed under D187).
      expect(document.querySelector('.app-context')).toBeNull();
      fireEvent.keyDown(window, { key: '.', code: 'Period', metaKey: true });
      await waitFor(() => expect(document.querySelector('.app-context')).not.toBeNull());
      fireEvent.keyDown(window, { key: '.', code: 'Period', metaKey: true });
      await waitFor(() => expect(document.querySelector('.app-context')).toBeNull());

      // ⌘K toggles command palette; opening New Room dialog blocks ⌘K and ⌘N.
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      await screen.findByRole('dialog', { name: '搜索或命令' });
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '搜索或命令' })).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: '新建项目' }));
      await screen.findByRole('dialog', { name: '新建项目' });
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      expect(screen.queryByRole('dialog', { name: '搜索或命令' })).toBeNull();
      fireEvent.keyDown(window, { key: 'n', metaKey: true });
      expect(rooms.createStandalone).not.toHaveBeenCalled();

      // Closing the modal restores ⌘N to start a new standalone discussion.
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建项目' })).toBeNull());
      await act(async () => {
        fireEvent.keyDown(window, { key: 'n', metaKey: true });
      });
      await waitFor(() => expect(rooms.createStandalone).toHaveBeenCalledTimes(1));
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: prevWidth, configurable: true });
    }
  });
});
