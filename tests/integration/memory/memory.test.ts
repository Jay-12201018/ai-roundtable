// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { MemoryService } from '../../../src/main/memory/MemoryService';

type Fixture = { database: Database; memory: MemoryService; projectA: string; projectB: string; standalone: string };

function fixture(): Fixture {
  const database = new Database(':memory:');
  database.initialize();
  const projectA = database.createRoom({ id: 'project-a', name: '项目 A', objective: '' });
  const projectB = database.createRoom({ id: 'project-b', name: '项目 B', objective: '' });
  const raw = (database as unknown as { db: { prepare(sql: string): { run(...values: unknown[]): void } } }).db;
  raw.prepare("INSERT INTO rooms(id,name,objective,kind,default_mode,created_at,updated_at) VALUES('standalone-a','独立讨论','','standalone','group-chat','2026-11-20T00:00:00.000Z','2026-11-20T00:00:00.000Z')").run();
  const standalone = database.getRoomConfiguration('standalone-a')!;
  database.insertRun({ id: 'run-a', roomId: projectA.id, status: 'completed', workflowSnapshot: {} });
  database.insertRun({ id: 'run-b', roomId: projectB.id, status: 'completed', workflowSnapshot: {} });
  database.insertRun({ id: 'run-standalone', roomId: standalone.id, status: 'completed', workflowSnapshot: {} });
  database.insertMessage({ id: 'host-a', roomId: projectA.id, runId: 'run-a', senderType: 'user', senderName: '主持人', content: '项目 A 已定的事' });
  database.insertMessage({ id: 'host-b', roomId: projectB.id, runId: 'run-b', senderType: 'user', senderName: '主持人', content: '项目 B 已定的事' });
  return { database, memory: new MemoryService(database), projectA: projectA.id, projectB: projectB.id, standalone: standalone.id };
}

describe('MemoryService', () => {
  it('injects global and same-project memories while keeping other scopes out', () => {
    const f = fixture();
    try {
      f.memory.create({ scope: 'global', content: '回复简短。', sourceType: 'manual' });
      f.memory.create({ scope: 'project', projectRoomId: f.projectA, content: '项目 A 已定的事。', sourceType: 'message', sourceRoomId: f.projectA, sourceMessageId: 'host-a' });
      f.memory.create({ scope: 'project', projectRoomId: f.projectB, content: '项目 B 已定的事。', sourceType: 'message', sourceRoomId: f.projectB, sourceMessageId: 'host-b' });

      expect(f.memory.listForContext(f.projectA).map(item => item.content)).toEqual(['回复简短。', '项目 A 已定的事。']);
      expect(f.memory.listForContext(f.projectB).map(item => item.content)).toEqual(['回复简短。', '项目 B 已定的事。']);
      expect(f.memory.listForContext(f.standalone).map(item => item.content)).toEqual(['回复简短。']);
    } finally { f.database.close(); }
  });

  it('stops using all memories when the global switch is off and respects a project switch', () => {
    const f = fixture();
    try {
      f.memory.create({ scope: 'global', content: '全局偏好', sourceType: 'manual' });
      f.memory.create({ scope: 'project', projectRoomId: f.projectA, content: '项目决定', sourceType: 'manual' });
      f.memory.setProjectUseGlobalMemory(f.projectA, false);
      expect(f.memory.listForContext(f.projectA).map(item => item.content)).toEqual(['项目决定']);
      f.memory.setEnabled(false);
      expect(f.memory.listForContext(f.projectA)).toEqual([]);
      expect(f.memory.list({ scope: 'global' }).map(item => item.content)).toEqual(['全局偏好']);
      f.memory.setEnabled(true);
      expect(f.memory.listForContext(f.projectA).map(item => item.content)).toEqual(['项目决定']);
    } finally { f.database.close(); }
  });

  it('allows host management of memory content and retains message provenance', () => {
    const f = fixture();
    try {
      const created = f.memory.create({ scope: 'global', content: '旧内容', sourceType: 'message', sourceRoomId: f.projectA, sourceMessageId: 'host-a' });
      expect(created.sourceType).toBe('message');
      expect(created.sourceMessageId).toBe('host-a');
      expect(created.sourceContext).toEqual(expect.objectContaining({
        discussionName: '项目 A', messageId: 'host-a', messagePreview: '项目 A 已定的事', messageCreatedAt: expect.any(String),
      }));
      const updated = f.memory.update({ id: created.id, content: '新内容' });
      expect(updated).toMatchObject({ id: created.id, content: '新内容', sourceMessageId: 'host-a' });
      expect(updated.sourceContext?.discussionName).toBe('项目 A');
      f.memory.delete(created.id);
      expect(f.memory.list({ scope: 'global' })).toEqual([]);
    } finally { f.database.close(); }
  });

  it('rejects a member message as provenance for a saved memory', () => {
    const f = fixture();
    try {
      f.database.insertMessage({ id: 'agent-a', roomId: f.projectA, runId: 'run-a', senderType: 'agent', senderName: '成员', content: '成员说的话' });
      expect(() => f.memory.create({ scope: 'global', content: '不应保存', sourceType: 'message', sourceRoomId: f.projectA, sourceMessageId: 'agent-a' }))
        .toThrowError(expect.objectContaining({ code: 'invalid_input' }));
    } finally { f.database.close(); }
  });

  it('rejects a project memory sourced from another project', () => {
    const f = fixture();
    try {
      expect(() => f.memory.create({ scope: 'project', projectRoomId: f.projectA, content: '越界', sourceType: 'message', sourceRoomId: f.projectB, sourceMessageId: 'host-b' }))
        .toThrowError(expect.objectContaining({ code: 'invalid_input' }));
    } finally { f.database.close(); }
  });

  it('rejects the memory that would exceed the context count bound', () => {
    const f = fixture();
    try {
      for (let index = 0; index < 128; index++) f.memory.create({ scope: 'global', content: `偏好 ${index}`, sourceType: 'manual' });
      expect(() => f.memory.create({ scope: 'global', content: '第 129 条', sourceType: 'manual' }))
        .toThrowError(expect.objectContaining({ code: 'invalid_input' }));
      expect(f.memory.list({ scope: 'global' })).toHaveLength(128);
    } finally { f.database.close(); }
  });
});
