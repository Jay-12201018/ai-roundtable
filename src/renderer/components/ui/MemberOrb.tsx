import type { CSSProperties } from 'react';
import {
  BadgeCheck,
  Blocks,
  Code2,
  Compass,
  Crosshair,
  Eye,
  FileCheck2,
  Gavel,
  GitBranch,
  Layers,
  PenLine,
  Scale,
  SearchCheck,
  Shield,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';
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
  // 默认阵容（常用阵容）
  '产品': 'mist-blue',
  '工程': 'moss-green',
  '总结': 'violet',
  // 其余内置角色模板
  '起草': 'terracotta',
  '审查': 'amber',
  '反方': 'slate-teal',
  '事实核查': 'moss-green',
  '体验': 'violet',
  // 内置场景预设
  '架构师': 'mist-blue',
  '安全与性能审计': 'moss-green',
  '研发负责人': 'violet',
  '增长与商业': 'terracotta',
  '风控与财务': 'slate-teal',
  '决策拍板': 'amber',
  '起草主笔': 'mist-blue',
  '挑刺审查': 'moss-green',
  '定稿综合': 'violet',
  '蓝方主建': 'mist-blue',
  '红方渗透': 'terracotta',
  '复盘裁判': 'violet',
  // 被动兼容历史讨论中的老成员光球颜色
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

const CANONICAL_ICON_BY_NAME: Record<string, LucideIcon> = {
  // 默认阵容（常用阵容）
  '产品': Compass,
  '工程': Code2,
  '总结': Layers,
  // 其余内置角色模板
  '起草': PenLine,
  '审查': SearchCheck,
  '反方': Scale,
  '事实核查': BadgeCheck,
  '体验': Eye,
  // 内置场景预设
  '架构师': Blocks,
  '安全与性能审计': ShieldCheck,
  '研发负责人': GitBranch,
  '增长与商业': TrendingUp,
  '风控与财务': ShieldAlert,
  '决策拍板': Gavel,
  '起草主笔': PenLine,
  '挑刺审查': SearchCheck,
  '定稿综合': FileCheck2,
  '蓝方主建': Shield,
  '红方渗透': Crosshair,
  '复盘裁判': Scale,
  // 被动兼容历史讨论中的老成员徽标
  '林舟': Compass,
  '阿哲': Code2,
  '小雨': Layers,
  '顾言': Blocks,
  '阿成': PenLine,
  '老陆': Scale,
  '老周': ShieldAlert,
  '小唐': BadgeCheck,
  '苏苏': Eye,
  '起草者': PenLine,
  '审查者': SearchCheck,
  '综合者': FileCheck2,
};

function firstGlyph(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return '';
  return Array.from(cleaned)[0] ?? '';
}

/**
 * macOS frosted geometric identity badge for each Roundtable colleague (D195).
 * Always paired with visible member names in UI; colour serves purely as restrained visual cue.
 * - xs / sm: solid-tinted mini rounded badge without text (avoids blurry micro-glyphs).
 * - md: low-saturation superellipse with centered single glyph rendered via ::after attr(data-orb-glyph)
 *   so parent DOM textContent / getByText assertions stay untouched.
 * - lg: frosted rounded badge with a crisp 18px linear role icon (falling back to ::after glyph for custom names).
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
  const cleaned = name.trim();
  const RoleIcon = size === 'lg' && cleaned ? CANONICAL_ICON_BY_NAME[cleaned] : undefined;
  const glyph = size === 'md' || (size === 'lg' && !RoleIcon) ? firstGlyph(name) : '';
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
      <span className="member-orb-core" data-orb-glyph={glyph || undefined}>
        {RoleIcon && <RoleIcon className="member-orb-icon" size={18} strokeWidth={1.75} aria-hidden="true" />}
      </span>
      {speaking && <span className="member-orb-wave" />}
    </span>
  );
}
