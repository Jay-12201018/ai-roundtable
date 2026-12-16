import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MotionConfig, motion } from 'motion/react';
import { useStore } from 'zustand';
import { ArchiveRestore, Check, GitBranch, Plus } from 'lucide-react';
import type { AgentConfiguration, ProviderSettingsApiContract, ProviderSummary, RoomConfiguration } from '../shared/contracts/configuration';
import { NewDiscussionSetup, ScenarioPresetsBar, memberBlocked, RoomDialog, RoomPage, createStarterRoom, defaultModelFor, roleShown, starterTemplates } from './features/rooms';
import { findScenarioPreset, type ScenarioPreset } from '../shared/scenarios';
import { claimLegacyModes, createWorkflowDraft, defaultModeLabel, WorkflowDialog, draftProblems, groupChatMode, legacyRoomMode, nextDraft, readRoomWorkflow, speakersOf, stageLabels, templateLabel, workflowConfigFromDraft, workflowPlanSummary, workflowTemplateLabels,
  writeRoomWorkflow, type DiscussionMode, type WorkflowCheck, type WorkflowDraft, type WorkflowMember } from './features/workflows';
import { errorCodeSchema } from '../shared/schemas/error';
import { ConnectWizard, SettingsModal, useReadiness, type ConnectedRoom, type SettingsSection } from './features/settings';
import { readNotifyOnComplete, writeNotifyOnComplete } from './features/settings/SettingsPage';
import { refreshStaleModels } from './features/settings/model';
import { Welcome, startDemo } from './features/onboarding';
import type { ProviderConfiguration, ProviderReadiness } from '../shared/contracts/configuration';
import type { ReasoningEffort } from '../shared/schemas/provider';
import type { RunSnapshot } from '../shared/types/run';
import { timelineSlots, useHostCommands, useSummaryCommands } from './features/host';
import { UsagePage } from './features/usage';
import { DiscussionTimeline, RunNotices, SummaryDialog, providerNamesFrom } from './features/timeline';
import { MemoryUsage } from './features/memory';
import { HostComposer, TaskComposer, interjectionBoxFor, readRememberedBlindMode, writeRememberedBlindMode, type RunControls } from './features/composer/Composer';
import { catalogServiceForMember, readRememberedReasoningEffort, writeRememberedReasoningEffort, type ReasoningEffortTarget } from './features/composer/ReasoningEffortPicker';
import { isGroupChatSnapshot } from '../shared/schemas/groupChat';
import { RunPanel, type PanelTab } from './features/runPanel/RunPanel';
import { ArtifactReader, ArtifactsPanel, GenerateDialog, useArtifacts, useProjectArtifacts } from './features/artifacts';
import type { ArtifactKind, ProjectArtifact } from '../shared/schemas/artifact';
import { Sidebar, useRoomDirectory } from './features/shell/Sidebar';
import { Topbar, type RoundtableSeat } from './features/shell/Topbar';
import { CommandPalette } from './features/shell/CommandPalette';
import { ExportDiscussionMenu } from './features/shell/ExportDiscussionMenu';
import { Button, Drawer, MemberOrb, Pill, SPRING_POP, SpringPresence, Tooltip, copyText } from './components/ui';
import { EASE_EMIL, isJsdomEnv } from './components/ui/Motion';
import type { SearchHit } from '../shared/schemas/search';

function resolveTimelineRevealKey(
  snapshot: RunSnapshot,
  target: { slotId?: string; messageId?: string; messageNumber?: number },
): string | undefined {
  const slots = timelineSlots(snapshot);
  if (slots) {
    if (target.slotId && slots.some(slot => slot.slotId === target.slotId)) return target.slotId;
    if (target.messageId) {
      const version = snapshot.versions?.find(item => item.messageId === target.messageId);
      if (version && slots.some(slot => slot.slotId === version.slotId)) return version.slotId;
    }
    if (target.messageNumber !== undefined) return slots.find(slot => slot.number === target.messageNumber)?.slotId;
    return undefined;
  }
  if (target.messageId && snapshot.messages.some(item => item.id === target.messageId)) return target.messageId;
  if (target.messageNumber !== undefined) return snapshot.messages[target.messageNumber - 1]?.id;
  return undefined;
}
import { useAccentTheme, useLayout, useSurfaceTheme, useTheme } from './theme/useTheme';
import { statusLabels, runStatusLabel } from './locales/zhCN';
import { DEFAULT_OUTPUT_TOKEN_LIMIT } from '../shared/schemas/run';
import { canCommand, canRecover, initialDraft, selectTaskTitle } from './store/rendererStore';
import { createRendererSession } from './subscriptions/rendererSession';
import { MessageImages } from './features/attachments/images';
import { DocumentPreviewModal, MessageDocuments } from './features/attachments/documents';
import { ProjectDocRefBar } from './features/attachments/ProjectDocRefBar';
import { useDocumentDraft } from './features/attachments/useDocumentDraft';
import { useProjectDocuments } from './features/attachments/useProjectDocuments';
import { useImageDraft } from './features/attachments/useImageDraft';
import { imageAudienceNotes, memberImageSupport } from './features/attachments/support';
import type { DocumentAttachment } from '../shared/schemas/document';
import './features/shell/shell.css';

// D103: whole tokens within the workflow schema's ceiling; Main still refuses anything above the member's model limit.
export function parseOutputLimit(text: string): number | undefined {
  const value = /^\d{1,5}$/u.test(text.trim()) ? Number(text.trim()) : NaN;
  return Number.isSafeInteger(value) && value >= 1 && value <= 65536 ? value : undefined;
}

type Page = 'discussion' | 'rooms' | 'usage';
const pageTitles: Record<Exclude<Page, 'discussion'>, string> = { rooms: '项目', usage: '用量' };
const codeOf = (error: unknown) => { const value = error && typeof error === 'object' ? error as { code?: unknown; detail?: { code?: unknown } } : undefined; const parsed = errorCodeSchema.safeParse(value?.detail?.code ?? value?.code); return parsed.success ? parsed.data : 'internal_error'; };
/** Why Main would not compile a discussion mode for the current members, in words (D116). */
const workflowRefusal = (error: unknown) => {
  const code = codeOf(error);
  return code === 'invalid_input' ? '按现在的成员和限制排不出这个流程：检查每个阶段的成员和轮数，总回合数不能超过“最多回合”。'
    : code === 'service_unsupported' || code === 'model_unsupported' ? '有成员用的模型已不再支持，请给 TA 换一个模型。'
    : code === 'invalid_state' || code === 'unsupported' || code === 'forbidden' ? '流程里有成员现在不能发言（可能还没选模型），看看成员那一栏。'
      : code === 'not_found' ? '这个项目或讨论已经不存在。' : '没能核对讨论方式，请稍后再试。';
};
const remembered = (key: string, fallback: boolean) => { try { const value = localStorage.getItem(key); return value === null ? fallback : value === 'true'; } catch { return fallback; } };
const remember = (key: string, value: boolean) => { try { localStorage.setItem(key, String(value)); } catch { /* The choice still applies to this window. */ } };
const liveStatuses = ['running', 'pausing', 'paused', 'cancelling'];
const starterNames = starterTemplates.map(template => template.name).join('、');

const flowTemplates: readonly DiscussionMode[] = ['two-model-dialogue', 'review-revision', 'deep-debate'];

export function App() {
  const [api] = useState(() => window.roundtable);
  const reasoningEffortRef = useRef<ReasoningEffort>(readRememberedReasoningEffort());
  const [reasoningEffort, setReasoningEffortState] = useState<ReasoningEffort>(() => reasoningEffortRef.current);
  const setReasoningEffort = useCallback((value: ReasoningEffort) => {
    reasoningEffortRef.current = value;
    setReasoningEffortState(value);
    writeRememberedReasoningEffort(value);
  }, []);
  const blindModeRef = useRef<boolean>(readRememberedBlindMode());
  const [blindMode, setBlindModeState] = useState<boolean>(() => blindModeRef.current);
  const setBlindMode = useCallback((value: boolean) => {
    blindModeRef.current = value;
    setBlindModeState(value);
    writeRememberedBlindMode(value);
  }, []);
  const [notifyOnComplete, setNotifyOnCompleteState] = useState<boolean>(() => readNotifyOnComplete());
  const setNotifyOnComplete = useCallback((value: boolean) => {
    setNotifyOnCompleteState(value);
    writeNotifyOnComplete(value);
  }, []);
  const [session] = useState(() => createRendererSession({
    ...api,
    run: {
      ...api.run,
      start: input => api.run.start({
        ...input,
        ...(reasoningEffortRef.current !== 'auto' ? { reasoningEffort: reasoningEffortRef.current } : {}),
        ...(isGroupChatSnapshot(input.workflowSnapshot) ? { blindMode: blindModeRef.current } : {}),
      }),
    },
  }, localStorage, { requireRoom: true }));
  const [page, setPage] = useState<Page>('discussion');
  // Read after an await, when the render that captured `page` may be stale.
  const pageRef = useRef<Page>(page); pageRef.current = page;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsOpenRef = useRef(settingsOpen); settingsOpenRef.current = settingsOpen;
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('services');
  const [bootReady, setBootReady] = useState(false);
  const [roomDialog, setRoomDialog] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  // Opened from the new-discussion page: the host comes back to the same room and the same draft.
  const [connectKeepsRoom, setConnectKeepsRoom] = useState(false);
  const [demo, setDemo] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const layout = useLayout();
  const [theme, setTheme] = useTheme();
  const [accent, setAccent] = useAccentTheme();
  const [surface, setSurface] = useSurfaceTheme();
  const [setupExpandNonce, setSetupExpandNonce] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => remembered('roundtable.sidebarCollapsed', false));
  const [panelPinned, setPanelPinned] = useState(() => remembered('roundtable.panelOpen', false));
  const [panelDrawer, setPanelDrawer] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>('progress');
  // D099: a remembered per-viewer preference; the Run's own mode stays authoritative in Main.
  const [stepMode, setStepModeState] = useState(() => remembered('roundtable.stepMode', false));
  const setStepMode = (value: boolean) => { setStepModeState(value); remember('roundtable.stepMode', value); };
  const [outputLimitText, setOutputLimitTextState] = useState(() => {
    try {
      const saved = localStorage.getItem('roundtable.outputTokenLimit');
      return saved && parseOutputLimit(saved) !== undefined ? saved : String(DEFAULT_OUTPUT_TOKEN_LIMIT);
    } catch {
      return String(DEFAULT_OUTPUT_TOKEN_LIMIT);
    }
  });
  const setOutputLimitText = useCallback((value: string) => {
    setOutputLimitTextState(value);
    try {
      if (parseOutputLimit(value) !== undefined) localStorage.setItem('roundtable.outputTokenLimit', value.trim());
    } catch {
      // Ignore storage errors in restricted WebViews.
    }
  }, []);
  const outputTokenLimit = parseOutputLimit(outputLimitText);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [providerLoadState, setProviderLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const providerRequest = useRef(0); const alive = useRef(false);
  const snapshot = useStore(session.store, state => state.snapshot);
  const roomId = useStore(session.store, state => state.roomId);
  const runId = useStore(session.store, state => state.runId);
  const generation = useStore(session.store, state => state.generation);
  const [workflowMembers, setWorkflowMembers] = useState<{ roomId: string; members: AgentConfiguration[] }>();
  const [workflowMembersError, setWorkflowMembersError] = useState(false);
  // D116 (R16 D2-B): the room's discussion mode lives in this profile; Main checks it again at every start.
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [workflowVersion, setWorkflowVersion] = useState(0);
  const [workflowNotice, setWorkflowNotice] = useState<{ roomId: string; text: string }>();
  // D169: the mode just picked, shown at once while Main saves it on the room.
  const [modeOverride, setModeOverride] = useState<{ roomId: string; mode: DiscussionMode }>();
  // D167: a new 独立讨论 could not be made; the page says so instead of trying again on its own.
  const [landingFailed, setLandingFailed] = useState(false);
  const [selectedArtifactVersionIds, setSelectedArtifactVersionIds] = useState<string[]>([]);
  const [projectDocSelections, setProjectDocSelections] = useState<Record<string, string[]>>({});
  const [projectDocsVersion, setProjectDocsVersion] = useState(0);
  const [previewDoc, setPreviewDoc] = useState<DocumentAttachment>();
  const landing = useRef(false);
  const [madeRoom, setMadeRoom] = useState<RoomConfiguration>();
  const [startChecking, setStartChecking] = useState(false);
  const [activeScenario, setActiveScenario] = useState<{ roomId: string; presetId: ScenarioPreset['id']; kind: 'standalone' | 'project' }>();
  const [scenarioBusy, setScenarioBusy] = useState(false);
  const [scenarioError, setScenarioError] = useState<string>();
  const [taskFocusNonce, setTaskFocusNonce] = useState(0);
  const [hostFocusNonce, setHostFocusNonce] = useState(0);
  const [forkingMessageId, setForkingMessageId] = useState<string>();
  const [forkNotice, setForkNotice] = useState<{ runId: string; text: string }>();
  const [forkError, setForkError] = useState<{ runId: string; text: string }>();
  const [analyzingBatchId, setAnalyzingBatchId] = useState<string>();
  const [hostPrefill, setHostPrefill] = useState<{ runId: string; text: string; nonce: number }>();
  const hostPrefillNonceRef = useRef(0);
  const [hostMention, setHostMention] = useState<{ runId: string; name: string; nonce: number }>();
  const hostMentionNonceRef = useRef(0);
  // D147 / D184: images and documents going with the goal wait here until the discussion starts.
  const taskImages = useImageDraft(api.attachment);
  const taskDocuments = useDocumentDraft(api.attachment);
  const draft = useStore(session.store, state => state.draft);
  const title = useStore(session.store, selectTaskTitle);
  const error = useStore(session.store, state => state.error);
  const pending = useStore(session.store, state => state.pending);
  const syncStatus = useStore(session.store, state => state.syncStatus);
  const startEnabled = useStore(session.store, state => Boolean(state.roomId) && canCommand(state, 'start'));
  const pauseEnabled = useStore(session.store, state => canCommand(state, 'pause'));
  const stopEnabled = useStore(session.store, state => canCommand(state, 'stop'));
  const stepEnabled = useStore(session.store, state => canCommand(state, 'step'));
  const resumeEnabled = useStore(session.store, state => canCommand(state, 'resumeRun'));
  const retryEnabled = useStore(session.store, state => canCommand(state, 'retryTurn'));
  const continueEnabled = useStore(session.store, state => canCommand(state, 'continueMessage'));
  const recoverEnabled = useStore(session.store, state => canRecover(state, 'resume'));
  const inspectEnabled = useStore(session.store, state => canRecover(state, 'inspect'));

  const reloadProviders = useCallback(async () => {
    if (!alive.current) return;
    const request = ++providerRequest.current; setProviderLoadState('loading');
    try {
      const next = await api.settings.listProviderSummaries();
      if (alive.current && request === providerRequest.current) { setProviders(Array.isArray(next) ? next : []); setProviderLoadState('ready'); }
    } catch { if (alive.current && request === providerRequest.current) setProviderLoadState('error'); }
  }, [api]);
  const settingsApi = useMemo<ProviderSettingsApiContract>(() => {
    async function refreshAfter<T>(work: () => Promise<T>): Promise<T> {
      try { return await work(); } finally { void reloadProviders(); }
    }
    return {
      createProvider: input => refreshAfter(() => api.settings.createProvider(input)),
      updateProvider: input => refreshAfter(() => api.settings.updateProvider(input)),
      deleteProvider: input => refreshAfter(() => api.settings.deleteProvider(input)),
      setKey: input => refreshAfter(() => api.settings.setKey(input)),
      deleteKey: input => refreshAfter(() => api.settings.deleteKey(input)),
      getProviderConfiguration: input => api.settings.getProviderConfiguration(input),
      listProviderSummaries: () => api.settings.listProviderSummaries(),
      getProviderKeyState: input => api.settings.getProviderKeyState(input),
      getKeyStorageStatus: () => api.settings.getKeyStorageStatus(),
      testConnection: input => api.settings.testConnection(input),
      ...(api.settings.listModelReadiness ? { listModelReadiness: () => api.settings.listModelReadiness!() } : {}),
      ...(api.settings.refreshModels ? { refreshModels: async input => {
        const result = await api.settings.refreshModels!(input);
        if (result.outcome !== 'skipped') void reloadProviders();
        return result;
      } } : {}),
    };
  }, [api, reloadProviders]);
  useEffect(() => {
    const dispose = session.mount();
    const restore = () => {
      const state = session.store.getState();
      if (state.syncStatus === 'syncing') return;
      setBootReady(true);
    };
    const unsubscribe = session.store.subscribe(restore); restore();
    return () => { unsubscribe(); dispose(); };
  }, [session]);
  useEffect(() => { alive.current = true; void reloadProviders(); return () => { alive.current = false; providerRequest.current++; }; }, [reloadProviders]);
  useEffect(() => { setWorkflowNotice(undefined); }, [generation]);
  // Drawers belong to a layout: leaving it closes them. This happens while rendering, not in an effect: an effect runs a
  // task after the new layout is on screen and would cancel a click on its menu button that landed in between.
  const [drawersLayout, setDrawersLayout] = useState(layout);
  if (drawersLayout !== layout) { setDrawersLayout(layout); setNavOpen(false); setPanelDrawer(false); }

  // Sidebar data: the projects, the 独立讨论 that have started, the open room and its discussions.
  const directoryKey = `${generation}:${snapshot?.runId ?? ''}:${snapshot?.status ?? ''}:${snapshot?.title ?? ''}:${page}`;
  const directory = useRoomDirectory(api.rooms, roomId, directoryKey);
  // A 独立讨论 just made is known before the lists are read again, so its page never shows as anything else first.
  const room = directory.current ?? (madeRoom?.id === roomId ? madeRoom : undefined) ?? [...(directory.rooms ?? []), ...directory.archived].find(item => item.id === roomId);
  const standalone = room?.kind === 'standalone';
  // D169: how this room's new discussions talk is the room's own, kept by Main. This profile only remembers a flow the host fine-tuned;
  // a stricter flow with nothing remembered here uses its default plan for the members as they are now.
  const roomMode: DiscussionMode = modeOverride && modeOverride.roomId === roomId ? modeOverride.mode : room?.defaultMode ?? 'group-chat';
  const savedFlow = useMemo(() => roomId ? readRoomWorkflow(roomId) : { damaged: false }, [roomId, workflowVersion]);
  // A flow names its members, so it is checked against them as they are now; a group chat and plain free discussion need no such check.
  const flowNeedsMembers = flowTemplates.includes(roomMode) || roomMode === 'free-chat' && Boolean(savedFlow.draft);

  // The room's current members: the new-discussion screen and title show them; the discussion mode is checked against them.
  const roomMembersNeeded = Boolean(roomId) && (page === 'rooms' || workflowOpen || page === 'discussion' && (!snapshot || flowNeedsMembers));
  useEffect(() => {
    if (!roomId) { setWorkflowMembers(undefined); return; }
    if (!roomMembersNeeded) return;
    let cancelled = false; setWorkflowMembersError(false);
    void Promise.resolve().then(() => api.rooms.listAgentConfigurations({ roomId })).then(members => {
      if (!cancelled) setWorkflowMembers({ roomId, members: Array.isArray(members) ? members : [] });
    }).catch(() => { if (!cancelled) { setWorkflowMembers(undefined); setWorkflowMembersError(true); } });
    return () => { cancelled = true; };
  }, [api, roomId, page, generation, roomMembersNeeded, workflowVersion]);
  const reloadRoomMembers = useCallback(async () => {
    if (!roomId) return [];
    const members = await api.rooms.listAgentConfigurations({ roomId });
    const list = Array.isArray(members) ? members : [];
    setWorkflowMembers({ roomId, members: list });
    void directory.reload();
    return list.filter(member => !member.archivedAt);
  }, [api, roomId]);
  const modeMembers: WorkflowMember[] = roomId && workflowMembers?.roomId === roomId
    ? workflowMembers.members.filter(member => !member.archivedAt).map(member => ({ id: member.id, name: member.displayName, enabled: member.enabled, role: member.roleTemplateId })) : [];
  const membersRead = Boolean(roomId) && workflowMembers?.roomId === roomId;
  const stored: { draft?: WorkflowDraft; damaged: boolean } = roomMode === 'group-chat' ? { damaged: false }
    : savedFlow.draft?.template === roomMode ? savedFlow
      : { damaged: savedFlow.damaged, ...(flowTemplates.includes(roomMode) && membersRead && modeMembers.some(member => member.enabled) ? { draft: createWorkflowDraft(roomMode as WorkflowDraft['template'], modeMembers) } : {}) };
  // The mode is checked against the room and its members as they are now, so starting waits until both have been read.
  const modeReady = Boolean(room) && (!flowNeedsMembers || membersRead);
  // Known only once the room has been read: until then nothing is assumed, so a project on a stricter flow keeps its goal box as it was.
  const chatting = Boolean(roomId) && Boolean(room) && roomMode === 'group-chat';
  useEffect(() => { if (chatting && !snapshot && session.store.getState().draft === initialDraft) session.store.getState().setDraft(''); }, [chatting, snapshot, session]);
  const checkWorkflow = useCallback(async (value: WorkflowDraft): Promise<WorkflowCheck> => {
    if (!roomId) return { ok: false, errors: ['先打开一个项目或一场新讨论。'] };
    try {
      const result = await api.run.previewWorkflow({ roomId, config: workflowConfigFromDraft(value) });
      return { ok: true, summary: workflowPlanSummary(result.snapshot) };
    } catch (cause) { return { ok: false, errors: [workflowRefusal(cause)] }; }
  }, [api, roomId]);
  // Going back to the default (恢复默认) is going back to the group chat. The mode goes to Main; a fine-tuned flow stays in this profile.
  const saveWorkflow = (value: WorkflowDraft | null, mode: DiscussionMode = value?.template ?? 'group-chat') => {
    if (!roomId || !room) return false;
    const target = room;
    writeRoomWorkflow(target.id, value);
    setModeOverride({ roomId: target.id, mode }); setWorkflowVersion(version => version + 1); setWorkflowNotice(undefined);
    if (activeScenario?.roomId === target.id) {
      const preset = findScenarioPreset(activeScenario.presetId);
      if (preset && preset.recommendedMode !== mode) setActiveScenario(undefined);
    }
    if (mode !== roomMode) void Promise.resolve().then(() => api.rooms.updateRoom({ id: target.id, name: target.name, objective: target.objective, defaultMode: mode })).then(() => directory.reload(), () => {
      setModeOverride(previous => previous?.roomId === target.id ? undefined : previous);
      setWorkflowNotice({ roomId: target.id, text: '讨论方式没有保存下来，现在还是原来的方式。请再选一次。' });
    });
    return true;
  };
  const pickMode = (mode: DiscussionMode) => { saveWorkflow(nextDraft({ template: mode, previous: stored.draft, previousMembers: modeMembers, members: modeMembers }).draft, mode); };
  /** Starts the discussion in `target`: Main checks the flow against the members as they are now, and says why when it no longer fits. */
  const launch = async (target: string, task: string, mode: DiscussionMode, flow: WorkflowDraft | undefined, members: readonly WorkflowMember[], artifactVersionIds: readonly string[] = [], projectDocumentIds?: readonly string[]) => {
    let workflow: { workflowConfig: ReturnType<typeof workflowConfigFromDraft>; workflowPreviewId: string } | undefined;
    if (flow) {
      const problems = draftProblems(flow, members);
      if (problems.length) { setWorkflowNotice({ roomId: target, text: `讨论方式「${templateLabel(flow.template)}」需要调整：${problems[0]}` }); return; }
      setStartChecking(true);
      try {
        const workflowConfig = workflowConfigFromDraft(flow);
        const preview = await api.run.previewWorkflow({ roomId: target, config: workflowConfig });
        workflow = { workflowConfig, workflowPreviewId: preview.previewId };
      } catch (cause) { setWorkflowNotice({ roomId: target, text: `讨论方式「${templateLabel(flow.template)}」现在不能用：${workflowRefusal(cause)}` }); return; }
      finally { setStartChecking(false); }
      if (session.store.getState().roomId !== target) return;
    }
    const groupChat = !flow && mode === 'group-chat';
    void session.startRun(workflow, {
      outputTokenLimit,
      mode: stepMode && !groupChat ? 'step' : 'automatic',
      attachmentIds: taskImages.attachmentIds,
      documentIds: taskDocuments.documentIds,
      ...(projectDocumentIds !== undefined ? { projectDocumentIds: [...projectDocumentIds] } : {}),
      artifactVersionIds: [...artifactVersionIds],
      groupChat,
    })
      .then(() => {
        // Once the goal has become a Run, the box is empty for the next one, so a finished discussion is not restarted by accident.
        const state = session.store.getState();
        if (state.snapshot?.execution?.task === task && state.draft.trim() === task) {
          state.setDraft('');
          taskImages.clear();
          taskDocuments.clear();
          setProjectDocSelections(prev => {
            if (!(target in prev)) return prev;
            const next = { ...prev };
            delete next[target];
            return next;
          });
        }
      });
  };
  const startRun = async () => {
    if (!roomId || !room || outputTokenLimit === undefined || startChecking) return;
    const task = draft.trim();
    setWorkflowNotice(undefined);
    if (room.kind === 'standalone' && snapshot) {
      // D167: a 独立讨论 holds one discussion. A new goal under a finished one is a new 独立讨论 with the same people and the same mode.
      setStartChecking(true);
      let made: Awaited<ReturnType<typeof api.rooms.createStandalone>>; let members: WorkflowMember[];
      try {
        made = await api.rooms.createStandalone({ fromRoomId: room.id });
        members = (await api.rooms.listAgentConfigurations({ roomId: made.id })).map(member => ({ id: member.id, name: member.displayName, enabled: member.enabled, role: member.roleTemplateId }));
      } catch { setWorkflowNotice({ roomId, text: '没能用同一批成员开出新讨论，请再试一次。' }); return; }
      finally { setStartChecking(false); }
      setMadeRoom(made); session.selectRoom(made.id, task);
      void directory.reload();
      await launch(made.id, task, made.defaultMode, flowTemplates.includes(made.defaultMode) ? createWorkflowDraft(made.defaultMode as WorkflowDraft['template'], members) : undefined, members);
      return;
    }
    if (flowNeedsMembers && !membersRead) return;
    await launch(
      roomId,
      task,
      roomMode,
      stored.draft,
      modeMembers,
      room?.kind === 'project' ? selectedArtifactVersionIds : [],
      room?.kind === 'project' ? effectiveSelectedProjectDocIds : undefined,
    );
  };

  const goDiscussion = useCallback(() => { setPage('discussion'); setSettingsOpen(false); setNavOpen(false); }, []);
  const openSettings = useCallback((section: SettingsSection = 'services') => { setSettingsSection(section); setSettingsOpen(true); setNavOpen(false); setPaletteOpen(false); }, []);
  const providerNames = useMemo(() => providerNamesFrom(providers, providerLoadState), [providers, providerLoadState]);
  // D114: what Main would decide for each configured model now; D113: where each confirmed Key goes.
  const readiness = useReadiness(settingsApi, providers);

  const openRoom = (id: string) => {
    setPendingArtifactJump(undefined);
    setPendingMessageJump(undefined);
    setActiveScenario(undefined);
    setScenarioError(undefined);
    if (id !== roomId || snapshot) session.selectRoom(id);
    setPage('rooms');
    setSettingsOpen(false);
    setNavOpen(false);
  };
  /** D167: a 独立讨论 on its own copy of the 常用阵容 (or of the people in `fromRoomId`). Members with no model get the default one. */
  /**
   * `opening` is the app's own move when nothing is open. The host may go somewhere else while it is being made (a project, 设置,
   * a discussion in the sidebar); then what they chose wins, and the room just made stays unstarted until the next 新讨论 removes it.
   */
  const resolveFallbackModel = useCallback(async (explicit?: { providerId: string; modelId: string }) => {
    if (explicit) return explicit;
    let rows = readiness.rows;
    if (!rows) { try { rows = await settingsApi.listModelReadiness?.(); } catch { rows = undefined; } }
    const usual = defaultModelFor(providers, rows);
    const demoService = providers.find(provider => provider.kind === 'mock' && provider.enabled);
    return usual ? { providerId: usual.providerId, modelId: usual.modelId } : demoService ? { providerId: demoService.id, modelId: 'mock' } : undefined;
  }, [providers, readiness.rows, settingsApi]);

  const newStandalone = async (fromRoomId?: string, model?: { providerId: string; modelId: string }, opening = false) => {
    // One at a time: a second click, or the app's own opening move, while one is being made would make two.
    if (landing.current) return undefined;
    landing.current = true; setLandingFailed(false);
    try {
      const fallback = await resolveFallbackModel(model);
      const preState = session.store.getState();
      if (opening && (preState.roomId || preState.runId || pageRef.current !== 'discussion' || settingsOpenRef.current)) return undefined;
      const made = await api.rooms.createStandalone({ ...(fromRoomId ? { fromRoomId } : {}), ...(fallback ? { fallbackModel: fallback } : {}) });
      const state = session.store.getState();
      if (opening && (state.roomId || state.runId || pageRef.current !== 'discussion' || settingsOpenRef.current)) return undefined;
      if (!opening) { setPendingArtifactJump(undefined); setPendingMessageJump(undefined); setActiveScenario(undefined); setScenarioError(undefined); setSettingsOpen(false); }
      setMadeRoom(made); session.selectRoom(made.id); setPage('discussion');
      void directory.reload();
      return made;
    } catch {
      const state = session.store.getState();
      if (opening && (state.roomId || state.runId || pageRef.current !== 'discussion')) return undefined;
      setLandingFailed(true); setPage('discussion'); return undefined;
    }
    finally { landing.current = false; }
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
      setPendingArtifactJump(undefined);
      setPendingMessageJump(undefined);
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
  const archiveDiscussion = (id: string, archived: boolean) => { void Promise.resolve().then(() => api.rooms.archiveRoom({ id, archived })).catch(() => {}).then(() => directory.reload()); };
  const newDiscussion = (id = roomId, knownObjective?: string) => {
    setPendingArtifactJump(undefined);
    setPendingMessageJump(undefined);
    setActiveScenario(undefined);
    setScenarioError(undefined);
    if (id && (id !== roomId || snapshot)) session.selectRoom(id);
    // A room's default goal pre-fills an empty box; the host can change it before starting.
    const objective = (knownObjective ?? [...(directory.rooms ?? []), ...directory.archived].find(room => room.id === id)?.objective)?.trim();
    if (objective && (knownObjective !== undefined || !session.store.getState().draft.trim())) session.store.getState().setDraft(objective);
    setSelectedArtifactVersionIds([]);
    if (id) {
      setProjectDocSelections(prev => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
    setPage('discussion'); setSettingsOpen(false); setNavOpen(false);
  };

  const synchronizeHost = useCallback(() => { void session.synchronize(); }, [session]);
  const hostCommands = useHostCommands(api.host, snapshot?.runId, synchronizeHost);
  // Summaries of the selected Run (D107).
  const summaryCommands = useSummaryCommands(api, snapshot?.runId, synchronizeHost);
  const [summaryTarget, setSummaryTarget] = useState<{ summaryId?: string }>();
  useEffect(() => setSummaryTarget(undefined), [snapshot?.runId]);
  const openSummary = useCallback((summaryId?: string) => { setPanelDrawer(false); setSummaryTarget(summaryId ? { summaryId } : {}); }, []);
  // D140: one click generates with Main's defaults. Only what stands in the way, or asking for another writer, opens the dialog.
  const summarizeNow = useCallback(async (summaryId?: string) => {
    setPanelDrawer(false);
    try {
      const preview = await summaryCommands.preview(summaryId ? { summaryId } : {});
      if (preview.available && preview.agentId && preview.throughSlotId
        && await summaryCommands.generate({ agentId: preview.agentId, throughSlotId: preview.throughSlotId, ...(summaryId ? { summaryId } : {}) })) return;
    } catch { /* the dialog says what stands in the way */ }
    setSummaryTarget(summaryId ? { summaryId } : {});
  }, [summaryCommands]);
  // R14: artifacts of the selected Run — the generate dialog, the reader, and going back to a message it cites.
  const artifactCommands = useArtifacts(api.artifact, snapshot?.runId, snapshot?.sequence, api.codeExport);
  const projectArtifactDirectory = useProjectArtifacts(api.artifact, room?.kind === 'project' ? room.id : undefined, directoryKey);
  const projectDocumentDirectory = useProjectDocuments(api.attachment, room?.kind === 'project' ? room.id : undefined, projectDocsVersion);
  const effectiveSelectedProjectDocIds = useMemo(() => {
    if (room?.kind !== 'project') return undefined;
    const docs = projectDocumentDirectory.documents;
    if (!docs) return undefined;
    const validIds = new Set(docs.map(item => item.id));
    const custom = projectDocSelections[room.id];
    if (custom !== undefined) return custom.filter(id => validIds.has(id));
    return docs.filter(item => item.enabled).map(item => item.id);
  }, [room?.kind, room?.id, projectDocumentDirectory.documents, projectDocSelections]);
  const [generateTarget, setGenerateTarget] = useState<{ kind: ArtifactKind; artifactId?: string }>();
  const [readerTarget, setReaderTarget] = useState<{ artifactId: string; versionId?: string }>();
  const [readerExpanded, setReaderExpanded] = useState(false);
  const [projectReaderTarget, setProjectReaderTarget] = useState<ProjectArtifact>();
  const [pendingArtifactJump, setPendingArtifactJump] = useState<{ runId: string; artifactId: string; versionId?: string }>();
  const [pendingMessageJump, setPendingMessageJump] = useState<{ runId: string; slotId?: string; messageId?: string; messageNumber?: number }>();
  const [reveal, setReveal] = useState<{ key: string; nonce: number }>();
  const revealNonceRef = useRef(0);
  const selectRun = useCallback((id: string) => {
    setPendingArtifactJump(undefined);
    setPendingMessageJump(undefined);
    setPage('discussion');
    setSettingsOpen(false);
    setNavOpen(false);
    void session.selectRun(id);
  }, [session]);
  useEffect(() => { setGenerateTarget(undefined); setReaderTarget(undefined); setReaderExpanded(false); setReveal(undefined); }, [snapshot?.runId]);
  useEffect(() => { if (!readerTarget) setReaderExpanded(false); }, [readerTarget]);
  useEffect(() => {
    if (projectReaderTarget && snapshot?.runId === projectReaderTarget.runId) {
      setPanelDrawer(false);
      setReaderExpanded(false);
      setReaderTarget({ artifactId: projectReaderTarget.artifactId, versionId: projectReaderTarget.versionId });
      setProjectReaderTarget(undefined);
    }
  }, [projectReaderTarget, snapshot?.runId]);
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
  }, [pendingArtifactJump, snapshot?.runId]);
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
  }, [pendingMessageJump, snapshot]);
  const generateNow = useCallback(async (kind: ArtifactKind, artifactId?: string) => {
    setPanelDrawer(false);
    try {
      const preview = await artifactCommands.preview({ kind, ...(artifactId ? { artifactId } : {}) });
      const started = preview.available && preview.agentId ? await artifactCommands.generate({ kind, agentId: preview.agentId, ...(artifactId ? { artifactId } : {}) }) : undefined;
      if (started) { setReaderTarget({ artifactId: started.artifactId, versionId: started.versionId }); return; }
    } catch { /* the dialog says what stands in the way */ }
    setGenerateTarget({ kind, ...(artifactId ? { artifactId } : {}) });
  }, [artifactCommands]);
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
  }, [snapshot, canSplitArtifact, closeReader]);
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
  }, [snapshot, canSplitArtifact, closeReader, session]);

  const retryChatTurn = useCallback((turnId: string) => void session.retryChatTurn(turnId), [session]);
  const runStatus = snapshot?.status;
  // D098: while a Run is live, the start button turns into its controls in place, so the host never chases them.
  const runActive = liveStatuses.includes(runStatus ?? '') || stopEnabled;
  const activeTurnIds = snapshot?.activeTurnIds?.length
    ? snapshot.activeTurnIds
    : snapshot?.currentTurnId
      ? [snapshot.currentTurnId]
      : snapshot?.turns.filter(turn => turn.status === 'running').map(turn => turn.turnId) ?? [];
  const activeTurns = activeTurnIds
    .map(id => snapshot?.turns.find(turn => turn.turnId === id))
    .filter((turn): turn is NonNullable<typeof turn> => Boolean(turn));
  const activeTurn = activeTurns[0];
  const activeSpeakers = activeTurns
    .map(turn => snapshot?.execution?.membersSnapshot?.find(member => member.agentId === turn.agentId)?.displayName)
    .filter((name): name is string => Boolean(name));
  const speaker = activeSpeakers.length > 1 ? activeSpeakers.join('、') : activeSpeakers[0];
  const runningBlindBatch = snapshot?.groupChat?.blindBatches?.find(batch => batch.status === 'running');
  const parallelBlindNames = runningBlindBatch && (runStatus === 'running' || runStatus === 'pausing')
    ? runningBlindBatch.turnIds
        .map(id => snapshot?.turns.find(turn => turn.turnId === id))
        .filter((turn): turn is NonNullable<typeof turn> => Boolean(turn && turn.status === 'running'))
        .map(turn => snapshot?.execution?.membersSnapshot?.find(member => member.agentId === turn.agentId)?.displayName)
        .filter((name): name is string => Boolean(name))
    : [];
  // Stop ends the Run and may abort a request already sent; it asks once, without covering Pause.
  const requestInFlight = runStatus === 'running' || runStatus === 'pausing' || runStatus === 'cancelling' || Boolean(snapshot?.host?.generation);

  // Main runs one discussion at a time (a paused one included). Remember the live one while the host looks elsewhere,
  // ask Main whether it has ended, and say so before 开始讨论 instead of after a refused start.
  const [liveRun, setLiveRun] = useState<{ runId: string; task: string; status: string }>();
  const prevSnapshotStateRef = useRef<{ runId: string; status: RunSnapshot['status'] } | undefined>(undefined);
  const prevWatchedStatusRef = useRef<{ runId: string; status: string } | undefined>(undefined);
  const notifiedCompletionRef = useRef<Set<string>>(new Set());

  const notifyRunCompleted = useCallback((target: Pick<RunSnapshot, 'runId' | 'sequence' | 'title'> & { execution?: RunSnapshot['execution'] }) => {
    if (!readNotifyOnComplete()) return;
    const dedupKey = `${target.runId}:${target.sequence}`;
    if (notifiedCompletionRef.current.has(dedupKey)) return;
    notifiedCompletionRef.current.add(dedupKey);
    if (notifiedCompletionRef.current.size > 128) {
      const oldest = notifiedCompletionRef.current.values().next().value;
      if (oldest) notifiedCompletionRef.current.delete(oldest);
    }
    const rawTitle = (target.title?.trim() || target.execution?.task?.trim() || '当前讨论').replace(/\s+/gu, ' ');
    const suffix = ' 已完成本轮回复';
    const maxTitleChars = 200 - suffix.length;
    const shortTitle = rawTitle.length > maxTitleChars ? `${rawTitle.slice(0, maxTitleChars - 1)}…` : rawTitle;
    void Promise.resolve(api.app?.notify({ title: 'AI 圆桌 · 讨论完成', body: `${shortTitle}${suffix}` })).catch(() => {});
  }, [api]);

  useEffect(() => {
    const previous = prevSnapshotStateRef.current;
    if (!snapshot) {
      prevSnapshotStateRef.current = undefined;
      return;
    }
    if (
      previous
      && previous.runId === snapshot.runId
      && (previous.status === 'running' || previous.status === 'pausing')
      && snapshot.status === 'completed'
    ) {
      notifyRunCompleted(snapshot);
    }
    prevSnapshotStateRef.current = { runId: snapshot.runId, status: snapshot.status };
  }, [snapshot?.runId, snapshot?.status, snapshot?.sequence, snapshot?.title, notifyRunCompleted]);

  useEffect(() => {
    if (!snapshot) return;
    if (liveStatuses.includes(snapshot.status)) setLiveRun({ runId: snapshot.runId, task: snapshot.title?.trim() || snapshot.execution?.task?.trim() || '上一场讨论', status: snapshot.status });
    else setLiveRun(previous => previous?.runId === snapshot.runId ? undefined : previous);
  }, [snapshot?.runId, snapshot?.status, snapshot?.title]);
  const watchedRun = liveRun && liveRun.runId !== snapshot?.runId ? liveRun.runId : undefined;
  useEffect(() => {
    if (!watchedRun) {
      prevWatchedStatusRef.current = undefined;
      return;
    }
    let current = true;
    const look = async () => {
      try {
        const other = await api.run.getSnapshot(watchedRun);
        if (!current || !other) return;
        const previousStatus = prevWatchedStatusRef.current?.runId === watchedRun ? prevWatchedStatusRef.current.status : liveRun?.status;
        if ((previousStatus === 'running' || previousStatus === 'pausing') && other.status === 'completed') {
          notifyRunCompleted(other);
        }
        prevWatchedStatusRef.current = { runId: watchedRun, status: other.status };
        if (liveStatuses.includes(other.status)) setLiveRun(previous => previous && previous.runId === watchedRun ? { ...previous, status: other.status } : previous);
        else setLiveRun(previous => previous?.runId === watchedRun ? undefined : previous);
      } catch { /* Keep the last known state; Main still refuses a second start. */ }
    };
    void look(); const timer = setInterval(() => void look(), 2000);
    return () => { current = false; clearInterval(timer); };
  }, [api, watchedRun, notifyRunCompleted]);
  const otherLive = watchedRun ? liveRun : undefined;

  // D169: what this profile remembered about each room's mode, from before the mode was kept by Main, is handed over once.
  useEffect(() => {
    if (!directory.rooms || !claimLegacyModes()) return;
    for (const item of [...directory.rooms, ...directory.archived]) {
      const legacy = legacyRoomMode(item.id);
      if (legacy && legacy !== item.defaultMode) void Promise.resolve().then(() => api.rooms.updateRoom({ id: item.id, name: item.name, objective: item.objective, defaultMode: legacy })).then(() => directory.reload(), () => {});
    }
  }, [api, directory.rooms]);
  const [monthTokens, setMonthTokens] = useState<string>();
  const settledKey = liveStatuses.includes(runStatus ?? '') ? 'live' : `${snapshot?.runId ?? ''}:${runStatus ?? ''}:${page}`;
  useEffect(() => {
    let current = true;
    void Promise.resolve().then(() => api.usage.getReport()).then(report => {
      if (!current || !report?.byDate) return;
      const month = new Date().toLocaleDateString('sv-SE').slice(0, 7);
      const tokens = report.byDate.filter(row => row.date.startsWith(month)).reduce((total, row) => total + row.inputTokens + row.outputTokens, 0);
      setMonthTokens(tokens ? `${tokens.toLocaleString('zh-CN')} tokens` : undefined);
    }).catch(() => { if (current) setMonthTokens(undefined); });
    return () => { current = false; };
  }, [api, settledKey]);

  // Hide the empty right-hand 本场信息 panel on the new-discussion landing screen so the centered hero canvas has breathing room.
  // Yield floating 本场信息 and medium sidebar to the split artifact workbench so panes never crowd.
  const panelAvailable = page === 'discussion' && Boolean(snapshot);
  const panelInline = layout === 'wide' && panelPinned && panelAvailable && !canSplitArtifact;
  const panelOpen = layout === 'wide' ? panelInline : panelDrawer && panelAvailable && !canSplitArtifact;
  const closePanel = useCallback(() => {
    if (layout === 'wide') {
      setPanelPinned(false);
      remember('roundtable.panelOpen', false);
    } else {
      setPanelDrawer(false);
    }
  }, [layout]);
  const togglePanel = () => {
    if (canSplitArtifact) {
      closeReader();
      if (layout === 'wide') { setPanelPinned(true); remember('roundtable.panelOpen', true); }
      else setPanelDrawer(true);
      return;
    }
    if (layout === 'wide') { setPanelPinned(value => { remember('roundtable.panelOpen', !value); return !value; }); }
    else setPanelDrawer(value => !value);
  };
  const showPanel = (tab: PanelTab) => {
    if (canSplitArtifact) closeReader();
    setPanelTab(tab);
    if (layout === 'wide') { setPanelPinned(true); remember('roundtable.panelOpen', true); } else setPanelDrawer(true);
  };
  const sidebarAsDrawer = layout === 'narrow' || layout === 'medium' && canSplitArtifact;
  const [prevNavDrawerAllowed, setPrevNavDrawerAllowed] = useState(sidebarAsDrawer);
  if (prevNavDrawerAllowed !== sidebarAsDrawer) { setPrevNavDrawerAllowed(sidebarAsDrawer); if (!sidebarAsDrawer) setNavOpen(false); }
  const [prevSplitArtifact, setPrevSplitArtifact] = useState(canSplitArtifact);
  if (prevSplitArtifact !== canSplitArtifact) { setPrevSplitArtifact(canSplitArtifact); if (canSplitArtifact) setPanelDrawer(false); }
  const sidebarInline = !sidebarAsDrawer && !sidebarCollapsed;
  const collapseSidebar = (value: boolean) => { setSidebarCollapsed(value); remember('roundtable.sidebarCollapsed', value); };
  const toggleSidebar = useCallback(() => {
    if (sidebarAsDrawer) setNavOpen(value => !value);
    else setSidebarCollapsed(value => { const next = !value; remember('roundtable.sidebarCollapsed', next); return next; });
  }, [sidebarAsDrawer]);
  const anyDrawer = navOpen && sidebarAsDrawer;
  const anyOverlay = anyDrawer || paletteOpen;
  const panelPopoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panelOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (document.querySelector('dialog[open]') || settingsOpen || paletteOpen) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (panelPopoverRef.current?.contains(target)) return;
      if (target.closest('[data-run-panel-toggle="true"]')) return;
      if (target.closest('.popover, [role="menu"], [role="listbox"]')) return;
      closePanel();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('dialog[open]') || settingsOpen || paletteOpen) return;
      closePanel();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [panelOpen, closePanel, settingsOpen, paletteOpen]);

  // First use: no service, no project and no discussion yet. Projects without a service (an older demo) still open normally.
  const firstUse = providerLoadState === 'ready' && providers.length === 0 && directory.rooms?.length === 0 && directory.archived.length === 0
    && directory.recent?.length === 0 && directory.archivedRecent.length === 0 && !snapshot && !runId && !standalone && page === 'discussion';
  const canRenameCurrentRun = page === 'discussion' && Boolean(snapshot) && !room?.archivedAt && Boolean(api.run.rename);
  const canExportCurrentRun = page === 'discussion' && Boolean(snapshot) && Boolean(api.run.exportMarkdown);
  const [exportNotice, setExportNotice] = useState<string>();
  const exportNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(exportNoticeTimerRef.current); }, []);
  useEffect(() => { setExportNotice(undefined); clearTimeout(exportNoticeTimerRef.current); }, [snapshot?.runId]);
  const hasExportReasoning = useMemo(() => {
    if (!snapshot) return false;
    const activeIds = snapshot.versions?.length
      ? new Set(snapshot.versions.filter(version => version.active).map(version => version.messageId))
      : undefined;
    return snapshot.messages.some(message => (!activeIds || activeIds.has(message.id)) && Boolean(message.reasoning?.trim()));
  }, [snapshot]);
  const effectiveArtifactCount = useMemo(() => {
    if (!artifactCommands.artifacts) return 0;
    return artifactCommands.artifacts.filter(artifact =>
      artifact.versions.some(version => version.status === 'valid' || version.status === 'exported')).length;
  }, [artifactCommands.artifacts]);
  const copyCurrentMarkdown = useCallback(async () => {
    const currentRunId = snapshot?.runId;
    if (!currentRunId || !api.run.exportMarkdown) return;
    try {
      const result = await api.run.exportMarkdown({ runId: currentRunId, target: 'clipboard', includeReasoning: false, includeArtifacts: false });
      const copied = await copyText(result.text ?? '');
      if (copied) {
        setExportNotice('已复制 Markdown');
        clearTimeout(exportNoticeTimerRef.current);
        exportNoticeTimerRef.current = setTimeout(() => setExportNotice(undefined), 2600);
      }
    } catch {
      // Errors when triggered silently from palette are ignored rather than disrupting focus.
    }
  }, [api.run, snapshot?.runId]);
  const paletteSearch = useMemo(() => (api.search ? (q: string) => api.search!.query({ query: q, limit: 20 }) : undefined), [api.search]);
  const reloadDirectory = directory.reload;
  const renameCurrentRun = useCallback(async (nextTitle: string) => {
    const currentRunId = snapshot?.runId;
    if (!currentRunId || !api.run.rename) return;
    const result = await api.run.rename({ runId: currentRunId, title: nextTitle });
    if (session.store.getState().snapshot?.runId === result.runId) {
      if (session.store.getState().snapshot?.title !== result.title) {
        await session.synchronize();
      } else {
        void reloadDirectory();
      }
    }
  }, [api.run, reloadDirectory, session, snapshot?.runId]);
  const rawExecutionTask = snapshot?.execution?.task?.trim();
  const titleTooltip = snapshot && rawExecutionTask && rawExecutionTask !== title ? `${title}\n原目标：${rawExecutionTask}` : undefined;

  const hasAppModal = settingsOpen || roomDialog || connectOpen || workflowOpen || Boolean(generateTarget) || Boolean(summaryTarget) || Boolean(previewDoc) || Boolean(readerTarget && !canSplitArtifact);
  const shortcutRef = useRef({
    firstUse,
    hasAppModal,
    paletteOpen,
    canNewDiscussion: bootReady,
    canTogglePanel: panelAvailable,
    togglePalette: () => {},
    newDiscussion: () => {},
    toggleSidebar: () => {},
    togglePanel: () => {},
  });
  shortcutRef.current = {
    firstUse,
    hasAppModal,
    paletteOpen,
    canNewDiscussion: bootReady,
    canTogglePanel: panelAvailable,
    togglePalette: () => setPaletteOpen(value => !value),
    newDiscussion: () => { setNavOpen(false); void newStandalone(); },
    toggleSidebar,
    togglePanel,
  };
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const current = shortcutRef.current;
      const openDialog = typeof document !== 'undefined' && Boolean(document.querySelector('dialog[open]'));
      const key = event.key.toLowerCase();
      if (key === 'k') {
        if (current.firstUse || openDialog || current.hasAppModal) return;
        event.preventDefault();
        current.togglePalette();
        return;
      }
      if (current.paletteOpen || current.firstUse || openDialog || current.hasAppModal) return;
      if (key === 'n') {
        if (!current.canNewDiscussion) return;
        event.preventDefault();
        current.newDiscussion();
        return;
      }
      if (event.key === '\\' || event.code === 'Backslash') {
        event.preventDefault();
        current.toggleSidebar();
        return;
      }
      if (event.key === '.' || event.code === 'Period') {
        if (!current.canTogglePanel) return;
        event.preventDefault();
        current.togglePanel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  // D167: with nothing open, the app opens a new 独立讨论, the way a chat app opens on a new chat.
  // Not while 开始试玩 or the connect wizard is at work: each of them opens its own discussion when it is done.
  const landingDue = bootReady && !runId && !roomId && page === 'discussion' && !settingsOpen && !connectOpen && !demo.busy && !landingFailed && providerLoadState === 'ready'
    && Boolean(directory.rooms) && Boolean(directory.recent) && !firstUse;
  useEffect(() => {
    if (landingDue) void newStandalone(undefined, undefined, true);
  }, [landingDue]);
  const roomName = standalone ? '独立讨论' : room?.name;
  const roomMembers = roomId && workflowMembers && workflowMembers.roomId === roomId ? workflowMembers.members.filter(member => !member.archivedAt) : undefined;
  const enabledMembers = roomMembers?.filter(member => member.enabled);
  // Who stands in the way of starting; the list above the goal says why, on that member's row.
  const blockedMembers = snapshot || !roomMembers ? [] : speakersOf(stored.draft, roomMembers).filter(member => memberBlocked(member, providers, readiness.rows));
  const defaultMode = defaultModeLabel(enabledMembers?.length);
  const shownMode = chatting ? groupChatMode.label : defaultMode;
  const workflowLabel = stored.draft ? templateLabel(stored.draft.template) : shownMode;
  const runMembers = snapshot?.execution?.membersSnapshot?.map(member => member.displayName) ?? enabledMembers?.map(member => member.displayName);

  const statusPill = (() => {
    if (!snapshot) return undefined;
    const label = runStatusLabel(snapshot);
    const tone = ['running', 'pausing', 'cancelling'].includes(snapshot.status) ? 'live' : snapshot.status === 'completed' && snapshot.groupChat ? 'neutral' : snapshot.status === 'completed' ? 'ok' : snapshot.durationStop ? 'warn' : snapshot.status === 'error' ? 'danger' : snapshot.status === 'interrupted' ? 'warn' : 'neutral';
    return <Pill tone={tone} dot={tone !== 'ok'} icon={tone === 'ok' ? Check : undefined}>{label}</Pill>;
  })();
  // A workflow Run reads 第 3/5 步 · 修订 (the stage being spoken or next); other Runs count turns.
  const flow = snapshot?.workflow;
  const flowStage = flow ? flow.stages.find(stage => stage.id === flow.currentStage) : undefined;
  const flowStep = flow ? Math.min(flow.totalTurns, flow.completedTurns + (activeTurn && !activeTurn.overrideActionId ? 1 : 0)) : 0;
  const statusDetail = [
    snapshot && room?.kind === 'project' ? room.name : undefined,
    snapshot?.groupChat
      ? (parallelBlindNames.length >= 2 ? `${parallelBlindNames.join('、')} 正在并行盲答（彼此不可见）` : undefined)
      : flow ? `第 ${Math.max(1, flowStep)}/${flow.totalTurns} 步${flowStage ? ` · ${stageLabels[flowStage.kind]}` : ''}${activeTurn && speaker ? ` · ${speaker}正在发言` : ''}`
        : activeTurn && snapshot ? `第 ${snapshot.turns.indexOf(activeTurn) + 1} 回合${speaker ? ` · ${speaker}正在发言` : ''}` : undefined,
    flow ? workflowTemplateLabels[flow.templateId] : snapshot?.groupChat ? groupChatMode.label : undefined,
    syncStatus === 'syncing' ? '正在同步运行状态' : undefined,
    pending ? '操作已发送，等待确认' : undefined,
  ].filter(Boolean).join(' · ');

  const controls: RunControls | undefined = runActive && runStatus ? {
    status: runStatus, inFlight: requestInFlight, speaker,
    pause: { enabled: pauseEnabled, run: () => void session.control('pause') }, resume: { enabled: resumeEnabled, run: () => void session.control('resumeRun') },
    step: { enabled: stepEnabled, run: () => void session.control('step') }, stop: { enabled: stopEnabled, run: () => void session.control('stop') },
  } : undefined;
  const centeredNewDiscussion = page === 'discussion' && !snapshot && !runId && Boolean(roomId) && !room?.archivedAt;
  const syncNotices = <>{syncStatus === 'syncing' && !snapshot && <p role="status" className="muted">正在同步运行状态…</p>}</>;
  const modeNotice = workflowNotice?.roomId === roomId ? workflowNotice?.text
    : stored.damaged ? `这台电脑上保存的流程细节读不出来，这次按「${stored.draft ? templateLabel(stored.draft.template) : shownMode}」的默认流程进行。` : undefined;
  const taskNotices = (error && !snapshot && syncStatus !== 'error') || modeNotice || workflowMembersError || otherLive || blockedMembers.length > 0 ? <div className="composer-alerts">
    {blockedMembers.length > 0 && <p role="note" className="composer-blocked">还不能开始：{blockedMembers.map(member => member.displayName).join('、')}的模型要先处理，原因写在{centeredNewDiscussion ? '下方成员那一行' : '上面的成员那一行'}。</p>}
    {otherLive && <p role="alert" className="composer-blocked">「{otherLive.task}」还没有结束（{statusLabels[otherLive.status] ?? '进行中'}）。同一时间只能进行一场讨论：先回到那场讨论停止它，或等它结束，再开始或继续别的讨论。<button type="button" className="link-btn" onClick={() => selectRun(otherLive.runId)}>回到那场讨论</button></p>}
    {error && !snapshot && syncStatus !== 'error' && !otherLive && <p role="alert" className="field-error">{error}</p>}
    {modeNotice && <p role={workflowNotice ? 'alert' : 'note'} className={workflowNotice ? 'composer-blocked' : 'composer-target'}>{modeNotice}<button type="button" className="link-btn" onClick={() => setWorkflowOpen(true)}>更改讨论方式</button></p>}
    {workflowMembersError && <p role="alert" className="field-error">没有读出成员，请稍后重试。</p>}
  </div> : undefined;

  const readinessKnown = readiness.rows !== undefined
    || providerLoadState === 'error'
    || (providerLoadState === 'ready' && !providers.some(provider => provider.kind !== 'mock' && provider.kind !== null));
  const taskReasoningTargets = useMemo<ReasoningEffortTarget[] | undefined>(() => {
    if (!roomMembers) return undefined;
    return speakersOf(stored.draft, roomMembers).map(member => ({
      name: member.displayName,
      service: catalogServiceForMember(member, providers, readiness.rows),
      modelId: member.modelId,
    }));
  }, [roomMembers, stored.draft, providers, readiness.rows]);
  const hostReasoningTargets = useMemo<ReasoningEffortTarget[] | undefined>(() => {
    const members = snapshot?.execution?.membersSnapshot;
    if (!members) return undefined;
    return members.map(member => ({
      name: member.displayName,
      service: catalogServiceForMember(member, providers, readiness.rows),
      modelId: member.modelId,
    }));
  }, [snapshot?.execution?.membersSnapshot, providers, readiness.rows]);

  const refreshMemberModels = useCallback(async (providerId: string) => {
    if (!settingsApi.refreshModels) return;
    await settingsApi.refreshModels({ providerId, force: true });
    await reloadProviders();
    await readiness.reload();
  }, [settingsApi, reloadProviders, readiness]);

  const forkFromMessage = useCallback(async (messageId: string, messageNumber?: number) => {
    const currentRunId = snapshot?.runId;
    if (!currentRunId || !api.run.fork || forkingMessageId) return;
    setForkingMessageId(messageId);
    setForkError(undefined);
    try {
      const result = await api.run.fork({ runId: currentRunId, messageId });
      const atNumber = result.snapshot.forkedFrom?.messageNumber ?? messageNumber;
      setPendingArtifactJump(undefined);
      setPendingMessageJump(undefined);
      await session.selectRun(result.runId);
      setForkNotice({
        runId: result.runId,
        text: `已从第 #${atNumber ?? '?'} 条消息分叉出新讨论，可沿新方向继续，原讨论保持不变`,
      });
      setHostFocusNonce(value => value + 1);
      void directory.reload();
    } catch (cause) {
      const code = codeOf(cause);
      const reason = code === 'invalid_state'
        ? '当前消息状态或讨论状态不支持分叉（仅支持已完成且未归档的发言）。'
        : code === 'not_found'
          ? '原讨论或目标消息已经不存在。'
          : '分叉新讨论失败，请稍后重试。';
      setForkError({ runId: currentRunId, text: reason });
    } finally {
      setForkingMessageId(undefined);
    }
  }, [api.run, forkingMessageId, session, snapshot?.runId]);

  const jumpToForkOrigin = useCallback((origin: NonNullable<RunSnapshot['forkedFrom']>) => {
    setPendingArtifactJump(undefined);
    setPendingMessageJump({
      runId: origin.runId,
      ...(origin.messageId ? { messageId: origin.messageId } : {}),
      messageNumber: origin.messageNumber,
    });
    setPage('discussion');
    setNavOpen(false);
    void session.selectRun(origin.runId);
  }, [session]);

  useEffect(() => {
    const activeRunId = snapshot?.runId ?? runId;
    setForkNotice(prev => (prev && prev.runId !== activeRunId ? undefined : snapshot?.status === 'running' ? undefined : prev));
    setForkError(prev => (prev && prev.runId !== activeRunId ? undefined : prev));
  }, [snapshot?.runId, snapshot?.status, runId]);

  const analyzeBlindBatch = useCallback(async (batchId: string) => {
    const currentRunId = snapshot?.runId;
    if (!currentRunId || !api.run.analyzeBlindBatch || analyzingBatchId) return;
    setAnalyzingBatchId(batchId);
    try {
      await api.run.analyzeBlindBatch({ runId: currentRunId, batchId });
      await session.synchronize();
    } catch {
      await session.synchronize();
    } finally {
      setAnalyzingBatchId(prev => (prev === batchId ? undefined : prev));
    }
  }, [api.run, analyzingBatchId, session, snapshot?.runId]);

  const prefillBlindChallenge = useCallback((promptText: string) => {
    if (!snapshot?.runId) return;
    setHostPrefill({ runId: snapshot.runId, text: promptText, nonce: ++hostPrefillNonceRef.current });
  }, [snapshot?.runId]);

  const activeScenarioForRoom = activeScenario?.roomId === roomId ? activeScenario : undefined;
  const activeScenarioPreset = activeScenarioForRoom ? findScenarioPreset(activeScenarioForRoom.presetId) : undefined;

  const renderTaskComposer = (centered = false) => <TaskComposer centered={centered} draft={draft} setDraft={value => session.store.getState().setDraft(value)}
    canStart={startEnabled && modeReady && !otherLive && !startChecking && !room?.archivedAt && outputTokenLimit !== undefined && blockedMembers.length === 0}
    starting={pending?.command === 'start' || startChecking} onStart={() => void startRun()} notices={<>{syncNotices}{taskNotices}</>}
    placeholder={snapshot ? standalone ? '用同一批成员再开一场…' : '在这个项目里开始新讨论…' : activeScenarioPreset?.promptPlaceholder}
    focusNonce={centered ? taskFocusNonce : 0}
    chat={!snapshot && chatting ? { members: speakersOf(undefined, roomMembers ?? []).map(member => ({ agentId: member.id, name: member.displayName })) } : undefined}
    images={taskImages} documents={taskDocuments} attachmentApi={api.attachment} onPreviewDocument={setPreviewDoc}
    projectDocs={room?.kind === 'project' && projectDocumentDirectory.documents?.length ? (
      <ProjectDocRefBar
        documents={projectDocumentDirectory.documents}
        selectedIds={effectiveSelectedProjectDocIds ?? []}
        onChange={nextIds => setProjectDocSelections(prev => ({ ...prev, [room.id]: nextIds }))}
        api={api.attachment}
      />
    ) : undefined}
    imageNotes={roomMembers ? imageAudienceNotes(speakersOf(stored.draft, roomMembers).map(member => ({ name: member.displayName, support: member.providerId || member.builtInDemo ? memberImageSupport(member, providers, readiness.rows) : undefined }))) : []}
    settings={{ outputLimitText, setOutputLimitText, outputLimitValid: outputTokenLimit !== undefined,
      stepMode, setStepMode, workflowLabel, onOpenWorkflow: roomId && snapshot ? () => setWorkflowOpen(true) : undefined,
      reasoning: { value: reasoningEffort, onChange: setReasoningEffort, targets: taskReasoningTargets, readinessKnown },
      blind: { value: blindMode, onChange: setBlindMode } }} />;

  const composer = (() => {
    if (page !== 'discussion') return null;
    // An archived project or discussion is read-only in Main; say so here instead of offering a box that would be refused.
    if (snapshot && room?.archivedAt && !runActive) return <div className="composer-archived" role="note">
      <span>{standalone ? '这场讨论已归档，只能查看。恢复后可以接着聊。' : `项目「${room.name}」已归档，里面的讨论只能查看。`}</span>
      <Button size="sm" icon={ArchiveRestore} onClick={() => archiveDiscussion(room.id, false)}>{standalone ? '恢复这场讨论' : '恢复项目'}</Button></div>;
    const forkComposerNotice = snapshot && (forkError?.runId === snapshot.runId || forkNotice?.runId === snapshot.runId) ? (
      <div className="composer-alerts">
        {forkError?.runId === snapshot.runId && <p role="alert" className="field-error">{forkError.text}</p>}
        {forkNotice?.runId === snapshot.runId && <p role="status" className="ok-text">{forkNotice.text}</p>}
      </div>
    ) : undefined;
    if (snapshot && interjectionBoxFor(snapshot, runActive)) return <HostComposer key={snapshot.runId} snapshot={snapshot} commands={hostCommands} controls={controls}
      instructionsWritable={snapshot.status !== 'idle' && snapshot.status !== 'cancelling'} notices={<>{syncNotices}{otherLive && !runActive ? taskNotices : undefined}{forkComposerNotice}</>}
      continueApi={api.run} onContinued={synchronizeHost} attachmentApi={api.attachment} onPreviewDocument={setPreviewDoc} imageSupport={member => memberImageSupport(member, providers, readiness.rows)}
      reasoningTargets={hostReasoningTargets} readinessKnown={readinessKnown} focusNonce={hostFocusNonce}
      blind={{ value: blindMode, onChange: setBlindMode }}
      externalPrefill={hostPrefill?.runId === snapshot.runId ? { text: hostPrefill.text, nonce: hostPrefill.nonce } : undefined}
      externalMention={hostMention?.runId === snapshot.runId ? { name: hostMention.name, nonce: hostMention.nonce } : undefined}
      panelOpen={panelOpen}
      onTogglePanel={panelAvailable ? togglePanel : undefined}
      settledSlot={!snapshot.groupChat ? <Button className="slot" icon={Plus} disabled={!bootReady} title={standalone ? '用同一批成员再开一场讨论' : '在这个项目里再开一场讨论'}
        onClick={() => { if (standalone) void newStandalone(snapshot.roomId); else newDiscussion(snapshot.roomId); }}>新讨论</Button> : undefined} />;
    return renderTaskComposer(false);
  })();

  const recentTasks = [...new Set(directory.runs.map(run => run.task).filter((task): task is string => Boolean(task?.trim())))].slice(0, 3);
  const discussionBody = (() => {
    if (snapshot) return <DiscussionTimeline snapshot={snapshot} commands={hostCommands} providers={providerNames} summaries={summaryCommands}
      onRegenerateSummary={summaryId => void summarizeNow(summaryId)} onChooseSummary={openSummary} reveal={reveal}
      onRetryTurn={snapshot.groupChat ? retryChatTurn : undefined}
      onPreviewDocument={setPreviewDoc}
      onForkMessage={api.run.fork && !room?.archivedAt ? (messageId, messageNumber) => void forkFromMessage(messageId, messageNumber) : undefined}
      forkingMessageId={forkingMessageId}
      onAnalyzeBlindBatch={api.run.analyzeBlindBatch && !room?.archivedAt ? batchId => void analyzeBlindBatch(batchId) : undefined}
      analyzingBatchId={analyzingBatchId}
      onPrefillChallenge={!room?.archivedAt ? prefillBlindChallenge : undefined}
      header={<><MemoryUsage api={api.memory} roomId={snapshot.roomId} roomKind={room?.kind === 'project' ? 'project' : 'standalone'} />
        {snapshot.groupChat ? <><div className="sys-line">{groupChatMode.label}{runMembers?.length ? ` · ${runMembers.join('、')}` : ''}</div>
        <article className="msg is-host" aria-label="主持人的第一条消息"><MessageImages images={snapshot.taskAttachments} /><MessageDocuments documents={snapshot.taskDocuments} align="right" onPreview={setPreviewDoc} /><div className="bubble">{snapshot.execution?.task}</div></article></>
        : <><div className="goal-card"><div className="label">讨论目标</div><p>{snapshot.execution?.task?.trim() || '历史任务（目标未记录）'}</p><MessageImages images={snapshot.taskAttachments} /><MessageDocuments documents={snapshot.taskDocuments} onPreview={setPreviewDoc} /></div>
        <div className="sys-line">{snapshot.workflow ? workflowTemplateLabels[snapshot.workflow.templateId] : '按顺序轮流发言'}{runMembers?.length ? ` · ${runMembers.join(' → ')}` : ''}</div></>}</>}
      footer={<RunNotices snapshot={snapshot} error={error} syncFailed={syncStatus === 'error'} onRetrySync={synchronizeHost}
        retry={{ enabled: retryEnabled, run: () => void session.repeat('retryTurn') }} resume={{ enabled: continueEnabled, run: () => void session.repeat('continueMessage') }}
        carryOn={{ enabled: resumeEnabled, run: () => void session.control('resumeRun') }}
        recover={{ inspect: { enabled: inspectEnabled, run: () => void session.recover('inspect') }, resume: { enabled: recoverEnabled, run: () => void session.recover('resume') }, discard: { enabled: inspectEnabled, run: () => void session.recover('discard') } }}
        onSummarize={() => void summarizeNow()} summaryOpen={summaryTarget !== undefined} />} />;
    if (runId) return <div className="discussion-empty"><div className="empty-room">
      {syncStatus === 'error' ? <RunNotices snapshot={undefined} error={error} syncFailed onRetrySync={synchronizeHost}
        retry={{ enabled: false, run: () => {} }} resume={{ enabled: false, run: () => {} }} recover={{ inspect: { enabled: false, run: () => {} }, resume: { enabled: false, run: () => {} }, discard: { enabled: false, run: () => {} } }}
        onSummarize={() => {}} summaryOpen={false} /> : <p role="status">正在读取这场讨论…</p>}</div></div>;
    if (!roomId) return <div className="discussion-empty"><div className="empty-room">
      {landingFailed ? <><h2>没能准备好新讨论</h2><p role="alert">常用阵容没有读出来，或者数据库暂时写不进去。已有的项目和讨论不受影响，可以从左侧打开。</p>
        <Button variant="primary" icon={Plus} disabled={!bootReady} onClick={() => void newStandalone()}>再试一次</Button></>
        : <p role="status">正在准备新讨论…</p>}</div></div>;
    const heroSpeakers = roomMembers ? speakersOf(stored.draft, roomMembers) : [];
    const heroNames = roomMembers
      ? heroSpeakers.length === 0 ? '暂无参与成员'
        : heroSpeakers.length <= 4 ? heroSpeakers.map(member => member.displayName).join('、')
          : `${heroSpeakers.slice(0, 3).map(member => member.displayName).join('、')} 等 ${heroSpeakers.length} 位成员`
      : undefined;
    const heroSub = roomMembers
      ? [room?.kind === 'project' ? room.name : undefined, workflowLabel, heroNames].filter(Boolean).join(' · ')
      : '正在读取成员…';
    const heroOrbTip = (member: NonNullable<typeof roomMembers>[number]) => {
      const model = member.builtInDemo
        ? '内置演示'
        : member.modelId
          ? (providers.find(p => p.id === member.providerId)?.customModels.find(m => m.id === member.modelId)?.name ?? member.modelId)
          : '未选模型';
      const role = member.roleTemplateId.trim() ? roleShown(member) : '成员';
      return role ? `${role} · ${model}（点击查看阵容）` : `${model}（点击查看阵容）`;
    };
    return <div className="discussion-empty is-new"><div className="empty-room">
      {heroSpeakers.length > 0 && (
        <div className="hero-roundtable" aria-label="圆桌成员">
          <div className="hero-roundtable-aura" aria-hidden="true" />
          <div className="hero-roundtable-ring" aria-hidden="true" />
          <div className="hero-roundtable-arc">
            {heroSpeakers.map((member, index) => {
              const t = heroSpeakers.length <= 1 ? 0 : (index / (heroSpeakers.length - 1)) * 2 - 1;
              const lift = Math.round(t * t * 10 - 5);
              const seatRole = member.roleTemplateId.trim() ? roleShown(member) : '成员';
              return (
                <Tooltip key={member.id} content={heroOrbTip(member)} side="top">
                  <button
                    type="button"
                    className="hero-seat"
                    style={{ '--seat-lift': `${lift}px` } as React.CSSProperties}
                    aria-label={seatRole ? `${member.displayName}（${seatRole}，查看阵容）` : `${member.displayName}（查看阵容）`}
                    onClick={() => setSetupExpandNonce(n => n + 1)}
                  >
                    <MemberOrb name={member.displayName} size="lg" interactive index={index} />
                    <span className="hero-seat-name">{member.displayName}</span>
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </div>
      )}
      <div className="empty-head">
        <h2>{chatting ? '想和大家聊点什么？' : '这场讨论要解决什么？'}</h2>
        <p className="empty-sub">
          <span>{heroSub}</span>
        </p>
      </div>
      {centeredNewDiscussion && renderTaskComposer(true)}
      {centeredNewDiscussion && <ScenarioPresetsBar
        activePresetId={activeScenarioForRoom?.presetId}
        standalone={Boolean(standalone)}
        busy={scenarioBusy}
        disabled={pending?.command === 'start' || startChecking}
        error={scenarioError}
        onSelect={preset => void applyScenarioPreset(preset)}
        onRestoreLineup={standalone ? () => void restoreUsualLineup() : undefined}
        onSwitchToStandalone={!standalone ? preset => void applyScenarioPreset(preset, true) : undefined}
        onClearNotice={!standalone ? () => setActiveScenario(undefined) : undefined}
      />}
      {recentTasks.length > 0 && <div className="suggest" aria-label="最近的讨论目标">{recentTasks.map(task => <button key={task} type="button" title={`填入：${task}`} onClick={() => session.store.getState().setDraft(task)}>{task}</button>)}</div>}
      {roomMembers && <NewDiscussionSetup api={api.rooms} roomId={roomId} members={roomMembers} draft={stored.draft} mode={roomMode} providers={providers} readiness={readiness.rows} readOnly={Boolean(room?.archivedAt)}
        reload={reloadRoomMembers} onDraft={saveWorkflow} onCustomFlow={() => setWorkflowOpen(true)} onOpenSettings={() => openSettings()} onConnectMore={() => { setConnectKeepsRoom(true); setConnectOpen(true); }}
        onShown={() => refreshStaleModels(settingsApi, providers)} standalone={standalone} onOpenLineup={() => openSettings('lineup')}
        onRefreshModels={settingsApi.refreshModels ? refreshMemberModels : undefined}
        activeScenarioTitle={standalone && activeScenarioPreset ? activeScenarioPreset.title : undefined}
        expandRequestNonce={setupExpandNonce}
        projectArtifacts={room?.kind === 'project' ? projectArtifactDirectory.artifacts : undefined} selectedArtifactVersionIds={selectedArtifactVersionIds} onArtifactSelectionChange={setSelectedArtifactVersionIds} />}
    </div></div>;
  })();

  const pageTopbar = (name: Exclude<Page, 'discussion'>) => <Topbar title={pageTitles[name]} onMenu={layout === 'narrow' ? () => setNavOpen(true) : undefined}
    onExpandSidebar={layout !== 'narrow' && sidebarCollapsed ? () => collapseSidebar(false) : undefined}
    />;
  // D6-A, D167: the first real service goes straight to a new 独立讨论 with the 常用阵容 on its model; the demo gets 演示项目. Both open ready to start.
  const createFirstRoom = async ({ provider, firstReal, readiness: row }: { provider: ProviderConfiguration; firstReal: boolean; readiness: ProviderReadiness | undefined }): Promise<ConnectedRoom | undefined> => {
    await reloadProviders();
    if (!firstReal) return undefined;
    const model = row?.models.find(item => item.modelId === provider.defaultModelId);
    const usable = model?.usable ? { providerId: provider.id, modelId: model.modelId } : undefined;
    const created = await api.rooms.createStandalone(usable ? { fallbackModel: usable } : {});
    const members = await api.rooms.listAgentConfigurations({ roomId: created.id });
    await directory.reload();
    return { roomId: created.id, roomName: created.name, memberNames: members.map(member => member.displayName), modelName: usable ? provider.customModels.find(item => item.id === usable.modelId)?.name ?? usable.modelId : null };
  };
  const tryDemo = async () => {
    setDemo({ busy: true });
    try {
      const created = await startDemo(settingsApi, api.rooms, providers);
      await reloadProviders(); await directory.reload();
      setDemo({ busy: false }); newDiscussion(created.id, created.objective);
    } catch { setDemo({ busy: false, error: '没能建好演示项目，请重试。' }); }
  };
  const modeDetail = stored.draft ? (() => {
    const names = (ids: string[]) => ids.map(id => modeMembers.find(member => member.id === id)?.name ?? '已不在成员里').join('、');
    const limit = `最多 ${stored.draft.turnLimit} 回合 · ${stored.draft.durationMinutes} 分钟`;
    return `${stored.draft.phases.map(phase => `${phase.title}：${names(phase.participants)}`).join(' → ')} · ${limit}`;
  })() : chatting ? groupChatMode.description : `参与讨论的成员按顺序轮流发言，共 ${Math.max(3, enabledMembers?.length ?? 0)} 回合。`;
  const pageBody: Record<Exclude<Page, 'discussion'>, () => ReactNode> = {
    rooms: () => room ? <RoomPage key={room.id} onEditMember={() => refreshStaleModels(settingsApi, providers)} api={api.rooms} memory={api.memory} room={room} providers={providers} readiness={readiness.rows} runs={directory.runs}
      attachment={api.attachment}
      onProjectDocumentsChanged={() => {
        setProjectDocsVersion(version => version + 1);
        setProjectDocSelections(prev => {
          if (!(room.id in prev)) return prev;
          const next = { ...prev };
          delete next[room.id];
          return next;
        });
      }}
      onPreviewDocument={setPreviewDoc}
      projectArtifacts={projectArtifactDirectory.artifacts} projectArtifactsLoading={projectArtifactDirectory.loading} projectArtifactsFailed={projectArtifactDirectory.failed} onReloadProjectArtifacts={() => void projectArtifactDirectory.reload()}
      onOpenArtifact={artifact => { setPage('discussion'); setProjectReaderTarget(artifact); void session.selectRun(artifact.runId); }}
      mode={{ value: roomMode, detail: modeDetail, onPick: pickMode, onCustomize: () => setWorkflowOpen(true) }}
      onRefreshModels={settingsApi.refreshModels ? refreshMemberModels : undefined}
      onNewDiscussion={() => newDiscussion(room.id)} onOpenRun={selectRun} onOpenSettings={() => openSettings()}
      onChanged={() => { void directory.reload(); setWorkflowVersion(version => version + 1); }}
      onDeleted={() => { writeRoomWorkflow(room.id, null); setPage('discussion'); void directory.reload().then(() => session.selectRoom(undefined)); }} />
      : <p role="status" className="page-inner muted">{directory.rooms ? '这个项目已经不存在。' : '正在读取…'}</p>,
    usage: () => <UsagePage api={api} onOpenRun={selectRun} />,
  };

  const sidebar = (drawer: boolean) => <Sidebar rooms={directory.rooms} archived={directory.archived} counts={directory.counts} runs={room?.kind === 'project' ? directory.runs : []} failed={directory.failed} runsFailed={directory.runsFailed} onRetry={() => void directory.reload()}
    recent={directory.recent} archivedRecent={directory.archivedRecent} recentFailed={directory.recentFailed} onArchiveDiscussion={archiveDiscussion} onNewInRoom={id => newDiscussion(id)}
    roomId={roomId} composing={standalone && !snapshot && !runId} runId={snapshot?.runId ?? runId} page={page} settingsOpen={settingsOpen} ready={bootReady} monthTokens={monthTokens}
    noRealProvider={providerLoadState === 'ready' && !providers.some(provider => provider.kind !== 'mock' && provider.kind !== null && provider.enabled)}
    onOpenRoom={openRoom} onSelectRun={selectRun} onNewDiscussion={() => { setNavOpen(false); void newStandalone(); }} onNewRoom={() => { setNavOpen(false); setRoomDialog(true); }}
    onOpenPalette={() => { setNavOpen(false); setPaletteOpen(true); }}
    onOpenUsage={() => { setPage('usage'); setSettingsOpen(false); setNavOpen(false); }} onOpenSettings={() => openSettings()} onHome={goDiscussion}
    onCollapse={drawer ? undefined : () => collapseSidebar(true)} onClose={drawer ? () => setNavOpen(false) : undefined} />;
  const panel = <RunPanel snapshot={snapshot} commands={hostCommands} providers={providerNames} tab={panelTab} onTab={setPanelTab}
    onClose={closePanel}
    onSummarize={() => void summarizeNow()} onChooseSummary={() => openSummary()} onOpenWorkflow={roomId && !snapshot?.groupChat ? () => { setPanelDrawer(false); setWorkflowOpen(true); } : undefined} onPreviewDocument={setPreviewDoc} syncLabel={syncStatus === 'ready' ? '主进程快照 · 已同步' : syncStatus === 'syncing' ? '正在同步' : syncStatus === 'error' ? '同步失败' : '未同步'}
    artifactCount={artifactCommands.artifacts?.length}
    artifacts={snapshot && artifactCommands.available ? <ArtifactsPanel snapshot={snapshot} commands={artifactCommands}
      onGenerate={kind => void generateNow(kind)} onChoose={kind => { setPanelDrawer(false); setGenerateTarget({ kind }); }} onOpen={artifactId => { setPanelDrawer(false); setReaderExpanded(false); setReaderTarget({ artifactId }); }} /> : undefined} />;

  const artifactNode = page === 'discussion' && snapshot && readerArtifact
    ? <ArtifactReader key={readerArtifact.artifactId} snapshot={snapshot} artifact={readerArtifact} commands={artifactCommands} host={hostCommands}
        initialVersionId={readerTarget?.versionId} presentation={canSplitArtifact ? 'pane' : 'modal'} expanded={readerExpanded}
        onToggleExpand={layout !== 'narrow' ? () => setReaderExpanded(value => !value) : undefined}
        onClose={closeReader} onReveal={revealNumber}
        onRegenerate={() => void generateNow(readerArtifact.kind, readerArtifact.artifactId)}
        onChoose={() => setGenerateTarget({ kind: readerArtifact.kind, artifactId: readerArtifact.artifactId })} />
    : null;

  const speakingAgentIds = new Set(activeTurns.filter(turn => turn.status === 'running').map(turn => turn.agentId));
  const discussionSeats: RoundtableSeat[] | undefined = snapshot && layout !== 'narrow'
    ? (snapshot.execution?.membersSnapshot ?? []).map(member => ({
      id: member.agentId,
      name: member.displayName,
      role: member.roleTemplateId,
      model: member.modelId ? (providers.find(p => p.id === member.providerId)?.customModels.find(m => m.id === member.modelId)?.name ?? member.modelId) : undefined,
      speaking: speakingAgentIds.has(member.agentId),
    }))
    : undefined;
  const pickDiscussionSeat = snapshot && !room?.archivedAt
    ? (name: string) => {
      if (interjectionBoxFor(snapshot, runActive)) {
        setHostMention({ runId: snapshot.runId, name, nonce: ++hostMentionNonceRef.current });
      } else {
        const cur = session.store.getState().draft;
        const token = `@${name} `;
        const next = !cur.trim() ? token : cur.endsWith(token) ? cur : cur.endsWith(`@${name}`) ? `${cur} ` : `${cur}${/\s$/u.test(cur) ? '' : ' '}${token}`;
        session.store.getState().setDraft(next);
        setTaskFocusNonce(v => v + 1);
      }
    }
    : undefined;

  return <MotionConfig reducedMotion="user"><div className="app app-shell" data-layout={layout} data-sidebar={sidebarInline ? 'open' : 'collapsed'}>
    {sidebarInline && <div className="app-side" inert={anyOverlay || undefined}>{sidebar(false)}</div>}
    <main className="app-main" inert={anyOverlay || settingsOpen || undefined}>
      {firstUse ? <>
        {layout === 'narrow' && <Topbar title="AI 圆桌" onMenu={() => setNavOpen(true)} />}
        <Welcome onConnect={() => setConnectOpen(true)} onDemo={() => void tryDemo()} demoBusy={demo.busy} demoError={demo.error} />
      </> : page === 'discussion' ? <>
        <Topbar title={snapshot ? title : roomId ? '新讨论' : 'AI 圆桌'} titleTooltip={titleTooltip} status={statusPill ?? (roomName ? <span>{roomName}</span> : undefined)}
          detail={statusDetail || (!snapshot && enabledMembers ? `${roomName ? '· ' : ''}${enabledMembers.length} 位成员` : undefined)}
          actions={canExportCurrentRun && snapshot ? (
            <ExportDiscussionMenu
              key={snapshot.runId}
              runId={snapshot.runId}
              hasReasoning={hasExportReasoning}
              effectiveArtifactCount={effectiveArtifactCount}
              exportMarkdown={api.run.exportMarkdown!}
              externalNotice={exportNotice}
            />
          ) : undefined}
          seats={discussionSeats}
          onPickSeat={pickDiscussionSeat}
          panel={panelAvailable ? { open: panelOpen, onToggle: togglePanel, controls: 'run-panel' } : undefined}
          onRename={canRenameCurrentRun ? renameCurrentRun : undefined} renameKey={snapshot?.runId}
          onMenu={sidebarAsDrawer ? () => setNavOpen(true) : undefined} onExpandSidebar={!sidebarAsDrawer && sidebarCollapsed ? () => collapseSidebar(false) : undefined} />
        {snapshot?.forkedFrom && (
          <div className="fork-banner" role="region" aria-label="分支来源">
            <GitBranch aria-hidden size={13} />
            <span className="fork-banner-text">
              <span>分支自</span>
              <span className="fork-banner-origin" title={snapshot.forkedFrom.title ?? '原讨论'}>
                「{snapshot.forkedFrom.title ?? '原讨论'}」
              </span>
              <span>第 #{snapshot.forkedFrom.messageNumber} 条</span>
            </span>
            <button
              type="button"
              className="fork-banner-btn"
              onClick={() => jumpToForkOrigin(snapshot.forkedFrom!)}
            >
              回到原讨论
            </button>
          </div>
        )}
        {discussionBody}
        {!centeredNewDiscussion && composer}
      </> : page === 'rooms' ? <>
        <Topbar title={room?.name ?? '项目'} detail={room ? `项目 · ${directory.counts.get(room.id) ?? 0} 位成员参与讨论 · ${directory.runs.length} 场讨论` : undefined}
          members={layout === 'narrow' ? undefined : modeMembers.filter(member => member.enabled).map(member => member.name)}
          onMenu={layout === 'narrow' ? () => setNavOpen(true) : undefined} onExpandSidebar={layout !== 'narrow' && sidebarCollapsed ? () => collapseSidebar(false) : undefined} />
        {pageBody.rooms()}
      </> : <>{(layout === 'narrow' || sidebarCollapsed) && pageTopbar(page)}{pageBody[page]()}</>}
      <SpringPresence>
        {panelOpen && (
          <motion.div
            ref={panelPopoverRef}
            className="app-context run-panel-popover"
            id="run-panel"
            role="dialog"
            aria-modal="false"
            aria-label="本场信息"
            tabIndex={-1}
            initial={isJsdomEnv ? false : { opacity: 0, scale: 0.96, y: -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={isJsdomEnv ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -4, transition: { duration: 0.12, ease: EASE_EMIL } }}
            transition={SPRING_POP}
            onKeyDown={event => {
              if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
                event.stopPropagation();
                closePanel();
              }
            }}
          >
            {panel}
          </motion.div>
        )}
      </SpringPresence>
    </main>
    <Drawer side="left" label="应用导航" open={navOpen && sidebarAsDrawer} onClose={() => setNavOpen(false)}>{sidebar(true)}</Drawer>
    {workflowOpen && roomId && <WorkflowDialog key={`${roomId}:${workflowVersion}`} roomName={roomName ?? '这里'} members={modeMembers} initial={stored.draft}
      onCheck={checkWorkflow} onSave={value => saveWorkflow(value)} onClose={() => setWorkflowOpen(false)} />}
    {connectOpen && <ConnectWizard api={settingsApi} providers={providers} onClose={() => { setConnectOpen(false); setConnectKeepsRoom(false); void reloadProviders(); void readiness.reload(); }}
      {...(connectKeepsRoom ? {} : { onConnected: createFirstRoom, onStart: (made: string | undefined) => { const target = made ?? roomId; if (target) newDiscussion(target); } })} />}
    {roomDialog && <RoomDialog note={`项目里的讨论共用成员、项目说明和默认讨论方式。新项目会带好三位成员：${starterNames}，都可以再改。`} onClose={() => setRoomDialog(false)} onSave={async value => {
      const created = await createStarterRoom(api.rooms, value, defaultModelFor(providers, readiness.rows));
      setRoomDialog(false); void directory.reload(); openRoom(created.id);
    }} />}
    {artifactNode && <div className={canSplitArtifact ? 'app-artifact' : 'app-artifact-modal'} inert={(canSplitArtifact && (anyOverlay || settingsOpen)) ? true : undefined}>{artifactNode}</div>}
    {snapshot && generateTarget && <GenerateDialog key={`${generateTarget.kind}:${generateTarget.artifactId ?? 'new'}`} snapshot={snapshot} kind={generateTarget.kind}
      artifactId={generateTarget.artifactId} commands={artifactCommands} onClose={() => setGenerateTarget(undefined)}
      onStarted={result => { setGenerateTarget(undefined); setPanelDrawer(false); setReaderTarget({ artifactId: result.artifactId, versionId: result.versionId }); }} />}
    {snapshot && summaryTarget && <SummaryDialog key={summaryTarget.summaryId ?? 'new'} snapshot={snapshot} summaries={summaryCommands} summaryId={summaryTarget.summaryId} onClose={() => setSummaryTarget(undefined)} />}
    {previewDoc && <DocumentPreviewModal document={previewDoc} api={api.attachment} onClose={() => setPreviewDoc(undefined)} />}
    <SettingsModal
      open={settingsOpen}
      onClose={() => setSettingsOpen(false)}
      api={settingsApi}
      memory={api.memory}
      providers={providers}
      providerLoadState={providerLoadState}
      onProvidersChanged={() => { void reloadProviders(); void readiness.reload(); }}
      theme={theme}
      setTheme={setTheme}
      accent={accent}
      setAccent={setAccent}
      surface={surface}
      setSurface={setSurface}
      section={settingsSection}
      onSection={setSettingsSection}
      onConnected={createFirstRoom}
      rooms={api.rooms}
      notifyOnComplete={notifyOnComplete}
      onNotifyOnCompleteChange={setNotifyOnComplete}
      outputLimit={{
        value: outputLimitText,
        valid: outputTokenLimit !== undefined,
        onChange: setOutputLimitText,
        onReset: () => setOutputLimitText(String(DEFAULT_OUTPUT_TOKEN_LIMIT)),
      }}
      onStart={made => { setSettingsOpen(false); const target = made ?? roomId; if (target) newDiscussion(target); else goDiscussion(); }}
    />
    <CommandPalette
      open={paletteOpen}
      onClose={() => setPaletteOpen(false)}
      recent={directory.recent ?? []}
      projectRuns={room?.kind === 'project' ? directory.runs : []}
      currentProject={room?.kind === 'project' ? room : undefined}
      currentSnapshot={snapshot}
      rooms={directory.rooms ?? []}
      counts={directory.counts}
      theme={theme}
      sidebarCollapsed={sidebarAsDrawer ? !navOpen : sidebarCollapsed}
      panelAvailable={panelAvailable}
      panelOpen={panelOpen}
      onSelectRun={selectRun}
      onOpenRoom={openRoom}
      onNewDiscussion={() => { setNavOpen(false); void newStandalone(); }}
      onNewRoom={() => { setNavOpen(false); setRoomDialog(true); }}
      onSetTheme={setTheme}
      onOpenSettings={() => openSettings()}
      onOpenUsage={() => { setPage('usage'); setSettingsOpen(false); setNavOpen(false); }}
      onToggleSidebar={toggleSidebar}
      onTogglePanel={panelAvailable ? togglePanel : undefined}
      onCopyMarkdown={snapshot && api.run.exportMarkdown ? () => void copyCurrentMarkdown() : undefined}
      onSearch={paletteSearch}
      onSelectSearchHit={selectSearchHit}
    />
  </div></MotionConfig>;
}
