import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlobalMemoryPanel, MemoryUsage, ProjectMemorySection } from '../../../src/renderer/features/memory';
import type { MemoryApiContract } from '../../../src/shared/contracts/memory';
import type { Memory } from '../../../src/shared/schemas/memory';

const at = '2026-11-24T00:00:00.000Z';
const memory = (value: Partial<Memory> & Pick<Memory, 'id' | 'scope' | 'content'>): Memory => ({
  projectRoomId: null, sourceType: 'manual', sourceRoomId: null, sourceMessageId: null, createdAt: at, updatedAt: at, ...value,
});

function fixture(overrides: Partial<MemoryApiContract> = {}) {
  const global = [memory({ id: 'g1', scope: 'global', content: '回复保持简短。' })];
  const project = [memory({ id: 'p1', scope: 'project', projectRoomId: 'room-1', content: '项目先做两所学校。', sourceType: 'message', sourceRoomId: 'room-1', sourceMessageId: 'm1' })];
  const api: MemoryApiContract = {
    getSettings: vi.fn(async () => ({ enabled: true })),
    setEnabled: vi.fn(async ({ enabled }) => ({ enabled })),
    getProjectSettings: vi.fn(async projectRoomId => ({ projectRoomId, useGlobalMemory: true })),
    setProjectUseGlobalMemory: vi.fn(async ({ projectRoomId, useGlobalMemory }) => ({ projectRoomId, useGlobalMemory })),
    list: vi.fn(async input => input?.scope === 'project' ? project : global),
    create: vi.fn(async input => memory({ id: 'new', scope: input.scope, projectRoomId: input.projectRoomId ?? null, content: input.content })),
    update: vi.fn(async input => memory({ id: input.id, scope: input.id.startsWith('p') ? 'project' : 'global', projectRoomId: input.id.startsWith('p') ? 'room-1' : null, content: input.content })),
    delete: vi.fn(async () => {}),
    ...overrides,
  };
  return { api, global, project };
}

afterEach(cleanup);

describe('全局记忆管理', () => {
  it('loads memories, adds one manually, and edits it', async () => {
    const { api } = fixture();
    render(<GlobalMemoryPanel api={api} />);
    const panel = await screen.findByRole('region', { name: '全局记忆' });
    expect(within(panel).getByText('回复保持简短。')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: '添加记忆' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '记忆内容' }), { target: { value: '先给结论。' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith({ scope: 'global', content: '先给结论。', sourceType: 'manual' }));
    await screen.findByText('回复保持简短。');
    fireEvent.click(within(panel).getByRole('button', { name: '编辑「回复保持简短。」' }));
    const edit = screen.getByRole('dialog');
    fireEvent.change(within(edit).getByRole('textbox', { name: '记忆内容' }), { target: { value: '回复更简短。' } });
    fireEvent.click(within(edit).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith({ id: 'g1', content: '回复更简短。' }));
  });

  it('requires a confirmation before deleting a global memory', async () => {
    const { api } = fixture();
    render(<GlobalMemoryPanel api={api} />);
    const panel = await screen.findByRole('region', { name: '全局记忆' });
    fireEvent.click(within(panel).getByRole('button', { name: '删除「回复保持简短。」' }));
    expect(api.delete).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('删除这条记忆？');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith({ id: 'g1' }));
  });
});

describe('项目记忆', () => {
  it('shows project memories and sends the project global-memory switch to Main', async () => {
    const { api } = fixture();
    render(<ProjectMemorySection api={api} projectRoomId="room-1" />);
    const panel = await screen.findByRole('region', { name: '项目记忆' });
    expect(within(panel).getByText('项目先做两所学校。')).toBeTruthy();
    const toggle = within(panel).getByRole('switch', { name: '在本项目中使用关于你的记忆' });
    fireEvent.click(toggle);
    await waitFor(() => expect(api.setProjectUseGlobalMemory).toHaveBeenCalledWith({ projectRoomId: 'room-1', useGlobalMemory: false }));
    fireEvent.click(within(panel).getByRole('button', { name: '添加记忆' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '记忆内容' }), { target: { value: '项目只在本地试点。' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith({ scope: 'project', projectRoomId: 'room-1', content: '项目只在本地试点。', sourceType: 'manual' }));
  });
});

describe('讨论页记忆摘要', () => {
  it('counts the Main-selected memories and expands their contents', async () => {
    const { api } = fixture();
    render(<MemoryUsage api={api} roomId="room-1" roomKind="project" />);
    const summary = await screen.findByText('本场使用了 2 条记忆');
    expect(summary).toBeTruthy();
    fireEvent.click(summary);
    expect(screen.getByText('回复保持简短。')).toBeTruthy();
    expect(screen.getByText('项目先做两所学校。')).toBeTruthy();
    expect(api.getProjectSettings).toHaveBeenCalledWith('room-1');
    expect(api.list).toHaveBeenCalledWith({ scope: 'global' });
    expect(api.list).toHaveBeenCalledWith({ scope: 'project', projectRoomId: 'room-1' });
  });

  it('shows zero when global memory is disabled', async () => {
    const { api } = fixture({ getSettings: vi.fn(async () => ({ enabled: false })) });
    render(<MemoryUsage api={api} roomId="room-1" roomKind="project" />);
    expect(await screen.findByText('本场没有使用记忆')).toBeTruthy();
    expect(api.list).not.toHaveBeenCalled();
  });
});
