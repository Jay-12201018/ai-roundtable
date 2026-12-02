// D173: memory is host-owned material. Global memories are available to every discussion when the host has enabled memory,
// while project memories carry a project room id and cannot cross into another project or an independent discussion.
// D174: a discussion may carry selected effective artifact versions from its project. The reference records both rooms so Main
// can prove that the target discussion and the selected result belong to the same project before adding the material to context.
export const migration18 = `
CREATE TABLE memory_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  updated_at TEXT NOT NULL
);
INSERT INTO memory_settings(id,enabled,updated_at) VALUES(1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TABLE project_memory_settings (
  project_room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  use_global_memory INTEGER NOT NULL DEFAULT 1 CHECK(use_global_memory IN (0,1)),
  updated_at TEXT NOT NULL
);
INSERT INTO project_memory_settings(project_room_id,use_global_memory,updated_at)
  SELECT id,1,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM rooms WHERE kind='project';
CREATE TRIGGER project_memory_settings_project_only_insert BEFORE INSERT ON project_memory_settings BEGIN
  SELECT CASE WHEN (SELECT kind FROM rooms WHERE id=NEW.project_room_id) <> 'project'
    THEN RAISE(ABORT,'Only projects have project memory settings') END;
END;
CREATE TRIGGER project_memory_settings_project_only_update BEFORE UPDATE OF project_room_id ON project_memory_settings BEGIN
  SELECT CASE WHEN (SELECT kind FROM rooms WHERE id=NEW.project_room_id) <> 'project'
    THEN RAISE(ABORT,'Only projects have project memory settings') END;
END;

CREATE TABLE memories (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('global','project')),
  project_room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK(typeof(content)='text' AND length(trim(content)) BETWEEN 1 AND 2000),
  source_type TEXT NOT NULL CHECK(source_type IN ('message','task','manual')),
  source_room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE,
  source_run_id TEXT REFERENCES workflow_runs(id) ON DELETE CASCADE,
  source_message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK((scope='global' AND project_room_id IS NULL) OR (scope='project' AND project_room_id IS NOT NULL)),
  CHECK((source_type='manual' AND source_room_id IS NULL AND source_run_id IS NULL AND source_message_id IS NULL)
    OR (source_type='message' AND source_room_id IS NOT NULL AND source_run_id IS NULL AND source_message_id IS NOT NULL)
    OR (source_type='task' AND source_room_id IS NOT NULL AND source_run_id IS NOT NULL AND source_message_id IS NULL))
);
CREATE INDEX idx_memories_scope ON memories(scope,project_room_id,updated_at);
CREATE TRIGGER memories_source_insert BEFORE INSERT ON memories BEGIN
  SELECT CASE WHEN (
    NEW.source_type='message' AND (
      NOT EXISTS(SELECT 1 FROM messages m WHERE m.id=NEW.source_message_id AND m.room_id=NEW.source_room_id)
      OR (NEW.scope='project' AND NEW.project_room_id<>NEW.source_room_id)
      OR (NEW.scope='project' AND COALESCE((SELECT kind FROM rooms WHERE id=NEW.source_room_id),'')<>'project')
    )
  ) OR (
    NEW.source_type='task' AND (
      NOT EXISTS(SELECT 1 FROM workflow_runs w WHERE w.id=NEW.source_run_id AND w.room_id=NEW.source_room_id AND w.task IS NOT NULL AND length(trim(w.task))>0)
      OR (NEW.scope='project' AND NEW.project_room_id<>NEW.source_room_id)
      OR (NEW.scope='project' AND COALESCE((SELECT kind FROM rooms WHERE id=NEW.source_room_id),'')<>'project')
    )
  ) THEN RAISE(ABORT,'Memory source is outside its scope') END;
END;
CREATE TRIGGER memories_source_update BEFORE UPDATE OF scope,project_room_id,source_type,source_room_id,source_run_id,source_message_id ON memories BEGIN
  SELECT CASE WHEN (
    NEW.source_type='message' AND (
      NOT EXISTS(SELECT 1 FROM messages m WHERE m.id=NEW.source_message_id AND m.room_id=NEW.source_room_id)
      OR (NEW.scope='project' AND NEW.project_room_id<>NEW.source_room_id)
      OR (NEW.scope='project' AND COALESCE((SELECT kind FROM rooms WHERE id=NEW.source_room_id),'')<>'project')
    )
  ) OR (
    NEW.source_type='task' AND (
      NOT EXISTS(SELECT 1 FROM workflow_runs w WHERE w.id=NEW.source_run_id AND w.room_id=NEW.source_room_id AND w.task IS NOT NULL AND length(trim(w.task))>0)
      OR (NEW.scope='project' AND NEW.project_room_id<>NEW.source_room_id)
      OR (NEW.scope='project' AND COALESCE((SELECT kind FROM rooms WHERE id=NEW.source_room_id),'')<>'project')
    )
  ) THEN RAISE(ABORT,'Memory source is outside its scope') END;
END;

CREATE TABLE discussion_artifact_refs (
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  project_room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  artifact_version_id TEXT NOT NULL REFERENCES artifact_versions(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(run_id,artifact_version_id)
);
CREATE INDEX idx_discussion_artifact_refs_project ON discussion_artifact_refs(project_room_id,created_at);
CREATE TRIGGER discussion_artifact_refs_insert BEFORE INSERT ON discussion_artifact_refs BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM workflow_runs target JOIN rooms project ON project.id=target.room_id
    WHERE target.id=NEW.run_id AND target.room_id=NEW.project_room_id AND project.kind='project'
  ) OR NOT EXISTS(
    SELECT 1 FROM artifact_versions version
      JOIN artifacts artifact ON artifact.id=version.artifact_id
    WHERE version.id=NEW.artifact_version_id AND version.validation='valid' AND artifact.room_id=NEW.project_room_id
  ) THEN RAISE(ABORT,'Artifact reference is outside its project') END;
END;
CREATE TRIGGER discussion_artifact_refs_update BEFORE UPDATE ON discussion_artifact_refs BEGIN
  SELECT RAISE(ABORT,'Artifact references are immutable');
END;
`;
