/**
 * Migration 23 (D185): branch provenance columns on workflow_runs for forking a discussion from any message.
 * Purely additive nullable columns + partial index; no existing table is rebuilt and no prior row is altered.
 */
export const migration23 = `
ALTER TABLE workflow_runs ADD COLUMN forked_from_run_id TEXT REFERENCES workflow_runs(id) ON DELETE SET NULL;
ALTER TABLE workflow_runs ADD COLUMN forked_from_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE workflow_runs ADD COLUMN forked_at_message_number INTEGER CHECK(forked_at_message_number IS NULL OR forked_at_message_number >= 1);
CREATE INDEX idx_workflow_runs_forked_from ON workflow_runs(forked_from_run_id) WHERE forked_from_run_id IS NOT NULL;
`;
