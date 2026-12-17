import { useCallback, useMemo, useState } from 'react';
import type { RoomConfiguration } from '../../shared/contracts/configuration';
import type { DocumentAttachment } from '../../shared/schemas/document';
import { useDocumentDraft } from '../features/attachments/useDocumentDraft';
import { useImageDraft } from '../features/attachments/useImageDraft';
import { useProjectDocuments } from '../features/attachments/useProjectDocuments';
import type { RoundtableApi } from './appHelpers';

interface UseRoomAttachmentsInput {
  api: RoundtableApi;
  room: RoomConfiguration | undefined;
}

/**
 * Manages goal-level image/document drafts, project reference document selections,
 * pre-selected project artifacts for new discussions, and document preview modal state.
 */
export function useRoomAttachments({ api, room }: UseRoomAttachmentsInput) {
  const [selectedArtifactVersionIds, setSelectedArtifactVersionIds] = useState<string[]>([]);
  const [projectDocSelections, setProjectDocSelections] = useState<Record<string, string[]>>({});
  const [projectDocsVersion, setProjectDocsVersion] = useState(0);
  const [previewDoc, setPreviewDoc] = useState<DocumentAttachment>();

  // D147 / D184: images and documents going with the goal wait here until the discussion starts.
  const taskImages = useImageDraft(api.attachment);
  const taskDocuments = useDocumentDraft(api.attachment);

  const projectDocumentDirectory = useProjectDocuments(
    api.attachment,
    room?.kind === 'project' ? room.id : undefined,
    projectDocsVersion,
  );

  const effectiveSelectedProjectDocIds = useMemo(() => {
    if (room?.kind !== 'project') return undefined;
    const docs = projectDocumentDirectory.documents;
    if (!docs) return undefined;
    const validIds = new Set(docs.map(item => item.id));
    const custom = projectDocSelections[room.id];
    if (custom !== undefined) return custom.filter(id => validIds.has(id));
    return docs.filter(item => item.enabled).map(item => item.id);
  }, [room?.kind, room?.id, projectDocumentDirectory.documents, projectDocSelections]);

  const clearProjectDocSelection = useCallback((targetRoomId: string) => {
    setProjectDocSelections(prev => {
      if (!(targetRoomId in prev)) return prev;
      const next = { ...prev };
      delete next[targetRoomId];
      return next;
    });
  }, []);

  const selectProjectDocs = useCallback((targetRoomId: string, nextIds: string[]) => {
    setProjectDocSelections(prev => ({ ...prev, [targetRoomId]: nextIds }));
  }, []);

  const bumpProjectDocsVersion = useCallback(() => {
    setProjectDocsVersion(version => version + 1);
  }, []);

  const clearDraftAttachments = useCallback((targetRoomId: string) => {
    taskImages.clear();
    taskDocuments.clear();
    clearProjectDocSelection(targetRoomId);
  }, [taskImages, taskDocuments, clearProjectDocSelection]);

  return {
    selectedArtifactVersionIds,
    setSelectedArtifactVersionIds,
    previewDoc,
    setPreviewDoc,
    taskImages,
    taskDocuments,
    projectDocumentDirectory,
    effectiveSelectedProjectDocIds,
    clearProjectDocSelection,
    selectProjectDocs,
    bumpProjectDocsVersion,
    clearDraftAttachments,
  };
}
