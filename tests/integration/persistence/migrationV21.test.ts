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
import { migration20 } from '../../../src/main/database/migrations/v20';
import { validateDatabase } from '../../../src/main/database/recovery/validateDatabase';

const v1 = readFileSync(resolve(__dirname, '../../../src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;
const prior = [migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17, migration18, migration19, migration20];

describe('migration 21 (D183 FTS5 full-text search index)', () => {
  it('upgrades a v20 database, backfills active messages into FTS5, skips streaming deltas, and syncs finalized updates', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'roundtable-v21-'));
    const path = join(directory, 'roundtable.sqlite');
    const timestamp = '2026-12-07T00:00:00.000Z';
    const old = new Sqlite(path);
    old.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);');
    old.exec(v1);
    old.prepare('INSERT INTO schema_migrations VALUES(1,?)').run(timestamp);
    old.prepare('INSERT INTO rooms(id,name,objective,created_at,updated_at) VALUES(?,?,?,?,?)').run('room', '校园项目', '', timestamp, timestamp);
    old.prepare('INSERT INTO agents(id,room_id,display_name,role_template_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('agent', 'room', '林舟', 'draft', timestamp, timestamp);
    old.prepare('INSERT INTO workflow_runs(id,room_id,status,workflow_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('run', 'room', 'completed', '{}', timestamp, timestamp);
    old.prepare('INSERT INTO turns(id,run_id,agent_id,status,request_id,turn_index,partial_content,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run('turn', 'run', 'agent', 'completed', 'request', 0, '', timestamp, timestamp);
    old.prepare('INSERT INTO messages(id,room_id,run_id,turn_id,sender_type,sender_name,content,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run('msg-1', 'room', 'run', 'turn', 'agent', '林舟', '建议先在宿舍楼试点并设置超时赔付兜底机制。', 'completed', timestamp, timestamp);
    prior.forEach((migration, index) => { old.exec(migration); old.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(index + 2, timestamp); });
    old.close();

    const db = new Database(path);
    await db.initialize();
    try {
      const ftsHits = db.searchIndexedMessages({ query: '超时赔付', limit: 10, includeArchived: false });
      expect(ftsHits).toHaveLength(1);
      expect(ftsHits[0]).toMatchObject({ messageId: 'msg-1', runId: 'run', roomId: 'room', senderName: '林舟' });

      const shortHits = db.searchIndexedMessages({ query: '兜底', limit: 10, includeArchived: false });
      expect(shortHits).toHaveLength(1);
      expect(shortHits[0]?.messageId).toBe('msg-1');

      // Streaming message is NOT indexed until finalized.
      db.insertMessage({ id: 'msg-stream', roomId: 'room', runId: 'run', senderType: 'agent', senderName: '阿哲', content: '流式草稿唯一关键字', status: 'streaming' });
      expect(db.searchIndexedMessages({ query: '流式草稿唯一', limit: 10, includeArchived: false })).toEqual([]);
      db.updateMessage('msg-stream', '流式定稿唯一关键字', 'completed');
      expect(db.searchIndexedMessages({ query: '流式定稿唯一', limit: 10, includeArchived: false })).toHaveLength(1);

      const raw = new Sqlite(path, { readonly: true });
      try {
        expect(validateDatabase(raw).schemaVersion).toBe(25);
      } finally {
        raw.close();
      }
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
