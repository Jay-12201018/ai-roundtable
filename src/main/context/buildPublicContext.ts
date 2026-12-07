import { contextInputSchema } from './types';
import type { ContextInput, ContextReport, ContextRejection, ContextResult, ContextSource, ModelTokenCounter } from './types';
import type { ProviderMessage } from '../providers/types';
import { MAX_ARTIFACT_REFERENCE_TOTAL_CHARS } from '../../shared/schemas/artifact';
import { MAX_PROJECT_DOCUMENTS_TOTAL_CHARS, type DocumentContent } from '../../shared/schemas/document';
import { selectHistory, type HistoryCandidate } from './selectHistory';
import { agentBriefText, artifactReferenceText, assembleDiscussion, boundaryText, contextFormatVersion, discussionRulesText, groupChatBoundaryText, groupChatBriefText, groupChatRulesText, hasRevisionNote, memoryText, projectBriefText, projectDocumentText, withImages, type TranscriptEntry } from './transcript';

/** Main-only: accepts explicit safe projections, never a Renderer draft, database handle or SDK object. */
export function buildPublicContext(input: ContextInput, counter?: ModelTokenCounter): ContextResult {
  const parsed = contextInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid_input' };
  input = parsed.data;
  const { run, current } = input;
  if (run.task === null || !run.task.trim() || run.membersSnapshot === null
    || run.nextTurnIndex === null || run.elapsedExecutionMs === null) {
    return { ok: false, reason: 'unknown_execution_metadata' };
  }
  const member = run.membersSnapshot.find(m => m.agentId === current.agentId);
  const memories = input.memories ?? [];
  const memoryIds = new Set<string>();
  for (const memory of memories) {
    if (memoryIds.has(memory.id) || memory.scope === 'project' && memory.projectRoomId !== run.roomId) return { ok: false, reason: 'invalid_identity' };
    memoryIds.add(memory.id);
  }
  const artifacts = input.artifacts ?? [];
  const artifactIds = new Set<string>();
  let artifactChars = 0;
  for (const artifact of artifacts) {
    if (artifactIds.has(artifact.versionId) || artifact.projectRoomId !== run.roomId) return { ok: false, reason: 'invalid_identity' };
    artifactIds.add(artifact.versionId);
    artifactChars += artifact.content.length;
  }
  if (artifactChars > MAX_ARTIFACT_REFERENCE_TOTAL_CHARS) return { ok: false, reason: 'invalid_identity' };
  const projectDocuments = input.projectDocuments ?? [];
  const projectDocIds = new Set<string>();
  let projectDocChars = 0;
  for (const doc of projectDocuments) {
    if (projectDocIds.has(doc.id)) return { ok: false, reason: 'invalid_identity' };
    projectDocIds.add(doc.id);
    projectDocChars += doc.contentText.length;
  }
  if (projectDocChars > MAX_PROJECT_DOCUMENTS_TOTAL_CHARS) return { ok: false, reason: 'invalid_identity' };
  const taskDocuments = input.taskDocuments ?? [];
  if (new Set(taskDocuments.map(doc => doc.id)).size !== taskDocuments.length) return { ok: false, reason: 'invalid_identity' };
  const existing = input.snapshot.turns.find(t => t.id === current.turnId);
  const position = current.mode === 'regenerate'
    ? !!existing && existing.agentId === current.agentId && existing.turnIndex === current.turnIndex && current.turnIndex < run.nextTurnIndex
    : !existing && current.turnIndex === run.nextTurnIndex;
  if (!member || !position
    || input.snapshot.turns.some(t => t.requestId === current.requestId)
    || input.snapshot.attempts.some(a => a.requestId === current.requestId)
    || input.hostInstructions.some(i => i.roomId !== run.roomId || i.runId !== run.id)
    || new Set(input.applicationInstructions.map(i => i.id)).size !== input.applicationInstructions.length
    || new Set(input.hostInstructions.map(i => i.id)).size !== input.hostInstructions.length) {
    return { ok: false, reason: 'invalid_identity' };
  }
  const history = selectHistory(input);
  if (!history) return { ok: false, reason: 'invalid_identity' };
  const messageDocuments = new Map<string, DocumentContent[]>();
  for (const message of input.snapshot.messages) {
    if (!message.documents?.length) continue;
    const resolved: DocumentContent[] = [];
    for (const doc of message.documents) {
      if ('contentText' in doc && typeof doc.contentText === 'string') {
        resolved.push(doc);
      } else {
        const loaded = input.documentContents?.[doc.id];
        if (!loaded) return { ok: false, reason: 'invalid_identity' };
        resolved.push(loaded);
      }
    }
    messageDocuments.set(message.id, resolved);
  }
  for (const candidate of history.candidates) {
    const docs = candidate.source.messageId ? messageDocuments.get(candidate.source.messageId) : undefined;
    if (docs?.length) candidate.entry.documents = docs;
  }

  const sources: ContextSource[] = [];
  const prefix: ProviderMessage[] = [];
  const append = (message: ProviderMessage, kind: ContextSource['kind'], sourceId: string) => {
    sources.push({ kind, sourceId, runId: run.id, roomId: run.roomId, providerMessageIndex: prefix.length });
    prefix.push(message);
  };
  const chat = input.groupChat;
  const rulesText = chat ? groupChatRulesText : discussionRulesText;
  append({ role: 'system', content: chat ? groupChatBoundaryText : boundaryText }, 'boundary', contextFormatVersion);
  // D112: the rules are finalized per assembly below, with the revision rule only when a sent entry carries a note.
  const rulesIndex = prefix.length;
  append({ role: 'system', content: rulesText(false) }, 'application', chat ? 'group-chat-rules-v1' : 'discussion-rules-v2');
  // D168: right after the rules and before anything that differs by day, stage or member, so members of one project share the longest prefix.
  if (input.projectBrief?.trim()) append({ role: 'system', content: projectBriefText(input.projectBrief.trim()) }, 'project', run.roomId);
  for (const memory of memories) append({ role: 'system', content: memoryText(memory) }, 'memory', memory.id);
  for (const artifact of artifacts) append({ role: 'system', content: artifactReferenceText(artifact) }, 'artifact', artifact.versionId);
  for (const doc of projectDocuments) append({ role: 'system', content: projectDocumentText(doc) }, 'document', doc.id);
  for (const instruction of input.applicationInstructions) append({ role: 'system', content: instruction.content }, 'application', instruction.id);
  for (const instruction of input.hostInstructions) append({ role: 'system', content: instruction.content }, 'host', instruction.id);
  append({ role: 'system', content: chat ? groupChatBriefText(member, run.membersSnapshot) : agentBriefText(member, run.membersSnapshot) }, 'agent', member.agentId);
  // R13B: a confirmed summary is required context, right after the task, in place of the messages it covers.
  const summary = input.summary;
  const summaryEntries: TranscriptEntry[] = summary ? [{ speaker: 'summary', summary: { firstNumber: summary.firstNumber, lastNumber: summary.lastNumber },
    content: summary.content, editedByHost: summary.editedByHost, basedOnRevisedHistory: summary.affected }] : [];
  // D109: covered messages revised after the summary are required context right after it, like the summary itself.
  const forced = history.candidates.filter(candidate => candidate.entry.revisedAfterSummary);
  const optional = history.candidates.filter(candidate => !candidate.entry.revisedAfterSummary);
  // The task, quoted history and the turn cue are assembled into the exact final messages before every count.
  const assemble = (selected: readonly HistoryCandidate[]) => {
    const images = withImages(input.taskImages ?? [], [...summaryEntries, ...forced.map(candidate => candidate.entry), ...selected.map(candidate => candidate.entry)], input.imagesVisible ?? false);
    const { entries } = images;
    const discussion = assembleDiscussion(run.task!, entries, member, prefix.length, images.task, chat, taskDocuments);
    const head = prefix.map(message => ({ ...message }));
    head[rulesIndex].content = rulesText(entries.some(hasRevisionNote));
    return { ...discussion, messages: [...head, ...discussion.messages] };
  };
  for (const candidate of forced) candidate.decision.reason = 'selected';
  const required = assemble([]);
  const messages = required.messages;

  const byteEstimate = (values: readonly ProviderMessage[]) => Buffer.byteLength(JSON.stringify(values), 'utf8');
  const report: ContextReport = {
    runId: run.id, roomId: run.roomId, turnId: current.turnId, requestId: current.requestId,
    limits: { outputTokenLimit: run.outputTokenLimit, maxTurns: run.maxTurns, turnIndex: current.turnIndex, elapsedExecutionMs: run.elapsedExecutionMs, maxDurationMs: run.maxDurationMs },
    budget: {
      contextWindowTokens: input.contextWindowTokens, reservedOutputTokens: run.outputTokenLimit,
      inputBudgetTokens: Math.max(0, input.contextWindowTokens - run.outputTokenLimit),
      inputTokens: null, remainingInputTokens: null,
      estimatedInputBytes: byteEstimate(assemble(history.candidates).messages),
      measurement: { unit: 'utf8_bytes', kind: 'estimate', method: 'UTF-8 bytes of JSON role/content array; excludes provider framing; not tokens', modelId: member.modelId ?? 'unknown' },
    },
    sources: [], history: history.decisions,
  };
  const reject = (reason: ContextRejection): ContextResult => {
    for (const candidate of history.candidates) candidate.decision.reason = 'context_rejected';
    return { ok: false, reason, report };
  };
  if (run.outputTokenLimit > input.contextWindowTokens) return reject('output_exceeds_window');
  if (!counter || counter.modelId !== member.modelId || typeof counter.method !== 'string' || !counter.method.trim()
    || typeof counter.countMessages !== 'function' || !['exact', 'upper_bound'].includes(counter.kind)) return reject('token_count_unavailable');

  const count = (values: readonly ProviderMessage[]) => countModelTokens(values,member.modelId,counter);
  let inputTokens = count(messages);
  if (inputTokens === undefined) return reject('invalid_token_count');
  report.budget.measurement = { unit: 'tokens', kind: counter.kind, method: counter.method, modelId: counter.modelId };
  report.budget.inputTokens = inputTokens;
  report.budget.remainingInputTokens = report.budget.inputBudgetTokens - inputTokens;
  if (inputTokens > report.budget.inputBudgetTokens) return reject('required_context_exceeds_window');

  // Keep a whole, most-recent suffix; never edit originals or skip across an over-budget message.
  // Every count is of the final assembled messages, so the bound holds for exactly what is sent.
  const selected: HistoryCandidate[] = [];
  let final = required;
  for (let index = optional.length - 1; index >= 0; index--) {
    const candidate = optional[index];
    const next = assemble([candidate, ...selected]);
    const tokens = count(next.messages);
    // Adding a labelled entry always adds text, so a sound counter must strictly increase.
    if (tokens === undefined || tokens <= inputTokens) return reject('invalid_token_count');
    if (tokens > report.budget.inputBudgetTokens) {
      for (let omitted = 0; omitted <= index; omitted++) optional[omitted].decision.reason = 'input_budget';
      break;
    }
    inputTokens = tokens;
    final = next;
    selected.unshift(candidate);
    candidate.decision.reason = 'selected';
  }
  const offset = summaryEntries.length;
  const selectedHistory = [...forced, ...selected].map((candidate, index) => ({ ...candidate.source, providerMessageIndex: final.indexes[index + offset] }));
  sources.push({ kind: 'task', sourceId: run.id, runId: run.id, roomId: run.roomId, providerMessageIndex: final.taskIndex });
  for (const doc of taskDocuments) {
    sources.push({ kind: 'document', sourceId: doc.id, runId: run.id, roomId: run.roomId, providerMessageIndex: final.taskIndex });
  }
  if (summary) sources.push({ kind: 'summary', sourceId: summary.messageId, messageId: summary.messageId, runId: run.id, roomId: run.roomId, providerMessageIndex: final.indexes[0] });
  report.sources = [...sources, ...selectedHistory,
    { kind: 'application', sourceId: 'turn-cue-v1', runId: run.id, roomId: run.roomId, providerMessageIndex: final.cueIndex }];
  report.budget.inputTokens = inputTokens;
  report.budget.remainingInputTokens = report.budget.inputBudgetTokens - inputTokens;
  report.budget.estimatedInputBytes = byteEstimate(final.messages);
  return { ok: true, messages: final.messages, outputTokenLimit: run.outputTokenLimit, selectedHistory, report };
}

export function countModelTokens(values:readonly ProviderMessage[],modelId:string|null,counter?:ModelTokenCounter):number|undefined{
  if(!counter||counter.modelId!==modelId||!['exact','upper_bound'].includes(counter.kind)||typeof counter.method!=='string'||!counter.method.trim()||typeof counter.countMessages!=='function')return;
  try{
    const tokens=counter.countMessages(Object.freeze(values.map(value=>Object.freeze({...value}))));
    return typeof tokens==='number'&&Number.isSafeInteger(tokens)&&tokens>0?tokens:undefined;
  }catch{return;}
}
