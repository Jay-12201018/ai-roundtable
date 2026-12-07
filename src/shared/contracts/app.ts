import type { z } from 'zod';
import type { createDemoResultSchema, NotifyInput, roomMessageSchema } from '../schemas/app';
import type { RunApiContract } from './run';
import type { RoomManagementApiContract, ProviderSettingsApiContract } from './configuration';
import type { HostCommand, HostCommandResult } from '../schemas/host';
import type { SummaryCommandResult, SummaryConfirmInput, SummaryGenerateInput, SummaryPreview, SummaryPreviewInput } from '../schemas/summary';
import type { ArtifactCommandResult, ArtifactEditInput, ArtifactExportInput, ArtifactExportResult, ArtifactGenerateInput, ArtifactList, ArtifactListInput,
  ArtifactPreview, ArtifactPreviewInput, ArtifactVersionDetail, ArtifactVersionInput, CodeCandidateList, ProjectArtifactList, ProjectArtifactListInput } from '../schemas/artifact';
import type { CodeExportChooseRootInput, CodeExportChooseRootResult, CodeExportPreview, CodeExportPreviewInput, CodeExportWriteInput, CodeExportWriteResult } from '../schemas/codeExport';
import type { UsageExportResult, UsageRange, UsageReport } from '../schemas/usage';
import type { AddImageInput, ImageAttachment } from '../schemas/attachment';
import type {
  AddDocumentInput,
  AddProjectDocumentInput,
  DeleteProjectDocumentInput,
  DocumentAttachment,
  DocumentContent,
  GetDocumentContentInput,
  ListProjectDocumentsInput,
  ProjectDocument,
  SetProjectDocumentEnabledInput,
} from '../schemas/document';
import type { MemoryApiContract } from './memory';
import type { SearchQueryInput, SearchQueryResult } from '../schemas/search';

export type RoomMessage = z.infer<typeof roomMessageSchema>;
export type CreateDemoResult = z.infer<typeof createDemoResultSchema>;
export interface RoomApiContract {
  createDemo(objective: string): Promise<CreateDemoResult>;
  getMessages(roomId: string): Promise<RoomMessage[]>;
}
/** R12 trusted host commands; each is idempotent per (runId, clientRequestId). */
export interface HostApiContract {
  command(input: HostCommand): Promise<HostCommandResult>;
}
/** D133: token usage: the report and a CSV export saved by Main. */
export interface UsageApiContract {
  /** D117: optional range over when requests were sent; omitted means all. */
  getReport(range?: UsageRange): Promise<UsageReport>;
  exportCsv(range?: UsageRange): Promise<UsageExportResult>;
}
/** D147 / D184: images & local document/code files the host attaches. Main validates bytes locally and never takes a path. */
export interface AttachmentApiContract {
  addImage(input: AddImageInput): Promise<ImageAttachment>;
  /** Optional for test fixtures built before D184; Preload always provides every method below. */
  addDocument?(input: AddDocumentInput): Promise<DocumentAttachment>;
  getDocumentContent?(input: GetDocumentContentInput): Promise<DocumentContent>;
  listProjectDocuments?(input: ListProjectDocumentsInput): Promise<ProjectDocument[]>;
  addProjectDocument?(input: AddProjectDocumentInput): Promise<ProjectDocument>;
  setProjectDocumentEnabled?(input: SetProjectDocumentEnabledInput): Promise<ProjectDocument>;
  deleteProjectDocument?(input: DeleteProjectDocumentInput): Promise<void>;
}
/** R13B conversation summaries: generation is always an explicit host request (D107). */
export interface SummaryApiContract {
  preview(input: SummaryPreviewInput): Promise<SummaryPreview>;
  generate(input: SummaryGenerateInput): Promise<SummaryCommandResult>;
  /** D140: use this version again after it was revoked. */
  confirm(input: SummaryConfirmInput): Promise<SummaryCommandResult>;
  /** D140: stop using this version; requests go back to the originals. */
  revoke(input: SummaryConfirmInput): Promise<SummaryCommandResult>;
}
/** R14 structured artifacts: generation is an explicit request; a valid version can be used at once (D139). */
export interface ArtifactApiContract {
  preview(input: ArtifactPreviewInput): Promise<ArtifactPreview>;
  generate(input: ArtifactGenerateInput): Promise<ArtifactCommandResult>;
  list(input: ArtifactListInput): Promise<ArtifactList>;
  listProject(input: ProjectArtifactListInput): Promise<ProjectArtifactList>;
  getVersion(input: ArtifactVersionInput): Promise<ArtifactVersionDetail>;
  edit(input: ArtifactEditInput): Promise<ArtifactCommandResult>;
  /** Clipboard returns the text to copy; a file is saved by Main to the path the host picks (never for code). */
  export(input: ArtifactExportInput): Promise<ArtifactExportResult>;
  /** D123: validated code candidates for R15; nothing has been written or run. */
  listCodeCandidates(input: ArtifactListInput): Promise<CodeCandidateList>;
}
/**
 * R15: writing a code candidate into a folder. Only Main's dialog chooses the folder; the preview reads and
 * writes nothing; a write touches only the files the host ticked in that preview, each checked again first.
 */
export interface CodeExportApiContract {
  chooseRoot(input: CodeExportChooseRootInput): Promise<CodeExportChooseRootResult>;
  preview(input: CodeExportPreviewInput): Promise<CodeExportPreview>;
  write(input: CodeExportWriteInput): Promise<CodeExportWriteResult>;
}
/** D182: native desktop notification when a discussion finishes in the background. */
export interface AppApiContract {
  notify(input: NotifyInput): Promise<void>;
}
/** D183: full-text search across active messages and valid artifacts backed by SQLite FTS5. */
export interface SearchApiContract {
  query(input: SearchQueryInput): Promise<SearchQueryResult>;
}
export interface RoundtableApiContract {
  /** Optional for pages built before D182; Preload always provides it. */
  app?: AppApiContract;
  /** Optional for pages built before D183; Preload always provides it. */
  search?: SearchApiContract;
  room: RoomApiContract;
  host: HostApiContract;
  summary: SummaryApiContract;
  /** Optional for pages built before R14; Preload always provides it. */
  /** Optional for pages built before D147; Preload always provides it. */
  attachment?: AttachmentApiContract;
  artifact?: ArtifactApiContract;
  /** Optional for pages built before R15; Preload always provides it. */
  codeExport?: CodeExportApiContract;
  usage: UsageApiContract;
  /** D174: host-managed global and project memory. Preload always provides it. */
  memory: MemoryApiContract;
  run: RunApiContract;
  rooms: RoomManagementApiContract;
  settings: ProviderSettingsApiContract;
}

export type RunSessionApiContract = Pick<RoundtableApiContract, 'room' | 'run'>;
