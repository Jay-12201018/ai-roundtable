import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/renderer/App';
import { TaskComposer } from '../../../src/renderer/features/composer/Composer';
import { NewDiscussionSetup, type NewDiscussionSetupProps } from '../../../src/renderer/features/rooms';
import type { AgentConfiguration, ProviderReadiness, ProviderSummary, RoomConfiguration } from '../../../src/shared/contracts/configuration';
import { publicError } from '../../../src/shared/schemas/error';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { agent, props as roomProps, room, timestamp } from '../rendererRooms/fixtures';
import { bridge, snapshot as runFixtureSnapshot } from '../rendererSubscriptions/fixtures';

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

const standaloneRoom = (id: string, defaultMode: RoomConfiguration['defaultMode'] = 'group-chat'): RoomConfiguration => ({
  ...room(id, '独立讨论'),
  objective: '',
  kind: 'standalone',
  defaultMode,
});

const memberList = (roomId = 'r1'): AgentConfiguration[] => [
  { ...agent('a1', '林舟'), roomId, roleTemplateId: '产品', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 },
  { ...agent('a2', '阿哲'), roomId, roleTemplateId: '工程', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 1 },
  { ...agent('a3', '小雨'), roomId, roleTemplateId: '总结', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 2 },
];

function setupAppApis(options: {
  members?: (roomId: string) => AgentConfiguration[];
  providerList?: ProviderSummary[];
  readinessRows?: ProviderReadiness[];
  runSnapshot?: RunSnapshot;
} = {}) {
  const fake = bridge();
  const rooms = roomProps().api;
  const known = new Map<string, RoomConfiguration>([['p1', room('p1', '跑腿项目')]]);
  vi.mocked(rooms.listRooms).mockImplementation(async () => [...known.values()].filter(item => item.kind === 'project'));
  vi.mocked(rooms.getRoomConfiguration).mockImplementation(async ({ id }) => known.get(id)!);
  vi.mocked(rooms.createStandalone).mockImplementation(async () => {
    const next = standaloneRoom('s1');
    known.set(next.id, next);
    return next;
  });
  vi.mocked(rooms.listStandalone).mockResolvedValue([]);
  vi.mocked(rooms.listAgentConfigurations).mockImplementation(async ({ roomId }) => (options.members ? options.members(roomId) : memberList(roomId)));
  if (options.runSnapshot) {
    vi.mocked(fake.api.run.subscribe).mockResolvedValue({
      snapshot: options.runSnapshot,
      events: [],
      nextCursor: options.runSnapshot.sequence,
      resyncRequired: false,
    });
  }
  window.roundtable = {
    ...fake.api,
    rooms,
    host: { command: vi.fn() },
    summary: { preview: vi.fn(), generate: vi.fn(), confirm: vi.fn(), revoke: vi.fn() },
    usage: { getReport: vi.fn(async () => { throw new Error('no usage'); }), exportCsv: vi.fn() },
    settings: {
      listProviderSummaries: vi.fn(async () => options.providerList ?? [service]),
      listModelReadiness: vi.fn(async () => options.readinessRows ?? readiness),
      getKeyStorageStatus: vi.fn(),
      refreshModels: vi.fn(async () => ({ providerId: 'ds', outcome: 'skipped' })),
    },
  } as unknown as typeof window.roundtable;
  return { ...fake, rooms };
}

describe('任务 6A：新讨论页输入框中心化与紧凑可折叠配置卡', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('hides the empty right-hand 本场信息 panel and centers TaskComposer above setup on the new-discussion page', async () => {
    setupAppApis();
    render(<App />);

    const heading = await screen.findByRole('heading', { name: '想和大家聊点什么？' });
    await screen.findByRole('button', { name: '调整' });

    // 1. Empty right-hand panel and toggle are hidden before any Run snapshot exists.
    expect(screen.queryByRole('button', { name: '本场信息' })).toBeNull();
    expect(document.querySelector('.run-panel')).toBeNull();
    expect(document.querySelector('.app-context')).toBeNull();

    // 2. Only one centered TaskComposer is rendered inside .empty-room, above collapsed .setup.
    const docks = document.querySelectorAll('.dock');
    expect(docks).toHaveLength(1);
    const dock = docks[0]!;
    expect(dock.classList.contains('is-centered')).toBe(true);
    expect(dock.closest('.discussion-empty.is-new .empty-room')).not.toBeNull();

    const setup = document.querySelector('.setup')!;
    expect(setup.classList.contains('is-collapsed')).toBe(true);
    expect(heading.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dock.compareDocumentPosition(setup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('restores the 本场信息 panel toggle once a Run snapshot exists, and keeps completed strict-workflow TaskComposer docked at bottom', async () => {
    localStorage.setItem('roundtable.runId', 'run-done');
    const base = runFixtureSnapshot('run-done', 5, '已完成方案。');
    const completedSnapshot: RunSnapshot = {
      ...base,
      roomId: 'p1',
      status: 'completed',
      currentTurnId: undefined,
      activeAgentId: undefined,
      turns: base.turns.map(turn => ({ ...turn, status: 'completed' })),
      messages: base.messages.map(message => ({ ...message, status: 'completed' })),
      execution: {
        ...base.execution!,
        task: '已完成讨论',
        membersSnapshot: [{ agentId: 'a1', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 }],
        nextTurnIndex: 1,
        elapsedExecutionMs: 100,
        finishedAt: timestamp,
      },
    };
    setupAppApis({ runSnapshot: completedSnapshot });
    render(<App />);

    await screen.findByText('已完成方案。');
    expect(screen.getByRole('button', { name: '本场信息' })).toBeTruthy();
    const dock = document.querySelector('.dock')!;
    expect(dock.classList.contains('is-centered')).toBe(false);
  });

  it('supports centered prop on TaskComposer directly', () => {
    const baseProps = {
      draft: '',
      setDraft: vi.fn(),
      canStart: false,
      starting: false,
      onStart: vi.fn(),
      settings: {
        outputLimitText: '8192',
        setOutputLimitText: vi.fn(),
        outputLimitValid: true,
        stepMode: false,
        setStepMode: vi.fn(),
        workflowLabel: '群聊',
      },
    };
    const { rerender } = render(<TaskComposer {...baseProps} />);
    expect(document.querySelector('.dock')!.classList.contains('is-centered')).toBe(false);

    rerender(<TaskComposer {...baseProps} centered />);
    expect(document.querySelector('.dock')!.classList.contains('is-centered')).toBe(true);
  });

  it('toggles NewDiscussionSetup collapse state, persists roundtable.setupCollapsed, and keeps summary accurate', () => {
    const setupProps: NewDiscussionSetupProps = {
      api: { updateAgent: vi.fn(), createAgent: vi.fn() },
      roomId: 'p1',
      members: memberList('p1'),
      draft: undefined,
      mode: 'group-chat',
      providers: [service],
      readiness,
      reload: async () => memberList('p1'),
      onDraft: () => true,
      onOpenSettings: vi.fn(),
      onConnectMore: vi.fn(),
      onCustomFlow: vi.fn(),
      selectedArtifactVersionIds: ['v1', 'v2'],
    };

    const { unmount } = render(<NewDiscussionSetup {...setupProps} />);
    // D187: defaults to collapsed single-line summary until expanded.
    const expand = screen.getByRole('button', { name: '调整' });
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.setup')!.classList.contains('is-collapsed')).toBe(true);
    expect(screen.queryByRole('list', { name: '成员和模型' })).toBeNull();
    const summary = document.querySelector('.setup-summary')!;
    expect(summary.textContent).toContain('群聊');
    expect(summary.textContent).toContain('3 位成员');
    expect(summary.textContent).toContain('已带入 2 项成果');

    fireEvent.click(expand);
    expect(localStorage.getItem('roundtable.setupCollapsed')).toBe('false');
    expect(document.querySelector('.setup')!.classList.contains('is-collapsed')).toBe(false);
    expect(screen.getByRole('button', { name: '收起' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list', { name: '成员和模型' })).toBeTruthy();

    unmount();
    render(<NewDiscussionSetup {...setupProps} />);
    const collapse = screen.getByRole('button', { name: '收起' });
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('.setup')!.classList.contains('is-collapsed')).toBe(false);

    fireEvent.click(collapse);
    expect(localStorage.getItem('roundtable.setupCollapsed')).toBe('true');
    expect(screen.getByRole('button', { name: '调整' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: '成员和模型' })).toBeNull();
  });

  it('auto-expands NewDiscussionSetup when any member has a model warning or inline save error even if setupCollapsed is true', async () => {
    localStorage.setItem('roundtable.setupCollapsed', 'true');
    const warnMembers = [
      { ...agent('a1', '林舟'), roomId: 'r1', roleTemplateId: '产品', providerId: null, modelId: null, displayOrder: 0 },
      { ...agent('a2', '阿哲'), roomId: 'r1', roleTemplateId: '工程', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 1 },
    ];
    const { rerender, unmount } = render(
      <NewDiscussionSetup
        api={{ updateAgent: vi.fn(), createAgent: vi.fn() }}
        roomId="r1"
        members={warnMembers}
        draft={undefined}
        mode="group-chat"
        providers={[service]}
        readiness={readiness}
        reload={async () => warnMembers}
        onDraft={() => true}
        onOpenSettings={vi.fn()}
        onConnectMore={vi.fn()}
        onCustomFlow={vi.fn()}
      />,
    );

    const toggle = screen.getByRole('button', { name: '收起' }) as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.disabled).toBe(true);
    expect(document.querySelector('.setup')!.classList.contains('is-collapsed')).toBe(false);
    expect(document.body.textContent).toContain('还没选模型');

    // Once the warning is fixed, user's collapsed preference resumes; if an inline error happens while expanded, it also blocks collapsing.
    rerender(
      <NewDiscussionSetup
        api={{ updateAgent: vi.fn(async () => { throw publicError('invalid_state'); }), createAgent: vi.fn() }}
        roomId="r1"
        members={memberList('r1')}
        draft={undefined}
        mode="group-chat"
        providers={[service]}
        readiness={readiness}
        reload={async () => memberList('r1')}
        onDraft={() => true}
        onOpenSettings={vi.fn()}
        onConnectMore={vi.fn()}
        onCustomFlow={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: '调整' }).getAttribute('aria-expanded')).toBe('false');
    // Expanding manually and triggering a save failure sets inline error, which also blocks collapsing.
    fireEvent.click(screen.getByRole('button', { name: '调整' }));
    const select = screen.getByLabelText('林舟 的模型') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '' } });
    await screen.findByRole('alert');
    expect((screen.getByRole('button', { name: '收起' }) as HTMLButtonElement).disabled).toBe(true);
    unmount();

    // When App renders with a blocked member and setupCollapsed=true, the setup card stays forced open and notice points below.
    setupAppApis({
      members: roomId => [
        { ...agent('a1', '林舟'), roomId, roleTemplateId: '产品', providerId: null, modelId: null, displayOrder: 0 },
        { ...agent('a2', '阿哲'), roomId, roleTemplateId: '工程', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 1 },
      ],
    });
    render(<App />);
    await screen.findByText(/还不能开始：林舟的模型要先处理/u);
    expect(document.body.textContent).toContain('原因写在下方成员那一行');
    expect(screen.getByRole('list', { name: '成员和模型' })).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('button', { name: '收起' }) as HTMLButtonElement).disabled).toBe(true));
  });

  it('places recentTasks pills between centered TaskComposer and NewDiscussionSetup and shows project subtitle', async () => {
    const fake = setupAppApis();
    vi.mocked(fake.rooms.listRoomRuns).mockResolvedValue({
      items: [{ id: 'run-prev', roomId: 'p1', status: 'completed', task: '上场调研结论', createdAt: timestamp, updatedAt: timestamp }],
      nextCursor: null,
      hasMore: false,
    });
    render(<App />);

    await screen.findByRole('heading', { name: '想和大家聊点什么？' });
    fireEvent.click(screen.getByRole('button', { name: '跑腿项目' }));
    fireEvent.click(await screen.findByRole('button', { name: '在「跑腿项目」里开新讨论' }));

    const suggest = await screen.findByLabelText('最近的讨论目标');
    const sub = document.querySelector('.empty-sub')!;
    expect(sub.textContent).toContain('跑腿项目 · 群聊 · 林舟、阿哲、小雨');

    const dock = document.querySelector('.dock.is-centered')!;
    const setup = document.querySelector('.setup')!;
    expect(dock.compareDocumentPosition(suggest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(suggest.compareDocumentPosition(setup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(suggest.querySelector('button')!);
    expect((screen.getByRole('textbox', { name: '第一条消息' }) as HTMLTextAreaElement).value).toBe('上场调研结论');
  });
});
