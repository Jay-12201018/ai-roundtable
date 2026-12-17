import { useCallback, useRef, useState } from 'react';
import type { SettingsSection } from '../features/settings';
import { useLayout } from '../theme/useTheme';
import type { Page } from './appHelpers';

/**
 * Holds top-level navigation page, modal/dialog visibility, and drawer states,
 * keeping render-phase synchronous drawer resets when the responsive layout changes.
 */
export function useShellNavigation() {
  const layout = useLayout();
  const [page, setPage] = useState<Page>('discussion');
  // Read after an await, when the render that captured `page` may be stale.
  const pageRef = useRef<Page>(page);
  pageRef.current = page;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('services');

  const [roomDialog, setRoomDialog] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  // Opened from the new-discussion page: the host comes back to the same room and the same draft.
  const [connectKeepsRoom, setConnectKeepsRoom] = useState(false);
  const [setupExpandNonce, setSetupExpandNonce] = useState(0);
  const [taskFocusNonce, setTaskFocusNonce] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [panelDrawer, setPanelDrawer] = useState(false);

  // Drawers belong to a layout: leaving it closes them. This happens while rendering, not in an effect: an effect runs a
  // task after the new layout is on screen and would cancel a click on its menu button that landed in between.
  const [drawersLayout, setDrawersLayout] = useState(layout);
  if (drawersLayout !== layout) {
    setDrawersLayout(layout);
    setNavOpen(false);
    setPanelDrawer(false);
  }

  const goDiscussion = useCallback(() => {
    setPage('discussion');
    setSettingsOpen(false);
    setNavOpen(false);
  }, []);

  const openSettings = useCallback((section: SettingsSection = 'services') => {
    setSettingsSection(section);
    setSettingsOpen(true);
    setNavOpen(false);
    setPaletteOpen(false);
  }, []);

  return {
    layout,
    page,
    pageRef,
    setPage,
    settingsOpen,
    settingsOpenRef,
    setSettingsOpen,
    settingsSection,
    setSettingsSection,
    roomDialog,
    setRoomDialog,
    connectOpen,
    setConnectOpen,
    connectKeepsRoom,
    setConnectKeepsRoom,
    setupExpandNonce,
    setSetupExpandNonce,
    taskFocusNonce,
    setTaskFocusNonce,
    navOpen,
    setNavOpen,
    paletteOpen,
    setPaletteOpen,
    panelDrawer,
    setPanelDrawer,
    goDiscussion,
    openSettings,
  };
}
