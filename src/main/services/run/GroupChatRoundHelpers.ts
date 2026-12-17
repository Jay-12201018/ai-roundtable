import { isAcknowledgement, isContinueMessage, parseScheduleOutput, type ScheduleOutput } from '../../../shared/groupChat';
import { isGroupChatSnapshot, type GroupChatRoundState } from '../../../shared/schemas/groupChat';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import type { GroupChatRound, GroupChatSpeaker, RunRecord } from '../../database/Database';
import { distillDiscussionTitle } from '../distillTitle';
import type { RunRuntime } from './RunRuntime';
import type { RunContext, ScheduleTarget, Snapshot } from './types';

/** Shared group-chat round queries, state transitions, and schedule-target ordering helpers. */
export class GroupChatRoundHelpers {
  constructor(private readonly runtime: RunRuntime) {}

  /** D149: whether this Run is a group chat, where the host's messages go through `sendGroupChatMessage`. */
  isGroupChat(run: RunRecord): boolean {
    return isGroupChatSnapshot(run.workflowSnapshot);
  }

  /** Who can still speak: the frozen roster, without those since stopped or archived. */
  chatRoster(context: RunContext): MemberSnapshot[] {
    return [...context.members].sort((a, b) => a.displayOrder - b.displayOrder).filter(member => {
      const agent = this.runtime.database.getAgentConfiguration(member.agentId);
      return agent && agent.roomId === context.roomId && agent.enabled && agent.archivedAt === null;
    });
  }

  groupChatRoundEventState(runId: string, roundId: string): GroupChatRoundState {
    const open = this.runtime.database.openGroupChatRound(runId);
    if (open?.id === roundId) return 'open';
    const latest = this.runtime.database.latestGroupChatRound(runId);
    if (latest?.id === roundId) return latest.state;
    return 'done';
  }

  closeRound(runId: string, roundId: string, state: Exclude<GroupChatRoundState, 'open' | 'superseded'>): void {
    this.runtime.database.transaction(() => {
      this.runtime.database.closeGroupChatRound(roundId, state);
      this.runtime.appendEvent(runId, 'group_chat_updated', { roundId, state });
      if (state === 'done' || state === 'limit') {
        this.runtime.database.afterCommit(() => this.runtime.memoryOrganizer?.schedule(runId));
      }
    });
  }

  closeOpenRound(runId: string, state: Exclude<GroupChatRoundState, 'open' | 'superseded'>): void {
    const round = this.runtime.database.openGroupChatRound(runId);
    if (round) this.closeRound(runId, round.id, state);
  }

  /** D159: whether this speaker is picking up what a stop cut off, and if so whether they had started. Read from the rounds, so a repeat says the same. */
  resumedSpeaker(context: RunContext, speaker: GroupChatSpeaker): 'cut_off' | 'not_started' | undefined {
    const round = this.runtime.database.latestGroupChatRound(context.runId);
    if (!round || round.id !== speaker.roundId || !(isContinueMessage(this.roundText(context, round)) || this.roundReading(context, round)?.relation === 'resume')) return undefined;
    const before = this.runtime.database.interruptedGroupChatRound(context.runId, round.id)?.speakers.find(item => item.agentId === speaker.agentId && item.intent === speaker.intent);
    return before ? before.cutOff ? 'cut_off' : 'not_started' : undefined;
  }

  /** D160: the scheduling model's reading of this round's host message, if it gave one. Read back from its recorded answer, so a repeat says the same. */
  roundReading(context: Pick<RunContext, 'members'>, round: Pick<GroupChatRound, 'id'>): Pick<ScheduleOutput, 'mode' | 'relation' | 'topic'> | undefined {
    const text = this.runtime.database.firstScheduleOutput(round.id);
    return text ? parseScheduleOutput(text, context.members.map(({ agentId, displayName }) => ({ agentId, displayName }))) : undefined;
  }

  /** D165: whether this speaker is answering a host message that only said yes. Read from the round's message, so a repeat says the same. */
  acknowledged(context: RunContext, speaker: GroupChatSpeaker): boolean {
    const round = this.runtime.database.latestGroupChatRound(context.runId);
    return !!round && round.id === speaker.roundId && speaker.source === 'rule' && !this.roundHasImages(context, round) && isAcknowledgement(this.roundText(context, round));
  }

  firstRoundOf(context: RunContext, roundId: string): boolean {
    return this.runtime.database.firstGroupChatRoundId(context.runId) === roundId;
  }

  distillFallbackTitleIfUnset(context: RunContext, text: string): void {
    const distilled = distillDiscussionTitle(text);
    if (!distilled) return;
    this.runtime.database.transaction(() => {
      if (this.runtime.database.updateRunTitle(context.runId, distilled, { onlyIfUnset: true })) {
        this.runtime.appendEvent(context.runId, 'run_title_updated', { title: distilled });
      }
    });
  }

  roundHasImages(context: RunContext, round: GroupChatRound): boolean {
    const message = round.messageId ? this.runtime.database.getMessage(round.messageId) : undefined;
    if (message) return (message.attachments?.length ?? 0) > 0 || (message.documents?.length ?? 0) > 0;
    const snapshot = this.runtime.database.readRunSnapshot(context.runId);
    return (snapshot.taskAttachments?.length ?? 0) > 0 || (snapshot.taskDocuments?.length ?? 0) > 0;
  }

  roundText(context: RunContext, round: GroupChatRound): string {
    const message = round.messageId ? this.runtime.database.getMessage(round.messageId) : undefined;
    return message?.content ?? this.runtime.requireRun(context.runId).task ?? '';
  }

  /** Resolves the host prompt text for an earlier round during `regenerate` when it is no longer `latestGroupChatRound`. */
  roundTextForTurns(snapshot: Snapshot, roundSpeakers: readonly GroupChatSpeaker[], roundId: string): string {
    if (this.runtime.database.firstGroupChatRoundId(snapshot.run.id) === roundId) return snapshot.run.task ?? '';
    const firstTurnId = roundSpeakers.find(item => item.turnId)?.turnId;
    const firstMsgIndex = firstTurnId ? snapshot.messages.findIndex(message => message.turnId === firstTurnId) : -1;
    const preceding = firstMsgIndex > 0 ? snapshot.messages.slice(0, firstMsgIndex) : snapshot.messages;
    return [...preceding].reverse().find(message => message.senderType === 'user')?.content ?? snapshot.run.task ?? '';
  }

  /**
   * D150: the demo never asks; neither does a room with nothing to ask with. Whose service it goes through only says where its usage belongs.
   * D162: in the registry's order, except that a model its service refused last time waits behind the others.
   */
  scheduleTargets(context: RunContext): ScheduleTarget[] {
    if (!this.runtime.registry) return [];
    const real = context.members.filter(member => member.providerId && this.runtime.database.getProviderConfiguration(member.providerId)?.kind !== 'mock');
    if (!real.length) return [];
    const models = this.runtime.registry.scheduleCandidates(real).map(model => ({ ...model, agentId: (real.find(member => member.providerId === model.providerId) ?? real[0]!).agentId }));
    const refused = (model: { providerId: string; modelId: string }) => this.runtime.database.scheduleModelRefused(model.providerId, model.modelId);
    return [...models.filter(model => !refused(model)), ...models.filter(refused)];
  }
}
