import { isDecisionRequest, parseScheduleOutput, scheduleReadFailure } from '../../../shared/groupChat';
import { roomMessagesSchema } from '../../../shared/schemas/app';
import { type RunContinuation } from '../../../shared/schemas/continuation';
import { isGroupChatSnapshot, type GroupChatRoundMode, type GroupChatState } from '../../../shared/schemas/groupChat';
import type { HostCommandKind, HostState, MessageVersion } from '../../../shared/schemas/host';
import { runSnapshotSchema, runSubscriptionSchema } from '../../../shared/schemas/run';
import type { ContextPressure, ContextSummary } from '../../../shared/schemas/summary';
import type { RunSnapshot, RunSubscription } from '../../../shared/types/run';
import { activeSummary, publicSlots, revisedCoveredSlots, summaryRange } from '../../context/summary';
import { measureContext, type MemoryReader } from '../../context/wirePublicContext';
import { affectedVersions } from '../../host/versions';
import type { WorkflowSnapshot } from '../../workflow';
import type { RunRuntime } from './RunRuntime';
import { activeMessageOf, planTurnsOf, turnSettled, type Snapshot } from './types';

/** Projects persisted run records and in-memory execution pointers into public RunSnapshot and RunSubscription DTOs. */
export class RunSnapshotProjector {
  constructor(private readonly runtime: RunRuntime) {}

  getSnapshot(runId: string): RunSnapshot {
    return this.snapshotFrom(this.runtime.database.readRunSnapshot(runId));
  }

  getMessages(roomId: string) {
    return roomMessagesSchema.parse(this.runtime.database.listMessages(roomId).map(message => ({ ...message, status: message.status ?? 'completed' })));
  }

  subscribe(runId: string, cursor: number): RunSubscription {
    return this.runtime.database.transaction(() => {
      const data = this.runtime.database.readRunSubscription(runId, cursor);
      const snapshot = this.snapshotFrom(data);
      const records = data.events;
      const events = records.map(record => this.runtime.toRunEvent(record));
      const resyncRequired = data.resyncRequired || cursor > snapshot.sequence || events.some((event, index) => !event || event.sequence !== cursor + index + 1)
        || (cursor < snapshot.sequence && records.at(-1)?.sequence !== snapshot.sequence);
      return runSubscriptionSchema.parse({ snapshot, events: resyncRequired ? [] : events, nextCursor: snapshot.sequence, resyncRequired });
    });
  }

  snapshotFrom(data: Snapshot): RunSnapshot {
    const { run, turns, messages, attempts, sequence } = data;
    const { id: _id, roomId: _roomId, status: _status, workflowSnapshot: _workflowSnapshot, lastError: _lastError, title, forkedFromRunId: _f1, forkedFromMessageId: _f2, forkedAtMessageNumber: _f3, ...execution } = run;
    const versions = this.versionView(data);
    const lastFailure = turns.some(turn => turn.status === 'failed') ? this.runtime.database.latestTurnFailure(run.id) : undefined;
    const durationStop = this.runtime.durationStop(data);
    const reasoningEffort = this.runtime.resolveRunReasoningEffort(run.id, attempts, turns);
    const blindMode = this.runtime.resolveRunBlindMode(run.id, data);
    return runSnapshotSchema.parse({
      ...(lastFailure ? { lastFailure } : {}),
      ...(durationStop ? { durationStop } : {}),
      ...(title ? { title } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(blindMode !== undefined ? { blindMode } : {}),
      runId: run.id,
      roomId: run.roomId,
      status: run.status,
      sequence,
      workflowSnapshot: run.workflowSnapshot,
      workflow: this.workflowProgress(data),
      currentTurnId: turns.find(turn => turn.status === 'running')?.id,
      activeAgentId: turns.find(turn => turn.status === 'running')?.agentId,
      ...(turns.filter(turn => turn.status === 'running').length > 1
        ? { activeTurnIds: turns.filter(turn => turn.status === 'running').map(turn => turn.id) }
        : {}),
      turns: turns.map(turn => {
        const latest = attempts.filter(a => a.turnId === turn.id).at(-1);
        const legacyMessages = messages.filter(m => m.turnId === turn.id);
        const message = activeMessageOf(data, turn.id) ?? (legacyMessages.length === 1 ? legacyMessages[0] : undefined);
        const attempt = attempts.find(a => a.messageId === message?.id) ?? latest;
        return {
          turnId: turn.id,
          runId: turn.runId,
          agentId: turn.agentId,
          turnIndex: turn.turnIndex,
          status: turn.status,
          requestId: attempt?.requestId ?? turn.requestId,
          messageId: message?.id,
          outputText: message?.content ?? turn.partialContent,
          ...(turn.overrideActionId ? { overrideActionId: turn.overrideActionId } : {}),
        };
      }),
      messages: messages.map(message => ({
        id: message.id,
        senderName: message.senderName,
        content: message.content,
        status: message.status ?? 'completed',
        ...(message.attachments ? { attachments: message.attachments } : {}),
        ...(message.documents?.length ? { documents: message.documents } : {}),
        ...(message.reasoning ? { reasoning: message.reasoning } : {}),
      })),
      ...(data.taskAttachments ? { taskAttachments: data.taskAttachments } : {}),
      ...(data.taskDocuments?.length ? { taskDocuments: data.taskDocuments } : {}),
      ...(data.projectDocuments?.length ? { projectDocuments: data.projectDocuments } : {}),
      ...(data.forkedFrom ? { forkedFrom: data.forkedFrom } : {}),
      updatedAt: run.updatedAt,
      startedAt: run.startedAt ?? undefined,
      execution,
      attempts: attempts.map(({ inputSnapshot: _inputSnapshot, providerRequestId: _providerRequestId, ...safe }) => safe),
      versions,
      host: this.hostView(data),
      usage: data.usage,
      ...(data.summaries.length ? { summaries: this.summaryView(data) } : {}),
      ...(data.artifactRequestIds.length ? { artifactRequestIds: data.artifactRequestIds } : {}),
      ...(data.continuations.length
        ? {
            continuations: data.continuations.map((item): RunContinuation => {
              const message = data.hostActions.find(action => action.id === item.actionId)?.resultMessageId;
              return { actionId: item.actionId, agentIds: item.agentIds, createdAt: item.createdAt, ...(message ? { messageId: message } : {}) };
            }),
          }
        : {}),
      ...this.pressureView(data),
      ...this.groupChatView(data),
    });
  }

  /** D149 / D179: where the current group-chat round stands, with deterministic mode, topic and ordered collaboration steps. */
  private groupChatView(data: Snapshot): { groupChat?: GroupChatState } {
    if (!isGroupChatSnapshot(data.run.workflowSnapshot)) return {};
    const round = data.groupChatRound;
    const ofRound = round ? data.scheduleRequests.filter(request => request.roundId === round.id) : [];
    const readFailed = !!round && !round.scheduling && ofRound.length > 0 && !ofRound.some(request => request.status === 'completed' || request.status === 'aborted');
    const last = readFailed ? [...ofRound].reverse().find(request => request.status === 'failed' || request.status === 'invalid') : undefined;
    const readFailure = last ? scheduleReadFailure(last.status, last.outputText) : undefined;
    if (!round) return { groupChat: { scheduleRequestIds: data.scheduleRequests.map(request => request.requestId), ...(data.blindBatches.length ? { blindBatches: data.blindBatches } : {}) } };
    const firstCompleted = ofRound.find(request => request.status === 'completed');
    const roster = (data.run.membersSnapshot ?? []).map(({ agentId, displayName }) => ({ agentId, displayName }));
    const reading = firstCompleted ? parseScheduleOutput(firstCompleted.outputText, roster) : undefined;
    const activeSpeakers = round.speakers.filter(speaker => speaker.state !== 'dropped');
    const solo = activeSpeakers.length === 1 ? activeSpeakers[0]! : undefined;
    const roundText = (round.messageId ? data.messages.find(message => message.id === round.messageId)?.content : data.run.task) ?? '';
    const mode: GroupChatRoundMode =
      solo && (reading?.mode === 'decision' || (solo.source === 'mention' && solo.intent === 'propose_merge' && isDecisionRequest(solo.assignment ?? roundText)))
        ? 'decision'
        : reading?.mode === 'task'
          || (round.speakers.some(speaker => speaker.intent === 'claim' || speaker.intent === 'report' || speaker.intent === 'challenge' || speaker.intent === 'propose_merge')
            && (activeSpeakers.length >= 2 || round.scheduleMore))
        ? 'task'
        : reading?.mode === 'opinion' || (round.classification !== 'gather' && activeSpeakers.length >= 2 && activeSpeakers.every(speaker => speaker.intent === 'reply'))
        ? 'opinion'
        : 'direct';
    const steps = [...round.speakers].sort((a, b) => a.position - b.position).slice(0, 64).map(speaker => ({
      position: speaker.position,
      agentId: speaker.agentId,
      intent: speaker.intent,
      length: speaker.length,
      source: speaker.source,
      ...(speaker.assignment ? { assignment: speaker.assignment.slice(0, 2000) } : {}),
      state: speaker.state,
      ...(speaker.turnId ? { turnId: speaker.turnId } : {}),
    }));
    return {
      groupChat: {
        scheduleRequestIds: data.scheduleRequests.map(request => request.requestId),
        ...(data.blindBatches.length ? { blindBatches: data.blindBatches } : {}),
        round: {
          roundId: round.id,
          classification: round.classification,
          state: round.state,
          mode,
          ...(reading?.topic ? { topic: reading.topic } : {}),
          turnsUsed: round.speakers.filter(speaker => speaker.state === 'started').length,
          scheduleCalls: round.scheduleCalls,
          scheduling: round.scheduling,
          spoke: [...new Set(round.speakers.filter(speaker => speaker.state === 'started').map(speaker => speaker.agentId))],
          readFailed,
          ...(readFailure ? { readFailure } : {}),
          queue: round.speakers.filter(speaker => speaker.state === 'queued').map(({ agentId, intent, length, source }) => ({ agentId, intent, length, source })),
          steps,
        },
      },
    };
  }

  private versionView(data: Snapshot): MessageVersion[] {
    const affected = affectedVersions(data.messages, data.versions);
    return data.versions.map(version => {
      const message = data.messages.find(item => item.id === version.messageId)!;
      const attempt = data.attempts.find(item => item.messageId === version.messageId);
      const author = message.senderType === 'agent' ? 'agent' as const : message.senderType === 'system' ? 'summary' as const : 'host' as const;
      return {
        messageId: version.messageId,
        slotId: version.slotId,
        author,
        versionNumber: version.versionNumber,
        origin: version.origin,
        active: version.active,
        affectedBy: affected.get(version.messageId) ?? [],
        ...(version.turnId ? { turnId: version.turnId } : {}),
        ...(version.parentMessageId ? { parentMessageId: version.parentMessageId } : {}),
        ...(attempt ? { requestId: attempt.requestId } : {}),
        ...(version.actionId ? { actionId: version.actionId } : {}),
      };
    });
  }

  /** R13B: summaries with the numbers they cover, as the timeline shows them. */
  private summaryView(data: Snapshot): ContextSummary[] {
    const slots = publicSlots(data);
    return data.summaries.map(record => {
      const range = summaryRange(record, slots) ?? { firstNumber: 1, lastNumber: record.covered.length };
      const active = data.versions.find(version => version.slotId === record.id && version.active);
      const revised = active ? revisedCoveredSlots(data, record.covered, active.messageId).map(slot => slot.slotId) : [];
      return {
        summaryId: record.id,
        slotId: record.id,
        agentId: record.agentId,
        coveredSlotIds: record.covered,
        ...range,
        ...(revised.length ? { revisedSlotIds: revised } : {}),
        ...(record.basedOnSummaryId ? { basedOnSummaryId: record.basedOnSummaryId } : {}),
        requests: record.requests.map(request => ({
          requestId: request.requestId,
          messageId: request.messageId,
          status: request.status,
          ...(request.finishReason ? { finishReason: request.finishReason } : {}),
          ...(request.errorCode ? { errorCode: request.errorCode } : {}),
          createdAt: request.createdAt,
        })),
        confirmedMessageIds: record.confirmedMessageIds,
        ...(record.revokedMessageIds.length ? { revokedMessageIds: record.revokedMessageIds } : {}),
        createdAt: record.createdAt,
      };
    });
  }

  /**
   * R13B: how full the next request would be, for the fullest member. Recomputed only when the effective history,
   * the confirmed summaries or the next position change, never per streamed token.
   */
  private pressureView(data: Snapshot): { contextPressure?: ContextPressure } {
    const { run } = data;
    const members = run.membersSnapshot;
    if (!members?.length || run.nextTurnIndex === null || run.task === null) return {};
    let memories: ReturnType<MemoryReader> = [];
    try { memories = this.runtime.readMemories(run.roomId); } catch { memories = []; }
    const key = JSON.stringify([
      data.versions.filter(version => version.active).map(version => version.messageId),
      data.messages.filter(message => message.status === 'completed').length,
      data.summaries.map(summary => summary.confirmedMessageIds),
      data.instructions.length,
      run.nextTurnIndex,
      run.outputTokenLimit,
      memories,
      data.taskDocuments?.map(doc => doc.id) ?? [],
      data.projectDocuments?.map(doc => doc.id) ?? [],
      data.messages.map(message => message.documents?.map(doc => doc.id) ?? []),
    ]);
    const cached = this.runtime.pressureCache.get(run.id);
    if (cached?.key === key) return cached.value ? { contextPressure: cached.value } : {};
    const documentContents = this.runtime.loadDocumentContents(data);
    let fullest: ContextPressure | undefined;
    const ratio = (pressure: ContextPressure) => (pressure.level === 'over' ? Number.POSITIVE_INFINITY : pressure.usedTokens / Math.max(1, pressure.inputBudgetTokens));
    for (const member of members) {
      try {
        const pressure = measureContext(run, member, data, this.runtime.modelBudget(member), () => memories, this.runtime.readArtifacts, documentContents);
        if (pressure && (!fullest || ratio(pressure) > ratio(fullest))) fullest = pressure;
      } catch { /* A member whose model cannot be measured now gives no hint. */ }
    }
    if (this.runtime.pressureCache.size > 64) this.runtime.pressureCache.delete(this.runtime.pressureCache.keys().next().value!);
    this.runtime.pressureCache.set(run.id, { key, value: fullest });
    return fullest ? { contextPressure: fullest } : {};
  }

  private hostView(data: Snapshot): HostState {
    const pending = data.hostActions.find(action => action.kind === 'setOverride' && action.status === 'pending');
    const latest = new Map<string, Snapshot['instructions'][number]>();
    for (const revision of data.instructions) latest.set(revision.instructionId, revision);
    const job = this.runtime.contexts.get(data.run.id)?.job?.requestId;
    const generation = job ? data.attempts.find(attempt => attempt.requestId === job) : undefined;
    return {
      ...(pending ? { override: { actionId: pending.id, agentId: pending.agentId!, status: 'pending' as const, createdAt: pending.createdAt } } : {}),
      instructions: [...latest.values()].slice(-64).map(revision => ({
        instructionId: revision.instructionId,
        revisionId: revision.id,
        revision: revision.revision,
        content: revision.content ?? '',
        status: revision.content === null ? 'cleared' as const : 'active' as const,
        updatedAt: revision.createdAt,
      })),
      actions: data.hostActions.slice(-200).map(action => ({
        actionId: action.id,
        kind: action.kind as HostCommandKind,
        status: action.status as HostState['actions'][number]['status'],
        createdAt: action.createdAt,
        ...(action.agentId ? { agentId: action.agentId } : {}),
        ...(action.messageId ? { messageId: action.messageId } : {}),
        ...(action.resultMessageId ? { resultMessageId: action.resultMessageId } : {}),
        ...(action.instructionId ? { instructionId: action.instructionId } : {}),
        ...(action.turnId ? { turnId: action.turnId } : {}),
      })),
      ...(generation ? { generation: { requestId: generation.requestId, messageId: generation.messageId, turnId: generation.turnId } } : {}),
    };
  }

  private workflowProgress(data: Snapshot): RunSnapshot['workflow'] {
    const { run, turns, attempts } = data;
    let plan: WorkflowSnapshot | undefined;
    try { plan = this.runtime.workflow.workflowPlan(run); } catch { return; }
    if (!plan) return;
    void attempts;
    const ordered = [...turns].sort((a, b) => a.turnIndex - b.turnIndex);
    const planTurns = planTurnsOf(ordered);
    if (run.nextTurnIndex !== ordered.length || ordered.some((turn, index) => turn.turnIndex !== index)
      || planTurns.some((turn, index) => turn.agentId !== plan!.steps[index]?.agentId)) return;
    // Host-directed Turns are inserted between steps: they never count as plan progress.
    let completedTurns = 0;
    let settled = true;
    for (const turn of ordered) {
      if (!turnSettled(data, turn)) { settled = false; break; }
      if (turn.overrideActionId === undefined) completedTurns++;
    }
    const context = this.runtime.contexts.get(run.id);
    const elapsedMs = context?.executing ? this.runtime.elapsed(context) : run.elapsedExecutionMs ?? 0;
    // D110: only plan Turns count toward the turn limit; D111: a continued Run's duration counts from its continuation.
    const limitReason = completedTurns < plan.steps.length
      ? (elapsedMs >= this.runtime.durationLimit(data)
        ? 'max_duration'
        : planTurns.length >= Math.min(run.maxTurns, plan.config.limits.maxTurns) ? 'max_turns' : undefined)
      : undefined;
    const nextStep = !limitReason && settled && completedTurns === planTurns.length ? plan.steps[completedTurns] : undefined;
    const currentStage = (planTurns.length > completedTurns ? plan.steps[planTurns.length - 1] : nextStep ?? plan.steps.at(-1))?.stageId;
    return {
      templateId: plan.config.templateId,
      completedTurns,
      totalTurns: plan.steps.length,
      elapsedMs,
      currentStage,
      nextStep,
      limitReason,
      stages: plan.config.stages.filter(stage => plan!.steps.some(step => step.stageId === stage.id)).map(stage => {
        const steps = plan!.steps.filter(step => step.stageId === stage.id);
        const completed = steps.filter(step => step.index < completedTurns).length;
        const started = steps.some(step => step.index < planTurns.length);
        const status = completed === steps.length ? 'completed' as const : started || stage.id === currentStage && (run.status === 'running' || run.status === 'pausing') ? 'running' as const : 'pending' as const;
        return { id: stage.id, kind: stage.kind, status, completedTurns: completed, totalTurns: steps.length };
      }),
    };
  }
}
