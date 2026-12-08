/**
 * 视觉探针：**本包设置表单的形态回归**（设计 §5.3 浏览器入口）。
 *
 * ## 判据分三层
 *
 * 1. **控件度量对照官方声明值参考表**（可失败、可复现）：本卡值字段/枚举控件本体
 *    是自绘原生 input/select（client.js 统一字段壳）；官方件在场＝`SettingsForm`
 *    框架、`SettingsFormModel`＋spec 与图标——布尔控件本体自绘（UI-SETTINGS-AX：
 *    官方 `P.Switch` 收不了 id/aria 关联；自绘开关度量照官方 primitives 药丸＋
 *    滑块）。官方 `SettingsValueField` 未用于值字段（枚举/布尔官方没有字段壳，
 *    其 help 图标硬编码带圈 i、不可配置）。度量逐项对照官方 `fields.module.css`
 *    的声明值常量（34/12/13/12/.5px，写死参考表）；颜色断言走主题变量解析，
 *    不写死档位。**不做官方设置页运行时并排取样**：官方设置对话框控件是另一
 *    组件族（灰底药丸 36px），拿它并排只会制造假红——官方同族证据见第 ② 段
 *    的主题令牌实证。
 * 2. **结构判据**（设计 §5.3 的真机环境）：有字段级问号帮助的字段（`lib/config.js`
 *    的 `FIELD_HELP_KEYS` 现读，**15 行**；22 个可编辑字段中 4 个等待范围字段由
 *    命令与等待组组级帮助承载、Token 两字段与目标继续字段不设字段级帮助）各 =
 *    label 行（for 绑定）+ 整行控件 + 说明行（aria-describedby 指向）；
 *    相邻**帮助锚行**之间 0.5px 分隔线（读计算样式；无字段帮助的行不进入锚集，
 *    分隔线判据只覆盖锚行相邻对）；页脚只有「保存」一个动作按钮；字段区合法的
 *    其余按钮只有枚举的「恢复默认」与绑定块的「刷新」（error 态另有「重试」）。
 * 3. **截图**（给人看 + 给有视觉功能的子代理审）：每主题两张视口图——顶部一张＋
 *    内层容器滚到底一张（卡片在内层滚动容器里，`captureBeyondViewport` 对"只有
 *    内层容器滚"的页面无效，页脚与末尾字段必须真滚到位再拍）＋浅色枚举展开图
 *    一张。截图前先以设置区底色实证主题已生效。
 *    断言接不了"看起来搭不搭"，那一层交给看图的人。
 *    运行前提：`danger-full-access` 或非受限环境（受限令牌下浏览器必早夭，见
 *    `cdp.mjs` 头注）。
 *
 * ## 为什么必须真的开浏览器
 *
 * 颜色取值若写死成浅色主题，深色下就是一块白底黑框——而单测与真机功能验收照样
 * 全绿：那些判据验的是"保存有没有生效"，没有一条看颜色。
 *
 * 证据：判据读数与截图随脚本落盘到本机证据目录（logs/card-visual.json、shots/card-*.png）。
 * 用法：node verify/_visual/probe-card-visual.mjs（验证实例）
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { launch, openPage, evaluate, findBrowser, waitFor, screenshot } from './cdp.mjs';
import { FIELD_HELP_KEYS, MS_FIELD_KEYS } from '../../lib/config.js';
import { instanceCredentials, loadLocalPlaneOrSkip, tokenEntryUrl } from '../../tools/_local-config.mjs';

const localConfig = await loadLocalPlaneOrSkip('verify/_visual/probe-card-visual.mjs');
const { base: BASE, token } = instanceCredentials(localConfig);
const SHOTS = join(localConfig.evidenceDir, 'shots');
const LOGS = join(localConfig.evidenceDir, 'logs');
// **字段帮助锚集**：`lib/config.js` 的 `FIELD_HELP_KEYS`（15 个有字段级问号帮助的
// 字段）是行身份判据的单一来源；组级帮助按钮不属于字段帮助（按 aria-controls
// 前缀过滤）。判据少看几个字段不会报错，只会安静地少测——T18h 用渲染结果与
// 本清单双向锚定，漂移即红。
const EXPECTED_KEYS = [...FIELD_HELP_KEYS];

const results = [];
/**
 * 记一条判据。
 *
 * @param {string} name - 判据名。
 * @param {boolean} ok - 是否成立。
 * @param {string} [detail] - 读数。
 */
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? 'OK    ' : 'WRONG '} ${name}${detail === '' ? '' : `\n          ${detail}`}`);
}
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const url = tokenEntryUrl(BASE, token);

mkdirSync(SHOTS, { recursive: true });
const browser = findBrowser();
if (browser === undefined) {
  console.log('找不到 Edge/Chrome，视觉探针无法运行。');
  process.exit(2);
}
console.log(`浏览器：${browser}`);
const { port, close } = await launch(browser);
let page;
let failed = 0;
let log = {};

/** 单个控件/按钮的度量采集（只在页面里做查询，返回纯数据）。 */
const PICK = `(n) => {
  const s = getComputedStyle(n);
  const r = n.getBoundingClientRect();
  return {
    tag: n.tagName, background: s.backgroundColor, color: s.color,
    borderColor: s.borderTopColor, borderWidth: s.borderTopWidth, borderStyle: s.borderTopStyle,
    radius: s.borderTopLeftRadius, height: s.height, lineHeight: s.lineHeight,
    paddingLeft: s.paddingLeft, paddingRight: s.paddingRight, fontSize: s.fontSize,
    appearance: s.appearance, boxWidth: Math.round(r.width), boxHeight: Math.round(r.height)
  };
}`;

try {
  page = await openPage(port, url);
  await waitFor(page, 'document.readyState', (v) => v === 'complete', 30000);
  await waitFor(page, `document.querySelectorAll('[aria-label]').length`, (v) => v > 5, 30000);

  const clickBy = (selectorJs, label) => evaluate(page, `(() => {
    const target = ${selectorJs};
    if (target === undefined || target === null) return 'missing:' + ${JSON.stringify(label)};
    target.click();
    return 'clicked';
  })()`);

  console.log('· ① 本包插件页：读字段结构与度量');
  await clickBy(`[...document.querySelectorAll('button,[role=button],a')].find((n) => (n.getAttribute('aria-label') || '') === '插件')`, '插件');
  await sleep(2500);
  await clickBy(`[...document.querySelectorAll('*')].find((n) => (n.getAttribute('aria-label') || '') === '查看 dsh-async-tools')`, '查看 dsh-async-tools');
  await sleep(3000);

  // 本包表单的结构与度量（设计 §5.3 的真机环境：读 DOM 与计算样式，不读源码文本）。
  const ours = await evaluate(page, `(() => {
    const pick = ${PICK};
    const section = document.querySelector('[data-plugin-config]');
    if (section === null) return { found: false };
    // 只收控件本体（input/select），并排除绑定块复选框——复选框 id 形如
    // plugin-config-boundPresets-<预设id>，按 id 前缀选会误捞进控件读数
    // （说明行 p（*-message）同理不收）。
    const controls = [...section.querySelectorAll('input[id^="plugin-config-"]:not([type="checkbox"]), select[id^="plugin-config-"]')];
    // 字段行锚 = 帮助按钮（.ats-help-button）所在的 .ats-enum-field 容器——值字段、
    // 布尔字段（自绘开关，UI-SETTINGS-AX）与 boundPresets 绑定块中**有字段级帮助**
    // 的 15 行（22 个可编辑字段里 4 个等待范围字段由命令与等待组组级帮助承载、
    // Token 两字段与目标继续字段不设字段级帮助，这 7 行不进入锚集）。**组级帮助按钮**
    // （命令与等待组、内容组，aria-controls=ats-group-*-help）不在字段行内，按前缀
    // 排除，否则 null 行会连带弄错分隔线数量（评审 022-settings 必修②）。
    // 布尔字段判定 = 行内有 button[role="switch"]（与 probe-r24 的口径一致）。
    const allHelpButtons = [...section.querySelectorAll('.ats-help-button')];
    const helpButtons = allHelpButtons.filter((b) => (b.getAttribute('aria-controls') || '').startsWith('plugin-config-'));
    const groupHelpButtons = allHelpButtons.filter((b) => (b.getAttribute('aria-controls') || '').startsWith('ats-group-'));
    const keyOfHelp = (n) => (n.getAttribute('aria-controls') || '').replace('plugin-config-', '').replace(/-help$/, '');
    const fieldRows = helpButtons.map((hb) => hb.closest('.ats-enum-field'));
    const booleanRows = fieldRows.filter((row) => row !== null && row.querySelector('button[role="switch"]') !== null);
    const booleanKeys = booleanRows.map((row) => keyOfHelp(row.querySelector('.ats-help-button')));
    const messageOf = (ctl) => {
      const described = ctl.getAttribute('aria-describedby') || '';
      const node = described === '' ? null : document.getElementById(described);
      return { id: described, present: node !== null, text: node === null ? '' : node.textContent.trim() };
    };
    // 分隔线 = 字段行容器自身的上边框（官方 .field:not(:first-child) 的形态）。
    const separators = fieldRows.slice(1).map((row) => (row === null ? '' : getComputedStyle(row).borderTopWidth));
    return {
      found: true,
      keys: helpButtons.map(keyOfHelp),
      // 组级帮助按钮只作日志读数（字段身份与分隔线判据只看 plugin-config- 前缀）。
      groupHelp: groupHelpButtons.map((b) => ({
        controls: b.getAttribute('aria-controls') || '',
        expanded: b.getAttribute('aria-expanded') === 'true'
      })),
      labelFor: [...section.querySelectorAll('label[for^="plugin-config-"]')].map((n) => n.getAttribute('for')),
      // 布尔字段的可见标签是 .ats-enum-label 文本（自绘开关自带 id，label[for]
      // 绑定成立；这里证明可见标签文本在场，绑定形态由 AX/结构判据承担）。
      booleanLabels: booleanRows.map((row) => (row.querySelector('.ats-enum-label')?.textContent ?? '').trim()),
      booleanKeys,
      // 布尔行的说明行按 id 全局在场核对（自绘开关已接 aria-describedby，与值字段
      // 同一条通道；此处保留 id 在场核对作为独立冗余判据）。
      booleanMessages: booleanKeys.map((key) => key !== '' && document.getElementById('plugin-config-' + key + '-message') !== null),
      // 绑定块（boundPresets）专项：说明行 -message 段与恒在的「刷新」按钮在场
      //（error 态另渲染「重试」，合法性由判据 5 的允许清单覆盖）。
      bindingMessage: document.getElementById('plugin-config-boundPresets-message') !== null,
      bindingRefresh: [...section.querySelectorAll('button')].some((b) => /^(刷新|Refresh)$/.test(b.textContent.trim())),
      messages: controls.map(messageOf),
      readoutSpans: section.querySelectorAll('span.ats-sec-effective').length,
      valueInputs: controls.filter((n) => n.tagName === 'INPUT').map(pick),
      enumSelects: controls.filter((n) => n.tagName === 'SELECT').map(pick),
      separators,
      saveButtons: [...section.querySelectorAll('button')]
        .filter((b) => /^(保存|Save)$/.test(b.textContent.trim())).map(pick),
      otherButtons: [...section.querySelectorAll('button')]
        .filter((b) => !/^(保存|Save)$/.test(b.textContent.trim()))
        .map((b) => b.textContent.trim()).slice(0, 12),
      themeVars: (() => {
        const s = getComputedStyle(document.body);
        return {
          bgLayer3: s.getPropertyValue('--dsw-alias-bg-layer-3').trim(),
          labelPrimary: s.getPropertyValue('--dsw-alias-label-primary').trim()
        };
      })()
    };
  })()`);

  if (ours.found !== true) {
    check('能定位到本包设置区（[data-plugin-config]）', false, '插件页上没有设置区');
  } else {
    check('能定位到本包设置区（[data-plugin-config]）', true, `字段 ${String(ours.keys.length)} 个`);
    // 结构判据：身份、label 绑定、说明行、分隔线。
    // 身份按**集合**比（不比 DOM 顺序——六组键的拼装顺序与渲染顺序本就不必一致）。
    check(`判据1：${String(EXPECTED_KEYS.length)} 个字段行的帮助锚身份与代码逐项一致（集合等价）`,
      ours.keys.length === EXPECTED_KEYS.length
        && JSON.stringify([...new Set(ours.keys)].sort()) === JSON.stringify([...EXPECTED_KEYS].sort()),
      ours.keys.join(','));
    // label 通道按集合过滤比：label[for^] 前缀选会连绑定块的预设条目 label
    //（plugin-config-boundPresets-<预设id>）一起捞进来——过滤到期望键集后，
    // 非布尔字段（值控件 15＋绑定块 1）必须各有 label[for]，布尔字段走可见标签文本。
    const labelKeys = [...new Set(ours.labelFor.map((f) => f.slice('plugin-config-'.length)))]
      .filter((k) => EXPECTED_KEYS.includes(k));
    const expectedLabelKeys = EXPECTED_KEYS.filter((k) => !ours.booleanKeys.includes(k));
    check('判据1：非布尔字段有 label[for] 绑定、布尔字段有可见标签文本',
      JSON.stringify(labelKeys.sort()) === JSON.stringify([...expectedLabelKeys].sort())
        && ours.booleanLabels.every((t) => t !== ''),
      `label 字段 ${String(labelKeys.length)}/${String(expectedLabelKeys.length)}（label[for] 原始 ${String(ours.labelFor.length)} 个，多出的是预设条目）；布尔标签 ${String(ours.booleanLabels.filter((t) => t !== '').length)}/${String(ours.booleanLabels.length)}`);
    check('判据2：每个字段有说明行（值字段 aria-describedby 指向在场；布尔行内 -message 段在场；绑定块 -message 段在场）',
      ours.messages.every((m) => m.present && m.id !== '') && ours.booleanMessages.every(Boolean) && ours.bindingMessage === true,
      `说明行 ${String(ours.messages.filter((m) => m.present).length + ours.booleanMessages.filter(Boolean).length + (ours.bindingMessage === true ? 1 : 0))}/${String(EXPECTED_KEYS.length)}`);
    check('判据2：相邻字段之间有分隔线（官方 0.5px；本机 DPR 下计算样式取整为 1px）',
      ours.separators.length === EXPECTED_KEYS.length - 1
        && ours.separators.every((w) => { const v = Number.parseFloat(w); return v > 0 && v <= 1; }),
      `实得 ${ours.separators.length} 条：${ours.separators.join(', ')}`);
    check(`判据10：读数长在 ${String(MS_FIELD_KEYS.length)} 个毫秒字段的说明行里（换行 + 两段 span，值只写秒文本）`,
      ours.readoutSpans === MS_FIELD_KEYS.length,
      `生效段 span=${String(ours.readoutSpans)} 期望=${String(MS_FIELD_KEYS.length)}`);
    check('判据5：页脚只有「保存」一个动作按钮；字段区其余按钮仅枚举「恢复默认」与绑定块「刷新／重试」',
      ours.saveButtons.length === 1 && ours.bindingRefresh === true
        && ours.otherButtons.every((t) => t === '' || /恢复默认|Reset|刷新|Refresh|重试|Retry/.test(t)),
      `save=${String(ours.saveButtons.length)} 绑定块刷新=${String(ours.bindingRefresh)} 其他=${ours.otherButtons.join('|')}`);

    // 度量参考表（官方 fields.module.css 的声明值；颜色走主题变量解析）。
    // 值字段圆角 = --dsw-radius-md（12px，fields.module.css .input 用它）；
    // --dsw-radius-sm（8px）用在帮助按钮上——两个变量名近邻，断言时勿混。
    const firstInput = ours.valueInputs[0];
    const REF = [
      ['值字段高度', firstInput.height, (v) => Math.abs(Number.parseFloat(v) - 34) <= 2, '34px'],
      ['值字段圆角', firstInput.radius, (v) => Math.abs(Number.parseFloat(v) - 12) <= 1, '12px（--dsw-radius-md）'],
      ['值字段字号', firstInput.fontSize, (v) => v === '13px', '13px'],
      ['值字段左内边距', firstInput.paddingLeft, (v) => Math.abs(Number.parseFloat(v) - 12) <= 1, '0 12px'],
      ['值字段边框宽', firstInput.borderWidth, (v) => Number.parseFloat(v) <= 1, '.5px'],
      ['值字段边框样式', firstInput.borderStyle, (v) => v === 'solid', 'solid']
    ];
    for (const [label, actual, ok, expected] of REF) {
      check(`${label} 与官方字段声明一致（${expected}）`, ok(actual), `实得 ${String(actual)}`);
    }
    check('主题变量确实存在（说明页面用了宿主那套主题变量）',
      ours.themeVars.bgLayer3 !== '' && ours.themeVars.labelPrimary !== '',
      `bg-layer-3=${ours.themeVars.bgLayer3}`);
    // 枚举 select：唯一允许的形态偏离——但度量仍照官方 input + 官方下拉成例。
    const sel = ours.enumSelects[0];
    check('枚举 select 度量照官方（34px 高 / 12px 圆角 / appearance:none / 右侧留白 ≥ 28px；枚举字段现为三个：uiLang、agentLang、askUiSeat）',
      ours.enumSelects.length === 3
        && Math.abs(Number.parseFloat(sel.height) - 34) <= 2
        && Math.abs(Number.parseFloat(sel.radius) - 12) <= 1
        && sel.appearance === 'none'
        && Number.parseFloat(sel.paddingRight) >= 28,
      `select×${String(ours.enumSelects.length)} 高=${sel.height} 圆角=${sel.radius} appearance=${sel.appearance} pr=${sel.paddingRight}`);
    check('枚举 select 底色/文字色与主题变量解析一致（不是写死的颜色）',
      sel.background !== '' && sel.color === firstInput.color,
      `底色=${sel.background} 文字=${sel.color}（值字段文字 ${firstInput.color}）`);
  }

  console.log('· ② 官方形态对照：宿主主题 token 现读（fields.module.css 声明值的运行时对应物）');
  // 不再点开「设置」对话框取样：对话框控件是另一组件族（灰底药丸 36px），不是
  // fields.module.css 的白底描边输入件——拿它并排只会制造假红。官方同族证据 =
  // 本卡输入件的圆角与宿主 --dsw-radius-md 运行时解析值一致（.input 消费该 token）。
  const official = await evaluate(page, `(() => {
    const s = getComputedStyle(document.body);
    const input = document.querySelector('[data-plugin-config] input[id^="plugin-config-"]:not([type="checkbox"])');
    return {
      radiusMd: s.getPropertyValue('--dsw-radius-md').trim(),
      radiusSm: s.getPropertyValue('--dsw-radius-sm').trim(),
      inputRadius: input === null ? '' : getComputedStyle(input).borderTopLeftRadius
    };
  })()`);
  check('官方同族实证：本卡输入件圆角 = 宿主 --dsw-radius-md（fields.module.css .input 的圆角源）',
    Math.abs(Number.parseFloat(official.radiusMd) - Number.parseFloat(official.inputRadius)) <= 1,
    `token=${official.radiusMd} 本卡=${official.inputRadius}（--dsw-radius-sm=${official.radiusSm} 用于帮助按钮）`);
  log = { ours: { keys: ours.keys, separators: ours.separators, saveButtons: ours.saveButtons.length }, official: { radiusMd: official.radiusMd }, results };

  console.log('· ③ 本包插件页，两主题截图（每主题一张整页图；浅色另拍一张枚举展开）');
  for (const scheme of ['dark', 'light']) {
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: scheme }]
    });
    // 宿主深色选择器是 body[data-ds-dark-theme]（boot CSS 与主题包样式表实读）：
    // 必须设在 body 上，设在 documentElement 不生效——否则「深色截图」实为浅色
    // 渲染，两主题的对照没有意义。
    await evaluate(page, scheme === 'dark'
      ? 'document.body.setAttribute("data-ds-dark-theme", ""), true'
      : 'document.body.removeAttribute("data-ds-dark-theme"), true');
    await sleep(1500);

    // 主题**已生效**的实证（两档都验，防「名为深色实为浅色」的无效证据）：
    // 设置区向上找第一层有底色的祖先，深色须 <90、浅色须 >180。
    const sectionBg = await evaluate(page, `(() => {
      const section = document.querySelector('[data-plugin-config]');
      let node = section;
      while (node !== null) {
        const bg = getComputedStyle(node).backgroundColor;
        if (bg !== '' && bg !== 'rgba(0, 0, 0, 0)') return bg;
        node = node.parentElement;
      }
      return '';
    })()`);
    const parts = (/^rgba?\((\d+), (\d+), (\d+)/.exec(sectionBg) ?? []).slice(1).map(Number);
    const applied = parts.length === 3
      && (scheme === 'dark' ? parts[0] < 90 && parts[1] < 90 && parts[2] < 90
        : parts[0] > 180 && parts[1] > 180 && parts[2] > 180);
    check(`${scheme} 主题真的切过去了（设置区底色 ${scheme === 'dark' ? '变深' : '为浅'}）`,
      applied, `${scheme} 下实得 ${sectionBg}`);

    // 控件底色跟主题走的实证：直接读本卡字段在当前主题下的计算值。
    const bg = await evaluate(page, `(() => {
      const ctl = document.querySelector('[data-plugin-config] input[id^="plugin-config-"]:not([type="checkbox"]), [data-plugin-config] select[id^="plugin-config-"]');
      return ctl === null ? '' : getComputedStyle(ctl).backgroundColor;
    })()`);
    console.log(`  ${scheme} 主题下字段底色：${bg}`);
    check(`${scheme} 主题下字段在场且能读到底色`, /^rgba?\(/.test(bg), bg);

    const shot = await screenshot(page, join(SHOTS, `card-${scheme}-top.png`),
      { width: 1500, height: 1000, fullPage: true });
    console.log(`  截图 ${scheme}-top：${String(shot.bytes)} B`);
    // 内层滚动容器滚到底再拍一张：页脚「保存」与末尾的 boundPresets 绑定块
    // 只在这张里入镜——fullPage 截图对"内层容器滚"的页面截不到视口外内容。
    await evaluate(page, `(() => {
      const scrollers = [...document.querySelectorAll('*')].filter((n) => {
        const s = getComputedStyle(n);
        return /auto|scroll/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 8;
      });
      for (const n of scrollers) n.scrollTop = n.scrollHeight;
      return scrollers.length;
    })()`);
    await sleep(700);
    const shotBottom = await screenshot(page, join(SHOTS, `card-${scheme}-bottom.png`),
      { width: 1500, height: 1000, fullPage: false });
    console.log(`  截图 ${scheme}-bottom：${String(shotBottom.bytes)} B`);

    // 整页图的可判性：导航上下文 + 末字段标签 + 保存按钮都在 innerText 里。
    // 页面形态（0.2.1-rc.2 插件详情页，2026-11-06 视觉判读核实）：无「插件配置/
    // 插件列表」页签——导航是顶部返回链接「‹ 插件」＋插件标题行（含包名与版本）。
    // 末字段是 boundPresets 绑定块，标签必须抄**真实标签全文**（「适用预设」；
    // 拿键名缩写当断言子串会恒假红）。
    const view = await evaluate(page, `(() => {
      const text = document.body.innerText;
      return {
        hasNav: text.includes('插件') && text.includes('dsh-async-tools'),
        hasLastField: text.includes('适用预设') || text.includes('Applicable presets'),
        hasSave: text.includes('保存') || text.includes('Save')
      };
    })()`);
    check(`${scheme} 视图可判（导航=${String(view.hasNav)} 末字段=${String(view.hasLastField)} 保存=${String(view.hasSave)}）`,
      view.hasNav && view.hasLastField && view.hasSave, JSON.stringify(view));
  }
  // 枚举展开态（浅色）：点开一个 select 截图后收起。原生下拉若不被 CDP 截图
  // 捕获（OS 合成层），此图只证控件本体形态——判读时按图上实见下结论。
  await evaluate(page, `(() => {
    const s = document.querySelector('[data-plugin-config] select[id^="plugin-config-"]');
    if (s !== null) { s.focus(); s.click(); }
    return s !== null;
  })()`);
  await sleep(700);
  await screenshot(page, join(SHOTS, 'card-light-enum-open.png'), { width: 1500, height: 1000, fullPage: false });
  await evaluate(page, `(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const s = document.querySelector('[data-plugin-config] select[id^="plugin-config-"]');
    if (s !== null) s.blur();
    return true;
  })()`);

  failed = results.filter((r) => !r.ok).length;
  mkdirSync(LOGS, { recursive: true });
  writeFileSync(join(LOGS, 'card-visual.json'),
    JSON.stringify({ at: new Date().toISOString(), base: BASE, ...log, results }, null, 2), 'utf8');
} catch (error) {
  console.log('PROBE-ERROR', error instanceof Error ? error.message : String(error));
} finally {
  try { page?.close(); } catch { /* 忽略 */ }
  await close();
}

console.log('');
console.log(`${String(results.length - failed)}/${String(results.length)} 条成立。`);
console.log(`截图目录：${SHOTS}`);
process.exitCode = failed === 0 ? 0 : 1;
