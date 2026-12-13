import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Brain, Check, ChevronDown } from 'lucide-react';
import type { ProviderReadiness, ProviderSummary } from '../../../shared/contracts/configuration';
import { reasoningEffortSchema, type ReasoningEffort } from '../../../shared/schemas/provider';
import { catalogServiceAt, reasoningBodyOf, serviceCatalog, type CatalogService } from '../../../shared/serviceCatalog';
import { cx, PopoverMotion, SpringPresence, Tooltip, useDismiss } from '../../components/ui';

export const REASONING_EFFORT_STORAGE_KEY = 'roundtable.reasoningEffort';

export type ReasoningEffortOption = {
  value: ReasoningEffort;
  label: string;
  shortLabel: string;
  note: string;
};

export const REASONING_EFFORT_OPTIONS: readonly ReasoningEffortOption[] = [
  { value: 'auto', label: '自动（默认）', shortLabel: '自动', note: '群聊简短接话跳过思考，其余按模型默认' },
  { value: 'off', label: '关闭（直答）', shortLabel: '关闭', note: '不展开推理过程，直接给出回答' },
  { value: 'low', label: '低', shortLabel: '低', note: '轻量推理，兼顾响应速度' },
  { value: 'medium', label: '中', shortLabel: '中', note: '均衡推理深度与消耗' },
  { value: 'high', label: '高', shortLabel: '高', note: '较深推理，适合复杂分析' },
  { value: 'xhigh', label: '极高', shortLabel: '极高', note: '高强度深度推演' },
  { value: 'max', label: '最高', shortLabel: '最高', note: '启用模型最大推理档位' },
];

const OPTION_BY_VALUE = new Map(REASONING_EFFORT_OPTIONS.map(option => [option.value, option]));

export function reasoningEffortShortLabel(effort: ReasoningEffort): string {
  return OPTION_BY_VALUE.get(effort)?.shortLabel ?? '自动';
}

export function reasoningEffortFullLabel(effort: ReasoningEffort): string {
  return OPTION_BY_VALUE.get(effort)?.label ?? '自动（默认）';
}

export function readRememberedReasoningEffort(): ReasoningEffort {
  try {
    const raw = localStorage.getItem(REASONING_EFFORT_STORAGE_KEY);
    const parsed = reasoningEffortSchema.safeParse(raw);
    return parsed.success ? parsed.data : 'auto';
  } catch {
    return 'auto';
  }
}

export function writeRememberedReasoningEffort(value: ReasoningEffort): void {
  try {
    localStorage.setItem(REASONING_EFFORT_STORAGE_KEY, value);
  } catch {
    /* The choice still applies to this window. */
  }
}

export type ReasoningEffortTarget = {
  name: string;
  service?: CatalogService;
  modelId: string | null;
};

/** Resolves the built-in catalog service for a room/run member, matching Main's baseUrl rule when readiness is loaded. */
export function catalogServiceForMember(
  member: { providerId: string | null; modelId: string | null },
  providers?: readonly ProviderSummary[],
  readiness?: readonly ProviderReadiness[],
): CatalogService | undefined {
  if (!member.providerId || !member.modelId || member.modelId === 'mock') return undefined;
  const provider = providers?.find(item => item.id === member.providerId);
  if (provider?.kind === 'mock') return undefined;
  const row = readiness?.find(item => item.providerId === member.providerId);
  if (row?.baseUrl) return catalogServiceAt(serviceCatalog, row.baseUrl);
  if (row && row.baseUrl === null) return undefined;
  // When readiness is unavailable (e.g. RunSnapshot-only views), infer from catalog model IDs/patterns.
  const modelId = member.modelId;
  return serviceCatalog.find(service => service.models.some(model => model.id === modelId))
    ?? serviceCatalog.find(service => service.modelPattern.test(modelId));
}

export function reasoningCompatibilityHint(
  effort: ReasoningEffort,
  targets: readonly ReasoningEffortTarget[] | undefined,
  readinessKnown = true,
): { text: string; warn: boolean } {
  if (effort === 'auto') {
    return { text: '自动模式：将按各服务默认处理（群聊简短接话自动跳过思考）', warn: false };
  }
  if (!readinessKnown) {
    return { text: '正在检查成员模型支持情况…', warn: false };
  }
  if (!targets || targets.length === 0) {
    return { text: '将按各服务官方协议发送（不支持的模型按默认处理）', warn: false };
  }
  const realTargets = targets.filter(target => Boolean(target.modelId && target.modelId !== 'mock'));
  if (realTargets.length === 0) {
    return { text: '当前为演示模型，不支持调节思考强度，将按默认示例回复', warn: true };
  }
  const unsupported = realTargets.filter(target => reasoningBodyOf(target.service, target.modelId!, effort).unsupported);
  if (unsupported.length === 0) {
    return { text: '当前成员均支持此档位，将按各服务官方协议发送', warn: false };
  }
  if (unsupported.length < realTargets.length) {
    return { text: `部分成员不支持此档位，将按模型默认处理（${unsupported.map(member => member.name).join('、')}）`, warn: true };
  }
  return {
    text: realTargets.length === 1
      ? `${unsupported[0]!.name} 所用模型不支持此档位，将按模型默认处理`
      : '部分成员不支持此档位（当前成员均不支持），将按模型默认处理',
    warn: true,
  };
}

export function ReasoningEffortPicker({
  value,
  onChange,
  targets,
  readinessKnown = true,
  disabled = false,
}: {
  value: ReasoningEffort;
  onChange: (value: ReasoningEffort) => void;
  targets?: readonly ReasoningEffortTarget[];
  readinessKnown?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, REASONING_EFFORT_OPTIONS.findIndex(option => option.value === value)));
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const suppressHoverUntilRef = useRef(0);
  const menuId = useId();

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  const dismissClose = useCallback(() => close(false), [close]);
  useDismiss(open, dismissClose, [rootRef]);

  useEffect(() => {
    if (!open) {
      lastPointerRef.current = null;
      return;
    }
    suppressHoverUntilRef.current = Date.now() + 240;
    const selected = Math.max(0, REASONING_EFFORT_OPTIONS.findIndex(option => option.value === value));
    setActiveIndex(selected);
    optionRefs.current[selected]?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => {
      optionRefs.current[selected]?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, value]);

  const commit = (next: ReasoningEffort) => {
    onChange(next);
    close(true);
  };

  const moveActive = (delta: number) => {
    const nextIndex = (activeIndex + delta + REASONING_EFFORT_OPTIONS.length) % REASONING_EFFORT_OPTIONS.length;
    setActiveIndex(nextIndex);
    optionRefs.current[nextIndex]?.focus();
  };

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !disabled) {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      optionRefs.current[0]?.focus();
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      const last = REASONING_EFFORT_OPTIONS.length - 1;
      setActiveIndex(last);
      optionRefs.current[last]?.focus();
      return;
    }
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const option = REASONING_EFFORT_OPTIONS[activeIndex];
      if (option && document.activeElement !== triggerRef.current) {
        event.preventDefault();
        commit(option.value);
      }
    }
  };

  const current = OPTION_BY_VALUE.get(value) ?? REASONING_EFFORT_OPTIONS[0]!;
  const previewEffort = open ? (REASONING_EFFORT_OPTIONS[activeIndex]?.value ?? value) : value;
  const hint = reasoningCompatibilityHint(previewEffort, targets, readinessKnown);
  const selectedHint = reasoningCompatibilityHint(value, targets, readinessKnown);

  return (
    <div ref={rootRef} className="effort-picker" onKeyDown={onRootKeyDown}>
      <Tooltip content={`思考深度：${selectedHint.text}`}>
        <button
          ref={triggerRef}
          type="button"
          className={cx('chip', 'effort-trigger', value !== 'auto' && 'is-on', selectedHint.warn && value !== 'auto' && 'is-warn')}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          aria-label={`思考强度：${current.shortLabel}`}
          disabled={disabled}
          onClick={() => setOpen(prev => !prev)}
        >
          <Brain aria-hidden size={15} />
          <span>{current.shortLabel}</span>
          <ChevronDown aria-hidden size={12} />
        </button>
      </Tooltip>
      <SpringPresence>
        {open && (
          <PopoverMotion id={menuId} className="popover effort-pop" role="listbox" aria-label="思考强度" tabIndex={-1}>
            <h4>思考强度</h4>
            <div className="effort-list">
              {REASONING_EFFORT_OPTIONS.map((option, index) => {
                const selected = option.value === value;
                const active = index === activeIndex;
                return (
                  <button
                    key={option.value}
                    ref={node => { optionRefs.current[index] = node; }}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    tabIndex={active ? 0 : -1}
                    className={cx('effort-item', active && 'is-active', selected && 'is-selected')}
                    onMouseMove={event => {
                      const prev = lastPointerRef.current;
                      const moved = prev ? (prev.x !== event.clientX || prev.y !== event.clientY) : Date.now() >= suppressHoverUntilRef.current;
                      lastPointerRef.current = { x: event.clientX, y: event.clientY };
                      if (moved && index !== activeIndex) setActiveIndex(index);
                    }}
                    onClick={() => commit(option.value)}
                  >
                    <span className="effort-item-main">
                      <span className="effort-item-title">{option.label}</span>
                      <small className="effort-item-note">{option.note}</small>
                    </span>
                    {selected && <Check aria-hidden size={14} className="effort-check" />}
                  </button>
                );
              })}
            </div>
            <p className={cx('pop-foot', 'effort-foot', hint.warn && 'is-warn')} aria-live="polite">
              {hint.text}
            </p>
          </PopoverMotion>
        )}
      </SpringPresence>
    </div>
  );
}
