import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifactOf, memberOf, textIn } from './support/fixture';
import {
  expect,
  expandSetup,
  newDiscussion,
  openArtifacts,
  root,
  seedDeepSeekRoom,
  statusHas,
  test,
  type RunningApp,
} from './support/app';

const screensDir = join(root, 'docs/verification/v12-9b-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_9B_SCREENS);

const adrV1 = JSON.stringify({
  title: '订单状态存储与幂等架构决策',
  status: 'accepted',
  context: '支付回调并发重试与人工补单可能同时触发，需要决定订单状态机的持久化与幂等方案。<script>window.__adrXss = 1</script>',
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

const adrV2 = JSON.stringify({
  title: '订单状态存储与热切换灰度决策',
  status: 'accepted',
  context: '经主持人修订首条约束后，补充灰度切换能力与回滚门槛的最终架构决策。',
  options: [
    {
      id: 'O1',
      name: 'SQLite 事务状态机 + 热切换灰度开关',
      summary: '在事务状态机基础上增加配置化热切换灰度开关，可按房间粒度无重启回退。',
      pros: ['零额外进程运维成本', '异常时可秒级无重启回滚'],
      cons: ['需要维护开关版本兼容性校验'],
      supporters: ['产品', '工程', '总结'],
      sources: [1, 2, 3],
    },
    {
      id: 'O2',
      name: '独立守护进程缓存',
      summary: '独立进程前置缓存拦截。',
      pros: ['读取延迟低'],
      cons: ['多进程状态一致性复杂'],
      supporters: [],
      sources: [2],
    },
  ],
  decision: {
    chosenOptionId: 'O1',
    statement: '采纳带热切换灰度开关的 SQLite 事务状态机方案。',
    rationale: '结合最新修订要求，既保证单机事务强一致，又保留上线初期的安全回退阀。',
    decidedBy: '主持人',
    sources: [1, 3],
  },
  consequences: {
    positive: ['灰度放量与回滚无需重启客户端', '断电恢复与审计链路保持完全一致'],
    negative: ['需定期清理过期幂等记录'],
    revisitConditions: ['热切换灰度开关稳定运行满 30 天后移除旧路径分支'],
  },
}, null, 2);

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

test('任务 9B：ADR 第 5 类结构化产物全链路渲染、溯源高亮、编辑校验、失效提醒与 ⌘K 检索跳转', async ({ harness }) => {
  test.setTimeout(150_000);
  const { fixture } = harness;
  fixture.chunks = 1;
  fixture.chunkMs = 1;

  let artifactCalls = 0;
  fixture.reply = body => {
    if (artifactOf(body)) {
      artifactCalls += 1;
      return artifactCalls === 1 ? adrV1 : adrV2;
    }
    const prompt = textIn(body.messages.at(-1));
    if (prompt.includes('接口限流')) {
      return '明白，先记录限流与熔断策略。';
    }
    const who = memberOf(body);
    if (who === '产品') return '首期必须把支付回调幂等与人工补单的一致性兜住，不能出现重复扣款或状态错乱。';
    if (who === '工程') return '建议直接用 SQLite 事务状态机加幂等键表，省掉独立缓存进程的同步和异常恢复成本。';
    return '综合来看，先采用 SQLite 事务状态机方案落地，并发量上来前把回滚与复核条件写清楚。';
  };

  const running = await harness.launch();
  const { page } = running;
  await setTheme(running, 'light');

  await seedDeepSeekRoom(running, '架构决策室', {
    names: [['产品', '起草'], ['工程', '审查'], ['总结', '综合']],
  });
  await newDiscussion(running, '架构决策室', '讨论订单状态存储与幂等方案的架构选型并沉淀决策记录。');
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  // 1. Open 本场信息 › 产物 and generate 决策记录（ADR）.
  await openArtifacts(page);
  const adrRow = page.locator('.artifact', { hasText: '决策记录（ADR）' });
  await expect(adrRow).toBeVisible();
  await adrRow.getByRole('button', { name: '生成', exact: true }).click();

  const pane = page.locator('aside.artifact-reader.artifact-pane');
  await expect(pane).toBeVisible();
  await expect(pane).toContainText('有效');
  await expect(pane).toContainText('订单状态存储与幂等架构决策');

  // Verify the ADR request hit Main with artifact:adr.
  const adrRequest = fixture.requests.find(req => textIn(req.messages.at(-1)).includes('【整理要求 · 决策记录（ADR）】'));
  expect(adrRequest).toBeDefined();

  // 2. Verify structured ADR sections, XSS safety, and two-column pros/cons on split pane.
  await expect(pane.locator('.adr-status')).toHaveText('已采纳');
  await expect(pane.locator('.adr-decision-card')).toContainText('采纳方案 O1 · SQLite 事务状态机 + 幂等键表');
  await expect(pane.locator('.adr-decision-card')).toContainText('决定人');
  await expect(pane.locator('.adr-decision-card .art-unknown')).toHaveText('未知');
  await expect(pane.getByText('<script>window.__adrXss = 1</script>', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__adrXss)).toBeUndefined();
  await expect(pane.locator('script')).toHaveCount(0);

  const chosenCard = pane.locator('.adr-option.is-chosen');
  await expect(chosenCard).toContainText('O1');
  await expect(chosenCard).toContainText('SQLite 事务状态机 + 幂等键表');
  await expect(chosenCard).toContainText('已采纳');
  await expect(chosenCard).toContainText('产品');
  await expect(chosenCard).toContainText('工程');
  await expect(chosenCard).toContainText('优点');
  await expect(chosenCard).toContainText('缺点与风险');

  // Two-column pros/cons layout check inside split pane (pros left of cons).
  const prosBox = await chosenCard.locator('.adr-side.is-pros').boundingBox();
  const consBox = await chosenCard.locator('.adr-side.is-cons').boundingBox();
  expect(prosBox).not.toBeNull();
  expect(consBox).not.toBeNull();
  expect(consBox!.x).toBeGreaterThan(prosBox!.x + prosBox!.width - 4);
  expect(Math.abs(consBox!.y - prosBox!.y)).toBeLessThan(8);

  const consequences = pane.locator('.adr-consequences');
  await expect(consequences).toContainText('正向影响');
  await expect(consequences).toContainText('代价与风险');
  await expect(consequences).toContainText('复核与回滚条件');
  await expect(consequences).toContainText('单秒写入持续超过 2000 TPS');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // 3. Click #1 source citation in final decision -> stays split and highlights #1 message on left.
  await pane.locator('.adr-decision-card').getByRole('button', { name: '第 1 条' }).click();
  await expect(pane).toBeVisible();
  const revealed = page.locator('.thread-item.is-revealed');
  await expect(revealed).toBeVisible();
  await expect(revealed).toContainText('支付回调幂等');
  await page.waitForTimeout(100);
  await capturePng(running, '01-light-adr-split.png');

  // 4. Scroll right-side reader body to showcase candidate options & consequences, then capture 02.
  await pane.locator('.art-pane-body').evaluate(el => {
    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
  });
  await page.waitForTimeout(120);
  await capturePng(running, '02-light-adr-options-consequences.png');

  // Capture dark theme split view before switching back to light.
  await pane.locator('.art-pane-body').evaluate(el => { el.scrollTop = 0; });
  await setTheme(running, 'dark');
  await page.waitForTimeout(150);
  await capturePng(running, '04-dark-adr-split.png');
  await setTheme(running, 'light');

  // 5. Verify live JSON editor validation including chosenOptionId cross-field error & Chinese field path.
  await pane.getByRole('button', { name: '修改…' }).click();
  const jsonEditor = pane.getByRole('textbox', { name: '产物 JSON' });
  await expect(jsonEditor).toBeVisible();
  const currentJson = await jsonEditor.inputValue();
  await jsonEditor.fill(currentJson.replace('"chosenOptionId": "O1"', '"chosenOptionId": "O9"'));
  await expect(pane.locator('.art-issues')).toContainText('最终决策 › 采纳方案编号');
  await expect(pane.locator('.art-issues')).toContainText('所选方案编号 O9 不在候选方案列表中');
  await expect(pane.getByRole('button', { name: '保存为新版本' })).toBeDisabled();
  await pane.getByRole('button', { name: '取消修改' }).click();
  await expect(pane.locator('.adr-decision-card')).toBeVisible();

  // 6. Regenerate v2 -> confirm version selector lists 第 2 版 · 重新生成 · 有效.
  await pane.getByRole('button', { name: '重新生成' }).click();
  await expect(pane).toContainText('订单状态存储与热切换灰度决策');
  await expect(pane.getByLabel('版本')).toContainText('第 2 版 · 重新生成 · 有效');
  await expect(pane.locator('.adr-decision-card')).toContainText('决定人');
  await expect(pane.locator('.adr-decision-card')).toContainText('主持人');

  // 7. Edit upstream #1 message -> confirm 受影响 notice appears in ADR reader and 本场信息 panel.
  const firstThreadMsg = page.locator('.thread-item .msg').first();
  await firstThreadMsg.hover();
  await firstThreadMsg.getByRole('button', { name: '修改' }).click();
  const editArea = firstThreadMsg.getByRole('textbox', { name: '修改消息内容' });
  await editArea.fill('产品修订第 1 条：增加热切换灰度开关与无重启回滚门槛。');
  await editArea.press('Enter');
  await expect(firstThreadMsg).toContainText('主持人修改');
  await expect(pane.locator('.note')).toContainText('受影响');
  await expect(pane.locator('.note')).toContainText('第 1 条发言在这一版写成后被修改或重新生成');

  // 8. Open ⌘K over affected ADR screen: verify Scale icon, 决策记录（ADR）badge, and highlighted snippet, capture 03.
  await page.keyboard.press('Meta+k');
  const palette = page.getByRole('dialog', { name: '搜索或命令' });
  await expect(palette).toBeVisible();
  const searchInput = palette.getByRole('combobox', { name: '搜索讨论、项目或命令' });
  await expect(searchInput).toBeFocused();
  await searchInput.fill('热切换灰度开关');

  const adrOption = palette.getByRole('option', { name: /订单状态存储与热切换灰度决策/u });
  await expect(adrOption).toBeVisible();
  await expect(adrOption).toContainText('决策记录（ADR）');
  await expect(adrOption.locator('svg.lucide-scale')).toHaveCount(1);
  await expect(adrOption.locator('mark.cp-mark').first()).toHaveText('热切换灰度开关');
  await page.waitForTimeout(120);
  await capturePng(running, '03-light-adr-affected-and-search.png');
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);

  // 9. Open a second discussion in the project so we leave Run 1, then ⌘K + Enter jumps back & opens ADR split pane.
  await newDiscussion(running, '架构决策室', '第二场讨论：接口限流与熔断策略');
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');
  await expect(page.locator('aside.artifact-pane')).toHaveCount(0);

  await page.keyboard.press('Meta+k');
  const jumpPalette = page.getByRole('dialog', { name: '搜索或命令' });
  await expect(jumpPalette).toBeVisible();
  const jumpInput = jumpPalette.getByRole('combobox', { name: '搜索讨论、项目或命令' });
  await expect(jumpInput).toBeFocused();
  await jumpInput.fill('热切换灰度开关');
  await expect(jumpInput).toHaveValue('热切换灰度开关');
  const jumpOption = jumpPalette.getByRole('option', { name: /订单状态存储与热切换灰度决策/u });
  await expect(jumpOption).toBeVisible();
  const options = jumpPalette.getByRole('option');
  const optionCount = await options.count();
  for (let i = 0; i < optionCount; i += 1) {
    if ((await jumpOption.getAttribute('aria-selected')) === 'true') break;
    await jumpInput.press('ArrowDown');
  }
  await expect(jumpOption).toHaveAttribute('aria-selected', 'true');
  await jumpInput.press('Enter');
  await expect(jumpPalette).toHaveCount(0);

  await expect(pane).toBeVisible();
  await expect(pane).toContainText('订单状态存储与热切换灰度决策');
  await expect(pane).toContainText('受影响');

  const [versions] = harness.sql('SELECT validation FROM artifact_versions ORDER BY version_number');
  expect(versions.map(row => row.validation)).toEqual(['valid', 'valid']);
  expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
  await running.expectNoNetwork();
  await running.quit();
});

test('内置演示成员无需联网即可直接生成有效的决策记录（ADR）', async ({ harness }) => {
  const running = await harness.launch();
  const { page } = running;
  await page.getByRole('button', { name: '开始试玩' }).click();
  await expandSetup(page);
  await page.getByRole('button', { name: '自由讨论' }).click();
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  await openArtifacts(page);
  const adrRow = page.locator('.artifact', { hasText: '决策记录（ADR）' });
  await adrRow.getByRole('button', { name: '生成', exact: true }).click();
  const pane = page.locator('.artifact-reader');
  await expect(pane).toContainText('Mock 架构决策记录');
  await expect(pane).toContainText('有效');
  await expect(pane).toContainText('采纳方案 O1 · 渐进式落地方案');
  await expect(pane).toContainText('复核与回滚条件');
  expect(harness.fixture.requests).toHaveLength(0);
  await running.expectNoNetwork();
  await running.quit();
});
