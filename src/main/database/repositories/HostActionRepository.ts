import { z } from 'zod';
import { ContractError } from '../../../shared/contracts/errors';
import { idSchema, sequenceSchema } from '../../../shared/schemas/common';
import type { ContinuationRecord, HostActionRecord, InstructionRevisionRecord } from '../types';
import { now, requireRun, type RepositoryContext } from './context';
import { hostActionFromRow, hostActionSelect, type RawHostAction } from './runExecutionHelpers';

/** Persists host intervention actions, instruction revisions, and run continuations. */
export class HostActionRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  getHostAction(id: string): HostActionRecord | undefined {
    this.ctx.assertInitialized();
    idSchema.parse(id);
    const row = this.ctx.db.prepare(`${hostActionSelect} WHERE id=?`).get(id) as RawHostAction | undefined;
    return row ? hostActionFromRow(row) : undefined;
  }

  findHostAction(runId: string, clientRequestId: string): HostActionRecord | undefined {
    this.ctx.assertInitialized();
    idSchema.parse(runId);
    idSchema.parse(clientRequestId);
    const row = this.ctx.db.prepare(`${hostActionSelect} WHERE run_id=? AND client_request_id=?`).get(runId, clientRequestId) as RawHostAction | undefined;
    return row ? hostActionFromRow(row) : undefined;
  }

  listHostActions(runId: string): HostActionRecord[] {
    requireRun(this.ctx, runId);
    return (this.ctx.db.prepare(`${hostActionSelect} WHERE run_id=? ORDER BY rowid`).all(runId) as RawHostAction[]).map(hostActionFromRow);
  }

  /** D111: continuations of a Run, oldest first; only the latest one can still have members to answer. */
  listContinuations(runId: string): ContinuationRecord[] {
    requireRun(this.ctx, runId);
    const rows = this.ctx.db
      .prepare('SELECT action_id AS actionId,run_id AS runId,agent_ids_json AS agentIds,elapsed_base_ms AS elapsedBaseMs,created_at AS createdAt FROM run_continuations WHERE run_id=? ORDER BY created_at,rowid')
      .all(runId) as Array<Omit<ContinuationRecord, 'agentIds'> & { agentIds: string }>;
    return rows.map(row => ({ ...row, agentIds: z.array(idSchema).min(1).max(64).parse(JSON.parse(row.agentIds)) }));
  }

  insertContinuation(continuation: Omit<ContinuationRecord, 'createdAt'>): ContinuationRecord {
    this.ctx.assertInitialized();
    const value = z.object({ actionId: idSchema, runId: idSchema, agentIds: z.array(idSchema).min(1).max(64), elapsedBaseMs: sequenceSchema }).strict().parse(continuation);
    return this.ctx.transaction(() => {
      requireRun(this.ctx, value.runId);
      this.ctx.db
        .prepare('INSERT INTO run_continuations(action_id,run_id,agent_ids_json,elapsed_base_ms,created_at) VALUES(?,?,?,?,?)')
        .run(value.actionId, value.runId, JSON.stringify(value.agentIds), value.elapsedBaseMs, now());
      return this.listContinuations(value.runId).find(item => item.actionId === value.actionId)!;
    });
  }

  getPendingOverride(runId: string): HostActionRecord | undefined {
    requireRun(this.ctx, runId);
    const row = this.ctx.db.prepare(`${hostActionSelect} WHERE run_id=? AND kind='setOverride' AND status='pending'`).get(runId) as RawHostAction | undefined;
    return row ? hostActionFromRow(row) : undefined;
  }

  insertHostAction(action: Omit<HostActionRecord, 'createdAt' | 'updatedAt' | 'turnId'>): HostActionRecord {
    this.ctx.assertInitialized();
    const timestamp = now();
    return this.ctx.transaction(() => {
      requireRun(this.ctx, action.runId);
      this.ctx.db
        .prepare('INSERT INTO host_actions(id,run_id,client_request_id,kind,status,fingerprint,agent_id,message_id,result_message_id,instruction_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          action.id,
          action.runId,
          action.clientRequestId,
          action.kind,
          action.status,
          action.fingerprint,
          action.agentId ?? null,
          action.messageId ?? null,
          action.resultMessageId ?? null,
          action.instructionId ?? null,
          timestamp,
          timestamp,
        );
      return this.getHostAction(action.id)!;
    });
  }

  /** Only a pending Override changes status; every other host action is recorded once as applied. */
  settleHostAction(id: string, status: 'superseded' | 'cancelled' | 'expired'): void {
    this.ctx.assertInitialized();
    const result = this.ctx.db.prepare("UPDATE host_actions SET status=?,updated_at=? WHERE id=? AND status='pending'").run(status, now(), id);
    if (result.changes !== 1) throw new Error('Host action is not pending');
  }

  insertInstructionRevision(revision: Omit<InstructionRevisionRecord, 'createdAt' | 'revision'>): InstructionRevisionRecord {
    this.ctx.assertInitialized();
    return this.ctx.transaction(() => {
      const owner = this.ctx.db.prepare('SELECT run_id FROM host_instruction_revisions WHERE instruction_id=? LIMIT 1').pluck().get(revision.instructionId) as string | undefined;
      if (owner !== undefined && owner !== revision.runId) throw new ContractError('not_found');
      const next = ((this.ctx.db.prepare('SELECT MAX(revision) FROM host_instruction_revisions WHERE instruction_id=?').pluck().get(revision.instructionId) as number | null) ?? 0) + 1;
      const createdAt = now();
      this.ctx.db
        .prepare('INSERT INTO host_instruction_revisions(id,run_id,instruction_id,revision,content,action_id,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(revision.id, revision.runId, revision.instructionId, next, revision.content, revision.actionId, createdAt);
      return { ...revision, revision: next, createdAt };
    });
  }

  listInstructionRevisions(runId: string): InstructionRevisionRecord[] {
    requireRun(this.ctx, runId);
    return this.ctx.db
      .prepare('SELECT id,run_id AS runId,instruction_id AS instructionId,revision,content,action_id AS actionId,created_at AS createdAt FROM host_instruction_revisions WHERE run_id=? ORDER BY rowid')
      .all(runId) as InstructionRevisionRecord[];
  }
}
