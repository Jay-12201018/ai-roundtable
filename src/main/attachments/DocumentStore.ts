import { ContractError } from '../../shared/contracts/errors';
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
} from '../../shared/schemas/document';
import type { Database } from '../database/Database';

/**
 * D184: local document & code attachment store (Main-only).
 * Contract skeleton created at contract freeze; full parsing (UTF-8/BOM/PDF via unpdf) & project document
 * lifecycle are implemented in task 7C.
 */
export class DocumentStore {
  constructor(private readonly database: Database) {}

  async addDocument(_input: AddDocumentInput): Promise<DocumentAttachment> {
    throw new ContractError('unsupported');
  }

  getDocumentContent(input: GetDocumentContentInput): DocumentContent {
    const content = this.database.getDocumentContent(input.documentId);
    if (!content) throw new ContractError('not_found');
    return content;
  }

  listProjectDocuments(input: ListProjectDocumentsInput): ProjectDocument[] {
    return this.database.listProjectDocuments(input.projectRoomId);
  }

  async addProjectDocument(_input: AddProjectDocumentInput): Promise<ProjectDocument> {
    throw new ContractError('unsupported');
  }

  setProjectDocumentEnabled(input: SetProjectDocumentEnabledInput): ProjectDocument {
    return this.database.setProjectDocumentEnabled(input.projectDocumentId, input.enabled);
  }

  deleteProjectDocument(input: DeleteProjectDocumentInput): void {
    this.database.deleteProjectDocument(input.projectDocumentId);
  }

  /** At startup, before any window exists, drops draft documents that were never attached to any run, message or project. */
  sweep(): void {
    this.database.sweepUnusedDocuments();
  }
}
