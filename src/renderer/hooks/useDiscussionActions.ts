import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ProviderSummary, RoomConfiguration } from '../../shared/contracts/configuration';
import type { AttemptInspection } from '../../shared/contracts/run';
import type { ArtifactList } from '../../shared/schemas/artifact';
import type { RunSnapshot, TurnSnapshot } from '../../shared/types/run';
import { copyText } from '../components/ui';
import { interjectionBoxFor } from '../features/composer/Composer';
import type { RoundtableSeat } from '../features/shell/Topbar';
import type { AttemptInspectorTarget } from '../features/timeline';
import type { Layout } from '../theme/useTheme';
import { codeOf, type Page, type RendererSession, type RoundtableApi } from './appHelpers';

interface UseDiscussionActionsInput {
  api: RoundtableApi;
  session: RendererSession;
  snapshot: RunSnapshot | undefined;
  runId: string | undefined;
  room: RoomConfiguration | undefined;
  page: Page;
  layout: Layout;
  title: string;
  activeTurns: TurnSnapshot[];
  runActive: boolean;
  providers: ProviderSummary[];
  artifacts: ArtifactList['artifacts'] | undefined;
  reloadDirectory: () => Promise<void>;
  clearPendingJumps: () => void;
  setPendingMessageJump: Dispatch<SetStateAction<{ runId: string; slotId?: string; messageId?: string; messageNumber?: number } | undefined>>;
  setPage: Dispatch<SetStateAction<Page>>;
  setNavOpen: Dispatch<SetStateAction<boolean>>;
  setTaskFocusNonce: Dispatch<SetStateAction<number>>;
}

/**
 * Provides discussion-level actions: Markdown export & clipboard feedback, inline run renaming,
 * FTS5 command palette search adapter, message forking/origin jump, blind-batch synthesis, and seat @mentions.
 */
export function useDiscussionActions({
  api,
  session,
  snapshot,
  runId,
  room,
  page,
  layout,
  title,
  activeTurns,
  runActive,
  providers,
  artifacts,
  reloadDirectory,
  clearPendingJumps,
  setPendingMessageJump,
  setPage,
  setNavOpen,
  setTaskFocusNonce,
}: UseDiscussionActionsInput) {
  const [hostFocusNonce, setHostFocusNonce] = useState(0);
  const [forkingMessageId, setForkingMessageId] = useState<string>();
  const [forkNotice, setForkNotice] = useState<{ runId: string; text: string }>();
  const [forkError, setForkError] = useState<{ runId: string; text: string }>();
  const [analyzingBatchId, setAnalyzingBatchId] = useState<string>();
  const [hostPrefill, setHostPrefill] = useState<{ runId: string; text: string; nonce: number }>();
  const hostPrefillNonceRef = useRef(0);
  const [hostMention, setHostMention] = useState<{ runId: string; name: string; nonce: number }>();
  const hostMentionNonceRef = useRef(0);
  const [inspectedAttemptTarget, setInspectedAttemptTarget] = useState<AttemptInspectorTarget>();
  const [attemptInspection, setAttemptInspection] = useState<AttemptInspection>();
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string>();
  const inspectNonceRef = useRef(0);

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
    if (!artifacts) return 0;
    return artifacts.filter(artifact =>
      artifact.versions.some(version => version.status === 'valid' || version.status === 'exported')).length;
  }, [artifacts]);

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

  const forkFromMessage = useCallback(async (messageId: string, messageNumber?: number) => {
    const currentRunId = snapshot?.runId;
    if (!currentRunId || !api.run.fork || forkingMessageId) return;
    setForkingMessageId(messageId);
    setForkError(undefined);
    try {
      const result = await api.run.fork({ runId: currentRunId, messageId });
      const atNumber = result.snapshot.forkedFrom?.messageNumber ?? messageNumber;
      clearPendingJumps();
      await session.selectRun(result.runId);
      setForkNotice({
        runId: result.runId,
        text: `已从第 #${atNumber ?? '?'} 条消息分叉出新讨论，可沿新方向继续，原讨论保持不变`,
      });
      setHostFocusNonce(value => value + 1);
      void reloadDirectory();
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
  }, [api.run, clearPendingJumps, forkingMessageId, reloadDirectory, session, snapshot?.runId]);

  const jumpToForkOrigin = useCallback((origin: NonNullable<RunSnapshot['forkedFrom']>) => {
    clearPendingJumps();
    setPendingMessageJump({
      runId: origin.runId,
      ...(origin.messageId ? { messageId: origin.messageId } : {}),
      messageNumber: origin.messageNumber,
    });
    setPage('discussion');
    setNavOpen(false);
    void session.selectRun(origin.runId);
  }, [clearPendingJumps, session, setNavOpen, setPage, setPendingMessageJump]);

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

  const closeAttemptInspector = useCallback(() => {
    inspectNonceRef.current += 1;
    setInspectedAttemptTarget(undefined);
    setAttemptInspection(undefined);
    setInspectError(undefined);
    setInspectLoading(false);
  }, []);

  useEffect(() => {
    if (!inspectedAttemptTarget) return;
    if (page !== 'discussion' || snapshot?.runId !== inspectedAttemptTarget.runId) {
      closeAttemptInspector();
    }
  }, [closeAttemptInspector, inspectedAttemptTarget, page, snapshot?.runId]);

  const inspectAttempt = useCallback(async (target: Omit<AttemptInspectorTarget, 'runId'>) => {
    const currentRunId = snapshot?.runId;
    if (!currentRunId || !api.run.inspectAttempt) return;
    const nonce = ++inspectNonceRef.current;
    setInspectedAttemptTarget({ runId: currentRunId, ...target });
    setAttemptInspection(undefined);
    setInspectError(undefined);
    setInspectLoading(true);
    try {
      const result = await api.run.inspectAttempt({ runId: currentRunId, requestId: target.requestId });
      if (inspectNonceRef.current !== nonce) return;
      setAttemptInspection(result);
    } catch (cause) {
      if (inspectNonceRef.current !== nonce) return;
      const code = codeOf(cause);
      setInspectError(
        code === 'not_found'
          ? '找不到这条请求的记录，可能已被清理。'
          : code === 'unsupported'
            ? '当前环境暂不支持透视实际发送上下文。'
            : '读取实际发送上下文失败，请重试。',
      );
    } finally {
      if (inspectNonceRef.current === nonce) {
        setInspectLoading(false);
      }
    }
  }, [api.run, snapshot?.runId]);

  const retryInspectAttempt = useCallback(() => {
    if (!inspectedAttemptTarget) return;
    const { runId: targetRunId, ...rest } = inspectedAttemptTarget;
    if (targetRunId !== snapshot?.runId) return;
    void inspectAttempt(rest);
  }, [inspectAttempt, inspectedAttemptTarget, snapshot?.runId]);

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

  return {
    canRenameCurrentRun,
    canExportCurrentRun,
    exportNotice,
    hasExportReasoning,
    effectiveArtifactCount,
    copyCurrentMarkdown,
    paletteSearch,
    renameCurrentRun,
    titleTooltip,
    hostFocusNonce,
    forkingMessageId,
    forkNotice,
    forkError,
    forkFromMessage,
    jumpToForkOrigin,
    analyzingBatchId,
    analyzeBlindBatch,
    hostPrefill,
    prefillBlindChallenge,
    hostMention,
    discussionSeats,
    pickDiscussionSeat,
    inspectedAttemptTarget,
    attemptInspection,
    inspectLoading,
    inspectError,
    inspectAttempt,
    retryInspectAttempt,
    closeAttemptInspector,
  };
}
