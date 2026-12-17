import DatabaseDriver from 'better-sqlite3';
import { chmodSync } from 'node:fs';
import { mkdir, lstat, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { AgentInput, CreateStandaloneInput, ProviderInput, RoomInput, RoomMessagePageInput, RoomRunPageInput } from '../../shared/contracts/configuration';
import type { StreamChatInput as StreamChatInputRecord } from '../../shared/contracts/provider';
import type { ArtifactIssue, ArtifactKind } from '../../shared/schemas/artifact';
import type { ImageAttachment } from '../../shared/schemas/attachment';
import { sequenceSchema } from '../../shared/schemas/common';
import type { DocumentContent } from '../../shared/schemas/document';
import type { ErrorCode } from '../../shared/schemas/error';
import type { BlindAnalysis, BlindAnalysisStatus, BlindBatchStatus, GroupChatClassification, GroupChatRoundState, GroupChatScheduleStatus } from '../../shared/schemas/groupChat';
import type { Memory, MemoryListInput } from '../../shared/schemas/memory';
import type { CreateAttemptInput, ExecutionMetadata, MessageCursor, RequestAttempt } from '../../shared/schemas/persistence';
import type { UsageKind } from '../../shared/schemas/usage';
import { createVerifiedBackup, type VerifiedBackup } from './backup/createVerifiedBackup';
import { migration2 } from './migrations/v2';
import { migration3 } from './migrations/v3';
import { migration4 } from './migrations/v4';
import { migration5 } from './migrations/v5';
import { migration6 } from './migrations/v6';
import { migration7 } from './migrations/v7';
import { migration8 } from './migrations/v8';
import { migration9 } from './migrations/v9';
import { migration10 } from './migrations/v10';
import { migration11 } from './migrations/v11';
import { migration12 } from './migrations/v12';
import { migration13 } from './migrations/v13';
import { migration14 } from './migrations/v14';
import { migration15 } from './migrations/v15';
import { migration16 } from './migrations/v16';
import { migration17 } from './migrations/v17';
import { migration18 } from './migrations/v18';
import { migration19 } from './migrations/v19';
import { migration20 } from './migrations/v20';
import { migration21 } from './migrations/v21';
import { migration22 } from './migrations/v22';
import { migration23 } from './migrations/v23';
import { migration24 } from './migrations/v24';
import { migration25 } from './migrations/v25';
import { migration26 } from './migrations/v26';
import { prepareRestore } from './recovery/prepareRestore';
import { validateDatabase } from './recovery/validateDatabase';
import { ArtifactRepository } from './repositories/ArtifactRepository';
import { now, type RepositoryContext } from './repositories/context';
import { DocumentAttachmentRepository } from './repositories/DocumentAttachmentRepository';
import { GroupChatRepository } from './repositories/GroupChatRepository';
import { HostActionRepository } from './repositories/HostActionRepository';
import { MemoryRepository } from './repositories/MemoryRepository';
import { ProviderKeyRepository } from './repositories/ProviderKeyRepository';
import { RoomAgentRepository } from './repositories/RoomAgentRepository';
import { RunExecutionRepository } from './repositories/RunExecutionRepository';
import { RunSnapshotForkRepository } from './repositories/RunSnapshotForkRepository';
import { SearchRepository } from './repositories/SearchRepository';
import { UsageSummaryRepository } from './repositories/UsageSummaryRepository';
import type {
  ArtifactVersionRecord,
  CodeExportRecord,
  ContinuationRecord,
  GroupChatSpeaker,
  HostActionRecord,
  InstructionRevisionRecord,
  MessageRecord,
  ModelDiscovery,
  PersistedRunEvent,
  RoomRecord,
  RunEventRecord,
  RunRecord,
  VersionInput,
} from './types';

export * from './types';

const migrations = [
  `
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      objective TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      base_url TEXT,
      api_key_reference TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL,
      role_template_id TEXT NOT NULL,
      provider_id TEXT,
      model_id TEXT,
      system_prompt TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'automatic',
      workflow_snapshot TEXT NOT NULL,
      current_turn_id TEXT,
      current_agent_id TEXT,
      max_turns INTEGER NOT NULL DEFAULT 12,
      max_duration_ms INTEGER NOT NULL DEFAULT 300000,
      output_token_limit INTEGER NOT NULL DEFAULT 1024,
      started_at TEXT,
      finished_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS turns (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
      status TEXT NOT NULL,
      request_id TEXT NOT NULL,
      turn_index INTEGER NOT NULL,
      partial_content TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(run_id, turn_index)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      run_id TEXT REFERENCES workflow_runs(id) ON DELETE SET NULL,
      turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,
      sender_type TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      parent_version_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS run_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      turn_id TEXT,
      sequence INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      UNIQUE(run_id, sequence)
    );
    CREATE TABLE IF NOT EXISTS key_records (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      encrypted_value TEXT NOT NULL,
      backend TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schema_backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version INTEGER NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agents_room ON agents(room_id, display_order);
    CREATE INDEX IF NOT EXISTS idx_runs_room ON workflow_runs(room_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_turns_run ON turns(run_id, turn_index);
    CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_events_run_sequence ON run_events(run_id, sequence);
  `,
  migration2,
  migration3,
  migration4,
  migration5,
  migration6,
  migration7,
  migration8,
  migration9,
  migration10,
  migration11,
  migration12,
  migration13,
  migration14,
  migration15,
  migration16,
  migration17,
  migration18,
  migration19,
  migration20,
  migration21,
  migration22,
  migration23,
  migration24,
  migration25,
  migration26,
];

/** SQLite persistence facade managing lifecycle, migrations, backups, and domain repositories. */
export class Database {
  private readonly db: DatabaseDriver.Database;
  private readonly filename: string;
  private initialized = false;
  private initialization?: Promise<void>;
  private readonly commitCallbacks: Array<() => void> = [];

  private readonly providerKeys: ProviderKeyRepository;
  private readonly memories: MemoryRepository;
  private readonly search: SearchRepository;
  private readonly usageSummaries: UsageSummaryRepository;
  private readonly groupChats: GroupChatRepository;
  private readonly hostActions: HostActionRepository;
  private readonly roomAgents: RoomAgentRepository;
  private readonly docAttachments: DocumentAttachmentRepository;
  private readonly artifacts: ArtifactRepository;
  private readonly runExecution: RunExecutionRepository;
  private readonly runSnapshotFork: RunSnapshotForkRepository;

  constructor(filename: string) {
    this.filename = filename;
    this.db = new DatabaseDriver(filename);
    this.db.pragma('foreign_keys = ON');
    const ctx: RepositoryContext = { db: this.db, filename: this.filename, assertInitialized: () => this.assertInitialized(), transaction: work => this.transaction(work), afterCommit: work => this.afterCommit(work) };
    this.providerKeys = new ProviderKeyRepository(ctx);
    this.memories = new MemoryRepository(ctx);
    this.search = new SearchRepository(ctx);
    this.usageSummaries = new UsageSummaryRepository(ctx);
    this.groupChats = new GroupChatRepository(ctx);
    this.hostActions = new HostActionRepository(ctx);
    this.roomAgents = new RoomAgentRepository(ctx, this.providerKeys);
    this.docAttachments = new DocumentAttachmentRepository(ctx, this.roomAgents);
    this.artifacts = new ArtifactRepository(ctx, this.roomAgents);
    this.runExecution = new RunExecutionRepository(ctx, this.hostActions, this.roomAgents, this.docAttachments, this.artifacts, { getMessage: id => this.getMessage(id), getRunEventSequence: runId => this.getRunEventSequence(runId) });
    this.runSnapshotFork = new RunSnapshotForkRepository(ctx, this.providerKeys, this.usageSummaries, this.groupChats, this.hostActions, this.roomAgents, this.docAttachments, this.artifacts, this.runExecution, { getRun: id => this.getRun(id) });
  }

  initialize(): void | Promise<void> {
    if (this.initialized) return;
    if (this.initialization) return this.initialization;
    const tables = this.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
    const versions = tables.includes('schema_migrations') ? (this.db.prepare('SELECT version FROM schema_migrations ORDER BY version').pluck().all() as number[]) : [];
    if (versions.some((v, i) => v !== i + 1) || (versions.at(-1) ?? 0) > migrations.length) throw new Error('Database migration failed: unsupported migration ledger');
    const version = versions.at(-1) ?? 0;
    const empty = versions.length === 0 && tables.every(table => table === 'schema_migrations');
    if (!empty) {
      // Refuse incomplete/conflicting databases before changing the ledger or journal.
      validateDatabase(this.db);
      if (this.filename !== ':memory:' && version < migrations.length) {
        this.initialization = this.backupAndMigrate(version);
        return this.initialization;
      }
    }
    this.migrate(version);
  }

  private migrate(version: number, backup?: VerifiedBackup): void {
    // D193: migration 26 rebuilds `artifacts` (referenced by `artifact_versions.artifact_id`).
    // SQLite's documented 12-step rebuild requires foreign_keys OFF outside the transaction and PRAGMA foreign_key_check
    // inside the transaction (enforced by validateDatabase before commit), then restoring foreign_keys ON in finally.
    const disableForeignKeys = version < 26 && migrations.length >= 26;
    if (disableForeignKeys) this.db.pragma('foreign_keys = OFF');
    try {
      this.db.transaction(() => {
        this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);');
        migrations.forEach((migration, index) => {
          const next = index + 1;
          if (next <= version) return;
          this.db.exec(migration);
          this.db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(next, now());
        });
        validateDatabase(this.db);
        if (backup) {
          this.db
            .prepare('INSERT INTO schema_backups(version,path,created_at,sha256,byte_count,total_pages,evidence_sha256,validation_json,verified_at) VALUES(?,?,?,?,?,?,?,?,?)')
            .run(backup.validation.schemaVersion, backup.path, now(), backup.sha256, backup.bytes, backup.totalPages, backup.validation.evidenceSha256, JSON.stringify(backup.validation), now());
        }
      })();
    } catch (error) {
      this.initialized = false;
      throw new Error(`Database migration failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (disableForeignKeys) {
        this.db.pragma('legacy_alter_table = OFF');
        this.db.pragma('foreign_keys = ON');
      }
    }
    this.initialized = true;
    this.db.pragma('journal_mode = WAL');
    if (this.filename !== ':memory:') chmodSync(this.filename, 0o600);
  }

  private async backupDirectory(): Promise<string> {
    // Canonicalize the database's parent first so legitimate ancestor symlinks
    // (macOS /var -> /private/var, relocated home folders) are accepted, while a
    // symlinked or redirected `backups` directory itself is still rejected below.
    const directory = join(await realpath(dirname(resolve(this.filename))), 'backups');
    await mkdir(directory, { mode: 0o700, recursive: true });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 || (await realpath(directory)) !== directory) throw new Error('Unsafe backup directory');
    return directory;
  }

  private async backupAndMigrate(version: number): Promise<void> {
    const directory = await this.backupDirectory();
    const backup = await createVerifiedBackup(this.db, directory);
    const candidate = await prepareRestore(backup, directory);
    try {
      this.migrate(version, backup);
    } finally {
      await rm(candidate.directory, { recursive: true, force: true });
    }
  }

  async prepareRegisteredRestore(id: number): Promise<VerifiedBackup & { directory: string }> {
    this.assertInitialized();
    sequenceSchema.refine(n => n > 0).parse(id);
    const row = this.db.prepare('SELECT path,sha256,byte_count,total_pages,evidence_sha256,validation_json,verified_at FROM schema_backups WHERE id=?').get(id) as
      | { path: string; sha256: string | null; byte_count: number; total_pages: number; evidence_sha256: string; validation_json: string | null; verified_at: string | null }
      | undefined;
    if (!row?.verified_at || !row.sha256 || !row.validation_json) throw new Error('Backup has not been verified');
    const directory = await this.backupDirectory();
    if (dirname(row.path) !== directory || !/^backup-[0-9a-f-]+\.sqlite3$/u.test(row.path.slice(directory.length + 1))) throw new Error('Untrusted backup path');
    const validation = JSON.parse(row.validation_json) as VerifiedBackup['validation'];
    if (validation.evidenceSha256 !== row.evidence_sha256) throw new Error('Backup evidence mismatch');
    return prepareRestore({ path: row.path, sha256: row.sha256, bytes: row.byte_count, totalPages: row.total_pages, validation }, directory);
  }

  transaction<T>(work: () => T): T {
    this.assertInitialized();
    const outer = !this.db.inTransaction;
    const marker = this.commitCallbacks.length;
    let result: T;
    try { result = this.db.transaction(work)(); }
    catch (error) { this.commitCallbacks.splice(marker); throw error; }
    if (outer) for (const callback of this.commitCallbacks.splice(0)) callback();
    return result;
  }

  afterCommit(work: () => void): void { if (this.db.inTransaction) this.commitCallbacks.push(work); else work(); }
  close(): void { if (this.db.open) this.db.close(); }
  private assertInitialized(): void { if (!this.initialized) throw new Error('Database has not been initialized'); }

  // Memory domain
  getMemorySettings() { return this.memories.getMemorySettings(); }
  setMemoryEnabled(enabled: boolean) { return this.memories.setMemoryEnabled(enabled); }
  getProjectMemorySettings(projectRoomId: string) { return this.memories.getProjectMemorySettings(projectRoomId); }
  setProjectUseGlobalMemory(projectRoomId: string, useGlobalMemory: boolean) { return this.memories.setProjectUseGlobalMemory(projectRoomId, useGlobalMemory); }
  listMemories(input: MemoryListInput = {}) { return this.memories.listMemories(input); }
  insertMemory(input: Omit<Memory, 'createdAt' | 'updatedAt'>) { return this.memories.insertMemory(input); }
  getMemory(id: string) { return this.memories.getMemory(id); }
  updateMemoryContent(id: string, content: string) { return this.memories.updateMemoryContent(id, content); }
  updateMemoryWithSource(id: string, content: string, sourceRoomId: string, sourceMessageId: string) { return this.memories.updateMemoryWithSource(id, content, sourceRoomId, sourceMessageId); }
  updateMemoryWithTaskSource(id: string, content: string, sourceRoomId: string, sourceRunId: string) { return this.memories.updateMemoryWithTaskSource(id, content, sourceRoomId, sourceRunId); }
  insertMemoryOrganizerRequest(request: { requestId: string; runId: string; agentId: string; providerId: string; modelId: string; inputSnapshot: StreamChatInputRecord }) { this.memories.insertMemoryOrganizerRequest(request); }
  finishMemoryOrganizerRequest(requestId: string, status: 'completed' | 'invalid' | 'failed' | 'aborted', outputText: string) { this.memories.finishMemoryOrganizerRequest(requestId, status, outputText); }
  deleteMemory(id: string) { this.memories.deleteMemory(id); }

  // Room & Agent domain
  insertRoom(room: RoomRecord) { this.roomAgents.insertRoom(room); }
  getRoom(id: string) { return this.roomAgents.getRoom(id); }
  insertAgent(agent: { id: string; roomId: string; displayName: string; roleTemplateId: string; displayOrder: number }) { this.roomAgents.insertAgent(agent); }
  listAgents(roomId: string, validateRealSelection?: (providerId: string, modelId: string) => void) { return this.roomAgents.listAgents(roomId, validateRealSelection); }
  createRoom(input: RoomInput) { return this.roomAgents.createRoom(input); }
  updateRoom(input: RoomInput) { return this.roomAgents.updateRoom(input); }
  getRoomConfiguration(id: string) { return this.roomAgents.getRoomConfiguration(id); }
  listRooms(input: { includeArchived?: boolean } = {}) { return this.roomAgents.listRooms(input); }
  getLineup() { return this.roomAgents.getLineup(); }
  createStandalone(input: CreateStandaloneInput, newId: () => string) { return this.roomAgents.createStandalone(input, newId); }
  archiveRoom(id: string, archived = true) { return this.roomAgents.archiveRoom(id, archived); }
  deleteRoom(id: string) { this.roomAgents.deleteRoom(id); }
  createAgent(input: AgentInput) { return this.roomAgents.createAgent(input); }
  updateAgent(input: AgentInput) { return this.roomAgents.updateAgent(input); }
  getAgentConfiguration(id: string) { return this.roomAgents.getAgentConfiguration(id); }
  listAgentConfigurations(roomId: string, includeArchived = false) { return this.roomAgents.listAgentConfigurations(roomId, includeArchived); }
  reorderAgents(roomId: string, agentIds: string[]) { return this.roomAgents.reorderAgents(roomId, agentIds); }
  archiveAgent(id: string, archived = true) { return this.roomAgents.archiveAgent(id, archived); }
  deleteAgent(id: string) { this.roomAgents.deleteAgent(id); }

  // Provider & Key domain
  purgeKeyLikeModelIds() { return this.providerKeys.purgeKeyLikeModelIds(); }
  storeKeyRecord(record: { id: string; providerId: string; encryptedValue: string; backend: string }) { this.providerKeys.storeKeyRecord(record); }
  rawKeyRecord(id: string) { return this.providerKeys.rawKeyRecord(id); }
  deleteKeyRecord(id: string) { this.providerKeys.deleteKeyRecord(id); }
  createProvider(input: ProviderInput) { return this.providerKeys.createProvider(input); }
  updateProvider(input: ProviderInput) { return this.providerKeys.updateProvider(input); }
  getProviderConfiguration(id: string) { return this.providerKeys.getProviderConfiguration(id); }
  listProviderSummaries() { return this.providerKeys.listProviderSummaries(); }
  validateModelSelection(providerId: string, modelId: string) { return this.providerKeys.validateModelSelection(providerId, modelId); }
  assertProviderMutable(id: string) { this.providerKeys.assertProviderMutable(id); }
  deleteProvider(id: string) { this.providerKeys.deleteProvider(id); }
  getModelDiscovery(providerId: string): ModelDiscovery | undefined { return this.providerKeys.getModelDiscovery(providerId); }
  saveModelDiscovery(providerId: string, outcome: ModelDiscovery['outcome'], modelIds?: readonly string[]) { this.providerKeys.saveModelDiscovery(providerId, outcome, modelIds); }
  clearModelDiscovery(providerId: string) { this.providerKeys.clearModelDiscovery(providerId); }
  getProviderKeyRevision(providerId: string) { return this.providerKeys.getProviderKeyRevision(providerId); }
  replaceProviderKey(providerId: string, record: { id: string; providerId: string; encryptedValue: string; backend: string } | null, expectedRevision: string) { this.providerKeys.replaceProviderKey(providerId, record, expectedRevision); }

  // Attachment & Document domain
  insertAttachment(attachment: ImageAttachment) { this.docAttachments.insertAttachment(attachment); }
  getAttachment(id: string) { return this.docAttachments.getAttachment(id); }
  assertAttachmentIds(ids: readonly string[] | undefined) { return this.docAttachments.assertAttachmentIds(ids); }
  sweepUnusedAttachments() { return this.docAttachments.sweepUnusedAttachments(); }
  getTaskAttachments(runId: string) { return this.docAttachments.getTaskAttachments(runId); }
  insertDocument(input: DocumentContent & { sha256: string }) { return this.docAttachments.insertDocument(input); }
  getDocument(id: string) { return this.docAttachments.getDocument(id); }
  getDocumentContent(id: string) { return this.docAttachments.getDocumentContent(id); }
  assertDocumentIds(ids: readonly string[] | undefined) { return this.docAttachments.assertDocumentIds(ids); }
  resolveProjectDocumentIdsForRoom(projectRoomId: string, explicitIds?: readonly string[]) { return this.docAttachments.resolveProjectDocumentIdsForRoom(projectRoomId, explicitIds); }
  getTaskDocuments(runId: string) { return this.docAttachments.getTaskDocuments(runId); }
  getTaskDocumentContents(runId: string) { return this.docAttachments.getTaskDocumentContents(runId); }
  getRunProjectDocuments(runId: string) { return this.docAttachments.getRunProjectDocuments(runId); }
  getRunProjectDocumentContents(runId: string) { return this.docAttachments.getRunProjectDocumentContents(runId); }
  getMessageDocuments(messageId: string) { return this.docAttachments.getMessageDocuments(messageId); }
  getMessageDocumentContents(messageId: string) { return this.docAttachments.getMessageDocumentContents(messageId); }
  listProjectDocuments(projectRoomId: string) { return this.docAttachments.listProjectDocuments(projectRoomId); }
  findProjectDocumentBySha256(projectRoomId: string, sha256: string) { return this.docAttachments.findProjectDocumentBySha256(projectRoomId, sha256); }
  addProjectDocument(projectRoomId: string, documentId: string) { return this.docAttachments.addProjectDocument(projectRoomId, documentId); }
  setProjectDocumentEnabled(projectDocumentId: string, enabled: boolean) { return this.docAttachments.setProjectDocumentEnabled(projectDocumentId, enabled); }
  deleteProjectDocument(projectDocumentId: string) { this.docAttachments.deleteProjectDocument(projectDocumentId); }
  sweepUnusedDocuments() { return this.docAttachments.sweepUnusedDocuments(); }

  // Usage & Summary domain
  openUsage(input: { requestId: string; runId: string; agentId: string; providerId: string; modelId: string; kind: UsageKind }) { this.usageSummaries.openUsage(input); }
  closeUsage(requestId: string, outcome: { state: 'reported'; inputTokens: number; outputTokens: number; cacheHitTokens?: number } | { state: 'unknown'; observed?: { inputTokens: number; outputTokens: number; cacheHitTokens?: number } } | { state: 'not_sent' }) { this.usageSummaries.closeUsage(requestId, outcome); }
  getUsage(requestId: string) { return this.usageSummaries.getUsage(requestId); }
  listRunUsage(runId: string) { return this.usageSummaries.listRunUsage(runId); }
  listAllUsage() { return this.usageSummaries.listAllUsage(); }
  listUsageLabels() { return this.usageSummaries.listUsageLabels(); }
  insertSummary(input: { id: string; runId: string; clientRequestId: string; agentId: string; covered: string[]; basedOnSummaryId?: string }) { this.usageSummaries.insertSummary(input); }
  insertSummaryRequest(input: { requestId: string; summaryId: string; runId: string; messageId: string; clientRequestId: string; agentId: string; inputSnapshot: StreamChatInputRecord }) { this.usageSummaries.insertSummaryRequest(input); }
  finishSummaryRequest(requestId: string, status: 'completed' | 'failed' | 'aborted', finishReason?: 'stop' | 'length') { this.usageSummaries.finishSummaryRequest(requestId, status, finishReason); }
  findSummaryRequestByClient(runId: string, clientRequestId: string) { return this.usageSummaries.findSummaryRequestByClient(runId, clientRequestId); }
  getSummaryRequest(requestId: string) { return this.usageSummaries.getSummaryRequest(requestId); }
  listSummaries(runId: string) { return this.usageSummaries.listSummaries(runId); }
  confirmSummaryVersion(input: { messageId: string; summaryId: string; runId: string; clientRequestId?: string }) { return this.usageSummaries.confirmSummaryVersion(input); }
  setSummaryUse(input: { messageId: string; summaryId: string; runId: string; clientRequestId: string; inUse: boolean }) { return this.usageSummaries.setSummaryUse(input); }
  findSummaryUseByClient(runId: string, clientRequestId: string) { return this.usageSummaries.findSummaryUseByClient(runId, clientRequestId); }
  findSummaryConfirmationByClient(runId: string, clientRequestId: string) { return this.usageSummaries.findSummaryConfirmationByClient(runId, clientRequestId); }

  // Artifact & Code Export domain
  assertDiscussionArtifactVersions(runId: string, versionIds: readonly string[]) { this.artifacts.assertDiscussionArtifactVersions(runId, versionIds); }
  assertProjectArtifactVersionsForRoom(projectRoomId: string, versionIds: readonly string[]) { this.artifacts.assertProjectArtifactVersionsForRoom(projectRoomId, versionIds); }
  insertDiscussionArtifactRefs(runId: string, versionIds: readonly string[]) { this.artifacts.insertDiscussionArtifactRefs(runId, versionIds); }
  listProjectArtifacts(projectRoomId: string) { return this.artifacts.listProjectArtifacts(projectRoomId); }
  listDiscussionArtifacts(runId: string) { return this.artifacts.listDiscussionArtifacts(runId); }
  insertArtifact(input: { id: string; runId: string; roomId: string; kind: ArtifactKind; clientRequestId: string }) { this.artifacts.insertArtifact(input); }
  insertArtifactVersion(input: { id: string; artifactId: string; runId: string; origin: ArtifactVersionRecord['origin']; parentVersionId?: string; clientRequestId: string; agentId?: string; sources: readonly string[]; edit?: { rawOutput: string; contentJson: string } }) { this.artifacts.insertArtifactVersion(input); }
  insertArtifactRequest(input: { requestId: string; versionId: string; runId: string; agentId: string; inputSnapshot: StreamChatInputRecord }) { this.artifacts.insertArtifactRequest(input); }
  setArtifactOutput(versionId: string, rawOutput: string) { this.artifacts.setArtifactOutput(versionId, rawOutput); }
  finishArtifactRequest(requestId: string, status: 'completed' | 'failed' | 'aborted', finishReason?: 'stop' | 'length', errorCode?: ErrorCode) { this.artifacts.finishArtifactRequest(requestId, status, finishReason, errorCode); }
  validateArtifactVersion(versionId: string, outcome: { contentJson: string } | { issues: ArtifactIssue[] } | { empty: string }) { this.artifacts.validateArtifactVersion(versionId, outcome); }
  insertArtifactExport(input: { id: string; versionId: string; runId: string; clientRequestId: string; format: 'markdown' | 'json'; target: 'clipboard' | 'file'; fileName?: string }) { this.artifacts.insertArtifactExport(input); }
  findArtifactWrite(runId: string, clientRequestId: string) { return this.artifacts.findArtifactWrite(runId, clientRequestId); }
  getArtifactExport(id: string) { return this.artifacts.getArtifactExport(id); }
  insertCodeExport(input: Omit<CodeExportRecord, 'createdAt'>) { return this.artifacts.insertCodeExport(input); }
  findCodeExport(runId: string, clientRequestId: string) { return this.artifacts.findCodeExport(runId, clientRequestId); }
  listArtifacts(runId: string) { return this.artifacts.listArtifacts(runId); }

  // Group Chat & Blind Batch domain
  insertGroupChatRound(round: { id: string; runId: string; messageId?: string; classification: GroupChatClassification; scheduleMore: boolean; speakers: ReadonlyArray<Pick<GroupChatSpeaker, 'agentId' | 'intent' | 'length' | 'source' | 'assignment'>> }) { this.groupChats.insertGroupChatRound(round); }
  appendGroupChatSpeakers(roundId: string, speakers: ReadonlyArray<Pick<GroupChatSpeaker, 'agentId' | 'intent' | 'length' | 'source' | 'assignment'>>, scheduleMore: boolean) { this.groupChats.appendGroupChatSpeakers(roundId, speakers, scheduleMore); }
  closeGroupChatRound(roundId: string, state: Exclude<GroupChatRoundState, 'open'>) { this.groupChats.closeGroupChatRound(roundId, state); }
  dropGroupChatSpeaker(roundId: string, position: number) { this.groupChats.dropGroupChatSpeaker(roundId, position); }
  startGroupChatSpeaker(roundId: string, position: number, turnId: string) { this.groupChats.startGroupChatSpeaker(roundId, position, turnId); }
  latestGroupChatRound(runId: string) { return this.groupChats.latestGroupChatRound(runId); }
  interruptedGroupChatRound(runId: string, before?: string) { return this.groupChats.interruptedGroupChatRound(runId, before); }
  openGroupChatRound(runId: string) { return this.groupChats.openGroupChatRound(runId); }
  groupChatSpeakerOfTurn(turnId: string) { return this.groupChats.groupChatSpeakerOfTurn(turnId); }
  lastGroupChatSpeaker(runId: string) { return this.groupChats.lastGroupChatSpeaker(runId); }
  firstGroupChatRoundId(runId: string) { return this.groupChats.firstGroupChatRoundId(runId); }
  firstScheduleOutput(roundId: string) { return this.groupChats.firstScheduleOutput(roundId); }
  scheduleModelRefused(providerId: string, modelId: string) { return this.groupChats.scheduleModelRefused(providerId, modelId); }
  insertScheduleRequest(request: { requestId: string; runId: string; roundId: string; agentId: string; providerId: string; modelId: string; inputSnapshot: StreamChatInputRecord }) { this.groupChats.insertScheduleRequest(request); }
  finishScheduleRequest(requestId: string, status: Exclude<GroupChatScheduleStatus, 'generating' | 'interrupted'>, outputText: string) { this.groupChats.finishScheduleRequest(requestId, status, outputText); }
  listScheduleRequests(runId: string) { return this.groupChats.listScheduleRequests(runId); }
  insertBlindBatch(input: { id: string; runId: string; roundId: string; turnIds: readonly string[] }) { return this.groupChats.insertBlindBatch(input); }
  updateBlindBatchStatus(batchId: string, status: BlindBatchStatus) { this.groupChats.updateBlindBatchStatus(batchId, status); }
  setBlindBatchAnalysis(batchId: string, patch: { status: BlindAnalysisStatus; requestId?: string | null; analysis?: BlindAnalysis | null; error?: string | null }) { return this.groupChats.setBlindBatchAnalysis(batchId, patch); }
  getBlindBatch(batchId: string) { return this.groupChats.getBlindBatch(batchId); }
  listBlindBatches(runId: string) { return this.groupChats.listBlindBatches(runId); }

  // Host Action, Continuation & Instruction Revision domain
  getHostAction(id: string) { return this.hostActions.getHostAction(id); }
  findHostAction(runId: string, clientRequestId: string) { return this.hostActions.findHostAction(runId, clientRequestId); }
  listHostActions(runId: string) { return this.hostActions.listHostActions(runId); }
  listContinuations(runId: string) { return this.hostActions.listContinuations(runId); }
  insertContinuation(continuation: Omit<ContinuationRecord, 'createdAt'>) { return this.hostActions.insertContinuation(continuation); }
  getPendingOverride(runId: string) { return this.hostActions.getPendingOverride(runId); }
  insertHostAction(action: Omit<HostActionRecord, 'createdAt' | 'updatedAt' | 'turnId'>) { return this.hostActions.insertHostAction(action); }
  settleHostAction(id: string, status: 'superseded' | 'cancelled' | 'expired') { this.hostActions.settleHostAction(id, status); }
  insertInstructionRevision(revision: Omit<InstructionRevisionRecord, 'createdAt' | 'revision'>) { return this.hostActions.insertInstructionRevision(revision); }
  listInstructionRevisions(runId: string) { return this.hostActions.listInstructionRevisions(runId); }

  // Run Execution, Turn, Message, Attempt & Event domain
  insertRun(run: Omit<Pick<RunRecord, 'id' | 'roomId' | 'status' | 'workflowSnapshot'>, 'status'> & { status: string } & Partial<ExecutionMetadata>, attachmentIds: readonly string[] = [], artifactVersionIds: readonly string[] = [], documentIds: readonly string[] = [], projectDocumentIds?: readonly string[]) {
    this.runExecution.insertRun(run, attachmentIds, artifactVersionIds, documentIds, projectDocumentIds);
  }
  updateRun(id: string, patch: { maxDurationMs?: number; status?: string; mode?: 'automatic' | 'step'; currentTurnId?: string | null; currentAgentId?: string | null; startedAt?: string | null; finishedAt?: string | null; lastError?: string | null }) { this.runExecution.updateRun(id, patch); }
  getRun(id: string) { return this.runExecution.getRun(id); }
  updateRunTitle(id: string, title: string, options?: { onlyIfUnset?: boolean }) { return this.runExecution.updateRunTitle(id, title, options); }
  updateRunProgress(id: string, patch: { elapsedExecutionMs?: number; nextTurnIndex?: number }) { this.runExecution.updateRunProgress(id, patch); }
  markInFlightRunsInterrupted() { return this.runExecution.markInFlightRunsInterrupted(); }
  insertTurn(turn: { id: string; runId: string; agentId: string; status: string; requestId: string; turnIndex: number; overrideActionId?: string; continuationId?: string }) { this.runExecution.insertTurn(turn); }
  updateTurn(id: string, patch: { status?: string; partialContent?: string }) { this.runExecution.updateTurn(id, patch); }
  listTurns(runId: string) { return this.runExecution.listTurns(runId); }
  getTurn(id: string) { return this.runExecution.getTurn(id); }
  insertMessage(message: MessageRecord, version: VersionInput = {}) { this.runExecution.insertMessage(message, version); }
  activateVersion(messageId: string) { this.runExecution.activateVersion(messageId); }
  getVersion(messageId: string) { return this.runExecution.getVersion(messageId); }
  listVersions(runId: string) { return this.runExecution.listVersions(runId); }
  updateMessage(id: string, content: string, status = 'streaming') { this.runExecution.updateMessage(id, content, status); }
  updateMessageReasoning(id: string, reasoning: string) { this.runExecution.updateMessageReasoning(id, reasoning); }
  getMessage(id: string) { return this.runExecution.getMessage(id); }
  listMessages(roomId: string) { return this.runExecution.listMessages(roomId); }
  createAttempt(input: CreateAttemptInput) { return this.runExecution.createAttempt(input); }
  getAttempt(requestId: string) { return this.runExecution.getAttempt(requestId); }
  listAttempts(runId: string) { return this.runExecution.listAttempts(runId); }
  getLatestAttemptRequestId(turnId: string) { return this.runExecution.getLatestAttemptRequestId(turnId); }
  updateAttempt(requestId: string, patch: { status?: RequestAttempt['status']; providerRequestId?: string; finishReason?: 'stop' | 'length' }) { this.runExecution.updateAttempt(requestId, patch); }
  listRunMessages(runId: string, options: { after?: MessageCursor; limit: number }) { return this.runExecution.listRunMessages(runId, options); }
  getRunEventSequence(runId: string) { return this.runExecution.getRunEventSequence(runId); }
  appendRunEvent(event: RunEventRecord) { return this.runExecution.appendRunEvent(event); }
  listRunEvents(runId: string, cursor: number): PersistedRunEvent[];
  listRunEvents(runId: string, options: { cursor: number; throughSequence: number; limit: number }): { events: PersistedRunEvent[]; nextCursor: number; throughSequence: number; hasMore: boolean };
  listRunEvents(runId: string, input: number | { cursor: number; throughSequence: number; limit: number }): PersistedRunEvent[] | { events: PersistedRunEvent[]; nextCursor: number; throughSequence: number; hasMore: boolean } {
    return typeof input === 'number' ? this.runExecution.listRunEvents(runId, input) : this.runExecution.listRunEvents(runId, input);
  }
  latestTurnFailure(runId: string) { return this.runExecution.latestTurnFailure(runId); }
  listStandalone(input: { includeArchived?: boolean } = {}) { return this.runExecution.listStandalone(input); }
  listRoomMessages(input: RoomMessagePageInput) { return this.runExecution.listRoomMessages(input); }
  listRoomRuns(input: RoomRunPageInput) { return this.runExecution.listRoomRuns(input); }

  // Run Snapshot & Fork domain
  readRunSnapshot(runId: string) { return this.runSnapshotFork.readRunSnapshot(runId); }
  readRunSubscription(runId: string, cursor: number) { return this.runSnapshotFork.readRunSubscription(runId, cursor); }
  forkRunFromMessage(input: { sourceRunId: string; targetMessageId: string; title?: string; newId?: () => string }) { return this.runSnapshotFork.forkRunFromMessage(input); }

  // FTS5 Search domain
  searchIndexedMessages(input: { query: string; limit: number; includeArchived: boolean }) { return this.search.searchIndexedMessages(input); }
  searchIndexedArtifacts(input: { query: string; limit: number; includeArchived: boolean }) { return this.search.searchIndexedArtifacts(input); }
}
