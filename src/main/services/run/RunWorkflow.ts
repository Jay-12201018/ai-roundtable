import { ContractError } from '../../../shared/contracts/errors';
import type { Database, RunRecord, TurnRecord } from '../../database/Database';
import type { ProviderRegistry } from '../../providers/ProviderRegistry';
import { compileWorkflow, readWorkflowSnapshot } from '../../workflow';
import type { WorkflowSnapshot, WorkflowStep } from '../../workflow';
import { planTurnsOf, sameMembers, type Snapshot } from './types';

/** Compiles and validates frozen workflow plans and maps turns back to their workflow stages. */
export class RunWorkflow {
  constructor(
    private readonly database: Database,
    private readonly registry?: ProviderRegistry,
  ) {}

  hasWorkflowPlan(value: RunRecord['workflowSnapshot']): boolean {
    return 'config' in value || 'steps' in value;
  }

  private isAncestorRoom(run: RunRecord, roomId: string): boolean {
    let cursor = run.forkedFromRunId;
    const seen = new Set<string>([run.id]);
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const ancestor = this.database.getRun(cursor);
      if (!ancestor) break;
      if (ancestor.roomId === roomId) return true;
      cursor = ancestor.forkedFromRunId;
    }
    return false;
  }

  workflowPlan(run: RunRecord): WorkflowSnapshot | undefined {
    if (!this.hasWorkflowPlan(run.workflowSnapshot)) return;
    let plan: WorkflowSnapshot;
    try { plan = readWorkflowSnapshot(run.workflowSnapshot); } catch { throw new ContractError('invalid_state'); }
    const validRoom = plan.roomId === run.roomId || (Boolean(run.forkedFromRunId) && this.isAncestorRoom(run, plan.roomId));
    if (!validRoom || !sameMembers(run.membersSnapshot, plan.members)) throw new ContractError('invalid_state');
    return plan;
  }

  compileCurrentWorkflow(roomId: string, config: unknown): WorkflowSnapshot {
    if (!this.database.getRoom(roomId)) throw new ContractError('not_found');
    // listAgents enforces archived/configuration/provider rules, including the narrow legacy Demo exception.
    const executable = this.database.listAgents(roomId, this.registry ? (providerId, modelId) => this.registry!.assertSelection(providerId, modelId) : undefined);
    const current = this.database.listAgentConfigurations(roomId).map(member => {
      const verified = executable.find(agent => agent.id === member.id);
      return verified ? { ...member, modelId: verified.modelId ?? 'mock' } : member;
    });
    return compileWorkflow(config, roomId, current);
  }

  /** The workflow stage an existing Turn belongs to; a continuation answer (D111) belongs to none. */
  stageOf(snapshot: Snapshot, plan: WorkflowSnapshot | undefined, turn: TurnRecord): WorkflowStep | undefined {
    if (!plan || snapshot.continuations.some(item => item.actionId === turn.overrideActionId)) return;
    return plan.steps[planTurnsOf(snapshot.turns).filter(item => item.turnIndex < turn.turnIndex).length] ?? plan.steps.at(-1);
  }
}
