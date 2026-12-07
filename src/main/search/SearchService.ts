import type { Database } from '../database/Database';
import { SEARCH_MARK_CLOSE, SEARCH_MARK_OPEN, searchQueryInputSchema, searchQueryResultSchema, type SearchHit, type SearchQueryInput, type SearchQueryResult } from '../../shared/schemas/search';

const MAX_SNIPPET_CHARS = 180;

function excerptWithHighlight(source: string, query: string): string {
  const flat = source.replace(/\s+/gu, ' ').trim();
  if (!flat) return '';
  const lower = flat.toLowerCase();
  const term = query.trim().toLowerCase();
  const index = term ? lower.indexOf(term) : -1;
  if (index < 0) return flat.slice(0, MAX_SNIPPET_CHARS);
  const start = Math.max(0, index - 48);
  const end = Math.min(flat.length, index + term.length + 96);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  const before = flat.slice(start, index);
  const matched = flat.slice(index, index + term.length);
  const after = flat.slice(index + term.length, end);
  return `${prefix}${before}${SEARCH_MARK_OPEN}${matched}${SEARCH_MARK_CLOSE}${after}${suffix}`.slice(0, 400);
}

/** D183: full-text search across active messages and latest valid artifacts. */
export class SearchService {
  constructor(private readonly database: Database) {}

  query(rawInput: SearchQueryInput): SearchQueryResult {
    const input = searchQueryInputSchema.parse(rawInput);
    const limit = input.limit ?? 20;
    const includeArchived = input.includeArchived ?? false;
    const messages = this.database.searchIndexedMessages({ query: input.query, limit, includeArchived });
    const artifacts = this.database.searchIndexedArtifacts({ query: input.query, limit, includeArchived });

    const hits: SearchHit[] = [
      ...messages.map(row => ({
        kind: 'message' as const,
        runId: row.runId,
        roomId: row.roomId,
        roomName: row.roomName,
        roomKind: row.roomKind,
        runTitle: (row.runTitle?.trim() || row.runTask?.trim() || '旧任务（目标未知）').slice(0, 200),
        messageId: row.messageId,
        ...(row.slotId ? { slotId: row.slotId } : {}),
        messageNumber: row.messageNumber,
        senderName: row.senderName,
        snippet: excerptWithHighlight(row.content, input.query),
        updatedAt: row.updatedAt,
      })),
      ...artifacts.map(row => ({
        kind: 'artifact' as const,
        runId: row.runId,
        roomId: row.roomId,
        roomName: row.roomName,
        roomKind: row.roomKind,
        runTitle: (row.runTitle?.trim() || row.runTask?.trim() || '旧任务（目标未知）').slice(0, 200),
        artifactId: row.artifactId,
        versionId: row.versionId,
        artifactKind: row.artifactKind,
        artifactTitle: (row.artifactTitle.trim() || '产物').slice(0, 200),
        snippet: excerptWithHighlight(row.contentJson, input.query),
        updatedAt: row.updatedAt,
      })),
    ];

    hits.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return searchQueryResultSchema.parse({ query: input.query, hits: hits.slice(0, limit) });
  }
}
