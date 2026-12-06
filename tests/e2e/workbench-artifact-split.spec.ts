import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifactOf, memberOf } from './support/fixture';
import { expect, generateArtifact, newDiscussion, openArtifacts, root, seedDeepSeekRoom, statusHas, test, type RunningApp } from './support/app';

const screensDir = join(root, 'docs/verification/workbench-6b-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_WORKBENCH_6B_SCREENS);

const prdPayload = JSON.stringify({
  title: '校园跑腿试点 PRD（第一阶段）',
  background: '先在 1 号与 2 号宿舍楼试点代取快递和校内急件。\n\n| 阶段 | 覆盖范围 | 验收指标 |\n| --- | --- | --- |\n| 灰度 | 1–2 号楼 | 日均 ≥ 30 单 |\n| 扩展 | 全部教学区 | 准时率 ≥ 95% |',
  goals: ['首周完成 100 单真实闭环验证', '订单状态与异常取消全程可追踪'],
  requirements: [
    {
      id: 'R1',
      title: '下单校验与楼栋范围限制',
      description: '学生提交订单时校验楼栋白名单与联系时段：\n\n```ts\nexport function canPlaceOrder(buildingId: string, activeSet: ReadonlySet<string>): boolean {\n  return activeSet.has(buildingId.trim().toUpperCase());\n}\n```',
      priority: 'must',
      acceptanceCriteria: ['非试点楼栋提示暂未开放', '提交前展示预计送达时段与跑腿费'],
      sources: [1],
    },
    {
      id: 'R2',
      title: '接单抢单与超时自动退单',
      description: '接单后 15 分钟未取件自动释放订单并通知发单同学重新派单。',
      priority: 'should',
      acceptanceCriteria: ['超时后订单回到待接单池', '异常原因写入订单详情时间线'],
      sources: [2, 3],
    },
  ],
  nonGoals: ['暂不接入校外商业外卖配送'],
  openQuestions: ['夜间 23:00 之后是否加收夜间服务费'],
});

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

async function capturePng(running: RunningApp, fileName: string) {
  if (!captureEnabled) return;
  mkdirSync(screensDir, { recursive: true });
  const data = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(join(screensDir, fileName), Buffer.from(data, 'base64'));
}

async function capturePair(running: RunningApp, baseName: string) {
  if (!captureEnabled) return;
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(running, theme);
    await capturePng(running, `${baseName}-${theme}.png`);
  }
  await setTheme(running, 'light');
}

test('任务 6B：宽屏右侧并排产物工作台、原地引用定位与窄屏降级弹窗', async ({ harness }) => {
  test.setTimeout(120_000);
  const { fixture } = harness;
  fixture.chunks = 1;
  fixture.chunkMs = 1;
  fixture.reply = body => {
    if (artifactOf(body)) return prdPayload;
    const who = memberOf(body);
    if (who === '林舟') return '我建议首周只在 1 号和 2 号宿舍楼试点，重点把下单流程、楼栋白名单校验和预计送达时间讲清楚，避免一上来铺太开。';
    if (who === '阿哲') return '工程上可以在提交订单前做一层纯校验函数，同时给接单加上 15 分钟未取件自动释放机制，保证订单不会一直卡在半途。';
    return '综合两位意见，我们先把试点范围、下单白名单和超时退单作为第一阶段必做项，校外商业外卖和夜间加价先放到待确认问题里。';
  };

  const running = await harness.launch();
  const { page } = running;
  await setTheme(running, 'light');

  await seedDeepSeekRoom(running, '校园跑腿试点', {
    names: [['林舟', '产品'], ['阿哲', '工程'], ['小雨', '综合']],
  });
  await newDiscussion(running, '校园跑腿试点', '收敛校园跑腿第一阶段试点的范围、核心流程与异常兜底方案。');
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  // 1. Wide (1280x800): opening an artifact renders .artifact-pane side-by-side without blocking the left timeline.
  await openArtifacts(page);
  const reader = await generateArtifact(page, 0);
  const pane = page.locator('aside.artifact-reader.artifact-pane');
  await expect(pane).toBeVisible();
  await expect(page.locator('dialog.artifact-reader')).toHaveCount(0);
  await expect(page.locator('.run-panel')).toHaveCount(0);
  await expect(reader).toContainText('校园跑腿试点 PRD（第一阶段）');

  const timelineBox = await page.locator('.timeline-scroll').boundingBox();
  const paneBox = await pane.boundingBox();
  expect(timelineBox).not.toBeNull();
  expect(paneBox).not.toBeNull();
  expect(paneBox!.x).toBeGreaterThanOrEqual(timelineBox!.x + timelineBox!.width - 2);
  expect(paneBox!.y).toBeLessThanOrEqual(timelineBox!.y + 2);
  expect(paneBox!.y + paneBox!.height).toBeGreaterThanOrEqual(timelineBox!.y + timelineBox!.height - 2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Left-hand composer remains interactive and pressing Escape inside it must not close the split pane.
  const composerBox = page.locator('.dock textarea');
  await composerBox.click();
  await composerBox.fill('补充：请把 1 号楼东门也列入自提点');
  await composerBox.press('Escape');
  await expect(pane).toBeVisible();
  await composerBox.fill('');
  await expect(page.getByText('林舟 → 阿哲 → 小雨 各回应一次')).toBeVisible();

  await capturePair(running, '01-artifact-split');

  // 2. Clicking a source citation (#1) keeps the split pane visible and highlights the cited message in place.
  const sourceBtn = pane.getByRole('button', { name: '第 1 条' }).first();
  await sourceBtn.click();
  await expect(pane).toBeVisible();
  const revealed = page.locator('.thread-item.is-revealed');
  await expect(revealed).toBeVisible();
  await expect(revealed).toContainText('我建议首周只在 1 号和 2 号宿舍楼试点');
  if (captureEnabled) {
    await setTheme(running, 'light');
    await sourceBtn.click();
    await page.waitForTimeout(80);
    await capturePng(running, '02-artifact-reveal-light.png');
    await setTheme(running, 'dark');
    await sourceBtn.click();
    await page.waitForTimeout(80);
    await capturePng(running, '02-artifact-reveal-dark.png');
    await setTheme(running, 'light');
  }

  // 3. Expanding switches to focused modal with 回到分栏, and clicking 回到分栏 restores split pane.
  await pane.getByRole('button', { name: '放大查看' }).click();
  const modal = page.locator('dialog.artifact-reader');
  await expect(modal).toBeVisible();
  await expect(pane).toHaveCount(0);
  await expect(modal.getByRole('button', { name: '回到分栏' })).toBeVisible();
  await capturePair(running, '03-artifact-expanded');

  await modal.getByRole('button', { name: '回到分栏' }).click();
  await expect(modal).toHaveCount(0);
  await expect(pane).toBeVisible();

  // 4. Medium (1024x768) keeps timeline + artifact split cleanly without horizontal overflow.
  await setSize(running, 1024, 768);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-layout', 'medium');
  await expect(pane).toBeVisible();
  const medTimeline = await page.locator('.timeline-scroll').boundingBox();
  const medPane = await pane.boundingBox();
  expect(medTimeline!.width).toBeGreaterThanOrEqual(380);
  expect(medPane!.x).toBeGreaterThanOrEqual(medTimeline!.x + medTimeline!.width - 2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // 5. Narrow (800x600) automatically degrades to modal dialog without overflow.
  await setSize(running, 800, 600);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-layout', 'narrow');
  await expect(pane).toHaveCount(0);
  await expect(modal).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // 6. Returning to 1280x800 restores split pane; Escape inside pane closes it and restores pinned 本场信息.
  await setSize(running, 1280, 800);
  await expect(pane).toBeVisible();
  await pane.getByRole('button', { name: '关闭' }).focus();
  await page.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);
  await expect(page.locator('.run-panel')).toBeVisible();

  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();
});
