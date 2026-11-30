import { randomUUID } from 'node:crypto';
import { isAcknowledgement } from '../../shared/groupChat';
import { memoryOrganizerOutputSchema, type MemoryOrganizerOutput } from '../../shared/schemas/memoryOrganizer';
import { streamChatInputSchema } from '../../shared/schemas/provider';
import type { Database, MessageRecord } from '../database/Database';
import { MemoryService } from './MemoryService';
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import type { StreamChatInput } from '../providers/types';

const WAIT_MS = 120_000;
type Timer = ReturnType<typeof setTimeout>;
type OrganizerTarget = { providerId: string; modelId: string; agentId: string };

export class MemoryOrganizer {
  private readonly timers = new Map<string, Timer>();

  constructor(
    private readonly database: Database,
    private readonly registry: ProviderRegistry,
    private readonly memory = new MemoryService(database),
    private readonly waitMs = WAIT_MS,
  ) {}

  schedule(runId: string): void {
    const existing = this.timers.get(runId);
    if (existing) clearTimeout(existing);
    this.timers.set(runId, setTimeout(() => {
      this.timers.delete(runId);
      void this.organize(runId);
    }, this.waitMs));
  }

  hostMessageArrived(runId: string): void {
    this.schedule(runId);
  }

  cancel(runId: string): void {
    const timer = this.timers.get(runId);
    if (timer) clearTimeout(timer);
    this.timers.delete(runId);
  }

  shutdown(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  async organize(runId: string): Promise<void> {
    if (!this.memory.getSettings().enabled) return;

    const snapshot = this.database.readRunSnapshot(runId);
    const target = this.targets(snapshot.run.membersSnapshot ?? []);
    if (!target) return;

    const requestId = randomUUID();
    const input = streamChatInputSchema.parse({
      requestId,
      modelId: target.modelId,
      outputTokenLimit: 1200,
      agentRole: 'memory-organizer',
      fastReply: true,
      messages: [{
        role: 'user',
        content: [
          '请整理下面这场讨论中的候选记忆，只输出 JSON，不要输出 Markdown。',
          '候选必须引用 sourceMessageId。只有主持人消息，或主持人紧接着用明确同意表示认可的成员消息，才允许保留。',
          '成员提出但主持人没有认可的内容必须 discard。每条内容不超过 2000 字。',
          JSON.stringify(snapshot.messages.map((message: MessageRecord) => ({
            id: message.id,
            senderType: message.senderType,
            content: message.content.slice(0, 2000),
          }))),
        ].join('\n'),
      }],
    }) as StreamChatInput;

    let requestRecorded = false;
    let usageOpen = false;
    let parsingOutput = false;
    let outputText = '';
    let status: 'completed' | 'invalid' | 'failed' = 'failed';

    try {
      this.registry.checkGeneration(target.providerId, input);
      this.database.insertMemoryOrganizerRequest({
        requestId,
        runId,
        agentId: target.agentId,
        providerId: target.providerId,
        modelId: target.modelId,
        inputSnapshot: input,
      });
      requestRecorded = true;
      this.database.openUsage({
        requestId,
        runId,
        agentId: target.agentId,
        providerId: target.providerId,
        modelId: target.modelId,
        kind: 'memory',
      });
      usageOpen = true;

      let usage: { inputTokens: number; outputTokens: number; cacheHitTokens?: number } | undefined;
      for await (const chunk of this.registry.getAdapter(target.providerId, target.modelId).streamChat(input)) {
        if (chunk.type === 'error') throw new Error(chunk.error.code);
        if (chunk.type === 'text_delta') outputText += chunk.text;
        if (chunk.type === 'usage') {
          usage = {
            inputTokens: chunk.inputTokens,
            outputTokens: chunk.outputTokens,
            ...(chunk.cacheHitInputTokens === undefined ? {} : { cacheHitTokens: chunk.cacheHitInputTokens }),
          };
        }
      }
      this.database.closeUsage(requestId, usage ? { state: 'reported', ...usage } : { state: 'unknown' });
      usageOpen = false;

      parsingOutput = true;
      const output = memoryOrganizerOutputSchema.parse(JSON.parse(outputText));
      this.apply(snapshot.run.roomId, snapshot.messages, output);
      status = 'completed';
    } catch {
      status = parsingOutput ? 'invalid' : 'failed';
    } finally {
      if (usageOpen) this.database.closeUsage(requestId, { state: 'unknown' });
      if (requestRecorded) this.database.finishMemoryOrganizerRequest(requestId, status, outputText);
    }
  }

  private targets(members: Array<{ agentId: string; providerId?: string | null; modelId?: string | null }>): OrganizerTarget | undefined {
    const candidates = this.registry.scheduleCandidates(members.map(member => ({ providerId: member.providerId ?? null, modelId: member.modelId ?? null })));
    const first = candidates[0];
    if (!first) return;
    return {
      ...first,
      agentId: members.find(member => member.providerId === first.providerId)?.agentId ?? members[0]?.agentId ?? '',
    };
  }

  private apply(roomId: string, messages: MessageRecord[], output: MemoryOrganizerOutput): void {
    const byId = new Map(messages.map((message, index) => [message.id, { message, index }]));
    const room = this.database.getRoomConfiguration(roomId);
    for (const candidate of output.candidates) {
      const source = byId.get(candidate.sourceMessageId);
      const approvedSourceMessageId = source && this.approvedSourceMessageId(messages, source.index);
      if (!source || !approvedSourceMessageId) continue;
      if (candidate.scope === 'project' && room?.kind !== 'project') continue;
      if (candidate.action === 'discard') continue;

      try {
        if (candidate.action === 'update' && candidate.memoryId) {
          const old = this.database.getMemory(candidate.memoryId);
          if (!old || old.scope !== candidate.scope || old.projectRoomId !== (candidate.scope === 'project' ? roomId : null)) continue;
          this.memory.updateWithSource(old.id, candidate.content, roomId, approvedSourceMessageId);
          continue;
        }

        const existing = this.database.listMemories({
          scope: candidate.scope,
          ...(candidate.scope === 'project' ? { projectRoomId: roomId } : {}),
        });
        if (existing.some(memory => memory.content === candidate.content)) continue;
        this.memory.createFromApprovedMessage({
          scope: candidate.scope,
          ...(candidate.scope === 'project' ? { projectRoomId: roomId } : {}),
          content: candidate.content,
          sourceType: 'message',
          sourceRoomId: roomId,
          sourceMessageId: approvedSourceMessageId,
        });
      } catch {
        // One malformed candidate must not prevent valid candidates from being saved.
      }
    }
  }

  private approvedSourceMessageId(messages: MessageRecord[], index: number): string | undefined {
    const source = messages[index];
    if (source.senderType === 'user') return source.id;
    const nextMessage = messages[index + 1];
    return nextMessage?.senderType === 'user' && isAcknowledgement(nextMessage.content) ? nextMessage.id : undefined;
  }
}
