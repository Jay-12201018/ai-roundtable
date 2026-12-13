import { useEffect, useState } from 'react';

export type Theme = 'system' | 'light' | 'dark';
export type AccentTheme = 'terracotta' | 'indigo' | 'ocean' | 'moss' | 'violet' | 'graphite';
export type SurfaceTheme = 'pure' | 'cool' | 'deep';

export const DEFAULT_THEME: Theme = 'light';
export const DEFAULT_ACCENT: AccentTheme = 'terracotta';
export const DEFAULT_SURFACE: SurfaceTheme = 'pure';

export const themeLabels: Record<Theme, string> = { system: '跟随系统', light: '浅色', dark: '深色' };

export const accentPresets: ReadonlyArray<{
  id: AccentTheme;
  label: string;
  swatchLight: string;
  swatchDark: string;
}> = [
  { id: 'terracotta', label: '陶土', swatchLight: '#B8421B', swatchDark: '#F0835A' },
  { id: 'indigo', label: '靛蓝', swatchLight: '#4338CA', swatchDark: '#818CF8' },
  { id: 'ocean', label: '海蓝', swatchLight: '#0369A1', swatchDark: '#38BDF8' },
  { id: 'moss', label: '苔绿', swatchLight: '#15803D', swatchDark: '#4ADE80' },
  { id: 'violet', label: '紫罗兰', swatchLight: '#6D28D9', swatchDark: '#A78BFA' },
  { id: 'graphite', label: '石墨', swatchLight: '#27272A', swatchDark: '#E4E4E7' },
];

export const surfacePresets: ReadonlyArray<{
  id: SurfaceTheme;
  label: string;
  note: string;
}> = [
  { id: 'pure', label: '纯白', note: '纯中性白 / 曜石深炭' },
  { id: 'cool', label: '冷灰', note: '静谧冷灰 / 午夜蓝灰' },
  { id: 'deep', label: '极夜', note: '深邃对比 / 极夜纯黑' },
];

const THEME_KEY = 'roundtable.theme';
const ACCENT_KEY = 'roundtable.accent';
const SURFACE_KEY = 'roundtable.surface';

const VALID_ACCENTS = new Set<AccentTheme>(['terracotta', 'indigo', 'ocean', 'moss', 'violet', 'graphite']);
const VALID_SURFACES = new Set<SurfaceTheme>(['pure', 'cool', 'deep']);

export function readStoredTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'dark' || saved === 'light' || saved === 'system' ? saved : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function readStoredAccent(): AccentTheme {
  try {
    const saved = localStorage.getItem(ACCENT_KEY) as AccentTheme | null;
    return saved && VALID_ACCENTS.has(saved) ? saved : DEFAULT_ACCENT;
  } catch {
    return DEFAULT_ACCENT;
  }
}

export function readStoredSurface(): SurfaceTheme {
  try {
    const saved = localStorage.getItem(SURFACE_KEY) as SurfaceTheme | null;
    return saved && VALID_SURFACES.has(saved) ? saved : DEFAULT_SURFACE;
  } catch {
    return DEFAULT_SURFACE;
  }
}

/** Detects desktop macOS (excluding jsdom test environments) for hiddenInset titlebar & vibrancy framing. */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/jsdom/iu.test(ua)) return false;
  const navWithUaData = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = navWithUaData.userAgentData?.platform || navigator.platform || ua;
  return /mac/iu.test(platform);
}

/** Synchronously injects theme, accent, surface, and platform attributes on first paint to eliminate FOUC. */
export function applyInitialAppearance(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = readStoredTheme();
  root.dataset.accent = readStoredAccent();
  root.dataset.surface = readStoredSurface();
  if (isMacPlatform()) root.dataset.platform = 'mac';
  else delete root.dataset.platform;
}

/** Light (default pure-white) / Dark / System theme mode persisted in localStorage. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readStoredTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (isMacPlatform()) document.documentElement.dataset.platform = 'mac';
    else delete document.documentElement.dataset.platform;
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* Appearance still applies for this window. */ }
  }, [theme]);
  return [theme, setTheme] as const;
}

/** Accent colour preference persisted in localStorage and applied via data-accent. */
export function useAccentTheme() {
  const [accent, setAccent] = useState<AccentTheme>(readStoredAccent);
  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    try { localStorage.setItem(ACCENT_KEY, accent); } catch { /* Appearance still applies for this window. */ }
  }, [accent]);
  return [accent, setAccent] as const;
}

/** Surface tone preference persisted in localStorage and applied via data-surface. */
export function useSurfaceTheme() {
  const [surface, setSurface] = useState<SurfaceTheme>(readStoredSurface);
  useEffect(() => {
    document.documentElement.dataset.surface = surface;
    try { localStorage.setItem(SURFACE_KEY, surface); } catch { /* Appearance still applies for this window. */ }
  }, [surface]);
  return [surface, setSurface] as const;
}

/** The window's usable width, in CSS pixels after zoom; the layout folds at 1280 and 1024 (README「响应式折叠规则」). */
export type Layout = 'wide' | 'medium' | 'narrow';
export const layoutFor = (width: number): Layout => width >= 1280 ? 'wide' : width >= 1024 ? 'medium' : 'narrow';
export function useLayout(): Layout {
  const [layout, setLayout] = useState<Layout>(() => layoutFor(window.innerWidth));
  useEffect(() => {
    const update = () => setLayout(layoutFor(window.innerWidth));
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return layout;
}
