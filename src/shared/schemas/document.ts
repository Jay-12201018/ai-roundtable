import { z } from 'zod';
import { idSchema, timestampSchema } from './common';

/**
 * D184: local document & code file attachments (for discussion messages/goals and project reference libraries).
 * Renderer always sends raw bytes + filename, never a filesystem path. Main sniffs/validates bytes, extracts UTF-8
 * or PDF text locally, caps length explicitly, and persists immutable extracted text in SQLite.
 */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_DOCUMENT_TEXT_CHARS = 80_000;
export const MAX_DOCUMENTS_PER_MESSAGE = 4;
export const MAX_PROJECT_DOCUMENTS = 12;
export const MAX_PROJECT_DOCUMENTS_TOTAL_CHARS = 120_000;
export const MAX_DOCUMENT_NAME_CHARS = 160;

export const documentKindValues = ['pdf', 'markdown', 'text', 'csv', 'json', 'code'] as const;
export const documentKindSchema = z.enum(documentKindValues);
export type DocumentKind = z.infer<typeof documentKindSchema>;

export const documentKindLabels: Record<DocumentKind, string> = {
  pdf: 'PDF',
  markdown: 'Markdown',
  text: '文本',
  csv: '表格',
  json: 'JSON',
  code: '代码',
};

const isBytes = (value: unknown): value is Uint8Array => Object.prototype.toString.call(value) === '[object Uint8Array]';
const documentBytesSchema = z.custom<Uint8Array>(isBytes)
  .refine(bytes => bytes.byteLength >= 1 && bytes.byteLength <= MAX_DOCUMENT_BYTES, 'Document size');

/** Lightweight document metadata carried in RunSnapshot / MessageSnapshot (without full body text). */
export const documentAttachmentSchema = z.object({
  id: idSchema,
  fileName: z.string().min(1).max(MAX_DOCUMENT_NAME_CHARS),
  kind: documentKindSchema,
  byteCount: z.number().int().min(1).max(MAX_DOCUMENT_BYTES),
  charCount: z.number().int().min(1).max(MAX_DOCUMENT_TEXT_CHARS),
  estimatedTokens: z.number().int().min(1),
  pageCount: z.number().int().min(1).max(10_000).optional(),
  truncated: z.boolean(),
}).strict();
export type DocumentAttachment = z.infer<typeof documentAttachmentSchema>;

export const documentAttachmentsSchema = z.array(documentAttachmentSchema).max(MAX_DOCUMENTS_PER_MESSAGE);
export const documentIdsSchema = z.array(idSchema).min(1).max(MAX_DOCUMENTS_PER_MESSAGE)
  .refine(ids => new Set(ids).size === ids.length, 'Duplicate document');
export const projectDocumentIdsSchema = z.array(idSchema).max(MAX_PROJECT_DOCUMENTS)
  .refine(ids => new Set(ids).size === ids.length, 'Duplicate project document');

/** Project-level reference document (Claude Projects style); auto-attached to new discussions when enabled. */
export const projectDocumentSchema = documentAttachmentSchema.extend({
  projectDocumentId: idSchema,
  projectRoomId: idSchema,
  enabled: z.boolean(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
}).strict();
export type ProjectDocument = z.infer<typeof projectDocumentSchema>;

/** Full extracted text loaded on demand when the host previews a document in UI. */
export const documentContentSchema = documentAttachmentSchema.extend({
  contentText: z.string().min(1).max(MAX_DOCUMENT_TEXT_CHARS),
}).strict();
export type DocumentContent = z.infer<typeof documentContentSchema>;

export const addDocumentInputSchema = z.object({
  name: z.string().trim().min(1).max(260),
  bytes: documentBytesSchema,
}).strict();
export type AddDocumentInput = z.infer<typeof addDocumentInputSchema>;

export const getDocumentContentInputSchema = z.object({
  documentId: idSchema,
}).strict();
export type GetDocumentContentInput = z.infer<typeof getDocumentContentInputSchema>;

export const listProjectDocumentsInputSchema = z.object({
  projectRoomId: idSchema,
}).strict();
export type ListProjectDocumentsInput = z.infer<typeof listProjectDocumentsInputSchema>;

export const addProjectDocumentInputSchema = z.object({
  projectRoomId: idSchema,
  name: z.string().trim().min(1).max(260),
  bytes: documentBytesSchema,
}).strict();
export type AddProjectDocumentInput = z.infer<typeof addProjectDocumentInputSchema>;

export const setProjectDocumentEnabledInputSchema = z.object({
  projectDocumentId: idSchema,
  enabled: z.boolean(),
}).strict();
export type SetProjectDocumentEnabledInput = z.infer<typeof setProjectDocumentEnabledInputSchema>;

export const deleteProjectDocumentInputSchema = z.object({
  projectDocumentId: idSchema,
}).strict();
export type DeleteProjectDocumentInput = z.infer<typeof deleteProjectDocumentInputSchema>;

/** Keep only a clean display basename; strips directory components, control chars and illegal labels. */
export function sanitizeDocumentName(rawName: string): string {
  const base = rawName.replace(/\\/gu, '/').split('/').filter(Boolean).at(-1) ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!cleaned) return '未命名文档.txt';
  return cleaned.length > MAX_DOCUMENT_NAME_CHARS ? cleaned.slice(0, MAX_DOCUMENT_NAME_CHARS).trim() || '未命名文档.txt' : cleaned;
}

/** Conservative mixed CJK/ASCII token estimate for lightweight badge display (never used as billing evidence). */
export function estimateDocumentTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.ceil(cjk * 1.3 + other / 3.5));
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
export function isPdfSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_MAGIC.length) return false;
  return PDF_MAGIC.every((byte, idx) => bytes[idx] === byte);
}

const extensionKindMap: Record<string, DocumentKind> = {
  pdf: 'pdf',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  txt: 'text', text: 'text', log: 'text', rst: 'text',
  csv: 'csv', tsv: 'csv',
  json: 'json', jsonl: 'json', jsonc: 'json',
  ts: 'code', tsx: 'code', js: 'code', jsx: 'code', mjs: 'code', cjs: 'code',
  py: 'code', go: 'code', rs: 'code', java: 'code', kt: 'code', kts: 'code', swift: 'code',
  c: 'code', h: 'code', cpp: 'code', hpp: 'code', cc: 'code', cs: 'code',
  rb: 'code', php: 'code', sh: 'code', zsh: 'code', bash: 'code', sql: 'code',
  html: 'code', htm: 'code', css: 'code', scss: 'code', less: 'code',
  xml: 'code', yaml: 'code', yml: 'code', toml: 'code', ini: 'code', conf: 'code', cfg: 'code',
  vue: 'code', svelte: 'code', dart: 'code', scala: 'code', lua: 'code', r: 'code',
  graphql: 'code', gql: 'code', proto: 'code', prisma: 'code', dockerfile: 'code',
};

const specialBasenameKinds: Record<string, DocumentKind> = {
  dockerfile: 'code',
  makefile: 'code',
  readme: 'markdown',
  license: 'text',
};

export const SUPPORTED_DOCUMENT_EXTENSIONS = Object.keys(extensionKindMap);
export const DOCUMENT_ACCEPT_ATTR = SUPPORTED_DOCUMENT_EXTENSIONS.map(ext => `.${ext}`).join(',');

/** Classify a document kind from its sanitized name and PDF byte signature; returns undefined when unsupported. */
export function classifyDocumentKind(fileName: string, isPdfBytes: boolean): DocumentKind | undefined {
  const safe = sanitizeDocumentName(fileName).toLowerCase();
  const dot = safe.lastIndexOf('.');
  const ext = dot > 0 && dot < safe.length - 1 ? safe.slice(dot + 1) : '';
  if (ext === 'pdf') return isPdfBytes ? 'pdf' : undefined;
  if (isPdfBytes) return 'pdf';
  if (ext && ext in extensionKindMap) return extensionKindMap[ext];
  if (safe in specialBasenameKinds) return specialBasenameKinds[safe];
  return undefined;
}
