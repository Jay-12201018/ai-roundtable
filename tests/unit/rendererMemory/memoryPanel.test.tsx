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

  it('makes manual and discussion provenance explicit', async () => {
    const { api } = fixture({
      list: vi.fn(async () => [
        memory({ id: 'g1', scope: 'global', content: '回复保持简短。' }),
        memory({ id: 'g2', scope: 'global', content: '项目采用两阶段试点。', sourceType: 'message', sourceRoomId: 'room-1', sourceMessageId: 'm1',
          sourceContext: { discussionName: '招生试点', messageId: 'm1', messagePreview: '主持人：先做两所学校。', messageCreatedAt: '2026-11-23T12:34:00.000Z' } }),
      ]),
    });
    render(<GlobalMemoryPanel api={api} />);
    const panel = await screen.findByRole('region', { name: '全局记忆' });
    expect(within(panel).getByText(/手动添加 · 没有讨论来源/u)).toBeTruthy();
    expect(within(panel).getByText(/来自讨论（经主持人确认）/u)).toBeTruthy();
    expect(within(panel).getByText(/来源讨论：招生试点/u)).toBeTruthy();
    expect(within(panel).getByText(/来源消息：主持人：先做两所学校。/u)).toBeTruthy();
    expect(within(panel).getByText(/来源时间：/u)).toBeTruthy();
  });

  it('explains the global switch scope in its label and help text', async () => {
    const { api } = fixture();
    render(<GlobalMemoryPanel api={api} />);
    const panel = await screen.findByRole('region', { name: '全局记忆' });
    expect(within(panel).getByRole('switch', { name: '允许讨论使用记忆（全局开关）' })).toBeTruthy();
    expect(within(panel).getByText(/关闭后所有讨论都不会带全局记忆或项目记忆/u)).toBeTruthy();
  });
});

describe('项目记忆', () => {
  it('shows project memories and sends the project global-memory switch to Main', async () => {
    const { api } = fixture();
    render(<ProjectMemorySection api={api} projectRoomId="room-1" />);
    const panel = await screen.findByRole('region', { name: '项目记忆' });
    expect(within(panel).getByText('项目先做两所学校。')).toBeTruthy();
    expect(within(panel).getByText(/项目记忆只在当前项目的讨论中使用；全局记忆是否一起使用由下面开关决定/u)).toBeTruthy();
    const toggle = within(panel).getByRole('switch', { name: '在本项目中使用全局记忆（项目开关）' });
    fireEvent.click(toggle);
    await waitFor(() => expect(api.setProjectUseGlobalMemory).toHaveBeenCalledWith({ projectRoomId: 'room-1', useGlobalMemory: false }));
    fireEvent.click(within(panel).getByRole('button', { name: '添加记忆' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '记忆内容' }), { target: { value: '项目只在本地试点。' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith({ scope: 'project', projectRoomId: 'room-1', content: '项目只在本地试点。', sourceType: 'manual' }));
    expect(within(panel).getByText(/本项目仍会使用项目记忆；其他项目不受影响/u)).toBeTruthy();
  });
});

describe('讨论页记忆摘要', () => {
  it('counts the Main-selected memories and expands their contents', async () => {
    const { api } = fixture();
    render(<MemoryUsage api={api} roomId="room-1" roomKind="project" />);
    const summary = await screen.findByRole('button', { name: /本场当前使用了 2 条记忆/u });
    expect(summary).toBeTruthy();
    fireEvent.click(summary);
    expect(screen.getByText('全局记忆（1）')).toBeTruthy();
    expect(screen.getByText('本项目记忆（1）')).toBeTruthy();
    expect(screen.getByText('回复保持简短。')).toBeTruthy();
    expect(screen.getByText('项目先做两所学校。')).toBeTruthy();
    expect(api.getProjectSettings).toHaveBeenCalledWith('room-1');
    expect(api.list).toHaveBeenCalledWith({ scope: 'global' });
    expect(api.list).toHaveBeenCalledWith({ scope: 'project', projectRoomId: 'room-1' });
  });

  it('stays hidden when global memory is disabled or unused', async () => {
    const { api } = fixture({ getSettings: vi.fn(async () => ({ enabled: false })) });
    const { container } = render(<MemoryUsage api={api} roomId="room-1" roomKind="project" />);
    await waitFor(() => expect(api.getSettings).toHaveBeenCalledTimes(1));
    expect(container.firstChild).toBeNull();
    expect(screen.queryByText('本场当前没有使用记忆')).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });
});
