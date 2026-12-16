import { z } from 'zod';
import type { StreamChatInput as StreamChatInputRecord } from '../../../shared/contracts/provider';
import { idSchema } from '../../../shared/schemas/common';
import { errorCodeSchema } from '../../../shared/schemas/error';
import { streamChatInputSchema } from '../../../shared/schemas/provider';
import { requestUsageSchema, type RequestUsage, type UsageKind } from '../../../shared/schemas/usage';
import type { SummaryRecord, SummaryRequestRecord, UsageRow } from '../types';
import { now, requireRun, type RepositoryContext } from './context';

const usageColumns =
  'request_id AS requestId,agent_id AS agentId,provider_id AS providerId,model_id AS modelId,kind,state,input_tokens AS inputTokens,output_tokens AS outputTokens,cache_hit_tokens AS cacheHitTokens,created_at AS createdAt,updated_at AS updatedAt';

const summaryRequestSelect = `SELECT request_id AS requestId,summary_id AS summaryId,run_id AS runId,message_id AS messageId,client_request_id AS clientRequestId,agent_id AS agentId,
  status,finish_reason AS finishReason,input_snapshot AS inputSnapshot,created_at AS createdAt FROM summary_requests`;

type RawSummaryRequest = Omit<SummaryRequestRecord, 'inputSnapshot' | 'finishReason'> & {
  inputSnapshot: string;
  finishReason: 'stop' | 'length' | null;
};

function summaryRequestFrom(row: RawSummaryRequest): SummaryRequestRecord {
  const { finishReason, inputSnapshot, ...request } = row;
  return { ...request, inputSnapshot: streamChatInputSchema.parse(JSON.parse(inputSnapshot)), ...(finishReason === null ? {} : { finishReason }) };
}

/** Persists request_usage ledger rows and context summaries / confirmations. */
export class UsageSummaryRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  /** D133: open one real request's usage row, in the transaction that records the request. */
  openUsage(input: { requestId: string; runId: string; agentId: string; providerId: string; modelId: string; kind: UsageKind }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare(
        `INSERT INTO request_usage(request_id,run_id,agent_id,provider_id,model_id,kind,state,input_tokens,output_tokens,cache_hit_tokens,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'in_flight',NULL,NULL,NULL,?,?)`,
      )
      .run(input.requestId, input.runId, input.agentId, input.providerId, input.modelId, input.kind, timestamp, timestamp);
  }

  /**
   * D133: close an open usage row exactly once, from evidence only: `reported` needs provider usage from a terminal
   * stream; `unknown` keeps what was observed and is never recorded as zero; `not_sent` means the request provably
   * never reached the network. A row already closed, or none, is left as it is.
   */
  closeUsage(
    requestId: string,
    outcome:
      | { state: 'reported'; inputTokens: number; outputTokens: number; cacheHitTokens?: number }
      | { state: 'unknown'; observed?: { inputTokens: number; outputTokens: number; cacheHitTokens?: number } }
      | { state: 'not_sent' },
  ): void {
    this.ctx.assertInitialized();
    const usage = outcome.state === 'reported' ? outcome : outcome.state === 'unknown' ? outcome.observed : undefined;
    const hit = usage?.cacheHitTokens;
    const cacheHitTokens = hit !== undefined && Number.isSafeInteger(hit) && hit >= 0 && hit <= usage!.inputTokens ? hit : null;
    this.ctx.db
      .prepare("UPDATE request_usage SET state=?,input_tokens=?,output_tokens=?,cache_hit_tokens=?,updated_at=? WHERE request_id=? AND state='in_flight'")
      .run(outcome.state, usage?.inputTokens ?? null, usage?.outputTokens ?? null, cacheHitTokens, now(), requestId);
  }

  getUsage(requestId: string): RequestUsage | undefined {
    this.ctx.assertInitialized();
    idSchema.parse(requestId);
    const row = this.ctx.db.prepare(`SELECT ${usageColumns} FROM request_usage WHERE request_id=?`).get(requestId) as RequestUsage | undefined;
    return row ? requestUsageSchema.parse(row) : undefined;
  }

  /** The usage rows of a Run, in the order the requests were opened. */
  listRunUsage(runId: string): RequestUsage[] {
    requireRun(this.ctx, runId);
    return (this.ctx.db.prepare(`SELECT ${usageColumns} FROM request_usage WHERE run_id=? ORDER BY created_at,rowid`).all(runId) as RequestUsage[]).map(row => requestUsageSchema.parse(row));
  }

  /** D108: every usage row of every Run, for the usage report. */
  listAllUsage(): UsageRow[] {
    this.ctx.assertInitialized();
    return (this.ctx.db.prepare(`SELECT run_id AS runId,${usageColumns} FROM request_usage ORDER BY created_at,rowid`).all() as Array<RequestUsage & { runId: string }>).map(
      ({ runId, ...usage }) => ({ runId, usage: requestUsageSchema.parse(usage) }),
    );
  }

  /** The Runs, rooms and Provider names the usage report needs to label its rows. */
  listUsageLabels(): {
    runs: Array<{ runId: string; roomId: string; roomName: string; task: string; createdAt: string; members: Array<{ agentId: string; displayName: string }> }>;
    providers: Array<{ id: string; name: string }>;
  } {
    this.ctx.assertInitialized();
    const runs = (
      this.ctx.db
        .prepare(
          `SELECT r.id AS runId,r.room_id AS roomId,m.name AS roomName,COALESCE(r.task,'') AS task,r.created_at AS createdAt,r.members_snapshot AS members
      FROM workflow_runs r JOIN rooms m ON m.id=r.room_id WHERE EXISTS(SELECT 1 FROM request_usage u WHERE u.run_id=r.id)`,
        )
        .all() as Array<{ runId: string; roomId: string; roomName: string; task: string; createdAt: string; members: string | null }>
    ).map(({ members, ...run }) => ({
      ...run,
      members: members === null ? [] : (JSON.parse(members) as Array<{ agentId: string; displayName: string }>).map(({ agentId, displayName }) => ({ agentId, displayName })),
    }));
    const providers = this.ctx.db.prepare('SELECT id,name FROM providers').all() as Array<{ id: string; name: string }>;
    return { runs, providers };
  }

  // R13B (D107) conversation summaries. A summary's id is the slot id of its timeline message.
  insertSummary(input: { id: string; runId: string; clientRequestId: string; agentId: string; covered: string[]; basedOnSummaryId?: string }): void {
    this.ctx.assertInitialized();
    z.array(idSchema).min(1).max(4096).parse(input.covered);
    this.ctx.db
      .prepare('INSERT INTO context_summaries(id,run_id,client_request_id,agent_id,covered_json,based_on_summary_id,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(input.id, input.runId, input.clientRequestId, input.agentId, JSON.stringify(input.covered), input.basedOnSummaryId ?? null, now());
  }

  insertSummaryRequest(input: { requestId: string; summaryId: string; runId: string; messageId: string; clientRequestId: string; agentId: string; inputSnapshot: StreamChatInputRecord }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare(
        `INSERT INTO summary_requests(request_id,summary_id,run_id,message_id,client_request_id,agent_id,status,finish_reason,input_snapshot,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'generating',NULL,?,?,?)`,
      )
      .run(input.requestId, input.summaryId, input.runId, input.messageId, input.clientRequestId, input.agentId, JSON.stringify(input.inputSnapshot), timestamp, timestamp);
  }

  finishSummaryRequest(requestId: string, status: 'completed' | 'failed' | 'aborted', finishReason?: 'stop' | 'length'): void {
    this.ctx.assertInitialized();
    const result = this.ctx.db
      .prepare("UPDATE summary_requests SET status=?,finish_reason=?,updated_at=? WHERE request_id=? AND status='generating'")
      .run(status, finishReason ?? null, now(), requestId);
    if (result.changes !== 1) throw new Error('Summary request is not generating');
  }

  findSummaryRequestByClient(runId: string, clientRequestId: string): SummaryRequestRecord | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare(`${summaryRequestSelect} WHERE run_id=? AND client_request_id=?`).get(runId, clientRequestId) as RawSummaryRequest | undefined;
    return row ? summaryRequestFrom(row) : undefined;
  }

  getSummaryRequest(requestId: string): SummaryRequestRecord | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare(`${summaryRequestSelect} WHERE request_id=?`).get(requestId) as RawSummaryRequest | undefined;
    return row ? summaryRequestFrom(row) : undefined;
  }

  listSummaries(runId: string): SummaryRecord[] {
    requireRun(this.ctx, runId);
    const summaries = this.ctx.db
      .prepare('SELECT id,run_id AS runId,client_request_id AS clientRequestId,agent_id AS agentId,covered_json AS covered,based_on_summary_id AS basedOnSummaryId,created_at AS createdAt FROM context_summaries WHERE run_id=? ORDER BY created_at,rowid')
      .all(runId) as Array<Omit<SummaryRecord, 'covered' | 'requests' | 'confirmedMessageIds' | 'revokedMessageIds' | 'basedOnSummaryId'> & { covered: string; basedOnSummaryId: string | null }>;
    return summaries.map(({ covered, basedOnSummaryId, ...summary }) => ({
      ...summary,
      covered: z.array(idSchema).parse(JSON.parse(covered)),
      ...(basedOnSummaryId === null ? {} : { basedOnSummaryId }),
      requests: (this.ctx.db.prepare(`${summaryRequestSelect} WHERE summary_id=? ORDER BY created_at,rowid`).all(summary.id) as RawSummaryRequest[])
        .map(summaryRequestFrom)
        .map(request => {
          if (request.status !== 'failed' && request.status !== 'aborted') return request;
          const code = errorCodeSchema.safeParse(
            this.ctx.db
              .prepare(
                `SELECT json_extract(payload_json,'$.errorCode') FROM run_events WHERE run_id=? AND type='summary_updated'
          AND json_extract(payload_json,'$.messageId')=? AND json_extract(payload_json,'$.errorCode') IS NOT NULL ORDER BY sequence DESC LIMIT 1`,
              )
              .pluck()
              .get(runId, request.messageId),
          );
          return code.success ? { ...request, errorCode: code.data } : request;
        }),
      confirmedMessageIds: this.ctx.db.prepare('SELECT message_id FROM summary_confirmations WHERE summary_id=? ORDER BY created_at,rowid').pluck().all(summary.id) as string[],
      // D140: the latest change of each version counts.
      revokedMessageIds: this.ctx.db
        .prepare(
          `SELECT e.message_id FROM summary_use_events e WHERE e.summary_id=? AND e.in_use=0
        AND e.id=(SELECT MAX(id) FROM summary_use_events l WHERE l.message_id=e.message_id)`,
        )
        .pluck()
        .all(summary.id) as string[],
    }));
  }

  /** A confirmation is per version and append-only; confirming the same version again is the same confirmation. */
  confirmSummaryVersion(input: { messageId: string; summaryId: string; runId: string; clientRequestId?: string }): boolean {
    this.ctx.assertInitialized();
    return this.ctx.transaction(() => {
      if (this.ctx.db.prepare('SELECT 1 FROM summary_confirmations WHERE message_id=?').get(input.messageId)) return false;
      this.ctx.db
        .prepare('INSERT INTO summary_confirmations(message_id,summary_id,run_id,client_request_id,created_at) VALUES(?,?,?,?,?)')
        .run(input.messageId, input.summaryId, input.runId, input.clientRequestId ?? null, now());
      return true;
    });
  }

  /** D140: the host stops using a version, or uses it again. Repeating a clientRequestId is the same change. */
  setSummaryUse(input: { messageId: string; summaryId: string; runId: string; clientRequestId: string; inUse: boolean }): boolean {
    this.ctx.assertInitialized();
    return this.ctx.transaction(() => {
      if (this.ctx.db.prepare('SELECT 1 FROM summary_use_events WHERE run_id=? AND client_request_id=?').get(input.runId, input.clientRequestId)) return false;
      this.ctx.db
        .prepare('INSERT INTO summary_use_events(message_id,summary_id,run_id,client_request_id,in_use,created_at) VALUES(?,?,?,?,?,?)')
        .run(input.messageId, input.summaryId, input.runId, input.clientRequestId, input.inUse ? 1 : 0, now());
      return true;
    });
  }

  findSummaryUseByClient(runId: string, clientRequestId: string): { messageId: string; summaryId: string; inUse: boolean } | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db
      .prepare('SELECT message_id AS messageId,summary_id AS summaryId,in_use AS inUse FROM summary_use_events WHERE run_id=? AND client_request_id=?')
      .get(runId, clientRequestId) as { messageId: string; summaryId: string; inUse: number } | undefined;
    return row && { messageId: row.messageId, summaryId: row.summaryId, inUse: row.inUse === 1 };
  }

  findSummaryConfirmationByClient(runId: string, clientRequestId: string): { messageId: string; summaryId: string } | undefined {
    this.ctx.assertInitialized();
    return this.ctx.db
      .prepare('SELECT message_id AS messageId,summary_id AS summaryId FROM summary_confirmations WHERE run_id=? AND client_request_id=?')
      .get(runId, clientRequestId) as { messageId: string; summaryId: string } | undefined;
  }
}
