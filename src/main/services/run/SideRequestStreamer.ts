import { ContractError, toPublicError } from '../../../shared/contracts/errors';
import { failedBeforeWriting, type ErrorCode } from '../../../shared/schemas/error';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import { normalizedChunkSchema } from '../../../shared/schemas/provider';
import type { StreamChatInput } from '../../providers/types';
import type { RunRuntime } from './RunRuntime';
import type { RunContext } from './types';

/** Streams Turn-less side requests (summaries and artifacts) and settles usage atomically with request outcomes. */
export class SideRequestStreamer {
  constructor(private readonly runtime: RunRuntime) {}

  /**
   * One Turn-less request (a summary or an artifact): streams it, records text through `hooks`, and closes its usage
   * from evidence in the same transaction as the outcome. A failed or stopped request keeps its partial text.
   */
  async streamSideRequest(
    context: RunContext,
    member: MemberSnapshot,
    request: { requestId: string; input: StreamChatInput; tracked: boolean },
    hooks: {
      text(content: string, delta: string): void;
      completed(content: string, reason: 'stop' | 'length'): void;
      ended(content: string, aborted: boolean, errorCode: ErrorCode): void;
    },
  ): Promise<void> {
    const { requestId, tracked } = request;
    const signal = context.abortController.signal;
    let content = '';
    let iterator: AsyncIterator<unknown> | undefined;
    let drained = false;
    let finishReason: 'stop' | 'length' | 'content_filter' | undefined;
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    let cacheHitInputTokens: number | undefined;
    let dispatched = false;
    const closeUsage = () => {
      if (tracked) this.runtime.closeRequestUsage(requestId, finishReason, usage, cacheHitInputTokens, dispatched);
    };
    try {
      if (this.runtime.deadlineReached(context) || signal.aborted) throw new ContractError(context.timedOut ? 'timeout' : 'cancelled');
      if (this.runtime.contexts.get(context.runId) !== context || context.job?.requestId !== requestId) throw new ContractError('invalid_state');
      const provider = member.providerId && this.runtime.registry
        ? this.runtime.registry.getAdapter(member.providerId, request.input.modelId, () => { dispatched = true; })
        : this.runtime.provider;
      iterator = provider.streamChat({ ...request.input, signal })[Symbol.asyncIterator]();
      let started = false;
      await this.runtime.withAbort(context, async () => {
        while (true) {
          const next = await iterator!.next();
          this.runtime.deadlineReached(context);
          if (signal.aborted) throw new ContractError(context.timedOut ? 'timeout' : 'cancelled');
          if (next.done) { drained = true; break; }
          const parsed = normalizedChunkSchema.safeParse(next.value);
          if (!parsed.success || parsed.data.requestId !== requestId || finishReason) throw new ContractError('invalid_response');
          const chunk = parsed.data;
          if (chunk.type === 'error') throw new ContractError(chunk.error.code, undefined, chunk.error.upstream, chunk.error.phase);
          if (chunk.type === 'start') { if (started) throw new ContractError('invalid_response'); started = true; continue; }
          if (!started) throw new ContractError('invalid_response');
          if (chunk.type === 'finish') { finishReason = chunk.reason; continue; }
          if (chunk.type === 'text_delta') {
            content += chunk.text;
            this.runtime.database.transaction(() => {
              hooks.text(content, chunk.text);
              this.runtime.persistElapsed(context);
            });
          } else if (chunk.type === 'usage') {
            usage = { inputTokens: chunk.inputTokens, outputTokens: chunk.outputTokens };
            cacheHitInputTokens = chunk.cacheHitInputTokens;
          }
        }
      });
      if (!finishReason || finishReason === 'content_filter') throw new ContractError('invalid_response');
      const completedReason = finishReason;
      this.runtime.database.transaction(() => {
        hooks.completed(content, completedReason);
        closeUsage();
        this.runtime.persistElapsed(context);
      });
    } catch (error) {
      const { code, phase } = toPublicError(error);
      // D155: it failed before anything was written, so it was never sent, whatever the app tried.
      if (failedBeforeWriting(phase)) dispatched = false;
      // A request's own timeout is a failure of that request; only the discussion's limit (timedOut) stops it from outside.
      const aborted = context.stopRequested || context.timedOut || code === 'cancelled';
      this.runtime.database.transaction(() => {
        // Only the public code is kept: never the response body, headers or anything that could hold a Key.
        hooks.ended(content, aborted, code);
        closeUsage();
        this.runtime.persistElapsed(context);
      });
      throw error;
    } finally {
      if (!drained && iterator?.return) void Promise.resolve().then(() => iterator!.return!()).catch(() => {});
    }
  }
}
