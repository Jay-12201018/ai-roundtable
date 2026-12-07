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
import { migration19 } from '../../../src/main/database/migrations/v19';
import { migration20 } from '../../../src/main/database/migrations/v20';
import { migration21 } from '../../../src/main/database/migrations/v21';
import { migration22 } from '../../../src/main/database/migrations/v22';
import { migration23 } from '../../../src/main/database/migrations/v23';

const v1 = readFileSync(resolve(__dirname, '../../../src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;
const prior = [migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17, migration18, migration19, migration20, migration21, migration22, migration23];

describe('migration 24 (D186 parallel blind-answer batches and synthesis)', () => {
  it('upgrades v23 losslessly, persists blind batches & analysis, enforces triggers, and recovers in-flight batches on startup', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'roundtable-v24-'));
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
          expect(validateDatabase(raw).schemaVersion).toBe(24);
        } finally {
          raw.close();
        }

        const room = db.createRoom({ id: 'room-blind', name: '盲答测试项目', objective: '' });
        const a1 = db.createAgent({ id: 'ag-1', roomId: room.id, displayName: '林舟', roleTemplateId: '产品', systemPrompt: '', providerId: null, modelId: null, enabled: true, displayOrder: 0 });
        const a2 = db.createAgent({ id: 'ag-2', roomId: room.id, displayName: '阿哲', roleTemplateId: '工程', systemPrompt: '', providerId: null, modelId: null, enabled: true, displayOrder: 1 });
        db.insertRun({
          id: 'run-blind', roomId: room.id, status: 'running',
          workflowSnapshot: { templateId: 'group-chat', version: 1 },
          task: '登录方式选手机号还是邮箱？',
          membersSnapshot: [
            { agentId: a1.id, displayName: a1.displayName, roleTemplateId: a1.roleTemplateId, systemPrompt: '', providerId: null, modelId: 'mock', displayOrder: 0 },
            { agentId: a2.id, displayName: a2.displayName, roleTemplateId: a2.roleTemplateId, systemPrompt: '', providerId: null, modelId: 'mock', displayOrder: 1 },
          ],
          nextTurnIndex: 0, elapsedExecutionMs: 0,
        });
        db.insertGroupChatRound({
          id: 'round-1', runId: 'run-blind', classification: 'open', scheduleMore: false,
          speakers: [
            { agentId: a1.id, intent: 'reply', length: 'medium', source: 'rule' },
            { agentId: a2.id, intent: 'reply', length: 'medium', source: 'rule' },
          ],
        });
        db.insertTurn({ id: 'turn-1', runId: 'run-blind', agentId: a1.id, status: 'running', requestId: 'req-1', turnIndex: 0 });
        db.insertTurn({ id: 'turn-2', runId: 'run-blind', agentId: a2.id, status: 'running', requestId: 'req-2', turnIndex: 1 });

        const batch = db.insertBlindBatch({ id: 'batch-1', runId: 'run-blind', roundId: 'round-1', turnIds: ['turn-1', 'turn-2'] });
        expect(batch.status).toBe('running');
        expect(batch.analysisStatus).toBe('idle');
        expect(batch.turnIds).toEqual(['turn-1', 'turn-2']);

        db.updateBlindBatchStatus('batch-1', 'completed');
        const analyzed = db.setBlindBatchAnalysis('batch-1', {
          status: 'completed',
          analysis: {
            summary: '两位成员在冷启动获客路径与短信边际成本上存在核心分歧。',
            consensus: ['底层账号表都同意预留多身份扩展位'],
            divergences: [{
              topic: '一期默认登录方式',
              positions: [
                { speaker: '林舟', stance: '优先手机号验证码，抬高国内首屏转化' },
                { speaker: '阿哲', stance: '优先邮箱密码，规避短信资质与刷量成本' },
              ],
            }],
            suggestedQuestion: '请各位结合首月目标客群（国内 C 端还是出海效率工具）做一次交叉核验。',
          },
        });
        expect(analyzed.analysisStatus).toBe('completed');
        expect(analyzed.analysis?.divergences).toHaveLength(1);
        expect(db.readRunSnapshot('run-blind').blindBatches).toHaveLength(1);

        // Startup recovery aborts any in-flight blind batch and fails generating analysis safely.
        db.closeGroupChatRound('round-1', 'done');
        db.insertGroupChatRound({
          id: 'round-2', runId: 'run-blind', classification: 'open', scheduleMore: false,
          speakers: [
            { agentId: a1.id, intent: 'reply', length: 'medium', source: 'rule' },
            { agentId: a2.id, intent: 'reply', length: 'medium', source: 'rule' },
          ],
        });
        db.insertBlindBatch({ id: 'batch-2', runId: 'run-blind', roundId: 'round-2', turnIds: ['turn-1', 'turn-2'] });
        db.setBlindBatchAnalysis('batch-2', { status: 'generating' });
        db.markInFlightRunsInterrupted();
        const recovered = db.getBlindBatch('batch-2')!;
        expect(recovered.status).toBe('aborted');
        expect(recovered.analysisStatus).toBe('failed');
      } finally {
        db.close();
      }

      const verify = new Sqlite(path);
      try {
        expect(validateDatabase(verify).schemaVersion).toBe(24);
        expect(() => verify.prepare("DELETE FROM group_chat_blind_batches WHERE id='batch-1'").run()).toThrow(/append-only/i);
      } finally {
        verify.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
