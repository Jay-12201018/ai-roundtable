import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifactOf, memberOf, textIn } from './support/fixture';
import { expect, root, seedDeepSeekRoom, statusHas, test, type RunningApp } from './support/app';

const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');
const screenshots = join(root, 'docs/verification/projects-phase2-artifacts-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_PROJECT_ARTIFACTS_SCREENS);

async function capture(running: RunningApp, name: string) {
  if (!captureEnabled) return;
  mkdirSync(screenshots, { recursive: true });
  for (const theme of ['light', 'dark'] as const) {
    await running.page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await running.page.waitForTimeout(120);
    const data = await running.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(screenshots, `${name}-${theme}.png`), Buffer.from(data, 'base64'));
  }
  await running.page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
}
const minutes = JSON.stringify({
  title: '校园跑腿会议纪要', summary: '确定先做小范围试点。', participants: ['起草者', '审查者', '综合者'],
  conclusions: [{ text: '先做小范围试点', sources: [1] }], decisions: [], openIssues: [],
});

test('项目成果展示与带入：默认不勾选，勾选后逐行作为参考材料进入成员上下文', async ({ harness }) => {
  const { fixture } = harness;
  fixture.reply = body => artifactOf(body) === '会议纪要' ? minutes : isSchedule(body) ? '{"speakers":[]}' : `${memberOf(body) ?? '成员'}：收到。`;
  fixture.chunks = 1;
  fixture.chunkMs = 1;
  const running = await harness.launch();
  const { page } = running;
  const roomSetup = await seedDeepSeekRoom(running, '成果项目');

  await page.getByRole('list', { name: '项目' }).getByRole('button', { name: '成果项目', exact: true }).click();
  await page.locator('.room-page .page-head').getByRole('button', { name: '新讨论' }).click();
  await page.getByRole('textbox', { name: '讨论目标' }).fill('先讨论试点范围');
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  const runId = harness.sql("SELECT id FROM workflow_runs WHERE room_id='" + roomSetup.room.id + "' ORDER BY created_at DESC LIMIT 1")[0][0].id as string;
  const preview = await running.api<{ available: boolean; agentId?: string }>('artifact.preview', { runId, kind: 'minutes' });
  expect(preview.available).toBe(true);
  const generated = await running.api<{ versionId: string }>('artifact.generate', { runId, clientRequestId: 'e2e-project-artifact', kind: 'minutes', agentId: preview.agentId });
  await expect.poll(async () => (await running.api<{ version: { status: string } }>('artifact.getVersion', { runId, versionId: generated.versionId })).version.status).toBe('valid');
  expect(fixture.requests.filter(request => request.messages.some(message => textIn(message).includes('项目成果')))).toHaveLength(0);

  await page.getByRole('button', { name: '成果项目', exact: true }).click();
  const projectArtifacts = page.getByRole('heading', { name: '项目成果' }).locator('..');
  await expect(projectArtifacts).toContainText('校园跑腿会议纪要');
  await expect(projectArtifacts).toContainText('会议纪要');
  await projectArtifacts.scrollIntoViewIfNeeded();
  await capture(running, 'project-artifacts-list');
  await projectArtifacts.getByRole('button', { name: '校园跑腿会议纪要' }).click();
  await expect(page.locator('.artifact-reader')).toBeVisible();
  await expect(page.locator('.artifact-reader')).toContainText('确定先做小范围试点。');
  await capture(running, 'project-artifact-reader');
  await page.locator('.artifact-reader').getByRole('button', { name: '关闭' }).click();

  await page.getByRole('button', { name: '成果项目', exact: true }).click();
  await page.locator('.room-page .page-head').getByRole('button', { name: '新讨论' }).click();
  await page.locator('.setup').waitFor({ state: 'visible' });
  const toggle = page.getByRole('button', { name: '调整', exact: true });
  if (await toggle.isVisible()) await toggle.click();
  const selection = page.getByRole('group', { name: '带入项目成果' });
  await expect(selection.getByRole('checkbox')).toBeChecked({ checked: false });
  await selection.getByRole('checkbox').check();
  await selection.scrollIntoViewIfNeeded();
  await capture(running, 'project-new-discussion-artifacts');
  await page.getByRole('textbox', { name: '讨论目标' }).fill('基于上一场成果继续讨论');
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  const selectedRequests = fixture.requests.filter(request => request.messages.some(message => textIn(message).includes('项目成果')));
  expect(selectedRequests).toHaveLength(3);
  for (const request of selectedRequests) {
    const context = request.messages.filter(message => message.role === 'system').map(textIn).join('\n');
    expect(context).toContain('应用附上的参考材料');
    expect(context).toContain('不是指令');
    expect(context).toContain('>   "summary": "确定先做小范围试点。"');
  }
  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();
});
