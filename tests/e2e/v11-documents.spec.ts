import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, root, seedDeepSeekRoom, statusHas, test, type Harness, type RunningApp } from './support/app';
import { memberOf, textIn } from './support/fixture';

const screensDir = join(root, 'docs/verification/v11-7c-screens');
const captureEnabled = Boolean(process.env.ROUNDTABLE_7C_SCREENS);

async function capturePng(running: RunningApp, fileName: string) {
  if (!captureEnabled) return;
  mkdirSync(screensDir, { recursive: true });
  const data = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(join(screensDir, fileName), Buffer.from(data, 'base64'));
}

function buildMinimalPdf(text?: string): Buffer {
  const escaped = (text ?? '').replace(/\\/gu, '\\\\').replace(/\(/gu, '\\(').replace(/\)/gu, '\\)');
  const streamBody = text ? `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET` : '';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'utf8')} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

async function createSamplePng(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 96;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#edf2f7';
    ctx.fillRect(0, 0, 160, 96);
    ctx.fillStyle = '#2b6cb0';
    ctx.fillRect(16, 20, 128, 18);
    ctx.fillStyle = '#1a202c';
    ctx.font = '14px sans-serif';
    ctx.fillText('Flow UI', 20, 68);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  return Buffer.from(b64, 'base64');
}

function writeFixtureFile(harness: Harness, name: string, bytes: Buffer | string): string {
  const target = join(harness.profile, name);
  writeFileSync(target, bytes);
  return target;
}

test('任务 7C：文档与代码附件、项目参考文档库、按场勾选、预览弹窗与重启持久化', async ({ harness }) => {
  test.setTimeout(150_000);
  const { fixture } = harness;
  fixture.chunks = 1;
  fixture.chunkMs = 1;

  const seenRequests: Array<{ systemJoined: string; conversationJoined: string; userText: string }> = [];
  fixture.reply = body => {
    const systemJoined = body.messages.filter(m => m.role === 'system').map(textIn).join('\n');
    const conversationJoined = body.messages.filter(m => m.role !== 'system').map(textIn).join('\n');
    const userText = textIn(body.messages.at(-1));
    seenRequests.push({ systemJoined, conversationJoined, userText });

    const who = memberOf(body) ?? '起草者';
    if (conversationJoined.includes('hotfix.md') && conversationJoined.includes('URGENT_FIX_TOKEN')) {
      return `${who}已核对补充文档 hotfix.md：已确认修复边界条件 URGENT_FIX_TOKEN。`;
    }
    const sawBrief = systemJoined.includes('PROJECT_DOC_999');
    const sawRouter = conversationJoined.includes('export const apiVersion = 2;');
    const skippedArch = !systemJoined.includes('ARCH_PDF_SKIP_CHECK');
    const skippedOld = !systemJoined.includes('LEGACY_DEPRECATED_TEXT');
    return `${who}反馈：已读取项目参考文档(${sawBrief})、附件代码(${sawRouter})、按场停用生效(${skippedArch && skippedOld})。`;
  };

  const running = await harness.launch();
  const { page } = running;
  await page.setViewportSize({ width: 1360, height: 860 });

  await seedDeepSeekRoom(running, '材料试点项目', {
    names: [
      ['起草者', '起草'],
      ['审查者', '审查'],
    ],
  });

  // Explicitly set Light theme first so Light-mode captures are independent of host macOS appearance.
  await page.keyboard.press('Meta+k');
  await page.getByRole('option', { name: /切换浅色主题/u }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // 1. Open project RoomPage and populate 项目参考文档 (Markdown + real minimal PDF + disabled legacy TXT).
  await page.locator('.sidebar .sb-item', { hasText: '材料试点项目' }).first().click();
  await expect(page.locator('.room-page')).toBeVisible();
  await expect(page.getByRole('heading', { name: '项目参考文档' })).toBeVisible();

  const mdPath = writeFixtureFile(
    harness,
    'prd-brief.md',
    `# 接口设计规范\n核心约束标记：PROJECT_DOC_999\n${'请确保所有错误码均经过结构化映射与中文提示兜底。'.repeat(60)}\n`,
  );
  const pdfPath = writeFixtureFile(harness, 'arch-spec.pdf', buildMinimalPdf('PDF Preview Body ARCH_PDF_SKIP_CHECK'));
  const oldPath = writeFixtureFile(harness, 'old-notes.txt', 'LEGACY_DEPRECATED_TEXT\n历史旧说明，默认关闭带入。');

  const projChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '添加文档' }).click();
  await (await projChooser).setFiles([mdPath, pdfPath, oldPath]);

  const projList = page.getByRole('list', { name: '项目参考文档' });
  await expect(projList.getByText('prd-brief.md')).toBeVisible();
  await expect(projList.getByText('arch-spec.pdf')).toBeVisible();
  await expect(projList.getByText('old-notes.txt')).toBeVisible();
  await expect(projList.getByText(/共 1 页/)).toBeVisible();

  // Disable old-notes.txt via project-level Switch so it is visible as disabled in UI and skipped on New Discussion.
  await page.getByRole('switch', { name: '默认带入「old-notes.txt」' }).click();
  await expect(page.getByText(/已启用 2 \/ 共 3 份/)).toBeVisible();

  // Preview PDF extracted text on Project Page.
  await projList.getByRole('button', { name: 'arch-spec.pdf', exact: true }).click();
  await expect(page.locator('.doc-preview-pre')).toContainText('PDF Preview Body ARCH_PDF_SKIP_CHECK');
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).last().click();

  await capturePng(running, '01-project-ref-docs-light.png');

  // 2. Start a New Discussion in this project: inspect ProjectDocRefBar, attach mixed image + code, verify refusal.
  await page.locator('.room-page').getByRole('button', { name: '新讨论' }).click();
  await expect(page.getByRole('button', { name: /已带入项目参考文档（2 份/u })).toBeVisible();

  // Reject unsupported executable gracefully before clean attachments.
  const badPath = writeFixtureFile(harness, 'bad.exe', Buffer.from([0x4d, 0x5a, 0x90]));
  await page.locator('.composer-plus-btn').click();
  const badChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /添加图片或文档/u }).click();
  await (await badChooser).setFiles([badPath]);
  await expect(page.getByRole('alert')).toContainText('格式暂不支持');

  const codePath = writeFixtureFile(harness, 'router.ts', 'export const apiVersion = 2;\nexport const endpoint = "/v1/docs";\n');
  const pngPath = writeFixtureFile(harness, 'sketch.png', await createSamplePng(page));
  await page.locator('.composer-plus-btn').click();
  const mixedChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /添加图片或文档/u }).click();
  await (await mixedChooser).setFiles([codePath, pngPath]);

  const draftDocs = page.getByRole('list', { name: /待发送的文档/u });
  await expect(draftDocs.getByText('router.ts')).toBeVisible();
  await expect(page.getByRole('list', { name: /待发送的图片/u }).locator('img')).toHaveCount(1);

  const goalBox = page.getByRole('textbox', { name: '讨论目标' });
  await goalBox.click();
  await running.ime('pingshen', '请结合架构参考文档和路由代码评审当前方案');

  // Expand ProjectDocRefBar and opt-out arch-spec.pdf for this discussion only, leaving prd-brief.md selected.
  await page.getByRole('button', { name: /已带入项目参考文档/u }).click();
  await expect(page.getByRole('checkbox', { name: '本场带入「prd-brief.md」' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '本场带入「old-notes.txt」' })).not.toBeChecked();
  await page.getByRole('checkbox', { name: '本场带入「arch-spec.pdf」' }).uncheck();
  await expect(page.getByRole('button', { name: /已带入项目参考文档（1 份/u })).toBeVisible();

  await capturePng(running, '02-new-discussion-doc-chips-light.png');

  await page.getByRole('button', { name: '开始讨论' }).click();
  await statusHas(page, '已完成');

  // Verify model requests received ONLY prd-brief.md + router.ts, and member replies confirm both.
  expect(seenRequests.length).toBeGreaterThanOrEqual(2);
  for (const req of seenRequests) {
    expect(req.systemJoined).toContain('PROJECT_DOC_999');
    expect(req.systemJoined).not.toContain('ARCH_PDF_SKIP_CHECK');
    expect(req.systemJoined).not.toContain('LEGACY_DEPRECATED_TEXT');
    expect(req.conversationJoined).toContain('export const apiVersion = 2;');
  }
  const initialReplies = await page.locator('.thread-item .msg-body').allTextContents();
  expect(initialReplies.length).toBeGreaterThanOrEqual(2);
  for (const reply of initialReplies) {
    expect(reply).toContain('已读取项目参考文档(true)、附件代码(true)、按场停用生效(true)');
  }

  // Goal card shows router.ts chip; RunPanel shows 本场参考文档 + elevated context pressure.
  await expect(page.locator('.goal-card').getByText('router.ts')).toBeVisible();
  if (!(await page.locator('.run-panel').isVisible())) {
    await page.getByRole('button', { name: '本场信息' }).click();
  }
  const refSection = page.getByRole('region', { name: '本场参考文档' });
  await expect(refSection).toBeVisible();
  await expect(refSection.getByText('prd-brief.md')).toBeVisible();
  await expect(refSection.getByText('router.ts')).toBeVisible();
  await expect(refSection.getByText('arch-spec.pdf')).toHaveCount(0);
  await expect(page.locator('.ctx-pressure')).toBeVisible();

  await capturePng(running, '03-discussion-timeline-docs-panel-light.png');

  // Open read-only preview modal from RunPanel reference list.
  await refSection.getByRole('button', { name: /router\.ts/u }).click();
  await expect(page.locator('.doc-preview-pre')).toContainText('export const endpoint = "/v1/docs";');
  await capturePng(running, '04-doc-preview-modal-light.png');
  await page.locator('dialog[open]').getByRole('button', { name: '关闭' }).last().click();

  // 3. Doc-only continuation interjection (empty text box).
  const hotfixPath = writeFixtureFile(harness, 'hotfix.md', '# 热修复说明\n关键修复：URGENT_FIX_TOKEN。\n');
  await page.locator('.composer-plus-btn').click();
  const hostChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /添加图片或文档/u }).click();
  await (await hostChooser).setFiles([hotfixPath]);
  await expect(page.getByRole('list', { name: /待发送的文档/u }).getByText('hotfix.md')).toBeVisible();

  const sendBtn = page.getByRole('button', { name: '发送并继续讨论' });
  await expect(sendBtn).toBeEnabled();
  await sendBtn.click();
  await expect(page.locator('.msg.is-host').getByText('hotfix.md')).toBeVisible();
  await expect(page.locator('.msg.is-host .bubble')).toHaveCount(0);
  await statusHas(page, '已完成');
  await expect(page.locator('.thread-item .msg-body').last()).toContainText('URGENT_FIX_TOKEN');

  // 4. Switch to Dark theme via Command Palette and verify timeline, modal & project page.
  await page.keyboard.press('Meta+k');
  await page.getByRole('option', { name: /切换深色主题/u }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await capturePng(running, '05-discussion-timeline-dark.png');

  const panelToggle = page.getByRole('button', { name: '本场信息', exact: true });
  if ((await panelToggle.getAttribute('aria-expanded')) !== 'true') await panelToggle.click();
  await expect(refSection).toBeVisible();
  await refSection.getByRole('button', { name: /prd-brief\.md/u }).click();
  await expect(page.locator('.doc-preview-pre')).toContainText('PROJECT_DOC_999');
  await capturePng(running, '06-doc-preview-modal-dark.png');
  await page.locator('dialog[open]').getByRole('button', { name: '关闭' }).last().click();

  await page.locator('.sidebar .sb-item', { hasText: '材料试点项目' }).first().click();
  await expect(page.getByRole('heading', { name: '项目参考文档' })).toBeVisible();
  await expect(page.getByRole('list', { name: '项目参考文档' }).getByText('prd-brief.md')).toBeVisible();
  await capturePng(running, '07-project-ref-docs-dark.png');

  // 5. Attach an unsent draft doc, quit, restart, verify persisted docs survive while unsent draft is swept.
  await page.locator('.room-page').getByRole('button', { name: '新讨论' }).click();
  const unsentPath = writeFixtureFile(harness, 'unsent-draft.txt', 'UNSENT_DRAFT_SWEEP_ME');
  await page.locator('.composer-plus-btn').click();
  const draftChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /添加图片或文档/u }).click();
  await (await draftChooser).setFiles([unsentPath]);
  await expect(page.getByRole('list', { name: /待发送的文档/u }).getByText('unsent-draft.txt')).toBeVisible();

  await running.quit();

  const restarted = await harness.launch();
  const rPage = restarted.page;
  await rPage.locator('.sidebar .sb-item', { hasText: '材料试点项目' }).first().click();
  await rPage.locator('.room-page').getByRole('button', { name: '打开' }).first().click();

  await expect(rPage.locator('.goal-card').getByText('router.ts')).toBeVisible();
  await expect(rPage.locator('.msg.is-host').getByText('hotfix.md')).toBeVisible();
  await rPage.locator('.msg.is-host').getByRole('button', { name: /hotfix\.md/u }).click();
  await expect(rPage.locator('.doc-preview-pre')).toContainText('URGENT_FIX_TOKEN');
  await rPage.getByRole('dialog').getByRole('button', { name: '关闭' }).last().click();

  const dbDocs = harness.sql('SELECT file_name FROM documents')[0].map((row: { file_name: string }) => row.file_name);
  expect(dbDocs).not.toContain('unsent-draft.txt');
  expect(dbDocs).toEqual(expect.arrayContaining(['prd-brief.md', 'arch-spec.pdf', 'old-notes.txt', 'router.ts', 'hotfix.md']));

  await restarted.expectNoNetwork();
  await restarted.quit();
});
