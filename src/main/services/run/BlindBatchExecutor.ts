import { randomUUID } from 'node:crypto';
import { ContractError, toPublicError } from '../../../shared/contracts/errors';
import { skipsThinking } from '../../../shared/groupChat';
import type { GroupChatRoundState } from '../../../shared/schemas/groupChat';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import { streamChatInputSchema } from '../../../shared/schemas/provider';
import type { GroupChatCue } from '../../context/transcript';
import type { GroupChatRound, GroupChatSpeaker } from '../../database/Database';
import { basisBefore } from '../../host/versions';
import { transitionTurn } from '../../orchestrator/stateMachine';
import type { StreamChatInput } from '../../providers/types';
import type { GroupChatRoundHelpers } from './GroupChatRoundHelpers';
import type { RunRuntime } from './RunRuntime';
import type { TurnStreamer } from './TurnStreamer';
import {
  memberIdentity,
  sameMembers,
  type GroupChatStepTarget,
  type RequestPreparation,
  type RunContext,
} from './types';

/** Launches and streams concurrent parallel blind-answer turns from a single shared snapshot. */
export class BlindBatchExecutor {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly roundHelpers: GroupChatRoundHelpers,
    private readonly turnStreamer: TurnStreamer,
  ) {}

  /** D186: launches >=2 contiguous reply turns atomically from the exact same pre-batch snapshot and streams them concurrently. */
  async executeBlindBatch(
    context: RunContext,
    round: GroupChatRound,
    targets: ReadonlyArray<GroupChatStepTarget>,
  ): Promise<void> {
    type PreparedBlindTask = {
      speaker: GroupChatSpeaker;
      member: MemberSnapshot;
      turnId: string;
      messageId: string;
      requestId: string;
      turnIndex: number;
      tracked: boolean;
      inputSnapshot: StreamChatInput;
    };
    const batchId = randomUUID();
    const prepared = this.runtime.database.transaction(() => {
      if (this.runtime.deadlineReached(context)) throw new ContractError('timeout');
      if (context.abortController.signal.aborted) throw new ContractError('cancelled');
      const baseSnapshot = this.runtime.database.readRunSnapshot(context.runId);
      const { run, turns, messages, attempts } = baseSnapshot;
      if (
        this.runtime.contexts.get(context.runId) !== context
        || !context.executing
        || !this.runtime.activeRooms.has(context.roomId)
        || run.id !== context.runId
        || run.roomId !== context.roomId
        || run.status !== 'running'
        || !sameMembers(run.membersSnapshot, context.members)
        || turns.some(t => t.status === 'running')
        || messages.some(m => m.status === 'streaming')
        || run.nextTurnIndex === null
        || run.nextTurnIndex !== turns.length
        || this.runtime.workflow.workflowPlan(run) !== undefined
      ) {
        throw new ContractError('invalid_state');
      }
      const latestRound = this.runtime.database.latestGroupChatRound(context.runId);
      if (!latestRound || latestRound.id !== round.id || latestRound.state !== 'open') {
        throw new ContractError('invalid_state');
      }
      if (baseSnapshot.blindBatches.some(item => item.roundId === round.id)) {
        throw new ContractError('invalid_state');
      }

      const reading = this.roundHelpers.roundReading(context, { id: round.id });
      const firstRound = this.roundHelpers.firstRoundOf(context, round.id);
      const documentContents = this.runtime.loadDocumentContents(baseSnapshot);
      const effort = context.reasoningEffort;
      const hadNonAutoAttempt = attempts.some(attempt => attempt.inputSnapshot?.reasoningEffort !== undefined && attempt.inputSnapshot.reasoningEffort !== 'auto');
      const basis = basisBefore(baseSnapshot.messages, baseSnapshot.versions);

      const tasks: PreparedBlindTask[] = [];
      for (let index = 0; index < targets.length; index += 1) {
        const { speaker, member } = targets[index]!;
        if (!run.membersSnapshot?.some(frozen => memberIdentity(frozen) === memberIdentity(member))) {
          throw new ContractError('invalid_state');
        }
        const turnIndex = run.nextTurnIndex + index;
        const turnId = randomUUID();
        const messageId = randomUUID();
        const requestId = randomUUID();
        const resumed = this.roundHelpers.resumedSpeaker(context, speaker);
        const ack = this.roundHelpers.acknowledged(context, speaker);
        const cue: GroupChatCue = {
          intent: speaker.intent,
          length: speaker.length,
          source: speaker.source,
          ...(speaker.assignment ? { assignment: speaker.assignment } : {}),
          ...(resumed ? { resumed } : {}),
          ...(ack ? { ack: true as const } : {}),
          blind: true,
          ...(reading?.relation && reading.relation !== 'resume' && !resumed && !firstRound ? { relation: reading.relation } : {}),
          ...(reading?.topic ? { topic: reading.topic } : {}),
        };
        const runForMember = index === 0 ? run : { ...run, nextTurnIndex: turnIndex };
        const snapshotForMember = index === 0 ? baseSnapshot : { ...baseSnapshot, run: runForMember };
        const preparation: RequestPreparation = {
          snapshot: snapshotForMember,
          groupChat: cue,
          ...(documentContents ? { documentContents } : {}),
          current: { turnId, requestId, messageId, agentId: member.agentId, turnIndex },
        };
        const inputSnapshot = streamChatInputSchema.parse({
          requestId,
          modelId: member.modelId ?? 'mock',
          outputTokenLimit: this.runtime.memberOutputLimit(context.outputTokenLimit, member),
          agentRole: `chat:${cue.length}:${cue.intent}`,
          turnIndex,
          ...(effort && effort !== 'auto'
            ? { reasoningEffort: effort }
            : {
                ...(effort === 'auto' && hadNonAutoAttempt ? { reasoningEffort: 'auto' as const } : {}),
                ...(skipsThinking(cue) ? { fastReply: true as const } : {}),
              }),
          messages: this.runtime.buildMessages(runForMember, member, turnIndex, preparation),
        });
        const tracked = this.runtime.tracksUsage(member);
        if (tracked) this.runtime.registry!.checkGeneration(member.providerId!, inputSnapshot);
        tasks.push({
          speaker,
          member,
          turnId,
          messageId,
          requestId,
          turnIndex,
          tracked,
          inputSnapshot,
        });
      }

      if (this.runtime.deadlineReached(context)) throw new ContractError('timeout');
      if (context.abortController.signal.aborted) throw new ContractError('cancelled');

      for (const task of tasks) {
        this.runtime.database.insertTurn({
          id: task.turnId,
          runId: context.runId,
          agentId: task.member.agentId,
          status: transitionTurn('pending', 'running'),
          requestId: task.requestId,
          turnIndex: task.turnIndex,
        });
        this.runtime.database.startGroupChatSpeaker(task.speaker.roundId, task.speaker.position, task.turnId);
        this.runtime.database.insertMessage({
          id: task.messageId,
          roomId: context.roomId,
          runId: context.runId,
          turnId: task.turnId,
          senderType: 'agent',
          senderName: task.member.displayName,
          content: '',
          status: 'streaming',
        }, { origin: 'original', basis });
        this.runtime.database.createAttempt({
          requestId: task.requestId,
          runId: context.runId,
          turnId: task.turnId,
          messageId: task.messageId,
          attemptIndex: 0,
          status: 'pending',
          inputSnapshot: task.inputSnapshot,
        });
        if (task.tracked) {
          this.runtime.database.openUsage({
            requestId: task.requestId,
            runId: context.runId,
            agentId: task.member.agentId,
            providerId: task.member.providerId!,
            modelId: task.inputSnapshot.modelId,
            kind: 'turn',
          });
        }
        this.runtime.appendEvent(context.runId, 'turn_started', {
          turnId: task.turnId,
          messageId: task.messageId,
          agentId: task.member.agentId,
          requestId: task.requestId,
        });
      }

      this.runtime.database.insertBlindBatch({
        id: batchId,
        runId: context.runId,
        roundId: round.id,
        turnIds: tasks.map(task => task.turnId),
      });
      this.runtime.database.updateRun(context.runId, {
        currentTurnId: tasks[0]!.turnId,
        currentAgentId: tasks[0]!.member.agentId,
      });
      this.runtime.database.afterCommit(() => this.runtime.memoryOrganizer?.cancel(context.runId));
      this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId: round.id, state: 'open', batchId });
      return tasks;
    });

    const outcomes = await Promise.allSettled(
      prepared.map(task => this.streamBlindTask(context, {
        ...task,
        input: { ...task.inputSnapshot, signal: context.abortController.signal },
      })),
    );
    const anyAborted = context.stopRequested
      || context.timedOut
      || context.interrupt
      || outcomes.some(outcome => outcome.status === 'fulfilled' && outcome.value === 'aborted');

    this.runtime.database.transaction(() => {
      const currentBatch = this.runtime.database.getBlindBatch(batchId);
      if (currentBatch && currentBatch.status === 'running') {
        this.runtime.database.updateBlindBatchStatus(batchId, anyAborted ? 'aborted' : 'completed');
      }
      const openRound = this.runtime.database.openGroupChatRound(context.runId);
      const latestRound = this.runtime.database.latestGroupChatRound(context.runId);
      const eventState: GroupChatRoundState = openRound?.id === round.id
        ? 'open'
        : latestRound?.id === round.id
          ? latestRound.state
          : 'superseded';
      this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId: round.id, state: eventState, batchId });
    });

    if (context.stopRequested) throw new ContractError('cancelled');
    if (context.timedOut) throw new ContractError('timeout');
  }

  private async streamBlindTask(
    context: RunContext,
    task: {
      member: MemberSnapshot;
      turnId: string;
      messageId: string;
      requestId: string;
      turnIndex: number;
      tracked: boolean;
      input: StreamChatInput & { signal: AbortSignal };
    },
  ): Promise<'completed' | 'failed' | 'aborted'> {
    try {
      await this.turnStreamer.streamTurnAttempt(context, task.member, {
        turnId: task.turnId,
        messageId: task.messageId,
        requestId: task.requestId,
        turnIndex: task.turnIndex,
        input: task.input,
        job: false,
        extendPrefix: '',
        tracked: task.tracked,
        blind: true,
      });
      return 'completed';
    } catch (error) {
      const { code } = toPublicError(error);
      const aborted = context.stopRequested || context.timedOut || code === 'cancelled';
      return aborted ? 'aborted' : 'failed';
    }
  }
}
