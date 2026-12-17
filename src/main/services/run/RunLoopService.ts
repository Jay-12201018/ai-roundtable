import { ContractError, toPublicError } from '../../../shared/contracts/errors';
import type { RunRecord } from '../../database/Database';
import type { GroupChatScheduler } from './GroupChatScheduler';
import type { RunFinisher } from './RunFinisher';
import type { RunRuntime } from './RunRuntime';
import type { TurnStreamer } from './TurnStreamer';
import { openContinuation, planTurnsOf, type RepeatAttempt, type RunContext, type Speaker } from './types';

/** Runs linear/workflow turn loops and routes scheduled runs to either linear or group-chat execution. */
export class RunLoopService {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly turnStreamer: TurnStreamer,
    private readonly finisher: RunFinisher,
    private readonly groupChat: GroupChatScheduler,
  ) {}

  scheduleRun(context: RunContext, change: () => void, repeat?: RepeatAttempt): void {
    this.runtime.schedule(
      context,
      change,
      () => (context.groupChat ? this.groupChat.groupChatLoop(context, repeat) : this.runLoop(context, repeat)),
    );
  }

  async runLoop(context: RunContext, repeat?: RepeatAttempt): Promise<void> {
    try {
      while (true) {
        if (context.stopRequested) { this.finisher.finishRun(context, 'cancelled'); return; }
        if (this.runtime.deadlineReached(context)) throw new ContractError('timeout');
        const run = this.runtime.requireRun(context.runId);
        const next = repeat ? undefined : this.nextSpeaker(context, run);
        if (next === 'complete') { this.finisher.finishRun(context, 'completed'); return; }
        if (run.status === 'pausing') { this.finisher.finishRun(context, 'paused'); return; }
        const turnIndex = repeat?.turn.turnIndex ?? run.nextTurnIndex!;
        const repeatedAgentId = repeat?.turn.agentId;
        const member = repeat ? context.members.find(a => a.agentId === repeatedAgentId) : next?.member;
        if (!member) throw new ContractError('invalid_state');
        await this.turnStreamer.executeTurn(context, member, turnIndex, repeat, next?.directed);
        repeat = undefined;
        if (context.stopRequested) { this.finisher.finishRun(context, 'cancelled'); return; }
        if (this.runtime.deadlineReached(context)) throw new ContractError('timeout');
        if (this.nextSpeaker(context, this.runtime.requireRun(context.runId)) === 'complete') { this.finisher.finishRun(context, 'completed'); return; }
        if (context.mode === 'step' || this.runtime.requireRun(context.runId).status === 'pausing') { this.finisher.finishRun(context, 'paused'); return; }
      }
    } catch (error) {
      const code = toPublicError(error).code;
      this.finisher.finishRun(
        context,
        context.stopRequested || code === 'cancelled' ? 'cancelled' : 'error',
        context.timedOut ? 'Maximum run duration reached' : undefined,
        context.failureReason ?? toPublicError(error).message,
      );
    }
  }

  /**
   * The next speaker: a pending host Override first (D110: a Turn inserted outside the plan), then the open
   * continuation's next member (D111), then the frozen workflow step or round-robin position. maxTurns bounds plan
   * Turns only; every inserted Turn comes from one explicit host action. A continued Run never returns to its plan.
   */
  private nextSpeaker(context: RunContext, run: RunRecord): 'complete' | Speaker {
    const override = this.runtime.database.getPendingOverride(run.id);
    if (override) return { member: context.members.find(member => member.agentId === override.agentId), directed: { kind: 'override', actionId: override.id } };
    const turns = this.runtime.database.listTurns(run.id);
    const open = openContinuation(this.runtime.database.listContinuations(run.id), turns);
    if (open) {
      if (!open.remaining.length) return 'complete';
      return { member: context.members.find(member => member.agentId === open.remaining[0]), directed: { kind: 'continuation', actionId: open.continuation.actionId } };
    }
    const plan = this.runtime.workflow.workflowPlan(run);
    const planIndex = planTurnsOf(turns).length;
    if (planIndex >= context.maxTurns) return 'complete';
    if (plan && planIndex >= plan.steps.length) return 'complete';
    const agentId = plan?.steps[planIndex].agentId;
    return { member: plan ? context.members.find(member => member.agentId === agentId) : context.members[planIndex % context.members.length] };
  }
}
