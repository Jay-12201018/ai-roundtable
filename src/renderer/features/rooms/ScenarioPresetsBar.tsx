import { RotateCcw } from 'lucide-react';
import { SCENARIO_PRESETS, findScenarioPreset, type ScenarioPreset } from '../../../shared/scenarios';
import { cx } from '../../components/ui';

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
 * D185: four restrained roundtable scenario presets below the centered new-discussion composer.
 * Standalone switches the discussion's own roster & mode without touching the global lineup;
 * project discussions apply only the recommended mode & placeholder while preserving project members.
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

  return (
    <section className="scenario-wrap" aria-label="圆桌场景预设">
      <div className="scenario-head">
        <span className="scenario-label">场景预设</span>
        {standalone && activePreset && onRestoreLineup && (
          <button
            type="button"
            className="scenario-restore"
            disabled={locked}
            onClick={onRestoreLineup}
            title="恢复为你设置里的常用阵容与默认群聊模式（保留输入框里的内容）"
          >
            <RotateCcw aria-hidden size={12} />
            <span>恢复常用阵容</span>
          </button>
        )}
      </div>
      <div className="scenario-grid" role="group" aria-label="一键选择讨论场景">
        {SCENARIO_PRESETS.map(preset => {
          const selected = activePresetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={cx('scenario-card', selected && 'is-selected')}
              aria-pressed={selected}
              disabled={locked}
              title={`${preset.title}：${preset.subtitle}`}
              onClick={() => onSelect(preset)}
            >
              <span className="scenario-card-title">{preset.title}</span>
              <span className="scenario-card-sub">{preset.subtitle}</span>
            </button>
          );
        })}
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
      {!error && activePreset && standalone && (
        <p className="scenario-feedback small muted" role="status">
          <span>已切换为「{activePreset.title}」专属阵容与推荐方式，不改动你的常用阵容</span>
        </p>
      )}
    </section>
  );
}
