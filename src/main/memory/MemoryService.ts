import { randomUUID } from 'node:crypto';
import { ContractError } from '../../shared/contracts/errors';
import { MEMORY_MAX_COUNT, memoryCreateInputSchema, memoryDeleteInputSchema, memoryListInputSchema, memoryUpdateInputSchema, type Memory, type MemoryCreateInput, type MemoryListInput, type MemorySettings, type ProjectMemorySettings } from '../../shared/schemas/memory';
import type { Database } from '../database/Database';

/** Main owns memory scope decisions. Renderer and model text never choose the room that a memory can enter. */
export class MemoryService {
  constructor(private readonly database: Database) {}

  getSettings(): MemorySettings {
    return this.database.getMemorySettings();
  }

  setEnabled(enabled: boolean): MemorySettings {
    if (typeof enabled !== 'boolean') throw new ContractError('invalid_input');
    return this.database.setMemoryEnabled(enabled);
  }

  getProjectSettings(projectRoomId: string): ProjectMemorySettings {
    const room = this.database.getRoomConfiguration(projectRoomId);
    if (!room || room.kind !== 'project') throw new ContractError('invalid_input');
    return this.database.getProjectMemorySettings(projectRoomId)!;
  }

  setProjectUseGlobalMemory(projectRoomId: string, useGlobalMemory: boolean): ProjectMemorySettings {
    if (typeof useGlobalMemory !== 'boolean') throw new ContractError('invalid_input');
    this.getProjectSettings(projectRoomId);
    return this.database.setProjectUseGlobalMemory(projectRoomId, useGlobalMemory)!;
  }

  list(input: MemoryListInput = {}): Memory[] {
    const parsed = memoryListInputSchema.parse(input);
    if (parsed.scope === 'project') this.getProjectSettings(parsed.projectRoomId!);
    return this.database.listMemories(parsed);
  }

  listForContext(roomId: string): Memory[] {
    const room = this.database.getRoomConfiguration(roomId);
    if (!room) throw new ContractError('not_found');
    if (!this.getSettings().enabled) return [];
    if (room.kind !== 'project') return this.database.listMemories({ scope: 'global' });
    const projectSettings = this.getProjectSettings(roomId);
    const global = projectSettings.useGlobalMemory ? this.database.listMemories({ scope: 'global' }) : [];
    return [...global, ...this.database.listMemories({ scope: 'project', projectRoomId: roomId })];
  }

  create(input: MemoryCreateInput): Memory {
    const parsed = memoryCreateInputSchema.parse(input);
    if (parsed.scope === 'project') this.getProjectSettings(parsed.projectRoomId!);
    if (parsed.sourceType === 'message') {
      if (parsed.scope === 'project' && parsed.sourceRoomId !== parsed.projectRoomId) throw new ContractError('invalid_input');
      const source = this.database.getMessage(parsed.sourceMessageId!);
      if (!source || source.roomId !== parsed.sourceRoomId || source.senderType !== 'user') throw new ContractError('invalid_input');
    } else if (parsed.sourceType === 'task') {
      if (parsed.scope === 'project' && parsed.sourceRoomId !== parsed.projectRoomId) throw new ContractError('invalid_input');
      const run = this.database.getRun(parsed.sourceRunId!);
      if (!run || run.roomId !== parsed.sourceRoomId || !run.task?.trim()) throw new ContractError('invalid_input');
    }
    const existing = this.database.listMemories({ scope: parsed.scope, ...(parsed.scope === 'project' ? { projectRoomId: parsed.projectRoomId } : {}) });
    if (existing.length >= MEMORY_MAX_COUNT) throw new ContractError('invalid_input');
    const created = this.database.insertMemory({
      id: randomUUID(), scope: parsed.scope, projectRoomId: parsed.projectRoomId ?? null, content: parsed.content,
      sourceType: parsed.sourceType, sourceRoomId: parsed.sourceRoomId ?? null, sourceRunId: parsed.sourceRunId ?? null, sourceMessageId: parsed.sourceMessageId ?? null,
    });
    return created;
  }

  update(input: { id: string; content: string }): Memory {
    const parsed = memoryUpdateInputSchema.parse(input);
    const updated = this.database.updateMemoryContent(parsed.id, parsed.content);
    if (!updated) throw new ContractError('not_found');
    return updated;
  }

  updateWithSource(id: string, content: string, sourceRoomId: string, sourceMessageId: string): Memory {
    const current = this.database.getMemory(id);
    const source = this.database.getMessage(sourceMessageId);
    if (!current || !source || source.roomId !== sourceRoomId || source.senderType !== 'user') throw new ContractError('invalid_input');
    if (current.scope === 'project' && current.projectRoomId !== sourceRoomId) throw new ContractError('invalid_input');
    const updated = this.database.updateMemoryWithSource(id, content, sourceRoomId, sourceMessageId);
    if (!updated) throw new ContractError('not_found');
    return updated;
  }

  updateWithTaskSource(id: string, content: string, sourceRoomId: string, sourceRunId: string): Memory {
    const current = this.database.getMemory(id);
    const run = this.database.getRun(sourceRunId);
    if (!current || !run || run.roomId !== sourceRoomId || !run.task?.trim()) throw new ContractError('invalid_input');
    if (current.scope === 'project' && current.projectRoomId !== sourceRoomId) throw new ContractError('invalid_input');
    const updated = this.database.updateMemoryWithTaskSource(id, content, sourceRoomId, sourceRunId);
    if (!updated) throw new ContractError('not_found');
    return updated;
  }

  createFromApprovedMessage(input: MemoryCreateInput): Memory {
    const parsed = memoryCreateInputSchema.parse({ ...input, sourceType: 'message' });
    if (parsed.scope === 'project') this.getProjectSettings(parsed.projectRoomId!);
    const source = this.database.getMessage(parsed.sourceMessageId!);
    if (!source || source.roomId !== parsed.sourceRoomId || source.senderType !== 'user') throw new ContractError('invalid_input');
    const existing = this.database.listMemories({ scope: parsed.scope, ...(parsed.scope === 'project' ? { projectRoomId: parsed.projectRoomId } : {}) });
    if (existing.length >= MEMORY_MAX_COUNT) throw new ContractError('invalid_input');
    return this.database.insertMemory({ id: randomUUID(), scope: parsed.scope, projectRoomId: parsed.projectRoomId ?? null, content: parsed.content,
      sourceType: 'message', sourceRoomId: parsed.sourceRoomId!, sourceRunId: null, sourceMessageId: parsed.sourceMessageId! });
  }

  createFromApprovedTask(input: MemoryCreateInput): Memory {
    const parsed = memoryCreateInputSchema.parse({ ...input, sourceType: 'task' });
    if (parsed.scope === 'project') this.getProjectSettings(parsed.projectRoomId!);
    if (parsed.scope === 'project' && parsed.sourceRoomId !== parsed.projectRoomId) throw new ContractError('invalid_input');
    const run = this.database.getRun(parsed.sourceRunId!);
    if (!run || run.roomId !== parsed.sourceRoomId || !run.task?.trim()) throw new ContractError('invalid_input');
    const existing = this.database.listMemories({ scope: parsed.scope, ...(parsed.scope === 'project' ? { projectRoomId: parsed.projectRoomId } : {}) });
    if (existing.length >= MEMORY_MAX_COUNT) throw new ContractError('invalid_input');
    return this.database.insertMemory({ id: randomUUID(), scope: parsed.scope, projectRoomId: parsed.projectRoomId ?? null, content: parsed.content,
      sourceType: 'task', sourceRoomId: parsed.sourceRoomId!, sourceRunId: parsed.sourceRunId!, sourceMessageId: null });
  }

  delete(id: string): void {
    const parsed = memoryDeleteInputSchema.parse({ id });
    if (!this.database.getMemory(parsed.id)) throw new ContractError('not_found');
    this.database.deleteMemory(parsed.id);
  }
}
