import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_KEY, expect, root, statusHas, test, type RunningApp } from './support/app';
import { memberOf, textIn } from './support/fixture';

const screensDir = join(root, 'docs/verification/workbench-6c-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_WORKBENCH_6C_SCREENS);

const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');

async function setTheme(running: RunningApp, theme: 'light' | 'dark') {
  await running.page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
  await running.page.waitForTimeout(150);
}

async function capturePng(running: RunningApp, fileName: string) {
  if (!captureEnabled) return;
  mkdirSync(screensDir, { recursive: true });
  const data = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(join(screensDir, fileName), Buffer.from(data, 'base64'));
}

test('任务 6C：自动提炼精炼标题、顶栏原地重命名、⌘K 全局检索与桌面快捷键', async ({ harness }) => {
  test.setTimeout(150_000);
  const { fixture } = harness;
  fixture.chunks = 1;
  fixture.chunkMs = 1;

  let nextTopic: string | undefined = '跑腿定价补贴与兜底方案';
  fixture.reply = body => {
    if (isSchedule(body)) {
      return JSON.stringify({
        mode: 'opinion',
        relation: 'new_topic',
        ...(nextTopic ? { topic: nextTopic } : {}),
        speakers: [
          { name: '林舟', intent: 'reply', length: 'short' },
          { name: '阿哲', intent: 'reply', length: 'short' },
        ],
        more: false,
      });
    }
    const who = memberOf(body) ?? '林舟';
    if (who === '林舟') return '建议首周先对 1–2 号宿舍楼试点，重点盯下单转化率与配送时长。';
    return '同意分层试点，同时对 15 分钟未取件订单自动退单并记录异常日志。';
  };

  let running = await harness.launch();
  let page = running.page;
  await setTheme(running, 'light');

  // Seed one default DeepSeek service and a project with group-chat members so both project runs and ⌘N standalone discussions have ready models.
  const provider = await running.api('settings.createProvider', {
    name: 'DeepSeek 直连',
    kind: 'compatible',
    baseUrl: 'https://api.deepseek.com',
    isDefault: true,
    defaultModelId: 'deepseek-flash',
    customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
  });
  await running.api('settings.setKey', { providerId: provider.id, apiKey: FAKE_KEY });
  const seededRoom = await running.api('rooms.createRoom', { name: '校园跑腿产品', objective: '' });
  for (const [index, [displayName, role]] of ([['林舟', '产品'], ['阿哲', '工程'], ['小雨', '综合']] as const).entries()) {
    await running.api('rooms.createAgent', {
      roomId: seededRoom.id,
      displayName,
      roleTemplateId: role,
      systemPrompt: '',
      providerId: provider.id,
      modelId: 'deepseek-flash',
      enabled: true,
      displayOrder: index,
    });
  }
  await running.page.reload();
  await running.page.waitForSelector('.sidebar');

  // 1. Start a project group-chat discussion with a verbose spoken prompt -> reading.topic becomes title.
  await page.locator('.sidebar .sb-item', { hasText: '校园跑腿产品' }).first().click();
  await page.locator('.room-page').getByRole('button', { name: '新讨论' }).click();
  const rawTask1 = '请问各位，帮我分析一下校园跑腿第一阶段应该如何制定定价补贴策略与超时兜底机制？';
  const box1 = page.getByRole('textbox', { name: '第一条消息' });
  await box1.click();
  await box1.fill(rawTask1);
  await expect(page.getByRole('button', { name: '发送' })).toBeEnabled();
  await box1.press('Enter');

  await statusHas(page, '等你说话');
  await expect(page.locator('.topbar h1')).toHaveText('跑腿定价补贴与兜底方案');
  await expect(page.locator('.sb-runs .sb-item', { hasText: '跑腿定价补贴与兜底方案' })).toBeVisible();

  // Verify raw task text remains untouched in SQLite while title is distilled.
  const [runsAfterFirst] = harness.sql('SELECT task, title FROM workflow_runs ORDER BY created_at ASC');
  expect(runsAfterFirst).toEqual([{ task: rawTask1, title: '跑腿定价补贴与兜底方案' }]);

  // 2. Press ⌘N to open a new standalone discussion, and test deterministic local distillation when topic is omitted.
  nextTopic = undefined;
  await page.keyboard.press('Meta+n');
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();

  const rawTask2 = '麻烦大家一起讨论一下：周报导出工具性能优化，重点看超大 Excel 与 CSV 文件的分片流式解析机制。';
  const box2 = page.getByRole('textbox', { name: '第一条消息' });
  await box2.click();
  await box2.fill(rawTask2);
  await expect(page.getByRole('button', { name: '发送' })).toBeEnabled();
  await box2.press('Enter');

  await statusHas(page, '等你说话');
  await expect(page.locator('.topbar h1')).toHaveText('周报导出工具性能优化');
  await expect(page.getByRole('list', { name: '最近讨论' }).getByText('周报导出工具性能优化')).toBeVisible();

  // Switch back to the project's discussion to view both project run and standalone recent discussion together.
  await page.locator('.sidebar .sb-item', { hasText: '校园跑腿产品' }).first().click();
  await page.locator('.sb-runs .sb-item', { hasText: '跑腿定价补贴与兜底方案' }).click();
  await expect(page.locator('.topbar h1')).toHaveText('跑腿定价补贴与兜底方案');
  await expect(page.getByRole('button', { name: '搜索或命令' })).toBeVisible();

  await capturePng(running, '01-light-distilled-title.png');

  // 3. Inline rename on Topbar using real Chinese IME composition and Enter submit.
  await page.getByRole('button', { name: '重命名讨论' }).click();
  const renameInput = page.getByRole('textbox', { name: '讨论标题' });
  await expect(renameInput).toBeVisible();
  await running.ime('xiaoyuanpaotui', '校园跑腿定价终审');
  await capturePng(running, '02-light-inline-rename.png');
  await renameInput.press('Enter');

  await expect(page.locator('.topbar h1')).toHaveText('校园跑腿定价终审');
  await expect(page.locator('.sb-runs .sb-item', { hasText: '校园跑腿定价终审' })).toBeVisible();

  // 4. Open ⌘K Command Palette, inspect initial grouped list, then search by original raw task keyword.
  await page.keyboard.press('Meta+k');
  const palette = page.getByRole('dialog', { name: '搜索或命令' });
  await expect(palette).toBeVisible();
  await expect(palette.getByText('讨论', { exact: true })).toBeVisible();
  await expect(palette.getByText('项目', { exact: true })).toBeVisible();
  await expect(palette.getByText('快捷命令', { exact: true })).toBeVisible();
  await capturePng(running, '03-light-command-palette.png');

  const searchInput = palette.getByRole('combobox', { name: '搜索讨论、项目或命令' });
  await searchInput.fill('补贴');
  const hitOption = palette.getByRole('option', { name: /校园跑腿定价终审/u });
  await expect(hitOption).toBeVisible();
  await expect(hitOption).toHaveAttribute('aria-selected', 'true');
  await expect(hitOption).toContainText('原目标：');
  await capturePng(running, '04-light-palette-search.png');

  // Escape closes palette.
  await searchInput.press('Escape');
  await expect(palette).toHaveCount(0);

  // 5. Desktop shortcuts: ⌘\ toggles sidebar, ⌘. toggles 本场信息 panel.
  await expect(page.locator('.app-side')).toBeVisible();
  await page.keyboard.press('Meta+\\');
  await expect(page.locator('.app-side')).toHaveCount(0);
  await page.keyboard.press('Meta+\\');
  await expect(page.locator('.app-side')).toBeVisible();

  await expect(page.locator('.run-panel')).toHaveCount(0);
  await page.keyboard.press('Meta+.');
  await expect(page.locator('.run-panel')).toBeVisible();
  await page.keyboard.press('Meta+.');
  await expect(page.locator('.run-panel')).toHaveCount(0);

  // Switch to dark theme via ⌘K command palette.
  await page.keyboard.press('Meta+k');
  await page.getByRole('combobox', { name: '搜索讨论、项目或命令' }).fill('深色');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

  // 6. Full Electron restart verifies SQLite title persistence and dark theme + ⌘K jump.
  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();

  running = await harness.launch();
  page = running.page;
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await expect(page.getByRole('list', { name: '最近讨论' }).getByText('周报导出工具性能优化')).toBeVisible();

  // Open project in sidebar so project runs are also indexed, then search via ⌘K in dark theme.
  await page.locator('.sidebar .sb-item', { hasText: '校园跑腿产品' }).first().click();
  await expect(page.locator('.room-page').getByText('校园跑腿定价终审')).toBeVisible();

  await page.keyboard.press('Meta+k');
  const darkPalette = page.getByRole('dialog', { name: '搜索或命令' });
  await expect(darkPalette).toBeVisible();
  const darkSearch = darkPalette.getByRole('combobox', { name: '搜索讨论、项目或命令' });
  await darkSearch.fill('终审');
  await expect(darkPalette.getByRole('option', { name: /校园跑腿定价终审/u })).toHaveAttribute('aria-selected', 'true');
  await capturePng(running, '05-dark-command-palette.png');

  await darkSearch.press('Enter');
  await expect(darkPalette).toHaveCount(0);
  await expect(page.locator('.topbar h1')).toHaveText('校园跑腿定价终审');
  await expect(page.locator('.sb-runs .sb-item', { hasText: '校园跑腿定价终审' })).toBeVisible();
  await capturePng(running, '06-dark-renamed-workbench.png');

  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();
});
