import { z } from 'zod';
import {
  memoryCreateInputSchema,
  memoryDeleteInputSchema,
  memoryListInputSchema,
  memorySchema,
  memorySettingsSchema,
  memoryUpdateInputSchema,
  projectMemorySettingsSchema,
} from '../schemas/memory';
import { idSchema } from '../schemas/common';

export type Memory = z.infer<typeof memorySchema>;
export type MemorySettings = z.infer<typeof memorySettingsSchema>;
export type ProjectMemorySettings = z.infer<typeof projectMemorySettingsSchema>;
export type MemoryCreateInput = z.input<typeof memoryCreateInputSchema>;
export type MemoryListInput = z.input<typeof memoryListInputSchema>;
export type MemoryUpdateInput = z.input<typeof memoryUpdateInputSchema>;
export type MemoryDeleteInput = z.input<typeof memoryDeleteInputSchema>;

export interface MemoryApiContract {
  getSettings(): Promise<MemorySettings>;
  setEnabled(input: { enabled: boolean }): Promise<MemorySettings>;
  getProjectSettings(input: string): Promise<ProjectMemorySettings>;
  setProjectUseGlobalMemory(input: { projectRoomId: string; useGlobalMemory: boolean }): Promise<ProjectMemorySettings>;
  list(input?: MemoryListInput): Promise<Memory[]>;
  create(input: MemoryCreateInput): Promise<Memory>;
  update(input: MemoryUpdateInput): Promise<Memory>;
  delete(input: MemoryDeleteInput): Promise<void>;
}

export const memoryContracts = {
  getSettings: { input: z.undefined(), output: memorySettingsSchema },
  setEnabled: { input: z.object({ enabled: z.boolean() }).strict(), output: memorySettingsSchema },
  getProjectSettings: { input: idSchema, output: projectMemorySettingsSchema },
  setProjectUseGlobalMemory: { input: z.object({ projectRoomId: idSchema, useGlobalMemory: z.boolean() }).strict(), output: projectMemorySettingsSchema },
  list: { input: memoryListInputSchema.default({}), output: z.array(memorySchema) },
  create: { input: memoryCreateInputSchema, output: memorySchema },
  update: { input: memoryUpdateInputSchema, output: memorySchema },
  delete: { input: memoryDeleteInputSchema, output: z.undefined() },
} as const;
