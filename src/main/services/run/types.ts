import type { ContextPressure } from '../../../shared/schemas/summary';
import type { DocumentContent } from '../../../shared/schemas/document';
import type { ReasoningEffort } from '../../../shared/schemas/provider';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import type { RunEvent } from '../../../shared/types/run';
import type { GroupChatCue } from '../../context/transcript';
import type { Database, GroupChatSpeaker, RunRecord, TurnRecord } from '../../database/Database';
import type { StreamChatInput } from '../../providers/types';
import type { WorkflowStep } from '../../workflow';

export type MemoryOrganizerHooks = {
  schedule(runId: string): void;
  hostMessageArrived(runId: string): void;
  cancel(runId: string): void;
};

export type RunContext = {
  runId: string;
  roomId: string;
  mode: 'automatic' | 'step';
  maxTurns: number;
  maxDurationMs: number;
  outputTokenLimit: number;
  abortController: AbortController;
  stopRequested: boolean;
  timedOut: boolean;
  promise: Promise<void>;
  members: MemberSnapshot[];
  elapsedBefore: number;
  segmentStartedAt?: number;
  deadline?: ReturnType<typeof setTimeout>;
  executing: boolean;
  failureReason?: string;
  // R12: a version regeneration runs outside the schedule and leaves the Run status unchanged.
  job?: { requestId?: string };
  // D149: a group-chat Run runs its own loop; `interrupt` says the current request was aborted by a new host message, not by a stop.
  groupChat?: boolean;
  interrupt?: boolean;
  turnFailed?: boolean;
  /** D182: explicit host-chosen reasoning effort for this Run (`auto` when omitted). */
  reasoningEffort?: ReasoningEffort;
  /** D186: whether parallel blind answering is enabled for open group-chat opinion rounds. */
  blindMode?: boolean;
};

export type RequestPreparation = {
  snapshot: ReturnType<Database['readRunSnapshot']>;
  current: { turnId: string; requestId: string; messageId: string; agentId: string; turnIndex: number };
  workflowStep?: WorkflowStep;
  repeat?: { messages: StreamChatInput['messages']; sourceRequestId: string; kind: 'retry' | 'continue' };
  /** R12: rebuild the existing Turn's input from current effective history before it and current host instructions. */
  regenerate?: { sourceMessageId: string };
  /** D153: this request is a group-chat reply. */
  groupChat?: GroupChatCue;
  /** D184: extracted text map for documents attached to this Run or its messages. */
  documentContents?: ReadonlyMap<string, DocumentContent>;
};

export type RunMessagesBuilder = (
  run: RunRecord,
  member: MemberSnapshot,
  turnIndex: number,
  preparation: RequestPreparation,
) => StreamChatInput['messages'];

export type RepeatAttempt =
  | {
      turn: TurnRecord;
      messages: StreamChatInput['messages'];
      modelId: string;
      sourceRequestId: string;
      kind: 'retry' | 'continue';
    }
  | {
      turn: TurnRecord;
      modelId: string;
      sourceRequestId: string;
      kind: 'regenerate';
      sourceMessageId: string;
      actionId: string;
      job: boolean;
      /** D102: continue a reply cut off by the output limit; the new version starts with the old text. */
      extend?: { messages: StreamChatInput['messages']; prefix: string };
    };

export type Snapshot = ReturnType<Database['readRunSnapshot']>;

/** A host-directed Turn: an @Override (D110) or one answer of a continuation (D111). Neither is a plan Turn. */
export type Directed = { kind: 'override' | 'continuation'; actionId: string };
export type Speaker = { member: MemberSnapshot | undefined; directed?: Directed };
export type EventListener = (event: RunEvent) => void;
export type PressureCacheEntry = { key: string; value?: ContextPressure };
export type BlindSynthesisTarget = { providerId: string; modelId: string; agentId: string; member: MemberSnapshot };
export type ScheduleTarget = { providerId: string; modelId: string; agentId: string };
export type GroupChatStepTarget = { speaker: GroupChatSpeaker; member: MemberSnapshot };

export const continuePrompt = 'Continue the previous response from where it stopped.';
export const summarySenderName = '讨论摘要';
export const hostSenderName = '主持人';
// A member whose role reads as a synthesizer writes summaries by default (same vocabulary as the built-in role guide).
export const summarizerPattern = /综合|总结|汇总|整合|归纳|synth|summar|integrat/iu;
export const imagesPlaceholder = (count: number) => (count ? `[图片 ${count} 张]` : '');
export const documentsPlaceholder = (count: number) => (count ? `[文档 ${count} 份]` : '');
export const excerpt = (text: string) => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > 60 ? `${flat.slice(0, 60)}…` : flat;
};

/** The message that currently represents a Turn: its slot's active version, else (legacy) its latest Attempt. */
export function activeMessageOf(snapshot: Pick<Snapshot, 'versions' | 'attempts' | 'messages'>, turnId: string) {
  const active = snapshot.versions.find(version => version.slotId === turnId && version.active);
  const id = active?.messageId ?? snapshot.attempts.filter(attempt => attempt.turnId === turnId).at(-1)?.messageId;
  return id === undefined ? undefined : snapshot.messages.find(message => message.id === id);
}

/** A Turn is settled when it completed and its effective version is complete (an edit, or a completed Attempt). */
export function turnSettled(snapshot: Snapshot, turn: TurnRecord): boolean {
  const message = activeMessageOf(snapshot, turn.id);
  if (turn.status !== 'completed' || !message || (message.status ?? 'completed') !== 'completed') return false;
  const attempt = snapshot.attempts.find(item => item.messageId === message.id);
  return attempt ? attempt.status === 'completed' : snapshot.versions.find(version => version.messageId === message.id)?.origin === 'edit';
}

export const planTurnsOf = (turns: readonly TurnRecord[]) =>
  [...turns].sort((a, b) => a.turnIndex - b.turnIndex).filter(turn => turn.overrideActionId === undefined);

/** D111: the latest continuation and the members still to answer it, in order. */
export function openContinuation(continuations: Snapshot['continuations'], turns: readonly TurnRecord[]) {
  const latest = continuations.at(-1);
  if (!latest) return undefined;
  const answered = turns.filter(turn => turn.overrideActionId === latest.actionId).length;
  return { continuation: latest, remaining: latest.agentIds.slice(answered) };
}

// Compare persisted DTO identity by fields; JSON property insertion order is not identity.
export const memberIdentity = (member: MemberSnapshot) =>
  JSON.stringify([
    member.agentId,
    member.displayName,
    member.roleTemplateId,
    member.systemPrompt,
    member.providerId,
    member.modelId,
    member.displayOrder,
  ]);

export const sameMembers = (left: readonly MemberSnapshot[] | null, right: readonly MemberSnapshot[]) =>
  left !== null && left.length === right.length && left.every((member, index) => memberIdentity(member) === memberIdentity(right[index]));

export const roles = [
  { id: 'agent-drafter', name: '起草者', role: 'Drafter' },
  { id: 'agent-critic', name: '审查者', role: 'Critic' },
  { id: 'agent-synthesizer', name: '综合者', role: 'Synthesizer' },
];
