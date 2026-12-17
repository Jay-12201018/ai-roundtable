import { randomUUID } from 'node:crypto';
import { ContractError } from '../../../shared/contracts/errors';
import {
  artifactGenerateInputSchema,
  artifactPreviewInputSchema,
  MAX_ARTIFACT_ISSUES,
  type ArtifactCommandResult,
  type ArtifactGenerateInput,
  type ArtifactKind,
  type ArtifactPreview,
  type ArtifactPreviewInput,
} from '../../../shared/schemas/artifact';
import { parseArtifact } from '../../../shared/schemas/artifactParse';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import { streamChatInputSchema } from '../../../shared/schemas/provider';
import { artifactOutputTokenLimit, buildArtifactRequest } from '../../artifact/prompt';
import { countModelTokens } from '../../context/buildPublicContext';
import { activeSummary, publicSlots, type ActiveSummary } from '../../context/summary';
import type { ArtifactReader, MemoryReader } from '../../context/wirePublicContext';
import type { StreamChatInput } from '../../providers/types';
import type { RunRuntime } from './RunRuntime';
import type { SideRequestStreamer } from './SideRequestStreamer';
import { summarizerPattern, type RunContext, type Snapshot } from './types';

/** Handles explicit artifact generation previews, streaming generation, and edit/export notifications. */
export class ArtifactSideService {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly streamer: SideRequestStreamer,
  ) {}

  /** D120: what an artifact would be based on and who would write it. Sends and records nothing. */
  previewArtifact(input: ArtifactPreviewInput): ArtifactPreview {
    const parsed = artifactPreviewInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input');
    const plan = this.planArtifact(parsed.data);
    const { snapshot } = plan;
    return {
      runId: snapshot.run.id,
      kind: parsed.data.kind,
      ...(plan.existing ? { artifactId: plan.existing.id } : {}),
      available: plan.reason === undefined,
      ...(plan.reason ? { reason: plan.reason } : {}),
      agents: (snapshot.run.membersSnapshot ?? []).map(member => ({ agentId: member.agentId, name: member.displayName, providerId: member.providerId, modelId: member.modelId })),
      ...(plan.member ? { agentId: plan.member.agentId } : {}),
      messageCount: plan.request?.numbers.length ?? 0,
      ...(plan.request ? { lastNumber: Math.max(...plan.request.numbers) } : {}),
      ...(plan.basedOn ? { summarizedThrough: plan.basedOn.lastNumber } : {}),
      outputTokenLimit: plan.outputTokenLimit,
      ...(plan.inputTokens !== undefined ? { inputTokens: plan.inputTokens } : {}),
      ...(plan.inputBudgetTokens !== undefined ? { inputBudgetTokens: plan.inputBudgetTokens } : {}),
    };
  }

  /**
   * D120: generate an artifact version as one explicit request of one frozen member. A failed or invalid result is
   * kept as it is and never retried automatically (the provider may have counted it); the host decides.
   */
  generateArtifact(input: ArtifactGenerateInput): ArtifactCommandResult {
    const parsed = artifactGenerateInputSchema.safeParse(input);
    if (!parsed.success) throw new ContractError('invalid_input');
    input = parsed.data;
    const run = this.runtime.requireRun(input.runId);
    const previous = this.runtime.database.findArtifactWrite(run.id, input.clientRequestId);
    if (previous) {
      const artifact = this.runtime.database.listArtifacts(run.id).find(item => item.versions.some(version => version.id === previous.id));
      const version = artifact?.versions.find(item => item.id === previous.id);
      if (previous.kind !== 'version' || !artifact || !version?.request || artifact.kind !== input.kind || version.agentId !== input.agentId
        || input.artifactId !== undefined && artifact.id !== input.artifactId) throw new ContractError('invalid_input', 'clientRequestId');
      return { runId: run.id, artifactId: artifact.id, versionId: version.id, requestId: version.request.requestId, duplicate: true };
    }
    const plan = this.planArtifact(input);
    if (plan.reason === 'busy') throw new ContractError('invalid_state');
    if (plan.reason === 'unsupported') throw new ContractError('unsupported');
    if (plan.reason === 'context_exceeds') throw new ContractError('invalid_input', 'runId');
    if (plan.reason || !plan.member || !plan.request) throw new ContractError('invalid_state');
    if (plan.member.agentId !== input.agentId) throw new ContractError('invalid_input', 'agentId');
    const { member, request, existing } = plan;
    const context = this.runtime.contexts.get(run.id) ?? this.runtime.contextFrom(run);
    if (context.executing) throw new ContractError('invalid_state');
    this.runtime.allowSideRequest(context);
    const requestId = randomUUID();
    const versionId = randomUUID();
    const artifactId = existing?.id ?? randomUUID();
    const inputSnapshot = streamChatInputSchema.parse({
      requestId,
      modelId: member.modelId ?? 'mock',
      messages: request.messages,
      outputTokenLimit: plan.outputTokenLimit,
      agentRole: `artifact:${input.kind}`,
    });
    const tracked = this.runtime.tracksUsage(member);
    context.job = {};
    try {
      this.runtime.schedule(
        context,
        () => {
          if (tracked) this.runtime.registry!.checkGeneration(member.providerId!, inputSnapshot);
          if (!existing) this.runtime.database.insertArtifact({ id: artifactId, runId: run.id, roomId: run.roomId, kind: input.kind, clientRequestId: input.clientRequestId });
          this.runtime.database.insertArtifactVersion({
            id: versionId,
            artifactId,
            runId: run.id,
            origin: existing ? 'regenerate' : 'generate',
            ...(existing ? { parentVersionId: existing.versions.at(-1)!.id } : {}),
            clientRequestId: input.clientRequestId,
            agentId: member.agentId,
            sources: request.basis,
          });
          this.runtime.database.insertArtifactRequest({ requestId, versionId, runId: run.id, agentId: member.agentId, inputSnapshot });
          if (tracked) this.runtime.database.openUsage({ requestId, runId: run.id, agentId: member.agentId, providerId: member.providerId!, modelId: inputSnapshot.modelId, kind: 'artifact' });
          context.job = { requestId };
          this.runtime.appendEvent(run.id, 'artifact_updated', { artifactId, versionId, status: 'generating' });
        },
        async () => {
          try { await this.executeArtifact(context, member, { requestId, versionId, artifactId, kind: input.kind, numbers: request.numbers, input: inputSnapshot, tracked }); }
          catch { /* The failed or stopped version keeps its partial output, its request and its usage as evidence. */ }
          finally { this.runtime.endJob(context); }
        },
      );
    } catch (error) { context.job = undefined; throw error; }
    return { runId: run.id, artifactId, versionId, requestId, duplicate: false };
  }

  /** R14: a trusted artifact change (adopt, edit, export) and its run-level notification, in one transaction. */
  notifyArtifact(runId: string, payload: { artifactId: string; versionId: string; status: 'edited' | 'exported' }): void {
    this.runtime.appendAndNotify(runId, 'artifact_updated', payload);
  }

  /**
   * The plan both the artifact preview and the generation use: the whole public history (D121), the writing member
   * (a synthesizer by role, else the first member; for a regeneration the earlier writer) and the request.
   */
  private planArtifact(input: { runId: string; kind: ArtifactKind; agentId?: string; artifactId?: string }) {
    const run = this.runtime.requireRun(input.runId);
    const snapshot = this.runtime.database.readRunSnapshot(run.id);
    const members = [...(run.membersSnapshot ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
    const existing = input.artifactId === undefined ? undefined : this.runtime.database.listArtifacts(run.id).find(item => item.id === input.artifactId);
    if (input.artifactId !== undefined && !existing) throw new ContractError('not_found');
    if (existing && existing.kind !== input.kind) throw new ContractError('invalid_input', 'kind');
    const context = this.runtime.contexts.get(run.id) ?? this.runtime.contextFrom(run);
    type Plan = {
      snapshot: Snapshot;
      existing?: typeof existing;
      basedOn?: ActiveSummary;
      member?: MemberSnapshot;
      outputTokenLimit: number;
      request?: NonNullable<ReturnType<typeof buildArtifactRequest>>;
      inputTokens?: number;
      inputBudgetTokens?: number;
      reason?: NonNullable<ArtifactPreview['reason']>;
    };
    const plan: Plan = { snapshot, existing, outputTokenLimit: artifactOutputTokenLimit(input.kind, context.outputTokenLimit) };
    if (run.task === null || !members.length) return { ...plan, reason: 'unsupported' as const };
    const earlierWriter = existing ? [...existing.versions].reverse().find(version => version.agentId)?.agentId : undefined;
    plan.member = members.find(member => member.agentId === (input.agentId ?? earlierWriter))
      ?? (input.agentId === undefined ? members.find(member => summarizerPattern.test(`${member.roleTemplateId} ${member.displayName}`)) ?? members[0] : undefined);
    if (!plan.member) throw new ContractError('not_found');
    const outputTokenLimit = plan.outputTokenLimit = this.runtime.memberOutputLimit(plan.outputTokenLimit, plan.member);
    const busy = this.runtime.isExecuting(run.id) || !['paused', 'completed', 'error', 'cancelled', 'interrupted'].includes(run.status)
      || snapshot.messages.some(message => message.status === 'streaming');
    if (busy) return { ...plan, reason: 'busy' as const };
    const basedOn = activeSummary(snapshot);
    if (basedOn) plan.basedOn = basedOn;
    const slots = publicSlots(snapshot);
    if (!slots.some(slot => slot.author === 'agent' && slot.message.status === 'completed' && slot.message.content.trim())) return { ...plan, reason: 'too_few' as const };
    let memories: ReturnType<MemoryReader> = [];
    try { memories = this.runtime.readMemories(run.roomId); } catch { memories = []; }
    let artifactReferences: ReturnType<ArtifactReader> = [];
    try { artifactReferences = this.runtime.readArtifacts(run.id); } catch { artifactReferences = []; }
    const projectDocuments = typeof this.runtime.database.getRunProjectDocumentContents === 'function' ? this.runtime.database.getRunProjectDocumentContents(run.id) : [];
    const taskDocuments = typeof this.runtime.database.getTaskDocumentContents === 'function' ? this.runtime.database.getTaskDocumentContents(run.id) : [];
    const request = buildArtifactRequest({
      kind: input.kind,
      task: run.task,
      members,
      snapshot,
      slots,
      ...(basedOn ? { basedOn } : {}),
      ...(snapshot.projectBrief ? { projectBrief: snapshot.projectBrief } : {}),
      ...(memories.length ? { memories } : {}),
      ...(artifactReferences.length ? { artifactReferences } : {}),
      ...(projectDocuments.length ? { projectDocuments } : {}),
      ...(taskDocuments.length ? { taskDocuments } : {}),
    });
    if (!request) return { ...plan, reason: 'too_few' as const };
    plan.request = request;
    const budget = this.runtime.modelBudget(plan.member);
    const count = budget ? countModelTokens(request.messages, plan.member.modelId, budget.counter) : undefined;
    if (!budget || count === undefined) return { ...plan, reason: 'unsupported' as const };
    plan.inputTokens = count;
    plan.inputBudgetTokens = Math.max(0, budget.contextWindowTokens - outputTokenLimit);
    if (count > plan.inputBudgetTokens) return { ...plan, reason: 'context_exceeds' as const };
    if (!plan.member.providerId || !this.runtime.registry) return plan;
    try { this.runtime.registry.checkGeneration(plan.member.providerId, { requestId: randomUUID(), modelId: plan.member.modelId ?? 'mock', messages: request.messages, outputTokenLimit, agentRole: `artifact:${input.kind}` }); }
    catch { return { ...plan, reason: 'unsupported' as const }; }
    return plan;
  }

  /**
   * Streams one artifact request into its version and validates the complete output once (D119). Output is persisted
   * on the first text, then every 2 KB or every second, so the reader shows progress and an interrupted request keeps
   * nearly all of what arrived without rewriting a long output on every fragment.
   */
  private async executeArtifact(
    context: RunContext,
    member: MemberSnapshot,
    request: { requestId: string; versionId: string; artifactId: string; kind: ArtifactKind; numbers: number[]; input: StreamChatInput; tracked: boolean },
  ): Promise<void> {
    const { requestId, versionId, artifactId } = request;
    let persisted = 0;
    let persistedAt = 0;
    await this.streamer.streamSideRequest(context, member, request, {
      text: content => {
        if (persisted > 0 && content.length - persisted < 2048 && Date.now() - persistedAt < 1000) return;
        this.runtime.database.setArtifactOutput(versionId, content);
        persisted = content.length;
        persistedAt = Date.now();
      },
      completed: (content, reason) => {
        this.runtime.database.setArtifactOutput(versionId, content);
        this.runtime.database.finishArtifactRequest(requestId, 'completed', reason);
        const result = parseArtifact(request.kind, content, { sourceNumbers: request.numbers, allowNothing: true });
        if (result.ok) this.runtime.database.validateArtifactVersion(versionId, { contentJson: result.json });
        // D124: a stated "nothing of this kind" is a valid answer, kept apart from documents and from failures.
        else if (result.nothing !== undefined) this.runtime.database.validateArtifactVersion(versionId, { empty: result.nothing });
        else {
          // A cut-off output says so first: the fix is a larger limit or a shorter document, not a field.
          const cut = reason === 'length'
            ? [{
                path: '',
                label: '整个 JSON',
                message: content.trim()
                  ? `输出达到 ${request.input.outputTokenLimit} tokens 的上限被截断，内容不完整`
                  : '这位成员的输出额度在思考阶段就用完了，没有写出内容。可以到“设置 › 模型服务”调高这个模型的最大输出，再重新生成',
              }]
            : [];
          this.runtime.database.validateArtifactVersion(versionId, { issues: [...cut, ...result.issues].slice(0, MAX_ARTIFACT_ISSUES) });
        }
        this.runtime.appendEvent(context.runId, 'artifact_updated', { artifactId, versionId, status: 'completed' });
      },
      ended: (content, aborted, errorCode) => {
        this.runtime.database.setArtifactOutput(versionId, content);
        this.runtime.database.finishArtifactRequest(requestId, aborted ? 'aborted' : 'failed', undefined, errorCode);
        this.runtime.appendEvent(context.runId, 'artifact_updated', { artifactId, versionId, status: aborted ? 'aborted' : 'failed' });
      },
    });
  }
}
