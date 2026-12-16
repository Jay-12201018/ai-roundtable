import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_KEY, expect, root, statusHas, test, threadItems, type RunningApp } from './support/app';
import { memberOf, textIn } from './support/fixture';

const screensDir = join(root, 'docs/verification/v11-7d-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_7D_SCREENS);
const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');

async function capturePng(running: RunningApp, fileName: string) {
  if (!captureEnabled) return;
  mkdirSync(screensDir, { recursive: true });
  const data = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(join(screensDir, fileName), Buffer.from(data, 'base64'));
}

test('任务 7D：一键圆桌场景预设、从任意消息分叉新讨论与模型目录保鲜', async ({ harness }) => {
  test.setTimeout(150_000);
  const { fixture } = harness;
  fixture.chunks = 1;
  fixture.chunkMs = 1;

  fixture.reply = body => {
    const prompt = textIn(body.messages.at(-1));
    if (isSchedule(body)) {
      if (prompt.includes('异步对账补偿')) {
        return JSON.stringify({
          mode: 'opinion',
          relation: 'follow_up',
          topic: '异步对账补偿设计',
          speakers: [{ name: '架构师', intent: 'reply', length: 'short' }],
          more: false,
        });
      }
      if (prompt.includes('Redis 分布式锁')) {
        return JSON.stringify({
          mode: 'opinion',
          relation: 'follow_up',
          topic: '锁与唯一索引取舍',
          speakers: [{ name: '研发负责人', intent: 'reply', length: 'short' }],
          more: false,
        });
      }
      return JSON.stringify({
        mode: 'opinion',
        relation: 'new_topic',
        topic: '支付回调幂等评审',
        speakers: [
          { name: '架构师', intent: 'reply', length: 'short' },
          { name: '安全与性能审计', intent: 'reply', length: 'short' },
          { name: '研发负责人', intent: 'reply', length: 'short' },
        ],
        more: false,
      });
    }
    const who = memberOf(body) ?? '架构师';
    const full = body.messages.map(textIn).join('\n');
    if (full.includes('异步对账补偿')) {
      return '异步对账补偿路线建议按 5 分钟滑动窗口对账，并在补偿表保留幂等流水号以防止二次入账。';
    }
    if (full.includes('Redis 分布式锁')) {
      return 'Redis 分布式锁只能降并发冲突，仍需保留数据库唯一索引作为最终一致性的硬兜底。';
    }
    if (who === '架构师') {
      return '架构上建议以商户订单号 + 回调类型作为幂等键落库，把状态流转收口到单一事务内。';
    }
    if (who === '安全与性能审计') {
      return '安全与性能审计提醒：高并发突发时直接打库容易出现锁等待雪崩，建议前置轻量去重并监控死锁率。';
    }
    return '建议分两阶段交付，先上数据库唯一键，再补监控告警。';
  };

  const running = await harness.launch();
  const { page } = running;

  try {
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    const dsProvider = await running.api('settings.createProvider', {
      name: 'DeepSeek',
      kind: 'compatible',
      baseUrl: 'https://api.deepseek.com',
      isDefault: true,
      defaultModelId: 'deepseek-flash',
      customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
    });
    await running.api('settings.setKey', { providerId: dsProvider.id, apiKey: FAKE_KEY });

    const kmProvider = await running.api('settings.createProvider', {
      name: 'Kimi',
      kind: 'compatible',
      baseUrl: 'https://api.moonshot.cn/v1',
      isDefault: false,
      defaultModelId: 'kimi-k3.1-pro',
      customModels: [{ id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro' }],
    });
    await running.api('settings.setKey', { providerId: kmProvider.id, apiKey: FAKE_KEY });

    await page.reload();
    await page.waitForSelector('.sidebar');

    // Ensure setup card is expanded so roster change is clearly visible in screenshots.
    await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
    const expandBtn = page.getByRole('button', { name: '调整' });
    if (await expandBtn.isVisible()) await expandBtn.click();
    await expect(page.getByRole('list', { name: '成员和模型' })).toBeVisible();

    // 1. Type draft BEFORE picking a scenario preset -> draft must NOT be overwritten.
    const openingDraft = '评审高并发支付回调的幂等性方案，如何防重入并控制成本？';
    const composerBox = page.getByRole('textbox', { name: '第一条消息' });
    await composerBox.click();
    await composerBox.fill(openingDraft);

    // Click 技术方案评审 -> atomic roster switch, highlight active card, keep draft, global lineup untouched.
    const presetGroup = page.getByRole('group', { name: '一键选择讨论场景' });
    const techReviewBtn = presetGroup.getByRole('button', { name: /技术方案评审/ });
    await techReviewBtn.click();
    await expect(techReviewBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '恢复常用阵容' })).toBeVisible();
    await expect(page.getByRole('list', { name: '成员和模型' })).toContainText('架构师');
    await expect(page.getByRole('list', { name: '成员和模型' })).toContainText('安全与性能审计');
    await expect(page.getByRole('list', { name: '成员和模型' })).toContainText('研发负责人');
    await expect(composerBox).toHaveValue(openingDraft);
    await expect(composerBox).toHaveAttribute('placeholder', /技术设计文档/);

    // Global 常用阵容 in SQLite remains untouched.
    const [lineupNames] = harness.sql("SELECT display_name FROM agents WHERE room_id = 'roundtable-lineup' ORDER BY display_order");
    expect(lineupNames.map((row: { display_name: string }) => row.display_name)).toEqual(['产品', '工程', '总结']);

    await page.waitForTimeout(120);
    await capturePng(running, '01-light-scenario-presets.png');

    // Dark theme screenshot of scenario presets + 恢复常用阵容 button.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.waitForTimeout(120);
    await capturePng(running, '04-dark-scenario-presets.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // Click 恢复常用阵容 -> restores global lineup without overwriting draft.
    await page.getByRole('button', { name: '恢复常用阵容' }).click();
    await expect(page.getByRole('button', { name: '恢复常用阵容' })).toHaveCount(0);
    await expect(page.getByRole('list', { name: '成员和模型' })).toContainText('总结');
    await expect(composerBox).toHaveValue(openingDraft);

    // Re-apply 技术方案评审 and start the discussion.
    await presetGroup.getByRole('button', { name: /技术方案评审/ }).click();
    await expect(page.getByRole('list', { name: '成员和模型' })).toContainText('架构师');
    await expect(page.getByRole('button', { name: '发送' })).toBeEnabled();
    await page.getByRole('button', { name: '发送' }).click();
    await statusHas(page, '等你说话');
    await expect(threadItems(page)).toHaveCount(3);

    // Send a follow-up interjection in the original discussion so it reaches 5 messages (#1..#5).
    const hostBox = page.getByRole('textbox', { name: '发消息' });
    await hostBox.fill('@研发负责人 如果先用 Redis 分布式锁兜底，是否还需要数据库唯一索引？');
    await hostBox.press('Enter');
    await statusHas(page, '等你说话');
    await expect(threadItems(page)).toHaveCount(5);

    // 2. Hover message #2 (安全与性能审计) to reveal 「从此处分叉」 action, capture screenshot 02, then click fork.
    const secondSlot = threadItems(page).nth(1);
    await secondSlot.hover();
    const forkBtn = secondSlot.getByRole('button', { name: '从此处分叉' });
    await expect(forkBtn).toBeVisible();
    await page.waitForTimeout(150);
    await capturePng(running, '02-light-fork-action.png');

    const usageCountBeforeFork = harness.sql('SELECT COUNT(*) AS count FROM request_usage')[0]![0]!.count as number;
    expect(usageCountBeforeFork).toBeGreaterThan(0);

    await forkBtn.click();

    // Verify forked discussion state: provenance banner, composer notice, exactly 2 inherited messages, sidebar fork icon.
    const provenanceBanner = page.getByRole('region', { name: '分支来源' });
    await expect(provenanceBanner).toBeVisible();
    await expect(provenanceBanner).toContainText('支付回调幂等评审');
    await expect(provenanceBanner).toContainText('第 #2 条');
    await expect(page.getByText('已从第 #2 条消息分叉出新讨论，可沿新方向继续，原讨论保持不变')).toBeVisible();
    await expect(threadItems(page)).toHaveCount(2);
    await expect(page.locator('.sidebar .sb-fork-badge').first()).toBeVisible();

    // Usage rows are NOT duplicated by forking.
    const usageCountAfterFork = harness.sql('SELECT COUNT(*) AS count FROM request_usage')[0]![0]!.count as number;
    expect(usageCountAfterFork).toBe(usageCountBeforeFork);

    // 3. Continue the forked discussion along a new direction and verify context inheritance.
    const reqCountBeforeBranchMsg = fixture.requests.length;
    const branchBox = page.getByRole('textbox', { name: '发消息' });
    await branchBox.fill('@架构师 改走异步对账补偿路线，怎么设计？');
    await branchBox.press('Enter');
    await statusHas(page, '等你说话');
    await expect(threadItems(page)).toHaveCount(4);
    await expect(threadItems(page).nth(3)).toContainText('异步对账补偿路线建议按 5 分钟滑动窗口对账');

    // Verify new request on the forked branch saw #1 and #2, and did NOT see #3/#4/#5 from the original discussion.
    const branchAgentReq = fixture.requests.slice(reqCountBeforeBranchMsg).find(req => !isSchedule(req));
    expect(branchAgentReq).toBeDefined();
    const branchContextText = branchAgentReq!.messages.map(textIn).join('\n');
    expect(branchContextText).toContain('商户订单号 + 回调类型作为幂等键落库');
    expect(branchContextText).toContain('高并发突发时直接打库容易出现锁等待雪崩');
    expect(branchContextText).not.toContain('分两阶段交付');
    expect(branchContextText).not.toContain('Redis 分布式锁只能降并发冲突');

    await page.waitForTimeout(150);
    await capturePng(running, '03-light-forked-branch.png');

    // Dark theme screenshot of forked branch + provenance banner.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.waitForTimeout(120);
    await capturePng(running, '05-dark-forked-branch.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // Click 「回到原讨论」 -> jumps back to original discussion and highlights #2 message!
    await provenanceBanner.getByRole('button', { name: '回到原讨论' }).click();
    await expect(page.getByRole('region', { name: '分支来源' })).toHaveCount(0);
    await expect(threadItems(page)).toHaveCount(5);
    await expect(threadItems(page).nth(4)).toContainText('Redis 分布式锁只能降并发冲突');
    const revealed = page.locator('.thread-item.is-revealed');
    await expect(revealed).toBeVisible();
    await expect(revealed).toContainText('高并发突发时直接打库容易出现锁等待雪崩');

    // 4. Catalog freshness: Settings › 模型服务 sync-all, discovered grouping, and MemberDialog optgroup + refresh.
    fixture.modelList = service => {
      if (service === 'deepseek') return ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v9', 'deepseek-r2-preview'];
      if (service === 'kimi') return ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3', 'moonshot-v2-128k'];
      return undefined;
    };

    await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
    const syncAllBtn = page.getByRole('button', { name: '同步全部模型列表' });
    await expect(syncAllBtn).toBeVisible();
    await syncAllBtn.click();
    await expect(page.getByText('已同步 2 家服务，新发现 3 个模型（不消耗 Token）')).toBeVisible();

    const dsCard = page.getByRole('region', { name: 'DeepSeek' });
    await expect(dsCard).toContainText('已同步账号列表');
    await expect(dsCard).toContainText('新发现 2 个模型');
    await expect(dsCard).toContainText('内置推荐');
    await expect(dsCard).toContainText('账号新发现');
    await expect(dsCard).toContainText('来自服务商最新模型列表');
    await expect(dsCard.locator('.model-row', { hasText: 'deepseek-v9' })).toContainText('账号发现');

    await page.waitForTimeout(120);
    await capturePng(running, '06-light-catalog-services.png');

    // MemberDialog grouped <optgroup> + in-place refresh button in dark theme.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.getByRole('button', { name: '关闭设置' }).click();
    await page.locator('.sidebar .sb-new').click();
    await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
    const expandAgain = page.getByRole('button', { name: '调整' });
    if (await expandAgain.isVisible()) await expandAgain.click();
    await page.getByRole('button', { name: '编辑「产品」' }).click();

    const memberDialog = page.locator('dialog[open]');
    await expect(memberDialog).toBeVisible();
    const modelSelect = memberDialog.getByRole('combobox', { name: '模型' });
    const optgroupLabels = await modelSelect.locator('optgroup').evaluateAll(els => els.map(el => el.getAttribute('label')));
    expect(optgroupLabels).toEqual(['内置推荐', '账号新发现']);
    await expect(modelSelect.locator('optgroup[label="账号新发现"] option', { hasText: 'deepseek-v9' })).toHaveCount(1);

    // Click in-place 「刷新模型」 inside MemberDialog.
    const refreshInDialog = memberDialog.getByRole('button', { name: '刷新模型' });
    await expect(refreshInDialog).toBeVisible();
    await refreshInDialog.click();
    await expect(memberDialog).toContainText('已同步「DeepSeek」最新模型列表');
    await page.waitForTimeout(120);
    await capturePng(running, '07-dark-catalog-member-dialog.png');

    await memberDialog.getByRole('button', { name: '取消' }).click();
    await running.expectNoNetwork();
  } finally {
    await running.quit();
  }
});
