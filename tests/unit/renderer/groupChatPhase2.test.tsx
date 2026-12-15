import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatStatus, HostComposer } from '../../../src/renderer/features/composer/Composer';
import { useHostCommands } from '../../../src/renderer/features/host';
import type { SummaryCommands } from '../../../src/renderer/features/host/useSummaryCommands';
import { DiscussionTimeline, GroupChatPlanCard } from '../../../src/renderer/features/timeline';
import type { HostApiContract } from '../../../src/shared/contracts/app';
import { groupChatWorkflowSnapshot, type GroupChatRoundMode, type GroupChatRoundState, type GroupChatRoundStep } from '../../../src/shared/schemas/groupChat';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { time } from '../rendererSubscriptions/fixtures';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const members = [
  { agentId: 'a', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: null, modelId: 'mock', displayOrder: 0 },
  { agentId: 'b', displayName: '阿哲', roleTemplateId: '工程', systemPrompt: '', providerId: null, modelId: 'mock', displayOrder: 1 },
  { agentId: 'c', displayName: '小雨', roleTemplateId: '总结', systemPrompt: '', providerId: null, modelId: 'mock', displayOrder: 2 },
];

type RoundSpec = {
  roundId?: string;
  classification?: 'mention' | 'gather' | 'simple' | 'open';
  state?: GroupChatRoundState;
  mode?: GroupChatRoundMode;
  topic?: string;
  spoke?: string[];
  readFailed?: boolean;
  scheduling?: boolean;
  queue?: Array<{ agentId: string; intent: GroupChatRoundStep['intent']; length: GroupChatRoundStep['length']; source: GroupChatRoundStep['source'] }>;
  steps?: GroupChatRoundStep[];
};

function chatSnapshot(round: RoundSpec, overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    runId: 'run-chat-1',
    roomId: 'room-1',
    status: 'completed',
    sequence: 10,
    workflowSnapshot: groupChatWorkflowSnapshot,
    updatedAt: time,
    turns: [],
    messages: [],
    versions: [],
    execution: {
      task: '测试任务',
      membersSnapshot: members,
      nextTurnIndex: 0,
      elapsedExecutionMs: 100,
      mode: 'automatic',
      maxTurns: 12,
      maxDurationMs: 300000,
      outputTokenLimit: 4096,
      currentTurnId: null,
      currentAgentId: null,
      startedAt: time,
      finishedAt: time,
      createdAt: time,
      updatedAt: time,
    },
    host: { instructions: [], actions: [] },
    groupChat: {
      scheduleRequestIds: [],
      round: {
        roundId: round.roundId ?? 'round-1',
        classification: round.classification ?? 'open',
        state: round.state ?? 'done',
        ...(round.mode ? { mode: round.mode } : {}),
        ...(round.topic ? { topic: round.topic } : {}),
        turnsUsed: round.spoke?.length ?? 0,
        scheduleCalls: 1,
        scheduling: round.scheduling ?? false,
        spoke: round.spoke ?? [],
        readFailed: round.readFailed ?? false,
        queue: round.queue ?? [],
        ...(round.steps ? { steps: round.steps } : {}),
      },
    },
    ...overrides,
  };
}

const hostApi = () => ({
  command: vi.fn(async (input: { runId: string; kind: string }) => ({ runId: input.runId, actionId: 'act-1', kind: input.kind, duplicate: false })),
}) as unknown as HostApiContract & { command: ReturnType<typeof vi.fn> };

const idleSummaries: SummaryCommands = {
  available: true,
  pending: undefined,
  error: undefined,
  preview: vi.fn(),
  generate: vi.fn(),
  confirm: vi.fn(),
  revoke: vi.fn(),
};

function ChatComposerHarness({ snapshot, api }: { snapshot: RunSnapshot; api: HostApiContract }) {
  const commands = useHostCommands(api, snapshot.runId, () => {});
  return <HostComposer snapshot={snapshot} commands={commands} instructionsWritable />;
}

describe('D179 ChatStatus & HostComposer decision strip and clickable mention pills', () => {
  it('shows the decision strip after a settled multi-member opinion round, prefills without sending, and preserves D163 silence semantics', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 1; });
    const api = hostApi();
    const snapshot = chatSnapshot({
      mode: 'opinion',
      state: 'done',
      spoke: ['a', 'b', 'c'],
      steps: [
        { position: 0, agentId: 'a', intent: 'reply', length: 'medium', source: 'schedule', state: 'started', turnId: 't1' },
        { position: 1, agentId: 'b', intent: 'reply', length: 'medium', source: 'schedule', state: 'started', turnId: 't2' },
        { position: 2, agentId: 'c', intent: 'reply', length: 'medium', source: 'schedule', state: 'started', turnId: 't3' },
      ],
    });
    render(<ChatComposerHarness snapshot={snapshot} api={api} />);

    // All members spoke -> D163 quiet status must stay hidden.
    expect(screen.queryByRole('status', { name: '这条消息由谁回应' })).toBeNull();

    // Open @ menu first to verify picking a decision member replaces the draft cleanly and closes both menus.
    const box = screen.getByRole('textbox', { name: '发消息' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '@', selectionStart: 1 } });
    expect(screen.getByRole('listbox', { name: '点名成员' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '请某人拍板' }));
    const strip = screen.getByRole('group', { name: '指定最终拍板' });
    const pills = within(strip).getAllByRole('button');
    expect(pills.map(item => item.getAttribute('aria-label'))).toEqual([
      '指定林舟做最终拍板',
      '指定阿哲做最终拍板',
      '指定小雨做最终拍板',
    ]);

    fireEvent.click(screen.getByRole('button', { name: '指定小雨做最终拍板' }));
    const expected = '@小雨 请综合以上各位的观点，明确取舍并给出最终拍板结论。';
    expect(box.value).toBe(expected);
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe(expected.length);
    expect(box.selectionEnd).toBe(expected.length);
    expect(screen.queryByRole('group', { name: '指定最终拍板' })).toBeNull();
    expect(screen.queryByRole('listbox', { name: '点名成员' })).toBeNull();
    expect(api.command).not.toHaveBeenCalled();
    raf.mockRestore();
  });

  it('hides the decision strip for decision rounds, gather rounds, all-short rounds, and open/running rounds', () => {
    const onPrefill = vi.fn();
    const decisionSnap = chatSnapshot({
      mode: 'decision',
      classification: 'mention',
      state: 'done',
      spoke: ['c'],
      steps: [{ position: 0, agentId: 'c', intent: 'propose_merge', length: 'medium', source: 'mention', state: 'started', turnId: 't4' }],
    });
    const { rerender } = render(<ChatStatus snapshot={decisionSnap} onPrefill={onPrefill} />);
    expect(screen.queryByRole('button', { name: '请某人拍板' })).toBeNull();
    expect(screen.queryByRole('group', { name: '指定最终拍板' })).toBeNull();

    const allShortSnap = chatSnapshot({
      mode: 'opinion',
      state: 'done',
      spoke: ['a', 'b', 'c'],
      steps: [
        { position: 0, agentId: 'a', intent: 'reply', length: 'short', source: 'gather', state: 'started', turnId: 't1' },
        { position: 1, agentId: 'b', intent: 'reply', length: 'short', source: 'gather', state: 'started', turnId: 't2' },
        { position: 2, agentId: 'c', intent: 'reply', length: 'short', source: 'gather', state: 'started', turnId: 't3' },
      ],
    });
    rerender(<ChatStatus snapshot={allShortSnap} onPrefill={onPrefill} />);
    expect(screen.queryByRole('button', { name: '请某人拍板' })).toBeNull();

    const gatherSnap = chatSnapshot({
      mode: 'direct',
      classification: 'gather',
      state: 'done',
      spoke: ['a', 'b', 'c'],
    });
    rerender(<ChatStatus snapshot={gatherSnap} onPrefill={onPrefill} />);
    expect(screen.queryByRole('button', { name: '请某人拍板' })).toBeNull();

    const activeSnap = chatSnapshot(
      { mode: 'opinion', state: 'open', spoke: ['a', 'b'], queue: [{ agentId: 'c', intent: 'reply', length: 'medium', source: 'schedule' }] },
      { status: 'running' },
    );
    rerender(<ChatStatus snapshot={activeSnap} onPrefill={onPrefill} />);
    expect(screen.queryByRole('button', { name: '请某人拍板' })).toBeNull();
  });

  it('upgrades quiet member mention to a clickable pill that prefills @name with a trailing space', () => {
    const api = hostApi();
    const snapshot = chatSnapshot({
      mode: 'direct',
      state: 'done',
      spoke: ['b'],
      steps: [{ position: 0, agentId: 'b', intent: 'reply', length: 'short', source: 'schedule', state: 'started', turnId: 't1' }],
    });
    render(<ChatComposerHarness snapshot={snapshot} api={api} />);

    const strip = screen.getByRole('status', { name: '这条消息由谁回应' });
    expect(strip.textContent).toContain('这条由 阿哲 回应');
    expect(strip.textContent).toContain('林舟、小雨没被安排发言');
    const pill = within(strip).getByRole('button', { name: '@林舟' });
    fireEvent.click(pill);
    expect((screen.getByRole('textbox', { name: '发消息' }) as HTMLTextAreaElement).value).toBe('@林舟 ');
    expect(api.command).not.toHaveBeenCalled();
  });

  it('disables strip pills when composer is disabled', () => {
    const onPrefill = vi.fn();
    const snapshot = chatSnapshot({ mode: 'task', state: 'limit', spoke: ['a', 'b'] });
    render(<ChatStatus snapshot={snapshot} disabled onPrefill={onPrefill} />);
    for (const button of screen.getAllByRole('button')) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });
});

describe('D179 GroupChatPlanCard, DiscussionTimeline mounting, and message role tags', () => {
  function taskSnapshot(options: {
    mode?: GroupChatRoundMode;
    roundState?: GroupChatRoundState;
    steps: GroupChatRoundStep[];
    turns?: RunSnapshot['turns'];
    messages?: RunSnapshot['messages'];
    versions?: RunSnapshot['versions'];
  }): RunSnapshot {
    return chatSnapshot(
      {
        mode: options.mode ?? 'task',
        topic: '多租户权限与审计方案',
        state: options.roundState ?? 'open',
        spoke: options.steps.filter(step => step.state === 'started').map(step => step.agentId),
        steps: options.steps,
      },
      {
        status: options.roundState === 'open' ? 'running' : 'completed',
        turns: options.turns ?? [],
        messages: options.messages ?? [],
        versions: options.versions ?? [],
      },
    );
  }

  it('does not render GroupChatPlanCard for opinion, direct, decision, or single-step task rounds', () => {
    for (const mode of ['direct', 'opinion', 'decision'] as const) {
      const { container } = render(<GroupChatPlanCard snapshot={taskSnapshot({
        mode,
        steps: [
          { position: 0, agentId: 'a', intent: 'reply', length: 'medium', source: 'schedule', state: 'started', turnId: 't1' },
          { position: 1, agentId: 'b', intent: 'reply', length: 'medium', source: 'schedule', state: 'started', turnId: 't2' },
        ],
      })} />);
      expect(container.firstChild).toBeNull();
      cleanup();
    }

    const { container } = render(<GroupChatPlanCard snapshot={taskSnapshot({
      mode: 'task',
      steps: [
        { position: 0, agentId: 'a', intent: 'claim', length: 'long', source: 'schedule', state: 'started', turnId: 't1' },
        { position: 1, agentId: 'b', intent: 'challenge', length: 'medium', source: 'schedule', state: 'dropped' },
      ],
    })} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders task topic, stage pulse, member statuses, role tags, and briefs accurately', () => {
    const snapshot = taskSnapshot({
      roundState: 'open',
      steps: [
        { position: 0, agentId: 'a', intent: 'claim', length: 'long', source: 'schedule', assignment: '设计租户隔离与角色表', state: 'started', turnId: 't1' },
        { position: 1, agentId: 'b', intent: 'challenge', length: 'medium', source: 'schedule', assignment: '审查跨租户越权风险', state: 'started', turnId: 't2' },
        { position: 2, agentId: 'c', intent: 'propose_merge', length: 'medium', source: 'schedule', assignment: '融合形成落地清单', state: 'queued' },
        { position: 3, agentId: 'a', intent: 'report', length: 'short', source: 'schedule', state: 'dropped' },
      ],
      turns: [
        { turnId: 't1', runId: 'run-chat-1', agentId: 'a', turnIndex: 0, status: 'completed', requestId: 'r1', messageId: 'm1' },
        { turnId: 't2', runId: 'run-chat-1', agentId: 'b', turnIndex: 1, status: 'running', requestId: 'r2', messageId: 'm2' },
      ],
    });
    render(<GroupChatPlanCard snapshot={snapshot} />);

    const card = screen.getByRole('region', { name: '本轮协作分工' });
    expect(card.textContent).toContain('协作分工');
    expect(card.textContent).toContain('· 多租户权限与审计方案');

    const stages = within(card).getByRole('list', { name: '协作阶段进度' });
    expect(stages.textContent).toContain('分工交付');
    expect(stages.textContent).toContain('交叉把关');
    expect(stages.textContent).toContain('进行中');
    expect(stages.textContent).toContain('融合收口');

    const stepList = within(card).getByRole('list', { name: '成员分工清单' });
    const rows = within(stepList).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain('已完成');
    expect(rows[0]!.textContent).toContain('林舟');
    expect(rows[0]!.textContent).toContain('分工交付');
    expect(rows[0]!.textContent).toContain('设计租户隔离与角色表');
    expect(rows[1]!.textContent).toContain('进行中');
    expect(rows[1]!.textContent).toContain('阿哲');
    expect(rows[1]!.textContent).toContain('质疑把关');
    expect(rows[1]!.textContent).toContain('审查跨租户越权风险');
    expect(rows[2]!.textContent).toContain('待开始');
    expect(rows[2]!.textContent).toContain('小雨');
    expect(rows[2]!.textContent).toContain('融合收敛');
    expect(rows[2]!.textContent).toContain('融合形成落地清单');
  });

  it('mounts GroupChatPlanCard before the round turns and renders role tags on task and decision messages', () => {
    const api = hostApi();
    const snapshot = taskSnapshot({
      roundState: 'done',
      steps: [
        { position: 0, agentId: 'a', intent: 'claim', length: 'long', source: 'schedule', assignment: '写隔离模型', state: 'started', turnId: 't2' },
        { position: 1, agentId: 'b', intent: 'challenge', length: 'medium', source: 'schedule', assignment: '挑越权漏洞', state: 'started', turnId: 't3' },
        { position: 2, agentId: 'c', intent: 'reply', length: 'medium', source: 'schedule', state: 'started', turnId: 't4' },
      ],
      turns: [
        { turnId: 't1', runId: 'run-chat-1', agentId: 'a', turnIndex: 0, status: 'completed', requestId: 'r1', messageId: 'm1' },
        { turnId: 't2', runId: 'run-chat-1', agentId: 'a', turnIndex: 1, status: 'completed', requestId: 'r2', messageId: 'm2' },
        { turnId: 't3', runId: 'run-chat-1', agentId: 'b', turnIndex: 2, status: 'completed', requestId: 'r3', messageId: 'm3' },
        { turnId: 't4', runId: 'run-chat-1', agentId: 'c', turnIndex: 3, status: 'completed', requestId: 'r4', messageId: 'm4' },
      ],
      messages: [
        { id: 'm1', senderName: '林舟', content: '上一轮的发言', status: 'completed' },
        { id: 'h2', senderName: '主持人', content: '设计一套多租户权限与审计方案', status: 'completed' },
        { id: 'm2', senderName: '林舟', content: '我负责租户隔离设计', status: 'completed' },
        { id: 'm3', senderName: '阿哲', content: '这里有两个越权风险', status: 'completed' },
        { id: 'm4', senderName: '小雨', content: '我补充一个背景', status: 'completed' },
      ],
      versions: [
        { messageId: 'm1', slotId: 's1', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], turnId: 't1', requestId: 'r1' },
        { messageId: 'h2', slotId: 's-host', author: 'host', versionNumber: 1, origin: 'original', active: true, affectedBy: [] },
        { messageId: 'm2', slotId: 's2', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], turnId: 't2', requestId: 'r2' },
        { messageId: 'm3', slotId: 's3', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], turnId: 't3', requestId: 'r3' },
        { messageId: 'm4', slotId: 's4', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], turnId: 't4', requestId: 'r4' },
      ],
    });

    function TimelineHarness({ snap }: { snap: RunSnapshot }) {
      const commands = useHostCommands(api, snap.runId, () => {});
      return <DiscussionTimeline snapshot={snap} commands={commands} summaries={idleSummaries} onRegenerateSummary={() => {}} />;
    }

    const { rerender } = render(<TimelineHarness snap={snapshot} />);
    const keys = [...document.querySelectorAll('.thread-item')].map(node => node.getAttribute('data-key'));
    expect(keys).toEqual(['s1', 's-host', 'group-chat-plan:round-1', 's2', 's3', 's4']);

    const msg2 = document.querySelector('[data-slot="s2"]')!;
    expect(msg2.querySelector('.msg-head')?.textContent).toContain('分工交付');
    const msg3 = document.querySelector('[data-slot="s3"]')!;
    expect(msg3.querySelector('.msg-head')?.textContent).toContain('质疑把关');
    // Ordinary reply keeps no extra role tag.
    const msg4 = document.querySelector('[data-slot="s4"]')!;
    expect(msg4.querySelectorAll('.msg-head .tag')).toHaveLength(0);

    // Queued-only round mounts right after the latest host slot before any turn lands.
    const queuedSnap = taskSnapshot({
      roundState: 'open',
      steps: [
        { position: 0, agentId: 'a', intent: 'claim', length: 'long', source: 'schedule', assignment: '写隔离模型', state: 'queued' },
        { position: 1, agentId: 'b', intent: 'challenge', length: 'medium', source: 'schedule', assignment: '挑越权漏洞', state: 'queued' },
      ],
      turns: [{ turnId: 't1', runId: 'run-chat-1', agentId: 'a', turnIndex: 0, status: 'completed', requestId: 'r1', messageId: 'm1' }],
      messages: [
        { id: 'm1', senderName: '林舟', content: '上一轮的发言', status: 'completed' },
        { id: 'h2', senderName: '主持人', content: '设计一套多租户权限与审计方案', status: 'completed' },
      ],
      versions: [
        { messageId: 'm1', slotId: 's1', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], turnId: 't1', requestId: 'r1' },
        { messageId: 'h2', slotId: 's-host', author: 'host', versionNumber: 1, origin: 'original', active: true, affectedBy: [] },
      ],
    });
    rerender(<TimelineHarness snap={queuedSnap} />);
    expect([...document.querySelectorAll('.thread-item')].map(node => node.getAttribute('data-key'))).toEqual(['s1', 's-host', 'group-chat-plan:round-1']);

    // Failed and aborted turns render clear Chinese statuses.
    const attentionSnap = taskSnapshot({
      roundState: 'stopped',
      steps: [
        { position: 0, agentId: 'a', intent: 'claim', length: 'long', source: 'schedule', state: 'started', turnId: 't2' },
        { position: 1, agentId: 'b', intent: 'challenge', length: 'medium', source: 'schedule', state: 'started', turnId: 't3' },
      ],
      turns: [
        { turnId: 't2', runId: 'run-chat-1', agentId: 'a', turnIndex: 0, status: 'failed', requestId: 'r2', messageId: 'm2' },
        { turnId: 't3', runId: 'run-chat-1', agentId: 'b', turnIndex: 1, status: 'aborted', requestId: 'r3', messageId: 'm3' },
      ],
      messages: [
        { id: 'm2', senderName: '林舟', content: '', status: 'failed' },
        { id: 'm3', senderName: '阿哲', content: '部分审查', status: 'aborted' },
      ],
      versions: [
        { messageId: 'm2', slotId: 's2', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], turnId: 't2', requestId: 'r2' },
        { messageId: 'm3', slotId: 's3', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], turnId: 't3', requestId: 'r3' },
      ],
    });
    rerender(<TimelineHarness snap={attentionSnap} />);
    const attentionCard = screen.getByRole('region', { name: '本轮协作分工' });
    expect(attentionCard.textContent).toContain('失败');
    expect(attentionCard.textContent).toContain('已停止');

    // Decision round renders accent 最终拍板 tag and no plan card.
    const decisionSnap = taskSnapshot({
      mode: 'decision',
      roundState: 'done',
      steps: [{ position: 0, agentId: 'c', intent: 'propose_merge', length: 'medium', source: 'mention', state: 'started', turnId: 't4' }],
      turns: [{ turnId: 't4', runId: 'run-chat-1', agentId: 'c', turnIndex: 0, status: 'completed', requestId: 'r4', messageId: 'm4' }],
      messages: [{ id: 'm4', senderName: '小雨', content: '最终结论：先做手机号验证码登录。', status: 'completed' }],
      versions: [{ messageId: 'm4', slotId: 's4', author: 'agent', versionNumber: 1, origin: 'original', active: true, affectedBy: [], turnId: 't4', requestId: 'r4' }],
    });
    rerender(<TimelineHarness snap={decisionSnap} />);
    expect(screen.queryByRole('region', { name: '本轮协作分工' })).toBeNull();
    const decisionTag = document.querySelector('[data-slot="s4"] .msg-head .tag.is-accent');
    expect(decisionTag?.textContent).toBe('最终拍板');
  });
});
