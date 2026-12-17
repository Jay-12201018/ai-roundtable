import type {
  InterruptedRunDecision,
  RunEvent,
  RunSnapshot,
  RunSubscription,
} from '../types/run';

export type StartRunInput = import('zod').infer<typeof import('../schemas/run').startRunInputSchema>;
export type RenameRunInput = import('zod').infer<typeof import('../schemas/run').renameRunInputSchema>;
export type RenameRunResult = import('zod').infer<typeof import('../schemas/run').renameRunResultSchema>;
export type ExportRunMarkdownInput = import('zod').infer<typeof import('../schemas/run').exportRunMarkdownInputSchema>;
export type ExportRunMarkdownResult = import('zod').infer<typeof import('../schemas/run').exportRunMarkdownResultSchema>;
export type ForkRunInput = import('zod').infer<typeof import('../schemas/run').forkRunInputSchema>;
export type ForkRunResult = import('zod').infer<typeof import('../schemas/run').forkRunResultSchema>;
export type AnalyzeBlindBatchInput = import('zod').infer<typeof import('../schemas/run').analyzeBlindBatchInputSchema>;
export type AnalyzeBlindBatchResult = import('zod').infer<typeof import('../schemas/run').analyzeBlindBatchResultSchema>;
export type InspectAttemptInput = import('zod').infer<typeof import('../schemas/run').inspectAttemptInputSchema>;
export type AttemptInspection = import('zod').infer<typeof import('../schemas/run').attemptInspectionSchema>;

export interface RunApiContract {
  previewWorkflow(input: import('../schemas/workflow').WorkflowPreviewInput): Promise<import('../schemas/workflow').WorkflowPreview>;
  getSnapshot(runId: string): Promise<RunSnapshot>;
  subscribe(runId: string, cursor: number): Promise<RunSubscription>;
  start(input: StartRunInput): Promise<RunSnapshot>;
  /** D180: host renames a discussion title in place. Optional on contract for test fixtures; Preload always provides it. */
  rename?(input: RenameRunInput): Promise<RenameRunResult>;
  /** D183: export a whole discussion as Markdown to clipboard or a Main-owned save dialog. */
  exportMarkdown?(input: ExportRunMarkdownInput): Promise<ExportRunMarkdownResult>;
  /** D185: fork a new discussion from any completed message without modifying the original history. */
  fork?(input: ForkRunInput): Promise<ForkRunResult>;
  /** D186: explicitly synthesize consensus & divergences for one completed parallel blind-answer batch. */
  analyzeBlindBatch?(input: AnalyzeBlindBatchInput): Promise<AnalyzeBlindBatchResult>;
  /** D192: on-demand read-only context & prompt-cache inspection for one persisted Attempt. */
  inspectAttempt?(input: InspectAttemptInput): Promise<AttemptInspection>;
  pause(runId: string): Promise<void>;
  stop(runId: string): Promise<void>;
  step(runId: string): Promise<void>;
  resumeRun(runId: string): Promise<void>;
  retryTurn(runId: string, turnId: string): Promise<void>;
  continueMessage(runId: string, messageId: string): Promise<void>;
  recoverInterruptedRun(runId: string, decision: InterruptedRunDecision): Promise<void>;
  /** D111: who would answer a continuation of a finished discussion; sends nothing. */
  previewContinuation(input: import('../schemas/continuation').ContinuationPreviewInput): Promise<import('../schemas/continuation').ContinuationPreview>;
  /** D111: continue a finished discussion in the same Run; idempotent per clientRequestId. */
  continueDiscussion(input: import('../schemas/continuation').ContinueDiscussionInput): Promise<import('../schemas/continuation').ContinueDiscussionResult>;
  onEvent(listener: (event: RunEvent) => void): () => void;
}
