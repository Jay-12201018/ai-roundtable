import { z } from 'zod';
import { messageStatusValues, runStatusValues, turnStatusValues } from '../types/run';
import { idSchema, modelIdSchema, PROTOCOL_VERSION, sequenceSchema, timestampSchema, workflowSnapshotSchema } from './common';
import { apiErrorSchema, errorCodeSchema } from './error';
import { executionMetadataSchema, attemptSnapshotSchema } from './persistence';

import { workflowConfigSchema, workflowProgressSchema } from './workflow';
import { hostStateSchema, hostUpdatedPayloadSchema, messageVersionSchema } from './host';
import { requestUsageSchema } from './usage';
import { contextPressureSchema, contextSummarySchema, summaryRequestStatusValues } from './summary';
import { runContinuationSchema } from './continuation';
import { attachmentIdsSchema, imageAttachmentsSchema } from './attachment';
import { documentAttachmentSchema, documentAttachmentsSchema, documentIdsSchema, MAX_PROJECT_DOCUMENTS, projectDocumentIdsSchema } from './document';
import { blindBatchSchema, groupChatStateSchema, groupChatRoundStateValues } from './groupChat';
import { MAX_ARTIFACT_REFERENCES } from './artifact';
import { reasoningEffortSchema } from './provider';

/**
 * D103, D134: the default single-output limit. Current models spend reasoning tokens out of this same limit, so the
 * former 4096 could be used up before any visible text.
 */
export const DEFAULT_OUTPUT_TOKEN_LIMIT = 8192;
export const startRunInputSchema = z.object({
  roomId: idSchema, task: z.string().trim().min(1), attachmentIds: attachmentIdsSchema.optional(),
  /** D184: local documents attached to the opening task, and optional explicit subset of project reference documents. */
  documentIds: documentIdsSchema.optional(),
  projectDocumentIds: projectDocumentIdsSchema.optional(),
  workflowSnapshot: workflowSnapshotSchema.optional(), workflowConfig: workflowConfigSchema.optional(), workflowPreviewId: idSchema.optional(),
  /** D173: Main validates these effective project artifact versions against the new Run's project. */
  artifactVersionIds: z.array(idSchema).max(MAX_ARTIFACT_REFERENCES).optional().superRefine((ids, ctx) => { if (ids && new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: '成果不能重复选择' }); }),
  mode: z.enum(['automatic', 'step']).optional(),
  maxTurns: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  maxDurationMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  outputTokenLimit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  /** D182: optional host-chosen thinking intensity (`auto` by default). */
  reasoningEffort: reasoningEffortSchema.optional(),
  /** D186: optional parallel blind-answer toggle for group-chat opinion/review rounds. */
  blindMode: z.boolean().optional(),
}).strict();
export const interruptedRunDecisionSchema = z.enum(['inspect', 'resume', 'retry', 'discard']);
export const runCursorSchema = z.object({ runId: idSchema, cursor: sequenceSchema }).strict();
export const retryTurnInputSchema = z.object({ runId: idSchema, turnId: idSchema }).strict();
export const continueMessageInputSchema = z.object({ runId: idSchema, messageId: idSchema }).strict();
export const RUN_TITLE_MAX_CHARS = 60;
export const renameRunInputSchema = z.object({ runId: idSchema, title: z.string().trim().min(1).max(RUN_TITLE_MAX_CHARS) }).strict();
export const renameRunResultSchema = z.object({ runId: idSchema, title: z.string().trim().min(1).max(RUN_TITLE_MAX_CHARS) }).strict();
/** D185: branch provenance recorded when a new discussion is forked from any message of another discussion. */
export const runForkOriginSchema = z.object({
  runId: idSchema,
  roomId: idSchema,
  title: z.string().trim().min(1).max(80).optional(),
  messageId: idSchema.optional(),
  messageNumber: z.number().int().min(1),
}).strict();
export const forkRunInputSchema = z.object({
  runId: idSchema,
  messageId: idSchema,
  title: z.string().trim().min(1).max(RUN_TITLE_MAX_CHARS).optional(),
}).strict();
/** D183: export a whole discussion as clean Markdown to clipboard or a Main-owned save dialog. */
export const exportRunMarkdownInputSchema = z.object({
  runId: idSchema,
  target: z.enum(['clipboard', 'file']),
  includeReasoning: z.boolean().optional(),
  includeArtifacts: z.boolean().optional(),
}).strict();
export const exportRunMarkdownResultSchema = z.object({
  runId: idSchema,
  target: z.enum(['clipboard', 'file']),
  text: z.string().max(4_000_000).optional(),
  saved: z.boolean(),
  fileName: z.string().max(260).optional(),
}).strict();
export const recoveryInputSchema = z.object({ runId: idSchema, decision: interruptedRunDecisionSchema }).strict();

export const turnSnapshotSchema = z.object({
  turnId: idSchema, runId: idSchema, agentId: idSchema, turnIndex: sequenceSchema.optional(), status: z.enum(turnStatusValues),
  requestId: idSchema.optional(), messageId: idSchema.optional(), outputText: z.string().optional(),
  startedAt: timestampSchema.optional(), completedAt: timestampSchema.optional(),
  // R12: present only for a host-directed Turn — an @Override (D110) or an answer in a continuation (D111). Such a
  // Turn is inserted outside the plan: it takes no workflow step and does not count toward the plan's turn limit.
  overrideActionId: idSchema.optional(),
}).strict();
export const messageSnapshotSchema = z.object({
  id: idSchema, senderName: z.string().trim().min(1), content: z.string(), status: z.enum(messageStatusValues),
  /** D147: what the host attached. Agents never have any. */
  attachments: imageAttachmentsSchema.optional(),
  /** D184: document & code attachments on this host message (metadata only). */
  documents: documentAttachmentsSchema.optional(),
  /** D181: provider-returned reasoning text persisted for collapsible display; never sent in public context. */
  reasoning: z.string().optional(),
}).strict();
export const runSnapshotSchema = z.object({
  runId: idSchema, roomId: idSchema, status: z.enum(runStatusValues), sequence: sequenceSchema,
  /** D180: optional concise discussion title (auto-distilled or host-renamed). */
  title: z.string().trim().min(1).max(80).optional(),
  workflowSnapshot: workflowSnapshotSchema, currentTurnId: idSchema.optional(), activeAgentId: idSchema.optional(),
  /** D186: all concurrently running turn IDs during a parallel blind-answer batch. */
  activeTurnIds: z.array(idSchema).max(16).optional(),
  turns: z.array(turnSnapshotSchema), messages: z.array(messageSnapshotSchema),
  /** D147: the images attached to the goal. */
  taskAttachments: imageAttachmentsSchema.optional(),
  /** D184: documents attached to the opening task, and project reference documents bound to this Run. */
  taskDocuments: documentAttachmentsSchema.optional(),
  projectDocuments: z.array(documentAttachmentSchema).max(MAX_PROJECT_DOCUMENTS).optional(),
  startedAt: timestampSchema.optional(), updatedAt: timestampSchema,
  workflow: workflowProgressSchema.optional(), execution: executionMetadataSchema.optional(), attempts: z.array(attemptSnapshotSchema).optional(),
  versions: z.array(messageVersionSchema).optional(), host: hostStateSchema.optional(),
  /** The most recent turn failure, with what the service said, for the host to read after a restart too. */
  lastFailure: apiErrorSchema.optional(),
  /** D146: the Run stopped at its duration limit, in ms; continuing allows `nextAllowanceMs` more. */
  durationStop: z.object({ limitMs: z.number().int().positive(), nextAllowanceMs: z.number().int().positive() }).strict().optional(),
  /** D133: token usage of this Run's real requests, one row per request. */
  usage: z.array(requestUsageSchema).optional(),
  // R13B (D107): conversation summaries and how full the next request's context is.
  summaries: z.array(contextSummarySchema).max(256).optional(), contextPressure: contextPressureSchema.optional(),
  // D111: continuations of a finished discussion, oldest first.
  continuations: z.array(runContinuationSchema).max(4096).optional(),
  // R14 (D120): artifact requests of this Run, so every ledger row names a request; artifacts are read with artifact.list.
  artifactRequestIds: z.array(idSchema).max(100000).optional(),
  // D149: present only for a group-chat Run.
  groupChat: groupChatStateSchema.optional(),
  /** D182: active thinking effort persisted on this Run's snapshot (`auto` when omitted). */
  reasoningEffort: reasoningEffortSchema.optional(),
  /** D186: whether parallel blind answering is enabled for this group-chat Run. */
  blindMode: z.boolean().optional(),
  /** D185: branch provenance when this discussion was forked from another discussion's message. */
  forkedFrom: runForkOriginSchema.optional(),
}).strict().superRefine((snapshot, ctx) => {
  const summaryRequests = new Map((snapshot.summaries ?? []).flatMap(summary => summary.requests.map(request => [request.requestId, request.messageId] as const)));
  const current = snapshot.turns.find((turn) => turn.turnId === snapshot.currentTurnId);
  if (snapshot.turns.some((turn) => turn.runId !== snapshot.runId)
    || new Set(snapshot.turns.map((turn) => turn.turnId)).size !== snapshot.turns.length
    || new Set(snapshot.messages.map((message) => message.id)).size !== snapshot.messages.length
    || (snapshot.currentTurnId !== undefined && (!current || current.status !== 'running'))
    || (snapshot.activeAgentId !== undefined && snapshot.activeAgentId !== current?.agentId)
    || (snapshot.activeTurnIds !== undefined && (new Set(snapshot.activeTurnIds).size !== snapshot.activeTurnIds.length
      || snapshot.activeTurnIds.some(id => !snapshot.turns.some(turn => turn.turnId === id && turn.status === 'running'))))
    || snapshot.turns.some((turn) => turn.messageId !== undefined && !snapshot.messages.some((message) => message.id === turn.messageId))
    || new Set(snapshot.attempts?.map(a=>a.requestId)).size !== (snapshot.attempts?.length ?? 0)
    || snapshot.attempts?.some(a=>a.runId!==snapshot.runId || !snapshot.turns.some(t=>t.turnId===a.turnId) || !snapshot.messages.some(m=>m.id===a.messageId))
    || new Set(snapshot.usage?.map(c=>c.requestId)).size !== (snapshot.usage?.length ?? 0)
    || snapshot.usage?.some(c=>c.kind==='summary' ? !summaryRequests.has(c.requestId) : c.kind==='artifact' ? !snapshot.artifactRequestIds?.includes(c.requestId) : c.kind==='schedule' ? !snapshot.groupChat?.scheduleRequestIds.includes(c.requestId) : c.kind==='memory' ? false : !snapshot.attempts?.some(a=>a.requestId===c.requestId))
    || [...summaryRequests.values()].some(messageId => !snapshot.messages.some(message => message.id === messageId))
    || snapshot.continuations?.some(item => item.messageId !== undefined && !snapshot.messages.some(message => message.id === item.messageId))) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent snapshot identities' });
  }
  if (snapshot.versions && !versionsConsistent(snapshot)) ctx.addIssue({ code: 'custom', message: 'Inconsistent message versions' });
});

function versionsConsistent(snapshot: { messages: { id: string }[]; turns: { turnId: string }[]; attempts?: { requestId: string; messageId: string }[];
  versions?: z.infer<typeof messageVersionSchema>[]; host?: z.infer<typeof hostStateSchema> }): boolean {
  const versions = snapshot.versions!;
  const messages = new Set(snapshot.messages.map(message => message.id));
  const ids = new Set(versions.map(version => version.messageId));
  const slots = new Map<string, number>();
  for (const version of versions) slots.set(version.slotId, (slots.get(version.slotId) ?? 0) + (version.active ? 1 : 0));
  return ids.size === versions.length && versions.every(version => messages.has(version.messageId)
    && (version.parentMessageId === undefined || ids.has(version.parentMessageId))
    && (version.turnId === undefined || snapshot.turns.some(turn => turn.turnId === version.turnId))
    && (version.requestId === undefined || snapshot.attempts?.some(a => a.requestId === version.requestId && a.messageId === version.messageId))
    && version.affectedBy.every(id => ids.has(id)))
    && [...slots.values()].every(count => count === 1)
    && (!snapshot.host?.generation || versions.some(v => v.messageId === snapshot.host!.generation!.messageId && !v.active));
}

const base = { version: z.literal(PROTOCOL_VERSION), runId: idSchema, sequence: sequenceSchema.refine((value) => value > 0), timestamp: timestampSchema };
const runIdentity = { turnId: z.never().optional(), requestId: z.never().optional() };
const turnIdentity = { turnId: idSchema, requestId: idSchema };
const messagePayload = { turnId: idSchema, messageId: idSchema };
const deltaPayload = z.object({ ...messagePayload, senderName: z.string().trim().min(1), text: z.string() }).strict();
const turnEndedPayload = z.object(messagePayload).strict();
const turnErrorPayload = turnEndedPayload.extend({ error: apiErrorSchema }).strict();
export const runEventSchema = z.discriminatedUnion('type', [
  z.object({ ...base, ...runIdentity, type: z.literal('run_state_changed'), payload: z.object({ status: z.enum(runStatusValues), reason: z.enum(['Maximum run duration reached', 'discarded after interruption']).optional() }).strict() }).strict(),
  z.object({ ...base, ...turnIdentity, type: z.literal('turn_started'), payload: z.object({ ...messagePayload, agentId: idSchema, requestId: idSchema }).strict() }).strict(),
  z.object({ ...base, ...turnIdentity, type: z.literal('text_delta'), payload: deltaPayload }).strict(),
  z.object({ ...base, ...turnIdentity, type: z.literal('reasoning_summary_delta'), payload: deltaPayload }).strict(),
  z.object({ ...base, ...turnIdentity, type: z.literal('usage_updated'), payload: z.object({ turnId: idSchema, inputTokens: sequenceSchema, outputTokens: sequenceSchema }).strict() }).strict(),
  z.object({ ...base, ...turnIdentity, type: z.literal('turn_completed'), payload: turnEndedPayload }).strict(),
  z.object({ ...base, ...turnIdentity, type: z.literal('turn_aborted'), payload: turnErrorPayload }).strict(),
  z.object({ ...base, ...turnIdentity, type: z.literal('turn_failed'), payload: turnErrorPayload }).strict(),
  z.object({ ...base, ...runIdentity, type: z.literal('host_updated'), payload: hostUpdatedPayloadSchema }).strict(),
  // R13B: run-level ledger and summary notifications; a summary has no Turn, so its text streams as run-level deltas.
  // D133: nothing emits this any more; old Runs keep these events and recovery still has to read them.
  z.object({ ...base, ...runIdentity, type: z.literal('budget_updated'), payload: z.object({ reason: z.enum(['top_up', 'write_off']) }).strict() }).strict(),
  z.object({ ...base, ...runIdentity, type: z.literal('summary_updated'), payload: z.object({ summaryId: idSchema, messageId: idSchema,
    status: z.enum([...summaryRequestStatusValues, 'confirmed', 'revoked']),
    // D125: the public error code of a failed or stopped summary request; migration 9 stays unchanged.
    errorCode: errorCodeSchema.optional() }).strict() }).strict(),
  z.object({ ...base, ...runIdentity, type: z.literal('summary_delta'), payload: z.object({ summaryId: idSchema, messageId: idSchema, text: z.string() }).strict() }).strict(),
  // R14 (D120): an artifact version changed (generating, completed, failed, adopted, edited, exported). Artifacts are
  // read with artifact.list; the event only tells the page to read again.
  z.object({ ...base, ...runIdentity, type: z.literal('artifact_updated'), payload: z.object({ artifactId: idSchema, versionId: idSchema,
    status: z.enum(['generating', 'completed', 'failed', 'aborted', 'adopted', 'edited', 'exported']) }).strict() }).strict(),
  // D149 / D186: the group chat's queue or blind-answer batch changed; the event tells the page to read again.
  z.object({ ...base, ...runIdentity, type: z.literal('group_chat_updated'), payload: z.object({ roundId: idSchema, state: z.enum(groupChatRoundStateValues), batchId: idSchema.optional() }).strict() }).strict(),
  // D180: the discussion's display title changed (auto-distilled or host-renamed).
  z.object({ ...base, ...runIdentity, type: z.literal('run_title_updated'), payload: z.object({ title: z.string().trim().min(1).max(80) }).strict() }).strict(),
  z.object({ ...base, ...runIdentity, type: z.literal('snapshot_required'), payload: z.object({ reason: z.enum(['invalid_event', 'incompatible_version', 'sequence_gap']) }).strict() }).strict(),
]).superRefine((event, ctx) => {
  if ('turnId' in event.payload && event.payload.turnId !== event.turnId
    || 'requestId' in event.payload && event.payload.requestId !== event.requestId) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent event identities' });
  }
});

export const runSubscriptionSchema = z.object({
  snapshot: runSnapshotSchema, events: z.array(runEventSchema), nextCursor: sequenceSchema, resyncRequired: z.boolean(),
}).strict().superRefine((subscription, ctx) => {
  if (subscription.nextCursor !== subscription.snapshot.sequence
    || subscription.resyncRequired && subscription.events.length > 0
    || subscription.events.some((event, index, events) => event.runId !== subscription.snapshot.runId
      || event.sequence > subscription.snapshot.sequence
      || index > 0 && event.sequence !== events[index - 1].sequence + 1)
    || subscription.events.some((event) => {
      if (event.type === 'run_state_changed' || event.type === 'snapshot_required' || event.type === 'host_updated'
        || event.type === 'budget_updated' || event.type === 'summary_updated' || event.type === 'summary_delta' || event.type === 'artifact_updated' || event.type === 'group_chat_updated' || event.type === 'run_title_updated') return false;
      const turn = subscription.snapshot.turns.find((turn) => turn.turnId === event.turnId);
      const attempt = subscription.snapshot.attempts?.find(a=>a.requestId===event.requestId);
      return !turn || (attempt ? attempt.turnId!==turn.turnId || attempt.runId!==event.runId : turn.requestId!==event.requestId)
        || 'messageId' in event.payload && (attempt ? attempt.messageId : turn.messageId) !== event.payload.messageId
        || 'agentId' in event.payload && turn.agentId !== event.payload.agentId;
    })) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent subscription cursor' });
  }
});

export const runCommandSchema = z.discriminatedUnion('command', [
  startRunInputSchema.extend({ command: z.literal('start') }).strict(),
  z.object({ command: z.literal('pause'), runId: idSchema }).strict(),
  z.object({ command: z.literal('stop'), runId: idSchema }).strict(),
  z.object({ command: z.literal('step'), runId: idSchema }).strict(),
  z.object({ command: z.literal('resumeRun'), runId: idSchema }).strict(),
  retryTurnInputSchema.extend({ command: z.literal('retryTurn') }).strict(),
  continueMessageInputSchema.extend({ command: z.literal('continueMessage') }).strict(),
  recoveryInputSchema.extend({ command: z.literal('recoverInterruptedRun') }).strict(),
]);
export const forkRunResultSchema = z.object({
  runId: idSchema,
  roomId: idSchema,
  roomKind: z.enum(['project', 'standalone']),
  title: z.string().trim().min(1).max(80).optional(),
  snapshot: runSnapshotSchema,
}).strict();
/** D186: explicitly synthesize consensus & divergences for one completed parallel blind-answer batch. */
export const analyzeBlindBatchInputSchema = z.object({
  runId: idSchema,
  batchId: idSchema,
}).strict();
export const analyzeBlindBatchResultSchema = z.object({
  runId: idSchema,
  batch: blindBatchSchema,
}).strict();
/** D192: on-demand read-only context & prompt-cache inspection for one persisted Attempt (never returns keys or providerRequestId). */
export const inspectAttemptInputSchema = z.object({
  runId: idSchema,
  requestId: idSchema,
}).strict();
export const inspectedContextMessageSchema = z.object({
  index: sequenceSchema,
  role: z.enum(['system', 'user', 'assistant']),
  section: z.enum(['static_prefix', 'dynamic_history']),
  text: z.string(),
  charCount: sequenceSchema,
  estimatedTokens: sequenceSchema,
  imageCount: sequenceSchema,
  hasQuotedDocument: z.boolean(),
}).strict();
export const attemptInspectionGuardsSchema = z.object({
  staticPrefixCount: sequenceSchema,
  staticPrefixChars: sequenceSchema,
  staticPrefixEstimatedTokens: sequenceSchema,
  dynamicMessageCount: sequenceSchema,
  dynamicChars: sequenceSchema,
  dynamicEstimatedTokens: sequenceSchema,
  reasoningStripped: z.literal(true),
  runReasoningMessageCount: sequenceSchema,
  documentSafeQuoted: z.boolean(),
  blindIsolated: z.boolean(),
}).strict();
export const attemptInspectionSchema = z.object({
  runId: idSchema,
  requestId: idSchema,
  turnId: idSchema,
  messageId: idSchema,
  agentId: idSchema.optional(),
  agentName: z.string().trim().min(1).max(200).optional(),
  providerId: idSchema.optional(),
  modelId: modelIdSchema,
  status: z.enum(turnStatusValues),
  finishReason: z.enum(['stop', 'length']).optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  fastReply: z.boolean().optional(),
  outputTokenLimit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  createdAt: timestampSchema,
  usage: requestUsageSchema.optional(),
  cacheHitRate: z.number().min(0).max(1).optional(),
  available: z.boolean(),
  unavailableReason: z.string().trim().min(1).max(200).optional(),
  guards: attemptInspectionGuardsSchema.optional(),
  messages: z.array(inspectedContextMessageSchema),
}).strict();
export type InspectAttemptInput = z.infer<typeof inspectAttemptInputSchema>;
export type InspectedContextMessage = z.infer<typeof inspectedContextMessageSchema>;
export type AttemptInspectionGuards = z.infer<typeof attemptInspectionGuardsSchema>;
export type AttemptInspection = z.infer<typeof attemptInspectionSchema>;
export type RunForkOrigin = z.infer<typeof runForkOriginSchema>;
export type RunSnapshotInput = z.input<typeof runSnapshotSchema>;
export type RunEventInput = z.input<typeof runEventSchema>;
