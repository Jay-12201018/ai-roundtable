import { z } from 'zod';
import type { StreamChatInput as StreamChatInputRecord } from '../../../shared/contracts/provider';
import { ContractError } from '../../../shared/contracts/errors';
import {
  artifactContentSchemas,
  MAX_ARTIFACT_REFERENCE_CHARS,
  MAX_ARTIFACT_REFERENCE_TOTAL_CHARS,
  MAX_ARTIFACT_REFERENCES,
  type ArtifactIssue,
  type ArtifactKind,
  type ArtifactReference,
} from '../../../shared/schemas/artifact';
import { idSchema } from '../../../shared/schemas/common';
import { errorCodeSchema, type ErrorCode } from '../../../shared/schemas/error';
import type {
  ArtifactRecord,
  ArtifactRequestRecord,
  ArtifactVersionRecord,
  CodeExportFileRecord,
  CodeExportRecord,
  ProjectArtifactRecord,
} from '../types';
import { now, readRun, requireRun, type RepositoryContext } from './context';
import type { RoomAgentRepository } from './RoomAgentRepository';

type RawArtifactVersion = Omit<ArtifactVersionRecord, 'parentVersionId' | 'agentId' | 'request' | 'sources' | 'exports' | 'codeWrites'> & {
  parentVersionId: string | null;
  agentId: string | null;
};

/** Persists structured artifacts, artifact versions/requests/exports, code exports, and project artifact references. */
export class ArtifactRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly roomAgents: RoomAgentRepository,
  ) {}

  /** D173: validate and persist the host's selected project results in the same transaction as the new Run. */
  assertDiscussionArtifactVersions(runId: string, versionIds: readonly string[]): void {
    this.ctx.assertInitialized();
    const ids = z.array(idSchema).max(MAX_ARTIFACT_REFERENCES).parse(versionIds);
    if (new Set(ids).size !== ids.length) throw new ContractError('invalid_input');
    const run = readRun(this.ctx, runId);
    if (!run) {
      if (ids.length) throw new ContractError('invalid_input');
      return;
    }
    this.assertProjectArtifactVersionsForRoom(run.roomId, ids);
  }

  assertProjectArtifactVersionsForRoom(projectRoomId: string, versionIds: readonly string[]): void {
    this.ctx.assertInitialized();
    const ids = z.array(idSchema).max(MAX_ARTIFACT_REFERENCES).parse(versionIds);
    if (new Set(ids).size !== ids.length) throw new ContractError('invalid_input');
    const room = this.roomAgents.getRoomConfiguration(projectRoomId);
    if (room?.kind !== 'project') {
      if (ids.length) throw new ContractError('invalid_input');
      return;
    }
    if (!ids.length) return;
    const rows = this.ctx.db
      .prepare(
        `SELECT v.id AS versionId,a.kind,v.content_json AS contentJson FROM artifact_versions v JOIN artifacts a ON a.id=v.artifact_id
      WHERE v.validation='valid' AND a.room_id=? AND v.id IN (${ids.map(() => '?').join(',')})`,
      )
      .all(projectRoomId, ...ids) as Array<{ versionId: string; kind: ArtifactKind; contentJson: string }>;
    if (rows.length !== ids.length) throw new ContractError('invalid_input');
    let total = 0;
    for (const row of rows) {
      const parsed = artifactContentSchemas[row.kind].safeParse(JSON.parse(row.contentJson) as unknown);
      if (!parsed.success) throw new ContractError('invalid_input');
      const content = JSON.stringify(parsed.data, null, 2);
      total += content.length;
      if (content.length > MAX_ARTIFACT_REFERENCE_CHARS || total > MAX_ARTIFACT_REFERENCE_TOTAL_CHARS) throw new ContractError('invalid_input');
    }
  }

  insertDiscussionArtifactRefs(runId: string, versionIds: readonly string[]): void {
    this.assertDiscussionArtifactVersions(runId, versionIds);
    if (!versionIds.length) return;
    const run = readRun(this.ctx, runId)!;
    const insert = this.ctx.db.prepare('INSERT INTO discussion_artifact_refs(run_id,project_room_id,artifact_version_id,created_at) VALUES(?,?,?,?)');
    const timestamp = now();
    versionIds.forEach(versionId => insert.run(runId, run.roomId, versionId, timestamp));
  }

  /** D173: one current valid version per artifact, across every discussion in the project. */
  listProjectArtifacts(projectRoomId: string): ProjectArtifactRecord[] {
    this.ctx.assertInitialized();
    const room = this.roomAgents.getRoomConfiguration(projectRoomId);
    if (!room || room.kind !== 'project') throw new ContractError('invalid_input');
    const rows = this.ctx.db
      .prepare(
        `SELECT a.id AS artifactId,a.run_id AS runId,a.room_id AS roomId,v.id AS versionId,
        a.kind,v.version_number AS versionNumber,v.content_json AS contentJson,v.created_at AS createdAt,
        source.id AS sourceRunId,source.task AS sourceTask,source.created_at AS sourceCreatedAt,sourceRoom.name AS sourceName
      FROM artifacts a JOIN artifact_versions v ON v.artifact_id=a.id
      JOIN workflow_runs source ON source.id=a.run_id JOIN rooms sourceRoom ON sourceRoom.id=source.room_id
      WHERE a.room_id=? AND v.validation='valid'
        AND v.version_number=(SELECT MAX(latest.version_number) FROM artifact_versions latest WHERE latest.artifact_id=a.id AND latest.validation='valid')
      ORDER BY v.created_at DESC,v.id DESC`,
      )
      .all(projectRoomId) as Array<{
      artifactId: string;
      runId: string;
      roomId: string;
      versionId: string;
      kind: ArtifactKind;
      versionNumber: number;
      contentJson: string;
      createdAt: string;
      sourceRunId: string;
      sourceTask: string | null;
      sourceCreatedAt: string;
      sourceName: string;
    }>;
    return rows.flatMap(row => {
      const schema = artifactContentSchemas[row.kind];
      const parsed = schema.safeParse(JSON.parse(row.contentJson) as unknown);
      if (!parsed.success) return [];
      const title = parsed.data.title;
      return [
        {
          artifactId: row.artifactId,
          runId: row.runId,
          roomId: row.roomId,
          versionId: row.versionId,
          kind: row.kind,
          versionNumber: row.versionNumber,
          title,
          createdAt: row.createdAt,
          sourceDiscussion: { runId: row.sourceRunId, name: row.sourceName, task: row.sourceTask ?? '', createdAt: row.sourceCreatedAt },
        },
      ];
    });
  }

  /** D174: read the references Main stored for this Run. The caller never supplies content or provenance. */
  listDiscussionArtifacts(runId: string): ArtifactReference[] {
    this.ctx.assertInitialized();
    const run = readRun(this.ctx, runId);
    if (!run) throw new ContractError('not_found');
    const rows = this.ctx.db
      .prepare(
        `SELECT a.id AS artifactId,v.id AS versionId,a.kind,v.content_json AS contentJson,
        a.room_id AS projectRoomId,source.id AS sourceRunId,sourceRoom.name AS sourceName,source.created_at AS sourceCreatedAt
      FROM discussion_artifact_refs ref JOIN artifact_versions v ON v.id=ref.artifact_version_id
      JOIN artifacts a ON a.id=v.artifact_id JOIN workflow_runs source ON source.id=a.run_id JOIN rooms sourceRoom ON sourceRoom.id=source.room_id
      WHERE ref.run_id=? AND ref.project_room_id=? AND v.validation='valid' ORDER BY ref.created_at,ref.artifact_version_id`,
      )
      .all(runId, run.roomId) as Array<{
      artifactId: string;
      versionId: string;
      kind: ArtifactKind;
      contentJson: string;
      projectRoomId: string;
      sourceRunId: string;
      sourceName: string;
      sourceCreatedAt: string;
    }>;
    const references: ArtifactReference[] = [];
    let total = 0;
    for (const row of rows) {
      const schema = artifactContentSchemas[row.kind];
      const parsed = schema.safeParse(JSON.parse(row.contentJson) as unknown);
      if (!parsed.success) throw new ContractError('invalid_state');
      const content = JSON.stringify(parsed.data, null, 2);
      total += content.length;
      if (content.length > MAX_ARTIFACT_REFERENCE_CHARS || total > MAX_ARTIFACT_REFERENCE_TOTAL_CHARS) throw new ContractError('invalid_input');
      references.push({
        artifactId: row.artifactId,
        versionId: row.versionId,
        kind: row.kind,
        title: parsed.data.title,
        projectRoomId: row.projectRoomId,
        sourceRunId: row.sourceRunId,
        sourceDiscussion: row.sourceName,
        sourceCreatedAt: row.sourceCreatedAt,
        content,
      });
    }
    return references;
  }

  // R14 (D118–D123) structured artifacts. Every write is append-only; a version's output and validation are set once.
  insertArtifact(input: { id: string; runId: string; roomId: string; kind: ArtifactKind; clientRequestId: string }): void {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('INSERT INTO artifacts(id,run_id,room_id,kind,client_request_id,created_at) VALUES(?,?,?,?,?,?)').run(input.id, input.runId, input.roomId, input.kind, input.clientRequestId, now());
  }

  /**
   * A new version with the message versions it is based on. A generated version starts pending with empty output;
   * a host edit is valid from the start. Sources must be completed messages of the same Run (D121).
   */
  insertArtifactVersion(input: {
    id: string;
    artifactId: string;
    runId: string;
    origin: ArtifactVersionRecord['origin'];
    parentVersionId?: string;
    clientRequestId: string;
    agentId?: string;
    sources: readonly string[];
    edit?: { rawOutput: string; contentJson: string };
  }): void {
    this.ctx.assertInitialized();
    z.array(idSchema).max(4096).parse(input.sources);
    this.ctx.transaction(() => {
      const timestamp = now();
      const number = this.ctx.db.prepare('SELECT COALESCE(MAX(version_number),0)+1 FROM artifact_versions WHERE artifact_id=?').pluck().get(input.artifactId) as number;
      const runOf = this.ctx.db.prepare('SELECT run_id FROM messages WHERE id=?').pluck();
      if (input.sources.some(id => runOf.get(id) !== input.runId)) throw new ContractError('invalid_input', 'sources');
      this.ctx.db
        .prepare(
          `INSERT INTO artifact_versions(id,artifact_id,run_id,version_number,origin,parent_version_id,client_request_id,agent_id,validation,raw_output,content_json,issues_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL,?,?)`,
        )
        .run(
          input.id,
          input.artifactId,
          input.runId,
          number,
          input.origin,
          input.parentVersionId ?? null,
          input.clientRequestId,
          input.agentId ?? null,
          input.edit ? 'valid' : 'pending',
          input.edit?.rawOutput ?? '',
          input.edit?.contentJson ?? null,
          timestamp,
          timestamp,
        );
      const source = this.ctx.db.prepare('INSERT INTO artifact_sources(version_id,message_id,run_id,position) VALUES(?,?,?,?)');
      input.sources.forEach((messageId, position) => source.run(input.id, messageId, input.runId, position));
    });
  }

  insertArtifactRequest(input: { requestId: string; versionId: string; runId: string; agentId: string; inputSnapshot: StreamChatInputRecord }): void {
    this.ctx.assertInitialized();
    const timestamp = now();
    this.ctx.db
      .prepare(`INSERT INTO artifact_requests(request_id,version_id,run_id,agent_id,status,finish_reason,input_snapshot,created_at,updated_at) VALUES(?,?,?,?,'generating',NULL,?,?,?)`)
      .run(input.requestId, input.versionId, input.runId, input.agentId, JSON.stringify(input.inputSnapshot), timestamp, timestamp);
  }

  listArtifactRequestIds(runId: string): string[] {
    this.ctx.assertInitialized();
    return this.ctx.db.prepare('SELECT request_id FROM artifact_requests WHERE run_id=? ORDER BY created_at,rowid').pluck().all(runId) as string[];
  }

  /** The output received so far, kept as evidence while the request streams. */
  setArtifactOutput(versionId: string, rawOutput: string): void {
    this.ctx.assertInitialized();
    this.ctx.db.prepare('UPDATE artifact_versions SET raw_output=?,updated_at=? WHERE id=?').run(rawOutput, now(), versionId);
  }

  finishArtifactRequest(requestId: string, status: 'completed' | 'failed' | 'aborted', finishReason?: 'stop' | 'length', errorCode?: ErrorCode): void {
    this.ctx.assertInitialized();
    if (errorCode !== undefined) errorCodeSchema.parse(errorCode);
    const result = this.ctx.db
      .prepare("UPDATE artifact_requests SET status=?,finish_reason=?,error_code=?,updated_at=? WHERE request_id=? AND status='generating'")
      .run(status, finishReason ?? null, status === 'completed' ? null : (errorCode ?? null), now(), requestId);
    if (result.changes !== 1) throw new Error('Artifact request is not generating');
  }

  /** The one validation of a completed generated version. */
  validateArtifactVersion(versionId: string, outcome: { contentJson: string } | { issues: ArtifactIssue[] } | { empty: string }): void {
    this.ctx.assertInitialized();
    const [validation, content, issues, empty] =
      'contentJson' in outcome
        ? ['valid', outcome.contentJson, null, null]
        : 'empty' in outcome
          ? ['empty', null, null, outcome.empty]
          : ['invalid', null, JSON.stringify(outcome.issues), null];
    const result = this.ctx.db
      .prepare("UPDATE artifact_versions SET validation=?,content_json=?,issues_json=?,empty_reason=?,updated_at=? WHERE id=? AND validation='pending'")
      .run(validation, content, issues, empty, now(), versionId);
    if (result.changes !== 1) throw new Error('Artifact version is already validated');
  }

  insertArtifactExport(input: { id: string; versionId: string; runId: string; clientRequestId: string; format: 'markdown' | 'json'; target: 'clipboard' | 'file'; fileName?: string }): void {
    this.ctx.assertInitialized();
    this.ctx.db
      .prepare('INSERT INTO artifact_exports(id,version_id,run_id,client_request_id,format,target,file_name,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(input.id, input.versionId, input.runId, input.clientRequestId, input.format, input.target, input.fileName ?? null, now());
  }

  /** What an earlier delivery of the same clientRequestId did in this Run, if anything (artifact commands are idempotent). */
  findArtifactWrite(runId: string, clientRequestId: string): { kind: 'artifact' | 'version' | 'export'; id: string } | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db
      .prepare(
        `SELECT 'version' AS kind,id FROM artifact_versions WHERE run_id=? AND client_request_id=?
      UNION ALL SELECT 'export',id FROM artifact_exports WHERE run_id=? AND client_request_id=?`,
      )
      .get(runId, clientRequestId, runId, clientRequestId) as { kind: 'version' | 'export'; id: string } | undefined;
    return row;
  }

  getArtifactExport(id: string): { id: string; versionId: string; format: 'markdown' | 'json'; target: 'clipboard' | 'file'; fileName?: string } | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db.prepare('SELECT id,version_id AS versionId,format,target,file_name AS fileName FROM artifact_exports WHERE id=?').get(id) as
      | { id: string; versionId: string; format: 'markdown' | 'json'; target: 'clipboard' | 'file'; fileName: string | null }
      | undefined;
    if (!row) return;
    const { fileName, ...rest } = row;
    return { ...rest, ...(fileName === null ? {} : { fileName }) };
  }

  /** R15: one write and its per-file results, recorded after the files were handled; never the file contents. */
  insertCodeExport(input: Omit<CodeExportRecord, 'createdAt'>): string {
    this.ctx.assertInitialized();
    return this.ctx.transaction(() => {
      const createdAt = now();
      this.ctx.db.prepare('INSERT INTO code_exports(id,version_id,run_id,client_request_id,root_path,created_at) VALUES(?,?,?,?,?,?)').run(input.id, input.versionId, input.runId, input.clientRequestId, input.rootPath, createdAt);
      const file = this.ctx.db.prepare('INSERT INTO code_export_files(export_id,position,path,action,outcome,reason,content_sha256,byte_count) VALUES(?,?,?,?,?,?,?,?)');
      input.files.forEach((entry, position) => file.run(input.id, position, entry.path, entry.action, entry.outcome, entry.reason ?? null, entry.contentSha256, entry.bytes));
      return createdAt;
    });
  }

  /** The earlier write of the same clientRequestId in this Run, if any (a write is never repeated). */
  findCodeExport(runId: string, clientRequestId: string): CodeExportRecord | undefined {
    this.ctx.assertInitialized();
    const row = this.ctx.db
      .prepare('SELECT id,version_id AS versionId,run_id AS runId,client_request_id AS clientRequestId,root_path AS rootPath,created_at AS createdAt FROM code_exports WHERE run_id=? AND client_request_id=?')
      .get(runId, clientRequestId) as Omit<CodeExportRecord, 'files'> | undefined;
    if (!row) return;
    const files = (
      this.ctx.db.prepare('SELECT path,action,outcome,reason,content_sha256 AS contentSha256,byte_count AS bytes FROM code_export_files WHERE export_id=? ORDER BY position').all(row.id) as Array<
        Omit<CodeExportFileRecord, 'reason'> & { reason: string | null }
      >
    ).map(({ reason, ...entry }) => ({ ...entry, ...(reason === null ? {} : { reason }) }));
    return { ...row, files };
  }

  listArtifacts(runId: string): ArtifactRecord[] {
    requireRun(this.ctx, runId);
    return this.ctx.transaction(() => {
      const artifacts = this.ctx.db.prepare('SELECT id,run_id AS runId,room_id AS roomId,kind,client_request_id AS clientRequestId,created_at AS createdAt FROM artifacts WHERE run_id=? ORDER BY created_at,rowid').all(runId) as Array<
        Omit<ArtifactRecord, 'versions'>
      >;
      const versions = this.ctx.db
        .prepare(
          `SELECT id,artifact_id AS artifactId,run_id AS runId,version_number AS number,origin,parent_version_id AS parentVersionId,client_request_id AS clientRequestId,
        agent_id AS agentId,validation,raw_output AS rawOutput,content_json AS contentJson,issues_json AS issuesJson,empty_reason AS emptyReason,created_at AS createdAt,updated_at AS updatedAt
        FROM artifact_versions WHERE run_id=? ORDER BY artifact_id,version_number`,
        )
        .all(runId) as RawArtifactVersion[];
      const requests = new Map(
        (
          this.ctx.db.prepare(`SELECT request_id AS requestId,version_id AS versionId,status,finish_reason AS finishReason,error_code AS errorCode,created_at AS createdAt FROM artifact_requests WHERE run_id=?`).all(
            runId,
          ) as Array<{ requestId: string; versionId: string; status: ArtifactRequestRecord['status']; finishReason: 'stop' | 'length' | null; errorCode: string | null; createdAt: string }>
        ).map(({ versionId, finishReason, errorCode, ...request }) => [
          versionId,
          { ...request, ...(finishReason === null ? {} : { finishReason }), ...(errorCode === null ? {} : { errorCode: errorCodeSchema.parse(errorCode) }) },
        ]),
      );
      const sources = new Map<string, string[]>();
      for (const row of this.ctx.db.prepare('SELECT version_id AS versionId,message_id AS messageId FROM artifact_sources WHERE run_id=? ORDER BY version_id,position').all(runId) as Array<{
        versionId: string;
        messageId: string;
      }>) {
        sources.set(row.versionId, [...(sources.get(row.versionId) ?? []), row.messageId]);
      }
      const exports = new Map<string, ArtifactVersionRecord['exports']>();
      for (const row of this.ctx.db.prepare('SELECT id,version_id AS versionId,format,target,file_name AS fileName,created_at AS createdAt FROM artifact_exports WHERE run_id=? ORDER BY created_at,rowid').all(
        runId,
      ) as Array<{ id: string; versionId: string; format: 'markdown' | 'json'; target: 'clipboard' | 'file'; fileName: string | null; createdAt: string }>) {
        const { versionId, fileName, ...entry } = row;
        exports.set(versionId, [...(exports.get(versionId) ?? []), { ...entry, ...(fileName === null ? {} : { fileName }) }]);
      }
      const codeWrites = new Map<string, ArtifactVersionRecord['codeWrites']>();
      for (const row of this.ctx.db
        .prepare(
          `SELECT e.id,e.version_id AS versionId,e.root_path AS rootPath,e.created_at AS createdAt,
          SUM(f.outcome='written') AS written,SUM(f.outcome='skipped') AS skipped,SUM(f.outcome='failed') AS failed
        FROM code_exports e JOIN code_export_files f ON f.export_id=e.id WHERE e.run_id=? GROUP BY e.id ORDER BY e.created_at,e.rowid`,
        )
        .all(runId) as Array<{ id: string; versionId: string; rootPath: string; createdAt: string; written: number; skipped: number; failed: number }>) {
        const { versionId, ...entry } = row;
        codeWrites.set(versionId, [...(codeWrites.get(versionId) ?? []), entry]);
      }
      return artifacts.map(artifact => ({
        ...artifact,
        versions: versions
          .filter(version => version.artifactId === artifact.id)
          .map(({ parentVersionId, agentId, ...version }) => ({
            ...version,
            ...(parentVersionId === null ? {} : { parentVersionId }),
            ...(agentId === null ? {} : { agentId }),
            ...(requests.has(version.id) ? { request: requests.get(version.id)! } : {}),
            sources: sources.get(version.id) ?? [],
            exports: exports.get(version.id) ?? [],
            codeWrites: codeWrites.get(version.id) ?? [],
          })),
      }));
    });
  }
}
