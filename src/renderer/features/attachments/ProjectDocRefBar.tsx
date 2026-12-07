import { useRef, useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp } from 'lucide-react';
import type { AttachmentApiContract } from '../../../shared/contracts/app';
import type { DocumentAttachment, ProjectDocument } from '../../../shared/schemas/document';
import { cx, useDismiss } from '../../components/ui';
import { DocumentPreviewModal, formatDocTokens } from './documents';

/**
 * Compact pill bar on the New Discussion screen inside a project room, showing how many reference documents
 * will enter this run and letting the host include/exclude individual files or inspect their text.
 */
export function ProjectDocRefBar({
  documents,
  selectedIds,
  onChange,
  onPreview,
  api,
}: {
  documents: readonly ProjectDocument[];
  selectedIds: readonly string[];
  onChange: (nextIds: string[]) => void;
  onPreview?: (doc: DocumentAttachment) => void;
  api?: Pick<AttachmentApiContract, 'getDocumentContent'>;
}) {
  const [open, setOpen] = useState(false);
  const [internalPreview, setInternalPreview] = useState<DocumentAttachment>();
  const barRef = useRef<HTMLDivElement>(null);

  useDismiss(open && !internalPreview, () => setOpen(false), [barRef]);

  if (!documents.length) return null;

  const selectedSet = new Set(selectedIds);
  const selectedDocs = documents.filter(item => selectedSet.has(item.id));
  const selectedTokens = selectedDocs.reduce((sum, item) => sum + item.estimatedTokens, 0);
  const preview = onPreview ?? setInternalPreview;

  const toggleDoc = (docId: string, checked: boolean) => {
    const next = new Set(selectedSet);
    if (checked) next.add(docId);
    else next.delete(docId);
    onChange(documents.filter(item => next.has(item.id)).map(item => item.id));
  };

  return (
    <div className="project-doc-bar" ref={barRef}>
      <div className="project-doc-bar-head">
        <button
          type="button"
          className={cx('project-doc-toggle', selectedDocs.length > 0 && 'is-active')}
          aria-expanded={open}
          onClick={() => setOpen(value => !value)}
        >
          <BookOpen aria-hidden size={14} />
          <span>
            {selectedDocs.length > 0
              ? `已带入项目参考文档（${selectedDocs.length} 份 · ≈ ${formatDocTokens(selectedTokens)}）`
              : `未带入项目参考文档（项目共 ${documents.length} 份）`}
          </span>
          {open ? <ChevronUp aria-hidden size={14} /> : <ChevronDown aria-hidden size={14} />}
        </button>
      </div>

      {open && (
        <div className="project-doc-popover" role="region" aria-label="选择本场带入的项目参考文档">
          <div className="project-doc-popover-head">
            <span>勾选的参考文档会在本场作为背景资料发给成员；不选则不带入。</span>
            <span className="actions">
              <button
                type="button"
                className="link-btn"
                onClick={() => onChange(documents.filter(item => item.enabled).map(item => item.id))}
              >
                按项目默认
              </button>
              <button
                type="button"
                className="link-btn"
                onClick={() => onChange([])}
              >
                全不选
              </button>
            </span>
          </div>
          <ul className="project-doc-popover-list">
            {documents.map(doc => {
              const checked = selectedSet.has(doc.id);
              return (
                <li key={doc.projectDocumentId} className="project-doc-popover-row">
                  <input
                    type="checkbox"
                    checked={checked}
                    aria-label={`本场带入「${doc.fileName}」`}
                    onChange={event => toggleDoc(doc.id, event.target.checked)}
                  />
                  <button
                    type="button"
                    className="project-doc-popover-name"
                    title={`点击预览：${doc.fileName}`}
                    onClick={() => preview(doc)}
                  >
                    {doc.fileName}
                  </button>
                  <span className="project-doc-popover-meta">
                    {!doc.enabled ? '默认已停用 · ' : ''}
                    {doc.pageCount ? `${doc.pageCount} 页 · ` : ''}
                    ≈ {formatDocTokens(doc.estimatedTokens)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {internalPreview && (
        <DocumentPreviewModal document={internalPreview} api={api} onClose={() => setInternalPreview(undefined)} />
      )}
    </div>
  );
}
