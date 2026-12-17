import { useCallback, useEffect, useState, type MutableRefObject } from 'react';
import { useStore } from 'zustand';
import { isGroupChatSnapshot } from '../../shared/schemas/groupChat';
import type { ReasoningEffort } from '../../shared/schemas/provider';
import { canCommand, canRecover, selectTaskTitle } from '../store/rendererStore';
import { createRendererSession } from '../subscriptions/rendererSession';
import type { RoundtableApi } from './appHelpers';

interface UseAppSessionInput {
  api: RoundtableApi;
  reasoningEffortRef: MutableRefObject<ReasoningEffort>;
  blindModeRef: MutableRefObject<boolean>;
}

/**
 * Owns the single renderer session lifecycle, store subscriptions, command capability flags,
 * and host synchronization helpers for the App shell.
 */
export function useAppSession({ api, reasoningEffortRef, blindModeRef }: UseAppSessionInput) {
  const [session] = useState(() => createRendererSession({
    ...api,
    run: {
      ...api.run,
      start: input => api.run.start({
        ...input,
        ...(reasoningEffortRef.current !== 'auto' ? { reasoningEffort: reasoningEffortRef.current } : {}),
        ...(isGroupChatSnapshot(input.workflowSnapshot) ? { blindMode: blindModeRef.current } : {}),
      }),
    },
  }, localStorage, { requireRoom: true }));

  const [bootReady, setBootReady] = useState(false);

  const snapshot = useStore(session.store, state => state.snapshot);
  const roomId = useStore(session.store, state => state.roomId);
  const runId = useStore(session.store, state => state.runId);
  const generation = useStore(session.store, state => state.generation);
  const draft = useStore(session.store, state => state.draft);
  const title = useStore(session.store, selectTaskTitle);
  const error = useStore(session.store, state => state.error);
  const pending = useStore(session.store, state => state.pending);
  const syncStatus = useStore(session.store, state => state.syncStatus);
  const startEnabled = useStore(session.store, state => Boolean(state.roomId) && canCommand(state, 'start'));
  const pauseEnabled = useStore(session.store, state => canCommand(state, 'pause'));
  const stopEnabled = useStore(session.store, state => canCommand(state, 'stop'));
  const stepEnabled = useStore(session.store, state => canCommand(state, 'step'));
  const resumeEnabled = useStore(session.store, state => canCommand(state, 'resumeRun'));
  const retryEnabled = useStore(session.store, state => canCommand(state, 'retryTurn'));
  const continueEnabled = useStore(session.store, state => canCommand(state, 'continueMessage'));
  const recoverEnabled = useStore(session.store, state => canRecover(state, 'resume'));
  const inspectEnabled = useStore(session.store, state => canRecover(state, 'inspect'));

  useEffect(() => {
    const dispose = session.mount();
    const restore = () => {
      const state = session.store.getState();
      if (state.syncStatus === 'syncing') return;
      setBootReady(true);
    };
    const unsubscribe = session.store.subscribe(restore);
    restore();
    return () => {
      unsubscribe();
      dispose();
    };
  }, [session]);

  const synchronizeHost = useCallback(() => { void session.synchronize(); }, [session]);
  const retryChatTurn = useCallback((turnId: string) => void session.retryChatTurn(turnId), [session]);

  return {
    session,
    bootReady,
    snapshot,
    roomId,
    runId,
    generation,
    draft,
    title,
    error,
    pending,
    syncStatus,
    startEnabled,
    pauseEnabled,
    stopEnabled,
    stepEnabled,
    resumeEnabled,
    retryEnabled,
    continueEnabled,
    recoverEnabled,
    inspectEnabled,
    synchronizeHost,
    retryChatTurn,
  };
}
