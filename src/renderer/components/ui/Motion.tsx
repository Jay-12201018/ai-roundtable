import type { ReactNode } from 'react';
import { AnimatePresence, motion, type HTMLMotionProps } from 'motion/react';

export const SPRING_SNAPPY = { type: 'spring', stiffness: 520, damping: 38, mass: 0.8 } as const;
export const SPRING_GENTLE = { type: 'spring', stiffness: 420, damping: 34, mass: 0.9 } as const;
export const SPRING_POP = { type: 'spring', stiffness: 560, damping: 34, mass: 0.7 } as const;
export const EASE_EMIL = [0.16, 1, 0.3, 1] as const;

export const isJsdomEnv = typeof navigator !== 'undefined' && /jsdom/iu.test(navigator.userAgent || '');

/**
 * Wraps AnimatePresence in real browser/Electron runtimes while unmounting synchronously in jsdom
 * so synchronous React Testing Library assertions never see transient exiting nodes.
 */
export function SpringPresence({
  children,
  mode = 'sync',
}: {
  children: ReactNode;
  mode?: 'sync' | 'wait' | 'popLayout';
}) {
  if (isJsdomEnv) return <>{children}</>;
  return <AnimatePresence initial={false} mode={mode}>{children}</AnimatePresence>;
}

/** Shared layoutId sliding capsule for segmented switches, tabs, and sidebar nav items. */
export function SlidingPill({
  layoutId,
  className,
}: {
  layoutId: string;
  className?: string;
}) {
  const cls = className ? `sliding-pill ${className}` : 'sliding-pill';
  if (isJsdomEnv) return <span className={cls} aria-hidden />;
  return (
    <motion.span
      layoutId={layoutId}
      className={cls}
      transition={SPRING_SNAPPY}
      aria-hidden
    />
  );
}

/** Subtle luminous left-to-right sweep over active thinking/blind/synthesis text. */
export function ShimmerText({
  children,
  className,
  as = 'span',
}: {
  children: ReactNode;
  className?: string;
  as?: 'span' | 'b';
}) {
  const Tag = as;
  return <Tag className={className ? `shimmer-text ${className}` : 'shimmer-text'}>{children}</Tag>;
}

/** Crisp 160ms Emil-curve scale+fade container for dropdowns and popovers. */
export function PopoverMotion({
  children,
  origin = 'bottom',
  className,
  ...rest
}: HTMLMotionProps<'div'> & { origin?: 'top' | 'bottom' }) {
  const yOffset = origin === 'top' ? -5 : 5;
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.96, y: yOffset }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97, y: yOffset * 0.6 }}
      transition={{ duration: 0.16, ease: EASE_EMIL }}
      className={className}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

/** Smooth height + opacity transition for collapsible sections (200ms). */
export function CollapseMotion({
  children,
  className,
  id,
}: HTMLMotionProps<'div'>) {
  if (isJsdomEnv) {
    return <div id={id} className={className}>{children as ReactNode}</div>;
  }
  return (
    <motion.div
      id={id}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.2, ease: EASE_EMIL }}
      style={{ overflow: 'hidden' }}
      className={className}
    >
      {children}
    </motion.div>
  );
}
