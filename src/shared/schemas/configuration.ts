import { z } from 'zod';
import { idSchema, modelIdSchema, sequenceSchema, timestampSchema } from './common';
import { connectionLevelSchema, connectionTestResultSchema, providerModelSchema } from './provider';
import { messageStatusValues, runStatusValues } from '../types/run';

export const providerKindSchema = z.enum(['mock', 'compatible']);
export const keyReferenceSchema = z.object({ id: idSchema }).strict();
export const keyStorageStatusSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('secure'), backend: z.string().min(1), persistent: z.literal(true), message: z.literal('密钥将使用系统安全存储持久化。') }).strict(),
  z.object({ mode: z.literal('memory'), backend: z.string().min(1), persistent: z.literal(false), message: z.literal('当前系统没有可靠的安全存储，密钥仅在本次会话有效。') }).strict(),
]);

export const providerBaseUrlSchema = z.string().trim().transform((value, ctx) => {
  let url: URL;
  try { url = new URL(value); } catch {
    ctx.addIssue({ code: 'custom', message: 'Invalid provider endpoint' });
    return z.NEVER;
  }
  const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/iu.exec(value)?.[1];
  // Check the original authority before URL normalizes numeric and IPv6 aliases.
  if (authority === undefined || /[?#\\\u0000-\u0020\u007f]/u.test(value) || authority.includes('@')
    || url.username !== '' || url.password !== ''
    || url.protocol !== 'https:' && (url.protocol !== 'http:' || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/iu.test(authority))) {
    ctx.addIssue({ code: 'custom', message: 'Invalid provider endpoint' });
    return z.NEVER;
  }
  return url.toString();
});

// D096: user-entered model IDs refuse API-key-like text; Provider-listed models keep the plain identity schema.
const customModelSchema = providerModelSchema.extend({ id: modelIdSchema });
const providerInputObject = z.object({
  id: idSchema, name: z.string().trim().min(1), kind: providerKindSchema,
  baseUrl: providerBaseUrlSchema.nullable().default(null), enabled: z.boolean().default(true),
  isDefault: z.boolean().default(false), defaultModelId: modelIdSchema.nullable().default(null),
  customModels: z.array(customModelSchema).default([]),
}).strict();
const enabledDefault = (input: { enabled: boolean; isDefault: boolean }) => !input.isDefault || input.enabled;
const uniqueModels = (input: { customModels: Array<{id:string}> }) => new Set(input.customModels.map(m => m.id)).size === input.customModels.length;
const mockHasNoEndpoint = (input: { kind: string; baseUrl: string | null }) => input.kind !== 'mock' || input.baseUrl === null;
// D143: a service in use needs an address. Migration 14 leaves services with none as stopped ones, so their history stays readable.
const usableHasEndpoint = (input: { kind: string; baseUrl: string | null; enabled: boolean }) => input.kind !== 'compatible' || input.baseUrl !== null || !input.enabled;
export const providerInputSchema = providerInputObject.refine(mockHasNoEndpoint, 'Mock provider cannot have an endpoint').refine(usableHasEndpoint, 'A service in use needs an endpoint').refine(enabledDefault, 'Default provider must be enabled').refine(uniqueModels, 'Model identities must be unique');
export const createProviderInputSchema = providerInputObject.omit({ id: true }).refine(mockHasNoEndpoint, 'Mock provider cannot have an endpoint').refine(usableHasEndpoint, 'A service in use needs an endpoint').refine(enabledDefault, 'Default provider must be enabled').refine(uniqueModels, 'Model identities must be unique');
export const providerConfigurationSchema = providerInputObject.extend({
  keyReference: keyReferenceSchema.nullable(), createdAt: timestampSchema, updatedAt: timestampSchema,
  // D096: Main withheld stored model IDs that look like an API key; they are never returned or used.
  withheldModelIds: z.literal(true).optional(),
}).refine(mockHasNoEndpoint, 'Mock provider cannot have an endpoint').refine(usableHasEndpoint, 'A service in use needs an endpoint').refine(enabledDefault, 'Default provider must be enabled').refine(uniqueModels, 'Model identities must be unique');
export const providerSummarySchema = z.object({
  id: idSchema, name: z.string().trim().min(1), kind: providerKindSchema.nullable(), enabled: z.boolean(),
  isDefault: z.boolean(), defaultModelId: idSchema.nullable(), customModels: z.array(providerModelSchema),
  configurationValid: z.boolean(), hasStoredKey: z.boolean(),
}).strict();

/**
 * D167: what a room is. Every room from before is a 项目. A 独立讨论 is a room that holds one discussion, started from the 常用阵容;
 * the 常用阵容 is the one room whose members a new 独立讨论 starts with, and it never holds a discussion itself.
 */
export const roomKindSchema = z.enum(['project', 'standalone', 'lineup']);
/** D169: how a room's new discussions talk: the group chat, or one of the four stricter flows. */
export const discussionModeSchema = z.enum(['group-chat', 'free-chat', 'two-model-dialogue', 'review-revision', 'deep-debate']);
export type DiscussionModeId = z.infer<typeof discussionModeSchema>;
/** D168: the 项目说明 goes with every request of the project's discussions, so it is kept to a size every model has room for. */
export const PROJECT_BRIEF_MAX_CHARS = 4000;
export const projectBriefSchema = z.string().max(PROJECT_BRIEF_MAX_CHARS);
// `brief` and `defaultMode` left out of an update stay as they are, so a caller that only knows the name cannot erase them.
export const roomInputSchema = z.object({ id: idSchema, name: z.string().trim().min(1), objective: z.string().default(''),
  brief: projectBriefSchema.optional(), defaultMode: discussionModeSchema.optional() }).strict();
export const createRoomInputSchema = roomInputSchema.omit({ id: true });
export const roomConfigurationSchema = z.object({
  id: idSchema, name: z.string().trim().min(1), objective: z.string(), kind: roomKindSchema, brief: projectBriefSchema, defaultMode: discussionModeSchema,
  archivedAt: timestampSchema.nullable(), createdAt: timestampSchema, updatedAt: timestampSchema,
}).strict();
const agentInputObject = z.object({
  id: idSchema, roomId: idSchema, displayName: z.string().trim().min(1), roleTemplateId: z.string().trim().min(1),
  systemPrompt: z.string().default(''), providerId: idSchema.nullable().default(null), modelId: modelIdSchema.nullable().default(null),
  enabled: z.boolean().default(true), displayOrder: sequenceSchema.default(0),
}).strict();
const pairedModelSelection = (input: { providerId: string | null; modelId: string | null }) => (input.providerId === null) === (input.modelId === null);
export const agentInputSchema = agentInputObject.refine(pairedModelSelection, 'Provider and model must be configured together');
export const createAgentInputSchema = agentInputObject.omit({ id: true }).refine(pairedModelSelection, 'Provider and model must be configured together');
export const agentConfigurationSchema = agentInputObject.extend({
  archivedAt: timestampSchema.nullable(), createdAt: timestampSchema, updatedAt: timestampSchema,
  withheldModelId: z.literal(true).optional(),
  /** Never configured: Main runs it on the built-in demo. Choosing a model or changing it in any way ends that. */
  builtInDemo: z.literal(true).optional(),
});

export const configurationIdInputSchema = z.object({ id: idSchema }).strict();
export const listRoomsInputSchema = z.object({ includeArchived: z.boolean().default(false) }).strict();
export const listAgentConfigurationsInputSchema = listRoomsInputSchema.extend({ roomId: idSchema });
export const archiveConfigurationInputSchema = configurationIdInputSchema.extend({ archived: z.boolean().default(true) });
export const reorderAgentsInputSchema = z.object({ roomId: idSchema, agentIds: z.array(idSchema) }).strict()
  .refine((input) => new Set(input.agentIds).size === input.agentIds.length, 'Agent identities must be unique');
export const roomConfigurationsSchema = z.array(roomConfigurationSchema);
/**
 * D167 / D185: a new 独立讨论. Its members are copied from the 常用阵容, or from another 独立讨论 to carry on with the same people,
 * or initialized atomically from a scenario preset (`members` + `defaultMode`) without touching the 常用阵容. A member with no
 * model of their own gets `fallbackModel`, which Main checks like any other choice.
 */
export const standalonePresetMemberSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  roleTemplateId: z.string().trim().min(1).max(120),
  systemPrompt: z.string().max(20000).default(''),
}).strict();
export const createStandaloneInputSchema = z.object({
  fromRoomId: idSchema.optional(),
  fallbackModel: z.object({ providerId: idSchema, modelId: modelIdSchema }).strict().optional(),
  /** D185: optional scenario preset mode and members for atomic standalone room creation. */
  defaultMode: discussionModeSchema.optional(),
  members: z.array(standalonePresetMemberSchema).min(1).max(8).optional(),
}).strict();
export const agentConfigurationsSchema = z.array(agentConfigurationSchema);
export const providerSummariesSchema = z.array(providerSummarySchema);

export const providerKeyStateSchema = z.object({
  providerId: idSchema, keyReference: keyReferenceSchema.nullable(),
  state: z.enum(['missing', 'configured', 'session', 'unavailable']), storage: keyStorageStatusSchema,
}).strict().refine((input) => (input.state === 'missing') === (input.keyReference === null)
  && (input.state !== 'configured' || input.storage.mode === 'secure')
  && (input.state !== 'session' || input.storage.mode === 'memory'), 'Inconsistent key state');
export const providerIdInputSchema = z.object({ providerId: idSchema }).strict();
export const setProviderKeyInputSchema = providerIdInputSchema.extend({ apiKey: z.string().min(1) });
export const providerConnectionTestInputSchema = providerIdInputSchema.extend({ level: connectionLevelSchema, modelId: modelIdSchema.optional(), allowGeneration: z.literal(true).optional() })
  .refine((input) => input.level !== 'generation' || input.modelId !== undefined, 'Generation test requires a model');
export const providerConnectionTestResultSchema = providerIdInputSchema.extend({ result: connectionTestResultSchema });
/**
 * D114: whether each configured model can take part in a discussion now, decided by Main exactly as a send would be.
 * `blockedBy` names the first reason a send would be refused: the Provider is disabled or its configuration is broken,
 * or no usable Key. The limits are the ones a request would use now (D134).
 */
const modelDiscoveryOutcomeSchema = z.enum(['listed', 'unsupported', 'authentication_failed', 'failed']);
export const modelReadinessSchema = z.object({
  modelId: idSchema, contextWindowTokens: z.number().int().positive(), maxOutputTokens: z.number().int().positive(),
  usable: z.boolean(), blockedBy: z.enum(['disabled', 'invalid', 'unsupported', 'key']).nullable(),
  /** D143: the service's own list no longer has it. Nothing is changed; the host decides. */
  delisted: z.boolean().optional(),
  /** D185: whether this model comes from the built-in curated catalog or live account `/models` discovery. */
  source: z.enum(['catalog', 'discovered']).optional(),
}).strict().refine(value => value.usable === (value.blockedBy === null), 'A model is usable exactly when nothing blocks it');
export const refreshModelsInputSchema = providerIdInputSchema.extend({ force: z.boolean().optional() }).strict();
export const refreshModelsResultSchema = providerIdInputSchema.extend({ outcome: z.union([modelDiscoveryOutcomeSchema, z.literal('skipped')]) }).strict();
export const providerReadinessSchema = z.object({
  providerId: idSchema, keyState: z.enum(['missing', 'configured', 'session', 'unavailable', 'none']),
  /** D143: false when the service is not in the built-in catalog: it stays only for its history. */
  supported: z.boolean(),
  /** Where this service's Key and content go. */
  baseUrl: z.string().max(2048).nullable(), models: z.array(modelReadinessSchema).max(512),
  /** D143 / D185: how the last look at the service's own model list went, and how many new models were discovered. */
  discovery: z.object({ outcome: modelDiscoveryOutcomeSchema, checkedAt: z.string().max(64), discoveredCount: z.number().int().min(0).optional() }).strict().nullable().optional(),
}).strict();
export const providerReadinessListSchema = z.array(providerReadinessSchema);

const pageLimitSchema = z.number().int().min(1).max(500).default(100);
export const roomMessageCursorSchema = z.object({ roomId: idSchema, afterKey: sequenceSchema, throughKey: sequenceSchema }).strict()
  .refine((input) => input.afterKey <= input.throughKey, 'Cursor exceeds its upper bound');
export const roomMessagePageInputSchema = z.object({ roomId: idSchema, cursor: roomMessageCursorSchema.optional(), limit: pageLimitSchema }).strict()
  .refine((input) => input.cursor === undefined || input.cursor.roomId === input.roomId, 'Cursor belongs to another room');
export const historyMessageSchema = z.object({
  id: idSchema, roomId: idSchema, runId: idSchema.nullable(), turnId: idSchema.nullable(),
  senderType: z.enum(['user', 'agent', 'system']), senderName: z.string().trim().min(1), content: z.string(),
  status: z.enum(messageStatusValues), sortKey: sequenceSchema.refine((value) => value > 0),
  createdAt: timestampSchema, updatedAt: timestampSchema,
}).strict();
export const roomMessagePageSchema = z.object({ items: z.array(historyMessageSchema), nextCursor: roomMessageCursorSchema.nullable(), hasMore: z.boolean() }).strict()
  .refine((page) => (page.hasMore === (page.nextCursor !== null))
    && (page.nextCursor === null || page.items.length > 0 && page.items.at(-1)!.sortKey === page.nextCursor.afterKey)
    && page.items.every((item, index, items) => item.roomId === items[0].roomId && (index === 0 || item.sortKey > items[index - 1].sortKey)
      && (page.nextCursor === null || item.roomId === page.nextCursor.roomId && item.sortKey <= page.nextCursor.throughKey)), 'Inconsistent message page');

export const roomRunPositionSchema = z.object({ createdAt: timestampSchema, id: idSchema }).strict();
export const compareRunPositions = (left: z.infer<typeof roomRunPositionSchema>, right: z.infer<typeof roomRunPositionSchema>) =>
  left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : compareCodePoints(left.id, right.id);
function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left, c => c.codePointAt(0)!); const b = Array.from(right, c => c.codePointAt(0)!);
  for (let i=0; i<Math.min(a.length,b.length); i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return Math.sign(a.length-b.length);
}
export const roomRunCursorSchema = z.object({ roomId: idSchema, throughRowId: sequenceSchema.refine(n => n > 0), after: roomRunPositionSchema, through: roomRunPositionSchema }).strict()
  .refine((input) => compareRunPositions(input.after, input.through) <= 0, 'Cursor exceeds its upper bound');
export const roomRunPageInputSchema = z.object({ roomId: idSchema, cursor: roomRunCursorSchema.optional(), limit: pageLimitSchema }).strict()
  .refine((input) => input.cursor === undefined || input.cursor.roomId === input.roomId, 'Cursor belongs to another room');
export const runSummarySchema = z.object({
  id: idSchema, roomId: idSchema, status: z.enum(runStatusValues), task: z.string().nullable(), createdAt: timestampSchema, updatedAt: timestampSchema,
  /** D180: optional concise title shown in sidebar and search before falling back to task. */
  title: z.string().trim().min(1).max(80).optional(),
  /** D146: the Run stopped at its duration limit rather than failing. */
  durationStop: z.literal(true).optional(),
  /** D149: a group chat, which waits for the host when it has nothing to say. */
  groupChat: z.literal(true).optional(),
  /** D185: optional branch provenance when this discussion was forked from another Run. */
  forkedFromRunId: idSchema.optional(),
  forkedAtMessageNumber: z.number().int().min(1).optional(),
}).strict();
/** D167: one 独立讨论 as the sidebar lists it: its room, its discussion and who took part, in speaking order. */
export const standaloneDiscussionSchema = z.object({ room: roomConfigurationSchema, run: runSummarySchema, members: z.array(z.string()).max(64) }).strict()
  .refine(item => item.room.kind === 'standalone' && item.run.roomId === item.room.id, 'Inconsistent standalone discussion');
export const standaloneDiscussionsSchema = z.array(standaloneDiscussionSchema);
export const roomRunPageSchema = z.object({ items: z.array(runSummarySchema), nextCursor: roomRunCursorSchema.nullable(), hasMore: z.boolean() }).strict()
  .refine((page) => (page.hasMore === (page.nextCursor !== null))
    && (page.nextCursor === null || page.items.length > 0 && compareRunPositions(page.items.at(-1)!,page.nextCursor.after) === 0)
    && page.items.every((item, index, items) => item.roomId === items[0].roomId && (index === 0 || compareRunPositions(items[index - 1], item) < 0)
      && (page.nextCursor === null || item.roomId === page.nextCursor.roomId && compareRunPositions(item, page.nextCursor.through) <= 0)), 'Inconsistent run page');
