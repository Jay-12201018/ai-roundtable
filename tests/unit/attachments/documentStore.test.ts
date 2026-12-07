// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { DocumentStore } from '../../../src/main/attachments/DocumentStore';
import { Database } from '../../../src/main/database/Database';
import { ContractError } from '../../../src/shared/contracts/errors';
import {
  MAX_DOCUMENT_TEXT_CHARS,
  MAX_PROJECT_DOCUMENTS,
  MAX_PROJECT_DOCUMENTS_TOTAL_CHARS,
} from '../../../src/shared/schemas/document';

const cleanup: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function openStore() {
  const db = new Database(':memory:');
  await db.initialize();
  cleanup.push(() => db.close());
  return { db, store: new DocumentStore(db) };
}

/** Builds a structurally valid PDF 1.4 byte buffer with optional Tj text on page 1. */
function buildMinimalPdf(text?: string): Uint8Array {
  const escaped = (text ?? '').replace(/\\/gu, '\\\\').replace(/\(/gu, '\\(').replace(/\)/gu, '\\)');
  const streamBody = text ? `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET` : '';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'utf8')} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

describe('DocumentStore (D184)', () => {
  it('parses UTF-8 markdown and code files, strips BOM, normalizes line endings, and sanitizes filenames', async () => {
    const { store } = await openStore();
    const raw = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('export const ok = true;\r\n// 第二行\rconst n = 1;\n', 'utf8'),
    ]);
    const saved = await store.addDocument({ name: '../../src/demo\u0007.ts', bytes: raw });

    expect(saved.fileName).toBe('demo .ts');
    expect(saved.kind).toBe('code');
    expect(saved.truncated).toBe(false);
    expect(saved.estimatedTokens).toBeGreaterThan(0);

    const content = store.getDocumentContent({ documentId: saved.id });
    expect(content.contentText).toBe('export const ok = true;\n// 第二行\nconst n = 1;\n');
    expect(content.charCount).toBe(content.contentText.length);
  });

  it('extracts text and pageCount from a real PDF via unpdf', async () => {
    const { store } = await openStore();
    const pdf = buildMinimalPdf('Hello PDF D184');
    const saved = await store.addDocument({ name: 'proposal.pdf', bytes: pdf });

    expect(saved.kind).toBe('pdf');
    expect(saved.pageCount).toBe(1);
    expect(saved.truncated).toBe(false);
    const content = store.getDocumentContent({ documentId: saved.id });
    expect(content.contentText).toContain('Hello PDF D184');
  });

  it('distinguishes unsupported, unreadable/corrupt, binary NUL, and blank/scanned empty documents cleanly', async () => {
    const { store } = await openStore();

    await expect(store.addDocument({ name: 'binary.exe', bytes: Buffer.from('abc') }))
      .rejects.toMatchObject({ code: 'document_unsupported' });

    // Extension is .pdf, but content lacks %PDF- magic header -> unsupported/unrecognized.
    await expect(store.addDocument({ name: 'fake.pdf', bytes: Buffer.from('not a pdf at all') }))
      .rejects.toMatchObject({ code: 'document_unsupported' });

    // Valid %PDF- magic header, corrupt structure -> unreadable.
    await expect(store.addDocument({ name: 'broken.pdf', bytes: Buffer.from('%PDF-1.4\ncorrupted-xref') }))
      .rejects.toMatchObject({ code: 'document_unreadable' });

    // Structurally valid blank/scanned PDF with zero extractable text -> empty.
    await expect(store.addDocument({ name: 'scan.pdf', bytes: buildMinimalPdf() }))
      .rejects.toMatchObject({ code: 'document_empty' });

    // NUL byte inside .txt -> binary disguised as text.
    await expect(store.addDocument({ name: 'spoof.txt', bytes: Buffer.from([0x41, 0x00, 0x42]) }))
      .rejects.toMatchObject({ code: 'document_unreadable' });

    // Invalid UTF-8 bytes -> unreadable.
    await expect(store.addDocument({ name: 'latin1.md', bytes: Buffer.from([0xff, 0xfe, 0x80]) }))
      .rejects.toMatchObject({ code: 'document_unreadable' });

    // Whitespace-only text -> empty.
    await expect(store.addDocument({ name: 'blank.md', bytes: Buffer.from('   \r\n\t  ') }))
      .rejects.toMatchObject({ code: 'document_empty' });
  });

  it('truncates long documents at MAX_DOCUMENT_TEXT_CHARS without splitting surrogate pairs', async () => {
    const { store } = await openStore();
    // Place an astral-plane emoji right across the 80,000 code-unit boundary.
    const prefix = 'a'.repeat(MAX_DOCUMENT_TEXT_CHARS - 1);
    const over = `${prefix}🚀tail`;
    const saved = await store.addDocument({ name: 'huge.txt', bytes: Buffer.from(over, 'utf8') });

    expect(saved.truncated).toBe(true);
    expect(saved.charCount).toBe(MAX_DOCUMENT_TEXT_CHARS - 1);
    const content = store.getDocumentContent({ documentId: saved.id });
    expect(content.contentText).toBe(prefix);
    expect(() => encodeURIComponent(content.contentText)).not.toThrow();
  });

  it('validates room existence/kind, deduplicates project docs by sha256, re-enables matches, and rolls back on quota overflow', async () => {
    const { db, store } = await openStore();
    const project1 = randomUUID();
    const project2 = randomUUID();
    const missing = randomUUID();
    db.createRoom({ id: project1, name: '项目一' });
    const standalone1 = db.createStandalone({}, () => randomUUID()).id;

    await expect(store.addProjectDocument({ projectRoomId: missing, name: 'a.md', bytes: Buffer.from('hi') }))
      .rejects.toMatchObject({ code: 'not_found' });
    await expect(store.addProjectDocument({ projectRoomId: standalone1, name: 'a.md', bytes: Buffer.from('hi') }))
      .rejects.toBeInstanceOf(ContractError);

    const bytesA = Buffer.from('# 背景资料\n内容一', 'utf8');
    const first = await store.addProjectDocument({ projectRoomId: project1, name: 'brief.md', bytes: bytesA });
    expect(first.enabled).toBe(true);

    // Same sha256 when disabled -> re-enabled instead of consuming another slot.
    const disabled = store.setProjectDocumentEnabled({ projectDocumentId: first.projectDocumentId, enabled: false });
    expect(disabled.enabled).toBe(false);
    const deduped = await store.addProjectDocument({ projectRoomId: project1, name: 'copy.md', bytes: bytesA });
    expect(deduped.projectDocumentId).toBe(first.projectDocumentId);
    expect(deduped.id).toBe(first.id);
    expect(deduped.enabled).toBe(true);

    // Count cap (MAX_PROJECT_DOCUMENTS = 12) + orphan cleanup verification.
    for (let i = 2; i <= MAX_PROJECT_DOCUMENTS; i += 1) {
      await store.addProjectDocument({
        projectRoomId: project1,
        name: `doc-${i}.txt`,
        bytes: Buffer.from(`unique doc ${i}`, 'utf8'),
      });
    }
    expect(store.listProjectDocuments({ projectRoomId: project1 })).toHaveLength(MAX_PROJECT_DOCUMENTS);

    const beforeCount = (db as unknown as { db: { prepare: (s: string) => { get: () => { count: number } } } }).db
      .prepare('SELECT COUNT(*) AS count FROM documents').get();
    await expect(store.addProjectDocument({
      projectRoomId: project1,
      name: 'doc-overflow.txt',
      bytes: Buffer.from('doc 13', 'utf8'),
    })).rejects.toMatchObject({ code: 'invalid_input', detail: { field: 'projectDocumentIds' } });
    const afterCount = (db as unknown as { db: { prepare: (s: string) => { get: () => { count: number } } } }).db
      .prepare('SELECT COUNT(*) AS count FROM documents').get();
    expect(afterCount.count).toBe(beforeCount.count);

    // Character budget cap (120,000 total enabled chars) in a fresh project.
    db.createRoom({ id: project2, name: '项目二' });
    await store.addProjectDocument({
      projectRoomId: project2,
      name: 'part1.txt',
      bytes: Buffer.from('x'.repeat(70_000), 'utf8'),
    });
    await expect(store.addProjectDocument({
      projectRoomId: project2,
      name: 'part2.txt',
      bytes: Buffer.from('y'.repeat(MAX_PROJECT_DOCUMENTS_TOTAL_CHARS - 69_999), 'utf8'),
    })).rejects.toMatchObject({ code: 'invalid_input', detail: { field: 'projectDocumentIds' } });
  });

  it('sweep deletes unreferenced draft documents while keeping project-bound ones', async () => {
    const { db, store } = await openStore();
    const projectKeep = randomUUID();
    db.createRoom({ id: projectKeep, name: '项目' });
    const draft = await store.addDocument({ name: 'draft.txt', bytes: Buffer.from('unused draft') });
    const bound = await store.addProjectDocument({ projectRoomId: projectKeep, name: 'keep.txt', bytes: Buffer.from('bound') });

    store.sweep();

    expect(db.getDocument(draft.id)).toBeUndefined();
    expect(db.getDocument(bound.id)).toBeDefined();
  });
});
