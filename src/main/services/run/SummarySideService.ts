import { randomUUID } from 'node:crypto';
import { ContractError } from '../../../shared/contracts/errors';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import { streamChatInputSchema } from '../../../shared/schemas/provider';
import {
  summaryConfirmInputSchema,
  summaryGenerateInputSchema,
  summaryPreviewInputSchema,
  type SummaryCommandResult,
  type SummaryConfirmInput,
  type SummaryGenerateInput,
  type SummaryPreview,
  type SummaryPreviewInput,
} from '../../../shared/schemas/summary';
import { countModelTokens } from '../../context/buildPublicContext';
import { activeSummary, buildSummaryMessages, publicSlots, summaryBasis, type ActiveSummary, type PublicSlot } from '../../context/summary';
import type { StreamChatInput } from '../../providers/types';
import type { RunRuntime } from './RunRuntime';
import type { SideRequestStreamer } from './SideRequestStreamer';
import {
  documentsPlaceholder,
  excerpt,
  imagesPlaceholder,
  summarizerPattern,
  summarySenderName,
  type RunContext,
  type Snapshot,
} from './types';

/** Handles explicit discussion summary previews, generation, confirmation, and revocation. */
export class SummarySideService {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly streamer: SideRequestStreamer,
  ) {}

  /** D107: what a summary would cover and who would write it. Sends and records nothing. */
  previewSummary(input: SummaryPreviewInput): SummaryPreview {
    const parsed = summaryPreviewInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input');
    const plan = this.planSummary(parsed.data);
    const { snapshot, slots } = plan;
    const agents = (snapshot.run.membersSnapshot ?? []).map(member => ({ agentId: member.agentId, name: member.displayName, providerId: member.providerId, modelId: member.modelId }));
    return {
      runId: snapshot.run.id,
      available: plan.reason === undefined,
      ...(plan.reason ? { reason: plan.reason } : {}),
      candidates: slots.map(slot => ({
        slotId: slot.slotId,
        number: slot.number,
        speaker: slot.author === 'host' ? '主持人' : snapshot.run.membersSnapshot?.find(member => member.agentId === slot.agentId)?.displayName ?? slot.message.senderName,
        excerpt: excerpt(slot.message.content) || [imagesPlaceholder(slot.message.attachments?.length ?? 0), documentsPlaceholder(slot.message.documents?.length ?? 0)].filter(Boolean).join(' '),
      })),
      ...(plan.through ? { throughSlotId: plan.through.slotId, firstNumber: 1, lastNumber: plan.through.number } : {}),
      agents,
      ...(plan.member ? { agentId: plan.member.agentId } : {}),
      ...(plan.basedOn ? { basedOn: { summaryId: plan.basedOn.record.id, lastNumber: plan.basedOn.lastNumber } } : {}),
      ...(plan.inputTokens !== undefined ? { inputTokens: plan.inputTokens } : {}),
      ...(plan.inputBudgetTokens !== undefined ? { inputBudgetTokens: plan.inputBudgetTokens } : {}),
    };
  }

  /**
   * D107: generate a summary as an explicit request of one frozen member. A new summary becomes a timeline
   * slot; regenerating an existing one adds a version that becomes effective only when it completes. Does not wait.
   */
  generateSummary(input: SummaryGenerateInput): SummaryCommandResult {
    const parsed = summaryGenerateInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input');
    input = parsed.data;
    const run = this.runtime.requireRun(input.runId);
    const previous = this.runtime.database.findSummaryRequestByClient(run.id, input.clientRequestId);
    if (previous) {
      if (previous.agentId !== input.agentId || input.summaryId !== undefined && previous.summaryId !== input.summaryId) throw new ContractError('invalid_input', 'clientRequestId');
      return { runId: run.id, summaryId: previous.summaryId, requestId: previous.requestId, messageId: previous.messageId, duplicate: true };
    }
    const plan = this.planSummary(input);
    if (plan.reason === 'busy') throw new ContractError('invalid_state');
    if (plan.reason === 'unsupported') throw new ContractError('unsupported');
    if (plan.reason || !plan.member || !plan.through || !plan.messages) throw new ContractError('invalid_input', 'throughSlotId');
    if (plan.through.slotId !== input.throughSlotId) throw new ContractError('invalid_input', 'throughSlotId');
    const { member, through, existing, basedOn, slots, snapshot } = plan;
    const context = this.runtime.contexts.get(run.id) ?? this.runtime.contextFrom(run);
    if (context.executing) throw new ContractError('invalid_state');
    this.runtime.allowSideRequest(context);
    const requestId = randomUUID();
    const messageId = randomUUID();
    const summaryId = existing?.id ?? messageId;
    const covered = slots.filter(slot => slot.number <= through.number).map(slot => slot.slotId);
    const record = { covered, ...(existing?.basedOnSummaryId ?? basedOn?.record.id ? { basedOnSummaryId: existing?.basedOnSummaryId ?? basedOn!.record.id } : {}) };
    const basis = summaryBasis(snapshot, record);
    const inputSnapshot = streamChatInputSchema.parse({
      requestId,
      modelId: member.modelId ?? 'mock',
      messages: plan.messages,
      outputTokenLimit: this.runtime.memberOutputLimit(context.outputTokenLimit, member),
      agentRole: 'summary',
    });
    const tracked = this.runtime.tracksUsage(member);
    context.job = {};
    try {
      this.runtime.schedule(
        context,
        () => {
          if (tracked) this.runtime.registry!.checkGeneration(member.providerId!, inputSnapshot);
          const active = existing ? snapshot.versions.find(version => version.slotId === existing.id && version.active) : undefined;
          this.runtime.database.insertMessage(
            { id: messageId, roomId: run.roomId, runId: run.id, senderType: 'system', senderName: summarySenderName, content: '', status: 'streaming' },
            existing ? { slotId: existing.id, origin: 'regenerate', parentMessageId: active?.messageId, activate: false, basis } : { origin: 'original', basis },
          );
          if (!existing) {
            this.runtime.database.insertSummary({
              id: summaryId,
              runId: run.id,
              clientRequestId: input.clientRequestId,
              agentId: member.agentId,
              covered,
              ...(record.basedOnSummaryId ? { basedOnSummaryId: record.basedOnSummaryId } : {}),
            });
          }
          this.runtime.database.insertSummaryRequest({ requestId, summaryId, runId: run.id, messageId, clientRequestId: input.clientRequestId, agentId: member.agentId, inputSnapshot });
          if (tracked) this.runtime.database.openUsage({ requestId, runId: run.id, agentId: member.agentId, providerId: member.providerId!, modelId: inputSnapshot.modelId, kind: 'summary' });
          context.job = { requestId };
          this.runtime.appendEvent(run.id, 'summary_updated', { summaryId, messageId, status: 'generating' });
        },
        async () => {
          try { await this.executeSummary(context, member, { requestId, messageId, summaryId, regenerate: existing !== undefined, input: inputSnapshot, tracked }); }
          catch { /* The failed or aborted summary version, its request and its usage are already persisted as evidence. */ }
          finally { this.runtime.endJob(context); }
        },
      );
    } catch (error) { context.job = undefined; throw error; }
    return { runId: run.id, summaryId, requestId, messageId, duplicate: false };
  }

  /** D140: the host stops using the effective version of a summary; later requests go back to the originals. */
  revokeSummary(input: SummaryConfirmInput): SummaryCommandResult {
    return this.setSummaryUse(input, false);
  }

  /** D140: the host uses a summary version again. A version that was never used starts being used. */
  confirmSummary(input: SummaryConfirmInput): SummaryCommandResult {
    return this.setSummaryUse(input, true);
  }

  private setSummaryUse(input: SummaryConfirmInput, inUse: boolean): SummaryCommandResult {
    const parsed = summaryConfirmInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input');
    input = parsed.data;
    const run = this.runtime.requireRun(input.runId);
    const previous = this.runtime.database.findSummaryUseByClient(run.id, input.clientRequestId);
    if (previous) {
      if (previous.messageId !== input.messageId || previous.inUse !== inUse) throw new ContractError('invalid_input', 'clientRequestId');
      return { runId: run.id, summaryId: previous.summaryId, messageId: previous.messageId, duplicate: true };
    }
    return this.runtime.database.transaction(() => {
      const snapshot = this.runtime.database.readRunSnapshot(run.id);
      const version = snapshot.versions.find(item => item.messageId === input.messageId);
      const summary = snapshot.summaries.find(item => item.id === version?.slotId);
      const message = snapshot.messages.find(item => item.id === input.messageId);
      if (!version || !summary || !message) throw new ContractError('not_found');
      if (!version.active || message.status !== 'completed' || !message.content.trim()) throw new ContractError('invalid_state');
      if (inUse && version.origin !== 'edit') this.runtime.database.confirmSummaryVersion({ messageId: message.id, summaryId: summary.id, runId: run.id });
      this.runtime.database.setSummaryUse({ messageId: message.id, summaryId: summary.id, runId: run.id, clientRequestId: input.clientRequestId, inUse });
      this.runtime.appendEvent(run.id, 'summary_updated', { summaryId: summary.id, messageId: message.id, status: inUse ? 'confirmed' : 'revoked' });
      return { runId: run.id, summaryId: summary.id, messageId: message.id, duplicate: false };
    });
  }

  /**
   * The summary plan both the preview and the generation use: public messages 1..N (N defaults to all but the last
   * two), the confirmed summary it builds on, the writing member (a synthesizer by role, else the first member),
   * and the exact request.
   */
  private planSummary(input: { runId: string; agentId?: string; throughSlotId?: string; summaryId?: string }) {
    const run = this.runtime.requireRun(input.runId);
    const snapshot = this.runtime.database.readRunSnapshot(run.id);
    const slots = publicSlots(snapshot);
    const members = [...(run.membersSnapshot ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
    const existing = input.summaryId === undefined ? undefined : snapshot.summaries.find(summary => summary.id === input.summaryId);
    if (input.summaryId !== undefined && !existing) throw new ContractError('not_found');
    type Plan = {
      snapshot: Snapshot;
      slots: PublicSlot[];
      existing?: typeof existing;
      basedOn?: ActiveSummary;
      through?: PublicSlot;
      member?: MemberSnapshot;
      messages?: StreamChatInput['messages'];
      inputTokens?: number;
      inputBudgetTokens?: number;
      reason?: NonNullable<SummaryPreview['reason']>;
    };
    const plan: Plan = { snapshot, slots, existing };
    if (run.task === null || !members.length) return { ...plan, reason: 'unsupported' as const };
    const basedOn = existing
      ? existing.basedOnSummaryId ? activeSummary({ ...snapshot, summaries: snapshot.summaries.filter(summary => summary.id === existing.basedOnSummaryId) }) : undefined
      : activeSummary(snapshot);
    if (basedOn) plan.basedOn = basedOn;
    const coveredBefore = basedOn?.lastNumber ?? 0;
    const lastCovered = existing ? Math.max(...existing.covered.map(slotId => slots.find(slot => slot.slotId === slotId)?.number ?? 0)) : undefined;
    // By default the latest two complete messages stay verbatim, so the next speaker still sees the live exchange.
    const complete = slots.filter(slot => slot.message.status === 'completed');
    const fallback = complete.length >= 4 ? complete[complete.length - 3] : complete.at(-1);
    const through = existing ? slots.find(slot => slot.number === lastCovered)
      : input.throughSlotId !== undefined ? slots.find(slot => slot.slotId === input.throughSlotId) : fallback;
    if (through) plan.through = through;
    plan.member = members.find(member => member.agentId === input.agentId)
      ?? (input.agentId === undefined ? members.find(member => summarizerPattern.test(`${member.roleTemplateId} ${member.displayName}`)) ?? members[0] : undefined);
    if (!plan.member) throw new ContractError('not_found');
    const busy = this.runtime.isExecuting(run.id) || !['paused', 'completed', 'error', 'cancelled', 'interrupted'].includes(run.status)
      || snapshot.messages.some(message => message.status === 'streaming');
    if (busy) return { ...plan, reason: 'busy' as const };
    if (!through || through.message.status !== 'completed') return { ...plan, reason: complete.length - coveredBefore < 2 ? 'too_few' as const : 'covered' as const };
    if (!existing && through.number <= coveredBefore) return { ...plan, reason: 'covered' as const };
    if (!existing && through.number - coveredBefore < 2) return { ...plan, reason: 'too_few' as const };
    const messages = buildSummaryMessages({ task: run.task, members, snapshot, slots, ...(basedOn ? { basedOn } : {}), firstNumber: 1, lastNumber: through.number });
    plan.messages = messages;
    const budget = this.runtime.modelBudget(plan.member);
    const outputTokenLimit = this.runtime.memberOutputLimit((this.runtime.contexts.get(run.id) ?? this.runtime.contextFrom(run)).outputTokenLimit, plan.member);
    const count = budget ? countModelTokens(messages, plan.member.modelId, budget.counter) : undefined;
    if (!budget || count === undefined) return { ...plan, reason: 'unsupported' as const };
    plan.inputTokens = count;
    plan.inputBudgetTokens = Math.max(0, budget.contextWindowTokens - outputTokenLimit);
    if (count > plan.inputBudgetTokens) return { ...plan, reason: 'context_exceeds' as const };
    if (!plan.member.providerId || !this.runtime.registry) return plan;
    try { this.runtime.registry.checkGeneration(plan.member.providerId, { requestId: randomUUID(), modelId: plan.member.modelId ?? 'mock', messages, outputTokenLimit, agentRole: 'summary' }); }
    catch { return { ...plan, reason: 'unsupported' as const }; }
    return plan;
  }

  /** Streams one summary request into its own message and closes its usage from evidence, like a Turn request. */
  private async executeSummary(
    context: RunContext,
    member: MemberSnapshot,
    request: { requestId: string; messageId: string; summaryId: string; regenerate: boolean; input: StreamChatInput; tracked: boolean },
  ): Promise<void> {
    const { requestId, messageId, summaryId } = request;
    await this.streamer.streamSideRequest(context, member, request, {
      text: (content, text) => {
        this.runtime.database.updateMessage(messageId, content, 'streaming');
        this.runtime.appendEvent(context.runId, 'summary_delta', { summaryId, messageId, text });
      },
      completed: (content, reason) => {
        this.runtime.database.updateMessage(messageId, content, 'completed');
        this.runtime.database.finishSummaryRequest(requestId, 'completed', reason);
        // A regenerated summary replaces the effective version only once it is complete. D140: it is used from now on.
        if (request.regenerate) this.runtime.database.activateVersion(messageId);
        if (content.trim()) this.runtime.database.confirmSummaryVersion({ messageId, summaryId, runId: context.runId });
        this.runtime.appendEvent(context.runId, 'summary_updated', { summaryId, messageId, status: 'completed' });
      },
      ended: (content, aborted, errorCode) => {
        this.runtime.database.updateMessage(messageId, content, aborted ? 'aborted' : 'failed');
        this.runtime.database.finishSummaryRequest(requestId, aborted ? 'aborted' : 'failed');
        // D125: migration 9 has no column for the reason, so the request's own event carries it.
        this.runtime.appendEvent(context.runId, 'summary_updated', { summaryId, messageId, status: aborted ? 'aborted' : 'failed', errorCode });
      },
    });
  }
}
