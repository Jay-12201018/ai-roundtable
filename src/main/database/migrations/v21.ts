/**
 * Migration 21 (D183): SQLite FTS5 trigram full-text index for active messages and valid artifacts.
 * Purely additive virtual tables and sync triggers; no existing business table is altered or rebuilt.
 * Streaming messages are skipped until finalized so token deltas never amplify FTS writes.
 */
export const migration21 = `
CREATE VIRTUAL TABLE messages_fts USING fts5(
  message_id UNINDEXED,
  room_id UNINDEXED,
  run_id UNINDEXED,
  sender_name,
  content,
  tokenize='trigram'
);

CREATE VIRTUAL TABLE artifacts_fts USING fts5(
  version_id UNINDEXED,
  artifact_id UNINDEXED,
  room_id UNINDEXED,
  run_id UNINDEXED,
  kind UNINDEXED,
  title,
  body,
  tokenize='trigram'
);

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages
WHEN NEW.status <> 'streaming' AND length(trim(NEW.content)) > 0
BEGIN
  INSERT INTO messages_fts(message_id, room_id, run_id, sender_name, content)
  VALUES (NEW.id, NEW.room_id, NEW.run_id, NEW.sender_name, NEW.content);
END;

CREATE TRIGGER messages_fts_update AFTER UPDATE OF content, sender_name, status ON messages
WHEN OLD.status <> 'streaming' OR NEW.status <> 'streaming'
BEGIN
  DELETE FROM messages_fts WHERE message_id = OLD.id;
  INSERT INTO messages_fts(message_id, room_id, run_id, sender_name, content)
  SELECT NEW.id, NEW.room_id, NEW.run_id, NEW.sender_name, NEW.content
  WHERE NEW.status <> 'streaming' AND length(trim(NEW.content)) > 0;
END;

CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages
BEGIN
  DELETE FROM messages_fts WHERE message_id = OLD.id;
END;

CREATE TRIGGER artifacts_fts_insert AFTER INSERT ON artifact_versions
WHEN NEW.validation = 'valid' AND NEW.content_json IS NOT NULL AND length(trim(NEW.content_json)) > 0
BEGIN
  INSERT INTO artifacts_fts(version_id, artifact_id, room_id, run_id, kind, title, body)
  SELECT NEW.id, NEW.artifact_id, a.room_id, NEW.run_id, a.kind,
    COALESCE(json_extract(NEW.content_json, '$.title'), ''),
    NEW.content_json
  FROM artifacts a WHERE a.id = NEW.artifact_id;
END;

CREATE TRIGGER artifacts_fts_update AFTER UPDATE OF validation, content_json ON artifact_versions
BEGIN
  DELETE FROM artifacts_fts WHERE version_id = OLD.id;
  INSERT INTO artifacts_fts(version_id, artifact_id, room_id, run_id, kind, title, body)
  SELECT NEW.id, NEW.artifact_id, a.room_id, NEW.run_id, a.kind,
    COALESCE(json_extract(NEW.content_json, '$.title'), ''),
    NEW.content_json
  FROM artifacts a
  WHERE a.id = NEW.artifact_id
    AND NEW.validation = 'valid'
    AND NEW.content_json IS NOT NULL
    AND length(trim(NEW.content_json)) > 0;
END;

CREATE TRIGGER artifacts_fts_delete AFTER DELETE ON artifact_versions
BEGIN
  DELETE FROM artifacts_fts WHERE version_id = OLD.id;
END;

INSERT INTO messages_fts(message_id, room_id, run_id, sender_name, content)
SELECT id, room_id, run_id, sender_name, content
FROM messages
WHERE status <> 'streaming' AND length(trim(content)) > 0;

INSERT INTO artifacts_fts(version_id, artifact_id, room_id, run_id, kind, title, body)
SELECT v.id, v.artifact_id, a.room_id, v.run_id, a.kind,
  COALESCE(json_extract(v.content_json, '$.title'), ''),
  v.content_json
FROM artifact_versions v
JOIN artifacts a ON a.id = v.artifact_id
WHERE v.validation = 'valid' AND v.content_json IS NOT NULL AND length(trim(v.content_json)) > 0;
`;
