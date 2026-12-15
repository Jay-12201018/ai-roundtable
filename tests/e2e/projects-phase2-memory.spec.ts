import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_KEY, expect, test } from './support/app';
import { root, type RunningApp } from './support/app';
import { textIn } from './support/fixture';

const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');
const screenshots = join(root, 'docs/verification/projects-phase2-memory-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_MEMORY_SCREENS);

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

test('记忆管理: 设置、项目和讨论页都使用同一套 typed memory API', async ({ harness }) => {
  const { fixture } = harness;
  fixture.reply = body => isSchedule(body) ? '{"speakers":[]}' : '收到。';
  fixture.chunks = 1;
  fixture.chunkMs = 1;
  const running = await harness.launch();
  const { page } = running;
  const provider = await running.api('settings.createProvider', { name: 'DeepSeek 直连', kind: 'compatible', baseUrl: 'https://api.deepseek.com', isDefault: true, defaultModelId: 'deepseek-flash', customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }] });
  await running.api('settings.setKey', { providerId: provider.id, apiKey: FAKE_KEY });
  await page.reload();
  await page.waitForSelector('.sidebar');

  await running.api('memory.create', { scope: 'global', content: '主持人偏好短句。', sourceType: 'manual' });
  await running.api('memory.create', { scope: 'global', content: '这条会被删除。', sourceType: 'manual' });
  await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
  await page.locator('.settings-nav').getByRole('button', { name: '记忆' }).click();
  await expect(page.getByRole('heading', { name: '关于你的记忆' })).toBeVisible();
  await expect(page.getByText('主持人偏好短句。')).toBeVisible();
  await capture(running, 'settings-memory');
  await page.getByRole('button', { name: '删除「这条会被删除。」' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByText('这条会被删除。')).toHaveCount(0);

  const project = await running.api('rooms.createRoom', { name: '记忆项目', objective: '' });
  await page.reload();
  await page.waitForSelector('.sidebar');
  await page.getByRole('list', { name: '项目' }).getByRole('button', { name: '记忆项目', exact: true }).click();
  const projectMemory = page.getByRole('region', { name: '项目记忆' });
  await expect(projectMemory).toBeVisible();
  await projectMemory.getByRole('button', { name: '添加记忆' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('textbox', { name: '记忆内容' }).fill('项目只在本地试点。');
  await editor.getByRole('button', { name: '保存' }).click();
  await expect(projectMemory.getByText('项目只在本地试点。')).toBeVisible();
  await projectMemory.getByRole('switch', { name: '在本项目中使用全局记忆（项目开关）' }).click();
  await expect.poll(async () => (await running.api<{ useGlobalMemory: boolean }>('memory.getProjectSettings', project.id)).useGlobalMemory).toBe(false);
  await capture(running, 'project-memory');

  await page.locator('.sidebar .sb-new').click();
  await page.getByRole('textbox', { name: '第一条消息' }).fill('请记住这个讨论的目标');
  await page.getByRole('textbox', { name: '第一条消息' }).press('Enter');
  await expect(page.getByRole('button', { name: /本场当前使用了 1 条记忆/u })).toBeVisible();
  await page.getByRole('button', { name: /本场当前使用了 1 条记忆/u }).click();
  await expect(page.getByText('主持人偏好短句。')).toBeVisible();
  await capture(running, 'discussion-memory-expanded');
  await running.expectNoNetwork();
  await running.quit();
});
