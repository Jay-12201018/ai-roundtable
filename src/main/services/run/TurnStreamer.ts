import { randomUUID } from 'node:crypto';
import { ContractError, toPublicError } from '../../../shared/contracts/errors';
import { isDecisionRequest, skipsThinking } from '../../../shared/groupChat';
import { failedBeforeWriting } from '../../../shared/schemas/error';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import { normalizedChunkSchema, streamChatInputSchema } from '../../../shared/schemas/provider';
import type { TurnStatus } from '../../../shared/types/run';
import type { GroupChatCue } from '../../context/transcript';
import type { GroupChatSpeaker, VersionInput } from '../../database/Database';
import { basisBefore } from '../../host/versions';
import { transitionTurn } from '../../orchestrator/stateMachine';
import type { StreamChatInput } from '../../providers/types';
import type { GroupChatRoundHelpers } from './GroupChatRoundHelpers';
import type { RunEvidence } from './RunEvidence';
import type { RunRuntime } from './RunRuntime';
import {
  sameMembers,
  type Directed,
  type RepeatAttempt,
  type RequestPreparation,
  type RunContext,
} from './types';

/** Prepares single-turn requests, commits attempt records, and streams provider deltas with abort handling. */
export class TurnStreamer {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly evidence: RunEvidence,
    private readonly roundHelpers: GroupChatRoundHelpers,
  ) {}

  async executeTurn(
    context: RunContext,
    member: MemberSnapshot,
    turnIndex: number,
    repeat?: RepeatAttempt,
    directed?: Directed,
    speaker?: GroupChatSpeaker,
  ): Promise<void> {
    const turnId = repeat?.turn.id ?? randomUUID();
    const messageId = randomUUID();
    const requestId = randomUUID();
    const job = repeat?.kind === 'regenerate' && repeat.job;
    const extend = repeat?.kind === 'regenerate' ? repeat.extend : undefined;
    const tracked = this.runtime.tracksUsage(member);
    const input: StreamChatInput = this.runtime.database.transaction(() => {
      const snapshot = this.runtime.database.readRunSnapshot(context.runId);
      const workflowStep = this.evidence.assertRequestEvidence(context, snapshot, member, turnIndex, repeat, directed);
      // A repeat of a group-chat reply asks for what the first request asked for. A Turn from before this queue existed is a plain reply.
      const chat = context.groupChat ? speaker ?? (repeat ? this.runtime.database.groupChatSpeakerOfTurn(turnId) : undefined) : undefined;
      const latestRound = chat ? this.runtime.database.latestGroupChatRound(context.runId) : undefined;
      const roundSpeakers = chat
        ? (latestRound && latestRound.id === chat.roundId
            ? latestRound.speakers
            : snapshot.turns
                .map(item => this.runtime.database.groupChatSpeakerOfTurn(item.id))
                .filter((item): item is GroupChatSpeaker => !!item && item.roundId === chat.roundId)
                .sort((a, b) => a.position - b.position))
        : [];
      const turnStatusOf = new Map(snapshot.turns.map(item => [item.id, item.status]));
      const nameOf = (agentId: string) => context.members.find(item => item.agentId === agentId)?.displayName;
      const priorSpeakers = chat
        ? [...new Set(
            roundSpeakers
              .filter(item => item.position < chat.position && item.state === 'started' && item.turnId && turnStatusOf.get(item.turnId) === 'completed')
              .map(item => nameOf(item.agentId))
              .filter((name): name is string => !!name),
          )]
        : [];
      const roundText = chat
        ? (latestRound && latestRound.id === chat.roundId ? this.roundHelpers.roundText(context, latestRound) : this.roundHelpers.roundTextForTurns(snapshot, roundSpeakers, chat.roundId))
        : '';
      const resumed = chat ? this.roundHelpers.resumedSpeaker(context, chat) : undefined;
      const reading = chat ? this.roundHelpers.roundReading(context, { id: chat.roundId }) : undefined;
      const nonDroppedCount = roundSpeakers.filter(item => item.state !== 'dropped').length;
      const decision = Boolean(chat && chat.intent === 'propose_merge' && (
        chat.source === 'mention' && isDecisionRequest(chat.assignment ?? roundText)
        || reading?.mode === 'decision' && nonDroppedCount === 1
      ));
      const cue: GroupChatCue | undefined = context.groupChat
        ? {
            intent: chat?.intent ?? 'reply',
            length: chat?.length ?? 'medium',
            source: chat?.source ?? 'rule',
            ...(chat?.assignment ? { assignment: chat.assignment } : {}),
            ...(resumed ? { resumed } : {}),
            ...(chat && this.roundHelpers.acknowledged(context, chat) ? { ack: true as const } : {}),
            ...(priorSpeakers.length ? { priorSpeakers } : {}),
            ...(decision ? { decision: true as const } : {}),
            // The first message of a chat relates to nothing: whatever the reading called it, nothing is said about what came before.
            ...(reading?.relation && reading.relation !== 'resume' && !resumed && chat && !this.roundHelpers.firstRoundOf(context, chat.roundId) ? { relation: reading.relation } : {}),
            ...(reading?.topic ? { topic: reading.topic } : {}),
          }
        : undefined;
      const documentContents = this.runtime.loadDocumentContents(snapshot);
      const preparation: RequestPreparation = {
        snapshot,
        workflowStep,
        ...(cue ? { groupChat: cue } : {}),
        ...(documentContents ? { documentContents } : {}),
        current: { turnId, requestId, messageId, agentId: member.agentId, turnIndex },
        repeat: repeat && repeat.kind !== 'regenerate'
          ? { messages: repeat.messages, sourceRequestId: repeat.sourceRequestId, kind: repeat.kind }
          : extend ? { messages: extend.messages, sourceRequestId: repeat!.sourceRequestId, kind: 'continue' } : undefined,
        regenerate: repeat?.kind === 'regenerate' && !extend ? { sourceMessageId: repeat.sourceMessageId } : undefined,
      };
      // Retry/continue replay the frozen input, so they keep its basis; new and regenerated requests use current history.
      const source = repeat && repeat.kind !== 'regenerate' ? snapshot.versions.find(v => v.messageId === snapshot.attempts.find(a => a.requestId === repeat.sourceRequestId)?.messageId) : undefined;
      const continued = extend ? snapshot.versions.find(v => v.messageId === (repeat as Extract<RepeatAttempt, { kind: 'regenerate' }>).sourceMessageId) : undefined;
      const version: VersionInput = !repeat
        ? { origin: 'original', basis: basisBefore(snapshot.messages, snapshot.versions) }
        // A continuation extends the same reply, so it keeps that reply's basis.
        : extend
          ? {
              origin: 'continue',
              parentMessageId: repeat.kind === 'regenerate' ? repeat.sourceMessageId : undefined,
              actionId: repeat.kind === 'regenerate' ? repeat.actionId : undefined,
              activate: false,
              ...(continued?.basis ? { basis: continued.basis } : {}),
            }
          : repeat.kind === 'regenerate'
            ? {
                origin: 'regenerate',
                parentMessageId: repeat.sourceMessageId,
                actionId: repeat.actionId,
                activate: !job,
                basis: basisBefore(snapshot.messages, snapshot.versions, turnId),
              }
            : { origin: repeat.kind, ...(source ? { parentMessageId: source.messageId } : {}), ...(source?.basis ? { basis: source.basis } : {}) };
      const effort = context.reasoningEffort;
      const hadNonAutoAttempt = snapshot.attempts.some(attempt => attempt.inputSnapshot?.reasoningEffort !== undefined && attempt.inputSnapshot.reasoningEffort !== 'auto');
      const inputSnapshot = streamChatInputSchema.parse({
        requestId,
        modelId: repeat?.modelId ?? member.modelId ?? 'mock',
        outputTokenLimit: this.runtime.memberOutputLimit(context.outputTokenLimit, member),
        agentRole: cue ? `chat:${cue.length}:${cue.intent}` : member.roleTemplateId,
        turnIndex,
        // D182: explicit non-auto effort overrides member fastReply; auto/omitted preserves D152 fastReply on short replies.
        ...(effort && effort !== 'auto'
          ? { reasoningEffort: effort }
          : {
              ...(effort === 'auto' && hadNonAutoAttempt ? { reasoningEffort: 'auto' as const } : {}),
              ...(cue && skipsThinking(cue) ? { fastReply: true as const } : {}),
            }),
        messages: this.runtime.buildMessages(snapshot.run, member, turnIndex, preparation),
      });
      if (tracked) this.runtime.registry!.checkGeneration(member.providerId!, inputSnapshot);
      if (this.runtime.deadlineReached(context)) throw new ContractError('timeout');
      if (context.abortController.signal.aborted) throw new ContractError('cancelled');
      if (job) context.job = { requestId };
      else if (repeat) this.runtime.database.updateTurn(turnId, { status: transitionTurn(repeat.turn.status as TurnStatus, 'running'), partialContent: '' });
      else {
        this.runtime.database.insertTurn({
          id: turnId,
          runId: context.runId,
          agentId: member.agentId,
          status: transitionTurn('pending', 'running'),
          requestId,
          turnIndex,
          ...(directed?.kind === 'override' ? { overrideActionId: directed.actionId } : directed ? { continuationId: directed.actionId } : {}),
        });
      }
      if (speaker) this.runtime.database.startGroupChatSpeaker(speaker.roundId, speaker.position, turnId);
      this.runtime.database.insertMessage(
        { id: messageId, roomId: context.roomId, runId: context.runId, turnId, senderType: 'agent', senderName: member.displayName, content: extend?.prefix ?? '', status: 'streaming' },
        version,
      );
      const attemptIndex = snapshot.attempts.filter(a => a.turnId === turnId).length;
      this.runtime.database.createAttempt({ requestId, runId: context.runId, turnId, messageId, attemptIndex, status: 'pending', inputSnapshot });
      if (tracked) this.runtime.database.openUsage({ requestId, runId: context.runId, agentId: member.agentId, providerId: member.providerId!, modelId: inputSnapshot.modelId, kind: 'turn' });
      if (!job) {
        this.runtime.database.updateRun(context.runId, { currentTurnId: turnId, currentAgentId: member.agentId });
        this.runtime.database.afterCommit(() => this.runtime.memoryOrganizer?.cancel(context.runId));
      }
      this.runtime.appendEvent(context.runId, 'turn_started', { turnId, messageId, agentId: member.agentId, requestId });
      return { ...inputSnapshot, signal: context.abortController.signal };
    });
    await this.streamTurnAttempt(context, member, {
      turnId,
      messageId,
      requestId,
      turnIndex,
      input,
      job: Boolean(job),
      extendPrefix: extend?.prefix ?? '',
      tracked,
      blind: false,
    });
  }

  async streamTurnAttempt(
    context: RunContext,
    member: MemberSnapshot,
    params: {
      turnId: string;
      messageId: string;
      requestId: string;
      turnIndex: number;
      input: StreamChatInput;
      job: boolean;
      extendPrefix: string;
      tracked: boolean;
      blind: boolean;
    },
  ): Promise<void> {
    const { turnId, messageId, requestId, turnIndex, input, job, extendPrefix, tracked, blind } = params;
    const { signal } = input;
    let content = extendPrefix;
    let reasoningText = '';
    let persistedReasoningLength = 0;
    const REASONING_PERSIST_INTERVAL_CHARS = 400;
    const persistReasoningIfNeeded = () => {
      if (reasoningText.trim().length > 0 && persistedReasoningLength !== reasoningText.length) {
        const nextLength = reasoningText.length;
        this.runtime.database.updateMessageReasoning(messageId, reasoningText);
        this.runtime.database.afterCommit(() => { persistedReasoningLength = nextLength; });
      }
    };
    const shiftRunningTurnPointer = () => {
      if (!blind) return;
      const nextRunning = this.runtime.database.listTurns(context.runId).find(t => t.id !== turnId && t.status === 'running');
      this.runtime.database.updateRun(context.runId, {
        currentTurnId: nextRunning?.id ?? null,
        currentAgentId: nextRunning?.agentId ?? null,
      });
    };
    let iterator: AsyncIterator<unknown> | undefined;
    let drained = false;
    let finishReason: 'stop' | 'length' | 'content_filter' | undefined;
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    let dispatched = false;
    let cacheHitInputTokens: number | undefined;
    const closeUsage = () => { if (tracked) this.runtime.closeRequestUsage(requestId, finishReason, usage, cacheHitInputTokens, dispatched); };
    try {
      let started = false;
      if (this.runtime.deadlineReached(context) || signal?.aborted) throw new ContractError(context.timedOut ? 'timeout' : 'cancelled');
      const dispatch = this.runtime.database.readRunSnapshot(context.runId);
      const attempt = dispatch.attempts.filter(value => value.turnId === turnId).at(-1);
      const turn = dispatch.turns.find(value => value.id === turnId);
      this.runtime.workflow.workflowPlan(dispatch.run);
      if (this.runtime.contexts.get(context.runId) !== context || !context.executing || !this.runtime.activeRooms.has(context.roomId)
        || dispatch.run.roomId !== context.roomId || !sameMembers(dispatch.run.membersSnapshot, context.members)
        || (job ? context.job?.requestId !== requestId || ['running', 'pausing', 'cancelling'].includes(dispatch.run.status) : !['running', 'pausing'].includes(dispatch.run.status))
        || !turn || turn.agentId !== member.agentId || turn.turnIndex !== turnIndex || turn.status !== (job ? 'completed' : 'running')
        || attempt?.requestId !== requestId || attempt.messageId !== messageId || !['pending', 'running'].includes(attempt.status)) throw new ContractError('invalid_state');
      const provider = member.providerId && this.runtime.registry
        ? this.runtime.registry.getAdapter(member.providerId, input.modelId, () => { dispatched = true; })
        : this.runtime.provider;
      iterator = provider.streamChat(input)[Symbol.asyncIterator]();
      await this.runtime.withAbort(context, async () => {
        while (true) {
          const next = await iterator!.next();
          this.runtime.deadlineReached(context);
          if (signal?.aborted) throw new ContractError(context.timedOut ? 'timeout' : 'cancelled');
          if (next.done) { drained = true; break; }
          const parsed = normalizedChunkSchema.safeParse(next.value);
          if (!parsed.success || parsed.data.requestId !== requestId || finishReason) throw new ContractError('invalid_response');
          const chunk = parsed.data;
          if (chunk.type === 'error') throw new ContractError(chunk.error.code, undefined, chunk.error.upstream, chunk.error.phase);
          if (chunk.type === 'start') {
            if (started) throw new ContractError('invalid_response');
            started = true;
            this.runtime.database.updateAttempt(requestId, { status: 'running', providerRequestId: chunk.providerRequestId });
            continue;
          }
          if (!started) throw new ContractError('invalid_response');
          if (chunk.type === 'finish') { finishReason = chunk.reason; continue; }
          if (chunk.type === 'text_delta') {
            content += chunk.text;
            this.runtime.database.transaction(() => {
              persistReasoningIfNeeded();
              this.runtime.database.updateMessage(messageId, content, 'streaming');
              if (!job) this.runtime.database.updateTurn(turnId, { partialContent: content });
              this.runtime.persistElapsed(context);
              this.runtime.appendEvent(context.runId, 'text_delta', { turnId, messageId, senderName: member.displayName, text: chunk.text });
            });
          } else if (chunk.type === 'reasoning_summary_delta') {
            if (chunk.text) {
              reasoningText += chunk.text;
              const shouldPersist = reasoningText.trim().length > 0
                && (persistedReasoningLength === 0 || reasoningText.length - persistedReasoningLength >= REASONING_PERSIST_INTERVAL_CHARS);
              if (shouldPersist) {
                this.runtime.database.transaction(() => {
                  persistReasoningIfNeeded();
                  this.runtime.persistElapsed(context);
                  this.runtime.appendEvent(context.runId, 'reasoning_summary_delta', { turnId, messageId, senderName: member.displayName, text: chunk.text });
                });
              } else {
                this.runtime.appendAndNotify(context.runId, 'reasoning_summary_delta', { turnId, messageId, senderName: member.displayName, text: chunk.text });
              }
            }
          } else if (chunk.type === 'usage') {
            usage = { inputTokens: chunk.inputTokens, outputTokens: chunk.outputTokens };
            cacheHitInputTokens = chunk.cacheHitInputTokens;
            this.runtime.appendAndNotify(context.runId, 'usage_updated', { turnId, inputTokens: chunk.inputTokens, outputTokens: chunk.outputTokens });
          }
        }
      });
      if (!finishReason) throw new ContractError('invalid_response');
      if (finishReason === 'content_filter') {
        // A filtered reply is not resumable text: it stays failed evidence and only an explicit user action may retry (D102).
        context.failureReason = `Provider finish: ${finishReason}`;
        throw new ContractError('invalid_response');
      }
      // D102: reaching the output limit is not a failure. The reply is complete-but-truncated and the Run goes on.
      const completedReason = finishReason;
      this.runtime.database.transaction(() => {
        persistReasoningIfNeeded();
        this.runtime.database.updateMessage(messageId, content, 'completed');
        // A completed regeneration becomes its slot's effective version; the Turn's own state is unchanged.
        if (job) this.runtime.database.activateVersion(messageId);
        else this.runtime.database.updateTurn(turnId, { status: transitionTurn('running', 'completed'), partialContent: content });
        this.runtime.database.updateAttempt(requestId, { status: 'completed', finishReason: completedReason });
        closeUsage();
        shiftRunningTurnPointer();
        this.runtime.persistElapsed(context);
        this.runtime.appendEvent(context.runId, 'turn_completed', { turnId, messageId });
      });
    } catch (error) {
      const { code, phase } = toPublicError(error);
      // D155: it failed before anything was written, so it was never sent, whatever the app tried.
      if (failedBeforeWriting(phase)) dispatched = false;
      // A request's own timeout is a failure of that request; only the discussion's limit (timedOut) stops it from outside.
      const aborted = context.stopRequested || context.timedOut || code === 'cancelled';
      // D155: in a group chat one member failing leaves the others free to speak.
      if (!blind && !aborted && context.groupChat) context.turnFailed = true;
      this.runtime.database.transaction(() => {
        persistReasoningIfNeeded();
        this.runtime.database.updateMessage(messageId, content, aborted ? 'aborted' : 'failed');
        if (!job) this.runtime.database.updateTurn(turnId, { status: transitionTurn('running', aborted ? 'aborted' : 'failed'), partialContent: content });
        this.runtime.database.updateAttempt(requestId, { status: aborted ? 'aborted' : 'failed' });
        closeUsage();
        shiftRunningTurnPointer();
        this.runtime.persistElapsed(context);
        this.runtime.appendEvent(context.runId, aborted ? 'turn_aborted' : 'turn_failed', { turnId, messageId, error: toPublicError(error, aborted ? 'cancelled' : 'internal_error') });
      });
      throw error;
    } finally {
      // A non-cooperating Provider must not block Stop/shutdown or write late chunks.
      if (!drained && iterator?.return) void Promise.resolve().then(() => iterator!.return!()).catch(() => {});
    }
  }
}
