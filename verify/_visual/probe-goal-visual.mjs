#!/usr/bin/env node
/**
 * async_goal（目标继续）设置面浏览器实机探针：对**已在运行**的隔离临时实例做
 * 真实 GUI 操作取证（不自带宿主——实例由 test-instance 管理器预先启动）。
 *
 * ## 装置在证什么（需求 §5.5/§5.7.4/§5.7.5、§3.5「默认关闭＋可开启」）
 * GV-1 设置卡出现「目标继续／Goal continuation」分组（折叠按钮可访问名＝组标题）；
 * GV-2 agentManageGoal 行在场：标签与就近说明两语逐字（需求 5.7.5 行）、复选框默认未勾；
 * GV-3 真实勾选→保存→**整页重载**后仍勾选（持久化经宿主设置链，非草稿态）；
 * GV-4 取消勾选→保存→重载后回到默认关（收尾还原）；
 * GV-5 两主题截图取证（组展开态）。
 *
 * ## 用法（须 danger-full-access 或非受限环境——CDP 无头浏览器在受限沙箱档必早夭）
 *   node verify/_visual/probe-goal-visual.mjs --url "http://127.0.0.1:PORT/?token=..." \
 *     [--repo <本仓路径>] [--keep] [--lang zh|en]
 *
 * 红线：只连 --url 指定的自建隔离实例；不触碰任何既有实例。证据：
 * `.local/evidence/<repo>/goal-visual-<lang>/{logs,shots}`。退出 0＝全过、1＝有 FAIL、2＝FAULT。
 */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, openPage, evaluate, waitFor, screenshot, findBrowser } from './cdp.mjs';

const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
};
const keep = args.includes('--keep');
const lang = argOf('lang') ?? 'zh';
const urlArg = argOf('url') ?? (argOf('url-file') !== undefined
  ? (() => { try { return readFileSync(argOf('url-file'), 'utf8').trim(); } catch { return undefined; } })()
  : undefined);
const repo = resolve(argOf('repo') ?? process.cwd());
const outDir = join(repo, '.local', 'evidence', `goal-visual-${lang}`);
const log = (msg) => console.log(`[goal-visual] ${msg}`);
const results = [];
const shots = [];
let failed = 0;
let browser = null;
let page = null;
function check(name, ok, detail = '') {
  results.push({ name, ok, detail, at: new Date().toISOString() });
  if (ok !== true && ok !== null) failed += 1;
  console.log(`  ${ok === true ? 'PASS  ' : ok === false ? 'FAIL  ' : '留痕  '}${name}${detail === '' ? '' : `\n          ${detail}`}`);
}
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const fail = (msg) => {
  try {
    mkdirSync(join(outDir, 'logs'), { recursive: true });
    writeFileSync(join(outDir, 'logs', 'fault.json'), JSON.stringify({ at: new Date().toISOString(), msg, results }, null, 2));
  } catch { /* 尽力 */ }
  try { page?.close(); } catch { /* 已关 */ }
  try { browser?.close(); } catch { /* 已关 */ }
  console.error(`[goal-visual] FAULT: ${msg}`);
  process.exit(2);
};
const clickBy = (selectorJs, label) => evaluate(page, `(() => {
  const target = ${selectorJs};
  if (target === undefined || target === null) return 'missing:' + ${JSON.stringify(label)};
  target.click();
  return 'clicked';
})()`);
/** 期望文案（需求 5.7.5 agentManageGoal 标签行与「紧接开关旁的说明」行——zh/en 两语逐字）。
 *  目标继续语义只认「已暂停」（paused，含用户手动暂停）。 */
const COPY = {
  zh: {
    group: '目标继续',
    label: '允许 Agent 继续已暂停的目标',
    limit: '已知限制：即使是用户手动暂停的，开启这个功能后 Agent 也能继续。'
  },
  en: {
    group: 'Goal continuation',
    label: 'Let the agent resume a paused goal',
    limit: 'Known limitation: With this feature on, the agent can resume a goal even if you paused it yourself.'
  }
};
const expect = COPY[lang] ?? COPY.zh;
const urlMatch = /^(https?:\/\/[^/?#]+)\/?\?token=(.+)$/.exec(urlArg ?? '');
if (urlMatch === null) fail('--url 形态不符（需要完整登录 URL）');
const [, ORIGIN, TOKEN] = urlMatch;

async function openGui() {
  page = await openPage(browser.port, `${ORIGIN}/?token=${encodeURIComponent(TOKEN)}`);
  await waitFor(page, 'document.querySelectorAll("button,[role=button]").length', (n) => n > 0, 15000);
}
async function gotoPluginPage() {
  // 宿主导航的可访问名随浏览器语言：zh「插件」、en「Plugins」（宿主界面，非候选文案）。
  const navLabel = lang === 'zh' ? '插件' : 'Plugins';
  const nav1 = await clickBy(`[...document.querySelectorAll('button,[role=button],a')].find((n) => (n.getAttribute('aria-label') || '') === ${JSON.stringify(navLabel)})`, navLabel);
  if (nav1 !== 'clicked') fail(`插件入口未找到（${nav1}）；现场=${await domDump()}`);
  await sleep(2500);
  await ensureNoDialog();
  const nav2 = await clickBy(`[...document.querySelectorAll('*')].find((n) => /^(查看 (异步工具|dsh-async-tools)|View (Async tools|dsh-async-tools))$/.test((n.getAttribute('aria-label') || '').trim()))`, '查看/View 异步工具/dsh-async-tools');
  if (nav2 !== 'clicked') fail(`插件详情入口未找到（${nav2}）；现场=${await domDump()}`);
  await sleep(3000);
  await waitFor(page, 'document.querySelector("[data-plugin-config]") !== null', (v) => v === true, 15000);
}
/** 故障现场转储：可访问名/按钮文本前 60 条＋在场对话框（自诊断，省一次诊断运行）。 */
const domDump = async () => JSON.stringify(await evaluate(page, `(() => ({
  labels: [...document.querySelectorAll('button,[role=button],a')]
    .map((n) => (n.getAttribute('aria-label') || n.textContent || '').trim()).filter(Boolean).slice(0, 60),
  dialogs: [...document.querySelectorAll('[role="dialog"], dialog')].filter((d) => d.getClientRects().length > 0)
    .map((d) => d.textContent.trim().slice(0, 120))
}))()`)).slice(0, 2200);
/** 展开目标继续组（展开感知：aria-expanded=false 才点击；默认展开的组不得点击成折叠）。 */
const expandGoalGroup = () => evaluate(page, `(() => {
  const btn = [...document.querySelectorAll('[data-plugin-config] button,[role=button]')].find((n) => (n.getAttribute('aria-label') || n.textContent || '').trim().startsWith(${JSON.stringify(expect.group)}));
  if (btn === null || btn === undefined) return 'missing:组';
  const expanded = btn.getAttribute('aria-expanded');
  if (expanded === 'true') return 'already-open';
  if (expanded === 'false') { btn.click(); return 'clicked-open'; }
  btn.click();
  return 'clicked';
})()`);
/** agentManageGoal 行现场：开关在场性（input checkbox 或 button role=switch）＋勾选态＋行文本。 */
const goalRowState = () => evaluate(page, `(() => {
  const el = document.querySelector('#plugin-config-agentManageGoal');
  if (el === null) return { present: false };
  const isSwitch = el.tagName === 'BUTTON' || el.getAttribute('role') === 'switch';
  const checked = isSwitch ? el.getAttribute('aria-checked') === 'true' : el.checked === true;
  const row = el.closest('.ats-flag-field,[class*=flag],[class*=field]') ?? el.parentElement;
  const scope = row ?? document;
  const label = [...scope.querySelectorAll('label,[class*=label]')].map((n) => n.textContent.trim()).join(' ').trim();
  const text = scope.textContent.trim();
  return { present: true, checked, disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
    label, text, inputType: isSwitch ? 'switch' : el.type };
})()`);
/** 勾选/取消（input 原生点击或 switch aria 翻转——两形态；点击后 400ms 复读，React 异步渲染不算产品态）。 */
const setGoalChecked = async (on) => {
  const r1 = await evaluate(page, `(() => {
    const el = document.querySelector('#plugin-config-agentManageGoal');
    if (el === null) return 'no-input';
    const isSwitch = el.tagName === 'BUTTON' || el.getAttribute('role') === 'switch';
    const cur = isSwitch ? el.getAttribute('aria-checked') === 'true' : el.checked === true;
    if (cur !== ${on ? 'true' : 'false'}) el.click();
    return 'clicked';
  })()`);
  if (r1 !== 'clicked') return r1;
  await sleep(400);
  return evaluate(page, `(() => {
    const el = document.querySelector('#plugin-config-agentManageGoal');
    if (el === null) return 'no-input';
    const isSwitch = el.tagName === 'BUTTON' || el.getAttribute('role') === 'switch';
    const now = isSwitch ? el.getAttribute('aria-checked') === 'true' : el.checked === true;
    return 'set:' + now;
  })()`);
};
/** 点保存并等结算（保存→进行中→回稳）。 */
const saveAndWait = async () => {
  const clicked = await clickBy(`[...document.querySelectorAll('[data-plugin-config] button')]
    .find((b) => /^(保存|Save)$/.test(b.textContent.trim()))`, '保存');
  if (clicked !== 'clicked') fail(`保存按钮未找到（${clicked}）`);
  await sleep(2500);
  const state = await evaluate(page, `(() => {
    const save = [...document.querySelectorAll('[data-plugin-config] button')]
      .find((b) => /^(保存|Save)$/.test(b.textContent.trim()));
    const busy = [...document.querySelectorAll('[data-plugin-config] button')]
      .some((b) => /^(正在保存…|Saving…)$/.test(b.textContent.trim()));
    return { savePresent: save !== undefined, disabled: save ? save.disabled === true : null, busy };
  })()`);
  return state;
};
const dismissDialog = () => evaluate(page, `(() => {
  const vis = [...document.querySelectorAll('[role="dialog"], dialog')].filter((d) => d.getClientRects().length > 0);
  let clicked = 0;
  for (const d of vis) {
    const btns = [...d.querySelectorAll('button')];
    const primary = btns.find((b) => /继续|开始|知道了|确认|Got it|Continue/i.test(b.textContent.trim()));
    (primary ?? btns[btns.length - 1])?.click();
    clicked += 1;
  }
  return clicked;
})()`);
const ensureNoDialog = async () => {
  let rounds = 0;
  while (Number(await dismissDialog()) > 0 && rounds < 3) { await sleep(700); rounds += 1; }
};
const scrollTopTo = (where) => evaluate(page, `(() => {
  let node = document.querySelector('[data-plugin-config]');
  while (node !== null && node !== document.body) {
    const st = getComputedStyle(node);
    if (/(auto|scroll)/.test(st.overflowY) && node.scrollHeight > node.clientHeight + 4) {
      node.scrollTop = ${where === 0 ? '0' : 'node.scrollHeight'};
      return true;
    }
    node = node.parentElement;
  }
  window.scrollTo(0, ${where === 0 ? '0' : 'document.body.scrollHeight'});
  return false;
})()`);
const shot = async (name) => {
  await ensureNoDialog();
  const file = join(outDir, 'shots', `${name}.png`);
  await screenshot(page, file);
  shots.push(file);
  log(`截图：${name}.png`);
};

// ── 主流程 ─────────────────────────────────────────────────────────────────
mkdirSync(join(outDir, 'shots'), { recursive: true });
try {
  const browserPath = await findBrowser();
  browser = await launch(browserPath, [`--lang=${lang === 'zh' ? 'zh-CN' : 'en-US'}`]);
  log(`浏览器就绪（CDP 端口 ${String(browser.port)}）`);
} catch (error) { fail(`浏览器启动失败：${String(error?.message ?? error)}`); }

try {
  await openGui();
  await ensureNoDialog();
  await gotoPluginPage();
  await ensureNoDialog();

  // GV-1 组在场
  const expanded = await expandGoalGroup();
  check('GV-1 设置卡目标继续分组在场且展开（展开感知）', expanded === 'already-open' || expanded === 'clicked-open' || expanded === 'clicked', `展开结果=${String(expanded)}；期望标题「${expect.group}」`);
  await sleep(800);

  // GV-2 行与默认关
  const row0 = await goalRowState();
  check('GV-2a agentManageGoal 开关在场（#plugin-config-agentManageGoal，checkbox 或 role=switch）',
    row0.present === true && (row0.inputType === 'checkbox' || row0.inputType === 'switch'), JSON.stringify(row0).slice(0, 220));
  check(`GV-2b 标签两语逐字（期望「${expect.label}」）`,
    row0.present === true && typeof row0.text === 'string' && row0.text.includes(expect.label),
    row0.present === true ? `现场文本片段：${row0.text.slice(0, 160)}` : '行缺席');
  check('GV-2c 默认未勾选（需求 5.2 出厂默认 false）', row0.present === true && row0.checked === false,
    `checked=${String(row0.checked)}`);
  // GV-2d 需求 5.7.5 L719：手动暂停也可继续的已知限制紧接开关旁显示，无需点问号。
  // 行容器可能只包开关与标签，说明段落在相邻节点，取开关最近的可滚动祖先整段文本。
  const limitText = await evaluate(page, `(() => {
    const el = document.querySelector('#plugin-config-agentManageGoal');
    if (el === null) return '';
    let node = el.parentElement;
    while (node !== null && node !== document.body && node.textContent.trim().length < 120) node = node.parentElement;
    return node === null ? '' : node.textContent.replace(/\\s+/g, ' ').trim();
  })()`);
  check(`GV-2d 开关旁已知限制两语逐字且无需点问号（期望「${expect.limit}」）`,
    typeof limitText === 'string' && limitText.includes(expect.limit),
    `现场片段：${String(limitText).slice(0, 240)}`);
  await shot('goal-group-default');

  // GV-3 勾选→保存→重载持久
  const setOn = await setGoalChecked(true);
  check('GV-3a 勾选操作生效（草稿态 checked=true）', setOn === 'set:true', `结果=${String(setOn)}`);
  const saved = await saveAndWait();
  check('GV-3b 保存结算稳定（无「正在保存」残留）', saved.busy === false && saved.savePresent === true,
    JSON.stringify(saved));
  await openGui();
  await ensureNoDialog();
  await gotoPluginPage();
  await ensureNoDialog();
  const row1 = await goalRowState();
  check('GV-3c 整页重载后仍勾选（经宿主设置链持久化）', row1.present === true && row1.checked === true,
    `checked=${String(row1.checked)}`);
  await shot('goal-group-enabled');

  // GV-4 还原默认关
  const setOff = await setGoalChecked(false);
  const saved2 = await saveAndWait();
  await openGui();
  await gotoPluginPage();
  const row2 = await goalRowState();
  check('GV-4 取消勾选保存并重载后回默认关（收尾还原）',
    setOff === 'set:false' && saved2.busy === false && row2.present === true && row2.checked === false,
    `setOff=${String(setOff)} saved=${JSON.stringify(saved2)} checked=${String(row2.checked)}`);

  // GV-5 深色主题一张（组展开态）
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await evaluate(page, 'document.body.setAttribute("data-ds-dark-theme", ""), true');
  await sleep(1000);
  await scrollTopTo(0);
  await shot('goal-group-dark');
} catch (error) {
  fail(`流程异常：${String(error?.stack ?? error)}`);
}

try { page?.close(); } catch { /* 已关 */ }
try { browser?.close(); } catch { /* 已关 */ }
mkdirSync(join(outDir, 'logs'), { recursive: true });
writeFileSync(join(outDir, 'logs', 'results.json'), JSON.stringify({
  at: new Date().toISOString(), origin: ORIGIN, lang, results, shots
}, null, 2));
log(`完成：${String(results.filter((r) => r.ok === true).length)} 过 / ${String(failed)} 败；证据 ${outDir}`);
process.exit(failed > 0 ? 1 : 0);
