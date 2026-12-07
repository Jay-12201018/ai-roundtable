// @vitest-environment node
import { createHash } from 'node:crypto';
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

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const v1 = readFileSync(resolve(__dirname, '../../../src/main/database/Database.ts'), 'utf8').match(/const migrations = \[\s*`([\s\S]*?)`/u)![1]!;

describe('migration 22 (D184 documents and project reference libraries)', () => {
  it('upgrades a v21 database losslessly, enforces project/immutability triggers, and auto-binds enabled project docs on run insert', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'roundtable-v22-'));
    const path = join(directory, 'ai-roundtable.db');
    try {
      const seed = new Sqlite(path);
      try {
        seed.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);');
        seed.exec(v1);
        seed.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)').run('2026-10-01T00:00:00.000Z');
        const later = [migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10, migration11, migration12, migration13, migration14, migration15, migration16, migration17, migration18, migration19, migration20, migration21];
        later.forEach((sql, index) => {
          seed.exec(sql);
          seed.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(index + 2, '2026-10-01T00:00:00.000Z');
        });
        seed.prepare("INSERT INTO rooms(id, name, objective, created_at, updated_at, kind) VALUES('p1','项目一','','2026-10-01T00:00:00.000Z','2026-10-01T00:00:00.000Z','project')").run();
        seed.prepare("INSERT INTO rooms(id, name, objective, created_at, updated_at, kind) VALUES('s1','独立讨论','','2026-10-01T00:00:00.000Z','2026-10-01T00:00:00.000Z','standalone')").run();
      } finally {
        seed.close();
      }

      const db = new Database(path);
      try {
        await db.initialize();
        const raw = new Sqlite(path, { readonly: true });
        try {
          expect(validateDatabase(raw).schemaVersion).toBe(22);
        } finally {
          raw.close();
        }

        const prdDoc = db.insertDocument({
          id: 'doc-prd', sha256: sha('prd'), fileName: 'PRD.md', kind: 'markdown',
          byteCount: 120, charCount: 42, estimatedTokens: 20, truncated: false,
          contentText: '# 登录改造方案\n需要支持手机号验证码登录与风控限流。',
        });
        const codeDoc = db.insertDocument({
          id: 'doc-code', sha256: sha('code'), fileName: 'auth.ts', kind: 'code',
          byteCount: 80, charCount: 30, estimatedTokens: 12, truncated: false,
          contentText: 'export const login = () => true;',
        });
        const draftDoc = db.insertDocument({
          id: 'doc-draft', sha256: sha('draft'), fileName: 'unused.txt', kind: 'text',
          byteCount: 20, charCount: 10, estimatedTokens: 5, truncated: false,
          contentText: 'draft text',
        });
        expect(draftDoc.id).toBe('doc-draft');

        const pDoc1 = db.addProjectDocument('p1', prdDoc.id);
        const pDoc2 = db.addProjectDocument('p1', codeDoc.id);
        expect(db.listProjectDocuments('p1')).toHaveLength(2);
        db.setProjectDocumentEnabled(pDoc2.projectDocumentId, false);
        expect(db.listProjectDocuments('p1').map(d => [d.id, d.enabled])).toEqual([['doc-prd', true], ['doc-code', false]]);

        // Standalone room cannot hold project documents.
        expect(() => db.addProjectDocument('s1', prdDoc.id)).toThrow();

        // Inserting a run in project p1 without explicit projectDocumentIds auto-binds only enabled project docs.
        db.insertRun({ id: 'run-1', roomId: 'p1', status: 'running', workflowSnapshot: {}, task: '评审登录方案' }, [], [], [codeDoc.id]);
        const snap = db.readRunSnapshot('run-1');
        expect(snap.taskDocuments?.map(d => d.id)).toEqual(['doc-code']);
        expect(snap.projectDocuments?.map(d => d.id)).toEqual(['doc-prd']);
        expect(db.getRunProjectDocumentContents('run-1')[0]?.contentText).toContain('风控限流');

        // Removing the project reference document leaves run-1 history intact.
        db.deleteProjectDocument(pDoc1.projectDocumentId);
        expect(db.listProjectDocuments('p1')).toHaveLength(1);
        expect(db.getRunProjectDocuments('run-1').map(d => d.id)).toEqual(['doc-prd']);

        // Message document binding persists and reads back.
        db.insertMessage({
          id: 'msg-1', roomId: 'p1', runId: 'run-1', senderType: 'host', senderName: '主持人',
          content: '补充一份源码', documents: [codeDoc],
        });
        expect(db.getMessage('msg-1')?.documents?.map(d => d.fileName)).toEqual(['auth.ts']);

        // Sweep drops unused draftDoc while retaining documents referenced by run-1 / p1 / msg-1.
        expect(db.sweepUnusedDocuments()).toBe(1);
        expect(db.getDocument('doc-draft')).toBeUndefined();
        expect(db.getDocument('doc-prd')?.fileName).toBe('PRD.md');
        expect(db.getDocument('doc-code')?.fileName).toBe('auth.ts');
      } finally {
        db.close();
      }

      const verify = new Sqlite(path);
      try {
        expect(validateDatabase(verify).schemaVersion).toBe(22);
        expect(() => verify.prepare("UPDATE documents SET content_text='tampered' WHERE id='doc-prd'").run()).toThrow(/immutable/i);
        expect(() => verify.prepare("DELETE FROM run_project_documents WHERE run_id='run-1'").run()).toThrow(/append-only/i);
      } finally {
        verify.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
