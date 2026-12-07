import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_KEY, expect, generateArtifact, newDiscussion, openArtifacts, root, statusHas, strictRoom, test, type RunningApp } from './support/app';
import { artifactOf, memberOf, textIn } from './support/fixture';

const screensDir = join(root, 'docs/verification/v11-7b-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_7B_SCREENS);
const isSchedule = (body: { messages: any[] }) => textIn(body.messages[0]).includes('调度程序');

async function capturePng(running: RunningApp, fileName: string) {
  if (!captureEnabled) return;
  mkdirSync(screensDir, { recursive: true });
  const data = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(join(screensDir, fileName), Buffer.from(data, 'base64'));
}

const prdDoc = JSON.stringify({
  title: '校园跑腿一期 PRD',
  background: '针对校园东区宿舍楼高峰配送效率进行试点验证。',
  goals: ['验证东区宿舍楼 30 分钟必达率', '跑通超时赔付兜底闭环'],
  requirements: [
    {
      id: 'R1',
      title: '东区宿舍楼下单与超时赔付',
      description: '支持东区宿舍楼夜间加急配送与骑手保障，超过 15 分钟未接单自动触发赔付券。',
      priority: 'must',
      acceptanceCriteria: ['下单后展示预计送达时间', '超时 15 分钟自动生成赔付记录'],
      sources: [1, 2],
    },
  ],
  nonGoals: ['暂不支持校外商户配送'],
  openQuestions: ['夜间加急补贴上限'],
}, null, 2);

test('任务 7B：整场导出 Markdown、⌘K FTS5 全文检索与跨讨论直跳高亮 / 直开产物工作台', async ({ harness }) => {
  test.setTimeout(150_000);
  const { fixture } = harness;
  fixture.chunks = 1;
  fixture.chunkMs = 1;
  fixture.reasoningChunks = 1;

  fixture.reasoning = body => {
    if (isSchedule(body) || artifactOf(body)) return undefined;
    const who = memberOf(body);
    if (who === '阿哲') return '先核对东区宿舍楼高峰订单密度，再评估 15 分钟未接单自动超时赔付的边界成本。';
    return undefined;
  };

  fixture.reply = body => {
    if (artifactOf(body)) return prdDoc;
    if (isSchedule(body)) {
      return JSON.stringify({
        mode: 'opinion',
        relation: 'new_topic',
        topic: '周报流式解析优化',
        speakers: [{ name: '林舟', intent: 'reply', length: 'short' }],
        more: false,
      });
    }
    const who = memberOf(body) ?? '林舟';
    const prompt = textIn(body.messages.at(-1));
    if (prompt.includes('周报')) {
      return '建议使用分片流式解析处理超大表格导出，避免阻塞主线程界面响应。';
    }
    if (who === '林舟') return '建议第一阶段先在东区 1–3 号楼试跑，重点观察高峰时段接单率。';
    if (who === '阿哲') return '技术侧建议为东区宿舍楼订单配置超时赔付兜底机制，超过 15 分钟自动触发异常赔付并留存履约链路。';
    return '综合建议先跑通东区试点闭环与骑手补贴规则，再逐步放开其他楼栋。';
  };

  const running = await harness.launch();
  const { page } = running;

  // Preserve host clipboard across test run.
  const savedClipboard = await running.app.evaluate(({ clipboard }) => ({
    text: clipboard.readText(),
    html: clipboard.readHTML(),
    rtf: clipboard.readRTF(),
  }));

  try {
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    const provider = await running.api('settings.createProvider', {
      name: 'DeepSeek 直连',
      kind: 'compatible',
      baseUrl: 'https://api.deepseek.com',
      isDefault: true,
      defaultModelId: 'deepseek-flash',
      customModels: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
    });
    await running.api('settings.setKey', { providerId: provider.id, apiKey: FAKE_KEY });
    const seededRoom = await running.api('rooms.createRoom', { name: '校园跑腿项目', objective: '' });
    for (const [index, [displayName, role]] of ([['林舟', '起草'], ['阿哲', '审查'], ['小雨', '综合']] as const).entries()) {
      await running.api('rooms.createAgent', {
        roomId: seededRoom.id,
        displayName,
        roleTemplateId: role,
        systemPrompt: '',
        providerId: provider.id,
        modelId: 'deepseek-flash',
        enabled: true,
        displayOrder: index,
      });
    }
    await strictRoom(running, seededRoom.id);
    await page.reload();
    await page.waitForSelector('.sidebar');

    // 1. Run 1 inside project (free-chat): 3 turns + reasoning + valid PRD artifact.
    await newDiscussion(running, '校园跑腿项目', '校园跑腿一期试点与超时赔付');
    await page.getByRole('button', { name: '开始讨论' }).click();
    await statusHas(page, '已完成');

    await openArtifacts(page);
    const reader = await generateArtifact(page, 0);
    await expect(reader).toContainText('有效');
    await expect(reader).toContainText('校园跑腿一期 PRD');
    // Close split artifact reader so timeline and topbar are clean for export check.
    await reader.getByRole('button', { name: '关闭' }).click();
    await expect(page.locator('.artifact-reader')).toHaveCount(0);

    // 2. Open Topbar ExportDiscussionMenu in light theme, enable reasoning & artifacts, capture screenshot 01.
    const exportBtn = page.getByRole('button', { name: '导出讨论' });
    await expect(exportBtn).toBeVisible();
    await exportBtn.click();
    const exportDialog = page.getByRole('dialog', { name: '导出为 Markdown' });
    await expect(exportDialog).toBeVisible();
    const reasoningCb = exportDialog.getByRole('checkbox', { name: '包含思考过程' });
    const artifactsCb = exportDialog.getByRole('checkbox', { name: '附带本场产物' });
    await reasoningCb.check();
    await artifactsCb.check();
    await expect(reasoningCb).toBeChecked();
    await expect(artifactsCb).toBeChecked();
    await page.waitForTimeout(120);
    await capturePng(running, '01-light-export-menu.png');

    // Copy Markdown via UI button and verify clipboard content & UI toast.
    await exportDialog.getByRole('button', { name: '复制 Markdown' }).click();
    await expect(exportDialog).toContainText('已复制 Markdown');
    const copiedText = await running.app.evaluate(({ clipboard }) => clipboard.readText());
    expect(copiedText).toContain('# 校园跑腿一期试点与超时赔付');
    expect(copiedText).toContain('- 所属项目：校园跑腿项目');
    expect(copiedText).toContain('## #1 林舟');
    expect(copiedText).toContain('## #2 阿哲');
    expect(copiedText).toContain('<details>\n<summary>思考过程</summary>');
    expect(copiedText).toContain('## 本场产物');
    expect(copiedText).toContain('# 校园跑腿一期 PRD');

    // Save as .md file via Main save dialog and verify file on disk.
    mkdirSync(join(harness.profile, 'exports'), { recursive: true });
    const savedMdPath = join(harness.profile, 'exports', 'discussion-7b.md');
    await running.answerSave(savedMdPath);
    await exportDialog.getByRole('button', { name: '保存为 .md 文件' }).click();
    await expect.poll(() => existsSync(savedMdPath)).toBe(true);
    await expect(exportDialog).toContainText('已保存 discussion-7b.md');
    expect(readFileSync(savedMdPath, 'utf8')).toContain('## #2 阿哲');

    await page.keyboard.press('Escape');
    await expect(exportDialog).toHaveCount(0);

    // 3. Create Run 2 (standalone discussion via ⌘N) so ⌘K searches across distinct runs.
    await page.keyboard.press('Meta+n');
    await expect(page.getByRole('heading', { name: '想和大家聊点什么？' })).toBeVisible();
    const box2 = page.getByRole('textbox', { name: '第一条消息' });
    await box2.click();
    await box2.fill('讨论周报导出工具性能优化');
    await expect(page.getByRole('button', { name: '发送' })).toBeEnabled();
    await box2.press('Enter');
    await statusHas(page, '等你说话');
    await expect(page.locator('.topbar h1')).toContainText('周报');

    // 4. Light theme: press ⌘K, search '宿舍楼' -> hits both message #2 and PRD artifact of Run 1.
    await page.keyboard.press('Meta+k');
    const palette = page.getByRole('dialog', { name: '搜索或命令' });
    await expect(palette).toBeVisible();
    const searchInput = palette.getByRole('combobox', { name: '搜索讨论、项目或命令' });
    await searchInput.fill('宿舍楼');

    await expect(palette.getByText('消息内容', { exact: true })).toBeVisible();
    await expect(palette.getByText('产物内容', { exact: true })).toBeVisible();
    await expect(palette.locator('mark.cp-mark').first()).toHaveText('宿舍楼');
    await page.waitForTimeout(120);
    await capturePng(running, '02-light-palette-fts-messages.png');

    // Press Enter on the message hit -> jumps back to Run 1 and highlights #2 message.
    await searchInput.press('Enter');
    await expect(palette).toHaveCount(0);
    await expect(page.locator('.topbar h1')).toHaveText('校园跑腿一期试点与超时赔付');
    const revealed = page.locator('.thread-item.is-revealed');
    await expect(revealed).toBeVisible();
    await expect(revealed).toContainText('超时赔付兜底机制');
    await page.waitForTimeout(80);
    await capturePng(running, '03-light-jump-highlight.png');

    // 5. Switch to dark theme via ⌘K and verify dark export popover, dark FTS5 results, and artifact jump into split pane.
    await page.keyboard.press('Meta+k');
    const themePalette = page.getByRole('dialog', { name: '搜索或命令' });
    await themePalette.getByRole('combobox', { name: '搜索讨论、项目或命令' }).fill('深色');
    await themePalette.getByRole('combobox', { name: '搜索讨论、项目或命令' }).press('Enter');
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

    // Screenshot 04: dark theme export popover with copy feedback.
    await expect(page.locator('.thread-item.is-revealed')).toHaveCount(0);
    await page.getByRole('button', { name: '导出讨论' }).click();
    const darkExportDialog = page.getByRole('dialog', { name: '导出为 Markdown' });
    await darkExportDialog.getByRole('checkbox', { name: '包含思考过程' }).check();
    await darkExportDialog.getByRole('checkbox', { name: '附带本场产物' }).check();
    await darkExportDialog.getByRole('button', { name: '复制 Markdown' }).click();
    await expect(darkExportDialog).toContainText('已复制 Markdown');
    await page.waitForTimeout(120);
    await capturePng(running, '04-dark-export-menu.png');
    await page.keyboard.press('Escape');

    // Navigate to Run 2 (周报讨论) before jumping to Run 1's artifact in dark theme.
    await page.getByRole('list', { name: '最近讨论' }).locator('.sb-item').first().click();
    await expect(page.locator('.topbar h1')).toContainText('周报');

    await page.keyboard.press('Meta+k');
    const darkPalette = page.getByRole('dialog', { name: '搜索或命令' });
    const darkSearch = darkPalette.getByRole('combobox', { name: '搜索讨论、项目或命令' });
    await darkSearch.fill('宿舍楼');
    await expect(darkPalette.getByText('消息内容', { exact: true })).toBeVisible();
    await expect(darkPalette.getByText('产物内容', { exact: true })).toBeVisible();
    await expect(darkPalette.locator('mark.cp-mark').first()).toHaveText('宿舍楼');
    await page.waitForTimeout(120);
    await capturePng(running, '05-dark-palette-fts-results.png');

    // Move selection down to the artifact hit and press Enter -> opens right-side ArtifactReader split pane on Run 1.
    const artifactOption = darkPalette.getByRole('option', { name: /校园跑腿一期 PRD/u });
    const allOptions = darkPalette.getByRole('option');
    const count = await allOptions.count();
    let steps = 0;
    while (steps < count) {
      const selected = await artifactOption.getAttribute('aria-selected');
      if (selected === 'true') break;
      await darkSearch.press('ArrowDown');
      steps += 1;
    }
    expect(await artifactOption.getAttribute('aria-selected')).toBe('true');
    await darkSearch.press('Enter');
    await expect(darkPalette).toHaveCount(0);

    await expect(page.locator('.topbar h1')).toHaveText('校园跑腿一期试点与超时赔付');
    const splitPane = page.locator('aside.artifact-pane');
    await expect(splitPane).toBeVisible();
    await expect(splitPane).toContainText('校园跑腿一期 PRD');
    await expect(splitPane).toContainText('夜间加急配送与骑手保障');
    await capturePng(running, '06-dark-artifact-search-jump.png');

    // Also test ⌘K quick command '复制当前讨论 Markdown'.
    await page.keyboard.press('Meta+k');
    const copyPalette = page.getByRole('dialog', { name: '搜索或命令' });
    const copyInput = copyPalette.getByRole('combobox', { name: '搜索讨论、项目或命令' });
    await copyInput.fill('复制当前讨论');
    await expect(copyPalette.getByRole('option', { name: /复制当前讨论 Markdown/u })).toHaveAttribute('aria-selected', 'true');
    await copyInput.press('Enter');
    await expect(page.locator('.export-toast')).toContainText('已复制 Markdown');

    expect(await running.state()).toMatchObject({ ipc: { leaks: [] } });
    await running.expectNoNetwork();
  } finally {
    await running.app.evaluate(({ clipboard }, prev) => {
      clipboard.write({ text: prev.text, html: prev.html, rtf: prev.rtf });
    }, savedClipboard).catch(() => {});
    await running.quit();
  }
});
