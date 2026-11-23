import { z } from 'zod';
import { idSchema, timestampSchema } from './common';

export const memoryScopeSchema = z.enum(['global', 'project']);
export const memorySourceTypeSchema = z.enum(['message', 'manual']);
export const memorySourceContextSchema = z.object({
  discussionName: z.string().trim().min(1),
  messageId: idSchema,
  messagePreview: z.string(),
  messageCreatedAt: timestampSchema,
}).strict();
export const MEMORY_MAX_CHARS = 2000;
export const MEMORY_MAX_COUNT = 128;

export const memorySettingsSchema = z.object({ enabled: z.boolean() }).strict();
export const projectMemorySettingsSchema = z.object({ projectRoomId: idSchema, useGlobalMemory: z.boolean() }).strict();
export const memorySchema = z.object({
  id: idSchema,
  scope: memoryScopeSchema,
  projectRoomId: idSchema.nullable(),
  content: z.string().trim().min(1).max(MEMORY_MAX_CHARS),
  sourceType: memorySourceTypeSchema,
  sourceRoomId: idSchema.nullable(),
  sourceMessageId: idSchema.nullable(),
  sourceContext: memorySourceContextSchema.optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
}).strict();

const memoryCreateObject = z.object({
  scope: memoryScopeSchema,
  projectRoomId: idSchema.optional(),
  content: z.string().trim().min(1).max(MEMORY_MAX_CHARS),
  sourceType: memorySourceTypeSchema,
  sourceRoomId: idSchema.optional(),
  sourceMessageId: idSchema.optional(),
}).strict();

export const memoryCreateInputSchema = memoryCreateObject.superRefine((input, context) => {
  if ((input.scope === 'project') !== (input.projectRoomId !== undefined)) context.addIssue({ code: 'custom', path: ['projectRoomId'], message: 'Project memories need a project room' });
  const hasMessageSource = input.sourceRoomId !== undefined || input.sourceMessageId !== undefined;
  if ((input.sourceType === 'message') !== hasMessageSource || input.sourceType === 'message' && input.sourceRoomId === undefined || input.sourceType === 'message' && input.sourceMessageId === undefined) {
    context.addIssue({ code: 'custom', path: ['sourceMessageId'], message: 'Message memories need a source message' });
  }
});

export const memoryListInputSchema = z.object({ scope: memoryScopeSchema.optional(), projectRoomId: idSchema.optional() }).strict()
  .refine(input => input.scope !== 'project' || input.projectRoomId !== undefined, 'Project memory lists need a project room');
export const memoryUpdateInputSchema = z.object({ id: idSchema, content: z.string().trim().min(1).max(MEMORY_MAX_CHARS) }).strict();
export const memoryDeleteInputSchema = z.object({ id: idSchema }).strict();

export type Memory = z.infer<typeof memorySchema>;
export type MemorySettings = z.infer<typeof memorySettingsSchema>;
export type ProjectMemorySettings = z.infer<typeof projectMemorySettingsSchema>;
export type MemoryCreateInput = z.input<typeof memoryCreateInputSchema>;
export type MemoryListInput = z.input<typeof memoryListInputSchema>;
export type MemoryUpdateInput = z.input<typeof memoryUpdateInputSchema>;
