import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { RunSnapshot } from '../../shared/types/run';
import type { PanelTab } from '../features/runPanel/RunPanel';
import type { Layout } from '../theme/useTheme';
import { remember, remembered, type Page } from './appHelpers';

interface UseShellLayoutInput {
  layout: Layout;
  page: Page;
  snapshot: RunSnapshot | undefined;
  canSplitArtifact: boolean;
  closeReader: () => void;
  navOpen: boolean;
  setNavOpen: Dispatch<SetStateAction<boolean>>;
  panelDrawer: boolean;
  setPanelDrawer: Dispatch<SetStateAction<boolean>>;
  settingsOpen: boolean;
  paletteOpen: boolean;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  hasAppModal: boolean;
  firstUse: boolean;
  bootReady: boolean;
  onNewStandalone: () => void;
}

/**
 * Manages responsive sidebar & 本场信息 panel visibility (including synchronous render-phase resets),
 * synchronous localStorage persistence, popover outside-click/Escape dismissal, and global shortcuts.
 */
export function useShellLayout({
  layout,
  page,
  snapshot,
  canSplitArtifact,
  closeReader,
  navOpen,
  setNavOpen,
  panelDrawer,
  setPanelDrawer,
  settingsOpen,
  paletteOpen,
  setPaletteOpen,
  hasAppModal,
  firstUse,
  bootReady,
  onNewStandalone,
}: UseShellLayoutInput) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => remembered('roundtable.sidebarCollapsed', false));
  const [panelPinned, setPanelPinned] = useState(() => remembered('roundtable.panelOpen', false));
  const [panelTab, setPanelTab] = useState<PanelTab>('progress');

  // Hide the empty right-hand 本场信息 panel on the new-discussion landing screen so the centered hero canvas has breathing room.
  // Yield floating 本场信息 and medium sidebar to the split artifact workbench so panes never crowd.
  const panelAvailable = page === 'discussion' && Boolean(snapshot);
  const panelInline = layout === 'wide' && panelPinned && panelAvailable && !canSplitArtifact;
  const panelOpen = layout === 'wide' ? panelInline : panelDrawer && panelAvailable && !canSplitArtifact;

  const closePanel = useCallback(() => {
    if (layout === 'wide') {
      setPanelPinned(false);
      remember('roundtable.panelOpen', false);
    } else {
      setPanelDrawer(false);
    }
  }, [layout, setPanelDrawer]);

  const togglePanel = () => {
    if (canSplitArtifact) {
      closeReader();
      if (layout === 'wide') { setPanelPinned(true); remember('roundtable.panelOpen', true); }
      else setPanelDrawer(true);
      return;
    }
    if (layout === 'wide') {
      setPanelPinned(value => { remember('roundtable.panelOpen', !value); return !value; });
    } else {
      setPanelDrawer(value => !value);
    }
  };

  const showPanel = (tab: PanelTab) => {
    if (canSplitArtifact) closeReader();
    setPanelTab(tab);
    if (layout === 'wide') { setPanelPinned(true); remember('roundtable.panelOpen', true); }
    else setPanelDrawer(true);
  };

  const sidebarAsDrawer = layout === 'narrow' || layout === 'medium' && canSplitArtifact;
  const [prevNavDrawerAllowed, setPrevNavDrawerAllowed] = useState(sidebarAsDrawer);
  if (prevNavDrawerAllowed !== sidebarAsDrawer) {
    setPrevNavDrawerAllowed(sidebarAsDrawer);
    if (!sidebarAsDrawer) setNavOpen(false);
  }
  const [prevSplitArtifact, setPrevSplitArtifact] = useState(canSplitArtifact);
  if (prevSplitArtifact !== canSplitArtifact) {
    setPrevSplitArtifact(canSplitArtifact);
    if (canSplitArtifact) setPanelDrawer(false);
  }

  const sidebarInline = !sidebarAsDrawer && !sidebarCollapsed;
  const collapseSidebar = (value: boolean) => { setSidebarCollapsed(value); remember('roundtable.sidebarCollapsed', value); };
  const toggleSidebar = useCallback(() => {
    if (sidebarAsDrawer) setNavOpen(value => !value);
    else setSidebarCollapsed(value => { const next = !value; remember('roundtable.sidebarCollapsed', next); return next; });
  }, [sidebarAsDrawer, setNavOpen]);

  const anyDrawer = navOpen && sidebarAsDrawer;
  const anyOverlay = anyDrawer || paletteOpen;

  const panelPopoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panelOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (document.querySelector('dialog[open]') || settingsOpen || paletteOpen) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (panelPopoverRef.current?.contains(target)) return;
      if (target.closest('[data-run-panel-toggle="true"]')) return;
      if (target.closest('.popover, [role="menu"], [role="listbox"]')) return;
      closePanel();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('dialog[open]') || settingsOpen || paletteOpen) return;
      closePanel();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [panelOpen, closePanel, settingsOpen, paletteOpen]);

  const shortcutRef = useRef({
    firstUse,
    hasAppModal,
    paletteOpen,
    canNewDiscussion: bootReady,
    canTogglePanel: panelAvailable,
    togglePalette: () => {},
    newDiscussion: () => {},
    toggleSidebar: () => {},
    togglePanel: () => {},
  });
  shortcutRef.current = {
    firstUse,
    hasAppModal,
    paletteOpen,
    canNewDiscussion: bootReady,
    canTogglePanel: panelAvailable,
    togglePalette: () => setPaletteOpen(value => !value),
    newDiscussion: onNewStandalone,
    toggleSidebar,
    togglePanel,
  };
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const current = shortcutRef.current;
      const openDialog = typeof document !== 'undefined' && Boolean(document.querySelector('dialog[open]'));
      const key = event.key.toLowerCase();
      if (key === 'k') {
        if (current.firstUse || openDialog || current.hasAppModal) return;
        event.preventDefault();
        current.togglePalette();
        return;
      }
      if (current.paletteOpen || current.firstUse || openDialog || current.hasAppModal) return;
      if (key === 'n') {
        if (!current.canNewDiscussion) return;
        event.preventDefault();
        current.newDiscussion();
        return;
      }
      if (event.key === '\\' || event.code === 'Backslash') {
        event.preventDefault();
        current.toggleSidebar();
        return;
      }
      if (event.key === '.' || event.code === 'Period') {
        if (!current.canTogglePanel) return;
        event.preventDefault();
        current.togglePanel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return {
    sidebarCollapsed,
    panelTab,
    setPanelTab,
    panelAvailable,
    panelOpen,
    closePanel,
    togglePanel,
    showPanel,
    sidebarAsDrawer,
    sidebarInline,
    collapseSidebar,
    toggleSidebar,
    anyOverlay,
    panelPopoverRef,
  };
}
