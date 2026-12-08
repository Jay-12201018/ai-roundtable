// R16 batch 2 hands-on acceptance (E settings and connect wizard, F rooms, members and discussion modes, G first use and
// usage) through the production build with real mouse, keyboard and IME input. Isolation, network blocking and the
// DeepSeek loopback fixture come from r16-harness.cjs.
// Three launches of one profile:
//   electron tests/probes/r16-batch2-acceptance.cjs                      first run (welcome → demo → connect → room → mode → discussion)
//   electron tests/probes/r16-batch2-acceptance.cjs --restart <dir>      nothing asks to confirm anything (D136)
//   electron tests/probes/r16-batch2-acceptance.cjs --restart2 <dir>     a discussion sends; a new Key works at once
// Screenshots go to docs/verification/r16-batch2-screens/ (01–29, 40–49, 60–79).
const assert = require('node:assert/strict');
const http = require('node:http');
const { resolve } = require('node:path');
const { createProbe } = require('./r16-harness.cjs');

const args = process.argv.slice(2).filter(arg => !arg.startsWith('--inspect'));
const phase = args[0] === '--restart' ? 'restart' : args[0] === '--restart2' ? 'restart2' : 'first';
assert.ok(phase === 'first' ? args.length === 0 : args.length === 2, 'Usage: electron r16-batch2-acceptance.cjs [--restart|--restart2 <profile directory>]');
const probe = createProbe({ prefix: 'roundtable-r16-batch2', name: 'R16_BATCH2', timeoutMs: 900000, phase, reuse: phase === 'first' ? undefined : args[1] });
const { fixture, check, sleep, result } = probe;
const screens = resolve(probe.root, 'docs/verification/r16-batch2-screens');
const fakeKey = 'r16b2-fake-deepseek-key';


const replies = {
  林舟: '### 试点方案（初稿）\n\n1. 范围：3 栋宿舍楼，试点 4 周。\n2. 定价：基础费 2 元/单，抽成 15%。',
  阿哲: '两处问题：抽成 15% 偏高，骑手留不住；22 点后宿舍门禁，夜间单要暂停。',
  小雨: '综合：试点抽成 8%，22 点后暂停接单，先做一周问卷再定目标。',
  老周: '我唱个反调：2 元单在雨天没人接，试点数据会很难看。',
};
fixture.reply = body => replies[/现在由你（成员「([^」]+)」/u.exec(body.messages.at(-1).content)?.[1]] ?? '好的，补充一点。';

async function main() {
  const ui = await probe.start({ screens, width: 1280, height: 800, keepScreens: phase !== 'first', firstShot: phase === 'first' ? 0 : phase === 'restart' ? 39 : 59 });
  const { js, until, click, field, key, selectAll, ime, type, capture, resize, api, text, runSnapshot, finish } = ui;
  const has = value => until(`document.body.innerText.includes(${JSON.stringify(value)})`, value);
  const statusHas = (value, timeout) => until(`(document.querySelector('[role=status][aria-label="运行状态"]')?.textContent ?? '').includes(${JSON.stringify(value)})`, 'status ' + value, timeout);
  const noOverflow = async label => check(await js('document.documentElement.scrollWidth <= window.innerWidth'), `${label}: no horizontal page scroll`);
  const theme = async value => {
    await click('设置', { selector: '.sb-item' }); await click('外观'); await click(value === 'dark' ? '深色' : '浅色', { selector: '.choice' });
    check(await js('document.documentElement.dataset.theme') === value, 'Theme ' + value);
  };
  const openNav = async () => { if (await js(`!document.querySelector('.app-side')`)) await click('打开导航'); };
  const keyLeak = async () => check(!(await text()).includes(fakeKey) && await js(`[...document.querySelectorAll('input')].every(e => !e.value.includes(${JSON.stringify(fakeKey)}))`), 'The Key never shows in the page');
  const providers = () => api('settings.listProviderSummaries');
  const deepseek = async () => (await providers()).find(provider => provider.kind === 'compatible');

  if (phase === 'first') {
    // ── G · first use ──────────────────────────────────────────────────────────
    await has('让几位 AI 围坐一桌，替你把问题讨论透');
    const welcome = await text();
    for (const piece of ['连接模型服务', '先试玩演示', '回复是预先写好的示例，不代表真实模型的水平', '写下目标，开始讨论', '所有数据只保存在这台电脑上', '暂无项目', '暂无讨论', '未连接模型',
      '支持国内主流大模型：DeepSeek、豆包、通义千问、Kimi、智谱 GLM、百度文心、腾讯混元、MiniMax。'])
      check(welcome.includes(piece), 'Welcome says: ' + piece);
    check(!/价格|审核/u.test(welcome), 'The welcome page says nothing about prices');
    check(await js(`!document.querySelector('[aria-label="讨论目标"]')`), 'No goal box before anything exists');
    await noOverflow('welcome 1280');
    await capture('welcome-1280-light', '首次启动（1280，浅色）：没有服务也没有房间，主区域是欢迎页：连接模型服务，或者先试玩演示。');
    await theme('dark'); await resize(800, 600); await openNav(); await click('AI 圆桌', { selector: '.brand-home' });
    await has('先试玩演示'); await noOverflow('welcome 800');
    await capture('welcome-800-dark', '800×600 深色：欢迎页两张卡片改为上下排列，无横向滚动，服务说明同浅色。点侧栏左上角“AI 圆桌”可以从设置回到首页（实操中发现首次使用时离开欢迎页后没有回来的入口，已补上）。');
    await resize(1280, 800); await theme('light'); await click('AI 圆桌', { selector: '.brand-home' });

    // D6-A: 开始试玩 — the demo service and 演示项目, the goal in the box, nothing started.
    await click('开始试玩');
    await has('想和大家聊点什么？');
    // This probe is about the stricter ways; the group chat has its own (tests/e2e/group-chat.spec.ts).
    if (await js(`Boolean(document.querySelector('.setup.is-collapsed'))`)) await click('调整');
    await click('自由讨论');
    await has('这场讨论要解决什么？');
    const demoProvider = (await providers()).find(provider => provider.kind === 'mock');
    check(demoProvider && !demoProvider.isDefault, 'The demo service exists and is not the default');
    const demoRoom = (await api('rooms.listRooms')).find(room => room.name === '演示项目');
    const demoMembers = await api('rooms.listAgentConfigurations', { roomId: demoRoom.id });
    check(demoMembers.map(member => member.displayName).join() === '林舟,阿哲,小雨' && demoMembers.every(member => member.modelId === 'mock'), 'Three demo members on Mock');
    check((await js(`document.querySelector('[aria-label="讨论目标"]').value`)).startsWith('为学校设计一个校园跑腿平台的试点方案'), 'The demo goal is in the box');
    check(fixture.requests.length === 0 && await js(`!localStorage.getItem('roundtable.runId')`), 'Nothing started');
    await capture('demo-ready', '点“开始试玩”：建好“演示（Mock）”服务（不是默认服务）和“演示项目”，三位演示成员林舟、阿哲、小雨；示例目标已填进输入框，但没有自动开始。');
    await click('开始讨论');
    await statusHas('已完成', 60000);
    check((await runSnapshot()).turns.length === 3 && fixture.requests.length === 0, 'The demo discussion ran on Mock, with no network');
    await capture('demo-done', '演示讨论跑完：三位演示成员依次发言（Mock，不联网）。');

    // ── E · connect wizard (D136, D142) ─────────────────────────────────────────
    await click('设置', { selector: '.sb-item' }); await click('添加服务');
    const step1 = await js(`document.querySelector('dialog[open]').innerText`);
    for (const service of ['DeepSeek', '豆包', '通义千问', 'Kimi', '智谱 GLM', '百度文心', '腾讯混元', 'MiniMax']) check(step1.includes(service), `${service} is offered`);
    check(!step1.includes('自定义'), 'There is no custom service');
    check(!/价格|审核/u.test(step1), 'No service is held back by a price');
    await capture('wizard-1-services', '设置 › 模型服务 › 添加服务：八家国内服务和演示，只写在哪里创建 Key。');
    await click('DeepSeek', { selector: '.choice', prefix: true });
    check(await js(`document.querySelector('dialog[open] .target').textContent`) === 'Key 只会发往 https://api.deepseek.com', 'The address is written right above the Key');
    check(!(await js(`document.querySelector('dialog[open]').innerText`)).includes('确认'), 'Nothing asks to confirm the address');
    await field('API Key'); await type(fakeKey);
    await capture('wizard-2-key', '贴 Key：地址“Key 只会发往 https://api.deepseek.com”写在 API Key 正上方；Key 输入框是密码框，说明写明存进系统钥匙串、不进日志和导出；保存就能用，测试连接是可选的。');
    await click('测试连接');
    await until(`document.querySelector('dialog[open]')?.innerText.includes('已收到回复，连接正常')`, 'tested');
    await keyLeak();
    check(fixture.requests.length === 1 && fixture.requests[0].maxTokens === 8, 'Testing sent one very short message');
    await capture('wizard-3-connected', '测试连接：发一条很短的消息，结果写在按钮旁边。');
    await click('保存', { scope: 'dialog[open] .modal-foot' });
    await has('想和大家聊点什么？');
    const ds = await deepseek();
    check(ds.isDefault, 'DeepSeek is the default service');
    await until(`(document.querySelector('[role=status][aria-label="运行状态"]')?.textContent ?? '').includes('独立讨论')`, 'Saving opens a new discussion');
    // D167: no project is made by the wizard; the rest of this walk is about a project, made as 新建项目 makes it. Going to
    // another page and back is what makes the sidebar read the list again.
    await js(require('./starter-project.cjs').starterProjectScript('我的第一场讨论'));
    await click('用量', { selector: '.sb-item' });

    // ── F · room page, members, discussion mode ───────────────────────────────
    await click('我的第一场讨论', { selector: '.sb-item' });
    await until(`document.querySelector('.room-page')`, 'room page');
    check((await text()).split('DeepSeek Flash · 可以使用').length === 4, 'Three default members on DeepSeek Flash, each usable');
    check(await js(`[...document.querySelectorAll('.sidebar .sb-item')].some(e => e.getAttribute('aria-label') === '我的第一场讨论' && e.textContent.includes('3 人'))`), 'The sidebar shows the member count');
    await click('编辑'); await field('项目名称'); await selectAll(); await ime('xiaoyuan', '校园跑腿讨论'); await click('保存');
    await until(`document.querySelector('.room-page h1')?.textContent === '校园跑腿讨论'`, 'renamed');
    await click('添加成员'); await click('反方', { selector: '.choice', prefix: true });
    await field('名字'); await selectAll(); await ime('laozhou', '老周');
    check(await js(`document.querySelector('dialog[open] textarea').value.startsWith('你叫老周')`), 'The 反方 template fills 设定');
    check((await js(`document.querySelector('dialog[open]').innerText`)).includes('可以使用：Key 已保存。'), 'The default model is preselected and usable');
    await capture('member-dialog', '添加成员：六个角色模板，选“反方”自动填好名字、角色和设定；名字改成“老周”（输入法组合输入）；写明名字与角色的区别，以及“起草、审查、综合会自动带上内置的发言要求；其他角色按设定发言”；模型默认是默认服务的 DeepSeek Flash，“可以使用”。', 'dialog[open]');
    await click('添加');
    await until(`!document.querySelector('dialog[open]') && document.body.innerText.includes('老周')`, 'member added');
    await click('调整「老周」的顺序', { prefix: true }); await key('ArrowUp'); await key('ArrowUp');
    const roomId = (await api('rooms.listRooms')).find(room => room.name === '校园跑腿讨论').id;
    await until(`window.roundtable.rooms.listAgentConfigurations({ roomId: ${JSON.stringify(roomId)} }).then(list => list.map(a => a.displayName).join() === '林舟,老周,阿哲,小雨')`, 'reordered by keyboard');
    await click('老周 参与讨论', { selector: '[role=switch]' });
    await until(`window.roundtable.rooms.listAgentConfigurations({ roomId: ${JSON.stringify(roomId)} }).then(list => list.find(a => a.displayName === '老周').enabled === false)`, 'switched off');
    await has('老周 暂不参与之后的讨论。');
    await capture('room-page', '房间页（单页）：改名为“校园跑腿讨论”；成员行写模型与可用状态；老周用键盘（拖动柄上按两次 ↑）移到第 2 位，再关掉“参与讨论”（变灰，“已暂停参与”）；讨论方式、讨论记录、归档或删除（删除是红色描边，与普通操作分开）。侧栏房间旁显示人数。');

    // D169: the project page picks the default mode in place; 自定义流程 opens the dialog for the flow's details.
    await click('审查修订链', { scope: '.mode-card' });
    await click('自定义流程', { scope: '.mode-card' });
    await click('审查修订链', { selector: '.choice', prefix: true });
    await until(`(document.querySelector('dialog[open] [role=status]')?.textContent ?? '').startsWith('已核对：预计 5 回合')`, 'workflow checked');
    check((await js(`document.querySelector('dialog[open]').innerText`)).includes('小雨不在这个流程里'), 'The dialog says who is not in the flow');
    await capture('mode-dialog', '讨论方式对话框（D2-B）：选“审查修订链”，起草和修订自动分给林舟、审查和复审分给阿哲（按角色挑选）；改动即时由 Main 核对：“已核对：预计 5 回合……成员严格依次发言”；底部说明小雨不在流程里；“用这个流程”。', 'dialog[open]');
    await click('用这个流程');
    await until(`!document.querySelector('dialog[open]') && document.body.innerText.includes('起草：林舟 → 审查：阿哲')`, 'mode remembered');
    await theme('dark'); await click('校园跑腿讨论', { selector: '.sb-item' });
    await capture('room-page-dark', '1280 深色：房间页的讨论方式卡片写着“审查修订链”和每个阶段的成员、回合与时长上限；停用的老周变灰。');
    await theme('light');

    // A discussion in the remembered mode: Main checks it again at the start; the status line and messages show the stage.
    await click('校园跑腿讨论', { selector: '.sb-item' }); await click('新讨论', { scope: '.room-page' });
    check(await js(`document.querySelector('.setup-seg [aria-pressed="true"]').textContent`) === '审查修订链', 'The page shows the remembered mode');
    await field('讨论目标'); await selectAll(); await ime('sheji', '为学校设计一个校园跑腿平台的试点方案：说清范围、定价和衡量指标。');
    fixture.chunkMs = 250;
    await click('开始讨论');
    await statusHas('第 1/5 步 · 起草', 30000);
    await capture('run-stage', '开始讨论：开始前 Main 按当时的成员重新核对讨论方式；状态行写“第 1/5 步 · 起草 · 林舟正在发言”。');
    fixture.chunkMs = 40;
    await statusHas('已完成', 90000);
    const run = await runSnapshot();
    check(run.workflow.templateId === 'review-revision' && run.turns.length === 5, 'Five plan turns in the review chain');
    // Apart from the model-list check 测试连接 made earlier.
    const generated = fixture.requests.filter(request => request.maxTokens !== 8);
    check(generated.length === 5 && generated.every(request => request.model === 'deepseek-flash'), 'Five DeepSeek requests, nothing else');
    const tags = await js(`[...document.querySelectorAll('.thread-item .msg-head .tag')].map(e => e.textContent)`);
    check(JSON.stringify(tags) === JSON.stringify(['起草', '审查', '修订', '复审', '定稿']), 'Each message carries its stage: ' + JSON.stringify(tags));
    await capture('run-done', '讨论按审查修订链完成：每条发言头部带阶段标签（起草、审查、修订、复审、定稿）；老周已停用、小雨不在流程里，都没有发言。');

    // D6 companion: a room that never had a discussion can be deleted, after a red second step.
    await click('新建项目'); await field('项目名称'); await ime('linshi', '临时房间'); await click('新建');
    await until(`document.querySelector('.room-page h1')?.textContent === '临时房间'`, 'temporary room');
    check((await text()).split('DeepSeek Flash · 可以使用').length === 4, 'A new room has three default members on the default service');
    await click('删除…');
    check(await js(`document.activeElement?.textContent === '取消'`), 'Focus starts on 取消');
    await capture('room-delete', '新建“临时房间”（自动带三位默认成员）后在房间页底部点红色“删除…”：确认对话框写明不可撤销，删除按钮红底，焦点默认在“取消”。');
    await click('删除', { scope: 'dialog[open]' });
    await until(`!document.querySelector('dialog[open]') && !document.body.innerText.includes('临时房间')`, 'room deleted');
    check(!(await api('rooms.listRooms')).some(room => room.name === '临时房间'), 'Deleted in Main');

    // G · usage page with a time range.
    await click('用量', { selector: '.sb-item' });
    await until(`document.querySelector('.usage-page [aria-label="合计"]')`, 'usage');
    const usage = await text();
    check(usage.includes('5 次拿到了服务商的用量'), 'This month counts the DeepSeek requests: ' + usage.slice(0, 260).replace(/\s+/gu, ' '));
    check(usage.includes('按讨论') && usage.includes('费用由服务商收取') && !/¥|花费|金额|核销/u.test(usage), 'Groupings, who bills, and no money');
    await capture('usage-month', '用量页（1280 浅色）：时间范围默认“本月”；请求、输入、输出、没拿到用量四张卡片；按讨论 / 按模型 / 按日期 / 按用途；写明费用由服务商收取。');
    await field('时间范围'); await js(`(() => { const e = document.querySelector('[aria-label="时间范围"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, 'last-month'); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await has('上月没有使用真实模型的请求');
    await capture('usage-last-month', '时间范围选“上月”：如实写“上月没有使用真实模型的请求”，并提示可以换成“全部”。');
    await theme('dark'); await resize(800, 600); await openNav(); await click('用量', { selector: '.sb-item' });
    await until(`document.querySelector('.usage-page [aria-label="合计"]')`, 'usage dark'); await noOverflow('usage 800');
    await capture('usage-800-dark', '800×600 深色：统计卡片改为两列，表格在卡片内横向滚动，页面本身无横向滚动。');

    // E · settings at 800 dark, then 1280 light: services, appearance, privacy, and nothing else.
    await openNav(); await click('设置', { selector: '.sb-item' });
    check(!(await js(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === '网络')`)), 'Settings has no such section');
    await noOverflow('settings 800');
    await capture('settings-800-dark', '设置（800 深色，分类变成顶部横向标签）：模型服务、外观、数据与隐私。');
    await resize(1280, 800); await theme('light');
    await keyLeak();
  }

  if (phase === 'restart') {
    // The saved switch is what this launch uses; nothing asks to confirm anything (D136).
    await until(`document.querySelector('.sidebar')`, 'loaded');
    await click('设置', { selector: '.sb-item' });
    await has('可以使用');
    const card = await js(`document.querySelector('section[aria-label="DeepSeek"]').innerText`);
    check(card.includes('官方地址') && card.includes('已保存（不显示）') && !card.includes('确认'), 'After a restart DeepSeek is usable with nothing to confirm');
    await capture('restart-services', '重启后（同一个 profile）设置 › 模型服务：DeepSeek 仍是“可以使用”。');
  }

  if (phase === 'restart2') {
    await until(`document.querySelector('.sidebar')`, 'loaded');
    // D136: a discussion sends right away after the restart, with no confirmation step.
    await click('校园跑腿讨论', { selector: '.sb-item' }); await click('新讨论', { scope: '.room-page' });
    await field('讨论目标'); await selectAll(); await ime('chongqi', '重启后直接开始');
    const before = fixture.requests.length;
    await click('开始讨论');
    await statusHas('已完成', 90000);
    check(fixture.requests.length === before + 5, 'Five requests sent after the restart');
    await capture('restart-run', '再次重启后直接开始一场讨论：审查修订链的 5 次请求照常发出并完成；讨论方式仍是房间记住的“审查修订链”。');
    // A new Key works at once.
    const ds = await deepseek();
    await api('settings.setKey', { providerId: ds.id, apiKey: fakeKey + '-new' });
    await click('设置', { selector: '.sb-item' });
    await has('可以使用');
    check(!(await text()).includes('确认地址'), 'A new Key asks for nothing');
    await capture('rekey-usable', '换了 Key：卡片仍是“可以使用”，不用再确认。');
    await click('校园跑腿讨论', { selector: '.sb-item' }); await click('新讨论', { scope: '.room-page' });
    await field('讨论目标'); await selectAll(); await ime('xinkey', '换 Key 之后的一场');
    const beforeNew = fixture.requests.length;
    await click('开始讨论');
    await statusHas('已完成', 90000);
    check(fixture.requests.length === beforeNew + 5, 'The new Key sends right away');
    await click('设置', { selector: '.sb-item' });
    // Replacing the Key through the page: the wizard writes the address above the Key again.
    await click('更换');
    check(await js(`document.querySelector('dialog[open] .target').textContent`) === 'Key 只会发往 https://api.deepseek.com', 'Replacing the Key shows the address again');
    await resize(800, 600);
    await capture('rekey-wizard-800', '800×600 浅色：在卡片上点“更换”，向导直接进入填 Key 这一步，地址写在 Key 上方。');
    await key('Escape'); await resize(1280, 800); await theme('dark'); await click('模型服务'); await has('可以使用');
    await capture('services-dark', '1280 深色：设置 › 模型服务（演示服务“内置”、DeepSeek“可以使用”）。');
    await theme('light');
    await keyLeak();
  }
  await finish();
}
main().catch(probe.fail);
