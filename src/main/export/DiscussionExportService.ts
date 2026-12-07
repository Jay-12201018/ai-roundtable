import { basename } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { Database } from '../database/Database';
import type { RunService } from '../services/RunService';
import { ContractError } from '../../shared/contracts/errors';
import { exportRunMarkdownInputSchema, exportRunMarkdownResultSchema } from '../../shared/schemas/run';
import type { ExportRunMarkdownInput, ExportRunMarkdownResult } from '../../shared/contracts/run';
import type { MemberSnapshot } from '../../shared/schemas/persistence';
import { documentKindLabels, type DocumentAttachment } from '../../shared/schemas/document';
import type { MessageSnapshot, RunSnapshot } from '../../shared/types/run';
import { contentOf, isEffective, represented, affectedNumbers } from '../artifact/view';
import { markdownExport, type ExportMeta } from '../artifact/exportText';

const workflowLabels: Record<string, string> = {
  'free-chat': '自由讨论',
  'two-model-dialogue': '双人对话',
  'review-revision': '审查修订链',
  'deep-debate': '深度辩论',
};

function sanitizeFileName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .replace(/^[.\s]+|[.\s]+$/gu, '');
  const withoutExt = cleaned.endsWith('.md') ? cleaned.slice(0, -3).trim() : cleaned;
  const base = (withoutExt || 'ai-roundtable-discussion').slice(0, 80).replace(/^[.\s]+|[.\s]+$/gu, '') || 'ai-roundtable-discussion';
  return `${base}.md`;
}

function formatExportTime(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function discussionModeLabel(snapshot: RunSnapshot): string {
  if (snapshot.groupChat) return '群聊';
  const templateId = snapshot.workflow?.templateId;
  if (templateId && workflowLabels[templateId]) return workflowLabels[templateId];
  return '按顺序轮流发言';
}

type ExportSlotEntry = {
  slotId: string;
  number?: number;
  author: 'agent' | 'host' | 'summary';
  turnId?: string;
  message: MessageSnapshot;
};

function activeTimelineEntries(snapshot: RunSnapshot): ExportSlotEntry[] {
  const messagesById = new Map(snapshot.messages.map(message => [message.id, message]));
  const versions = snapshot.versions ?? [];

  if (versions.length > 0) {
    const versionByMessageId = new Map(versions.map(version => [version.messageId, version]));
    const slotOrder: string[] = [];
    const seenSlots = new Set<string>();
    const activeBySlot = new Map<string, (typeof versions)[number]>();

    for (const message of snapshot.messages) {
      const version = versionByMessageId.get(message.id);
      if (!version) continue;
      if (!seenSlots.has(version.slotId)) {
        seenSlots.add(version.slotId);
        slotOrder.push(version.slotId);
      }
      if (version.active) activeBySlot.set(version.slotId, version);
    }
    for (const version of versions) {
      if (version.active && !activeBySlot.has(version.slotId)) {
        if (!seenSlots.has(version.slotId)) {
          seenSlots.add(version.slotId);
          slotOrder.push(version.slotId);
        }
        activeBySlot.set(version.slotId, version);
      }
    }

    let number = 0;
    const entries: ExportSlotEntry[] = [];
    for (const slotId of slotOrder) {
      const active = activeBySlot.get(slotId);
      if (!active) continue;
      const message = messagesById.get(active.messageId);
      if (!message) continue;
      entries.push({
        slotId,
        ...(active.author === 'summary' ? {} : { number: ++number }),
        author: active.author,
        turnId: active.turnId,
        message,
      });
    }
    return entries;
  }

  let number = 0;
  return snapshot.messages.map(message => {
    const isHost = message.senderName === '主持人';
    return {
      slotId: message.id,
      number: ++number,
      author: isHost ? 'host' as const : 'agent' as const,
      message,
    };
  });
}

function buildModelNameMap(database: Database): Map<string, string> {
  const modelNames = new Map<string, string>();
  try {
    if (typeof database.listProviderSummaries !== 'function') return modelNames;
    for (const provider of database.listProviderSummaries()) {
      for (const model of provider.customModels) {
        modelNames.set(`${provider.id}:${model.id}`, model.name);
      }
    }
  } catch {
    // Fallback to raw modelId when provider summaries are unavailable.
  }
  return modelNames;
}

function memberModelLabel(member: Pick<MemberSnapshot, 'providerId' | 'modelId'> | undefined, modelNames: ReadonlyMap<string, string>): string | undefined {
  if (!member?.modelId) return undefined;
  if (!member.providerId) return member.modelId === 'mock' ? '内置演示（Mock）' : member.modelId;
  return modelNames.get(`${member.providerId}:${member.modelId}`) ?? member.modelId;
}

function formatDocumentMeta(doc: DocumentAttachment): string {
  const parts = [
    documentKindLabels[doc.kind],
    ...(doc.pageCount ? [`${doc.pageCount} 页`] : []),
    `约 ${doc.estimatedTokens.toLocaleString('zh-CN')} tokens`,
    ...(doc.truncated ? ['已截断'] : []),
  ];
  return `${doc.fileName}（${parts.join(' · ')}）`;
}

/** D183: formats a whole discussion (and optionally reasoning/artifacts) into clean Markdown and saves via Main dialog. */
export class DiscussionExportService {
  constructor(private readonly database: Database, private readonly runs: RunService) {}

  formatMarkdown(rawInput: Pick<ExportRunMarkdownInput, 'runId' | 'includeReasoning' | 'includeArtifacts'>): { title: string; markdown: string } {
    const run = this.database.getRun(rawInput.runId);
    if (!run) throw new ContractError('not_found');

    const snapshot = this.runs.getSnapshot(rawInput.runId);
    const room = this.database.getRoomConfiguration(run.roomId);
    const modelNames = buildModelNameMap(this.database);

    const rawTask = snapshot.execution?.task?.trim() || run.task?.trim() || '';
    const title = snapshot.title?.trim() || rawTask || 'AI 圆桌讨论记录';
    const members = [...(snapshot.execution?.membersSnapshot ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
    const memberLabels = members.map(member => {
      const model = memberModelLabel(member, modelNames);
      return model ? `${member.displayName}（${model}）` : member.displayName;
    });

    const lines: string[] = [`# ${title}`, ''];
    lines.push(room?.kind === 'project' ? `- 所属项目：${room.name}` : `- 讨论空间：${room?.name?.trim() || '独立讨论'}`);
    if (snapshot.forkedFrom) {
      const originLabel = snapshot.forkedFrom.title ? `「${snapshot.forkedFrom.title}」` : '原讨论';
      lines.push(`- 分支来源：分叉自 ${originLabel} 第 #${snapshot.forkedFrom.messageNumber} 条`);
    }
    lines.push(`- 讨论方式：${discussionModeLabel(snapshot)}`);
    lines.push(`- 参与成员：${memberLabels.length ? memberLabels.join('、') : '未记录'}`);
    lines.push(`- 导出时间：${formatExportTime()}`);
    if (snapshot.projectDocuments?.length) {
      lines.push(`- 项目参考文档：${snapshot.projectDocuments.map(formatDocumentMeta).join('、')}`);
    }
    if (snapshot.taskDocuments?.length) {
      lines.push(`- 讨论附件文档：${snapshot.taskDocuments.map(formatDocumentMeta).join('、')}`);
    }
    if (rawTask && rawTask !== title) {
      if (rawTask.includes('\n')) {
        lines.push('- 原始讨论目标：');
        lines.push('');
        for (const taskLine of rawTask.split('\n')) {
          lines.push(taskLine.trim() ? `  > ${taskLine}` : '  >');
        }
      } else {
        lines.push(`- 原始讨论目标：${rawTask}`);
      }
    }
    lines.push('', '---', '');

    const entries = activeTimelineEntries(snapshot);
    const blindBatches = snapshot.groupChat?.blindBatches ?? [];
    const firstBatchByTurnId = new Map<string, (typeof blindBatches)[number]>();
    const lastBatchByTurnId = new Map<string, (typeof blindBatches)[number]>();
    const batchByTurnId = new Map<string, (typeof blindBatches)[number]>();
    for (const batch of blindBatches) {
      const presentTurnIds = batch.turnIds.filter(turnId => entries.some(entry => entry.turnId === turnId));
      for (const turnId of presentTurnIds) batchByTurnId.set(turnId, batch);
      if (presentTurnIds.length > 0) {
        firstBatchByTurnId.set(presentTurnIds[0]!, batch);
        lastBatchByTurnId.set(presentTurnIds[presentTurnIds.length - 1]!, batch);
      }
    }
    if (entries.length === 0) {
      lines.push('（暂无讨论发言）', '');
    } else {
      for (const entry of entries) {
        const { message } = entry;
        const startBatch = entry.turnId ? firstBatchByTurnId.get(entry.turnId) : undefined;
        if (startBatch) {
          const statusNote = startBatch.status === 'aborted' ? '已中止' : '0 锚定独立完成';
          lines.push(`> **背靠背并行盲答**（${startBatch.turnIds.length} 位成员独立作答 · ${statusNote}）`, '');
        }
        const inBatch = entry.turnId ? batchByTurnId.has(entry.turnId) : false;
        if (entry.author === 'summary') {
          const summary = snapshot.summaries?.find(item => item.slotId === entry.slotId);
          const range = summary ? `（涵盖第 ${summary.firstNumber}–${summary.lastNumber} 条发言）` : '';
          lines.push(`## 讨论摘要${range}`, '');
        } else if (entry.author === 'host') {
          lines.push(`## #${entry.number} 主持人`, '');
        } else {
          const turn = entry.turnId ? snapshot.turns.find(item => item.turnId === entry.turnId) : undefined;
          const member = turn ? members.find(item => item.agentId === turn.agentId) : undefined;
          const speaker = member?.displayName ?? message.senderName;
          const model = memberModelLabel(member, modelNames);
          lines.push(`## #${entry.number} ${speaker}${model ? `（${model}）` : ''}${inBatch ? ' · 并行盲答' : ''}`, '');
        }

        if (rawInput.includeReasoning && message.reasoning?.trim()) {
          lines.push('<details>', '<summary>思考过程</summary>', '', message.reasoning.trim(), '', '</details>', '');
        }

        const bodyParts: string[] = [];
        if (message.content.trim()) bodyParts.push(message.content.trim());
        if (message.attachments?.length) bodyParts.push(`[附图 ${message.attachments.length} 张]`);
        if (message.documents?.length) bodyParts.push(`[附件文档：${message.documents.map(formatDocumentMeta).join('、')}]`);
        if (message.status === 'aborted') bodyParts.push('（已中止，以上为部分输出）');
        else if (message.status === 'failed') bodyParts.push(message.content.trim() ? '（生成失败，以上为部分输出）' : '（生成失败）');
        else if (message.status === 'streaming') bodyParts.push('（生成中）');

        lines.push(bodyParts.length ? bodyParts.join('\n\n') : '（无正文）', '');

        const endBatch = entry.turnId ? lastBatchByTurnId.get(entry.turnId) : undefined;
        if (endBatch?.analysisStatus === 'completed' && endBatch.analysis) {
          const { analysis } = endBatch;
          lines.push('### 本轮共识与分歧提炼', '');
          if (analysis.summary) lines.push(analysis.summary, '');
          if (analysis.consensus.length) {
            lines.push('**共识点：**', '');
            for (const item of analysis.consensus) lines.push(`- ${item}`);
            lines.push('');
          }
          if (analysis.divergences.length) {
            lines.push('**分歧对比：**', '');
            for (const div of analysis.divergences) {
              lines.push(`- **${div.topic}**`);
              for (const pos of div.positions) lines.push(`  - **${pos.speaker}**：${pos.stance}`);
            }
            lines.push('');
          }
          if (analysis.suggestedQuestion) {
            lines.push(`> 建议交叉质疑：${analysis.suggestedQuestion}`, '');
          }
        }
      }
    }

    if (rawInput.includeArtifacts) {
      const artifacts = this.database.listArtifacts(rawInput.runId);
      const rawSnapshot = this.database.readRunSnapshot(rawInput.runId);
      const renderedArtifacts: string[] = [];

      for (const artifact of artifacts) {
        const version = [...artifact.versions].reverse().find(isEffective);
        if (!version || version.contentJson === null) continue;
        let content;
        try {
          content = contentOf(artifact.kind, version);
        } catch {
          content = undefined;
        }
        if (!content) continue;
        const numbers = represented(rawSnapshot, version.sources).touched.map(slot => slot.number);
        const meta: ExportMeta = {
          kind: artifact.kind,
          versionNumber: version.number,
          ...(numbers.length ? { firstNumber: Math.min(...numbers), lastNumber: Math.max(...numbers) } : {}),
          affected: affectedNumbers(rawSnapshot, version.sources).length > 0,
        };
        renderedArtifacts.push(markdownExport(content, meta).trim());
      }

      if (renderedArtifacts.length > 0) {
        lines.push('---', '', '## 本场产物', '', renderedArtifacts.join('\n\n---\n\n'), '');
      }
    }

    return { title, markdown: lines.join('\n').trimEnd() + '\n' };
  }

  async exportMarkdown(rawInput: ExportRunMarkdownInput, pickPath?: (defaultName: string) => Promise<string | undefined>): Promise<ExportRunMarkdownResult> {
    const input = exportRunMarkdownInputSchema.parse(rawInput);
    if (!this.database.getRun(input.runId)) throw new ContractError('not_found');
    const { title, markdown } = this.formatMarkdown(input);
    if (input.target === 'clipboard') {
      return exportRunMarkdownResultSchema.parse({ runId: input.runId, target: 'clipboard', text: markdown, saved: false });
    }
    if (!pickPath) throw new ContractError('unsupported');
    const filePath = await pickPath(sanitizeFileName(title));
    if (!filePath) return exportRunMarkdownResultSchema.parse({ runId: input.runId, target: 'file', saved: false });
    await writeFile(filePath, markdown, 'utf8');
    return exportRunMarkdownResultSchema.parse({ runId: input.runId, target: 'file', saved: true, fileName: basename(filePath) });
  }
}
