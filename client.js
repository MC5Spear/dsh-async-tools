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
//   说明由组说明与组展开键承载，设计 §5.5/§5.6）。官方 `SettingsValueField`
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
//   四个「—」共用组说明字段按设计 §5.5/§5.6 免字段级 hint/help、由组说明键
//   承载；`boundPresets` 与 `tokenPresetChoices` 的同前缀键在场——后者的标签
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
// 的 hint/help 缺席由组说明承载（见 FIELD_GROUPS）。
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
 * `notes` = 组说明键（常驻、随组标题可见——四「—」共用组说明字段的说明由组
 * 说明承载，5.7.5）；`groupHelp` = 组级展开帮助键（仅命令与等待组——
 * `help.groupRanges`，5.7.5「等待范围内的关系」）。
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
    notes: ["groupNote.yieldRange", "groupNote.waitRange"],
    groupHelp: "help.groupRanges"
  },
  { key: "agentContent", open: false, fields: ["maxResultChars", "workflowProgressLog", "fullCommandEcho"] },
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
  if (text.trim() === "" && state.userHas !== undefined && state.userHas[key] === true) {
    // 官方快照 base 层优先（设计 §5.4：清字段＝unset 覆盖、重新继承组合层，
    // base 即保存后回退的组合层解析值）；快照无 base 的旧装载形态按
    // SCHEMA_DEFAULTS 近似（更宽方向假放行由服务端保存校验终判）。
    var baseLayer = state.base === undefined || state.base === null ? {} : state.base;
    var fromBase = baseLayer[key];
    if (typeof fromBase === "number" && Number.isFinite(fromBase)) return fromBase;
    return typeof SCHEMA_DEFAULTS[key] === "number" ? SCHEMA_DEFAULTS[key] : null;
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
 * `format`：生效值 `true` → `"true"`，其余（false/undefined/非布尔）→ `"false"`
 * ——无覆盖时快照的 `value` 层就是生效值，开关的"无值"语义与"关"相同（默认 false），
 * 下拉/开关显示生效姿态而不是空态。`parse`：`"true"`/`"false"` 判写值（显式写
 * false 也是用户覆盖 → 徽标亮），空草稿判清除（回到组合/默认层），其余判非法。
 *
 * @param {string} key - 字段键。
 * @returns {object} `SettingsFieldSpec` 形状的 spec。
 */
function flagFieldSpec(key) {
  return {
    field: key,
    format: function (value) {
      return value === true ? "true" : "false";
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
 * 字段说明（毫秒字段带两段秒读数，需求 §5.4）：说明行 =
 * 字段说明**换行**接 `生效：{值} · 待保存：{值}`（设置页读数行统一形态：
 * 行首不带点、与字段说明分行；值只写秒文本——毫秒原值输入框里本来就有）。
 * - 生效段恒显示（值 = 生效值 user ?? 组合 ?? 默认）；
 * - 输入段取**模型当前的暂存文本**（未保存就随键入刷新——模型 `edit → publish` 免费给了
 *   重渲染），三姿态见 `draftReadout`；
 * - 两段恒显示（相等也不隐藏——"时而有时而无"会被读成坏了）；非毫秒字段无读数；
 * - 只读态同样渲染（控件禁用，读数仍在）；
 * - **读数行与说明文字解耦（设计 §5.4/§5.5，本轮）**：`hint.<键>` 缺席/裸键名时
 *   说明**文字**退场，毫秒读数行仍按 5.4 格式独立在场——四「—」共用组说明字段
 *   （`minYieldMs`/`maxYieldMs`/`minWaitMs`/`maxWaitMs`，5.7.5）常态即无
 *   字段级 hint，读数不随之退场；非毫秒字段缺 hint 时整行退场（返回 undefined）。
 * @param {Function} t - 文案函数。
 * @param {{key: string, ms?: boolean}} field - 字段表项。
 * @param {number} effectiveMs - 生效毫秒值。
 * @param {string} stagedText - 模型当前的暂存文本（未暂存时 = 生效值的格式化）。
 * @returns {string|Array|undefined} 非毫秒字段 = 说明文本（或缺席 undefined）；毫秒
 *   字段 = 说明行的 children（`[说明?, 换行, 生效段, " · ", 输入段]`——说明缺席
 *   时读数行独立在场，无说明文字段）。
 */
function composeHint(t, field, effectiveMs, stagedText) {
  var hint = resolveCopy(t, "hint." + field.key);
  if (field.ms !== true) return hint;
  var effectiveFill = formatSeconds(effectiveMs, t);
  var draft = draftReadout(t, stagedText);
  var children = [];
  if (hint !== undefined) {
    children.push(hint);
    children.push(React.createElement("br", { key: "br" }));
  }
  children.push(React.createElement("span", { key: "effective", className: "ats-sec-effective" },
    // 生效值不可核实（快照缺席/非法）→「未知」文字（5.7.4），不以 `—` 冒充
    // 确证缺值；输入段空草稿/非法才用 `—` 占位。
    t("readout.effective").replace("{值}", effectiveFill === "" ? t("readout.unknown") : effectiveFill)));
  children.push(" · ");
  children.push(React.createElement("span", {
    key: "input",
    className: draft.invalid ? "ats-sec-input ats-sec-invalid" : "ats-sec-input"
  }, t("readout.input").replace("{值}", draft.fill)));
  return children;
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
  + ".ats-preset-note{flex:1 1 100%;min-width:0;font-size:12px;line-height:1.5;"
  + "color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}"
  // 设置卡分组的折叠视觉（设计「设置卡折叠交互」§4.2）：组卡＝宿主插件卡的折叠
  // 形态（0.5px settings-card 描边 + 12px 圆角 + card 底）；组头 36px 整行按钮，
  // 12px 前导箭头（收起 -90°、展开 0°），标题 14px/400（宿主设置组 `.groupTitle`
  // 的度量，不是 WebSearchCard 章节标题的 14/500）；组级标记靠右、收起时仍在；
  // 组说明常驻、与标题同左缘；组体（ats-group-region ats-group-body）仅展开时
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
  + ".ats-group-subtitle{margin:0;padding:0 14px 10px 34px;font-size:12px;"
  + "line-height:18px;color:var(--dsw-alias-label-secondary)}"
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
  var helpId = props.id + "-help";
  // 消息区两行并存：非法原因行（红、aria-invalid、独立 id）
  // 是**附加**，不顶掉常驻说明与「生效／输入」读数——§5.4「非法值另给字段原因」
  // 的「另给」＋§5.6「常驻短说明」同时成立，而不是二选一替换。常驻行沿用
  // `-message` id，正常态的 aria-describedby 契约不变；非法态两行都在、
  // described 先指错误行。
  var helpButton = props.help === undefined ? null : React.createElement("button", {
    type: "button",
    className: "ats-help-button",
    "aria-label": props.helpA11y,
    "aria-expanded": helpOpen,
    "aria-controls": helpId,
    onClick: function () { setHelpOpen(!helpOpen); }
  }, React.createElement(P.IconQuestionOutlineRegular, { size: 14 }));
  var described = [
    props.invalid === true ? invalidId : null,
    props.hint !== undefined ? messageId : null,
    helpOpen ? helpId : null
  ].filter(function (part) { return part !== null; }).join(" ");
  var control;
  if (props.flag === true) {
    // 布尔开关自绘（UI-SETTINGS-AX）：role="switch" 按钮 + `id`（壳上 label
    // `for` 绑定）+ `aria-label`（＝可见标签，冗余双保险——label 关联与
    // aria-label 同文不冲突）+ `aria-describedby`（说明/错误/帮助行，与
    // select/input 同一 described 清单）+ `aria-invalid`（非法草稿态）；
    // 键盘激活（Enter/Space）走原生 button 的默认 click。官方 P.Switch 收不了
    // 这些摆位，才改自绘（见文件头注与 ENUM_CSS 的样式来源注）。
    control = React.createElement("button", {
      type: "button",
      role: "switch",
      id: props.id,
      className: "ats-switch",
      "aria-checked": props.text === "true",
      "aria-label": props.label,
      "aria-invalid": props.invalid === true ? true : undefined,
      "aria-describedby": described === "" ? undefined : described,
      disabled: props.disabled,
      onClick: function () { props.onEdit(props.text === "true" ? "false" : "true"); }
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
      // ＋「清除自定义值」按钮；用户层覆盖在场但草稿已清空（保存将 unset 覆盖，
      // 按用户层键集识别——见 makeFieldNodes）→ 只显示「保存后将移除自定义值」
      // 标记（清除动作已在草稿里，不再给按钮；标记与当前生效值分开表达）。
      props.overridden === true && props.pendingRemoval !== true
        ? React.createElement("span", { className: "ats-enum-badges" },
          React.createElement(P.Tag, { tone: "neutral" }, props.overriddenLabel),
          React.createElement("button", {
            type: "button", className: "ats-enum-reset", disabled: props.disabled,
            onClick: props.onReset
          }, props.resetLabel))
        : props.overridden === true && props.pendingRemoval === true
        ? React.createElement("span", { className: "ats-enum-badges" },
          React.createElement("span", { className: "ats-group-mark" }, props.pendingRemovalLabel))
        : null),
    control,
    props.invalid === true ? React.createElement("p", {
      id: invalidId,
      className: "ats-enum-message",
      "aria-invalid": true
    }, props.invalidLabel) : null,
    props.hint !== undefined ? React.createElement("p", {
      id: messageId,
      className: "ats-enum-message"
    }, props.hint) : null,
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
  if (layer.settings !== undefined && layer.settings !== null) return layer.settings;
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
 * 卡片状态投影：模型外壳（dirty/invalid/saving/failed/available/writable）+ 逐字段状态
 * （草稿文本/覆盖徽标/非法）+ 毫秒字段的生效值（说明行读数用）+ 生效 `uiLang`（选词典用）。
 * 官方成例（`dsh-client-ui-settings-web-search` 的 `projection()`）就是把 shell 与逐字段
 * 状态放进同一次 `bind`。
 *
 * @param {object} model - `SettingsFormModel` 实例。
 * @param {object} scope - 控制器（`ctx.configForms.get(ENTRY)`）。
 * @returns {object} 投影状态（引用稳定到下一次 publish）。
 */
function projectCardState(model, scope) {
  var snapshot = scope.getSnapshot();
  var state = { shell: model.shell(), uiLang: uiLangOf(snapshot), fields: {}, effective: {}, userHas: {}, base: {} };
  var valueLayer = settingsLayerOf(snapshot !== undefined && snapshot !== null ? snapshot.value : undefined);
  // 官方快照 base 层（设计 §5.4 清空侧预判）：清字段（unset 覆盖）后回退的
  // 组合层解析值——chainNumber 的清空档以此预判保存后的完整下一值，不用
  // schema 默认近似（组合层取值可比 schema 默认更宽或更严，近似会误拦合法
  // 保存——UI-CLEAR-03）。
  var baseLayer = settingsLayerOf(snapshot !== undefined && snapshot !== null ? snapshot.base : undefined);
  // 用户覆盖层键集（设计 §5.4 清空侧预判的「有覆盖」判据）：官方 parse 空文本得
  // clear——空草稿在有覆盖时＝保存将 unset 覆盖（chainNumber 据此不回退旧生效值），
  // 无覆盖时保存不发出任何操作（与未编辑同判）。
  var userLayer = settingsLayerOf(snapshot !== undefined && snapshot !== null ? snapshot.user : undefined);
  for (var userKey in userLayer) {
    if (Object.prototype.hasOwnProperty.call(userLayer, userKey)) state.userHas[userKey] = true;
  }
  for (var i = 0; i < FIELDS.length; i += 1) {
    var field = FIELDS[i];
    state.fields[field.key] = model.field(field.key);
    // 毫秒字段的生效值（说明行读数与链式比较值）＋绑定字段的生效名单（绑定块
    // 的生效值行）＋Token 选择块的生效值（已保存「当前适用」行）。`agentLang`
    // 的生效值随行注入：Token 块的原文预览语言跟 `agentLang` 草稿，草稿未动时
    // 用生效值（需求 5.7.13 预览说明）。
    if (field.ms === true || field.binding === true || field.token === true
      || field.key === "agentLang") {
      state.effective[field.key] = valueLayer[field.key];
      if (field.ms === true) state.base[field.key] = baseLayer[field.key];
    }
  }
  return state;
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
 * @returns {object} 官方模型可用的同接口控制器视图。
 */
function makeSettingsScopeView(scope, feedback) {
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
  function noteOutcome(outcome) {
    if (feedback === null || feedback === undefined) return;
    feedback.outcome = outcome;
    feedback.seq += 1;
  }
  return {
    getSnapshot: flatSnapshot,
    subscribe: function (listener) { return scope.subscribe(listener); },
    mutate: function (ops, revision) {
      var prefixed = (ops || []).map(function (op) {
        var next = { op: op.op, path: ["settings"].concat(op.path || []) };
        // unset 不携带 value 键（官方 plan 的 op 形状按动作分档，适配层不改形状）。
        if (op.value !== undefined) next.value = op.value;
        return next;
      });
      var promise;
      try {
        promise = scope.mutate(prefixed, revision);
      } catch (syncErr) {
        // 同步抛出同样无结果可确认（受限环境/编程错误）——记录后原样上抛。
        noteOutcome("unconfirmed");
        throw syncErr;
      }
      // 旁路观察（不改写返回值、不加结算跳数）：观察回调先于官方模型的 await
      // 续体入队（观察在 mutate 调用时挂上，模型的 await 在其后）——结局在模型
      // 本次通知之前写定，投影随同一次 publish 可见。
      Promise.resolve(promise).then(function (accepted) {
        noteOutcome(accepted === true ? "saved" : "rejected");
      }, function () {
        noteOutcome("unconfirmed");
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
 * @returns {object} 卡片模型句柄。
 */
function createCardModel(ctx) {
  var scope = ctx.configForms.get(ENTRY);
  // 保存结局记录（SETTINGS-FEEDBACK-01）：由 makeSettingsScopeView 的 mutate
  // 拦截层写入（saved/rejected/unconfirmed），随模型通知投影进卡片状态。
  var saveFeedback = { outcome: null, seq: 0 };
  var view = makeSettingsScopeView(scope, saveFeedback);
  var model = new P.SettingsFormModel(view, makeSpecs());
  // 组级「有未保存修改」的已接受基线（设计 §5.5，本轮）：官方 field() 只给
  // 当前草稿文本；shell().dirty 为 false 的时刻（初装、保存回读后、放弃草稿
  // 后）抄录全部字段文本为已接受基线，逐字段脏态 = 草稿文本 ≠ 基线。只依赖
  // 公开面（field().text / shell().dirty），不猜模型内部形状。
  var baseline = null;
  var store = model.bind(function () {
    var projected = projectCardState(model, scope);
    // 保存结局投影（SETTINGS-FEEDBACK-01）：mutate 拦截层先于模型回调写定，
    // 随本次模型通知一起可见；无保存史时 outcome=null（不显任何行）。
    projected.saveFeedback = { outcome: saveFeedback.outcome, seq: saveFeedback.seq };
    if (projected.shell.dirty !== true) {
      baseline = {};
      for (var i = 0; i < FIELDS.length; i += 1) {
        baseline[FIELDS[i].key] = projected.fields[FIELDS[i].key].text;
      }
    }
    projected.fieldDirty = {};
    if (baseline !== null) {
      for (var j = 0; j < FIELDS.length; j += 1) {
        var key = FIELDS[j].key;
        projected.fieldDirty[key] = projected.fields[key].text !== baseline[key];
      }
    }
    return projected;
  });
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
      snapshot = { status: "error", items: [], error: undefined, malformed: true };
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
  // 未保存的勾选不冒充已保存。
  var sameSet = JSON.stringify(draft.slice().sort()) === JSON.stringify(effective.slice().sort());
  var draftSummary = sameSet ? null : (draft.length > 0
    ? t("presets.appliesTo").replace("{预设列表}", draft.join(", "))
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
  return React.createElement("div", { className: "ats-enum-field", key: "boundPresets" },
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
    React.createElement("p", { id: messageId, className: "ats-enum-message" },
      (hint !== undefined ? hint + "\n" : "")
      + (effective.length > 0
        ? t("preset.effectiveList").replace("{预设列表}", effective.join(", "))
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
      ? React.createElement("p", { className: "ats-enum-message", "aria-invalid": true },
        catalogState.unavailable === true || catalogState.malformed === true
          ? t("preset.unavailable")
          : t("preset.failed"),
        " ",
        React.createElement("button", {
          type: "button", className: "ats-enum-reset",
          onClick: function () { props.catalog.load(); }
        }, t("preset.retry")))
      : null,
    catalogState.status !== "ready" && rows.length > 0
      ? React.createElement("p", { className: "ats-enum-message" }, t("preset.partial"))
      : null,
    rows.length > 0 ? React.createElement("ul", {
      // UI-SETTINGS-AX + 需求 5.7.4「适用预设目录入口」：选择列表以目录入口
      // 词典键为可及名（组标题管分组语义，入口键管选择控制），说明行随
      // describedby 常驻可达（需求 §5.4「常驻说明」对非字段控件同样成立）。
      className: "ats-preset-list", role: "group",
      "aria-label": t("preset.chooseEntry"), "aria-describedby": messageId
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
 * 停用候选按实际供应呈现：本包两预设给全量候选清单；其余预设客户端读不到
 * 组合清单（agentPresets remote 无该接口），按 `token.state.readFailed` 呈现。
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
  // 已保存不一致时另起「保存后适用」行——未保存的选择不冒充已保存）。
  var effectiveIds = Object.keys(effective).sort();
  var draftIdsSorted = draftOk && draft !== null ? Object.keys(draft).sort() : effectiveIds;
  var sameKeys = JSON.stringify(draftIdsSorted) === JSON.stringify(effectiveIds);
  var hint = resolveCopy(t, "hint.tokenPresetChoices");
  var draftSummary = sameKeys ? null : (draftIdsSorted.length > 0
    ? t("presets.appliesTo").replace("{预设列表}", draftIdsSorted.join(", "))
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
  // 联动说明（需求 :1289／设计 :994-:997；盲审 P2增量；四轮返修 P2②）：停用/
  // 父停用态下按 `token.effect.*` **锁定词典键**呈现——「一并关闭：{工具列表}」
  // 与逐条「仍可用」说明。**实际供应由服务端核对基线行后随条目下发**
  // （item.affects／item.retained＝`[{id, supplied}]`）：客户端只列 supplied
  // 为真的入口，不再查候选目录（联动入口多不在候选表里，旧查法恒 unknown）。
  // **联动只在确有影响时发**（盲审第三轮 P2③）：只有服务端取证 stopped／
  // parent-disabled 才列；已勾选未应用（enabled/scheduled/unknown 等）不冒充
  // 联动生效，保留说明同理。不新增词典原文。
  function effectNotesOf(item, state) {
    if (state !== "stopped" && state !== "parent-disabled") return null;
    var effects = item.effects;
    var serverItem = serverItemOf(item.id);
    if (effects === undefined || effects === null || serverItem === null) return null;
    var notes = [];
    var also = Array.isArray(serverItem.affects) ? serverItem.affects : [];
    if (also.length > 0) {
      var names = [];
      for (var a = 0; a < also.length; a += 1) {
        if (also[a] === null || typeof also[a] !== "object" || also[a].supplied !== true) continue;
        var affectId = String(also[a].id);
        names.push(DICTIONARIES[previewLang]["token.item." + affectId + ".label"] || affectId);
      }
      if (names.length > 0) {
        notes.push(t("token.effect.alsoTurnsOff").replace("{工具列表}", names.join("、")));
      }
    }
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
  function stopRows(kind) {
    if (tokenStopState.status === "loading") {
      return [React.createElement("li", { key: "loading", className: "ats-preset-item" },
        React.createElement("span", { className: "ats-preset-note" }, t("preset.loading")))];
    }
    if (stopServer !== null && stopServer.foreign === true) {
      // 外预设（服务端名册在场、非本包装配；盲审 P2增量）：候选表不适用于它——
      // 不冒充可停用、也**不等同读取失败**；已保存的停用引用仍逐条可撤销
      // （空名单说明行由 plugin 栏承载）。
      var foreignRows = revocableRefRows(null, kind);
      if (foreignRows.length === 0 && kind === "plugin") {
        foreignRows.push(React.createElement("li", { key: "foreign-empty", className: "ats-preset-item" },
          React.createElement("span", { className: "ats-preset-note" }, t("token.state.empty"))));
      }
      return foreignRows;
    }
    if (stopServer === null) {
      // 服务缺席/读取失败：按原文呈现并保留草稿——已保存的停用引用**逐条可
      // 撤销**（盲审 P2增量：不整组笼统锁死；失败说明行由 plugin 栏承载）。
      var failedRows = revocableRefRows(t("token.state.readFailed"), kind);
      if (failedRows.length === 0 && kind === "plugin") {
        failedRows.push(React.createElement("li", { key: "failed", className: "ats-preset-item" },
          React.createElement("span", { className: "ats-preset-note" }, t("token.state.readFailed"))));
      }
      return failedRows;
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
  // 应用状态行（需求 :1005-:1007 原文；盲审 P1④）：修订只随选择摘要实际变化
  // 递增（以服务端摘要变化为条件），无选择不出「已保存」提示；「旧会话保留旧代」只有
  // 服务端判定查看者会话驻留旧代（generations.residentOldForViewer——五轮⑦：
  // 身份不可得时保守不显示）才拼；
  // 服务端诊断按原文**追加一行**——缺口照实可见，不冒称生效（设计仲裁
  // :988 分阶段）。含 CJK 的诊断只在中文界面追加（盲审第三轮 P2③：不把中文
  // 硬编码文案排进英文界面）；**重要失败与恢复信息两种界面都保留**（四轮返修
  // P2②）：服务端诊断以 ASCII 代码 `[code]` 收尾，英文界面追加代码行；恢复
  // 结果另按结构字段 restore.status 给出「restore= 状态」代码行（词典
  // 冻结——人读两语原文待批，先用既有键＋机器码）。「待专项决定」阶段的暂拟
  // 文案**未批准前不渲染**（P2②：待批句冻结）：改用既有键
  // token.state.applicationUnknown（已保存、尚未确认生效——如实）；
  // PENDING_DECISION_COPY_APPROVED 置 true 才放开暂拟句（设计 9.5.3 文案交接）。
  var PENDING_DECISION_COPY_APPROVED = false;
  var PENDING_DECISION_NOTE = {
    zh: "已保存并完成独立试装核对；正式切换等待绑定窗口专项决定。（待批文案）",
    en: "Saved and independently trial-checked; the formal switch awaits the pending decision on the binding window. (wording pending approval)"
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
  var applicationNote = null;
  if (stopServer !== null && stopServer.application !== undefined
    && typeof stopServer.application === "object"
    && (stopServer.application.savedRevision ?? 0) > 0) {
    var app = stopServer.application;
    if (app.status === "confirmed" && app.appliedRevision !== undefined
      && app.appliedRevision === app.savedRevision) {
      // 十轮复审 P2（十一轮并入）：「新会话已应用」只在投影携带 appliedRevision
      //（RPC 侧已按在册代校验——代不匹配的 confirmed 投影为 unconfirmed 且不带
      // appliedRevision）时显示——求值序号≠在册代标记的混代回执不冒充已应用。
      applicationNote = t("token.state.newSessionsConfirmed");
      if (stopServer.generations !== null && typeof stopServer.generations === "object"
        && stopServer.generations.residentOldForViewer === true) {
        // 可信会话关联在场（服务端判定查看者会话驻留旧代）⇒ 有据显示
        // 「此会话仍按原配置」（不冒认：总体 confirmed 不推断每个查看者）。
        applicationNote += "\n" + t("token.state.oldSession");
      } else {
        // TOKEN-STOP-VIEWER-022：rc.5 设置状态请求不带会话身份
        //（RemoteInvocation 仅 peer.id／principal，设计 §9.5.1 查看者身份缺口；
        // dsh-settings 无会话载体，022 线源码核实）——总体 confirmed 不推断查看
        // 者会话已切换，明确标记会话归属不可确认（不再只靠「不显示」保守）。
        applicationNote += "\n" + t("token.sessionUnconfirmed");
      }
    } else if (app.status === "confirmed") {
      applicationNote = t("token.state.applicationUnknown");
    } else if (app.status === "failed") {
      applicationNote = t("token.state.applicationFailed");
    } else if (app.status === "pending-decision" && PENDING_DECISION_COPY_APPROVED) {
      applicationNote = t("token.state.disabled") === "已停用"
        ? PENDING_DECISION_NOTE.zh : PENDING_DECISION_NOTE.en;
    } else {
      // 八轮P1①：session-restricted（deny 候选只证会话层——整组不可证）等其余
      // 状态走本键（已保存、尚未确认生效——如实）；不出现「新会话将使用更新后
      // 的工具与插件」（那行只在真实整组 confirmed 时拼）。
      applicationNote = t("token.state.applicationUnknown");
    }
    // 「此会话仍按原配置」只在服务端判定查看者会话确实驻留旧代
    // （generations.residentOldForViewer——五轮返修⑦：查看者身份不可得时保守
    // 不显示，不冒认每个查看者都是驻留会话）。
    var appDiagnostic = typeof app.diagnostic === "string" ? app.diagnostic : "";
    // 待批冻结（五轮返修⑦完整冻结）：pending-decision 未批准期间，服务端诊断
    // 的暂拟两语原文**两种界面都不追加**——改用上方既有键；ASCII 代码行照常
    // 保留失败/恢复事实。
    var diagnosticFrozen = app.status === "pending-decision" && !PENDING_DECISION_COPY_APPROVED;
    var diagnosticHasCjk = /[\u4e00-\u9fff]/.test(appDiagnostic);
    var uiIsZh = t("token.state.disabled") === "已停用";
    // 仅「应用未确认、诊断原因恰为 trial-evidence-missing、同串无其它诊断」时，
    // 普通文字改用人读句（原码从文字面移开，原始状态数据仍留在数据面）；带
    // stale-cleanup-pending 等第二状态的诊断不吞，照旧走原码行。
    var diagnosticCodeList = diagnosticCodes(appDiagnostic);
    var trialGapOnly = appDiagnostic !== "" && app.status === "unconfirmed"
      && diagnosticCodeList.length === 1 && diagnosticCodeList[0] === "trial-evidence-missing";
    if (trialGapOnly && !diagnosticFrozen) {
      applicationNote += "\n" + t("token.state.trialEvidenceMissing");
    } else if (appDiagnostic !== "" && !diagnosticFrozen && (!diagnosticHasCjk || uiIsZh)) {
      applicationNote += "\n" + appDiagnostic;
    }
    if (appDiagnostic !== "" && !trialGapOnly && (diagnosticFrozen || (diagnosticHasCjk && !uiIsZh))) {
      // 英文界面或冻结期：原文不进界面，代码行保留事实。
      if (diagnosticCodeList.length > 0) applicationNote += "\n" + diagnosticCodeList.join(" ");
    }
    if (app.restore !== null && typeof app.restore === "object"
      && typeof app.restore.status === "string" && app.restore.status !== "restored") {
      applicationNote += "\n" + "restore=" + app.restore.status;
    }
  }
  // 六轮③：逐会话运行证据消费（appliedEvidence——服务端按会话归属下发的
  // 「该会话限制已挂」证据）：机器可读事实行（词典冻结——不新增人读键，两语
  // 一致），只列实际挂上的会话与工具，不冒充「整组已生效」。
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
      var evidenceLine = "applied-evidence " + evidenceParts.join(" | ");
      applicationNote = applicationNote === null ? evidenceLine : applicationNote + "\n" + evidenceLine;
    }
  }
  // 七轮②：绑定 Agent 失败计数（restrictFailedSessions——任一失败 ⇒ 预设级不
  // 冒充 stopped）：机器可读事实行（词典冻结），呈现失败会话数，行级结论留
  // 部分/未知由服务端口径承担。
  if (stopServer !== null && typeof stopServer.restrictFailedSessions === "number"
    && stopServer.restrictFailedSessions > 0) {
    var failedLine = "applied-failed " + stopServer.restrictFailedSessions;
    applicationNote = applicationNote === null ? failedLine : applicationNote + "\n" + failedLine;
  }
  return React.createElement("div", { className: "ats-enum-field", key: "tokenPresetChoices" },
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
    React.createElement("select", {
      id: id + "-preset",
      className: "ats-enum-select",
      "aria-describedby": messageId,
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
        ? t("preset.effectiveList").replace("{预设列表}", effectiveIds.join(", "))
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
          [
            applicationNote !== null
              ? React.createElement("p", {
                key: "app-note", className: "ats-preset-note"
              }, applicationNote)
              : null,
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
          ]) : null));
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
 * 不退场）。徽标位新增「暂存清除」形态：用户层覆盖在场且草稿已清空 → 显示
 * 「保存后将移除自定义值」标记（按用户层键集识别，不按编辑态徽标——设计
 * §5.4 清空侧判据）。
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
  var hint = composeHint(t, field, state.effective[field.key], fieldState.text);
  var label = t(field.label);
  var help = resolveCopy(t, "help." + field.key);
  var helpA11y = help === undefined ? undefined
    : t("help.a11yName").replace("{名称}", label);
  // 暂存清除（设计 §5.5）：用户层覆盖在场（userHas）＋输入件草稿已清空——
  // 保存将 unset 覆盖；枚举/开关没有「清空」档，天然不触发。
  var pendingRemoval = state.userHas[field.key] === true
    && (fieldState.text === "" || fieldState.text === undefined)
    && field.flag !== true && field.options === undefined;
  return React.createElement(FieldShell, {
    key: field.key,
    fieldKey: field.key, id: id, label: label,
    hint: hint, help: help, helpA11y: helpA11y,
    overridden: fieldState.overridden, overriddenLabel: t("overridden"),
    pendingRemoval: pendingRemoval, pendingRemovalLabel: t("pendingRemoval"),
    resetLabel: t("reset"), invalid: fieldState.invalid === true || chainHitOf(state, field.key) !== null,
    invalidLabel: reasonOf(state, t, field),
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
 * 数值字段的非法原因五档（设计 §5.4：非整数（仅整数字段，如 `maxResultChars`
 * 的小数草稿）、越上界、低于下界、链式违例（不等式左值字段显示、文案指明参照
 * 字段的当前语言显示名）、官方"不是数字"）。`invalidRange`／`invalidBelow` 的
 * `{最大值}`／`{最小值}`、`invalidPair` 的 `{较小字段}`／`{较大字段}` 占位符
 * 在显示层替换为实际边界与字段名称（词典键文即需求 5.7.4 原文）。
 *
 * @param {object} state - 投影状态。
 * @param {Function} t - 文案函数。
 * @param {object} field - FIELDS 表项。
 * @returns {string} 本地化的非法原因。
 */
function reasonOf(state, t, field) {
  var fieldState = state.fields[field.key];
  if (!isNumericField(field)) return t("invalidNumber");
  var draftNum = draftNumber(state, field.key);
  var notInteger = fieldState.invalid === true && draftNum !== null
    && INTEGER_FIELDS[field.key] === true && !Number.isInteger(draftNum);
  // 非整数优先报整数性；越界/低于下界只在整数草稿上判定（避免同屏双报）。
  var outOfRange = !notInteger && fieldState.invalid === true && draftNum !== null
    && draftNum > FIELD_MAX[field.key];
  var belowRange = !notInteger && fieldState.invalid === true && draftNum !== null
    && FIELD_MIN[field.key] !== undefined && draftNum < FIELD_MIN[field.key];
  var pairHit = chainHitOf(state, field.key);
  if (notInteger) return t("invalidInteger");
  if (outOfRange) return t("invalidRange").replace("{最大值}", String(FIELD_MAX[field.key]));
  if (belowRange) return t("invalidBelow").replace("{最小值}", String(FIELD_MIN[field.key]));
  if (pairHit !== null) {
    return t("invalidPair." + field.key)
      .replace("{较小字段}", t(field.label))
      .replace("{较大字段}", t(pairHit));
  }
  return t("invalidNumber");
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
  for (var i = 0; i < keys.length; i += 1) {
    var key = keys[i];
    if (state.fieldDirty !== undefined && state.fieldDirty[key] === true) unsaved = true;
    var fieldState = state.fields[key];
    if (fieldState !== undefined && fieldState.invalid === true) invalid = true;
    if (chainHitOf(state, key) !== null) invalid = true;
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
 * ＋组级标记＋展开指示箭头；组说明（`notes`——四「—」共用组说明字段的说明
 * 由组说明键承载、随组头常驻可见，5.7.5）与组级帮助（`groupHelp`——仅命令
 * 与等待组的「等待范围内的关系」，带圈问号、开合同字段帮助）长在组头下；
 * 组 region 仅展开时渲染。开合是**纯显示**：不碰草稿/保存/错误/读数；开合态
 * 由卡片层持有（会话内保持、离开页面丢弃，「转到第一个错误」可展开目标组）。
 *
 * @param {object} props - `{group, t, open, onToggle, status, children}`。
 * @returns {object} React 元素。
 */
function GroupShell(props) {
  var t = props.t;
  var group = props.group;
  var regionId = "ats-group-" + group.key;
  var helpOpenState = React.useState(false);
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
    (group.notes === undefined ? [] : group.notes).map(function (noteKey, index) {
      var note = resolveCopy(t, noteKey);
      return note === undefined ? null
        : React.createElement("p", {
          key: "note-" + index, className: "ats-group-note ats-group-subtitle"
        }, note);
    }),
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
      return React.createElement("li", { key: entry.key },
        entry.label, "：", entry.reason);
    })),
    React.createElement("button", { type: "button", onClick: onGoToFirst },
      t("saveArea.goToFirstError")));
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
 * @returns {Function} 槽位组件。
 */
function makeBundleCard(ctx, catalog, goalAuth, tokenStop) {
  // goalAuth 缺省安全（两参历史调用形态/装配降级）：恒不显示提示行的中性
  // 快照（idle），订阅为 no-op——卡片其余部分照常渲染。
  var auth = goalAuth !== undefined && goalAuth !== null
    ? goalAuth
    : { store: { subscribe: function () { return function () {}; },
      getSnapshot: function () { return { status: "idle", state: undefined }; } } };
  var stops = tokenStop !== undefined && tokenStop !== null
    ? tokenStop : tokenStopNeutralStore();
  return function AsyncToolsBundleCard(props) {
    var modelRef = React.useRef(null);
    if (modelRef.current === null) modelRef.current = createCardModel(ctx);
    var card = modelRef.current;
    var state = React.useSyncExternalStore(card.store.subscribe, card.store.getSnapshot);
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
    // 阻止保存清单（顺序 = FIELDS）：单字段非法草稿＋链式违例（不等式左值
    // 字段显示，两个当前语言字段名与关系写清——reasonOf）。
    var blocking = [];
    for (var bi = 0; bi < FIELDS.length; bi += 1) {
      var bField = FIELDS[bi];
      var bState = state.fields[bField.key];
      if (bState === undefined) continue;
      if (bState.invalid === true || chainHitOf(state, bField.key) !== null) {
        blocking.push({
          key: bField.key, label: t(bField.label), reason: reasonOf(state, t, bField)
        });
      }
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
      state: { ...state.shell, invalid: state.shell.invalid === true || pairViolated(state) },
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
    configKey: "配置键：{键}",
    uninstallRisk: "停用或卸载前，请先在 DSH 设置里更换默认预设，否则可能无法新建会话。",
    uninstallRiskUnconfirmed: "如果 DSH 默认预设来自此插件，请先在 DSH 设置里更换默认预设，再停用或卸载。",
    // 目标继续授权未知（需求 5.7.4）：运行时无法确认授权、本包继续调用被拒时
    // 的专用提示行——不是设置服务不可用的通用文案，也不表示开关已保存为关闭。
    "goal.authUnknown": "暂时无法确认目标继续设置。请使用 DSH 的目标栏继续目标。",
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
    agentManageGoal: "允许 Agent 继续已停止的目标",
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
    "hint.agentManageGoal": "本版不提供插件的目标继续工具。打开此开关也不会启用它。要继续目标，请使用 DSH 的目标栏。",
    "help.a11yName": "{名称}的说明",
    "help.defaultYieldMs": "例如，首次等待设为 20 秒。命令在 20 秒内完成，就直接拿到结果；没完成就先拿到作业编号，结果随后送达。插话或取消等待也可提前结束等待，后台任务继续运行。\n\n配置键：defaultYieldMs（数值，毫秒）。",
    "help.defaultWaitMs": "示例中的时间必须在「单次等待下限」和「单次等待上限」之间。要修改下限或上限，请先确认这个示例值仍在范围内。\n\n配置键：defaultWaitMs（数值，毫秒）。",
    "help.pollIntervalMs": "此间隔不能超过「单次等待上限」。有状态更新时，不必等到下次检查。\n\n配置键：pollIntervalMs（数值，毫秒）。",
    "help.maxResultChars": "例如，两份结果同时到达会共用上限。如果某份被截短，先按结果提示续取，不必改设置。请填正整数；这里数的是字符，不是 token。\n\n配置键：maxResultChars（数值，字符）。",
    "help.jobKind": "如果留空再保存，会清除自定义值。这个设置不改变命令怎样运行。\n\n配置键：jobKind（文本）。",
    "help.subagentProvider": "留空使用默认后端。自选服务必须已安装，并支持之后向同一子代理发消息。若服务不支持本次所需的模型选项，创建时会说明原因。\n\n配置键：subagentProvider（文本）。",
    "help.uiLang": "「跟随 DSH」使用 DSH 的界面语言。这项不改变发给 Agent 的提示语言。\n\n配置键：uiLang（枚举：auto / zh / en）。",
    "help.agentLang": "这项只管插件发给 Agent 的内容。命令、问题正文和用户输入保持原样。\n\n配置键：agentLang（枚举：en / zh）。",
    "help.silentFailureGuard": "提示出现时，先查退出信息和预期变化。仍不能确定命令是否运行时，再用一条无副作用的命令检查，不要直接重跑。\n\n配置键：silentFailureGuard（布尔）。",
    "help.workflowProgressLog": "阶段进度也占用结果字符数。想让 Agent 少读一些，但仍能查看界面里的进度，可保持关闭。\n\n配置键：workflowProgressLog（布尔）。",
    "help.fullCommandEcho": "结果先占用字符数；有余量时才附上命令或脚本。要查看没附上或被截短的原文，请打开界面的调用记录。\n\n配置键：fullCommandEcho（布尔）。",
    "help.askTakeover": "打开问题所属的会话，在输入栏上方作答。如果列表里没看到「待回答」，也可以直接打开原会话检查。没看到提交确认时，先核对原会话，再决定是否重试。\n\n配置键：askTakeover（布尔）。",
    "help.askTimeoutMs": "在输入栏上方仍标为「可补答」的题可以晚些回答；Agent 不会为此继续等待。重启或题目已消失后，想补充答案时请在原会话回复。\n\n配置键：askTimeoutMs（数值，毫秒）。",
    "help.askExtendMs": "加时加在原截止时间之后，不会重新打开已到期的题。没有收到确认时，先核对截止时间，不要再点一次。\n\n配置键：askExtendMs（数值，毫秒）。",
    "help.groupRanges": "默认首次等待或示例时长须在各自的上下限内；子代理状态检查间隔不能超过单次等待上限。",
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
    "ask.extendFailedRefresh": "请先等剩余时间刷新，避免重复加时。",
    "ask.extendNoWaiting": "本会话没有还在等待回答的问题。",
    "ask.extendLateOnly": "仍可回答面板中已超时的问题。",
    "ask.customAnswer": "自定义回答",
    "ask.customPlaceholder": "输入回答",
    "ask.choiceSingle": "单选",
    "ask.choiceMulti": "多选",
    "ask.answer": "提交",
    "ask.ignore": "不答",
    "ask.submitting": "正在提交…",
    "ask.skipping": "正在标记为不答…",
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
    "ask.callFailedRefresh": "请先等面板刷新，再决定是否重试。",
    "ask.lostAnswer": "回答未送达。",
    "ask.lostIgnore": "「不答」未送达。",
    "ask.lostRetryPanel": "可以在面板中重试。",
    "ask.lostReplySession": "也可以在原会话直接回复。",
    "ask.lostReplySkip": "也可以在原会话说明不作答。",
    "ask.undelivered": "回答未送达，无法在面板里重试。",
    "ask.undeliveredIgnore": "「不答」未送达，无法在面板里重试。",
    "ask.gone": "这道题已无法在面板里处理。",
    "ask.goneReply": "如仍需回答，请在原会话回复。",
    "ask.pendingUnconfirmed": "尚无法确认这次操作已送达。",
    "ask.pendingCheckSession": "请先到原会话查看。",
    "ask.unavailable": "异步提问暂不可用。",
    "ask.unavailableNative": "请在本会话使用 DSH 的原生提问入口。",
    "ask.dismissLost": "知道了",
    "readout.effective": "生效：{值}",
    "readout.input": "待保存：{值}",
    "readout.unknown": "未知",
    "readout.seconds": "{数值} 秒",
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
    "help.boundPresets": "默认选中本插件的两个预设。已选的预设暂时找不到时，也能取消勾选。「刷新」只重新读取名单，不保存修改。\n\n配置键：boundPresets（预设 ID 数组）。\n\n取消全部勾选并保存后，这些功能将不再应用于任何预设。已启动的任务和已经出现在面板里的问题不受影响。",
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
    // 四「—」共用组说明字段的组说明键（设计 §5.5/§5.6，需求 5.7.5）：
    // minYieldMs/maxYieldMs 与 minWaitMs/maxWaitMs 无字段级 hint/help，说明由
    // 组说明与组展开键承载（残留即红——two-planes 反向断言）。
    "groupNote.yieldRange": "启动后先等多久。单次请求短于下限或长于上限时，按相应边界取值。任务先完成就直接返回。",
    "groupNote.waitRange": "任务启动后，每次最多等多久。上下限约束正时长请求；填 0 只检查当前状态和可用结果。",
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
    configKey: "Config key: {键}",
    uninstallRisk: "Before disabling or uninstalling this plugin, change the default preset in DSH settings. Otherwise, new sessions may not open.",
    uninstallRiskUnconfirmed: "If your DSH default preset comes from this plugin, change it in DSH settings before disabling or uninstalling.",
    "goal.authUnknown": "Couldn’t check the goal continuation setting. Use DSH’s goal bar to resume the goal.",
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
    agentManageGoal: "Let the agent resume a stopped goal",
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
    "hint.agentManageGoal": "This version doesn’t offer the plugin’s goal continuation tool. Turning this setting on won’t make it available. To resume a goal, use DSH’s goal bar.",
    "help.a11yName": "Help for {名称}",
    "help.defaultYieldMs": "For example, with a 20-second first wait, a command that finishes in time returns its result right away. Otherwise, the job ID comes first and the result follows later. If you interrupt the conversation or cancel the wait, the job keeps running.\n\nConfig key: defaultYieldMs (number, ms).",
    "help.defaultWaitMs": "The example must be between Minimum wait per call and Maximum wait per call. If you change either limit, check that the example still fits.\n\nConfig key: defaultWaitMs (number, ms).",
    "help.pollIntervalMs": "This interval can’t exceed Maximum wait per call. An incoming state update doesn’t have to wait for the next check.\n\nConfig key: pollIntervalMs (number, ms).",
    "help.maxResultChars": "For example, two results delivered together share the limit. If one is shortened, follow the result’s instructions to read more without changing the setting. Enter a positive whole number. The limit counts characters, not tokens.\n\nConfig key: maxResultChars (number, characters).",
    "help.jobKind": "Leaving the field blank and saving clears the custom value. It doesn’t change how the command runs.\n\nConfig key: jobKind (text).",
    "help.subagentProvider": "Leave this blank to use the default. A custom service must be installed and let you send a follow-up to the same subagent. If it doesn’t support the model options you request, the creation attempt explains why.\n\nConfig key: subagentProvider (text).",
    "help.uiLang": "Follow DSH uses DSH’s interface language. This setting doesn’t change the language of instructions sent to the agent.\n\nConfig key: uiLang (enum: auto / zh / en).",
    "help.agentLang": "This affects text the plugin sends to the agent. Commands, question text, and user input stay as written.\n\nConfig key: agentLang (enum: en / zh).",
    "help.silentFailureGuard": "If this warning appears, first check the exit information and expected changes. If it’s still unclear whether the command ran, use a separate harmless check instead of immediately rerunning it.\n\nConfig key: silentFailureGuard (boolean).",
    "help.workflowProgressLog": "Progress updates count toward the result character limit. Leave this off to send less text to the agent while keeping progress visible in the interface.\n\nConfig key: workflowProgressLog (boolean).",
    "help.fullCommandEcho": "The result uses the allowance first. The command or script is attached only if there’s room. For missing or shortened original text, open the tool call record in the interface.\n\nConfig key: fullCommandEcho (boolean).",
    "help.askTakeover": "Open the session that asked and answer above the message box. If the session list shows no waiting indicator, check the session directly. If submission isn’t confirmed, check the original session before trying again.\n\nConfig key: askTakeover (boolean).",
    "help.askTimeoutMs": "You can answer later while a question above the message box is marked “Can still answer”. The agent won’t keep waiting. After a restart, or if the question disappears, reply in the original session to add an answer.\n\nConfig key: askTimeoutMs (number, ms).",
    "help.askExtendMs": "Extra time is added to the original deadline. It doesn’t reopen expired questions. If there’s no confirmation, check the deadline before clicking again.\n\nConfig key: askExtendMs (number, ms).",
    "help.groupRanges": "Keep the default first wait and the example duration within their own ranges. The subagent check interval can’t exceed the maximum wait per call.",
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
    "ask.extendFailedRefresh": "Wait for the remaining time to refresh before extending again.",
    "ask.extendNoWaiting": "This session has no questions still waiting for an answer.",
    "ask.extendLateOnly": "You can still answer timed-out questions shown in the panel.",
    "ask.customAnswer": "Custom answer",
    "ask.customPlaceholder": "Enter your answer",
    "ask.choiceSingle": "Choose one",
    "ask.choiceMulti": "Choose one or more",
    "ask.answer": "Submit",
    "ask.ignore": "Skip",
    "ask.submitting": "Submitting…",
    "ask.skipping": "Skipping…",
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
    "ask.callFailedRefresh": "Wait for the panel to refresh before trying again.",
    "ask.lostAnswer": "The answer wasn’t delivered.",
    "ask.lostIgnore": "The skip wasn’t delivered.",
    "ask.lostRetryPanel": "You can try again in the panel.",
    "ask.lostReplySession": "You can also reply in the original session.",
    "ask.lostReplySkip": "You can also tell the agent in the original session.",
    "ask.undelivered": "The answer wasn’t delivered and can’t be retried from the panel.",
    "ask.undeliveredIgnore": "The skip wasn’t delivered and can’t be retried from the panel.",
    "ask.gone": "This question is no longer available in the panel.",
    "ask.goneReply": "If you still need to answer, reply in the original session.",
    "ask.pendingUnconfirmed": "Delivery hasn’t been confirmed.",
    "ask.pendingCheckSession": "Check the original session first.",
    "ask.unavailable": "Async questions are unavailable.",
    "ask.unavailableNative": "Use the standard DSH question panel in this session.",
    "ask.dismissLost": "Dismiss",
    "readout.effective": "Current: {值}",
    "readout.input": "Unsaved: {值}",
    "readout.unknown": "Unknown",
    "readout.seconds": "{数值} s",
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
    "help.boundPresets": "The two bundled presets are selected by default. You can uncheck a saved preset even if it no longer appears in the list. Refresh reloads the list without saving edits.\n\nConfig key: boundPresets (an array of preset ids).\n\nClear all selections and save to apply these features to no presets. Running jobs and questions already in the panel are not affected.",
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
    // Group-note keys carrying the four "—" shared-note fields (design
    // §5.5/§5.6, req. 5.7.5): minYieldMs/maxYieldMs and minWaitMs/maxWaitMs
    // have no field-level hint/help; the notes live here (residue is red —
    // guarded by the two-planes reverse assertions).
    "groupNote.yieldRange": "How long to wait after starting. If a request falls outside the range, the nearer limit applies. If the work finishes sooner, the result returns right away.",
    "groupNote.waitRange": "How long to wait on work that has already started. The range applies to positive durations. Use 0 to check the current status and available results without waiting.",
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
/** 命名空间与服务键（设计 §4.3；与宿主 `lib/ask-takeover.js` 同串，对账锚点）。 */
var ASK_NAMESPACE = "async-tools-ask";
var ASK_SERVICE_KEY = "asyncToolsAsk";
/** 目标继续状态与 Token 停用状态的命名空间／服务键（与 lib/goal.js:219、
 * lib/host.js:264 的 `super(ctx, 服务键, { namespace })` 三同串，对账锚点）。 */
var GOAL_NAMESPACE = "async-tools-goal";
var GOAL_SERVICE_KEY = "asyncToolsGoal";
var TOKEN_STOP_NAMESPACE = "async-tools-token-stop";
var TOKEN_STOP_SERVICE_KEY = "asyncToolsTokenStop";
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
 * 序号合法性由服务端 validateAnswer 统一拒绝并可读。
 * 表还承载本包另两个宿主侧命名空间，各一条无参只读方法 `state()`：
 * `async-tools-goal`（lib/goal.js GoalStateService）与 `async-tools-token-stop`
 * （lib/host.js TokenStopStateService）。客户端的 `remote.<命名空间>` 服务只由
 * `$mount` 贡献创建，而 typert-registry 按包名拒绝第二次登记（「Remote package …
 * is already registered」），三个命名空间必须在同一份贡献里；trial 不挂——客户端
 * 不调用（验收侧试装工具直接走网关）。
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
 * 失败不静默（失败三分）：`callFailed` 分型旗标（null | 'submit' |
 * 'state' | 'extend' | 'answerRejected' | 'extendRejected'，面板顶按失败动作分键
 * 报错。RPC 拒绝（'submit'/'extend'，**没有确认**——执行与否未知，不断定
 * "未送达"，可重试）与宿主回执 `{ok:false}`（'answerRejected'/'extendRejected'，
 * **明确拒绝**——请求已送达、被拒，未执行可断定；作答档同时保存回执
 * error.message 与 details.reasonKey。message 保持 agentLang；面板按 uiLang
 * 翻译已知原因键，未知原因保留原文）分开报错；'extend' 两条路径
 * 都立即 poll() 复查真实期限（重试前先看刷新后的剩余时间——每次点击继续
 * 累加，不伪幂等）；
  * 宿主回执 `outcome:'gone'` 且带 `undelivered:true`（批次/题记录缺席——清扫、
  * 结清出列或交还，需求 §4.4）→ 'undelivered' 记入未送达名单（与 lostAnswers 同款逐条「知道了」消除、
   * 计入座位渲染条件——条目随轮询清空后报错仍在场，不随提交成功清除）；他处已落定的
  * 普通 gone 交轮询收敛（题目已有答案，不是未送达）；
 * 宿主回执 `outcome:'failed'`（迟到注入 followup/inject 抛错；服务端已把本题状态
 * 回滚为 open——题保持可再投、重交＝重新投递，设计 §4.3 ASK-LATE-FAILED-RETRY）
 * → 记入 `lostAnswers`（面板顶逐条列出报错——那一条答案这一次没有送达；面板不
 * 自动代用户重交，可修改后再交或到所属会话直接回复，需求 §4.4；与「提交后无
 * 确认」的 callFailed 档分开报）。竞态补醒失败（设计 §4.3）经 `state().lost` 名单随轮询并入——
 * 两个时点共用同一复合键去重与「知道了」消除（消除后服务端名单不回弹）。
 *
 * 新题温和提醒（ASK-ANNOUNCE-01，本轮迁入会话 entry）：成功读取在代数检查后
 * 按复合键 batchId/questionId 算「本次回执 − 已播集合」的集合差，按会话分组
 * 各自合并计数生成一次 `state.announceBySession[sessionId]`（{text, seq}——text
 * 在播报时刻按生效 uiLang 冻结，语言切换不重写已冻结文本；播报区随会话 entry
 * 挂载，只播所属会话的新增数），随后已播集合**裁剪到当前集合**（条目只出不进：
 * batchId 每次接管唯一生成，同键不复现，裁剪有界；重开新批带新键照播）。首查
 *（页面重载、重新开启、宿主恢复服务命名空间后的整体重挂）播报当时该会话全部
 * 待答题数；读取失败不动已播集合、不播报（重连恢复后只播断线期间新增）；关闭
 * 清空已播集合并置 announceBySession={}。倒计时走秒、同 items 重复轮询与 phase
 * 变化都不触发播报（集合差为空 → 引用不变 → DOM 文本不变，读屏只读变化）。
 *
 * 全局轮询＋每会话面板（设计 §4.3，本轮）：`state()` 返回全部会话的展平 items，
 * 模型不分会话存储；每个会话视图的面板条目按 sessionId 过滤 items、lostAnswers、
 * undelivered 与失败档——同一份全局轮询喂所有会话视图，不为每会话另建轮询。
 * 发布/撤下 uiSession 待回答载体（AtsAskInteraction）只由**最新一次成功 state
 * 读取**驱动的每会话面貌计算（有在等题 → waiting 载体；无在等题但仍有可补答、
 * lost/undelivered 名单 → 不发布载体、late 面板经 dock 槽直接可达；全清 → 撤下
 * ——当时已打开的面板延迟撤下以显示空态收尾，窗口在途时保持到定时器到期、不按
 * 上一帧重判）；**读取失败不发布新载体、不撤下既有载体**（最后确认事实成立）。
 * 收起状态存 sessionStorage（按 batchId，跨刷新/重连/切换会话恢复、新批次不继
 * 承）；自动展开只对「上次成功读取后新出现的批次」解除收起（差集合并一次、不
 * 抢焦点；首查只播种已见集合不解除任何收起——刷新读到同一批题仍收起）。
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

/** 收起记忆的 sessionStorage 键（设计 §4.3）：batchId 数组（JSON）。会话与
 * 标签页存活期间保持；新批次不在集合里＝不继承收起。 */
var ASK_STATE_STORAGE_KEY = "dsh-async-tools:ask:v1";

/** 草稿身份键：会话 ID＋批次 ID＋题 ID（设计 §4.3 ASK-COLLAPSE-DRAFT-01——
 * 草稿、选中项按三段身份隔离，同题号不同批各自独立）。 */
function draftKeyOf(sessionId, batchId, questionId) {
  return sessionId + "\u0000" + batchId + "\u0000" + questionId;
}

/** 读回页签级待答状态记录；无 sessionStorage（无头测试/受限壳）、内容损坏或
 * 版本不符时返回 null（丢弃，不猜）。记录形：
 * `{v:1, generation, seen:[batchId], collapsed:[batchId],
 *   drafts:{ 会话\u0000批次\u0000题 三段身份键: {selected:[序号], custom:bool, draft:"文"} }}`
 * ——值带服务启动代与会话、批次、题身份；新服务代或已证不再可答的批题在模型
 * 侧修剪（见 createAskModel），损坏记录在这里整体丢弃。 */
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
    var seen = stringsOf(parsed.seen);
    var collapsed = stringsOf(parsed.collapsed);
    if (seen === null || collapsed === null) return null;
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
    return {
      v: 1,
      generation: typeof parsed.generation === "string" ? parsed.generation : null,
      seen: seen,
      collapsed: collapsed,
      drafts: drafts
    };
  } catch (err) {
    return null;
  }
}

/** 写回页签级待答状态记录；损坏环境（隐私模式/配额/序列化异常）静默降级——
 * 同一页面会话模型仍在，跨页不承诺（设计 §4.3）。禁止跨设备同步或重启后的
 * 同名题复用：记录只进本页签 sessionStorage。 */
function persistAskStateRecord(record) {
  try {
    if (typeof window === "undefined" || window === null
      || window.sessionStorage === undefined || window.sessionStorage === null) return;
    window.sessionStorage.setItem(ASK_STATE_STORAGE_KEY, JSON.stringify({
      v: 1,
      generation: record.generation,
      seen: Array.from(record.seen),
      collapsed: Array.from(record.collapsed),
      drafts: record.drafts
    }));
  } catch (err) { /* 隐私模式/配额：内存态仍生效 */ }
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
  // 新题已播集合与播报序号（ASK-ANNOUNCE-01）：复合键 batchId/questionId——与
  // lostAnswers/undelivered 的去重键、AskItem 的渲染键同一体系。集合只在成功读取
  // 的成功路径（代数检查通过后）变更：差集非空 → 播报并整体裁剪到当前集合（有界）；关闭 → 清空。
  var announcedKeys = new Set();
  var announceSeq = 0;
  // 页签级待答状态记录（ASK-COLLAPSE-DRAFT-01，设计 §4.3）：已见批次、收起批次
  // 与草稿/选中项同住 `dsh-async-tools:ask:v1`（值带服务启动代与会话、批次、题
  // 身份）。构造时读回；首个成功读取证实服务代更替时整体丢弃（新服务代不复活
  // 旧代的草稿与收起），损坏记录在读取层已丢弃。无 sessionStorage 的环境（无头
  // 测试/受限壳）降级为内存态。
  var askStateRecord = loadAskStateRecord();
  // 已见批次集合（自动展开判据，设计 §4.3）：按 batchId 记录上次成功读取已见
  // 的批次——「此前未提示的新批次」＝不在本集合的 batchId。首查（本生命周期
  // 的第一次成功读取）只播种集合、不解除任何收起（刷新/重连读到同一批题仍
  // 收起，需求 §4.2 恢复行）；此后新批次解除收起（新批次不继承，§4.2）。
  // 记录恢复时已见集合随记录回来（刷新不把旧批当新批重新展开）。
  var seenBatches = new Set(askStateRecord === null ? [] : askStateRecord.seen);
  var seenBatchesSeeded = askStateRecord !== null;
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
  // 记录整体写回（seen/collapsed/drafts 同一次落盘；generation 用当前协商值）。
  function persistAskState() {
    var drafts = {};
    draftsByIdentity.forEach(function (entry, key) { drafts[key] = entry; });
    persistAskStateRecord({
      generation: state.generation,
      seen: seenBatches,
      collapsed: collapsedBatches,
      drafts: drafts
    });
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
  // 会话观察集（设计 §4.3「客户端共用每秒一次的状态读取」+ 会话域 state）：面板
  // 挂载的会话与曾读到条目/名单的会话进入集合；每 tick 共享同一定时器，对每个
  // 观察会话各发一次会话域 state 读取。面板卸载后会话保持观察（粘性）——曾见
  // 题目或名单的会话继续轮询，徽标与迟到面貌不因切换视图丢失；从未打开过的
  // 会话不在集合内（无会话域枚举读取，见 ask-handoff 登记的边界）。
  var watchSessions = new Set();
  // 在途操作回执（ASK-STALE-STATE-01 客户端半边）：operationId → {action,
  // sessionId, at}。动作回执不明（空回执/传输拒绝）时保留，供下一次 state 读取
  // 携带核对（绝不自动重发）；明确成功/明确拒绝时移除。只在本页签内存，不跨
  // 会话恢复、不随组件刷新重发。
  var pendingReceipts = new Map();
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
    serverNow: 0, fetchedAt: 0, items: [], callFailed: null, answerRejectReason: null, answerRejectReasonKey: null,
    lostAnswers: [], undelivered: [], announceBySession: {},
    panelCollapsedBySession: {}, extendNoWaitingSession: null, lastActionSession: null,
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

  function notify() {
    seq += 1;
    state = { ...state }; // 引用稳定到下一次变更（useSyncExternalStore 的口径）
    listeners.forEach(function (listener) { listener(); });
  }

  /** 没送达的迟到答案记进面板（复合键 batchId/questionId——模型自命名
   * 的 questionId 跨批次会撞，单 questionId 会吞掉第二条丢失）。名单计入会话
   * 面貌计算——条目出列后面板不消失，报错必须被人看到并手动消除。kind 区分
   * 作答/不答（需求 5.7.7 两句丢失文案与出路句分档）。 */
  function recordLost(item, kind) {
    var key = item.batchId + "/" + item.questionId;
    if (state.lostAnswers.some(function (lost) { return lost.batchId + "/" + lost.questionId === key; })) return;
    state.lostAnswers = [...state.lostAnswers.slice(-19), {
      batchId: item.batchId, questionId: item.questionId, question: item.question,
      kind: kind,
      ...(typeof item.sessionId === "string" ? { sessionId: item.sessionId } : {})
    }];
    notify();
  }

  /** 记录缺席的提交（需求 §4.4：清扫/结清出列/交还）记进面板未送达名单——与
   * lostAnswers 同款复合键去重与「知道了」消除；名单计入会话面貌计算，条目随
   * 下轮轮询清空（记录不在，state() 不再列出）后面板不消失，报错不能闪现即逝。
   * 记录已不在、无可重试通道，出路写在文案（在所属会话中直接回复）。kind 区分
   * 作答/不答（需求 5.7.7 两句未送达文案与出路句分档）。 */
  function recordUndelivered(item, kind) {
    var key = item.batchId + "/" + item.questionId;
    if (state.undelivered.some(function (und) { return und.batchId + "/" + und.questionId === key; })) return;
    state.undelivered = [...state.undelivered.slice(-19), {
      batchId: item.batchId, questionId: item.questionId, question: item.question,
      kind: kind,
      ...(typeof item.sessionId === "string" ? { sessionId: item.sessionId } : {})
    }];
    notify();
  }

  /** 设计 §4.3：竞态补醒失败名单（state().lost，服务端内存账）随每次轮询并入本地
   * lostAnswers——复合键去重、被用户「知道了」消除过的键不回弹（服务端名单有
   * 上限自愈，这里的已消除集只挡重复打扰）。 */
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

  /** 每会话面貌（设计 §4.3，只由最新一次成功读取驱动）：
   * - waiting：仍有在等待的题（phase !== 'expired' 且未过服务端期限）；
   * - late：无在等题，但仍有条目（可补答）或 lostAnswers/undelivered 名单在场；
   * - none：全清。
   * @param {Map} batchesBySession - 每会话在场批次集合（含过期条目）。 */
  function faceOfSession(sessionId, batchesBySession) {
    var inWindow = state.items.some(function (it) {
      return (typeof it.sessionId === "string" ? it.sessionId : "") === sessionId
        && it.phase !== "expired" && it.expiresAt > state.serverNow;
    });
    if (inWindow) return "waiting";
    var hasItems = state.items.some(function (it) {
      return (typeof it.sessionId === "string" ? it.sessionId : "") === sessionId;
    });
    var hasNotice = state.lostAnswers.concat(state.undelivered).some(function (entry) {
      return (typeof entry.sessionId === "string" ? entry.sessionId : "") === sessionId;
    });
    return hasItems || hasNotice ? "late" : "none";
  }

  /** 载体发布/撤下（设计 §4.3）：同一会话面貌变化时**先撤后发**同键新实例（同域
   * 同键重复 publish 抛错）；askDomain 缺席（uiSession 服务不在本客户端）时静默
   * 降级。撤下分档：面板当时打开（该会话在场批次未全部收起）→ 延迟撤下——空态
   * 收尾（ask.empty）在延迟窗口内可见；面板收起 → 立即撤下。面貌变化会取消在途
   * 延迟撤下（新事实优先）。
   * @param {Map} batchesBySession - 每会话在场批次集合（本次成功读取后的新帧）。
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
      var face = faceOfSession(sessionId, batchesBySession);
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
      uiLang: uiLangOf(snap)
    };
  }

  function applyConfig(config) {
    state.enabled = config.enabled;
    state.uiLang = config.uiLang;
    if (config.enabled && timer === null) {
      // 重新开启推进代数并立即首查（设计 §4.3）：上个开启期的在途回执作废，
      // 新生命周期从当次状态起算，不等到第一个轮询间隔。
      lifecycle += 1;
      timer = window.setInterval(poll, ASK_STATE_POLL_MS);
      poll();
    } else if (!config.enabled && timer !== null) {
      // 关闭推进代数：清定时器与题目，此后到达的在途成功／失败回执都属
      // 旧代，不再写回隐藏状态。
      lifecycle += 1;
      window.clearInterval(timer);
      timer = null;
      state.items = [];
      state.serverNow = 0;
      state.fetchedAt = 0;
      // 会话域协商与在途登记随生命周期清（ASK-STALE-STATE-01）：服务代与未确认
      // 动作回执不跨生命周期——重开从首查重新协商。观察集保留（poll 随 timer
      // 停摆，集合只是身份缓存——面板重渲染幂等重记，开关往返不丢会话）。
      pendingReceipts.clear();
      state.generation = null;
      state.takeoverConfirmed = false;
      state.serviceGone = false;
      state.extendNoWaitingSession = null;
      state.lastActionSession = null;
      state.panelCollapsedBySession = {};
      state.lingerBySession = {};
      // 关闭同步清播报与收起记忆（ASK-ANNOUNCE-01/设计 §4.3）：已播集合清空、
      // 各会话播报区文本清空、已见批次重置（重开＝新生命周期，首查只播种不再
      // 解除收起）——不残留失效消息；重开按首查口径重新播报（开关往返的重复
      // 播报是显式操作的结果）。载体全撤（立即撤——关闭即卸面板，无空态收尾）。
      announcedKeys.clear();
      state.announceBySession = {};
      seenBatches.clear();
      seenBatchesSeeded = false;
      withdrawAllCarriers();
    }
  }

  function poll() {
    if (remote === undefined) return;
    var sessions = [];
    watchSessions.forEach(function (s) { sessions.push(s); });
    // 观察集为空（尚未有面板挂载、也未曾读到条目）→ 本次 tick 不发读取：
    // 会话域 state 需要会话身份，无身份的全局读不在契约内。
    if (sessions.length === 0) return;
    var seq = ++readSeq;
    var life = lifecycle;
    var results = [];
    var receipts = [];
    var done = 0;
    sessions.forEach(function (sid, index) {
      // 回执重查（ASK-STALE-STATE-01）：每个观察会话携带最近一条未确认动作的
      // 操作 ID——只核对，绝不自动重发。
      var receiptId = null;
      pendingReceipts.forEach(function (entry, opId) {
        if (entry.sessionId === sid) receiptId = opId;
      });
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
      results[index] = result;
      if (receiptId !== null && result && result.ok === true && result.value
        && typeof result.value.receipt === "object" && result.value.receipt !== null) {
        receipts.push({ sid: sid, opId: receiptId, receipt: result.value.receipt });
      }
      done += 1;
      if (done < sessions.length) return;
      const merged = mergeFrames(results);
      // 回执吸收不因读取处理抛错而跳过（监听器抛错时在途登记也照常撤销）。
      try {
        applyRead(seq, life, merged);
      } finally {
        absorbReceipts(receipts);
      }
    }
  }

  /** 多会话读取帧合并：任一成功帧在场即按成功处理（items/lost 按复合键去重——
   * 会话域读取各回各的会话；键去重同时防替身忽略 sessionId 时的重复帧）；
   * 全失败时取第一条回执作代表（serviceGone 判据沿用其 error.code）。 */
  function mergeFrames(results) {
    var good = [];
    for (var i = 0; i < results.length; i += 1) {
      if (results[i] && results[i].ok === true && results[i].value !== null
        && typeof results[i].value === "object") good.push(results[i]);
    }
    if (good.length === 0) {
      for (var j = 0; j < results.length; j += 1) {
        if (results[j] !== undefined) return results[j];
      }
      return undefined;
    }
    var base = good[0].value;
    var items = [];
    var itemKeys = new Set();
    var lost = [];
    var lostKeys = new Set();
    for (var k = 0; k < good.length; k += 1) {
      var frame = good[k].value;
      (Array.isArray(frame.items) ? frame.items : []).forEach(function (it) {
        if (!it || typeof it !== "object") return;
        var key = (typeof it.sessionId === "string" ? it.sessionId : "") + "\u0000"
          + (typeof it.batchId === "string" ? it.batchId : "") + "\u0000"
          + (typeof it.questionId === "string" ? it.questionId : "");
        if (itemKeys.has(key)) return;
        itemKeys.add(key);
        items.push(it);
      });
      (Array.isArray(frame.lost) ? frame.lost : []).forEach(function (lo) {
        if (!lo || typeof lo !== "string" && typeof lo !== "object") return;
        var key = (typeof lo.batchId === "string" ? lo.batchId : "") + "/"
          + (typeof lo.questionId === "string" ? lo.questionId : "");
        if (lostKeys.has(key)) return;
        lostKeys.add(key);
        lost.push(lo);
      });
    }
    return {
      ok: true,
      value: {
        serverNow: base.serverNow,
        generation: typeof base.generation === "string" ? base.generation : undefined,
        items: items,
        lost: lost
      }
    };
  }

  /** 回执核对吸收（ASK-STALE-STATE-01）：终局（accepted/rejected/undelivered）
   * 回执到达 → 移除在途登记（动作结果已由服务端落账；界面报错档维持既有口径）；
   * unconfirmed/inflight（未记录/旧代/在途）保留登记，下一次读取继续核对。 */
  function absorbReceipts(receipts) {
    var changed = false;
    receipts.forEach(function (entry) {
      var state2 = entry.receipt && typeof entry.receipt.state === "string" ? entry.receipt.state : "unconfirmed";
      if (state2 === "accepted" || state2 === "rejected" || state2 === "undelivered") {
        if (pendingReceipts.delete(entry.opId)) changed = true;
      }
    });
    if (changed) notify();
  }

  /** 状态回执的代数检查（设计 §4.3）：旧代（关闭／重开／卸载后到达）与
   * 同代内乱序的较旧回执直接丢弃——成功不写 items／serverNow，失败也不
   * 立 callFailed:'state'（迟到失败同样不得污染新生命周期）；动作类旗标
   * 与丢失／未送达名单不在此路径，不受影响。 */
  function applyRead(seq, life, result) {
    if (life !== lifecycle || seq <= appliedReadSeq) return;
    appliedReadSeq = seq;
    if (!result || result.ok !== true) {
      // 读取失败分流（设计 §4.3 ask.unavailable 三分支）：回执证实服务缺席
      //（gateway/invocation-unavailable 类，与连接重置探测同判据）→ 服务缺席
      // 档，面板已装配时显示 ask.unavailable（不与 stateFailed 同屏）；普通
      // 失败（无码/其他码）→ 维持 'state' 档自动重试，ask.unavailable 缺席。
      var gone = result && result.ok === false && result.error !== null
        && typeof result.error === "object"
        && result.error.code === "gateway/invocation-unavailable";
      if (gone) {
        state.serviceGone = true;
        if (state.callFailed === 'state') state.callFailed = null;
      } else {
        state.serviceGone = false;
        state.callFailed = 'state';
      }
      notify();
      return;
    }
    state.serviceGone = false;
    // 读取成功只清**自己**的失败档（'state'）——动作类旗标（'submit'/
    // 'answerRejected'/'extend'/'extendRejected'）保留到下一次同动作成功：
    // 失败处理器里的复查轮询会立即回来，无条件清会把刚立起的报错闪没。
    if (state.callFailed === 'state') state.callFailed = null;
    // 撤下分档判据「面板当时打开」按**上一帧**在场批次算（设计 §4.3）：清空式
    // 成功读取（新帧无题）发生时面板正开着——空态收尾（ask.empty）需要延迟
    // 窗口；新帧批次算的是撤下后的世界，不能当判据。
    var prevBatchesBySession = new Map();
    state.items.forEach(function (it) {
      var sid0 = typeof it.sessionId === "string" ? it.sessionId : "";
      if (!prevBatchesBySession.has(sid0)) prevBatchesBySession.set(sid0, new Set());
      prevBatchesBySession.get(sid0).add(it.batchId);
    });
    state.serverNow = result.value.serverNow;
    state.fetchedAt = Date.now();
    if (typeof result.value.generation === "string") state.generation = result.value.generation;
    // 新服务代丢弃旧记录（ASK-COLLAPSE-DRAFT-01，设计 §4.3）：记录带的服务代与
    // 当前读到的代不一致 → 草稿/选中项/收起/已见整体丢弃（新代不复活旧代状态，
    // 也不把旧代草稿误挂到同号新批）；记录无代（旧会话或替身环境）视同相容。
    // 只在首个带代读取判一次。
    if (askStateRecord !== null && typeof result.value.generation === "string") {
      if (askStateRecord.generation !== null
        && askStateRecord.generation !== result.value.generation) {
        collapsedBatches.clear();
        seenBatches.clear();
        seenBatchesSeeded = false;
        draftsByIdentity.clear();
        persistAskState();
      }
      askStateRecord = null;
    }
    state.items = result.value.items;
    // 粘性观察（设计 §4.3）：帧内出现的会话进入观察集——即使面板已切走，该会话
    // 的题目/名单仍继续轮询（迟到面貌与徽标不丢）。
    (Array.isArray(result.value.items) ? result.value.items : []).forEach(function (it) {
      if (it && typeof it.sessionId === "string" && it.sessionId !== "") watchSessions.add(it.sessionId);
    });
    state.takeoverConfirmed = true;
    // 新题识别与播报（ASK-ANNOUNCE-01，本轮按会话分组）：成功路径、代数检查后
    // ——旧代/乱序回执到不了这里，已播事实不被回退。差集非空才生成该会话的新
    // announce（同 items 重复轮询差集为空 → 引用不变 → DOM 文本不变，读屏只读
    // 变化）；文案只含数量、在播报时刻按生效 uiLang 冻结（首查＝本生命周期首个
    // 成功读取，该会话全部在场待答题合并成一条；读取失败路径在上方早退，不动
    // 已播集合）。
    var askT = askTranslator(state.uiLang, localeService);
    var currentKeys = new Set();
    var newKeysBySession = new Map();
    state.items.forEach(function (it) {
      var key = it.batchId + "/" + it.questionId;
      currentKeys.add(key);
      if (!announcedKeys.has(key)) {
        var sid = typeof it.sessionId === "string" ? it.sessionId : "";
        if (!newKeysBySession.has(sid)) newKeysBySession.set(sid, []);
        newKeysBySession.get(sid).push(key);
      }
    });
    if (newKeysBySession.size > 0) {
      var nextAnnounce = Object.assign({}, state.announceBySession);
      newKeysBySession.forEach(function (keys, sid) {
        announceSeq += 1;
        nextAnnounce[sid] = {
          text: askT(keys.length === 1 ? "ask.announceOne" : "ask.announce")
            .replace("{题数}", String(keys.length)),
          seq: announceSeq
        };
      });
      state.announceBySession = nextAnnounce;
    }
    // 已播集合裁剪到当前集合（有界）：一个复合键只能随批次接管产生（batchId 每次
    // 接管唯一生成），条目离开列表只因其落定、批次出列、清扫或交还——同键不会重
    // 现；能使旧键「复活」的旧回执已被代数检查挡在计算之前。
    announcedKeys = currentKeys;
    // 收起状态与自动展开（设计 §4.3）：按最新成功读取算每会话在场批次；首查只
    // 播种已见集合（刷新/重连读到同一批题仍收起，需求 §4.2 恢复行），此后新出现
    // 的批次从收起集合中移除（新批次不继承收起，§4.2）——合并一次、不抢焦点。
    var batchesBySession = new Map();
    state.items.forEach(function (it) {
      var sid2 = typeof it.sessionId === "string" ? it.sessionId : "";
      if (!batchesBySession.has(sid2)) batchesBySession.set(sid2, new Set());
      batchesBySession.get(sid2).add(it.batchId);
    });
    if (!seenBatchesSeeded) {
      batchesBySession.forEach(function (set) { set.forEach(function (b) { seenBatches.add(b); }); });
      seenBatchesSeeded = true;
    } else {
      var freshBatches = new Set();
      batchesBySession.forEach(function (set) {
        set.forEach(function (b) {
          if (!seenBatches.has(b)) freshBatches.add(b);
        });
      });
      if (freshBatches.size > 0) {
        freshBatches.forEach(function (b) {
          seenBatches.add(b);
          collapsedBatches.delete(b);
        });
        persistAskState();
      }
      // 已见集合裁剪到当前在场批次（有界）：批次出列/清扫后同键不复活（batchId
      // 每次接管唯一生成）；能使旧批次「复活」的旧回执已被代数检查挡在前面。
      seenBatches = new Set();
      batchesBySession.forEach(function (set) { set.forEach(function (b) { seenBatches.add(b); }); });
    }
    // 载体同步（设计 §4.3）：只由本次成功读取驱动的每会话面貌计算发布/撤下——
    // 读取失败路径在上方早退，不动载体。撤下分档用上一帧批次判「面板当时打开」。
    syncCarriers(batchesBySession, prevBatchesBySession);
    // 收起集合按在场批次修剪（设计 §4.3：每次成功读取后按在场 batchId 修剪——
    // 离场批次键即时清理，防无界增长）。放在载体同步**之后**：撤下分档判据
    //（panelOpenNow 按上一帧批次查本集合）须用修剪前集合——全收起面板在批次
    // 全部离场的帧，收起键尚未被清，「当时收起→立即撤下」判得准；若修剪在前，
    // 离场键被清会让分档误判「当时打开」，空态短暂弹出、撤下被延迟。以本次
    // 快照在场集为准（首查帧同样执行）：刷新/重连恢复的在场键不受影响，恢复
    // 的离场键即时清理（batchId 唯一，被清的键不会以同键复活误伤之后的新批）。
    // 有删除时同步写回，防重启后旧键从持久层复活。
    var presentBatchIds = new Set();
    batchesBySession.forEach(function (set) { set.forEach(function (b) { presentBatchIds.add(b); }); });
    var prunedCollapsed = false;
    collapsedBatches.forEach(function (b) {
      if (!presentBatchIds.has(b)) { collapsedBatches.delete(b); prunedCollapsed = true; }
    });
    // 草稿修剪（ASK-COLLAPSE-DRAFT-01，设计 §4.3）：批不在本次权威读取在场集
    // ＝已证不再可答——该批全部草稿/选中项丢弃（题落定随批次出列走同一路径；
    // 读取失败不进这里，不按空名单清草稿）。
    var prunedDrafts = false;
    Array.from(draftsByIdentity.keys()).forEach(function (key) {
      var parts = key.split("\u0000");
      if (parts.length === 3 && !presentBatchIds.has(parts[1])) {
        draftsByIdentity.delete(key);
        prunedDrafts = true;
      }
    });
    if (prunedCollapsed || prunedDrafts) persistAskState();
    // 同步后重算收起快照（自动展开与修剪都可能已改变收起集合）。
    var collapsedSnapshot = {};
    batchesBySession.forEach(function (set, sid3) {
      var allCollapsed = true;
      set.forEach(function (batchId) {
        if (!collapsedBatches.has(batchId)) allCollapsed = false;
      });
      collapsedSnapshot[sid3] = allCollapsed;
    });
    state.panelCollapsedBySession = collapsedSnapshot;
    absorbServerLost(result.value.lost);
    notify();
  }

  function onVisibility() {
    if (document.visibilityState !== "visible" || !state.enabled) return;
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

  var actions = {
    /** 面板会话登记（设计 §4.3 会话域 state）：挂载面板的会话进入观察集，poll
     * 按 it 发起会话域读取。幂等（Set），渲染期调用安全（只动集合不动 state）。 */
    notePanelSession: function (sessionId) {
      if (typeof sessionId !== "string" || sessionId === "") return;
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
      if (remote === undefined) { onDone(false); return; }
      // 动作归属会话（§4.3 失败档会话化）：提交族失败只在所属会话的面板报。
      state.lastActionSession = typeof item.sessionId === "string" ? item.sessionId : null;
      // busy 恰一次释放（§4.3）：任何出口（含回执处理自身异常时的终态回退处理）
      // 都必须释放按钮；重复释放与「异常悬置 busy」都不发生。
      var settled = false;
      var release = function (ok) {
        if (settled) return;
        settled = true;
        onDone(ok);
      };
      // 操作 envelope（ASK-STALE-STATE-01，设计 §4.3）：三动作共同字段
      // {action, sessionId, operationId, generation}——operationId 客户端生成
      //（带代标签与创建时刻，服务端按 5 分钟受理窗与同 ID 去重）；回执不明
      //（空回执/传输拒绝）时登记在途，下一次 state 读取只核对、不自动重发。
      var operationId = newOperationId(state.generation);
      pendingReceipts.set(operationId, {
        action: "answer",
        sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
        at: Date.now()
      });
      var clearPending = function () { pendingReceipts.delete(operationId); };
      // 已知缺口（未处理，ignore 同形）：这里没有延长动作（extendSession）的两处防护——
      // RPC 调用本身同步抛错会原样冒到点击处（onDone 零次、在途登记留着），末端回退
      // 处理里的通知或复查读取再抛错会成为未处理的拒绝。
      remote.answer({
        action: "answer",
        sessionId: typeof item.sessionId === "string" ? item.sessionId : "",
        operationId: operationId,
        generation: state.generation === null ? undefined : state.generation,
        batchId: item.batchId,
        questionId: item.questionId,
        selected: selected,
        custom: custom
      })
        .then(function (result) {
          // 封套与载荷先行（§4.3，RPC-SHAPE/R-02）：只有合法的 ok:true／ok:false
          //（error 对象）才谈业务判读；其余（回执不可读、缺 ok、ok 非布尔、
          // ok:true 无对象 value、ok:false 无对象 error）＝无有效确认——不能断定
          // 执行与否，不伪成功也不伪失败、不读空回执字段。保留在途登记（下一次
          // state 读取继续核对，绝不自动重发），立即刷新一次，释放恰一次。
          var envelope = readAskReceipt(result);
          if (envelope === "unconfirmed") {
            state.callFailed = 'submit';
            notify();
            release(false);
            poll();
            return;
          }
          // 成功只有两种回执；failed（迟到注入没送达）与记录缺席的 gone
          // （undelivered，需求 §4.4）都记可消除报错名单，普通 gone 交轮询收敛。
          if (envelope === "rejected") {
            // 失败三分——ok:false（error 对象）是宿主**明确拒绝**（请求已送达、
            // 被拒，服务端拒绝通道零副作用——可断定未执行）；与 RPC 拒绝
            //（'submit'，执行与否未知）分开报，不混说"未送达"。回执 error 按
            // gateway 契约携带 {code,message,details}：message 保留 agentLang
            // 模型文案；同时保存 details.reasonKey，供面板按 uiLang 翻译本包
            // 已知原因。未知或无键的原因保留原串。
            clearPending();
            // 代失配（ASK-STALE-STATE-01）：服务已换代，动作未执行——按「未收到
            // 确认」档交回（内容拒绝文案不适用），立即复查协商新代后再由用户重发。
            if (result.error.code === "async-tools/stale-generation") {
              state.callFailed = 'submit';
              notify();
              release(false);
              poll();
              return;
            }
            state.callFailed = 'answerRejected';
            state.answerRejectReason = typeof result.error.message === "string" && result.error.message !== ""
              ? result.error.message : null;
            state.answerRejectReasonKey = result.error.details
              && typeof result.error.details.reasonKey === "string"
              ? result.error.details.reasonKey : null;
            notify();
            release(false);
            return;
          }
          var outcome = result.value !== undefined && result.value !== null ? result.value.outcome : undefined;
          // 载荷形状（返修八②）：outcome ∈ 四值枚举（'delivered'/'late'/'gone'/
          // 'failed'）；其余（value 缺 outcome 字段、空对象 value、未知串）＝
          // 无有效确认——保留在途、立即刷新，不按失败路径清在途。
          if (outcome !== "delivered" && outcome !== "late"
            && outcome !== "gone" && outcome !== "failed") {
            state.callFailed = 'submit';
            notify();
            release(false);
            poll();
            return;
          }
          if (outcome !== "delivered" && outcome !== "late") {
            // 两种失败都进名单而非旗标：failed 形态题目回滚 open 待重投
            // （ASK-LATE-FAILED-RETRY，需求 §4.4）——条目仍留在面板；gone＋
            // undelivered 形态条目随下轮轮询清空。纯旗标会连面板一起消隐（座位
            // 渲染条件只认 items/名单），报错必须被人看到并手动消除。他处已落定的普通 gone 不记
            // 名——题目已有答案，交轮询收敛，不是未送达。
            clearPending();
            if (outcome === "failed") recordLost(item, "answer");
            if (outcome === "gone" && result.value !== undefined && result.value !== null
              && result.value.undelivered === true) recordUndelivered(item, "answer");
            release(false);
            return;
          }
          // 成功只清**本动作族**的旗标（'submit'/'answerRejected'）——延长族
          // （'extend'/'extendRejected'）与读取档（'state'）不受牵连；丢失/未送达
          // 名单是逐条事实记录，不随成功清除（「知道了」手动消除）。
          clearPending();
          if (state.callFailed === 'submit' || state.callFailed === 'answerRejected') {
            state.callFailed = null;
            state.answerRejectReason = null;
            state.answerRejectReasonKey = null;
          }
          release(true);
          poll();
        }, function () {
          // RPC 拒绝＝没有确认（'submit'，可重试）——不确定结果不能断定"未送达"
          // （服务端可能已执行，只是响应丢失）。立即复查一次（在途登记保留，
          // state 读取携带 operationId 核对；返修八④）。
          state.callFailed = 'submit';
          notify();
          release(false);
          poll();
        })
        .catch(function (error) {
          // 动作链末端的回退处理（§4.3）：回执处理或其后续（记名单/轮询）自身异常
          // 不当悬置 busy——记日志、按「未收到确认」档释放按钮并立即复查
          //（返修八④：getter 抛错路径同样补 poll）。
          if (typeof console !== "undefined" && console && typeof console.error === "function") {
            console.error("[dsh-async-tools] ask answer handling failed", error);
          }
          state.callFailed = 'submit';
          notify();
          release(false);
          poll();
        });
    },
    ignore: function (item, onDone) {
      if (remote === undefined) { onDone(false); return; }
      // 动作归属会话（§4.3 失败档会话化）：与 answer 同口径。
      state.lastActionSession = typeof item.sessionId === "string" ? item.sessionId : null;
      // busy 恰一次释放：与 answer 同构（§4.3）。
      var settled = false;
      var release = function (ok) {
        if (settled) return;
        settled = true;
        onDone(ok);
      };
      // 操作 envelope 与在途登记（ASK-STALE-STATE-01）：与 answer 同构。
      var operationId = newOperationId(state.generation);
      pendingReceipts.set(operationId, {
        action: "ignore",
        sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
        at: Date.now()
      });
      var clearPending = function () { pendingReceipts.delete(operationId); };
      // 已知缺口（未处理，answer 同形）：这里没有延长动作（extendSession）的两处防护——
      // RPC 调用本身同步抛错会原样冒到点击处（onDone 零次、在途登记留着），末端回退
      // 处理里的通知或复查读取再抛错会成为未处理的拒绝。
      remote.ignore({
        action: "ignore",
        sessionId: typeof item.sessionId === "string" ? item.sessionId : "",
        operationId: operationId,
        generation: state.generation === null ? undefined : state.generation,
        batchId: item.batchId,
        questionId: item.questionId
      })
        .then(function (result) {
          // 封套与载荷先行（§4.3，RPC-SHAPE/R-02——与 answer 同判）：畸形/空回执
          // ＝无有效确认——保留在途、立即刷新、释放恰一次、不自动重发。
          var envelope = readAskReceipt(result);
          if (envelope === "unconfirmed") {
            state.callFailed = 'submit';
            notify();
            release(false);
            poll();
            return;
          }
          if (envelope === "rejected") {
            // 与 answer 共用拒绝状态：同时更新原串与原因键，避免沿用上次作答的键。
            // 忽略路径现无自有拒绝生产者；未知或无键的 message 在面板原样显示。
            clearPending();
            // 代失配（ASK-STALE-STATE-01）：动作未执行——按「未收到确认」档交回
            // 并立即复查协商新代（内容拒绝文案不适用）。
            if (result.error.code === "async-tools/stale-generation") {
              state.callFailed = 'submit';
              notify();
              release(false);
              poll();
              return;
            }
            state.callFailed = 'answerRejected';
            state.answerRejectReason = typeof result.error.message === "string" && result.error.message !== ""
              ? result.error.message : null;
            state.answerRejectReasonKey = result.error.details
              && typeof result.error.details.reasonKey === "string"
              ? result.error.details.reasonKey : null;
            notify();
            release(false);
            return;
          }
          var outcome = result.value !== undefined && result.value !== null ? result.value.outcome : undefined;
          // 载荷形状（返修八②）：与 answer 同判——outcome ∈ 四值枚举，其余＝
          // 无有效确认（保留在途、立即刷新）。
          if (outcome !== "delivered" && outcome !== "late"
            && outcome !== "gone" && outcome !== "failed") {
            state.callFailed = 'submit';
            notify();
            release(false);
            poll();
            return;
          }
          if (outcome !== "delivered" && outcome !== "late") {
            clearPending();
            if (outcome === "failed") recordLost(item, "ignore");
            // 与作答同口径（需求 §4.4）：忽略提交命中记录缺席 → 未送达名单。
            if (outcome === "gone" && result.value !== undefined && result.value !== null
              && result.value.undelivered === true) recordUndelivered(item, "ignore");
            release(false);
            return;
          }
          // 与 answer 同族：成功清提交族旗标与拒绝原因；名单不随成功清除。
          clearPending();
          if (state.callFailed === 'submit' || state.callFailed === 'answerRejected') {
            state.callFailed = null;
            state.answerRejectReason = null;
            state.answerRejectReasonKey = null;
          }
          release(true);
          poll();
        }, function () {
          // RPC 拒绝＝没有确认：立即复查一次（在途保留；返修八④）。
          state.callFailed = 'submit';
          notify();
          release(false);
          poll();
        })
        .catch(function (error) {
          // 动作链末端的回退处理（§4.3）：与 answer 同构——立即复查（返修八④）。
          if (typeof console !== "undefined" && console && typeof console.error === "function") {
            console.error("[dsh-async-tools] ask ignore handling failed", error);
          }
          state.callFailed = 'submit';
          notify();
          release(false);
          poll();
        });
    },
    /** 需求 §4.3：组级延长——回执 {extended:n}；成功后立即补一次轮询（新期限经
     * serverNow 校准显示，本地不猜）。失败按失败三分：明确拒绝（'extendRejected'）
     * ≠ 未收到确认（'extend'——可能已生效）。两条失败路径都立即 poll() 复查
     * 真实期限——用户据刷新后的剩余时间决定是否再点（每次点击继续累加，不伪幂等）。
     * 成功回执的 `extended` 只读一次成普通值，判读与「无在窗批」组装用同一读值。
     * RPC 调用本身同步抛错（方法已撤下或替身直接抛错）时请求从未发出：同样按
     * 'extend' 收尾，但在途登记撤销、不向调用方抛出（Promise 拒绝时请求可能已
     * 送达，登记保留）。 */
    extendSession: function (sessionId, onDone) {
      if (remote === undefined) { if (onDone) onDone(false); return; }
      // 动作归属会话（§4.3 失败档会话化）：加时族失败只在所属会话的面板报；
      // 每次新请求先清上一次的「无在窗批」标记。
      state.lastActionSession = typeof sessionId === "string" ? sessionId : null;
      state.extendNoWaitingSession = null;
      // 操作 envelope 与在途登记（ASK-STALE-STATE-01，新契约 §4.3）：首效固定
      // 目标，同 ID 重放只读原回执（不重复累加）；新点击＝新 operationId。
      var operationId = newOperationId(state.generation);
      pendingReceipts.set(operationId, { action: "extend", sessionId: sessionId, at: Date.now() });
      var clearPending = function () { pendingReceipts.delete(operationId); };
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
      // 或留下未处理的拒绝。下面两条回退路径（RPC 调用同步抛错、Promise 链末端）
      // 共用。
      var report = function (failure) {
        if (typeof console !== "undefined" && console && typeof console.error === "function") {
          console.error("[dsh-async-tools] ask extend handling failed", failure);
        }
      };
      var guarded = function (step) {
        try {
          step();
        } catch (failure) {
          report(failure);
        }
      };
      try {
        remote.extend({
          action: "extend",
          sessionId: typeof sessionId === "string" ? sessionId : "",
          operationId: operationId,
          generation: state.generation === null ? undefined : state.generation
        }).then(function (result) {
          // 封套与载荷先行（§4.3，RPC-SHAPE/R-02——与提交族同判）：可证写前拒绝
          //（error 对象且 code ∈ 已知零副作用码集）＝明确拒绝；合法 ok:true 还须
          // value 为对象且 extended 是非负安全整数——其余（回执不可读、缺 ok、ok 非
          // 布尔、ok:true 无对象 value、extended 非法、gateway/internal／未知码）
          // 一律「无有效确认」（'extend'——可能已生效），不冒充成功、不报无在窗
          // 批、保留在途登记（state 读取继续核对，不自动重发）、立即复查。
          var envelope = readAskReceipt(result);
          if (envelope === "rejected") {
            clearPending();
            // 代失配（ASK-STALE-STATE-01）：加时未执行——按「未收到确认」档交回
            // 并立即复查协商新代；其余明确拒绝按 'extendRejected'。
            if (result.error.code === "async-tools/stale-generation") {
              state.callFailed = 'extend';
            } else {
              state.callFailed = 'extendRejected';
            }
            notify();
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
            clearPending();
            // 无在窗批也是成功（服务端契约 extended:0）——面板按 5.7.7 的「没有
            // 还在等待回答的问题」行如实说明：请求送达了、也执行了，只是没有可
            // 加时的批次（该行在需求里属明确拒绝档；本包服务端把 0 例作成功回
            // 执，本行按结果事实触发，见本轮偏差登记）。
            if (extended === 0) {
              state.extendNoWaitingSession = sessionId;
            }
            // 成功只清**本动作族**（'extend'/'extendRejected'）——提交族旗标
            // （'submit'/'answerRejected'）与读取档（'state'）不受牵连。
            if (state.callFailed === 'extend' || state.callFailed === 'extendRejected') state.callFailed = null;
            poll();
          } else {
            // 无有效确认（可能已生效）：保留在途、立即复查真期限，不自动重发。
            state.callFailed = 'extend';
            notify();
            poll();
          }
          finish(ok);
        }, function () {
          state.callFailed = 'extend';
          notify();
          // 无确认也可能已生效——先 poll 复查真期限（在途登记随 state 读取核对，
          // 不自动重发），再由用户决定是否重试。
          poll();
          finish(false);
        }).catch(function (error) {
          // 动作链末端的回退处理（§4.3）：回执处理自身异常不悬置 busy——记日志、
          // 按「未收到确认」档收尾（可能已生效，在途登记保留，复查交 poll）。
          // once guard 保证 onDone 总恰一次（返修八③：首次调用后抛错落入此分支
          // 不再重复回调）。answer／ignore 的同形末端仍是未逐个保护的旧形态，
          // 见其调用处的已知缺口注释。
          report(error);
          guarded(function () {
            state.callFailed = 'extend';
            notify();
          });
          guarded(poll);
          guarded(function () { finish(false); });
        });
      } catch (error) {
        // RPC 调用本身同步抛错（方法已撤下后 remote.extend 为 undefined，或装载环境
        // 替身直接抛错／返回值无 then）：请求从未发出——与 Promise 拒绝分支的差别
        // 只在在途登记：这里撤销（不留给后续 state 读取核对），其余同「未收到确认」
        // 档。错误按动作链末端同一句式记录；收尾自身出错（通知抛错、复查读取发
        // 不出、onDone 抛错）同样只记录，不向调用方（按钮 onClick）抛出。
        report(error);
        guarded(function () {
          clearPending();
          state.callFailed = 'extend';
          notify();
        });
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
    /** 面板收起/展开（设计 §4.3）：收起把该会话当前在场批次记进收起集合（持久
     * sessionStorage，跨刷新/重连/切换会话恢复；新批次不在集合＝不继承收起）；
     * 展开清空该会话全部在场批次的收起位。面板折叠时条目不渲染、载体可撤，不
     * 抢焦点。收起只改显示——草稿/选中项留在记录里（ASK-COLLAPSE-DRAFT-01），
     * 展开或刷新后由模型还原。 */
    togglePanel: function (sessionId, collapse) {
      var batches = new Set();
      state.items.forEach(function (it) {
        if ((typeof it.sessionId === "string" ? it.sessionId : "") === sessionId) batches.add(it.batchId);
      });
      batches.forEach(function (batchId) {
        if (collapse) collapsedBatches.add(batchId);
        else collapsedBatches.delete(batchId);
      });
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
      // 监听已清、界面不再消费快照。观察集与在途回执登记一并清（内存态，
      // 不跨组件生命周期重发）。
      lifecycle += 1;
      if (timer !== null) window.clearInterval(timer);
      withdrawAllCarriers();
      watchSessions.clear();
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
  // 可读宽度），高度自适应、条目多时内部滚动；空态收尾（ask.empty）同一容器内显示。
  + ".ats-ask-panel{width:100%;max-width:680px;max-height:60vh;overflow:auto;"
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
  + ".ats-ask-empty{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px}"
  + ".ats-ask-extend{background:none;border:.5px solid "
  + "var(--dsw-alias-border-l4);border-radius:8px;cursor:pointer;"
  + "color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;"
  + "padding:2px 8px;min-height:24px;box-sizing:border-box}"
  + ".ats-ask-q{padding:6px 0}"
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
  + ".ats-ask-optdesc{color:var(--dsw-alias-label-tertiary);font-size:12px}"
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
  + ".ats-ask-reason{color:var(--dsw-alias-state-error-primary);font-size:12px;margin:4px 0 0}"
  + ".ats-ask-submit:disabled{opacity:.5;cursor:not-allowed}"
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
  + ".ats-ask-submit{border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;"
  + "background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-layer-3);"
  // VIS-ACTION-TIER-01：44px 操作档（提交）——与「不答」同排同高；主次差
  // 异只走底色与描边。
  + "cursor:pointer;font:inherit;font-size:13px;padding:4px 12px;"
  + "min-height:44px;box-sizing:border-box}"
  // VIS-ACTION-TIER-01：44px 操作档（不答）——与提交同排同高，不以缩小提交
  // 点击区换取外观一致（同档抬升）；差异只走底色与描边。
  + ".ats-ask-skip{border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;"
  + "background:none;color:var(--dsw-alias-label-secondary);cursor:pointer;"
  + "font:inherit;font-size:13px;padding:4px 12px;min-height:44px;box-sizing:border-box}"
  + ".ats-ask-left{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:12px;"
  + "display:inline-flex;align-items:center;gap:8px}"
  + ".ats-ask-expired{color:var(--dsw-alias-state-warn-primary);font-size:12px}"
  // 可补答标记（需求 5.7.7）：文字徽标＋说明行——区分不靠唯一颜色（文字自足）。
  + ".ats-ask-late{border:.5px solid var(--dsw-alias-border-l4);border-radius:6px;"
  + "padding:1px 6px;font-size:12px;color:var(--dsw-alias-label-secondary)}"
  + ".ats-ask-latenote{color:var(--dsw-alias-label-tertiary);font-size:12px}"
  + ".ats-ask-failed{color:var(--dsw-alias-state-error-primary);font-size:12px;margin:4px 0}"
  // 丢失名单的出路行（需求 5.7.7 lostRetryPanel 等）：从属其报错行的弱化行。
  + ".ats-ask-howto{color:var(--dsw-alias-label-tertiary)}"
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
    //（记录是控件外的权威——组件卸载/重挂由它还原）。
    var next = reducer(selection, action);
    rawDispatch(action);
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
  var setDraft = function (value) {
    rawSetDraft(value);
    if (typeof ask?.actions?.noteDraft === "function") {
      ask.actions.noteDraft(item, { draft: value });
    }
  };
  var busyRef = React.useRef(false);
  var rerender = React.useState(0)[1];
  // 「不答」的独立忙碌位（需求 5.7.7 skipping 行）：与提交共用 busyRef 互斥，
  // 另以镜像 state 驱动按钮文案（正在标记为不答…）——ref 变化不触发渲染，
  // rerender() 由动作入口与回调各自触发一次。
  var skippingPair = React.useState(false);
  var skipping = skippingPair[0];
  var setSkipping = skippingPair[1];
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
    if (inWindow) {
      // 需求 5.7.7（行 809）：仍在等待时倒计时与**可查看的截止时刻**并排——
      // {时间} 真实剩余，{截止时间} 当前批次实际截止时间（界面语言＋本地时区）。
      deadlineNode = React.createElement("span", {
        className: "ats-ask-left"
      },
        React.createElement("span", { className: "ats-ask-remaining" },
          t("ask.deadline").replace("{时间}", formatSeconds(leftMs, t))),
        React.createElement("span", { className: "ats-ask-deadline-at" },
          t("ask.deadlineAt").replace("{截止时间}", formatDeadline(item.expiresAt, props.langTag))));
    } else if (props.stateStale === true) {
      deadlineNode = React.createElement("span", {
        className: "ats-ask-left ats-ask-expired"
      }, t("ask.deadline.last").replace("{截止时间}", formatDeadline(item.expiresAt, props.langTag)));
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
    if (busyRef.current || composingRef.current || gestureComposingRef.current || !valid) return;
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
    if (busyRef.current) return;
    busyRef.current = true;
    setSkipping(true);
    rerender(function (n) { return n + 1; });
    ask.actions.ignore(item, function () {
      busyRef.current = false;
      setSkipping(false);
      rerender(function (n) { return n + 1; });
    });
  }
  // 题号进 DOM id 前先 encodeURIComponent（ASK-QUESTION-ID-AX）：宿主对题号无字符
  // 限制（含 HTML ASCII 空白 SPACE/TAB/LF/FF/CR，探针证实原串往返），空白直拼会使
  // aria-labelledby 按 IDREF 分词把 id 拆成多个不存在的引用——选项组失去可及名称。
  // 编码可逆，不同题号不碰撞（"a b"→a%20b、"a\tb"→a%09b）；不能用「空白统一替
  // 换成某字符」——那会让两个题号撞同一 DOM id、第二组挂错题干。
  var questionDomId = "ats-q-" + item.batchId + "-" + encodeURIComponent(item.questionId);
  var optionRole = multi ? "checkbox" : "radio";
  var customOn = function () { dispatch({ type: "customOn", multiSelect: multi }); };
  var options = item.options.map(function (option, index) {
    // 选项身份＝题内序号（RA-OPTION-IDENTITY）：key/选中判定/动作载荷都用序号
    // ——同标签不同说明的选项各自独立（React 重复 key 消除、aria-checked 逐钮
    // 独立）；可用名称靠选项体自含的说明文本区分（A10）。
    var on = selection.presets.has(index);
    return React.createElement("button", {
      key: "opt-" + index, type: "button", className: "ats-ask-opt",
      role: optionRole, "aria-checked": on ? "true" : "false",
      "data-selected": on ? "true" : "false", "data-multi": multi ? "true" : "false",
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
  return React.createElement("div", { className: "ats-ask-q", "data-composing": composing ? "true" : "false" },
    React.createElement("p", { className: "ats-ask-text", id: questionDomId }, item.question),
    React.createElement("div", {
      className: "ats-ask-opts", role: multi ? "group" : "radiogroup",
      "aria-labelledby": questionDomId,
      // 选项组的可及名称带上题型档（需求 5.7.7 choiceSingle/choiceMulti）——
      // 读屏在进入选项组时即知「单选」还是「多选」，不必从交互试探。
      "aria-label": t(multi ? "ask.choiceMulti" : "ask.choiceSingle")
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
        React.createElement("textarea", {
          className: "ats-ask-input", rows: 3, value: draft,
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
        }))),
    React.createElement("div", { className: "ats-ask-row" },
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
        // 同样禁用——不凭缓存题目状态提交。
        disabled: !valid || busyRef.current || composing || props.stateUnverified === true
      }, t(busyRef.current ? "ask.submitting" : "ask.answer")),
      React.createElement("button", {
        type: "button", className: "ats-ask-skip", onClick: skip,
        disabled: props.stateUnverified === true
      }, t(props.skipping === true ? "ask.skipping" : "ask.ignore")),
      deadlineNode),
    (composing || !valid) && !busyRef.current
      ? React.createElement("p", { className: "ats-ask-reason" },
          // 就近原因（需求 5.7.7）：组合期优先于空白自定义/未选择——用户先完成
          // 输入，再谈有效性；未选择档按题型分单选/多选两句。
          t(composing ? "ask.composing" : customBlank ? "ask.needCustom" : multi ? "ask.needAnswerMulti" : "ask.needAnswer"))
      : null);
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
 * 会话内待答面板（设计 §4.3，本轮）：conversation.input.dock 独立槽的渲染体，
 * 随每个会话视图常驻（不依赖待回答聚合赢家——原生审批/提问在场时同样可操作，
 * ASK-APPROVAL-VISIBILITY-01）。宿主把槽 ownerProps（`{sessionId, session}` 等）
 * 摊给 entry；本面板按 `sessionId` 过滤会话域轮询快照（items／lost／
 * undelivered／失败档），同一份轮询喂所有会话视图。标题行（需求 5.7.7）：可操作
 * 标题（展开/收起按钮，aria-expanded＋aria-controls 关联面板体）＋两类摘要
 *（只显正数；单复数变体键）＋「增加等待时间」；收起时标题行仍是唯一的组内
 * 状态入口。标题状态句（§4.3）：首读中 → 正在读取问题…；读取失败且无缓存 →
 * 待答题数未知；读取失败但有缓存 → 正在显示上次读取的问题（条目照旧渲染、提交
 * 入口关闭——不凭缓存状态作答）；状态句只在面板在场（有题、延迟撤下窗口或故障档）
 * 时可见——无题且无故障、不在窗口时面板不渲染、只留播报区（ASK-PANEL-EMPTY-01），
 * 首次读取失败且从未成功读过同样不渲染。全清空态收尾（ask.empty）在条目清空的延迟
 * 窗口内可见。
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
  // 两类摘要（需求 5.7.7）：在等＝phase 未过窗且未到服务端期限；可补答＝其余
  // 条目（过期题仍在面板）。只显正数——0 不占位；单复数走变体键。
  var serverNow = state.serverNow;
  var waitingCount = 0;
  var lateCount = 0;
  items.forEach(function (it) {
    if (it.phase !== "expired" && it.expiresAt > serverNow) waitingCount += 1;
    else lateCount += 1;
  });
  var extendNoWaiting = state.extendNoWaitingSession === sessionKey;
  var stateUnverified = state.callFailed === 'state';
  // 动作失败档的会话归属（§4.3）：提交/加时属于特定会话——只在所属会话的面板
  // 报，不在别家面板冒充；读取档（'state'）是全局轮询的事实，各面板都报。
  var actionHere = typeof state.lastActionSession !== "string"
    || state.lastActionSession === sessionKey;
  // 无题消隐（ASK-PANEL-EMPTY-01；需求 5.7.7「不保留面板入口」、:467「无已知题的读取
  // 失败不生成一张问题卡」、设计 §4.3「成功读取明确无题及无动作故障后撤入口，已打开
  // 才允许空态收尾」）：本会话无题、无名单、无待处理故障、不在延迟撤下窗口 → 面板
  // 不渲染，只留播报区（live region 须常驻，首题到来靠文本变化触发朗读，J51）。首读
  // 在途（尚无任何成功读取）同样不渲染——需求 5.7.7「正在读取」限定已打开的面板。
  // 首次读取失败且从未成功读过也不渲染（:467）；有过成功读取后的失败照常显示故障行。
  // 延迟窗口内 lingerBySession 为 true，空态收尾行（下方 ask.empty）照常可见，窗口过
  // 后只剩播报区。从未有在等题的会话不进窗口——接管刚开、一题都没有时即不渲染。
  var hasFault = state.serviceGone || state.assemblyUnavailable
    || (stateUnverified && state.fetchedAt !== 0)
    || (actionHere && state.callFailed !== null && state.callFailed !== 'state')
    || extendNoWaiting;
  // 测试里有手工拼的快照替身（如 J51 的 makeModel）不含 lingerBySession：缺席视同不在窗口。
  var lingering = state.lingerBySession !== undefined && state.lingerBySession[sessionKey] === true;
  var panelVisible = items.length > 0 || lost.length > 0 || undelivered.length > 0
    || hasFault || lingering;
  // 返回树形态（实现盲审 M1）：两种形态都返回 Fragment，面板 div（key "panel"）与播报区
  //（key "announcer"）是位置稳定的兄弟节点——面板不可见时面板位为 false（React 不渲染、
  // 位置保留）。播报区不得随面板形态移动：根类型 Fragment→div 或子节点位置变化都会让
  // React 卸载再挂载 live region，而挂载时的初始文本（首题「新增 1 个待答问题」）多数
  // 读屏不朗读——首题播报会回归为修前 `return null` 的失效形态。
  var panelId = "ats-ask-panel-" + encodeURIComponent(sessionKey);
  // 标题三态（§4.3）：首读中（尚无任何成功读取）／失败无缓存（题数未知）／
  // 失败有缓存（上次读取）；正常态不拼状态文本，摘要行已承载计数。
  var titleBits = [React.createElement("button", {
    type: "button", className: "ats-ask-title",
    "aria-expanded": collapsed ? "false" : "true",
    "aria-controls": panelId,
    // 需求 5.7.7（行 799）：展开/收起动作的可访问名称按实际开合状态选择
    //（收起态 → 动作是展开；展开态 → 动作是收起）。
    "aria-label": t(collapsed ? "ask.toggle.expand" : "ask.toggle.collapse"),
    onClick: function () { ask.actions.togglePanel(sessionKey, !collapsed); }
  }, t("ask.title") + (state.fetchedAt === 0 && state.callFailed === null
    ? " · " + t("ask.loading")
    : stateUnverified && items.length === 0
    ? " · " + t("ask.countUnknown")
    : stateUnverified && items.length > 0
    ? " · " + t("ask.countStale")
    : ""))];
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
  titleBits.push(React.createElement("button", {
    key: "extend", type: "button", className: "ats-ask-extend",
    "aria-label": t("ask.extend"), title: t("ask.extend"),
    onClick: function () { ask.actions.extendSession(sessionKey); }
  }, t("ask.extend")));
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
  // 读取失败错误条（§4.3）：三态之外的常驻错误行；自动重试在场时追加第二句。
  // 状态未核实同时关掉提交入口（submitBlocked 行，需求 5.7.7）。
  if (stateUnverified) {
    body.push(React.createElement("p", { key: "state-failed", className: "ats-ask-failed" },
      t("ask.stateFailed") + " " + t("ask.stateRetrying")));
    body.push(React.createElement("p", { key: "submit-blocked", className: "ats-ask-failed" },
      t("ask.submitBlocked")));
  }
  // 动作失败档（§4.3 失败三分）：只在所属会话面板报；拒绝档带已知原因键的
  // uiLang 翻译（agentLang 的 message 仅在原因键未知时原样显示）；无确认档
  // 追加「先等刷新」句（extend 族）。
  if (actionHere && state.callFailed === 'answerRejected') {
    body.push(React.createElement("p", { key: "answer-rejected", className: "ats-ask-failed" },
      t("ask.answerRejected")
      + (ASK_ANSWER_REJECTION_KEYS[state.answerRejectReasonKey] !== undefined
        ? " " + t(ASK_ANSWER_REJECTION_KEYS[state.answerRejectReasonKey])
        : state.answerRejectReason ? " " + state.answerRejectReason : "")));
  }
  if (actionHere && (state.callFailed === 'submit' || state.callFailed === 'extend')) {
    var unconfirmed = state.callFailed === 'submit'
      ? t("ask.callFailed") : t("ask.extendFailed") + " " + t("ask.extendFailedRefresh");
    if (state.callFailed === 'submit') unconfirmed += " " + t("ask.callFailedRefresh");
    body.push(React.createElement("p", { key: "unconfirmed", className: "ats-ask-failed" }, unconfirmed));
  }
  if (actionHere && state.callFailed === 'extendRejected') {
    body.push(React.createElement("p", { key: "extend-rejected", className: "ats-ask-failed" },
      t("ask.extendRejected") + " " + t("ask.extendRejectedRefresh")));
  }
  // 加时无在窗批（需求 5.7.7 extendNoWaiting 行）：请求成功但没有可加时的批次；
  // 面板里仍有超时题时追加「仍可回答」句。
  if (extendNoWaiting) {
    body.push(React.createElement("p", { key: "extend-none", className: "ats-ask-failed" },
      t("ask.extendNoWaiting") + (lateCount > 0 ? " " + t("ask.extendLateOnly") : "")));
  }
  undelivered.forEach(function (und) {
    body.push(React.createElement("p", {
      key: "undelivered-" + und.batchId + "/" + und.questionId, className: "ats-ask-failed"
    },
      t(und.kind === "ignore" ? "ask.undeliveredIgnore" : "ask.undelivered") + " · " + und.question + " ",
      React.createElement("button", {
        type: "button", className: "ats-ask-dismiss",
        onClick: function () { ask.actions.dismissUndelivered(und.batchId, und.questionId); }
      }, t("ask.dismissLost"))));
  });
  lost.forEach(function (lostEntry) {
    // 逐条「知道了」消除——报错必须被人看到，看到后可手动收走。丢失答案/不答
    // （已到宿主、投递失败）：题目回滚 open，仍可在面板重试；原会话出路句按
    // 动作分档（回答→直接回复；不答→说明不作答）。面板就在所属会话内，跳转
    // 按钮与 ask.jump/jumpLabeled 词典键已随座位一并退役（设计 §5.6 删键清单）。
    var isIgnore = lostEntry.kind === "ignore";
    body.push(React.createElement("p", {
      key: "lost-" + lostEntry.batchId + "/" + lostEntry.questionId, className: "ats-ask-failed"
    },
      t(isIgnore ? "ask.lostIgnore" : "ask.lostAnswer") + " · " + lostEntry.question + " ",
      React.createElement("button", {
        type: "button", className: "ats-ask-dismiss",
        onClick: function () { ask.actions.dismissLost(lostEntry.batchId, lostEntry.questionId); }
      }, t("ask.dismissLost"))));
    body.push(React.createElement("p", {
      key: "lost-how-" + lostEntry.batchId + "/" + lostEntry.questionId,
      className: "ats-ask-failed ats-ask-howto"
    },
      t("ask.lostRetryPanel") + " "
      + t(isIgnore ? "ask.lostReplySkip" : "ask.lostReplySession")));
  });
  // 条目区（需求 §4.2）：每题一个 AskItem；状态未核实时提交入口关闭
  //（submitBlocked），可补答题走 item 内标记。
  items.forEach(function (item) {
    body.push(React.createElement(AskItem, {
      key: item.batchId + "/" + item.questionId, item: item, t: t, ask: ask,
      serverNow: state.serverNow, fetchedAt: state.fetchedAt,
      stateUnverified: stateUnverified, stateStale: stateUnverified,
      langTag: resolveAskLang(state.uiLang, ask.locale) === "zh" ? "zh-CN" : "en-US"
    }));
  });
  // 空态收尾（需求 5.7.7）：曾在等的题全清——延迟撤下窗口内的告别行；窗口过后
  // lingerBySession 清位、面板位为 false、只剩播报区（见上方无题消隐判定），不保留
  // 常驻入口。
  if (panelVisible && items.length === 0 && lost.length === 0 && undelivered.length === 0) {
    body.push(React.createElement("p", { key: "empty", className: "ats-ask-empty" }, t("ask.empty")));
  }
  return React.createElement(React.Fragment, null,
    panelVisible ? React.createElement("div", { key: "panel", className: "ats-ask-panel" },
      React.createElement("div", { className: "ats-ask-headrow" }, titleBits),
      collapsed ? null : React.createElement("div", { id: panelId }, body)) : false,
    React.createElement(AskAnnouncer, { key: "announcer", ask: ask, sessionId: sessionKey }));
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
        }, makeBundleCard(ctx, presetCatalog, goalAuth, tokenStopStateModel));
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
  AtsAskInteraction: AtsAskInteraction,
  formatDeadline: formatDeadline,
  askTranslator: askTranslator,
  resolveAskLang: resolveAskLang,
  ASK_REMOTE: ASK_REMOTE,
  ASK_NAMESPACE: ASK_NAMESPACE,
  ASK_SERVICE_KEY: ASK_SERVICE_KEY,
  ASK_STATE_POLL_MS: ASK_STATE_POLL_MS,
  /** 待答面板样式表原文（VIS-INPUT-01/VIS-BADGE-01 的浏览器外判据：测试
   *  从这里分区解析两档字号/命中区档位/槽宽，钉住 24px 辅助档与 44px 操作档
   *  的档位处理与徽标窄列几何）。 */
  ASK_CSS: ASK_CSS,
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
  /** 对账项：与 `lib/budget-limits.js` 同值（test/two-planes.test.mjs T23c 断言相等）。 */
  MS_FIELD_LIMIT: MS_FIELD_LIMIT,
  RESULT_CHARS_LIMIT: RESULT_CHARS_LIMIT,
  ASK_TIMEOUT_LIMIT: ASK_TIMEOUT_LIMIT,
  ASK_EXTEND_LIMIT: ASK_EXTEND_LIMIT,
  FIELD_MAX: FIELD_MAX,
  FIELD_MIN: FIELD_MIN,
  /** 设计 §5.4 对账项：与 `lib/budget-limits.js` 的 CHAIN_INEQUALITIES 同组（T23c 断言相等）。 */
  CHAIN_PAIRS: CHAIN_PAIRS,
  /** 设计 §5.4 对账项：链式字段与数值字段的 schema 默认值（与 resolveConfig({}) 对账）。 */
  SCHEMA_DEFAULTS: SCHEMA_DEFAULTS,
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
