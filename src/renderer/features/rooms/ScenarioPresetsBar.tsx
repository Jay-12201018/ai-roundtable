import type { MouseEvent } from 'react';
import { Code2, FilePenLine, RotateCcw, Scale, ShieldAlert, type LucideIcon } from 'lucide-react';
import { SCENARIO_PRESETS, findScenarioPreset, type ScenarioPreset } from '../../../shared/scenarios';
import { Tooltip, cx } from '../../components/ui';

const PRESET_ICONS: Record<ScenarioPreset['id'], LucideIcon> = {
  'tech-review': Code2,
  'business-debate': Scale,
  'prd-polish': FilePenLine,
  'red-blue': ShieldAlert,
};

export type ScenarioPresetsBarProps = {
  activePresetId?: ScenarioPreset['id'];
  standalone: boolean;
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  onSelect: (preset: ScenarioPreset) => void;
  onRestoreLineup?: () => void;
  onSwitchToStandalone?: (preset: ScenarioPreset) => void;
  onClearNotice?: () => void;
};

/**
 * D185 / D189: Borderless soft-mist scenario pills with pointer-tracking spotlight glow.
 */
export function ScenarioPresetsBar({
  activePresetId,
  standalone,
  busy = false,
  disabled = false,
  error,
  onSelect,
  onRestoreLineup,
  onSwitchToStandalone,
  onClearNotice,
}: ScenarioPresetsBarProps) {
  const activePreset = activePresetId ? findScenarioPreset(activePresetId) : undefined;
  const locked = busy || disabled;

  const trackSpotlight = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty('--spot-x', `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty('--spot-y', `${event.clientY - rect.top}px`);
  };

  return (
    <section className="scenario-wrap" aria-label="圆桌场景预设">
      <div className="scenario-row">
        <div className="scenario-grid" role="group" aria-label="一键选择讨论场景">
          {SCENARIO_PRESETS.map(preset => {
            const selected = activePresetId === preset.id;
            const Icon = PRESET_ICONS[preset.id];
            return (
              <button
                key={preset.id}
                type="button"
                className={cx('scenario-card', selected && 'is-selected')}
                aria-pressed={selected}
                title={preset.subtitle}
                disabled={locked}
                onMouseMove={trackSpotlight}
                onClick={() => onSelect(preset)}
              >
                <span className="scenario-card-head">
                  <Icon aria-hidden size={14} strokeWidth={1.75} />
                  <span className="scenario-card-title">{preset.title}</span>
                </span>
                <span className="scenario-card-sub">{preset.subtitle}</span>
              </button>
            );
          })}
        </div>
        {standalone && activePreset && onRestoreLineup && (
          <Tooltip content="恢复常用阵容与默认群聊模式（保留输入内容）" side="bottom">
            <button
              type="button"
              className="scenario-restore"
              disabled={locked}
              onClick={onRestoreLineup}
            >
              <RotateCcw aria-hidden size={12} strokeWidth={1.8} />
              <span>恢复常用阵容</span>
            </button>
          </Tooltip>
        )}
      </div>
      {error && (
        <p className="scenario-feedback field-error" role="alert">
          {error}
        </p>
      )}
      {!error && activePreset && !standalone && (
        <p className="scenario-feedback small muted" role="status">
          <span>已套用「{activePreset.title}」讨论方式与提示，项目原有成员保持不变</span>
          {onSwitchToStandalone && (
            <button
              type="button"
              className="link-btn scenario-feedback-link"
              disabled={locked}
              onClick={() => onSwitchToStandalone(activePreset)}
            >
              改用独立讨论套用全套角色
            </button>
          )}
          {onClearNotice && (
            <button
              type="button"
              className="link-btn scenario-feedback-link"
              disabled={locked}
              onClick={onClearNotice}
            >
              恢复默认提示
            </button>
          )}
        </p>
      )}
    </section>
  );
}
