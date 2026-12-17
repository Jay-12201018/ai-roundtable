import { createHash, randomUUID } from 'node:crypto';
import { ContractError, toPublicError } from '../../../shared/contracts/errors';
import {
  continuationPreviewInputSchema,
  continueDiscussionInputSchema,
  type ContinuationPreview,
  type ContinuationPreviewInput,
  type ContinueDiscussionInput,
  type ContinueDiscussionResult,
} from '../../../shared/schemas/continuation';
import { inputError } from '../../../shared/schemas/error';
import { isGroupChatSnapshot } from '../../../shared/schemas/groupChat';
import type { HostCommandKind } from '../../../shared/schemas/host';
import { streamChatInputSchema } from '../../../shared/schemas/provider';
import { interruptedRunDecisionSchema } from '../../../shared/schemas/run';
import type { InterruptedRunDecision, TurnStatus } from '../../../shared/types/run';
import type { RunRecord } from '../../database/Database';
import { assertRunCommand, canRetryTurn } from '../../orchestrator/stateMachine';
import type { StreamChatInput } from '../../providers/types';
import type { GroupChatRoundHelpers } from './GroupChatRoundHelpers';
import type { RunEvidence } from './RunEvidence';
import type { RunLoopService } from './RunLoopService';
import type { RunRuntime } from './RunRuntime';
import type { TurnStreamer } from './TurnStreamer';
import { continuePrompt, hostSenderName, planTurnsOf, turnSettled, type RunContext } from './types';

/** Handles step/resume controls, turn retries/continuations, host overrides, regenerations, and interruption recovery. */
export class RunControlsService {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly evidence: RunEvidence,
    private readonly roundHelpers: GroupChatRoundHelpers,
    private readonly turnStreamer: TurnStreamer,
    private readonly runLoop: RunLoopService,
  ) {}

  async step(runId: string): Promise<void> {
    await this.resumePaused(runId, 'step');
  }

  async resumeRun(runId: string): Promise<void> {
    const run = this.runtime.requireRun(runId);
    if (this.runtime.durationStop({ run, continuations: this.runtime.database.listContinuations(runId) })) {
      await this.continueAfterLimit(run);
      return;
    }
    await this.resumePaused(runId, 'automatic');
  }

  /**
   * D146: a discussion stopped at its duration limit carries on where it was. Only the host's click gets here: what was
   * unfinished is asked again as a new Attempt beside the old one, or the next member speaks if a stop fell between turns.
   */
  private async continueAfterLimit(run: RunRecord): Promise<void> {
    const last = this.runtime.database.listTurns(run.id).at(-1);
    if (last && canRetryTurn(last.status as TurnStatus)) { await this.repeatAttempt(run.id, last.id); return; }
    const context = this.runtime.contexts.get(run.id) ?? this.runtime.contextFrom(run);
    if (context.executing) throw new ContractError('invalid_state');
    this.evidence.assertSettled(run.id);
    const renewed = this.runtime.renewDuration(run, context);
    this.runLoop.scheduleRun(context, () => this.runtime.setRunState(run.id, { status: 'running', finishedAt: null, lastError: null, ...renewed }, { status: 'running' }));
    await context.promise;
  }

  private async resumePaused(runId: string, mode: RunContext['mode']): Promise<void> {
    const run = this.runtime.requireRun(runId);
    assertRunCommand(mode === 'step' ? 'step' : 'resumeRun', run.status);
    this.runtime.workflow.workflowPlan(run);
    const context = this.runtime.contexts.get(runId) ?? this.runtime.contextFrom(run);
    if (context.executing) throw new ContractError('invalid_state');
    this.evidence.assertSettled(runId);
    const renewed = this.runtime.renewDuration(run, context);
    context.mode = mode;
    this.runLoop.scheduleRun(context, () => this.runtime.setRunState(runId, { status: 'running', mode, ...renewed }, { status: 'running' }));
    await context.promise;
  }

  async retryTurn(runId: string, turnId: string): Promise<void> {
    await this.repeatAttempt(runId, turnId);
  }

  async continueMessage(runId: string, messageId: string): Promise<void> {
    const run = this.runtime.requireRun(runId);
    this.runtime.contextFrom(run); // Legacy inputs are unknown, never reconstructed from room text.
    const message = this.runtime.database.getMessage(messageId);
    if (!message || message.runId !== runId || !message.turnId || !message.content) throw new ContractError('invalid_state');
    const latest = this.runtime.database.getLatestAttemptRequestId(message.turnId);
    if (!latest || this.runtime.database.getAttempt(latest)?.messageId !== messageId) throw new ContractError('invalid_state');
    await this.repeatAttempt(runId, message.turnId, message.content);
  }

  private async repeatAttempt(runId: string, turnId: string, suffixOf?: string): Promise<void> {
    const run = this.runtime.requireRun(runId);
    const context = this.runtime.contexts.get(runId) ?? this.runtime.contextFrom(run);
    if (context.executing) throw new ContractError('invalid_state');
    // D155: in a group chat a failed reply stays in its place while the others go on, so any of them can be asked again, once the chat is waiting.
    const groupChat = this.roundHelpers.isGroupChat(run);
    if (!(groupChat && run.status === 'completed')) assertRunCommand(suffixOf === undefined ? 'retryTurn' : 'continueMessage', run.status);
    const turns = this.runtime.database.listTurns(runId);
    const turn = groupChat ? turns.find(item => item.id === turnId) : turns.at(-1);
    const requestId = this.runtime.database.getLatestAttemptRequestId(turnId);
    const attempt = requestId ? this.runtime.database.getAttempt(requestId) : undefined;
    if (!turn || turn.id !== turnId || !canRetryTurn(turn.status as TurnStatus) || !attempt
      || !canRetryTurn(attempt.status) || !attempt.inputSnapshot) throw new ContractError('invalid_state');
    const renewed = this.runtime.renewDuration(run, context);
    const messages = suffixOf === undefined
      ? attempt.inputSnapshot.messages
      : [
          ...attempt.inputSnapshot.messages,
          { role: 'assistant' as const, content: suffixOf },
          { role: 'user' as const, content: continuePrompt },
        ];
    this.runLoop.scheduleRun(
      context,
      () => this.runtime.setRunState(runId, { status: 'running', finishedAt: null, lastError: null, ...renewed }, { status: 'running' }),
      { turn, messages, modelId: attempt.inputSnapshot.modelId, sourceRequestId: attempt.requestId, kind: suffixOf === undefined ? 'retry' : 'continue' },
    );
    await context.promise;
  }

  /** D111: who would answer a continuation of this finished discussion. Sends and records nothing. */
  previewContinuation(input: ContinuationPreviewInput): ContinuationPreview {
    const parsed = continuationPreviewInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input');
    const plan = this.planContinuation(this.runtime.requireRun(parsed.data.runId), parsed.data.agentId);
    return { runId: parsed.data.runId, available: plan.reason === undefined, ...(plan.reason ? { reason: plan.reason } : {}), agentIds: plan.agentIds };
  }

  /**
   * D111: continue a finished discussion (completed, or stopped with every Turn settled) in the
   * same Run. The host's words become a public interjection, recorded with its continuation and the Run's return to
   * running in one transaction; then the named member answers once, or every available member once in roster order.
   * Repeating a delivery returns the original
   * continuation. Does not wait.
   */
  continueDiscussion(input: ContinueDiscussionInput): ContinueDiscussionResult {
    const parsed = continueDiscussionInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', inputError(parsed.error).field);
    input = parsed.data;
    const run = this.runtime.requireRun(input.runId);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([
        'continueDiscussion',
        input.runId,
        input.content,
        input.agentId ?? null,
        ...(input.attachmentIds?.length ? [input.attachmentIds] : []),
        ...(input.documentIds?.length ? [input.documentIds] : []),
        ...(input.reasoningEffort !== undefined ? [input.reasoningEffort] : []),
      ]))
      .digest('hex');
    const previous = this.runtime.database.findHostAction(run.id, input.clientRequestId);
    if (previous) {
      const continuation = this.runtime.database.listContinuations(run.id).find(item => item.actionId === previous.id);
      if (previous.fingerprint !== fingerprint || !continuation || !previous.resultMessageId) throw new ContractError('invalid_input', 'clientRequestId');
      return { runId: run.id, actionId: previous.id, messageId: previous.resultMessageId, agentIds: continuation.agentIds, duplicate: true };
    }
    const attachments = this.runtime.database.assertAttachmentIds(input.attachmentIds).map(id => this.runtime.database.getAttachment(id)!);
    const documents = this.runtime.database.assertDocumentIds(input.documentIds).map(id => this.runtime.database.getDocument(id)!);
    const plan = this.planContinuation(run, input.agentId);
    if (plan.reason === 'unsupported') throw new ContractError('unsupported');
    if (plan.reason === 'context_exceeds') throw new ContractError('invalid_input', 'content');
    if (plan.reason) throw new ContractError('invalid_state');
    const context = this.runtime.contextFrom(run);
    if (input.reasoningEffort !== undefined) context.reasoningEffort = input.reasoningEffort;
    const elapsedBaseMs = run.elapsedExecutionMs!;
    context.maxDurationMs = this.runtime.durationLimit({ run, continuations: [{ actionId: '', runId: run.id, agentIds: plan.agentIds, elapsedBaseMs, createdAt: '' }] });
    const actionId = randomUUID();
    const messageId = randomUUID();
    this.runLoop.scheduleRun(context, () => {
      // An Override left from before the stop is replaced by what the host asks for now.
      const pending = this.runtime.database.getPendingOverride(run.id);
      if (pending) this.runtime.database.settleHostAction(pending.id, 'superseded');
      this.runtime.database.insertMessage({
        id: messageId,
        roomId: run.roomId,
        runId: run.id,
        senderType: 'user',
        senderName: hostSenderName,
        content: input.content,
        status: 'completed',
        ...(attachments.length ? { attachments } : {}),
        ...(documents.length ? { documents } : {}),
      });
      this.runtime.database.insertHostAction({
        id: actionId,
        runId: run.id,
        clientRequestId: input.clientRequestId,
        kind: 'interject',
        status: 'applied',
        fingerprint,
        resultMessageId: messageId,
      });
      this.runtime.database.insertContinuation({ actionId, runId: run.id, agentIds: plan.agentIds, elapsedBaseMs });
      if (input.reasoningEffort !== undefined) {
        const effort = input.reasoningEffort;
        this.runtime.database.afterCommit(() => { this.runtime.runReasoningEfforts.set(run.id, effort); });
      }
      this.runtime.appendEvent(run.id, 'host_updated', { actionId, kind: 'interject' });
      this.runtime.setRunState(run.id, { status: 'running', finishedAt: null, lastError: null }, { status: 'running' });
    });
    return { runId: run.id, actionId, messageId, agentIds: plan.agentIds, duplicate: false };
  }

  /**
   * D111: a continuation's answering members. Only a completed or stopped Run with every Turn settled and nothing in
   * flight continues. Members are the frozen roster, limited to those still enabled.
   */
  private planContinuation(run: RunRecord, agentId: string | undefined) {
    type Plan = { agentIds: string[]; reason?: NonNullable<ContinuationPreview['reason']> };
    const roster = [...(run.membersSnapshot ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
    if (agentId !== undefined && !roster.some(member => member.agentId === agentId)) throw new ContractError('not_found');
    const available = roster.filter(member => {
      const agent = this.runtime.database.getAgentConfiguration(member.agentId);
      return agent && agent.roomId === run.roomId && agent.enabled && agent.archivedAt === null;
    });
    const answering = agentId === undefined ? available : available.filter(member => member.agentId === agentId);
    const plan: Plan = { agentIds: answering.map(member => member.agentId).slice(0, 64) };
    if (run.task === null || !roster.length || run.nextTurnIndex === null || run.elapsedExecutionMs === null) return { ...plan, reason: 'unsupported' as const };
    // D149: a group chat goes on with `interject`; it has no continuations.
    if (isGroupChatSnapshot(run.workflowSnapshot)) return { ...plan, reason: 'unsupported' as const };
    const snapshot = this.runtime.database.readRunSnapshot(run.id);
    // Any stop with nothing left to retry can continue.
    if (!['completed', 'cancelled', 'error'].includes(run.status)) return { ...plan, reason: 'not_finished' as const };
    if (this.runtime.isExecuting(run.id) || this.runtime.contexts.get(run.id)?.job || snapshot.messages.some(message => message.status === 'streaming')
      || snapshot.turns.some(turn => !turnSettled(snapshot, turn))) return { ...plan, reason: 'busy' as const };
    if (!answering.length) return { ...plan, reason: 'member_unavailable' as const };
    // Each answer is checked as it would be sent now, so a member that cannot be reached or does not fit is said up front.
    const documentContents = this.runtime.loadDocumentContents(snapshot);
    for (const member of answering) {
      if (!member.providerId || !this.runtime.registry) continue;
      try {
        const current = { turnId: randomUUID(), requestId: randomUUID(), messageId: randomUUID(), agentId: member.agentId, turnIndex: run.nextTurnIndex };
        const messages = this.runtime.buildMessages(run, member, run.nextTurnIndex, { snapshot, current, ...(documentContents ? { documentContents } : {}) });
        this.runtime.registry.checkGeneration(member.providerId, streamChatInputSchema.parse({
          requestId: current.requestId,
          modelId: member.modelId ?? 'mock',
          messages,
          outputTokenLimit: this.runtime.memberOutputLimit(this.runtime.contextFrom(run).outputTokenLimit, member),
          agentRole: member.roleTemplateId,
          turnIndex: run.nextTurnIndex,
        }));
      } catch (error) {
        return { ...plan, reason: toPublicError(error).code === 'invalid_input' ? 'context_exceeds' as const : 'unsupported' as const };
      }
    }
    return plan;
  }

  /** R12: validates a trusted host @Override target against the frozen roster, current config, limits and plan stage. */
  assertOverrideAllowed(runId: string, agentId: string): void {
    const run = this.runtime.requireRun(runId);
    if (!['running', 'pausing', 'paused', 'error', 'cancelled', 'interrupted'].includes(run.status)) throw new ContractError('invalid_state');
    // D149: in a group chat, naming someone is an @ in what the host says.
    if (isGroupChatSnapshot(run.workflowSnapshot)) throw new ContractError('invalid_state');
    if (!run.membersSnapshot?.some(member => member.agentId === agentId)) throw new ContractError('not_found');
    const agent = this.runtime.database.getAgentConfiguration(agentId);
    if (!agent || agent.roomId !== run.roomId || !agent.enabled || agent.archivedAt !== null) throw new ContractError('invalid_state');
    // D110: an Override is inserted outside the plan, so a Run whose plan Turns are used up can still take one.
    // D146: nor does a used-up duration refuse it: it waits for the host to continue, which renews the duration.
    const plan = this.runtime.workflow.workflowPlan(run);
    if (!plan) return;
    const stage = plan.steps[planTurnsOf(this.runtime.database.listTurns(runId)).length] ?? plan.steps.at(-1)!;
    if (!plan.config.stages.find(item => item.id === stage.stageId)?.memberIds.includes(agentId)) throw new ContractError('invalid_state');
  }

  /** R12: a trusted host change and its run-level notification commit atomically. */
  applyHostChange<T extends { actionId: string; kind: HostCommandKind }>(runId: string, work: () => T): T {
    this.runtime.requireRun(runId);
    return this.runtime.database.transaction(() => {
      const result = work();
      this.runtime.appendEvent(runId, 'host_updated', { actionId: result.actionId, kind: result.kind });
      if (result.kind === 'interject') this.runtime.database.afterCommit(() => this.runtime.memoryOrganizer?.hostMessageArrived(runId));
      return result;
    });
  }

  /**
   * R12: regenerate a message as a new version with a new requestId. A failed/aborted/interrupted last Turn
   * reopens like a retry but with a freshly built input; a settled earlier Turn runs a version job that
   * leaves the Run status unchanged and activates the new version only if it completes. Does not wait.
   */
  regenerateMessage(runId: string, messageId: string, actionId: string, mode?: 'continue'): void {
    const run = this.runtime.requireRun(runId);
    const snapshot = this.runtime.database.readRunSnapshot(runId);
    const version = snapshot.versions.find(item => item.messageId === messageId);
    const turn = snapshot.turns.find(item => item.id === version?.turnId);
    const member = run.membersSnapshot?.find(item => item.agentId === turn?.agentId);
    if (!version || !turn || !member || snapshot.messages.some(message => message.status === 'streaming')) throw new ContractError('invalid_state');
    const context = this.runtime.contexts.get(runId) ?? this.runtime.contextFrom(run);
    if (context.executing) throw new ContractError('invalid_state');
    const latest = snapshot.attempts.filter(attempt => attempt.turnId === turn.id).at(-1);
    if (!latest && run.forkedFromRunId && version.origin === 'edit') throw new ContractError('invalid_state');
    const base = { turn, modelId: member.modelId ?? 'mock', sourceRequestId: latest?.requestId ?? turn.requestId, kind: 'regenerate' as const, sourceMessageId: messageId, actionId };
    let extend: { messages: StreamChatInput['messages']; prefix: string } | undefined;
    if (mode === 'continue') {
      // Only the effective version of a reply that hit the output limit, from its own latest request, can be continued.
      const source = latest && this.runtime.database.getAttempt(latest.requestId);
      const message = snapshot.messages.find(item => item.id === messageId);
      if (!source || source.messageId !== messageId || source.status !== 'completed' || source.finishReason !== 'length' || !source.inputSnapshot
        || !version.active || !message || message.status !== 'completed') throw new ContractError('invalid_state');
      extend = { prefix: message.content, messages: [...source.inputSnapshot.messages, { role: 'assistant' as const, content: message.content }, { role: 'user' as const, content: continuePrompt }] };
    }
    if (!extend && turn.id === snapshot.turns.at(-1)!.id && canRetryTurn(turn.status as TurnStatus)) {
      assertRunCommand('retryTurn', run.status);
      if (!latest || !canRetryTurn(latest.status)) throw new ContractError('invalid_state');
      const renewed = this.runtime.renewDuration(run, context);
      this.runLoop.scheduleRun(context, () => this.runtime.setRunState(runId, { status: 'running', finishedAt: null, lastError: null, ...renewed }, { status: 'running' }), { ...base, job: false });
      return;
    }
    if (!turnSettled(snapshot, turn) || !['paused', 'completed', 'error', 'cancelled', 'interrupted'].includes(run.status)) throw new ContractError('invalid_state');
    this.runtime.allowSideRequest(context);
    context.job = {};
    const job = { ...base, job: true, ...(extend ? { extend } : {}) };
    try {
      this.runtime.schedule(
        context,
        () => {},
        async () => {
          try { await this.turnStreamer.executeTurn(context, member, turn.turnIndex, job); }
          catch { /* The failed or aborted version and its Attempt are already persisted as evidence. */ }
          finally { this.runtime.endJob(context, actionId); }
        },
      );
    } catch (error) { context.job = undefined; throw error; }
  }

  /** R12: abort an in-flight version regeneration; the Run status stays as it was. */
  async abortGeneration(runId: string): Promise<void> {
    const context = this.runtime.contexts.get(runId);
    if (!context?.job) throw new ContractError('invalid_state');
    await this.runtime.abortJob(context);
  }

  async recoverInterruptedRun(runId: string, decision: InterruptedRunDecision): Promise<void> {
    const parsed = interruptedRunDecisionSchema.safeParse(decision);
    if (!parsed.success) throw new ContractError('invalid_input');
    const run = this.runtime.requireRun(runId);
    assertRunCommand('recoverInterruptedRun', run.status);
    if (decision === 'inspect') return;
    if (decision === 'discard') {
      this.runtime.setRunState(runId, { status: 'cancelled', finishedAt: new Date().toISOString(), currentTurnId: null, currentAgentId: null }, { status: 'cancelled', reason: 'discarded after interruption' });
      this.roundHelpers.closeOpenRound(runId, 'stopped');
      return;
    }
    const context = this.runtime.contexts.get(runId) ?? this.runtime.contextFrom(run);
    if (context.executing) throw new ContractError('invalid_state');
    if (decision === 'retry') {
      const turn = this.runtime.database.listTurns(runId).at(-1);
      if (!turn) throw new ContractError('invalid_state');
      await this.repeatAttempt(runId, turn.id);
      return;
    }
    this.evidence.assertSettled(runId);
    const renewed = this.runtime.renewDuration(run, context);
    this.runLoop.scheduleRun(context, () => this.runtime.setRunState(runId, { status: 'running', finishedAt: null, lastError: null, ...renewed }, { status: 'running' }));
    await context.promise;
  }
}
