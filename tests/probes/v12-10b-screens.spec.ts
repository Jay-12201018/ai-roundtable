import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { FAKE_KEY, expect, newDiscussion, openArtifacts, root, statusHas, test, type RunningApp } from '../e2e/support/app';
import { artifactOf, memberOf, textIn } from '../e2e/support/fixture';

const screensDir = join(root, 'docs', 'verification', 'v12-10b-screens');
const isSchedule = (body: Parameters<typeof memberOf>[0]) => textIn(body.messages[0]).includes('调度程序');
const isBlindSynthesis = (body: Parameters<typeof memberOf>[0]) => textIn(body.messages[0]).includes('共识与分歧提炼助手');

const sampleAdr = JSON.stringify({
  title: '订单状态存储与幂等架构决策',
  status: 'accepted',
  context: '支付回调并发重试与人工补单可能同时触发，需要明确订单状态机的持久化与幂等兜底方案，兼顾桌面端单机可靠性与未来灰度切换。',
  options: [
    {
      id: 'O1',
      name: 'SQLite 事务状态机 + 幂等键表',
      summary: '在单库事务内校验前置状态并写入唯一请求键，天然兼容本地单进程桌面架构。',
      pros: ['零额外进程运维成本', '状态流转与幂等键强一致'],
      cons: ['高写入并发需配合 WAL 批处理'],
      supporters: ['产品', '工程'],
      sources: [1, 2],
    },
    {
      id: 'O2',
      name: '引入独立进程内存缓存校验',
      summary: '通过常驻守护进程拦截重复请求，再异步落盘订单状态。',
      pros: ['热点请求拦截延迟极低'],
      cons: ['断电易丢状态且引入跨进程同步复杂度', '打包体积与守护进程异常恢复成本上升'],
      supporters: ['总结'],
      sources: [2, 3],
    },
  ],
  decision: {
    chosenOptionId: 'O1',
    statement: '采纳 SQLite 事务状态机与独立幂等键表作为首期唯一权威存储。',
    rationale: '桌面端本地可靠性与断电可恢复性优先；O1 能以零额外常驻进程确保状态机强一致。',
    decidedBy: null,
    sources: [1, 3],
  },
  consequences: {
    positive: ['彻底消除回调重放导致的重复入账风险', '重启恢复可直接依赖 SQLite 触发器与事务日志'],
    negative: ['需严格约束长事务持续时间，避免阻塞 UI 读取'],
    revisitConditions: ['后续接入多设备实时同步或单秒写入持续超过 2000 TPS 时重新评估分层缓存'],
  },
}, null, 2);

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

async function capturePng(running: RunningApp, fileName: string, theme: 'light' | 'dark') {
  mkdirSync(screensDir, { recursive: true });
  await running.page.mouse.move(10, 10);
  await running.page.waitForTimeout(240);
  const rawBase64 = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'),
  );
  // Composite onto subtle simulated macOS desktop tone so Tint Veil legibility matches live vibrancy.
  const outB64 = await running.page.evaluate(
    async ({ b64, isDark }) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'image/png' });
      const bitmap = await createImageBitmap(blob);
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
      return outCanvas.toDataURL('image/png').replace(/^data:image\/png;base64,/u, '');
    },
    { b64: rawBase64, isDark: theme === 'dark' },
  );
  writeFileSync(join(screensDir, fileName), Buffer.from(outB64, 'base64'));
}

test('任务 10B 视觉自审实拍：去框化时间线、轻量盲答矩阵、ADR 去色噪与单行产物底栏（8 张双主题 Retina）', async ({ harness }) => {
  test.setTimeout(180_000);
  const { fixture } = harness;
  fixture.chunks = 2;
  fixture.chunkMs = 10;
  fixture.reasoningChunks = 1;

  fixture.reasoning = body => {
    if (isSchedule(body) || isBlindSynthesis(body) || artifactOf(body)) return undefined;
    return `${memberOf(body) ?? '成员'}：先核对幂等键、并发边界与降级策略。`;
  };

  fixture.reply = body => {
    if (artifactOf(body)) return sampleAdr;
    if (isBlindSynthesis(body)) {
      return JSON.stringify({
        summary: '三位成员围绕“支付回调幂等存储”在单库强一致与内存低延迟之间存在权衡分歧，但在杜绝重复入账与保留审计日志上达成一致。',
        consensus: [
          '所有回调入口必须以业务单号 + 渠道号联合幂等键兜底，杜绝重复扣款与状态回退。',
          '异常验签与重放日志需随主流程同步落盘，便于人工对账。',
        ],
        divergences: [
          {
            topic: '首期幂等状态存储选型',
            positions: [
              { speaker: '产品', stance: '优先保障对账一致性与零重复扣款体验，复杂补偿留待二期' },
              { speaker: '工程', stance: '采用 SQLite 事务状态机 + 联合唯一索引，零额外进程维护成本' },
              { speaker: '总结', stance: '先以单库事务落地并设 2000 TPS 复核阈值，避免过早分布式化' },
            ],
          },
        ],
        suggestedQuestion: '请产品和工程聚焦 WAL 长事务上限与人工补单竞态，确认是否直接拍板 O1？',
      });
    }
    if (isSchedule(body)) {
      return JSON.stringify({
        mode: 'opinion',
        relation: 'new_topic',
        topic: '支付回调幂等架构评审',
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
      return '首期必须兜住支付回调幂等与人工补单一致性，用户侧零重复扣款是底线，复杂异步补偿可放到二期。';
    }
    if (who === '工程') {
      return '建议直接用 SQLite 事务状态机加业务单号 + 渠道号联合唯一索引，省掉独立内存缓存守护进程的同步和恢复成本。';
    }
    return '综合来看，先采用 SQLite 事务状态机方案落地，同时约定长事务上限与 2000 TPS 复核阈值。';
  };

  const running = await harness.launch();
  const { page } = running;
  await setWindowSize(running, 1280, 800);

  await page.getByRole('button', { name: '连接…' }).click();
  await connectService(page, /^DeepSeek/u);
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();

  const providers = await running.api('settings.listProviderSummaries');
  const dsId = providers[0]!.id;
  const project = await running.api('rooms.createRoom', { name: '架构决策室', objective: 'v1.2 视觉精修走查' });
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

  // 1 & 2: Borderless conversation timeline + compact topbar + floating glass composer (standalone chat, blind off)
  await page.locator('.sidebar button.sb-new').click();
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  const blindToggle = page.getByRole('button', { name: '并行盲答' });
  if ((await blindToggle.getAttribute('aria-pressed')) === 'true') {
    await blindToggle.click();
  }
  const firstInput = page.getByRole('textbox', { name: '第一条消息' });
  await firstInput.fill('请评审支付回调幂等与异常重试方案，给出各自独立判断。');
  await firstInput.press('Enter');
  await statusHas(page, '等你说话');
  await expect(page.locator('.msg.is-chat')).toHaveCount(3);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());

  // Assert Tier-2 opaque main island and Tier-3 floating composer glass.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.app-main')!).backdropFilter)).toBe('none');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.composer')!).backdropFilter)).toContain('blur(18px)');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await setTheme(page, 'light');
  await capturePng(running, '01-timeline-light.png', 'light');
  await setTheme(page, 'dark');
  await capturePng(running, '02-timeline-dark.png', 'dark');

  // 3 & 4: Parallel blind-answer compare + flat 1px consensus & divergence matrix
  await page.locator('.sidebar button.sb-new').click();
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  const blindBtn = page.getByRole('button', { name: '并行盲答' });
  if ((await blindBtn.getAttribute('aria-pressed')) !== 'true') {
    await blindBtn.click();
  }
  await page.getByRole('textbox', { name: '第一条消息' }).fill('首期订单状态存储与幂等方案该怎么选？请各位独立作答。');
  await page.getByRole('textbox', { name: '第一条消息' }).press('Enter');
  await statusHas(page, '等你说话');
  await expect(page.locator('.blind-group.is-compare')).toBeVisible();
  await page.getByRole('button', { name: '提炼分歧' }).click();
  await expect(page.locator('.blind-analysis-card')).toBeVisible();
  await page.locator('.timeline-scroll').evaluate(el => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(180);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());

  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.blind-analysis-card')!).backgroundImage)).toBe('none');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.blind-grid > .blind-item > .msg')!).borderTopWidth)).toBe('1px');
  expect(await page.evaluate(() => document.querySelectorAll('.blind-div-pos').length)).toBe(3);

  await setTheme(page, 'light');
  await capturePng(running, '03-blind-matrix-light.png', 'light');
  await setTheme(page, 'dark');
  await capturePng(running, '04-blind-matrix-dark.png', 'dark');

  // 5 & 6: Dual-island workbench with denoised ADR decision card & single-row compact footer
  await newDiscussion(running, '架构决策室', '讨论订单状态存储与幂等方案的架构选型并沉淀决策记录。');
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  await openArtifacts(page);
  const adrRow = page.locator('.artifact', { hasText: '决策记录（ADR）' });
  await adrRow.getByRole('button', { name: '生成', exact: true }).click();
  const pane = page.locator('aside.artifact-reader.artifact-pane');
  await expect(pane).toBeVisible();
  await expect(pane).toContainText('有效');
  await expect(pane).toContainText('订单状态存储与幂等架构决策');

  // Verify Tier-2 zero backdrop-filter on both islands.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.app-artifact')!).backdropFilter)).toBe('none');
  // Verify topbar actions inside artifact pane strictly has 2 controls (放大查看 + 关闭).
  expect(await pane.locator('.art-pane-actions button').count()).toBe(2);
  // Verify single-row footer both at default split width and strictly narrowed to 440px.
  // Also wait for buttons to finish hydrating detail before checking layout.
  await expect(pane.getByRole('button', { name: '复制 Markdown' })).toBeVisible();
  await expect(pane.getByRole('button', { name: '另存为…' })).toBeVisible();
  for (const testWidth of [null, '440px']) {
    const check = await page.evaluate(w => {
      const aside = document.querySelector('.app-artifact') as HTMLElement;
      const prev = aside.style.width;
      if (w) aside.style.width = w;
      const foot = document.querySelector('.art-pane-foot') as HTMLElement;
      const buttons = [...foot.querySelectorAll('button')];
      const rects = buttons.map(b => b.getBoundingClientRect());
      const centers = rects.map(r => r.top + r.height / 2);
      const maxDeltaY = Math.max(...centers) - Math.min(...centers);
      const overflow = foot.scrollWidth > foot.clientWidth + 1;
      const maxRight = Math.max(...rects.map(r => r.right));
      const footRight = foot.getBoundingClientRect().right;
      aside.style.width = prev;
      return {
        labels: buttons.map(b => b.textContent?.trim()),
        count: buttons.length,
        maxDeltaY,
        overflow,
        clipped: maxRight > footRight + 1,
        footWidth: Math.round(foot.clientWidth),
      };
    }, testWidth);
    expect(check.count, `footer buttons ${JSON.stringify(check.labels)}`).toBeGreaterThanOrEqual(5);
    expect(check.maxDeltaY, `footer wrap at ${testWidth ?? 'default'}: ${JSON.stringify(check)}`).toBeLessThan(2);
    expect(check.overflow, `footer overflow at ${testWidth ?? 'default'}: ${JSON.stringify(check)}`).toBe(false);
    expect(check.clipped, `footer clip at ${testWidth ?? 'default'}: ${JSON.stringify(check)}`).toBe(false);
  }

  // Verify ADR two-column pros/cons hard assertion.
  const prosBox = await pane.locator('.adr-option.is-chosen .adr-side.is-pros').boundingBox();
  const consBox = await pane.locator('.adr-option.is-chosen .adr-side.is-cons').boundingBox();
  expect(prosBox).not.toBeNull();
  expect(consBox).not.toBeNull();
  expect(consBox!.x).toBeGreaterThan(prosBox!.x + prosBox!.width - 4);
  expect(Math.abs(consBox!.y - prosBox!.y)).toBeLessThan(8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await setTheme(page, 'light');
  await page.locator('.timeline-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(160);
  await capturePng(running, '05-adr-workbench-light.png', 'light');
  await setTheme(page, 'dark');
  await capturePng(running, '06-adr-workbench-dark.png', 'dark');

  // 7 & 8: Right ADR scrolled to showcase 2-column pros/cons and denoised consequences
  await pane.locator('.art-pane-body').evaluate(el => {
    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
  });
  await page.waitForTimeout(160);
  await setTheme(page, 'light');
  await capturePng(running, '07-adr-options-light.png', 'light');
  await setTheme(page, 'dark');
  await capturePng(running, '08-adr-options-dark.png', 'dark');

  await running.expectNoNetwork();
  await running.quit();
});
