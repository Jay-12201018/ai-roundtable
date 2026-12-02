// Memory organizer audit rows and the dedicated usage kind are versioned after migration 18.
export const migration19 = `
CREATE TABLE memory_organizer_requests (
  request_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id),
  agent_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('generating','completed','invalid','failed','aborted','interrupted')),
  input_snapshot TEXT NOT NULL CHECK(json_valid(input_snapshot)),
  output_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_memory_organizer_requests_run ON memory_organizer_requests(run_id,created_at);
CREATE TRIGGER memory_organizer_request_identity BEFORE UPDATE OF request_id,run_id,agent_id,provider_id,model_id,input_snapshot,created_at ON memory_organizer_requests BEGIN SELECT RAISE(ABORT,'Memory organizer request identity is immutable'); END;
CREATE TRIGGER memory_organizer_request_close_once BEFORE UPDATE OF status ON memory_organizer_requests WHEN NEW.status <> OLD.status BEGIN SELECT CASE WHEN OLD.status <> 'generating' THEN RAISE(ABORT,'A memory organizer request closes once') END; END;
CREATE TRIGGER memory_organizer_request_no_delete BEFORE DELETE ON memory_organizer_requests BEGIN SELECT RAISE(ABORT,'Memory organizer requests are append-only'); END;

DROP TRIGGER request_usage_insert;
DROP TRIGGER request_usage_identity_immutable;
DROP TRIGGER request_usage_close_once;
DROP TRIGGER request_usage_result_once;
DROP TRIGGER request_usage_no_delete;
DROP INDEX idx_request_usage_run;
DROP INDEX idx_request_usage_created;
ALTER TABLE request_usage RENAME TO request_usage_before_v19;
CREATE TABLE request_usage (
  request_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES workflow_runs(id), agent_id TEXT NOT NULL, provider_id TEXT NOT NULL, model_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('turn','summary','artifact','schedule','memory')), state TEXT NOT NULL CHECK(state IN ('in_flight','reported','unknown','not_sent')),
  input_tokens INTEGER CHECK(input_tokens IS NULL OR (typeof(input_tokens)='integer' AND input_tokens >= 0)), output_tokens INTEGER CHECK(output_tokens IS NULL OR (typeof(output_tokens)='integer' AND output_tokens >= 0)),
  cache_hit_tokens INTEGER CHECK(cache_hit_tokens IS NULL OR (typeof(cache_hit_tokens)='integer' AND cache_hit_tokens >= 0 AND input_tokens IS NOT NULL AND cache_hit_tokens <= input_tokens)),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK(state <> 'reported' OR (input_tokens IS NOT NULL AND output_tokens IS NOT NULL)), CHECK(state <> 'not_sent' OR (input_tokens IS NULL AND output_tokens IS NULL))
);
INSERT INTO request_usage(rowid,request_id,run_id,agent_id,provider_id,model_id,kind,state,input_tokens,output_tokens,cache_hit_tokens,created_at,updated_at)
  SELECT rowid,request_id,run_id,agent_id,provider_id,model_id,kind,state,input_tokens,output_tokens,cache_hit_tokens,created_at,updated_at FROM request_usage_before_v19 ORDER BY rowid;
DROP TABLE request_usage_before_v19;
CREATE INDEX idx_request_usage_run ON request_usage(run_id,created_at);
CREATE INDEX idx_request_usage_created ON request_usage(created_at);
CREATE TRIGGER request_usage_insert BEFORE INSERT ON request_usage BEGIN
 SELECT CASE WHEN NEW.state <> 'in_flight' OR (NEW.kind='turn' AND NOT EXISTS(SELECT 1 FROM request_attempts a JOIN turns t ON t.id=a.turn_id WHERE a.request_id=NEW.request_id AND a.run_id=NEW.run_id AND t.agent_id=NEW.agent_id)) OR (NEW.kind='summary' AND NOT EXISTS(SELECT 1 FROM summary_requests r WHERE r.request_id=NEW.request_id AND r.run_id=NEW.run_id AND r.agent_id=NEW.agent_id)) OR (NEW.kind='artifact' AND NOT EXISTS(SELECT 1 FROM artifact_requests r WHERE r.request_id=NEW.request_id AND r.run_id=NEW.run_id AND r.agent_id=NEW.agent_id)) OR (NEW.kind='schedule' AND NOT EXISTS(SELECT 1 FROM group_chat_schedule_requests r WHERE r.request_id=NEW.request_id AND r.run_id=NEW.run_id AND r.agent_id=NEW.agent_id)) OR (NEW.kind='memory' AND NOT EXISTS(SELECT 1 FROM memory_organizer_requests r WHERE r.request_id=NEW.request_id AND r.run_id=NEW.run_id AND r.agent_id=NEW.agent_id)) THEN RAISE(ABORT,'Invalid usage identity') END;
END;
CREATE TRIGGER request_usage_identity_immutable BEFORE UPDATE OF request_id,run_id,agent_id,provider_id,model_id,kind,created_at ON request_usage BEGIN SELECT RAISE(ABORT,'Usage identity is immutable'); END;
CREATE TRIGGER request_usage_close_once BEFORE UPDATE OF state ON request_usage BEGIN SELECT CASE WHEN OLD.state <> 'in_flight' OR NEW.state NOT IN ('reported','unknown','not_sent') THEN RAISE(ABORT,'Invalid usage transition') END; END;
CREATE TRIGGER request_usage_result_once BEFORE UPDATE OF input_tokens,output_tokens,cache_hit_tokens ON request_usage WHEN OLD.state <> 'in_flight' BEGIN SELECT RAISE(ABORT,'Closed usage is immutable'); END;
CREATE TRIGGER request_usage_no_delete BEFORE DELETE ON request_usage BEGIN SELECT RAISE(ABORT,'Usage is append-only'); END;
`;
