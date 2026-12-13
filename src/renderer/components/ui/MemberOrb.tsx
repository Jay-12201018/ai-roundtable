import type { CSSProperties } from 'react';
import { cx } from './cx';

export type MemberOrbTone = 'mist-blue' | 'moss-green' | 'violet' | 'terracotta' | 'amber' | 'slate-teal';
export type MemberOrbSize = 'xs' | 'sm' | 'md' | 'lg';

export const MEMBER_ORB_TONES: readonly MemberOrbTone[] = [
  'mist-blue',
  'moss-green',
  'violet',
  'terracotta',
  'amber',
  'slate-teal',
];

const CANONICAL_TONE_BY_NAME: Record<string, MemberOrbTone> = {
  '林舟': 'mist-blue',
  '阿哲': 'moss-green',
  '小雨': 'violet',
  '顾言': 'mist-blue',
  '阿成': 'terracotta',
  '老陆': 'amber',
  '老周': 'slate-teal',
  '小唐': 'moss-green',
  '苏苏': 'violet',
  '起草者': 'mist-blue',
  '审查者': 'moss-green',
  '综合者': 'violet',
};

/** Resolves a stable, harmonious fluid-mist palette tone for a member name (or explicit fallback index). */
export function memberOrbTone(name: string, index?: number): MemberOrbTone {
  const cleaned = name.trim();
  if (cleaned && cleaned in CANONICAL_TONE_BY_NAME) {
    return CANONICAL_TONE_BY_NAME[cleaned]!;
  }
  if (cleaned) {
    let hash = 0;
    for (let i = 0; i < cleaned.length; i += 1) {
      hash = (hash * 31 + cleaned.charCodeAt(i)) >>> 0;
    }
    return MEMBER_ORB_TONES[hash % MEMBER_ORB_TONES.length]!;
  }
  if (typeof index === 'number' && Number.isFinite(index)) {
    return MEMBER_ORB_TONES[Math.abs(Math.trunc(index)) % MEMBER_ORB_TONES.length]!;
  }
  return 'mist-blue';
}

export type MemberOrbProps = {
  name: string;
  size?: MemberOrbSize;
  speaking?: boolean;
  interactive?: boolean;
  index?: number;
  tone?: MemberOrbTone;
  className?: string;
  style?: CSSProperties;
};

/**
 * Luminous liquid-glass orb identifying each Roundtable colleague.
 * Always paired with visible member names in UI; colour serves purely as atmospheric craft.
 */
export function MemberOrb({
  name,
  size = 'md',
  speaking = false,
  interactive = false,
  index,
  tone,
  className,
  style,
}: MemberOrbProps) {
  const resolvedTone = tone ?? memberOrbTone(name, index);
  return (
    <span
      className={cx(
        'member-orb',
        `is-${size}`,
        `tone-${resolvedTone}`,
        speaking && 'is-speaking',
        interactive && 'is-interactive',
        className,
      )}
      data-member-orb=""
      data-member-name={name}
      data-orb-tone={resolvedTone}
      data-speaking={speaking ? 'true' : undefined}
      style={style}
      aria-hidden="true"
    >
      <span className="member-orb-core" />
      {speaking && <span className="member-orb-wave" />}
    </span>
  );
}
