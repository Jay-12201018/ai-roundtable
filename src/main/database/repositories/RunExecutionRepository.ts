import { z } from 'zod';
import type { RoomMessagePage, RoomMessagePageInput, RoomRunPage, RoomRunPageInput, StandaloneDiscussion } from '../../../shared/contracts/configuration';
import { ContractError } from '../../../shared/contracts/errors';
import { idSchema, sequenceSchema } from '../../../shared/schemas/common';
import type { ApiError } from '../../../shared/schemas/error';
import { createAttemptInputSchema, eventPageInputSchema, messagePageInputSchema, requestAttemptSchema, storedRunSchema, type CreateAttemptInput, type ExecutionMetadata, type MessageCursor, type RequestAttempt } from '../../../shared/schemas/persistence';
import { DEFAULT_OUTPUT_TOKEN_LIMIT, runEventSchema } from '../../../shared/schemas/run';
import { turnStatusValues } from '../../../shared/types/run';
import { classifyInterruptedRuns } from '../recovery/classifyInterruptedRuns';
import type { MessageRecord, PersistedRunEvent, RunEventRecord, RunRecord, TurnRecord, VersionInput, VersionRecord } from '../types';
import type { ArtifactRepository } from './ArtifactRepository';
import { now, readRun, requireRun, type RepositoryContext } from './context';
import type { DocumentAttachmentRepository } from './DocumentAttachmentRepository';
import type { HostActionRepository } from './HostActionRepository';
import type { RoomAgentRepository } from './RoomAgentRepository';
import {
  queryLatestTurnFailure,
  queryRoomMessages,
  queryRoomRuns,
  queryStandalone,
  turnFromRow,
  versionFromRow,
  versionSelect,
  type RawEvent,
  type RawMessage,
  type RawTurn,
  type RawVersion,
} from './runExecutionHelpers';

type RunExecutionFacadeHooks = {
  getMessage: (id: string) => MessageRecord | undefined;
  getRunEventSequence: (runId: string) => number;
};

/** Persists workflow runs, turns, messages, versions, attempts, events, and recovery/pagination queries. */
export class RunExecutionRepository {
  private readonly facade: RunExecutionFacadeHooks;

  constructor(
    private readonly ctx: RepositoryContext,
    private readonly hostActions: HostActionRepository,
    private readonly roomAgents: RoomAgentRepository,
    private readonly docAttachments: DocumentAttachmentRepository,
    private readonly artifacts: ArtifactRepository,
    facade?: RunExecutionFacadeHooks,
  ) {
    this.facade = facade ?? {
      getMessage: id => this.getMessage(id),
      getRunEventSequence: runId => this.getRunEventSequence(runId),
    };
  }

  insertRun(
    run: Omit<Pick<RunRecord, 'id' | 'roomId' | 'status' | 'workflowSnapshot'>, 'status'> & { status: string } & Partial<ExecutionMetadata>,
    attachmentIds: readonly string[] = [],
    artifactVersionIds: readonly string[] = [],
    documentIds: readonly string[] = [],
    projectDocumentIds?: readonly string[],
  ): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    const value = storedRunSchema.parse({
      id: run.id,
      roomId: run.roomId,
      status: run.status,
      workflowSnapshot: run.workflowSnapshot,
      lastError: null,
      task: run.task ?? null,
      membersSnapshot: run.membersSnapshot ?? null,
      nextTurnIndex: run.nextTurnIndex ?? null,
      elapsedExecutionMs: run.elapsedExecutionMs ?? null,
      mode: run.mode ?? 'automatic',
      maxTurns: run.maxTurns ?? 12,
      maxDurationMs: run.maxDurationMs ?? 300000,
      outputTokenLimit: run.outputTokenLimit ?? DEFAULT_OUTPUT_TOKEN_LIMIT,
      currentTurnId: null,
      currentAgentId: null,
      startedAt: null,
      finishedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const validatedDocumentIds = this.docAttachments.assertDocumentIds(documentIds);
    const resolvedProjectDocumentIds = this.docAttachments.resolveProjectDocumentIdsForRoom(value.roomId, projectDocumentIds);
    this.ctx.db
      .prepare('INSERT INTO workflow_runs(id,room_id,status,mode,workflow_snapshot,max_turns,max_duration_ms,output_token_limit,created_at,updated_at,task,members_snapshot,next_turn_index,elapsed_execution_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(value.id, value.roomId, value.status, value.mode, JSON.stringify(value.workflowSnapshot), value.maxTurns, value.maxDurationMs, value.outputTokenLimit, timestamp, timestamp, value.task, value.membersSnapshot === null ? null : JSON.stringify(value.membersSnapshot), value.nextTurnIndex, value.elapsedExecutionMs);
    attachmentIds.forEach((id, position) => this.ctx.db.prepare('INSERT INTO run_task_attachments(run_id,position,sha256) VALUES(?,?,?)').run(value.id, position, id));
    validatedDocumentIds.forEach((id, position) => this.ctx.db.prepare('INSERT INTO run_task_documents(run_id,position,document_id) VALUES(?,?,?)').run(value.id, position, id));
    resolvedProjectDocumentIds.forEach((id, position) => this.ctx.db.prepare('INSERT INTO run_project_documents(run_id,position,document_id) VALUES(?,?,?)').run(value.id, position, id));
    this.artifacts.insertDiscussionArtifactRefs(value.id, artifactVersionIds);
  }

  updateRun(id: string, patch: { maxDurationMs?: number; status?: string; mode?: 'automatic' | 'step'; currentTurnId?: string | null; currentAgentId?: string | null; startedAt?: string | null; finishedAt?: string | null; lastError?: string | null }): void {
    this.ctx.assertInitialized();
    const fields: string[] = [];
    const values: unknown[] = [];
    if (patch.mode !== undefined) z.enum(['automatic', 'step']).parse(patch.mode);
    if (patch.maxDurationMs !== undefined) sequenceSchema.refine(value => value > 0).parse(patch.maxDurationMs);
    const mapping = { maxDurationMs: 'max_duration_ms', status: 'status', mode: 'mode', currentTurnId: 'current_turn_id', currentAgentId: 'current_agent_id', startedAt: 'started_at', finishedAt: 'finished_at', lastError: 'last_error' } as const;
    for (const [key, column] of Object.entries(mapping)) {
      const value = patch[key as keyof typeof patch];
      if (value === undefined) continue;
      fields.push(`${column} = ?`);
      values.push(value);
    }
    if (fields.length === 0) return;
    fields.push('updated_at = ?');
    values.push(now(), id);
    this.ctx.db.prepare(`UPDATE workflow_runs SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  getRun(id: string): RunRecord | undefined {
    return readRun(this.ctx, id);
  }

  /** D180: update a discussion's display title (auto-distilled when `onlyIfUnset` is true, or explicit host rename). */
  updateRunTitle(id: string, title: string, options?: { onlyIfUnset?: boolean }): boolean {
    this.ctx.assertInitialized();
    idSchema.parse(id);
    const cleaned = title.trim();
    if (!cleaned || cleaned.length > 80) throw new ContractError('invalid_input', 'title');
    return this.ctx.transaction(() => {
      const sql = options?.onlyIfUnset ? 'UPDATE workflow_runs SET title = ?, updated_at = ? WHERE id = ? AND title IS NULL' : 'UPDATE workflow_runs SET title = ?, updated_at = ? WHERE id = ?';
      const result = this.ctx.db.prepare(sql).run(cleaned, now(), id);
      return result.changes > 0;
    });
  }

  updateRunProgress(id: string, patch: { elapsedExecutionMs?: number; nextTurnIndex?: number }): void {
    const parsed = z.object({ elapsedExecutionMs: sequenceSchema.optional(), nextTurnIndex: sequenceSchema.optional() }).strict().parse(patch);
    this.ctx.transaction(() => {
      const run = this.getRun(id);
      if (!run) throw new Error('Run not found');
      for (const key of ['elapsedExecutionMs', 'nextTurnIndex'] as const) {
        const value = parsed[key];
        if (value === undefined) continue;
        if (run[key] === null || value < run[key]) throw new Error('Progress must preserve unknown history and remain monotonic');
        this.ctx.db.prepare(`UPDATE workflow_runs SET ${key === 'elapsedExecutionMs' ? 'elapsed_execution_ms' : 'next_turn_index'}=?,updated_at=? WHERE id=?`).run(value, now(), id);
      }
    });
  }

  markInFlightRunsInterrupted(): number {
    this.ctx.assertInitialized();
    const timestamp = now();
    const result = this.ctx.db.transaction(() => {
      const runs = this.ctx.db.prepare('SELECT id,status FROM workflow_runs').all() as Array<{ id: string; status: string }>;
      const ids = classifyInterruptedRuns(runs);
      for (const id of ids) {
        this.ctx.db.prepare("UPDATE workflow_runs SET status='interrupted',current_turn_id=NULL,current_agent_id=NULL,updated_at=?,finished_at=? WHERE id=?").run(timestamp, timestamp, id);
        this.ctx.db.prepare("UPDATE turns SET status='interrupted',updated_at=? WHERE run_id=? AND status IN ('running','pending','queued')").run(timestamp, id);
        this.ctx.db.prepare("UPDATE request_attempts SET status='interrupted',updated_at=?,finished_at=? WHERE run_id=? AND status IN ('running','pending','queued')").run(timestamp, timestamp, id);
        this.ctx.db.prepare("UPDATE messages SET status='aborted',updated_at=? WHERE run_id=? AND status='streaming'").run(timestamp, id);
        this.appendRunEvent({ runId: id, protocolVersion: 1, type: 'run_state_changed', payload: { status: 'interrupted' }, timestamp });
      }
      // A version regeneration does not change Run status; any request still open at startup was interrupted.
      this.ctx.db.prepare("UPDATE request_attempts SET status='interrupted',updated_at=?,finished_at=? WHERE status IN ('running','pending','queued')").run(timestamp, timestamp);
      // An interrupted request reached the provider or may have: its usage stays unknown, never zero.
      this.ctx.db.prepare("UPDATE request_usage SET state='unknown',updated_at=? WHERE state='in_flight'").run(timestamp);
      // R13B: a summary request open at startup was interrupted the same way; it is never resent automatically.
      this.ctx.db.prepare("UPDATE summary_requests SET status='interrupted',updated_at=? WHERE status='generating'").run(timestamp);
      // R14: an artifact request too; its version keeps the partial output and stays unvalidated.
      this.ctx.db.prepare("UPDATE artifact_requests SET status='interrupted',updated_at=? WHERE status='generating'").run(timestamp);
      // D149: a scheduling request too; the round stays open and a new host message or a retry carries on from its queue.
      this.ctx.db.prepare("UPDATE group_chat_schedule_requests SET status='interrupted',updated_at=? WHERE status='generating'").run(timestamp);
      // D176: a memory organizer request open at startup was interrupted; it is never resent automatically.
      this.ctx.db.prepare("UPDATE memory_organizer_requests SET status='interrupted',updated_at=? WHERE status='generating'").run(timestamp);
      // D186: any in-flight parallel blind batch or synthesis request open at startup is closed safely.
      this.ctx.db.prepare("UPDATE group_chat_blind_batches SET status='aborted',updated_at=? WHERE status='running'").run(timestamp);
      this.ctx.db.prepare("UPDATE group_chat_blind_batches SET analysis_status='failed',analysis_error=COALESCE(analysis_error,'应用退出时分析被中断'),updated_at=? WHERE analysis_status='generating'").run(timestamp);
      this.ctx.db.prepare("UPDATE messages SET status='aborted',updated_at=? WHERE status='streaming' AND run_id IS NOT NULL").run(timestamp);
      return ids.length;
    })();
    return result;
  }

  /**
   * A host-directed Turn references its host action: a pending Override, consumed here, or the latest continuation
   * (D111), whose next answering member it must be. Either way it is not a plan Turn.
   */
  insertTurn(turn: { id: string; runId: string; agentId: string; status: string; requestId: string; turnIndex: number; overrideActionId?: string; continuationId?: string }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db.transaction(() => {
      const run = this.getRun(turn.runId);
      const agent = this.ctx.db.prepare('SELECT room_id FROM agents WHERE id=?').get(turn.agentId) as { room_id: string } | undefined;
      if (!run || agent?.room_id !== run.roomId || (run.nextTurnIndex !== null && run.nextTurnIndex !== turn.turnIndex) || (turn.overrideActionId !== undefined && turn.continuationId !== undefined)) {
        throw new Error('Invalid Turn allocation');
      }
      if (turn.overrideActionId !== undefined) {
        const action = this.hostActions.getHostAction(turn.overrideActionId);
        if (!action || action.runId !== turn.runId || action.kind !== 'setOverride' || action.status !== 'pending' || action.agentId !== turn.agentId) throw new Error('Invalid Turn allocation');
      }
      if (turn.continuationId !== undefined) {
        const continuation = this.hostActions.listContinuations(turn.runId).at(-1);
        const answered = continuation ? (this.ctx.db.prepare('SELECT COUNT(*) FROM turns WHERE run_id=? AND override_action_id=?').pluck().get(turn.runId, continuation.actionId) as number) : 0;
        if (!continuation || continuation.actionId !== turn.continuationId || continuation.agentIds[answered] !== turn.agentId) throw new Error('Invalid Turn allocation');
      }
      this.ctx.db.prepare('INSERT INTO turns(id, run_id, agent_id, status, request_id, turn_index, created_at, updated_at, override_action_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(turn.id, turn.runId, turn.agentId, turn.status, turn.requestId, turn.turnIndex, timestamp, timestamp, turn.overrideActionId ?? turn.continuationId ?? null);
      if (turn.overrideActionId !== undefined) this.ctx.db.prepare("UPDATE host_actions SET status='consumed',turn_id=?,updated_at=? WHERE id=?").run(turn.id, timestamp, turn.overrideActionId);
      if (run.nextTurnIndex !== null) this.ctx.db.prepare('UPDATE workflow_runs SET next_turn_index=next_turn_index+1,updated_at=? WHERE id=?').run(timestamp, turn.runId);
    }).immediate();
  }

  updateTurn(id: string, patch: { status?: string; partialContent?: string }): void {
    this.ctx.assertInitialized();
    const fields: string[] = [];
    const values: unknown[] = [];
    if (patch.status !== undefined) { fields.push('status = ?'); values.push(patch.status); }
    if (patch.partialContent !== undefined) { fields.push('partial_content = ?'); values.push(patch.partialContent); }
    if (fields.length === 0) return;
    fields.push('updated_at = ?');
    values.push(now(), id);
    this.ctx.db.prepare(`UPDATE turns SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  listTurns(runId: string): TurnRecord[] {
    this.ctx.assertInitialized();
    const rows = this.ctx.db.prepare('SELECT id, run_id, agent_id, status, request_id, turn_index, partial_content, override_action_id FROM turns WHERE run_id = ? ORDER BY turn_index').all(runId) as RawTurn[];
    return rows.map(turnFromRow);
  }

  getTurn(id: string): TurnRecord | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare('SELECT id, run_id, agent_id, status, request_id, turn_index, partial_content, override_action_id FROM turns WHERE id = ?').get(id) as RawTurn | undefined;
    return row ? turnFromRow(row) : undefined;
  }

  insertMessage(message: MessageRecord, version: VersionInput = {}): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db.transaction(() => {
      const run = this.getRun(message.runId);
      if (!run || run.roomId !== message.roomId || (message.turnId && this.getTurn(message.turnId)?.runId !== message.runId)) throw new Error('Invalid Message identity');
      const slotId = message.turnId ?? version.slotId ?? message.id;
      const slot = this.ctx.db.prepare('SELECT run_id AS runId,turn_id AS turnId,active_message_id AS activeMessageId FROM message_slots WHERE slot_id=?').get(slotId) as { runId: string; turnId: string | null; activeMessageId: string } | undefined;
      if (version.slotId !== undefined && ((message.turnId !== undefined && version.slotId !== message.turnId) || !slot)) throw new Error('Invalid Message version');
      if (slot && (slot.runId !== message.runId || (slot.turnId ?? undefined) !== message.turnId)) throw new Error('Invalid Message version');
      const parent = slot ? version.parentMessageId ?? slot.activeMessageId : undefined;
      if (version.parentMessageId !== undefined && (!slot || this.ctx.db.prepare('SELECT slot_id FROM message_versions WHERE message_id=?').pluck().get(version.parentMessageId) !== slotId)) throw new Error('Invalid Message version');
      if (version.basis !== undefined) z.array(idSchema).max(4096).parse(version.basis);
      const key = this.ctx.db.prepare("UPDATE persistence_counters SET value=value+1 WHERE name='message' RETURNING value").pluck().get() as number;
      this.ctx.db.prepare('INSERT INTO messages(id,room_id,run_id,turn_id,sender_type,sender_name,content,status,created_at,updated_at,sort_key,parent_version_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(message.id, message.roomId, message.runId, message.turnId ?? null, message.senderType, message.senderName, message.content, message.status ?? 'completed', timestamp, timestamp, key, parent ?? null);
      const number = slot ? (this.ctx.db.prepare('SELECT MAX(version_number) FROM message_versions WHERE slot_id=?').pluck().get(slotId) as number) + 1 : 1;
      this.ctx.db.prepare('INSERT INTO message_versions(message_id,run_id,slot_id,version_number,origin,action_id,basis_json) VALUES(?,?,?,?,?,?,?)').run(message.id, message.runId, slotId, number, version.origin ?? (slot ? 'retry' : 'original'), version.actionId ?? null, version.basis === undefined ? null : JSON.stringify(version.basis));
      if (!slot) this.ctx.db.prepare('INSERT INTO message_slots(slot_id,run_id,turn_id,active_message_id,updated_at) VALUES(?,?,?,?,?)').run(slotId, message.runId, message.turnId ?? null, message.id, timestamp);
      else if (version.activate !== false) this.ctx.db.prepare('UPDATE message_slots SET active_message_id=?,updated_at=? WHERE slot_id=?').run(message.id, timestamp, slotId);
      message.attachments?.forEach((attachment, position) => this.ctx.db.prepare('INSERT INTO message_attachments(message_id,position,sha256) VALUES(?,?,?)').run(message.id, position, attachment.id));
      message.documents?.forEach((doc, position) => this.ctx.db.prepare('INSERT INTO message_documents(message_id,position,document_id) VALUES(?,?,?)').run(message.id, position, doc.id));
    }).immediate();
  }

  /** Select one existing version as its slot's effective version; history rows are never rewritten. */
  activateVersion(messageId: string): void {
    this.ctx.assertInitialized();
    idSchema.parse(messageId);
    const result = this.ctx.db.prepare('UPDATE message_slots SET active_message_id=?,updated_at=? WHERE slot_id=(SELECT slot_id FROM message_versions WHERE message_id=?)').run(messageId, now(), messageId);
    if (result.changes !== 1) throw new Error('Message version not found');
  }

  getVersion(messageId: string): VersionRecord | undefined {
    this.ctx.assertInitialized();
    idSchema.parse(messageId);
    const row = this.ctx.db.prepare(`${versionSelect} WHERE v.message_id=?`).get(messageId) as RawVersion | undefined;
    return row ? versionFromRow(row) : undefined;
  }

  listVersions(runId: string): VersionRecord[] {
    requireRun(this.ctx, runId);
    return (this.ctx.db.prepare(`${versionSelect} WHERE v.run_id=? ORDER BY m.sort_key`).all(runId) as RawVersion[]).map(versionFromRow);
  }

  updateMessage(id: string, content: string, status = 'streaming'): void {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('UPDATE messages SET content = ?, status = ?, updated_at = ? WHERE id = ?').run(content, status, now(), id);
  }

  /** D181: persist real provider reasoning text alongside a streaming/completed message. */
  updateMessageReasoning(id: string, reasoning: string): void {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('UPDATE messages SET reasoning_text = ?, updated_at = ? WHERE id = ?').run(reasoning || null, now(), id);
  }

  getMessage(id: string): MessageRecord | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare('SELECT id, room_id, run_id, turn_id, sender_type, sender_name, content, reasoning_text, status FROM messages WHERE id = ?').get(id) as RawMessage | undefined;
    if (!row) return undefined;
    const attachments = this.docAttachments.getMessageAttachments(id);
    const documents = this.docAttachments.getMessageDocuments(id);
    return {
      id: row.id,
      roomId: row.room_id,
      runId: row.run_id,
      turnId: row.turn_id ?? undefined,
      senderType: row.sender_type,
      senderName: row.sender_name,
      content: row.content,
      status: row.status,
      ...(attachments.length ? { attachments } : {}),
      ...(documents.length ? { documents } : {}),
      ...(row.reasoning_text ? { reasoning: row.reasoning_text } : {}),
    };
  }

  listMessages(roomId: string): MessageRecord[] {
    this.ctx.assertInitialized();
    const rows = this.ctx.db.prepare('SELECT id, room_id, run_id, turn_id, sender_type, sender_name, content, status, created_at, updated_at FROM messages WHERE room_id = ? ORDER BY created_at, rowid').all(roomId) as RawMessage[];
    return rows.map(row => ({ id: row.id, roomId: row.room_id, runId: row.run_id, turnId: row.turn_id ?? undefined, senderType: row.sender_type, senderName: row.sender_name, content: row.content, status: row.status }));
  }

  createAttempt(input: CreateAttemptInput): RequestAttempt {
    const attempt = createAttemptInputSchema.parse(input);
    return this.ctx.transaction(() => {
      const turn = this.getTurn(attempt.turnId);
      const message = this.getMessage(attempt.messageId);
      const previous = this.ctx.db.prepare('SELECT MAX(attempt_index) AS last FROM request_attempts WHERE turn_id=?').get(attempt.turnId) as { last: number | null };
      if (!['queued', 'pending', 'running'].includes(attempt.status) || !turn || turn.runId !== attempt.runId || message?.runId !== attempt.runId || message.turnId !== attempt.turnId || attempt.attemptIndex !== (previous.last ?? -1) + 1 || (attempt.attemptIndex === 0 && turn.requestId !== attempt.requestId)) {
        throw new Error('Invalid Attempt identity or order');
      }
      const timestamp = now();
      this.ctx.db.prepare('INSERT INTO request_attempts(request_id,run_id,turn_id,message_id,attempt_index,status,input_snapshot,created_at,started_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(attempt.requestId, attempt.runId, attempt.turnId, attempt.messageId, attempt.attemptIndex, attempt.status, JSON.stringify(attempt.inputSnapshot), timestamp, attempt.status === 'running' ? timestamp : null, timestamp);
      return this.getAttempt(attempt.requestId)!;
    });
  }

  getAttempt(requestId: string): RequestAttempt | undefined {
    this.ctx.assertInitialized();
    idSchema.parse(requestId);
    const row = this.ctx.db.prepare(`SELECT request_id AS requestId,run_id AS runId,turn_id AS turnId,message_id AS messageId,attempt_index AS attemptIndex,status,input_snapshot AS inputSnapshot,
      provider_request_id AS providerRequestId,created_at AS createdAt,started_at AS startedAt,finished_at AS finishedAt,updated_at AS updatedAt,finish_reason AS finishReason FROM request_attempts WHERE request_id=?`).get(requestId) as (Omit<RequestAttempt, 'inputSnapshot'> & { inputSnapshot: string | null }) | undefined;
    return row ? requestAttemptSchema.parse({ ...row, inputSnapshot: row.inputSnapshot === null ? null : JSON.parse(row.inputSnapshot) }) : undefined;
  }

  listAttempts(runId: string): RequestAttempt[] {
    requireRun(this.ctx, runId);
    const ids = this.ctx.db.prepare('SELECT request_id FROM request_attempts WHERE run_id=? ORDER BY turn_id,attempt_index').pluck().all(runId) as string[];
    return ids.map(id => this.getAttempt(id)!);
  }

  getLatestAttemptRequestId(turnId: string): string | undefined {
    this.ctx.assertInitialized();
    idSchema.parse(turnId);
    return this.ctx.db.prepare('SELECT request_id FROM request_attempts WHERE turn_id=? ORDER BY attempt_index DESC LIMIT 1').pluck().get(turnId) as string | undefined;
  }

  updateAttempt(requestId: string, patch: { status?: RequestAttempt['status']; providerRequestId?: string; finishReason?: 'stop' | 'length' }): void {
    const parsed = z.object({ status: z.enum(turnStatusValues).optional(), providerRequestId: idSchema.optional(), finishReason: z.enum(['stop', 'length']).optional() }).strict().parse(patch);
    this.ctx.transaction(() => {
      const attempt = this.getAttempt(requestId);
      if (!attempt) throw new Error('Attempt not found');
      const allowed: Partial<Record<RequestAttempt['status'], readonly RequestAttempt['status'][]>> = {
        queued: ['pending', 'running', 'cancelled', 'interrupted'],
        pending: ['running', 'failed', 'aborted', 'cancelled', 'interrupted'],
        running: ['completed', 'failed', 'aborted', 'cancelled', 'interrupted'],
      };
      const status = parsed.status ?? attempt.status;
      if (status !== attempt.status && !allowed[attempt.status]?.includes(status)) throw new Error('Invalid Attempt transition');
      if (attempt.providerRequestId !== null && parsed.providerRequestId !== undefined && parsed.providerRequestId !== attempt.providerRequestId) throw new Error('Provider request identity is immutable');
      const timestamp = now();
      this.ctx.db.prepare('UPDATE request_attempts SET status=?,provider_request_id=?,started_at=?,finished_at=?,updated_at=?,finish_reason=? WHERE request_id=?').run(status, parsed.providerRequestId ?? attempt.providerRequestId, attempt.startedAt ?? (status === 'running' ? timestamp : null), attempt.finishedAt ?? (!['queued', 'pending', 'running'].includes(status) ? timestamp : null), timestamp, parsed.finishReason ?? attempt.finishReason ?? null, requestId);
    });
  }

  listRunMessages(runId: string, options: { after?: MessageCursor; limit: number }) {
    return this.ctx.transaction(() => {
      requireRun(this.ctx, runId);
      const { after, limit } = messagePageInputSchema.parse(options);
      if (after && (after.runId !== runId || (after.sequence > 0 && !this.ctx.db.prepare('SELECT 1 FROM messages WHERE run_id=? AND sort_key=?').get(runId, after.sequence)))) throw new Error('Invalid Message cursor');
      const rows = this.ctx.db.prepare('SELECT id,sort_key FROM messages WHERE run_id=? AND sort_key>? ORDER BY sort_key LIMIT ?').all(runId, after?.sequence ?? 0, limit + 1) as Array<{ id: string; sort_key: number }>;
      const selected = rows.slice(0, limit);
      return { messages: selected.map(row => this.facade.getMessage(row.id)!), nextCursor: { runId, sequence: selected.at(-1)?.sort_key ?? after?.sequence ?? 0 }, hasMore: rows.length > limit };
    });
  }

  getRunEventSequence(runId: string): number {
    requireRun(this.ctx, runId);
    return sequenceSchema.parse(this.ctx.db.prepare('SELECT COALESCE(MAX(sequence),0) FROM run_events WHERE run_id=?').pluck().get(runId));
  }

  appendRunEvent(event: RunEventRecord): PersistedRunEvent {
    this.ctx.assertInitialized();
    return this.ctx.db.transaction(() => {
      const sequence = sequenceSchema.parse(this.facade.getRunEventSequence(event.runId) + 1);
      const timestamp = event.timestamp ?? now();
      const protocolVersion = sequenceSchema.parse(event.protocolVersion ?? 0);
      const payloadJson = JSON.stringify(event.payload);
      if (protocolVersion === 1) {
        const parsed = runEventSchema.parse({ version: 1, runId: event.runId, turnId: event.turnId, requestId: event.requestId, sequence, type: event.type, payload: event.payload, timestamp });
        if (parsed.turnId) {
          const attempt = this.getAttempt(parsed.requestId!);
          const turn = this.getTurn(parsed.turnId);
          if (!attempt || attempt.runId !== event.runId || attempt.turnId !== parsed.turnId || !turn || ('messageId' in parsed.payload && parsed.payload.messageId !== attempt.messageId) || ('agentId' in parsed.payload && parsed.payload.agentId !== turn.agentId)) {
            throw new Error('Invalid event Attempt identity');
          }
          if ('senderName' in parsed.payload && parsed.payload.senderName !== this.getMessage(attempt.messageId)?.senderName) throw new Error('Invalid event sender identity');
        }
      }
      this.ctx.db.prepare('INSERT INTO run_events(run_id,turn_id,sequence,type,payload_json,timestamp,protocol_version,request_id) VALUES(?,?,?,?,?,?,?,?)').run(event.runId, event.turnId ?? null, sequence, event.type, payloadJson, timestamp, protocolVersion, event.requestId ?? null);
      return { runId: event.runId, turnId: event.turnId, sequence, type: event.type, payload: JSON.parse(payloadJson), timestamp, protocolVersion, requestId: event.requestId };
    }).immediate();
  }

  listRunEvents(runId: string, cursor: number): PersistedRunEvent[];
  listRunEvents(runId: string, options: { cursor: number; throughSequence: number; limit: number }): { events: PersistedRunEvent[]; nextCursor: number; throughSequence: number; hasMore: boolean };
  listRunEvents(runId: string, input: number | { cursor: number; throughSequence: number; limit: number }): PersistedRunEvent[] | { events: PersistedRunEvent[]; nextCursor: number; throughSequence: number; hasMore: boolean } {
    this.ctx.assertInitialized();
    requireRun(this.ctx, runId);
    const paged = typeof input !== 'number';
    const { cursor, throughSequence, limit } = paged ? eventPageInputSchema.parse(input) : { cursor: sequenceSchema.parse(input), throughSequence: this.getRunEventSequence(runId), limit: -1 };
    if (paged && (throughSequence > this.getRunEventSequence(runId) || cursor > throughSequence)) throw new Error('Invalid event upper bound');
    const rows = this.ctx.db.prepare('SELECT run_id,turn_id,sequence,type,payload_json,timestamp,protocol_version,request_id FROM run_events WHERE run_id=? AND sequence>? AND sequence<=? ORDER BY sequence LIMIT ?').all(runId, cursor, throughSequence, paged ? limit + 1 : -1) as RawEvent[];
    const selected = paged ? rows.slice(0, limit) : rows;
    const events = selected.map(row => ({ runId: row.run_id, turnId: row.turn_id ?? undefined, sequence: row.sequence, type: row.type, payload: JSON.parse(row.payload_json), timestamp: row.timestamp, protocolVersion: row.protocol_version, requestId: row.request_id ?? undefined }));
    return paged ? { events, nextCursor: events.at(-1)?.sequence ?? cursor, throughSequence, hasMore: rows.length > limit } : events;
  }

  /** The error of a Run's latest turn_failed event, if it reads as one; older events may not. */
  latestTurnFailure(runId: string): ApiError | undefined {
    return queryLatestTurnFailure(this.ctx, runId);
  }

  /** D167: every 独立讨论 that has started, by when something last happened in it, with who took part. */
  listStandalone(input: { includeArchived?: boolean } = {}): StandaloneDiscussion[] {
    return queryStandalone(this.ctx, this.roomAgents, id => this.hostActions.listContinuations(id), input);
  }

  /** D113: remembers that the host confirmed sending this Provider's current Key to `baseUrl` as `kind`. */
  listRoomMessages(input: RoomMessagePageInput): RoomMessagePage {
    return queryRoomMessages(this.ctx, this.roomAgents, input);
  }

  listRoomRuns(input: RoomRunPageInput): RoomRunPage {
    return queryRoomRuns(this.ctx, this.roomAgents, id => this.hostActions.listContinuations(id), input);
  }
}
