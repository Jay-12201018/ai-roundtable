import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ProviderReadiness, ProviderSummary, RoomConfiguration } from '../../shared/contracts/configuration';
import type { ScenarioPreset } from '../../shared/scenarios';
import type { RunSnapshot } from '../../shared/types/run';
import { createStarterRoom, defaultModelFor } from '../features/rooms';
import type { useRoomDirectory } from '../features/shell/Sidebar';
import { claimLegacyModes, legacyRoomMode, writeRoomWorkflow, type DiscussionMode } from '../features/workflows';
import type { Page, RendererSession, RoundtableApi } from './appHelpers';

type RoomDirectory = ReturnType<typeof useRoomDirectory>;

interface UseRoomNavigationInput {
  api: RoundtableApi;
  session: RendererSession;
  directory: RoomDirectory;
  roomId: string | undefined;
  runId: string | undefined;
  snapshot: RunSnapshot | undefined;
  room: RoomConfiguration | undefined;
  standalone: boolean;
  roomMode: DiscussionMode;
  providers: ProviderSummary[];
  readinessRows: ProviderReadiness[] | undefined;
  providerLoadState: 'loading' | 'ready' | 'error';
  bootReady: boolean;
  firstUse: boolean;
  demoBusy: boolean;
  page: Page;
  pageRef: MutableRefObject<Page>;
  settingsOpen: boolean;
  settingsOpenRef: MutableRefObject<boolean>;
  connectOpen: boolean;
  setPage: Dispatch<SetStateAction<Page>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setNavOpen: Dispatch<SetStateAction<boolean>>;
  setRoomDialog: Dispatch<SetStateAction<boolean>>;
  resolveFallbackModel: (explicit?: { providerId: string; modelId: string }) => Promise<{ providerId: string; modelId: string } | undefined>;
  clearPendingJumps: () => void;
  pickMode: (mode: DiscussionMode) => void;
  setModeOverride: Dispatch<SetStateAction<{ roomId: string; mode: DiscussionMode } | undefined>>;
  setMadeRoom: Dispatch<SetStateAction<RoomConfiguration | undefined>>;
  setActiveScenario: Dispatch<SetStateAction<{ roomId: string; presetId: ScenarioPreset['id']; kind: 'standalone' | 'project' } | undefined>>;
  setTaskFocusNonce: Dispatch<SetStateAction<number>>;
  setSelectedArtifactVersionIds: Dispatch<SetStateAction<string[]>>;
  clearProjectDocSelection: (roomId: string) => void;
}

/**
 * Handles room/standalone creation, scenario preset switching, archiving, legacy mode handoff,
 * and automatic opening of a fresh standalone discussion when nothing is open.
 */
export function useRoomNavigation({
  api,
  session,
  directory,
  roomId,
  runId,
  snapshot,
  room,
  standalone,
  roomMode,
  providers,
  readinessRows,
  providerLoadState,
  bootReady,
  firstUse,
  demoBusy,
  page,
  pageRef,
  settingsOpen,
  settingsOpenRef,
  connectOpen,
  setPage,
  setSettingsOpen,
  setNavOpen,
  setRoomDialog,
  resolveFallbackModel,
  clearPendingJumps,
  pickMode,
  setModeOverride,
  setMadeRoom,
  setActiveScenario,
  setTaskFocusNonce,
  setSelectedArtifactVersionIds,
  clearProjectDocSelection,
}: UseRoomNavigationInput) {
  // D167: a new 独立讨论 could not be made; the page says so instead of trying again on its own.
  const [landingFailed, setLandingFailed] = useState(false);
  const landing = useRef(false);
  const [scenarioBusy, setScenarioBusy] = useState(false);
  const [scenarioError, setScenarioError] = useState<string>();

  const openRoom = (id: string) => {
    clearPendingJumps();
    setActiveScenario(undefined);
    setScenarioError(undefined);
    if (id !== roomId || snapshot) session.selectRoom(id);
    setPage('rooms');
    setSettingsOpen(false);
    setNavOpen(false);
  };

  /**
   * D167: a 独立讨论 on its own copy of the 常用阵容 (or of the people in `fromRoomId`). Members with no model get the default one.
   * `opening` is the app's own move when nothing is open. The host may go somewhere else while it is being made (a project, 设置,
   * a discussion in the sidebar); then what they chose wins, and the room just made stays unstarted until the next 新讨论 removes it.
   */
  const newStandalone = async (fromRoomId?: string, model?: { providerId: string; modelId: string }, opening = false) => {
    // One at a time: a second click, or the app's own opening move, while one is being made would make two.
    if (landing.current) return undefined;
    landing.current = true;
    setLandingFailed(false);
    try {
      const fallback = await resolveFallbackModel(model);
      const preState = session.store.getState();
      if (opening && (preState.roomId || preState.runId || pageRef.current !== 'discussion' || settingsOpenRef.current)) return undefined;
      const made = await api.rooms.createStandalone({ ...(fromRoomId ? { fromRoomId } : {}), ...(fallback ? { fallbackModel: fallback } : {}) });
      const state = session.store.getState();
      if (opening && (state.roomId || state.runId || pageRef.current !== 'discussion' || settingsOpenRef.current)) return undefined;
      if (!opening) {
        clearPendingJumps();
        setActiveScenario(undefined);
        setScenarioError(undefined);
        setSettingsOpen(false);
      }
      setMadeRoom(made);
      session.selectRoom(made.id);
      setPage('discussion');
      void directory.reload();
      return made;
    } catch {
      const state = session.store.getState();
      if (opening && (state.roomId || state.runId || pageRef.current !== 'discussion')) return undefined;
      setLandingFailed(true);
      setPage('discussion');
      return undefined;
    } finally {
      landing.current = false;
    }
  };

  const applyScenarioPreset = async (preset: ScenarioPreset, forceStandalone = false) => {
    if (!roomId || !room || scenarioBusy) return;
    if (!standalone && !forceStandalone) {
      if (roomMode !== preset.recommendedMode) pickMode(preset.recommendedMode);
      setScenarioError(undefined);
      setActiveScenario({ roomId: room.id, presetId: preset.id, kind: 'project' });
      setTaskFocusNonce(value => value + 1);
      return;
    }
    if (landing.current) return;
    landing.current = true;
    setScenarioBusy(true);
    setScenarioError(undefined);
    try {
      const fallback = await resolveFallbackModel();
      const made = await api.rooms.createStandalone({
        defaultMode: preset.recommendedMode,
        members: preset.members.map(member => ({ ...member })),
        ...(fallback ? { fallbackModel: fallback } : {}),
      });
      writeRoomWorkflow(made.id, null);
      setModeOverride(undefined);
      clearPendingJumps();
      setMadeRoom(made);
      setActiveScenario({ roomId: made.id, presetId: preset.id, kind: 'standalone' });
      session.selectRoom(made.id);
      setPage('discussion');
      setTaskFocusNonce(value => value + 1);
      void directory.reload();
    } catch {
      setScenarioError('没能切换这个场景阵容，请再试一次。');
    } finally {
      landing.current = false;
      setScenarioBusy(false);
    }
  };

  const restoreUsualLineup = async () => {
    setScenarioError(undefined);
    const made = await newStandalone();
    if (made) setTaskFocusNonce(value => value + 1);
  };

  const archiveDiscussion = (id: string, archived: boolean) => {
    void Promise.resolve().then(() => api.rooms.archiveRoom({ id, archived })).catch(() => {}).then(() => directory.reload());
  };

  const newDiscussion = (id = roomId, knownObjective?: string) => {
    clearPendingJumps();
    setActiveScenario(undefined);
    setScenarioError(undefined);
    if (id && (id !== roomId || snapshot)) session.selectRoom(id);
    // A room's default goal pre-fills an empty box; the host can change it before starting.
    const objective = (knownObjective ?? [...(directory.rooms ?? []), ...directory.archived].find(item => item.id === id)?.objective)?.trim();
    if (objective && (knownObjective !== undefined || !session.store.getState().draft.trim())) session.store.getState().setDraft(objective);
    setSelectedArtifactVersionIds([]);
    if (id) clearProjectDocSelection(id);
    setPage('discussion');
    setSettingsOpen(false);
    setNavOpen(false);
  };

  const createRoomFromDialog = async (value: { name: string; objective: string }) => {
    const created = await createStarterRoom(api.rooms, value, defaultModelFor(providers, readinessRows));
    setRoomDialog(false);
    void directory.reload();
    openRoom(created.id);
  };

  // D169: what this profile remembered about each room's mode, from before the mode was kept by Main, is handed over once.
  useEffect(() => {
    if (!directory.rooms || !claimLegacyModes()) return;
    for (const item of [...directory.rooms, ...directory.archived]) {
      const legacy = legacyRoomMode(item.id);
      if (legacy && legacy !== item.defaultMode) {
        void Promise.resolve().then(() => api.rooms.updateRoom({ id: item.id, name: item.name, objective: item.objective, defaultMode: legacy })).then(() => directory.reload(), () => {});
      }
    }
  }, [api, directory.rooms]);

  // D167: with nothing open, the app opens a new 独立讨论, the way a chat app opens on a new chat.
  // Not while 开始试玩 or the connect wizard is at work: each of them opens its own discussion when it is done.
  const landingDue = bootReady && !runId && !roomId && page === 'discussion' && !settingsOpen && !connectOpen && !demoBusy && !landingFailed && providerLoadState === 'ready'
    && Boolean(directory.rooms) && Boolean(directory.recent) && !firstUse;
  useEffect(() => {
    if (landingDue) void newStandalone(undefined, undefined, true);
  }, [landingDue]);

  const recentTasks = [...new Set(directory.runs.map(run => run.task).filter((task): task is string => Boolean(task?.trim())))].slice(0, 3);

  return {
    landingFailed,
    scenarioBusy,
    scenarioError,
    openRoom,
    newStandalone,
    applyScenarioPreset,
    restoreUsualLineup,
    archiveDiscussion,
    newDiscussion,
    createRoomFromDialog,
    recentTasks,
  };
}
