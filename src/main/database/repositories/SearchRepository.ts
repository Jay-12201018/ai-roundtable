import type { ArtifactKind } from '../../../shared/schemas/artifact';
import type { RepositoryContext } from './context';

/** Read-only SQLite FTS5 trigram and fallback LIKE search across messages and artifacts. */
export class SearchRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  /**
   * D183: read-only full-text search across active messages (excluding internal lineup room).
   * Uses FTS5 trigram index when the query has >= 3 characters and falls back to escaped LIKE for 1-2 char queries.
   */
  searchIndexedMessages(input: { query: string; limit: number; includeArchived: boolean }): Array<{
    messageId: string;
    slotId: string | null;
    runId: string;
    roomId: string;
    roomName: string;
    roomKind: 'project' | 'standalone';
    runTitle: string | null;
    runTask: string | null;
    senderName: string;
    content: string;
    updatedAt: string;
    messageNumber: number;
  }> {
    this.ctx.assertInitialized();
    const q = input.query.trim();
    if (!q) return [];
    const limit = Math.max(1, Math.min(50, input.limit));
    const archivedClause = input.includeArchived ? '' : 'AND rm.archived_at IS NULL';
    const activeClause = `(ms.slot_id IS NULL OR ms.active_message_id = m.id)`;
    const numberExpr = `(SELECT COUNT(*) + 1 FROM messages m2 LEFT JOIN message_slots ms2 ON ms2.active_message_id = m2.id
      WHERE m2.run_id = m.run_id AND (ms2.slot_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM message_versions mv2 WHERE mv2.message_id = m2.id))
      AND m2.rowid < m.rowid)`;
    const useFts = [...q].length >= 3;
    if (useFts) {
      const ftsQuery = `"${q.replaceAll('"', '""')}"`;
      return this.ctx.db
        .prepare(
          `
        SELECT m.id AS messageId, mv.slot_id AS slotId, m.run_id AS runId, m.room_id AS roomId,
          rm.name AS roomName, rm.kind AS roomKind, r.title AS runTitle, r.task AS runTask,
          m.sender_name AS senderName, m.content AS content, m.updated_at AS updatedAt,
          ${numberExpr} AS messageNumber
        FROM messages_fts f
        JOIN messages m ON m.id = f.message_id
        JOIN workflow_runs r ON r.id = m.run_id
        JOIN rooms rm ON rm.id = m.room_id
        LEFT JOIN message_versions mv ON mv.message_id = m.id
        LEFT JOIN message_slots ms ON ms.slot_id = mv.slot_id
        WHERE messages_fts MATCH ?
          AND rm.kind IN ('project', 'standalone')
          AND m.status <> 'streaming'
          AND ${activeClause}
          ${archivedClause}
        ORDER BY bm25(messages_fts), m.updated_at DESC
        LIMIT ?
      `,
        )
        .all(ftsQuery, limit) as Array<{
        messageId: string;
        slotId: string | null;
        runId: string;
        roomId: string;
        roomName: string;
        roomKind: 'project' | 'standalone';
        runTitle: string | null;
        runTask: string | null;
        senderName: string;
        content: string;
        updatedAt: string;
        messageNumber: number;
      }>;
    }
    const likePattern = `%${q.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
    return this.ctx.db
      .prepare(
        `
      SELECT m.id AS messageId, mv.slot_id AS slotId, m.run_id AS runId, m.room_id AS roomId,
        rm.name AS roomName, rm.kind AS roomKind, r.title AS runTitle, r.task AS runTask,
        m.sender_name AS senderName, m.content AS content, m.updated_at AS updatedAt,
        ${numberExpr} AS messageNumber
      FROM messages m
      JOIN workflow_runs r ON r.id = m.run_id
      JOIN rooms rm ON rm.id = m.room_id
      LEFT JOIN message_versions mv ON mv.message_id = m.id
      LEFT JOIN message_slots ms ON ms.slot_id = mv.slot_id
      WHERE (m.content LIKE ? ESCAPE '\\' OR m.sender_name LIKE ? ESCAPE '\\')
        AND rm.kind IN ('project', 'standalone')
        AND m.status <> 'streaming'
        AND ${activeClause}
        ${archivedClause}
      ORDER BY m.updated_at DESC
      LIMIT ?
    `,
      )
      .all(likePattern, likePattern, limit) as Array<{
      messageId: string;
      slotId: string | null;
      runId: string;
      roomId: string;
      roomName: string;
      roomKind: 'project' | 'standalone';
      runTitle: string | null;
      runTask: string | null;
      senderName: string;
      content: string;
      updatedAt: string;
      messageNumber: number;
    }>;
  }

  /**
   * D183: read-only full-text search across latest valid artifact versions.
   */
  searchIndexedArtifacts(input: { query: string; limit: number; includeArchived: boolean }): Array<{
    versionId: string;
    artifactId: string;
    artifactKind: ArtifactKind;
    runId: string;
    roomId: string;
    roomName: string;
    roomKind: 'project' | 'standalone';
    runTitle: string | null;
    runTask: string | null;
    artifactTitle: string;
    contentJson: string;
    updatedAt: string;
  }> {
    this.ctx.assertInitialized();
    const q = input.query.trim();
    if (!q) return [];
    const limit = Math.max(1, Math.min(50, input.limit));
    const archivedClause = input.includeArchived ? '' : 'AND rm.archived_at IS NULL';
    const latestValidClause = `v.version_number = (SELECT MAX(v2.version_number) FROM artifact_versions v2 WHERE v2.artifact_id = v.artifact_id AND v2.validation = 'valid')`;
    const useFts = [...q].length >= 3;
    if (useFts) {
      const ftsQuery = `"${q.replaceAll('"', '""')}"`;
      return this.ctx.db
        .prepare(
          `
        SELECT v.id AS versionId, v.artifact_id AS artifactId, a.kind AS artifactKind, v.run_id AS runId, a.room_id AS roomId,
          rm.name AS roomName, rm.kind AS roomKind, r.title AS runTitle, r.task AS runTask,
          COALESCE(json_extract(v.content_json, '$.title'), '') AS artifactTitle,
          v.content_json AS contentJson, v.updated_at AS updatedAt
        FROM artifacts_fts f
        JOIN artifact_versions v ON v.id = f.version_id
        JOIN artifacts a ON a.id = v.artifact_id
        JOIN workflow_runs r ON r.id = v.run_id
        JOIN rooms rm ON rm.id = a.room_id
        WHERE artifacts_fts MATCH ?
          AND rm.kind IN ('project', 'standalone')
          AND v.validation = 'valid'
          AND ${latestValidClause}
          ${archivedClause}
        ORDER BY bm25(artifacts_fts), v.updated_at DESC
        LIMIT ?
      `,
        )
        .all(ftsQuery, limit) as Array<{
        versionId: string;
        artifactId: string;
        artifactKind: ArtifactKind;
        runId: string;
        roomId: string;
        roomName: string;
        roomKind: 'project' | 'standalone';
        runTitle: string | null;
        runTask: string | null;
        artifactTitle: string;
        contentJson: string;
        updatedAt: string;
      }>;
    }
    const likePattern = `%${q.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
    return this.ctx.db
      .prepare(
        `
      SELECT v.id AS versionId, v.artifact_id AS artifactId, a.kind AS artifactKind, v.run_id AS runId, a.room_id AS roomId,
        rm.name AS roomName, rm.kind AS roomKind, r.title AS runTitle, r.task AS runTask,
        COALESCE(json_extract(v.content_json, '$.title'), '') AS artifactTitle,
        v.content_json AS contentJson, v.updated_at AS updatedAt
      FROM artifact_versions v
      JOIN artifacts a ON a.id = v.artifact_id
      JOIN workflow_runs r ON r.id = v.run_id
      JOIN rooms rm ON rm.id = a.room_id
      WHERE v.content_json LIKE ? ESCAPE '\\'
        AND rm.kind IN ('project', 'standalone')
        AND v.validation = 'valid'
        AND ${latestValidClause}
        ${archivedClause}
      ORDER BY v.updated_at DESC
      LIMIT ?
    `,
      )
      .all(likePattern, limit) as Array<{
      versionId: string;
      artifactId: string;
      artifactKind: ArtifactKind;
      runId: string;
      roomId: string;
      roomName: string;
      roomKind: 'project' | 'standalone';
      runTitle: string | null;
      runTask: string | null;
      artifactTitle: string;
      contentJson: string;
      updatedAt: string;
    }>;
  }
}
