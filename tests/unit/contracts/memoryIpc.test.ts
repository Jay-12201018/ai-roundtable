// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ipcContracts } from '../../../src/shared/contracts/ipc';
import { memoryCreateInputSchema } from '../../../src/shared/schemas/memory';

describe('memory IPC contract', () => {
  it('publishes typed management channels without exposing context-only reads', () => {
    expect(Object.keys(ipcContracts).filter(channel => channel.startsWith('memory.'))).toEqual([
      'memory.getSettings', 'memory.setEnabled', 'memory.getProjectSettings', 'memory.setProjectUseGlobalMemory',
      'memory.list', 'memory.create', 'memory.update', 'memory.delete',
    ]);
    expect(ipcContracts['memory.getSettings'].input.safeParse(undefined).success).toBe(true);
    expect(ipcContracts['memory.setEnabled'].input.safeParse({ enabled: false }).success).toBe(true);
    expect(ipcContracts['memory.create'].input.safeParse({ scope: 'global', content: '偏好', sourceType: 'manual' }).success).toBe(true);
    expect(ipcContracts['memory.list'].input.safeParse(undefined).success).toBe(true);
    expect(memoryCreateInputSchema.safeParse({ scope: 'project', projectRoomId: 'project-a', content: '决定', sourceType: 'manual' }).success).toBe(true);
    expect(memoryCreateInputSchema.safeParse({ scope: 'global', content: '开场偏好', sourceType: 'task', sourceRoomId: 'project-a', sourceRunId: 'run-1' }).success).toBe(true);
    expect(memoryCreateInputSchema.safeParse({ scope: 'global', content: '缺 runId', sourceType: 'task', sourceRoomId: 'project-a' }).success).toBe(false);
    expect(memoryCreateInputSchema.safeParse({ scope: 'global', content: '同时带 messageId', sourceType: 'task', sourceRoomId: 'project-a', sourceRunId: 'run-1', sourceMessageId: 'm-1' }).success).toBe(false);
    expect(memoryCreateInputSchema.safeParse({ scope: 'global', content: 'message 带 runId', sourceType: 'message', sourceRoomId: 'project-a', sourceRunId: 'run-1', sourceMessageId: 'm-1' }).success).toBe(false);
    expect(memoryCreateInputSchema.safeParse({ scope: 'global', content: 'manual 带 runId', sourceType: 'manual', sourceRunId: 'run-1' }).success).toBe(false);
  });
});
