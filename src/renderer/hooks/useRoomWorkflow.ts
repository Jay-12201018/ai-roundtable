import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AgentConfiguration,
  ProviderReadiness,
  ProviderSummary,
  RoomConfiguration,
} from '../../shared/contracts/configuration';
import { findScenarioPreset, type ScenarioPreset } from '../../shared/scenarios';
import type { RunSnapshot } from '../../shared/types/run';
import type { ReasoningEffortTarget } from '../features/composer/ReasoningEffortPicker';
import { catalogServiceForMember } from '../features/composer/ReasoningEffortPicker';
import { memberBlocked } from '../features/rooms';
import type { useRoomDirectory } from '../features/shell/Sidebar';
import {
  createWorkflowDraft,
  defaultModeLabel,
  draftProblems,
  groupChatMode,
  nextDraft,
  readRoomWorkflow,
  speakersOf,
  templateLabel,
  workflowConfigFromDraft,
  workflowPlanSummary,
  writeRoomWorkflow,
  type DiscussionMode,
  type WorkflowCheck,
  type WorkflowDraft,
  type WorkflowMember,
} from '../features/workflows';
import { initialDraft } from '../store/rendererStore';
import {
  flowTemplates,
  formatModeDetail,
  workflowRefusal,
  type Page,
  type RendererSession,
  type RoundtableApi,
} from './appHelpers';

type RoomDirectory = ReturnType<typeof useRoomDirectory>;

export interface StartRunAttachmentsInput {
  attachmentIds: readonly string[];
  documentIds: readonly string[];
  artifactVersionIds: readonly string[];
  projectDocumentIds: readonly string[] | undefined;
  onStarted: (targetRoomId: string) => void;
}

interface UseRoomWorkflowInput {
  api: RoundtableApi;
  session: RendererSession;
  directory: RoomDirectory;
  roomId: string | undefined;
  snapshot: RunSnapshot | undefined;
  generation: number;
  draft: string;
  page: Page;
  providers: ProviderSummary[];
  readinessRows: ProviderReadiness[] | undefined;
  outputTokenLimit: number | undefined;
  stepMode: boolean;
}

/**
 * Owns the active room's member loading, discussion mode / workflow draft validation,
 * and starting/launching a Run.
 */
export function useRoomWorkflow({
  api,
  session,
  directory,
  roomId,
  snapshot,
  generation,
  draft,
  page,
  providers,
  readinessRows,
  outputTokenLimit,
  stepMode,
}: UseRoomWorkflowInput) {
  const [workflowMembers, setWorkflowMembers] = useState<{ roomId: string; members: AgentConfiguration[] }>();
  const [workflowMembersError, setWorkflowMembersError] = useState(false);
  // D116 (R16 D2-B): the room's discussion mode lives in this profile; Main checks it again at every start.
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [workflowVersion, setWorkflowVersion] = useState(0);
  const [workflowNotice, setWorkflowNotice] = useState<{ roomId: string; text: string }>();
  // D169: the mode just picked, shown at once while Main saves it on the room.
  const [modeOverride, setModeOverride] = useState<{ roomId: string; mode: DiscussionMode }>();
  const [madeRoom, setMadeRoom] = useState<RoomConfiguration>();
  const [startChecking, setStartChecking] = useState(false);
  const [activeScenario, setActiveScenario] = useState<{
    roomId: string;
    presetId: ScenarioPreset['id'];
    kind: 'standalone' | 'project';
  }>();

  useEffect(() => { setWorkflowNotice(undefined); }, [generation]);

  // A 独立讨论 just made is known before the lists are read again, so its page never shows as anything else first.
  const room = directory.current
    ?? (madeRoom?.id === roomId ? madeRoom : undefined)
    ?? [...(directory.rooms ?? []), ...directory.archived].find(item => item.id === roomId);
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
    let cancelled = false;
    setWorkflowMembersError(false);
    void Promise.resolve().then(() => api.rooms.listAgentConfigurations({ roomId })).then(members => {
      if (!cancelled) setWorkflowMembers({ roomId, members: Array.isArray(members) ? members : [] });
    }).catch(() => { if (!cancelled) { setWorkflowMembers(undefined); setWorkflowMembersError(true); } });
    return () => { cancelled = true; };
  }, [api, roomId, page, generation, roomMembersNeeded, workflowVersion]);

  const reloadDirectory = directory.reload;
  const reloadRoomMembers = useCallback(async () => {
    if (!roomId) return [];
    const members = await api.rooms.listAgentConfigurations({ roomId });
    const list = Array.isArray(members) ? members : [];
    setWorkflowMembers({ roomId, members: list });
    void reloadDirectory();
    return list.filter(member => !member.archivedAt);
  }, [api, roomId, reloadDirectory]);

  const roomMembers = roomId && workflowMembers && workflowMembers.roomId === roomId
    ? workflowMembers.members.filter(member => !member.archivedAt)
    : undefined;
  const membersRead = Boolean(roomMembers);
  const modeMembers: WorkflowMember[] = roomMembers
    ? roomMembers.map(member => ({ id: member.id, name: member.displayName, enabled: member.enabled, role: member.roleTemplateId }))
    : [];
  const stored: { draft?: WorkflowDraft; damaged: boolean } = roomMode === 'group-chat' ? { damaged: false }
    : savedFlow.draft?.template === roomMode ? savedFlow
      : {
        damaged: savedFlow.damaged,
        ...(flowTemplates.includes(roomMode) && membersRead && modeMembers.some(member => member.enabled)
          ? { draft: createWorkflowDraft(roomMode as WorkflowDraft['template'], modeMembers) }
          : {}),
      };
  // The mode is checked against the room and its members as they are now, so starting waits until both have been read.
  const modeReady = Boolean(room) && (!flowNeedsMembers || membersRead);
  // Known only once the room has been read: until then nothing is assumed, so a project on a stricter flow keeps its goal box as it was.
  const chatting = Boolean(roomId) && Boolean(room) && roomMode === 'group-chat';
  useEffect(() => {
    if (chatting && !snapshot && session.store.getState().draft === initialDraft) session.store.getState().setDraft('');
  }, [chatting, snapshot, session]);

  const checkWorkflow = useCallback(async (value: WorkflowDraft): Promise<WorkflowCheck> => {
    if (!roomId) return { ok: false, errors: ['先打开一个项目或一场新讨论。'] };
    try {
      const result = await api.run.previewWorkflow({ roomId, config: workflowConfigFromDraft(value) });
      return { ok: true, summary: workflowPlanSummary(result.snapshot) };
    } catch (cause) {
      return { ok: false, errors: [workflowRefusal(cause)] };
    }
  }, [api, roomId]);

  // Going back to the default (恢复默认) is going back to the group chat. The mode goes to Main; a fine-tuned flow stays in this profile.
  const saveWorkflow = (value: WorkflowDraft | null, mode: DiscussionMode = value?.template ?? 'group-chat') => {
    if (!roomId || !room) return false;
    const target = room;
    writeRoomWorkflow(target.id, value);
    setModeOverride({ roomId: target.id, mode });
    setWorkflowVersion(version => version + 1);
    setWorkflowNotice(undefined);
    if (activeScenario?.roomId === target.id) {
      const preset = findScenarioPreset(activeScenario.presetId);
      if (preset && preset.recommendedMode !== mode) setActiveScenario(undefined);
    }
    if (mode !== roomMode) {
      void Promise.resolve().then(() => api.rooms.updateRoom({ id: target.id, name: target.name, objective: target.objective, defaultMode: mode })).then(() => directory.reload(), () => {
        setModeOverride(previous => previous?.roomId === target.id ? undefined : previous);
        setWorkflowNotice({ roomId: target.id, text: '讨论方式没有保存下来，现在还是原来的方式。请再选一次。' });
      });
    }
    return true;
  };

  const pickMode = (mode: DiscussionMode) => {
    saveWorkflow(nextDraft({ template: mode, previous: stored.draft, previousMembers: modeMembers, members: modeMembers }).draft, mode);
  };

  /** Starts the discussion in `target`: Main checks the flow against the members as they are now, and says why when it no longer fits. */
  const launch = async (
    target: string,
    task: string,
    mode: DiscussionMode,
    flow: WorkflowDraft | undefined,
    members: readonly WorkflowMember[],
    attachments: StartRunAttachmentsInput,
    forProject = false,
  ) => {
    let workflow: { workflowConfig: ReturnType<typeof workflowConfigFromDraft>; workflowPreviewId: string } | undefined;
    if (flow) {
      const problems = draftProblems(flow, members);
      if (problems.length) {
        setWorkflowNotice({ roomId: target, text: `讨论方式「${templateLabel(flow.template)}」需要调整：${problems[0]}` });
        return;
      }
      setStartChecking(true);
      try {
        const workflowConfig = workflowConfigFromDraft(flow);
        const preview = await api.run.previewWorkflow({ roomId: target, config: workflowConfig });
        workflow = { workflowConfig, workflowPreviewId: preview.previewId };
      } catch (cause) {
        setWorkflowNotice({ roomId: target, text: `讨论方式「${templateLabel(flow.template)}」现在不能用：${workflowRefusal(cause)}` });
        return;
      } finally {
        setStartChecking(false);
      }
      if (session.store.getState().roomId !== target) return;
    }
    const groupChat = !flow && mode === 'group-chat';
    void session.startRun(workflow, {
      outputTokenLimit,
      mode: stepMode && !groupChat ? 'step' : 'automatic',
      attachmentIds: [...attachments.attachmentIds],
      documentIds: [...attachments.documentIds],
      ...(forProject && attachments.projectDocumentIds !== undefined ? { projectDocumentIds: [...attachments.projectDocumentIds] } : {}),
      artifactVersionIds: forProject ? [...attachments.artifactVersionIds] : [],
      groupChat,
    }).then(() => {
      // Once the goal has become a Run, the box is empty for the next one, so a finished discussion is not restarted by accident.
      const state = session.store.getState();
      if (state.snapshot?.execution?.task === task && state.draft.trim() === task) {
        state.setDraft('');
        attachments.onStarted(target);
      }
    });
  };

  const startRun = async (attachments: StartRunAttachmentsInput) => {
    if (!roomId || !room || outputTokenLimit === undefined || startChecking) return;
    const task = draft.trim();
    setWorkflowNotice(undefined);
    if (room.kind === 'standalone' && snapshot) {
      // D167: a 独立讨论 holds one discussion. A new goal under a finished one is a new 独立讨论 with the same people and the same mode.
      setStartChecking(true);
      let made: Awaited<ReturnType<typeof api.rooms.createStandalone>>;
      let members: WorkflowMember[];
      try {
        made = await api.rooms.createStandalone({ fromRoomId: room.id });
        members = (await api.rooms.listAgentConfigurations({ roomId: made.id })).map(member => ({
          id: member.id, name: member.displayName, enabled: member.enabled, role: member.roleTemplateId,
        }));
      } catch {
        setWorkflowNotice({ roomId, text: '没能用同一批成员开出新讨论，请再试一次。' });
        return;
      } finally {
        setStartChecking(false);
      }
      setMadeRoom(made);
      session.selectRoom(made.id, task);
      void directory.reload();
      await launch(
        made.id, task, made.defaultMode,
        flowTemplates.includes(made.defaultMode) ? createWorkflowDraft(made.defaultMode as WorkflowDraft['template'], members) : undefined,
        members, attachments,
      );
      return;
    }
    if (flowNeedsMembers && !membersRead) return;
    await launch(roomId, task, roomMode, stored.draft, modeMembers, attachments, room?.kind === 'project');
  };

  const roomName = standalone ? '独立讨论' : room?.name;
  const enabledMembers = roomMembers?.filter(member => member.enabled);
  // Who stands in the way of starting; the list above the goal says why, on that member's row.
  const blockedMembers = snapshot || !roomMembers ? [] : speakersOf(stored.draft, roomMembers).filter(member => memberBlocked(member, providers, readinessRows));
  const defaultMode = defaultModeLabel(enabledMembers?.length);
  const shownMode = chatting ? groupChatMode.label : defaultMode;
  const workflowLabel = stored.draft ? templateLabel(stored.draft.template) : shownMode;
  const runMembers = snapshot?.execution?.membersSnapshot?.map(member => member.displayName) ?? enabledMembers?.map(member => member.displayName);

  const taskReasoningTargets = useMemo<ReasoningEffortTarget[] | undefined>(() => {
    if (!roomMembers) return undefined;
    return speakersOf(stored.draft, roomMembers).map(member => ({
      name: member.displayName,
      service: catalogServiceForMember(member, providers, readinessRows),
      modelId: member.modelId,
    }));
  }, [roomMembers, stored.draft, providers, readinessRows]);

  const modeDetail = formatModeDetail(stored.draft, modeMembers, chatting, enabledMembers?.length ?? 0);

  const activeScenarioForRoom = activeScenario?.roomId === roomId ? activeScenario : undefined;
  const activeScenarioPreset = activeScenarioForRoom ? findScenarioPreset(activeScenarioForRoom.presetId) : undefined;
  const bumpWorkflowVersion = useCallback(() => setWorkflowVersion(version => version + 1), []);

  return {
    room,
    standalone,
    roomName,
    roomMode,
    setModeOverride,
    workflowMembersError,
    workflowOpen,
    setWorkflowOpen,
    workflowVersion,
    bumpWorkflowVersion,
    workflowNotice,
    modeMembers,
    stored,
    modeReady,
    chatting,
    checkWorkflow,
    saveWorkflow,
    pickMode,
    reloadRoomMembers,
    roomMembers,
    enabledMembers,
    blockedMembers,
    shownMode,
    workflowLabel,
    runMembers,
    modeDetail,
    taskReasoningTargets,
    setMadeRoom,
    startChecking,
    startRun,
    setActiveScenario,
    activeScenarioForRoom,
    activeScenarioPreset,
  };
}
