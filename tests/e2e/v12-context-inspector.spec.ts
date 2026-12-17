import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, root, seedDeepSeekRoom, statusHas, test, type Harness, type RunningApp } from './support/app';
import { memberOf, textIn } from './support/fixture';

const captureDir = process.env.ROUNDTABLE_V12_9A_SCREENS
  ? join(root, 'docs', 'verification', 'v12-9a-screens')
  : undefined;

async function captureScreen(running: RunningApp, filename: string) {
  if (!captureDir) return;
  await running.page.waitForTimeout(260);
  const base64 = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'),
  );
  mkdirSync(captureDir, { recursive: true });
  writeFileSync(join(captureDir, filename), Buffer.from(base64, 'base64'));
}

async function setWindowSize(running: RunningApp, width: number, height = 840) {
  await running.app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!);
    },
    [width, height],
  );
  await expect.poll(() => running.page.evaluate(() => window.innerWidth)).toBe(width);
}

async function setThemeViaPalette(page: Page, theme: 'light' | 'dark') {
  const targetCmd = theme === 'light' ? '切换浅色主题' : '切换深色主题';
  await page.keyboard.press('Meta+k');
  const palette = page.getByRole('dialog', { name: '搜索或命令' });
  await expect(palette).toBeVisible();
  const input = palette.getByRole('combobox', { name: '搜索讨论、项目或命令' });
  await input.fill(targetCmd);
  await input.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
}

function writeFixtureFile(harness: Harness, name: string, content: string): string {
  const target = join(harness.profile, name);
  writeFileSync(target, content, 'utf8');
  return target;
}

const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');

test('v1.2 9A: 克制请求详情入口、实际发送上下文与 Prompt Cache 命中只读透视抽屉（双主题 E2E）', async ({ harness }) => {
  test.setTimeout(180_000);
  const { fixture } = harness;
  fixture.chunks = 2;
  fixture.chunkMs = 15;
  fixture.reasoningChunks = 1;

  fixture.reasoning = body => {
    if (isSchedule(body)) return undefined;
    const who = memberOf(body) ?? '成员';
    return `${who}内部思考（PRIVATE_REASONING_TOKEN）：需核对幂等键与降级策略。`;
  };

  fixture.reply = body => {
    if (isSchedule(body)) {
      const prompt = textIn(body.messages.at(-1));
      if (prompt.includes('上线前最大的风险')) {
        return JSON.stringify({
          mode: 'opinion',
          relation: 'new_topic',
          topic: '并行盲答风险评估',
          speakers: [
            { name: '产品', intent: 'reply', length: 'medium' },
            { name: '工程', intent: 'reply', length: 'medium' },
          ],
          more: false,
        });
      }
      return JSON.stringify({
        mode: 'opinion',
        relation: 'new_topic',
        topic: '支付回调方案评审',
        speakers: [
          { name: '产品', intent: 'reply', length: 'medium' },
          { name: '工程', intent: 'reply', length: 'medium' },
        ],
        more: false,
      });
    }
    const who = memberOf(body) ?? '成员';
    return `${who}结论：建议优先校验回调签名并落库唯一约束，避免重复入账。`;
  };

  const running = await harness.launch();
  const { page } = running;
  await setWindowSize(running, 1320, 860);

  const seeded = await seedDeepSeekRoom(running, '9A 透视项目', {
    chat: true,
    names: [
      ['产品', '产品'],
      ['工程', '工程'],
    ],
  });
  await running.api('rooms.updateRoom', {
    id: seeded.room.id,
    name: seeded.room.name,
    objective: '支付网关核心重构',
    brief: '所有回调处理必须保证幂等性与完整审计日志。',
  });

  await setThemeViaPalette(page, 'light');

  // Open project -> start a new discussion with an attached markdown spec document
  await page.locator('.sidebar .sb-item', { hasText: '9A 透视项目' }).first().click();
  await page.locator('.room-page').getByRole('button', { name: '新讨论' }).click();

  const docPath = writeFixtureFile(
    harness,
    'payment-callback-spec.md',
    '# 回调规范\n1. 验签失败立即返回 401。\n2. 业务单号 + 渠道号联合唯一索引。\n',
  );
  await page.locator('.composer-plus-btn').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /添加图片或文档/u }).click();
  await (await chooser).setFiles([docPath]);
  await expect(page.getByRole('list', { name: /待发送的文档/u }).getByText('payment-callback-spec.md')).toBeVisible();

  // Turn off 并行盲答 for Round 1 so Round 1 verifies serial discussion (blindIsolated = false) and Round 2 verifies blind batch (blindIsolated = true)
  const taskBlindToggle = page.getByRole('button', { name: /并行盲答/u });
  if ((await taskBlindToggle.getAttribute('aria-pressed')) === 'true') {
    await taskBlindToggle.click();
  }

  const firstInput = page.getByRole('textbox', { name: '第一条消息' });
  await firstInput.fill('请各位结合附件文档评审支付回调方案');
  await firstInput.press('Enter');

  await statusHas(page, '等你说话');
  await expect(page.locator('.msg.is-chat')).toHaveCount(2);

  // Host bubble has no 请求详情 / 透视实际上下文
  const hostBubble = page.locator('.msg.is-host').first();
  await expect(hostBubble.getByRole('button', { name: '请求详情' })).toHaveCount(0);
  await expect(hostBubble.getByRole('button', { name: '透视实际上下文' })).toHaveCount(0);

  // Open 请求详情 on the second member message (工程): main action bar has no extra button before expanding
  const secondMsg = page.locator('.msg.is-chat').nth(1);
  await expect(secondMsg.getByRole('button', { name: '透视实际上下文' })).toHaveCount(0);
  await secondMsg.hover();
  await secondMsg.getByRole('button', { name: '请求详情' }).click();
  const detailsRegion = secondMsg.getByRole('region', { name: '请求详情' });
  await expect(detailsRegion).toBeVisible();
  const inspectBtn = detailsRegion.getByRole('button', { name: '透视实际上下文' });
  await expect(inspectBtn).toBeVisible();
  await captureScreen(running, '04-light-message-details-entry.png');

  // Open the ContextInspectorDrawer
  await inspectBtn.click();
  const drawer = page.getByRole('dialog', { name: /工程/u });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByLabel('Token 与缓存命中概览')).toBeVisible();
  await expect(drawer).toContainText('deepseek-flash');
  await expect(drawer).toContainText('300');
  await expect(drawer).toContainText('100');
  await expect(drawer).toContainText('33.3%');
  await expect(drawer.getByRole('progressbar', { name: '缓存命中率' })).toHaveAttribute('aria-valuenow', '33');

  const guardsRegion = drawer.getByRole('region', { name: '上下文安全与缓存工程守卫' });
  await expect(guardsRegion).toContainText('静态前缀隔离');
  await expect(guardsRegion).toContainText('思考过程已剥离');
  await expect(guardsRegion).toContainText(/本场已剥离 \d+ 条 <think> 思考过程，未送入模型/u);
  await expect(guardsRegion).toContainText('文档安全引用');
  await expect(guardsRegion).not.toContainText('并行盲答隔离');
  await captureScreen(running, '01-light-drawer-default.png');

  // Expand both Static Prefix and first Dynamic History message, verify content & zero reasoning leak
  const staticSection = drawer.getByRole('region', { name: '静态前缀 · System（Prompt Cache 命中区）' });
  await staticSection.getByRole('button', { name: '展开全文' }).click();
  await expect(staticSection).toContainText('所有回调处理必须保证幂等性与完整审计日志');

  const dynamicSection = drawer.getByRole('region', { name: '动态历史 · Messages' });
  await dynamicSection.getByRole('button', { name: '展开正文' }).first().click();
  await expect(dynamicSection).toContainText('payment-callback-spec.md');
  await expect(dynamicSection).toContainText('验签失败立即返回 401');
  expect(await drawer.textContent()).not.toContain('PRIVATE_REASONING_TOKEN');
  await captureScreen(running, '02-light-drawer-expanded.png');

  // Esc closes drawer
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);

  // Editing an agent message creates an edit version without requestId -> no 透视实际上下文; switching back restores it
  await secondMsg.hover();
  await secondMsg.getByRole('button', { name: '修改' }).click();
  const editArea = secondMsg.getByRole('textbox', { name: '修改消息内容' });
  await editArea.fill('工程结论（主持人修订版）：仅保留核心约束。');
  await editArea.press('Enter');
  await expect(secondMsg).toContainText('主持人修改');
  await expect(detailsRegion.getByRole('button', { name: '透视实际上下文' })).toHaveCount(0);
  await secondMsg.hover();
  await secondMsg.getByRole('button', { name: '查看上一个版本' }).click();
  await expect(detailsRegion.getByRole('button', { name: '透视实际上下文' })).toBeVisible();
  // Collapse 请求详情 before next step
  await secondMsg.hover();
  await secondMsg.getByRole('button', { name: '请求详情' }).click();

  // Switch to Dark theme, trigger parallel blind round, and inspect one blind card
  await setThemeViaPalette(page, 'dark');
  const blindToggle = page.getByRole('button', { name: /并行盲答/u });
  if ((await blindToggle.getAttribute('aria-pressed')) !== 'true') {
    await blindToggle.click();
  }
  const chatInput = page.getByRole('textbox', { name: '发消息' });
  await chatInput.fill('从稳定性角度看，这个回调方案上线前最大的风险与边界是什么？');
  await chatInput.press('Enter');

  await statusHas(page, '等你说话');
  const blindGroup = page.locator('.blind-group').last();
  await expect(blindGroup).toBeVisible();
  const blindCard = blindGroup.locator('.msg.is-chat').first();
  await blindCard.hover();
  await blindCard.getByRole('button', { name: '请求详情' }).click();
  await blindCard.getByRole('button', { name: '透视实际上下文' }).click();

  const darkDrawer = page.getByRole('dialog', { name: /实际发送上下文|产品|工程/u });
  await expect(darkDrawer).toBeVisible();
  await expect(darkDrawer.getByRole('region', { name: '上下文安全与缓存工程守卫' })).toContainText('并行盲答隔离');
  await expect(darkDrawer).toContainText('33.3%');
  await captureScreen(running, '03-dark-drawer-blind-cache.png');

  await page.keyboard.press('Escape');
  await expect(darkDrawer).toHaveCount(0);
  await running.expectNoNetwork();
});
