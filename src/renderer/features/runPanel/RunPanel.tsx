import { useState, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { networkPhaseText, upstreamText } from '../../../shared/schemas/error';
import { documentKindLabels, type DocumentAttachment } from '../../../shared/schemas/document';
import type { RunSnapshot } from '../../../shared/types/run';
import { DocumentKindIcon, DocumentPreviewModal, formatDocTokens } from '../attachments/documents';
import { Button, IconButton, MemberOrb, Pill, Tabs, Tooltip, cx } from '../../components/ui';
import { durationStopText, runStatusLabel } from '../../locales/zhCN';
import { HostTextArea } from '../host/HostTextArea';
import { canContinueRun, canDirectRun, isContinuationTurn, nextSpeaker, nextSpeakerText, overrideCandidates, planTurnCount, scheduledNext, summaryWritable, timelineSlots, usedSummary } from '../host/model';
import type { HostCommands } from '../host/useHostCommands';
import { runTokenTotals } from '../usage';
import { GROUP_CHAT_MAX_SCHEDULES, GROUP_CHAT_MAX_TURNS } from '../../../shared/schemas/groupChat';
import { workflowProgressForFeature, workflowTemplateLabels } from '../workflows/productionAdapter';
import { modelLabel, type ProviderNames } from '../timeline/model';
import { roleShown } from '../rooms/templates';
import { reasoningEffortShortLabel } from '../composer/ReasoningEffortPicker';
import './runPanel.css';

export type PanelTab = 'progress' | 'members' | 'instructions' | 'artifacts';
const clock = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const duration = (ms: number) => { const seconds = Math.round(ms / 1000); return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`; };

/** D110/D111: Turns the host inserted (named or asked to continue) are counted apart from the plan's turns. */
function insertedText(snapshot: RunSnapshot): string {
  const inserted = snapshot.turns.filter(turn => turn.overrideActionId);
  if (!inserted.length) return '';
  const continued = inserted.filter(turn => isContinuationTurn(snapshot, turn.overrideActionId)).length;
  const named = inserted.length - continued;
  return ` · 另有 ${inserted.length} 轮插入（${[named ? `点名 ${named}` : '', continued ? `继续讨论 ${continued}` : ''].filter(Boolean).join('、')}）`;
}

function ProgressTab({ snapshot, onSummarize, onChooseSummary, onOpenWorkflow, onPreviewDocument }: { snapshot: RunSnapshot; onSummarize?: () => void; onChooseSummary?: () => void; onOpenWorkflow?: () => void; onPreviewDocument?: (doc: DocumentAttachment) => void }) {
  const [internalPreview, setInternalPreview] = useState<DocumentAttachment>();
  const preview = onPreviewDocument ?? setInternalPreview;
  const projectDocs = snapshot.projectDocuments ?? [];
  const taskDocs = snapshot.taskDocuments ?? [];
  const referenceDocs = [
    ...projectDocs.map(doc => ({ doc, sourceLabel: '项目参考' })),
    ...taskDocs.map(doc => ({ doc, sourceLabel: '开场附件' })),
  ];
  const progress = workflowProgressForFeature(snapshot);
  const workflow = snapshot.workflow;
  const used = usedSummary(snapshot);
  const numbered = (timelineSlots(snapshot)?.filter(slot => slot.number !== undefined).length ?? 0);
  const writable = summaryWritable(snapshot);
  // The demo members never reach a service: what this page says about requests would be untrue for them.
  const members = snapshot.execution?.membersSnapshot ?? [];
  const demoOnly = members.length > 0 && members.every(member => member.modelId === 'mock');
  const totals = runTokenTotals(snapshot);
  const pressure = snapshot.contextPressure;
  const pressureBlock = (() => {
    if (!pressure) return null;
    const percent = Math.min(100, Math.round((pressure.usedTokens / Math.max(1, pressure.inputBudgetTokens)) * 100));
    const isOver = pressure.level === 'over' || pressure.omittedMessages > 0;
    const isNear = !isOver && (percent >= 70 || pressure.level === 'near');
    const tone = isOver ? 'over' : isNear ? 'near' : 'ok';
    return (
      <section className="ctx-sec ctx-pressure" aria-label="上下文水位">
        <h3>
          <span>上下文水位</span>
          <span className="small tabular">{percent}%</span>
        </h3>
        <div
          className={cx('pressure-track', `is-${tone}`)}
          role="progressbar"
          aria-label="上下文占用比例"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className="pressure-fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="small muted ctx-note tabular">
          已用 {pressure.usedTokens.toLocaleString('zh-CN')} / {pressure.inputBudgetTokens.toLocaleString('zh-CN')} tokens（{percent}%）
        </p>
        {pressure.summarizedMessages > 0 && (
          <p className="small muted ctx-pressure-sub">
            已由摘要压缩 {pressure.summarizedMessages} 条早期发言
          </p>
        )}
        {(isNear || isOver) && (
          <div className={cx('ctx-pressure-alert', isOver ? 'is-over' : 'is-near')} role="status">
            <p className="small">
              {isOver
                ? (pressure.omittedMessages > 0
                  ? `已有 ${pressure.omittedMessages} 条较早发言超出窗口，建议生成讨论摘要。`
                  : '上下文已超出窗口上限，建议生成讨论摘要。')
                : '上下文已较满，建议生成讨论摘要以减少后续输入消耗。'}
            </p>
            {onSummarize && (
              <Button size="sm" disabled={!writable} title={writable ? undefined : '暂停或等当前请求结束后可以生成摘要'} onClick={onSummarize}>
                生成摘要
              </Button>
            )}
          </div>
        )}
      </section>
    );
  })();
  return <>
    <section className="ctx-sec"><h3>用量</h3>
      <p className="small muted ctx-note tabular">{demoOnly ? '演示成员不联网，没有用量。' : totals.requests === 0 ? '还没有发出请求。'
        : `输入 ${totals.inputTokens.toLocaleString('zh-CN')} / 输出 ${totals.outputTokens.toLocaleString('zh-CN')} tokens · ${totals.requests} 次请求${totals.unknownRequests ? `，其中 ${totals.unknownRequests} 次没拿到完整用量` : ''}。费用由服务商收取，这里不估算。`}</p>
    </section>
    {pressureBlock}
    {referenceDocs.length > 0 && (
      <section className="ctx-sec" aria-label="本场参考文档">
        <h3>
          <span>本场参考文档</span>
          <span className="small muted">{referenceDocs.length} 份</span>
        </h3>
        <ul className="ctx-doc-list">
          {referenceDocs.map(({ doc, sourceLabel }) => (
            <li key={`${sourceLabel}:${doc.id}`}>
              <Tooltip content={`点击预览：${doc.fileName}`}>
                <button
                  type="button"
                  className="ctx-doc-item"
                  onClick={() => preview(doc)}
                >
                  <DocumentKindIcon kind={doc.kind} size={15} />
                  <span className="ctx-doc-info">
                    <b>{doc.fileName}</b>
                    <small>
                      {sourceLabel} · {documentKindLabels[doc.kind]}
                      {doc.pageCount ? ` · ${doc.pageCount} 页` : ''}
                      {` · 约 ${formatDocTokens(doc.estimatedTokens)}`}
                      {doc.truncated ? ' · 已截断' : ''}
                    </small>
                  </span>
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      </section>
    )}
    <section className="ctx-sec"><h3>讨论方式{onOpenWorkflow && <button type="button" className="link-btn" aria-label="查看讨论方式" onClick={onOpenWorkflow}>查看</button>}</h3>
      {progress && workflow ? <>
        <p className="small muted ctx-lead">{workflowTemplateLabels[workflow.templateId]} · 第 {Math.min(progress.completedTurns + (snapshot.turns.some(turn => turn.turnId === snapshot.currentTurnId && !turn.overrideActionId) ? 1 : 0), progress.totalTurns)} / {progress.totalTurns} 步 · 用时 {duration(progress.elapsedMs)}{progress.limitReason ? ` · ${progress.limitReason}` : ''}{insertedText(snapshot)}</p>
        <ol className="steps">{progress.stages.map(stage => {
          const state = stage.status === '已完成' ? 'done' : stage.status === '执行中' ? 'now' : '';
          return <li key={stage.id} className={state}><span className="mark" aria-hidden>{state === 'done' && <Check size={11} strokeWidth={3} />}</span>
            <span><span className="t">{stage.label}</span><span className="s">{stage.status} · {stage.completedTurns}/{stage.totalTurns} 回合</span></span></li>;
        })}</ol>
        <p className="small muted">下一步：{progress.nextStep}</p>
      </> : snapshot.groupChat ? (
        <dl className="ctx-kv">
          <div>
            <dt>模式</dt>
            <dd>群聊{snapshot.groupChat.round ? ` · ${snapshot.groupChat.round.turnsUsed} 条发言 · ${snapshot.groupChat.round.scheduleCalls} 次调度` : ' · 等待主持人发言'}</dd>
          </div>
          {snapshot.execution?.elapsedExecutionMs ? (
            <div>
              <dt>用时</dt>
              <dd>{duration(snapshot.execution.elapsedExecutionMs)}</dd>
            </div>
          ) : null}
        </dl>
      )
      : <p className="small muted ctx-lead">成员按顺序轮流发言 · 计划 {Math.min(planTurnCount(snapshot), snapshot.execution?.maxTurns ?? 0)} / {snapshot.execution?.maxTurns ?? '—'} 回合{insertedText(snapshot)}{snapshot.execution?.elapsedExecutionMs ? ` · 用时 ${duration(snapshot.execution.elapsedExecutionMs)}` : ''}</p>}
      {snapshot.reasoningEffort && snapshot.reasoningEffort !== 'auto' && (
        <p className="small muted ctx-effort">当前思考强度：{reasoningEffortShortLabel(snapshot.reasoningEffort)}</p>
      )}
    </section>
    {onSummarize && <section className="ctx-sec"><h3>讨论摘要</h3>
      {used && <p className="small muted">已用摘要替代第 1–{used.lastNumber} 条原文，可在此基础上续写。</p>}
      <div className="inline-fields">
        <Tooltip content={demoOnly ? '演示成员仅生成示例' : '发送 1 次请求整理上下文，不自动触发'}>
          <Button size="sm" disabled={!writable || numbered < 2} onClick={onSummarize}>生成摘要</Button>
        </Tooltip>
        {onChooseSummary && <button type="button" className="link-btn small" disabled={!writable || numbered < 2} onClick={onChooseSummary}>选择范围和成员…</button>}
      </div>
      {!writable && <p className="small muted ctx-note">暂停或等当前请求结束后可生成。</p>}
    </section>}
    {internalPreview && <DocumentPreviewModal document={internalPreview} onClose={() => setInternalPreview(undefined)} />}
  </>;
}

function MembersTab({ snapshot, commands, providers }: { snapshot: RunSnapshot; commands: HostCommands; providers?: ProviderNames }) {
  const members = snapshot.execution?.membersSnapshot ?? [];
  const candidates = new Set(overrideCandidates(snapshot).map(member => member.agentId));
  const chat = Boolean(snapshot.groupChat);
  const directable = canDirectRun(snapshot) && !chat;
  const override = snapshot.host?.override;
  const next = ['running', 'pausing', 'paused'].includes(snapshot.status) || override ? nextSpeaker(snapshot) : undefined;
  const nextText = next ? nextSpeakerText(next) : undefined;
  const speakingIds = new Set(
    snapshot.activeTurnIds?.length
      ? snapshot.activeTurnIds
          .map(turnId => snapshot.turns.find(turn => turn.turnId === turnId)?.agentId)
          .filter((id): id is string => Boolean(id))
      : [snapshot.turns.find(turn => turn.turnId === snapshot.currentTurnId)?.agentId].filter((id): id is string => Boolean(id)),
  );
  // D110: the member the schedule already has next gets no 点名 (it would only make them speak twice); its row says 下一位.
  const scheduled = scheduledNext(snapshot);
  const disabled = !commands.available || commands.pending !== undefined;
  return <section className="ctx-sec"><h3>本场成员</h3>
    <p className="small ctx-lead">{chat ? '在输入框中 @ 成员即可点名回应。' : nextText ? `下一位：${nextText.name}（${nextText.source}）${nextText.then ? ` · ${nextText.then}` : ''}`
      : canContinueRun(snapshot) ? '讨论已结束。可以在下方输入框里继续（全员依次回应，或 @ 指定成员）。' : '下一位：暂无'}</p>
    {members.map((member, index) => {
      const speaking = speakingIds.has(member.agentId);
      const state = speaking ? (chat ? '正在输入' : '正在发言') : override?.agentId === member.agentId ? '已点名' : next?.agentId === member.agentId ? '下一位' : undefined;
      const roleText = (member.roleTemplateId ?? '').trim() ? roleShown({ displayName: member.displayName, roleTemplateId: member.roleTemplateId }) : '未记录';
      return <div key={member.agentId} className="member-row"><MemberOrb name={member.displayName} size="md" speaking={speaking} index={index} />
        <div className="info"><b>{member.displayName}</b><small>{roleText ? `角色：${roleText} · ` : ''}{modelLabel(member, providers)}</small></div>
        {state && <Pill tone={state === '正在发言' || state === '正在输入' ? 'live' : 'neutral'}>{state}</Pill>}
        {directable && candidates.has(member.agentId) && override?.agentId !== member.agentId && scheduled !== member.agentId && <Button size="sm" variant="quiet" disabled={disabled} aria-label={`点名 ${member.displayName}`} title="下一回合插入一轮，不跳过原计划"
          onClick={() => void commands.send('override', { kind: 'setOverride', agentId: member.agentId }, `已点名${member.displayName}，将在下一回合发言。`)}>点名</Button>}
      </div>;
    })}
    {override && directable && <Button size="sm" disabled={disabled} onClick={() => void commands.send('cancelOverride', { kind: 'cancelOverride' }, '已取消点名，恢复按计划发言。')}>取消点名</Button>}
    {directable && <p className="small muted">按计划的下一位不用点名，直接在下方插话即可。</p>}
    <p className="small muted">开始后名单固定，后续改动仅影响新讨论。</p>
  </section>;
}

function InstructionsTab({ snapshot, commands }: { snapshot: RunSnapshot; commands: HostCommands }) {
  const [editing, setEditing] = useState<{ instructionId: string; content: string; original: string }>();
  const [instruction, setInstruction] = useState('');
  const instructions = snapshot.host?.instructions ?? [];
  const active = instructions.filter(item => item.status === 'active');
  const cleared = instructions.filter(item => item.status === 'cleared');
  const writable = snapshot.status !== 'idle' && snapshot.status !== 'cancelling';
  const disabled = !commands.available || commands.pending !== undefined;
  const save = async () => {
    if (!editing?.content.trim() || editing.content === editing.original) return;
    if (await commands.send(`instruction:${editing.instructionId}`, { kind: 'setInstruction', instructionId: editing.instructionId, content: editing.content }, '持续指令已修改，从下一个新请求起使用。')) setEditing(undefined);
  };
  const add = async () => {
    if (!instruction.trim()) return;
    if (await commands.send('instruction:new', { kind: 'setInstruction', content: instruction }, '持续指令已生效，从下一个新请求起使用。')) setInstruction('');
  };
  return <section className="ctx-sec"><h3>持续指令 <span className="small muted">每次发言都会遵守</span></h3>
    {active.length === 0 && <p className="small muted">没有生效中的持续指令。</p>}
    {active.map(item => <div key={item.instructionId} className="instr">
      {editing?.instructionId === item.instructionId ? <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <HostTextArea className="textarea" aria-label="修改持续指令" rows={3} autoFocus value={editing.content} onChange={event => setEditing({ ...editing, content: event.target.value })} onSubmit={() => void save()} />
        <div className="instr-actions"><Button size="sm" onClick={() => setEditing(undefined)}>取消</Button>
          <Button size="sm" type="submit" variant="primary" disabled={disabled || !editing.content.trim() || editing.content === editing.original}>保存修改</Button></div>
      </form> : <>
        <p>{item.content}</p>
        <small><span>第 {item.revision} 版 · 从下一次发言起生效</span><span className="grow" />
          <button type="button" className="link-btn" disabled={disabled || !writable} onClick={() => setEditing({ instructionId: item.instructionId, content: item.content, original: item.content })}>修改</button>
          <button type="button" className="link-btn is-danger" disabled={disabled || !writable} onClick={() => void commands.send(`clear:${item.instructionId}`, { kind: 'clearInstruction', instructionId: item.instructionId }, '持续指令已清除，从下一个新请求起不再使用。')}>清除</button></small>
      </>}
    </div>)}
    {cleared.length > 0 && <p className="small muted">已清除 {cleared.length} 条指令；历史版本保留在主持人记录中。</p>}
    <form className="instr-new" onSubmit={event => { event.preventDefault(); void add(); }}>
      <HostTextArea className="textarea" aria-label="新增持续指令" rows={2} value={instruction} placeholder="例如：金额精确到元并标出依据" disabled={!writable} onChange={event => setInstruction(event.target.value)} onSubmit={() => void add()} />
      <Button size="sm" type="submit" disabled={disabled || !writable || !instruction.trim()}>添加持续指令</Button>
    </form>
  </section>;
}

/** 本场信息: for looking things up; acting stays in the composer and on the messages themselves. */
export function RunPanel({ snapshot, commands, providers, tab, onTab, onClose, onSummarize, onChooseSummary, onOpenWorkflow, onPreviewDocument, syncLabel, artifacts, artifactCount }: {
  snapshot: RunSnapshot | undefined; commands: HostCommands; providers?: ProviderNames;
  tab: PanelTab; onTab: (tab: PanelTab) => void; onClose: () => void; onSummarize?: () => void; onChooseSummary?: () => void; onOpenWorkflow?: () => void;
  onPreviewDocument?: (doc: DocumentAttachment) => void; syncLabel: string;
  /** R14: the artifacts tab, assembled by the App (it owns the artifact dialogs). */ artifacts?: ReactNode; artifactCount?: number;
}) {
  const instructions = snapshot?.host?.instructions.filter(item => item.status === 'active').length ?? 0;
  const members = snapshot?.execution?.membersSnapshot?.length ?? 0;
  return <aside className="run-panel" aria-label="本场信息">
    <div className="ctx-head"><h2>本场信息</h2><IconButton icon={X} label="关闭本场信息" onClick={onClose} data-autofocus /></div>
    <Tabs idPrefix="ctx" label="本场信息" value={tab} onChange={onTab} tabs={[{ id: 'progress', label: '进度' }, { id: 'members', label: '成员', count: members },
      { id: 'instructions', label: '指令', count: instructions }, { id: 'artifacts', label: '产物', count: artifactCount }]} />
    <div className="ctx-body" id={`ctx-panel-${tab}`} role="tabpanel" aria-labelledby={`ctx-tab-${tab}`}>
      {!snapshot ? <p className="small muted">开始讨论后显示用量、进度、成员与指令。</p>
        : tab === 'progress' ? <ProgressTab snapshot={snapshot} onSummarize={onSummarize} onChooseSummary={onChooseSummary} onOpenWorkflow={onOpenWorkflow} onPreviewDocument={onPreviewDocument} />
        : tab === 'members' ? <MembersTab snapshot={snapshot} commands={commands} providers={providers} />
        : tab === 'instructions' ? <InstructionsTab snapshot={snapshot} commands={commands} />
        : artifacts ?? <p className="small muted">暂无产物功能。</p>}
    </div>
    <details className="dev-details"><summary>运行详情</summary>
      <dl><dt>运行 ID</dt><dd>{snapshot?.runId ?? '—'}</dd><dt>事件序列</dt><dd>{snapshot?.sequence ?? 0}</dd>
        <dt>回合</dt><dd>{snapshot?.turns.length ?? 0}{snapshot?.execution ? ` / ${snapshot.execution.maxTurns}` : ''}</dd>
        <dt>思考强度</dt><dd>{reasoningEffortShortLabel(snapshot?.reasoningEffort ?? 'auto')}</dd>
        <dt>运行状态</dt><dd>{snapshot ? runStatusLabel(snapshot) : '—'}</dd><dt>状态来源</dt><dd>{syncLabel}</dd>
        {snapshot?.durationStop && <><dt>停止原因</dt><dd>{durationStopText(snapshot.durationStop.limitMs)}</dd></>}
        {snapshot?.lastFailure && !snapshot.durationStop && <><dt>最近一次失败</dt><dd>{upstreamText(snapshot.lastFailure.upstream) || networkPhaseText(snapshot.lastFailure.phase) || '请求没有到达服务商，或者服务商没有说明'}</dd></>}</dl>
    </details>
  </aside>;
}
