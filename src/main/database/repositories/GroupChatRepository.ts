import type { StreamChatInput as StreamChatInputRecord } from '../../../shared/contracts/provider';
import { ContractError } from '../../../shared/contracts/errors';
import { idSchema } from '../../../shared/schemas/common';
import {
  blindAnalysisSchema,
  blindBatchSchema,
  type BlindAnalysis,
  type BlindAnalysisStatus,
  type BlindBatch,
  type BlindBatchStatus,
  type GroupChatClassification,
  type GroupChatIntent,
  type GroupChatLength,
  type GroupChatRoundState,
  type GroupChatScheduleStatus,
  type GroupChatSpeakerSource,
  type GroupChatSpeakerState,
} from '../../../shared/schemas/groupChat';
import type { GroupChatRound, GroupChatSpeaker } from '../types';
import { now, type RepositoryContext } from './context';

type RawGroupChatSpeaker = {
  round_id: string;
  position: number;
  agent_id: string;
  intent: GroupChatIntent;
  length: GroupChatLength;
  source: GroupChatSpeakerSource;
  assignment: string | null;
  state: GroupChatSpeakerState;
  turn_id: string | null;
};

type RawGroupChatRound = {
  id: string;
  run_id: string;
  message_id: string | null;
  classification: GroupChatClassification;
  state: GroupChatRoundState;
  schedule_more: number;
  batch_start: number;
  created_at: string;
};

type RawBlindBatch = {
  id: string;
  roundId: string;
  turnIdsJson: string;
  status: string;
  analysisStatus: string;
  analysisJson: string | null;
  analysisError: string | null;
  createdAt: string;
  updatedAt: string;
};

const groupChatSpeakerFromRow = (row: RawGroupChatSpeaker): GroupChatSpeaker => ({
  roundId: row.round_id,
  position: row.position,
  agentId: row.agent_id,
  intent: row.intent,
  length: row.length,
  source: row.source,
  ...(row.assignment === null ? {} : { assignment: row.assignment }),
  state: row.state,
  ...(row.turn_id === null ? {} : { turnId: row.turn_id }),
});

/** Persists group-chat rounds, speaker queues, schedule requests, and parallel blind batches. */
export class GroupChatRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  // D149: group-chat rounds. Only RunService writes them, in the transactions that also write what they describe.
  insertGroupChatRound(round: {
    id: string;
    runId: string;
    messageId?: string;
    classification: GroupChatClassification;
    scheduleMore: boolean;
    speakers: ReadonlyArray<Pick<GroupChatSpeaker, 'agentId' | 'intent' | 'length' | 'source' | 'assignment'>>;
  }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.transaction(() => {
      this.ctx.db
        .prepare("INSERT INTO group_chat_rounds(id,run_id,message_id,classification,state,schedule_more,batch_start,created_at,updated_at) VALUES(?,?,?,?,'open',?,0,?,?)")
        .run(round.id, round.runId, round.messageId ?? null, round.classification, round.scheduleMore ? 1 : 0, timestamp, timestamp);
      this.addGroupChatSpeakers(round.id, round.speakers, 0);
    });
  }

  private addGroupChatSpeakers(
    roundId: string,
    speakers: ReadonlyArray<Pick<GroupChatSpeaker, 'agentId' | 'intent' | 'length' | 'source' | 'assignment'>>,
    from: number,
  ): void {
    speakers.forEach((speaker, index) =>
      this.ctx.db
        .prepare("INSERT INTO group_chat_speakers(round_id,position,agent_id,intent,length,source,assignment,state) VALUES(?,?,?,?,?,?,?,'queued')")
        .run(roundId, from + index, speaker.agentId, speaker.intent, speaker.length, speaker.source, speaker.assignment ?? null),
    );
  }

  /** A new batch joins the end of the queue; `batchStart` marks where it begins. */
  appendGroupChatSpeakers(
    roundId: string,
    speakers: ReadonlyArray<Pick<GroupChatSpeaker, 'agentId' | 'intent' | 'length' | 'source' | 'assignment'>>,
    scheduleMore: boolean,
  ): void {
    this.ctx.assertInitialized();
    this.ctx.transaction(() => {
      const from = this.ctx.db.prepare('SELECT COUNT(*) FROM group_chat_speakers WHERE round_id=?').pluck().get(roundId) as number;
      this.addGroupChatSpeakers(roundId, speakers, from);
      this.ctx.db.prepare('UPDATE group_chat_rounds SET schedule_more=?,batch_start=?,updated_at=? WHERE id=?').run(scheduleMore ? 1 : 0, from, now(), roundId);
    });
  }

  /** Closes a round; whoever was still waiting will not speak. */
  closeGroupChatRound(roundId: string, state: Exclude<GroupChatRoundState, 'open'>): void {
    this.ctx.assertInitialized();
    this.ctx.transaction(() => {
      this.ctx.db.prepare("UPDATE group_chat_speakers SET state='dropped' WHERE round_id=? AND state='queued'").run(roundId);
      this.ctx.db.prepare("UPDATE group_chat_rounds SET state=?,updated_at=? WHERE id=? AND state='open'").run(state, now(), roundId);
    });
  }

  dropGroupChatSpeaker(roundId: string, position: number): void {
    this.ctx.assertInitialized();
    this.ctx.db.prepare("UPDATE group_chat_speakers SET state='dropped' WHERE round_id=? AND position=? AND state='queued'").run(roundId, position);
  }

  startGroupChatSpeaker(roundId: string, position: number, turnId: string): void {
    this.ctx.assertInitialized();
    const changed = this.ctx.db.prepare("UPDATE group_chat_speakers SET state='started',turn_id=? WHERE round_id=? AND position=? AND state='queued'").run(turnId, roundId, position);
    if (changed.changes !== 1) throw new ContractError('invalid_state');
  }

  private groupChatRound(row: RawGroupChatRound): GroupChatRound {
    const speakers = (
      this.ctx.db
        .prepare('SELECT round_id,position,agent_id,intent,length,source,assignment,state,turn_id FROM group_chat_speakers WHERE round_id=? ORDER BY position')
        .all(row.id) as RawGroupChatSpeaker[]
    ).map(groupChatSpeakerFromRow);
    const statuses = this.ctx.db.prepare('SELECT status FROM group_chat_schedule_requests WHERE round_id=?').pluck().all(row.id) as string[];
    return {
      id: row.id,
      runId: row.run_id,
      ...(row.message_id ? { messageId: row.message_id } : {}),
      classification: row.classification,
      state: row.state,
      scheduleMore: row.schedule_more === 1,
      batchStart: row.batch_start,
      createdAt: row.created_at,
      speakers,
      scheduleCalls: statuses.length,
      scheduling: statuses.includes('generating'),
    };
  }

  /** The Run's latest round, open or closed. */
  latestGroupChatRound(runId: string): GroupChatRound | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db
      .prepare('SELECT id,run_id,message_id,classification,state,schedule_more,batch_start,created_at FROM group_chat_rounds WHERE run_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1')
      .get(runId) as RawGroupChatRound | undefined;
    return row ? this.groupChatRound(row) : undefined;
  }

  /**
   * D159: what the host's stop cut off, for a message that says to carry on. Rounds a stop message leaves behind have nobody in them and are
   * looked past; the round before them must itself have been stopped. Whoever was speaking then (`cutOff` says whether anything of theirs
   * is on the page) and whoever was still waiting are returned in their order. `before` leaves out that round and everything after it.
   */
  interruptedGroupChatRound(runId: string, before?: string): { classification: GroupChatClassification; speakers: Array<GroupChatSpeaker & { cutOff: boolean }> } | undefined {
    this.ctx.assertInitialized();
    const rows = this.ctx.db
      .prepare('SELECT id,run_id,message_id,classification,state,schedule_more,batch_start,created_at FROM group_chat_rounds WHERE run_id=? ORDER BY created_at DESC,rowid DESC')
      .all(runId) as RawGroupChatRound[];
    const from = before ? rows.findIndex(row => row.id === before) + 1 : 0;
    for (const row of rows.slice(from)) {
      const round = this.groupChatRound(row);
      if (round.state === 'stopped' && round.speakers.length === 0) continue;
      if (round.state !== 'stopped') return undefined;
      const speakers = round.speakers.flatMap(speaker => {
        if (speaker.state === 'dropped') return [{ ...speaker, cutOff: false }];
        const turn = speaker.turnId
          ? (this.ctx.db.prepare('SELECT status,partial_content FROM turns WHERE id=?').get(speaker.turnId) as { status: string; partial_content: string | null } | undefined)
          : undefined;
        return turn?.status === 'aborted' ? [{ ...speaker, cutOff: (turn.partial_content ?? '').trim().length > 0 }] : [];
      });
      return speakers.length ? { classification: round.classification, speakers } : undefined;
    }
    return undefined;
  }

  openGroupChatRound(runId: string): GroupChatRound | undefined {
    const round = this.latestGroupChatRound(runId);
    return round?.state === 'open' ? round : undefined;
  }

  groupChatSpeakerOfTurn(turnId: string): GroupChatSpeaker | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db
      .prepare('SELECT round_id,position,agent_id,intent,length,source,assignment,state,turn_id FROM group_chat_speakers WHERE turn_id=?')
      .get(turnId) as RawGroupChatSpeaker | undefined;
    return row ? groupChatSpeakerFromRow(row) : undefined;
  }

  /** D165: the member who spoke most recently in this chat, if anyone has. */
  lastGroupChatSpeaker(runId: string): string | undefined {
    this.ctx.assertInitialized();
    return this.ctx.db
      .prepare(
        "SELECT s.agent_id FROM group_chat_speakers s JOIN group_chat_rounds r ON r.id=s.round_id JOIN turns t ON t.id=s.turn_id WHERE r.run_id=? AND s.state='started' ORDER BY t.created_at DESC,t.rowid DESC LIMIT 1",
      )
      .pluck()
      .get(runId) as string | undefined;
  }

  firstGroupChatRoundId(runId: string): string | undefined {
    this.ctx.assertInitialized();
    return this.ctx.db.prepare('SELECT id FROM group_chat_rounds WHERE run_id=? ORDER BY created_at ASC,rowid ASC LIMIT 1').pluck().get(runId) as string | undefined;
  }

  /** D160: what the scheduling model answered first for this round: its reading of the host's message. Only ever read by `parseScheduleOutput`. */
  firstScheduleOutput(roundId: string): string | undefined {
    this.ctx.assertInitialized();
    return this.ctx.db
      .prepare("SELECT output_text FROM group_chat_schedule_requests WHERE round_id=? AND status='completed' ORDER BY created_at ASC,rowid ASC LIMIT 1")
      .pluck()
      .get(roundId) as string | undefined;
  }

  /**
   * D162: whether the last scheduling request this model finished was refused by its service (not a connection that failed, not a stop).
   * Such a model goes to the back of the queue until it answers again.
   */
  scheduleModelRefused(providerId: string, modelId: string): boolean {
    this.ctx.assertInitialized();
    const last = this.ctx.db
      .prepare("SELECT status,output_text FROM group_chat_schedule_requests WHERE provider_id=? AND model_id=? AND status IN ('completed','invalid','failed') ORDER BY created_at DESC,rowid DESC LIMIT 1")
      .get(providerId, modelId) as { status: string; output_text: string | null } | undefined;
    return last?.status === 'failed' && /^\[error:(?!network_error|timeout|cancelled)/u.test(last.output_text ?? '');
  }

  insertScheduleRequest(request: { requestId: string; runId: string; roundId: string; agentId: string; providerId: string; modelId: string; inputSnapshot: StreamChatInputRecord }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare("INSERT INTO group_chat_schedule_requests(request_id,run_id,round_id,agent_id,provider_id,model_id,status,input_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?,'generating',?,?,?)")
      .run(request.requestId, request.runId, request.roundId, request.agentId, request.providerId, request.modelId, JSON.stringify(request.inputSnapshot), timestamp, timestamp);
  }

  finishScheduleRequest(requestId: string, status: Exclude<GroupChatScheduleStatus, 'generating' | 'interrupted'>, outputText: string): void {
    this.ctx.assertInitialized();
    this.ctx.db
      .prepare("UPDATE group_chat_schedule_requests SET status=?,output_text=?,updated_at=? WHERE request_id=? AND status='generating'")
      .run(status, outputText.slice(0, 4096), now(), requestId);
  }

  listScheduleRequests(runId: string): Array<{ requestId: string; roundId: string; status: GroupChatScheduleStatus; outputText: string }> {
    this.ctx.assertInitialized();
    return this.ctx.db
      .prepare('SELECT request_id AS requestId,round_id AS roundId,status,output_text AS outputText FROM group_chat_schedule_requests WHERE run_id=? ORDER BY created_at,rowid')
      .all(runId) as Array<{ requestId: string; roundId: string; status: GroupChatScheduleStatus; outputText: string }>;
  }

  // D186: parallel blind-answer batches and consensus/divergence synthesis.
  private parseBlindBatch(row: RawBlindBatch): BlindBatch {
    const analysis = row.analysisJson ? blindAnalysisSchema.parse(JSON.parse(row.analysisJson)) : undefined;
    return blindBatchSchema.parse({
      batchId: row.id,
      roundId: row.roundId,
      turnIds: JSON.parse(row.turnIdsJson) as string[],
      status: row.status,
      analysisStatus: row.analysisStatus,
      ...(analysis ? { analysis } : {}),
      ...(row.analysisError ? { analysisError: row.analysisError } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }

  insertBlindBatch(input: { id: string; runId: string; roundId: string; turnIds: readonly string[] }): BlindBatch {
    this.ctx.assertInitialized();
    const timestamp = now();
    if (input.turnIds.length < 2) throw new ContractError('invalid_input');
    this.ctx.db
      .prepare(
        `INSERT INTO group_chat_blind_batches(
      id,run_id,round_id,turn_ids_json,status,analysis_status,created_at,updated_at
    ) VALUES(?,?,?,?,'running','idle',?,?)`,
      )
      .run(input.id, input.runId, input.roundId, JSON.stringify([...input.turnIds]), timestamp, timestamp);
    return this.getBlindBatch(input.id)!;
  }

  updateBlindBatchStatus(batchId: string, status: BlindBatchStatus): void {
    this.ctx.assertInitialized();
    idSchema.parse(batchId);
    this.ctx.db.prepare('UPDATE group_chat_blind_batches SET status=?,updated_at=? WHERE id=?').run(status, now(), batchId);
  }

  setBlindBatchAnalysis(batchId: string, patch: { status: BlindAnalysisStatus; requestId?: string | null; analysis?: BlindAnalysis | null; error?: string | null }): BlindBatch {
    this.ctx.assertInitialized();
    idSchema.parse(batchId);
    const analysisJson = patch.analysis === undefined ? undefined : patch.analysis === null ? null : JSON.stringify(blindAnalysisSchema.parse(patch.analysis));
    const current = this.ctx.db.prepare('SELECT analysis_request_id AS requestId,analysis_json AS analysisJson,analysis_error AS analysisError FROM group_chat_blind_batches WHERE id=?').get(batchId) as
      | { requestId: string | null; analysisJson: string | null; analysisError: string | null }
      | undefined;
    if (!current) throw new ContractError('not_found');
    const nextRequestId = patch.requestId === undefined ? current.requestId : patch.requestId;
    const nextAnalysisJson = analysisJson === undefined ? current.analysisJson : analysisJson;
    const nextError = patch.error === undefined ? current.analysisError : patch.error;
    this.ctx.db
      .prepare('UPDATE group_chat_blind_batches SET analysis_status=?,analysis_request_id=?,analysis_json=?,analysis_error=?,updated_at=? WHERE id=?')
      .run(patch.status, nextRequestId, nextAnalysisJson, nextError ? nextError.slice(0, 300) : null, now(), batchId);
    return this.getBlindBatch(batchId)!;
  }

  getBlindBatch(batchId: string): BlindBatch | undefined {
    this.ctx.assertInitialized();
    if (!idSchema.safeParse(batchId).success) return undefined;
    const row = this.ctx.db
      .prepare(
        `SELECT id,round_id AS roundId,turn_ids_json AS turnIdsJson,status,
      analysis_status AS analysisStatus,analysis_json AS analysisJson,analysis_error AS analysisError,
      created_at AS createdAt,updated_at AS updatedAt FROM group_chat_blind_batches WHERE id=?`,
      )
      .get(batchId) as RawBlindBatch | undefined;
    return row ? this.parseBlindBatch(row) : undefined;
  }

  listBlindBatches(runId: string): BlindBatch[] {
    this.ctx.assertInitialized();
    const rows = this.ctx.db
      .prepare(
        `SELECT id,round_id AS roundId,turn_ids_json AS turnIdsJson,status,
      analysis_status AS analysisStatus,analysis_json AS analysisJson,analysis_error AS analysisError,
      created_at AS createdAt,updated_at AS updatedAt FROM group_chat_blind_batches WHERE run_id=? ORDER BY created_at,rowid`,
      )
      .all(runId) as RawBlindBatch[];
    return rows.map(row => this.parseBlindBatch(row));
  }
}
