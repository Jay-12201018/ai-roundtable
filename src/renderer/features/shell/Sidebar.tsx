import { useCallback, useEffect, useRef, useState } from 'react';
import { LayoutGroup } from 'motion/react';
import { Archive, ArchiveRestore, ChartColumn, Folder, FolderOpen, GitBranch, PanelLeftClose, Plus, Search, Settings2, X } from 'lucide-react';
import type { RoomConfiguration, RoomManagementApiContract, RunSummary, StandaloneDiscussion } from '../../../shared/contracts/configuration';
import { Button, IconButton, MemberOrb, SlidingPill, Tooltip, cx } from '../../components/ui';
import { runStatusLabel } from '../../locales/zhCN';
import { Logo } from './Logo';

const RUNS_SHOWN = 12;
const RECENT_SHOWN = 12;
const FACES_SHOWN = 3;
const liveStatuses = ['running', 'pausing', 'paused', 'cancelling'];
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.platform || navigator.userAgent);
const modPrefix = isMac ? '⌘' : 'Ctrl+';
const modK = isMac ? '⌘K' : 'Ctrl+K';
const titleOf = (run: Pick<RunSummary, 'title' | 'task'>) => run.title?.trim() || run.task?.trim() || '旧任务（目标未知）';
const clipRaw = (text: string, limit = 120) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const runTooltip = (run: Pick<RunSummary, 'title' | 'task'>) => {
  const shownTitle = titleOf(run);
  const rawTask = run.task?.trim();
  return run.title?.trim() && rawTask && rawTask !== shownTitle ? `${shownTitle}（原目标：${clipRaw(rawTask)}）` : shownTitle;
};

/**
 * What the sidebar lists (D167): the projects, every 独立讨论 that has started, the room now
 * open whatever its kind, and that room's discussions newest first.
 */
export function useRoomDirectory(api: RoomManagementApiContract, roomId: string | undefined, refreshKey: string) {
  const [rooms, setRooms] = useState<RoomConfiguration[]>();
  const [archived, setArchived] = useState<RoomConfiguration[]>([]);
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const [runs, setRuns] = useState<{ roomId: string; items: RunSummary[] }>();
  const [standalone, setStandalone] = useState<StandaloneDiscussion[]>();
  const [current, setCurrent] = useState<RoomConfiguration>();
  const [failed, setFailed] = useState(false);
  const [runsFailed, setRunsFailed] = useState(false);
  const [recentFailed, setRecentFailed] = useState(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    const token = ++request.current;
    let list: RoomConfiguration[];
    try {
      const all = await api.listRooms({ includeArchived: true });
      if (token !== request.current) return;
      list = Array.isArray(all) ? all : [];
      setRooms(list.filter(room => !room.archivedAt)); setArchived(list.filter(room => room.archivedAt)); setFailed(false);
    } catch { if (token === request.current) setFailed(true); return; }
    // Members who take part (enabled, not archived) per project; kept for CommandPalette & RoomPage.
    void Promise.all(list.map(room => api.listAgentConfigurations({ roomId: room.id }).then(agents => [room.id, agents.filter(agent => agent.enabled && !agent.archivedAt).length] as const, () => undefined)))
      .then(rows => { if (token === request.current) setCounts(new Map(rows.filter((row): row is readonly [string, number] => Boolean(row)))); });
    void Promise.resolve().then(() => api.listStandalone({ includeArchived: true })).then(items => {
      if (token === request.current) { setStandalone(Array.isArray(items) ? items : []); setRecentFailed(false); }
    }, () => { if (token === request.current) setRecentFailed(true); });
    if (!roomId) { setRuns(undefined); setRunsFailed(false); setCurrent(undefined); return; }
    void Promise.resolve().then(() => list.find(room => room.id === roomId) ?? api.getRoomConfiguration({ id: roomId }))
      .then(room => { if (token === request.current) setCurrent(room); }, () => { if (token === request.current) setCurrent(undefined); });
    try {
      const items: RunSummary[] = []; let cursor: Parameters<RoomManagementApiContract['listRoomRuns']>[0]['cursor'];
      for (;;) {
        const result = await api.listRoomRuns({ roomId, limit: 100, ...(cursor ? { cursor } : {}) });
        if (token !== request.current) return;
        if (!result) throw new Error('No page');
        items.push(...result.items);
        if (!result.hasMore) break;
        if (!result.nextCursor || JSON.stringify(result.nextCursor) === JSON.stringify(cursor)) throw new Error('Cursor did not advance');
        cursor = result.nextCursor;
      }
      setRuns({ roomId, items: items.reverse() }); setRunsFailed(false);
    } catch { if (token === request.current) setRunsFailed(true); }
  }, [api, roomId]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  return { rooms, archived, counts, runs: runs && runs.roomId === roomId ? runs.items : [], runsLoaded: runs?.roomId === roomId, failed, runsFailed, reload: load,
    current: current?.id === roomId ? current : undefined,
    recent: standalone?.filter(item => !item.room.archivedAt), archivedRecent: standalone?.filter(item => item.room.archivedAt) ?? [], recentFailed };
}

type Props = {
  rooms?: RoomConfiguration[]; archived?: RoomConfiguration[]; counts?: ReadonlyMap<string, number>; runs: RunSummary[]; failed: boolean; runsFailed?: boolean; onRetry: () => void;
  recent?: StandaloneDiscussion[]; archivedRecent?: StandaloneDiscussion[]; recentFailed?: boolean;
  /** The room now open, and whether it is a 独立讨论 that has not started (the 新讨论 page). */
  roomId?: string; composing?: boolean; runId?: string; page: string; settingsOpen?: boolean; ready: boolean; monthTokens?: string; noRealProvider?: boolean; emptyText?: string;
  onOpenRoom: (id: string) => void; onSelectRun: (id: string) => void; onNewDiscussion: () => void; onNewRoom: () => void; onNewInRoom?: (id: string) => void;
  onOpenPalette?: () => void;
  onArchiveDiscussion?: (roomId: string, archived: boolean) => void;
  onOpenUsage: () => void; onOpenSettings: () => void; onHome?: () => void;
  onCollapse?: () => void; onClose?: () => void;
};

/** Who took part, as luminous mini MemberOrbs stacked cleanly; the names are in the row's title. */
function Faces({ names }: { names: readonly string[] }) {
  if (!names.length) return <span className="sb-faces is-empty" aria-hidden />;
  return (
    <span className="member-orb-stack sb-faces" aria-hidden>
      {names.slice(0, FACES_SHOWN).map((name, index) => (
        <MemberOrb key={`${name}-${index}`} name={name} size="xs" index={index} />
      ))}
      {names.length > FACES_SHOWN && <span className="sb-faces-more">+{names.length - FACES_SHOWN}</span>}
    </span>
  );
}

/**
 * Left navigation (D189 frosted sidebar): zero dividing lines, MemberOrb stack for recent talks,
 * and motion layoutId floating pill highlight on active selection.
 */
export function Sidebar({ rooms, archived = [], counts: _counts, runs, failed, runsFailed, onRetry, recent, archivedRecent = [], recentFailed, roomId, composing, runId, page, settingsOpen = false, ready, monthTokens, noRealProvider, emptyText,
  onOpenRoom, onSelectRun, onNewDiscussion, onNewRoom, onNewInRoom, onOpenPalette, onArchiveDiscussion, onOpenUsage, onOpenSettings, onHome, onCollapse, onClose }: Props) {
  const [showAll, setShowAll] = useState(false);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [folded, setFolded] = useState<string | undefined>();
  useEffect(() => { setShowAll(false); setFolded(undefined); }, [roomId]);
  const activeNav = settingsOpen ? 'settings' : page;
  const shown = showAll ? runs : runs.slice(0, RUNS_SHOWN);
  const runItem = (run: RunSummary) => {
    const title = titleOf(run);
    const active = run.id === runId && activeNav === 'discussion';
    const forkTitle = run.forkedFromRunId ? `分叉自另一场讨论的第 #${run.forkedAtMessageNumber ?? '?'} 条` : undefined;
    return <li key={run.id}>
      <button type="button" className="sb-item" aria-current={active ? 'page' : undefined} onClick={() => onSelectRun(run.id)}
        title={`${runTooltip(run)}${forkTitle ? ` · ${forkTitle}` : ''} · ${runStatusLabel(run)}`}>
        {active && <SlidingPill layoutId="sidebar-nav-pill" className="sb-active-pill" />}
        <span className={cx('run-dot', liveStatuses.includes(run.status) && 'is-live', run.status === 'error' && 'is-warn')} aria-hidden />
        {forkTitle && <span className="sb-fork-badge" title={forkTitle}><GitBranch aria-hidden size={12} /></span>}
        <span className="t">{title}</span><span className="sr-only">（{forkTitle ? `${forkTitle}；` : ''}{runStatusLabel(run)}）</span></button>
    </li>;
  };
  const roomItem = (room: RoomConfiguration) => {
    const current = room.id === roomId; const active = current && activeNav === 'rooms';
    const open = current && !room.archivedAt && folded !== room.id;
    const Icon = open ? FolderOpen : Folder;
    return <li key={room.id} className={cx('sb-project', open && onNewInRoom && 'has-act')}>
      <button type="button" className="sb-item" aria-current={active ? 'page' : undefined} aria-expanded={!room.archivedAt ? open : undefined}
        aria-label={room.name}
        disabled={!ready} onClick={() => { if (current && !room.archivedAt && page === 'rooms' && open) setFolded(room.id); else { setFolded(undefined); onOpenRoom(room.id); } }} title={room.name}>
        {active && <SlidingPill layoutId="sidebar-nav-pill" className="sb-active-pill" />}
        <Icon aria-hidden size={16} /><span className="t">{room.name}</span></button>
      {open && onNewInRoom && <IconButton size="sm" className="sb-row-act is-shown" icon={Plus} label={`在「${room.name}」里开新讨论`} disabled={!ready} onClick={() => onNewInRoom(room.id)} />}
      {open && <ul className="sb-runs" aria-label={`${room.name} 的讨论`}>
        {runsFailed && <li className="sb-empty small" role="alert">讨论记录没有读完。<button type="button" className="link-btn" onClick={onRetry}>重试</button></li>}
        {runs.length === 0 && !runsFailed && <li className="sb-empty small">暂无讨论</li>}
        {shown.map(runItem)}
        {runs.length > RUNS_SHOWN && <li><button type="button" className="sb-more" onClick={() => setShowAll(value => !value)}>{showAll ? '收起' : `显示全部 ${runs.length} 场`}</button></li>}
      </ul>}
    </li>;
  };
  const recentItem = ({ room, run, members }: StandaloneDiscussion) => {
    const live = liveStatuses.includes(run.status); const title = titleOf(run); const archivedRow = Boolean(room.archivedAt);
    const active = run.id === runId && activeNav === 'discussion';
    const forkTitle = run.forkedFromRunId ? `分叉自另一场讨论的第 #${run.forkedAtMessageNumber ?? '?'} 条` : undefined;
    return <li key={run.id} className="sb-recent">
      <button type="button" className="sb-item" aria-current={active ? 'page' : undefined} onClick={() => onSelectRun(run.id)}
        title={`${runTooltip(run)}${forkTitle ? ` · ${forkTitle}` : ''} · ${members.length ? members.join('、') : '成员未记录'} · ${runStatusLabel(run)}`}>
        {active && <SlidingPill layoutId="sidebar-nav-pill" className="sb-active-pill" />}
        <Faces names={members} />{forkTitle && <span className="sb-fork-badge" title={forkTitle}><GitBranch aria-hidden size={12} /></span>}<span className="t">{title}</span>
        {(live || run.status === 'error' || run.status === 'interrupted') && <span className={cx('run-dot', live ? 'is-live' : 'is-warn')} aria-hidden />}
        <span className="sr-only">（{forkTitle ? `${forkTitle}；` : ''}{members.length ? `成员：${members.join('、')}；` : ''}{runStatusLabel(run)}）</span></button>
      {onArchiveDiscussion && (archivedRow
        ? <IconButton size="sm" className="sb-row-act" icon={ArchiveRestore} label={`恢复「${title}」`} onClick={() => onArchiveDiscussion(room.id, false)} />
        : <IconButton size="sm" className="sb-row-act" icon={Archive} label={live ? `「${title}」还在进行，先停止它再归档` : `归档「${title}」`} disabled={live} onClick={() => onArchiveDiscussion(room.id, true)} />)}
    </li>;
  };
  const recentShown = showAllRecent ? recent ?? [] : (recent ?? []).slice(0, RECENT_SHOWN);
  const archivedCount = archived.length + archivedRecent.length;
  const newActive = Boolean(composing && activeNav === 'discussion');
  return (
    <LayoutGroup id={onClose ? 'sidebar-drawer-nav' : 'sidebar-nav'}>
      <nav className="sidebar" aria-label="应用导航">
        <div className="sb-top">{onHome ? <Tooltip content="回到首页" side="bottom"><button type="button" className="brand brand-home" onClick={onHome}>{<Logo />}AI 圆桌</button></Tooltip> : <div className="brand"><Logo />AI 圆桌</div>}
          {onClose ? <IconButton icon={X} label="关闭导航" tooltipSide="bottom" onClick={onClose} data-autofocus /> : onCollapse && <IconButton icon={PanelLeftClose} label="收起导航" shortcut={`${modPrefix}\\`} tooltipSide="bottom" onClick={onCollapse} />}</div>
        <Tooltip content="直接开始新讨论" shortcut={`${modPrefix}N`} side="bottom">
          <Button variant="quiet" className="sb-new" icon={Plus} disabled={!ready} aria-current={newActive ? 'page' : undefined} onClick={onNewDiscussion}>
            {newActive && <SlidingPill layoutId="sidebar-nav-pill" className="sb-active-pill" />}
            <span>新讨论</span>
          </Button>
        </Tooltip>
        {onOpenPalette && <Tooltip content="搜索讨论、项目或命令" shortcut={modK} side="bottom">
          <button type="button" className="sb-search" onClick={onOpenPalette}>
            <Search aria-hidden size={15} />
            <span className="sb-search-label">搜索或命令</span>
            <kbd className="kbd sb-search-kbd" aria-hidden>{modK}</kbd>
          </button>
        </Tooltip>}
        <div className="sb-scroll">
          <div className="sb-label"><span id="sb-projects">项目</span><IconButton size="sm" icon={Plus} label="新建项目" disabled={!ready} onClick={onNewRoom} /></div>
          {failed && <p className="sb-empty" role="alert">项目列表没有读出来。<button type="button" className="link-btn" onClick={onRetry}>重试</button></p>}
          {rooms && rooms.length === 0 && <p className="sb-empty">{emptyText ?? '暂无项目'}</p>}
          {!rooms && !failed && <p className="sb-empty" role="status">正在读取项目…</p>}
          <ul className="sb-rooms" aria-labelledby="sb-projects">{rooms?.map(roomItem)}</ul>

          <div className="sb-label sb-label-next"><span id="sb-recent">最近讨论</span></div>
          {recentFailed && <p className="sb-empty" role="alert">最近讨论没有读出来。<button type="button" className="link-btn" onClick={onRetry}>重试</button></p>}
          {recent && recent.length === 0 && !recentFailed && <p className="sb-empty">暂无讨论</p>}
          <ul className="sb-rooms sb-recents" aria-labelledby="sb-recent">{recentShown.map(recentItem)}</ul>
          {(recent?.length ?? 0) > RECENT_SHOWN && <button type="button" className="sb-more" onClick={() => setShowAllRecent(value => !value)}>{showAllRecent ? '收起' : `显示全部 ${recent!.length} 场`}</button>}

          {archivedCount > 0 && <div className="sb-archived">
            <button type="button" className="sb-more" aria-expanded={showArchived} onClick={() => setShowArchived(value => !value)}>{showArchived ? '收起已归档' : `已归档（${archivedCount}）`}</button>
            {showArchived && <>
              {archived.length > 0 && <ul className="sb-rooms" aria-label="已归档的项目">{archived.map(roomItem)}</ul>}
              {archivedRecent.length > 0 && <ul className="sb-rooms sb-recents" aria-label="已归档的讨论">{archivedRecent.map(recentItem)}</ul>}
            </>}
          </div>}
        </div>
        <div className="sb-foot">
          <button type="button" className="sb-item" aria-current={activeNav === 'usage' ? 'page' : undefined} aria-label="用量" aria-describedby={monthTokens ? 'sb-month' : undefined} onClick={onOpenUsage}>
            {activeNav === 'usage' && <SlidingPill layoutId="sidebar-nav-pill" className="sb-active-pill" />}
            <ChartColumn aria-hidden size={16} /><span className="t">用量</span>{monthTokens && <span className="meta" id="sb-month" aria-hidden>本月 {monthTokens}</span>}
          </button>
          <button type="button" className="sb-item" aria-current={activeNav === 'settings' ? 'page' : undefined} aria-label="设置" aria-describedby={noRealProvider ? 'sb-no-model' : undefined} onClick={onOpenSettings}>
            {activeNav === 'settings' && <SlidingPill layoutId="sidebar-nav-pill" className="sb-active-pill" />}
            <Settings2 aria-hidden size={16} /><span className="t">设置</span>{noRealProvider && <span className="meta warn-text" id="sb-no-model" aria-hidden>未连接模型</span>}
          </button>
        </div>
      </nav>
    </LayoutGroup>
  );
}
