import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactReader, type ArtifactCommands } from '../../../src/renderer/features/artifacts';
import type { HostCommands } from '../../../src/renderer/features/host/useHostCommands';
import type { CodeExportApiContract } from '../../../src/shared/contracts/app';
import type { ArtifactKind, ArtifactSummary, ArtifactVersion, ArtifactVersionDetail } from '../../../src/shared/schemas/artifact';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { text, validDocuments } from '../artifacts/fixtures';
import { time } from '../rendererSubscriptions/fixtures';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const snapshot: RunSnapshot = {
  runId: 'run',
  roomId: 'room',
  status: 'completed',
  sequence: 3,
  workflowSnapshot: {},
  updatedAt: time,
  turns: [],
  messages: [],
};

const makeVersion = (overrides: Partial<ArtifactVersion> = {}): ArtifactVersion => ({
  versionId: 'v1',
  artifactId: 'art',
  number: 1,
  origin: 'generate',
  status: 'valid',
  agentId: 'a',
  request: { requestId: 'r1', status: 'completed', finishReason: 'stop' },
  issues: [],
  outputChars: 42,
  firstNumber: 1,
  lastNumber: 3,
  affectedNumbers: [],
  createdAt: time,
  updatedAt: time,
  ...overrides,
});

const makeSummary = (kind: ArtifactKind, versions: ArtifactVersion[]): ArtifactSummary => ({
  artifactId: 'art',
  runId: 'run',
  roomId: 'room',
  kind,
  createdAt: time,
  versions,
});

const makeDetail = (kind: ArtifactKind, v: ArtifactVersion, raw: string, content?: unknown): ArtifactVersionDetail => ({
  runId: 'run',
  artifactId: 'art',
  kind,
  version: v,
  rawOutput: raw,
  ...(content ? { content: { kind, data: content } as ArtifactVersionDetail['content'] } : {}),
  sources: [1, 2, 3].map(number => ({ messageId: `m${number}`, slotId: `s${number}`, number, speaker: `成员 ${number}`, active: true })),
});

const makeCommands = (details: Record<string, ArtifactVersionDetail>, codeExport?: CodeExportApiContract): ArtifactCommands => ({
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
  codeExport,
} as unknown as ArtifactCommands);

const host = { send: vi.fn(async () => true), pending: undefined } as unknown as HostCommands;

describe('D195 10B artifact topbar & compact single-row footer contract', () => {
  it('keeps only expand + close in pane header and groups compact MD / JSON / 另存为… buttons in footer capsule', async () => {
    const v = makeVersion();
    const commands = makeCommands({ v1: makeDetail('prd', v, text(validDocuments.prd), validDocuments.prd) });
    render(
      <ArtifactReader
        snapshot={snapshot}
        artifact={makeSummary('prd', [v])}
        commands={commands}
        host={host}
        presentation="pane"
        expanded={false}
        onToggleExpand={() => {}}
        onClose={() => {}}
        onRegenerate={() => {}}
        onChoose={() => {}}
        onReveal={() => {}}
      />,
    );

    const pane = await screen.findByRole('complementary', { name: '需求文档（PRD） · 第 1 版' });
    await screen.findByText('校园跑腿平台');

    const headActions = pane.querySelector('.art-pane-actions')!;
    const headButtons = within(headActions as HTMLElement).getAllByRole('button');
    expect(headButtons.map(btn => btn.getAttribute('aria-label'))).toEqual(['放大查看', '关闭']);

    const foot = pane.querySelector('.art-pane-foot') as HTMLElement;
    const manageGroup = foot.querySelector('.art-foot-group.is-manage') as HTMLElement;
    expect(within(manageGroup).getAllByRole('button').map(btn => btn.textContent?.trim())).toEqual(['重新生成', '换人…', '修改…']);

    const seg = foot.querySelector('.art-foot-group.is-export .art-export-seg') as HTMLElement;
    const mdBtn = within(seg).getByRole('button', { name: '复制 Markdown' });
    const jsonBtn = within(seg).getByRole('button', { name: '复制 JSON' });
    const saveBtn = within(seg).getByRole('button', { name: '另存为…' });
    expect(mdBtn.textContent?.trim()).toBe('MD');
    expect(mdBtn.getAttribute('title')).toBe('复制 Markdown');
    expect(jsonBtn.textContent?.trim()).toBe('JSON');
    expect(jsonBtn.getAttribute('title')).toBe('复制 JSON');

    fireEvent.click(mdBtn);
    expect(commands.copy).toHaveBeenCalledWith('v1', 'markdown');
    fireEvent.click(jsonBtn);
    expect(commands.copy).toHaveBeenCalledWith('v1', 'json');

    fireEvent.click(saveBtn);
    const saveMenu = within(seg).getByRole('group', { name: '另存为' });
    expect(within(saveMenu).getByRole('button', { name: 'Markdown 文件（.md）' })).toBeTruthy();
    expect(within(saveMenu).getByRole('button', { name: 'JSON 文件（.json）' })).toBeTruthy();
  });

  it('keeps 写入文件夹… with danger class outside segmented capsule for code artifacts and omits 另存为…', async () => {
    const v = makeVersion();
    const fakeCodeExport: CodeExportApiContract = {
      chooseRoot: vi.fn(),
      preview: vi.fn(),
      write: vi.fn(),
    };
    const commands = makeCommands({ v1: makeDetail('code', v, text(validDocuments.code), validDocuments.code) }, fakeCodeExport);
    render(
      <ArtifactReader
        snapshot={snapshot}
        artifact={makeSummary('code', [v])}
        commands={commands}
        host={host}
        presentation="pane"
        onClose={() => {}}
        onRegenerate={() => {}}
        onChoose={() => {}}
        onReveal={() => {}}
      />,
    );

    const pane = await screen.findByRole('complementary', { name: '代码候选 · 第 1 版' });
    await screen.findByText('src/order/validate.ts');

    const foot = pane.querySelector('.art-pane-foot') as HTMLElement;
    const writeBtn = within(foot).getByRole('button', { name: '写入文件夹…' });
    expect(writeBtn.className).toContain('is-danger');
    expect(writeBtn.closest('.art-export-seg')).toBeNull();
    expect(within(foot).queryByRole('button', { name: '另存为…' })).toBeNull();
    expect(within(foot).getByRole('button', { name: '复制 Markdown' })).toBeTruthy();
    expect(within(foot).getByRole('button', { name: '复制 JSON' })).toBeTruthy();
  });

  it.each(['invalid', 'failed', 'empty'] as const)('omits all export buttons when version status is %s', async status => {
    const v = makeVersion({
      status,
      ...(status === 'failed' ? { request: { requestId: 'r1', status: 'failed', errorCode: 'network_error' } } : {}),
      ...(status === 'invalid' ? { issues: [{ path: 'summary', label: '概要', message: '应该是文本', line: 1 }] } : {}),
      ...(status === 'empty' ? { emptyReason: '暂无可整理内容。' } : {}),
    });
    const commands = makeCommands({ v1: makeDetail('prd', v, '{}') });
    render(
      <ArtifactReader
        snapshot={snapshot}
        artifact={makeSummary('prd', [v])}
        commands={commands}
        host={host}
        presentation="pane"
        onClose={() => {}}
        onRegenerate={() => {}}
        onChoose={() => {}}
        onReveal={() => {}}
      />,
    );

    const pane = await screen.findByRole('complementary', { name: '需求文档（PRD） · 第 1 版' });
    for (const name of ['复制 Markdown', '复制 JSON', '另存为…', '写入文件夹…']) {
      expect(within(pane).queryByRole('button', { name })).toBeNull();
    }
  });
});
