import type DatabaseDriver from 'better-sqlite3';
import type { z } from 'zod';
import { ContractError } from '../../../shared/contracts/errors';
import { idSchema } from '../../../shared/schemas/common';
import { compareRunPositions } from '../../../shared/schemas/configuration';
import { storedRunSchema } from '../../../shared/schemas/persistence';
import type { RunRecord } from '../types';

/** Shared SQLite connection and transaction boundary injected into every domain repository. */
export interface RepositoryContext {
  readonly db: DatabaseDriver.Database;
  readonly filename: string;
  assertInitialized(): void;
  transaction<T>(work: () => T): T;
  afterCommit(work: () => void): void;
}

export function now(): string {
  return new Date().toISOString();
}

export function requireRun(ctx: RepositoryContext, runId: string): void {
  ctx.assertInitialized();
  idSchema.parse(runId);
  if (!ctx.db.prepare('SELECT 1 FROM workflow_runs WHERE id=?').get(runId)) throw new Error('Run not found');
}

export function readRun(ctx: RepositoryContext, id: string): RunRecord | undefined {
  ctx.assertInitialized();
  const row = ctx.db.prepare(`SELECT id,room_id AS roomId,status,workflow_snapshot AS workflowSnapshot,task,title,members_snapshot AS membersSnapshot,next_turn_index AS nextTurnIndex,
    elapsed_execution_ms AS elapsedExecutionMs,mode,max_turns AS maxTurns,max_duration_ms AS maxDurationMs,output_token_limit AS outputTokenLimit,
    current_turn_id AS currentTurnId,current_agent_id AS currentAgentId,started_at AS startedAt,finished_at AS finishedAt,created_at AS createdAt,updated_at AS updatedAt,last_error AS lastError,
    forked_from_run_id AS forkedFromRunId,forked_from_message_id AS forkedFromMessageId,forked_at_message_number AS forkedAtMessageNumber FROM workflow_runs WHERE id=?`).get(id) as (Omit<RunRecord, 'workflowSnapshot' | 'membersSnapshot'> & { workflowSnapshot: string; membersSnapshot: string | null; title: string | null; forkedFromRunId: string | null; forkedFromMessageId: string | null; forkedAtMessageNumber: number | null }) | undefined;
  if (!row) return;
  const { title, forkedFromRunId, forkedFromMessageId, forkedAtMessageNumber, ...rest } = row;
  return storedRunSchema.parse({
    ...rest,
    ...(title ? { title } : {}),
    ...(forkedFromRunId ? { forkedFromRunId } : {}),
    ...(forkedFromMessageId ? { forkedFromMessageId } : {}),
    ...(forkedAtMessageNumber !== null ? { forkedAtMessageNumber } : {}),
    workflowSnapshot: JSON.parse(row.workflowSnapshot),
    membersSnapshot: row.membersSnapshot === null ? null : JSON.parse(row.membersSnapshot),
  });
}

export function configurationInput<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ContractError('invalid_input');
  return result.data;
}

export function configurationOutput<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ContractError('invalid_state');
  return result.data;
}

export function compareHistoryPoint(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }): number {
  return compareRunPositions(a, b);
}
