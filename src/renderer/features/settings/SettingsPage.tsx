import { useCallback, useEffect, useRef, useState } from 'react';
import { Brain, Monitor, Moon, Plug, ShieldCheck, Sun, Users, type LucideIcon } from 'lucide-react';
import type { ProviderConfiguration, ProviderReadiness, ProviderSettingsApiContract, ProviderSummary, RoomConfiguration, RoomManagementApiContract } from '../../../shared/contracts/configuration';
import type { MemoryApiContract } from '../../../shared/contracts/memory';
import { RoomPage } from '../rooms/RoomPage';
import { defaultModelFor } from '../rooms/templates';
import { Choice, Switch, cx } from '../../components/ui';
import { themeLabels, type Theme } from '../../theme/useTheme';
import { ConnectWizard, type ConnectWizardProps } from './ConnectWizard';
import { ServicesPanel } from './ServicesPanel';
import { GlobalMemoryPanel } from '../memory';
import './settings.css';

export type SettingsSection = 'services' | 'lineup' | 'memory' | 'appearance' | 'privacy';
const sections: Array<{ id: SettingsSection; label: string; icon: LucideIcon }> = [
  { id: 'services', label: '模型服务', icon: Plug }, { id: 'lineup', label: '常用阵容', icon: Users },
  { id: 'memory', label: '记忆', icon: Brain },
  { id: 'appearance', label: '外观', icon: Sun }, { id: 'privacy', label: '数据与隐私', icon: ShieldCheck },
];
const themeIcons: Record<Theme, LucideIcon> = { system: Monitor, light: Sun, dark: Moon };

/** Per-model readiness as Main decides it (D114), reloaded whenever the services change. */
export function useReadiness(api: ProviderSettingsApiContract, key: unknown) {
  const [rows, setRows] = useState<ProviderReadiness[]>();
  const request = useRef(0);
  const reload = useCallback(async () => {
    const token = ++request.current;
    try { const next = await api.listModelReadiness?.(); if (token === request.current) setRows(next); } catch { if (token === request.current) setRows(undefined); }
  }, [api]);
  useEffect(() => { void reload(); }, [reload, key]);
  return { rows, reload };
}

export const NOTIFY_ON_COMPLETE_STORAGE_KEY = 'roundtable.notifyOnComplete';

export function readNotifyOnComplete(): boolean {
  try {
    const raw = localStorage.getItem(NOTIFY_ON_COMPLETE_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function writeNotifyOnComplete(value: boolean): void {
  try {
    localStorage.setItem(NOTIFY_ON_COMPLETE_STORAGE_KEY, String(value));
  } catch {
    /* The choice still applies to this window. */
  }
}

export type SettingsPageProps = {
  api: ProviderSettingsApiContract;
  memory?: MemoryApiContract;
  providers: readonly ProviderSummary[]; providerLoadState: 'loading' | 'ready' | 'error'; onProvidersChanged: () => void;
  theme: Theme; setTheme: (theme: Theme) => void; section: SettingsSection; onSection: (section: SettingsSection) => void;
  onConnected?: ConnectWizardProps['onConnected']; onStart?: ConnectWizardProps['onStart'];
  /** D167: the 常用阵容 is edited here; without it the section says so. */
  rooms?: RoomManagementApiContract;
  /** D182: whether to notify when a background discussion finishes. */
  notifyOnComplete?: boolean;
  onNotifyOnCompleteChange?: (value: boolean) => void;
};

/** 设置: a sub-navigation (horizontal tabs when narrow) and one section at a time. */
export function SettingsPage({ api, memory, providers, providerLoadState, onProvidersChanged, theme, setTheme, section, onSection, onConnected, onStart, rooms, notifyOnComplete, onNotifyOnCompleteChange }: SettingsPageProps) {
  const [wizard, setWizard] = useState<{ rekey?: ProviderConfiguration }>();
  const [localNotify, setLocalNotify] = useState<boolean>(() => readNotifyOnComplete());
  const notifyEnabled = notifyOnComplete ?? localNotify;
  const handleNotifyChange = (next: boolean) => {
    setLocalNotify(next);
    writeNotifyOnComplete(next);
    onNotifyOnCompleteChange?.(next);
  };
  const readiness = useReadiness(api, providers);
  const changed = () => { onProvidersChanged(); void readiness.reload(); };
  // Opening 设置 reads the services afresh, so a change made elsewhere (another window, a restart) is never stale here.
  useEffect(() => { onProvidersChanged(); }, []);
  return <div className="settings-shell">
    <nav className="settings-nav" aria-label="设置分类"><h1>设置</h1>
      {sections.map(item => <button key={item.id} type="button" className="sb-item" aria-current={section === item.id ? 'page' : undefined} onClick={() => onSection(item.id)}>
        <item.icon aria-hidden size={16} /><span className="t">{item.label}</span></button>)}</nav>
    <div className="page settings-content"><div className={cx('page-inner', 'settings-inner')}>
      {section === 'services' && <ServicesPanel api={api} providers={providers} loadState={providerLoadState} readiness={readiness.rows} onChanged={changed}
        onAdd={() => setWizard({})} onRekey={provider => setWizard({ rekey: provider })} />}
      {section === 'lineup' && <LineupPanel rooms={rooms} providers={providers} readiness={readiness.rows} onOpenServices={() => onSection('services')}
        onRefreshModels={api.refreshModels ? async providerId => { await api.refreshModels!({ providerId, force: true }); changed(); } : undefined} />}
      {section === 'memory' && (memory ? <GlobalMemoryPanel api={memory} /> : <p role="alert" className="field-error">记忆服务暂时不可用。</p>)}
      {section === 'appearance' && <>
        <div className="page-head"><div className="grow"><h1>外观</h1><p>默认跟随系统，切换后立即生效，并记在这台电脑上。</p></div></div>
        <div className="choice-grid theme-choices" role="group" aria-label="外观">{(['system', 'light', 'dark'] as Theme[]).map(value => {
          const Icon = themeIcons[value];
          return <Choice key={value} selected={theme === value} onSelect={() => setTheme(value)} title={themeLabels[value]} icon={<Icon aria-hidden size={18} />} />;
        })}</div>
        <section className="section notify-section" aria-label="桌面提醒">
          <h2>桌面提醒</h2>
          <div className="card">
            <div className="card-row">
              <span className="grow">
                <b>后台讨论完成时通知</b>
                <small>应用窗口不在前台时，本轮讨论完成后发送一条系统通知，点击可切回窗口。</small>
              </span>
              <Switch label="后台讨论完成时通知" checked={notifyEnabled} onChange={handleNotifyChange} />
            </div>
          </div>
        </section>
      </>}
      {section === 'privacy' && <>
        <div className="page-head"><div className="grow"><h1>数据与隐私</h1><p>AI 圆桌没有自己的服务器，也不收集使用数据。</p></div></div>
        <section className="card"><div className="card-row"><span className="grow"><b>讨论记录</b><small>项目、成员、讨论和用量都保存在这台电脑上的本地数据库里，不会上传。</small></span></div>
          <div className="card-row"><span className="grow"><b>API Key</b><small>存进系统钥匙串（没有可靠的安全存储时只留在这次运行的内存里）；不会出现在讨论记录、日志和导出文件里，页面上也不会再显示。</small></span></div>
          <div className="card-row"><span className="grow"><b>发给谁</b><small>只有讨论时，才把这场讨论的目标、发言和设定发给成员所用的服务；每把 Key 只会发往你确认过的地址，地址或 Key 一变就要重新确认。</small></span></div>
          <div className="card-row"><span className="grow"><b>演示成员</b><small>演示（Mock）不联网，回复是预先写好的示例。</small></span></div></section>
      </>}
    </div></div>
    {wizard && <ConnectWizard api={api} providers={providers} rekey={wizard.rekey} onClose={() => { setWizard(undefined); changed(); }}
      onConnected={async input => { changed(); return onConnected?.(input); }} onStart={onStart} />}
  </div>;
}

/** 常用阵容 (D167): the members a new 独立讨论 starts with. The same member list a project has, with nothing else around it. */
function LineupPanel({ rooms, providers, readiness, onOpenServices, onRefreshModels }: { rooms?: RoomManagementApiContract; providers: readonly ProviderSummary[]; readiness: readonly ProviderReadiness[] | undefined; onOpenServices: () => void; onRefreshModels?: (providerId: string) => Promise<void> }) {
  const [lineup, setLineup] = useState<RoomConfiguration>(); const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    if (!rooms) { setFailed(true); return; }
    try { setLineup(await rooms.getLineup()); setFailed(false); } catch { setFailed(true); }
  }, [rooms]);
  useEffect(() => { void load(); }, [load]);
  if (failed || !rooms) return <><div className="page-head"><div className="grow"><h1>常用阵容</h1></div></div>
    <p role="alert" className="field-error">常用阵容没有读出来。<button type="button" className="link-btn" onClick={() => void load()}>重试</button></p></>;
  if (!lineup) return <p role="status" className="muted">正在读取常用阵容…</p>;
  const fallback = defaultModelFor(providers, readiness);
  return <RoomPage variant="lineup" api={rooms} room={lineup} providers={providers} readiness={readiness} runs={[]}
    unsetModelText={fallback ? `没有指定模型 · 新讨论时用默认模型（${fallback.label}）` : '没有指定模型 · 新讨论开始前再选'}
    onNewDiscussion={() => {}} onOpenRun={() => {}} onOpenSettings={onOpenServices} onChanged={() => {}} onDeleted={() => {}} onRefreshModels={onRefreshModels} />;
}
