import { RUN_TITLE_MAX_CHARS } from '../../shared/schemas/run';

const PREFERRED_TITLE_MAX_CHARS = 24;
const MIN_REMAINING_CHARS = 4;

const TRAILING_PUNCT_RE = /[。，,、；;：:！!？?~～…\s]+$/u;
const LEADING_PUNCT_RE = /^[\s,，、；;：:！!？?~～\-—]+/u;
const LEADING_MARKUP_RE = /^(?:#{1,6}\s+|[-*•]\s+|\d+[.、]\s+|>\s+)/u;
const LEADING_MENTION_RE = /^(?:@[^\s,，。:：;；!！?？]+[\s,，:：、]*)+/u;

const PURE_GREETING_RE = /^(?:各位(?:老师|同学|朋友|同事|大佬|伙伴|好)?|大家(?:好)?|你们(?:好)?|哈喽|你好|您好|hi|hello|请问|有个问题|请教个事)$/iu;

const SPOKEN_PREFIX_PATTERNS: readonly RegExp[] = [
  /^(?:各位(?:老师|同学|朋友|同事|大佬|伙伴|好)?|大家(?:好)?|你们(?:好)?|哈喽|你好|您好)(?:[\s,，:：!！~～]+|$)/u,
  /^(?:请问(?:一下|一哈)?|烦请|劳驾|麻烦(?:你|你们|大家|各位)?)(?:[\s,，:：]+|$)?/u,
  /^(?:我想(?:问一下|问问|请教一下|请教|了解一下|了解|聊一下|聊聊|探讨一下|探讨|讨论一下|讨论|知道|听听))(?:[\s,，:：]+|$)?/u,
  /^(?:能不能(?:帮我|帮忙|请)?|可不可以(?:帮我|帮忙)?|可以(?:帮我|帮忙)?|可否)(?:[\s,，:：]+|$)?/u,
  /^(?:请你(?:们)?|请(?:大家|各位|帮忙|帮我|协助)|请(?=看下|看一下|说说|谈谈|分析|评估|设计|写|给|列|整理|总结|解释|比较|对比|核对|确认|回答|帮))[\s,，:：]*/u,
  /^(?:帮我(?:们)?|帮忙)(?:[\s,，:：]+|$)?/u,
  /^(?:我们(?:一起|一块儿|来)?|咱们(?:一起|一块儿|来)?|一起来|一起|一块儿)(?:[\s,，:：]+|$)?/u,
  /^(?:(?:讨论|探讨|聊|谈|看|分析|评估|研究|梳理)(?:一下|一哈|下)|聊聊|谈谈|看看|关于)(?:[\s,，:：、]+|$)?/u,
];

const CLAUSE_BREAK_CHARS = new Set(['，', ',', '、', '；', ';', '：', ':', '—']);

/** Clips text to at most `maxChars` UTF-16 code units without splitting surrogate pairs. */
export function clipTitleChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > maxChars) break;
    out += ch;
  }
  return out;
}

function cleanWhitespace(text: string): string {
  return text.replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim();
}

function trimTrailingPunctuation(text: string): string {
  return text.replace(TRAILING_PUNCT_RE, '').trim();
}

/**
 * Cleans an externally supplied or model-extracted discussion topic (e.g. `reading.topic`)
 * for safe storage within `RUN_TITLE_MAX_CHARS`, preserving its core wording.
 */
export function sanitizeDiscussionTitle(text: string): string {
  const cleaned = trimTrailingPunctuation(cleanWhitespace(text));
  if (!cleaned) return '';
  if (cleaned.length <= RUN_TITLE_MAX_CHARS) return cleaned;
  const clipped = trimTrailingPunctuation(clipTitleChars(cleaned, RUN_TITLE_MAX_CHARS - 1));
  return clipped ? `${clipped}…` : clipTitleChars(cleaned, RUN_TITLE_MAX_CHARS);
}

function stripSpokenPrefixes(input: string): string {
  let current = input.replace(LEADING_MARKUP_RE, '').replace(LEADING_PUNCT_RE, '').trim();
  const withoutMention = current.replace(LEADING_MENTION_RE, '').replace(LEADING_PUNCT_RE, '').trim();
  if (withoutMention.length >= MIN_REMAINING_CHARS) {
    current = withoutMention;
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const pattern of SPOKEN_PREFIX_PATTERNS) {
      const next = current.replace(pattern, '').replace(LEADING_PUNCT_RE, '').trim();
      if (next !== current && next.length >= MIN_REMAINING_CHARS) {
        current = next;
        changed = true;
        break;
      }
    }
  }
  return trimTrailingPunctuation(current);
}

function splitSentences(text: string): string[] {
  const normalized = text.replace(/\r\n?/gu, '\n');
  const lines = normalized.split('\n').map(line => line.trim()).filter(Boolean);
  const sentences: string[] = [];
  for (const line of lines) {
    // Split on Chinese sentence enders or English !?; or period followed by whitespace/end.
    const parts = line
      .split(/(?<=[。！？；!?;])|(?<=\.)(?=\s|$)/u)
      .map(part => part.trim())
      .filter(Boolean);
    sentences.push(...parts);
  }
  return sentences;
}

function shortenToPreferred(text: string): string {
  if (text.length <= PREFERRED_TITLE_MAX_CHARS) return text;
  const units = Array.from(text);

  // Prefer cutting at a natural clause separator inside [8, 24] characters.
  let bestClauseEnd = -1;
  let utf16Count = 0;
  for (let i = 0; i < units.length; i++) {
    const ch = units[i]!;
    if (utf16Count > PREFERRED_TITLE_MAX_CHARS) break;
    if (utf16Count >= 8 && CLAUSE_BREAK_CHARS.has(ch)) {
      bestClauseEnd = utf16Count;
    }
    utf16Count += ch.length;
  }
  if (bestClauseEnd >= 8) {
    const candidate = trimTrailingPunctuation(text.slice(0, bestClauseEnd));
    if (candidate.length >= 6) return candidate;
  }

  // Next, prefer breaking at an ASCII word boundary inside [8, 24] with an ellipsis.
  let bestSpace = -1;
  utf16Count = 0;
  for (const ch of units) {
    if (utf16Count >= PREFERRED_TITLE_MAX_CHARS) break;
    if (utf16Count >= 8 && ch === ' ') {
      bestSpace = utf16Count;
    }
    utf16Count += ch.length;
  }
  if (bestSpace >= 8) {
    const candidate = trimTrailingPunctuation(text.slice(0, bestSpace));
    if (candidate) return clipTitleChars(`${candidate}…`, RUN_TITLE_MAX_CHARS);
  }

  const clipped = trimTrailingPunctuation(clipTitleChars(text, PREFERRED_TITLE_MAX_CHARS - 1));
  return clipped ? clipTitleChars(`${clipped}…`, RUN_TITLE_MAX_CHARS) : clipTitleChars(text, PREFERRED_TITLE_MAX_CHARS);
}

/**
 * Zero-cost deterministic distillation of a discussion's initial prompt into a concise
 * 8–24 char display title (strictly capped at `RUN_TITLE_MAX_CHARS = 60`).
 */
export function distillDiscussionTitle(text: string): string {
  const sentences = splitSentences(text);
  if (!sentences.length) return '';

  let chosen = '';
  for (let i = 0; i < sentences.length; i++) {
    const raw = cleanWhitespace(sentences[i]!);
    const bare = trimTrailingPunctuation(raw);
    if (!bare) continue;
    if (PURE_GREETING_RE.test(bare) && i < sentences.length - 1) continue;
    const stripped = stripSpokenPrefixes(raw);
    if (stripped) {
      chosen = stripped;
      break;
    }
  }

  if (!chosen) {
    chosen = stripSpokenPrefixes(cleanWhitespace(sentences[0]!));
  }
  if (!chosen) return '';

  return clipTitleChars(shortenToPreferred(chosen), RUN_TITLE_MAX_CHARS);
}
