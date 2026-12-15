// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRendererStore } from '../../../src/renderer/store/rendererStore';
import { ChatStatus, HostComposer, TaskComposer, type TaskSettings } from '../../../src/renderer/features/composer/Composer';
import { useHostCommands } from '../../../src/renderer/features/host';
import type { SummaryCommands } from '../../../src/renderer/features/host/useSummaryCommands';
import { DiscussionTimeline } from '../../../src/renderer/features/timeline';
import type { HostApiContract } from '../../../src/shared/contracts/app';
import { groupChatWorkflowSnapshot, type BlindBatch } from '../../../src/shared/schemas/groupChat';
import type { RunEvent, RunSnapshot } from '../../../src/shared/types/run';

const time = '2026-12-07T09:00:00.000Z';
const later = '2026-12-07T09:00:02.000Z';

const members = [
  { agentId: 'a1', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 },
  { agentId: 'a2', displayName: '阿哲', roleTemplateId: '工程', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 1 },
  { agentId: 'a3', displayName: '小雨', roleTemplateId: '总结', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 2 },
];

function blindSnapshot(batchOverrides: Partial<BlindBatch> = {}, overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  const status = batchOverrides.status ?? 'completed';
  const msgStatus = status === 'running' ? 'streaming' : status === 'aborted' ? 'aborted' : 'completed';
  const turnStatus = status === 'running' ? 'running' : status === 'aborted' ? 'aborted' : 'completed';
  const batch: BlindBatch = {
    batchId: 'batch-1',
    roundId: 'round-1',
    turnIds: ['t1', 't2', 't3'],
    status,
    analysisStatus: 'idle',
    createdAt: time,
    updatedAt: time,
    ...batchOverrides,
  };
  return {
    runId: 'run-blind-ui',
    roomId: 'room-1',
    status: status === 'running' ? 'running' : 'completed',
    sequence: 10,
    workflowSnapshot: groupChatWorkflowSnapshot,
    blindMode: true,
    updatedAt: time,
    ...(status === 'running'
      ? { currentTurnId: 't1', activeAgentId: 'a1', activeTurnIds: ['t1', 't2', 't3'] }
      : {}),
    turns: [
      { turnId: 't1', runId: 'run-blind-ui', agentId: 'a1', turnIndex: 0, status: turnStatus, requestId: 'req-1', messageId: 'm1', outputText: status === 'running' ? '' : '林舟立场：优先手机号验证码' },
      { turnId: 't2', runId: 'run-blind-ui', agentId: 'a2', turnIndex: 1, status: turnStatus, requestId: 'req-2', messageId: 'm2', outputText: status === 'running' ? '' : '阿哲立场：优先邮箱密码' },
      { turnId: 't3', runId: 'run-blind-ui', agentId: 'a3', turnIndex: 2, status: turnStatus, requestId: 'req-3', messageId: 'm3', outputText: status === 'running' ? '' : '小雨立场：预留双轨抽象' },
    ],
    messages: [
      { id: 'm1', senderName: '林舟', content: status === 'running' ? '' : '林舟立场：优先手机号验证码', status: msgStatus },
      { id: 'm2', senderName: '阿哲', content: status === 'running' ? '' : '阿哲立场：优先邮箱密码', status: msgStatus },
      { id: 'm3', senderName: '小雨', content: status === 'running' ? '' : '小雨立场：预留双轨抽象', status: msgStatus },
    ],
    attempts: [
      { requestId: 'req-1', runId: 'run-blind-ui', turnId: 't1', messageId: 'm1', attemptIndex: 0, status: turnStatus, startedAt: time, finishedAt: status === 'running' ? null : later, createdAt: time, updatedAt: time },
      { requestId: 'req-2', runId: 'run-blind-ui', turnId: 't2', messageId: 'm2', attemptIndex: 0, status: turnStatus, startedAt: time, finishedAt: status === 'running' ? null : later, createdAt: time, updatedAt: time },
      { requestId: 'req-3', runId: 'run-blind-ui', turnId: 't3', messageId: 'm3', attemptIndex: 0, status: turnStatus, startedAt: time, finishedAt: status === 'running' ? null : later, createdAt: time, updatedAt: time },
    ],
    versions: [
      { messageId: 'm1', slotId: 't1', turnId: 't1', author: 'agent', versionNumber: 1, origin: 'original', active: true, requestId: 'req-1', affectedBy: [] },
      { messageId: 'm2', slotId: 't2', turnId: 't2', author: 'agent', versionNumber: 1, origin: 'original', active: true, requestId: 'req-2', affectedBy: [] },
      { messageId: 'm3', slotId: 't3', turnId: 't3', author: 'agent', versionNumber: 1, origin: 'original', active: true, requestId: 'req-3', affectedBy: [] },
    ],
    execution: {
      task: '登录先做手机号还是邮箱？',
      membersSnapshot: members,
      nextTurnIndex: 3,
      elapsedExecutionMs: 120,
      mode: 'automatic',
      maxTurns: 12,
      maxDurationMs: 300000,
      outputTokenLimit: 8192,
      currentTurnId: status === 'running' ? 't1' : null,
      currentAgentId: status === 'running' ? 'a1' : null,
      startedAt: time,
      finishedAt: status === 'running' ? null : later,
      createdAt: time,
      updatedAt: time,
    },
    host: { instructions: [], actions: [] },
    groupChat: {
      scheduleRequestIds: [],
      blindBatches: [batch],
      round: {
        roundId: 'round-1',
        classification: 'open',
        state: status === 'running' ? 'open' : 'done',
        mode: 'opinion',
        topic: '登录方式选型',
        turnsUsed: 3,
        scheduleCalls: 1,
        scheduling: false,
        spoke: ['a1', 'a2', 'a3'],
        readFailed: false,
        queue: [],
      },
    },
    ...overrides,
  };
}

const idleSummaries: SummaryCommands = {
  available: true,
  pending: undefined,
  error: undefined,
  preview: vi.fn(),
  generate: vi.fn(),
  confirm: vi.fn(),
  revoke: vi.fn(),
};

const makeHostApi = () => ({
  command: vi.fn(async (input: { runId: string; kind: string }) => ({
    runId: input.runId,
    actionId: 'act-1',
    kind: input.kind,
    duplicate: false,
  })),
}) as unknown as HostApiContract & { command: ReturnType<typeof vi.fn> };

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('D186 Renderer parallel blind turns & divergence matrix UI', () => {
  it('rendererStore.applyDeltas streams text_delta, reasoning_summary_delta, and usage_updated concurrently across activeTurnIds', () => {
    const store = createRendererStore();
    store.getState().selectRun('run-blind-ui');
    const initial = blindSnapshot({ status: 'running' });
    expect(store.getState().applySnapshot(initial, store.getState().generation)).toBe(true);

    const events: RunEvent[] = [
      {
        version: 1, type: 'reasoning_summary_delta', runId: 'run-blind-ui', turnId: 't2', requestId: 'req-2', sequence: 11, timestamp: later,
        payload: { turnId: 't2', messageId: 'm2', senderName: '阿哲', text: '先算短信成本' },
      },
      {
        version: 1, type: 'text_delta', runId: 'run-blind-ui', turnId: 't3', requestId: 'req-3', sequence: 12, timestamp: later,
        payload: { turnId: 't3', messageId: 'm3', senderName: '小雨', text: '分阶段双轨' },
      },
      {
        version: 1, type: 'text_delta', runId: 'run-blind-ui', turnId: 't1', requestId: 'req-1', sequence: 13, timestamp: later,
        payload: { turnId: 't1', messageId: 'm1', senderName: '林舟', text: '先推手机号' },
      },
      {
        version: 1, type: 'text_delta', runId: 'run-blind-ui', turnId: 't2', requestId: 'req-2', sequence: 14, timestamp: later,
        payload: { turnId: 't2', messageId: 'm2', senderName: '阿哲', text: '建议邮箱' },
      },
      {
        version: 1, type: 'usage_updated', runId: 'run-blind-ui', turnId: 't3', requestId: 'req-3', sequence: 15, timestamp: later,
        payload: { turnId: 't3', inputTokens: 120, outputTokens: 18 },
      },
    ];

    expect(store.getState().applyDeltas(events, store.getState().generation)).toBe(true);
    const updated = store.getState().snapshot!;
    expect(updated.sequence).toBe(15);
    expect(updated.messages.map(m => m.content)).toEqual(['先推手机号', '建议邮箱', '分阶段双轨']);
    expect(updated.messages[1]!.reasoning).toBe('先算短信成本');
    expect(updated.turns.map(t => t.outputText)).toEqual(['先推手机号', '建议邮箱', '分阶段双轨']);

    // Event for a turn NOT in activeTurnIds must be rejected so resync runs.
    const stray: RunEvent = {
      version: 1, type: 'text_delta', runId: 'run-blind-ui', turnId: 't4', requestId: 'req-4', sequence: 16, timestamp: later,
      payload: { turnId: 't4', messageId: 'm4', senderName: '老周', text: '未授权' },
    };
    expect(store.getState().applyDeltas([stray], store.getState().generation)).toBe(false);
  });

  it('renders 并行盲答 toggle only in group chat, defaults to true, persists to localStorage, and forwards blindMode on interject', async () => {
    const settings: TaskSettings = {
      outputLimitText: '8192',
      setOutputLimitText: vi.fn(),
      outputLimitValid: true,
      stepMode: false,
      setStepMode: vi.fn(),
      workflowLabel: '群聊',
    };
    const { rerender } = render(
      <TaskComposer
        draft=""
        setDraft={vi.fn()}
        canStart={false}
        starting={false}
        onStart={vi.fn()}
        settings={settings}
        chat={{ members: members.map(m => ({ agentId: m.agentId, name: m.displayName })) }}
      />,
    );
    const toggle = screen.getByRole('button', { name: /并行盲答/u });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /依次轮流/u }).getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem('roundtable.blindMode')).toBe('false');

    // Non-group-chat hides the toggle completely
    rerender(
      <TaskComposer
        draft=""
        setDraft={vi.fn()}
        canStart={false}
        starting={false}
        onStart={vi.fn()}
        settings={settings}
      />,
    );
    expect(screen.queryByRole('button', { name: /并行盲答|依次轮流/u })).toBeNull();

    // HostComposer uses persisted false -> click back to true -> sends blindMode: true on interject
    const api = makeHostApi();
    function WrapHost() {
      const commands = useHostCommands(api, 'run-blind-ui', () => {});
      return <HostComposer snapshot={blindSnapshot()} commands={commands} instructionsWritable />;
    }
    render(<WrapHost />);
    const hostToggle = screen.getByRole('button', { name: /依次轮流/u });
    fireEvent.click(hostToggle);
    expect(localStorage.getItem('roundtable.blindMode')).toBe('true');

    const box = screen.getByRole('textbox', { name: '发消息' });
    fireEvent.change(box, { target: { value: '下一题怎么选？' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.command).toHaveBeenCalledOnce());
    expect(api.command.mock.calls[0]![0]).toMatchObject({
      runId: 'run-blind-ui',
      kind: 'interject',
      content: '下一题怎么选？',
      blindMode: true,
    });
  });

  it('avoids duplicate blind-speaker banner in ChatStatus when Topbar shows it, and only lists queued next speaker', () => {
    const runningSnap = blindSnapshot({ status: 'running' });
    const { rerender } = render(<ChatStatus snapshot={runningSnap} onPrefill={vi.fn()} />);
    expect(screen.queryByRole('status', { name: '谁在说话' })).toBeNull();

    const withQueue = blindSnapshot({ status: 'running' });
    withQueue.groupChat!.round!.queue = [{ agentId: 'a3', intent: 'reply', length: 'medium', source: 'schedule' }];
    rerender(<ChatStatus snapshot={withQueue} onPrefill={vi.fn()} />);
    const status = screen.getByRole('status', { name: '谁在说话' });
    expect(status.textContent).toContain('接着：小雨');
    expect(status.textContent).not.toContain('正在并行盲答');
  });

  it('switches between 并排对比 and 时间线 views while keeping .thread-item article.msg DOM order, triggers synthesis, renders matrix, and prefills challenge without sending', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 1; });
    const api = makeHostApi();
    const onAnalyze = vi.fn();

    function TestBench({ snap }: { snap: RunSnapshot }) {
      const commands = useHostCommands(api, snap.runId, () => {});
      const [prefill, setPrefill] = useState<{ text: string; nonce: number }>();
      return (
        <div>
          <DiscussionTimeline
            snapshot={snap}
            commands={commands}
            summaries={idleSummaries}
            onRegenerateSummary={vi.fn()}
            onAnalyzeBlindBatch={onAnalyze}
            onPrefillChallenge={text => setPrefill(prev => ({ text, nonce: (prev?.nonce ?? 0) + 1 }))}
          />
          <HostComposer snapshot={snap} commands={commands} instructionsWritable externalPrefill={prefill} />
        </div>
      );
    }

    const completedSnap = blindSnapshot({ status: 'completed', analysisStatus: 'idle' });
    const { container, rerender } = render(<TestBench snap={completedSnap} />);

    // Default wide view is 并排对比 and preserves exact DOM order for .thread-item article.msg
    const group = container.querySelector('.blind-group')!;
    expect(group.classList.contains('is-compare')).toBe(true);
    expect(screen.getByRole('button', { name: '并排对比' }).getAttribute('aria-pressed')).toBe('true');
    const namesInCompare = [...container.querySelectorAll('.thread-item article.msg:not(.is-host) .msg-name')].map(el => el.textContent);
    expect(namesInCompare).toEqual(['林舟', '阿哲', '小雨']);

    // Switch to 时间线 view
    fireEvent.click(screen.getByRole('button', { name: '时间线' }));
    expect(group.classList.contains('is-timeline')).toBe(true);
    expect(screen.getByRole('button', { name: '时间线' }).getAttribute('aria-pressed')).toBe('true');
    const namesInTimeline = [...container.querySelectorAll('.thread-item article.msg:not(.is-host) .msg-name')].map(el => el.textContent);
    expect(namesInTimeline).toEqual(['林舟', '阿哲', '小雨']);

    // Click 提炼分歧 triggers callback
    fireEvent.click(screen.getByRole('button', { name: '提炼分歧' }));
    expect(onAnalyze).toHaveBeenCalledWith('batch-1');

    // Rerender with completed analysis matrix
    const analyzedSnap = blindSnapshot({
      status: 'completed',
      analysisStatus: 'completed',
      analysis: {
        summary: '转化优先与成本可控之间存在直接路线分歧。',
        consensus: ['账号模型需提前支持多种登录凭证'],
        divergences: [{
          topic: '首期登录主路径',
          positions: [
            { speaker: '林舟', stance: '手机号验证码优先，首屏转化率高' },
            { speaker: '阿哲', stance: '邮箱密码优先，零短信边际成本' },
          ],
        }],
        suggestedQuestion: '请 @林舟 @阿哲 互相质询冷启动短信成本与注册流失率。',
      },
    });
    rerender(<TestBench snap={analyzedSnap} />);

    const matrix = screen.getByRole('region', { name: '共识与分歧提炼' });
    expect(within(matrix).getByText('转化优先与成本可控之间存在直接路线分歧。')).toBeTruthy();
    expect(within(matrix).getByText('账号模型需提前支持多种登录凭证')).toBeTruthy();
    expect(within(matrix).getByText('首期登录主路径')).toBeTruthy();
    expect(within(matrix).getByText('手机号验证码优先，首屏转化率高')).toBeTruthy();
    expect(within(matrix).getByText('邮箱密码优先，零短信边际成本')).toBeTruthy();

    // Clicking 基于分歧交叉质疑 prefills composer WITHOUT calling host.command
    fireEvent.click(screen.getByRole('button', { name: '基于分歧交叉质疑' }));
    const box = screen.getByRole('textbox', { name: '发消息' }) as HTMLTextAreaElement;
    expect(box.value).toBe('请 @林舟 @阿哲 互相质询冷启动短信成本与注册流失率。');
    expect(api.command).not.toHaveBeenCalled();

    // Failed synthesis renders retry state
    const failedSnap = blindSnapshot({
      status: 'completed',
      analysisStatus: 'failed',
      analysisError: '提炼请求超时，请点击「重新提炼」重试',
    });
    rerender(<TestBench snap={failedSnap} />);
    expect(screen.getByRole('alert').textContent).toContain('提炼请求超时');
    expect(screen.getByRole('button', { name: '重新提炼' })).toBeTruthy();
  });
});
