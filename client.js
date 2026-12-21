window.__ModuleLoader__.load({ id: "dsh-async-tools", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
"use strict";
// 异步工具的设置卡片与待答面板（浏览器半边，设计 §5.1/§5.3/§4.3；表单本体用
// 官方共享控件）。
//
// ## 形态要点（设计 §5.1/§5.3，需求 §5.4）
//
// - 注册进插件管理页的 **`plugins.bundle.config`** keyed 槽，槽键 = **包名**
//   = `dsh-async-tools`；宿主把它渲染在插件页的描述与组件行之间。
//   `view:"page"` 渲染表单本体；卡片壳（标题/图标/面包屑/折叠）由宿主画。
// - 表单**由官方控件组装**：`SettingsForm` 出框架（只读/不可用通告、
//   页脚唯一的保存按钮及其启用条件、卸载丢弃草稿），暂存/差集/保存全部由
//   `SettingsFormModel` 承担——本包不自绘草稿、差集与写后回读。primitives 在
//   冻结平台模块表里，直接 `require` 即可，`dsh.client.external` 一条都不用加。
// - 字段壳统一自绘（设计 §5.5）：普通字段共用 `FieldShell`，按八个渐进
//   披露组装配（`FIELD_GROUPS`——适用预设/待答问题/命令与等待/发送给 Agent
//   的内容/工作指引与工具/目标继续/高级设置/语言；四「—」共用组说明字段无
//   字段级 hint/help，共用说明由命令与等待组的组级帮助承载，设计 §5.5/§5.6）。
//   官方 `SettingsValueField` 有每字段 `help` prop（自定义可访问名＋任意 JSX
//   展开正文，官方子代理设置页在用），但帮助图标硬编码
//   `IconInfoOutlineRegular`（带圈 i、size 12），无图标／样式配置，改不成需求
//   5.6 的带圈问号；枚举／布尔字段官方没有字段壳，毫秒双段读数也放不进官方
//   单段纯文本 `hint`——值字段一并转入统一壳；块状字段不用壳——`boundPresets`
//   （预设功能绑定，需求 9.4）是 `PresetBindingBlock`，`guidanceAndTools`
//   （工作指引与工具，需求 5.7.13）是 `GuidanceToolsBlock`，各挂本组整块
//   渲染——两者走同一模型与保存链。
//   官方件继续在场：`SettingsForm`／`SettingsFormModel`／
//   `settingsNumberField`／`settingsTextField`（模型 spec）、
//   `P.Tag`／`P.IconQuestionOutlineRegular`（徽标与图标）。布尔开关自绘
//   （UI-SETTINGS-AX：官方 `P.Switch` 只收 checked/onChange/label/disabled/
//   title/className，摆不下 `id`／`aria-describedby`，做不了需求 §5.4 的
//   label `for`/控件 `id` 绑定与说明关联——见 §5.5 字段壳注）。
// - 卡片自取 `ctx.configForms.get(ENTRY)`，用宿主快照核实修订和可写性。
//   控件值和用户覆盖来自本包分层读取；卡片订阅两份快照与本页草稿。
// - 枚举字段（uiLang/agentLang）与布尔字段（silentFailureGuard/askTakeover/
//   workflowProgressLog/fullCommandEcho——防线总开关、提问接管与两个展示开
//   关）：语义注册进模型（`enumFieldSpec`/`flagFieldSpec` 形状同
//   `SettingsFieldSpec`），控件本体分别是原生 select 与**自绘** role="switch"
//   按钮，壳与帮助由 `FieldShell` 统一承担（设计 §5.5 的两条强制条目：无覆盖
//   时下拉显示**生效值**；label `for`/控件 `id` 绑定 + `aria-describedby`/
//   `aria-invalid` 对四形态**全部成立**——UI-SETTINGS-AX 修正：官方
//   `P.Switch` 收不了 id 与 aria 关联，布尔开关自绘：`id` 供壳上 label `for`
//   绑定，`aria-label`＝可见标签、`aria-describedby`＝说明/错误/帮助行、
//   `aria-invalid` 标非法；度量与 token 逐项照官方 primitives 药丸＋滑块，
//   焦点环同源、键盘激活走原生 button 的 Enter/Space）。
// - 帮助（需求 5.5/5.6）：每个字段标签旁带圈问号按钮（官方
//   `IconQuestionOutlineRegular`），点击在字段下方展开 `help.<键>` 正文、再点收起；
//   开合只存 `FieldShell` 局部 state，不碰草稿/保存/mutate；缺键回退＝按钮/说明行
//   退场（`resolveCopy`）。共用说明由组标题旁的帮助按钮展开。
// - 毫秒字段的秒数读数（需求 §5.4）长在说明行里，
//   **与字段说明换行**（行首不带点——设置页读数行统一形态）：说明行 =
//   字段说明 + 换行 + 「生效：T」+「 · 」+「待保存：T」。值**只写本地化秒文本**
//   （`20 s` / `0.5 s` / 亚 10 ms 的「小于 0.01 秒」/ 输入段的 `—`；整数秒无
//   小数、非整数最多两位）——毫秒原值输入框里本来就有；生效段恒显示（不可
//   核实时显示「未知」，不以 `—` 冒充），输入段未保存就随键入刷新，非数字/
//   非正数时输入段标非法类、由字段外壳另加非法原因行（`composeHint` 单点承
//   担读数与非法判定；常驻说明与两段读数保留——四「—」字段说明缺席时读数
//   行独立在场）。
// - 保存语义：一个「保存」按钮，`!dirty || invalid || saving` 时禁用，
//   保存带上编辑起点的宿主修订号与分层版本。失败或未确认时保留草稿；
//   只有确认成功或离开页面时才丢弃已暂存的操作。
//
// ## 形态约束
//
// - 本文件是 `window.__ModuleLoader__.load({ id, factory })` 的 **CJS 包裹**，顶层不得
//   出现 ESM 语法；UI 全部 `React.createElement`，无 JSX（浏览器侧没有转译器）。
// - 自有样式（统一字段壳、select/input 本体与帮助按钮）只引用 `--dsw-alias-*`
//   里**被定义**的名字（定义表 = theme 包运行时；`tools/check-alias-tokens.mjs`
//   守这条），错误色一律 `--dsw-alias-state-error-primary`。失败文案的颜色跟随
//   官方 `.failed`（它引用的 `label-error` 未定义、落继承色是官方现行行为，
//   本包不复制其颜色引用）。
var React = require("react");
var P = require("@deepseek-ai/dsh-client-ui-primitives");

/** 本插件的宿主行 id = 设置命名空间 = async-tools-host。若将来注册
 *  plugins.row.config，其键形 <包名>#<行 id> 的行 id 段须与此同串。 */
var ENTRY = "async-tools-host";
/** 包名（**平名**——客户端模块图只投递平名包）；槽键 = 包名。 */
var PACKAGE_NAME = "dsh-async-tools";
/** 词典命名空间（本插件自有）。 */
var NS = "settings.async-tools";

// 字段表：key 与宿主 Config 的 settings 子树字段一一对应（设计 §5.1：22 个
// 可编辑字段全在子树里——22 个字段（含新增的 askAutoExtendMs 与
// guidanceAndTools），由 createCardModel 将分层读取的字段
// 适配成官方模型的平铺寻址）；ms 字段的说明行带秒读数；四「—」共用组说明字段
// 的 hint/help 缺席由命令与等待组的组级帮助承载（见 FIELD_GROUPS）。
// 顺序 = `lib/config.js` 组的拼接（适用预设、待答问题、命令与等待、发送给
// Agent 的内容、工作指引与工具、目标继续、高级设置、语言；与 `lib/config.js`
// 的键组对账）。
// `toolName` 不在表里（它在根的非 volatile 固定路径，不可用户写——写会被宿主拒绝
// `Config field "toolName" is not volatile`，`dsh-settings/lib/index.js:507`），
// 这正是「volatile 子树才可编辑」语义的正确表达。
var FIELDS = [
  { key: "defaultYieldMs", label: "defaultYieldMs", ms: true },
  { key: "minYieldMs", label: "minYieldMs", ms: true },
  { key: "maxYieldMs", label: "maxYieldMs", ms: true },
  { key: "defaultWaitMs", label: "defaultWaitMs", ms: true },
  { key: "minWaitMs", label: "minWaitMs", ms: true },
  { key: "maxWaitMs", label: "maxWaitMs", ms: true },
  { key: "pollIntervalMs", label: "pollIntervalMs", ms: true },
  { key: "maxResultChars", label: "maxResultChars", ms: false },
  { key: "workflowProgressLog", label: "workflowProgressLog", ms: false, flag: true },
  { key: "fullCommandEcho", label: "fullCommandEcho", ms: false, flag: true },
  { key: "jobKind", label: "jobKind", ms: false },
  { key: "subagentProvider", label: "subagentProvider", ms: false },
  { key: "uiLang", label: "uiLang", ms: false, options: ["auto", "zh", "en"] },
  { key: "agentLang", label: "agentLang", ms: false, options: ["en", "zh"] },
  { key: "boundPresets", label: "boundPresets", ms: false, binding: true },
  { key: "silentFailureGuard", label: "silentFailureGuard", ms: false, flag: true },
  { key: "askTakeover", label: "askTakeover", ms: false, flag: true },
  { key: "askTimeoutMs", label: "askTimeoutMs", ms: true },
  { key: "askExtendMs", label: "askExtendMs", ms: true },
  { key: "askAutoExtendMs", label: "askAutoExtendMs", ms: true },
  { key: "agentManageGoal", label: "agentManageGoal", ms: false, flag: true },
  { key: "guidanceAndTools", label: "guidance.enabled", ms: false, guidance: true }
];
var FIELD_KEYS = FIELDS.map(function (field) { return field.key; });

/**
 * 设置页八组渐进披露（设计 §5.5，本轮）：展示分组——不与 `lib/config.js` 的
 * 键组（BUDGET／LANG／FLAG／DISPLAY／ASK／PRESET／TOKEN）一一对应，只按需求
 * 5.5 的顺序装配界面。`open` = 默认展开；`fields` = 组内单值字段（顺序即呈现
 * 序）；`binding: true` = 该组内容是 PresetBindingBlock 整块（`boundPresets`）；
 * `key === "guidanceAndTools"` = 组内挂 GuidanceToolsBlock 整块；
 * `sub` = 组内可折叠子组（待答组的「等待与加时」）；
 * `groupHelp` 是标题旁问号的帮助键；`helpOpen` 表示帮助默认展开，与组的开合相互独立。
 */
var FIELD_GROUPS = [
  { key: "presets", open: true, binding: true, groupHelp: "help.boundPresets" },
  { key: "ask", open: true, fields: ["askTakeover"],
    sub: { key: "askTimed", open: false, fields: ["askTimeoutMs", "askExtendMs", "askAutoExtendMs"] } },
  { key: "commands", open: false,
    fields: ["defaultYieldMs", "minYieldMs", "maxYieldMs", "defaultWaitMs", "minWaitMs", "maxWaitMs", "pollIntervalMs"],
    groupHelp: "help.commands", helpOpen: true },
  { key: "agentContent", open: false,
    fields: ["maxResultChars", "workflowProgressLog", "fullCommandEcho"], groupHelp: "help.agentContent" },
  { key: "guidanceAndTools", open: true, fields: [] },
  { key: "goalManagement", open: true, goal: true, fields: ["agentManageGoal"] },
  { key: "advanced", open: false, fields: ["subagentProvider", "jobKind", "silentFailureGuard"] },
  { key: "language", open: true, fields: ["uiLang", "agentLang"] }
];

/** 语言开关的键：`uiLang` 管本卡片文案，`agentLang` 管面向模型的文案（需求 §5.3）。 */
var LANG_KEYS = ["uiLang", "agentLang"];

/** 数字字段 = `MS_FIELD_KEYS` 的毫秒字段 + `maxResultChars`（`numeric` 只提示键盘，合法性由 spec 定）。 */
function isNumericField(field) {
  return field.ms === true || field.key === "maxResultChars";
}

/**
 * 卡片层的预算上界常量（需求 §5.2）：与 `lib/budget-limits.js`
 * 同组的上界/配对常量——客户端模块图只投递平名包（见文件头形态约束），**引不到
 * lib/ 下的文件**，修改时须同步更新两处。
 */
var MS_FIELD_LIMIT = 2147483647;
var RESULT_CHARS_LIMIT = 1000000;
/** `askTimeoutMs` 的界（需求 §5.2：下界 10 s / 上界 10 min，与宿主 schema 同值）。 */
var ASK_TIMEOUT_LIMIT = 600000;
/** 设计 §4.2：`askExtendMs` 的上界（与服务端到期分段的单段上限同值）。 */
var ASK_EXTEND_LIMIT = 2147483647;
var FIELD_MAX = {
  defaultYieldMs: MS_FIELD_LIMIT,
  minYieldMs: MS_FIELD_LIMIT,
  maxYieldMs: MS_FIELD_LIMIT,
  defaultWaitMs: MS_FIELD_LIMIT,
  minWaitMs: MS_FIELD_LIMIT,
  maxWaitMs: MS_FIELD_LIMIT,
  pollIntervalMs: MS_FIELD_LIMIT,
  maxResultChars: RESULT_CHARS_LIMIT,
  askTimeoutMs: ASK_TIMEOUT_LIMIT,
  askExtendMs: ASK_EXTEND_LIMIT,
  askAutoExtendMs: ASK_EXTEND_LIMIT
};
var FIELD_MIN = {
  defaultYieldMs: 1,
  minYieldMs: 1,
  maxYieldMs: 1,
  defaultWaitMs: 1,
  minWaitMs: 1,
  maxWaitMs: 1,
  pollIntervalMs: 1,
  maxResultChars: 1,
  askTimeoutMs: 10000,
  askExtendMs: 1,
  askAutoExtendMs: 1
};
var INTEGER_FIELDS = { maxResultChars: true };
function boundedNumberSpec(key) {
  var base = P.settingsNumberField(key);
  var max = FIELD_MAX[key];
  var min = FIELD_MIN[key];
  var intOnly = INTEGER_FIELDS[key] === true;
  return {
    field: key,
    format: base.format,
    parse: function (text) {
      var parsed = base.parse(text);
      if (parsed !== undefined && parsed.kind === "set"
        && typeof parsed.value === "number") {
        // 整数字段（maxResultChars——字符数按 String.length 计量，必须是正整数，
        // 需求 §5.2）：小数草稿同样按非法处理，走官方非法通道（保存禁用）；
        // 服务端 schema 的 `.step(1)` 是同一约束的第二层。
        if (intOnly && !Number.isInteger(parsed.value)) return undefined;
        if (parsed.value > max) return undefined;
        if (min !== undefined && parsed.value < min) return undefined;
      }
      return parsed;
    }
  };
}

/** 草稿数字（两字段都在场才判配对；空/非法草稿返回 null，不参与比较）。 */
function draftNumber(state, key) {
  var entry = state.fields === undefined ? undefined : state.fields[key];
  var text = entry !== undefined && typeof entry.text === "string" ? entry.text.trim() : "";
  if (text === "") return null;
  var parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 数值字段的 schema 默认值（设计 §5.4 清空侧预判）：与 `lib/config.js` 的
 * `.default()` 同值（客户端模块图只投递平名包，引不到 lib/ 下的文件，只能
 * 内联同值）。 */
var SCHEMA_DEFAULTS = {
  defaultYieldMs: 20000,
  minYieldMs: 20000,
  maxYieldMs: 600000,
  defaultWaitMs: 30000,
  minWaitMs: 20000,
  maxWaitMs: 600000,
  pollIntervalMs: 500,
  maxResultChars: 12000,
  askTimeoutMs: 180000,
  askExtendMs: 180000,
  askAutoExtendMs: 180000
};
/**
 * 全部 22 个设置字段的出厂默认值（CFG-STARTUP-RECOVERY-022，设计 §5.6）：
 * `nextValue`／`clientIssues` 在「无草稿」档按 `Object.hasOwn` 取下一位，缺键
 * 时用它；整体损坏时它是完整基座。与 `lib/config.js` 的默认值逐键相等。
 * 对象/数组值每次取用都重新
 * 构造（避免调用方可变引用污染默认表）。
 */
var FIELD_DEFAULTS = {
  defaultYieldMs: 20000,
  minYieldMs: 20000,
  maxYieldMs: 600000,
  defaultWaitMs: 30000,
  minWaitMs: 20000,
  maxWaitMs: 600000,
  pollIntervalMs: 500,
  maxResultChars: 12000,
  workflowProgressLog: false,
  fullCommandEcho: false,
  jobKind: "async-command",
  subagentProvider: "spawn",
  uiLang: "auto",
  agentLang: "en",
  boundPresets: ["dsh-async", "dsh-async-create"],
  silentFailureGuard: false,
  askTakeover: false,
  askTimeoutMs: 180000,
  askExtendMs: 180000,
  askAutoExtendMs: 180000,
  agentManageGoal: false,
  guidanceAndTools: { enabled: false, presets: {} }
};
function fieldDefaultOf(key) {
  var value = FIELD_DEFAULTS[key];
  if (Array.isArray(value)) return value.slice();
  if (value !== null && typeof value === "object") return JSON.parse(JSON.stringify(value));
  return value;
}

/**
 * 跨字段链式不等式（设计 §5.4）：与 `lib/budget-limits.js` 的 `CHAIN_INEQUALITIES`
 * 同组常量——客户端模块图只投递平名包（见文件头形态约束），引不到 lib/ 下的
 * 文件，只能内联同值。每对 `[leftKey, rightKey]` 要求 `left <= right`。
 */
var CHAIN_PAIRS = [
  ["minYieldMs", "defaultYieldMs"],
  ["defaultYieldMs", "maxYieldMs"],
  ["minWaitMs", "defaultWaitMs"],
  ["defaultWaitMs", "maxWaitMs"],
  ["pollIntervalMs", "maxWaitMs"]
];

// 清除后的关联校验也使用整次预演，不从宿主单层快照推测。
function chainNumber(state, key) {
  var value = state.nextValue?.[key];
  return Number.isFinite(value) ? value : null;
}

/**
 * 跨字段链式违例（设计 §5.4）。parse 通道做不了跨字段（单字段解析时看不见别的字段）
 * ——判在壳层：`makeBundleCard` 把违例叠加进传给 `SettingsForm` 的
 * `state.invalid`（保存按钮随之禁用，草稿不外发），同时在不等式**左值**字段
 * 的显示层给原因文案（文案指明参照字段）。
 */
function pairViolated(state) {
  for (var i = 0; i < CHAIN_PAIRS.length; i += 1) {
    var left = chainNumber(state, CHAIN_PAIRS[i][0]);
    var right = chainNumber(state, CHAIN_PAIRS[i][1]);
    if (left !== null && right !== null && left > right) return true;
  }
  return false;
}

/** 该字段作为左值命中的链式违例（设计 §5.4）：命中返回右值键（参照字段），未命中
 * 返回 null——原因文案挂左值字段，`{ref}` 占位替换为参照字段名。 */
function chainHitOf(state, key) {
  for (var i = 0; i < CHAIN_PAIRS.length; i += 1) {
    if (CHAIN_PAIRS[i][0] !== key) continue;
    var left = chainNumber(state, key);
    var right = chainNumber(state, CHAIN_PAIRS[i][1]);
    if (left !== null && right !== null && left > right) return CHAIN_PAIRS[i][1];
  }
  return null;
}

/**
 * 枚举字段的转换 spec：形状同官方 `SettingsFieldSpec`
 * （`form-model.d.ts:65-76`），语义不自绘——暂存、覆盖态与校验仍走模型。
 *
 * `format` 把生效值原样作为草稿文本（无覆盖时快照的 `value` 层就是生效值 ⇒ 下拉显示
 * 生效值而不是空选项——空态即缺陷形态）；`parse` 把空草稿判清除、
 * 命中选项判写值、其余判非法（非法草稿阻止保存而不是被丢弃）。
 *
 * @param {string} key - 字段键。
 * @param {string[]} options - 枚举选项（与宿主 Config 的枚举一致）。
 * @returns {object} `SettingsFieldSpec` 形状的 spec。
 */
function enumFieldSpec(key, options) {
  return {
    field: key,
    format: function (value) {
      return typeof value === "string" && options.indexOf(value) !== -1 ? value : "";
    },
    parse: function (text) {
      var trimmed = text.trim();
      if (trimmed === "") return { kind: "clear" };
      return options.indexOf(trimmed) !== -1 ? { kind: "set", value: trimmed } : undefined;
    }
  };
}

/**
 * 布尔字段的转换 spec：形状与语义同 `enumFieldSpec`，只是值域是
 * `"true" | "false"` 两态映射到 volatile 布尔。
 *
 * `format`：生效值 `true` → `"true"`、`false` → `"false"`；非布尔（启动时持久值
 * 已损坏）→ `""`（与枚举 spec 同款：空草稿不冒充「关」，坏值态由控件另行标出）。
 * `parse`：`"true"`/`"false"` 判写值（显式写 false 也是用户覆盖 → 徽标亮），空草稿
 * 判清除（回到组合/默认层），其余判非法。
 *
 * @param {string} key - 字段键。
 * @returns {object} `SettingsFieldSpec` 形状的 spec。
 */
function flagFieldSpec(key) {
  return {
    field: key,
    format: function (value) {
      if (value === true) return "true";
      if (value === false) return "false";
      return "";
    },
    parse: function (text) {
      var trimmed = text.trim();
      if (trimmed === "true") return { kind: "set", value: true };
      if (trimmed === "false") return { kind: "set", value: false };
      if (trimmed === "") return { kind: "clear" };
      return undefined;
    }
  };
}

/**
 * 预设绑定字段的转换 spec（需求 9.4，照 enum/flag 的 spec 契约形状）：值＝
 * 预设 ID 数组，草稿文本＝数组的 JSON 串（`format` 物化、`parse` 校验回收）。
 *
 * - `format`：数组原样 JSON 串；非数组（含降级态 describe 出来的损坏原值）
 *   折回 `'[]'`——复选框块按空草稿渲染，损坏值不在草稿层爆开；
 * - `parse`：空文本判清除（恢复默认＝unset 只清用户覆盖；生效值按配置优先级
 *   重取——组合层仍配置时优先生效，组合层与用户覆盖都不在时才是 schema 默认
 *   两预设）；JSON
 *   解析后必须是**无重复的非空字符串数组**（与服务端 `resolveConfig` 同判据，
 *   需求 9.4.3 空数组合法＝解除全部绑定）；其余判非法（undefined → 官方非法
 *   通道 → 保存禁用）。复选框 UI 结构上不产生重复，这层校验防程序化写入口；
 * - 勾选操作走模型的 `edit(key, 新JSON串)`：块内解码当前草稿、切换成员、
 *   重新编码回写——暂存/差集/保存与其他字段同机制。
 *
 * @param {string} key - 字段键（boundPresets）。
 * @returns {object} `SettingsFieldSpec` 形状的 spec。
 */
function presetBindingFieldSpec(key) {
  return {
    field: key,
    format: function (value) {
      return JSON.stringify(Array.isArray(value) ? value : []);
    },
    parse: function (text) {
      var trimmed = text.trim();
      if (trimmed === "") return { kind: "clear" };
      var parsed;
      try { parsed = JSON.parse(trimmed); } catch (error) { return undefined; }
      if (!Array.isArray(parsed)) return undefined;
      var seen = {};
      for (var i = 0; i < parsed.length; i += 1) {
        var id = parsed[i];
        if (typeof id !== "string" || id.length === 0) return undefined;
        if (Object.prototype.hasOwnProperty.call(seen, id)) return undefined;
        seen[id] = true;
      }
      return { kind: "set", value: parsed };
    }
  };
}

/** 解码绑定字段的草稿文本为 ID 数组（非法/非数组 JSON 折回空数组——块内渲染
 * 用的宽容版；保存合法性由 spec.parse 的严格版把守）。
 * @param {string|undefined} text - 模型暂存文本。
 * @returns {string[]} 草稿名单。 */
function decodeBoundDraft(text) {
  if (typeof text !== "string" || text.trim() === "") return [];
  var parsed;
  try { parsed = JSON.parse(text); } catch (error) { return []; }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(function (id) { return typeof id === "string" && id.length > 0; });
}

/**
 * 工作指引 16 条的稳定 ID，**按注入顺序**（需求 5.7.13）。
 * 客户端模块图引不到 `lib/text.js`（见文件头形态约束），这是运行副本；与
 * 内容与需求 5.7.13 表行逐条一致。
 */
var GUIDANCE_IDS = ["reassessEffort","checkKeyFact","deliverableFirst","verifyBeforeDelivery","reuseVerification","inspectFiles","groupIndependent","focusLongResults","groupPtc","reuseMaterial","recordEvidence","targetedEdits","replyLanguage","stayInScope","delegateClearly","tryDifferentApproach"];

function canonicalGuidanceIds(ids) {
  if (!Array.isArray(ids)) return [];
  var seen = {};
  var out = [];
  for (var i = 0; i < ids.length; i += 1) {
    var id = ids[i];
    if (typeof id !== "string" || GUIDANCE_IDS.indexOf(id) === -1 || seen[id] === true) continue;
    seen[id] = true;
    out.push(id);
  }
  out.sort(function (a, b) { return GUIDANCE_IDS.indexOf(a) - GUIDANCE_IDS.indexOf(b); });
  return out;
}

function stableJson(value) {
  try { return JSON.stringify(value); } catch (error) { return undefined; }
}

var GUIDANCE_TOOL_KEYS = ["schedule", "asyncWorkflow", "workflow", "pluginManager", "pluginMarket", "cordisInspect"];
var GUIDANCE_BOOL_TOOL_KEYS = ["asyncWorkflow", "workflow", "pluginManager", "pluginMarket", "cordisInspect"];
var GUIDANCE_SCHEDULE_VALUES = ["none", "queries", "all"];

function guidanceIdsFrom(value) {
  if (Array.isArray(value)) return canonicalGuidanceIds(value);
  if (value !== null && typeof value === "object") {
    return GUIDANCE_IDS.filter(function (id) { return value[id] === true; });
  }
  return [];
}

function normalizeGuidanceTools(value) {
  var out = { enabled: false, presets: Object.create(null) };
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  out.enabled = value.enabled === true;
  var presets = value.presets;
  if (presets === null || typeof presets !== "object" || Array.isArray(presets)) return out;
  for (var id in presets) {
    if (!Object.prototype.hasOwnProperty.call(presets, id)) continue;
    var entry = presets[id];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    var tools = entry.tools !== null && typeof entry.tools === "object" && !Array.isArray(entry.tools) ? entry.tools : {};
    var nextTools = {
      schedule: GUIDANCE_SCHEDULE_VALUES.indexOf(tools.schedule) !== -1 ? tools.schedule : "none"
    };
    for (var i = 0; i < GUIDANCE_BOOL_TOOL_KEYS.length; i += 1) {
      var tk = GUIDANCE_BOOL_TOOL_KEYS[i];
      nextTools[tk] = tools[tk] === true;
    }
    out.presets[id] = { guidance: guidanceIdsFrom(entry.guidance), tools: nextTools };
  }
  return out;
}

function guidanceToolsProblem(value, t) {
  function problem(path, key, options) {
    if (!t) return "shape";
    var reason = options ? enumReason(t, options) : t(key);
    return "guidanceAndTools" + path + t("saveArea.labelSep") + reason;
  }
  function object(candidate) {
    return candidate !== null && typeof candidate === "object" && !Array.isArray(candidate);
  }
  if (!object(value)) return problem("", "invalidObject");
  if (Object.prototype.hasOwnProperty.call(value, "enabled") && typeof value.enabled !== "boolean") {
    return problem(".enabled", "invalidBoolean");
  }
  if (!Object.prototype.hasOwnProperty.call(value, "presets")) return null;
  var presets = value.presets;
  if (!object(presets)) return problem(".presets", "invalidObject");
  for (var id in presets) {
    if (!Object.prototype.hasOwnProperty.call(presets, id)) continue;
    var path = ".presets[" + JSON.stringify(id) + "]";
    if (!id) return problem(path, "invalidListEmptyId");
    var entry = presets[id];
    if (!object(entry)) return problem(path, "invalidObject");
    if (Object.prototype.hasOwnProperty.call(entry, "guidance")) {
      var guidance = entry.guidance;
      if (Array.isArray(guidance)) {
        var seen = {};
        for (var gi = 0; gi < guidance.length; gi += 1) {
          var gid = guidance[gi];
          if (typeof gid !== "string" || GUIDANCE_IDS.indexOf(gid) === -1) {
            return problem(path + ".guidance[" + gi + "]", "invalidEnum", GUIDANCE_IDS);
          }
          if (seen[gid] === true) return problem(path + ".guidance[" + gi + "]", "group.invalid");
          seen[gid] = true;
        }
      } else if (object(guidance)) {
        for (var key of Object.keys(guidance)) {
          if (GUIDANCE_IDS.indexOf(key) === -1) {
            return problem(path + ".guidance." + key, "invalidEnum", GUIDANCE_IDS);
          }
          if (typeof guidance[key] !== "boolean") {
            return problem(path + ".guidance." + key, "invalidBoolean");
          }
        }
      } else {
        return problem(path + ".guidance", "group.invalid");
      }
    }
    if (Object.prototype.hasOwnProperty.call(entry, "tools")) {
      var tools = entry.tools;
      if (!object(tools)) return problem(path + ".tools", "invalidObject");
      if (Object.prototype.hasOwnProperty.call(tools, "schedule")
        && GUIDANCE_SCHEDULE_VALUES.indexOf(tools.schedule) === -1) {
        return problem(path + ".tools.schedule", "invalidEnum", GUIDANCE_SCHEDULE_VALUES);
      }
      for (var ti = 0; ti < GUIDANCE_BOOL_TOOL_KEYS.length; ti += 1) {
        var toolKey = GUIDANCE_BOOL_TOOL_KEYS[ti];
        if (Object.prototype.hasOwnProperty.call(tools, toolKey) && typeof tools[toolKey] !== "boolean") {
          return problem(path + ".tools." + toolKey, "invalidBoolean");
        }
      }
    }
  }
  return null;
}

function guidanceToolsFieldSpec(key) {
  return {
    field: key,
    format: function (value) { return JSON.stringify(normalizeGuidanceTools(value)); },
    parse: function (text) {
      var trimmed = text.trim();
      if (trimmed === "") return { kind: "clear" };
      var parsed;
      try { parsed = JSON.parse(trimmed); } catch (error) { return undefined; }
      if (guidanceToolsProblem(parsed) !== null) return undefined;
      return { kind: "set", value: normalizeGuidanceTools(parsed) };
    }
  };
}

function decodeGuidanceDraft(text) {
  if (typeof text === "string" && text.trim() !== "") {
    try { return normalizeGuidanceTools(JSON.parse(text)); } catch (error) { /* fall through */ }
  }
  return { enabled: false, presets: {} };
}

function makeSpecs() {
  var specs = [];
  for (var i = 0; i < FIELDS.length; i += 1) {
    var field = FIELDS[i];
    if (field.binding === true) specs.push(presetBindingFieldSpec(field.key));
    else if (field.guidance === true) specs.push(guidanceToolsFieldSpec(field.key));
    else if (field.flag === true) specs.push(flagFieldSpec(field.key));
    else if (field.options !== undefined) specs.push(enumFieldSpec(field.key, field.options));
    else if (isNumericField(field)) specs.push(boundedNumberSpec(field.key));
    else specs.push(P.settingsTextField(field.key));
  }
  return specs;
}

function formatSeconds(ms, t) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  // 超过毫秒字段上限的值不会再被读作合法读数（原因是上限原文）；不输出指数记法。
  // 按上限判定而不按整数判定，合法的小数毫秒照常换算。
  if (ms > MS_FIELD_LIMIT) return "";
  var subSecond = t === undefined ? "Less than 0.01 s" : t("readout.subSecond");
  if (ms < 10) return subSecond;
  var s = ms / 1000;
  var trimmed = Number.isInteger(s) ? s : Number(s.toFixed(2));
  var template = t === undefined ? "{数值} s" : t("readout.seconds");
  return template.replace("{数值}", String(trimmed));
}

/** 读数占位（空草稿/不可换算的**输入段**）：读数行统一用 `—`（需求 5.7.4）；
 *  生效段的不可核实值用「未知」文字（`readout.unknown`），不以 `—` 冒充。 */
var READOUT_PLACEHOLDER = "—";

/**
 * 输入段读数（三姿态）：正数 → 秒文本；空文本 → `—` 占位；
 * 非数字/非正数（`0`、负数）→ `—` 占位 + 非法标记。非法标记供字段外壳消费
 * （输入段标红、另加非法原因行），常驻说明行与两段读数保留。
 * @param {Function} t - 文案函数。
 * @param {string} stagedText - 模型暂存文本。
 * @returns {{fill: string, invalid: boolean}} 输入段的值与非法标记。
 */
function draftReadout(t, stagedText) {
  var text = stagedText === undefined || stagedText === null ? "" : String(stagedText).trim();
  if (text === "") return { fill: READOUT_PLACEHOLDER, invalid: false };
  var seconds = formatSeconds(Number(text), t);
  if (seconds === "") return { fill: READOUT_PLACEHOLDER, invalid: true };
  return { fill: seconds, invalid: false };
}

/**
 * 文案缺键回退（设计 §5.5）：取值 undefined/空串/等于键名本身（裸键名——宿主
 * 翻译函数对缺失键返回键名）都按缺席处理，返回 undefined。调用方（`composeHint`、
 * `makeFieldNodes` 的帮助正文）据此让说明行/帮助按钮退场，不渲染空段或空区域。
 * @param {Function} t - 文案函数。
 * @param {string} key - 词典键。
 * @returns {string|undefined} 在场文案或 undefined。
 */
function resolveCopy(t, key) {
  var value = t(key);
  if (value === undefined || value === null || value === "" || value === key) return undefined;
  return value;
}

/**
 * 字段说明（毫秒字段带秒读数，需求 §5.4／READOUT-01）：说明行 =
 * 字段说明**换行**接 `生效：{值}`，官方 plan 含该字段条目时再接
 * ` · 待保存：{值}`（设置页读数行统一形态：行首不带点、与字段说明分行；值只写
 * 秒文本——毫秒原值输入框里本来就有）。
 * - 生效段恒显示（值只取运行时快照；不取 describe 持久值）；毫秒字段与
 *   `maxResultChars`（非毫秒数值字段）常显读数行；开关、枚举与文本字段只在
 *   有草稿时显示（没有草稿时控件本身就是生效值）；
 * - 输入段只在官方模型 `plan()` 含该字段条目时渲染（set／unset／非法条目；
 *   键回基线的文本不产生条目），取**模型当前的暂存文本**（未保存就随键入刷新），
 *   三姿态见 `draftReadout`；`maxResultChars` 的输入段按原样数字文本显示，
 *   开关／枚举／文本的输入段按生效段同一规则显示；
 * - 名单与工作指引与工具对象字段无读数（各自的块另有摘要行）；
 * - 只读态同样渲染（控件禁用，读数仍在）；
 * - **读数行与说明文字解耦（设计 §5.4/§5.5）**：`hint.<键>` 缺席/裸键名时
 *   说明**文字**退场，毫秒读数行仍按 5.4 格式独立在场——四「—」共用组说明字段
 *   （`minYieldMs`/`maxYieldMs`/`minWaitMs`/`maxWaitMs`，5.7.5）常态即无
 *   字段级 hint，读数不随之退场；其余非数值字段缺 hint 时整行退场（返回
 *   undefined）。`maxResultChars` 是数值字段例外：有读数行，缺 hint 时只退说明
 *   文字；有草稿的开关／枚举／文本字段同理。
 * @param {Function} t - 文案函数。
 * @param {{key: string, ms?: boolean, flag?: boolean, options?: string[]}} field - 字段表项。
 * @param {unknown} effectiveValue - 运行时实际采用的值（毫秒字段是毫秒数）；不可核实传 undefined。
 * @param {string} stagedText - 模型当前的暂存文本（未暂存时 = 生效值的格式化）。
 * @param {boolean} hasDraft - 官方模型 `plan()` 是否含该字段条目（set／unset／
 *   无 op 的非法条目）；false 时只渲染生效段。
 * @param {boolean} [showEffective] - 降级期对**全部**呈现字段显示生效读数
 *   （需求 5.4 / 设计 §5.4）；非降级期毫秒字段与 `maxResultChars` 常显，
 *   单值的开关／枚举／文本字段只在有草稿时显示。
 * @returns {string|Array|undefined} 无读数且无说明 = undefined；有读数时 =
 *   说明行的 children（`[说明?, 换行?, 生效段] ++ (有草稿 ? [" · ", 输入段] : [])`）。
 */
function composeHint(t, field, effectiveValue, stagedText, hasDraft, showEffective) {
  var hint = resolveCopy(t, "hint." + field.key);
  // 目标继续（需求 5.7.5）：常驻说明之后紧接已知限制，两段都在开关旁可见，
  // 无需另点问号。以空行分段，由 FieldShell 逐段渲染。
  if (field.key === "agentManageGoal") {
    var limit = resolveCopy(t, "hint.agentManageGoal.limit");
    if (limit !== undefined) hint = hint === undefined ? limit : String(hint) + "\n\n" + limit;
  }
  var hasReadout = field.ms === true || field.key === "maxResultChars" || showEffective === true
    || (hasDraft === true && isPlainValueField(field));
  if (hasReadout !== true) return hint;
  // 生效段只取运行时快照（READOUT-01／需求 5.4 行 632）：快照未 ready、缺席或
  // 值不可核实 → 「未知」文字（5.7.4），不以 `—` 冒充确证缺值，也不回退
  // describe 持久值。毫秒字段写本地化秒数；其余字段按形态写原值／枚举显示名／
  // 开关的生效值和草稿共用本地化读数。
  var effectiveFill;
  if (field.ms === true) {
    effectiveFill = formatSeconds(effectiveValue, t);
  } else {
    effectiveFill = compactEffectiveText(t, field, effectiveValue);
  }
  var children = [];
  if (hint !== undefined) {
    children.push(hint);
    children.push(React.createElement("br", { key: "br" }));
  }
  children.push(React.createElement("span", { key: "effective", className: "ats-sec-effective" },
    t("readout.effective").replace("{值}", effectiveFill === "" ? t("readout.unknown") : effectiveFill)));
  if (hasDraft === true) {
    var draftFill;
    var draftInvalid = false;
    if (field.ms === true) {
      var draft = draftReadout(t, stagedText);
      draftFill = draft.fill;
      draftInvalid = draft.invalid;
    } else if (field.key === "maxResultChars") {
      // 非毫秒数值字段（maxResultChars）：输入段按原样显示草稿字符数；空草稿与
      // 非数字草稿给「—」，非整数/越界草稿显示原样文本并带非法标记（非数字的
      // 占位段同样带非法标记）——字段原因行另由 reasonOf 提供，这里只保证读数行
      // 不把草稿冒充生效值。
      var raw = stagedText === undefined || stagedText === null ? "" : String(stagedText).trim();
      var parsed = raw === "" ? null : Number(raw);
      draftFill = raw === "" || !Number.isFinite(parsed) ? READOUT_PLACEHOLDER : raw;
      draftInvalid = raw !== "" && (parsed === null || !Number.isFinite(parsed)
        || !Number.isInteger(parsed) || parsed < FIELD_MIN[field.key]
        || parsed > FIELD_MAX[field.key]);
    } else {
      // 开关、枚举与文本字段：没有草稿时控件本身就是生效值，不需要读数行；
      // 一旦有草稿，控件显示的是待保存的输入，生效值只能从这里看到（需求
      // 5.4 第 635 行）。待保存段与生效段同一套显示规则；空草稿给「—」，不标
      // 非法（草稿非法的原因行另由 reasonOf 给出）。
      var text = stagedText === undefined || stagedText === null ? "" : String(stagedText).trim();
      var draftValue = field.flag === true
        ? (text === "true" ? true : text === "false" ? false : text) : text;
      draftFill = text === "" ? READOUT_PLACEHOLDER : compactEffectiveText(t, field, draftValue);
    }
    children.push(" · ");
    children.push(React.createElement("span", {
      key: "input",
      className: draftInvalid ? "ats-sec-input ats-sec-invalid" : "ats-sec-input"
    }, t("readout.input").replace("{值}", draftFill)));
  }
  return children;
}

/**
 * FieldShell 里的单值非毫秒字段（开关、枚举、文本输入；`maxResultChars` 也在
 * 其中，读数逻辑另分支）。名单与工作指引与工具对象由各自的块承载，不在此列。
 * @param {object} field - 字段表项。
 * @returns {boolean} 是否单值字段。
 */
function isPlainValueField(field) {
  return field.ms !== true && field.binding !== true && field.guidance !== true;
}

/**
 * 非毫秒字段的生效读数文本（设计 §5.4）：枚举取已批准的选项显示名（键
 * `opt.<字段>.<值>`，缺键回退原值）；布尔值显示开或关；名单和工作指引对象按 JSON；其余用
 * `String`。不可核实（undefined）走「未知」。
 * @param {Function} t - 文案函数。
 * @param {object} field - 字段表项。
 * @param {unknown} value - 运行时快照里的值。
 * @returns {string} 读数文本。
 */
function compactEffectiveText(t, field, value) {
  if (value === undefined) return t("readout.unknown");
  if (field.flag === true) return value === true ? t("readout.on") : value === false ? t("readout.off") : String(value);
  if (field.options !== undefined) {
    var label = typeof value === "string" ? resolveCopy(t, "opt." + field.key + "." + value) : undefined;
    return label !== undefined ? label : String(value);
  }
  if (value !== null && typeof value === "object") {
    try { return JSON.stringify(value); } catch (error) { return String(value); }
  }
  return String(value);
}

// 字段壳与自绘控件样式：度量逐项照官方 `fields.module.css`（34px / 13px / 12px 圆角 /
// .5px border-l4 / 禁用 label-tertiary / 非法 state-error-primary / 焦点
// state-business-primary——设计 §5.5 控件焦点与输入件同源），select 的修饰照
// `dsh-client-ui-settings-models` 的成例（appearance:none + 右侧 chevron +
// padding-right:32px）。帮助按钮（设计 §5.5）：24×24 常态可发现（0.5px 轮廓 +
// label-secondary 图标），hover/展开背景用 `interactive-bg-hover`（深浅两主题各有
// 计算值；不用 `bg-layer-*` 族——1/2/3 浅色与底色同值，官方所引 bg-layer-4 在
// 主题定义表中未定义），focus-visible 外廓 2px 与输入件同源。只引用定义表内的
// token（check-alias-tokens 把关）。唯一例外：select 下拉箭头的 SVG data-URI
// 内嵌固定色 %2381858C——data URI 内无法引用 CSS 变量，是本样式块唯一写死色的例外。
var ENUM_CSS = ""
  // 两列网格的复选框列宽：取原生复选框的实际渲染宽度（Chromium 默认 13.33px，
  // 设计 5 B / 6.3），只在这里定义一次。
  + ":root{--ats-check-col:13.33px}"
  + ".ats-split,.ats-policy,.ats-repair{min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.55}"
  + ".ats-split,.ats-repair{padding:12px 14px;border-radius:10px;background:var(--dsw-alias-bg-layer-3);margin:10px 0}"
  + ".ats-policy{display:flex;align-items:baseline;gap:6px 10px;flex-wrap:wrap;max-width:100%}"
  + ".ats-policy>div{width:100%;user-select:text}.ats-policy textarea{width:100%;box-sizing:border-box;resize:vertical;color:inherit;background:transparent}"
  + ".ats-policy:focus-within,.ats-enum-head:focus-within>.ats-policy,.ats-guidance-guidance>div:focus-within>.ats-policy,.ats-guidance-tool-item:focus-within>.ats-policy,.ats-guidance-tool-group:focus-within>.ats-policy,.ats-repair:focus-within>.ats-policy{color:var(--dsw-alias-label-primary)}"
  + ".ats-policy button:focus-visible,.ats-split button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}"
  + ".ats-enum-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}"
  + ".ats-enum-field:not(:first-child){border-top:.5px solid var(--dsw-alias-border-l2)}"
  + ".ats-enum-head{display:flex;align-items:center;gap:8px}"
  + ".ats-guidance-block>.ats-enum-head,.ats-guidance-block .ats-enum-badges{flex-wrap:wrap;min-width:0}"
  + ".ats-guidance-block .ats-enum-reset{white-space:normal;overflow-wrap:anywhere;max-width:100%;min-height:24px}"
  + ".ats-guidance-block>.ats-enum-head>.ats-enum-labelGroup{flex:0 0 auto}"
  + ".ats-enum-labelGroup{display:flex;align-items:center;gap:4px;flex:1;min-width:0}"
  + ".ats-enum-label{flex:0 1 auto;font-size:13px;font-weight:500;line-height:1.5;"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-enum-badges{display:inline-flex;align-items:center;gap:8px}"
  + ".ats-enum-reset{border:none;background:none;padding:0;font:inherit;font-size:12px;"
  + "line-height:1.5;color:var(--dsw-alias-label-secondary);cursor:pointer}"
  + ".ats-enum-reset:hover:not(:disabled):not([aria-disabled=true]){color:var(--dsw-alias-label-primary)}"
  + ".ats-enum-reset:disabled,.ats-enum-reset[aria-disabled=true]{cursor:default}"
  // 总开关关闭时锁定的「清除自定义值」：保持可聚焦（不用 disabled），外观与锁定的
  // 停用开关同款半透明（.ats-switch:disabled）。
  + ".ats-enum-reset[aria-disabled=true]{opacity:.5}"
  + ".ats-enum-select,.ats-value-input{height:34px;padding:0 12px;"
  + "border:.5px solid var(--dsw-alias-border-l4);border-radius:12px;"
  + "background:var(--dsw-alias-bg-layer-3);font:inherit;font-size:13px;line-height:1.5;"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-enum-select{appearance:none;padding-right:32px;"
  + "background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' "
  + "width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' "
  + "stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E"
  + "%3C/svg%3E\");background-position:right 12px center;background-repeat:no-repeat;"
  + "background-size:12px 12px}"
  + ".ats-enum-select:focus-visible,.ats-value-input:focus-visible{outline:none;"
  + "border-color:var(--dsw-alias-state-business-primary)}"
  + ".ats-enum-select:disabled,.ats-value-input:disabled{color:var(--dsw-alias-label-tertiary);"
  + "cursor:default}"
  + ".ats-enum-select[aria-invalid='true'],.ats-value-input[aria-invalid='true']{"
  + "border-color:var(--dsw-alias-state-error-primary)}"
  // 自绘开关（UI-SETTINGS-AX／设计 §5.4/§5.5）：度量与 token 逐项照官方
  // primitives 的药丸＋滑块（36×20、padding 2、thumb 16、位移 16、0.12s）——
  // 关/开轨道 border-l3/brand-primary、关态滑块 switch-thumb、开态滑块
  // label-primary-foreground、禁用 opacity .5、focus-visible 外廓与官方同源
  //（--dsw-focus-ring-* 不是 alias 族，引用处带回退缺省值）。全部引用定义表内
  //（check-alias-tokens 把关）；corner-shape 是渐进增强，不支持时退回普通圆角。
  + ".ats-switch{box-sizing:border-box;position:relative;flex:0 0 auto;"
  + "align-self:flex-start;width:36px;height:20px;padding:2px;border:0;"
  + "border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);"
  + "cursor:pointer}"
  + ".ats-switch[aria-checked='true']{background:var(--dsw-alias-brand-primary)}"
  + ".ats-switch:disabled,.ats-switch[aria-disabled='true']{cursor:default;opacity:.5}"
  + ".ats-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid "
  + "var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));"
  + "outline-offset:2px}"
  + ".ats-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;"
  + "corner-shape:round;background:var(--dsw-alias-label-primary-foreground);"
  + "transition:transform .12s ease}"
  + ".ats-switch[aria-checked='false'] .ats-switch-thumb{"
  + "background:var(--dsw-alias-switch-thumb)}"
  + ".ats-switch[aria-checked='true'] .ats-switch-thumb{transform:translate(16px)}"
  // 坏值态（CFG-STARTUP-RECOVERY-022，设计 §5.5）：`aria-invalid` 给警示描边
  //（内描，不改 36×20 盒子的几何），滑块停在中位（位移 8px，介于关 0 与开 16
  // 之间）；轨道颜色仍随 `aria-checked`（生效值），视觉用户另有「生效：true／
  // false」读数。两条规则排在 aria-checked 规则之后——同特异度下后写者胜，
  // 坏值态才压得住开态位移。
  + ".ats-switch[aria-invalid='true']{"
  + "box-shadow:inset 0 0 0 1px var(--dsw-alias-state-warn-primary)}"
  + ".ats-switch[aria-invalid='true'] .ats-switch-thumb{transform:translate(8px)}"
  + ".ats-help-button{flex:none;display:inline-flex;align-items:center;justify-content:center;"
  + "width:24px;height:24px;padding:0;border:.5px solid var(--dsw-alias-border-l4);"
  + "border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);"
  + "cursor:pointer}"
  + ".ats-help-button:hover:not(:disabled),"
  + ".ats-help-button[aria-expanded='true']:not(:disabled){"
  + "background:var(--dsw-alias-interactive-bg-hover);"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-help-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid "
  + "var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));"
  + "outline-offset:1px}"
  + ".ats-help-region{margin:0;font-size:12px;line-height:1.6;"
  + "color:var(--dsw-alias-label-secondary)}"
  + ".ats-help-region p:not(:last-child){margin:0 0 8px}"
  + ".ats-enum-message{margin:0;font-size:12px;line-height:1.5;"
  // VIS-CONTRAST-01：常驻说明是 12px 普通文字，label-tertiary 在浅底实测
  // ≈3.7:1（<4.5）。升一档到 label-secondary（浅 #61666b≈5.8:1、深
  // #cfd3d6 对深底 ≈12:1，两主题达标）；禁用态控件仍用 tertiary——禁用
  // 豁免于文字对比（WCAG 1.4.3），且需与可读说明拉开层级。
  + "color:var(--dsw-alias-label-secondary)}"
  + ".ats-enum-message[aria-invalid='true']{color:var(--dsw-alias-state-error-primary)}"
  // 预设范围摘要行：字段说明与「当前适用／当前不应用于任何预设」是两件事，
  // 文本里的换行在此显示为换行（其余说明行的换行照旧按空白折叠）。
  + ".ats-enum-message.ats-preset-summary{white-space:pre-line}"
  // 「当前适用」「保存后适用」的名单段：两列网格让名单折行悬挂对齐并在原位上折行
  //（设计 5 C）。前缀列取 max-content，名单列占其余宽度。
  + ".ats-list-copy{display:grid;grid-template-columns: max-content 1fr}"
  + ".ats-list-prefix{white-space:nowrap}"
  + ".ats-list-names{min-width:0}"
  // 待保存句独立成段（设计 5 C）：与摘要段拉开 4px，主要文字色（未保存修改是
  // 独立陈述，不与 12px 次要色的生效句同层）。非法态配色由 .ats-sec-invalid 覆盖。
  + ".ats-enum-message.ats-preset-draft{margin-top:4px;color:var(--dsw-alias-label-primary)}"
  // 读取状态行、原因行、摘要段与待保存段：与条目第二列（标签文字）同左缘（设计 5 B）。
  + ".ats-preset-summary,.ats-preset-draft,.ats-preset-status,.ats-preset-reason{padding-left:calc(var(--ats-check-col) + 8px)}"
  // 待保存段的非法标记：类自 alpha.18 起就挂在 DOM 上，但一直没有配色规则
  // （非法主要靠字段原因行与控件描边表达）。这里补与错误文字一致的红色；
  // 深色主题同错误色提亮比例，避免 4.24:1 一类的暗色低对比。
  + ".ats-sec-input.ats-sec-invalid{color:var(--dsw-alias-state-error-primary)}"
  + "body[data-ds-dark-theme] .ats-sec-input.ats-sec-invalid{"
  + "color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 65%,white)}"
  // N5（SETTINGS-CONTRAST-01）：深色主题下宿主错误色 #f25a5a 落在设置卡底
  // rgb(44,44,46) 上约 4.24:1，略低于 4.5:1（浅色恰好 4.5:1）。与面板错误文字
  // 同一处理：深色下向白掺 35%（ASK-FEEDBACK-ACCESS-01 的同一比例）。
  + "body[data-ds-dark-theme] .ats-enum-message[aria-invalid='true']"
  + "{color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 65%,white)}"
  // 卸载风险提示块（设计 §5.4）：静态非交互文本，长在表单顶部、全部字段之前；
  // 醒目外壳（需求 §7.2「在设置页醒目提示」）：警示浅底 + 左侧色条 + 三角警示
  // 图标，全部走 warn 态 token（深浅主题均可读），与普通字段说明拉开视觉层级；
  // 宽度随表单列。VIS-CONTRAST-01：正文原用 warn-label，浅色档 amber-600 对
  // amber-100 实测 ≈2.6:1（<4.5）。宿主自身的警示通知先例
  //（dsh-client-ui-plugin-market 的 notice）即「warn-tertiary 底 + label-secondary
  // 正文 + warn-primary 图标」——正文改 label-secondary（浅 ≈5.4:1、深
  // ≈10:1，两主题达标）；左色条与三角图标维持 warn-primary 作冗余非文字线索
  //（警示语义由标题文字承载，图标不是必要图形，不受 3:1 约束；「不只靠颜色」
  // 由图标形状＋左色条＋标题文字三重线索满足）。
  + ".ats-uninstall-risk{display:flex;gap:8px;align-items:flex-start;margin:12px 0 0;"
  + "padding:10px 12px;border-left:3px solid var(--dsw-alias-state-warn-primary);"
  + "border-radius:8px;background:var(--dsw-alias-state-warn-tertiary);"
  + "font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}"
  + ".ats-uninstall-risk svg{flex:none;margin-top:1px}"
  // 预设绑定块（需求 9.4）与工作指引块共用条目样式：条目行 = 原生 checkbox
  // 或开关 + 宿主显示名称 + ID 小字（等宽、辅助辨识同名项）＋状态注记。停用
  // 行还带长说明与缺口明细，所以条目行可换行、每条说明独占下一行并允许断词，
  // 名称与长 ID 都不省略（完整折行可见，不越出卡片右缘）。样式只引用已定义
  // 别名（tools/check-alias-tokens.mjs 守护）。
  + ".ats-preset-list{display:flex;flex-direction:column;gap:4px;margin:0;padding:0;"
  + "list-style:none;max-height:min(45vh,24rem);overflow-y:auto;overscroll-behavior-y:contain;scroll-padding-block:4px}"
  + ".ats-preset-item{flex:none;display:grid;grid-template-columns: var(--ats-check-col) 1fr;"
  + "column-gap:8px;row-gap:2px;align-items:center;"
  + "min-width:0;font-size:13px;line-height:1.5;"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-preset-item input[type='checkbox']{flex:none;margin:0}"
  + ".ats-preset-item label{display:inline-flex;align-items:center;gap:8px;"
  + "min-width:0;max-width:100%;cursor:pointer}"
  + ".ats-preset-item label:has(input:disabled){cursor:default}"
  + ".ats-preset-id{font-family:ui-monospace,Consolas,monospace;font-size:11px;"
  + "line-height:1.5;color:var(--dsw-alias-label-tertiary);min-width:0;"
  + "overflow-wrap:anywhere;white-space:normal}"
  // 目录读取失败的原因行：字号与文字色继承 .ats-enum-message（12px secondary），
  // 这里只补长诊断的断行；不复用 .ats-preset-id 的 11px 等宽 tertiary（那会把
  // 常驻说明降成小号弱化字，浅底对比不足）。
  + ".ats-preset-reason{overflow-wrap:anywhere}"
  + ".ats-preset-note{grid-column: 2;min-width:0;font-size:12px;line-height:1.5;"
  + "color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}"
  // 设置卡分组的折叠视觉（设计「设置卡折叠交互」§4.2）：组卡＝宿主插件卡的折叠
  // 形态（0.5px settings-card 描边 + 12px 圆角 + card 底）；组头 36px 整行按钮，
  // 12px 前导箭头（收起 -90°、展开 0°），标题 14px/400（宿主设置组 `.groupTitle`
  // 的度量，不是 WebSearchCard 章节标题的 14/500）；组级标记靠右、收起时仍在；
  // 组级帮助区在组头下、与标题同左缘（组常驻说明已退役，需求 5.5）；组体（ats-group-region ats-group-body）仅展开时
  // 渲染，顶部 0.5px 发丝线、左右 14px 缩进（缩进用复合选择器压过 region 的底距，
  // 理由见该规则上方的注释）。子组（ats-subgroup）与工作指引块内的折叠行（ats-subgroup-head）
  // 同构、不套卡片。设置卡与面板共用这一处顶层注入，设置页也会执行（模块顶层写
  // document.head，无页面门控），所以折叠样式只挂 `.ats-group-card`／
  // `.ats-subgroup` 等新类，不改字段壳与面板。颜色全部取主题 token；焦点环用
  // 宿主焦点 token（`focus-ring-*`，回退业务色）——022 原本走宿主全局
  // `focus.css`，现在组头/子组头显式引用同一组 token 并补偏移，与宿主设置组一致。
  + ".ats-group-card{display:flex;flex-direction:column;min-width:0;"
  + "border:.5px solid var(--dsw-alias-settings-card-stroke);"
  + "border-radius:var(--dsw-radius-md);"
  + "background:var(--dsw-alias-settings-card-fill)}"
  + ".ats-group-card+.ats-group-card{margin-top:10px}"
  + ".ats-group-card[data-open='true']{border-color:var(--dsw-alias-border-l3)}"
  + ".ats-group-headrow{display:flex;align-items:center;gap:2px;min-height:36px;"
  + "padding:0 6px}"
  // 组头允许折行（需求 5.5「在窄屏上能完整阅读」）：窄屏下两个状态标记与标题
  // 同放一行时，可收缩的标题会被挤到只剩几像素；折行后标记落到第二行、标题
  // 保持完整，只有标题本身宽过容器时才按原有省略号规则截断。
  + ".ats-group-head{display:flex;flex:1;min-width:0;align-items:center;gap:8px;"
  + "flex-wrap:wrap;"
  + "padding:6px 8px;border:0;border-radius:var(--dsw-radius-sm);"
  + "background:transparent;color:var(--dsw-alias-label-primary);font:inherit;"
  + "text-align:left;cursor:pointer}"
  + ".ats-group-head[aria-expanded='true']{background:var(--dsw-alias-interactive-bg-hover)}"
  + "@media (hover:hover){.ats-group-head:hover{"
  + "background:var(--dsw-alias-interactive-bg-hover)}}"
  + ".ats-group-head:active{background:var(--dsw-alias-interactive-bg-active)}"
  + ".ats-group-head:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid "
  + "var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));"
  + "outline-offset:-2px}"
  + ".ats-group-title{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;"
  + "white-space:nowrap;font-size:14px;font-weight:400;line-height:20px;"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-group-chevron{flex:none;display:inline-flex;align-items:center;"
  + "justify-content:center;color:var(--dsw-alias-label-tertiary);"
  + "transition:transform .12s ease}"
  + "[aria-expanded='false']>.ats-group-chevron{transform:rotate(-90deg)}"
  + "[aria-expanded='true']>.ats-group-chevron{transform:none}"
  + "@media (prefers-reduced-motion:reduce){.ats-group-chevron{transition:none}}"
  + ".ats-group-marks{display:inline-flex;flex:none;align-items:center;gap:6px;"
  + "margin-left:auto;padding-left:8px}"
  // 组头标记：「有未保存修改」用宿主 P.Tag neutral；「有设置需要修正」自绘尺寸相近
  // 的标签（N1／SETTINGS-CONTRAST-01）——宿主 P.Tag warning 的 amber 文本直接落在
  // 浅色卡底上实测 2.15:1，达不到 4.5:1。自绘标签取 warn-tertiary 底，文字在
  // 浅色下与黑混合 40%（≈5:1）、深色下与白混合 35%（≈9.4:1），警告语义由文字与
  // 暖色底共同承载。自绘 .ats-group-mark 只剩字段级用途（「保存后将移除自定义值」
  // 标记，见 FieldShell）。
  + ".ats-group-invalid{flex:none;display:inline-flex;align-items:center;"
  + "padding:1px 6px;border-radius:6px;font-size:12px;line-height:1.5;"
  + "background:var(--dsw-alias-state-warn-tertiary);white-space:nowrap;"
  + "color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 60%,black)}"
  + "body[data-ds-dark-theme] .ats-group-invalid{"
  + "color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 65%,white)}"
  + ".ats-group-mark{flex:none;display:inline-flex;align-items:center;"
  + "padding:0 6px;border-radius:6px;font-size:11px;line-height:1.6;"
  + "background:var(--dsw-alias-interactive-bg-hover);"
  + "color:var(--dsw-alias-label-secondary);white-space:nowrap}"
  + ".ats-group-note{margin:0 0 8px;font-size:12px;line-height:1.5;"
  + "color:var(--dsw-alias-label-secondary)}"
  // 组级帮助区与组标题同左缘（需求 5.5：显示在组标题下方）；常驻组说明退役后
  // 组头下只剩这一块说明区。
  + ".ats-group-help{padding:0 14px 10px 34px}"
  // 组体同时挂 ats-group-region（设计 §4.1 保留现有类，供测试与探针按类名定位）与
  // ats-group-body，两条单类规则同特异度（0,1,0）：padding 只能由源序决出。B1 中
  // 排在后面的 .ats-group-region 就是这样把左右 14px 压成 0 0 8px 的。这里改用
  // 复合选择器（0,2,0）压过任一单类规则，内边距不再随规则书写顺序或样式表重排
  // 静默失效。
  + ".ats-group-region{padding:0 0 8px}"
  + ".ats-group-region.ats-group-body{padding:0 14px 6px;"
  + "border-top:.5px solid var(--dsw-alias-border-l2)}"
  + ".ats-group-card .ats-subgroup+.ats-subgroup,"
  + ".ats-group-body .ats-enum-field+.ats-subgroup{"
  + "border-top:.5px solid var(--dsw-alias-border-l2)}"
  // 工作指引与工具块的两个小标题（设计 6.2）改用与分组、待答子组同款的
  // .ats-subgroup-head，自带 10px 上内边距，箭头样式随 [aria-expanded] 规则生效。
  + ".ats-subgroup-head{display:flex;align-items:center;gap:6px;width:100%;"
  + "padding:10px 0 0;border:0;background:transparent;color:var(--dsw-alias-label-primary);"
  + "font:inherit;text-align:left;cursor:pointer}"
  + ".ats-subgroup-head:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid "
  + "var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));"
  + "outline-offset:-2px}"
  + ".ats-subgroup-title{font-size:13px;font-weight:500;line-height:1.5}"
  // 保存区定位块（设计 §5.5 保存区与定位）：阻止保存字段清单＋「转到第一个
  // 错误」按钮，紧邻保存动作、常驻表单尾。底色不用 `state-error-secondary`——
  // 那个令牌在深浅两主题都是不透明的 #f25a5a，正文与链接文字落在上面只有
  // 3.15:1 与 1.29:1（SETTINGS-CONTRAST-02）。改为在所在表面叠 8% 错误色、
  // 描边取半透明错误色，正文沿用 label-primary（宿主保证它对任意表面达标）；
  // 按钮文字浅色下向黑混合 20%（宿主 business-primary 对白底只有约 4.2:1），
  // 深色下保持原色（对深底约 5.5:1）。
  + ".ats-save-block{margin:12px 0 0;padding:10px 12px;"
  + "border-radius:8px;font-size:12px;line-height:1.5;"
  + "border:.5px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);"
  + "background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-save-block ul{margin:4px 0 8px;padding-left:18px}"
  + ".ats-save-block button{border:none;background:none;padding:0;"
  + "font:inherit;font-size:12px;line-height:1.5;cursor:pointer;"
  + "color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 80%,black);"
  + "text-decoration:underline}"
  + "body[data-ds-dark-theme] .ats-save-block button{"
  + "color:var(--dsw-alias-state-business-primary)}"
  // 设置卡外壳（设计 §5.5）：区标题（需求 5.7.4「异步工具设置」）与官方
  // SettingsForm 上下排布，间距照宿主插件详情页各分区的 12px；标题度量照宿主
  // 分区标题 `.sectionTitle`（14px／20px／500）。
  + ".ats-settings-form{display:flex;flex-direction:column;gap:12px}"
  + ".ats-settings-title{margin:0;font-size:14px;line-height:20px;font-weight:500;"
  + "color:var(--dsw-alias-label-primary)}"
  // 保存按钮位置固定（需求 5.4：保存区不随状态跳动）。官方 SettingsForm 的
  // 页脚是「失败说明（flex:1）＋保存按钮」一行：没有失败说明时按钮靠左，保存
  // 失败时被说明挤到最右。官方组件不收 className，这里按结构定位页脚——外壳里
  // 最后一个 div 是表单根，表单根的最后一个 div 是页脚（0.2.2-rc.1 至 rc.5
  // 同形）；宿主结构变化时这条规则自然失效，只是回到官方默认排布。
  + ".ats-settings-form > div:last-child > div:last-child{justify-content:flex-end;padding-top:8px}"
  // 保存成功提示（设计 6.4）：右对齐、13px 主要文字色，紧贴「保存」按钮上方；
  // 「仍有自定义值」的说明行（.ats-group-note）保持左对齐与现有样式。
  + ".ats-saved-note{text-align:right;margin:0 0 4px;font-size:13px;line-height:1.5;"
  + "color:var(--dsw-alias-label-primary)}"
  // 「查看原因」「查看详情」展开区（设计 2 A / 3 C）：错误码与原始诊断原样可选取、
  // 可换行；默认收起时只渲染隐藏的空区域（hidden 由元素属性控制）。
  + ".ats-why-region{margin:4px 0 0;padding:6px 8px;border-radius:6px;"
  + "background:var(--dsw-alias-bg-layer-3);font-size:12px;line-height:1.5;"
  + "color:var(--dsw-alias-label-secondary);min-width:0}"
  + ".ats-why-region p{margin:0 0 4px}"
  + ".ats-why-region p:last-child{margin-bottom:0}"
  + ".ats-why-code{display:block;user-select:text;white-space:pre-wrap;overflow-wrap:anywhere;"
  + "font-family:ui-monospace,Consolas,monospace;font-size:12px;line-height:1.5}"
  + ".ats-why-region code{user-select:text;white-space:pre-wrap;overflow-wrap:anywhere}"
  // 损坏项逐行显示（设计 3 B）：每个事实一个段落，行间距 2px；容器与段落同宽。
  + ".ats-repair-lines{display:flex;flex-direction:column;gap:2px;min-width:0}"
  + ".ats-repair-lines p{margin:0}"
  + ".ats-repair-lines code,.ats-repair-lines .ats-repair-value{user-select:text;white-space:pre-wrap;overflow-wrap:anywhere}"
  // 工作指引与工具块的条目（设计 6.3）：条目两列网格，标签跨两列、注记与状态行
  // 在文字列（第二列）；标签 13px 常规字重，与官方字段标签一致。
  + ".ats-guidance-check{display:grid;grid-template-columns:var(--ats-check-col) 1fr;"
  + "column-gap:8px;align-items:center;font-size:13px;font-weight:400;line-height:1.5;"
  + "color:var(--dsw-alias-label-primary);cursor:pointer}"
  + ".ats-guidance-check input[type='checkbox']{margin:0}"
  + ".ats-guidance-tool-item,.ats-guidance-guidance>div{display:grid;"
  + "grid-template-columns:var(--ats-check-col) 1fr;column-gap:8px;row-gap:2px;"
  + "align-items:start}"
  + ".ats-guidance-tool-item>*,.ats-guidance-guidance>div>*{grid-column:2;min-width:0}"
  + ".ats-guidance-tool-item>.ats-guidance-check,.ats-guidance-guidance>div>.ats-guidance-check"
  + "{grid-column:1 / -1}"
  // 六.9：只作用于本包详情页的 README 滚动容器，宿主定位点变化时规则自然失效。
  + "[data-plugin-detail=\"dsh-async-tools\"] [data-detail-document] > [role=\"region\"]"
  + "{max-height:min(320px,40vh)}"
  // 会话消息、工作流活动记录与 async_workflow 工具卡：只引用本表已用的宿主别名 token。
  + ".ats-chat-note{margin:8px 0;padding:8px 10px;border-radius:8px;"
  + "border:.5px solid var(--dsw-alias-border-l4);color:var(--dsw-alias-label-primary);"
  + "font-size:13px;line-height:1.5}"
  + ".ats-chat-note-title{font-weight:500;color:var(--dsw-alias-label-primary)}"
  + ".ats-chat-note-body{margin-top:4px;color:var(--dsw-alias-label-primary);"
  + "white-space:pre-wrap;overflow-wrap:anywhere}"
  + ".ats-chat-note-body p{margin:0 0 4px;white-space:pre-wrap}"
  + ".ats-workflow-run{margin:8px 0;padding:6px 10px;"
  + "border-left:2px solid var(--dsw-alias-border-l4);color:var(--dsw-alias-label-primary);"
  + "font-size:13px;line-height:1.5}"
  + ".ats-workflow-run-title{font-weight:500}"
  + ".ats-workflow-run-line{margin:2px 0;color:var(--dsw-alias-label-secondary);"
  + "white-space:pre-wrap;overflow-wrap:anywhere}"
  + ".ats-tool-row{margin:4px 0;border:.5px solid var(--dsw-alias-border-l4);border-radius:8px}"
  + ".ats-tool-row-line{display:flex;align-items:center;min-width:0}"
  + ".ats-tool-row-head{display:flex;align-items:center;gap:6px;width:100%;flex:1;min-width:0;"
  + "padding:6px 8px;box-sizing:border-box;border:none;background:none;font:inherit;"
  + "color:inherit;text-align:left;cursor:pointer}"
  + ".ats-tool-row-head:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);"
  + "outline-offset:-2px;border-radius:8px}"
  + ".ats-tool-row-title{font-weight:500;color:var(--dsw-alias-label-primary)}"
  + ".ats-tool-row-summary{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);"
  + "overflow:hidden;text-overflow:ellipsis;white-space:nowrap}"
  + ".ats-tool-row-state{flex:none;color:var(--dsw-alias-label-secondary)}"
  + ".ats-tool-row-inspect{flex:none;margin:0 8px 0 0;padding:2px 6px;min-height:24px;"
  + "box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l4);border-radius:6px;"
  + "background:none;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;"
  + "cursor:pointer}"
  + ".ats-tool-row-inspect:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);"
  + "outline-offset:-2px}"
  + ".ats-tool-row-body{margin:0;padding:0 8px 8px;color:var(--dsw-alias-label-primary);"
  + "font-size:13px;line-height:1.5}"
  + ".ats-tool-row-body p{margin:0 0 4px;white-space:pre-wrap;overflow-wrap:anywhere}"
  + ".ats-tool-row-io-label{margin:4px 0 2px;font-size:12px;"
  + "color:var(--dsw-alias-label-secondary)}"
  + ".ats-tool-row-pre{margin:0 0 4px;padding:4px 6px;border-radius:6px;"
  + "background:var(--dsw-alias-bg-layer-3);font-size:12px;line-height:1.45;"
  + "white-space:pre-wrap;overflow-wrap:anywhere}"

if (typeof document !== "undefined" && document.getElementById("dsh-async-tools-enum-style") === null) {
  var styleEl = document.createElement("style");
  styleEl.id = "dsh-async-tools-enum-style";
  styleEl.textContent = ENUM_CSS;
  document.head.appendChild(styleEl);
}

/**
 * 统一字段壳（设计 §5.5）：19 个普通字段共用——label 行（标签 + 带圈问号帮助按钮 +
 * 覆盖徽标）、控件本体、说明/错误行、展开区（仅展开时渲染）。控件本体四形态：
 * 布尔 = 自绘 role="switch" 按钮（UI-SETTINGS-AX：官方 P.Switch 不收
 * id/aria-describedby，关联自绘）；枚举 = 原生 select；数值 = input
 * （`inputMode="numeric"`）；文本 = input。度量逐项照官方 `fields.module.css`
 *（见 ENUM_CSS 头注；开关另照官方 primitives 药丸＋滑块）。
 *
 * 帮助开合是**组件局部 state**（设计 §5.5 状态隔离）：`useState(false)`，按钮
 * `type="button"`、onClick 只调 `setHelpOpen`——不触碰草稿模型、不动保存、不调
 * mutate。重渲按组件类型 + key 复用，开合状态在草稿键入/保存/语言切换时保留。
 *
 * 缺键回退（设计 §5.5）：`help` 缺席（undefined/空/裸键名）不渲染帮助按钮；
 * `hint` 缺席时说明行（含毫秒读数）整体退场，不渲染空段——宁可少按钮不开空区域。
 *
 * @param {object} props - 字段文案与状态 + 控件形态（`flag`/`options`/`numeric`）。
 * @returns {object} React 元素。
 */
function helpToggle(open, setOpen) {
  return {
    onClick: function () { setOpen(!open); },
    onKeyDown: function (event) {
      if (event.key === "Escape" && open) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        setOpen(false);
      }
    }
  };
}

function FieldShell(props) {
  var helpOpenState = React.useState(false);
  var helpOpen = helpOpenState[0];
  var setHelpOpen = helpOpenState[1];
  var messageId = props.id + "-message";
  var invalidId = props.id + "-invalid";
  var factId = props.factId === undefined ? props.id + "-fact" : props.factId;
  var helpId = props.id + "-help";
  // 留空说明（设计 6.7）在说明段之后单独成段，不并入读数段：`extraHint` 由
  // 字段装配给出，id 进 aria-describedby，读屏单独读到这一段。
  var extraHint = typeof props.extraHint === "string" && props.extraHint !== "" ? props.extraHint : null;
  var extraHintId = props.id + "-note";
  // 消息区三行并存：非法原因行（红、aria-invalid、独立 id）、需修复原值行
  //（CFG-STARTUP-RECOVERY-022，批准原文）与常驻说明/读数行。原因行只在有批准
  // 原文时渲染（没有原文的类别不渲染空段落、也不拿原值当原因）；非法标记仍在
  // 控件/块上。described 先指错误行，再指原值行，最后是说明行。
  var helpButton = props.help === undefined ? null : (function () {
    var toggle = helpToggle(helpOpen, setHelpOpen);
    return React.createElement("button", {
      type: "button",
      className: "ats-help-button",
      "aria-label": props.helpA11y,
      "aria-expanded": helpOpen,
      "aria-controls": helpId,
      onClick: toggle.onClick,
      onKeyDown: toggle.onKeyDown
    }, React.createElement(P.IconQuestionOutlineRegular, { size: 14 }));
  })();
  // 常驻说明按空行分段时，各段 id 为 `-message`、`-message-1`…，describedby
  // 必须把每段都关联上（已知限制段不是装饰，读屏也要能读到）。降级期非毫秒
  // 字段的说明是数组 `[说明?, 换行?, 生效段, …]`：有说明文本时同样先分段（需求
  // 5.7.5 的「已知限制」在两档降级下也独占一段），其余内容（换行、生效段、输入段）
  // 并入末段；没有说明文本的数组（四个共用组说明的等待范围字段）只有一段
  // ——承载读数行。段数＝说明段数（无说明则算 1 段承载其余内容）。
  var hintText = props.hint !== undefined && Array.isArray(props.hint) && typeof props.hint[0] === "string"
    ? props.hint[0] : (typeof props.hint === "string" ? props.hint : undefined);
  var hintParagraphs = hintText === undefined ? [] : hintText.split("\n\n");
  var hintRest = Array.isArray(props.hint) ? (hintText === undefined ? props.hint : props.hint.slice(1)) : null;
  var hintParagraphCount = props.hint === undefined ? 0
    : hintParagraphs.length + (hintRest !== null && hintParagraphs.length === 0 ? 1 : 0);
  var hintIds = [];
  for (var hintIndex = 0; hintIndex < hintParagraphCount; hintIndex += 1) {
    hintIds.push(hintIndex === 0 ? messageId : messageId + "-" + hintIndex);
  }
  var hasInvalidRow = props.invalid === true && props.invalidLabel !== undefined;
  var hasFactRow = typeof props.needsFix === "string" && props.needsFix !== "";
  // 保存进行中的锁（TOKEN-SAVE-LOCK-022）：保持可聚焦，用 aria-disabled 表达，
  // 并由事件层拦下点按；说明行用已批准的 `saving` 原文，不自行补句。
  var saveLockNote = props.saveLock === true && typeof props.saveLockLabel === "string"
    ? props.saveLockLabel : null;
  var saveLockId = props.id + "-save-lock";
  var described = [
    props.policyId,
    hasInvalidRow ? invalidId : null,
    hasFactRow ? factId : null,
    saveLockNote === null ? null : saveLockId,
    ...hintIds,
    extraHint === null ? null : extraHintId,
    helpOpen ? helpId : null
  ].filter(function (part) { return part !== null; }).join(" ");
  var control;
  if (props.flag === true) {
    // 布尔开关自绘（UI-SETTINGS-AX，设计 §5.4/§5.5）：role="switch" 按钮 + `id`
    //（壳上 label `for` 绑定）+ `aria-label` + `aria-describedby` + `aria-invalid`。
    // 坏值态（format 返回空文本）保持 switch 角色：`aria-checked` 反映生效值
    //（只允许 true/false），点击从生效值出发（第一次点击保存其反面）；正常态
    // 仍从草稿文本出发。坏值态的告警描边与中性滑块由 aria-invalid 样式承担。
    var badValue = props.text === "";
    var checked = badValue ? props.effective === true : props.text === "true";
    control = React.createElement("button", {
      type: "button",
      role: "switch",
      id: props.id,
      className: "ats-switch",
      "aria-checked": checked,
      "aria-label": props.label,
      "aria-invalid": props.invalid === true || badValue ? true : undefined,
      "aria-describedby": described === "" ? undefined : described,
      "aria-disabled": props.saveLock === true ? "true" : undefined,
      disabled: props.disabled,
      onClick: function () {
        if (props.saveLock === true) return;
        var from = badValue ? props.effective === true : props.text === "true";
        props.onEdit(from ? "false" : "true");
      }
    }, React.createElement("span", { className: "ats-switch-thumb" }));
  } else if (props.options !== undefined) {
    control = React.createElement("select", {
      id: props.id,
      className: "ats-enum-select",
      "aria-invalid": props.invalid === true ? true : undefined,
      "aria-describedby": described === "" ? undefined : described,
      value: props.text,
      disabled: props.disabled,
      onChange: function (event) { props.onEdit(event.target.value); }
    }, props.options.map(function (option) {
      return React.createElement("option", { key: option, value: option },
        props.optionLabel(option));
    }));
  } else {
    control = React.createElement("input", {
      id: props.id,
      className: "ats-value-input",
      inputMode: props.numeric === true ? "numeric" : undefined,
      "aria-invalid": props.invalid === true ? true : undefined,
      "aria-describedby": described === "" ? undefined : described,
      value: props.text,
      disabled: props.disabled,
      onChange: function (event) { props.onEdit(event.target.value); }
    });
  }
  // 元素 key 在父级 createElement 上（makeFieldNodes 传 `key: field.key`）——
  // 真实 React 靠它对同函数的多个实例做「相同组件类型 + 相同 key → 复用局部 state」，
  // 草稿键入/保存/语言切换的重渲不丢帮助开合状态（设计 §5.5）。
  return React.createElement("div", { className: "ats-enum-field" },
    React.createElement("div", { className: "ats-enum-head" },
      React.createElement("div", { className: "ats-enum-labelGroup" },
        // 四形态统一 label `for`/控件 `id` 绑定（§5.4）：布尔开关也有 id——
        // 点击可见标签即聚焦/激活开关（label 关联对 labelable 的 button 生效）。
        React.createElement("label", { className: "ats-enum-label", htmlFor: props.id }, props.label),
        helpButton),
      props.controls),
    control,
    saveLockNote === null ? null : React.createElement("p", {
      id: saveLockId,
      className: "ats-enum-message ats-save-lock"
    }, saveLockNote),
    hasInvalidRow ? React.createElement("p", {
      id: invalidId,
      className: "ats-enum-message",
      "aria-invalid": true
    }, props.invalidLabel) : null,
    hasFactRow ? React.createElement("p", {
      id: factId,
      className: "ats-enum-message ats-field-fact"
    }, props.needsFix) : null,
    // 常驻说明按空行分段落渲染：目标继续的「说明＋已知限制」是两段并列原文，
    // 其余字段仍是一段；数组说明（毫秒字段，或降级期带读数的非毫秒字段）先按
    // 说明文本分段，其余内容（换行、生效段、输入段）并入**末段**——没有说明
    // 文本时那一段就是读数行本身。每段 id 都进 aria-describedby（见上方组装）。
    // 留空说明（设计 6.7）由 extraHint 另起一段，不并入读数段。
    props.hint !== undefined ? hintParagraphs.map(function (paragraph, index) {
      var last = index === hintParagraphs.length - 1;
      return React.createElement("p", {
        key: "p" + index,
        id: index === 0 ? messageId : messageId + "-" + index,
        className: "ats-enum-message"
      }, last && hintRest !== null ? [paragraph].concat(hintRest) : paragraph);
    }).concat(hintRest !== null && hintParagraphs.length === 0 ? [React.createElement("p", {
      key: "rest",
      id: messageId,
      className: "ats-enum-message"
    }, hintRest)] : []) : null,
    extraHint === null ? null : React.createElement("p", {
      key: "extra-hint",
      id: extraHintId,
      className: "ats-enum-message"
    }, extraHint),
    helpOpen && props.help !== undefined ? React.createElement("div", {
      id: helpId,
      role: "region",
      "aria-label": props.helpA11y,
      className: "ats-help-region"
    }, String(props.help).split("\n\n").map(function (paragraph, index) {
      return React.createElement("p", { key: index }, paragraph);
    })) : null);
}

/**
 * 原始诊断的统一展开入口（设计 2 A.2 / 3 C）：lines 为要原样显示的诊断行
 * （错误码、原始消息、位置键名等），每行一个 <code>，可选取、可换行。
 * 全部为空时不渲染任何节点（设计 N5），不留点开为空的按钮。
 */
function WhyDetails(props) {
  var openState = React.useState(false);
  var open = openState[0];
  var setOpen = openState[1];
  var lines = Array.isArray(props.lines) ? props.lines.filter(function (line) {
    return line !== undefined && line !== null && String(line) !== "";
  }) : [];
  if (lines.length === 0) return null;
  var panelId = (props.controlsId || "ats-why") + "-why";
  return React.createElement(React.Fragment, null,
    React.createElement("button", {
      type: "button", className: "ats-enum-reset",
      "aria-expanded": open,
      "aria-controls": panelId,
      "aria-label": props.nameLabel,
      onClick: function () { setOpen(!open); }
    }, props.label),
    React.createElement("div", {
      id: panelId, role: "region", "aria-label": props.nameLabel,
      className: "ats-why-region" + (props.regionClassName ? " " + props.regionClassName : ""),
      hidden: !open
    }, open ? lines.map(function (line, index) {
      return React.createElement("code", { key: index, className: "ats-why-code" }, String(line));
    }) : null));
}
/**
 * 从 describe 快照的值层（value/user/base）里取 settings 子树的内容
 * （设计 §5.1：20 字段全部展平在 `settings` 键下）。
 *
 * 防御回退：`settings` 键缺席时把该层本身当字段层用（快照值层整体缺席的
 * 部署形态不因此抛错，座位/语言回退默认值——同 `readConfig` 的口径）。
 * @param {object|undefined} layer - describe 快照的某一值层。
 * @returns {object} 该层的 settings 字段内容（缺席为空对象）。
 */
function settingsLayerOf(layer) {
  if (layer === undefined || layer === null) return {};
  if (typeof layer !== "object" || Array.isArray(layer)) return {};
  if (layer.settings !== undefined && layer.settings !== null) {
    var inner = layer.settings;
    // 非对象 settings（启动持久值整体损坏）不做逐字段投影：返回空对象，坏值
    // 本身由 `issues`（服务端或页面侧检测）与卡级原值行呈现，避免把数组/字符串
    // 当成字段层乱读。
    if (typeof inner !== "object" || Array.isArray(inner)) return {};
    return inner;
  }
  return layer;
}

/**
 * 会话、回放和设置卡共用已核实的运行语言，不读取尚未生效的编辑层。
 * @param {object|undefined} snapshot - 本包运行快照。
 * @returns {string} `"auto" | "zh" | "en"`。
 */
function uiLangOf(snapshot) {
  var lang = snapshot?.confirmed || snapshot?.ordinaryConfirmed ? snapshot.settings?.uiLang : undefined;
  return lang === "zh" || lang === "en" ? lang : "auto";
}

/**
 * 选文案函数（需求 §5.3）：`"auto"` 用宿主 locale 的 `props.t`（现行行为）；`"zh"` / `"en"` 用本包
 * 自己的词典——宿主语言是**全局**偏好，本包不得调 `locale.setLocale`，只能自己选表。
 * 缺键回退宿主 `t`，这样新词条漏加也不会渲染成空白。
 * @param {string} uiLang - 生效的语言开关值。
 * @param {Function} hostT - 槽位传入的宿主翻译函数。
 * @returns {Function} `(key) => string`。
 */
function makeTranslator(uiLang, hostT) {
  if (uiLang !== "zh" && uiLang !== "en") return hostT;
  var dict = DICTIONARIES[uiLang];
  return function (key) {
    return dict[key] !== undefined ? dict[key] : hostT(key);
  };
}

function projectCardState(model, runtime, plan, preview, specs, editable) {
  var effective = runtime.confirmed || runtime.ordinaryConfirmed ? { ...runtime.settings } : {};
  if (!runtime.goalConfirmed) delete effective.agentManageGoal;
  var state = {
    uiLang: uiLangOf(runtime), fields: {}, effective: effective, runtime: runtime,
    userHas: {}, planEntries: {}, fieldDirty: {}, plan: plan,
    issues: runtime.issues || [], issueByKey: {}, corrupt: false,
    toolStatus: runtime.toolStatus || {},
    fixLocations: runtime.fixLocations, nextValue: { ...editable }
  };
  state.nestedIssues = collectNestedIssues(runtime);
  if (preview) {
    var knownNested = new Set(state.nestedIssues.map(function (issue) { return issue.issueId; }));
    for (var extraNested of collectNestedIssues({ issues: preview.issues })) {
      if (!knownNested.has(extraNested.issueId)) state.nestedIssues.push(extraNested);
    }
  }
  state.itemsByPath = new Map(plan.map(function (item) { return [pathKey(item.path), item]; }));
  for (var key of Object.keys(runtime.user || {})) state.userHas[key] = true;
  for (var issue of state.issues) {
    if (Array.isArray(issue.path)) continue;
    if (issue.key === null) state.corrupt = true;
    else {
      state.issueByKey[issue.key] ??= issue;
      state.nextValue[issue.key] = issue.raw;
    }
  }
  for (var item of plan) {
    state.fieldDirty[item.field] = true;
    if (item.nested) {
      state.fieldDirty.guidanceAndTools = true;
      state.planEntries.guidanceAndTools = item.op.op === "clearPresets" ? "unset" : "set";
      continue;
    }
    state.planEntries[item.field] = item.op?.op || "invalid";
    if (item.op?.op === "set") state.nextValue[item.field] = item.op.value;
  }
  state.clearRoot = state.planEntries.settings === "unset";
  state.previewPending = !preview && plan.some(needsPreview);
  if (preview) state.nextValue = preview.settings;
  else {
    // 顶层损坏值按原样保留，直到草稿或预演给出合法下一值；否则归一化会把
    // 非法原值换成默认对象，页面便看不见仍待修复的持久坏值。
    if (!(state.issueByKey.guidanceAndTools && guidanceToolsProblem(state.nextValue.guidanceAndTools) !== null)) {
      var draft = normalizeGuidanceTools(state.nextValue.guidanceAndTools);
      for (var change of plan) if (change.nested && change.op.op === "set") applyLeaf(draft, change.path, change.op.value);
      state.nextValue.guidanceAndTools = draft;
    }
  }
  for (var field of FIELDS) {
    key = field.key;
    var entry = model.field(key);
    if (key === "guidanceAndTools") entry.text = specs[key].format(state.nextValue[key]);
    else if (state.planEntries[key] === "unset" || (state.clearRoot && !state.planEntries[key])) {
      entry.text = specs[key].format(preview ? preview.settings[key] : editable?.[key]);
    } else if (!state.planEntries[key]) {
      entry.text = specs[key].format(editable?.[key]);
    }
    state.fields[key] = entry;
  }
  state.clientIssues = preview ? preview.issues : runtime.settings ? clientIssues(state.nextValue) : [];
  state.clientIssues = state.clientIssues.concat(preview ? [] : state.nestedIssues.filter(function (issue) {
    return !plan.some(function (item) { return item.nested && pathKey(item.path) === pathKey(issue.path); });
  }));
  state.blockingKeys = blockingKeysOf(state);
  return state;
}

/** JSON 可读判据（`JSON.stringify` 不返回 undefined 即视为可读）。 */
function rawJsonReadable(value) {
  try { return JSON.stringify(value) !== undefined; } catch (error) { return false; }
}

/** 经营收后的坏值渲染文本（`JSON.stringify`；字符串带引号、对象数组为 JSON）。 */
function rawDisplayText(value) {
  try {
    var text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch (error) {
    return String(value);
  }
}

// 「当前适用：{预设列表}」「保存后适用：{预设列表}」在占位处切开：前缀一段、名单一段，
// 段落内用两段 span 配两列网格让名单折行悬挂对齐（设计 5 C；不在 <p> 里放 <div>）。
function splitListCopy(text) {
  var marker = "{预设列表}";
  var at = typeof text === "string" ? text.indexOf(marker) : -1;
  if (at === -1) return { prefix: text, names: "" };
  return { prefix: text.slice(0, at), names: text.slice(at + marker.length) };
}
function listCopyNode(split, names) {
  return React.createElement("span", { className: "ats-list-copy" },
    React.createElement("span", { className: "ats-list-prefix" }, split.prefix),
    React.createElement("span", { className: "ats-list-names" }, names));
}
// 原值/生效值超过 60 个字符时折叠，全文经按钮展开（设计 3 D）。leafText 的标量短句
// 也走这里：长度按显示文本算，短句原样返回。
var READOUT_FOLD_AT = 60;
function readoutText(text) {
  var string = text === undefined || text === null ? "" : String(text);
  return string.length > READOUT_FOLD_AT ? string.slice(0, READOUT_FOLD_AT) + "…" : string;
}
function splitTemplatePlaceholder(template) {
  var text = typeof template === "string" ? template : "";
  var match = /\{[^}]+\}/.exec(text);
  if (match === null) return { prefix: text, suffix: "" };
  return { prefix: text.slice(0, match.index), suffix: text.slice(match.index + match[0].length) };
}
// 折叠值组件：未展开时显示截断文本，展开后显示全文 <code>（可选取）。
function FoldReadout(props) {
  var openState = React.useState(false);
  var open = openState[0];
  var setOpen = openState[1];
  var full = props.text === undefined || props.text === null ? "" : String(props.text);
  var parts = splitTemplatePlaceholder(props.template);
  return React.createElement(React.Fragment, null,
    parts.prefix,
    open ? React.createElement("code", null, full)
      : React.createElement("span", { className: "ats-repair-value" }, readoutText(full)),
    parts.suffix,
    React.createElement("button", {
      type: "button", className: "ats-enum-reset",
      "aria-expanded": open,
      // 展开内容就地替换截断文本，没有独立面板可指向，所以只补可访问名称
      // （设计 3 D；与 WhyDetails 的 aria-label 一致）。
      "aria-label": props.label,
      onClick: function () { setOpen(!open); }
    }, props.label));
}
// 一个事实段落（原值 / 生效值）：短文本直接入模板，长文本走折叠组件。
function repairFactNode(keyName, template, text, showLabel) {
  var full = text === undefined || text === null ? "" : String(text);
  if (full.length <= READOUT_FOLD_AT) {
    return React.createElement("p", { key: keyName },
      template.replace(/\{[^}]+\}/, function () { return full; }));
  }
  return React.createElement("p", { key: keyName },
    React.createElement(FoldReadout, { template: template, text: full, label: showLabel }));
}


/**
 * 页面侧判据（与服务端判据源同判据，设计 §5.6）：对**完整下一值**逐键求值，
 * 返回 `{key, kind, raw, rawReadable, peers?}` 列表；只供阻止保存与页面原因
 * 文案，不替代服务端 `issues` 的启动明细。条目顺序与服务端一致：冲突 → 数值 →
 * 枚举/jobKind/provider → 布尔 → 名单 → 工作指引 → jobKindEmpty；`kind` 取值同表
 *（布尔类型错也是 `type`）。
 * @param {object} value - `nextValueOf` 的产物。
 * @returns {object[]} 坏值条目（空数组＝合法）。
 */
function clientIssues(value) {
  var issues = [];
  var readable = function (candidate) { return rawJsonReadable(candidate); };
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [{
      key: null, kind: "corrupt", raw: value, rawReadable: readable(value),
      message: "settings must be an object"
    }];
  }
  var i;
  for (i = 0; i < CHAIN_PAIRS.length; i += 1) {
    var leftKey = CHAIN_PAIRS[i][0];
    var rightKey = CHAIN_PAIRS[i][1];
    var left = value[leftKey];
    var right = value[rightKey];
    if (typeof left === "number" && Number.isFinite(left)
      && typeof right === "number" && Number.isFinite(right) && left > right) {
      issues.push({
        key: leftKey, kind: "conflict", raw: left, rawReadable: readable(left), peers: [rightKey]
      }, {
        key: rightKey, kind: "conflict", raw: right, rawReadable: readable(right), peers: [leftKey]
      });
    }
  }
  for (i = 0; i < FIELDS.length; i += 1) {
    var field = FIELDS[i];
    if (isNumericField(field) !== true) continue;
    var numeric = value[field.key];
    if (typeof numeric !== "number" || !Number.isFinite(numeric)) {
      issues.push({ key: field.key, kind: "type", raw: numeric, rawReadable: readable(numeric) });
      continue;
    }
    if (INTEGER_FIELDS[field.key] === true && !Number.isInteger(numeric)) {
      issues.push({ key: field.key, kind: "type", raw: numeric, rawReadable: true });
      continue;
    }
    if (numeric > FIELD_MAX[field.key] || numeric < FIELD_MIN[field.key]) {
      issues.push({ key: field.key, kind: "range", raw: numeric, rawReadable: true });
    }
  }
  for (i = 0; i < FIELDS.length; i += 1) {
    field = FIELDS[i];
    if (field.options === undefined) continue;
    var enumValue = value[field.key];
    if (typeof enumValue !== "string" || field.options.indexOf(enumValue) === -1) {
      issues.push({ key: field.key, kind: "type", raw: enumValue, rawReadable: readable(enumValue) });
    }
  }
  if (typeof value.jobKind !== "string") {
    issues.push({ key: "jobKind", kind: "type", raw: value.jobKind, rawReadable: readable(value.jobKind) });
  }
  if (typeof value.subagentProvider !== "string") {
    issues.push({
      key: "subagentProvider", kind: "type", raw: value.subagentProvider,
      rawReadable: readable(value.subagentProvider)
    });
  }
  for (i = 0; i < FIELDS.length; i += 1) {
    field = FIELDS[i];
    if (field.flag !== true) continue;
    if (typeof value[field.key] !== "boolean") {
      // 布尔类型错的 kind 同为 type（设计 §4.6：与服务端回执同取值）。
      issues.push({ key: field.key, kind: "type", raw: value[field.key], rawReadable: readable(value[field.key]) });
    }
  }
  var listKind = null;
  var bound = value.boundPresets;
  if (!Array.isArray(bound)) listKind = "list";
  else if (bound.some(function (id) { return typeof id !== "string" || id.length === 0; })) listKind = "emptyId";
  else if (new Set(bound).size !== bound.length) listKind = "duplicateId";
  if (listKind !== null) {
    issues.push({ key: "boundPresets", kind: listKind, raw: bound, rawReadable: readable(bound) });
  }
  if (guidanceToolsProblem(value.guidanceAndTools) !== null) {
    issues.push({
      key: "guidanceAndTools", kind: "shape", raw: value.guidanceAndTools,
      rawReadable: readable(value.guidanceAndTools)
    });
  }
  if (value.jobKind === "") {
    issues.push({ key: "jobKind", kind: "jobKindEmpty", raw: "", rawReadable: true });
  }
  return issues;
}

/**
 * 阻止保存的字段清单（设计 §5.6）：当前草稿非法字段 ∪ 持久坏值中 `nextValue`
 * 仍不合法的键，按 FIELDS 序。服务端 `issues` 只提供 `kind`／`raw`／`peers`
 * 文案，不作成员判据（否则修好字段后清单永不清空）；也不能只取 `clientIssues`
 * （未保存的非法草稿会从清单消失）。
 * @param {object} state - `projectCardState` 的中间状态。
 * @returns {string[]} 字段键。
 */
function blockingKeysOf(state) {
  var clientKeys = {};
  for (var i = 0; i < state.clientIssues.length; i += 1) {
    var issue = state.clientIssues[i];
    if (issue !== null && typeof issue === "object" && typeof issue.key === "string") {
      clientKeys[issue.key] = true;
    }
  }
  var keys = [];
  for (var fi = 0; fi < FIELDS.length; fi += 1) {
    var key = FIELDS[fi].key;
    var fieldState = state.fields[key];
    if (fieldState !== undefined && fieldState.invalid === true) keys.push(key);
    else if (clientKeys[key] === true) keys.push(key);
  }
  return keys;
}

/**
 * 持久坏值在**完整下一值**里的页面侧条目（设计 §5.6）：`undefined`＝该字段的
 * 下一值已合法（未持久坏，或用户已改成合法草稿／清到合法回退值）。
 * @param {object} state - `projectCardState` 的投影状态。
 * @param {string} key - 字段键。
 * @returns {object|undefined} `clientIssues(nextValue)` 里该键的条目。
 */
function nextIssueOf(state, key) {
  if (state === null || state === undefined || !Array.isArray(state.clientIssues)) return undefined;
  for (var i = 0; i < state.clientIssues.length; i += 1) {
    var issue = state.clientIssues[i];
    if (issue !== null && typeof issue === "object" && issue.key === key) return issue;
  }
  return undefined;
}

/**
 * 持久坏值仍未修复：字段在完整下一值里仍是坏值。字段行的 issue 标记与保存区
 * 阻止清单**同源**（设计 §5.2 末条）——用户把坏字段改成合法草稿后下一值合法，
 * 本判据为假，issue 的 `aria-invalid`、原因行与组标记随之退场（草稿非法由草稿
 * 错误通道另标）；原值行与生效读数另按服务端回执去留，不随草稿消失。
 * @param {object} state - `projectCardState` 的投影状态。
 * @param {string} key - 字段键。
 * @returns {boolean} 下一值仍不合法为 true。
 */
function persistentBlockedOf(state, key) {
  return nextIssueOf(state, key) !== undefined;
}

/**
 * 整体损坏的显示标记（设计 §5.2）：持久层不可用时，没有草稿的字段统一显示
 * 空控件并带 `aria-invalid`——卡级问题在字段位的呈现，不等于逐字段阻止保存
 * （阻止清单另按下一值判定）；字段有草稿（含合法草稿）时让位给草稿呈现。
 * @param {object} state - `projectCardState` 的投影状态。
 * @param {string} key - 字段键。
 * @returns {boolean}
 */
function corruptFieldMark(state, key) {
  return state !== null && state !== undefined && state.corrupt === true && !state.clearRoot && !state.userHas?.[key]
    && (state.planEntries === undefined
      || !Object.prototype.hasOwnProperty.call(state.planEntries, key));
}

var ENABLED_PATH = ["settings", "guidanceAndTools", "enabled"];
var PRESETS_PATH = ["settings", "guidanceAndTools", "presets"];
function pathKey(path) { return JSON.stringify(path); }
function pathId(path) { return "ats-setting-" + encodeURIComponent(pathKey(path)); }
function controlId(path) { return pathId(path) + "-control"; }
function clientNestedIssue(issue) {
  if (issue === null || typeof issue !== "object" || Array.isArray(issue)
    || !Array.isArray(issue.path) || issue.path.some(function (part) { return typeof part !== "string"; })
    || typeof issue.issueId !== "string" || issue.issueId === "") return null;
  var out = Object.assign({}, issue);
  if (out.path[0] !== "settings") out.path = ["settings"].concat(out.path);
  if (typeof out.key !== "string" && out.key !== null) out.key = out.path[1] ?? null;
  if (typeof out.message !== "string") out.message = typeof issue.reason === "string" ? issue.reason : "";
  var hasRaw = Object.prototype.hasOwnProperty.call(issue, "raw");
  var hasOriginal = Object.prototype.hasOwnProperty.call(issue, "original");
  if (typeof out.rawReadable !== "boolean") {
    out.rawReadable = hasRaw ? rawJsonReadable(issue.raw)
      : hasOriginal ? rawJsonReadable(issue.original) : false;
  }
  if (!hasRaw && hasOriginal && out.rawReadable) out.raw = issue.original;
  return out;
}
// `state()` 的 `issues` 已带嵌套明细；顶层 `nestedIssues` 是 fieldInfo 产物。两者合并，
// 以同一 `issueId` 去重，保留 issue 里的可展示性与原文。
function collectNestedIssues(runtime) {
  var out = [];
  var byId = new Map();
  function add(issue) {
    var rec = clientNestedIssue(issue);
    if (rec === null) return;
    var previous = byId.get(rec.issueId);
    if (previous === undefined) {
      byId.set(rec.issueId, rec);
      out.push(rec);
      return;
    }
    if (!previous.message && rec.message) previous.message = rec.message;
    if (previous.key === undefined && rec.key !== undefined) previous.key = rec.key;
    if (previous.invalidIndices === undefined && rec.invalidIndices !== undefined) previous.invalidIndices = rec.invalidIndices;
    if (previous.canUnset === undefined && rec.canUnset !== undefined) previous.canUnset = rec.canUnset;
    if (!previous.unsetReason && rec.unsetReason) previous.unsetReason = rec.unsetReason;
    if (!previous.source && rec.source) previous.source = rec.source;
  }
  var issues = Array.isArray(runtime?.issues) ? runtime.issues : [];
  for (var issue of issues) add(issue);
  var nested = Array.isArray(runtime?.nestedIssues) ? runtime.nestedIssues : [];
  for (var entry of nested) add(entry);
  return out;
}
function isLeaf(path) {
  return pathKey(path) === pathKey(ENABLED_PATH) || (path.length === 6 && path[0] === "settings"
    && path[1] === "guidanceAndTools" && path[2] === "presets" && typeof path[3] === "string" && path[3] !== ""
    && (path[4] === "guidance" ? GUIDANCE_IDS.includes(path[5]) : path[4] === "tools" && GUIDANCE_TOOL_KEYS.includes(path[5])));
}
function readLeaf(settings, path) {
  var value = settings;
  for (var i = 1; i < path.length; i++) {
    if (i === 5 && path[4] === "guidance" && Array.isArray(value)) return value.includes(path[i]);
    if (value == null || !Object.hasOwn(value, path[i])) return undefined;
    value = value[path[i]];
  }
  return value;
}
function applyLeaf(draft, path, value) {
  if (!isLeaf(path)) return;
  if (path.length === 3) { draft.enabled = value; return; }
  var entry = guidanceToolEntryOf(draft, path[3]);
  if (path[4] === "tools") entry.tools[path[5]] = value;
  else entry.guidance = GUIDANCE_IDS.filter(function (id) { return id === path[5] ? value : entry.guidance.includes(id); });
  draft.presets[path[3]] = entry;
}
function leafDefaultOf(path) {
  if (pathKey(path) === pathKey(ENABLED_PATH)) return false;
  if (path[4] === "tools" && path[5] === "schedule") return "none";
  return false;
}
function needsPreview(item) { return item.nested || item.op?.op === "unset"; }
function fieldAccess(view, path) {
  var id = pathKey(path);
  var known = view.fields?.find(function (field) { return pathKey(field.path) === id; });
  if (known) return known;
  if (path.length === 6 && view.newPreset) return { ...view.newPreset, path: path, custom: false, canUnset: false };
  if (pathKey(PRESETS_PATH) === id) return { canUnset: view.canClearPresets, writeLayer: view.writeLayer };
}
function policyOf(state, path, issue) {
  var runtime = state.runtime || {};
  var access = fieldAccess(runtime, path);
  var field = path[1] || "settings";
  var result = { path: path, custom: path.length === 2 && !!state.userHas?.[field], source: runtime.sources?.[field],
    writeLayer: runtime.writeLayer, ...access };
  var id = pathKey(path);
  var damage = issue || state.nestedIssues?.find(function (i) { return pathKey(i.path) === id; });
  if (damage) Object.assign(result, { source: damage.source, canUnset: damage.canUnset,
    custom: ["profile", "home"].includes(damage.source), unsetReason: damage.unsetReason });
  // 整份 `settings` 的可清除性只看根层能否整体取消；损坏条目未必带 source，
  // 不能因此把「清除自定义值：整份设置」藏掉（设计 3 E）。
  if (path.length === 1) {
    result.custom = !!state.canClearRoot || !!access?.custom;
    result.canUnset = !!state.canClearRoot;
    result.unsetReason = access?.unsetReason ?? result.unsetReason;
    result.source = access?.source ?? result.source;
  }
  var batch = id === pathKey(PRESETS_PATH) && state.itemsByPath?.get(id)?.op?.op === "clearPresets";
  var problem = state.saveFeedback?.errorIssues?.find(function (i) {
    return (i.path ? pathKey(i.path) === id || batch && i.path[1] === "guidanceAndTools" && i.path[2] === "presets"
      : path.length <= 2 && i.key === field)
      && ["cross-layer", "position", "multiple", "restore", "unknown", "readonly", "overridden"].includes(i.kind);
  });
  if (problem) {
    var operation = state.itemsByPath?.get(id)?.op?.op === "set" ? "Set" : "Unset";
    result["can" + operation] = false;
    result[operation.toLowerCase() + "Reason"] = problem.kind;
    if (pathKey(path) === pathKey(PRESETS_PATH)) result.custom = true;
    if (problem.source) result.source = problem.source;
  }
  return result;
}
function isRestricted(state, path) {
  return !!state.restricted?.some(function (item) { return pathKey(item.path) === pathKey(path); });
}
function pathLabel(path, t, includeId) {
  if (path.length === 1) return t("settingsWhole");
  if (path[1] !== "guidanceAndTools") return t(FIELD_BY_KEY[path[1]].label);
  if (path[2] === "enabled") return t("guidance.enabled");
  var label = t("group.guidanceAndTools");
  if (path[4] === "guidance") label = GUIDANCE_IDS.includes(path[5]) ? t("guidance." + path[5] + ".label") : t("guidance.sub.guidance");
  if (path[4] === "tools") label = !GUIDANCE_TOOL_KEYS.includes(path[5]) ? t("guidance.sub.tools")
    : t(path[5] === "schedule" ? "guidance.tool.schedule.title" : "guidance.tool." + path[5]);
  return includeId && path.length > 3 && typeof path[3] === "string" && path[3] !== ""
    ? label + " (" + path[3] + ")" : label;
}
function splitRestrictionInfo(state) {
  var runtime = state?.runtime || {};
  var restricted = false;
  var general = false;
  var fromError = false;
  function consider(entry) {
    if (entry === null || typeof entry !== "object") return;
    if (entry.unsetReason === "cross-layer") restricted = true;
    if (entry.setReason === "cross-layer") {
      restricted = true;
      general = true;
    } else if (entry.setReason && entry.setReason !== "invalid") {
      general = true;
    }
  }
  for (var list of [runtime.fields, runtime.issues, runtime.nestedIssues]) {
    if (Array.isArray(list)) for (var entry of list) consider(entry);
  }
  var issues = state?.saveFeedback?.errorIssues;
  if (Array.isArray(issues)) {
    for (var issue of issues) {
      if (issue === null || typeof issue !== "object" || issue.kind !== "cross-layer") continue;
      restricted = true;
      fromError = true;
      var item = Array.isArray(issue.path) && state?.itemsByPath
        ? state.itemsByPath.get(pathKey(issue.path)) : undefined;
      if (item?.op?.op === "set") general = true;
    }
  }
  if (Array.isArray(state?.restricted)) {
    for (var item of state.restricted) {
      var policy = policyOf(state, item.path);
      consider(policy);
      if (policy.setReason === "cross-layer") general = true;
    }
  }
  return { restricted: restricted, general: general, fromError: fromError };
}
function hasSplitRestriction(runtime) {
  return !!runtime?.split && splitRestrictionInfo({ runtime: runtime }).restricted;
}
function SplitNotice({ runtime, t, general, keep }) {
  var [open, setOpen] = React.useState(false);
  var useGeneral = general !== undefined ? general === true
    : splitRestrictionInfo({ runtime: runtime }).general;
  var showKeep = keep !== undefined ? keep === true
    : runtime.confirmed && !runtime.issues?.length && !runtime.nestedIssues?.length;
  return React.createElement("section", { className: "ats-split", "aria-label": t("split.title") },
    React.createElement("strong", null, P.IconInfoOutlineRegular ? React.createElement(P.IconInfoOutlineRegular, { size: 16 }) : null,
      " ", t("split.title")), " ", React.createElement(P.Tag, { tone: "neutral" }, t("split.tag")),
    React.createElement("p", null, t(useGeneral ? "split.summary" : "split.clearSummary"),
      showKeep ? " " + t("split.keep") : ""),
    React.createElement("button", { className: "ats-enum-reset", type: "button", "aria-expanded": open,
      "aria-controls": "ats-split-details", onClick: function () { setOpen(!open); } }, t(open ? "split.collapse" : "split.expand")),
    React.createElement("div", { id: "ats-split-details", hidden: !open },
      React.createElement("strong", null, t("split.cause")), React.createElement("p", null, t("split.because")),
      React.createElement("strong", null, t("split.advice")),
      ["agent", "manage", "find"].map(function (key) { return React.createElement("p", { key: key }, t("split." + key)); })));
}
function restrictionKey(policy) {
  var blocked = policy.custom && policy.canUnset === false;
  return policy.canSet === false && policy.setReason !== "invalid" ? blocked ? "neither" : "noSet" : blocked ? "noClear" : null;
}
function locationLines(t, policy, copy) {
  var lines = [];
  for (var [slot, layer, variable] of [["from", policy.source, "来源"], ["target", policy.writeLayer, "保存位置"]]) {
    if (layer === "profile" || layer === "home") lines.push(t("split." + slot).replace("{" + variable + "}", t("split." + layer)));
    else if (!copy && slot === "from") lines.push(t("split.from").replace("{来源}", t("split.unsure")));
  }
  return lines;
}
// 剪贴板正文只从两语词典、固定业务键和两个位置枚举生成，不使用显示文本或原始诊断。
function helpRequest(language, path, policy) {
  var dict = DICTIONARIES[language];
  var t = function (key) { return dict[key]; };
  var label = pathLabel(path, t, false);
  var limit = { noClear: "cannotClear", noSet: "cannotSet", neither: "cannotBoth" }[restrictionKey(policy)];
  var limitLine = t("split." + limit);
  if (policy.writeLayer === "home" && policy.canSet) limitLine += " " + t("split.affects");
  var lines = [t("split.intro").replace("{名称}", label), "", limitLine];
  var details = [];
  if (path.length === 1 || (path.length === 2 && FIELD_KEYS.includes(path[1]))
    || pathKey(path) === pathKey(ENABLED_PATH) || pathKey(path) === pathKey(PRESETS_PATH)) {
    details.push(t("split.key").replace("{配置项}", path.join(".")));
  }
  details.push(...locationLines(t, policy, true));
  if (details.length > 0) lines.push("", ...details);
  lines.push("", t("split.request"), "", t("split.boundary"));
  return lines.join("\n");
}
function CopyRequest({ t, policy, language }) {
  var [status, setStatus] = React.useState(null);
  var sequence = React.useRef(0);
  var timer = React.useRef(null);
  function clearTimer() {
    if (timer.current !== null && typeof window.clearTimeout === "function") {
      window.clearTimeout(timer.current);
    }
    timer.current = null;
  }
  React.useEffect(function () {
    return function () {
      sequence.current++;
      clearTimer();
    };
  }, []);
  var name = pathLabel(policy.path, t, false);
  function finish(key, token, text) {
    clearTimer();
    if (sequence.current !== token) return;
    sequence.current++;
    setStatus(function (previous) {
      return previous && previous.key === key && previous.text === text ? previous : { key: key, text: text };
    });
  }
  function copy() {
    var token = ++sequence.current;
    var text = helpRequest(language, policy.path, policy);
    clearTimer();
    if (typeof window.setTimeout === "function") {
      timer.current = window.setTimeout(function () {
        timer.current = null;
        finish("timeout", token, text);
      }, 3000);
    }
    try {
      var write = window.navigator.clipboard.writeText(text);
      if (!write || typeof write.then !== "function") return finish("failed", token, text);
      write.then(function () { finish("success", token, text); },
        function () { finish("failed", token, text); });
    } catch { finish("failed", token, text); }
  }
  return React.createElement("div", null,
    React.createElement("button", { type: "button", className: "ats-enum-reset", onClick: copy,
      "aria-label": t("split.copyName").replace("{名称}", name) }, t("split.copy")), " ", t("split.onlyText"),
    React.createElement("p", { role: "status" }, status ? t("split." + status.key) : null),
    status && status.key !== "success" ? React.createElement("textarea", { readOnly: true, rows: 8,
      "aria-label": t("split.copyName").replace("{名称}", name), value: status.text }) : null);
}
function PolicyDetails({ t, state, policy, label }) {
  var [open, setOpen] = React.useState(false);
  // 修复行「查看原因」面板（WhyDetails）用 `<pathId>-why`；同一修复卡里既渲染
  // 修复行又渲染受限项说明时，受限项面板必须另起 id，否则同一 `document` 内
  // 出现重复 id、两个 `aria-controls` 指向同一个面板。
  var id = pathId(policy.path) + "-policy-why";
  var language = t("split.title") === DICTIONARIES.zh["split.title"] ? "zh" : "en";
  var split = (state.runtime?.split === true || splitRestrictionInfo(state).fromError)
    && (policy.unsetReason === "cross-layer" || policy.setReason === "cross-layer");
  var unknown = policy.unsetReason === "unknown" || policy.setReason === "unknown";
  var details = locationLines(t, policy, false);
  if (split && policy.source !== policy.writeLayer) details.push(t("split.different"));
  if (unknown) details.push(t("split.unknown").replace("{名称}", label));
  var shownFiles = new Set();
  for (var layer of new Set([policy.source, policy.writeLayer])) {
    if (!["profile", "home"].includes(layer)) continue;
    var location = state.fixLocations?.[layer + "Patch"];
    if (location) {
      shownFiles.add(location);
      details.push(t("split.file").replace("{位置}", function () { return location; }));
    }
  }
  if (unknown && state.fixLocations) {
    for (var layer of ["profile", "home"]) {
      var candidate = state.fixLocations?.[layer + "Patch"];
      if (candidate && !shownFiles.has(candidate)) {
        details.push(t("split.check").replace("{位置}", function () { return candidate; }));
      }
    }
  }
  if (state.fixLocations) details.push(t("split.key").replace("{配置项}", function () {
    return policy.path.map(function (part, i) { return i === 3 ? "[" + JSON.stringify(part) + "]" : (i ? "." : "") + part; }).join("");
  }));
  for (var reason of new Set([policy.unsetReason, policy.setReason])) {
    var explanation = restrictionReason(state, policy, reason, t);
    if (explanation) details.push(explanation);
    if (reason === "overridden") details.push(t("overriddenByConfig"));
  }
  return React.createElement(React.Fragment, null,
    React.createElement("button", { type: "button", className: "ats-enum-reset", "aria-expanded": open, "aria-controls": id,
      "aria-label": t("split.whyName").replace("{名称}", label), onClick: function () { setOpen(!open); } }, t("split.why")),
    React.createElement("div", { id: id, hidden: !open }, open ? details.map(function (line, i) {
      return React.createElement("div", { key: i }, line);
    }) : null, open && split ? React.createElement(CopyRequest, { key: language + state.runtime.layerVersion,
      language: language, t: t, policy: policy }) : null));
}
function restrictionReason(state, policy, reason, t) {
  if (reason === "position") return t("restriction.position");
  var item = state.itemsByPath?.get(pathKey(policy.path));
  var pending = item?.op && item.op.op !== "set";
  if (reason === "restore") return t(!pending ? "restriction.restore"
    : state.saveFeedback?.previewOnly === false ? "restriction.restoreRejected" : "restriction.restorePending");
  if (reason === "multiple" && !pending) return t("restriction.multipleBefore");
  if (reason === "multiple") {
    var combined = fieldAccess(state.runtime, policy.path)?.canUnset !== false
      && state.restricted?.filter(function (entry) { return entry.op?.op !== "set"
        && policyOf(state, entry.path).unsetReason === "multiple"; }).length > 1;
    return t(combined ? "restriction.combined" : "restriction.multiple");
  }
}
function itemControls(state, t, actions, path, label, issue, suppressShared, suppressId) {
  var key = pathKey(path);
  var policy = policyOf(state, path, issue);
  var item = state.itemsByPath?.get(key);
  var pending = item?.op && item.op.op !== "set";
  var current = state.nestedIssues?.find(function (i) { return pathKey(i.path) === key; });
  var inline = current && !issue && inlineIssue(state, current);
  if (!issue && current) {
    if (!inline) return null;
    issue = current;
  }
  var restricted = isRestricted(state, path);
  var limit = restrictionKey(policy);
  var shared = !suppressShared && policy.writeLayer === "home" && (policy.canSet || policy.canUnset);
  var whole = path.length === 1 && path[0] === "settings";
  // 整份 `settings` 损坏的条目没有 path（设计 3 E）：它只能整份清除，不能走按路径
  // 清理的 `clearInvalid`——`stageLeaf` 会拿 `issue.path` 调 `fieldAccess` 并因此崩。
  var nested = path.length > 2 || (issue !== undefined && Array.isArray(issue.path));
  var unbound = !!path[3] && !decodeBoundDraft(state.fields.boundPresets.text).includes(path[3]);
  var undoChange = item?.op?.op === "set" && (restricted || unbound || state.saveFeedback?.errorIssues?.some(function (error) {
    return error.toolStatus && pathKey(error.path) === key;
  }));
  var batchPending = path[2] === "presets" && state.itemsByPath?.get(pathKey(PRESETS_PATH))?.op?.op === "clearPresets";
  var canClear = policy.custom && policy.canUnset !== false && (!unbound || !!issue) && !batchPending;
  var id = pathId(path);
  var note = limit === "noClear" && shared ? "sharedClear" : limit || (shared ? "shared" : null);
  function toggle() {
    if (pending) actions.undoField(item.nested ? key : path[1] || "settings");
    else if (issue !== undefined && nested) actions.clearInvalid(issue);
    else if (nested) actions.unsetLeaf(path);
    else actions.resetField(path[1] || "settings");
  }
  var undo = !!pending;
  var scopedLabel = path[3] && isLeaf(path) ? pathLabel(path, t, true) : label;
  var mainSwitch = key === pathKey(ENABLED_PATH);
  var buttonText = t(undo ? "split.undo" : mainSwitch ? "reset.mainSwitch" : "reset");
  var buttonName = undo ? t("split.undoName").replace("{名称}", function () { return scopedLabel; })
    : mainSwitch ? buttonText : buttonText + t("saveArea.labelSep") + label;
  var lines = inline || whole ? repairLines(state, issue, path, label, t, actions, { id: id }) : null;
  return React.createElement("div", { key: key, id: suppressId ? undefined : id, tabIndex: -1, className: "ats-policy" },
    lines ? React.createElement("div", { className: "ats-repair-lines" }, lines) : null,
    undoChange ? React.createElement("button", { type: "button", className: "ats-enum-reset",
      disabled: state.shell.saving, onClick: function () { actions.undoField(item.nested ? key : path[1]); },
      "aria-label": t("undo.changeName").replace("{名称}", function () { return scopedLabel; })
    }, t("undo.change")) : null,
    policy.custom ? React.createElement(P.Tag, { tone: "neutral" }, t("overridden")) : null,
    item?.uncertainRemoval ? React.createElement("span", null,
      t("restriction.changedEntry").replace("{名称}", function () { return scopedLabel; }))
      : note ? React.createElement("span", null, t("split." + note)) : null,
    limit ? React.createElement(PolicyDetails, { policy: policy, label: label, t: t, state: state }) : null,
    pending && !restricted ? React.createElement("span", null, t("pendingRemoval")) : null,
    pending || canClear ? React.createElement("button", { type: "button", className: "ats-enum-reset",
      disabled: pending ? state.shell.saving : !state.shell.writable, onClick: toggle,
      "aria-pressed": undo ? undefined : !!pending,
      "aria-label": buttonName
    }, buttonText) : null,
    nested && item && !state.previewPending ? React.createElement("span", null,
      t("readout.input").replace("{值}", function () { return leafText(state.nextValue, path, t); })) : null);
}
function leafText(settings, path, t) {
  var value = readLeaf(settings, path);
  if (value === undefined && settings?.guidanceAndTools && path[2] === "presets" && path.length > 3) {
    value = readLeaf({ guidanceAndTools: { presets: { [path[3]]: guidanceToolEntryOf({ presets: {} }, path[3]) } } }, path);
  }
  if (typeof value === "boolean") return t(value ? "readout.on" : "readout.off");
  if (path[5] === "schedule" && GUIDANCE_SCHEDULE_VALUES.includes(value)) return t("guidance.tool.schedule." + value);
  return value === undefined ? t("readout.unknown") : rawDisplayText(value);
}
// 损坏原因按路径形状取词典键（设计 3 A）；已核实的容器形状按对象类型原文，
// 其余形状不编造原因：返回 null，由调用处直接显示真实原始诊断（设计 13.1）。
function nestedReasonKey(issue) {
  if (!issue || !Array.isArray(issue.path)) return null;
  var path = issue.path;
  if (issue.invalidIndices?.length && Array.isArray(issue.raw)
    && issue.raw.every(function (id) { return GUIDANCE_IDS.includes(id); })
    && new Set(issue.raw).size < issue.raw.length) return "invalidGuidanceDuplicate";
  if (issue.invalidIndices?.length || path[4] === "guidance" && path.length === 6 && !isLeaf(path)) return "invalidEnum";
  if (isLeaf(path)) return path[5] === "schedule" ? "invalidEnum" : "invalidBoolean";
  if (path[2] === "presets" && path.length === 4 && path[3] === "") return "invalidPresetId";
  if (path[4] === "guidance" && path.length === 5) return "invalidGuidanceShape";
  // 服务端会报的容器形状（lib/config.js 的 guidanceLayers）：guidanceAndTools 根、
  // presets 容器、预设条目对象、tools 容器。其余形状留给原始诊断。
  if (path[0] === "settings" && path[1] === "guidanceAndTools"
    && (path.length === 2
      || path.length === 3 && path[2] === "presets"
      || path.length === 4 && path[2] === "presets" && typeof path[3] === "string" && path[3] !== ""
      || path.length === 5 && path[2] === "presets" && path[4] === "tools")) return "invalidObject";
  return null;
}
function reasonForKey(key, issue, t) {
  if (key === "invalidEnum") {
    var guidance = issue?.invalidIndices?.length || issue?.path?.[4] === "guidance";
    return enumReason(t, guidance ? GUIDANCE_IDS : GUIDANCE_SCHEDULE_VALUES);
  }
  return t(key);
}
function nestedReason(issue, t) {
  var key = nestedReasonKey(issue);
  if (key === null) return issue.message;
  return reasonForKey(key, issue, t);
}
function inlineIssue(state, issue) {
  var path = issue.path;
  if (!isLeaf(path)) return false;
  if (path.length === 3) return true;
  if (!decodeBoundDraft(state.fields.boundPresets.text).includes(path[3])) return false;
  return path[4] !== "tools" || ["provided", "partial"].includes(guidanceToolStatusOf(state, path[3], path[5]));
}
function repairHeading(issue, t, catalog) {
  var path = issue.path;
  var parts = [t("group.guidanceAndTools")];
  if (path[2] === "presets" && typeof path[3] === "string" && path[3] !== "") {
    var id = path[3];
    var preset = catalog?.items?.find(function (row) { return row.id === id; });
    if (preset && typeof preset.name === "string" && preset.name !== "") {
      parts.push(t("preset.nameWithId").replace("{名称}", preset.name).replace("{ID}", function () { return id; }));
    } else {
      parts.push(id);
    }
    if (path[4] === "guidance") {
      parts.push(t("guidance.sub.guidance"));
      if (path.length === 6 && GUIDANCE_IDS.includes(path[5])) parts.push(t("guidance." + path[5] + ".label"));
    } else if (path[4] === "tools") {
      parts.push(t("guidance.sub.tools"));
      if (path.length === 6 && GUIDANCE_TOOL_KEYS.includes(path[5])) {
        parts.push(t(path[5] === "schedule" ? "guidance.tool.schedule.title" : "guidance.tool." + path[5]));
      }
    }
  }
  return parts.join(" · ");
}
function repairNodes(state, t, actions, catalog) {
  return state.nestedIssues.filter(function (issue) { return !inlineIssue(state, issue); }).map(function (issue) {
    var path = issue.path;
    var name = repairHeading(issue, t, catalog);
    var id = pathId(path);
    return React.createElement("section", { className: "ats-repair", key: issue.issueId, id: id, tabIndex: -1,
      "aria-label": name },
      React.createElement("strong", null, name),
      React.createElement("div", { className: "ats-repair-lines" }, repairLines(state, issue, path, name, t, actions, { id: id })),
      // 修复区 `<section id=pathId(path)>` 是保存区「转到第一个错误」的跳转目标；内层
      // 控件容器不再带同一个 id（同一修复区内的 id 必须唯一）。
      itemControls(state, t, actions, path, name, issue, undefined, true));
  });
}
// 损坏项逐行显示（设计 3 B/D）：每个事实一个 <p>；能说清的原因用中文原文，
// 原始诊断进「查看原因」，没有合适原文时直接显示真实原始诊断。
function repairLines(state, issue, path, label, t, actions, options) {
  var children = [];
  var info = issue !== null && typeof issue === "object" ? issue : {};
  var whole = Array.isArray(path) && path.length === 1 && path[0] === "settings";
  var reasonKey = whole ? "invalidObject" : nestedReasonKey(info);
  var message = typeof info.message === "string" && info.message !== "" ? info.message : "";
  if (reasonKey !== null) {
    children.push(React.createElement("p", { key: "reason" }, reasonForKey(reasonKey, info, t)));
    if (message !== "") {
      children.push(React.createElement(WhyDetails, {
        controlsId: options?.id ?? pathId(path), label: t("repair.why"),
        nameLabel: t("repair.whyName").replace("{名称}", function () { return label ?? pathLabel(path, t, true); }),
        lines: [message]
      }));
    }
  } else if (message !== "") {
    // 没有合适原文时直接显示真实原始诊断（设计 13.1 第 863 行）。
    children.push(React.createElement("p", { key: "reason" }, React.createElement("code", null, message)));
  }
  var hasRaw = Object.prototype.hasOwnProperty.call(info, "raw") && info.rawReadable !== false;
  if (hasRaw) {
    children.push(repairFactNode("raw", t("needsFixValue"), rawDisplayText(info.raw), t("repair.showRaw")));
  } else {
    children.push(React.createElement("p", { key: "raw" }, t("needsFixUnreadable")));
  }
  // 整份 `settings` 损坏时没有生效值可列（设计 3 E）：运行值按字段显示在各自控件上。
  if (!whole) {
    children.push(repairFactNode("effective", t("readout.effective"), leafText(state.effective, path, t), t("repair.showEffective")));
  }
  if (info.invalidIndices?.length) {
    var readable = info.rawReadable && Array.isArray(info.raw);
    info.invalidIndices.forEach(function (i) {
      children.push(React.createElement("p", { key: "index-" + i }, "[" + i + "] ",
        readable ? rawDisplayText(info.raw[i]) : t("readout.unknown")));
    });
  }
  return children;
}

// 宿主负责编辑控件，适配层按明确操作生成预览和提交共用的差集。
function createCardModel(ctx, settingsRuntime, saveRemoteOf, refreshHostSettings) {
  var scope = ctx.configForms.get(ENTRY);
  var specs = makeSpecs();
  var byKey = Object.fromEntries(specs.map(function (spec) { return [spec.field, spec]; }));
  var listeners = new Set();
  var edits = new Map();
  var baseline, preview, cached;
  var reviewingLocation;
  var epoch = 0;
  var recovering;
  var saving = false;
  var disposed = false;
  var feedback = {};
  var runtime = settingsRuntime.store.getSnapshot();
  function service() {
    try { return saveRemoteOf ? saveRemoteOf() : ctx.remote[SETTINGS_NAMESPACE]; }
    catch { return null; }
  }
  function layersReady(value) {
    return typeof value?.layerVersion === "string" && value.layerVersion !== ""
      && Number.isInteger(value.revision) && value.settings && value.user && value.sources && Array.isArray(value.issues);
  }
  function writable() {
    var host = scope.getSnapshot();
    return !disposed && ctx.remote?.$host?.isLoopback === true && host?.status === "ready"
      && host.writable === true && runtime.writable === true && !!layersReady(runtime)
      && runtime.revision === host.revision && typeof service()?.save === "function";
  }
  function publish() {
    cached = undefined;
    if (!disposed) listeners.forEach(function (listener) { listener(); });
  }
  function hasIssue(view, field) {
    return view.issues.some(function (issue) { return issue.key === field; });
  }
  function editableValues(view) {
    // 热重挂时普通运行值可能已发布，编辑文件中的下层版本却尚未生效。
    // 对未确认的运行结果，控件展示文件值，生效读数另取已核实的运行值。
    if (view.confirmed || !view.layerVersion) return view.settings;
    var values = { ...view.settings, ...view.base, ...view.user };
    values.guidanceAndTools = view.settings.guidanceAndTools;
    for (var issue of view.issues) if (issue.key) values[issue.key] = view.settings[issue.key];
    return values;
  }
  function usableRoot(view) {
    return hasIssue(view, null) && fieldAccess(view, ["settings"])?.canUnset !== false && (view.writeLayer === "profile" || view.writeLayer === "home")
      && view.sources?.settings === view.writeLayer;
  }
  var model = new P.SettingsFormModel({
    getSnapshot: function () {
      return { ...scope.getSnapshot(), value: editableValues(runtime), base: runtime.base, user: runtime.user };
    },
    subscribe: function (listener) { return scope.subscribe(listener); }
  }, specs);
  var hostActions = model.actions();
  function plan(draft = edits, base = baseline) {
    var items = [];
    if (draft.has("settings")) items.push({ field: "settings", op: { op: "unset", path: ["settings"] } });
    for (var [key, edit] of draft) {
      if (key === "settings") continue;
      if (edit.nested) { items.push({ ...edit, field: "guidanceAndTools" }); continue; }
      var write = edit.reset ? { kind: "clear" } : byKey[key].parse(edit.text);
      var op;
      if (!write) { items.push({ field: key }); continue; }
      if (write.kind === "clear") {
        if (!Object.hasOwn(base.user, key)) continue;
        op = { op: "unset", path: [key] };
      } else {
        if (!hasIssue(base, key) && !hasIssue(base, null)
          && byKey[key].format(write.value) === byKey[key].format(editableValues(base)[key])) continue;
        op = { op: "set", path: [key], value: write.value };
      }
      items.push({ field: key, op: op });
    }
    return items.map(function (item) {
      item.path ??= item.field === "settings" ? ["settings"] : ["settings", item.field];
      return item;
    });
  }
  function submission(items, base = baseline) {
    return { expectedRevision: base.revision, expectedLayerVersion: base.layerVersion,
      ops: items.map(function (item) {
        return item.nested ? item.op : { ...item.op, path: item.path };
      }) };
  }
  function projected() {
    if (cached) return cached;
    var items = plan();
    var state = projectCardState(model, runtime, items, preview, byKey, editableValues(runtime.settings ? runtime : baseline || runtime));
    for (var [key, edit] of edits) {
      if (!edit.nested && !edit.reset && key !== "settings" && edit.text.trim() === "") {
        state.fields[key].text = edit.text;
        state.fields[key].emptyInput = true;
      }
    }
    var host = scope.getSnapshot();
    state.readOnly = ctx.remote?.$host?.isLoopback === false || host?.writable === false || runtime.writable === false;
    state.hostWritable = writable();
    state.canClearRoot = state.hostWritable && usableRoot(runtime);
    state.saveFeedback = feedback;
    state.restricted = items.filter(function (item) {
      if (uncertainRemoval(item, runtime) || (locationChanged() && item.op && item.op.op !== "set"
        && policyOf(state, item.path).canUnset !== false)) {
        item.uncertainRemoval = true;
        return true;
      }
      if (!item.op) return false;
      var access = policyOf(state, item.path);
      return item.op.op === "set" ? access.canSet === false : access.canUnset === false;
    });
    state.savedNoteVisible = feedback.outcome === "saved" && !items.length;
    if (locationChanged() && items.some(function (item) { return item.op?.op === "set"; })) {
      state.newLocation = runtime.writeLayer;
      state.canReviewLocation = state.hostWritable && !saving && reviewingLocation !== epoch
        && !state.restricted.length && items.every(function (item) { return item.op?.op === "set"; });
    }
    state.shell = {
      available: !!runtime.settings || edits.size > 0,
      writable: state.hostWritable && !saving,
      dirty: items.length > 0, saving: saving,
      failed: feedback.outcome === "rejected" || feedback.outcome === "unconfirmed",
      invalid: !state.hostWritable || !!state.newLocation || !!state.restricted.length || !!state.blockingKeys.length || state.previewPending
        || (state.corrupt && !state.clearRoot) || !!preview?.issues.length
    };
    return cached = state;
  }

  function rebaseBindings(op, latest, bindingBase) {
    function valid(ids) {
      return Array.isArray(ids) && new Set(ids).size === ids.length
        && ids.every(function (id) { return typeof id === "string" && id.length > 0; });
    }
    if (!valid(bindingBase) || !valid(latest)) return false;
    if (op.op === "unset") return JSON.stringify(bindingBase) === JSON.stringify(latest);
    // 保留他页新增的预设，不重新勾选他页取消的预设。
    var base = new Set(bindingBase);
    var draft = new Set(op.value);
    var merged = new Set(latest.filter(function (id) { return !base.has(id) || draft.has(id); }));
    for (var id of draft) if (!base.has(id)) merged.add(id);
    op.value = Array.from(merged);
    return true;
  }

  function setFailure(error, previewOnly) {
    var known = error?.code === "remote-access/denied" || ["invalid", "conflict", "save-failed", "equal", "cross-layer", "overridden", "position", "multiple", "restore", "unknown", "readonly"]
      .some(function (name) { return error?.code === "async-tools/settings-" + name; });
    var rawIssues = error?.data?.issues ?? error?.details?.issues ?? error?.issues;
    feedback = { outcome: known || previewOnly ? "rejected" : "unconfirmed", code: error?.code,
      previewOnly: !!previewOnly, errorMessage: error?.message, errorIssues: Array.isArray(rawIssues) ? rawIssues : undefined };
  }
  function unwrap(response) {
    if (response?.ok === false) throw response.error;
    return response?.ok === true ? response.value : response;
  }
  // 同一文件较早的记录也可能有完全相同的值，不能据此把清除操作移到新记录。
  function uncertainRemoval(item, latest) {
    return item.op?.op === "unset" && item.path.length > 1 && baseline && layersReady(latest)
      && latest.layerVersion !== baseline.layerVersion && (baseline.hasEarlierOverride || latest.hasEarlierOverride);
  }
  function locationChanged() {
    return baseline && layersReady(runtime) && ["profile", "home"].includes(runtime.writeLayer)
      && baseline.writeLayer !== runtime.writeLayer;
  }
  function rebuiltEdits(latest, reviewLocation) {
    if (!layersReady(latest) || latest.revision !== scope.getSnapshot()?.revision
      || (latest.revision === baseline.revision && latest.layerVersion === baseline.layerVersion)
      || hasIssue(latest, null) || hasIssue(baseline, null)) return false;
    var rebuilt = new Map();
    for (var item of plan()) {
      var key = item.field;
      var op = item.op;
      if (!op) return false;
      if (latest.writeLayer !== baseline.writeLayer && !(reviewLocation && op.op === "set")) return false;
      if (uncertainRemoval(item, latest)) return false;
      if (item.nested) {
        if (op.op !== "set" && op.op !== "unset") return false;
        if (fieldAccess(baseline, item.path)?.source !== fieldAccess(latest, item.path)?.source
          || readLeaf(editableValues(latest), item.path) !== readLeaf(editableValues(baseline), item.path)) return false;
        rebuilt.set(pathKey(item.path), edits.get(pathKey(item.path)));
        continue;
      }
      if (op.op === "unset" && (baseline.sources[key] !== latest.sources[key]
        || !Object.hasOwn(latest.user, key) || stableJson(baseline.user[key]) !== stableJson(latest.user[key]))) return false;
      if (key === "boundPresets") {
        if (hasIssue(latest, key) || hasIssue(baseline, key)) return false;
        if (!rebaseBindings(op, editableValues(latest)[key], editableValues(baseline)[key])) return false;
        if (op.op === "set") { rebuilt.set(key, { text: byKey[key].format(op.value) }); continue; }
      }
      rebuilt.set(key, edits.get(key));
    }
    return rebuilt;
  }
  function rebuild(latest) {
    var rebuilt = rebuiltEdits(latest, false);
    if (!rebuilt) return false;
    applyRebuild(latest, rebuilt);
    return true;
  }
  function applyRebuild(latest, rebuilt) {
    baseline = latest;
    edits = rebuilt;
    hostActions.discard();
    for (var [field, edit] of edits) {
      if (edit.nested) continue;
      if (edit.reset) hostActions.resetField(field);
      else hostActions.edit(field, edit.text);
    }
  }
  async function reviewLocation(layer, version) {
    if (!projected().canReviewLocation || runtime.writeLayer !== layer || runtime.layerVersion !== version || !writable()) return;
    var latest = runtime;
    var token = reviewingLocation = ++epoch;
    feedback = {};
    publish();
    try {
      var rebuilt = rebuiltEdits(latest, true);
      if (!rebuilt) throw { code: "async-tools/settings-conflict" };
      var items = plan(rebuilt, latest);
      if (!items.length) { clear(); return; }
      var next = unwrap(await service().preview(submission(items, latest)));
      if (disposed || token !== epoch || runtime.layerVersion !== version || runtime.revision !== latest.revision || !writable()) return;
      if (!next?.settings || !next.user || !next.sources || !Array.isArray(next.issues) || next.writeLayer !== layer) throw null;
      applyRebuild(latest, rebuilt);
      preview = next;
    } catch (error) {
      if (disposed || token !== epoch) return;
      setFailure(error, true);
      if (error?.code === "async-tools/settings-conflict") settingsRuntime.load();
    } finally {
      if (reviewingLocation === token) reviewingLocation = undefined;
      if (!disposed) publish();
    }
  }
  async function recover(error, token) {
    if (error?.code !== "async-tools/settings-conflict") return false;
    recovering = token;
    try {
      await refreshHostSettings?.();
      if (disposed || token !== epoch) return false;
      await settingsRuntime.reload();
      return !disposed && token === epoch && rebuild(runtime);
    } catch { return false; }
    finally { if (recovering === token) recovering = undefined; }
  }
  async function requestPreview(allowRecovery) {
    var token = ++epoch;
    preview = undefined;
    var items = plan();
    publish();
    if (locationChanged() || !items.some(needsPreview)
      || items.some(function (item) { return !item.op || uncertainRemoval(item, runtime); }) || !writable()) return;
    try {
      var next = unwrap(await service().preview(submission(items)));
      if (disposed || epoch !== token) return;
      if (!next?.settings || !next.user || !next.sources || !Array.isArray(next.issues)) throw null;
      preview = next;
    } catch (error) {
      if (disposed || epoch !== token) return;
      if (allowRecovery && await recover(error, token)) {
        setFailure(error);
        return requestPreview(false);
      }
      if (disposed || epoch !== token) return;
      setFailure(error, true);
    }
    publish();
  }
  function stageLeaf(path, op) {
    if (saving || !writable()) return;
    var id = pathKey(path);
    var batch = pathKey(PRESETS_PATH);
    var permission = fieldAccess(runtime, path);
    if (op.op === "clearInvalid") {
      var damaged = collectNestedIssues(runtime).find(function (i) { return i.issueId === op.issueId; });
      if (!damaged || damaged.canUnset !== true) return;
    } else if (op.op === "clearPresets") {
      if (!runtime.canClearPresets || plan().some(function (item) { return item.nested && item.path[2] === "presets"; })) return;
    } else {
      if (!isLeaf(path) || (op.op === "unset" ? !permission?.canUnset : permission?.canSet !== true)) return;
    }
    if (path[2] === "presets" && edits.has(batch)) return;
    baseline ??= runtime;
    var prior = edits.get(id);
    var priorValue = readLeaf(editableValues(baseline), path);
    if (priorValue === undefined) priorValue = leafDefaultOf(path);
    if (op.op === "set" && !baseline.issues.some(function (i) { return pathKey(i.path) === id; })
      && priorValue === op.value) edits.delete(id);
    else edits.set(id, { nested: true, path: path, op: op, before: op.op === "set" ? undefined : prior });
    feedback = {};
    if (!plan().length) clear();
    requestPreview(true);
  }
  function undoField(key) {
    if (saving || disposed || !edits.has(key)) return;
    var removingStaleClear = plan().some(function (item) {
      return (item.nested ? pathKey(item.path) : item.field) === key && uncertainRemoval(item, runtime);
    });
    var previous = edits.get(key).before;
    if (previous) edits.set(key, previous);
    else edits.delete(key);
    hostActions.discard();
    for (var [field, edit] of edits) {
      if (field === "settings" || edit.nested) continue;
      if (edit.reset) hostActions.resetField(field);
      else hostActions.edit(field, edit.text);
    }
    if (!plan().length) clear();
    else if (removingStaleClear) rebuild(runtime);
    feedback = {};
    requestPreview(true);
  }
  function stage(key, text, reset) {
    if (saving || !writable()) return;
    if (reset && plan().some(function (item) { return item.field === key && item.op?.op === "unset"; })) {
      undoField(key);
      return;
    }
    if (key === "settings") {
      if (!reset || !usableRoot(runtime)) return;
      edits.set(key, { reset: true });
    } else {
      if (!Object.hasOwn(byKey, key)) return;
      if (key === "guidanceAndTools" && !reset) return;
      var permission = fieldAccess(runtime, ["settings", key]);
      if (reset ? permission?.canUnset === false : permission?.canSet === false) return;
      if (reset) hostActions.resetField(key);
      else hostActions.edit(key, text);
      var previous = edits.get(key);
      var clearing = reset || text.trim() === "";
      edits.set(key, { text: text, reset: reset, before: clearing ? previous?.clearing ? previous.before : previous : undefined, clearing: clearing });
    }
    baseline ??= runtime;
    feedback = {};
    if (!plan().length && !(typeof text === "string" && text.trim() === "")) clear();
    requestPreview(true);
  }
  function clear() {
    epoch++;
    preview = baseline = undefined;
    edits.clear();
    hostActions.discard();
  }
  async function save() {
    var state = projected();
    if (saving || !writable() || !state.shell.dirty || state.shell.invalid) return;
    var token = ++epoch;
    var request = submission(state.plan);
    saving = true;
    feedback = {};
    publish();
    try {
      if (!writable()) return;
      var result = unwrap(await service().save(request));
      if (disposed || token !== epoch) return;
      if (!layersReady(result) || !result.confirmed || result.issues.length) throw null;
      // 同一文件的较早记录可能仍提供自定义值。核对本次删除回执与预演中的来源和取值。
      function revealedEarlierEntry(path, layer) {
        if (!preview || result.removedOverrideFrom !== request.expectedLayerVersion
          || result.layerVersion === request.expectedLayerVersion || layer !== baseline.writeLayer) return false;
        var predicted = fieldAccess(preview, path);
        var value = readLeaf(preview.user, path);
        var effective = readLeaf(preview.settings, path);
        return predicted?.custom === true && predicted.source === layer && value !== undefined && effective !== undefined
          && stableJson(value) === stableJson(readLeaf(result.user, path))
          && stableJson(effective) === stableJson(readLeaf(result.settings, path));
      }
      var remaining = [];
      for (var op of request.ops) {
        if (!op.path) continue;
        if (op.path.length > 2) {
          var policy = fieldAccess(result, op.path);
          if (op.op === "set" && (!policy?.custom || readLeaf(result.user, op.path) !== op.value
            || readLeaf(result.settings, op.path) !== op.value)) throw null;
          if (op.op === "unset" && policy?.custom) {
            if (!policy.source || (policy.source === fieldAccess(baseline, op.path)?.source
              && !revealedEarlierEntry(op.path, policy.source))) throw null;
            remaining.push(op.path);
          }
          continue;
        }
        var key = op.path[1];
        if (!key) { if (hasIssue(result, null)) throw null; continue; }
        if (op.op === "set" && (!Object.hasOwn(result.user, key)
          || byKey[key].format(result.user[key]) !== byKey[key].format(op.value)
          || byKey[key].format(result.settings[key]) !== byKey[key].format(op.value))) throw null;
        if (op.op === "unset" && Object.hasOwn(result.user, key)) {
          if (!result.sources[key] || (result.sources[key] === baseline.sources[key]
            && !revealedEarlierEntry(op.path, result.sources[key]))) throw null;
          remaining.push(key);
        }
      }
      clear();
      feedback = { outcome: "saved", stillCustom: remaining };
      settingsRuntime.accept(result);
      try { await refreshHostSettings?.(); } catch { /* 已取得保存回执 */ }
    } catch (error) {
      if (disposed || token !== epoch) return;
      setFailure(error);
      if (await recover(error, token)) await requestPreview(false);
      else settingsRuntime.load();
    } finally {
      saving = false;
      publish();
    }
  }
  var actions = {
    edit: function (key, text) { stage(key, text, false); },
    resetField: function (key) { stage(key, undefined, true); },
    undoField: undoField,
    reviewLocation: reviewLocation,
    setLeaf: function (path, value) { stageLeaf(path, { op: "set", path: path, value: value }); },
    unsetLeaf: function (path) { stageLeaf(path, { op: "unset", path: path }); },
    clearInvalid: function (issue) { stageLeaf(issue.path, { op: "clearInvalid", issueId: issue.issueId }); },
    clearPresets: function () { stageLeaf(PRESETS_PATH, { op: "clearPresets" }); },
    save: save,
    discard: function () { if (!saving) { clear(); feedback = {}; publish(); } }
  };
  var offHost = scope.subscribe(function () {
    if (runtime.revision !== scope.getSnapshot()?.revision) settingsRuntime.load();
    publish();
  });
  var offRuntime = settingsRuntime.store.subscribe(function () {
    var previous = runtime;
    runtime = settingsRuntime.store.getSnapshot();
    if (!saving && recovering !== epoch && baseline && (previous.layerVersion !== runtime.layerVersion || previous.revision !== runtime.revision)
      && plan().some(function (item) { return needsPreview(item); })) {
      requestPreview(true);
    } else publish();
  });
  return {
    model: { actions: function () { return actions; } },
    store: { getSnapshot: projected, subscribe: function (listener) {
      listeners.add(listener);
      return function () { listeners.delete(listener); };
    } },
    dispose: function () { disposed = true; epoch++; offHost(); offRuntime(); model.dispose(); listeners.clear(); }
  };
}


/**
 * 预设目录模型（需求 9.4.2，独立于设置表单模型）：宿主预设列表的发现、状态与
 * 快照存储。`load()` 走宿主 `agentPresets.list` 远程调用（`{ok:true,
 * value:{presets:[…]}}`｜`{ok:false, error:{code, message}}`——宿主成例
 * `dsh-client-ui-agent-preset` 的 `readRoster` 同一契约）：
 * - `ok===true` → ready 态、items=`value.presets`（每项含 `{id,name?,
 *   description?,order?,broken?,isDefault}`，按宿主序；`broken` 在场时是
 *   **诊断字符串**——宿主 `diagnostic()` 的一行或多行装载失败原因，可用项
 *   缺省该键），
 * - `error.code==='gateway/invocation-unavailable'` → error 态·服务缺席文案；
 * - 其余 error → error 态·失败原因文案。**任何失败都不是空目录**（需求 9.4.2
 *   「读取失败不得显示为空列表」）——失败态下列表区退回已保存绑定（value 层）。
 *
 * **目录读取的补读与世代校验**（设计 §10.1，与 §4.3 的 state 读取代际同一
 * 纪律）：读取绑定目录世代与单调读取序号——世代随 `attach`（含注入回调重入）
 * 与 `detach` 每次运行递增，旧世代或同代乱序较旧的回执（成功与失败同判）零
 * 写入；读取在途时到达的变更/重连通知置待补读标记、在途请求完成后合并为恰
 * 一次补读；`attach` 递增世代并立即首读（在途旧请求不挡新首读，其响应按世代
 * 不符隔离）；`detach` 后在途响应失效，内部保留最后已知快照、展示态转服务
 * 缺席的可重试错误态。补读与重读只更新目录快照，不触碰复选草稿与已存绑定
 * （草稿在设置表单模型，本模型不持有）。
 *
 * 服务代理经 `attach(service)` 注入（apply 的动态 inject 接线，见
 * `createPresetCatalog` 用法处注释），服务实现变化／fiber 退出时经 `detach()`
 * 清空引用；服务永不到场时，任何一次读取尝试（手动刷新或通知触发的 load）都
 * 进入可重试的 error 态（服务缺席文案），无人尝试则停在 idle 回退渲染——设置
 * 卡与其余字段不受影响，已存绑定仍可查看与取消。
 *
 * @returns {object} `{store, load, attach, detach}`——store 是快照存储
 *   （`{status:'idle'|'loading'|'ready'|'error', items:[], error:undefined}`）。
 */
function createPresetCatalog() {
  var listeners = [];
  // 初始态是 `idle`（尚未发起任何读取）——不是 `loading`：首读会被在途守卫
  // 吞掉，目录永远卡在装载中。idle 期间条目区按生效名单回退渲染、无状态行；
  // 首读发起后才进入真正的 loading。
  var snapshot = { status: "idle", items: [], error: undefined };
  var service = null;
  // 目录世代与读取序号（§10.1）：世代＝服务注入回调每次运行（attach 含重入、
  // detach）递增；序号＝每次读取单调递增。回执应用前核验两者——旧世代或同代
  // 乱序较旧的回执（成功与失败同判）直接丢弃、零写入，旧服务代理的迟到回执
  // （含旧空快照）不覆盖目录、不污染错误态。
  var generation = 0;
  var readSeq = 0;
  // 待补读标记：读取在途时到达的变更/重连通知不丢弃——在途请求完成后自动补
  // 读恰一次（多次通知合并为一次补读），补读本身同样受代际纪律约束。
  var pendingReload = false;
  function publish() {
    for (var i = 0; i < listeners.length; i += 1) listeners[i]();
  }
  function applyResult(result) {
    if (result !== null && typeof result === "object" && result.ok === true
      && result.value !== null && typeof result.value === "object"
      && Array.isArray(result.value.presets)
      && result.value.presets.every(function (item) {
        return item !== null && typeof item === "object" && typeof item.id === "string" && item.id !== ""
          && (item.name === undefined || typeof item.name === "string");
      })) {
      snapshot = { status: "ready", items: result.value.presets, error: undefined };
    } else if (result !== null && typeof result === "object" && result.ok !== true
      && result.error !== null && typeof result.error === "object") {
      var unavailable = result.error.code === "gateway/invocation-unavailable";
      snapshot = {
        status: "error", items: [],
        error: unavailable ? undefined : String(result.error.message ?? result.error.code),
        unavailable: unavailable
      };
    } else {
      // 目录格式无效时保留草稿，不依据残缺的目录标记预设缺席。
      snapshot = { status: "error", items: [], error: "preset-catalog/malformed", malformed: true };
    }
    publish();
  }
  function startRead() {
    if (service === null || typeof service.list !== "function") {
      // 服务未注入（inject 回调未运行／已 detach）＝按服务缺席处理：保持可重试
      // 的 error 态，不是空目录——内部仍保留最后已知 items（§10.1 与 detach 同
      // 口径：缺席是读取通道的状态，不清已知快照）。
      snapshot = { status: "error", items: snapshot.items, error: undefined, unavailable: true };
      publish();
      return;
    }
    readSeq += 1;
    var myGeneration = generation;
    var mySeq = readSeq;
    snapshot = { status: "loading", items: [], error: undefined };
    publish();
    Promise.resolve().then(function () { return service.list(); }).then(function (result) {
      // 回执世代校验：旧世代（服务已替换/detach）或同代乱序较旧的回执零写入
      //（items 与 error 均不落）。
      if (myGeneration !== generation || mySeq !== readSeq) return;
      applyResult(result);
      if (pendingReload) {
        pendingReload = false;
        load();
      }
    }, function (error) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      snapshot = {
        status: "error", items: [],
        error: String((error && error.message) || error)
      };
      publish();
      if (pendingReload) {
        pendingReload = false;
        load();
      }
    });
  }
  function load() {
    if (snapshot.status === "loading") {
      // 读取在途：通知不丢弃——置待补读标记，在途请求完成后自动补读恰一次
      //（多次通知合并为一次；按完成后的新读取取新快照）。
      pendingReload = true;
      return;
    }
    startRead();
  }
  return {
    store: {
      getSnapshot: function () { return snapshot; },
      subscribe: function (listener) {
        listeners.push(listener);
        return function () {
          var index = listeners.indexOf(listener);
          if (index !== -1) listeners.splice(index, 1);
        };
      }
    },
    load: load,
    attach: function (remoteService) {
      // 服务替换即新读（§10.1）：世代递增隔离旧代理的在途回执，立即重新首读
      //（直接 startRead，不走 load 的在途守卫——旧代在途请求不能挡新代理的
      // 首读，其回执按世代不符隔离；旧代遗留的待补读标记随之作废）。
      generation += 1;
      service = remoteService;
      pendingReload = false;
      startRead();
    },
    // 注入回调返回的清理函数调用（ACCEPT-CLIENT-INJECT-01 设计 §5.3）：
    // 清空目录持有的服务引用——服务实现变化（fiber 先拆旧 episode、清理跑后
    // 重跑回调）时目录不留陈旧代理；后续读取按服务缺席口径走可重试 error 态。
    // detach 同判递增世代（§10.1）：在途回执即按世代不符失效；内部保留最后
    // 已知快照（items 不清空），展示态转服务缺席的可重试错误态。
    detach: function () {
      generation += 1;
      service = null;
      pendingReload = false;
      snapshot = { status: "error", items: snapshot.items, error: undefined, unavailable: true };
      publish();
    }
  };
}

/**
 * 从 `async-tools-settings/state` 一次读取运行值、降级诊断和 `goalConfirmed`。
 * 目标继续的读数和未确认提示都取自这份快照，避免两次读取的结果互相覆盖。
 *
 * 重读不清值：已有 `ready` 快照时
 * `load()` 期间保持 ready 与上一份 settings／degraded，回执落定才整体替换（保存
 * 结局与文档事件会触发重读，闪「未知」会被读成读取故障）。只有首次读取前、
 * `detach()` 与读失败显示未知。并发：在途时 `load()` 只置待补读标记，不并发发
 * 第二次 RPC；回执落定后兑现恰一次补读。
 *
 * @returns {object} `{store, load, attach, detach}`——store 快照
 *   `{status:'idle'|'loading'|'ready'|'error', settings, degraded}`。
 */
function createSettingsRuntime() {
  var listeners = [];
  var snapshot = { status: "idle", settings: null, degraded: null, issues: [], goalConfirmed: false, toolStatus: {} };
  var service = null;
  var generation = 0;
  var readSeq = 0;
  var pendingReload = false;
  var inFlight = false;
  function publish() {
    for (var i = 0; i < listeners.length; i += 1) listeners[i]();
  }
  /** 启动降级明细的形状校验（设计 §4.5）：`issues` 必须是数组，条目带
   * `key`（null 或字符串）／`kind`／`rawReadable`（布尔）／`message`，`peers`
   * 在场时是字符串数组；`rawReadable:false` 时允许无 `raw`。形状不成立＝读取
   * 失败（不退化成缺字段的旧快照）。返回规范化副本或 null。 */
  function validIssues(value) {
    if (!Array.isArray(value)) return null;
    var out = [];
    for (var i = 0; i < value.length; i += 1) {
      var issue = value[i];
      if (issue === null || typeof issue !== "object" || Array.isArray(issue)) return null;
      if (!(issue.key === null || typeof issue.key === "string")) return null;
      if (typeof issue.kind !== "string" || typeof issue.message !== "string") return null;
      if (typeof issue.rawReadable !== "boolean") return null;
      if (issue.peers !== undefined && (!Array.isArray(issue.peers)
        || issue.peers.some(function (peer) { return typeof peer !== "string"; }))) return null;
      out.push(issue);
    }
    return out;
  }
  /** 修复位置的形状校验：缺席合法；在场必须是只含字符串／字符串数组项的对象。
   * 返回规范化副本；`undefined`＝缺席或空；`false`＝形状不成立——按读取失败
   * 处理（不退化成就绪快照，也不带着半份位置去渲染）。 */
  function validFixLocations(value) {
    if (value === undefined) return undefined;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    var out = {};
    var keys = ["profilePatch", "homePatch"];
    for (var i = 0; i < keys.length; i += 1) {
      var path = value[keys[i]];
      if (path === undefined) continue;
      if (typeof path !== "string" || path === "") return false;
      out[keys[i]] = path;
    }
    if (value.cliPatches !== undefined) {
      if (!Array.isArray(value.cliPatches)
        || value.cliPatches.some(function (patch) { return typeof patch !== "string" || patch === ""; })) {
        return false;
      }
      if (value.cliPatches.length > 0) out.cliPatches = value.cliPatches.slice();
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  function applyResult(result) {
    var ok = result !== null && typeof result === "object" && result.ok === true;
    var value = ok ? result.value : undefined;
    var validValue = value !== null && typeof value === "object";
    var validDegraded = validValue
      && (value.degraded === "none" || value.degraded === "startup" || value.degraded === "runtime");
    var validSettings = validValue
      && (value.settings === null
        || (typeof value.settings === "object" && !Array.isArray(value.settings)));
    var issues = validValue && validDegraded && validSettings ? validIssues(value.issues) : null;
    var fixLocations = validValue && validDegraded && validSettings
      ? validFixLocations(value.fixLocations) : null;
    if (validValue && validDegraded && validSettings && issues !== null && fixLocations !== false) {
      snapshot = {
        status: "ready", settings: value.settings, degraded: value.degraded,
        revision: value.revision, layerVersion: value.layerVersion, user: value.user,
        base: value.base, sources: value.sources, writeLayer: value.writeLayer,
        fields: Array.isArray(value.fields) ? value.fields : [], split: value.split === true,
        canClearPresets: value.canClearPresets === true, newPreset: value.newPreset,
        hasEarlierOverride: value.hasEarlierOverride === true,
        confirmed: value.confirmed === true, ordinaryConfirmed: value.ordinaryConfirmed === true,
        writable: value.writable === true,
        issues: issues, fixLocations: fixLocations,
        nestedIssues: Array.isArray(value.nestedIssues) ? value.nestedIssues : [],
        goalConfirmed: value.goalConfirmed,
        toolStatus: value.toolStatus !== null && typeof value.toolStatus === "object"
          && !Array.isArray(value.toolStatus) ? value.toolStatus : {}
      };
    } else {
      // 回执形状不成立＝读取失败（不是降级）：只记错误码或形状结论，不记载荷。
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] settings runtime state read failed",
        result !== null && typeof result === "object" && result.ok === false
          ? (result.error !== null && typeof result.error === "object" ? result.error.code : "no error code")
          : "result shape");
      snapshot = { status: "error", settings: null, degraded: null, issues: [] };
    }
    publish();
  }
  function startRead() {
    if (service == null || typeof service.state !== "function") {
      // 两条静默路径各留一行取证（不进词典、不改呈现）：service 为 null＝
      // 命名空间从未注入；有对象无 state＝方法面缺席。
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] settings runtime state unavailable",
        service == null ? "service not attached" : "state is not a function");
      inFlight = false;
      snapshot = { status: "error", settings: null, degraded: null, issues: [] };
      publish();
      return;
    }
    readSeq += 1;
    var myGeneration = generation;
    var mySeq = readSeq;
    inFlight = true;
    if (snapshot.status !== "ready") {
      snapshot = { status: "loading", settings: null, degraded: null, issues: [] };
      publish();
    }
    return Promise.resolve().then(function () { return service.state(); }).then(function (result) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      inFlight = false;
      if (pendingReload) { pendingReload = false; return startRead(); }
      applyResult(result);
    }, function (error) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      inFlight = false;
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] settings runtime state read failed", error);
      snapshot = { status: "error", settings: null, degraded: null, issues: [] };
      publish();
      if (pendingReload) { pendingReload = false; return startRead(); }
    });
  }
  function load() {
    if (inFlight) {
      pendingReload = true;
      return;
    }
    startRead();
  }
  return {
    store: {
      subscribe: function (listener) {
        listeners.push(listener);
        return function () {
          var index = listeners.indexOf(listener);
          if (index !== -1) listeners.splice(index, 1);
        };
      },
      getSnapshot: function () { return snapshot; }
    },
    load: load,
    reload: function () { pendingReload = false; return startRead(); },
    accept: function (value) {
      readSeq++;
      inFlight = false;
      applyResult({ ok: true, value: value });
      if (pendingReload) { pendingReload = false; load(); }
    },
    attach: function (remoteService) {
      generation += 1;
      service = remoteService;
      pendingReload = false;
      inFlight = false;
      startRead();
    },
    detach: function () {
      generation += 1;
      service = null;
      pendingReload = false;
      inFlight = false;
      snapshot = { status: "error", settings: null, degraded: null, issues: [] };
      publish();
    }
  };
}

function presetCandidateRows(catalogReady, catalogItems, savedIds, draftIds) {
  var rows = [];
  var listed = Object.create(null);
  var i;
  if (catalogReady === true && Array.isArray(catalogItems)) {
    for (i = 0; i < catalogItems.length; i += 1) {
      var item = catalogItems[i];
      listed[item.id] = true;
      rows.push({
        id: item.id, name: item.name,
        broken: item.broken ? item.broken : undefined, absent: false
      });
    }
  }
  function addExtra(id) {
    if (listed[id]) return;
    listed[id] = true;
    rows.push({ id: id, name: undefined, broken: undefined, absent: catalogReady === true });
  }
  for (i = 0; i < savedIds.length; i += 1) addExtra(savedIds[i]);
  for (i = 0; i < draftIds.length; i += 1) addExtra(draftIds[i]);
  return rows;
}

// 与宿主 agent-preset-registry 的显示规则一致：只有未指定名称的内置项使用译名。
var HOST_BUILTIN_PRESET_IDS = ["standard", "chat", "ptc", "minimal", "cordis"];

function presetDisplayName(presetId, rosterName, t) {
  var named = typeof rosterName === "string" && rosterName !== "";
  if (OWN_PRESET_IDS.indexOf(presetId) !== -1) {
    var ownKey = "preset.name." + presetId;
    return !named || rosterName === presetId || rosterName === DICTIONARIES.zh[ownKey]
      ? t(ownKey) : rosterName;
  }
  if (rosterName === undefined && HOST_BUILTIN_PRESET_IDS.indexOf(presetId) !== -1) {
    return t("preset.name." + presetId);
  }
  return named ? rosterName : presetId;
}

/**
 * 范围摘要的预设名单文本（需求 5.7.6：`{预设列表}` 用真实显示名，缺名用 ID；需
 * 区分同名对象时同时显示 ID）。目录就绪时按 ID 取宿主目录里的显示名称——显示
 * 名经 `presetDisplayName` 解析（本包预设与宿主内置预设按界面语言取名，其余
 * 用名册名称）；目录未就绪（尚未读取、读取中、失败）或 ID 不在目录时没有名册
 * 名称，这两类仍按固定名称显示，其他预设显示 ID 原文。显示名相同的条目有两
 * 个及以上时（无论是否都进了名单），名单中该名称的条目写成「显示名（ID）」，
 * 括号写法随界面语言（`preset.nameWithId`），与工作指引块预设选择器一致。
 * @param {object} catalogState - 目录快照（`{status, items}`）。
 * @param {string[]} ids - 预设 ID 名单，显示顺序与传入顺序一致。
 * @param {Function} t - 文案函数。
 * @returns {string[]} 每个 ID 的显示文本。
 */
function presetSummaryNames(catalogState, ids, t) {
  var rosterNames = Object.create(null);
  var catalogIds = [];
  if (catalogState !== null && catalogState !== undefined && catalogState.status === "ready"
    && Array.isArray(catalogState.items)) {
    for (var i = 0; i < catalogState.items.length; i += 1) {
      var item = catalogState.items[i];
      if (item === null || typeof item !== "object" || typeof item.id !== "string") continue;
      catalogIds.push(item.id);
      rosterNames[item.id] = item.name;
    }
  }
  var sameName = Object.create(null);
  for (var c = 0; c < catalogIds.length; c += 1) {
    var catalogName = presetDisplayName(catalogIds[c], rosterNames[catalogIds[c]], t);
    sameName[catalogName] = (sameName[catalogName] || 0) + 1;
  }
  return ids.map(function (presetId) {
    var name = presetDisplayName(presetId, rosterNames[presetId], t);
    return sameName[name] > 1
      ? t("preset.nameWithId").replace("{名称}", name).replace("{ID}", presetId) : name;
  });
}

function PresetBindingBlock(props) {
  var state = props.state;
  var model = props.model;
  var t = props.t;
  var catalogState = React.useSyncExternalStore(
    props.catalog.store.subscribe, props.catalog.store.getSnapshot);
  var fieldState = state.fields.boundPresets;
  var draft = decodeBoundDraft(fieldState.text);
  var effective = Array.isArray(state.effective.boundPresets)
    ? state.effective.boundPresets : [];
  var id = "plugin-config-boundPresets";
  var messageId = id + "-message";
  var titleId = "ats-group-presets-title";
  var hint = resolveCopy(t, "hint.boundPresets");
  var disabled = !state.shell.writable || policyOf(state, ["settings", "boundPresets"]).canSet === false;
  var actions = model.actions();
  function toggle(idToToggle, checked) {
    var next = draft.filter(function (candidate) { return candidate !== idToToggle; });
    if (checked) next = next.concat([idToToggle]);
    actions.edit("boundPresets", JSON.stringify(next));
  }
  // 展示行集合（presetCandidateRows，SETTINGS-PRESET-STATE-01）：ready 态＝
  // 目录项 ∪ 已保存但目录缺席条目（absent 标注）∪ 草稿里不在目录的已勾选 ID；
  // loading/error 态＝已存绑定（value 层）∪ 草稿勾选的**并集**（§10.1，F04：
  // 新勾选未保存的草稿条目不因读取失败/装载中从界面消失——仍可见、可取消、
  // 可保存；已保存但草稿中已取消的条目仍显示、可再勾回，不标 absent）。读取
  // 状态由状态行标注——preset.loading／preset.unavailable／preset.failed，另
  // 附 preset.partial 说明行；已保存名单与草稿勾选分离表达：生效值行报已保存
  // 名单，复选框报草稿勾选，草稿与已保存名单不一致时加「保存后适用」摘要行。
  // 条目名称经 `presetDisplayName` 解析：本包预设与宿主内置预设按界面语言取
  // 固定名称，其余用名册名称、缺名用 ID（需求 5.4.1）。
  var rows = presetCandidateRows(
    catalogState.status === "ready",
    catalogState.status === "ready" ? catalogState.items : null,
    effective, draft.concat((state.plan || []).filter(function (item) {
      return item.nested && item.op.op !== "clearInvalid" && item.path[2] === "presets" && item.path[3];
    }).map(function (item) { return item.path[3]; })));
  var rowNames = Object.create(null);
  var draftIndex = Object.create(null);
  var i;
  for (i = 0; i < rows.length; i += 1) {
    rowNames[rows[i].id] = presetDisplayName(rows[i].id, rows[i].name, t);
  }
  var savedGuidance = normalizeGuidanceTools(state.effective.guidanceAndTools);
  var guidanceField = state.fields.guidanceAndTools;
  var draftGuidance = guidanceField !== undefined ? decodeGuidanceDraft(guidanceField.text) : savedGuidance;
  var guidanceEnabled = savedGuidance.enabled === true;
  for (i = 0; i < draft.length; i += 1) draftIndex[draft[i]] = true;
  // 摘要行（需求 5.7.6）：已保存范围摘要常驻（当前适用／当前不应用）；草稿
  // 名单与已保存名单不一致时另起「保存后适用」行（空草稿名单用空名单档）——
  // 未保存的勾选不冒充已保存。两行的 `{预设列表}` 都用显示名
  //（`presetSummaryNames`：缺名用 ID、同名附 ID）。
  var draftId = id + "-draft";
  var sameSet = JSON.stringify(draft.slice().sort()) === JSON.stringify(effective.slice().sort());
  var draftSummary = sameSet || (state.previewPending && state.planEntries?.boundPresets !== "set")
    || (!state.planEntries?.boundPresets && !state.clearRoot) ? null : (draft.length > 0
    ? splitListCopy(t("presets.appliesTo")) : t("presets.appliesToNone"));
  var effectiveText = !Array.isArray(state.effective.boundPresets)
    ? t("readout.effective").replace("{值}", t("readout.unknown"))
    : effective.length > 0
      ? presetSummaryNames(catalogState, effective, t).join(t("list.sep"))
      : t("preset.noneBound");
  var draftNamesText = draft.length > 0 ? presetSummaryNames(catalogState, draft, t).join(t("list.sep")) : null;

  // 持久坏值标出（设计 §5.2/§5.3）：块级标记与保存区阻止清单同源——下一值
  // 仍不合法才 aria-invalid；「需修复的原值」行（批准原文）按服务端回执去留，
  // 保存前一直在。原因原文只在有批准类别时渲染（名单三类）。
  var issue = state.issueByKey !== undefined ? state.issueByKey.boundPresets : undefined;
  var needsFix = issue === undefined ? undefined
    : issue.rawReadable === false ? t("needsFixUnreadable")
      : t("needsFixValue").replace("{原值}", rawDisplayText(issue.raw));
  var factId = id + "-fact";
  var reason = reasonOf(state, t, FIELD_BY_KEY.boundPresets);
  var reasonId = id + "-reason";
  var blockInvalid = fieldState.invalid === true
    || persistentBlockedOf(state, "boundPresets") || corruptFieldMark(state, "boundPresets");
  // 块级定位入口（UI-PRESET-ERROR-FOCUS-022）：保存区的「转到第一个错误」按
  // `plugin-config-<字段键>` 取元素并 focus；名单字段没有单值控件，把可聚焦的
  // 组区域放在该 id 上，键盘从保存区直达本字段，组名与原因经 aria 关联读出。
  // `aria-describedby` 两处（组容器与列表）：都同时引用摘要段和待保存段（有则引用）。
  var summaryIds = draftSummary === null ? messageId : messageId + " " + draftId;
  var describedBy = summaryIds
    + (needsFix === undefined ? "" : " " + factId)
    + (reason === undefined ? "" : " " + reasonId);
  function rowNotices(rowId) {
    var checked = draftIndex[rowId] === true;
    var wasChecked = effective.indexOf(rowId) !== -1;
    var notices = [];
    var savedEntry = savedGuidance.presets !== undefined ? savedGuidance.presets[rowId] : undefined;
    var savedChoice = guidanceToolEntryOf(savedGuidance, rowId);
    var draftChoice = guidanceToolEntryOf(draftGuidance, rowId);
    var edited = JSON.stringify(savedChoice) !== JSON.stringify(draftChoice);
    var retained = draftChoice.guidance.length > 0 || draftChoice.tools.schedule !== "none"
      || GUIDANCE_BOOL_TOOL_KEYS.some(function (key) { return draftChoice.tools[key]; });
    if (!checked) {
      if (wasChecked && savedEntry !== undefined && guidanceEnabled) {
        var hasGuidance = Array.isArray(savedEntry.guidance) && savedEntry.guidance.length > 0;
        var hasTools = savedEntry.tools !== undefined && (
          savedEntry.tools.schedule !== "none" || savedEntry.tools.asyncWorkflow === true
          || savedEntry.tools.workflow === true || savedEntry.tools.pluginManager === true
          || savedEntry.tools.pluginMarket === true || savedEntry.tools.cordisInspect === true);
        if (hasGuidance && hasTools) notices.push(t("preset.impact.both"));
        else if (hasGuidance) notices.push(t("preset.impact.guidance"));
        else if (hasTools) notices.push(t("preset.impact.tools"));
      }
      if (state.planEntries?.guidanceAndTools !== "unset") {
        if (edited) notices.push(t("preset.retainEdits"));
        else if (wasChecked && retained) notices.push(t("preset.retain"));
      }
    } else if (!wasChecked && retained && !edited && draftGuidance.enabled) {
      notices.push(t("preset.reapply"), t("preset.reapplyHint"));
    }
    GUIDANCE_TOOL_STATUS_KEYS.forEach(function (key) {
      notices.push(...operationNotices(state, rowId, key, t));
    });
    return notices;
  }
  return React.createElement("div", {
    className: "ats-enum-field", key: "boundPresets",
    id: id, tabIndex: -1,
    role: "group",
    "aria-labelledby": titleId,
    "aria-describedby": describedBy + " " + pathId(["settings", "boundPresets"]),
    "aria-invalid": blockInvalid ? true : undefined
  },
    React.createElement("div", { className: "ats-enum-head" },
      itemControls(state, t, actions, ["settings", "boundPresets"], t(FIELD_BY_KEY.boundPresets.label)),
      catalogState.status === "error" ? null : React.createElement("button", {
        type: "button", className: "ats-enum-reset",
        disabled: catalogState.status === "loading",
        onClick: props.refresh
      }, t("preset.refresh"))),
    // 生效值行（value 层的事实，与草稿分离——未保存的勾选不冒充生效）。
    needsFix === undefined ? null : React.createElement("p", {
      id: factId, className: "ats-enum-message ats-field-fact"
    }, needsFix),
    // 名单类坏值的人读原因（需求 5.6：不只显示配置键；保存区清单同源）——只在
    // 有批准原文的类别出现，并与组区域 aria-describedby 关联，定位后可直接读到。
    reason === undefined ? null : React.createElement("p", {
      id: reasonId, className: "ats-enum-message"
    }, reason),
    // 说明与已保存范围各占一行（`ats-preset-summary`）：范围句是状态事实。待保存句
    // 独立成段 `ats-preset-draft`（设计 5 C）：未保存修改单独一段，主文字色与摘要区分。
    React.createElement("p", { id: messageId, className: "ats-enum-message ats-preset-summary" },
      hint === undefined ? null : React.createElement("span", null, hint),
      hint === undefined ? null : React.createElement("br", null),
      Array.isArray(state.effective.boundPresets) && effective.length > 0
        ? listCopyNode(splitListCopy(t("preset.effectiveList")), effectiveText)
        : effectiveText),
    draftSummary === null ? null : React.createElement("p", {
      id: draftId, className: "ats-enum-message ats-preset-draft ats-sec-input"
    }, typeof draftSummary === "string" ? draftSummary : listCopyNode(draftSummary, draftNamesText)),
    // 状态行（需求 5.7.6）：读取中/失败时条目区退回已存绑定∪草稿（§10.1，
    // F04），按读取状态标注——loading、失败（可重试）、目录空（与失败区分）、
    // 服务缺席（与普通失败区分）；读取中/失败且只显示已有项时加「当前只显示
    // 已有选择和未保存的修改」说明行。
    catalogState.status === "loading"
      ? React.createElement("p", { className: "ats-enum-message ats-preset-status" }, t("preset.loading"))
      : catalogState.status === "ready" && catalogState.items.length === 0
      ? React.createElement("p", { className: "ats-enum-message ats-preset-status" }, t("preset.empty"))
      : catalogState.status === "error"
      ? React.createElement(React.Fragment, null,
        React.createElement("p", { className: "ats-enum-message ats-preset-status", "aria-invalid": true },
          catalogState.malformed === true
            ? t("preset.malformed")
            : catalogState.unavailable === true
            ? t("preset.unavailable")
            : t("preset.failed"),
          " ",
          React.createElement("button", {
            type: "button", className: "ats-enum-reset",
            onClick: props.refresh
          }, t("preset.retry"))),
        // 读取失败的原因详情（设计 2 B）：默认只显示失败原文与重试，原始诊断经
        // 「查看详情」展开后以「原因：{原因}」显示（需求 5.7.6）。
        catalogState.unavailable === true || catalogState.malformed === true
          || typeof catalogState.error !== "string" || catalogState.error === ""
          ? null
          : React.createElement("div", { className: "ats-enum-message ats-preset-reason" },
            React.createElement(WhyDetails, {
              controlsId: id + "-catalog", label: t("preset.viewDetails"), nameLabel: t("preset.viewDetails"),
              lines: [t("preset.reason").replace("{原因}", catalogState.error)]
            })))
      : null,
    catalogState.status !== "ready" && rows.length > 0
      ? React.createElement("p", { className: "ats-enum-message ats-preset-status" }, t("preset.partial"))
      : null,
    rows.length > 0 ? React.createElement("ul", {
      // UI-SETTINGS-AX + 需求 5.7.4「适用预设目录入口」：选择列表以目录入口
      // 词典键为可及名（组标题管分组语义，入口键管选择控制），说明行随
      // describedby 常驻可达（需求 §5.4「常驻说明」对非字段控件同样成立）。
      className: "ats-preset-list", role: "group",
      "aria-label": t("preset.chooseEntry"),
      "aria-describedby": describedBy
    }, rows.map(function (row) {
      var checked = draftIndex[row.id] === true;
      var notices = rowNotices(row.id);
      // RA-BIND-BROKEN：异常项（broken 为 truthy——宿主实测是诊断字符串）未绑定
      // 禁止新增勾选；已绑定允许取消（绑定只取消、不新增，不给装不上的预设开口）。
      var rowDisabled = disabled || (row.broken !== undefined && !checked);
      return React.createElement("li", { key: row.id, className: "ats-preset-item" },
        React.createElement("input", {
          type: "checkbox",
          id: id + "-" + row.id,
          checked: checked,
          disabled: rowDisabled,
          onChange: function (event) { toggle(row.id, event.target.checked); }
        }),
        React.createElement("label", { htmlFor: id + "-" + row.id },
          rowNames[row.id],
          rowNames[row.id] !== row.id
            ? React.createElement("span", { className: "ats-preset-id" }, row.id) : null),
        notices.length > 0 ? React.createElement(React.Fragment, null, notices.map(function (notice, index) {
          return React.createElement("span", { key: index, className: "ats-preset-note" }, notice);
        })) : null,
        row.absent === true
          ? React.createElement("span", { className: "ats-preset-note" }, t("preset.absent"))
          : row.broken !== undefined
          ? React.createElement("span", { className: "ats-preset-note" },
            // 异常标记（需求 5.7.6）：装载失败条目显「此预设未能加载」；宿主
            // 诊断字符串（可能多行）经「查看详情」展开、原文随「原因：」透传
            //（RA-BIND-BROKEN，5.7.1 保留原样）；布尔 true（无诊断可给）只显标记。
            t("preset.broken"),
            typeof row.broken === "string" && row.broken !== ""
              ? React.createElement(BrokenDetails, { reason: row.broken, t: t, controlsId: id + "-" + row.id + "-broken" })
              : null)
          : null);
    })) : null);
}

/**
 * 工作指引与工具块（需求 5.4.1/5.4.2/5.7.13）：
 * 总开关、按已勾选预设选择的编辑对象、两个默认收起的子组（工作指引开关与
 * 原文预览、关闭不常用的工具）。全部修改写入 guidanceAndTools 草稿，保存沿用
 * 卡片统一保存出口。
 */
var GUIDANCE_TOOL_SPECS = [
  { key: "asyncWorkflow", label: "guidance.tool.asyncWorkflow", note: "guidance.tool.workflowNote" },
  { key: "workflow", label: "guidance.tool.workflow", note: "guidance.tool.workflowNote" },
  { key: "pluginManager", label: "guidance.tool.pluginManager", note: "guidance.tool.pluginManagerNote" },
  { key: "pluginMarket", label: "guidance.tool.pluginMarket", note: "guidance.tool.pluginMarketNote" },
  { key: "cordisInspect", label: "guidance.tool.cordisInspect", note: "guidance.tool.cordisInspectNote" }
];
var GUIDANCE_TOOL_STATUS_KEYS = ["schedule", "asyncWorkflow", "workflow", "pluginManager", "pluginMarket", "cordisInspect"];

function guidanceToolEntryOf(guidance, presetId) {
  var presets = guidance !== null && typeof guidance === "object" && guidance.presets !== undefined ? guidance.presets : {};
  var entry = Object.hasOwn(presets, presetId) ? presets[presetId] : undefined;
  var empty = {
    guidance: [],
    tools: { schedule: "none", asyncWorkflow: false, workflow: false, pluginManager: false,
      pluginMarket: false, cordisInspect: false }
  };
  if (entry === undefined || entry === null || typeof entry !== "object") return empty;
  var tools = entry.tools !== null && typeof entry.tools === "object" && !Array.isArray(entry.tools) ? entry.tools : {};
  return {
    guidance: guidanceIdsFrom(entry.guidance),
    tools: Object.assign({ ...empty.tools }, tools)
  };
}

function operationNotices(state, presetId, key, t) {
  var result = state.toolStatus?.[presetId]?.operations?.[key];
  if (!result) return [];
  var label = t(key === "schedule" ? "guidance.tool.schedule.title" : "guidance.tool." + key);
  var entries = result.entries || { "": result };
  var lines = [];
  ["disable", "release"].forEach(function (direction) {
    ["failed", "unknown"].forEach(function (outcome) {
      var names = Object.keys(entries).filter(function (name) { return entries[name][direction] === outcome; });
      if (!names.length) return;
      var prefix = outcome === "failed" ? "guidance.tool.saveFailed" : "guidance.tool.saveUnknown";
      var affected = names[0] && key === "schedule"
        ? t("guidance.tool.affected").replace("{工具列表}", names.join(t("list.sep"))) : names[0];
      lines.push([label, affected, t(prefix + (direction === "disable" ? "Off" : "On"))].filter(Boolean).join(" · "));
    });
  });
  return lines;
}

function guidanceToolStatusOf(state, presetId, key) {
  var issue = state?.saveFeedback?.errorIssues?.find(function (i) {
    return i.toolStatus && pathKey(i.path) === pathKey(PRESETS_PATH.concat([presetId, "tools", key]));
  });
  if (issue) return issue.toolStatus;
  var all = state !== null && state !== undefined && state.toolStatus !== null
    && typeof state.toolStatus === "object" ? state.toolStatus : {};
  var preset = all[presetId];
  if (preset === null || typeof preset !== "object") return "unknown";
  var value = preset[key];
  return value === "provided" || value === "missing" || value === "conditional" || (key === "schedule" && value === "partial")
    || value === "failed" ? value : "unknown";
}

function displayTextOfToolStatus(t, status) {
  if (status === "failed") return t("guidance.tool.failed");
  if (status === "missing") return t("guidance.tool.missing");
  if (status === "conditional") return t("guidance.tool.conditional");
  if (status === "unknown") return t("guidance.tool.unknown");
  return null;
}

function GuidanceToolsBlock(props) {
  var state = props.state;
  var model = props.model;
  var t = props.t;
  var catalog = props.catalog;
  var catalogState = React.useSyncExternalStore(
    catalog.store.subscribe, catalog.store.getSnapshot);
  var fieldState = state.fields.guidanceAndTools;
  var draft = decodeGuidanceDraft(fieldState !== undefined ? fieldState.text : "");
  var rawSaved = state.effective.guidanceAndTools;
  var saved = normalizeGuidanceTools(rawSaved);
  var dirty = state.fieldDirty !== undefined && state.fieldDirty.guidanceAndTools === true;
  var actions = model.actions();
  var disabled = !state.shell.writable;
  var boundDraft = decodeBoundDraft(state.fields.boundPresets.text);
  var boundIds = boundDraft.slice();
  var selectionState = React.useState(boundIds.length > 0 ? boundIds[0] : null);
  var selected = selectionState[0];
  var setSelected = selectionState[1];
  var effectiveSelected = selected !== null && boundIds.indexOf(selected) !== -1
    ? selected : (boundIds.length > 0 ? boundIds[0] : null);
  var guidanceOpenState = React.useState(false);
  var guidanceOpen = guidanceOpenState[0];
  var setGuidanceOpen = guidanceOpenState[1];
  var toolsOpenState = React.useState(false);
  var toolsOpen = toolsOpenState[0];
  var setToolsOpen = toolsOpenState[1];
  React.useEffect?.(function () {
    var path = props.jump?.path;
    if (!path?.[3] || !boundIds.includes(path[3])) return;
    setSelected(path[3]);
    if (path[4] === "tools") setToolsOpen(true);
    if (path[4] === "guidance") setGuidanceOpen(true);
  }, [props.jump]);
  var entry = effectiveSelected === null ? guidanceToolEntryOf(draft, "")
    : guidanceToolEntryOf(draft, effectiveSelected);
  var savedEntry = effectiveSelected === null ? guidanceToolEntryOf(saved, "")
    : guidanceToolEntryOf(saved, effectiveSelected);
  function leafPath(kind, key) { return PRESETS_PATH.concat([effectiveSelected, kind, key]); }
  function leafPending(kind, key) { return state.itemsByPath?.has(pathKey(leafPath(kind, key))); }
  function leafDisabled(kind, key) {
    return disabled || pendingClear || policyOf(state, leafPath(kind, key)).canSet === false;
  }
  var guidanceShared = state.runtime?.writeLayer === "home" && state.shell.writable === true;
  function leafControls(kind, key) {
    var path = leafPath(kind, key);
    return itemControls(state, t, actions, path, pathLabel(path, t, false), undefined, guidanceShared);
  }
  function toggleMaster(checked) { actions.setLeaf(ENABLED_PATH, checked); }
  function toggleGuidance(key, checked) { actions.setLeaf(leafPath("guidance", key), checked); }
  function setToolBoolean(key, checked) { actions.setLeaf(leafPath("tools", key), checked); }
  function setSchedule(value) { actions.setLeaf(leafPath("tools", "schedule"), value); }
  var id = "plugin-config-guidanceAndTools";
  var titleId = id + "-title";
  var messageId = id + "-message";
  var helpId = id + "-help";
  var help = resolveCopy(t, "help.guidanceTools");
  var helpA11y = help === undefined ? undefined
    : t("help.a11yName").replace("{名称}", t("group.guidanceAndTools"));
  var helpOpenState = React.useState(false);
  var helpOpen = helpOpenState[0];
  var setHelpOpen = helpOpenState[1];
  var presetId = "plugin-config-guidance-preset";
  var presetNames = Object.create(null);
  for (var n = 0; n < boundIds.length; n += 1) {
    presetNames[boundIds[n]] = presetSummaryNames(catalogState, [boundIds[n]], t)[0];
  }
  var hasSavedChoices = Object.keys(saved.presets).length > 0;
  // 仅在已保存的总开关本就关闭时提示「暂不生效」；草稿刚关闭而尚未保存时，
  // 当前设置仍然生效，由 turnOffWarning 说明保存后的影响。
  var pendingClear = !!state.itemsByPath?.get(pathKey(PRESETS_PATH));
  var presetsRestricted = pendingClear && isRestricted(state, PRESETS_PATH);
  var presetsPolicy = pendingClear ? policyOf(state, PRESETS_PATH) : undefined;
  var presetsLimit = presetsPolicy ? restrictionKey(presetsPolicy) : null;
  var guidanceOverridden = state.runtime?.canClearPresets === true && !state.plan?.some(function (item) {
    return item.nested && item.path[2] === "presets" && item.op.op !== "clearPresets";
  });
  var clearPrompt = React.useState(null);
  var confirming = clearPrompt[0] !== null && clearPrompt[0] === fieldState.text;
  var savedOffNote = !pendingClear && draft.enabled !== true && saved.enabled !== true && hasSavedChoices;
  var turnOffWarning = !pendingClear && !confirming && saved.enabled === true && draft.enabled !== true;
  var timingNote = draft.enabled === true && (saved.enabled !== true || dirty);
  var toolFailure = Array.isArray(state.saveFeedback?.errorIssues)
    && state.saveFeedback.errorIssues.some(function (item) {
      return item && item.toolStatus && Array.isArray(item.path);
    });
  var guidanceInvalid = fieldState.invalid === true || persistentBlockedOf(state, "guidanceAndTools") || toolFailure;
  var agentLangField = state.fields.agentLang;
  var previewLang = "en";
  if (agentLangField !== undefined && typeof agentLangField.text === "string") {
    var langText = agentLangField.text.trim();
    if (langText === "zh" || langText === "en") previewLang = langText;
    else if (langText === "") previewLang = state.effective.agentLang === "zh" ? "zh" : "en";
  } else {
    previewLang = state.effective.agentLang === "zh" ? "zh" : "en";
  }
  var previewUnsavedLanguage = (agentLangField !== undefined
    && typeof agentLangField.text === "string" && agentLangField.text.trim() !== ""
    && state.fieldDirty !== undefined && state.fieldDirty.agentLang === true)
    || (state.effective.agentLang !== "zh" && previewLang === "zh")
    || (state.effective.agentLang === "zh" && previewLang !== "zh");
  var hasCheckboxTools = false;
  var shownTools = effectiveSelected !== null;
  var toolRows = [];
  if (shownTools) {
    function addOperationNotices(key) {
      operationNotices(state, effectiveSelected, key, t).forEach(function (line, index) {
        toolRows.push(React.createElement("p", { key: key + "-outcome-" + index, role: "status", className: "ats-enum-message" }, line));
      });
    }
    var scheduleStatus = guidanceToolStatusOf(state, effectiveSelected, "schedule");
    var scheduleUndo = entry.tools.schedule !== "none";
    var scheduleProvided = scheduleStatus === "provided";
    var scheduleNote = displayTextOfToolStatus(t, scheduleStatus);
    var partial = scheduleStatus === "partial";
    var choices = scheduleProvided ? GUIDANCE_SCHEDULE_VALUES : partial
      ? GUIDANCE_SCHEDULE_VALUES.filter(function (value) { return value !== "queries" || entry.tools.schedule === value; })
      : scheduleUndo ? ["none", entry.tools.schedule] : ["none"];
    if (scheduleProvided || partial || scheduleUndo || leafPending("tools", "schedule")) toolRows.push(React.createElement("fieldset", { key: "schedule", className: "ats-guidance-tool-group" },
      React.createElement("legend", null, t("guidance.tool.schedule.title")),
      choices.map(function (value) {
        return React.createElement("label", { key: value, className: "ats-guidance-radio" },
          React.createElement("input", {
            type: "radio", name: id + "-schedule", value: value,
            checked: (entry.tools.schedule || "none") === value,
            "aria-describedby": pathId(leafPath("tools", "schedule")), disabled: leafDisabled("tools", "schedule") || (!scheduleProvided && value !== "none" && !(partial && value === "all")),
            onChange: function () { setSchedule(value); }
          }),
          React.createElement("span", null, t("guidance.tool.schedule." + value)));
      }),
      leafControls("tools", "schedule"),
      scheduleProvided && scheduleUndo ? React.createElement("p", { className: "ats-enum-message" },
        t("guidance.tool.schedule." + entry.tools.schedule + "Note")) : null,
      scheduleNote === null ? null : React.createElement("p", { className: "ats-enum-message" },
        scheduleNote,
        scheduleUndo && !leafDisabled("tools", "schedule") ? " " + t("guidance.tool.undo.radio") : "")));
    addOperationNotices("schedule");
    var visibleTools = GUIDANCE_TOOL_SPECS.filter(function (spec) {
      return leafPending("tools", spec.key) || entry.tools[spec.key] || guidanceToolStatusOf(state, effectiveSelected, spec.key) === "provided";
    });
    hasCheckboxTools = visibleTools.length > 0;
    visibleTools.forEach(function (spec, index) {
      var status = guidanceToolStatusOf(state, effectiveSelected, spec.key);
      var next = visibleTools[index + 1];
      toolRows.push(React.createElement("div", { key: spec.key, className: "ats-guidance-tool-item" },
        React.createElement("label", { className: "ats-guidance-check" },
          React.createElement("input", {
            type: "checkbox", id: controlId(leafPath("tools", spec.key)),
            checked: entry.tools[spec.key], disabled: leafDisabled("tools", spec.key),
            "aria-describedby": pathId(leafPath("tools", spec.key)),
            onChange: function (event) { setToolBoolean(spec.key, event.target.checked); }
          }),
          React.createElement("span", null, t(spec.label))),
        leafControls("tools", spec.key),
        status !== "provided" ? React.createElement("p", { className: "ats-enum-message" },
          displayTextOfToolStatus(t, status), leafDisabled("tools", spec.key) ? "" : " " + t("guidance.tool.undo.checkbox")) : null,
        next && next.note === spec.note ? null
          : React.createElement("p", { className: "ats-enum-message" }, t(spec.note))));
      addOperationNotices(spec.key);
    });
    GUIDANCE_TOOL_SPECS.filter(function (spec) { return !visibleTools.includes(spec); })
      .forEach(function (spec) { addOperationNotices(spec.key); });
    if (!toolRows.length) {
      var statuses = GUIDANCE_TOOL_STATUS_KEYS.map(function (key) {
        return guidanceToolStatusOf(state, effectiveSelected, key);
      });
      var emptyMessage = statuses.includes("failed") ? "guidance.tool.failed"
        : statuses.every(function (status) { return status === "missing"; })
          ? "guidance.tools.none" : statuses.includes("unknown") ? "guidance.tool.unknown" : "guidance.tool.conditional";
      toolRows.push(React.createElement("p", { key: "empty", className: "ats-enum-message" }, t(emptyMessage)));
    }
  }
  // 顶层 guidanceAndTools 损坏（只有不带 path 的 issue 才进 issueByKey）：走与修复区
  // 同一套 repairLines（原因、原值折叠、生效值、查看原因），不再把技术路径、整段
  // 未折叠 JSON 和英文原始诊断拼进正文（设计 3 B/C）。
  var issue = state.issueByKey?.guidanceAndTools;
  var factId = id + "-fact";
  return React.createElement("div", {
    className: "ats-enum-field ats-guidance-block",
    key: "guidanceAndTools", id: id, tabIndex: -1, role: "group",
    "aria-labelledby": titleId,
    "aria-describedby": messageId + (issue ? " " + factId : ""),
    "aria-invalid": guidanceInvalid ? true : undefined
  },
    guidanceShared ? React.createElement("p", { className: "ats-group-note" }, t("split.sharedGroup")) : null,
    issue ? itemControls(state, t, actions, ["settings", "guidanceAndTools"], t("group.guidanceAndTools"), undefined, guidanceShared) : null,
    React.createElement("div", { className: "ats-enum-head" },
      React.createElement("label", { className: "ats-guidance-master" },
        React.createElement("input", {
          type: "checkbox", id: controlId(ENABLED_PATH), checked: draft.enabled === true,
          disabled: disabled || policyOf(state, ENABLED_PATH).canSet === false,
          "aria-describedby": pathId(ENABLED_PATH),
          onChange: function (event) { toggleMaster(event.target.checked); }
        }),
        React.createElement("span", { className: "ats-enum-label", id: titleId }, t("guidance.enabled"))),
      itemControls(state, t, actions, ENABLED_PATH, t("guidance.enabled"), undefined, guidanceShared),
      React.createElement("span", { className: "ats-enum-labelGroup" },
        help === undefined ? null : (function () {
          var toggle = helpToggle(helpOpen, setHelpOpen);
          return React.createElement("button", {
            type: "button", className: "ats-help-button",
            "aria-label": helpA11y, "aria-expanded": helpOpen, "aria-controls": helpId,
            onClick: toggle.onClick, onKeyDown: toggle.onKeyDown
          }, React.createElement(P.IconQuestionOutlineRegular, { size: 14 }));
        })()),
      React.createElement("span", { className: "ats-enum-badges" },
        pendingClear && !isRestricted(state, PRESETS_PATH) ? React.createElement("span", { className: "ats-group-mark" }, t("pendingRemoval")) : null,
        guidanceOverridden || pendingClear ? React.createElement("button", {
          type: "button", className: "ats-enum-reset", disabled: pendingClear ? state.shell.saving : disabled,
          "aria-pressed": pendingClear,
          "aria-expanded": pendingClear ? undefined : confirming,
          "aria-controls": pendingClear ? undefined : id + "-clear",
          id: pathId(PRESETS_PATH),
          "aria-label": t(pendingClear ? "reset.undoAllPresets" : "reset.allPresets"),
          onClick: function () {
            if (pendingClear) actions.undoField(pathKey(PRESETS_PATH));
            else clearPrompt[1](confirming ? null : fieldState.text);
          }
        }, t(pendingClear ? "split.undo" : "reset.allPresets")) : null)),
    guidanceOverridden && !pendingClear ? React.createElement("div", {
      id: id + "-clear", hidden: !confirming
    }, confirming ? React.createElement(React.Fragment, null,
      React.createElement("p", { id: id + "-scope", className: "ats-enum-message" }, t("guidance.clearAllWarning")),
      React.createElement("button", {
        type: "button", className: "ats-enum-reset", disabled: disabled,
        "aria-describedby": id + "-scope",
        "aria-label": t("reset.allPresetsConfirm"),
        onClick: function () {
          clearPrompt[1](null);
          actions.clearPresets();
        }
      }, t("reset.allPresetsConfirm"))) : null) : null,
    issue ? React.createElement("div", {
      id: factId, className: "ats-repair-lines ats-field-fact"
    }, repairLines(state, Object.assign({}, issue, { path: ["settings", "guidanceAndTools"] }),
      ["settings", "guidanceAndTools"], t("group.guidanceAndTools"), t, actions, { id: factId })) : null,
    React.createElement("p", { id: messageId, className: "ats-enum-message" }, t("hint.guidanceAndTools")),
    savedOffNote ? React.createElement("p", { className: "ats-enum-message" }, t("guidance.savedOff")) : null,
    turnOffWarning ? React.createElement("p", { className: "ats-enum-message" }, t("guidance.turnOffWarning")) : null,
    pendingClear && !presetsRestricted ? React.createElement("p", { className: "ats-enum-message" }, t("guidance.clearAllWarning")) : null,
    presetsRestricted ? React.createElement("div", { className: "ats-policy" },
      React.createElement("span", null, t("split.blocked").replace("{名称}", pathLabel(PRESETS_PATH, t, false))),
      presetsLimit ? React.createElement(PolicyDetails, { policy: presetsPolicy, label: pathLabel(PRESETS_PATH, t, false), t: t, state: state }) : null) : null,
    state.plan?.map(function (item) {
      var path = item.path;
      if (!item.nested || !path?.[3] || boundIds.includes(path[3])
        || state.nestedIssues?.some(function (issue) { return pathKey(issue.path) === pathKey(path); })) return null;
      var name = pathLabel(path, t, true);
      return React.createElement("div", { key: pathKey(path) }, name,
        itemControls(state, t, actions, path, name, undefined, guidanceShared));
    }),
    boundIds.length === 0
      ? React.createElement("p", { className: "ats-enum-message" }, t("guidance.needPreset"))
      : React.createElement(React.Fragment, null,
        React.createElement("p", { className: "ats-enum-message" }, t("guidance.selectorHint")),
        React.createElement("label", { className: "ats-guidance-selector", htmlFor: presetId },
          React.createElement("span", { className: "ats-enum-label" }, t("preset.chooseOne")),
          React.createElement("select", {
            id: presetId,
            value: effectiveSelected === null ? "" : effectiveSelected,
            onChange: function (event) { setSelected(event.target.value); }
          }, boundIds.map(function (bid) {
            var name = presetNames[bid] || bid;
            return React.createElement("option", { key: bid, value: bid },
              name === bid || name.endsWith("(" + bid + ")") || name.endsWith("（" + bid + "）")
                ? name : t("preset.nameWithId").replace("{名称}", name).replace("{ID}", bid));
          }))),
        !disabled && state.planEntries?.boundPresets === "set" && Array.isArray(state.effective.boundPresets)
          && !state.effective.boundPresets.includes(effectiveSelected)
          ? React.createElement("p", { className: "ats-enum-message" }, t("guidance.newPresetNote")) : null,
        React.createElement("div", { className: "ats-guidance-sub" },
          React.createElement("button", {
            type: "button", className: "ats-subgroup-head",
            "aria-expanded": guidanceOpen,
            onClick: function () { setGuidanceOpen(!guidanceOpen); }
          }, groupChevron(), React.createElement("span", { className: "ats-subgroup-title" }, t("guidance.sub.guidance"))),
          guidanceOpen ? React.createElement("div", { className: "ats-guidance-guidance" },
            GUIDANCE_IDS.map(function (guidanceId) {
              return React.createElement("div", { key: guidanceId },
                React.createElement("label", { className: "ats-guidance-check" },
                React.createElement("input", {
                  type: "checkbox", id: controlId(leafPath("guidance", guidanceId)),
                  checked: entry.guidance.indexOf(guidanceId) !== -1,
                  disabled: leafDisabled("guidance", guidanceId), "aria-describedby": pathId(leafPath("guidance", guidanceId)),
                  onChange: function (event) { toggleGuidance(guidanceId, event.target.checked); }
                }),
                React.createElement("span", null, t("guidance." + guidanceId + ".label"))),
                leafControls("guidance", guidanceId),
                React.createElement("details", { className: "ats-guidance-preview" },
                  React.createElement("summary", null, t("guidance.preview.open")),
                  previewUnsavedLanguage ? React.createElement("p", { className: "ats-enum-message" },
                    t("guidance.preview.unsavedLanguage")) : null,
                  React.createElement("p", null, DICTIONARIES[previewLang]["guidance." + guidanceId + ".text"])));
            }),
            React.createElement("p", { className: "ats-enum-message" }, t("guidance.preview.note"))
          ) : null),
        React.createElement("div", { className: "ats-guidance-sub" },
          React.createElement("button", {
            type: "button", className: "ats-subgroup-head",
            "aria-expanded": toolsOpen,
            onClick: function () { setToolsOpen(!toolsOpen); }
          }, groupChevron(), React.createElement("span", { className: "ats-subgroup-title" }, t("guidance.sub.tools"))),
          toolsOpen ? React.createElement("div", { className: "ats-guidance-tools" },
            !disabled && draft.enabled === true && hasCheckboxTools
              ? React.createElement("p", { className: "ats-enum-message" }, t("guidance.tools.checkNote")) : null,
            toolRows
          ) : null)),
    timingNote ? React.createElement("p", { className: "ats-enum-message" }, t("guidance.timing")) : null,
    helpOpen && help !== undefined ? React.createElement("div", {
      id: helpId, role: "region", "aria-label": helpA11y, className: "ats-help-region"
    }, String(help).split("\n\n").map(function (paragraph, index) {
      return React.createElement("p", { key: index }, paragraph);
    })) : null);
}

function BrokenDetails(props) {
  var t = props.t;
  return React.createElement(React.Fragment, null, " ",
    React.createElement(WhyDetails, {
      controlsId: props.controlsId ?? "ats-broken",
      label: t("preset.viewDetails"), nameLabel: t("preset.viewDetails"),
      regionClassName: "ats-preset-note",
      lines: [t("preset.reason").replace("{原因}", props.reason)]
    }));
}

/**
 * 渲染一个单值字段的 `FieldShell` 节点（原 makeFieldNodes 的逐字段体抽出，
 * 供八组装配与保存区清单复用——设计 §5.5）。`id = "plugin-config-" + key`；
 * 毫秒字段的说明行带秒数读数（读数与说明文字解耦，见 composeHint）。帮助与
 * 说明走缺键回退（`resolveCopy`）：缺席/裸键名时按钮/说明文字退场（毫秒读数
 * 不退场）。徽标位新增「暂存清除」形态：用户层覆盖在场且官方 plan 含该字段
 * unset → 显示「保存后将移除自定义值」标记（设计 §4.6／§8.3；不按编辑态徽标
 * 的 overridden，也不排除开关/枚举）。
 *
 * @param {object} state - `projectCardState` 的投影（含 fieldDirty/userHas）。
 * @param {object} model - 模型实例（动作从这里取）。
 * @param {Function} t - 文案函数。
 * @param {object} field - FIELDS 表项。
 * @returns {object} FieldShell 元素。
 */
function fieldNodeOf(state, model, t, field, suppressShared) {
  var actions = model.actions();
  var fieldState = state.fields[field.key];
  var id = "plugin-config-" + field.key;
  // 生效段只取运行时快照（READOUT-01／需求 5.4 行 632）：非 ready 或 settings
  // 缺席时传 undefined，由 composeHint 显示「未知」；不读 describe 持久值。
  // 降级期**全部**字段都渲染生效读数；非降级期毫秒字段与 `maxResultChars`
  // 常显（需求 5.4 第 635 行「平时显示一个生效值」——数值输入框一旦有草稿，
  // 框内文字就不再是生效值，须由读数行补上）；开关、枚举与文本字段只在有
  // 草稿时显示（没有草稿时控件本身就是生效值）。
  var runtime = state.runtime;
  var runtimeReady = runtime !== undefined && runtime !== null && runtime.status === "ready"
    && runtime.settings !== null && typeof runtime.settings === "object";
  var runtimeValue = runtimeReady ? state.effective[field.key] : undefined;
  var showEffective = fieldState.emptyInput || runtimeValue === undefined || !runtime.confirmed || (runtimeReady && runtime.degraded !== null
    && runtime.degraded !== undefined && runtime.degraded !== "none");
  var inherited = state.planEntries[field.key] === "unset" || (state.clearRoot && !state.planEntries[field.key]);
  var hasDraft = inherited ? !state.previewPending : !!state.planEntries[field.key];
  var effectiveValue = field.ms === true || field.key === "maxResultChars" || showEffective
    || (hasDraft && isPlainValueField(field)) ? runtimeValue : undefined;
  // 覆盖徽标只认用户层字段是否存在（需求 5.4 第 634 行「覆盖依据是用户层是否保存了
  // 该字段，不按值是否恰好等于默认判断」）：官方 `field().overridden` 在草稿阶段就会
  // 变化，按它渲染会让未保存草稿或改回原值后的字段冒出自定义标记。`userHas`
  // 来自快照的 user 层键集，保存前不受草稿影响。
  var overridden = state.userHas[field.key] === true;
  var displayText = fieldState.text;
  var readout = inherited && hasDraft ? String(state.nextValue[field.key] ?? "") : displayText;
  var hint = composeHint(t, field, effectiveValue, readout, hasDraft, showEffective);
  // 留空说明（设计 6.7）：文本与数值框留空、没有暂存任何修改时，在说明行之后加
  // 「此项没有自定义值，留空不会保存修改。」——交给 FieldShell 的 extraHint 单独成段，
  // 不并入读数段；有暂存清除（planEntries 含该键）时不加。开关、枚举没有留空状态。
  var blankable = field.options === undefined && !field.flag
    && (field.ms === true || field.key === "maxResultChars" || isPlainValueField(field));
  var extraHint = blankable && fieldState.emptyInput === true
    && (state.planEntries === undefined || state.planEntries[field.key] === undefined)
    ? t("blankNoChange") : null;
  var label = t(field.label);
  var help = resolveCopy(t, "help." + field.key);
  if (field.key === "jobKind" && policyOf(state, ["settings", field.key]).canUnset === false) help = t("help.jobKind.noClear");
  var helpA11y = help === undefined ? undefined
    : t("help.a11yName").replace("{名称}", label);
  // 暂存清除（设计 §4.6／§8.3）：用户层覆盖在场（userHas）且官方 plan 含该字段
  // 的 unset 条目——两条清除路径（resetField 按钮／键入空文本）都产生 unset；
  // 开关/枚举点按钮同样产生（5.7.4 不限字段类型）。
  var pendingRemoval = state.planEntries[field.key] === "unset";
  // 持久坏值标出（设计 §5.2/§5.3）：issue 标记与保存区阻止清单同源——下一值
  // 仍不合法时控件 aria-invalid、原因行按批准原文渲染（没有原文的类别不渲染
  // 原因行）；用户改成合法草稿后两者退场，草稿非法走草稿错误。「需修复的原值」
  // 行（022 的技术事实行载体）另按服务端回执去留：保存前一直在，原值不因草稿
  // 修好而消失；生效值由读数行给出。
  var issue = state.issueByKey !== undefined ? state.issueByKey[field.key] : undefined;
  var needsFix;
  if (issue !== undefined) {
    needsFix = issue.rawReadable === false ? t("needsFixUnreadable")
      : t("needsFixValue").replace("{原值}", rawDisplayText(issue.raw));
  }
  // 整体损坏的显示标记（设计 §5.2）：持久层不可用，没有草稿的字段统一标出；
  // 合法草稿同样让位。
  var corruptMark = corruptFieldMark(state, field.key);
  var path = ["settings", field.key];
  var policy = policyOf(state, path);
  return React.createElement(FieldShell, {
    key: field.key,
    fieldKey: field.key, id: id, label: label,
    controls: itemControls(state, t, actions, path, label, undefined, suppressShared),
    policyId: pathId(path),
    hint: hint, extraHint: extraHint, help: help, helpA11y: helpA11y,
    overridden: overridden, overriddenLabel: t("overridden"),
    pendingRemoval: pendingRemoval, pendingRemovalLabel: t("pendingRemoval"),
    resetLabel: t("reset"),
    invalid: fieldState.invalid === true || chainHitOf(state, field.key) !== null
      || persistentBlockedOf(state, field.key) || corruptMark,
    invalidLabel: reasonOf(state, t, field),
    needsFix: needsFix,
    effective: runtimeValue,
    flag: field.flag === true,
    numeric: isNumericField(field),
    options: field.options,
    optionLabel: field.options === undefined ? undefined
      : function (option) { return t("opt." + field.key + "." + option); },
    disabled: !state.shell.writable || policy.canSet === false,
    text: displayText,
    onEdit: function (text) { actions.edit(field.key, text); },
    onReset: function () { actions.resetField(field.key); }
  });
}

/**
 * 边界值的单位文本（需求 5.7.4 行 750：范围原因必须带输入所用单位）：毫秒字段
 * 附「毫秒」／`ms`，`maxResultChars` 不加量词。
 * @param {Function} t - 文案函数。
 * @param {object} field - FIELDS 表项。
 * @param {number} value - 边界值。
 * @returns {string} 形如 `10000 毫秒` 的文本。
 */
function boundTextOf(t, field, value) {
  if (field.ms === true) return String(value) + " " + t("readout.msUnit");
  return String(value);
}

/** 名单三类原因（需求 5.7.4 批准原文，按 kind 分档）。 */
function listReasonOf(t, kind) {
  if (kind === "emptyId") return t("invalidListEmptyId");
  if (kind === "duplicateId") return t("invalidListDuplicateId");
  return t("invalidListShape");
}

/**
 * 字段的非法原因（设计 §5.2）：只返回**有批准原文**的类别，其余返回 undefined
 * ——调用方不渲染空原因行、也不拿原值行冒充原因。三段优先序（与保存区阻止
 * 清单同源）：
 * - 草稿非法：数值按整数性／越上界／低于下界／非数字；名单与工作指引无批准原文；
 * - 持久坏值且下一值仍不合法：条目取服务端回执的 issue（启动明细带 `raw`／
 *   `peers`），RPC 未就绪时取页面侧下一值的同名条目——`range` 按原值落界并带
 *   单位，`type` 数值按整数性／非数字，枚举／布尔／provider／jobKind 非字符串
 *   与工作指引形状无原文；`conflict` 给 `invalidPair.<左字段>`；`jobKindEmpty`
 *   与名单三类各有原文。用户改成合法草稿后下一值合法，本段不成立（原因行退场）；
 * - 草稿链式违例（左值字段命中）给 `invalidPair.<键>`；都不命中返回 undefined。
 * @param {object} state - 投影状态。
 * @param {Function} t - 文案函数。
 * @param {object} field - FIELDS 表项。
 * @returns {string|undefined} 本地化的非法原因。
 */
function reasonOf(state, t, field) {
  var fieldState = state.fields[field.key];
  var issue = state.issueByKey !== undefined ? state.issueByKey[field.key] : undefined;
  var pairHit = chainHitOf(state, field.key);
  if (fieldState !== undefined && fieldState.invalid === true) {
    if (!isNumericField(field)) return undefined;
    var draftNum = draftNumber(state, field.key);
    var intOnly = INTEGER_FIELDS[field.key] === true;
    // 非数字草稿给「请输入有效数字」；整数字段的非整数草稿优先给正整数原因
    // （5.7.4 两档并存时按草稿形态取更具体的一档）；能解析成数字的草稿先判
    // 上下界——1000001 是整数，给「不能大于 1000000」而不是「请输入正整数」。
    if (draftNum === null) return t("invalidNumber");
    if (intOnly && !Number.isInteger(draftNum)) return t("invalidInteger");
    if (draftNum > FIELD_MAX[field.key]) {
      return t("invalidRange").replace("{最大值}", boundTextOf(t, field, FIELD_MAX[field.key]));
    }
    if (FIELD_MIN[field.key] !== undefined && draftNum < FIELD_MIN[field.key]) {
      return t("invalidBelow").replace("{最小值}", boundTextOf(t, field, FIELD_MIN[field.key]));
    }
    return intOnly ? t("invalidInteger") : t("invalidNumber");
  }
  if (persistentBlockedOf(state, field.key)) {
    var source = state.clearRoot || state.planEntries?.[field.key] || issue?.kind === "conflict"
      ? nextIssueOf(state, field.key) : issue ?? nextIssueOf(state, field.key);
    if (source !== undefined) return issueReasonText(t, field, source);
  }
  if (pairHit !== null) {
    return t("invalidPair." + field.key)
      .replace("{较小字段}", t(field.label))
      .replace("{较大字段}", t(pairHit));
  }
  return undefined;
}

/**
 * 持久坏值条目 → 批准原因（设计 §4.6）：只覆盖有原文的类别，其余返回
 * `undefined`。与服务端 `issues`／页面侧 `clientIssues` 的 `kind` 同表。
 * @param {Function} t - 文案函数。
 * @param {object} field - FIELDS 表项。
 * @param {object} issue - `{key, kind, raw, peers?}`。
 * @returns {string|undefined} 本地化原因。
 */
function issueReasonText(t, field, issue) {
  if (issue === null || typeof issue !== "object") return undefined;
  if (issue.kind === "conflict") {
    var peer = Array.isArray(issue.peers) && issue.peers.length > 0 ? issue.peers[0] : undefined;
    var pair = CHAIN_PAIRS.find(function (keys) { return keys.includes(field.key) && keys.includes(peer); });
    if (!pair) return undefined;
    return t("invalidPair." + pair[0])
      .replace("{较小字段}", t(FIELD_BY_KEY[pair[0]].label))
      .replace("{较大字段}", t(FIELD_BY_KEY[pair[1]].label));
  }
  if (issue.kind === "range") {
    if (typeof issue.raw === "number" && issue.raw > FIELD_MAX[field.key]) {
      return t("invalidRange").replace("{最大值}", boundTextOf(t, field, FIELD_MAX[field.key]));
    }
    if (typeof issue.raw === "number" && FIELD_MIN[field.key] !== undefined
      && issue.raw < FIELD_MIN[field.key]) {
      return t("invalidBelow").replace("{最小值}", boundTextOf(t, field, FIELD_MIN[field.key]));
    }
    return isNumericField(field) ? t("invalidNumber") : undefined;
  }
  if (field.guidance) {
    return (issue.rawReadable !== false && guidanceToolsProblem(issue.raw, t)) || t("group.invalid");
  }
  if (issue.kind === "type") {
    if (field.options) return enumReason(t, field.options);
    if (field.flag) return t("invalidBoolean");
    if (field.key === "jobKind") return t("invalidNonempty");
    if (field.key === "subagentProvider") return t("invalidText");
    if (!isNumericField(field)) return t("group.invalid");
    return INTEGER_FIELDS[field.key] === true && typeof issue.raw === "number"
      ? t("invalidInteger") : t("invalidNumber");
  }
  if (issue.kind === "jobKindEmpty") return t("invalidJobKindEmpty");
  if (issue.kind === "list" || issue.kind === "emptyId" || issue.kind === "duplicateId") {
    return listReasonOf(t, issue.kind);
  }
  return t("group.invalid");
}

function enumReason(t, options) {
  return t("invalidEnum").replace("{可选值}", options.join(", "));
}

/** 组（含子组与绑定块）的字段键集——组级标记与「转到第一个错误」的映射源。 */
function groupFieldKeys(group) {
  var keys = group.fields === undefined ? [] : group.fields.slice();
  if (group.sub !== undefined) keys = keys.concat(group.sub.fields);
  if (group.binding === true) keys.push("boundPresets");
  if (group.key === "guidanceAndTools") keys.push("guidanceAndTools");
  return keys;
}

/** 字段 → 所属组／子组的映射（构建一次）：`FIELD_BY_KEY`／`FIELD_GROUP_OF`／`FIELD_SUBGROUP_OF`。 */
var FIELD_BY_KEY = {};
var FIELD_GROUP_OF = {};
var FIELD_SUBGROUP_OF = {};
(function () {
  for (var i = 0; i < FIELDS.length; i += 1) FIELD_BY_KEY[FIELDS[i].key] = FIELDS[i];
  for (var g = 0; g < FIELD_GROUPS.length; g += 1) {
    var group = FIELD_GROUPS[g];
    var keys = groupFieldKeys(group);
    for (var k = 0; k < keys.length; k += 1) FIELD_GROUP_OF[keys[k]] = group.key;
    if (group.sub !== undefined) {
      for (var s = 0; s < group.sub.fields.length; s += 1) {
        FIELD_SUBGROUP_OF[group.sub.fields[s]] = group.sub.key;
      }
    }
  }
})();

/**
 * 组级标记（设计 §5.5）：「有未保存修改」（组内任一字段有合法或非法草稿——
 * 按卡片层的已接受基线比对，见 createCardModel）与「有设置需要修正」（组内
 * 任一字段 invalid 或链式违例叠加）。标记是文本徽标，不依赖颜色单独可辨，
 * 展开时常驻标题行、收起时是唯一的组内状态入口。「有未保存修改」用宿主
 * `P.Tag`（`neutral`）；「有设置需要修正」自绘 `.ats-group-invalid`（浅色底上
 * 宿主 `warning` 色调对比不足，见样式表注释）——自绘 pill 的底色与展开态/hover
 * 组头底色同值，五个默认展开组里会互相吞掉，故两者都不复用字段级的
 * `.ats-group-mark`；「保存后将移除自定义值」仍用该自绘标记。
 */
function groupStatus(state, keys) {
  var unsaved = false;
  var invalid = false;
  if (state.corrupt === true && !state.clearRoot && keys.some(function (key) { return corruptFieldMark(state, key); })) invalid = true;
  for (var i = 0; i < keys.length; i += 1) {
    var key = keys[i];
    if (state.fieldDirty !== undefined && state.fieldDirty[key] === true) unsaved = true;
    var fieldState = state.fields[key];
    if (fieldState !== undefined && fieldState.invalid === true) invalid = true;
    if (chainHitOf(state, key) !== null) invalid = true;
    // 组级「有设置需要修正」也覆盖持久坏值（设计 §5.2）：与保存区阻止清单同源
    // ——下一值仍不合法才亮，用户改成合法草稿后随之退场。
    if (persistentBlockedOf(state, key) || state.restricted?.some(function (item) { return item.field === key; })) invalid = true;
  }
  return { unsaved: unsaved, invalid: invalid };
}

/** 组头展开指示箭头（12px 下箭头；几何照宿主设置组 `IconChevronDownOutlineRegular`
 * 的 12px 用法，冻结模块表未导出该图标时保留手写 SVG）。旋转只由 CSS 按
 * `aria-expanded` 驱动：收起 -90°（朝右）、展开 0°（朝下）——与宿主设置组一致；
 * `prefers-reduced-motion` 下不做旋转过渡；箭头 `aria-hidden`，开合语义由按钮的
 * `aria-expanded` 承担。组头、子组头与工作指引块内折叠行共用。 */
function groupChevron() {
  return React.createElement("span", {
    className: "ats-group-chevron", "aria-hidden": "true"
  }, React.createElement("svg", {
    viewBox: "0 0 12 12", width: 12, height: 12, focusable: "false"
  }, React.createElement("path", {
    d: "M3 4.5L6 7.5L9 4.5", fill: "none", stroke: "currentColor",
    strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round"
  })));
}

/**
 * 八组渐进披露的组壳（设计 §5.5）：组标题行＝折叠按钮（`type="button"`、
 * `aria-expanded`、`aria-controls` 关联组 region、可访问名称＝组标题词典键）
 * ＋组级标记＋展开指示箭头；组级帮助（`groupHelp`——命令与等待组 `help.commands`
 * 默认展开、发送给 Agent 的内容组 `help.agentContent` 默认收起；带圈问号、开合
 * 同字段帮助；需求 5.5：显示在组标题下方、独立收起）长在组头下；组 region 仅
 * 展开时渲染。不再渲染常驻组说明：
 * 同一组说明只在问号里出现一份，收起后不残留（需求 5.5「说明只出现一份」）。
 * 开合是**纯显示**：不碰草稿/保存/错误/读数；开合态由卡片层持有（会话内保持、
 * 离开页面丢弃，「转到第一个错误」可展开目标组）；组级帮助开合态是组壳局部
 * state（同字段帮助），不影响组开合或草稿。
 *
 * @param {object} props - `{group, t, open, onToggle, status, children}`。
 * @returns {object} React 元素。
 */
function GroupShell(props) {
  var t = props.t;
  var group = props.group;
  var regionId = "ats-group-" + group.key;
  var helpOpenState = React.useState(group.helpOpen === true);
  var helpOpen = helpOpenState[0];
  var setHelpOpen = helpOpenState[1];
  var groupHelp = group.groupHelp === undefined ? undefined : resolveCopy(t, group.groupHelp);
  var groupTitle = t("group." + group.key);
  var helpA11y = groupHelp === undefined ? undefined
    : t("help.a11yName").replace("{名称}", groupTitle);
  var helpId = regionId + "-help";
  return React.createElement("section", {
    className: "ats-group ats-group-card", key: group.key,
    "data-open": props.open === true ? "true" : "false"
  },
    React.createElement("div", { className: "ats-group-headrow" },
      React.createElement("button", {
        type: "button", className: "ats-group-head",
        "aria-expanded": props.open === true ? "true" : "false",
        "aria-controls": regionId,
        onClick: props.onToggle
      },
        groupChevron(),
        React.createElement("span", { className: "ats-group-title", id: regionId + "-title" }, groupTitle),
        props.status.unsaved === true || props.status.invalid === true
          ? React.createElement("span", { className: "ats-group-marks" },
            props.status.unsaved === true
              ? React.createElement(P.Tag, { tone: "neutral" }, t("group.unsaved")) : null,
            props.status.invalid === true
              ? React.createElement("span", { className: "ats-group-invalid" }, t("group.invalid")) : null)
          : null),
      groupHelp === undefined ? null : (function () {
        var toggle = helpToggle(helpOpen, setHelpOpen);
        return React.createElement("button", {
          type: "button",
          className: "ats-help-button",
          "aria-label": helpA11y,
          "aria-expanded": helpOpen,
          "aria-controls": helpId,
          onClick: toggle.onClick,
          onKeyDown: toggle.onKeyDown
        }, React.createElement(P.IconQuestionOutlineRegular, { size: 14 }));
      })()),
    helpOpen && groupHelp !== undefined ? React.createElement("div", {
      id: helpId, role: "region", "aria-label": helpA11y,
      className: "ats-help-region ats-group-help"
    }, String(groupHelp).split("\n\n").map(function (paragraph, index) {
      return React.createElement("p", { key: index }, paragraph);
    })) : null,
    props.open === true ? React.createElement("div", {
      id: regionId, className: "ats-group-region ats-group-body"
    }, props.children) : null);
}

/**
 * 待答组内的可折叠子组（「等待与加时」，设计 §5.5）：结构与组壳同构（折叠按钮
 * ＋箭头＋region），无组级标记（子组字段的未保存/错误冒泡到所属组的标记），
 * 默认收起——已有值可保持、可编辑，收起不阻碍。
 *
 * @param {object} props - `{sub, t, open, onToggle, children}`。
 * @returns {object} React 元素。
 */
function SubgroupShell(props) {
  var t = props.t;
  var sub = props.sub;
  var regionId = "ats-group-" + sub.key;
  return React.createElement("div", { className: "ats-subgroup", key: sub.key },
    React.createElement("button", {
      type: "button", className: "ats-subgroup-head",
      "aria-expanded": props.open === true ? "true" : "false",
      "aria-controls": regionId,
      onClick: props.onToggle
    },
      groupChevron(),
      React.createElement("span", { className: "ats-subgroup-title" }, t("group." + sub.key))),
    props.open === true ? React.createElement("div", { id: regionId, className: "ats-group-region" },
      props.children) : null);
}

/**
 * 按八组装配表单主体（设计 §5.5：makeFieldNodes 平铺列表改为按组装配）。
 * 绑定组的内容是 `PresetBindingBlock` 整块；工作指引与工具组是
 * `GuidanceToolsBlock` 整块；目标继续组是开关字段加授权未知提示行
 * （`goal.authUnknown`，按状态快照现值）；其余组为 `FieldShell` 字段序列，
 * 待答组尾部嵌「等待与加时」子组。
 *
 * @param {object} state - 投影状态。
 * @param {object} model - 模型实例。
 * @param {Function} t - 文案函数。
 * @param {object} ui - 分组开合、预设目录、刷新和跳转操作。
 * @returns {object[]} 八个组元素（顺序 = FIELD_GROUPS = 需求 5.5 顺序）。
 */
function sharedSettingsFields(state, keys) {
  if (!Array.isArray(keys) || keys.length < 2) return [];
  var shared = keys.filter(function (key) {
    var policy = policyOf(state, ["settings", key]);
    return policy.writeLayer === "home" && (policy.canSet || policy.canUnset);
  });
  return shared.length === keys.length ? shared : [];
}
function makeGroupNodes(state, model, t, ui) {
  return FIELD_GROUPS.map(function (group) {
    var status = groupStatus(state, groupFieldKeys(group));
    var children;
    if (group.binding === true) {
      children = React.createElement(PresetBindingBlock, {
        key: "boundPresets", state: state, model: model, t: t, catalog: ui.catalog, refresh: ui.refresh
      });
    } else {
      var groupShared = sharedSettingsFields(state, group.fields);
      children = groupShared.length > 0
        ? [React.createElement("p", { key: "shared-group", className: "ats-group-note" }, t("split.sharedGroup"))]
        : [];
      for (var gi = 0; gi < group.fields.length; gi += 1) {
        children.push(fieldNodeOf(state, model, t, FIELD_BY_KEY[group.fields[gi]], groupShared.length > 0));
      }
      if (group.key === "guidanceAndTools") {
        children.push(React.createElement(GuidanceToolsBlock, {
          key: "guidanceAndTools", state: state, model: model, t: t, catalog: ui.catalog, jump: ui.jump
        }));
      }
      // 读取失败不代表服务端已判定开关未知。
      if (group.goal && state.runtime?.status === "ready" && state.runtime.goalConfirmed === false) {
        children.push(React.createElement("p", {
          key: "goal-auth-unknown", className: "ats-group-note", role: "status"
        }, t("goal.authUnknown")));
      }
      if (group.sub !== undefined) {
        var subShared = sharedSettingsFields(state, group.sub.fields);
        var subChildren = subShared.length > 0
          ? [React.createElement("p", { key: "shared-group-sub", className: "ats-group-note" }, t("split.sharedGroup"))]
          : [];
        for (var si = 0; si < group.sub.fields.length; si += 1) {
          subChildren.push(fieldNodeOf(state, model, t, FIELD_BY_KEY[group.sub.fields[si]], subShared.length > 0));
        }
        children.push(React.createElement(SubgroupShell, {
          key: group.sub.key, sub: group.sub, t: t,
          open: ui.isOpen(group.sub.key, group.sub.open),
          onToggle: function () { ui.onToggle(group.sub.key, group.sub.open); }
        }, subChildren));
      }
    }
    return React.createElement(GroupShell, {
      key: group.key, group: group, t: t,
      open: ui.isOpen(group.key, group.open),
      onToggle: function () { ui.onToggle(group.key, group.open); },
      status: status
    }, children);
  });
}

/**
 * 全局降级说明行（READOUT-01／CFG-STARTUP-RECOVERY-022，设计 §5.1）：在卸载风险
 * 提示之后、第一个分组之前显示批准原文。
 * - `runtime` ready ＋ `startup`：可写 → `factoryDefaults`（原值保留供修复）；
 *   不可写 → `degradedReadOnly` 替换上句。
 * - 运行中拒绝更新并沿用旧值时显示 `runtimeRejected`。目标继续开关未知时只在组内说明。
 * - `describe` ready 但 `runtime` 未 ready、且页面侧检测到坏值：无法核实生效值 →
 *   `factoryDefaultsUnknown`（022 新增原文）。读取失败／未 ready 本身不是降级的
 *   证明，不显示。
 *
 * @param {Function} t - 文案函数。
 * @param {object} runtimeState - `createSettingsRuntime` 的 store 快照。
 * @param {boolean} writable - 卡片当前是否可写。
 * @param {boolean} describeReady - 描述已就绪（模型壳的 `available`）。
 * @param {object[]} [pageIssues] - 页面侧检测到的坏值（`projectCardState` 的 issues）。
 * @returns {object|null} React 元素；不显示时 null。
 */
function makeRuntimeDegradedNoteNode(t, runtimeState, writable, describeReady, pageIssues) {
  var hasPageIssues = Array.isArray(pageIssues) && pageIssues.length > 0;
  var text;
  if (runtimeState === undefined || runtimeState === null || runtimeState.status !== "ready") {
    if (describeReady === true && hasPageIssues) text = t("factoryDefaultsUnknown");
    else return null;
  } else if (runtimeState.degraded === "startup") {
    text = runtimeState.settings == null ? t("factoryDefaultsUnknown")
      : writable === true ? t("factoryDefaults") : t("degradedReadOnly");
  } else if (runtimeState.degraded === "runtime") {
    // 目标继续设置未知时，不能声称仍按旧开关执行。组内另有专门提示。
    if (runtimeState.goalConfirmed === false) return null;
    text = t("runtimeRejected");
  } else {
    return null;
  }
  var partial = runtimeState?.settings && FIELDS.some(function (field) {
    return stableJson(runtimeState.settings[field.key]) !== stableJson(fieldDefaultOf(field.key));
  });
  var repairs = new Set();
  if (!writable && runtimeState?.degraded !== "runtime") {
    if (!hasPageIssues) repairs.add(t("repairUnknown"));
    for (var issue of pageIssues || []) {
      var key = issue.key ?? "settings";
      var source = issue.source || runtimeState?.sources?.[key];
      var path = source === "profile" || source === "home" ? runtimeState.fixLocations?.[source + "Patch"] : null;
      repairs.add(path && runtimeState.confirmed === true ? t("repairAt")
        .replace("{名称}", FIELD_BY_KEY[key] ? t(FIELD_BY_KEY[key].label) : key)
        .replace("{位置}", function () { return path; }) : t("repairUnknown"));
    }
    if (!partial && runtimeState?.degraded === "startup" && runtimeState.confirmed === true && runtimeState.settings != null &&
        Array.from(repairs).some(line => line !== t("repairUnknown"))) repairs.add(t("repairDefaults"));
  }
  return React.createElement("p", {
    key: "runtime-degraded", className: "ats-group-note", role: "status"
  }, text, Array.from(repairs, function (line, i) {
    return React.createElement("span", { key: i }, " ", line);
  }));
}

/**
 * 卸载风险提示块（设计 §5.4）：静态非交互文本，长在表单顶部、全部字段之前——
 * 用户改设置的入口在插件管理页，同一页面就是停用/移除本包的入口，风险提示
 * 放在操作现场。醒目外壳（警示浅底 + 左色条 + 三角图标，样式见 ENUM_CSS）
 * 与普通字段说明拉开层级（需求 §7.2「醒目提示」）。两行判定（需求 5.7.4）：
 * 确认 DSH 当前默认预设来自本包 → 明确风险行（`uninstallRisk`）；设置页不能
 * 可靠读取当前值（目录 loading/失败、或快照指认不出默认项）→ 简短提示行
 * （`uninstallRiskUnconfirmed`）；确认不受影响（默认预设在册且不来自本包）→
 * 两行都隐藏。卸载后的恢复指引属用户参考文档（5.7.4 末行），不进设置页。
 *
 * @param {Function} t - 文案函数。
 * @param {string} mode - `"risk" | "unconfirmed" | "hidden"`。
 * @returns {object|null} React 元素；隐藏时 null。
 */
function makeUninstallRiskNode(t, mode) {
  var text = mode === "risk" ? resolveCopy(t, "uninstallRisk")
    : mode === "unconfirmed" ? resolveCopy(t, "uninstallRiskUnconfirmed")
    : undefined;
  if (text === undefined) return null;
  return React.createElement(
    "p",
    { className: "ats-uninstall-risk", key: "uninstall-risk" },
    React.createElement(
      "svg",
      {
        width: "14", height: "14", viewBox: "0 0 14 14", fill: "none",
        "aria-hidden": "true", focusable: "false"
      },
      React.createElement("path", {
        d: "M7 1.8L12.6 11.6H1.4L7 1.8Z",
        stroke: "var(--dsw-alias-state-warn-primary)", strokeWidth: "1.4",
        strokeLinejoin: "round"
      }),
      React.createElement("path", {
        d: "M7 5.4V7.8",
        stroke: "var(--dsw-alias-state-warn-primary)", strokeWidth: "1.4",
        strokeLinecap: "round"
      }),
      React.createElement("path", {
        d: "M7 9.6V9.7",
        stroke: "var(--dsw-alias-state-warn-primary)", strokeWidth: "1.4",
        strokeLinecap: "round"
      })
    ),
    React.createElement("span", null, text)
  );
}

/** 本包注册的两份预设 id（presets/*.patch.yml）——卸载风险「默认预设来自本包」判定的名单。 */
var OWN_PRESET_IDS = ["dsh-async", "dsh-async-create"];

/**
 * 卸载风险两行判定（需求 5.7.4）：预设目录的 `isDefault` 标记来自宿主
 * `agentPresets.list`（`remoteExportList` 逐项标注）。
 * @param {object} catalogState - 目录快照。
 * @returns {string} `"risk" | "unconfirmed" | "hidden"`。
 */
function uninstallRiskModeOf(catalogState) {
  if (catalogState.status === "ready") {
    var sawDefault = false;
    for (var i = 0; i < catalogState.items.length; i += 1) {
      var item = catalogState.items[i];
      if (item.isDefault === true) {
        sawDefault = true;
        if (OWN_PRESET_IDS.indexOf(item.id) !== -1) return "risk";
      }
    }
    // 目录在场但指认不出默认项（宿主快照不带 isDefault／默认指向不在册
    // id）＝不能可靠读取 → 简短提示行。
    return sawDefault ? "hidden" : "unconfirmed";
  }
  return "unconfirmed";
}

/**
 * 保存区定位块（设计 §5.5 保存区与定位）：`state.invalid` 时列出阻止保存的
 * 字段及原因（两个字段的链式违例经 `reasonOf` 写清两个当前语言字段名及应
 * 满足的关系，不只显示配置键）＋「转到第一个错误」按钮。常驻表单尾、不进
 * 可折叠组；`focus()` 只在该主动定位时发生（设计 §5.4 不随意抢焦点）。
 *
 * @param {Function} t - 文案函数。
 * @param {Array} blocking - `[{key, label, reason}]`（顺序 = FIELDS）。
 * @param {Function} onGoToFirst - 定位动作（展开目标组＋滚动＋聚焦）。
 * @returns {object|null} React 元素；无阻止项时 null。
 */
function makeSaveBlock(t, blocking, onGoToFirst) {
  if (blocking.length === 0) return null;
  return React.createElement("div", { className: "ats-save-block", key: "save-block" },
    t("saveArea.fixFirst"),
    React.createElement("ul", null, blocking.map(function (entry) {
      // 无批准原因原文的类别只列字段名（不拼「字段：」空原因）；字段名与原因
      // 之间的分隔随界面语言（`saveArea.labelSep`，需求 5.7.4 的标点规则）。
      return React.createElement("li", { key: entry.target || entry.key },
        entry.reason === undefined ? entry.label
          : entry.label + t("saveArea.labelSep") + entry.reason);
    })),
    React.createElement("button", { type: "button", onClick: onGoToFirst },
      t("saveArea.goToFirstError")));
}

/**
 * 两个 RC 的配置编辑器以相同原文报告配置优先级冲突。仅凭路径不作推断，
 * 也不把运行值读取失败当成断线。
 */
function isOverriddenByConfig(feedback) {
  return feedback.outcome === "rejected" && (feedback.code === "async-tools/settings-overridden"
    || feedback.errorMessage === 'Configuration for "' + ENTRY + '" is overridden by a home patch or command-line overlay');
}

function saveFailureLabel(t, state) {
  var feedback = state.saveFeedback;
  if (feedback.outcome !== "unconfirmed") {
    return t("saveFailed") + (isOverriddenByConfig(feedback) ? " " + t("overriddenByConfig") : "");
  }
  if (window.navigator?.onLine === false) return t("saveUnconfirmedOffline");
  return state.runtime.status === "ready" && state.runtime.settings != null
    ? t("saveUnconfirmed") : t("saveUnconfirmedUnknown");
}

function makeSaveFailureNode(t, state) {
  var feedback = state.saveFeedback;
  if (!state.shell.failed || !feedback || (feedback.previewOnly && state.restricted?.length)) return null;
  if (feedback.outcome !== "rejected" && feedback.outcome !== "unconfirmed") return null;
  var notes = [];
  var fieldFailures = feedback.errorIssues?.some(function (issue) { return Array.isArray(issue.path); });
  var overridden = isOverriddenByConfig(feedback);
  // 第一段：说明与下一步（设计 2 A.1）。unconfirmed 用 saveFailureLabel 的三档；
  // rejected 用 saveFailed 加可核实的一行下一步。技术串只进「查看原因」。
  if (feedback.outcome === "unconfirmed") {
    notes.push(React.createElement("p", { key: "save-summary", className: "ats-group-note" }, saveFailureLabel(t, state)));
  } else {
    notes.push(React.createElement("p", { key: "save-summary", className: "ats-group-note" }, t("saveFailed")));
    var nextLine = null;
    if (feedback.code === "async-tools/settings-save-failed") nextLine = t("saveFailure.notWritten");
    else if (feedback.code === "async-tools/settings-conflict" && !state.restricted?.some(function (item) { return item.uncertainRemoval; })) nextLine = t("saveFailure.changed");
    else if (overridden) nextLine = t("overriddenByConfig");
    if (nextLine !== null) notes.push(React.createElement("p", { key: "save-next", className: "ats-group-note" }, nextLine));
  }
  if (Array.isArray(feedback.errorIssues)) {
    for (var i = 0; i < feedback.errorIssues.length; i += 1) {
      var issue = feedback.errorIssues[i];
      if (issue === null || typeof issue !== "object" || typeof issue.key !== "string") continue;
      if (issue.toolStatus && issue.path) {
        notes.push(React.createElement("p", { key: "tool-" + i, className: "ats-group-note" },
          pathLabel(issue.path, t, true), t("saveArea.labelSep"), displayTextOfToolStatus(t, issue.toolStatus) || t("split.noSet")));
        continue;
      }
      if (issue.path) continue;
      var field = FIELD_BY_KEY[issue.key];
      if (field === undefined) continue;
      var reason = issueReasonText(t, field, issue);
      notes.push(React.createElement("p", {
        key: "save-issue-" + i, className: "ats-group-note"
      }, reason === undefined ? t(field.label)
        : t(field.label) + t("saveArea.labelSep") + reason));
    }
  }
  // 修复位置行只在页面可写且没有字段级条目时给出；位置键名属于原始诊断，
  // 与错误码、原始消息一起进「查看原因」（设计 2 A.2/A.3）。
  var fix = !fieldFailures && state.hostWritable ? state.fixLocations : null;
  var locationNodes = repairLocationNodes(fix, t);
  var rawLines = [];
  if (typeof feedback.code === "string" && feedback.code !== "") rawLines.push(feedback.code);
  if (typeof feedback.errorMessage === "string" && feedback.errorMessage !== "") rawLines.push(feedback.errorMessage);
  rawLines = rawLines.concat(repairLocationKeyLines(fix));
  var whyNode = rawLines.length > 0
    ? React.createElement(WhyDetails, {
      controlsId: "ats-save-failure", label: t("saveFailure.why"), nameLabel: t("saveFailure.whyName"),
      lines: rawLines
    })
    : null;
  if (notes.length === 0 && locationNodes.length === 0 && whyNode === null) return null;
  // 三段固定顺序：说明与下一步 →「查看原因」展开入口 → 修复位置行。
  return React.createElement("div", {
    key: "save-failure", className: "ats-save-block", role: "status"
  }, notes, whyNode, locationNodes);
}

function repairLocationKeyLines(fix) {
  var lines = [];
  if (fix === null || fix === undefined || typeof fix !== "object") return lines;
  ["profilePatch", "homePatch"].forEach(function (key) {
    var value = fix[key];
    if (typeof value === "string" && value !== "") lines.push(key + ": " + value);
  });
  if (Array.isArray(fix.cliPatches)) {
    fix.cliPatches.forEach(function (value) {
      if (typeof value === "string" && value !== "") lines.push("cliPatches: " + value);
    });
  }
  return lines;
}

function repairLocationNodes(fix, t) {
  var details = [];
  function locationNode(key, location) {
    var parts = splitTemplatePlaceholder(t("split.file"));
    return React.createElement("p", { key: key, className: "ats-group-note" },
      parts.prefix, React.createElement("code", null, location), parts.suffix);
  }
  if (fix === null || fix === undefined || typeof fix !== "object") return details;
  ["profilePatch", "homePatch"].forEach(function (key) {
    var single = fix[key];
    if (typeof single !== "string" || single === "") return;
    details.push(locationNode("fix-" + key, single));
  });
  if (Array.isArray(fix.cliPatches)) {
    fix.cliPatches.forEach(function (cliPath, index) {
      if (typeof cliPath !== "string" || cliPath === "") return;
      details.push(locationNode("fix-cli-" + index, cliPath));
    });
  }
  return details;
}

function subscribePresetChanges(ctx, refresh) {
  var disposers = [
    ctx.remote.$on("settings/document-updated", function (ns) {
      if (ns === "agent-preset-registry") refresh();
    }),
    ctx.remote.$on("plugin-manager/changed", refresh),
    ctx.on("connection/reset", refresh)
  ];
  return function () {
    for (var i = 0; i < disposers.length; i += 1) disposers[i]();
  };
}

function refreshSettingsStatus(catalog, runtime) {
  catalog.load();
  if (typeof runtime.load === "function") runtime.load();
}

/**
 * 插件页卡片工厂：模型每挂载建一次、卸载时 `dispose`；重渲染走
 * `useSyncExternalStore(card.store.subscribe, card.store.getSnapshot)`。
 * `SettingsForm` 的 `onDiscard` 接模型的 `discard`——卸载丢弃草稿由它承担。
 *
 * @param {object} ctx - 客户端上下文（`configForms` 由 inject 声明）。
 * @param {object} catalog - 预设目录模型（`createPresetCatalog` 产物）。
 * @param {object} [settingsRuntime] - 运行时设置状态模型（`createSettingsRuntime`
 *   产物；缺省＝中性 idle store，毫秒读数显示未知、不伪造生效值）。
 * @returns {Function} 槽位组件。
 */
function makeBundleCard(ctx, catalog, settingsRuntime, saveRemoteOf, refreshHostSettings) {
  var runtime = settingsRuntime !== undefined && settingsRuntime !== null
    ? settingsRuntime
    : { store: { subscribe: function () { return function () {}; },
      getSnapshot: function () { return { status: "idle", settings: null, degraded: null }; } } };
  function refresh() { refreshSettingsStatus(catalog, runtime); }
  return function AsyncToolsBundleCard(props) {
    var modelRef = React.useRef(null);
    if (modelRef.current === null) modelRef.current = createCardModel(ctx, runtime, saveRemoteOf, refreshHostSettings);
    var card = modelRef.current;
    var state = React.useSyncExternalStore(card.store.subscribe, card.store.getSnapshot);
    // 运行时状态是独立 store，卡片另订阅一次并合并进投影状态的 `runtime`（供
    // 全局降级行取最新值）；`card.store` 自身也在运行时状态变化时重投影（见
    // createCardModel），字段的坏值标记与原值行随回执更新，不重建设置模型。
    var runtimeState = React.useSyncExternalStore(runtime.store.subscribe, runtime.store.getSnapshot);
    state = Object.assign({}, state, { runtime: runtimeState });
    React.useEffect(function () {
      return function () {
        card.dispose();
        modelRef.current = null;
      };
    }, [card]);
    React.useEffect(function () {
      if (props.view === "page") refresh();
    }, [props.view]);
    React.useEffect(function () {
      if (props.view !== "page" || typeof runtime.load !== "function") return;
      var rows = Object.values(runtimeState.toolStatus || {});
      if (!rows.some(function (row) { return row?.pending === true; })) return;
      var timer = setTimeout(runtime.load, 1500);
      return function () { clearTimeout(timer); };
    }, [props.view, runtimeState, runtime]);
    if (props.view !== "page") return props.t("title");
    var t = makeTranslator(state.uiLang, props.t);
    var actions = card.model.actions();
    var catalogState = React.useSyncExternalStore(
      catalog.store.subscribe, catalog.store.getSnapshot);
    // 八组开合态（设计 §5.5 开合语义）：纯显示，卡片组件存活期间保持、卸载
    // （离开页面）丢弃；上提到卡片层是因为「转到第一个错误」要能展开目标组。
    // 工作指引块内部的两个子组开合属组件局部 state（同字段帮助的状态隔离），
    // 不进这张表。
    var groupOpenState = React.useState({});
    var groupOpen = groupOpenState[0];
    var setGroupOpen = groupOpenState[1];
    function isOpen(key, dflt) {
      var value = groupOpen[key];
      return value === undefined ? dflt === true : value === true;
    }
    function onToggle(key, dflt) {
      setGroupOpen(function (prev) {
        var next = Object.assign({}, prev);
        next[key] = !(prev[key] === undefined ? dflt === true : prev[key] === true);
        return next;
      });
    }
    // 阻止保存清单（顺序 = FIELDS，设计 §5.6）：草稿非法字段 ∪ 持久坏值中
    // `nextValue` 仍不合法的键。原因只取有批准原文的类别（缺省不拼空原因）。
    var [jump, setJump] = React.useState(null);
    var blocking = [];
    if (state.corrupt && !state.clearRoot) blocking.push({ key: "settings", label: t("settingsWhole"), target: pathId(["settings"]), reason: t("invalidObject") });
    for (var problem of state.nestedIssues) {
      if (!state.clientIssues.some(function (issue) { return issue.issueId === problem.issueId; })) continue;
      var problemInline = inlineIssue(state, problem);
      var problemTarget = problemInline && policyOf(state, problem.path).canSet !== false
        && !(problem.path[4] === "tools" && problem.path[5] === "schedule")
        ? controlId(problem.path) : pathId(problem.path);
      blocking.push({ key: problemInline ? "guidanceAndTools" : problem.issueId, target: problemTarget, path: problem.path,
        label: pathLabel(problem.path, t, true), reason: nestedReason(problem, t) });
    }
    for (var blocked of state.restricted) {
      var name = pathLabel(blocked.path, t, true);
      var blockedPolicy = policyOf(state, blocked.path);
      var blockedReason = blocked.uncertainRemoval ? t("restriction.changedEntry").replace("{名称}", function () { return name; })
        : restrictionReason(state, blockedPolicy, blocked.op.op === "set" ? blockedPolicy.setReason : blockedPolicy.unsetReason, t);
      blocking.push({ key: blocked.field, label: name,
        path: blocked.path, target: pathId(blocked.path),
        reason: blockedReason || (blocked.op.op === "set" ? t("split.noSet") : t("split.blocked").replace("{名称}", function () { return name; })) });
    }
    var seenToolBlock = new Set();
    var feedbackIssues = Array.isArray(state.saveFeedback?.errorIssues) ? state.saveFeedback.errorIssues : [];
    for (var fi = 0; fi < feedbackIssues.length; fi += 1) {
      var feedbackIssue = feedbackIssues[fi];
      if (!feedbackIssue || !feedbackIssue.toolStatus || !Array.isArray(feedbackIssue.path)) continue;
      var toolBlockKey = pathKey(feedbackIssue.path);
      if (seenToolBlock.has(toolBlockKey)) continue;
      seenToolBlock.add(toolBlockKey);
      blocking.push({
        key: "guidanceAndTools", label: pathLabel(feedbackIssue.path, t, true),
        path: feedbackIssue.path, target: pathId(feedbackIssue.path),
        reason: displayTextOfToolStatus(t, feedbackIssue.toolStatus) || t("split.noSet")
      });
    }
    var blockingKeys = Array.isArray(state.blockingKeys) ? state.blockingKeys : [];
    for (var bi = 0; bi < blockingKeys.length; bi += 1) {
      var bKey = blockingKeys[bi];
      var bField = FIELD_BY_KEY[bKey];
      if (bField === undefined) continue;
      if (state.restricted.some(function (item) { return item.field === bKey; })) continue;
      if (bKey === "guidanceAndTools" && state.nestedIssues.length) continue;
      // 一对跨字段冲突只列左值字段一行（设计 6.5）：右值字段的冲突条目不重复列出；
      // 句子本身写明两个字段，修法通常是改左值字段，「转到第一个错误」随即落到它。
      // 这里只压制冲突这一条：右值字段自己还可能有区间／类型等非冲突原因（超上限
      // 且小于左值时两者并存），不能因首条是冲突就把它的整条原因一起吞掉。
      var bIssue = nextIssueOf(state, bKey);
      if (bIssue !== undefined && bIssue.kind === "conflict" && Array.isArray(bIssue.peers)
        && CHAIN_PAIRS.some(function (pair) { return pair[1] === bKey && bIssue.peers[0] === pair[0]; })) {
        var ownIssue = state.clientIssues.find(function (issue) {
          return issue !== null && typeof issue === "object"
            && issue.key === bKey && issue.kind !== "conflict";
        });
        if (ownIssue === undefined) continue;
        blocking.push({ key: bKey, label: t(bField.label), reason: issueReasonText(t, bField, ownIssue) });
        continue;
      }
      blocking.push({
        key: bKey, label: t(bField.label), reason: reasonOf(state, t, bField)
      });
    }
    function goToFirstError() {
      if (blocking.length === 0) return;
      var first = blocking[0];
      setJump(first);
      var groupKey = first.key === "guidanceAndTools" ? first.key : FIELD_GROUP_OF[first.key];
      var subKey = FIELD_SUBGROUP_OF[first.key];
      setGroupOpen(function (prev) {
        var next = Object.assign({}, prev);
        if (groupKey !== undefined) next[groupKey] = true;
        if (subKey !== undefined) next[subKey] = true;
        return next;
      });
      // focus() 只在该主动定位发生（设计 §5.4/§5.5 不随意抢焦点）；展开
      // 提交后的下一帧再取 DOM（组 region 可能刚因展开而挂载）。
      if (typeof document !== "undefined") {
        var schedule = typeof requestAnimationFrame === "function"
          ? requestAnimationFrame
          : function (fn) { window.setTimeout(fn, 0); };
        var tries = 0;
        schedule(function focusTarget() {
          var el = document.getElementById(first.target || "plugin-config-" + first.key);
          if (!el && ++tries < 4) return schedule(focusTarget);
          if (!el) return;
          if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center" });
          if (typeof el.focus === "function") el.focus();
        });
      }
    }
    var anyDirty = state.shell.dirty === true || (function () {
      if (state.fieldDirty === undefined) return false;
      for (var dk in state.fieldDirty) {
        if (state.fieldDirty[dk] === true) return true;
      }
      return false;
    })();
    var children = [];
    var splitInfo = splitRestrictionInfo(state);
    if (splitInfo.restricted && (state.runtime?.split === true || splitInfo.fromError)) {
      children.push(React.createElement(SplitNotice, { key: "split", t: t, runtime: state.runtime,
        general: splitInfo.general,
        keep: state.runtime?.confirmed === true && !state.runtime.issues?.length && !state.runtime.nestedIssues?.length }));
    }
    var riskNode = makeUninstallRiskNode(t, uninstallRiskModeOf(catalogState));
    if (riskNode !== null) children.push(riskNode);
    // 全局降级说明行（设计 §4.5）：卸载风险提示之后、第一个分组之前；不进
    // 可折叠组，也不进任何字段的 aria-describedby（字段自身由 -invalid 行标）。
    var degradedNode = makeRuntimeDegradedNoteNode(t, state.runtime,
      state.hostWritable === true && (!state.corrupt || state.canClearRoot), state.shell.available === true, state.issues);
    if (degradedNode !== null) children.push(degradedNode);
    children.push(...repairNodes(state, t, actions, catalogState));

    // 整体损坏的卡级原值行（设计 §5.3）：全局提示之后、第一个分组之前；原值
    // 为整份 settings 原文（批准原文「需修复的原值：{原值}」）。
    if (state.corrupt === true) {
      var corrupt = [];
      var corruptIssue;
      for (var ci = 0; ci < state.issues.length; ci += 1) {
        if (state.issues[ci] !== null && typeof state.issues[ci] === "object"
          && state.issues[ci].key === null) { corruptIssue = state.issues[ci]; break; }
      }
      corrupt.push(React.createElement("div", { key: "corrupt-line", className: "ats-policy" },
        React.createElement("strong", null, t("settingsWhole")),
        itemControls(state, t, actions, ["settings"], t("settingsWhole"),
          corruptIssue === undefined ? { key: null, kind: "corrupt", rawReadable: false, message: "" } : corruptIssue)));
      if (corrupt.length > 0) children.push(React.createElement(React.Fragment, { key: "corrupt" }, corrupt));
    }
    if (!state.previewPending && (state.clearRoot || state.planEntries.agentManageGoal === "unset")
      && state.nextValue.agentManageGoal === true) {
      children.push(React.createElement("p", { key: "goal-preview", role: "status", className: "ats-group-note" },
        t("agentManageGoal"), t("saveArea.labelSep"), t("readout.input").replace("{值}", t("readout.on")),

        React.createElement("br"), t("hint.agentManageGoal.limit")));
    }
    var groups = makeGroupNodes(state, card.model, t, {
      jump: jump,
      isOpen: isOpen, onToggle: onToggle, catalog: catalog, refresh: refresh
    });
    for (var gi = 0; gi < groups.length; gi += 1) children.push(groups[gi]);
    // 表单尾（设计 §5.5 保存区）：离开丢弃提示（有未保存修改时）＋定位块。
    if (anyDirty) {
      children.push(React.createElement(
        "p", { key: "leave-discards", className: "ats-group-note" }, t("saveArea.leaveDiscards")));
    }
    if (state.newLocation) {
      children.push(React.createElement("div", { key: "new-location", className: "ats-repair", role: "status" },
        React.createElement("p", null, t("location.changed").replace("{位置}", t("split." + state.newLocation))),
        state.newLocation === "home" ? React.createElement("p", null, t("split.sharedGroup")) : null,
        React.createElement("ul", null, state.plan.filter(function (item) { return item.op?.op === "set"; }).map(function (item) {
          return React.createElement("li", { key: pathKey(item.path) }, pathLabel(item.path, t, true));
        })),
        React.createElement("button", { type: "button", className: "ats-enum-reset", disabled: !state.canReviewLocation,
          onClick: function () { return actions.reviewLocation(state.newLocation, state.runtime.layerVersion); }
        }, t("location.review"))));
    }
    var saveBlock = makeSaveBlock(t, blocking, goToFirstError);
    if (saveBlock !== null) children.push(saveBlock);
    var saveFailure = makeSaveFailureNode(t, state);
    if (saveFailure !== null) children.push(saveFailure);
    // 保存成功确认行（SETTINGS-FEEDBACK-01，需求 5.7.4）：结局＝saved 且当前
    // 无未保存修改时在场（role=status 温和播报）；显示后只要页面再出现未保存
    // 修改就让位，草稿改回原值也不回来（`savedNoteVisible`，判定见 project）。
    if (state.savedNoteVisible === true) {
      children.push(React.createElement("p",
        { key: "saved-note", className: "ats-saved-note", role: "status" }, t("saved")));
      for (var key of state.saveFeedback.stillCustom || []) {
        children.push(React.createElement("p", {
          key: "still-custom-" + key, role: "status", className: "ats-group-note"
        }, t("stillCustom").replace("{名称}", function () { return Array.isArray(key) ? pathLabel(key, t, true) : t(FIELD_BY_KEY[key].label); })));
      }
    }
    // 区标题（需求 5.7.4「异步工具设置」）：宿主把配置槽渲染在不带标题的分区里
    //（`section[data-plugin-config]`），标题由本包给出，与宿主各分区标题同级（h4）。
    return React.createElement("div", { className: "ats-settings-form" },
      React.createElement("h4", { className: "ats-settings-title" }, t("title")),
      React.createElement(P.SettingsForm, {
        labels: {
          unavailable: t("unavailable"),
          readOnly: t(state.readOnly ? "readOnly" : "unavailable"),
          // 设计 2 A：页脚的失败标签留空，避免与红框里的同一句说明上下重复；
          // 红框（role="status"）承担说明与播报。失败文案改由 makeSaveFailureNode 供给。
          saveFailed: "",
          save: t("save"),
          saving: t("saving")
        },
        // 宿主页脚只按 dirty、invalid 和 saving 判断能否保存。
        state: { ...state.shell, writable: state.hostWritable,
          invalid: state.shell.invalid === true || pairViolated(state) || blocking.length > 0 },
        onSave: actions.save,
        onDiscard: actions.discard
      }, children));
  };
}

var DICTIONARIES = {
  "zh": {
    "split.noClear": "无法在此处清除自定义值。",
    "split.noSet": "无法在此处修改设置。",
    "split.neither": "无法在此处修改或清除自定义值。",
    "split.shared": "修改此项可能影响其他配置方案。",
    "split.sharedGroup": "修改以下设置可能影响其他配置方案。",
    "split.sharedClear": "无法在此处清除自定义值。修改此项可能影响其他配置方案。",
    "split.why": "查看原因",
    "split.whyName": "查看「{名称}」受限的原因",
    "split.from": "设置来源：{来源}",
    "split.target": "本页保存位置：{保存位置}",
    "split.different": "这项设置保存在另一个文件中。",
    "location.changed": "保存位置已改为{位置}。请核对这些修改是否适用于新位置。",
    "location.review": "按新位置核对修改",
    "split.profile": "当前配置方案",
    "split.home": "DSH 用户配置",
    "split.unsure": "尚未确认",
    "split.file": "配置文件：{位置}",
    "split.key": "配置项：{配置项}",
    "split.unknown": "暂时无法确认「{名称}」来自哪份配置。请先保留当前值，不要删除文件中的设置。",
    "split.check": "请核对：{位置}",
    "split.undo": "撤销清除",
    "split.undoName": "撤销清除「{名称}」的自定义值",
    "split.blocked": "「{名称}」无法在此处清除。请先撤销这项清除操作。",
    "split.title": "设置分散保存",
    "split.tag": "已知限制",
    "split.clearSummary": "本插件的设置分别保存在当前配置方案和 DSH 用户配置中。本页一次只能写入其中一个文件，因此部分自定义值无法在此处清除。",
    "split.summary": "本插件的设置分别保存在当前配置方案和 DSH 用户配置中。本页一次只能写入其中一个文件。请查看各项旁的提示，了解哪些操作受限。",
    "split.keep": "您可以继续使用当前设置，无需立即修改配置文件。",
    "split.expand": "查看原因和处理方法",
    "split.collapse": "收起说明",
    "split.cause": "为什么会这样？",
    "split.advice": "怎么处理？",
    "split.because": "当前配置方案（Profile）中的设置只对这个方案生效。多个方案可以共用同一份 DSH 用户配置（DSH HOME）。DSH 为本插件选择一个文件来保存本次修改，无法同时删除另一个文件里的自定义值。",
    "split.agent": "不熟悉配置文件？在受影响的设置旁点「查看原因」，再点「复制处理说明」，就能把问题粘贴给 Agent。",
    "split.manage": "如果想集中管理，可以把适用范围相同的设置放在同一个文件里。只供当前方案使用的设置留在当前方案中，需要共用的才放入 DSH 用户配置。改文件前请先备份。",
    "split.steps": "查看详细操作步骤",
    "split.find": "请在本版本的《用户参考》中查找「设置分散保存」。",
    "split.copy": "复制处理说明",
    "split.copyName": "复制「{名称}」的处理说明",
    "split.onlyText": "只复制文字，不会发送消息或修改设置。",
    "split.success": "已复制。请核对内容后再发送给 Agent。",
    "split.failed": "未能复制。请选中下方文字手动复制。",
    "split.timeout": "无法确认是否已复制。您可以选中下方文字手动复制。",
    "split.intro": "我在 DSH 的异步工具插件中遇到了「设置分散保存」的限制。受影响的设置是「{名称}」。",
    "split.cannotClear": "我无法在设置页清除这项自定义值。",
    "split.cannotSet": "我无法在设置页修改这一项。",
    "split.cannotBoth": "我无法在设置页修改或清除这项自定义值。",
    "split.affects": "修改这一项可能影响其他配置方案。",
    "split.request": "请先帮我确认这项设置来自哪里、清除后会使用什么值、会影响哪些配置方案，以及能否不改文件就解决。如果无法确认，请告诉我需要核对什么。",
    "split.boundary": "请先说明建议，不要直接改动。如果需要修改文件，请说明具体步骤、备份和恢复方法，等我确认后再操作。",
    "title": "异步工具设置",
    "unavailable": "暂时无法读取设置。",
    "unsynced": "设置尚未同步。插件暂时使用备用值。",
    "readOnly": "此处只能查看设置。",
    "factoryDefaults": "插件暂时用默认值替代无效的设置项。请修正标出的设置后保存。",
    "factoryDefaultsUnknown": "已保存的设置有误。暂时无法确认插件正在使用哪些设置。",
    "needsFixValue": "需要修正的原值：{原值}",
    "needsFixUnreadable": "无法读取需要修正的原值。",
    "blankNoChange": "此项没有自定义值，留空不会保存修改。",
    "invalidListShape": "此设置需要一份预设 ID 列表。",
    "invalidListEmptyId": "预设 ID 不能为空。",
    "invalidListDuplicateId": "预设 ID 不能重复。",
    "degradedReadOnly": "插件暂时用默认值替代无效的设置项。此处只能查看设置。",
    "runtimeRejected": "有误的设置项仍使用上次的有效值。其他修改可能已生效，请逐项核对。",
    "save": "保存",
    "saving": "正在保存…",
    "saveFailed": "设置未保存。修改仍保留在此页。",
    "saveFailure.why": "查看原因",
    "saveFailure.whyName": "查看这次保存失败的原因",
    "saveFailure.notWritten": "DSH 没有写入这次的修改。请确认 DSH 可以写入当前配置，再点「保存」重试。",
    "saveFailure.changed": "设置已在别处被修改。请核对页面上的当前设置，重新修改后再保存。",
    "saveUnconfirmed": "暂时无法确认设置是否已保存。修改仍保留在此页，请先核对当前设置，再决定是否重试。",
    "saved": "设置已保存。",
    "overridden": "已自定义",
    "reset": "清除自定义值",
    "undo.change": "撤销修改",
    "undo.changeName": "撤销对『{名称}』的修改",
    "reset.mainSwitch": "清除总开关的自定义值",
    "reset.allPresets": "清除所有预设的指引和工具设置",
    "reset.allPresetsConfirm": "确认清除所有预设的指引和工具设置",
    "reset.undoAllPresets": "撤销清除所有预设的指引和工具设置",
    "invalidGuidanceShape": "工作指引应按项填写 true 或 false，也可以填写指引 ID 列表。",
    "invalidGuidanceDuplicate": "同一条工作指引只能选一次。",
    "invalidPresetId": "预设 ID 不能为空。",
    "restriction.changedEntry": "无法确认『{名称}』还是原来要清除的那一项。请先撤销这项清除操作，再核对当前值。",
    "restriction.multipleBefore": "这样清除还会删除其他设置。",
    "restriction.multiple": "这样清除还会删除其他设置。请先撤销这项清除操作。",
    "restriction.combined": "一起清除这些值还会删除其他设置。请先撤销其中一项，再核对其余修改。",
    "restriction.restoreRejected": "清除后，较早保存的其他设置也会生效。为避免意外更改，本次未保存。请撤销这项清除操作。",
    "restriction.position": "DSH 会把修改写到另一条配置中，原来的设置仍会保留。请先核对标出的配置。",
    "guidance.tool.conditional": "这个预设只在满足特定条件时提供此工具。",
    "restriction.restorePending": "清除后，较早保存的其他设置也会生效。请撤销这项清除操作。",
    "restriction.restore": "清除后，较早保存的其他设置也会生效。",
    "pendingRemoval": "保存后将移除自定义值",
    "repairAt": "请在{位置}修正「{名称}」并保存。",
    "repairDefaults": "暂时无法修改时，可先使用默认值。",
    "repairUnknown": "请先核对标出的设置来自哪份配置。无法确认时，先不要改动文件。",
    "invalidEnum": "此设置只接受以下值：{可选值}。",
    "invalidBoolean": "此设置只能填 true 或 false。",
    "invalidText": "此设置需要文本。",
    "invalidNonempty": "此设置需要非空文本。",
    "invalidObject": "此处需要一个配置对象，请按设置名称和对应的值填写。",
    "repair.why": "查看原因",
    "repair.whyName": "查看「{名称}」需要修正的原因",
    "repair.showRaw": "查看完整原值",
    "repair.showEffective": "查看完整生效值",
    "settingsWhole": "整份设置",
    "invalidNumber": "请输入有效数字。",
    "invalidInteger": "请输入正整数。",
    "invalidRange": "不能大于 {最大值}。",
    "invalidBelow": "不能小于 {最小值}。",
    "invalidPair.minYieldMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidPair.defaultYieldMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidPair.minWaitMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidPair.defaultWaitMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidPair.pollIntervalMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidJobKindEmpty": "命令作业的类型标识不能为空。",
    "uninstallRisk": "停用或卸载前，请先在 DSH 设置里更换默认预设，否则可能无法新建会话。",
    "uninstallRiskUnconfirmed": "如果 DSH 默认预设来自此插件，请先在 DSH 设置里更换默认预设，再停用或卸载。",
    "goal.authUnknown": "暂时无法确认是否允许 Agent 继续已暂停的目标。在确认前，Agent 不能通过本插件发起新的目标继续请求。DSH 原有的权限不变。",
    "defaultYieldMs": "默认首次等待（毫秒）",
    "minYieldMs": "首次等待下限（毫秒）",
    "maxYieldMs": "首次等待上限（毫秒）",
    "defaultWaitMs": "等待示例中的时长（毫秒）",
    "minWaitMs": "单次等待下限（毫秒）",
    "maxWaitMs": "单次等待上限（毫秒）",
    "pollIntervalMs": "子代理状态检查间隔（毫秒）",
    "maxResultChars": "结果字符上限",
    "jobKind": "命令作业类型标识",
    "subagentProvider": "子代理创建后端",
    "uiLang": "插件界面语言",
    "agentLang": "发给 Agent 的提示语言",
    "silentFailureGuard": "提醒检查没有输出的命令",
    "workflowProgressLog": "向 Agent 发送工作流进度",
    "fullCommandEcho": "向 Agent 附上命令和脚本原文",
    "askTakeover": "启用异步提问",
    "askTimeoutMs": "初始等待时间（毫秒）",
    "askExtendMs": "每次手动加时（毫秒）",
    "agentManageGoal": "允许 Agent 继续已暂停的目标",
    "hint.defaultYieldMs": "这项设置决定 Agent 启动命令或工作流后先等多久。如果任务还没完成，Agent 会先收到作业编号，任务继续在后台运行。",
    "hint.defaultWaitMs": "这项设置只影响示例。Agent 每次调用 `async_wait` 时仍须填写 `wait_ms`。",
    "hint.pollIntervalMs": "如果没有收到子代理的状态更新，插件会按这个间隔重新检查。",
    "hint.maxResultChars": "一次发给 Agent 的所有结果共用这个字符上限。超出时，插件会标明省略了哪些内容。",
    "hint.jobKind": "用于在作业列表和日志中识别命令作业。",
    "hint.subagentProvider": "选择用哪个服务创建子代理。这里不指定模型。",
    "hint.uiLang": "用于本插件的设置、待答面板和其他由插件控制的界面文字。",
    "hint.agentLang": "用于发给 Agent 的工具说明、参数说明、错误和提示。",
    "hint.silentFailureGuard": "如果命令没有输出，又有迹象表明命令可能没有执行，插件会提醒 Agent 先检查。此功能只对「适用预设」中勾选的预设生效。",
    "hint.workflowProgressLog": "开启后，插件可以把后台工作流的阶段进度随结果发给 Agent。工作流在首次等待结束前完成时，结果不附进度。界面上仍可查看原始记录。",
    "hint.fullCommandEcho": "开启后，插件可以把命令或脚本原文和后台结果一起发给 Agent。原文和结果共用字符上限。",
    "hint.askTakeover": "您写消息时，新问题只在输入框上方提醒。您可以继续编辑、排队发送，再展开提问面板作答。此设置不改变审批方式。看不到审批详情时，请勿批准。",
    "hint.askTimeoutMs": "同一批问题共用一个截止时间。时间一到，Agent 就可以继续工作。您仍可回答标有「可补答」的问题。修改时长只影响新问题。",
    "hint.askExtendMs": "每次点击「增加等待时间」，插件都会给本会话中所有还没到期的问题加时。",
    "hint.agentManageGoal": "默认关闭。开启后，Agent 可以在原会话中继续已暂停的目标，无需再次确认。开启此功能不会自动启动任务，也不会重置已用轮次。DSH 标为「受阻」的目标不能通过此功能继续。",
    "hint.agentManageGoal.limit": "请注意：即使是您手动暂停的目标，Agent 也能继续。",
    "help.a11yName": "{名称}的说明",
    "help.defaultYieldMs": "例如，首次等待时间为 20 秒。如果命令运行了 20 秒还没结束，Agent 会先收到作业编号，稍后再收到结果。即使您中途插话或取消等待，任务也会继续运行。",
    "help.defaultWaitMs": "示例中的时间必须在「单次等待下限」和「单次等待上限」之间。要修改下限或上限，请先确认这个示例值仍在范围内。",
    "help.pollIntervalMs": "此间隔不能超过「单次等待上限」。有状态更新时，不必等到下次检查。",
    "help.maxResultChars": "例如，两份结果一起发送时共用这个上限。若提示还有内容可读，可以在原会话请 Agent 继续读取。调高上限不能找回已经丢失的内容。请输入正整数。",
    "help.jobKind": "如果留空并保存成功，会清除自定义值。这个设置不改变命令怎样运行。",
    "help.jobKind.noClear": "这个设置不改变命令怎样运行。",
    "help.subagentProvider": "留空使用默认后端。自选服务必须已安装，并支持之后向同一子代理发消息。若服务不支持本次所需的模型选项，创建时会说明原因。",
    "help.uiLang": "「跟随 DSH」使用 DSH 的界面语言。这项不改变发给 Agent 的提示语言。",
    "help.agentLang": "这项设置只影响插件发给 Agent 的文字，不改变命令、问题和用户输入的内容。",
    "help.silentFailureGuard": "提示出现时，先查退出信息和预期变化。仍不能确定命令是否运行时，再用一条无副作用的命令检查，不要直接重跑。",
    "help.workflowProgressLog": "阶段进度也占用结果字符数。想让 Agent 少读一些，但仍能查看界面里的进度，可保持关闭。",
    "help.fullCommandEcho": "插件会优先发送结果。如果还有剩余的字符额度，插件才会附上命令或脚本。要查看完整原文，请打开界面上的调用记录。",
    "help.askTakeover": "在原会话中点「提问」查看问题。收起后仍会计时，新题不会自动展开。超时后仍可回答的问题会标为「可补答」。排队消息留到下一轮，不会提交答案。没看到提交确认时，请先核对原会话。\n\nDSH 显示审批时可能暂时隐藏输入框。输入框恢复后，可在上方查看仍能回答的问题。",
    "help.agentManageGoal": "关闭前已获许可的那次请求仍可继续目标。DSH 在同一步重试时，Agent 可能仍会看到旧的工具说明，但不能沿用原请求的许可。",
    "help.askTimeoutMs": "只要问题还标着「可补答」，就可以稍后回答。Agent 不会一直等待。重启后或问题消失后，可直接在原会话补充答案。",
    "help.askExtendMs": "问题到期后，手动加时也不会让 Agent 重新等待。如果还不确定是否已加时，请不要重复点击。",
    "help.commands": "命令或工作流启动后，Agent 会先等一段时间。任务在这段时间内完成，Agent 就会直接收到结果。否则，Agent 会先收到作业编号，任务继续在后台运行。\n\n任务启动后，Agent 每次查询都可以指定最长等待时间。填 0 表示只查当前状态和已有结果，不等待。\n\n两种等待各有上下限。首次等待请求超出范围时，插件按相应的下限或上限等待；任务启动后的查询只对大于 0 的等待时间应用上下限。默认首次等待和等待示例都须在各自的范围内，子代理状态检查间隔不能超过单次等待上限。",
    "help.agentContent": "结果太长时，Agent 可能只收到开头和结尾，也可能分几次收到。能否查看其余内容，请看结果中的提示。作业状态和必要的诊断信息另计。这里按字符计数，不是按 Token 计数。\n\n附加文字也占用结果字符上限。关闭工作流进度或原文，不会隐藏命令输出、最终结果或必要诊断。",
    "ask.firstDeadline": "最早一批还剩 {时间}",
    "ask.timedProgram": "如果发起提问的程序先结束，提问可能会提前取消。加时只能延长答题时间。",
    "ask.cancelled": "这批提问已取消。Agent 没有收到这批题的回答，也没有收到您选择不答的通知。",
    "ask.batchUnknown": "暂时无法确认 Agent 是否收到了这批题的回答或不答通知。",
    "ask.stop": "停止当前回合",
    "ask.stopEffect": "停止后，当前仍在等待的整批提问会取消。已提交的回答和不答决定可能不会送达。消息草稿和排队消息会保留，后台作业不会因此停止。",
    "ask.title": "提问",
    "ask.toggle.expand": "展开提问面板",
    "ask.toggle.collapse": "收起提问面板",
    "ask.summary.waiting": "{题数} 题待回答",
    "ask.summary.waitingOne": "1 题待回答",
    "ask.summary.late": "{题数} 题可补答",
    "ask.summary.lateOne": "1 题可补答",
    "ask.empty": "没有待答问题",
    "ask.loading": "正在加载问题…",
    "ask.countUnknown": "暂时无法确认有多少题待回答",
    "ask.countStale": "正在显示上次读取的问题。",
    "ask.stateFailed": "暂时无法刷新待答问题。",
    "ask.offline": "与 DSH 的连接已断开。",
    "ask.offlineDetail": "连接恢复前，暂时不能在这里提交回答、选择不答、加时或停止当前回合。倒计时不会暂停。",
    "ask.reconnected": "连接已恢复。",
    "ask.rechecking": "正在核对题目和操作结果。",
    "ask.storageFailed": "刷新后可能找不回答题草稿或未确认的操作。请先另存答案，核对操作结果后再刷新。",
    "ask.draft": "答题草稿",
    "ask.unsentDraft": "未提交的答题草稿",
    "ask.unsentNote": "这份草稿没有提交。如仍需回答，请在原会话回复。",
    "ask.deleteDraft": "删除草稿",
    "ask.confirmDelete": "确认删除草稿",
    "ask.cancelDelete": "取消",
    "ask.draftNote": "以下是操作时的选择和草稿，不代表 Agent 已收到。",
    "ask.draftSelection": "选中的选项：{序号列表}",
    "ask.draftOn": "自定义回答（已选）",
    "ask.draftOff": "自定义回答（未选）",
    "ask.stateRetrying": "正在自动重试。",
    "ask.submitBlocked": "暂时无法提交回答。",
    "ask.moreBelow": "下方还有 {题数} 题",
    "ask.feedback.time": "操作时间：{时间}",
    "ask.announce": "新增 {题数} 个待答问题",
    "ask.announceOne": "新增 1 个待答问题",
    "ask.deadline": "还剩 {时间}",
    "ask.deadline.last": "上次确认的截止时间：{截止时间}",
    "ask.deadline.unknown": "截止时间未确认",
    "ask.item.late": "可补答",
    "ask.item.lateNote": "Agent 已结束等待，您仍可回答这道题。",
    "ask.transcriptExpired": "未作答（等待已结束）",
    "ask.transcriptSkipped": "用户选择不答",
    "ask.extend": "增加等待时间",
    "ask.extendRejected": "未能增加等待时间。",
    "ask.extendRejectedRefresh": "请查看刷新后的剩余时间。",
    "ask.extendFailed": "暂时无法确认是否已加时。",
    "ask.extendNoWaiting": "当前会话中没有可以加时的问题。",
    "ask.extendLateOnly": "面板上标为「可补答」的问题仍可作答。",
    "ask.customAnswer": "自定义回答",
    "ask.customPlaceholder": "输入回答",
    "ask.choiceSingle": "单选",
    "ask.choiceMulti": "多选",
    "ask.answer": "提交",
    "ask.ignore": "不答",
    "ask.submitted": "这道题的回答已提交。",
    "ask.skipped": "您已选择不回答这道题。",
    "ask.needAnswer": "请选择一项，或填写自定义回答。",
    "ask.needAnswerMulti": "可以选择多项，也可以同时填写自定义回答。",
    "ask.needCustom": "请填写自定义回答，或取消选择「自定义回答」。",
    "ask.composing": "请先确认输入法候选文字，再提交。",
    "ask.noPresetNeedAnswer": "请填写回答后再提交。",
    "ask.noPresetNeedSelect": "要提交这段文字，请选中「自定义回答」。",
    "ask.noPresetRejected": "请确认已填写回答并选中「自定义回答」。",
    "ask.answerRejected": "未能提交回答。",
    "ask.ignoreRejected": "未能将这道题标记为「不答」。",
    "ask.rejectUnknownOption": "所选项不在题目中，请重新选择。",
    "ask.rejectSingleMultiple": "单选题只能选择一项。",
    "ask.rejectBlankCustom": "请填写自定义回答，或取消选择这一项。",
    "ask.rejectNothing": "请选择选项，或填写自定义回答。",
    "ask.callFailed": "暂时无法确认回答是否已送达。",
    "ask.ignoreFailed": "暂时无法确认这道题是否已标记为「不答」。",
    "ask.notSent.answer": "提交回答的请求未发出。",
    "ask.notSent.ignore": "「不答」请求未发出。",
    "ask.notSent.extend": "加时请求未发出。",
    "ask.retry.answer": "可以再次提交回答。",
    "ask.retry.ignore": "可以再次选择「不答」。",
    "ask.retry.extend": "可以再次选择「增加等待时间」。",
    "ask.checking": "正在核对结果。",
    "ask.lostAnswer": "回答未送达。",
    "ask.lostIgnore": "未能把这道题标记为不答。",
    "ask.lostReplySession": "可以在原会话直接回复。",
    "ask.lostReplySkip": "可以在原会话说明不作答。",
    "ask.gone": "这道题已无法在面板里处理。",
    "ask.goneReply": "如仍需回答，请在原会话回复。",
    "ask.unavailable": "暂时无法使用异步提问。",
    "ask.unavailableNative": "请在当前会话的 DSH 提问面板中作答。",
    "ask.dismissLost": "知道了",
    "ask.dismissDone": "关闭",
    "readout.effective": "生效：{值}",
    "readout.input": "待保存：{值}",
    "readout.unknown": "未知",
    "readout.seconds": "{数值} 秒",
    "readout.msUnit": "毫秒",
    "readout.subSecond": "小于 0.01 秒",
    "opt.uiLang.auto": "跟随 DSH",
    "opt.uiLang.zh": "中文",
    "opt.uiLang.en": "English",
    "opt.agentLang.en": "English（默认）",
    "opt.agentLang.zh": "中文",
    "boundPresets": "适用预设",
    "hint.boundPresets": "勾选并保存后，Agent 会收到异步工具的使用指引。「工作指引与工具」只列出这里勾选的预设。异步提问和命令诊断需要分别开启。",
    "help.boundPresets": "默认勾选本插件的两个预设。勾选不会安装工具。即使暂时找不到某个预设，也可以取消勾选。「刷新」只更新列表，不会保存修改。\n\n取消全部勾选并保存后，插件不再接管新提问或提醒 Agent 检查命令。从下一步起，插件不再添加指引，也会解除这里的工具限制。后台作业会继续运行，面板里的问题仍可回答。",
    "preset.refresh": "刷新",
    "preset.retry": "重试",
    "preset.chooseEntry": "选择预设",
    "preset.loading": "正在读取预设…",
    "preset.empty": "没有可供选择的预设。",
    "preset.failed": "无法读取预设列表。",
    "preset.partial": "当前只显示已有选择和未保存的修改。",
    "preset.unavailable": "预设列表服务暂不可用。",
    "preset.noneBound": "尚未选择适用预设",
    "preset.effectiveList": "当前适用：{预设列表}",
    "presets.appliesTo": "保存后适用：{预设列表}",
    "presets.appliesToNone": "保存后将没有适用预设",
    "preset.broken": "此预设未能加载。",
    "preset.viewDetails": "查看详情",
    "preset.reason": "原因：{原因}",
    "preset.absent": "当前列表中没有此预设。",
    "preset.chooseOne": "选择预设",
    "preset.nameWithId": "{名称}（{ID}）",
    "preset.name.standard": "标准模式",
    "preset.name.chat": "聊天模式",
    "preset.name.ptc": "PTC 模式",
    "preset.name.minimal": "极简模式",
    "preset.name.cordis": "创造模式",
    "preset.name.dsh-async": "异步模式",
    "preset.name.dsh-async-create": "异步创造模式",
    "group.presets": "适用预设",
    "group.ask": "待答问题",
    "group.askTimed": "等待与加时",
    "group.commands": "命令与等待",
    "group.agentContent": "发送给 Agent 的内容",
    "group.goalManagement": "目标继续",
    "group.advanced": "高级设置",
    "group.language": "语言",
    "group.unsaved": "有未保存的修改",
    "group.invalid": "有设置需要修正",
    "saveArea.fixFirst": "请先修正这些设置。",
    "saveArea.goToFirstError": "转到第一个错误",
    "saveArea.leaveDiscards": "离开此页会丢弃未保存的修改。",
    "saveArea.labelSep": "：",
    "list.sep": "、",
    "overriddenByConfig": "另一份配置决定了这项设置的值。在此重复保存也不会生效，请先核对设置来源。",
    "saveUnconfirmedUnknown": "暂时无法确认设置是否已保存。修改仍保留在此页。",
    "saveUnconfirmedOffline": "暂时无法确认设置是否已保存。修改仍保留在此页。请等连接恢复后再核对设置。",
    "stillCustom": "「{名称}」仍使用自定义值。即使其他配置中的值发生变化，这里也不会跟着变。",
    "readout.on": "开",
    "readout.off": "关",
    "group.guidanceAndTools": "工作指引与工具",
    "askAutoExtendMs": "作答时自动加时（毫秒）",
    "hint.askAutoExtendMs": "首次把焦点移入作答区或开始编辑答案时，插件会自动延长这批问题的等待时间。用键盘进入、点选选项、打开或输入自定义回答都算。每批只自动加时一次，之后不再触发。",
    "help.askAutoExtendMs": "自动加时后，倒计时会继续。同一批问题中，换题或再次进入作答区都不会重复加时。需要更多时间时，仍可手动加时。",
    "preset.malformed": "预设列表格式有误，无法显示。请重试。已有选择和未保存的修改都会保留。",
    "preset.impact.guidance": "保存后，插件将不再为该预设添加工作指引。",
    "preset.impact.tools": "保存后，插件将解除对该预设的工具限制。",
    "preset.impact.both": "保存后，插件将不再为该预设添加工作指引，也会解除相应的工具限制。",
    "preset.retain": "插件会保留这个预设的设置。",
    "preset.retainEdits": "插件会一并保存对这个预设的修改，但这些修改暂不生效。",
    "preset.reapply": "保存后，插件会重新应用这个预设上次保存的工作指引和工具设置。",
    "preset.reapplyHint": "您可以先在「工作指引与工具」中查看或修改。",
    "guidance.enabled": "应用所选设置",
    "hint.guidanceAndTools": "开启后，插件会按预设添加您选择的工作指引，并关闭您勾选的工具。",
    "guidance.savedOff": "已保存选择。总开关已关闭，这些设置暂不生效。",
    "guidance.turnOffWarning": "关闭后，插件会保留您的选择，但不再为任何预设应用这些设置。保存后从 Agent 的下一步起生效。",
    "guidance.selectorHint": "这里只列出您在「适用预设」中勾选的预设。切换时不会自动保存修改。",
    "guidance.needPreset": "请先在「适用预设」中勾选一个或多个预设。",
    "guidance.newPresetNote": "您可以先选好指引和工具，再一起保存。",
    "guidance.clearAllWarning": "保存后，插件会清除所有预设的自定义指引和工具设置，包括目前未勾选的预设。",
    "guidance.sub.guidance": "工作指引",
    "guidance.sub.tools": "关闭不常用的工具",
    "guidance.preview.open": "查看发给 Agent 的原文",
    "guidance.preview.note": "这里显示的是所选语言的指引原文。插件只发送已勾选且适用于本次请求的指引。",
    "guidance.preview.unsavedLanguage": "预览使用的是尚未保存的提示语言。",
    "guidance.tools.checkNote": "勾选并保存后，Agent 将无法调用所选工具。取消勾选并保存即可解除限制。",
    "guidance.timing": "保存后，Agent 会在原会话的下一步使用新设置。本步的工具调用仍按原设置执行。",
    "help.guidanceTools": "这里可以关闭预设原本提供的工具。解除限制后，Agent 可以按预设原有的设置使用这些工具。关闭工具不会中断已经开始的任务，也不会停用插件或改变权限。\n\n每一步开始时，DSH 都会确定 Agent 这一步能用哪些工具。即使本步的调用还没开始或需要重试，也沿用原设置。\n\n关闭不常用的工具可以减少工具说明占用的 Token。DSH 可能会保留历史消息中的工具说明，实际用量取决于模型和缓存。",
    "guidance.tools.none": "这个预设没有可在这里关闭的工具。",
    "guidance.tool.missing": "当前预设不提供这个工具。",
    "guidance.tool.unknown": "暂时无法确认当前预设是否提供这个工具。",
    "guidance.tool.failed": "无法读取此预设的工具清单。",
    "guidance.tool.undo.checkbox": "要撤销之前的选择，请取消勾选并保存。",
    "guidance.tool.undo.radio": "要撤销之前的选择，请选「不关闭」并保存。",
    "guidance.tool.saveUnknownOff": "设置已保存，但暂时无法确认工具是否已关闭。",
    "guidance.tool.saveUnknownOn": "设置已保存，但暂时无法确认插件是否已解除限制。",
    "guidance.tool.saveFailedOff": "设置已保存，但插件未能关闭这个工具。",
    "guidance.tool.saveFailedOn": "设置已保存，但插件未能解除对这个工具的限制。",
    "guidance.tool.lifted": "已取消对这个工具的限制。",
    "guidance.tool.affected": "涉及的工具：{工具列表}",
    "guidance.tool.schedule.title": "定时任务工具",
    "guidance.tool.schedule.none": "不关闭",
    "guidance.tool.schedule.queries": "关闭创建和管理，仅保留查询",
    "guidance.tool.schedule.queriesNote": "Agent 不能创建、修改、暂停、恢复或删除定时任务。",
    "guidance.tool.schedule.all": "全部关闭",
    "guidance.tool.schedule.allNote": "Agent 不能查询或管理定时任务。已有任务会照常运行，您仍可在 DSH 中管理这些任务。",
    "guidance.tool.asyncWorkflow": "关闭异步工作流",
    "guidance.tool.workflow": "关闭原生工作流",
    "guidance.tool.workflowNote": "关闭后，Agent 不能再用这个工具启动工作流。已启动的工作流会继续运行。",
    "guidance.tool.pluginManager": "关闭插件管理工具",
    "guidance.tool.pluginManagerNote": "Agent 不能再用这个工具查看、安装、启用、停用或卸载插件，也不能管理版本豁免。您仍可在 DSH 中管理插件。",
    "guidance.tool.pluginMarket": "关闭插件市场查询工具",
    "guidance.tool.pluginMarketNote": "Agent 不能再用这个工具查询插件市场的来源、插件或版本。",
    "guidance.tool.cordisInspect": "关闭 Cordis 接口查询工具",
    "guidance.tool.cordisInspectNote": "Agent 不能再用这个工具查看 DSH 当前提供的服务和客户端接口。",
    "guidance.tool.pluginDisabled": "「{插件名称}」已停用。请在 DSH 的插件管理页面启用该插件。",
    "guidance.tool.settingOn": "要使用这个工具，请在「{位置}」中开启「{设置名称}」。",
    "guidance.tool.settingOnReadonly": "使用这个工具需要开启「{位置}」中的「{设置名称}」。",
    "guidance.tool.pluginDisabledReadonly": "「{插件名称}」已停用。使用这个工具需要先启用该插件。",
    "guidance.reassessEffort.label": "重新安排投入",
    "guidance.reassessEffort.text": "优先完成决定交付结果的步骤；投入明显超出预估时，根据已有结果重新安排下一步。",
    "guidance.checkKeyFact.label": "先查关键事实",
    "guidance.checkKeyFact.text": "下一步取决于尚未确认的事实时，先做一个低成本检查，确认最影响判断的事实。",
    "guidance.deliverableFirst.label": "先完成可交付版本",
    "guidance.deliverableFirst.text": "先做出满足交付条件的最小可用版本，再按实际收益完善。",
    "guidance.verifyBeforeDelivery.label": "集中验证",
    "guidance.verifyBeforeDelivery.text": "交付前围绕验收条件集中检查，并说明验证结果。",
    "guidance.reuseVerification.label": "复用验证结果",
    "guidance.reuseVerification.text": "复用仍适用于当前成果的验证结果，把复测集中在受改动影响的部分。",
    "guidance.inspectFiles.label": "用专用工具查看文件",
    "guidance.inspectFiles.text": "用 `glob` 找文件、`grep` 定位内容、`read` 查看相关段落。",
    "guidance.groupIndependent.label": "合并独立调用",
    "guidance.groupIndependent.text": "把同一工作步骤中彼此独立的调用合在一起。",
    "guidance.focusLongResults.label": "筛选长结果",
    "guidance.focusLongResults.text": "结果很长时，筛出当前判断所需的内容，保留关键结果和诊断。",
    "guidance.groupPtc.label": "合并 PTC 调用",
    "guidance.groupPtc.text": "在 PTC 模式下，把同一步骤中适合合批的调用放进同一个 `run_code` 程序。",
    "guidance.reuseMaterial.label": "复用已读内容",
    "guidance.reuseMaterial.text": "已有材料足以支持当前判断时，直接复用；需要补充时，只读取相关的新内容。",
    "guidance.recordEvidence.label": "记录后续要用的证据",
    "guidance.recordEvidence.text": "记录后续步骤会用到的事实和证据位置。",
    "guidance.targetedEdits.label": "定点修改",
    "guidance.targetedEdits.text": "修改已有文件时，用 `edit` 更新需要变动的部分。",
    "guidance.replyLanguage.label": "按用户要求选择回复语言",
    "guidance.replyLanguage.text": "用用户要求的语言回复。",
    "guidance.stayInScope.label": "围绕任务范围推进",
    "guidance.stayInScope.text": "围绕用户指定的目标和范围取材、推进。",
    "guidance.delegateClearly.label": "明确委派任务",
    "guidance.delegateClearly.text": "委派时，明确子代理的任务和交付物。",
    "guidance.tryDifferentApproach.label": "换一种方法",
    "guidance.tryDifferentApproach.text": "当前方法反复失败时，换一种方法尝试。",
    "ask.late.title": "收到补答 · 问题 {题号}",
    "ask.late.skipTitle": "用户选择不答 · 问题 {题号}",
    "ask.late.after": "提问后 {秒数} 秒",
    "ask.notice.pendingAnswer": "补答正在等待处理",
    "ask.notice.pendingSkip": "用户选择了不答，相关通知正在等待处理",
    "ask.notice.pendingUpdate": "有新的提问通知待查看",
    "ask.record.title": "提问记录：共 {总题数} 题，已答 {已答题数} 题",
    "ask.record.incomplete": "提问记录不完整，暂时无法核对回答原文。",
    "ask.record.summary": "DSH 摘要只统计收到的答案。每道题的作答情况见这份记录。",
    "ask.record.skipped": "用户选择不答",
    "ask.record.expired": "未作答（等待已结束）",
    "ask.record.duplicate": "DSH 可能把同名选项都标为已选。请按这份记录中的序号和说明核对答案。",
    "ask.record.question": "问题：{题目}",
    "ask.record.options": "可选项：",
    "ask.record.selected": "已选答案：",
    "ask.record.custom": "自定义回答：{回答}",
    "ask.record.timeoutNote": "只要问题还标着「可补答」，就可以在原会话回答。插件会另行通知 Agent。下一批问题到来时，插件才会清除到期已超过 24 小时的记录。",
    "ask.openSession": "打开会话",
    "ask.openSessionNamed": "打开会话：{会话}",
    "msg.result": "作业结果：{作业}",
    "msg.results": "{数量} 份作业结果",
    "msg.pending": "作业结果待领取",
    "msg.update": "作业结果更新",
    "msg.job": "作业 {作业编号}：{状态}",
    "workflow.title": "工作流：{名称}",
    "workflow.agentStart": "子代理 {序号} 已启动。",
    "workflow.agentStartNamed": "子代理 {序号}（{名称}）已启动。",
    "workflow.agentEnd": "子代理 {序号}：{状态}",
    "workflow.completedOne": "工作流已完成，启动了 1 个子代理。",
    "workflow.completed": "工作流已完成，启动了 {数量} 个子代理。",
    "workflow.failed": "工作流失败。",
    "workflow.finished": "工作流已完成。",
    "workflow.originalError": "查看原始错误",
    "workflow.agentLimit": "同时运行的子代理数已达上限，工作流没能启动所有子任务。请先核对已启动的任务及其结果，再决定是否重试。",
    "workflow.noValue": "脚本没有返回值。请用 `return` 返回可转换为 JSON 的值。如果要返回空值，请写 `return null`。",
    "workflow.unserializable": "脚本返回值无法转换为 JSON。",
    "workflow.unknownStop": "工作流异常结束。状态：{状态码}",
    "workflow.stopRequested": "已请求停止工作流。",
    "workflow.stopped": "工作流已停止。",
    "workflow.replayWarning": "工作流仍可运行，但本次回放记录可能不完整。",
    "status.running": "正在运行",
    "status.stopping": "正在停止",
    "status.completed": "已结束",
    "status.killed": "已终止",
    "status.failed": "失败",
    "status.unknown": "状态未确认"
  },
  "en": {
    "split.noClear": "You can’t clear the custom value here.",
    "split.noSet": "You can’t change this setting here.",
    "split.neither": "You can’t change or clear the custom value here.",
    "split.shared": "Changes to this setting may affect other profiles.",
    "split.sharedGroup": "Changes to the following settings may affect other profiles.",
    "split.sharedClear": "You can’t clear the custom value here. Changes to this setting may affect other profiles.",
    "split.why": "See why",
    "split.whyName": "See why “{名称}” is restricted",
    "split.from": "Setting comes from: {来源}",
    "split.target": "This page saves to: {保存位置}",
    "split.different": "This setting is stored in a different file.",
    "location.changed": "The save location changed to {位置}. Check that these edits belong there.",
    "location.review": "Review edits for the new location",
    "split.profile": "Current profile",
    "split.home": "DSH user configuration",
    "split.unsure": "Not yet confirmed",
    "split.file": "Configuration file: {位置}",
    "split.key": "Setting key: {配置项}",
    "split.unknown": "We can’t tell which configuration sets “{名称}”. Keep the current value for now and don’t remove any settings from the files.",
    "split.check": "Check: {位置}",
    "split.undo": "Undo clear",
    "split.undoName": "Undo clearing the custom value for “{名称}”",
    "split.blocked": "You can’t clear “{名称}” here. Undo this change before saving.",
    "split.title": "Settings stored in multiple files",
    "split.tag": "Known limitation",
    "split.clearSummary": "This plugin has settings in both the current profile and the DSH user configuration. This page can write to only one of these files at a time, so some custom values can’t be cleared here.",
    "split.summary": "This plugin has settings in both the current profile and the DSH user configuration. This page can write to only one of these files at a time. Check the notes beside each setting to see which actions are affected.",
    "split.keep": "You can keep using your current settings without editing any files now.",
    "split.expand": "Why this happens and what to do",
    "split.collapse": "Hide details",
    "split.cause": "Why does this happen?",
    "split.advice": "What can I do?",
    "split.because": "Settings in the current profile apply only to that profile. Several profiles can share the same DSH user configuration (DSH HOME). DSH chooses one file for this plugin’s changes and can’t remove a custom value from the other file in the same save.",
    "split.agent": "Not familiar with configuration files? Select “See why” beside a setting, then “Copy help request”. You can paste the request into a conversation with an agent.",
    "split.manage": "To manage settings together, group only those that apply to the same profiles. Keep profile-specific settings in the current profile. Use the DSH user configuration only for shared settings. Back up each file before editing it.",
    "split.steps": "View step-by-step instructions",
    "split.find": "Look for “Settings stored in multiple files” in the User reference for this version.",
    "split.copy": "Copy help request",
    "split.copyName": "Copy a help request for “{名称}”",
    "split.onlyText": "This only copies text. It won’t send a message or change any settings.",
    "split.success": "Copied. Review the text before sending it to an agent.",
    "split.failed": "Couldn’t copy the text. Select the text below to copy it manually.",
    "split.timeout": "We couldn’t confirm that the text was copied. Select the text below to copy it manually.",
    "split.intro": "I’m using the Async tools plugin in DSH. My settings are stored in multiple files, and this affects “{名称}”.",
    "split.cannotClear": "I can’t clear this custom value on the settings page.",
    "split.cannotSet": "I can’t change this setting on the settings page.",
    "split.cannotBoth": "I can’t change or clear this custom value on the settings page.",
    "split.affects": "Changing this setting may affect other profiles.",
    "split.request": "Please help me check where this setting comes from, what value would apply if I cleared it, which profiles would be affected, and whether I can resolve this without editing files. If you can’t verify something, tell me what to check.",
    "split.boundary": "Give me advice first. Don’t make any changes yet. If a file needs editing, explain the steps, including how to back it up and restore it, and wait for my confirmation before proceeding.",
    "title": "Async tool settings",
    "unavailable": "Settings are temporarily unavailable.",
    "unsynced": "Settings haven’t synced. The plugin is using fallback values for now.",
    "readOnly": "Settings are read-only here.",
    "factoryDefaults": "The plugin is using defaults for invalid settings. Fix the marked settings and save.",
    "factoryDefaultsUnknown": "Saved settings are invalid. The current values couldn’t be verified.",
    "needsFixValue": "Saved value to fix: {原值}",
    "needsFixUnreadable": "The saved value that needs fixing couldn’t be read.",
    "blankNoChange": "This setting has no custom value, so leaving it blank saves no change.",
    "invalidListShape": "This setting requires a list of preset IDs.",
    "invalidListEmptyId": "A preset ID can’t be empty.",
    "invalidListDuplicateId": "Preset IDs can’t be repeated.",
    "degradedReadOnly": "The plugin is using defaults for invalid settings. Settings are read-only here.",
    "runtimeRejected": "Invalid settings keep their last valid values. Other changes may have taken effect. Check each setting.",
    "save": "Save",
    "saving": "Saving…",
    "saveFailed": "Settings weren’t saved. Your edits are still on this page.",
    "saveFailure.why": "See why",
    "saveFailure.whyName": "See why this save failed",
    "saveFailure.notWritten": "DSH didn’t write this change. Make sure DSH can write the current configuration, then select Save to try again.",
    "saveFailure.changed": "These settings changed elsewhere. Check the current settings on this page, make your changes again, and save.",
    "saveUnconfirmed": "We couldn’t confirm whether the settings were saved. Your edits are still here. Check the current settings before trying again.",
    "saved": "Settings saved.",
    "overridden": "Customized",
    "reset": "Clear custom value",
    "undo.change": "Undo change",
    "undo.changeName": "Undo the change to “{名称}”",
    "reset.mainSwitch": "Clear the main switch’s custom value",
    "reset.allPresets": "Clear guidance and tool settings for all presets",
    "reset.allPresetsConfirm": "Confirm clearing guidance and tool settings for all presets",
    "reset.undoAllPresets": "Undo clearing guidance and tool settings for all presets",
    "invalidGuidanceShape": "Set each guidance item to true or false, or supply a list of guidance IDs.",
    "invalidGuidanceDuplicate": "Select each guidance item only once.",
    "invalidPresetId": "A preset ID can’t be empty.",
    "restriction.changedEntry": "We can’t confirm that “{名称}” is still the entry you chose to clear. Undo this change and check the current value.",
    "restriction.multipleBefore": "Clearing this value would also delete other settings.",
    "restriction.multiple": "Clearing this value would also delete other settings. Undo this change first.",
    "restriction.combined": "Clearing these values together would also delete other settings. Undo one of the changes and review the rest.",
    "restriction.restoreRejected": "Clearing this value would also restore other settings from an earlier entry. Nothing was saved. Undo this change to keep those settings intact.",
    "restriction.position": "DSH would write to a different entry and leave the original setting in place. Check the marked entries first.",
    "guidance.tool.conditional": "This preset provides this tool only under certain conditions.",
    "restriction.restorePending": "Clearing this value would also restore other settings from an earlier entry. Undo this change to keep those settings intact.",
    "restriction.restore": "Clearing this value would also restore other settings from an earlier entry.",
    "pendingRemoval": "Saving will remove the custom value",
    "repairAt": "Correct “{名称}” in {位置} and save the change.",
    "repairDefaults": "If you can’t edit it now, you can keep using the defaults.",
    "repairUnknown": "Check which configuration supplies the marked settings. If you’re not sure, leave the files unchanged.",
    "invalidEnum": "This setting accepts only these values: {可选值}.",
    "invalidBoolean": "Use true or false for this setting.",
    "invalidText": "This setting requires text.",
    "invalidNonempty": "This setting requires nonempty text.",
    "invalidObject": "This must be a configuration object with setting names and their values.",
    "repair.why": "See why",
    "repair.whyName": "See why “{名称}” needs fixing",
    "repair.showRaw": "View the full saved value",
    "repair.showEffective": "View the full current value",
    "settingsWhole": "All settings",
    "invalidNumber": "Enter a valid number.",
    "invalidInteger": "Enter a positive whole number.",
    "invalidRange": "Enter no more than {最大值}.",
    "invalidBelow": "Enter at least {最小值}.",
    "invalidPair.minYieldMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidPair.defaultYieldMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidPair.minWaitMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidPair.defaultWaitMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidPair.pollIntervalMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidJobKindEmpty": "A saved command job type can’t be empty.",
    "uninstallRisk": "Before disabling or uninstalling this plugin, change the default preset in DSH settings. Otherwise, new sessions may not open.",
    "uninstallRiskUnconfirmed": "If your DSH default preset comes from this plugin, change it in DSH settings before disabling or uninstalling.",
    "goal.authUnknown": "The goal continuation setting couldn’t be verified. Model requests prepared now can’t use this plugin to resume a goal. Existing DSH permissions are unchanged.",
    "defaultYieldMs": "Default first wait (ms)",
    "minYieldMs": "Minimum first wait (ms)",
    "maxYieldMs": "Maximum first wait (ms)",
    "defaultWaitMs": "Duration shown in wait examples (ms)",
    "minWaitMs": "Minimum wait per call (ms)",
    "maxWaitMs": "Maximum wait per call (ms)",
    "pollIntervalMs": "Subagent status check interval (ms)",
    "maxResultChars": "Result character limit",
    "jobKind": "Command job type",
    "subagentProvider": "Subagent backend",
    "uiLang": "Plugin interface language",
    "agentLang": "Language for agent instructions",
    "silentFailureGuard": "Warn when a command may not have run",
    "workflowProgressLog": "Send workflow progress to the agent",
    "fullCommandEcho": "Attach the original command or script for the agent",
    "askTakeover": "Enable async questions",
    "askTimeoutMs": "Initial wait for answers (ms)",
    "askExtendMs": "Time added per manual extension (ms)",
    "agentManageGoal": "Let the agent resume a paused goal",
    "hint.defaultYieldMs": "How long to wait when a command or workflow first starts. If it hasn’t finished when time is up, it keeps running in the background and the agent gets a job ID.",
    "hint.defaultWaitMs": "Changes the examples only. Each `async_wait` call still needs a `wait_ms` value.",
    "hint.pollIntervalMs": "If no status update arrives from a subagent, check again at this interval.",
    "hint.maxResultChars": "Limits how much result text is sent to the agent at once. Results delivered together share the limit, and shortened results show what was omitted.",
    "hint.jobKind": "Identifies command jobs in job lists and logs.",
    "hint.subagentProvider": "Choose the service that starts subagents. This does not select a model.",
    "hint.uiLang": "Used for settings, the questions panel, and other text this plugin controls in the interface.",
    "hint.agentLang": "Used for tool descriptions, parameter help, errors, and guidance sent to the agent.",
    "hint.silentFailureGuard": "For selected presets, tell the agent to check when a command has no output and may not have run.",
    "hint.workflowProgressLog": "When on, background workflows can send progress along with their results. A workflow that finishes within the initial wait doesn’t attach progress. You can still see the original records in the interface.",
    "hint.fullCommandEcho": "Include the original command or script with background results. It shares the same character limit as the result text.",
    "hint.askTakeover": "While you’re typing, new questions appear as a notice above the message box. You can keep typing and queue your message before opening the panel to answer. This setting doesn’t change how approvals work. Don’t approve a request if you can’t see its details.",
    "hint.askTimeoutMs": "Questions asked together share a deadline. When time is up, the agent can continue, and questions still in the panel can be answered later. Changes apply to new questions.",
    "hint.askExtendMs": "Each time you select “Extend wait”, this much time is added to every batch still waiting in this session.",
    "hint.agentManageGoal": "This feature is off by default. When enabled, the agent can resume a paused goal in the original session without asking for confirmation again. Turning it on doesn’t start work or reset the rounds already used. The agent can’t use this feature to resume a goal that DSH marks as blocked.",
    "hint.agentManageGoal.limit": "Important: The agent can resume a goal even if you paused it yourself.",
    "help.a11yName": "Help for {名称}",
    "help.defaultYieldMs": "For example, if the first wait is 20 seconds and the command takes longer, the agent gets a job ID first and the result later. Interrupting the conversation or cancelling the wait doesn’t stop the job.",
    "help.defaultWaitMs": "The example must be between Minimum wait per call and Maximum wait per call. If you change either limit, check that the example still fits.",
    "help.pollIntervalMs": "This interval can’t exceed Maximum wait per call. An incoming state update doesn’t have to wait for the next check.",
    "help.maxResultChars": "For example, two results sent together share this limit. If more is available, ask the agent in the original session to read it. Raising the limit can’t recover lost content. Enter a positive whole number.",
    "help.jobKind": "Leaving the field blank clears the custom value once the change is saved. This setting doesn’t change how the command runs.",
    "help.jobKind.noClear": "This setting doesn’t change how the command runs.",
    "help.subagentProvider": "Leave this blank to use the default. A custom service must be installed and let you send a follow-up to the same subagent. If it doesn’t support the model options you request, the creation attempt explains why.",
    "help.uiLang": "Follow DSH uses DSH’s interface language. This setting doesn’t change the language of instructions sent to the agent.",
    "help.agentLang": "This affects text the plugin sends to the agent. Commands, question text, and user input stay as written.",
    "help.silentFailureGuard": "If this warning appears, first check the exit information and expected changes. If it’s still unclear whether the command ran, use a separate harmless check instead of immediately rerunning it.",
    "help.workflowProgressLog": "Progress updates count toward the result character limit. Leave this off to send less text to the agent while keeping progress visible in the interface.",
    "help.fullCommandEcho": "The result uses the allowance first. The command or script is attached only if there’s room. For missing or shortened original text, open the tool call record in the interface.",
    "help.askTakeover": "Select Questions in the original session. Collapsing the panel keeps the timer running and stops new questions from opening it. Look for “Can still answer” after time runs out. Queued messages go to the next turn and don’t submit an answer. If submission isn’t confirmed, check the original session first.\n\nDSH may temporarily hide the message box during approval. When it returns, check above it for questions you can still answer.",
    "help.agentManageGoal": "A request authorized before you turned this off can still resume the goal. If DSH retries the same step, the agent may still see the old tool instructions, but the retry can’t reuse that permission.",
    "help.askTimeoutMs": "You can answer later while a question above the message box is marked “Can still answer”. The agent won’t keep waiting. After a restart, or if the question disappears, reply in the original session to add an answer.",
    "help.askExtendMs": "A manual extension moves the current deadline back. It won’t reopen expired questions. Don’t click again while the extension is unconfirmed.",
    "help.commands": "When a command or workflow starts, the agent waits for a set amount of time. If the work finishes first, the agent gets the result right away. If the wait ends first, the agent gets a job ID and the work keeps running in the background.\n\nAfter work has started, the agent can choose how long to wait each time it checks. Use 0 to see the current status and available results without waiting.\n\nThe two waits have separate limits. If a first-wait request is outside its range, the plugin uses the corresponding limit. For later checks, the limits apply only to waits greater than 0. The default first wait and the example duration must each be within its own range. The subagent status check interval can’t exceed the maximum wait per call.",
    "help.agentContent": "Results over the limit may show only the start and end, or arrive in parts. Use the directions shown with the result to recover what’s available. Job status and essential diagnostics are counted separately. This is a character limit, not a token limit.\n\nExtra text also counts toward the result character limit. Turning off progress updates or original text does not hide command output, final results, or essential diagnostics.",
    "ask.firstDeadline": "Next deadline in {时间}",
    "ask.timedProgram": "If the program that asked ends first, the question may be cancelled early. Extending the wait doesn’t extend the program’s time limit.",
    "ask.cancelled": "This set of questions was cancelled. The agent received neither the answers nor any notices about questions you chose to skip.",
    "ask.batchUnknown": "We can’t confirm whether the agent received the answers or skip notices for this set of questions.",
    "ask.stop": "Stop current turn",
    "ask.stopEffect": "Stopping cancels the entire set of questions still awaiting a response. Answers and skip notices already submitted may not reach the agent. Your message draft and queued messages are kept. Background jobs aren’t stopped.",
    "ask.title": "Questions",
    "ask.toggle.expand": "Expand question panel",
    "ask.toggle.collapse": "Collapse question panel",
    "ask.summary.waiting": "{题数} questions waiting for answers",
    "ask.summary.waitingOne": "1 question waiting for an answer",
    "ask.summary.late": "{题数} questions can still be answered",
    "ask.summary.lateOne": "1 question can still be answered",
    "ask.empty": "No pending questions",
    "ask.loading": "Loading questions…",
    "ask.countUnknown": "Pending question count unknown",
    "ask.countStale": "Showing questions from the last successful refresh.",
    "ask.stateFailed": "Couldn’t refresh pending questions.",
    "ask.offline": "Connection to DSH is lost.",
    "ask.offlineDetail": "You can’t submit, skip, extend the wait or stop the turn here while disconnected. The countdown continues.",
    "ask.reconnected": "Connection restored.",
    "ask.rechecking": "Checking questions and pending actions.",
    "ask.storageFailed": "Your draft or pending actions may be lost if you refresh. Save a copy of your answer and check pending actions before refreshing.",
    "ask.draft": "Answer draft",
    "ask.unsentDraft": "Unsubmitted answer draft",
    "ask.unsentNote": "This draft wasn’t submitted. If you still need to answer, reply in the original session.",
    "ask.deleteDraft": "Delete draft",
    "ask.confirmDelete": "Confirm deletion",
    "ask.cancelDelete": "Cancel",
    "ask.draftNote": "These were your choices and draft at the time of the action. They don’t confirm delivery to the agent.",
    "ask.draftSelection": "Selected options: {序号列表}",
    "ask.draftOn": "Custom answer (selected)",
    "ask.draftOff": "Custom answer (not selected)",
    "ask.stateRetrying": "Retrying automatically.",
    "ask.submitBlocked": "Answers can’t be submitted right now.",
    "ask.moreBelow": "{题数} more below",
    "ask.feedback.time": "Action time: {时间}",
    "ask.announce": "{题数} new questions",
    "ask.announceOne": "1 new question",
    "ask.deadline": "{时间} remaining",
    "ask.deadline.last": "Last confirmed deadline: {截止时间}",
    "ask.deadline.unknown": "Deadline not confirmed",
    "ask.item.late": "Can still answer",
    "ask.item.lateNote": "The wait has ended. You can still answer.",
    "ask.transcriptExpired": "No answer before the wait ended",
    "ask.transcriptSkipped": "Skipped by the user",
    "ask.extend": "Extend wait",
    "ask.extendRejected": "No time was added.",
    "ask.extendRejectedRefresh": "Check the remaining time after the panel refreshes.",
    "ask.extendFailed": "Couldn’t confirm the extension.",
    "ask.extendNoWaiting": "This session has no questions still waiting for an answer.",
    "ask.extendLateOnly": "You can still answer timed-out questions shown in the panel.",
    "ask.customAnswer": "Custom answer",
    "ask.customPlaceholder": "Enter your answer",
    "ask.choiceSingle": "Choose one",
    "ask.choiceMulti": "Choose one or more",
    "ask.answer": "Submit",
    "ask.ignore": "Skip",
    "ask.submitted": "Answer submitted for this question.",
    "ask.skipped": "Question marked as skipped.",
    "ask.needAnswer": "Choose one option or enter a custom answer.",
    "ask.needAnswerMulti": "Choose one or more options, enter a custom answer, or do both.",
    "ask.needCustom": "Enter a custom answer or deselect it.",
    "ask.composing": "Finish composing your text before submitting.",
    "ask.noPresetNeedAnswer": "Enter an answer before submitting.",
    "ask.noPresetNeedSelect": "Select “Custom answer” to submit this text.",
    "ask.noPresetRejected": "Check that “Custom answer” is selected and contains an answer.",
    "ask.answerRejected": "Answer wasn’t submitted.",
    "ask.ignoreRejected": "Question wasn’t skipped.",
    "ask.rejectUnknownOption": "The selected option isn’t available. Choose again.",
    "ask.rejectSingleMultiple": "Choose only one answer for this question.",
    "ask.rejectBlankCustom": "Enter a custom answer or deselect it.",
    "ask.rejectNothing": "Choose an option or enter a custom answer.",
    "ask.callFailed": "Couldn’t confirm whether the answer was delivered.",
    "ask.ignoreFailed": "Couldn’t confirm whether the question was skipped.",
    "ask.notSent.answer": "The request to submit the answer wasn’t sent.",
    "ask.notSent.ignore": "The request to skip the question wasn’t sent.",
    "ask.notSent.extend": "The request to extend the wait wasn’t sent.",
    "ask.retry.answer": "You can submit the answer again.",
    "ask.retry.ignore": "You can select Skip again.",
    "ask.retry.extend": "You can select Extend wait again.",
    "ask.checking": "Checking the result.",
    "ask.lostAnswer": "The answer wasn’t delivered.",
    "ask.lostIgnore": "The question wasn’t marked as skipped.",
    "ask.lostReplySession": "You can reply in the original session.",
    "ask.lostReplySkip": "You can say in the original session that you’re skipping this question.",
    "ask.gone": "This question is no longer available in the panel.",
    "ask.goneReply": "If you still need to answer, reply in the original session.",
    "ask.unavailable": "Async questions are unavailable.",
    "ask.unavailableNative": "Use the standard DSH question panel in this session.",
    "ask.dismissLost": "Dismiss",
    "ask.dismissDone": "Close",
    "readout.effective": "Current: {值}",
    "readout.input": "Unsaved: {值}",
    "readout.unknown": "Unknown",
    "readout.seconds": "{数值} s",
    "readout.msUnit": "ms",
    "readout.subSecond": "Less than 0.01 s",
    "opt.uiLang.auto": "Follow DSH",
    "opt.uiLang.zh": "中文",
    "opt.uiLang.en": "English",
    "opt.agentLang.en": "English (default)",
    "opt.agentLang.zh": "中文",
    "boundPresets": "Presets",
    "hint.boundPresets": "The agent gets instructions for using async tools with the presets you select. Only selected presets are available under Guidance and tools. Async questions and command diagnostics have separate switches.",
    "help.boundPresets": "The two bundled presets are selected by default. Selecting a preset doesn’t install tools. You can uncheck a preset even if it’s missing. Refresh reloads the list without saving changes.\n\nIf you clear all presets and save, the plugin stops handling new questions and flagging commands for review. Starting with the next step, it stops adding guidance and lifts the tool restrictions set here. Background jobs keep running and you can still answer questions in the panel.",
    "preset.refresh": "Refresh",
    "preset.retry": "Retry",
    "preset.chooseEntry": "Choose presets",
    "preset.loading": "Loading presets…",
    "preset.empty": "There are no presets to choose from.",
    "preset.failed": "Couldn’t load the preset list.",
    "preset.partial": "Only saved selections and unsaved changes are shown.",
    "preset.unavailable": "The preset list service is unavailable.",
    "preset.noneBound": "No presets selected",
    "preset.effectiveList": "Applies to: {预设列表}",
    "presets.appliesTo": "After saving: {预设列表}",
    "presets.appliesToNone": "After saving: no presets",
    "preset.broken": "This preset couldn’t load.",
    "preset.viewDetails": "View details",
    "preset.reason": "Reason: {原因}",
    "preset.absent": "This preset isn’t in the current list.",
    "preset.chooseOne": "Choose a preset",
    "preset.nameWithId": "{名称} ({ID})",
    "preset.name.standard": "Standard mode",
    "preset.name.chat": "Chat mode",
    "preset.name.ptc": "PTC mode",
    "preset.name.minimal": "Minimal mode",
    "preset.name.cordis": "Creator mode",
    "preset.name.dsh-async": "Async mode",
    "preset.name.dsh-async-create": "Async creator mode",
    "group.presets": "Presets",
    "group.ask": "Pending questions",
    "group.askTimed": "Time limits and extensions",
    "group.commands": "Commands and waits",
    "group.agentContent": "What the agent receives",
    "group.goalManagement": "Goal continuation",
    "group.advanced": "Advanced settings",
    "group.language": "Language",
    "group.unsaved": "Unsaved changes",
    "group.invalid": "Settings need attention",
    "saveArea.fixFirst": "Fix these settings before saving.",
    "saveArea.goToFirstError": "Go to first error",
    "saveArea.leaveDiscards": "Leaving this page discards unsaved changes.",
    "saveArea.labelSep": ": ",
    "list.sep": ", ",
    "overriddenByConfig": "Another configuration controls this setting. Saving here again won’t change it. Check where the value comes from first.",
    "saveUnconfirmedUnknown": "We couldn’t confirm whether the settings were saved. Your edits are still here.",
    "saveUnconfirmedOffline": "We couldn’t confirm whether the settings were saved. Your edits are still here. Check the settings when the connection is restored.",
    "stillCustom": "“{名称}” still has a custom value and won’t follow changes to the underlying configuration.",
    "readout.on": "On",
    "readout.off": "Off",
    "group.guidanceAndTools": "Guidance and tools",
    "askAutoExtendMs": "Time added when you start answering (ms)",
    "hint.askAutoExtendMs": "When you first focus an answer field or start editing, the plugin extends the wait for this batch once. Moving in by keyboard, choosing an option, opening or typing in the custom answer all count. Each batch gets one extension.",
    "help.askAutoExtendMs": "The countdown keeps running. Switching questions in the same batch or returning to an answer field won’t add time again. You can still extend the wait manually.",
    "preset.malformed": "The preset list can’t be displayed because its format is invalid. Try again. Your selections and unsaved changes are kept.",
    "preset.impact.guidance": "Saving will stop the plugin from adding guidance for this preset.",
    "preset.impact.tools": "Saving will lift the tool restrictions set here for this preset.",
    "preset.impact.both": "Saving will stop the plugin from adding guidance for this preset and lift the tool restrictions set here.",
    "preset.retain": "The plugin will keep this preset’s settings.",
    "preset.retainEdits": "Your edits will be saved with the other changes but won’t take effect yet.",
    "preset.reapply": "Saving will reapply this preset’s previous settings.",
    "preset.reapplyHint": "Review or change them under Guidance and tools.",
    "guidance.enabled": "Apply selected settings",
    "hint.guidanceAndTools": "When on, the plugin adds the guidance and disables the tools you select for each preset.",
    "guidance.savedOff": "Your choices are saved but won’t apply while this setting is off.",
    "guidance.turnOffWarning": "After you save, these settings will stop applying to all selected presets on each agent’s next step. Your choices will be kept.",
    "guidance.selectorHint": "Only presets checked under Presets appear here. Switching presets doesn’t save changes.",
    "guidance.needPreset": "First select one or more presets under Presets.",
    "guidance.newPresetNote": "You can configure this preset now and save all changes together.",
    "guidance.clearAllWarning": "Saving clears custom guidance and tool settings for all presets, including those not currently selected.",
    "guidance.sub.guidance": "Agent guidance",
    "guidance.sub.tools": "Disable rarely used tools",
    "guidance.preview.open": "View text sent to the agent",
    "guidance.preview.note": "This is the text for the selected instruction language. Only enabled entries that apply to the current request are sent.",
    "guidance.preview.unsavedLanguage": "Preview: unsaved instruction language",
    "guidance.tools.checkNote": "Check the tools you want to disable and save. The agent won’t be able to call them. To lift a restriction, uncheck the tool and save.",
    "guidance.timing": "Changes take effect on the agent’s next step in this session. All tool calls for the current step still use the previous settings.",
    "help.guidanceTools": "You can disable tools that the preset provides. Lifting a restriction returns the tool to the preset’s usual settings. Disabling a tool doesn’t interrupt work in progress, disable plugins, or change permissions.\n\nDSH determines which tools the agent can use at the start of each step. Calls that haven’t started yet and retries within that step still use its original settings.\n\nDisabling rarely used tools can reduce the tokens spent on tool definitions. DSH may keep earlier definitions in the conversation history. Usage depends on the model and caching.",
    "guidance.tools.none": "This preset has no tools you can disable here.",
    "guidance.tool.missing": "This preset doesn’t currently provide this tool.",
    "guidance.tool.unknown": "Couldn’t confirm whether this preset provides this tool.",
    "guidance.tool.failed": "Couldn’t load the tool list for this preset.",
    "guidance.tool.undo.checkbox": "To undo your previous choice, uncheck the tool and save.",
    "guidance.tool.undo.radio": "To undo your previous choice, select “Don’t disable any” and save.",
    "guidance.tool.saveUnknownOff": "Settings saved. We couldn’t confirm whether the tool was disabled.",
    "guidance.tool.saveUnknownOn": "Settings saved. We couldn’t confirm whether the plugin lifted the restriction.",
    "guidance.tool.saveFailedOff": "Settings saved, but the plugin couldn’t disable this tool.",
    "guidance.tool.saveFailedOn": "Settings saved, but the plugin couldn’t lift the restriction on this tool.",
    "guidance.tool.lifted": "The restriction on this tool has been lifted.",
    "guidance.tool.affected": "Affected tools: {工具列表}",
    "guidance.tool.schedule.title": "Scheduling tools",
    "guidance.tool.schedule.none": "Don’t disable any",
    "guidance.tool.schedule.queries": "Disable creation and management, keep queries only",
    "guidance.tool.schedule.queriesNote": "The agent can’t create, edit, pause, resume, or delete scheduled tasks.",
    "guidance.tool.schedule.all": "Disable all scheduling tools",
    "guidance.tool.schedule.allNote": "The agent can’t view or manage scheduled tasks. Existing tasks still run and can be managed in DSH.",
    "guidance.tool.asyncWorkflow": "Disable async workflows",
    "guidance.tool.workflow": "Disable built-in workflows",
    "guidance.tool.workflowNote": "Disabling a tool prevents new workflows from starting through it. Existing workflows are unaffected.",
    "guidance.tool.pluginManager": "Disable the plugin management tool",
    "guidance.tool.pluginManagerNote": "The agent can’t use this tool to list, install, enable, disable, or remove plugins or manage version exemptions. You can still manage plugins in DSH.",
    "guidance.tool.pluginMarket": "Disable the plugin market search tool",
    "guidance.tool.pluginMarketNote": "The agent can’t use this tool to look up market indexes, plugins, or versions.",
    "guidance.tool.cordisInspect": "Disable the Cordis API inspection tool",
    "guidance.tool.cordisInspectNote": "The agent can’t use this tool to inspect live DSH services or client APIs.",
    "guidance.tool.pluginDisabled": "“{插件名称}” is disabled. Enable it on the Plugins page in DSH.",
    "guidance.tool.settingOn": "To use this tool, turn on “{设置名称}” under “{位置}”.",
    "guidance.tool.settingOnReadonly": "This tool requires “{设置名称}” to be on under “{位置}”.",
    "guidance.tool.pluginDisabledReadonly": "This tool requires the “{插件名称}” plugin, which is currently disabled.",
    "guidance.reassessEffort.label": "Reassess effort",
    "guidance.reassessEffort.text": "Prioritize the steps that determine the outcome. When the work takes substantially more effort than expected, use what you’ve learned to decide what to do next.",
    "guidance.checkKeyFact.label": "Check the key fact first",
    "guidance.checkKeyFact.text": "If the next step depends on an unconfirmed fact, start with a low-cost check of the fact that matters most to the decision.",
    "guidance.deliverableFirst.label": "Start with a deliverable version",
    "guidance.deliverableFirst.text": "Start with the smallest usable version that meets the delivery requirements, then refine it where that adds value.",
    "guidance.verifyBeforeDelivery.label": "Verify before delivery",
    "guidance.verifyBeforeDelivery.text": "Before delivery, check the result against the acceptance criteria and report what the checks showed.",
    "guidance.reuseVerification.label": "Reuse verification results",
    "guidance.reuseVerification.text": "Reuse verification results that still apply, and focus retesting on what changed or was affected.",
    "guidance.inspectFiles.label": "Use file inspection tools",
    "guidance.inspectFiles.text": "Use `glob` to find files, `grep` to locate content, and `read` to inspect the relevant sections.",
    "guidance.groupIndependent.label": "Group independent calls",
    "guidance.groupIndependent.text": "Group independent calls that belong to the same step.",
    "guidance.focusLongResults.label": "Focus long results",
    "guidance.focusLongResults.text": "For long results, keep what the current decision needs, including key findings and diagnostics.",
    "guidance.groupPtc.label": "Group PTC calls",
    "guidance.groupPtc.text": "In PTC mode, put calls from the same step that can be grouped into one `run_code` program.",
    "guidance.reuseMaterial.label": "Reuse material already read",
    "guidance.reuseMaterial.text": "Use material you’ve already read when it’s enough for the current decision. If you need more, read only the relevant new material.",
    "guidance.recordEvidence.label": "Record evidence for later steps",
    "guidance.recordEvidence.text": "Record the facts and evidence locations that later steps will need.",
    "guidance.targetedEdits.label": "Make targeted edits",
    "guidance.targetedEdits.text": "Use `edit` to update the parts of an existing file that need to change.",
    "guidance.replyLanguage.label": "Follow the requested language",
    "guidance.replyLanguage.text": "Reply in the language the user requests.",
    "guidance.stayInScope.label": "Work within the requested scope",
    "guidance.stayInScope.text": "Use sources and take steps that serve the user’s stated objective and scope.",
    "guidance.delegateClearly.label": "Give subagents well-defined work",
    "guidance.delegateClearly.text": "When delegating, give subagents a clear task and deliverable.",
    "guidance.tryDifferentApproach.label": "Try a different approach",
    "guidance.tryDifferentApproach.text": "If the current approach keeps failing, try a different one.",
    "ask.late.title": "Late answer · Question {题号}",
    "ask.late.skipTitle": "Skipped after time ran out · Question {题号}",
    "ask.late.after": "{秒数} s after the question was asked",
    "ask.notice.pendingAnswer": "A late answer is waiting to be processed",
    "ask.notice.pendingSkip": "A skip notice is waiting to be processed",
    "ask.notice.pendingUpdate": "A question update is waiting to be viewed",
    "ask.record.title": "Question record: {已答题数} of {总题数} answered",
    "ask.record.incomplete": "The question record is incomplete. The original answer can’t be verified.",
    "ask.record.summary": "The DSH summary counts only the answers received. This record shows what happened to each question.",
    "ask.record.skipped": "Skipped by the user",
    "ask.record.expired": "No answer before the wait ended",
    "ask.record.duplicate": "DSH may mark all options with the same label as selected. Check the option numbers and descriptions in this record.",
    "ask.record.question": "Question: {题目}",
    "ask.record.options": "Options:",
    "ask.record.selected": "Selected answers:",
    "ask.record.custom": "Custom answer: {回答}",
    "ask.record.timeoutNote": "You can still answer in the original session while the question is marked “Can still answer”. The agent gets a separate notice. Records more than 24 hours past the deadline are cleared only when the plugin handles a new batch of questions.",
    "ask.openSession": "Open session",
    "ask.openSessionNamed": "Open session: {会话}",
    "msg.result": "Job result: {作业}",
    "msg.results": "{数量} job results",
    "msg.pending": "Job result pending",
    "msg.update": "Job result update",
    "msg.job": "Job {作业编号}: {状态}",
    "workflow.title": "Workflow: {名称}",
    "workflow.agentStart": "Subagent {序号} started.",
    "workflow.agentStartNamed": "Subagent {序号} ({名称}) started.",
    "workflow.agentEnd": "Subagent {序号}: {状态}",
    "workflow.completedOne": "Workflow finished. It started 1 subagent.",
    "workflow.completed": "Workflow finished. It started {数量} subagents.",
    "workflow.failed": "Workflow failed.",
    "workflow.finished": "Workflow finished.",
    "workflow.originalError": "View original error",
    "workflow.agentLimit": "The active subagent limit prevented the workflow from starting all its tasks. Check which tasks started and what they did before retrying.",
    "workflow.noValue": "The script returned no value. Use `return` to return a JSON-serializable value, or `return null` for a null result.",
    "workflow.unserializable": "The script returned a value that can’t be converted to JSON.",
    "workflow.unknownStop": "The workflow ended unexpectedly. Status: {状态码}",
    "workflow.stopRequested": "Stop requested for the workflow.",
    "workflow.stopped": "Workflow stopped.",
    "workflow.replayWarning": "The workflow can continue, but its replay may be incomplete.",
    "status.running": "Running",
    "status.stopping": "Stopping",
    "status.completed": "Finished",
    "status.killed": "Stopped",
    "status.failed": "Failed",
    "status.unknown": "Status unknown"
  }
};

var ASK_NAMESPACE = "async-tools-ask";
var ASK_SERVICE_KEY = "asyncToolsAsk";
/** 保留目标继续状态的兼容接口；设置卡只读普通设置服务。 */
var GOAL_NAMESPACE = "async-tools-goal";
var GOAL_SERVICE_KEY = "asyncToolsGoal";
/** 运行时设置状态命名空间／服务键（与 lib/settings.js 的 super 三同串，对账锚）。 */
var SETTINGS_NAMESPACE = "async-tools-settings";
var SETTINGS_SERVICE_KEY = "asyncToolsSettings";
var ASK_ANSWER_REJECTION_KEYS = {
  "ask.rejectUnknownOption": "ask.rejectUnknownOption",
  "ask.rejectSingleMultiple": "ask.rejectSingleMultiple",
  "ask.rejectSingleBoth": "ask.rejectSingleMultiple",
  "ask.rejectBlankCustom": "ask.rejectBlankCustom",
  "ask.rejectNothing": "ask.rejectNothing"
};

/**
 * 透传 strict codec（手写形态）。`$mount` 会走
 * typert-registry 的 `validateCodec`——strict codec 的 `create` 必须是**函数工厂**
 * （对象形或缺席都会被 "strict codec has no create() factory" 炸掉）；调用期
 * decode 可缺席（api-gateway client 的口径：无 decode = 透传）。工厂返回一个
 * 诚实的透传 schema（parse/safeParse 原样返回）供 registry 反射物化。
 */
function passthroughCodec(typeSymbol) {
  return {
    mode: "strict",
    typeSymbol: typeSymbol,
    create: function () {
      return {
        parse: function (value) { return value; },
        safeParse: function (value) { return { success: true, data: value }; }
      };
    }
  };
}

var ASK_REMOTE = {
  package: PACKAGE_NAME,
  descriptors: [
    ...['state','follow','receipt','record','answer','ignore','extend','autoExtend','discover'].map(method => ({
      id: PACKAGE_NAME + '#' + ASK_NAMESPACE + '/' + method,
      service: ASK_SERVICE_KEY, namespace: ASK_NAMESPACE, method, invocation: { kind: 'direct' },
      ...(['follow','discover'].includes(method) && { mode: 'stream', cancellation: { parameter: 'signal' } }),
      parameters: [{ name: 'submission', wire: 'submission', source: 'json', codec: passthroughCodec('dsh-async-tools#ask-submission') }],
      result: passthroughCodec(PACKAGE_NAME + '#' + ASK_NAMESPACE + '/' + method + ':result'),
      sourceLocation: { file: 'lib/ask-takeover.js' }
    })),
    {
      id: "dsh-async-tools#async-tools-goal/state",
      service: GOAL_SERVICE_KEY, namespace: GOAL_NAMESPACE, method: "state",
      invocation: { kind: "direct" },
      parameters: [],
      result: passthroughCodec("dsh-async-tools#async-tools-goal/state:result"),
      sourceLocation: { file: "lib/goal.js" }
    },
    {
      id: "dsh-async-tools#async-tools-settings/state",
      service: SETTINGS_SERVICE_KEY, namespace: SETTINGS_NAMESPACE, method: "state",
      invocation: { kind: "direct" },
      parameters: [],
      result: passthroughCodec("dsh-async-tools#async-tools-settings/state:result"),
      sourceLocation: { file: "lib/settings-state.js" }
    },
    {
      id: "dsh-async-tools#async-tools-settings/preview",
      service: SETTINGS_SERVICE_KEY, namespace: SETTINGS_NAMESPACE, method: "preview",
      invocation: { kind: "direct" },
      parameters: [{ name: "submission", wire: "submission", source: "json", codec: passthroughCodec("dsh-async-tools#settings-preview") }],
      result: passthroughCodec("dsh-async-tools#async-tools-settings/preview:result"),
      sourceLocation: { file: "lib/settings-state.js" }
    },
    {
      id: "dsh-async-tools#async-tools-settings/save",
      service: SETTINGS_SERVICE_KEY, namespace: SETTINGS_NAMESPACE, method: "save",
      invocation: { kind: "direct" },
      parameters: [{ name: "submission", wire: "submission", source: "json", codec: passthroughCodec("dsh-async-tools#settings-save") }],
      result: passthroughCodec("dsh-async-tools#async-tools-settings/save:result"),
      sourceLocation: { file: "lib/settings-state.js" }
    }
  ]
};
const ASK_WAIT_ICON_MS = 300, ASK_UNCONFIRMED_HINT_MS = 5000,
  // 恢复说明自恢复起至少显示这么久：首帧核对常常不到一秒，否则用户看不到它。
  ASK_RECONNECTED_MIN_MS = 6000;

const askPath = method => ASK_NAMESPACE + '/' + method;
const askKey = item => JSON.stringify([item.batchId, item.questionId, item.generation]);
const askStorage = id => PACKAGE_NAME + ':ask:v4:' + id;
const askWriteActions = ['answer', 'ignore', 'extend', 'autoExtend'];
const askIsExtension = op => op.action === 'extend' || op.action === 'autoExtend';
const askServerTime = frame => frame.serverNow + performance.now() - frame.received;
const askWaiting = (frame, item) => item.phase !== 'expired' && item.phase !== 'settling' && item.expiresAt > askServerTime(frame);
function AtsAskInteraction(sessionId) {
  this.key = PACKAGE_NAME + ':ask:' + sessionId;
  this.kind = 'question';
  this.questions = Object.freeze([]);
  this.sessionId = sessionId;
  Object.freeze(this);
}

// 断开后重新取全量。已排入微任务的旧帧也要检查所属订阅。
function askStream(open, accept, failed) {
  const controller = new AbortController();
  const signal = controller.signal;
  let retry;
  async function run() {
    if (signal.aborted) return;
    try {
      // 首帧是本次订阅的全量响应，只有它能用建流往返时间校准服务端时钟。
      let baseline = { start: performance.now(), wall: Date.now() };
      for await (const frame of open(signal)) {
        if (signal.aborted) return;
        accept(frame, baseline && { ...baseline, end: performance.now() });
        baseline = undefined;
      }
    } catch { /* 断线和服务端撤回流都需重新授权。 */ }
    if (!signal.aborted) {
      retry = setTimeout(run, 1500);
      failed();
    }
  }
  run();
  return () => { clearTimeout(retry); controller.abort(); };
}

function askSaved(id) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(askStorage(id)));
    if (Array.isArray(saved?.operations) && Array.isArray(saved.seen) && Array.isArray(saved.automatic)) return saved;
  } catch { /* 无法保存操作时在写入前明确拒绝。 */ }
  return { operations: [], seen: [], automatic: [] };
}
function askSavedDrafts(saved) {
  const drafts = new Map();
  for (const entry of Array.isArray(saved?.drafts) ? saved.drafts : []) {
    if (!Array.isArray(entry?.askKey) || ![2, 3].includes(entry.askKey.length)
      || !entry.askKey.every(key => typeof key === 'string' && key.length > 0)) continue;
    const selected = Array.isArray(entry.selected) ? entry.selected.filter(index => Number.isInteger(index) && index >= 0) : [];
    drafts.set(JSON.stringify(entry.askKey), {
      selected, custom: entry.custom === true, draft: typeof entry.draft === 'string' ? entry.draft : '',
    });
  }
  return drafts;
}
function askStoredDrafts(s) {
  return [...(s.pendingDrafts ?? s.drafts)].map(([key, draft]) => ({
    askKey: JSON.parse(key), selected: [...(draft.selected ?? [])], custom: draft.custom === true, draft: draft.draft ?? '',
  }));
}
function askRecord(s, withDrafts) {
  const operations = [...s.ops.values()].filter(op => op.outcome !== 'returned')
    .map(({ action, operationId, sessionId, generation, batchId, questionId, at, startSeq, accepted, dismissed,
      batchIds, latest, outcome, complete, note, reason, late, results, dismissedBatches, dismissedKey, local, actionDraft }) =>
      ({ action, operationId, sessionId, generation, batchId, questionId, at, startSeq, accepted, dismissed,
        batchIds, latest, outcome, complete, note, reason, late, dismissedBatches, dismissedKey, local,
        results: results?.map(({ batchId, status, expiresAt, revision }) => ({ batchId, status, expiresAt, revision })),
        ...(withDrafts && { actionDraft }) }));
  const record = { operations, seen: [...s.seen], automatic: [...s.automatic], principal: s.principal,
    generation: s.frame?.generation ?? s.savedGeneration, open: s.open, collapsed: s.collapsed, lateOpen: [...s.lateOpen] };
  if (withDrafts) record.drafts = askStoredDrafts(s);
  return record;
}
function saveAsk(s) {
  const withDrafts = !!((s.pendingDrafts ?? s.drafts).size || [...s.ops.values()].some(op => op.actionDraft));
  try {
    sessionStorage.setItem(askStorage(s.id), JSON.stringify(askRecord(s, withDrafts)));
    s.storageFailed = false;
    return true;
  } catch {
    s.storageFailed = true;
    if (!withDrafts) return false;
    try {
      sessionStorage.setItem(askStorage(s.id), JSON.stringify(askRecord(s, false)));
      return true;
    } catch { return false; }
  }
}
function askDropAllDrafts() {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(PACKAGE_NAME + ':ask:v4:')) sessionStorage.removeItem(key);
    }
  } catch { /* 存储不可用。 */ }
}
function askInterval(sample, now = performance.now(), wall = Date.now()) {
  if (!sample || Math.abs(wall - sample.wall - (now - sample.start)) > 100)
    return { earliest: null, latest: null };
  return { earliest: Math.floor(sample.serverNow + now - sample.end), latest: Math.ceil(sample.serverNow + now - sample.start) };
}

// 页面组合状态只用于抑制展开；作答区独立检查本题输入法和导航手势。
function observeAskInput(page) {
  if (typeof document === 'undefined') return () => {};
  const options = { capture: true, passive: true };
  let ending, navigating;
  function composition(event) {
    if (!event.isTrusted || (event.type === 'beforeinput' && !event.isComposing)) return;
    clearTimeout(ending);
    if (event.type === 'compositionend') ending = setTimeout(() => { page.composing = false; }, 0);
    else { page.composing = true; page.edited?.(); }
  }
  // Tab 可从作答区外进入。只记同一轮默认导航，不读取或改变按键目标。
  function navigation(event) {
    if (!event.isTrusted || event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    page.tab = true;
    clearTimeout(navigating);
    navigating = setTimeout(() => { page.tab = false; }, 0);
  }
  const events = [['compositionstart', composition], ['compositionend', composition], ['beforeinput', composition], ['keydown', navigation]];
  for (const [type, listener] of events) document.addEventListener(type, listener, options);
  return () => {
    for (const [type, listener] of events) document.removeEventListener(type, listener, options);
    clearTimeout(ending); clearTimeout(navigating);
  };
}
function askViewing(s) {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  return [...s.views].find(view => view.visible());
}
function askOccupied(s) {
  // 独立核对旧操作不代表用户还在操作，也不能阻止另一批题展开。
  return !askViewing(s) || s.editing || [...s.views].some(view => view.busy());
}
function askSameDraft(a, b) {
  const selected = a?.selected ?? [], other = b?.selected ?? [];
  return (a?.draft ?? '') === (b?.draft ?? '') && !!a?.custom === !!b?.custom
    && selected.length === other.length && selected.every(index => other.includes(index));
}
function askDetachedDrafts(s) {
  if (!s.frame) return [];
  const latest = new Map();
  for (const op of s.ops.values()) if (!askIsExtension(op)) latest.set(askKey(op), op);
  const editing = new Set(s.frame.items.map(askKey).filter(key => !latest.get(key)?.accepted));
  return [...s.drafts].filter(([key, draft]) => !editing.has(key) && (draft.draft || draft.selected?.length)
    && !askSameDraft(draft, latest.get(key)?.actionDraft));
}
function askHasContent(s) {
  if (askDetachedDrafts(s).length) return true;
  const ops = [...s.ops.values()];
  if (s.frame?.items.some(i => !ops.some(op => op.accepted && askKey(op) === askKey(i)))) return true;
  return ops.some(op => !op.dismissed && (op.note || op.results?.length || op.outcome === 'unknown' || op.outcome === 'pending' || op.focused || (op.accepted && !op.outcome)
    || (!op.accepted && !op.complete) || op.until > Date.now()));
}
/** 面板收起时回执行会被卸载，浏览器不再派发 blur；复位焦点位并让暂停的自动消失计时重新开始。
 *  帧把面板收起、行即将卸载时（park），先把焦点移到本面板标题，免得落回页面主体。 */
function releaseAskFocus(s, park = false) {
  const now = Date.now();
  const focused = [...s.ops.values()].some(op => op.focused);
  if (park && focused && typeof document !== 'undefined' && document.activeElement) {
    const row = document.activeElement.closest?.('.ats-ask-note');
    const panel = row?.closest?.('.ats-ask-panel');
    panel?.querySelector?.('.ats-ask-title')?.focus?.();
  }
  for (const op of s.ops.values()) {
    if (!op.focused) continue;
    op.focused = false;
    if (op.outcome === 'returned') op.until = now + 3500;
  }
}
function askManualPending(s) {
  if (!s.frame) return;
  return [...s.ops.values()].find(op => op.action === 'extend' && !op.complete && op.generation === s.frame.generation &&
    s.frame.items.some(item => {
      if (!askWaiting(s.frame, item)) return false;
      // 点击时可能已有尚未显示的题；只有能证明在点击后才开始的批次才能排除。
      return op.batchIds?.includes(item.batchId) || !Number.isFinite(op.latest) || !Number.isFinite(item.receivedAt)
        || item.receivedAt <= op.latest;
    }));
}
function askRetryKey(s, op) {
  if (!s.frame || s.stale || s.offline || op.generation !== s.frame.generation) return;
  if (op.action === 'answer' || op.action === 'ignore') {
    const item = s.frame.items.find(i => askKey(i) === askKey(op));
    if (!item || item.phase === 'settling') return;
    if ([...s.ops.values()].some(other => other !== op && (!other.complete || other.accepted) && askKey(other) === askKey(item))) return;
    return 'ask.retry.' + op.action;
  }
  if (op.action === 'extend') {
    if (askManualPending(s) || !s.frame.items.some(i => askWaiting(s.frame, i))) return;
    return 'ask.retry.extend';
  }
}
function createAskModel(ctx, remote, page = {}, scope = missingSettings) {
  const list = ctx.sessions.list;
  const listeners = new Set(), sessions = new Map(), carriers = new Map(), discoveries = new Map();
  const publish = ctx.uiSession.registerPendingInteraction(() => -1);
  let version = 0, disposed = false, discovered = new Map(), deadlineTimer;
  const allowed = (id, path) => ctx.remoteAccess.source('session', id, path).getSnapshot() === true;
  const can = (id, action) => allowed(id, askPath(action));
  const readable = id => allowed(id, 'session/state') && can(id, 'state');
  const current = s => !!s && !disposed && sessions.get(s.id) === s && readable(s.id);
  const isOfflineState = value => value === 'disconnected' || value === 'connecting';
  let connectionService;
  function resetPendingChecks(s) {
    // 恢复连接时作废断线前未结束的核对，避免挂着的请求挡住新核对。
    s.checkEpoch++;
    for (const op of s.ops.values()) {
      clearTimeout(op.timer);
      op.timer = null;
      op.checking = false;

    }
    if (s.mounted && current(s)) {
      s.checkedBaseline = false;
      refresh(s);
    }
  }
  // 恢复说明自恢复起至少保留 ASK_RECONNECTED_MIN_MS。首帧核对只结束「未核对」状态，不清说明；
  // 首次作答、不答、手动加时或再次断线立即清除，到期由定时器清除并重绘。
  function clearReconnectedNotice(s) {
    clearTimeout(s.reconnectedTimer);
    s.reconnectedTimer = null;
    s.reconnectedUntil = 0;
  }
  function setSessionOffline(s, value) {
    if (s.offline === value) return;
    s.offline = value;
    s.read = null;
    if (value) {
      s.reconnected = false; clearReconnectedNotice(s); s.calibrating?.clear();
      s.sample = undefined; s.checkEpoch++;
      for (const op of s.ops.values()) { clearTimeout(op.timer); op.timer = null; op.checking = false; }
    }
    else {
      s.failed = false;
      s.stale = s.reconnected = true;
      clearReconnectedNotice(s);
      s.reconnectedUntil = Date.now() + ASK_RECONNECTED_MIN_MS;
      s.reconnectedTimer = setTimeout(() => { clearReconnectedNotice(s); if (current(s)) notify(); }, ASK_RECONNECTED_MIN_MS);
      resetPendingChecks(s);
    }
    notify();
  }
  function setConnectionState(value) {
    const offline = isOfflineState(value);
    for (const s of sessions.values()) setSessionOffline(s, offline);
  }
  let connectionFiber = null;
  if (typeof ctx.inject === 'function') {
    connectionFiber = ctx.inject(['connection'], scope => {
      const service = scope.connection;
      if (!service || typeof service.state?.getSnapshot !== 'function') return;
      connectionService = service;
      const update = () => setConnectionState(service.state.getSnapshot());
      update();
      const off = service.state.subscribe(update);
      return () => { off?.(); connectionService = undefined; };
    });
  }
  const resetConnection = () => { if (connectionService) setConnectionState(connectionService.state.getSnapshot()); };
  function syncReminders() {
    clearTimeout(deadlineTimer);
    const deadlines = new Map();
    const visible = list.getSnapshot();
    if (!disposed && visible.phase === 'ready') {
      for (const [id, entry] of discovered) {
        if (discoveries.get(id)?.granted && entry.until > performance.now() && Object.hasOwn(visible.byId, id)
          && can(id, 'state') && can(id, 'discover')) deadlines.set(id, entry.until);
      }
      for (const [id, s] of sessions) {
        if (!s.mounted) continue;
        deadlines.delete(id);
        if (!current(s) || s.stale || !s.frame || !Object.hasOwn(visible.byId, id)) continue;
        for (const item of s.frame.items) if (askWaiting(s.frame, item) && ![...s.ops.values()].some(op => op.accepted && askKey(op) === askKey(item))) {
          deadlines.set(id, Math.min(deadlines.get(id) ?? Infinity, s.frame.received + item.expiresAt - s.frame.serverNow));
        }
      }
    }
    for (const [id, carrier] of carriers) if (!deadlines.has(id)) {
      carriers.delete(id);
      carrier.release();
    }
    let next = Infinity;
    for (const [id, until] of deadlines) {
      next = Math.min(next, until);
      if (carriers.has(id)) continue;
      const entry = { value: new AtsAskInteraction(id) };
      entry.release = publish(entry.value, () => { if (carriers.get(id) === entry) carriers.delete(id); });
      carriers.set(id, entry);
    }
    if (next !== Infinity) deadlineTimer = setTimeout(notify, Math.max(1, Math.min(2147483647, Math.ceil(next - performance.now()))));
  }
  function notify() {
    syncReminders();
    version++;
    for (const listener of listeners) listener();
  }
  function reconcile() {
    const visible = list.getSnapshot();
    for (const [id, entry] of discoveries) if (!discovered.has(id) || !Object.hasOwn(visible.byId, id)) {
      discoveries.delete(id);
      entry.release();
    }
    for (const id of discovered.keys()) {
      if (discoveries.has(id) || !Object.hasOwn(visible.byId, id)) continue;
      const entry = {};
      discoveries.set(id, entry);
      entry.release = ctx.uiSession.whenAccess(id, askPath('discover'), () =>
        ctx.uiSession.whenAccess(id, askPath('state'), () => {
          entry.granted = true;
          syncReminders();
          return () => { entry.granted = false; syncReminders(); };
        }));
    }
    if (visible.phase === 'ready') for (const s of sessions.values()) {
      if (Object.hasOwn(visible.byId, s.id)) s.listed = true;
      else if (s.listed) revoke(s);
    }
    syncReminders();
  }
  function forgetDiscovery() { discovered.clear(); reconcile(); }
  const releaseDiscovery = ctx.remoteAccess.whenAccess(askPath('discover'), () => {
    const stop = askStream(signal => remote.discover({ action: 'discover' }, signal), frame => {
      const now = performance.now();
      discovered = new Map(frame.sessions.map(row => {
        const s = sessions.get(row.sessionId);
        if (s?.mounted && can(s.id, 'discover') && readable(s.id) &&
          (s.frame?.generation !== frame.generation || row.revision > s.frame.revision)) {
          if (s.arrival?.generation !== frame.generation) s.arrival = { generation: frame.generation, blocked: false };
          s.arrival.revision = row.revision;
          if (askOccupied(s) || s.collapsed || page.composing) s.arrival.blocked = true;
        }
        return [row.sessionId, { until: now + row.expiresAt - frame.serverNow }];
      }));
      reconcile();
    }, forgetDiscovery);
    return () => { stop(); forgetDiscovery(); };
  });
  page.edited = () => { for (const s of sessions.values()) if (s.arrival) s.arrival.blocked = true; };
  const releaseList = list.subscribe(reconcile);
  const releaseSettings = scope.subscribe(notify);
  const releaseReset = typeof ctx.on === 'function' ? ctx.on('connection/reset', resetConnection) : undefined;
  const pagehide = () => { for (const s of sessions.values()) if (s.mounted) saveAsk(s); };
  const visibility = () => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    for (const s of sessions.values()) if (s.mounted && (!s.frame || performance.now() - s.frame.received > 15000)) refresh(s);
  };
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('pagehide', pagehide, { capture: true, passive: true });
    document.addEventListener('visibilitychange', visibility, { capture: true, passive: true });
  }
  function revoke(s) {
    sessions.delete(s.id);
    s.close();
    s.removeAccess?.();
    s.drafts.clear();
    s.pendingDrafts = null;
    s.ops.clear();
    s.frame = undefined;
    clearReconnectedNotice(s);
    try { sessionStorage.removeItem(askStorage(s.id)); } catch { /* 存储不可用。 */ }
    notify();
  }
  function session(id) {
    if (sessions.has(id)) return sessions.get(id);
    const saved = askSaved(id);
    const s = { id, mounted: 0, views: new Set(), epoch: 0, drafts: new Map(), pendingDrafts: askSavedDrafts(saved),
      savedPrincipal: typeof saved.principal === 'string' ? saved.principal : undefined,
      principal: typeof saved.principal === 'string' ? saved.principal : undefined, savedGeneration: saved.generation,
      ops: new Map(), seen: new Set(saved.seen),
      automatic: new Set(saved.automatic), lateOpen: new Set(saved.lateOpen || []), open: !!saved.open,
      collapsed: !!saved.collapsed, listed: Object.hasOwn(list.getSnapshot().byId, id), stale: true, checkEpoch: 0,
      offline: false, close() {}, canRetry: action => can(id, action) && can(id, 'receipt') && typeof remote[action] === 'function' };
    for (const op of saved.operations) if (op?.sessionId === id && typeof op.operationId === 'string'
      && askWriteActions.includes(op.action) && Number.isFinite(op.at)) {
      // 旧记录可能只关闭过核对进度，不能据此隐藏尚未看到的结论。
      if (!op.dismissedKey && !op.complete) op.dismissed = false;
      s.ops.set(op.operationId, { ...op });
    }
    sessions.set(id, s);
    s.removeAccess = ctx.uiSession.whenAccess(id, 'session/state', () =>
      ctx.uiSession.whenAccess(id, askPath('state'), () => () => { if (!disposed && sessions.get(id) === s) revoke(s); }));
    return s;
  }
  function fail(s, independentRead = false) {

    // 独立取时失败不使仍在提供快照的同代订阅失效。断流则必须重新授权、校时。
    if (independentRead && s.followGeneration === s.frame?.generation && s.sample && askInterval(s.sample).earliest !== null) return;
    for (const [batchId, point] of s.calibrating || []) {
      const item = s.frame?.items.find(i => i.batchId === batchId && askWaiting(s.frame, i));
      if (!item || point.generation !== s.frame.generation) continue;
      const operationId = crypto.randomUUID();
      s.ops.set(operationId, { action: 'autoExtend', sessionId: s.id, generation: point.generation,
        operationId, batchId, question: item.question, at: point.wall, local: true, complete: true, note: 'ask.notSent.extend' });
    }
    s.stale = s.failed = true;
    s.sample = s.followGeneration = undefined;
    s.calibrating?.clear();
    notify();
  }
  function apply(s, frame, sample) {
    if (!current(s) || frame?.sessionId !== s.id || typeof frame.principal !== 'string' || !frame.principal || !Array.isArray(frame.items) || !Number.isFinite(frame.serverNow)
      || !Number.isFinite(frame.revision) || !frame.generation) return false;
    if (s.retired?.has(frame.generation)) return true;
    if (sample && s.frame && s.frame.generation !== frame.generation && sample.start < s.frame.received) return true;
    if (s.frame?.generation === frame.generation) {
      if (frame.revision < s.frame.revision || (frame.revision === s.frame.revision && frame.serverNow < s.frame.serverNow)) {
        // 同代旧快照不能覆盖题目，但它的往返仍可用于校时。
        if (sample && askInterval(s.sample).earliest === null) {
          s.sample = { ...sample, serverNow: frame.serverNow };
          finishCalibration(s);
        }
        return true;
      }
    } else if (s.frame) {
      (s.retired ??= new Set()).add(s.frame.generation);
      s.automatic.clear(); s.seen.clear(); s.lateOpen.clear();
      s.sample = s.followGeneration = undefined;
      for (const op of s.ops.values()) { delete op.item; delete op.question; delete op.targets; delete op.submitted; }
    }
    if (sample) s.sample = { ...sample, serverNow: frame.serverNow };
    const prior = s.frame?.generation === frame.generation && s.principal === frame.principal ? s.frame.items : [];
    if (s.principal !== frame.principal) {
      for (const op of s.ops.values()) clearTimeout(op.timer);
      s.ops.clear(); s.drafts.clear(); s.pendingDrafts = null;
      s.open = s.collapsed = s.baseline = false; s.editing = s.announcement = null; s.automatic.clear(); s.seen.clear(); s.lateOpen.clear();
    } else if (!s.frame && s.savedGeneration && s.savedGeneration !== frame.generation) {
      s.automatic.clear(); s.seen.clear(); s.lateOpen.clear();
    }
    // 旧代已无法查询，但原写请求的迟到回执仍可确认旧操作。
    for (const op of s.ops.values()) if (!op.complete && op.generation !== frame.generation) {
      clearTimeout(op.timer); op.timer = null;
      if (op.accepted && op.outcome !== 'unknown') op.dismissed = false;
      op.outcome = 'unknown';
    }
    const latest = new Map(prior.map(item => [item.batchId, item]));
    const items = frame.items.map(item => {
      const known = latest.get(item.batchId);
      return { ...item, generation: frame.generation, sessionId: s.id, ...(known && known.revision > item.revision && {
        expiresAt: known.expiresAt, revision: known.revision, autoExtended: known.autoExtended
      }) };
    });
    // 上批确认行消失后不沿用空面板的展开状态。刷新首帧仍应恢复同批的选择。
    const wasOpen = s.open;
    if (s.baseline && !askHasContent(s)) s.open = false;
    s.frame = { ...frame, items, received: performance.now() };
    s.failed = s.stale = false;
    // 首帧结束「恢复后未核对」状态，加时恢复可用；恢复说明另按 ASK_RECONNECTED_MIN_MS 保留。
    s.reconnected = false;
    // 旧版草稿没有单独保存服务代，优先沿用同题操作的原代。
    const pendingDrafts = s.pendingDrafts;
    s.pendingDrafts = null;
    if (pendingDrafts && frame.principal === s.savedPrincipal) {
      for (const [key, draft] of pendingDrafts) {
        const [batchId, questionId, generation] = JSON.parse(key);
        const original = [...s.ops.values()].find(op => op.batchId === batchId && op.questionId === questionId);
        const identity = askKey({ batchId, questionId, generation: generation ?? original?.generation ?? s.savedGeneration ?? frame.generation });
        if (!s.drafts.has(identity)) s.drafts.set(identity, draft);
      }
    }
    s.savedPrincipal = undefined;
    s.principal = frame.principal;
    const fresh = items.filter(item => askWaiting(s.frame, item) && !s.seen.has(item.batchId));
    const arrival = s.arrival?.generation === frame.generation ? s.arrival : null;
    const view = askViewing(s);
    if (fresh.length) {
      for (const item of fresh) s.seen.add(item.batchId);
      // 首次进入已有问题的会话是恢复，不是收到新题。
      if (s.baseline && view) {
        if (!s.collapsed && !arrival?.blocked && !page.composing && !askOccupied(s)) s.open = true;
        s.announcement = { view, n: fresh.length, seq: (s.announcement?.seq || 0) + 1 };
      } else if (!items.some(i => prior.some(old => old.batchId === i.batchId)) && items.every(i => fresh.includes(i))) {
        s.open = false;
      }
    }
    s.baseline = true;
    if (!arrival || frame.revision >= arrival.revision) s.arrival = null;
    if (s.editing && !items.some(item => s.editing === askKey(item))) s.editing = null;
    for (const item of items) if (item.phase === 'expired' && s.editing === askKey(item)) s.lateOpen.add(item.batchId);
    if (prior.some(i => i.phase !== 'expired') && items.length && items.every(i => i.phase === 'expired' && !s.lateOpen.has(i.batchId))) s.open = false;
    if (items.length && !prior.length && items.every(i => i.phase === 'expired' && !s.lateOpen.has(i.batchId))) s.open = false;
    if (!askHasContent(s)) s.open = false;
    if (wasOpen && !s.open) releaseAskFocus(s, true);
    finishCalibration(s);
    saveAsk(s);
    if (!s.checkedBaseline) { s.checkedBaseline = true; for (const op of s.ops.values()) check(s, op); }
    notify();
    return true;
  }
  async function refresh(s) {
    if (!current(s) || !s.mounted || s.offline) return;
    const start = performance.now(), wall = Date.now();
    if (s.read && start - s.read.start < 5000) { s.refreshAgain = true; return; }
    const token = s.read = { start };
    try {
      const result = await remote.state({ action: 'state', sessionId: s.id });
      if (s.read !== token || !current(s)) return;
      const accepted = result?.ok && apply(s, result.value, { start, wall, end: performance.now() });
      if (s.read !== token) return;
      s.read = null;

      if (s.refreshAgain) { s.refreshAgain = false; queueMicrotask(() => refresh(s)); }
      if (!accepted) fail(s, true);
      return;
    } catch { /* 保留上次读取的题目，不允许凭缓存提交。 */ }
    if (current(s) && s.read === token) { s.read = null; fail(s, true); }
  }
  function mount(id, follow, receipt, view) {
    if (!id || disposed || !readable(id)) return;
    const s = session(id);
    // 首次挂载读一次连接状态；之后靠订阅更新。
    if (connectionService?.state?.getSnapshot) setSessionOffline(s, isOfflineState(connectionService.state.getSnapshot()));
    s.views.add(view);
    if (!s.mounted++) {
      s.baseline = false;
      s.stale = true;
      s.check = receipt;
      s.announcement = null;
      const stop = follow ? askStream(signal => remote.follow({ action: 'follow', sessionId: id }, signal), (frame, baseline) => {
        if (!can(id, 'follow') || !current(s) || s.offline) return;
        if (!apply(s, frame, baseline)) { fail(s); return; }
        if (frame.generation !== s.frame?.generation) return;
        s.followGeneration = frame.generation;
        if (!s.read && (!s.sample || s.sample.serverNow < frame.serverNow - 30000)) refresh(s);
      }, () => { if (current(s)) { s.read = null; fail(s); } }) : () => {};
      refresh(s);
      const interval = setInterval(() => {
        if (!current(s)) return;
        if (s.read && performance.now() - s.read.start >= 5000) { s.read = null; fail(s, true); }
        if (!s.read && (s.failed || !follow || (s.frame?.items.length && (!s.sample || performance.now() - s.sample.end > 15000)))) refresh(s);
        for (const op of s.ops.values()) {
          if (op.complete && op.outcome === 'returned' && !op.focused && (!op.until || op.until <= Date.now())
            && !s.frame?.items.some(i => askKey(op) === askKey(i))) s.ops.delete(op.operationId);
          else check(s, op);
        }
      }, follow ? 1500 : 2000);
      s.close = () => {
        // 视图卸载时持焦行随之卸载，浏览器不派发 blur；复位标志，重新挂载后照常自动消失。
        releaseAskFocus(s);
        stop(); clearInterval(interval); s.epoch++; s.read = null; s.mounted = 0; s.sample = s.followGeneration = undefined;
        s.views.clear(); s.calibrating?.clear(); s.editing = null; s.arrival = null; s.announcement = null;
        for (const op of s.ops.values()) { clearTimeout(op.timer); op.checking = false; }
      };
      if (s.frame) for (const op of s.ops.values()) check(s, op);
      notify();
    }
    return () => {
      if (s.views.delete(view) && !--s.mounted) { s.close(); notify(); }
    };
  }

  function receive(s, op, result) {
    if (!current(s) || s.ops.get(op.operationId) !== op || op.complete || !can(s.id, 'receipt')) return false;
    const r = result?.ok && result.value;
    if (!r || ['action','sessionId','generation','operationId','batchId','questionId'].some(k => r[k] !== op[k])
      || !['accepted','rejected','empty'].includes(r.status)) return false;
    const extension = askIsExtension(op);
    if (!extension && (r.status === 'empty' || (op.accepted && r.status !== 'accepted'))) return false;
    if (extension && r.status === 'accepted' && (!Array.isArray(r.results) || !r.results.length)) return false;
    if (extension && op.results?.some(row => row.status === 'extended') && r.status !== 'accepted') return false;
    if (!extension && r.status === 'accepted' && r.outcome !== undefined
      && !['pending', 'unknown', 'returned', 'failed'].includes(r.outcome)) return false;
    if (r.results !== undefined && (!Array.isArray(r.results) || r.results.some(row => !row?.batchId
      || !['extended','rejected','uncertain','excluded','unknown'].includes(row.status)
      || (row.status === 'extended' && (!Number.isFinite(row.expiresAt) || !Number.isFinite(row.revision)))
      || (op.action === 'autoExtend' && row.batchId !== op.batchId)))) return false;
    clearTimeout(op.timer); op.timer = null;
    if (typeof r.question === 'string' && (!s.frame || s.frame.generation === op.generation)) op.question = r.question;
    const previous = op.outcome;
    if (!extension && r.status === 'accepted' && previous === 'unknown' && op.accepted && r.outcome === 'pending') return false;
    op.evidence = (op.evidence ?? 0) + 1;
    if (op.dismissed && !op.accepted && !extension) op.dismissed = false;
    if (extension) {
      const prior = new Map(op.results?.map(row => [row.batchId, row]));
      for (const row of r.results || []) {
        const old = prior.get(row.batchId);
        if (old && old.status !== 'unknown') continue;
        if (row.status !== 'unknown') {
          op.dismissedBatches = op.dismissedBatches?.filter(id => id !== row.batchId);
          if (['rejected','uncertain'].includes(row.status)) op.dismissed = false;
        }
        prior.set(row.batchId, row);
      }
      if (r.status === 'accepted') for (const id of op.batchIds ?? []) {
        if (!prior.has(id)) prior.set(id, { batchId: id, status: 'unknown' });
      }
      op.results = [...prior.values()];
      op.complete = !op.results.some(row => row.status === 'unknown');
      if (s.frame?.generation === op.generation) {
        for (const row of op.results) if (row.status === 'extended') {
          for (const item of s.frame.items) if (item.batchId === row.batchId && item.revision < row.revision) {
            item.expiresAt = row.expiresAt;
            item.revision = row.revision;
          }
        }
      }
      if (r.status === 'empty') { op.dismissed = false; op.note = op.action === 'autoExtend' ? 'ask.extendRejected' : 'ask.extendNoWaiting'; }
      else if (r.status === 'rejected' && !op.results.some(row => row.status === 'rejected' || row.status === 'uncertain')) { op.dismissed = false; op.note = 'ask.extendRejected'; }
      else if (op.complete && !op.results.some(row => row.status === 'rejected' || row.status === 'uncertain')) s.ops.delete(op.operationId);
    } else if (r.status === 'rejected') {
      op.complete = true;
      op.note = r.undelivered || r.reasonKey === 'gone' ? (op.action === 'answer' ? 'ask.lostAnswer' : 'ask.lostIgnore')
        : op.action === 'answer' ? 'ask.answerRejected' : 'ask.ignoreRejected';
      if (Object.hasOwn(ASK_ANSWER_REJECTION_KEYS, r.reasonKey)) op.reason = ASK_ANSWER_REJECTION_KEYS[r.reasonKey];
    } else {
      if (!op.accepted || (previous === 'unknown' && r.outcome === 'returned')) {
        op.until = Date.now() + 3500; op.dismissed = false;
      }
      op.accepted = true;
      op.late = r.late === true || op.late;
      op.outcome = r.outcome ?? 'unknown';
      if (op.outcome === 'unknown' && previous !== 'unknown') op.dismissed = false;
      if (r.outcome === 'failed') {
        op.note = r.cancelled === true && !r.late ? 'ask.cancelled'
          : op.action === 'answer' ? 'ask.lostAnswer' : 'ask.lostIgnore';
        op.complete = true;
        op.dismissed = false;
      } else if (r.outcome === 'returned') {
        op.complete = true;
        // 回执只确认操作时的版本。之后编辑的内容仍是未提交草稿。
        if (askSameDraft(s.drafts.get(askKey(op)), op.actionDraft)) s.drafts.delete(askKey(op));
        for (const other of s.ops.values()) if (askKey(other) === askKey(op)) delete other.actionDraft;
      }
    }
    saveAsk(s);
    notify();
    if (s.frame?.generation === op.generation && (op.complete || !op.refreshed)) { op.refreshed = true; refresh(s); }
    return true;
  }

  async function check(s, op) {
    if (s.offline || s.reconnected || !s.frame || op.generation !== s.frame.generation || op.complete || op.checking || !current(s) || !s.mounted || !s.check || !can(s.id, 'receipt')
      || (op.timer && Date.now() - op.at < 2000)) return;
    const epoch = s.epoch, checkEpoch = s.checkEpoch, evidence = op.evidence;
    op.checking = true;
    const { action, sessionId, generation, operationId, batchId, questionId } = op;
    try {
      const result = await remote.receipt({ action: 'receipt', operation: action, sessionId, generation, operationId,
        ...(batchId !== undefined && { batchId }), ...(questionId !== undefined && { questionId }) });
      if (epoch !== s.epoch || checkEpoch !== s.checkEpoch || !current(s) || s.ops.get(op.operationId) !== op || op.complete) return;
      if (op.evidence !== evidence) return;
      if (receive(s, op, result)) return;
      if (op.accepted && op.outcome !== 'unknown') {
        op.outcome = 'unknown'; op.dismissed = false; saveAsk(s); notify();
      }
    } catch {
      if (epoch === s.epoch && checkEpoch === s.checkEpoch && op.evidence === evidence && op.accepted && !op.complete && current(s)
        && op.outcome !== 'unknown' && s.ops.get(op.operationId) === op) {
        op.outcome = 'unknown'; op.dismissed = false; saveAsk(s); notify();
      }
    }
    finally {
      if (epoch === s.epoch && checkEpoch === s.checkEpoch) op.checking = false;
    }
  }
  // 校时滞后时仍按第一次聚焦的时间和修订计算，不把取时完成当成另一次聚焦。
  function calibratedAuto(s, item) {
    const { generation, revision, configRevision } = s.frame;
    s.calibrating ??= new Map();
    if (s.calibrating.has(item.batchId)) return;
    s.calibrating.set(item.batchId, { now: performance.now(), wall: Date.now(), generation, revision, configRevision });
    if (!s.read) refresh(s);
  }
  function finishCalibration(s) {
    for (const [key, point] of s.calibrating || []) {
      const target = s.frame.items.find(i => i.batchId === key && askWaiting(s.frame, i));
      if (target && askInterval(s.sample).earliest === null && point.generation === s.frame.generation) continue;
      s.calibrating.delete(key);
      if (target && point.generation === s.frame.generation) issue(s, 'autoExtend', target, undefined, point);
    }
  }
  function issue(s, action, item, answer, point) {
    if (!current(s) || !s.mounted || !s.frame || s.stale || s.offline || !s.check || !can(s.id, 'receipt') || !can(s.id, action)) return;
    const frame = s.frame;
    if (item && (!frame.items.includes(item) || item.phase === 'settling')) return;
    const auto = action === 'autoExtend', manual = action === 'extend';
    if (auto && (!can(s.id, 'answer') || !askWaiting(frame, item) || item.autoExtended || s.automatic.has(item.batchId))) return;
    if (manual && (askManualPending(s) || !frame.items.some(i => askWaiting(frame, i)))) return;
    if (!manual && !auto && [...s.ops.values()].some(op => (!op.complete || op.accepted) && askKey(op) === askKey(item))) return;
    const request = { action, sessionId: s.id, generation: frame.generation, operationId: crypto.randomUUID(),
      ...(!manual && { batchId: item.batchId }), ...(!manual && !auto && { questionId: item.questionId }) };
    const op = { ...request, item, startSeq: item?.startSeq, at: Date.now(), question: item?.question };
    if (manual || auto) {
      const bounds = askInterval(s.sample, point?.now, point?.wall);
      if (auto && !point && bounds.earliest === null) return calibratedAuto(s, item);
      Object.assign(request, { revision: point?.revision ?? frame.revision,
        configRevision: point?.configRevision ?? frame.configRevision }, bounds);
      if (point) op.at = point.wall;
      op.targets = frame.items.filter(i => askWaiting(frame, i) && (manual || i.batchId === item.batchId));
      if (auto) s.automatic.add(item.batchId);
      else {
        op.batchIds = [...new Set(op.targets.map(i => i.batchId))];
        op.latest = request.latest;
      }
    } else if (answer) {
      Object.assign(request, answer);
      // 回执只核实这次提交。草稿可继续修改，不能据此推断当时选择了什么。
      op.submitted = Object.freeze({ selected: Object.freeze(answer.selected.map(number => {
        const option = item.options[number - 1];
        return Object.freeze({ number, label: option?.label, description: option?.description });
      })), custom: answer.custom });
    }
    if (!manual && !auto) op.actionDraft = s.drafts.get(askKey(item));
    s.ops.set(op.operationId, op);
    // 用户已作答、不答或手动加时，不再需要恢复说明；自动加时由作答触发，不算用户的操作。
    if (!auto) clearReconnectedNotice(s);
    function notSent() {
      op.local = op.complete = true;
      op.note = 'ask.notSent.' + (auto ? 'extend' : action);
      saveAsk(s);
      notify();
    }
    if ((auto || manual) && request.earliest === null) {
      if (auto) s.automatic.delete(item.batchId);
      notSent();
      refresh(s);
      return;
    }
    if (!saveAsk(s) || typeof remote[action] !== 'function') return notSent();
    notify();
    function verify() { clearTimeout(op.timer); op.timer = null; check(s, op); }
    let response;
    try { response = remote[action](request); } catch { verify(); return; }
    op.timer = setTimeout(verify, 2000);
    Promise.resolve(response).then(result => {
      if (!receive(s, op, result)) verify();
    }, verify);
  }
  const actions = {
    draftOf(item) { return sessions.get(item.sessionId)?.drafts.get(askKey(item)); },
    noteDraft(item, changes) {
      const s = sessions.get(item.sessionId);
      if (s && current(s) && s.frame?.items.includes(item)) {
        s.drafts.set(askKey(item), { ...actions.draftOf(item), ...changes });
        const failed = !!s.storageFailed;
        saveAsk(s);
        if (failed !== s.storageFailed) notify();
      }
    },
    answer(item, selected, custom, done) {
      try { issue(sessions.get(item.sessionId), 'answer', item, { selected: selected.map(i => i + 1).sort((a,b) => a-b),
        ...(custom !== undefined && { custom }) }); } finally { done(); }
    },
    ignore(item, done) { try { issue(sessions.get(item.sessionId), 'ignore', item); } finally { done(); } },
    extend(s) { issue(s, 'extend'); },
    autoExtend(s, item) { issue(s, 'autoExtend', item); },
    toggle(s) {
      s.open = !s.open;
      s.collapsed = !s.open;
      if (!s.open) { s.editing = null; releaseAskFocus(s); if (s.arrival) s.arrival.blocked = true; }
      if (s.open) {
        for (const item of s.frame?.items || []) if (item.phase === 'expired') s.lateOpen.add(item.batchId);
        refresh(s);
      }
      saveAsk(s); notify();
    },
    deleteDraft(s, key, draft) {
      if (!current(s) || !s.mounted || s.stale || s.offline || s.drafts.get(key) !== draft
        || !askDetachedDrafts(s).some(([id]) => id === key)) return;
      s.drafts.delete(key);
      if (!askHasContent(s)) s.open = false;
      saveAsk(s); notify();
    },
    dismiss(s, op, batchId, expectedKey) {
      if (!current(s) || s.ops.get(op.operationId) !== op || !can(s.id, 'receipt')) return false;
      const row = askFeedback(s, op, key => key).find(row => row.dismiss && row.batchId === (batchId ?? op.batchId));
      if (!row || (expectedKey && expectedKey !== row.key)) return false;
      op.focused = false;
      op.dismissedKey = row.key;
      if (op.results?.length && batchId !== undefined) {
        (op.dismissedBatches ??= []).push(batchId);
        if (op.results.some(row => ['rejected','uncertain','unknown'].includes(row.status) && !op.dismissedBatches.includes(row.batchId))) {
          saveAsk(s); notify(); return;
        }
      }
      op.dismissed = true;
      if (op.complete && !op.accepted && !op.actionDraft) s.ops.delete(op.operationId);
      if (!askHasContent(s)) s.open = false;
      saveAsk(s); notify();
    }
  };
  return {
    actions, mount, ctx, sessions, carriers, scope, page,
    suppress(id) { const s = sessions.get(id); if (s?.arrival) s.arrival.blocked = true; },
    store: { getSnapshot: () => version, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } },
    dispose(unload = true) {
      disposed = true;
      delete page.edited;
      releaseSettings(); releaseList(); releaseDiscovery(); releaseReset?.();
      connectionFiber?.dispose?.();
      connectionFiber = null;
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('pagehide', pagehide, { capture: true });
        document.removeEventListener('visibilitychange', visibility, { capture: true });
      }
      for (const s of sessions.values()) {
        if (unload) { try { sessionStorage.removeItem(askStorage(s.id)); } catch { /* 存储不可用。 */ } }
        s.drafts.clear(); s.pendingDrafts = null; s.savedPrincipal = undefined;
        s.close(); s.removeAccess(); clearReconnectedNotice(s);
      }
      if (unload) askDropAllDrafts();
      sessions.clear(); listeners.clear(); syncReminders();
    }
  };
}

var ASK_CSS = ""
  // 嵌入会话的最大宽度含百分比，须在扣除两侧留白后的内容区内计算。
  + '.ats-ask-dock{box-sizing:border-box;width:100%;min-width:0;flex-shrink:0;padding:0 var(--dsh-composer-side-clearance,16px)}'
  + '.ats-ask-panel{position:relative;margin:0 auto;width:100%;'
  + 'max-width:var(--dsh-composer-card-max-width,712px);max-height:clamp(108px,45dvh,560px);overflow-y:auto;'
  + 'box-sizing:border-box;padding:6px 12px;flex-shrink:0;display:flex;flex-direction:column;'
  + "border:.5px solid var(--dsw-alias-border-l4);border-radius:12px;"
  + "background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);"
  + "font-size:13px;line-height:1.5}"
  // 正文与标题、提示各占一行。高度不足时外层也可滚动，不以浮层覆盖选项。
  + '.ats-ask-headrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none;margin-bottom:2px}'
  + '.ats-ask-body{position:relative;overflow-y:auto;min-height:min(100px,24dvh);padding:3px;scroll-padding:4px;scrollbar-gutter:stable}'
  + '.ats-ask-body[hidden]{display:none}'
  + '.ats-ask-body:empty{min-height:0;padding:0}'
  + '.ats-ask-panel button{max-width:100%;overflow-wrap:anywhere}'
  + ".ats-ask-title{display:inline-flex;align-items:center;gap:3px;font-size:12px;"
  + "color:var(--dsw-alias-label-secondary);background:none;border:none;cursor:pointer;"
  + "font-weight:600;padding:0;min-height:24px;box-sizing:border-box}"
  // 折叠提示（ASK-PANEL-READABILITY-022 N5）：标题本身是开合按钮，但此前没有
  // 任何可见的可点击线索。用 ::before 画 8×5 的三角，展开朝下、收起朝右；
  // 不改 DOM、文本或无障碍名称，减少动态效果时不做过渡。
  + ".ats-ask-title::before{content:'';flex:none;width:0;height:0;"
  + "border-left:4px solid transparent;border-right:4px solid transparent;"
  + "border-top:5px solid currentColor;transform:none}"
  + ".ats-ask-title[aria-expanded='false']::before{transform:rotate(-90deg)}"
  + ".ats-ask-summary{font-size:12px;color:var(--dsw-alias-label-secondary)}"
  + ".ats-ask-summary[data-late='true']{color:var(--dsw-alias-state-warn-primary)}"
  + ".ats-ask-empty{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px}"
  + ".ats-ask-extend{position:relative;background:none;border:.5px solid "
  + "var(--dsw-alias-border-l4);border-radius:8px;cursor:pointer;"
  + "color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;"
  + "padding:2px 20px;min-height:24px;box-sizing:border-box}"
  + ".ats-ask-q{padding:2px 0}"
  // 题间分隔（ASK-PANEL-READABILITY-022）：相邻两题之间一条分隔线——「还有题」
  // 由标题摘要计数、题间分隔与 aria-setsize 三者承载，不加可见题位行。
  + ".ats-ask-q + .ats-ask-q{border-top:.5px solid var(--dsw-alias-border-l4);margin-top:2px;padding-top:4px}"
  + ".ats-ask-text{margin:0 0 4px}"
  // 题型语境行（需求 5.7.7「单选／多选」）：紧跟题干、排在选项组之前，12px
  // 次要文字色；与题干间距 2px、与选项组间距 4px（0.2.1 同款）。
  + ".ats-ask-selecthint{margin:-2px 0 4px;font-size:12px;"
  + "color:var(--dsw-alias-label-secondary)}"
  + ".ats-ask-opts{position:relative;display:flex;flex-direction:column;gap:4px;margin-bottom:4px}"
  + ".ats-ask-opt{display:flex;align-items:flex-start;gap:8px;text-align:left;"
  + "border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;background:none;"
  + "color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;font-size:13px;"
  + "padding:6px 8px;min-height:24px;box-sizing:border-box}"
  + ".ats-ask-opt:not([data-selected='true']):hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}"
  + ".ats-ask-opt[data-selected='true'],.ats-ask-custom[data-selected='true']{"
  + "background:color-mix(in srgb,var(--dsw-alias-brand-primary) 21%,var(--dsw-alias-bg-layer-3));"
  + "border-color:var(--dsw-alias-brand-primary)}"
  + ".ats-ask-opt:focus-visible,.ats-ask-optctl:focus-visible,"
  + ".ats-ask-custom .ats-ask-input:focus-visible,"
  + ".ats-ask-submit:focus-visible,.ats-ask-skip:focus-visible,"
  + ".ats-ask-extend:focus-visible,.ats-ask-title:focus-visible,"
  + ".ats-ask-dismiss:focus-visible"
  + "{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}"
  + ".ats-ask-mark{flex:none;width:14px;height:14px;margin-top:2px;box-sizing:border-box;"
  + "border:1.5px solid var(--dsw-alias-label-secondary);border-radius:50%}"
  + ".ats-ask-opt[data-multi='true'] .ats-ask-mark,"
  + ".ats-ask-custom[data-multi='true'] .ats-ask-mark{border-radius:4px}"
  + ".ats-ask-opt[data-selected='true'] .ats-ask-mark,"
  + ".ats-ask-custom[data-selected='true'] .ats-ask-mark"
  + "{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-brand-primary);"
  + "box-shadow:inset 0 0 0 2.5px var(--dsw-alias-bg-layer-3)}"
  + ".ats-ask-optbody{display:flex;flex-direction:column;gap:2px;min-width:0}"
  + ".ats-ask-optlabel{color:var(--dsw-alias-label-primary)}"
  + ".ats-ask-optdesc{color:var(--dsw-alias-label-secondary);font-size:12px}"
  + ".ats-ask-custom{display:flex;flex-direction:column;align-items:stretch;gap:6px;"
  + "border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;background:none;"
  + "padding:6px 8px}"
  + ".ats-ask-optctl{display:flex;align-items:flex-start;gap:8px;background:none;"
  + "border:none;cursor:pointer;font:inherit;font-size:13px;padding:0;"
  + "min-height:24px;box-sizing:border-box;color:var(--dsw-alias-label-primary)}"
  // VIS-HOVER-01：自定义作答开关的悬停可辨识（文字色加深；无背景壳可亮）。
  + ".ats-ask-optctl:hover{color:var(--dsw-alias-state-business-primary)}"
  // 上下布局（需求 §4.2.2）：第一行选择控件与标题，输入框独占该项可用内容
  // 宽度；多行编辑——初始可见至少三行（VIS-INPUT-01 两档字号下均成立：
  // 6em − padding 12 − 边框 1 ≥ 3 × 1.5 × 字号——13px 档 78−13=65 ≥ 58.5、
  // 16px 档 96−13=83 ≥ 72），长文本自动换行（pre-wrap），超出可见高度纵向滚动，可拖拽扩高。
  + ".ats-ask-custom .ats-ask-input{flex:none;width:100%;min-height:6em;"
  + "resize:vertical;overflow-y:auto;white-space:pre-wrap;word-break:break-word;"
  + "line-height:1.5;margin-bottom:0}"
  // 就近原因行两档（ASK-PANEL-READABILITY-022，设计 §4.1）：首看是中性引导色
  //（「请选择…」在用户什么都没做时不该像出错）；只有指针按过禁用的提交按钮
  //（attempted）且答案仍无效才转 data-tone='error' 的错误色。
  + ".ats-ask-reason{color:var(--dsw-alias-label-secondary);font-size:12px;margin:4px 0 0}"
  + ".ats-ask-reason[data-tone='error']{color:var(--dsw-alias-state-error-primary)}"
  // 等待和已阅但仍未确认的操作都不能重复执行。
  + ".ats-ask-note{margin:4px 0;font-size:12px}"
  + ".ats-ask-note[data-tone='neutral']{color:var(--dsw-alias-label-secondary)}"
  + ".ats-ask-submit[data-locked='stopped'],.ats-ask-skip[data-locked='stopped'],"
  + ".ats-ask-submit[data-locked='offline'],.ats-ask-skip[data-locked='offline']"
  + "{opacity:.5;cursor:not-allowed}"
  // 在途等待阶段的锁（两个按钮）与加时按钮的两种锁同款外观（ASK-FEEDBACK-ACCESS-01）：
  // 只改不透明度与光标，不改尺寸；静默阶段不带标注，外观不变。
  + ".ats-ask-submit[data-locked='waiting'],.ats-ask-skip[data-locked='waiting'],"
  + ".ats-ask-extend[data-locked]{opacity:.5;cursor:not-allowed}"
  + ".ats-ask-input{width:100%;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l4);"
  + "border-radius:8px;background:var(--dsw-alias-bg-layer-3);font:inherit;"
  // VIS-INPUT-01 两档机制（默认安全档）：基础档 16px——iOS Safari 对 <16px
  // 的聚焦输入自动放大页面；字号到 16px 即不触发（不得用禁用缩放替代这条）。
  // 仅「细指针且可悬停」的环境降 13px（与题干/选项标题同级）——媒体查询只
  // 保证指针与悬停组合、不保证设备形态，粗指针与不可判环境一律落基础档；
  // 媒体块必须置于本基础规则之后（层叠生效前提，T24 另有位置断言）。
  + "font-size:16px;padding:6px 8px;color:var(--dsw-alias-label-primary);margin-bottom:6px}"
  + "@media (pointer:fine) and (hover:hover){.ats-ask-input{font-size:13px}}"
  + '.ats-ask-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}'
  + '.ats-ask-panel{overflow-wrap:anywhere;min-width:0}'
  + '.ats-ask-text,.ats-ask-optlabel,.ats-ask-optdesc{white-space:pre-wrap}'
  + '.ats-ask-left{flex-wrap:wrap;min-width:0}'
  + '.ats-ask-row>.ats-ask-left{flex:1 0 auto;max-width:100%;justify-content:flex-end}'
  + '.ats-ask-row>.ats-ask-submit,.ats-ask-row>.ats-ask-skip{flex:0 1 auto;min-width:0}'
  + ".ats-ask-submit{position:relative;border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;"
  + "background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-layer-3);"
  // VIS-ACTION-TIER-01：44px 操作档（提交）——与「不答」同排同高；主次差
  // 异只走底色与描边。
  + "cursor:pointer;font:inherit;font-size:13px;padding:4px 20px;"
  + "min-height:44px;box-sizing:border-box}"
  // 禁用态可辨认（ASK-FEEDBACK-ACCESS-01）：未选答案等原生禁用情形下，提交不再
  // 保持实心主按钮外观——改为页面底色、常规描边与第三级文字色（设置页禁用输入
  // 同色）；「不答」「增加等待时间」原生禁用时同样降为第三级文字色。只改底色／
  // 文字色／描边／光标，不改尺寸与位置；上方 :focus-visible 规则不受影响。
  + ".ats-ask-submit:disabled{background:var(--dsw-alias-bg-layer-3);"
  + "color:var(--dsw-alias-label-tertiary);border-color:var(--dsw-alias-border-l4);"
  + "cursor:not-allowed}"
  + ".ats-ask-skip:disabled,.ats-ask-extend:disabled{color:var(--dsw-alias-label-tertiary);"
  + "border-color:var(--dsw-alias-border-l4);cursor:not-allowed}"
  // VIS-ACTION-TIER-01：44px 操作档（不答）——与提交同排同高，不以缩小提交
  // 点击区换取外观一致（同档抬升）；差异只走底色与描边。
  + ".ats-ask-skip{position:relative;border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;"
  + "background:none;color:var(--dsw-alias-label-secondary);cursor:pointer;"
  + "font:inherit;font-size:13px;padding:4px 20px;min-height:44px;box-sizing:border-box}"
  // 等待反馈（ASK-ACTION-FEEDBACK-01 设计 §3.8）：三个按钮相对定位，等待图标绝对
  // 定位在按钮的起始内边距（20 px）里——10 px 环、距内缘 5 px、垂直居中，不占流内
  // 宽度；标签外面包一层不换行的文字节点。静默、等待、提示三个阶段之间按钮的
  // 宽度、高度、内边距与标签位置都不变。图标用当前文字色；旋转只在用户没有要求
  // 减少动态效果时运行。左右内边距同时加大，环与标签保留≥4px 间隙（N4）。
  + ".ats-ask-label{white-space:nowrap}"
  + ".ats-ask-wait{position:absolute;left:5px;top:50%;width:10px;height:10px;"
  + "margin-top:-5px;box-sizing:border-box;border:1.5px solid currentColor;"
  + "border-right-color:transparent;border-radius:50%}"
  + "@media (prefers-reduced-motion:no-preference){.ats-ask-wait{"
  + "animation:ats-ask-wait-spin .8s linear infinite}"
  + ".ats-ask-title::before{transition:transform .12s ease}}"
  + "@keyframes ats-ask-wait-spin{to{transform:rotate(360deg)}}"
  + ".ats-ask-left{margin-left:auto;color:var(--dsw-alias-label-secondary);font-size:12px;"
  + "display:inline-flex;align-items:center;gap:8px}"
  + ".ats-ask-expired{color:var(--dsw-alias-state-warn-primary);font-size:12px}"
  // N1（ASK-CONTRAST-01）：浅色主题下宿主 warn 文本色 #f59e0b 落在白/浅底上
  // 仅 2.15:1（可补答摘要与「上次确认的截止时间」都受影响）。浅色下与黑混合
  // 40%（对白底约 5:1，对浅层底约 4.9:1）；深色主题下宿主 warn 文本本身已达
  // 6.49:1，保持原色。
  + "body:not([data-ds-dark-theme]) .ats-ask-summary[data-late='true'],"
  + "body:not([data-ds-dark-theme]) .ats-ask-expired{"
  + "color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 60%,black)}"
  // 可补答标记（需求 5.7.7）：文字徽标＋说明行——区分不靠唯一颜色（文字自足）。
  + ".ats-ask-late{border:.5px solid var(--dsw-alias-border-l4);border-radius:6px;"
  + "padding:1px 6px;font-size:12px;color:var(--dsw-alias-label-secondary)}"
  // 提问记录状态名（需求 5.7.8）：与「可补答」并列的次要文字，不抢说明行。
  + ".ats-ask-transcript{color:var(--dsw-alias-label-secondary);font-size:12px}"
  + ".ats-ask-latenote{color:var(--dsw-alias-label-secondary);font-size:12px}"
  + ".ats-ask-failed{color:var(--dsw-alias-state-error-primary);font-size:12px;margin:4px 0}"
  // 12 px 错误文字在深色主题的对比度（ASK-FEEDBACK-ACCESS-01）：宿主错误色在深色主题
  // 下是 #f25a5a，在深色背景 rgb(53,54,56) 上只有 3.68:1，低于小字要求的 4.5:1。
  // 深色主题（宿主以 body[data-ds-dark-theme] 标记，与宿主自己的深色规则同一判据）
  // 下把错误色向白色掺 35%（约 #f79494，对同一背景约 5.5:1）；浅色主题不变。
  // 弱化的出路行（howto）用次要文字色，不在此列。
  + "body[data-ds-dark-theme] .ats-ask-failed:not(.ats-ask-howto)"
  + "{color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 65%,white)}"
  + "body[data-ds-dark-theme] .ats-ask-reason[data-tone='error']"
  + "{color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 65%,white)}"
  // 状态格（需求 4.2.5「等待反馈本身不改变按钮尺寸、位置或换行」）：题卡动作行下与
  // 面板标题行下的一层网格，占位与行叠在同一格。占位（.ats-ask-reserve，不带结果行
  // 的类名与行类别）不可见、不收指针，文字取 data-text 的生成内容——与真行同一套
  // 字号、行高与可用宽度，折行数一致，格高恒等于其中最高的一份。格内的行只留上边
  // 距（本节规则排在结果行与错误行规则之后，同优先级时后者胜）：单行行高与占位
  // 相同，提示行出现与撤掉时题卡与面板的高度都不变。
  + ".ats-ask-hintslot{display:grid}"
  + ".ats-ask-hintslot>*{grid-area:1/1;min-width:0}"
  + ".ats-ask-hintslot .ats-ask-reserve{visibility:hidden;pointer-events:none;"
  + "margin:4px 0 0;font-size:12px}"
  + ".ats-ask-hintslot .ats-ask-reserve::before{content:attr(data-text)}"
  + ".ats-ask-slotbody>*{margin:4px 0 0}"
  + ".ats-ask-slotbody>*+*{margin-top:4px}"
  // 丢失名单的出路行（需求 5.7.7 lostRetryPanel 等）：从属其报错行的弱化行。
  // 12px 普通文字用次要文字色（VIS-CONTRAST-01：tertiary 在浅底约 3.7:1，不足
  // 4.5:1；深色主题下也不参与错误色提亮，设计 §4.3）。
  + ".ats-ask-howto{color:var(--dsw-alias-label-secondary)}"
  + ".ats-ask-dismiss{margin-left:8px;padding:0 8px;font-size:13px;"
  + "min-height:24px;box-sizing:border-box;"
  + "border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;"
  + "background:none;color:var(--dsw-alias-label-secondary);cursor:pointer}"
  // 视觉隐藏的播报区域（ASK-ANNOUNCE-01）：几何裁剪隐藏（1px＋clip-path），
  // 读屏可得、视觉无感；无任何颜色引用。
  + ".ats-ask-sr{position:absolute;width:1px;height:1px;margin:-1px;"
  + "overflow:hidden;clip-path:inset(50%);white-space:nowrap}"
  + ".ats-ask-morebelow{flex:none;margin:0;padding:3px 0 0;font-size:12px;"
  + "color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-3);pointer-events:none}"
  + "@media (pointer: coarse), (any-pointer: coarse){"
  + ".ats-ask-extend,.ats-ask-opt,.ats-ask-optctl,.ats-ask-title,.ats-ask-dismiss{min-height:44px;padding-top:8px;padding-bottom:8px}}"

/** 在途登记所处阶段（ASK-ACTION-FEEDBACK-01 设计 §3.3）：quiet——不足等待图标时点，
 *  按钮外观与可用态相同；waiting——按钮内出等待图标；hint——出中性提示行，等待图标
 *  退场。阶段只由登记的入账时刻与当前时刻决定。 */
function askStageOf(at, now) {
  if (typeof at !== "number") return "quiet";
  var elapsed = now - at;
  if (elapsed < ASK_WAIT_ICON_MS) return "quiet";
  return elapsed < ASK_UNCONFIRMED_HINT_MS ? "waiting" : "hint";
}

function askUnconfirmedKey(action) {
  return action === "ignore" ? "ask.ignoreFailed"
    : action === "extend" ? "ask.extendFailed" : "ask.callFailed";
}

/** 按钮内的等待图标（等待阶段才有）：对辅助技术隐藏，旋转与否由样式表按用户的
 *  动态效果偏好决定。 */
function askWaitIcon(waiting) {
  return waiting ? React.createElement("span", { className: "ats-ask-wait", "aria-hidden": "true" }) : null;
}
function AskItem(props) {
  var item = props.item;
  var t = props.t;
  var ask = props.ask;
  var multi = item.multiSelect === true;
  // 选择状态（需求 §4.2.1）：预设项集合 + 自定义项独立选中位。单选（multiSelect
  // 缺省 false）点任一项是**替换**并清自定义选中；多选各自切换、互不清除——
  // 与原生 user-questions 的 choose() 同语义。预设项以题内选项序号为身份
  // （RA-OPTION-IDENTITY）：options 顺序由服务端接单冻结副本提供、跨快照稳定
  // （item 以 batchId/questionId 挂键，刷新不重建组件），同标签不同说明的选项
  // 各自独立选中；提交载荷 selected 即序号数组（wire 契约见 ASK_REMOTE 注释）。
  var reducer = function (state, action) {
    if (action.type === "preset") {
      if (action.multiSelect === true) {
        var next = new Set(state.presets);
        if (next.has(action.index)) next.delete(action.index); else next.add(action.index);
        return { presets: next, custom: state.custom };
      }
      return { presets: new Set([action.index]), custom: false };
    }
    if (action.type === "customOn") {
      return action.multiSelect === true
        ? { presets: state.presets, custom: true }
        : { presets: new Set(), custom: true };
    }
    if (action.type === "customOff") return { presets: state.presets, custom: false };
    return state;
  };
  var pair = React.useReducer(reducer, (function () {
    // 当前页面内按会话与题目恢复选择；整页刷新后按题恢复选择与草稿，不自动提交。
    var saved = typeof ask?.actions?.draftOf === "function" ? ask.actions.draftOf(item) : null;
    return { presets: new Set(saved?.selected ?? []), custom: saved?.custom === true };
  })());
  var selection = pair[0];
  var rawDispatch = pair[1];
  var dispatch = function (action) {
    // 写回模型：先按同一 reducer 算出下一选择态，随本地 dispatch 同步落记录
    //（记录是控件外的权威——组件卸载/重挂由它还原）。选择变化复位尝试位。
    var next = reducer(selection, action);
    rawDispatch(action);
    setAttempted(false);
    if (typeof ask?.actions?.noteDraft === "function") {
      ask.actions.noteDraft(item, { selected: Array.from(next.presets), custom: next.custom });
    }
  };
  // 取消选择仍保留草稿，但不提交。点击输入框或输入非空白文本后重新选中。
  var draftPair = React.useState((function () {
    var saved = typeof ask?.actions?.draftOf === "function" ? ask.actions.draftOf(item) : null;
    return saved?.draft ?? "";
  })());
  var draft = draftPair[0];
  var rawSetDraft = draftPair[1];
  // 「尝试过」位（ASK-PANEL-READABILITY-022，设计 §4.1）：指针按过禁用的提交按钮才
  // 置真——原因行据此从中性引导转错误色并加 aria-invalid；选择或自定义文本变化
  // 时复位（设计 §5.3：T F F → 引导句＋错误色，F F F → 引导句中性）。
  var attemptedPair = React.useState(false);
  var attempted = attemptedPair[0];
  var setAttempted = attemptedPair[1];
  var setDraft = function (value) {
    rawSetDraft(value);
    setAttempted(false);
    if (typeof ask?.actions?.noteDraft === "function") {
      ask.actions.noteDraft(item, { draft: value });
    }
  };
  var busyRef = React.useRef(false);
  var rerender = React.useState(0)[1];
  // 本地只防同步重入。回执未确认时由模型锁住同题，保留按钮焦点。
  var lockOpId = props.pendingOp !== undefined && props.pendingOp !== null
    ? props.pendingOp.operationId : (props.lockOpId ?? null);
  var stoppedLocked = (props.pendingOp === undefined || props.pendingOp === null) && lockOpId !== null;
  var pendingHere = !!props.pendingOp;
  var submitPending = pendingHere && props.pendingOp.action === "answer";
  var skipPending = pendingHere && props.pendingOp.action === "ignore";
  // 输入法组合状态（ASK-IME-SUBMIT-01）：每题独立（每题一个 AskItem 实例）。
  // ref 供事件回调与 submit 复查读（组合位的置/复位不受渲染批影响），镜像 state
  // 供按钮/原因行/data-composing 渲染。compositionstart 同步置位（React 离散事件
  // 同步派发）；compositionend 与 onBlur 都复位且幂等共存——失焦即组合终结，
  // 个别引擎失焦不派发 compositionend 时提交限制不致卡死；compositionupdate 不
  // 单独建状态（中间文本经下方 onChange 进草稿，无需跟踪）。
  var composingRef = React.useRef(false);
  var composingPair = React.useState(false);
  var composing = composingPair[0];
  var setComposing = composingPair[1];
  const compositionEnd = React.useRef();
  React.useEffect(() => () => clearTimeout(compositionEnd.current), []);
  function endComposition() {
    if (!composingRef.current) return;
    clearTimeout(compositionEnd.current);
    compositionEnd.current = setTimeout(() => {
      composingRef.current = false;
      setComposing(false);
    }, 0);
  }
  // 手势组合位（ASK-COMPOSITION-GESTURE，需求 §4.2.4 组合期行）：提交按钮
  // pointerdown 时抄录当前组合位与**该手势的指针身份**——指针事件先于
  // mousedown→blur 到达，抄到的值代表「本次手势开始时是否处于组合期」。组合期
  // 按下按钮、按下使输入框失焦后，blur/compositionend 只复位当前组合位，同一
  // 手势抬起派发的 click 由 submit() 复查此位当场拒绝（保留草稿与已选项，不
  // 排队补发）。位在该**同一指针**的结束事件后清空：清位经 document 级
  // pointerup/pointercancel 捕获监听按 pointerId 匹配（多点触控时另一指针的
  // 抬起不得清掉仍按在按钮上的那次组合手势——否则该手势随后抬起派发的 click
  // 会在组合已结束后被误放行；鼠标恒为同一常量 pointerId，行为与单指针一致）
  // 加宏任务延迟：click 在 pointerup 之后同步派发，清位必须排在 click 之后
  // （setTimeout(0)）；监听器与未触发的清位定时器随组件卸载成对清理，不泄
  // 漏。抄录时同时撤销未触发的清位定时器——上一手势的清位不得抹掉新手势刚抄录
  // 的值（两次按下之间该定时器可能仍未运行）。被中断的手势（按下后拖离、无
  // click）不残留影响键盘提交——键盘激活按钮不产生指针事件，无从刷新此位。
  var gestureComposingRef = React.useRef(false);
  var gesturePointerIdRef = React.useRef(null);
  var gestureClearTimerRef = React.useRef(null);
  function recordGestureComposing(event) {
    if (gestureClearTimerRef.current !== null) {
      window.clearTimeout(gestureClearTimerRef.current);
      gestureClearTimerRef.current = null;
    }
    gestureComposingRef.current = composingRef.current;
    gesturePointerIdRef.current = event?.pointerId ?? null;
  }
  React.useEffect(function () {
    if (typeof document === "undefined") return; // 无 DOM 环境（无头测试）不挂监听
    function scheduleGestureClear(event) {
      // 只认同一指针的结束：他指针的 pointerup/pointercancel 不清仍按住的手势位。
      if ((event?.pointerId ?? null) !== gesturePointerIdRef.current) return;
      if (gestureClearTimerRef.current !== null) return;
      gestureClearTimerRef.current = window.setTimeout(function () {
        gestureClearTimerRef.current = null;
        gestureComposingRef.current = false;
        gesturePointerIdRef.current = null;
      }, 0);
    }
    document.addEventListener("pointerup", scheduleGestureClear, true);
    document.addEventListener("pointercancel", scheduleGestureClear, true);
    return function () {
      document.removeEventListener("pointerup", scheduleGestureClear, true);
      document.removeEventListener("pointercancel", scheduleGestureClear, true);
      if (gestureClearTimerRef.current !== null) {
        window.clearTimeout(gestureClearTimerRef.current);
        gestureClearTimerRef.current = null;
      }
    };
  }, []);
  // 面板统一按服务端取时和本地单调时间更新读数。只有服务端确认到期后才能补答。
  var deadlineNode = null;
  if (item.expiresAt !== undefined && item.expiresAt !== null && Number.isFinite(item.expiresAt)) {
    var leftMs = item.expiresAt - props.serverNow;
    var inWindow = item.phase !== "expired" && leftMs > 0;
    if (item.phase === 'settling') {
      deadlineNode = React.createElement('span', { className: 'ats-ask-left' }, t('ask.submitBlocked'));
    } else if (props.offline === true) {
      // 离线时只显示上次确认的截止时间，不按缓存时间跑倒计时。
      deadlineNode = React.createElement("span", {
        className: "ats-ask-left ats-ask-expired"
      }, t("ask.deadline.last").replace("{截止时间}", formatDeadline(item.expiresAt, props.langTag)));
    } else if (props.stateStale === true) {
      // 读取失败（stale，设计 §4.4／§5.1）：期限显示「上次确认的截止时间」，
      // 不按缓存时间跑倒计时——缓存数字不作实时读数（需求 §5.7.7）。
      deadlineNode = React.createElement("span", {
        className: "ats-ask-left ats-ask-expired"
      }, t("ask.deadline.last").replace("{截止时间}", formatDeadline(item.expiresAt, props.langTag)));
    } else if (inWindow) {
      // 正常计时只显示剩余时长。
      deadlineNode = React.createElement("span", {
        className: "ats-ask-left"
      },
        t("ask.deadline").replace("{时间}", formatSeconds(leftMs, t)));
    } else if (item.phase !== 'expired') {
      deadlineNode = React.createElement('span', { className: 'ats-ask-left' }, t('ask.deadline.unknown'));
    } else {
      deadlineNode = React.createElement("span", { className: "ats-ask-left ats-ask-expired" },
        React.createElement("span", { className: "ats-ask-late" }, t("ask.item.late")),
        // 提问记录状态（需求 5.7.8；ASK-TRANSCRIPT-STATUS-01）：到期未答的题仍在面板，
        // 在「可补答」标记旁以次要文字标出「未作答（等待已结束）」，说明行照旧并存。
        React.createElement("span", {
          className: "ats-ask-transcript", "data-transcript": "expired"
        }, t("ask.transcriptExpired")),
        React.createElement("span", { className: "ats-ask-latenote" }, t("ask.item.lateNote")));
    }
  } else {
    deadlineNode = React.createElement("span", { className: "ats-ask-left ats-ask-expired" },
      t("ask.deadline.unknown"));
  }
  // 有效性（需求 §4.2.4）：无选中项不可提交；选中的自定义文本去首尾空白后为空
  // 同样不可提交——多选已选预设项也不能掩盖。空白检查只判有效性，不改写文本。
  var hasAnswer = selection.presets.size > 0 || selection.custom;
  var customBlank = selection.custom && draft.trim() === "";
  var valid = hasAnswer && !customBlank;
  function submit() {
    // 组合期复查（ASK-IME-SUBMIT-01＋ASK-COMPOSITION-GESTURE）：平台层 disabled
    // 拦住全部用户入口，这里再读两个 ref 承接残余——composingRef（当前组合位）
    // 覆盖组合仍在进行时的程序化点击：compositionstart 与下一次渲染之间微窗口内
    // 的点击、对 disabled 元素直接 dispatchEvent/click() 的合成路径（disabled 元
    // 素不收用户事件，程序分发仍可触达监听器）；gestureComposingRef（手势组合
    // 位）覆盖组合期开始的手势——按下使输入框失焦、当前组合位已复位后，同一手
    // 势的迟到 click 仍拒绝。被拒动作当场终结，保留草稿与选择，无补发队列。
    // 在途锁（设计 §4.5）：回执未确认期间 pendingOp 在场，同题不得二次提交——
    // 平台层 disabled 之外再复查一次（承接程序化点击）。
    if (props.stateUnverified || !props.canAnswer || busyRef.current || composingRef.current || gestureComposingRef.current || !valid
      || lockOpId !== null || props.offline === true) return;
    busyRef.current = true;
    rerender(function (n) { return n + 1; });
    // 载荷只含当前选中的预设项与选中且有效的自定义原文（需求 §4.2.4）。
    ask.actions.answer(
      item,
      [...selection.presets],
      selection.custom ? draft : undefined,
      function () { busyRef.current = false; rerender(function (n) { return n + 1; }); }
    );
  }
  function skip() {
    // 在途锁同 submit（设计 §4.5：题有在途提交／不答，两钮同锁）。
    if (props.stateUnverified || !props.canIgnore || busyRef.current || lockOpId !== null || props.offline === true) return;
    busyRef.current = true;
    rerender(function (n) { return n + 1; });
    ask.actions.ignore(item, function () {
      busyRef.current = false;
      rerender(function (n) { return n + 1; });
    });
  }
  const submitRef = React.useRef(null);
  function noteAttempt(event) {
    const rect = submitRef.current?.getBoundingClientRect();
    if (rect && !valid && !composing && !props.stateUnverified && event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom) setAttempted(true);
  }
  const answerRejected = props.answerRejected;
  React.useEffect(() => { if (answerRejected) setAttempted(true); }, [answerRejected]);
  const pointer = React.useRef(false);
  function edit(event) { if (event.isTrusted) props.onAutoExtend(); }
  var ids = askDomIds(item);
  var questionDomId = ids.question;
  var optionRole = multi ? "checkbox" : "radio";
  var customOn = function () { dispatch({ type: "customOn", multiSelect: multi }); };
  // 自定义项收起／展开（设计 §4.2，需求 4.2.2 行 489）：没有预设选项时直接展示
  // 输入框（不要求先展开，展示本身不等于选中）；有预设时只在选中或有草稿时展开
  //——不隐藏功能，比现状多一次点击换回每题约 110px。
  var presetCount = Array.isArray(item.options) ? item.options.length : 0;
  var customExpanded = presetCount === 0 || selection.custom === true || draft !== "";
  var options = (Array.isArray(item.options) ? item.options : []).map(function (option, index) {
    // 选项身份＝题内序号（RA-OPTION-IDENTITY）：key/选中判定/动作载荷都用序号
    // ——同标签不同说明的选项各自独立（React 重复 key 消除、aria-checked 逐钮
    // 独立）；可用名称靠选项体自含的说明文本区分（A10）。
    var on = selection.presets.has(index);
    return React.createElement("button", {
      key: "opt-" + index, type: "button", className: "ats-ask-opt",
      role: optionRole, "aria-checked": on ? "true" : "false",
      "data-selected": on ? "true" : "false", "data-multi": multi ? "true" : "false",
      onClick(event) { edit(event); dispatch({ type: 'preset', index, multiSelect: multi }); }
    },
      React.createElement("span", { className: "ats-ask-mark", "aria-hidden": "true" }),
      React.createElement("span", { className: "ats-ask-optbody" },
        React.createElement("span", { className: "ats-ask-optlabel" }, index + 1, ". ", option.label),
        typeof option.description === "string" && option.description !== ""
          ? React.createElement("span", { className: "ats-ask-optdesc" }, option.description)
          : null));
  });
  // data-composing 是浏览器探针的组合态锚点（ASK-IME-SUBMIT-01）——探针据此断
  // 言组合期提交钮禁用与 compositionend 后复位，无需猜内部状态。
  // 题组属性（设计 §4.3「多题可发现性」）：role=group＋aria-labelledby 指向题干、
  // aria-posinset／aria-setsize 给读屏题位与总数（不产生可见文字，不加题位行）。
  var pendingOp = props.pendingOp;
  const stage = pendingOp ? askStageOf(pendingOp.at, Date.now()) : 'quiet';
  const waiting = stage === 'waiting';
  // 等待反馈只带在被点击的那个按钮上（需求 5.7.7「辅助技术能识别当前动作及等待
  // 状态」）：在途登记是哪个按钮的动作，哪个才出图标与等待属性，也只有它带这次
  // 操作编号的 data-pending；同题被互斥锁住的另一个只带 aria-disabled。两个按钮
  // 都带等待状态时，读屏分不清正在执行的是提交还是不答。
  var pendingSkip = pendingOp !== undefined && pendingOp !== null && pendingOp.action === "ignore";
  var submitWaiting = waiting && !pendingSkip;
  var skipWaiting = waiting && pendingSkip;
  // 已阅的未确认操作继续防重复，直到查到原操作的可靠结果。
  var lockMark = props.offline === true ? "offline"
    : props.restoring ? "waiting" : stoppedLocked ? "stopped"
    : lockOpId !== null && pendingHere && stage !== "quiet" ? "waiting" : undefined;
  // 就近原因行只看当前的组合位与有效性，不看本题是否有操作在途：没选选项就点
  //「不答」时它照常留在原位——随在途退场会让题卡矮一行，其上的题面与按钮随之
  // 挪动（需求 4.2.5「等待反馈本身不改变按钮尺寸、位置或换行」）。
  var reasonShown = composing || !valid;
  var reasonNode = !reasonShown ? null
    : React.createElement("p", {
      className: "ats-ask-reason", id: ids.reason,
      // 引导／错误分档（设计 §4.1）：按过禁用提交且仍无效 → 错误色；组合句恒中性。
      "data-tone": attempted && !composing ? "error" : "guide"
    },
      // 就近原因（需求 5.7.7）：组合期优先于空白自定义/未选择——用户先完成
      // 输入，再谈有效性。无预设题没有可取消的预设项，按无预设两档取已核准原文：
      // 草稿去首尾空白后非空且自定义项未选中 → 要求选中；其余（未选中且空白、
      // 已选中但空白或纯空格）→ 要求填写。不得落回带「取消选择」的
      // ask.needCustom／ask.needAnswer*（设计 §4.3 无预设原因行分档）。
      t(composing ? "ask.composing"
        : presetCount === 0
          ? (!selection.custom && draft.trim() !== ""
            ? "ask.noPresetNeedSelect" : "ask.noPresetNeedAnswer")
          : customBlank ? "ask.needCustom"
            : multi ? "ask.needAnswerMulti" : "ask.needAnswer"));
  // 按钮的可及说明（设计 §6、§3.9）：结果行（提示行、确认行）与本题的动作故障行
  // （回执行 id 按会话／动作／批次／题四元组拼，不同题不共用）一起经
  // aria-describedby 关联——键盘与读屏用户按锁定或禁用的按钮，仍能取得同一句说明。
  var resultIds = [
    props.offline === true && props.offlineId ? props.offlineId : null,
    props.restoring ? props.reconnectedId : null,
    ...(Array.isArray(props.faultIds) ? props.faultIds : [])
  ];
  // 提交按钮另挂就近原因行（需求 5.7.7）：组合期与空白自定义／未选择的原因句。
  var describedBy = askDescribedBy([reasonNode !== null ? ids.reason : null, ...resultIds]);
  // 不答按钮不挂答案有效性的原因行（与「不答」无关），只指向结果行与故障行。
  var skipDescribedBy = askDescribedBy(resultIds);
  return React.createElement("section", {
    className: "ats-ask-q", "data-composing": composing ? "true" : "false",
    // 尝试位探针锚点（设计 §4.1 data-attempted）：浏览器探针据此断言首帧未尝试、
    // 按下禁用提交后已尝试、在途期按下不置位。
    "data-attempted": attempted ? "true" : "false",
    role: "group", "aria-labelledby": questionDomId,
    "aria-posinset": props.position, "aria-setsize": props.setSize,
    onFocus() { props.onEditing(true); }, onBlur() { props.onEditing(false); }
  },
    React.createElement("p", { className: "ats-ask-text", id: questionDomId },
      item.header ? React.createElement("strong", null, item.header, " · ") : null, item.question),
    item.detail ? React.createElement("p", { className: "ats-ask-text" }, item.detail) : null,
    // 题型语境行（需求 5.7.7 choiceSingle/choiceMulti）：只有预设选项时才显示
    // 单选/多选；无选项题直接填自定义回答，不再提示「选择一个选项」（N6）。
    presetCount > 0 ? React.createElement("p", { className: "ats-ask-selecthint", id: ids.kind },
      t(multi ? "ask.choiceMulti" : "ask.choiceSingle")) : null,
    React.createElement("div", {
      className: "ats-ask-opts", role: presetCount === 0 ? "group" : (multi ? "group" : "radiogroup"),
      'aria-busy': !!props.autoWaiting,
      onPointerDownCapture(event) {
        if (!event.isTrusted) return;
        pointer.current = event.pointerId;
      },
      onPointerCancelCapture(event) { if (event.pointerId === pointer.current) pointer.current = false; },
      onPointerUpCapture(event) {
        // 触屏可在抬起后才转移焦点。只接受同一手势的焦点或随后可信点击。
        if (event.pointerId !== pointer.current) return;
        const released = pointer.current = {};
        setTimeout(() => { if (pointer.current === released) pointer.current = false; }, 0);
      },
      onFocusCapture(event) {
        if (pointer.current || props.page.tab) edit(event);
        props.page.tab = pointer.current = false;
      },
      id: ids.opts,
      "aria-labelledby": questionDomId,
      // 选项组的可及名称带上题型档（需求 5.7.7 choiceSingle/choiceMulti）——
      // 读屏在进入选项组时即知「单选」还是「多选」，不必从交互试探。无预设
      // 选项时只用题干命名，不把「单选」挂到只有自定义回答的组上。
      "aria-label": presetCount === 0 ? undefined : t(multi ? "ask.choiceMulti" : "ask.choiceSingle"),
      // 无效说明关联与 aria-invalid（设计 §4.1）：说明行在场即关联；invalid 只在
      // 尝试过且仍无效时标（引导档不标）。
      "aria-describedby": reasonNode !== null ? ids.reason : undefined,
      // 服务端明确拒绝作答时本题置 aria-invalid（设计 §4.1 表；与本地有效性正交：
      // 答案即使有效，拒绝也是服务端对该次提交的事实）。
      "aria-invalid": attempted && (!valid || answerRejected) ? "true" : undefined
    },
      props.autoWaiting && askWaitIcon(true),
      options,
      React.createElement("div", {
        key: "custom", className: "ats-ask-custom",
        "data-selected": selection.custom ? "true" : "false",
        "data-multi": multi ? "true" : "false"
      },
        React.createElement("button", {
          type: "button", className: "ats-ask-optctl", role: optionRole,
          "aria-checked": selection.custom ? "true" : "false",
          "aria-label": t("ask.customAnswer"),
          // 展开时把控件与输入框关联；收起态无受控元素、不带 aria-controls。
          "aria-controls": customExpanded ? ids.custom : undefined,
          onClick: function (event) { edit(event);
            dispatch({ type: selection.custom ? "customOff" : "customOn", multiSelect: multi });
          }
        },
          React.createElement("span", { className: "ats-ask-mark", "aria-hidden": "true" }),
          React.createElement("span", { className: "ats-ask-optlabel" }, t("ask.customAnswer"))),
        // 多行编辑（需求 §4.2.2）：textarea 而非单行 input——Enter 插入换行、
        // 不触发提交（提交走下方按钮），输入法组合期的确认键由 textarea/IME
        // 默认行为消费、同样不提交；换行与正文原样交付（4.2.4）。点击输入框
        // 选中自定义项；键盘 Tab 聚焦不选中（只认点击与主动输入）。输入非空白
        // 文本同样选中（取消后的重新选中路径）。
        // 组合事件（ASK-IME-SUBMIT-01）：start 置位组合限制、end/blur 复位（幂等
        // 共见上方 composingRef 注释——复位只作用于当前组合位；组合期按下提交按
        // 钮的手势由手势组合位另行记下，end/blur 不让同一手势获准，见
        // recordGestureComposing 注释）；浏览器在 compositionend 与最终 input 事件
        // 的先后上各有差异——两个事件都到达、各司其职（草稿更新走 onChange，限
        // 制复位走 compositionend/onBlur），有效性是渲染时从 draft+selection 现算
        // 的派生值，无先后依赖。
        customExpanded ? React.createElement("textarea", {
          key: "custom-input", className: "ats-ask-input", rows: 3, value: draft,
          id: ids.custom,
          placeholder: t("ask.customPlaceholder"), "aria-label": t("ask.customAnswer"),
          onClick(event) { edit(event); customOn(); },
          onCompositionStart: function (event) { edit(event);
            clearTimeout(compositionEnd.current);
            composingRef.current = true;
            setComposing(true);
          },
          onCompositionEnd: endComposition,
          onBlur: endComposition,
          onBeforeInput: edit, onPaste: edit,
          onChange: function (event) { edit(event);
            var value = event.target.value;
            setDraft(value);
            if (value.trim() !== "") customOn();
          }
        }) : null)),
    React.createElement("div", {
      className: "ats-ask-row",
      // 尝试位入口：按下落在禁用提交按钮上（含触屏——事件冒到行上）即记一次尝试。
      onPointerDown: noteAttempt
    },
      React.createElement("button", {
        ref: submitRef,
        type: "button", className: "ats-ask-submit", onClick: submit,
        // 手势起点抄录（ASK-COMPOSITION-GESTURE）：pointerdown 先于 mousedown→
        // blur 到达，此处抄录手势开始时的组合状态供 submit() 复查（见上方手势组
        // 合位注释）；只记录、不 preventDefault——失焦照常发生。
        onPointerDown: recordGestureComposing,
        onKeyDown(event) {
          if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) {
            recordGestureComposing(event);
            if (event.nativeEvent?.isComposing) gestureComposingRef.current = true;
          }
        },
        // 平台层拦截（ASK-IME-SUBMIT-01）：组合位与既有 !valid/busy 同为原生
        // disabled——鼠标/触屏/键盘三入口在平台层就不被接受。disabled 只反映当前
        // 组合位：手势中途失焦结束组合后按钮重新可用，同一手势的提交由 submit()
        // 复查手势组合位拒绝。状态未核实（读取失败，需求 5.7.7 submitBlocked）
        // 同样禁用——不凭缓存题目状态提交。在途锁不用原生禁用（设计 §3.4）：改以
        // aria-disabled 表达，标签保持「提交」直到可靠结果到达。
        disabled: !props.canAnswer || !valid || composing || (props.stateUnverified === true && !props.restoring),
        "aria-disabled": lockOpId !== null || props.offline === true || props.restoring ? "true" : undefined,
        "data-pending": submitPending ? props.pendingOp.operationId : undefined,
        "data-locked": lockMark,
        "aria-busy": submitWaiting ? "true" : undefined,
        "data-waiting": submitWaiting ? "true" : undefined,
        "aria-describedby": describedBy === "" ? undefined : describedBy
      }, askWaitIcon(submitWaiting), React.createElement("span", { className: "ats-ask-label" }, t("ask.answer"))),
      React.createElement("button", {
        type: "button", className: "ats-ask-skip", onClick: skip,
        disabled: !props.canIgnore || (props.stateUnverified === true && !props.restoring),
        "aria-disabled": lockOpId !== null || props.offline === true || props.restoring ? "true" : undefined,
        "data-pending": skipPending ? props.pendingOp.operationId : undefined,
        "data-locked": lockMark,
        "aria-busy": skipWaiting ? "true" : undefined,
        "data-waiting": skipWaiting ? "true" : undefined,
        "aria-describedby": skipDescribedBy === "" ? undefined : skipDescribedBy
      }, askWaitIcon(skipWaiting), React.createElement("span", { className: "ats-ask-label" }, t("ask.ignore"))),
      deadlineNode),
    props.timedProgram && React.createElement('p', { className: 'ats-ask-note' }, t('ask.timedProgram')),
    reasonNode,
    askHintSlot(props.faultNodes || [], [
      t(askUnconfirmedKey("answer")) + " " + t("ask.checking"),
      t(askUnconfirmedKey("ignore")) + " " + t("ask.checking")
    ]));
}

/** 用不可见的提示原文预留高度，避免等待图标改变按钮位置。 */
function askHintSlot(nodes, reserveTexts) {
  return React.createElement("div", { className: "ats-ask-hintslot" },
    reserveTexts.map(function (text, index) {
      return React.createElement("p", {
        key: "reserve-" + index, className: "ats-ask-reserve",
        "data-text": text, "aria-hidden": "true"
      });
    }),
    nodes.length === 0 ? null : React.createElement("div", { className: "ats-ask-slotbody" }, nodes));
}

function askMoreBelow(panel) {
  // 卡片的 offsetTop 与正文的滚动位置使用同一坐标系。
  if (!panel || !Number.isFinite(panel.scrollTop) || !Number.isFinite(panel.clientHeight)
    || typeof panel.querySelectorAll !== 'function') return null;
  const bottom = panel.scrollTop + panel.clientHeight;
  let count = 0;
  for (const card of panel.querySelectorAll('.ats-ask-q')) {
    if (!Number.isFinite(card.offsetTop)) return null;
    // 只算尚未进入视口的题卡：顶部在可视底边之下才算「下方还有」；已露出的那张算已出现。
    if (card.offsetTop >= bottom) count++;
  }
  return count || null;
}

/** 把在场的行 id 拼成 aria-describedby 的值：缺席的位（null、空串）丢弃，没有行可指
 *  时返回空串（调用方据此省略属性）。 */
function askDescribedBy(ids) {
  return ids.filter(function (id) { return typeof id === "string" && id !== ""; }).join(" ");
}
function askDomIds(item) {
  var question = "ats-q-" + item.batchId + "-" + encodeURIComponent(item.questionId);
  var tail = encodeURIComponent(item.batchId) + "." + encodeURIComponent(item.questionId);
  return {
    question: question, opts: question + "-opts",
    custom: "ats-ask-i-" + tail,
    reason: "ats-ask-r-" + tail,
    kind: "ats-ask-k-" + tail,
    pending: "ats-ask-p-" + tail
  };
}
/** 截止时间的本地化显示（需求 5.7.7）：按界面语言与本地时区格式化（toLocaleString
 *  的 langTag 档：zh → zh-CN、en → en-US；时间值本身是 UTC 毫秒，浏览器按时区
 *  渲染）；无效值回退原串，不以占位文本冒充时间。
 *  @param {number} expiresAt - UTC 毫秒期限。
 *  @param {string} langTag - BCP-47 档（"zh-CN"/"en-US"）。
 *  @returns {string} 本地化的日期时间文本。 */
function formatDeadline(expiresAt, langTag) {
  var date = new Date(expiresAt);
  if (isNaN(date.getTime())) return String(expiresAt);
  try {
    return date.toLocaleString(langTag === "zh-CN" ? "zh-CN" : "en-US");
  } catch (err) {
    return date.toISOString();
  }
}
function askFeedback(s, op, t, lang) {
  if (op.dismissed) return [];
  const lines = [];
  const extension = askIsExtension(op);
  const stage = askStageOf(op.at, Date.now());
  function line(key, batchId = op.batchId, question = op.question, dismissKey = 'ask.dismissLost') {
    const retry = key === op.note && op.local && !s.storageFailed && s.canRetry?.(op.action) ? askRetryKey(s, op) : undefined;
    const text = t(key) + (op.reason ? ' ' + t(op.reason) : '') + (retry ? ' ' + t(retry) : '');
    lines.push({ op, batchId, question, text, key, dismiss: key !== 'ask.checking', dismissKey, time: formatDeadline(op.at, lang) });
  }
  if (op.note) line(op.note);
  else if (extension && op.results?.length) {
    for (const row of op.results) if (['rejected','uncertain','unknown'].includes(row.status) && !op.dismissedBatches?.includes(row.batchId)) {
      const item = op.targets?.find(i => i.batchId === row.batchId);
      line(row.status === 'unknown' ? 'ask.extendFailed' : 'ask.extendRejected', row.batchId, row.question ?? item?.question);
    }
  } else if (op.accepted) {
    if (op.outcome === 'unknown' || !op.outcome) line(op.late ? askUnconfirmedKey(op.action) : 'ask.batchUnknown');
    else if (op.until > Date.now() || op.focused) {
      line(op.action === 'answer' ? 'ask.submitted' : 'ask.skipped', op.batchId, op.question, 'ask.dismissDone');
    }
    else if (op.outcome === 'pending') line('ask.checking');
  } else if (stage === 'hint' || op.generation !== s.frame?.generation) {
    line(askUnconfirmedKey(extension ? 'extend' : op.action));
    if (!s.offline && s.check && op.generation === s.frame?.generation) lines[lines.length - 1].text += ' ' + t('ask.checking');
  } else if (stage === 'waiting' && !s.offline) line('ask.checking', op.batchId, op.question);
  return lines;
}

function askStopTarget(ask, s) {
  const { id } = s, { ctx } = ask;
  if (!s.mounted || s.stale || !s.frame || ask.sessions.get(id) !== s) return;
  const binding = ctx.sessions.binding(id);
  const session = binding?.session.getSnapshot();
  const carrier = ask.carriers.get(id)?.value;
  if (!session?.running || session.removed || session.subagent !== null || session.sessionId !== id || !carrier
    || s.offline
    || ctx.uiSession.pendingInteractions.getSnapshot().get(id) !== carrier
    || !ctx.remoteAccess.source('session', id, 'session/cancel').getSnapshot()
    || ctx.conversation.blocks.storeFor(id).getSnapshot() !== undefined) return;
  const input = ctx.conversation.input.for(binding.ctx).state.getSnapshot();
  if (input.phase === 'sending' || (!input.draft.trim() && !input.attachmentIds.length)) return;
  const turn = ctx.uiConversation.binding(binding).openTurn.getSnapshot();
  const batches = new Set(s.frame.items.filter(item => askWaiting(s.frame, item)
    && ![...s.ops.values()].some(op => op.accepted && askKey(op) === askKey(item))).map(i => i.batchId));
  if (turn !== undefined && batches.size) return { binding, turn, carrier, batches: JSON.stringify([...batches].sort()), generation: s.frame.generation };
}
function sameAskStop(a, b) {
  return !!a && !!b && a.binding === b.binding && a.turn === b.turn && a.carrier === b.carrier
    && a.generation === b.generation && a.batches === b.batches;
}
function AskStop({ ask, s, t }) {
  const [pending, setPending] = React.useState(null);
  const [sending, setSending] = React.useState(false);
  const note = React.useId();
  const target = askStopTarget(ask, s);
  const confirm = sameAskStop(pending, target);
  React.useLayoutEffect(() => { if (pending && !confirm) setPending(null); }, [pending, confirm]);
  if (!target) return null;
  async function stop() {
    const actual = askStopTarget(ask, s);
    if (sending || !sameAskStop(target, actual)) { setPending(null); return; }
    if (!pending) { setPending(actual); return; }
    setPending(null);
    if (!sameAskStop(pending, actual)) return;
    setSending(true);
    try { await ask.ctx.sessions.scope(s.id).conversation.cancel(); }
    catch { /* 宿主用 promptError 显示拒绝。 */ }
    finally { setSending(false); }
  }
  const h = React.createElement;
  return h(React.Fragment, null,
    confirm && h('p', { id: note, role: 'status', className: 'ats-ask-note' }, t('ask.stopEffect')),
    h('button', { type: 'button', className: 'ats-ask-extend', disabled: sending, onClick: stop,
      'aria-describedby': confirm ? note : undefined }, t('ask.stop')));
}

function AskPanel(props) {
  const { ask, sessionId: id, useAccess } = props;
  const hostRead = useAccess('session/state');
  const read = useAccess(askPath('state')) && hostRead;
  const follow = useAccess(askPath('follow'));
  const receipt = useAccess(askPath('receipt'));
  const answer = useAccess(askPath('answer')) && receipt;
  const ignore = useAccess(askPath('ignore')) && receipt;
  const extend = useAccess(askPath('extend')) && receipt;
  const auto = useAccess(askPath('autoExtend')) && answer;
  const cancel = useAccess('session/cancel');
  const editing = props.useInput(value => !!(value.draft || value.attachmentIds.length || value.phase !== 'plain'));
  const needsStop = props.useInput(value => value.phase !== 'sending' && !!(value.draft.trim() || value.attachmentIds.length));
  const running = props.useSession(value => value.running && value.subagent === null && !value.removed);
  const blocks = ask.ctx.conversation.blocks.storeFor(id);
  const blockedByHost = React.useSyncExternalStore(blocks.subscribe, blocks.getSnapshot);
  const interaction = props.useSessionStatus(value => value.get(id)?.pendingInteraction);
  const retained = props.useSessionRetainInfo(id, info => info?.retainedBy);
  const open = props.useSession(value => value.openState === 'open');
  const binding = ask.ctx.sessions.binding(id);
  const panelId = React.useId();
  const panelRef = React.useRef(null);
  const [deleting, setDeleting] = React.useState(null);
  const morePair = React.useState(null);
  const moreBelow = morePair[0], setMoreBelow = morePair[1];
  const measureBelow = () => {
    const next = askMoreBelow(panelRef.current);
    setMoreBelow(previous => previous === next ? previous : next);
  };
  const view = React.useRef({ busy() { return this.occupied; }, visible() { return this.shown; } }).current;
  view.occupied = editing || !!(interaction && !(interaction instanceof AtsAskInteraction));
  view.shown = !!(open && (retained?.mainView || retained?.sidebarView || retained?.sidebarChat));
  React.useSyncExternalStore(ask.store.subscribe, ask.store.getSnapshot);
  React.useLayoutEffect(() => {
    if (!read || !binding) return;
    return ask.mount(id, follow, receipt, view);
  }, [ask, id, binding, read, follow, receipt, view]);
  React.useLayoutEffect(() => {
    if (view.occupied || !view.shown) ask.suppress(id);
  });

  const s = read && ask.sessions.get(id);
  const [, tick] = React.useReducer(n => n + 1, 0);
  const ops = s?.frame ? [...s.ops.values()] : [];
  // 只在面板出现、服务代修订或操作行数变化时重建测量；每秒的读秒重绘不重复挂监听。
  React.useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) { setMoreBelow(null); return; }
    measureBelow();
    let observer;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measureBelow);
      observer.observe(panel);
      for (const child of panel.children) observer.observe(child);
    }
    panel.addEventListener?.('scroll', measureBelow, { passive: true });
    return () => {
      observer?.disconnect();
      panel.removeEventListener?.('scroll', measureBelow);
    };
  }, [s?.open, s?.frame?.generation, s?.frame?.revision, ops.length, s?.lateOpen.size, s?.storageFailed]);
  const active = !!(s?.frame?.items.length || ops.some(op => op.until > Date.now()
    || (!op.dismissed && !op.complete && !op.accepted && askStageOf(op.at, Date.now()) !== 'hint')));
  const next = Math.min(...ops.flatMap(op => op.complete || op.accepted ? [op.until ?? Infinity]
    : [op.at + ASK_WAIT_ICON_MS, op.at + ASK_UNCONFIRMED_HINT_MS]).filter(at => at > Date.now()));
  React.useEffect(() => {
    if (!active) return;
    const timer = setTimeout(tick, Math.max(1, Math.min(1000, next - Date.now())));
    return () => clearTimeout(timer);
  });
  if (!s || !s.mounted) return null;
  const lang = resolveAskLang(uiLangOf(ask.scope.getSnapshot()), ask.ctx.locale);
  const langTag = lang === 'zh' ? 'zh-CN' : 'en-US';
  const t = askTranslator(lang, ask.ctx.locale);
  const count = (name, n) => t('ask.' + name + (n === 1 ? 'One' : '')).replace('{题数}', String(n));
  const h = React.createElement;
  const live = h(React.Fragment, null, h('style', null, ASK_CSS), h('span', { className: 'ats-ask-sr', role: 'status', 'aria-live': 'polite', 'aria-atomic': true },
    s.announcement?.view === view ? count('announce', s.announcement.n) + (s.announcement.seq % 2 ? '' : '\u200B') : ''));
  const items = (s.frame?.items || []).filter(item => !ops.some(op => op.accepted && askKey(op) === askKey(item)));
  const rows = receipt ? ops.flatMap(op => askFeedback(s, op, t, langTag)) : [];
  const waiting = items.filter(i => askWaiting(s.frame, i));
  const late = items.filter(i => i.phase === 'expired');
  const batches = new Set(waiting.map(i => i.batchId));
  const pending = askManualPending(s);
  const rowId = row => panelId + '-result-' + row.op.operationId + '-' + encodeURIComponent(row.batchId ?? '');
  const pendingRow = pending && rows.find(row => row.op === pending);
  const extendDescription = pendingRow ? rowId(pendingRow) : undefined;
  const offlineId = panelId + '-offline';
  const offlineHeadId = panelId + '-offline-head';
  const reconnectedId = panelId + '-reconnected';
  const progress = pending && askStageOf(pending.at, Date.now()) === 'waiting';
  const remaining = Math.min(...waiting.map(i => i.expiresAt)) - (s.frame ? askServerTime(s.frame) : 0);
  // 断线（含恢复后首帧到达前）不用原生禁用，焦点留在按钮上；与提交、不答同一状态位。
  const unverified = s.stale && !s.offline;
  // 恢复说明：未核对期间（s.reconnected）与核对后的最短保留期内都显示；断线说明与它不同时出现。
  const reconnected = !s.offline && ((s.reconnected && !s.failed) || Date.now() < (s.reconnectedUntil ?? 0));
  const blocked = !extend || !waiting.length;
  const shown = items.filter(i => i.phase !== 'expired' || s.lateOpen.has(i.batchId));
  const orphan = rows.filter(row => !shown.some(item => matches(row, item)));
  function matches(row, item) {
    return row.op.generation === item.generation && row.batchId === item.batchId && (row.op.questionId === undefined
      ? shown.find(i => i.batchId === item.batchId) === item : row.op.questionId === item.questionId);
  }
  function draftFields(draft) {
    return h(React.Fragment, null,
      draft.selected?.length > 0 && h('div', null, t('ask.draftSelection').replace('{序号列表}',
        [...draft.selected].sort((a, b) => a - b).map(index => index + 1).join(lang === 'zh' ? '、' : ', '))),
      draft.draft && h('label', null, t(draft.custom ? 'ask.draftOn' : 'ask.draftOff'),
        h('textarea', { readOnly: true, rows: 3, className: 'ats-ask-input', value: draft.draft })));
  }
  const detachedDrafts = askDetachedDrafts(s);
  function unsent([key, draft]) {
    const confirming = deleting === draft;
    return h('section', { key, className: 'ats-ask-note' },
      h('strong', null, t('ask.unsentDraft'), ' · ', JSON.parse(key)[1]),
      h('p', null, t('ask.unsentNote')), draftFields(draft),
      !s.offline && !s.stale && h('button', { type: 'button', className: 'ats-ask-dismiss',
        onClick() {
          if (!confirming) return setDeleting(draft);
          ask.actions.deleteDraft(s, key, draft); setDeleting(null);
        } }, t(confirming ? 'ask.confirmDelete' : 'ask.deleteDraft')),
      confirming && h('button', { type: 'button', className: 'ats-ask-dismiss',
        onClick() { setDeleting(null); } }, t('ask.cancelDelete')));
  }
  function feedback(row) {
    const op = row.op;
    const detached = !s.open || orphan.includes(row);
    const submitted = op.submitted;
    const draft = detached && op.outcome !== 'returned' && op.actionDraft;
    const key = rowId(row);
    function dismissRow(event) {
      const target = event?.currentTarget;
      const rowEl = target?.closest?.('.ats-ask-note');
      const panel = rowEl?.closest?.('.ats-ask-panel');
      const held = rowEl?.contains?.(rowEl.ownerDocument?.activeElement);
      const visible = !!panel?.getClientRects?.().length;
      const adjacent = [...(panel?.querySelectorAll?.('.ats-ask-note[role=status] .ats-ask-dismiss') ?? [])]
        .find(button => !rowEl.contains(button));
      if (!row.dismiss || ask.actions.dismiss(s, op, row.batchId, row.key) === false) return;
      if (!held || !visible || !view.shown || ask.ctx.sessions.binding(id) !== binding || ask.sessions.get(id) !== s) return;
      if (!askHasContent(s)) {
        props.inputActions?.focus();
      } else {
        const next = adjacent ?? panel.querySelector('.ats-ask-title');
        next?.focus(); next?.scrollIntoView?.({ block: 'nearest' });
      }
    }
    return h('div', { key, id: key, className: 'ats-ask-note', role: 'status', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
      onFocus() { if (!op.focused) { op.focused = true; tick(); } },
      onBlur(event) { if (event.currentTarget?.contains?.(event.relatedTarget)) return;
        if (op.focused) { op.focused = false; if (op.outcome === 'returned') op.until = Date.now() + 3500; tick(); } },
      onKeyDown(event) { if (event.key === 'Escape' && !event.nativeEvent?.isComposing) { event.preventDefault?.(); event.stopPropagation?.(); dismissRow(event); } } },
      detached && h('div', null, t('ask.feedback.time').replace('{时间}', row.time), ' · ', op.questionId, ' ', row.question),
      detached && h('span', null, t(askIsExtension(op) ? 'ask.extend' : 'ask.' + op.action), ' · '), row.text,
      submitted && h('div', null,
        submitted.selected.length > 0 && h('div', null, t('ask.record.selected'), submitted.selected.map(option =>
          h('div', { key: option.number }, option.number, '. ', option.label, ' ', option.description))),
        submitted.custom !== undefined && h('div', null, t('ask.record.custom').replace('{回答}', () => submitted.custom))),
      draft && (draft.draft || draft.selected?.length > 0) && h('details', null,
        h('summary', null, t('ask.draft')), h('p', null, t('ask.draftNote')), draftFields(draft)),
      row.dismiss && h('button', { type: 'button', className: 'ats-ask-dismiss', onClick: dismissRow }, t(row.dismissKey)));
  }
  if (!items.length && !rows.length && !detachedDrafts.length && !ops.some(op => receipt && !op.complete && !op.dismissed))
    return h(React.Fragment, null, live, null);
  const uncertain = items.some(i => i.phase !== 'expired' && !Number.isFinite(i.expiresAt));
  const time = uncertain ? t('ask.deadline.unknown') : waiting.length
    ? t(batches.size > 1 ? 'ask.firstDeadline' : 'ask.deadline').replace('{时间}', formatSeconds(remaining, t)) : null;
  const timed = waiting.find(i => i.timedProgram);
  const showProgramNote = timed && (batches.size === 1 || timed.expiresAt === Math.min(...waiting.map(i => i.expiresAt)));
  const knownDeadlines = items.filter(i => i.phase !== 'expired' && Number.isFinite(i.expiresAt));
  const lastDeadline = !s.open && knownDeadlines.length
    ? t('ask.deadline.last').replace('{截止时间}', formatDeadline(Math.min(...knownDeadlines.map(i => i.expiresAt)), langTag)) : null;
  const header = h('div', { className: 'ats-ask-headrow' },
    h('button', { type: 'button', className: 'ats-ask-title', 'aria-expanded': s.open, 'aria-controls': panelId,
      'aria-label': t(s.open ? 'ask.toggle.collapse' : 'ask.toggle.expand'), onClick: () => ask.actions.toggle(s) }, t('ask.title')),
    s.offline ? h(React.Fragment, null,
      h('span', { className: 'ats-ask-summary', id: offlineHeadId, role: 'status' }, t('ask.offline')),
      lastDeadline && h('span', { className: 'ats-ask-summary' }, lastDeadline)) :
    s.stale ? h('span', { className: 'ats-ask-summary' }, t(s.failed ? 'ask.stateFailed' : 'ask.countUnknown')) :
      h(React.Fragment, null,
        !s.offline && waiting.length > 0 && h('strong', { className: 'ats-ask-summary' }, count('summary.waiting', waiting.length)),
        !s.open && !s.offline && time && h('span', { className: 'ats-ask-summary' }, time),
        !s.open && !s.offline && showProgramNote && h('span', { className: 'ats-ask-summary' }, t('ask.timedProgram')),
        !s.offline && late.length > 0 && h('button', { className: 'ats-ask-title', type: 'button', 'aria-expanded': s.open && late.every(i => s.lateOpen.has(i.batchId)),
          onClick() {
            if (!s.open) return ask.actions.toggle(s);
            const fold = late.every(i => s.lateOpen.has(i.batchId));
            for (const item of late) if (fold) s.lateOpen.delete(item.batchId); else s.lateOpen.add(item.batchId);
            saveAsk(s); tick();
          } }, count('summary.late', late.length))),
    (waiting.length > 0 || pending) && h('button', { type: 'button', className: 'ats-ask-extend',
      disabled: !pending && (blocked || (unverified && !s.reconnected)),
      'aria-disabled': !!(pending || s.offline || unverified),
      'data-locked': s.offline ? 'offline' : (pending || unverified) ? 'waiting' : undefined,
      'aria-describedby': askDescribedBy([s.offline ? (s.open ? offlineId : offlineHeadId) : null,
        reconnected && s.open ? reconnectedId : null, extendDescription]) || undefined,
      'aria-busy': !!progress, onClick() { if (!pending && !blocked && !s.stale && !s.offline) ask.actions.extend(s); } },
      askWaitIcon(progress), t('ask.extend')),
    cancel && needsStop && running && blockedByHost === undefined && !s.stale && !s.offline && waiting.length > 0 && interaction
      && interaction === ask.carriers.get(id)?.value && h(AskStop, { ask, s, t }));
  const body = !s.open ? null : h(React.Fragment, null,
    s.offline && h('p', { className: 'ats-ask-note', id: offlineId, role: 'status' }, t('ask.offlineDetail')),
    reconnected && h('p', { className: 'ats-ask-note', id: reconnectedId, role: 'status' }, t('ask.reconnected'), s.reconnected && !s.failed ? ' ' + t('ask.rechecking') : null),
    s.storageFailed && h('p', { className: 'ats-ask-note', role: 'status' }, t('ask.storageFailed')),
    s.failed && items.length > 0 && h('p', { className: 'ats-ask-note' }, t('ask.countStale')),
    (s.stale || !answer) && !s.offline && items.length > 0 && h('p', { className: 'ats-ask-note' }, t('ask.submitBlocked')),
    shown.map((item, index) => {
      const matching = rows.filter(row => matches(row, item));
      const pendingOp = ops.find(op => !op.complete && !op.accepted && !op.dismissed && askKey(op) === askKey(item));
      const lock = ops.find(op => !op.complete && askKey(op) === askKey(item));
      const autoOp = ops.find(op => !op.complete && op.action === 'autoExtend' && op.generation === item.generation && op.batchId === item.batchId);
      const timedProgram = item.timedProgram && !s.stale && !s.offline && waiting.find(i => i.batchId === item.batchId) === item;
      return h(AskItem, { key: askKey(item), ask, item, t, position: index + 1, setSize: shown.length,
        pendingOp, lockOpId: lock?.operationId, stateStale: s.stale, stateUnverified: s.stale && !s.offline,
        offline: s.offline, offlineId, restoring: !!s.reconnected && !s.failed, reconnectedId,
        canAnswer: answer && item.phase !== 'settling', canIgnore: ignore && item.phase !== 'settling',
        timedProgram, langTag, serverNow: askServerTime(s.frame),
        faultNodes: matching.map(feedback), faultIds: matching.map(rowId),
        answerRejected: matching.some(row => row.op.note === 'ask.answerRejected'),
        onEditing(value) { if (value) s.editing = askKey(item); else if (s.editing === askKey(item)) s.editing = null; },
        autoWaiting: autoOp && askStageOf(autoOp.at, Date.now()) === 'waiting',
        onAutoExtend() { if (auto) ask.actions.autoExtend(s, item); }, page: ask.page });
    }), orphan.map(feedback), detachedDrafts.map(unsent));
  return h(React.Fragment, null, live,
    h('div', { className: 'ats-ask-dock' }, h('section', { className: 'ats-ask-panel', 'aria-label': t('ask.title'),
      'aria-describedby': s.open && moreBelow ? panelId + '-more' : undefined },
      header, !s.open && rows.filter(row => row.op.action === 'extend').map(feedback),
      h('div', { id: panelId, className: 'ats-ask-body', hidden: !s.open, ref: panelRef }, body),
      s.open && shown.length > 1 && h('div', { style: { minHeight: '21px', flex: 'none' } },
        moreBelow && h('p', { id: panelId + '-more', className: 'ats-ask-morebelow' },
          t('ask.moreBelow').replace('{题数}', String(moreBelow)))))));
}

function resolveAskLang(uiLang, locale) {
  if (uiLang === "zh" || uiLang === "en") return uiLang;
  if (locale !== undefined && locale !== null) {
    var active;
    if (typeof locale.getSnapshot === "function") {
      var snapshot = locale.getSnapshot();
      if (snapshot !== undefined && snapshot !== null) active = snapshot.active;
    }
    if ((active === undefined || active === null) && typeof locale.getLocale === "function") {
      var current = locale.getLocale();
      if (current !== undefined && current !== null) active = current.active;
    }
    if (active === "zh" || active === "en") return active;
  }
  return "en";
}

/**
 * 座位/面板的文案翻译：`uiLang` 的 auto 档经 resolveAskLang 解析宿主当前语言；
 * zh/en 走本包词典；两档之外回退 en 词典（「不得裸键名」护栏维持）。
 *
 * @param {string} uiLang - 生效的语言开关值（auto/zh/en）。
 * @param {object} [locale] - `ctx.locale` 服务（可缺席）。
 */
function askTranslator(uiLang, locale) {
  return makeTranslator(resolveAskLang(uiLang, locale), function (key) {
    return DICTIONARIES.en[key] !== undefined ? DICTIONARIES.en[key] : key;
  });
}
/**
 * 会话文本身（content）的纯文本提取：核心消息正文可能是字符串或内容块数组，
 * 只取文本块并保留原有换行。正文是数据，不改写。
 */
function asyncContentTextOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  var parts = [];
  for (var i = 0; i < content.length; i += 1) {
    var block = content[i];
    if (typeof block === "string") { parts.push(block); continue; }
    if (block === null || typeof block !== "object") continue;
    if (typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n");
}

/** 5.7.9 作业状态标签；未证实的内部值按「状态未确认」显示。 */
function asyncJobStatusLabel(t, status) {
  if (status === "running" || status === "stopping" || status === "completed"
    || status === "killed" || status === "failed" || status === "unknown") {
    return t("status." + status);
  }
  if (status === "cancelled" || status === "canceled") return t("status.killed");
  return t("status.unknown");
}

/** 工作流子代理结局到 5.7.9 界面状态标签。 */
function asyncWorkflowOutcomeLabel(t, outcome) {
  if (outcome === "completed") return t("status.completed");
  if (outcome === "failed") return t("status.failed");
  // A cancelled hook need not mean that the child itself stopped.
  if (outcome === "running") return t("status.running");
  return t("status.unknown");
}

function asyncSourceText(value) {
  return typeof value === "string" ? value : "";
}

function asyncOptionLabel(option) {
  if (typeof option === "string") return option;
  if (option === null || typeof option !== "object") return "";
  if (typeof option.label === "string") return option.label;
  if (typeof option.text === "string") return option.text;
  if (typeof option.title === "string") return option.title;
  return "";
}

function asyncSelectedLabel(item) {
  if (typeof item === "string") return item;
  if (typeof item === "number") return String(item);
  if (item === null || typeof item !== "object") return "";
  if (typeof item.label === "string") return item.label;
  if (typeof item.text === "string") return item.text;
  if (typeof item.value === "string") return item.value;
  if (item.value !== undefined) return String(item.value);
  return "";
}

function asyncElapsedMsOf(data) {
  if (typeof data.elapsedMs === "number" && Number.isFinite(data.elapsedMs) && data.elapsedMs >= 0) {
    return data.elapsedMs;
  }
  var asked = typeof data.askedAt === "number" ? data.askedAt
    : typeof data.createdAt === "number" ? data.createdAt : null;
  var received = typeof data.receivedAt === "number" ? data.receivedAt
    : typeof data.answeredAt === "number" ? data.answeredAt
      : typeof data.at === "number" ? data.at : null;
  if (asked !== null && received !== null && received >= asked) return received - asked;
  return null;
}

function asyncAskRecordLines(t, data, isLate, skip) {
  var lines = [];
  var question = typeof data.question === "string" ? data.question
    : data.question && typeof data.question === "object" && typeof data.question.text === "string"
      ? data.question.text : asyncSourceText(data.questionText);
  if (question !== "") lines.push(t("ask.record.question").replace("{题目}", question));
  var options = Array.isArray(data.options) ? data.options
    : data.question && typeof data.question === "object" && Array.isArray(data.question.options)
      ? data.question.options : [];
  var optionLabels = [];
  var colon = t("ask.record.question").indexOf("：") >= 0 ? "：" : ": ";
  for (var i = 0; i < options.length; i += 1) {
    var optionItem = options[i];
    var label = asyncOptionLabel(optionItem);
    if (label === "") continue;
    var optionDesc = optionItem !== null && typeof optionItem === "object"
      && typeof optionItem.description === "string" ? optionItem.description : "";
    if (optionDesc === "" && optionItem !== null && typeof optionItem === "object"
      && typeof optionItem.explain === "string") optionDesc = optionItem.explain;
    if (optionItem !== null && typeof optionItem === "object"
      && typeof optionItem.row === "string" && optionItem.row !== "") {
      optionLabels.push(optionItem.row);
    } else {
      optionLabels.push(optionDesc !== "" ? label + colon + optionDesc : label);
    }
  }
  if (optionLabels.length > 0) lines.push(t("ask.record.options") + " " + optionLabels.join(t("list.sep")));
  var multi = data.multi !== undefined ? data.multi
    : data.multiple !== undefined ? data.multiple
      : data.multiSelect !== undefined ? data.multiSelect
        : data.question && typeof data.question === "object" && data.question.multi !== undefined
          ? data.question.multi
          : data.question && typeof data.question === "object" && data.question.multiple !== undefined
            ? data.question.multiple
            : data.question && typeof data.question === "object"
              && data.question.multiSelect !== undefined ? data.question.multiSelect : undefined;
  if (optionLabels.length > 0) {
    if (multi === true) lines.push(t("ask.choiceMulti"));
    else if (multi === false) lines.push(t("ask.choiceSingle"));
  }
  if (skip) {
    lines.push(t("ask.transcriptSkipped"));
  } else {
    var selected = Array.isArray(data.selected) ? data.selected
      : Array.isArray(data.answers) ? data.answers
        : Array.isArray(data.answer) ? data.answer : [];
    var selectedLabels = [];
    for (var j = 0; j < selected.length; j += 1) {
      var picked = asyncSelectedLabel(selected[j]);
      if (picked !== "") selectedLabels.push(picked);
    }
    if (selectedLabels.length > 0) lines.push(t("ask.record.selected") + " " + selectedLabels.join(t("list.sep")));
    var custom = asyncSourceText(data.custom);
    if (custom === "") custom = asyncSourceText(data.customText);
    if (custom !== "") lines.push(t("ask.record.custom").replace("{回答}", custom));
  }
  var elapsedMs = asyncElapsedMsOf(data);
  if (elapsedMs !== null) {
    // 模板自带「秒」，占位只填实际经过的秒数（整数秒去小数，非整数保留两位）。
    var elapsedSeconds = elapsedMs / 1000;
    var secondsText = Number.isInteger(elapsedSeconds) ? String(elapsedSeconds)
      : String(Number(elapsedSeconds.toFixed(2)));
    lines.push(t("ask.late.after").replace("{秒数}", secondsText));
  }
  var note = asyncSourceText(data.note);
  if (note !== "") lines.push(note);
  if (data.pending === true) {
    if (isLate) lines.push(t(skip ? "ask.notice.pendingSkip" : "ask.notice.pendingAnswer"));
    else lines.push(t("ask.notice.pendingUpdate"));
  }
  return lines;
}

function asyncResultLines(t, data) {
  var lines = [];
  var entries = Array.isArray(data.entries) ? data.entries : [];
  function addJobLine(job) {
    if (job === null || typeof job !== "object") return;
    var jobId = job.jobId !== undefined ? job.jobId : job.id;
    if (jobId === undefined || jobId === null || String(jobId) === "" || typeof job.status !== "string") return;
    lines.push(t("msg.job").replace("{作业编号}", String(jobId))
      .replace("{状态}", asyncJobStatusLabel(t, job.status)));
  }
  function addEntry(entry) {
    if (typeof entry === "string") { if (entry !== "") lines.push(entry); return; }
    if (entry === null || typeof entry !== "object") return;
    addJobLine(entry);
    var text = asyncSourceText(entry.text);
    if (text === "") text = asyncSourceText(entry.summary);
    if (text === "") text = asyncSourceText(entry.output);
    if (text !== "") lines.push(text);
  }
  for (var i = 0; i < entries.length; i += 1) addEntry(entries[i]);
  if (entries.length === 0) {
    var jobs = Array.isArray(data.jobs) ? data.jobs
      : Array.isArray(data.jobList) ? data.jobList : [];
    for (var j = 0; j < jobs.length; j += 1) addEntry(jobs[j]);
  }
  var text = asyncSourceText(data.text);
  if (text !== "") lines.push(text);
  var summary = asyncSourceText(data.summary);
  if (summary !== "") lines.push(summary);
  var message = asyncSourceText(data.message);
  if (message !== "") lines.push(message);
  var note = asyncSourceText(data.note);
  if (note !== "") lines.push(note);
  if (data.pending === true && typeof data.waitingText === "string" && data.waitingText !== "") {
    lines.push(data.waitingText);
  }
  return lines;
}

/**
 * 本包在会话里留下的消息来源装饰（需求 5.7.10/5.7.8）：完成结果、提问状态与
 * 补答通知。source.kind 固定为 dsh-async-tools；字段按核心实际写入兼容读取，
 * 标题缺失时退回 summary 或默认标题；正文由消息 content 提供，缺失时用
 * source 的结构化文本或 summary 兜底。
 */
function asyncSourceTypeOf(source) {
  if (source === null || typeof source !== "object") return null;
  var owner = source.plugin !== undefined ? source.plugin
    : source.source !== undefined ? source.source
    : source.owner !== undefined ? source.owner : undefined;
  var kind = typeof source.kind === "string" ? source.kind : "";
  var form = typeof source.form === "string" ? source.form : "";
  var isOwner = owner === PACKAGE_NAME || owner === "async-tools" || kind === PACKAGE_NAME
    || kind.indexOf("dsh-async-tools") === 0 || kind.indexOf("async-tools") === 0
    || kind === "async-result" || kind === "async-ask-late";
  if (!isOwner) return null;
  return { kind: kind, form: form, source: source };
}

function asyncMessageModelOf(source) {
  var info = asyncSourceTypeOf(source);
  if (info === null) return null;
  var src = info.source;
  var type = typeof src.messageType === "string" ? src.messageType
    : typeof src.resultType === "string" ? src.resultType
      : typeof src.noticeType === "string" ? src.noticeType : "";
  var shape = typeof src.shape === "string" ? src.shape : "";
  var stateValue = typeof src.state === "string" ? src.state
    : typeof src.status === "string" ? src.status : "";
  if (type === "ask-status") return { kind: "ask-status", data: src };
  if (info.form === "reminder" || type === "ask-reminder") {
    return { kind: "reminder", data: src };
  }
  var isLate = type === "ask-late" || type === "late-answer" || type === "late-skip"
    || type === "ask-late-skip" || type === "late" || info.form === "ask-late"
    || /\blate\b|ask-late|late-answer|late-skip/i.test(info.kind)
    || /\blate\b|ask-late|late-answer|late-skip/i.test(shape) || src.late === true;
  var hasAnswerEvidence = (Array.isArray(src.selected) && src.selected.length > 0)
    || (Array.isArray(src.answers) && src.answers.length > 0)
    || (Array.isArray(src.answer) && src.answer.length > 0)
    || (typeof src.custom === "string" && src.custom !== "")
    || (typeof src.customText === "string" && src.customText !== "");
  var hasQuestionNotice = src.questionNumber !== undefined || src.questionId !== undefined;
  if (!isLate && hasQuestionNotice && hasAnswerEvidence
    && !(/ask-state|ask-timeout|timeout|expired/i.test(type) || /ask-state|timeout|expired/i.test(shape)
      || stateValue === "expired" || stateValue === "timeout")) {
    isLate = true;
  }
  if (isLate) {
    var lateSkip = type === "late-skip" || type === "ask-late-skip" || src.skipped === true
      || src.outcome === "skip" || src.skip === true || stateValue === "skipped" || stateValue === "skip";
    return { kind: "late", skip: lateSkip, data: src };
  }
  var isState = /ask-state|ask-timeout|question-state|question-update|timeout|expired/i.test(type)
    || /ask-state|ask-timeout|question-state|question-update/i.test(info.kind)
    || /ask-state|timeout|expired/i.test(shape)
    || stateValue === "expired" || stateValue === "timeout" || stateValue === "skipped"
    || src.skipped === true;
  if (isState) {
    var stateSkip = stateValue === "skipped" || stateValue === "skip" || src.skipped === true
      || src.skip === true || /skip/i.test(type) || /skip/i.test(info.kind);
    return { kind: "ask-state", skip: stateSkip, data: src };
  }
  return { kind: "result", data: src };
}

function asyncChatNoteOf(t, source) {
  var model = asyncMessageModelOf(source);
  if (model === null) return null;
  var data = model.data;
  if (model.kind === "ask-status") {
    return { title: "", kind: model.kind,
      lines: Array.isArray(data.entries) ? data.entries.map(entry => entry?.text).filter(Boolean) : [] };
  }
  if (model.kind === "reminder") {
    var reminderSummary = typeof data.summary === "string" && data.summary !== ""
      ? data.summary : t("ask.notice.pendingUpdate");
    var reminderLines = [];
    if (typeof data.text === "string" && data.text !== "") reminderLines.push(data.text);
    return { title: reminderSummary, lines: reminderLines, kind: "reminder" };
  }
  if (model.kind === "late" || model.kind === "ask-state") {
    var number = data.questionNumber !== undefined ? data.questionNumber
      : data.questionId !== undefined ? data.questionId
        : data.number !== undefined ? data.number : "";
    var title = model.kind === "late"
      ? t(model.skip ? "ask.late.skipTitle" : "ask.late.title").replace("{题号}", () => String(number))
      : t(model.skip ? "ask.transcriptSkipped" : "ask.transcriptExpired");
    var askLines = asyncAskRecordLines(t, data, model.kind === "late", model.skip);
    return { title: title, lines: askLines, kind: model.kind, skip: model.skip };
  }
  var type = typeof data.messageType === "string" ? data.messageType
    : typeof data.resultType === "string" ? data.resultType
      : typeof data.noticeType === "string" ? data.noticeType : "";
  var jobs = Array.isArray(data.jobs) ? data.jobs
    : Array.isArray(data.jobList) ? data.jobList : [];
  var jobIds = Array.isArray(data.jobIds) ? data.jobIds : [];
  var entriesForPending = Array.isArray(data.entries) ? data.entries : [];
  var resultCount = 0;
  var singleLabel = "";
  function entryIsResult(entry) {
    if (typeof entry === "string") return entry !== "";
    if (entry === null || typeof entry !== "object") return false;
    if (entry.pending === true || entry.deferred === true || entry.readFailed === true) return false;
    if (entry.readFailure === true || entry.kind === "pending" || entry.kind === "deferred"
      || entry.kind === "read-failure") return false;
    return true;
  }
  function entryLabel(entry) {
    if (typeof entry === "string") return entry;
    if (entry !== null && typeof entry === "object") {
      var fields = ["label", "jobLabel", "jobName", "name", "jobId", "id"];
      for (var f = 0; f < fields.length; f += 1) {
        if (typeof entry[fields[f]] === "string" && entry[fields[f]] !== "") return entry[fields[f]];
      }
      if (entry.id !== undefined && entry.id !== null && String(entry.id) !== "") return String(entry.id);
    }
    return "";
  }
  if (jobs.length > 0) {
    resultCount = jobs.length;
    if (jobs.length === 1) {
      var job = jobs[0];
      if (typeof job === "string") singleLabel = job;
      else if (job !== null && typeof job === "object") {
        singleLabel = typeof job.label === "string" && job.label !== "" ? job.label
          : typeof job.name === "string" && job.name !== "" ? job.name
            : job.jobId !== undefined && job.jobId !== null && String(job.jobId) !== "" ? String(job.jobId)
              : job.id !== undefined && job.id !== null && String(job.id) !== "" ? String(job.id) : "";
      }
    }
  } else if (jobIds.length > 0) {
    resultCount = jobIds.length;
    if (jobIds.length === 1 && jobIds[0] !== undefined && jobIds[0] !== null) singleLabel = String(jobIds[0]);
  } else if (typeof data.jobLabel === "string" && data.jobLabel !== "") {
    resultCount = 1;
    singleLabel = data.jobLabel;
  } else if (data.jobId !== undefined && data.jobId !== null && String(data.jobId) !== "") {
    resultCount = 1;
    singleLabel = String(data.jobId);
  } else {
    var resultEntries = [];
    for (var r = 0; r < entriesForPending.length; r += 1) {
      if (entryIsResult(entriesForPending[r])) resultEntries.push(entriesForPending[r]);
    }
    resultCount = resultEntries.length;
    if (resultCount === 1) singleLabel = entryLabel(resultEntries[0]);
  }
  var hasReadFailure = data.readFailed === true || data.readFailure === true
    || (Array.isArray(data.readFailures) && data.readFailures.length > 0)
    || (Array.isArray(data.failedReads) && data.failedReads.length > 0);
  for (var e = 0; e < entriesForPending.length; e += 1) {
    var entry = entriesForPending[e];
    if (entry !== null && typeof entry === "object"
      && (entry.readFailed === true || entry.readFailure === true || entry.kind === "read-failure")) {
      hasReadFailure = true;
    }
  }
  var pending = type === "pending" || data.pending === true || data.deferred === true;
  var retained = !(data.retained === false || data.retainedCopy === false
    || data.canReadLater === false || data.allRetained === false);
  var pendingObserved = false;
  for (var p = 0; p < entriesForPending.length; p += 1) {
    var pendingEntry = entriesForPending[p];
    if (pendingEntry !== null && typeof pendingEntry === "object" && pendingEntry.pending === true) {
      pendingObserved = true;
      if (pendingEntry.retained === false || pendingEntry.canReadLater === false) retained = false;
    }
  }
  if (pendingObserved) pending = true;
  var title;
  if (resultCount > 1) {
    title = t("msg.results").replace("{数量}", String(resultCount));
  } else if (resultCount === 1 && singleLabel !== "") {
    title = t("msg.result").replace("{作业}", singleLabel);
  } else if (pending && retained && !hasReadFailure) {
    title = t("msg.pending");
  } else {
    title = t("msg.update");
  }
  return { title: title, lines: asyncResultLines(t, data), kind: "result" };
}

function AsyncChatNoteView(props) {
  var t = makeTranslator(props.uiLang, props.hostT);
  var source = props.matched !== undefined ? props.matched : props.source;
  var note = asyncChatNoteOf(t, source);
  if (note === null) return null;
  var contentText = typeof props.contentText === "string" ? props.contentText : "";
  var lines = contentText !== "" ? [contentText] : note.lines;
  return React.createElement("div", { className: "ats-chat-note", "data-ats-message": "true" },
    note.title ? React.createElement("div", { className: "ats-chat-note-title" }, note.title) : null,
    lines.length === 0 ? null : React.createElement("div", { className: "ats-chat-note-body" },
      lines.map(function (line, index) {
        return React.createElement("p", { key: index }, line);
      })));
}

/** 插件 uiLang 设置（不是 agentLang）驱动的会话视图语言钩子。 */
const missingSettings = { subscribe: () => () => {}, getSnapshot: () => undefined };
function useUiLang(store = missingSettings) {
  return uiLangOf(React.useSyncExternalStore(store.subscribe, store.getSnapshot));
}

const ASK_RECORD_KIND = 'async-tools-ask-record';
const ASK_RECORD_ACCESS = ['session/state', 'session/events', askPath('state'), askPath('record')];

function askRecordCandidate(event) {
  if (!Number.isSafeInteger(event?.seq) || event.seq < 0 || event.data?.error !== undefined) return;
  if (event.type === 'tool/ptc-dispatch') {
    if (event.data?.name === 'ask_user_question' && event.data.isError === false) return 'ptc';
    return;
  }
  if (event.type !== 'tool/result' || event.surfaceOp !== 'append') return;
  const message = event.data?.message;
  if (message?.isError !== false || message.content?.length !== 1 || message.content[0]?.type !== 'text') return;
  // A direct result carries no tool name. Only the authorized record lookup
  // can distinguish an owned preview from an unrelated text result.
  if (typeof message.content[0].text === 'string') return 'direct';
}

// A visible turn node splits native process groups even if its component renders
// null. Admit only exact, verified event objects to the assembler, not guesses.
function installAskRecords(ctx, remote) {
  const owners = new WeakMap(), bindings = new Map();
  let disposed = false, scheduled = false, unregister;
  const definition = {
    kind: ASK_RECORD_KIND, target: 'chat',
    match(event) {
      const entry = owners.get(event);
      return entry ? { role: 'start', id: entry.kind + ':' + event.seq } : null;
    },
    start(_, match) { return owners.get(match.event); },
    update(context) { return context.state; },
    buildViewNode(context) {
      const entry = context.state;
      if (!entry?.row || !context.start) return null;
      return { key: context.key, kind: ASK_RECORD_KIND, id: context.id, target: 'chat',
        anchorSeq: context.start.event.seq, location: context.start.location,
        groupTree: 'turn', visibility: 'visible', data: entry };
    }
  };
  // The public registry replays loaded windows on definition changes. This
  // never feeds back into eventSource, which only tracks journal changes.
  function publish() {
    if (scheduled || disposed) return;
    scheduled = true;
    Promise.resolve().then(() => {
      scheduled = false;
      if (disposed) return;
      unregister?.();
      unregister = ctx.uiConversation.events.register(definition);
    });
  }
  function watch(binding) {
    const { sessionId, eventSource } = binding;
    const retain = ctx.sessions.retainInfo(sessionId);
    const grants = ASK_RECORD_ACCESS.map(path => ctx.remoteAccess.source('session', sessionId, path));
    const current = () => !disposed && bindings.has(binding) && ctx.sessions.binding(sessionId) === binding &&
      retain.getSnapshot().retainedFacets?.conversation > 0 && grants.every(g => g.getSnapshot() === true);
    let entries = new Map(), revision, stop;
    function clear() {
      for (const [event, entry] of entries) {
        if (owners.get(event) === entry) { owners.delete(event); publish(); }
        entry.row = undefined;
      }
      entries = new Map();
      revision = undefined;
    }
    async function query(page) {
      const epoch = entries, candidates = new Map();
      for (const { event } of page) {
        const kind = askRecordCandidate(event);
        if (!kind || epoch.has(event)) continue;
        epoch.set(event, { sessionId, kind });
        candidates.set(event.seq, event);
      }
      const seqs = [...candidates.keys()];
      for (let i = 0; i < seqs.length; i += 64) {
        if (epoch !== entries || !current()) return;
        const batch = seqs.slice(i, i + 64);
        try {
          const response = await remote.record({ action: 'record', sessionId, seqs: batch });
          if (epoch !== entries || !current()) return;
          if (!response?.ok || !Array.isArray(response.value)) continue;
          for (const row of response.value) {
            if (!batch.includes(row?.seq)) continue;
            const event = candidates.get(row.seq), entry = epoch.get(event);
            if (!entry || entry.kind !== row.kind || !Array.isArray(row.questions) || !row.questions.length) continue;
            entry.row = row;
            owners.set(event, entry);
            publish();
          }
        } catch { /* Without verified ownership only the Host renders the result. */ }
        finally {
          // Do not pin unrelated tool output in the conversation binding.
          for (const seq of batch) {
            const event = candidates.get(seq);
            if (!epoch.get(event)?.row) epoch.delete(event);
            candidates.delete(seq);
          }
        }
      }
    }
    function load() {
      if (!current()) return;
      const window = eventSource.getSnapshot();
      if (revision === window.revision) return;
      const incremental = revision !== undefined && revision + 1 === window.revision;
      revision = window.revision;
      if (incremental && window.change.kind !== 'replace') {
        if (['append', 'prepend'].includes(window.change.kind)) void query(window.change.entries);
        return;
      }
      clear();
      revision = window.revision;
      void query(window.entries);
    }
    function refresh(reset = false) {
      if (reset || !current()) { stop?.(); stop = undefined; clear(); }
      if (!stop && current()) { stop = eventSource.subscribe(load); load(); }
    }
    const releases = [retain, ...grants].map(source => source.subscribe(() => refresh()));
    const release = binding.ctx.effect(() => () => {
      bindings.delete(binding);
      for (const off of releases) off();
      stop?.(); clear();
    }, 'async-tools: ask record window');
    bindings.set(binding, { release, refresh });
    refresh();
  }
  const off = ctx.uiSession.provide({ resolve(binding) {
    if (!disposed && !bindings.has(binding)) watch(binding);
    return {};
  } });
  const reset = ctx.on('connection/reset', () => {
    for (const item of bindings.values()) item.refresh(true);
  });
  return () => {
    disposed = true;
    reset(); off(); unregister?.();
    for (const item of [...bindings.values()]) item.release();
  };
}

function AskRecordView(props) {
  const { node, sessionId, useAccess } = props;
  const session = useAccess('session/state'), events = useAccess('session/events');
  const read = useAccess(askPath('state')), record = useAccess(askPath('record'));
  // 与面板同源：订阅设置存储，界面语言改后记录卡随宿主重绘。
  const settingsLang = useUiLang(props.atsSettings);
  const t = props.atsSettings?.getSnapshot
    ? askTranslator(settingsLang, props.atsLocale)
    : makeTranslator(settingsLang, props.t);
  const row = node.data?.row;
  if (!session || !events || !read || !record || !row || node.data.sessionId !== sessionId || row.seq !== node.anchorSeq) return null;
  const h = React.createElement;
  const total = row.questions.length, answered = row.questions.filter(q => q.state === 'answered').length;
  const title = t('ask.record.title').replace('{总题数}', total).replace('{已答题数}', answered);
  return h('section', { className: 'ats-chat-note', 'data-ats-ask-record': row.seq,
    style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 } },
    h('details', null,
      h('summary', { style: { cursor: 'pointer' } }, h('strong', null, title),
        h('span', { style: { display: 'block' } }, t('ask.record.question').replace('{题目}', () => row.questions[0].question)),
        row.incomplete && h('span', { style: { display: 'block' } }, t('ask.record.incomplete')),
        answered < total && h('span', { style: { display: 'block' } }, t('ask.record.summary'))),
      row.questions.map(q => {
        const option = index => {
          const o = q.options[index];
          return h('div', { key: index }, `${index + 1}. ${o.label}`, o.description && ` — ${o.description}`);
        };
        const ambiguous = q.selected.some(index => q.options.some((o, j) => !q.selected.includes(j) &&
          o.label === q.options[index].label && (o.description ?? '') !== (q.options[index].description ?? '')));
        return h('div', { key: q.id, style: { marginBlock: '0.65em' } },
          h('strong', null, q.id, ' · ', q.header ? q.header + ' · ' : null,
            t('ask.record.question').replace('{题目}', () => q.question)),
          q.detail && h('div', { style: { whiteSpace: 'pre-wrap' } }, q.detail),
          q.options.length > 0 && h('div', null, t('ask.record.options'), q.options.map((_, index) => option(index))),
          q.selected.length > 0 && h('div', null, h('strong', null, t('ask.record.selected')), q.selected.map(option)),
          ambiguous && h('div', null, t('ask.record.duplicate')),
          !row.incomplete && q.custom && h('div', null, t('ask.record.custom').replace('{回答}', () => q.custom)),
          row.incomplete && q.state === 'answered' && h('div', null, t('ask.record.incomplete')),
          q.state !== 'answered' && h('div', null, t('ask.record.' + q.state)));
      })));
}

var asyncToolsMessageDefinition = {
  kind: "async-tools-message",
  target: "chat",
  match: function (event) {
    if (event === null || typeof event !== "object") return null;
    if (event.type !== "user/message") return null;
    var data = event.data;
    if (data === null || typeof data !== "object") return null;
    var source = data.source;
    if (source === null || typeof source !== "object" || source.kind !== "dsh-async-tools") return null;
    return { id: String(data.id !== undefined && data.id !== null ? data.id : ""), role: "start", exclusive: true };
  },
  start: function (context, match) {
    var event = match.event;
    var data = event.data !== null && typeof event.data === "object" ? event.data : {};
    return {
      seq: event.seq,
      time: event.time,
      id: data.id,
      content: data.content,
      source: data.source
    };
  },
  update: function (context) { return context.state; },
  buildViewNode: function (context) {
    if (context.state === undefined || context.state === null) return null;
    var location = context.start !== undefined && context.start !== null && context.start.location !== undefined
      ? context.start.location
      : (context.matches !== undefined && context.matches.length > 0 && context.matches[0].location !== undefined
        ? context.matches[0].location : { kind: "unresolved" });
    return {
      key: context.key,
      kind: "async-tools-message",
      id: context.id,
      target: "chat",
      anchorSeq: context.state.seq,
      location: location,
      groupTree: "turn",
      visibility: "visible",
      data: context.state
    };
  }
};

function asyncWorkflowStartState(event) {
  var data = event.data !== null && typeof event.data === "object" ? event.data : {};
  return {
    name: typeof data.name === "string" ? data.name : "",
    agents: [],
    activity: [],
    stopReason: undefined,
    ended: false,
    extras: {}
  };
}

function asyncWorkflowUpdateState(state, event) {
  var data = event.data !== null && typeof event.data === "object" ? event.data : {};
  var next = {
    name: state.name,
    agents: state.agents.slice(),
    activity: state.activity.slice(),
    stopReason: state.stopReason,
    ended: state.ended,
    extras: state.extras
  };
  if (event.type === "tool-workflow/agent-start") {
    var startAgent = {
      seq: data.seq,
      label: typeof data.label === "string" ? data.label : "",
      outcome: undefined
    };
    next.agents.push(startAgent);
    next.activity.push({ type: "agent-start", seq: data.seq, childId: data.childId, label: startAgent.label });
    return next;
  }
  if (event.type === "tool-workflow/agent-end") {
    var label = "";
    next.agents = next.agents.map(function (agent) {
      if (agent.seq === data.seq) { label = agent.label; return { seq: agent.seq, label: agent.label, outcome: data.outcome }; }
      return agent;
    });
    next.activity.push({ type: "agent-end", seq: data.seq, label: label, outcome: data.outcome });
    return next;
  }
  if (event.type === "tool-workflow/run-end") {
    var extras = {};
    for (var key in state.extras) {
      if (Object.prototype.hasOwnProperty.call(state.extras, key)) extras[key] = state.extras[key];
    }
    for (var field in data) {
      if (!Object.prototype.hasOwnProperty.call(data, field)) continue;
      if (field === "runId" || field === "asyncTools" || field === "stopReason") continue;
      extras[field] = data[field];
    }
    next.stopReason = data.stopReason;
    next.ended = true;
    next.extras = extras;
    return next;
  }
  return next;
}

var asyncWorkflowRunDefinition = {
  kind: "async-workflow-run",
  target: "chat",
  match: function (event) {
    if (event === null || typeof event !== "object") return null;
    var type = event.type;
    if (type !== "tool-workflow/run-start" && type !== "tool-workflow/agent-start"
      && type !== "tool-workflow/agent-end" && type !== "tool-workflow/run-end") return null;
    var data = event.data;
    if (data === null || typeof data !== "object" || data.asyncTools !== true) return null;
    if (data.runId === undefined || data.runId === null) return null;
    return {
      id: String(data.runId),
      role: type === "tool-workflow/run-start" ? "start" : "update",
      exclusive: true
    };
  },
  start: function (context, match) { return asyncWorkflowStartState(match.event); },
  update: function (context, match) { return asyncWorkflowUpdateState(context.state, match.event); },
  buildViewNode: function (context) {
    if (context.state === undefined || context.state === null) return null;
    var location = context.start !== undefined && context.start !== null && context.start.location !== undefined
      ? context.start.location
      : (context.matches !== undefined && context.matches.length > 0 && context.matches[0].location !== undefined
        ? context.matches[0].location : { kind: "unresolved" });
    return {
      key: context.key,
      kind: "async-workflow-run",
      id: context.id,
      target: "chat",
      anchorSeq: context.start !== undefined && context.start !== null ? context.start.event.seq : undefined,
      location: location,
      visibility: "visible",
      data: context.state
    };
  }
};

function asyncRawDetail(value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    var text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch (error) {
    return String(value);
  }
}

function asyncWorkflowErrorDetail(extras) {
  if (extras === null || typeof extras !== "object") return "";
  var candidates = ["error", "reason", "message", "errorMessage", "detail"];
  for (var i = 0; i < candidates.length; i += 1) {
    var value = extras[candidates[i]];
    if (typeof value === "string" && value !== "") return value;
    if (value !== null && typeof value === "object") {
      if (typeof value.message === "string" && value.message !== "") return value.message;
      if (typeof value.reason === "string" && value.reason !== "") return value.reason;
      var raw = asyncRawDetail(value);
      if (raw !== "") return raw;
    }
  }
  return "";
}

function asyncWorkflowResultDetail(extras) {
  if (extras === null || typeof extras !== "object") return "";
  var keys = ["result", "value", "resultText"];
  for (var i = 0; i < keys.length; i += 1) {
    if (Object.prototype.hasOwnProperty.call(extras, keys[i])) {
      var value = extras[keys[i]];
      if (value === undefined) return "";
      return asyncRawDetail(value);
    }
  }
  return "";
}

function asyncWorkflowRunNoteOf(t, data) {
  var lines = [];
  var starts = new Map();
  var children = new Set();
  var complete = true;
  var activity = Array.isArray(data.activity) ? data.activity : [];
  for (var i = 0; i < activity.length; i += 1) {
    var item = activity[i];
    if (item === null || typeof item !== "object") continue;
    if (item.type === "agent-start") {
      if (!Number.isSafeInteger(item.seq) || item.seq < 1 || typeof item.childId !== "string" || !item.childId) complete = false;
      else if (starts.get(item.seq) === item.childId) continue;
      else if (starts.has(item.seq) || children.has(item.childId)) complete = false;
      else { starts.set(item.seq, item.childId); children.add(item.childId); }
      var seqText = item.seq !== undefined && item.seq !== null ? String(item.seq) : "";
      var label = typeof item.label === "string" ? item.label : "";
      lines.push(label !== ""
        ? t("workflow.agentStartNamed").replace("{序号}", seqText).replace("{名称}", label)
        : t("workflow.agentStart").replace("{序号}", seqText));
    } else if (item.type === "agent-end") {
      if (!starts.has(item.seq)) complete = false;
      var endSeq = item.seq !== undefined && item.seq !== null ? String(item.seq) : "";
      lines.push(t("workflow.agentEnd").replace("{序号}", endSeq)
        .replace("{状态}", asyncWorkflowOutcomeLabel(t, item.outcome)));
    }
  }
  var extras = data.extras !== null && typeof data.extras === "object" ? data.extras : {};
  var stopReason = data.stopReason;
  if (stopReason !== undefined && stopReason !== null) {
    if (stopReason === "completed") {
      var started = starts.size;
      starts.forEach(function (_, seq) { if (seq > started) complete = false; });
      lines.push(!complete || extras.confirmedStarts !== started ? t("workflow.finished")
        : started === 1 ? t("workflow.completedOne") : t("workflow.completed").replace("{数量}", String(started)));
      if (extras.resultMissing === true || extras.resultState === "missing" || extras.noValue === true) {
        lines.push(t("workflow.noValue"));
      } else if (extras.resultUnserializable === true || extras.resultState === "unserializable"
        || extras.unserializable === true) {
        lines.push(t("workflow.unserializable"));
      } else {
        var resultDetail = asyncWorkflowResultDetail(extras);
        if (resultDetail !== "") lines.push(resultDetail);
      }
    } else if (stopReason === "cancelled") {
      if (extras.stopRequested === true || extras.requestedStop === true) {
        lines.push(t("workflow.stopRequested"));
        lines.push(t("workflow.stopped"));
      } else {
        lines.push(t("workflow.stopped"));
      }
    } else if (stopReason === "error" || stopReason === "failed") {
      lines.push(t("workflow.failed"));
      if (extras.agentLimit === true) lines.push(t("workflow.agentLimit"));
    } else {
      lines.push(t("workflow.unknownStop").replace("{状态码}", String(stopReason)));
    }
  }
  if (extras.replayIncomplete === true || extras.replayWarning === true
    || (typeof extras.replayWarning === "string" && extras.replayWarning !== "")) {
    lines.push(t("workflow.replayWarning"));
  }
  var name = typeof data.name === "string" ? data.name : "";
  return {
    title: name !== "" ? t("workflow.title").replace("{名称}", name) : "",
    lines: lines,
    rawError: [asyncWorkflowErrorDetail(extras), extras.errorCode].filter(Boolean).join("\n")
  };
}

function AsyncToolsMessageNodeView(props) {
  var uiLang = useUiLang(props.atsSettings);
  var t = makeTranslator(uiLang, props.t);
  var data = props.node !== undefined && props.node !== null
    && props.node.data !== undefined && props.node.data !== null ? props.node.data : {};
  var source = data.source !== undefined ? data.source : data;
  var note = asyncChatNoteOf(t, source);
  if (note === null) note = { title: t("msg.update"), lines: [] };
  var questionNotice = note.kind === "ask-status" || note.kind === "late" || note.kind === "reminder";
  var contentText = questionNotice && typeof source?.text === "string" ? source.text
    : note.kind === "reminder" ? "" : asyncContentTextOf(data.content);
  if (contentText !== "" && note.kind === "late" && note.title !== "") {
    // 服务端迟到通知正文首行是 Agent 共用的事实标题（题号进入正文，语言随
    // agentLang）；界面已单独渲染折叠标题，这里去掉重复首行，正文其余事实保持不变。
    var contentParts = contentText.split(/\r?\n/);
    var sourceForNumber = source !== null && typeof source === "object" ? source : {};
    var numberForTitle = sourceForNumber.questionNumber !== undefined ? sourceForNumber.questionNumber
      : sourceForNumber.questionId !== undefined ? sourceForNumber.questionId
        : sourceForNumber.number !== undefined ? sourceForNumber.number : "";
    var titleKey = note.skip ? "ask.late.skipTitle" : "ask.late.title";
    var duplicateTitles = [note.title];
    for (var dictIndex = 0; dictIndex < 2; dictIndex += 1) {
      var dictRow = DICTIONARIES[dictIndex === 0 ? "zh" : "en"];
      if (dictRow !== null && dictRow !== undefined && typeof dictRow[titleKey] === "string") {
        duplicateTitles.push(dictRow[titleKey].replace("{题号}", () => String(numberForTitle)));
      }
    }
    if (contentParts.length > 1 && duplicateTitles.indexOf(contentParts[0]) >= 0) {
      contentText = contentParts.slice(1).join("\n");
    }
  }
  var lines = contentText !== "" ? [contentText] : note.lines;
  if (lines.length === 0) {
    var summary = source !== null && typeof source === "object" ? asyncSourceText(source.summary) : "";
    if (summary !== "") lines = [summary];
  }
  if (note.kind === "reminder" && lines.length === 1 && lines[0] === note.title) lines = [];
  return React.createElement("div", {
    className: "ats-chat-note", "data-ats-message": "true", "data-ats-message-kind": "async-tools-message"
  },
    note.title ? React.createElement("div", { className: "ats-chat-note-title" }, note.title) : null,
    lines.length === 0 ? null : React.createElement("div", { className: "ats-chat-note-body" },
      lines.map(function (line, index) {
        return React.createElement("p", { key: index }, line);
      })));
}

function AsyncWorkflowRunNodeView(props) {
  var uiLang = useUiLang(props.atsSettings);
  var t = makeTranslator(uiLang, props.t);
  var data = props.node !== undefined && props.node !== null
    && props.node.data !== undefined && props.node.data !== null ? props.node.data : {};
  var note = asyncWorkflowRunNoteOf(t, data);
  if (note.title === "" && note.lines.length === 0) return null;
  return React.createElement("section", {
    className: "ats-workflow-run", "data-ats-workflow": "true"
  },
    note.title === "" ? null : React.createElement("div", { className: "ats-workflow-run-title" }, note.title),
    note.lines.length === 0 ? null : React.createElement("div", { className: "ats-workflow-run-body" },
      note.lines.map(function (line, index) {
        return React.createElement("p", { key: index, className: "ats-workflow-run-line", style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, line);
      })),
    !note.rawError ? null : React.createElement("details", null,
      React.createElement("summary", null, t("workflow.originalError")),
      React.createElement("pre", { style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, note.rawError)));
}

function asyncWorkflowToolMetaOf(block) {
  var meta;
  if (block !== null && typeof block === "object" && block.args !== null && block.args !== undefined) {
    try {
      if (typeof block.args.value === "function") meta = block.args.value("meta");
    } catch (error) { meta = undefined; }
    if (meta === undefined && typeof block.args.text === "function") {
      var rawText = block.args.text("meta");
      if (typeof rawText === "string" && rawText !== "") {
        try { meta = JSON.parse(rawText); } catch (error) { meta = undefined; }
      }
    }
  }
  if ((meta === undefined || meta === null) && block !== null && typeof block === "object") {
    var rawCall = block.call !== null && block.call !== undefined && typeof block.call.argsRaw === "string"
      ? block.call.argsRaw : typeof block.argsRaw === "string" ? block.argsRaw : "";
    if (rawCall !== "") {
      try {
        var parsed = JSON.parse(rawCall);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed.meta;
      } catch (error) { meta = undefined; }
    }
  }
  if (block !== null && typeof block === "object") {
    var argsObject = block.args !== null && typeof block.args === "object" && !Array.isArray(block.args)
      && typeof block.args.value !== "function" && typeof block.args.text !== "function"
      ? block.args
      : (block.call !== null && block.call !== undefined && block.call.args !== null
        && typeof block.call.args === "object" && !Array.isArray(block.call.args)
        && typeof block.call.args.value !== "function" ? block.call.args : undefined);
    if (argsObject !== undefined && argsObject.meta !== null && typeof argsObject.meta === "object"
      && !Array.isArray(argsObject.meta)) meta = argsObject.meta;
  }
  if (meta !== null && typeof meta === "object" && !Array.isArray(meta)) return meta;
  return {};
}

function asyncWorkflowToolRawArgsOf(block) {
  if (block === null || typeof block !== "object") return "";
  if (typeof block.argsRaw === "string" && block.argsRaw !== "") return block.argsRaw;
  if (block.call !== null && block.call !== undefined && typeof block.call.argsRaw === "string"
    && block.call.argsRaw !== "") return block.call.argsRaw;
  if (block.call !== null && block.call !== undefined && block.call.args !== null
    && block.call.args !== undefined && typeof block.call.args !== "function") {
    try {
      var callArgs = block.call.args;
      if (typeof callArgs === "object" && typeof callArgs.value !== "function"
        && typeof callArgs.text !== "function") return JSON.stringify(callArgs, null, 2);
    } catch (error) { /* 参数不可序列化时不展示原文 */ }
  }
  return "";
}

function AsyncWorkflowToolRow(props) {
  var uiLang = useUiLang(props.atsSettings);
  var t = makeTranslator(uiLang, props.t);
  // 宿主工具卡文案（row.*、tool.title.generic）位于 conversation 命名空间；
  // props.t 绑定的是本插件 settings.async-tools 命名空间，不能用于宿主的键。
  var hostT = typeof props.atsHostT === "function" ? props.atsHostT
    : (typeof props.t === "function" ? props.t : t);
  var block = props.block !== null && props.block !== undefined ? props.block : {};
  var meta = asyncWorkflowToolMetaOf(block);
  var name = typeof meta.name === "string" ? meta.name : "";
  var description = typeof meta.description === "string" ? meta.description : "";
  var phase = props.phase === "result" || props.phase === "start" || props.phase === "preparing"
    ? props.phase
    : (block.kind === "tool-result" || block.phase === "result" ? "result"
      : (block.phase === "preparing" ? "preparing" : "start"));
  var isResult = phase === "result";
  var title = name !== "" ? t("workflow.title").replace("{名称}", name) : hostT("tool.title.generic");
  var resultText = isResult ? asyncContentTextOf(block.content) : "";
  var errorText = "";
  if (isResult && block.error !== null && typeof block.error === "object") {
    errorText = asyncRawDetail(block.error);
  } else if (isResult && typeof block.error === "string") {
    errorText = block.error;
  }
  var outputText = resultText;
  if (isResult && block.isError === true && errorText !== "" && errorText !== resultText) {
    outputText = resultText === "" ? errorText : resultText + "\n" + errorText;
  } else if (isResult && resultText === "" && errorText !== "") {
    outputText = errorText;
  }
  var rawArgsText = asyncWorkflowToolRawArgsOf(block);
  var interrupted = isResult && block.error !== null && typeof block.error === "object"
    && block.error.code === "interrupted";
  var stateText = phase === "preparing" ? hostT("row.preparing")
    : phase === "start" ? hostT("row.running")
      : interrupted ? hostT("row.stopped")
        : block.isError === true ? hostT("row.failed") : "";
  var summaryText = description;
  if (isResult && block.isError === true && outputText !== "") {
    summaryText = outputText.split(/\r?\n/)[0];
  }
  var openState = React.useState(false);
  var open = openState[0];
  var setOpen = openState[1];
  var expandable = rawArgsText !== "" || outputText !== "";
  var headChildren = [
    React.createElement("span", { key: "title", className: "ats-tool-row-title" }, title),
    summaryText !== "" ? React.createElement("span", { key: "summary", className: "ats-tool-row-summary" }, summaryText) : null,
    stateText !== "" ? React.createElement("span", { key: "state", className: "ats-tool-row-state" }, stateText) : null
  ];
  var inspect = typeof props.inspect === "function" ? React.createElement("button", {
    key: "inspect",
    type: "button",
    className: "ats-tool-row-inspect",
    "aria-label": hostT("row.inspect"),
    onClick: function (event) {
      if (event !== null && event !== undefined && typeof event.stopPropagation === "function") {
        event.stopPropagation();
      }
      props.inspect();
    }
  }, hostT("row.inspect")) : null;
  var row;
  if (expandable) {
    row = React.createElement("button", {
      type: "button",
      className: "ats-tool-row-head",
      "aria-expanded": open ? "true" : "false",
      onClick: function () { setOpen(!open); }
    }, headChildren);
  } else {
    row = React.createElement("div", { className: "ats-tool-row-head" }, headChildren);
  }
  var body = null;
  if (expandable && open) {
    var parts = [];
    if (rawArgsText !== "") {
      parts.push(React.createElement("div", { key: "input-label", className: "ats-tool-row-io-label" }, hostT("row.input")));
      parts.push(React.createElement("pre", { key: "input", className: "ats-tool-row-pre" }, rawArgsText));
    }
    if (outputText !== "") {
      parts.push(React.createElement("div", { key: "output-label", className: "ats-tool-row-io-label" }, hostT("row.output")));
      parts.push(React.createElement("p", { key: "output", className: "ats-tool-row-output" }, outputText));
    }
    body = React.createElement("div", { className: "ats-tool-row-body" }, parts);
  }
  var head = inspect === null ? row : React.createElement("div", { className: "ats-tool-row-line" }, row, inspect);
  return React.createElement("div", {
    className: "ats-tool-row", "data-ats-tool": "async_workflow", "data-inspect-scope": "true"
  }, head, body);
}

var inject = ["slots", "locale", "configForms", "remote", "uiSession", "uiConversation", "sessions", "remoteAccess", "conversation"];
function apply(ctx) {
  ctx.effect(function () {
    return ctx.locale.register(NS, DICTIONARIES);
  }, "async-tools: dictionaries");
  var settingsRuntime = createSettingsRuntime();
  var conversationT = typeof ctx.locale.bind === "function" ? ctx.locale.bind("conversation") : undefined;
  // ── 会话消息与工作流活动记录：ConversationNode 定义 + 聊天节点视图 ───────────
  // 0.3.0 宿主把非 source.kind==='user' 的 user/message 归为 context 节点，不会触发
  // conversation.chat.user.before；本包用 exclusive 节点定义接管自己的记录，并注册
  // 同名 keyed 视图。宿主 workflow-run 对非本包记录保留。
  if (ctx.uiConversation !== undefined && ctx.uiConversation !== null
    && ctx.uiConversation.events !== undefined && ctx.uiConversation.events !== null
    && typeof ctx.uiConversation.events.register === "function") {
    ctx.effect(function () {
      return ctx.uiConversation.events.register(asyncToolsMessageDefinition);
    }, "async-tools: chat message definition");
    ctx.effect(function () {
      return ctx.uiConversation.events.register(asyncWorkflowRunDefinition);
    }, "async-tools: workflow run definition");
  }
  if (ctx.slots !== undefined && ctx.slots !== null && typeof ctx.slots.inject === "function") {
    ctx.slots.inject("conversation.chat.node", function () {
      return ctx.slots.register({
        name: "conversation.chat.node",
        key: "async-tools-message",
        locale: NS,
        inject: function () { return { atsSettings: settingsRuntime.store }; }
      }, AsyncToolsMessageNodeView);
    });
    ctx.slots.inject("conversation.chat.node", function () {
      return ctx.slots.register({
        name: "conversation.chat.node",
        key: "async-workflow-run",
        locale: NS,
        inject: function () { return { atsSettings: settingsRuntime.store }; }
      }, AsyncWorkflowRunNodeView);
    });
    // async_workflow 工具卡：宿主工具卡没有专门标题，用 5.7.9 文案替换通用行。
    ctx.slots.inject("tool.call.toolview", function () {
      return ctx.slots.register({
        name: "tool.call.toolview",
        key: "async_workflow",
        locale: NS,
        inject: function () { return { atsSettings: settingsRuntime.store, atsHostT: conversationT }; }
      }, AsyncWorkflowToolRow);
    });
  }
  // ── 预设功能绑定与两个状态模型（需求 9.4.2／5.7.4／3.6.2）：目录模型 + 动态注入 + 变更通知 ────────────
  // inject 清单**不加** `remote.agentPresets`——把该服务声明为必需依赖（inject
  // 硬性等待）会让服务缺席的部署整卡不装。改为设置卡 whileServed 条件内
  // **动态注入**（与 ask 座位同一成例）：
  // 服务在场 → catalog.attach 触发首读；永不到场 → 停在 error 态（服务缺席
  // 文案＋重试），设置卡与其余字段不受影响，已存绑定仍可查看与取消。
  var presetCatalog = createPresetCatalog();

  // 设置保存出口的服务代理（动态注入取得；根 ctx.remote 的属性访问受省略
  // 注入规则约束，不能直接在保存时读 `ctx.remote['async-tools-settings']`）。
  var settingsRemoteHolder = { current: null };
  // 宿主设置描述的动态注入代理（设置冲突后立即重读当前生效值；缺席时仅依赖
  // 宿主文档事件刷新）。
  var hostSettingsDescribeHolder = { current: null };
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      var fiber = ctx.inject(["remote.settings"], function (scope) {
        hostSettingsDescribeHolder.current = scope.remote.settings;
        return function () {
          if (hostSettingsDescribeHolder.current === scope.remote.settings) {
            hostSettingsDescribeHolder.current = null;
          }
        };
      });
      return function () {
        if (fiber !== null && typeof fiber.dispose === "function") fiber.dispose();
        fiber = null;
        hostSettingsDescribeHolder.current = null;
      };
    });
  }, "async-tools: host settings refresh");
  function refreshHostSettingsAfterConflict() {
    var remoteSettings = hostSettingsDescribeHolder.current;
    if (remoteSettings === null || remoteSettings === undefined
      || typeof remoteSettings.describe !== "function") return undefined;
    return Promise.resolve().then(function () {
      return remoteSettings.describe();
    }).then(function (response) {
      var view = response !== null && response !== undefined && response.ok === true
        ? response.value
        : (response !== null && response !== undefined && response.ok === undefined
          && Array.isArray(response.namespaces) ? response : undefined);
      if (view === null || view === undefined || !Array.isArray(view.namespaces)) return;
      var nsView = null;
      for (var i = 0; i < view.namespaces.length; i += 1) {
        if (view.namespaces[i] !== null && view.namespaces[i] !== undefined
          && view.namespaces[i].ns === ENTRY) {
          nsView = view.namespaces[i];
          break;
        }
      }
      if (nsView === null) return;
      var face = ctx.configForms !== undefined && ctx.configForms !== null
        && typeof ctx.configForms.describe === "function" ? ctx.configForms.describe() : null;
      if (face !== null && face !== undefined && typeof face.acceptView === "function") {
        face.acceptView(nsView);
      }
      return nsView;
    }, function () { /* 宿主刷新失败时保持原错误反馈 */ });
  }
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      // fiber 生命周期（ACCEPT-CLIENT-INJECT-01 设计 §5.3）：`ctx.inject` 同步
      // 返回 fiber 本体——返回值即句柄，不经 `then` 解包（其 resolve 值不是
      // 清理函数）；退出清理＝`fiber.dispose()` 一次并置空（pending 也可
      // dispose，迟到完成由此覆盖），重服务/断连由 fiber 内部重估。注入回调
      // 自身返回清理函数：清空目录持有的服务引用，服务实现变化（fiber 先拆
      // 旧 episode、清理跑后重跑回调）时目录不留陈旧代理。
      var fiber = ctx.inject(["remote.agentPresets"], function (scope) {
        presetCatalog.attach(scope.remote.agentPresets);
        return function () { presetCatalog.detach(); };
      });
      return function () {
        if (fiber !== null && typeof fiber.dispose === "function") fiber.dispose();
        fiber = null;
      };
    });
  }, "async-tools: preset catalog service");
  // 预设声明和插件装载都可能改变目录及各预设的工具供应。
  ctx.effect(function () {
    return subscribePresetChanges(ctx, function () {
      refreshSettingsStatus(presetCatalog, settingsRuntime);
    });
  }, "async-tools: preset catalog notices");

  // 宿主行在服务这个命名空间之前不注册卡片（部署无痕语义）。
  // keyed 槽：register options 必须带 `key`（缺 key 抛错）；bundle 槽的键 = **包名**。
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      return ctx.slots.inject("plugins.bundle.config", function () {
        return ctx.slots.register({
          name: "plugins.bundle.config",
          key: PACKAGE_NAME,
          locale: NS
        }, makeBundleCard(ctx, presetCatalog, settingsRuntime, function () {
          return settingsRemoteHolder.current;
        }, refreshHostSettingsAfterConflict));
      });
    });
  }, "async-tools: plugins.bundle.config section");

  // ── 提问接管（需求 §4.2）：remote 命名空间挂载 + 待答模型 + 面板槽位 ──────────
  // $mount 纯客户端：只装本地命名空间与描述符，不向宿主登记 strict
  // 定义，宿主侧 SRC 回退照常认领 `AskTakeoverService`。挂载失败丢待答界面
  // 与装配状态，不拖垮设置卡（catch 后 stderr 一行，模块照常装载）。
  // 自 mount 的命名空间**不能**直接读
  // `ctx.remote[ns]`——运行时按 inject 清单放行属性访问（"cannot get property
  // without inject"），voice-input 的成例是 `$mount` 完成后**动态**
  // `ctx.inject(['remote.' + 命名空间], …)` 拿命名空间代理。
  var askMount = ctx.remote.$mount(ASK_REMOTE);
  askMount.catch(function (error) {
    (window.console && window.console.error) && window.console.error("[dsh-async-tools] host remote namespaces mount failed", error);
  });
  // 模块卸载时撤下命名空间（可逆卸载，需求 §7.2；seats 的处置在 seats 自己的 effect 里）。
  ctx.effect(function () {
    return function () {
      askMount.then(function (dispose) { dispose(); }, function () {});
    };
  }, "async-tools: ask remote namespace");

  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: ASK_RECORD_KIND, locale: NS,
    inject: () => ({ atsSettings: settingsRuntime.store, atsLocale: ctx.locale })
  }, AskRecordView));
  ctx.effect(() => {
    let cancelled = false, fiber;
    askMount.then(() => {
      if (cancelled) return;
      fiber = ctx.inject(['remote.' + ASK_NAMESPACE], scope =>
        installAskRecords(scope, scope.remote[ASK_NAMESPACE]));
    }, () => {});
    return () => { cancelled = true; fiber?.dispose(); };
  }, 'async-tools: ask records');

  const page = {};
  ctx.effect(() => observeAskInput(page), 'async-tools: question input activity');
  function wireAskPanel(ctx, remoteNs) {
    const ask = createAskModel(ctx, remoteNs, page, settingsRuntime.store);
    let dispose;
    try {
      dispose = ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock', id: PACKAGE_NAME, order: 30, locale: NS, inject: () => ({ ask })
      }, AskPanel));
    } catch (error) { ask.dispose(); throw error; }
    return () => { dispose(); ask.dispose(false); };
  }
  ctx.effect(() => askDropAllDrafts, 'async-tools: clear tab data on unload');
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      let fiber, cancelled = false;
      Promise.resolve(askMount).then(function () {
        if (cancelled) return;
        fiber = ctx.inject(["remote." + ASK_NAMESPACE], scope => {
          // 由当前注入周期持有面板。依赖撤回和插件卸载都由 Cordis 释放一次。
          if (cancelled) return;
          return wireAskPanel(ctx, scope.remote[ASK_NAMESPACE]);
        });
        if (fiber && typeof fiber.catch === "function") {
          fiber.catch(function (error) {
            (window.console && window.console.error) && window.console.error("[dsh-async-tools] ask panel inject failed", error);
          });
        }
      }).catch(function (error) {
        // 外层（$mount 失败 / inject 抛错）不得静默——待答界面消失必须有人在控制台看见。
        (window.console && window.console.error) && window.console.error("[dsh-async-tools] ask panel wiring failed", error);
      });
      return function () {
        cancelled = true;
        if (fiber && typeof fiber.dispose === "function") fiber.dispose();
        fiber = null;
      };
    });
  }, "async-tools: ask takeover panel");

  // 保存成功时采用设置服务的回执；保存未确认时由卡片主动重读。
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      var fiber = ctx.inject(["remote." + SETTINGS_NAMESPACE], function (scope) {
        settingsRemoteHolder.current = scope.remote[SETTINGS_NAMESPACE];
        settingsRuntime.attach(scope.remote[SETTINGS_NAMESPACE]);
        return function () {
          settingsRuntime.detach();
          settingsRemoteHolder.current = null;
        };
      });
      return function () {
        if (fiber !== null && typeof fiber.dispose === "function") fiber.dispose();
        fiber = null;
      };
    });
  }, "async-tools: settings runtime state service");
  ctx.effect(function () {
    var disposers = [
      ctx.remote.$on("settings/document-updated", function (ns) {
        if (ns !== "async-tools-host" && ns !== "dsh-async-tools") return;
        settingsRuntime.load();
      })
    ];
    return function () {
      for (var i = 0; i < disposers.length; i += 1) disposers[i]();
    };
  }, "async-tools: settings runtime notices");
}

var name = PACKAGE_NAME;

module.exports = {
  name: name,
  inject: inject,
  apply: apply,
  formatSeconds: formatSeconds,
  draftReadout: draftReadout,
  composeHint: composeHint,
  makeBundleCard: makeBundleCard,
  makeTranslator: makeTranslator,
  uiLangOf: uiLangOf,
  enumFieldSpec: enumFieldSpec,
  flagFieldSpec: flagFieldSpec,
  presetBindingFieldSpec: presetBindingFieldSpec,
  decodeBoundDraft: decodeBoundDraft,
  normalizeGuidanceTools: normalizeGuidanceTools,
  decodeGuidanceDraft: decodeGuidanceDraft,
  guidanceToolsProblem: guidanceToolsProblem,
  GuidanceToolsBlock: GuidanceToolsBlock,
  asyncChatNoteOf: asyncChatNoteOf,
  asyncContentTextOf: asyncContentTextOf,
  asyncToolsMessageDefinition: asyncToolsMessageDefinition,
  asyncWorkflowRunDefinition: asyncWorkflowRunDefinition,
  asyncWorkflowRunNoteOf: asyncWorkflowRunNoteOf,
  AsyncToolsMessageNodeView: AsyncToolsMessageNodeView,
  AsyncWorkflowRunNodeView: AsyncWorkflowRunNodeView,
  AsyncWorkflowToolRow: AsyncWorkflowToolRow,
  AsyncChatNoteView: AsyncChatNoteView,
  makeSpecs: makeSpecs,
  FieldShell: FieldShell,
  resolveCopy: resolveCopy,
  createCardModel: createCardModel,
  settingsLayerOf: settingsLayerOf,
  createPresetCatalog: createPresetCatalog,
  PresetBindingBlock: PresetBindingBlock,
  createAskModel: createAskModel,
  AskPanel: AskPanel,
  AskItem: AskItem,
  AtsAskInteraction: AtsAskInteraction,
  formatDeadline: formatDeadline,
  askTranslator: askTranslator,
  resolveAskLang: resolveAskLang,
  ASK_REMOTE: ASK_REMOTE,
  ASK_NAMESPACE: ASK_NAMESPACE,
  ASK_SERVICE_KEY: ASK_SERVICE_KEY,
  askMoreBelow: askMoreBelow,
  ASK_CSS: ASK_CSS,
  ASK_WAIT_ICON_MS: ASK_WAIT_ICON_MS,
  ASK_UNCONFIRMED_HINT_MS: ASK_UNCONFIRMED_HINT_MS,

  ASK_RECONNECTED_MIN_MS: ASK_RECONNECTED_MIN_MS,
  /** 字段壳、自绘控件与预设条目样式表原文（同 ASK_CSS 成例，供浏览器外
   *  解析规则声明表：钉住停用行的换行、说明独占整行与长标识折行）。 */
  ENUM_CSS: ENUM_CSS,
  passthroughCodec: passthroughCodec,
  DICTIONARIES: DICTIONARIES,
  FIELDS: FIELDS,
  /** 设置组顺序、默认开合与字段归属。 */
  FIELD_GROUPS: FIELD_GROUPS,
  /** 工作指引与工具的 16 条纪律 ID（注入序；与需求 5.7.13 表行一致）。 */
  GUIDANCE_IDS: GUIDANCE_IDS,
  /** 运行时设置状态模型工厂（READOUT-01；重读不清值、在途合并补读）。 */
  createSettingsRuntime: createSettingsRuntime,
  SETTINGS_NAMESPACE: SETTINGS_NAMESPACE,
  SETTINGS_SERVICE_KEY: SETTINGS_SERVICE_KEY,
  /** 对账项：与 `lib/budget-limits.js` 同值。 */
  MS_FIELD_LIMIT: MS_FIELD_LIMIT,  RESULT_CHARS_LIMIT: RESULT_CHARS_LIMIT,
  ASK_TIMEOUT_LIMIT: ASK_TIMEOUT_LIMIT,
  ASK_EXTEND_LIMIT: ASK_EXTEND_LIMIT,
  FIELD_MAX: FIELD_MAX,
  FIELD_MIN: FIELD_MIN,
  /** 设计 §5.4 对账项：与 `lib/budget-limits.js` 的 CHAIN_INEQUALITIES 同组。 */
  CHAIN_PAIRS: CHAIN_PAIRS,
  /** 设计 §5.4 对账项：链式字段与数值字段的 schema 默认值（与 resolveConfig({}) 对账）。 */
  SCHEMA_DEFAULTS: SCHEMA_DEFAULTS,
  /** CFG-STARTUP-RECOVERY-022：全部 22 字段的出厂默认（nextValue/clientIssues 基座）。 */
  FIELD_DEFAULTS: FIELD_DEFAULTS,
  /** 页面侧判据（设计 §5.6；与服务端判据源同判据的客户端副本）。 */
  clientIssues: clientIssues,
  /** 阻止保存字段清单（草稿非法 ∪ 下一值仍不合法；顺序 = FIELDS）。 */
  blockingKeysOf: blockingKeysOf,
  /** 批准原文的坏原值渲染（`JSON.stringify`，字符串带引号）。 */
  rawDisplayText: rawDisplayText,
  boundedNumberSpec: boundedNumberSpec,
  pairViolated: pairViolated,
  chainHitOf: chainHitOf,
  /** 设计 §5.4 清空侧预判接线（UI-CLEAR-03）：官方快照 base 层的投影面。 */
  projectCardState: projectCardState,
  LANG_KEYS: LANG_KEYS,
  ENTRY: ENTRY,
  PACKAGE_NAME: PACKAGE_NAME,
  formatSeconds: formatSeconds,
  draftReadout: draftReadout,
  composeHint: composeHint,
  readoutText: readoutText,
  splitListCopy: splitListCopy,
  nestedReasonKey: nestedReasonKey,
  repairLines: repairLines,
  WhyDetails: WhyDetails,
  makeSaveFailureNode: makeSaveFailureNode,
  makeBundleCard: makeBundleCard,
  repairLocationNodes: repairLocationNodes,
  SLOT_NAME: "plugins.bundle.config",
  SLOT_KEY: PACKAGE_NAME
};
return module.exports; } });
