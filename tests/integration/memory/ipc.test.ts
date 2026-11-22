// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { Database } from '../../../src/main/database/Database';
import { MemoryService } from '../../../src/main/memory/MemoryService';
import { registerIpc } from '../../../src/main/ipc/registerIpc';

const fixture = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock('electron', () => ({ ipcMain: {
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => fixture.handlers.set(channel, handler),
  removeHandler: (channel: string) => fixture.handlers.delete(channel),
} }));
vi.mock('../../../src/main/windows/createMainWindow', () => ({ isTrustedIpcSender: () => true, isTrustedRenderer: () => true }));

const databases: Database[] = [];
const disposers: Array<() => void> = [];
afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); for (const database of databases.splice(0)) database.close(); fixture.handlers.clear(); });

const invoke = (channel: string, input: unknown) => fixture.handlers.get(channel)!({}, input);

describe('memory IPC integration', () => {
  it('routes typed host memory management through Main and keeps project lists scoped', async () => {
    const database = new Database(':memory:'); database.initialize(); databases.push(database);
    const projectA = database.createRoom({ id: 'project-a', name: '项目 A', objective: '' });
    const projectB = database.createRoom({ id: 'project-b', name: '项目 B', objective: '' });
    const memory = new MemoryService(database);
    disposers.push(registerIpc({ webContents: { send: () => {} } } as unknown as BrowserWindow, {
      run: { onEvent: () => () => {} }, rooms: {}, settings: {}, host: {}, usage: { getReport: () => ({}), exportCsv: async () => ({}) }, memory,
    } as never));

    const created = await invoke('memory.create', { scope: 'project', projectRoomId: projectA.id, content: 'A 的决定', sourceType: 'manual' });
    expect(created).toMatchObject({ version: 1, ok: true, data: { scope: 'project', projectRoomId: projectA.id, content: 'A 的决定' } });
    expect(await invoke('memory.list', { scope: 'project', projectRoomId: projectA.id })).toMatchObject({ ok: true, data: [expect.objectContaining({ projectRoomId: projectA.id })] });
    expect(await invoke('memory.list', { scope: 'project', projectRoomId: projectB.id })).toMatchObject({ ok: true, data: [] });
    expect(await invoke('memory.setEnabled', { enabled: false })).toMatchObject({ ok: true, data: { enabled: false } });
    expect(memory.getSettings()).toEqual({ enabled: false });
  });
});
