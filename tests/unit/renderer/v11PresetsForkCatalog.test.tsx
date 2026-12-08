import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/renderer/App';
import { MemberDialog, ModelOptions, modelOptions } from '../../../src/renderer/features/rooms/MemberDialog';
import { RoomPage } from '../../../src/renderer/features/rooms/RoomPage';
import { Sidebar } from '../../../src/renderer/features/shell/Sidebar';
import { ServicesPanel } from '../../../src/renderer/features/settings/ServicesPanel';
import { discoveryText } from '../../../src/renderer/features/settings/model';
import { SCENARIO_PRESETS } from '../../../src/shared/scenarios';
import type { AgentConfiguration, ProviderReadiness, ProviderSettingsApiContract, ProviderSummary, RoomConfiguration, RunSummary } from '../../../src/shared/contracts/configuration';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { agent, props as roomProps, room, timestamp } from '../rendererRooms/fixtures';
import { bridge, deferred } from '../rendererSubscriptions/fixtures';

const time = '2026-12-07T14:20:00.000Z';

const deepseek: ProviderSummary = {
  id: 'ds',
  name: 'DeepSeek',
  kind: 'compatible',
  enabled: true,
  isDefault: true,
  defaultModelId: 'deepseek-flash',
  customModels: [
    { id: 'deepseek-flash', name: 'DeepSeek Flash' },
    { id: 'deepseek-v9', name: 'deepseek-v9' },
  ],
  configurationValid: true,
  hasStoredKey: true,
};

const kimi: ProviderSummary = {
  id: 'km',
  name: 'Kimi',
  kind: 'compatible',
  enabled: true,
  isDefault: false,
  defaultModelId: 'kimi-k3.1-pro',
  customModels: [
    { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro' },
    { id: 'moonshot-v2-preview', name: 'moonshot-v2-preview' },
  ],
  configurationValid: true,
  hasStoredKey: true,
};

const dsReadiness: ProviderReadiness = {
  providerId: 'ds',
  keyState: 'configured',
  supported: true,
  baseUrl: 'https://api.deepseek.com',
  discovery: { outcome: 'listed', checkedAt: time, discoveredCount: 1 },
  models: [
    { modelId: 'deepseek-flash', contextWindowTokens: 128_000, maxOutputTokens: 8192, usable: true, blockedBy: null, source: 'catalog' },
    { modelId: 'deepseek-v9', contextWindowTokens: 128_000, maxOutputTokens: 8192, usable: true, blockedBy: null, source: 'discovered' },
  ],
};

const kmReadiness: ProviderReadiness = {
  providerId: 'km',
  keyState: 'configured',
  supported: true,
  baseUrl: 'https://api.moonshot.cn/v1',
  discovery: { outcome: 'listed', checkedAt: time, discoveredCount: 2 },
  models: [
    { modelId: 'kimi-k3.1-pro', contextWindowTokens: 128_000, maxOutputTokens: 8192, usable: true, blockedBy: null, source: 'catalog' },
    { modelId: 'moonshot-v2-preview', contextWindowTokens: 128_000, maxOutputTokens: 8192, usable: true, blockedBy: null, source: 'discovered' },
  ],
};

const standaloneRoom = (id: string, defaultMode: RoomConfiguration['defaultMode'] = 'group-chat'): RoomConfiguration => ({
  ...room(id, '独立讨论'),
  objective: '',
  kind: 'standalone',
  defaultMode,
});

const defaultMembers = (roomId: string): AgentConfiguration[] => [
  { ...agent('a1', '林舟'), roomId, roleTemplateId: '产品', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 },
  { ...agent('a2', '阿哲'), roomId, roleTemplateId: '工程', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 1 },
  { ...agent('a3', '小雨'), roomId, roleTemplateId: '总结', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 2 },
];

function makeSnapshot(runId: string, roomId: string, messages: RunSnapshot['messages'], extra: Partial<RunSnapshot> = {}): RunSnapshot {
  const turns: RunSnapshot['turns'] = [];
  const versions: NonNullable<RunSnapshot['versions']> = [];
  for (const [index, message] of messages.entries()) {
    const isHost = message.senderName === '主持人';
    const turnId = isHost ? undefined : `${runId}-turn-${turns.length + 1}`;
    if (turnId) {
      turns.push({
        turnId,
        runId,
        agentId: 'a1',
        turnIndex: turns.length,
        status: message.status === 'streaming' ? 'running' : message.status === 'failed' ? 'failed' : message.status === 'aborted' ? 'aborted' : 'completed',
        requestId: `${runId}-req-${turns.length + 1}`,
        messageId: message.id,
        outputText: message.content,
      });
    }
    versions.push({
      messageId: message.id,
      slotId: turnId ?? `${runId}-slot-${index + 1}`,
      ...(turnId ? { turnId } : {}),
      author: isHost ? 'host' : 'agent',
      versionNumber: 1,
      origin: 'original',
      active: true,
      affectedBy: [],
    });
  }
  return {
    runId,
    roomId,
    sequence: 4,
    status: 'completed',
    title: `讨论 ${runId}`,
    workflowSnapshot: { templateId: 'group-chat', version: 1 },
    groupChat: { scheduleRequestIds: [] },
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
      maxTurns: 24,
      maxDurationMs: 600_000,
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

function setupApp(options: {
  snapshots?: Record<string, RunSnapshot>;
  forkImpl?: ReturnType<typeof vi.fn>;
  initialProject?: boolean;
} = {}) {
  const fake = bridge();
  const rooms = roomProps().api;
  const projectRoom: RoomConfiguration = { ...room('p1', '风控项目'), defaultMode: 'group-chat' };
  const known = new Map<string, RoomConfiguration>([['p1', projectRoom]]);
  const membersMap = new Map<string, AgentConfiguration[]>([['p1', defaultMembers('p1')]]);
  let standaloneSeq = 0;

  vi.mocked(rooms.listRooms).mockImplementation(async () => [...known.values()].filter(item => item.kind === 'project'));
  vi.mocked(rooms.getRoomConfiguration).mockImplementation(async ({ id }) => known.get(id)!);
  vi.mocked(rooms.updateRoom).mockImplementation(async input => {
    const prev = known.get(input.id)!;
    const next: RoomConfiguration = {
      ...prev,
      name: input.name,
      objective: input.objective ?? prev.objective,
      brief: input.brief ?? prev.brief,
      defaultMode: input.defaultMode ?? prev.defaultMode,
    };
    known.set(input.id, next);
    return next;
  });
  vi.mocked(rooms.createStandalone).mockImplementation(async input => {
    const id = `s-${++standaloneSeq}`;
    const created = standaloneRoom(id, input?.defaultMode ?? 'group-chat');
    known.set(id, created);
    const createdMembers: AgentConfiguration[] = input?.members
      ? input.members.map((member, index) => ({
        ...agent(`${id}-m-${index}`, member.displayName),
        roomId: id,
        roleTemplateId: member.roleTemplateId,
        systemPrompt: member.systemPrompt ?? '',
        providerId: input.fallbackModel?.providerId ?? null,
        modelId: input.fallbackModel?.modelId ?? null,
        displayOrder: index,
      }))
      : defaultMembers(id);
    membersMap.set(id, createdMembers);
    return created;
  });
  vi.mocked(rooms.listStandalone).mockResolvedValue([]);
  vi.mocked(rooms.listAgentConfigurations).mockImplementation(async ({ roomId }) => membersMap.get(roomId) ?? defaultMembers(roomId));

  const snaps = new Map(Object.entries(options.snapshots ?? {}));
  vi.mocked(fake.api.run.subscribe).mockImplementation(async (runId: string) => {
    const snap = snaps.get(runId);
    if (!snap) throw new Error(`Missing snapshot ${runId}`);
    return { snapshot: snap, events: [], nextCursor: snap.sequence, resyncRequired: false };
  });

  const fork = options.forkImpl ?? vi.fn();
  window.roundtable = {
    ...fake.api,
    run: {
      ...fake.api.run,
      fork,
    },
    rooms,
    host: { command: vi.fn() },
    summary: { preview: vi.fn(), generate: vi.fn(), confirm: vi.fn(), revoke: vi.fn() },
    usage: { getReport: vi.fn(async () => ({ byDate: [], totals: { inputTokens: 0, outputTokens: 0, requestCount: 0 } })), exportCsv: vi.fn() },
    settings: {
      listProviderSummaries: vi.fn(async () => [deepseek]),
      listModelReadiness: vi.fn(async () => [dsReadiness]),
      getKeyStorageStatus: vi.fn(),
      refreshModels: vi.fn(async () => ({ providerId: 'ds', outcome: 'skipped' })),
    },
  } as unknown as typeof window.roundtable;

  return { fake, rooms, fork, snaps, known };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('任务 7D：一键场景预设、消息分叉与目录保鲜', () => {
  it('renders 4 scenario presets on standalone new discussion, switches roster atomically, preserves typed draft, and restores usual lineup', async () => {
    const { rooms } = setupApp();
    render(<App />);

    await screen.findByRole('heading', { name: '想和大家聊点什么？' });
    fireEvent.click(await screen.findByRole('button', { name: '调整' }));
    await screen.findByRole('list', { name: '成员和模型' });

    const presetsGroup = screen.getByRole('group', { name: '一键选择讨论场景' });
    for (const preset of SCENARIO_PRESETS) {
      expect(within(presetsGroup).getByRole('button', { name: new RegExp(preset.title) })).toBeTruthy();
    }

    // Host types draft text BEFORE clicking a scenario preset.
    const box = screen.getByRole('textbox', { name: '第一条消息' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '已有草稿内容，绝对不能覆盖' } });

    // Click 技术方案评审 -> atomic createStandalone with preset members & mode.
    fireEvent.click(within(presetsGroup).getByRole('button', { name: /技术方案评审/ }));

    await waitFor(() => expect(rooms.createStandalone).toHaveBeenCalledWith(expect.objectContaining({
      defaultMode: 'group-chat',
      members: expect.arrayContaining([
        expect.objectContaining({ displayName: '顾言', roleTemplateId: '架构师' }),
        expect.objectContaining({ displayName: '阿哲', roleTemplateId: '安全与性能审计' }),
        expect.objectContaining({ displayName: '林舟', roleTemplateId: '研发负责人' }),
      ]),
    })));

    await waitFor(() => {
      const btn = within(presetsGroup).getByRole('button', { name: /技术方案评审/ });
      expect(btn.getAttribute('aria-pressed')).toBe('true');
    });

    // Draft is preserved and placeholder updated.
    const updatedBox = screen.getByRole('textbox', { name: '第一条消息' }) as HTMLTextAreaElement;
    expect(updatedBox.value).toBe('已有草稿内容，绝对不能覆盖');
    expect(updatedBox.placeholder).toBe(SCENARIO_PRESETS[0]!.promptPlaceholder);
    await waitFor(() => expect(screen.getByRole('list', { name: '成员和模型' }).textContent).toContain('顾言'));

    // Click 恢复常用阵容 -> restores global lineup without overwriting draft.
    const restoreBtn = screen.getByRole('button', { name: '恢复常用阵容' });
    fireEvent.click(restoreBtn);

    await waitFor(() => expect(screen.queryByRole('button', { name: '恢复常用阵容' })).toBeNull());
    expect((screen.getByRole('textbox', { name: '第一条消息' }) as HTMLTextAreaElement).value).toBe('已有草稿内容，绝对不能覆盖');
    await waitFor(() => expect(screen.getByRole('list', { name: '成员和模型' }).textContent).toContain('小雨'));
  });

  it('applies only mode & placeholder on a project room without mutating project members, and shows switch-to-standalone link', async () => {
    const { rooms } = setupApp();
    render(<App />);

    const projectBtn = await screen.findByRole('button', { name: '风控项目' });
    fireEvent.click(projectBtn);
    await waitFor(() => expect(document.querySelector('.room-page')).not.toBeNull());
    fireEvent.click(within(document.querySelector('.room-page') as HTMLElement).getByRole('button', { name: '新讨论' }));

    await screen.findByRole('group', { name: '一键选择讨论场景' });
    const createStandaloneBefore = vi.mocked(rooms.createStandalone).mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: /文章 \/ PRD 精修/ }));

    await waitFor(() => {
      expect(rooms.updateRoom).toHaveBeenCalledWith(expect.objectContaining({
        id: 'p1',
        defaultMode: 'review-revision',
      }));
    });
    expect(vi.mocked(rooms.createStandalone).mock.calls.length).toBe(createStandaloneBefore);
    expect(screen.getByText(/已套用「文章 \/ PRD 精修」讨论方式与提示，项目原有成员保持不变/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '改用独立讨论套用全套角色' })).toBeTruthy();
  });

  it('forks from a completed message, guards against duplicate clicks, shows branch provenance banner & jumps back to origin highlight', async () => {
    const origRun = makeSnapshot('run-orig', 'p1', [
      { id: 'm1', senderName: '林舟', content: '建议方案 A：数据库唯一键。', status: 'completed' },
      { id: 'm2', senderName: '主持人', content: '如果改用队列去重呢？', status: 'completed' },
      { id: 'm3', senderName: '林舟', content: '队列仍需落库幂等。', status: 'completed' },
      { id: 'm4', senderName: '林舟', content: '失败片段', status: 'failed' },
    ], { title: '支付回调幂等评审' });

    const forkedRun = makeSnapshot('run-fork', 'p1', [
      { id: 'fm1', senderName: '林舟', content: '建议方案 A：数据库唯一键。', status: 'completed' },
      { id: 'fm2', senderName: '主持人', content: '如果改用队列去重呢？', status: 'completed' },
    ], {
      title: '支付回调幂等评审（分支）',
      forkedFrom: {
        runId: 'run-orig',
        roomId: 'p1',
        title: '支付回调幂等评审',
        messageId: 'm2',
        messageNumber: 2,
      },
    });

    const gate = deferred<{ runId: string; roomId: string; roomKind: 'project'; title: string; snapshot: RunSnapshot }>();
    const forkMock = vi.fn().mockImplementationOnce(() => gate.promise);
    const { snaps } = setupApp({
      snapshots: { 'run-orig': origRun, 'run-fork': forkedRun },
      forkImpl: forkMock,
    });
    snaps.set('run-fork', forkedRun);
    localStorage.setItem('roundtable.runId', 'run-orig');

    render(<App />);
    await screen.findByText('队列仍需落库幂等。');

    // Completed messages #1, #2, #3 have 从此处分叉; failed message #4 does not (3 fork buttons total).
    const forkButtons = screen.getAllByRole('button', { name: '从此处分叉' });
    expect(forkButtons).toHaveLength(3);

    // Click fork on #2 host message; second rapid click is blocked while in flight.
    fireEvent.click(forkButtons[1]!);
    expect(forkMock).toHaveBeenCalledTimes(1);
    expect(forkMock).toHaveBeenCalledWith({ runId: 'run-orig', messageId: 'm2' });
    fireEvent.click(forkButtons[0]!);
    expect(forkMock).toHaveBeenCalledTimes(1);

    gate.resolve({
      runId: 'run-fork',
      roomId: 'p1',
      roomKind: 'project',
      title: '支付回调幂等评审（分支）',
      snapshot: forkedRun,
    });

    const banner = await screen.findByRole('region', { name: '分支来源' });
    expect(banner.textContent).toContain('支付回调幂等评审');
    expect(banner.textContent).toContain('第 #2 条');
    expect(screen.getByText('已从第 #2 条消息分叉出新讨论，可沿新方向继续，原讨论保持不变')).toBeTruthy();
    expect(screen.queryByText('队列仍需落库幂等。')).toBeNull();

    // Clicking 回到原讨论 switches back and highlights slot #2.
    fireEvent.click(within(banner).getByRole('button', { name: '回到原讨论' }));
    await screen.findByText('队列仍需落库幂等。');
    await waitFor(() => expect(document.querySelector('.thread-item.is-revealed')?.textContent).toContain('如果改用队列去重呢？'));
  });

  it('shows lightweight branch indicators in Sidebar and RoomPage run list', async () => {
    const branchRun: RunSummary = {
      id: 'r-branch',
      roomId: 'p1',
      status: 'completed',
      task: '分支任务',
      title: '分支讨论',
      createdAt: time,
      updatedAt: time,
      forkedFromRunId: 'r-orig',
      forkedAtMessageNumber: 2,
    };
    const p1 = room('p1', '风控项目');
    render(
      <>
        <Sidebar
          rooms={[p1]}
          runs={[branchRun]}
          failed={false}
          recent={[{ room: standaloneRoom('s1'), run: { ...branchRun, id: 's-branch', roomId: 's1' }, members: ['顾言'] }]}
          roomId="p1"
          runId="r-branch"
          page="discussion"
          ready
          onOpenRoom={vi.fn()}
          onSelectRun={vi.fn()}
          onNewDiscussion={vi.fn()}
          onNewRoom={vi.fn()}
          onRetry={vi.fn()}
          onOpenUsage={vi.fn()}
          onOpenSettings={vi.fn()}
        />
        <RoomPage
          api={roomProps().api}
          room={p1}
          providers={[deepseek]}
          readiness={[dsReadiness]}
          runs={[branchRun]}
          onNewDiscussion={vi.fn()}
          onOpenRun={vi.fn()}
          onOpenSettings={vi.fn()}
          onChanged={vi.fn()}
          onDeleted={vi.fn()}
        />
      </>,
    );

    await screen.findByText('构思员');
    expect(document.querySelectorAll('.sb-fork-badge').length).toBe(2);
    expect(document.querySelectorAll('.run-fork-badge').length).toBe(1);
    expect(screen.getByText(/分叉自第 #2 条/)).toBeTruthy();
  });

  it('renders catalog freshness grouping, discoveryText counts, sync-all button, ModelOptions optgroups, and MemberDialog refresh', async () => {
    // 1. discoveryText formatting
    expect(discoveryText({ outcome: 'listed', checkedAt: time, discoveredCount: 2 })).toContain('已同步账号列表');
    expect(discoveryText({ outcome: 'listed', checkedAt: time, discoveredCount: 2 })).toContain('新发现 2 个模型');
    expect(discoveryText({ outcome: 'listed', checkedAt: time, discoveredCount: 0 })).toContain('与内置目录一致');

    // 2. ServicesPanel grouping & sync-all button
    const refreshModels = vi.fn(async ({ providerId }: { providerId: string; force?: boolean }) => ({ providerId, outcome: 'listed' as const }));
    const settingsApi: ProviderSettingsApiContract = {
      createProvider: vi.fn(),
      updateProvider: vi.fn(),
      deleteProvider: vi.fn(),
      getProviderConfiguration: vi.fn(async ({ id }) => ({
        ...(id === 'ds' ? deepseek : kimi),
        keyReference: { id: `k-${id}` },
        baseUrl: id === 'ds' ? 'https://api.deepseek.com' : 'https://api.moonshot.cn/v1',
        createdAt: time,
        updatedAt: time,
      })) as any,
      listProviderSummaries: vi.fn(async () => [deepseek, kimi]),
      setKey: vi.fn(),
      deleteKey: vi.fn(),
      getProviderKeyState: vi.fn(async ({ providerId }) => ({
        providerId,
        keyReference: { id: `k-${providerId}` },
        state: 'configured' as const,
        storage: {
          mode: 'secure' as const,
          backend: 'keychain',
          persistent: true as const,
          message: '密钥将使用系统安全存储持久化。' as const,
        },
      })),
      getKeyStorageStatus: vi.fn(),
      testConnection: vi.fn(),
      listModelReadiness: vi.fn(async () => [dsReadiness, kmReadiness]),
      refreshModels,
    };

    const onChanged = vi.fn();
    render(
      <ServicesPanel
        api={settingsApi}
        providers={[deepseek, kimi]}
        loadState="ready"
        readiness={[dsReadiness, kmReadiness]}
        onChanged={onChanged}
        onAdd={vi.fn()}
        onRekey={vi.fn()}
      />,
    );

    const dsCard = screen.getByRole('region', { name: 'DeepSeek' });
    await within(dsCard).findByText('内置推荐');
    expect(within(dsCard).getByText('账号新发现')).toBeTruthy();
    expect(within(dsCard).getByText('账号发现')).toBeTruthy();
    expect(within(dsCard).getByText('来自服务商最新模型列表，若支持看图或思考将自动兼容')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '同步全部模型列表' }));
    await waitFor(() => expect(refreshModels.mock.calls.filter(([arg]) => arg.force === true)).toHaveLength(2));
    expect(refreshModels).toHaveBeenCalledWith({ providerId: 'ds', force: true });
    expect(refreshModels).toHaveBeenCalledWith({ providerId: 'km', force: true });
    await screen.findByText('已同步 2 家服务，新发现 3 个模型（不消耗 Token）');

    cleanup();

    // 3. ModelOptions optgroups + MemberDialog in-place refresh button
    const opts = modelOptions([deepseek], [dsReadiness]);
    const { container } = render(
      <select aria-label="测试下拉" defaultValue="">
        <ModelOptions options={opts} value="" />
      </select>,
    );
    const groups = [...container.querySelectorAll('optgroup')].map(el => el.label);
    expect(groups).toEqual(['内置推荐', '账号新发现']);

    const refreshOne = vi.fn(async () => {});
    render(
      <MemberDialog
        roomId="r1"
        order={0}
        providers={[deepseek]}
        readiness={[dsReadiness]}
        onSave={vi.fn(async () => {})}
        onClose={vi.fn()}
        onOpenSettings={vi.fn()}
        onRefreshModels={refreshOne}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '刷新模型' }));
    await waitFor(() => expect(refreshOne).toHaveBeenCalledWith('ds'));
    await screen.findByText('已同步「DeepSeek」最新模型列表');
  });
});
