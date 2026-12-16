import { randomUUID } from 'node:crypto';
import { ContractError } from '../../../shared/contracts/errors';
import { attachmentIdsSchema, imageAttachmentSchema, type ImageAttachment } from '../../../shared/schemas/attachment';
import { idSchema } from '../../../shared/schemas/common';
import {
  documentAttachmentSchema,
  documentContentSchema,
  documentIdsSchema,
  MAX_PROJECT_DOCUMENTS,
  MAX_PROJECT_DOCUMENTS_TOTAL_CHARS,
  projectDocumentIdsSchema,
  projectDocumentSchema,
  type DocumentAttachment,
  type DocumentContent,
  type ProjectDocument,
} from '../../../shared/schemas/document';
import { now, type RepositoryContext } from './context';
import type { RoomAgentRepository } from './RoomAgentRepository';

/** Persists image attachments, parsed document attachments, and project reference libraries. */
export class DocumentAttachmentRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly roomAgents: RoomAgentRepository,
  ) {}

  // D147: images. The bytes are in AttachmentStore's files; this is what they are and who uses them.
  insertAttachment(attachment: ImageAttachment): void {
    this.ctx.assertInitialized();
    const value = imageAttachmentSchema.parse(attachment);
    this.ctx.db.prepare('INSERT OR IGNORE INTO attachments(sha256,media_type,byte_count,created_at) VALUES(?,?,?,?)').run(value.id, value.mediaType, value.byteCount, now());
  }

  getAttachment(id: string): ImageAttachment | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare('SELECT sha256 AS id,media_type AS mediaType,byte_count AS byteCount FROM attachments WHERE sha256=?').get(id);
    return row ? imageAttachmentSchema.parse(row) : undefined;
  }

  /** What the host asked to attach, in that order; anything Main did not store is refused, whatever the page says. */
  assertAttachmentIds(ids: readonly string[] | undefined): string[] {
    if (ids === undefined || ids.length === 0) return [];
    if (!attachmentIdsSchema.safeParse(ids).success || ids.some(id => !this.getAttachment(id))) throw new ContractError('invalid_input', 'attachmentIds');
    return [...ids];
  }

  /** Removes the records nothing uses and answers with what remains. */
  sweepUnusedAttachments(): ImageAttachment[] {
    this.ctx.assertInitialized();
    return this.ctx.transaction(() => {
      this.ctx.db.prepare('DELETE FROM attachments WHERE sha256 NOT IN (SELECT sha256 FROM message_attachments) AND sha256 NOT IN (SELECT sha256 FROM run_task_attachments)').run();
      return (this.ctx.db.prepare('SELECT sha256 AS id,media_type AS mediaType,byte_count AS byteCount FROM attachments').all() as unknown[]).map(row => imageAttachmentSchema.parse(row));
    });
  }

  private attachmentsOf(table: 'message_attachments' | 'run_task_attachments', column: 'message_id' | 'run_id', ownerId: string): ImageAttachment[] {
    return (this.ctx.db.prepare(`SELECT a.sha256 AS id,a.media_type AS mediaType,a.byte_count AS byteCount FROM ${table} l JOIN attachments a ON a.sha256=l.sha256 WHERE l.${column}=? ORDER BY l.position`).all(ownerId) as unknown[]).map(
      row => imageAttachmentSchema.parse(row),
    );
  }

  getMessageAttachments(messageId: string): ImageAttachment[] {
    return this.attachmentsOf('message_attachments', 'message_id', messageId);
  }

  getTaskAttachments(runId: string): ImageAttachment[] {
    this.ctx.assertInitialized();
    return this.attachmentsOf('run_task_attachments', 'run_id', runId);
  }

  // D184: local document & code attachments + project reference libraries.
  private parseDocumentMeta(row: Record<string, unknown>): DocumentAttachment {
    return documentAttachmentSchema.parse({
      id: row.id,
      fileName: row.fileName,
      kind: row.kind,
      byteCount: row.byteCount,
      charCount: row.charCount,
      estimatedTokens: row.estimatedTokens,
      ...(row.pageCount === null || row.pageCount === undefined ? {} : { pageCount: row.pageCount }),
      truncated: row.truncated === 1 || row.truncated === true,
    });
  }

  private parseDocumentContent(row: Record<string, unknown>): DocumentContent {
    return documentContentSchema.parse({
      ...this.parseDocumentMeta(row),
      contentText: row.contentText,
    });
  }

  private parseProjectDocument(row: Record<string, unknown>): ProjectDocument {
    return projectDocumentSchema.parse({
      ...this.parseDocumentMeta(row),
      projectDocumentId: row.projectDocumentId,
      projectRoomId: row.projectRoomId,
      enabled: row.enabled === 1 || row.enabled === true,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }

  insertDocument(input: DocumentContent & { sha256: string }): DocumentAttachment {
    this.ctx.assertInitialized();
    const doc = documentContentSchema.parse({
      id: input.id,
      fileName: input.fileName,
      kind: input.kind,
      byteCount: input.byteCount,
      charCount: input.charCount,
      estimatedTokens: input.estimatedTokens,
      ...(input.pageCount === undefined ? {} : { pageCount: input.pageCount }),
      truncated: input.truncated,
      contentText: input.contentText,
    });
    this.ctx.db
      .prepare(
        `INSERT INTO documents(id,sha256,file_name,doc_kind,byte_count,char_count,estimated_tokens,page_count,truncated,content_text,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(doc.id, input.sha256, doc.fileName, doc.kind, doc.byteCount, doc.charCount, doc.estimatedTokens, doc.pageCount ?? null, doc.truncated ? 1 : 0, doc.contentText, now());
    const { contentText: _contentText, ...meta } = doc;
    return meta;
  }

  getDocument(id: string): DocumentAttachment | undefined {
    this.ctx.assertInitialized();
    if (!idSchema.safeParse(id).success) return undefined;
    const row = this.ctx.db
      .prepare(
        `SELECT id,file_name AS fileName,doc_kind AS kind,byte_count AS byteCount,char_count AS charCount,
      estimated_tokens AS estimatedTokens,page_count AS pageCount,truncated FROM documents WHERE id=?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.parseDocumentMeta(row) : undefined;
  }

  getDocumentContent(id: string): DocumentContent | undefined {
    this.ctx.assertInitialized();
    if (!idSchema.safeParse(id).success) return undefined;
    const row = this.ctx.db
      .prepare(
        `SELECT id,file_name AS fileName,doc_kind AS kind,byte_count AS byteCount,char_count AS charCount,
      estimated_tokens AS estimatedTokens,page_count AS pageCount,truncated,content_text AS contentText FROM documents WHERE id=?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.parseDocumentContent(row) : undefined;
  }

  assertDocumentIds(ids: readonly string[] | undefined): string[] {
    if (ids === undefined || ids.length === 0) return [];
    if (!documentIdsSchema.safeParse(ids).success || ids.some(id => !this.getDocument(id))) {
      throw new ContractError('invalid_input', 'documentIds');
    }
    return [...ids];
  }

  /**
   * D184: resolves which project reference document IDs belong to a new Run.
   * When `explicitIds` is omitted on a project room, all currently enabled project documents are auto-attached
   * (up to MAX_PROJECT_DOCUMENTS & MAX_PROJECT_DOCUMENTS_TOTAL_CHARS). When provided explicitly, Main validates
   * every ID belongs to that project room and respects total char limits.
   */
  resolveProjectDocumentIdsForRoom(projectRoomId: string, explicitIds?: readonly string[]): string[] {
    this.ctx.assertInitialized();
    const room = this.roomAgents.getRoomConfiguration(projectRoomId);
    if (explicitIds === undefined) {
      if (room?.kind !== 'project') return [];
      const rows = this.ctx.db
        .prepare(
          `SELECT d.id,d.char_count AS charCount FROM project_documents pd JOIN documents d ON d.id=pd.document_id
        WHERE pd.project_room_id=? AND pd.enabled=1 ORDER BY pd.created_at,pd.rowid`,
        )
        .all(projectRoomId) as Array<{ id: string; charCount: number }>;
      const chosen: string[] = [];
      let totalChars = 0;
      for (const row of rows) {
        if (chosen.length >= MAX_PROJECT_DOCUMENTS) break;
        if (totalChars + row.charCount > MAX_PROJECT_DOCUMENTS_TOTAL_CHARS) continue;
        chosen.push(row.id);
        totalChars += row.charCount;
      }
      return chosen;
    }
    const parsed = projectDocumentIdsSchema.safeParse(explicitIds);
    if (!parsed.success) throw new ContractError('invalid_input', 'projectDocumentIds');
    if (parsed.data.length === 0) return [];
    if (room?.kind !== 'project') throw new ContractError('invalid_input', 'projectDocumentIds');
    const rows = this.ctx.db
      .prepare(
        `SELECT d.id,d.char_count AS charCount FROM project_documents pd JOIN documents d ON d.id=pd.document_id
      WHERE pd.project_room_id=? AND d.id IN (${parsed.data.map(() => '?').join(',')})`,
      )
      .all(projectRoomId, ...parsed.data) as Array<{ id: string; charCount: number }>;
    if (rows.length !== parsed.data.length) throw new ContractError('invalid_input', 'projectDocumentIds');
    const totalChars = rows.reduce((sum, row) => sum + row.charCount, 0);
    if (totalChars > MAX_PROJECT_DOCUMENTS_TOTAL_CHARS) throw new ContractError('invalid_input', 'projectDocumentIds');
    return [...parsed.data];
  }

  private documentsOf(table: 'message_documents' | 'run_task_documents' | 'run_project_documents', column: 'message_id' | 'run_id', ownerId: string): DocumentAttachment[] {
    const rows = this.ctx.db
      .prepare(
        `SELECT d.id,d.file_name AS fileName,d.doc_kind AS kind,d.byte_count AS byteCount,d.char_count AS charCount,
      d.estimated_tokens AS estimatedTokens,d.page_count AS pageCount,d.truncated
      FROM ${table} l JOIN documents d ON d.id=l.document_id WHERE l.${column}=? ORDER BY l.position`,
      )
      .all(ownerId) as Array<Record<string, unknown>>;
    return rows.map(row => this.parseDocumentMeta(row));
  }

  private documentContentsOf(table: 'message_documents' | 'run_task_documents' | 'run_project_documents', column: 'message_id' | 'run_id', ownerId: string): DocumentContent[] {
    const rows = this.ctx.db
      .prepare(
        `SELECT d.id,d.file_name AS fileName,d.doc_kind AS kind,d.byte_count AS byteCount,d.char_count AS charCount,
      d.estimated_tokens AS estimatedTokens,d.page_count AS pageCount,d.truncated,d.content_text AS contentText
      FROM ${table} l JOIN documents d ON d.id=l.document_id WHERE l.${column}=? ORDER BY l.position`,
      )
      .all(ownerId) as Array<Record<string, unknown>>;
    return rows.map(row => this.parseDocumentContent(row));
  }

  getTaskDocuments(runId: string): DocumentAttachment[] {
    this.ctx.assertInitialized();
    return this.documentsOf('run_task_documents', 'run_id', runId);
  }
  getTaskDocumentContents(runId: string): DocumentContent[] {
    this.ctx.assertInitialized();
    return this.documentContentsOf('run_task_documents', 'run_id', runId);
  }
  getRunProjectDocuments(runId: string): DocumentAttachment[] {
    this.ctx.assertInitialized();
    return this.documentsOf('run_project_documents', 'run_id', runId);
  }
  getRunProjectDocumentContents(runId: string): DocumentContent[] {
    this.ctx.assertInitialized();
    return this.documentContentsOf('run_project_documents', 'run_id', runId);
  }
  getMessageDocuments(messageId: string): DocumentAttachment[] {
    this.ctx.assertInitialized();
    return this.documentsOf('message_documents', 'message_id', messageId);
  }
  getMessageDocumentContents(messageId: string): DocumentContent[] {
    this.ctx.assertInitialized();
    return this.documentContentsOf('message_documents', 'message_id', messageId);
  }

  listProjectDocuments(projectRoomId: string): ProjectDocument[] {
    this.ctx.assertInitialized();
    idSchema.parse(projectRoomId);
    const room = this.roomAgents.getRoomConfiguration(projectRoomId);
    if (!room) throw new ContractError('not_found');
    if (room.kind !== 'project') throw new ContractError('invalid_input', 'roomId');
    const rows = this.ctx.db
      .prepare(
        `SELECT pd.id AS projectDocumentId,pd.project_room_id AS projectRoomId,pd.enabled,pd.created_at AS createdAt,pd.updated_at AS updatedAt,
      d.id,d.file_name AS fileName,d.doc_kind AS kind,d.byte_count AS byteCount,d.char_count AS charCount,
      d.estimated_tokens AS estimatedTokens,d.page_count AS pageCount,d.truncated
      FROM project_documents pd JOIN documents d ON d.id=pd.document_id
      WHERE pd.project_room_id=? ORDER BY pd.created_at,pd.rowid`,
      )
      .all(projectRoomId) as Array<Record<string, unknown>>;
    return rows.map(row => this.parseProjectDocument(row));
  }

  findProjectDocumentBySha256(projectRoomId: string, sha256: string): ProjectDocument | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db
      .prepare(
        `SELECT pd.id AS projectDocumentId,pd.project_room_id AS projectRoomId,pd.enabled,pd.created_at AS createdAt,pd.updated_at AS updatedAt,
      d.id,d.file_name AS fileName,d.doc_kind AS kind,d.byte_count AS byteCount,d.char_count AS charCount,
      d.estimated_tokens AS estimatedTokens,d.page_count AS pageCount,d.truncated
      FROM project_documents pd JOIN documents d ON d.id=pd.document_id
      WHERE pd.project_room_id=? AND d.sha256=? LIMIT 1`,
      )
      .get(projectRoomId, sha256) as Record<string, unknown> | undefined;
    return row ? this.parseProjectDocument(row) : undefined;
  }

  addProjectDocument(projectRoomId: string, documentId: string): ProjectDocument {
    this.ctx.assertInitialized();
    idSchema.parse(projectRoomId);
    idSchema.parse(documentId);
    return this.ctx.transaction(() => {
      const room = this.roomAgents.getRoomConfiguration(projectRoomId);
      if (!room) throw new ContractError('not_found');
      if (room.kind !== 'project') throw new ContractError('invalid_input', 'roomId');
      const doc = this.getDocument(documentId);
      if (!doc) throw new ContractError('not_found');
      const existing = this.listProjectDocuments(projectRoomId);
      if (existing.length >= MAX_PROJECT_DOCUMENTS) throw new ContractError('invalid_input', 'projectDocumentIds');
      const totalChars = existing.reduce((sum, item) => sum + item.charCount, 0);
      if (totalChars + doc.charCount > MAX_PROJECT_DOCUMENTS_TOTAL_CHARS) throw new ContractError('invalid_input', 'projectDocumentIds');
      const projectDocumentId = randomUUID();
      const timestamp = now();
      this.ctx.db.prepare('INSERT INTO project_documents(id,project_room_id,document_id,enabled,created_at,updated_at) VALUES(?,?,?,1,?,?)').run(projectDocumentId, projectRoomId, documentId, timestamp, timestamp);
      return projectDocumentSchema.parse({ ...doc, projectDocumentId, projectRoomId, enabled: true, createdAt: timestamp, updatedAt: timestamp });
    });
  }

  setProjectDocumentEnabled(projectDocumentId: string, enabled: boolean): ProjectDocument {
    this.ctx.assertInitialized();
    idSchema.parse(projectDocumentId);
    const timestamp = now();
    const changed = this.ctx.db.prepare('UPDATE project_documents SET enabled=?,updated_at=? WHERE id=?').run(enabled ? 1 : 0, timestamp, projectDocumentId);
    if (changed.changes !== 1) throw new ContractError('not_found');
    const row = this.ctx.db
      .prepare(
        `SELECT pd.id AS projectDocumentId,pd.project_room_id AS projectRoomId,pd.enabled,pd.created_at AS createdAt,pd.updated_at AS updatedAt,
      d.id,d.file_name AS fileName,d.doc_kind AS kind,d.byte_count AS byteCount,d.char_count AS charCount,
      d.estimated_tokens AS estimatedTokens,d.page_count AS pageCount,d.truncated
      FROM project_documents pd JOIN documents d ON d.id=pd.document_id WHERE pd.id=?`,
      )
      .get(projectDocumentId) as Record<string, unknown> | undefined;
    if (!row) throw new ContractError('not_found');
    return this.parseProjectDocument(row);
  }

  deleteProjectDocument(projectDocumentId: string): void {
    this.ctx.assertInitialized();
    idSchema.parse(projectDocumentId);
    const changed = this.ctx.db.prepare('DELETE FROM project_documents WHERE id=?').run(projectDocumentId);
    if (changed.changes !== 1) throw new ContractError('not_found');
  }

  sweepUnusedDocuments(): number {
    this.ctx.assertInitialized();
    const result = this.ctx.db
      .prepare(
        `DELETE FROM documents
      WHERE id NOT IN (SELECT document_id FROM message_documents)
        AND id NOT IN (SELECT document_id FROM run_task_documents)
        AND id NOT IN (SELECT document_id FROM project_documents)
        AND id NOT IN (SELECT document_id FROM run_project_documents)`,
      )
      .run();
    return result.changes;
  }
}
