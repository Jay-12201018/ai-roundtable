import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectDocumentsSection } from '../../../src/renderer/features/attachments/ProjectDocumentsSection';
import { ProjectDocRefBar } from '../../../src/renderer/features/attachments/ProjectDocRefBar';
import { RunPanel } from '../../../src/renderer/features/runPanel/RunPanel';
import { HostMessage } from '../../../src/renderer/features/timeline/MessageItem';
import type { AttachmentApiContract } from '../../../src/shared/contracts/app';
import { ContractError } from '../../../src/shared/contracts/errors';
import type { ProjectDocument } from '../../../src/shared/schemas/document';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { timelineSlots, useHostCommands } from '../../../src/renderer/features/host';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const makeProjectDoc = (index: number, overrides: Partial<ProjectDocument> = {}): ProjectDocument => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  projectDocumentId: `00000000-0000-4000-9000-${String(index).padStart(12, '0')}`,
  projectRoomId: '00000000-0000-4000-7000-000000000001',
  fileName: `doc-${index}.md`,
  kind: 'markdown',
  byteCount: 256,
  charCount: 120,
  estimatedTokens: 600,
  truncated: false,
  enabled: true,
  createdAt: '2026-12-07T00:00:00.000Z',
  updatedAt: '2026-12-07T00:00:00.000Z',
  ...overrides,
});

const makeFile = (name: string, type = 'text/markdown') => {
  const f = new File([new Uint8Array(12)], name, { type });
  Object.defineProperty(f, 'arrayBuffer', { value: async () => new ArrayBuffer(12) });
  return f;
};

describe('ProjectDocumentsSection, ProjectDocRefBar & RunPanel docs (D184)', () => {
  it('lists, uploads, previews, toggles enabled switch, enforces quota/archived readonly, and confirms deletion', async () => {
    let items: ProjectDocument[] = [makeProjectDoc(1, { fileName: 'readme.md' })];
    const onChanged = vi.fn();

    const api: AttachmentApiContract = {
      addImage: vi.fn(),
      listProjectDocuments: vi.fn(async () => items),
      addProjectDocument: vi.fn(async ({ name }) => {
        if (name === 'overflow.txt') throw new ContractError('invalid_input', 'projectDocumentIds');
        const created = makeProjectDoc(2, { fileName: name, kind: name.endsWith('.pdf') ? 'pdf' : 'markdown', pageCount: name.endsWith('.pdf') ? 4 : undefined });
        items = [...items, created];
        return created;
      }),
      setProjectDocumentEnabled: vi.fn(async ({ projectDocumentId, enabled }) => {
        items = items.map(item => item.projectDocumentId === projectDocumentId ? { ...item, enabled } : item);
        return items.find(item => item.projectDocumentId === projectDocumentId)!;
      }),
      deleteProjectDocument: vi.fn(async ({ projectDocumentId }) => {
        items = items.filter(item => item.projectDocumentId !== projectDocumentId);
      }),
      getDocumentContent: vi.fn(async ({ documentId }) => ({
        ...items.find(i => i.id === documentId)!,
        contentText: '# 提取正文预览\n真实可读内容',
      })),
    };

    const { rerender } = render(
      <ProjectDocumentsSection api={api} projectRoomId="00000000-0000-4000-7000-000000000001" onChanged={onChanged} />,
    );

    await waitFor(() => expect(screen.getByText('readme.md')).toBeTruthy());
    expect(screen.getByText(/已启用 1 \/ 共 1 份/)).toBeTruthy();

    // Preview on click.
    fireEvent.click(screen.getByRole('button', { name: 'readme.md' }));
    await waitFor(() => expect(screen.getByText(/真实可读内容/)).toBeTruthy());
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' }).at(-1)!);

    // Upload a PDF via hidden file input + hit quota error cleanly.
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [makeFile('spec.pdf', 'application/pdf')] } }); });
    await waitFor(() => expect(screen.getByText('spec.pdf')).toBeTruthy());
    expect(onChanged).toHaveBeenCalled();

    // Toggle switch disables doc.
    const switchBtn = screen.getByRole('switch', { name: '默认带入「spec.pdf」' });
    await act(async () => { fireEvent.click(switchBtn); });
    await waitFor(() => expect(api.setProjectDocumentEnabled).toHaveBeenCalledWith({
      projectDocumentId: items[1]!.projectDocumentId,
      enabled: false,
    }));

    // Quota overflow displays helpful Simplified Chinese error.
    await act(async () => { fireEvent.change(input, { target: { files: [makeFile('overflow.txt', 'text/plain')] } }); });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('项目参考文档上限'));

    // Delete with confirmation modal.
    fireEvent.click(screen.getByRole('button', { name: '删除参考文档「readme.md」' }));
    await waitFor(() => expect(screen.getByText('删除项目参考文档')).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认删除' })); });
    await waitFor(() => expect(screen.queryByText('readme.md')).toBeNull());

    // Archived read-only state removes mutation affordances.
    rerender(
      <ProjectDocumentsSection api={api} projectRoomId="00000000-0000-4000-7000-000000000001" readOnly />,
    );
    expect(screen.queryByRole('button', { name: '添加文档' })).toBeNull();
    expect(screen.queryByRole('button', { name: /删除参考文档/ })).toBeNull();
  });

  it('lets hosts inspect and toggle per-discussion project reference documents in ProjectDocRefBar', () => {
    const docs = [
      makeProjectDoc(1, { fileName: 'alpha.md', estimatedTokens: 1200, enabled: true }),
      makeProjectDoc(2, { fileName: 'beta.ts', kind: 'code', estimatedTokens: 800, enabled: false }),
    ];

    function BarHarness({ onSelection }: { onSelection: (ids: string[]) => void }) {
      const [selected, setSelected] = useState([docs[0]!.id]);
      return (
        <ProjectDocRefBar
          documents={docs}
          selectedIds={selected}
          onChange={next => { setSelected(next); onSelection(next); }}
        />
      );
    }

    const onSelection = vi.fn();
    render(<BarHarness onSelection={onSelection} />);

    const toggle = screen.getByRole('button', { name: /已带入项目参考文档（1 份/u });
    fireEvent.click(toggle);

    const checkBeta = screen.getByRole('checkbox', { name: '本场带入「beta.ts」' }) as HTMLInputElement;
    expect(checkBeta.checked).toBe(false);
    fireEvent.click(checkBeta);
    expect(onSelection).toHaveBeenLastCalledWith([docs[0]!.id, docs[1]!.id]);

    fireEvent.click(screen.getByRole('button', { name: '全不选' }));
    expect(onSelection).toHaveBeenLastCalledWith([]);
    expect(screen.getByText(/未带入项目参考文档（项目共 2 份）/)).toBeTruthy();
  });

  it('shows attached documents in HostMessage (doc-only without empty bubble) and RunPanel 本场参考文档', () => {
    const doc = makeProjectDoc(1, { fileName: 'prd.pdf', kind: 'pdf', pageCount: 3, estimatedTokens: 950 });
    const snapshot: RunSnapshot = {
      runId: 'run-view',
      roomId: 'room-view',
      status: 'completed',
      sequence: 2,
      workflowSnapshot: {},
      updatedAt: '2026-12-07T00:00:00.000Z',
      turns: [],
      messages: [
        {
          id: 'm-host',
          senderName: '主持人',
          content: '',
          status: 'completed',
          documents: [doc],
        },
      ],
      versions: [
        { messageId: 'm-host', slotId: 'm-host', author: 'host', versionNumber: 1, active: true, origin: 'original', affectedBy: [] },
      ],
      projectDocuments: [doc],
      execution: {
        task: '查看参考文档',
        membersSnapshot: [],
        mode: 'automatic',
        nextTurnIndex: 0,
        maxTurns: 2,
        maxDurationMs: 60_000,
        elapsedExecutionMs: 100,
        outputTokenLimit: 4096,
        currentTurnId: null,
        currentAgentId: null,
        startedAt: '2026-12-07T00:00:00.000Z',
        finishedAt: '2026-12-07T00:00:01.000Z',
        createdAt: '2026-12-07T00:00:00.000Z',
        updatedAt: '2026-12-07T00:00:01.000Z',
      },
    };

    const previewSpy = vi.fn();
    function MessageHarness() {
      const commands = useHostCommands(undefined, snapshot.runId, vi.fn());
      return (
        <>
          <HostMessage
            slot={timelineSlots(snapshot)![0]!}
            snapshot={snapshot}
            commands={commands}
            onPreviewDocument={previewSpy}
          />
          <RunPanel
            snapshot={snapshot}
            commands={commands}
            tab="progress"
            onTab={vi.fn()}
            onClose={vi.fn()}
            onPreviewDocument={previewSpy}
            syncLabel="主进程快照 · 已同步"
          />
        </>
      );
    }

    render(<MessageHarness />);
    expect(document.querySelector('.msg.is-host .bubble')).toBeNull();
    const docButtons = screen.getAllByRole('button', { name: /prd\.pdf/u });
    expect(docButtons.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('region', { name: '本场参考文档' })).toBeTruthy();

    fireEvent.click(docButtons[0]!);
    expect(previewSpy).toHaveBeenCalledWith(doc);
  });
});
