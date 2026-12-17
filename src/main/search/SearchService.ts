import { z } from 'zod';
import type { Database } from '../database/Database';
import { publicSlots } from '../context/summary';
import {
  adrStatusLabels,
  artifactContentSchemas,
  type ActionsContent,
  type AdrContent,
  type ArtifactKind,
  type CodeContent,
  type MinutesContent,
  type PrdContent,
} from '../../shared/schemas/artifact';
import {
  SEARCH_MARK_CLOSE,
  SEARCH_MARK_OPEN,
  searchQueryInputSchema,
  searchQueryResultSchema,
  type SearchHit,
  type SearchQueryInput,
  type SearchQueryResult,
} from '../../shared/schemas/search';

const WINDOW_TARGET_CHARS = 160;
const WINDOW_LEAD_CHARS = 48;
const MAX_SNIPPET_CHARS = 380;

const emptySearchInputSchema = z.object({
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional(),
  includeArchived: z.boolean().optional(),
}).strict();

function sanitizeMarkers(text: string): string {
  return text.replaceAll(SEARCH_MARK_OPEN, ' ').replaceAll(SEARCH_MARK_CLOSE, ' ');
}

function normalizeText(text: string): string {
  return sanitizeMarkers(text).replace(/\s+/gu, ' ').trim();
}

function tokenizeQuery(query: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const part of query.trim().split(/\s+/u)) {
    if (!part) continue;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tokens.push(part);
  }
  return tokens;
}

type MatchSpan = { start: number; end: number };

function findHighlightSpans(flat: string, query: string): MatchSpan[] {
  const lower = flat.toLowerCase();
  const trimmed = query.trim();
  if (!trimmed) return [];

  const phraseLower = trimmed.toLowerCase();
  const phraseIdx = lower.indexOf(phraseLower);
  if (phraseIdx >= 0) {
    return [{ start: phraseIdx, end: phraseIdx + trimmed.length }];
  }

  const tokens = tokenizeQuery(trimmed).sort((a, b) => b.length - a.length);
  const candidates: MatchSpan[] = [];
  for (const token of tokens) {
    const tokenLower = token.toLowerCase();
    let offset = 0;
    while (offset < lower.length) {
      const idx = lower.indexOf(tokenLower, offset);
      if (idx < 0) break;
      candidates.push({ start: idx, end: idx + token.length });
      offset = idx + token.length;
      if (candidates.length >= 24) break;
    }
  }
  candidates.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const merged: MatchSpan[] = [];
  for (const span of candidates) {
    const prev = merged.at(-1);
    if (prev && span.start < prev.end) continue;
    merged.push(span);
  }
  return merged;
}

export function excerptWithHighlight(source: string, query: string): string {
  const flat = normalizeText(source);
  if (!flat) return '';

  const spans = findHighlightSpans(flat, query);
  if (spans.length === 0) {
    if (flat.length <= WINDOW_TARGET_CHARS) return flat;
    return `${flat.slice(0, WINDOW_TARGET_CHARS).trimEnd()}…`;
  }

  const anchor = spans[0]!;
  let start = Math.max(0, anchor.start - WINDOW_LEAD_CHARS);
  const end = Math.min(flat.length, start + WINDOW_TARGET_CHARS);
  if (end - start < WINDOW_TARGET_CHARS && start > 0) {
    start = Math.max(0, end - WINDOW_TARGET_CHARS);
  }

  const visibleSpans = spans
    .filter(span => span.start >= start && span.end <= end)
    .slice(0, 4);

  if (visibleSpans.length === 0) {
    const clippedEnd = Math.min(flat.length, Math.max(end, anchor.end));
    const clippedStart = Math.max(0, Math.min(start, anchor.start));
    const prefix = clippedStart > 0 ? '…' : '';
    const suffix = clippedEnd < flat.length ? '…' : '';
    const before = flat.slice(clippedStart, anchor.start);
    const matched = flat.slice(anchor.start, anchor.end);
    const after = flat.slice(anchor.end, clippedEnd);
    const raw = `${prefix}${before}${SEARCH_MARK_OPEN}${matched}${SEARCH_MARK_CLOSE}${after}${suffix}`;
    return raw.length <= MAX_SNIPPET_CHARS
      ? raw
      : `${prefix}${SEARCH_MARK_OPEN}${matched.slice(0, MAX_SNIPPET_CHARS - 6)}${SEARCH_MARK_CLOSE}${suffix}`;
  }

  const chunks: string[] = [];
  if (start > 0) chunks.push('…');
  let cursor = start;
  for (const span of visibleSpans) {
    if (span.start > cursor) chunks.push(flat.slice(cursor, span.start));
    chunks.push(`${SEARCH_MARK_OPEN}${flat.slice(span.start, span.end)}${SEARCH_MARK_CLOSE}`);
    cursor = span.end;
  }
  if (cursor < end) chunks.push(flat.slice(cursor, end));
  if (end < flat.length) chunks.push('…');

  const result = chunks.join('');
  if (result.length <= MAX_SNIPPET_CHARS) return result;
  const first = visibleSpans[0]!;
  const safeMatched = flat.slice(first.start, Math.min(first.end, first.start + 120));
  const safeBefore = flat.slice(Math.max(start, first.start - 36), first.start);
  const safeAfter = flat.slice(first.start + safeMatched.length, Math.min(end, first.start + safeMatched.length + 80));
  return `${start > 0 ? '…' : ''}${safeBefore}${SEARCH_MARK_OPEN}${safeMatched}${SEARCH_MARK_CLOSE}${safeAfter}${end < flat.length ? '…' : ''}`;
}

function pushText(parts: string[], value: unknown): void {
  if (typeof value !== 'string') return;
  const cleaned = normalizeText(value);
  if (cleaned) parts.push(cleaned);
}

function collectFallbackStrings(value: unknown, parts: string[], depth = 0): void {
  if (depth > 5 || parts.length > 80 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    pushText(parts, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFallbackStrings(item, parts, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const priorityKeys = ['summary', 'background', 'context', 'statement', 'description', 'text', 'task', 'title', 'name', 'heading', 'content', 'rationale', 'decidedBy', 'owner', 'due', 'path', 'sections', 'goals', 'requirements', 'options', 'decision', 'consequences', 'pros', 'cons', 'supporters', 'positive', 'negative', 'revisitConditions', 'conclusions', 'decisions', 'openIssues', 'openQuestions', 'nonGoals', 'items', 'files', 'notes', 'participants'];
    const visited = new Set<string>();
    for (const key of priorityKeys) {
      if (key in record) {
        visited.add(key);
        if (key === 'title' && depth === 0) continue;
        collectFallbackStrings(record[key], parts, depth + 1);
      }
    }
    for (const [key, entry] of Object.entries(record)) {
      if (visited.has(key) || key === 'sources' || key === 'priority' || key === 'status' || key === 'language') continue;
      collectFallbackStrings(entry, parts, depth + 1);
    }
  }
}

export function extractArtifactReadableText(kind: ArtifactKind, contentJson: string): { title: string; body: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contentJson);
  } catch {
    return { title: '', body: '' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { title: '', body: '' };
  const record = parsed as Record<string, unknown>;
  const rawTitle = typeof record.title === 'string' ? normalizeText(record.title) : '';
  const parts: string[] = [];

  const strict = artifactContentSchemas[kind].safeParse(parsed);
  if (strict.success) {
    if (kind === 'prd') {
      const doc = strict.data as PrdContent;
      pushText(parts, doc.background);
      for (const goal of doc.goals) pushText(parts, goal);
      for (const req of doc.requirements) {
        pushText(parts, `${req.id} ${req.title}`);
        pushText(parts, req.description);
        for (const ac of req.acceptanceCriteria) pushText(parts, ac);
      }
      for (const item of doc.nonGoals) pushText(parts, item);
      for (const item of doc.openQuestions) pushText(parts, item);
    } else if (kind === 'minutes') {
      const doc = strict.data as MinutesContent;
      pushText(parts, doc.summary);
      if (doc.participants.length) pushText(parts, `参与者：${doc.participants.join('、')}`);
      for (const item of doc.conclusions) pushText(parts, item.text);
      for (const item of doc.decisions) {
        pushText(parts, item.text);
        pushText(parts, item.rationale);
        pushText(parts, item.decidedBy);
      }
      for (const item of doc.openIssues) pushText(parts, item.text);
    } else if (kind === 'actions') {
      const doc = strict.data as ActionsContent;
      for (const item of doc.items) {
        pushText(parts, `${item.id} ${item.task}`);
        pushText(parts, item.owner);
        pushText(parts, item.due);
      }
    } else if (kind === 'adr') {
      const doc = strict.data as AdrContent;
      pushText(parts, `状态：${adrStatusLabels[doc.status]}`);
      pushText(parts, doc.context);
      for (const option of doc.options) {
        pushText(parts, `${option.id} ${option.name}`);
        pushText(parts, option.summary);
        if (option.supporters.length) pushText(parts, `支持方：${option.supporters.join('、')}`);
        for (const pro of option.pros) pushText(parts, `优点：${pro}`);
        for (const con of option.cons) pushText(parts, `缺点与风险：${con}`);
      }
      if (doc.decision.chosenOptionId) {
        const chosen = doc.options.find(option => option.id === doc.decision.chosenOptionId);
        pushText(parts, chosen ? `采纳方案：${chosen.id} ${chosen.name}` : `采纳方案：${doc.decision.chosenOptionId}`);
      }
      pushText(parts, doc.decision.statement);
      pushText(parts, doc.decision.rationale);
      pushText(parts, doc.decision.decidedBy);
      for (const item of doc.consequences.positive) pushText(parts, item);
      for (const item of doc.consequences.negative) pushText(parts, item);
      for (const item of doc.consequences.revisitConditions) pushText(parts, item);
    } else if (kind === 'code') {
      const doc = strict.data as CodeContent;
      pushText(parts, doc.summary);
      for (const file of doc.files) {
        pushText(parts, file.path);
        pushText(parts, file.description);
        pushText(parts, file.content);
      }
      for (const note of doc.notes) pushText(parts, note);
    }
    return { title: rawTitle, body: parts.join(' · ') };
  }

  collectFallbackStrings(parsed, parts, 0);
  return { title: rawTitle, body: parts.join(' · ') };
}

function matchesAllTokens(text: string, tokens: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return tokens.every(token => lower.includes(token.toLowerCase()));
}

function scoreFieldMatch(field: string, query: string, tokens: readonly string[]): number {
  const lower = field.toLowerCase();
  const phrase = query.trim().toLowerCase();
  if (!lower) return 0;
  if (phrase && lower.includes(phrase)) return 2;
  if (tokens.length > 0 && tokens.every(token => lower.includes(token.toLowerCase()))) return 1;
  return 0;
}

/** D183: full-text search across active messages and latest valid artifacts. */
export class SearchService {
  constructor(private readonly database: Database) {}

  query(rawInput: SearchQueryInput): SearchQueryResult {
    const rawQuery = typeof rawInput?.query === 'string' ? rawInput.query.trim() : '';
    if (!rawQuery) {
      emptySearchInputSchema.parse(rawInput);
      return { query: '', hits: [] };
    }

    const input = searchQueryInputSchema.parse({ ...rawInput, query: rawQuery });
    const limit = input.limit ?? 20;
    const includeArchived = input.includeArchived ?? false;
    const tokens = tokenizeQuery(input.query);
    const candidateLimit = Math.min(50, Math.max(limit * 2, 24));

    const anchorToken = tokens.length > 1
      ? [...tokens].sort((a, b) => {
        const aFts = [...a].length >= 3 ? 1 : 0;
        const bFts = [...b].length >= 3 ? 1 : 0;
        return bFts - aFts || b.length - a.length;
      })[0]!
      : input.query;

    type MessageRow = ReturnType<Database['searchIndexedMessages']>[number];
    type ArtifactRow = ReturnType<Database['searchIndexedArtifacts']>[number];

    const messageMap = new Map<string, { row: MessageRow; dbRank: number }>();
    const artifactMap = new Map<string, { row: ArtifactRow; dbRank: number }>();

    const collectMessages = (queryText: string, maxRows: number) => {
      try {
        const rows = this.database.searchIndexedMessages({ query: queryText, limit: maxRows, includeArchived });
        rows.forEach((row, index) => {
          const existing = messageMap.get(row.messageId);
          if (!existing || index < existing.dbRank) messageMap.set(row.messageId, { row, dbRank: index });
        });
      } catch {
        // Malformed FTS operator combinations degrade cleanly to empty results.
      }
    };

    const collectArtifacts = (queryText: string, maxRows: number) => {
      try {
        const rows = this.database.searchIndexedArtifacts({ query: queryText, limit: maxRows, includeArchived });
        rows.forEach((row, index) => {
          const existing = artifactMap.get(row.versionId);
          if (!existing || index < existing.dbRank) artifactMap.set(row.versionId, { row, dbRank: index });
        });
      } catch {
        // Malformed FTS operator combinations degrade cleanly to empty results.
      }
    };

    collectMessages(input.query, candidateLimit);
    collectArtifacts(input.query, candidateLimit);
    if (tokens.length > 1 && anchorToken !== input.query) {
      collectMessages(anchorToken, 50);
      collectArtifacts(anchorToken, 50);
    }

    const scored: Array<{ hit: SearchHit; score: number }> = [];
    const slotInfoByRun = new Map<string, { bySlot: Map<string, number>; byMessage: Map<string, number>; summaries: Set<string> }>();

    const resolveSlotInfo = (runId: string) => {
      const cached = slotInfoByRun.get(runId);
      if (cached) return cached;
      const bySlot = new Map<string, number>();
      const byMessage = new Map<string, number>();
      const summaries = new Set<string>();
      try {
        const snap = this.database.readRunSnapshot(runId);
        for (const msg of snap.messages) {
          if (msg.senderType === 'system') summaries.add(msg.id);
        }
        for (const slot of publicSlots(snap)) {
          bySlot.set(slot.slotId, slot.number);
          byMessage.set(slot.active.messageId, slot.number);
        }
      } catch {
        // Minimal mock DBs in unit tests may omit readRunSnapshot; fall back to DB row.messageNumber.
      }
      const entry = { bySlot, byMessage, summaries };
      slotInfoByRun.set(runId, entry);
      return entry;
    };

    for (const { row, dbRank } of messageMap.values()) {
      const combined = `${row.senderName}\n${row.content}`;
      if (!matchesAllTokens(combined, tokens)) continue;

      const runTitle = (row.runTitle?.trim() || row.runTask?.trim() || '旧任务（目标未知）').slice(0, 200);
      const roomName = (row.roomName.trim() || '讨论').slice(0, 200);
      const rawSender = row.senderName.trim().slice(0, 200);
      const slotInfo = resolveSlotInfo(row.runId);
      const isSummary = slotInfo.summaries.has(row.messageId);
      const senderName = isSummary ? '讨论摘要' : rawSender;
      const messageNumber = isSummary
        ? undefined
        : (row.slotId ? slotInfo.bySlot.get(row.slotId) : undefined)
          ?? slotInfo.byMessage.get(row.messageId)
          ?? row.messageNumber;

      const contentMatched = tokens.some(token => row.content.toLowerCase().includes(token.toLowerCase()));
      let snippet = '';
      if (contentMatched) {
        snippet = excerptWithHighlight(row.content, input.query);
      } else if (senderName && tokens.some(token => senderName.toLowerCase().includes(token.toLowerCase()))) {
        const highlightedSender = excerptWithHighlight(senderName, input.query);
        const flatContent = normalizeText(row.content);
        snippet = flatContent
          ? `${highlightedSender}：${flatContent.slice(0, 120)}${flatContent.length > 120 ? '…' : ''}`
          : highlightedSender;
      }
      if (!snippet) continue;

      const titleMatch = scoreFieldMatch(runTitle, input.query, tokens);
      const bodyMatch = scoreFieldMatch(row.content, input.query, tokens);
      const score = titleMatch * 40 + bodyMatch * 25 + Math.max(0, 20 - dbRank);

      scored.push({
        score,
        hit: {
          kind: 'message',
          runId: row.runId,
          roomId: row.roomId,
          roomName,
          roomKind: row.roomKind,
          runTitle,
          messageId: row.messageId,
          ...(row.slotId ? { slotId: row.slotId } : {}),
          ...(messageNumber !== undefined ? { messageNumber } : {}),
          ...(senderName ? { senderName } : {}),
          snippet: snippet.slice(0, 400),
          updatedAt: row.updatedAt,
        },
      });
    }

    for (const { row, dbRank } of artifactMap.values()) {
      const { title: parsedTitle, body } = extractArtifactReadableText(row.artifactKind, row.contentJson);
      const artifactTitle = (row.artifactTitle.trim() || parsedTitle || '产物').slice(0, 200);
      const combined = `${artifactTitle}\n${body}`;
      if (!matchesAllTokens(combined, tokens)) continue;

      const runTitle = (row.runTitle?.trim() || row.runTask?.trim() || '旧任务（目标未知）').slice(0, 200);
      const roomName = (row.roomName.trim() || '讨论').slice(0, 200);

      const bodyMatched = body ? tokens.some(token => body.toLowerCase().includes(token.toLowerCase())) : false;
      let snippet = '';
      if (bodyMatched) {
        snippet = excerptWithHighlight(body, input.query);
      } else if (tokens.some(token => artifactTitle.toLowerCase().includes(token.toLowerCase()))) {
        const highlightedTitle = excerptWithHighlight(artifactTitle, input.query);
        snippet = body
          ? `${highlightedTitle} — ${body.slice(0, 120)}${body.length > 120 ? '…' : ''}`
          : highlightedTitle;
      }
      if (!snippet) continue;

      const titleMatch = scoreFieldMatch(artifactTitle, input.query, tokens);
      const bodyMatch = scoreFieldMatch(body, input.query, tokens);
      const score = titleMatch * 50 + bodyMatch * 25 + Math.max(0, 20 - dbRank);

      scored.push({
        score,
        hit: {
          kind: 'artifact',
          runId: row.runId,
          roomId: row.roomId,
          roomName,
          roomKind: row.roomKind,
          runTitle,
          artifactId: row.artifactId,
          versionId: row.versionId,
          artifactKind: row.artifactKind,
          artifactTitle,
          snippet: snippet.slice(0, 400),
          updatedAt: row.updatedAt,
        },
      });
    }

    scored.sort((a, b) => b.score - a.score || b.hit.updatedAt.localeCompare(a.hit.updatedAt));
    return searchQueryResultSchema.parse({
      query: input.query,
      hits: scored.slice(0, limit).map(entry => entry.hit),
    });
  }
}
