// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Sqlite from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { validateDatabase } from '../../../src/main/database/recovery/validateDatabase';
import { migration2 } from '../../../src/main/database/migrations/v2';
import { migration3 } from '../../../src/main/database/migrations/v3';
import { migration4 } from '../../../src/main/database/migrations/v4';
import { migration5 } from '../../../src/main/database/migrations/v5';
import { migration6 } from '../../../src/main/database/migrations/v6';
import { migration7 } from '../../../src/main/database/migrations/v7';
import { migration8 } from '../../../src/main/database/migrations/v8';
import { migration9 } from '../../../src/main/database/migrations/v9';
import { migration10 } from '../../../src/main/database/migrations/v10';
import { migration11 } from '../../../src/main/database/migrations/v11';
import { migration12 } from '../../../src/main/database/migrations/v12';
import { migration13 } from '../../../src/main/database/migrations/v13';
import { migration14 } from '../../../src/main/database/migrations/v14';
import { migration15 } from '../../../src/main/database/migrations/v15';
import { migration16 } from '../../../src/main/database/migrations/v16';
import { migration17 } from '../../../src/main/database/migrations/v17';
import { migration18 } from '../../../src/main/database/migrations/v18';

const v1 = readFileSync(resolve(__dirname, '../../../src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;
const prior = [migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17, migration18];
const timestamp = '2026-11-30T00:00:00.000Z';

describe('migration 19 memory organizer audit', () => {
  it('upgrades a v18 database and preserves old request usage rows', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'roundtable-v19-'));
    const path = join(directory, 'old.db');
    const old = new Sqlite(path);
    old.exec(v1);
    old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    old.prepare('INSERT INTO schema_migrations VALUES(1,?)').run(timestamp);
    old.prepare('INSERT INTO rooms VALUES(?,?,?,?,?)').run('room', '旧项目', '', timestamp, timestamp);
    old.prepare('INSERT INTO agents(id,room_id,display_name,role_template_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('agent', 'room', '成员', 'role', timestamp, timestamp);
    old.prepare('INSERT INTO workflow_runs(id,room_id,status,workflow_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('run', 'room', 'completed', '{}', timestamp, timestamp);
    old.prepare('INSERT INTO turns(id,run_id,agent_id,status,request_id,turn_index,partial_content,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run('turn', 'run', 'agent', 'completed', 'request', 0, '', timestamp, timestamp);
    old.prepare('INSERT INTO messages(id,room_id,run_id,turn_id,sender_type,sender_name,content,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('message', 'room', 'run', 'turn', 'agent', '成员', '旧消息', 'completed', timestamp, timestamp);
    prior.forEach((migration, index) => { old.exec(migration); old.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(index + 2, timestamp); });
    old.prepare('INSERT INTO request_usage(request_id,run_id,agent_id,provider_id,model_id,kind,state,input_tokens,output_tokens,cache_hit_tokens,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('request', 'run', 'agent', 'provider', 'model', 'turn', 'in_flight', null, null, null, timestamp, timestamp);
    old.prepare("UPDATE request_usage SET state='reported',input_tokens=10,output_tokens=2,cache_hit_tokens=1 WHERE request_id='request'").run();
    old.close();

    const db = new Database(path); await db.initialize();
    try {
      const raw = (db as unknown as { db: { prepare(sql: string): { get(): unknown; all(): unknown[] } } }).db;
      expect(raw.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).toEqual({ version: 19 });
      expect(raw.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='memory_organizer_requests'").get()).toEqual({ name: 'memory_organizer_requests' });
      expect(raw.prepare('SELECT request_id,kind,state,input_tokens,output_tokens FROM request_usage').all()).toEqual([{ request_id: 'request', kind: 'turn', state: 'reported', input_tokens: 10, output_tokens: 2 }]);
    } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
  });

  it('marks in-flight memory organizer requests as interrupted and usage as unknown on startup recovery', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'roundtable-v19-recovery-'));
    const path = join(directory, 'recovery.db');
    const db = new Database(path);
    await db.initialize();
    try {
      const room = db.createRoom({ id: 'project-recovery', name: '恢复项目', objective: '' });
      db.insertAgent({ id: 'agent-recovery', roomId: room.id, displayName: '成员', roleTemplateId: 'role', displayOrder: 0 });
      db.insertRun({ id: 'run-recovery', roomId: room.id, status: 'completed', workflowSnapshot: {} });
      db.insertMemoryOrganizerRequest({
        requestId: 'memory-req-1',
        runId: 'run-recovery',
        agentId: 'agent-recovery',
        providerId: 'provider',
        modelId: 'fast',
        inputSnapshot: { requestId: 'memory-req-1', modelId: 'fast', messages: [{ role: 'user', content: '整理记忆' }], outputTokenLimit: 1200, agentRole: 'memory-organizer', fastReply: true },
      });
      db.openUsage({
        requestId: 'memory-req-1',
        runId: 'run-recovery',
        agentId: 'agent-recovery',
        providerId: 'provider',
        modelId: 'fast',
        kind: 'memory',
      });
      db.close();

      const reopened = new Database(path);
      await reopened.initialize();
      try {
        reopened.markInFlightRunsInterrupted();
        const raw = (reopened as unknown as { db: Parameters<typeof validateDatabase>[0] }).db;
        expect(raw.prepare('SELECT status FROM memory_organizer_requests WHERE request_id=?').get('memory-req-1')).toEqual({ status: 'interrupted' });
        expect(raw.prepare('SELECT state FROM request_usage WHERE request_id=?').get('memory-req-1')).toEqual({ state: 'unknown' });
        expect(() => validateDatabase(raw)).not.toThrow();
      } finally {
        reopened.close();
      }

      const verified = new Database(path);
      await verified.initialize();
      try {
        const raw = (verified as unknown as { db: Parameters<typeof validateDatabase>[0] }).db;
        expect(() => validateDatabase(raw)).not.toThrow();
      } finally {
        verified.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
