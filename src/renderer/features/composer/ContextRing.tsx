import type { ContextPressure } from '../../../shared/schemas/summary';
import { Tooltip, cx } from '../../components/ui';

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    const k = tokens / 1000;
    const text = k >= 100 ? Math.round(k).toString() : k.toFixed(1).replace(/\.0$/u, '');
    return `${text}k`;
  }
  return String(tokens);
}

/**
 * Claude-Code-style subtle SVG context watermark ring embedded next to the composer send button (D189).
 * Renders nothing when no pressure reading is available yet.
 */
export function ContextRing({
  pressure,
  panelOpen,
  onTogglePanel,
}: {
  pressure?: ContextPressure;
  panelOpen?: boolean;
  onTogglePanel?: () => void;
}) {
  if (!pressure || pressure.inputBudgetTokens <= 0) return null;

  const rawPercent = Math.round((pressure.usedTokens / Math.max(1, pressure.inputBudgetTokens)) * 100);
  const percent = Math.max(0, Math.min(100, rawPercent));
  const isOver = percent >= 90 || pressure.level === 'over' || pressure.omittedMessages > 0;
  const isNear = !isOver && (percent >= 70 || pressure.level === 'near');
  const tone = isOver ? 'is-over' : isNear ? 'is-near' : 'is-ok';

  // Ensure even low non-zero pressure (e.g. 2%-3%) draws a crisp visible progress arc.
  const visualPercent = percent > 0 ? Math.max(4, percent) : 0;
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - visualPercent / 100);

  const usedCompact = formatCompactTokens(pressure.usedTokens);
  const budgetCompact = formatCompactTokens(pressure.inputBudgetTokens);
  const statusSuffix = isOver ? ' · 建议生成摘要' : isNear ? ' · 水位偏高' : '';
  const tip = `上下文已用 ${usedCompact} / ${budgetCompact} (${percent}%)${statusSuffix} · 点击查看本场信息`;

  return (
    <Tooltip content={tip} side="top">
      <button
        type="button"
        className={cx('context-ring-btn', tone, panelOpen && 'is-open')}
        data-run-panel-toggle="true"
        aria-label={`上下文水位 ${percent}%`}
        aria-expanded={panelOpen}
        onClick={onTogglePanel}
      >
        <svg className="context-ring-svg" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
          <circle className="context-ring-track" cx="11" cy="11" r={radius} fill="none" strokeWidth="2.2" />
          {visualPercent > 0 && (
            <circle
              className="context-ring-arc"
              cx="11"
              cy="11"
              r={radius}
              fill="none"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 11 11)"
            />
          )}
        </svg>
        <span className="sr-only tabular">上下文已用 {percent}%</span>
      </button>
    </Tooltip>
  );
}
