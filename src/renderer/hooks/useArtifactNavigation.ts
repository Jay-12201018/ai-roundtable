import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { RoomConfiguration } from '../../shared/contracts/configuration';
import type { ArtifactKind, ProjectArtifact } from '../../shared/schemas/artifact';
import type { SearchHit } from '../../shared/schemas/search';
import type { RunSnapshot } from '../../shared/types/run';
import { useArtifacts, useProjectArtifacts } from '../features/artifacts';
import { timelineSlots, useHostCommands, useSummaryCommands } from '../features/host';
import type { Layout } from '../theme/useTheme';
import { resolveTimelineRevealKey, type Page, type RendererSession, type RoundtableApi } from './appHelpers';

interface UseArtifactNavigationInput {
  api: RoundtableApi;
  session: RendererSession;
  snapshot: RunSnapshot | undefined;
  roomKind: RoomConfiguration['kind'] | undefined;
  roomId: string | undefined;
  directoryKey: string;
  layout: Layout;
  page: Page;
  synchronizeHost: () => void;
  setPage: Dispatch<SetStateAction<Page>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setNavOpen: Dispatch<SetStateAction<boolean>>;
  setPanelDrawer: Dispatch<SetStateAction<boolean>>;
}

/**
 * Orchestrates host/summary/artifact commands, artifact reader & split-pane layout eligibility,
 * timeline message reveal scrolling, and cross-discussion search jump synchronization.
 */
export function useArtifactNavigation({
  api,
  session,
  snapshot,
  roomKind,
  roomId,
  directoryKey,
  layout,
  page,
  synchronizeHost,
  setPage,
  setSettingsOpen,
  setNavOpen,
  setPanelDrawer,
}: UseArtifactNavigationInput) {
  const hostCommands = useHostCommands(api.host, snapshot?.runId, synchronizeHost);
  // Summaries of the selected Run (D107).
  const summaryCommands = useSummaryCommands(api, snapshot?.runId, synchronizeHost);
  const [summaryTarget, setSummaryTarget] = useState<{ summaryId?: string }>();
  useEffect(() => setSummaryTarget(undefined), [snapshot?.runId]);

  const openSummary = useCallback((summaryId?: string) => {
    setPanelDrawer(false);
    setSummaryTarget(summaryId ? { summaryId } : {});
  }, [setPanelDrawer]);

  // D140: one click generates with Main's defaults. Only what stands in the way, or asking for another writer, opens the dialog.
  const summarizeNow = useCallback(async (summaryId?: string) => {
    setPanelDrawer(false);
    try {
      const preview = await summaryCommands.preview(summaryId ? { summaryId } : {});
      if (preview.available && preview.agentId && preview.throughSlotId
        && await summaryCommands.generate({ agentId: preview.agentId, throughSlotId: preview.throughSlotId, ...(summaryId ? { summaryId } : {}) })) return;
    } catch { /* the dialog says what stands in the way */ }
    setSummaryTarget(summaryId ? { summaryId } : {});
  }, [setPanelDrawer, summaryCommands]);

  // R14: artifacts of the selected Run — the generate dialog, the reader, and going back to a message it cites.
  const artifactCommands = useArtifacts(api.artifact, snapshot?.runId, snapshot?.sequence, api.codeExport);
  const projectArtifactDirectory = useProjectArtifacts(api.artifact, roomKind === 'project' ? roomId : undefined, directoryKey);

  const [generateTarget, setGenerateTarget] = useState<{ kind: ArtifactKind; artifactId?: string }>();
  const [readerTarget, setReaderTarget] = useState<{ artifactId: string; versionId?: string }>();
  const [readerExpanded, setReaderExpanded] = useState(false);
  const [projectReaderTarget, setProjectReaderTarget] = useState<ProjectArtifact>();
  const [pendingArtifactJump, setPendingArtifactJump] = useState<{ runId: string; artifactId: string; versionId?: string }>();
  const [pendingMessageJump, setPendingMessageJump] = useState<{ runId: string; slotId?: string; messageId?: string; messageNumber?: number }>();
  const [reveal, setReveal] = useState<{ key: string; nonce: number }>();
  const revealNonceRef = useRef(0);

  const clearPendingJumps = useCallback(() => {
    setPendingArtifactJump(undefined);
    setPendingMessageJump(undefined);
  }, []);

  const selectRun = useCallback((id: string) => {
    setPendingArtifactJump(undefined);
    setPendingMessageJump(undefined);
    setPage('discussion');
    setSettingsOpen(false);
    setNavOpen(false);
    void session.selectRun(id);
  }, [session, setPage, setSettingsOpen, setNavOpen]);

  useEffect(() => {
    setGenerateTarget(undefined);
    setReaderTarget(undefined);
    setReaderExpanded(false);
    setReveal(undefined);
  }, [snapshot?.runId]);
  useEffect(() => { if (!readerTarget) setReaderExpanded(false); }, [readerTarget]);
  useEffect(() => {
    if (projectReaderTarget && snapshot?.runId === projectReaderTarget.runId) {
      setPanelDrawer(false);
      setReaderExpanded(false);
      setReaderTarget({ artifactId: projectReaderTarget.artifactId, versionId: projectReaderTarget.versionId });
      setProjectReaderTarget(undefined);
    }
  }, [projectReaderTarget, snapshot?.runId, setPanelDrawer]);
  useEffect(() => {
    if (pendingArtifactJump && snapshot?.runId === pendingArtifactJump.runId) {
      setPage('discussion');
      setNavOpen(false);
      setPanelDrawer(false);
      setReaderExpanded(false);
      setReaderTarget({
        artifactId: pendingArtifactJump.artifactId,
        ...(pendingArtifactJump.versionId ? { versionId: pendingArtifactJump.versionId } : {}),
      });
      setPendingArtifactJump(undefined);
    }
  }, [pendingArtifactJump, snapshot?.runId, setPage, setNavOpen, setPanelDrawer]);
  useEffect(() => {
    if (!pendingMessageJump || !snapshot || snapshot.runId !== pendingMessageJump.runId) return;
    const targetKey = resolveTimelineRevealKey(snapshot, pendingMessageJump);
    setPendingMessageJump(undefined);
    if (targetKey) {
      setPage('discussion');
      setNavOpen(false);
      setPanelDrawer(false);
      setReveal({ key: targetKey, nonce: ++revealNonceRef.current });
    }
  }, [pendingMessageJump, snapshot, setPage, setNavOpen, setPanelDrawer]);

  const generateNow = useCallback(async (kind: ArtifactKind, artifactId?: string) => {
    setPanelDrawer(false);
    try {
      const preview = await artifactCommands.preview({ kind, ...(artifactId ? { artifactId } : {}) });
      const started = preview.available && preview.agentId
        ? await artifactCommands.generate({ kind, agentId: preview.agentId, ...(artifactId ? { artifactId } : {}) })
        : undefined;
      if (started) { setReaderTarget({ artifactId: started.artifactId, versionId: started.versionId }); return; }
    } catch { /* the dialog says what stands in the way */ }
    setGenerateTarget({ kind, ...(artifactId ? { artifactId } : {}) });
  }, [artifactCommands, setPanelDrawer]);

  const readerArtifact = readerTarget ? artifactCommands.artifacts?.find(artifact => artifact.artifactId === readerTarget.artifactId) : undefined;
  const canSplitArtifact = page === 'discussion' && Boolean(snapshot && readerArtifact) && layout !== 'narrow' && !readerExpanded;
  const closeReader = useCallback(() => {
    setReaderTarget(undefined);
    setReaderExpanded(false);
  }, []);

  const revealNumber = useCallback((number: number) => {
    const slotId = timelineSlots(snapshot)?.find(slot => slot.number === number)?.slotId;
    if (!slotId) return;
    // Keep the split artifact pane open on wide/medium viewports so the host can read source & artifact side by side.
    if (!canSplitArtifact) closeReader();
    setPanelDrawer(false);
    setReveal({ key: slotId, nonce: ++revealNonceRef.current });
  }, [snapshot, canSplitArtifact, closeReader, setPanelDrawer]);

  const selectSearchHit = useCallback((hit: SearchHit) => {
    setPage('discussion');
    setNavOpen(false);
    setPanelDrawer(false);
    if (hit.kind === 'artifact' && hit.artifactId) {
      setPendingMessageJump(undefined);
      if (snapshot?.runId === hit.runId) {
        setReaderExpanded(false);
        setReaderTarget({ artifactId: hit.artifactId, ...(hit.versionId ? { versionId: hit.versionId } : {}) });
        return;
      }
      setPendingArtifactJump({
        runId: hit.runId,
        artifactId: hit.artifactId,
        ...(hit.versionId ? { versionId: hit.versionId } : {}),
      });
      void session.selectRun(hit.runId);
      return;
    }
    setPendingArtifactJump(undefined);
    if (snapshot?.runId === hit.runId) {
      if (!canSplitArtifact) closeReader();
      const targetKey = resolveTimelineRevealKey(snapshot, hit);
      if (targetKey) setReveal({ key: targetKey, nonce: ++revealNonceRef.current });
      return;
    }
    setPendingMessageJump({
      runId: hit.runId,
      ...(hit.slotId ? { slotId: hit.slotId } : {}),
      ...(hit.messageId ? { messageId: hit.messageId } : {}),
      ...(hit.messageNumber !== undefined ? { messageNumber: hit.messageNumber } : {}),
    });
    void session.selectRun(hit.runId);
  }, [snapshot, canSplitArtifact, closeReader, session, setPage, setNavOpen, setPanelDrawer]);

  return {
    hostCommands,
    summaryCommands,
    summaryTarget,
    setSummaryTarget,
    openSummary,
    summarizeNow,
    artifactCommands,
    projectArtifactDirectory,
    generateTarget,
    setGenerateTarget,
    readerTarget,
    setReaderTarget,
    readerExpanded,
    setReaderExpanded,
    setProjectReaderTarget,
    setPendingMessageJump,
    clearPendingJumps,
    reveal,
    selectRun,
    generateNow,
    readerArtifact,
    canSplitArtifact,
    closeReader,
    revealNumber,
    selectSearchHit,
  };
}
