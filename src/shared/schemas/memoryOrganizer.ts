import { z } from 'zod';
import { idSchema } from './common';
import { memoryScopeSchema } from './memory';

export const memoryOrganizerCandidateSchema = z.object({
  action: z.enum(['create', 'update', 'discard']),
  sourceMessageId: idSchema,
  scope: memoryScopeSchema,
  content: z.string().trim().min(1).max(2000),
  memoryId: idSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.action === 'update' && !value.memoryId) ctx.addIssue({ code: 'custom', path: ['memoryId'], message: 'update requires memoryId' });
  if (value.action !== 'update' && value.memoryId) ctx.addIssue({ code: 'custom', path: ['memoryId'], message: 'only update accepts memoryId' });
});
export const memoryOrganizerOutputSchema = z.object({ candidates: z.array(memoryOrganizerCandidateSchema).max(128) }).strict();
export type MemoryOrganizerOutput = z.infer<typeof memoryOrganizerOutputSchema>;
