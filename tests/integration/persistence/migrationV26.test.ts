// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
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
import { migration19 } from '../../../src/main/database/migrations/v19';
import { migration20 } from '../../../src/main/database/migrations/v20';
import { migration21 } from '../../../src/main/database/migrations/v21';
import { migration22 } from '../../../src/main/database/migrations/v22';
import { migration23 } from '../../../src/main/database/migrations/v23';
import { migration24 } from '../../../src/main/database/migrations/v24';
import { migration25 } from '../../../src/main/database/migrations/v25';

const v1 = readFileSync(resolve(__dirname, '../../../src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;
const prior = [
  migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9,
  migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17,
  migration18, migration19, migration20, migration21, migration22, migration23, migration24, migration25,
];
const timestamp = '2026-12-17T00:00:00.000Z';

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createV25Database(prefix: string): { path: string; raw: Sqlite.Database } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  const path = join(dir, 'ai-roundtable.db');
  const seed = new Sqlite(path);
  seed.pragma('foreign_keys = ON');
  seed.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);');
  seed.exec(v1);
  seed.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)').run(timestamp);
  prior.forEach((sql, index) => {
    seed.exec(sql);
    seed.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(index + 2, timestamp);
  });
  return { path, raw: seed };
}

describe('migration 26 (D193 extend artifacts.kind CHECK constraint to allow adr)', () => {
  it('upgrades a populated v25 database cleanly, preserves existing artifacts & FKs, restores foreign_keys=ON, and allows adr inserts', async () => {
    const { path, raw: seed } = createV25Database('roundtable-v26-upgrade-');
    try {
      seed.prepare('INSERT INTO rooms(id,name,objective,kind,brief,default_mode,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run('room-1', '架构项目', '', 'project', '', 'group-chat', timestamp, timestamp);
      seed.prepare('INSERT INTO agents(id,room_id,display_name,role_template_id,system_prompt,enabled,display_order,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run('agent-1', 'room-1', '总结', '总结', '', 1, 0, timestamp, timestamp);
      seed.prepare('INSERT INTO workflow_runs(id,room_id,status,mode,workflow_snapshot,max_turns,max_duration_ms,output_token_limit,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run('run-1', 'room-1', 'completed', 'automatic', '{}', 12, 300000, 8192, timestamp, timestamp);
      seed.prepare('INSERT INTO messages(id,room_id,run_id,sender_type,sender_name,content,status,sort_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run('msg-1', 'room-1', 'run-1', 'user', '主持人', '请评估方案 O1 和 O2', 'completed', 1, timestamp, timestamp);
      seed.prepare("UPDATE persistence_counters SET value = 1 WHERE name = 'message'").run();
      seed.prepare('INSERT INTO message_slots(slot_id,run_id,turn_id,active_message_id,updated_at) VALUES(?,?,?,?,?)')
        .run('msg-1', 'run-1', null, 'msg-1', timestamp);
      seed.prepare('INSERT INTO message_versions(message_id,run_id,slot_id,version_number,origin,action_id,basis_json) VALUES(?,?,?,?,?,?,?)')
        .run('msg-1', 'run-1', 'msg-1', 1, 'original', null, null);

      // Existing v25 artifact + valid version + source (referenced by FK)
      seed.prepare('INSERT INTO artifacts(id,run_id,room_id,kind,client_request_id,created_at) VALUES(?,?,?,?,?,?)')
        .run('art-old', 'run-1', 'room-1', 'minutes', 'creq-old', timestamp);
      const minutesJson = JSON.stringify({
        title: '旧版会议纪要',
        summary: '讨论了架构方案。',
        participants: ['主持人', '总结'],
        conclusions: [{ text: '保留现有契约。', sources: [1] }],
        decisions: [],
        openIssues: [],
      });
      seed.prepare('INSERT INTO artifact_versions(id,artifact_id,run_id,version_number,origin,parent_version_id,client_request_id,agent_id,validation,raw_output,content_json,issues_json,empty_reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run('ver-old', 'art-old', 'run-1', 1, 'generate', null, 'creq-old-v1', 'agent-1', 'pending', '', null, null, null, timestamp, timestamp);
      seed.prepare('INSERT INTO artifact_sources(version_id,message_id,run_id,position) VALUES(?,?,?,?)')
        .run('ver-old', 'msg-1', 'run-1', 0);
      seed.prepare('INSERT INTO artifact_requests(request_id,version_id,run_id,agent_id,status,input_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run('req-old', 'ver-old', 'run-1', 'agent-1', 'generating', JSON.stringify({ requestId: 'req-old', modelId: 'mock', messages: [{ role: 'user', content: 'hi' }] }), timestamp, timestamp);
      seed.prepare('UPDATE artifact_versions SET raw_output=?,updated_at=? WHERE id=?')
        .run(minutesJson, timestamp, 'ver-old');
      seed.prepare("UPDATE artifact_requests SET status='completed',finish_reason='stop',updated_at=? WHERE request_id=?")
        .run(timestamp, 'req-old');
      seed.prepare('UPDATE artifact_versions SET validation=?,content_json=?,updated_at=? WHERE id=?')
        .run('valid', minutesJson, timestamp, 'ver-old');

      // On v25, inserting kind='adr' must still be rejected by old CHECK constraint.
      expect(() => seed.prepare('INSERT INTO artifacts(id,run_id,room_id,kind,client_request_id,created_at) VALUES(?,?,?,?,?,?)')
        .run('art-blocked', 'run-1', 'room-1', 'adr', 'creq-blocked', timestamp)).toThrow(/CHECK constraint failed/i);
      expect(validateDatabase(seed).schemaVersion).toBe(25);
    } finally {
      seed.close();
    }

    const db = new Database(path);
    try {
      await db.initialize();
      const raw = db['db'] as Sqlite.Database;
      expect(raw.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(raw.pragma('foreign_key_check')).toEqual([]);
      expect(validateDatabase(raw).schemaVersion).toBe(26);

      // Verify artifact_versions FK still points at `artifacts` (not `artifacts_v26`)
      const fkTargets = (raw.pragma('foreign_key_list(artifact_versions)') as Array<{ table: string }>).map(row => row.table);
      expect(fkTargets).toContain('artifacts');
      expect(fkTargets).not.toContain('artifacts_v26');

      // Existing artifact, version, and FTS entry preserved intact
      expect(db.listArtifacts('run-1').map(a => ({ id: a.id, kind: a.kind, versions: a.versions.length }))).toEqual([
        { id: 'art-old', kind: 'minutes', versions: 1 },
      ]);
      expect(raw.prepare("SELECT count(*) FROM artifacts_fts WHERE version_id='ver-old'").pluck().get()).toBe(1);

      // Immutability & append-only triggers remain active on rebuilt artifacts table
      expect(() => raw.prepare("UPDATE artifacts SET kind='prd' WHERE id='art-old'").run()).toThrow(/immutable/i);
      expect(() => raw.prepare("DELETE FROM artifacts WHERE id='art-old'").run()).toThrow(/append-only/i);

      // Unknown kind still rejected
      expect(() => raw.prepare('INSERT INTO artifacts(id,run_id,room_id,kind,client_request_id,created_at) VALUES(?,?,?,?,?,?)')
        .run('art-bad', 'run-1', 'room-1', 'unknown', 'creq-bad', timestamp)).toThrow(/CHECK constraint failed/i);

      // Inserting a new 'adr' artifact + validated version succeeds and updates artifacts_fts
      db.insertArtifact({ id: 'art-adr', runId: 'run-1', roomId: 'room-1', kind: 'adr', clientRequestId: 'creq-adr' });
      const adrJson = JSON.stringify({
        title: '采用双轨存储方案',
        status: 'accepted',
        context: '需要在保证强一致的同时控制迁移风险。',
        options: [
          { id: 'O1', name: '方案一', summary: '原地重建表', pros: ['结构干净'], cons: ['需校验外键'], supporters: ['工程'], sources: [1] },
        ],
        decision: { chosenOptionId: 'O1', statement: '采纳 O1 原地安全重建', rationale: '遵循 SQLite 官方 12 步规范且零数据丢失', decidedBy: '主持人', sources: [1] },
        consequences: { positive: ['兼容所有现有产物能力'], negative: ['需覆盖老库升级测试'], revisitConditions: ['产物类型超过 10 种时再评估外置表'] },
      });
      db.insertArtifactVersion({ id: 'ver-adr', artifactId: 'art-adr', runId: 'run-1', origin: 'generate', clientRequestId: 'creq-adr-v1', agentId: 'agent-1', sources: ['msg-1'] });
      db.insertArtifactRequest({ requestId: 'req-adr', versionId: 'ver-adr', runId: 'run-1', agentId: 'agent-1', inputSnapshot: { requestId: 'req-adr', modelId: 'mock', messages: [{ role: 'user', content: 'adr' }] } });
      db.setArtifactOutput('ver-adr', adrJson);
      db.finishArtifactRequest('req-adr', 'completed', 'stop');
      db.validateArtifactVersion('ver-adr', { contentJson: adrJson });

      expect(validateDatabase(raw).schemaVersion).toBe(26);
      expect(raw.prepare("SELECT kind, title FROM artifacts_fts WHERE version_id='ver-adr'").get()).toEqual({
        kind: 'adr',
        title: '采用双轨存储方案',
      });

      // Backup from pre-v26 restores cleanly as v25
      const backupId = raw.prepare('SELECT id FROM schema_backups ORDER BY id DESC LIMIT 1').pluck().get() as number;
      const restored = await db.prepareRegisteredRestore(backupId);
      const restoredRaw = new Sqlite(restored.path, { readonly: true });
      try {
        expect(validateDatabase(restoredRaw).schemaVersion).toBe(25);
      } finally {
        restoredRaw.close();
        rmSync(restored.directory, { recursive: true, force: true });
      }
    } finally {
      db.close();
    }
  });
});
