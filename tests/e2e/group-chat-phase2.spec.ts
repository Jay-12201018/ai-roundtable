import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, root, seedDeepSeekRoom, statusHas, test, type RunningApp } from './support/app';
import { memberOf, textIn } from './support/fixture';

// D177–D179: group-chat phase 2 end-to-end flows in the real build on an isolated profile with loopback fixture.
const screens = join(root, 'docs/verification/group-chat-phase2-screens');
const shots = Boolean(process.env.ROUNDTABLE_GROUP_CHAT_PHASE2_SCREENS);

async function capture(running: RunningApp, prefix: string) {
  if (!shots) return;
  mkdirSync(screens, { recursive: true });
  for (const theme of ['light', 'dark'] as const) {
    await running.page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await running.page.waitForTimeout(180);
    const data = await running.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(screens, `${prefix}-${theme}.png`), Buffer.from(data, 'base64'));
  }
  await running.page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
}

const names: Array<[string, string]> = [['林舟', '产品'], ['阿哲', '工程'], ['小雨', '总结']];
const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');
const replies = (page: RunningApp['page']) => page.locator('.thread-item article.msg:not(.is-host)');
const spoke = (page: RunningApp['page']) => page.locator('.thread-item article.msg:not(.is-host) .msg-name').allTextContents();
const firstBox = (running: RunningApp) => running.page.getByRole('textbox', { name: '第一条消息' });
const chatBox = (running: RunningApp) => running.page.getByRole('textbox', { name: '发消息' });
const first = async (running: RunningApp, text: string) => { await firstBox(running).fill(text); await firstBox(running).press('Enter'); };
const waiting = (running: RunningApp) => statusHas(running.page, '等你说话');

async function openChat(running: RunningApp) {
  const seeded = await seedDeepSeekRoom(running, '群聊二期验证', { chat: true, names });
  await running.page.locator('.sidebar .sb-item', { hasText: '群聊二期验证' }).first().click();
  await running.page.locator('.room-page').getByRole('button', { name: '新讨论' }).click();
  await expect(running.page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  return seeded;
}

test('路径 A：开放提问全员独立表态后，通过原地胶囊指定最终拍板并收敛', async ({ harness }) => {
  const running = await harness.launch(); const { page } = running; const { fixture } = harness;
  await openChat(running);
  fixture.chunks = 2; fixture.chunkMs = 10;

  let round = 1;
  fixture.reply = body => {
    if (isSchedule(body)) {
      if (round === 1) {
        return JSON.stringify({
          mode: 'opinion',
          relation: 'new_topic',
          topic: '登录方式优先手机号还是邮箱',
          speakers: [
            { name: '林舟', intent: 'reply', length: 'medium', brief: '从国内首屏转化率与留存角度判断' },
            { name: '阿哲', intent: 'reply', length: 'medium', brief: '从短信成本、风控防刷与海外兼容评估' },
            { name: '小雨', intent: 'reply', length: 'medium', brief: '从运维复杂度与后续扩展边界做权衡' },
          ],
          more: false,
        });
      }
      return JSON.stringify({
        mode: 'decision',
        relation: 'follow_up',
        topic: '登录方式最终拍板',
        speakers: [{ name: '小雨', intent: 'propose_merge', length: 'medium' }],
        more: false,
      });
    }
    const who = memberOf(body);
    if (round === 1) {
      if (who === '林舟') return '直接上**手机号验证码**。国内 C 端冷启动阶段，免记密码能把首屏注册转化率抬高一截，且天然帮账号体系做了实名去重。';
      if (who === '阿哲') return '我倾向先上**邮箱密码 + 图形限流**。短信通道要资质备案、单条有固定成本，还得防轰炸机刷量；如果前期以技术用户或出海为主，邮箱上线更快、零边际成本。';
      return '关键不在二选一，而在**目标客群和获客渠道**：如果首月主要走国内移动端裂变，短信成本可控且手机号不可替代；如果以桌面效率工具或海外试用为主，邮箱密码更轻，账号表提前预留 `identity_type` 即可平滑双轨。';
    }
    return [
      '**最终拍板结论**：第一期优先上线**手机号验证码登录**，同时在底层账号表按 `provider + identifier` 预留邮箱扩展位。',
      '',
      '- **核心取舍依据**：当前目标用户以国内移动端为主，首屏转化与防多号薅羊毛的收益明显高于早期低量级的短信费用。',
      '- **风险兜底**：接入图形风控与单 IP/单号频控（60 秒冷却、单日上限 5 条）兜住短信盗刷上限。',
      '- **下一步首动作**：今天先提交短信签名与模板备案，同步落库通用身份映射表结构。',
    ].join('\n');
  };

  await first(running, '登录先做手机号验证码还是邮箱密码？');
  await waiting(running);

  expect(await spoke(page)).toEqual(['林舟', '阿哲', '小雨']);
  await expect(page.getByRole('region', { name: '本轮协作分工' })).toHaveCount(0);
  await expect(page.getByRole('status', { name: '这条消息由谁回应' })).toHaveCount(0);

  const decisionBtn = page.getByRole('button', { name: '请某人拍板' });
  await expect(decisionBtn).toBeVisible();
  await decisionBtn.click();
  const decisionStrip = page.getByRole('group', { name: '指定最终拍板' });
  await expect(decisionStrip).toBeVisible();
  await expect(decisionStrip.getByRole('button')).toHaveCount(3);
  await capture(running, '01-opinion-decision-strip');

  // Clicking a pill prefills the final-decision prompt without sending any paid request.
  const requestsBeforeClick = fixture.requests.length;
  await decisionStrip.getByRole('button', { name: '指定小雨做最终拍板' }).click();
  await expect(chatBox(running)).toHaveValue('@小雨 请综合以上各位的观点，明确取舍并给出最终拍板结论。');
  expect(fixture.requests.length).toBe(requestsBeforeClick);

  round = 2;
  await chatBox(running).press('Enter');
  await waiting(running);

  expect(await spoke(page)).toEqual(['林舟', '阿哲', '小雨', '小雨']);
  const finalReply = replies(page).nth(3);
  await expect(finalReply.locator('.msg-head .tag.is-accent')).toHaveText('最终拍板');
  await expect(finalReply).toContainText('最终拍板结论');
  await expect(page.getByRole('group', { name: '指定最终拍板' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '请某人拍板' })).toHaveCount(0);
  await capture(running, '02-final-decision-reply');

  await running.quit();
});

test('路径 B：复杂交付任务呈现协作分工卡片、阶段脉搏与消息职责标签', async ({ harness }) => {
  const running = await harness.launch(); const { page } = running; const { fixture } = harness;
  await openChat(running);
  fixture.chunks = 2; fixture.chunkMs = 10;

  let scheduleCount = 0;
  fixture.reply = body => {
    if (isSchedule(body)) {
      scheduleCount += 1;
      if (scheduleCount === 1) {
        return JSON.stringify({
          mode: 'task',
          relation: 'new_topic',
          topic: '多租户权限与审计方案',
          speakers: [
            { name: '林舟', intent: 'claim', length: 'long', brief: '设计多租户数据隔离模型与 RBAC 权限矩阵' },
            { name: '阿哲', intent: 'challenge', length: 'medium', brief: '审查跨租户越权边界、缓存键污染与审计写入瓶颈' },
          ],
          more: true,
        });
      }
      return JSON.stringify({
        mode: 'task',
        relation: 'follow_up',
        topic: '多租户权限与审计方案',
        speakers: [
          { name: '小雨', intent: 'propose_merge', length: 'medium', brief: '吸收审查修正并收敛为第一期落地架构与验收清单' },
        ],
        more: false,
      });
    }
    const who = memberOf(body);
    if (who === '林舟') {
      return '初稿采用**行级 `tenant_id` 隔离 + RBAC 四级角色矩阵**（`owner/admin/member/auditor`），高危写操作同步写入只追加 `audit_logs` 表。';
    }
    if (who === '阿哲') {
      return '指出 3 处硬伤：① 原生 SQL 易绕过 DAO 租户过滤，需数据库 RLS 兜底；② 权限缓存键缺 `tenant_id` 会跨租户读脏；③ 同步审计日志会拖慢高并发导出。';
    }
    return '定案采用**「应用上下文校验 + PostgreSQL RLS 双保险」**：缓存键规范为 `perm:{tenant_id}:{user_id}:{role_ver}`，审计日志走同事务 outbox 异步落盘并禁止删改。';
  };

  await first(running, '设计一套多租户权限与审计方案');
  await waiting(running);

  expect(await spoke(page)).toEqual(['林舟', '阿哲', '小雨']);

  const planCard = page.getByRole('region', { name: '本轮协作分工' });
  await expect(planCard).toBeVisible();
  await expect(planCard).toContainText('协作分工');
  await expect(planCard).toContainText('多租户权限与审计方案');
  await expect(planCard).toContainText('分工交付');
  await expect(planCard).toContainText('交叉把关');
  await expect(planCard).toContainText('融合收口');
  await expect(planCard).toContainText('设计多租户数据隔离模型与 RBAC 权限矩阵');
  await expect(planCard).toContainText('审查跨租户越权边界、缓存键污染与审计写入瓶颈');
  await expect(planCard).toContainText('吸收审查修正并收敛为第一期落地架构与验收清单');

  const stepRows = planCard.getByRole('list', { name: '成员分工清单' }).getByRole('listitem');
  await expect(stepRows).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    await expect(stepRows.nth(index)).toContainText('已完成');
  }

  // Plan card sits right before the round's first reply in the thread list.
  const firstThreadItem = page.locator('.thread-list > .thread-item').first();
  await expect(firstThreadItem.locator('.task-plan-card')).toHaveCount(1);

  // Message headers show exact role tags.
  await expect(replies(page).nth(0).locator('.msg-head .tag')).toHaveText('分工交付');
  await expect(replies(page).nth(1).locator('.msg-head .tag')).toHaveText('质疑把关');
  await expect(replies(page).nth(2).locator('.msg-head .tag')).toHaveText('融合收敛');

  // Unified decision trigger is available at the bottom after the multi-member task settles.
  await expect(page.getByRole('button', { name: '请某人拍板' })).toBeVisible();
  await page.getByRole('button', { name: '请某人拍板' }).click();
  await expect(page.getByRole('group', { name: '指定最终拍板' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Scroll to the top of the thread so the opening prompt, collaboration plan card, and tagged replies are all framed together.
  await page.locator('.timeline-scroll').evaluate(node => { node.scrollTop = 0; });
  await capture(running, '03-task-plan-card');

  await running.quit();
});
