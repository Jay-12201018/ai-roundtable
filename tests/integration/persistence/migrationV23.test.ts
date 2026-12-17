// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Sqlite from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { validateDatabase } from '../../../src/main/database/recovery/validateDatabase';
import { SCENARIO_PRESETS } from '../../../src/shared/scenarios';
import { discoverable, serviceCatalog } from '../../../src/shared/serviceCatalog';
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

const v1 = readFileSync(resolve(__dirname, '../../../src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;
const prior = [migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17, migration18, migration19, migration20, migration21, migration22];

describe('migration 23 (D185 branch forking, scenario standalone creation, catalog freshness)', () => {
  it('upgrades v22 losslessly, atomically forks standalone & project runs without duplicating usage, and supports scenario standalone creation', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'roundtable-v23-'));
    const path = join(directory, 'ai-roundtable.db');
    try {
      const seed = new Sqlite(path);
      try {
        seed.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);');
        seed.exec(v1);
        seed.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)').run('2026-10-01T00:00:00.000Z');
        prior.forEach((sql, index) => {
          seed.exec(sql);
          seed.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(index + 2, '2026-10-01T00:00:00.000Z');
        });
      } finally {
        seed.close();
      }

      const db = new Database(path);
      try {
        await db.initialize();
        const raw = new Sqlite(path, { readonly: true });
        try {
          expect(validateDatabase(raw).schemaVersion).toBe(26);
        } finally {
          raw.close();
        }

        // Scenario standalone creation leaves global lineup untouched.
        const lineupBefore = db.listAgentConfigurations('roundtable-lineup');
        const preset = SCENARIO_PRESETS[0]!;
        let seq = 0;
        const standalone = db.createStandalone({ defaultMode: preset.recommendedMode, members: [...preset.members] }, () => `id-${++seq}`);
        expect(standalone.kind).toBe('standalone');
        expect(standalone.defaultMode).toBe(preset.recommendedMode);
        const clonedAgents = db.listAgentConfigurations(standalone.id);
        expect(clonedAgents.map(a => a.displayName)).toEqual(preset.members.map(m => m.displayName));
        expect(db.listAgentConfigurations('roundtable-lineup').map(a => a.displayName)).toEqual(lineupBefore.map(a => a.displayName));

        // Seed a completed standalone discussion with 3 messages (agent -> user -> agent) + 1 usage row.
        const membersSnapshot = clonedAgents.map((a, idx) => ({
          agentId: a.id, displayName: a.displayName, roleTemplateId: a.roleTemplateId,
          systemPrompt: a.systemPrompt, providerId: null, modelId: 'mock', displayOrder: idx,
        }));
        db.insertRun({
          id: 'run-orig', roomId: standalone.id, status: 'completed',
          workflowSnapshot: { templateId: 'group-chat', groupChat: true, members: [clonedAgents[0]!.id] },
          task: '评审支付回调幂等设计', membersSnapshot, nextTurnIndex: 0, elapsedExecutionMs: 1200,
        });
        db.updateRunTitle('run-orig', '支付回调幂等评审');
        db.insertTurn({ id: 'turn-1', runId: 'run-orig', agentId: clonedAgents[0]!.id, status: 'completed', requestId: 'req-1', turnIndex: 0 });
        db.insertMessage({ id: 'msg-1', roomId: standalone.id, runId: 'run-orig', turnId: 'turn-1', senderType: 'agent', senderName: clonedAgents[0]!.displayName, content: '建议方案 A：数据库唯一键兜底。', status: 'completed' });
        db.updateMessageReasoning('msg-1', '先分析唯一键幂等约束');
        db.createAttempt({ requestId: 'req-1', runId: 'run-orig', turnId: 'turn-1', messageId: 'msg-1', attemptIndex: 0, status: 'running', inputSnapshot: { requestId: 'req-1', modelId: 'mock', outputTokenLimit: 1024, messages: [{ role: 'user', content: 'hi' }] } });
        db.updateAttempt('req-1', { status: 'completed', finishReason: 'stop' });
        db.insertMessage({ id: 'msg-2', roomId: standalone.id, runId: 'run-orig', senderType: 'user', senderName: '主持人', content: '如果走消息队列去重呢？', status: 'completed' });
        db.insertTurn({ id: 'turn-2', runId: 'run-orig', agentId: clonedAgents[1]!.id, status: 'completed', requestId: 'req-2', turnIndex: 1 });
        db.insertMessage({ id: 'msg-3', roomId: standalone.id, runId: 'run-orig', turnId: 'turn-2', senderType: 'agent', senderName: clonedAgents[1]!.displayName, content: '队列去重仍需落库幂等。', status: 'completed' });
        db.createAttempt({ requestId: 'req-2', runId: 'run-orig', turnId: 'turn-2', messageId: 'msg-3', attemptIndex: 0, status: 'running', inputSnapshot: { requestId: 'req-2', modelId: 'mock', outputTokenLimit: 1024, messages: [{ role: 'user', content: 'hi2' }] } });
        db.updateAttempt('req-2', { status: 'completed', finishReason: 'stop' });

        // Fork at message #2 (user interjection): keeps #1 and #2, drops #3, remaps standalone room & agents.
        const forked = db.forkRunFromMessage({ sourceRunId: 'run-orig', targetMessageId: 'msg-2' });
        expect(forked.roomKind).toBe('standalone');
        expect(forked.roomId).not.toBe(standalone.id);
        expect(forked.forkedAtMessageNumber).toBe(2);
        expect(forked.title).toBe('支付回调幂等评审（分支）');

        const forkedSnap = db.readRunSnapshot(forked.runId);
        expect(forkedSnap.run.status).toBe('completed');
        expect(forkedSnap.run.nextTurnIndex).toBe(1);
        expect(forkedSnap.messages).toHaveLength(2);
        expect(forkedSnap.messages[0]?.reasoning).toBe('先分析唯一键幂等约束');
        expect(forkedSnap.messages[1]?.content).toBe('如果走消息队列去重呢？');
        expect(forkedSnap.turns).toHaveLength(1);
        expect(forkedSnap.attempts).toHaveLength(1);
        expect(forkedSnap.usage).toEqual([]);
        expect(forkedSnap.forkedFrom).toEqual({
          runId: 'run-orig',
          roomId: standalone.id,
          title: '支付回调幂等评审',
          messageId: 'msg-2',
          messageNumber: 2,
        });
        // Original run untouched.
        expect(db.readRunSnapshot('run-orig').messages).toHaveLength(3);
      } finally {
        db.close();
      }

      const verify = new Sqlite(path, { readonly: true });
      try {
        expect(validateDatabase(verify).schemaVersion).toBe(26);
      } finally {
        verify.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('broadens catalog freshness patterns while still filtering non-chat media models', () => {
    const byId = (id: string) => serviceCatalog.find(item => item.id === id)!;
    expect(discoverable(byId('doubao'), 'doubao-1-5-pro-32k')).toBe(true);
    expect(discoverable(byId('doubao'), 'doubao-seedream-5-0-260128')).toBe(false);
    expect(discoverable(byId('doubao'), 'doubao-seedance-2-5-260628')).toBe(false);
    expect(discoverable(byId('qwen'), 'qwq-plus')).toBe(true);
    expect(discoverable(byId('kimi'), 'moonshot-v1-128k')).toBe(true);
    expect(discoverable(byId('minimax'), 'MiniMax-Text-01')).toBe(true);
    expect(discoverable(byId('minimax'), 'MiniMax-Speech-02')).toBe(false);
  });
});
