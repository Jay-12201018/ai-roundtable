import { z } from 'zod';
import { idSchema } from './common';
import { messageSnapshotSchema } from './run';

export const createDemoInputSchema = z.string().trim().min(1);
export const createDemoResultSchema = z.object({ roomId: idSchema }).strict();
export const roomMessageSchema = messageSnapshotSchema.extend({
  roomId: idSchema, runId: idSchema, turnId: idSchema.optional(),
  senderType: z.enum(['agent', 'user', 'system']),
}).strict();
export const roomMessagesSchema = z.array(roomMessageSchema);

/** D182: bounded payload for background-completion native desktop notifications. */
export const notifyInputSchema = z.object({
  title: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(200),
}).strict();
export type NotifyInput = z.infer<typeof notifyInputSchema>;
