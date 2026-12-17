import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ProviderConfiguration,
  ProviderReadiness,
  ProviderSettingsApiContract,
  ProviderSummary,
} from '../../shared/contracts/configuration';
import { startDemo } from '../features/onboarding';
import { defaultModelFor } from '../features/rooms';
import { useReadiness, type ConnectedRoom } from '../features/settings';
import { providerNamesFrom } from '../features/timeline';
import type { RoundtableApi } from './appHelpers';

interface UseProvidersStateInput {
  api: RoundtableApi;
  reloadDirectory: () => Promise<void>;
}

/**
 * Manages provider summaries, model readiness, guarded settings IPC mutations,
 * fallback model selection, and onboarding demo / first-room creation.
 */
export function useProvidersState({ api, reloadDirectory }: UseProvidersStateInput) {
  const [demo, setDemo] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [providerLoadState, setProviderLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const providerRequest = useRef(0);
  const alive = useRef(false);

  const reloadProviders = useCallback(async () => {
    if (!alive.current) return;
    const request = ++providerRequest.current;
    setProviderLoadState('loading');
    try {
      const next = await api.settings.listProviderSummaries();
      if (alive.current && request === providerRequest.current) {
        setProviders(Array.isArray(next) ? next : []);
        setProviderLoadState('ready');
      }
    } catch {
      if (alive.current && request === providerRequest.current) setProviderLoadState('error');
    }
  }, [api]);

  const settingsApi = useMemo<ProviderSettingsApiContract>(() => {
    async function refreshAfter<T>(work: () => Promise<T>): Promise<T> {
      try {
        return await work();
      } finally {
        void reloadProviders();
      }
    }
    return {
      createProvider: input => refreshAfter(() => api.settings.createProvider(input)),
      updateProvider: input => refreshAfter(() => api.settings.updateProvider(input)),
      deleteProvider: input => refreshAfter(() => api.settings.deleteProvider(input)),
      setKey: input => refreshAfter(() => api.settings.setKey(input)),
      deleteKey: input => refreshAfter(() => api.settings.deleteKey(input)),
      getProviderConfiguration: input => api.settings.getProviderConfiguration(input),
      listProviderSummaries: () => api.settings.listProviderSummaries(),
      getProviderKeyState: input => api.settings.getProviderKeyState(input),
      getKeyStorageStatus: () => api.settings.getKeyStorageStatus(),
      testConnection: input => api.settings.testConnection(input),
      ...(api.settings.listModelReadiness ? { listModelReadiness: () => api.settings.listModelReadiness!() } : {}),
      ...(api.settings.refreshModels ? {
        refreshModels: async input => {
          const result = await api.settings.refreshModels!(input);
          if (result.outcome !== 'skipped') void reloadProviders();
          return result;
        },
      } : {}),
    };
  }, [api, reloadProviders]);

  useEffect(() => {
    alive.current = true;
    void reloadProviders();
    return () => {
      alive.current = false;
      providerRequest.current++;
    };
  }, [reloadProviders]);

  const providerNames = useMemo(() => providerNamesFrom(providers, providerLoadState), [providers, providerLoadState]);
  // D114: what Main would decide for each configured model now; D113: where each confirmed Key goes.
  const readiness = useReadiness(settingsApi, providers);

  const readinessKnown = readiness.rows !== undefined
    || providerLoadState === 'error'
    || (providerLoadState === 'ready' && !providers.some(provider => provider.kind !== 'mock' && provider.kind !== null));

  const resolveFallbackModel = useCallback(async (explicit?: { providerId: string; modelId: string }) => {
    if (explicit) return explicit;
    let rows = readiness.rows;
    if (!rows) {
      try { rows = await settingsApi.listModelReadiness?.(); } catch { rows = undefined; }
    }
    const usual = defaultModelFor(providers, rows);
    const demoService = providers.find(provider => provider.kind === 'mock' && provider.enabled);
    return usual ? { providerId: usual.providerId, modelId: usual.modelId } : demoService ? { providerId: demoService.id, modelId: 'mock' } : undefined;
  }, [providers, readiness.rows, settingsApi]);

  const refreshMemberModels = useCallback(async (providerId: string) => {
    if (!settingsApi.refreshModels) return;
    await settingsApi.refreshModels({ providerId, force: true });
    await reloadProviders();
    await readiness.reload();
  }, [settingsApi, reloadProviders, readiness]);

  // D6-A, D167: the first real service goes straight to a new 独立讨论 with the 常用阵容 on its model; the demo gets 演示项目. Both open ready to start.
  const createFirstRoom = async ({
    provider,
    firstReal,
    readiness: row,
  }: {
    provider: ProviderConfiguration;
    firstReal: boolean;
    readiness: ProviderReadiness | undefined;
  }): Promise<ConnectedRoom | undefined> => {
    await reloadProviders();
    if (!firstReal) return undefined;
    const model = row?.models.find(item => item.modelId === provider.defaultModelId);
    const usable = model?.usable ? { providerId: provider.id, modelId: model.modelId } : undefined;
    const created = await api.rooms.createStandalone(usable ? { fallbackModel: usable } : {});
    const members = await api.rooms.listAgentConfigurations({ roomId: created.id });
    await reloadDirectory();
    return {
      roomId: created.id,
      roomName: created.name,
      memberNames: members.map(member => member.displayName),
      modelName: usable ? provider.customModels.find(item => item.id === usable.modelId)?.name ?? usable.modelId : null,
    };
  };

  const tryDemo = async (onCreated: (roomId: string, objective: string) => void) => {
    setDemo({ busy: true });
    try {
      const created = await startDemo(settingsApi, api.rooms, providers);
      await reloadProviders();
      await reloadDirectory();
      setDemo({ busy: false });
      onCreated(created.id, created.objective);
    } catch {
      setDemo({ busy: false, error: '没能建好演示项目，请重试。' });
    }
  };

  return {
    demo,
    providers,
    providerLoadState,
    reloadProviders,
    settingsApi,
    providerNames,
    readiness,
    readinessKnown,
    resolveFallbackModel,
    refreshMemberModels,
    createFirstRoom,
    tryDemo,
  };
}
