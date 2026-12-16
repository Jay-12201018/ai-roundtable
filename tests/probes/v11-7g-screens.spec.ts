import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { FAKE_KEY, expect, generateArtifact, newDiscussion, openArtifacts, root, statusHas, test, type RunningApp } from '../e2e/support/app';
import { artifactOf, memberOf, textIn } from '../e2e/support/fixture';

const screensDir = process.env.ROUNDTABLE_SCREENS_DIR
  ? join(root, process.env.ROUNDTABLE_SCREENS_DIR)
  : join(root, 'docs/verification/v11-7h-screens');

async function setWindowSize(running: RunningApp, width: number, height: number) {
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

async function capturePng(running: RunningApp, fileName: string) {
  mkdirSync(screensDir, { recursive: true });
  const data = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'),
  );
  writeFileSync(join(screensDir, fileName), Buffer.from(data, 'base64'));
}

const isSchedule = (body: Parameters<typeof memberOf>[0]) => textIn(body.messages[0]).includes('调度程序');
const isSynthesis = (body: Parameters<typeof memberOf>[0]) => textIn(body.messages[0]).includes('共识与分歧提炼助手');

const synthesisJson = JSON.stringify({
  summary: '三位成员一致认为首期应以本地 SQLite 为事实源保证离线响应与隐私边界，主要分歧在于是否同步预留端到端加密云备份接口。',
  consensus: [
    '桌面端本地 SQLite WAL 作为主运行状态，确保零网络延迟与完整离线可用性',
    'API Key 绝不入库或同步，仅保留于本机系统钥匙串（macOS Keychain）',
    '将长文本解析与摘要压缩与主窗口解耦，避免首轮并发时阻塞 UI 线程',
  ],
  divergences: [
    {
      topic: '跨设备同步首期方案',
      positions: [
        { speaker: '产品', stance: '建议先交付纯本地完整闭环，导出 Markdown/备份包即可满足迁移诉求，减少首期认知负担。' },
        { speaker: '工程', stance: '建议现在就在 schema 中预留逻辑时钟与增量快照事件，避免 v1.2 重构整套持久化模型。' },
        { speaker: '总结', stance: '补充提示：若接入云端同步需先补齐端到端加密与密钥托管审计，不建议无准备仓促上线。' },
      ],
    },
  ],
  suggestedQuestion: '@产品 @工程 如果首期仅在迁移层面保留事件版本号而暂不实现云端服务端，长期重构成本能否控制在两天内？',
});

const prdDoc = JSON.stringify({
  title: '桌面本地优先架构与同步演进 PRD',
  background: '面向多模型桌面工作台，需要在保证 100% 本地隐私与即时流畅交互的同时，为后续跨设备协同留好演进空间。',
  goals: [
    '本地 SQLite WAL 实现亚毫秒级读写与断电恢复能力',
    '多模型并行盲答下零锁死、零丢字、完整保留流式历史与分叉谱系',
  ],
  requirements: [
    {
      id: 'R1',
      title: '本地主写入模型与版本不可变谱系',
      description: '由 Electron 主进程独占 SQLite 写入权，消息版本、思考过程与盲答批次均采用只增或版本追加模式持久化。',
      priority: 'must',
      acceptanceCriteria: ['强退重启后中断发言完整保留已到达字符', '不因成员编辑或归档破坏历史时间线'],
      sources: [1, 2],
    },
    {
      id: 'R2',
      title: '可插拔增量同步事件预留',
      description: '在本地事件日志上增加单调递增序列号与导出包校验位，首期支持加密手动备份，后续平滑衔接点对点同步。',
      priority: 'should',
      acceptanceCriteria: ['导出的讨论与备份文件不包含任何明文密钥', '版本升级支持无感在线迁移'],
      sources: [2, 3],
    },
  ],
  nonGoals: ['首期不引入账号体系与中心化明文云存储'],
  openQuestions: ['多端并发编辑同一草稿时的冲突提示策略'],
}, null, 2);

test('任务 7H 视觉自审实拍：纯职能角色名 1280x800 隔离态截图', async ({ harness }) => {
  test.setTimeout(180_000);
  const { fixture } = harness;
  fixture.chunks = 4;
  fixture.chunkMs = 15;
  fixture.reasoningChunks = 2;

  fixture.reasoning = body => {
    if (isSchedule(body) || isSynthesis(body) || artifactOf(body)) return undefined;
    const who = memberOf(body);
    if (who === '产品') return '先从用户高频使用路径和桌面原生预期拆解首期目标，再反推同步边界与认知复杂度。';
    if (who === '总结') return '正在核对本地密钥存储、多端冲突边界以及长期维护人力成本，评估是否需要独立加密层…';
    return '评估 WAL 并发锁、迁移成本以及增量事件日志的数据结构设计。';
  };

  fixture.reply = body => {
    if (isSchedule(body)) {
      return JSON.stringify({
        mode: 'opinion',
        relation: 'new_topic',
        topic: '本地优先架构与同步演进评估',
        speakers: [
          { name: '产品', intent: 'reply', length: 'medium' },
          { name: '工程', intent: 'reply', length: 'medium' },
          { name: '总结', intent: 'reply', length: 'medium' },
        ],
        more: false,
      });
    }
    if (isSynthesis(body)) return synthesisJson;
    if (artifactOf(body)) return prdDoc;
    const who = memberOf(body);
    if (who === '产品') {
      return [
        '**产品与体验结论**：首期坚定采用纯本地架构（SQLite + 文件目录备份），把所有算力与工期投入在对话心流、并行对比和桌面端丝滑体验上。',
        '- **零登录门槛**：用户填入 Key 即可直接开聊，避免账号同步弹窗打断心流。',
        '- **迁移克制**：通过一键导出 Markdown 与本地工作区归档即可覆盖 80% 换机场景。',
      ].join('\n\n');
    }
    if (who === '工程') {
      return [
        '**工程骨架建议**：主进程保持 SQLite WAL 单写者不变，但建议在关键实体表中从第一天起引入显式 `sequence` 与不可变版本链。',
        '- **低成本预留**：只新增逻辑时间戳与事件版本号，重构成本可控制在 1～2 天内。',
        '- **并发安全**：并行盲答三路流式写入通过微批合并，帧率稳在 60fps。',
      ].join('\n\n');
    }
    return [
      '**风险与长期维护边界**：如果短期内上线未充分验证的双向云同步，反而会引入加密密钥托管、多端合并冲突以及后端运维负担。',
      '- **安全红线**：API Key 必须永远只留在系统钥匙串中，绝不随任何配置同步出本机。',
    ].join('\n\n');
  };

  const running = await harness.launch();
  const { page } = running;
  await setWindowSize(running, 1280, 800);

  // Connect DeepSeek, Kimi, Qwen and configure default lineup for multi-member Roundtable realism
  await page.getByRole('button', { name: '连接…' }).click();
  await connectService(page, /^DeepSeek/u);
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();

  await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
  await page.getByRole('button', { name: '添加服务' }).click();
  await connectService(page, /^Kimi/u);
  await page.getByRole('button', { name: '添加服务' }).click();
  await connectService(page, /^通义千问/u);

  await page.getByRole('button', { name: '常用阵容' }).first().click();
  await expect(page.locator('button[aria-label$="：编辑、排序、归档、删除"]')).toHaveCount(3);
  await setMemberModel(page, 0, { service: 'DeepSeek', id: 'deepseek-flash' });
  await setMemberModel(page, 1, { service: 'Kimi', id: 'kimi-k3.1-pro' });
  await setMemberModel(page, 2, { service: '通义千问', id: 'qwen3.8-max' });

  // Seed one project and one standalone recent discussion so sidebar looks genuinely lived-in
  const seededRoom = await running.api('rooms.createRoom', { name: '桌面工作台规划', objective: '' });
  for (const [index, [displayName, role]] of ([['产品', '产品'], ['工程', '工程'], ['总结', '总结']] as const).entries()) {
    await running.api('rooms.createAgent', {
      roomId: seededRoom.id,
      displayName,
      roleTemplateId: role,
      systemPrompt: '',
      providerId: (await running.api('settings.listProviderSummaries'))[0].id,
      modelId: 'deepseek-flash',
      enabled: true,
      displayOrder: index,
    });
  }
  await page.reload();
  await page.waitForSelector('.sidebar');
  await newDiscussion(running, '桌面工作台规划', 'v1.1 视觉重构首轮评审');
  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  // Switch back to New Standalone Discussion in default Pure White mode (and keep setup collapsed for serene hero showcase)
  await page.locator('.sidebar button.sb-new').click();
  await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
  const collapseBtn = page.getByRole('button', { name: '收起', exact: true });
  if (await collapseBtn.isVisible()) await collapseBtn.click();
  await expect(page.locator('.setup.is-collapsed')).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.accent)).toBe('terracotta');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.surface)).toBe('pure');

  // Hover the first scenario card directly from top-left without crossing composer tooltips
  await page.mouse.move(10, 10);
  const firstPreset = page.locator('.scenario-card').first();
  const presetBox = await firstPreset.boundingBox();
  if (presetBox) {
    await page.mouse.move(presetBox.x + presetBox.width * 0.55, presetBox.y + presetBox.height * 0.55, { steps: 1 });
  }
  await page.waitForTimeout(260);
  await expect(page.locator('.hero-seat-name')).toHaveText(['产品', '工程', '总结']);
  await capturePng(running, '01-home-pure-white.png');

  // 1b. Click 「技术方案评审」 scenario preset -> verify pure functional role seats, zero duplicate role tags, distinct orb tones
  await firstPreset.click();
  await expect(firstPreset).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.hero-seat-name')).toHaveText(['架构师', '安全与性能审计', '研发负责人']);
  const expandPresetSetup = page.getByRole('button', { name: '调整', exact: true });
  if (await expandPresetSetup.isVisible()) await expandPresetSetup.click();
  await expect(page.locator('.setup-list .setup-who b')).toHaveText(['架构师', '安全与性能审计', '研发负责人']);
  await expect(page.locator('.setup-list .setup-who .tag')).toHaveCount(0);
  await page.mouse.move(10, 10);
  await page.waitForTimeout(260);
  await capturePng(running, '01b-home-preset-tech-review.png');

  // Restore usual lineup and collapse setup back for subsequent captures
  await page.getByRole('button', { name: '恢复常用阵容' }).click();
  await expect(page.locator('.hero-seat-name')).toHaveText(['产品', '工程', '总结']);
  await expect(page.locator('.setup-list .setup-who .tag')).toHaveCount(0);
  const collapseAfterPreset = page.getByRole('button', { name: '收起', exact: true });
  if (await collapseAfterPreset.isVisible()) await collapseAfterPreset.click();
  await expect(page.locator('.setup.is-collapsed')).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());

  // 2. Dark Obsidian Homepage
  await page.keyboard.press('Meta+k');
  const darkCmd = page.getByRole('dialog', { name: '搜索或命令' });
  await darkCmd.getByRole('combobox', { name: '搜索讨论、项目或命令' }).fill('深色');
  await darkCmd.getByRole('combobox', { name: '搜索讨论、项目或命令' }).press('Enter');
  await expect(darkCmd).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await page.mouse.move(10, 10);
  await page.waitForTimeout(260);
  await capturePng(running, '02-home-dark-obsidian.png');

  // Switch back to Light Pure White for Blind Round
  await page.keyboard.press('Meta+k');
  const lightCmd = page.getByRole('dialog', { name: '搜索或命令' });
  await lightCmd.getByRole('combobox', { name: '搜索讨论、项目或命令' }).fill('浅色');
  await lightCmd.getByRole('combobox', { name: '搜索讨论、项目或命令' }).press('Enter');
  await expect(lightCmd).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');

  // Ensure 并行盲答 is ON (defaults to true) & stage mixed streaming state for Screenshot 03:
  // 产品 completes cleanly; 工程 holds mid-stream text with glowing border; 总结 holds mid-reasoning with active shimmer
  const blindToggle = page.locator('.blind-toggle');
  if ((await blindToggle.getAttribute('aria-pressed')) !== 'true') {
    await blindToggle.click();
  }
  await expect(blindToggle).toHaveAttribute('aria-pressed', 'true');

  fixture.mode = body => (memberOf(body) === '工程' ? 'hang' : 'ok');
  fixture.holdAfterReasoning = body => memberOf(body) === '总结';

  const firstInput = page.getByRole('textbox', { name: '第一条消息' });
  await firstInput.fill('请背靠背盲答评估：客户端本地优先架构 vs 云端协同方案，首期怎么取舍与控制长期维护成本？');
  await firstInput.press('Enter');

  // Wait until blind grid appears, 产品 has completed (token/actions or markdown text rendered), 工程 has partial text, 总结 has reasoning
  await expect(page.locator('.blind-grid')).toBeVisible();
  await expect.poll(
    () => page.locator('.blind-grid .msg').count(),
    { timeout: 20_000 },
  ).toBe(3);
  await expect(page.locator('.blind-grid')).toContainText('产品与体验结论');
  await expect(page.locator('.blind-grid')).toContainText('工程骨架建议');
  await expect(page.locator('.blind-grid')).toContainText('正在核对本地密钥存储');
  await expect(page.getByRole('status', { name: '谁在说话' })).toHaveCount(0);
  await page.waitForTimeout(380);
  await capturePng(running, '03-blind-streaming-pure-white.png');

  // 4. Release streaming replies -> run synthesis -> Screenshot 04
  fixture.mode = 'ok';
  fixture.holdAfterReasoning = () => false;
  fixture.release();
  await statusHas(page, '等你说话');

  const synthBtn = page.getByRole('button', { name: '提炼分歧' });
  await expect(synthBtn).toBeVisible();
  await synthBtn.click();
  const synthCard = page.getByRole('region', { name: '共识与分歧提炼' });
  await expect(synthCard).toBeVisible();
  await expect(synthCard).toContainText('本地 SQLite WAL 作为主运行状态');
  await expect(page.locator('.next-step-bar')).toBeVisible();
  await expect(page.locator('.context-ring-btn')).toBeVisible();
  // Scroll cleanly so the synthesis card & unified NextStepBar sit framed above the floating dock
  await page.locator('.timeline-scroll').evaluate(el => {
    const bar = el.querySelector('.next-step-bar') as HTMLElement | null;
    if (bar) {
      el.scrollTop = Math.max(0, bar.offsetTop + bar.offsetHeight + 172 - el.clientHeight);
    } else {
      el.scrollTop = el.scrollHeight;
    }
  });
  await page.waitForTimeout(320);
  await capturePng(running, '04-blind-synthesis-pure-white.png');

  // 5. Centered glass Settings modal floating over active blind discussion
  await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await page.getByRole('button', { name: '外观' }).first().click();
  await expect(page.getByText('当前为默认纯白配色')).toBeVisible();
  const previewRegion = page.getByRole('region', { name: '实时预览' });
  await expect(previewRegion).toContainText('产品');
  await expect(previewRegion).toContainText('工程');
  await expect(previewRegion).toContainText('总结');
  await page.mouse.move(10, 10);
  await page.waitForTimeout(260);
  await capturePng(running, '05-appearance-customizer-light.png');

  // 6. Switch Accent -> 靛蓝 & Surface -> 冷灰, close Settings back to exact discussion, open ContextRing floating RunPanel!
  await page.getByRole('group', { name: '强调色' }).getByRole('button', { name: '靛蓝' }).click();
  await page.getByRole('region', { name: '界面底色设置' }).getByRole('button', { name: '冷灰' }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.accent)).toBe('indigo');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.surface)).toBe('cool');

  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.getByRole('dialog', { name: '设置' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '共识与分歧提炼' })).toBeVisible();
  await page.locator('.timeline-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.locator('.context-ring-btn').click();
  await expect(page.locator('.app-context.run-panel-popover')).toBeVisible();
  await page.mouse.move(10, 10);
  await page.waitForTimeout(320);
  await capturePng(running, '06-custom-indigo-cool.png');

  // 7. Reset back to default Pure White, generate & open PRD artifact -> Twin Floating Islands (zero overlap, crisp narrow topbar)
  await page.locator('.sidebar .sb-item', { hasText: '设置' }).click();
  await page.getByRole('button', { name: '外观' }).first().click();
  await page.getByRole('button', { name: '恢复默认' }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.accent)).toBe('terracotta');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.surface)).toBe('pure');
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.getByRole('dialog', { name: '设置' })).toHaveCount(0);

  await openArtifacts(page);
  const reader = await generateArtifact(page, 0);
  await expect(reader).toContainText('桌面本地优先架构与同步演进 PRD');
  await expect(page.locator('aside.artifact-pane')).toBeVisible();
  await page.locator('.timeline-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.mouse.move(10, 10);
  await page.waitForTimeout(320);
  await capturePng(running, '07-twin-islands-artifact.png');

  await running.quit();
});
