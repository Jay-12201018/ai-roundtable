import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/renderer/App';
import { ArtifactReader, type ArtifactCommands } from '../../../src/renderer/features/artifacts';
import type { HostCommands } from '../../../src/renderer/features/host/useHostCommands';
import type { AgentConfiguration, ProviderReadiness, ProviderSummary, RoomConfiguration } from '../../../src/shared/contracts/configuration';
import type { ArtifactKind, ArtifactSummary, ArtifactVersion, ArtifactVersionDetail } from '../../../src/shared/schemas/artifact';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { text, validDocuments } from '../artifacts/fixtures';
import { agent, props as roomProps, room, timestamp } from '../rendererRooms/fixtures';
import { bridge, snapshot as runFixtureSnapshot, time } from '../rendererSubscriptions/fixtures';

const version = (overrides: Partial<ArtifactVersion> = {}): ArtifactVersion => ({
  versionId: 'v1',
  artifactId: 'art-1',
  number: 1,
  origin: 'generate',
  status: 'valid',
  agentId: 'a1',
  request: { requestId: 'req-1', status: 'completed', finishReason: 'stop' },
  issues: [],
  outputChars: 120,
  firstNumber: 1,
  lastNumber: 3,
  affectedNumbers: [],
  createdAt: time,
  updatedAt: time,
  ...overrides,
});

const summary = (kind: ArtifactKind, versions: ArtifactVersion[]): ArtifactSummary => ({
  artifactId: 'art-1',
  runId: 'run-done',
  roomId: 'p1',
  kind,
  createdAt: time,
  versions,
});

const detail = (kind: ArtifactKind, v: ArtifactVersion, raw: string, content?: unknown): ArtifactVersionDetail => ({
  runId: 'run-done',
  artifactId: 'art-1',
  kind,
  version: v,
  rawOutput: raw,
  ...(content ? { content: { kind, data: content } as ArtifactVersionDetail['content'] } : {}),
  sources: [1, 2, 3].map(number => ({ messageId: `m${number}`, slotId: `s${number}`, number, speaker: `成员 ${number}`, active: true })),
});

function makeCommands(details: Record<string, ArtifactVersionDetail>, extra: Partial<ArtifactCommands> = {}): ArtifactCommands {
  return {
    available: true,
    artifacts: [],
    loadFailed: false,
    reload: vi.fn(async () => {}),
    preview: vi.fn(),
    generate: vi.fn(),
    edit: vi.fn(),
    getVersion: vi.fn(async (id: string) => details[id]),
    copy: vi.fn(async () => {}),
    save: vi.fn(async () => {}),
    pending: undefined,
    error: undefined,
    notice: undefined,
    ...extra,
  } as unknown as ArtifactCommands;
}

const host = { send: vi.fn(async () => true), pending: undefined } as unknown as HostCommands;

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

const memberList = (roomId = 'p1'): AgentConfiguration[] => [
  { ...agent('a1', '林舟'), roomId, roleTemplateId: '产品', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 },
  { ...agent('a2', '阿哲'), roomId, roleTemplateId: '工程', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 1 },
];

function setupAppWithArtifact() {
  const fake = bridge();
  const rooms = roomProps().api;
  const projectRoom: RoomConfiguration = room('p1', '跑腿项目');
  vi.mocked(rooms.listRooms).mockResolvedValue([projectRoom]);
  vi.mocked(rooms.getRoomConfiguration).mockResolvedValue(projectRoom);
  vi.mocked(rooms.listStandalone).mockResolvedValue([]);
  vi.mocked(rooms.listAgentConfigurations).mockImplementation(async ({ roomId }) => memberList(roomId));

  const base = runFixtureSnapshot('run-done', 5, '林舟先确认核心下单路径。');
  const completedSnapshot: RunSnapshot = {
    ...base,
    roomId: 'p1',
    status: 'completed',
    currentTurnId: undefined,
    activeAgentId: undefined,
    turns: base.turns.map(turn => ({ ...turn, status: 'completed' })),
    messages: base.messages.map(message => ({ ...message, senderName: '林舟', status: 'completed' })),
    versions: [{
      messageId: 'run-done-message',
      slotId: 'slot-1',
      turnId: 'run-done-turn',
      author: 'agent',
      versionNumber: 1,
      origin: 'original',
      active: true,
      requestId: 'run-done-request',
      affectedBy: [],
    }],
    execution: {
      ...base.execution!,
      task: '校园跑腿试点讨论',
      membersSnapshot: [{ agentId: 'a1', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 }],
      nextTurnIndex: 1,
      elapsedExecutionMs: 100,
      finishedAt: timestamp,
    },
  };
  vi.mocked(fake.api.run.subscribe).mockResolvedValue({
    snapshot: completedSnapshot,
    events: [],
    nextCursor: completedSnapshot.sequence,
    resyncRequired: false,
  });

  const prdV1 = version({ title: String(validDocuments.prd.title) });
  const prdSummary = summary('prd', [prdV1]);
  const prdDetail = detail('prd', prdV1, text(validDocuments.prd), validDocuments.prd);

  window.roundtable = {
    ...fake.api,
    rooms,
    host: { command: vi.fn() },
    summary: { preview: vi.fn(), generate: vi.fn(), confirm: vi.fn(), revoke: vi.fn() },
    usage: { getReport: vi.fn(async () => { throw new Error('no usage'); }), exportCsv: vi.fn() },
    artifact: {
      list: vi.fn(async () => ({ runId: 'run-done', artifacts: [prdSummary] })),
      listProject: vi.fn(async () => ({ projectRoomId: 'p1', artifacts: [] })),
      preview: vi.fn(),
      generate: vi.fn(),
      edit: vi.fn(),
      getVersion: vi.fn(async () => prdDetail),
      export: vi.fn(),
    },
    settings: {
      listProviderSummaries: vi.fn(async () => [service]),
      listModelReadiness: vi.fn(async () => readiness),
      getKeyStorageStatus: vi.fn(),
      refreshModels: vi.fn(async () => ({ providerId: 'ds', outcome: 'skipped' })),
    },
  } as unknown as typeof window.roundtable;
  localStorage.setItem('roundtable.runId', 'run-done');
  return fake;
}

describe('任务 6B：右侧并排产物工作台与原地依据定位', () => {
  const originalWidth = window.innerWidth;
  const originalCSS = globalThis.CSS;

  beforeEach(() => {
    localStorage.clear();
    window.innerWidth = 1280;
    if (!globalThis.CSS?.escape) {
      globalThis.CSS = { ...(globalThis.CSS ?? {}), escape: (value: string) => value } as typeof CSS;
    }
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.innerWidth = originalWidth;
    globalThis.CSS = originalCSS;
  });

  it('renders ArtifactReader as a three-part side pane in pane mode and switches cleanly with modal mode', async () => {
    const v = version();
    const c = makeCommands({ v1: detail('prd', v, text(validDocuments.prd), validDocuments.prd) });
    const onToggleExpand = vi.fn();
    const onClose = vi.fn();
    const onReveal = vi.fn();

    const { rerender } = render(
      <ArtifactReader
        snapshot={runFixtureSnapshot('run-done', 3, 'ok')}
        artifact={summary('prd', [v])}
        commands={c}
        host={host}
        presentation="pane"
        expanded={false}
        onToggleExpand={onToggleExpand}
        onClose={onClose}
        onRegenerate={() => {}}
        onReveal={onReveal}
      />,
    );

    const pane = await screen.findByRole('complementary', { name: '需求文档（PRD） · 第 1 版' });
    expect(pane.tagName).toBe('ASIDE');
    expect(pane.classList.contains('artifact-reader')).toBe(true);
    expect(pane.classList.contains('artifact-pane')).toBe(true);
    expect(pane.querySelector('.art-pane-head')).not.toBeNull();
    expect(pane.querySelector('.art-pane-body')).not.toBeNull();
    expect(pane.querySelector('.art-pane-foot')).not.toBeNull();
    expect(document.querySelector('dialog.artifact-reader')).toBeNull();

    await screen.findByText('校园跑腿平台');
    fireEvent.click(screen.getByRole('button', { name: '放大查看' }));
    expect(onToggleExpand).toHaveBeenCalledTimes(1);

    rerender(
      <ArtifactReader
        snapshot={runFixtureSnapshot('run-done', 3, 'ok')}
        artifact={summary('prd', [v])}
        commands={c}
        host={host}
        presentation="modal"
        expanded
        onToggleExpand={onToggleExpand}
        onClose={onClose}
        onRegenerate={() => {}}
        onReveal={onReveal}
      />,
    );

    expect(document.querySelector('aside.artifact-pane')).toBeNull();
    const modal = document.querySelector('dialog.artifact-reader');
    expect(modal).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '回到分栏' }));
    expect(onToggleExpand).toHaveBeenCalledTimes(2);

    rerender(
      <ArtifactReader
        snapshot={runFixtureSnapshot('run-done', 3, 'ok')}
        artifact={summary('prd', [v])}
        commands={c}
        host={host}
        presentation="modal"
        onClose={onClose}
        onRegenerate={() => {}}
        onReveal={onReveal}
      />,
    );
    expect(screen.queryByRole('button', { name: '回到分栏' })).toBeNull();
    expect(screen.queryByRole('button', { name: '放大查看' })).toBeNull();
  });

  it('closes pane on Escape only when focus is inside .artifact-pane and neither editing nor save menu is open', async () => {
    const v = version();
    const c = makeCommands({ v1: detail('prd', v, text(validDocuments.prd), validDocuments.prd) });
    const onClose = vi.fn();

    render(
      <div>
        <input aria-label="左侧输入" />
        <ArtifactReader
          snapshot={runFixtureSnapshot('run-done', 3, 'ok')}
          artifact={summary('prd', [v])}
          commands={c}
          host={host}
          presentation="pane"
          onClose={onClose}
          onRegenerate={() => {}}
          onReveal={() => {}}
        />
      </div>,
    );

    await screen.findByText('校园跑腿平台');

    // Escape outside .artifact-pane (e.g. left-side composer) does not close the pane.
    const outsideInput = screen.getByLabelText('左侧输入');
    outsideInput.focus();
    fireEvent.keyDown(outsideInput, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // Opening save menu inside .artifact-pane: Escape dismisses the save menu without closing the pane.
    const saveBtn = screen.getByRole('button', { name: '另存为…' });
    saveBtn.focus();
    fireEvent.click(saveBtn);
    expect(screen.getByRole('group', { name: '另存为' })).toBeTruthy();
    fireEvent.keyDown(saveBtn, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: '另存为' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Editing JSON inside .artifact-pane: Escape does not close the pane.
    const editBtn = screen.getByRole('button', { name: '修改…' });
    fireEvent.click(editBtn);
    const jsonArea = await screen.findByLabelText('产物 JSON');
    jsonArea.focus();
    fireEvent.keyDown(jsonArea, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '取消修改' }));

    // Normal focus inside .artifact-pane: Escape closes the pane.
    const closeBtn = screen.getByRole('button', { name: '关闭' });
    closeBtn.focus();
    fireEvent.keyDown(closeBtn, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens split pane in App on wide screens, preserves pane on citation reveal, and restores 本场信息 on close', async () => {
    setupAppWithArtifact();
    render(<App />);

    await screen.findByText('林舟先确认核心下单路径。');
    // D187: right-hand 本场信息 defaults to collapsed on wide screens; pin it open first.
    expect(document.querySelector('.run-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '本场信息' }));
    expect(document.querySelector('.run-panel')).not.toBeNull();

    // Open artifacts tab and open PRD -> renders side pane and temporarily yields 本场信息.
    fireEvent.click(screen.getByRole('tab', { name: /^产物/u }));
    fireEvent.click(await screen.findByRole('button', { name: /打开需求文档/u }));

    const pane = await screen.findByRole('complementary', { name: '需求文档（PRD） · 第 1 版' });
    expect(pane.closest('.app-artifact')).not.toBeNull();
    expect(document.querySelector('dialog.artifact-reader')).toBeNull();
    expect(document.querySelector('.run-panel')).toBeNull();

    await screen.findByText('校园跑腿平台');

    // Clicking a source citation reveals the timeline message while keeping the split pane open!
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 条' })[0]);
    expect(document.querySelector('aside.artifact-pane')).not.toBeNull();
    expect(document.querySelector('.thread-item.is-revealed')).not.toBeNull();

    // Expanding switches to modal while preserving reader state; returning restores split pane.
    fireEvent.click(screen.getByRole('button', { name: '放大查看' }));
    expect(document.querySelector('aside.artifact-pane')).toBeNull();
    expect(document.querySelector('dialog.artifact-reader')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '回到分栏' }));
    expect(document.querySelector('dialog.artifact-reader')).toBeNull();
    expect(document.querySelector('aside.artifact-pane')).not.toBeNull();

    // Closing the split pane restores the user's pinned 本场信息 panel.
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(document.querySelector('aside.artifact-pane')).toBeNull());
    expect(document.querySelector('.run-panel')).not.toBeNull();

    // Reopen, click topbar 本场信息 button to switch back from artifact pane.
    fireEvent.click(screen.getByRole('tab', { name: /^产物/u }));
    fireEvent.click(await screen.findByRole('button', { name: /打开需求文档/u }));
    await screen.findByRole('complementary', { name: '需求文档（PRD） · 第 1 版' });
    fireEvent.click(screen.getByRole('button', { name: '本场信息' }));
    await waitFor(() => expect(document.querySelector('aside.artifact-pane')).toBeNull());
    expect(document.querySelector('.run-panel')).not.toBeNull();
  });

  it('automatically degrades to modal on narrow (<1024px) viewports and closes modal on citation reveal', async () => {
    window.innerWidth = 800;
    setupAppWithArtifact();
    render(<App />);

    await screen.findByText('林舟先确认核心下单路径。');
    fireEvent.click(screen.getByRole('button', { name: '本场信息' }));
    fireEvent.click(screen.getByRole('tab', { name: /^产物/u }));
    fireEvent.click(await screen.findByRole('button', { name: /打开需求文档/u }));

    await screen.findByText('校园跑腿平台');
    expect(document.querySelector('aside.artifact-pane')).toBeNull();
    expect(document.querySelector('dialog.artifact-reader')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '回到分栏' })).toBeNull();

    // In modal mode, clicking a citation closes the modal so the revealed message is visible.
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 条' })[0]);
    await waitFor(() => expect(document.querySelector('dialog.artifact-reader')).toBeNull());
    expect(document.querySelector('.thread-item.is-revealed')).not.toBeNull();
  });

  it('yields inline sidebar on 1024px medium layout while keeping split pane active and preserves reader tab across expand/restore', async () => {
    window.innerWidth = 1024;
    setupAppWithArtifact();
    render(<App />);

    await screen.findByText('林舟先确认核心下单路径。');
    expect(document.querySelector('.app-side')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '打开导航' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '本场信息' }));
    fireEvent.click(screen.getByRole('tab', { name: /^产物/u }));
    fireEvent.click(await screen.findByRole('button', { name: /打开需求文档/u }));

    await screen.findByRole('complementary', { name: '需求文档（PRD） · 第 1 版' });
    // Sidebar yields to drawer trigger on 1024px medium so timeline & artifact split never crowd.
    expect(document.querySelector('.app-side')).toBeNull();
    expect(screen.getByRole('button', { name: '打开导航' })).toBeTruthy();

    // Pressing Escape inside left-hand composer leaves the split artifact pane open.
    const composerInput = document.querySelector('.dock textarea') as HTMLTextAreaElement;
    expect(composerInput).not.toBeNull();
    composerInput.focus();
    fireEvent.keyDown(composerInput, { key: 'Escape' });
    expect(document.querySelector('aside.artifact-pane')).not.toBeNull();

    // Switching to 依据 tab is preserved across 放大查看 -> 回到分栏 without unmounting reader.
    await screen.findByText('校园跑腿平台');
    fireEvent.click(screen.getByRole('tab', { name: /依据/u }));
    expect(screen.getByRole('tabpanel', { name: /依据/u })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '放大查看' }));
    expect(document.querySelector('dialog.artifact-reader')).not.toBeNull();
    expect(screen.getByRole('tab', { name: /依据/u }).getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '回到分栏' }));
    expect(document.querySelector('aside.artifact-pane')).not.toBeNull();
    expect(screen.getByRole('tab', { name: /依据/u }).getAttribute('aria-selected')).toBe('true');

    // Closing the split pane restores the inline sidebar on 1024px medium.
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(document.querySelector('aside.artifact-pane')).toBeNull());
    expect(document.querySelector('.app-side')).not.toBeNull();
  });
});
