import { useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemberOrb, memberOrbTone } from '../../../src/renderer/components/ui/MemberOrb';
import { ContextRing } from '../../../src/renderer/features/composer/ContextRing';
import { SettingsModal, SettingsPage } from '../../../src/renderer/features/settings';
import { RoundtableSeats, Topbar } from '../../../src/renderer/features/shell/Topbar';
import { NextStepBar } from '../../../src/renderer/features/timeline';
import {
  DEFAULT_ACCENT,
  DEFAULT_SURFACE,
  DEFAULT_THEME,
  accentPresets,
  applyInitialAppearance,
  readStoredAccent,
  readStoredSurface,
  readStoredTheme,
  surfacePresets,
  useAccentTheme,
  useSurfaceTheme,
  useTheme,
  type Theme,
} from '../../../src/renderer/theme/useTheme';
import type { ProviderConfiguration, ProviderReadiness, ProviderSettingsApiContract, ProviderSummary } from '../../../src/shared/contracts/configuration';

const at = '2026-12-01T00:00:00.000Z';
const mockConfig: ProviderConfiguration = {
  id: 'mk',
  name: '演示（Mock）',
  kind: 'mock',
  baseUrl: null,
  enabled: true,
  isDefault: true,
  defaultModelId: 'mock',
  customModels: [],
  keyReference: null,
  createdAt: at,
  updatedAt: at,
};
const mockSummary: ProviderSummary = {
  id: mockConfig.id,
  name: mockConfig.name,
  kind: mockConfig.kind,
  enabled: true,
  isDefault: true,
  defaultModelId: 'mock',
  customModels: [],
  configurationValid: true,
  hasStoredKey: false,
};

function makeSettingsApi(): ProviderSettingsApiContract {
  const readiness: ProviderReadiness[] = [
    {
      providerId: 'mk',
      keyState: 'none',
      supported: true,
      baseUrl: null,
      models: [{ modelId: 'mock', contextWindowTokens: 128000, maxOutputTokens: 8192, usable: true, blockedBy: null }],
    },
  ];
  return {
    listProviderSummaries: vi.fn(async () => [mockSummary]),
    getProviderConfiguration: vi.fn(async () => structuredClone(mockConfig)),
    getProviderKeyState: vi.fn(),
    getKeyStorageStatus: vi.fn(async () => ({ mode: 'secure', backend: 'test', persistent: true, message: '密钥将使用系统安全存储持久化。' } as const)),
    createProvider: vi.fn(),
    updateProvider: vi.fn(),
    deleteProvider: vi.fn(),
    setKey: vi.fn(),
    deleteKey: vi.fn(),
    testConnection: vi.fn(),
    listModelReadiness: vi.fn(async () => readiness),
  };
}

function resetAppearanceDom() {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.accent;
  delete document.documentElement.dataset.surface;
  delete document.documentElement.dataset.platform;
}

describe('v1.1 外观定制、流光光球与圆桌席位 (7G-1)', () => {
  beforeEach(() => {
    resetAppearanceDom();
  });

  afterEach(() => {
    cleanup();
    resetAppearanceDom();
  });

  it('defaults to pure neutral light + terracotta + pure and persists custom accent/surface selections', () => {
    expect(DEFAULT_THEME).toBe('light');
    expect(DEFAULT_ACCENT).toBe('terracotta');
    expect(DEFAULT_SURFACE).toBe('pure');
    expect(readStoredTheme()).toBe('light');
    expect(readStoredAccent()).toBe('terracotta');
    expect(readStoredSurface()).toBe('pure');

    applyInitialAppearance();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.dataset.accent).toBe('terracotta');
    expect(document.documentElement.dataset.surface).toBe('pure');

    const themeHook = renderHook(() => useTheme());
    const accentHook = renderHook(() => useAccentTheme());
    const surfaceHook = renderHook(() => useSurfaceTheme());

    expect(themeHook.result.current[0]).toBe('light');
    expect(accentHook.result.current[0]).toBe('terracotta');
    expect(surfaceHook.result.current[0]).toBe('pure');

    act(() => {
      themeHook.result.current[1]('dark');
      accentHook.result.current[1]('indigo');
      surfaceHook.result.current[1]('cool');
    });

    expect(localStorage.getItem('roundtable.theme')).toBe('dark');
    expect(localStorage.getItem('roundtable.accent')).toBe('indigo');
    expect(localStorage.getItem('roundtable.surface')).toBe('cool');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.accent).toBe('indigo');
    expect(document.documentElement.dataset.surface).toBe('cool');

    localStorage.setItem('roundtable.theme', 'invalid-value');
    localStorage.setItem('roundtable.accent', 'invalid-accent');
    localStorage.setItem('roundtable.surface', 'invalid-surface');
    expect(readStoredTheme()).toBe('light');
    expect(readStoredAccent()).toBe('terracotta');
    expect(readStoredSurface()).toBe('pure');
  });

  it('renders SettingsPage appearance customizer, updates all presets live, and resets to defaults', async () => {
    const api = makeSettingsApi();
    function Wrapper() {
      const [theme, setTheme] = useState<Theme>('light');
      const [accent, setAccent] = useAccentTheme();
      const [surface, setSurface] = useSurfaceTheme();
      return (
        <SettingsPage
          api={api}
          providers={[mockSummary]}
          providerLoadState="ready"
          onProvidersChanged={() => {}}
          theme={theme}
          setTheme={setTheme}
          accent={accent}
          setAccent={setAccent}
          surface={surface}
          setSurface={setSurface}
          section="appearance"
          onSection={() => {}}
        />
      );
    }

    render(<Wrapper />);
    await waitFor(() => expect(api.listModelReadiness).toHaveBeenCalled());

    expect(screen.getByText('当前为默认纯白配色')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '恢复默认' })).toBeNull();
    const preview = screen.getByRole('region', { name: '实时预览' });
    expect(preview).toBeTruthy();
    for (const roleName of ['产品', '工程', '总结']) {
      expect(within(preview).getByText(roleName)).toBeTruthy();
    }
    for (const legacyName of ['林舟', '阿哲', '小雨']) {
      expect(within(preview).queryByText(legacyName)).toBeNull();
    }

    const accentGroup = screen.getByRole('group', { name: '强调色' });
    expect(accentPresets).toHaveLength(6);
    for (const preset of accentPresets) {
      fireEvent.click(within(accentGroup).getByRole('button', { name: preset.label }));
      expect(document.documentElement.dataset.accent).toBe(preset.id);
      expect(localStorage.getItem('roundtable.accent')).toBe(preset.id);
    }

    const surfaceGroup = screen.getByRole('region', { name: '界面底色设置' });
    expect(surfacePresets).toHaveLength(3);
    for (const preset of surfacePresets) {
      fireEvent.click(within(surfaceGroup).getByRole('button', { name: preset.label }));
      expect(document.documentElement.dataset.surface).toBe(preset.id);
      expect(localStorage.getItem('roundtable.surface')).toBe(preset.id);
    }

    fireEvent.click(within(accentGroup).getByRole('button', { name: '靛蓝' }));
    fireEvent.click(within(surfaceGroup).getByRole('button', { name: '冷灰' }));
    fireEvent.click(within(screen.getByRole('group', { name: '外观' })).getByRole('button', { name: '深色' }));

    const resetBtn = screen.getByRole('button', { name: '恢复默认' });
    fireEvent.click(resetBtn);

    expect(document.documentElement.dataset.accent).toBe('terracotta');
    expect(document.documentElement.dataset.surface).toBe('pure');
    expect(localStorage.getItem('roundtable.accent')).toBe('terracotta');
    expect(localStorage.getItem('roundtable.surface')).toBe('pure');
    expect(screen.getByText('当前为默认纯白配色')).toBeTruthy();
  });

  it('renders MemberOrb tones, sizes, interactive class, and speaking aura states cleanly', () => {
    expect(memberOrbTone('产品')).toBe('mist-blue');
    expect(memberOrbTone('工程')).toBe('moss-green');
    expect(memberOrbTone('总结')).toBe('violet');
    expect(memberOrbTone('架构师')).toBe('mist-blue');
    expect(memberOrbTone('安全与性能审计')).toBe('moss-green');
    expect(memberOrbTone('研发负责人')).toBe('violet');
    expect(memberOrbTone('增长与商业')).toBe('terracotta');
    expect(memberOrbTone('风控与财务')).toBe('slate-teal');
    expect(memberOrbTone('决策拍板')).toBe('amber');
    expect(memberOrbTone('蓝方主建')).toBe('mist-blue');
    expect(memberOrbTone('红方渗透')).toBe('terracotta');
    expect(memberOrbTone('复盘裁判')).toBe('violet');
    // 被动兼容历史讨论中的老成员光球颜色
    expect(memberOrbTone('林舟')).toBe('mist-blue');
    expect(memberOrbTone('阿哲')).toBe('moss-green');
    expect(memberOrbTone('小雨')).toBe('violet');
    expect(memberOrbTone('', 4)).toBe('amber');
    expect(memberOrbTone('自定义成员')).toBe(memberOrbTone('自定义成员'));

    const { container } = render(
      <div>
        <MemberOrb name="产品" size="xs" />
        <MemberOrb name="工程" size="lg" speaking interactive />
      </div>,
    );

    const orbs = container.querySelectorAll('.member-orb');
    expect(orbs).toHaveLength(2);
    expect(orbs[0]!.className).toContain('is-xs');
    expect(orbs[0]!.className).toContain('tone-mist-blue');
    expect(orbs[0]!.getAttribute('data-member-name')).toBe('产品');
    expect(orbs[1]!.className).toContain('is-lg');
    expect(orbs[1]!.className).toContain('is-speaking');
    expect(orbs[1]!.className).toContain('is-interactive');
    expect(orbs[1]!.getAttribute('data-speaking')).toBe('true');
    expect(orbs[1]!.querySelector('.member-orb-core')).not.toBeNull();
    expect(orbs[1]!.querySelector('.member-orb-wave')).not.toBeNull();
    expect(orbs[0]!.querySelector('.member-orb-wave')).toBeNull();
  });

  it('differentiates MemberOrb across 4 sizes with zero DOM text nodes and linear role icon / glyph fallbacks (D195)', () => {
    const { container } = render(
      <div>
        <MemberOrb name="产品" size="xs" />
        <MemberOrb name="工程" size="sm" />
        <MemberOrb name="总结" size="md" />
        <MemberOrb name="产品" size="lg" />
        <MemberOrb name="林舟" size="lg" />
        <MemberOrb name="顾问甲" size="lg" />
        <MemberOrb name="   " size="md" />
      </div>,
    );

    const orbs = [...container.querySelectorAll('.member-orb')];
    expect(orbs).toHaveLength(7);

    // xs / sm: no glyph attribute, no icon svg, no text node
    for (const smallOrb of orbs.slice(0, 2)) {
      const core = smallOrb.querySelector('.member-orb-core')!;
      expect(core.getAttribute('data-orb-glyph')).toBeNull();
      expect(core.querySelector('svg.member-orb-icon')).toBeNull();
      expect(smallOrb.textContent).toBe('');
    }

    // md: glyph stored purely in data-orb-glyph (rendered via CSS ::after), DOM textContent stays empty
    const mdCore = orbs[2]!.querySelector('.member-orb-core')!;
    expect(mdCore.getAttribute('data-orb-glyph')).toBe('总');
    expect(mdCore.querySelector('svg.member-orb-icon')).toBeNull();
    expect(orbs[2]!.textContent).toBe('');

    // lg built-in role & legacy role name: render lucide linear icon and omit data-orb-glyph
    for (const iconOrb of orbs.slice(3, 5)) {
      const core = iconOrb.querySelector('.member-orb-core')!;
      expect(core.querySelector('svg.member-orb-icon')).not.toBeNull();
      expect(core.getAttribute('data-orb-glyph')).toBeNull();
      expect(iconOrb.textContent).toBe('');
    }

    // lg custom role name: no icon svg, falls back to data-orb-glyph first char
    const customCore = orbs[5]!.querySelector('.member-orb-core')!;
    expect(customCore.querySelector('svg.member-orb-icon')).toBeNull();
    expect(customCore.getAttribute('data-orb-glyph')).toBe('顾');
    expect(orbs[5]!.textContent).toBe('');

    // Blank name md: omits empty data-orb-glyph safely
    expect(orbs[6]!.querySelector('.member-orb-core')!.getAttribute('data-orb-glyph')).toBeNull();
  });

  it('renders Topbar RoundtableSeats and triggers onPickSeat when a member seat capsule is clicked', () => {
    const onPickSeat = vi.fn();
    render(
      <Topbar
        title="产品架构圆桌"
        seats={[
          { id: 's1', name: '林舟', role: '架构师', model: 'DeepSeek', speaking: true },
          { id: 's2', name: '阿哲', role: '产品', model: 'Kimi', speaking: false },
        ]}
        onPickSeat={onPickSeat}
      />,
    );

    const seatsGroup = screen.getByRole('group', { name: '圆桌席位' });
    const linBtn = within(seatsGroup).getByRole('button', { name: '林舟（正在发言，@ 这位成员）' });
    expect(linBtn.className).toContain('is-speaking');
    fireEvent.click(linBtn);
    expect(onPickSeat).toHaveBeenCalledWith('林舟');

    fireEvent.click(within(seatsGroup).getByRole('button', { name: '@ 阿哲 发言' }));
    expect(onPickSeat).toHaveBeenCalledWith('阿哲');

    render(
      <RoundtableSeats
        seats={Array.from({ length: 8 }, (_, idx) => ({ id: `m${idx}`, name: `成员${idx}` }))}
      />,
    );
    expect(screen.getByText('+2')).toBeTruthy();
  });

  it('renders ContextRing only when pressure is present, reflects ok/near/over tones, and toggles panel', () => {
    const onToggle = vi.fn();
    const { container, rerender } = render(<ContextRing onTogglePanel={onToggle} />);
    expect(container.querySelector('.context-ring-btn')).toBeNull();

    rerender(
      <ContextRing
        pressure={{
          agentId: 'a1',
          usedTokens: 3700,
          inputBudgetTokens: 120000,
          level: 'ok',
          omittedMessages: 0,
          summarizedMessages: 0,
        }}
        panelOpen={false}
        onTogglePanel={onToggle}
      />,
    );
    const okBtn = screen.getByRole('button', { name: '上下文水位 3%' });
    expect(okBtn.className).toContain('is-ok');
    expect(okBtn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(okBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <ContextRing
        pressure={{
          agentId: 'a1',
          usedTokens: 96000,
          inputBudgetTokens: 120000,
          level: 'near',
          omittedMessages: 0,
          summarizedMessages: 0,
        }}
        panelOpen
        onTogglePanel={onToggle}
      />,
    );
    const nearBtn = screen.getByRole('button', { name: '上下文水位 80%' });
    expect(nearBtn.className).toContain('is-near');
    expect(nearBtn.className).toContain('is-open');

    rerender(
      <ContextRing
        pressure={{
          agentId: 'a1',
          usedTokens: 114000,
          inputBudgetTokens: 120000,
          level: 'over',
          omittedMessages: 1,
          summarizedMessages: 0,
        }}
        onTogglePanel={onToggle}
      />,
    );
    expect(screen.getByRole('button', { name: '上下文水位 95%' }).className).toContain('is-over');
  });

  it('opens SettingsModal centered over context, exposes token ceiling under 常用阵容, and closes via Escape or close button', async () => {
    const onClose = vi.fn();
    const onLimitChange = vi.fn();
    const api = makeSettingsApi();
    const lineupRooms = {
      getLineup: vi.fn(async () => ({
        id: 'lineup',
        name: '常用阵容',
        kind: 'lineup' as const,
        objective: '',
        createdAt: at,
        updatedAt: at,
      })),
      listAgentConfigurations: vi.fn(async () => []),
      listRooms: vi.fn(async () => []),
    };

    render(
      <SettingsModal
        open
        onClose={onClose}
        api={api}
        providers={[mockSummary]}
        providerLoadState="ready"
        onProvidersChanged={vi.fn()}
        theme="light"
        setTheme={vi.fn()}
        section="lineup"
        onSection={vi.fn()}
        rooms={lineupRooms as never}
        outputLimit={{ value: '8192', valid: true, onChange: onLimitChange, onReset: vi.fn() }}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: '设置' });
    expect(dialog.className).toContain('settings-modal');
    const limitInput = await within(dialog).findByLabelText('单次输出上限（token）') as HTMLInputElement;
    expect(limitInput.value).toBe('8192');
    fireEvent.change(limitInput, { target: { value: '4096' } });
    expect(onLimitChange).toHaveBeenCalledWith('4096');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭设置' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('consolidates NextStepBar synthesis, cross-examination, and 请某人拍板 actions into one toolbar and hides duplicate role labels', async () => {
    const onAnalyze = vi.fn();
    const onPrefillChallenge = vi.fn();
    const onPrefillDecision = vi.fn();
    const { container } = render(
      <NextStepBar
        mode="blind-pre"
        canAnalyze
        canPrefill
        onAnalyze={onAnalyze}
        onPrefillDefaultChallenge={onPrefillChallenge}
        onPrefillDecision={onPrefillDecision}
        decisionCandidates={[
          { agentId: 'a', displayName: '产品', roleTemplateId: '产品' },
          { agentId: 'b', displayName: '老周', roleTemplateId: '架构师' },
        ]}
      />,
    );

    const toolbar = screen.getByRole('toolbar', { name: '下一步' });
    fireEvent.click(within(toolbar).getByRole('button', { name: '提炼分歧' }));
    expect(onAnalyze).toHaveBeenCalledTimes(1);
    fireEvent.click(within(toolbar).getByRole('button', { name: '交叉质疑' }));
    expect(onPrefillChallenge).toHaveBeenCalledTimes(1);
    fireEvent.click(within(toolbar).getByRole('button', { name: '请某人拍板' }));

    // 同名纯职能角色不重复渲染 .decision-pop-role，自定义改名仍保留职能副标
    const productOption = screen.getByRole('button', { name: '指定产品做最终拍板' });
    const customOption = screen.getByRole('button', { name: '指定老周做最终拍板' });
    expect(productOption.querySelector('.decision-pop-role')).toBeNull();
    expect(customOption.querySelector('.decision-pop-role')?.textContent).toBe('架构师');
    expect(container.querySelectorAll('.decision-pop-role')).toHaveLength(1);

    fireEvent.click(productOption);
    expect(onPrefillDecision).toHaveBeenCalledWith('@产品 请综合以上各位的观点，明确取舍并给出最终拍板结论。');

    // RoundtableSeats hover 提示在 seat.name === seat.role 时省略重复角色前缀
    render(
      <Topbar
        title="方案讨论"
        seats={[
          { id: 'p1', name: '产品', role: '产品', model: 'DeepSeek Flash' },
          { id: 'p2', name: '老周', role: '架构师', model: 'Kimi' },
        ]}
        onPickSeat={vi.fn()}
      />,
    );
    const productSeat = screen.getByRole('button', { name: '@ 产品 发言' });
    fireEvent.mouseEnter(productSeat);
    const productTip = await waitFor(() => screen.getByRole('tooltip'));
    expect(productTip.textContent).toBe('产品（DeepSeek Flash） · 点击 @ 点名');
    fireEvent.mouseLeave(productSeat);

    const customSeat = screen.getByRole('button', { name: '@ 老周 发言' });
    fireEvent.mouseEnter(customSeat);
    const customTip = await waitFor(() => screen.getByRole('tooltip'));
    expect(customTip.textContent).toBe('老周（架构师 · Kimi） · 点击 @ 点名');
  });
});
