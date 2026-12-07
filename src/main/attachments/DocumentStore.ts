import { createHash, randomUUID } from 'node:crypto';
import { extractText } from 'unpdf';
import { ContractError } from '../../shared/contracts/errors';
import {
  MAX_DOCUMENT_TEXT_CHARS,
  addDocumentInputSchema,
  addProjectDocumentInputSchema,
  classifyDocumentKind,
  deleteProjectDocumentInputSchema,
  estimateDocumentTokens,
  getDocumentContentInputSchema,
  isPdfSignature,
  listProjectDocumentsInputSchema,
  sanitizeDocumentName,
  setProjectDocumentEnabledInputSchema,
  type AddDocumentInput,
  type AddProjectDocumentInput,
  type DeleteProjectDocumentInput,
  type DocumentAttachment,
  type DocumentContent,
  type DocumentKind,
  type GetDocumentContentInput,
  type ListProjectDocumentsInput,
  type ProjectDocument,
  type SetProjectDocumentEnabledInput,
} from '../../shared/schemas/document';
import type { ErrorField } from '../../shared/schemas/error';
import type { Database } from '../database/Database';

type ExtractedDocument = {
  sha256: string;
  fileName: string;
  kind: DocumentKind;
  byteCount: number;
  charCount: number;
  estimatedTokens: number;
  pageCount?: number;
  truncated: boolean;
  contentText: string;
};

function validationField(pathSegment: unknown): ErrorField | undefined {
  if (pathSegment === 'bytes') return 'bytes';
  if (pathSegment === 'name') return 'name';
  if (pathSegment === 'projectRoomId') return 'roomId';
  if (pathSegment === 'documentId') return 'documentId';
  if (pathSegment === 'projectDocumentId') return 'projectDocumentId';
  return undefined;
}

/** Avoid splitting a UTF-16 surrogate pair when truncating extracted text at MAX_DOCUMENT_TEXT_CHARS. */
function truncateText(text: string): { contentText: string; truncated: boolean } {
  if (text.length <= MAX_DOCUMENT_TEXT_CHARS) return { contentText: text, truncated: false };
  let end = MAX_DOCUMENT_TEXT_CHARS;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return { contentText: text.slice(0, end), truncated: true };
}

function normalizeLineEndings(text: string): string {
  const withoutBom = text.startsWith('\uFEFF') ? text.slice(1) : text;
  return withoutBom.replace(/\r\n|\r/gu, '\n');
}

async function extractDocument(rawName: string, bytes: Uint8Array, sha256: string): Promise<ExtractedDocument> {
  const fileName = sanitizeDocumentName(rawName);
  const isPdf = isPdfSignature(bytes);
  const kind = classifyDocumentKind(fileName, isPdf);
  if (!kind) throw new ContractError('document_unsupported');

  let rawText: string;
  let pageCount: number | undefined;

  if (kind === 'pdf') {
    let extracted: { totalPages?: number; text?: string | string[] };
    try {
      extracted = await extractText(new Uint8Array(bytes), { mergePages: true });
    } catch {
      throw new ContractError('document_unreadable');
    }
    const merged = Array.isArray(extracted.text) ? extracted.text.join('\n') : String(extracted.text ?? '');
    rawText = normalizeLineEndings(merged.replace(/\u0000/gu, '')).trim();
    if (!rawText) throw new ContractError('document_empty');
    if (typeof extracted.totalPages === 'number' && Number.isInteger(extracted.totalPages) && extracted.totalPages >= 1) {
      pageCount = Math.min(extracted.totalPages, 10_000);
    }
  } else {
    if (bytes.includes(0)) throw new ContractError('document_unreadable');
    let decoded: string;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ContractError('document_unreadable');
    }
    rawText = normalizeLineEndings(decoded);
    if (rawText.trim().length === 0) throw new ContractError('document_empty');
  }

  const { contentText, truncated } = truncateText(rawText);
  if (contentText.trim().length === 0) throw new ContractError('document_empty');

  return {
    sha256,
    fileName,
    kind,
    byteCount: bytes.byteLength,
    charCount: contentText.length,
    estimatedTokens: estimateDocumentTokens(contentText),
    ...(pageCount === undefined ? {} : { pageCount }),
    truncated,
    contentText,
  };
}

/**
 * D184: local document & code attachment store (Main-only).
 * Renderer only hands over raw bytes + display basename; Main validates signatures/UTF-8, extracts PDF text via unpdf,
 * enforces explicit char/quota caps, and persists immutable extracted text in SQLite.
 */
export class DocumentStore {
  constructor(private readonly database: Database) {}

  async addDocument(input: AddDocumentInput): Promise<DocumentAttachment> {
    const parsed = addDocumentInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', validationField(parsed.error.issues[0]?.path[0]));
    const { name, bytes } = parsed.data;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const extracted = await extractDocument(name, bytes, sha256);
    return this.database.insertDocument({ id: randomUUID(), ...extracted });
  }

  getDocumentContent(input: GetDocumentContentInput): DocumentContent {
    const parsed = getDocumentContentInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', validationField(parsed.error.issues[0]?.path[0]));
    const content = this.database.getDocumentContent(parsed.data.documentId);
    if (!content) throw new ContractError('not_found');
    return content;
  }

  listProjectDocuments(input: ListProjectDocumentsInput): ProjectDocument[] {
    const parsed = listProjectDocumentsInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', validationField(parsed.error.issues[0]?.path[0]));
    return this.database.listProjectDocuments(parsed.data.projectRoomId);
  }

  async addProjectDocument(input: AddProjectDocumentInput): Promise<ProjectDocument> {
    const parsed = addProjectDocumentInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', validationField(parsed.error.issues[0]?.path[0]));
    const { projectRoomId, name, bytes } = parsed.data;

    const room = this.database.getRoomConfiguration(projectRoomId);
    if (!room) throw new ContractError('not_found');
    if (room.kind !== 'project') throw new ContractError('invalid_input', 'roomId');

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const existing = this.database.findProjectDocumentBySha256(projectRoomId, sha256);
    if (existing) {
      return existing.enabled ? existing : this.database.setProjectDocumentEnabled(existing.projectDocumentId, true);
    }

    const extracted = await extractDocument(name, bytes, sha256);
    return this.database.transaction(() => {
      const raced = this.database.findProjectDocumentBySha256(projectRoomId, sha256);
      if (raced) {
        return raced.enabled ? raced : this.database.setProjectDocumentEnabled(raced.projectDocumentId, true);
      }
      const meta = this.database.insertDocument({ id: randomUUID(), ...extracted });
      return this.database.addProjectDocument(projectRoomId, meta.id);
    });
  }

  setProjectDocumentEnabled(input: SetProjectDocumentEnabledInput): ProjectDocument {
    const parsed = setProjectDocumentEnabledInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', validationField(parsed.error.issues[0]?.path[0]));
    return this.database.setProjectDocumentEnabled(parsed.data.projectDocumentId, parsed.data.enabled);
  }

  deleteProjectDocument(input: DeleteProjectDocumentInput): void {
    const parsed = deleteProjectDocumentInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', validationField(parsed.error.issues[0]?.path[0]));
    this.database.deleteProjectDocument(parsed.data.projectDocumentId);
  }

  /** At startup, before any window exists, drops draft documents that were never attached to any run, message or project. */
  sweep(): void {
    this.database.sweepUnusedDocuments();
  }
}
