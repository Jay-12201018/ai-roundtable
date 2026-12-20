import { useState, type ReactNode } from 'react';
import { MotionConfig, motion } from 'motion/react';
import { ArchiveRestore, Check, ChevronDown, GitBranch, Plus, SlidersHorizontal } from 'lucide-react';
import { Button, Drawer, MemberOrb, Pill, SPRING_POP, SpringPresence, Tooltip } from './components/ui';
import { EASE_EMIL, isJsdomEnv } from './components/ui/Motion';
import { ArtifactReader, ArtifactsPanel, GenerateDialog } from './features/artifacts';
import { DocumentPreviewModal, MessageDocuments } from './features/attachments/documents';
import { MessageImages } from './features/attachments/images';
import { ProjectDocRefBar } from './features/attachments/ProjectDocRefBar';
import { imageAudienceNotes, memberImageSupport } from './features/attachments/support';
import { HostComposer, TaskComposer, interjectionBoxFor, type RunControls } from './features/composer/Composer';
import { MemoryUsage } from './features/memory';
import { Welcome } from './features/onboarding';
import { NewDiscussionSetup, RoomDialog, RoomPage, ScenarioPresetsBar, roleShown } from './features/rooms';
import { RunPanel } from './features/runPanel/RunPanel';
import { ConnectWizard, SettingsModal } from './features/settings';
import { refreshStaleModels } from './features/settings/model';
import { CommandPalette } from './features/shell/CommandPalette';
import { ExportDiscussionMenu } from './features/shell/ExportDiscussionMenu';
import { Sidebar, useRoomDirectory } from './features/shell/Sidebar';
import { Topbar } from './features/shell/Topbar';
import { ContextInspectorDrawer, DiscussionTimeline, RunNotices, SummaryDialog } from './features/timeline';
import { UsagePage } from './features/usage';
import { WorkflowDialog, groupChatMode, speakersOf, templateLabel, workflowTemplateLabels, writeRoomWorkflow } from './features/workflows';
import { DEFAULT_OUTPUT_TOKEN_LIMIT } from '../shared/schemas/run';
import {
  formatHeroOrbTip,
  formatHeroSub,
  pageTitles,
  starterNames,
  statusPillTone,
  type Page,
} from './hooks/appHelpers';
import { useAppPreferences } from './hooks/useAppPreferences';
import { useAppSession } from './hooks/useAppSession';
import { useArtifactNavigation } from './hooks/useArtifactNavigation';
import { useDiscussionActions } from './hooks/useDiscussionActions';
import { useLiveRunEffects } from './hooks/useLiveRunEffects';
import { useProvidersState } from './hooks/useProvidersState';
import { useRoomAttachments } from './hooks/useRoomAttachments';
import { useRoomNavigation } from './hooks/useRoomNavigation';
import { useRoomWorkflow } from './hooks/useRoomWorkflow';
import { useShellLayout } from './hooks/useShellLayout';
import { useShellNavigation } from './hooks/useShellNavigation';
import { runStatusLabel, statusLabels } from './locales/zhCN';
import './features/shell/shell.css';

export { parseOutputLimit } from './hooks/appHelpers';

export function App() {
  const [api] = useState(() => window.roundtable);
  const prefs = useAppPreferences();
  const {
    session, bootReady, snapshot, roomId, runId, generation, draft, title, error, pending, syncStatus,
    startEnabled, pauseEnabled, stopEnabled, stepEnabled, resumeEnabled, retryEnabled, continueEnabled,
    recoverEnabled, inspectEnabled, synchronizeHost, retryChatTurn,
  } = useAppSession({ api, reasoningEffortRef: prefs.reasoningEffortRef, blindModeRef: prefs.blindModeRef });
  const nav = useShellNavigation();

  // Sidebar data: the projects, the 独立讨论 that have started, the open room and its discussions.
  const directoryKey = `${generation}:${snapshot?.runId ?? ''}:${snapshot?.status ?? ''}:${snapshot?.title ?? ''}:${nav.page}`;
  const directory = useRoomDirectory(api.rooms, roomId, directoryKey);
  const providersState = useProvidersState({ api, reloadDirectory: directory.reload });
  const workflow = useRoomWorkflow({
    api, session, directory, roomId, snapshot, generation, draft, page: nav.page,
    providers: providersState.providers, readinessRows: providersState.readiness.rows,
    outputTokenLimit: prefs.outputTokenLimit, stepMode: prefs.stepMode,
  });
  const roomAttachments = useRoomAttachments({ api, room: workflow.room });
  const artifacts = useArtifactNavigation({
    api, session, snapshot, roomKind: workflow.room?.kind, roomId, directoryKey, layout: nav.layout, page: nav.page,
    synchronizeHost, setPage: nav.setPage, setSettingsOpen: nav.setSettingsOpen,
    setNavOpen: nav.setNavOpen, setPanelDrawer: nav.setPanelDrawer,
  });

  // First use: no service, no project and no discussion yet. Projects without a service (an older demo) still open normally.
  const firstUse = providersState.providerLoadState === 'ready' && providersState.providers.length === 0
    && directory.rooms?.length === 0 && directory.archived.length === 0
    && directory.recent?.length === 0 && directory.archivedRecent.length === 0
    && !snapshot && !runId && !workflow.standalone && nav.page === 'discussion';

  const roomNav = useRoomNavigation({
    api, session, directory, roomId, runId, snapshot, room: workflow.room, standalone: workflow.standalone,
    roomMode: workflow.roomMode, providers: providersState.providers, readinessRows: providersState.readiness.rows,
    providerLoadState: providersState.providerLoadState, bootReady, firstUse, demoBusy: providersState.demo.busy,
    page: nav.page, pageRef: nav.pageRef, settingsOpen: nav.settingsOpen, settingsOpenRef: nav.settingsOpenRef,
    connectOpen: nav.connectOpen, setPage: nav.setPage, setSettingsOpen: nav.setSettingsOpen,
    setNavOpen: nav.setNavOpen, setRoomDialog: nav.setRoomDialog, resolveFallbackModel: providersState.resolveFallbackModel,
    clearPendingJumps: artifacts.clearPendingJumps, pickMode: workflow.pickMode, setModeOverride: workflow.setModeOverride,
    setMadeRoom: workflow.setMadeRoom, setActiveScenario: workflow.setActiveScenario,
    setTaskFocusNonce: nav.setTaskFocusNonce, setSelectedArtifactVersionIds: roomAttachments.setSelectedArtifactVersionIds,
    clearProjectDocSelection: roomAttachments.clearProjectDocSelection,
  });
  const live = useLiveRunEffects({
    api, snapshot, stopEnabled, room: workflow.room, page: nav.page, pending, syncStatus,
    providers: providersState.providers, readinessRows: providersState.readiness.rows,
  });
  const actions = useDiscussionActions({
    api, session, snapshot, runId, room: workflow.room, page: nav.page, layout: nav.layout, title,
    activeTurns: live.activeTurns, runActive: live.runActive, providers: providersState.providers,
    artifacts: artifacts.artifactCommands.artifacts, reloadDirectory: directory.reload,
    clearPendingJumps: artifacts.clearPendingJumps, setPendingMessageJump: artifacts.setPendingMessageJump,
    setPage: nav.setPage, setNavOpen: nav.setNavOpen, setTaskFocusNonce: nav.setTaskFocusNonce,
  });
  const hasAppModal = nav.settingsOpen || nav.roomDialog || nav.connectOpen || workflow.workflowOpen
    || Boolean(artifacts.generateTarget) || Boolean(artifacts.summaryTarget)
    || Boolean(roomAttachments.previewDoc) || Boolean(artifacts.readerTarget && !artifacts.canSplitArtifact)
    || Boolean(actions.inspectedAttemptTarget);
  const shell = useShellLayout({
    layout: nav.layout, page: nav.page, snapshot, canSplitArtifact: artifacts.canSplitArtifact,
    closeReader: artifacts.closeReader, navOpen: nav.navOpen, setNavOpen: nav.setNavOpen,
    panelDrawer: nav.panelDrawer, setPanelDrawer: nav.setPanelDrawer, settingsOpen: nav.settingsOpen,
    paletteOpen: nav.paletteOpen, setPaletteOpen: nav.setPaletteOpen, hasAppModal, firstUse, bootReady,
    onNewStandalone: () => { nav.setNavOpen(false); void roomNav.newStandalone(); },
  });

  const statusTone = snapshot ? statusPillTone(snapshot) : undefined;
  const statusPill = snapshot && statusTone
    ? <Pill tone={statusTone} dot={statusTone !== 'ok'} icon={statusTone === 'ok' ? Check : undefined}>{runStatusLabel(snapshot)}</Pill>
    : undefined;
  const controls: RunControls | undefined = live.runActive && live.runStatus ? {
    status: live.runStatus, inFlight: live.requestInFlight, speaker: live.speaker,
    pause: { enabled: pauseEnabled, run: () => void session.control('pause') },
    resume: { enabled: resumeEnabled, run: () => void session.control('resumeRun') },
    step: { enabled: stepEnabled, run: () => void session.control('step') },
    stop: { enabled: stopEnabled, run: () => void session.control('stop') },
  } : undefined;
  const centeredNewDiscussion = nav.page === 'discussion' && !snapshot && !runId && Boolean(roomId) && !workflow.room?.archivedAt;
  const syncNotices = <>{syncStatus === 'syncing' && !snapshot && <p role="status" className="muted">正在同步运行状态…</p>}</>;
  const modeNotice = workflow.workflowNotice?.roomId === roomId ? workflow.workflowNotice?.text
    : workflow.stored.damaged ? `这台电脑上保存的流程细节读不出来，这次按「${workflow.stored.draft ? templateLabel(workflow.stored.draft.template) : workflow.shownMode}」的默认流程进行。` : undefined;
  const taskNotices = (error && !snapshot && syncStatus !== 'error') || modeNotice || workflow.workflowMembersError || live.otherLive || workflow.blockedMembers.length > 0 ? <div className="composer-alerts">
    {workflow.blockedMembers.length > 0 && <p role="note" className="composer-blocked">还不能开始：{workflow.blockedMembers.map(member => member.displayName).join('、')}的模型要先处理，原因写在{centeredNewDiscussion ? '下方成员那一行' : '上面的成员那一行'}。</p>}
    {live.otherLive && <p role="alert" className="composer-blocked">「{live.otherLive.task}」还没有结束（{statusLabels[live.otherLive.status] ?? '进行中'}）。同一时间只能进行一场讨论：先回到那场讨论停止它，或等它结束，再开始或继续别的讨论。<button type="button" className="link-btn" onClick={() => artifacts.selectRun(live.otherLive!.runId)}>回到那场讨论</button></p>}
    {error && !snapshot && syncStatus !== 'error' && !live.otherLive && <p role="alert" className="field-error">{error}</p>}
    {modeNotice && <p role={workflow.workflowNotice ? 'alert' : 'note'} className={workflow.workflowNotice ? 'composer-blocked' : 'composer-target'}>{modeNotice}<button type="button" className="link-btn" onClick={() => workflow.setWorkflowOpen(true)}>更改讨论方式</button></p>}
    {workflow.workflowMembersError && <p role="alert" className="field-error">没有读出成员，请稍后重试。</p>}
  </div> : undefined;

  const renderTaskComposer = (centered = false) => <TaskComposer centered={centered} draft={draft} setDraft={value => session.store.getState().setDraft(value)}
    canStart={startEnabled && workflow.modeReady && !live.otherLive && !workflow.startChecking && !workflow.room?.archivedAt && prefs.outputTokenLimit !== undefined && workflow.blockedMembers.length === 0}
    starting={pending?.command === 'start' || workflow.startChecking}
    onStart={() => void workflow.startRun({
      attachmentIds: roomAttachments.taskImages.attachmentIds,
      documentIds: roomAttachments.taskDocuments.documentIds,
      artifactVersionIds: roomAttachments.selectedArtifactVersionIds,
      projectDocumentIds: roomAttachments.effectiveSelectedProjectDocIds,
      onStarted: roomAttachments.clearDraftAttachments,
    })}
    notices={<>{syncNotices}{taskNotices}</>}
    placeholder={snapshot ? workflow.standalone ? '用同一批成员再开一场…' : '在这个项目里开始新讨论…' : workflow.activeScenarioPreset?.promptPlaceholder}
    focusNonce={centered ? nav.taskFocusNonce : 0}
    chat={!snapshot && workflow.chatting ? { members: speakersOf(undefined, workflow.roomMembers ?? []).map(member => ({ agentId: member.id, name: member.displayName })) } : undefined}
    images={roomAttachments.taskImages} documents={roomAttachments.taskDocuments} attachmentApi={api.attachment} onPreviewDocument={roomAttachments.setPreviewDoc}
    projectDocs={workflow.room?.kind === 'project' && roomAttachments.projectDocumentDirectory.documents?.length ? (
      <ProjectDocRefBar documents={roomAttachments.projectDocumentDirectory.documents} selectedIds={roomAttachments.effectiveSelectedProjectDocIds ?? []}
        onChange={nextIds => roomAttachments.selectProjectDocs(workflow.room!.id, nextIds)} api={api.attachment} />
    ) : undefined}
    imageNotes={workflow.roomMembers ? imageAudienceNotes(speakersOf(workflow.stored.draft, workflow.roomMembers).map(member => ({
      name: member.displayName,
      support: member.providerId || member.builtInDemo ? memberImageSupport(member, providersState.providers, providersState.readiness.rows) : undefined,
    }))) : []}
    settings={{
      outputLimitText: prefs.outputLimitText, setOutputLimitText: prefs.setOutputLimitText, outputLimitValid: prefs.outputTokenLimit !== undefined,
      stepMode: prefs.stepMode, setStepMode: prefs.setStepMode, workflowLabel: workflow.workflowLabel,
      onOpenWorkflow: roomId && snapshot ? () => workflow.setWorkflowOpen(true) : undefined,
      reasoning: { value: prefs.reasoningEffort, onChange: prefs.setReasoningEffort, targets: workflow.taskReasoningTargets, readinessKnown: providersState.readinessKnown },
      blind: { value: prefs.blindMode, onChange: prefs.setBlindMode },
    }} />;

  const composer = (() => {
    if (nav.page !== 'discussion') return null;
    // An archived project or discussion is read-only in Main; say so here instead of offering a box that would be refused.
    if (snapshot && workflow.room?.archivedAt && !live.runActive) return <div className="composer-archived" role="note">
      <span>{workflow.standalone ? '这场讨论已归档，只能查看。恢复后可以接着聊。' : `项目「${workflow.room.name}」已归档，里面的讨论只能查看。`}</span>
      <Button size="sm" icon={ArchiveRestore} onClick={() => roomNav.archiveDiscussion(workflow.room!.id, false)}>{workflow.standalone ? '恢复这场讨论' : '恢复项目'}</Button></div>;
    const forkComposerNotice = snapshot && (actions.forkError?.runId === snapshot.runId || actions.forkNotice?.runId === snapshot.runId) ? (
      <div className="composer-alerts">
        {actions.forkError?.runId === snapshot.runId && <p role="alert" className="field-error">{actions.forkError.text}</p>}
        {actions.forkNotice?.runId === snapshot.runId && <p role="status" className="ok-text">{actions.forkNotice.text}</p>}
      </div>
    ) : undefined;
    if (snapshot && interjectionBoxFor(snapshot, live.runActive)) return <HostComposer key={snapshot.runId} snapshot={snapshot} commands={artifacts.hostCommands} controls={controls}
      instructionsWritable={snapshot.status !== 'idle' && snapshot.status !== 'cancelling'} notices={<>{syncNotices}{live.otherLive && !live.runActive ? taskNotices : undefined}{forkComposerNotice}</>}
      continueApi={api.run} onContinued={synchronizeHost} attachmentApi={api.attachment} onPreviewDocument={roomAttachments.setPreviewDoc}
      imageSupport={member => memberImageSupport(member, providersState.providers, providersState.readiness.rows)}
      reasoningTargets={live.hostReasoningTargets} readinessKnown={providersState.readinessKnown} focusNonce={actions.hostFocusNonce}
      blind={{ value: prefs.blindMode, onChange: prefs.setBlindMode }}
      externalPrefill={actions.hostPrefill?.runId === snapshot.runId ? { text: actions.hostPrefill.text, nonce: actions.hostPrefill.nonce } : undefined}
      externalMention={actions.hostMention?.runId === snapshot.runId ? { name: actions.hostMention.name, nonce: actions.hostMention.nonce } : undefined}
      panelOpen={shell.panelOpen} onTogglePanel={shell.panelAvailable ? shell.togglePanel : undefined}
      settledSlot={!snapshot.groupChat ? <Button className="slot" icon={Plus} disabled={!bootReady} title={workflow.standalone ? '用同一批成员再开一场讨论' : '在这个项目里再开一场讨论'}
        onClick={() => { if (workflow.standalone) void roomNav.newStandalone(snapshot.roomId); else roomNav.newDiscussion(snapshot.roomId); }}>新讨论</Button> : undefined} />;
    return renderTaskComposer(false);
  })();

  const heroSpeakers = workflow.roomMembers ? speakersOf(workflow.stored.draft, workflow.roomMembers) : [];
  const discussionBody = (() => {
    if (snapshot) return <DiscussionTimeline snapshot={snapshot} commands={artifacts.hostCommands} providers={providersState.providerNames} summaries={artifacts.summaryCommands}
      onRegenerateSummary={summaryId => void artifacts.summarizeNow(summaryId)} onChooseSummary={artifacts.openSummary} reveal={artifacts.reveal}
      onRetryTurn={snapshot.groupChat ? retryChatTurn : undefined} onPreviewDocument={roomAttachments.setPreviewDoc}
      onForkMessage={api.run.fork && !workflow.room?.archivedAt ? (messageId, messageNumber) => void actions.forkFromMessage(messageId, messageNumber) : undefined}
      forkingMessageId={actions.forkingMessageId}
      onAnalyzeBlindBatch={api.run.analyzeBlindBatch && !workflow.room?.archivedAt ? batchId => void actions.analyzeBlindBatch(batchId) : undefined}
      analyzingBatchId={actions.analyzingBatchId} onPrefillChallenge={!workflow.room?.archivedAt ? actions.prefillBlindChallenge : undefined}
      onInspectAttempt={api.run.inspectAttempt ? target => void actions.inspectAttempt(target) : undefined}
      inspectingRequestId={actions.inspectLoading ? actions.inspectedAttemptTarget?.requestId : undefined}
      header={<><MemoryUsage api={api.memory} roomId={snapshot.roomId} roomKind={workflow.room?.kind === 'project' ? 'project' : 'standalone'} />
        {snapshot.groupChat ? <><div className="sys-line">{groupChatMode.label}{workflow.runMembers?.length ? ` · ${workflow.runMembers.join('、')}` : ''}</div>
          <article className="msg is-host" aria-label="主持人的第一条消息"><MessageImages images={snapshot.taskAttachments} /><MessageDocuments documents={snapshot.taskDocuments} align="right" onPreview={roomAttachments.setPreviewDoc} /><div className="bubble">{snapshot.execution?.task}</div></article></>
          : <><div className="goal-card"><div className="label">讨论目标</div><p>{snapshot.execution?.task?.trim() || '历史任务（目标未记录）'}</p><MessageImages images={snapshot.taskAttachments} /><MessageDocuments documents={snapshot.taskDocuments} onPreview={roomAttachments.setPreviewDoc} /></div>
          <div className="sys-line">{snapshot.workflow ? workflowTemplateLabels[snapshot.workflow.templateId] : '按顺序轮流发言'}{workflow.runMembers?.length ? ` · ${workflow.runMembers.join(' → ')}` : ''}</div></>}</>}
      footer={<RunNotices snapshot={snapshot} error={error} syncFailed={syncStatus === 'error'} onRetrySync={synchronizeHost}
        retry={{ enabled: retryEnabled, run: () => void session.repeat('retryTurn') }} resume={{ enabled: continueEnabled, run: () => void session.repeat('continueMessage') }}
        carryOn={{ enabled: resumeEnabled, run: () => void session.control('resumeRun') }}
        recover={{ inspect: { enabled: inspectEnabled, run: () => void session.recover('inspect') }, resume: { enabled: recoverEnabled, run: () => void session.recover('resume') }, discard: { enabled: inspectEnabled, run: () => void session.recover('discard') } }}
        onSummarize={() => void artifacts.summarizeNow()} summaryOpen={artifacts.summaryTarget !== undefined} />} />;
    if (runId) return <div className="discussion-empty"><div className="empty-room">
      {syncStatus === 'error' ? <RunNotices snapshot={undefined} error={error} syncFailed onRetrySync={synchronizeHost}
        retry={{ enabled: false, run: () => {} }} resume={{ enabled: false, run: () => {} }} recover={{ inspect: { enabled: false, run: () => {} }, resume: { enabled: false, run: () => {} }, discard: { enabled: false, run: () => {} } }}
        onSummarize={() => {}} summaryOpen={false} /> : <p role="status">正在读取这场讨论…</p>}</div></div>;
    if (!roomId) return <div className="discussion-empty"><div className="empty-room">
      {roomNav.landingFailed ? <><h2>没能准备好新讨论</h2><p role="alert">常用阵容没有读出来，或者数据库暂时写不进去。已有的项目和讨论不受影响，可以从左侧打开。</p>
        <Button variant="primary" icon={Plus} disabled={!bootReady} onClick={() => void roomNav.newStandalone()}>再试一次</Button></>
        : <p role="status">正在准备新讨论…</p>}</div></div>;
    return <div className="discussion-empty is-new"><div className="empty-room">
      {heroSpeakers.length > 0 && <div className="hero-roundtable" aria-label="圆桌成员">
        <div className="hero-roundtable-seats">{heroSpeakers.map((member, index) => {
          const seatRole = member.roleTemplateId.trim() ? roleShown(member) : '成员';
          return <Tooltip key={member.id} content={formatHeroOrbTip(member, providersState.providers)} side="top">
            <button type="button" className="hero-seat"
              aria-label={seatRole ? `${member.displayName}（${seatRole}，查看阵容）` : `${member.displayName}（查看阵容）`}
              onClick={() => nav.setSetupExpandNonce(n => n + 1)}>
              <MemberOrb name={member.displayName} size="lg" interactive index={index} /><span className="hero-seat-name">{member.displayName}</span>
            </button>
          </Tooltip>;
        })}</div>
        <span className="hero-roundtable-sep" aria-hidden="true" />
        <Tooltip content="配置圆桌阵容与讨论方式" side="top">
          <button type="button" className="hero-config-btn" aria-label="配置圆桌阵容与讨论方式"
            onClick={() => nav.setSetupExpandNonce(n => n + 1)}>
            <SlidersHorizontal aria-hidden size={13} strokeWidth={1.75} />
            <span>阵容</span>
            <ChevronDown aria-hidden size={12} strokeWidth={1.75} />
          </button>
        </Tooltip>
      </div>}
      <div className="empty-head"><h2>{workflow.chatting ? '想和大家聊点什么？' : '这场讨论要解决什么？'}</h2>
        <p className="empty-sub"><span>{formatHeroSub(workflow.roomMembers, heroSpeakers, workflow.room, workflow.workflowLabel)}</span></p></div>
      {centeredNewDiscussion && renderTaskComposer(true)}
      {centeredNewDiscussion && <ScenarioPresetsBar activePresetId={workflow.activeScenarioForRoom?.presetId} standalone={Boolean(workflow.standalone)}
        busy={roomNav.scenarioBusy} disabled={pending?.command === 'start' || workflow.startChecking} error={roomNav.scenarioError}
        onSelect={preset => void roomNav.applyScenarioPreset(preset)} onRestoreLineup={workflow.standalone ? () => void roomNav.restoreUsualLineup() : undefined}
        onSwitchToStandalone={!workflow.standalone ? preset => void roomNav.applyScenarioPreset(preset, true) : undefined}
        onClearNotice={!workflow.standalone ? () => workflow.setActiveScenario(undefined) : undefined} />}
      {roomNav.recentTasks.length > 0 && <div className="suggest" aria-label="最近的讨论目标">{roomNav.recentTasks.map(task => <button key={task} type="button" title={`填入：${task}`} onClick={() => session.store.getState().setDraft(task)}>{task}</button>)}</div>}
      {workflow.roomMembers && <NewDiscussionSetup api={api.rooms} roomId={roomId} members={workflow.roomMembers} draft={workflow.stored.draft} mode={workflow.roomMode}
        providers={providersState.providers} readiness={providersState.readiness.rows} readOnly={Boolean(workflow.room?.archivedAt)}
        reload={workflow.reloadRoomMembers} onDraft={workflow.saveWorkflow} onCustomFlow={() => workflow.setWorkflowOpen(true)} onOpenSettings={() => nav.openSettings()}
        onConnectMore={() => { nav.setConnectKeepsRoom(true); nav.setConnectOpen(true); }} onShown={() => refreshStaleModels(providersState.settingsApi, providersState.providers)}
        standalone={workflow.standalone} onOpenLineup={() => nav.openSettings('lineup')}
        onRefreshModels={providersState.settingsApi.refreshModels ? providersState.refreshMemberModels : undefined}
        activeScenarioTitle={workflow.standalone && workflow.activeScenarioPreset ? workflow.activeScenarioPreset.title : undefined}
        expandRequestNonce={nav.setupExpandNonce} projectArtifacts={workflow.room?.kind === 'project' ? artifacts.projectArtifactDirectory.artifacts : undefined}
        selectedArtifactVersionIds={roomAttachments.selectedArtifactVersionIds} onArtifactSelectionChange={roomAttachments.setSelectedArtifactVersionIds} />}
    </div></div>;
  })();

  const pageTopbar = (name: Exclude<Page, 'discussion'>) => <Topbar title={pageTitles[name]} onMenu={nav.layout === 'narrow' ? () => nav.setNavOpen(true) : undefined}
    onExpandSidebar={nav.layout !== 'narrow' && shell.sidebarCollapsed ? () => shell.collapseSidebar(false) : undefined} />;
  const pageBody: Record<Exclude<Page, 'discussion'>, () => ReactNode> = {
    rooms: () => workflow.room ? <RoomPage key={workflow.room.id} onEditMember={() => refreshStaleModels(providersState.settingsApi, providersState.providers)}
      api={api.rooms} memory={api.memory} room={workflow.room} providers={providersState.providers} readiness={providersState.readiness.rows} runs={directory.runs}
      attachment={api.attachment}
      onProjectDocumentsChanged={() => { roomAttachments.bumpProjectDocsVersion(); roomAttachments.clearProjectDocSelection(workflow.room!.id); }}
      onPreviewDocument={roomAttachments.setPreviewDoc}
      projectArtifacts={artifacts.projectArtifactDirectory.artifacts} projectArtifactsLoading={artifacts.projectArtifactDirectory.loading}
      projectArtifactsFailed={artifacts.projectArtifactDirectory.failed} onReloadProjectArtifacts={() => void artifacts.projectArtifactDirectory.reload()}
      onOpenArtifact={artifact => { nav.setPage('discussion'); artifacts.setProjectReaderTarget(artifact); void session.selectRun(artifact.runId); }}
      mode={{ value: workflow.roomMode, detail: workflow.modeDetail, onPick: workflow.pickMode, onCustomize: () => workflow.setWorkflowOpen(true) }}
      onRefreshModels={providersState.settingsApi.refreshModels ? providersState.refreshMemberModels : undefined}
      onNewDiscussion={() => roomNav.newDiscussion(workflow.room!.id)} onOpenRun={artifacts.selectRun} onOpenSettings={() => nav.openSettings()}
      onChanged={() => { void directory.reload(); workflow.bumpWorkflowVersion(); }}
      onDeleted={() => { writeRoomWorkflow(workflow.room!.id, null); nav.setPage('discussion'); void directory.reload().then(() => session.selectRoom(undefined)); }} />
      : <p role="status" className="page-inner muted">{directory.rooms ? '这个项目已经不存在。' : '正在读取…'}</p>,
    usage: () => <UsagePage api={api} onOpenRun={artifacts.selectRun} />,
  };

  const sidebar = (drawer: boolean) => <Sidebar rooms={directory.rooms} archived={directory.archived} counts={directory.counts}
    runs={workflow.room?.kind === 'project' ? directory.runs : []} failed={directory.failed} runsFailed={directory.runsFailed} onRetry={() => void directory.reload()}
    recent={directory.recent} archivedRecent={directory.archivedRecent} recentFailed={directory.recentFailed}
    onArchiveDiscussion={roomNav.archiveDiscussion} onNewInRoom={id => roomNav.newDiscussion(id)}
    roomId={roomId} composing={workflow.standalone && !snapshot && !runId} runId={snapshot?.runId ?? runId} page={nav.page} settingsOpen={nav.settingsOpen}
    ready={bootReady} monthTokens={live.monthTokens}
    noRealProvider={providersState.providerLoadState === 'ready' && !providersState.providers.some(provider => provider.kind !== 'mock' && provider.kind !== null && provider.enabled)}
    onOpenRoom={roomNav.openRoom} onSelectRun={artifacts.selectRun} onNewDiscussion={() => { nav.setNavOpen(false); void roomNav.newStandalone(); }}
    onNewRoom={() => { nav.setNavOpen(false); nav.setRoomDialog(true); }} onOpenPalette={() => { nav.setNavOpen(false); nav.setPaletteOpen(true); }}
    onOpenUsage={() => { nav.setPage('usage'); nav.setSettingsOpen(false); nav.setNavOpen(false); }} onOpenSettings={() => nav.openSettings()}
    onHome={nav.goDiscussion} onCollapse={drawer ? undefined : () => shell.collapseSidebar(true)} onClose={drawer ? () => nav.setNavOpen(false) : undefined} />;

  const panel = <RunPanel snapshot={snapshot} commands={artifacts.hostCommands} providers={providersState.providerNames} tab={shell.panelTab} onTab={shell.setPanelTab}
    onClose={shell.closePanel} onSummarize={() => void artifacts.summarizeNow()} onChooseSummary={() => artifacts.openSummary()}
    onOpenWorkflow={roomId && !snapshot?.groupChat ? () => { nav.setPanelDrawer(false); workflow.setWorkflowOpen(true); } : undefined}
    onPreviewDocument={roomAttachments.setPreviewDoc}
    syncLabel={syncStatus === 'ready' ? '主进程快照 · 已同步' : syncStatus === 'syncing' ? '正在同步' : syncStatus === 'error' ? '同步失败' : '未同步'}
    artifactCount={artifacts.artifactCommands.artifacts?.length}
    artifacts={snapshot && artifacts.artifactCommands.available ? <ArtifactsPanel snapshot={snapshot} commands={artifacts.artifactCommands}
      onGenerate={kind => void artifacts.generateNow(kind)}
      onChoose={kind => { nav.setPanelDrawer(false); artifacts.setGenerateTarget({ kind }); }}
      onOpen={artifactId => { nav.setPanelDrawer(false); artifacts.setReaderExpanded(false); artifacts.setReaderTarget({ artifactId }); }} /> : undefined} />;

  const artifactNode = nav.page === 'discussion' && snapshot && artifacts.readerArtifact
    ? <ArtifactReader key={artifacts.readerArtifact.artifactId} snapshot={snapshot} artifact={artifacts.readerArtifact}
      commands={artifacts.artifactCommands} host={artifacts.hostCommands} initialVersionId={artifacts.readerTarget?.versionId}
      presentation={artifacts.canSplitArtifact ? 'pane' : 'modal'} expanded={artifacts.readerExpanded}
      onToggleExpand={nav.layout !== 'narrow' ? () => artifacts.setReaderExpanded(value => !value) : undefined}
      onClose={artifacts.closeReader} onReveal={artifacts.revealNumber}
      onRegenerate={() => void artifacts.generateNow(artifacts.readerArtifact!.kind, artifacts.readerArtifact!.artifactId)}
      onChoose={() => artifacts.setGenerateTarget({ kind: artifacts.readerArtifact!.kind, artifactId: artifacts.readerArtifact!.artifactId })} />
    : null;

  const inspectorOpen = Boolean(actions.inspectedAttemptTarget);
  return <MotionConfig reducedMotion="user"><div className="app app-shell" data-layout={nav.layout} data-sidebar={shell.sidebarInline ? 'open' : 'collapsed'}>
    {shell.sidebarInline && <div className="app-side" inert={shell.anyOverlay || inspectorOpen || undefined}>{sidebar(false)}</div>}
    <main className="app-main" inert={shell.anyOverlay || nav.settingsOpen || inspectorOpen || undefined}>
      {firstUse ? <>
        {nav.layout === 'narrow' && <Topbar title="AI 圆桌" onMenu={() => nav.setNavOpen(true)} />}
        <Welcome onConnect={() => nav.setConnectOpen(true)} onDemo={() => void providersState.tryDemo(roomNav.newDiscussion)} demoBusy={providersState.demo.busy} demoError={providersState.demo.error} />
      </> : nav.page === 'discussion' ? <>
        <Topbar title={snapshot ? title : roomId ? '新讨论' : 'AI 圆桌'} titleTooltip={actions.titleTooltip} status={statusPill ?? (workflow.roomName ? <span>{workflow.roomName}</span> : undefined)}
          detail={live.statusDetail || (!snapshot && workflow.enabledMembers ? `${workflow.roomName ? '· ' : ''}${workflow.enabledMembers.length} 位成员` : undefined)}
          actions={actions.canExportCurrentRun && snapshot ? <ExportDiscussionMenu key={snapshot.runId} runId={snapshot.runId} hasReasoning={actions.hasExportReasoning}
            effectiveArtifactCount={actions.effectiveArtifactCount} exportMarkdown={api.run.exportMarkdown!} externalNotice={actions.exportNotice} /> : undefined}
          seats={actions.discussionSeats} onPickSeat={actions.pickDiscussionSeat}
          panel={shell.panelAvailable ? { open: shell.panelOpen, onToggle: shell.togglePanel, controls: 'run-panel' } : undefined}
          onRename={actions.canRenameCurrentRun ? actions.renameCurrentRun : undefined} renameKey={snapshot?.runId}
          onMenu={shell.sidebarAsDrawer ? () => nav.setNavOpen(true) : undefined}
          onExpandSidebar={!shell.sidebarAsDrawer && shell.sidebarCollapsed ? () => shell.collapseSidebar(false) : undefined} />
        {snapshot?.forkedFrom && (
          <div className="fork-banner" role="region" aria-label="分支来源">
            <GitBranch aria-hidden size={13} />
            <span className="fork-banner-text"><span>分支自</span>
              <span className="fork-banner-origin" title={snapshot.forkedFrom.title ?? '原讨论'}>「{snapshot.forkedFrom.title ?? '原讨论'}」</span>
              <span>第 #{snapshot.forkedFrom.messageNumber} 条</span></span>
            <button type="button" className="fork-banner-btn" onClick={() => actions.jumpToForkOrigin(snapshot.forkedFrom!)}>回到原讨论</button>
          </div>
        )}
        {discussionBody}
        {!centeredNewDiscussion && composer}
      </> : nav.page === 'rooms' ? <>
        <Topbar title={workflow.room?.name ?? '项目'} detail={workflow.room ? `项目 · ${directory.counts.get(workflow.room.id) ?? 0} 位成员参与讨论 · ${directory.runs.length} 场讨论` : undefined}
          members={nav.layout === 'narrow' ? undefined : workflow.modeMembers.filter(member => member.enabled).map(member => member.name)}
          onMenu={nav.layout === 'narrow' ? () => nav.setNavOpen(true) : undefined}
          onExpandSidebar={nav.layout !== 'narrow' && shell.sidebarCollapsed ? () => shell.collapseSidebar(false) : undefined} />
        {pageBody.rooms()}
      </> : <>{(nav.layout === 'narrow' || shell.sidebarCollapsed) && pageTopbar(nav.page)}{pageBody[nav.page]()}</>}
      <SpringPresence>
        {shell.panelOpen && (
          <motion.div ref={shell.panelPopoverRef} className="app-context run-panel-popover" id="run-panel" role="dialog" aria-modal="false" aria-label="本场信息" tabIndex={-1}
            initial={isJsdomEnv ? false : { opacity: 0, scale: 0.96, y: -6 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={isJsdomEnv ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -4, transition: { duration: 0.12, ease: EASE_EMIL } }}
            transition={SPRING_POP}
            onKeyDown={event => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { event.stopPropagation(); shell.closePanel(); } }}>
            {panel}
          </motion.div>
        )}
      </SpringPresence>
    </main>
    <Drawer side="left" label="应用导航" open={nav.navOpen && shell.sidebarAsDrawer} onClose={() => nav.setNavOpen(false)}>{sidebar(true)}</Drawer>
    {workflow.workflowOpen && roomId && <WorkflowDialog key={`${roomId}:${workflow.workflowVersion}`} roomName={workflow.roomName ?? '这里'}
      members={workflow.modeMembers} initial={workflow.stored.draft} onCheck={workflow.checkWorkflow}
      onSave={value => workflow.saveWorkflow(value)} onClose={() => workflow.setWorkflowOpen(false)} />}
    {nav.connectOpen && <ConnectWizard api={providersState.settingsApi} providers={providersState.providers}
      onClose={() => { nav.setConnectOpen(false); nav.setConnectKeepsRoom(false); void providersState.reloadProviders(); void providersState.readiness.reload(); }}
      {...(nav.connectKeepsRoom ? {} : { onConnected: providersState.createFirstRoom, onStart: (made: string | undefined) => { const target = made ?? roomId; if (target) roomNav.newDiscussion(target); } })} />}
    {nav.roomDialog && <RoomDialog note={`项目里的讨论共用成员、项目说明和默认讨论方式。新项目会带好三位成员：${starterNames}，都可以再改。`}
      onClose={() => nav.setRoomDialog(false)} onSave={roomNav.createRoomFromDialog} />}
    {artifactNode && <div className={artifacts.canSplitArtifact ? 'app-artifact' : 'app-artifact-modal'} inert={(artifacts.canSplitArtifact && (shell.anyOverlay || nav.settingsOpen || inspectorOpen)) ? true : undefined}>{artifactNode}</div>}
    {snapshot && artifacts.generateTarget && <GenerateDialog key={`${artifacts.generateTarget.kind}:${artifacts.generateTarget.artifactId ?? 'new'}`} snapshot={snapshot}
      kind={artifacts.generateTarget.kind} artifactId={artifacts.generateTarget.artifactId} commands={artifacts.artifactCommands}
      onClose={() => artifacts.setGenerateTarget(undefined)}
      onStarted={result => { artifacts.setGenerateTarget(undefined); nav.setPanelDrawer(false); artifacts.setReaderTarget({ artifactId: result.artifactId, versionId: result.versionId }); }} />}
    {snapshot && artifacts.summaryTarget && <SummaryDialog key={artifacts.summaryTarget.summaryId ?? 'new'} snapshot={snapshot}
      summaries={artifacts.summaryCommands} summaryId={artifacts.summaryTarget.summaryId} onClose={() => artifacts.setSummaryTarget(undefined)} />}
    {roomAttachments.previewDoc && <DocumentPreviewModal document={roomAttachments.previewDoc} api={api.attachment} onClose={() => roomAttachments.setPreviewDoc(undefined)} />}
    <SettingsModal open={nav.settingsOpen} onClose={() => nav.setSettingsOpen(false)} api={providersState.settingsApi} memory={api.memory}
      providers={providersState.providers} providerLoadState={providersState.providerLoadState}
      onProvidersChanged={() => { void providersState.reloadProviders(); void providersState.readiness.reload(); }}
      theme={prefs.theme} setTheme={prefs.setTheme} accent={prefs.accent} setAccent={prefs.setAccent} surface={prefs.surface} setSurface={prefs.setSurface}
      section={nav.settingsSection} onSection={nav.setSettingsSection} onConnected={providersState.createFirstRoom} rooms={api.rooms}
      notifyOnComplete={prefs.notifyOnComplete} onNotifyOnCompleteChange={prefs.setNotifyOnComplete}
      outputLimit={{ value: prefs.outputLimitText, valid: prefs.outputTokenLimit !== undefined, onChange: prefs.setOutputLimitText, onReset: () => prefs.setOutputLimitText(String(DEFAULT_OUTPUT_TOKEN_LIMIT)) }}
      onStart={made => { nav.setSettingsOpen(false); const target = made ?? roomId; if (target) roomNav.newDiscussion(target); else nav.goDiscussion(); }} />
    <CommandPalette open={nav.paletteOpen} onClose={() => nav.setPaletteOpen(false)} recent={directory.recent ?? []}
      projectRuns={workflow.room?.kind === 'project' ? directory.runs : []} currentProject={workflow.room?.kind === 'project' ? workflow.room : undefined}
      currentSnapshot={snapshot} rooms={directory.rooms ?? []} counts={directory.counts} theme={prefs.theme}
      sidebarCollapsed={shell.sidebarAsDrawer ? !nav.navOpen : shell.sidebarCollapsed} panelAvailable={shell.panelAvailable} panelOpen={shell.panelOpen}
      onSelectRun={artifacts.selectRun} onOpenRoom={roomNav.openRoom} onNewDiscussion={() => { nav.setNavOpen(false); void roomNav.newStandalone(); }}
      onNewRoom={() => { nav.setNavOpen(false); nav.setRoomDialog(true); }} onSetTheme={prefs.setTheme} onOpenSettings={() => nav.openSettings()}
      onOpenUsage={() => { nav.setPage('usage'); nav.setSettingsOpen(false); nav.setNavOpen(false); }} onToggleSidebar={shell.toggleSidebar}
      onTogglePanel={shell.panelAvailable ? shell.togglePanel : undefined}
      onCopyMarkdown={snapshot && api.run.exportMarkdown ? () => void actions.copyCurrentMarkdown() : undefined}
      onSearch={actions.paletteSearch} onSelectSearchHit={artifacts.selectSearchHit} />
    <ContextInspectorDrawer
      open={inspectorOpen}
      target={actions.inspectedAttemptTarget}
      inspection={actions.attemptInspection}
      loading={actions.inspectLoading}
      error={actions.inspectError}
      onRetry={actions.retryInspectAttempt}
      onClose={actions.closeAttemptInspector}
    />
  </div></MotionConfig>;
}
