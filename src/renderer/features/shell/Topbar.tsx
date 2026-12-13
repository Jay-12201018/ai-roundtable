import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, Menu, PanelLeft, PanelRight, Pencil, X } from 'lucide-react';
import { RUN_TITLE_MAX_CHARS } from '../../../shared/schemas/run';
import { Avatar, IconButton } from '../../components/ui';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.platform || navigator.userAgent);
const modPrefix = isMac ? '⌘' : 'Ctrl+';

function renameErrorText(cause: unknown): string {
  const value = cause && typeof cause === 'object' ? cause as { code?: unknown; detail?: { code?: unknown } } : undefined;
  const code = value?.detail?.code ?? value?.code;
  if (code === 'invalid_input') return `标题不能为空，且最多 ${RUN_TITLE_MAX_CHARS} 个字。`;
  if (code === 'invalid_state') return '已归档的讨论不能修改标题。';
  if (code === 'not_found') return '这场讨论已经不存在。';
  return '重命名失败，请稍后重试。';
}

/** Title, optional inline rename, live status, who is at the table, and the 本场信息 toggle. */
export function Topbar({ title, titleTooltip, status, detail, members, panel, onMenu, onExpandSidebar, actions, onRename, renameKey }: {
  title: string; titleTooltip?: string; status?: ReactNode; detail?: ReactNode; members?: string[];
  panel?: { open: boolean; onToggle: () => void; controls: string }; onMenu?: () => void; onExpandSidebar?: () => void; actions?: ReactNode;
  onRename?: (nextTitle: string) => Promise<void>; renameKey?: string;
}) {
  const canRename = Boolean(onRename);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const composingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const renameBtnRef = useRef<HTMLButtonElement>(null);
  const shouldReturnFocusRef = useRef(false);

  useEffect(() => {
    setEditing(false);
    setSaving(false);
    setError('');
    setDraft(title);
    shouldReturnFocusRef.current = false;
  }, [renameKey, canRename]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (shouldReturnFocusRef.current) {
      shouldReturnFocusRef.current = false;
      renameBtnRef.current?.focus();
    }
  }, [editing]);

  const startEdit = () => {
    if (!canRename) return;
    setDraft(title);
    setError('');
    setEditing(true);
  };

  const cancelEdit = () => {
    if (saving) return;
    shouldReturnFocusRef.current = true;
    setEditing(false);
    setError('');
    setDraft(title);
  };

  const submit = async () => {
    if (!onRename || saving) return;
    const cleaned = draft.trim();
    if (!cleaned) {
      setError('标题不能为空。');
      inputRef.current?.focus();
      return;
    }
    if (cleaned.length > RUN_TITLE_MAX_CHARS) {
      setError(`标题最多 ${RUN_TITLE_MAX_CHARS} 个字，当前 ${cleaned.length} 个字。`);
      inputRef.current?.focus();
      return;
    }
    if (cleaned === title.trim()) {
      shouldReturnFocusRef.current = true;
      setError('');
      setEditing(false);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onRename(cleaned);
      shouldReturnFocusRef.current = true;
      setEditing(false);
    } catch (cause) {
      setError(renameErrorText(cause));
      inputRef.current?.focus();
    } finally {
      setSaving(false);
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const composing = composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229;
    if (event.key === 'Enter') {
      if (composing) return;
      event.preventDefault();
      void submit();
    } else if (event.key === 'Escape') {
      if (composing) return;
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
    }
  };

  const handleInputBlur = () => {
    if (saving) return;
    if (draft.trim() === title.trim()) {
      setError('');
      setEditing(false);
    }
  };

  return <header className="topbar">
    {onMenu && <IconButton icon={Menu} label="打开导航" tooltipSide="bottom" onClick={onMenu} />}
    {onExpandSidebar && <IconButton icon={PanelLeft} label="展开导航" shortcut={`${modPrefix}\\`} tooltipSide="bottom" onClick={onExpandSidebar} />}
    <div className="tb-title">
      {editing ? (
        <form className="tb-rename-form" onSubmit={event => { event.preventDefault(); void submit(); }} noValidate>
          <input
            ref={inputRef}
            type="text"
            className="input tb-rename-input"
            aria-label="讨论标题"
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? 'tb-rename-error' : undefined}
            value={draft}
            disabled={saving}
            placeholder={`输入标题（最多 ${RUN_TITLE_MAX_CHARS} 字）`}
            onChange={event => { setDraft(event.target.value); if (error) setError(''); }}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onKeyDown={handleInputKeyDown}
            onBlur={handleInputBlur}
          />
          <IconButton size="sm" className="tb-rename-save" icon={Check} label="保存标题" tooltipSide="bottom" disabled={saving} onClick={() => void submit()} />
          <IconButton size="sm" className="tb-rename-cancel" icon={X} label="取消重命名" tooltipSide="bottom" disabled={saving} onClick={cancelEdit} />
          {error && <span id="tb-rename-error" className="tb-rename-error" role="alert">{error}</span>}
        </form>
      ) : (
        <div className="tb-title-row">
          <h1 title={titleTooltip ?? title} onDoubleClick={canRename ? startEdit : undefined}>{title}</h1>
          {canRename && <IconButton ref={renameBtnRef} size="sm" className="tb-rename-btn" icon={Pencil} label="重命名讨论" tooltipSide="bottom" onClick={startEdit} />}
        </div>
      )}
      {(status || detail) && <div className="tb-sub" role="status" aria-label="运行状态">{status}{detail && <span className="tb-detail">{detail}</span>}</div>}
    </div>
    <div className="tb-actions">
      {actions}
      {members && members.length > 0 && <span className="avatar-stack tb-members" title={`成员：${members.join('、')}`}>{members.slice(0, 5).map((name, index) => <Avatar key={`${name}-${index}`} name={name} size="sm" />)}</span>}
      {panel && <IconButton icon={PanelRight} label="本场信息" shortcut={`${modPrefix}.`} tooltipSide="bottom" aria-expanded={panel.open} aria-controls={panel.controls} onClick={panel.onToggle} />}
    </div>
  </header>;
}
