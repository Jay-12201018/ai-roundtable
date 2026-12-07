/**
 * Migration 24 (D186): parallel blind-answer batches and consensus/divergence synthesis records.
 * Purely additive table + indexes + immutability triggers; no existing table is altered or rebuilt.
 * Synthesis requests reuse `group_chat_schedule_requests` and `request_usage (kind='schedule')`.
 */
export const migration24 = `
CREATE TABLE group_chat_blind_batches (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id),
  round_id TEXT NOT NULL REFERENCES group_chat_rounds(id),
  turn_ids_json TEXT NOT NULL CHECK(json_valid(turn_ids_json) AND json_type(turn_ids_json) = 'array' AND json_array_length(turn_ids_json) >= 2),
  status TEXT NOT NULL CHECK(status IN ('running','completed','aborted')),
  analysis_status TEXT NOT NULL DEFAULT 'idle' CHECK(analysis_status IN ('idle','generating','completed','failed')),
  analysis_request_id TEXT REFERENCES group_chat_schedule_requests(request_id),
  analysis_json TEXT CHECK(analysis_json IS NULL OR json_valid(analysis_json)),
  analysis_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_blind_batches_run ON group_chat_blind_batches(run_id, created_at);
CREATE UNIQUE INDEX idx_blind_batches_round ON group_chat_blind_batches(round_id);
CREATE TRIGGER blind_batch_identity BEFORE UPDATE OF id,run_id,round_id,created_at ON group_chat_blind_batches BEGIN
  SELECT RAISE(ABORT,'Blind batch identity is immutable');
END;
CREATE TRIGGER blind_batch_no_delete BEFORE DELETE ON group_chat_blind_batches BEGIN
  SELECT RAISE(ABORT,'Blind batches are append-only');
END;
`;
