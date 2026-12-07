import { useCallback, useEffect, useRef, useState } from 'react';
import type { AttachmentApiContract } from '../../../shared/contracts/app';
import type { ProjectDocument } from '../../../shared/schemas/document';

/** Loads the persisted reference documents for a project room whenever the project or refresh key changes. */
export function useProjectDocuments(
  api: AttachmentApiContract | undefined,
  projectRoomId: string | undefined,
  refreshKey = 0,
) {
  const listApi = api?.listProjectDocuments;
  const [documents, setDocuments] = useState<ProjectDocument[]>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const token = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const reload = useCallback(async () => {
    if (!listApi || !projectRoomId) {
      setDocuments(undefined);
      setLoading(false);
      setFailed(false);
      return;
    }
    const id = ++token.current;
    setLoading(true);
    try {
      const items = await listApi({ projectRoomId });
      if (alive.current && id === token.current) {
        setDocuments(Array.isArray(items) ? items : []);
        setFailed(false);
      }
    } catch {
      if (alive.current && id === token.current) {
        setFailed(true);
      }
    } finally {
      if (alive.current && id === token.current) {
        setLoading(false);
      }
    }
  }, [listApi, projectRoomId]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  return { documents, loading, failed, reload };
}
