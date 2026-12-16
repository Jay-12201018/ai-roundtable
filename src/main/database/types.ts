import type { ArtifactKind } from '../../shared/schemas/artifact';
import type { ImageAttachment } from '../../shared/schemas/attachment';
import type { DocumentAttachment } from '../../shared/schemas/document';
import type { ErrorCode } from '../../shared/schemas/error';
import type {
  GroupChatClassification,
  GroupChatIntent,
  GroupChatLength,
  GroupChatRoundState,
  GroupChatSpeakerSource,
  GroupChatSpeakerState,
} from '../../shared/schemas/groupChat';
import type { StoredRun } from '../../shared/schemas/persistence';
import type { StreamChatInput as StreamChatInputRecord } from '../../shared/contracts/provider';
import type { RequestUsage } from '../../shared/schemas/usage';

export type RoomRecord = {
  id: string;
  name: string;
  objective: string;
};

export type RunRecord = StoredRun;

/** D167: the one 常用阵容 room, made by migration 17. */
export const LINEUP_ROOM_ID = 'roundtable-lineup';
export const STANDALONE_ROOM_NAME = '独立讨论';

/** D149: one place in a group-chat round's queue. */
export type GroupChatSpeaker = {
  roundId: string;
  position: number;
  agentId: string;
  intent: GroupChatIntent;
  length: GroupChatLength;
  source: GroupChatSpeakerSource;
  assignment?: string;
  state: GroupChatSpeakerState;
  turnId?: string;
};

export type GroupChatRound = {
  id: string;
  runId: string;
  messageId?: string;
  classification: GroupChatClassification;
  state: GroupChatRoundState;
  scheduleMore: boolean;
  batchStart: number;
  createdAt: string;
  speakers: GroupChatSpeaker[];
  scheduleCalls: number;
  scheduling: boolean;
};

export type MessageRecord = {
  id: string;
  roomId: string;
  runId: string;
  senderType: string;
  senderName: string;
  content: string;
  status?: string;
  turnId?: string;
  /** D147: what the host attached; absent when nothing was. */
  attachments?: ImageAttachment[];
  /** D184: document & code attachments metadata on this host message; absent when none. */
  documents?: DocumentAttachment[];
  /** D181: provider-returned reasoning text persisted for collapsible UI display; never sent in public context. */
  reasoning?: string;
};

export type TurnRecord = {
  id: string;
  runId: string;
  agentId: string;
  status: string;
  requestId: string;
  turnIndex: number;
  partialContent: string;
  overrideActionId?: string;
};

export type VersionOrigin = 'original' | 'retry' | 'continue' | 'regenerate' | 'edit';

/** One version of a message slot (a Turn, or a host message); exactly one version per slot is active. */
export type VersionRecord = {
  messageId: string;
  runId: string;
  slotId: string;
  turnId?: string;
  versionNumber: number;
  origin: VersionOrigin;
  parentMessageId?: string;
  actionId?: string;
  basis: string[] | null;
  active: boolean;
};

export type VersionInput = {
  origin?: VersionOrigin;
  slotId?: string;
  parentMessageId?: string;
  actionId?: string;
  basis?: string[];
  activate?: boolean;
};

export type HostActionRecord = {
  id: string;
  runId: string;
  clientRequestId: string;
  kind: string;
  status: string;
  fingerprint: string;
  agentId?: string;
  messageId?: string;
  resultMessageId?: string;
  instructionId?: string;
  turnId?: string;
  createdAt: string;
  updatedAt: string;
};

/** D111: a finished discussion continued in the same Run: the host's interjection and who answers it, in order. */
export type ContinuationRecord = {
  actionId: string;
  runId: string;
  agentIds: string[];
  elapsedBaseMs: number;
  createdAt: string;
};

export type InstructionRevisionRecord = {
  id: string;
  runId: string;
  instructionId: string;
  revision: number;
  content: string | null;
  actionId: string;
  createdAt: string;
};

export type UsageRow = {
  runId: string;
  usage: RequestUsage;
};

export type SummaryRequestRecord = {
  requestId: string;
  summaryId: string;
  runId: string;
  messageId: string;
  clientRequestId: string;
  agentId: string;
  status: 'generating' | 'completed' | 'failed' | 'aborted' | 'interrupted';
  finishReason?: 'stop' | 'length';
  inputSnapshot: StreamChatInputRecord;
  createdAt: string;
  /** D125: from the request's summary_updated event (migration 9 has no column for it). */
  errorCode?: ErrorCode;
};

export type SummaryRecord = {
  id: string;
  runId: string;
  clientRequestId: string;
  agentId: string;
  covered: string[];
  basedOnSummaryId?: string;
  createdAt: string;
  requests: SummaryRequestRecord[];
  confirmedMessageIds: string[];
  revokedMessageIds: string[];
};

/** R14: one artifact and its versions, oldest first. */
export type ArtifactRequestRecord = {
  requestId: string;
  status: 'generating' | 'completed' | 'failed' | 'aborted' | 'interrupted';
  finishReason?: 'stop' | 'length';
  errorCode?: ErrorCode;
  createdAt: string;
};

export type ArtifactVersionRecord = {
  id: string;
  artifactId: string;
  runId: string;
  number: number;
  origin: 'generate' | 'regenerate' | 'edit';
  parentVersionId?: string;
  clientRequestId: string;
  agentId?: string;
  validation: 'pending' | 'valid' | 'invalid' | 'empty';
  rawOutput: string;
  contentJson: string | null;
  issuesJson: string | null;
  emptyReason: string | null;
  createdAt: string;
  updatedAt: string;
  request?: ArtifactRequestRecord;
  sources: string[];
  exports: Array<{ id: string; format: 'markdown' | 'json'; target: 'clipboard' | 'file'; fileName?: string; createdAt: string }>;
  /** R15: writes of a code version into a folder, oldest first. */
  codeWrites: Array<{ id: string; rootPath: string; written: number; skipped: number; failed: number; createdAt: string }>;
};

/** R15: one write of a code version and what happened to each of its files. */
export type CodeExportFileRecord = {
  path: string;
  action: 'create' | 'overwrite' | 'none';
  outcome: 'written' | 'skipped' | 'failed';
  reason?: string;
  contentSha256: string;
  bytes: number;
};

export type CodeExportRecord = {
  id: string;
  versionId: string;
  runId: string;
  clientRequestId: string;
  rootPath: string;
  createdAt: string;
  files: CodeExportFileRecord[];
};

export type ArtifactRecord = {
  id: string;
  runId: string;
  roomId: string;
  kind: ArtifactKind;
  clientRequestId: string;
  createdAt: string;
  versions: ArtifactVersionRecord[];
};

export type ProjectArtifactRecord = {
  artifactId: string;
  runId: string;
  roomId: string;
  versionId: string;
  kind: ArtifactKind;
  versionNumber: number;
  title: string;
  createdAt: string;
  sourceDiscussion: { runId: string; name: string; task: string; createdAt: string };
};

export type RunEventRecord = {
  runId: string;
  turnId?: string;
  type: string;
  payload: unknown;
  timestamp?: string;
  protocolVersion?: number;
  requestId?: string;
};

export type PersistedRunEvent = RunEventRecord & {
  sequence: number;
  timestamp: string;
  protocolVersion: number;
};

export type ModelDiscovery = {
  modelIds: string[];
  outcome: 'listed' | 'unsupported' | 'authentication_failed' | 'failed';
  checkedAt: string;
  listedAt: string | null;
};
