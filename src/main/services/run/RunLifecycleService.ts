import { randomUUID } from 'node:crypto';
import { setImmediate as drainReadyCallbacks } from 'node:timers/promises';
import { ContractError } from '../../../shared/contracts/errors';
import type {
  ForkRunInput,
  ForkRunResult,
  RenameRunInput,
  RenameRunResult,
  StartRunInput,
} from '../../../shared/contracts/run';
import { inputError } from '../../../shared/schemas/error';
import { GROUP_CHAT_MAX_TURNS, isGroupChatSnapshot } from '../../../shared/schemas/groupChat';
import {
  DEFAULT_OUTPUT_TOKEN_LIMIT,
  forkRunInputSchema,
  forkRunResultSchema,
  renameRunInputSchema,
  renameRunResultSchema,
  startRunInputSchema,
} from '../../../shared/schemas/run';
import { DEFAULT_RUN_DURATION_MS, workflowPreviewInputSchema } from '../../../shared/schemas/workflow';
import type { RunSnapshot } from '../../../shared/types/run';
import { assertRunCommand } from '../../orchestrator/stateMachine';
import type { WorkflowConfig, WorkflowSnapshot } from '../../workflow';
import { distillDiscussionTitle } from '../distillTitle';
import type { GroupChatRoundHelpers } from './GroupChatRoundHelpers';
import type { GroupChatScheduler } from './GroupChatScheduler';
import type { RunFinisher } from './RunFinisher';
import type { RunLoopService } from './RunLoopService';
import type { RunRuntime } from './RunRuntime';
import type { RunSnapshotProjector } from './RunSnapshotProjector';
import { roles, type RunContext } from './types';

/** Manages run creation, workflow preview, renaming, forking, pausing, stopping, and graceful shutdown. */
export class RunLifecycleService {
  private shutdownPromise?: Promise<void>;

  constructor(
    private readonly runtime: RunRuntime,
    private readonly projector: RunSnapshotProjector,
    private readonly roundHelpers: GroupChatRoundHelpers,
    private readonly finisher: RunFinisher,
    private readonly groupChat: GroupChatScheduler,
    private readonly runLoop: RunLoopService,
  ) {}

  createDemoRoom(objective: string): string {
    const roomId = randomUUID();
    this.runtime.database.transaction(() => {
      this.runtime.database.insertRoom({ id: roomId, name: 'Mock 圆桌', objective });
      roles.forEach((role, index) => this.runtime.database.insertAgent({ id: `${roomId}-${role.id}`, roomId, displayName: role.name, roleTemplateId: role.role, displayOrder: index }));
    });
    return roomId;
  }

  /** A bounded configuration preview; this neither acquires a Key nor authorizes generation. */
  previewWorkflow(input: { roomId: string; config: WorkflowConfig }): { previewId: string; snapshot: WorkflowSnapshot } {
    const parsed = workflowPreviewInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input');
    input = parsed.data;
    const snapshot = this.runtime.workflow.compileCurrentWorkflow(input.roomId, input.config);
    for (const [id, old] of this.runtime.workflowPreviews) if (old.roomId === input.roomId) this.runtime.workflowPreviews.delete(id);
    while (this.runtime.workflowPreviews.size >= 32) this.runtime.workflowPreviews.delete(this.runtime.workflowPreviews.keys().next().value!);
    const previewId = randomUUID();
    this.runtime.workflowPreviews.set(previewId, snapshot);
    return { previewId, snapshot };
  }

  async start(input: StartRunInput): Promise<RunSnapshot> {
    const parsed = startRunInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input');
    input = parsed.data;
    this.runtime.assertAvailable();
    if (!this.runtime.database.getRoom(input.roomId)) throw new ContractError('not_found');
    this.runtime.database.assertProjectArtifactVersionsForRoom(input.roomId, input.artifactVersionIds ?? []);
    const taskAttachmentIds = this.runtime.database.assertAttachmentIds(input.attachmentIds);
    const taskDocumentIds = this.runtime.database.assertDocumentIds(input.documentIds);
    const projectDocumentIds = this.runtime.database.resolveProjectDocumentIdsForRoom(input.roomId, input.projectDocumentIds);
    let workflow: WorkflowSnapshot | undefined;
    if (input.workflowConfig) {
      workflow = this.runtime.workflow.compileCurrentWorkflow(input.roomId, input.workflowConfig);
      const preview = input.workflowPreviewId ? this.runtime.workflowPreviews.get(input.workflowPreviewId) : undefined;
      if (!preview || JSON.stringify(preview) !== JSON.stringify(workflow)) throw new ContractError('invalid_state');
    } else if (input.workflowPreviewId || this.runtime.workflow.hasWorkflowPlan(input.workflowSnapshot ?? {})
      // D149: the marker is exactly this and nothing more; it brings no plan and no roster of its own.
      || isGroupChatSnapshot(input.workflowSnapshot) && Object.keys(input.workflowSnapshot!).sort().join() !== 'templateId,version') {
      // Caller-supplied frozen rosters/steps cannot bypass Main compilation or preview freshness.
      throw new ContractError('invalid_input');
    }
    const members = workflow?.members ?? this.runtime.database.listAgents(input.roomId, this.runtime.registry ? (providerId, modelId) => this.runtime.registry!.assertSelection(providerId, modelId) : undefined)
      .map(({ id, roomId: _roomId, ...member }) => ({ ...member, agentId: id, modelId: member.modelId ?? 'mock' }));
    if (!members.length) throw new ContractError('invalid_state');
    const runId = randomUUID();
    const groupChat = !workflow && isGroupChatSnapshot(input.workflowSnapshot);
    const context: RunContext = {
      runId,
      roomId: input.roomId,
      members,
      ...(groupChat ? { groupChat: true } : {}),
      mode: groupChat ? 'automatic' : input.mode ?? 'automatic', // With no stated limit every member speaks once: a fourth member must not be left out in silence.
      maxTurns: groupChat ? GROUP_CHAT_MAX_TURNS : Math.min(input.maxTurns ?? workflow?.config.limits.maxTurns ?? Math.max(3, members.length), workflow?.config.limits.maxTurns ?? Number.MAX_SAFE_INTEGER),
      maxDurationMs: Math.min(input.maxDurationMs ?? workflow?.config.limits.maxDurationMs ?? DEFAULT_RUN_DURATION_MS, workflow?.config.limits.maxDurationMs ?? Number.MAX_SAFE_INTEGER),
      outputTokenLimit: Math.min(input.outputTokenLimit ?? workflow?.config.limits.outputTokenLimit ?? DEFAULT_OUTPUT_TOKEN_LIMIT, workflow?.config.limits.outputTokenLimit ?? Number.MAX_SAFE_INTEGER),
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(groupChat && input.blindMode !== undefined ? { blindMode: input.blindMode } : {}),
      abortController: new AbortController(),
      stopRequested: false,
      timedOut: false,
      promise: Promise.resolve(),
      elapsedBefore: 0,
      executing: false,
    };
    this.runLoop.scheduleRun(context, () => {
      this.runtime.database.insertRun(
        {
          id: runId,
          roomId: input.roomId,
          status: 'idle',
          workflowSnapshot: workflow ?? input.workflowSnapshot ?? {},
          mode: context.mode,
          maxTurns: context.maxTurns,
          maxDurationMs: context.maxDurationMs,
          outputTokenLimit: context.outputTokenLimit,
          task: input.task,
          membersSnapshot: members,
          nextTurnIndex: 0,
          elapsedExecutionMs: 0,
        },
        taskAttachmentIds,
        input.artifactVersionIds ?? [],
        taskDocumentIds,
        projectDocumentIds,
      );
      this.runtime.setRunState(runId, { status: 'running', startedAt: new Date().toISOString() }, { status: 'running' });
      const willSchedule = groupChat ? this.groupChat.openRound(context, input.task, undefined, runId, taskAttachmentIds.length > 0 || taskDocumentIds.length > 0) : false;
      if (!willSchedule) {
        const distilled = distillDiscussionTitle(input.task);
        if (distilled) this.runtime.database.updateRunTitle(runId, distilled, { onlyIfUnset: true });
      }
      if (input.reasoningEffort !== undefined) {
        const effort = input.reasoningEffort;
        this.runtime.database.afterCommit(() => { this.runtime.runReasoningEfforts.set(runId, effort); });
      }
      if (groupChat && input.blindMode !== undefined) {
        const blindMode = input.blindMode;
        this.runtime.database.afterCommit(() => { this.runtime.runBlindModes.set(runId, blindMode); });
      }
    });
    if (input.workflowPreviewId) this.runtime.workflowPreviews.delete(input.workflowPreviewId);
    return this.projector.getSnapshot(runId);
  }

  async waitForIdle(runId: string): Promise<void> {
    const context = this.runtime.contexts.get(runId);
    if (context) await context.promise;
  }

  /** D180: host renames a discussion title in place; rejected on archived rooms or unknown runs. */
  renameRun(input: RenameRunInput): RenameRunResult {
    const parsed = renameRunInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', parsed.error.issues[0]?.path[0] === 'title' ? 'title' : 'runId');
    const { runId, title } = parsed.data;
    return this.runtime.database.transaction(() => {
      const run = this.runtime.database.getRun(runId);
      if (!run) throw new ContractError('not_found');
      const room = this.runtime.database.getRoomConfiguration(run.roomId);
      if (room?.archivedAt) throw new ContractError('invalid_state');
      this.runtime.database.updateRunTitle(runId, title);
      this.runtime.appendEvent(runId, 'run_title_updated', { title });
      return renameRunResultSchema.parse({ runId, title });
    });
  }

  /** D185: fork a new discussion from any completed public message without modifying the original history. */
  forkRun(input: ForkRunInput): ForkRunResult {
    const parsed = forkRunInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input', inputError(parsed.error).field);
    const { runId, messageId, title } = parsed.data;
    this.runtime.requireRun(runId);
    const result = this.runtime.database.forkRunFromMessage({
      sourceRunId: runId,
      targetMessageId: messageId,
      ...(title !== undefined ? { title } : {}),
    });
    const snapshot = this.projector.getSnapshot(result.runId);
    return forkRunResultSchema.parse({
      runId: result.runId,
      roomId: result.roomId,
      roomKind: result.roomKind,
      ...(result.title ? { title: result.title } : {}),
      snapshot,
    });
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.runtime.shuttingDown = true;
    for (const controller of this.runtime.analysisControllers) controller.abort(new ContractError('cancelled'));
    // Drain already queued output once; never wait for a Provider's pending I/O.
    const drained = [...this.runtime.contexts.values()].some(context => context.executing) ? drainReadyCallbacks() : Promise.resolve();
    this.shutdownPromise = drained.then(() => Promise.all([...this.runtime.contexts.values()].map(async context => {
      if (context.job) await this.runtime.abortJob(context);
      // A version job in a terminal Run leaves nothing to stop once aborted.
      if (this.runtime.contexts.has(context.runId)) await this.stop(context.runId);
    }))).then(() => {}).finally(() => {
      this.runtime.shuttingDown = false;
      this.shutdownPromise = undefined;
    });
    return this.shutdownPromise;
  }

  pause(runId: string): void {
    const run = this.runtime.requireRun(runId);
    assertRunCommand('pause', run.status);
    this.runtime.requireContext(runId);
    if (run.status === 'pausing') return;
    this.runtime.setRunState(runId, { status: 'pausing' }, { status: 'pausing' });
  }

  async stop(runId: string): Promise<void> {
    const run = this.runtime.requireRun(runId);
    assertRunCommand('stop', run.status);
    if (run.status === 'cancelled') return;
    const jobContext = this.runtime.contexts.get(runId);
    if (jobContext?.job) {
      // Stop first ends an in-flight version regeneration, then the paused Run itself.
      await this.runtime.abortJob(jobContext);
      return this.stop(runId);
    }
    const context = this.runtime.contexts.get(runId);
    if (run.status === 'cancelling' && context?.executing) { await context.promise; return; }
    if (!context) {
      if (run.status !== 'paused') throw new ContractError('invalid_state');
      this.runtime.database.transaction(() => {
        this.runtime.setRunState(runId, { status: 'cancelling' }, { status: 'cancelling' });
        this.runtime.setRunState(runId, { status: 'cancelled', finishedAt: new Date().toISOString(), currentTurnId: null, currentAgentId: null }, { status: 'cancelled' });
        this.roundHelpers.closeOpenRound(runId, 'stopped');
      });
      return;
    }
    if (run.status !== 'cancelling') this.runtime.setRunState(runId, { status: 'cancelling' }, { status: 'cancelling' });
    context.stopRequested = true;
    context.abortController.abort(new ContractError('cancelled'));
    if (!context.executing) this.finisher.finishRun(context, 'cancelled');
    else await context.promise;
  }
}
