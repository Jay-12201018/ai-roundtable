import { useState } from 'react';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostComposer, TaskComposer, type TaskSettings } from '../../../src/renderer/features/composer/Composer';
import { MessageDocuments } from '../../../src/renderer/features/attachments/documents';
import { useDocumentDraft } from '../../../src/renderer/features/attachments/useDocumentDraft';
import { useImageDraft } from '../../../src/renderer/features/attachments/useImageDraft';
import { useHostCommands } from '../../../src/renderer/features/host';
import type { AttachmentApiContract, HostApiContract } from '../../../src/shared/contracts/app';
import { MAX_DOCUMENT_BYTES, MAX_DOCUMENTS_PER_MESSAGE, type DocumentAttachment } from '../../../src/shared/schemas/document';
import { ContractError } from '../../../src/shared/contracts/errors';
import type { RunSnapshot } from '../../../src/shared/types/run';
import { time } from '../rendererSubscriptions/fixtures';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const settings: TaskSettings = {
  outputLimitText: '8192',
  setOutputLimitText: vi.fn(),
  outputLimitValid: true,
  stepMode: false,
  setStepMode: vi.fn(),
  workflowLabel: '自由讨论',
};

let seq = 0;
const makeImage = () => ({ id: String(++seq).padStart(64, '0'), mediaType: 'image/png' as const, byteCount: 8 });
const makeDoc = (name: string, extra: Partial<DocumentAttachment> = {}): DocumentAttachment => ({
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  fileName: name,
  kind: name.endsWith('.pdf') ? 'pdf' : name.endsWith('.ts') ? 'code' : 'markdown',
  byteCount: 120,
  charCount: 48,
  estimatedTokens: 3200,
  truncated: false,
  ...extra,
});

const makeFile = (name: string, type = 'text/markdown', size = 64) => {
  const value = new File([new Uint8Array(Math.min(size, 64))], name, { type });
  Object.defineProperty(value, 'size', { value: size });
  Object.defineProperty(value, 'arrayBuffer', { value: async () => new ArrayBuffer(Math.min(size, 64)) });
  return value;
};

function TaskHarness({ api, onStart = vi.fn() }: { api: AttachmentApiContract; onStart?: (docIds: string[], imgIds: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const images = useImageDraft(api);
  const documents = useDocumentDraft(api);
  return (
    <TaskComposer
      draft={draft}
      setDraft={setDraft}
      canStart={Boolean(draft.trim())}
      starting={false}
      onStart={() => onStart(documents.documentIds, images.attachmentIds)}
      settings={settings}
      images={images}
      documents={documents}
      attachmentApi={api}
    />
  );
}

const liveSnapshot: RunSnapshot = {
  runId: 'run-doc',
  roomId: 'room-doc',
  status: 'running',
  sequence: 1,
  workflowSnapshot: {},
  updatedAt: time,
  turns: [],
  messages: [],
  execution: {
    task: '评审文档',
    membersSnapshot: [
      { agentId: 'a', displayName: '甲', roleTemplateId: '产品', systemPrompt: '', providerId: 'ds', modelId: 'deepseek-chat', displayOrder: 0 },
    ],
    mode: 'automatic',
    nextTurnIndex: 0,
    maxTurns: 4,
    maxDurationMs: 120_000,
    elapsedExecutionMs: 100,
    outputTokenLimit: 4096,
    currentTurnId: null,
    currentAgentId: null,
    startedAt: time,
    finishedAt: null,
    createdAt: time,
    updatedAt: time,
  },
};

function HostHarness({
  attachmentApi,
  sendCommand = vi.fn<HostApiContract['command']>(async input => ({
    runId: liveSnapshot.runId,
    actionId: 'action-1',
    kind: input.kind,
    duplicate: false,
  })),
}: {
  attachmentApi: AttachmentApiContract;
  sendCommand?: HostApiContract['command'];
}) {
  const commands = useHostCommands({ command: sendCommand }, liveSnapshot.runId, vi.fn());
  return (
    <HostComposer
      snapshot={liveSnapshot}
      commands={commands}
      instructionsWritable
      attachmentApi={attachmentApi}
    />
  );
}

describe('document & mixed attachment composer UX (D184)', () => {
  it('upgrades paperclip to mixed accept, splits selected image vs code files, shows truncation badge, and opens preview modal', async () => {
    const api: AttachmentApiContract = {
      addImage: vi.fn(async () => makeImage()),
      addDocument: vi.fn(async ({ name }) => makeDoc(name, { truncated: name.endsWith('.ts'), ...(name.endsWith('.pdf') ? { pageCount: 6 } : {}) })),
      getDocumentContent: vi.fn(async ({ documentId }) => ({
        ...makeDoc('service.ts'),
        id: documentId,
        contentText: 'export const ready = true;\n// 预览正文',
      })),
    };

    render(<TaskHarness api={api} />);
    const picker = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.click(screen.getByRole('button', { name: '更多设置' }));
    expect(screen.getByRole('button', { name: /添加图片或文档/u })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(picker.accept).toContain('image/png');
    expect(picker.accept).toContain('.pdf');
    expect(picker.accept).toContain('.ts');

    await act(async () => {
      fireEvent.change(picker, {
        target: {
          files: [
            makeFile('chart.png', 'image/png'),
            makeFile('service.ts', 'text/plain'),
            makeFile('deck.pdf', 'application/pdf'),
          ],
        },
      });
    });

    await waitFor(() => expect(api.addImage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.addDocument).toHaveBeenCalledTimes(2));

    const docList = screen.getByRole('list', { name: /待发送的文档/u });
    expect(within(docList).getByText('service.ts')).toBeTruthy();
    expect(within(docList).getByText('已截断')).toBeTruthy();
    expect(within(docList).getByText('deck.pdf')).toBeTruthy();
    expect(within(docList).getByText(/6 页/)).toBeTruthy();
    expect(within(docList).getAllByText(/3\.2k tokens/)).toHaveLength(2);
    expect(screen.getByRole('note').textContent).toContain('附件作为补充');

    // Clicking a document chip loads and displays the extracted text in DocumentPreviewModal.
    fireEvent.click(within(docList).getByRole('button', { name: /^service\.ts/u }));
    await waitFor(() => expect(screen.getByText(/\/\/ 预览正文/u)).toBeTruthy());
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' }).at(-1)!);

    // Removing one doc chip leaves the other intact.
    fireEvent.click(within(docList).getByRole('button', { name: '移除文档「deck.pdf」' }));
    expect(within(docList).queryByText('deck.pdf')).toBeNull();
    expect(within(docList).getByText('service.ts')).toBeTruthy();
  });

  it('splits pasted files, guards size/limit caps, and shows honest Chinese errors for unsupported/corrupt/empty files', async () => {
    const api: AttachmentApiContract = {
      addImage: vi.fn(async () => makeImage()),
      addDocument: vi.fn(async ({ name }) => {
        if (name.endsWith('.exe')) throw new ContractError('document_unsupported');
        if (name === 'broken.pdf') throw new ContractError('document_unreadable');
        if (name === 'scan.pdf') throw new ContractError('document_empty');
        return makeDoc(name);
      }),
    };

    render(<TaskHarness api={api} />);
    const area = screen.getByRole('textbox', { name: '讨论目标' });

    const pasteEvent = createEvent.paste(area, {
      clipboardData: {
        files: [makeFile('shot.png', 'image/png'), makeFile('notes.md', 'text/markdown')],
        types: ['Files'],
        getData: () => '',
      },
    });
    await act(async () => { fireEvent(area, pasteEvent); });
    await waitFor(() => expect(api.addImage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.addDocument).toHaveBeenCalledTimes(1));

    const picker = document.querySelector('input[type="file"]') as HTMLInputElement;

    // Over 10 MB rejected before upload.
    await act(async () => { fireEvent.change(picker, { target: { files: [makeFile('too-big.txt', 'text/plain', MAX_DOCUMENT_BYTES + 1)] } }); });
    expect(screen.getByRole('alert').textContent).toContain('超过 10 MB');

    await act(async () => { fireEvent.change(picker, { target: { files: [makeFile('bad.exe', 'application/octet-stream')] } }); });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('格式暂不支持'));

    await act(async () => { fireEvent.change(picker, { target: { files: [makeFile('broken.pdf', 'application/pdf')] } }); });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('无法读取'));

    await act(async () => { fireEvent.change(picker, { target: { files: [makeFile('scan.pdf', 'application/pdf')] } }); });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('没有可提取的文字内容'));

    // Exceeding MAX_DOCUMENTS_PER_MESSAGE (already 1 doc in draft, adding 4 -> rejects with clear limit message).
    await act(async () => {
      fireEvent.change(picker, {
        target: {
          files: Array.from({ length: MAX_DOCUMENTS_PER_MESSAGE }, (_, i) => makeFile(`extra-${i}.txt`, 'text/plain')),
        },
      });
    });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(`最多 ${MAX_DOCUMENTS_PER_MESSAGE} 份文档`));
  });

  it('disables starting while a document is parsing and allows doc-only interjections in HostComposer', async () => {
    let resolveUpload!: (doc: DocumentAttachment) => void;
    const pendingUpload = new Promise<DocumentAttachment>(resolve => { resolveUpload = resolve; });
    const sendCommand = vi.fn<HostApiContract['command']>(async input => ({
      runId: liveSnapshot.runId,
      actionId: 'action-1',
      kind: input.kind,
      duplicate: false,
    }));
    const api: AttachmentApiContract = {
      addImage: vi.fn(async () => makeImage()),
      addDocument: vi.fn(() => pendingUpload),
    };

    render(<HostHarness attachmentApi={api} sendCommand={sendCommand} />);
    const picker = document.querySelector('input[type="file"]') as HTMLInputElement;
    const sendBtn = screen.getByRole('button', { name: '发送插话' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    await act(async () => { fireEvent.change(picker, { target: { files: [makeFile('patch.ts', 'text/plain')] } }); });
    expect(screen.getByText('正在解析…')).toBeTruthy();
    expect(sendBtn.disabled).toBe(true);

    const saved = makeDoc('patch.ts');
    await act(async () => { resolveUpload(saved); await pendingUpload; });
    await waitFor(() => expect(sendBtn.disabled).toBe(false));

    await act(async () => { fireEvent.click(sendBtn); });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'interject',
      content: '',
      documentIds: [saved.id],
    })));
    expect(screen.queryByText('patch.ts')).toBeNull();
  });

  it('renders read-only MessageDocuments chips and opens preview', async () => {
    const doc = makeDoc('report.csv', { kind: 'csv', estimatedTokens: 450 });
    const getDocumentContent = vi.fn(async () => ({ ...doc, contentText: 'a,b\n1,2' }));
    render(<MessageDocuments documents={[doc]} align="right" api={{ getDocumentContent }} />);

    expect(screen.getByText('report.csv')).toBeTruthy();
    expect(screen.getByText('≈ 450 tokens')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /report\.csv/u }));
    await waitFor(() => expect(screen.getByText(/a,b/u)).toBeTruthy());
    expect(getDocumentContent).toHaveBeenCalledWith({ documentId: doc.id });
    expect(time).toBeDefined();
  });
});
