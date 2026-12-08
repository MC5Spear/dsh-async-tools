/**
 * 浏览器侧判据（设计 §5.3）：**设置区在插件页上真的可用**（不靠后端 API 自述）。
 *
 * 路径（全部在真实页面上做）：插件 → 「查看 dsh-async-tools」→ **本包插件页本身**。
 * 不进任何组件行子页——设置区落点是 `plugins.bundle.config`，宿主把该槽渲染在
 * 插件页的**描述与组件行之间**（`dsh-client-ui-plugin-manager/lib/client.js:2522`）。
 *
 * 判据段（设计 §5.3 口径；行身份 = 帮助锚 aria-controls，控件身份 = `id`，读数 = 说明行两段）：
 * ① **放置**：页面是插件页（`[data-plugin-detail="dsh-async-tools"]`）、设置区在插件页内、
 *    排在组件行**之前**，且组件行里**没有** configure 控件；
 * ② 设置区渲染出八组全部字段（预算／语言／布尔／显示／待答／预设／Token／目标）（`lib/config.js` 的 `SETTING_FIELD_KEYS` 全量；值字段
 *    input/select 按 `id` 前缀取并**排除绑定块复选框**——复选框 id 形如
 *    `plugin-config-boundPresets-<预设id>`；布尔自绘开关（button[role="switch"]，
 *    UI-SETTINGS-AX）同样有 `id`，但按行内帮助锚的 aria-controls 身份读可同时覆盖
 *    boundPresets 绑定块（无单一控件本体）——行归属即身份），
 *    逐项核对；绑定块另有专项判据（②b：说明行 `-message` 段与「刷新」按钮在场）；
 * ③ 毫秒字段的说明行带秒数读数段（两段口径：生效段恒在；只数个数抓不到"读数挂错字段"）；
 * ④-0 **输入读数实时**：不保存、只在输入框键入 → 输入段当场变（含亚 10 ms 形状）；
 * ④ 改一个字段 → 保存 → 等待态 = 保存按钮从「保存中…」恢复且重新可点；成功判据 =
 *    字段回到生效值（活 section 值回填）+ profile patch 出现该覆盖 + 生效段跟着变成
 *    新值的换算（这条同时证明卡片订阅了控制器：不订阅就永远不会用新快照重渲染）；
 * ⑤ 复原（清空该字段再保存）→ 落盘覆盖消失、字段与两段读数回到默认值、清空时输入段
 *    换成 — 占位（不给秒数）；
 * ⑥ 字段帮助（需求 §5.5/§5.6·设计 §5.5）：每个字段各有带圈问号按钮（期望集合＝
 *    全量 `SETTING_FIELD_KEYS`；按钮 type=button、aria-controls=<id>-help、
 *    aria-expanded=false、可访问名走 help.a11yName 模板）；组级帮助按钮
 *    （aria-controls=ats-group-<组key>-help）另判：命令与等待组默认展开、内容组
 *    默认收起、其他组不设（⑥-a2，需求 5.5/5.7.5）；
 *    点击 defaultYieldMs 的按钮 → 展开区（role=region、\n\n 分段 ≥ 1、首段非空且
 *    不以配置键行开头）、控件 aria-describedby 并入帮助区 id、保存启用状态不变
 *    （无副作用）；再点收起；
 * ⑥-c **组帮助专项**（设计 S06b）：命令与等待组帮助默认展开；点问号收起后无同组
 *    第二份说明、组标题开合与草稿/保存状态不变，再点恢复（需求 5.5 实页操作口径）。
 *    本项判据已接线，实跑结果按运行环境记录；未实跑时不得据代码推断为已通过。
 *
 * 证据：判据读数与截图随脚本落盘到本机证据目录（logs/r24-dom.json、shots/r24-0*.png）。
 * 用法：node verify/_visual/probe-r24-bundle-config.mjs
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, openPage, evaluate, findBrowser, waitFor, screenshot } from './cdp.mjs';
import { judgeConfigForm, judgeGroupHelp, judgeGroupHelpInteraction, judgeHelpButtons, judgeHelpInteraction, judgePlacement, judgeReadoutFollows, judgeRoundTrip } from '../r24-judgements.mjs';
import { SETTING_FIELD_KEYS, MS_FIELD_KEYS, FIELD_HELP_KEYS } from '../../lib/config.js';
import { instanceCredentials, loadLocalPlaneOrSkip, tokenEntryUrl } from '../../tools/_local-config.mjs';

const localConfig = await loadLocalPlaneOrSkip('verify/_visual/probe-r24-bundle-config.mjs');
const { base: BASE, token } = instanceCredentials(localConfig);
const SHOTS = join(localConfig.evidenceDir, 'shots');
const LOGS = join(localConfig.evidenceDir, 'logs');
const PATCH = join(localConfig.instanceHome, 'profiles', 'web', 'cordis.patch.yml');
const FIELD = 'pollIntervalMs';
const NEW_VALUE = '4321';
/** `formatSeconds(4321)`：4.321 s 保留两位 → `4.32 s`；默认 500 ms → `0.5 s`。 */
const NEW_SECONDS = '4.32 s';
const DEFAULT_SECONDS = '0.5 s';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? 'OK    ' : 'WRONG '} ${name}${detail === '' ? '' : `\n          ${detail}`}`);
}
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** 段的标签（`生效：4.32 s` → `生效：`）：从段文本剥掉秒文本尾巴。 */
const labelOf = (segment) => String(segment).replace(/(< 0\.01 s|[\d.]+ s|—)$/, '');

const url = tokenEntryUrl(BASE, token);

mkdirSync(SHOTS, { recursive: true });
const browser = findBrowser();
if (browser === undefined) {
  console.log('找不到 Edge/Chrome。');
  process.exit(2);
}
// 本探针的秒数常量（`4.32 s`／`0.5 s`／`< 0.01 s`）是英文形态：浏览器按 en-US 启动，
// 让宿主与候选文案走英文（`--lang` 是宿主语言模拟的唯一可靠开关，见 cdp.mjs）。
const { port, close } = await launch(browser, ['--lang=en-US']);
let page;
let failed = 1;
try {
  page = await openPage(port, url);
  await waitFor(page, 'document.querySelectorAll("button,[role=button]").length', (n) => n > 0, 15000);

  const clickBy = (selectorJs, label) => evaluate(page, `(() => {
    const target = ${selectorJs};
    if (target === undefined || target === null) return 'missing:' + ${JSON.stringify(label)};
    target.click();
    return 'clicked';
  })()`);
  // 宿主首访提示（Preview notice／Get started／Waiting for sign in）是宿主界面，会挡住点击：
  // 先按「继续／Continue／关闭」逐个关掉（最多 3 轮），与页面装置 S02h 同口径。
  const dismissDialog = () => evaluate(page, `(() => {
    const vis = [...document.querySelectorAll('[role="dialog"], dialog')].filter((d) => d.getClientRects().length > 0);
    let clicked = 0;
    for (const d of vis) {
      const btns = [...d.querySelectorAll('button')];
      const primary = btns.find((b) => /Continue|Got it|继续|知道了|确认/i.test(b.textContent.trim()));
      const close = d.querySelector('button[aria-label="Close"],button[aria-label="关闭"]');
      (primary ?? close ?? btns[btns.length - 1])?.click();
      clicked += 1;
    }
    return clicked;
  })()`);
  const ensureNoDialog = async () => {
    let rounds = 0;
    while (Number(await dismissDialog()) > 0 && rounds < 3) { await sleep(700); rounds += 1; }
  };

  console.log('· 进插件页（不点任何组件行）');
  await ensureNoDialog();
  // 宿主导航的可访问名随浏览器语言（浏览器按 en-US 启动）：Plugins／View dsh-async-tools。
  const nav1 = await clickBy(`[...document.querySelectorAll('button,[role=button],a')].find((n) => /^(Plugins|插件)$/.test((n.getAttribute('aria-label') || '').trim()))`, 'Plugins/插件');
  if (nav1 !== 'clicked') throw new Error(`宿主导航「Plugins」未找到（${nav1}）`);
  await sleep(2500);
  await ensureNoDialog();
  const nav2 = await clickBy(`[...document.querySelectorAll('*')].find((n) => /^(View|查看) (dsh-async-tools|Async tools|异步工具)$/.test((n.getAttribute('aria-label') || '').trim()))`, 'View/查看 dsh-async-tools');
  if (nav2 !== 'clicked') throw new Error(`插件详情入口未找到（${nav2}）`);
  await sleep(3000);
  await waitFor(page, 'document.querySelector("[data-plugin-config]") !== null', (v) => v === true, 15000);

  // 展开全部默认收起的组（与页面装置 S03 同口径）：设置区只渲染已展开组的字段，不展开则
  // 「八组全取」读不到——组头按 aria-controls=ats-group-<键>（含子组）识别，aria-expanded=false
  // 才点；最多 3 轮（子组随父组出现）。
  const expandAll = async () => {
    let rounds = 0;
    let clicked = 0;
    while (rounds < 3) {
      const n = await evaluate(page, `(() => {
        const heads = [...document.querySelectorAll('[data-plugin-config] [aria-controls^="ats-group-"]')]
          .filter((h) => h.getAttribute('aria-expanded') === 'false' && !/-help$/.test(h.getAttribute('aria-controls')));
        for (const h of heads) h.click();
        return heads.length;
      })()`);
      clicked += n;
      if (n === 0) break;
      await sleep(500);
      rounds += 1;
    }
    return clicked;
  };
  const expandedCount = await expandAll();
  console.log(`· 展开默认收起的组：点击 ${String(expandedCount)} 次`);

  // ① 放置 + ② 字段身份 + ③ 两段读数：一次取数，三个纯函数判据。
  //    控件身份 = `id` 去前缀；读数长在哪个字段上 = 该字段说明行（aria-describedby 指向的
  //    p）里有没有读数段 span（`.ats-sec-effective`——官方说明行 + 换行 + 两段的结构）。
  // 期望字段＝SETTING_FIELD_KEYS 去掉只留在 schema 的退役键 askUiSeat（config.js：不在设置页）。
  const EXPECTED_KEYS = SETTING_FIELD_KEYS.filter((k) => k !== 'askUiSeat');
  const reading = await evaluate(page, `(() => {
    const bundleRoot = document.querySelector('[data-plugin-detail="dsh-async-tools"]');
    const section = document.querySelector('[data-plugin-config]');
    // 页面上按 id 前缀能捞到的「行内子控件」（绑定块／Token 块里的预设切换开关，id 形如
    // plugin-config-boundPresets-<预设>、plugin-config-tokenPresetChoices-preset）不是字段行：
    // 字段键集合由调用方传入（代码侧 SETTING_FIELD_KEYS 去退役键），只认 id 恰为
    // plugin-config-<键> 的控件本体。
    const KNOWN = ${JSON.stringify(EXPECTED_KEYS)};
    const isFieldId = (id) => KNOWN.some((k) => id === 'plugin-config-' + k);
    // 只收控件本体（input/select）并**排除绑定块复选框**——复选框 id 形如
    // plugin-config-boundPresets-<预设id>，按 id 前缀选会误捞进来（说明行 p
    // （*-message）同理不收）。
    // 值字段（input/select）按 id 前缀；布尔字段是自绘开关（button[role="switch"]，
    // UI-SETTINGS-AX：自带 id；此处仍按同字段容器的帮助锚身份读——同一循环同时
    // 覆盖无单一控件本体的 boundPresets 绑定块，行归属即身份）。
    const controls = section === null
      ? []
      : [...section.querySelectorAll('input[id^="plugin-config-"]:not([type="checkbox"]), select[id^="plugin-config-"]')]
        .filter((c) => isFieldId(c.id));
    const anchorKeys = [];
    const anchorWritable = [];
    // 字段行身份以**控件本体 id**为准（input/select 与自绘开关 button[role="switch"]
    // 都带 plugin-config-<键>）。现行候选里不是每个字段都有字段级问号帮助（四个等待
    // 范围字段共用组说明、Token 块与目标继续开关用常驻说明），不能按帮助按钮锚定。
    // 只有绑定块 boundPresets 没有单一控件本体：按字段容器里的帮助锚识别，可写读
    // 恒在的「刷新」按钮（loading 态短暂 disabled，装载稳定后取数；error 态另有「重试」）。
    const fieldHelpButtons = section === null ? [] : [...section.querySelectorAll('.ats-help-button')]
      .filter((b) => (b.getAttribute('aria-controls') || '').startsWith('plugin-config-'));
    if (section !== null) {
      for (const sw of section.querySelectorAll('button[role="switch"][id^="plugin-config-"]')) {
        if (!isFieldId(sw.id)) continue;
        anchorKeys.push(sw.id.slice('plugin-config-'.length));
        anchorWritable.push(sw.disabled !== true && sw.getAttribute('aria-disabled') !== 'true');
      }
      for (const hb of fieldHelpButtons) {
        const container = hb.closest('.ats-enum-field');
        const key = (hb.getAttribute('aria-controls') || '').replace('plugin-config-', '').replace(/-help$/, '');
        if (!KNOWN.includes(key)) continue; // 块内子控件（如 tokenPresetChoices-preset）不是字段行
        if (controls.some((c) => c.id === 'plugin-config-' + key) || anchorKeys.includes(key)) continue;
        const refresh = container === null ? null
          : [...container.querySelectorAll('button')].find((b) => /^(刷新|Refresh)$/.test(b.textContent.trim()));
        anchorKeys.push(key);
        anchorWritable.push(refresh !== undefined && refresh !== null && refresh.disabled !== true);
      }
      // Token 优化块（tokenPresetChoices）：整块编辑块承载、无单一控件本体——块头的预设选择
      // select 是 id="-preset" 后缀的行内子控件（不是字段行）。按该 select 的 label[for] 找所在
      // 字段容器，容器内有任一可用控件即视为可写（与 boundPresets 绑定块同口径）。
      const tokenSelect = document.getElementById('plugin-config-tokenPresetChoices-preset');
      const tokenBlock = tokenSelect === null ? null : tokenSelect.closest('.ats-enum-field');
      if (tokenBlock !== null && !anchorKeys.includes('tokenPresetChoices')) {
        const writableCtl = [...tokenBlock.querySelectorAll('button, input, select')]
          .find((n) => n.disabled !== true && n.getAttribute('aria-disabled') !== 'true');
        anchorKeys.push('tokenPresetChoices');
        anchorWritable.push(writableCtl !== undefined);
      }
    }
    const messageOf = (ctl) => {
      // describedby 可能先指非法原因行／原值行，再指说明段（多段时为 -message、-message-1…）；
      // 读数长在说明段里，取 described 列表里第一个 -message 系 id。
      const described = (ctl.getAttribute('aria-describedby') || '').split(/\\s+/).filter(Boolean);
      for (const id of described) {
        if (!/-message(-\\d+)?$/.test(id)) continue;
        const node = document.getElementById(id);
        if (node !== null) return node;
      }
      return null;
    };
    const rowToggle = [...document.querySelectorAll('button,[role=button]')]
      .find((n) => /^(启用组件|Enable component) dsh-async-tools/.test(n.getAttribute('aria-label') || ''));
    const rowControls = [...document.querySelectorAll('button,[role=button]')]
      .filter((n) => /^(配置|Configure|Settings) /.test(n.getAttribute('aria-label') || ''))
      .filter((n) => (n.getAttribute('aria-label') || '').includes('dsh-async-tools'))
      .filter((n) => section === null || !section.contains(n));
    const order = section !== null && rowToggle !== undefined && rowToggle !== null
      ? (section.compareDocumentPosition(rowToggle) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      : false;
    const seconds = [];
    const readoutKeys = [];
    for (const ctl of controls) {
      const message = messageOf(ctl);
      if (message === null) continue;
      const spans = message.querySelectorAll('span.ats-sec-effective');
      if (spans.length === 0) continue;
      readoutKeys.push(ctl.id.slice('plugin-config-'.length));
      seconds.push(spans[0].textContent.trim());
    }
    return {
      pageKind: bundleRoot !== null ? 'bundle' : (section !== null ? 'row' : 'unknown'),
      sectionPresent: section !== null,
      count: controls.length + anchorKeys.length,
      fieldCount: controls.length + anchorKeys.length,
      rowsAfterSection: order,
      rowConfigureControls: rowControls.length,
      keys: [...controls.map((n) => n.id.slice('plugin-config-'.length)), ...anchorKeys],
      writable: [...controls.map((n) => n.disabled !== true && n.readOnly !== true), ...anchorWritable],
      readouts: seconds,
      readoutFields: readoutKeys,
      // 字段行标签（.ats-enum-head 内的 .ats-enum-label）——含布尔行；label[for^]
      // 前缀选会连绑定块的预设条目 label 一起捞进来，不用于判据、只作日志。
      labels: section === null ? [] : [...section.querySelectorAll('.ats-enum-field .ats-enum-head .ats-enum-label')]
        .map((n) => n.textContent.trim()),
      // 绑定块（boundPresets）专项读数（②b 判据）。
      bindingMessage: document.getElementById('plugin-config-boundPresets-message') !== null,
      bindingRefresh: section !== null && [...section.querySelectorAll('button')].some((b) => /^(刷新|Refresh)$/.test(b.textContent.trim())),
      failed: document.querySelector('[data-plugin-config] .failed') !== null
    };
  })()`);
  // —— ⑥ 字段帮助·静态判据：全量按钮逐项按 aria-controls 身份核对（不只数个数）——
  const helpReading = await evaluate(page, `(() => {
    const section = document.querySelector('[data-plugin-config]');
    const buttons = section === null ? [] : [...section.querySelectorAll('.ats-help-button')];
    // controls 保留完整 aria-controls：字段帮助（plugin-config-<键>-help）与组级
    // 帮助（ats-group-<组key>-help）由判据按前缀分开收集（评审 022-settings 必修②）。
    return {
      helpButtons: buttons.map((b) => ({
        controls: b.getAttribute('aria-controls') || '',
        type: b.getAttribute('type') || '',
        expanded: b.getAttribute('aria-expanded') === 'true',
        label: b.getAttribute('aria-label') || ''
      }))
    };
  })()`);
  // 判据本体在 `verify/r24-judgements.mjs` 的纯函数里（取数在这里、判据在那里），
  // 这样 `verify/mutate-r24-ui.mjs` 能用变异证明这些判据可被改坏打成红。
  // **全量**：键集的单一来源是 `lib/config.js` 的 `SETTING_FIELD_KEYS`（八组拼接：预算／语言／布尔／显示／待答／预设／Token／目标）。
  // 判据少看几个字段不会报错，只会安静地少测。
  const placementVerdict = judgePlacement(reading, EXPECTED_KEYS);
  check('① 设置区在插件页上、排在组件行之前、组件行里没有 configure 控件',
    placementVerdict.ok, placementVerdict.detail);
  const formVerdict = judgeConfigForm(reading, EXPECTED_KEYS, MS_FIELD_KEYS);
  check(`②③ 设置区逐项在场且可写（${String(EXPECTED_KEYS.length)} 个字段，八组全取，行身份与代码一致）+ 秒数读数长在 ${String(MS_FIELD_KEYS.length)} 个毫秒字段上（两段口径）`,
    formVerdict.ok, `${formVerdict.detail}；标签=${reading.labels.join(', ').slice(0, 130)}`);
  check('②b 绑定块专项：boundPresets 说明行（-message 段）与「刷新」按钮在场',
    reading.bindingMessage === true && reading.bindingRefresh === true,
    `message=${String(reading.bindingMessage)} 刷新=${String(reading.bindingRefresh)}`);
  const helpVerdict = judgeHelpButtons(helpReading, FIELD_HELP_KEYS);
  check(`⑥-a 字段帮助按钮逐项在场（${String(FIELD_HELP_KEYS.length)} 个有字段级帮助的字段，aria-controls 身份核对；需求 §5.5/§5.6）`,
    helpVerdict.ok, helpVerdict.detail);
  // ⑥-a2 组级帮助（需求 5.5/5.7.5）：命令与等待组默认展开、内容组默认收起。
  const groupHelpVerdict = judgeGroupHelp(helpReading,
    [{ key: 'commands', expanded: true }, { key: 'agentContent', expanded: false }]);
  check('⑥-a2 组级帮助按钮：命令与等待组默认展开、内容组默认收起（与字段帮助分开判）',
    groupHelpVerdict.ok, groupHelpVerdict.detail);
  await screenshot(page, join(SHOTS, 'r24-04-plugin-page-config.png'));

  /** 把目标字段写成 `value`（`''` = 清空）；按 id 定位，不按标签文本、不按下标。 */
  const typeInto = (value) => evaluate(page, `(() => {
    const input = document.querySelector('#plugin-config-${FIELD}');
    if (input === null) return 'no-input';
    const proto = input.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return 'typed';
  })()`);
  /**
   * 读目标字段的两段读数与保存按钮态。
   * 两段 = 常驻说明行 `<p>` 里的两个 span（生效段 `.ats-sec-effective` / 输入段
   * `.ats-sec-input`——值只写秒文本，空草稿占位 `—`；非法草稿时说明行与两段
   * 保留，另加非法原因行，且 `aria-describedby` 首指原因行 id——非法态采样
   * 说明行应取 described 列表里的 `-message` id，本探针未走非法路径）。
   */
  const readBack = () => evaluate(page, `(() => {
    const ctl = document.querySelector('#plugin-config-${FIELD}');
    if (ctl === null) return { controlValue: '', effective: '', input: '', saving: true, enabled: false, failed: false };
    const described = ctl.getAttribute('aria-describedby') || '';
    const messageNode = described === '' ? null : document.getElementById(described);
    const eff = messageNode === null ? null : messageNode.querySelector('span.ats-sec-effective');
    const input = messageNode === null ? null : messageNode.querySelector('span.ats-sec-input');
    const save = [...document.querySelectorAll('[data-plugin-config] button')]
      .find((b) => /^(保存|Save)$/.test(b.textContent.trim()));
    return {
      controlValue: ctl.value,
      effective: eff === null ? '' : eff.textContent.trim(),
      input: input === null ? '' : input.textContent.trim(),
      saving: save !== undefined && /保存中|Saving/.test(save.textContent),
      enabled: save !== undefined && save.disabled !== true,
      failed: document.querySelector('[data-plugin-config] .failed') !== null
    };
  })()`);
  /** 点保存，并把动作结果返回（不忽略"没点到"——静默的 no-op 会让后面的判据看着像实现坏了）。 */
  const save = async () => clickBy(`[...document.querySelectorAll('[data-plugin-config] button')].find((b) => /^(保存|Save)$/.test(b.textContent.trim()))`, '保存');
  /**
   * 等页面给出结果：保存按钮从「保存中…」恢复**且**重新可点（成功不弹文案，
   * 等待态只能看按钮；上限 ~15 秒）。
   */
  const waitForOutcome = async () => {
    for (let i = 0; i < 15; i += 1) {
      const state = await readBack();
      if (!state.saving && state.enabled) return state;
      await sleep(1000);
    }
    return readBack();
  };

  // ⓪ 先把目标字段恢复到"无覆盖"状态：上一次中断可能把覆盖留在 profile patch 里，
  //    那样第 ④ 步的写入会与现状相同（差集为空 ⇒ 不发 op），判据就测不到任何东西。
  if (new RegExp(`${FIELD}:`).test(readFileSync(PATCH, 'utf8'))) {
    const cleared = await typeInto('');
    const resetClick = await save();
    const resetState = await waitForOutcome();
    check('⓪ 起始无覆盖（上次残留的覆盖已通过表单清掉）',
      cleared === 'typed' && resetClick === 'clicked' && resetState.controlValue === '500'
        && resetState.effective.endsWith(DEFAULT_SECONDS),
      `清空动作=${cleared} 保存动作=${resetClick} 页面=${JSON.stringify(resetState)}`);
    await sleep(1500);
  }
  /** 基线的两段读数（必须在清掉残留覆盖之后取，否则"读数跟着变"会比对一个过期的起点）。
   *  READOUT-01（需求 5.4）：无草稿时只显示生效段，输入段不出现。 */
  const baseline = await readBack();
  check('③b 起始读数 = 默认值的换算（清掉残留覆盖之后；无草稿故无输入段）',
    baseline.effective.endsWith(DEFAULT_SECONDS) && baseline.input === '',
    `生效段=${JSON.stringify(baseline.effective)} 输入段=${JSON.stringify(baseline.input)}`);

  // ④-0 输入读数实时（核心是**不保存**）：键入 4 → 亚 10 ms；键入 4321 → 新值换算。
  //  亚 10 ms 文案：en 档 "Less than 0.01 s"，zh 档 "< 0.01 s"。
  const sub10Pattern = /(Less than 0\.01 s|< 0\.01 s)$/;
  const typedSub10 = await typeInto('4');
  await sleep(400);
  const sub10 = await readBack();
  check('④-0a 键入 4（未保存）：输入段当场给亚 10 ms 读数（不得 0 s），生效段不动',
    typedSub10 === 'typed' && sub10Pattern.test(sub10.input) && !/0 s$/.test(sub10.input)
      && sub10.effective.endsWith(DEFAULT_SECONDS),
    `动作=${typedSub10} 输入段=${JSON.stringify(sub10.input)}`);
  const typedLive = await typeInto(NEW_VALUE);
  await sleep(400);
  const liveRead = await readBack();
  check('④-0b 键入 4321（仍未保存）：输入段 = 新值换算（读数接的是草稿，不是生效值）',
    typedLive === 'typed' && liveRead.input.endsWith(NEW_SECONDS)
      && liveRead.effective.endsWith(DEFAULT_SECONDS),
    `输入段=${JSON.stringify(liveRead.input)}`);
  // 截图前把目标字段滚进视口——fullPage 截图不总可靠（目标字段可能在视口外），
  // 视觉证据必须真的包含被断言的字段。
  await evaluate(page, `document.getElementById('plugin-config-${FIELD}')?.scrollIntoView({ block: 'center' }), true`);
  await sleep(300);
  await screenshot(page, join(SHOTS, 'r24-05-plugin-page-typed.png'));

  // ④ 改值 → 保存 → 落盘 + 字段回生效值 + 生效段跟着变
  const saveAction = await save();
  check('④b-0 保存按钮可点（动作结果必须检查）', saveAction === 'clicked', `动作=${saveAction}`);
  const afterSave = await waitForOutcome();
  const roundTrip = judgeRoundTrip(afterSave.controlValue, afterSave.failed, readFileSync(PATCH, 'utf8'), FIELD, NEW_VALUE);
  check('④b 保存后：字段回到生效值、无页脚失败文案、profile patch 出现该覆盖', roundTrip.ok, roundTrip.detail);
  const effLabel = labelOf(baseline.effective);
  // 保存结算后草稿清空：输入段随之消失（READOUT-01，需求 5.4；页面装置 S12 同口径）。
  const followed = judgeReadoutFollows(baseline, afterSave, {
    effective: `${effLabel}${NEW_SECONDS}`,
    input: ''
  });
  check('④c 保存后生效段跟着变成新值换算、输入段随草稿清空消失（证明卡片订阅了控制器）',
    followed.ok, followed.detail);
  await evaluate(page, `document.getElementById('plugin-config-${FIELD}')?.scrollIntoView({ block: 'center' }), true`);
  await sleep(300);
  await screenshot(page, join(SHOTS, 'r24-06-plugin-page-saved.png'));

  // ⑤ 复原：清空该字段再保存（清空输入段先换成 — 占位——不给秒数）
  const cleared = await typeInto('');
  await sleep(400);
  const emptied = await readBack();
  check('⑤-0 清空（未保存）：输入段换成 — 占位（不给秒数、不留残段），生效段不动',
    cleared === 'typed' && emptied.input.endsWith('—')
      && !(/[\d.]+ s$/.test(emptied.input) || /< 0\.01 s$/.test(emptied.input))
      && emptied.effective.endsWith(NEW_SECONDS),
    `输入段=${JSON.stringify(emptied.input)}`);
  const restoreAction = await save();
  const afterRestore = await waitForOutcome();
  const hitFinal = new RegExp(`${FIELD}:\\s*${NEW_VALUE}`).test(readFileSync(PATCH, 'utf8'));
  const restored = judgeReadoutFollows(afterSave, afterRestore, {
    effective: `${effLabel}${DEFAULT_SECONDS}`,
    input: ''
  });
  check('⑤ 复原后落盘覆盖消失、字段回到默认值、生效段回到默认换算、输入段消失',
    restoreAction === 'clicked' && !hitFinal && restored.ok && afterRestore.controlValue === '500',
    `动作=${restoreAction}；复原后仍命中=${String(hitFinal)}；${restored.detail}`);
  await evaluate(page, `document.getElementById('plugin-config-${FIELD}')?.scrollIntoView({ block: 'center' }), true`);
  await sleep(300);
  await screenshot(page, join(SHOTS, 'r24-07-plugin-page-restored.png'));

  // —— ⑥-b 字段帮助·交互判据：开合 + aria + 无副作用（复原之后做——帮助开合不得
  //    弄脏表单，此拍表单必须干净；保存按钮启用状态前后对照）——
  const helpInteraction = await evaluate(page, `(() => {
    const HELP_KEY = 'defaultYieldMs';
    const button = document.querySelector('[aria-controls="plugin-config-' + HELP_KEY + '-help"]');
    const ctl = document.getElementById('plugin-config-' + HELP_KEY);
    const saveBtn = [...document.querySelectorAll('[data-plugin-config] button')]
      .find((b) => b.disabled !== undefined && /保存|Save/.test(b.textContent || ''));
    const saveDisabledBefore = saveBtn === undefined ? null : saveBtn.disabled === true;
    if (button === null) return { error: 'no-button' };
    button.click();
    return { saveDisabledBefore, clicked: true };
  })()`);
  await sleep(300);
  const opened = await evaluate(page, `(() => {
    const region = document.getElementById('plugin-config-defaultYieldMs-help');
    const button = document.querySelector('[aria-controls="plugin-config-defaultYieldMs-help"]');
    const ctl = document.getElementById('plugin-config-defaultYieldMs');
    const paragraphs = region === null ? 0 : region.querySelectorAll('p').length;
    return {
      open: {
        present: region !== null,
        role: region === null ? '' : (region.getAttribute('role') || ''),
        paragraphs,
        firstParagraph: region === null ? '' : (region.querySelector('p')?.textContent || ''),
        expanded: button === null ? false : button.getAttribute('aria-expanded') === 'true',
        describedby: ctl === null ? '' : (ctl.getAttribute('aria-describedby') || '')
      }
    };
  })()`);
  await evaluate(page, `document.getElementById('plugin-config-defaultYieldMs-help')?.scrollIntoView({ block: 'center' }), true`);
  await sleep(300);
  await screenshot(page, join(SHOTS, 'r24-08-help-open.png'));
  const closed = await evaluate(page, `(() => {
    document.querySelector('[aria-controls="plugin-config-defaultYieldMs-help"]').click();
    return true;
  })()`);
  await sleep(300);
  const closedReading = await evaluate(page, `(() => {
    const region = document.getElementById('plugin-config-defaultYieldMs-help');
    const button = document.querySelector('[aria-controls="plugin-config-defaultYieldMs-help"]');
    const saveBtn = [...document.querySelectorAll('[data-plugin-config] button')]
      .find((b) => b.disabled !== undefined && /保存|Save/.test(b.textContent || ''));
    return {
      closed: { present: region !== null, expanded: button === null ? true : button.getAttribute('aria-expanded') === 'true' },
      saveDisabledAfter: saveBtn === undefined ? null : saveBtn.disabled === true
    };
  })()`);
  const interactionVerdict = judgeHelpInteraction({
    open: opened.open,
    closed: closedReading.closed,
    saveDisabledBefore: helpInteraction.saveDisabledBefore,
    saveDisabledAfter: closedReading.saveDisabledAfter
  });
  check('⑥-b 帮助开合：展开区分段渲染+首段非空且不含配置键行、aria-expanded/describedby 并入、保存启用状态不变、再点收起',
    helpInteraction.clicked === true && closed === true && interactionVerdict.ok,
    interactionVerdict.detail);

  // ⑥-c 组帮助专项（设计 S06b·需求 5.5）：命令与等待组组帮助默认展开；点问号收起后
  // 帮助区消失、同组无第二份同文说明，组标题开合与草稿/保存状态不变，再点恢复。
  // 判据本体在 `judgeGroupHelpInteraction`（纯函数）。读数口径：
  // - `regionPresent` = 帮助区 `#ats-group-commands-help` 在不在（**开合看它**）；
  // - `buttonPresent` = 问号按钮在不在（收起后按钮当然还在，不能当开合读数）；
  // - 找不到保存按钮或目标输入框时写哨兵 `'missing'`/`null`，判据据此判失败，
  //   不把「没读到」放行成「前后一致」；
  // - `duplicateText` = 收起后该组卡片里是否还能看到收起前帮助区的整段正文
  //   （常驻说明残留的实证；不再只数已退役的 `.ats-group-subtitle`）。
  const groupHelpReadingOf = `(() => {
    const btn = document.querySelector('[aria-controls="ats-group-commands-help"]');
    const head = document.querySelector('[aria-controls="ats-group-commands"]');
    const region = document.getElementById('ats-group-commands-help');
    const card = head === null ? null : head.closest('.ats-group');
    const saveBtn = [...document.querySelectorAll('[data-plugin-config] button')]
      .find((b) => b.disabled !== undefined && /保存|Save/.test(b.textContent || ''));
    const input = document.getElementById('plugin-config-defaultYieldMs');
    return {
      buttonPresent: btn !== null,
      expanded: btn === null ? false : btn.getAttribute('aria-expanded') === 'true',
      regionPresent: region !== null,
      paragraphs: region === null ? 0 : region.querySelectorAll('p').length,
      firstParagraph: region === null ? '' : (region.querySelector('p')?.textContent || ''),
      regionText: region === null ? '' : region.textContent.trim(),
      groupExpanded: head === null ? null : head.getAttribute('aria-expanded') === 'true',
      saveDisabled: saveBtn === undefined ? 'missing' : saveBtn.disabled === true,
      draftValue: input === null ? null : input.value,
      notes: document.querySelectorAll('[data-plugin-config] .ats-group-note.ats-group-subtitle').length,
      cardText: card === null ? '' : card.textContent
    };
  })()`;
  const groupHelpBefore = await evaluate(page, groupHelpReadingOf);
  const groupHelpClosedClick = await evaluate(page, `(() => {
    const btn = document.querySelector('[aria-controls="ats-group-commands-help"]');
    if (btn === null) return false;
    btn.click();
    return true;
  })()`);
  await sleep(300);
  const groupHelpAfterClose = await evaluate(page, groupHelpReadingOf);
  const groupHelpReopenClick = await evaluate(page, `(() => {
    const btn = document.querySelector('[aria-controls="ats-group-commands-help"]');
    if (btn === null) return false;
    btn.click();
    return true;
  })()`);
  await sleep(300);
  const groupHelpAfterReopen = await evaluate(page, groupHelpReadingOf);
  const groupInteractionVerdict = judgeGroupHelpInteraction({
    open: {
      present: groupHelpBefore.regionPresent === true,
      expanded: groupHelpBefore.expanded === true,
      paragraphs: groupHelpBefore.paragraphs,
      firstParagraph: groupHelpBefore.firstParagraph
    },
    // 收起判据读**帮助区**（region）不在场——问号按钮本身仍在，不能当收起读数。
    closed: {
      present: groupHelpAfterClose.regionPresent === true,
      expanded: groupHelpAfterClose.expanded === true,
      buttonPresent: groupHelpAfterClose.buttonPresent === true
    },
    reopened: { present: groupHelpAfterReopen.regionPresent === true },
    groupExpandedBefore: groupHelpBefore.groupExpanded,
    groupExpandedAfter: groupHelpAfterClose.groupExpanded,
    notesAfterClose: groupHelpAfterClose.notes,
    duplicateTextAfterClose: groupHelpBefore.regionText !== ''
      && String(groupHelpAfterClose.cardText).includes(groupHelpBefore.regionText),
    saveDisabledBefore: groupHelpBefore.saveDisabled,
    saveDisabledAfter: groupHelpAfterClose.saveDisabled,
    draftBefore: groupHelpBefore.draftValue,
    draftAfter: groupHelpAfterClose.draftValue
  });
  check('⑥-c 组帮助专项：默认展开、问号收起后无同组第二份说明、组标题开合与草稿/保存不变、再点恢复',
    groupHelpClosedClick === true && groupHelpReopenClick === true && groupInteractionVerdict.ok,
    groupInteractionVerdict.detail);

  failed = results.filter((r) => !r.ok).length;
  console.log(`\n总判定：${String(results.length - failed)}/${String(results.length)} 通过`);
  mkdirSync(LOGS, { recursive: true });
  writeFileSync(join(LOGS, 'r24-dom.json'),
    JSON.stringify({ at: new Date().toISOString(), base: BASE, field: FIELD, value: NEW_VALUE, reading, helpReading, helpInteraction, opened, closedReading, groupHelpBefore, groupHelpAfterClose, groupHelpAfterReopen, baseline, sub10, liveRead, afterSave, emptied, afterRestore, results }, null, 2), 'utf8');
} catch (error) {
  console.log('PROBE-ERROR', error instanceof Error ? error.message : String(error));
} finally {
  if (page !== undefined) await page.close?.();
  await close();
}
process.exitCode = failed === 0 ? 0 : 1;
