import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { memberOf } from './support/fixture';
import { FAKE_KEY, expect, root, statusHas, test, type RunningApp } from './support/app';

const captureDir = process.env.ROUNDTABLE_V11_7A_SCREENS
  ? join(root, 'docs', 'verification', 'v11-7a-screens')
  : undefined;

async function captureScreen(running: RunningApp, filename: string) {
  if (!captureDir) return;
  await running.page.waitForTimeout(250);
  const base64 = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'),
  );
  mkdirSync(captureDir, { recursive: true });
  writeFileSync(join(captureDir, filename), Buffer.from(base64, 'base64'));
}

async function setWindowSize(running: RunningApp, width: number, height = 820) {
  await running.app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!);
    },
    [width, height],
  );
  await expect.poll(() => running.page.evaluate(() => window.innerWidth)).toBe(width);
}

async function connectService(page: Page, service: RegExp) {
  await page.locator('dialog[open]').getByRole('button', { name: service }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('textbox', { name: 'API Key' }).fill(FAKE_KEY);
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

async function pickModel(page: Page, choice: { service: string; id: string }) {
  const option = page.locator(`dialog[open] select optgroup[label="${choice.service}"] option`, {
    hasText: `（${choice.id}）`,
  });
  const value = await option.getAttribute('value');
  expect(value, `Model ${choice.service}/${choice.id} should exist in selector`).toBeTruthy();
  await page.locator('dialog[open]').getByLabel('模型').selectOption(value!);
}

async function setMemberModel(page: Page, index: number, choice: { service: string; id: string }) {
  const triggers = page.locator('button[aria-label$="：编辑、排序、归档、删除"]');
  await triggers.nth(index).click();
  await page.getByRole('menuitem', { name: /编辑/u }).click();
  await pickModel(page, choice);
  await page.locator('dialog[open]').getByRole('button', { name: '保存' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

async function waitForTabOrButton(page: Page, name: string | RegExp) {
  const tab = page.getByRole('tab', { name });
  if (await tab.count()) {
    await tab.first().click();
    return;
  }
  await page.getByRole('button', { name }).first().click();
}

test('v1.1 7A: 多档思考强度、请求详情与兼容提示、上下文水位条与后台完成通知设置（双主题 E2E）', async ({ harness }) => {
  test.setTimeout(240_000);
  const { fixture } = harness;

  fixture.reply = body => {
    const promptJson = JSON.stringify(body.messages);
    if (promptJson.includes('【请写摘要】')) {
      return '摘要结论：各模型已就架构权衡达成一致，建议优先落地分段摘要以控制输入水位。';
    }
    if (promptJson.includes('【高水位测试】')) {
      return `${memberOf(body) ?? '成员'}要点：` +
        '为确保上下文窗口处于合理水位并兼顾推理解析深度，建议在接近阈值时触发阶段摘要压缩历史发言，降低输入消耗并保留关键结论。'.repeat(6);
    }
    return `${memberOf(body) ?? '成员'}（${body.service}/${body.model}）已完成本轮分析。`;
  };

  const running = await harness.launch();
  const { page } = running;
  await setWindowSize(running, 1280, 820);

  // 1. 连接 DeepSeek，再去设置连接 Kimi、通义千问，并把常用阵容 3 位成员配置为三家不同模型
  await page.getByRole('button', { name: '连接…' }).click();
  await connectService(page, /^DeepSeek/u);
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();

  await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
  await page.getByRole('button', { name: '外观' }).first().click();
  await page.getByRole('button', { name: '浅色' }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');

  await page.getByRole('button', { name: '服务' }).first().click();
  await page.getByRole('button', { name: '添加服务' }).click();
  await connectService(page, /^Kimi/u);
  await page.getByRole('button', { name: '添加服务' }).click();
  await connectService(page, /^通义千问/u);

  await page.getByRole('button', { name: '常用阵容' }).first().click();
  await expect(page.locator('button[aria-label$="：编辑、排序、归档、删除"]')).toHaveCount(3);
  await setMemberModel(page, 0, { service: 'DeepSeek', id: 'deepseek-flash' });
  await setMemberModel(page, 1, { service: 'Kimi', id: 'kimi-k3.1-pro' });
  await setMemberModel(page, 2, { service: '通义千问', id: 'qwen3.8-max' });

  // 2. 回到新讨论，打开 7 档思考强度选择器并校验诚实兼容提示（截图 01 - 浅色）
  await page.getByRole('button', { name: '关闭设置' }).click();
  await page.locator('.sidebar button.sb-new').click();
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();

  const effortTrigger = page.getByRole('button', { name: '思考强度：自动' });
  await expect(effortTrigger).toBeVisible();
  await effortTrigger.click();

  const listbox = page.getByRole('listbox', { name: '思考强度' });
  await expect(listbox.getByRole('option')).toHaveCount(7);
  await listbox.press('ArrowDown'); // 高亮「关闭（直答）」—— Kimi kimi-k3.1-pro 不支持关闭思考
  await expect(listbox.locator('.effort-foot')).toContainText('部分成员不支持此档位，将按模型默认处理');
  await captureScreen(running, '01-light-effort-picker.png');

  // 选中「极高」发起混合厂商讨论，验证 3 家请求体字段 & askSchedule 仍走 fastReply
  await listbox.getByRole('option', { name: /极高/u }).click();
  await expect(page.getByRole('button', { name: '思考强度：极高' })).toBeVisible();

  const round1Start = fixture.requests.length;
  const firstInput = page.getByRole('textbox', { name: '第一条消息' });
  await firstInput.fill('大家对技术架构各自有什么建议？');
  await firstInput.press('Enter');

  await statusHas(page, '等你说话');
  const round1Reqs = fixture.requests.slice(round1Start);
  const round1MemberReqs = round1Reqs.filter(req => req.maxTokens >= 512);
  const deepseekReq1 = round1MemberReqs.find(req => req.service === 'deepseek' && req.model === 'deepseek-flash');
  const kimiReq1 = round1MemberReqs.find(req => req.service === 'kimi' && req.model === 'kimi-k3.1-pro');
  const qwenReq1 = round1MemberReqs.find(req => req.service === 'qwen' && req.model === 'qwen3.8-max');

  expect(deepseekReq1?.raw).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'max' });
  expect(kimiReq1?.raw).toMatchObject({ reasoning_effort: 'high' });
  expect(qwenReq1?.raw).toMatchObject({ enable_thinking: true, thinking_budget: 24576 });

  // 校验消息「请求详情」显示「思考强度」及其官方映射说明
  const firstMsg = page.locator('.msg.is-chat').first();
  await firstMsg.hover();
  const detailBtn = firstMsg.getByRole('button', { name: '请求详情' });
  await detailBtn.click();
  await expect(firstMsg.getByRole('region', { name: '请求详情' })).toContainText('思考强度');
  await expect(firstMsg.getByRole('region', { name: '请求详情' })).toContainText(/极高（.+映射为/u);
  await firstMsg.hover();
  await detailBtn.click();

  // 3. 验证「本场信息 › 进度」上下文水位条（<70% 浅色，截图 02）
  const panel = page.locator('aside[aria-label="本场信息"]');
  if (!(await panel.isVisible())) {
    await page.getByRole('button', { name: '本场信息' }).click();
  }
  await waitForTabOrButton(page, '进度');
  const pressureRegion = panel.getByRole('region', { name: '上下文水位' });
  await expect(pressureRegion).toBeVisible();
  await expect(pressureRegion).toContainText(/已用 .+ \/ .+ tokens（\d+%）/u);
  await expect(pressureRegion.locator('.pressure-track.is-ok')).toBeVisible();
  await expect(panel).toContainText('当前思考强度：极高');
  await captureScreen(running, '02-light-context-meter.png');

  // 3.5 发送一条开放式插话（classification='open'）触发 askSchedule，验证在「极高」强度下内部调度仍固定走 fastReply（maxTokens=400）
  const openStart = fixture.requests.length;
  const interjectInput = page.locator('.composer textarea');
  await interjectInput.fill('怎么权衡落地顺序与耦合度');
  await interjectInput.press('Enter');
  await expect.poll(
    () => fixture.requests.slice(openStart).filter(req => req.maxTokens >= 512).length,
    { timeout: 30_000 },
  ).toBeGreaterThanOrEqual(1);
  await statusHas(page, '等你说话');
  const scheduleReqs = fixture.requests.slice(openStart).filter(req => req.maxTokens === 400);
  expect(scheduleReqs.length).toBeGreaterThan(0);
  for (const req of scheduleReqs) {
    expect(req.raw.reasoning_effort).toBeUndefined();
    expect(req.raw.thinking_budget).toBeUndefined();
    expect(req.raw.enable_thinking).not.toBe(true);
    if (req.service === 'deepseek') expect(req.raw.thinking).toEqual({ type: 'disabled' });
  }

  // 4. 在进行后切换到「关闭（直答）」插话，验证 DeepSeek disabled、Kimi 省略（防 400）、Qwen disable & 请求详情透明说明
  await page.getByRole('button', { name: '思考强度：极高' }).click();
  await page.getByRole('listbox', { name: '思考强度' }).getByRole('option', { name: /关闭（直答）/u }).click();
  await expect(page.getByRole('button', { name: '思考强度：关闭' })).toBeVisible();

  const round2Start = fixture.requests.length;
  await interjectInput.fill('大家再补充一句上线建议？');
  await interjectInput.press('Enter');

  await expect.poll(
    () => fixture.requests.slice(round2Start).filter(req => req.maxTokens >= 512).length,
    { timeout: 30_000 },
  ).toBeGreaterThanOrEqual(3);
  await statusHas(page, '等你说话');

  const round2MemberReqs = fixture.requests.slice(round2Start).filter(req => req.maxTokens >= 512);
  const deepseekReq2 = round2MemberReqs.find(req => req.service === 'deepseek' && req.model === 'deepseek-flash');
  const kimiReq2 = round2MemberReqs.find(req => req.service === 'kimi' && req.model === 'kimi-k3.1-pro');
  const qwenReq2 = round2MemberReqs.find(req => req.service === 'qwen' && req.model === 'qwen3.8-max');

  expect(deepseekReq2?.raw).toMatchObject({ thinking: { type: 'disabled' } });
  expect(deepseekReq2?.raw.reasoning_effort).toBeUndefined();
  expect(kimiReq2?.raw.thinking).toBeUndefined();
  expect(kimiReq2?.raw.reasoning_effort).toBeUndefined();
  expect(qwenReq2?.raw).toMatchObject({ enable_thinking: false });

  // 找到 Kimi 本轮（含「（kimi/kimi-k3.1-pro）」的最后一条）气泡并展开请求详情验证透明说明
  const kimiMessages = page.locator('.msg', { hasText: '（kimi/kimi-k3.1-pro）' });
  const kimiLast = kimiMessages.last();
  await kimiLast.hover();
  await kimiLast.getByRole('button', { name: '请求详情' }).click();
  await expect(kimiLast.getByRole('region', { name: '请求详情' })).toContainText(
    '思考强度关闭（Kimi 该模型不支持调节，已按模型默认发送）',
  );

  // 5. 设置页 › 外观 › 桌面提醒开关展示 + 持久化验证（截图 03 - 浅色）
  await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
  await page.getByRole('button', { name: '外观' }).first().click();
  const notifySwitch = page.getByRole('switch', { name: '后台讨论完成时通知' });
  await expect(notifySwitch).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('应用窗口不在前台时，本轮讨论完成后发送一条系统通知，点击可切回窗口')).toBeVisible();
  await captureScreen(running, '03-light-settings-notify.png');

  await notifySwitch.click();
  await expect(notifySwitch).toHaveAttribute('aria-checked', 'false');
  await page.reload();
  await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
  await page.getByRole('button', { name: '外观' }).first().click();
  const notifySwitchReloaded = page.getByRole('switch', { name: '后台讨论完成时通知' });
  await expect(notifySwitchReloaded).toHaveAttribute('aria-checked', 'false');
  await notifySwitchReloaded.click();
  await expect(notifySwitchReloaded).toHaveAttribute('aria-checked', 'true');

  // 6. 切换深色主题，检验选择器与正常水位条深色视觉（截图 04 & 05）
  await page.getByRole('button', { name: '深色' }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

  await page.getByRole('button', { name: '关闭设置' }).click();
  await page.locator('.sidebar button.sb-new').click();
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  await page.getByRole('button', { name: /^思考强度：/u }).click();
  const darkListbox = page.getByRole('listbox', { name: '思考强度' });
  await darkListbox.press('End');
  await darkListbox.press('ArrowUp'); // 高亮「极高」—— 全部成员均支持
  await expect(darkListbox.locator('.effort-foot')).toContainText('当前成员均支持此档位，将按各服务官方协议发送');
  await captureScreen(running, '04-dark-effort-picker.png');
  await darkListbox.press('Escape');

  // 切回上一场最近讨论查看深色正常水位条
  await page.locator('.sidebar .sb-recents .sb-item').first().click();
  if (!(await panel.isVisible())) {
    await page.getByRole('button', { name: '本场信息' }).click();
  }
  await waitForTabOrButton(page, '进度');
  await expect(panel.getByRole('region', { name: '上下文水位' })).toBeVisible();
  await captureScreen(running, '05-dark-context-meter.png');

  // 7. 通过真实 Provider 配置把模型上下文调至紧缺区间（70%-94% near），验证琥珀色高水位提示与原地「生成摘要」快捷按钮（截图 06 - 深色）
  await page.evaluate(async () => {
    const summaries = await window.roundtable.settings.listProviderSummaries();
    for (const summary of summaries) {
      const cfg = await window.roundtable.settings.getProviderConfiguration({ id: summary.id });
      const url = cfg?.baseUrl ?? '';
      const targetId = url.includes('deepseek.com')
        ? 'deepseek-flash'
        : url.includes('moonshot.cn')
          ? 'kimi-k3.1-pro'
          : url.includes('dashscope.aliyuncs.com')
            ? 'qwen3.8-max'
            : undefined;
      if (!cfg || !targetId) continue;
      const customModels = cfg.customModels.some(model => model.id === targetId)
        ? cfg.customModels.map(model =>
            model.id === targetId
              ? { ...model, contextWindowTokens: 9000, maxOutputTokens: 512 }
              : model,
          )
        : [
            ...cfg.customModels,
            { id: targetId, name: targetId, contextWindowTokens: 9000, maxOutputTokens: 512 },
          ];
      await window.roundtable.settings.updateProvider({
        id: cfg.id,
        name: cfg.name,
        kind: cfg.kind,
        baseUrl: cfg.baseUrl,
        enabled: cfg.enabled,
        isDefault: cfg.isDefault,
        defaultModelId: cfg.defaultModelId,
        customModels,
      });
    }
  });

  await page.locator('.sidebar button.sb-new').click();
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  const highStart = fixture.requests.length;
  const highBox = page.getByRole('textbox', { name: '第一条消息' });
  await highBox.fill(
    '【高水位测试】大家怎么看我们在桌面端引入多档思考强度、分厂商参数降级以及动态上下文水位提醒后的工程复杂度与首轮上线风险，各自有什么建议？',
  );
  await highBox.press('Enter');
  await expect.poll(
    () => fixture.requests.slice(highStart).filter(req => req.maxTokens >= 512).length,
    { timeout: 30_000 },
  ).toBeGreaterThanOrEqual(3);
  await statusHas(page, '等你说话');

  if (!(await panel.isVisible())) {
    await page.getByRole('button', { name: '本场信息' }).click();
  }
  await waitForTabOrButton(page, '进度');
  const nearRegion = panel.getByRole('region', { name: '上下文水位' });
  await expect(nearRegion).toBeVisible();
  await expect(nearRegion.locator('.pressure-track.is-near')).toBeVisible();
  await expect(nearRegion).toContainText('上下文已较满，建议生成讨论摘要以减少后续输入消耗');
  const quickSummarizeBtn = nearRegion.getByRole('button', { name: '生成摘要' });
  await expect(quickSummarizeBtn).toBeVisible();
  await captureScreen(running, '06-dark-context-near-warning.png');

  await quickSummarizeBtn.click();
  await expect(page.locator('dialog[open], .summary-card, .timeline')).toBeVisible();
});
