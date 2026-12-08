/**
 * 配置 schema、默认值与夹紧函数。
 *
 * 设计依据：需求 §5.1/§5.2 与设计 §5.1。数字体系遵循需求 §5.2，不得自创。
 * ## 三处形态要点
 *
 * 1. **根形态：settings 子树**。`Config` 根是普通对象，只挂三类成员：行级
 *    非配置字段——行身份字段 `toolName`、`owningPreset` 与三个委托行级键
 *    `agentOptions`、`agentPreset`、`allowedAgentPresets`（需求 §2.3.1，非
 *    volatile 固定路径）——以及 `settings` 子树（`z.transform(21 字段对象
 *    ∪ any, 判据回调).volatile().default({})`）。21 个可编辑字段全部住在子树里，
 *    字段自身不逐个挂 volatile 标记——schemastery 禁止 volatile 嵌套，volatile
 *    节点之内的字段再挂 volatile 会在 resolve 期抛错。字段的值域、类型与跨字段
 *    约束不在字段 schema 上，统一写在判据源 `SETTINGS_CHECK_SOURCE`（见该处
 *    注释）。设置表单来自
 *    **entry Config 的 volatile 子树**（`dsh-settings` 的 `volatileForm` 暴露
 *    整棵 settings 子树），且 `configEditor.entries()` 只收根 include 树的条目
 *    （`dsh-config-editor/lib/index.js:30-35`）——预设子树的工具行**不产生
 *    表单**。
 * 2. **行身份字段保护（设计 §5.1）**。身份字段留在根对象的非 volatile 路径：
 *    设置网关把 volatile 子树内的一切路径视为可就地编辑（`isVolatilePath`），
 *    身份字段若进子树，`settings/update` 就能改写行身份并触发重挂；放在固定
 *    路径上，`mutate` 的逐路径预检与 `update`/`replace` 的合并结果校验都会
 *    对身份字段抛 `Config field "toolName" is not volatile`。该保护不依赖武装
 *    状态。
 * 3. **volatile 双向解包**。schemastery 的 `Schema.resolve` 对 volatile 节点
 *    **总是**把结果包进 `createVolatile` Ref（`schemastery/lib/index.mjs:265-273`），
 *    而 `resolve` 又**不解包**输入侧的 Ref（`isVolatile` 只在 `simplify` 里用，
 *    `:178`）。新形态下 Ref 只有一个（`settings` 固定路径），`resolveConfig`
 *    仍然两头拆：入口拆 loader 给的 `settings` 子树 Ref，`Config()` 调用后再拆
 *    输出侧的同一个 Ref。
 *
 * @module dsh-async-tools/config
 */
import z from '@deepseek-ai/schemastery';
import { FIELD_MAX, FIELD_MIN, ORDERED_PAIRS } from './budget-limits.js';
import { t } from './text.js';

/** 作业种类（运行时未强制约束，自定义 kind 实测可用）。 */
export const DEFAULT_JOB_KIND = 'async-command';

/** `async_agent` 的默认子代理后端（真实注册名，附证：spawn-in-process 的默认名）。 */
export const DEFAULT_SUBAGENT_PROVIDER = 'spawn';

/** 插件自有日志前缀；审计落点 stderr（设计 §6.3）。 */
export const LOG_PREFIX = '[async-tools]';

/** 本包可注册的五个工具名（第三个是 async_agent，第四个是 async_workflow——
 *  delegation 组内行，需求 §2.4；第五个是路由查询 async_list_subagent_models，
 *  顶层只读行，需求 §2.3.4；等待入口统一为 async_wait，需求 9.3.1）。 */
export const TOOL_NAMES = Object.freeze([
  'async_run', 'async_wait', 'async_agent', 'async_workflow', 'async_list_subagent_models'
]);

/**
 * `async_goal` 的工具名（设计 §3.7：五个基础工具之外的第 6 个行身份值）。
 *
 * 它是 **bundle 内独立接线行**的 `toolName`（`cordis.patch.yml` 第二行）——
 * 该行不注册全局工具，只按 Agent 作用域装配目标继续工具；因此它进
 * `ToolNameSchema`（行配置合法性）与 `isOwnConfigCandidate`（候选归属），
 * 但**不进** `TOOL_NAMES`（五个基础工具的全局注册名单，设计 §3.7 开篇）。
 */
export const GOAL_TOOL_NAME = 'async_goal';

/** 工具名字面量 schema（五个基础工具＋`async_goal` 接线行身份）。 */
export const ToolNameSchema = z.union([...TOOL_NAMES, GOAL_TOOL_NAME]);

/**
 * 预设功能绑定的默认名单（需求 9.4：默认绑定本包两份预设）。
 *
 * 位置理由：本常量是 schema 默认与运行侧回退的**单一来源**，被
 * `lib/descriptions.js` 的绑定判定基件再导出消费——`lib/ask-takeover.js` 静态
 * 依赖宿主链（dsh-tools），离线守卫禁止测试闭包经静态 import 触达宿主链，
 * 因此该常量必须定义在**无宿主链依赖**、全部引用方共同可达的模块——本模块
 * 与 `lib/descriptions.js` 都满足（test/config.test.mjs 已离线消费本模块）。
 */
export const DEFAULT_BOUND_PRESETS = Object.freeze(['dsh-async', 'dsh-async-create']);

/**
 * 解包一个 volatile Ref（cosmokit `createVolatile` 产物：冻结的 `{get, [write]}`，
 * `cosmokit/lib/index.js:102-110`）。鸭子判定 `.get`：本模块的字段值是数字/字符串，
 * 不会天然带 `get`，误判空间为零。
 * @param {unknown} value - Ref 或普通值。
 * @returns {unknown} 普通值。
 */
function unwrapVolatile(value) {
  return typeof value?.get === 'function' ? value.get() : value;
}

/**
 * 把 loader 交给插件的活配置物化成普通值对象（入口侧解包，设计 §5.1）。
 *
 * 活根配置只有 `settings` 一个 Ref（子树整体）：整键拆包。平铺输入（测试与
 * 直调便利形态，等价于 settings 子树内容）走字段级拆包——单字段假 Ref
 * （cosmokit `createVolatile` 形状）在这条路径上仍然合法。
 * @param {object|undefined} raw - 行配置（settings 可能是子树 Ref）。
 * @returns {object} 全普通值的配置对象。
 */
export function materializeConfig(raw) {
  const plain = { ...(raw ?? {}) };
  if ('settings' in plain) {
    plain.settings = unwrapVolatile(plain.settings);
    return plain;
  }
  for (const key of SETTING_FIELD_KEYS) {
    if (key in plain) plain[key] = unwrapVolatile(plain[key]);
  }
  return plain;
}

const ROW_IDENTITY_KEYS = ['toolName', 'owningPreset', 'agentOptions', 'agentPreset', 'allowedAgentPresets'];

/**
 * 把物化后的输入归一成 `Config` 的根形态：有 `settings` 键的（活根配置、
 * 组合文件）原样透传；平铺输入把行身份与委托行级键抬回根、其余字段整体
 * 搬进 `settings` 子树（未知键由内层 `z.object` 丢弃）。
 * @param {object} plain - 物化后的普通值输入。
 * @returns {object} 根形态输入（`{toolName?, owningPreset?, agentOptions?, agentPreset?, allowedAgentPresets?, settings}`）。
 */
function normalizeConfigInput(plain) {
  if (plain.settings !== undefined) return plain;
  const input = {};
  for (const key of ROW_IDENTITY_KEYS) {
    if (plain[key] !== undefined) input[key] = plain[key];
  }
  const settings = { ...plain };
  for (const key of ROW_IDENTITY_KEYS) delete settings[key];
  input.settings = settings;
  return input;
}

/**
 * 预算与运行参数字段表（`toolName` 之外的全部）。
 *
 * ## 字段住在 settings 子树（设计 §5.1）
 *
 * 字段级不挂 volatile 标记——子树节点整体 volatile（见 `SETTINGS_NODE`）；
 * 设置页提交时走 loader 的**就地提交**（fiber 不重启），
 * 只向本 fiber 派发 `'loader/volatile-update'`
 * （`cordis-plugin-loader/lib/index.js:393-425`）。宿主行据此刷新模块级活快照
 * （`lib/settings.js`）。`toolName` **刻意不在子树里**：它是行级选择（这一行
 * 注册哪个工具），改它本来就该换一行配置，不该热改（行身份字段保护见模块头）。
 *
 * ## 字段 schema 只做透传与默认（`z.any().default(...)`）
 *
 * 全部 21 个字段一律 `any` 透传＋出厂默认：类型、数值界限与跨字段约束不写在
 * 字段 schema 上，统一写在判据源 `SETTINGS_CHECK_SOURCE`，由 settings 子树的
 * transform 回调在写入那一刻执行（武装态拒绝非法提交）或降级放行（启动时
 * 已损坏的持久值活着走到 apply 自检，修复入口不死）。放在字段 schema 上的话，
 * 启动时一个坏值就让整份 `Config()` 在字段层抛错、行不激活、设置卡片消失。
 * `null` 与缺席在进入字段前取默认（schemastery 对可空输入取 `.default()`），
 * 不算损坏。
 */
const BUDGET_FIELDS = {
  /**
   * `async_run` 的首次等待默认值（需求 §5.2：20000，理由见文档）。
   *
   * 上下界在判据源的数值表 `NUMERIC_SPECS`（`[键, 下界, 上界, 是否整数]`），
   * 下界的单一来源是 `lib/budget-limits.js`（设计 §5.4 FIELD_MIN 表；毫秒字段
   * 1、`askTimeoutMs` 10000），客户端内联同值由 T23c 对账。`setTimeout` 延迟
   * 越过 2^31-1 会被置 1ms 立即触发，上界必须拦住，不能只靠卡片层校验。
   */
  defaultYieldMs: z.any().default(20000),
  // 默认 20000（需求 §5.2）：减少秒级命令因过短首次预算转后台、继而增加等待
  // 调用与消息交接的情况。这是「请求 yield_ms 的夹紧下限」的默认值，不是设置
  // 字段本身的合法最小值——字段下限仍是 FIELD_MIN（毫秒字段 1），已保存的显式
  // 合法下限（如低于默认的值）在升级后原样保留（需求 §5.2 优先级链）。
  minYieldMs: z.any().default(20000),
  maxYieldMs: z.any().default(600000),

  /** 统一等待 `async_wait` 的默认与边界（作业与子代理目标共用）。 */
  defaultWaitMs: z.any().default(30000),
  // 正等待下限默认 20 秒（WAIT-DEFAULT-01）：无宿主配置与用户覆盖时的出厂值；
  // 已有合法显式设置原样保留（含低于该值的下限），字段最小合法值仍为 1。
  // wait_ms=0 的零等待只做即时检查，不受此下限抬高（需求 5.2）。
  minWaitMs: z.any().default(20000),
  maxWaitMs: z.any().default(600000),

  /** 子代理目标的备用状态轮询间隔（需求 §5.2；受 maxWaitMs 配对约束）。 */
  pollIntervalMs: z.any().default(500),

  /**
   * 结果内容字符预算：**同一交付批次**中全部结果内容共享的上限（需求 §5.2、
   * 设计 §2.6——首次等待返回、等待返回与完成消息同批合计，不按数量倍增）。
   *
   * 单位是字符（`String#length`），**不是字节**。`dsh-tool-jobs` 的
   * `TextRetainer(maxBytes)` 是另一层（作业注册表内部的通知文案预算），两者不同层：
   * 这个值是模型可见的截断长度，按字符算才对得上"模型看到多少"。
   * 保持字符口径（需求 §5.2：按 `String.length` 计量），不得改成字节。
   * **正整数**（需求 §5.2）——注册时按 `maxResultChars × 3` 换算环形缓冲的
   * `outputLimitBytes`，宿主要求它是正安全整数；小数配置在判据源拒绝
   * （`NUMERIC_SPECS` 该行第四项为 `true`：武装态写入拒绝与 `resolveConfig`
   * 同走这条校验），不是运行时再夹紧。上界 1000000 字符与三倍换算联动，
   * 对应环形缓冲上界 3MB/作业。
   */
  maxResultChars: z.any().default(12000),

  /**
   * 作业种类名。非空：空串会让作业在注册表里没有可辨识的 kind，
   * 出问题时 `job_list` / 日志里都认不出它。判据在判据源：非字符串与空串
   * 分别是两条判据，只含空白的字符串合法。
   */
  jobKind: z.any().default(DEFAULT_JOB_KIND),

  /**
   * `async_agent` 的子代理后端名（需求 §2.3.1）。**空串回默认 `'spawn'`**——
   * 与 `jobKind` 空串抛错的策略**有意不同**：jobKind 是
   * 标识符键（拼进注册表的 kind，坏值静默错位，故抛）；provider 名无效只能在
   * **执行时**对着注册表报可读错误（注册表在宿主侧且可变，schema 里枚举会过期），
   * 空串回默认让"没配"等价"用 spawn"。判据源只拒绝非字符串；非字符串在
   * 写入那一刻被拒，没有安全默认可降级。
   */
  subagentProvider: z.any().default(DEFAULT_SUBAGENT_PROVIDER)
};

/**
 * 语言字段表（需求 §5.3）：与预算字段**分开**的一组 settings 子树字段。
 *
 * `uiLang` 属展示侧（`client.js` 的词典选择，`"auto"` 跟随宿主语言）；
 * `agentLang` 管 Agent 侧（五个工具的模型可见文案）。
 *
 * 值域（需求 §5.2 的枚举表）写在判据源的 `ENUM_SPECS`：枚举外的值（如
 * `uiLang: 'fr'`）在写入那一刻被拒绝并给原因（需求 §5.1「非法新输入拒绝并
 * 给原因」），不静默收敛——写入方看到"成功但值变了"正是要拦的形态。启动时
 * 手改 profile 落进的枚举外值不再让 `Config()` 在字段层失败，而是活着走到
 * apply 自检并降级：行与设置卡片在场，用户改正保存即恢复。
 */
const LANG_FIELDS = {
  uiLang: z.any().default('auto'),
  agentLang: z.any().default('en')
};

/**
 * 开关字段表（需求 §6.3）：静默失败三防线的**唯一**总开关，默认关。
 *
 * 住在 settings 子树：与预算/语言字段同一条就地提交链（设计 §5.1）——设置卡保存后不重启，
 * 三处消费点（a 结果 note / b 描述警示段 / c 常驻纪律段）都按各自时点的
 * 活快照现读（后台作业在结算时刻读，设计 §6.2）。默认关：
 * 三防线必须能用行为差异证明"关 = 不存在"。
 */
const FLAG_FIELDS = {
  /**
   * 静默失败陷阱三防线总开关。
   *
   * schema 是 `any` 透传＋`.default(false)`：候选原值（含非布尔）原样送到
   * transform 回调，由写入判据组做类型检查（设计 §5.1）。类型检查不放
   * 字段 schema、也不挂 `.loose()`：`z.boolean()` 会在装配 resolve 的字段层
   * 抛错，启动时已损坏的持久布尔值直接杀死行、设置卡片消失，到不了 apply
   * 自检的降级通道；loose 则把非布尔静默收敛成默认，写入方看到「成功但
   * 值变了」。`any` 透传让候选活着走到回调——运行中新非法提交在写入判据组
   * 拒绝，启动损坏值在 apply 自检（同源判据）降级为合法默认运行。
   */
  silentFailureGuard: z.any().default(false),

  /**
   * 提问接管总开关（需求 §4.1，默认关 = 零行为变化）。
   *
   * 与 `silentFailureGuard` 同款 `any` 透传：类型检查在 transform 回调与
   * apply 自检（同源判据，见 `armedSettingsCallback`）。消费点在
   * `lib/ask-takeover.js` 的判定序——每次提问**请求时刻活读**快照
   * （不是构造快照，需求 §5.1），首问后翻开关立即生效。
   */
  askTakeover: z.any().default(false)
};

/**
 * 展示开关字段表（需求 9.3.4，默认关）：模型上下文展示面的两处开关。
 *
 * - `workflowProgressLog`：`async_workflow` 的进度叙述日志（`phase`／`log`）默认
 *   不进模型上下文（需求 9.3.4）；
 * - `fullCommandEcho`：批次类交付载体（等待返回／让出返回批次条目、完成消息）
 *   是否附上命令或工作流脚本原文（ECHO-WORKFLOW-01，需求 2.2.4/9.3.4）——
 *   注册名称（label）恒为紧凑标识（命令＝`description`、编排＝`meta.name`），
 *   不随本开关取值；开关在装配层按批次定值生效（进行中批次不变更），原文
 *   计入同批预算、同一作业一次性附上；界面原始命令记录（含调用卡片）不受控。
 *
 * 与 `FLAG_FIELDS` 同款 `any` 透传＋`.default(false)`：类型检查在 transform
 * 回调与 apply 自检（同源判据）；关＝行为差异可证（关时不出现对应展示）。
 */
const DISPLAY_FIELDS = {
  workflowProgressLog: z.any().default(false),
  fullCommandEcho: z.any().default(false)
};

/**
 * 提问接管参数字段表（需求 §4.1/§4.3 与 §5.2 的默认值）。
 *
 * `askTimeoutMs` 的界 `[10000, 600000]`：下界 10 s 防"秒级窗口形同虚设"，上界 10 min
 * 与等待字段的量级同值（`FIELD_MAX.askTimeoutMs`，进定时器路径的毫秒字段都封上界——
 * 需求 §5.2）；`askExtendMs` 的界 `[1, 2^31-1]`：延长追加时长，下界 1 毫秒不为零
 * （零/负延长形同未点，语义交给"无在窗批返回 0"），上界与到期分段的单段上限同值；
 * `askUiSeat` 的值域是 `sidebar`／`overlay`（需求 §5.2）。三个字段的界与值域都
 * 在判据源（`NUMERIC_SPECS`／`ENUM_SPECS`）：枚举外值在写入网关被拒绝
 * （需求 §5.1），启动时的坏值走降级而不是行装配失败。
 */
const ASK_FIELDS = {
  askTimeoutMs: z.any().default(60000),
  askExtendMs: z.any().default(60000),
  askUiSeat: z.any().default('sidebar')
};

/**
 * 预设功能绑定字段表（需求 9.4）：`boundPresets`＝本包功能绑定到哪些宿主预设
 * 的名单。与 `FLAG_FIELDS` 同款 `z.any().default(...)` 取舍：
 * - **修复入口不死**：启动时已损坏的持久值（非数组、含空串/非串元素）不被
 *   schema 拦截，活着走到 apply 自检（`snapshotFromConfig`→`resolveConfig`）
 *   → 既有降级（合法默认运行、describe 显示原值、修复入口在场）；
 * - **拒绝并给原因的单一位点**：形状与重复判据写成一段自包含检查，进武装态/
 *   降级态回调（写入拒绝链）与 `resolveConfig`（运行侧第二道防线）；
 * - **回避物化怪癖**：`.default(名单)` 使缺席键解析为两默认（需求的默认）；
 *   显式 `[]` 是在场值、原样保留（空数组合法＝解除全部绑定，需求 9.4.3）
 *   ——与 `allowedAgentPresets` 的 `.min(1).default(void 0)`（缺席＝未配置、
 *   空数组非法）方向相反，两者并存不冲突。schemastery 对 `.default(数组)`
 *   是否每次 resolve 复制同一引用未核——`resolveConfig` 输出侧做防御性
 *   复制并冻结，消费者不可经引用改写生效值。
 */
const PRESET_FIELDS = {
  boundPresets: z.any().default(DEFAULT_BOUND_PRESETS)
};

/**
 * 目标继续字段表（需求 §3.5/§5.2）：`agentManageGoal`＝允许顶层 Agent 继续本
 * 会话已暂停的目标，默认关（零行为变化）。
 *
 * 与 `FLAG_FIELDS` 同款 `z.any().default(false)` 降级口径：启动时已损坏的持久
 * 布尔活着走到 apply 自检降级为默认运行（修复入口不死），运行中的新非法提交
 * 在写入判据组拒绝；类型检查三侧同源（武装态回调、降级态回调、`resolveConfig`
 * ——同 `silentFailureGuard` 等既有布尔键）。
 *
 * 消费点在 `lib/goal.js` 的授权状态机：授权读取按 §3.7.2 的口径——快照缺席
 * 或降级（当前值合法性不明）按 `unknown` 处理，不让旧真值接管。
 */
const GOAL_FIELDS = {
  agentManageGoal: z.any().default(false)
};

/**
 * 把 transform 回调造成**自续序列化**（设计 §5.1）。
 *
 * schemastery 以 `callback.toJSON()`（缺省 = `toString()`）序列化 transform
 * 回调、对端用 `new Function` 复活。schema 投影要经两跳序列化（表单重建一跳、
 * describe 输出一跳），`new Function` 复活出的副本不带 `toJSON`——第二跳会把
 * callback 整个丢掉（JSON 序列化函数属性得 undefined），客户端校验随之失败。
 * 解法是让 `toJSON` 重建「内层函数源 + `toJSON` 自身源」拼成的自重建表达式，
 * 复活出的副本自带 `toJSON`，任意多跳不断链。
 * @param {Function} build - 无参构造函数，返回一个**自包含**（不引用闭包）的回调。
 * @returns {Function} 带 `toJSON` 的回调。
 */
function makeSelfSustaining(build) {
  const f = build();
  f.toJSON = function () {
    return '(function(){ var f = ' + f.toString() + '; f.toJSON = ' + f.toJSON.toString() + '; return f; })()';
  };
  return f;
}

/**
 * 容忍态回调（初始态，设计 §5.1 回调三形）：原样放行。启动容错靠它——装配
 * 自检完成前，非法持久值能让行装配成功、设置卡片在场（修复入口不死）。
 * 该窗口不可写：`dsh-config-editor` 的 `edit` 要求行在场且激活（装配未完成
 * 时设置写入不可达）。
 */
const tolerantSettingsCallback = makeSelfSustaining(() => function tolerantSettings(value) {
  return value;
});

/**
 * 判据源的数值字段表（设计 §4.2）：`[键, 下界, 上界, 是否整数]`，按字段声明
 * 顺序。下界与上界取自 `lib/budget-limits.js`；整数字段只有 `maxResultChars`
 * （需求 §5.2：字符数按 `String#length` 计量，必须是正整数）。
 *
 * 导出供测试对账：判据源内联值、本表与 `client.js` 内联表三处相等。
 */
const NUMERIC_SPECS = Object.freeze([
  ['defaultYieldMs', FIELD_MIN.defaultYieldMs, FIELD_MAX.defaultYieldMs, false],
  ['minYieldMs', FIELD_MIN.minYieldMs, FIELD_MAX.minYieldMs, false],
  ['maxYieldMs', FIELD_MIN.maxYieldMs, FIELD_MAX.maxYieldMs, false],
  ['defaultWaitMs', FIELD_MIN.defaultWaitMs, FIELD_MAX.defaultWaitMs, false],
  ['minWaitMs', FIELD_MIN.minWaitMs, FIELD_MAX.minWaitMs, false],
  ['maxWaitMs', FIELD_MIN.minWaitMs, FIELD_MAX.maxWaitMs, false],
  ['pollIntervalMs', FIELD_MIN.pollIntervalMs, FIELD_MAX.pollIntervalMs, false],
  ['maxResultChars', FIELD_MIN.maxResultChars, FIELD_MAX.maxResultChars, true],
  ['askTimeoutMs', FIELD_MIN.askTimeoutMs, FIELD_MAX.askTimeoutMs, false],
  ['askExtendMs', FIELD_MIN.askExtendMs, FIELD_MAX.askExtendMs, false]
]);
export { NUMERIC_SPECS };

/** 判据源的枚举字段表：`[键, 合法取值]`，按字段声明顺序（需求 §5.2/§5.3）。 */
const ENUM_SPECS = Object.freeze([
  ['uiLang', Object.freeze(['auto', 'zh', 'en'])],
  ['agentLang', Object.freeze(['en', 'zh'])],
  ['askUiSeat', Object.freeze(['sidebar', 'overlay'])]
]);
export { ENUM_SPECS };

/** 判据源做类型检查的五个布尔开关键，按字段声明顺序。 */
const BOOL_KEYS = Object.freeze([
  'silentFailureGuard', 'askTakeover', 'workflowProgressLog', 'fullCommandEcho', 'agentManageGoal'
]);
export { BOOL_KEYS };

/**
 * 判据源正文（设计 §4.2）。**这是一段 JS 源码**：经 `Function` 构造成武装态
 * 回调，再嵌进降级态回调；回调要过 `makeSelfSustaining` 的两跳序列化，复活出
 * 的函数没有模块作用域，所以正文只含内联值（`NUMERIC_SPECS` 等表在模块加载时
 * 由导入常量生成、`JSON.stringify` 成数组字面量拼进来），不得出现
 * `FIELD_MIN`／`SETTING_FIELD_KEYS` 这类模块标识符，也不得用模板字符串。
 *
 * 结构：`collectIssues(v)` 一次收集全部问题，每条带 `key`（整体损坏为
 * `null`）、`kind`（`corrupt`／`conflict`／`type`／`range`／`jobKindEmpty`／
 * `list`／`emptyId`／`duplicateId`）、`raw`（该键原值）、`rawReadable`（原值能否
 * 按 JSON 原样显示：可序列化、不是 `undefined`、不含非有限数）、`peers`
 * （仅 `conflict`：参与该条不等式的其余字段）与英文 `message`；
 * `failWith(issues)` 按固定组序只抛第一个非空组，`error.issues` 带全部条目。
 * 正文保持英文（抛错通道无语言上下文，与 `error.config.allowedPresetsEmpty`
 * 同一纪律）；页面不显示这段正文，只用批准原文。
 */
const SETTINGS_CHECK_BODY = `
function shown(value) {
  if (typeof value === 'number' && !isFinite(value)) return String(value);
  var text;
  try { text = JSON.stringify(value); } catch (e) { return String(value); }
  return text === undefined ? String(value) : text;
}
function readableOf(value) {
  var nonFinite = false;
  var text;
  try {
    text = JSON.stringify(value, function (key, inner) {
      if (typeof inner === 'number' && !isFinite(inner)) nonFinite = true;
      return inner;
    });
  } catch (e) { return false; }
  return text !== undefined && !nonFinite;
}
function isFiniteNumber(value) {
  return typeof value === 'number' && isFinite(value);
}
var CONFLICT_SPECS = [
  ['minYieldMs', 'maxYieldMs'],
  ['defaultYieldMs', 'minYieldMs', 'maxYieldMs'],
  ['minWaitMs', 'maxWaitMs'],
  ['defaultWaitMs', 'minWaitMs', 'maxWaitMs'],
  ['pollIntervalMs', 'maxWaitMs']
];
var NUMERIC_SPECS = ${JSON.stringify(NUMERIC_SPECS)};
var ENUM_SPECS = ${JSON.stringify(ENUM_SPECS)};
var BOOL_KEYS = ${JSON.stringify(BOOL_KEYS)};
var BOUND_PRESETS_MESSAGE = 'boundPresets must be an array of unique non-empty preset ids, got ';
function collectIssues(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    return [{ key: null, kind: 'corrupt', raw: v, rawReadable: readableOf(v),
      message: 'settings must be an object, got ' + shown(v) }];
  }
  var issues = [];
  var i;
  for (i = 0; i < CONFLICT_SPECS.length; i += 1) {
    var spec = CONFLICT_SPECS[i];
    if (spec.length === 2) {
      var left = v[spec[0]];
      var right = v[spec[1]];
      if (isFiniteNumber(left) && isFiniteNumber(right) && left > right) {
        issues.push({ key: spec[0], kind: 'conflict', raw: left, rawReadable: true, peers: [spec[1]],
          message: spec[0] + '=' + shown(left) + ' > ' + spec[1] + '=' + shown(right) });
      }
      continue;
    }
    var middle = v[spec[0]];
    var lower = v[spec[1]];
    var upper = v[spec[2]];
    var below = isFiniteNumber(middle) && isFiniteNumber(lower) && middle < lower;
    var above = isFiniteNumber(middle) && isFiniteNumber(upper) && middle > upper;
    if (below || above) {
      var peers = [];
      if (below) peers.push(spec[1]);
      if (above) peers.push(spec[2]);
      issues.push({ key: spec[0], kind: 'conflict', raw: middle, rawReadable: true, peers: peers,
        message: spec[0] + '=' + shown(middle) + ' outside [' + spec[1] + '=' + shown(lower)
          + ', ' + spec[2] + '=' + shown(upper) + ']' });
    }
  }
  for (i = 0; i < NUMERIC_SPECS.length; i += 1) {
    var nspec = NUMERIC_SPECS[i];
    var nkey = nspec[0];
    var value = v[nkey];
    if (typeof value !== 'number') {
      issues.push({ key: nkey, kind: 'type', raw: value, rawReadable: readableOf(value),
        message: nkey + ' must be a number, got ' + shown(value) });
      continue;
    }
    if (!isFinite(value)) {
      issues.push({ key: nkey, kind: 'type', raw: value, rawReadable: false,
        message: nkey + ' must be a finite number, got ' + shown(value) });
      continue;
    }
    if (nspec[3] && !Number.isInteger(value)) {
      issues.push({ key: nkey, kind: 'type', raw: value, rawReadable: true,
        message: nkey + ' must be an integer, got ' + shown(value) });
      continue;
    }
    if (value < nspec[1] || value > nspec[2]) {
      issues.push({ key: nkey, kind: 'range', raw: value, rawReadable: true,
        message: nkey + '=' + shown(value) + ' is outside the allowed range [' + nspec[1] + ', ' + nspec[2] + ']' });
    }
  }
  for (i = 0; i < ENUM_SPECS.length; i += 1) {
    var espec = ENUM_SPECS[i];
    var evalue = v[espec[0]];
    if (typeof evalue !== 'string' || espec[1].indexOf(evalue) === -1) {
      var names = espec[1].map(function (name) { return JSON.stringify(name); }).join(' | ');
      issues.push({ key: espec[0], kind: 'type', raw: evalue, rawReadable: readableOf(evalue),
        message: espec[0] + ' must be one of ' + names + ', got ' + shown(evalue) });
    }
  }
  if (typeof v.jobKind !== 'string') {
    issues.push({ key: 'jobKind', kind: 'type', raw: v.jobKind, rawReadable: readableOf(v.jobKind),
      message: 'jobKind must be a string, got ' + shown(v.jobKind) });
  } else if (v.jobKind === '') {
    issues.push({ key: 'jobKind', kind: 'jobKindEmpty', raw: '', rawReadable: true,
      message: 'jobKind must be a non-empty string' });
  }
  if (typeof v.subagentProvider !== 'string') {
    issues.push({ key: 'subagentProvider', kind: 'type', raw: v.subagentProvider,
      rawReadable: readableOf(v.subagentProvider),
      message: 'subagentProvider must be a string, got ' + shown(v.subagentProvider) });
  }
  for (i = 0; i < BOOL_KEYS.length; i += 1) {
    var bkey = BOOL_KEYS[i];
    if (typeof v[bkey] !== 'boolean') {
      issues.push({ key: bkey, kind: 'type', raw: v[bkey], rawReadable: readableOf(v[bkey]),
        message: bkey + ' must be a boolean, got ' + typeof v[bkey] + ' ' + shown(v[bkey]) });
    }
  }
  if (!Array.isArray(v.boundPresets)) {
    issues.push({ key: 'boundPresets', kind: 'list', raw: v.boundPresets, rawReadable: readableOf(v.boundPresets),
      message: BOUND_PRESETS_MESSAGE + shown(v.boundPresets) });
  } else {
    var listKind = '';
    var seen = {};
    for (i = 0; i < v.boundPresets.length; i += 1) {
      var id = v.boundPresets[i];
      if (typeof id !== 'string' || id === '') listKind = 'emptyId';
      else if (seen[id] === true && listKind === '') listKind = 'duplicateId';
      else seen[id] = true;
    }
    if (listKind !== '') {
      issues.push({ key: 'boundPresets', kind: listKind, raw: v.boundPresets,
        rawReadable: readableOf(v.boundPresets), message: BOUND_PRESETS_MESSAGE + shown(v.boundPresets) });
    }
  }
  return issues;
}
function failWith(issues) {
  function bucketOf(issue) {
    if (issue.kind === 'corrupt' || issue.kind === 'conflict' || issue.kind === 'jobKindEmpty') return issue.kind;
    if (issue.key === 'boundPresets') return 'list';
    return BOOL_KEYS.indexOf(issue.key) === -1 ? 'type' : 'bool';
  }
  var groups = [
    ['corrupt', '${LOG_PREFIX} type violation: '],
    ['conflict', '${LOG_PREFIX} cross-field violation: '],
    ['type', '${LOG_PREFIX} type violation: '],
    ['bool', '${LOG_PREFIX} type violation: '],
    ['list', '${LOG_PREFIX} type violation: '],
    ['jobKindEmpty', '${LOG_PREFIX} ']
  ];
  for (var g = 0; g < groups.length; g += 1) {
    var messages = [];
    for (var i = 0; i < issues.length; i += 1) {
      if (bucketOf(issues[i]) === groups[g][0]) messages.push(issues[i].message);
    }
    if (messages.length > 0) {
      var error = new Error(groups[g][1] + messages.join('; '));
      error.issues = issues;
      throw error;
    }
  }
}
var issues = collectIssues(v);
if (issues.length > 0) failWith(issues);
return v;
`;

/** 判据源全文：严格模式前缀＋正文。武装态回调由它构造。 */
const SETTINGS_CHECK_SOURCE = `"use strict";\n${SETTINGS_CHECK_BODY}`;
export { SETTINGS_CHECK_SOURCE };

/** 模块侧判据入口：`resolveConfig` 与降级登记直接调用，与回调同一段源码。 */
const settingsCheck = Function('v', SETTINGS_CHECK_SOURCE);

/**
 * 武装态回调：写入判据＝判据源 `SETTINGS_CHECK_SOURCE` 的全部条目（十个数值
 * 字段的类型与界限、三个枚举、`jobKind` 两档、`subagentProvider` 类型、五个
 * 布尔键、`boundPresets` 名单与五条跨字段不等式）。写入拒绝
 * （`settings/update`/`replace`/`mutate` 经 `configEditor.edit` 落盘前 resolve
 * 完整下一值）与运行中非法重载拦截（loader `_commitVolatile` 的 resolve）都靠
 * 它。函数体必须自包含（不得引用闭包/导入——序列化链的硬性约束，见
 * `makeSelfSustaining`）；与 `resolveConfig` 是同一段源码，不存在第二份判据。
 * 启动时已损坏的持久值不经过它（初始容忍态），活着走到 apply 自检后降级。
 */
const armedSettingsCallback = makeSelfSustaining(() => Function('v', SETTINGS_CHECK_SOURCE));

/**
 * settings 子树节点：volatile 挂在固定路径 `['settings']`，transform 承担
 * 写入期拒绝（设计 §5.1）。`transform(inner, callback, true)` 的第三参让
 * resolve 只取 `callback(result)`（preserve 语义）。
 *
 * 内层是 `z.union([21 字段对象, z.any()])`（设计 §4.1）：对象输入走对象分支，
 * 缺席字段物化为默认，未知键丢弃；字符串、数组、数字、布尔走 `any` 分支原样
 * 交给回调——容忍态原样返回，`createVolatile` 接受这些形状，`Config()` 成功，
 * `apply` 得以执行，启动时的整体损坏值因此能走降级而不是让行不激活。
 * `null` 与缺席在进入 union 之前取 `.default({})`，等价于未设置。
 */
const SETTINGS_NODE = z.transform(
  z.union([
    z.object({ ...BUDGET_FIELDS, ...LANG_FIELDS, ...FLAG_FIELDS, ...DISPLAY_FIELDS, ...ASK_FIELDS, ...PRESET_FIELDS, ...GOAL_FIELDS }),
    z.any()
  ]),
  tolerantSettingsCallback,
  true
).volatile().default({});

/**
 * 唯一的行配置 schema：根为普通对象，只挂行身份字段与 `settings` 子树
 * （设计 §5.1 结构形态）。
 *
 * `toolName` 只属于**行配置**，不属于设置表单：它在根的非 volatile 固定路径，
 * `volatileForm` 不暴露它（`dsh-settings/lib/index.js:118-131`），设置页永远
 * 看不到也改不了它。
 */
export const Config = z.object({
  /**
   * 本插件实例注册哪一个工具；**缺省 = 宿主角色**。
   * 一个包被引用多次、各自注册一个工具，是 shipped 预设里 `tool-subagent` 的成例。
   *
   * - 行配置里**有** `toolName` → 工具角色（预设顶层四行加 delegation 组内一行，各注册一个工具）；
   * - 行配置里**没有** `toolName` → 宿主角色（`cordis.patch.yml` 插在宿主侧的
   *   那一行：播报设置快照 + 监听 volatile 提交，**不注册任何工具**）。
   *
   * 因此这里**不能 `.required()` 也不能 `.default()`**：
   * - `.required()` 会让宿主行（合法地没有 `toolName`）在组合加载那一刻抛错；
   * - `.default(x)` 会让宿主行静默变成"注册工具 x 的行"——宿主侧的工具会进
   *   **全局工具层**（需求 §3.2 禁止），那正是最危险的静默泄漏。
   */
  toolName: ToolNameSchema,

  /**
   * 行身份字段：本行由哪份预设补丁装载——只有本包两份预设补丁里的工具行携带
   * （`dsh-async` / `dsh-async-create`），是装载期一次性事实，供组合文件与
   * 诊断指认「这一行是哪份预设的一部分」。RPC 不可写（不进设置表单）。
   *
   * **不参与任何行为判定**（需求 9.4.1：自建预设无须补改行声明即生效）：
   * 防护内容（描述警示、结果诊断、纪律段）统一按「会话实际预设 ∈
   * `boundPresets` 名单」产生（`lib/jobs.js` 的 `guardPresetFor` 同一条
   * 读取路径）；描述警示的按会话承载见 `lib/index.js` 的会话遮蔽注册
   * （PRESET-ISOLATION-02）——共享描述恒为基础文本，本字段既非候选条件也非
   * 必要条件。与 `toolName` 同款纪律：**不能 `.required()` 也不能
   * `.default()`**——自定义行合法地没有归属；身份字段与 toolName 一起留在
   * 根的非 volatile 路径（行身份字段保护，设计 §5.1）。
   */
  owningPreset: z.string(),

  /**
   * 三个委托行级键（需求 §2.3.1「保留按 dsh 配置子代理默认选项及可选预设的方式」；
   * 与宿主 `dsh-tool-subagent` 行的 `agentOptions`／`agentPreset`／`allowedAgentPresets`
   * 同名同形，设计 §3.3）。与 `toolName`／`owningPreset` 同层：行级一次性事实，
   * 非 volatile、不进设置表单。本包两份预设的工具行不配置这三个键；自定义行
   * 可按原生同形的键配置（`agent_preset` 参数仅在配置了 `allowedAgentPresets`
   * 且后端支持时暴露）。
   *
   * - `agentOptions`：子代理默认选项（路由类默认触发创建前预检，语义见 agent.js）；
   * - `agentPreset`：缺省预设；允许集合在场时必须包含于允许集合；
   * - `allowedAgentPresets`：允许集合、非重复、**在场时至少一项**——声明与
   *   原生同形（`z.array(z.string().min(1)).min(1).default(void 0)`）：
   *   `.default(void 0)` 让缺席键解析为 undefined 而不是物化成 `[]`，
   *   因此 `.min(1)` 只拦显式空数组、不拦未配置的行；schema 层即原生
   *   同形拒绝（装载 resolve、config-editor 落盘前 resolve、客户端草稿
   *   校验都吃这层）。原料层的可读拒绝（本包词典文案）在 internal/config
   *   waterfall（`lib/settings.js` 监听；cordis `Fiber._resolveConfig`
   *   每次 resolve 先流经它）——两层先后守护同一判据。
   *
   * schemastery 物化怪癖（与声明形态绑定）：**没有** `.default(void 0)` 的
   * 缺席 array 才会被物化成 `[]`（裸加 `.min(1)` 会把所有未配置该键的行
   * 拦死在装配解析，不能那样写）；本键声明带 `.default(void 0)` 后缺席
   * 解析为 undefined、显式空数组被 `.min(1)` 拒绝——长度判据由 schema 层
   * 独占，代码层不做长度检查。「无键的 agentOptions」折回「未配置」不变（object 无此
   * 声明形态）；其余校验（非重复、默认预设 ∈ 允许集合）在代码层做。
   */
  agentOptions: z.object({
    provider: z.string(),
    model: z.string(),
    reasoningEffort: z.string().min(1),
    maxTokens: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)
  }),
  agentPreset: z.string().min(1),
  allowedAgentPresets: z.array(z.string().min(1)).min(1).default(void 0),

  settings: SETTINGS_NODE
});

/**
 * 预算字段的键，**按声明顺序**。导出它是为了让界面判据能按身份核对：
 * 设置表单要求全部字段逐项在场可写（需求 §5.4），判据得能说出"哪一项缺了"，
 * 而不是只数个数（`verify/r24-judgements.mjs` 与 `verify/_visual/probe-r24-bundle-config.mjs` 读它）。
 */
const BUDGET_FIELD_KEYS = Object.keys(BUDGET_FIELDS);
export { BUDGET_FIELD_KEYS };

/** 语言字段的键，**按声明顺序**。 */
const LANG_FIELD_KEYS = Object.keys(LANG_FIELDS);
export { LANG_FIELD_KEYS };

/** 开关字段的键，**按声明顺序**（FLAG 组含总开关与静默失败开关）。 */
const FLAG_FIELD_KEYS = Object.keys(FLAG_FIELDS);
export { FLAG_FIELD_KEYS };

/** 展示开关字段的键，**按声明顺序**（需求 9.3.4）。 */
const DISPLAY_FIELD_KEYS = Object.keys(DISPLAY_FIELDS);
export { DISPLAY_FIELD_KEYS };

/** 提问接管参数字段的键，**按声明顺序**。界面判据的完整键集 = 预算 + 语言 +
 * 开关 + 展示开关 + 提问接管 + 预设功能绑定 + 目标继续**七组之和**，共 21 枚——
 * 总数与组数只在这里说一次，各组注释不再重复累加公式（重复公式一多，加组时总有几处忘改）。 */
const ASK_FIELD_KEYS = Object.keys(ASK_FIELDS);
export { ASK_FIELD_KEYS };

/** 预设功能绑定字段的键，**按声明顺序**（需求 9.4）。 */
const PRESET_FIELD_KEYS = Object.keys(PRESET_FIELDS);
export { PRESET_FIELD_KEYS };

/** 目标继续字段的键，**按声明顺序**（需求 §3.5/§5.2）。 */
const GOAL_FIELD_KEYS = Object.keys(GOAL_FIELDS);
export { GOAL_FIELD_KEYS };

/** settings 子树的全部字段键（七组拼接，**按声明顺序**）。 */
const SETTING_FIELD_KEYS = [...BUDGET_FIELD_KEYS, ...LANG_FIELD_KEYS, ...FLAG_FIELD_KEYS, ...DISPLAY_FIELD_KEYS, ...ASK_FIELD_KEYS, ...PRESET_FIELD_KEYS, ...GOAL_FIELD_KEYS];
export { SETTING_FIELD_KEYS };

/**
 * 识别行配置根层误平铺的设置键（MIGRATE-01 迁移警告的判定源）。
 *
 * 0.2.5 形态把设置字段平铺在行 config 根上；0.2.9 的根 schema 认行身份键＋
 * 嵌套 `settings` 子树。平铺键经两个宿主契约原样到达本包——schemastery object
 * resolve 对未声明根键 merge 透传（`@deepseek-ai/schemastery/lib/index.mjs`
 * 的 object resolve 与 `~standard.validate` 非 strict，volatile 节点缺省物化使
 * `settings` 恒在场）、cordis `resolveConfig` 与 `internal/config` waterfall
 * 全树分发——丢失点在本包 `normalizeConfigInput`：loader 输入恒含 `settings`
 * 缺省 `{}`，平铺抬升分支不触发，预置值静默回落默认。本函数只做识别（根层
 * 命中设置字段名的键集；设置字段名与行身份键、`settings` 本身不相交，无须再
 * 排除），警告与每形态去重在 `lib/index.js` 的 apply——**宿主行与工具行都
 * 检测并警告**（`warnFlatRootSettings(rawConfig, 'host')` 在场；0.2.5 生产
 * patch 的平铺键写在宿主行，只检工具行会让照抄迁移示例的部署静默回落）。
 * @param {object} config - apply 收到的行配置原始对象。
 * @returns {string[]} 误平铺在根层的设置键名（按字段声明顺序；空数组＝正形）。
 */
export function flatRootSettingKeys(config) {
  if (config === null || typeof config !== 'object') return [];
  return SETTING_FIELD_KEYS.filter((key) => config[key] !== undefined);
}

/**
 * 降级态回调（设计 §5.1 回调三形＋降级基线）：与**降级基线**深度相等的输入
 * 原样放行——基线＝降级时刻自检失败的那份已解析 `settings` 值（非法候选原值
 * 也在内：字段经 `resolveSettingsReport` 原样进基线，等值重放才对得上）。回调
 * 只见解析值，无法区分 loader 对未变化持久值的再解析与用户原样重存同一值——
 * 放行不改变持久状态（该值已在盘上），行与设置卡片活着、修复入口不死；与
 * 基线不同的新值一律照常执行判据源的全部判据（降级期间**不会**放行新的非法
 * 值落盘）。基线以 JSON 字面量嵌入函数源码：自包含＋自续序列化（见
 * `makeSelfSustaining`），不引用闭包或模块状态——活 schema 节点的回调对象是
 * 基线的唯一载体（宿主行与工具行共用同一模块实例时全局一致，客户端复活副本
 * 携带同一基线是共享序列化链的既定后果）。
 *
 * 两处基线 JSON 之外的补充：
 * - `NONFINITE`：基线里的非有限数（YAML `.inf`／`.nan`）经 `JSON.stringify`
 *   变成 `null`，逐键相等对不上；这些键改比 `String(v[key])`。
 * - `CORRUPT_RAW`：启动时 `settings` 整体是字符串、数组等非对象，基线各键
 *   都是 `undefined`、无法表达它；与原值 JSON 文本相等的输入原样放行。原值
 *   不可按 JSON 原样表示（含非有限数、不可序列化）或文本超过 4096 字符时
 *   不嵌此子句——loader 对该坏值的再解析会被拒绝并打 warn，行不死。
 * @param {object} baseline - 降级时刻自检失败的已解析 settings 值（全部设置键的普通值）。
 * @param {unknown} [corruptRaw] - 启动时整体损坏的 settings 原值；省略或不是
 *   非对象值时不嵌 `CORRUPT_RAW` 子句。
 * @returns {Function} 带自续 `toJSON` 的降级态回调。
 */
export function degradedSettingsCallback(baseline, corruptRaw) {
  const baselineSource = JSON.stringify(baseline ?? null);
  const keysSource = JSON.stringify(SETTING_FIELD_KEYS);
  const nonfiniteSource = JSON.stringify(nonfiniteMapOf(baseline));
  const corruptSource = JSON.stringify(serializeCorruptRaw(corruptRaw));
  // Function 构造的源码模板是**一段 JS 源码**、不是面向模型的文案：整体一块
  // 模板字面量（模型文案检查器按此登记豁免）。判据部分直接拼入
  // SETTINGS_CHECK_BODY——与 armedSettingsCallback 是同一段源码（config 测试
  // 用同一组非法值两形同值对账，判据与拒绝文案不存在第二份）。
  return makeSelfSustaining(() => Function('v', `"use strict";
const BASELINE = ${baselineSource};
const NONFINITE = ${nonfiniteSource};
const CORRUPT_RAW = ${corruptSource};
const KEYS = ${keysSource};
if (CORRUPT_RAW !== null) {
  try { if (JSON.stringify(v) === CORRUPT_RAW) return v; } catch (e) { void e; }
}
const sameAsBaseline = v !== null && typeof v === 'object' && BASELINE !== null
  && Object.keys(v).length === KEYS.length
  && KEYS.every((key) => key in v && (Object.prototype.hasOwnProperty.call(NONFINITE, key)
    ? typeof v[key] === 'number' && String(v[key]) === NONFINITE[key]
    : Array.isArray(v[key]) || Array.isArray(BASELINE[key])
      ? Array.isArray(v[key]) && Array.isArray(BASELINE[key])
        && JSON.stringify(v[key]) === JSON.stringify(BASELINE[key])
      : v[key] === BASELINE[key]));
if (sameAsBaseline) return v;
${SETTINGS_CHECK_BODY}`));
}

/**
 * 基线里非有限数的映射表：`{ 键: String(值) }`，只收数值字段。`JSON.stringify`
 * 把 `NaN`／`Infinity` 写成 `null`，降级回调对这些键改按字符串比较。
 * @param {unknown} baseline - 降级基线。
 * @returns {Record<string, string>} 非有限数键的字符串映射。
 */
function nonfiniteMapOf(baseline) {
  const out = {};
  if (baseline === null || typeof baseline !== 'object') return out;
  for (const [key] of NUMERIC_SPECS) {
    const value = baseline[key];
    if (typeof value === 'number' && !Number.isFinite(value)) out[key] = String(value);
  }
  return out;
}

/**
 * 整体损坏原值能否按 JSON 原样显示：可序列化、结果不是 `undefined`、不含
 * 非有限数（`JSON.stringify` 会把它们写成 `null`，同值比较会误放行）。
 * @param {unknown} value - 候选值。
 * @returns {boolean}
 */
function jsonReadable(value) {
  let nonFinite = false;
  let text;
  try {
    text = JSON.stringify(value, (key, inner) => {
      if (typeof inner === 'number' && !Number.isFinite(inner)) nonFinite = true;
      return inner;
    });
  } catch {
    return false;
  }
  return typeof text === 'string' && !nonFinite;
}

/** `CORRUPT_RAW` 子句的长度上限；超过则不嵌（设计 §7.2 已知限制）。 */
const CORRUPT_RAW_MAX_CHARS = 4096;

/**
 * 把整体损坏的 settings 原值序列化成降级回调里 `CORRUPT_RAW` 的 JSON 文本。
 * 只接受非对象值（对象值走基线逐键比较，不需要它）；不可按 JSON 原样表示
 * （含非有限数、不可序列化）或文本超过 4096 字符时返回 `null`（不嵌子句）。
 * @param {unknown} raw - 启动时整体损坏的 settings 原值。
 * @returns {string|null} JSON 文本，或不嵌子句时 `null`。
 */
function serializeCorruptRaw(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) return null;
  if (!jsonReadable(raw)) return null;
  const text = JSON.stringify(raw);
  return typeof text === 'string' && text.length <= CORRUPT_RAW_MAX_CHARS ? text : null;
}

/**
 * 判一份 `internal/config` waterfall 候选是否本包的行（宿主行与工具行）。
 * waterfall 是全树级的：宿主自己的行（如 `subagent`／`subagent_fork`）与
 * 其他插件的行同样流经本监听——识别标记：带 `toolName` 的候选必须是本包
 * 工具名之一；不带 `toolName` 的候选（宿主行全量、volatile 部分补丁、
 * simplify 最小写回）必须整体落在 settings 子树字段键集内。非本包候选
 * 原样放行，不进自检（foreign 配置过本包 schema 只会制造假降级登记）。
 *
 * `settings` 不是对象时（字符串、数组、数字、布尔——启动时的整体损坏值），
 * 默认不认领；`allowCorruptSettings` 为 `true` 的调用方（启动降级期的自检
 * 监听）认领它，才能对同一份坏值的再解析走等值跳过。`settings: null` 等价
 * 未设置，任何模式下都不认领。
 * @param {unknown} config - waterfall 载荷。
 * @param {{ allowCorruptSettings?: boolean }} [options] - 认领选项。
 * @returns {boolean}
 */
export function isOwnConfigCandidate(config, options) {
  if (!config || typeof config !== 'object') return false;
  if (config.toolName !== undefined) {
    return TOOL_NAMES.includes(config.toolName) || config.toolName === GOAL_TOOL_NAME;
  }
  const keysOf = (obj) => Object.keys(obj);
  if (config.settings !== undefined) {
    if (config.settings === null) return false;
    if (typeof config.settings !== 'object' || Array.isArray(config.settings)) {
      return options?.allowCorruptSettings === true;
    }
    return keysOf(config.settings).every((key) => SETTING_FIELD_KEYS.includes(key));
  }
  const flat = keysOf(config);
  return flat.length > 0 && flat.every((key) => SETTING_FIELD_KEYS.includes(key));
}

/**
 * 判 `internal/config` waterfall 的派发归属：正在 resolve 的行 Fiber 是否装载本包。
 *
 * cordis 契约（四宿主 rc.2–rc.5 的 cordis 4.0.5 逐字节一致）：`dispatch` 剥离
 * waterfall 的首个 this 实参并把监听器绑定其上（`callback.bind(thisArg)`），
 * `Fiber._resolveConfig`／loader 的 `_commitVolatile` 都以
 * `waterfall(fiber, "internal/config", raw, () => raw)` 发起——非箭头函数监听器
 * 的 `this` 即行 Fiber。装载器把行所载模块的 `name` 导出登记为
 * `fiber.runtime.name`，本包宿主行与工具行装载同一模块、恒为
 * `'dsh-async-tools'`。`runtime` 缺席（根 fiber 为 null、非装载路径的合成调用）
 * 一律按非本包处理——失效安全方向＝不自检：不产生假降级登记，也不放行身份
 * 写入（身份字段保护独立于本层）。归属甄别因此是双判据（N-CFG-01）：本函数
 * 核实行归属，`isOwnConfigCandidate` 只核候选形状——只按键集判断会把外来
 * 同名 `settings` 键的行误登记为本包降级。
 * @param {unknown} fiber - 监听器的 `this`（可能为 null／undefined／任意对象）。
 * @returns {boolean}
 */
export function isOwnRowFiber(fiber) {
  return !!fiber && typeof fiber === 'object'
    && !!fiber.runtime && typeof fiber.runtime === 'object'
    && fiber.runtime.name === 'dsh-async-tools';
}

/**
 * 当前武装状态（设计 §5.1 回调三形）。模块级：宿主行与工具行共用同一份
 * `lib/config.js` 模块实例，回调形态全局一致。初始容忍——启动容错要求
 * 「首播自检通过才武装」，装载即武装会让非法持久值的行直接装配失败；自检
 * 失败走降级（`setConfigValidationDegraded`，携带基线），降级同样记作未武装。
 */
let validationArmed = false;

/**
 * 切换 settings 子树校验回调的武装状态（`lib/settings.js` 的装配侧自检消费）。
 *
 * 换实现而不是换标志位：callback 必须自包含（序列化链硬性约束，见
 * `makeSelfSustaining`），不能引用模块级变量；各形各自是一份自续函数，
 * 切换 = 就地换活 schema 子树节点的 `callback`。切换会改变 schema 序列化，
 * describe revision 侧的表现属真机待验证子项（设计 §8.2 配置页面行）。
 * @param {boolean} armed - `true` 武装（写入拒绝/重载拦截），`false` 容忍（初始态）。
 * @returns {void}
 */
export function setConfigValidationArmed(armed) {
  validationArmed = armed === true;
  SETTINGS_NODE.callback = validationArmed ? armedSettingsCallback : tolerantSettingsCallback;
}

/**
 * 切到**降级态**回调（设计 §5.1 回调三形＋降级基线）：携带降级基线——与基线
 * 深度相等的输入放行，其余照常判据。基线以 JSON 字面量嵌进自续回调源码，
 * 活 schema 节点的回调对象是基线的唯一载体；`setConfigValidationArmed(true)`
 * （合法修复后）换回无基线的武装回调即清基线、重新武装。
 * @param {object} baseline - 降级时刻自检失败的已解析 settings 值（全部设置键的普通值）。
 * @param {unknown} [corruptRaw] - 启动时整体损坏的 settings 原值（字符串、数组等
 *   非对象）；传入时与它相等的输入原样放行，见 `degradedSettingsCallback`。
 * @returns {void}
 */
export function setConfigValidationDegraded(baseline, corruptRaw) {
  validationArmed = false;
  SETTINGS_NODE.callback = degradedSettingsCallback(baseline, corruptRaw);
}

/**
 * 读 settings 子树当前活的判据回调（容忍／武装／降级三形之一）。`lib/settings.js`
 * 的 `internal/config` 监听在启动降级期用它作谓词：候选经它放行就等价于宿主
 * resolve 会放行，可以跳过本次自检。只读，不切换形态。
 * @returns {Function} 当前活回调。
 */
export function readSettingsCallback() {
  return SETTINGS_NODE.callback;
}

/**
 * 读当前武装状态（测试与探针消费；生产行为只由 resolve 结果体现）。
 * @returns {boolean} 武装为 `true`，容忍为 `false`。
 */
export function isConfigValidationArmed() {
  return validationArmed;
}

/**
 * 带秒数读数的字段（需求 §5.4）：全部毫秒口径字段，**按声明顺序**。
 *
 * 导出它是为了让界面判据能按身份核对读数**长在哪些字段上**——只数读数个数答不出
 * "读数挂错了字段"（`verify/r24-judgements.mjs` 的 `judgeConfigForm` 用它核对
 * 每个带读数的输入框身份，探针 `verify/_visual/probe-r24-bundle-config.mjs` 读页面）。
 */
const MS_FIELD_KEYS = [
  'defaultYieldMs',
  'minYieldMs',
  'maxYieldMs',
  'defaultWaitMs',
  'minWaitMs',
  'maxWaitMs',
  'pollIntervalMs',
  'askTimeoutMs',
  'askExtendMs'
];
export { MS_FIELD_KEYS };

/**
 * 正有限数的断言，供测试直测判据之外的对照口径；**不在启动降级路径上**——
 * `resolveConfig` 的数值判据在判据源（`must be a number`／`is outside the allowed
 * range`），本函数的文案只在本函数直调时出现。
 * @param {unknown} value - 候选值。
 * @param {string} label - 字段名。
 * @throws {Error} 非正有限数时抛出。
 */
export function assertPositive(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${LOG_PREFIX} ${label} must be a positive finite number, got ${JSON.stringify(value)}`);
  }
}

/**
 * 把请求值夹紧到 `[min, max]`；缺省时取 `def`。
 * 纯函数，单测覆盖（设计 §8.2 核心矩阵）。
 * @param {number|undefined} requested - 调用者请求值。
 * @param {number} def - 缺省值。
 * @param {number} min - 下界。
 * @param {number} max - 上界。
 * @returns {number} 夹紧后的值。
 */
export function clamp(value, def, min, max) {
  const raw = value === undefined || value === null ? def : value;
  return Math.min(Math.max(raw, min), max);
}

/**
 * 必须保持 `min <= max` 的字段对（跨字段约束）。单一事实源在
 * `lib/budget-limits.js`（含 `pollIntervalMs <= maxWaitMs`；设置卡片的
 * 草稿校验与对账测试消费同一份）。
 */

/** 必须落在一个区间内的"默认值"字段：`[默认值键, 下限键, 上限键]`，三个都要查。 */
const DEFAULT_WITHIN_RANGE = [
  ['defaultYieldMs', 'minYieldMs', 'maxYieldMs'],
  ['defaultWaitMs', 'minWaitMs', 'maxWaitMs']
];

/**
 * 跨字段约束的对照实现，供探针与测试直测；**不在启动降级路径上**——
 * `resolveConfig` 只走判据源 `SETTINGS_CHECK_SOURCE`。保留本函数是为了让
 * 外部探针不依赖 schema 也能核对同一组不等式；两者对同一组值同判，由
 * `test/config.test.mjs` 对账。本函数的文案（`minYieldMs > maxYieldMs`、
 * `must lie within`）与判据源不同，生产路径不产生它。
 *
 * @param {object} c - 已解析的普通值配置（Ref 已拆）。
 * @throws {Error} 约束不满足时抛出。
 */
export function assertCrossFieldOrder(c) {
  for (const [minKey, maxKey] of ORDERED_PAIRS) {
    if (c[minKey] > c[maxKey]) throw new Error(`${LOG_PREFIX} ${minKey} > ${maxKey}`);
  }
  for (const [defaultKey, minKey, maxKey] of DEFAULT_WITHIN_RANGE) {
    if (c[defaultKey] < c[minKey] || c[defaultKey] > c[maxKey]) {
      throw new Error(`${LOG_PREFIX} ${defaultKey} must lie within [${minKey}, ${maxKey}]`);
    }
  }
}

/**
 * 解析并自检配置。违例直接抛（fail-fast，设计 §5.1）。
 *
 * 双向解包（见模块头）：入口 `materializeConfig` 拆输入侧的 `settings` 子树
 * Ref、`normalizeConfigInput` 把平铺输入归一成根形态，`Config()` 之后拆输出
 * 侧的同一个 Ref——`Schema.resolve` 对 volatile 节点必然包 Ref
 * （`schemastery/lib/index.mjs:265-273`），不拆的话判据比的是 Ref 对象而不是值。
 *
 * 设置字段的全部判据（类型、界限、枚举、名单、五条跨字段不等式）只调用判据源
 * `SETTINGS_CHECK_SOURCE`：与 schema 层 transform 回调是同一段源码，且不依赖
 * 回调形态——容忍态与降级态下 `Config()` 放行的非法值在这里照样被拒，是运行侧
 * 的第二道防线。降级登记要的是不抛错的回执，走 `resolveSettingsReport`。
 * @param {object} raw - cordis 传入的配置（`settings` 可能是子树 Ref；平铺
 *   输入等价于 settings 子树内容）。
 * @returns {object} 冻结后的生效配置（全普通值、平铺形状）。
 */
export function resolveConfig(raw) {
  const resolved = Config(normalizeConfigInput(materializeConfig(raw)));
  const settings = unwrapVolatile(resolved.settings);
  // 整体损坏守卫：`settings` 不是普通对象时不逐键搬运——否则 21 个键全是
  // undefined，报出的是逐字段 type 而不是一条 corrupt。容忍态 `Config()` 把
  // 字符串、数组等原样放行到这里；判据源对同一输入给出 corrupt 组的文案。
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
    settingsCheck(settings);
  }
  const c = {};
  for (const key of SETTING_FIELD_KEYS) c[key] = settings[key];
  if (resolved.toolName !== undefined) c.toolName = resolved.toolName;
  // 行身份归属与 toolName 同款搬运（非 volatile 的行身份字段，设计 §6.2）。
  if (resolved.owningPreset !== undefined) c.owningPreset = resolved.owningPreset;
  // 委托行级键搬运，约束按本包实际口径（需求 §2.3.1，设计 §3.3）：允许集合
  // 不重复；agentPreset 含于允许集合的校验仅在允许集合在场时执行。
  // 物化怪癖折回：无键的 agentOptions＝未配置（不携带、父继承交宿主侧）。
  // allowedAgentPresets 的声明（`.min(1).default(void 0)`，见 Config 注释）
  // 使解析结果要么缺席（undefined）要么非空——显式空数组与空串元素在
  // schema 层即被原生同形拒绝。原料层的可读拒绝（词典文案）在
  // `lib/settings.js` 的 internal/config 监听（设计 §5.1）。
  if (resolved.agentOptions !== undefined && Object.keys(resolved.agentOptions).length > 0) {
    c.agentOptions = resolved.agentOptions;
  }
  if (resolved.allowedAgentPresets !== undefined) {
    const presets = resolved.allowedAgentPresets;
    if (new Set(presets).size !== presets.length) {
      throw new Error(`${LOG_PREFIX} allowedAgentPresets contains duplicate preset ids`);
    }
    c.allowedAgentPresets = presets;
    if (resolved.agentPreset !== undefined && !presets.includes(resolved.agentPreset)) {
      throw new Error(`${LOG_PREFIX} agentPreset must be included in allowedAgentPresets`);
    }
  }
  if (resolved.agentPreset !== undefined) c.agentPreset = resolved.agentPreset;
  settingsCheck(c);
  // 判据通过后的出厂归一（只收尾冻结输出形状；非法输入已在上方被拒）：
  // 五个开关恒为布尔（三处消费点仍写 `=== true`，布尔三值不外漏）。
  c.silentFailureGuard = c.silentFailureGuard === true;
  // 提问接管开关（需求 §4.1）与展示开关（需求 9.3.4）：默认关。
  c.askTakeover = c.askTakeover === true;
  c.workflowProgressLog = c.workflowProgressLog === true;
  c.fullCommandEcho = c.fullCommandEcho === true;
  // 目标继续开关（需求 §3.5）：默认关；快照缺席/降级侧的授权读取在
  // lib/goal.js 按 unknown 处理，不经归一伪装成确认值。
  c.agentManageGoal = c.agentManageGoal === true;
  // subagentProvider：trim 后为空 → 回默认（与 jobKind 的空串被拒有意不同，见字段注释）。
  const providerName = typeof c.subagentProvider === 'string' ? c.subagentProvider.trim() : '';
  c.subagentProvider = providerName === '' ? DEFAULT_SUBAGENT_PROVIDER : providerName;
  // 预设绑定名单（需求 9.4）：形状已由判据源检查，这里只做防御性复制——
  // `.default(数组)` 的引用语义未核（见 PRESET_FIELDS），复制后冻结，消费者不可
  // 经引用改写生效值、schema 默认常量不被共享改写。
  c.boundPresets = Object.freeze([...c.boundPresets]);
  return Object.freeze(c);
}

/**
 * 判据源的结构化条目（不抛错）：对一份 settings 值跑判据源，有问题时返回全部
 * 条目（形状见 `SETTINGS_CHECK_BODY` 注释），合法时返回空数组。供降级登记
 * 与页面呈现；判据与拒绝文案同出于判据源。
 * @param {unknown} settings - 已解析的 settings 值（普通对象或整体损坏的原值）。
 * @returns {object[]} 问题条目，按判据源的收集顺序。
 */
export function settingsIssuesOf(settings) {
  try {
    settingsCheck(settings);
  } catch (error) {
    return error !== null && typeof error === 'object' && Array.isArray(error.issues) ? error.issues : [];
  }
  return [];
}

/**
 * 解析 settings 子树并给出不抛错的报告（设计 §4.3，降级登记的取值通道）：
 * 临时换容忍回调 → `Config()` → 还原回调（三步同步完成，宿主的 resolve 不在
 * 这段内发生），所以逐字段、跨字段与整体损坏都能在这里拿到结果。
 * - `settingsRaw`：`Config()` 解析出的 settings 值。对象输入是补齐默认值的
 *   21 键对象（未知键丢弃）；字符串、数组、数字、布尔原样返回；`null` 与缺席
 *   等价于 `{}`，不视为损坏。
 * - `value`：降级基线——全部设置键的已解析值；整体损坏时每个键都是 `undefined`。
 *   schema 解析有确定性（同一 raw 再解析给回调同一输入），loader 的 simplify
 *   最小形状写回不产生假差异，基线比较因此落在已解析值上。
 * - `issues`：判据源对 `settingsRaw` 的全部问题条目，合法时为空数组。
 * @param {object} raw - cordis 传入的配置（`settings` 可能是子树 Ref）。
 * @returns {{ settingsRaw: unknown, value: object, issues: object[] }} 解析报告。
 */
export function resolveSettingsReport(raw) {
  const savedCallback = SETTINGS_NODE.callback;
  SETTINGS_NODE.callback = tolerantSettingsCallback;
  try {
    const resolved = Config(normalizeConfigInput(materializeConfig(raw)));
    const settingsRaw = unwrapVolatile(resolved.settings);
    const objectLike = settingsRaw !== null && typeof settingsRaw === 'object' && !Array.isArray(settingsRaw);
    const value = {};
    for (const key of SETTING_FIELD_KEYS) value[key] = objectLike ? settingsRaw[key] : undefined;
    return { settingsRaw, value, issues: settingsIssuesOf(settingsRaw) };
  } finally {
    SETTINGS_NODE.callback = savedCallback;
  }
}

/**
 * 降级基线的取值通道：`resolveSettingsReport(raw).value`（全部设置键的已解析
 * 普通值，不做自检；整体损坏时各键为 `undefined`）。
 * @param {object} raw - cordis 传入的配置（`settings` 可能是子树 Ref）。
 * @returns {object} 全部设置键普通值的已解析 settings 子树。
 */
export function resolveSettingsValue(raw) {
  return resolveSettingsReport(raw).value;
}

/**
 * 夹紧 `async_run` 的首次等待预算。
 * @param {number|undefined} requested - 模型传入的 yield_ms。
 * @param {object} c - 生效配置。
 * @returns {number} 预算毫秒数。
 */
export function resolveYield(requested, c) {
  return clamp(requested, c.defaultYieldMs, c.minYieldMs, c.maxYieldMs);
}

/**
 * 夹紧单次等待预算。`async_wait` 的 `wait_ms` 是必填参数（需求 §2.1.1），
 * 因此缺省时抛错而非静默取默认值——"忘了填"必须被模型看见。错误文案经 execute
 * 路径到达模型，按 `agentLang` 取双语表（需求 §5.3：中文档不得静默漏出英文）。
 * @param {number|undefined} requested - 模型传入的 wait_ms。
 * @param {object} c - 生效配置。
 * @returns {number} 预算毫秒数。
 */
export function resolveWait(requested, c) {
  if (requested === undefined || requested === null) {
    throw new Error(t(c.agentLang, 'error.waitRequired', {
      minWaitMs: c.minWaitMs, maxWaitMs: c.maxWaitMs
    }));
  }
  return clamp(requested, c.defaultWaitMs, c.minWaitMs, c.maxWaitMs);
}
