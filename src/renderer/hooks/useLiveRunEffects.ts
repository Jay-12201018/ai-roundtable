import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderReadiness, ProviderSummary, RoomConfiguration } from '../../shared/contracts/configuration';
import type { RunSnapshot } from '../../shared/types/run';
import { catalogServiceForMember, type ReasoningEffortTarget } from '../features/composer/ReasoningEffortPicker';
import { readNotifyOnComplete } from '../features/settings/SettingsPage';
import { groupChatMode, stageLabels, workflowTemplateLabels } from '../features/workflows';
import type { RendererState } from '../store/rendererStore';
import { liveStatuses, type Page, type RoundtableApi } from './appHelpers';

interface UseLiveRunEffectsInput {
  api: RoundtableApi;
  snapshot: RunSnapshot | undefined;
  stopEnabled: boolean;
  room: RoomConfiguration | undefined;
  page: Page;
  pending: RendererState['pending'];
  syncStatus: RendererState['syncStatus'];
  providers: ProviderSummary[];
  readinessRows: ProviderReadiness[] | undefined;
}

/**
 * Tracks active turn/speaker projections, background run completion polling and native notifications,
 * monthly token usage summaries, and live status detail text.
 */
export function useLiveRunEffects({
  api,
  snapshot,
  stopEnabled,
  room,
  page,
  pending,
  syncStatus,
  providers,
  readinessRows,
}: UseLiveRunEffectsInput) {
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
    if (liveStatuses.includes(snapshot.status)) {
      setLiveRun({ runId: snapshot.runId, task: snapshot.title?.trim() || snapshot.execution?.task?.trim() || '上一场讨论', status: snapshot.status });
    } else {
      setLiveRun(previous => previous?.runId === snapshot.runId ? undefined : previous);
    }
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
        if (liveStatuses.includes(other.status)) {
          setLiveRun(previous => previous && previous.runId === watchedRun ? { ...previous, status: other.status } : previous);
        } else {
          setLiveRun(previous => previous?.runId === watchedRun ? undefined : previous);
        }
      } catch { /* Keep the last known state; Main still refuses a second start. */ }
    };
    void look();
    const timer = setInterval(() => void look(), 2000);
    return () => { current = false; clearInterval(timer); };
  }, [api, watchedRun, notifyRunCompleted]);
  const otherLive = watchedRun ? liveRun : undefined;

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

  const hostReasoningTargets = useMemo<ReasoningEffortTarget[] | undefined>(() => {
    const members = snapshot?.execution?.membersSnapshot;
    if (!members) return undefined;
    return members.map(member => ({
      name: member.displayName,
      service: catalogServiceForMember(member, providers, readinessRows),
      modelId: member.modelId,
    }));
  }, [snapshot?.execution?.membersSnapshot, providers, readinessRows]);

  return {
    runStatus,
    runActive,
    activeTurns,
    speaker,
    requestInFlight,
    otherLive,
    monthTokens,
    statusDetail,
    hostReasoningTargets,
  };
}
