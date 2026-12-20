import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { FAKE_KEY, expect, newDiscussion, root, statusHas, test, type RunningApp } from '../e2e/support/app';
import { memberOf, textIn } from '../e2e/support/fixture';

const screensDir = join(root, 'docs', 'verification', 'v12-10a-screens');
const isSchedule = (body: Parameters<typeof memberOf>[0]) => textIn(body.messages[0]).includes('调度程序');

async function setWindowSize(running: RunningApp, width: number, height: number) {
  await running.app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!);
    },
    [width, height],
  );
  await expect.poll(() => running.page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
  await page.waitForTimeout(260);
}

async function connectService(page: Page, service: RegExp) {
  await page.locator('dialog[open]').getByRole('button', { name: service }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('textbox', { name: 'API Key' }).fill(FAKE_KEY);
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

async function capturePng(running: RunningApp, fileName: string, theme: 'light' | 'dark', assertSidebarVeilAlpha?: number) {
  mkdirSync(screensDir, { recursive: true });
  await running.page.mouse.move(10, 10);
  await running.page.waitForTimeout(240);
  const rawBase64 = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'),
  );
  // capturePage() omits macOS NSVisualEffectView vibrancy behind transparent pixels;
  // assert raw alpha first, then composite onto a subtle simulated desktop tone so viewers
  // display true Tint Veil legibility without premultiplied-alpha PNG fringing.
  const result = await running.page.evaluate(
    async ({ b64, isDark, expectedAlpha }) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'image/png' });
      const bitmap = await createImageBitmap(blob);
      const rawCanvas = document.createElement('canvas');
      rawCanvas.width = bitmap.width;
      rawCanvas.height = bitmap.height;
      const rawCtx = rawCanvas.getContext('2d')!;
      rawCtx.drawImage(bitmap, 0, 0);
      const sample = rawCtx.getImageData(100, 400, 1, 1).data;
      const outCanvas = document.createElement('canvas');
      outCanvas.width = bitmap.width;
      outCanvas.height = bitmap.height;
      const ctx = outCanvas.getContext('2d')!;
      const grad = ctx.createLinearGradient(0, 0, bitmap.width, bitmap.height);
      if (isDark) {
        grad.addColorStop(0, '#10141C');
        grad.addColorStop(0.5, '#0B0D12');
        grad.addColorStop(1, '#12101A');
      } else {
        grad.addColorStop(0, '#CFD9EA');
        grad.addColorStop(0.5, '#E4E7EE');
        grad.addColorStop(1, '#D8DCE6');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, bitmap.width, bitmap.height);
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      return {
        alpha: sample[3],
        expectedAlpha,
        outB64: outCanvas.toDataURL('image/png').replace(/^data:image\/png;base64,/u, ''),
      };
    },
    { b64: rawBase64, isDark: theme === 'dark', expectedAlpha: assertSidebarVeilAlpha ?? null },
  );
  if (assertSidebarVeilAlpha !== undefined) {
    expect(Math.abs(result.alpha - assertSidebarVeilAlpha)).toBeLessThanOrEqual(3);
  }
  writeFileSync(join(screensDir, fileName), Buffer.from(result.outB64, 'base64'));
}

test('任务 10A 视觉自审实拍：macOS 原生通透材质体系、MemberOrb 几何徽标与首页去噪（8 张双主题 Retina）', async ({ harness }) => {
  test.setTimeout(180_000);
  const { fixture } = harness;
  fixture.chunks = 2;
  fixture.chunkMs = 10;
  fixture.reasoningChunks = 1;

  fixture.reasoning = body => {
    if (isSchedule(body)) return undefined;
    return `${memberOf(body) ?? '成员'}：先核对幂等键、并发边界与降级策略。`;
  };

  fixture.reply = body => {
    if (isSchedule(body)) {
      return JSON.stringify({
        mode: 'opinion',
        relation: 'new_topic',
        topic: '支付回调幂等与监控评审',
        speakers: [
          { name: '产品', intent: 'reply', length: 'short' },
          { name: '工程', intent: 'reply', length: 'short' },
          { name: '总结', intent: 'reply', length: 'short' },
        ],
        more: false,
      });
    }
    const who = memberOf(body) ?? '成员';
    if (who === '产品') {
      return '**产品视角**：首期优先保证用户侧零重复扣款与清晰的对账入口，复杂补偿留待二期。';
    }
    if (who === '工程') {
      return '**工程视角**：以业务单号 + 渠道号联合唯一索引作为硬兜底，回调验签失败直接返回 401。';
    }
    return '**总结建议**：先落地数据库唯一约束与审计日志，再补充延迟告警看板。';
  };

  const running = await harness.launch();
  const { page } = running;
  await setWindowSize(running, 1280, 800);

  // Connect DeepSeek and seed one project + one finished standalone discussion so sidebar shows xs badge stack.
  await page.getByRole('button', { name: '连接…' }).click();
  await connectService(page, /^DeepSeek/u);
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();

  const providers = await running.api('settings.listProviderSummaries');
  const dsId = providers[0]!.id;
  const project = await running.api('rooms.createRoom', { name: '桌面工作台规划', objective: 'v1.2 视觉精修' });
  for (const [index, [displayName, role]] of ([['产品', '产品'], ['工程', '工程'], ['总结', '总结']] as const).entries()) {
    await running.api('rooms.createAgent', {
      roomId: project.id,
      displayName,
      roleTemplateId: role,
      systemPrompt: '',
      providerId: dsId,
      modelId: 'deepseek-flash',
      enabled: true,
      displayOrder: index,
    });
  }

  await page.reload();
  await page.waitForSelector('.sidebar');

  // Run one standalone discussion first so sidebar 最近讨论 has a row with stacked xs MemberOrb badges.
  await page.locator('.sidebar button.sb-new').click();
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  const firstInput = page.getByRole('textbox', { name: '第一条消息' });
  await firstInput.fill('请评审支付回调幂等与异常重试方案');
  await firstInput.press('Enter');
  await statusHas(page, '等你说话');
  await expect(page.locator('.msg.is-chat')).toHaveCount(3);

  // Run one project discussion too.
  await newDiscussion(running, '桌面工作台规划', 'macOS 材质分层与同心圆角走查');
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  // 1 & 2: Home (collapsed setup, 2x2 scenario grid, single-line hero capsule strip, zero bottom orbs)
  await page.locator('.sidebar button.sb-new').click();
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  const collapseBtn = page.getByRole('button', { name: '收起', exact: true });
  if (await collapseBtn.isVisible()) await collapseBtn.click();
  await expect(page.locator('.setup.is-collapsed')).toBeVisible();
  await expect(page.locator('.setup-avatars')).toHaveCount(0);
  await expect(page.locator('.hero-roundtable-aura')).toHaveCount(0);
  await expect(page.locator('.hero-roundtable-ring')).toHaveCount(0);
  await expect(page.locator('.hero-seat-name')).toHaveText(['产品', '工程', '总结']);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());

  // Verify Tier 2 content layer has ZERO backdrop-filter and Tier 3 glass overlays stay crisp.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.app-main')!).backdropFilter)).toBe('none');
  const expectedMacAlphaLight = await page.evaluate(() => document.documentElement.dataset.platform === 'mac' ? 191 : 255);
  const expectedMacAlphaDark = await page.evaluate(() => document.documentElement.dataset.platform === 'mac' ? 194 : 255);

  await setTheme(page, 'light');
  await capturePng(running, '01-home-light.png', 'light', expectedMacAlphaLight);
  await setTheme(page, 'dark');
  await capturePng(running, '02-home-dark.png', 'dark', expectedMacAlphaDark);

  // 3 & 4: Setup expanded (verify zero overflow & folded scenario pills)
  await page.getByRole('button', { name: '调整', exact: true }).click();
  await expect(page.locator('.setup.is-collapsed')).toHaveCount(0);
  await expect(page.locator('.setup-list .setup-row')).toHaveCount(3);
  expect(await page.evaluate(() => {
    const area = document.querySelector('.discussion-empty')!;
    return area.scrollHeight <= area.clientHeight + 1;
  })).toBe(true);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());

  await setTheme(page, 'light');
  await capturePng(running, '03-setup-expanded-light.png', 'light');
  await setTheme(page, 'dark');
  await capturePng(running, '04-setup-expanded-dark.png', 'dark');

  // 5 & 6: Settings Liquid Glass modal + live appearance preview
  await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await page.getByRole('button', { name: '外观' }).first().click();
  await expect(page.getByRole('region', { name: '实时预览' })).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.settings-modal')!).backdropFilter)).toContain('blur(18px)');
  await setTheme(page, 'light');
  await capturePng(running, '05-settings-glass-light.png', 'light');
  await setTheme(page, 'dark');
  await capturePng(running, '06-settings-glass-dark.png', 'dark');

  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.getByRole('dialog', { name: '设置' })).toHaveCount(0);

  // 7 & 8: 9A Context Inspector Liquid Glass drawer (open the standalone discussion from sidebar)
  await page.locator('.sidebar .sb-recent .sb-item').first().click();
  await expect(page.locator('.msg.is-chat')).toHaveCount(3);
  const secondMsg = page.locator('.msg.is-chat').nth(1);
  await secondMsg.hover();
  await secondMsg.getByRole('button', { name: '请求详情' }).click();
  await secondMsg.getByRole('button', { name: '透视实际上下文' }).click();
  const drawer = page.getByRole('dialog', { name: /工程|实际发送上下文/u });
  await expect(drawer).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.ctx-insp-drawer')!).backdropFilter)).toContain('blur(18px)');

  await setTheme(page, 'light');
  await capturePng(running, '07-context-inspector-light.png', 'light');
  await setTheme(page, 'dark');
  await capturePng(running, '08-context-inspector-dark.png', 'dark');

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await running.expectNoNetwork();
  await running.quit();
});
