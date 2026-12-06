// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Sqlite from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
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
import { migration19 } from '../../../src/main/database/migrations/v19';
import { validateDatabase } from '../../../src/main/database/recovery/validateDatabase';

const v1 = readFileSync(resolve(__dirname, '../../../src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;
const prior = [migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17, migration18, migration19];

describe('migration 20 (D180 run title + D181 message reasoning)', () => {
  it('upgrades a v19 database cleanly, preserves existing rows, and persists run titles and reasoning text', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'roundtable-v20-'));
    const path = join(directory, 'roundtable.sqlite');
    const timestamp = '2026-12-06T00:00:00.000Z';
    const old = new Sqlite(path);
    old.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);');
    old.exec(v1);
    old.prepare('INSERT INTO schema_migrations VALUES(1,?)').run(timestamp);
    old.prepare('INSERT INTO rooms(id,name,objective,created_at,updated_at) VALUES(?,?,?,?,?)').run('room', '测试项目', '', timestamp, timestamp);
    old.prepare('INSERT INTO agents(id,room_id,display_name,role_template_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('agent', 'room', '成员', 'draft', timestamp, timestamp);
    old.prepare('INSERT INTO workflow_runs(id,room_id,status,workflow_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('run', 'room', 'completed', '{}', timestamp, timestamp);
    old.prepare('INSERT INTO turns(id,run_id,agent_id,status,request_id,turn_index,partial_content,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run('turn', 'run', 'agent', 'completed', 'request', 0, '', timestamp, timestamp);
    old.prepare('INSERT INTO messages(id,room_id,run_id,turn_id,sender_type,sender_name,content,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('message', 'room', 'run', 'turn', 'agent', '成员', '原有内容', 'completed', timestamp, timestamp);
    prior.forEach((migration, index) => { old.exec(migration); old.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(index + 2, timestamp); });
    old.close();

    const db = new Database(path);
    await db.initialize();
    try {
      expect(db.getRun('run')?.title).toBeUndefined();
      expect(db.getMessage('message')?.reasoning).toBeUndefined();
      expect(db.updateRunTitle('run', '精炼标题', { onlyIfUnset: true })).toBe(true);
      expect(db.updateRunTitle('run', '不覆盖已有标题', { onlyIfUnset: true })).toBe(false);
      expect(db.getRun('run')?.title).toBe('精炼标题');
      expect(db.updateRunTitle('run', '主持人改名')).toBe(true);
      expect(db.getRun('run')?.title).toBe('主持人改名');
      db.updateMessageReasoning('message', '先比较方案利弊，再给出结论。');
      expect(db.getMessage('message')?.reasoning).toBe('先比较方案利弊，再给出结论。');
      const raw = new Sqlite(path, { readonly: true });
      try {
        expect(validateDatabase(raw).schemaVersion).toBe(20);
      } finally {
        raw.close();
      }
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
