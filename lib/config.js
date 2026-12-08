/**
 * 配置 schema、默认值与夹紧函数。
 *
 * 设计依据：需求 §5.1/§5.2 与设计 §5.1。数字体系遵循需求 §5.2，不得自创。
 * ## 三处形态要点
 *
 * 1. **根形态：settings 子树**。`Config` 根是普通对象，只挂三类成员：行级
 *    非配置字段——行身份字段 `toolName`、`owningPreset` 与三个委托行级键
 *    `agentOptions`、`agentPreset`、`allowedAgentPresets`（需求 §2.3.1，非
 *    volatile 固定路径）——以及 `settings` 子树（`z.transform(23 字段)
 *    .default({})`）。23 个 schema 键中 `askUiSeat` 为历史兼容字段（退役、
 *    不可编辑），可编辑字段 22 个（八组，设计 §5.5——含本轮 Token 优化组的
 *    `tokenOptimization`＋`tokenPresetChoices` 与目标继续组的
 *    `agentManageGoal`），全部住在子树里，字段自身
 *    不逐个挂 volatile
 *    标记——schemastery 禁止 volatile 嵌套，volatile 节点之内的字段
 *    再挂 volatile 会在 resolve 期抛错。设置表单来自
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
import { canonicalTokenGuidanceIds, t } from './text.js';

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

/** 工具名字面量 schema。 */
export const ToolNameSchema = z.union(TOOL_NAMES);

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
 */
const BUDGET_FIELDS = {
  /**
   * `async_run` 的首次等待默认值（需求 §5.2：20000，理由见文档）。
   *
   * 本组全部字段声明为 `z.any().default(...)`：逐字段的类型、范围、整数性与
   * 跨字段关系集中在 `SETTINGS_CHECK_SOURCE` 判定，由武装/降级回调与
   * `resolveConfig` 共用。字段层不再先抛错——启动时已损坏的持久值必须活着走到
   * apply 自检，由降级保住行与设置卡片（字段层拦死会让修复入口一起消失）。
   * 下界/上界的单一来源仍是 `lib/budget-limits.js` 的 `FIELD_MIN`／`FIELD_MAX`
   * （毫秒字段 1、`askTimeoutMs` 10000；客户端内联同值由 T23c 对账），判据源内联
   * 的 `NUMERIC_SPECS` 与它们同值（config 测试对账）。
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
   * 批间口径：预算上移到**输入代**记账——两次模型组稿（agent/pre-step）之间
   * 的各批**累计**封顶，后续批按「`maxResultChars` − 代内已交付」开批、不再
   * 各批恢复全额（§2.6 输入代记账；跨批合计由 RC-GEN 锚定）。
   *
   * 单位是字符（`String#length`），**不是字节**。`dsh-tool-jobs` 的
   * `TextRetainer(maxBytes)` 是另一层（作业注册表内部的通知文案预算），两者不同层：
   * 这个值是模型可见的截断长度，按字符算才对得上"模型看到多少"。
   * 保持字符口径（需求 §5.2：按 `String.length` 计量），不得改成字节。
   * **正整数**（需求 §5.2）——注册时按 `maxResultChars × 3` 换算环形缓冲的
   * `outputLimitBytes`，宿主要求它是正安全整数；小数与越界值由判据源
   * （`NUMERIC_SPECS` 的整数标记与上下界）拒绝，设置表单的草稿校验仍由客户端
   * `boundedNumberSpec` 在 parse 层先挡。上界与三倍换算联动：1000000 字符 →
   * 环形缓冲上界 3MB/作业。
   */
  maxResultChars: z.any().default(12000),

  /**
   * 作业种类名。非空：空串会让作业在注册表里没有可辨识的 kind，
   * 出问题时 `job_list` / 日志里都认不出它。
   */
  jobKind: z.any().default(DEFAULT_JOB_KIND),

  /**
   * `async_agent` 的子代理后端名（需求 §2.3.1）。**空串回默认 `'spawn'`**——
   * 与 `jobKind` 空串抛错的策略**有意不同**：jobKind 是
   * 标识符键（拼进注册表的 kind，坏值静默错位，故抛）；provider 名无效只能在
   * **执行时**对着注册表报可读错误（注册表在宿主侧且可变，schema 里枚举会过期），
   * 空串回默认让"没配"等价"用 spawn"。schema 层因此**不设** `.min(1)`。
   */
  subagentProvider: z.any().default(DEFAULT_SUBAGENT_PROVIDER)
};

/**
 * 语言字段表（需求 §5.3）：与预算字段**分开**的一组 settings 子树字段。
 *
 * `uiLang` 属展示侧（`client.js` 的词典选择，`"auto"` 跟随宿主语言）；
 * `agentLang` 管 Agent 侧（五个工具的模型可见文案）。
 *
 * 字段声明为 `z.any().default(...)`，值域（需求 §5.2 的枚举表）由
 * `SETTINGS_CHECK_SOURCE` 的 `ENUM_SPECS` 判定：写入期拒绝在武装/降级回调，
 * 启动时的枚举外值由 apply 自检降级为出厂默认并保留修复入口。不用 schema
 * `z.union` 的取舍与布尔字段相同：字段层抛错会在装配 resolve 杀死行，设置
 * 卡片随之消失；也不用 `.loose()`——它会静默收敛成默认，写入方看到「成功但
 * 值变了」，正是要拦的形态。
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
 * （零/负延长形同未点，语义交给"无在窗批返回 0"），上界与到期分段的单段上限同值。
 * 三者与其余字段同款 `z.any().default(...)`，数值界由 `NUMERIC_SPECS` 判定。
 * `askUiSeat` 在 0.2.2 线已退役（需求 5.1 行 563）：任意值都不阻止装载或保存、
 * 不进判据与明细、设置页不显示，旧值只作 schema 兼容读取（021 线仍在用）。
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
 * Token 优化字段表（需求 §3.6/§5.4.2，设计 §3.8.1/§5.4.2）：总开关
 * `tokenOptimization`（布尔，默认关）与按预设选择对象 `tokenPresetChoices`
 * （默认 `{}`）。两键与 `PRESET_FIELDS` 同款 `z.any().default(...)` 取取：
 * 启动损坏值活着走到 apply 自检降级（修复入口不死），新写入在回调与
 * `resolveConfig` 拒绝。
 *
 * `tokenPresetChoices` 的 wire 形状（设计 §5.4.2）：
 * `Record<PresetId, {guidance?: string[], disabledTools?: ToolRef[],
 * disabledPlugins?: RowRef[]}>`，`RowRef={path:string[], module:string}`、
 * `ToolRef` 同形加 `tool:string`。判据（字符串非空、无首尾空白、无控制字符；
 * 对象只收已知成员；预设 ID 与路径段拒绝原型污染键；重复按纪律 ID／
 * `[path,module]`／`[path,module,tool]` 判定）写成自包含检查
 * `TOKEN_CHOICES_VALIDATOR_SOURCE`，进武装/降级回调（写入拒绝链）与
 * `resolveConfig`（运行侧第二道防线）——模块侧消费同一份源码构造，三侧判据
 * 单源。未知但合法的 ID 与引用可存可移除、不自动迁移（`resolveConfig` 的
 * 规范化只排规范序，不丢未知项）；显式空对象 `{}` 是合法的用户覆盖（与 unset
 * 区分，设计 §5.4.2「全清生成 {}」）；缺省子数组＝无选择（规范化丢弃空成员，
 * 空预设项删除）。停用数组（`disabledTools`／`disabledPlugins`）由设置页 Token
 * 块按服务端目录驱动产出（TOKEN-STOP-01），保存后经有界异步应用队列重算目标
 * 组合（`lib/preset-assembly.js`）——本表只管 wire 形状与默认，不阻断。
 */
const TOKEN_FIELDS = {
  tokenOptimization: z.any().default(false),
  tokenPresetChoices: z.any().default({})
};

/**
 * 目标继续字段表（需求 §3.5/§5.2，设计 §3.7/§5.4.2）：`agentManageGoal`
 * （布尔，默认关——开关默认关闭，需求 3.5/5.2）。与 `TOKEN_FIELDS` 同款
 * `z.any().default(...)` 降级口径：启动损坏值活着走到 apply 自检降级
 * （修复入口不死），新写入在武装/降级回调与 `resolveConfig` 拒绝。
 *
 * 该开关是 async_goal 的**唯一授权源**（设计 3.7.2 开关证据独立）：目标继续
 * 拥有独立授权状态，不能以普通设置的可沿用旧值授权——读取与授权代判定在
 * `lib/goal.js`，本表只管形状与默认。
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
 * Token 选择对象的 wire 判据（设计 §5.4.2），**自包含函数表达式源码**——
 * 武装/降级回调（自续序列化，不得引用闭包）与 `resolveConfig`（运行侧第二道
 * 防线）三侧共用同一段源码构造，判据与拒绝文案单源不漂移（config 测试三侧
 * 对账锁定）。返回 `null`＝合法，否则返回英文原因串（拼进
 * `[async-tools] type violation: ...`）。
 */
const TOKEN_CHOICES_VALIDATOR_SOURCE = `
(function tokenChoicesError(value) {
  var FORBIDDEN_KEYS = ['__proto__', 'prototype', 'constructor'];
  var CONTROL_CHARS = /[\\u0000-\\u001f\\u007f]/;
  function stringProblem(s) {
    if (typeof s !== 'string' || s.length === 0) return 'a non-empty string';
    if (s !== s.trim()) return 'a string without leading or trailing whitespace';
    if (CONTROL_CHARS.test(s)) return 'a string without control characters';
    return null;
  }
  function shown(x) {
    var r;
    try { r = JSON.stringify(x); } catch (e) { r = String(x); }
    return r === undefined ? String(x) : r;
  }
  function pathProblem(path, where) {
    if (!Array.isArray(path)) return where + ' must be an array of row path segments, got ' + shown(path);
    for (var i = 0; i < path.length; i += 1) {
      var seg = path[i];
      if (FORBIDDEN_KEYS.indexOf(seg) !== -1) {
        return where + ' has a forbidden path segment ' + shown(seg);
      }
      var p = stringProblem(seg);
      if (p !== null) return where + ' path segments must each be ' + p;
    }
    return null;
  }
  function refProblem(ref, where, withTool) {
    if (ref === null || typeof ref !== 'object' || Array.isArray(ref)) {
      return where + ' must be an object, got ' + shown(ref);
    }
    var pp = pathProblem(ref.path, where);
    if (pp !== null) return pp;
    var mp = stringProblem(ref.module);
    if (mp !== null) return where + '.module must be ' + mp;
    if (withTool) {
      var tp = stringProblem(ref.tool);
      if (tp !== null) return where + '.tool must be ' + tp;
    }
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return 'tokenPresetChoices must be an object keyed by preset id, got ' + shown(value);
  }
  var presetIds = Object.keys(value);
  for (var pi = 0; pi < presetIds.length; pi += 1) {
    var presetId = presetIds[pi];
    if (FORBIDDEN_KEYS.indexOf(presetId) !== -1) {
      return 'tokenPresetChoices has a forbidden preset id ' + shown(presetId);
    }
    var idProblem = stringProblem(presetId);
    if (idProblem !== null) return 'tokenPresetChoices preset ids must be ' + idProblem;
    var entry = value[presetId];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return 'tokenPresetChoices[' + shown(presetId) + '] must be an object, got ' + shown(entry);
    }
    var members = Object.keys(entry);
    for (var mi = 0; mi < members.length; mi += 1) {
      if (members[mi] !== 'guidance' && members[mi] !== 'disabledTools' && members[mi] !== 'disabledPlugins') {
        return 'tokenPresetChoices[' + shown(presetId) + '] has unknown member ' + shown(members[mi]);
      }
    }
    if (entry.guidance !== undefined) {
      var g = entry.guidance;
      if (!Array.isArray(g)) {
        return 'tokenPresetChoices[' + shown(presetId) + '].guidance must be an array of discipline ids, got ' + shown(g);
      }
      var seen = {};
      for (var gi = 0; gi < g.length; gi += 1) {
        var gp = stringProblem(g[gi]);
        if (gp !== null) return 'tokenPresetChoices[' + shown(presetId) + '].guidance entries must be ' + gp;
        if (Object.prototype.hasOwnProperty.call(seen, g[gi])) {
          return 'tokenPresetChoices[' + shown(presetId) + '].guidance contains duplicate id ' + shown(g[gi]);
        }
        seen[g[gi]] = true;
      }
    }
    if (entry.disabledPlugins !== undefined) {
      var plugs = entry.disabledPlugins;
      if (!Array.isArray(plugs)) {
        return 'tokenPresetChoices[' + shown(presetId) + '].disabledPlugins must be an array of {path, module} refs, got ' + shown(plugs);
      }
      var seenPlugs = {};
      for (var xi = 0; xi < plugs.length; xi += 1) {
        var rProblem = refProblem(plugs[xi], 'tokenPresetChoices[' + shown(presetId) + '].disabledPlugins[' + xi + ']', false);
        if (rProblem !== null) return rProblem;
        var pk = JSON.stringify(plugs[xi].path) + '\\u0000' + plugs[xi].module;
        if (Object.prototype.hasOwnProperty.call(seenPlugs, pk)) {
          return 'tokenPresetChoices[' + shown(presetId) + '].disabledPlugins contains duplicate refs';
        }
        seenPlugs[pk] = true;
      }
    }
    if (entry.disabledTools !== undefined) {
      var tools = entry.disabledTools;
      if (!Array.isArray(tools)) {
        return 'tokenPresetChoices[' + shown(presetId) + '].disabledTools must be an array of {path, module, tool} refs, got ' + shown(tools);
      }
      var seenTools = {};
      for (var ti = 0; ti < tools.length; ti += 1) {
        var tProblem = refProblem(tools[ti], 'tokenPresetChoices[' + shown(presetId) + '].disabledTools[' + ti + ']', true);
        if (tProblem !== null) return tProblem;
        var tk = JSON.stringify(tools[ti].path) + '\\u0000' + tools[ti].module + '\\u0000' + tools[ti].tool;
        if (Object.prototype.hasOwnProperty.call(seenTools, tk)) {
          return 'tokenPresetChoices[' + shown(presetId) + '].disabledTools contains duplicate refs';
        }
        seenTools[tk] = true;
      }
    }
  }
  return null;
})`;

/**
 * 模块侧判据（`resolveConfig` 消费）：经 `Function` 从同一段源码构造，
 * 与回调内的副本零漂移。见 `SETTINGS_CHECK_SOURCE`。
 */

/**
 * 判据源内联数值表：`[键, 最小值, 最大值, 是否整数]`，**按声明顺序**。10 个数值
 * 字段与 `lib/budget-limits.js` 的 `FIELD_MIN`／`FIELD_MAX` 同值（config 测试与
 * `client.js` 的内联表三方对账）；判定/拒绝文案统一由 `SETTINGS_CHECK_SOURCE`
 * 产出，武装回调、降级回调与 `resolveConfig` 三侧同源。
 * @type {ReadonlyArray<readonly [string, number, number, boolean]>}
 */
export const NUMERIC_SPECS = Object.freeze([
  ['defaultYieldMs', FIELD_MIN.defaultYieldMs, FIELD_MAX.defaultYieldMs, false],
  ['minYieldMs', FIELD_MIN.minYieldMs, FIELD_MAX.minYieldMs, false],
  ['maxYieldMs', FIELD_MIN.maxYieldMs, FIELD_MAX.maxYieldMs, false],
  ['defaultWaitMs', FIELD_MIN.defaultWaitMs, FIELD_MAX.defaultWaitMs, false],
  ['minWaitMs', FIELD_MIN.minWaitMs, FIELD_MAX.minWaitMs, false],
  ['maxWaitMs', FIELD_MIN.maxWaitMs, FIELD_MAX.maxWaitMs, false],
  ['pollIntervalMs', FIELD_MIN.pollIntervalMs, FIELD_MAX.pollIntervalMs, false],
  ['maxResultChars', FIELD_MIN.maxResultChars, FIELD_MAX.maxResultChars, true],
  ['askTimeoutMs', FIELD_MIN.askTimeoutMs, FIELD_MAX.askTimeoutMs, false],
  ['askExtendMs', FIELD_MIN.askExtendMs, FIELD_MAX.askExtendMs, false]
]);

/**
 * 判据源内联枚举表：`[键, 合法值]`。0.2.2 线只有两个语言字段；`askUiSeat` 已退役，
 * 任意值都不判定（021 线把它登记为本表第三项）。
 * @type {ReadonlyArray<readonly [string, readonly string[]]>}
 */
export const ENUM_SPECS = Object.freeze([
  ['uiLang', Object.freeze(['auto', 'zh', 'en'])],
  ['agentLang', Object.freeze(['en', 'zh'])]
]);

/** 判据源内联布尔键（022 线六键：四显示/防线开关 + Token 优化 + 目标继续）。 */
const BOOL_KEYS = Object.freeze([
  'silentFailureGuard', 'askTakeover', 'workflowProgressLog', 'fullCommandEcho',
  'tokenOptimization', 'agentManageGoal'
]);

/**
 * 写入判据组的**自包含**源码（武装/降级回调与 `resolveConfig` 同源，设计 §5.1）：
 * `settings` 形状、五条链式不等式、10 个数值字段（类型/整数性/上下界）、枚举、
 * `jobKind` 两档、`subagentProvider` 类型、布尔、`boundPresets` 与
 * `tokenPresetChoices`。源码经 `Function` 构造（序列化链硬性约束，见
 * `makeSelfSustaining`），不得引用闭包；数值/枚举/布尔表以 JSON 字面量内嵌，
 * 与导出的 `NUMERIC_SPECS`／`ENUM_SPECS` 同值。
 *
 * 结构化明细：`collectIssues` 产出 `{key, kind, raw, rawReadable, peers?, message}`；
 * `failWith` 按固定组序（corrupt → conflict → type（数值/枚举/jobKind 非字符串/
 * provider）→ 布尔 → 名单 → Token → jobKindEmpty）只抛第一个非空组，并把**全部**
 * 条目挂在 `error.issues` 上。冲突组必须先于类型组抛出——既有
 * `test/config.test.mjs` 的「跨字段＋布尔」双腿要求只出 `cross-field violation`。
 * 布尔条目的 `kind` 是 `type`（设计 §4.6，页面与回执按同一取值），但拒绝组仍按
 * 布尔键集单独成组、排在 `type`／`range` 之后（数值类型错与布尔类型错并存时
 * 只抛数值组的消息）。
 */
const SETTINGS_CHECK_BASE = `
function shown(value) {
  var text;
  try { text = JSON.stringify(value); } catch (e) { return String(value); }
  return text === undefined ? String(value) : text;
}
function readableOf(value) {
  try { return JSON.stringify(value) !== undefined; } catch (e) { return false; }
}
var CHAIN_PAIRS = [['minYieldMs', 'defaultYieldMs'], ['defaultYieldMs', 'maxYieldMs'], ['minWaitMs', 'defaultWaitMs'], ['defaultWaitMs', 'maxWaitMs'], ['pollIntervalMs', 'maxWaitMs']];
var NUMERIC_SPECS = ${JSON.stringify(NUMERIC_SPECS)};
var ENUM_SPECS = ${JSON.stringify(ENUM_SPECS)};
var BOOL_KEYS = ${JSON.stringify(BOOL_KEYS)};
function collectIssues(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    return [{ key: null, kind: 'corrupt', raw: v, rawReadable: readableOf(v),
      message: 'settings must be an object, got ' + shown(v) }];
  }
  var issues = [];
  var i;
  for (i = 0; i < CHAIN_PAIRS.length; i += 1) {
    var leftKey = CHAIN_PAIRS[i][0];
    var rightKey = CHAIN_PAIRS[i][1];
    var left = v[leftKey];
    var right = v[rightKey];
    if (typeof left === 'number' && isFinite(left) && typeof right === 'number' && isFinite(right) && left > right) {
      issues.push({ key: leftKey, kind: 'conflict', raw: left, rawReadable: readableOf(left),
        peers: [rightKey],
        message: leftKey + '=' + shown(left) + ' > ' + rightKey + '=' + shown(right) });
    }
  }
  for (i = 0; i < NUMERIC_SPECS.length; i += 1) {
    var spec = NUMERIC_SPECS[i];
    var key = spec[0];
    var min = spec[1];
    var max = spec[2];
    var integer = spec[3];
    var value = v[key];
    if (typeof value !== 'number' || !isFinite(value)) {
      issues.push({ key: key, kind: 'type', raw: value, rawReadable: readableOf(value),
        message: key + ' must be a number, got ' + shown(value) });
      continue;
    }
    if (integer && !Number.isInteger(value)) {
      issues.push({ key: key, kind: 'type', raw: value, rawReadable: true,
        message: key + ' must be an integer, got ' + shown(value) });
      continue;
    }
    if (value < min || value > max) {
      issues.push({ key: key, kind: 'range', raw: value, rawReadable: true,
        message: key + '=' + shown(value) + ' is outside the allowed range [' + min + ', ' + max + ']' });
    }
  }
  for (i = 0; i < ENUM_SPECS.length; i += 1) {
    var enumKey = ENUM_SPECS[i][0];
    var enumValues = ENUM_SPECS[i][1];
    var enumValue = v[enumKey];
    if (typeof enumValue !== 'string' || enumValues.indexOf(enumValue) === -1) {
      issues.push({ key: enumKey, kind: 'type', raw: enumValue, rawReadable: readableOf(enumValue),
        message: enumKey + ' must be one of ' + JSON.stringify(enumValues) + ', got ' + shown(enumValue) });
    }
  }
  if (typeof v.jobKind !== 'string') {
    issues.push({ key: 'jobKind', kind: 'type', raw: v.jobKind, rawReadable: readableOf(v.jobKind),
      message: 'jobKind must be a string, got ' + typeof v.jobKind + ' ' + shown(v.jobKind) });
  }
  if (typeof v.subagentProvider !== 'string') {
    issues.push({ key: 'subagentProvider', kind: 'type', raw: v.subagentProvider, rawReadable: readableOf(v.subagentProvider),
      message: 'subagentProvider must be a string, got ' + typeof v.subagentProvider + ' ' + shown(v.subagentProvider) });
  }
  for (i = 0; i < BOOL_KEYS.length; i += 1) {
    var boolKey = BOOL_KEYS[i];
    if (typeof v[boolKey] !== 'boolean') {
      issues.push({ key: boolKey, kind: 'type', raw: v[boolKey], rawReadable: readableOf(v[boolKey]),
        message: boolKey + ' must be a boolean, got ' + typeof v[boolKey] + ' ' + shown(v[boolKey]) });
    }
  }
  var listKind = null;
  if (!Array.isArray(v.boundPresets)) listKind = 'list';
  else if (v.boundPresets.some(function (id) { return typeof id !== 'string' || id.length === 0; })) listKind = 'emptyId';
  else if (new Set(v.boundPresets).size !== v.boundPresets.length) listKind = 'duplicateId';
  if (listKind !== null) {
    issues.push({ key: 'boundPresets', kind: listKind, raw: v.boundPresets, rawReadable: readableOf(v.boundPresets),
      message: 'boundPresets must be an array of unique non-empty preset ids, got ' + shown(v.boundPresets) });
  }
  var tokenErr = tokenChoicesError(v.tokenPresetChoices);
  if (tokenErr !== null) {
    issues.push({ key: 'tokenPresetChoices', kind: 'tokenShape', raw: v.tokenPresetChoices,
      rawReadable: readableOf(v.tokenPresetChoices), message: tokenErr });
  }
  if (v.jobKind === '') {
    issues.push({ key: 'jobKind', kind: 'jobKindEmpty', raw: '', rawReadable: true,
      message: 'jobKind must be a non-empty string' });
  }
  return issues;
}
function failWith(issues) {
  var isBoolEntry = function (entry) {
    return entry.kind === 'type' && BOOL_KEYS.indexOf(entry.key) !== -1;
  };
  var buckets = [
    issues.filter(function (entry) { return entry.kind === 'corrupt'; }),
    issues.filter(function (entry) { return entry.kind === 'conflict'; }),
    issues.filter(function (entry) { return entry.kind === 'range' || (entry.kind === 'type' && !isBoolEntry(entry)); }),
    issues.filter(isBoolEntry),
    issues.filter(function (entry) { return entry.kind === 'list' || entry.kind === 'emptyId' || entry.kind === 'duplicateId'; }),
    issues.filter(function (entry) { return entry.kind === 'tokenShape'; }),
    issues.filter(function (entry) { return entry.kind === 'jobKindEmpty'; })
  ];
  var prefixes = [
    '[async-tools] type violation: ',
    '[async-tools] cross-field violation: ',
    '[async-tools] type violation: ',
    '[async-tools] type violation: ',
    '[async-tools] type violation: ',
    '[async-tools] type violation: ',
    '[async-tools] '
  ];
  for (var i = 0; i < buckets.length; i += 1) {
    if (buckets[i].length === 0) continue;
    var messages = buckets[i].map(function (entry) { return entry.message; });
    var error = new Error(prefixes[i] + messages.join('; '));
    error.issues = issues;
    throw error;
  }
}
const tokenChoicesError = ${TOKEN_CHOICES_VALIDATOR_SOURCE};
`;

/** 判据源（抛错形）：三侧共用；拒绝时 `error.issues` 携带全部条目。 */
const SETTINGS_CHECK_SOURCE = SETTINGS_CHECK_BASE + `
var __issues = collectIssues(v);
if (__issues.length > 0) throw failWith(__issues);
return v;`;

/** 判据源（明细形）：`resolveSettingsReport` 取结构化明细用（判定规则完全同源）。 */
const SETTINGS_ISSUES_SOURCE = SETTINGS_CHECK_BASE + `
return collectIssues(v);`;

/** 模块侧判据（`resolveConfig` 消费）；与回调内副本由同一段源码构造。 */
const settingsCheck = Function('v', '"use strict";' + SETTINGS_CHECK_SOURCE);

/** 模块侧明细采集（`resolveSettingsReport` 消费）。 */
const settingsIssuesOf = Function('v', '"use strict";' + SETTINGS_ISSUES_SOURCE);

/**
 * 武装态回调：写入判据组＝`SETTINGS_CHECK_SOURCE`（见其头注）。写入拒绝
 * （`settings/update`/`replace`/`mutate` 经 `configEditor.edit` 落盘前 resolve
 * 完整下一值）与运行中非法重载拦截（loader `_commitVolatile` 的 resolve）都
 * 靠它。判据集中到回调而不放字段 schema：启动损坏值要活着走到 apply 自检
 * 降级（见 `FLAG_FIELDS`），运行中的新非法提交才在这里拒绝——启动保守处理与
 * 新输入校验分离是需求 §5.1 的要求。
 */
const armedSettingsCallback = makeSelfSustaining(() => Function('v', '"use strict";' + SETTINGS_CHECK_SOURCE));

/**
 * settings 子树节点：volatile 挂在固定路径 `['settings']`，transform 承担
 * 写入期拒绝（设计 §5.1）。`transform(inner, callback, true)` 的第三参让
 * resolve 只取 `callback(result)`（preserve 语义）。
 *
 * 内层是 `z.union([z.object(字段表), z.any()])`：普通对象走 object 分支（缺席
 * 字段物化为默认值）；字符串、数组、数字、布尔等非对象输入经 object 分支失败后
 * 由 `any` 分支原样交给回调，装配得以成功、apply 自检才能把它判成 `corrupt`
 * 并降级（修复入口不死）。`null` 与缺席在进入 union 前由 `.default({})` 解析成
 * 默认值，等价于未设置、不视为损坏。
 */
const SETTINGS_NODE = z.transform(
  z.union([
    z.object({ ...BUDGET_FIELDS, ...LANG_FIELDS, ...FLAG_FIELDS, ...DISPLAY_FIELDS, ...ASK_FIELDS, ...PRESET_FIELDS, ...TOKEN_FIELDS, ...GOAL_FIELDS }),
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
 * 开关 + 展示开关 + 提问接管 + 预设功能绑定 + Token 优化 + 目标继续**八组之和**——总数
 * 与组数只在这里说一次，各组注释不再重复累加公式（重复公式一多，加组时总有几处忘改）。 */
const ASK_FIELD_KEYS = Object.keys(ASK_FIELDS);
export { ASK_FIELD_KEYS };

/** 预设功能绑定字段的键，按声明顺序（需求 9.4）。 */
const PRESET_FIELD_KEYS = Object.keys(PRESET_FIELDS);
export { PRESET_FIELD_KEYS };

/** Token 优化字段的键，按声明顺序（需求 3.6/5.4.2，设计 §5.4.2）。 */
const TOKEN_FIELD_KEYS = Object.keys(TOKEN_FIELDS);
export { TOKEN_FIELD_KEYS };

/** 目标继续字段的键，按声明顺序（需求 3.5/5.2，设计 §5.4.2）。 */
const GOAL_FIELD_KEYS = Object.keys(GOAL_FIELDS);
export { GOAL_FIELD_KEYS };

/** settings 子树的全部字段键（八组拼接，**按声明顺序**）。 */
const SETTING_FIELD_KEYS = [...BUDGET_FIELD_KEYS, ...LANG_FIELD_KEYS, ...FLAG_FIELD_KEYS, ...DISPLAY_FIELD_KEYS, ...ASK_FIELD_KEYS, ...PRESET_FIELD_KEYS, ...TOKEN_FIELD_KEYS, ...GOAL_FIELD_KEYS];
export { SETTING_FIELD_KEYS };

/**
 * 有**字段级**问号帮助的字段键（需求 5.6 字段表＋5.7.5 展开行），**按设置页呈现序**。
 *
 * 十五项 = 设置页可编辑字段中带独立 `help.<键>` 者。其余不设字段级帮助：「—」共用
 * 组说明的四个等待范围字段（`minYieldMs`／`maxYieldMs`／`minWaitMs`／`maxWaitMs`，
 * 说明由命令与等待组组级帮助 `help.commands` 承载）；Token 优化总开关与按预设选择
 * 对象（Token 块内的组级说明与原文预览承担）；目标继续开关（常驻授权提示行）。
 * `askUiSeat` 是退役的 schema 兼容键，不在设置页。实页探针与 `judgeHelpButtons` 以
 * 本清单为期望集合；two-planes T18h 用渲染出的问号按钮反向核对本清单（漂移即红）。
 */
const FIELD_HELP_KEYS = [
  'defaultYieldMs', 'defaultWaitMs', 'pollIntervalMs', 'maxResultChars', 'jobKind',
  'subagentProvider', 'uiLang', 'agentLang', 'silentFailureGuard', 'askTakeover',
  'workflowProgressLog', 'fullCommandEcho', 'askTimeoutMs', 'askExtendMs', 'boundPresets'
];
export { FIELD_HELP_KEYS };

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

/** 整份降级基线（已解析 settings 投影）；`undefined`＝当前不在降级态。 */
let degradedBaseline;

/**
 * `corrupt` 降级的原始值序列化（`CORRUPT_RAW` 子句）；`null`＝非 corrupt 或不可
 * 嵌入。与 `degradedBaseline` 同生同灭（武装/清除时一起清）。
 */
let degradedCorruptRaw;

/**
 * 原始值序列化（`CORRUPT_RAW` 子句嵌入用）：只接受**非纯对象**（字符串／数组／
 * 数字／布尔等 corrupt 形态）、可序列化且不超过 4096 字符的原值；超长、抛错或
 * 纯对象返回 `null`（不设子句，登记为已知限制）。
 * @param {unknown} raw - `settings` 原始值。
 * @returns {string|null} 可嵌入的 JSON 文本或 null。
 */
function serializeCorruptRaw(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) return null;
  try {
    const text = JSON.stringify(raw);
    if (typeof text !== 'string' || text.length > 4096) return null;
    return text;
  } catch {
    return null;
  }
}

/**
 * 降级态回调（设计 §5.1 回调三形＋降级基线）：与**降级基线**深度相等的输入
 * 原样放行——基线＝降级时刻自检失败的那份已解析 `settings` 值（布尔开关的
 * 非法候选原值也在内：any 透传字段经 `resolveSettingsReport` 原样进基线，
 * 等值重放才对得上）。回调只见解析值，无法区分 loader 对未变化持久值的
 * 再解析与用户原样重存同一值——放行不改变持久状态（该值已在盘上），行与
 * 设置卡片活着、修复入口不死；与基线不同的新值一律照常执行同一组判据
 * （全部字段与 settings 形状，非法即拒——降级期间**不会**放行新的非法值
 * 落盘）。基线以 JSON 字面量嵌入函数源码：自包含＋自续
 * 序列化（见 `makeSelfSustaining`），不引用闭包或模块状态——活 schema 节点
 * 的回调对象是基线的唯一载体（宿主行与工具行共用同一模块实例时全局一致，
 * 客户端复活副本携带同一基线是共享序列化链的既定后果）。
 *
 * `corruptRaw`（`settings` 整体非对象，含数组）另加一条原始值子句：同一原始值
 * 的再解析与重存原样放行（逐键基线全为 `undefined`，`sameAsBaseline` 对它恒不
 * 成立）；超长或不可序列化时不嵌子句，该形态在 `_commitVolatile` 处被拒并告警、
 * 行不死（已知限制）。
 * @param {object} baseline - 降级时刻自检失败的已解析 settings 值（全部设置键的普通值）。
 * @param {unknown} [corruptRaw] - `settings` 原始非对象值（obj 形态传 null）。
 * @returns {Function} 带自续 `toJSON` 的降级态回调。
 */
export function degradedSettingsCallback(baseline, corruptRaw) {
  const baselineSource = JSON.stringify(baseline ?? null);
  const keysSource = JSON.stringify(SETTING_FIELD_KEYS);
  const corruptSource = JSON.stringify(serializeCorruptRaw(corruptRaw));
  // Function 构造的源码模板是**一段 JS 源码**、不是面向模型的文案：基线等值
  // 放行段在前，写入判据组（`SETTINGS_CHECK_SOURCE`）与 armedSettingsCallback
  // 同源共用（config 测试用同一组非法值两形同值对账——判据与拒绝文案单侧
  // 漂移都会红）。sameAsBaseline 的逐键比较三档：数组按 JSON 深比较（既有
  // 形态，boundPresets）；普通对象按 JSON 深比较（tokenPresetChoices——对象
  // 字段的等值重放不能按引用比较，`_commitVolatile` 的新对象与盘上同值对象
  // 引用不同）；其余原语按 `===`。
  return makeSelfSustaining(() => Function('v', `"use strict";
const BASELINE = ${baselineSource};
const CORRUPT_RAW = ${corruptSource};
const KEYS = ${keysSource};
if (CORRUPT_RAW !== null) {
  try { if (JSON.stringify(v) === CORRUPT_RAW) return v; } catch (e) { void e; }
}
const sameAsBaseline = v !== null && typeof v === 'object'
  && Object.keys(v).length === KEYS.length
  && KEYS.every((key) => key in v && (() => {
    const a = v[key];
    const b = BASELINE[key];
    if (Array.isArray(a) || Array.isArray(b)) {
      return Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b);
    }
    if ((a !== null && typeof a === 'object') || (b !== null && typeof b === 'object')) {
      return (a !== null && typeof a === 'object') && (b !== null && typeof b === 'object')
        && JSON.stringify(a) === JSON.stringify(b);
    }
    return a === b;
  })());
if (sameAsBaseline) return v;
${SETTINGS_CHECK_SOURCE}`));
}

/**
 * 判一份 `internal/config` waterfall 候选是否本包的行（宿主行与工具行）。
 * waterfall 是全树级的：宿主自己的行（如 `subagent`／`subagent_fork`）与
 * 其他插件的行同样流经本监听——识别标记：带 `toolName` 的候选必须是本包
 * 五个工具名之一；不带 `toolName` 的候选（宿主行全量、volatile 部分补丁、
 * simplify 最小写回）必须整体落在 settings 子树字段键集内。非本包候选
 * 原样放行，不进自检（foreign 配置过本包 schema 只会制造假降级登记）。
 * @param {unknown} config - waterfall 载荷。
 * @param {{allowCorruptSettings?: boolean}} [options] - `allowCorruptSettings` 时
 *   `settings` 在场、非 `null` 且非普通对象（含数组）的候选按本包处理（随后判据
 *   源抛出 `corrupt` 条目→登记降级）；`settings: null` 与缺席按「未设置」排除。
 * @returns {boolean}
 */
export function isOwnConfigCandidate(config, options) {
  if (!config || typeof config !== 'object') return false;
  if (config.toolName !== undefined) return TOOL_NAMES.includes(config.toolName);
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
 * 本包插件模块名（`lib/index.js` 的 `name` 导出；cordis Fiber 的 `runtime.name`
 * 即装载器登记的该导出——本包的宿主行与工具行同值）。行归属甄别的模块身份
 * 锚（N-CFG-01）：内部键集会与别家行碰撞，模块名是更精确的归属证据。
 */
export const OWN_MODULE_NAME = 'dsh-async-tools';

/**
 * 判一次 `internal/config` waterfall 的 fiber 首参是否本包的行（N-CFG-01）。
 * waterfall 是全树级的，fiber 首参是正在 resolve 配置的那一行；cordis 装载
 * （`loadFiberWithPlugins`/`registry.plugin`）把行所载模块的 `name` 导出登记为
 * `fiber.runtime.name`。本包全部行（宿主行与工具行）装载同一模块实例，
 * `runtime.name` 恒为本包名——与候选形状无关，运行别家模块的行（即使其候选
 * 携带 `{settings: {...}}` 形状）一律不进本包自检。runtime 缺席（非装载路径
 * 的合成调用）按非本包处理（失效安全方向＝不自检，不产生假降级登记）。
 * @param {unknown} fiber - waterfall 首参（cordis Fiber）。
 * @returns {boolean}
 */
export function isOwnRowFiber(fiber) {
  return fiber?.runtime?.name === OWN_MODULE_NAME;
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
  degradedBaseline = undefined;
  degradedCorruptRaw = null;
  SETTINGS_NODE.callback = validationArmed ? armedSettingsCallback : tolerantSettingsCallback;
}

/**
 * 切到**降级态**回调（设计 §5.1 回调三形＋降级基线）：携带降级基线——与基线
 * 深度相等的输入放行，其余照常校验。基线以 JSON 字面量嵌进自续回调源码，
 * 活 schema 节点的回调对象是基线的唯一载体；`setConfigValidationArmed(true)`
 * （合法修复后）换回无基线的武装回调即清基线、重新武装。模块侧同时记下基线与
 * 原始值，供 `lib/settings.js` 的 `internal/config` 监听做等值跳过。
 * @param {object} baseline - 降级时刻自检失败的已解析 settings 值（全部设置键的普通值）。
 * @param {unknown} [corruptRaw] - `settings` 原始非对象值；纯对象或未设置传 null。
 * @returns {void}
 */
export function setConfigValidationDegraded(baseline, corruptRaw) {
  validationArmed = false;
  degradedBaseline = baseline;
  degradedCorruptRaw = serializeCorruptRaw(corruptRaw);
  SETTINGS_NODE.callback = degradedSettingsCallback(baseline, corruptRaw);
}

/**
 * 读当前降级基线（`lib/settings.js` 的监听等值跳过消费）。
 * @returns {{baseline: object|undefined, corruptRaw: string|null}}
 */
export function readDegradedBaseline() {
  return { baseline: degradedBaseline, corruptRaw: degradedCorruptRaw };
}

/**
 * 判一份已解析 settings 原始值是否等于当前降级输入（监听跳过分支的判据）：
 * `corrupt` 形态按序列化文本比较，其余按 §4.2 的逐键等值规则（数组/对象按 JSON
 * 深比较、原语 `===`）。基线缺席或形态不符返回 false。
 * @param {unknown} settingsRaw - `resolveSettingsReport(raw).settingsRaw`。
 * @returns {boolean}
 */
export function settingsAtDegradedBaseline(settingsRaw) {
  if (degradedCorruptRaw !== null && degradedCorruptRaw !== undefined) {
    try { return JSON.stringify(settingsRaw) === degradedCorruptRaw; } catch { return false; }
  }
  if (degradedBaseline === undefined || degradedBaseline === null) return false;
  if (settingsRaw === null || typeof settingsRaw !== 'object' || Array.isArray(settingsRaw)) return false;
  if (Object.keys(settingsRaw).length !== SETTING_FIELD_KEYS.length) return false;
  return SETTING_FIELD_KEYS.every((key) => {
    if (!(key in settingsRaw)) return false;
    const a = settingsRaw[key];
    const b = degradedBaseline[key];
    if (Array.isArray(a) || Array.isArray(b)) {
      return Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b);
    }
    if ((a !== null && typeof a === 'object') || (b !== null && typeof b === 'object')) {
      return (a !== null && typeof a === 'object') && (b !== null && typeof b === 'object')
        && JSON.stringify(a) === JSON.stringify(b);
    }
    return a === b;
  });
}

/**
 * 读当前武装状态（测试与探针消费；生产行为只由 resolve 结果体现）。
 * @returns {boolean} 武装为 `true`，容忍为 `false`。
 */
export function isConfigValidationArmed() {
  return validationArmed;
}

/**
 * 捕获共享校验状态的 config 侧（`validationArmed` 布尔＋`SETTINGS_NODE` 当前
 * `callback` 引用）——测试隔离三件套的组成件（TEST-CONFIG-ISOLATION-022；
 * callback 对象是降级基线的唯一载体，见 `degradedSettingsCallback`：只回
 * 布尔会丢基线）。测试装置消费；不改变生产行为。
 * @returns {{armed:boolean, callback:Function}} 可整份交回 restore 的快照。
 */
export function captureConfigValidationState() {
  return {
    armed: validationArmed,
    callback: SETTINGS_NODE.callback,
    degradedBaseline,
    degradedCorruptRaw
  };
}

/**
 * 原样恢复 `captureConfigValidationState` 的快照（布尔、callback 引用与模块侧
 * 基线/原始值均恢复）。
 * @param {{armed:boolean, callback:Function, degradedBaseline?:object,
 *   degradedCorruptRaw?:string|null}} captured - 捕获快照。
 * @returns {void}
 */
export function restoreConfigValidationState(captured) {
  validationArmed = captured?.armed === true;
  degradedBaseline = captured?.degradedBaseline;
  degradedCorruptRaw = typeof captured?.degradedCorruptRaw === 'string'
    ? captured.degradedCorruptRaw : null;
  if (typeof captured?.callback === 'function') {
    SETTINGS_NODE.callback = captured.callback;
  }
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
 * 正有限数的断言。**不再参与启动自检**（设置字段路径由 `settingsCheck` 独占），
 * 保留导出供探针与独立对照测试直测（数值键表以 `NUMERIC_SPECS` 为准）。
 * @param {unknown} value - 候选值。
 * @param {string} label - 字段名。
 * @returns {void}
 */
export function assertPositive(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${LOG_PREFIX} ${label} must be a positive finite number, got ${JSON.stringify(value)}`);
  }
}

/** 必须落在一个区间内的"默认值"字段：`[默认值键, 下限键, 上限键]`，三个都要查。 */
const DEFAULT_WITHIN_RANGE = [
  ['defaultYieldMs', 'minYieldMs', 'maxYieldMs'],
  ['defaultWaitMs', 'minWaitMs', 'maxWaitMs']
];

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
 * 校验配置的跨字段约束（**独立对照实现**，保留导出给探针与对账测试直测）。
 *
 * 运行期与回调判定已统一到 `SETTINGS_CHECK_SOURCE`（设置字段路径不再调用本函数，
 * 也不先于判据源抛错）；本函数作为判据源的独立对照，两者对同一组值同判由
 * config 测试锁定。
 *
 * @param {object} c - 已解析的普通值配置（Ref 已拆）。
 * @throws {Error} 约束不满足时抛出（英文文案：会进 stderr 通告与降级说明）。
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
 * （`schemastery/lib/index.mjs:265-273`），不拆的话判据会比 Ref 对象而不是值。
 * 设置字段路径**只消费判据源** `settingsCheck`（与武装/降级回调同一段源码），
 * 不再调用 `assertPositive`／`assertCrossFieldOrder`——否则越界数值会先抛旧文案，
 * 三侧同文案与 `issues` 明细都不成立。二者保留导出，仅供探针与独立对照测试。
 * 根级检查（允许集合、默认预设）不属设置字段路径，仍在本函数内完成。
 * @param {object} raw - cordis 传入的配置（`settings` 可能是子树 Ref；平铺
 *   输入等价于 settings 子树内容）。
 * @returns {object} 冻结后的生效配置（全普通值、平铺形状）。
 */
export function resolveConfig(raw) {
  const resolved = Config(normalizeConfigInput(materializeConfig(raw)));
  const settings = unwrapVolatile(resolved.settings);
  // settings 必须是普通对象：非对象（含数组）由判据源抛出 corrupt（消息与回调
  // 内副本逐字同源）；`null`/缺席已在 schema 默认处物化为 `{}`。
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
  // 设置字段路径的**唯一**判据：数值类型/整数性/上下界、枚举、jobKind 两档、
  // subagentProvider 类型、布尔、boundPresets、tokenPresetChoices 与 settings
  // 形状；拒绝消息与武装/降级回调逐字一致，`error.issues` 携带全部结构化条目。
  settingsCheck(c);
  // 判据源已保证类型合法：以下只做归一、trim 与防御性冻结（三处消费点仍写
  // `=== true`，布尔三值不外漏）。
  c.silentFailureGuard = c.silentFailureGuard === true;
  c.askTakeover = c.askTakeover === true;
  c.workflowProgressLog = c.workflowProgressLog === true;
  c.fullCommandEcho = c.fullCommandEcho === true;
  c.agentManageGoal = c.agentManageGoal === true;
  // subagentProvider：trim 后为空 → 回默认（与 jobKind 的"抛"有意不同，见字段注释）。
  const providerName = c.subagentProvider.trim();
  c.subagentProvider = providerName === '' ? DEFAULT_SUBAGENT_PROVIDER : providerName;
  // 预设绑定名单：防御性复制——`.default(数组)` 的引用语义未核（见 PRESET_FIELDS），
  // 复制后冻结，消费者不可经引用改写生效值、schema 默认常量不被共享改写。
  c.boundPresets = Object.freeze([...c.boundPresets]);
  // Token 优化（需求 3.6/5.4.2，设计 §5.4.2）：判据源已验 wire 形状 → 归一 →
  // 规范化（预设键与引用按稳定规范序；缺省子数组＝无选择、空预设项删除；未知
  // 但合法的 ID 与引用保留不迁移）→ 深冻结。显式 `{}` 是合法的用户覆盖，原样
  // 保留（与 unset 区分）。
  c.tokenOptimization = c.tokenOptimization === true;
  c.tokenPresetChoices = freezeTokenPresetChoices(canonicalTokenPresetChoices(c.tokenPresetChoices));
  return Object.freeze(c);
}

/**
 * 规范化 `tokenPresetChoices`（设计 §5.4.2 稳定规范序）：预设键按字典序；
 * `guidance` 按 `TOKEN_GUIDANCE_IDS` 的注入序（表外未知 ID 字典序随后，保留
 * 不丢）；`disabledPlugins` 按 `[path,module]`、`disabledTools` 按
 * `[path,module,tool]` 排序。缺省子数组＝无选择（空数组成员丢弃），没有任何
 * 成员的预设项删除（空预设项可删）；输入应已通过 wire 判据。
 * @param {object} value - 已通过判据的选择对象。
 * @returns {object} 规范序的普通对象。
 */
export function canonicalTokenPresetChoices(value) {
  const out = {};
  for (const presetId of Object.keys(value).sort()) {
    const entry = value[presetId];
    const next = {};
    const guidance = canonicalTokenGuidanceIds(entry.guidance ?? []);
    if (guidance.length > 0) next.guidance = guidance;
    const plugins = [...(entry.disabledPlugins ?? [])].sort((a, b) =>
      (JSON.stringify(a.path) + '\u0000' + a.module).localeCompare(JSON.stringify(b.path) + '\u0000' + b.module));
    if (plugins.length > 0) next.disabledPlugins = plugins;
    const tools = [...(entry.disabledTools ?? [])].sort((a, b) =>
      (JSON.stringify(a.path) + '\u0000' + a.module + '\u0000' + a.tool)
        .localeCompare(JSON.stringify(b.path) + '\u0000' + b.module + '\u0000' + b.tool));
    if (tools.length > 0) next.disabledTools = tools;
    if (Object.keys(next).length > 0) out[presetId] = next;
  }
  return out;
}

/**
 * 深冻结规范化的选择对象（消费者不可经引用改写生效快照）。
 * @param {object} value - `canonicalTokenPresetChoices` 的产物。
 * @returns {object} 逐层冻结的同一形状对象。
 */
function freezeTokenPresetChoices(value) {
  for (const presetId of Object.keys(value)) {
    const entry = value[presetId];
    if (entry.guidance !== undefined) Object.freeze(entry.guidance);
    if (entry.disabledPlugins !== undefined) entry.disabledPlugins.forEach(Object.freeze);
    if (entry.disabledTools !== undefined) entry.disabledTools.forEach(Object.freeze);
    Object.freeze(entry);
  }
  return Object.freeze(value);
}

/**
 * 解析 settings 子树并产出**结构化报告**（设计 §4.3 降级基线与 `issues` 通道）：
 * `{settingsRaw, value, issues}`。
 *
 * - `settingsRaw`：容忍态 `Config()` 解析后 `settings` 子树拆掉 Ref 的**原始值**
 *   ——对象时是补齐默认值的 settings 对象，`settings: "foo"` 时就是字符串
 *   `"foo"`，数组、数字同理；
 * - `value`：`settingsRaw` 为普通对象时的逐键扁平投影（降级基线）；非对象时
 *   全部键 `undefined` 的投影（只作基线载体，不作判据输入）；
 * - `issues`：先看 `settingsRaw`——非普通对象（含数组）恰一条
 *   `{key:null, kind:'corrupt', raw, rawReadable, message}`；普通对象时才把
 *   `value` 交给判据源并取 `error.issues`（与武装/降级回调同源同文案）。
 *
 * 不抛：schema 解析用容忍回调，判据结果由 `issues` 表达。`null`/缺席在 schema
 * 默认处物化为 `{}`（等价未设置、不视为损坏）。
 * @param {object} raw - cordis 传入的配置（`settings` 可能是子树 Ref）。
 * @returns {{settingsRaw: unknown, value: object, issues: object[]}}
 */
export function resolveSettingsReport(raw) {
  const savedCallback = SETTINGS_NODE.callback;
  SETTINGS_NODE.callback = tolerantSettingsCallback;
  try {
    const resolved = Config(normalizeConfigInput(materializeConfig(raw)));
    const settingsRaw = unwrapVolatile(resolved.settings);
    if (settingsRaw === null || typeof settingsRaw !== 'object' || Array.isArray(settingsRaw)) {
      const issues = settingsIssuesOf(settingsRaw);
      const value = {};
      for (const key of SETTING_FIELD_KEYS) value[key] = undefined;
      return { settingsRaw, value, issues };
    }
    const value = {};
    for (const key of SETTING_FIELD_KEYS) value[key] = settingsRaw[key];
    const issues = settingsIssuesOf(value);
    return { settingsRaw, value, issues };
  } finally {
    SETTINGS_NODE.callback = savedCallback;
  }
}

/**
 * 解析 settings 子树的已解析值（`resolveSettingsReport(raw).value` 的别名，
 * 设计 §4.3）：降级基线＝降级时刻自检失败的那份已解析 `settings` 值——schema
 * 解析有确定性（同一 raw 再解析给回调同一输入），基线比较因此落在已解析值上，
 * loader 的 simplify 最小形状写回不产生假差异。
 * @param {object} raw - cordis 传入的配置（`settings` 可能是子树 Ref）。
 * @returns {object} 全部设置键普通值的已解析 settings 投影。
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
