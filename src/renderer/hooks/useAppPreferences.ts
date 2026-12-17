import { useCallback, useRef, useState } from 'react';
import type { ReasoningEffort } from '../../shared/schemas/provider';
import { DEFAULT_OUTPUT_TOKEN_LIMIT } from '../../shared/schemas/run';
import { readRememberedBlindMode, writeRememberedBlindMode } from '../features/composer/Composer';
import { readRememberedReasoningEffort, writeRememberedReasoningEffort } from '../features/composer/ReasoningEffortPicker';
import { readNotifyOnComplete, writeNotifyOnComplete } from '../features/settings/SettingsPage';
import { useAccentTheme, useSurfaceTheme, useTheme } from '../theme/useTheme';
import { parseOutputLimit, remember, remembered } from './appHelpers';

/**
 * Manages persisted user preferences (reasoning effort, blind mode, desktop notifications,
 * step-by-step mode, output token limit, and theme/accent/surface) with synchronous localStorage writes.
 */
export function useAppPreferences() {
  const reasoningEffortRef = useRef<ReasoningEffort>(readRememberedReasoningEffort());
  const [reasoningEffort, setReasoningEffortState] = useState<ReasoningEffort>(() => reasoningEffortRef.current);
  const setReasoningEffort = useCallback((value: ReasoningEffort) => {
    reasoningEffortRef.current = value;
    setReasoningEffortState(value);
    writeRememberedReasoningEffort(value);
  }, []);

  const blindModeRef = useRef<boolean>(readRememberedBlindMode());
  const [blindMode, setBlindModeState] = useState<boolean>(() => blindModeRef.current);
  const setBlindMode = useCallback((value: boolean) => {
    blindModeRef.current = value;
    setBlindModeState(value);
    writeRememberedBlindMode(value);
  }, []);

  const [notifyOnComplete, setNotifyOnCompleteState] = useState<boolean>(() => readNotifyOnComplete());
  const setNotifyOnComplete = useCallback((value: boolean) => {
    setNotifyOnCompleteState(value);
    writeNotifyOnComplete(value);
  }, []);

  const [theme, setTheme] = useTheme();
  const [accent, setAccent] = useAccentTheme();
  const [surface, setSurface] = useSurfaceTheme();

  // D099: a remembered per-viewer preference; the Run's own mode stays authoritative in Main.
  const [stepMode, setStepModeState] = useState(() => remembered('roundtable.stepMode', false));
  const setStepMode = useCallback((value: boolean) => {
    setStepModeState(value);
    remember('roundtable.stepMode', value);
  }, []);

  const [outputLimitText, setOutputLimitTextState] = useState(() => {
    try {
      const saved = localStorage.getItem('roundtable.outputTokenLimit');
      return saved && parseOutputLimit(saved) !== undefined ? saved : String(DEFAULT_OUTPUT_TOKEN_LIMIT);
    } catch {
      return String(DEFAULT_OUTPUT_TOKEN_LIMIT);
    }
  });
  const setOutputLimitText = useCallback((value: string) => {
    setOutputLimitTextState(value);
    try {
      if (parseOutputLimit(value) !== undefined) localStorage.setItem('roundtable.outputTokenLimit', value.trim());
    } catch {
      // Ignore storage errors in restricted WebViews.
    }
  }, []);
  const outputTokenLimit = parseOutputLimit(outputLimitText);

  return {
    reasoningEffortRef,
    reasoningEffort,
    setReasoningEffort,
    blindModeRef,
    blindMode,
    setBlindMode,
    notifyOnComplete,
    setNotifyOnComplete,
    theme,
    setTheme,
    accent,
    setAccent,
    surface,
    setSurface,
    stepMode,
    setStepMode,
    outputLimitText,
    setOutputLimitText,
    outputTokenLimit,
  };
}
