import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_KEY, expect, memberTexts, newDiscussion, projectRuns, root, statusHas, strictRoom, test, type RunningApp } from './support/app';
import { memberOf, textIn } from './support/fixture';

const screensDir = join(root, 'docs/verification/workbench-6d-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_WORKBENCH_6D_SCREENS);

const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');

async function setTheme(running: RunningApp, theme: 'light' | 'dark') {
  await running.page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
  await running.page.waitForTimeout(180);
}

async function capturePng(running: RunningApp, fileName: string) {
  if (!captureEnabled) return;
  mkdirSync(screensDir, { recursive: true });
  const data = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(join(screensDir, fileName), Buffer.from(data, 'base64'));
}

async function seedThinkingRoom(running: RunningApp, options: { chat?: boolean } = {}) {
  const provider = await running.api('settings.createProvider', {
    name: 'DeepSeek 直连',
    kind: 'compatible',
    baseUrl: 'https://api.deepseek.com',
    isDefault: true,
    defaultModelId: 'deepseek-flash',
    customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
  });
  await running.api('settings.setKey', { providerId: provider.id, apiKey: FAKE_KEY });
  const room = await running.api('rooms.createRoom', { name: '校园跑腿架构评审', objective: '' });
  for (const [index, [displayName, role]] of ([['林舟', '产品'], ['阿哲', '工程'], ['小雨', '综合']] as const).entries()) {
    await running.api('rooms.createAgent', {
      roomId: room.id,
      displayName,
      roleTemplateId: role,
      systemPrompt: '',
      providerId: provider.id,
      modelId: 'deepseek-flash',
      enabled: true,
      displayOrder: index,
    });
  }
  if (!options.chat) await strictRoom(running, room.id);
  await running.page.reload();
  await running.page.waitForSelector('.sidebar');
  return room;
}

const azheReasoning = [
  '1. 先核对高并发场景下的下单幂等键：用户端网络抖动时可能连点两次「提交订单」，如果仅靠前端防抖不足以防止重复扣款。',
  '2. 比较两个方案的成本与侵入性：',
  '   - 方案 A：客户端生成 UUID 幂等键 + 服务端 Redis/SQLite 唯一索引兜底；',
  '   - 方案 B：按用户与金额时间窗去重，容易误杀正常的连续两笔同额急件。',
  '3. 结论：采用客户端幂等键（`client_request_id`）配合服务端唯一约束，冲突时直接返回原订单快照。',
].join('\n');

const xiaoyuThinking = '综合林舟的试点边界与阿哲的幂等兜底，需要将“15 分钟未取件自动释放”和“幂等防重”合并进一期发布清单。';

test('任务 6D：可折叠思考过程流式展开、正文到达自动折叠、手动展开与重启持久化', async ({ harness }) => {
  test.setTimeout(150_000);
  const { fixture } = harness;
  fixture.chunks = 2;
  fixture.chunkMs = 15;
  fixture.reasoningChunks = 3;

  fixture.reasoning = body => {
    const who = memberOf(body);
    if (who === '阿哲') return azheReasoning;
    return undefined;
  };
  fixture.holdAfterReasoning = body => memberOf(body) === '阿哲';
  fixture.reply = body => {
    if (isSchedule(body)) return '';
    const who = memberOf(body);
    if (who === '林舟') {
      return '建议第一阶段先覆盖 1–2 号宿舍楼，聚焦**代取快递与校内急件**两类高频需求，避免一开始铺太散。';
    }
    if (who === '阿哲') {
      return [
        '工程落地建议优先补齐**下单幂等键**与**超时释放**：',
        '',
        '1. 提交订单携带 `client_request_id`，服务端建唯一约束防止重复扣款；',
        '2. 接单后 15 分钟未取件自动回到待抢单池，并写入订单状态流水。',
      ].join('\n');
    }
    return `<think>${xiaoyuThinking}</think>\n\n汇总两位方案，一期上线范围确定为：**1–2 号楼试点 + 下单幂等校验 + 15 分钟超时退单**。`;
  };

  let running = await harness.launch();
  let page = running.page;
  await setTheme(running, 'light');

  await seedThinkingRoom(running);
  await newDiscussion(running, '校园跑腿架构评审', '请评审校园跑腿一期技术方案与风控边界。');
  await page.getByRole('button', { name: '开始讨论' }).click();

  // 1. Linzhou has no reasoning -> zero extra UI elements; prose renders cleanly.
  await expect(memberTexts(page).first()).toContainText('1–2 号宿舍楼');
  const firstSlot = page.locator('.thread-item article.msg').first();
  await expect(firstSlot.locator('[data-reasoning-block]')).toHaveCount(0);

  // 2. Azhe streams reasoning_content and is held before prose -> ReasoningBlock auto-expands live, no duplicate typing-line.
  const azheToggleLive = page.getByRole('button', { name: /正在思考…/u });
  await expect(azheToggleLive).toBeVisible();
  await expect(azheToggleLive).toHaveAttribute('aria-expanded', 'true');
  await expect(azheToggleLive).toContainText(/已等待 \d+ 秒/u);
  await expect(azheToggleLive).toContainText(/约 \d+ 字/u);
  const azheLiveBody = page.locator('[data-reasoning-block].is-live .reasoning-body');
  await expect(azheLiveBody).toBeVisible();
  await expect(azheLiveBody).toContainText('高并发场景下的下单幂等键');
  await expect(page.locator('.typing-line')).toHaveCount(0);
  await expect(page.getByText('正在思考或生成，还没有输出文字…')).toHaveCount(0);

  // Capture live thinking in both light and dark themes (wait briefly so elapsed timer ticks past 0s).
  await page.waitForTimeout(1100);
  await capturePng(running, '01-light-thinking-live.png');
  await setTheme(running, 'dark');
  await capturePng(running, '04-dark-thinking-live.png');
  await setTheme(running, 'light');

  // Release Azhe's prose and let Xiaoyu finish (<think>...</think> + prose).
  await expect.poll(() => fixture.release(), { message: 'Azhe is held after streaming reasoning' }).toBeGreaterThan(0);
  await statusHas(page, '已完成');

  // 3. Once prose arrives and generation completes, both Azhe & Xiaoyu auto-collapse into sleek single-line bars.
  const toggles = page.locator('[data-reasoning-block] .reasoning-toggle');
  await expect(toggles).toHaveCount(2);
  await expect(toggles.nth(0)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggles.nth(0)).toContainText('思考过程');
  await expect(toggles.nth(0)).toContainText(/约 \d+ 字/u);
  await expect(toggles.nth(1)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggles.nth(1)).toContainText('思考过程');

  // Collapsed reasoning body is hidden from DOM and prose stays 100% clean.
  expect(await page.locator('.thread-item .msg-body .md').allTextContents().then(list => list.join(''))).not.toContain('幂等键：用户端');
  expect(await page.locator('.thread-item .msg-body .md').allTextContents().then(list => list.join(''))).not.toContain(xiaoyuThinking);
  expect(await page.locator('.thread').allTextContents().then(list => list.join(''))).not.toContain('客户端生成 UUID');

  // Wait for composer helper strip to settle and scroll slightly up so Linzhou (#1 without reasoning) is visible alongside #2 & #3.
  await expect(page.getByText('林舟 → 阿哲 → 小雨 各回应一次')).toBeVisible();
  await page.evaluate(() => { const scroller = document.querySelector('.timeline-scroll'); if (scroller) scroller.scrollTop = 0; });
  await page.waitForTimeout(100);

  await capturePng(running, '02-light-thinking-collapsed.png');
  await setTheme(running, 'dark');
  await capturePng(running, '05-dark-thinking-collapsed.png');
  await setTheme(running, 'light');

  // 4. Click to manually expand Azhe's historical reasoning and verify copy button + clean hierarchy above prose.
  await toggles.nth(0).click();
  await expect(toggles.nth(0)).toHaveAttribute('aria-expanded', 'true');
  const azheExpandedBody = page.locator('[data-reasoning-block]').nth(0).locator('.reasoning-body');
  await expect(azheExpandedBody).toBeVisible();
  await expect(azheExpandedBody).toContainText('采用客户端幂等键');
  await expect(page.locator('[data-reasoning-block]').nth(0).getByRole('button', { name: '复制思考过程' })).toBeVisible();
  await page.mouse.move(10, 10);
  await capturePng(running, '03-light-thinking-expanded.png');

  // Boundary verification: downstream member requests & SQLite content column never received any reasoning text.
  const sentRequests = fixture.requests.filter(request => request.model !== '');
  expect(sentRequests).toHaveLength(3);
  expect(JSON.stringify(sentRequests[2]!.messages)).not.toContain('下单幂等键：用户端');
  expect(JSON.stringify(sentRequests[2]!.messages)).toContain('工程落地建议优先补齐');

  const [dbMessages] = harness.sql('SELECT sender_name, content, reasoning_text FROM messages ORDER BY created_at ASC');
  expect(dbMessages).toHaveLength(3); // 3 members in free-chat mode
  expect(dbMessages[0]).toMatchObject({ sender_name: '林舟', reasoning_text: null });
  expect(dbMessages[1].reasoning_text).toBe(azheReasoning);
  expect(dbMessages[1].content).not.toContain('方案 A：客户端生成');
  expect(dbMessages[2].reasoning_text).toBe(xiaoyuThinking);
  expect(dbMessages[2].content).not.toContain('<think>');

  // 5. Full Electron restart: open the saved project run, persisted reasoning survives reload and expands cleanly in dark theme.
  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();

  running = await harness.launch();
  page = running.page;
  await setTheme(running, 'dark');
  await (await projectRuns(running)).first().click();

  await expect(page.getByText('林舟 → 阿哲 → 小雨 各回应一次')).toBeVisible();
  const restartedToggles = page.locator('[data-reasoning-block] .reasoning-toggle');
  await expect(restartedToggles).toHaveCount(2);
  await expect(restartedToggles.nth(0)).toHaveAttribute('aria-expanded', 'false');
  await restartedToggles.nth(0).click();
  await expect(restartedToggles.nth(0)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-reasoning-block]').nth(0).locator('.reasoning-body')).toContainText('采用客户端幂等键');
  await page.mouse.move(10, 10);
  await capturePng(running, '06-dark-thinking-expanded.png');

  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();
});

test('任务 6D：思考阶段点击停止保留部分思考内容并标注「思考过程（未输出正文）」', async ({ harness }) => {
  test.setTimeout(90_000);
  const { fixture } = harness;
  fixture.reasoning = () => '正在推演缓存击穿与降级策略，尚未开始写正式答复…';
  fixture.holdAfterReasoning = () => true;

  const running = await harness.launch();
  const { page } = running;
  await seedThinkingRoom(running);
  await newDiscussion(running, '校园跑腿架构评审', '讨论突发流量降级方案。');
  await page.getByRole('button', { name: '开始讨论' }).click();

  await expect(page.getByRole('button', { name: /正在思考…/u })).toBeVisible();
  await expect(page.locator('[data-reasoning-block].is-live .reasoning-body')).toContainText('缓存击穿与降级策略');

  // Host stops during thinking before any prose text arrives.
  await page.getByRole('button', { name: '停止' }).first().click();
  const confirm = page.getByRole('dialog', { name: '确认停止运行' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '停止讨论' }).click();

  await statusHas(page, '已停止');
  const stoppedToggle = page.getByRole('button', { name: /思考过程（未输出正文）/u });
  await expect(stoppedToggle).toBeVisible();
  await expect(stoppedToggle).toHaveAttribute('aria-expanded', 'false');
  await stoppedToggle.click();
  await expect(stoppedToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-reasoning-block] .reasoning-body')).toContainText('缓存击穿与降级策略');

  const [dbRows] = harness.sql("SELECT content, reasoning_text, status FROM messages WHERE sender_type = 'agent'");
  expect(dbRows[0]).toMatchObject({
    content: '',
    reasoning_text: '正在推演缓存击穿与降级策略，尚未开始写正式答复…',
    status: 'aborted',
  });

  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();
});
