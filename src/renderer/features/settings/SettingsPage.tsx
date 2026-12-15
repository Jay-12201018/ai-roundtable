import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { LayoutGroup, motion } from 'motion/react';
import { ArrowUp, Brain, Check, Plug, RotateCcw, ShieldCheck, Sun, Users, X, type LucideIcon } from 'lucide-react';
import type { ProviderConfiguration, ProviderReadiness, ProviderSettingsApiContract, ProviderSummary, RoomConfiguration, RoomManagementApiContract } from '../../../shared/contracts/configuration';
import type { MemoryApiContract } from '../../../shared/contracts/memory';
import { RoomPage } from '../rooms/RoomPage';
import { defaultModelFor } from '../rooms/templates';
import { Button, IconButton, MemberOrb, SlidingPill, SPRING_POP, SPRING_SNAPPY, SpringPresence, Switch, cx, trapTab, useReturnFocus } from '../../components/ui';
import { EASE_EMIL, isJsdomEnv } from '../../components/ui/Motion';
import {
  DEFAULT_ACCENT,
  DEFAULT_SURFACE,
  DEFAULT_THEME,
  accentPresets,
  surfacePresets,
  themeLabels,
  useAccentTheme,
  useSurfaceTheme,
  type AccentTheme,
  type SurfaceTheme,
  type Theme,
} from '../../theme/useTheme';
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

export type OutputLimitSetting = {
  value: string;
  valid: boolean;
  onChange: (value: string) => void;
  onReset?: () => void;
};

export type SettingsPageProps = {
  api: ProviderSettingsApiContract;
  memory?: MemoryApiContract;
  providers: readonly ProviderSummary[]; providerLoadState: 'loading' | 'ready' | 'error'; onProvidersChanged: () => void;
  theme: Theme; setTheme: (theme: Theme) => void;
  accent?: AccentTheme; setAccent?: (accent: AccentTheme) => void;
  surface?: SurfaceTheme; setSurface?: (surface: SurfaceTheme) => void;
  section: SettingsSection; onSection: (section: SettingsSection) => void;
  onConnected?: ConnectWizardProps['onConnected']; onStart?: ConnectWizardProps['onStart'];
  /** D167: the 常用阵容 is edited here; without it the section says so. */
  rooms?: RoomManagementApiContract;
  /** D182: whether to notify when a background discussion finishes. */
  notifyOnComplete?: boolean;
  onNotifyOnCompleteChange?: (value: boolean) => void;
  /** D189 stage-2: relocated developer token ceiling setting under 常用阵容 › 高级讨论参数. */
  outputLimit?: OutputLimitSetting;
};

function ModePreviewThumb({ mode }: { mode: Theme }) {
  const renderPane = (variant: 'light' | 'dark') => (
    <span className={cx('mode-thumb-pane', `is-${variant}`)}>
      <span className="mode-thumb-side">
        <span className="mode-thumb-dots">
          <i className="is-red" /><i className="is-amber" /><i className="is-green" />
        </span>
        <span className="mode-thumb-bar" />
        <span className="mode-thumb-bar is-short" />
      </span>
      <span className="mode-thumb-island">
        <span className="mode-thumb-line is-head" />
        <span className="mode-thumb-line" />
        <span className="mode-thumb-pill" />
      </span>
    </span>
  );
  return (
    <span className={cx('mode-thumb', `is-${mode}`)} aria-hidden="true">
      {mode === 'system' ? (
        <span className="mode-thumb-split">
          <span className="mode-thumb-half is-left">{renderPane('light')}</span>
          <span className="mode-thumb-half is-right">{renderPane('dark')}</span>
        </span>
      ) : renderPane(mode)}
    </span>
  );
}

/** 设置: a sub-navigation (horizontal tabs when narrow) and one section at a time. */
export function SettingsPage({
  api, memory, providers, providerLoadState, onProvidersChanged,
  theme, setTheme, accent, setAccent, surface, setSurface,
  section, onSection, onConnected, onStart, rooms, notifyOnComplete, onNotifyOnCompleteChange, outputLimit,
}: SettingsPageProps) {
  const [wizard, setWizard] = useState<{ rekey?: ProviderConfiguration }>();
  const [localNotify, setLocalNotify] = useState<boolean>(() => readNotifyOnComplete());
  const [fallbackAccent, setFallbackAccent] = useAccentTheme();
  const [fallbackSurface, setFallbackSurface] = useSurfaceTheme();
  const activeAccent = accent ?? fallbackAccent;
  const onAccentChange = setAccent ?? setFallbackAccent;
  const activeSurface = surface ?? fallbackSurface;
  const onSurfaceChange = setSurface ?? setFallbackSurface;
  const surfaceGroupId = useId();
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

  const isCustomized = theme !== DEFAULT_THEME || activeAccent !== DEFAULT_ACCENT || activeSurface !== DEFAULT_SURFACE;
  const resetAppearance = () => {
    setTheme(DEFAULT_THEME);
    onAccentChange(DEFAULT_ACCENT);
    onSurfaceChange(DEFAULT_SURFACE);
  };

  return <div className="settings-shell">
    <LayoutGroup id="settings-nav">
      <nav className="settings-nav" aria-label="设置分类"><h1>设置</h1>
        {sections.map(item => {
          const selected = section === item.id;
          return <button key={item.id} type="button" className="sb-item nav-item-motion" aria-current={selected ? 'page' : undefined} onClick={() => onSection(item.id)}>
            {selected && <SlidingPill layoutId="settings-nav-pill" className="settings-nav-pill" />}
            <span className="nav-item-inner"><item.icon aria-hidden size={16} /><span className="t">{item.label}</span></span>
          </button>;
        })}</nav>
    </LayoutGroup>
    <div className="page settings-content"><div className={cx('page-inner', 'settings-inner')}>
      {section === 'services' && <ServicesPanel api={api} providers={providers} loadState={providerLoadState} readiness={readiness.rows} onChanged={changed}
        onAdd={() => setWizard({})} onRekey={provider => setWizard({ rekey: provider })} />}
      {section === 'lineup' && <LineupPanel rooms={rooms} providers={providers} readiness={readiness.rows} onOpenServices={() => onSection('services')}
        outputLimit={outputLimit}
        onRefreshModels={api.refreshModels ? async providerId => { await api.refreshModels!({ providerId, force: true }); changed(); } : undefined} />}
      {section === 'memory' && (memory ? <GlobalMemoryPanel api={memory} /> : <p role="alert" className="field-error">记忆服务暂时不可用。</p>)}
      {section === 'appearance' && (
        <div className="appearance-stack">
          <div className="page-head appearance-head">
            <div className="grow">
              <h1>外观</h1>
              <p>自定义 AI 圆桌的明暗模式、强调色与界面底色，即时生效并保存于本机。</p>
            </div>
            {isCustomized && (
              <Button size="sm" variant="quiet" icon={RotateCcw} onClick={resetAppearance}>恢复默认</Button>
            )}
          </div>

          <section className="appearance-group" aria-label="模式设置">
            <h2 className="appearance-label">模式</h2>
            <LayoutGroup id="appearance-mode">
              <div className="choice-grid theme-choices" role="group" aria-label="外观">
                {(['light', 'dark', 'system'] as Theme[]).map(value => {
                  const selected = theme === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      className={cx('choice', 'appearance-mode-card', selected && 'is-selected')}
                      aria-pressed={selected}
                      onClick={() => setTheme(value)}
                    >
                      {selected && (isJsdomEnv ? (
                        <span className="appearance-mode-ring" aria-hidden />
                      ) : (
                        <motion.span
                          layoutId="appearance-mode-ring"
                          className="appearance-mode-ring"
                          transition={SPRING_SNAPPY}
                          aria-hidden
                        />
                      ))}
                      {selected && (
                        <span className="appearance-mode-check" aria-hidden>
                          <Check size={11} strokeWidth={2.6} />
                        </span>
                      )}
                      <ModePreviewThumb mode={value} />
                      <span className="appearance-mode-name">{themeLabels[value]}</span>
                    </button>
                  );
                })}
              </div>
            </LayoutGroup>
          </section>

          <section className="appearance-group" aria-label="强调色设置">
            <h2 className="appearance-label">强调色</h2>
            <LayoutGroup id="appearance-accent">
              <div className="appearance-accents" role="group" aria-label="强调色">
                {accentPresets.map(preset => {
                  const selected = activeAccent === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={cx('appearance-swatch-btn', selected && 'is-selected')}
                      aria-label={preset.label}
                      aria-pressed={selected}
                      onClick={() => onAccentChange(preset.id)}
                    >
                      <span className="appearance-swatch-wrap" aria-hidden>
                        {selected && (isJsdomEnv ? (
                          <span className="appearance-swatch-ring" />
                        ) : (
                          <motion.span
                            layoutId="appearance-accent-ring"
                            className="appearance-swatch-ring"
                            transition={SPRING_SNAPPY}
                          />
                        ))}
                        <span
                          className="appearance-swatch-dot"
                          style={{
                            '--swatch-light': preset.swatchLight,
                            '--swatch-dark': preset.swatchDark,
                          } as React.CSSProperties}
                        />
                      </span>
                      <span className="appearance-swatch-label">{preset.label}</span>
                    </button>
                  );
                })}
              </div>
            </LayoutGroup>
          </section>

          <section className="appearance-group" aria-label="界面底色设置">
            <h2 className="appearance-label" id={surfaceGroupId}>界面底色</h2>
            <LayoutGroup id="appearance-surface">
              <div className="seg has-sliding appearance-surface-seg" role="group" aria-labelledby={surfaceGroupId}>
                {surfacePresets.map(preset => {
                  const selected = activeSurface === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onSurfaceChange(preset.id)}
                    >
                      {selected && <SlidingPill layoutId="appearance-surface-pill" className="seg-pill" />}
                      <span className="seg-inner">{preset.label}</span>
                    </button>
                  );
                })}
              </div>
            </LayoutGroup>
          </section>

          <section className="appearance-group" aria-label="实时预览">
            <div className="appearance-preview-head">
              <h2 className="appearance-label">实时预览</h2>
              {!isCustomized && <span className="appearance-default-hint">当前为默认纯白配色</span>}
            </div>
            <div className="appearance-preview-frame">
              <div className="appearance-preview-island">
                <div className="appearance-preview-orbs">
                  {['林舟', '阿哲', '小雨'].map((name, index) => (
                    <span key={name} className="appearance-preview-member">
                      <MemberOrb name={name} size="md" index={index} />
                      <span>{name}</span>
                    </span>
                  ))}
                </div>
                <div className="appearance-preview-composer">
                  <span className="appearance-preview-placeholder">向圆桌提问…</span>
                  <span className="appearance-preview-send" aria-hidden>
                    <ArrowUp size={14} strokeWidth={2.3} />
                  </span>
                </div>
              </div>
            </div>
          </section>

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
        </div>
      )}
      {section === 'privacy' && <>
        <div className="page-head"><div className="grow"><h1>数据与隐私</h1><p>本地优先，不收集使用数据。</p></div></div>
        <section className="card"><div className="card-row"><span className="grow"><b>讨论记录</b><small>项目、成员、讨论与用量仅保存在本机数据库，不会上传。</small></span></div>
          <div className="card-row"><span className="grow"><b>API Key</b><small>存放于系统钥匙串（不可用时仅留会话内存），不进入讨论记录、日志与导出文件。</small></span></div>
          <div className="card-row"><span className="grow"><b>模型请求</b><small>仅在讨论时向对应服务发送上下文；Key 仅发往确认过的官方地址。</small></span></div>
          <div className="card-row"><span className="grow"><b>演示成员</b><small>演示（Mock）不联网，回复为内置示例。</small></span></div></section>
      </>}
    </div></div>
    {wizard && <ConnectWizard api={api} providers={providers} rekey={wizard.rekey} onClose={() => { setWizard(undefined); changed(); }}
      onConnected={async input => { changed(); return onConnected?.(input); }} onStart={onStart} />}
  </div>;
}

/**
 * Centered frosted-glass Settings modal overlay (D189 stage-2): floats cleanly over active
 * discussion or home workspace without tearing away user context.
 */
export function SettingsModal({ open, onClose, ...props }: { open: boolean; onClose: () => void } & SettingsPageProps) {
  useReturnFocus(open);
  const modalRef = useRef<HTMLDivElement>(null);
  const scrimPointerDown = useRef(false);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      modalRef.current?.focus({ preventScroll: true });
    });
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onWindowKeyDown, true);
    };
  }, [open, onClose]);

  return (
    <SpringPresence>
      {open && (
        <motion.div
          className="settings-scrim"
          initial={isJsdomEnv ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12, ease: EASE_EMIL } }}
          transition={{ duration: 0.16 }}
          onPointerDown={event => { scrimPointerDown.current = event.target === event.currentTarget; }}
          onClick={event => {
            if (scrimPointerDown.current && event.target === event.currentTarget && !document.querySelector('dialog[open]')) {
              onClose();
            }
            scrimPointerDown.current = false;
          }}
        >
          <motion.div
            ref={modalRef}
            className="settings-modal"
            role="dialog"
            aria-modal="true"
            aria-label="设置"
            tabIndex={-1}
            initial={isJsdomEnv ? false : { opacity: 0, scale: 0.965, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={isJsdomEnv ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 6, transition: { duration: 0.12, ease: EASE_EMIL } }}
            transition={SPRING_POP}
            onKeyDown={event => {
              if (document.querySelector('dialog[open]')) return;
              if (event.key === 'Tab') trapTab(event, modalRef.current);
            }}
          >
            <IconButton
              icon={X}
              label="关闭设置"
              shortcut="Esc"
              tooltipSide="bottom"
              className="settings-close-btn"
              onClick={onClose}
            />
            <SettingsPage {...props} />
          </motion.div>
        </motion.div>
      )}
    </SpringPresence>
  );
}

/** 常用阵容 (D167): the members a new 独立讨论 starts with. The same member list a project has, with nothing else around it. */
function LineupPanel({ rooms, providers, readiness, onOpenServices, onRefreshModels, outputLimit }: {
  rooms?: RoomManagementApiContract;
  providers: readonly ProviderSummary[];
  readiness: readonly ProviderReadiness[] | undefined;
  onOpenServices: () => void;
  onRefreshModels?: (providerId: string) => Promise<void>;
  outputLimit?: OutputLimitSetting;
}) {
  const [lineup, setLineup] = useState<RoomConfiguration>(); const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    if (!rooms) { setFailed(true); return; }
    try { setLineup(await rooms.getLineup()); setFailed(false); } catch { setFailed(true); }
  }, [rooms]);
  useEffect(() => { void load(); }, [load]);
  const outputLimitCard = outputLimit ? (
    <section className="section lineup-advanced-section" aria-labelledby="lineup-advanced-head">
      <h2 id="lineup-advanced-head">高级讨论参数</h2>
      <p className="lead">平时不必改动；只有需要刻意压短或放长每位成员的发言篇幅时再调。</p>
      <div className="card lineup-advanced-card">
        <div className="card-row lineup-limit-row">
          <div className="grow">
            <b>单次发言上限</b>
            <small>每位成员单次最多输出 tokens（模型的思考也算在内），超限时可续写。</small>
          </div>
          <div className="lineup-limit-controls">
            <input
              className="input lineup-limit-input"
              aria-label="单次输出上限（token）"
              inputMode="numeric"
              value={outputLimit.value}
              aria-invalid={!outputLimit.valid}
              aria-describedby="lineup-output-limit-help"
              onChange={event => outputLimit.onChange(event.target.value)}
            />
            <span className="muted small">tokens</span>
            {outputLimit.onReset && outputLimit.value.trim() !== '8192' && (
              <Button size="sm" variant="quiet" onClick={outputLimit.onReset}>恢复默认</Button>
            )}
          </div>
        </div>
        {!outputLimit.valid ? (
          <p id="lineup-output-limit-help" className="field-error lineup-limit-note" role="alert">
            单次输出上限请输入 1 到 65536 之间的整数。
          </p>
        ) : (
          <p id="lineup-output-limit-help" className="field-help lineup-limit-note">默认 8192 tokens；会在开始下一场新讨论时生效。</p>
        )}
      </div>
    </section>
  ) : null;
  if (failed || !rooms) return <><div className="page-head"><div className="grow"><h1>常用阵容</h1></div></div>
    <p role="alert" className="field-error">常用阵容没有读出来。<button type="button" className="link-btn" onClick={() => void load()}>重试</button></p>{outputLimitCard}</>;
  if (!lineup) return <p role="status" className="muted">正在读取常用阵容…</p>;
  const fallback = defaultModelFor(providers, readiness);
  return <>
    <RoomPage variant="lineup" api={rooms} room={lineup} providers={providers} readiness={readiness} runs={[]}
      unsetModelText={fallback ? `没有指定模型 · 新讨论时用默认模型（${fallback.label}）` : '没有指定模型 · 新讨论开始前再选'}
      onNewDiscussion={() => {}} onOpenRun={() => {}} onOpenSettings={onOpenServices} onChanged={() => {}} onDeleted={() => {}} onRefreshModels={onRefreshModels} />
    {outputLimitCard}
  </>;
}
