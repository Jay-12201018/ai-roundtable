import { z } from 'zod';
import type { RoomMessagePage, RoomMessagePageInput, RoomRunPage, RoomRunPageInput, StandaloneDiscussion } from '../../../shared/contracts/configuration';
import { ContractError } from '../../../shared/contracts/errors';
import { idSchema } from '../../../shared/schemas/common';
import { listRoomsInputSchema, roomMessagePageInputSchema, roomMessagePageSchema, roomRunPageInputSchema, roomRunPageSchema, standaloneDiscussionsSchema } from '../../../shared/schemas/configuration';
import { apiErrorSchema, type ApiError } from '../../../shared/schemas/error';
import type { ContinuationRecord, HostActionRecord, TurnRecord, VersionOrigin, VersionRecord } from '../types';
import { compareHistoryPoint, configurationInput, configurationOutput, readRun, type RepositoryContext } from './context';
import type { RoomAgentRepository } from './RoomAgentRepository';

export type RawTurn = {
  id: string;
  run_id: string;
  agent_id: string;
  status: string;
  request_id: string;
  turn_index: number;
  partial_content: string;
  override_action_id: string | null;
};

export function turnFromRow(row: RawTurn): TurnRecord {
  return {
    id: row.id,
    runId: row.run_id,
    agentId: row.agent_id,
    status: row.status,
    requestId: row.request_id,
    turnIndex: row.turn_index,
    partialContent: row.partial_content,
    ...(row.override_action_id === null ? {} : { overrideActionId: row.override_action_id }),
  };
}

export const versionSelect = `SELECT v.message_id AS messageId,v.run_id AS runId,v.slot_id AS slotId,s.turn_id AS turnId,v.version_number AS versionNumber,v.origin,
  m.parent_version_id AS parentMessageId,v.action_id AS actionId,v.basis_json AS basis,(s.active_message_id=v.message_id) AS active
  FROM message_versions v JOIN messages m ON m.id=v.message_id JOIN message_slots s ON s.slot_id=v.slot_id`;

export type RawVersion = {
  messageId: string;
  runId: string;
  slotId: string;
  turnId: string | null;
  versionNumber: number;
  origin: VersionOrigin;
  parentMessageId: string | null;
  actionId: string | null;
  basis: string | null;
  active: number;
};

export function versionFromRow(row: RawVersion): VersionRecord {
  return {
    messageId: row.messageId,
    runId: row.runId,
    slotId: row.slotId,
    versionNumber: row.versionNumber,
    origin: row.origin,
    active: row.active === 1,
    basis: row.basis === null ? null : z.array(idSchema).parse(JSON.parse(row.basis)),
    ...(row.turnId === null ? {} : { turnId: row.turnId }),
    ...(row.parentMessageId === null ? {} : { parentMessageId: row.parentMessageId }),
    ...(row.actionId === null ? {} : { actionId: row.actionId }),
  };
}

export const hostActionSelect = `SELECT id,run_id AS runId,client_request_id AS clientRequestId,kind,status,fingerprint,agent_id AS agentId,message_id AS messageId,
  result_message_id AS resultMessageId,instruction_id AS instructionId,turn_id AS turnId,created_at AS createdAt,updated_at AS updatedAt FROM host_actions`;

export type RawHostAction = { [K in keyof HostActionRecord]-?: HostActionRecord[K] extends string ? string : string | null };

export function hostActionFromRow(row: RawHostAction): HostActionRecord {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as HostActionRecord;
}

export type RawMessage = {
  id: string;
  room_id: string;
  run_id: string;
  turn_id: string | null;
  sender_type: string;
  sender_name: string;
  content: string;
  reasoning_text?: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

export type RawEvent = {
  run_id: string;
  turn_id: string | null;
  sequence: number;
  type: string;
  payload_json: string;
  timestamp: string;
  protocol_version: number;
  request_id: string | null;
};

export function stoppedAtDurationLimit(ctx: RepositoryContext, runId: string, listContinuations: (id: string) => ContinuationRecord[]): boolean {
  const run = readRun(ctx, runId);
  if (!run || run.task === null || run.elapsedExecutionMs === null) return false;
  return run.elapsedExecutionMs >= run.maxDurationMs + (listContinuations(runId).at(-1)?.elapsedBaseMs ?? 0);
}

export function queryLatestTurnFailure(ctx: RepositoryContext, runId: string): ApiError | undefined {
  ctx.assertInitialized();
  const payload = ctx.db.prepare("SELECT payload_json FROM run_events WHERE run_id=? AND type='turn_failed' ORDER BY sequence DESC LIMIT 1").pluck().get(runId) as string | undefined;
  if (!payload) return undefined;
  try {
    const parsed = apiErrorSchema.safeParse((JSON.parse(payload) as { error?: unknown }).error);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function queryStandalone(
  ctx: RepositoryContext,
  roomAgents: RoomAgentRepository,
  listContinuations: (id: string) => ContinuationRecord[],
  input: { includeArchived?: boolean },
): StandaloneDiscussion[] {
  ctx.assertInitialized();
  const { includeArchived } = configurationInput(listRoomsInputSchema, input);
  const rows = ctx.db
    .prepare(
      `SELECT r.id,r.room_id AS roomId,r.status,r.task,r.title,r.created_at AS createdAt,r.updated_at AS updatedAt,r.members_snapshot AS members,
        json_extract(r.workflow_snapshot,'$.templateId') AS templateId,
        r.forked_from_run_id AS forkedFromRunId,r.forked_at_message_number AS forkedAtMessageNumber
      FROM workflow_runs r JOIN rooms m ON m.id=r.room_id WHERE m.kind='standalone' ${includeArchived ? '' : 'AND m.archived_at IS NULL'}
      ORDER BY r.updated_at DESC, r.created_at DESC, r.id DESC`,
    )
    .all() as Array<{
    id: string;
    roomId: string;
    status: string;
    task: string | null;
    title: string | null;
    createdAt: string;
    updatedAt: string;
    members: string | null;
    templateId: unknown;
    forkedFromRunId: string | null;
    forkedAtMessageNumber: number | null;
  }>;
  return configurationOutput(
    standaloneDiscussionsSchema,
    rows.map(({ members, templateId, title, forkedFromRunId, forkedAtMessageNumber, ...run }) => {
      const snapshot = members === null ? [] : (JSON.parse(members) as Array<{ displayName?: unknown; displayOrder?: unknown }>);
      const names = [...snapshot]
        .sort((a, b) => Number(a.displayOrder) - Number(b.displayOrder))
        .map(member => String(member.displayName ?? ''))
        .filter(Boolean);
      return {
        room: roomAgents.getRoomConfiguration(run.roomId)!,
        members: names,
        run: {
          ...run,
          ...(title ? { title } : {}),
          ...(forkedFromRunId ? { forkedFromRunId } : {}),
          ...(forkedAtMessageNumber ? { forkedAtMessageNumber } : {}),
          ...(run.status === 'error' && stoppedAtDurationLimit(ctx, run.id, listContinuations) ? { durationStop: true as const } : {}),
          ...(templateId === 'group-chat' ? { groupChat: true as const } : {}),
        },
      };
    }),
  );
}

export function queryRoomMessages(ctx: RepositoryContext, roomAgents: RoomAgentRepository, input: RoomMessagePageInput): RoomMessagePage {
  const { roomId, cursor, limit } = configurationInput(roomMessagePageInputSchema, input);
  return ctx.transaction(() => {
    if (!roomAgents.getRoom(roomId)) throw new ContractError('not_found');
    const maximum = ctx.db.prepare('SELECT COALESCE(MAX(sort_key),0) FROM messages WHERE room_id=?').pluck().get(roomId) as number;
    const through = cursor?.throughKey ?? maximum;
    const after = cursor?.afterKey ?? 0;
    if (
      cursor &&
      (cursor.roomId !== roomId ||
        after > through ||
        through > maximum ||
        [after, through].some(key => key > 0 && !ctx.db.prepare('SELECT 1 FROM messages WHERE room_id=? AND sort_key=?').get(roomId, key)))
    ) {
      throw new ContractError('invalid_input');
    }
    const rows = ctx.db
      .prepare(
        'SELECT id,room_id AS roomId,run_id AS runId,turn_id AS turnId,sender_type AS senderType,sender_name AS senderName,content,status,sort_key AS sortKey,created_at AS createdAt,updated_at AS updatedAt FROM messages WHERE room_id=? AND sort_key>? AND sort_key<=? ORDER BY sort_key LIMIT ?',
      )
      .all(roomId, after, through, limit + 1);
    const selected = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    return configurationOutput(roomMessagePageSchema, {
      items: selected,
      hasMore,
      nextCursor: hasMore ? { roomId, afterKey: (selected.at(-1) as { sortKey: number }).sortKey, throughKey: through } : null,
    });
  });
}

export function queryRoomRuns(
  ctx: RepositoryContext,
  roomAgents: RoomAgentRepository,
  listContinuations: (id: string) => ContinuationRecord[],
  input: RoomRunPageInput,
): RoomRunPage {
  const { roomId, cursor, limit } = configurationInput(roomRunPageInputSchema, input);
  return ctx.transaction(() => {
    if (!roomAgents.getRoom(roomId)) throw new ContractError('not_found');
    const upper = ctx.db.prepare('SELECT created_at AS createdAt,id FROM workflow_runs WHERE room_id=? ORDER BY created_at DESC,id DESC LIMIT 1').get(roomId) as
      | { createdAt: string; id: string }
      | undefined;
    if (!upper) {
      if (cursor) throw new ContractError('invalid_input');
      return { items: [], nextCursor: null, hasMore: false };
    }
    const through = cursor?.through ?? upper;
    const maximumRowId = ctx.db.prepare('SELECT COALESCE(MAX(rowid),0) FROM workflow_runs WHERE room_id=?').pluck().get(roomId) as number;
    const throughRowId = cursor?.throughRowId ?? maximumRowId;
    if (
      cursor &&
      (cursor.roomId !== roomId ||
        throughRowId > maximumRowId ||
        [cursor.after, through].some(point => !ctx.db.prepare('SELECT 1 FROM workflow_runs WHERE room_id=? AND created_at=? AND id=?').get(roomId, point.createdAt, point.id)) ||
        compareHistoryPoint(cursor.after, through) > 0 ||
        compareHistoryPoint(through, upper) > 0)
    ) {
      throw new ContractError('invalid_input');
    }
    const afterSql = cursor ? 'AND (created_at,id)>(?,?)' : '';
    const args = cursor
      ? [roomId, throughRowId, cursor.after.createdAt, cursor.after.id, through.createdAt, through.id, limit + 1]
      : [roomId, throughRowId, through.createdAt, through.id, limit + 1];
    const rows = ctx.db
      .prepare(
        `SELECT id,room_id AS roomId,status,task,title,created_at AS createdAt,updated_at AS updatedAt,json_extract(workflow_snapshot,'$.templateId') AS templateId,forked_from_run_id AS forkedFromRunId,forked_at_message_number AS forkedAtMessageNumber FROM workflow_runs WHERE room_id=? AND rowid<=? ${afterSql} AND (created_at,id)<=(?,?) ORDER BY created_at,id LIMIT ?`,
      )
      .all(...args) as Array<{ id: string; createdAt: string; title: string | null; templateId: unknown; forkedFromRunId: string | null; forkedAtMessageNumber: number | null }>;
    const selected = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const last = selected.at(-1)!;
    const items = selected.map(({ templateId, title, forkedFromRunId, forkedAtMessageNumber, ...row }) => ({
      ...row,
      ...(title ? { title } : {}),
      ...(forkedFromRunId ? { forkedFromRunId } : {}),
      ...(forkedAtMessageNumber ? { forkedAtMessageNumber } : {}),
      ...((row as { status?: string }).status === 'error' && stoppedAtDurationLimit(ctx, row.id, listContinuations) ? { durationStop: true as const } : {}),
      ...(templateId === 'group-chat' ? { groupChat: true as const } : {}),
    }));
    return configurationOutput(roomRunPageSchema, {
      items,
      hasMore,
      nextCursor: hasMore ? { roomId, throughRowId, after: { createdAt: last.createdAt, id: last.id }, through } : null,
    });
  });
}
