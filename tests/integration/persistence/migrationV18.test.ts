// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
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
import { validateDatabase } from '../../../src/main/database/recovery/validateDatabase';

const root = resolve(__dirname, '../../../');
const v1 = readFileSync(join(root, 'src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;
const later = [migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17];
const directories: string[] = [];

afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function createV17Database(): string {
  const directory = mkdtempSync(join(tmpdir(), 'roundtable-v18-'));
  directories.push(directory);
  const path = join(directory, 'old.db');
  const db = new Sqlite(path);
  const timestamp = '2026-11-20T00:00:00.000Z';
  db.exec(v1);
  db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations VALUES(1, ?)').run(timestamp);
  db.prepare('INSERT INTO rooms(id,name,objective,created_at,updated_at) VALUES(?,?,?,?,?)').run('project-a', '项目 A', '', timestamp, timestamp);
  later.forEach((migration, index) => {
    db.exec(migration);
    db.prepare('INSERT INTO schema_migrations VALUES(?, ?)').run(index + 2, timestamp);
  });
  db.prepare("INSERT INTO rooms(id,name,objective,kind,default_mode,created_at,updated_at) VALUES('standalone-a','独立讨论','','standalone','group-chat',?,?)")
    .run(timestamp, timestamp);
  db.prepare("INSERT INTO workflow_runs(id,room_id,status,workflow_snapshot,task,created_at,updated_at) VALUES('project-run','project-a','completed','{}','项目开场目标：试点先做两所学校',?,?)")
    .run(timestamp, timestamp);
  db.prepare("INSERT INTO workflow_runs(id,room_id,status,workflow_snapshot,task,created_at,updated_at) VALUES('project-next-run','project-a','idle','{}','   ',?,?)")
    .run(timestamp, timestamp);
  db.prepare("INSERT INTO workflow_runs(id,room_id,status,workflow_snapshot,task,created_at,updated_at) VALUES('standalone-run','standalone-a','completed','{}','独立讨论开场问题',?,?)")
    .run(timestamp, timestamp);
  db.close();
  return path;
}

function seedValidArtifact(raw: Sqlite.Database, id: string, runId: string, roomId: string, timestamp: string): string {
  const artifactId = `${id}-artifact`;
  const versionId = `${id}-version`;
  raw.prepare('INSERT INTO artifacts(id,run_id,room_id,kind,client_request_id,created_at) VALUES(?,?,?,?,?,?)')
    .run(artifactId, runId, roomId, 'minutes', `${id}-artifact-request`, timestamp);
  raw.prepare(`INSERT INTO artifact_versions(id,artifact_id,run_id,version_number,origin,parent_version_id,client_request_id,agent_id,validation,raw_output,content_json,issues_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(versionId, artifactId, runId, 1, 'generate', null, `${id}-version-request`, 'agent', 'pending', '', null, null, timestamp, timestamp);
  raw.prepare(`INSERT INTO artifact_requests(request_id,version_id,run_id,agent_id,status,finish_reason,input_snapshot,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(`${id}-request`, versionId, runId, 'agent', 'generating', null, JSON.stringify({ requestId: `${id}-request` }), timestamp, timestamp);
  raw.prepare("UPDATE artifact_requests SET status='completed',updated_at=? WHERE request_id=?").run(timestamp, `${id}-request`);
  raw.prepare("UPDATE artifact_versions SET validation='valid',content_json=?,updated_at=? WHERE id=?").run('{"title":"会议纪要"}', timestamp, versionId);
  return versionId;
}

describe('migration 18: memory and project artifact references', () => {
  it('upgrades a v17 database and creates isolated memory and artifact reference tables', async () => {
    const path = createV17Database();
    const database = new Database(path);
    await database.initialize();
    const raw = new Sqlite(path, { readonly: true });
    try {
      expect(validateDatabase(raw).schemaVersion).toBe(19);
      expect(raw.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('memory_settings','project_memory_settings','memories','discussion_artifact_refs') ORDER BY name").pluck().all())
        .toEqual(['discussion_artifact_refs', 'memories', 'memory_settings', 'project_memory_settings']);
      expect(raw.prepare('SELECT id,enabled FROM memory_settings').all()).toEqual([{ id: 1, enabled: 1 }]);
      expect(raw.prepare('SELECT project_room_id,use_global_memory FROM project_memory_settings').all()).toEqual([{ project_room_id: 'project-a', use_global_memory: 1 }]);
    } finally {
      raw.close();
      database.close();
    }
  });

  it('keeps memory sources and project artifact references inside their declared scope', async () => {
    const path = createV17Database();
    const database = new Database(path);
    await database.initialize();
    const raw = new Sqlite(path);
    const timestamp = '2026-11-20T00:01:00.000Z';
    try {
      database.insertMessage({ id: 'project-message', roomId: 'project-a', runId: 'project-run', senderType: 'user', senderName: '主持人', content: '试点先做两所学校', status: 'completed' });
      database.insertMessage({ id: 'standalone-message', roomId: 'standalone-a', runId: 'standalone-run', senderType: 'user', senderName: '主持人', content: '独立讨论内容', status: 'completed' });

      raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('global-memory', 'global', null, '主持人希望回复简短。', 'message', 'project-a', null, 'project-message', timestamp, timestamp);
      raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('project-memory', 'project', 'project-a', '试点先做两所学校。', 'message', 'project-a', null, 'project-message', timestamp, timestamp);
      raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('task-project-memory', 'project', 'project-a', '开场目标：试点先做两所学校。', 'task', 'project-a', 'project-run', null, timestamp, timestamp);
      raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('task-global-memory', 'global', null, '独立讨论开场偏好。', 'task', 'standalone-a', 'standalone-run', null, timestamp, timestamp);
      raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('manual-memory', 'global', null, '主持人手动补充的偏好。', 'manual', null, null, null, timestamp, timestamp);

      expect(database.getMemory('task-project-memory')).toMatchObject({
        id: 'task-project-memory',
        scope: 'project',
        projectRoomId: 'project-a',
        sourceType: 'task',
        sourceRoomId: 'project-a',
        sourceRunId: 'project-run',
        sourceMessageId: null,
        sourceContext: {
          discussionName: '项目 A',
          messageId: 'project-run',
          messagePreview: '项目开场目标：试点先做两所学校',
          messageCreatedAt: '2026-11-20T00:00:00.000Z',
        },
      });
      expect(database.listMemories({ scope: 'project', projectRoomId: 'project-a' }).find(item => item.id === 'task-project-memory')?.sourceContext)
        .toMatchObject({ discussionName: '项目 A', messageId: 'project-run', messagePreview: '项目开场目标：试点先做两所学校' });

      expect(() => raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('bad-scope', 'project', 'standalone-a', '越界项目记忆', 'message', 'standalone-a', null, 'standalone-message', timestamp, timestamp)).toThrow();
      expect(() => raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('bad-source', 'project', 'project-a', '错误来源', 'message', 'standalone-a', null, 'standalone-message', timestamp, timestamp)).toThrow();
      expect(() => raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('bad-task-room', 'project', 'project-a', '跨房间任务来源', 'task', 'project-a', 'standalone-run', null, timestamp, timestamp)).toThrow();
      expect(() => raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('bad-task-empty', 'project', 'project-a', '空任务不能当来源', 'task', 'project-a', 'project-next-run', null, timestamp, timestamp)).toThrow();
      expect(() => raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('bad-task-standalone', 'project', 'standalone-a', '独立讨论不能写项目任务记忆', 'task', 'standalone-a', 'standalone-run', null, timestamp, timestamp)).toThrow();
      expect(() => raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('bad-task-both', 'global', null, '任务记忆不能同时带消息ID', 'task', 'project-a', 'project-run', 'project-message', timestamp, timestamp)).toThrow();
      expect(() => raw.prepare(`INSERT INTO memories(id,scope,project_room_id,content,source_type,source_room_id,source_run_id,source_message_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run('bad-manual', 'global', null, '手动记忆不能带伪来源', 'manual', 'project-a', null, 'project-message', timestamp, timestamp)).toThrow();
      expect(() => raw.prepare('INSERT INTO project_memory_settings(project_room_id,use_global_memory,updated_at) VALUES(?,?,?)').run('standalone-a', 0, timestamp)).toThrow();
      expect(validateDatabase(raw).schemaVersion).toBe(19);

      const projectVersion = seedValidArtifact(raw, 'project', 'project-run', 'project-a', timestamp);
      const standaloneVersion = seedValidArtifact(raw, 'standalone', 'standalone-run', 'standalone-a', timestamp);
      raw.prepare('INSERT INTO discussion_artifact_refs(run_id,project_room_id,artifact_version_id,created_at) VALUES(?,?,?,?)')
        .run('project-next-run', 'project-a', projectVersion, timestamp);
      expect(() => raw.prepare('INSERT INTO discussion_artifact_refs(run_id,project_room_id,artifact_version_id,created_at) VALUES(?,?,?,?)')
        .run('standalone-run', 'project-a', projectVersion, timestamp)).toThrow();
      expect(() => raw.prepare('INSERT INTO discussion_artifact_refs(run_id,project_room_id,artifact_version_id,created_at) VALUES(?,?,?,?)')
        .run('project-next-run', 'project-a', standaloneVersion, timestamp)).toThrow();
      expect(raw.prepare('SELECT run_id,project_room_id,artifact_version_id FROM discussion_artifact_refs').all()).toEqual([
        { run_id: 'project-next-run', project_room_id: 'project-a', artifact_version_id: projectVersion },
      ]);
    } finally {
      raw.close();
      database.close();
    }
  });
});
