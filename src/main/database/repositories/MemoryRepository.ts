import type { StreamChatInput as StreamChatInputRecord } from '../../../shared/contracts/provider';
import type { Memory, MemoryListInput, MemorySettings, ProjectMemorySettings } from '../../../shared/schemas/memory';
import { now, type RepositoryContext } from './context';

/** Persists global/project memory settings, memory items, and memory organizer requests. */
export class MemoryRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  getMemorySettings(): MemorySettings {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare('SELECT enabled FROM memory_settings WHERE id=1').get() as { enabled: number };
    return { enabled: row.enabled === 1 };
  }

  setMemoryEnabled(enabled: boolean): MemorySettings {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('UPDATE memory_settings SET enabled=?,updated_at=? WHERE id=1').run(enabled ? 1 : 0, now());
    return this.getMemorySettings();
  }

  getProjectMemorySettings(projectRoomId: string): ProjectMemorySettings | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db
      .prepare(
        `SELECT r.id AS projectRoomId,COALESCE(s.use_global_memory,1) AS useGlobalMemory
      FROM rooms r LEFT JOIN project_memory_settings s ON s.project_room_id=r.id WHERE r.id=? AND r.kind='project'`,
      )
      .get(projectRoomId) as { projectRoomId: string; useGlobalMemory: number } | undefined;
    return row && { projectRoomId: row.projectRoomId, useGlobalMemory: row.useGlobalMemory === 1 };
  }

  setProjectUseGlobalMemory(projectRoomId: string, useGlobalMemory: boolean): ProjectMemorySettings | undefined {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare(
        `INSERT INTO project_memory_settings(project_room_id,use_global_memory,updated_at) VALUES(?,?,?)
      ON CONFLICT(project_room_id) DO UPDATE SET use_global_memory=excluded.use_global_memory,updated_at=excluded.updated_at`,
      )
      .run(projectRoomId, useGlobalMemory ? 1 : 0, timestamp);
    return this.getProjectMemorySettings(projectRoomId);
  }

  private mapMemoryRow(row: Record<string, unknown>): Memory {
    const sourceContext =
      row.sourceType === 'message' && row.sourceMessageId !== null
        ? {
            discussionName: String(row.sourceDiscussionName),
            messageId: String(row.sourceMessageId),
            messagePreview: String(row.sourceMessageContent ?? '').slice(0, 240),
            messageCreatedAt: String(row.sourceMessageCreatedAt),
          }
        : row.sourceType === 'task' && row.sourceRunId !== null
          ? {
              discussionName: String(row.sourceDiscussionName),
              messageId: String(row.sourceRunId),
              messagePreview: String(row.sourceRunTask ?? '').slice(0, 240),
              messageCreatedAt: String(row.sourceRunCreatedAt),
            }
          : undefined;
    return {
      id: row.id,
      scope: row.scope,
      projectRoomId: row.projectRoomId ?? null,
      content: row.content,
      sourceType: row.sourceType,
      sourceRoomId: row.sourceRoomId ?? null,
      sourceRunId: row.sourceRunId ?? null,
      sourceMessageId: row.sourceMessageId ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      ...(sourceContext ? { sourceContext } : {}),
    } as Memory;
  }

  listMemories(input: MemoryListInput = {}): Memory[] {
    this.ctx.assertInitialized();
    const scope = input.scope;
    const projectRoomId = input.projectRoomId;
    const rows = this.ctx.db
      .prepare(
        `SELECT m.id,m.scope,m.project_room_id AS projectRoomId,m.content,m.source_type AS sourceType,
      m.source_room_id AS sourceRoomId,m.source_run_id AS sourceRunId,m.source_message_id AS sourceMessageId,m.created_at AS createdAt,m.updated_at AS updatedAt,
      source_room.name AS sourceDiscussionName,source_message.content AS sourceMessageContent,source_message.created_at AS sourceMessageCreatedAt,
      source_run.task AS sourceRunTask,source_run.created_at AS sourceRunCreatedAt
      FROM memories m
      LEFT JOIN rooms source_room ON source_room.id=m.source_room_id
      LEFT JOIN messages source_message ON source_message.id=m.source_message_id
      LEFT JOIN workflow_runs source_run ON source_run.id=m.source_run_id
      WHERE (? IS NULL OR m.scope=?) AND (? IS NULL OR m.project_room_id=? )
      ORDER BY CASE WHEN m.scope='global' THEN 0 ELSE 1 END,m.created_at,m.id`,
      )
      .all(scope ?? null, scope ?? null, projectRoomId ?? null, projectRoomId ?? null) as Array<Record<string, unknown>>;
    return rows.map(row => this.mapMemoryRow(row));
  }

  insertMemory(input: Omit<Memory, 'createdAt' | 'updatedAt'>): Memory {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare(
        `INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(input.id, input.scope, input.projectRoomId, input.content, input.sourceType, input.sourceRoomId, input.sourceRunId ?? null, input.sourceMessageId, timestamp, timestamp);
    return this.getMemory(input.id)!;
  }

  getMemory(id: string): Memory | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db
      .prepare(
        `SELECT m.id,m.scope,m.project_room_id AS projectRoomId,m.content,m.source_type AS sourceType,
      m.source_room_id AS sourceRoomId,m.source_run_id AS sourceRunId,m.source_message_id AS sourceMessageId,m.created_at AS createdAt,m.updated_at AS updatedAt,
      source_room.name AS sourceDiscussionName,source_message.content AS sourceMessageContent,source_message.created_at AS sourceMessageCreatedAt,
      source_run.task AS sourceRunTask,source_run.created_at AS sourceRunCreatedAt
      FROM memories m
      LEFT JOIN rooms source_room ON source_room.id=m.source_room_id
      LEFT JOIN messages source_message ON source_message.id=m.source_message_id
      LEFT JOIN workflow_runs source_run ON source_run.id=m.source_run_id
      WHERE m.id=?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return;
    return this.mapMemoryRow(row);
  }

  updateMemoryContent(id: string, content: string): Memory | undefined {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('UPDATE memories SET content=?,updated_at=? WHERE id=?').run(content, now(), id);
    return this.getMemory(id);
  }

  updateMemoryWithSource(id: string, content: string, sourceRoomId: string, sourceMessageId: string): Memory | undefined {
    this.ctx.assertInitialized();
    this.ctx.db
      .prepare("UPDATE memories SET content=?,source_type='message',source_room_id=?,source_run_id=NULL,source_message_id=?,updated_at=? WHERE id=?")
      .run(content, sourceRoomId, sourceMessageId, now(), id);
    return this.getMemory(id);
  }

  updateMemoryWithTaskSource(id: string, content: string, sourceRoomId: string, sourceRunId: string): Memory | undefined {
    this.ctx.assertInitialized();
    this.ctx.db
      .prepare("UPDATE memories SET content=?,source_type='task',source_room_id=?,source_run_id=?,source_message_id=NULL,updated_at=? WHERE id=?")
      .run(content, sourceRoomId, sourceRunId, now(), id);
    return this.getMemory(id);
  }

  insertMemoryOrganizerRequest(request: { requestId: string; runId: string; agentId: string; providerId: string; modelId: string; inputSnapshot: StreamChatInputRecord }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare("INSERT INTO memory_organizer_requests(request_id,run_id,agent_id,provider_id,model_id,status,input_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,'generating',?,?,?)")
      .run(request.requestId, request.runId, request.agentId, request.providerId, request.modelId, JSON.stringify(request.inputSnapshot), timestamp, timestamp);
  }

  finishMemoryOrganizerRequest(requestId: string, status: 'completed' | 'invalid' | 'failed' | 'aborted', outputText: string): void {
    this.ctx.assertInitialized();
    this.ctx.db
      .prepare("UPDATE memory_organizer_requests SET status=?,output_text=?,updated_at=? WHERE request_id=? AND status='generating'")
      .run(status, outputText.slice(0, 4096), now(), requestId);
  }

  deleteMemory(id: string): void {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('DELETE FROM memories WHERE id=?').run(id);
  }
}
