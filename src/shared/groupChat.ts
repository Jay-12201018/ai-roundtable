import { GROUP_CHAT_NOTE_CHARS, groupChatScheduleOutputSchema, type GroupChatClassification, type GroupChatIntent, type GroupChatLength, type GroupChatRelation, type GroupChatRoundMode, type GroupChatSpeakerSource } from './schemas/groupChat';

/**
 * D150: the rules that decide who speaks without asking any model. Pure, so Main decides with them and the page can show the
 * same reading of `@` before sending. Only the host's words reach `classifyHostMessage`; a member's text is only ever read by
 * `memberHints`, whose result is a suggestion and never a place of its own.
 */
export type RosterMember = { agentId: string; displayName: string };
export type PlannedSpeaker = { agentId: string; intent: GroupChatIntent; length: GroupChatLength; source: GroupChatSpeakerSource; assignment?: string };
export type HostMessagePlan = { classification: GroupChatClassification; speakers: PlannedSpeaker[] };

const everyoneWords = ['所有人', '全体成员', '全体', '大家', 'all', 'everyone'];
const asciiWord = /[A-Za-z0-9_]/u;
const isAt = (char: string | undefined) => char === '@' || char === '＠';
const MAX_ASSIGNMENT_CHARS = 2000;

export type Mention = { agentId: string; name: string; start: number; end: number };
/**
 * Who the text names with `@名字`, in order, each once. A name may run straight into the next word (`@小林写前端`), so the longest
 * name that fits wins, and a name in Latin letters must end at a word boundary. An `@` right after a Latin word is an address, not a
 * mention. A name not in the room is simply not a mention.
 */
export function parseMentions(text: string, roster: readonly RosterMember[]): { mentions: Mention[]; everyone: boolean } {
  const names = [...roster].sort((a, b) => b.displayName.length - a.displayName.length);
  const mentions: Mention[] = []; let everyone = false;
  for (let index = 0; index < text.length; index++) {
    if (!isAt(text[index]) || index > 0 && /[A-Za-z0-9_.-]/u.test(text[index - 1])) continue;
    const rest = text.slice(index + 1);
    const fits = (name: string) => {
      if (!name || rest.slice(0, name.length).toLowerCase() !== name.toLowerCase()) return false;
      return !(asciiWord.test(name.at(-1)!) && asciiWord.test(rest[name.length] ?? ''));
    };
    const member = names.find(item => fits(item.displayName));
    if (member) {
      if (!mentions.some(item => item.agentId === member.agentId)) mentions.push({ agentId: member.agentId, name: member.displayName, start: index, end: index + 1 + member.displayName.length });
      continue;
    }
    if (everyoneWords.some(fits)) everyone = true;
  }
  return { mentions, everyone };
}

/** What the host asked of each person: the words after their `@`, up to the next one. Words before the first `@` go to everyone named. */
function assignmentsOf(text: string, mentions: readonly Mention[]): Map<string, string> {
  const lead = text.slice(0, mentions[0]?.start ?? 0).trim();
  const clean = (value: string) => value.replace(/^[\s,，、:：;；。.!！]+|[\s,，、;；]+$/gu, '').slice(0, MAX_ASSIGNMENT_CHARS);
  const result = new Map<string, string>();
  mentions.forEach((mention, index) => {
    const own = clean(text.slice(mention.end, mentions[index + 1]?.start ?? text.length));
    result.set(mention.agentId, [clean(lead), own].filter(Boolean).join(' '));
  });
  return result;
}

/** A small stable number from a string, so an order that should not look fixed is still repeatable. */
export function seedOf(value: string): number {
  let hash = 2166136261;
  for (const char of value) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return hash >>> 0;
}
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const result = [...items]; let state = seed || 1;
  for (let index = result.length - 1; index > 0; index--) {
    state = Math.imul(state ^ state >>> 15, 2654435761) >>> 0;
    const other = state % (index + 1);
    [result[index], result[other]] = [result[other]!, result[index]!];
  }
  return result;
}

const plainWords = (text: string) => text.replace(/[\s\p{P}\p{S}]+/gu, '');
const gatherPatterns = [
  /^(大家|各位|同事们|伙计们|朋友们|诸位|全体|所有人|都)?(来)?(集合|开会|报到|签到|点名|冒泡|上线|露个面|出来|到齐了吗|都在吗|在吗|在不在|人呢|有人吗|有人在吗)(了|啦|吧|呀|一下)*(开会|一下|了|啦|吧|呀)*$/u,
  // 好 alone is someone agreeing; 大家好 is a greeting.
  /^(大家|各位|同事们|诸位)(好|早|早啊|早上好|上午好|中午好|下午好|晚上好|午安|晚安)(呀|啊|哇|啦)?$/u,
  /^(早上好|上午好|中午好|下午好|晚上好|午安|晚安)(呀|啊|哇|啦)?$/u,
  /^(hi|hello|hey|嗨|哈喽|你们好)(大家|各位|all|everyone)?$/iu,
];
/** A short call for everyone: 集合开会！, 都在吗, 大家好. Words that merely contain 集合 (集合论的讲义) are not one. */
export const isGather = (text: string) => { const words = plainWords(text); return words.length > 0 && words.length <= 16 && gatherPatterns.some(pattern => pattern.test(words)); };

const stopPattern = /^(大家|各位|你们|都|先)*(停止|停下来?|停一下|停一停|停|别说了|别聊了|别讲了|不用说了|不要说了|打住|先这样|暂停|stop)(吧|了|啦|呀|啊|哈|一下)*$/iu;
/** D154: the host telling everyone to stop, as the whole message. Words that go on (停止这个方案，换一个) are something to talk about. */
export const isStopMessage = (text: string) => stopPattern.test(plainWords(text));

const continuePattern = /^(那就?|好的?|行|可以|请|大家|各位|你们|都)*(继续|接着(说|讲|聊|来|做|写)?|往下(说|讲)|goon|continue)(吧|啊|呀|哈|说|讲|聊|做|写)*$/iu;
/** D159: the host saying to carry on, as the whole message. After a stop it picks up what the stop cut off; words that go on (继续说说价格) are a new message. */
export const isContinueMessage = (text: string) => continuePattern.test(plainWords(text));

const everyoneAddressed = /大家|你们|各位|诸位|每个人|每位|[两三四五六七八九几]位|都说说|都讲讲|都谈谈|都聊聊|都来说/u;
const askingViews = /怎么看|怎么想|怎么样|如何|有什么(看法|想法|意见|建议)|有(没有)?(看法|想法|意见|建议)|(看法|想法|意见|建议)[吗呢?？]|觉得(呢|行|可以|合适|好|对|怎)|说说|讲讲|谈谈|聊聊|议一议|讨论|说一下|说一句|同意吗|赞成吗|行吗|可以吗|好吗/u;
/** D155: 大家怎么看: a question put to everyone. 大家都用手机 says something about them, and is not one. */
/**
 * D163: any question put to 你们 is one too (你们三个谁的模型更强). A member who says nothing looks broken to the host, who cannot see that
 * the member was simply not chosen; so a question to the group is everyone's to answer.
 */
export const asksEveryone = (text: string) => everyoneAddressed.test(text) && !asksForOne.test(text) && (askingViews.test(text) || questionMark.test(text) || questionWords.test(text));
/** D165: 你们谁来写 looks for one person to do something; it is not a question for each of them. Who that is, the reading says. */
const asksForOne = /(你们|大家|各位|[两三四五六七八九几]位)(当中|里面?|之中|中间)?(有)?(谁|哪位|哪个|哪一位)(来|能|可以|去|帮|给|负责|愿意|最终|最后|有空|出)/u;
const acknowledgement = /^(那|那就|好的?|行|嗯+|哦+|噢|ok(ay)?|可以|收到|知道了?|明白了?|了解了?|没问题|就这样|就这么办|就按这个来?|按这个来|辛苦了?|谢谢|多谢|thanks?)+(吧|了|啦|呀|啊|哈|的)*$/iu;
/** D165: the host only saying yes, fine, got it, as the whole message. One short word back is enough, and nothing is to be added to it. */
export const isAcknowledgement = (text: string) => { const words = plainWords(text); return words.length > 0 && words.length <= 12 && acknowledgement.test(words); };
/**
 * D191: built-in functional role names (default lineup, role templates, scenario presets) are also
 * common Chinese discussion nouns/verbs ("工程复杂度", "产品定位", "用户体验", "总结一下", "审查代码").
 * Plain substring `.includes()` would hijack open/group-wide questions into a single-speaker turn
 * and silence the rest of the roundtable. For these generic role names, require an explicit direct
 * addressing or silence-checking context unless the host used `@name` (handled by `parseMentions`).
 */
const genericRoleNames = new Set([
  '产品', '工程', '总结', '起草', '审查', '反方', '事实核查', '体验',
  '架构师', '安全与性能审计', '研发负责人',
  '增长与商业', '风控与财务', '决策拍板',
  '起草主笔', '挑刺审查', '定稿综合',
  '蓝方主建', '红方渗透', '复盘裁判',
  '起草者', '审查者', '综合者', '讨论',
]);
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function matchesGenericRoleAddress(text: string, displayName: string, roster: readonly RosterMember[]): boolean {
  const escaped = escapeRegex(displayName);
  const peers = [...new Set(roster.map(item => item.displayName.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex);
  const peerExpr = peers.length ? peers.join('|') : escaped;
  const sep = '(?:[、,，]\\s*|\\s*(?:和|与|跟)\\s*)';
  const groupExpr = `(?:(?:${peerExpr})${sep})*${escaped}(?:${sep}(?:${peerExpr}))*`;

  // 1) Demonstrative + member name followed by boundary or silence/status check (e.g. "那个工程是不是又死了").
  const demonstrative = new RegExp(`(?:那个|这位)${escaped}(?:$|[\\s,，。！？!?:：;；]|是不是|怎么|为啥|为什么|咋|还|没|不|卡|死|掉)`, 'u');
  if (demonstrative.test(text)) return true;

  // 2) Explicit silence / liveness check targeting the member or coordinated member group (e.g. "产品和总结你们怎么不说话").
  const silenceCheck = new RegExp(
    `(?:^|[\\s,，。！？!?;；:：])${groupExpr}\\s*(?:你们|你)?\\s*(?:(?:怎么|为啥|为什么|咋)?(?:不说话|没说话|没发言|不发言|不回|没回|沉默|掉线|人呢)|是不是(?:又)?(?:死了|掉线|卡了|卡住了|没回))`,
    'u',
  );
  if (silenceCheck.test(text)) return true;

  // 3) Clause-leading direct addressing via second-person pronoun, explicit turn-taking verb, or vocative punctuation.
  const directAddress = new RegExp(
    `(?:^|[,，。！？!?;；\\n]\\s*)(?:请|让|叫)?\\s*${groupExpr}(?:\\s*(?:你们|你)(?:先|来|怎么|觉得|看|说|讲|谈|聊|写|帮|给|负责|评|审|答|回|拍板|是不是|为啥|为什么|咋|有|能|可以)|[,，:：]\\s*(?:你们|你|先|来|说说|讲讲|谈谈|聊聊|看看|评评|审审|写|帮|给|负责|拍板|怎么)|(?:先说|先讲|先聊|先来|来答|来说|来评|来讲|来写|来拍板|来总结|负责))`,
    'u',
  );
  return directAddress.test(text);
}

/** D163 / D191: whoever the host calls by name without an @. Generic functional role names require direct addressing context so topic words never hijack group turns. */
export const namedMembers = (text: string, roster: readonly RosterMember[]) => {
  const lower = text.toLowerCase();
  return roster.filter(member => {
    const name = member.displayName.trim();
    if (!name || !lower.includes(name.toLowerCase())) return false;
    if (genericRoleNames.has(name)) return matchesGenericRoleAddress(text, name, roster);
    return true;
  });
};

const workWords = /写|做|实现|设计|方案|规划|计划|分析|整理|总结|列出|列个|生成|翻译|对比|比较|评估|调研|起草|重构|优化|修改|改一下|帮我|给我|出一份|出个|报告|文档|代码|清单|提纲/u;
const openWords = /为什么|为啥|怎么看|怎么办|怎么样|怎么定|怎么选|怎样|如何|建议|评价|评估|看法|意见|想法|觉得|你看|应该|选哪|哪个好|还是|利弊|优缺点|值不值|要不要|该不该|合适吗|可行吗|行吗/u;
const openViewWords = /怎么看|怎么办|怎么样|怎么定|怎么选|怎样|如何|为什么|为啥|建议|评价|评估|看法|意见|想法|觉得|你看|应该|选哪|哪个好|哪[个条种]更|还是|利弊|优缺点|优劣|值不值|值得|要不要|该不该|合适吗|可行吗|行吗|合理吗|靠谱吗|同意吗|赞成吗|怎么权衡|怎么取舍|帮我想想/u;
const heavyDeliverable = /(写|编写|撰写|起草|生成|实现|重构|翻译|列[出个]|汇总|出一份|出个|做一份|做个|策划|规划|制定|设计一?[个套份]?)(一?[个套份下]?)(方案|规划|计划|报告|文档|代码|清单|提纲|架构|脚本|页面|接口|用例|大纲|PRD|全部内容)/iu;
const startsWithDeliverable = /^(请|麻烦|帮忙|帮我|给我)?(写|起草|生成|实现|重构|翻译|编写|撰写)(一[份个套篇段]|个|一下)?/u;
const questionMark = /[?？]\s*$/u;
const questionWords = /[吗么嘛呢]\s*$|几点|几号|几个|多少|是谁|谁|哪里|哪儿|什么时候|是不是|有没有|能不能|要不要|可不可以|吃什么|叫什么|是什么/u;
/** Asks for work to be delivered, rather than for a word. */
export const isTaskLike = (text: string) => text.length > 120 || workWords.test(text);
/** D177: host asks an open view, tradeoff, evaluation or choice question (not a heavy full-document deliverable, ack, gather, or single-person request). */
export const asksOpenView = (text: string) => {
  const trimmed = text.trim();
  if (!trimmed || isStopMessage(trimmed) || isAcknowledgement(trimmed) || isGather(trimmed) || isVeryShort(trimmed) || asksForOne.test(trimmed)) return false;
  if (heavyDeliverable.test(trimmed) || startsWithDeliverable.test(trimmed)) return false;
  return openViewWords.test(trimmed);
};
/** D154: 1, 好, 嗯, ok, ？: one or two characters that ask nothing. 继续 asks for more, and goes the usual way. */
export const isVeryShort = (text: string) => { const words = plainWords(text); return text.trim().length > 0 && words.length <= 2 && !/^(继续|接着)$/u.test(words) && !isTaskLike(text) && !openWords.test(text); };
/** A short question with one plain answer: 今天几号？ Anything that asks for a judgement or for work is not one. */
export const isSimpleQuestion = (text: string) => text.trim().length > 0 && text.trim().length <= 30 && !isTaskLike(text) && !openWords.test(text) && (questionMark.test(text) || questionWords.test(text));

const decisionPattern = /((做|给出|拿|定下?)?最终(的)?(决策|决定|结论|方案|定论|拍板|定夺|裁决)|最后(做|来)?(的)?决定|做最后决定|拍个?板|拿个?主意|定夺|一锤定音|选定哪[个条项种])/u;
/** D177: host explicitly asks an @-ed or designated member to make the final call / decision (distinct from neutral summarizing). */
export const isDecisionRequest = (text: string) => decisionPattern.test(text.trim());

const summaryRequest = /^(帮忙|帮我们?|麻烦|请|你|来|给大家|再)*(总结|小结|汇总|归纳|理一理|理一下|收个尾|收尾)(一下|下)?(吧|呗|啊|哈)?$/u;
function mentionLength(assignment: string): { intent: GroupChatIntent; length: GroupChatLength } {
  // D177: explicit final decision / sign-off assigned to an @-ed member.
  if (isDecisionRequest(assignment)) return { intent: 'propose_merge', length: assignment.length > 60 ? 'long' : 'medium' };
  // D159: asked to sum up, a member sums up: what is settled and what is not, in a few sentences, and not a document to deliver.
  if (summaryRequest.test(plainWords(assignment))) return { intent: 'summarize', length: 'medium' };
  if (!assignment || isGather(assignment) || isSimpleQuestion(assignment)) return { intent: 'reply', length: 'short' };
  return isTaskLike(assignment) ? { intent: 'claim', length: 'long' } : { intent: 'reply', length: 'medium' };
}

/** What happens to a message when no model is asked: open views include all members; heavy tasks pair a long report with a medium challenge; short open fallback picks 1–2 replies. */
export function ruleSpeakers(text: string, roster: readonly RosterMember[], seed: number): PlannedSpeaker[] {
  const order = shuffled(roster, seed);
  if (!order.length) return [];
  if (asksOpenView(text)) return order.map(member => ({ agentId: member.agentId, intent: 'reply', length: 'medium', source: 'rule' }));
  const [first, second] = order;
  const task = isTaskLike(text);
  const lead: PlannedSpeaker = { agentId: first!.agentId, intent: task ? 'report' : 'reply', length: task ? 'long' : 'medium', source: 'rule' };
  return second ? [lead, { agentId: second.agentId, intent: task ? 'challenge' : 'reply', length: 'medium', source: 'rule' }] : [lead];
}

/** D150: the program's reading of one host message. `open` is the one case that may ask a model; it still has `ruleSpeakers` to fall back on. */
export function classifyHostMessage(text: string, roster: readonly RosterMember[], seed: number, hasImages = false): HostMessagePlan {
  const order = shuffled(roster, seed);
  const { mentions, everyone } = parseMentions(text, roster);
  if (mentions.length) {
    const assignments = assignmentsOf(text, mentions);
    return { classification: 'mention', speakers: mentions.map(mention => {
      const assignment = assignments.get(mention.agentId) ?? '';
      return { agentId: mention.agentId, ...mentionLength(assignment), source: 'mention' as const, ...(assignment ? { assignment } : {}) };
    }) };
  }
  if (everyone) {
    const task = isTaskLike(text);
    return { classification: 'mention', speakers: order.map(member => ({ agentId: member.agentId, intent: 'reply' as const, length: task ? 'medium' as const : 'short' as const, source: 'mention' as const })) };
  }
  if (isGather(text)) return { classification: 'gather', speakers: order.map(member => ({ agentId: member.agentId, intent: 'reply' as const, length: 'short' as const, source: 'gather' as const })) };
  const named = namedMembers(text, roster);
  if (named.length) { const task = isTaskLike(text); return { classification: 'simple', speakers: named.map(member => ({ agentId: member.agentId, intent: task ? 'claim' as const : 'reply' as const, length: task ? 'long' as const : 'medium' as const, source: 'rule' as const })) }; }
  if (asksEveryone(text)) return { classification: 'gather', speakers: order.map(member => ({ agentId: member.agentId, intent: 'reply' as const, length: 'medium' as const, source: 'rule' as const })) };
  // D154: one answer is enough, and two the same is worse than none. An image is something to look at, however short the words with it.
  if (isSimpleQuestion(text) || !hasImages && isVeryShort(text)) return { classification: 'simple', speakers: order.slice(0, 1).map(member => ({ agentId: member.agentId, intent: 'reply' as const, length: 'short' as const, source: 'rule' as const })) };
  return { classification: 'open', speakers: [] };
}

/**
 * D152, widened by D156: talk skips thinking where the catalog knows how: a quick word, and a few sentences of plain reply, which waited
 * ten seconds each when they thought. Doubting something, delivering it or summing it up always thinks, and so does anything long.
 */
export const skipsThinking = (speaker: { intent: GroupChatIntent; length: GroupChatLength }) =>
  speaker.length === 'short' ? !['challenge', 'report', 'claim'].includes(speaker.intent) : speaker.length === 'medium' && speaker.intent === 'reply';

/** Who a member's reply names. Only a suggestion for the schedule: it gives no place in the queue, and it is never the host speaking. */
export function memberHints(text: string, roster: readonly RosterMember[], selfId: string): string[] {
  return parseMentions(text, roster).mentions.map(mention => mention.agentId).filter(agentId => agentId !== selfId);
}

export type ScheduleOutput = { mode?: GroupChatRoundMode; relation?: GroupChatRelation; topic?: string; speakers: Array<{ agentId: string; intent: GroupChatIntent; length: GroupChatLength; brief?: string }>; more: boolean };
/** One line of a model's own words, cut short. It is shown to members as material, quoted, and never as anyone's instruction. */
const note = (value: string | undefined) => { const flat = (value ?? '').replace(/\s+/gu, ' ').trim(); return flat ? flat.slice(0, GROUP_CHAT_NOTE_CHARS) : undefined; };
/**
 * Reads the scheduling model's answer: one JSON object, in a code fence or not. Every name must be someone in this room, once. Anything
 * else makes the whole answer invalid, so nothing a model writes can name a stranger or reach further than a place in the queue.
 */
export function parseScheduleOutput(text: string, roster: readonly RosterMember[]): ScheduleOutput | undefined {
  const start = text.indexOf('{'); const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  let value: unknown;
  try { value = JSON.parse(text.slice(start, end + 1)); } catch { return undefined; }
  const parsed = groupChatScheduleOutputSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const speakers: ScheduleOutput['speakers'] = [];
  for (const speaker of parsed.data.speakers) {
    const member = roster.find(item => item.displayName === speaker.name);
    if (!member || speakers.some(item => item.agentId === member.agentId)) return undefined;
    const brief = note(speaker.brief);
    speakers.push({ agentId: member.agentId, intent: speaker.intent, length: speaker.length, ...(brief ? { brief } : {}) });
  }
  const topic = note(parsed.data.topic);
  return { ...(parsed.data.mode ? { mode: parsed.data.mode } : {}), ...(parsed.data.relation ? { relation: parsed.data.relation } : {}), ...(topic ? { topic } : {}), speakers, more: parsed.data.more === true };
}

/**
 * D160 / D177: who answers a host message first. The model's reading decides what the program has no way to know: who fits, what each is asked for
 * and how long. The program keeps what must not go wrong whatever the model says: whoever the host @-ed speaks, and nobody else; whoever
 * the host named answers; open opinion rounds include everyone; complex deliveries enforce at least one challenger. With no reading, or one
 * that names nobody, the rules decide.
 */
export function firstBatch(text: string, roster: readonly RosterMember[], seed: number, hasImages: boolean, answer: ScheduleOutput | undefined): { speakers: PlannedSpeaker[]; more: boolean } {
  const plan = classifyHostMessage(text, roster, seed, hasImages);
  const fallback = plan.speakers.length ? plan.speakers : ruleSpeakers(text, roster, seed);
  if (!answer) return { speakers: fallback, more: false };
  const said = new Map(answer.speakers.map(speaker => [speaker.agentId, speaker]));
  if (plan.classification === 'mention') {
    return {
      speakers: plan.speakers.map(speaker => {
        const read = said.get(speaker.agentId);
        if (!read) return speaker;
        const decision = speaker.assignment ? isDecisionRequest(speaker.assignment) : false;
        return { ...speaker, intent: decision ? 'propose_merge' : read.intent, length: decision && read.length === 'short' ? speaker.length : read.length };
      }),
      more: false,
    };
  }
  if (!answer.speakers.length) return { speakers: fallback, more: false };
  const chosen: PlannedSpeaker[] = answer.speakers.map(({ agentId, intent, length, brief }) => ({ agentId, intent, length, source: 'schedule', ...(brief ? { assignment: brief } : {}) }));
  // D165 / D177: keep up to 2 long turns only when splitting complementary sub-modules (both carry distinct non-empty assignments in task/untyped mode);
  // downgrade any 3rd+ long or duplicate whole-doc long (preserving challenge as challenge + medium).
  const keptLong: PlannedSpeaker[] = [];
  for (const speaker of chosen) {
    if (speaker.length !== 'long') continue;
    const canKeepSecond = keptLong.length === 1
      && (answer.mode === undefined || answer.mode === 'task')
      && Boolean(speaker.assignment && keptLong[0]!.assignment && speaker.assignment !== keptLong[0]!.assignment);
    if (keptLong.length === 0 || canKeepSecond) {
      keptLong.push(speaker);
      continue;
    }
    if (speaker.intent === 'challenge') {
      speaker.length = 'medium';
    } else {
      speaker.length = 'short';
      speaker.intent = 'reply';
      delete speaker.assignment;
    }
  }
  const order = shuffled(roster, seed);
  const named = namedMembers(text, roster);
  const hasDelivery = (s: PlannedSpeaker) => s.intent === 'claim' || s.intent === 'report' || s.length === 'long';
  const openOpinion = !named.length && !asksForOne.test(text)
    && answer.relation !== 'chitchat'
    && !chosen.some(hasDelivery)
    && (answer.mode === 'opinion' || asksOpenView(text));
  // D163 / D177: named members, group-addressed questions, and open opinion questions include every owed member.
  const owed = named.length ? named : (asksEveryone(text) || openOpinion) ? order : [];
  for (const member of owed) if (!said.has(member.agentId)) chosen.push({ agentId: member.agentId, intent: 'reply', length: 'medium', source: 'rule' });
  let more = answer.mode === 'opinion' ? false : answer.more;
  // D177: complex delivery tasks with >= 2 members (not single-person directed) guarantee at least one challenger.
  const deliverers = chosen.filter(hasDelivery);
  const hasOtherChallenge = chosen.some(s => s.intent === 'challenge' && deliverers.some(d => d.agentId !== s.agentId));
  if (deliverers.length > 0 && roster.length >= 2 && named.length !== 1 && !hasOtherChallenge && !more) {
    const challenger = order.find(member => !chosen.some(s => s.agentId === member.agentId));
    if (challenger) chosen.push({ agentId: challenger.agentId, intent: 'challenge', length: 'medium', source: 'rule' });
    else more = true;
  }
  return { speakers: chosen, more };
}

/**
 * Why a scheduling read failed, read from the code `askSchedule` already stores as `[error:code:phase:…]`.
 * A handshake that timed out is still a handshake. A stop is not a reason to show.
 */
export function scheduleReadFailure(status: string, outputText: string): 'timeout' | 'handshake' | 'connection' | 'refused' | 'unreadable' | undefined {
  if (status === 'invalid') return 'unreadable';
  if (status !== 'failed') return undefined;
  const match = /^\[error:([^:\]]*)(?::([^:\]]*))?/u.exec(outputText);
  if (!match) return undefined;
  const code = match[1] ?? '';
  const phase = match[2] ?? '';
  if (code === 'cancelled') return undefined;
  if (code === 'invalid_response') return 'unreadable';
  if (phase === 'tcp' || phase === 'tls') return 'handshake';
  if (code === 'timeout') return 'timeout';
  if (code === 'network_error' || phase === 'dns' || phase === 'request') return 'connection';
  return 'refused';
}
