import { basename } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { Database } from '../database/Database';
import type { RunService } from '../services/RunService';
import { ContractError } from '../../shared/contracts/errors';
import { exportRunMarkdownInputSchema, exportRunMarkdownResultSchema } from '../../shared/schemas/run';
import type { ExportRunMarkdownInput, ExportRunMarkdownResult } from '../../shared/contracts/run';

function sanitizeFileName(raw: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  const base = (cleaned || 'ai-roundtable-discussion').slice(0, 80);
  return base.endsWith('.md') ? base : `${base}.md`;
}

/** D183: formats a whole discussion (and optionally reasoning/artifacts) into clean Markdown and saves via Main dialog. */
export class DiscussionExportService {
  constructor(private readonly database: Database, private readonly runs: RunService) {}

  formatMarkdown(rawInput: Pick<ExportRunMarkdownInput, 'runId' | 'includeReasoning' | 'includeArtifacts'>): { title: string; markdown: string } {
    const snapshot = this.runs.getSnapshot(rawInput.runId);
    const title = snapshot.title?.trim() || snapshot.execution?.task?.trim() || 'AI 圆桌讨论记录';
    const lines: string[] = [`# ${title}`, ''];
    for (const message of snapshot.messages) {
      lines.push(`## ${message.senderName}`, '');
      if (rawInput.includeReasoning && message.reasoning?.trim()) {
        lines.push('<details>', '<summary>思考过程</summary>', '', message.reasoning.trim(), '', '</details>', '');
      }
      lines.push(message.content.trim() || '（无正文）', '');
    }
    return { title, markdown: lines.join('\n') };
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
