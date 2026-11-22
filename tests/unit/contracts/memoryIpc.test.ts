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
  });
});
