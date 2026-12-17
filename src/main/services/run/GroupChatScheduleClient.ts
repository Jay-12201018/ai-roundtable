import { randomUUID } from 'node:crypto';
import { ContractError, toPublicError } from '../../../shared/contracts/errors';
import { classifyHostMessage, parseScheduleOutput, seedOf, type ScheduleOutput } from '../../../shared/groupChat';
import { failedBeforeWriting } from '../../../shared/schemas/error';
import type { DocumentAttachment } from '../../../shared/schemas/document';
import { GROUP_CHAT_SCHEDULE_MAX_TOKENS } from '../../../shared/schemas/groupChat';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import { normalizedChunkSchema, streamChatInputSchema } from '../../../shared/schemas/provider';
import type { Database, GroupChatRound } from '../../database/Database';
import { buildScheduleMessages, type ScheduleDocumentBrief, type ScheduleState } from '../../groupChat/schedulePrompt';
import type { StreamChatInput } from '../../providers/types';
import { sanitizeDiscussionTitle } from '../distillTitle';
import type { GroupChatRoundHelpers } from './GroupChatRoundHelpers';
import type { RunRuntime } from './RunRuntime';
import type { RunContext, ScheduleTarget } from './types';

/** Executes group-chat scheduling model requests and parses structured speaker plans. */
export class GroupChatScheduleClient {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly roundHelpers: GroupChatRoundHelpers,
  ) {}

  /** D160: what the program already knows about this message, told to the scheduling model in the program's own words. */
  scheduleState(context: RunContext, round: GroupChatRound, roster: readonly MemberSnapshot[]): ScheduleState {
    const plain = roster.map(({ agentId, displayName }) => ({ agentId, displayName }));
    const name = (agentId: string) => roster.find(member => member.agentId === agentId)?.displayName;
    const text = this.roundHelpers.roundText(context, round);
    const plan = classifyHostMessage(text, plain, seedOf(round.id), this.roundHelpers.roundHasImages(context, round));
    const mentioned = plan.classification === 'mention' ? plan.speakers.map(speaker => name(speaker.agentId)).filter((value): value is string => !!value) : [];
    const interrupted = (this.runtime.database.interruptedGroupChatRound(context.runId, round.id)?.speakers ?? [])
      .flatMap(speaker => { const value = name(speaker.agentId); return value ? [{ name: value, cutOff: speaker.cutOff }] : []; });
    return { ...(mentioned.length ? { mentioned } : {}), ...(interrupted.length ? { interrupted } : {}) };
  }

  /**
   * D150: one scheduling request. It has no Turn and no message; it has its own record and usage row. Its answer is only ever read by
   * `parseScheduleOutput`. Undefined means no usable answer: the caller falls back to the rules. Interrupted or stopped, it just ends.
   */
  async askSchedule(
    context: RunContext,
    round: GroupChatRound,
    target: ScheduleTarget,
    roster: readonly MemberSnapshot[],
    hinted: readonly string[],
    used: number,
  ): Promise<{ answer?: ScheduleOutput; refused: boolean }> {
    const snapshot = this.runtime.database.readRunSnapshot(context.runId);
    const active = new Set(snapshot.versions.filter(version => version.active).map(version => version.messageId));
    const activeMessages = snapshot.messages.filter(message => active.has(message.id) && message.status === 'completed' && (message.senderType === 'user' || message.senderType === 'agent'));
    const excerptMap = new Map<string, string>();
    const docExcerpt = (id: string): string | undefined => {
      if (excerptMap.has(id)) return excerptMap.get(id);
      if (typeof this.runtime.database.getDocumentContent !== 'function') return undefined;
      const content = this.runtime.database.getDocumentContent(id)?.contentText.slice(0, 120);
      if (content) excerptMap.set(id, content);
      return content;
    };
    const toBriefs = (docs: readonly DocumentAttachment[] | undefined): ScheduleDocumentBrief[] | undefined => {
      if (!docs?.length) return undefined;
      return docs.map(doc => {
        const snippet = docExcerpt(doc.id);
        return { fileName: doc.fileName, kind: doc.kind, ...(snippet ? { excerpt: snippet } : {}) };
      });
    };
    const lines = activeMessages.map(message => ({
      speaker: message.senderName,
      content: message.content,
      images: message.attachments?.length ?? 0,
      ...(message.documents?.length ? { documents: toBriefs(message.documents) } : {}),
    }));
    const taskDocuments = toBriefs(snapshot.taskDocuments);
    const projectDocuments = toBriefs(snapshot.projectDocuments);
    const requestId = randomUUID();
    const name = (agentId: string) => roster.find(member => member.agentId === agentId)?.displayName ?? '';
    const input: StreamChatInput = streamChatInputSchema.parse({
      requestId,
      modelId: target.modelId,
      outputTokenLimit: GROUP_CHAT_SCHEDULE_MAX_TOKENS,
      agentRole: 'group-chat-schedule',
      fastReply: true,
      messages: buildScheduleMessages({
        task: snapshot.run.task ?? '',
        taskImages: snapshot.taskAttachments?.length ?? 0,
        ...(taskDocuments?.length ? { taskDocuments } : {}),
        ...(projectDocuments?.length ? { projectDocuments } : {}),
        members: roster,
        lines,
        turnsUsed: used,
        hinted: hinted.map(name).filter(Boolean),
        // D160: only the first request of a round reads the host's message; later ones only decide who goes on.
        ...(round.speakers.length === 0 ? this.scheduleState(context, round, roster) : {}),
      }),
    });
    try { this.runtime.registry!.checkGeneration(target.providerId, input); } catch { return { refused: true }; }
    this.runtime.database.transaction(() => {
      this.runtime.database.insertScheduleRequest({ requestId, runId: context.runId, roundId: round.id, agentId: target.agentId, providerId: target.providerId, modelId: target.modelId, inputSnapshot: input });
      this.runtime.database.openUsage({ requestId, runId: context.runId, agentId: target.agentId, providerId: target.providerId, modelId: target.modelId, kind: 'schedule' });
      this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId: round.id, state: 'open' });
    });
    const controller = new AbortController();
    const parent = context.abortController.signal;
    const relay = () => controller.abort(new ContractError('cancelled'));
    parent.addEventListener('abort', relay, { once: true });
    if (parent.aborted) relay();
    const timer = setTimeout(() => controller.abort(new ContractError('timeout')), this.runtime.getScheduleTimeoutMs());
    let text = '';
    let iterator: AsyncIterator<unknown> | undefined;
    let drained = false;
    let finishReason: 'stop' | 'length' | 'content_filter' | undefined;
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    let cacheHit: number | undefined;
    let dispatched = false;
    // D162: a request that failed keeps the code of its failure where its answer would be, so the next choice of model can tell a refusal from
    // a connection that dropped. Only a completed request's text is ever read as an answer.
    const close = (status: Parameters<Database['finishScheduleRequest']>[1], failure?: string, rawTopic?: string) => this.runtime.database.transaction(() => {
      this.runtime.database.finishScheduleRequest(requestId, status, status === 'failed' && failure ? `[error:${failure}]` : text);
      this.runtime.closeRequestUsage(requestId, finishReason, usage, cacheHit, dispatched);
      this.runtime.appendEvent(context.runId, 'group_chat_updated', { roundId: round.id, state: 'open' });
      if (status === 'completed' && rawTopic && this.roundHelpers.firstRoundOf(context, round.id)) {
        const topic = sanitizeDiscussionTitle(rawTopic);
        if (topic && this.runtime.database.updateRunTitle(context.runId, topic, { onlyIfUnset: true })) {
          this.runtime.appendEvent(context.runId, 'run_title_updated', { title: topic });
        }
      }
    });
    try {
      const provider = this.runtime.registry!.getAdapter(target.providerId, target.modelId, () => { dispatched = true; });
      iterator = provider.streamChat({ ...input, signal: controller.signal })[Symbol.asyncIterator]();
      // A service that ignores the signal must not hold the chat up: the abort wins this race.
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
      if (!finishReason) throw new ContractError('invalid_response');
      const answer = parseScheduleOutput(text, roster.map(({ agentId, displayName }) => ({ agentId, displayName })));
      close(answer ? 'completed' : 'invalid', undefined, answer?.topic);
      return { ...(answer ? { answer } : {}), refused: false };
    } catch (error) {
      const failure = toPublicError(error);
      if (failedBeforeWriting(failure.phase)) dispatched = false;
      close(parent.aborted ? 'aborted' : 'failed', [controller.signal.aborted && !parent.aborted ? 'timeout' : failure.code, failure.phase, failure.upstream?.status, failure.upstream?.code].filter(Boolean).join(':'));
      return { refused: !parent.aborted && !controller.signal.aborted && failure.code !== 'network_error' && failure.code !== 'timeout' };
    } finally {
      clearTimeout(timer);
      parent.removeEventListener('abort', relay);
      if (!drained && iterator?.return) void Promise.resolve().then(() => iterator!.return!()).catch(() => {});
    }
  }
}
