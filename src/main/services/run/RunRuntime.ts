import { ContractError } from '../../../shared/contracts/errors';
import { PROTOCOL_VERSION } from '../../../shared/schemas/common';
import type { DocumentContent } from '../../../shared/schemas/document';
import { publicError } from '../../../shared/schemas/error';
import { isGroupChatSnapshot } from '../../../shared/schemas/groupChat';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import type { ReasoningEffort } from '../../../shared/schemas/provider';
import { DEFAULT_OUTPUT_TOKEN_LIMIT, runEventSchema } from '../../../shared/schemas/run';
import { DEFAULT_RUN_DURATION_MS } from '../../../shared/schemas/workflow';
import type { RunEvent, RunStatus } from '../../../shared/types/run';
import type { ArtifactReader, MemoryReader, ModelBudget } from '../../context/wirePublicContext';
import type { Database, RunEventRecord, RunRecord, TurnRecord } from '../../database/Database';
import { transitionRun } from '../../orchestrator/stateMachine';
import type { ProviderRegistry } from '../../providers/ProviderRegistry';
import type { ProviderAdapter, StreamChatInput } from '../../providers/types';
import type { WorkflowSnapshot } from '../../workflow';
import type { RunWorkflow } from './RunWorkflow';
import type {
  EventListener,
  MemoryOrganizerHooks,
  PressureCacheEntry,
  RunContext,
  RunMessagesBuilder,
  Snapshot,
} from './types';

/** Shared in-memory runtime state, deadline/abort coordination, event ledger, and job scheduling primitives. */
export class RunRuntime {
  readonly contexts = new Map<string, RunContext>();
  readonly listeners = new Set<EventListener>();
  readonly activeRooms = new Set<string>();
  readonly workflowPreviews = new Map<string, WorkflowSnapshot>();
  readonly pressureCache = new Map<string, PressureCacheEntry>();
  readonly runReasoningEfforts = new Map<string, ReasoningEffort>();
  readonly runBlindModes = new Map<string, boolean>();
  readonly analysisControllers = new Set<AbortController>();
  shuttingDown = false;

  constructor(
    readonly database: Database,
    readonly provider: ProviderAdapter,
    readonly buildMessages: RunMessagesBuilder,
    readonly registry: ProviderRegistry | undefined,
    readonly modelBudget: (member: MemberSnapshot) => ModelBudget | undefined,
    readonly readMemories: MemoryReader,
    readonly readArtifacts: ArtifactReader,
    readonly memoryOrganizer: MemoryOrganizerHooks | undefined,
    readonly workflow: RunWorkflow,
    readonly getScheduleTimeoutMs: () => number,
    readonly getBlindSynthesisTimeoutMs: () => number,
  ) {}

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hasActiveRuns(): boolean {
    return this.activeRooms.size > 0;
  }

  isRegenerating(runId: string): boolean {
    return this.contexts.get(runId)?.job !== undefined;
  }

  /** True while a request of this Run (a Turn or a version regeneration) is in flight. */
  isExecuting(runId: string): boolean {
    return this.contexts.get(runId)?.executing ?? false;
  }

  requireRun(runId: string): RunRecord {
    const run = this.database.getRun(runId);
    if (!run) throw new ContractError('not_found');
    return run;
  }

  requireContext(runId: string): RunContext {
    const context = this.contexts.get(runId);
    if (!context) throw new ContractError('invalid_state');
    return context;
  }

  assertAvailable(context?: RunContext): void {
    if (this.shuttingDown) throw new ContractError('invalid_state');
    if (this.activeRooms.size && (!context || this.contexts.get(context.runId) !== context)) {
      throw new Error('Another room already has an active run');
    }
  }

  resolveRunReasoningEffort(
    runId: string,
    attempts?: ReadonlyArray<{ turnId: string; attemptIndex: number; createdAt?: string | null; inputSnapshot?: StreamChatInput | null }>,
    turns?: ReadonlyArray<Pick<TurnRecord, 'id' | 'turnIndex'>>,
  ): ReasoningEffort | undefined {
    const inMemory = this.runReasoningEfforts.get(runId);
    if (inMemory !== undefined) return inMemory;
    const list = [...(attempts ?? this.database.listAttempts(runId))];
    if (!list.length) return undefined;
    const turnOrder = new Map((turns ?? this.database.listTurns(runId)).map(turn => [turn.id, turn.turnIndex]));
    list.sort((a, b) => {
      const createdA = a.createdAt ?? '';
      const createdB = b.createdAt ?? '';
      if (createdA !== createdB) return createdA.localeCompare(createdB);
      const turnA = turnOrder.get(a.turnId) ?? Number.MAX_SAFE_INTEGER;
      const turnB = turnOrder.get(b.turnId) ?? Number.MAX_SAFE_INTEGER;
      if (turnA !== turnB) return turnA - turnB;
      return a.attemptIndex - b.attemptIndex;
    });
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const effort = list[index]?.inputSnapshot?.reasoningEffort;
      if (effort !== undefined) return effort;
    }
    return undefined;
  }

  /** D182: updates active reasoning effort for an existing Run (e.g. non-group-chat interjections). */
  setRunReasoningEffort(runId: string, reasoningEffort: ReasoningEffort): void {
    this.runReasoningEfforts.set(runId, reasoningEffort);
    const context = this.contexts.get(runId);
    if (context) context.reasoningEffort = reasoningEffort;
  }

  resolveRunBlindMode(
    runId: string,
    data?: Pick<Snapshot, 'run' | 'blindBatches' | 'groupChatRound'>,
  ): boolean | undefined {
    const context = this.contexts.get(runId);
    if (context?.blindMode !== undefined) return context.blindMode;
    const remembered = this.runBlindModes.get(runId);
    if (remembered !== undefined) return remembered;
    if (!data || !isGroupChatSnapshot(data.run.workflowSnapshot)) return undefined;
    if (!data.blindBatches.length) return undefined;
    const round = data.groupChatRound;
    if (round && !data.blindBatches.some(batch => batch.roundId === round.id)) {
      const nonBlindReplies = round.speakers.filter(
        speaker => speaker.state === 'started' && speaker.intent === 'reply' && speaker.source !== 'gather' && speaker.source !== 'mention',
      );
      if (round.classification !== 'gather' && round.classification !== 'mention' && nonBlindReplies.length >= 2) {
        return false;
      }
    }
    return true;
  }

  contextFrom(run: RunRecord): RunContext {
    if (run.task === null || run.membersSnapshot === null || !run.membersSnapshot.length || run.nextTurnIndex === null || run.elapsedExecutionMs === null) {
      throw new ContractError('unsupported');
    }
    const plan = this.workflow.workflowPlan(run);
    const reasoningEffort = this.resolveRunReasoningEffort(run.id);
    const blindMode = this.resolveRunBlindMode(run.id, {
      run,
      blindBatches: this.database.listBlindBatches(run.id),
      groupChatRound: this.database.latestGroupChatRound(run.id),
    });
    return {
      runId: run.id,
      roomId: run.roomId,
      members: run.membersSnapshot,
      ...(isGroupChatSnapshot(run.workflowSnapshot) ? { groupChat: true } : {}),
      mode: run.mode,
      maxTurns: Math.min(run.maxTurns, plan?.config.limits.maxTurns ?? Number.MAX_SAFE_INTEGER),
      maxDurationMs: this.durationLimit({ run, continuations: this.database.listContinuations(run.id) }),
      outputTokenLimit: Math.min(run.outputTokenLimit, plan?.config.limits.outputTokenLimit ?? Number.MAX_SAFE_INTEGER),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(blindMode !== undefined ? { blindMode } : {}),
      abortController: new AbortController(),
      stopRequested: false,
      timedOut: false,
      promise: Promise.resolve(),
      elapsedBefore: run.elapsedExecutionMs,
      executing: false,
    };
  }

  /**
   * The duration limit; a continued Run (D111) gets its full allowance again from the moment it was continued. A Run
   * starts with `maxDurationMs` no higher than its plan's limit; only the host continuing past it (D146) raises it.
   */
  durationLimit(data: Pick<Snapshot, 'run' | 'continuations'>): number {
    return Math.min(Number.MAX_SAFE_INTEGER, data.run.maxDurationMs + (data.continuations.at(-1)?.elapsedBaseMs ?? 0));
  }

  /** D146: stopped because the time ran out, whenever that was: older Runs read the same as new ones. */
  durationStop(data: Pick<Snapshot, 'run' | 'continuations'>): { limitMs: number; nextAllowanceMs: number } | undefined {
    const { run } = data;
    if (run.status !== 'error' || run.elapsedExecutionMs === null || run.task === null) return undefined;
    const limitMs = this.durationLimit(data);
    return run.elapsedExecutionMs >= limitMs ? { limitMs, nextAllowanceMs: Math.max(DEFAULT_RUN_DURATION_MS, run.maxDurationMs) } : undefined;
  }

  /** D146: the host asked to go on past a used-up duration, so it gets a fresh allowance. Nothing else ever calls this. */
  renewDuration(run: RunRecord, context: RunContext): { maxDurationMs?: number } {
    const continuations = this.database.listContinuations(run.id);
    const limit = this.durationLimit({ run, continuations });
    if (run.elapsedExecutionMs === null || run.elapsedExecutionMs < limit) return {};
    const maxDurationMs = run.elapsedExecutionMs + Math.max(DEFAULT_RUN_DURATION_MS, run.maxDurationMs) - (limit - run.maxDurationMs);
    context.maxDurationMs = this.durationLimit({ run: { ...run, maxDurationMs }, continuations });
    return { maxDurationMs };
  }

  /** D146: a summary or artifact of a stopped discussion is one request of its own; it is not cut off by the time the discussion used. */
  allowSideRequest(context: RunContext): void {
    const elapsed = this.elapsed(context);
    if (elapsed >= context.maxDurationMs) context.maxDurationMs = elapsed + DEFAULT_RUN_DURATION_MS;
  }

  elapsed(context: RunContext): number {
    return context.elapsedBefore + (context.segmentStartedAt === undefined ? 0 : Math.max(0, Math.floor(performance.now() - context.segmentStartedAt)));
  }

  persistElapsed(context: RunContext): void {
    this.database.updateRunProgress(context.runId, { elapsedExecutionMs: this.elapsed(context) });
  }

  armDeadline(context: RunContext): void {
    if (this.deadlineReached(context)) return;
    const remaining = context.maxDurationMs - this.elapsed(context);
    context.deadline = setTimeout(() => this.armDeadline(context), Math.min(remaining, 2147483647));
  }

  deadlineReached(context: RunContext): boolean {
    if (context.timedOut || this.elapsed(context) >= context.maxDurationMs) {
      context.timedOut = true;
      context.abortController.abort(new ContractError('timeout'));
      return true;
    }
    return false;
  }

  withAbort<T>(context: RunContext, work: () => Promise<T>): Promise<T> {
    const signal = context.abortController.signal;
    if (signal.aborted) return Promise.reject(new ContractError(context.timedOut ? 'timeout' : 'cancelled'));
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        signal.removeEventListener('abort', abort);
        reject(new ContractError(context.timedOut ? 'timeout' : 'cancelled'));
      };
      signal.addEventListener('abort', abort, { once: true });
      try {
        work().then(
          value => { signal.removeEventListener('abort', abort); resolve(value); },
          error => { signal.removeEventListener('abort', abort); reject(error); },
        );
      } catch (error) {
        signal.removeEventListener('abort', abort);
        reject(error);
      }
    });
  }

  /** D134: the output limit of one member's requests: the Run's, never above what that member's model takes. */
  memberOutputLimit(limit: number, member: MemberSnapshot): number {
    const budget = this.modelBudget(member);
    const modelMax = budget?.maxOutputTokens ?? limit;
    if (!budget || limit !== DEFAULT_OUTPUT_TOKEN_LIMIT || member.modelId === 'mock') return Math.min(limit, modelMax);
    // D135: a limit the host left at the default follows the model's setting, so raising it there works on the next retry.
    // At least half of the context stays for the discussion, whatever the setting says.
    return Math.min(modelMax, Math.max(limit, Math.floor(budget.contextWindowTokens / 2)));
  }

  /** The usage page counts what a service reported; a demo member's numbers are made up and stay out of it. */
  tracksUsage(member: MemberSnapshot): boolean {
    return Boolean(member.providerId && this.registry) && this.database.getProviderConfiguration(member.providerId!)?.kind !== 'mock';
  }

  /** D133: a request's usage from evidence only: provider usage of a terminal stream, or proof it was never sent. */
  closeRequestUsage(
    requestId: string,
    finishReason: string | undefined,
    usage: { inputTokens: number; outputTokens: number } | undefined,
    cacheHitTokens: number | undefined,
    dispatched: boolean,
  ): void {
    const tokens = usage ? { ...usage, ...(cacheHitTokens === undefined ? {} : { cacheHitTokens }) } : undefined;
    this.database.closeUsage(
      requestId,
      tokens && finishReason
        ? { state: 'reported', ...tokens }
        : dispatched
          ? { state: 'unknown', ...(tokens ? { observed: tokens } : {}) }
          : { state: 'not_sent' },
    );
  }

  setRunState(runId: string, patch: Parameters<Database['updateRun']>[1], payload: unknown): void {
    this.database.transaction(() => {
      if (patch.status) transitionRun(this.requireRun(runId).status, patch.status as RunStatus);
      this.database.updateRun(runId, patch);
      this.appendEvent(runId, 'run_state_changed', payload);
    });
  }

  appendAndNotify(runId: string, type: RunEvent['type'], payload: unknown): void {
    this.database.transaction(() => this.appendEvent(runId, type, payload));
  }

  appendEvent(runId: string, type: RunEvent['type'], payload: unknown): void {
    const turnId = payload && typeof payload === 'object' && 'turnId' in payload && typeof payload.turnId === 'string' ? payload.turnId : undefined;
    const requestId = turnId ? this.database.getLatestAttemptRequestId(turnId) : undefined;
    const event = this.toRunEvent({ runId, type, payload, turnId, requestId, protocolVersion: 1, sequence: 1, timestamp: new Date().toISOString() });
    if (!event) throw new ContractError('invalid_response');
    const saved = this.database.appendRunEvent({ runId, type, turnId: event.turnId, requestId: event.requestId, protocolVersion: 1, payload: event.payload, timestamp: event.timestamp });
    this.database.afterCommit(() => {
      const notification = this.toRunEvent(saved);
      if (notification) {
        for (const listener of this.listeners) {
          try { listener(notification); } catch { console.error('AI Roundtable event delivery failed'); }
        }
      }
    });
  }

  toRunEvent(record: RunEventRecord & { sequence: number }): RunEvent | undefined {
    if (record.protocolVersion !== undefined && record.protocolVersion !== 0 && record.protocolVersion !== 1) return;
    const payload = record.payload;
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined;
    let requestId: string | undefined;
    let turnId = record.turnId;
    let safePayload = payload;
    if ('turnId' in payload) {
      if (typeof payload.turnId !== 'string') return undefined;
      turnId ??= payload.turnId;
      const turn = this.database.getTurn(turnId);
      if (!turn || turn.runId !== record.runId || turn.id !== payload.turnId) return undefined;
      requestId = record.requestId ?? ('requestId' in payload && typeof payload.requestId === 'string' ? payload.requestId : turn.requestId);
      const attempt = this.database.getAttempt(requestId);
      if (record.protocolVersion === 1 && (!record.requestId || !attempt)) return;
      if (attempt ? attempt.runId !== record.runId || attempt.turnId !== turnId : requestId !== turn.requestId) return;
      if ('requestId' in payload && payload.requestId !== requestId || 'agentId' in payload && payload.agentId !== turn.agentId) return undefined;
      if ('messageId' in payload) {
        if (typeof payload.messageId !== 'string') return undefined;
        const message = this.database.getMessage(payload.messageId);
        if (!message || message.runId !== record.runId || message.turnId !== turnId
          || attempt && message.id !== attempt.messageId
          || 'senderName' in payload && payload.senderName !== message.senderName) return undefined;
      }
      // v0 stored raw failure strings; replace only at the output boundary, preserving history.
      if (record.protocolVersion !== 1 && (record.type === 'turn_failed' || record.type === 'turn_aborted') && 'error' in payload && typeof payload.error === 'string') {
        safePayload = { ...payload, error: publicError(record.type === 'turn_aborted' ? 'cancelled' : 'internal_error') };
      }
    }
    const parsed = runEventSchema.safeParse({ runId: record.runId, type: record.type, sequence: record.sequence, timestamp: record.timestamp, version: PROTOCOL_VERSION, turnId, requestId, payload: safePayload });
    return parsed.success ? parsed.data : undefined;
  }

  loadDocumentContents(snapshot: Pick<Snapshot, 'taskDocuments' | 'projectDocuments' | 'messages'>): Map<string, DocumentContent> | undefined {
    const ids = new Set<string>();
    for (const doc of snapshot.taskDocuments ?? []) ids.add(doc.id);
    for (const doc of snapshot.projectDocuments ?? []) ids.add(doc.id);
    for (const message of snapshot.messages) {
      for (const doc of message.documents ?? []) ids.add(doc.id);
    }
    if (ids.size === 0 || typeof this.database.getDocumentContent !== 'function') return undefined;
    const contents = new Map<string, DocumentContent>();
    for (const id of ids) {
      const content = this.database.getDocumentContent(id);
      if (content) contents.set(id, content);
    }
    return contents;
  }

  schedule(context: RunContext, change: () => void, runner: () => Promise<void>): void {
    this.assertAvailable(context);
    // Revalidate frozen references before retries/recovery, without replacing historical members.
    for (const member of context.members) {
      if (member.providerId === null && member.modelId === 'mock') continue;
      if (member.providerId === null || member.modelId === null) throw new ContractError('invalid_state');
      if (this.registry) this.registry.assertSelection(member.providerId, member.modelId);
      else if (this.database.validateModelSelection(member.providerId, member.modelId).kind !== 'mock') throw new ContractError('unsupported');
    }
    const previous = this.contexts.get(context.runId);
    const oldPromise = context.promise;
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    context.promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    void context.promise.catch(() => {});
    context.abortController = new AbortController();
    context.stopRequested = false;
    context.interrupt = false;
    context.timedOut = false;
    context.failureReason = undefined;
    context.segmentStartedAt = performance.now();
    context.executing = true;
    this.contexts.set(context.runId, context);
    this.activeRooms.add(context.roomId);
    try { this.database.transaction(change); }
    catch (error) {
      context.executing = false;
      context.segmentStartedAt = undefined;
      context.promise = oldPromise;
      if (!previous) { this.contexts.delete(context.runId); this.activeRooms.delete(context.roomId); }
      resolve();
      throw error;
    }
    if (!context.job) this.memoryOrganizer?.cancel(context.runId);
    this.armDeadline(context);
    void runner().then(resolve, error => {
      clearTimeout(context.deadline);
      context.elapsedBefore = this.elapsed(context);
      context.segmentStartedAt = undefined;
      context.executing = false;
      context.abortController.abort();
      reject(error);
    });
  }

  async abortJob(context: RunContext): Promise<void> {
    context.stopRequested = true;
    context.abortController.abort(new ContractError('cancelled'));
    await context.promise.catch(() => {});
  }

  endJob(context: RunContext, actionId?: string): void {
    clearTimeout(context.deadline);
    const elapsed = this.elapsed(context);
    this.database.transaction(() => {
      this.database.updateRunProgress(context.runId, { elapsedExecutionMs: elapsed });
      const paused = this.requireRun(context.runId).status === 'paused';
      this.database.afterCommit(() => {
        context.elapsedBefore = elapsed;
        context.segmentStartedAt = undefined;
        context.executing = false;
        context.job = undefined;
        context.stopRequested = false;
        if (!paused) { this.contexts.delete(context.runId); this.activeRooms.delete(context.roomId); }
      });
      // Clearing the in-flight marker is itself a visible host-state change.
      if (actionId) this.appendEvent(context.runId, 'host_updated', { actionId, kind: 'regenerateMessage' });
    });
  }
}
