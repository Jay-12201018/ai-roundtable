import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { motion } from 'motion/react';
import { ArrowUp, AtSign, Check, ChevronDown, Clock, EyeOff, ListOrdered, Paperclip, Pause, Pin, Play, Plus, Square, StepForward, Workflow } from 'lucide-react';
import type { RunSnapshot } from '../../../shared/types/run';
import type { ReasoningEffort } from '../../../shared/schemas/provider';
import { Button, IconButton, MemberOrb, PopoverMotion, SPRING_POP, SpringPresence, Tooltip, cx, useDismiss } from '../../components/ui';
import type { RunApiContract } from '../../../shared/contracts/run';
import type { ContinueDiscussionInput } from '../../../shared/schemas/continuation';
import { canContinueRun, canDirectRun, nextSpeaker, nextSpeakerText, scheduledNext } from '../host/model';
import { parseMentions } from '../../../shared/groupChat';
import { Logo } from '../shell/Logo';
import type { HostCommands } from '../host/useHostCommands';
import { sendInterjection } from './interject';
import { chatMentionQuery, mentionedMembers, mentionOptions, mentionQuery, type MentionOption } from './mention';
import { continuationSummary, useContinuation } from './continuation';
import { AttachmentFilePicker, ImageTray, type AttachmentPickerHandle } from '../attachments/images';
import { DocumentTray } from '../attachments/documents';
import { useAttachmentInput, useDocumentDraft, type DocumentDraft, type DraftDocument } from '../attachments/useDocumentDraft';
import { useImageDraft, type DraftImage, type ImageDraft } from '../attachments/useImageDraft';
import { imageAudienceNotes } from '../attachments/support';
import type { AttachmentApiContract } from '../../../shared/contracts/app';
import type { DocumentAttachment } from '../../../shared/schemas/document';
import type { ImageSupport } from '../../../shared/serviceCatalog';
import { ReasoningEffortPicker, catalogServiceForMember, type ReasoningEffortTarget } from './ReasoningEffortPicker';
import { ContextRing } from './ContextRing';
import { DecisionMenuButton, latestRoundHasSettledBlindBatch, settledDecisionCandidates } from '../timeline';
import './composer.css';

/**
 * Which box the dock shows: live Runs, stopped ones Main can still direct and finished ones (D111: continued in
 * place) get the host box; only a new discussion (no Run selected) gets the goal box. A new discussion is always the
 * explicit 新讨论 button, never what the box does by itself.
 */
export const interjectionBoxFor = (snapshot: RunSnapshot | undefined, live: boolean) =>
  !!snapshot && (Boolean(snapshot.groupChat) || live || ['error', 'cancelled', 'interrupted'].includes(snapshot.status) && canDirectRun(snapshot) || canContinueRun(snapshot));
/** Unsent interjections are kept per discussion while the window is open. */
const interjectionDrafts = new Map<string, string>();
const interjectionImages = new Map<string, readonly DraftImage[]>();
const interjectionDocuments = new Map<string, readonly DraftDocument[]>();

const AudienceNotes = ({ notes }: { notes: readonly string[] }) => <>{notes.map(note => <p key={note} className="image-note warn-text" role="note">{note}</p>)}</>;

/** Enter while an IME composition is active only confirms the candidate (keyCode 229 covers IMEs that end first). */
export const isComposing = (event: KeyboardEvent, composing: boolean) => composing || event.nativeEvent.isComposing || event.keyCode === 229;

function useAutosize(ref: RefObject<HTMLTextAreaElement | null>, value: string, minHeight = 48) {
  useLayoutEffect(() => {
    const area = ref.current; if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(200, Math.max(minHeight, area.scrollHeight))}px`;
  }, [ref, value, minHeight]);
}

const noImages: ImageDraft = { available: false, items: [], error: '', uploading: false, attachmentIds: [], addFiles: () => {}, remove: () => {}, clear: () => {} };

const BLIND_MODE_STORAGE_KEY = 'roundtable.blindMode';

export function readRememberedBlindMode(): boolean {
  try {
    const raw = localStorage.getItem(BLIND_MODE_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function writeRememberedBlindMode(value: boolean): void {
  try {
    localStorage.setItem(BLIND_MODE_STORAGE_KEY, String(value));
  } catch {
    // Ignore storage quota / privacy mode failures; in-window state still works.
  }
}

export function BlindModeToggle({ value, onChange, disabled }: { value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const Icon = value ? EyeOff : ListOrdered;
  return (
    <Tooltip content="开放提问让成员同时独立作答（耗时降为 1×，零互相抄袭）；点名仍依次回应">
      <button
        type="button"
        className={cx('chip', 'blind-toggle', value && 'is-on')}
        aria-pressed={value}
        aria-label={value ? '并行盲答：已开启，点击切换为依次轮流' : '依次轮流：已关闭并行盲答，点击开启'}
        disabled={disabled}
        onClick={() => onChange(!value)}
      >
        <motion.span
          key={value ? 'blind' : 'seq'}
          className="chip-icon-spin"
          initial={{ scale: 0.76, rotate: -14, opacity: 0.5 }}
          animate={{ scale: 1, rotate: 0, opacity: 1 }}
          transition={SPRING_POP}
          aria-hidden
        >
          <Icon size={15} />
        </motion.span>
        <span>{value ? '并行盲答' : '依次轮流'}</span>
      </button>
    </Tooltip>
  );
}

function CircularActionButton({
  mode,
  label,
  disabled,
  shortcut,
  onClick,
}: {
  mode: 'send' | 'stop';
  label: string;
  disabled?: boolean;
  shortcut?: string;
  onClick: () => void;
}) {
  const isStop = mode === 'stop';
  const ready = !isStop && !disabled;
  return (
    <Tooltip content={label} shortcut={shortcut}>
      <motion.button
        type="button"
        className={cx('send-circle', isStop ? 'is-stop' : ready && 'is-ready')}
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        animate={{ scale: isStop ? 1 : ready ? 1 : 0.96 }}
        whileTap={!disabled ? { scale: 0.91 } : undefined}
        transition={SPRING_POP}
      >
        <motion.span
          key={isStop ? 'stop' : ready ? 'ready' : 'idle'}
          className="send-circle-glyph"
          initial={isStop ? { rotate: -45, scale: 0.72, opacity: 0.65 } : ready ? { scale: 0.82 } : false}
          animate={{ rotate: 0, scale: 1, opacity: 1 }}
          transition={SPRING_POP}
          aria-hidden
        >
          {isStop ? <Square size={12} fill="currentColor" strokeWidth={0} /> : <ArrowUp size={17} strokeWidth={2.2} />}
        </motion.span>
      </motion.button>
    </Tooltip>
  );
}

/** Appends @MemberName safely to existing composer text without duplicating trailing mentions or spaces. */
function appendSeatMention(current: string, name: string): string {
  const token = `@${name} `;
  if (!current.trim()) return token;
  if (current.endsWith(token)) return current;
  if (current.endsWith(`@${name}`)) return `${current} `;
  const needsSpace = !/\s$/u.test(current);
  return `${current}${needsSpace ? ' ' : ''}${token}`;
}

export type TaskSettings = {
  outputLimitText: string; setOutputLimitText: (value: string) => void; outputLimitValid: boolean;
  stepMode: boolean; setStepMode: (value: boolean) => void;
  workflowLabel: string; onOpenWorkflow?: () => void;
  reasoning?: {
    value: ReasoningEffort;
    onChange: (value: ReasoningEffort) => void;
    targets?: readonly ReasoningEffortTarget[];
    readinessKnown?: boolean;
  };
  blind?: {
    value: boolean;
    onChange: (value: boolean) => void;
  };
};

/** 未开始: a multi-line goal, the discussion settings as chips, and 开始讨论 in the slot 暂停 will take (D098). */
export function TaskComposer({ draft, setDraft, canStart, starting, onStart, settings, notices, hint: _hint, label = '讨论目标', placeholder, images, documents, imageNotes = [], projectDocs, onPreviewDocument, attachmentApi, chat, centered = false, focusNonce = 0 }: {
  draft: string; setDraft: (value: string) => void; canStart: boolean; starting: boolean; onStart: () => void; settings: TaskSettings;
  notices?: ReactNode; hint?: ReactNode; label?: string; placeholder?: string;
  /** D147: images going with the goal, and who will not see them. */
  images?: ImageDraft; imageNotes?: readonly string[];
  /** D184: attached document/code drafts and optional project reference doc selector strip. */
  documents?: DocumentDraft; projectDocs?: ReactNode;
  onPreviewDocument?: (doc: DocumentAttachment) => void;
  attachmentApi?: Pick<AttachmentApiContract, 'getDocumentContent'>;
  /** D149: this is the first message of a group chat: Enter sends, and `@` names people. */
  chat?: { members: ReadonlyArray<{ agentId: string; name: string }> };
  /** Renders the hero composer centered on the new-discussion canvas rather than pinned at the bottom dock. */
  centered?: boolean;
  /** Incremented by scenario preset selection to gently focus the composer without clearing typed text. */
  focusNonce?: number;
}) {
  const attachInput = useAttachmentInput(images ?? noImages, documents);
  const startable = canStart && !images?.uploading && !documents?.uploading;
  const hasImageItems = (images?.items.length ?? 0) > 0;
  const hasDocItems = (documents?.items.length ?? 0) > 0;
  const area = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const chatOptions = chat?.members.map(member => ({ ...member, available: true, reason: '@ 了就会回应' })) ?? [];
  const mentions = useChatMentions(draft, setDraft, chatOptions, area, composing);
  const chatDock = useRef<HTMLDivElement>(null);
  useDismiss(mentions.menu !== undefined, mentions.close, [chatDock]);
  const [moreOpen, setMoreOpen] = useState(false);
  const popover = useRef<HTMLDivElement>(null), trigger = useRef<HTMLDivElement>(null);
  const attachPicker = useRef<AttachmentPickerHandle>(null);
  const canAttach = Boolean(images?.available || documents?.available);
  const invalid = !settings.outputLimitValid;
  const showInlineOutputLimit = !chat || invalid;
  const hasMoreControl = canAttach || showInlineOutputLimit;
  // An invalid value keeps its field open, so the reason the start button is disabled stays visible.
  const open = hasMoreControl && (moreOpen || invalid);
  const close = useCallback(() => setMoreOpen(false), []);
  useDismiss(moreOpen && !invalid, close, [popover, trigger]);
  useAutosize(area, draft, centered ? 56 : 48);
  useEffect(() => {
    if (!focusNonce) return;
    requestAnimationFrame(() => {
      const node = area.current;
      if (!node) return;
      node.focus();
      const end = node.value.length;
      node.setSelectionRange(end, end);
    });
  }, [focusNonce]);
  const [fallbackEffort, setFallbackEffort] = useState<ReasoningEffort>('auto');
  const effortValue = settings.reasoning?.value ?? fallbackEffort;
  const onEffortChange = settings.reasoning?.onChange ?? setFallbackEffort;
  const [fallbackBlind, setFallbackBlind] = useState<boolean>(() => readRememberedBlindMode());
  const blindValue = settings.blind?.value ?? fallbackBlind;
  const onBlindChange = settings.blind?.onChange ?? ((next: boolean) => {
    setFallbackBlind(next);
    writeRememberedBlindMode(next);
  });
  const panelId = useId();
  return <div className={cx('dock', centered && 'is-centered')}>
    <div className="dock-inner" ref={chatDock}>
      {notices}
      {chat && <MentionStrip text={draft} members={chat.members} />}
      <div className="composer-stage">
        <SpringPresence>
          {chat && mentions.menu && (
            <MentionMenu
              id={`${panelId}-mention`}
              options={mentions.filtered}
              query={mentions.menu.query}
              active={mentions.active}
              onPick={mentions.pick}
              onHover={mentions.setActive}
              continuing={false}
              chat
              origin={centered ? 'top' : 'bottom'}
            />
          )}
        </SpringPresence>
        <SpringPresence>
          {open && (
            <PopoverMotion
              ref={popover}
              id={panelId}
              origin={centered ? 'top' : 'bottom'}
              className="popover settings-pop"
              role="group"
              aria-label="更多设置"
            >
              {canAttach && (
                <>
                  <button
                    type="button"
                    className="pop-menu-item"
                    onClick={() => { attachPicker.current?.open(); setMoreOpen(false); }}
                  >
                    <Paperclip aria-hidden size={15} />
                    <span className="pop-menu-label">{documents?.available ? '添加图片或文档' : '添加图片'}</span>
                    <small className="pop-menu-hint">拖拽或粘贴</small>
                  </button>
                  {showInlineOutputLimit && <hr className="pop-divider" />}
                </>
              )}
              {showInlineOutputLimit && (
                <label className="field"><span>单次发言上限</span>
                  <span className="inline-field"><input className="input" style={{ width: 110 }} aria-label="单次输出上限（token）" inputMode="numeric" value={settings.outputLimitText}
                    aria-invalid={!settings.outputLimitValid} aria-describedby="output-limit-help" onChange={event => settings.setOutputLimitText(event.target.value)} /><span className="muted small">tokens</span></span>
                  {settings.outputLimitValid ? <span id="output-limit-help" className="field-help">每位成员单次最多输出 tokens（模型的思考也算在内），超限时可续写。</span>
                    : <span id="output-limit-help" className="field-error" role="alert">单次输出上限请输入 1 到 65536 之间的整数。</span>}
                </label>
              )}
            </PopoverMotion>
          )}
        </SpringPresence>
        <div className={cx('composer', attachInput.dropping && 'is-dropping')}>
          {(images || documents?.available) && <AttachmentFilePicker ref={attachPicker} draft={images ?? noImages} documentDraft={documents} />}
          {images && <ImageTray draft={images} notes={<>{!draft.trim() && hasImageItems && !hasDocItems && <p className="image-note muted" role="note">{chat ? '第一条消息要写一句文字，图片作为补充。' : '讨论目标要写一句文字，图片作为补充。'}</p>}<AudienceNotes notes={imageNotes} /></>} />}
          {documents && <DocumentTray draft={documents} api={attachmentApi} onPreview={onPreviewDocument} notes={!draft.trim() && hasDocItems ? <p className="image-note muted" role="note">{chat ? (hasImageItems ? '第一条消息要写一句文字，附件作为补充。' : '第一条消息要写一句文字，文档作为补充。') : (hasImageItems ? '讨论目标要写一句文字，附件作为补充。' : '讨论目标要写一句文字，文档作为补充。')}</p> : undefined} />}
          <div className="composer-text">
            <textarea ref={area} aria-label={chat ? '第一条消息' : label} value={draft} rows={2} placeholder={placeholder ?? (chat ? '向圆桌提问，输入 @ 点名…' : '写下讨论目标与约束…')}
              onChange={event => { setDraft(event.target.value); if (chat) mentions.sync(event.target.value, event.target.selectionStart ?? event.target.value.length); }}
              onCompositionStart={() => { composing.current = true; mentions.setComposing(true); }} onCompositionEnd={event => { composing.current = false; mentions.setComposing(false); if (chat) mentions.sync(event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length); }}
              onKeyDown={event => {
                if (chat) {
                  if (mentions.onKey(event, isComposing(event, composing.current))) return;
                  if (event.key !== 'Enter' || event.shiftKey || isComposing(event, composing.current)) return;
                  event.preventDefault(); if (startable) onStart();
                  return;
                }
                if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || isComposing(event, composing.current)) return;
                event.preventDefault(); if (startable) onStart();
              }} />
          </div>
          <div className="composer-row">
            <div className="chips" ref={trigger}>
              {hasMoreControl && (
                <IconButton
                  icon={Plus}
                  label="更多设置"
                  tooltip={showInlineOutputLimit ? '添加附件与讨论设置' : (documents?.available ? '添加图片或文档' : '添加图片')}
                  className="chip-icon composer-plus-btn"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => setMoreOpen(value => !value)}
                />
              )}
              {chat && (
                <Tooltip content="点名成员 (@)">
                  <button type="button" className="chip chip-icon" aria-label="点名" aria-expanded={mentions.menu !== undefined} onClick={() => mentions.toggle()}>
                    <AtSign aria-hidden size={15} />
                  </button>
                </Tooltip>
              )}
              {settings.onOpenWorkflow && (
                <Tooltip content="调整发言顺序与讨论阶段">
                  <button type="button" className="chip" onClick={settings.onOpenWorkflow} aria-label={`讨论方式：${settings.workflowLabel}`}>
                    <Workflow aria-hidden size={15} />{settings.workflowLabel}<ChevronDown aria-hidden size={13} />
                  </button>
                </Tooltip>
              )}
              {!chat && (
                <Tooltip content="每位成员说完一次就停下，方便你插话或点名">
                  <label className={cx('chip', 'chip-check', settings.stepMode && 'is-on')}>
                    <input type="checkbox" checked={settings.stepMode} onChange={event => settings.setStepMode(event.target.checked)} />每回合后暂停
                  </label>
                </Tooltip>
              )}
              <ReasoningEffortPicker
                value={effortValue}
                onChange={onEffortChange}
                targets={settings.reasoning?.targets}
                readinessKnown={settings.reasoning?.readinessKnown}
              />
              {chat && <BlindModeToggle value={blindValue} onChange={onBlindChange} />}
            </div>
            <div className="controls">
              {chat
                ? <CircularActionButton mode="send" label="发送" shortcut="Enter" disabled={!startable} onClick={onStart} />
                : <Button variant="primary" className="slot" disabled={!startable} onClick={onStart}>{starting ? '正在开始…' : '开始讨论'}</Button>}
            </div>
          </div>
        </div>
      </div>
      {projectDocs}
    </div>
  </div>;
}

export type RunControls = {
  status: RunSnapshot['status']; pause: { enabled: boolean; run: () => void }; resume: { enabled: boolean; run: () => void };
  step: { enabled: boolean; run: () => void }; stop: { enabled: boolean; run: () => void };
  /** A request is out; stopping may already be billed. */
  inFlight: boolean; speaker?: string;
};

/** D098: 停止 | 下一步 | 暂停/继续 — the primary slot keeps its place and width; stopping asks once, above it. */
function LiveControls({ controls }: { controls: RunControls }) {
  const [confirming, setConfirming] = useState(false);
  const stopButton = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setConfirming(false), []);
  useDismiss(confirming, close, [pop, stopButton]);
  useEffect(() => { if (!controls.stop.enabled) setConfirming(false); }, [controls.stop.enabled]);
  const { status } = controls;
  return <div className="controls" role="group" aria-label="运行控制">
    <SpringPresence>
      {confirming && controls.stop.enabled && (
        <PopoverMotion ref={pop} id="stop-confirm" origin="bottom" className="popover stop-pop" role="dialog" aria-label="确认停止运行"
          onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setConfirming(false); stopButton.current?.focus(); } }}>
          <h3>停止这次讨论？</h3>
          <p>{controls.inFlight
            ? `${controls.speaker ? `${controls.speaker}正在发言，` : ''}停止会立即中止当前回合，并结束本次运行。已生成的部分文字会保留；这次请求已经发出，服务商可能已经计入用量。`
            : '停止会结束本次运行，后续回合不再执行。已有发言都会保留。'}停止后不会自动继续。</p>
          <div className="stop-actions">
            <Button autoFocus onClick={() => { setConfirming(false); stopButton.current?.focus(); }}>不停止</Button>
            <Button variant="danger" solid onClick={() => { setConfirming(false); controls.stop.run(); }}>停止讨论</Button>
          </div>
        </PopoverMotion>
      )}
    </SpringPresence>
    <Button ref={stopButton} variant="danger" size="sm" icon={Square} disabled={!controls.stop.enabled} aria-expanded={confirming} aria-controls="stop-confirm"
      onClick={() => setConfirming(true)}>{status === 'cancelling' ? '正在停止…' : '停止'}</Button>
    <span className="controls-gap" aria-hidden />
    <Tooltip content={controls.step.enabled ? '只让下一位说一次，然后再停下' : '暂停后可以单步'}>
      <Button size="sm" icon={StepForward} disabled={!controls.step.enabled} onClick={controls.step.run}>下一步</Button>
    </Tooltip>
    {status === 'paused'
      ? <Button variant="primary" className="slot" icon={Play} disabled={!controls.resume.enabled} onClick={controls.resume.run}>继续</Button>
      : <Button variant="primary" className="slot" icon={Pause} disabled={!controls.pause.enabled} onClick={controls.pause.run}>{status === 'pausing' ? '正在暂停…' : '暂停'}</Button>}
  </div>;
}

function MentionMenu({ id, options, query, active, onPick, onHover, continuing, chat, origin = 'bottom' }: { id: string; options: MentionOption[]; query: string; active: number; onPick: (option: MentionOption) => void; onHover: (index: number) => void; continuing: boolean; chat?: boolean; origin?: 'top' | 'bottom' }) {
  return <PopoverMotion origin={origin} id={id} className="popover mention-pop" role="listbox" aria-label={chat ? '点名成员' : continuing ? '只让一位成员回应' : '点名下一位'}>
    <h4>{chat ? '点名谁来回应' : continuing ? '只让一位成员回应' : '点名下一位发言'}</h4>
    {options.length === 0 && <p className="mention-empty">没有名字以“{query}”开头的成员。</p>}
    {options.map((option, index) => <button key={option.agentId} id={`${id}-${index}`} type="button" role="option" aria-selected={index === active} aria-disabled={!option.available}
      className={cx('mention-item', index === active && 'is-active', !option.available && 'is-off')}
      onMouseDown={event => event.preventDefault()} onMouseEnter={() => onHover(index)} onClick={() => { if (option.available) onPick(option); }}>
      <MemberOrb name={option.name} size="sm" /><span className="grow">{option.name}<small>{option.reason}</small></span>{option.reason.startsWith('已点名') && <Check aria-hidden size={14} />}
    </button>)}
    <p className="pop-foot">{chat ? '被 @ 的成员一定会回应，可同时点名多位。' : continuing ? '带 @ 仅该成员回应；不带 @ 则全员依次回应。'
      : '被点名成员插入一轮发言，不跳过原计划。'}</p>
  </PopoverMotion>;
}

/** D149: `@` in a group chat. While an IME is composing, what it holds is not a name yet, so the whole list stays up instead of "no such name". */
function useChatMentions(text: string, setText: (value: string) => void, options: MentionOption[], area: RefObject<HTMLTextAreaElement | null>, composing: RefObject<boolean>) {
  const [menu, setMenu] = useState<{ start: number; query: string } | undefined>();
  const [active, setActive] = useState(0);
  const [composingNow, setComposing] = useState(false);
  const filtered = menu ? (composingNow ? options : options.filter(option => option.name.toLowerCase().startsWith(menu.query.toLowerCase()))) : [];
  const close = useCallback(() => setMenu(undefined), []);
  const sync = (value: string, caret: number) => { const found = chatMentionQuery(value, caret); setMenu(found); setActive(0); };
  const pick = (option: MentionOption) => {
    if (!menu) return;
    const caret = area.current?.selectionStart ?? text.length;
    const value = `${text.slice(0, menu.start)}@${option.name} ${text.slice(caret)}`;
    setText(value); setMenu(undefined);
    requestAnimationFrame(() => { const position = menu.start + option.name.length + 2; area.current?.focus(); area.current?.setSelectionRange(position, position); });
  };
  const toggle = () => {
    if (menu) { setMenu(undefined); return; }
    const node = area.current; const caret = node?.selectionStart ?? text.length;
    const space = caret > 0 && /[A-Za-z0-9_.-]/u.test(text[caret - 1]!) ? ' ' : '';
    const position = caret + space.length + 1;
    setText(`${text.slice(0, caret)}${space}@${text.slice(caret)}`); setMenu({ start: position - 1, query: '' }); setActive(0);
    requestAnimationFrame(() => { node?.focus(); node?.setSelectionRange(position, position); });
  };
  /** True when the key belonged to the menu. */
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>, composingKey: boolean) => {
    if (!menu || composingKey || composing.current) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (filtered.length) setActive(index => (index + (event.key === 'ArrowDown' ? 1 : filtered.length - 1)) % filtered.length);
      return true;
    }
    if (event.key === 'Escape') { event.preventDefault(); setMenu(undefined); return true; }
    // A name nobody has is not a choice: Enter sends the words as they are.
    if ((event.key === 'Enter' && !event.shiftKey || event.key === 'Tab') && filtered[active]) { event.preventDefault(); pick(filtered[active]!); return true; }
    return false;
  };
  return { menu, active, setActive, filtered, close, sync, pick, toggle, onKey, setComposing };
}

/** Says who the box will reach, before sending, by the same reading Main uses. */
function MentionStrip({ text, members }: { text: string; members: ReadonlyArray<{ agentId: string; name: string }> }) {
  const { mentions, everyone } = parseMentions(text, members.map(member => ({ agentId: member.agentId, displayName: member.name })));
  if (!mentions.length && !everyone) return null;
  return <div className="next-strip" role="status" aria-label="会回应的成员"><AtSign aria-hidden size={14} />
    <span>{mentions.length ? <>会回应：<b>{mentions.map(mention => mention.name).join('、')}</b></> : '所有人都会回应'}</span></div>;
}

/** D149: only stopping, at once and in the primary place: nothing is lost by it, and the next message simply goes on. */
function ChatControls({ controls }: { controls: RunControls }) {
  return <div className="controls" role="group" aria-label="运行控制">
    <Button variant="danger" className="slot" icon={Square} disabled={!controls.stop.enabled} onClick={controls.stop.run}>{controls.status === 'cancelling' ? '正在停止…' : '停止'}</Button>
  </div>;
}

/** The one sentence under a round the model could not read. The kind comes from the code already stored on that request. */
function readFailedNote(reason: 'timeout' | 'handshake' | 'connection' | 'refused' | 'unreadable' | undefined): string {
  const why = reason === 'timeout' ? '等了 10 秒还没有结果'
    : reason === 'handshake' ? '握手没有完成'
    : reason === 'connection' ? '网络中断了，或请求发出去之后没有回应'
    : reason === 'refused' ? '服务拒绝了这次读取'
    : reason === 'unreadable' ? '读到的内容没法用'
    : '调度用的模型暂时没有回应';
  return `这条消息没能用模型读懂（${why}），已按内置规则安排回应。`;
}

/** Who is typing and who comes next. One at a time, and nothing here is made to look slower than it is. */
export function ChatStatus({ snapshot, disabled = false, draft = '', onPrefill }: { snapshot: RunSnapshot; disabled?: boolean; draft?: string; onPrefill: (value: string) => void }) {
  const round = snapshot.groupChat?.round;
  const members = snapshot.execution?.membersSnapshot ?? [];
  const name = (agentId: string | undefined) => members.find(member => member.agentId === agentId)?.displayName ?? '成员';
  const runningBlind = snapshot.groupChat?.blindBatches?.find(batch => batch.status === 'running');
  const runningBlindNames = runningBlind && ['running', 'pausing'].includes(snapshot.status)
    ? runningBlind.turnIds
        .map(id => snapshot.turns.find(item => item.turnId === id))
        .filter((item): item is NonNullable<typeof item> => Boolean(item && item.status === 'running'))
        .map(item => name(item.agentId))
    : [];
  const turn = snapshot.turns.find(item => item.turnId === snapshot.currentTurnId);
  const queue = round?.state === 'open' ? round.queue : [];
  if (runningBlindNames.length >= 2) {
    if (!queue.length) return null;
    return <div className="next-strip chat-status" role="status" aria-label="谁在说话">
      <Clock aria-hidden size={14} />
      <span>接着：<b>{queue.map(item => name(item.agentId)).join('、')}</b></span>
    </div>;
  }
  if (!turn && !round?.scheduling && !(queue.length && ['running', 'pausing'].includes(snapshot.status))) {
    // D163: a member who says nothing looks broken unless the page says it was not their turn, and how to hear from them.
    const settledRound = round && (round.state === 'done' || round.state === 'limit') ? round : undefined;
    const quiet = settledRound && settledRound.spoke.length > 0 ? members.filter(member => !settledRound.spoke.includes(member.agentId)) : [];
    const showStatus = quiet.length > 0 || Boolean(round?.readFailed);
    // D189: settled non-blind multi-member rounds show a single centered "请某人拍板 ▾" capsule button;
    // settled blind batches already render it unified inside NextStepBar below the batch.
    const decisionCandidates = settledDecisionCandidates(snapshot);
    const showDecision = decisionCandidates.length > 0 && !latestRoundHasSettledBlindBatch(snapshot);
    if (!showStatus && !showDecision) return null;
    return <>
      {showStatus && <div className="next-strip chat-status" role="status" aria-label="这条消息由谁回应">
        <AtSign aria-hidden size={14} />
        <span>{quiet.length > 0 && <>这条由 <b>{settledRound!.spoke.map(name).join('、')}</b> 回应，{quiet.map(member => member.displayName).join('、')}没被安排发言。想听 TA 的，发 <button type="button" className="strip-pill" disabled={disabled} onClick={() => onPrefill(`@${quiet[0]!.displayName} `)}>@{quiet[0]!.displayName}</button> 就行。</>}
          {round?.readFailed && <span className="strip-note">{readFailedNote(round.readFailure)}</span>}</span>
      </div>}
      {showDecision && (
        <div className="next-strip decision-strip next-strip-decision">
          <DecisionMenuButton
            candidates={decisionCandidates}
            disabled={disabled}
            draft={draft}
            origin="bottom"
            onPick={onPrefill}
          />
        </div>
      )}
    </>;
  }
  // Whoever is typing says so in their own message, once. Here is only what the thread cannot show: who comes after them, and the moment
  // before anyone has started.
  if (turn && !queue.length) return null;
  return <div className="next-strip chat-status" role="status" aria-label="谁在说话">
    {turn ? <Clock aria-hidden size={14} /> : <span className="strip-mark"><Logo size={14} /></span>}
    <span>{turn ? <>接着：<b>{queue.map(item => name(item.agentId)).join('、')}</b></> : round?.scheduling ? '在看谁来接话…' : <><b>{name(queue[0]?.agentId)}</b> 马上接话…</>}</span>
  </div>;
}

/**
 * 运行中: the box is the interjection box. Enter sends, Shift+Enter adds a line, `@` names the next speaker (D4),
 * and 设为持续指令 turns the text into a standing instruction. The run controls sit at its right.
 */
export function HostComposer({ snapshot, commands, controls, settledSlot, notices, instructionsWritable, continueApi, onContinued, attachmentApi, imageSupport, reasoningTargets, readinessKnown, onPreviewDocument, focusNonce = 0, blind, externalPrefill, externalMention, panelOpen, onTogglePanel }: {
  snapshot: RunSnapshot; commands: HostCommands; controls?: RunControls;
  /** For a Run that is no longer live: what sits in the primary slot instead of the run controls. */
  settledSlot?: ReactNode; notices?: ReactNode; instructionsWritable: boolean;
  /** D111: with these, a finished discussion is continued in place from this box. */
  continueApi?: Pick<RunApiContract, 'previewContinuation' | 'continueDiscussion'>; onContinued?: () => void;
  /** D147 / D184: with this, the box takes images and documents; `imageSupport` says who will not see them. */
  attachmentApi?: AttachmentApiContract; imageSupport?: (member: { providerId: string | null; modelId: string | null }) => ImageSupport | undefined;
  onPreviewDocument?: (doc: DocumentAttachment) => void;
  /** D182: current members' resolved catalog services for honest thinking-effort compatibility hints. */
  reasoningTargets?: readonly ReasoningEffortTarget[]; readinessKnown?: boolean;
  /** D185: focuses the composer immediately after branching into a new discussion. */
  focusNonce?: number;
  /** D186: group-chat parallel blind-answer toggle & external challenge prefill. */
  blind?: { value: boolean; onChange: (value: boolean) => void };
  externalPrefill?: { text: string; nonce: number };
  /** D189: clicked roundtable seat capsule inserts @Name and focuses composer. */
  externalMention?: { name: string; nonce: number };
  /** D189 stage-2: embedded context ring toggles floating RunPanel overlay. */
  panelOpen?: boolean;
  onTogglePanel?: () => void;
}) {
  const key = snapshot.runId;
  const [rememberedImages] = useState(() => ({ initial: interjectionImages.get(key) ?? [], save: (items: readonly DraftImage[]) => { if (items.length) interjectionImages.set(key, items); else interjectionImages.delete(key); } }));
  const images = useImageDraft(attachmentApi, rememberedImages);
  const [rememberedDocuments] = useState(() => ({ initial: interjectionDocuments.get(key) ?? [], save: (items: readonly DraftDocument[]) => { if (items.length) interjectionDocuments.set(key, items); else interjectionDocuments.delete(key); } }));
  const documents = useDocumentDraft(attachmentApi, rememberedDocuments);
  const attachInput = useAttachmentInput(images, documents);
  const [text, setTextState] = useState(() => interjectionDrafts.get(key) ?? '');
  const setText = (value: string) => { setTextState(value); if (value) interjectionDrafts.set(key, value); else interjectionDrafts.delete(key); };
  useEffect(() => { setTextState(interjectionDrafts.get(key) ?? ''); }, [key]);
  const area = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const [menu, setMenu] = useState<{ start: number; query: string } | undefined>();
  const [active, setActive] = useState(0);
  const menuId = useId();
  const toolsId = useId();
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsPop = useRef<HTMLDivElement>(null), toolsTrigger = useRef<HTMLButtonElement>(null);
  const attachPicker = useRef<AttachmentPickerHandle>(null);
  const closeTools = useCallback(() => setToolsOpen(false), []);
  useDismiss(toolsOpen, closeTools, [toolsPop, toolsTrigger]);
  const dockRef = useRef<HTMLDivElement>(null);
  useAutosize(area, text);
  useEffect(() => {
    if (!focusNonce) return;
    requestAnimationFrame(() => {
      const node = area.current;
      if (!node) return;
      node.focus();
      const end = node.value.length;
      node.setSelectionRange(end, end);
    });
  }, [focusNonce, snapshot.runId]);
  const chat = Boolean(snapshot.groupChat);
  const continuing = Boolean(continueApi) && canContinueRun(snapshot);
  const members = snapshot.execution?.membersSnapshot ?? [];
  const memberName = (agentId: string) => members.find(member => member.agentId === agentId)?.displayName ?? '成员';
  // Continuing, anyone in the roster may be asked to answer; Main says if one can no longer speak.
  const options = chat ? members.map(member => ({ agentId: member.agentId, name: member.displayName, available: true, reason: '@ 了就会回应' }))
    : continuing ? members.map(member => ({ agentId: member.agentId, name: member.displayName, available: true, reason: '只让这位成员回应' })) : mentionOptions(snapshot);
  const chatMentions = useChatMentions(text, setText, options, area, composing);
  const filtered = chat ? chatMentions.filtered : menu ? options.filter(option => option.name.startsWith(menu.query)) : [];
  const closeMenu = useCallback(() => setMenu(undefined), []);
  useDismiss(menu !== undefined, closeMenu, [dockRef]);
  useDismiss(chatMentions.menu !== undefined, chatMentions.close, [dockRef]);
  const named = continuing ? mentionedMembers(text, options) : [];
  const noop = useCallback(() => {}, []);
  const authoritativeEffort: ReasoningEffort = snapshot.reasoningEffort ?? 'auto';
  const [draftEffort, setDraftEffort] = useState<ReasoningEffort>(authoritativeEffort);
  const syncedEffortRef = useRef<{ runId: string; effort: ReasoningEffort }>({ runId: snapshot.runId, effort: authoritativeEffort });
  useEffect(() => {
    if (syncedEffortRef.current.runId !== snapshot.runId || syncedEffortRef.current.effort !== authoritativeEffort) {
      syncedEffortRef.current = { runId: snapshot.runId, effort: authoritativeEffort };
      setDraftEffort(authoritativeEffort);
    }
  }, [snapshot.runId, authoritativeEffort]);
  const effortPayload = draftEffort !== authoritativeEffort || draftEffort !== 'auto' ? { reasoningEffort: draftEffort } : undefined;
  const effortPayloadRef = useRef(effortPayload);
  effortPayloadRef.current = effortPayload;
  const continuationApi = useMemo(() => continueApi ? {
    previewContinuation: continueApi.previewContinuation,
    continueDiscussion: (input: ContinueDiscussionInput) => continueApi.continueDiscussion({
      ...input,
      ...(effortPayloadRef.current ?? {}),
    }),
  } : undefined, [continueApi]);
  const resolvedTargets = useMemo<readonly ReasoningEffortTarget[]>(() => reasoningTargets ?? members.map(member => ({
    name: member.displayName,
    service: catalogServiceForMember(member),
    modelId: member.modelId,
  })), [reasoningTargets, members]);
  const continuation = useContinuation(continuationApi, snapshot.runId, continuing, { content: text, ...(named.length === 1 ? { agentId: named[0].agentId } : {}) }, onContinued ?? noop);
  const busy = commands.pending !== undefined || continuation.sending || images.uploading || documents.uploading;
  const hasContent = text.trim().length > 0 || images.attachmentIds.length > 0 || documents.documentIds.length > 0;
  const attached = {
    ...(images.attachmentIds.length ? { attachmentIds: images.attachmentIds } : {}),
    ...(documents.documentIds.length ? { documentIds: documents.documentIds } : {}),
  };
  const imageNotes = imageAudienceNotes(members.map(member => ({ name: member.displayName, support: imageSupport?.(member) })));
  // When the discussion ends, what was said about the live Run (who was named, what comes next) no longer applies.
  const { report } = commands;
  useEffect(() => { if (continuing) report({}); }, [continuing, report]);
  const status = snapshot.status;
  const next = ['running', 'pausing', 'paused'].includes(status) || snapshot.host?.override ? nextSpeaker(snapshot) : undefined;
  const nextText = next ? nextSpeakerText(next) : undefined;
  const plan = continuing ? continuationSummary(continuation.preview, memberName) : undefined;
  const override = snapshot.host?.override;
  const overrideName = override ? options.find(option => option.agentId === override.agentId)?.name ?? '成员' : undefined;

  const syncMenu = (value: string, caret: number) => {
    const found = mentionQuery(value, caret);
    setMenu(found); if (found) setActive(Math.max(0, options.filter(option => option.name.startsWith(found.query)).findIndex(option => option.available)));
  };
  const pick = (option: MentionOption) => {
    if (!menu) return;
    const caret = area.current?.selectionStart ?? text.length;
    const value = `${text.slice(0, menu.start)}@${option.name} ${text.slice(caret)}`;
    setText(value); setMenu(undefined);
    requestAnimationFrame(() => { const position = menu.start + option.name.length + 2; area.current?.focus(); area.current?.setSelectionRange(position, position); });
  };
  const openMenu = () => {
    const areaNode = area.current; const caret = areaNode?.selectionStart ?? text.length;
    const needsSpace = caret > 0 && !/\s/u.test(text[caret - 1]);
    const value = `${text.slice(0, caret)}${needsSpace ? ' ' : ''}@${text.slice(caret)}`;
    const position = caret + (needsSpace ? 2 : 1);
    setText(value); setMenu({ start: position - 1, query: '' }); setActive(Math.max(0, options.findIndex(option => option.available)));
    requestAnimationFrame(() => { areaNode?.focus(); areaNode?.setSelectionRange(position, position); });
  };
  const prefill = (value: string) => {
    setText(value);
    chatMentions.close();
    setMenu(undefined);
    requestAnimationFrame(() => {
      const node = area.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(value.length, value.length);
    });
  };
  const [fallbackBlind, setFallbackBlind] = useState<boolean>(() => readRememberedBlindMode());
  const blindValue = blind?.value ?? fallbackBlind;
  const onBlindChange = blind?.onChange ?? ((next: boolean) => {
    setFallbackBlind(next);
    writeRememberedBlindMode(next);
  });
  const appliedPrefillNonce = useRef(0);
  useEffect(() => {
    if (!externalPrefill || externalPrefill.nonce === appliedPrefillNonce.current) return;
    appliedPrefillNonce.current = externalPrefill.nonce;
    prefill(externalPrefill.text);
  }, [externalPrefill]);
  const textRef = useRef(text);
  textRef.current = text;
  const appliedMentionNonce = useRef(0);
  useEffect(() => {
    if (!externalMention || externalMention.nonce === appliedMentionNonce.current) return;
    appliedMentionNonce.current = externalMention.nonce;
    prefill(appendSeatMention(textRef.current, externalMention.name));
  }, [externalMention]);
  const send = async () => {
    if (!hasContent || busy || !commands.available) return;
    if (chat) {
      const result = await commands.request(
        'chat',
        { kind: 'interject', content: text.trim() ? text : '', ...attached, ...(effortPayload ?? {}), blindMode: blindValue },
        { quiet: true },
      );
      commands.report(result.ok ? {} : { error: `没有发出去：${result.message}内容保留在输入框里。` });
      if (result.ok) { setText(''); images.clear(); documents.clear(); }
      return;
    }
    if (continuing) {
      if (named.length > 1) { commands.report({ error: `一次只能让一位成员回应（这里点了${named.map(item => `@${item.name}`).join('、')}）。请只留一个；不带 @ 时所有成员各回应一次。` }); return; }
      const result = await continuation.send({ content: text, ...attached, ...(named.length === 1 ? { agentId: named[0].agentId } : {}) });
      if (!result.ok) { commands.report({ error: `没有继续：${result.message}内容保留在输入框里。` }); return; }
      commands.report({ notice: `已在这场讨论里继续：${result.agentIds.length === 1 ? `${memberName(result.agentIds[0])}会回应你这段话` : `${result.agentIds.map(memberName).join('、')}会按顺序各回应一次`}，每位都能看到前面的全部讨论。` });
      setText(''); images.clear(); documents.clear();
      return;
    }
    const requestWithEffort: typeof commands.request = (reqKey, command, reqOptions) =>
      commands.request(reqKey, command.kind === 'interject' && effortPayload ? { ...command, ...effortPayload } : command, reqOptions);
    const result = await sendInterjection(text, options, override?.agentId, requestWithEffort, scheduledNext(snapshot), images.attachmentIds, documents.documentIds);
    commands.report({ notice: result.notice, error: result.error });
    if (result.clear) { setText(''); images.clear(); documents.clear(); }
  };
  const addInstruction = async () => {
    if (!text.trim() || busy) return;
    const result = await commands.request('instruction:new', { kind: 'setInstruction', content: text }, { quiet: true });
    commands.report(result.ok ? { notice: '已设为持续指令：从下一个新请求起，每位成员都会遵守。可以在「本场信息 › 指令」里修改或清除。' } : { error: `持续指令没有保存：${result.message}` });
    if (result.ok) setText('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (chat && chatMentions.onKey(event, isComposing(event, composing.current))) return;
    if (menu && !isComposing(event, composing.current)) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (filtered.length) setActive(index => (index + (event.key === 'ArrowDown' ? 1 : filtered.length - 1)) % filtered.length);
        return;
      }
      if (event.key === 'Escape') { event.preventDefault(); setMenu(undefined); return; }
      // With the menu open, Enter picks; a member who cannot be named is not picked and nothing is sent.
      if (event.key === 'Enter' && !event.shiftKey || event.key === 'Tab' && filtered.length) { event.preventDefault(); if (filtered[active]?.available) pick(filtered[active]); return; }
    }
    if (event.key !== 'Enter' || event.shiftKey || isComposing(event, composing.current)) return;
    event.preventDefault(); void send();
  };
  const placeholder = chat ? '继续提问，或输入 @ 点名…' : continuing ? '继续提问（所有成员按顺序各回应一次，输入 @ 只让一位回应）…'
    : ['error', 'cancelled', 'interrupted'].includes(status) ? '写下插话（讨论继续后生效）…'
    : '插话，或输入 @ 点名下一位…';
  const canAttach = images.available || documents.available;
  const canSendChat = hasContent && !busy && commands.available;
  return <div className="dock">
    <div className="dock-inner" ref={dockRef}>
      {notices}
      <SpringPresence>
        {chat && chatMentions.menu && <MentionMenu id={menuId} options={filtered} query={chatMentions.menu.query} active={chatMentions.active} onPick={chatMentions.pick} onHover={chatMentions.setActive} continuing={false} chat />}
        {!chat && menu && <MentionMenu id={menuId} options={filtered} query={menu.query} active={active} onPick={pick} onHover={setActive} continuing={continuing} />}
      </SpringPresence>
      {chat && <ChatStatus snapshot={snapshot} disabled={busy || !commands.available} draft={text} onPrefill={prefill} />}
      {chat && <MentionStrip text={text} members={options} />}
      {continuing && <div className="next-strip" role="status" aria-label="继续后谁回应">
        <Clock aria-hidden size={14} />
        <span>{plan ? <>{plan.text}{plan.warn && <span className="strip-warn">{plan.warn}</span>}</> : continuation.previewFailed ? '没有读到谁会回应；发送后按成员顺序回应。' : '正在确认谁回应…'}</span>
      </div>}
      {!continuing && (next || override) && <div className="next-strip" role="status" aria-label="下一位">
        <Clock aria-hidden size={14} />
        <span>{status === 'paused' ? '已暂停，等你决定 · ' : ''}{nextText ? <>下一位：<b>{nextText.name}</b>（{nextText.source}）{nextText.then ? ` · ${nextText.then}` : ''}</> : `已点名${overrideName}`}</span>
        {override && <button type="button" className="link-btn" disabled={busy} onClick={() => void commands.send('cancelOverride', { kind: 'cancelOverride' }, '已取消点名，恢复按计划发言。')}>取消点名</button>}
      </div>}
      {(commands.pending || commands.notice || commands.error) && <div className="composer-feedback">
        {commands.pending && <p role="status" className="muted">正在发送，等待主进程确认…</p>}
        {!commands.pending && commands.notice && <p role="status">{commands.notice}</p>}
        {!commands.pending && commands.error && <p role="alert" className="field-error">{commands.error}</p>}
      </div>}
      <div className="composer-stage">
        <SpringPresence>
          {toolsOpen && (
            <PopoverMotion ref={toolsPop} id={toolsId} origin="bottom" className="popover tools-pop" role="group" aria-label="更多工具">
              {canAttach && (
                <button
                  type="button"
                  className="pop-menu-item"
                  onClick={() => { attachPicker.current?.open(); setToolsOpen(false); }}
                >
                  <Paperclip aria-hidden size={15} />
                  <span className="pop-menu-label">{documents.available ? '添加图片或文档' : '添加图片'}</span>
                  <small className="pop-menu-hint">拖拽或粘贴</small>
                </button>
              )}
              <button
                type="button"
                className="pop-menu-item"
                disabled={!text.trim() || busy || !instructionsWritable}
                onClick={() => { setToolsOpen(false); void addInstruction(); }}
              >
                <Pin aria-hidden size={15} />
                <span className="pop-menu-label">设为持续指令</span>
                <small className="pop-menu-hint">{!text.trim() ? '需先输入内容' : !instructionsWritable ? '仅发言阶段可设' : '全员每轮遵守'}</small>
              </button>
            </PopoverMotion>
          )}
        </SpringPresence>
        <div className={cx('composer', attachInput.dropping && 'is-dropping')}>
          <AttachmentFilePicker ref={attachPicker} draft={images} documentDraft={documents} />
          <ImageTray draft={images} notes={<AudienceNotes notes={imageNotes} />} />
          <DocumentTray draft={documents} api={attachmentApi} onPreview={onPreviewDocument} />
          <div className="composer-text">
            <textarea ref={area} aria-label={chat ? '发消息' : continuing ? '继续讨论' : '主持人插话'} value={text} rows={2} placeholder={placeholder}
              aria-controls={menu || chatMentions.menu ? menuId : undefined} aria-expanded={menu || chatMentions.menu ? true : undefined} aria-activedescendant={(menu || chatMentions.menu) && filtered[chat ? chatMentions.active : active] ? `${menuId}-${chat ? chatMentions.active : active}` : undefined}
              onChange={event => { setText(event.target.value); const caret = event.target.selectionStart ?? event.target.value.length; if (chat) chatMentions.sync(event.target.value, caret); else syncMenu(event.target.value, caret); }}
              onCompositionStart={() => { composing.current = true; chatMentions.setComposing(true); }}
              onCompositionEnd={event => { composing.current = false; chatMentions.setComposing(false); if (chat) chatMentions.sync(event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length); }}
              onKeyDown={onKeyDown} />
            {!chat && (
              <IconButton icon={ArrowUp} label={continuing ? '发送并继续讨论' : '发送插话'} className="send" disabled={!hasContent || busy || !commands.available
                || continuing && (continuation.preview?.available === false && continuation.preview.reason !== 'busy')} onClick={() => void send()} />
            )}
          </div>
          <div className="composer-row">
            <div className="chips">
              <IconButton
                ref={toolsTrigger}
                icon={Plus}
                label="更多工具"
                tooltip="添加附件或设为持续指令"
                className="chip-icon composer-plus-btn"
                aria-expanded={toolsOpen}
                aria-controls={toolsId}
                onClick={() => setToolsOpen(value => !value)}
              />
              <Tooltip content="点名成员 (@)">
                <button
                  type="button"
                  className="chip chip-icon"
                  aria-label="点名"
                  aria-expanded={(chat ? chatMentions.menu : menu) !== undefined}
                  aria-controls={menuId}
                  onClick={() => chat ? chatMentions.toggle() : menu ? setMenu(undefined) : openMenu()}
                >
                  <AtSign aria-hidden size={15} />
                </button>
              </Tooltip>
              <ReasoningEffortPicker value={draftEffort} onChange={setDraftEffort} targets={resolvedTargets} readinessKnown={readinessKnown} disabled={busy} />
              {chat && <BlindModeToggle value={blindValue} onChange={onBlindChange} disabled={busy} />}
            </div>
            {chat ? (
              <div className="controls" role={controls ? 'group' : undefined} aria-label={controls ? '运行控制' : undefined}>
                <ContextRing pressure={snapshot.contextPressure} panelOpen={panelOpen} onTogglePanel={onTogglePanel} />
                {controls && !hasContent ? (
                  <CircularActionButton
                    mode="stop"
                    label={controls.status === 'cancelling' ? '正在停止…' : '停止'}
                    disabled={!controls.stop.enabled}
                    onClick={controls.stop.run}
                  />
                ) : (
                  <>
                    {controls && (
                      <CircularActionButton
                        mode="stop"
                        label={controls.status === 'cancelling' ? '正在停止…' : '停止'}
                        disabled={!controls.stop.enabled}
                        onClick={controls.stop.run}
                      />
                    )}
                    <CircularActionButton
                      mode="send"
                      label="发送"
                      shortcut="Enter"
                      disabled={!canSendChat}
                      onClick={() => void send()}
                    />
                  </>
                )}
              </div>
            ) : (
              <>
                <ContextRing pressure={snapshot.contextPressure} panelOpen={panelOpen} onTogglePanel={onTogglePanel} />
                {controls ? <LiveControls controls={controls} /> : <div className="controls">{settledSlot}</div>}
              </>
            )}
          </div>
        </div>
      </div>
      {!chat && status === 'paused' && <div className="dock-hint"><span>下一步：只让下一位说一次</span><span aria-hidden>·</span><span>继续：恢复自动轮流</span></div>}
    </div>
  </div>;
}

