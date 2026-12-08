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
// - 字段壳统一自绘（设计 §5.5）：19 个普通字段共用 `FieldShell`，按七个渐进
//   披露组装配（`FIELD_GROUPS`——适用预设/待答问题/命令与等待/发送给 Agent
//   的内容/Token 优化/高级设置/语言；四「—」共用组说明字段无字段级 hint/help，
//   共用说明由命令与等待组的组级帮助承载，设计 §5.5/§5.6）。官方 `SettingsValueField`
//   有每字段 `help` prop（自定义可访问名＋任意 JSX 展开正文，官方子代理设
//   置页在用），
//   但帮助图标硬编码 `IconInfoOutlineRegular`（带圈 i、size 12），无图标／
//   样式配置，改不成需求 5.6 的带圈问号；枚举／布尔字段官方没有字段壳，毫秒
//   双段读数也放不进官方单段纯文本 `hint`——值字段一并转入统一壳；块状字段
//   不用壳——`boundPresets`（预设功能绑定，需求 9.4）是复选框块
//   `PresetBindingBlock`，作为「适用预设」组整块渲染；`tokenPresetChoices`
//   （Token 优化预设选择，需求 5.4.2）是 `TokenChoicesBlock`，挂在 Token 优化
//   组——两者走同一模型与保存链。
//   官方件继续在场：`SettingsForm`／`SettingsFormModel`／
//   `settingsNumberField`／`settingsTextField`（模型 spec）、
//   `P.Tag`／`P.IconQuestionOutlineRegular`（徽标与图标）。布尔开关自绘
//   （UI-SETTINGS-AX：官方 `P.Switch` 只收 checked/onChange/label/disabled/
//   title/className，摆不下 `id`／`aria-describedby`，做不了需求 §5.4 的
//   label `for`/控件 `id` 绑定与说明关联——见 §5.5 字段壳注）。
// - 模型的 scope = `ctx.configForms.get(ENTRY)` 的控制器（控制器就是官方
//   `SettingsFormScope`——`getSnapshot`/`subscribe`/`mutate`）。bundle 槽的 owner props
//   只有 `{view}`、没有 `form`，所以卡片自取控制器；模型在构造时订阅 scope，
//   组件经 `model.bind(...)` 的快照存储 + `useSyncExternalStore` 重渲染（bind 只调一次）。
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
//   退场（`resolveCopy`）。21 字段的键组在场断言（标签/hint/help 三前缀，其中
//   四个「—」共用组说明字段按设计 §5.5/§5.6 免字段级 hint/help、由命令与等待组
//   的组级帮助承载；`boundPresets` 与 `tokenPresetChoices` 的同前缀键在场——后者的标签
//   共用组标题原文）由 test/two-planes.test.mjs 的
//   T18c 在场断言循环守；两语**词典全键集一致性**（DICTIONARIES.zh/en 逐键
//   对照）由同文件的 T21 键集循环守（tools/check-model-text.mjs 只覆盖模型侧
//   词典 TEXT，明确排除 client——改界面词典后勿按该检查器入口误判键集受检）。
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
//   保存中显示「保存中…」；模型 `save()` 一次 `mutate(ops, baseline.revision)`，
//   布尔为假即 `failed` 并保留草稿，失败文案由官方页脚渲染；离开页面 = 卸载 =
//   丢弃草稿。成功不弹文案；字段由活 section 值回填，谎报成功没有藏身处。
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
// 可编辑字段全在子树里——20 个 schema 键扣除退役的 `askUiSeat` 后加 Token
// 优化两键与目标继续一键，值投影展平在 `settings` 键下，经 makeSettingsScopeView
// 适配成官方模型的平铺寻址）；ms 字段的说明行带秒读数；四「—」共用组说明字段
// 的 hint/help 缺席由命令与等待组的组级帮助承载（见 FIELD_GROUPS）。
// 顺序 = `lib/config.js` 八组键的拼接：BUDGET_FIELD_KEYS → LANG_FIELD_KEYS →
// FLAG_FIELD_KEYS → DISPLAY_FIELD_KEYS → ASK_FIELD_KEYS → PRESET_FIELD_KEYS
// → TOKEN_FIELD_KEYS → GOAL_FIELD_KEYS（预设功能绑定组、Token 优化组与目标
// 继续组殿后；与 test/two-planes.test.mjs T19 的键集对账，静默失败与两个展示
// 开关字段在列）。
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
  { key: "jobKind", label: "jobKind", ms: false },
  { key: "subagentProvider", label: "subagentProvider", ms: false },
  // 两个语言开关：注册进模型的枚举 spec，控件本体是自绘 select。
  { key: "uiLang", label: "uiLang", ms: false, options: ["auto", "zh", "en"] },
  { key: "agentLang", label: "agentLang", ms: false, options: ["en", "zh"] },
  // 静默失败防线总开关：volatile 布尔（默认 false = 三防线全不存在）。
  // 壳照统一 FieldShell，控件本体是自绘开关（见 UI-SETTINGS-AX 注释）。
  { key: "silentFailureGuard", label: "silentFailureGuard", ms: false, flag: true },
  // 提问接管字段（需求 §5.2/设计 §4.2）：总开关默认关 = 零行为；窗口毫秒带秒读数
  // 与上下界（10000–600000）；延长毫秒带秒读数与上下界（1–2^31-1，设计 §4.2）；
  // 提问接管字段（设计 §4.3/§5.1）：askUiSeat 退役——FIELDS 删行（20→19），设置页不再出现；
  // schema 校验保留（lib/config.js 不动），旧值合法不清洗。
  { key: "askTakeover", label: "askTakeover", ms: false, flag: true },
  // 两个展示开关（需求 9.3.4）：默认 false = 编排交付正文滤除各阶段进度行、
  // 命令与编排交付不附原文（作业以编号与 description 等紧凑标识呈现）；开启后
  // 进度日志进入交付正文，原文经批次类载体附加并计入同批预算（正文份额优先、
  // 同一领取窗口同一作业只附一次）。任务列表注册名称两态恒为 description／
  // meta.name——原文不进任务列表，不经注册名称绕过批次预算。
  { key: "workflowProgressLog", label: "workflowProgressLog", ms: false, flag: true },
  { key: "fullCommandEcho", label: "fullCommandEcho", ms: false, flag: true },
  { key: "askTimeoutMs", label: "askTimeoutMs", ms: true },
  { key: "askExtendMs", label: "askExtendMs", ms: true },
  // 预设功能绑定（需求 9.4）：值 = 宿主预设 ID 数组，控件是复选框块
  //（PresetBindingBlock，表单末尾独立块），不经 FieldShell——但 spec 注册进
  // 同一模型，暂存/差集/保存与其他字段同机制。
  { key: "boundPresets", label: "boundPresets", ms: false, binding: true },
  // Token 优化组（需求 3.6/5.4.2，设计 §5.4.2/§5.5）：总开关是普通布尔开关；
  // 按预设的选择对象 tokenPresetChoices 由 Token 优化组的整块编辑块承载
  //（TokenChoicesBlock——16 条纪律开关＋原文预览＋停用缺口呈现），不经
  // FieldShell，spec 同样注册进同一模型。
  { key: "tokenOptimization", label: "tokenOptimization", ms: false, flag: true },
  { key: "tokenPresetChoices", label: "tokenPresetChoices", ms: false, token: true },
  // 目标继续组（需求 3.5/5.7.5，设计 §3.7/§5.5）：async_goal 的授权总开关，
  // 默认关＝不注册不注入（零行为）；开启仍按会话资格链判定。开关的「授权
  // 未知」状态经 async-tools-goal 状态 RPC 呈现（goal.authUnknown 提示行）。
  { key: "agentManageGoal", label: "agentManageGoal", ms: false, flag: true }
];
var FIELD_KEYS = FIELDS.map(function (field) { return field.key; });

/**
 * 设置页七组渐进披露（设计 §5.5，本轮）：展示分组——不与 `lib/config.js` 的
 * 键组（BUDGET／LANG／FLAG／DISPLAY／ASK／PRESET／TOKEN）一一对应，只按需求
 * 5.5 的顺序装配界面。`open` = 默认展开；`fields` = 组内单值字段（顺序即呈现
 * 序）；`binding: true` = 该组内容是 PresetBindingBlock 整块（`boundPresets`）；
 * `token: true` = 该组在字段序列之后挂 TokenChoicesBlock 整块
 * （`tokenPresetChoices`）；`sub` = 组内可折叠子组（待答组的「等待与加时」）；
 * `groupHelp` = 组级展开帮助键（命令与等待组 `help.commands`——三段逐字取
 * 5.7.5「命令与等待组的问号帮助」，四「—」共用组说明字段的说明由它承载；
 * 发送给 Agent 的内容组 `help.agentContent`——5.7.5「两个附加内容设置合用」，
 * 两个附加内容开关共用一段）；`helpOpen` = 组级帮助默认展开（仅命令与等待组，
 * 需求 5.5：问号默认展开、显示在组标题下方、独立收起；内容组帮助默认收起）。
 * 八组并集 = FIELDS 全部 22 字段、无重无漏（two-planes T19 对账）。
 */
var FIELD_GROUPS = [
  { key: "presets", open: true, binding: true },
  {
    key: "ask", open: true, fields: ["askTakeover"],
    sub: { key: "askTimed", open: false, fields: ["askTimeoutMs", "askExtendMs"] }
  },
  {
    key: "commands", open: false,
    fields: ["defaultYieldMs", "minYieldMs", "maxYieldMs", "defaultWaitMs", "minWaitMs", "maxWaitMs", "pollIntervalMs"],
    groupHelp: "help.commands", helpOpen: true
  },
  {
    key: "agentContent", open: false,
    fields: ["maxResultChars", "workflowProgressLog", "fullCommandEcho"],
    groupHelp: "help.agentContent"
  },
  // Token 优化组（需求 5.5/5.7.13，设计 §5.5）：默认展开——总开关直接可查；
  // 组内两个子组（行为纪律／工具与插件）默认收起，由 TokenChoicesBlock 承载
  //（open 状态与 block 内部其余交互态同属卡片层会话内状态）。
  { key: "tokenOptimization", open: true, fields: ["tokenOptimization"], token: true },
  // 目标继续组（需求 5.5/5.7.4，设计 §3.7/§5.5）：单字段组，默认展开——授权
  // 开关直接可查；组内常驻授权未知提示行（goal.authUnknown，按状态 RPC 现值）。
  { key: "goalManagement", open: true, fields: ["agentManageGoal"], goal: true },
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
 * lib/ 下的文件**，只能内联同值；`test/two-planes.test.mjs`（T23c）的对账断言钉住
 * 两处相等，只改一处必红。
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
  askExtendMs: ASK_EXTEND_LIMIT
};
/** 卡片层下界（设计 §5.4：全部数值字段的下界表——毫秒预算字段与 `maxResultChars`
 * 为 1，`askTimeoutMs` 为 10000；T23c 对账含上界）。 */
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
  askExtendMs: 1
};

/**
 * 数值字段的越界 spec：包装官方 `settingsNumberField`——官方 parse 只验
 * 有限性，上界在这里补。parse 返回 `undefined` 走**官方非法通道**
 * （plan 聚合 → `state.invalid` → 保存按钮禁用），这是宿主 SettingsForm 唯一认的
 * 因果链（字段 props 的 `invalid` 只进显示层，不回流 shell）。
 */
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
 * 内联同值；`test/two-planes.test.mjs` 以 resolveConfig({}) 对账钉住相等）。 */
var SCHEMA_DEFAULTS = {
  defaultYieldMs: 20000,
  minYieldMs: 20000,
  maxYieldMs: 600000,
  defaultWaitMs: 30000,
  minWaitMs: 20000,
  maxWaitMs: 600000,
  pollIntervalMs: 500,
  maxResultChars: 12000,
  askTimeoutMs: 60000,
  askExtendMs: 60000
};

/**
 * 全部 22 个设置字段的出厂默认值（CFG-STARTUP-RECOVERY-022，设计 §5.6）：
 * `nextValue`／`clientIssues` 在「无草稿」档按 `Object.hasOwn` 取下一位，缺键
 * 时用它；整体损坏时它是完整基座。与 `lib/config.js` 的默认值逐键相等
 * （two-planes 以 `resolveConfig({})` 对账钉住）。对象/数组值每次取用都重新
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
  jobKind: "async-command",
  subagentProvider: "spawn",
  uiLang: "auto",
  agentLang: "en",
  silentFailureGuard: false,
  askTakeover: false,
  workflowProgressLog: false,
  fullCommandEcho: false,
  askTimeoutMs: 60000,
  askExtendMs: 60000,
  boundPresets: ["dsh-async", "dsh-async-create"],
  tokenOptimization: false,
  tokenPresetChoices: {},
  agentManageGoal: false
};

/** 取一份新的出厂默认值（对象/数组值复制，原语直接返回）。 */
function fieldDefaultOf(key) {
  var value = FIELD_DEFAULTS[key];
  if (Array.isArray(value)) return value.slice();
  if (value !== null && typeof value === "object") return JSON.parse(JSON.stringify(value));
  return value;
}

/**
 * 跨字段链式不等式（设计 §5.4）：与 `lib/budget-limits.js` 的 `CHAIN_INEQUALITIES`
 * 同组常量——客户端模块图只投递平名包（见文件头形态约束），引不到 lib/ 下的
 * 文件，只能内联同值；`test/two-planes.test.mjs`（T23c）的对账断言钉住两处
 * 相等。每对 `[leftKey, rightKey]` 要求 `left <= right`；链式键按左值字段扩展。
 */
var CHAIN_PAIRS = [
  ["minYieldMs", "defaultYieldMs"],
  ["defaultYieldMs", "maxYieldMs"],
  ["minWaitMs", "defaultWaitMs"],
  ["defaultWaitMs", "maxWaitMs"],
  ["pollIntervalMs", "maxWaitMs"]
];

/**
 * 链式比较值（设计 §5.4「比较值按草稿状态解析」三档）：
 * - **草稿值在场**（非空合法草稿）→ 草稿值；
 * - **已清空的草稿**（空文本＋该字段有用户覆盖——官方 parse 空文本得
 *   `{kind:'clear'}`，保存将 unset 覆盖、恢复默认语义）→ 不回退当前生效值
 *   ——生效值仍含即将被清除的旧覆盖，「先仅清 minWaitMs 保存、再调低
 *   defaultWaitMs」的合法两步组合会被旧下限误拦；预判值取保存后的预期生效值
 *   ＝官方配置表单快照的 `base` 字段（清字段后回退的组合层解析值，逐字段可从
 *   快照直接读取；快照无 base 的旧装载形态按 SCHEMA_DEFAULTS 近似——近似
 *   双向受影响：更宽方向造成假放行，由服务端保存校验按完整下一值终判；更严
 *   方向造成假拦截，可对该字段显式填写一个合法值绕过）；
 * - **不改动**（无覆盖的空草稿——保存不发出任何操作——与未编辑同判）→ 当前
 *   生效值。
 * 非数字、非有限或越界的草稿不参与链式比较（draftNumber 得 null），只按单
 * 字段档处理。
 */
function chainNumber(state, key) {
  var draft = draftNumber(state, key);
  if (draft !== null) return draft;
  var entry = state.fields === undefined ? undefined : state.fields[key];
  var text = entry !== undefined && typeof entry.text === "string" ? entry.text : "";
  var cleared = text.trim() === "" && state.userHas !== undefined
    && state.userHas[key] === true;
  if (cleared) {
    // 官方快照 base 层优先（设计 §5.4/§5.6：清字段＝unset 覆盖、重新继承组合层，
    // base 即保存后回退的组合层解析值；键入空文本在没有用户键时同样产生
    // unset，故判据是 plan 的 unset 而不是 userHas）。base 缺键或非数值时取出厂
    // 默认（数值字段的默认恒为数值）；快照无 base 的旧装载形态同款近似。
    var baseLayer = state.base === undefined || state.base === null ? {} : state.base;
    var fromBase = Object.prototype.hasOwnProperty.call(baseLayer, key) ? baseLayer[key] : undefined;
    if (typeof fromBase === "number" && Number.isFinite(fromBase)) return fromBase;
    return typeof FIELD_DEFAULTS[key] === "number" ? FIELD_DEFAULTS[key] : null;
  }
  var source = state.effective === undefined || state.effective === null ? {} : state.effective;
  var effective = source[key];
  return typeof effective === "number" && Number.isFinite(effective) ? effective : null;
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
 * Token 优化 16 条纪律的稳定 ID，**按注入顺序**（需求 3.6.1，设计 §3.8.1）。
 * 客户端模块图引不到 `lib/text.js`（见文件头形态约束），这是运行副本；与
 * lib 侧 `TOKEN_GUIDANCE_IDS`、需求 5.7.13 表行的三方相等由测试互锚钉住。
 */
var TOKEN_GUIDANCE_IDS = [
  "reassessEffort",
  "checkKeyFact",
  "deliverableFirst",
  "verifyBeforeDelivery",
  "reuseVerification",
  "inspectFiles",
  "groupIndependent",
  "focusLongResults",
  "groupPtc",
  "reuseMaterial",
  "recordEvidence",
  "targetedEdits",
  "replyLanguage",
  "stayInScope",
  "delegateClearly",
  "tryDifferentApproach"
];

/**
 * Token 优化「工具与插件」子组的候选停用项（需求 3.6.2 候选表，设计 §3.8.2
 * §1.4）。`kind` 区分插件/工具两栏；`id` 是 3.6.2 表的条目 ID（词典键
 * `token.item.{id}.*` 就近说明）；`ref` 是停用动作写入 wire 的行身份锚
 * （RowRef/ToolRef，与 lib/token-stop.js 的 STOP_CATALOG 同值——two-planes
 * 测试互锚）；`stoppable` 服务端驱动（目录合成 state＋stoppable 字段），
 * 客户端只按服务端目录渲染动作，不做静态供应断定（替代旧 TOKEN_STOP_SUPPLY）。
 */
var TOKEN_STOP_ITEMS = [
  // effects.retained＝「仍可用」说明规则（token.effect.* 锁定词典键；`requires`
  // ＝该说明所依赖入口的 ID——服务端按基线行核对供应后随条目下发 retained
  // `[{id, supplied}]`，未供应不列；无 requires 的说明是行级机制的结构事实）。
  // 「一并关闭」入口表不在客户端维护：由服务端 item.affects 按实际供应下发
  // （设计 :994/:995/:997——原生 workflow 默认已关**不列**；Office 组含
  // office_render）。
  { kind: "plugin", id: "workflow-ptc",
    effects: { retained: [{ key: "ptcRetained" }, { key: "delegationRetained", requires: "async_agent" }] } },
  { kind: "plugin", id: "tool-schedule", effects: { retained: [] } },
  { kind: "plugin", id: "time-context" },
  { kind: "plugin", id: "tool-office", effects: { retained: [] } },
  { kind: "tool", id: "subagent_codex" },
  { kind: "tool", id: "subagent_claude_code" },
  { kind: "tool", id: "schedule_view",
    effects: { retained: [{ key: "scheduleListRetained", requires: "schedule_list" }] } },
  { kind: "tool", id: "office_convert" },
  { kind: "tool", id: "office_recalculate" },
  // present 按需求 :434 属工具（文件交付卡）；取证前缺口呈现（无停用动作）。
  { kind: "tool", id: "present" }
];

/**
 * 停用动作的行身份锚客户端副本（与 `lib/token-stop.js` 的 STOP_CATALOG ref
 * 同值，two-planes 测试断言相等）：勾选写入 `disabledPlugins`（`{path,module}`）
 * 或 `disabledTools`（`{path,module,tool}`）。`pendingEvidence` 条目（present）
 * 在真机取证前不给停用动作（缺口呈现，设计 §6）。
 */
var TOKEN_STOP_REFS = {
  "workflow-ptc": { path: ["delegation", "workflow-ptc"], module: "@deepseek-ai/dsh-workflow-ptc" },
  "tool-schedule": { path: ["tool-schedule"], module: "@deepseek-ai/dsh-tool-schedule" },
  "time-context": { path: ["time-context"], module: "@deepseek-ai/dsh-time-context" },
  "tool-office": { path: ["tool-office"], module: "@deepseek-ai/dsh-tool-office" },
  "subagent_codex": {
    path: ["delegation", "tool-subagent"], module: "@deepseek-ai/dsh-tool-subagent",
    tool: "subagent_codex"
  },
  "subagent_claude_code": {
    path: ["delegation", "tool-subagent"], module: "@deepseek-ai/dsh-tool-subagent",
    tool: "subagent_claude_code"
  },
  "schedule_view": {
    path: ["tool-schedule"], module: "@deepseek-ai/dsh-tool-schedule", tool: "schedule_view"
  },
  "office_convert": {
    path: ["tool-office"], module: "@deepseek-ai/dsh-tool-office", tool: "office_convert"
  },
  "office_recalculate": {
    path: ["tool-office"], module: "@deepseek-ai/dsh-tool-office", tool: "office_recalculate"
  },
  "present": { path: ["present"], module: "@deepseek-ai/dsh-tool-present", pendingEvidence: true }
};

/**
 * 级联联动（workflow-ptc 停用 ⇒ async-workflow 编排入口一并撤下——需求 5.7.13
 * 联动口径）：呈现层用于勾选后的就近说明（词典原文 token.item.workflow-ptc.hint
 * 已含该语义，此表只供测试锚定联动关系，不另发文案）。
 */
var TOKEN_STOP_CASCADES = {
  "workflow-ptc": ["async_workflow"]
};

/** 纪律 ID 的规范序客户端版：表内按注入序、表外字典序随后（与服务端
 * `canonicalTokenGuidanceIds` 同序，测试互锚）。
 * @param {string[]} ids - 任意顺序的纪律 ID。
 * @returns {string[]} 去重后的规范序数组。 */
function canonicalGuidanceIds(ids) {
  var seen = {};
  var known = [];
  var unknown = [];
  for (var i = 0; i < ids.length; i += 1) {
    if (Object.prototype.hasOwnProperty.call(seen, ids[i])) continue;
    seen[ids[i]] = true;
    if (TOKEN_GUIDANCE_IDS.indexOf(ids[i]) === -1) unknown.push(ids[i]);
  }
  for (var k = 0; k < TOKEN_GUIDANCE_IDS.length; k += 1) {
    if (Object.prototype.hasOwnProperty.call(seen, TOKEN_GUIDANCE_IDS[k])) known.push(TOKEN_GUIDANCE_IDS[k]);
  }
  return known.concat(unknown.sort());
}

/** 引用排序键：插件按 `[path, module]`、工具按 `[path, module, tool]`（与服务端
 * 规范化同序——分隔符取普通空格：同一列表内引用元数一致，排序与查重语义与
 * 服务端的 NUL 分隔等同；路径段经 JSON 串化，内含空格不影响前缀边界）。
 * @param {object} ref - `{path, module, tool?}`。
 * @returns {string} 排序键。 */
function tokenRefSortKey(ref) {
  return JSON.stringify(ref.path) + " " + ref.module + (ref.tool === undefined ? "" : " " + ref.tool);
}

/** wire 判据的客户端严格版（与服务端 `TOKEN_CHOICES_VALIDATOR_SOURCE` 同判据）：
 * 字符串非空、无首尾空白、无控制字符；对象只收已知成员；预设 ID 与路径段拒绝
 * 原型污染键；重复按纪律 ID／引用键判定。返回 null＝合法，否则原因串。
 * @param {object} value - 待检对象。
 * @returns {string|null} */
function tokenChoicesProblem(value) {
  var FORBIDDEN = ["__proto__", "prototype", "constructor"];
  var CONTROL = /[\u0000-\u001f\u007f]/;
  function stringProblem(s) {
    if (typeof s !== "string" || s.length === 0) return "a non-empty string";
    if (s !== s.trim()) return "a string without leading or trailing whitespace";
    if (CONTROL.test(s)) return "a string without control characters";
    return null;
  }
  function refProblem(ref, withTool) {
    if (ref === null || typeof ref !== "object" || Array.isArray(ref)) return "ref";
    if (!Array.isArray(ref.path)) return "path";
    for (var i = 0; i < ref.path.length; i += 1) {
      if (FORBIDDEN.indexOf(ref.path[i]) !== -1) return "path";
      if (stringProblem(ref.path[i]) !== null) return "path";
    }
    if (stringProblem(ref.module) !== null) return "module";
    if (withTool && stringProblem(ref.tool) !== null) return "tool";
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "record";
  var presetIds = Object.keys(value);
  for (var p = 0; p < presetIds.length; p += 1) {
    var presetId = presetIds[p];
    if (FORBIDDEN.indexOf(presetId) !== -1 || stringProblem(presetId) !== null) return "preset";
    var entry = value[presetId];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return "entry";
    var members = Object.keys(entry);
    for (var m = 0; m < members.length; m += 1) {
      if (members[m] !== "guidance" && members[m] !== "disabledTools"
        && members[m] !== "disabledPlugins") return "member";
    }
    var g = entry.guidance;
    if (g !== undefined) {
      if (!Array.isArray(g)) return "guidance";
      var seen = {};
      for (var gi = 0; gi < g.length; gi += 1) {
        if (stringProblem(g[gi]) !== null) return "guidance";
        if (Object.prototype.hasOwnProperty.call(seen, g[gi])) return "guidance";
        seen[g[gi]] = true;
      }
    }
    var lists = [["disabledPlugins", false], ["disabledTools", true]];
    for (var li = 0; li < lists.length; li += 1) {
      var list = entry[lists[li][0]];
      if (list === undefined) continue;
      if (!Array.isArray(list)) return lists[li][0];
      var seenRefs = {};
      for (var ri = 0; ri < list.length; ri += 1) {
        if (refProblem(list[ri], lists[li][1]) !== null) return lists[li][0];
        var key = tokenRefSortKey(list[ri]);
        if (Object.prototype.hasOwnProperty.call(seenRefs, key)) return lists[li][0];
        seenRefs[key] = true;
      }
    }
  }
  return null;
}

/** 规范化选择对象客户端版（与服务端 `canonicalTokenPresetChoices` 同序：预设键
 * 字典序、guidance 按注入序、引用按排序键；空数组成员丢弃、空预设项删除、
 * 未知但合法的 ID 与引用保留）。
 * @param {object} value - 已过判据的选择对象。
 * @returns {object} 规范序普通对象。 */
function canonicalTokenChoices(value) {
  var out = {};
  var presetIds = Object.keys(value).sort();
  for (var p = 0; p < presetIds.length; p += 1) {
    var entry = value[presetIds[p]];
    var next = {};
    var guidance = canonicalGuidanceIds(Array.isArray(entry.guidance) ? entry.guidance : []);
    if (guidance.length > 0) next.guidance = guidance;
    var lists = ["disabledPlugins", "disabledTools"];
    for (var li = 0; li < lists.length; li += 1) {
      var list = Array.isArray(entry[lists[li]]) ? entry[lists[li]].slice() : [];
      list.sort(function (a, b) {
        var ka = tokenRefSortKey(a);
        var kb = tokenRefSortKey(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });
      if (list.length > 0) next[lists[li]] = list;
    }
    if (Object.keys(next).length > 0) out[presetIds[p]] = next;
  }
  return out;
}

/** 选择对象的规范 JSON（草稿文本形态；非对象折回 `'{}'`——损坏持久值不在草稿
 * 层爆开，与绑定字段 `'[]'` 同取舍）。
 * @param {object} value - 任意候选。
 * @returns {string} JSON 文本。 */
function tokenChoicesJson(value) {
  return JSON.stringify(value !== null && typeof value === "object" && !Array.isArray(value)
    ? canonicalTokenChoices(value) : {});
}

/**
 * Token 预设选择字段的转换 spec（需求 5.4.2，设计 §5.4.2；照 presetBinding 的
 * spec 契约形状）：值＝`Record<PresetId, {guidance?, disabledTools?,
 * disabledPlugins?}>`，草稿文本＝规范 JSON 串。
 *
 * - `format`：对象原样规范 JSON；非对象（含降级态的损坏原值）折回 `'{}'`；
 * - `parse`：空文本判清除（恢复默认＝unset 只清用户覆盖；显式 `{}` 是用户
 *   覆盖、与 unset 区分）；JSON 解析后必须通过 wire 判据的严格版，非法走官方
 *   非法通道（保存禁用）；合法输出规范序对象——保存值与保存后组稿读到的
 *   规范化产物逐字节同形；
 * - 开关操作走模型的 `edit(key, 新JSON串)`：块内解码草稿、切换成员、重编码
 *   回写（空预设项随之删除、空对象 `{}` 保留为显式覆盖）。
 *
 * @param {string} key - 字段键（tokenPresetChoices）。
 * @returns {object} `SettingsFieldSpec` 形状的 spec。
 */
function tokenChoicesFieldSpec(key) {
  return {
    field: key,
    format: function (value) { return tokenChoicesJson(value); },
    parse: function (text) {
      var trimmed = text.trim();
      if (trimmed === "") return { kind: "clear" };
      var parsed;
      try { parsed = JSON.parse(trimmed); } catch (error) { return undefined; }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
      if (tokenChoicesProblem(parsed) !== null) return undefined;
      return { kind: "set", value: canonicalTokenChoices(parsed) };
    }
  };
}

/** 解码选择字段的草稿文本为对象（宽容版：非法/非对象 JSON 折回 null——块内
 * 按「无草稿」渲染，保存合法性由 spec.parse 严格版把守；损坏值不回写）。
 * @param {string|undefined} text - 模型暂存文本。
 * @returns {object|null} 草稿选择对象。 */
function decodeTokenDraft(text) {
  if (typeof text !== "string" || text.trim() === "") return null;
  var parsed;
  try { parsed = JSON.parse(text); } catch (error) { return null; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed;
}

/**
 * 模型装配：按 `FIELDS` 的字段形态逐项选 spec——数字字段与文本字段用官方
 * spec（`settingsNumberField`：毫秒预算 + `maxResultChars` + 提问接管两窗口；
 * `settingsTextField`：`jobKind`/`subagentProvider`）、枚举字段用本包
 * `enumFieldSpec`（两个语言开关 + 座位）、布尔字段用本包 `flagFieldSpec`
 * （静默失败防线、提问接管与两个展示开关共四个开关）、绑定字段用本包
 * `presetBindingFieldSpec`（预设功能绑定）。字段键集合与顺序必须与 `FIELDS`
 * 逐项相等（卡片装配断言钉住）；各类字段增减不维护本注释的计数——
 * 总数以 `FIELDS` 为单一来源。
 *
 * @returns {object[]} spec 列表（顺序 = FIELDS 顺序）。
 */
function makeSpecs() {
  var specs = [];
  for (var i = 0; i < FIELDS.length; i += 1) {
    var field = FIELDS[i];
    if (field.binding === true) specs.push(presetBindingFieldSpec(field.key));
    else if (field.token === true) specs.push(tokenChoicesFieldSpec(field.key));
    else if (field.flag === true) specs.push(flagFieldSpec(field.key));
    else if (field.options !== undefined) specs.push(enumFieldSpec(field.key, field.options));
    else if (isNumericField(field)) specs.push(boundedNumberSpec(field.key));
    else specs.push(P.settingsTextField(field.key));
  }
  return specs;
}

/**
 * 毫秒 → 秒读数（需求 §5.4/5.7.4，本轮本地化）：`20000 → "20 s"`、
 * `1500 → "1.5 s"`、`250 → "0.25 s"`；**亚 10 毫秒的正数显示「小于 0.01 秒」／
 * `Less than 0.01 s`**（正数不得读成 `0 s`，也不留空——逐位键入时不给"读数
 * 消失"的错觉）。秒文本与亚秒短句走词典键（`readout.seconds` 的 `{数值}` 占位
 * 符／`readout.subSecond`），随生效 uiLang 显示。非有限正数返回空串（调用方
 * 决定占位）。
 * @param {number} ms - 毫秒值。
 * @param {Function} [t] - 文案函数；缺席时回退内置英文档（词典尚未可用的
 *   模块内自用路径）。
 * @returns {string} 形如 "20 s" / "Less than 0.01 s" 的读数；无法换算时空串。
 */
function formatSeconds(ms, t) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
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
 * - 生效段恒显示（值只取运行时快照；不取 describe 持久值）；
 * - 输入段只在官方模型 `plan()` 含该字段条目时渲染（set／unset／非法条目；
 *   键回基线的文本不产生条目），取**模型当前的暂存文本**（未保存就随键入刷新），
 *   三姿态见 `draftReadout`；
 * - 非毫秒字段无读数；
 * - 只读态同样渲染（控件禁用，读数仍在）；
 * - **读数行与说明文字解耦（设计 §5.4/§5.5，本轮）**：`hint.<键>` 缺席/裸键名时
 *   说明**文字**退场，毫秒读数行仍按 5.4 格式独立在场——四「—」共用组说明字段
 *   （`minYieldMs`/`maxYieldMs`/`minWaitMs`/`maxWaitMs`，5.7.5）常态即无
 *   字段级 hint，读数不随之退场；非毫秒字段缺 hint 时整行退场（返回 undefined）。
 * @param {Function} t - 文案函数。
 * @param {{key: string, ms?: boolean, flag?: boolean, options?: string[]}} field - 字段表项。
 * @param {unknown} effectiveValue - 运行时实际采用的值（毫秒字段是毫秒数）；不可核实传 undefined。
 * @param {string} stagedText - 模型当前的暂存文本（未暂存时 = 生效值的格式化）。
 * @param {boolean} hasDraft - 官方模型 `plan()` 是否含该字段条目（set／unset／
 *   无 op 的非法条目）；false 时只渲染生效段。
 * @param {boolean} [showEffective] - 降级期对**全部**呈现字段显示生效读数
 *   （需求 5.4 行 632）；非毫秒字段常态不显示。
 * @returns {string|Array|undefined} 无读数且无说明 = undefined；有读数时 =
 *   说明行的 children（`[说明?, 换行?, 生效段] ++ (毫秒字段有草稿 ? [" · ", 输入段] : [])`）。
 */
function composeHint(t, field, effectiveValue, stagedText, hasDraft, showEffective) {
  var hint = resolveCopy(t, "hint." + field.key);
  // 目标继续（需求 5.7.5）：常驻说明之后紧接已知限制，两段都在开关旁可见，
  // 无需另点问号。以空行分段，由 FieldShell 逐段渲染。
  if (field.key === "agentManageGoal") {
    var limit = resolveCopy(t, "hint.agentManageGoal.limit");
    if (hint !== undefined && limit !== undefined) hint = String(hint) + "\n\n" + limit;
  }
  var hasReadout = field.ms === true || showEffective === true;
  if (hasReadout !== true) return hint;
  // 生效段只取运行时快照（READOUT-01／需求 5.4 行 632）：快照未 ready、缺席或
  // 值不可核实 → 「未知」文字（5.7.4），不以 `—` 冒充确证缺值，也不回退
  // describe 持久值。毫秒字段写本地化秒数；其余字段按形态写原值／枚举显示名／
  // 布尔技术值（产品决定 2：未批准「开／关」词，回退 true/false）。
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
  if (field.ms === true && hasDraft === true) {
    var draft = draftReadout(t, stagedText);
    children.push(" · ");
    children.push(React.createElement("span", {
      key: "input",
      className: draft.invalid ? "ats-sec-input ats-sec-invalid" : "ats-sec-input"
    }, t("readout.input").replace("{值}", draft.fill)));
  }
  return children;
}

/**
 * 非毫秒字段的生效读数文本（设计 §5.4）：枚举取已批准的选项显示名（键
 * `opt.<字段>.<值>`，缺键回退原值）；布尔写技术值 `true`／`false`（产品决定 2
 * 未批准中文开关词）；名单与 Token 对象按 JSON（块内另有摘要行）；其余用
 * `String`。不可核实（undefined）走「未知」。
 * @param {Function} t - 文案函数。
 * @param {object} field - 字段表项。
 * @param {unknown} value - 运行时快照里的值。
 * @returns {string} 读数文本。
 */
function compactEffectiveText(t, field, value) {
  if (value === undefined) return t("readout.unknown");
  if (field.flag === true) return value === true ? "true" : value === false ? "false" : String(value);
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
  + ".ats-enum-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}"
  + ".ats-enum-field:not(:first-child){border-top:.5px solid var(--dsw-alias-border-l2)}"
  + ".ats-enum-head{display:flex;align-items:center;gap:8px}"
  + ".ats-enum-labelGroup{display:flex;align-items:center;gap:4px;flex:1;min-width:0}"
  + ".ats-enum-label{flex:0 1 auto;font-size:13px;font-weight:500;line-height:1.5;"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-enum-badges{display:inline-flex;align-items:center;gap:8px}"
  + ".ats-enum-reset{border:none;background:none;padding:0;font:inherit;font-size:12px;"
  + "line-height:1.5;color:var(--dsw-alias-label-secondary);cursor:pointer}"
  + ".ats-enum-reset:hover:not(:disabled){color:var(--dsw-alias-label-primary)}"
  + ".ats-enum-reset:disabled{cursor:default}"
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
  + ".ats-switch:disabled{cursor:default;opacity:.5}"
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
  // 预设绑定块（需求 9.4）与 Token 停用行共用条目样式：条目行 = 原生 checkbox
  // 或开关 + 宿主显示名称 + ID 小字（等宽、辅助辨识同名项）＋状态注记。停用
  // 行还带长说明与缺口明细，所以条目行可换行、每条说明独占下一行并允许断词，
  // 名称与长 ID 都不省略（完整折行可见，不越出卡片右缘）。样式只引用已定义
  // 别名（tools/check-alias-tokens.mjs 守护）。
  + ".ats-preset-list{display:flex;flex-direction:column;gap:4px;margin:0;padding:0;"
  + "list-style:none}"
  + ".ats-preset-item{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;"
  + "min-width:0;font-size:13px;line-height:1.5;"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-preset-item:has(> .ats-preset-note){align-items:flex-start}"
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
  + ".ats-preset-note{flex:1 1 100%;min-width:0;font-size:12px;line-height:1.5;"
  + "color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}"
  // 设置卡分组的折叠视觉（设计「设置卡折叠交互」§4.2）：组卡＝宿主插件卡的折叠
  // 形态（0.5px settings-card 描边 + 12px 圆角 + card 底）；组头 36px 整行按钮，
  // 12px 前导箭头（收起 -90°、展开 0°），标题 14px/400（宿主设置组 `.groupTitle`
  // 的度量，不是 WebSearchCard 章节标题的 14/500）；组级标记靠右、收起时仍在；
  // 组级帮助区在组头下、与标题同左缘（组常驻说明已退役，需求 5.5）；组体（ats-group-region ats-group-body）仅展开时
  // 渲染，顶部 0.5px 发丝线、左右 14px 缩进（缩进用复合选择器压过 region 的底距，
  // 理由见该规则上方的注释）。子组（ats-subgroup）与 Token 块内的折叠行（ats-subgroup-head）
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
  + ".ats-group-head{display:flex;flex:1;min-width:0;align-items:center;gap:8px;"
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
  // 组头标记用宿主 P.Tag（neutral／warning），不再复用 .ats-group-mark 的
  // interactive-bg-hover 底色——那个底色与展开态/hover 的组头底色同值，标记会在
  // 五个默认展开组里被吞掉。自绘 .ats-group-mark 只剩字段级用途（「保存后将移除
  // 自定义值」标记，见 FieldShell）。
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
  + ".ats-subgroup-head{display:flex;align-items:center;gap:6px;width:100%;"
  + "padding:10px 0 0;border:0;background:transparent;color:var(--dsw-alias-label-primary);"
  + "font:inherit;text-align:left;cursor:pointer}"
  + ".ats-subgroup-head:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid "
  + "var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));"
  + "outline-offset:-2px}"
  + ".ats-subgroup-title{font-size:13px;font-weight:500;line-height:1.5}"
  // 保存区定位块（设计 §5.5 保存区与定位）：阻止保存字段清单＋「转到第一个
  // 错误」按钮，紧邻保存动作、常驻表单尾。
  + ".ats-save-block{margin:12px 0 0;padding:10px 12px;"
  + "border-radius:8px;font-size:12px;line-height:1.5;"
  + "background:var(--dsw-alias-state-error-secondary);"
  + "color:var(--dsw-alias-label-primary)}"
  + ".ats-save-block ul{margin:4px 0 8px;padding-left:18px}"
  + ".ats-save-block button{border:none;background:none;padding:0;"
  + "font:inherit;font-size:12px;line-height:1.5;cursor:pointer;"
  + "color:var(--dsw-alias-state-business-primary);"
  + "text-decoration:underline}"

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
function FieldShell(props) {
  var helpOpenState = React.useState(false);
  var helpOpen = helpOpenState[0];
  var setHelpOpen = helpOpenState[1];
  var messageId = props.id + "-message";
  var invalidId = props.id + "-invalid";
  var factId = props.factId === undefined ? props.id + "-fact" : props.factId;
  var helpId = props.id + "-help";
  // 消息区三行并存：非法原因行（红、aria-invalid、独立 id）、需修复原值行
  //（CFG-STARTUP-RECOVERY-022，批准原文）与常驻说明/读数行。原因行只在有批准
  // 原文时渲染（没有原文的类别不渲染空段落、也不拿原值当原因）；非法标记仍在
  // 控件/块上。described 先指错误行，再指原值行，最后是说明行。
  var helpButton = props.help === undefined ? null : React.createElement("button", {
    type: "button",
    className: "ats-help-button",
    "aria-label": props.helpA11y,
    "aria-expanded": helpOpen,
    "aria-controls": helpId,
    onClick: function () { setHelpOpen(!helpOpen); }
  }, React.createElement(P.IconQuestionOutlineRegular, { size: 14 }));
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
  var described = [
    hasInvalidRow ? invalidId : null,
    hasFactRow ? factId : null,
    ...hintIds,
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
      disabled: props.disabled,
      onClick: function () {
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
      // 徽标位两形态（设计 §5.5 换词）：有用户层覆盖且未清空 → 「已自定义」Tag
      // ＋「清除自定义值」按钮；用户层覆盖在场且 plan 含该字段 unset → 只显示
      // 「保存后将移除自定义值」标记（清除动作已在草稿里，不再给按钮）。
      // READOUT-01：后一形态不能以 overridden 为前置——两条清除路径下官方模型
      // 的 field().overridden 恒为 false（write.kind＝clear），而 pendingRemoval
      // 已含 userHas＋planEntries 判据。
      props.overridden === true && props.pendingRemoval !== true
        ? React.createElement("span", { className: "ats-enum-badges" },
          React.createElement(P.Tag, { tone: "neutral" }, props.overriddenLabel),
          React.createElement("button", {
            type: "button", className: "ats-enum-reset", disabled: props.disabled,
            onClick: props.onReset
          }, props.resetLabel))
        : props.pendingRemoval === true
        ? React.createElement("span", { className: "ats-enum-badges" },
          React.createElement("span", { className: "ats-group-mark" }, props.pendingRemovalLabel))
        : null),
    control,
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
 * 生效的 `uiLang`：用户层在场就用它，否则用实时解析值，再否则 `"auto"`。
 * @param {object|undefined} snapshot - 控制器快照。
 * @returns {string} `"auto" | "zh" | "en"`。
 */
function uiLangOf(snapshot) {
  var user = settingsLayerOf(snapshot !== undefined && snapshot !== null ? snapshot.user : undefined);
  var value = settingsLayerOf(snapshot !== undefined && snapshot !== null ? snapshot.value : undefined);
  var lang = user.uiLang !== undefined ? user.uiLang : value.uiLang;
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

/**
 * 页面侧坏值检测（设计 §5.7）：RPC 未就绪时的替代判据，与服务端判据源同口径。
 * 值层 `settings` 非对象恰一条 corrupt；否则铺出厂默认表再叠值层，交给
 * `clientIssues` 逐键判定。`null` 字段值按未设置处理——服务端 schema 的
 * `.default()` 把 `null` 解析成出厂默认（`lib/config.js`，config 测试同源对账），
 * 页面侧若判成坏值就会出现「页面报错、服务端放行」的分歧。
 * @param {object} rawValueLayer - 快照原始值层。
 * @param {object} valueLayer - `settings` 层（`settingsLayerOf` 之后）。
 * @returns {object[]} 坏值条目。
 */
function pageIssuesOf(rawValueLayer, valueLayer) {
  var rawSettings = rawValueLayer !== null && rawValueLayer !== undefined
    && typeof rawValueLayer === "object" && Object.prototype.hasOwnProperty.call(rawValueLayer, "settings")
    ? rawValueLayer.settings : undefined;
  if (rawSettings !== undefined && rawSettings !== null
    && (typeof rawSettings !== "object" || Array.isArray(rawSettings))) {
    return [{
      key: null, kind: "corrupt", raw: rawSettings,
      rawReadable: rawJsonReadable(rawSettings),
      message: "settings must be an object"
    }];
  }
  // 值层逐键判定（设计 §5.7）：缺键＝未设置（出厂默认生效），先铺出厂默认表再
  // 叠值层，避免把「键缺席」误判成坏值；在场坏值的 raw 仍取值层原值。
  var pageValue = {};
  for (var pd = 0; pd < FIELDS.length; pd += 1) pageValue[FIELDS[pd].key] = fieldDefaultOf(FIELDS[pd].key);
  for (var vk in valueLayer) {
    if (!Object.prototype.hasOwnProperty.call(valueLayer, vk)) continue;
    if (valueLayer[vk] === null) continue;
    pageValue[vk] = valueLayer[vk];
  }
  return clientIssues(pageValue);
}

/** 坏值条目清单的比对签名（键、类别、原值；顺序保留）。 */
function issueSignature(issues) {
  return (Array.isArray(issues) ? issues : []).map(function (issue) {
    if (issue === null || typeof issue !== "object") return "?";
    return String(issue.key) + ":" + String(issue.kind) + ":" + rawDisplayText(issue.raw);
  }).join("|");
}

/** 最近一次已记录的两侧不一致签名（同一组不一致只记一次，不随每次投影重复）。 */
var lastIssueMismatchKey = null;

/**
 * 两侧坏值判据的取证人（设计 §5.7）：启动降级期服务端明细与页面侧检测不一致时
 * 留一行控制台错误（不进词典、不改呈现——卡级呈现仍只认服务端明细）。
 * @param {object[]} serverIssues - RPC 回执的 `issues`。
 * @param {object[]} pageIssues - `pageIssuesOf` 的结果。
 * @returns {void}
 */
function noteIssueSourceMismatch(serverIssues, pageIssues) {
  var serverKey = issueSignature(serverIssues);
  var pageKey = issueSignature(pageIssues);
  if (serverKey === pageKey) return;
  var line = serverKey + " vs " + pageKey;
  if (line === lastIssueMismatchKey) return;
  lastIssueMismatchKey = line;
  (window.console && window.console.error) && window.console.error(
    "[dsh-async-tools] settings issue sources disagree", { server: serverKey, page: pageKey });
}

/**
 * 卡片状态投影：模型外壳（dirty/invalid/saving/failed/available/writable）+ 逐字段状态
 * （草稿文本/覆盖徽标/非法）+ 毫秒字段的生效值（说明行读数用）+ 生效 `uiLang`（选词典用）。
 * 官方成例（`dsh-client-ui-settings-web-search` 的 `projection()`）就是把 shell 与逐字段
 * 状态放进同一次 `bind`。
 *
 * @param {object} model - `SettingsFormModel` 实例。
 * @param {object} scope - 控制器（`ctx.configForms.get(ENTRY)`）。
 * @param {object} [runtimeState] - 运行时状态模型快照（`createSettingsRuntime`
 *   的 store 值）；缺席＝未知（中性 idle）。
 * @returns {object} 投影状态（引用稳定到下一次 publish）。
 */
function projectCardState(model, scope, runtimeState) {
  var snapshot = scope.getSnapshot();
  var runtime = runtimeState === undefined || runtimeState === null
    ? { status: "idle", settings: null, degraded: null, issues: [] } : runtimeState;
  var runtimeSettings = runtime.status === "ready" && runtime.settings !== null
    && typeof runtime.settings === "object" ? runtime.settings : null;
  var degradedRuntime = runtimeSettings !== null && runtime.degraded !== null
    && runtime.degraded !== undefined && runtime.degraded !== "none";
  var state = {
    shell: model.shell(), uiLang: uiLangOf(snapshot), fields: {}, effective: {},
    userHas: {}, base: {}, planEntries: {}, plan: [],
    issues: [], issueByKey: {}, corrupt: false, runtime: runtime
  };
  // 降级期页面语言取运行时快照（需求 5.4 行 632）：用户层优先会让界面文字
  // 与实际生效值不一致。
  if (degradedRuntime) {
    var runtimeLang = runtimeSettings.uiLang;
    if (runtimeLang === "zh" || runtimeLang === "en") state.uiLang = runtimeLang;
  }
  // 官方模型 `plan()` 的条目是草稿的唯一事实源（设计 §4.3）：有 op 记 op 名
  // （set／unset），无 op ＝非法条目（记 invalid）。读数第二段、来源标记与组级
  // 「有未保存修改」都由这张表判定——不再比较文本与基线。
  var plan = typeof model.plan === "function" ? model.plan() : [];
  state.plan = plan;
  for (var pi = 0; pi < plan.length; pi += 1) {
    var item = plan[pi];
    if (item === null || item === undefined || typeof item.field !== "string") continue;
    state.planEntries[item.field] = item.op === undefined || item.op === null
      ? "invalid" : item.op.op;
  }
  var rawValueLayer = snapshot !== undefined && snapshot !== null ? snapshot.value : undefined;
  var valueLayer = settingsLayerOf(rawValueLayer);
  // 官方快照 base 层（设计 §5.4/§5.6）：清字段（unset 覆盖）后回退的组合层
  // 解析值——chainNumber 与 nextValue 的清空档都用它，不用 schema 默认近似。
  var baseLayer = settingsLayerOf(snapshot !== undefined && snapshot !== null ? snapshot.base : undefined);
  // 用户覆盖层键集（设计 §5.4 清空侧预判的「有覆盖」判据）。
  var userLayer = settingsLayerOf(snapshot !== undefined && snapshot !== null ? snapshot.user : undefined);
  for (var userKey in userLayer) {
    if (Object.prototype.hasOwnProperty.call(userLayer, userKey)) state.userHas[userKey] = true;
  }
  // 坏值明细（设计 §5.7）：运行时状态 ready 时只认服务端 issues（仅 startup 非空，
  // `key:null` ＝ settings 整体损坏，不从投影反推）；RPC 不可用/未就绪时页面侧检测
  // ——值层 settings 非对象恰一条 corrupt，否则用 clientIssues 逐键判定（raw 取
  // 值层原值）。`describe` 未 ready 时无法判定，保持空明细。
  var describeReady = snapshot !== undefined && snapshot !== null
    && (snapshot.status === undefined || snapshot.status === "ready");
  if (runtime.status === "ready") {
    state.issues = Array.isArray(runtime.issues) ? runtime.issues : [];
    // 控制台取证（设计 §5.7）：启动降级期两侧判据都可用时对账——服务端明细与
    // 页面侧检测不一致，各留一行摘要（不进词典、不改呈现；同一组不一致只记一次）。
    if (runtime.degraded === "startup" && describeReady === true) {
      noteIssueSourceMismatch(runtime.issues, pageIssuesOf(rawValueLayer, valueLayer));
    }
  } else if (describeReady === true) {
    state.issues = pageIssuesOf(rawValueLayer, valueLayer);
  }
  for (var issueIndex = 0; issueIndex < state.issues.length; issueIndex += 1) {
    var issue = state.issues[issueIndex];
    if (issue === null || typeof issue !== "object") continue;
    if (issue.key === null) state.corrupt = true;
    else if (typeof issue.key === "string" && state.issueByKey[issue.key] === undefined) {
      state.issueByKey[issue.key] = issue;
    }
  }
  for (var i = 0; i < FIELDS.length; i += 1) {
    var field = FIELDS[i];
    state.fields[field.key] = model.field(field.key);
    // base 层按**全部** FIELDS 投影原始值（缺键与 `null` 要能区分：`hasOwn`）。
    if (Object.prototype.hasOwnProperty.call(baseLayer, field.key)) {
      state.base[field.key] = baseLayer[field.key];
    }
    // 生效值：降级期全部字段读运行时快照（需求 5.4 行 632）；非降级期沿用
    // 毫秒字段、绑定块、Token 块与 agentLang 的既有读数来源。
    if (degradedRuntime) {
      state.effective[field.key] = runtimeSettings[field.key];
    } else if (field.ms === true || field.binding === true || field.token === true
      || field.key === "agentLang") {
      state.effective[field.key] = valueLayer[field.key];
    }
  }
  // 完整下一值（设计 §5.6）：官方 plan 的条目逐键求值，未编辑字段取当前生效
  // 值；整体损坏时按「出厂默认 → 继承层 → 草稿」。阻止保存清单用它判定持久
  // 坏值是否仍未修复（草稿修好即从清单消失）。
  state.describeValue = valueLayer;
  state.nextValue = nextValueOf(state);
  state.clientIssues = clientIssues(state.nextValue);
  state.blockingKeys = blockingKeysOf(state);
  // 修复位置只取启动降级回执（设计 §5.8）：非 startup 时不显示路径块。
  state.fixLocations = runtime.status === "ready" && runtime.degraded === "startup"
    && runtime.fixLocations !== null && typeof runtime.fixLocations === "object"
    && !Array.isArray(runtime.fixLocations) ? runtime.fixLocations : undefined;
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

/**
 * 完整下一值（设计 §5.6）：官方 `plan()` 条目逐键求值，
 * - `set` → 条目值；
 * - `unset` → `base` 层同键值（`Object.hasOwn` 判）否则出厂默认；
 * - 无条目 → 当前生效值（`describe.value`）；整体损坏 → 出厂默认（再叠继承层）。
 * 非法草稿（无 op 条目）本身已由草稿非法清单阻止保存，这里保留当前值、不重复判。
 * @param {object} state - `projectCardState` 的中间状态。
 * @returns {object} 全部 22 键的下一值对象。
 */
function nextValueOf(state) {
  var out = {};
  var i;
  var field;
  var key;
  if (state.corrupt === true) {
    for (i = 0; i < FIELDS.length; i += 1) out[FIELDS[i].key] = fieldDefaultOf(FIELDS[i].key);
    for (i = 0; i < FIELDS.length; i += 1) {
      key = FIELDS[i].key;
      if (Object.prototype.hasOwnProperty.call(state.base, key)) out[key] = state.base[key];
    }
  } else {
    var current = state.describeValue === undefined || state.describeValue === null
      ? {} : state.describeValue;
    for (i = 0; i < FIELDS.length; i += 1) out[FIELDS[i].key] = current[FIELDS[i].key];
  }
  var plan = Array.isArray(state.plan) ? state.plan : [];
  for (i = 0; i < plan.length; i += 1) {
    var item = plan[i];
    if (item === null || item === undefined || typeof item.field !== "string") continue;
    if (FIELDS.some(function (entry) { return entry.key === item.field; }) !== true) continue;
    var op = item.op;
    if (op === undefined || op === null) continue;
    if (op.op === "set") {
      out[item.field] = op.value;
    } else if (op.op === "unset") {
      out[item.field] = Object.prototype.hasOwnProperty.call(state.base, item.field)
        ? state.base[item.field] : fieldDefaultOf(item.field);
    }
  }
  return out;
}

/**
 * 页面侧判据（与服务端判据源同判据，设计 §5.6）：对**完整下一值**逐键求值，
 * 返回 `{key, kind, raw, rawReadable, peers?}` 列表；只供阻止保存与页面原因
 * 文案，不替代服务端 `issues` 的启动明细。条目顺序与服务端一致：冲突 → 数值 →
 * 枚举/jobKind/provider → 布尔 → 名单 → Token → jobKindEmpty；`kind` 取值同表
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
  if (tokenChoicesProblem(value.tokenPresetChoices) !== null) {
    issues.push({
      key: "tokenPresetChoices", kind: "tokenShape", raw: value.tokenPresetChoices,
      rawReadable: readable(value.tokenPresetChoices)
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
  return state !== null && state !== undefined && state.corrupt === true
    && (state.planEntries === undefined
      || !Object.prototype.hasOwnProperty.call(state.planEntries, key));
}

/**
 * 官方 `SettingsFormModel` 的字段寻址是**根平铺**（`value?.[field]`、
 * `path:[field]`，冻结平台模块表的建资产实证）；本包的行 Config 是
 * `settings` 子树形态（设计 §5.1），值投影在 `settings` 键下。适配层把
 * 控制器包装成官方模型看得懂的形状：`value`/`base`/`user` 三层经
 * `settingsLayerOf` 展平，`mutate` 的 op 路径整体加 `settings` 前缀——
 * UI 结构语义不变，只有线上的寻址形状换轨。
 *
 * 保存结局分类（SETTINGS-FEEDBACK-01，需求 5.7.4 行 707/708）：传入
 * `feedback` 时在 mutate 出口拦截——宿主契约为 Promise 布尔（见宿主
 * `dsh-client-ui-settings` ConfigForm.mutate：`true`＝接受；`{ok:false}` 恢复
 * 读取后 `false`＝确认拒绝；promise 拒绝＝传输层断连、无可确认结果）。分类：
 * `saved`（true）／`rejected`（false——走 saveFailed 行）／`unconfirmed`
 *（拒绝路径——渲染层把 SettingsForm 的失败文案换 saveUnconfirmed 行）。
 * 只观察不改写：透传返回值与异常，官方模型行为不受影响。
 *
 * @param {object} scope - 控制器（`ctx.configForms.get(ENTRY)`）。
 * @param {object} [feedback] - 可选反馈记录 `{outcome, seq}`（createCardModel 持有）。
 * @param {Function} [onOutcome] - 结局落定回调（READOUT-01：运行时设置通道重读；
 *   页面提交被拒不改文档、没有文档事件，只有这条显式重读能带出降级说明）。
 * @returns {object} 官方模型可用的同接口控制器视图。
 */
function makeSettingsScopeView(scope, feedback, onOutcome) {
  function flatSnapshot() {
    var snap = scope.getSnapshot();
    if (snap === undefined || snap === null) return snap;
    var flat = {};
    for (var key in snap) {
      if (!Object.prototype.hasOwnProperty.call(snap, key)) continue;
      flat[key] = (key === "value" || key === "base" || key === "user")
        ? settingsLayerOf(snap[key])
        : snap[key];
    }
    return flat;
  }
  /**
   * 整体损坏判据（设计 §5.6）：控制器快照值层的 `settings` 在场、非 null 且非
   * 普通对象（数组/字符串/数字/布尔）。只用于**改写保存路径**；卡级呈现仍以
   * 服务端 `issues` 的 `key:null` 为准。
   */
  function snapshotCorrupt(snap) {
    if (snap === null || snap === undefined || typeof snap !== "object") return false;
    var layer = snap.value;
    if (layer === null || typeof layer !== "object" || Array.isArray(layer)) return false;
    if (!Object.prototype.hasOwnProperty.call(layer, "settings")) return false;
    var raw = layer.settings;
    return raw !== null && (typeof raw !== "object" || Array.isArray(raw));
  }
  /**
   * 整体损坏时的修复写入值（设计 §4.8/§5.6）：继承层 settings（普通对象时）与
   * 本次草稿合并出的完整对象。`unset` 回落到继承层同键值（有则保留），否则从
   * 写入对象删除（schema 默认在解析时补齐）。宿主 `applyPathOp` 对数组先走
   * 数组分支，逐字段 set 无法修复，故整次保存改写成**一次** `set ['settings']`。
   */
  function mergedCorruptSettings(snap, ops) {
    var base = {};
    var baseLayer = snap.base;
    if (baseLayer !== null && typeof baseLayer === "object" && !Array.isArray(baseLayer)
      && baseLayer.settings !== null && typeof baseLayer.settings === "object"
      && !Array.isArray(baseLayer.settings)) {
      for (var key in baseLayer.settings) {
        if (Object.prototype.hasOwnProperty.call(baseLayer.settings, key)) {
          base[key] = baseLayer.settings[key];
        }
      }
    }
    var merged = {};
    for (var baseKey in base) {
      if (Object.prototype.hasOwnProperty.call(base, baseKey)) merged[baseKey] = base[baseKey];
    }
    var list = ops || [];
    for (var i = 0; i < list.length; i += 1) {
      var op = list[i];
      if (op === null || typeof op !== "object" || !Array.isArray(op.path) || op.path.length !== 1) continue;
      var fieldKey = op.path[0];
      if (op.op === "set") {
        merged[fieldKey] = op.value;
      } else if (op.op === "unset") {
        if (Object.prototype.hasOwnProperty.call(base, fieldKey)) merged[fieldKey] = base[fieldKey];
        else delete merged[fieldKey];
      }
    }
    return merged;
  }
  function noteOutcome(outcome, error) {
    if (feedback !== null && feedback !== undefined) {
      feedback.outcome = outcome;
      feedback.seq += 1;
      // 保存失败原因（设计 §5.6 第 8 条）：错误对象可能携带结构化 issues。本次
      // 结局带不上错误对象（宿主只回布尔）时不显示原因行、不猜——并清掉上一次
      // 失败留下的旧错误，不把旧原因挂到新结局上。
      if (outcome === "saved") {
        feedback.errorMessage = undefined;
        feedback.errorIssues = undefined;
      } else if (error !== undefined && error !== null) {
        feedback.errorMessage = error instanceof Error ? error.message
          : typeof error === "string" ? error : undefined;
        feedback.errorIssues = Array.isArray(error.issues) ? error.issues : undefined;
      } else {
        feedback.errorMessage = undefined;
        feedback.errorIssues = undefined;
      }
    }
    // 结局落定即重读运行时状态（saved／rejected／unconfirmed 同判）。重读在
    // ready 时保留旧值，不会闪「未知」；在途时由模型合并为一次补读。
    if (typeof onOutcome === "function") onOutcome(outcome);
  }
  return {
    getSnapshot: flatSnapshot,
    subscribe: function (listener) { return scope.subscribe(listener); },
    mutate: function (ops, revision) {
      var snap = scope.getSnapshot();
      var prefixed;
      if (snapshotCorrupt(snap)) {
        prefixed = [{
          op: "set",
          path: ["settings"],
          value: mergedCorruptSettings(snap, ops || [])
        }];
      } else {
        prefixed = (ops || []).map(function (op) {
          var next = { op: op.op, path: ["settings"].concat(op.path || []) };
          // unset 不携带 value 键（官方 plan 的 op 形状按动作分档，适配层不改形状）。
          if (op.value !== undefined) next.value = op.value;
          return next;
        });
      }
      var promise;
      try {
        promise = scope.mutate(prefixed, revision);
      } catch (syncErr) {
        // 同步抛出同样无结果可确认（受限环境/编程错误）——记录后原样上抛。
        noteOutcome("unconfirmed", syncErr);
        throw syncErr;
      }
      // 旁路观察（不改写返回值、不加结算跳数）：观察回调先于官方模型的 await
      // 续体入队（观察在 mutate 调用时挂上，模型的 await 在其后）——结局在模型
      // 本次通知之前写定，投影随同一次 publish 可见。
      Promise.resolve(promise).then(function (accepted) {
        noteOutcome(accepted === true ? "saved" : "rejected");
      }, function (error) {
        noteOutcome("unconfirmed", error);
      });
      return promise;
    }
  };
}

/**
 * 建卡片模型：控制器先经 `makeSettingsScopeView` 适配（嵌套根 → 官方模型的
 * 平铺寻址），再交给官方 `SettingsFormModel`，`bind` 只调一次，
 * 返回 `{model, store, dispose}`——`dispose` 解除模型对 scope 的订阅。
 *
 * @param {object} ctx - 客户端上下文（`configForms` 由 inject 声明）。
 * @param {object} [settingsRuntime] - 运行时设置状态模型（READOUT-01）；缺席＝
 *   中性 idle（读数显示未知，不伪造生效值）。
 * @returns {object} 卡片模型句柄。
 */
function createCardModel(ctx, settingsRuntime) {
  var scope = ctx.configForms.get(ENTRY);
  // 保存结局记录（SETTINGS-FEEDBACK-01）：由 makeSettingsScopeView 的 mutate
  // 拦截层写入（saved/rejected/unconfirmed），随模型通知投影进卡片状态。
  var saveFeedback = { outcome: null, seq: 0 };
  var view = makeSettingsScopeView(scope, saveFeedback, function () {
    if (settingsRuntime !== undefined && settingsRuntime !== null
      && typeof settingsRuntime.load === "function") settingsRuntime.load();
  });
  var model = new P.SettingsFormModel(view, makeSpecs());
  /** 卡片投影：设置模型状态与运行时状态一起求值。 */
  function project() {
    var projected = projectCardState(model, scope,
      settingsRuntime === undefined || settingsRuntime === null
        ? undefined : settingsRuntime.store.getSnapshot());
    // 保存结局投影（SETTINGS-FEEDBACK-01）：mutate 拦截层先于模型回调写定，
    // 随本次模型通知一起可见；无保存史时 outcome=null（不显任何行）。
    projected.saveFeedback = {
      outcome: saveFeedback.outcome, seq: saveFeedback.seq,
      errorMessage: saveFeedback.errorMessage, errorIssues: saveFeedback.errorIssues
    };
    // 组级「有未保存修改」改由官方 plan 条目判定（设计 §8.3）：键回基线的
    // 文本不产生条目；按钮路径的文本可能等于基线，文本比较会漏标。
    projected.fieldDirty = {};
    for (var key in projected.planEntries) {
      if (Object.prototype.hasOwnProperty.call(projected.planEntries, key)) {
        projected.fieldDirty[key] = true;
      }
    }
    return projected;
  }
  var modelStore = model.bind(project);
  // 运行时状态（issues／fixLocations／降级读数）也是投影输入，而官方模型只在
  // 自己通知时重投影——回执到达（保存后重读、重新连接）而控制器快照未变时，
  // 字段的原值行与标记会滞留到下一次编辑。这里把运行时 store 并入订阅：
  // 任一来源通知都作废缓存，下次取快照时重投影；两来源都没变时返回同一引用。
  var runtimeStore = settingsRuntime !== undefined && settingsRuntime !== null
    && settingsRuntime.store !== undefined && settingsRuntime.store !== null
    && typeof settingsRuntime.store.subscribe === "function" ? settingsRuntime.store : null;
  var cached;
  var store = runtimeStore === null ? modelStore : {
    getSnapshot: function () {
      if (cached === undefined) cached = project();
      return cached;
    },
    subscribe: function (listener) {
      var invalidate = function () { cached = undefined; listener(); };
      var offModel = modelStore.subscribe(invalidate);
      var offRuntime = runtimeStore.subscribe(invalidate);
      return function () { offModel(); offRuntime(); };
    }
  };
  return {
    model: model,
    store: store,
    dispose: function () { model.dispose(); }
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
      && Array.isArray(result.value.presets)) {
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
      // 读取成功但载荷形状无效（目录内容无效，不是服务缺席——UI-PRESET-DIAGNOSIS-01）：
      // 归入一般的「无法读取预设列表」并保留稳定技术码作原因详情，维护者可据此
      // 查到应检查目录内容；服务缺席另有 unavailable 档，不把未知错误归入此项。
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
 * 目标继续授权状态模型（需求 5.7.4「无法确认当前目标继续授权」行，设计
 * §3.7.2 设置卡状态通道）：经宿主行 `async-tools-goal` 命名空间的单方法
 * `state()` 读取 `{state:'on'|'off'|'unknown', generation, revision}`。
 *
 * 与 `createPresetCatalog` 同款世代/序号纪律（§10.1）：服务代理经
 * `attach(service)` 注入（apply 的动态 inject 接线），回执应用前核验世代与
 * 序号，旧代理迟到回执零写入。展示只区分一件事：`ready 且 state ===
 * 'unknown'` → 目标继续组内常驻 `goal.authUnknown` 提示行；其余（on/off、
 * 尚未读到、读取失败）不显示——读取失败不是「授权未知」的证明，缺行胜过
 * 错报。on/off 的显示差异由开关字段自身承担，本模型不重复呈现。
 *
 * 重读触发（设计 §3.7.2）：注入即首读、`settings/document-updated`（本包
 * 宿主行的设置文档）、`connection/reset`；这些只是重读触发，不做本地推断。
 *
 * @returns {object} `{store, load, attach, detach}`——store 快照
 *   `{status:'idle'|'loading'|'ready'|'error', state:undefined|'on'|'off'|'unknown'}`。
 */
function createGoalAuth() {
  var listeners = [];
  // 初始 idle：尚未发起读取时不显示提示行（不同于目录块——首读失败才有可
  // 说的状态，idle 期间零呈现）。
  var snapshot = { status: "idle", state: undefined };
  var service = null;
  var generation = 0;
  var readSeq = 0;
  var pendingReload = false;
  function publish() {
    for (var i = 0; i < listeners.length; i += 1) listeners[i]();
  }
  function applyResult(result) {
    if (result !== null && typeof result === "object" && result.ok === true
      && result.value !== null && typeof result.value === "object"
      && (result.value.state === "on" || result.value.state === "off"
        || result.value.state === "unknown")) {
      snapshot = { status: "ready", state: result.value.state };
    } else {
      // 回执形状不成立＝读取失败（不是 unknown）：不显示提示行。只记错误码或
      // 形状结论，不记载荷。
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] goal auth state read failed",
        result !== null && typeof result === "object" && result.ok === false
          ? (result.error !== null && typeof result.error === "object" ? result.error.code : "no error code")
          : "result shape");
      snapshot = { status: "error", state: undefined };
    }
    publish();
  }
  function startRead() {
    // == null 双判（undefined ＝注入回调给了缺命名空间的 scope，如宿主行尚未
    // 服务该命名空间的窗口）——按服务缺席处理，不抛错。
    if (service == null || typeof service.state !== "function") {
      // 两条静默路径各留一行取证（不进词典、不改呈现）：service 为 null＝
      // 命名空间从未注入（挂载缺失或宿主未提供服务）；有对象无 state＝方法面缺席。
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] goal auth state unavailable",
        service == null ? "service not attached" : "state is not a function");
      snapshot = { status: "error", state: undefined };
      publish();
      return;
    }
    readSeq += 1;
    var myGeneration = generation;
    var mySeq = readSeq;
    snapshot = { status: "loading", state: undefined };
    publish();
    Promise.resolve().then(function () { return service.state(); }).then(function (result) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      applyResult(result);
      if (pendingReload) {
        pendingReload = false;
        load();
      }
    }, function (error) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] goal auth state read rejected", error);
      snapshot = { status: "error", state: undefined };
      publish();
      if (pendingReload) {
        pendingReload = false;
        load();
      }
    });
  }
  function load() {
    if (snapshot.status === "loading") {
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
    attach: function (remoteService) {
      generation += 1;
      service = remoteService;
      pendingReload = false;
      startRead();
    },
    detach: function () {
      generation += 1;
      service = null;
      pendingReload = false;
      snapshot = { status: "error", state: undefined };
      publish();
    }
  };
}

/**
 * 运行时设置状态模型（READOUT-01，设计 §4.2）：经宿主行 `async-tools-settings`
 * 命名空间的单方法 `state()` 读取 `{settings, degraded}`——`settings` 是运行时
 * 实际采用的设置（启动降级时为出厂值、运行中拒绝时为上次合法值），`degraded`
 * ∈ `none|startup|runtime`。
 *
 * 与 `createGoalAuth` 同款世代／序号纪律，但**重读不清值**：已有 `ready` 快照时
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
  var snapshot = { status: "idle", settings: null, degraded: null, issues: [] };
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
        issues: issues, fixLocations: fixLocations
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
    Promise.resolve().then(function () { return service.state(); }).then(function (result) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      inFlight = false;
      applyResult(result);
      if (pendingReload) {
        pendingReload = false;
        load();
      }
    }, function (error) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      inFlight = false;
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] settings runtime state read failed", error);
      snapshot = { status: "error", settings: null, degraded: null, issues: [] };
      publish();
      if (pendingReload) {
        pendingReload = false;
        load();
      }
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

/**
 * Token 停用目录与应用状态模型（需求 3.6.2 反馈通道，设计 :1011；TOKEN-STOP-01）：
 * `createGoalAuth` 同款 generation/readSeq 纪律的只读 store。快照
 * `{status, presets, hostVersion}`——`presets[presetId] = {application, items,
 * inventoryAvailable}`（`async-tools-token-stop` RPC 的回值），`hostVersion`
 * 取 RPC 顶层（读不到为 null）；`status` ∈ idle/loading/ready/error，idle 零
 * 呈现、error 按「目录读取失败」原文呈现并保留草稿（已保存选择不因读取失败
 * 消失）。
 */
function createTokenStopState() {
  var listeners = [];
  var snapshot = { status: "idle", presets: {} };
  var service = null;
  var generation = 0;
  var readSeq = 0;
  var pendingReload = false;
  var retryBudget = 4;
  var retryTimer = null;
  var verifyTimer = null;
  function publish() {
    for (var i = 0; i < listeners.length; i += 1) listeners[i]();
  }
  function validPresets(value) {
    if (value === null || typeof value !== "object"
      || value.presets === null || typeof value.presets !== "object"
      || Array.isArray(value.presets)) return null;
    return value.presets;
  }
  function applyResult(result) {
    var ok = result !== null && typeof result === "object" && result.ok === true;
    var presets = ok ? validPresets(result.value) : null;
    // 宿主版本在 RPC 顶层（lib/host.js:573-576），缺口明细的版本段取自快照；
    // 读不到＝null，呈现侧按需求 5.7.2 省略该段，不冒称。
    var hostVersion = ok
      && result.value !== null && typeof result.value === "object"
      && typeof result.value.hostVersion === "string"
      && result.value.hostVersion !== ""
      ? result.value.hostVersion : null;
    if (presets !== null) {
      snapshot = { status: "ready", presets: presets, hostVersion: hostVersion };
    } else {
      // 回执不成立＝读取失败：网关把传输层失败也包成 {ok:false,error}（不是
      // 拒绝），这里只记错误码或形状结论，不记载荷。
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] token stop state read failed",
        result !== null && typeof result === "object" && result.ok === false
          ? (result.error !== null && typeof result.error === "object" ? result.error.code : "no error code")
          : "result shape");
      snapshot = { status: "error", presets: {} };
    }
    publish();
    // 应用完成后的可靠补读（盲审 P1④）：保存→应用是宿主侧异步确认，设置
    // 广播只会触发首读；读回仍是 unconfirmed（确认未落或进行中）时按有界
    // 预算补读（每轮 attach 至多 4 次、间隔 5s——合计跨度 ≥ 宿主侧 15s 有界
    // 确认窗口；ready 且无 unconfirmed 即归零）。
    var unconfirmed = false;
    if (presets !== null) {
      for (var key in presets) {
        if (!Object.prototype.hasOwnProperty.call(presets, key)) continue;
        var app = presets[key] && presets[key].application;
        if (app !== null && typeof app === "object"
          && app.status === "unconfirmed" && (app.savedRevision ?? 0) > 0) {
          unconfirmed = true;
          break;
        }
      }
    }
    if (unconfirmed && retryBudget > 0 && retryTimer === null) {
      retryBudget -= 1;
      retryTimer = setTimeout(function () {
        retryTimer = null;
        load();
      }, 5000);
    } else if (!unconfirmed) {
      retryBudget = 4;
    }
  }
  function startRead() {
    if (service == null || typeof service.state !== "function") {
      // 两条静默路径各留一行取证（不进词典、不改呈现）：service 为 null＝
      // 命名空间从未注入（挂载缺失或宿主未提供服务）；有对象无 state＝方法面缺席。
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] token stop state unavailable",
        service == null ? "service not attached" : "state is not a function");
      snapshot = { status: "error", presets: {} };
      publish();
      return;
    }
    readSeq += 1;
    var myGeneration = generation;
    var mySeq = readSeq;
    snapshot = { status: "loading", presets: {} };
    publish();
    Promise.resolve().then(function () { return service.state(); }).then(function (result) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      applyResult(result);
      if (pendingReload) {
        pendingReload = false;
        load();
      }
    }, function (error) {
      if (myGeneration !== generation || mySeq !== readSeq) return;
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] token stop state read rejected", error);
      snapshot = { status: "error", presets: {} };
      publish();
      if (pendingReload) {
        pendingReload = false;
        load();
      }
    });
  }
  function load() {
    if (snapshot.status === "loading") {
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
    attach: function (remoteService) {
      generation += 1;
      service = remoteService;
      pendingReload = false;
      retryBudget = 4;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      startRead();
      // 首读复核（盲审 P1④增量：旧 confirmed 首读不触发补读——快照可能来自
      // 上一轮装载的陈旧 confirmed；attach 后固定延迟一次复核读，覆盖陈旧面）。
      if (verifyTimer !== null) clearTimeout(verifyTimer);
      verifyTimer = setTimeout(function () {
        verifyTimer = null;
        if (service === remoteService) load();
      }, 1500);
    },
    detach: function () {
      generation += 1;
      service = null;
      pendingReload = false;
      retryBudget = 4;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (verifyTimer !== null) {
        clearTimeout(verifyTimer);
        verifyTimer = null;
      }
      snapshot = { status: "error", presets: {} };
      publish();
    }
  };
}

/**
 * 中性停用状态 store（props.tokenStop 缺席时的降级读数）：恒 error——停用侧
 * 按「目录读取失败」原文呈现、草稿保留，与旧 TOKEN_STOP_SUPPLY 缺席形态的
 * 呈现语义一致（自建预设/装配降级不炸组件）。
 */
function tokenStopNeutralStore() {
  return {
    store: {
      subscribe: function () { return function () {}; },
      getSnapshot: function () { return { status: "error", presets: {} }; }
    },
    load: function () {}
  };
}

/**
 * 渲染预设功能绑定块（需求 9.4.2，表单末尾的独立块；不经 FieldShell——
 * 复选框组不是单值控件）。结构：
 * - 块头：组标题（词典键 `boundPresets`；不是单值控件的 label——条目组经
 *   `aria-labelledby` 指向它取得组名，RA-BIND-LABEL）＋带圈问号帮助
 *   （`help.boundPresets`，开合模式照 `FieldShell`）＋「刷新」按钮（只重读
 *   目录，不碰草稿/保存/mutate）；
 * - 生效值行：当前生效名单（value 层）＋覆盖徽标＋恢复默认按钮（走通用字段
 *   重置 → unset 只清用户覆盖；生效值按配置优先级重取——组合层仍配置时保持
 *   组合值，组合层与用户覆盖都不在时才是 schema 默认两预设）；
 * - 状态行：loading／目录空（与失败区分）／失败（带原因＋重试）；
 * - 条目行：目录项 = 原生 checkbox（键盘与辅助技术天然可操作）＋宿主显示名称
 *   （不由本包翻译）＋ID 小字；`broken` 项（truthy 即异常——宿主实测是诊断
 *   字符串，RA-BIND-BROKEN）已绑定可取消、未绑定禁选，注记显示异常标记并附
 *   诊断原因原文（布尔 true 无原因可附时只显标记）；已绑定但不在目录的 ID
 *   保留条目（注记「未在当前预设列表中发现」）、可取消——目录只用于发现与
 *   展示，不改变既有绑定；失败态下列表区退回已保存绑定（value 层）。
 * 草稿存于设置表单模型（JSON 串经 spec 往返），刷新期间未保存勾选原样。
 *
 * @param {object} props - `{state, model, t, catalog}`。
 * @returns {object} React 元素。
 */
/** 预设展示行/候选合并（SETTINGS-PRESET-STATE-01，需求 5.4.1、8.4-4、§10.1
 * F04）：目录 ready 时＝目录项 ∪ 已保存但目录缺席的条目 ∪ 草稿中不在目录的
 * 已勾选 ID（缺席条目标 absent——保留展示、可取消）；loading/error 时＝已
 * 保存 ∪ 草稿的并集（不标 absent——目录未到场不是条目缺席，读取状态由状态
 * 行标注，preset.partial 说明行在场）。重复 ID 只出现一次；序＝目录序 →
 * 已保存序 → 草稿序。绑定块与 Token 优化块共用（Token 块只取 id 列）。
 * RA-BIND-BROKEN：宿主 agentPresets.list 的 broken 是**诊断字符串**（装载
 * 失败 = error.message，多行以 \n 连接；可用项缺省该键），按 truthy 判异常、
 * 原文透传（preset.viewDetails／preset.reason，需求 5.7.6）。 */
function presetCandidateRows(catalogReady, catalogItems, savedIds, draftIds) {
  var rows = [];
  var listed = {};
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

/**
 * 范围摘要的预设名单文本（需求 5.7.6：`{预设列表}` 用真实显示名，缺名用 ID；需
 * 区分同名对象时同时显示 ID）。目录就绪时按 ID 取宿主目录里的显示名称——名称由
 * 宿主提供，本包不翻译；目录未就绪（尚未读取、读取中、失败）或 ID 不在目录
 * （自定义预设、目录缺席）时没有可用名称，显示 ID 原文。目录里有两个及以上
 * 条目同名时（无论是否都进了名单），名单中该名称的条目写成「显示名（ID）」，
 * 与 Token 块预设选择器的写法一致。
 * @param {object} catalogState - 目录快照（`{status, items}`）。
 * @param {string[]} ids - 预设 ID 名单，显示顺序与传入顺序一致。
 * @returns {string[]} 每个 ID 的显示文本。
 */
function presetSummaryNames(catalogState, ids) {
  var names = Object.create(null);
  var sameName = Object.create(null);
  if (catalogState !== null && catalogState !== undefined && catalogState.status === "ready"
    && Array.isArray(catalogState.items)) {
    for (var i = 0; i < catalogState.items.length; i += 1) {
      var item = catalogState.items[i];
      if (item === null || typeof item !== "object" || typeof item.id !== "string") continue;
      if (typeof item.name !== "string" || item.name === "" || item.name === item.id) continue;
      names[item.id] = item.name;
      sameName[item.name] = (sameName[item.name] || 0) + 1;
    }
  }
  return ids.map(function (presetId) {
    var name = names[presetId];
    if (name === undefined) return presetId;
    return sameName[name] > 1 ? name + "（" + presetId + "）" : name;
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
  var helpOpenState = React.useState(false);
  var helpOpen = helpOpenState[0];
  var setHelpOpen = helpOpenState[1];
  var id = "plugin-config-boundPresets";
  var messageId = id + "-message";
  var helpId = id + "-help";
  // RA-BIND-LABEL：组标题语义。块头不是单值控件的 label（复选框各有自己的
  // label for 绑定），标题元素带 id、由条目组的 aria-labelledby 指向——组名
  // 即可见标题（不再另立 aria-label 文案，也不留指向不存在控件的 htmlFor）。
  var titleId = id + "-title";
  var label = t("boundPresets");
  var help = resolveCopy(t, "help.boundPresets");
  var helpA11y = help === undefined ? undefined
    : t("help.a11yName").replace("{名称}", label);
  var hint = resolveCopy(t, "hint.boundPresets");
  var disabled = !state.shell.writable;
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
  var rows = presetCandidateRows(
    catalogState.status === "ready",
    catalogState.status === "ready" ? catalogState.items : null,
    effective, draft);
  var draftIndex = {};
  var i;
  for (i = 0; i < draft.length; i += 1) draftIndex[draft[i]] = true;
  // 摘要行（需求 5.7.6）：已保存范围摘要常驻（当前适用／当前不应用）；草稿
  // 名单与已保存名单不一致时另起「保存后适用」行（空草稿名单用空名单档）——
  // 未保存的勾选不冒充已保存。两行的 `{预设列表}` 都用目录显示名
  //（`presetSummaryNames`：缺名用 ID、同名附 ID）。
  var sameSet = JSON.stringify(draft.slice().sort()) === JSON.stringify(effective.slice().sort());
  var draftSummary = sameSet ? null : (draft.length > 0
    ? t("presets.appliesTo").replace("{预设列表}", presetSummaryNames(catalogState, draft).join(", "))
    : t("presets.appliesToNone"));
  // 暂存清除（设计 §5.5；SETTINGS-PRESET-STATE-01 修正）：判据＝用户层覆盖在
  // 场**且**字段的暂存写不再是 set——官方模型对「清除自定义值」（resetField
  // 暂存 clear 档、文本回基线形态）与空文本编辑（parse 空串得 clear）都使
  // field().overridden 变 false（非暂存时 overridden 恒等于用户层在场），保存
  // 计划即 unset；草稿非法时保存被禁用，不预告移除。显式空名单（'[]'）是合法
  // 用户覆盖（two-planes P20②、设计 §5.4.2 与 unset 区分）——overridden 仍为
  // true，不标移除、照显「已自定义」与清除按钮，也不因已保存空名单常驻标记；
  // 未保存的空名单草稿走上方「保存后适用（空名单档）」摘要行。
  var pendingRemoval = state.userHas.boundPresets === true
    && fieldState.overridden !== true
    && fieldState.invalid !== true;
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
  var describedBy = messageId
    + (needsFix === undefined ? "" : " " + factId)
    + (reason === undefined ? "" : " " + reasonId);
  return React.createElement("div", {
    className: "ats-enum-field", key: "boundPresets",
    id: id, tabIndex: -1,
    role: "group",
    "aria-labelledby": titleId,
    "aria-describedby": describedBy,
    "aria-invalid": blockInvalid ? true : undefined
  },
    React.createElement("div", { className: "ats-enum-head" },
      React.createElement("span", { className: "ats-enum-labelGroup" },
        React.createElement("span", { className: "ats-enum-label", id: titleId }, label),
        help === undefined ? null : React.createElement("button", {
          type: "button",
          className: "ats-help-button",
          "aria-label": helpA11y,
          "aria-expanded": helpOpen,
          "aria-controls": helpId,
          onClick: function () { setHelpOpen(!helpOpen); }
        }, React.createElement(P.IconQuestionOutlineRegular, { size: 14 }))),
      React.createElement("span", { className: "ats-enum-badges" },
        fieldState.overridden === true && !pendingRemoval
          ? React.createElement(P.Tag, { tone: "neutral" }, t("overridden")) : null,
        fieldState.overridden === true && !pendingRemoval
          ? React.createElement("button", {
            type: "button", className: "ats-enum-reset", disabled: disabled,
            onClick: function () { actions.resetField("boundPresets"); }
          }, t("reset")) : null,
        pendingRemoval
          ? React.createElement("span", { className: "ats-group-mark" }, t("pendingRemoval")) : null),
      React.createElement("button", {
        type: "button", className: "ats-enum-reset",
        disabled: catalogState.status === "loading",
        onClick: function () { props.catalog.load(); }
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
    React.createElement("p", { id: messageId, className: "ats-enum-message" },
      (hint !== undefined ? hint + "\n" : "")
      + (effective.length > 0
        ? t("preset.effectiveList").replace("{预设列表}", presetSummaryNames(catalogState, effective).join(", "))
        : t("preset.noneBound")),
      draftSummary === null ? null : React.createElement("br", null),
      draftSummary === null ? null : React.createElement("span", { className: "ats-sec-input" }, draftSummary)),
    // 状态行（需求 5.7.6）：读取中/失败时条目区退回已存绑定∪草稿（§10.1，
    // F04），按读取状态标注——loading、失败（可重试）、目录空（与失败区分）、
    // 服务缺席（与普通失败区分）；读取中/失败且只显示已有项时加「当前只显示
    // 已有选择和未保存的修改」说明行。
    catalogState.status === "loading"
      ? React.createElement("p", { className: "ats-enum-message" }, t("preset.loading"))
      : catalogState.status === "ready" && rows.length === 0
      ? React.createElement("p", { className: "ats-enum-message" }, t("preset.empty"))
      : catalogState.status === "error"
      ? React.createElement(React.Fragment, null,
        React.createElement("p", { className: "ats-enum-message", "aria-invalid": true },
          catalogState.unavailable === true
            ? t("preset.unavailable")
            : t("preset.failed"),
          " ",
          React.createElement("button", {
            type: "button", className: "ats-enum-reset",
            onClick: function () { props.catalog.load(); }
          }, t("preset.retry"))),
        // 读取失败的原因详情（需求 5.4「读取失败说明原因」；UI-PRESET-DIAGNOSIS-01）：
        // 一般失败与目录内容无效都给出原始原因或稳定技术码；确知服务缺席时上面
        // 已有专属原文，不再重复原因行。
        catalogState.unavailable === true
          || typeof catalogState.error !== "string" || catalogState.error === ""
          ? null
          : React.createElement("p", { className: "ats-enum-message ats-preset-reason" },
            t("preset.reason").replace("{原因}", catalogState.error)))
      : null,
    catalogState.status !== "ready" && rows.length > 0
      ? React.createElement("p", { className: "ats-enum-message" }, t("preset.partial"))
      : null,
    rows.length > 0 ? React.createElement("ul", {
      // UI-SETTINGS-AX + 需求 5.7.4「适用预设目录入口」：选择列表以目录入口
      // 词典键为可及名（组标题管分组语义，入口键管选择控制），说明行随
      // describedby 常驻可达（需求 §5.4「常驻说明」对非字段控件同样成立）。
      className: "ats-preset-list", role: "group",
      "aria-label": t("preset.chooseEntry"),
      "aria-describedby": needsFix === undefined ? messageId : messageId + " " + factId
    }, rows.map(function (row) {
      var checked = draftIndex[row.id] === true;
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
          row.name !== undefined ? row.name : row.id,
          row.name !== undefined && row.name !== row.id
            ? React.createElement("span", { className: "ats-preset-id" }, row.id) : null),
        row.absent === true
          ? React.createElement("span", { className: "ats-preset-note" }, t("preset.absent"))
          : row.broken !== undefined
          ? React.createElement("span", { className: "ats-preset-note" },
            // 异常标记（需求 5.7.6）：装载失败条目显「此预设未能加载」；宿主
            // 诊断字符串（可能多行）经「查看详情」展开、原文随「原因：」透传
            //（RA-BIND-BROKEN，5.7.1 保留原样）；布尔 true（无诊断可给）只显标记。
            t("preset.broken"),
            typeof row.broken === "string" && row.broken !== ""
              ? React.createElement(BrokenDetails, { reason: row.broken, t: t })
              : null)
          : null);
    })) : null,
    helpOpen && help !== undefined ? React.createElement("div", {
      id: helpId,
      role: "region",
      "aria-label": helpA11y,
      className: "ats-help-region"
    }, String(help).split("\n\n").map(function (paragraph, index) {
      return React.createElement("p", { key: index }, paragraph);
    })) : null);
}

/**
 * Token 优化的按预设选择块（需求 5.4.1/5.4.2/5.7.13，设计 §5.4.2/§5.5/§5.6）：
 * 头部＝编辑对象（预设选择器——「选择预设只是切换编辑对象」，批准原文
 * `preset.chooseEntry` 作入口名）＋已保存范围摘要行；两个默认收起的子组：
 * 「行为纪律」（16 条开关＋逐条原文预览——预览语言跟 `agentLang` 草稿、带
 * 「待保存的提示语言」横幅）与「工具与插件」（本轮只呈现「无法单独停用」
 * 缺口状态：版本／预设／条目／原因两语呈现，不做停用动作、不写
 * `tools.restrict`——设计 §3.8.2 本轮边界）。
 *
 * 总开关关闭不限制本块：已保存选择与原文预览照常可见、可改可保存（需求
 * 5.4.2）；开关只控制后续请求是否组稿注入（模型侧行为，设置页不重复状态）。
 * 停用候选按实际供应呈现：服务端目录就绪的预设列出逐条目供应态；读不到目录
 * 时（读取失败，或本包自有预设被服务端标 foreign）两栏按「无法读取此预设的
 * 工具与插件」呈现、已保存引用仍可撤销；第三方预设被标 foreign 时候选表不
 * 适用，按空名单句呈现。两栏都不留无文字的空列表（见 `stopRows`）。
 * 原文跨语言读取直查词典表（`token.guidance.{id}` 两语都在词典，测试互锚）。
 *
 * @param {object} props - `{state, model, t, catalog}`。
 * @returns {object} React 元素。
 */
function TokenChoicesBlock(props) {
  var state = props.state;
  var model = props.model;
  var t = props.t;
  var catalogState = React.useSyncExternalStore(
    props.catalog.store.subscribe, props.catalog.store.getSnapshot);
  var fieldState = state.fields.tokenPresetChoices;
  var draft = decodeTokenDraft(fieldState.text);
  var draftOk = draft !== null && tokenChoicesProblem(draft) === null;
  var effective = state.effective.tokenPresetChoices !== null
    && typeof state.effective.tokenPresetChoices === "object"
    && !Array.isArray(state.effective.tokenPresetChoices)
    ? state.effective.tokenPresetChoices : {};
  var disabled = !state.shell.writable;
  var actions = model.actions();
  var id = "plugin-config-tokenPresetChoices";
  var messageId = id + "-message";
  // 编辑对象（会话内保持、离开页面丢弃）：候选清单变化时保持仍有效的选择。
  var editState = React.useState(undefined);
  var editing = editState[0];
  var setEditing = editState[1];
  // 两个子组的开合与逐条预览的开合是组件局部 state（同字段帮助的状态隔离）。
  var guidanceOpenState = React.useState(false);
  var guidanceOpen = guidanceOpenState[0];
  var setGuidanceOpen = guidanceOpenState[1];
  var stopOpenState = React.useState(false);
  var stopOpen = stopOpenState[0];
  var setStopOpen = stopOpenState[1];
  var previewState = React.useState({});
  var previewOpen = previewState[0];
  var setPreviewOpen = previewState[1];
  // 预览语言（需求 5.7.13）：跟 agentLang 草稿（待保存的提示语言），草稿非法
  // 或未动时用生效值；不一致时预览区加横幅（原文按该语言直查词典表）。
  var langDraft = state.fields.agentLang.text;
  var langEffective = state.effective.agentLang === "zh" ? "zh" : "en";
  var previewLang = langDraft === "zh" || langDraft === "en" ? langDraft : langEffective;
  var previewUnsaved = previewLang !== langEffective;
  // 候选预设（presetCandidateRows，SETTINGS-PRESET-STATE-01）：ready 态＝目录
  // 项 ∪ 已保存选择 ∪ 草稿键（目录缺席的已保存/草稿预设仍是合法编辑对象，
  // 候选清单变化时保持仍有效的选择）；loading/error 态＝已保存选择 ∪ 草稿键
  // 的并集（§5.4.1 同款：未保存的草稿条目不因读取失败消失，仍可见、可改、
  // 可保存）。
  var candidateIds = presetCandidateRows(
    catalogState.status === "ready",
    catalogState.status === "ready" ? catalogState.items : null,
    Object.keys(effective),
    draft === null ? [] : Object.keys(draft)
  ).map(function (row) { return row.id; });
  var current = editing !== undefined && candidateIds.indexOf(editing) !== -1
    ? editing
    : (candidateIds.length > 0 ? candidateIds[0] : "");
  // 草稿的当前预设条目（宽容解码：非法草稿按无草稿处理，不在块内爆开）。
  var draftEntry = draftOk && draft[current] !== undefined && draft[current] !== null
    && typeof draft[current] === "object" && !Array.isArray(draft[current]) ? draft[current] : {};
  var draftGuidance = Array.isArray(draftEntry.guidance)
    ? draftEntry.guidance.filter(function (gid) { return typeof gid === "string" && gid.length > 0; })
    : [];
  var guidanceIndex = {};
  for (var i = 0; i < draftGuidance.length; i += 1) guidanceIndex[draftGuidance[i]] = true;
  function writeChoices(next) {
    actions.edit("tokenPresetChoices", tokenChoicesJson(next));
  }
  function toggleDiscipline(gid, checked) {
    var base = draftOk && draft !== null ? draft : {};
    var entry = base[current] !== undefined && base[current] !== null
      && typeof base[current] === "object" && !Array.isArray(base[current])
      ? base[current] : {};
    var guidance = Array.isArray(entry.guidance)
      ? entry.guidance.filter(function (x) { return typeof x === "string"; }) : [];
    var without = guidance.filter(function (x) { return x !== gid; });
    if (checked) without.push(gid);
    var next = {};
    var presetIds = Object.keys(base);
    for (var p = 0; p < presetIds.length; p += 1) {
      if (presetIds[p] === current) continue;
      next[presetIds[p]] = base[presetIds[p]];
    }
    var members = {};
    if (without.length > 0) members.guidance = canonicalGuidanceIds(without);
    if (Array.isArray(entry.disabledPlugins) && entry.disabledPlugins.length > 0) {
      members.disabledPlugins = entry.disabledPlugins;
    }
    if (Array.isArray(entry.disabledTools) && entry.disabledTools.length > 0) {
      members.disabledTools = entry.disabledTools;
    }
    if (Object.keys(members).length > 0) next[current] = members;
    writeChoices(next);
  }
  // 已保存范围摘要（与绑定块同款分键：已保存「当前适用」常驻；草稿键集与
  // 已保存不一致时另起「保存后适用」行——未保存的选择不冒充已保存）。两行的
  // `{预设列表}` 都用目录显示名（`presetSummaryNames`：缺名用 ID、同名附 ID）。
  var effectiveIds = Object.keys(effective).sort();
  var draftIdsSorted = draftOk && draft !== null ? Object.keys(draft).sort() : effectiveIds;
  var sameKeys = JSON.stringify(draftIdsSorted) === JSON.stringify(effectiveIds);
  var hint = resolveCopy(t, "hint.tokenPresetChoices");
  var draftSummary = sameKeys ? null : (draftIdsSorted.length > 0
    ? t("presets.appliesTo").replace("{预设列表}", presetSummaryNames(catalogState, draftIdsSorted).join(", "))
    : t("presets.appliesToNone"));
  // 暂存清除（与 boundPresets 同判据，见该处注释）：显式空对象 '{}' 是合法用户
  // 覆盖（设计 §5.4.2 与 unset 区分）——不标移除、照显徽标与清除按钮；真清除
  // （resetField 的 clear 暂存或空文本编辑）＝ overridden 离开 true，保存计划
  // unset。草稿非法时保存被禁用，不预告移除。
  var pendingRemoval = state.userHas.tokenPresetChoices === true
    && fieldState.overridden !== true
    && fieldState.invalid !== true;
  // 停用侧（TOKEN-STOP-01，需求 3.6.2/5.7.13；设计 §1.5/§2）：服务端目录驱动
  // （`async-tools-token-stop` RPC → 基线×组合清单×已保存选择的逐条目供应态），
  // 客户端不做静态供应断定。可停用条目＝勾选开关写 wire（disabledPlugins/
  // disabledTools 的 RowRef/ToolRef，tokenChoicesJson 保存）；不可停用条目按
  // 状态原文呈现（absent/已停用/父插件停用/无法单独停用），读取失败按
  // readFailed 原文并保留草稿。present 在真机取证前按缺口呈现（不独立停用）。
  // props.tokenStop 缺席（旧调用形态/装配降级）＝中性 error store（readFailed
  // 呈现，草稿保留），不抛错。
  var neutralStop = tokenStopNeutralStore();
  var tokenStopModel = props.tokenStop !== undefined && props.tokenStop !== null
    ? props.tokenStop : neutralStop;
  var tokenStopState = React.useSyncExternalStore(
    tokenStopModel.store.subscribe, tokenStopModel.store.getSnapshot);
  var stopServer = tokenStopState.status === "ready"
    && tokenStopState.presets[current] !== undefined && tokenStopState.presets[current] !== null
    ? tokenStopState.presets[current] : null;
  // 宿主版本（状态 RPC 顶层；解析不到＝null ⇒ 缺口明细省略版本段，不冒称）。
  var hostVersion = tokenStopState.status === "ready"
    && typeof tokenStopState.hostVersion === "string" && tokenStopState.hostVersion !== ""
    ? tokenStopState.hostVersion : null;
  var draftStopPlugins = draftOk && Array.isArray(draftEntry.disabledPlugins)
    ? draftEntry.disabledPlugins : [];
  var draftStopTools = draftOk && Array.isArray(draftEntry.disabledTools)
    ? draftEntry.disabledTools : [];
  var draftStopKeys = {};
  for (var sp = 0; sp < draftStopPlugins.length; sp += 1) {
    draftStopKeys[tokenRefSortKey(draftStopPlugins[sp])] = "plugin";
  }
  for (var st = 0; st < draftStopTools.length; st += 1) {
    draftStopKeys[tokenRefSortKey(draftStopTools[st])] = "tool";
  }
  function toggleStop(itemId, checked) {
    var anchor = TOKEN_STOP_REFS[itemId];
    if (anchor === undefined) return;
    var base = draftOk && draft !== null ? draft : {};
    var entry = base[current] !== undefined && base[current] !== null
      && typeof base[current] === "object" && !Array.isArray(base[current])
      ? base[current] : {};
    var isTool = anchor.tool !== undefined;
    var list = isTool
      ? (Array.isArray(entry.disabledTools) ? entry.disabledTools.slice() : [])
      : (Array.isArray(entry.disabledPlugins) ? entry.disabledPlugins.slice() : []);
    var key = tokenRefSortKey(anchor);
    var kept = list.filter(function (ref) { return tokenRefSortKey(ref) !== key; });
    if (checked) kept.push(isTool
      ? { path: anchor.path.slice(), module: anchor.module, tool: anchor.tool }
      : { path: anchor.path.slice(), module: anchor.module });
    kept.sort(function (a, b) { return tokenRefSortKey(a) < tokenRefSortKey(b) ? -1 : 1; });
    var next = {};
    var presetIds = Object.keys(base);
    for (var p = 0; p < presetIds.length; p += 1) {
      if (presetIds[p] === current) continue;
      next[presetIds[p]] = base[presetIds[p]];
    }
    var members = {};
    if (Array.isArray(entry.guidance) && entry.guidance.length > 0) {
      members.guidance = entry.guidance;
    }
    if (!isTool && kept.length > 0) members.disabledPlugins = kept;
    if (isTool && kept.length > 0) members.disabledTools = kept;
    if (Array.isArray(entry.disabledTools) && entry.disabledTools.length > 0 && !isTool) {
      members.disabledTools = entry.disabledTools;
    }
    if (Array.isArray(entry.disabledPlugins) && entry.disabledPlugins.length > 0 && isTool) {
      members.disabledPlugins = entry.disabledPlugins;
    }
    if (Object.keys(members).length > 0) next[current] = members;
    writeChoices(next);
  }
  function serverItemOf(itemId) {
    if (stopServer === null || !Array.isArray(stopServer.items)) return null;
    for (var s = 0; s < stopServer.items.length; s += 1) {
      if (stopServer.items[s] !== null && typeof stopServer.items[s] === "object"
        && stopServer.items[s].id === itemId) {
        return stopServer.items[s];
      }
    }
    return null;
  }
  function stopItemState(itemId) {
    if (stopServer === null || stopServer.inventoryAvailable !== true
      || stopServer.healthy === false) return "unknown";
    var found = serverItemOf(itemId);
    return found === null || found.state === undefined ? "unknown" : found.state;
  }
  // 对账失败的逐条投影（服务端 restrictFailed.tools）：工具照常可见，行内按
  // 「无法单独停用」呈现，不冒称已停（盲审 P1③/P1④）。
  function restrictFailedSet() {
    var failed = stopServer && stopServer.restrictFailed
      && Array.isArray(stopServer.restrictFailed.tools) ? stopServer.restrictFailed.tools : [];
    var set = {};
    for (var f = 0; f < failed.length; f += 1) set[failed[f]] = true;
    return set;
  }
  // 联动说明（需求 :1289／:656；设计 :994-:997）：停用/父停用态与已勾选待保存
  // 行都按 `token.effect.*` **锁定词典键**呈现——「一并关闭：{工具列表}」与逐条
  // 「仍可用」说明。**实际供应由服务端核对基线行后随条目下发**
  // （item.affects／item.retained＝`[{id, supplied}]`）：客户端只列 supplied
  // 为真的入口，不再查候选目录（联动入口多不在候选表里，旧查法恒 unknown）。
  // 联动入口只在确有影响时列；已勾选但尚未应用的行同样在保存前列出将受影响的
  // 入口（需求 :656「在保存前注明」，是预告不是生效声明），保留说明仍只随
  // 服务端取证 stopped／parent-disabled 发。不新增词典原文。
  function alsoTurnsOffOf(serverItem) {
    if (serverItem === null || !Array.isArray(serverItem.affects)) return null;
    var names = [];
    for (var a = 0; a < serverItem.affects.length; a += 1) {
      var row = serverItem.affects[a];
      if (row === null || typeof row !== "object" || row.supplied !== true) continue;
      var affectId = String(row.id);
      names.push(DICTIONARIES[previewLang]["token.item." + affectId + ".label"] || affectId);
    }
    // 列表分隔符按预览语言取：中文用顿号，英文用逗号加空格（英文档不得出现「、」）。
    var separator = previewLang === "zh" ? "、" : ", ";
    return names.length > 0 ? t("token.effect.alsoTurnsOff").replace("{工具列表}", names.join(separator)) : null;
  }
  function effectNotesOf(item, state) {
    if (state !== "stopped" && state !== "parent-disabled") return null;
    var effects = item.effects;
    var serverItem = serverItemOf(item.id);
    if (effects === undefined || effects === null || serverItem === null) return null;
    var notes = [];
    var alsoNote = alsoTurnsOffOf(serverItem);
    if (alsoNote !== null) notes.push(alsoNote);
    var retained = Array.isArray(effects.retained) ? effects.retained : [];
    var serverRetained = Array.isArray(serverItem.retained) ? serverItem.retained : [];
    for (var r = 0; r < retained.length; r += 1) {
      var rule = retained[r];
      if (rule === null || typeof rule !== "object") continue;
      if (typeof rule.requires === "string") {
        var supplied = false;
        for (var s = 0; s < serverRetained.length; s += 1) {
          if (serverRetained[s] !== null && typeof serverRetained[s] === "object"
            && serverRetained[s].id === rule.requires && serverRetained[s].supplied === true) {
            supplied = true;
            break;
          }
        }
        if (!supplied) continue;
      }
      notes.push(t("token.effect." + rule.key));
    }
    return notes.length > 0 ? notes : null;
  }
  // 单条停用行构造：行内状态与开关闭包经**函数参数**逐条绑定——循环里的 var
  // 是函数级作用域，循环完成后闭包会共享最后一项（sloppy 模式亦然）。
  function stopRowOf(item) {
    var state = stopItemState(item.id);
    var anchor = TOKEN_STOP_REFS[item.id];
    var serverItem = serverItemOf(item.id);
    var checkedKey = tokenRefSortKey(anchor);
    var checked = Object.prototype.hasOwnProperty.call(draftStopKeys, checkedKey);
    var restrictFailed = restrictFailedSet();
    var restrictFailedHit = restrictFailed[anchor.tool === undefined ? item.id : anchor.tool] === true;
    // 可停用性由服务端目录决定（state×stoppable×清单在场）；pendingEvidence 与
    // 对账失败条目一律不给动作（缺口呈现，选择保留）。**清单不可读或代不健康
    // 不给新增动作**（盲审第三轮 P2③；四轮返修 P2②：healthy=false 时逐条
    // unknown——已保存选择改走行内撤销开关）。
    var actionable = anchor.pendingEvidence !== true
      && stopServer !== null && stopServer.inventoryAvailable === true
      && stopServer.healthy !== false
      && serverItem !== null && serverItem.stoppable === true
      && !restrictFailedHit;
    var note = null;
    var detail = null;
    if (state === "stopped") {
      // 已停用行明确标注（盲审 P2增量）——状态与动作分开：stopped 恒标注，
      // 与开关是否可操作无关。九轮补充①（6ff825a6 八轮终审）：reason＝
      // session-restriction-applied 的 stopped 只证会话层——不显示「已停用」，
      // 按既有键如实说「已保存，尚未确认生效」（仅整组 confirmed 的 stopped
      // 才是工具实际撤除）。
      if (serverItem !== null && serverItem.reason === "session-restriction-applied") {
        note = t("token.state.applicationUnknown");
      } else {
        note = t("token.state.disabled");
        if (restrictFailedHit) {
          note = t("token.state.notIndependentlySupported");
        }
      }
    } else if (state === "scheduled") {
      // restrict 条目的 deny 已登记、尚无 Agent 实际挂上（四轮返修 P2②：登记
      // ≠ 已停）：用既有键如实说「已保存，尚未确认生效」，不冒称已停。
      note = t("token.state.applicationUnknown");
    } else if (!actionable) {
      note = state === "native-off" ? t("token.state.disabled")
        : state === "parent-disabled" ? t("token.state.parentDisabled")
          : state === "absent" ? t("token.state.absent")
            : state === "unknown" ? t("token.state.readFailed")
              : t("token.state.notIndependentlySupported");
    }
    if (note !== null && note === t("token.state.notIndependentlySupported") && detail === null) {
      // 「无法单独停用」的缺口明细（需求 :1288「须明确标明版本、预设和条目」
      // ——版本取状态 RPC 的 hostVersion，解析不到则省略该段）；原因用稳定
      // 短横码（pending-evidence/inventory-unavailable/restrict-failed）。本轮
      // 仅把 pending-evidence 从普通文字移开原码——行内改用人读句，明细仍保留
      // 版本、预设与条目；原始原因数据留在状态数据面。其余短横码照旧（不吞）。
      var reason = serverItem !== null && serverItem.reason !== undefined
        ? String(serverItem.reason) : null;
      if (reason === null && restrictFailedHit) reason = "restrict-failed";
      if (reason !== null) {
        var detailParts = [];
        if (hostVersion !== null) detailParts.push(hostVersion);
        detailParts.push(current, item.id);
        if (reason !== "pending-evidence") detailParts.push(reason);
        detail = detailParts.join("·");
        if (reason === "pending-evidence") note = t("token.state.pendingEvidenceUnverified");
      }
    }
    var notes = effectNotesOf(item, state);
    // 保存前预告（需求 :656）：已勾选、尚未经服务端取证生效的条目，也列出
    // 保存后实际会一并关闭的入口；措辞沿用「一并关闭」锁定原文，不写生效声明。
    if (notes === null && checked && (state !== "stopped" && state !== "parent-disabled")) {
      var pendingThenOff = alsoTurnsOffOf(serverItem);
      if (pendingThenOff !== null) notes = [pendingThenOff];
    }
    var isToolRef = anchor.tool !== undefined;
    return React.createElement("li", { key: item.id, className: "ats-preset-item" },
      actionable
        ? React.createElement("button", {
          type: "button", role: "switch",
          id: id + "-stop-" + item.id,
          className: "ats-switch",
          "aria-checked": checked,
          "aria-label": t("token.item." + item.id + ".label"),
          disabled: disabled,
          onClick: function () { toggleStop(item.id, !checked); }
        }, React.createElement("span", { className: "ats-switch-thumb" }))
        : checked
          // 不可新增动作但已保存过停用引用 ⇒ 行内**撤销**开关（盲审第三轮
          // P2③：清单不可读/缺口/对账失败不锁死已有选择）。
          ? React.createElement("button", {
            type: "button", role: "switch",
            id: id + "-stop-revoke-" + item.id,
            className: "ats-switch",
            "aria-checked": true,
            "aria-label": t("token.item." + item.id + ".label"),
            disabled: disabled,
            onClick: function () { removeStopRef(anchor, isToolRef); }
          }, React.createElement("span", { className: "ats-switch-thumb" }))
          : null,
      // 无动作行没有可关联控件：label 无 for，用普通正文样式（不借 ID 小字）。
      React.createElement("label", {
        htmlFor: actionable || checked ? id + "-stop-" + (actionable ? item.id : "revoke-" + item.id) : undefined
      }, t("token.item." + item.id + ".label")),
      React.createElement("span", { className: "ats-preset-id" }, item.id),
      React.createElement("span", { className: "ats-preset-note" },
        t("token.item." + item.id + ".hint")),
      note !== null
        ? React.createElement("span", { className: "ats-preset-note" }, note) : null,
      detail !== null
        ? React.createElement("span", { className: "ats-preset-id" }, "(" + detail + ")") : null,
      notes !== null
        ? notes.map(function (line, at) {
          return React.createElement("span", {
            key: "fx" + String(at), className: "ats-preset-note"
          }, line);
        })
        : null);
  }
  /** 按行身份撤销一条停用草稿（盲审 P2增量：目录读取失败/外预设时，已保存的
   * 选择仍可**逐条**撤销——不整组笼统锁死；与 toggleStop 同款写整对象）。 */
  function removeStopRef(ref, isTool) {
    var base = draftOk && draft !== null ? draft : {};
    var entry = base[current] !== undefined && base[current] !== null
      && typeof base[current] === "object" && !Array.isArray(base[current])
      ? base[current] : {};
    var key = tokenRefSortKey(ref);
    var plugins = (Array.isArray(entry.disabledPlugins) ? entry.disabledPlugins : [])
      .filter(function (row) { return tokenRefSortKey(row) !== key; });
    var tools = (Array.isArray(entry.disabledTools) ? entry.disabledTools : [])
      .filter(function (row) { return tokenRefSortKey(row) !== key; });
    if (isTool) plugins = Array.isArray(entry.disabledPlugins) ? entry.disabledPlugins : [];
    else tools = Array.isArray(entry.disabledTools) ? entry.disabledTools : [];
    var next = {};
    var presetIds = Object.keys(base);
    for (var p = 0; p < presetIds.length; p += 1) {
      if (presetIds[p] === current) continue;
      next[presetIds[p]] = base[presetIds[p]];
    }
    var members = {};
    if (Array.isArray(entry.guidance) && entry.guidance.length > 0) {
      members.guidance = entry.guidance;
    }
    if (plugins.length > 0) members.disabledPlugins = plugins;
    if (tools.length > 0) members.disabledTools = tools;
    if (Object.keys(members).length > 0) next[current] = members;
    writeChoices(next);
  }
  /** 草稿停用引用的可撤销行（目录不可用/外预设/候选表外的已存引用时逐条保留
   * 动作；按栏分流：plugin 栏只列 disabledPlugins 引用、tool 栏只列
   * disabledTools 引用——盲审 P2增量：不整组笼统锁死，也不两栏重复。
   * `excludeKeys`＝本栏已由候选行承载的引用键（正常分支避免同一引用两行）。 */
  function revocableRefRows(noteText, kind, excludeKeys) {
    var rows = [];
    var skip = excludeKeys === undefined || excludeKeys === null ? {} : excludeKeys;
    var knownRefKey = {};
    for (var k = 0; k < TOKEN_STOP_ITEMS.length; k += 1) {
      knownRefKey[tokenRefSortKey(TOKEN_STOP_REFS[TOKEN_STOP_ITEMS[k].id])] = TOKEN_STOP_ITEMS[k].id;
    }
    var addRef = function (ref, isTool, at) {
      if (isTool !== (kind === "tool")) return;
      var key = tokenRefSortKey(ref);
      if (skip[key] === true) return;
      var itemId = knownRefKey[key];
      var label = itemId !== undefined
        ? DICTIONARIES[previewLang]["token.item." + itemId + ".label"] || itemId : key;
      rows.push(React.createElement("li", {
        key: "revoke" + String(at), className: "ats-preset-item"
      },
      React.createElement("button", {
        type: "button", role: "switch",
        id: id + "-stop-revoke-" + String(at),
        className: "ats-switch",
        "aria-checked": true,
        "aria-label": label,
        disabled: disabled,
        onClick: function () { removeStopRef(ref, isTool); }
      }, React.createElement("span", { className: "ats-switch-thumb" })),
      React.createElement("label", { htmlFor: id + "-stop-revoke-" + String(at) }, label),
      React.createElement("span", { className: "ats-preset-id" }, itemId === undefined ? key : itemId),
      noteText !== null
        ? React.createElement("span", { className: "ats-preset-note" }, noteText) : null));
    };
    var at = 0;
    for (var rp = 0; rp < draftStopPlugins.length; rp += 1) { addRef(draftStopPlugins[rp], false, at); at += 1; }
    for (var rt = 0; rt < draftStopTools.length; rt += 1) { addRef(draftStopTools[rt], true, at); at += 1; }
    return rows;
  }
  /** 一栏只有状态说明时的说明行（目录不可读／空名单）。 */
  function stateLine(key, text) {
    return React.createElement("li", { key: key, className: "ats-preset-item" },
      React.createElement("span", { className: "ats-preset-note" }, text));
  }
  /** 目录不可读（读取失败，或本包自有预设被服务端标 foreign）时某一栏的行：
   *  已保存的停用引用逐条可撤销、行内带说明；该栏没有引用时给出说明行本身
   *  ——两栏都不留无文字的空列表（盲测 022 #4：原生工具栏曾是无文字的空列表）。 */
  function catalogUnavailableRows(noteText, kind) {
    var rows = revocableRefRows(noteText, kind);
    if (rows.length === 0) rows.push(stateLine("unavailable", noteText));
    return rows;
  }
  function stopRows(kind) {
    if (tokenStopState.status === "loading") {
      return [stateLine("loading", t("preset.loading"))];
    }
    if (stopServer !== null && stopServer.foreign === true) {
      // 服务端把名册在场、本进程读不到候选目录的预设标 foreign，按两类呈现：
      // - 本包自有预设（OWN_PRESET_IDS）：读不到它的目录按读取失败呈现，不是
      //   「没有可停用项」（需求 5.7.13「目录读取失败，不显示为空名单」）。这是
      //   按名册循环做的防御性分支，盲测里没有出现过（编辑对象为 dsh-async 的
      //   读数都读得出；设计 9.5）。
      // - 其余预设（宿主内置预设等）：候选表本就不适用于它，不冒充可停用，也不
      //   断言读取失败。这是真机上见到的形态：没有编辑选择、也没有已保存的
      //   Token 选择时，编辑对象取目录第一项（standard），盲测 022 #4 的「空名单
      //   句＋空工具栏」都在它上面——修前工具栏是无文字的空列表。
      // 两类都已保存的停用引用逐条可撤销。某一栏有引用时逐行列出（自有预设的
      // 引用行内带说明），没有引用时给一行说明——不留无文字的空列表。清单不随
      // 总开关隐藏（需求 5.4.2：关闭时仍可查看与保存选择）。
      if (OWN_PRESET_IDS.indexOf(current) !== -1) {
        return catalogUnavailableRows(t("token.state.readFailed"), kind);
      }
      var foreignRows = revocableRefRows(null, kind);
      if (foreignRows.length === 0) foreignRows.push(stateLine("foreign-empty", t("token.state.empty")));
      return foreignRows;
    }
    if (stopServer === null) {
      // 服务缺席/读取失败：按原文呈现并保留草稿——已保存的停用引用**逐条可
      // 撤销**（盲审 P2增量：不整组笼统锁死）。
      return catalogUnavailableRows(t("token.state.readFailed"), kind);
    }
    var rows = [];
    var listed = TOKEN_STOP_ITEMS.filter(function (item) { return item.kind === kind; });
    // 候选行的成员资格按供应与选择分三类（需求 :423 3.6.2、5.7.13:1008/:1010）：
    // 可停用候选恒列；`unknown`／读失败照列（:423「目录或运行状态不明时说明原
    // 因，保留已有选择」）；`absent` 只在当前预设的草稿或已保存选择里有该停用引
    // 用时列（:423 末段「已由本功能关闭的项仍可找到并撤销停用」＋:1008「先前选
    // 择的项」）——从未选择且确证未供应的项没有列出依据（U04），不占行，也不与
    // 可停用候选混排。整栏筛空由下方 `token.state.empty` 收口（:1006）。
    // 供应态由服务端目录下发：`lib/token-stop.js` 的 `notSupplied` 是当前两预设
    // 的基线常量（Codex／Claude 委派入口在本包两预设中从不注册）。将来宿主或预
    // 设确实供应这两项时，须改为按基线行（`toolName` 匹配）判定——设计待办，显
    // 示层不自行猜测供应，否则需求 :431 要求的能力不会出现。
    // 「选择」只看当前草稿（`draftStopKeys` 不回退已保存值）：草稿非法或清空按
    // 无草稿处理（与 `draftEntry` 同一策略），草稿为空对象时当前预设本就无停用
    // 引用——此时已保存的 absent 行随之不列，是草稿层的呈现，不是已保存值被改
    // 写；草稿恢复合法且含该引用后行即回来。
    for (var r = 0; r < listed.length; r += 1) {
      if (stopItemState(listed[r].id) === "absent"
        && !Object.prototype.hasOwnProperty.call(
          draftStopKeys, tokenRefSortKey(TOKEN_STOP_REFS[listed[r].id]))) {
        continue;
      }
      rows.push(stopRowOf(listed[r]));
    }
    // 候选表之外的已存引用（旧版目录形态/程序化写入）也要能撤销（盲审第三轮
    // P2③：撤销全覆盖——按栏排除候选行已承载的键后逐条补列）。
    var carried = {};
    for (var c = 0; c < listed.length; c += 1) {
      carried[tokenRefSortKey(TOKEN_STOP_REFS[listed[c].id])] = true;
    }
    rows.push.apply(rows, revocableRefRows(null, kind, carried));
    if (rows.length === 0) {
      rows.push(React.createElement("li", { key: "empty", className: "ats-preset-item" },
        React.createElement("span", { className: "ats-preset-note" }, t("token.state.empty"))));
    }
    return rows;
  }
  // 应用状态行（需求 5.7.13 表原文；盲审 P1④）：修订只随选择摘要实际变化递增
  // （以服务端摘要变化为条件），无选择不出「已保存」提示；「旧会话保留旧代」只有
  // 服务端判定查看者会话驻留旧代（generations.residentOldForViewer）才拼。
  //
  // 呈现分两层（TOKEN-REASON-CODE，需求 5.6「说明只出现一份」、5.7.13「提供已知
  // 原因及可行处理」、5.7.1「不自行补句」）：
  // - `applicationNotes`：人读事实句，只用需求 5.7.13 核准原文——应用状态（已确认
  //   新会话／未确认／未能应用）、旧会话保留、会话归属不可确认，以及已核准的诊断
  //   原因（`TOKEN_DIAGNOSIS_KEYS`）。未知原因不得写成失败，缺核准原文的状态不
  //   自写补句（登记见设计 9.5 文案交接）。
  // - `applicationDetails`：技术事实（状态标识与数据），用等宽小字与说明分开，
  //   不作人读解释——未核准人读句的诊断代码（`[code]`）、无代码诊断的宿主原文、
  //   `restore=<状态>`、逐会话证据 `applied-evidence`、失败会话计数
  //   `applied-failed`。原码留作详情，不丢事实。
  //
  // 「待专项决定」阶段的暂拟文案**未批准前不渲染**（P2②：待批句冻结）：改用既有键
  // token.state.applicationUnknown（已保存、尚未确认生效——如实）；
  // PENDING_DECISION_COPY_APPROVED 置 true 才放开暂拟句（设计 9.5.3 文案交接）。
  var PENDING_DECISION_COPY_APPROVED = false;
  var PENDING_DECISION_NOTE = {
    zh: "已保存并完成独立试装核对；正式切换等待绑定窗口专项决定。（待批文案）",
    en: "Saved and independently trial-checked; the formal switch awaits the pending decision on the binding window. (wording pending approval)"
  };
  // 诊断代码 → 已核准人读句（需求 5.7.13 行「已保存且未确认应用，确实缺少可信试装
  // 结果；保留原始诊断」）。只登记有核准原文的代码；其余代码按技术事实呈现。
  var TOKEN_DIAGNOSIS_KEYS = {
    "trial-evidence-missing": "token.state.trialEvidenceMissing"
  };
  // 诊断里的 ASCII 代码（`[a-z0-9-]`）：两语都保留的事实信息。
  function diagnosticCodes(text) {
    var codes = [];
    var pattern = /\[([a-z0-9]+(?:-[a-z0-9]+)*)\]/g;
    var match;
    while ((match = pattern.exec(text)) !== null) {
      if (codes.indexOf(match[1]) === -1) codes.push(match[1]);
    }
    return codes;
  }
  var applicationNotes = [];
  var applicationDetails = [];
  if (stopServer !== null && stopServer.application !== undefined
    && typeof stopServer.application === "object"
    && (stopServer.application.savedRevision ?? 0) > 0) {
    var app = stopServer.application;
    if (app.status === "confirmed" && app.appliedRevision !== undefined
      && app.appliedRevision === app.savedRevision) {
      // 十轮复审 P2（十一轮并入）：「新会话已应用」只在投影携带 appliedRevision
      //（RPC 侧已按在册代校验——代不匹配的 confirmed 投影为 unconfirmed 且不带
      // appliedRevision）时显示——求值序号≠在册代标记的混代回执不冒充已应用。
      applicationNotes.push(t("token.state.newSessionsConfirmed"));
      if (stopServer.generations !== null && typeof stopServer.generations === "object"
        && stopServer.generations.residentOldForViewer === true) {
        // 可信会话关联在场（服务端判定查看者会话驻留旧代）⇒ 有据显示
        // 「此会话仍按原配置」（不冒认：总体 confirmed 不推断每个查看者）。
        applicationNotes.push(t("token.state.oldSession"));
      } else {
        // TOKEN-STOP-VIEWER-022：rc.5 设置状态请求不带会话身份
        //（RemoteInvocation 仅 peer.id／principal，设计 §9.5.1 查看者身份缺口；
        // dsh-settings 无会话载体，022 线源码核实）——总体 confirmed 不推断查看
        // 者会话已切换，明确标记会话归属不可确认（不再只靠「不显示」保守）。
        applicationNotes.push(t("token.sessionUnconfirmed"));
      }
    } else if (app.status === "confirmed") {
      applicationNotes.push(t("token.state.applicationUnknown"));
    } else if (app.status === "failed") {
      applicationNotes.push(t("token.state.applicationFailed"));
    } else if (app.status === "pending-decision" && PENDING_DECISION_COPY_APPROVED) {
      applicationNotes.push(t("token.state.disabled") === "已停用"
        ? PENDING_DECISION_NOTE.zh : PENDING_DECISION_NOTE.en);
    } else {
      // 八轮P1①：session-restricted（deny 候选只证会话层——整组不可证）等其余
      // 状态走本键（已保存、尚未确认生效——如实）；不出现「新会话将使用更新后
      // 的工具与插件」（那行只在真实整组 confirmed 时拼）。
      applicationNotes.push(t("token.state.applicationUnknown"));
    }
    var appDiagnostic = typeof app.diagnostic === "string" ? app.diagnostic : "";
    // 待批冻结（五轮返修⑦完整冻结）：pending-decision 未批准期间，服务端诊断
    // 的暂拟两语原文**两种界面都不追加**——改用上方既有键；诊断代码作为技术事实
    // 照常保留失败/恢复标识。
    var diagnosticFrozen = app.status === "pending-decision" && !PENDING_DECISION_COPY_APPROVED;
    var diagnosticHasCjk = /[\u4e00-\u9fff]/.test(appDiagnostic);
    var uiIsZh = t("token.state.disabled") === "已停用";
    var diagnosticCodeList = diagnosticCodes(appDiagnostic);
    var unmappedCodes = [];
    for (var codeIndex = 0; codeIndex < diagnosticCodeList.length; codeIndex += 1) {
      var diagnosisKey = TOKEN_DIAGNOSIS_KEYS[diagnosticCodeList[codeIndex]];
      if (diagnosisKey === undefined || diagnosticFrozen) {
        unmappedCodes.push(diagnosticCodeList[codeIndex]);
      } else {
        // 多状态并存时逐条给已核准事实句（同句去重）；不再把混着别的状态的原始
        // 诊断整段塞进普通文字。
        var diagnosisText = t(diagnosisKey);
        if (applicationNotes.indexOf(diagnosisText) === -1) applicationNotes.push(diagnosisText);
      }
    }
    if (unmappedCodes.length > 0) {
      applicationDetails.push(unmappedCodes.map(function (code) {
        return "[" + code + "]";
      }).join(" "));
    } else if (appDiagnostic !== "" && diagnosticCodeList.length === 0) {
      // 无代码诊断：宿主原文按原始数据保留（单行化）；含 CJK 的原文不进英文界面
      // （与既有口径一致——两语界面混排同一份原文不可控）。
      if (!diagnosticHasCjk || uiIsZh) {
        applicationDetails.push(appDiagnostic.replace(/\s+/g, " "));
      }
    }
    if (app.restore !== null && typeof app.restore === "object"
      && typeof app.restore.status === "string" && app.restore.status !== "restored") {
      // 恢复未确认/失败：词典没有人读原文（待批），以结构状态作技术事实。
      applicationDetails.push("restore=" + app.restore.status);
    }
  }
  // 六轮③：逐会话运行证据消费（appliedEvidence——服务端按会话归属下发的
  // 「该会话限制已挂」证据）：技术事实行（词典冻结——不新增人读键，两语一致），
  // 只列实际挂上的会话与工具，不冒充「整组已生效」。
  if (stopServer !== null && Array.isArray(stopServer.appliedEvidence)
    && stopServer.appliedEvidence.length > 0) {
    var evidenceParts = [];
    for (var evIndex = 0; evIndex < stopServer.appliedEvidence.length; evIndex += 1) {
      var evidence = stopServer.appliedEvidence[evIndex];
      if (evidence === null || typeof evidence !== "object" || !Array.isArray(evidence.applied)) continue;
      evidenceParts.push((typeof evidence.sessionId === "string" && evidence.sessionId !== ""
        ? evidence.sessionId : "unknown-session") + ":" + evidence.applied.join(","));
    }
    if (evidenceParts.length > 0) {
      applicationDetails.push("applied-evidence " + evidenceParts.join(" | "));
    }
  }
  // 七轮②：绑定 Agent 失败计数（restrictFailedSessions——任一失败 ⇒ 预设级不
  // 冒充 stopped）：技术事实行（词典冻结），呈现失败会话数；人读句待需求核准
  // （设计 9.5 文案交接），行级结论留部分/未知由服务端口径承担。
  if (stopServer !== null && typeof stopServer.restrictFailedSessions === "number"
    && stopServer.restrictFailedSessions > 0) {
    applicationDetails.push("applied-failed " + stopServer.restrictFailedSessions);
  }
  // 持久坏值标出（设计 §5.2/§5.3）：Token 形状无批准原因原文，只给原值行与
  // 块级 aria-invalid（不借用其他原因句）；块级标记与保存区阻止清单同源——
  // 下一值仍不合法才标出，原值行按服务端回执去留。
  var tokenIssue = state.issueByKey !== undefined ? state.issueByKey.tokenPresetChoices : undefined;
  var tokenNeedsFix = tokenIssue === undefined ? undefined
    : tokenIssue.rawReadable === false ? t("needsFixUnreadable")
      : t("needsFixValue").replace("{原值}", rawDisplayText(tokenIssue.raw));
  var tokenFactId = id + "-fact";
  var tokenBlockInvalid = fieldState.invalid === true
    || persistentBlockedOf(state, "tokenPresetChoices")
    || corruptFieldMark(state, "tokenPresetChoices");
  return React.createElement("div", {
    className: "ats-enum-field", key: "tokenPresetChoices",
    id: id, tabIndex: -1,
    role: "group",
    "aria-label": t("preset.chooseEntry"),
    "aria-describedby": tokenNeedsFix === undefined ? messageId : tokenFactId + " " + messageId,
    "aria-invalid": tokenBlockInvalid ? true : undefined
  },
    React.createElement("div", { className: "ats-enum-head" },
      React.createElement("span", { className: "ats-enum-labelGroup" },
        React.createElement("label", {
          className: "ats-enum-label", htmlFor: id + "-preset"
        }, t("preset.chooseEntry"))),
      React.createElement("span", { className: "ats-enum-badges" },
        fieldState.overridden === true && !pendingRemoval
          ? React.createElement(P.Tag, { tone: "neutral" }, t("overridden")) : null,
        fieldState.overridden === true && !pendingRemoval
          ? React.createElement("button", {
            type: "button", className: "ats-enum-reset", disabled: disabled,
            onClick: function () { actions.resetField("tokenPresetChoices"); }
          }, t("reset")) : null,
        pendingRemoval
          ? React.createElement("span", { className: "ats-group-mark" }, t("pendingRemoval")) : null),
      React.createElement("button", {
        type: "button", className: "ats-enum-reset",
        disabled: catalogState.status === "loading",
        onClick: function () { props.catalog.load(); }
      }, t("preset.refresh"))),
    tokenNeedsFix === undefined ? null : React.createElement("p", {
      id: tokenFactId, className: "ats-enum-message ats-field-fact"
    }, tokenNeedsFix),
    React.createElement("select", {
      id: id + "-preset",
      className: "ats-enum-select",
      "aria-describedby": tokenNeedsFix === undefined ? messageId : tokenFactId + " " + messageId,
      value: current,
      disabled: disabled || candidateIds.length === 0,
      onChange: function (event) { setEditing(event.target.value); }
    }, candidateIds.map(function (presetId) {
      var name;
      if (catalogState.status === "ready") {
        for (var c = 0; c < catalogState.items.length; c += 1) {
          if (catalogState.items[c].id === presetId) name = catalogState.items[c].name;
        }
      }
      return React.createElement("option", { key: presetId, value: presetId },
        name !== undefined && name !== presetId ? name + "（" + presetId + "）" : presetId);
    })),
    React.createElement("p", { id: messageId, className: "ats-enum-message" },
      (hint !== undefined ? hint + "\n" : "")
      + (effectiveIds.length > 0
        ? t("preset.effectiveList").replace("{预设列表}", presetSummaryNames(catalogState, effectiveIds).join(", "))
        : t("preset.noneBound")),
      draftSummary === null ? null : React.createElement("br", null),
      draftSummary === null ? null : React.createElement("span", { className: "ats-sec-input" }, draftSummary)),
    candidateIds.length === 0
      ? React.createElement("p", { className: "ats-enum-message" }, t("preset.empty"))
      : React.createElement("div", { className: "ats-group" },
        React.createElement("button", {
          type: "button", className: "ats-subgroup-head",
          "aria-expanded": guidanceOpen ? "true" : "false",
          "aria-controls": id + "-guidance",
          onClick: function () { setGuidanceOpen(!guidanceOpen); }
        },
          groupChevron(),
          React.createElement("span", { className: "ats-subgroup-title" }, t("token.group.guidance"))),
        guidanceOpen ? React.createElement("div", { id: id + "-guidance", className: "ats-group-region" },
          React.createElement("ul", { className: "ats-preset-list" }, TOKEN_GUIDANCE_IDS.map(function (gid) {
            var rowId = id + "-" + gid;
            var checked = guidanceIndex[gid] === true;
            var open = previewOpen[gid] === true;
            var label = t("token.guidance." + gid + ".label");
            var original = DICTIONARIES[previewLang]["token.guidance." + gid];
            return React.createElement("li", { key: gid, className: "ats-preset-item" },
              React.createElement("button", {
                type: "button", role: "switch", id: rowId,
                className: "ats-switch",
                "aria-checked": checked,
                "aria-label": label,
                disabled: disabled,
                onClick: function () { toggleDiscipline(gid, !checked); }
              }, React.createElement("span", { className: "ats-switch-thumb" })),
              React.createElement("label", { htmlFor: rowId }, label),
              React.createElement("button", {
                type: "button", className: "ats-enum-reset",
                "aria-expanded": open,
                "aria-controls": rowId + "-preview",
                onClick: function () {
                  var next = {}; next[gid] = !open; setPreviewOpen(next);
                }
              }, t("token.preview.open")),
              open ? React.createElement("div", {
                id: rowId + "-preview", className: "ats-preset-note"
              },
                React.createElement("p", null, t("token.preview.hint")),
                previewUnsaved ? React.createElement("p", {
                  className: "ats-group-mark"
                }, t("token.preview.unsavedLanguage")) : null,
                React.createElement("p", null, original)) : null);
          }))) : null,
        React.createElement("button", {
          type: "button", className: "ats-subgroup-head",
          "aria-expanded": stopOpen ? "true" : "false",
          "aria-controls": id + "-stop",
          onClick: function () { setStopOpen(!stopOpen); }
        },
          groupChevron(),
          React.createElement("span", { className: "ats-subgroup-title" }, t("token.group.toolsAndPlugins"))),
        stopOpen ? React.createElement("div", { id: id + "-stop", className: "ats-group-region" },
          // 人读事实句（需求 5.7.13 核准原文）逐段呈现；技术事实（原码/状态
          // 标识/数据）另用等宽小字，不与说明混成一段（TOKEN-REASON-CODE）。
          // `concat` 让两段列表展开为同一层子节点（不嵌套数组）。
          [].concat(
            applicationNotes.map(function (note, noteIndex) {
              return React.createElement("p", {
                key: "app-note-" + noteIndex, className: "ats-preset-note"
              }, note);
            }),
            applicationDetails.map(function (detail, detailIndex) {
              return React.createElement("p", {
                key: "app-detail-" + detailIndex, className: "ats-preset-id"
              }, detail);
            }),
            [
              React.createElement("p", {
                key: "plug-head", className: "ats-enum-label"
              }, t("token.group.nativePlugins")),
              React.createElement("ul", {
                key: "plug-list", className: "ats-preset-list"
              }, stopRows("plugin")),
              React.createElement("p", {
                key: "tool-head", className: "ats-enum-label"
              }, t("token.group.nativeTools")),
              React.createElement("ul", {
                key: "tool-list", className: "ats-preset-list"
              }, stopRows("tool")),
              React.createElement("button", {
                key: "stop-refresh", type: "button", className: "ats-enum-reset",
                disabled: tokenStopState.status === "loading",
                onClick: function () { tokenStopModel.load(); }
              }, t("preset.refresh"))
            ])) : null));
}

/**
 * 异常预设条目的诊断详情（需求 5.7.6「查看详情」行）：默认只显装载失败标记，
 * 展开后「原因：{原因}」原样透传宿主诊断（不空填、不改写）。开合是组件局部
 * state（与字段帮助同款状态隔离）。
 *
 * @param {object} props - `{reason, t}`。
 * @returns {object} React 元素。
 */
function BrokenDetails(props) {
  var t = props.t;
  var openState = React.useState(false);
  var open = openState[0];
  var setOpen = openState[1];
  return React.createElement(React.Fragment, null,
    " ",
    React.createElement("button", {
      type: "button", className: "ats-enum-reset",
      "aria-expanded": open,
      onClick: function () { setOpen(!open); }
    }, t("preset.viewDetails")),
    open ? React.createElement("span", { className: "ats-preset-note" },
      " ", t("preset.reason").replace("{原因}", props.reason)) : null);
}

/**
 * 渲染一个单值字段的 `FieldShell` 节点（原 makeFieldNodes 的逐字段体抽出，
 * 供七组装配与保存区清单复用——设计 §5.5）。`id = "plugin-config-" + key`；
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
function fieldNodeOf(state, model, t, field) {
  var actions = model.actions();
  var fieldState = state.fields[field.key];
  var id = "plugin-config-" + field.key;
  // 生效段只取运行时快照（READOUT-01／需求 5.4 行 632）：非 ready 或 settings
  // 缺席时传 undefined，由 composeHint 显示「未知」；不读 describe 持久值。
  // 降级期**全部**字段都渲染生效读数，非降级期只有毫秒字段（与既有读数面一致）。
  var runtime = state.runtime;
  var runtimeReady = runtime !== undefined && runtime !== null && runtime.status === "ready"
    && runtime.settings !== null && typeof runtime.settings === "object";
  var showEffective = runtimeReady && runtime.degraded !== null
    && runtime.degraded !== undefined && runtime.degraded !== "none";
  var runtimeValue = runtimeReady ? runtime.settings[field.key] : undefined;
  var effectiveValue = field.ms === true || showEffective ? runtimeValue : undefined;
  // 有草稿 ≡ 官方 plan 含该字段条目（set／unset／无 op 的非法条目）。
  var hasDraft = state.planEntries !== undefined
    && Object.prototype.hasOwnProperty.call(state.planEntries, field.key);
  var hint = composeHint(t, field, effectiveValue, fieldState.text, hasDraft, showEffective);
  var label = t(field.label);
  var help = resolveCopy(t, "help." + field.key);
  var helpA11y = help === undefined ? undefined
    : t("help.a11yName").replace("{名称}", label);
  // 暂存清除（设计 §4.6／§8.3）：用户层覆盖在场（userHas）且官方 plan 含该字段
  // 的 unset 条目——两条清除路径（resetField 按钮／键入空文本）都产生 unset；
  // 开关/枚举点按钮同样产生（5.7.4 不限字段类型）。
  var pendingRemoval = state.userHas[field.key] === true
    && state.planEntries !== undefined
    && state.planEntries[field.key] === "unset";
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
  return React.createElement(FieldShell, {
    key: field.key,
    fieldKey: field.key, id: id, label: label,
    hint: hint, help: help, helpA11y: helpA11y,
    overridden: fieldState.overridden, overriddenLabel: t("overridden"),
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
    disabled: !state.shell.writable, text: fieldState.text,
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
 * - 草稿非法：数值按整数性／越上界／低于下界／非数字；名单与 Token 无批准原文；
 * - 持久坏值且下一值仍不合法：条目取服务端回执的 issue（启动明细带 `raw`／
 *   `peers`），RPC 未就绪时取页面侧下一值的同名条目——`range` 按原值落界并带
 *   单位，`type` 数值按整数性／非数字，枚举／布尔／provider／jobKind 非字符串
 *   与 Token 形状无原文；`conflict` 给 `invalidPair.<左字段>`；`jobKindEmpty`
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
    if (INTEGER_FIELDS[field.key] === true) return t("invalidInteger");
    var draftNum = draftNumber(state, field.key);
    if (draftNum !== null && draftNum > FIELD_MAX[field.key]) {
      return t("invalidRange").replace("{最大值}", boundTextOf(t, field, FIELD_MAX[field.key]));
    }
    if (draftNum !== null && FIELD_MIN[field.key] !== undefined && draftNum < FIELD_MIN[field.key]) {
      return t("invalidBelow").replace("{最小值}", boundTextOf(t, field, FIELD_MIN[field.key]));
    }
    return t("invalidNumber");
  }
  if (persistentBlockedOf(state, field.key)) {
    var source = issue !== undefined ? issue : nextIssueOf(state, field.key);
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
    if (peer === undefined) return undefined;
    return t("invalidPair." + field.key)
      .replace("{较小字段}", t(field.label))
      .replace("{较大字段}", t(peer));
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
  if (issue.kind === "type") {
    if (!isNumericField(field)) return undefined;
    return INTEGER_FIELDS[field.key] === true ? t("invalidInteger") : t("invalidNumber");
  }
  if (issue.kind === "jobKindEmpty") return t("invalidJobKindEmpty");
  if (issue.kind === "list" || issue.kind === "emptyId" || issue.kind === "duplicateId") {
    return listReasonOf(t, issue.kind);
  }
  return undefined;
}

/** 组（含子组与绑定块）的字段键集——组级标记与「转到第一个错误」的映射源。 */
function groupFieldKeys(group) {
  var keys = group.fields === undefined ? [] : group.fields.slice();
  if (group.sub !== undefined) keys = keys.concat(group.sub.fields);
  if (group.binding === true) keys.push("boundPresets");
  if (group.token === true) keys.push("tokenPresetChoices");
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
 * 展开时常驻标题行、收起时是唯一的组内状态入口。两枚标记用宿主 `P.Tag`
 *（`neutral`／`warning`）——自绘 pill 的底色与展开态/hover 组头底色同值，
 * 五个默认展开组里会互相吞掉；字段级的「保存后将移除自定义值」标记仍用
 * 自绘 `.ats-group-mark`。
 */
function groupStatus(state, keys) {
  var unsaved = false;
  var invalid = false;
  if (state.corrupt === true) invalid = true;
  for (var i = 0; i < keys.length; i += 1) {
    var key = keys[i];
    if (state.fieldDirty !== undefined && state.fieldDirty[key] === true) unsaved = true;
    var fieldState = state.fields[key];
    if (fieldState !== undefined && fieldState.invalid === true) invalid = true;
    if (chainHitOf(state, key) !== null) invalid = true;
    // 组级「有设置需要修正」也覆盖持久坏值（设计 §5.2）：与保存区阻止清单同源
    // ——下一值仍不合法才亮，用户改成合法草稿后随之退场。
    if (persistentBlockedOf(state, key)) invalid = true;
  }
  return { unsaved: unsaved, invalid: invalid };
}

/** 组头展开指示箭头（12px 下箭头；几何照宿主设置组 `IconChevronDownOutlineRegular`
 * 的 12px 用法，冻结模块表未导出该图标时保留手写 SVG）。旋转只由 CSS 按
 * `aria-expanded` 驱动：收起 -90°（朝右）、展开 0°（朝下）——与宿主设置组一致；
 * `prefers-reduced-motion` 下不做旋转过渡；箭头 `aria-hidden`，开合语义由按钮的
 * `aria-expanded` 承担。组头、子组头与 Token 块内折叠行共用。 */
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
 * 七组渐进披露的组壳（设计 §5.5）：组标题行＝折叠按钮（`type="button"`、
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
        React.createElement("span", { className: "ats-group-title" }, groupTitle),
        props.status.unsaved === true || props.status.invalid === true
          ? React.createElement("span", { className: "ats-group-marks" },
            props.status.unsaved === true
              ? React.createElement(P.Tag, { tone: "neutral" }, t("group.unsaved")) : null,
            props.status.invalid === true
              ? React.createElement(P.Tag, { tone: "warning" }, t("group.invalid")) : null)
          : null),
      groupHelp === undefined ? null : React.createElement("button", {
        type: "button",
        className: "ats-help-button",
        "aria-label": helpA11y,
        "aria-expanded": helpOpen,
        "aria-controls": helpId,
        onClick: function () { setHelpOpen(!helpOpen); }
      }, React.createElement(P.IconQuestionOutlineRegular, { size: 14 }))),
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
 * 绑定组的内容是 `PresetBindingBlock` 整块；Token 优化组是开关字段序列加
 * `TokenChoicesBlock` 整块；目标继续组是开关字段加授权未知提示行
 * （`goal.authUnknown`，按状态快照现值）；其余组为 `FieldShell` 字段序列，
 * 待答组尾部嵌「等待与加时」子组。
 *
 * @param {object} state - 投影状态。
 * @param {object} model - 模型实例。
 * @param {Function} t - 文案函数。
 * @param {object} ui - `{isOpen, onToggle, catalog, goalAuthState}`——开合态
 *   读取/翻转、目录模型与目标继续授权状态快照。
 * @returns {object[]} 八个组元素（顺序 = FIELD_GROUPS = 需求 5.5 顺序）。
 */
function makeGroupNodes(state, model, t, ui) {
  return FIELD_GROUPS.map(function (group) {
    var status = groupStatus(state, groupFieldKeys(group));
    var children;
    if (group.binding === true) {
      children = React.createElement(PresetBindingBlock, {
        key: "boundPresets", state: state, model: model, t: t, catalog: ui.catalog
      });
    } else {
      children = group.fields.map(function (key) {
        return fieldNodeOf(state, model, t, FIELD_BY_KEY[key]);
      });
      if (group.token === true) {
        children.push(React.createElement(TokenChoicesBlock, {
          key: "tokenPresetChoices", state: state, model: model, t: t, catalog: ui.catalog,
          tokenStop: ui.tokenStop
        }));
      }
      if (group.goal === true) {
        var goalNote = makeGoalAuthNoteNode(t, ui.goalAuthState);
        if (goalNote !== null) children.push(goalNote);
      }
      if (group.sub !== undefined) {
        children.push(React.createElement(SubgroupShell, {
          key: group.sub.key, sub: group.sub, t: t,
          open: ui.isOpen(group.sub.key, group.sub.open),
          onToggle: function () { ui.onToggle(group.sub.key, group.sub.open); }
        }, group.sub.fields.map(function (key) {
          return fieldNodeOf(state, model, t, FIELD_BY_KEY[key]);
        })));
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
 * 目标继续授权未知提示行（需求 5.7.4，设计 §3.7.2）：只在状态快照 ready 且
 * `state === 'unknown'` 时显示——「暂时无法确认」是运行时事实，不是读取失败
 * 的回退文案；on/off、idle、loading、error 都不显示（缺行胜过错报）。
 *
 * @param {Function} t - 文案函数。
 * @param {object} goalAuthState - `createGoalAuth` 的 store 快照。
 * @returns {object|null} React 元素；不显示时 null。
 */
function makeGoalAuthNoteNode(t, goalAuthState) {
  if (goalAuthState === undefined || goalAuthState.status !== "ready"
    || goalAuthState.state !== "unknown") return null;
  return React.createElement("p", {
    key: "goal-auth-unknown", className: "ats-group-note", role: "status"
  }, t("goal.authUnknown"));
}

/**
 * 全局降级说明行（READOUT-01／CFG-STARTUP-RECOVERY-022，设计 §5.1）：在卸载风险
 * 提示之后、第一个分组之前显示批准原文。
 * - `runtime` ready ＋ `startup`：可写 → `factoryDefaults`（原值保留供修复）；
 *   不可写 → `degradedReadOnly` 替换上句。
 * - `runtime` ready ＋ `runtime`：`runtimeRejected`，**不随可写性变化**（运行中
 *   拒绝仍用上次合法值，「不可写即替换」只对出厂值成立）。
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
    text = writable === true ? t("factoryDefaults") : t("degradedReadOnly");
  } else if (runtimeState.degraded === "runtime") {
    text = t("runtimeRejected");
  } else {
    return null;
  }
  return React.createElement("p", {
    key: "runtime-degraded", className: "ats-group-note", role: "status"
  }, text);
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
      // 无批准原因原文的类别只列字段名（不拼「字段：」空原因）。
      return React.createElement("li", { key: entry.key },
        entry.reason === undefined ? entry.label : entry.label + "：" + entry.reason);
    })),
    React.createElement("button", { type: "button", onClick: onGoToFirst },
      t("saveArea.goToFirstError")));
}

/**
 * 保存失败详情（设计 §5.6 第 8 条／§5.8）：确认拒绝或未确认时，在保存区之后
 * 显示宿主拒绝原文（原样透传）、结构化原因（错误对象带 `issues` 时按批准原文
 * 映射）与 `fixLocations` 的实际路径（code 元素承载、技术键名作前导，不写解释
 * 句）。取不到原因或路径时对应行缺席，不猜、不编造。
 *
 * 结构分两段：说明行在前（人读——宿主原文、结构化原因；保存被更高优先级补丁
 * 层挡回时的用户可读说明行核准后也落在这里，核准前不自写，见设计 §9.5），其后
 * 是成组的修复位置行（`ats-save-detail`）——技术路径不先于说明。
 * @param {Function} t - 文案函数。
 * @param {object} state - 投影状态。
 * @returns {object|null} React 元素或 null。
 */
function makeSaveFailureNode(t, state) {
  var feedback = state.saveFeedback;
  if (feedback === null || feedback === undefined) return null;
  if (feedback.outcome !== "rejected" && feedback.outcome !== "unconfirmed") return null;
  var notes = [];
  if (typeof feedback.errorMessage === "string" && feedback.errorMessage !== "") {
    notes.push(React.createElement("p", {
      key: "save-error", className: "ats-group-note"
    }, feedback.errorMessage));
  }
  if (Array.isArray(feedback.errorIssues)) {
    for (var i = 0; i < feedback.errorIssues.length; i += 1) {
      var issue = feedback.errorIssues[i];
      if (issue === null || typeof issue !== "object" || typeof issue.key !== "string") continue;
      var field = FIELD_BY_KEY[issue.key];
      if (field === undefined) continue;
      var reason = issueReasonText(t, field, issue);
      notes.push(React.createElement("p", {
        key: "save-issue-" + i, className: "ats-group-note"
      }, reason === undefined ? t(field.label) : t(field.label) + "：" + reason));
    }
  }
  var details = [];
  var fix = state.fixLocations;
  if (fix !== null && fix !== undefined && typeof fix === "object") {
    var singleKeys = ["profilePatch", "homePatch"];
    for (var si = 0; si < singleKeys.length; si += 1) {
      var single = fix[singleKeys[si]];
      if (typeof single !== "string" || single === "") continue;
      details.push(React.createElement("p", {
        key: "fix-" + singleKeys[si], className: "ats-group-note"
      }, React.createElement("code", null, singleKeys[si] + ": " + single)));
    }
    if (Array.isArray(fix.cliPatches)) {
      for (var ci = 0; ci < fix.cliPatches.length; ci += 1) {
        var cliPath = fix.cliPatches[ci];
        if (typeof cliPath !== "string" || cliPath === "") continue;
        details.push(React.createElement("p", {
          key: "fix-cli-" + ci, className: "ats-group-note"
        }, React.createElement("code", null, "cliPatches: " + cliPath)));
      }
    }
  }
  if (notes.length === 0 && details.length === 0) return null;
  var children = notes.slice();
  if (details.length > 0) {
    children.push(React.createElement("div", { key: "save-failure-locations", className: "ats-save-detail" },
      details));
  }
  return React.createElement("div", {
    key: "save-failure", className: "ats-save-block"
  }, children);
}

/**
 * 插件页卡片工厂：模型每挂载建一次、卸载时 `dispose`；重渲染走
 * `useSyncExternalStore(card.store.subscribe, card.store.getSnapshot)`。
 * `SettingsForm` 的 `onDiscard` 接模型的 `discard`——卸载丢弃草稿由它承担。
 * 本轮（设计 §5.5）：表单主体改为八组装配（`makeGroupNodes`），组开合态在
 * 卡片层持有；表单尾新增保存区定位块与离开丢弃提示；卸载风险块按目录快照
 * 两行判定；目标继续组按授权状态快照常驻 `goal.authUnknown` 提示行。
 *
 * @param {object} ctx - 客户端上下文（`configForms` 由 inject 声明）。
 * @param {object} catalog - 预设目录模型（`createPresetCatalog` 产物）。
 * @param {object} goalAuth - 目标继续授权状态模型（`createGoalAuth` 产物）。
 * @param {object} [tokenStop] - Token 停用目录模型（`createTokenStopState` 产物；
 *   缺省＝中性 error store，停用侧按「目录读取失败」原文呈现、草稿保留）。
 * @param {object} [settingsRuntime] - 运行时设置状态模型（`createSettingsRuntime`
 *   产物；缺省＝中性 idle store，毫秒读数显示未知、不伪造生效值）。
 * @returns {Function} 槽位组件。
 */
function makeBundleCard(ctx, catalog, goalAuth, tokenStop, settingsRuntime) {
  // goalAuth 缺省安全（两参历史调用形态/装配降级）：恒不显示提示行的中性
  // 快照（idle），订阅为 no-op——卡片其余部分照常渲染。
  var auth = goalAuth !== undefined && goalAuth !== null
    ? goalAuth
    : { store: { subscribe: function () { return function () {}; },
      getSnapshot: function () { return { status: "idle", state: undefined }; } } };
  var stops = tokenStop !== undefined && tokenStop !== null
    ? tokenStop : tokenStopNeutralStore();
  var runtime = settingsRuntime !== undefined && settingsRuntime !== null
    ? settingsRuntime
    : { store: { subscribe: function () { return function () {}; },
      getSnapshot: function () { return { status: "idle", settings: null, degraded: null }; } } };
  return function AsyncToolsBundleCard(props) {
    var modelRef = React.useRef(null);
    if (modelRef.current === null) modelRef.current = createCardModel(ctx, runtime);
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
    if (props.view !== "page") return props.t("summary");
    var t = makeTranslator(state.uiLang, props.t);
    var actions = card.model.actions();
    var catalogState = React.useSyncExternalStore(
      catalog.store.subscribe, catalog.store.getSnapshot);
    // 目标继续授权快照（goal.authUnknown 提示行的判定输入）：与目录同款
    // useSyncExternalStore 订阅；idle/error/loading 与 on/off 都不显示提示行。
    var goalAuthState = React.useSyncExternalStore(
      auth.store.subscribe, auth.store.getSnapshot);
    // 八组开合态（设计 §5.5 开合语义）：纯显示，卡片组件存活期间保持、卸载
    // （离开页面）丢弃；上提到卡片层是因为「转到第一个错误」要能展开目标组。
    // Token 块内部的两个子组开合属组件局部 state（同字段帮助的状态隔离），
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
    var blocking = [];
    var blockingKeys = Array.isArray(state.blockingKeys) ? state.blockingKeys : [];
    for (var bi = 0; bi < blockingKeys.length; bi += 1) {
      var bKey = blockingKeys[bi];
      var bField = FIELD_BY_KEY[bKey];
      if (bField === undefined) continue;
      blocking.push({
        key: bKey, label: t(bField.label), reason: reasonOf(state, t, bField)
      });
    }
    function goToFirstError() {
      if (blocking.length === 0) return;
      var first = blocking[0];
      var groupKey = FIELD_GROUP_OF[first.key];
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
        schedule(function () {
          var el = document.getElementById("plugin-config-" + first.key);
          if (el === null || el === undefined) return;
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
    var riskNode = makeUninstallRiskNode(t, uninstallRiskModeOf(catalogState));
    if (riskNode !== null) children.push(riskNode);
    // 全局降级说明行（设计 §4.5）：卸载风险提示之后、第一个分组之前；不进
    // 可折叠组，也不进任何字段的 aria-describedby（字段自身由 -invalid 行标）。
    var degradedNode = makeRuntimeDegradedNoteNode(t, state.runtime,
      state.shell.writable === true, state.shell.available === true, state.issues);
    if (degradedNode !== null) children.push(degradedNode);
    // 整体损坏的卡级原值行（设计 §5.3）：全局提示之后、第一个分组之前；原值
    // 为整份 settings 原文（批准原文「需修复的原值：{原值}」）。
    if (state.corrupt === true) {
      var corruptIssue;
      for (var ci = 0; ci < state.issues.length; ci += 1) {
        if (state.issues[ci] !== null && typeof state.issues[ci] === "object"
          && state.issues[ci].key === null) { corruptIssue = state.issues[ci]; break; }
      }
      var corruptText = corruptIssue === undefined || corruptIssue.rawReadable === false
        ? t("needsFixUnreadable")
        : t("needsFixValue").replace("{原值}", rawDisplayText(corruptIssue.raw));
      children.push(React.createElement("p", {
        key: "corrupt-raw", className: "ats-group-note ats-card-fact"
      }, corruptText));
    }
    var groups = makeGroupNodes(state, card.model, t, {
      isOpen: isOpen, onToggle: onToggle, catalog: catalog,
      goalAuthState: goalAuthState, tokenStop: stops
    });
    for (var gi = 0; gi < groups.length; gi += 1) children.push(groups[gi]);
    // 表单尾（设计 §5.5 保存区）：离开丢弃提示（有未保存修改时）＋定位块。
    if (anyDirty) {
      children.push(React.createElement(
        "p", { key: "leave-discards", className: "ats-group-note" }, t("saveArea.leaveDiscards")));
    }
    var saveBlock = makeSaveBlock(t, blocking, goToFirstError);
    if (saveBlock !== null) children.push(saveBlock);
    var saveFailure = makeSaveFailureNode(t, state);
    if (saveFailure !== null) children.push(saveFailure);
    // 保存成功确认行（SETTINGS-FEEDBACK-01，需求 5.7.4）：结局＝saved 且当前
    // 无未保存修改时短暂在场（再次编辑即脏→本行让位；role=status 温和播报）。
    if (state.saveFeedback?.outcome === "saved" && !anyDirty) {
      children.push(React.createElement("p",
        { key: "saved-note", className: "ats-group-note", role: "status" }, t("saved")));
    }
    return React.createElement(P.SettingsForm, {
      labels: {
        unavailable: t("unavailable"),
        readOnly: t("readOnly"),
        // 失败文案按结局分档（SETTINGS-FEEDBACK-01，需求 5.7.4 行 707/708）：
        // 无可确认结果（断连/同步抛）换「无法确认是否保存」行，确认拒绝或写
        // 入失败用默认 saveFailed 行——按渲染时最新结局取文，保存史跟随模型
        // 通知刷新。官方 SettingsForm 的失败横幅文本由此供给。
        saveFailed: t(state.saveFeedback?.outcome === "unconfirmed"
          ? "saveUnconfirmed" : "saveFailed"),
        save: t("save"),
        saving: t("saving")
      },
      // 跨字段链式违例叠加在传给 SettingsForm 的
      // `state.invalid` 上——宿主保存禁用只认这条链（`blocked = !dirty ||
      // state.invalid || saving`）；不包 save（save 仍是官方模型的动作）。
      state: { ...state.shell,
        invalid: state.shell.invalid === true || pairViolated(state) || blocking.length > 0 },
      onSave: actions.save,
      onDiscard: actions.discard
    }, children);
  };
}

/** 词典：字段键即标签键、`hint.<键>` 为字段说明、`opt.<键>.<选项>` 为枚举选项文案；
 *  zh 为主，en 对照（`ctx.locale.register`；两语言键集必须一致）。 */
var DICTIONARIES = {
  zh: {
    title: "异步工具设置",
    summary: "async_run / async_wait / async_agent 的预算与后端",
    unavailable: "暂时无法读取设置。",
    unsynced: "设置尚未同步。插件暂时使用备用值。",
    readOnly: "此处只能查看设置。",
    factoryDefaults: "已保存的设置有误。插件暂时使用出厂默认值。请修正标出的设置后保存。",
    factoryDefaultsUnknown: "已保存的设置有误。暂时无法确认生效值。",
    needsFixValue: "需修复的原值：{原值}",
    needsFixUnreadable: "无法读取需修复的原值。",
    invalidListShape: "此设置需要一份预设 ID 列表。",
    invalidListEmptyId: "预设 ID 不能为空。",
    invalidListDuplicateId: "预设 ID 不能重复。",
    degradedReadOnly: "部分设置无效，插件暂时使用默认值。此处只能查看设置。",
    runtimeRejected: "新设置无效，插件仍在使用上次生效的值。",
    save: "保存",
    saving: "正在保存…",
    saveFailed: "没有保存设置。修改仍保留在此页。",
    saveUnconfirmed: "无法确认是否保存。修改仍在，请先查看生效值再决定是否重试。",
    saved: "设置已保存。",
    overridden: "已自定义",
    reset: "清除自定义值",
    pendingRemoval: "保存后将移除自定义值",
    invalidNumber: "请输入有效数字。",
    invalidInteger: "请输入正整数。",
    invalidRange: "不能大于 {最大值}。",
    invalidBelow: "不能小于 {最小值}。",
    "invalidPair.minYieldMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidPair.defaultYieldMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidPair.minWaitMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidPair.defaultWaitMs": "「{较小字段}」不能大于「{较大字段}」。",
    "invalidPair.pollIntervalMs": "「{较小字段}」不能大于「{较大字段}」。",
    invalidJobKindEmpty: "命令作业的类型标识不能为空。",
    uninstallRisk: "停用或卸载前，请先在 DSH 设置里更换默认预设，否则可能无法新建会话。",
    uninstallRiskUnconfirmed: "如果 DSH 默认预设来自此插件，请先在 DSH 设置里更换默认预设，再停用或卸载。",
    // 目标继续授权未知（需求 5.7.4）：运行时无法确认授权、本包继续调用被拒时
    // 的专用提示行——不是设置服务不可用的通用文案，也不表示开关已保存为关闭。
    "goal.authUnknown": "暂时无法确认目标继续设置。现在准备的模型请求不能使用本插件继续目标。DSH 原有权限不变。",
    defaultYieldMs: "默认首次等待（毫秒）",
    minYieldMs: "首次等待下限（毫秒）",
    maxYieldMs: "首次等待上限（毫秒）",
    defaultWaitMs: "等待示例中的时长（毫秒）",
    minWaitMs: "单次等待下限（毫秒）",
    maxWaitMs: "单次等待上限（毫秒）",
    pollIntervalMs: "子代理状态检查间隔（毫秒）",
    maxResultChars: "结果字符上限",
    jobKind: "命令作业类型标识",
    subagentProvider: "子代理创建后端",
    uiLang: "插件界面语言",
    agentLang: "发给 Agent 的提示语言",
    silentFailureGuard: "提醒检查没有输出的命令",
    workflowProgressLog: "向 Agent 发送工作流进度",
    fullCommandEcho: "向 Agent 附上命令和脚本原文",
    askTakeover: "启用异步提问",
    askTimeoutMs: "Agent 等待回答的时长（毫秒）",
    askExtendMs: "每次加时（毫秒）",
    agentManageGoal: "允许 Agent 继续已暂停的目标",
    "hint.defaultYieldMs": "命令和工作流默认先等多久。到时没完成，就返回作业编号，任务在后台继续。",
    "hint.defaultWaitMs": "只改示例。每次调用 async_wait 仍须填写 wait_ms。",
    "hint.pollIntervalMs": "收不到子代理的状态更新时，按这个间隔再次检查。",
    "hint.maxResultChars": "限制同一次送给 Agent 的结果内容总量。多项结果共用上限；太长时会标明哪些内容被省略。",
    "hint.jobKind": "用于在作业列表和日志中识别命令作业。",
    "hint.subagentProvider": "选择由哪项服务创建子代理。此处不选模型。",
    "hint.uiLang": "用于本插件的设置、待答面板和其他由插件控制的界面文字。",
    "hint.agentLang": "用于发给 Agent 的工具说明、参数说明、错误和提示。",
    "hint.silentFailureGuard": "在已选预设中，如果命令没有输出且有迹象表明它可能没运行，会提示 Agent 先检查。",
    "hint.workflowProgressLog": "开启后，后台工作流可把阶段进度和结果一起发给 Agent。首次等待内完成的工作流不附进度。界面仍能看原记录。",
    "hint.fullCommandEcho": "开启后，交付后台结果时可附上命令或脚本原文；原文和结果共用字符上限。",
    "hint.askTakeover": "开启后，在问题所属会话的输入栏上方回答普通提问。需要审批时，请先关闭此总开关，或用未加入「适用预设」的预设。审批仍用 DSH 原有入口。",
    "hint.askTimeoutMs": "同批问题共享时限。到期后 Agent 可以继续，留在面板里的问题仍可作答。新时限用于后续提问。",
    "hint.askExtendMs": "点击「增加等待时间」时，给该会话中尚未到期的问题加时。",
    "hint.agentManageGoal": "这个功能默认关闭。打开后，Agent 可以在原来的会话里接着做已经暂停的目标，不用再请用户确认。打开开关不会自动启动任务，已经用掉的轮次也不会清零。Agent 不能用这个功能继续被 DSH 标为「受阻」的目标。",
    "hint.agentManageGoal.limit": "已知限制：即使是用户手动暂停的，开启这个功能后 Agent 也能继续。",
    "help.a11yName": "{名称}的说明",
    // 字段帮助正文逐字取需求 5.7.5 展开行；不附配置键或值类型行（需求 5.6：
    // 普通说明与问号帮助不显示配置键，键名只留在手动配置参考）。
    "help.defaultYieldMs": "例如，首次等待设为 20 秒。命令在 20 秒内完成，就直接拿到结果；没完成就先拿到作业编号，结果随后送达。插话或取消等待也可提前结束等待，后台任务继续运行。",
    "help.defaultWaitMs": "示例中的时间必须在「单次等待下限」和「单次等待上限」之间。要修改下限或上限，请先确认这个示例值仍在范围内。",
    "help.pollIntervalMs": "此间隔不能超过「单次等待上限」。有状态更新时，不必等到下次检查。",
    "help.maxResultChars": "例如，两份结果同时到达会共用上限。如果某份被截短，先按结果提示续取，不必改设置。请填正整数；这里数的是字符，不是 token。\n\n超出上限时可能只收到首尾，或稍后再收到剩余内容。按结果提示找回；作业状态与必要诊断另计。这里按字符计数，不是 token 上限。",
    "help.jobKind": "如果留空再保存，会清除自定义值。这个设置不改变命令怎样运行。",
    "help.subagentProvider": "留空使用默认后端。自选服务必须已安装，并支持之后向同一子代理发消息。若服务不支持本次所需的模型选项，创建时会说明原因。",
    "help.uiLang": "「跟随 DSH」使用 DSH 的界面语言。这项不改变发给 Agent 的提示语言。",
    "help.agentLang": "这项只管插件发给 Agent 的内容。命令、问题正文和用户输入保持原样。",
    "help.silentFailureGuard": "提示出现时，先查退出信息和预期变化。仍不能确定命令是否运行时，再用一条无副作用的命令检查，不要直接重跑。",
    "help.workflowProgressLog": "阶段进度也占用结果字符数。想让 Agent 少读一些，但仍能查看界面里的进度，可保持关闭。",
    "help.fullCommandEcho": "结果先占用字符数；有余量时才附上命令或脚本。要查看没附上或被截短的原文，请打开界面的调用记录。",
    "help.askTakeover": "打开问题所属的会话，在输入栏上方作答。如果列表里没看到「待回答」，也可以直接打开原会话检查。没看到提交确认时，先核对原会话，再决定是否重试。",
    "help.askTimeoutMs": "在输入栏上方仍标为「可补答」的题可以晚些回答；Agent 不会为此继续等待。重启或题目已消失后，想补充答案时请在原会话回复。",
    "help.askExtendMs": "加时加在原截止时间之后，不会重新打开已到期的题。没有收到确认时，先核对截止时间，不要再点一次。",
    // 命令与等待组的组级帮助（需求 5.5：问号默认展开、显示在组标题下方、独立
    // 收起；说明只出现一份）。三段逐字取需求 5.7.5「命令与等待组的问号帮助」
    // 三行（首次等待 → 任务启动后的每次等待 → 上下限与示例）；「首次等待的
    // 展开帮助：示例值不取当前设置」是 defaultYieldMs 的字段级帮助
    //（`help.defaultYieldMs`），不在组帮助重复。
    "help.commands": "启动命令或工作流时，Agent 会先等一段时间。如果任务先完成，Agent 就直接收到结果；如果等到时间用完，Agent 会先收到作业编号，任务在后台继续。\n\n任务启动后，Agent 再来查询时，可以指定这一次最多等多久。填 0 就立即查看当前状态和已有结果，不等待。\n\n两种等待各有上下限。首次等待请求超出范围时，插件按相应的下限或上限等待；任务启动后的查询只对大于 0 的等待时间应用上下限。默认首次等待和等待示例都须在各自的范围内，子代理状态检查间隔不能超过单次等待上限。",
    // 发送给 Agent 的内容组的组级帮助（需求 5.7.5「展开：两个附加内容设置合用」）：
    // 组与帮助默认收起；两个附加内容开关共用一段，不在各自字段重复。
    "help.agentContent": "附加文字也占用结果字符上限。关闭工作流进度或原文，不会隐藏命令输出、最终结果或必要诊断。",
    "ask.title": "提问",
    // 面板标题行（需求 5.7.7）：可操作标题展开收起都在场；摘要只显正数、两类
    // 并存分别呈现；英文单复数经 *One 变体键（zh 同值注册保持两档键集相等）。
    "ask.toggle.expand": "展开提问面板",
    "ask.toggle.collapse": "收起提问面板",
    "ask.summary.waiting": "{题数} 题待回答",
    "ask.summary.waitingOne": "1 题待回答",
    "ask.summary.late": "{题数} 题可补答",
    "ask.summary.lateOne": "1 题可补答",
    // 空态收尾（需求 5.7.7）：仅当时已打开面板的收尾提示，不保留入口。
    "ask.empty": "没有待答问题",
    "ask.loading": "正在读取问题…",
    "ask.countUnknown": "待答题数未知",
    "ask.countStale": "正在显示上次读取的问题。",
    "ask.stateFailed": "暂时无法刷新待答问题。",
    "ask.stateRetrying": "正在自动重试。",
    "ask.submitBlocked": "暂时无法提交回答。",
    // 新题播报（需求 5.7.7）：只播实际新增数量、不读题干；单复数变体键同上。
    "ask.announce": "新增 {题数} 个待答问题",
    "ask.announceOne": "新增 1 个待答问题",
    // 倒计时与截止（需求 5.7.7）：{时间} 取真实剩余时长、{截止时间} 取当前批次
    // 实际截止时间，缺值不填 0；last＝只有上次确认期限，unknown＝尚无可靠期限。
    "ask.deadline": "还剩 {时间}",
    "ask.deadlineAt": "截止时间：{截止时间}",
    "ask.deadline.last": "上次确认的截止时间：{截止时间}",
    "ask.deadline.unknown": "截止时间未确认",
    "ask.item.late": "可补答",
    "ask.item.lateNote": "等待已结束，仍可作答。",
    "ask.extend": "增加等待时间",
    "ask.extendRejected": "未能增加等待时间。",
    "ask.extendRejectedRefresh": "请查看刷新后的剩余时间。",
    "ask.extendFailed": "无法确认是否已加时。",
    "ask.extendNoWaiting": "本会话没有还在等待回答的问题。",
    "ask.extendLateOnly": "仍可回答面板中已超时的问题。",
    "ask.customAnswer": "自定义回答",
    "ask.customPlaceholder": "输入回答",
    "ask.choiceSingle": "单选",
    "ask.choiceMulti": "多选",
    "ask.answer": "提交",
    "ask.ignore": "不答",
    "ask.submitted": "回答已提交。",
    "ask.skipped": "已标记为不答。",
    "ask.needAnswer": "请选择一个选项，或填写自定义回答。",
    "ask.needAnswerMulti": "请选择一个或多个选项，或填写自定义回答。",
    "ask.needCustom": "请填写自定义回答，或取消选择这一项。",
    "ask.composing": "请先确认输入法候选文字，再提交。",
    // 面板顶报错按失败动作分键（需求 §4.4 的失败三分）：①明确拒绝（RPC 已达
    // 宿主、宿主回 ok:false——可断定未执行）②未收到确认（RPC 拒绝——执行与否
    // 未知，不得断定"未送达"）③状态读取失败（轮询自动重试）；丢失答案＝这一次
    // 投递失败（服务端把题回滚为 open、保持可再投，重交＝重新投递——设计 §4.3），
    // 面板不自动代用户重交，允许手动消除。追加句（*Refresh／*ReplySession 等）
    // 只在对应条件成立时拼接（需求 5.7.7 出现条件列）。
    "ask.answerRejected": "回答未提交。",
    "ask.ignoreRejected": "没有标记为不答。",
    "ask.rejectUnknownOption": "所选项不在题目中，请重新选择。",
    "ask.rejectSingleMultiple": "单选题只能选择一项。",
    "ask.rejectBlankCustom": "请填写自定义回答，或取消选择这一项。",
    "ask.rejectNothing": "请选择选项，或填写自定义回答。",
    "ask.callFailed": "无法确认回答是否送达。",
    "ask.ignoreFailed": "无法确认是否已标记为不答。",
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
    "ask.unavailable": "异步提问暂不可用。",
    "ask.unavailableNative": "请在本会话使用 DSH 的原生提问入口。",
    "ask.dismissLost": "知道了",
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
    // 预设功能绑定（需求 9.4）：标签/hint/help 三前缀随 FIELDS 入表受 T18c
    // 在场断言守护；preset.* 系列两语成对由词典键集相等断言守护。
    "boundPresets": "适用预设",
    "hint.boundPresets": "勾选后，使用该预设的会话会收到异步工具的使用指引。勾选不安装工具；异步提问和命令诊断各自有开关。",
    "help.boundPresets": "默认选中本插件的两个预设。已选的预设暂时找不到时，也能取消勾选。「刷新」只重新读取名单，不保存修改。\n\n取消全部勾选并保存后，这些功能将不再应用于任何预设。已启动的任务和已经出现在面板里的问题不受影响。",
    "preset.refresh": "刷新",
    "preset.retry": "重试",
    // 目录入口（需求 5.7.4）：选择列表的可及名称——组标题管分组、本键管选择入口。
    "preset.chooseEntry": "选择预设",
    "preset.loading": "正在读取预设…",
    "preset.empty": "没有可供选择的预设。",
    "preset.failed": "无法读取预设列表。",
    "preset.partial": "当前只显示已有选择和未保存的修改。",
    "preset.unavailable": "预设列表服务暂不可用。",
    "preset.noneBound": "当前不应用于任何预设",
    "preset.effectiveList": "当前适用：{预设列表}",
    "presets.appliesTo": "保存后适用：{预设列表}",
    "presets.appliesToNone": "保存后不应用于任何预设",
    "preset.broken": "此预设未能加载。",
    // RA-BIND-BROKEN：宿主诊断字符串（list() 的 broken）经「查看详情」展开、
    // 随「原因：」原样透传（5.7.6/5.7.1 保留原样，不空填）。
    "preset.viewDetails": "查看详情",
    "preset.reason": "原因：{原因}",
    "preset.absent": "当前列表中没有此预设。",
    // 八组渐进披露（设计 §5.5，需求 5.7.4/5.7.5）。
    "group.presets": "适用预设",
    "group.ask": "待答问题",
    "group.askTimed": "等待与加时",
    "group.commands": "命令与等待",
    "group.agentContent": "发送给 Agent 的内容",
    "group.tokenOptimization": "Token 优化",
    "group.goalManagement": "目标继续",
    "group.advanced": "高级设置",
    "group.language": "语言",
    "group.unsaved": "有未保存修改",
    "group.invalid": "有设置需要修正",
    "saveArea.fixFirst": "请先修正这些设置。",
    "saveArea.goToFirstError": "转到第一个错误",
    "saveArea.leaveDiscards": "离开此页会丢弃未保存的修改。",
    // 四「—」共用组说明字段（minYieldMs/maxYieldMs 与 minWaitMs/maxWaitMs）无
    // 字段级 hint/help（残留即红——two-planes 反向断言）；共用说明由命令与等待组
    // 的组级帮助 `help.commands` 承载（需求 5.5 说明只出现一份、5.7.5 共用组说明），
    // 不再另设常驻组说明键。
    // ── Token 优化组（需求 5.4.2/5.7.13，设计 §5.6.1）。标签/说明逐字取需求
    // 5.7.13 表；`tokenOptimization` 的 hint 是总开关行说明「；」后的整段。
    // tokenPresetChoices 的字段标签无单独核准原文——共用组标题原文（保存区
    // 清单与无障碍名用；块内可见标题走 preset.chooseEntry 入口键）。
    "tokenOptimization": "Token 优化",
    "hint.tokenOptimization": "开启后可为各预设添加工作指引。停用工具或插件的选择需要另行确认，保存不等于停用。关闭后保留选择，后续请求不再添加可选指引；工具是否恢复请查看下方状态。",
    "tokenPresetChoices": "Token 优化",
    "hint.tokenPresetChoices": "选择要修改的预设。切换预设不会保存修改。",
    "group.tokenOptimization": "Token 优化",
    "token.group.guidance": "行为纪律",
    "token.group.toolsAndPlugins": "工具与插件",
    "token.group.nativeTools": "原生工具",
    "token.group.nativePlugins": "原生插件",
    "token.preview.open": "查看发给 Agent 的原文",
    "token.preview.hint": "这是所选提示语言的原文。启用且适用于当前请求的条目才会发送。",
    "token.preview.unsavedLanguage": "预览：待保存的提示语言",
    "token.state.empty": "此预设没有可在这里停用的项目。",
    "token.state.disabled": "已停用",
    "token.state.parentDisabled": "所属插件已停用",
    "token.state.absent": "当前预设未提供此项。",
    "token.state.readFailed": "无法读取此预设的工具与插件。",
    "token.state.notIndependentlySupported": "此项目前无法单独停用。",
    "token.state.pendingEvidenceUnverified": "尚未验证能否单独停用此项。",
    "token.state.trialEvidenceMissing": "还没有可信的试装结果。重复保存不会停用这些工具或插件。",
    "token.state.newSessionsConfirmed": "新会话将使用更新后的工具与插件。",
    "token.state.oldSession": "此会话的工具与插件仍按原配置运行。",
    "token.sessionUnconfirmed": "无法确认已打开的会话是否使用了新设置。需要用新设置时，请新建会话。",
    "token.state.applicationUnknown": "选择已保存，但还不能确认工具与插件已按选择停用或恢复。",
    "token.state.applicationFailed": "已保存，但未能应用工具与插件设置。",
    "token.state.guidanceCurrent": "行为纪律在后续请求中生效。",
    "token.effect.alsoTurnsOff": "一并关闭：{工具列表}",
    "token.effect.ptcRetained": "普通 PTC 工具调用仍可使用。",
    "token.effect.delegationRetained": "仍可单独委派子代理。",
    "token.effect.scheduleListRetained": "Agent 仍可从定时任务列表查找。",
    // 停用候选就近说明（需求 5.7.13 停用项表——label/hint 逐字）。
    "token.item.workflow-ptc.label": "工作流引擎",
    "token.item.workflow-ptc.hint": "用脚本编排多项任务。停用后，依赖此引擎的编排入口也将关闭。",
    "token.item.tool-schedule.label": "Agent 定时工具",
    "token.item.tool-schedule.hint": "让 Agent 创建和管理定时任务。停用后，已有任务照常运行，仍可在 DSH 界面管理。",
    "token.item.time-context.label": "时间上下文",
    "token.item.time-context.hint": "向 Agent 提供当前时间、浏览器时区和经过时长。停用后，涉及日期或时区的任务可以直接注明时间和时区。",
    "token.item.tool-office.label": "Agent Office 工具",
    "token.item.tool-office.hint": "让 Agent 渲染 Office 页面、转换格式和重算公式。停用后，这些工具不可用，DSH 的 Office 预览仍可使用。",
    "token.item.subagent_codex.label": "Codex 子代理",
    "token.item.subagent_codex.hint": "通过 Codex 委派任务。关闭后，Agent 无法从此入口新建 Codex 子代理；正在运行的子代理仍可继续。",
    "token.item.subagent_claude_code.label": "Claude Code 子代理",
    "token.item.subagent_claude_code.hint": "通过 Claude Code 委派任务。关闭后，Agent 无法从此入口新建 Claude Code 子代理；正在运行的子代理仍可继续。",
    "token.item.schedule_view.label": "定时任务详情",
    "token.item.schedule_view.hint": "按 ID 查看定时任务。关闭后，Agent 无法按 ID 直接查看。",
    "token.item.office_convert.label": "Office 格式转换",
    "token.item.office_convert.hint": "将 Office 文件转换为其他格式。关闭后，Agent 无法使用此工具转换文件；其他已启用的 Office 工具仍可用。",
    "token.item.office_recalculate.label": "工作簿重算",
    "token.item.office_recalculate.hint": "刷新工作簿中的公式结果。关闭后，Agent 无法使用此工具重算；其他已启用的 Office 工具仍可用。",
    "token.item.present.label": "文件交付卡",
    "token.item.present.hint": "为新交付的文件提供预览或打开入口。关闭后，Agent 仍可在正文发文件链接。",
    // 停用原因两键已撤（无核准原文的自写句——需求 5.7.1 开发不自行补句；
    // 缺口行原因两语待需求核准，核准前停用侧只呈现「无法单独停用」＋条目身份）。
    // 16 条纪律的原文与标签（需求 5.7.13 表逐字；与 lib/text.js 的
    // token.guidance.* 运行副本三方互锚——two-planes 测试锁定）。
    "token.guidance.reassessEffort": "优先完成决定交付结果的步骤；投入明显超出预估时，根据已有结果重新安排下一步。",
    "token.guidance.reassessEffort.label": "重新安排投入",
    "token.guidance.checkKeyFact": "下一步取决于尚未确认的事实时，先做一个低成本检查，确认最影响判断的事实。",
    "token.guidance.checkKeyFact.label": "先查关键事实",
    "token.guidance.deliverableFirst": "先做出满足交付条件的最小可用版本，再按实际收益完善。",
    "token.guidance.deliverableFirst.label": "先完成可交付版本",
    "token.guidance.verifyBeforeDelivery": "交付前围绕验收条件集中检查，并说明验证结果。",
    "token.guidance.verifyBeforeDelivery.label": "集中验证",
    "token.guidance.reuseVerification": "复用仍适用于当前成果的验证结果，把复测集中在受改动影响的部分。",
    "token.guidance.reuseVerification.label": "复用验证结果",
    "token.guidance.inspectFiles": "用 `glob` 找文件、`grep` 定位内容、`read` 查看相关段落。",
    "token.guidance.inspectFiles.label": "用专用工具查看文件",
    "token.guidance.groupIndependent": "把同一工作步骤中彼此独立的调用合在一起。",
    "token.guidance.groupIndependent.label": "合并独立调用",
    "token.guidance.focusLongResults": "结果很长时，筛出当前判断所需的内容，保留关键结果和诊断。",
    "token.guidance.focusLongResults.label": "筛选长结果",
    "token.guidance.groupPtc": "在 PTC 模式下，把同一步骤中适合合批的调用放进同一个 `run_code` 程序。",
    "token.guidance.groupPtc.label": "合并 PTC 调用",
    "token.guidance.reuseMaterial": "已有材料足以支持当前判断时，直接复用；需要补充时，只读取相关的新内容。",
    "token.guidance.reuseMaterial.label": "复用已读内容",
    "token.guidance.recordEvidence": "记录后续步骤会用到的事实和证据位置。",
    "token.guidance.recordEvidence.label": "记录后续要用的证据",
    "token.guidance.targetedEdits": "修改已有文件时，用 `edit` 更新需要变动的部分。",
    "token.guidance.targetedEdits.label": "定点修改",
    "token.guidance.replyLanguage": "用用户要求的语言回复。",
    "token.guidance.replyLanguage.label": "按用户要求选择回复语言",
    "token.guidance.stayInScope": "围绕用户指定的目标和范围取材、推进。",
    "token.guidance.stayInScope.label": "围绕任务范围推进",
    "token.guidance.delegateClearly": "委派时，明确子代理的任务和交付物。",
    "token.guidance.delegateClearly.label": "明确委派任务",
    "token.guidance.tryDifferentApproach": "当前方法反复失败时，换一种方法尝试。",
    "token.guidance.tryDifferentApproach.label": "换一种方法"
  },
  en: {
    title: "Async tool settings",
    summary: "Budgets and backends for async_run / async_wait / async_agent",
    unavailable: "Settings are temporarily unavailable.",
    unsynced: "Settings haven’t synced. The plugin is using fallback values for now.",
    readOnly: "Settings are read-only here.",
    factoryDefaults: "Saved settings are invalid. The plugin is using factory defaults for now. Fix the marked settings and save.",
    factoryDefaultsUnknown: "Saved settings are invalid. The current values couldn’t be verified.",
    needsFixValue: "Saved value to fix: {原值}",
    needsFixUnreadable: "The saved value that needs fixing couldn’t be read.",
    invalidListShape: "This setting requires a list of preset IDs.",
    invalidListEmptyId: "A preset ID can’t be empty.",
    invalidListDuplicateId: "Preset IDs can’t be repeated.",
    degradedReadOnly: "Some settings are invalid, so the plugin is using defaults for now. Settings are read-only here.",
    runtimeRejected: "The new settings are invalid. The plugin is still using the last valid values.",
    save: "Save",
    saving: "Saving…",
    saveFailed: "Settings weren’t saved. Your edits are still on this page.",
    saveUnconfirmed: "Couldn’t confirm the save. Your edits are still here. Check the current values before trying again.",
    saved: "Settings saved.",
    overridden: "Customized",
    reset: "Clear custom value",
    pendingRemoval: "Saving will remove the custom value",
    invalidNumber: "Enter a valid number.",
    invalidInteger: "Enter a positive whole number.",
    invalidRange: "Enter no more than {最大值}.",
    invalidBelow: "Enter at least {最小值}.",
    "invalidPair.minYieldMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidPair.defaultYieldMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidPair.minWaitMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidPair.defaultWaitMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    "invalidPair.pollIntervalMs": "“{较小字段}” can’t be greater than “{较大字段}”.",
    invalidJobKindEmpty: "A saved command job type can’t be empty.",
    uninstallRisk: "Before disabling or uninstalling this plugin, change the default preset in DSH settings. Otherwise, new sessions may not open.",
    uninstallRiskUnconfirmed: "If your DSH default preset comes from this plugin, change it in DSH settings before disabling or uninstalling.",
    "goal.authUnknown": "The goal continuation setting couldn’t be verified. Model requests prepared now can’t use this plugin to resume a goal. Existing DSH permissions are unchanged.",
    defaultYieldMs: "Default first wait (ms)",
    minYieldMs: "Minimum first wait (ms)",
    maxYieldMs: "Maximum first wait (ms)",
    defaultWaitMs: "Duration shown in wait examples (ms)",
    minWaitMs: "Minimum wait per call (ms)",
    maxWaitMs: "Maximum wait per call (ms)",
    pollIntervalMs: "Subagent status check interval (ms)",
    maxResultChars: "Result character limit",
    jobKind: "Command job type",
    subagentProvider: "Subagent backend",
    uiLang: "Plugin interface language",
    agentLang: "Language for agent instructions",
    silentFailureGuard: "Warn when a command may not have run",
    workflowProgressLog: "Send workflow progress to the agent",
    fullCommandEcho: "Attach the original command or script for the agent",
    askTakeover: "Enable async questions",
    askTimeoutMs: "Time to answer before the agent continues (ms)",
    askExtendMs: "Time added per extension (ms)",
    agentManageGoal: "Let the agent resume a paused goal",
    "hint.defaultYieldMs": "How long to wait when a command or workflow first starts. If it hasn’t finished when time is up, it keeps running in the background and the agent gets a job ID.",
    "hint.defaultWaitMs": "Changes the examples only. Each async_wait call still needs a wait_ms value.",
    "hint.pollIntervalMs": "If no status update arrives from a subagent, check again at this interval.",
    "hint.maxResultChars": "Limits how much result text is sent to the agent at once. Results delivered together share the limit, and shortened results show what was omitted.",
    "hint.jobKind": "Identifies command jobs in job lists and logs.",
    "hint.subagentProvider": "Choose the service that starts subagents. This does not select a model.",
    "hint.uiLang": "Used for settings, the questions panel, and other text this plugin controls in the interface.",
    "hint.agentLang": "Used for tool descriptions, parameter help, errors, and guidance sent to the agent.",
    "hint.silentFailureGuard": "For selected presets, tell the agent to check when a command has no output and may not have run.",
    "hint.workflowProgressLog": "When on, background workflows can send progress along with their results. A workflow that finishes within the initial wait doesn’t attach progress. You can still see the original records in the interface.",
    "hint.fullCommandEcho": "Include the original command or script with background results. It shares the same character limit as the result text.",
    "hint.askTakeover": "When on, answer ordinary questions above the message box in the session that asked. For work that needs approvals, turn off this plugin-wide switch first or use a preset not selected under Presets. Approvals still use DSH’s built-in controls.",
    "hint.askTimeoutMs": "Questions asked together share a deadline. When time is up, the agent can continue, and questions still in the panel can be answered later. Changes apply to new questions.",
    "hint.askExtendMs": "“Extend wait” adds this much time to questions in that session whose deadlines haven’t passed.",
    "hint.agentManageGoal": "This feature is off by default. When enabled, the agent can resume a paused goal in the original session without asking for confirmation again. Turning it on doesn’t start work or reset the rounds already used. The agent can’t use this feature to resume a goal that DSH marks as blocked.",
    "hint.agentManageGoal.limit": "Known limitation: With this feature on, the agent can resume a goal even if you paused it yourself.",
    "help.a11yName": "Help for {名称}",
    "help.defaultYieldMs": "For example, with a 20-second first wait, a command that finishes in time returns its result right away. Otherwise, the job ID comes first and the result follows later. If you interrupt the conversation or cancel the wait, the job keeps running.",
    "help.defaultWaitMs": "The example must be between Minimum wait per call and Maximum wait per call. If you change either limit, check that the example still fits.",
    "help.pollIntervalMs": "This interval can’t exceed Maximum wait per call. An incoming state update doesn’t have to wait for the next check.",
    "help.maxResultChars": "For example, two results delivered together share the limit. If one is shortened, follow the result’s instructions to read more without changing the setting. Enter a positive whole number. The limit counts characters, not tokens.\n\nResults over the limit may show only the start and end, or arrive in parts. Use the directions shown with the result to recover what’s available. Job status and essential diagnostics are counted separately. This is a character limit, not a token limit.",
    "help.jobKind": "Leaving the field blank and saving clears the custom value. It doesn’t change how the command runs.",
    "help.subagentProvider": "Leave this blank to use the default. A custom service must be installed and let you send a follow-up to the same subagent. If it doesn’t support the model options you request, the creation attempt explains why.",
    "help.uiLang": "Follow DSH uses DSH’s interface language. This setting doesn’t change the language of instructions sent to the agent.",
    "help.agentLang": "This affects text the plugin sends to the agent. Commands, question text, and user input stay as written.",
    "help.silentFailureGuard": "If this warning appears, first check the exit information and expected changes. If it’s still unclear whether the command ran, use a separate harmless check instead of immediately rerunning it.",
    "help.workflowProgressLog": "Progress updates count toward the result character limit. Leave this off to send less text to the agent while keeping progress visible in the interface.",
    "help.fullCommandEcho": "The result uses the allowance first. The command or script is attached only if there’s room. For missing or shortened original text, open the tool call record in the interface.",
    "help.askTakeover": "Open the session that asked and answer above the message box. If the session list shows no waiting indicator, check the session directly. If submission isn’t confirmed, check the original session before trying again.",
    "help.askTimeoutMs": "You can answer later while a question above the message box is marked “Can still answer”. The agent won’t keep waiting. After a restart, or if the question disappears, reply in the original session to add an answer.",
    "help.askExtendMs": "Extra time is added to the original deadline. It doesn’t reopen expired questions. If there’s no confirmation, check the deadline before clicking again.",
    // Group help for Commands and waits (req. 5.5: expanded by default under the
    // group title, toggled independently, one copy only). Verbatim from req.
    // 5.7.5's three "命令与等待组的问号帮助" rows; the first-wait example row is
    // the defaultYieldMs field help, so it is not repeated here.
    "help.commands": "When a command or workflow starts, the agent waits for a set amount of time. If the work finishes first, the agent gets the result right away. If the wait ends first, the agent gets a job ID and the work keeps running in the background.\n\nAfter work has started, the agent can choose how long to wait each time it checks. Use 0 to see the current status and available results without waiting.\n\nThe two waits have separate limits. If a first-wait request is outside its range, the plugin uses the corresponding limit. For later checks, the limits apply only to waits greater than 0. The default first wait and the example duration must each be within its own range. The subagent status check interval can’t exceed the maximum wait per call.",
    // Group help for "Content sent to the agent" (req. 5.7.5 "展开：两个附加内容
    // 设置合用"): group and help start collapsed; both attached-content switches
    // share one paragraph instead of repeating it in each field help.
    "help.agentContent": "Extra text also counts toward the result character limit. Turning off progress updates or original text does not hide command output, final results, or essential diagnostics.",
    "ask.title": "Questions",
    // Panel title row (req. 5.7.7): the actionable title stays in both states;
    // summaries show positive counts only, both classes side by side; English
    // singular/plural via the *One variant keys (zh registers same-value keys
    // so the two dictionaries keep identical key sets).
    "ask.toggle.expand": "Expand question panel",
    "ask.toggle.collapse": "Collapse question panel",
    "ask.summary.waiting": "{题数} questions waiting for answers",
    "ask.summary.waitingOne": "1 question waiting for an answer",
    "ask.summary.late": "{题数} questions can still be answered",
    "ask.summary.lateOne": "1 question can still be answered",
    // Empty-state finish (req. 5.7.7): only for a panel the user had open; the
    // entry point itself is not kept.
    "ask.empty": "No pending questions",
    "ask.loading": "Loading questions…",
    "ask.countUnknown": "Pending question count unknown",
    "ask.countStale": "Showing questions from the last successful refresh.",
    "ask.stateFailed": "Couldn’t refresh pending questions.",
    "ask.stateRetrying": "Retrying automatically.",
    "ask.submitBlocked": "Answers can’t be submitted right now.",
    // New-question announcement (req. 5.7.7): count only, never the question
    // text; singular/plural variant keys as above.
    "ask.announce": "{题数} new questions",
    "ask.announceOne": "1 new question",
    // Countdown and deadline (req. 5.7.7): {时间} is the real remaining time,
    // {截止时间} the batch's actual deadline — never filled with 0;
    // last = only the last confirmed deadline, unknown = none confirmed.
    "ask.deadline": "{时间} remaining",
    "ask.deadlineAt": "Deadline: {截止时间}",
    "ask.deadline.last": "Last confirmed deadline: {截止时间}",
    "ask.deadline.unknown": "Deadline not confirmed",
    "ask.item.late": "Can still answer",
    "ask.item.lateNote": "The wait has ended. You can still answer.",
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
    "ask.submitted": "Answer submitted.",
    "ask.skipped": "Question marked as skipped.",
    "ask.needAnswer": "Choose one option or enter a custom answer.",
    "ask.needAnswerMulti": "Choose one or more options or enter a custom answer.",
    "ask.needCustom": "Enter a custom answer or deselect it.",
    "ask.composing": "Finish composing your text before submitting.",
    // Panel-top failures keyed by the failing action (req. 4.4's three-way
    // split): ① explicit refusal (RPC reached the host, host answered ok:false
    // — provably not executed) ② no confirmation (RPC rejected — outcome
    // unknown, must not be called "undelivered") ③ state read failure (the
    // poll retries automatically); lost answer = this one delivery attempt
    // failed (the server rolls the question back to open and it stays
    // answerable — resubmitting re-delivers, design §4.3); the panel never
    // auto-resubmits for the user and allows manual dismissal. Appended
    // sentences (*Refresh, *ReplySession, …) join only when their condition
    // holds (req. 5.7.7 occurrence column).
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
    // Preset binding (req. 9.4): label/hint/help prefixes guarded by the T18c
    // presence assertion via FIELDS; the preset.* series is guarded by the
    // dictionary key-set equality assertion (zh/en must stay paired).
    "boundPresets": "Presets",
    "hint.boundPresets": "Sessions using a selected preset get guidance on using async tools. Selecting a preset doesn’t install tools. Async questions and command diagnostics have separate switches.",
    "help.boundPresets": "The two bundled presets are selected by default. You can uncheck a saved preset even if it no longer appears in the list. Refresh reloads the list without saving edits.\n\nClear all selections and save to apply these features to no presets. Running jobs and questions already in the panel are not affected.",
    "preset.refresh": "Refresh",
    "preset.retry": "Retry",
    // Directory entry (req. 5.7.4): the accessible name of the choose list.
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
    // RA-BIND-BROKEN: the host diagnostic string (broken from list()) is shown
    // behind "View details" and passed through "Reason:" verbatim (5.7.6/5.7.1).
    "preset.viewDetails": "View details",
    "preset.reason": "Reason: {原因}",
    "preset.absent": "This preset isn’t in the current list.",
    // Eight progressive-disclosure groups (design §5.5, req. 5.7.4/5.7.5).
    "group.presets": "Presets",
    "group.ask": "Pending questions",
    "group.askTimed": "Time limits and extensions",
    "group.commands": "Commands and waits",
    "group.agentContent": "What the agent receives",
    "group.tokenOptimization": "Token optimization",
    "group.goalManagement": "Goal continuation",
    "group.advanced": "Advanced settings",
    "group.language": "Language",
    "group.unsaved": "Unsaved changes",
    "group.invalid": "Settings need attention",
    "saveArea.fixFirst": "Fix these settings before saving.",
    "saveArea.goToFirstError": "Go to first error",
    "saveArea.leaveDiscards": "Leaving this page discards unsaved changes.",
    // The four "—" shared-note fields (minYieldMs/maxYieldMs and minWaitMs/maxWaitMs)
    // have no field-level hint/help (residue is red — two-planes reverse
    // assertions); their shared explanation lives in the Commands-and-waits group
    // help `help.commands` (req. 5.5: one copy only; req. 5.7.5 shared group note).
    // ── Token optimization group (req. 5.4.2/5.7.13, design §5.6.1). Labels and
    // hints verbatim from the 5.7.13 tables; see the zh block note for the shared
    // group-title wording of the tokenPresetChoices field label.
    "tokenOptimization": "Token optimization",
    "hint.tokenOptimization": "Turn this on to add optional instructions for each preset. Turning off tools or plugins needs separate confirmation; saving alone doesn’t turn them off. Turning this off keeps your choices and stops sending optional instructions. Check the status below to see whether tools were restored.",
    "tokenPresetChoices": "Token optimization",
    "hint.tokenPresetChoices": "Choose the preset you want to edit. Switching presets doesn’t save changes.",
    "token.group.guidance": "Agent guidance",
    "token.group.toolsAndPlugins": "Tools and plugins",
    "token.group.nativeTools": "Built-in tools",
    "token.group.nativePlugins": "Built-in plugins",
    "token.preview.open": "View text sent to the agent",
    "token.preview.hint": "This is the text for the selected instruction language. Only enabled entries that apply to the current request are sent.",
    "token.preview.unsavedLanguage": "Preview: unsaved instruction language",
    "token.state.empty": "This preset has no items that can be turned off here.",
    "token.state.disabled": "Turned off",
    "token.state.parentDisabled": "Parent plugin is turned off",
    "token.state.absent": "This preset does not currently provide this item.",
    "token.state.readFailed": "Couldn’t load the tools and plugins for this preset.",
    "token.state.notIndependentlySupported": "This item can’t be turned off separately here.",
    "token.state.pendingEvidenceUnverified": "Turning off this item on its own hasn’t been verified.",
    "token.state.trialEvidenceMissing": "There’s no trusted trial result yet. Saving again won’t turn off these tools or plugins.",
    "token.state.newSessionsConfirmed": "New sessions will use the updated tools and plugins.",
    "token.state.oldSession": "This session still uses its previous tool and plugin configuration.",
    "token.sessionUnconfirmed": "It’s not clear whether an open session uses the new settings. Start a new session to use them.",
    "token.state.applicationUnknown": "Your choices were saved. It’s not confirmed that the tools and plugins have been turned off or restored as selected.",
    "token.state.applicationFailed": "Saved, but the tool and plugin changes couldn’t be applied.",
    "token.state.guidanceCurrent": "Agent guidance takes effect on subsequent requests.",
    "token.effect.alsoTurnsOff": "Also turns off: {工具列表}",
    "token.effect.ptcRetained": "Regular PTC tool calls remain available.",
    "token.effect.delegationRetained": "Individual subagent delegation remains available.",
    "token.effect.scheduleListRetained": "The agent can still find tasks in the schedule list.",
    "token.item.workflow-ptc.label": "Workflow engine",
    "token.item.workflow-ptc.hint": "Orchestrate multiple tasks with a script. Turning this off also removes any workflow tools that rely on this engine.",
    "token.item.tool-schedule.label": "Agent scheduling tools",
    "token.item.tool-schedule.hint": "Let the agent create and manage scheduled tasks. Existing tasks still run and can be managed in DSH after this is turned off.",
    "token.item.time-context.label": "Time context",
    "token.item.time-context.hint": "Give the agent the current time, browser time zone, and elapsed time. With this off, specify the time and time zone in tasks that need them.",
    "token.item.tool-office.label": "Agent Office tools",
    "token.item.tool-office.hint": "Let the agent render Office pages, convert files, and recalculate formulas. Turning this off removes those tools while keeping DSH’s Office preview.",
    "token.item.subagent_codex.label": "Codex subagent",
    "token.item.subagent_codex.hint": "Delegate tasks through Codex. With this off, the agent can’t start new Codex subagents through this tool. Running subagents can continue.",
    "token.item.subagent_claude_code.label": "Claude Code subagent",
    "token.item.subagent_claude_code.hint": "Delegate tasks through Claude Code. With this off, the agent can’t start new Claude Code subagents through this tool. Running subagents can continue.",
    "token.item.schedule_view.label": "Scheduled task details",
    "token.item.schedule_view.hint": "Look up a scheduled task by ID. Turning this off removes direct lookup by ID.",
    "token.item.office_convert.label": "Office file conversion",
    "token.item.office_convert.hint": "Convert Office files to a different format. Turning this off removes this conversion tool. Other enabled Office tools remain available.",
    "token.item.office_recalculate.label": "Spreadsheet recalculation",
    "token.item.office_recalculate.hint": "Recalculate formulas in a spreadsheet. Turning this off removes this recalculation tool. Other enabled Office tools remain available.",
    "token.item.present.label": "File delivery cards",
    "token.item.present.hint": "Add a preview or open action for newly delivered files. With this off, the agent can still share file links in replies.",
    // Stop-reason keys removed (unapproved self-written copy — see the zh block note).
    "token.guidance.reassessEffort": "Prioritize the steps that determine the outcome. When the work takes substantially more effort than expected, use what you’ve learned to decide what to do next.",
    "token.guidance.reassessEffort.label": "Reassess effort",
    "token.guidance.checkKeyFact": "If the next step depends on an unconfirmed fact, start with a low-cost check of the fact that matters most to the decision.",
    "token.guidance.checkKeyFact.label": "Check the key fact first",
    "token.guidance.deliverableFirst": "Start with the smallest usable version that meets the delivery requirements, then refine it where that adds value.",
    "token.guidance.deliverableFirst.label": "Start with a deliverable version",
    "token.guidance.verifyBeforeDelivery": "Before delivery, check the result against the acceptance criteria and report what the checks showed.",
    "token.guidance.verifyBeforeDelivery.label": "Verify before delivery",
    "token.guidance.reuseVerification": "Reuse verification results that still apply, and focus retesting on what changed or was affected.",
    "token.guidance.reuseVerification.label": "Reuse verification results",
    "token.guidance.inspectFiles": "Use `glob` to find files, `grep` to locate content, and `read` to inspect the relevant sections.",
    "token.guidance.inspectFiles.label": "Use file inspection tools",
    "token.guidance.groupIndependent": "Group independent calls that belong to the same step.",
    "token.guidance.groupIndependent.label": "Group independent calls",
    "token.guidance.focusLongResults": "For long results, keep what the current decision needs, including key findings and diagnostics.",
    "token.guidance.focusLongResults.label": "Focus long results",
    "token.guidance.groupPtc": "In PTC mode, put calls from the same step that can be grouped into one `run_code` program.",
    "token.guidance.groupPtc.label": "Group PTC calls",
    "token.guidance.reuseMaterial": "Use material you’ve already read when it’s enough for your current decision. If you need more, read only the relevant new material.",
    "token.guidance.reuseMaterial.label": "Reuse material already read",
    "token.guidance.recordEvidence": "Record the facts and evidence locations that later steps will need.",
    "token.guidance.recordEvidence.label": "Record evidence for later steps",
    "token.guidance.targetedEdits": "Use `edit` to update the parts of an existing file that need to change.",
    "token.guidance.targetedEdits.label": "Make targeted edits",
    "token.guidance.replyLanguage": "Reply in the language the user requests.",
    "token.guidance.replyLanguage.label": "Follow the requested language",
    "token.guidance.stayInScope": "Use sources and take steps that serve the user’s stated objective and scope.",
    "token.guidance.stayInScope.label": "Work within the requested scope",
    "token.guidance.delegateClearly": "When delegating, give subagents a clear task and deliverable.",
    "token.guidance.delegateClearly.label": "Give subagents well-defined work",
    "token.guidance.tryDifferentApproach": "If the current approach keeps failing, try a different one.",
    "token.guidance.tryDifferentApproach.label": "Try a different approach"
  }
};

// ── 提问接管的待答界面（需求 §4.2/设计 §4.3）────────────────────────────
//
// 通道：状态 = 轮询自有 typert remote 命名空间（1000 ms，模块 dispose 清除）；
// 作答/忽略/延长 = `answer`/`ignore`/`extend` 直调（载荷**裸传**，客户端按 wire 名
// 组装位置参数；answer 的 `selected` 为选项序号数组——RA-OPTION-IDENTITY，见
// AskItem 与 ASK_REMOTE 注释）；回执 `{ok,value|error}`（voice-input 同款判法）。
// 总开关关 → 模型停轮询、载体全撤、会话面板随 entry 落选而卸载——零行为。
//
// 新题温和提醒（ASK-ANNOUNCE-01，需求 §4.2 新题提醒行）：状态读取的成功路径在
// 读取代数检查（弃置旧代与乱序旧回执）之后按复合键（batchId/questionId）算集合差识别新题，按会话分组
// 合并计数冻结成 `state.announceBySession[sessionId]`（语言取播报时刻的生效
// uiLang，切换语言不重写已冻结文本；连续同文按播报序号奇偶交替追加零宽空格）；
// 播报走各会话面板内的视觉隐藏 live region（AskAnnouncer，随面板挂载）。
// 首查播报当时该会话全部待答数；读取失败不清已播集合；关闭清空。提醒是纯只读
// 投影——不发 RPC、不改题目、期限或答案状态。
//
// 组合期提交限制（ASK-IME-SUBMIT-01＋ASK-COMPOSITION-GESTURE，需求 §4.2.4 组合
// 期行）：输入法组合期间整题禁提交——平台层原生 disabled 拦住全部用户入口，
// submit 入口再复查当前组合位（承接程序化残余）与手势组合位（拦「组合期按下提交
// 按钮、失焦结束组合后同一手势抬起的 click」的迟到提交）；被拒动作当场终结、不
// 排队补发；组合结束按有效性恢复，等待新的明确提交。见 AskItem。

/** 轮询间隔（待答状态的轮询周期；1000 ms，与 host 侧 state() 的轮询预期一致）。 */
var ASK_STATE_POLL_MS = 1000;
/** 发现读取的退避参数（设计 §4.3，ASK-SESSION-DISCOVERY-022）：连续失败满
 *  ASK_DISCOVER_FAILURES_ENTER 次后，改为自首次失败起每满 ASK_DISCOVER_BACKOFF_CYCLES
 *  个轮询周期发一次；任一成功即恢复每周期一次。 */
var ASK_DISCOVER_FAILURES_ENTER = 3;
var ASK_DISCOVER_BACKOFF_CYCLES = 10;
/** 命名空间与服务键（设计 §4.3；与宿主 `lib/ask-takeover.js` 同串，对账锚点）。 */
var ASK_NAMESPACE = "async-tools-ask";
var ASK_SERVICE_KEY = "asyncToolsAsk";
/** 目标继续状态与 Token 停用状态的命名空间／服务键（与 lib/goal.js:219、
 * lib/host.js:264 的 `super(ctx, 服务键, { namespace })` 三同串，对账锚点）。 */
var GOAL_NAMESPACE = "async-tools-goal";
var GOAL_SERVICE_KEY = "asyncToolsGoal";
var TOKEN_STOP_NAMESPACE = "async-tools-token-stop";
var TOKEN_STOP_SERVICE_KEY = "asyncToolsTokenStop";
/** 运行时设置状态命名空间／服务键（与 lib/settings.js 的 super 三同串，对账锚）。 */
var SETTINGS_NAMESPACE = "async-tools-settings";
var SETTINGS_SERVICE_KEY = "asyncToolsSettings";
// 只翻译本包作答校验的五个稳定原因键；未知原因保留回执原文。
/** 作答回执的已知原因键 → 词典键映射（需求 5.7.7）：服务端五个稳定原因键
 *（lib/ask-takeover.js validateAnswer）映射到需求 5.7.7 的四句拒绝文案——
 * singleBoth（单选同时选了预设项与自定义）并入「单选题只能选择一项。」句
 *（同义归并，不再单列一句，见本轮偏差登记）；面板按 uiLang 显示映射句，
 * 未知键保留 agentLang 原文。 */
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

/**
 * 手写 strict descriptors（voice-input 同款形态）。`wire` 与宿主服务方法的
 * **参数名**逐字一致（`submission`）——双断言：参数名一致 + 假 RPC 载荷单层包裹。
 * answer 的 `submission.selected` 是选项序号数组（number[]，指向题目选项数组的
 * 下标；题目选项在服务端接管时冻结，序号即身份——RA-OPTION-IDENTITY），不是
 * 标签数组。四方法统一 envelope 契约（ASK-STALE-STATE-01，设计 §4.3）：共同
 * 字段 {action, sessionId, operationId, generation}（state 的 operationId/
 * generation 可选，携时附带回执重查）。codec 双侧透传（invoke 期无 decode），
 * 序号合法性由服务端 validateAnswer 统一拒绝并可读。discover（ASK-SESSION-
 * DISCOVERY-022）的载荷只有 {action:'discover'}：只回计数，客户端据此把从未打开
 * 的会话并入观察集（设计 §4.3），wire 名与其余四条同为 `submission`。
 * 表还承载本包另三个宿主侧命名空间，各一条无参只读方法 `state()`：
 * `async-tools-goal`（lib/goal.js GoalStateService）、`async-tools-token-stop`
 * （lib/host.js TokenStopStateService）与 `async-tools-settings`
 * （lib/settings-state.js SettingsStateService）。客户端的 `remote.<命名空间>` 服务
 * 只由 `$mount` 贡献创建，而 typert-registry 按包名拒绝第二次登记（「Remote
 * package … is already registered」），四个命名空间必须在同一份贡献里；trial
 * 不挂——客户端不调用（验收侧试装工具直接走网关）。
 */
var ASK_REMOTE = {
  package: PACKAGE_NAME,
  descriptors: [
    {
      id: "dsh-async-tools#async-tools-ask/state",
      service: ASK_SERVICE_KEY, namespace: ASK_NAMESPACE, method: "state",
      invocation: { kind: "direct" },
      parameters: [{ name: "submission", wire: "submission", source: "json", codec: passthroughCodec("dsh-async-tools#ask-submission") }],
      result: passthroughCodec("dsh-async-tools#async-tools-ask/state:result"),
      sourceLocation: { file: "lib/ask-takeover.js" }
    },
    {
      id: "dsh-async-tools#async-tools-ask/answer",
      service: ASK_SERVICE_KEY, namespace: ASK_NAMESPACE, method: "answer",
      invocation: { kind: "direct" },
      parameters: [{ name: "submission", wire: "submission", source: "json", codec: passthroughCodec("dsh-async-tools#ask-submission") }],
      result: passthroughCodec("dsh-async-tools#async-tools-ask/answer:result"),
      sourceLocation: { file: "lib/ask-takeover.js" }
    },
    {
      id: "dsh-async-tools#async-tools-ask/ignore",
      service: ASK_SERVICE_KEY, namespace: ASK_NAMESPACE, method: "ignore",
      invocation: { kind: "direct" },
      parameters: [{ name: "submission", wire: "submission", source: "json", codec: passthroughCodec("dsh-async-tools#ask-submission") }],
      result: passthroughCodec("dsh-async-tools#async-tools-ask/ignore:result"),
      sourceLocation: { file: "lib/ask-takeover.js" }
    },
    {
      id: "dsh-async-tools#async-tools-ask/extend",
      service: ASK_SERVICE_KEY, namespace: ASK_NAMESPACE, method: "extend",
      invocation: { kind: "direct" },
      parameters: [{ name: "submission", wire: "submission", source: "json", codec: passthroughCodec("dsh-async-tools#ask-submission") }],
      result: passthroughCodec("dsh-async-tools#async-tools-ask/extend:result"),
      sourceLocation: { file: "lib/ask-takeover.js" }
    },
    {
      id: "dsh-async-tools#async-tools-ask/discover",
      service: ASK_SERVICE_KEY, namespace: ASK_NAMESPACE, method: "discover",
      invocation: { kind: "direct" },
      parameters: [{ name: "submission", wire: "submission", source: "json", codec: passthroughCodec("dsh-async-tools#ask-discover") }],
      result: passthroughCodec("dsh-async-tools#async-tools-ask/discover:result"),
      sourceLocation: { file: "lib/ask-takeover.js" }
    },
    {
      id: "dsh-async-tools#async-tools-goal/state",
      service: GOAL_SERVICE_KEY, namespace: GOAL_NAMESPACE, method: "state",
      invocation: { kind: "direct" },
      parameters: [],
      result: passthroughCodec("dsh-async-tools#async-tools-goal/state:result"),
      sourceLocation: { file: "lib/goal.js" }
    },
    {
      id: "dsh-async-tools#async-tools-token-stop/state",
      service: TOKEN_STOP_SERVICE_KEY, namespace: TOKEN_STOP_NAMESPACE, method: "state",
      invocation: { kind: "direct" },
      parameters: [],
      result: passthroughCodec("dsh-async-tools#async-tools-token-stop/state:result"),
      sourceLocation: { file: "lib/host.js" }
    },
    {
      id: "dsh-async-tools#async-tools-settings/state",
      service: SETTINGS_SERVICE_KEY, namespace: SETTINGS_NAMESPACE, method: "state",
      invocation: { kind: "direct" },
      parameters: [],
      result: passthroughCodec("dsh-async-tools#async-tools-settings/state:result"),
      sourceLocation: { file: "lib/settings-state.js" }
    }
  ]
};

/**
 * 待答模型：订阅设置 scope 读 `askTakeover`/`uiLang`（生效值 = 用户层
 * ?? 组合层 ?? 默认；askUiSeat 已退役——readConfig 不再产 seat，防御回退一并
 * 删除，设计 §4.3/§5.1），（重新）开启即发起首查并按间隔轮询 `state()`。`visibilitychange
 * → visible` 与每次 answer/ignore 动作后立即补一次轮询；后台标签页由浏览器节流，轮询
 * 不以可见性为前提（设计 §4.3：页面恢复可见及每次提交后立即刷新；后台页节流不当作
 * 服务端停止计时）。状态回执统一经读取代数检查（设计 §4.3）：旧代（关闭／重开／卸载
 * 后到达）与乱序的较旧回执丢弃，较旧响应不回退新题目、计数与期限。
 *
 * 失败不静默（失败三分）：动作故障住在 `actionFaults` 列表（按会话／动作／题
 * 身份键入，设计 §4.5），kind ∈ 'rejected'（宿主明确拒绝——请求已送达、被拒，
 * 未执行可断定；直接拒绝带 reasonKey／reasonText，面板按 uiLang 翻译已知原因
 * 键、未知原因显示服务端原文；重查拒绝不带原因）｜'unconfirmed'（RPC 拒绝／
 * 回执不明／转档——**没有确认**，执行与否未知，不断定「未送达」；在途期由在途
 * 行说明，转档后才显示「无法确认……」＋刷新句）｜'not-sent'（调用同步抛错、请求
 * 从未发出；按需求 5.7.7 行 852／853 显示未发出事实句，可安全重试时附重试句并带
 * 「知道了」消除，见 AskPanel）｜'no-waiting'（加时回执 extended:0）。
 * 加时的两条失败路径都立即 poll() 复查真实期限（重试前先看刷新后的剩余时间
 * ——每次点击继续累加，不伪幂等）；
  * 宿主回执 `outcome:'gone'`（这道题本次提交没有记入，是可靠结果——需求 4.2.5
  * 「得到可靠结果即更新」）→ 'undelivered' 记入未送达名单：带 `undelivered:true` 是
  * 批次或题记录缺席（清扫、结清出列、交还，需求 §4.4），不带是题已在他处落定
  *（另一页签已答或已标不答）。两者对用户是同一件事：面板出「这道题已无法在面板里
  * 处理。」行并播报，不登记成功确认行（他处的结算不归给本操作）。名单与
  * lostAnswers 同款逐条「知道了」消除、计入座位渲染条件——条目随轮询清空后行仍在
  * 场，同一道题后来成功时由成功结果替换；
 * 宿主回执 `outcome:'failed'`（迟到注入 followup/inject 抛错；服务端已把本题状态
 * 回滚为 open——题保持可再投、重交＝重新投递，设计 §4.3 ASK-LATE-FAILED-RETRY）
 * → 记入 `lostAnswers`（面板顶逐条列出报错——那一条答案这一次没有送达；面板不
 * 自动代用户重交，可修改后再交或到所属会话直接回复，需求 §4.4；与动作故障分开
 * 报）。竞态补醒失败（设计 §4.3）经 `state().lost` 名单随轮询并入——
 * 两个时点共用同一复合键去重与「知道了」消除（消除后服务端名单不回弹）。
 *
 * 新题温和提醒（ASK-ANNOUNCE-01）：每个会话的成功读取在代数检查后按复合键
 * batchId/questionId 算「本帧 − 该会话已播集合」的集合差，差集非空才生成一次
 * `state.announceBySession[sessionId]`（{text, seq}——text 在播报时刻按生效
 * uiLang 冻结，语言切换不重写已冻结文本；播报区随会话 entry 挂载，只播所属会话
 * 的新增数），随后该会话已播集合**裁剪到当前集合**（条目只出不进：batchId 每次
 * 接管唯一生成，同键不复现，裁剪有界；重开新批带新键照播）。该会话首查（页面
 * 重载、重新开启、面板首次挂载）播报当时该会话全部待答题数；读取失败不动该
 * 会话已播集合、不播报（重连恢复后只播断线期间新增）；关闭清空已播集合并置
 * announceBySession={}。倒计时走秒、同帧重复轮询与 phase 变化都不触发播报
 *（集合差为空 → 引用不变 → DOM 文本不变，读屏只读变化）。
 *
 * 全局轮询＋每会话面板＋按会话分册（设计 §4.3／§4.4）：每个观察会话各发一路
 * 会话域 `state()`，全部到齐后逐会话落账——一个会话的成功或失败只改写该会话
 * 自己的分册（条目、时钟基准、失败标志、已见、已播、收起快照），合并视图
 * `state.items` 供各会话面板按 sessionId 过滤渲染；同一份轮询喂所有会话视图，
 * 不为每会话另建轮询。发布/撤下 uiSession 待回答载体（AtsAskInteraction）只由
 * **该会话最新一次成功 state 读取**驱动的面貌计算（有在等题 → waiting 载体；
 * 无在等题但仍有可补答、lost/undelivered 名单 → 不发布载体、late 面板经 dock 槽
 * 直接可达；全清 → 撤下——当时已打开的面板延迟撤下以显示空态收尾，窗口在途时
 * 保持到定时器到期、不按上一帧重判）；读取失败的会话不发布新载体、既有载体
 * **立即撤下**（不走延迟窗口）。收起状态存 sessionStorage（按 batchId，跨刷新/
 * 重连/切换会话恢复、新批次不继承）；自动展开只对「该会话上次成功读取后新出现
 * 的批次」解除收起（差集合并一次、不抢焦点；该会话首查只播种自己的已见集合、
 * 不解除任何收起——刷新读到同一批题仍收起）。
 *
 * 发现读取（ASK-SESSION-DISCOVERY-022，设计 §4.3）：观察集有三个来源——面板挂载
 * 过的会话（粘性）、页签记录里在途登记所属的会话、发现帧列出的会话。每个轮询
 * 周期先发一次 `async-tools-ask/discover`，把有在等题或未送达名单的会话并入观察
 * 集；从此从未打开过的会话也得到会话域读取，「待回答」载体照旧只由它自己的
 * 成功读取发布。发现路径不碰收起状态、焦点、输入框与导航，也不写任何会话分册。
 * 发现帧不再列出的会话（且不属于前两个来源）在下一次会话帧落账后移出观察集；
 * 发现读取失败只计退避，不移出任何会话。播报只对本生命周期挂载过面板的会话
 * 结算，面板从未挂载的会话进入时按首查口径播报一次。
 *
 * @param {object} ctx - 客户端上下文（configForms 由 inject 声明）。
 * @param {object} remote - ask 命名空间代理（`ctx.inject(['remote.async-tools-ask'])`
 *   拿到的——自 mount 的命名空间**不能**直接读 `ctx.remote[ns]`，运行时要求先 inject，
 *   否则 "cannot get property without inject" 每秒炸一次轮询）。
 * @returns {{store: object, actions: object, dispose: Function}} 快照存储 + 动作 + 处置。
 */
/** 空态收尾的延迟撤下窗口（设计 §4.3）：会话全清且面板当时打开时，载体延迟
 * 这么久再撤——「没有待答问题」的空态在此窗口内可见（仅用作当时已打开面板的
 * 收尾提示，需求 5.7.7），随后面板卸载；面板收起的全清不延迟。 */
var ASK_EMPTY_LINGER_MS = 1200;

/** 在途登记的转档时限（设计 §4.5）：与 lib/ask-takeover.js 的 OPERATION_ACCEPT_WINDOW_MS
 * 同值——重查回 unconfirmed 且登记已超此时长才转「无法确认」档；此时服务端必不再
 * 受理该 ID，用户重试的新 ID 不会被去重吞掉。未超时只计时、不转档。 */
var ASK_RECEIPT_TIMEOUT_MS = 5 * 60 * 1000;

/** 等待反馈的两个显示时点与确认行停留（需求 4.2.5；ASK-ACTION-FEEDBACK-01）：在途
 *  不足 ASK_WAIT_ICON_MS 时按钮外观与可用态相同，满此后按钮内出等待图标；满
 *  ASK_UNCONFIRMED_HINT_MS 仍没有可靠结果才出中性的「正在核对结果。」行。
 *  ASK_WAIT_ICON_MS 取 3 × 六组里最大的端到端 p99（不答热路径的 133.1 毫秒，3 倍取整
 *  为 399；本线隔离实例上六组各 100 个有效样本，测量条件与分组见设计 4.3 的校准条）
 *  ——让绝大多数真实结果先于图标到达，图标不闪现。另两个值仍是试用值、没有测量
 *  依据。成功后的确认行停留 ASK_RESULT_NOTE_MS。三者导出供静态断言与校准探针读取。 */
var ASK_WAIT_ICON_MS = 399;
var ASK_UNCONFIRMED_HINT_MS = 7000;
var ASK_RESULT_NOTE_MS = 5000;

/** 单次加时最多携带的批次身份数（设计 §4.9）：与 lib/ask-constants.mjs 的
 * ASK_EXTEND_BATCH_LIMIT 同值（two-planes 的 T23c 对账两端相等）。超出时按排序后
 * 前 N 个身份延长，其余批次本次不延、不额外提示（无批准文案）。 */
var ASK_EXTEND_BATCH_LIMIT = 64;

/** 收起记忆的 sessionStorage 键（设计 §4.3）：batchId 数组（JSON）。会话与
 * 标签页存活期间保持；新批次不在集合里＝不继承收起。 */
var ASK_STATE_STORAGE_KEY = "dsh-async-tools:ask:v1";

/** 草稿身份键：会话 ID＋批次 ID＋题 ID（设计 §4.3 ASK-COLLAPSE-DRAFT-01——
 * 草稿、选中项按三段身份隔离，同题号不同批各自独立）。 */
function draftKeyOf(sessionId, batchId, questionId) {
  return sessionId + "\u0000" + batchId + "\u0000" + questionId;
}

/** 题干文本上限（设计 §4.2）：登记与读取恢复同一上限——超过 200 字符截到 200
 * 并以「…」标记（201 字符）；不是新文案，只是截断标记。非字符串/空串返回 null
 * （条目仍保留，孤儿行不拼题干）。 */
var ASK_QUESTION_MAX_CHARS = 200;
function clipAskQuestion(text) {
  if (typeof text !== "string" || text === "") return null;
  return text.length > ASK_QUESTION_MAX_CHARS
    ? text.slice(0, ASK_QUESTION_MAX_CHARS) + "…" : text;
}
/** 动作名合法集（记录恢复校验与故障键入共用口径）。 */
var ASK_ACTION_NAMES = { answer: true, ignore: true, extend: true };

/** 读回页签级待答状态记录；无 sessionStorage（无头测试/受限壳）、内容损坏或
 * 版本不符时返回 null（丢弃，不猜）。记录形：
 * `{v:1, generation, seen:{会话:[batchId]}, collapsed:[batchId],
 *   drafts:{ 会话\u0000批次\u0000题 三段身份键: {selected:[序号], custom:bool, draft:"文"} },
 *   pending:{ operationId: {action, sessionId, batchId?, questionId?, question?, at, generation} },
 *   faults:[ {sessionId, action, batchId, questionId, kind:"unconfirmed", operationId} ]}`
 * ——值带服务启动代与会话、批次、题身份；新服务代或已证不再可答的批题在模型
 * 侧修剪（见 createAskModel），损坏记录在这里整体丢弃。已见批次按会话分册
 * （设计 §4.4，ASK-STALE-STATE-01）：旧记录的扁平数组 `seen:[batchId]` 没有会话
 * 归属，读入时整体丢弃、不播种到任何会话（该会话的首次成功读取自行播种），
 * 记录其余部分照常恢复。
 *
 * `pending`／`faults` 是设计 §4.2 的持久化面：容器形状不合按空字段处理（不丢
 * 整条记录）；在场时逐条校验，不合形的条目单独丢弃。`pending` 必须是**非数组的
 * 普通对象**（数组会被 Object.keys 当编号 opId），条目须动作合法、sessionId 与
 * 题身份非空、`at` 为有限正数且不超过当前时刻一个受理窗（未来的 at 会让
 * `Date.now() - at` 恒负、一条伪在途永久锁题）；`generation` 非字串按 null 保留
 * 条目（丢掉未确认登记违反需求行 470，保留成 null 只让该条不参与代变化转档）。
 * `faults` 只收 `kind:"unconfirmed"`；sessionId 非字串的条目丢弃（否则恢复进
 * 内存后会被 `inSession` 当「全局」），同一四元组保留最后一条（避免同一
 * `askFaultDomId` 的重复行）。`faults` 里 operationId 命中 `pending` 键的条目丢弃
 * ——在途是活的态，转档会在恢复后由重查重新发生。 */
function loadAskStateRecord() {
  try {
    // window 通道（受限壳/无头测试可注入替身；浏览器恒真）。
    if (typeof window === "undefined" || window === null
      || window.sessionStorage === undefined || window.sessionStorage === null) return null;
    var raw = window.sessionStorage.getItem(ASK_STATE_STORAGE_KEY);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || parsed.v !== 1) return null;
    var stringsOf = function (list) {
      return Array.isArray(list) && list.every(function (id) { return typeof id === "string"; })
        ? list : null;
    };
    var collapsed = stringsOf(parsed.collapsed);
    if (collapsed === null) return null;
    // 已见批次：按会话映射 {sid:[batchId]}；缺席视同空；旧形状（扁平数组）丢弃
    // 为空映射；其他形状（字符串等）＝损坏，整体丢弃。
    var seen = {};
    if (parsed.seen !== undefined && parsed.seen !== null) {
      if (Array.isArray(parsed.seen)) {
        seen = {};
      } else if (typeof parsed.seen === "object") {
        for (var seenSid of Object.keys(parsed.seen)) {
          var list = stringsOf(parsed.seen[seenSid]);
          if (list === null) return null;
          seen[seenSid] = list;
        }
      } else {
        return null;
      }
    }
    var drafts = {};
    if (parsed.drafts !== null && typeof parsed.drafts === "object") {
      for (var key of Object.keys(parsed.drafts)) {
        var entry = parsed.drafts[key];
        if (entry === null || typeof entry !== "object") return null;
        var selected = Array.isArray(entry.selected)
          && entry.selected.every(function (n) {
            return typeof n === "number" && Number.isInteger(n) && n >= 0;
          }) ? entry.selected : null;
        if (selected === null || typeof entry.custom !== "boolean" || typeof entry.draft !== "string") {
          return null;
        }
        drafts[key] = { selected: selected, custom: entry.custom, draft: entry.draft };
      }
    }
    // 在途登记（设计 §4.2）：容器形状不合按空；条目逐条校验。
    var pending = {};
    if (parsed.pending !== undefined && parsed.pending !== null
      && typeof parsed.pending === "object" && !Array.isArray(parsed.pending)) {
      var now = Date.now();
      for (var opId of Object.keys(parsed.pending)) {
        var rawEntry = parsed.pending[opId];
        if (opId === "" || rawEntry === null || typeof rawEntry !== "object"
          || Array.isArray(rawEntry)) continue;
        if (ASK_ACTION_NAMES[rawEntry.action] !== true) continue;
        if (typeof rawEntry.sessionId !== "string" || rawEntry.sessionId === "") continue;
        if (typeof rawEntry.at !== "number" || !Number.isFinite(rawEntry.at) || rawEntry.at <= 0) continue;
        // 未来 at 超过一个受理窗＝写坏或大幅前拨：丢弃（否则永不转档、永久锁题）。
        if (rawEntry.at > now + ASK_RECEIPT_TIMEOUT_MS) continue;
        var pendingEntry = {
          action: rawEntry.action, sessionId: rawEntry.sessionId, at: rawEntry.at,
          generation: typeof rawEntry.generation === "string" ? rawEntry.generation : null
        };
        if (rawEntry.action !== "extend") {
          if (typeof rawEntry.batchId !== "string" || rawEntry.batchId === "") continue;
          if (typeof rawEntry.questionId !== "string" || rawEntry.questionId === "") continue;
          pendingEntry.batchId = rawEntry.batchId;
          pendingEntry.questionId = rawEntry.questionId;
          var question = clipAskQuestion(rawEntry.question);
          if (question !== null) pendingEntry.question = question;
        } else if (Array.isArray(rawEntry.batchIds)
          && rawEntry.batchIds.every(function (id) { return typeof id === "string"; })) {
          pendingEntry.batchIds = rawEntry.batchIds;
        }
        pending[opId] = pendingEntry;
      }
    }
    // 已转档的未确认故障（设计 §4.2）：只收 unconfirmed；同四元组留最后一条；
    // operationId 命中在途键的条目丢弃（以 pending 为准）。
    var faults = [];
    if (Array.isArray(parsed.faults)) {
      var faultIndex = new Map();
      parsed.faults.forEach(function (rawFault) {
        if (rawFault === null || typeof rawFault !== "object" || Array.isArray(rawFault)) return;
        if (rawFault.kind !== "unconfirmed") return;
        if (ASK_ACTION_NAMES[rawFault.action] !== true) return;
        if (typeof rawFault.sessionId !== "string" || rawFault.sessionId === "") return;
        if (typeof rawFault.operationId !== "string" || rawFault.operationId === "") return;
        if (pending[rawFault.operationId] !== undefined) return;
        var faultBatchId = rawFault.action === "extend" ? null : rawFault.batchId;
        var faultQuestionId = rawFault.action === "extend" ? null : rawFault.questionId;
        if (rawFault.action !== "extend") {
          if (typeof faultBatchId !== "string" || faultBatchId === "") return;
          if (typeof faultQuestionId !== "string" || faultQuestionId === "") return;
        }
        var faultKey = rawFault.sessionId + "\u0000" + rawFault.action + "\u0000"
          + (faultBatchId ?? "") + "\u0000" + (faultQuestionId ?? "");
        var nextFault = {
          sessionId: rawFault.sessionId, action: rawFault.action,
          batchId: faultBatchId, questionId: faultQuestionId,
          kind: "unconfirmed", operationId: rawFault.operationId
        };
        if (rawFault.locked === true) {
          // 转档时保持锁定的未确认故障（设计 §3.4）：锁定与题干随记录恢复——题已
          // 离场时行靠题干辨认本题；加时没有题干（question 为 null），锁定按会话恢复。
          nextFault.locked = true;
          nextFault.question = typeof rawFault.question === "string" ? clipAskQuestion(rawFault.question) : null;
          // 加时锁的两个附随字段（ASK-ACTION-RECEIPT-022）：提示行被「知道了」收起
          // 后锁继续生效（hidden），锁定针对的点击时批次集合（lockBatchIds）。
          if (rawFault.action === "extend") {
            if (rawFault.hidden === true) nextFault.hidden = true;
            if (Array.isArray(rawFault.lockBatchIds)
              && rawFault.lockBatchIds.every(function (id) { return typeof id === "string"; })) {
              nextFault.lockBatchIds = rawFault.lockBatchIds;
            }
          }
        }
        var existing = faultIndex.get(faultKey);
        if (existing === undefined) { faultIndex.set(faultKey, faults.length); faults.push(nextFault); }
        else faults[existing] = nextFault;
      });
    }
    return {
      v: 1,
      generation: typeof parsed.generation === "string" ? parsed.generation : null,
      seen: seen,
      collapsed: collapsed,
      drafts: drafts,
      pending: pending,
      faults: faults
    };
  } catch (err) {
    return null;
  }
}

/** 写回页签级待答状态记录；损坏环境（隐私模式/配额/序列化异常）静默降级——
 * 同一页面会话模型仍在，跨页不承诺（设计 §4.3）。禁止跨设备同步或重启后的
 * 同名题复用：记录只进本页签 sessionStorage。`pending`／`faults` 由调用方投影
 * （设计 §4.2：pending 七个字段、faults 六个字段，不给未用字段）。 */
function persistAskStateRecord(record) {
  try {
    if (typeof window === "undefined" || window === null
      || window.sessionStorage === undefined || window.sessionStorage === null) return;
    window.sessionStorage.setItem(ASK_STATE_STORAGE_KEY, JSON.stringify({
      v: 1,
      generation: record.generation,
      seen: seenToObject(record.seen),
      collapsed: Array.from(record.collapsed),
      drafts: record.drafts,
      pending: record.pending,
      faults: record.faults
    }));
  } catch (err) { /* 隐私模式/配额：内存态仍生效 */ }
}

/** 已见批次映射（会话 → 该会话的 batchId 集合）→ 记录形状（会话 → 数组）。 */
function seenToObject(seenBySession) {
  var out = {};
  if (!(seenBySession instanceof Map)) return out;
  seenBySession.forEach(function (set, sid) { out[sid] = Array.from(set); });
  return out;
}

/** 生成操作 ID（ASK-STALE-STATE-01，设计 §4.3「操作 ID 带服务代及创建时刻」）：
 * 格式 `op.【代标签】.【epochMs 的 base36】.【随机】`——代标签取当前协商服务代的前
 * 8 位字母数字（未协商时用 x），服务端按创建时刻受理（5 分钟窗）并按 ID 去重。 */
function newOperationId(generation) {
  var tag = String(generation === null || generation === undefined ? "x" : generation)
    .replace(/[^0-9a-zA-Z]/g, "").slice(0, 8) || "x";
  return "op." + tag + "." + Date.now().toString(36) + "." + Math.random().toString(36).slice(2, 10);
}

/**
 * uiSession 待回答域的本包载体（设计 §4.3，ASK-APPROVAL-VISIBILITY-01）：key 按
 * 会话命名空间化（同域同键去重——面貌变化＝先撤后发同键新实例）；kind 恒为
 * `'question'`（有在等题），优先级固定 -1——低于原生审批 0、普通原生提问 1、
 * 计划评审 2（宿主取较大值），原生交互不被本包载体夺走。可补答/报错形态不发布
 * 载体（「待回答」不反映它们）；面板本体在 conversation.input.dock 独立槽渲染，
 * 不依赖聚合赢家。sessionId 随载体携带。
 *
 * @class
 * @param {string} sessionId - 会话 id。
 * @param {string} kind - 恒为 `'question'`（保留参数位以与宿主载体形状一致）。
 */
function AtsAskInteraction(sessionId, kind) {
  this.key = "dsh-async-tools-ask:" + sessionId;
  this.kind = kind;
  this.sessionId = sessionId;
}

function createAskModel(ctx, remote) {
  var scope = ctx.configForms.get(ENTRY);
  var listeners = new Set();
  var timer = null;
  var seq = 0;
  // 状态读取代际（设计 §4.3）：读取序号每次发起单调递增；生命周期代在
  // 关闭、重新开启、卸载时推进。回执只有在代数与当前一致、且序号大于已
  // 应用最高序号时才写回——旧代迟到回执与同代乱序的较旧回执一律丢弃，
  // 较旧响应不回退已取得的新题目、计数与期限。
  var lifecycle = 0;
  var readSeq = 0;
  var appliedReadSeq = 0;
  // 点击时观察到的加时时长（ASK-EXTEND-TARGET-TIME-022）：随设置快照更新（applyConfig），
  // 加时请求把它随载荷带到服务端——服务端采用点击时刻的值，而不是处理时刻的
  // 生效快照；null＝无可采用的值（请求不带该字段，服务端按旧客户端口径现读）。
  var observedExtendMs = null;
  // 新题已播集合与播报序号（ASK-ANNOUNCE-01）：复合键 batchId/questionId——与
  // lostAnswers/undelivered 的去重键、AskItem 的渲染键同一体系。按会话分册
  // （设计 §4.4）：集合只在**该会话自己的**成功读取路径（代数检查通过后）变更：
  // 差集非空 → 播报并整体裁剪到该会话当前集合（有界）；该会话读取失败时集合
  // 不动、差集不算；关闭 → 清空。
  var announcedKeysBySession = new Map();
  var announceSeq = 0;
  // 页签级待答状态记录（ASK-COLLAPSE-DRAFT-01，设计 §4.3）：已见批次、收起批次
  // 与草稿/选中项同住 `dsh-async-tools:ask:v1`（值带服务启动代与会话、批次、题
  // 身份）。构造时读回；首个成功读取证实服务代更替时整体丢弃（新服务代不复活
  // 旧代的草稿与收起），损坏记录在读取层已丢弃。无 sessionStorage 的环境（无头
  // 测试/受限壳）降级为内存态。
  var askStateRecord = loadAskStateRecord();
  // 记录的服务代（设计 §4.2「首读前的落盘」）：构造期从记录读入独立变量。首读前
  // 用户可能点标题或「知道了」触发落盘，此时 `state.generation` 仍为 null——落盘
  // 必须保留记录代，否则首个带新代的读取会误以为记录无代、跳过草稿/已见/收起
  // 重置。首个带代成功读取后按本变量比较一次并置 `generationChecked`，随后写新代。
  var recordGeneration = askStateRecord === null ? null : askStateRecord.generation;
  var generationChecked = false;
  // 已见批次集合（自动展开判据，设计 §4.3／§4.4）：按会话分册（会话 id → 该会话
  // 已见 batchId 的集合）——「本会话已经见过、因此不再自动展开的批次」。该会话首次成功
  // 读取（本生命周期）只播种该会话的批次、不解除任何收起（刷新/重连读到同一批
  // 题仍收起，需求 §4.2 恢复行）；此后该会话新出现的批次解除收起（新批次不继
  // 承，§4.2）。失败帧不改变任何会话的集合与播种标志。记录恢复时已见映射随记
  // 录回来：有记录的会话视为已播种（刷新不把旧批当新批重新展开）。
  var seenBatchesBySession = new Map();
  var seenBatchesSeededBySession = new Set();
  if (askStateRecord !== null) {
    for (var seenSid of Object.keys(askStateRecord.seen)) {
      seenBatchesBySession.set(seenSid, new Set(askStateRecord.seen[seenSid]));
      seenBatchesSeededBySession.add(seenSid);
    }
  }
  // 收起状态（设计 §4.3）：被用户收起的 batchId 集合（按 batchId——跨刷新/
  // 重连/切换会话恢复；新批次不在集合里＝不继承收起）。
  var collapsedBatches = new Set(askStateRecord === null ? [] : askStateRecord.collapsed);
  // 草稿/选中项（设计 §4.3）：三段身份键 → {selected, custom, draft}。收起卸
  // 载子树、切换会话或刷新后由模型还原（AskItem 初始化读这里、每次变化写回；
  // IME 组合临时态不恢复为待提交——组合位是 AskItem 局部态，不进记录）。
  var draftsByIdentity = new Map();
  if (askStateRecord !== null) {
    for (var recordKey of Object.keys(askStateRecord.drafts)) {
      draftsByIdentity.set(recordKey, askStateRecord.drafts[recordKey]);
    }
  }
  // 记录整体写回（seen/collapsed/drafts/pending/faults 同一次落盘）：在途登记投影
  // 七个字段、未确认故障投影六个字段（保持锁定的多写锁定与题干；设计 §4.2，不
  // 给未用字段）；`generation` 用
  // 当前协商值，首读前（为 null）保留记录代（见 recordGeneration 注释）。
  function persistAskState() {
    var drafts = {};
    draftsByIdentity.forEach(function (entry, key) { drafts[key] = entry; });
    var pending = {};
    pendingReceipts.forEach(function (entry, opId) {
      var projected = {
        action: entry.action, sessionId: entry.sessionId,
        at: entry.at, generation: entry.generation ?? null
      };
      if (entry.action !== "extend") {
        projected.batchId = entry.batchId ?? null;
        projected.questionId = entry.questionId ?? null;
        if (typeof entry.question === "string" && entry.question !== "") {
          projected.question = clipAskQuestion(entry.question);
        }
      } else if (Array.isArray(entry.batchIds)) {
        // 加时在途的点击时目标集合（ASK-ACTION-RECEIPT-022）：转档后的锁按它判
        // 「同一批批次仍在等待」；没有可证集合时不写（与旧记录同形）。
        projected.batchIds = entry.batchIds;
      }
      pending[opId] = projected;
    });
    var faults = (Array.isArray(state.actionFaults) ? state.actionFaults : [])
      .filter(function (fault) { return fault.kind === "unconfirmed"; })
      .map(function (fault) {
        return {
          sessionId: fault.sessionId, action: fault.action,
          batchId: fault.batchId ?? null, questionId: fault.questionId ?? null,
          kind: "unconfirmed", operationId: fault.operationId ?? null,
          ...(fault.locked === true
            ? {
              locked: true, question: fault.question ?? null,
              ...(fault.hidden === true ? { hidden: true } : {}),
              ...(Array.isArray(fault.lockBatchIds) ? { lockBatchIds: fault.lockBatchIds } : {})
            }
            : {})
        };
      });
    persistAskStateRecord({
      generation: state.generation !== null ? state.generation : recordGeneration,
      seen: seenBatchesBySession,
      collapsed: collapsedBatches,
      drafts: drafts,
      pending: pending,
      faults: faults
    });
  }
  // 每会话最新成功帧的条目分册（设计 §4.4「合并规则」）：sid → { items（该会话
  // 自己最近一次 ok:true 帧的条目，原对象沿用）、 stale（该会话此后是否读取
  // 失败）、 view（并集视图用的条目：fresh 时即 items，stale 时为带 stale:true
  // 的浅拷贝——只在 stale 翻转时重算，条目引用跨帧不变，React 不重挂、草稿与
  // attempted 不丢）。全局 state.items ＝ 各册 view 的并集（按复合键去重）。
  var ledgers = new Map();
  function rebuildItems() {
    var items = [];
    var itemKeys = new Set();
    ledgers.forEach(function (entry) {
      entry.view.forEach(function (it) {
        var key = (typeof it.sessionId === "string" ? it.sessionId : "") + "\u0000"
          + (typeof it.batchId === "string" ? it.batchId : "") + "\u0000"
          + (typeof it.questionId === "string" ? it.questionId : "");
        if (itemKeys.has(key)) return;
        itemKeys.add(key);
        items.push(it);
      });
    });
    state.items = items;
  }
  function ledgerView(items, stale) {
    return stale ? items.map(function (it) { return { ...it, stale: true }; }) : items;
  }
  // uiSession 待回答域（设计 §4.3）：bindDomain 后由 wireAskPanel 注入
  //（publish(interaction, delegate) → unpublish）；缺席时（uiSession 服务不在
  // 本客户端）载体同步静默降级。
  var askDomain = null;
  // 每会话在册载体：sessionId → { carrier, unpublish }。换载体＝先撤后发同键
  // 新实例（同域同键重复 publish 抛错）；全清的撤下按「面板当时是否打开」分
  // 档（打开 → 延迟撤下显示空态收尾；收起 → 立即撤下）。
  var carriers = new Map();
  // 全清延迟撤下的定时器：sessionId → timer id（新读取改判面貌时取消）。
  var withdrawTimers = new Map();
  // 会话观察集（设计 §4.3「客户端共用每秒一次的状态读取」+ 会话域 state；来源三个，
  // ASK-SESSION-DISCOVERY-022）：面板挂载过的会话、页签记录里在途登记所属的会话、
  // 发现帧列出的会话进入集合；每 tick 共享同一定时器，对每个观察会话各发一次会话域
  // state 读取。面板卸载后会话保持观察（粘性）——曾见题目或名单的会话继续轮询，
  // 徽标与迟到面貌不因切换视图丢失。发现会话不粘性：发现帧不再列出、且不属于前
  // 两个来源的会话，在下一次会话帧落账后移出（退回「从未打开」的状态，下次被发现
  // 再进来）。
  var watchSessions = new Set();
  // 观察集来源一：本生命周期挂载过面板的会话（幂等、只增不减，面板卸载不移出）。
  // 移出规则与播报结算都以它为准——从未挂载面板的会话不结算播报。
  var panelSessions = new Set();
  // 观察集来源二：在途登记所属的会话（reindexPending 随登记增删重算，并同步并入观察
  // 集）——页签记录恢复的在途操作，其会话即使从未打开也要读取，读取才能携带原
  // operationId 只读核对（设计 §4.3）。在途登记全部撤销后，该会话若不在
  // panelSessions 内，视同发现会话来源：去留由下一次成功发现帧决定。
  var receiptSessions = new Set();
  // 发现读取的退避（设计 §4.3）：discoverPolls 是本模型发过的轮询周期数（退避计时
  // 的刻度）；discoverFailures 是连续失败次数，discoverStreakStart 记本次连续失败的
  // 首次尝试落在第几个周期。连续失败满 3 次后只在「自首次失败起每满 10 个周期」
  // 发一次，任一成功即恢复每周期一次；重新开启接管时失败计数清零。
  var discoverPolls = 0;
  var discoverFailures = 0;
  var discoverStreakStart = 0;
  // 延后执行的移出（设计 §4.3）：发现帧判定要移出的会话先入这里，等本周期的会话
  // 帧落账、载体同步之后再执行——发现回执可能先于同周期的会话帧到达，立即移出
  // 会让那一帧重新写回分册并再发布载体。每次成功发现帧整体重算；关闭与卸载清空。
  var retireAfterRead = new Set();
  // 在途操作回执（ASK-STALE-STATE-01 客户端半边；ASK-ACTION-RECEIPT-022）：
  // operationId → {action, sessionId, batchId, questionId, question, at, generation}
  //（answer／ignore 记目标题身份与题干，extend 只记会话）。动作回执不明（空回执／
  // 传输拒绝）时保留：期间同题的提交／不答、同会话的加时按模型派生的在途索引
  // 上锁（pendingByQuestion／pendingExtendBySession，设计 §4.5），下一次 state 读取
  // 携带核对（绝不自动重发）；终局到达、重查回 unconfirmed 且登记已超受理窗、或
  // 调用同步抛错时移除。**持久化到页签记录（设计 §4.2）**：刷新/重挂由记录恢复，
  // 恢复后的首次读取携带原 operationId 只读核对；`at` 随记录恢复、刷新不重置计时。
  // 不跨其他会话恢复、不自动重发。
  var pendingReceipts = new Map();
  // 已成功、题卡离场前保持锁定的登记（ASK-ACTION-FEEDBACK-01 设计 §3.4）：
  // operationId → 在途条目；只留内存，题目离场或组件卸载时回收。
  var settledReceipts = new Map();
  // 结果播报的上一轮行集（设计 §3.6）：会话＋行键 → 文本；构造期为 null，首轮只记不播。
  var resultSeen = null;
  if (askStateRecord !== null) {
    Object.keys(askStateRecord.pending).forEach(function (opId) {
      pendingReceipts.set(opId, askStateRecord.pending[opId]);
    });
  }
  // 每会话回执核对游标（设计 §4.5「每会话多条回执」）：state 的 operationId 只容
  // 一条，每次轮询按在途登记的插入序轮转取一条、游标前进一位。
  var receiptCursorBySession = new Map();
  // 可证写前拒绝的已知码集（RPC-SHAPE/R-02·返修八）：本包服务端**在 envelope
  // 校验／操作登记（零副作用）阶段**抛出的明确码——这些拒绝到达时本次操作必未
  // 执行（answer-rejected 为纯校验拒绝，先于任何写）。rc.5 网关把方法体派发后
  // 的任意异常（含执行/收尾异常）也包成同形 ok:false+`gateway/internal` 回执
  //（index.js:949-958/:1704-1721）——执行后异常不能证未执行 ⇒ 不入此集；
  // cancel／未知码／无码对象（含 {}／[]）同判。
  var ASK_PROVABLE_REJECT_CODES = {
    "async-tools/bad-envelope": true,
    "async-tools/stale-generation": true,
    "async-tools/operation-conflict": true,
    "async-tools/operation-expired": true,
    "async-tools/operation-capacity": true,
    "async-tools/answer-rejected": true
  };
  /** 回执封套判读（§4.3 封套与载荷先于业务判读；021 同口径，RPC-SHAPE/R-02·
   * 返修八）：'ok'＝合法成功（ok:true 且 value 为对象——**载荷形状**另由各动作
   * 按自有枚举核）；'rejected'＝可证写前拒绝（ok:false 且 error 为对象且
   * code ∈ 已知零副作用码集）；其余（回执不可读、缺 ok、ok 非布尔、ok:true 无
   * 对象 value、ok:false 无对象 error、无码/未知码 error——含 gateway/internal
   * 与空对象 error）一律 'unconfirmed'——不断定执行与否，不读缺席字段。 */
  function readAskReceipt(result) {
    if (result === undefined || result === null || typeof result !== "object") return "unconfirmed";
    if (result.ok === true) {
      return result.value !== undefined && result.value !== null && typeof result.value === "object"
        ? "ok" : "unconfirmed";
    }
    if (result.ok === false) {
      return result.error !== undefined && result.error !== null && typeof result.error === "object"
        && typeof result.error.code === "string"
        && ASK_PROVABLE_REJECT_CODES[result.error.code] === true
        ? "rejected" : "unconfirmed";
    }
    return "unconfirmed";
  }
  var state = {
    enabled: false, uiLang: "auto",
    // 读取状态按会话分册（设计 §4.4，ASK-STALE-STATE-01）——不再有全局的
    // serverNow／fetchedAt／callFailed 单槽：
    // - items：全局合并视图（渲染按会话过滤），来源为各会话最新成功帧的并集，
    //   失败会话的条目保留并带 stale:true；
    // - readBySession：sid → {fetchedAt, serverNow}（该会话自己最近一次成功帧的
    //   时钟基准；失败时沿用）；
    // - readFailedBySession：sid → true（该会话最近一帧失败；该会话下一次 ok 帧
    //   清除；服务缺席档整体清空——与 ask.unavailable 互斥）；
    // - retryArmedBySession：sid → true（该会话失败落账且轮询定时器在册——面板
    //   据此追加 ask.stateRetrying；该会话下一次 ok 帧清除）。
    items: [],
    readBySession: {}, readFailedBySession: {}, retryArmedBySession: {},
    lostAnswers: [], undelivered: [], announceBySession: {},
    panelCollapsedBySession: {},
    // 动作故障列表（ASK-ACTION-RECEIPT-022，设计 §4.5「故障键入」）：每条
    // {sessionId, action, batchId, questionId, kind, reasonKey?, reasonText?}，按四元组
    //（会话、动作、批次、题；extend 无题级身份）去重——kind ∈ 'rejected'（宿主明确
    // 拒绝）｜'unconfirmed'（RPC 拒绝／回执不明／转档）｜'not-sent'（调用同步抛错、
    // 请求未发出）｜'no-waiting'（加时回执 extended:0，按会话键入，设计 §4.5）。
    // reasonKey／reasonText 只来自直接 ok:false 拒绝；重查 rejected 不带。只有同
    // 键的下一次成功或终局落账才清。未确认故障转档时带 operationId（持久化恢复用）；
    // 从记录恢复的故障在此进场（设计 §4.2）。
    actionFaults: askStateRecord === null ? [] : askStateRecord.faults.slice(),
    // 在途索引（设计 §4.5；每次在途登记变更重算，随下一次 notify 发布）：
    // pendingByQuestion 按草稿同款三段身份键 → {action, operationId}；
    // pendingExtendBySession 按会话 → operationId。面板据此锁按钮、现在途行。
    pendingByQuestion: {}, pendingExtendBySession: {},
    // 在途登记的入账时刻按操作编号列出（ASK-ACTION-FEEDBACK-01）：加时在途的阶段
    // 按它判定；题级在途的时刻随 pendingByQuestion 的条目发布。
    pendingAtByOp: {},
    // 锁定索引（设计 §3.4）：byQuestion 按草稿同款三段身份键、bySession 按会话键 →
    // 操作编号，只收转档后保持锁定的未确认故障；「知道了」清掉故障即解锁。在途（含
    // 成功后题卡离场前的保持）由 pendingByQuestion／pendingExtendBySession 表达，不在
    // 这里重复。面板只读本索引，不自行推断。
    askLocks: { byQuestion: {}, bySession: {} },
    // 成功确认行（设计 §3.2）：{action, sessionId, batchId, questionId, question,
    // operationId, at}，只留内存，停留 ASK_RESULT_NOTE_MS 后由显示定时器清掉。
    askConfirmations: [],
    // 结果播报（设计 §3.6）：sessionId → { text, seq }，面板结果播报区按它出整句。
    resultAnnounce: {},
    // 延迟撤下窗口（ASK-PANEL-EMPTY-01，设计 §4.3）：sessionId → true，仅在「曾有在等
    // 载体 → 新帧全清 → 面板当时打开」的 1200 ms 窗口内置位（syncCarriers 排定时器时
    // 置位、定时器到期或被取消时清位）。面板据此在窗口内继续渲染空态收尾行，窗口
    // 过后只剩播报区——从未有在等题的会话不进此表，无题即不渲染面板。
    lingerBySession: {},
    // 服务启动代（ASK-STALE-STATE-01，设计 §4.3）：由 state 读取协商所得；动作
    // envelope 携带，服务换代后按 stale-generation 拒绝并经下一次读取重新协商。
    generation: null,
    // 面板装配不可用（设计 §4.3 ask.unavailable 触发段之一）：uiSession 服务或
    // conversation.input.dock 槽在本客户端缺席（装配路径探测/注入证实）。
    assemblyUnavailable: false,
    // 服务缺席档（设计 §4.3 ask.unavailable 触发段之二）：state 读取回执证实
    // 服务缺席（gateway/invocation-unavailable 类）——面板已装配但服务不在。
    serviceGone: false,
    // ask.unavailable 第二句前置之一：上次成功读取证实题在场（确认接手）。
    takeoverConfirmed: false
  };

  // 恢复在途索引（设计 §4.3 第 3 步）：构造期 state 已就绪、尚无订阅者，不 notify。
  // 此时 items 为空，所有题级在途都是孤儿，面板首次渲染即显示面板级在途行。
  reindexPending();
  // 首个快照即与故障一致：随记录恢复的保持锁定故障从构造起就在锁定索引里。
  pruneResultNotes();
  // 构造期已在场的结果行（随记录恢复的登记与故障）只记入已知行集，不补播。
  resultSeen = syncResultAnnounce(state, resultSeen, true, localeService);

  function notify() {
    seq += 1;
    pruneResultNotes();
    resultSeen = syncResultAnnounce(state, resultSeen, false, localeService);
    armDisplayTimer();
    state = { ...state }; // 引用稳定到下一次变更（useSyncExternalStore 的口径）
    listeners.forEach(function (listener) { listener(); });
  }

  // 结果行的内存簿记（ASK-ACTION-FEEDBACK-01 设计 §3.2–§3.4）：到期的确认行清掉；
  // 锁定索引只收保持锁定的未确认故障（题级按题、加时按会话）；在途登记的入账时刻
  // 按操作编号发布。每次通知前执行，面板读到的索引与行派生一致。
  function pruneResultNotes() {
    var now = Date.now();
    var kept = state.askConfirmations.filter(function (confirmation) {
      return now - confirmation.at < ASK_RESULT_NOTE_MS;
    });
    if (kept.length !== state.askConfirmations.length) state.askConfirmations = kept;
    // 锁定索引：在途（含成功后题卡离场前的保持）由公开快照 pendingByQuestion／
    // pendingExtendBySession 表达，面板直接读它们；这里只投影转档后保持锁定的故障
    // ——题级按草稿同款三段身份键、加时按会话键，值为操作编号。
    var byQuestion = {};
    var bySession = {};
    var atByOp = {};
    pendingReceipts.forEach(function (entry, opId) {
      atByOp[opId] = entry.at;
    });
    state.actionFaults.forEach(function (fault) {
      if (fault.locked !== true) return;
      if (fault.action === "extend") {
        var sid = typeof fault.sessionId === "string" ? fault.sessionId : "";
        if (bySession[sid] === undefined) bySession[sid] = fault.operationId ?? null;
        return;
      }
      var key = draftKeyOf(typeof fault.sessionId === "string" ? fault.sessionId : "",
        fault.batchId ?? "", fault.questionId ?? "");
      if (byQuestion[key] === undefined) byQuestion[key] = fault.operationId ?? null;
    });
    state.askLocks = { byQuestion: byQuestion, bySession: bySession };
    state.pendingAtByOp = atByOp;
  }

  // 显示定时器（设计 §3.3、§3.5）：对准最近的显示时点——在途登记的等待图标时点、
  // 提示行时点，或确认行的到期。到点的一次通知让行派生与播报按新阶段重算；页签
  // 隐藏时不排（浏览器会挂起页面定时器），恢复可见时由 onVisibility 重新排定。
  var displayTimer = null;
  // 最近一帧的在场批次（供显示定时器到点时重算载体）。
  var lastCarrierFrames = null;
  function clearDisplayTimer() {
    if (displayTimer === null) return;
    window.clearTimeout(displayTimer);
    displayTimer = null;
  }
  function armDisplayTimer() {
    clearDisplayTimer();
    if (!state.enabled) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    var now = Date.now();
    var wait = Infinity;
    function consider(at, horizon) {
      var left = horizon - (now - at);
      if (left > 0 && left < wait) wait = left;
    }
    pendingReceipts.forEach(function (entry) {
      consider(entry.at, ASK_WAIT_ICON_MS);
      consider(entry.at, ASK_UNCONFIRMED_HINT_MS);
    });
    state.askConfirmations.forEach(function (confirmation) {
      consider(confirmation.at, ASK_RESULT_NOTE_MS);
    });
    if (!Number.isFinite(wait)) return;
    // 没有定时器可用的宿主（受限壳、无头测试）：不排——阶段仍由渲染时的时刻决定，
    // 只是没有到点的自动重渲。
    if (typeof window === "undefined" || window === null || typeof window.setTimeout !== "function") return;
    displayTimer = window.setTimeout(function () {
      displayTimer = null;
      // 到点的簿记先于载体重算：确认行到期会改变会话面貌（名单与条目仍在时），按
      // 最近一帧的在场批次重算载体——「面板当时打开」也按这一帧判，确认行离场即
      // 撤、不再顺延。先撤载体后通知（监听器抛错不跳过撤下）。
      pruneResultNotes();
      if (lastCarrierFrames !== null) syncCarriers(lastCarrierFrames.batches, lastCarrierFrames.batches);
      notify();
    }, wait);
  }

  /** 动作故障的四元组键（设计 §4.5）：会话＋动作＋批次＋题——加时无题级身份，
   * 后两段为空串；缺 sessionId 的条目按空串键入（与草稿身份键同口径）。 */
  function faultKeyOf(sessionId, action, batchId, questionId) {
    return (typeof sessionId === "string" ? sessionId : "") + "\u0000" + action + "\u0000"
      + (typeof batchId === "string" ? batchId : "") + "\u0000"
      + (typeof questionId === "string" ? questionId : "");
  }

  /** 动作目标：在途登记／动作入参 → 故障键入用的四元组。 */
  function actionTargetOf(entry) {
    return {
      sessionId: typeof entry.sessionId === "string" ? entry.sessionId : null,
      action: entry.action, batchId: entry.batchId ?? null, questionId: entry.questionId ?? null
    };
  }

  /** 记一条动作故障（同键替换——unconfirmed → rejected 等后续事实覆盖先前档），
   * 改动集合后落盘并通知（设计 §4.2 写入点）。 */
  function recordFault(target, patch) {
    var key = faultKeyOf(target.sessionId, target.action, target.batchId, target.questionId);
    // 同一道题新的结果替换旧行（ASK-ACTION-FEEDBACK-01 设计 §3.2）：本题此前成功
    // 留下的确认行随之退场。
    if (target.action !== "extend") dropConfirmationOfQuestion(target);
    state.actionFaults = withoutStaleQuestionFaults(target, key).concat([{
      sessionId: target.sessionId, action: target.action,
      batchId: target.batchId, questionId: target.questionId,
      ...patch
    }]);
    persistAskState();
    notify();
  }

  /** 清同一道题全部动作的故障（题级）或同键故障（加时）——同题新的成功替换旧行；
   *  有变化才落盘并通知。 */
  function clearFaults(target) {
    if (clearFaultRecords(target)) {
      persistAskState();
      notify();
    }
  }

  /** 清同一道题（或同一会话的加时键）全部动作的故障——只改账、不落盘、不通知，
   *  返回是否有变化；落盘与通知由调用方收尾。 */
  function clearFaultRecords(target) {
    if (target.action !== "extend") {
      var questionKey = draftKeyOf(typeof target.sessionId === "string" ? target.sessionId : "",
        target.batchId ?? "", target.questionId ?? "");
      var remained = state.actionFaults.filter(function (fault) {
        return fault.action === "extend"
          || draftKeyOf(typeof fault.sessionId === "string" ? fault.sessionId : "",
            fault.batchId ?? "", fault.questionId ?? "") !== questionKey;
      });
      if (remained.length === state.actionFaults.length) return false;
      state.actionFaults = remained;
      return true;
    }
    var key = faultKeyOf(target.sessionId, target.action, target.batchId, target.questionId);
    var kept = state.actionFaults.filter(function (fault) {
      return faultKeyOf(fault.sessionId, fault.action, fault.batchId, fault.questionId) !== key;
    });
    if (kept.length === state.actionFaults.length) return false;
    state.actionFaults = kept;
    return true;
  }

  function dropConfirmationOfQuestion(target) {
    var questionKey = draftKeyOf(typeof target.sessionId === "string" ? target.sessionId : "",
      target.batchId ?? "", target.questionId ?? "");
    var kept = state.askConfirmations.filter(function (confirmation) {
      return draftKeyOf(typeof confirmation.sessionId === "string" ? confirmation.sessionId : "",
        confirmation.batchId ?? "", confirmation.questionId ?? "") !== questionKey;
    });
    if (kept.length !== state.askConfirmations.length) state.askConfirmations = kept;
  }

  /** 收起面板时清掉该会话的成功确认行（题下的与题离场后的面板级行；设计 §3.2：
   *  确认行不跨收起、卸载与同页签刷新——它只存内存，本就不随页签记录恢复）。
   *  再展开不回来、不补播；成功后保持到题卡离场的锁定（settledReceipts）不随
   *  确认行退场，与确认行到期后的情形相同。返回是否有变化。 */
  function dropConfirmationsOfSession(sessionId) {
    var kept = state.askConfirmations.filter(function (confirmation) {
      return confirmation.sessionId !== sessionId;
    });
    if (kept.length === state.askConfirmations.length) return false;
    state.askConfirmations = kept;
    return true;
  }

  /** 每个会话最多保留的成功确认行数（设计 §3.2）：登记新行超出时，该会话最旧的
   *  确认行退场。 */
  var ASK_RESULT_NOTES_PER_SESSION = 8;

  /** 登记成功确认行（设计 §3.2）：行停留 ASK_RESULT_NOTE_MS；题仍在最新题集时本题
   *  保持锁定到题卡离场（登记转入 settledReceipts，随题目离场回收）；题已不在最新
   *  题集（未打开的会话、回执到达前题目已离场）时没有题卡可锁，只留确认行。每个
   *  会话最多保留 ASK_RESULT_NOTES_PER_SESSION 行，超出时该会话最旧的退场（与到期
   *  退场同款：成功后保持到题卡离场的锁定不随行退场）。只登记、不重算索引、不通知
   *  ——落盘与通知由调用方收尾。 */
  function registerConfirmationRecords(entry) {
    if (isQuestionInItems(entry)) settledReceipts.set(entry.operationId, entry);
    state.askConfirmations.push({
      action: entry.action, sessionId: entry.sessionId, batchId: entry.batchId,
      questionId: entry.questionId, question: entry.question, operationId: entry.operationId,
      at: Date.now()
    });
    // 行按登记先后追加，数组序即新旧；只数本会话的行，超出部分从最旧的起退场。
    var excess = state.askConfirmations.filter(function (confirmation) {
      return confirmation.sessionId === entry.sessionId;
    }).length - ASK_RESULT_NOTES_PER_SESSION;
    if (excess <= 0) return;
    var seen = 0;
    state.askConfirmations = state.askConfirmations.filter(function (confirmation) {
      if (confirmation.sessionId !== entry.sessionId) return true;
      seen += 1;
      return seen > excess;
    });
  }

  function isQuestionInItems(entry) {
    var sid = typeof entry.sessionId === "string" ? entry.sessionId : "";
    return state.items.some(function (it) {
      return (typeof it.sessionId === "string" ? it.sessionId : "") === sid
        && it.batchId === entry.batchId && it.questionId === entry.questionId;
    });
  }

  /** 同一道题后来成功时，它的丢失／未送达名单行随成功结果退场（设计 §3.2：一道题
   *  同一时刻只出一行，新的结果替换旧行）。按会话、批次与题号匹配；缺会话身份的
   *  历史名单条目视为属于任一会话。丢失名单的键同时记入已消除集：服务端丢失名单
   *  随后的轮询若仍列出该题也不并回（未送达名单是纯客户端记录，没有回弹来源）。 */
  function dropNoticesOfQuestion(target) {
    var ofOtherQuestion = otherQuestionOf(target);
    state.lostAnswers = state.lostAnswers.filter(ofOtherQuestion);
    state.undelivered = state.undelivered.filter(ofOtherQuestion);
    dismissedLost.add(target.batchId + "/" + target.questionId);
  }

  /** 同一道题以外的名单条目判定：按会话、批次与题号匹配；缺会话身份的历史名单
   *  条目视为属于任一会话。成功清行与未送达行替换丢失行共用。 */
  function otherQuestionOf(target) {
    var key = target.batchId + "/" + target.questionId;
    var sid = typeof target.sessionId === "string" ? target.sessionId : "";
    return function (entry) {
      return entry.batchId + "/" + entry.questionId !== key
        || (typeof entry.sessionId === "string" && entry.sessionId !== sid);
    };
  }

  /** 成功收尾（设计 §3.2、§3.4）：撤销在途、清同一道题全部动作的故障与丢失／未送达
   *  名单行、登记确认行（题卡离场前保持锁定）——一次落盘、一次通知。各步合成为
   *  一次，store 监听器抛错时各步都已完成，不会只剩「在途已清、确认行丢失」。 */
  function settleQuestionSuccess(operationId, target, confirmationEntry) {
    pendingReceipts.delete(operationId);
    clearFaultRecords(target);
    dropNoticesOfQuestion(target);
    registerConfirmationRecords(confirmationEntry);
    reindexPending();
    // 已送达的题不再计为在等：会话列表的「待回答」提醒按最近一帧重算
    //（ASK-SESSION-DISCOVERY-022），确认行照常保留。
    resyncCarriers();
    persistAskState();
    notify();
  }

  /** 同一道题另一动作的旧行退场（一道题同一时刻只出一行，设计 §3.2）：留下其他
   *  题与加时的故障；本题里 `keepKey` 的条目也滤掉，由调用方随后以新事实替换。 */
  function withoutStaleQuestionFaults(target, keepKey) {
    if (target.action === "extend") return state.actionFaults;
    var questionKey = draftKeyOf(typeof target.sessionId === "string" ? target.sessionId : "",
      target.batchId ?? "", target.questionId ?? "");
    return state.actionFaults.filter(function (fault) {
      if (fault.action === "extend") return true;
      if (faultKeyOf(fault.sessionId, fault.action, fault.batchId, fault.questionId) === keepKey) return false;
      return draftKeyOf(typeof fault.sessionId === "string" ? fault.sessionId : "",
        fault.batchId ?? "", fault.questionId ?? "") !== questionKey;
    });
  }

  /** 直接拒绝（动作 RPC 同步回 ok:false）的原因体（设计 §4.5「直接拒绝也写动作
   * 故障（带原因）」）：回执 error 按 gateway 契约携带 {code,message,details}——
   * details.reasonKey 是本包已知原因键（面板按 uiLang 翻译），message 是服务端
   * 原文（agentLang）。两个字段只来自这条路径；重查 rejected 的故障不带它们。 */
  function rejectionReasonOf(result) {
    var error = result.error;
    if (error === null || typeof error !== "object") return {};
    return {
      reasonKey: error.details && typeof error.details.reasonKey === "string" && error.details.reasonKey !== ""
        ? error.details.reasonKey : null,
      reasonText: typeof error.message === "string" && error.message !== "" ? error.message : null
    };
  }

  /** 重算在途索引（设计 §4.5）：按会话／批次／题身份列出在途的提交与不答，按会话
   * 列出在途的加时。题级索引带可选题干（公开快照通道，设计 §4.6：孤儿在途行按动作
   * 分句并带题干；extend 与题干缺失时不带）。不通知——随下一次 notify 发布。
   * 同时重算在途登记所属的会话集合并把它们并入观察集（观察集来源二，
   * ASK-SESSION-DISCOVERY-022）。 */
  function reindexPending() {
    var byQuestion = {};
    var extendBySession = {};
    var pendingSessions = new Set();
    pendingReceipts.forEach(function (entry, opId) {
      var sid = typeof entry.sessionId === "string" ? entry.sessionId : "";
      if (sid !== "") {
        pendingSessions.add(sid);
        // 在途登记所属的会话进入观察集（来源二）：未打开的会话也要读取，读取才携带
        // 原 operationId 做只读核对。已在集内的不动。
        watchSessions.add(sid);
      }
      if (entry.action === "extend") {
        if (extendBySession[sid] === undefined) extendBySession[sid] = opId;
        return;
      }
      var indexEntry = { action: entry.action, operationId: opId, at: entry.at };
      if (typeof entry.question === "string" && entry.question !== "") {
        indexEntry.question = clipAskQuestion(entry.question);
      }
      byQuestion[draftKeyOf(sid, entry.batchId ?? "", entry.questionId ?? "")] = indexEntry;
    });
    // 成功后题卡离场前保持锁定的登记（设计 §3.4）：并入题级索引并标 settled——
    // 不再重查（receiptSessions 只含未决登记），题目离场时由 retireSettledReceipts
    // 回收。
    settledReceipts.forEach(function (entry, opId) {
      var sid2 = typeof entry.sessionId === "string" ? entry.sessionId : "";
      var settledKey = draftKeyOf(sid2, entry.batchId ?? "", entry.questionId ?? "");
      byQuestion[settledKey] = { action: entry.action, operationId: opId, at: entry.at, settled: true,
        ...(typeof entry.question === "string" && entry.question !== "" ? { question: clipAskQuestion(entry.question) } : {}) };
    });
    state.pendingByQuestion = byQuestion;
    state.pendingExtendBySession = extendBySession;
    receiptSessions = pendingSessions;
  }

  /** 题卡离场即解除成功后的保持锁定：题目已不在最新题集里的 settled 登记回收。
   *  返回是否有变化（调用方随后 notify）。 */
  function retireSettledReceipts() {
    var present = new Set();
    state.items.forEach(function (item) {
      present.add(draftKeyOf(typeof item.sessionId === "string" ? item.sessionId : "",
        item.batchId ?? "", item.questionId ?? ""));
    });
    var changed = false;
    settledReceipts.forEach(function (entry, opId) {
      var key = draftKeyOf(typeof entry.sessionId === "string" ? entry.sessionId : "",
        entry.batchId ?? "", entry.questionId ?? "");
      if (present.has(key)) return;
      settledReceipts.delete(opId);
      changed = true;
    });
    if (changed) reindexPending();
    return changed;
  }

  /** 登记在途操作（设计 §4.2：先落盘、再发 RPC——两次之间进程死掉会在记录里留下
   * 一条从未发出的在途登记，恢复后按未确认只读核对，是保守方向）。登记即通知：
   *  按钮的锁定与等待反馈（ASK-ACTION-FEEDBACK-01）读模型发布的在途索引，
   *  往返期不读题卡内的忙位；回执重查落账仍要用这份登记（设计 §4.5）。 */
  function registerPending(operationId, entry) {
    pendingReceipts.set(operationId, entry);
    reindexPending();
    persistAskState();
    // 登记发生在动作入口的同步段：store 监听器抛错不向调用方（点击处理器）冒泡——
    // 记一行诊断，后续回执链的通知照常驱动界面。
    try {
      notify();
    } catch (error) {
      logAskHandling("ask pending registration notify failed", error);
    }
  }

  /** 撤销在途登记（终局／转档／同步抛错）并通知（记录同步写回）。 */
  function clearPendingOp(operationId) {
    if (!pendingReceipts.delete(operationId)) return;
    // 成功后的登记已转入 settled；终局回执重查到达时一并回收。
    if (settledReceipts.delete(operationId)) reindexPending();
    reindexPending();
    persistAskState();
    notify();
  }

  /** 在途条目转未确认故障（设计 §4.2「一次落盘的转档」）：删在途条目、写同四元组
   * 的 unconfirmed 故障（带 operationId）、重算索引；**不通知、不落盘**——调用方
   * 各自收尾：读取帧内合并到帧末一次 persistAskState＋notify，absorbReceipts 路径
   * 一次落盘后通知一次。这样既没有「先删后写」两次落盘之间的崩溃窗，也不在
   * applyRead 中途造出半更新快照。`keepLock` 为真（重查仍未确认且登记已超受理
   * 窗）时故障保持锁定——题级带题干（设计 §3.4），加时同款（设计 §3.4：这次加时
   * 可能已经生效，再点会重复加时，锁到「知道了」或换代收尾为止）；换代收尾转档
   * 按既有规则解锁。 */
  function transferPendingToFault(operationId, keepLock) {
    var pending = pendingReceipts.get(operationId);
    if (pending === undefined) return false;
    pendingReceipts.delete(operationId);
    var target = actionTargetOf(pending);
    var key = faultKeyOf(target.sessionId, target.action, target.batchId, target.questionId);
    state.actionFaults = withoutStaleQuestionFaults(target, key).concat([{
      sessionId: target.sessionId, action: target.action,
      batchId: target.batchId, questionId: target.questionId,
      kind: "unconfirmed", operationId: operationId,
      ...(target.action !== "extend"
        ? { question: typeof pending.question === "string" ? pending.question : null } : {}),
      ...(keepLock === true ? { locked: true } : {}),
      // 加时锁的目标集合（ASK-ACTION-RECEIPT-022）：锁只约束点击时在等待的批次。
      ...(target.action === "extend" && keepLock === true && Array.isArray(pending.batchIds)
        ? { lockBatchIds: pending.batchIds } : {})
    }]);
    if (target.action !== "extend") dropConfirmationOfQuestion(target);
    reindexPending();
    return true;
  }

  /** 换代收尾：已转档的未确认故障去掉锁定，行与「知道了」保留（设计 §3.4：锁到
   *  「知道了」或换代为止）。去掉的锁定随调用方落盘；锁定索引在下次通知前重算。
   *  返回是否有变化。已收起提示行的加时锁（hidden）没有可保留的行，换代即整条
   *  移除。 */
  function unlockTransferredFaults() {
    var changed = false;
    var kept = [];
    state.actionFaults.forEach(function (fault) {
      if (fault.locked !== true) { kept.push(fault); return; }
      changed = true;
      if (fault.hidden === true) return;
      var unlocked = Object.assign({}, fault);
      delete unlocked.locked;
      kept.push(unlocked);
    });
    state.actionFaults = kept;
    return changed;
  }

  /** 加时锁是否仍约束本会话当前在等待的批次（ASK-ACTION-RECEIPT-022）：
   *  `current` 是点击时在窗集合（null＝没有可证集合）；锁定的批次有一个仍在
   *  等待就继续锁——同一次加时可能已生效，再点会多加一次。锁没有可证的目标集合
   *  （旧记录或点击时集合未知）时保守保持。 */
  function extendLockApplies(lockBatchIds, current) {
    if (!Array.isArray(lockBatchIds)) return true;
    if (current === null) return true;
    return current.some(function (id) { return lockBatchIds.includes(id); });
  }

  /** 没送达的迟到答案记进面板（复合键 batchId/questionId——模型自命名
   * 的 questionId 跨批次会撞，单 questionId 会吞掉第二条丢失）。名单计入会话
   * 面貌计算——条目出列后面板不消失，报错必须被人看到并手动消除。kind 区分
   * 作答/不答（需求 5.7.7 两句丢失文案与出路句分档）。同一道题的未送达行在场
   * 时不记：题已不可作答，未送达行已写明出路（设计 §4.3 一道题一行）。 */
  function recordLost(item, kind) {
    var key = item.batchId + "/" + item.questionId;
    if (hasUndelivered(key)) return;
    if (state.lostAnswers.some(function (lost) { return lost.batchId + "/" + lost.questionId === key; })) return;
    state.lostAnswers = [...state.lostAnswers.slice(-19), {
      batchId: item.batchId, questionId: item.questionId, question: item.question,
      kind: kind,
      ...(typeof item.sessionId === "string" ? { sessionId: item.sessionId } : {})
    }];
    notify();
  }

  /** gone 回执记进面板未送达名单（需求 4.2.5、§4.4）：带 undelivered 是批次或题记录
   * 缺席（清扫/结清出列/交还），不带是题已在他处落定；两者对用户是同一件事——题目
   * 已不可作答、本次提交没有记入。与 lostAnswers 同款复合键去重与「知道了」消除；
   * 名单计入会话面貌计算，条目随下轮轮询清空（记录不在，state() 不再列出）后面板不
   * 消失，报错不能闪现即逝。记录已不在、无可重试通道，出路写在文案（在所属会话中
   * 直接回复）。kind 区分作答/不答（需求 5.7.7 两句未送达文案与出路句分档）。
   * 同一道题已有丢失行时由未送达行替换（设计 §4.3 一道题一行）：题已不可作答，
   * 重试句随之失效，出路句已在未送达行里。 */
  function recordUndelivered(item, kind) {
    var key = item.batchId + "/" + item.questionId;
    if (hasUndelivered(key)) return;
    state.undelivered = [...state.undelivered.slice(-19), {
      batchId: item.batchId, questionId: item.questionId, question: item.question,
      kind: kind,
      ...(typeof item.sessionId === "string" ? { sessionId: item.sessionId } : {})
    }];
    state.lostAnswers = state.lostAnswers.filter(otherQuestionOf(item));
    // 键记入已消除集：服务端丢失名单随后的轮询仍列出该题也不并回——未送达行在场
    // 时与用户消除它之后都一样。
    dismissedLost.add(key);
    notify();
  }

  /** 未送达名单里是否有这道题（复合键 batchId/questionId）。 */
  function hasUndelivered(key) {
    return state.undelivered.some(function (und) { return und.batchId + "/" + und.questionId === key; });
  }

  /** 设计 §4.3：竞态补醒失败名单（state().lost，服务端内存账）随每次轮询并入本地
   * lostAnswers——复合键去重；被用户「知道了」消除过的键、以及同一道题后来成功或
   * 得到未送达行的键不回弹（服务端名单有上限自愈，这里的已消除集只挡重复打扰）。 */
  var dismissedLost = new Set();
  function absorbServerLost(list) {
    var changed = false;
    (Array.isArray(list) ? list : []).forEach(function (lost) {
      if (!lost || typeof lost.batchId !== "string" || typeof lost.questionId !== "string") return;
      var key = lost.batchId + "/" + lost.questionId;
      if (dismissedLost.has(key)) return;
      if (state.lostAnswers.some(function (item) { return item.batchId + "/" + item.questionId === key; })) return;
      state.lostAnswers = [...state.lostAnswers.slice(-19), {
        batchId: lost.batchId, questionId: lost.questionId, question: lost.question,
        // 服务端 lost 账只记迟到作答的投递失败（followup/inject 抛错）——
        // 恒按作答档显示（需求 5.7.7）。
        kind: "answer",
        ...(typeof lost.sessionId === "string" ? { sessionId: lost.sessionId } : {})
      }];
      changed = true;
    });
    if (changed) notify();
  }

  /** 每会话面貌（设计 §4.3，只由最新一次成功读取驱动；§4.4 按会话时钟）：
   * - waiting：仍有在等待的题（phase !== 'expired' 且未过**该会话自己**最近成功帧
   *   的服务端期限）；
   * - late：无在等题，但仍有条目（可补答）或 lostAnswers/undelivered 名单在场；
   * - none：全清。
   * 读取失败的会话（readFailedBySession[sid] === true）或从未成功读取的会话
   * （readState 缺席）不用缓存题判 waiting：缓存不能当作实时计数触发「待回答」
   * 载体（设计 §4.4「载体」）——直接按 late／none 返回。
   * @param {string} sessionId - 会话 id。
   * @param {Map} batchesBySession - 本次成功帧的每会话在场批次集合（失败会话不在其中）。
   * @param {object} [readState] - readBySession[sessionId]（{serverNow, fetchedAt}）。 */
  function faceOfSession(sessionId, batchesBySession, readState) {
    var inWindow = readState !== undefined && state.readFailedBySession[sessionId] !== true
      && state.items.some(function (it) {
        return (typeof it.sessionId === "string" ? it.sessionId : "") === sessionId
          && it.phase !== "expired" && it.expiresAt > readState.serverNow
          && !isSettledQuestion(it);
      });
    if (inWindow) return "waiting";
    // 已送达（或已标记不答）、只等下一帧离场的题不计为在等，也不计为可补答
    //（ASK-SESSION-DISCOVERY-022）：唯一在等的题答完后，「待回答」提醒随回执落账
    // 即撤，不再保持到确认行退场；确认行照常保留一段时间。
    var hasItems = state.items.some(function (it) {
      return (typeof it.sessionId === "string" ? it.sessionId : "") === sessionId
        && !isSettledQuestion(it);
    });
    var hasNotice = state.lostAnswers.concat(state.undelivered).some(function (entry) {
      return (typeof entry.sessionId === "string" ? entry.sessionId : "") === sessionId;
    });
    return hasItems || hasNotice ? "late" : "none";
  }

  /** 已送达（或已标记不答）、只等下一帧离场的题：成功后保持到题卡离场的 settled
   *  登记（设计 §3.4）在场。提醒、摘要计数与可加时的批次都按实际待答状态算，不把
   *  这类题计入（ASK-SESSION-DISCOVERY-022）。 */
  function isSettledQuestion(item) {
    var sid = typeof item.sessionId === "string" ? item.sessionId : "";
    var indexed = (state.pendingByQuestion ?? {})[draftKeyOf(sid, item.batchId, item.questionId)];
    return indexed !== undefined && indexed !== null && indexed.settled === true;
  }

  /** 回执落账后按最近一帧在场批次重算载体（ASK-SESSION-DISCOVERY-022）：唯一在等
   *  的题已送达时会话列表的「待回答」提醒随即撤下（撤下分档照旧），不等下一次
   *  轮询。没有成功帧可依据（从未读到）或域缺席时不做。 */
  function resyncCarriers() {
    if (lastCarrierFrames === null || askDomain === null) return;
    syncCarriers(lastCarrierFrames.batches, lastCarrierFrames.batches);
  }

  /** 载体发布/撤下（设计 §4.3）：同一会话面貌变化时**先撤后发**同键新实例（同域
   * 同键重复 publish 抛错）；askDomain 缺席（uiSession 服务不在本客户端）时静默
   * 降级。撤下分档：面板当时打开（该会话在场批次未全部收起）→ 延迟撤下——空态
   * 收尾（ask.empty）在延迟窗口内可见；面板收起 → 立即撤下。面貌变化会取消在途
   * 延迟撤下（新事实优先）。读取失败的会话立即撤下、不经延迟窗口、不置
   * lingerBySession（设计 §4.4「载体」）——stale 态下缓存题目与故障行在场，不该
   * 出现「ask.empty」空态收尾行；失败前已武装的延迟撤下同样取消。
   * @param {Map} batchesBySession - 每会话在场批次集合（本次成功读取后的新帧，只含
   *   本轮 ok:true 的会话）。
   * @param {Map} prevBatchesBySession - 上一帧的每会话在场批次（撤下分档判据）。 */
  function syncCarriers(batchesBySession, prevBatchesBySession) {
    if (askDomain === null) return;
    var openJudge = prevBatchesBySession !== undefined ? prevBatchesBySession : batchesBySession;
    var liveSessions = new Set(batchesBySession.keys());
    // lost/undelivered 名单可能独占会话（题已清、报错还在）——并进在场集合。
    state.lostAnswers.concat(state.undelivered).forEach(function (entry) {
      if (typeof entry.sessionId === "string" && entry.sessionId !== "") liveSessions.add(entry.sessionId);
    });
    var target = new Map();
    liveSessions.forEach(function (sessionId) {
      var face = faceOfSession(sessionId, batchesBySession, state.readBySession[sessionId]);
      // 只有「有在等题」的会话发布待回答（ASK-APPROVAL-VISIBILITY-01，设计 §4.3）：
      // 「待回答」原生状态只反映已确认仍在等待的题——可补答/报错名单不发布
      //（late 面板经 conversation.input.dock 独立槽在该会话视图内直接可达，
      // 不依赖聚合赢家）。
      if (face === "waiting") target.set(sessionId, face);
    });
    // 先处理撤下/换面：目标里没有的会话撤下；目标里有但面貌不同的换发。
    Array.from(carriers.keys()).forEach(function (sessionId) {
      var existing = carriers.get(sessionId);
      var want = target.get(sessionId);
      if (want === existing.face) {
        // 面貌未变不动载体；但窗口内又读到在等题（新事实优先）须取消在途延迟撤下，
        // 否则定时器到期会撤走正在用的载体、下一帧再重发。
        if (withdrawTimers.has(sessionId)) cancelWithdraw(sessionId);
        return;
      }
      if (want === undefined) {
        // 读取失败的会话（设计 §4.4）：立即撤下——取消可能在途的延迟撤下、不置
        // 窗口、不走「面板当时打开」的延迟分档。
        if (state.readFailedBySession[sessionId] === true) {
          cancelWithdraw(sessionId);
          carriers.delete(sessionId);
          try { existing.unpublish(); } catch (err) { /* 幂等 */ }
          return;
        }
        // 撤下分档：面板当时打开（上一帧该会话在场批次非空且未全部收起）→ 延迟
        // 撤下显示空态收尾；收起 → 立即撤下。
        // 窗口已在途 → 保持到定时器到期（不再按上一帧批次重判：窗口武装后的下一帧
        // 上一帧已空，若重判会把 1200 ms 窗口截成一个 poll 间隔）；未在途 → 按上一帧
        // 批次判「面板当时打开」。
        if (withdrawTimers.has(sessionId) || panelOpenNow(sessionId, openJudge)) {
          if (!withdrawTimers.has(sessionId)) {
            withdrawTimers.set(sessionId, window.setTimeout(function () {
              withdrawTimers.delete(sessionId);
              clearLinger(sessionId);
              // 先撤载体再 notify（实现盲审 S1）：notify 不保护 store 监听器，监听器抛错
              // 时其后的语句被跳过——撤下放到前面，载体不会多挂一个轮询间隔。
              var entry = carriers.get(sessionId);
              if (entry !== undefined) {
                carriers.delete(sessionId);
                try { entry.unpublish(); } catch (err) { /* 宿主已撤（会话关闭等）：幂等 */ }
              }
              notify(); // 窗口到期在 applyRead 之外发生，须自行驱动重渲（面板只剩播报区）
            }, ASK_EMPTY_LINGER_MS));
            setLinger(sessionId);
          }
          return; // 延迟窗口内载体保持——空态收尾可见。
        }
        cancelWithdraw(sessionId);
        carriers.delete(sessionId);
        try { existing.unpublish(); } catch (err) { /* 幂等 */ }
        return;
      }
      cancelWithdraw(sessionId);
      carriers.delete(sessionId);
      try { existing.unpublish(); } catch (err) { /* 幂等 */ }
    });
    // 再发布：目标里有而未在册的会话（有在等题＝question 档）。
    target.forEach(function (face, sessionId) {
      if (carriers.has(sessionId)) return;
      cancelWithdraw(sessionId);
      // 面貌 → 载体（设计 §4.3）：在等题＝kind:'question'（优先级固定 -1，低于
      // 原生审批 0/普通提问 1/计划评审 2——不夺原生入口，ASK-APPROVAL-VISIBILITY-01）。
      var carrier = new AtsAskInteraction(sessionId, "question");
      try {
        // askDomain 即 registerPendingInteraction 返回的 publish 函数本体
        //（bindDomain 注入；设计 §4.3）：publish(载体, 撤下代理) → unpublish。
        var unpublish = askDomain(carrier, function () {
          // delegate 只做本地撤面板与撤状态（设计 §4.3）：宿主终结该待回答时，
          // 本地清该会话在册载体（下轮成功读取按事实重建）。
          var entry = carriers.get(sessionId);
          if (entry !== undefined && entry.carrier === carrier) {
            carriers.delete(sessionId);
            cancelWithdraw(sessionId);
          }
        });
        carriers.set(sessionId, { carrier: carrier, unpublish: unpublish, face: face });
      } catch (err) {
        // 同域同键重复 publish 会抛错——上面已保证先撤后发，这里兜住宿主侧
        // 意外（域已注销等）：降级为无载体，不炸轮询。
        if (typeof console !== "undefined" && console && typeof console.warn === "function") {
          console.warn("[dsh-async-tools] ask carrier publish failed", err);
        }
      }
    });
  }

  function cancelWithdraw(sessionId) {
    var pending = withdrawTimers.get(sessionId);
    if (pending !== undefined) {
      window.clearTimeout(pending);
      withdrawTimers.delete(sessionId);
      clearLinger(sessionId);
    }
  }
  /** 延迟撤下窗口投影（ASK-PANEL-EMPTY-01）：只改字段不 notify——所有调用点都在
   * applyRead／applyConfig 的收尾 notify 之前，中途 notify 会让订阅者读到半更新快照
   *（items 已是新帧、panelCollapsedBySession 还是上一帧）；唯一定时器到期在 applyRead
   * 之外，由回调自行 notify。面板按 `state.lingerBySession[sessionId]` 决定窗口内继续
   * 渲染空态、窗口后只剩播报区。例外两处不 notify：delegate（宿主终结待答）在
   * applyRead 之外清位，面板由下一 poll 的收尾 notify 收敛；unbindDomain 清位后紧跟
   * dispose，无界面消费。 */
  function setLinger(sessionId) {
    if (state.lingerBySession[sessionId] === true) return;
    state.lingerBySession = { ...state.lingerBySession, [sessionId]: true };
  }
  function clearLinger(sessionId) {
    if (state.lingerBySession[sessionId] !== true) return;
    var next = { ...state.lingerBySession };
    delete next[sessionId];
    state.lingerBySession = next;
  }

  /** 全撤（关闭/卸载/域注销）：立即撤下全部载体并清延迟撤下定时器——关闭即卸
   * 面板，无空态收尾。 */
  function withdrawAllCarriers() {
    Array.from(withdrawTimers.keys()).forEach(cancelWithdraw);
    Array.from(carriers.keys()).forEach(function (sessionId) {
      var entry = carriers.get(sessionId);
      carriers.delete(sessionId);
      try { entry.unpublish(); } catch (err) { /* 幂等 */ }
    });
  }

  /** 发现会话的移出（设计 §4.3，ASK-SESSION-DISCOVERY-022）：执行延后集合——被移出
   * 的会话退回「从未打开」的状态：退出观察集，删分册与该会话的读取状态、已见集合、
   * 核对游标和收起快照；载体按「读取失败」同款立即撤下（取消延迟撤下、清延迟窗口
   * ——没有面板打开着，不走空态收尾）。执行前复核三个来源：本周期内面板挂载了、或
   * 有在途登记归属的会话不移出。`batchesBySession` 是本次落账的在册批次表，移出
   * 的会话一并从中摘掉，随后的收起快照不再为它立条目。
   * @param {Map} batchesBySession - applyRead 本次成功帧的每会话在场批次集合。
   * @returns {boolean} 是否至少移出了一个会话（调用方据此把记录变化落盘）。 */
  function retireDiscoveredSessions(batchesBySession) {
    var pending = Array.from(retireAfterRead);
    retireAfterRead.clear();
    var retired = false;
    pending.forEach(function (sessionId) {
      if (panelSessions.has(sessionId) || receiptSessions.has(sessionId)) return;
      watchSessions.delete(sessionId);
      retired = true;
      ledgers.delete(sessionId);
      seenBatchesBySession.delete(sessionId);
      seenBatchesSeededBySession.delete(sessionId);
      receiptCursorBySession.delete(sessionId);
      batchesBySession.delete(sessionId);
      delete state.readBySession[sessionId];
      delete state.readFailedBySession[sessionId];
      delete state.retryArmedBySession[sessionId];
      delete state.panelCollapsedBySession[sessionId];
      cancelWithdraw(sessionId);
      clearLinger(sessionId);
      var entry = carriers.get(sessionId);
      if (entry === undefined) return;
      carriers.delete(sessionId);
      try { entry.unpublish(); } catch (err) { /* 幂等 */ }
    });
    rebuildItems();
    return retired;
  }

  /** 会话面板当前是否打开（设计 §4.3）：该会话在场批次非空且未全部被收起——
   * 「全部收起」＝面板折叠（收起态不显示条目，撤下即卸载，无需空态收尾）。
   * @returns {boolean} 面板展开中。 */
  function panelOpenNow(sessionId, batchesBySession) {
    var set = batchesBySession.get(sessionId);
    if (set === undefined || set.size === 0) return false;
    var open = false;
    set.forEach(function (batchId) {
      if (!collapsedBatches.has(batchId)) open = true;
    });
    return open;
  }

  /** 面板收起判定（公开动作侧）：该会话在场批次非空且全部收起 → 收起。 */
  function panelCollapsed(sessionId) {
    var batches = new Set();
    state.items.forEach(function (it) {
      if ((typeof it.sessionId === "string" ? it.sessionId : "") === sessionId) batches.add(it.batchId);
    });
    if (batches.size === 0) return false;
    var collapsed = true;
    batches.forEach(function (batchId) {
      if (!collapsedBatches.has(batchId)) collapsed = false;
    });
    return collapsed;
  }

  function readConfig() {
    var snap = scope.getSnapshot();
    var user = settingsLayerOf(snap && snap.user);
    var value = settingsLayerOf(snap && snap.value);
    var takeover = user.askTakeover !== undefined ? user.askTakeover : value.askTakeover;
    return {
      enabled: takeover === true,
      uiLang: uiLangOf(snap),
      // 加时时长（ASK-EXTEND-TARGET-TIME-022）：点击时观察到的 askExtendMs——优先
      // 生效值层，其次用户层；只收字段界内的安全整数，其余（缺席、越界、坏类型）
      // 为 null：请求不带该字段，服务端保持旧客户端的兼容口径（现读快照）。
      extendMs: observedExtendMsOf(value, user)
    };
  }

  /** 点击时观察到的加时时长（ASK-EXTEND-TARGET-TIME-022）：字段界
   *  [FIELD_MIN.askExtendMs, FIELD_MAX.askExtendMs] 内的安全整数才采用，否则 null。 */
  function observedExtendMsOf(valueLayer, userLayer) {
    var candidates = [valueLayer.askExtendMs, userLayer.askExtendMs];
    for (var i = 0; i < candidates.length; i += 1) {
      var candidate = candidates[i];
      if (Number.isSafeInteger(candidate)
        && candidate >= FIELD_MIN.askExtendMs && candidate <= FIELD_MAX.askExtendMs) return candidate;
    }
    return null;
  }

  function applyConfig(config) {
    state.enabled = config.enabled;
    state.uiLang = config.uiLang;
    observedExtendMs = config.extendMs;
    if (config.enabled && timer === null) {
      // 重新开启推进代数并立即首查（设计 §4.3）：上个开启期的在途回执作废，
      // 新生命周期从当次状态起算，不等到第一个轮询间隔。发现读取的失败计数
      // 一并清零——重开后从每周期一次重新起算。
      lifecycle += 1;
      discoverFailures = 0;
      timer = window.setInterval(poll, ASK_STATE_POLL_MS);
      poll();
    } else if (!config.enabled && timer !== null) {
      // 关闭推进代数：清定时器与题目，此后到达的在途成功／失败回执都属
      // 旧代，不再写回隐藏状态。
      lifecycle += 1;
      window.clearInterval(timer);
      timer = null;
      state.items = [];
      ledgers.clear();
      state.readBySession = {};
      state.readFailedBySession = {};
      state.retryArmedBySession = {};
      // 关闭时清空延后移出（设计 §4.3）：关闭后的在途发现回执属旧代，已排定的
      // 移出没有会话帧可以跟随，留到重开再按新发现帧重判。receiptSessions 随
      // pending 保留——重开后未打开会话的核对继续（J76 的延伸）。
      retireAfterRead.clear();
      // 关闭接管**只停轮询、不落盘**（设计 §4.2）：不视为「处理掉这些操作」，
      // 保留未确认的 pending 与 unconfirmed／not-sent 故障——用户关掉再重开仍能
      // 看到尚未确认的操作与未发出事实（记录本来就还在，清内存会让两者分叉）。
      // rejected／no-waiting 是已确认结果，照旧清。重开首读重新协商服务代并按
      // §4.7 核对：服务代未变继续按在途核对，变了则转档。dispose() 仍只清内存
      // 不落盘——记录是唯一来源。
      receiptCursorBySession.clear();
      // 成功后的确认行与保持锁定只在内存：关闭即清，显示定时器一并撤下。
      settledReceipts.clear();
      state.askConfirmations = [];
      state.resultAnnounce = {};
      resultSeen = null;
      clearDisplayTimer();
      reindexPending();
      state.generation = null;
      state.takeoverConfirmed = false;
      state.serviceGone = false;
      state.actionFaults = state.actionFaults.filter(function (fault) {
        return fault.kind === "unconfirmed" || fault.kind === "not-sent";
      });
      state.panelCollapsedBySession = {};
      state.lingerBySession = {};
      // 关闭同步清播报与收起记忆（ASK-ANNOUNCE-01/设计 §4.3）：已播集合清空、
      // 各会话播报区文本清空、已见批次重置（重开＝新生命周期，首查只播种不再
      // 解除收起）——不残留失效消息；重开按首查口径重新播报（开关往返的重复
      // 播报是显式操作的结果）。载体全撤（立即撤——关闭即卸面板，无空态收尾）。
      announcedKeysBySession.clear();
      state.announceBySession = {};
      seenBatchesBySession.clear();
      seenBatchesSeededBySession.clear();
      withdrawAllCarriers();
    }
  }

  function poll() {
    if (remote === undefined) return;
    var life = lifecycle;
    // 发现读取（设计 §4.3，ASK-SESSION-DISCOVERY-022）：每周期一次，受退避约束；
    // 回执独立处理，不进入会话帧的「全部到齐」计数，也不写 appliedReadSeq。
    discoverPolls += 1;
    if (discoverFailures < ASK_DISCOVER_FAILURES_ENTER
      || (discoverPolls - discoverStreakStart) % ASK_DISCOVER_BACKOFF_CYCLES === 0) {
      pollDiscover(life);
    }
    var sessions = [];
    watchSessions.forEach(function (s) { sessions.push(s); });
    // 观察集为空（尚无面板挂载、在途登记与发现帧）→ 本次 tick 跳过会话域读取：
    // 会话域 state 需要会话身份，无身份的全量读不在契约内。发现读取照发——首个
    // 会话由发现帧带入，自下一周期起读取。
    if (sessions.length === 0) return;
    var seq = ++readSeq;
    var results = [];
    var receipts = [];
    var done = 0;
    sessions.forEach(function (sid, index) {
      // 回执重查（ASK-STALE-STATE-01／设计 §4.5「每会话多条回执」）：每个观察会话携带
      // 一条未确认动作的操作 ID——只核对，绝不自动重发。envelope 只容一条，多条在途
      // 按登记插入序轮转取（游标每轮前进一位），每次轮询核对一条。
      var queue = [];
      pendingReceipts.forEach(function (entry, opId) {
        if ((typeof entry.sessionId === "string" ? entry.sessionId : "") === sid) queue.push(opId);
      });
      var receiptId = null;
      if (queue.length > 0) {
        var cursor = receiptCursorBySession.get(sid) ?? 0;
        receiptId = queue[cursor % queue.length];
        receiptCursorBySession.set(sid, (cursor + 1) % queue.length);
      } else {
        receiptCursorBySession.delete(sid);
      }
      var submission = { action: "state", sessionId: sid };
      if (state.generation !== null) submission.generation = state.generation;
      if (receiptId !== null) submission.operationId = receiptId;
      // 读取处理自身异常（含 store 监听器抛错）在链末记录，不成为未处理的拒绝。
      remote.state(submission).then(function (result) {
        settle(index, sid, receiptId, result);
      }, function () {
        settle(index, sid, receiptId, undefined);
      }).catch(function (error) {
        if (typeof console !== "undefined" && console && typeof console.error === "function") {
          console.error("[dsh-async-tools] ask state read handling failed", error);
        }
      });
    });
    function settle(index, sid, receiptId, result) {
      if (life !== lifecycle) return;
      results[index] = { sid: sid, result: result };
      if (receiptId !== null && result && result.ok === true && result.value
        && typeof result.value.receipt === "object" && result.value.receipt !== null) {
        receipts.push({ sid: sid, opId: receiptId, receipt: result.value.receipt });
      }
      done += 1;
      if (done < sessions.length) return;
      // 帧整理在 try 之外求值（设计 §3.2 变更 12）：条目 getter 抛错时读取未应用、
      // 回执也不吸收——下一次读取仍携带在途 operationId 重查。
      const frames = collectFrames(results);
      // 回执吸收不因读取处理抛错而跳过（监听器抛错时在途登记也照常撤销）。
      try {
        applyRead(seq, life, frames);
      } finally {
        absorbReceipts(receipts);
      }
    }
  }

  /** 发现读取的计数口径：非负安全整数。 */
  function isDiscoverCount(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  }

  /** 记一次发现读取失败（退避刻度，设计 §4.3）：连续失败的首次尝试记下周期号，
   * 退避间隔自它起算。 */
  function noteDiscoverFailure() {
    if (discoverFailures === 0) discoverStreakStart = discoverPolls;
    discoverFailures += 1;
  }

  /** 发出本周期的发现读取（设计 §4.3，ASK-SESSION-DISCOVERY-022）。发现是辅助路径：
   * 它的失败不打断同周期的会话域读取，也不进入会话帧的到齐计数。命名空间代理上
   * 没有 discover 方法（挂载的描述符表不含它，或测试替身）按发现不可用计——不发
   * 请求，也没有回执可记。调用同步抛错时请求从未发出：记一行诊断、计一次失败。 */
  function pollDiscover(life) {
    if (typeof remote.discover !== "function") {
      noteDiscoverFailure();
      return;
    }
    var request;
    try {
      request = remote.discover({ action: "discover" });
    } catch (error) {
      logAskHandling("ask discover read failed", error);
      noteDiscoverFailure();
      return;
    }
    Promise.resolve(request).then(function (result) {
      applyDiscover(result, life);
    }, function (error) {
      applyDiscover(undefined, life, error);
    }).catch(function (error) {
      // 回执处理链自身异常：读取未应用、不计入失败——下一周期重试。
      logAskHandling("ask discover handling failed", error);
    });
  }

  /** 发现回执整理（设计 §4.3）：只有 ok:true 且 `sessions` 为合法数组才是成功帧
   * ——每条目的 sessionId 须为非空字符串，waiting／lost 须为非负整数；其余（拒绝、
   * 传输失败、载荷形状不明）一律失败帧，带上可记录的原因。回执里的两个计数本周期
   * 不消费：客户端只用会话身份，题目与期限以会话域读取为准。 */
  function collectDiscoverFrame(result, cause) {
    if (readAskReceipt(result) !== "ok") {
      return {
        ok: false,
        reason: cause !== undefined ? cause
          : result !== null && typeof result === "object" && result.error !== undefined ? result.error : result
      };
    }
    var sessions = result.value.sessions;
    if (!Array.isArray(sessions)) {
      return { ok: false, reason: new Error("discover receipt has no sessions array") };
    }
    var listed = [];
    for (var i = 0; i < sessions.length; i += 1) {
      var entry = sessions[i];
      if (entry === null || typeof entry !== "object" || typeof entry.sessionId !== "string"
        || entry.sessionId === "" || !isDiscoverCount(entry.waiting) || !isDiscoverCount(entry.lost)) {
        return { ok: false, reason: new Error("discover receipt entry is malformed") };
      }
      listed.push(entry.sessionId);
    }
    return { ok: true, sessions: listed };
  }

  /** 发现回执落账（设计 §4.3，ASK-SESSION-DISCOVERY-022）。代数不符（关闭／重开／
   * 卸载后到达）直接丢弃。失败帧——拒绝（含受限主体被拒）、传输失败、授权服务
   * 缺席、载荷形状不明——不写任何会话分册、不移出任何会话，只记一行诊断并计退避：
   * 移出只凭成功帧，「没有列出」必须是有权读取得出的结论。
   *
   * 成功帧：结果里的会话并入观察集（已在集内的不动）；本次没有列出、且不属于面板
   * 与在途登记两个来源的会话进入延后移出集合，执行在 applyRead 的载体同步之后。
   * 集合每次按最新成功帧整体重算——上一帧排定、这一帧又列出的会话不移出。这里不
   * notify：观察集不是快照的一部分，界面只经会话帧的落账看到变化。 */
  function applyDiscover(result, life, cause) {
    if (life !== lifecycle) return;
    var frame;
    try {
      frame = collectDiscoverFrame(result, cause);
    } catch (error) {
      frame = { ok: false, reason: error };
    }
    if (!frame.ok) {
      logAskHandling("ask discover read failed", frame.reason);
      noteDiscoverFailure();
      return;
    }
    discoverFailures = 0;
    var listed = new Set(frame.sessions);
    listed.forEach(function (sessionId) { watchSessions.add(sessionId); });
    retireAfterRead.clear();
    watchSessions.forEach(function (sessionId) {
      if (listed.has(sessionId) || panelSessions.has(sessionId) || receiptSessions.has(sessionId)) return;
      retireAfterRead.add(sessionId);
    });
  }

  /** 多会话读取帧整理（设计 §4.4「合并规则」）：不再「任一成功即成功」——每个会话
   * 的帧各自成册，成功帧把 items／lost／serverNow／generation 读成普通值（getter
   * 抛错在此处抛出、读取不应用），失败帧只记是否证实服务缺席（serviceGone 判据
   * 沿用 error.code）。返回按观察序的 `[{sid, ok, gone, items, lost, serverNow,
   * generation}]`，落账由 applyRead 逐会话进行。 */
  function collectFrames(results) {
    var frames = [];
    for (var i = 0; i < results.length; i += 1) {
      var entry = results[i];
      if (entry === undefined) continue;
      var result = entry.result;
      if (result && result.ok === true && result.value !== null && typeof result.value === "object") {
        frames.push({
          sid: entry.sid, ok: true, gone: false,
          items: Array.isArray(result.value.items) ? result.value.items : [],
          lost: Array.isArray(result.value.lost) ? result.value.lost : [],
          serverNow: result.value.serverNow,
          generation: typeof result.value.generation === "string" ? result.value.generation : undefined
        });
        continue;
      }
      frames.push({
        sid: entry.sid, ok: false,
        gone: !!result && result.ok === false && result.error !== null
          && typeof result.error === "object" && result.error.code === "gateway/invocation-unavailable"
      });
    }
    return frames;
  }

  /** 条目归属会话（缺 sessionId 的条目按空串，与面板过滤同口径）。 */
  function sessionOfItem(it) {
    return typeof it.sessionId === "string" ? it.sessionId : "";
  }

  /** 点击时在窗批次集合（设计 §4.9；需求 4.3 行 516「当时尚未到期的批次」）：
   * 按本会话最近成功帧的时钟基准判「未到期」（phase !== expired 且
   * expiresAt > serverNow + (Date.now() − fetchedAt)），去重、排序，最多
   * ASK_EXTEND_BATCH_LIMIT 个身份。客户端只按可携带集合延长，其余批次本次不延、
   * 不额外提示（无批准文案）。 */
  function extendBatchIdsAt(sessionId) {
    var readState = state.readBySession[sessionId];
    // 从未成功读取：没有可证的在窗集合，按旧行为交给服务端判定（不带 batchIds）。
    if (readState === undefined || readState === null) return null;
    var now = Date.now();
    var serverNow = typeof readState.serverNow === "number" ? readState.serverNow : 0;
    var fetchedAt = typeof readState.fetchedAt === "number" ? readState.fetchedAt : now;
    var ids = new Set();
    state.items.forEach(function (it) {
      if (sessionOfItem(it) !== sessionId) return;
      if (it.phase === "expired") return;
      if (!(typeof it.expiresAt === "number" && it.expiresAt > serverNow + (now - fetchedAt))) return;
      // 已答完、只等下一帧离场的题不算在等待（ASK-SESSION-DISCOVERY-022）。
      if (isSettledQuestion(it)) return;
      if (typeof it.batchId === "string" && it.batchId !== "") ids.add(it.batchId);
    });
    return Array.from(ids).sort().slice(0, ASK_EXTEND_BATCH_LIMIT);
  }

  /** 回执核对吸收（ASK-STALE-STATE-01；落账按设计 §4.5）：
   * - accepted：撤销在途，清同键故障（动作结果已由服务端落账）；结局是送达
   *   （delivered／late）时题级出确认行；结局是 gone（题已在他处落定——服务端
   *   仍把该操作记为 accepted）时不出确认行，改与直接回执同款记入未送达名单，
   *   他处的结算不归给本操作；加时的延长数为 0 时与直接回执同款显示 no-waiting 行
   *   （ASK-ACTION-RECEIPT-022）；
   * - rejected：撤销在途，落 rejected 故障——服务端只回终局状态、不带拒绝体，面板
   *   按动作显示拒绝句、不附原因句；
   * - undelivered：撤销在途，清同键故障；回执 outcome:'gone'＋undelivered 时记入
   *   未送达名单（与直接回执同口径）；其余形态（服务端对确定没送达的迟到投递回
   *   outcome:'failed'，或回执缺席）按没送达记丢失名单——与直接回执的 failed 同款，
   *   题卡留在列表可重试（ASK-LATE-DELIVERY-RECEIPT-01）；
   * - inflight（服务端仍占位）：在途保留，下一次读取继续核对；
   * - unconfirmed：在途保留；仅当登记时刻已超受理窗（ASK_RECEIPT_TIMEOUT_MS——
   *   此时服务端必不再受理该 ID）才转档：撤销在途、落 unconfirmed 故障（「无法
   *   确认……」句＋刷新句），按钮恢复可由用户重试。先重查再判超时：单纯计时不转档。
   * 不再在册的 opId（已被直接回执或转档处理）跳过；逐条承接——一条的通知抛错不
   * 跳过其余条的落账。两种重查口径记入未送达名单后同样立即补读（与直接回执的
   * gone 同款）：题卡随补读到的那一帧离场。 */
  function absorbReceipts(receipts) {
    var goneRecorded = false;
    receipts.forEach(function (entry) {
      try {
        var pending = pendingReceipts.get(entry.opId);
        if (pending === undefined) return;
        var target = actionTargetOf(pending);
        var receiptState = entry.receipt && typeof entry.receipt.state === "string"
          ? entry.receipt.state : "unconfirmed";
        if (receiptState === "accepted") {
          var acceptedReceipt = entry.receipt.receipt;
          if (pending.action !== "extend" && acceptedReceipt !== null
            && typeof acceptedReceipt === "object" && acceptedReceipt.outcome === "gone") {
            // 结局是 gone：这道题是他处落定的，本次提交没有记入。服务端的终局状态
            // 虽为 accepted，面板不得出成功确认行（他处的结算不归给本操作）——与
            // 直接回执同款记入未送达名单。
            recordUndelivered(pending, pending.action);
            clearPendingOp(entry.opId);
            clearFaults(target);
            notify();
            goneRecorded = true;
          } else if (pending.action !== "extend") {
            // 重查证实已受理且结局是送达：与直接回执同款收尾（设计 §3.2）——题级出
            // 确认行并在题卡离场前保持锁定。
            settleQuestionSuccess(entry.opId, target, { ...pending, operationId: entry.opId });
          } else {
            // 加时：与直接回执同一结果（ASK-ACTION-RECEIPT-022）——重查证实的延长
            // 数为 0（服务端契约 extended:0）时同样显示「本会话没有还在等待回答的
            // 问题。」行，大于 0 才清行；回执不带延长数（形状不合）按已生效清行。
            var extendedReceipt = entry.receipt.receipt;
            var extendedCount = extendedReceipt !== null && typeof extendedReceipt === "object"
              ? extendedReceipt.extended : undefined;
            clearPendingOp(entry.opId);
            if (Number.isSafeInteger(extendedCount) && extendedCount === 0) {
              recordFault(target, { kind: "no-waiting" });
            } else {
              clearFaults(target);
            }
            notify();
          }
        } else if (receiptState === "rejected") {
          recordFault(target, { kind: "rejected" });
          clearPendingOp(entry.opId);
        } else if (receiptState === "undelivered") {
          var receipt = entry.receipt.receipt;
          if (receipt && typeof receipt === "object" && receipt.outcome === "gone"
            && receipt.undelivered === true) {
            recordUndelivered(pending, pending.action);
            goneRecorded = true;
          } else if (pending.action !== "extend") {
            // 未送达且没有 gone 标记：按没送达的答案记名单（与直接回执的 failed 同款）。
            recordLost(pending, pending.action);
          }
          clearPendingOp(entry.opId);
          clearFaults(target);
        } else if (receiptState === "unconfirmed"
          && entry.receipt.receipt !== null && typeof entry.receipt.receipt === "object"
          && entry.receipt.receipt.outcome === "unconfirmed") {
          // 服务端终局（直接回执丢失后经只读重查得到）：删在途、写同四元组
          // unconfirmed 故障；与直接回执同款不保持锁定——服务端不再接受该题重投。
          if (transferPendingToFault(entry.opId, false)) {
            persistAskState();
            notify();
          }
        } else if (receiptState === "unconfirmed"
          && Date.now() - pending.at > ASK_RECEIPT_TIMEOUT_MS) {
          // 通用未确认（没有终局标记）：转档（设计 §4.2）：删在途、写同四元组
          // unconfirmed 故障（带 operationId）、重算索引；一次落盘后通知一次。
          if (transferPendingToFault(entry.opId, true)) {
            persistAskState();
            notify();
          }
        }
      } catch (error) {
        logAskHandling("ask receipt handling failed", error);
      }
    });
    // gone 后立即补读：这一帧的列表还带着那道题，补读到的下一帧才让它离场。
    if (goneRecorded) {
      try {
        poll();
      } catch (error) {
        logAskHandling("ask receipt handling failed", error);
      }
    }
  }

  /** 读取／动作回执处理自身异常的链末记录（含 store 监听器抛错）：只记录、不抛出，
   * 不成为未处理的拒绝。 */
  function logAskHandling(label, error) {
    if (typeof console !== "undefined" && console && typeof console.error === "function") {
      console.error("[dsh-async-tools] " + label, error);
    }
  }

  /** 状态回执的代数检查与**按会话落账**（设计 §4.3 代数；§4.4 合并规则，
   * ASK-STALE-STATE-01）：旧代（关闭／重开／卸载后到达）与同代内乱序的较旧回执
   * 直接丢弃——成功不写 items／readBySession，失败也不立 readFailedBySession（迟到
   * 失败同样不得污染新生命周期）；动作故障与丢失／未送达名单不在此路径。
   *
   * 落账逐会话进行，一个会话的帧只改写该会话自己的分册：
   * - ok:true → readBySession[sid] 更新、readFailedBySession[sid] 与
   *   retryArmedBySession[sid] 清除、该会话条目以本帧为准替换（册标 fresh）、
   *   已见／已播／收起快照按该会话在场批次计算；
   * - 失败 → readFailedBySession[sid] = true、retryArmedBySession[sid]（定时器在册
   *   且该会话在观察集时为真）；该会话的条目保留（册标 stale:true，条目引用不变）、
   *   serverNow／fetchedAt 沿用自己上一成功帧、已见与已播集合不动；
   * - 全部在途帧都是 gateway/invocation-unavailable → 服务缺席档（设计 §4.3
   *   ask.unavailable 三分支）：serviceGone、readFailedBySession 整体清空（与
   *   ask.stateFailed 互斥）、载体不动；任一帧 ok 即退出该档；
   * - 发现会话的移出（ASK-SESSION-DISCOVERY-022）只在有成功帧的落账路径执行，排在
   *   载体同步之后；全部失败与服务缺席两条提前返回的路径把它顺延到下一次有效落账。
   * @param {number} seq - 本次读取序号。
   * @param {number} life - 发起时的生命周期代数。
   * @param {Array} frames - collectFrames 结果（按观察序）。 */
  function applyRead(seq, life, frames) {
    if (life !== lifecycle || seq <= appliedReadSeq) return;
    appliedReadSeq = seq;
    var timerRunning = timer !== null;
    var gone = frames.length > 0 && frames.every(function (frame) {
      return frame.ok === false && frame.gone === true;
    });
    if (gone) {
      state.serviceGone = true;
      state.readFailedBySession = {};
      var retryGone = {};
      frames.forEach(function (frame) {
        if (timerRunning && watchSessions.has(frame.sid)) retryGone[frame.sid] = true;
      });
      state.retryArmedBySession = retryGone;
      notify();
      return;
    }
    state.serviceGone = false;
    var nextRead = Object.assign({}, state.readBySession);
    var nextFailed = Object.assign({}, state.readFailedBySession);
    var nextRetry = Object.assign({}, state.retryArmedBySession);
    var touched = [];
    var fetchedAt = Date.now();
    frames.forEach(function (frame) {
      if (frame.ok) {
        nextRead[frame.sid] = { fetchedAt: fetchedAt, serverNow: frame.serverNow };
        delete nextFailed[frame.sid];
        delete nextRetry[frame.sid];
        touched.push(frame);
        return;
      }
      nextFailed[frame.sid] = true;
      if (timerRunning && watchSessions.has(frame.sid)) nextRetry[frame.sid] = true;
      else delete nextRetry[frame.sid];
    });
    state.readBySession = nextRead;
    state.readFailedBySession = nextFailed;
    state.retryArmedBySession = nextRetry;
    var failedSids = new Set();
    frames.forEach(function (frame) { if (frame.ok === false) failedSids.add(frame.sid); });
    // 全部失败：条目、已见、已播、收起、草稿都不动（读取失败不按空名单清任何
    // 会话的缓存）；失败会话的载体立即撤下（不走延迟窗口）。
    if (touched.length === 0) {
      markStaleLedgers(failedSids);
      syncCarriers(new Map(), new Map());
      notify();
      return;
    }
    // 撤下分档判据「面板当时打开」按**上一帧**在场批次算（设计 §4.3）：清空式
    // 成功读取（新帧无题）发生时面板正开着——空态收尾（ask.empty）需要延迟
    // 窗口；新帧批次算的是撤下后的世界，不能当判据。按会话取各册更新前的批次。
    var prevBatchesBySession = new Map();
    ledgers.forEach(function (entry, sid0) {
      var set = new Set();
      entry.items.forEach(function (it) { set.add(it.batchId); });
      prevBatchesBySession.set(sid0, set);
    });
    // 失败会话的册标 stale（条目引用不变，view 只在翻转时重算）；成功会话在下方替换。
    markStaleLedgers(failedSids);
    var generation;
    for (var gi = 0; gi < touched.length; gi += 1) {
      if (touched[gi].generation !== undefined) { generation = touched[gi].generation; break; }
    }
    // 读这一帧之前已知的服务代（首读前是页签记录里的代）：判「服务代变化」用。
    var previousGeneration = recordGeneration;
    if (generation !== undefined) state.generation = generation;
    // 新服务代丢弃旧记录（ASK-COLLAPSE-DRAFT-01，设计 §4.3）：记录带的服务代与
    // 当前读到的代不一致 → 草稿/选中项/收起/已见整体丢弃（新代不复活旧代状态，
    // 也不把旧代草稿误挂到同号新批）；记录无代（旧会话或替身环境）视同相容。
    // 记录代用独立变量 `recordGeneration`（首读前落盘可能已发生，记录/快照不可
    // 依赖），只在首个带代读取判一次；此后写新代。这段只管记录里的草稿类字段——
    // 在途登记的代变化判定在下面按条目逐条收集（§4.7），不依赖本分支。
    if (generation !== undefined) {
      if (!generationChecked) {
        if (recordGeneration !== null && recordGeneration !== generation) {
          collapsedBatches.clear();
          seenBatchesBySession.clear();
          seenBatchesSeededBySession.clear();
          draftsByIdentity.clear();
          persistAskState();
        }
        generationChecked = true;
      }
      recordGeneration = generation;
    }
    // 在途登记的服务代变化（设计 §4.7）：每次带代读取按条目自带代与本次代逐条
    // 比较，**只收集**要转的条目（`generation === null` 的条目不转、交重查判）；
    // 帧末统一批量转档——此处不改集合，不在 applyRead 中途 notify。
    var transferOps = [];
    if (generation !== undefined) {
      pendingReceipts.forEach(function (entry, opId) {
        if (entry.generation !== null && entry.generation !== undefined
          && entry.generation !== generation) {
          transferOps.push(opId);
        }
      });
    }
    // 服务代变化时已转档的未确认故障去掉锁定（设计 §3.4、§4.7）：锁定的前提是这次
    // 操作可能已经生效、等重查核实；换代后旧代操作不再被受理，重查不会再有结果——
    // 与上面在途登记遇换代就解锁同一口径，行与「知道了」保留。读这一帧之前不知道
    // 服务代（记录无代：旧记录或替身环境）时无从判断，保持锁定。帧末执行。
    var unlockTransferred = generation !== undefined && previousGeneration !== null
      && previousGeneration !== generation;
    // 粘性观察（设计 §4.3）：帧内出现的会话进入观察集——即使面板已切走，该会话
    // 的题目/名单仍继续轮询（迟到面貌与徽标不丢）。
    touched.forEach(function (frame) {
      frame.items.forEach(function (it) {
        if (it && typeof it.sessionId === "string" && it.sessionId !== "") watchSessions.add(it.sessionId);
      });
    });
    state.takeoverConfirmed = true;
    // 新题识别与播报（ASK-ANNOUNCE-01，按会话分册）：只对本次成功读取的会话算
    // 「本帧 − 该会话已播集合」的差集；差集非空才生成该会话的新 announce（同帧
    // 重复轮询差集为空 → 引用不变 → DOM 文本不变，读屏只读变化）；随后该会话
    // 已播集合裁剪到当前集合（有界）。失败会话的集合不动、差集不算——恢复后
    // 只播断线期间新增。文案只含数量、在播报时刻按生效 uiLang 冻结。
    var askT = askTranslator(state.uiLang, localeService);
    var nextAnnounce = state.announceBySession;
    var announceChanged = false;
    var seenChanged = false;
    var expanded = false;
    touched.forEach(function (frame) {
      // 播报只对本生命周期挂载过面板的会话结算（设计 §4.3，ASK-SESSION-DISCOVERY-022）：
      // 发现并入的会话在后台读取时不播报、也不记已播集合——需求 §4.2 只对正在查看
      // 的会话播报；用户进入时该会话按首查口径播报一次当时全部待答题。
      if (!panelSessions.has(frame.sid)) return;
      var announced = announcedKeysBySession.get(frame.sid);
      if (announced === undefined) announced = new Set();
      var currentKeys = new Set();
      var freshKeys = [];
      frame.items.forEach(function (it) {
        if (!it || typeof it !== "object") return;
        var key = it.batchId + "/" + it.questionId;
        currentKeys.add(key);
        if (!announced.has(key)) freshKeys.push(key);
      });
      if (freshKeys.length > 0) {
        announceSeq += 1;
        nextAnnounce = Object.assign({}, nextAnnounce);
        nextAnnounce[frame.sid] = {
          text: askT(freshKeys.length === 1 ? "ask.announceOne" : "ask.announce")
            .replace("{题数}", String(freshKeys.length)),
          seq: announceSeq
        };
        announceChanged = true;
      }
      announcedKeysBySession.set(frame.sid, currentKeys);
    });
    if (announceChanged) state.announceBySession = nextAnnounce;
    // 条目分册：成功会话以本帧为准替换（fresh）。失败会话的册已在上方标 stale。
    touched.forEach(function (frame) {
      ledgers.set(frame.sid, { items: frame.items, stale: false, view: frame.items });
    });
    rebuildItems();
    // 已见批次与自动展开（设计 §4.3／§4.4）：按该会话本次成功帧的在场批次算；
    // 该会话首次成功读取（本生命周期）只播种该会话的批次（刷新/重连读到同一
    // 批题仍收起，需求 §4.2 恢复行），此后该会话新出现的批次解除收起（新批次
    // 不继承，§4.2）——合并一次、不抢焦点；随后该会话已见集合裁剪到当前批次。
    var batchesBySession = new Map();
    touched.forEach(function (frame) {
      var batches = new Set();
      frame.items.forEach(function (it) {
        if (it && typeof it === "object") batches.add(it.batchId);
      });
      batchesBySession.set(frame.sid, batches);
      var seen = seenBatchesBySession.get(frame.sid);
      if (seen === undefined) { seen = new Set(); seenBatchesBySession.set(frame.sid, seen); }
      if (!seenBatchesSeededBySession.has(frame.sid)) {
        batches.forEach(function (b) { seen.add(b); });
        seenBatchesSeededBySession.add(frame.sid);
        seenChanged = true;
        return;
      }
      var freshBatches = new Set();
      batches.forEach(function (b) { if (!seen.has(b)) freshBatches.add(b); });
      if (freshBatches.size > 0) {
        freshBatches.forEach(function (b) {
          seen.add(b);
          collapsedBatches.delete(b);
        });
        expanded = true;
      }
      var prunedSeen = false;
      Array.from(seen).forEach(function (b) {
        if (!batches.has(b)) { seen.delete(b); prunedSeen = true; }
      });
      if (freshBatches.size > 0 || prunedSeen) seenChanged = true;
    });
    // 载体同步（设计 §4.3／§4.4）：只由本次成功帧的在场批次驱动每会话面貌计算
    // 发布/撤下；失败会话不在 batchesBySession 内——不进目标集合，立即撤下。
    // 撤下分档用上一帧批次判「面板当时打开」。
    syncCarriers(batchesBySession, prevBatchesBySession);
    lastCarrierFrames = { batches: batchesBySession };
    // 发现会话的移出（设计 §4.3，ASK-SESSION-DISCOVERY-022）：延后到这里的会话帧
    // 已落账、载体已同步——移出的会话删分册并立即撤载体，不留「分册已删、载体
    // 仍在」的中间态；它离场的批次与草稿在紧随的修剪里同一帧清理，连同它退出的
    // 已见集合一起落盘。
    var retiredDiscovered = retireAfterRead.size > 0 && retireDiscoveredSessions(batchesBySession);
    // 收起集合与草稿按**各会话自己的册**修剪（设计 §4.4）：失败会话的批次仍在
    // 它自己的册里，不会被其他会话的成功帧「证伪」；成功会话离场的批次与从记录
    // 恢复却从未出现在任何册里的离场键即时清理，防无界增长。草稿键带三段身份
    //（会话／批次／题），按键里的会话取对应册——不能按全册批次并集判：两个会话
    // 同批号时，S1 成功离场而 S2 仍在场，S1 的旧草稿仍会被并集「保」下来（设计
    // §4.4「修剪只在该会话自己的成功帧上进行」）。收起集合的键只有批次身份，
    // 仍按全册并集判——任一会话的册仍在场就不算离场。放在载体同步**之后**：
    // 撤下分档判据须用修剪前集合（全收起面板在批次全部离场的帧，收起键尚未被
    // 清，「当时收起→立即撤下」判得准）。有删除时同步写回。
    var presentBatchIds = new Set();
    var batchesByLedger = new Map();
    ledgers.forEach(function (entry, sid) {
      var batchSet = new Set();
      entry.items.forEach(function (it) {
        presentBatchIds.add(it.batchId);
        batchSet.add(it.batchId);
      });
      batchesByLedger.set(sid, batchSet);
    });
    var prunedCollapsed = false;
    collapsedBatches.forEach(function (b) {
      if (!presentBatchIds.has(b)) { collapsedBatches.delete(b); prunedCollapsed = true; }
    });
    var prunedDrafts = false;
    Array.from(draftsByIdentity.keys()).forEach(function (key) {
      var parts = key.split("\u0000");
      if (parts.length !== 3) return;
      var ownBatches = batchesByLedger.get(parts[0]);
      if (ownBatches === undefined || !ownBatches.has(parts[1])) {
        draftsByIdentity.delete(key);
        prunedDrafts = true;
      }
    });
    // 在途登记的服务代变化 → 帧末批量转档（设计 §4.7）：收集到的条目在此逐条转移
    //（内部只改集合、重算索引，不通知不落盘）；随后与已见/收起/草稿修剪合并为
    // 一次落盘，末次 notify 发布整帧最终快照。放在 rebuildItems 之后，故障行的
    // 重试判据（§6.3）按本帧新题集计算。
    var transferredFaults = false;
    for (var ti = 0; ti < transferOps.length; ti += 1) {
      if (transferPendingToFault(transferOps[ti])) transferredFaults = true;
    }
    if (unlockTransferred && unlockTransferredFaults()) transferredFaults = true;
    // 成功后保持锁定的登记随题目离场回收（ASK-ACTION-FEEDBACK-01 设计 §3.4）；需刷新
    // 拒绝的重试句要等本会话读取核实后才附（设计 §3.2）——本帧成功的会话即算核实。
    if (retireSettledReceipts()) transferredFaults = true;
    if (settleRefreshFaults(touched)) transferredFaults = true;
    if (seenChanged || prunedCollapsed || prunedDrafts || transferredFaults || retiredDiscovered) persistAskState();
    // 收起快照：成功会话按本帧批次重算（自动展开与修剪都可能已改变收起集合）；
    // 无批次的会话不立快照（空集「全收起」恒真的退化值会把空态收尾面板折成收起
    // 态）；失败会话沿用上一帧快照（设计 §4.4「不动」）。
    var collapsedSnapshot = Object.assign({}, state.panelCollapsedBySession);
    batchesBySession.forEach(function (set, sid3) {
      if (set.size === 0) { delete collapsedSnapshot[sid3]; return; }
      var allCollapsed = true;
      set.forEach(function (batchId) {
        if (!collapsedBatches.has(batchId)) allCollapsed = false;
      });
      collapsedSnapshot[sid3] = allCollapsed;
    });
    state.panelCollapsedBySession = collapsedSnapshot;
    touched.forEach(function (frame) { absorbServerLost(frame.lost); });
    notify();
  }

  /** 需刷新拒绝后的补读核实（设计 §3.2）：本帧读取成功的会话，其带 refresh 标记的
   *  故障去掉标记——行随后才附重试句。返回是否有变化（调用方随后落盘）。 */
  function settleRefreshFaults(touchedFrames) {
    if (touchedFrames.length === 0) return false;
    var verified = new Set(touchedFrames.map(function (frame) { return frame.sid; }));
    var changed = false;
    state.actionFaults = state.actionFaults.map(function (fault) {
      if (fault.refresh !== true || !verified.has(fault.sessionId)) return fault;
      changed = true;
      return { ...fault, refresh: false };
    });
    return changed;
  }

  /** 把本次失败会话的册标 stale（设计 §4.4：条目保留并带 stale:true，view 只在
   * 翻转时重算——条目对象沿用上一帧，React 不重挂、草稿与 attempted 不丢）。
   * 只对本次失败且已有册的会话生效；调用后需 rebuildItems()。 */
  function markStaleLedgers(failedSids) {
    ledgers.forEach(function (entry, sid) {
      if (entry.stale || !failedSids.has(sid)) return;
      ledgers.set(sid, { items: entry.items, stale: true, view: ledgerView(entry.items, true) });
    });
    rebuildItems();
  }

  function onVisibility() {
    if (document.visibilityState !== "visible") {
      // 隐藏期间不保留显示定时器（浏览器会挂起页面定时器）；恢复可见时重新瞄准。
      clearDisplayTimer();
      return;
    }
    if (!state.enabled) return;
    // 恢复可见即刻**本地**重算（需求 §4.2「展示真实期限和剩余时间」）：倒计时文本按
    // `Date.now() + skew` 现算，同步 `notify()` 让首帧就是当前剩余——不等 `poll()`
    // 的往返（宿主忙时往返可达秒级，旧值会闪现）。隐藏期间浏览器会挂起/节流页面
    // 定时器（平台行为，页面不可见时无观察者）；恢复可见的这条本地重算保证读数
    // 永远从当前时刻起算，不存在累积漂移或旧值滞留。
    notify();
    poll();
  }

  var unsubscribe = scope.subscribe(function () { applyConfig(readConfig()); notify(); });
  applyConfig(readConfig());
  // auto 档跟随宿主语言——订阅 locale 读取侧（revision 推进
  // 驱动重渲：语言切换与词典注册都会推）。只读不写（不调 setLocale）。
  var localeService = ctx.locale !== undefined && ctx.locale !== null
    && typeof ctx.locale.subscribe === "function"
    ? ctx.locale
    : null;
  var unsubscribeLocale = localeService === null
    ? null
    : localeService.subscribe(function () { notify(); });
  // headless 守卫：无 DOM 的装载环境（单测/SSR）不挂可见性监听（轮询启用仍由开关承担）。
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);

  /** 题级动作（answer／ignore）的共同执行体（ASK-SYNC-THROW-01：套用 extendSession
   * 的 guarded 结构，设计 §4.6）。回执分档：
   * - 成功（delivered／late）：撤销在途、清同一道题全部动作的故障与丢失／未送达
   *   名单行、登记确认行（题卡离场前保持锁定）、补读；
   * - 明确拒绝（可证写前拒绝）：落 rejected 故障（带 message／reasonKey）、撤销在途、
   *   立即解锁。代失配同属明确拒绝——服务已换代、动作未执行，行只有事实句，复查
   *   协商新代并证实题目仍在后才附重试句；
   * - 未收到确认（空回执／传输拒绝／载荷形状无效／处理链自身异常）：在途保留（按钮
   *   继续锁）、不落故障、补读只读核对；满提示时点出行，登记超过受理窗且重查仍
   *   不明才转档为未确认故障；链末各步各自保护；
   * - 请求未发出（RPC 调用同步抛错）：撤销在途、落 not-sent 故障（显示行 852／853
   *   事实句，可安全重试时附重试句并带「知道了」）、补读；不向调用方（按钮 onClick）抛出。
   * failed（迟到注入没送达）记丢失名单；gone（这道题本次提交没有记入——带
   * undelivered 是记录缺席，不带是题已在他处落定）记未送达名单。两种名单都清同键
   * 故障，行留到用户点「知道了」，或同一道题后来成功时由成功结果替换；gone 后
   * 补读，仍在列表里的题卡随这一帧离场。
   * @param {string} method - RPC 方法名＝故障键的动作段（'answer'｜'ignore'）。
   * @param {object} item - 目标题（会话／批次／题身份与题干）。
   * @param {object} payloadExtra - answer 的 selected／custom；ignore 为空对象。
   * @param {Function} onDone - 收尾回调，恰一次。 */
  function submitQuestionAction(method, item, payloadExtra, onDone) {
    if (remote === undefined) { onDone(false); return; }
    var sid = typeof item.sessionId === "string" ? item.sessionId : null;
    var target = { sessionId: sid, action: method, batchId: item.batchId, questionId: item.questionId };
    var label = "ask " + method + " handling failed";
    // 收尾回调恰一次（§4.3）：任何出口都回调一次；重复不发生。
    var settled = false;
    var release = function (ok) {
      if (settled) return;
      settled = true;
      onDone(ok);
    };
    var report = function (failure) { logAskHandling(label, failure); };
    var guarded = function (step) {
      try {
        step();
      } catch (failure) {
        report(failure);
      }
    };
    // 操作 envelope（ASK-STALE-STATE-01，设计 §4.3）：在途登记带题身份与题干
    //（设计 §4.5——回执重查落账要用）。登记即通知：按钮的锁定与等待反馈读模型发布
    // 的在途索引，往返期不靠题卡内的忙位。
    var operationId = newOperationId(state.generation);
    registerPending(operationId, {
      action: method, sessionId: sid, batchId: item.batchId, questionId: item.questionId,
      question: item.question, at: Date.now(), generation: state.generation
    });
    var clearPending = function () { clearPendingOp(operationId); };
    var markNotSent = function () { recordFault(target, { kind: "not-sent" }); };
    // 没有有效确认（封套不明、代失配拒绝之外的可证写前拒绝、RPC 拒绝、回执处理
    // 自身异常）都不立即出行：在途登记保留，等待反馈按两个显示时点出现，结果
    // 只凭绑定本操作的回执或只读核对（ASK-ACTION-FEEDBACK-01 设计 §3.1）。
    try {
      remote[method]({
        action: method,
        sessionId: typeof item.sessionId === "string" ? item.sessionId : "",
        operationId: operationId,
        generation: state.generation === null ? undefined : state.generation,
        batchId: item.batchId,
        questionId: item.questionId,
        ...payloadExtra
      })
        .then(function (result) {
          // 封套与载荷先行（§4.3，RPC-SHAPE/R-02）：只有合法的 ok:true／可证写前
          // 拒绝才谈业务判读；其余＝无有效确认——不断定执行与否，不读缺席字段。
          var envelope = readAskReceipt(result);
          if (envelope === "unconfirmed") {
            poll();
            release(false);
            return;
          }
          if (envelope === "rejected") {
            // 先记故障、后撤销在途：两步各自通知，监听器抛错时结果行已在，在途
            // 留待下一次读取的重查回执收尾，不丢结果。
            if (result.error.code === "async-tools/stale-generation") {
              // 代失配（ASK-STALE-STATE-01）：服务已换代，动作未执行——落明确拒绝档
              //（立即解锁），行只有事实句；复查协商新代并证实题目仍在后才附重试句
              //（设计 §3.2）。
              recordFault(target, { kind: "rejected", refresh: true });
              clearPending();
              poll();
              release(false);
              return;
            }
            // 回执 error 按 gateway 契约携带 {code,message,details}：details.reasonKey
            // 供面板按 uiLang 翻译本包已知原因；未知或无键的原因保留服务端原文
            //（reasonText）。重查 rejected 走 absorbReceipts，不带这两个字段。
            recordFault(target, { kind: "rejected", ...rejectionReasonOf(result) });
            clearPending();
            release(false);
            return;
          }
          var outcome = result.value !== undefined && result.value !== null ? result.value.outcome : undefined;
          // 服务端明确回「接受未知」（迟到投递抛错后收件箱既不能证明送达也不能证明
          // 拒收）：服务端已按终局落定，客户端立即结清在途、落同键未确认故障行
          //（可关闭），不补读、不派生核对行、不持续重查；重试只会得到记录缺席。
          if (outcome === "unconfirmed") {
            guarded(function () {
              if (transferPendingToFault(operationId, false)) {
                persistAskState();
                notify();
              }
            });
            guarded(function () { release(false); });
            return;
          }
          // 载荷形状：outcome ∈ delivered／late／gone／failed；其余＝无有效确认——
          // 保留在途、立即刷新，不按失败路径清在途。
          if (outcome !== "delivered" && outcome !== "late"
            && outcome !== "gone" && outcome !== "failed") {
            poll();
            release(false);
            return;
          }
          if (outcome !== "delivered" && outcome !== "late") {
            // 两种失败都进名单而非故障：failed 形态题目回滚 open 待重投
            // （ASK-LATE-FAILED-RETRY，需求 §4.4）。gone 是这道题本次提交没有记入的
            // 可靠结果（需求 4.2.5）：等待提示到此为止，面板给出结果行并播报，不只是
            // 把提示撤掉。带 undelivered 是批次或题记录缺席（清扫、结清出列、交还）；
            // 不带是题已在他处落定（另一页签已答或已标不答）。两者对用户是同一件事
            // ——这道题已无法在面板里处理，都记入未送达名单；他处的结算不归给本
            // 操作，不登记成功确认行。
            // 先记名单、后撤销在途：两步各自通知，监听器抛错时名单行已在。
            if (outcome === "failed") recordLost(item, method);
            if (outcome === "gone") recordUndelivered(item, method);
            clearPending();
            clearFaults(target);
            release(false);
            // 题已不可作答：立即补读，仍在列表里的题卡随这一帧离场。
            if (outcome === "gone") poll();
            return;
          }
          // 成功：撤销在途、清同一道题全部动作的故障（rejected／unconfirmed／not-sent
          // 都由同题的下一次成功清除）、登记确认行——题卡离场前保持锁定（设计 §3.2、
          // §3.4）。
          settleQuestionSuccess(operationId, target, {
            action: method, sessionId: sid, batchId: item.batchId, questionId: item.questionId,
            question: item.question, operationId: operationId
          });
          release(true);
          poll();
        }, function () {
          // RPC 拒绝＝没有确认（服务端可能已执行、只是响应丢失）：在途保留、补读核对，
          // 等待反馈到点自然出现。
          poll();
          release(false);
        })
        .catch(function (error) {
          // 动作链末端的回退处理（§4.3）：回执处理或其后续（记名单／轮询／onDone
          // 自身抛错）自身异常不悬置 busy——记日志、按「没有确认」收尾（在途保留），
          // 各步各自保护。
          report(error);
          guarded(poll);
          guarded(function () { release(false); });
        });
    } catch (error) {
      // RPC 调用本身同步抛错（方法已撤下或替身直接抛错／返回值无 then）：请求从未
      // 发出——撤销在途（不留给后续 state 读取核对）、按 not-sent 档收尾（行
      // 852／853 事实句，可安全重试时附重试句并带「知道了」）；收尾自身出错同样只
      // 记录，不向调用方抛出。
      report(error);
      guarded(clearPending);
      guarded(markNotSent);
      guarded(poll);
      guarded(function () { release(false); });
    }
  }

  var actions = {
    /** 面板会话登记（设计 §4.3 会话域 state）：挂载面板的会话进入观察集，poll
     * 按 it 发起会话域读取。幂等（Set），渲染期调用安全（只动集合不动 state）。
     * 面板来源先记入 panelSessions 再查观察集——经发现或记录已在观察集内的会话
     * 同样算挂载过面板（移出与播报都以它为准，ASK-SESSION-DISCOVERY-022）。 */
    notePanelSession: function (sessionId) {
      if (typeof sessionId !== "string" || sessionId === "") return;
      panelSessions.add(sessionId);
      if (watchSessions.has(sessionId)) return;
      watchSessions.add(sessionId);
      // 首个会话进入观察集时补一次读取（开关已开但此前无从发起的间隙）。读取
      // 处理同步抛错只记录，不向面板挂载处抛出。
      if (state.enabled && timer !== null) {
        try {
          poll();
        } catch (error) {
          if (typeof console !== "undefined" && console && typeof console.error === "function") {
            console.error("[dsh-async-tools] ask state read handling failed", error);
          }
        }
      }
    },
    /** 只读：观察集首个会话 id（无则 null）——服务状态探测取真实会话身份用
     *（设计 §4.3 会话域 envelope；Set 迭代序＝登记序）。 */
    firstWatchedSession: function () {
      var first = watchSessions.values().next();
      return first.done ? null : first.value;
    },
    answer: function (item, selected, custom, onDone) {
      submitQuestionAction("answer", item, { selected: selected, custom: custom }, onDone);
    },
    ignore: function (item, onDone) {
      submitQuestionAction("ignore", item, {}, onDone);
    },
    /** 需求 §4.3：组级延长——回执 {extended:n}；成功后立即补一次轮询（新期限经
     * serverNow 校准显示，本地不猜）。失败按失败三分：明确拒绝（rejected 故障）≠
     * 未收到确认（unconfirmed 故障——可能已生效）。两条失败路径都立即 poll() 复查
     * 真实期限——用户据刷新后的剩余时间决定是否再点（每次点击继续累加，不伪幂等）。
     * 成功回执的 `extended` 只读一次成普通值，判读与「无在窗批」组装用同一读值。
     * RPC 调用本身同步抛错（方法已撤下或替身直接抛错）时请求从未发出：按 not-sent
     * 故障收尾（在途登记撤销、按行 852／853 显示事实句与可重试句），不向调用方抛出（Promise 拒绝时请求
     * 可能已送达，登记保留）。在途期间「增加等待时间」由 pendingExtendBySession
     * 锁住（设计 §4.5），不重复加时；转档后保持锁定的未确认加时（设计 §3.4）同样
     * 不发新请求——这次加时可能已经生效。 */
    extendSession: function (sessionId, onDone) {
      if (remote === undefined) { if (onDone) onDone(false); return; }
      var sid = typeof sessionId === "string" ? sessionId : "";
      var target = {
        sessionId: typeof sessionId === "string" ? sessionId : null,
        action: "extend", batchId: null, questionId: null
      };
      // 转档后保持锁定的未确认加时未解除前不发请求（判据先于下方的结果行撤除，
      // 否则这一步会先把锁定故障清掉）；「知道了」只收起提示行、锁继续约束点击时
      // 在等待的同一批批次（ASK-ACTION-RECEIPT-022）：这些批次有一个仍在等待，
      // 再点就只重新显示原因行、不发请求；都不再等待时解除锁定，按本次点击继续。
      var clickedBatchIds = extendBatchIdsAt(sid);
      var extendLockFault = state.actionFaults.find(function (fault) {
        return fault.action === "extend" && fault.locked === true
          && (typeof fault.sessionId === "string" ? fault.sessionId : "") === sid;
      });
      if (extendLockFault !== undefined) {
        // 锁定状态的改写只改显示与记录：落盘或通知自身出错只记录，不影响这里
        // 的判定与收尾。
        var rewriteLock = function (fault) {
          state.actionFaults = state.actionFaults.map(function (other) {
            return other === extendLockFault ? fault : other;
          });
          try {
            persistAskState();
            notify();
          } catch (error) {
            logAskHandling("ask extend lock handling failed", error);
          }
        };
        if (extendLockApplies(extendLockFault.lockBatchIds, clickedBatchIds)) {
          if (extendLockFault.hidden === true) {
            var shown = Object.assign({}, extendLockFault);
            delete shown.hidden;
            rewriteLock(shown);
          }
          if (onDone) onDone(false);
          return;
        }
        var unlocked = Object.assign({}, extendLockFault);
        delete unlocked.locked;
        delete unlocked.hidden;
        delete unlocked.lockBatchIds;
        rewriteLock(unlocked);
      }
      // 每次新请求先撤本会话上一次的加时结果行（含 no-waiting）：「上次加时结果」
      // 只有一个，由在途登记取代——旧行与在途行同时出现会互相矛盾（设计 §4.5）。
      clearFaults(target);
      // 点击时目标集合（设计 §4.9）：算在点击时刻、随载荷发送；空集合不发请求
      //（渲染与点击之间批次到期），按既有 no-waiting／extended:0 路径显示，不显示
      // 未确认行。服务端只延长集合内仍 open／未过期批次。
      var batchIds = clickedBatchIds;
      if (batchIds !== null && batchIds.length === 0) {
        var emptySettled = false;
        var finishEmpty = function (ok) {
          if (emptySettled) return;
          emptySettled = true;
          if (onDone) onDone(ok);
        };
        try {
          recordFault(target, { kind: "no-waiting" });
          poll();
          finishEmpty(true);
        } catch (error) {
          logAskHandling("ask extend handling failed", error);
          finishEmpty(false);
        }
        return;
      }
      // 操作 envelope 与在途登记（ASK-STALE-STATE-01，新契约 §4.3）：首效固定
      // 目标，同 ID 重放只读原回执（不重复累加）；新点击＝新 operationId。
      // `batchIds` 不进入操作身份（目标仍是 {allInWindowBatches:true}）。
      var operationId = newOperationId(state.generation);
      // 在途登记带点击时目标集合（ASK-ACTION-RECEIPT-022）：转档保持锁定后，锁只
      // 约束这批仍在等待的批次——「知道了」收起提示行也不放开对同一批次的再点；
      // 这些批次都不再等待时锁自动解除。
      registerPending(operationId, {
        action: "extend", sessionId: target.sessionId, at: Date.now(), generation: state.generation,
        batchIds: batchIds
      });
      var clearPending = function () { clearPendingOp(operationId); };
      // onDone 恰一次（返修八③）：once guard 覆盖所有路径含终端 catch——
      // 首次调用后（含 onDone 自身抛错落入 catch 的形态）不再重复回调。
      var settled = false;
      var finish = function (ok) {
        if (settled) return;
        settled = true;
        if (onDone) onDone(ok);
      };
      // 「未收到确认」档收尾的各个步骤（标记与通知、复查读取、收尾回调）逐个各自
      // 保护：一步出错只记录，不牵连后面的步骤，也不向调用方（按钮 onClick）抛出
      // 或留下未处理的拒绝。两条回退路径（RPC 调用同步抛错、Promise 链末端）共用。
      var report = function (failure) { logAskHandling("ask extend handling failed", failure); };
      var guarded = function (step) {
        try {
          step();
        } catch (failure) {
          report(failure);
        }
      };
      var markNotSent = function () { recordFault(target, { kind: "not-sent" }); };
      // 没有有效确认时不立即出行（与题级同款）：在途登记保留，到点出中性提示行。
      try {
        var extendPayload = {
          action: "extend",
          sessionId: typeof sessionId === "string" ? sessionId : "",
          operationId: operationId,
          generation: state.generation === null ? undefined : state.generation
        };
        if (batchIds !== null) extendPayload.batchIds = batchIds;
        // 点击时刻的加时时长（ASK-EXTEND-TARGET-TIME-022）：设置在点击后、处理前被
        // 改时，服务端仍按这里带的值延长；没有可采用的值时不带，服务端按旧客户端
        // 口径现读生效快照。
        if (observedExtendMs !== null) extendPayload.askExtendMs = observedExtendMs;
        remote.extend(extendPayload).then(function (result) {
          // 封套与载荷先行（§4.3，RPC-SHAPE/R-02——与提交族同判）：可证写前拒绝
          //（error 对象且 code ∈ 已知零副作用码集）＝明确拒绝；合法 ok:true 还须
          // value 为对象且 extended 是非负安全整数——其余（回执不可读、缺 ok、ok 非
          // 布尔、ok:true 无对象 value、extended 非法、gateway/internal／未知码）
          // 一律「无有效确认」（unconfirmed——可能已生效），不冒充成功、不报无在窗
          // 批、保留在途登记（state 读取继续核对，不自动重发）、立即复查。
          var envelope = readAskReceipt(result);
          if (envelope === "rejected") {
            // 代失配（ASK-STALE-STATE-01）：加时未执行——落明确拒绝档（事实句＋刷新句，
            // 复查核实后才附重试句）；其余明确拒绝按 rejected 故障带原因。先记故障、
            // 后撤销在途（与题级同款，监听器抛错时不丢结果）。
            if (result.error.code === "async-tools/stale-generation") {
              recordFault(target, { kind: "rejected", refresh: true });
            } else recordFault(target, { kind: "rejected", ...rejectionReasonOf(result) });
            clearPending();
            // 拒绝后也复查真期限：面板剩余时间可能与宿主不一致（批已出窗等）。
            poll();
            finish(false);
            return;
          }
          // extended 只读一次成普通值（回执带访问器时多次读取会得到不同值）：
          // 下面的确认判读与「无在窗批」判断用同一读值。
          var value = envelope === "ok" ? result.value : null;
          var extended = value === null ? undefined : value.extended;
          var ok = envelope === "ok"
            && Number.isSafeInteger(extended) && extended >= 0;
          if (ok) {
            // 无在窗批也是成功（服务端契约 extended:0）——按会话键入 extend 的
            // no-waiting 动作故障（设计 §4.5，原全局单槽 extendNoWaitingSession：
            // 他会话的加时会清掉本会话的行），面板显示「没有还在等待回答的问题」
            // 行；extended > 0 → 清本动作故障（含 no-waiting）、无行。作答族的
            // 故障与读取档不受牵连。
            clearPending();
            if (extended === 0) recordFault(target, { kind: "no-waiting" });
            else clearFaults(target);
            poll();
          } else {
            // 无有效确认（可能已生效）：保留在途、立即复查真期限，不自动重发。
            poll();
          }
          finish(ok);
        }, function () {
          // 无确认也可能已生效——保留在途并 poll 复查真期限（在途登记随 state 读取
          // 核对，不自动重发），再由用户决定是否重试。
          poll();
          finish(false);
        }).catch(function (error) {
          // 动作链末端的回退处理（§4.3）：回执处理自身异常不悬置 busy——记日志、
          // 按「未收到确认」档收尾（可能已生效，在途登记保留，复查交 poll）。
          // once guard 保证 onDone 总恰一次（返修八③：首次调用后抛错落入此分支
          // 不再重复回调）。answer／ignore 经 submitQuestionAction 同形。
          report(error);
          guarded(poll);
          guarded(function () { finish(false); });
        });
      } catch (error) {
        // RPC 调用本身同步抛错（方法已撤下后 remote.extend 为 undefined，或装载环境
        // 替身直接抛错／返回值无 then）：请求从未发出——与 Promise 拒绝分支的差别
        // 只在在途登记：这里撤销（不留给后续 state 读取核对），并按 not-sent 档记
        // 故障（行 852／853 事实句＋可安全重试时的重试句，带「知道了」）。错误按动作链末端同一句式记录；收尾自身出错（通知
        // 抛错、复查读取发不出、onDone 抛错）同样只记录，不向调用方（按钮
        // onClick）抛出。
        report(error);
        guarded(clearPending);
        guarded(markNotSent);
        guarded(poll);
        guarded(function () { finish(false); });
      }
    },
    /** 报错名单手动消除（「知道了」）——未读失败不算「处理完」，消除后面板
     * 回到「计数 0 消隐」口径。设计 §4.3：服务端 lost 名单里的同键条目也一并挡住
     * （已消除集），轮询不再回弹。 */
    dismissLost: function (batchId, questionId) {
      var key = batchId + "/" + questionId;
      dismissedLost.add(key);
      var next = state.lostAnswers.filter(function (lost) {
        return lost.batchId + "/" + lost.questionId !== key;
      });
      if (next.length === state.lostAnswers.length) return;
      state.lostAnswers = next;
      notify();
    },
    /** 未送达名单手动消除（「知道了」）——与报错名单同口径：未读不算「处理完」，
     * 消除后面板回到消隐口径。名单是客户端记录（服务端无此账，与 lostAnswers
     * 的服务端回弹挡不同源），再次提交同一题会重新记入（新尝试、新的未送达事实）。 */
    dismissUndelivered: function (batchId, questionId) {
      var key = batchId + "/" + questionId;
      var next = state.undelivered.filter(function (und) {
        return und.batchId + "/" + und.questionId !== key;
      });
      if (next.length === state.undelivered.length) return;
      state.undelivered = next;
      notify();
    },
    /** 动作故障行手动消除（「知道了」，设计 §4.11）：转档后的未确认行与未发出
     *（not-sent）行没有自动退出路径——删该条故障并落盘（未确认跨刷新、未发出本
     * 不持久化）；行随记录消失，`aria-describedby` 随行 id 一起消失。只关闭已阅
     * 提示，不改变题目、答案或提交状态（需求 5.7.7 行 867）。 */
    dismissFault: function (sessionId, action, batchId, questionId) {
      var key = faultKeyOf(sessionId, action, batchId, questionId);
      // 保持锁定的加时未确认行（ASK-ACTION-RECEIPT-022）：「知道了」只收起提示，
      // 不解除对同一批批次的防重复限制——这次加时可能已经生效，同一批仍在等待时
      // 再点会多加一次。锁随记录保留（hidden），再点加时时重新显示原因行；锁定的
      // 批次都不再等待或换代收尾时才解除。
      var lockedExtend = state.actionFaults.find(function (fault) {
        return fault.action === "extend" && fault.locked === true
          && faultKeyOf(fault.sessionId, fault.action, fault.batchId, fault.questionId) === key;
      });
      if (lockedExtend !== undefined) {
        state.actionFaults = state.actionFaults.map(function (fault) {
          return fault === lockedExtend ? Object.assign({}, fault, { hidden: true }) : fault;
        });
        persistAskState();
        notify();
        return;
      }
      var kept = state.actionFaults.filter(function (fault) {
        return faultKeyOf(fault.sessionId, fault.action, fault.batchId, fault.questionId) !== key;
      });
      if (kept.length === state.actionFaults.length) return;
      state.actionFaults = kept;
      persistAskState();
      notify();
    },
    /** 面板收起/展开（设计 §4.3）：收起把该会话当前在场批次记进收起集合（持久
     * sessionStorage，跨刷新/重连/切换会话恢复；新批次不在集合＝不继承收起）；
     * 展开清空该会话全部在场批次的收起位。面板折叠时条目不渲染、载体可撤，不
     * 抢焦点。收起只改显示——草稿/选中项留在记录里（ASK-COLLAPSE-DRAFT-01），
     * 展开或刷新后由模型还原；未决操作的等待显示同样只按已过时长恢复。例外是
     * 成功确认行：收起即清掉，再展开不回来、不补播（设计 §3.2）。 */
    togglePanel: function (sessionId, collapse) {
      var batches = new Set();
      state.items.forEach(function (it) {
        if ((typeof it.sessionId === "string" ? it.sessionId : "") === sessionId) batches.add(it.batchId);
      });
      batches.forEach(function (batchId) {
        if (collapse) collapsedBatches.add(batchId);
        else collapsedBatches.delete(batchId);
      });
      if (collapse) dropConfirmationsOfSession(sessionId);
      persistAskState();
      state.panelCollapsedBySession[sessionId] = panelCollapsed(sessionId);
      notify();
    },
    /** 草稿读取（ASK-COLLAPSE-DRAFT-01，设计 §4.3）：AskItem 初始化按会话/
     * 批次/题身份取回 {selected:[序号], custom, draft}；无记录返回 null（初始
     * 无选择、不默认选推荐项）。 */
    draftOf: function (item) {
      if (item === null || typeof item !== "object") return null;
      return draftsByIdentity.get(draftKeyOf(
        typeof item.sessionId === "string" ? item.sessionId : "",
        typeof item.batchId === "string" ? item.batchId : "",
        typeof item.questionId === "string" ? item.questionId : "")) ?? null;
    },
    /** 草稿写回（AskItem 每次选择/文本变化调用）：只记实际选中项与原文——
     * 未选中的草稿不参与提交（有效性仍由 AskItem 现算），IME 组合临时态不进
     * 记录（不恢复为待提交）。 */
    noteDraft: function (item, patch) {
      if (item === null || typeof item !== "object" || patch === null || typeof patch !== "object") return;
      var key = draftKeyOf(
        typeof item.sessionId === "string" ? item.sessionId : "",
        typeof item.batchId === "string" ? item.batchId : "",
        typeof item.questionId === "string" ? item.questionId : "");
      var entry = draftsByIdentity.get(key) ?? { selected: [], custom: false, draft: "" };
      var next = {
        selected: Array.isArray(patch.selected) ? patch.selected.slice() : entry.selected,
        custom: typeof patch.custom === "boolean" ? patch.custom : entry.custom,
        draft: typeof patch.draft === "string" ? patch.draft : entry.draft
      };
      draftsByIdentity.set(key, next);
      persistAskState();
    }
  };

  return {
    store: {
      subscribe: function (listener) {
        listeners.add(listener);
        return function () { listeners.delete(listener); };
      },
      getSnapshot: function () { return state; }
    },
    actions: actions,
    locale: localeService,
    /** uiSession 待回答域接线（设计 §4.3，wireAskPanel 调用）：注入域后每次成
     * 功读取按每会话面貌发布/撤下载体；域缺席时（uiSession 服务不在本客户端）
     * 不传（null），载体同步静默降级。 */
    bindDomain: function (domain) {
      askDomain = domain;
      state.assemblyUnavailable = false;
    },
    unbindDomain: function () {
      askDomain = null;
      withdrawAllCarriers();
    },
    /** 面板装配不可用旗标（设计 §4.3 ask.unavailable 触发段①）：uiSession 服务
     * 或 composer 链槽注入失败时置位（无渲染面时不可见，登记为限制）。 */
    setAssemblyUnavailable: function (unavailable) {
      state.assemblyUnavailable = unavailable === true;
      notify();
    },
    dispose: function () {
      // 卸载推进代数：卸载前在途的状态回执（成功或失败）零写入；卸载后
      // 监听已清、界面不再消费快照。观察集的三个来源与在途回执登记、延后移出
      // 集合一并清（内存态，不跨组件生命周期重发）。
      lifecycle += 1;
      if (timer !== null) window.clearInterval(timer);
      clearDisplayTimer();
      settledReceipts.clear();
      withdrawAllCarriers();
      watchSessions.clear();
      panelSessions.clear();
      receiptSessions.clear();
      retireAfterRead.clear();
      pendingReceipts.clear();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      if (unsubscribeLocale !== null) unsubscribeLocale();
      unsubscribe();
      listeners.clear();
    }
  };
}

/** 待答面板的自有样式（只引用定义表内的别名 token，check-alias-tokens 把关）。
 *  视觉隐藏类 `.ats-ask-sr`（ASK-ANNOUNCE-01）只用几何裁剪，不引用任何颜色——
 *  T14 颜色守卫（test/two-planes.test.mjs）与别名 token 检查同判。
 *
 *  VIS-INPUT-01：字号与命中区按档分开处理——待答输入（textarea）默认 16px
 *  安全档（<16px 时 iOS Safari 聚焦会自动放大页面），仅细指针且可悬停环境降
 *  13px（媒体块置于基础规则之后）；交互控件 24px 辅助档，提交与不答同排
 *  44px 操作档（VIS-ACTION-TIER-01）。页面缩放不设限：本包不加 viewport 的
 *  maximum-scale/user-scalable 限制（禁缩放不是放大命中区的替代手段）。
 */
var ASK_CSS = ""
  // 面板容器（设计 §4.3，本轮）：随会话渲染在对话流内（conversation.input.dock
  // 独立槽的会话视图），不再是固定浮窗——宽度随槽容器（max-width 钳制长题行的
  // 可读宽度），高度自适应；多题时整页自然滚动，面板不再内部滚动
  //（ASK-PANEL-READABILITY-022：60vh 内滚会把后一题的提交行藏在滚动条以下）；
  // 空态收尾（ask.empty）同一容器内显示。
  + ".ats-ask-panel{width:100%;max-width:680px;"
  + "box-sizing:border-box;padding:12px;"
  + "border:.5px solid var(--dsw-alias-border-l4);border-radius:12px;"
  + "background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);"
  + "font-size:13px;line-height:1.5}"
  // 标题行（需求 5.7.7）：可操作标题（收起/展开按钮）＋摘要＋加时——常驻，
  // 收起时仍是唯一的组内状态入口；摘要只显正数。
  + ".ats-ask-headrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 8px}"
  + ".ats-ask-title{font-size:12px;color:var(--dsw-alias-label-secondary);"
  + "background:none;border:none;cursor:pointer;font-weight:600;padding:0;"
  + "min-height:24px;box-sizing:border-box}"
  + ".ats-ask-summary{font-size:12px;color:var(--dsw-alias-label-secondary)}"
  + ".ats-ask-summary[data-late='true']{color:var(--dsw-alias-state-warn-primary)}"
  + ".ats-ask-empty{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px}"
  + ".ats-ask-extend{position:relative;background:none;border:.5px solid "
  + "var(--dsw-alias-border-l4);border-radius:8px;cursor:pointer;"
  + "color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;"
  + "padding:2px 12px;min-height:24px;box-sizing:border-box}"
  + ".ats-ask-q{padding:6px 0}"
  // 题间分隔（ASK-PANEL-READABILITY-022）：相邻两题之间一条分隔线——「还有题」
  // 由标题摘要计数、题间分隔与 aria-setsize 三者承载，不加可见题位行。
  + ".ats-ask-q + .ats-ask-q{border-top:.5px solid var(--dsw-alias-border-l4);margin-top:6px;padding-top:10px}"
  + ".ats-ask-text{margin:0 0 6px}"
  + ".ats-ask-opts{display:flex;flex-direction:column;gap:4px;margin-bottom:6px}"
  + ".ats-ask-opt{display:flex;align-items:flex-start;gap:8px;text-align:left;"
  + "border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;background:none;"
  + "color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;font-size:13px;"
  + "padding:6px 8px;min-height:24px;box-sizing:border-box}"
  // VIS-HOVER-01：作答项（预设选项）真实指针悬停规则——背景亮起与选中态同
  // 色但选中另带 brand 描边（区分不靠唯一颜色）；触摸屏点按的瞬时悬停不残留
  // 语义（背景变化是提示不是状态）。
  + ".ats-ask-opt:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}"
  + ".ats-ask-opt[data-selected='true']{background:var(--dsw-alias-interactive-bg-hover);"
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
  + ".ats-ask-custom[data-selected='true']{background:var(--dsw-alias-interactive-bg-hover);"
  + "border-color:var(--dsw-alias-brand-primary)}"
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
  // 操作结果行（需求 4.2.5；ASK-ACTION-FEEDBACK-01 设计 §3.8）：流内元素，不用浮层。
  // 失败类行沿用错误色；核对仍不明与成功确认是中性提示，经 data-tone='neutral' 用
  // 次要文字色。锁定的呈现：在途锁在静默阶段外观与可用态相同（避免闪现）；等待
  // 阶段起被锁的按钮带 data-locked='waiting'（被点击的那个另出等待图标），提示阶段
  // 出提示行（行落在状态格里，见下）；转档后保持锁定的行不会自行解除，按钮带
  // data-locked='stopped'。两种标注同样降为半透明并显示禁用光标——只改不透明度与
  // 光标，不改尺寸；样式表里没有随 aria-disabled 的声明。
  + ".ats-ask-note{margin:4px 0;font-size:12px}"
  + ".ats-ask-note[data-tone='neutral']{color:var(--dsw-alias-label-secondary)}"
  + ".ats-ask-submit[data-locked='stopped'],.ats-ask-skip[data-locked='stopped']"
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
  + ".ats-ask-row{display:flex;align-items:center;gap:8px}"
  + ".ats-ask-submit{position:relative;border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;"
  + "background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-layer-3);"
  // VIS-ACTION-TIER-01：44px 操作档（提交）——与「不答」同排同高；主次差
  // 异只走底色与描边。
  + "cursor:pointer;font:inherit;font-size:13px;padding:4px 12px;"
  + "min-height:44px;box-sizing:border-box}"
  // VIS-ACTION-TIER-01：44px 操作档（不答）——与提交同排同高，不以缩小提交
  // 点击区换取外观一致（同档抬升）；差异只走底色与描边。
  + ".ats-ask-skip{position:relative;border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;"
  + "background:none;color:var(--dsw-alias-label-secondary);cursor:pointer;"
  + "font:inherit;font-size:13px;padding:4px 12px;min-height:44px;box-sizing:border-box}"
  // 等待反馈（ASK-ACTION-FEEDBACK-01 设计 §3.8）：三个按钮相对定位，等待图标绝对
  // 定位在按钮的起始内边距（12 px）里——10 px 环、距内缘 1 px、垂直居中，不占流内
  // 宽度；标签外面包一层不换行的文字节点。静默、等待、提示三个阶段之间按钮的
  // 宽度、高度、内边距与标签位置都不变。图标用当前文字色；旋转只在用户没有要求
  // 减少动态效果时运行。
  + ".ats-ask-label{white-space:nowrap}"
  + ".ats-ask-wait{position:absolute;left:1px;top:50%;width:10px;height:10px;"
  + "margin-top:-5px;box-sizing:border-box;border:1.5px solid currentColor;"
  + "border-right-color:transparent;border-radius:50%}"
  + "@media (prefers-reduced-motion:no-preference){.ats-ask-wait{"
  + "animation:ats-ask-wait-spin .8s linear infinite}}"
  + "@keyframes ats-ask-wait-spin{to{transform:rotate(360deg)}}"
  + ".ats-ask-left{margin-left:auto;color:var(--dsw-alias-label-secondary);font-size:12px;"
  + "display:inline-flex;align-items:center;gap:8px}"
  + ".ats-ask-expired{color:var(--dsw-alias-state-warn-primary);font-size:12px}"
  // 可补答标记（需求 5.7.7）：文字徽标＋说明行——区分不靠唯一颜色（文字自足）。
  + ".ats-ask-late{border:.5px solid var(--dsw-alias-border-l4);border-radius:6px;"
  + "padding:1px 6px;font-size:12px;color:var(--dsw-alias-label-secondary)}"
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

/** 样式注入（一次；id 防重；headless 守卫——无 DOM 环境不碰 document）。 */
function injectAskStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById("ats-ask-styles") !== null) return;
  var element = document.createElement("style");
  element.id = "ats-ask-styles";
  element.textContent = ASK_CSS;
  document.head.appendChild(element);
}

/**
 * 单题组件（需求 §4.2.1–4.2.4）：预设选项与「自定义回答」并列作答，各自独立选中；
 * 单选互斥、多选可组合，未选中的自定义草稿不进提交；无有效答案时禁用提交并就近
 * 说明原因。剩余秒数（`expiresAt` 按宿主 `serverNow` 校准时差后本地走秒，仅显示用）。
 *
 * 组合期提交限制（ASK-IME-SUBMIT-01＋ASK-COMPOSITION-GESTURE，需求 §4.2.4 组
 * 合期行）：输入法组合期间整题禁提交——平台层原生 disabled 拦住鼠标/触屏/键盘
 * 三入口（与既有 `!valid` 禁用同形态：不可聚焦、不派发 click/键激活）；`submit()`
 * 入口再复查两个组合位。composingRef（当前组合位）承接程序化点击（对 disabled
 * 元素直接 dispatchEvent/click() 的合成路径）与 compositionstart 到下一次渲染之
 * 间微窗口内的残余；gestureComposingRef（手势组合位）拦迟到提交——组合期按下
 * 提交按钮，按下使输入框失焦，blur 复位当前组合位、按钮重新可用后，同一手势抬
 * 起才派发 click。一次手势开始时的组合状态决定该次提交是否被拒，同一手势内的
 * blur/compositionend 不使其获准（组合状态在按钮 pointerdown 时抄录，时序先于
 * mousedown→blur；手势结束即清位，中断手势不留残留，见组件内手势组合位注释）。
 * 客户端不存在 Enter/快捷键提交路径（textarea 的 Enter 是换行），键盘面由「平台
 * 层拦截＋离开输入框即结束组合」结构性覆盖。被拒动作当场终结、不排队补发（无延
 * 迟提交队列或意图标记），保留草稿与已选项；compositionend 后按有效性恢复启用，
 * 等待一次新的明确提交。「不答」不受组合影响（仅既有 busy 拦截）；服务端校验零
 * 改动。
 */
/** 在途登记所处阶段（ASK-ACTION-FEEDBACK-01 设计 §3.3）：quiet——不足等待图标时点，
 *  按钮外观与可用态相同；waiting——按钮内出等待图标；hint——出中性提示行，等待图标
 *  退场。阶段只由登记的入账时刻与当前时刻决定。 */
function askStageOf(at, now) {
  if (typeof at !== "number") return "quiet";
  var elapsed = now - at;
  if (elapsed < ASK_WAIT_ICON_MS) return "quiet";
  return elapsed < ASK_UNCONFIRMED_HINT_MS ? "waiting" : "hint";
}

/** 核对句（需求 5.7.7 行 864）：只在读取正常、确有一次只读核对在进行时附上。读取
 *  正在失败时没有核对在进行，不写这句——面板的读取失败行（行 842）已经说明连接与
 *  自动重试，不另造「连接恢复后自动核对」的句子。 */
function askCheckingText(t, readFailed) {
  return readFailed === true ? null : t("ask.checking");
}

/** 把可选的核对句接在事实句后：读取失败时不留下多余空格。 */
function askWithChecking(lead, t, readFailed) {
  var checking = askCheckingText(t, readFailed);
  return checking === null ? lead : lead + " " + checking;
}

/** 「知道了」按钮（名单行与可消除的故障行共用，设计 §4.11）：点击先执行消除，再把
 *  焦点交给面板标题按钮（见 askRefocusPanelTitle）。 */
function askDismissButton(t, titleId, dismiss) {
  return React.createElement("button", {
    type: "button", className: "ats-ask-dismiss",
    onClick: function (event) {
      dismiss();
      askRefocusPanelTitle(titleId, event);
    }
  }, t("ask.dismissLost"));
}

/** 「知道了」关闭结果行后的焦点落位（ASK-FEEDBACK-ACCESS-01）：焦点在这颗按钮上时
 *  （键盘激活，或点按后浏览器把焦点给了按钮），行随这次点击卸载后焦点会落回页面；
 *  关闭前先把焦点交给面板标题按钮——仍在面板里，可继续处理其余的题。焦点不在
 *  按钮上（触屏、不把焦点给按钮的浏览器）时不抢焦点。标题不可聚焦时不动。 */
function askRefocusPanelTitle(titleId, event) {
  if (typeof document === "undefined") return;
  var node = event !== undefined && event !== null ? event.currentTarget : undefined;
  if (node === undefined || node === null || document.activeElement !== node) return;
  var title = typeof document.getElementById === "function" ? document.getElementById(titleId) : null;
  if (title !== null && title !== undefined && typeof title.focus === "function") title.focus();
}

/** 「无法确认……」句的动作分键。 */
function askUnconfirmedKey(action) {
  return action === "ignore" ? "ask.ignoreFailed"
    : action === "extend" ? "ask.extendFailed" : "ask.callFailed";
}

/** 按钮内的等待图标（等待阶段才有）：对辅助技术隐藏，旋转与否由样式表按用户的
 *  动态效果偏好决定。 */
function askWaitIcon(waiting) {
  return waiting ? React.createElement("span", { className: "ats-ask-wait", "aria-hidden": "true" }) : null;
}

/** 动作故障行的事实句（面板与结果播报共用）：明确拒绝按动作分句，带已知原因键的
 *  翻译句或服务端原文（加时恒附「请查看刷新后的剩余时间。」）；其余各档一句。重试句
 *  由面板按重试判据另拼，不在这里。 */
function askFaultLeadText(fault, t, orphan) {
  if (fault.kind === "rejected") {
    if (fault.action === "extend") {
      return t("ask.extendRejected") + (fault.reasonText ? " " + fault.reasonText : "")
        + " " + t("ask.extendRejectedRefresh");
    }
    var reason = ASK_ANSWER_REJECTION_KEYS[fault.reasonKey] !== undefined
      ? " " + t(ASK_ANSWER_REJECTION_KEYS[fault.reasonKey])
      : fault.reasonText ? " " + fault.reasonText : "";
    return t(fault.action === "ignore" ? "ask.ignoreRejected" : "ask.answerRejected") + reason;
  }
  if (fault.kind === "no-waiting") return t("ask.extendNoWaiting");
  if (fault.kind === "not-sent") {
    return t(fault.action === "answer" ? "ask.notSent.answer"
      : fault.action === "ignore" ? "ask.notSent.ignore" : "ask.notSent.extend");
  }
  var lead = t(askUnconfirmedKey(fault.action));
  // 题已离场的未确认行带上题干作辨认锚（设计 §3.5）；题仍在列表时题干就在上方。
  return orphan && typeof fault.question === "string" && fault.question !== ""
    ? lead + " · " + fault.question : lead;
}

/** 某会话此刻可见的结果行（设计 §3.2–§3.5，与面板同判）：成功确认行、提示阶段的
 *  在途（题已离场的孤儿行带题干）、成行的故障、未送达与丢失名单行。与面板一致：
 *  在途期间不另出未确认／未发出故障，本题有新的尝试在途时旧行让位。每行带键与
 *  文本，供播报比较。 */
function askSessionResultRows(state, sessionId, t, now) {
  var rows = [];
  var items = Array.isArray(state.items) ? state.items : [];
  // 该会话读取失败期间没有核对在进行，提示行不附核对句（与面板同判）。
  var offline = ((state.readFailedBySession ?? {})[sessionId]) === true;
  var pendingByQuestion = state.pendingByQuestion ?? {};
  (Array.isArray(state.askConfirmations) ? state.askConfirmations : []).forEach(function (confirmation) {
    if (confirmation.sessionId !== sessionId) return;
    rows.push({
      key: "submitted:" + confirmation.operationId,
      text: t(confirmation.action === "ignore" ? "ask.skipped" : "ask.submitted")
    });
  });
  Object.keys(pendingByQuestion).forEach(function (key) {
    var entry = pendingByQuestion[key];
    if (entry === null || typeof entry !== "object" || entry.settled === true) return;
    var parts = key.split("\u0000");
    if (parts[0] !== sessionId || askStageOf(entry.at, now) !== "hint") return;
    var orphan = !items.some(function (it) {
      return (typeof it.sessionId === "string" ? it.sessionId : "") === sessionId
        && it.batchId === parts[1] && it.questionId === parts[2];
    });
    var question = orphan && typeof entry.question === "string" && entry.question !== ""
      ? " · " + entry.question : "";
    rows.push({
      key: "checking:" + entry.operationId,
      text: askWithChecking(t(askUnconfirmedKey(entry.action)) + question, t, offline)
    });
  });
  var extendOperationId = (state.pendingExtendBySession ?? {})[sessionId];
  if (typeof extendOperationId === "string"
    && askStageOf((state.pendingAtByOp ?? {})[extendOperationId], now) === "hint") {
    rows.push({ key: "checking:extend:" + extendOperationId, text: askWithChecking(t("ask.extendFailed"), t, offline) });
  }
  (Array.isArray(state.actionFaults) ? state.actionFaults : []).forEach(function (fault) {
    var sid = typeof fault.sessionId === "string" ? fault.sessionId : "";
    if (sid !== sessionId) return;
    // 被「知道了」收起的加时锁定行不成行、不播报（ASK-ACTION-RECEIPT-022）。
    if (fault.hidden === true) return;
    if (fault.action === "extend") {
      if ((fault.kind === "unconfirmed" || fault.kind === "not-sent") && typeof extendOperationId === "string") return;
    } else if (typeof fault.batchId === "string" && typeof fault.questionId === "string") {
      var inFlight = pendingByQuestion[draftKeyOf(sid, fault.batchId, fault.questionId)];
      if (inFlight !== undefined && inFlight.settled !== true) return;
    }
    rows.push({
      key: "fault:" + fault.action + ":" + (fault.batchId ?? "") + "/" + (fault.questionId ?? ""),
      text: askFaultLeadText(fault, t, fault.kind === "unconfirmed"
        && typeof fault.batchId === "string" && typeof fault.questionId === "string"
        && !items.some(function (it) {
          return (typeof it.sessionId === "string" ? it.sessionId : "") === sid
            && it.batchId === fault.batchId && it.questionId === fault.questionId;
        }))
    });
  });
  // 未送达与丢失名单行（需求 5.7.7：结果须辅助技术可辨认）：与面板同判——缺
  // sessionId 的条目每个会话面板都显示。播报取行首的事实句与题干；出路句与
  // 「知道了」留在面板上读。
  (Array.isArray(state.undelivered) ? state.undelivered : []).forEach(function (und) {
    if (typeof und.sessionId === "string" && und.sessionId !== sessionId) return;
    rows.push({
      key: "gone:" + und.batchId + "/" + und.questionId,
      text: askListRowText(t("ask.gone"), und.question)
    });
  });
  (Array.isArray(state.lostAnswers) ? state.lostAnswers : []).forEach(function (lostEntry) {
    if (typeof lostEntry.sessionId === "string" && lostEntry.sessionId !== sessionId) return;
    rows.push({
      key: "lost:" + lostEntry.batchId + "/" + lostEntry.questionId,
      text: askListRowText(t(lostEntry.kind === "ignore" ? "ask.lostIgnore" : "ask.lostAnswer"), lostEntry.question)
    });
  });
  return rows;
}

/** 名单行的播报文本：事实句，题干在场时以「 · 」相接——与面板行的行首同文。 */
function askListRowText(lead, question) {
  return typeof question === "string" && question !== "" ? lead + " · " + question : lead;
}

/** 结果播报同步（设计 §3.6）：算出各会话此刻可见的结果行，与上一轮相比——新出现或
 *  文本变化的行才播报（每轮取前 3 条新行、以空格相接，与 021 同一口径），已在场的行
 *  不重播。构造期（seedOnly）只把已在
 *  场的行记入已知行集、不补播——随页签记录恢复的行与载入即在场的行不播。返回这一轮
 *  的行集（会话＋行键 → 文本），供下一轮比较。 */
function syncResultAnnounce(state, seen, seedOnly, locale) {
  var t = askTranslator(state.uiLang, locale);
  var now = Date.now();
  var sessions = new Set();
  (Array.isArray(state.askConfirmations) ? state.askConfirmations : []).forEach(function (confirmation) {
    sessions.add(confirmation.sessionId);
  });
  Object.keys(state.pendingByQuestion ?? {}).forEach(function (key) {
    sessions.add(key.slice(0, key.indexOf("\u0000")));
  });
  Object.keys(state.pendingExtendBySession ?? {}).forEach(function (sid) { sessions.add(sid); });
  (Array.isArray(state.actionFaults) ? state.actionFaults : []).forEach(function (fault) {
    sessions.add(typeof fault.sessionId === "string" ? fault.sessionId : "");
  });
  Object.keys(state.resultAnnounce ?? {}).forEach(function (sid) { sessions.add(sid); });
  ["undelivered", "lostAnswers"].forEach(function (listName) {
    (Array.isArray(state[listName]) ? state[listName] : []).forEach(function (entry) {
      if (typeof entry.sessionId === "string") sessions.add(entry.sessionId);
    });
  });
  var next = {};
  var announce = state.resultAnnounce ?? {};
  var changed = false;
  sessions.forEach(function (sid) {
    var rows = askSessionResultRows(state, sid, t, now);
    var fresh = [];
    rows.forEach(function (row) {
      var id = sid + "\u0000" + row.key;
      var prev = seen === null ? undefined : seen[id];
      if (prev !== undefined && (prev.text === null || prev.text === row.text)) return;
      if (prev === undefined && seedOnly) return;
      fresh.push(row);
    });
    if (!seedOnly && fresh.length > 0) {
      var base = announce[sid] ?? { text: "", seq: 0 };
      announce = Object.assign({}, announce, { [sid]: {
        // 与 021 同一口径：每轮取前 3 条新行、以空格相接一次播报。
        text: fresh.slice(0, 3).map(function (row) { return row.text; }).join(" "), seq: base.seq + 1
      } });
      changed = true;
    }
    rows.forEach(function (row) {
      var id = sid + "\u0000" + row.key;
      var prev = seen === null ? undefined : seen[id];
      next[id] = { text: prev === undefined && seedOnly ? null : row.text };
    });
  });
  if (changed) state.resultAnnounce = announce;
  return next;
}

function AskItem(props) {
  var item = props.item;
  var t = props.t;
  var ask = props.ask;
  var multi = item.multiSelect === true;
  // 选择状态（需求 §4.2.1）：预设项集合 + 自定义项独立选中位。单选（multiSelect
  // 缺省 false）点任一项是**替换**并清自定义选中；多选各自切换、互不清除——
  // 与原生 user-questions 的 choose() 同语义。预设项以题内选项序号为身份
  // （RA-OPTION-IDENTITY）：options 顺序由服务端接单冻结副本提供、跨轮询稳定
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
    // 模型侧草稿还原（ASK-COLLAPSE-DRAFT-01，设计 §4.3）：初始选择从会话模型
    // 取回（收起卸子树、切换会话或刷新后不丢）；模型无记录或替身环境（测试传
    // 骨架 ask）时按初始无选择（不默认选推荐项）。useReducer 只认首次实参。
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
  // 自定义草稿（需求 §4.2.2）：文本随会话模型保存（ASK-COLLAPSE-DRAFT-01：收起/切换会话/刷新后由记录还原）——取消选择不清空草稿，未选中的
  // 草稿不参与提交；再次点击输入框或输入非空白文本时重新选中。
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
  // 忙碌位只作同一事件循环内的重入保护：回执往返期的锁定与等待反馈由模型发布的
  // 在途索引驱动（ASK-ACTION-FEEDBACK-01），ref 变化不触发渲染，rerender() 由
  // 动作入口与回调各自触发一次。
  // 锁定（设计 §3.4）：在途登记、成功后题卡离场前的保持、转档后保持锁定的未确认
  // 故障都经模型的锁定索引表达。不用原生 disabled——原生禁用会让已聚焦的按钮
  // 失焦；按钮保持可聚焦，点击由 submit()／skip() 复查拒绝。
  var lockOpId = props.pendingOp !== undefined && props.pendingOp !== null
    ? props.pendingOp.operationId : (props.lockOpId ?? null);
  var stoppedLocked = (props.pendingOp === undefined || props.pendingOp === null) && lockOpId !== null;
  // data-pending 只标在途且未结算的本按钮动作（与等待属性同一判据）：互斥锁住的
  // 另一个按钮只带 aria-disabled；成功后保持到题卡离场的锁定、转档后停止核对的锁定
  // 都不再是在途，不带 data-pending（后者以 data-locked 标注）。
  var pendingHere = props.pendingOp !== undefined && props.pendingOp !== null
    && props.pendingOp.settled !== true;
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
  function endComposition() {
    composingRef.current = false;
    setComposing(false);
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
  // 本地走秒（需求 §4.3「倒计时继续运行」）：显示层每秒自跳一格，**不依赖轮询返回**——
  // 轮询挂起（宿主忙、RPC 排队）时读数照走，不再冻结在最后一次成功轮询的值上；
  // 服务端期限仍是权威，`skew` 校准在每轮成功轮询后自校。后台标签的浏览器
  // 节流只降低刷新密度，不破坏正确性（文本每次重渲都按 Date.now() 现算）。
  React.useEffect(function () {
    var ticker = window.setInterval(function () {
      rerender(function (n) { return n + 1; });
    }, 1000);
    return function () { window.clearInterval(ticker); };
  }, []);
  var skew = props.serverNow === 0 ? 0 : props.serverNow - props.fetchedAt;
  // 倒计时仅显示用（需求 §4.3/5.7.7）：服务端期限为权威，本地按 serverNow 校准
  // 的钟走秒；{时间} 取真实剩余时长（本地化秒读数），缺值不填 0。三种显示：
  // 在窗 → 「还剩 {时间}」；已过窗（可补答）→ 不再给剩余读数（「可补答」标记
  // ＋「等待已结束，仍可作答」说明行，5.7.7）；状态读取失败但仍有缓存 → 期限
  // 属「上次确认」（deadline.last），没有可靠期限（从未同步成功/无期限值）→
  // 「截止时间未确认」——不以本地猜的钟冒充服务端事实。
  var deadlineNode = null;
  if (item.expiresAt !== undefined && item.expiresAt !== null && Number.isFinite(item.expiresAt)) {
    var leftMs = item.expiresAt - (Date.now() + skew);
    var inWindow = item.phase !== "expired" && leftMs > 0;
    if (props.stateStale === true) {
      // 读取失败（stale，设计 §4.4／§5.1）：期限显示「上次确认的截止时间」，
      // 不按缓存时间跑倒计时——缓存数字不作实时读数（需求 §5.7.7）。
      deadlineNode = React.createElement("span", {
        className: "ats-ask-left ats-ask-expired"
      }, t("ask.deadline.last").replace("{截止时间}", formatDeadline(item.expiresAt, props.langTag)));
    } else if (inWindow) {
      // 需求 5.7.7（行 809）：仍在等待时倒计时与**可查看的截止时刻**并排——
      // {时间} 真实剩余，{截止时间} 当前批次实际截止时间（界面语言＋本地时区）。
      deadlineNode = React.createElement("span", {
        className: "ats-ask-left"
      },
        React.createElement("span", { className: "ats-ask-remaining" },
          t("ask.deadline").replace("{时间}", formatSeconds(leftMs, t))),
        React.createElement("span", { className: "ats-ask-deadline-at" },
          t("ask.deadlineAt").replace("{截止时间}", formatDeadline(item.expiresAt, props.langTag))));
    } else {
      deadlineNode = React.createElement("span", { className: "ats-ask-left ats-ask-expired" },
        React.createElement("span", { className: "ats-ask-late" }, t("ask.item.late")),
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
    if (busyRef.current || composingRef.current || gestureComposingRef.current || !valid
      || lockOpId !== null) return;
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
    if (busyRef.current || lockOpId !== null) return;
    busyRef.current = true;
    rerender(function (n) { return n + 1; });
    ask.actions.ignore(item, function () {
      busyRef.current = false;
      rerender(function (n) { return n + 1; });
    });
  }
  // 尝试位（设计 §4.1）：disabled 按钮不派发用户事件，pointerdown 落到外层行上；按
  // 坐标用 elementFromPoint 查几何命中（与事件 target 无关——触屏与鼠标同形），
  // 命中提交按钮或其子孙时才算一次「尝试提交」。只在按钮确因答案无效而禁用时
  // 记：组合期、busy、状态未核实、在途锁的禁用都不是尝试提交无效答案（在途题的
  // 答案本来有效，审查注意 2）。
  function noteAttempt(event) {
    if (attempted || valid || composingRef.current || busyRef.current
      || props.stateUnverified === true || lockOpId !== null) return;
    if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return;
    if (!Number.isFinite(event?.clientX) || !Number.isFinite(event?.clientY)) return;
    var hit = document.elementFromPoint(event.clientX, event.clientY);
    var button = hit !== null && hit !== undefined && typeof hit.closest === "function"
      ? hit.closest(".ats-ask-submit") : null;
    if (button !== null && button !== undefined) setAttempted(true);
  }
  // 「尝试过」位的第三个来源（设计 §4.1）：服务端明确拒绝了本题的**作答**
  //（面板传入 answerRejected）——题内 aria-invalid 置真、持续到选择变化（原因句
  // 由面板顶的 ask.answerRejected 行承载）。「不答」被拒不进本位（attempted 只由
  // 提交答案置位）。以 answerRejected 的翻转作为 effect 依赖：用户随后改变选择
  // 复位 attempted 后，同一拒绝不会再次置位。
  var answerRejected = props.answerRejected === true;
  React.useEffect(function () {
    if (answerRejected) setAttempted(true);
  }, [answerRejected]);
  // 焦点落定（设计 §4.1／§6）：题落定卸载时，若焦点在本题内，由父级移到下一题的
  // 第一个选项按钮；无下一题移到面板标题。题因其他原因卸载（收起、切换会话——
  // 题仍在列表里）不动焦点。本题只负责记录「焦点是否在本题内」并在卸载清理时
  // 上报一次：布尔由根节点 onFocus／onBlur(relatedTarget) 在组件存活期间维护；
  // 被动 effect 的清理在 DOM 移除之后才跑，那时 activeElement 已是 body，不能
  // 到清理时再读。onBlur 三分支：relatedTarget 非空 → 焦点去了别处，置 false；
  // relatedTarget 为空且 document.hasFocus() 为真（窗口仍聚焦）→ 置 false；
  // relatedTarget 为空且窗口失焦 → 保持 true（「焦点在窗口外」视同仍在：窗口
  // 重新聚焦后，落定按「移焦到下一题」处理——§9.3 登记的已知行为）。
  var focusWithinRef = React.useRef(false);
  var focusKey = draftKeyOf(
    typeof item.sessionId === "string" ? item.sessionId : "", item.batchId, item.questionId);
  React.useEffect(function () {
    return function () {
      if (focusWithinRef.current && typeof props.onFocusLostOnUnmount === "function") {
        props.onFocusLostOnUnmount(focusKey);
      }
    };
  }, []);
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
      // 第一个选项是焦点落定的目标：节点经 ref 回调登记给父级（卸载时以 null 注销）。
      ref: index === 0 && typeof props.registerFirstOption === "function"
        ? function (node) { props.registerFirstOption(focusKey, node); } : undefined,
      onClick: function () { dispatch({ type: "preset", index: index, multiSelect: multi }); }
    },
      React.createElement("span", { className: "ats-ask-mark", "aria-hidden": "true" }),
      React.createElement("span", { className: "ats-ask-optbody" },
        React.createElement("span", { className: "ats-ask-optlabel" }, option.label),
        typeof option.description === "string" && option.description !== ""
          ? React.createElement("span", { className: "ats-ask-optdesc" }, option.description)
          : null));
  });
  // data-composing 是浏览器探针的组合态锚点（ASK-IME-SUBMIT-01）——探针据此断
  // 言组合期提交钮禁用与 compositionend 后复位，无需猜内部状态。
  // 题组属性（设计 §4.3「多题可发现性」）：role=group＋aria-labelledby 指向题干、
  // aria-posinset／aria-setsize 给读屏题位与总数（不产生可见文字，不加题位行）。
  var pendingOp = props.pendingOp;
  var confirmation = props.confirmation;
  // 结果行（需求 4.2.5；设计 §3.2、§3.3）：在途满 ASK_UNCONFIRMED_HINT_MS 才出中性
  // 提示行——分动作「无法确认……」＋「正在核对结果。」，等待图标随之退场；成功后
  // 出确认行。同一时刻只出一行：成功的确认行替换提示行。题干就在上方，不重复拼。
  var stage = pendingOp !== undefined && pendingOp !== null && pendingOp.settled !== true
    ? askStageOf(pendingOp.at, Date.now()) : "quiet";
  var waiting = stage === "waiting";
  var hasConfirmation = confirmation !== undefined && confirmation !== null;
  var noteKind = hasConfirmation ? "submitted" : stage === "hint" ? "checking" : null;
  var pendingNode = noteKind === null ? null
    : React.createElement("p", {
      key: "pending",
      className: "ats-ask-note", id: ids.pending, "data-tone": "neutral",
      "data-note-kind": noteKind, "data-op": hasConfirmation ? confirmation.operationId : pendingOp.operationId,
      ...(noteKind === "checking" ? { role: "status" } : {})
    }, noteKind === "submitted"
      ? t(confirmation.action === "ignore" ? "ask.skipped" : "ask.submitted")
      : askWithChecking(t(askUnconfirmedKey(pendingOp.action)), t, props.stateUnverified === true));
  // 等待反馈只带在被点击的那个按钮上（需求 5.7.7「辅助技术能识别当前动作及等待
  // 状态」）：在途登记是哪个按钮的动作，哪个才出图标与等待属性，也只有它带这次
  // 操作编号的 data-pending；同题被互斥锁住的另一个只带 aria-disabled。两个按钮
  // 都带等待状态时，读屏分不清正在执行的是提交还是不答。
  var pendingSkip = pendingOp !== undefined && pendingOp !== null && pendingOp.action === "ignore";
  var submitWaiting = waiting && !pendingSkip;
  var skipWaiting = waiting && pendingSkip;
  // 锁定的外观（ASK-FEEDBACK-ACCESS-01／ASK-CONNECTION-LOCK-022）：在途从等待阶段起，
  // 被锁的两个按钮都带 data-locked='waiting'——样式表降不透明度并显示禁用光标，
  // 被互斥锁住的另一个按钮不再「看起来能用、点了没反应」；静默阶段外观不变
  //（快速往返不闪变）。转档后停止核对的锁定标 'stopped'。
  var lockMark = stoppedLocked ? "stopped"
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
      // 输入，再谈有效性；未选择档按题型分单选/多选两句。
      t(composing ? "ask.composing" : customBlank ? "ask.needCustom" : multi ? "ask.needAnswerMulti" : "ask.needAnswer"));
  // 按钮的可及说明（设计 §6、§3.9）：结果行（提示行、确认行）与本题的动作故障行
  // （回执行 id 按会话／动作／批次／题四元组拼，不同题不共用）一起经
  // aria-describedby 关联——键盘与读屏用户按锁定或禁用的按钮，仍能取得同一句说明。
  var resultIds = [
    pendingNode !== null ? ids.pending : null,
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
    onFocus: function () { focusWithinRef.current = true; },
    onBlur: function (event) {
      // 三分支见上方焦点落定注释：窗口失焦（relatedTarget 空）不算离开本题。
      if (event?.relatedTarget !== null && event?.relatedTarget !== undefined) {
        focusWithinRef.current = false;
        return;
      }
      if (typeof document !== "undefined" && typeof document.hasFocus === "function"
        && !document.hasFocus()) return;
      focusWithinRef.current = false;
    }
  },
    React.createElement("p", { className: "ats-ask-text", id: questionDomId }, item.question),
    React.createElement("div", {
      className: "ats-ask-opts", role: multi ? "group" : "radiogroup",
      id: ids.opts,
      "aria-labelledby": questionDomId,
      // 选项组的可及名称带上题型档（需求 5.7.7 choiceSingle/choiceMulti）——
      // 读屏在进入选项组时即知「单选」还是「多选」，不必从交互试探。
      "aria-label": t(multi ? "ask.choiceMulti" : "ask.choiceSingle"),
      // 无效说明关联与 aria-invalid（设计 §4.1）：说明行在场即关联；invalid 只在
      // 尝试过且仍无效时标（引导档不标）。
      "aria-describedby": reasonNode !== null ? ids.reason : undefined,
      // 服务端明确拒绝作答时本题置 aria-invalid（设计 §4.1 表；与本地有效性正交：
      // 答案即使有效，拒绝也是服务端对该次提交的事实）。
      "aria-invalid": attempted && (!valid || answerRejected) ? "true" : undefined
    },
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
          onClick: function () {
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
          onClick: customOn,
          onCompositionStart: function () {
            composingRef.current = true;
            setComposing(true);
          },
          onCompositionEnd: endComposition,
          onBlur: endComposition,
          onChange: function (event) {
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
        type: "button", className: "ats-ask-submit", onClick: submit,
        // 手势起点抄录（ASK-COMPOSITION-GESTURE）：pointerdown 先于 mousedown→
        // blur 到达，此处抄录手势开始时的组合状态供 submit() 复查（见上方手势组
        // 合位注释）；只记录、不 preventDefault——失焦照常发生。
        onPointerDown: recordGestureComposing,
        // 平台层拦截（ASK-IME-SUBMIT-01）：组合位与既有 !valid/busy 同为原生
        // disabled——鼠标/触屏/键盘三入口在平台层就不被接受。disabled 只反映当前
        // 组合位：手势中途失焦结束组合后按钮重新可用，同一手势的提交由 submit()
        // 复查手势组合位拒绝。状态未核实（读取失败，需求 5.7.7 submitBlocked）
        // 同样禁用——不凭缓存题目状态提交。在途锁不用原生禁用（设计 §3.4）：改以
        // aria-disabled 表达，标签保持「提交」直到可靠结果到达。
        disabled: !valid || composing || props.stateUnverified === true,
        "aria-disabled": lockOpId !== null ? "true" : undefined,
        "data-pending": submitPending ? props.pendingOp.operationId : undefined,
        "data-locked": lockMark,
        "aria-busy": submitWaiting ? "true" : undefined,
        "data-waiting": submitWaiting ? "true" : undefined,
        "aria-describedby": describedBy === "" ? undefined : describedBy
      }, askWaitIcon(submitWaiting), React.createElement("span", { className: "ats-ask-label" }, t("ask.answer"))),
      React.createElement("button", {
        type: "button", className: "ats-ask-skip", onClick: skip,
        disabled: props.stateUnverified === true,
        "aria-disabled": lockOpId !== null ? "true" : undefined,
        "data-pending": skipPending ? props.pendingOp.operationId : undefined,
        "data-locked": lockMark,
        "aria-busy": skipWaiting ? "true" : undefined,
        "data-waiting": skipWaiting ? "true" : undefined,
        "aria-describedby": skipDescribedBy === "" ? undefined : skipDescribedBy
      }, askWaitIcon(skipWaiting), React.createElement("span", { className: "ats-ask-label" }, t("ask.ignore"))),
      deadlineNode),
    reasonNode,
    // 动作行下的状态格（需求 4.2.5「等待反馈本身不改变按钮尺寸、位置或换行」）：
    // 本题的未确认提示、确认行与故障行都落在这一格，格高由格内隐藏的占位决定——
    // 占位是「提交」「不答」各自的未确认提示原文，格高取较高的一份。锁定、等待
    // 图标、满 7 秒的提示都不增减题卡高度；行比占位高时（窄屏折行）才撑高。
    // 同一时刻只一行：本题有新的尝试在途时面板不传旧故障行。
    // 格内的行依次是：名单行（未送达／丢失，题仍在列表时靠近本题）、故障行、在途
    // 提示行——同一道题的结果都在这一格。
    askHintSlot([...(Array.isArray(props.listNodes) ? props.listNodes : []),
      ...(Array.isArray(props.faultNodes) ? props.faultNodes : []),
      ...(pendingNode === null ? [] : [pendingNode])], [
      t(askUnconfirmedKey("answer")) + " " + t("ask.checking"),
      t(askUnconfirmedKey("ignore")) + " " + t("ask.checking")
    ]));
}

/** 状态格（需求 4.2.5「等待反馈本身不改变按钮尺寸、位置或换行」）：一层网格，占位
 *  与行叠在同一格。每个占位带一份相应动作可能的未确认提示原文（`data-text`，由
 *  样式表的生成内容排版），不可见、对辅助技术隐藏，但照常占高——格高恒为其中
 *  最高的一份，与语言和可用宽度下的折行数一致。满 7 秒的提示行与结果行渲染进
 *  同一格（`nodes`）：行不高于占位时，出现与撤掉都不改题卡或面板条目容器的高度，
 *  题面与按钮不挪位；行比占位高时（窄屏折行）随这条已到达的结果撑高。 */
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

/** 把在场的行 id 拼成 aria-describedby 的值：缺席的位（null、空串）丢弃，没有行可指
 *  时返回空串（调用方据此省略属性）。 */
function askDescribedBy(ids) {
  return ids.filter(function (id) { return typeof id === "string" && id !== ""; }).join(" ");
}

/** 面板级在途行（孤儿在途、加时在途）的 DOM id：按操作编号编码——同一操作的行 id
 *  稳定，按钮的 aria-describedby 与探针都按它找行。 */
function askPendingDomId(operationId) {
  return "ats-ask-pending-" + encodeURIComponent(String(operationId ?? ""));
}

/** 题的 DOM id 族（ASK-QUESTION-ID-AX）：题号进 id 前先 encodeURIComponent——宿主对
 *  题号无字符限制（含 HTML ASCII 空白 SPACE/TAB/LF/FF/CR，探针证实原串往返），
 *  空白直拼会使 aria-labelledby 按 IDREF 分词把 id 拆成多个不存在的引用——选项组
 *  失去可及名称。编码可逆，不同题号不碰撞（"a b"→a%20b、"a\tb"→a%09b）；不能用
 *  「空白统一替换成某字符」——那会让两个题号撞同一 DOM id、第二组挂错题干。
 *  原因行与输入框的 id 用**独立前缀** `ats-ask-r-`／`ats-ask-i-`（设计 §6，审查
 *  M11）：`前缀 + encodeURIComponent(batchId) + "." + encodeURIComponent(questionId)`
 *  ——batchId 由服务端生成、不含 `.`，首个 `.` 即分隔符；不从题干 id 追加后缀，
 *  以免题号 "q-reason" 的题干 id 与题号 "q" 的原因行 id 相撞，aria-describedby／
 *  aria-controls 指到别题的节点。题干 id（`ats-q-批次-题号`）与选项组 id
 *  沿用现状。在途行 id 同形（`ats-ask-p-`）。 */
function askDomIds(item) {
  var question = "ats-q-" + item.batchId + "-" + encodeURIComponent(item.questionId);
  var tail = encodeURIComponent(item.batchId) + "." + encodeURIComponent(item.questionId);
  return {
    question: question, opts: question + "-opts",
    custom: "ats-ask-i-" + tail,
    reason: "ats-ask-r-" + tail,
    pending: "ats-ask-p-" + tail
  };
}

/** 动作故障行的 DOM id（设计 §4.6，审查注意 1）：会话／动作／批次／题四元组各段
 *  编码后拼接——不同题、不同动作、不同会话的故障行不共用 id，题的提交按钮经
 *  aria-describedby 才能指到本题那一行（不是别题的行）。 */
function askFaultDomId(fault) {
  return "ats-ask-fault-" + [fault.sessionId, fault.action, fault.batchId, fault.questionId]
    .map(function (part) { return encodeURIComponent(String(part ?? "")).replace(/-/g, "%2D"); })
    .join("-");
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

/**
 * 会话内待答面板（设计 §4.3／§4.4／§5.1，本轮）：conversation.input.dock 独立槽的
 * 渲染体，随每个会话视图常驻（不依赖待回答聚合赢家——原生审批/提问在场时同样
 * 可操作，ASK-APPROVAL-VISIBILITY-01）。宿主把槽 ownerProps（`{sessionId, session}`
 * 等）摊给 entry；本面板按 `sessionId` 过滤会话域轮询快照（items／lost／
 * undelivered／动作故障／在途登记），同一份轮询喂所有会话视图；读取状态按时钟
 * 基准按**该会话自己**的分册取（readBySession／readFailedBySession／
 * retryArmedBySession）——另一会话的成功或失败不改变本面板的摘要、标题与期限。
 *
 * 每会话读取状态（§5.1）：loading（readBySession 缺席且未失败 → 标题拼
 * ask.loading，无条目不渲染）；fresh（正常渲染、摘要计数）；stale（失败且曾成功
 * → 摘要位 ask.countStale 替代两类计数、条目照旧渲染但提交入口关闭、期限按
 * ask.deadline.last、ask.stateFailed 行按 retryArmed 追加 ask.stateRetrying；无条目
 * 时同样渲染故障行、不显示计数）；unknown（失败且从未成功 → 不渲染面板，有动作
 * 故障／孤儿在途时只渲染故障壳：无标题行、无摘要、无加时按钮）；gone（全部在途
 * 帧证实服务缺席 → ask.unavailable，与 stateFailed 互斥）。ask.countUnknown 不使用
 *（键义是「读取已结束、未报错但题数未核实」，不属失败档）。无题且无故障、不在
 * 延迟撤下窗口时面板不渲染、只留播报区（ASK-PANEL-EMPTY-01）。空态收尾
 *（ask.empty）只在延迟撤下窗口内可见。
 */
function AskPanel(props) {
  var ask = props.ask;
  var state = React.useSyncExternalStore(ask.store.subscribe, ask.store.getSnapshot);
  var t = askTranslator(state.uiLang, ask.locale);
  injectAskStyles();
  // 面板会话登记（设计 §4.3 会话域 state）：挂载即把本会话加入观察集（幂等；
  // 只动集合不动 state，渲染期安全）——poll 由此获得会话域读取的身份。
  if (typeof ask.actions.notePanelSession === "function") {
    ask.actions.notePanelSession(typeof props.sessionId === "string" ? props.sessionId : "");
  }
  // 迟到渲染的回退处理：模型已关（设置关闭/撤下回收）后万一在途渲染到达直接退场，
  // 不开「僵尸面板」。
  if (!state.enabled) return null;
  var sessionKey = typeof props.sessionId === "string" ? props.sessionId : "";
  function inSession(entry) {
    // 名单条目缺 sessionId（历史形态防御）视为全局——所有会话面板都给显示，
    // 不让报错因归属缺失而消失（§4.4 不静默）。
    return typeof entry.sessionId !== "string" || entry.sessionId === sessionKey;
  }
  var items = state.items.filter(function (it) {
    return (typeof it.sessionId === "string" ? it.sessionId : "") === sessionKey;
  });
  var lost = state.lostAnswers.filter(inSession);
  var undelivered = state.undelivered.filter(inSession);
  var collapsed = state.panelCollapsedBySession[sessionKey] === true;
  // 本会话的读取分册（设计 §4.4）：时钟基准与失败标志都只看本会话。手工拼的
  // 快照替身（如 J51 的 makeModel）不含这些字段：缺席视同从未读取、未失败。
  var readState = (state.readBySession ?? {})[sessionKey];
  var readFailed = (state.readFailedBySession ?? {})[sessionKey] === true;
  var retryArmed = (state.retryArmedBySession ?? {})[sessionKey] === true;
  // 两类摘要（需求 5.7.7）：在等＝phase 未过窗且未到**该会话**最近成功帧的服务端
  // 期限（skew 按会话，§4.4）；可补答＝其余条目（过期题仍在面板）。只显正数——
  // 0 不占位；单复数走变体键。stale 时摘要位由 ask.countStale 替代（见下）。
  var serverNow = readState === undefined ? 0 : readState.serverNow;
  // 已答完、只等下一帧离场的题不计入两类计数（ASK-SESSION-DISCOVERY-022）：摘要与
  // 加时按实际待答状态更新，题卡留到下一帧只为承载成功确认行。
  var settledIndex = state.pendingByQuestion ?? {};
  var isSettledHere = function (it) {
    var indexed = settledIndex[draftKeyOf(sessionKey, it.batchId, it.questionId)];
    return indexed !== undefined && indexed !== null && indexed.settled === true;
  };
  var waitingCount = 0;
  var lateCount = 0;
  items.forEach(function (it) {
    if (isSettledHere(it)) return;
    if (it.phase !== "expired" && it.expiresAt > serverNow) waitingCount += 1;
    else lateCount += 1;
  });
  // stale＝失败且曾成功读取（有缓存条目或曾成功读到零题都属本态，§5.1）；
  // unknown＝失败且从未成功。
  var stale = readFailed && readState !== undefined;
  var unknownShell = readFailed && readState === undefined;
  var stateUnverified = readFailed;
  // 动作故障与在途登记的会话归属（§4.3；设计 §4.5）：故障条目带 sessionId——只在
  // 所属会话的面板报；缺 sessionId（历史形态防御）同名单条目视为全局。
  var actionFaults = (Array.isArray(state.actionFaults) ? state.actionFaults : []).filter(inSession);
  var pendingByQuestion = state.pendingByQuestion ?? {};
  var pendingExtendHere = typeof (state.pendingExtendBySession ?? {})[sessionKey] === "string";
  var locks = state.askLocks ?? { byQuestion: {}, bySession: {} };
  // 成功确认行（设计 §3.2）：题仍在列表的挂在题卡下；题已离场的留在该题原位
  //（渲染处按后继定位，见下方「题已离场的成功确认行」）。
  var confirmationByQuestion = {};
  var panelConfirmations = [];
  (Array.isArray(state.askConfirmations) ? state.askConfirmations : []).forEach(function (confirmation) {
    if (confirmation.sessionId !== sessionKey) return;
    if (items.some(function (it) {
      return it.batchId === confirmation.batchId && it.questionId === confirmation.questionId;
    })) confirmationByQuestion[draftKeyOf(sessionKey, confirmation.batchId, confirmation.questionId)] = confirmation;
    else panelConfirmations.push(confirmation);
  });
  // 孤儿在途：题已离场而提交／不答的登记仍在（回执未确认）——没有题可挂在题下，
  // 面板顶部要有行说明，不让锁着的重试入口凭空消失。
  var pendingOrphans = Object.keys(pendingByQuestion).filter(function (key) {
    var parts = key.split("\u0000");
    if (parts[0] !== sessionKey) return false;
    // 孤儿在途只在提示阶段成行（设计 §3.3）：不足提示时点的在途不显示面板。
    return !items.some(function (it) { return it.batchId === parts[1] && it.questionId === parts[2]; })
      && pendingByQuestion[key].settled !== true && askStageOf(pendingByQuestion[key].at, Date.now()) === "hint";
  });
  /** 「相应动作当前仍可安全重试」的判据（设计 §6.3；只决定拼不拼重试句，适用
   * 未发出档与行 861 的未送达名单行）。作答／不答：题仍在本会话列表、本次读取
   * 已核实、同题无在途；加时：本会话仍有在窗批次、读取已核实、无在途加时。
   * 判据只看当前快照，不看成因——「安全」指不会让同一操作重复生效。 */
  function canRetryFault(fault) {
    if (fault.action === "extend") {
      return waitingCount > 0 && !readFailed && !pendingExtendHere;
    }
    if (typeof fault.batchId !== "string" || typeof fault.questionId !== "string") return false;
    var key = draftKeyOf(
      typeof fault.sessionId === "string" ? fault.sessionId : "", fault.batchId, fault.questionId);
    var present = items.some(function (it) {
      return it.batchId === fault.batchId && it.questionId === fault.questionId;
    });
    return present && !readFailed && pendingByQuestion[key] === undefined;
  }
  /** 行 861 名单行（投递失败、题目已回滚为可再答）的重试判据：同 §6.3 的作答／
   * 不答三项；题已离场或读取未核实时只保留事实句与原会话句（行 869）。 */
  function canRetryLost(entry) {
    if (readFailed) return false;
    if (typeof entry.batchId !== "string" || typeof entry.questionId !== "string") return false;
    var sid = typeof entry.sessionId === "string" ? entry.sessionId : sessionKey;
    var key = draftKeyOf(sid, entry.batchId, entry.questionId);
    var present = items.some(function (it) {
      return it.batchId === entry.batchId && it.questionId === entry.questionId;
    });
    return present && pendingByQuestion[key] === undefined;
  }
  // 仍在途的故障不单独成行（设计 §4.5／§5.2，审查 M7）：在途期间请求已发出、
  // 回执未到，由在途行说明；未发出（not-sent）与未确认（unconfirmed）同键有在途
  // 时都不单独成行——「请求未发出」与新尝试的在途行同时出现互相矛盾（§6.4）。
  // 作答、不答、加时三者同形。
  function faultInFlight(fault) {
    if (fault.kind !== "unconfirmed" && fault.kind !== "not-sent") return false;
    if (fault.action === "extend") return typeof (state.pendingExtendBySession ?? {})[
      typeof fault.sessionId === "string" ? fault.sessionId : ""] === "string";
    if (typeof fault.batchId !== "string" || typeof fault.questionId !== "string") return false;
    return pendingByQuestion[draftKeyOf(
      typeof fault.sessionId === "string" ? fault.sessionId : "", fault.batchId, fault.questionId)] !== undefined;
  }
  var visibleFaults = actionFaults.filter(function (fault) {
    // 被「知道了」收起的加时锁定行（ASK-ACTION-RECEIPT-022）：锁继续生效，行不
    // 显示；再点加时时由模型重新显示。
    if (fault.hidden === true) return false;
    if (faultInFlight(fault)) return false;
    // 本题有新的尝试在途时旧行让位给等待反馈（一道题同一时刻只出一行）。
    if (fault.action !== "extend" && typeof fault.batchId === "string" && typeof fault.questionId === "string") {
      var inFlight = pendingByQuestion[draftKeyOf(
        typeof fault.sessionId === "string" ? fault.sessionId : "", fault.batchId, fault.questionId)];
      if (inFlight !== undefined && inFlight.settled !== true) return false;
    }
    return true;
  });
  var extendNoWaitingHere = visibleFaults.some(function (fault) {
    return fault.action === "extend" && fault.kind === "no-waiting";
  });
  // 加时按钮的锁由模型的在途索引 pendingExtendBySession 表达（登记即通知，RPC 往返
  // 期与回执未确认期间同锁，设计 §4.5）；本地 busy 位只作往返期的入口防重入。锁不用
  // 原生 disabled（设计 §3.4）。
  var extendingPair = React.useState(false);
  var extending = extendingPair[0];
  var setExtending = extendingPair[1];
  // 无题消隐（ASK-PANEL-EMPTY-01；需求 5.7.7「不保留面板入口」、:467「无已知题的读取
  // 失败不生成一张问题卡」、设计 §4.3「成功读取明确无题及无动作故障后撤入口，已打开
  // 才允许空态收尾」）：本会话无题、无名单、无待处理故障与在途、不在延迟撤下窗口 →
  // 面板不渲染，只留播报区（live region 须常驻，首题到来靠文本变化触发朗读，J51）。
  // 首读在途（尚无任何成功读取）同样不渲染——需求 5.7.7「正在读取」限定已打开的面板。
  // 首次读取失败且从未成功读过也不渲染（:467）；有过成功读取后的失败照常显示故障行。
  // 延迟窗口内 lingerBySession 为 true，空态收尾行（下方 ask.empty）照常可见，窗口过
  // 后只剩播报区。从未有在等题的会话不进窗口——接管刚开、一题都没有时即不渲染。
  // 加时在途的阶段（设计 §3.3）：按本会话在途登记的入账时刻判定；加时在途与孤儿
  // 在途一样只在提示阶段成行。
  var extendOperationId = pendingExtendHere ? (state.pendingExtendBySession ?? {})[sessionKey] : undefined;
  var extendStage = pendingExtendHere
    ? askStageOf((state.pendingAtByOp ?? {})[extendOperationId], Date.now()) : "quiet";
  var extendHintHere = extendStage === "hint";
  var hasFault = state.serviceGone || state.assemblyUnavailable
    || (readFailed && readState !== undefined)
    || visibleFaults.length > 0 || extendNoWaitingHere
    || extendHintHere || pendingOrphans.length > 0 || panelConfirmations.length > 0;
  // 测试里有手工拼的快照替身（如 J51 的 makeModel）不含 lingerBySession：缺席视同不在窗口。
  var lingering = state.lingerBySession !== undefined && state.lingerBySession[sessionKey] === true;
  var panelVisible = items.length > 0 || lost.length > 0 || undelivered.length > 0
    || hasFault || lingering;
  // 焦点落定的父级（设计 §6「焦点落定」）：题落定卸载时 AskItem 清理上报
  // 「焦点原在本题内」（unmountFocusKey）；本组件在**渲染时**对比前后两帧 items 的
  // 键集，为每个消失的键算出紧邻的后继键（无后继为 null＝标题按钮），存进
  // nextKeyAfterRef；每次提交后的 effect 读取上报并在下一题挂载后聚焦。子级清理
  // 先于父级 effect 执行，同一次提交内完成。切换会话／收起走「items 不变、面板
  // 整体或子树卸载」路径：键没有消失 → 不产生动作。
  var panelId = "ats-ask-panel-" + encodeURIComponent(sessionKey);
  // 标题的 DOM id：末题落定、无下一题可去时焦点落位的去处（AskItem 焦点落定）。
  var titleId = "ats-ask-title-" + encodeURIComponent(sessionKey);
  var unmountFocusKeyRef = React.useRef(null);
  var prevKeysRef = React.useRef(null);
  var nextKeyAfterRef = React.useRef({});
  // 题离场时的后继（题键 → 上一帧题序里它之后第一张仍在线的题，无则 null）：与
  // nextKeyAfterRef 同一份计算，但不被焦点落定的 effect 消费——离场题的确认行每帧
  // 都按它定位；题重新在场时删除旧映射。
  var successorByKeyRef = React.useRef({});
  var firstOptionByKeyRef = React.useRef(new Map());
  var keys = items.map(function (it) {
    return draftKeyOf(sessionKey, it.batchId, it.questionId);
  });
  var nextKeyAfter = {};
  if (prevKeysRef.current !== null) {
    prevKeysRef.current.forEach(function (prevKey, index) {
      if (keys.includes(prevKey)) return;
      var successor = null;
      for (var j = index + 1; j < prevKeysRef.current.length; j += 1) {
        if (keys.includes(prevKeysRef.current[j])) { successor = prevKeysRef.current[j]; break; }
      }
      nextKeyAfter[prevKey] = successor;
    });
  }
  prevKeysRef.current = keys;
  // 后继映射要活到「子级清理上报 → 父级 effect」之后（设计 §6）：替身/真实 React
  // 都可能在清理后还有一次渲染，若每次渲染都整体替换映射，后一次渲染的 keys 已不含
  // 消失键、映射空掉，effect 就找不到落位目标。改为累加；键重新出现在当前帧时删除
  // 其旧映射（该题未离场，旧保留值不再适用），effect 消费后删除。
  Object.keys(nextKeyAfter).forEach(function (lostKey) {
    nextKeyAfterRef.current[lostKey] = nextKeyAfter[lostKey];
    successorByKeyRef.current[lostKey] = nextKeyAfter[lostKey];
  });
  keys.forEach(function (presentKey) {
    delete nextKeyAfterRef.current[presentKey];
    delete successorByKeyRef.current[presentKey];
  });
  React.useEffect(function () {
    var lostKey = unmountFocusKeyRef.current;
    if (lostKey === null) return;
    unmountFocusKeyRef.current = null;
    var focusPlan = nextKeyAfterRef.current;
    if (!Object.prototype.hasOwnProperty.call(focusPlan, lostKey)) return;
    var target = focusPlan[lostKey];
    delete focusPlan[lostKey];
    var node = target === null ? null : firstOptionByKeyRef.current.get(target);
    if (node === null || node === undefined || node === false) {
      // 末题落定：标题按钮只活到空态延迟窗口结束，窗口后面板卸载、焦点回 body
      //（§9.3 登记的限制，不抢焦点到会话输入框）。
      if (target !== null) return;
      node = typeof document === "undefined" ? null : document.getElementById(titleId);
    }
    if (node !== null && node !== undefined && typeof node.focus === "function") node.focus();
  });
  // 标题状态句（§5.1）：首读中（readBySession 缺席且未失败）→ 正在读取问题…；
  // 其他状态不拼状态文本——stale 的「上次读取」在摘要位、失败事实在故障行。
  var titleBits = [React.createElement("button", {
    type: "button", className: "ats-ask-title", id: titleId,
    "aria-expanded": collapsed ? "false" : "true",
    "aria-controls": panelId,
    // 需求 5.7.7（行 799）：展开/收起动作的可访问名称按实际开合状态选择
    //（收起态 → 动作是展开；展开态 → 动作是收起）。
    "aria-label": t(collapsed ? "ask.toggle.expand" : "ask.toggle.collapse"),
    onClick: function () { ask.actions.togglePanel(sessionKey, !collapsed); }
  }, t("ask.title") + (readState === undefined && !readFailed ? " · " + t("ask.loading") : ""))];
  if (stale && items.length > 0) {
    // 摘要位（设计 §4.4／§7.1 countStale）：缓存题目照常渲染，但缓存数字不作
    // 实时计数——两类计数都让位于「正在显示上次读取的问题。」。
    titleBits.push(React.createElement("span", { key: "sum-stale", className: "ats-ask-summary", "data-stale": "true" },
      t("ask.countStale")));
  } else {
    if (waitingCount > 0) {
      titleBits.push(React.createElement("span", { key: "sum-wait", className: "ats-ask-summary" },
        t(waitingCount === 1 ? "ask.summary.waitingOne" : "ask.summary.waiting")
          .replace("{题数}", String(waitingCount))));
    }
    if (lateCount > 0) {
      titleBits.push(React.createElement("span", {
        key: "sum-late", className: "ats-ask-summary", "data-late": "true"
      }, t(lateCount === 1 ? "ask.summary.lateOne" : "ask.summary.late")
        .replace("{题数}", String(lateCount))));
    }
  }
  var extendWaiting = extendStage === "waiting";
  // 加时转档后的锁定（设计 §3.4）：锁定索引按会话给出操作编号，对应的未确认故障行
  //（「无法确认是否已加时。」＋「知道了」）在场，按钮经 aria-describedby 指向它。
  // 「知道了」只收起提示行，锁继续约束同一批仍在等待的批次（ASK-ACTION-RECEIPT-022）
  // ——收起后按钮仍标注锁定，再点时模型重新显示原因行；换代收尾解锁。
  var extendLocked = (locks.bySession ?? {})[sessionKey] !== undefined;
  var extendLockRowId = null;
  if (extendLocked) {
    visibleFaults.some(function (fault) {
      if (fault.action !== "extend" || fault.locked !== true) return false;
      extendLockRowId = askFaultDomId(fault);
      return true;
    });
  }
  // 加时入口只在有在等的题时出现（ASK-SESSION-DISCOVERY-022）：唯一在等的题答完后
  // 按钮随回执落账即撤，不再对一个没有题在等待的会话提供加时。加时在途或转档后
  // 锁定期保留按钮——等待图标、锁定标注与提示行的指向要有落点。
  var extendOffered = waitingCount > 0 || pendingExtendHere || extendLocked;
  if (extendOffered) titleBits.push(React.createElement("button", {
    key: "extend", type: "button", className: "ats-ask-extend",
    "aria-label": t("ask.extend"), title: t("ask.extend"),
    // 在途锁与转档后的锁（设计 §3.4、§4.5）：RPC 往返期、回执未确认期间，以及转档
    // 后保持锁定期间都不重复加时（每次点击会累加时长，重复提交不是幂等的）。锁不用
    // 原生 disabled——原生禁用会让已聚焦的按钮失焦；按钮保持可聚焦，点击由处理函数
    // 里的在途与锁定复查拒绝。
    disabled: false,
    "aria-disabled": extending || pendingExtendHere || extendLocked ? "true" : undefined,
    "data-pending": pendingExtendHere ? extendOperationId : undefined,
    ...(extendWaiting ? { "aria-busy": "true", "data-waiting": "true" } : {}),
    // 转档后的锁定以 data-locked 标注：已停止核对，没有等待图标。在途进入等待阶段
    // 起同样标注（值 waiting）：被锁的按钮降不透明度、显示禁用光标，不再「看起来
    // 能用、点了没反应」（ASK-FEEDBACK-ACCESS-01）；静默阶段外观不变，快速往返不闪变。
    ...(extendLocked ? { "data-locked": "stopped" }
      : pendingExtendHere && extendStage !== "quiet" ? { "data-locked": "waiting" } : {}),
    // 提示阶段指向加时在途行，转档后指向锁定行（设计 §3.9）：聚焦按钮即知锁定原因。
    "aria-describedby": extendHintHere ? askPendingDomId(extendOperationId)
      : extendLockRowId ?? undefined,
    onClick: function () {
      // 转档后的锁定仍交给模型判定（ASK-ACTION-RECEIPT-022）：锁定的批次仍在等待
      // 时重新显示被收起的原因行、不发请求；都不再等待时解除锁定并按本次点击继续。
      if (extending || pendingExtendHere) return;
      setExtending(true);
      ask.actions.extendSession(sessionKey, function () { setExtending(false); });
    }
  }, askWaitIcon(extendWaiting), React.createElement("span", { className: "ats-ask-label" }, t("ask.extend"))));
  var body = [];
  // ask.unavailable（设计 §4.3 三分支触发）：①装配缺席（uiSession 服务或
  // conversation.input.dock 槽注入失败——无渲染面时本行无从出现，已登记为限制）；
  // ②服务缺席（state 读取回执 gateway/invocation-unavailable 类证实）→ 已装配
  // 面板显示本行；③普通读取失败不触发（走 stateFailed 档）。第二句前置＝上次
  // 成功读取证实题在场（takeoverConfirmed）＋原生入口可达——后者以「本面板
  // 已装配」为可探测代理：dock 槽在默认 composer 体内渲染，槽注入成功即原生
  // 提问入口所在调用链在场，无需独立探测。
  if (state.assemblyUnavailable || state.serviceGone) {
    body.push(React.createElement("p", { key: "unavailable", className: "ats-ask-failed" },
      t("ask.unavailable")
      + (state.takeoverConfirmed ? " " + t("ask.unavailableNative") : "")));
  }
  // 读取失败事实行（设计 §5.1／§7.1）：该会话唯一的读取失败句；只有该会话确有
  // 下一次读取已排（retryArmedBySession——轮询定时器在册且该会话在观察集）才追加
  // 「正在自动重试。」；服务缺席档由上方 ask.unavailable 替代、不拼本行。状态未
  // 核实同时关掉提交入口（submitBlocked 行，需求 5.7.7）——有缓存条目时才出现。
  if (readFailed) {
    body.push(React.createElement("p", { key: "state-failed", className: "ats-ask-failed" },
      t("ask.stateFailed") + (retryArmed ? " " + t("ask.stateRetrying") : "")));
    if (items.length > 0) {
      body.push(React.createElement("p", { key: "submit-blocked", className: "ats-ask-failed" },
        t("ask.submitBlocked")));
    }
  }
  // 动作故障行（设计 §4.5／§4.6；ASK-ACTION-RECEIPT-022）：每条故障一行，文案按
  // 动作与档分——rejected：作答拒绝句（直接拒绝带原因：已知原因键经 uiLang 翻译、
  // 否则服务端原文；重查拒绝不带原因、不拼）／不答拒绝句／加时拒绝句（附「先等
  // 刷新」句）；unconfirmed（转档后）：「无法确认……」句＋「先等刷新」句；
  // no-waiting：加时无在窗批句（§4.5，按会话键入）。行 id 按会话／动作／批次／题
  // 四元组拼——题级故障行经 aria-describedby 关联到该题的提交按钮。
  var questionFaultIds = {};
  var answerRejectedKeys = new Set();
  // 故障行的去处：加时（会话级）的落进标题行下的状态格（见下方）；题仍在列表里的
  // 题级故障行落进该题卡自己的状态格——与它的 7 秒提示行、确认行同一格，在这道题
  // 上操作就在这道题上看到结果，面板长、窄屏滚到下面的题时结果不会落在视口外；
  // 题已离场的没有题卡可挂，留在条目容器里（未确认档附题干作辨认锚）。
  var extendRows = [];
  var faultsByQuestion = {};
  var orphanFaultNodes = [];
  visibleFaults.forEach(function (fault) {
    var rowId = askFaultDomId(fault);
    var qKey = typeof fault.batchId === "string" && typeof fault.questionId === "string"
      ? draftKeyOf(typeof fault.sessionId === "string" ? fault.sessionId : "", fault.batchId, fault.questionId)
      : null;
    if ((fault.action === "answer" || fault.action === "ignore") && qKey !== null) {
      (questionFaultIds[qKey] ??= []).push(rowId);
    }
    if (fault.action === "answer" && fault.kind === "rejected" && qKey !== null) answerRejectedKeys.add(qKey);
    // 题仍在列表里才有题卡可挂；加时没有题级身份。
    var questionInList = fault.action !== "extend" && qKey !== null
      && items.some(function (it) { return it.batchId === fault.batchId && it.questionId === fault.questionId; });
    var text;
    var dismissable = false;
    if (fault.kind === "rejected") {
      text = askFaultLeadText(fault, t);
      // 需刷新拒绝没有原因句：补读证实目标仍可操作后才附重试句（设计 §3.2）——
      // refresh 由模型在本会话读取核实后置 false。
      if (fault.refresh === false && canRetryFault(fault)) {
        text += " " + t(fault.action === "answer" ? "ask.retry.answer"
          : fault.action === "ignore" ? "ask.retry.ignore" : "ask.retry.extend");
      }
    } else if (fault.kind === "no-waiting") {
      text = t("ask.extendNoWaiting") + (lateCount > 0 ? " " + t("ask.extendLateOnly") : "");
    } else if (fault.kind === "not-sent") {
      // 未发出档（需求 5.7.7 行 852／853）：事实句＋（相应动作当前仍可安全重试时）
      // 重试句；带「知道了」消除（设计 §4.11，行 867）。
      text = t(fault.action === "answer" ? "ask.notSent.answer"
        : fault.action === "ignore" ? "ask.notSent.ignore" : "ask.notSent.extend")
        + (canRetryFault(fault)
          ? " " + t(fault.action === "answer" ? "ask.retry.answer"
            : fault.action === "ignore" ? "ask.retry.ignore" : "ask.retry.extend")
          : "");
      dismissable = true;
    } else {
      // 转档后的未确认档：只写分动作「无法确认……」一句＋「知道了」——不附核对句，
      // 也不拼任何 ask.retry.*（该档只有「查不清」，没有「确认本次操作未生效」的
      // 依据，设计 §6.3）。
      text = askFaultLeadText(fault, t, qKey !== null && !questionInList);
      dismissable = true;
    }
    var faultChildren = [text];
    if (dismissable) {
      faultChildren.push(askDismissButton(t, titleId, function () {
        ask.actions.dismissFault(fault.sessionId, fault.action,
          fault.batchId ?? null, fault.questionId ?? null);
      }));
    }
    var faultNode = React.createElement("p", {
      key: "fault-" + rowId, id: rowId, className: "ats-ask-failed",
      "data-note-kind": fault.kind, "data-op": fault.operationId ?? undefined
    }, faultChildren);
    if (fault.action === "extend") extendRows.push(faultNode);
    else if (questionInList) (faultsByQuestion[qKey] ??= []).push(faultNode);
    else orphanFaultNodes.push(faultNode);
  });
  // 加时在途满 7 秒的提示行（设计 §3.3）：与加时结果行同一个格，排在结果行之后。
  if (extendHintHere) {
    extendRows.push(React.createElement("p", {
      key: "pending-extend",
      id: askPendingDomId(extendOperationId),
      className: "ats-ask-note", "data-tone": "neutral", role: "status",
      "data-note-kind": "checking", "data-op": extendOperationId
    }, askWithChecking(t("ask.extendFailed"), t, readFailed)));
  }
  // unknown 故障壳（设计 §5.1）：失败且从未成功、但有动作故障／孤儿在途时只渲染
  // 故障行——不含标题按钮、摘要位与「增加等待时间」。
  var shellOnly = unknownShell && items.length === 0;
  // 标题行下的状态格（需求 4.2.5「等待反馈本身不改变按钮尺寸、位置或换行」）：加时
  // 的 7 秒提示行与结果行落在格里，紧邻「增加等待时间」、排在题卡之前（需求 4.3
  //「立即在所属会话的面板显示相应结果」）；格高由隐藏占位（加时的未确认提示原文）
  // 决定，行不高于占位时出现与撤掉不改面板高度，行比占位高时（窄屏折行）面板随
  // 这条已到达的结果撑高。读取失败等服务状态行排在格之前。故障壳没有标题行、
  // 没有加时按钮，不加占位，加时行按普通行排。
  if (shellOnly) body.push.apply(body, extendRows);
  else body.push(askHintSlot(extendRows, [t("ask.extendFailed") + " " + t("ask.checking")]));
  // 题已离场的故障行没有题卡可挂：排在标题行下的状态格之后、题卡之前。
  body.push.apply(body, orphanFaultNodes);
  // 孤儿在途行（设计 §4.6／§4.9）：题已离场而登记仍在——没有题可挂在题下，在面板
  // 顶部按动作分句说明（加时在途行在标题行下的状态格里）。孤儿行拼「 · 」与题干
  //（公开快照 pendingByQuestion[key].question，登记时已截到 200 字符）；题干缺失时
  // 省略该段、行仍成立。行 id 按 operationId 编码，孤儿与加时统一；孤儿行不关联
  // 任何按钮。
  pendingOrphans.forEach(function (key) {
    var indexEntry = pendingByQuestion[key];
    var question = typeof indexEntry.question === "string" && indexEntry.question !== ""
      ? " · " + indexEntry.question : "";
    body.push(React.createElement("p", {
      key: "pending-" + key,
      id: askPendingDomId(indexEntry.operationId),
      className: "ats-ask-note", "data-tone": "neutral", role: "status",
      "data-note-kind": "checking", "data-op": indexEntry.operationId
    }, askWithChecking(t(askUnconfirmedKey(indexEntry.action)) + question, t, readFailed)));
  });
  // 题已离场的成功确认行（设计 §3.2、§3.5）留在该题的原位：渲染在「该题离场时的
  // 下一题」题卡之前——上一题之后、下一题之前；下一题也离场时沿后继继续后推，其后
  // 没有在线的题（含面板重挂、没有后继记录）时排在全部题卡之后。停留时间照旧。
  var confirmationNode = function (confirmation) {
    return React.createElement("p", {
      key: "confirmed-" + confirmation.operationId,
      className: "ats-ask-note", "data-tone": "neutral",
      "data-note-kind": "submitted", "data-op": confirmation.operationId
    }, t(confirmation.action === "ignore" ? "ask.skipped" : "ask.submitted"));
  };
  var anchoredConfirmations = {};
  var trailingConfirmations = [];
  panelConfirmations.forEach(function (confirmation) {
    var cursor = draftKeyOf(sessionKey, confirmation.batchId, confirmation.questionId);
    var visited = {};
    while (cursor !== null && !keys.includes(cursor)
      && Object.prototype.hasOwnProperty.call(successorByKeyRef.current, cursor) && visited[cursor] !== true) {
      visited[cursor] = true;
      cursor = successorByKeyRef.current[cursor];
    }
    if (cursor !== null && keys.includes(cursor)) {
      (anchoredConfirmations[cursor] = anchoredConfirmations[cursor] ?? []).push(confirmation);
    } else {
      trailingConfirmations.push(confirmation);
    }
  });
  // 名单行靠近对应的题（ASK-ACTION-FEEDBACK-01）：题仍在列表时，行落进该题卡的状态格
  //（题下、按钮之后）——在这道题上操作就在这道题上看到结果，键盘按自然顺序读到并
  // 关闭；题已离场的行留在条目区前部，靠题干辨认。两种名单同一道题只会有一行
  //（J82g），howto 行跟随它的丢失行。
  var listNodesByQuestion = {};
  var listTarget = function (entry) {
    var present = items.some(function (it) {
      return it.batchId === entry.batchId && it.questionId === entry.questionId;
    });
    if (!present) return body;
    var key = draftKeyOf(sessionKey, entry.batchId, entry.questionId);
    return (listNodesByQuestion[key] ??= []);
  };
  undelivered.forEach(function (und) {
    // 行 862（设计 §9.3）：题目记录确已不可使用——记录缺席，或题已在他处落定
    //（gone 回执的两种口径）——事实句＋出路句，永不拼重试句；「知道了」逐条消除。
    listTarget(und).push(React.createElement("p", {
      key: "undelivered-" + und.batchId + "/" + und.questionId, className: "ats-ask-failed"
    },
      t("ask.gone") + " · " + und.question + " " + t("ask.goneReply") + " ",
      askDismissButton(t, titleId, function () {
        ask.actions.dismissUndelivered(und.batchId, und.questionId);
      })));
  });
  lost.forEach(function (lostEntry) {
    // 逐条「知道了」消除——报错必须被人看到，看到后可手动收走。行 861（设计 §9.3）：
    // 第一段＝事实句（作答／不答分档）＋题干＋「知道了」；第二段＝（§6.3 判据成立
    // 时）该操作具体的重试句＋原会话出路句；题已离场或读取未核实只省重试句，
    // 不删行（行 869 保留已确认的事实句）。
    var isIgnore = lostEntry.kind === "ignore";
    var target = listTarget(lostEntry);
    target.push(React.createElement("p", {
      key: "lost-" + lostEntry.batchId + "/" + lostEntry.questionId, className: "ats-ask-failed"
    },
      t(isIgnore ? "ask.lostIgnore" : "ask.lostAnswer") + " · " + lostEntry.question + " ",
      askDismissButton(t, titleId, function () {
        ask.actions.dismissLost(lostEntry.batchId, lostEntry.questionId);
      })));
    var retryText = canRetryLost(lostEntry)
      ? t(isIgnore ? "ask.retry.ignore" : "ask.retry.answer") + " " : "";
    target.push(React.createElement("p", {
      key: "lost-how-" + lostEntry.batchId + "/" + lostEntry.questionId,
      className: "ats-ask-failed ats-ask-howto"
    },
      retryText + t(isIgnore ? "ask.lostReplySkip" : "ask.lostReplySession")));
  });
  // 条目区（需求 §4.2）：每题一个 AskItem；状态未核实时提交入口关闭
  //（submitBlocked），可补答题走 item 内标记。题位／总数（读屏）、本题在途登记与
  // 本题在途登记、故障行（落进题卡的状态格）与故障行 id（按钮锁与 aria-describedby）、
  // 时钟基准（按会话）与焦点落定的两个
  // 回调由面板算好传入。
  items.forEach(function (item, index) {
    var key = draftKeyOf(sessionKey, item.batchId, item.questionId);
    (anchoredConfirmations[key] ?? []).forEach(function (confirmation) {
      body.push(confirmationNode(confirmation));
    });
    body.push(React.createElement(AskItem, {
      key: item.batchId + "/" + item.questionId, item: item, t: t, ask: ask,
      serverNow: serverNow, fetchedAt: readState === undefined ? 0 : readState.fetchedAt,
      stateUnverified: stateUnverified, stateStale: readFailed,
      langTag: resolveAskLang(state.uiLang, ask.locale) === "zh" ? "zh-CN" : "en-US",
      pendingOp: pendingByQuestion[key],
      confirmation: confirmationByQuestion[key],
      lockOpId: (locks.byQuestion ?? {})[key] ?? null,
      faultIds: questionFaultIds[key] ?? [],
      faultNodes: faultsByQuestion[key] ?? [],
      listNodes: listNodesByQuestion[key] ?? [],
      answerRejected: answerRejectedKeys.has(key),
      position: index + 1, setSize: items.length,
      onFocusLostOnUnmount: function (lostKey) { unmountFocusKeyRef.current = lostKey; },
      registerFirstOption: function (itemKey, node) {
        if (node === null || node === undefined || node === false) firstOptionByKeyRef.current.delete(itemKey);
        else firstOptionByKeyRef.current.set(itemKey, node);
      }
    }));
  });
  trailingConfirmations.forEach(function (confirmation) {
    body.push(confirmationNode(confirmation));
  });
  // 空态收尾（需求 5.7.7）：曾在等的题全清——延迟撤下窗口内的告别行；窗口过后
  // lingerBySession 清位、面板位为 false、只剩播报区（见上方无题消隐判定），不保留
  // 常驻入口。stale 态的空面板不走这条（设计 §4.4：失败会话撤下不经延迟窗口）。
  // 题已离场的成功确认行还在场时不叠告别行（ASK-SESSION-DISCOVERY-022）：提醒已随
  // 实际待答状态撤下，面板留着只为显示这条结果，两行同屏只会互相冲淡。
  if (lingering && items.length === 0 && lost.length === 0 && undelivered.length === 0
    && panelConfirmations.length === 0) {
    body.push(React.createElement("p", { key: "empty", className: "ats-ask-empty" }, t("ask.empty")));
  }
  return React.createElement(React.Fragment, null,
    panelVisible ? React.createElement("div", { key: "panel", className: "ats-ask-panel" },
      shellOnly ? null : React.createElement("div", { className: "ats-ask-headrow" }, titleBits),
      collapsed && !shellOnly ? null : React.createElement("div", { id: panelId }, body)) : false,
    React.createElement(AskAnnouncer, { key: "announcer", ask: ask, sessionId: sessionKey }),
    // 结果播报区（设计 §3.6）：与新题播报区分开的另一个 live region。
    React.createElement(AskResultAnnouncer, { key: "results", ask: ask, sessionId: sessionKey }));
}

/**
 * 生效语言档解析（座位翻译器与新题播报冻结共用的一小段，避免两处各写一套漂移）：
 * 显式 zh/en 直接用；auto 档经客户端 `ctx.locale` 读取侧解析宿主当前语言（渲染
 * 订阅 `getSnapshot().active`、一次性读 `getLocale()`——返回值是快照对象，只读不
 * 写）；解析不出或解析到 zh/en 之外（locale 服务缺席的旧装载环境/单测未注入同判）
 * 回退 en。
 *
 * @param {string} uiLang - 生效的语言开关值（auto/zh/en）。
 * @param {object} [locale] - `ctx.locale` 服务（可缺席）。
 * @returns {string} "zh" | "en"。
 */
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
 * 新题温和提醒的播报区域（ASK-ANNOUNCE-01，需求 §4.2 新题提醒行；本轮随面板
 * 迁入会话 entry）：每个会话面板各带一个视觉隐藏 live region——`role="status"`＋
 * 显式 `aria-live="polite"` / `aria-atomic="true"`（role 隐含 polite 与 atomic，
 * 显式双写给探针一个确定断言面，也覆盖个别读屏对隐式语义支持不全的形态）。
 * polite＝变更排入读屏队列、等当前语音结束再播（温和提醒、不打断朗读）；
 * atomic＝文本替换时整条朗读。区域不可聚焦、不调 focus()——播报前后焦点不动；
 * 文案只含本会话新增数量，不读题干（题目内容仍由用户主动导航）。
 */
function AskAnnouncer(props) {
  var state = React.useSyncExternalStore(props.ask.store.subscribe, props.ask.store.getSnapshot);
  injectAskStyles();
  var announce = state.announceBySession[props.sessionId];
  var text = announce === null || announce === undefined ? "" : announce.text;
  // 连续两次同文提醒（如两次各新增 1 题）DOM 不变则部分读屏不重播：按 seq 奇偶
  // 交替追加零宽空格——文本恒有差异、读屏不朗读该字符、视觉无感；不引入异步
  // 「清空再写」两段式（假窗测试环境不可调度，且时序依赖读屏实现）。
  if (announce !== null && announce !== undefined && announce.seq % 2 === 0) text += "\u200B";
  return React.createElement("span", {
    className: "ats-ask-sr",
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true"
  }, text);
}

/**
 * 操作结果播报区域（ASK-ACTION-FEEDBACK-01，需求 4.2.5；设计 §3.6）：与新题播报
 * 分开的另一个视觉隐藏 live region，每个会话面板各带一个。文本来自模型的结果
 * 播报（`state.resultAnnounce[sessionId]`，{ text, seq }）：模型只在某道题的结果行
 * 新出现或文本变化时更新它，面板不自行推断播什么。同一句连续出现两次时按 seq
 * 奇偶追加零宽空格——DOM 文本必须变化读屏才会再播，零宽空格不改变朗读内容。
 * role="status"＋显式 aria-live="polite" / aria-atomic="true"，不可聚焦、不调
 * focus()。
 */
function AskResultAnnouncer(props) {
  var ask = props.ask;
  var state = React.useSyncExternalStore(ask.store.subscribe, ask.store.getSnapshot);
  var sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
  var announce = (state.resultAnnounce ?? {})[sessionId];
  var text = announce === undefined || announce === null ? "" : String(announce.text ?? "");
  if (announce !== undefined && announce !== null && announce.seq % 2 === 0) text += "\u200B";
  return React.createElement("span", {
    className: "ats-ask-sr",
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true"
  }, text);
}

var inject = ["slots", "locale", "configForms", "remote", "uiSession"];
function apply(ctx) {
  ctx.effect(function () {
    return ctx.locale.register(NS, DICTIONARIES);
  }, "async-tools: dictionaries");
  // ── 预设功能绑定与两个状态模型（需求 9.4.2／5.7.4／3.6.2）：目录模型 + 动态注入 + 变更通知 ────────────
  // inject 清单**不加** `remote.agentPresets`——把该服务声明为必需依赖（inject
  // 硬性等待）会让服务缺席的部署整卡不装。改为设置卡 whileServed 条件内
  // **动态注入**（与 ask 座位同一成例）：
  // 服务在场 → catalog.attach 触发首读；永不到场 → 停在 error 态（服务缺席
  // 文案＋重试），设置卡与其余字段不受影响，已存绑定仍可查看与取消。
  var presetCatalog = createPresetCatalog();
  // 两个状态模型先于设置卡登记创建：whileServed 在设置镜像已装载时同步调用
  // 登记回调（宿主 config-form.ts），卡片在那一刻取模型；放到后面创建会让
  // 卡片拿到 undefined 而退到中性 store（停用侧恒「读取失败」、授权提示行恒
  // 不显示）。
  var goalAuth = createGoalAuth();
  var tokenStopStateModel = createTokenStopState();
  // 运行时设置状态模型（READOUT-01）：与上面两个模型一同先于设置卡创建——卡片
  // 在 whileServed 同步登记那一刻取到它；缺席时退中性 idle（读数未知）。
  var settingsRuntime = createSettingsRuntime();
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
  // 变更通知（设计 §5.5，宿主成例 dsh-client-ui-agent-preset 的 settings
  // refresh）：宿主无专门的预设增删事件，可用通知 = `settings/document-updated`
  //（命名空间 `agent-preset-registry`——预设声明的增删改走设置文档）＋
  // `connection/reset`；纯内存态变化不被通知覆盖的缺口由绑定块的手动刷新按钮
  // 承接（需求 9.4.2「通过宿主可用的变更通知更新列表」按此口径满足）。
  ctx.effect(function () {
    var disposers = [
      ctx.remote.$on("settings/document-updated", function (ns) {
        if (ns !== "agent-preset-registry") return;
        presetCatalog.load();
      }),
      ctx.on("connection/reset", function () { presetCatalog.load(); })
    ];
    return function () {
      for (var i = 0; i < disposers.length; i += 1) disposers[i]();
    };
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
        }, makeBundleCard(ctx, presetCatalog, goalAuth, tokenStopStateModel, settingsRuntime));
      });
    });
  }, "async-tools: plugins.bundle.config section");

  // ── 提问接管（需求 §4.2）：remote 命名空间挂载 + 待答模型 + 两座位 ──────────
  // $mount 纯客户端：只装本地命名空间与描述符，不向宿主登记 strict
  // 定义，宿主侧 SRC 回退照常认领 `AskTakeoverService`。挂载失败丢待答界面、
  // 授权提示行与停用目录（三者共用这一份贡献），不拖垮设置卡（catch 后 stderr
  // 一行，模块照常装载）。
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

  /**
   * 会话面板 + uiSession 域装配（拿到命名空间代理之后才可调用，设计 §4.3）：
   * - `ctx.uiSession.registerPendingInteraction(precedence)` 拿待回答域的 publish
   *   函数（precedence 固定 -1：只评本域载体，低于原生审批 0/普通提问 1/计划
   *   评审 2——宿主聚合取较大值，原生交互不被夺走，ASK-APPROVAL-VISIBILITY-01）；
   * - `conversation.input.dock` 独立槽 entry（五版 dsh-client-ui-conversation 的
   *   session list 槽；ConversationContent 在默认 composer 体内渲染它）：面板
   *   随每个会话视图常驻渲染（不依赖聚合赢家、不与原生卡互斥），AskPanel 按
   *   ownerProps.sessionId 过滤会话域快照；`inject` 选项把 ask 模型递进 entry
   *   组件。list 槽登记带 `id`＝包名、`order: 30`（与宿主 todo 0／forge 5／
   *   goal 10／queue 20 同列排序，面板在最靠近输入栏的一行）；`inject(sessionId)`
   *   首参是会话作用域键，面板不靠它取会话。宿主若替换输入栏使此槽不可达，
   *   按设计 §4.3 登记版本布局缺口。
   * @param {object} ctx - 客户端上下文。
   * @param {object} remoteNs - `remote.async-tools-ask` 命名空间代理。
   * @returns {Function} 处置器（槽注销 + 域解绑 + 模型 dispose）。
   */
  function wireAskPanel(ctx, remoteNs) {
    var ask = createAskModel(ctx, remoteNs);
    var publish;
    try {
      publish = ctx.uiSession.registerPendingInteraction(function (interaction) {
        if (!(interaction instanceof AtsAskInteraction)) return 0;
        // 固定 -1（设计 §4.3）：低于原生审批/提问/计划评审——待回答徽标只在
        // 无任何原生待答交互时由本包载体点亮。
        return -1;
      });
    } catch (error) {
      // 域注册抛错时已建的 ask 模型（订阅＋轮询）无人收拾——先 dispose 再上抛
      //（「不留半套」对「模型在、域全无」的形态同样成立，需求 7.2）。
      ask.dispose();
      throw error;
    }
    try {
      ask.bindDomain(publish);
    } catch (error) {
      ask.dispose();
      throw error;
    }
    var disposeSlot;
    try {
      disposeSlot = ctx.slots.inject("conversation.input.dock", function () {
        // list 槽登记合约：`id` 是条目身份（缺 id 宿主抛「list slot … requires
        // options.id」），`key` 对 list 槽只存不用；`order` 与宿主自带条目
        // todo 0／forge 5／goal 10／queue 20 同列升序，30 落在最靠近输入栏的一行。
        return ctx.slots.register({
          name: "conversation.input.dock",
          id: PACKAGE_NAME,
          order: 30,
          locale: NS,
          inject: function () { return { ask: ask }; }
        }, AskPanel);
      });
    } catch (error) {
      // 登记被拒才到这里：槽已声明但 options 不合合约（如 list 槽缺 id），或
      // 会话域／槽系统抛错。宿主没有声明这个槽时 `slots.inject` 只是等待声明、
      // 回调不跑也不抛错，不进本分支。不炸整卡——记装配不可用旗标与诊断行，
      // 模型保留轮询（域载体仍发布，宿主侧待回答状态点在；面板渲染面缺席由
      // 旗标口径如实暴露——设计 §4.3 布局缺口登记），后续处置照常清理。
      ask.setAssemblyUnavailable(true);
      (window.console && window.console.error) && window.console.error(
        "[dsh-async-tools] ask input dock slot unavailable", error);
    }
    // 处置器上挂模型引用（`wired.model`，探测用）：服务状态探测取已登记会话
    // 用，不另开对模型的公开通道。
    var wired = function () {
      if (typeof disposeSlot === "function") disposeSlot();
      ask.unbindDomain();
      ask.dispose();
    };
    wired.model = ask;
    return wired;
  }

  // 待答模型与链槽 entry 都在 whileServed 条件内：宿主行不服务这个命名空间时
  // 整套消失（部署无痕语义与设置卡同款）。载体发布只由成功读取驱动（设计
  // §4.3），关闭/撤下时域解绑＋载体全撤（unbindDomain 在处置器里）。
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      // fiber 生命周期（同上方 preset catalog 的 ACCEPT-CLIENT-INJECT-01 口径，
      // SOL-REQ-02）：`ctx.inject` 同步返回 fiber 本体——句柄必须保存并在停用
      // 时 `dispose()`（pending 也可 dispose，迟到完成由 fiber 覆盖）；句柄
      // 丢弃会让每次启用都向宿主命名空间多挂一份注入接线。注入回调可重入
      //（服务实现变化时 fiber 先拆旧 episode、重跑回调）：重入先释放上一套
      // 面板接线再装新的——覆盖丢弃会同时滞留旧 ask 模型的轮询、设置订阅与
      // 槽注册（各自翻倍累积，需求 7.2 生命周期释放）。
      var inner = null;
      var fiber = null;
      var cancelled = false;
      // 最近一次注入回调的命名空间代理（撤下承接探测的目标）。
      var lastNs = null;
      // 依赖撤下空窗的幂等承接（设计 §4.3）：`connection/reset` 不直接回收，
      // 只触发一次服务状态探测——回收只以**证实的宿主行服务缺席**为信号：
      // - 探测返回 `gateway/invocation-unavailable`（宿主服务代理对「不可服务」
      //   的明确判别码）＝证实缺席，幂等回收本期接线（ask 模型的轮询定时器、
      //   设置订阅、域载体与链槽 entry 注册——执行 inner 清理并置空），等待条
      //   件恢复或注入回调重入时按既有装配路径重建，重复证实零副作用；
      // - 探测成功（服务在场）＝零回收——瞬态闪断重连后面板自动恢复；
      // - 其余读取失败（传输未稳、服务再注册滞后）＝未决：不回收、不推断
      //   成因，下一次 `connection/reset` 重探、仍按结果分判（定时轮询的自动
      //   重试保留，服务恢复时按既有路径重建）。
      var probing = false;
      function probeAskService() {
        if (inner === null || lastNs === null) return;
        if (probing) return;
        probing = true;
        // 探测快照（§4.3 竞态防护）：记录探测发起时的接线与命名空间代理——
        // 请求完成时任一已变（注入回调重入重建了接线／换了代理）即作废，旧
        // 代理的迟到缺席响应不得拆掉新接线。
        var probedInner = inner;
        var probedNs = lastNs;
        // 探测载荷（设计 §4.3）：会话域 envelope 的最小合法形（state 只必填
        // action＋sessionId）。会话取本客户端已渲染面板登记的首个真实会话（网关
        // 对会话资源按归属授权——真实会话才能穿过授权层到达服务注册判定）；
        // 无已登记会话时用占位身份：服务缺席＝invocation-unavailable 照常可辨，
        // 服务在场时最坏按未决处理（不回收），三态分判不受影响。
        var probeSession = probedInner !== null && probedInner.model
          && typeof probedInner.model.firstWatchedSession === "function"
          && probedInner.model.firstWatchedSession() !== null
          ? probedInner.model.firstWatchedSession()
          : "__probe__";
        Promise.resolve().then(function () {
          return probedNs.state({ action: "state", sessionId: probeSession });
        }).then(function (result) {
          probing = false;
          if (inner === null || inner !== probedInner) return;
          if (result !== null && typeof result === "object" && result.ok === true) return;
          if (result !== null && typeof result === "object" && result.ok !== true
            && result.error !== null && typeof result.error === "object"
            && result.error.code === "gateway/invocation-unavailable") {
            inner();
            inner = null;
          }
          // 其余形态＝未决：保持接线，下一次 connection/reset 重探。
        }, function () {
          probing = false; // 传输失败＝未决：不回收、不推断成因。
        });
      }
      var offReset = typeof ctx.on === "function"
        ? ctx.on("connection/reset", probeAskService)
        : null;
      // 顺序：$mount 先落（失败则面板不装）。单链 .catch 兼承两类失败：
      // $mount 拒绝与 onFulfilled 内的同步抛错（如 ctx.inject 抛错）——双参
      // .then 的 onRejected 只承接挂载自身拒绝，fulfillment 内抛错会落入无人
      // 处理的派生 Promise 拒绝，诊断行不打印（SOL-REQ-02 诊断可见性口径）。
      Promise.resolve(askMount).then(function () {
        if (cancelled) return;
        fiber = ctx.inject(["remote." + ASK_NAMESPACE], function (scope) {
          // 重入先拆旧（回调重跑前旧 episode 仍在册）；迟到激活（停用后回调
          // 才跑）立即回收，不留无人引用的活模型。
          if (inner !== null) { inner(); inner = null; }
          lastNs = scope.remote[ASK_NAMESPACE];
          var wired = wireAskPanel(ctx, lastNs);
          if (cancelled) { wired(); return; }
          inner = wired;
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
        if (typeof offReset === "function") offReset();
        if (inner !== null) { inner(); inner = null; }
        if (fiber && typeof fiber.dispose === "function") fiber.dispose();
        fiber = null;
        lastNs = null;
      };
    });
  }, "async-tools: ask takeover panel");

  // ── 目标继续授权状态（需求 5.7.4，设计 §3.7.2）──────────────────────────
  // 与目录同款动态注入接线：服务在场 → attach 触发首读；挂载失败或宿主未提供
  // 服务 → 停在 error 并记诊断行（不显示提示行），设置卡其余部分不受影响。附加
  // 功能最后装（预设/设置/ask 之后的末位 whileServed）。模型已在上方与预设目录
  // 一同创建（先于设置卡登记）。
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      var fiber = ctx.inject(["remote." + GOAL_NAMESPACE], function (scope) {
        goalAuth.attach(scope.remote[GOAL_NAMESPACE]);
        return function () { goalAuth.detach(); };
      });
      return function () {
        if (fiber !== null && typeof fiber.dispose === "function") fiber.dispose();
        fiber = null;
      };
    });
  }, "async-tools: goal auth state service");
  // 重读触发：本包宿主行设置文档更新与重连（设计 §3.7.2「只是重读触发」）。
  ctx.effect(function () {
    var disposers = [
      ctx.remote.$on("settings/document-updated", function (ns) {
        if (ns !== "async-tools-host" && ns !== "dsh-async-tools") return;
        goalAuth.load();
      }),
      ctx.on("connection/reset", function () { goalAuth.load(); })
    ];
    return function () {
      for (var i = 0; i < disposers.length; i += 1) disposers[i]();
    };
  }, "async-tools: goal auth notices");

  // Token 停用目录状态服务（TOKEN-STOP-01，需求 3.6.2 反馈通道）：与 goalAuth
  // 同款动态注入＋重读触发——保存（设置文档更新）与重连都重读目录与应用状态
  // （应用状态是异步确认的只读投影，保存后需重读才能看到 confirmed/failed）。
  // 模型已在上方与预设目录一同创建（先于设置卡登记）。
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      var fiber = ctx.inject(["remote." + TOKEN_STOP_NAMESPACE], function (scope) {
        tokenStopStateModel.attach(scope.remote[TOKEN_STOP_NAMESPACE]);
        return function () { tokenStopStateModel.detach(); };
      });
      return function () {
        if (fiber !== null && typeof fiber.dispose === "function") fiber.dispose();
        fiber = null;
      };
    });
  }, "async-tools: token stop state service");
  ctx.effect(function () {
    var disposers = [
      ctx.remote.$on("settings/document-updated", function (ns) {
        if (ns !== "async-tools-host" && ns !== "dsh-async-tools") return;
        tokenStopStateModel.load();
      }),
      ctx.on("connection/reset", function () { tokenStopStateModel.load(); })
    ];
    return function () {
      for (var i = 0; i < disposers.length; i += 1) disposers[i]();
    };
  }, "async-tools: token stop notices");

  // 运行时设置状态服务（READOUT-01，设计 §4.2）：与 goal／token-stop 同款动态
  // 注入＋重读触发。保存结局的显式重读在 makeSettingsScopeView 的 noteOutcome
  // 里（页面提交被拒不改文档、没有 document-updated，只有那条路能带出说明）。
  ctx.effect(function () {
    return ctx.configForms.whileServed([ENTRY], function () {
      var fiber = ctx.inject(["remote." + SETTINGS_NAMESPACE], function (scope) {
        settingsRuntime.attach(scope.remote[SETTINGS_NAMESPACE]);
        return function () { settingsRuntime.detach(); };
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
      }),
      ctx.on("connection/reset", function () { settingsRuntime.load(); })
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
  tokenChoicesFieldSpec: tokenChoicesFieldSpec,
  decodeTokenDraft: decodeTokenDraft,
  TokenChoicesBlock: TokenChoicesBlock,
  makeSpecs: makeSpecs,
  FieldShell: FieldShell,
  resolveCopy: resolveCopy,
  createCardModel: createCardModel,
  makeSettingsScopeView: makeSettingsScopeView,
  settingsLayerOf: settingsLayerOf,
  createPresetCatalog: createPresetCatalog,
  PresetBindingBlock: PresetBindingBlock,
  createAskModel: createAskModel,
  AskPanel: AskPanel,
  AskItem: AskItem,
  AskAnnouncer: AskAnnouncer,
  AskResultAnnouncer: AskResultAnnouncer,
  AtsAskInteraction: AtsAskInteraction,
  formatDeadline: formatDeadline,
  askTranslator: askTranslator,
  resolveAskLang: resolveAskLang,
  ASK_REMOTE: ASK_REMOTE,
  ASK_NAMESPACE: ASK_NAMESPACE,
  ASK_SERVICE_KEY: ASK_SERVICE_KEY,
  ASK_STATE_POLL_MS: ASK_STATE_POLL_MS,
  /** 对账项：与 `lib/ask-constants.mjs` 同值（two-planes 测试断言相等）。 */
  ASK_RECEIPT_TIMEOUT_MS: ASK_RECEIPT_TIMEOUT_MS,
  /** 对账项：与 `lib/ask-constants.mjs` 同值（two-planes 测试断言相等）。 */
  ASK_EXTEND_BATCH_LIMIT: ASK_EXTEND_BATCH_LIMIT,
  /** 待答面板样式表原文（VIS-INPUT-01/VIS-BADGE-01 的浏览器外判据：测试
   *  从这里分区解析两档字号/命中区档位/槽宽，钉住 24px 辅助档与 44px 操作档
   *  的档位处理与徽标窄列几何）。 */
  ASK_CSS: ASK_CSS,
  ASK_WAIT_ICON_MS: ASK_WAIT_ICON_MS,
  ASK_UNCONFIRMED_HINT_MS: ASK_UNCONFIRMED_HINT_MS,
  ASK_RESULT_NOTE_MS: ASK_RESULT_NOTE_MS,
  /** 字段壳、自绘控件与预设条目样式表原文（同 ASK_CSS 成例，供浏览器外
   *  解析规则声明表：钉住停用行的换行、说明独占整行与长标识折行）。 */
  ENUM_CSS: ENUM_CSS,
  passthroughCodec: passthroughCodec,
  DICTIONARIES: DICTIONARIES,
  FIELDS: FIELDS,
  /** 设计 §5.5 七组渐进披露的组结构（组序/默认开合/字段归属——测试按组序核对
   *  DOM 里值字段的呈现顺序；FIELDS 顺序保持与 lib/config.js 对账不变）。 */
  FIELD_GROUPS: FIELD_GROUPS,
  /** Token 优化 16 条纪律的客户端运行副本（注入序；与 lib 侧 TOKEN_GUIDANCE_IDS
   *  及需求 5.7.13 表行三方互锚——two-planes 测试锁定）。 */
  TOKEN_GUIDANCE_IDS: TOKEN_GUIDANCE_IDS,
  /** 停用候选呈现表（设计 §3.8.2；服务端目录驱动——测试按表核对组内渲染出
   *  的条目与原因行/开关行）。 */
  TOKEN_STOP_ITEMS: TOKEN_STOP_ITEMS,
  /** 停用动作的行身份锚客户端副本（与 `lib/token-stop.js` 的 STOP_CATALOG ref
   *  同值，two-planes 测试断言相等）。 */
  TOKEN_STOP_REFS: TOKEN_STOP_REFS,
  /** 级联联动锚（workflow-ptc ⇒ async-workflow；测试锚定联动关系）。 */
  TOKEN_STOP_CASCADES: TOKEN_STOP_CASCADES,
  /** Token 停用目录状态模型工厂（goalAuth 同款 store 纪律；测试注入伪服务）。 */
  createTokenStopState: createTokenStopState,
  /** 目标继续授权状态模型工厂（与 createTokenStopState 同款 store 纪律；测试注入伪服务驱动诊断行）。 */
  createGoalAuth: createGoalAuth,
  /** 运行时设置状态模型工厂（READOUT-01；重读不清值、在途合并补读）。 */
  createSettingsRuntime: createSettingsRuntime,
  SETTINGS_NAMESPACE: SETTINGS_NAMESPACE,
  SETTINGS_SERVICE_KEY: SETTINGS_SERVICE_KEY,
  /** 对账项：与 `lib/budget-limits.js` 同值（test/two-planes.test.mjs T23c 断言相等）。 */
  MS_FIELD_LIMIT: MS_FIELD_LIMIT,  RESULT_CHARS_LIMIT: RESULT_CHARS_LIMIT,
  ASK_TIMEOUT_LIMIT: ASK_TIMEOUT_LIMIT,
  ASK_EXTEND_LIMIT: ASK_EXTEND_LIMIT,
  FIELD_MAX: FIELD_MAX,
  FIELD_MIN: FIELD_MIN,
  /** 设计 §5.4 对账项：与 `lib/budget-limits.js` 的 CHAIN_INEQUALITIES 同组（T23c 断言相等）。 */
  CHAIN_PAIRS: CHAIN_PAIRS,
  /** 设计 §5.4 对账项：链式字段与数值字段的 schema 默认值（与 resolveConfig({}) 对账）。 */
  SCHEMA_DEFAULTS: SCHEMA_DEFAULTS,
  /** CFG-STARTUP-RECOVERY-022：全部 22 字段的出厂默认（nextValue/clientIssues 基座）。 */
  FIELD_DEFAULTS: FIELD_DEFAULTS,
  /** 完整下一值求值（设计 §5.6；测试直接喂 projectCardState 的中间状态）。 */
  nextValueOf: nextValueOf,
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
  SLOT_NAME: "plugins.bundle.config",
  SLOT_KEY: PACKAGE_NAME
};
return module.exports; } });
