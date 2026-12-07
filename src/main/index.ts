import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { app, dialog, BrowserWindow, Notification } from 'electron';
import { Database } from './database/Database';
import { createElectronKeyBackend } from './security/electronSafeStorage';
import { KeyService } from './security/KeyService';
import { ProviderRegistry } from './providers/ProviderRegistry';
export { ProviderRegistry };
import { mockModelBudget } from './providers/mock/tokenBudget';
import { MockProvider } from './providers/mock/MockProvider';
import { RunService } from './services/RunService';
import { HostService } from './host/HostService';
import { createMainWindow } from './windows/createMainWindow';
import { RoomService } from './room/RoomService';
import { ProviderSettingsService } from './settings/ProviderSettingsService';
import { registerIpc, type IpcDisposer } from './ipc/registerIpc';
import { createPublicMessagesBuilder } from './context/wirePublicContext';
import { ContractError } from '../shared/contracts/errors';
import { UsageService } from './usage/UsageService';
import { ArtifactService } from './artifact/ArtifactService';
import { CodeExportService } from './export/CodeExportService';
import { DiscussionExportService } from './export/DiscussionExportService';
import { SearchService } from './search/SearchService';
import { AttachmentStore } from './attachments/AttachmentStore';
import { DocumentStore } from './attachments/DocumentStore';
import { MemoryService } from './memory/MemoryService';
import { MemoryOrganizer } from './memory/MemoryOrganizer';
import { handleImageRequests, registerImageScheme } from './attachments/imageProtocol';
import { decideProfile, systemAppDataDirectory } from './profile';

let database: Database | undefined;
let window: BrowserWindow | undefined;
let unregisterIpc: IpcDisposer | undefined;
let ipcCleanup = Promise.resolve();
let roomService: RoomService | undefined;
let settingsService: ProviderSettingsService | undefined;
let runService: RunService | undefined;
let hostService: HostService | undefined;
let usageService: UsageService | undefined;
let artifactService: ArtifactService | undefined;
let codeExportService: CodeExportService | undefined;
let discussionExportService: DiscussionExportService | undefined;
let searchService: SearchService | undefined;
let attachmentStore: AttachmentStore | undefined;
let documentStore: DocumentStore | undefined;
let memoryService: MemoryService | undefined;
let memoryOrganizer: MemoryOrganizer | undefined;
let shutdownRequested = false;
let shutdownPromise: Promise<void> | undefined;
let shutdownExitCode = 0;
let initializationPromise: Promise<void> | undefined;

/** D148: before the first thing that could open a data folder. An unpackaged app never reaches the official one. */
function settleProfile(): boolean {
  if (app.isPackaged) return true;
  const decide = () => decideProfile({ packaged: app.isPackaged, userData: app.getPath('userData'), sessionData: app.getPath('sessionData'), appData: app.getPath('appData'), appName: app.getName(),
    systemAppData: systemAppDataDirectory(process.platform, userInfo().homedir, process.env), caseInsensitive: process.platform !== 'linux' });
  const refuse = (message: string) => { console.error(`AI 圆桌没有启动：${message}`); app.exit(1); return false; };
  const decision = decide();
  if (decision.action === 'refuse') return refuse(decision.message);
  if (decision.action === 'keep') return true;
  app.setPath('userData', decision.userData);
  // The folder it now has is checked again, by what the app really reports.
  const check = decide();
  return check.action === 'keep' ? true : refuse(check.action === 'refuse' ? check.message : `数据目录没有切换到 ${decision.userData}。`);
}

const profileSettled = settleProfile();
// D147: Electron takes this only before the app is ready.
registerImageScheme();
const hasLock = profileSettled && app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (shutdownRequested) return;
    if (!window || window.isDestroyed()) {
      if (app.isReady() && runService) createAppWindow();
      return;
    }
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(async () => {
    if (shutdownRequested) return;
    try {
      database = new Database(join(app.getPath('userData'), 'ai-roundtable.db'));
      const pending = database.initialize();
      if (pending) {
        initializationPromise = pending;
        await pending;
      }
      if (shutdownRequested) return;
      // D096: a key pasted into a model field earlier is cleared before any window or IPC can read it.
      const purged = database.purgeKeyLikeModelIds();
      if (purged) console.info(`已清除 ${purged} 处疑似 API Key 的模型 ID`);
      database.markInFlightRunsInterrupted();
      // D147 / D184: drafts do not outlive the window, so before any page exists, what was attached but never sent goes.
      const attachments = new AttachmentStore(database, join(app.getPath('userData'), 'attachments'));
      attachments.sweep();
      attachmentStore = attachments;
      const documents = new DocumentStore(database);
      documents.sweep();
      documentStore = documents;
      handleImageRequests(attachments);
      const keyService = new KeyService(database, createElectronKeyBackend());
      void keyService.getStatus();
      roomService = new RoomService(database);
      memoryService = new MemoryService(database);
      const providers = new ProviderRegistry(database, keyService, { readImage: async id => (await attachments.read(id)).bytes });
      settingsService = new ProviderSettingsService(database, keyService, providers);
      const modelBudget = (modelId: string | null, member: { providerId: string | null }) =>
        member.providerId ? providers.budget(member.providerId, modelId!) : modelId === 'mock' ? mockModelBudget : undefined;
      const readMemories = (roomId: string) => memoryService!.listForContext(roomId);
      const readArtifacts = (runId: string) => database!.listDiscussionArtifacts(runId);
      memoryOrganizer = new MemoryOrganizer(database, providers, memoryService);
      runService = new RunService(database, new MockProvider({ tokenDelayMs: 60 }), createPublicMessagesBuilder(modelBudget, readMemories, readArtifacts), providers,
        member => { try { return modelBudget(member.modelId, member); } catch { return undefined; } }, readMemories, readArtifacts, memoryOrganizer);
      usageService = new UsageService(database);
      artifactService = new ArtifactService(database, runService);
      const artifactsForExport = artifactService;
      // R15: the app's own data folder (as configured and as resolved) is never a write target, whatever folder the host picks.
      const userData = app.getPath('userData');
      let realUserData = userData;
      try { realUserData = realpathSync(userData); } catch { /* the folder exists once the database is open; keep the configured path */ }
      codeExportService = new CodeExportService(database, runId => artifactsForExport.listCodeCandidates({ runId }), runService,
        { protectedDirs: [...new Set([userData, realUserData])] });
      discussionExportService = new DiscussionExportService(database, runService);
      searchService = new SearchService(database);
      hostService = new HostService(database, runService);
      createAppWindow();
      app.on('activate', () => {
        if (!shutdownRequested && BrowserWindow.getAllWindows().length === 0) createAppWindow();
      });
    } catch (error) {
      handleStartupFailure(error);
    }
  }).catch(handleStartupFailure);
  app.on('before-quit', (event) => {
    event.preventDefault();
    requestShutdown();
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}

function createAppWindow(): void {
  if (shutdownRequested) return;
  try {
    if (!runService || !roomService || !settingsService || !hostService || !usageService || !artifactService || !codeExportService || !discussionExportService || !searchService || !attachmentStore || !documentStore || !memoryService) throw new Error('Run service is not initialized');
    const attachments = attachmentStore;
    const documents = documentStore;
    const usage = usageService;
    const artifacts = artifactService;
    const codeExport = codeExportService;
    const discussionExport = discussionExportService;
    const search = searchService;
    const memories = memoryService;
    disposeCurrentIpc();
    const createdWindow = createMainWindow();
    window = createdWindow;
    const dispose = registerIpc(createdWindow, { app: {
      notify: async ({ title, body }) => {
        if (process.env.ROUNDTABLE_DISABLE_NOTIFICATIONS === '1') return;
        if (createdWindow.isDestroyed() || createdWindow.isFocused() || !Notification.isSupported()) return;
        const notification = new Notification({ title, body, silent: false });
        notification.on('click', () => {
          if (createdWindow.isDestroyed()) return;
          if (createdWindow.isMinimized()) createdWindow.restore();
          createdWindow.show();
          createdWindow.focus();
        });
        notification.show();
      },
    }, search: { query: input => Promise.resolve(search.query(input)) }, discussionExport: {
      exportMarkdown: (owner, input) => discussionExport.exportMarkdown(input, async defaultName => {
        const result = await dialog.showSaveDialog(owner, { title: '导出讨论为 Markdown', defaultPath: join(app.getPath('documents'), defaultName), filters: [{ name: 'Markdown', extensions: ['md'] }] });
        return result.canceled || !result.filePath ? undefined : result.filePath;
      }),
    }, run: runService, rooms: roomService, settings: settingsService, host: hostService, memory: {
      getSettings: () => memories.getSettings(), setEnabled: enabled => memories.setEnabled(enabled),
      getProjectSettings: projectRoomId => memories.getProjectSettings(projectRoomId),
      setProjectUseGlobalMemory: (projectRoomId, useGlobalMemory) => memories.setProjectUseGlobalMemory(projectRoomId, useGlobalMemory),
      list: input => memories.list(input), create: input => memories.create(input), update: input => memories.update(input), delete: id => memories.delete(id),
    }, attachments: {
      addImage: input => attachments.addImage(input),
      addDocument: input => documents.addDocument(input),
      getDocumentContent: input => Promise.resolve(documents.getDocumentContent(input)),
      listProjectDocuments: input => Promise.resolve(documents.listProjectDocuments(input)),
      addProjectDocument: input => documents.addProjectDocument(input),
      setProjectDocumentEnabled: input => Promise.resolve(documents.setProjectDocumentEnabled(input)),
      deleteProjectDocument: input => Promise.resolve(documents.deleteProjectDocument(input)),
    }, usage: {
      getReport: range => usage.getReport(range),
      exportCsv: (owner, range) => usage.exportCsv(async defaultName => {
        const result = await dialog.showSaveDialog(owner, { title: '导出用量明细', defaultPath: join(app.getPath('documents'), defaultName), filters: [{ name: 'CSV', extensions: ['csv'] }] });
        return result.canceled || !result.filePath ? undefined : result.filePath;
      }, range),
    }, artifacts: {
      list: input => artifacts.list(input), listProject: input => artifacts.listProject(input), getVersion: input => artifacts.getVersion(input), edit: input => artifacts.edit(input),
      listCodeCandidates: input => artifacts.listCodeCandidates(input),
      // R14: only the file the host picks in this dialog is written; a code candidate is never saved here (R15).
      export: (owner, input) => artifacts.export(input, async (defaultName, format) => {
        const result = await dialog.showSaveDialog(owner, { title: '导出产物', defaultPath: join(app.getPath('documents'), defaultName),
          filters: format === 'markdown' ? [{ name: 'Markdown', extensions: ['md'] }] : [{ name: 'JSON', extensions: ['json'] }] });
        return result.canceled || !result.filePath ? undefined : result.filePath;
      }),
    }, codeExport: {
      preview: input => codeExport.preview(input), write: input => codeExport.write(input),
      // R15: only a folder the host picks in this dialog can be written into; the page never sends a path.
      chooseRoot: (owner, input) => codeExport.chooseRoot(input, async () => {
        const result = await dialog.showOpenDialog(owner, { title: '选择要写入的文件夹', buttonLabel: '选择这个文件夹', defaultPath: app.getPath('documents'),
          properties: ['openDirectory', 'createDirectory'] });
        return result.canceled ? undefined : result.filePaths[0];
      }),
    } });
    unregisterIpc = dispose;
    createdWindow.on('close', (event) => {
      if (shutdownRequested || !runService?.hasActiveRuns()) return;
      const result = dialog.showMessageBoxSync(createdWindow, { type: 'warning', buttons: ['取消', '退出并停止生成'], defaultId: 0, cancelId: 0, title: '正在生成', message: '仍有任务正在生成，确定退出吗？' });
      event.preventDefault();
      if (result !== 0) app.quit();
    });
    createdWindow.on('closed', () => {
      if (unregisterIpc === dispose) disposeCurrentIpc();
      if (window === createdWindow) window = undefined;
    });
  } catch (error) {
    handleStartupFailure(error);
  }
}

function disposeCurrentIpc(): void {
  const dispose = unregisterIpc;
  unregisterIpc = undefined;
  if (dispose) {
    try { dispose(); }
    finally {
      // Revoked pages cannot receive results, but their accepted writes must finish before close.
      ipcCleanup = Promise.all([ipcCleanup, dispose.drain()]).then(() => undefined);
    }
  }
}

function requestShutdown(exitCode = 0): void {
  shutdownRequested = true;
  shutdownExitCode = Math.max(shutdownExitCode, exitCode);
  if (shutdownPromise) return;
  // Assign the barrier before calling cleanup, which may synchronously trigger another quit.
  shutdownPromise = Promise.resolve().then(async () => {
    try {
      if (initializationPromise) await initializationPromise;
      try {
        await runService?.shutdown();
      }
      finally {
        await memoryOrganizer?.shutdown();
        await ipcCleanup;
      }
    } catch (error) {
      shutdownExitCode = 1;
      console.error('AI Roundtable shutdown failed', error);
    } finally {
      const closingDatabase = database;
      database = undefined;
      try {
        closingDatabase?.close();
      } catch (error) {
        shutdownExitCode = 1;
        console.error('AI Roundtable database close failed', error);
      }
      app.exit(shutdownExitCode);
    }
  });
  try {
    disposeCurrentIpc();
  } catch (error) {
    shutdownExitCode = 1;
    console.error('AI Roundtable IPC cleanup failed', error);
  }
  const closingWindow = window;
  window = undefined;
  try {
    if (closingWindow && !closingWindow.isDestroyed()) closingWindow.destroy();
  } catch (error) {
    shutdownExitCode = 1;
    console.error('AI Roundtable window cleanup failed', error);
  }
}

function handleStartupFailure(error: unknown): void {
  if (shutdownRequested) return;
  console.error('AI Roundtable startup failed', error);
  dialog.showErrorBox('AI 圆桌启动失败', error instanceof Error ? error.message : String(error));
  requestShutdown(1);
}
