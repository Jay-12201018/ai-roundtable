import { Logo } from '../shell/Logo';
import { MessageImages } from '../attachments/images';
import { MessageDocuments } from '../attachments/documents';
import { createContext, useContext, useEffect, useId, useState, type MouseEvent, type ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, Ellipsis, Eye, GitBranch, Info, Pencil, RefreshCw, Scissors, Sparkles, Square, TriangleAlert } from 'lucide-react';
import type { DocumentAttachment } from '../../../shared/schemas/document';
import type { RunSnapshot } from '../../../shared/types/run';
import type { MemberSnapshot } from '../../../shared/schemas/persistence';
import type { RequestUsage } from '../../../shared/schemas/usage';
import type { ReasoningEffort } from '../../../shared/schemas/provider';
import { reasoningBodyOf, serviceCatalog, type CatalogService } from '../../../shared/serviceCatalog';
import { reasoningEffortShortLabel } from '../composer/ReasoningEffortPicker';
import { Button, IconButton, MemberOrb, Note, Tag, copyText, cx } from '../../components/ui';
import { HostTextArea } from '../host/HostTextArea';
import { isContinuationTurn, originLabels, runIdle, type TimelineSlot } from '../host/model';
import { turnFailureText } from '../../subscriptions/rendererSession';
import type { HostCommands } from '../host/useHostCommands';
import { usageOfMessage } from '../usage';
import { Markdown } from './Markdown';
import { ReasoningBlock } from './ReasoningBlock';
import { usageDetail, usageLabel, memberOf, messageStatusText, modelLabel, providerLabel, slotAbilities, upstream, type ProviderNames } from './model';
import { useTimelineHold } from './hold';
import { stageOfTurn } from '../workflows/productionAdapter';
import { groupChatMessageTag } from './GroupChatPlanCard';

export type SlotProps = {
  slot: TimelineSlot; snapshot: RunSnapshot; commands: HostCommands; providers?: ProviderNames;
  coveredBy?: { firstNumber: number; lastNumber: number }; revisedAfterSummary?: boolean;
  /** D155: ask a failed group-chat reply again, in its place; absent when it cannot be asked now. */
  onRetryTurn?: (turnId: string) => void;
  /** D184: optional callback to open the shared document reader modal. */
  onPreviewDocument?: (doc: DocumentAttachment) => void;
  /** D185: fork a new discussion from any completed public message. */
  onForkMessage?: (messageId: string, messageNumber?: number) => void;
  forkingMessageId?: string;
  /** D192: inspect the exact sent context & prompt-cache hit for one persisted Attempt. */
  onInspectAttempt?: (target: { requestId: string; messageId: string; agentName?: string; modelId?: string }) => void;
  inspectingRequestId?: string;
};

export type AttemptInspectorContextValue = {
  onInspectAttempt?: SlotProps['onInspectAttempt'];
  inspectingRequestId?: string;
};

export const AttemptInspectorContext = createContext<AttemptInspectorContextValue | undefined>(undefined);

/** Version stepping shared by members, the host and summaries; looking at an older version holds the scroll. */
/** D146: a model can think for minutes before its first word; the host sees it is still waiting, for how long, and how to leave. */
export function WaitingText({ since }: { since: string | null | undefined }) {
  const [mounted] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const waited = Math.max(0, now - (since ? Date.parse(since) : mounted));
  const seconds = Math.floor(waited / 1000);
  return <>正在思考或生成，还没有输出文字… 已等待 {seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`}{seconds >= 60 ? '。有的模型会先思考几分钟；不想等可以点“停止”。' : ''}</>;
}

/** D149: how long someone in a group chat has been typing. */
export function WaitingSeconds({ since }: { since: string | null | undefined }) {
  const [mounted] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const seconds = Math.floor(Math.max(0, now - (since ? Date.parse(since) : mounted)) / 1000);
  return <>已等待 {seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`}</>;
}

/** A group-chat reply that stopped: the host's next message interrupted it, or they pressed stop. */
function chatStopText(snapshot: RunSnapshot, message: { id: string; content: string }): string {
  const at = snapshot.messages.findIndex(item => item.id === message.id);
  const interrupted = snapshot.messages.slice(at + 1).some(item => item.senderName === '主持人');
  return `${interrupted ? '被打断' : '已停止'}${message.content ? ' · 已说的保留' : '，还没说话'}`;
}

export function useVersions(slot: TimelineSlot) {
  const [viewing, setViewing] = useState<string>();
  const index = Math.max(0, slot.versions.findIndex(version => version.messageId === (viewing ?? slot.active.messageId)));
  const shown = slot.versions[index] ?? slot.active;
  useTimelineHold(!shown.active);
  return { index, shown, viewing, setViewing };
}

export function VersionSwitch({ slot, index, onView }: { slot: TimelineSlot; index: number; onView: (messageId: string) => void }) {
  if (slot.versions.length < 2) return null;
  return <span className="ver">
    <IconButton size="sm" icon={ChevronLeft} label="查看上一个版本" disabled={index === 0} onClick={() => onView(slot.versions[index - 1].messageId)} />
    <span aria-live="polite">版本 {index + 1}/{slot.versions.length}</span>
    <IconButton size="sm" icon={ChevronRight} label="查看下一个版本" disabled={index === slot.versions.length - 1} onClick={() => onView(slot.versions[index + 1].messageId)} />
  </span>;
}

export function CopyButton({ text, label = '复制' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const timer = setTimeout(() => setDone(false), 1600); return () => clearTimeout(timer); }, [done]);
  return <IconButton size="sm" icon={done ? Check : Copy} label={done ? '已复制' : label} disabled={!text} onClick={() => void copyText(text).then(setDone)} />;
}

/** Inline editor: saves a new version and keeps the original. */
export function EditForm({ label, help, initial, disabled, onSave, onCancel }: { label: string; help: string; initial: string; disabled: boolean; onSave: (text: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial);
  const id = useId();
  const changed = draft.trim().length > 0 && draft !== initial;
  return <form className="msg-edit" onSubmit={event => { event.preventDefault(); if (changed) onSave(draft); }}>
    <label htmlFor={id} className="small muted">{help}</label>
    <HostTextArea id={id} className="textarea" aria-label={label} autoFocus value={draft} rows={5} onChange={event => setDraft(event.target.value)} onSubmit={() => { if (changed) onSave(draft); }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onCancel(); } }} />
    <div className="msg-edit-actions"><span className="meta">Enter 保存 · Shift+Enter 换行 · Esc 取消</span>
      <Button onClick={onCancel}>取消</Button><Button type="submit" variant="primary" disabled={disabled || !changed}>保存为新版本</Button></div>
  </form>;
}

function catalogServiceByModel(modelId: string | null | undefined): CatalogService | undefined {
  if (!modelId || modelId === 'mock') return undefined;
  return serviceCatalog.find(service => service.models.some(model => model.id === modelId))
    ?? serviceCatalog.find(service => service.modelPattern.test(modelId));
}

/** D182: human-readable thinking effort line for 请求详情, showing the exact vendor mapping when explicit. */
export function reasoningDetailText(
  snapshot: Pick<RunSnapshot, 'reasoningEffort'>,
  member: Pick<MemberSnapshot, 'providerId' | 'modelId'> | undefined,
): string {
  const effort: ReasoningEffort = snapshot.reasoningEffort ?? 'auto';
  const label = reasoningEffortShortLabel(effort);
  if (!member?.providerId || member.modelId === 'mock') {
    return effort === 'auto'
      ? '自动（已按模型默认发送）'
      : `${label}（演示模型，已按默认示例回复）`;
  }
  if (effort === 'auto') {
    return '自动（已按模型默认发送）';
  }
  const service = catalogServiceByModel(member.modelId);
  if (!service || !member.modelId) {
    return `${label}（已按模型默认发送）`;
  }
  const resolution = reasoningBodyOf(service, member.modelId, effort);
  if (resolution.unsupported) {
    return `${label}（${service.name} 该模型不支持调节，已按模型默认发送）`;
  }
  if (resolution.effective === 'off') {
    return `${label}（${service.name} 映射为关闭思考）`;
  }
  if (resolution.body && 'reasoning_effort' in resolution.body) {
    return `${label}（${service.name} 映射为 ${resolution.effective}）`;
  }
  if (resolution.body && 'thinking_budget' in resolution.body) {
    return `${label}（${service.name} 映射为 thinking_budget=${String(resolution.body.thinking_budget)}）`;
  }
  if (resolution.body && resolution.body.enable_thinking === true) {
    return `${label}（${service.name} 映射为开启深度思考）`;
  }
  return `${label}（已按模型默认发送）`;
}

/** The token count is a button, not a hover: it opens the request details. */
export function RequestDetails({
  id,
  usage,
  lines,
  onInspect,
  inspecting,
}: {
  id: string;
  usage?: RequestUsage;
  lines: Array<[string, string]>;
  onInspect?: () => void;
  inspecting?: boolean;
}) {
  return <div id={id} className="msg-details" role="region" aria-label="请求详情">
    <dl>{lines.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}
      {usage && <div><dt>用量</dt><dd data-usage-state={usage.state}>{usageDetail(usage)}</dd></div>}</dl>
    {onInspect && (
      <div className="msg-details-actions">
        <Button
          size="sm"
          variant="quiet"
          icon={Eye}
          className="msg-inspect-btn"
          disabled={inspecting}
          aria-busy={inspecting || undefined}
          onClick={onInspect}
        >
          透视实际上下文
        </Button>
      </div>
    )}
  </div>;
}

function UsageButton({ usage, open, onToggle, controls }: { usage: RequestUsage | undefined; open: boolean; onToggle: () => void; controls: string }) {
  if (!usage) return null;
  const { text, tone } = usageLabel(usage);
  return <button type="button" className={cx('usage-tag', tone === 'warn' && 'is-warn')} aria-expanded={open} aria-controls={controls} title="查看用量和请求详情" onClick={onToggle}>{text}</button>;
}

/** One member reply: identity line, notes only when something needs the host, then a light footer. */
export function AgentMessage({ slot, snapshot, commands, providers, coveredBy, revisedAfterSummary, onRetryTurn, onForkMessage, forkingMessageId, onInspectAttempt, inspectingRequestId }: SlotProps) {
  const { index, shown, setViewing } = useVersions(slot);
  const [editing, setEditing] = useState(false);
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const inspectorCtx = useContext(AttemptInspectorContext);
  const inspectHandler = onInspectAttempt ?? inspectorCtx?.onInspectAttempt;
  const activeInspectingId = inspectingRequestId ?? inspectorCtx?.inspectingRequestId;
  const can = slotAbilities(snapshot, slot, shown);
  const member = memberOf(snapshot, can.turn?.agentId);
  const name = member?.displayName ?? shown.message.senderName;
  const disabled = !commands.available || commands.pending !== undefined;
  const usage = usageOfMessage(snapshot, shown.messageId);
  const attempt = snapshot.attempts?.find(item => item.messageId === shown.messageId);
  const attemptRequestId = shown.requestId ?? attempt?.requestId;
  // D109: a covered message revised after the summary is sent itself, so it is not shown as replaced.
  const replaced = coveredBy && !revisedAfterSummary;
  const streaming = shown.message.status === 'streaming';
  const regenerate = () => void commands.send(`regenerate:${slot.slotId}`, { kind: 'regenerateMessage', messageId: shown.messageId }, '已发送重新生成请求。');
  const save = (content: string) => void commands.send(`edit:${slot.slotId}`, { kind: 'editMessage', messageId: shown.messageId, content }, '已保存为新版本。')
    .then(ok => { if (ok) { setEditing(false); setViewing(undefined); } });
  const chat = Boolean(snapshot.groupChat);
  const chatTag = chat ? groupChatMessageTag(snapshot, can.turn?.turnId) : undefined;
  const status = messageStatusText(shown.message);
  const reasoning = shown.message.reasoning ?? '';
  const hasReasoning = reasoning.trim().length > 0;
  const hasContent = Boolean(shown.message.content);
  const attemptStartedAt = snapshot.attempts?.find(attempt => attempt.messageId === shown.messageId)?.startedAt;
  const trackSpotlight = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty('--spot-x', `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty('--spot-y', `${event.clientY - rect.top}px`);
  };
  return <article className={cx('msg', chat && 'is-chat', chat && streaming && 'is-live', replaced && 'is-covered')} data-slot={slot.slotId} aria-label={`第 ${slot.number} 条 · ${name}`} onMouseMove={trackSpotlight}>
    <div className="msg-head">
      <MemberOrb name={name} size="md" speaking={streaming} /><span className="msg-name">{name}</span><span className="msg-meta">{modelLabel(member, providers)}</span>
      {stageOfTurn(snapshot, can.turn?.turnId) && <Tag title="讨论方式里的阶段">{stageOfTurn(snapshot, can.turn?.turnId)}</Tag>}
      {chatTag && <Tag tone={chatTag.tone} title={chatTag.title}>{chatTag.label}</Tag>}
      {can.turn?.overrideActionId && (isContinuationTurn(snapshot, can.turn.overrideActionId)
        ? <Tag title="讨论结束后，主持人在这场讨论里继续；这一轮回应主持人的话">继续讨论</Tag>
        : <Tag tone="accent" title="主持人点名插入的一轮，不占用计划的回合">主持人点名</Tag>)}
      {replaced && <Tag title="原文保留；之后的请求用已确认的讨论摘要代替它">已由摘要代替</Tag>}
      {coveredBy && revisedAfterSummary && <Tag tone="accent" title="摘要生成后修改过，所以这条会照常发给之后的成员，紧跟在摘要后面">摘要后已修改 · 照常发送</Tag>}
      {slot.number !== undefined && <span className="msg-num" aria-hidden>#{slot.number}</span>}
    </div>
    {editing ? <EditForm label="修改消息内容" help="修改为新版本（原文保留；之后的发言会标出受影响）" initial={shown.message.content} disabled={disabled} onSave={save} onCancel={() => setEditing(false)} />
      : chat && shown.message.status === 'failed' && !hasContent && !hasReasoning ? null : <div className="msg-body">
        {hasReasoning && (
          <ReasoningBlock
            key={shown.messageId}
            messageId={shown.messageId}
            reasoning={reasoning}
            streaming={streaming}
            hasContent={hasContent}
            elapsed={<WaitingSeconds since={attemptStartedAt} />}
            startedAt={attemptStartedAt}
          />
        )}
        {hasContent
          // One sign that a reply is on its way, in the place where its words appear: the application's mark, turning. Before the first word it
          // says how long the wait has been; once words are arriving they speak for themselves and the mark alone follows them.
          ? <><Markdown text={shown.message.content} />{streaming && <span className="typing-mark" role="status" aria-label={chat ? `${name} 正在输入` : `${name} 正在发言`}><Logo size={16} /></span>}</>
          : streaming
            ? (hasReasoning ? null : <p className="typing-line" role="status"><Logo size={16} /><span>{chat ? <>正在输入… <WaitingSeconds since={attemptStartedAt} /></> : <WaitingText since={attemptStartedAt} />}</span></p>)
            : (hasReasoning ? null : <p className="muted small">（没有生成文字）</p>)}
      </div>}
    {can.truncated && !shown.message.content.trim() && <Note icon={Scissors}
      action={shown.active && can.regenerate ? <Button size="sm" disabled={disabled} onClick={regenerate}>重新生成</Button> : undefined}>
      <b>这位成员的输出额度在思考阶段就用完了</b>，没有写出正文。可以到“设置 › 模型服务”调高这个模型的最大输出，再重新生成。</Note>}
    {can.truncated && shown.message.content.trim() && <Note icon={Scissors}
      action={shown.active && slot.author === 'agent' ? <Button size="sm" disabled={disabled || !can.continue} title={can.continue ? undefined : '运行暂停或结束后可以续写'}
        onClick={() => void commands.send(`continue:${slot.slotId}`, { kind: 'regenerateMessage', messageId: shown.messageId, mode: 'continue' }, '已发送续写请求：会生成一个新版本，这是一次新请求。')}>续写</Button> : undefined}>
      <b>写到单次上限停下了</b>{usage?.outputTokens ? ` · ${usage.outputTokens.toLocaleString('zh-CN')} tokens` : ''}，内容可能不完整。续写会生成一个新版本，按新请求计费。{shown.active && !can.continue ? '运行暂停或结束后可以续写。' : ''}
    </Note>}
    {shown.affectedBy.length > 0 && <Note icon={TriangleAlert}
      action={can.regenerate ? <Button size="sm" disabled={disabled} onClick={regenerate}>重新生成</Button> : undefined}>
      <b>受影响</b> · 写这条时依据的{upstream(snapshot, shown.affectedBy)}已被修改、重新生成或本身受影响，内容可能过时。{can.regenerate ? '' : '运行暂停或结束后可以重新生成。'}
    </Note>}
    {can.generating && <Note tone="info" icon={Sparkles} role="status">
      <b>正在重新生成版本 {can.generating.versionNumber}</b>{can.generating.message.content ? '：' : can.generating.message.reasoning?.trim() ? ` · 正在思考（约 ${can.generating.message.reasoning.trim().length.toLocaleString('zh-CN')} 字）…` : ' · 正在思考或生成，还没有输出文字…'}{can.generating.message.content && <span className="note-stream">{can.generating.message.content}</span>}
    </Note>}
    {chat && shown.message.status === 'aborted' ? <p className="chat-stop" role="note">{chatStopText(snapshot, shown.message)}</p>
      : chat && shown.message.status === 'failed' && shown.active ? <Note tone="danger" icon={TriangleAlert} role="note"
        action={can.turn && <Button size="sm" disabled={!onRetryTurn || !runIdle(snapshot) || !['completed', 'error', 'cancelled', 'interrupted'].includes(snapshot.status)} title={runIdle(snapshot) ? undefined : '等大家说完后可以让 TA 重说'} onClick={() => onRetryTurn?.(can.turn!.turnId)}>让 TA 重说</Button>}>
        {snapshot.lastFailure && snapshot.turns.filter(turn => turn.status === 'failed').at(-1)?.turnId === can.turn?.turnId ? shown.message.content ? turnFailureText(snapshot.lastFailure) : turnFailureText(snapshot.lastFailure).replace('，部分输出已保留', '') : status}
      </Note>
      : status && !streaming && <Note tone={shown.message.status === 'failed' ? 'danger' : 'neutral'} icon={Info} role="note">{status}</Note>}
    <div className="msg-foot" role="group" aria-label={`${name} 的消息操作`}>
      {streaming ? null : <>
        <VersionSwitch slot={slot} index={index} onView={setViewing} />
        {slot.versions.length > 1 && <span>{originLabels[shown.origin]}{shown.active ? (shown.message.status === 'completed' || streaming ? '' : ' · 当前版本（未完成）') : ' · 未生效的历史版本'}</span>}
        <UsageButton usage={usage} open={details} onToggle={() => setDetails(value => !value)} controls={detailsId} />
      </>}
      <span className="grow" />
      {can.select && <Button size="sm" disabled={disabled} onClick={() => void commands.send(`select:${slot.slotId}`, { kind: 'selectVersion', messageId: shown.messageId }, '已切换当前有效版本。').then(ok => { if (ok) setViewing(undefined); })}>设为当前版本</Button>}
      {can.generating && <Button size="sm" variant="quiet" icon={Square} disabled={disabled} onClick={() => void commands.send('abort', { kind: 'abortGeneration' }, '已中止重新生成，部分输出已保留。')}>中止重新生成</Button>}
      <span className="msg-actions">
        {!streaming && <CopyButton text={shown.message.content} />}
        {onForkMessage && shown.active && shown.message.status === 'completed' && !streaming && !editing && (
          <IconButton
            size="sm"
            icon={GitBranch}
            label={forkingMessageId === shown.messageId ? '正在创建分支…' : '从此处分叉'}
            tooltip={forkingMessageId === shown.messageId ? '正在创建分支讨论…' : '从此处分叉出新讨论'}
            disabled={disabled || Boolean(forkingMessageId)}
            aria-busy={forkingMessageId === shown.messageId || undefined}
            onClick={() => onForkMessage(shown.messageId, slot.number)}
          />
        )}
        {can.edit && !editing && <IconButton size="sm" icon={Pencil} label="修改" disabled={disabled} onClick={() => setEditing(true)} />}
        {can.regenerate && shown.affectedBy.length === 0 && <IconButton size="sm" icon={RefreshCw} label="重新生成" disabled={disabled} onClick={regenerate} />}
        <IconButton size="sm" icon={Ellipsis} label="请求详情" aria-expanded={details} aria-controls={detailsId} onClick={() => setDetails(value => !value)} />
      </span>
    </div>
    {details && <RequestDetails id={detailsId} usage={usage}
      lines={[
        ['角色', member?.roleTemplateId || '未记录'],
        ['服务', providerLabel(member, providers)],
        ['模型 ID', member?.modelId ?? '未记录'],
        ['思考强度', reasoningDetailText(snapshot, member)],
      ]}
      onInspect={inspectHandler && attemptRequestId ? () => inspectHandler({
        requestId: attemptRequestId,
        messageId: shown.messageId,
        agentName: name,
        modelId: member?.modelId ?? undefined,
      }) : undefined}
      inspecting={Boolean(attemptRequestId && activeInspectingId === attemptRequestId)} />}
  </article>;
}

/** The host's own words sit on the right, so who is speaking is clear at a glance. */
export function HostMessage({ slot, snapshot, commands, coveredBy, revisedAfterSummary, onPreviewDocument, onForkMessage, forkingMessageId }: SlotProps) {
  const { index, shown, setViewing } = useVersions(slot);
  const [editing, setEditing] = useState(false);
  const can = slotAbilities(snapshot, slot, shown);
  const disabled = !commands.available || commands.pending !== undefined;
  const replaced = coveredBy && !revisedAfterSummary;
  const images = shown.message.attachments;
  const documents = shown.message.documents;
  const hasAttachments = Boolean(images?.length || documents?.length);
  const save = (content: string) => void commands.send(`edit:${slot.slotId}`, { kind: 'editMessage', messageId: shown.messageId, content }, '已保存为新版本。')
    .then(ok => { if (ok) { setEditing(false); setViewing(undefined); } });
  return <article className={cx('msg', 'is-host', snapshot.groupChat && 'is-chat', replaced && 'is-covered')} data-slot={slot.slotId} aria-label={`第 ${slot.number} 条 · 主持人`}>
    {(!snapshot.groupChat || replaced || (coveredBy && revisedAfterSummary)) && (
      <div className="host-label">
        {!snapshot.groupChat && <><span>{snapshot.continuations?.some(item => item.messageId === slot.slotId) ? '主持人 · 继续讨论' : '主持人插话'}</span><span aria-hidden>·</span><span>#{slot.number}</span></>}
        {replaced && <Tag title="原文保留；之后的请求用已确认的讨论摘要代替它">已由摘要代替</Tag>}
        {coveredBy && revisedAfterSummary && <Tag tone="accent" title="摘要生成后修改过，所以这条会照常发给之后的成员">摘要后已修改 · 照常发送</Tag>}
      </div>
    )}
    <MessageImages images={images} />
    <MessageDocuments documents={documents} align="right" onPreview={onPreviewDocument} />
    {editing ? <EditForm label="修改消息内容" help={images?.length && documents?.length ? '修改为新版本（原文、图片和文档都保留）' : documents?.length ? '修改为新版本（原文和文档都保留）' : images?.length ? '修改为新版本（原文和图片都保留）' : '修改为新版本（原文保留）'} initial={shown.message.content} disabled={disabled} onSave={save} onCancel={() => setEditing(false)} />
      : (shown.message.content.trim() || !hasAttachments) && <div className="bubble">{shown.message.content}</div>}
    {shown.affectedBy.length > 0 && <Note icon={TriangleAlert}><b>受影响</b> · 依据的{upstream(snapshot, shown.affectedBy)}已变化。</Note>}
    <div className="msg-foot" role="group" aria-label="主持人 的消息操作">
      <VersionSwitch slot={slot} index={index} onView={setViewing} />
      {slot.versions.length > 1 && <span>{originLabels[shown.origin]}{shown.active ? '' : ' · 未生效的历史版本'}</span>}
      {slot.versions.length < 2 && !snapshot.groupChat && <span>{images?.length && documents?.length ? '从下一回合起发给成员（文档与可见图片将一并发给成员）' : documents?.length ? '从下一回合起所有成员可见（含文档正文）' : images?.length ? '从下一回合起发给成员；看不了图的成员只收到一句说明' : '从下一回合起所有成员可见'}</span>}
      {can.select && <Button size="sm" disabled={disabled} onClick={() => void commands.send(`select:${slot.slotId}`, { kind: 'selectVersion', messageId: shown.messageId }, '已切换当前有效版本。').then(ok => { if (ok) setViewing(undefined); })}>设为当前版本</Button>}
      <span className="msg-actions">
        <CopyButton text={[shown.message.content.trim() ? shown.message.content : '', images?.length ? `[附图 ${images.length} 张]` : '', ...(documents?.length ? documents.map(doc => `[文档：${doc.fileName}]`) : [])].filter(Boolean).join('\n\n')} />
        {onForkMessage && shown.active && shown.message.status === 'completed' && !editing && (
          <IconButton
            size="sm"
            icon={GitBranch}
            label={forkingMessageId === shown.messageId ? '正在创建分支…' : '从此处分叉'}
            tooltip={forkingMessageId === shown.messageId ? '正在创建分支讨论…' : '从此处分叉出新讨论'}
            disabled={disabled || Boolean(forkingMessageId)}
            aria-busy={forkingMessageId === shown.messageId || undefined}
            onClick={() => onForkMessage(shown.messageId, slot.number)}
          />
        )}
        {can.edit && !editing && <IconButton size="sm" icon={Pencil} label="修改" disabled={disabled} onClick={() => setEditing(true)} />}
      </span>
    </div>
  </article>;
}

export function SlotItem(props: SlotProps): ReactNode {
  return props.slot.author === 'host' ? <HostMessage {...props} /> : <AgentMessage {...props} />;
}
