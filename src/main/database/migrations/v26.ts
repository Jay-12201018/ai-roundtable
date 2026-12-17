// D193 (v1.2 Task 9B): extend artifacts.kind CHECK constraint to allow 'adr' (Architecture Decision Record).
// Rebuilds only `artifacts` using SQLite's documented 12-step table rebuild: Database.migrate disables foreign_keys
// outside the transaction, legacy_alter_table=ON avoids transient trigger validation between DROP TABLE and RENAME TO
// (leaving all existing child FKs & triggers pointing verbatim at `artifacts`), and validateDatabase runs
// PRAGMA foreign_key_check + PRAGMA integrity_check before commit. Migrations v1–v25 remain untouched.
export const migration26 = `
PRAGMA legacy_alter_table = ON;
CREATE TABLE artifacts_v26 (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  kind TEXT NOT NULL CHECK(kind IN ('prd','minutes','actions','code','adr')),
  client_request_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(run_id, client_request_id)
);
INSERT INTO artifacts_v26(rowid, id, run_id, room_id, kind, client_request_id, created_at)
  SELECT rowid, id, run_id, room_id, kind, client_request_id, created_at FROM artifacts ORDER BY rowid;
DROP TABLE artifacts;
ALTER TABLE artifacts_v26 RENAME TO artifacts;
PRAGMA legacy_alter_table = OFF;
CREATE INDEX idx_artifacts_run ON artifacts(run_id, created_at);
CREATE TRIGGER artifact_insert BEFORE INSERT ON artifacts BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM workflow_runs r WHERE r.id=NEW.run_id AND r.room_id=NEW.room_id)
  THEN RAISE(ABORT,'Invalid artifact identity') END;
END;
CREATE TRIGGER artifact_immutable BEFORE UPDATE ON artifacts BEGIN
  SELECT RAISE(ABORT,'Artifacts are immutable');
END;
CREATE TRIGGER artifact_no_delete BEFORE DELETE ON artifacts BEGIN
  SELECT RAISE(ABORT,'Artifacts are append-only');
END;
`;
