import { z } from 'zod';
import { idSchema, timestampSchema } from './common';
import { artifactKindSchema } from './artifact';

/** Safe private-use markers wrapping matched terms in snippets; rendered as React <mark> without innerHTML. */
export const SEARCH_MARK_OPEN = '\uE000';
export const SEARCH_MARK_CLOSE = '\uE001';

export const searchQueryInputSchema = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(50).optional(),
  includeArchived: z.boolean().optional(),
}).strict();

export const searchHitKindValues = ['message', 'artifact'] as const;
export const searchHitSchema = z.object({
  kind: z.enum(searchHitKindValues),
  runId: idSchema,
  roomId: idSchema,
  roomName: z.string().min(1).max(200),
  roomKind: z.enum(['project', 'standalone']),
  runTitle: z.string().min(1).max(200),
  messageId: idSchema.optional(),
  slotId: idSchema.optional(),
  messageNumber: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  senderName: z.string().max(200).optional(),
  artifactId: idSchema.optional(),
  versionId: idSchema.optional(),
  artifactKind: artifactKindSchema.optional(),
  artifactTitle: z.string().max(200).optional(),
  snippet: z.string().max(400),
  updatedAt: timestampSchema,
}).strict();

export const searchQueryResultSchema = z.object({
  query: z.string().min(1).max(200),
  hits: z.array(searchHitSchema).max(50),
}).strict();

export type SearchQueryInput = z.infer<typeof searchQueryInputSchema>;
export type SearchHitKind = (typeof searchHitKindValues)[number];
export type SearchHit = z.infer<typeof searchHitSchema>;
export type SearchQueryResult = z.infer<typeof searchQueryResultSchema>;
