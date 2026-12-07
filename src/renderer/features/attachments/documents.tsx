import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, FileCode2, FileJson, FileSpreadsheet, FileText, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import type { AttachmentApiContract } from '../../../shared/contracts/app';
import {
  documentKindLabels,
  MAX_DOCUMENT_TEXT_CHARS,
  MAX_DOCUMENTS_PER_MESSAGE,
  type DocumentAttachment,
  type DocumentContent,
  type DocumentKind,
} from '../../../shared/schemas/document';
import { Button, Modal, Note, copyText, cx } from '../../components/ui';
import type { DocumentDraft } from './useDocumentDraft';
import './documents.css';

export function formatDocTokens(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k tokens`;
  return `${tokens.toLocaleString('zh-CN')} tokens`;
}

export function formatDocBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

export function DocumentKindIcon({ kind, size = 14 }: { kind: DocumentKind; size?: number }) {
  if (kind === 'code') return <FileCode2 aria-hidden size={size} />;
  if (kind === 'csv') return <FileSpreadsheet aria-hidden size={size} />;
  if (kind === 'json') return <FileJson aria-hidden size={size} />;
  return <FileText aria-hidden size={size} />;
}

const isMonoKind = (kind: DocumentKind) => kind === 'code' || kind === 'json' || kind === 'csv';

/** Read-only modal loading full extracted text from Main on demand by stored document ID. */
export function DocumentPreviewModal({
  document: doc,
  api,
  onClose,
}: {
  document: DocumentAttachment;
  api?: Pick<AttachmentApiContract, 'getDocumentContent'>;
  onClose: () => void;
}) {
  const getter = api?.getDocumentContent ?? window.roundtable?.attachment?.getDocumentContent;
  const [content, setContent] = useState<DocumentContent>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!getter) {
      setError('当前环境暂时无法读取文档正文。');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await getter({ documentId: doc.id });
      setContent(result);
    } catch {
      setError('没能读出文档正文，请重试。');
    } finally {
      setLoading(false);
    }
  }, [getter, doc.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const description = [
    documentKindLabels[doc.kind],
    ...(doc.pageCount ? [`共 ${doc.pageCount} 页`] : []),
    `${doc.charCount.toLocaleString('zh-CN')} 字`,
    `约 ${formatDocTokens(doc.estimatedTokens)}`,
    formatDocBytes(doc.byteCount),
  ].join(' · ');

  return (
    <Modal
      wide
      className="doc-preview-modal"
      title={doc.fileName}
      description={description}
      onClose={onClose}
      footer={
        <>
          <Button
            icon={copied ? Check : Copy}
            disabled={!content}
            onClick={() => {
              if (content) void copyText(content.contentText).then(ok => { if (ok) setCopied(true); });
            }}
          >
            {copied ? '已复制' : '复制正文'}
          </Button>
          <Button variant="primary" data-autofocus onClick={onClose}>关闭</Button>
        </>
      }
    >
      {doc.truncated && (
        <Note tone="warn" icon={TriangleAlert}>
          原文件正文超过 {MAX_DOCUMENT_TEXT_CHARS.toLocaleString('zh-CN')} 字上限，已自动截断，仅保存与展示前 {MAX_DOCUMENT_TEXT_CHARS.toLocaleString('zh-CN')} 字。
        </Note>
      )}
      {loading && <p role="status" className="muted small">正在读取文档正文…</p>}
      {!loading && error && (
        <p role="alert" className="field-error small">
          {error} <button type="button" className="link-btn" onClick={() => void load()}>重试</button>
        </p>
      )}
      {!loading && content && (
        <pre className={cx('doc-preview-pre', isMonoKind(doc.kind) && 'is-mono')}>{content.contentText}</pre>
      )}
    </Modal>
  );
}

/** Shared restrained document chips for composer drafts, timeline goal cards, and host interjection bubbles. */
export function DocumentChips({
  documents,
  onRemove,
  onPreview,
  align = 'left',
  label,
  api,
  className,
}: {
  documents: readonly DocumentAttachment[] | undefined;
  onRemove?: (id: string) => void;
  onPreview?: (doc: DocumentAttachment) => void;
  align?: 'left' | 'right';
  label?: string;
  api?: Pick<AttachmentApiContract, 'getDocumentContent'>;
  className?: string;
}) {
  const [internalPreview, setInternalPreview] = useState<DocumentAttachment>();
  if (!documents?.length) return null;
  const preview = onPreview ?? setInternalPreview;

  return (
    <>
      <ul
        className={cx('doc-chips', align === 'right' && 'is-right', className)}
        aria-label={label ?? `附了 ${documents.length} 份文档`}
      >
        {documents.map(doc => (
          <li key={doc.id} className="doc-chip">
            <button
              type="button"
              className="doc-chip-btn"
              title={`点击预览：${doc.fileName}（${documentKindLabels[doc.kind]}${doc.pageCount ? ` · ${doc.pageCount} 页` : ''} · 约 ${formatDocTokens(doc.estimatedTokens)}）`}
              onClick={() => preview(doc)}
            >
              <DocumentKindIcon kind={doc.kind} />
              <span className="doc-chip-name">{doc.fileName}</span>
              <span className="doc-chip-meta">
                {doc.pageCount ? `${doc.pageCount} 页 · ` : ''}≈ {formatDocTokens(doc.estimatedTokens)}
              </span>
              {doc.truncated && <span className="doc-chip-warn">已截断</span>}
            </button>
            {onRemove && (
              <button
                type="button"
                className="doc-chip-remove"
                aria-label={`移除文档「${doc.fileName}」`}
                onClick={() => onRemove(doc.id)}
              >
                <X aria-hidden size={12} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {internalPreview && (
        <DocumentPreviewModal document={internalPreview} api={api} onClose={() => setInternalPreview(undefined)} />
      )}
    </>
  );
}

/** Waiting document chips inside the composer, right above the text area. */
export function DocumentTray({
  draft,
  notes,
  onPreview,
  api,
}: {
  draft: DocumentDraft;
  notes?: ReactNode;
  onPreview?: (doc: DocumentAttachment) => void;
  api?: Pick<AttachmentApiContract, 'getDocumentContent'>;
}) {
  const [internalPreview, setInternalPreview] = useState<DocumentAttachment>();
  if (!draft.items.length && !draft.error) return null;
  const preview = onPreview ?? setInternalPreview;

  return (
    <div className="doc-tray">
      {draft.items.length > 0 && (
        <ul className="doc-chips" aria-label={`待发送的文档（${draft.items.length} / ${MAX_DOCUMENTS_PER_MESSAGE}）`}>
          {draft.items.map(item => {
            const doc = item.attachment;
            if (!doc) {
              return (
                <li key={item.key} className="doc-chip is-pending">
                  <span className="doc-chip-pending" role="status" aria-label={`正在解析 ${item.name}`}>
                    <LoaderCircle aria-hidden size={14} />
                    <span className="doc-chip-name">{item.name}</span>
                    <span className="doc-chip-meta">正在解析…</span>
                  </span>
                  <button
                    type="button"
                    className="doc-chip-remove"
                    aria-label={`移除文档「${item.name}」`}
                    onClick={() => draft.remove(item.key)}
                  >
                    <X aria-hidden size={12} />
                  </button>
                </li>
              );
            }
            return (
              <li key={item.key} className="doc-chip">
                <button
                  type="button"
                  className="doc-chip-btn"
                  title={`点击预览：${doc.fileName}（${documentKindLabels[doc.kind]}${doc.pageCount ? ` · ${doc.pageCount} 页` : ''} · 约 ${formatDocTokens(doc.estimatedTokens)}）`}
                  onClick={() => preview(doc)}
                >
                  <DocumentKindIcon kind={doc.kind} />
                  <span className="doc-chip-name">{doc.fileName}</span>
                  <span className="doc-chip-meta">
                    {doc.pageCount ? `${doc.pageCount} 页 · ` : ''}≈ {formatDocTokens(doc.estimatedTokens)}
                  </span>
                  {doc.truncated && <span className="doc-chip-warn">已截断</span>}
                </button>
                <button
                  type="button"
                  className="doc-chip-remove"
                  aria-label={`移除文档「${doc.fileName}」`}
                  onClick={() => draft.remove(item.key)}
                >
                  <X aria-hidden size={12} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {draft.error && <p className="field-error image-note" role="alert">{draft.error}</p>}
      {draft.items.length > 0 && notes && <div className="doc-tray-notes">{notes}</div>}
      {internalPreview && (
        <DocumentPreviewModal document={internalPreview} api={api} onClose={() => setInternalPreview(undefined)} />
      )}
    </div>
  );
}

/** Read-only document chips rendered inside timeline goal cards and host interjection bubbles. */
export function MessageDocuments({
  documents,
  onPreview,
  align = 'left',
  api,
}: {
  documents: readonly DocumentAttachment[] | undefined;
  onPreview?: (doc: DocumentAttachment) => void;
  align?: 'left' | 'right';
  api?: Pick<AttachmentApiContract, 'getDocumentContent'>;
}) {
  return <DocumentChips documents={documents} onPreview={onPreview} align={align} api={api} />;
}
