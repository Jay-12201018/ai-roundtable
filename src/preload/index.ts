import { contextBridge, ipcRenderer } from 'electron';
import type { RoundtableApiContract } from '../shared/contracts/app';
import { ipcContracts, ipcResponseSchema, parseIpcOutput, type IpcChannel, type IpcInput, type IpcOutput } from '../shared/contracts/ipc';
import { ContractError, toPublicError } from '../shared/contracts/errors';
import { resyncEvent } from '../shared/contracts/events';
import { PROTOCOL_VERSION } from '../shared/schemas/common';
import { inputError } from '../shared/schemas/error';
import { runEventSchema } from '../shared/schemas/run';
import type { RunSnapshot } from '../shared/types/run';

const knownRuns = new Map<string, number>();
async function invoke<C extends IpcChannel>(channel: C, input: IpcInput<C>): Promise<IpcOutput<C>> {
  try {
    const parameters = ipcContracts[channel].input.safeParse(input);
    if (!parameters.success) throw new ContractError('invalid_input', inputError(parameters.error).field);
    let value: unknown;
    try { value = await ipcRenderer.invoke(channel, parameters.data); }
    catch { throw new ContractError('transport_error'); }
    const response = ipcResponseSchema(ipcContracts[channel].output).safeParse(value);
    if (!response.success) throw new ContractError('invalid_response');
    if (!response.data.ok) throw new ContractError(response.data.error.code, response.data.error.field);
    const data = parseIpcOutput(channel, parameters.data as IpcInput<C>, response.data.data);
    if (channel === 'run.start' || channel === 'run.getSnapshot' || channel === 'run.subscribe') {
      const snapshot = channel === 'run.subscribe' ? (data as IpcOutput<'run.subscribe'>).snapshot : data as RunSnapshot;
      knownRuns.set(snapshot.runId, Math.max(snapshot.sequence, knownRuns.get(snapshot.runId) ?? 0));
    }
    return data;
  } catch (error) {
    // Error properties are stripped by contextBridge; plain public DTOs retain the error contract.
    throw toPublicError(error);
  }
}

const api: RoundtableApiContract = {
  app: {
    notify: (input) => invoke('app.notify', input),
  },
  search: {
    query: (input) => invoke('search.query', input),
  },
  room: {
    createDemo: (objective) => invoke('room.createDemo', objective),
    getMessages: (roomId) => invoke('room.getMessages', roomId),
  },
  host: {
    command: (input) => invoke('host.command', input),
  },
  summary: {
    preview: (input) => invoke('summary.preview', input),
    generate: (input) => invoke('summary.generate', input),
    confirm: (input) => invoke('summary.confirm', input),
    revoke: (input) => invoke('summary.revoke', input),
  },
  artifact: {
    preview: (input) => invoke('artifact.preview', input),
    generate: (input) => invoke('artifact.generate', input),
    list: (input) => invoke('artifact.list', input),
    listProject: (input) => invoke('artifact.listProject', input),
    getVersion: (input) => invoke('artifact.getVersion', input),
    edit: (input) => invoke('artifact.edit', input),
    export: (input) => invoke('artifact.export', input),
    listCodeCandidates: (input) => invoke('artifact.listCodeCandidates', input),
  },
  codeExport: {
    chooseRoot: (input) => invoke('codeExport.chooseRoot', input),
    preview: (input) => invoke('codeExport.preview', input),
    write: (input) => invoke('codeExport.write', input),
  },
  attachment: {
    addImage: (input) => invoke('attachment.addImage', input),
    addDocument: (input) => invoke('attachment.addDocument', input),
    getDocumentContent: (input) => invoke('attachment.getDocumentContent', input),
    listProjectDocuments: (input) => invoke('attachment.listProjectDocuments', input),
    addProjectDocument: (input) => invoke('attachment.addProjectDocument', input),
    setProjectDocumentEnabled: (input) => invoke('attachment.setProjectDocumentEnabled', input),
    deleteProjectDocument: (input) => invoke('attachment.deleteProjectDocument', input),
  },
  usage: {
    getReport: (range) => invoke('usage.getReport', range ?? {}),
    exportCsv: (range) => invoke('usage.exportCsv', range ?? {}),
  },
  memory: {
    getSettings: () => invoke('memory.getSettings', undefined),
    setEnabled: (input) => invoke('memory.setEnabled', input),
    getProjectSettings: (projectRoomId) => invoke('memory.getProjectSettings', projectRoomId),
    setProjectUseGlobalMemory: (input) => invoke('memory.setProjectUseGlobalMemory', input),
    list: (input) => invoke('memory.list', input ?? {}),
    create: (input) => invoke('memory.create', input),
    update: (input) => invoke('memory.update', input),
    delete: (input) => invoke('memory.delete', input),
  },
  rooms: {
    createRoom: (input) => invoke('rooms.createRoom', input),
    updateRoom: (input) => invoke('rooms.updateRoom', input),
    getRoomConfiguration: (input) => invoke('rooms.getRoomConfiguration', input),
    listRooms: (input) => invoke('rooms.listRooms', input),
    archiveRoom: (input) => invoke('rooms.archiveRoom', input),
    deleteRoom: (input) => invoke('rooms.deleteRoom', input),
    createAgent: (input) => invoke('rooms.createAgent', input),
    updateAgent: (input) => invoke('rooms.updateAgent', input),
    getAgentConfiguration: (input) => invoke('rooms.getAgentConfiguration', input),
    listAgentConfigurations: (input) => invoke('rooms.listAgentConfigurations', input),
    reorderAgents: (input) => invoke('rooms.reorderAgents', input),
    archiveAgent: (input) => invoke('rooms.archiveAgent', input),
    deleteAgent: (input) => invoke('rooms.deleteAgent', input),
    listRoomMessages: (input) => invoke('rooms.listRoomMessages', input),
    listRoomRuns: (input) => invoke('rooms.listRoomRuns', input),
    getLineup: () => invoke('rooms.getLineup', undefined),
    createStandalone: (input) => invoke('rooms.createStandalone', input ?? {}),
    listStandalone: (input) => invoke('rooms.listStandalone', input ?? {}),
  },
  settings: {
    createProvider: (input) => invoke('settings.createProvider', input),
    updateProvider: (input) => invoke('settings.updateProvider', input),
    getProviderConfiguration: (input) => invoke('settings.getProviderConfiguration', input),
    listProviderSummaries: () => invoke('settings.listProviderSummaries', undefined),
    deleteProvider: (input) => invoke('settings.deleteProvider', input),
    setKey: (input) => invoke('settings.setKey', input),
    deleteKey: (input) => invoke('settings.deleteKey', input),
    getProviderKeyState: (input) => invoke('settings.getProviderKeyState', input),
    getKeyStorageStatus: () => invoke('settings.getKeyStorageStatus', undefined),
    testConnection: (input) => invoke('settings.testConnection', input),
    listModelReadiness: () => invoke('settings.listModelReadiness', undefined),
    refreshModels: (input) => invoke('settings.refreshModels', input),
  },
  run: {
    previewWorkflow: (input) => invoke('run.previewWorkflow', input),
    getSnapshot: (runId) => invoke('run.getSnapshot', runId),
    subscribe: (runId, cursor) => invoke('run.subscribe', { runId, cursor }),
    start: (input) => invoke('run.start', input),
    rename: (input) => invoke('run.rename', input),
    exportMarkdown: (input) => invoke('run.exportMarkdown', input),
    fork: (input) => invoke('run.fork', input),
    analyzeBlindBatch: (input) => invoke('run.analyzeBlindBatch', input),
    inspectAttempt: (input) => invoke('run.inspectAttempt', input),
    pause: (runId) => invoke('run.pause', runId),
    stop: (runId) => invoke('run.stop', runId),
    step: (runId) => invoke('run.step', runId),
    resumeRun: (runId) => invoke('run.resumeRun', runId),
    retryTurn: (runId, turnId) => invoke('run.retryTurn', { runId, turnId }),
    continueMessage: (runId, messageId) => invoke('run.continueMessage', { runId, messageId }),
    recoverInterruptedRun: (runId, decision) => invoke('run.recoverInterruptedRun', { runId, decision }),
    previewContinuation: (input) => invoke('run.previewContinuation', input),
    continueDiscussion: (input) => invoke('run.continueDiscussion', input),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
        const parsed = runEventSchema.safeParse(value);
        if (parsed.success) {
          knownRuns.set(parsed.data.runId, Math.max(parsed.data.sequence, knownRuns.get(parsed.data.runId) ?? 0));
          listener(parsed.data);
          return;
        }
        const version = typeof value === 'object' && value !== null && 'version' in value ? value.version : undefined;
        const reason = version === PROTOCOL_VERSION ? 'invalid_event' : 'incompatible_version';
        // Only known runs can request a refresh; no unvalidated payload reaches the page.
        for (const [runId, sequence] of knownRuns) {
          const event = resyncEvent({ runId, sequence: sequence + 1 }, reason);
          if (event) listener(event);
        }
      };
      ipcRenderer.on('run.event', handler);
      return () => ipcRenderer.removeListener('run.event', handler);
    },
  },
};
contextBridge.exposeInMainWorld('roundtable', api);
export type RoundtableApi = RoundtableApiContract;
