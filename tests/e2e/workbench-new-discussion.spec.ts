import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_KEY, expect, root, test, type RunningApp } from './support/app';
import { memberOf, textIn } from './support/fixture';

const screensDir = join(root, 'docs/verification/workbench-6a-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_WORKBENCH_6A_SCREENS);

const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');

async function setTheme(running: RunningApp, theme: 'light' | 'dark') {
  await running.page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
  await running.page.waitForTimeout(150);
}

async function setSize(running: RunningApp, width: number, height: number) {
  await running.app.evaluate(({ BrowserWindow }, [w, h]) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!);
  }, [width, height]);
  await expect.poll(() => running.page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);
}

async function capturePair(running: RunningApp, baseName: string) {
  if (!captureEnabled) return;
  mkdirSync(screensDir, { recursive: true });
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(running, theme);
    const data = await running.app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(screensDir, `${baseName}-${theme}.png`), Buffer.from(data, 'base64'));
  }
  await setTheme(running, 'light');
}

test('任务 6A：新讨论页输入框中心化、空右侧栏收起与配置卡折叠记忆', async ({ harness }) => {
  test.setTimeout(120_000);
  const { fixture } = harness;
  fixture.chunks = 1;
  fixture.chunkMs = 1;
  fixture.reply = body => isSchedule(body)
    ? JSON.stringify({ speakers: [{ name: '产品', intent: 'reply', length: 'short' }] })
    : `${memberOf(body) ?? '产品'}：我们先确认试点范围。`;

  const running = await harness.launch();
  const { page } = running;
  await setTheme(running, 'light');

  // Connect one service via real UI wizard so startup lands directly on a clean standalone new-discussion page.
  await page.getByRole('button', { name: '连接…' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: /^DeepSeek/u }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('textbox', { name: 'API Key' }).fill(FAKE_KEY);
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();

  // 1. Right-hand empty 本场信息 panel & toggle are hidden on new discussion.
  await expect(page.locator('.run-panel')).toHaveCount(0);
  await expect(page.locator('.app-context')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '本场信息' })).toHaveCount(0);

  // 2. Centered TaskComposer is inside .empty-room and visually above the default-collapsed setup bar (D187).
  await expect(page.locator('.dock.is-centered')).toBeVisible();
  await expect(page.locator('.dock')).toHaveCount(1);
  await expect(page.locator('.setup.is-collapsed')).toBeVisible();
  await expect(page.getByRole('button', { name: '调整' })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.setup-list')).toHaveCount(0);
  const composerBox = await page.locator('.dock.is-centered .composer').boundingBox();
  const collapsedBox = await page.locator('.setup.is-collapsed').boundingBox();
  expect(composerBox).not.toBeNull();
  expect(collapsedBox).not.toBeNull();
  expect(collapsedBox!.height).toBeLessThanOrEqual(48);
  expect(composerBox!.y + composerBox!.height).toBeLessThan(collapsedBox!.y);
  await capturePair(running, '02-new-discussion-collapsed');

  // Popovers open cleanly downwards in centered mode without clipping at the top edge.
  await page.getByRole('button', { name: '更多设置' }).click();
  const settingsPop = await page.locator('.settings-pop').boundingBox();
  expect(settingsPop).not.toBeNull();
  expect(settingsPop!.y).toBeGreaterThanOrEqual(composerBox!.y + composerBox!.height);
  expect(settingsPop!.y + settingsPop!.height).toBeLessThanOrEqual(800);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-pop')).toHaveCount(0);

  await page.getByRole('button', { name: '点名' }).click();
  const mentionPop = await page.locator('.mention-pop').boundingBox();
  expect(mentionPop).not.toBeNull();
  expect(mentionPop!.y).toBeGreaterThanOrEqual(composerBox!.y + composerBox!.height);
  expect(mentionPop!.y + mentionPop!.height).toBeLessThanOrEqual(800);
  await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: '第一条消息' }).fill('');

  // 3. Expand setup card on demand and remember preference across reload.
  await page.getByRole('button', { name: '调整', exact: true }).click();
  await expect(page.locator('.setup.is-collapsed')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '收起', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.setup-list .setup-row')).toHaveCount(3);
  const expandedComposerBox = await page.locator('.dock.is-centered .composer').boundingBox();
  const setupBox = await page.locator('.setup').boundingBox();
  expect(expandedComposerBox).not.toBeNull();
  expect(setupBox).not.toBeNull();
  expect(expandedComposerBox!.y + expandedComposerBox!.height).toBeLessThan(setupBox!.y);

  // Fits on a single 1280×800 screen without horizontal or vertical clipping.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await page.evaluate(() => {
    const area = document.querySelector('.discussion-empty')!;
    return area.scrollHeight <= area.clientHeight + 1;
  })).toBe(true);
  await capturePair(running, '01-new-discussion-centered');

  await page.reload();
  await page.waitForSelector('.app-shell');
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  await expect(page.locator('.setup.is-collapsed')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '收起', exact: true })).toHaveAttribute('aria-expanded', 'true');
  expect(await page.evaluate(() => localStorage.getItem('roundtable.setupCollapsed'))).toBe('false');

  // Collapse again and verify persistence.
  await page.getByRole('button', { name: '收起', exact: true }).click();
  await expect(page.locator('.setup.is-collapsed')).toBeVisible();
  await expect(page.getByRole('button', { name: '调整', exact: true })).toHaveAttribute('aria-expanded', 'false');
  expect(await page.evaluate(() => localStorage.getItem('roundtable.setupCollapsed'))).toBe('true');

  // 4. Expand setup card back and verify 1024×768 and 800×600 narrow viewport adaptation.
  await page.getByRole('button', { name: '调整', exact: true }).click();
  await expect(page.locator('.setup.is-collapsed')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '收起', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.setup-list .setup-row')).toHaveCount(3);

  await setSize(running, 1024, 768);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-layout', 'medium');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await page.evaluate(() => {
    const area = document.querySelector('.discussion-empty')!;
    return area.scrollHeight <= area.clientHeight + 1;
  })).toBe(true);

  await setSize(running, 800, 600);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-layout', 'narrow');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const narrowComposer = await page.locator('.dock.is-centered .composer').boundingBox();
  expect(narrowComposer).not.toBeNull();
  expect(narrowComposer!.y).toBeGreaterThanOrEqual(0);
  expect(narrowComposer!.y + narrowComposer!.height).toBeLessThanOrEqual(600);
  await capturePair(running, '03-new-discussion-narrow');

  // 5. Restore 1280×800 and start discussion: right-hand panel capability returns (collapsed by default in D187, opens on click).
  await setSize(running, 1280, 800);
  const box = page.getByRole('textbox', { name: '第一条消息' });
  await box.click();
  await running.ime('kaishi', '先讨论试点范围');
  await box.press('Enter');

  await expect(page.getByText('产品：我们先确认试点范围。')).toBeVisible();
  await expect(page.getByRole('button', { name: '本场信息', exact: true })).toBeVisible();
  await expect(page.locator('.run-panel')).toHaveCount(0);
  await page.getByRole('button', { name: '本场信息', exact: true }).click();
  await expect(page.locator('.run-panel')).toBeVisible();
  await expect(page.locator('.dock.is-centered')).toHaveCount(0);
  await expect(page.locator('.dock')).toBeVisible();

  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();
});
