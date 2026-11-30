// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';

describe('migration 19 memory organizer audit', () => {
  it('keeps migration 18 intact and upgrades to version 19', () => {
    const db = new Database(':memory:'); db.initialize();
    try {
      const raw = (db as unknown as { db: { prepare(sql: string): { get(): unknown } } }).db;
      expect(raw.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).toEqual({ version: 19 });
      expect(raw.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='memory_organizer_requests'").get()).toEqual({ name: 'memory_organizer_requests' });
    } finally { db.close(); }
  });
});
