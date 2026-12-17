import { randomUUID } from 'node:crypto';
import { ContractError, toPublicError } from '../../../shared/contracts/errors';
import {
  classifyHostMessage,
  firstBatch,
  isAcknowledgement,
  isContinueMessage,
  isGather,
  isStopMessage,
  memberHints,
  namedMembers,
  seedOf,
  type PlannedSpeaker,
  type ScheduleOutput,
} from '../../../shared/groupChat';
import type { ImageAttachment } from '../../../shared/schemas/attachment';
import type { DocumentAttachment } from '../../../shared/schemas/document';
import { GROUP_CHAT_MAX_SCHEDULES, GROUP_CHAT_MAX_TURNS } from '../../../shared/schemas/groupChat';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import type { ReasoningEffort } from '../../../shared/schemas/provider';
import { DEFAULT_RUN_DURATION_MS } from '../../../shared/schemas/workflow';
import type { GroupChatRound, GroupChatSpeaker } from '../../database/Database';
import type { BlindBatchExecutor } from './BlindBatchExecutor';
import type { GroupChatRoundHelpers } from './GroupChatRoundHelpers';
import type { GroupChatScheduleClient } from './GroupChatScheduleClient';
import type { RunFinisher } from './RunFinisher';
import type { RunRuntime } from './RunRuntime';
import type { TurnStreamer } from './TurnStreamer';
import {
  activeMessageOf,
  hostSenderName,
  type GroupChatStepTarget,
  type RepeatAttempt,
  type RunContext,
} from './types';

/** Orchestrates group-chat rounds, speaker queues, AI scheduling, and blind batch dispatching. */
export class GroupChatScheduler {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly roundHelpers: GroupChatRoundHelpers,
    private readonly finisher: RunFinisher,
    private readonly turnStreamer: TurnStreamer,
    private readonly blindBatchExecutor: BlindBatchExecutor,
    private readonly scheduleClient: GroupChatScheduleClient,
  ) {}

  /**
   * D149, D151: a host message in a group chat. It is recorded at once, whatever is going on. A reply being generated stops here, keeping its
   * words, and whoever was queued stands down; the chat is then decided again from this message. Nothing aborted is ever sent again.
   * `record` writes the host action in the same transaction.
   */
  sendGroupChatMessage<T>(
    runId: string,
    input: { content: string; attachments: readonly ImageAttachment[]; documents?: readonly DocumentAttachment[]; reasoningEffort?: ReasoningEffort; blindMode?: boolean },
    record: (messageId: string) => T & { actionId: string },
  ): T {
    const run = this.runtime.requireRun(runId);
    if (!this.roundHelpers.isGroupChat(run) || run.task === null || !run.membersSnapshot?.length || run.nextTurnIndex === null || run.elapsedExecutionMs === null) {
      throw new ContractError('unsupported');
    }
    if (run.status === 'cancelling' || run.status === 'idle') throw new ContractError('invalid_state');
    const existing = this.runtime.contexts.get(runId);
    // A summary or a new version on its way finishes first; the box keeps what the host wrote.
    if (existing?.job) throw new ContractError('invalid_state');
    const context = existing ?? this.runtime.contextFrom(run);
    const messageId = randomUUID();
    const docs = input.documents ?? [];
    const hasAttachments = input.attachments.length > 0 || docs.length > 0;
    // D154: nothing to answer, so nothing starts; with something in flight, the loop finds no open round and ends.
    const stopping = !hasAttachments && isStopMessage(input.content);
    let result: (T & { actionId: string }) | undefined;
    const write = () => {
      this.runtime.database.insertMessage({
        id: messageId,
        roomId: run.roomId,
        runId,
        senderType: 'user',
        senderName: hostSenderName,
        content: input.content,
        status: 'completed',
        ...(input.attachments.length ? { attachments: [...input.attachments] } : {}),
        ...(docs.length ? { documents: [...docs] } : {}),
      });
      result = record(messageId);
      if (input.reasoningEffort !== undefined) {
        const effort = input.reasoningEffort;
        this.runtime.database.afterCommit(() => {
          context.reasoningEffort = effort;
          this.runtime.runReasoningEfforts.set(runId, effort);
        });
      }
      if (input.blindMode !== undefined) {
        const blindMode = input.blindMode;
        this.runtime.database.afterCommit(() => {
          context.blindMode = blindMode;
          this.runtime.runBlindModes.set(runId, blindMode);
        });
      }
      this.openRound(context, input.content, messageId, messageId, hasAttachments);
      this.runtime.appendEvent(runId, 'host_updated', { actionId: result.actionId, kind: 'interject' });
      this.runtime.database.afterCommit(() => this.runtime.memoryOrganizer?.hostMessageArrived(runId));
      if (stopping) return;
      // Each message gets the full allowance again, so a long chat is not cut off by what it has already used.
      context.maxDurationMs = this.runtime.elapsed(context) + DEFAULT_RUN_DURATION_MS;
      context.timedOut = false;
      this.runtime.database.updateRun(runId, { maxDurationMs: context.maxDurationMs });
    };
    if (context.executing) {
      this.runtime.database.transaction(write);
      context.interrupt = true;
      context.abortController.abort(new ContractError('cancelled'));
      return result!;
    }
    if (stopping) { this.runtime.database.transaction(write); return result!; }
    this.runtime.schedule(
      context,
      () => {
        write();
        this.runtime.setRunState(runId, { status: 'running', finishedAt: null, lastError: null }, { status: 'running' });
      },
      () => this.groupChatLoop(context),
    );
    return result!;
  }

  /**
   * Opens the round for one host message. The latest message is what counts: an earlier round ends here, and whoever was queued in it stands
   * down. D154: a message telling everyone to stop leaves a round with nobody in it, closed at once, so the page can say so.
   */
  openRound(context: RunContext, text: string, messageId: string | undefined, seed: string, hasImages: boolean): boolean {
    const stopping = !hasImages && isStopMessage(text);
    const previous = this.runtime.database.openGroupChatRound(context.runId);
    if (previous) {
      this.runtime.database.closeGroupChatRound(previous.id, stopping ? 'stopped' : 'superseded');
      this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId: previous.id, state: stopping ? 'stopped' : 'superseded' });
    }
    const roundId = randomUUID();
    const identity = { id: roundId, runId: context.runId, ...(messageId ? { messageId } : {}) };
    if (stopping) {
      this.runtime.database.insertGroupChatRound({ ...identity, classification: 'simple', scheduleMore: false, speakers: [] });
      this.roundHelpers.closeRound(context.runId, roundId, 'stopped');
      return false;
    }
    const roster = this.roundHelpers.chatRoster(context);
    if (!roster.length) throw new ContractError('invalid_state');
    // D159: after a stop, "继续" means what was cut off: the same members, asked for the same thing, in the same order. Nothing is asked of a model.
    const interrupted = !hasImages && isContinueMessage(text) ? this.runtime.database.interruptedGroupChatRound(context.runId) : undefined;
    const resumed = interrupted?.speakers.filter(speaker => roster.some(member => member.agentId === speaker.agentId)) ?? [];
    if (interrupted && resumed.length) {
      this.runtime.database.insertGroupChatRound({ ...identity, classification: interrupted.classification, scheduleMore: false, speakers: resumed });
      this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId, state: 'open' });
      return false;
    }
    // D165: the host only said yes. Whoever spoke last says a word back; nothing is read, and nothing more is arranged.
    if (!hasImages && isAcknowledgement(text)) {
      const last = this.runtime.database.lastGroupChatSpeaker(context.runId);
      const answering = roster.find(member => member.agentId === last) ?? roster[0]!;
      this.runtime.database.insertGroupChatRound({ ...identity, classification: 'simple', scheduleMore: false, speakers: [{ agentId: answering.agentId, intent: 'reply', length: 'short', source: 'rule' }] });
      this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId, state: 'open' });
      return false;
    }
    const plan = classifyHostMessage(text, roster, seedOf(seed), hasImages);
    // D160: a call for everyone is answered at once. Anything else is read by the scheduling model first, where there is one to ask; the round
    // starts with nobody in it and `planNextBatch` fills it, from that reading or, without one, from these same rules.
    const read = !(plan.classification === 'gather' && isGather(text)) && this.roundHelpers.scheduleTargets(context).length > 0;
    this.runtime.database.insertGroupChatRound({ ...identity, classification: plan.classification, scheduleMore: read || plan.classification === 'open', speakers: read ? [] : plan.speakers });
    this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId, state: 'open' });
    return read;
  }

  /**
   * D149: a group chat speaks until the round has nothing left, then waits (`completed`) for the host. One at a time, as ever. A new host
   * message aborts what is in flight and this loop simply goes round again, from the new round.
   */
  async groupChatLoop(context: RunContext, repeat?: RepeatAttempt): Promise<void> {
    while (true) {
      try {
        if (context.interrupt && !context.stopRequested) { context.interrupt = false; context.abortController = new AbortController(); }
        if (context.stopRequested) { this.finisher.finishRun(context, 'cancelled'); return; }
        if (this.runtime.deadlineReached(context)) throw new ContractError('timeout');
        const run = this.runtime.requireRun(context.runId);
        if (run.status === 'pausing') { this.finisher.finishRun(context, 'paused'); return; }
        if (repeat) {
          const again = repeat;
          repeat = undefined;
          const member = context.members.find(item => item.agentId === again.turn.agentId);
          if (!member) throw new ContractError('invalid_state');
          await this.turnStreamer.executeTurn(context, member, again.turn.turnIndex, again);
        } else {
          const next = await this.nextChatSpeaker(context);
          if (next === 'again') continue;
          if (next === 'done') { this.finisher.finishRun(context, 'completed'); return; }
          if (next.kind === 'blind') {
            await this.blindBatchExecutor.executeBlindBatch(context, next.round, next.targets);
          } else {
            await this.turnStreamer.executeTurn(context, next.member, this.runtime.requireRun(context.runId).nextTurnIndex!, undefined, undefined, next.speaker);
          }
        }
        if (context.mode === 'step' && !context.interrupt) { this.finisher.finishRun(context, 'paused'); return; }
      } catch (error) {
        // The host spoke: what was in flight is already recorded as stopped, and the new message decides what happens next.
        if (context.interrupt && !context.stopRequested && !context.timedOut) continue;
        // D155: that member's place shows the failure and a way to ask again; the rest of the queue goes on.
        if (context.turnFailed && !context.stopRequested && !context.timedOut) { context.turnFailed = false; context.failureReason = undefined; continue; }
        const code = toPublicError(error).code;
        this.finisher.finishRun(
          context,
          context.stopRequested || code === 'cancelled' ? 'cancelled' : 'error',
          context.timedOut ? 'Maximum run duration reached' : undefined,
          context.failureReason ?? toPublicError(error).message,
        );
        return;
      }
    }
  }

  /** The next speaker (or eligible parallel blind batch) of the open round, deciding the next batch if the queue is empty. */
  private async nextChatSpeaker(
    context: RunContext,
  ): Promise<
    | 'done'
    | 'again'
    | { kind: 'single'; member: MemberSnapshot; speaker: GroupChatSpeaker }
    | { kind: 'blind'; round: GroupChatRound; targets: GroupChatStepTarget[] }
  > {
    const round = this.runtime.database.openGroupChatRound(context.runId);
    if (!round) return 'done';
    const used = round.speakers.filter(speaker => speaker.state === 'started').length;
    const queued = round.speakers.filter(speaker => speaker.state === 'queued');
    if (queued.length) {
      if (used >= GROUP_CHAT_MAX_TURNS) { this.roundHelpers.closeRound(context.runId, round.id, 'limit'); return 'done'; }
      const roster = this.roundHelpers.chatRoster(context);
      const activeByAgent = new Map(roster.map(item => [item.agentId, item]));
      const firstSpeaker = queued[0]!;
      const firstMember = activeByAgent.get(firstSpeaker.agentId);
      if (!firstMember) {
        // Stopped or archived since the queue was made.
        this.runtime.database.dropGroupChatSpeaker(round.id, firstSpeaker.position);
        return 'again';
      }
      const alreadyHasBlindBatch = this.runtime.database.listBlindBatches(context.runId).some(batch => batch.roundId === round.id);
      const canBlind = Boolean(context.blindMode)
        && context.mode !== 'step'
        && !alreadyHasBlindBatch
        && round.classification !== 'gather'
        && round.classification !== 'mention';
      if (canBlind) {
        const room = GROUP_CHAT_MAX_TURNS - used;
        const eligible: GroupChatStepTarget[] = [];
        const seenAgents = new Set<string>();
        for (const candidate of queued) {
          const member = activeByAgent.get(candidate.agentId);
          if (!member) break;
          if (candidate.intent !== 'reply' || candidate.source === 'gather' || candidate.source === 'mention') break;
          if (seenAgents.has(candidate.agentId)) break;
          seenAgents.add(candidate.agentId);
          eligible.push({ speaker: candidate, member });
          if (eligible.length >= room) break;
        }
        if (eligible.length >= 2) {
          return { kind: 'blind', round, targets: eligible };
        }
      }
      return { kind: 'single', member: firstMember, speaker: firstSpeaker };
    }
    return this.planNextBatch(context, round, used);
  }

  /**
   * D150: the queue is empty. The rules' own batch needs nothing more, unless a member @-ed someone, which is only a reason to look again.
   * A message the rules could not read asks the model, if one can be asked; anything that goes wrong with that falls back to the rules without
   * a word to the host. D151: the limit holds whatever anyone wants.
   */
  private async planNextBatch(context: RunContext, round: GroupChatRound, used: number): Promise<'done' | 'again'> {
    const roster = this.roundHelpers.chatRoster(context);
    const first = round.speakers.length === 0;
    const hinted = first ? [] : this.hintedMembers(context, round, roster);
    const plainRoster = roster.map(({ agentId, displayName }) => ({ agentId, displayName }));
    const delivered = round.speakers.filter(speaker => speaker.state === 'started' && (speaker.intent === 'claim' || speaker.intent === 'report' || speaker.length === 'long'));
    const needsChallenge = !first
      && delivered.length > 0
      && !round.speakers.some(speaker => speaker.intent === 'challenge' && speaker.state === 'started')
      && roster.length >= 2
      && round.classification !== 'mention'
      && namedMembers(this.roundHelpers.roundText(context, round), plainRoster).length !== 1;
    if (!first && !round.scheduleMore && !hinted.length && !needsChallenge) { this.roundHelpers.closeRound(context.runId, round.id, 'done'); return 'done'; }
    if (used >= GROUP_CHAT_MAX_TURNS) { this.roundHelpers.closeRound(context.runId, round.id, 'limit'); return 'done'; }
    // D162: a model its service refuses is not the end of it: the next one is asked at once, within the round's allowance. D166: one that
    // could not be reached, or did not answer in time, is: another model on the same network is as far away, and the host is waiting.
    let answer: ScheduleOutput | undefined;
    for (const [index, target] of this.roundHelpers.scheduleTargets(context).slice(0, Math.max(0, Math.min(2, GROUP_CHAT_MAX_SCHEDULES - round.scheduleCalls))).entries()) {
      void index;
      const asked = await this.scheduleClient.askSchedule(context, round, target, roster, hinted, used);
      answer = asked.answer;
      if (!asked.refused || context.interrupt || context.stopRequested) break;
    }
    if (first && this.roundHelpers.firstRoundOf(context, round.id)) {
      this.roundHelpers.distillFallbackTitleIfUnset(context, this.roundHelpers.roundText(context, round));
    }
    if (context.interrupt || context.stopRequested) return 'again';
    this.runtime.deadlineReached(context);
    if (context.timedOut) throw new ContractError('timeout');
    let chosen: PlannedSpeaker[];
    let more = answer?.more ?? false;
    if (first) {
      // D160: the model's reading, inside what the program guarantees. Someone always answers the host: no reading, or an empty one, is the rules.
      const batch = firstBatch(this.roundHelpers.roundText(context, round), roster, seedOf(round.id), this.roundHelpers.roundHasImages(context, round), answer);
      // A reading of "carry on" after a stop is the same as the word itself (D159): whoever was cut off, in their order.
      const interrupted = answer?.relation === 'resume' ? this.runtime.database.interruptedGroupChatRound(context.runId, round.id)?.speakers.filter(speaker => roster.some(member => member.agentId === speaker.agentId)) : undefined;
      chosen = interrupted?.length ? interrupted.map(({ agentId, intent, length, source, assignment }) => ({ agentId, intent, length, source, ...(assignment ? { assignment } : {}) })) : batch.speakers;
      more = interrupted?.length ? false : batch.more;
    } else {
      chosen = answer
        ? answer.speakers.map(({ agentId, intent, length, brief }) => ({ agentId, intent, length, source: 'schedule' as const, ...(brief ? { assignment: brief } : {}) }))
        : hinted.filter(agentId => !round.speakers.some(speaker => speaker.agentId === agentId && speaker.state === 'started')).map((agentId): PlannedSpeaker => ({ agentId, intent: 'reply', length: 'short', source: 'hint' }));
      // D177: hard fallback ensuring complex delivery tasks never finish without at least one challenge turn from another member.
      if (needsChallenge && used < GROUP_CHAT_MAX_TURNS) {
        const delivererIds = new Set(delivered.map(speaker => speaker.agentId));
        const hasNonDeliverer = roster.some(member => !delivererIds.has(member.agentId));
        const hasValidChallenge = chosen.some(speaker => speaker.intent === 'challenge' && (hasNonDeliverer ? !delivererIds.has(speaker.agentId) : delivered.some(d => d.agentId !== speaker.agentId)));
        if (!hasValidChallenge) {
          const picked = roster.find(member => !delivererIds.has(member.agentId) && !chosen.some(speaker => speaker.agentId === member.agentId))
            ?? roster.find(member => !delivererIds.has(member.agentId))
            ?? roster.find(member => delivered.some(d => d.agentId !== member.agentId) && !chosen.some(speaker => speaker.agentId === member.agentId))
            ?? roster.find(member => delivered.some(d => d.agentId !== member.agentId));
          if (picked) {
            const challengeStep: PlannedSpeaker = { agentId: picked.agentId, intent: 'challenge', length: 'medium', source: 'rule' };
            const mergeAt = chosen.findIndex(speaker => speaker.intent === 'propose_merge' || speaker.intent === 'summarize');
            if (mergeAt >= 0) chosen.splice(mergeAt, 0, challengeStep);
            else chosen.push(challengeStep);
          }
        }
      }
    }
    const room = GROUP_CHAT_MAX_TURNS - used;
    if (!chosen.length) { this.roundHelpers.closeRound(context.runId, round.id, 'done'); return 'done'; }
    this.runtime.database.transaction(() => {
      // More than fits means someone still wanted to speak, so the limit is what ended it, and the page says so.
      this.runtime.database.appendGroupChatSpeakers(round.id, chosen.slice(0, room), chosen.length > room || more);
      this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId: round.id, state: 'open' });
    });
    return 'again';
  }

  /** Who the replies of the latest batch named, unless they are still to speak after that reply. A suggestion only. */
  private hintedMembers(context: RunContext, round: GroupChatRound, roster: readonly MemberSnapshot[]): string[] {
    const snapshot = this.runtime.database.readRunSnapshot(context.runId);
    const batch = round.speakers.filter(speaker => speaker.position >= round.batchStart && speaker.turnId);
    return [...new Set(batch.flatMap(speaker => {
      const turn = snapshot.turns.find(item => item.id === speaker.turnId);
      const message = turn && turn.status === 'completed' ? activeMessageOf(snapshot, turn.id) : undefined;
      const named = message ? memberHints(message.content, roster.map(({ agentId, displayName }) => ({ agentId, displayName })), speaker.agentId) : [];
      return named.filter(agentId => !batch.some(later => later.agentId === agentId && later.position > speaker.position));
    }))];
  }
}
