import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentApiContract } from '../../../shared/contracts/app';
import {
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENTS_PER_MESSAGE,
  type DocumentAttachment,
} from '../../../shared/schemas/document';
import type { ImageDraft } from './useImageDraft';

export type DraftDocument = { key: string; name: string; attachment?: DocumentAttachment };
export type DocumentDraft = {
  available: boolean;
  items: DraftDocument[];
  error: string;
  uploading: boolean;
  /** Accepted document IDs in display order. */
  documentIds: string[];
  documents: DocumentAttachment[];
  addFiles: (files: readonly File[], source?: 'pasted') => void;
  remove: (key: string) => void;
  removeById: (id: string) => void;
  clear: () => void;
};

const IMAGE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'ico', 'avif', 'heic', 'heif', 'tif', 'tiff',
]);

export function isImageFileCandidate(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type && file.type.toLowerCase().startsWith('image/')) return true;
  const dot = file.name.lastIndexOf('.');
  if (dot <= 0 || dot >= file.name.length - 1) return false;
  return IMAGE_EXTENSIONS.has(file.name.slice(dot + 1).toLowerCase());
}

const detailOf = (error: unknown) => typeof error === 'object' && error !== null && 'detail' in error
  ? (error as { detail?: unknown }).detail
  : undefined;
const fieldOf = (error: unknown) => {
  const detail = detailOf(error);
  if (typeof detail === 'object' && detail !== null && 'field' in detail) return (detail as { field?: unknown }).field;
  return typeof error === 'object' && error !== null && 'field' in error ? (error as { field?: unknown }).field : undefined;
};
const codeOf = (error: unknown) => {
  const detail = detailOf(error);
  if (typeof detail === 'object' && detail !== null && 'code' in detail) return (detail as { code?: unknown }).code;
  return typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
};

export function documentRefusalMessage(error: unknown, name: string): string {
  const code = codeOf(error);
  const field = fieldOf(error);
  if (code === 'document_unsupported') return `${name} 格式暂不支持（支持 PDF、Markdown、文本、表格、JSON 及常见代码文件），没有加上。`;
  if (code === 'document_unreadable') return `${name} 无法读取（可能是加密或损坏的 PDF，或非 UTF-8 编码文件），没有加上。`;
  if (code === 'document_empty') return `${name} 里没有可提取的文字内容（如果是纯扫描图 PDF，可先转成图片发送），没有加上。`;
  if (field === 'bytes') return `${name} 是空文件或超过 10 MB，没有加上。`;
  if (field === 'name') return `${name} 文件名无效，没有加上。`;
  return `${name} 没能加上，请再试一次。`;
}

let docCounter = 0;

/**
 * D184: local document & code files waiting to be sent with a discussion task or host interjection.
 * Renderer always sends raw bytes + filename to Main; Main extracts text and returns lightweight metadata.
 */
export function useDocumentDraft(
  api: AttachmentApiContract | undefined,
  remembered?: { initial: readonly DraftDocument[]; save: (items: readonly DraftDocument[]) => void },
): DocumentDraft {
  const addDocument = api?.addDocument;
  const [items, setItemsState] = useState<DraftDocument[]>(() => [...remembered?.initial ?? []]);
  const [error, setError] = useState('');
  const current = useRef(items);
  const save = remembered?.save;

  const setItems = useCallback((next: DraftDocument[]) => {
    current.current = next;
    setItemsState(next);
    save?.(next.filter(item => item.attachment));
  }, [save]);

  const addFiles = useCallback((files: readonly File[], source?: 'pasted') => {
    if (!addDocument || !files.length) return;
    const problems: string[] = [];
    const room = MAX_DOCUMENTS_PER_MESSAGE - current.current.length;
    const taken = files.slice(0, Math.max(0, room));
    const left = files.length - taken.length;
    if (left > 0) {
      problems.push(room > 0
        ? `每条消息最多 ${MAX_DOCUMENTS_PER_MESSAGE} 份文档，多出来的 ${left} 份没有加上。`
        : `每条消息最多 ${MAX_DOCUMENTS_PER_MESSAGE} 份文档，先移除一份再加。`);
    }
    const nameOf = (file: File) => file.name ? `“${file.name}”` : source === 'pasted' ? '粘贴的文档' : '文档';
    const accepted = taken.filter(file => {
      if (file.size >= 1 && file.size <= MAX_DOCUMENT_BYTES) return true;
      problems.push(`${nameOf(file)} 是空文件或超过 10 MB，没有加上。`);
      return false;
    });
    setError(problems.join(''));

    for (const file of accepted) {
      const key = `doc-${++docCounter}`;
      const displayName = file.name || '未命名文档.txt';
      setItems([...current.current, { key, name: displayName }]);
      void file.arrayBuffer()
        .then(buffer => addDocument({ name: displayName, bytes: new Uint8Array(buffer) }))
        .then(attachment => {
          if (!current.current.some(item => item.key === key)) return;
          if (current.current.some(item => item.attachment && (
            item.attachment.id === attachment.id
            || item.attachment.fileName === attachment.fileName
              && item.attachment.byteCount === attachment.byteCount
              && item.attachment.charCount === attachment.charCount
          ))) {
            setItems(current.current.filter(item => item.key !== key));
            setError(previous => `${previous}${nameOf(file)} 已经加过了。`);
            return;
          }
          setItems(current.current.map(item => item.key === key ? { key, name: attachment.fileName, attachment } : item));
        })
        .catch((cause: unknown) => {
          setItems(current.current.filter(item => item.key !== key));
          setError(previous => `${previous}${documentRefusalMessage(cause, nameOf(file))}`);
        });
    }
  }, [addDocument, setItems]);

  const remove = useCallback((key: string) => {
    setItems(current.current.filter(item => item.key !== key));
    setError('');
  }, [setItems]);

  const removeById = useCallback((id: string) => {
    setItems(current.current.filter(item => item.attachment?.id !== id));
    setError('');
  }, [setItems]);

  const clear = useCallback(() => {
    setItems([]);
    setError('');
  }, [setItems]);

  return useMemo(() => {
    const documents = items.flatMap(item => item.attachment ? [item.attachment] : []);
    return {
      available: Boolean(addDocument),
      items,
      error,
      uploading: items.some(item => !item.attachment),
      documentIds: documents.map(doc => doc.id),
      documents,
      addFiles,
      remove,
      removeById,
      clear,
    };
  }, [addDocument, items, error, addFiles, remove, removeById, clear]);
}

const hasFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes('Files');
const dialogOpen = () => document.querySelector('dialog[open]') !== null;

/**
 * Splits pasted/dropped files across the whole discussion canvas so images go to `images.addFiles`
 * and documents/code files go to `documents.addFiles` (falling back to `images` when `documents` is unavailable).
 */
export function useAttachmentInput(
  images: Pick<ImageDraft, 'available' | 'addFiles'>,
  documents?: Pick<DocumentDraft, 'available' | 'addFiles'>,
) {
  const [dropping, setDropping] = useState(false);
  const enabled = images.available || Boolean(documents?.available);
  const addImages = images.addFiles;
  const addDocs = documents?.addFiles;
  const docsAvailable = Boolean(documents?.available);

  useEffect(() => {
    if (!enabled) return;
    const dispatchFiles = (files: readonly File[], source?: 'pasted') => {
      if (!docsAvailable || !addDocs) {
        if (images.available) addImages(files, source);
        return;
      }
      const imageFiles: File[] = [];
      const docFiles: File[] = [];
      for (const file of files) {
        if (isImageFileCandidate(file)) imageFiles.push(file);
        else docFiles.push(file);
      }
      if (imageFiles.length && images.available) addImages(imageFiles, source);
      if (docFiles.length) addDocs(docFiles, source);
    };

    const onPaste = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      const files = [...data?.files ?? []];
      if (!data || !files.length || dialogOpen() || data.getData('text/plain').trim() && [...data.types].includes('text/html')) return;
      event.preventDefault();
      dispatchFiles(files, 'pasted');
    };
    const onDragEnter = (event: DragEvent) => { if (hasFiles(event) && !dialogOpen()) { event.preventDefault(); setDropping(true); } };
    const onDragOver = (event: DragEvent) => { if (hasFiles(event) && !dialogOpen()) { event.preventDefault(); event.dataTransfer!.dropEffect = 'copy'; } };
    const onDragLeave = (event: DragEvent) => { if (!event.relatedTarget) setDropping(false); };
    const onDrop = (event: DragEvent) => {
      setDropping(false);
      if (!hasFiles(event) || dialogOpen()) return;
      event.preventDefault();
      dispatchFiles([...event.dataTransfer!.files]);
    };

    document.addEventListener('paste', onPaste);
    document.addEventListener('dragenter', onDragEnter);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    return () => {
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('dragenter', onDragEnter);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
    };
  }, [enabled, images.available, addImages, docsAvailable, addDocs]);

  return { dropping };
}
