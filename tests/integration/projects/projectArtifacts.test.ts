// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../../src/main/database/Database';
import { ArtifactService } from '../../../src/main/artifact/ArtifactService';
import { ContractError } from '../../../src/shared/contracts/errors';

const validMinutes = JSON.stringify({ title: '项目结论', summary: '采用方案 A', participants: ['成员'], conclusions: [{ text: '结论', sources: [1] }], decisions: [], openIssues: [] });

function fixture() {
  const db = new Database(':memory:');
  db.initialize();
  const projectA = db.createRoom({ id: 'project-a', name: '项目 A', objective: '' });
  const projectB = db.createRoom({ id: 'project-b', name: '项目 B', objective: '' });
  db.insertRun({ id: 'run-a', roomId: projectA.id, status: 'completed', workflowSnapshot: {}, task: 'A 讨论' });
  db.insertRun({ id: 'run-b', roomId: projectB.id, status: 'completed', workflowSnapshot: {}, task: 'B 讨论' });
  db.insertMessage({ id: 'message-a', roomId: projectA.id, runId: 'run-a', senderType: 'agent', senderName: '成员', content: '讨论结论' });
  db.insertMessage({ id: 'message-b', roomId: projectB.id, runId: 'run-b', senderType: 'agent', senderName: '成员', content: '其他结论' });
  db.insertArtifact({ id: 'artifact-a', runId: 'run-a', roomId: projectA.id, kind: 'minutes', clientRequestId: 'artifact-a' });
  db.insertArtifactVersion({ id: 'version-a', artifactId: 'artifact-a', runId: 'run-a', origin: 'generate', clientRequestId: 'version-a', agentId: 'agent-a', sources: ['message-a'] });
  db.insertArtifactRequest({ requestId: 'request-a', versionId: 'version-a', runId: 'run-a', agentId: 'agent-a', inputSnapshot: { requestId: 'request-a', modelId: 'mock', agentRole: 'minutes', turnIndex: 0, messages: [{ role: 'user', content: 'x' }] } });
  db.setArtifactOutput('version-a', validMinutes);
  db.finishArtifactRequest('request-a', 'completed');
  db.validateArtifactVersion('version-a', { contentJson: validMinutes });
  return { db, projectA, projectB };
}

describe('project artifacts and discussion references', () => {
  let current: ReturnType<typeof fixture> | undefined;
  afterEach(() => current?.db.close());

  it('lists only effective artifacts from the current project with source discussion metadata', () => {
    current = fixture();
    const f = current;
    const service = new ArtifactService(f.db, { notifyArtifact() {} });
    const list = service.listProject({ projectRoomId: f.projectA.id });
    expect(list.artifacts).toEqual([expect.objectContaining({ artifactId: 'artifact-a', runId: 'run-a', versionId: 'version-a', title: '项目结论', sourceDiscussion: expect.objectContaining({ task: 'A 讨论' }) })]);
    expect(() => service.listProject({ projectRoomId: f.projectB.id })).not.toThrow();
    expect(service.listProject({ projectRoomId: f.projectB.id }).artifacts).toEqual([]);
  });

  it('accepts same-project valid versions, rejects cross-project and invalid versions', () => {
    current = fixture();
    current.db.insertRun({ id: 'target', roomId: current.projectA.id, status: 'idle', workflowSnapshot: {} });
    expect(() => current!.db.assertDiscussionArtifactVersions('target', ['version-a'])).not.toThrow();
    expect(() => current!.db.assertDiscussionArtifactVersions('target', ['version-b'])).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
    expect(() => current!.db.insertDiscussionArtifactRefs('target', ['version-a'])).not.toThrow();
    expect(current!.db.listDiscussionArtifacts('target')).toEqual([expect.objectContaining({ versionId: 'version-a', projectRoomId: current!.projectA.id, content: expect.stringContaining('"summary": "采用方案 A"') })]);
  });

  it('rejects references for an independent discussion and duplicate selections', () => {
    current = fixture();
    const raw = (current.db as unknown as { db: { prepare(sql: string): { run(...values: unknown[]): void } } }).db;
    raw.prepare("INSERT INTO rooms(id,name,objective,kind,default_mode,created_at,updated_at) VALUES('standalone','独立讨论','','standalone','group-chat','2026-11-20T00:00:00.000Z','2026-11-20T00:00:00.000Z')").run();
    current.db.insertRun({ id: 'standalone-run', roomId: 'standalone', status: 'idle', workflowSnapshot: {} });
    expect(() => current!.db.assertDiscussionArtifactVersions('standalone-run', ['version-a'])).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
    current.db.insertRun({ id: 'target', roomId: current.projectA.id, status: 'idle', workflowSnapshot: {} });
    expect(() => current!.db.assertDiscussionArtifactVersions('target', ['version-a', 'version-a'])).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
  });
});
