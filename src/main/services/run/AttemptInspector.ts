import { ContractError } from '../../../shared/contracts/errors';
import type { AttemptInspection, InspectAttemptInput } from '../../../shared/contracts/run';
import { estimateDocumentTokens } from '../../../shared/schemas/document';
import { inputError } from '../../../shared/schemas/error';
import type { MessageCursor } from '../../../shared/schemas/persistence';
import { IMAGE_INPUT_TOKENS, messageImagesOf, messageTextOf } from '../../../shared/schemas/provider';
import { attemptInspectionSchema, inspectAttemptInputSchema } from '../../../shared/schemas/run';
import { countModelTokens } from '../../context/buildPublicContext';
import { mockModelBudget } from '../../providers/mock/tokenBudget';
import type { RunRuntime } from './RunRuntime';

const DOCUMENT_QUOTE_MARKER_PATTERN = /(?:^|\n)(?:【附件文档：|【项目参考文档|【项目说明|【项目成果)/u;
const QUOTED_LINE_PATTERN = /(?:^|\n)> /u;

function hasDocumentSafeQuote(text: string): boolean {
  return DOCUMENT_QUOTE_MARKER_PATTERN.test(text) && QUOTED_LINE_PATTERN.test(text);
}

/** D192: assembles read-only sent-context & prompt-cache inspection for one persisted Attempt without exposing secrets or raw image bytes. */
export class AttemptInspector {
  constructor(private readonly runtime: RunRuntime) {}

  inspectAttempt(rawInput: InspectAttemptInput): AttemptInspection {
    const parsed = inspectAttemptInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ContractError('invalid_input', inputError(parsed.error).field);
    }
    const { runId, requestId } = parsed.data;

    return this.runtime.database.transaction(() => {
      const run = this.runtime.database.getRun(runId);
      const attempt = this.runtime.database.getAttempt(requestId);
      if (!run || !attempt || attempt.runId !== runId) {
        throw new ContractError('not_found');
      }

      const turn = this.runtime.database.getTurn(attempt.turnId);
      const message = this.runtime.database.getMessage(attempt.messageId);
      const usage = this.runtime.database.getUsage(requestId);
      const blindBatches = this.runtime.database.listBlindBatches(runId);
      const runReasoningMessageCount = this.countRunReasoningMessages(runId);

      const agentId = turn?.agentId ?? usage?.agentId;
      const member = agentId ? run.membersSnapshot?.find(item => item.agentId === agentId) : undefined;
      const rawAgentName = (member?.displayName ?? message?.senderName ?? '').trim();
      const agentName = rawAgentName ? rawAgentName.slice(0, 200) : undefined;
      const providerId = usage?.providerId ?? member?.providerId ?? undefined;
      const modelId = attempt.inputSnapshot?.modelId ?? usage?.modelId ?? member?.modelId ?? 'mock';
      const createdAt = attempt.createdAt ?? attempt.startedAt ?? attempt.updatedAt ?? run.createdAt;
      const finishReason = attempt.finishReason ?? undefined;
      const cacheHitRate = usage?.state === 'reported'
        && typeof usage.cacheHitTokens === 'number'
        && typeof usage.inputTokens === 'number'
        && usage.inputTokens > 0
        ? Math.min(1, Math.max(0, usage.cacheHitTokens / usage.inputTokens))
        : undefined;

      const base = {
        runId: run.id,
        requestId: attempt.requestId,
        turnId: attempt.turnId,
        messageId: attempt.messageId,
        ...(agentId ? { agentId } : {}),
        ...(agentName ? { agentName } : {}),
        ...(providerId ? { providerId } : {}),
        modelId,
        status: attempt.status,
        ...(finishReason ? { finishReason } : {}),
        ...(attempt.inputSnapshot?.reasoningEffort !== undefined ? { reasoningEffort: attempt.inputSnapshot.reasoningEffort } : {}),
        ...(attempt.inputSnapshot?.fastReply !== undefined ? { fastReply: attempt.inputSnapshot.fastReply } : {}),
        ...(attempt.inputSnapshot?.outputTokenLimit !== undefined ? { outputTokenLimit: attempt.inputSnapshot.outputTokenLimit } : {}),
        createdAt,
        ...(usage ? { usage } : {}),
        ...(cacheHitRate !== undefined ? { cacheHitRate } : {}),
      };

      if (attempt.inputSnapshot === null) {
        return attemptInspectionSchema.parse({
          ...base,
          available: false,
          unavailableReason: '该历史请求未保存发送上下文快照',
          messages: [],
        });
      }

      const budget = member
        ? (() => {
            try {
              return this.runtime.modelBudget(member);
            } catch {
              return undefined;
            }
          })()
        : (modelId === 'mock' ? mockModelBudget : undefined);
      const counter = budget?.counter?.modelId === modelId ? budget.counter : undefined;
      const requestFramingBaseline = counter ? (countModelTokens([], modelId, counter) ?? 0) : 0;

      let inStaticPrefix = true;
      let staticPrefixCount = 0;
      let staticPrefixChars = 0;
      let staticPrefixEstimatedTokens = 0;
      let dynamicMessageCount = 0;
      let dynamicChars = 0;
      let dynamicEstimatedTokens = 0;
      let documentSafeQuoted = false;

      const messages = attempt.inputSnapshot.messages.map((rawMessage, index) => {
        if (inStaticPrefix && rawMessage.role !== 'system') {
          inStaticPrefix = false;
        }
        const section = inStaticPrefix ? ('static_prefix' as const) : ('dynamic_history' as const);
        const text = messageTextOf(rawMessage.content);
        const charCount = text.length;
        const imageCount = messageImagesOf(rawMessage.content).length;
        const rawTextTokens = charCount > 0
          ? countModelTokens([{ role: rawMessage.role, content: text }], modelId, counter)
          : 0;
        const textTokens = charCount === 0
          ? 0
          : rawTextTokens !== undefined
            ? Math.max(1, rawTextTokens - (rawTextTokens > requestFramingBaseline ? requestFramingBaseline : 0))
            : estimateDocumentTokens(text);
        const estimatedTokens = textTokens + IMAGE_INPUT_TOKENS * imageCount;
        const hasQuotedDocument = hasDocumentSafeQuote(text);
        if (hasQuotedDocument) documentSafeQuoted = true;

        if (section === 'static_prefix') {
          staticPrefixCount += 1;
          staticPrefixChars += charCount;
          staticPrefixEstimatedTokens += estimatedTokens;
        } else {
          dynamicMessageCount += 1;
          dynamicChars += charCount;
          dynamicEstimatedTokens += estimatedTokens;
        }

        return {
          index,
          role: rawMessage.role,
          section,
          text,
          charCount,
          estimatedTokens,
          imageCount,
          hasQuotedDocument,
        };
      });

      const blindIsolated = blindBatches.some(batch => batch.turnIds.includes(attempt.turnId));

      return attemptInspectionSchema.parse({
        ...base,
        available: true,
        guards: {
          staticPrefixCount,
          staticPrefixChars,
          staticPrefixEstimatedTokens,
          dynamicMessageCount,
          dynamicChars,
          dynamicEstimatedTokens,
          reasoningStripped: true as const,
          runReasoningMessageCount,
          documentSafeQuoted,
          blindIsolated,
        },
        messages,
      });
    });
  }

  private countRunReasoningMessages(runId: string): number {
    let count = 0;
    let after: MessageCursor | undefined;
    while (true) {
      const page = this.runtime.database.listRunMessages(runId, { ...(after ? { after } : {}), limit: 500 });
      for (const item of page.messages) {
        if (item.reasoning?.trim()) count += 1;
      }
      if (!page.hasMore) break;
      after = page.nextCursor;
    }
    return count;
  }
}
