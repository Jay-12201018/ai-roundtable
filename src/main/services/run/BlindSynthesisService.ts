import { randomUUID } from 'node:crypto';
import { ContractError, toPublicError } from '../../../shared/contracts/errors';
import type { AnalyzeBlindBatchInput, AnalyzeBlindBatchResult } from '../../../shared/contracts/run';
import { analyzeBlindBatchInputSchema, analyzeBlindBatchResultSchema } from '../../../shared/schemas/run';
import { failedBeforeWriting, inputError, type ErrorCode } from '../../../shared/schemas/error';
import type { BlindBatch } from '../../../shared/schemas/groupChat';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import { normalizedChunkSchema, streamChatInputSchema } from '../../../shared/schemas/provider';
import { countModelTokens } from '../../context/buildPublicContext';
import type { Database, RunRecord } from '../../database/Database';
import { buildBlindSynthesisMessages, parseBlindSynthesisOutput, synthesizeDeterministicBlindAnalysis, type BlindSynthesisEntry } from '../../groupChat/blindSynthesis';
import type { StreamChatInput } from '../../providers/types';
import type { GroupChatRoundHelpers } from './GroupChatRoundHelpers';
import type { RunRuntime } from './RunRuntime';
import { activeMessageOf, summarizerPattern, type BlindSynthesisTarget, type Snapshot } from './types';

/** Synthesizes consensus and divergences across completed parallel blind-answer batches. */
export class BlindSynthesisService {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly roundHelpers: GroupChatRoundHelpers,
  ) {}

  /** D186: explicitly synthesize consensus & divergences for one completed parallel blind-answer batch. */
  async analyzeBlindBatch(rawInput: AnalyzeBlindBatchInput): Promise<AnalyzeBlindBatchResult> {
    const parsed = analyzeBlindBatchInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ContractError('invalid_input', inputError(parsed.error).field);
    const { runId, batchId } = parsed.data;
    if (this.runtime.shuttingDown) throw new ContractError('invalid_state');

    const setup = this.runtime.database.transaction(() => {
      const run = this.runtime.requireRun(runId);
      if (!this.roundHelpers.isGroupChat(run)) throw new ContractError('invalid_state');
      const snapshot = this.runtime.database.readRunSnapshot(runId);
      const batch = snapshot.blindBatches.find(item => item.batchId === batchId);
      if (!batch) {
        throw new ContractError('not_found');
      }
      if (batch.status !== 'completed') throw new ContractError('invalid_state');
      if (batch.analysisStatus === 'generating') throw new ContractError('invalid_state');

      const entries: BlindSynthesisEntry[] = [];
      for (const turnId of batch.turnIds) {
        const turn = snapshot.turns.find(item => item.id === turnId);
        const message = turn ? activeMessageOf(snapshot, turnId) : undefined;
        const member = turn ? run.membersSnapshot?.find(item => item.agentId === turn.agentId) : undefined;
        if (turn?.status === 'completed' && message && (message.status ?? 'completed') === 'completed' && message.content.trim()) {
          entries.push({
            speaker: member?.displayName ?? message.senderName,
            ...(member?.roleTemplateId ? { role: member.roleTemplateId } : {}),
            content: message.content,
          });
        }
      }
      if (entries.length < 2) throw new ContractError('invalid_state');

      const question = this.blindBatchQuestion(snapshot, batch);
      const topic = this.roundHelpers.roundReading({ members: run.membersSnapshot ?? [] }, { id: batch.roundId })?.topic;
      const roundState = this.roundHelpers.groupChatRoundEventState(runId, batch.roundId);
      this.runtime.database.setBlindBatchAnalysis(batchId, { status: 'generating', error: null });
      this.runtime.appendEvent(runId, 'group_chat_updated', { roundId: batch.roundId, state: roundState, batchId });
      return { run, batch, entries, question, topic };
    });

    const { run, batch, entries, question, topic } = setup;
    const roundState = () => this.roundHelpers.groupChatRoundEventState(runId, batch.roundId);

    const recordFailure = (errorMessage: string, requestId?: string | null): AnalyzeBlindBatchResult => {
      const updated = this.runtime.database.transaction(() => {
        const saved = this.runtime.database.setBlindBatchAnalysis(batchId, {
          status: 'failed',
          ...(requestId !== undefined ? { requestId } : {}),
          error: errorMessage,
        });
        this.runtime.appendEvent(runId, 'group_chat_updated', { roundId: batch.roundId, state: roundState(), batchId });
        return saved;
      });
      return analyzeBlindBatchResultSchema.parse({ runId, batch: updated });
    };

    try {
      const targets = this.blindSynthesisTargets(run, batch);
      if (!targets.length) {
        const analysis = synthesizeDeterministicBlindAnalysis({ question, topic, entries });
        const updated = this.runtime.database.transaction(() => {
          const saved = this.runtime.database.setBlindBatchAnalysis(batchId, {
            status: 'completed',
            requestId: null,
            analysis,
            error: null,
          });
          this.runtime.appendEvent(runId, 'group_chat_updated', { roundId: batch.roundId, state: roundState(), batchId });
          return saved;
        });
        return analyzeBlindBatchResultSchema.parse({ runId, batch: updated });
      }

      const messages = buildBlindSynthesisMessages({ question, topic, entries });
      let lastRequestId: string | undefined;
      let lastErrorMessage = '共识与分歧提炼失败，请点击「重新提炼」重试';

      for (const target of targets.slice(0, 2)) {
        const result = await this.executeBlindSynthesisRequest(run, batch, target, entries, messages);
        lastRequestId = result.requestId ?? lastRequestId;
        if (result.analysis) {
          const updated = this.runtime.database.transaction(() => {
            const saved = this.runtime.database.setBlindBatchAnalysis(batchId, {
              status: 'completed',
              requestId: result.requestId ?? null,
              analysis: result.analysis,
              error: null,
            });
            this.runtime.appendEvent(runId, 'group_chat_updated', { roundId: batch.roundId, state: roundState(), batchId });
            return saved;
          });
          return analyzeBlindBatchResultSchema.parse({ runId, batch: updated });
        }
        lastErrorMessage = result.errorMessage ?? lastErrorMessage;
        if (!result.refused || this.runtime.shuttingDown) break;
      }

      return recordFailure(lastErrorMessage, lastRequestId);
    } catch (error) {
      const pub = toPublicError(error);
      return recordFailure(this.blindSynthesisFailureMessage(pub.code));
    }
  }

  private blindBatchQuestion(snapshot: Snapshot, batch: BlindBatch): string {
    const firstTurnId = batch.turnIds[0];
    const firstMsgIndex = firstTurnId ? snapshot.messages.findIndex(message => message.turnId === firstTurnId) : -1;
    const preceding = firstMsgIndex > 0 ? snapshot.messages.slice(0, firstMsgIndex) : snapshot.messages;
    return [...preceding].reverse().find(message => message.senderType === 'user')?.content ?? snapshot.run.task ?? '';
  }

  private blindSynthesisFailureMessage(code: ErrorCode): string {
    switch (code) {
      case 'timeout': return '提炼请求超时，请点击「重新提炼」重试';
      case 'rate_limited': return '服务商限流（请求过于频繁），请稍后重新提炼';
      case 'authentication_failed':
      case 'forbidden': return '模型服务鉴权失败，请检查模型配置后重新提炼';
      case 'network_error':
      case 'target_rejected': return '网络连接异常，未能完成分歧提炼，请重试';
      case 'invalid_input': return '本轮盲答内容过长超出模型上下文，暂无法一次提炼';
      case 'cancelled': return '分歧提炼已取消，可点击「重新提炼」再次生成';
      default: return '未能从模型结果解析出结构化共识与分歧，请点击「重新提炼」重试';
    }
  }

  private blindSynthesisTargets(run: RunRecord, batch: BlindBatch): BlindSynthesisTarget[] {
    if (!this.runtime.registry) return [];
    const members = [...(run.membersSnapshot ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
    const realMembers = members.filter(member => member.providerId && member.modelId && this.runtime.database.getProviderConfiguration(member.providerId)?.kind !== 'mock');
    if (!realMembers.length) return [];

    const turns = this.runtime.database.listTurns(run.id);
    const batchAgentIds = new Set(
      batch.turnIds.map(id => turns.find(turn => turn.id === id)?.agentId).filter((id): id is string => Boolean(id)),
    );
    const connected = new Set(
      this.runtime.database.listProviderSummaries()
        .filter(provider => provider.enabled && provider.configurationValid && provider.hasStoredKey && provider.kind !== 'mock')
        .map(provider => provider.id),
    );
    const candidates: BlindSynthesisTarget[] = [];
    const seen = new Set<string>();
    const addCandidate = (providerId: string, modelId: string, member: MemberSnapshot) => {
      const key = `${providerId}:${modelId}`;
      if (seen.has(key) || !connected.has(providerId)) return;
      try {
        this.runtime.registry!.assertSelection(providerId, modelId);
        seen.add(key);
        candidates.push({ providerId, modelId, agentId: member.agentId, member });
      } catch {
        // Skip unselectable candidate models.
      }
    };

    // Prefer participants of this blind batch (e.g. summarizer first, then roster order), then fallback scheduleCandidates.
    const prioritizedMembers = [
      ...realMembers.filter(m => batchAgentIds.has(m.agentId) && summarizerPattern.test(`${m.roleTemplateId} ${m.displayName}`)),
      ...realMembers.filter(m => batchAgentIds.has(m.agentId)),
      ...realMembers,
    ];
    for (const member of prioritizedMembers) {
      addCandidate(member.providerId!, member.modelId!, member);
    }
    for (const candidate of this.runtime.registry.scheduleCandidates(realMembers)) {
      const owner = realMembers.find(m => m.providerId === candidate.providerId) ?? realMembers[0]!;
      addCandidate(candidate.providerId, candidate.modelId, owner);
    }

    const refused = (item: { providerId: string; modelId: string }) => this.runtime.database.scheduleModelRefused(item.providerId, item.modelId);
    return [...candidates.filter(item => !refused(item)), ...candidates.filter(refused)];
  }

  private async executeBlindSynthesisRequest(
    run: RunRecord,
    batch: BlindBatch,
    target: BlindSynthesisTarget,
    entries: readonly BlindSynthesisEntry[],
    messages: StreamChatInput['messages'],
  ): Promise<{ requestId?: string; analysis?: BlindBatch['analysis']; refused: boolean; errorMessage?: string }> {
    const budget = this.runtime.modelBudget(target.member);
    if (!budget) return { refused: true, errorMessage: '当前模型暂不支持提炼请求，请检查模型设置' };
    const inputCount = countModelTokens(messages, target.modelId, budget.counter);
    if (inputCount === undefined) return { refused: true, errorMessage: '无法估算输入长度，请更换可用模型重试' };
    const memberMax = Math.min(run.outputTokenLimit, budget.maxOutputTokens ?? run.outputTokenLimit);
    const availableOutput = Math.min(4096, memberMax, budget.contextWindowTokens - inputCount);
    if (availableOutput < 256) {
      return { refused: false, errorMessage: '本轮盲答内容过长超出模型上下文，暂无法一次提炼' };
    }

    const requestId = randomUUID();
    const input = streamChatInputSchema.parse({
      requestId,
      modelId: target.modelId,
      outputTokenLimit: availableOutput,
      agentRole: 'group-chat-blind-synthesis',
      fastReply: true,
      messages,
    });
    try {
      this.runtime.registry!.checkGeneration(target.providerId, input);
    } catch {
      return { refused: true, errorMessage: '模型不支持当前提炼请求参数，请更换模型重试' };
    }

    this.runtime.database.transaction(() => {
      this.runtime.database.insertScheduleRequest({
        requestId,
        runId: run.id,
        roundId: batch.roundId,
        agentId: target.agentId,
        providerId: target.providerId,
        modelId: target.modelId,
        inputSnapshot: input,
      });
      this.runtime.database.openUsage({
        requestId,
        runId: run.id,
        agentId: target.agentId,
        providerId: target.providerId,
        modelId: target.modelId,
        kind: 'schedule',
      });
    });

    const controller = new AbortController();
    this.runtime.analysisControllers.add(controller);
    const timer = setTimeout(() => controller.abort(new ContractError('timeout')), this.runtime.getBlindSynthesisTimeoutMs());
    let text = '';
    let iterator: AsyncIterator<unknown> | undefined;
    let drained = false;
    let finishReason: 'stop' | 'length' | 'content_filter' | undefined;
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    let cacheHit: number | undefined;
    let dispatched = false;

    const closeUsageAndRequest = (status: Parameters<Database['finishScheduleRequest']>[1], failure?: string) => {
      this.runtime.database.transaction(() => {
        this.runtime.database.finishScheduleRequest(requestId, status, status === 'failed' && failure ? `[error:${failure}]` : text);
        this.runtime.closeRequestUsage(requestId, finishReason, usage, cacheHit, dispatched);
      });
    };

    try {
      const provider = this.runtime.registry!.getAdapter(target.providerId, target.modelId, () => { dispatched = true; });
      iterator = provider.streamChat({ ...input, signal: controller.signal })[Symbol.asyncIterator]();
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
        if (controller.signal.aborted) reject(controller.signal.reason);
      });
      aborted.catch(() => {});
      let started = false;
      while (true) {
        const next = await Promise.race([iterator.next(), aborted]);
        if (next.done) { drained = true; break; }
        const parsed = normalizedChunkSchema.safeParse(next.value);
        if (!parsed.success || parsed.data.requestId !== requestId || finishReason) throw new ContractError('invalid_response');
        const chunk = parsed.data;
        if (chunk.type === 'error') throw new ContractError(chunk.error.code, undefined, chunk.error.upstream, chunk.error.phase);
        if (chunk.type === 'start') { started = true; continue; }
        if (!started) throw new ContractError('invalid_response');
        if (chunk.type === 'finish') finishReason = chunk.reason;
        else if (chunk.type === 'text_delta') text += chunk.text;
        else if (chunk.type === 'usage') { usage = { inputTokens: chunk.inputTokens, outputTokens: chunk.outputTokens }; cacheHit = chunk.cacheHitInputTokens; }
      }
      if (!finishReason || finishReason === 'content_filter') throw new ContractError('invalid_response');
      const analysis = parseBlindSynthesisOutput(text, entries.map(entry => entry.speaker));
      closeUsageAndRequest(analysis ? 'completed' : 'invalid');
      if (analysis) return { requestId, analysis, refused: false };
      return {
        requestId,
        refused: false,
        errorMessage: finishReason === 'length'
          ? '提炼输出被单次上限截断，请点击「重新提炼」重试'
          : '未能从模型结果解析出结构化共识与分歧，请点击「重新提炼」重试',
      };
    } catch (error) {
      const failure = toPublicError(error);
      if (failedBeforeWriting(failure.phase)) dispatched = false;
      const isCancelled = this.runtime.shuttingDown || (controller.signal.aborted && toPublicError(controller.signal.reason).code === 'cancelled');
      const isTimeout = controller.signal.aborted && toPublicError(controller.signal.reason).code === 'timeout';
      const code = isTimeout ? 'timeout' : isCancelled ? 'cancelled' : failure.code;
      closeUsageAndRequest(
        isCancelled ? 'aborted' : 'failed',
        [code, failure.phase, failure.upstream?.status, failure.upstream?.code].filter(Boolean).join(':'),
      );
      return {
        requestId,
        refused: !isCancelled && !isTimeout && failure.code !== 'network_error',
        errorMessage: this.blindSynthesisFailureMessage(code),
      };
    } finally {
      clearTimeout(timer);
      this.runtime.analysisControllers.delete(controller);
      if (!drained && iterator?.return) void Promise.resolve().then(() => iterator!.return!()).catch(() => {});
    }
  }
}
