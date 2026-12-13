import { cloneElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { EASE_EMIL, SpringPresence } from './Motion';

type TriggerProps = {
  ref?: Ref<HTMLElement>;
  disabled?: boolean;
  onMouseEnter?: (event: React.MouseEvent<HTMLElement>) => void;
  onMouseLeave?: (event: React.MouseEvent<HTMLElement>) => void;
  onFocus?: (event: React.FocusEvent<HTMLElement>) => void;
  onBlur?: (event: React.FocusEvent<HTMLElement>) => void;
  onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
  'aria-describedby'?: string;
};

export type TooltipProps = {
  content?: ReactNode;
  shortcut?: string;
  side?: 'top' | 'bottom';
  delay?: number;
  children: ReactElement<TriggerProps>;
};

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === 'function') ref(value);
  else (ref as { current: T | null }).current = value;
}

/**
 * Minimal spring tooltip: dark charcoal tag, 7px radius, 12px typography, optional <kbd> shortcut,
 * 200ms hover delay, 140ms spring scale entrance, viewport-clamped portal (never clips or scrolls).
 */
export function Tooltip({ content, shortcut, side = 'top', delay = 200, children }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; actualSide: 'top' | 'bottom' }>({
    left: 0,
    top: 0,
    actualSide: side,
  });
  const anchorRef = useRef<HTMLElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tipId = useId();

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  const scheduleShow = useCallback((immediate = false) => {
    clearTimer();
    if (immediate || delay <= 0) {
      setOpen(true);
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      setOpen(true);
    }, delay);
  }, [clearTimer, delay]);

  useEffect(() => clearTimer, [clearTimer]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    const onScroll = () => hide();
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, hide]);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const bubble = bubbleRef.current;
    const bw = bubble?.offsetWidth ?? 140;
    const bh = bubble?.offsetHeight ?? 28;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const gap = 7;

    let actualSide: 'top' | 'bottom' = side;
    if (side === 'top' && rect.top - bh - gap < 8 && rect.bottom + bh + gap <= vh - 8) {
      actualSide = 'bottom';
    } else if (side === 'bottom' && rect.bottom + bh + gap > vh - 8 && rect.top - bh - gap >= 8) {
      actualSide = 'top';
    }

    const centerX = rect.left + rect.width / 2;
    const left = Math.max(8, Math.min(vw - bw - 8, centerX - bw / 2));
    const top = actualSide === 'top'
      ? Math.max(8, rect.top - bh - gap)
      : Math.min(vh - bh - 8, rect.bottom + gap);

    setCoords({ left, top, actualSide });
  }, [open, side, content, shortcut]);

  if (!content) return children;

  const childProps = children.props;
  const isDisabled = Boolean(childProps.disabled);
  const existingDescribedBy = childProps['aria-describedby'];
  const describedBy = open
    ? [existingDescribedBy, tipId].filter(Boolean).join(' ')
    : existingDescribedBy;

  const portal = typeof document !== 'undefined' ? createPortal(
    <SpringPresence>
      {open && (
        <motion.div
          ref={bubbleRef}
          id={tipId}
          role="tooltip"
          className="tt-bubble"
          data-side={coords.actualSide}
          style={{ left: coords.left, top: coords.top }}
          initial={{ opacity: 0, scale: 0.94, y: coords.actualSide === 'top' ? 3 : -3 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: coords.actualSide === 'top' ? 2 : -2 }}
          transition={{ duration: 0.14, ease: EASE_EMIL }}
        >
          <span className="tt-text">{content}</span>
          {shortcut && <kbd className="tt-kbd">{shortcut}</kbd>}
        </motion.div>
      )}
    </SpringPresence>,
    document.body,
  ) : null;

  const trigger = cloneElement(children, {
    ref: (node: HTMLElement | null) => {
      anchorRef.current = node;
      assignRef(childProps.ref, node);
    },
    ...(describedBy ? { 'aria-describedby': describedBy } : {}),
    onMouseEnter: event => {
      if (!isDisabled) scheduleShow(false);
      childProps.onMouseEnter?.(event);
    },
    onMouseLeave: event => {
      hide();
      childProps.onMouseLeave?.(event);
    },
    onFocus: event => {
      if (!isDisabled && event.target.matches?.(':focus-visible')) scheduleShow(true);
      childProps.onFocus?.(event);
    },
    onBlur: event => {
      hide();
      childProps.onBlur?.(event);
    },
    onPointerDown: event => {
      hide();
      childProps.onPointerDown?.(event);
    },
  });

  return (
    <>
      {trigger}
      {portal}
    </>
  );
}
