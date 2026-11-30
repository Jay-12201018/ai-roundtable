// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { MemoryOrganizer } from '../../../src/main/memory/MemoryOrganizer';
import { MemoryService } from '../../../src/main/memory/MemoryService';
import { validateDatabase } from '../../../src/main/database/recovery/validateDatabase';

describe('MemoryOrganizer', () => {
  it('keeps only host-approved sources and records memory usage', async () => {
    const db = new Database(':memory:'); db.initialize();
    try {
      const room = db.createRoom({ id: 'project', name: '项目', objective: '' });
      db.insertRun({ id: 'run', roomId: room.id, status: 'completed', workflowSnapshot: {}, membersSnapshot: [{ agentId: 'agent', displayName: '成员', providerId: 'provider', modelId: 'fast', roleTemplateId: 'role', systemPrompt: '', displayOrder: 0 }] as never });
      db.insertMessage({ id: 'member-a', roomId: room.id, runId: 'run', senderType: 'agent', senderName: '成员 A', content: '提案 A' });
      db.insertMessage({ id: 'member-b', roomId: room.id, runId: 'run', senderType: 'agent', senderName: '成员 B', content: '提案 B' });
      db.insertMessage({ id: 'host', roomId: room.id, runId: 'run', senderType: 'user', senderName: '主持人', content: '好的' });
      const adapter = { streamChat: async function* () { yield { type: 'start', requestId: 'x' }; yield { type: 'text_delta', requestId: 'x', text: JSON.stringify({ candidates: [{ action: 'create', sourceMessageId: 'member-a', scope: 'project', content: '不应保存' }, { action: 'create', sourceMessageId: 'member-b', scope: 'project', content: '应保存' }] }) }; yield { type: 'finish', requestId: 'x', reason: 'stop' }; yield { type: 'usage', requestId: 'x', inputTokens: 1, outputTokens: 1 }; } };
      const registry = { scheduleCandidates: () => [{ providerId: 'provider', modelId: 'fast' }], checkGeneration: () => {}, getAdapter: () => adapter } as never;
      await new MemoryOrganizer(db, registry).organize('run');
      expect(db.listMemories({ scope: 'project', projectRoomId: room.id })).toMatchObject([{ content: '应保存', sourceMessageId: 'host' }]);
      expect(db.listAllUsage().map(row => row.usage.kind)).toEqual(['memory']);
      expect(() => validateDatabase((db as unknown as { db: Parameters<typeof validateDatabase>[0] }).db)).not.toThrow();
    } finally { db.close(); }
  });
  it('does not organize or call a provider when memory is disabled', async () => {
    const db = new Database(':memory:'); db.initialize();
    try {
      const room = db.createRoom({ id: 'standalone', name: '独立讨论', objective: '' });
      db.insertRun({ id: 'run-disabled', roomId: room.id, status: 'completed', workflowSnapshot: {}, membersSnapshot: [{ agentId: 'agent', displayName: '成员', providerId: 'provider', modelId: 'fast', roleTemplateId: 'role', systemPrompt: '', displayOrder: 0 }] as never });
      db.setMemoryEnabled(false);
      const registry = { scheduleCandidates: () => [{ providerId: 'provider', modelId: 'fast' }], checkGeneration: () => { throw new Error('provider should not be called'); }, getAdapter: () => { throw new Error('provider should not be called'); } } as never;
      await new MemoryOrganizer(db, registry).organize('run-disabled');
      expect(db.listAllUsage()).toEqual([]);
      expect(db.listMemories()).toEqual([]);
    } finally { db.close(); }
  });

  it('requires the service layer to receive a host message as the persisted source', () => {
    const db = new Database(':memory:'); db.initialize();
    try {
      const room = db.createRoom({ id: 'project-source', name: '项目', objective: '' });
      const runId = 'run-source';
      db.insertRun({ id: runId, roomId: room.id, status: 'completed', workflowSnapshot: {} });
      db.insertMessage({ id: 'member-source', roomId: room.id, runId, senderType: 'agent', senderName: '成员', content: '成员提案' });
      const memory = new MemoryService(db);
      expect(() => memory.createFromApprovedMessage({ scope: 'project', projectRoomId: room.id, content: '提案', sourceType: 'message', sourceRoomId: room.id, sourceMessageId: 'member-source' })).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
    } finally { db.close(); }
  });

  it('updates an existing memory with the approved message as the new source', async () => {
    const db = new Database(':memory:'); db.initialize();
    try {
      const room = db.createRoom({ id: 'project-update', name: '项目', objective: '' });
      db.insertRun({ id: 'run-update', roomId: room.id, status: 'completed', workflowSnapshot: {}, membersSnapshot: [{ agentId: 'agent', displayName: '成员', providerId: 'provider', modelId: 'fast', roleTemplateId: 'role', systemPrompt: '', displayOrder: 0 }] as never });
      db.insertMessage({ id: 'host-update', roomId: room.id, runId: 'run-update', senderType: 'user', senderName: '主持人', content: '改为每周复盘' });
      const old = new MemoryService(db).create({ scope: 'project', projectRoomId: room.id, content: '每月复盘', sourceType: 'manual' });
      const adapter = { streamChat: async function* () { yield { type: 'text_delta', requestId: 'x', text: JSON.stringify({ candidates: [{ action: 'update', memoryId: old.id, sourceMessageId: 'host-update', scope: 'project', content: '每周复盘' }] }) }; } };
      const registry = { scheduleCandidates: () => [{ providerId: 'provider', modelId: 'fast' }], checkGeneration: () => {}, getAdapter: () => adapter } as never;
      await new MemoryOrganizer(db, registry).organize('run-update');
      expect(db.getMemory(old.id)).toMatchObject({ content: '每周复盘', sourceMessageId: 'host-update' });
    } finally { db.close(); }
  });

  it('resets and cancels the quiet-period timer', async () => {
    vi.useFakeTimers();
    try {
      const db = new Database(':memory:'); db.initialize();
      const room = db.createRoom({ id: 'project-timer', name: '项目', objective: '' });
      db.insertRun({ id: 'run-timer', roomId: room.id, status: 'completed', workflowSnapshot: {}, membersSnapshot: [{ agentId: 'agent', displayName: '成员', providerId: 'provider', modelId: 'fast', roleTemplateId: 'role', systemPrompt: '', displayOrder: 0 }] as never });
      let calls = 0;
      const adapter = { streamChat: async function* () { calls++; yield { type: 'text_delta', requestId: 'x', text: '{"candidates":[]}' }; } };
      const registry = { scheduleCandidates: () => [{ providerId: 'provider', modelId: 'fast' }], checkGeneration: () => {}, getAdapter: () => adapter } as never;
      const organizer = new MemoryOrganizer(db, registry, undefined, 10);
      organizer.schedule('run-timer'); await vi.advanceTimersByTimeAsync(5); organizer.hostMessageArrived('run-timer'); await vi.advanceTimersByTimeAsync(5);
      expect(calls).toBe(0); await vi.advanceTimersByTimeAsync(5); expect(calls).toBe(1);
      organizer.schedule('run-timer'); organizer.cancel('run-timer'); await vi.advanceTimersByTimeAsync(20); expect(calls).toBe(1);
      organizer.shutdown(); db.close();
    } finally { vi.useRealTimers(); }
  });

});
