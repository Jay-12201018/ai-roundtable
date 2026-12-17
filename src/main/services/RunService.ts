import type { AnalyzeBlindBatchInput, AnalyzeBlindBatchResult, AttemptInspection, ForkRunInput, ForkRunResult, InspectAttemptInput, RenameRunInput, RenameRunResult, StartRunInput } from '../../shared/contracts/run';
import type { ArtifactCommandResult, ArtifactGenerateInput, ArtifactPreview, ArtifactPreviewInput } from '../../shared/schemas/artifact';
import type { ImageAttachment } from '../../shared/schemas/attachment';
import type { ContinuationPreview, ContinuationPreviewInput, ContinueDiscussionInput, ContinueDiscussionResult } from '../../shared/schemas/continuation';
import type { DocumentAttachment } from '../../shared/schemas/document';
import { GROUP_CHAT_SCHEDULE_TIMEOUT_MS } from '../../shared/schemas/groupChat';
import type { HostCommandKind } from '../../shared/schemas/host';
import type { MemberSnapshot } from '../../shared/schemas/persistence';
import type { ReasoningEffort } from '../../shared/schemas/provider';
import type { SummaryCommandResult, SummaryConfirmInput, SummaryGenerateInput, SummaryPreview, SummaryPreviewInput } from '../../shared/schemas/summary';
import type { InterruptedRunDecision, RunSnapshot, RunSubscription } from '../../shared/types/run';
import type { ArtifactReader, MemoryReader, ModelBudget } from '../context/wirePublicContext';
import type { Database, RunRecord } from '../database/Database';
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import { mockModelBudget } from '../providers/mock/tokenBudget';
import type { ProviderAdapter } from '../providers/types';
import type { WorkflowConfig, WorkflowSnapshot } from '../workflow';
import { ArtifactSideService } from './run/ArtifactSideService';
import { AttemptInspector } from './run/AttemptInspector';
import { BlindBatchExecutor } from './run/BlindBatchExecutor';
import { BlindSynthesisService } from './run/BlindSynthesisService';
import { GroupChatRoundHelpers } from './run/GroupChatRoundHelpers';
import { GroupChatScheduleClient } from './run/GroupChatScheduleClient';
import { GroupChatScheduler } from './run/GroupChatScheduler';
import { RunControlsService } from './run/RunControlsService';
import { RunEvidence } from './run/RunEvidence';
import { RunFinisher } from './run/RunFinisher';
import { RunLifecycleService } from './run/RunLifecycleService';
import { RunLoopService } from './run/RunLoopService';
import { RunRuntime } from './run/RunRuntime';
import { RunSnapshotProjector } from './run/RunSnapshotProjector';
import { RunWorkflow } from './run/RunWorkflow';
import { SideRequestStreamer } from './run/SideRequestStreamer';
import { SummarySideService } from './run/SummarySideService';
import { TurnStreamer } from './run/TurnStreamer';
import type { EventListener, MemoryOrganizerHooks, RunMessagesBuilder } from './run/types';

export type { MemoryOrganizerHooks, RequestPreparation, RunMessagesBuilder } from './run/types';
export { activeMessageOf, turnSettled } from './run/types';

/** Orchestration facade delegating run lifecycle, scheduling, streaming, snapshots, and host controls to focused collaborators. */
export class RunService {
  /** D150: how long a scheduling request may take before the rules take over. */
  scheduleTimeoutMs = GROUP_CHAT_SCHEDULE_TIMEOUT_MS;
  /** D186: how long a blind-batch synthesis request may take before failing cleanly. */
  blindSynthesisTimeoutMs = 45_000;

  private readonly runtime: RunRuntime;
  private readonly roundHelpers: GroupChatRoundHelpers;
  private readonly projector: RunSnapshotProjector;
  private readonly inspector: AttemptInspector;
  private readonly blindSynthesis: BlindSynthesisService;
  private readonly summarySide: SummarySideService;
  private readonly artifactSide: ArtifactSideService;
  private readonly groupChat: GroupChatScheduler;
  private readonly lifecycle: RunLifecycleService;
  private readonly controls: RunControlsService;

  constructor(
    private readonly database: Database,
    private readonly provider: ProviderAdapter,
    private readonly buildMessages: RunMessagesBuilder = (run, _member, _index, preparation) => preparation.repeat?.messages ?? [{ role: 'user', content: run.task! }],
    private readonly registry?: ProviderRegistry,
    /** R13B: a member's context window and token counter, for summary requests and the context-pressure hint. */
    private readonly modelBudget: (member: MemberSnapshot) => ModelBudget | undefined = member => member.modelId === 'mock' ? mockModelBudget : undefined,
    private readonly readMemories: MemoryReader = () => [],
    private readonly readArtifacts: ArtifactReader = () => [],
    private readonly memoryOrganizer?: MemoryOrganizerHooks,
  ) {
    const workflow = new RunWorkflow(this.database, this.registry);
    this.runtime = new RunRuntime(
      this.database,
      this.provider,
      this.buildMessages,
      this.registry,
      this.modelBudget,
      this.readMemories,
      this.readArtifacts,
      this.memoryOrganizer,
      workflow,
      () => this.scheduleTimeoutMs,
      () => this.blindSynthesisTimeoutMs,
    );
    const evidence = new RunEvidence(this.runtime);
    this.roundHelpers = new GroupChatRoundHelpers(this.runtime);
    this.projector = new RunSnapshotProjector(this.runtime);
    this.inspector = new AttemptInspector(this.runtime);
    const finisher = new RunFinisher(this.runtime, this.roundHelpers);
    const sideStreamer = new SideRequestStreamer(this.runtime);
    this.blindSynthesis = new BlindSynthesisService(this.runtime, this.roundHelpers);
    this.summarySide = new SummarySideService(this.runtime, sideStreamer);
    this.artifactSide = new ArtifactSideService(this.runtime, sideStreamer);
    const turnStreamer = new TurnStreamer(this.runtime, evidence, this.roundHelpers);
    const blindBatch = new BlindBatchExecutor(this.runtime, this.roundHelpers, turnStreamer);
    const scheduleClient = new GroupChatScheduleClient(this.runtime, this.roundHelpers);
    this.groupChat = new GroupChatScheduler(this.runtime, this.roundHelpers, finisher, turnStreamer, blindBatch, scheduleClient);
    const runLoop = new RunLoopService(this.runtime, turnStreamer, finisher, this.groupChat);
    this.lifecycle = new RunLifecycleService(this.runtime, this.projector, this.roundHelpers, finisher, this.groupChat, runLoop);
    this.controls = new RunControlsService(this.runtime, evidence, this.roundHelpers, turnStreamer, runLoop);
  }

  createDemoRoom(objective: string): string {
    return this.lifecycle.createDemoRoom(objective);
  }

  /** A bounded configuration preview; this neither acquires a Key nor authorizes generation. */
  previewWorkflow(input: { roomId: string; config: WorkflowConfig }): { previewId: string; snapshot: WorkflowSnapshot } {
    return this.lifecycle.previewWorkflow(input);
  }

  start(input: StartRunInput): Promise<RunSnapshot> {
    return this.lifecycle.start(input);
  }

  waitForIdle(runId: string): Promise<void> {
    return this.lifecycle.waitForIdle(runId);
  }

  getSnapshot(runId: string): RunSnapshot {
    return this.projector.getSnapshot(runId);
  }

  /** D180: host renames a discussion title in place; rejected on archived rooms or unknown runs. */
  renameRun(input: RenameRunInput): RenameRunResult {
    return this.lifecycle.renameRun(input);
  }

  /** D185: fork a new discussion from any completed public message without modifying the original history. */
  forkRun(input: ForkRunInput): ForkRunResult {
    return this.lifecycle.forkRun(input);
  }

  /** D186: explicitly synthesize consensus & divergences for one completed parallel blind-answer batch. */
  analyzeBlindBatch(rawInput: AnalyzeBlindBatchInput): Promise<AnalyzeBlindBatchResult> {
    return this.blindSynthesis.analyzeBlindBatch(rawInput);
  }

  /** D192: on-demand read-only context & prompt-cache inspection for one persisted Attempt. */
  inspectAttempt(input: InspectAttemptInput): AttemptInspection {
    return this.inspector.inspectAttempt(input);
  }

  getMessages(roomId: string) {
    return this.projector.getMessages(roomId);
  }

  subscribe(runId: string, cursor: number): RunSubscription {
    return this.projector.subscribe(runId, cursor);
  }

  onEvent(listener: EventListener): () => void {
    return this.runtime.onEvent(listener);
  }

  hasActiveRuns(): boolean {
    return this.runtime.hasActiveRuns();
  }

  shutdown(): Promise<void> {
    return this.lifecycle.shutdown();
  }

  pause(runId: string): void {
    this.lifecycle.pause(runId);
  }

  stop(runId: string): Promise<void> {
    return this.lifecycle.stop(runId);
  }

  step(runId: string): Promise<void> {
    return this.controls.step(runId);
  }

  resumeRun(runId: string): Promise<void> {
    return this.controls.resumeRun(runId);
  }

  retryTurn(runId: string, turnId: string): Promise<void> {
    return this.controls.retryTurn(runId, turnId);
  }

  continueMessage(runId: string, messageId: string): Promise<void> {
    return this.controls.continueMessage(runId, messageId);
  }

  /** D111: who would answer a continuation of this finished discussion. Sends and records nothing. */
  previewContinuation(input: ContinuationPreviewInput): ContinuationPreview {
    return this.controls.previewContinuation(input);
  }

  /**
   * D111: continue a finished discussion (completed, or stopped with every Turn settled) in the
   * same Run. The host's words become a public interjection, recorded with its continuation and the Run's return to
   * running in one transaction; then the named member answers once, or every available member once in roster order.
   * Repeating a delivery returns the original
   * continuation. Does not wait.
   */
  continueDiscussion(input: ContinueDiscussionInput): ContinueDiscussionResult {
    return this.controls.continueDiscussion(input);
  }

  /** D107: what a summary would cover and who would write it. Sends and records nothing. */
  previewSummary(input: SummaryPreviewInput): SummaryPreview {
    return this.summarySide.previewSummary(input);
  }

  /**
   * D107: generate a summary as an explicit request of one frozen member. A new summary becomes a timeline
   * slot; regenerating an existing one adds a version that becomes effective only when it completes. Does not wait.
   */
  generateSummary(input: SummaryGenerateInput): SummaryCommandResult {
    return this.summarySide.generateSummary(input);
  }

  /** D140: the host stops using the effective version of a summary; later requests go back to the originals. */
  revokeSummary(input: SummaryConfirmInput): SummaryCommandResult {
    return this.summarySide.revokeSummary(input);
  }

  /** D140: the host uses a summary version again. A version that was never used starts being used. */
  confirmSummary(input: SummaryConfirmInput): SummaryCommandResult {
    return this.summarySide.confirmSummary(input);
  }

  /** D120: what an artifact would be based on and who would write it. Sends and records nothing. */
  previewArtifact(input: ArtifactPreviewInput): ArtifactPreview {
    return this.artifactSide.previewArtifact(input);
  }

  /**
   * D120: generate an artifact version as one explicit request of one frozen member. A failed or invalid result is
   * kept as it is and never retried automatically (the provider may have counted it); the host decides.
   */
  generateArtifact(input: ArtifactGenerateInput): ArtifactCommandResult {
    return this.artifactSide.generateArtifact(input);
  }

  /** R14: a trusted artifact change (adopt, edit, export) and its run-level notification, in one transaction. */
  notifyArtifact(runId: string, payload: { artifactId: string; versionId: string; status: 'edited' | 'exported' }): void {
    this.artifactSide.notifyArtifact(runId, payload);
  }

  /** R12: validates a trusted host @Override target against the frozen roster, current config, limits and plan stage. */
  assertOverrideAllowed(runId: string, agentId: string): void {
    this.controls.assertOverrideAllowed(runId, agentId);
  }

  /** R12: a trusted host change and its run-level notification commit atomically. */
  applyHostChange<T extends { actionId: string; kind: HostCommandKind }>(runId: string, work: () => T): T {
    return this.controls.applyHostChange(runId, work);
  }

  isRegenerating(runId: string): boolean {
    return this.runtime.isRegenerating(runId);
  }

  /** True while a request of this Run (a Turn or a version regeneration) is in flight. */
  isExecuting(runId: string): boolean {
    return this.runtime.isExecuting(runId);
  }

  /**
   * R12: regenerate a message as a new version with a new requestId. A failed/aborted/interrupted last Turn
   * reopens like a retry but with a freshly built input; a settled earlier Turn runs a version job that
   * leaves the Run status unchanged and activates the new version only if it completes. Does not wait.
   */
  regenerateMessage(runId: string, messageId: string, actionId: string, mode?: 'continue'): void {
    this.controls.regenerateMessage(runId, messageId, actionId, mode);
  }

  /** R12: abort an in-flight version regeneration; the Run status stays as it was. */
  abortGeneration(runId: string): Promise<void> {
    return this.controls.abortGeneration(runId);
  }

  recoverInterruptedRun(runId: string, decision: InterruptedRunDecision): Promise<void> {
    return this.controls.recoverInterruptedRun(runId, decision);
  }

  /** D182: updates active reasoning effort for an existing Run (e.g. non-group-chat interjections). */
  setRunReasoningEffort(runId: string, reasoningEffort: ReasoningEffort): void {
    this.runtime.setRunReasoningEffort(runId, reasoningEffort);
  }

  /** D149: whether this Run is a group chat, where the host's messages go through `sendGroupChatMessage`. */
  isGroupChat(run: RunRecord): boolean {
    return this.roundHelpers.isGroupChat(run);
  }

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
    return this.groupChat.sendGroupChatMessage(runId, input, record);
  }
}
