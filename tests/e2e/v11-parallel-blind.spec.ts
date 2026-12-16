import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { FAKE_KEY, expect, root, statusHas, test, type RunningApp } from './support/app';
import { memberOf, textIn } from './support/fixture';

const captureDir = process.env.ROUNDTABLE_V11_7E_SCREENS
  ? join(root, 'docs', 'verification', 'v11-7e-screens')
  : undefined;

async function captureScreen(running: RunningApp, filename: string) {
  if (!captureDir) return;
  await running.page.waitForTimeout(220);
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

const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');
const isBlindSynthesis = (body: { messages: any[] }) => textIn(body.messages[0]).includes('共识与分歧提炼助手');

const PRODUCT_MARKER = '首版应当优先上线手机号验证码';
const ENGINEER_MARKER = '优先选择邮箱密码登录方案';
const SUMMARIZER_MARKER = '建议保留手机号为主入口并预留邮箱补充绑定';

test('v1.1 7E: 真正的并行盲答、双主题并排对比/时间线视图、分歧矩阵与开关持久化 E2E', async ({ harness }) => {
  test.setTimeout(180_000);
  const { fixture } = harness;

  fixture.chunks = 2;
  fixture.chunkMs = 15;
  fixture.reasoningChunks = 1;

  let blindHang = false;
  let serialHang = false;

  fixture.mode = body => {
    if (isSchedule(body) || isBlindSynthesis(body)) return 'ok';
    if (blindHang || serialHang) return 'hang';
    return 'ok';
  };

  fixture.reasoning = body => {
    if (isSchedule(body) || isBlindSynthesis(body)) return undefined;
    const who = memberOf(body) ?? '成员';
    const userCtx = body.messages.slice(1).map(m => textIn(m)).join('\n');
    if (userCtx.includes('构建工具')) {
      return `${who}正在评估工程构建栈切换代价与生态插件兼容性。`;
    }
    if (userCtx.includes('短信签名审批窗口')) {
      return `${who}正在对比上轮各家立场，组织有针对性的交叉回应。`;
    }
    return `${who}正在独立审视登录方案的首版转化率、通道合规与运维成本。`;
  };

  fixture.reply = body => {
    if (isBlindSynthesis(body)) {
      return JSON.stringify({
        summary: '三位成员对“首版先做哪种登录方式”在拉新转化与通道合规之间形成鲜明分歧，但在预留双通道扩展性与前置风控上达成一致。',
        consensus: [
          '账号体系数据模型需从首日起兼容手机号与邮箱双标识，避免后续重构成本。',
          '频控防刷、验证码重试限制与审计日志必须随首版登录链路同步上线。',
        ],
        divergences: [
          {
            topic: '首版默认主登录方式',
            positions: [
              { speaker: '产品', stance: '主推手机号验证码，国内移动端转化率最高且零记忆门槛' },
              { speaker: '工程', stance: '优先邮箱密码，规避短信签名审核周期与突发短信刷量成本' },
              { speaker: '总结', stance: '前台默认手机号验证码，同时在次级入口保留邮箱补充绑定' },
            ],
          },
        ],
        suggestedQuestion: '请产品和工程聚焦“短信签名审批窗口与邮箱找回流失率”，评估总结的折中入口是否最优？',
      });
    }

    if (isSchedule(body)) {
      const prompt = textIn(body.messages.at(-1));
      if (prompt.includes('短信签名审批窗口') || prompt.includes('请聚焦以下分歧展开交叉质疑')) {
        return JSON.stringify({
          mode: 'opinion',
          relation: 'new_topic',
          topic: '分歧交叉质疑',
          speakers: [
            { name: '产品', intent: 'challenge', length: 'short' },
            { name: '工程', intent: 'challenge', length: 'short' },
          ],
          more: false,
        });
      }
      if (prompt.includes('构建工具')) {
        return JSON.stringify({
          mode: 'opinion',
          relation: 'new_topic',
          topic: '前端构建工具选型',
          speakers: [
            { name: '产品', intent: 'reply', length: 'short' },
            { name: '工程', intent: 'reply', length: 'short' },
            { name: '总结', intent: 'reply', length: 'short' },
          ],
          more: false,
        });
      }
      return JSON.stringify({
        mode: 'opinion',
        relation: 'new_topic',
        topic: '首版登录方式选择',
        speakers: [
          { name: '产品', intent: 'reply', length: 'short' },
          { name: '工程', intent: 'reply', length: 'short' },
          { name: '总结', intent: 'reply', length: 'short' },
        ],
        more: false,
      });
    }

    const who = memberOf(body) ?? '产品';
    const ctx = body.messages.slice(1).map(m => textIn(m)).join('\n');
    if (ctx.includes('短信签名审批窗口') || ctx.includes('请聚焦以下分歧展开交叉质疑')) {
      if (who === '产品') {
        return '回应工程的合规顾虑：短信签名可提前 5 天并行申请，而邮箱找回流程会直接拉低首周次留。';
      }
      return '同意产品关于转化率的判断，只要将高频重试接入图形挑战+限流，双通道折中方案可控上线。';
    }
    if (ctx.includes('构建工具')) {
      if (who === '产品') return '若团队重视开发热更新稳定性，优先保留 Vite 成熟插件生态。';
      if (who === '工程') return '中大型模块构建吞吐更适合采用 Rspack，可将 CI 冷构建压缩一半以上。';
      return '建议按应用体量分层：常规工作台用 Vite，多包重型产物切 Rspack。';
    }

    if (who === '产品') {
      return `**核心立场：${PRODUCT_MARKER}**\n- 国内桌面/移动端新客对免密一键登录敏感，短信验证码首日注册转化通常更高。\n- 提前准备企业资质即可压缩短信模板审批风险。`;
    }
    if (who === '工程') {
      return `**核心立场：${ENGINEER_MARKER}**\n- 短信签名审核周期不可控且存在盗刷资费风险，首版应避免硬依赖三方短信网关。\n- 统一账号表预留 phone 字段即可平滑扩展。`;
    }
    return `**核心立场：${SUMMARIZER_MARKER}**\n- 默认展示手机号快速登录保证转化，同时保留「邮箱登录」次级入口承接海外与企业测试账号。\n- 首日统一上线风控限流。`;
  };

  const running = await harness.launch();
  const { page } = running;
  await setWindowSize(running, 1360, 860);

  // Connect DeepSeek via onboarding wizard so starter room members are automatically ready.
  await page.getByRole('button', { name: '连接…' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: /^DeepSeek/u }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('textbox', { name: 'API Key' }).fill(FAKE_KEY);
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  // Ensure light theme on centered New Discussion page and capture Screenshot 01.
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  await setThemeViaPalette(page, 'light');

  const newToggle = page.getByRole('button', { name: /并行盲答/u });
  await expect(newToggle).toBeVisible();
  await expect(newToggle).toHaveAttribute('aria-pressed', 'true');
  await captureScreen(running, '01-new-discussion-blind-toggle-light.png');

  // Helper to inspect member HTTP requests added after a cursor index.
  const memberRequestsSince = (cursor: number) =>
    fixture.requests.slice(cursor).filter(req => !isSchedule(req) && !isBlindSynthesis(req));

  // Round 1: Send open question with blindHang=true to verify truly concurrent dispatch & zero anchoring.
  blindHang = true;
  const round1Cursor = fixture.requests.length;
  const firstInput = page.getByRole('textbox', { name: '第一条消息' });
  await firstInput.fill('登录先做手机号验证码还是邮箱密码？');
  await firstInput.press('Enter');

  // All 3 member requests must arrive concurrently BEFORE any single response completes.
  await expect.poll(() => memberRequestsSince(round1Cursor).length, { timeout: 20_000 }).toBe(3);

  const concurrentReqs = memberRequestsSince(round1Cursor);
  const reqByMember = new Map<string, string>();
  for (const req of concurrentReqs) {
    const serialized = req.messages.map(m => textIn(m)).join('\n');
    const who = memberOf(req);
    expect(who).toBeTruthy();
    expect(serialized).toContain('本轮为背靠背并行盲答');
    expect(serialized).not.toContain('此前已有发言');
    expect(serialized).not.toContain(PRODUCT_MARKER);
    expect(serialized).not.toContain(ENGINEER_MARKER);
    expect(serialized).not.toContain(SUMMARIZER_MARKER);
    reqByMember.set(who!, serialized);
  }
  expect(new Set(reqByMember.keys())).toEqual(new Set(['产品', '工程', '总结']));

  // Live streaming UI must display all 3 members simultaneously with blind indicator in Topbar (zero duplicate bottom banner).
  await expect(page.getByRole('status', { name: '谁在说话' })).toHaveCount(0);
  await expect(page.locator('.topbar')).toContainText('产品、工程、总结 正在并行盲答（彼此不可见）');
  await expect(page.locator('.blind-group')).toContainText('并行盲答中');
  await expect(page.locator('.blind-group .thread-item article.msg:not(.is-host)')).toHaveCount(3);

  // Release concurrent streams so all 3 complete.
  blindHang = false;
  fixture.release();
  await statusHas(page, '等你说话');

  // Compare view is active by default at >=1024px, preserving exact DOM turn order.
  const blindGroup = page.locator('.blind-group');
  await expect(blindGroup).toHaveClass(/is-compare/);
  await expect(blindGroup).toContainText(/并行盲答.*3 位独立作答/u);
  const compareNames = await page
    .locator('.blind-group .thread-item article.msg:not(.is-host) .msg-name')
    .allInnerTexts();
  expect(compareNames.map(s => s.trim())).toEqual(['产品', '工程', '总结']);

  await captureScreen(running, '02-blind-compare-light.png');

  // Screenshot 04: dark theme Compare view.
  await setThemeViaPalette(page, 'dark');
  await captureScreen(running, '04-blind-compare-dark.png');

  // Switch back to light theme and trigger Consensus/Divergence synthesis.
  await setThemeViaPalette(page, 'light');
  await page.getByRole('button', { name: '提炼分歧' }).click();

  const matrix = page.getByRole('region', { name: '共识与分歧提炼' });
  await expect(matrix).toBeVisible({ timeout: 20_000 });
  await expect(matrix).toContainText('首版默认主登录方式');
  await expect(matrix).toContainText('产品');
  await expect(matrix).toContainText('工程');
  await expect(matrix).toContainText('总结');
  await expect(matrix).toContainText('账号体系数据模型需从首日起兼容手机号与邮箱双标识');

  await matrix.scrollIntoViewIfNeeded();
  await captureScreen(running, '03-blind-synthesis-matrix-light.png');

  // Screenshot 06: toggle Timeline view and verify DOM order unchanged.
  await page.getByRole('button', { name: '时间线' }).click();
  await expect(blindGroup).toHaveClass(/is-timeline/);
  const timelineNames = await page
    .locator('.blind-group .thread-item article.msg:not(.is-host) .msg-name')
    .allInnerTexts();
  expect(timelineNames.map(s => s.trim())).toEqual(['产品', '工程', '总结']);
  await blindGroup.scrollIntoViewIfNeeded();
  await captureScreen(running, '06-blind-timeline-view-light.png');

  // Restore compare view and test Dark theme + Cross-examination prefill (0 HTTP requests fired).
  await page.getByRole('button', { name: '并排对比' }).click();
  await expect(blindGroup).toHaveClass(/is-compare/);
  await setThemeViaPalette(page, 'dark');

  const reqCountBeforePrefill = fixture.requests.length;
  await page.getByRole('button', { name: '基于分歧交叉质疑' }).click();
  await page.waitForTimeout(150);
  expect(fixture.requests.length).toBe(reqCountBeforePrefill);

  const hostInput = page.locator('.composer textarea');
  await expect(hostInput).toBeFocused();
  await expect(hostInput).toHaveValue(
    '请产品和工程聚焦“短信签名审批窗口与邮箱找回流失率”，评估总结的折中入口是否最优？',
  );

  await matrix.scrollIntoViewIfNeeded();
  await captureScreen(running, '05-blind-synthesis-dark.png');

  // Round 2: Submit the prefilled cross-examination; sequential challenge speakers MUST see Round 1 answers.
  const round2Cursor = fixture.requests.length;
  await hostInput.press('Enter');
  await statusHas(page, '等你说话');
  const round2Reqs = memberRequestsSince(round2Cursor);
  expect(round2Reqs.length).toBeGreaterThanOrEqual(2);
  const round2Context = round2Reqs[0]!.messages.map(m => textIn(m)).join('\n');
  expect(round2Context).toContain(PRODUCT_MARKER);
  expect(round2Context).toContain(ENGINEER_MARKER);

  // Restart 1: verify BlindBatch and Consensus/Divergence matrix restore cleanly from SQLite.
  await running.quit();
  const running2 = await harness.launch();
  await setWindowSize(running2, 1360, 860);
  const page2 = running2.page;
  await page2.getByRole('list', { name: '最近讨论' }).locator('.sb-item').first().click();

  await expect(page2.locator('.blind-group')).toBeVisible();
  await expect(page2.locator('.blind-group')).toContainText(/并行盲答.*3 位独立作答/u);
  await expect(page2.getByRole('region', { name: '共识与分歧提炼' })).toContainText('首版默认主登录方式');

  // Turn off Parallel Blind toggle -> "依次轮流", verify strict 1-by-1 serial execution.
  const hostToggle2 = page2.getByRole('button', { name: /并行盲答/u });
  await hostToggle2.click();
  await expect(page2.getByRole('button', { name: /依次轮流/u })).toHaveAttribute('aria-pressed', 'false');

  serialHang = true;
  const round3Cursor = fixture.requests.length;
  const hostInput2 = page2.locator('.composer textarea');
  await hostInput2.fill('前端构建工具选 Vite 还是 Rspack？');
  await hostInput2.press('Enter');

  // Only the 1st speaker should be dispatched while hanging in serial mode.
  await expect.poll(() => memberRequestsSince(round3Cursor).length, { timeout: 20_000 }).toBe(1);
  await page2.waitForTimeout(350);
  expect(memberRequestsSince(round3Cursor).length).toBe(1);

  // Release speaker 1 -> speaker 2 starts while still 1-by-1.
  fixture.release();
  await expect.poll(() => memberRequestsSince(round3Cursor).length, { timeout: 20_000 }).toBe(2);
  await page2.waitForTimeout(250);
  expect(memberRequestsSince(round3Cursor).length).toBe(2);

  // Release remaining speakers.
  serialHang = false;
  fixture.release();
  await statusHas(page2, '等你说话');
  expect(memberRequestsSince(round3Cursor).length).toBe(3);

  // Restart 2: verify "依次轮流" preference persisted in localStorage.
  await running2.quit();
  const running3 = await harness.launch();
  const persistedToggle = running3.page.getByRole('button', { name: /依次轮流/u });
  await expect(persistedToggle).toBeVisible();
  await expect(persistedToggle).toHaveAttribute('aria-pressed', 'false');
  await running3.quit();
});
