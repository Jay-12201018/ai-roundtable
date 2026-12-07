/**
 * Migration 22 (D184): local document & code file attachments plus project reference documents.
 * Purely additive tables, indexes and triggers; no earlier table or migration is modified or rebuilt.
 * Extracted UTF-8/PDF text is stored once and immutable; discussion bindings are append-only so history
 * remains intact even if a document is later removed from a project's reference library.
 */
export const migration22 = `
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  file_name TEXT NOT NULL CHECK(typeof(file_name) = 'text' AND length(trim(file_name)) BETWEEN 1 AND 160),
  doc_kind TEXT NOT NULL CHECK(doc_kind IN ('pdf','markdown','text','csv','json','code')),
  byte_count INTEGER NOT NULL CHECK(byte_count BETWEEN 1 AND 10485760),
  char_count INTEGER NOT NULL CHECK(char_count BETWEEN 1 AND 80000),
  estimated_tokens INTEGER NOT NULL CHECK(estimated_tokens >= 1),
  page_count INTEGER CHECK(page_count IS NULL OR page_count >= 1),
  truncated INTEGER NOT NULL DEFAULT 0 CHECK(truncated IN (0,1)),
  content_text TEXT NOT NULL CHECK(typeof(content_text) = 'text' AND length(content_text) BETWEEN 1 AND 80000),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_documents_sha256 ON documents(sha256);
CREATE TRIGGER document_immutable BEFORE UPDATE ON documents BEGIN
  SELECT RAISE(ABORT,'Documents are immutable');
END;

CREATE TABLE run_task_documents (
  run_id TEXT NOT NULL REFERENCES workflow_runs(id),
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 3),
  document_id TEXT NOT NULL REFERENCES documents(id),
  PRIMARY KEY(run_id, position),
  UNIQUE(run_id, document_id)
);
CREATE INDEX idx_run_task_documents_doc ON run_task_documents(document_id);
CREATE TRIGGER run_task_document_immutable BEFORE UPDATE ON run_task_documents BEGIN
  SELECT RAISE(ABORT,'Goal documents are append-only');
END;
CREATE TRIGGER run_task_document_no_delete BEFORE DELETE ON run_task_documents BEGIN
  SELECT RAISE(ABORT,'Goal documents are append-only');
END;

CREATE TABLE message_documents (
  message_id TEXT NOT NULL REFERENCES messages(id),
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 3),
  document_id TEXT NOT NULL REFERENCES documents(id),
  PRIMARY KEY(message_id, position),
  UNIQUE(message_id, document_id)
);
CREATE INDEX idx_message_documents_doc ON message_documents(document_id);
CREATE TRIGGER message_document_immutable BEFORE UPDATE ON message_documents BEGIN
  SELECT RAISE(ABORT,'Message documents are append-only');
END;
CREATE TRIGGER message_document_no_delete BEFORE DELETE ON message_documents BEGIN
  SELECT RAISE(ABORT,'Message documents are append-only');
END;

CREATE TABLE project_documents (
  id TEXT PRIMARY KEY,
  project_room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_room_id, document_id)
);
CREATE INDEX idx_project_documents_project ON project_documents(project_room_id, created_at);
CREATE INDEX idx_project_documents_doc ON project_documents(document_id);
CREATE TRIGGER project_documents_project_only_insert BEFORE INSERT ON project_documents BEGIN
  SELECT CASE WHEN (SELECT kind FROM rooms WHERE id = NEW.project_room_id) <> 'project'
    THEN RAISE(ABORT,'Only projects hold reference documents') END;
END;
CREATE TRIGGER project_documents_project_only_update BEFORE UPDATE OF project_room_id ON project_documents BEGIN
  SELECT CASE WHEN (SELECT kind FROM rooms WHERE id = NEW.project_room_id) <> 'project'
    THEN RAISE(ABORT,'Only projects hold reference documents') END;
END;

CREATE TABLE run_project_documents (
  run_id TEXT NOT NULL REFERENCES workflow_runs(id),
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 11),
  document_id TEXT NOT NULL REFERENCES documents(id),
  PRIMARY KEY(run_id, position),
  UNIQUE(run_id, document_id)
);
CREATE INDEX idx_run_project_documents_doc ON run_project_documents(document_id);
CREATE TRIGGER run_project_documents_project_only_insert BEFORE INSERT ON run_project_documents BEGIN
  SELECT CASE WHEN (
    SELECT r.kind FROM workflow_runs w JOIN rooms r ON r.id = w.room_id WHERE w.id = NEW.run_id
  ) <> 'project'
    THEN RAISE(ABORT,'Only project discussions hold project reference documents') END;
END;
CREATE TRIGGER run_project_document_immutable BEFORE UPDATE ON run_project_documents BEGIN
  SELECT RAISE(ABORT,'Run project documents are append-only');
END;
CREATE TRIGGER run_project_document_no_delete BEFORE DELETE ON run_project_documents BEGIN
  SELECT RAISE(ABORT,'Run project documents are append-only');
END;
`;
