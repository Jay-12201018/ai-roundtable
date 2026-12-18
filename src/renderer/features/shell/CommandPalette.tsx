import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { motion } from 'motion/react';
import {
  ChartColumn, Copy, FileCode2, FileText, Folder, MessageSquare, MessageSquareText,
  Monitor, Moon, PanelLeft, PanelRight, Plus, Scale, Search, Settings2, Sun, X,
} from 'lucide-react';
import type { RoomConfiguration, RunSummary, StandaloneDiscussion } from '../../../shared/contracts/configuration';
import { artifactKindLabels } from '../../../shared/schemas/artifact';
import { SEARCH_MARK_CLOSE, SEARCH_MARK_OPEN, type SearchHit, type SearchQueryResult } from '../../../shared/schemas/search';
import type { RunSnapshot } from '../../../shared/types/run';
import { EASE_EMIL } from '../../components/ui/Motion';
import { IconButton, SpringPresence, cx, trapTab } from '../../components/ui';
import { runStatusLabel } from '../../locales/zhCN';
import type { Theme } from '../../theme/useTheme';
import './shell.css';

const liveStatuses = new Set(['running', 'pausing', 'paused', 'cancelling']);
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.platform || navigator.userAgent);
const modPrefix = isMac ? '⌘' : 'Ctrl+';

export type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
  recent: readonly StandaloneDiscussion[];
  projectRuns: readonly RunSummary[];
  currentProject?: RoomConfiguration;
  currentSnapshot?: RunSnapshot;
  rooms: readonly RoomConfiguration[];
  counts?: ReadonlyMap<string, number>;
  theme: Theme;
  sidebarCollapsed: boolean;
  panelAvailable: boolean;
  panelOpen: boolean;
  onSelectRun: (runId: string) => void;
  onOpenRoom: (roomId: string) => void;
  onNewDiscussion: () => void;
  onNewRoom: () => void;
  onSetTheme: (theme: Theme) => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onToggleSidebar: () => void;
  onTogglePanel?: () => void;
  onCopyMarkdown?: () => void;
  onSearch?: (query: string) => Promise<SearchQueryResult>;
  onSelectSearchHit?: (hit: SearchHit) => void;
};

type PaletteGroup = 'discussion' | 'project' | 'action' | 'message_hit' | 'artifact_hit';

type PaletteItem = {
  id: string;
  group: PaletteGroup;
  title: string;
  badge?: string;
  subtitle?: ReactNode;
  snippet?: boolean;
  meta?: string;
  activeTag?: string;
  shortcut?: string;
  statusDot?: 'live' | 'warn' | 'idle';
  icon: ReactNode;
  primaryField: string;
  secondaryFields: readonly string[];
  restoreFocusOnRun?: boolean;
  run: () => void;
};

const groupLabels: Record<PaletteGroup, string> = {
  discussion: '讨论',
  project: '项目',
  action: '快捷命令',
  message_hit: '消息内容',
  artifact_hit: '产物内容',
};

/** Safe React highlight renderer for SEARCH_MARK_OPEN/CLOSE delimited snippets; never uses innerHTML. */
export function HighlightedSnippet({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  let markKey = 0;
  while (cursor < text.length) {
    const open = text.indexOf(SEARCH_MARK_OPEN, cursor);
    if (open < 0) {
      const tail = text.slice(cursor).replaceAll(SEARCH_MARK_CLOSE, '');
      if (tail) parts.push(tail);
      break;
    }
    if (open > cursor) {
      const before = text.slice(cursor, open).replaceAll(SEARCH_MARK_CLOSE, '');
      if (before) parts.push(before);
    }
    const close = text.indexOf(SEARCH_MARK_CLOSE, open + 1);
    if (close < 0) {
      const tail = text.slice(open + 1).replaceAll(SEARCH_MARK_CLOSE, '');
      if (tail) parts.push(tail);
      break;
    }
    const matched = text.slice(open + 1, close);
    if (matched) {
      parts.push(<mark key={markKey++} className="cp-mark">{matched}</mark>);
    }
    cursor = close + 1;
  }
  return <>{parts}</>;
}

/**
 * Scores a candidate item against the search query.
 * Every whitespace-separated token must match as a case-insensitive substring in at least one field.
 */
export function matchPaletteScore(query: string, primary: string, secondary: readonly string[]): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const primaryLower = primary.toLowerCase();
  const secondaryLower = secondary.map(field => field.toLowerCase());
  const allFields = [primaryLower, ...secondaryLower];
  const tokens = q.split(/\s+/u).filter(Boolean);
  if (!tokens.every(token => allFields.some(field => field.includes(token)))) return null;

  if (primaryLower === q) return 100;
  if (primaryLower.startsWith(q)) return 80;
  if (primaryLower.includes(q)) return 60;
  if (tokens.every(token => primaryLower.includes(token))) return 45;
  return 20;
}

export function CommandPalette({
  open, onClose, recent, projectRuns, currentProject, currentSnapshot, rooms, counts,
  theme, sidebarCollapsed, panelAvailable, panelOpen,
  onSelectRun, onOpenRoom, onNewDiscussion, onNewRoom, onSetTheme, onOpenSettings, onOpenUsage, onToggleSidebar, onTogglePanel,
  onCopyMarkdown, onSearch, onSelectSearchHit,
}: CommandPaletteProps) {
  const [prevOpen, setPrevOpen] = useState(open);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [remoteHits, setRemoteHits] = useState<SearchHit[]>([]);
  const [remoteState, setRemoteState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  // Reset query/selection before commit when reopening ⌘K so stale text never flashes
  // on frame 1 or races with immediate typing right after input focus.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setRemoteHits([]);
      setRemoteState('idle');
    }
  }
  const searchSeqRef = useRef(0);
  const composingRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<Element | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const suppressHoverUntilRef = useRef(0);
  const listId = useId();

  useEffect(() => {
    if (!open) {
      searchSeqRef.current += 1;
      setQuery('');
      setActiveIndex(0);
      setRemoteHits([]);
      setRemoteState('idle');
      lastPointerRef.current = null;
      return;
    }
    previousFocusRef.current = document.activeElement;
    suppressHoverUntilRef.current = Date.now() + 240;
    lastPointerRef.current = null;
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || !onSearch) return;
    const trimmed = query.trim();
    const requestId = ++searchSeqRef.current;
    if (!trimmed) {
      setRemoteHits([]);
      setRemoteState('idle');
      return;
    }
    setRemoteState('loading');
    const timer = setTimeout(() => {
      void Promise.resolve(onSearch(trimmed)).then(
        result => {
          if (searchSeqRef.current !== requestId) return;
          setRemoteHits(Array.isArray(result?.hits) ? result.hits : []);
          setRemoteState('ready');
        },
        () => {
          if (searchSeqRef.current !== requestId) return;
          setRemoteHits([]);
          setRemoteState('error');
        },
      );
    }, 120);
    return () => {
      searchSeqRef.current += 1;
      clearTimeout(timer);
    };
  }, [open, query, onSearch]);

  const restoreFocus = () => {
    const target = previousFocusRef.current;
    if (target instanceof HTMLElement && target.isConnected) {
      requestAnimationFrame(() => target.focus());
    }
  };

  const handleCancel = () => {
    onClose();
    restoreFocus();
  };

  const executeItem = (item: PaletteItem) => {
    onClose();
    item.run();
    if (item.restoreFocusOnRun) restoreFocus();
  };

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [];
    const seenRuns = new Set<string>();

    const pushRun = (run: RunSummary, sourceLabel: string) => {
      if (seenRuns.has(run.id)) return;
      seenRuns.add(run.id);
      const effectiveTitle = currentSnapshot?.runId === run.id
        ? (currentSnapshot.title?.trim() || currentSnapshot.execution?.task?.trim() || run.title?.trim() || run.task?.trim() || '旧任务（目标未知）')
        : (run.title?.trim() || run.task?.trim() || '旧任务（目标未记录）');
      const effectiveStatus = currentSnapshot?.runId === run.id ? currentSnapshot.status : run.status;
      const effectiveGroupChat = currentSnapshot?.runId === run.id ? Boolean(currentSnapshot.groupChat) : run.groupChat;
      const effectiveDurationStop = currentSnapshot?.runId === run.id ? currentSnapshot.durationStop : run.durationStop;
      const rawTask = (currentSnapshot?.runId === run.id ? currentSnapshot.execution?.task : run.task)?.trim() ?? '';
      const statusText = runStatusLabel({ status: effectiveStatus, durationStop: effectiveDurationStop, groupChat: effectiveGroupChat });
      const statusDot: PaletteItem['statusDot'] = liveStatuses.has(effectiveStatus) ? 'live' : (effectiveStatus === 'error' || effectiveStatus === 'interrupted') ? 'warn' : 'idle';
      items.push({
        id: `run:${run.id}`,
        group: 'discussion',
        title: effectiveTitle,
        subtitle: rawTask && rawTask !== effectiveTitle ? `原目标：${rawTask}` : undefined,
        meta: `${sourceLabel} · ${statusText}`,
        statusDot,
        icon: <MessageSquare aria-hidden size={16} />,
        primaryField: effectiveTitle,
        secondaryFields: [rawTask, sourceLabel, statusText],
        run: () => onSelectRun(run.id),
      });
    };

    if (currentProject && currentProject.kind === 'project' && !currentProject.archivedAt) {
      for (const run of projectRuns) {
        pushRun(run, currentProject.name);
      }
    }
    for (const entry of recent) {
      pushRun(entry.run, '独立讨论');
    }
    if (currentSnapshot && !seenRuns.has(currentSnapshot.runId)) {
      const snapshotProject = rooms.find(room => room.id === currentSnapshot.roomId);
      pushRun({
        id: currentSnapshot.runId,
        roomId: currentSnapshot.roomId,
        status: currentSnapshot.status,
        task: currentSnapshot.execution?.task ?? null,
        title: currentSnapshot.title,
        createdAt: currentSnapshot.execution?.createdAt ?? currentSnapshot.updatedAt,
        updatedAt: currentSnapshot.updatedAt,
        ...(currentSnapshot.durationStop ? { durationStop: true as const } : {}),
        ...(currentSnapshot.groupChat ? { groupChat: true as const } : {}),
      }, snapshotProject ? snapshotProject.name : '当前讨论');
    }

    for (const room of rooms) {
      if (room.archivedAt) continue;
      const count = counts?.get(room.id);
      const summary = room.brief.trim() || room.objective.trim();
      items.push({
        id: `room:${room.id}`,
        group: 'project',
        title: room.name,
        subtitle: summary || undefined,
        meta: count !== undefined ? `${count} 位成员` : '项目',
        icon: <Folder aria-hidden size={16} />,
        primaryField: room.name,
        secondaryFields: [room.brief, room.objective, '项目', 'project'],
        run: () => onOpenRoom(room.id),
      });
    }

    const actions: PaletteItem[] = [
      {
        id: 'action:new-discussion',
        group: 'action',
        title: '新建独立讨论',
        shortcut: `${modPrefix}N`,
        icon: <Plus aria-hidden size={16} />,
        primaryField: '新建独立讨论',
        secondaryFields: ['新讨论', '开新讨论', 'new discussion', 'xintaolun'],
        run: onNewDiscussion,
      },
      {
        id: 'action:new-room',
        group: 'action',
        title: '新建项目',
        icon: <Folder aria-hidden size={16} />,
        primaryField: '新建项目',
        secondaryFields: ['创建项目', 'new project', 'room', 'xinjian'],
        run: onNewRoom,
      },
      ...(onCopyMarkdown ? [{
        id: 'action:copy-markdown',
        group: 'action' as const,
        title: '复制当前讨论 Markdown',
        icon: <Copy aria-hidden size={16} />,
        primaryField: '复制当前讨论 Markdown',
        secondaryFields: ['导出讨论', '导出 markdown', 'export markdown', 'md', 'fuzhi', 'daochu'],
        restoreFocusOnRun: true,
        run: onCopyMarkdown,
      }] : []),
      {
        id: 'action:theme-light',
        group: 'action',
        title: '切换浅色主题',
        activeTag: theme === 'light' ? '当前' : undefined,
        icon: <Sun aria-hidden size={16} />,
        primaryField: '切换浅色主题',
        secondaryFields: ['浅色模式', '浅色外观', 'light theme', 'qianse'],
        restoreFocusOnRun: true,
        run: () => onSetTheme('light'),
      },
      {
        id: 'action:theme-dark',
        group: 'action',
        title: '切换深色主题',
        activeTag: theme === 'dark' ? '当前' : undefined,
        icon: <Moon aria-hidden size={16} />,
        primaryField: '切换深色主题',
        secondaryFields: ['深色模式', '深色外观', '夜间模式', 'dark theme', 'shense'],
        restoreFocusOnRun: true,
        run: () => onSetTheme('dark'),
      },
      {
        id: 'action:theme-system',
        group: 'action',
        title: '跟随系统主题',
        activeTag: theme === 'system' ? '当前' : undefined,
        icon: <Monitor aria-hidden size={16} />,
        primaryField: '跟随系统主题',
        secondaryFields: ['自动外观', '系统主题', 'system theme', 'gensui'],
        restoreFocusOnRun: true,
        run: () => onSetTheme('system'),
      },
      {
        id: 'action:settings',
        group: 'action',
        title: '打开设置',
        icon: <Settings2 aria-hidden size={16} />,
        primaryField: '打开设置',
        secondaryFields: ['设置', '模型服务', '常用阵容', 'settings', 'shezhi'],
        run: onOpenSettings,
      },
      {
        id: 'action:usage',
        group: 'action',
        title: '打开用量统计',
        icon: <ChartColumn aria-hidden size={16} />,
        primaryField: '打开用量统计',
        secondaryFields: ['用量', 'token 统计', 'usage', 'yongliang'],
        run: onOpenUsage,
      },
      {
        id: 'action:toggle-sidebar',
        group: 'action',
        title: sidebarCollapsed ? '展开左侧导航栏' : '折叠左侧导航栏',
        shortcut: `${modPrefix}\\`,
        icon: <PanelLeft aria-hidden size={16} />,
        primaryField: sidebarCollapsed ? '展开左侧导航栏' : '折叠左侧导航栏',
        secondaryFields: ['折叠侧栏', '展开侧栏', '收起导航', '展开导航', 'toggle sidebar', 'cedao'],
        restoreFocusOnRun: true,
        run: onToggleSidebar,
      },
    ];

    if (panelAvailable && onTogglePanel) {
      actions.push({
        id: 'action:toggle-panel',
        group: 'action',
        title: panelOpen ? '收起本场信息栏' : '打开本场信息栏',
        shortcut: `${modPrefix}.`,
        icon: <PanelRight aria-hidden size={16} />,
        primaryField: panelOpen ? '收起本场信息栏' : '打开本场信息栏',
        secondaryFields: ['切换本场信息栏', '本场信息', '右侧栏', 'panel', 'info'],
        restoreFocusOnRun: true,
        run: onTogglePanel,
      });
    }

    return [...items, ...actions];
  }, [
    recent, projectRuns, currentProject, currentSnapshot, rooms, counts, theme,
    sidebarCollapsed, panelAvailable, panelOpen,
    onSelectRun, onOpenRoom, onNewDiscussion, onNewRoom, onCopyMarkdown,
    onSetTheme, onOpenSettings, onOpenUsage, onToggleSidebar, onTogglePanel,
  ]);

  const localFiltered = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      const discussions = allItems.filter(item => item.group === 'discussion').slice(0, 8);
      const projects = allItems.filter(item => item.group === 'project');
      const actions = allItems.filter(item => item.group === 'action');
      return [...discussions, ...projects, ...actions];
    }
    const scored = allItems
      .map((item, order) => ({ item, order, score: matchPaletteScore(trimmed, item.primaryField, item.secondaryFields) }))
      .filter((entry): entry is { item: PaletteItem; order: number; score: number } => entry.score !== null);
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    return scored.map(entry => entry.item);
  }, [allItems, query]);

  const remoteItems = useMemo(() => {
    if (!query.trim()) return { messages: [] as PaletteItem[], artifacts: [] as PaletteItem[] };
    const messages: PaletteItem[] = [];
    const artifacts: PaletteItem[] = [];
    for (const hit of remoteHits) {
      if (hit.kind === 'message') {
        const speakerLabel = hit.senderName?.trim() || '成员';
        const numLabel = hit.messageNumber ? ` · #${hit.messageNumber}` : '';
        messages.push({
          id: `hit:msg:${hit.messageId ?? `${hit.runId}-${hit.messageNumber ?? messages.length}`}`,
          group: 'message_hit',
          title: hit.runTitle,
          badge: `${speakerLabel}${numLabel}`,
          subtitle: <HighlightedSnippet text={hit.snippet} />,
          snippet: true,
          meta: hit.roomKind === 'project' ? hit.roomName : '独立讨论',
          icon: <MessageSquareText aria-hidden size={16} />,
          primaryField: hit.runTitle,
          secondaryFields: [hit.snippet],
          run: () => {
            if (onSelectSearchHit) onSelectSearchHit(hit);
            else onSelectRun(hit.runId);
          },
        });
      } else {
        const title = hit.artifactTitle?.trim() || '未命名产物';
        const kindLabel = hit.artifactKind ? artifactKindLabels[hit.artifactKind] : '产物';
        artifacts.push({
          id: `hit:art:${hit.versionId ?? hit.artifactId ?? `${hit.runId}-${artifacts.length}`}`,
          group: 'artifact_hit',
          title,
          badge: kindLabel,
          subtitle: <HighlightedSnippet text={hit.snippet} />,
          snippet: true,
          meta: hit.roomKind === 'project' ? `${hit.roomName} · ${hit.runTitle}` : hit.runTitle,
          icon: hit.artifactKind === 'code'
            ? <FileCode2 aria-hidden size={16} />
            : hit.artifactKind === 'adr'
              ? <Scale aria-hidden size={16} />
              : <FileText aria-hidden size={16} />,
          primaryField: title,
          secondaryFields: [hit.snippet],
          run: () => {
            if (onSelectSearchHit) onSelectSearchHit(hit);
            else onSelectRun(hit.runId);
          },
        });
      }
    }
    return { messages, artifacts };
  }, [query, remoteHits, onSelectSearchHit, onSelectRun]);

  const selectable = useMemo(
    () => (query.trim() ? [...localFiltered, ...remoteItems.messages, ...remoteItems.artifacts] : localFiltered),
    [query, localFiltered, remoteItems],
  );

  const clampedIndex = selectable.length ? Math.min(activeIndex, selectable.length - 1) : -1;

  useEffect(() => {
    setActiveIndex(0);
    suppressHoverUntilRef.current = Date.now() + 240;
  }, [query]);

  useEffect(() => {
    suppressHoverUntilRef.current = Date.now() + 240;
  }, [remoteHits]);

  useEffect(() => {
    if (!open || clampedIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${clampedIndex}"]`);
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [open, clampedIndex]);

  const trimmedQuery = query.trim();
  const grouped: Array<{ key: string; label?: string; items: Array<{ item: PaletteItem; index: number }> }> = [];
  if (!trimmedQuery) {
    for (const group of ['discussion', 'project', 'action'] as const) {
      const entries = selectable
        .map((item, index) => ({ item, index }))
        .filter(entry => entry.item.group === group);
      if (entries.length) grouped.push({ key: group, label: groupLabels[group], items: entries });
    }
  } else {
    let offset = 0;
    const hasRemote = remoteItems.messages.length > 0 || remoteItems.artifacts.length > 0;
    if (localFiltered.length > 0) {
      grouped.push({
        key: 'local',
        label: hasRemote ? '讨论与命令' : undefined,
        items: localFiltered.map((item, idx) => ({ item, index: offset + idx })),
      });
      offset += localFiltered.length;
    }
    if (remoteItems.messages.length > 0) {
      grouped.push({
        key: 'message_hit',
        label: groupLabels.message_hit,
        items: remoteItems.messages.map((item, idx) => ({ item, index: offset + idx })),
      });
      offset += remoteItems.messages.length;
    }
    if (remoteItems.artifacts.length > 0) {
      grouped.push({
        key: 'artifact_hit',
        label: groupLabels.artifact_hit,
        items: remoteItems.artifacts.map((item, idx) => ({ item, index: offset + idx })),
      });
    }
  }

  const activeItem = clampedIndex >= 0 ? selectable[clampedIndex] : undefined;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const composing = composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229;
    if (event.key === 'Escape') {
      if (composing) return;
      event.preventDefault();
      event.stopPropagation();
      handleCancel();
      return;
    }
    if (event.key === 'ArrowDown') {
      if (!selectable.length) return;
      event.preventDefault();
      setActiveIndex(prev => (prev + 1) % selectable.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      if (!selectable.length) return;
      event.preventDefault();
      setActiveIndex(prev => (prev - 1 + selectable.length) % selectable.length);
      return;
    }
    if (event.key === 'Enter') {
      if (composing || !activeItem) return;
      event.preventDefault();
      executeItem(activeItem);
    }
  };

  return <>
    <SpringPresence>
      {open && (
        <motion.div
          key="palette-scrim"
          className="scrim palette-scrim"
          aria-hidden
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12, ease: EASE_EMIL } }}
          transition={{ duration: 0.14, ease: EASE_EMIL }}
          onClick={handleCancel}
        />
      )}
    </SpringPresence>
    <SpringPresence>
      {open && (
        <motion.div
          key="palette-dialog"
          ref={dialogRef}
          className="palette"
          role="dialog"
          aria-modal="true"
          aria-label="搜索或命令"
          initial={{ opacity: 0, scale: 0.96, y: -8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.97, y: -4, transition: { duration: 0.12, ease: EASE_EMIL } }}
          transition={{ duration: 0.16, ease: EASE_EMIL }}
          onKeyDown={event => trapTab(event, dialogRef.current)}
        >
          <div className="palette-head">
            <Search aria-hidden size={17} className="palette-search-icon" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={listId}
              aria-activedescendant={activeItem ? `${listId}-${activeItem.id}` : undefined}
              aria-label="搜索讨论、项目或命令"
              className="palette-input"
              placeholder="搜索讨论、消息内容、产物或命令…"
              value={query}
              onChange={event => setQuery(event.target.value)}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; }}
              onKeyDown={handleKeyDown}
            />
            {query && (
              <IconButton size="sm" icon={X} label="清空搜索" tooltipSide="bottom" onClick={() => { setQuery(''); inputRef.current?.focus(); }} />
            )}
            <kbd className="kbd palette-esc" aria-hidden>Esc</kbd>
          </div>

          <div ref={listRef} id={listId} className="palette-list" role="listbox" aria-label="检索结果与命令">
            {selectable.length === 0 ? (
              <div className="palette-empty" role="status">
                {trimmedQuery && remoteState === 'loading'
                  ? '正在搜索讨论、消息与产物…'
                  : `没有找到与「${trimmedQuery}」匹配的讨论、项目、消息或产物`}
              </div>
            ) : (
              grouped.map(section => (
                <div key={section.key} className="palette-section">
                  {section.label && <div className="palette-group">{section.label}</div>}
                  {section.items.map(({ item, index }) => {
                    const selected = index === clampedIndex;
                    return (
                      <button
                        key={item.id}
                        id={`${listId}-${item.id}`}
                        data-palette-index={index}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={cx('palette-item', item.snippet && 'has-snippet', selected && 'is-active')}
                        onMouseMove={event => {
                          const prev = lastPointerRef.current;
                          const moved = prev ? (prev.x !== event.clientX || prev.y !== event.clientY) : Date.now() >= suppressHoverUntilRef.current;
                          lastPointerRef.current = { x: event.clientX, y: event.clientY };
                          if (moved && index !== activeIndex) setActiveIndex(index);
                        }}
                        onClick={() => executeItem(item)}
                      >
                        <span className="palette-item-icon" aria-hidden>
                          {item.statusDot ? <span className={cx('run-dot', item.statusDot === 'live' && 'is-live', item.statusDot === 'warn' && 'is-warn')} /> : item.icon}
                        </span>
                        <span className="palette-item-main">
                          <span className="palette-item-title-row">
                            <span className="palette-item-title">{item.title}</span>
                            {item.badge && <span className="palette-hit-tag">{item.badge}</span>}
                          </span>
                          {item.subtitle && (
                            <span className={cx('palette-item-sub', item.snippet && 'is-snippet')}>
                              {item.subtitle}
                            </span>
                          )}
                        </span>
                        <span className="palette-item-meta">
                          {item.activeTag && <span className="tag is-accent">{item.activeTag}</span>}
                          {item.meta && <span className="palette-meta-text">{item.meta}</span>}
                          {item.shortcut && <kbd className="kbd" aria-hidden>{item.shortcut}</kbd>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="palette-foot" aria-hidden>
            <span>{remoteState === 'loading' ? '↑↓ 选择 · Enter 打开或执行 · 正在全文检索…' : '↑↓ 选择 · Enter 打开或执行 · Esc 关闭'}</span>
            <span>共 {selectable.length} 项</span>
          </div>
        </motion.div>
      )}
    </SpringPresence>
  </>;
}
