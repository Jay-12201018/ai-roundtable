import { ContractError } from '../../../shared/contracts/errors';
import { isGroupChatSnapshot } from '../../../shared/schemas/groupChat';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import type { TurnStatus } from '../../../shared/types/run';
import type { TurnRecord } from '../../database/Database';
import { canRetryTurn } from '../../orchestrator/stateMachine';
import { nextWorkflowStep, type WorkflowStep } from '../../workflow';
import type { RunRuntime } from './RunRuntime';
import {
  activeMessageOf,
  memberIdentity,
  openContinuation,
  planTurnsOf,
  sameMembers,
  turnSettled,
  type Directed,
  type RepeatAttempt,
  type RunContext,
  type Snapshot,
} from './types';

/** Validates run, turn, attempt, workflow-stage, and continuation invariants before executing a turn. */
export class RunEvidence {
  constructor(private readonly runtime: RunRuntime) {}

  assertRequestEvidence(
    context: RunContext,
    snapshot: Snapshot,
    member: MemberSnapshot,
    turnIndex: number,
    repeat?: RepeatAttempt,
    directed?: Directed,
  ): WorkflowStep | undefined {
    if (repeat?.kind === 'regenerate' && repeat.job) return this.assertJobEvidence(context, snapshot, member, repeat);
    const { run, turns, attempts, messages } = snapshot;
    // D149: a reply the host interrupted stays as it is and the chat goes on past it; it only has to be over.
    const ended = (turn: TurnRecord) => (context.groupChat ? turn.status !== 'running' : turnSettled(snapshot, turn));
    if (this.runtime.contexts.get(context.runId) !== context || !context.executing || !this.runtime.activeRooms.has(context.roomId)
      || run.id !== context.runId || run.roomId !== context.roomId || run.status !== 'running'
      || !sameMembers(run.membersSnapshot, context.members)
      || !run.membersSnapshot?.some(frozen => memberIdentity(frozen) === memberIdentity(member))) throw new ContractError('invalid_state');
    const plan = this.runtime.workflow.workflowPlan(run);
    const ordered = [...turns].sort((a, b) => a.turnIndex - b.turnIndex);
    const planTurns = planTurnsOf(ordered);
    if (run.nextTurnIndex !== ordered.length || (!run.forkedFromRunId && plan && planTurns.some((turn, index) => turn.agentId !== plan.steps[index]?.agentId)) || ordered.some((turn, index) => {
      const latest = attempts.filter(attempt => attempt.turnId === turn.id).at(-1);
      const target = repeat && index === (context.groupChat ? repeat.turn.turnIndex : ordered.length - 1);
      const message = target ? latest && messages.find(item => item.id === latest.messageId) : activeMessageOf(snapshot, turn.id);
      const editedOnly = !target && !latest && Boolean(run.forkedFromRunId && message && snapshot.versions.find(v => v.messageId === message.id)?.origin === 'edit');
      return turn.runId !== run.id || turn.turnIndex !== index
        || (!editedOnly && (!latest || latest.runId !== run.id)) || !message || message.runId !== run.id || message.roomId !== run.roomId || message.turnId !== turn.id
        || (target ? !latest || latest.requestId !== repeat.sourceRequestId || turn.id !== repeat.turn.id
          || !canRetryTurn(turn.status as TurnStatus) || !canRetryTurn(latest.status) : !ended(turn));
    })) throw new ContractError('invalid_state');
    const stageStep = (step: WorkflowStep | undefined) => step ?? plan?.steps.at(-1);
    if (repeat) {
      if (!ordered.length || repeat.turn.turnIndex !== turnIndex || repeat.turn.agentId !== member.agentId
        || !context.groupChat && turnIndex !== ordered.length - 1 || repeat.modelId !== member.modelId) throw new ContractError('invalid_state');
      return this.runtime.workflow.stageOf(snapshot, plan, repeat.turn);
    }
    if (turnIndex !== run.nextTurnIndex) throw new ContractError('invalid_state');
    if (directed?.kind === 'continuation') {
      // D111: the next answer of the latest continuation; it is outside the plan and carries no stage requirement.
      const open = openContinuation(snapshot.continuations, ordered);
      if (open?.continuation.actionId !== directed.actionId || open.remaining[0] !== member.agentId) throw new ContractError('invalid_state');
      if (this.runtime.elapsed(context) >= context.maxDurationMs && this.runtime.deadlineReached(context)) throw new ContractError('timeout');
      return;
    }
    if (directed !== undefined) {
      // The pending Override is consumed in this transaction; its Turn takes no plan step and no plan turn (D110).
      const action = snapshot.hostActions.find(item => item.id === directed.actionId);
      if (!action || action.kind !== 'setOverride' || action.status !== 'pending' || action.agentId !== member.agentId) throw new ContractError('invalid_state');
      if (!plan) return;
      const stage = stageStep(plan.steps[planTurns.length]);
      if (!plan.config.stages.find(item => item.id === stage?.stageId)?.memberIds.includes(member.agentId)) throw new ContractError('invalid_state');
      if (this.runtime.elapsed(context) >= context.maxDurationMs && this.runtime.deadlineReached(context)) throw new ContractError('timeout');
      return stage;
    }
    if (!plan) return;
    // The loop checked the deadline before this transaction; if it expired since, end as a timeout
    // rather than letting the plan's own `limit` decision surface as invalid_state.
    const elapsed = this.runtime.elapsed(context);
    if (elapsed >= context.maxDurationMs && this.runtime.deadlineReached(context)) throw new ContractError('timeout');
    // The plan knows its own limit: what it is asked about is the time used within the allowance, however often that was renewed.
    const allowed = Math.min(plan.config.limits.maxDurationMs, run.maxDurationMs);
    const decision = nextWorkflowStep(
      plan,
      { ...run, nextTurnIndex: planTurns.length, elapsedExecutionMs: Math.max(0, elapsed - Math.max(0, context.maxDurationMs - allowed)) },
      planTurns.map((turn, index) => ({ ...turn, turnIndex: index })),
    );
    if (decision.kind !== 'next' || decision.step.index !== planTurns.length || decision.step.agentId !== member.agentId) throw new ContractError('invalid_state');
    return decision.step;
  }

  /** A version regeneration targets an earlier settled Turn while no Turn of the Run is in flight. */
  assertJobEvidence(
    context: RunContext,
    snapshot: Snapshot,
    member: MemberSnapshot,
    job: Extract<RepeatAttempt, { kind: 'regenerate' }>,
  ): WorkflowStep | undefined {
    const { run, turns } = snapshot;
    if (this.runtime.contexts.get(context.runId) !== context || !context.executing || !context.job || !this.runtime.activeRooms.has(context.roomId)
      || run.id !== context.runId || !['paused', 'completed', 'error', 'cancelled', 'interrupted'].includes(run.status)
      || !sameMembers(run.membersSnapshot, context.members) || job.modelId !== member.modelId
      || turns.some(turn => turn.status === 'running') || snapshot.messages.some(message => message.status === 'streaming')) throw new ContractError('invalid_state');
    const turn = turns.find(item => item.id === job.turn.id);
    if (!turn || !turnSettled(snapshot, turn) || turn.agentId !== member.agentId || turn.turnIndex !== job.turn.turnIndex
      || snapshot.versions.find(version => version.messageId === job.sourceMessageId)?.slotId !== turn.id) throw new ContractError('invalid_state');
    return this.runtime.workflow.stageOf(snapshot, this.runtime.workflow.workflowPlan(run), turn);
  }

  assertSettled(runId: string): void {
    const snapshot = this.runtime.database.readRunSnapshot(runId);
    // D149: earlier replies of a group chat may have been interrupted; only the last one can still need retrying.
    if (isGroupChatSnapshot(snapshot.run.workflowSnapshot)) {
      const last = snapshot.turns.at(-1);
      if (last && !turnSettled(snapshot, last)) throw new ContractError('invalid_state');
      return;
    }
    if (snapshot.turns.some(turn => !turnSettled(snapshot, turn))) throw new ContractError('invalid_state');
  }
}
