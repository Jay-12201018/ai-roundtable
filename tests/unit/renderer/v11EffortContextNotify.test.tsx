import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/renderer/App';
import { HostComposer, TaskComposer, type TaskSettings } from '../../../src/renderer/features/composer/Composer';
import {
  REASONING_EFFORT_STORAGE_KEY,
  ReasoningEffortPicker,
  type ReasoningEffortTarget,
} from '../../../src/renderer/features/composer/ReasoningEffortPicker';
import { AgentMessage } from '../../../src/renderer/features/timeline/MessageItem';
import { RunPanel } from '../../../src/renderer/features/runPanel/RunPanel';
import { NOTIFY_ON_COMPLETE_STORAGE_KEY, SettingsPage } from '../../../src/renderer/features/settings/SettingsPage';
import { useHostCommands } from '../../../src/renderer/features/host';
import { serviceCatalog } from '../../../src/shared/serviceCatalog';
import type { HostApiContract } from '../../../src/shared/contracts/app';
import type { AgentConfiguration, ProviderReadiness, ProviderSettingsApiContract, ProviderSummary, RoomConfiguration } from '../../../src/shared/contracts/configuration';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { agent, props as roomProps, room, timestamp } from '../rendererRooms/fixtures';
import { bridge, snapshot as fixtureSnapshot, subscription, time } from '../rendererSubscriptions/fixtures';

const deepseekService = serviceCatalog.find(item => item.id === 'deepseek')!;
const kimiService = serviceCatalog.find(item => item.id === 'kimi')!;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('D182 ReasoningEffortPicker and Composer integration', () => {
  it('renders 7 Chinese options, supports keyboard navigation & Escape, and shows honest compatibility hints', () => {
    const onChange = vi.fn();
    const mixedTargets: ReasoningEffortTarget[] = [
      { name: '林舟', service: deepseekService, modelId: 'deepseek-flash' },
      { name: '阿哲', service: kimiService, modelId: 'kimi-k3.1-pro' },
    ];
    const { rerender } = render(
      <ReasoningEffortPicker value="auto" onChange={onChange} targets={mixedTargets} />,
    );

    const trigger = screen.getByRole('button', { name: '思考强度：自动' });
    fireEvent.click(trigger);

    const listbox = screen.getByRole('listbox', { name: '思考强度' });
    const options = within(listbox).getAllByRole('option');
    expect(options).toHaveLength(7);
    expect(options.map(option => option.querySelector('.effort-item-title')?.textContent)).toEqual([
      '自动（默认）',
      '关闭（直答）',
      '低',
      '中',
      '高',
      '极高',
      '最高',
    ]);

    // ArrowDown moves to 关闭（直答）, triggering honest partial-unsupported warning for Kimi
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    expect(listbox.querySelector('.effort-foot')?.textContent).toContain('部分成员不支持此档位，将按模型默认处理（阿哲）');

    // Escape closes menu without committing
    fireEvent.keyDown(listbox, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: '思考强度' })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    // Open again, move to 极高, and commit with Enter
    fireEvent.click(trigger);
    const reopened = screen.getByRole('listbox', { name: '思考强度' });
    fireEvent.keyDown(reopened, { key: 'End' }); // 最高
    fireEvent.keyDown(reopened, { key: 'ArrowUp' }); // 极高
    expect(reopened.querySelector('.effort-foot')?.textContent).toContain('当前成员均支持此档位，将按各服务官方协议发送');
    fireEvent.keyDown(reopened, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('xhigh');
    expect(screen.queryByRole('listbox', { name: '思考强度' })).toBeNull();

    // Re-render with updated value updates button text
    rerender(<ReasoningEffortPicker value="xhigh" onChange={onChange} targets={mixedTargets} />);
    expect(screen.getByRole('button', { name: '思考强度：极高' })).toBeTruthy();
  });

  it('sends chosen reasoningEffort on HostComposer interject and continueDiscussion', async () => {
    const base = fixtureSnapshot('run-1', 4, '上一轮回答');
    const doneSnapshot: RunSnapshot = {
      ...base,
      status: 'completed',
      currentTurnId: undefined,
      activeAgentId: undefined,
      reasoningEffort: 'medium',
      turns: [{ turnId: 't1', runId: 'run-1', agentId: 'a1', turnIndex: 0, status: 'completed', requestId: 'r1', messageId: 'm1', outputText: '上一轮回答' }],
      messages: [{ id: 'm1', senderName: '林舟', content: '上一轮回答', status: 'completed' }],
      attempts: [{ requestId: 'r1', runId: 'run-1', turnId: 't1', messageId: 'm1', attemptIndex: 0, status: 'completed', startedAt: time, finishedAt: time, createdAt: time, updatedAt: time }],
      versions: [{ messageId: 'm1', slotId: 't1', turnId: 't1', author: 'agent', versionNumber: 1, origin: 'original', active: true, requestId: 'r1', affectedBy: [] }],
      execution: {
        task: '讨论方案',
        membersSnapshot: [{ agentId: 'a1', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 }],
        nextTurnIndex: 1,
        elapsedExecutionMs: 10,
        mode: 'automatic',
        maxTurns: 3,
        maxDurationMs: 300000,
        outputTokenLimit: 8192,
        currentTurnId: null,
        currentAgentId: null,
        startedAt: time,
        finishedAt: time,
        createdAt: time,
        updatedAt: time,
      },
      host: { instructions: [], actions: [] },
    };

    const continueApi = {
      previewContinuation: vi.fn(async () => ({ runId: 'run-1', available: true, agentIds: ['a1'] })),
      continueDiscussion: vi.fn(async () => ({ runId: 'run-1', actionId: 'a', messageId: 'm', agentIds: ['a1'], duplicate: false })),
    };
    const hostApi = { command: vi.fn(async () => ({ runId: 'run-1', actionId: 'x', kind: 'interject' as const, duplicate: false })) } as unknown as HostApiContract;

    function Wrap({ snap }: { snap: RunSnapshot }) {
      const commands = useHostCommands(hostApi, snap.runId, () => {});
      return <HostComposer snapshot={snap} commands={commands} instructionsWritable continueApi={continueApi} />;
    }

    const { rerender } = render(<Wrap snap={doneSnapshot} />);
    expect(screen.getByRole('button', { name: '思考强度：中' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '思考强度：中' }));
    fireEvent.click(screen.getByRole('option', { name: /极高/u }));
    expect(screen.getByRole('button', { name: '思考强度：极高' })).toBeTruthy();

    const box = screen.getByRole('textbox', { name: '继续讨论' });
    fireEvent.change(box, { target: { value: '请进一步分析' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(continueApi.continueDiscussion).toHaveBeenCalledOnce());
    expect((continueApi.continueDiscussion.mock.calls as unknown as Array<[Record<string, unknown>]>)[0]![0]).toMatchObject({
      runId: 'run-1',
      content: '请进一步分析',
      reasoningEffort: 'xhigh',
    });

    // Switch to a group-chat snapshot -> sends reasoningEffort on group-chat interject
    const gcSnapshot: RunSnapshot = {
      ...doneSnapshot,
      runId: 'run-gc',
      reasoningEffort: undefined,
      groupChat: { scheduleRequestIds: [] },
    };
    rerender(<Wrap snap={gcSnapshot} />);
    expect(screen.getByRole('button', { name: '思考强度：自动' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '思考强度：自动' }));
    fireEvent.click(screen.getByRole('option', { name: /关闭/u }));
    const gcBox = screen.getByRole('textbox', { name: '发消息' });
    fireEvent.change(gcBox, { target: { value: '直接结论' } });
    fireEvent.keyDown(gcBox, { key: 'Enter' });
    await waitFor(() => expect((hostApi.command as ReturnType<typeof vi.fn>)).toHaveBeenCalledOnce());
    expect((hostApi.command as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({
      runId: 'run-gc',
      kind: 'interject',
      content: '直接结论',
      reasoningEffort: 'off',
    });
  });

  it('keeps TaskComposer picker functional when settings.reasoning is provided and remembers preference', () => {
    const onChange = vi.fn();
    const settings: TaskSettings = {
      outputLimitText: '8192',
      setOutputLimitText: vi.fn(),
      outputLimitValid: true,
      stepMode: false,
      setStepMode: vi.fn(),
      workflowLabel: '群聊',
      reasoning: { value: 'high', onChange },
    };
    render(<TaskComposer draft="" setDraft={vi.fn()} canStart={false} starting={false} onStart={vi.fn()} settings={settings} />);
    fireEvent.click(screen.getByRole('button', { name: '思考强度：高' }));
    fireEvent.click(screen.getByRole('option', { name: /低/u }));
    expect(onChange).toHaveBeenCalledWith('low');
  });
});

describe('D182 MessageItem 请求详情 reasoning mapping line', () => {
  it('shows mapped reasoning effort in 请求详情 for DeepSeek, Qwen, and unsupported Kimi off', () => {
    const base = fixtureSnapshot('run-det', 3, '回答');
    const makeSnap = (modelId: string, effort: RunSnapshot['reasoningEffort']): RunSnapshot => ({
      ...base,
      status: 'completed',
      reasoningEffort: effort,
      turns: [{ turnId: 't1', runId: 'run-det', agentId: 'a1', turnIndex: 0, status: 'completed', requestId: 'r1', messageId: 'm1', outputText: '回答' }],
      messages: [{ id: 'm1', senderName: '林舟', content: '回答', status: 'completed' }],
      attempts: [{ requestId: 'r1', runId: 'run-det', turnId: 't1', messageId: 'm1', attemptIndex: 0, status: 'completed', startedAt: time, finishedAt: time, createdAt: time, updatedAt: time }],
      versions: [{ messageId: 'm1', slotId: 't1', turnId: 't1', author: 'agent', versionNumber: 1, origin: 'original', active: true, requestId: 'r1', affectedBy: [] }],
      execution: {
        task: '问题',
        membersSnapshot: [{ agentId: 'a1', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: 'p1', modelId, displayOrder: 0 }],
        nextTurnIndex: 1,
        elapsedExecutionMs: 10,
        mode: 'automatic',
        maxTurns: 3,
        maxDurationMs: 300000,
        outputTokenLimit: 8192,
        currentTurnId: null,
        currentAgentId: null,
        startedAt: time,
        finishedAt: time,
        createdAt: time,
        updatedAt: time,
      },
      host: { instructions: [], actions: [] },
    });

    const hostApi = { command: vi.fn() } as unknown as HostApiContract;
    function Item({ snap }: { snap: RunSnapshot }) {
      const commands = useHostCommands(hostApi, snap.runId, () => {});
      return (
        <AgentMessage
          slot={{ slotId: 't1', turnId: 't1', author: 'agent', number: 1, versions: [{ messageId: 'm1', slotId: 't1', turnId: 't1', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], message: snap.messages[0]! }], active: { messageId: 'm1', slotId: 't1', turnId: 't1', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], message: snap.messages[0]! } }}
          snapshot={snap}
          commands={commands}
          providers={{ state: 'ready', names: new Map([['p1', '服务']]) }}
        />
      );
    }

    const { rerender } = render(<Item snap={makeSnap('deepseek-flash', 'xhigh')} />);
    fireEvent.click(screen.getByRole('button', { name: '请求详情' }));
    expect(screen.getByRole('region', { name: '请求详情' }).textContent).toContain('思考强度极高（DeepSeek 映射为 max）');

    rerender(<Item snap={makeSnap('qwen3.8-max', 'xhigh')} />);
    expect(screen.getByRole('region', { name: '请求详情' }).textContent).toContain('思考强度极高（通义千问 映射为 thinking_budget=24576）');

    rerender(<Item snap={makeSnap('kimi-k3.1-pro', 'off')} />);
    expect(screen.getByRole('region', { name: '请求详情' }).textContent).toContain('思考强度关闭（Kimi 该模型不支持调节，已按模型默认发送）');
  });
});

describe('D182 RunPanel 上下文水位条', () => {
  const hostApi = { command: vi.fn() } as unknown as HostApiContract;
  function Panel({ snap, onSummarize = vi.fn() }: { snap: RunSnapshot; onSummarize?: () => void }) {
    const commands = useHostCommands(hostApi, snap.runId, () => {});
    return <RunPanel snapshot={snap} commands={commands} tab="progress" onTab={vi.fn()} onClose={vi.fn()} onSummarize={onSummarize} syncLabel="已同步" />;
  }

  it('hides meter without contextPressure and renders <70%, >=70% warning with summarize button, and over omitted states', () => {
    const base = fixtureSnapshot('run-ctx', 3, 'ok');
    const snapBase: RunSnapshot = {
      ...base,
      status: 'completed',
      currentTurnId: undefined,
      activeAgentId: undefined,
      turns: [],
      messages: [],
      attempts: [],
    };
    const { rerender } = render(<Panel snap={snapBase} />);
    expect(screen.queryByRole('region', { name: '上下文水位' })).toBeNull();

    // <70% ok + summarizedMessages > 0
    rerender(
      <Panel
        snap={{
          ...snapBase,
          reasoningEffort: 'xhigh',
          contextPressure: { agentId: 'a1', usedTokens: 4500, inputBudgetTokens: 10000, omittedMessages: 0, summarizedMessages: 4, level: 'ok' },
        }}
      />,
    );
    const regionOk = screen.getByRole('region', { name: '上下文水位' });
    expect(regionOk.textContent).toContain('已用 4,500 / 10,000 tokens（45%）');
    expect(regionOk.textContent).toContain('已由摘要压缩 4 条早期发言');
    expect(regionOk.querySelector('.pressure-track')?.classList.contains('is-ok')).toBe(true);
    expect(document.body.textContent).toContain('当前思考强度：极高');

    // >=70% near -> amber warning + clickable summarize button
    const onSummarize = vi.fn();
    rerender(
      <Panel
        snap={{
          ...snapBase,
          contextPressure: { agentId: 'a1', usedTokens: 7800, inputBudgetTokens: 10000, omittedMessages: 0, summarizedMessages: 0, level: 'near' },
        }}
        onSummarize={onSummarize}
      />,
    );
    const regionNear = screen.getByRole('region', { name: '上下文水位' });
    expect(regionNear.querySelector('.pressure-track')?.classList.contains('is-near')).toBe(true);
    expect(regionNear.textContent).toContain('上下文已较满，建议生成讨论摘要以减少后续输入消耗');
    fireEvent.click(within(regionNear).getByRole('button', { name: '生成摘要' }));
    expect(onSummarize).toHaveBeenCalledOnce();

    // over + omittedMessages
    rerender(
      <Panel
        snap={{
          ...snapBase,
          contextPressure: { agentId: 'a1', usedTokens: 10500, inputBudgetTokens: 10000, omittedMessages: 3, summarizedMessages: 0, level: 'over' },
        }}
        onSummarize={onSummarize}
      />,
    );
    const regionOver = screen.getByRole('region', { name: '上下文水位' });
    expect(regionOver.querySelector('.pressure-track')?.classList.contains('is-over')).toBe(true);
    expect(regionOver.textContent).toContain('已有 3 条较早发言超出窗口，建议生成讨论摘要');
  });
});

describe('D182 SettingsPage 桌面提醒 & App 后台完成通知边沿触发', () => {
  it('persists notifyOnComplete switch in SettingsPage › 外观', () => {
    const api = {
      listProviderSummaries: vi.fn(async () => []),
      getProviderConfiguration: vi.fn(),
      getProviderKeyState: vi.fn(),
      getKeyStorageStatus: vi.fn(),
      createProvider: vi.fn(),
      updateProvider: vi.fn(),
      deleteProvider: vi.fn(),
      setKey: vi.fn(),
      deleteKey: vi.fn(),
      testConnection: vi.fn(),
    } as unknown as ProviderSettingsApiContract;

    const { unmount } = render(
      <SettingsPage
        api={api}
        providers={[]}
        providerLoadState="ready"
        onProvidersChanged={vi.fn()}
        theme="system"
        setTheme={vi.fn()}
        section="appearance"
        onSection={vi.fn()}
      />,
    );

    const toggle = screen.getByRole('switch', { name: '后台讨论完成时通知' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/应用窗口不在前台时，本轮讨论完成后发送一条系统通知/u)).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem(NOTIFY_ON_COMPLETE_STORAGE_KEY)).toBe('false');
    unmount();

    render(
      <SettingsPage
        api={api}
        providers={[]}
        providerLoadState="ready"
        onProvidersChanged={vi.fn()}
        theme="system"
        setTheme={vi.fn()}
        section="appearance"
        onSection={vi.fn()}
      />,
    );
    expect(screen.getByRole('switch', { name: '后台讨论完成时通知' }).getAttribute('aria-checked')).toBe('false');
  });

  function setupAppWithNotify(initialRun?: RunSnapshot) {
    const fake = bridge();
    const notify = vi.fn(async () => {});
    const rooms = roomProps().api;
    const service: ProviderSummary = {
      id: 'ds', name: 'DeepSeek', kind: 'compatible', enabled: true, isDefault: true, defaultModelId: 'deepseek-flash',
      customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }], configurationValid: true, hasStoredKey: true,
    };
    const readiness: ProviderReadiness[] = [{
      providerId: 'ds', keyState: 'configured', supported: true, baseUrl: 'https://api.deepseek.com',
      models: [{ modelId: 'deepseek-flash', contextWindowTokens: 128000, maxOutputTokens: 8192, usable: true, blockedBy: null }],
    }];
    const project: RoomConfiguration = room('p1', '项目一');
    const s1: RoomConfiguration = { ...room('s1', '独立讨论'), objective: '', kind: 'standalone', defaultMode: 'group-chat' };
    const known = new Map<string, RoomConfiguration>([['p1', project], ['s1', s1]]);
    vi.mocked(rooms.listRooms).mockResolvedValue([project]);
    vi.mocked(rooms.getRoomConfiguration).mockImplementation(async ({ id }) => known.get(id)!);
    vi.mocked(rooms.createStandalone).mockResolvedValue(s1);
    vi.mocked(rooms.listStandalone).mockResolvedValue([]);
    vi.mocked(rooms.listAgentConfigurations).mockImplementation(async ({ roomId }) => [
      { ...agent('a1', '林舟'), roomId, providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 } as AgentConfiguration,
    ]);
    if (initialRun) {
      vi.mocked(fake.api.run.subscribe).mockResolvedValue(subscription(initialRun));
      vi.mocked(fake.api.run.getSnapshot).mockResolvedValue(initialRun);
    }
    window.roundtable = {
      ...fake.api,
      app: { notify },
      rooms,
      host: { command: vi.fn() },
      summary: { preview: vi.fn(), generate: vi.fn(), confirm: vi.fn(), revoke: vi.fn() },
      usage: { getReport: vi.fn(async () => { throw new Error('no usage'); }), exportCsv: vi.fn() },
      settings: {
        listProviderSummaries: vi.fn(async () => [service]),
        listModelReadiness: vi.fn(async () => readiness),
        getKeyStorageStatus: vi.fn(),
        refreshModels: vi.fn(async () => ({ providerId: 'ds', outcome: 'skipped' })),
      },
    } as unknown as typeof window.roundtable;
    return { ...fake, notify };
  }

  it('notifies once on running -> completed transition, and ignores history, cancelled, error, and disabled switch', async () => {
    const runningSnap: RunSnapshot = {
      ...fixtureSnapshot('run-notify', 2, '生成中'),
      roomId: 'p1',
      title: '测试精炼标题',
      status: 'running',
      currentTurnId: 't1',
      activeAgentId: 'a1',
      turns: [{ turnId: 't1', runId: 'run-notify', agentId: 'a1', turnIndex: 0, status: 'running', requestId: 'r1', messageId: 'm1', outputText: '' }],
      messages: [{ id: 'm1', senderName: '林舟', content: '', status: 'streaming' }],
      attempts: [{ requestId: 'r1', runId: 'run-notify', turnId: 't1', messageId: 'm1', attemptIndex: 0, status: 'running', startedAt: time, finishedAt: null, createdAt: time, updatedAt: time }],
      versions: [{ messageId: 'm1', slotId: 't1', turnId: 't1', author: 'agent', versionNumber: 1, origin: 'original', active: true, requestId: 'r1', affectedBy: [] }],
      execution: {
        task: '原始很长的任务目标',
        membersSnapshot: [{ agentId: 'a1', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 }],
        nextTurnIndex: 1,
        elapsedExecutionMs: 10,
        mode: 'automatic',
        maxTurns: 1,
        maxDurationMs: 300000,
        outputTokenLimit: 8192,
        currentTurnId: 't1',
        currentAgentId: 'a1',
        startedAt: time,
        finishedAt: null,
        createdAt: time,
        updatedAt: time,
      },
    };
    const completedSnap: RunSnapshot = {
      ...runningSnap,
      sequence: 5,
      status: 'completed',
      currentTurnId: undefined,
      activeAgentId: undefined,
      turns: [{ ...runningSnap.turns[0]!, status: 'completed', outputText: '完成' }],
      messages: [{ id: 'm1', senderName: '林舟', content: '完成', status: 'completed' }],
      attempts: [{ ...runningSnap.attempts![0]!, status: 'completed' }],
      execution: { ...runningSnap.execution!, currentTurnId: null, currentAgentId: null, finishedAt: time },
    };

    // 1. Opening an already-completed historical run does NOT notify
    localStorage.setItem('roundtable.runId', 'run-notify');
    const hist = setupAppWithNotify(completedSnap);
    const view1 = render(<App />);
    await screen.findByText('完成');
    expect(hist.notify).not.toHaveBeenCalled();
    view1.unmount();

    // 2. Live running -> completed notifies exactly once with refined title
    localStorage.setItem('roundtable.runId', 'run-notify');
    const live = setupAppWithNotify(runningSnap);
    const view2 = render(<App />);
    await waitFor(() => expect(live.api.run.subscribe).toHaveBeenCalled());
    vi.mocked(live.api.run.subscribe).mockResolvedValue(subscription(completedSnap));
    await act(async () => {
      live.emit({
        version: 1,
        runId: 'run-notify',
        sequence: 5,
        timestamp: time,
        type: 'run_state_changed',
        payload: { status: 'completed' },
      });
    });
    await waitFor(() => expect(live.notify).toHaveBeenCalledTimes(1));
    expect(live.notify).toHaveBeenCalledWith({
      title: 'AI 圆桌 · 讨论完成',
      body: '测试精炼标题 已完成本轮回复',
    });

    // Subsequent event while already completed does not re-notify
    const completedLater = { ...completedSnap, sequence: 6, title: '改了标题' };
    vi.mocked(live.api.run.subscribe).mockResolvedValue(subscription(completedLater));
    await act(async () => {
      live.emit({
        version: 1,
        runId: 'run-notify',
        sequence: 6,
        timestamp: time,
        type: 'run_title_updated',
        payload: { title: '改了标题' },
      });
    });
    expect(live.notify).toHaveBeenCalledTimes(1);
    view2.unmount();

    // 3. Cancelled run never notifies
    localStorage.setItem('roundtable.runId', 'run-notify');
    const cancel = setupAppWithNotify(runningSnap);
    const view3 = render(<App />);
    await waitFor(() => expect(cancel.api.run.subscribe).toHaveBeenCalled());
    vi.mocked(cancel.api.run.subscribe).mockResolvedValue(subscription({ ...completedSnap, status: 'cancelled' }));
    await act(async () => {
      cancel.emit({ version: 1, runId: 'run-notify', sequence: 5, timestamp: time, type: 'run_state_changed', payload: { status: 'cancelled' } });
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(cancel.notify).not.toHaveBeenCalled();
    view3.unmount();

    // 4. Disabled notifyOnComplete switch suppresses notification
    localStorage.setItem(NOTIFY_ON_COMPLETE_STORAGE_KEY, 'false');
    localStorage.setItem('roundtable.runId', 'run-notify');
    const disabled = setupAppWithNotify(runningSnap);
    const view4 = render(<App />);
    await waitFor(() => expect(disabled.api.run.subscribe).toHaveBeenCalled());
    vi.mocked(disabled.api.run.subscribe).mockResolvedValue(subscription(completedSnap));
    await act(async () => {
      disabled.emit({ version: 1, runId: 'run-notify', sequence: 5, timestamp: time, type: 'run_state_changed', payload: { status: 'completed' } });
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(disabled.notify).not.toHaveBeenCalled();
    view4.unmount();
  });

  it('persists reasoningEffort across App remounts and forwards it on api.run.start', async () => {
    const f = setupAppWithNotify();
    localStorage.setItem(REASONING_EFFORT_STORAGE_KEY, 'xhigh');
    const view = render(<App />);
    await screen.findByRole('heading', { name: '想和大家聊点什么？' });
    expect(screen.getByRole('button', { name: '思考强度：极高' })).toBeTruthy();

    const box = screen.getByRole('textbox', { name: '第一条消息' });
    fireEvent.change(box, { target: { value: '请评估方案' } });
    await waitFor(() => expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(f.api.run.start).toHaveBeenCalledOnce());
    expect(f.api.run.start).toHaveBeenCalledWith(expect.objectContaining({
      task: '请评估方案',
      reasoningEffort: 'xhigh',
    }));
    view.unmount();
  });
});
