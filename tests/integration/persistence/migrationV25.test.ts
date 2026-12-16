// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { Database, LINEUP_ROOM_ID } from '../../../src/main/database/Database';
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
import { starterTemplates } from '../../../src/renderer/features/rooms/templates';
import { SCENARIO_PRESETS } from '../../../src/shared/scenarios';

const v1 = readFileSync(resolve(__dirname, '../../../src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;
const prior = [
  migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9,
  migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17,
  migration18, migration19, migration20, migration21, migration22, migration23, migration24,
];
const timestamp = '2026-12-10T00:00:00.000Z';

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createV24Database(prefix: string): { path: string; raw: Sqlite.Database } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  const path = join(dir, 'ai-roundtable.db');
  const seed = new Sqlite(path);
  seed.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);');
  seed.exec(v1);
  seed.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)').run(timestamp);
  prior.forEach((sql, index) => {
    seed.exec(sql);
    seed.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(index + 2, timestamp);
  });
  return { path, raw: seed };
}

describe('migration 25 (D191 remove persona names, switch default lineup to pure functional roles)', () => {
  it('upgrades v24 losslessly, preserves selected models/order on untouched lineup, leaves projects/standalone/history untouched, and produces a recoverable backup', async () => {
    const { path, raw: seed } = createV24Database('roundtable-v25-');
    try {
      // Configure a provider and assign models & custom order on untouched lineup members.
      seed.prepare(
        "INSERT INTO providers(id,name,type,base_url,enabled,is_default,default_model_id,custom_models_json,key_revision,created_at,updated_at) VALUES('ds','DeepSeek','compatible','https://api.deepseek.com',1,1,'deepseek-flash','[]',0,?,?)",
      ).run(timestamp, timestamp);
      seed.prepare("UPDATE agents SET provider_id='ds', model_id='deepseek-flash', display_order=2 WHERE id='roundtable-lineup-member-1'").run();
      seed.prepare("UPDATE agents SET provider_id='ds', model_id='deepseek-v4-pro', display_order=0 WHERE id='roundtable-lineup-member-2'").run();
      seed.prepare("UPDATE agents SET display_order=1 WHERE id='roundtable-lineup-member-3'").run();

      // Seed a user project whose member even matches migration-17 persona name/prompt verbatim.
      seed.prepare("INSERT INTO rooms(id,name,objective,created_at,updated_at,kind) VALUES('project-1','老项目','',?,?,'project')").run(timestamp, timestamp);
      seed.prepare(
        "INSERT INTO agents(id,room_id,display_name,role_template_id,provider_id,model_id,system_prompt,enabled,display_order,created_at,updated_at,configuration_version) VALUES('proj-m1','project-1','林舟','产品','ds','deepseek-flash','你叫林舟，性格稳重。看问题先想用户要什么、值不值得做，再谈怎么做；拿主意时说清取舍。',1,0,?,?,1)",
      ).run(timestamp, timestamp);

      // Seed a standalone room and a completed discussion with historical messages and members_snapshot.
      seed.prepare("INSERT INTO rooms(id,name,objective,created_at,updated_at,kind) VALUES('standalone-1','老独立讨论','',?,?,'standalone')").run(timestamp, timestamp);
      seed.prepare(
        "INSERT INTO agents(id,room_id,display_name,role_template_id,provider_id,model_id,system_prompt,enabled,display_order,created_at,updated_at,configuration_version) VALUES('st-m1','standalone-1','阿哲','工程','ds','deepseek-flash','你叫阿哲，爱挑刺。',1,0,?,?,1)",
      ).run(timestamp, timestamp);
      const snapshotMembers = JSON.stringify([
        { agentId: 'st-m1', displayName: '阿哲', roleTemplateId: '工程', systemPrompt: '你叫阿哲，爱挑刺。', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 0 },
        { agentId: 'proj-m1', displayName: '林舟', roleTemplateId: '产品', systemPrompt: '你叫林舟，性格稳重。', providerId: 'ds', modelId: 'deepseek-flash', displayOrder: 1 },
      ]);
      seed.prepare(
        "INSERT INTO workflow_runs(id,room_id,status,workflow_snapshot,task,members_snapshot,next_turn_index,elapsed_execution_ms,created_at,updated_at) VALUES('run-old','standalone-1','completed','{}','历史议题',?,1,120,?,?)",
      ).run(snapshotMembers, timestamp, timestamp);
      seed.prepare(
        "INSERT INTO turns(id,run_id,agent_id,status,request_id,turn_index,partial_content,created_at,updated_at) VALUES('turn-old','run-old','st-m1','completed','req-old',0,'',?,?)",
      ).run(timestamp, timestamp);
      seed.prepare(
        "INSERT INTO messages(id,room_id,run_id,turn_id,sender_type,sender_name,content,status,created_at,updated_at,sort_key) VALUES('msg-old','standalone-1','run-old','turn-old','agent','阿哲','历史发言保留原名。','completed',?,?,1)",
      ).run(timestamp, timestamp);
      seed.prepare(
        "INSERT INTO message_versions(message_id,run_id,slot_id,version_number,origin) VALUES('msg-old','run-old','turn-old',1,'original')",
      ).run();
      seed.prepare(
        "INSERT INTO message_slots(slot_id,run_id,turn_id,active_message_id,updated_at) VALUES('turn-old','run-old','turn-old','msg-old',?)",
      ).run(timestamp);
      seed.prepare("UPDATE persistence_counters SET value=1 WHERE name='message'").run();
      expect(validateDatabase(seed).schemaVersion).toBe(24);
    } finally {
      seed.close();
    }

    const db = new Database(path);
    try {
      await db.initialize();
      await db.initialize(); // idempotent reopen/re-init

      const raw = new Sqlite(path, { readonly: true });
      try {
        expect(validateDatabase(raw).schemaVersion).toBe(25);
        const receipt = raw.prepare('SELECT id, version FROM schema_backups ORDER BY id DESC LIMIT 1').get() as { id: number; version: number };
        expect(receipt.version).toBe(24);
        const restored = await db.prepareRegisteredRestore(receipt.id);
        const restoredRaw = new Sqlite(restored.path, { readonly: true });
        try {
          expect(validateDatabase(restoredRaw).schemaVersion).toBe(24);
          const oldLineup = restoredRaw
            .prepare("SELECT id, display_name FROM agents WHERE room_id='roundtable-lineup' ORDER BY id")
            .all() as Array<{ id: string; display_name: string }>;
          expect(oldLineup).toEqual([
            { id: 'roundtable-lineup-member-1', display_name: '林舟' },
            { id: 'roundtable-lineup-member-2', display_name: '阿哲' },
            { id: 'roundtable-lineup-member-3', display_name: '小雨' },
          ]);
        } finally {
          restoredRaw.close();
        }
      } finally {
        raw.close();
      }

      // Untouched lineup rows are upgraded in place, preserving models & display_order, matching starterTemplates verbatim.
      const lineupRows = db.listAgentConfigurations(LINEUP_ROOM_ID).sort((a, b) => a.id.localeCompare(b.id));
      expect(lineupRows.map(a => ({
        id: a.id,
        name: a.displayName,
        role: a.roleTemplateId,
        prompt: a.systemPrompt,
        providerId: a.providerId,
        modelId: a.modelId,
        order: a.displayOrder,
      }))).toEqual([
        {
          id: 'roundtable-lineup-member-1',
          name: starterTemplates[0]!.name,
          role: starterTemplates[0]!.role,
          prompt: starterTemplates[0]!.prompt,
          providerId: 'ds',
          modelId: 'deepseek-flash',
          order: 2,
        },
        {
          id: 'roundtable-lineup-member-2',
          name: starterTemplates[1]!.name,
          role: starterTemplates[1]!.role,
          prompt: starterTemplates[1]!.prompt,
          providerId: 'ds',
          modelId: 'deepseek-v4-pro',
          order: 0,
        },
        {
          id: 'roundtable-lineup-member-3',
          name: starterTemplates[2]!.name,
          role: starterTemplates[2]!.role,
          prompt: starterTemplates[2]!.prompt,
          providerId: null,
          modelId: null,
          order: 1,
        },
      ]);

      // Existing user project, standalone room, historical message, and members_snapshot are 100% untouched.
      expect(db.listAgentConfigurations('project-1').map(a => [a.displayName, a.roleTemplateId, a.systemPrompt])).toEqual([
        ['林舟', '产品', '你叫林舟，性格稳重。看问题先想用户要什么、值不值得做，再谈怎么做；拿主意时说清取舍。'],
      ]);
      expect(db.listAgentConfigurations('standalone-1').map(a => [a.displayName, a.roleTemplateId, a.systemPrompt])).toEqual([
        ['阿哲', '工程', '你叫阿哲，爱挑刺。'],
      ]);
      expect(db.getMessage('msg-old')).toMatchObject({ senderName: '阿哲', content: '历史发言保留原名。' });
      const oldRun = db.getRun('run-old');
      expect(oldRun?.membersSnapshot?.map(m => m.displayName)).toEqual(['阿哲', '林舟']);
    } finally {
      db.close();
    }
  });

  it('never overwrites lineup members whose display_name, role_template_id, or system_prompt was customized by the user', async () => {
    const { path, raw: seed } = createV24Database('roundtable-v25-custom-');
    try {
      // member-1: customized display_name only
      seed.prepare("UPDATE agents SET display_name='老林' WHERE id='roundtable-lineup-member-1'").run();
      // member-2: customized system_prompt only (keeps display_name='阿哲' and role_template_id='工程')
      seed.prepare("UPDATE agents SET system_prompt='自定义工程视角，先看成本。' WHERE id='roundtable-lineup-member-2'").run();
      // member-3: customized role_template_id only (keeps display_name='小雨' and original prompt)
      seed.prepare("UPDATE agents SET role_template_id='复盘' WHERE id='roundtable-lineup-member-3'").run();
    } finally {
      seed.close();
    }

    const db = new Database(path);
    try {
      await db.initialize();
      const rows = db.listAgentConfigurations(LINEUP_ROOM_ID);
      expect(rows.map(r => [r.id, r.displayName, r.roleTemplateId, r.systemPrompt])).toEqual([
        ['roundtable-lineup-member-1', '老林', '产品', '你叫林舟，性格稳重。看问题先想用户要什么、值不值得做，再谈怎么做；拿主意时说清取舍。'],
        ['roundtable-lineup-member-2', '阿哲', '工程', '自定义工程视角，先看成本。'],
        ['roundtable-lineup-member-3', '小雨', '复盘', '你叫小雨，爱总结。大家真的说散了才帮忙理一理：定了什么、还差什么、下一步是什么。被问到看法时先说你自己的看法，不拿小结代替。不抢话，没什么可理的时候就不理。'],
      ]);
    } finally {
      db.close();
    }

    // Partial customization: only customized rows stay untouched, untouched ones still migrate.
    const { path: partialPath, raw: partialSeed } = createV24Database('roundtable-v25-partial-');
    try {
      partialSeed.prepare("UPDATE agents SET display_name='首席产品' WHERE id='roundtable-lineup-member-1'").run();
    } finally {
      partialSeed.close();
    }
    const partialDb = new Database(partialPath);
    try {
      await partialDb.initialize();
      expect(partialDb.listAgentConfigurations(LINEUP_ROOM_ID).map(r => [r.displayName, r.roleTemplateId]))
        .toEqual([['首席产品', '产品'], ['工程', '工程'], ['总结', '总结']]);
    } finally {
      partialDb.close();
    }
  });

  it('initializes fresh databases with default lineup 产品 / 工程 / 总结 matching starterTemplates and pure functional scenario presets', () => {
    const db = new Database(':memory:');
    try {
      db.initialize();
      const raw = (db as unknown as { db: Sqlite.Database }).db;
      expect(validateDatabase(raw).schemaVersion).toBe(25);
      const lineup = db.listAgentConfigurations(LINEUP_ROOM_ID);
      expect(lineup.map(a => a.displayName)).toEqual(['产品', '工程', '总结']);
      expect(lineup.map(a => ({
        name: a.displayName,
        role: a.roleTemplateId,
        prompt: a.systemPrompt,
      }))).toEqual(starterTemplates.map(t => ({
        name: t.name,
        role: t.role,
        prompt: t.prompt,
      })));

      // Scenario presets carry pure functional roles (displayName === roleTemplateId, zero persona prompts).
      for (const preset of SCENARIO_PRESETS) {
        for (const member of preset.members) {
          expect(member.displayName).toBe(member.roleTemplateId);
          expect(member.systemPrompt).not.toMatch(/你叫/u);
        }
      }
    } finally {
      db.close();
    }
  });
});
