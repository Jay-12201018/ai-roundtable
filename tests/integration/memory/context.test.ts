// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { MemoryService } from '../../../src/main/memory/MemoryService';
import { MockProvider } from '../../../src/main/providers/mock/MockProvider';
import type { StreamChatInput } from '../../../src/main/providers/types';
import { RunService } from '../../../src/main/services/RunService';
import { createPublicMessagesBuilder } from '../../../src/main/context/wirePublicContext';
import { memoryText } from '../../../src/main/context/transcript';

class RecordingProvider extends MockProvider {
  readonly inputs: Array<Omit<StreamChatInput, 'signal'>> = [];

  override async *streamChat(input: StreamChatInput) {
    const { signal: _signal, ...saved } = input;
    this.inputs.push(structuredClone(saved));
    yield* super.streamChat(input);
  }
}

const open: Database[] = [];
const services: RunService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.shutdown();
  for (const database of open.splice(0)) database.close();
});

describe('memory context wiring', () => {
  it('adds the selected global and project memories to every member request', async () => {
    const database = new Database(':memory:'); database.initialize(); open.push(database);
    const memory = new MemoryService(database);
    const provider = new RecordingProvider();
    const runs = new RunService(database, provider, createPublicMessagesBuilder(undefined, roomId => memory.listForContext(roomId)), undefined, undefined,
      roomId => memory.listForContext(roomId));
    services.push(runs);
    const project = runs.createDemoRoom('project');
    const other = runs.createDemoRoom('other');
    memory.create({ scope: 'global', content: '全局偏好', sourceType: 'manual' });
    memory.create({ scope: 'project', projectRoomId: project, content: '项目 A 约束', sourceType: 'manual' });
    memory.create({ scope: 'project', projectRoomId: other, content: '项目 B 私有', sourceType: 'manual' });

    const run = await runs.start({ roomId: project, task: '做一件事', workflowSnapshot: {}, maxTurns: 3 });
    await runs.waitForIdle(run.runId);
    expect(provider.inputs).toHaveLength(3);
    for (const input of provider.inputs) {
      const system = input.messages.filter(message => message.role === 'system');
      expect(system).toEqual(expect.arrayContaining([
        { role: 'system', content: memoryText(memory.listForContext(project)[0]!) },
        { role: 'system', content: memoryText(memory.listForContext(project)[1]!) },
      ]));
      expect(JSON.stringify(input.messages)).not.toContain('项目 B 私有');
    }
  });
});
