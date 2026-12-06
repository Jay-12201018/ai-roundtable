import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentMessage } from '../../../src/renderer/features/timeline/MessageItem';
import { ReasoningBlock } from '../../../src/renderer/features/timeline/ReasoningBlock';
import type { HostCommands } from '../../../src/renderer/features/host/useHostCommands';
import type { TimelineSlot } from '../../../src/renderer/features/host/model';
import type { RunSnapshot } from '../../../src/shared/types/run';

afterEach(() => { cleanup(); vi.useRealTimers(); });

const now = '2026-12-06T08:00:00.000Z';

const idleCommands: HostCommands = {
  available: true,
  pending: undefined,
  error: undefined,
  notice: undefined,
  report: () => {},
  request: vi.fn(async () => ({ ok: true as const, duplicate: false })),
  send: vi.fn(async () => true),
};

function makeSnapshotAndSlot(options: {
  messageId?: string;
  content?: string;
  reasoning?: string;
  status?: 'streaming' | 'completed' | 'aborted' | 'failed';
  groupChat?: boolean;
  versions?: Array<{ id: string; content: string; reasoning?: string; status?: 'streaming' | 'completed' | 'aborted'; active: boolean }>;
}): { snapshot: RunSnapshot; slot: TimelineSlot } {
  const versionItems = options.versions ?? [{
    id: options.messageId ?? 'm1',
    content: options.content ?? '',
    reasoning: options.reasoning,
    status: options.status ?? 'completed',
    active: true,
  }];

  const messages = versionItems.map(v => ({
    id: v.id,
    senderName: '起草者',
    content: v.content,
    status: v.status ?? 'completed',
    ...(v.reasoning !== undefined ? { reasoning: v.reasoning } : {}),
  }));

  const versions = versionItems.map((v, i) => ({
    messageId: v.id,
    slotId: 't1',
    turnId: 't1',
    author: 'agent' as const,
    versionNumber: i + 1,
    origin: i === 0 ? ('original' as const) : ('regenerate' as const),
    active: v.active,
    requestId: `req-${i + 1}`,
    affectedBy: [] as string[],
    message: messages[i]!,
  }));

  const active = versions.find(v => v.active) ?? versions[0]!;
  const isStreaming = active.message.status === 'streaming';

  const snapshot: RunSnapshot = {
    runId: 'run-1',
    roomId: 'room-1',
    status: isStreaming ? 'running' : 'completed',
    sequence: 5,
    workflowSnapshot: options.groupChat ? { templateId: 'group-chat', version: 1 } : {},
    updatedAt: now,
    ...(isStreaming ? { currentTurnId: 't1', activeAgentId: 'a1' } : {}),
    turns: [{
      turnId: 't1',
      runId: 'run-1',
      agentId: 'a1',
      turnIndex: 0,
      status: isStreaming ? 'running' : 'completed',
      requestId: active.requestId,
      messageId: active.messageId,
      outputText: active.message.content,
    }],
    messages,
    attempts: versions.map((v, i) => ({
      requestId: v.requestId,
      runId: 'run-1',
      turnId: 't1',
      messageId: v.messageId,
      attemptIndex: i,
      status: v.message.status === 'streaming' ? ('running' as const) : ('completed' as const),
      createdAt: now,
      startedAt: now,
      finishedAt: v.message.status === 'streaming' ? null : now,
      updatedAt: now,
    })),
    versions: versions.map(({ message: _m, ...v }) => v),
    execution: {
      task: '测试任务',
      membersSnapshot: [{ agentId: 'a1', displayName: '起草者', roleTemplateId: '起草', systemPrompt: '', providerId: null, modelId: 'mock', displayOrder: 0 }],
      nextTurnIndex: 1,
      elapsedExecutionMs: 1000,
      mode: 'automatic',
      maxTurns: 3,
      maxDurationMs: 60_000,
      outputTokenLimit: 8192,
      currentTurnId: isStreaming ? 't1' : null,
      currentAgentId: isStreaming ? 'a1' : null,
      startedAt: now,
      finishedAt: isStreaming ? null : now,
      createdAt: now,
      updatedAt: now,
    },
    ...(options.groupChat ? { groupChat: { scheduleRequestIds: [] } } : {}),
  };

  return {
    snapshot,
    slot: {
      slotId: 't1',
      turnId: 't1',
      author: 'agent',
      number: 1,
      versions,
      active,
    },
  };
}

describe('D181 ReasoningBlock and AgentMessage reasoning UI', () => {
  it('renders nothing when reasoning is absent or whitespace only', () => {
    const { container, rerender } = render(
      <ReasoningBlock messageId="m1" reasoning="" streaming={true} hasContent={false} />,
    );
    expect(container.firstChild).toBeNull();

    rerender(<ReasoningBlock messageId="m1" reasoning={'  \n\t '} streaming={false} hasContent={true} />);
    expect(container.firstChild).toBeNull();

    const { snapshot, slot } = makeSnapshotAndSlot({ content: '普通无思考回复', status: 'completed' });
    const view = render(<AgentMessage slot={slot} snapshot={snapshot} commands={idleCommands} />);
    expect(view.container.querySelector('[data-reasoning-block]')).toBeNull();
  });

  it('auto-expands during live thinking without duplicating typing placeholder, then auto-collapses when content arrives', () => {
    vi.useFakeTimers({ now: new Date('2026-12-06T08:00:05.000Z') });
    const live = makeSnapshotAndSlot({
      content: '',
      reasoning: '先对比结构方案与边界条件。',
      status: 'streaming',
    });

    const { rerender } = render(<AgentMessage slot={live.slot} snapshot={live.snapshot} commands={idleCommands} />);
    const toggle = screen.getByRole('button', { name: /正在思考…/u });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toContain('已等待 5 秒');
    expect(toggle.textContent).toContain('约 13 字');
    const region = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(region.hidden).toBe(false);
    expect(region.textContent).toBe('先对比结构方案与边界条件。');
    // No duplicate waiting/typing line below the expanded reasoning block.
    expect(document.querySelector('.typing-line')).toBeNull();
    expect(document.body.textContent).not.toContain('正在思考或生成，还没有输出文字');

    // First prose token arrives: auto-collapses gently and hides prose body from DOM while collapsed.
    const withText = makeSnapshotAndSlot({
      content: '这是正式答复。',
      reasoning: '先对比结构方案与边界条件。',
      status: 'streaming',
    });
    rerender(<AgentMessage slot={withText.slot} snapshot={withText.snapshot} commands={idleCommands} />);
    const collapsedToggle = screen.getByRole('button', { name: /思考过程/u });
    expect(collapsedToggle.getAttribute('aria-expanded')).toBe('false');
    expect(collapsedToggle.textContent).toContain('约 13 字');
    expect(document.getElementById(collapsedToggle.getAttribute('aria-controls')!)!.hidden).toBe(true);
    expect(document.body.textContent).toContain('这是正式答复。');
  });

  it('respects manual expand/collapse toggles across streaming updates', () => {
    const initial = makeSnapshotAndSlot({
      content: '',
      reasoning: '第一段思考',
      status: 'streaming',
    });
    const { rerender } = render(<AgentMessage slot={initial.slot} snapshot={initial.snapshot} commands={idleCommands} />);

    // User manually collapses while still thinking.
    const toggle = screen.getByRole('button', { name: /正在思考…/u });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    // More reasoning arrives: stays collapsed instead of bouncing back open.
    const moreReasoning = makeSnapshotAndSlot({
      content: '',
      reasoning: '第一段思考，第二段思考',
      status: 'streaming',
    });
    rerender(<AgentMessage slot={moreReasoning.slot} snapshot={moreReasoning.snapshot} commands={idleCommands} />);
    expect(screen.getByRole('button', { name: /正在思考…/u }).getAttribute('aria-expanded')).toBe('false');

    // User manually expands after completion; subsequent updates keep it expanded.
    const done = makeSnapshotAndSlot({
      content: '正文结论',
      reasoning: '第一段思考，第二段思考',
      status: 'completed',
    });
    rerender(<AgentMessage slot={done.slot} snapshot={done.snapshot} commands={idleCommands} />);
    fireEvent.click(screen.getByRole('button', { name: /^思考过程/u }));
    expect(screen.getByRole('button', { name: /^思考过程/u }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: '复制思考过程' })).toBeTruthy();

    rerender(<AgentMessage slot={done.slot} snapshot={{ ...done.snapshot, sequence: 99 }} commands={idleCommands} />);
    expect(screen.getByRole('button', { name: /^思考过程/u }).getAttribute('aria-expanded')).toBe('true');
  });

  it('labels stopped/empty-output reasoning honestly and resets state when switching message versions', () => {
    const multiVersion = makeSnapshotAndSlot({
      versions: [
        { id: 'm-v1', content: '', reasoning: '旧版本卡在第一步的思考', status: 'aborted', active: false },
        { id: 'm-v2', content: '新版本正文', reasoning: '新版本完整的思考过程', status: 'completed', active: true },
      ],
    });
    render(<AgentMessage slot={multiVersion.slot} snapshot={multiVersion.snapshot} commands={idleCommands} />);

    // Expand v2 first.
    const v2Toggle = screen.getByRole('button', { name: /思考过程/u });
    expect(v2Toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(v2Toggle);
    expect(v2Toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(v2Toggle.getAttribute('aria-controls')!)!.textContent).toBe('新版本完整的思考过程');

    // Switch to v1: should show v1's own reasoning and reset collapsed state, plus show "(未输出正文)" label.
    fireEvent.click(screen.getByRole('button', { name: '查看上一个版本' }));
    const v1Toggle = screen.getByRole('button', { name: /思考过程（未输出正文）/u });
    expect(v1Toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(v1Toggle);
    expect(document.getElementById(v1Toggle.getAttribute('aria-controls')!)!.textContent).toBe('旧版本卡在第一步的思考');
  });
});
