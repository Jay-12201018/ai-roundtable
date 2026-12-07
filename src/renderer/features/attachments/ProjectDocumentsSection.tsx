import { useEffect, useRef, useState, type DragEvent } from 'react';
import { BookOpen, FileUp, Trash2 } from 'lucide-react';
import type { AttachmentApiContract } from '../../../shared/contracts/app';
import {
  DOCUMENT_ACCEPT_ATTR,
  documentKindLabels,
  MAX_DOCUMENT_BYTES,
  MAX_PROJECT_DOCUMENTS,
  MAX_PROJECT_DOCUMENTS_TOTAL_CHARS,
  type DocumentAttachment,
  type ProjectDocument,
} from '../../../shared/schemas/document';
import { Button, IconButton, Modal, Switch, Tag, cx } from '../../components/ui';
import { DocumentPreviewModal, formatDocBytes, formatDocTokens } from './documents';
import { documentRefusalMessage, isImageFileCandidate } from './useDocumentDraft';
import { useProjectDocuments } from './useProjectDocuments';

function errorField(failure: unknown): string | undefined {
  if (typeof failure !== 'object' || failure === null) return undefined;
  const detail = 'detail' in failure ? (failure as { detail?: unknown }).detail : undefined;
  if (typeof detail === 'object' && detail !== null && 'field' in detail && typeof (detail as { field?: unknown }).field === 'string') {
    return (detail as { field: string }).field;
  }
  if ('field' in failure && typeof (failure as { field?: unknown }).field === 'string') {
    return (failure as { field: string }).field;
  }
  return undefined;
}

function projectDocErrorMessage(failure: unknown, fileName?: string): string {
  if (errorField(failure) === 'projectDocumentIds') {
    return `已达到项目参考文档上限（最多 ${MAX_PROJECT_DOCUMENTS} 份，已启用文本不超过 ${MAX_PROJECT_DOCUMENTS_TOTAL_CHARS.toLocaleString('zh-CN')} 字），请先停用或删除不需要的文档。`;
  }
  return documentRefusalMessage(failure, fileName ?? '所选文件');
}

/**
 * D184: Project-level reference document manager (Claude Projects style) on the project RoomPage.
 * Supports multi-file upload, drag-and-drop, text preview, enable/disable switches for future runs, and deletion.
 */
export function ProjectDocumentsSection({
  api,
  projectRoomId,
  readOnly = false,
  onChanged,
  onPreview,
}: {
  api: AttachmentApiContract;
  projectRoomId: string;
  readOnly?: boolean;
  onChanged?: () => void;
  onPreview?: (doc: DocumentAttachment) => void;
}) {
  const { documents, loading, failed, reload } = useProjectDocuments(api, projectRoomId);
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<ProjectDocument>();
  const [internalPreview, setInternalPreview] = useState<DocumentAttachment>();

  useEffect(() => {
    setNotice('');
    setError('');
    setConfirmDelete(undefined);
    setInternalPreview(undefined);
  }, [projectRoomId]);

  if (!api.listProjectDocuments) return null;

  const docs = documents ?? [];
  const enabledDocs = docs.filter(item => item.enabled);
  const enabledChars = enabledDocs.reduce((sum, item) => sum + item.charCount, 0);
  const enabledTokens = enabledDocs.reduce((sum, item) => sum + item.estimatedTokens, 0);
  const preview = onPreview ?? setInternalPreview;

  const uploadFiles = async (rawFiles: readonly File[]) => {
    if (readOnly || busy || !rawFiles.length || !api.addProjectDocument) return;
    setError('');
    setNotice('');

    const ignoredImages: string[] = [];
    const candidates: File[] = [];
    for (const file of rawFiles) {
      if (isImageFileCandidate(file)) ignoredImages.push(file.name);
      else candidates.push(file);
    }

    if (!candidates.length) {
      setError(`项目参考文档暂不支持图片（“${ignoredImages.join('、')}”），图片请在具体讨论的输入框里添加。`);
      return;
    }

    setBusy(true);
    const existingIds = new Set(docs.map(item => item.id));
    const addedNames: string[] = [];
    const dedupedNames: string[] = [];
    let firstError = ignoredImages.length
      ? `已跳过图片“${ignoredImages.join('、')}”（项目参考文档仅支持文档与代码文件）。`
      : '';

    try {
      for (const file of candidates) {
        if (file.size > MAX_DOCUMENT_BYTES) {
          firstError ||= `“${file.name}”超过了 10 MB，项目参考文档暂不支持更大的文件。`;
          continue;
        }
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const saved = await api.addProjectDocument({ projectRoomId, name: file.name, bytes });
          if (existingIds.has(saved.id)) {
            dedupedNames.push(saved.fileName);
          } else {
            existingIds.add(saved.id);
            addedNames.push(saved.fileName);
          }
        } catch (failure) {
          firstError ||= projectDocErrorMessage(failure, file.name);
          if (errorField(failure) === 'projectDocumentIds') break;
        }
      }
      await reload();
      onChanged?.();
      if (addedNames.length === 1 && !dedupedNames.length) {
        setNotice(`已添加项目参考文档「${addedNames[0]}」，之后新开讨论会默认带入。`);
      } else if (addedNames.length > 0) {
        setNotice(`已更新 ${addedNames.length + dedupedNames.length} 份项目参考文档，之后新开讨论会默认带入。`);
      } else if (dedupedNames.length === 1) {
        setNotice(`项目里已有内容相同的参考文档「${dedupedNames[0]}」，已保持启用。`);
      } else if (dedupedNames.length > 1) {
        setNotice(`项目里已有 ${dedupedNames.length} 份内容相同的参考文档，已保持启用。`);
      }
      if (firstError) setError(firstError);
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropping(false);
    if (readOnly || busy) return;
    const files = [...event.dataTransfer.files ?? []];
    if (files.length) void uploadFiles(files);
  };

  const toggleEnabled = async (doc: ProjectDocument, enabled: boolean) => {
    if (readOnly || busy || !api.setProjectDocumentEnabled) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await api.setProjectDocumentEnabled({ projectDocumentId: doc.projectDocumentId, enabled });
      await reload();
      onChanged?.();
      setNotice(
        enabled
          ? `已启用「${doc.fileName}」，之后新开的讨论会默认带入。`
          : `已停用「${doc.fileName}」，之后新开的讨论不会自动带入（进行中的讨论不变）。`,
      );
    } catch (failure) {
      setError(projectDocErrorMessage(failure, doc.fileName));
    } finally {
      setBusy(false);
    }
  };

  const removeDocument = async (doc: ProjectDocument) => {
    if (readOnly || busy || !api.deleteProjectDocument) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await api.deleteProjectDocument({ projectDocumentId: doc.projectDocumentId });
      setConfirmDelete(undefined);
      await reload();
      onChanged?.();
      setNotice(`已删除参考文档「${doc.fileName}」，之后新开的讨论不再带入。`);
    } catch (failure) {
      setError(projectDocErrorMessage(failure, doc.fileName));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="section project-documents" aria-labelledby="project-documents">
      <input
        ref={inputRef}
        className="image-file-input"
        type="file"
        tabIndex={-1}
        aria-hidden
        accept={DOCUMENT_ACCEPT_ATTR}
        multiple
        onChange={event => {
          const files = [...event.target.files ?? []];
          event.target.value = '';
          if (files.length) void uploadFiles(files);
        }}
      />

      <h2 id="project-documents">
        <span className="grow">项目参考文档</span>
        {!readOnly && (
          <Button
            size="sm"
            icon={FileUp}
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            添加文档
          </Button>
        )}
      </h2>
      <p className="lead">
        上传项目资料（PDF、Markdown、文本、CSV、JSON 或常见代码文件）。新开讨论会默认带入已启用文档，也可以在开始前按场勾选；只作为背景材料引用，不覆盖成员设定或主持规则。
      </p>

      {notice && <p role="status" className="ok-text small room-notice">{notice}</p>}
      {error && <p role="alert" className="field-error small room-notice">{error}</p>}

      {documents && docs.length > 0 && (
        <div className="project-docs-stats">
          <span>已启用 {enabledDocs.length} / 共 {docs.length} 份（上限 {MAX_PROJECT_DOCUMENTS} 份）</span>
          <span>
            已启用正文 {enabledChars.toLocaleString('zh-CN')} / {MAX_PROJECT_DOCUMENTS_TOTAL_CHARS.toLocaleString('zh-CN')} 字（约 {formatDocTokens(enabledTokens)}）
          </span>
        </div>
      )}

      <div
        className={cx('project-docs-drop', dropping && 'is-dropping')}
        onDragOver={event => {
          if (readOnly || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDropping(true);
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
        }}
        onDrop={handleDrop}
      >
        {loading && !documents && <p role="status" className="muted small">正在读取项目参考文档…</p>}
        {failed && (
          <p role="alert" className="field-error small">
            项目参考文档没有读出来。
            <button type="button" className="link-btn" onClick={() => void reload()}>重试</button>
          </p>
        )}

        {documents && docs.length === 0 && !failed && (
          <div className="project-docs-empty">
            <BookOpen aria-hidden size={18} />
            <span>
              {readOnly
                ? '这个项目没有参考文档（项目已归档，不能再添加）。'
                : '还没有项目参考文档。点击右上角「添加文档」，或直接把 PDF / Markdown / 代码文件拖到这里。'}
            </span>
          </div>
        )}

        {docs.length > 0 && (
          <ul className="card project-doc-list" aria-label="项目参考文档">
            {docs.map(doc => (
              <li key={doc.projectDocumentId} className={cx('card-row', !doc.enabled && 'is-off')}>
                <div className="grow">
                  <button
                    type="button"
                    className="project-doc-link"
                    onClick={() => preview(doc)}
                    title={`点击预览「${doc.fileName}」的正文`}
                  >
                    <b>{doc.fileName}</b>
                  </button>{' '}
                  <Tag>{documentKindLabels[doc.kind]}</Tag>
                  {doc.truncated && <> <Tag tone="warn">已截断</Tag></>}
                  <small className="project-doc-meta">
                    {doc.enabled ? '新讨论默认带入' : '已停用 · 不自动带入'}
                    {doc.pageCount ? ` · 共 ${doc.pageCount} 页` : ''}
                    {` · ${doc.charCount.toLocaleString('zh-CN')} 字 · 约 ${formatDocTokens(doc.estimatedTokens)} · ${formatDocBytes(doc.byteCount)}`}
                  </small>
                </div>
                <Switch
                  label={`默认带入「${doc.fileName}」`}
                  checked={doc.enabled}
                  disabled={busy || readOnly}
                  onChange={next => void toggleEnabled(doc, next)}
                />
                {!readOnly && (
                  <IconButton
                    icon={Trash2}
                    label={`删除参考文档「${doc.fileName}」`}
                    disabled={busy}
                    onClick={() => setConfirmDelete(doc)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {docs.length > 0 && (
        <p className="project-docs-foot">
          点击文件名可以只读预览提取后的正文；停用或删除只影响之后新开的讨论。
        </p>
      )}

      {confirmDelete && (
        <Modal
          title="删除项目参考文档"
          description={confirmDelete.fileName}
          busy={busy}
          onClose={() => { if (!busy) setConfirmDelete(undefined); }}
          footer={
            <>
              <Button disabled={busy} onClick={() => setConfirmDelete(undefined)}>取消</Button>
              <Button variant="danger" solid disabled={busy} data-autofocus onClick={() => void removeDocument(confirmDelete)}>
                {busy ? '正在删除…' : '确认删除'}
              </Button>
            </>
          }
        >
          <p>
            确定要从本项目移除「{confirmDelete.fileName}」吗？之后新开的讨论不会再自动带入它，已经进行的讨论历史记录不会受影响。
          </p>
        </Modal>
      )}

      {internalPreview && (
        <DocumentPreviewModal document={internalPreview} api={api} onClose={() => setInternalPreview(undefined)} />
      )}
    </section>
  );
}
