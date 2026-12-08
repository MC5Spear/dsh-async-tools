/**
 * 生效配置快照（设计 §5.1 生效数据流）。
 *
 * ## 机制：宿主行播报、工具行读快照（设计 §5.1）
 *
 * 设置表单改的是**宿主行 entry**（`async-tools-host`）的 volatile 字段；
 * 提交走 loader 的**就地提交**（fiber 不重启），并向**拥有该 fiber** 的上下文派发
 * `'loader/volatile-update'`（`cordis-plugin-loader/lib/index.js:526-553`，0.2.2-rc.1
 * 核验）。预设子树的工具行**收不到**这个事件——它只发给
 * 宿主行自己。于是取值链是：
 *
 *     宿主行 apply：第二参 liveConfig（= fiber.effectiveConfig，settings 子树是活 Ref）
 *       → materialize → resolveConfig → seedSnapshot() + 装配侧自检武装
 *     volatile 提交：loader `updateVolatile` 原地改 Ref → 派发事件
 *       → 重物化 → 再 seed + refresh-bus 广播 + 重新确认武装
 *     工具行 execute：readSnapshot() ?? 本行默认值
 *
 * **活配置的唯一入口是 apply 的第二参**：cordis 没有 `ctx.config` 访问途径
 * （`ctx.config` 抛 `cannot get property "config" without inject`）；0.2.2-rc.1 的
 * `Fiber._runner.execute` 先 `resolveConfig(this.config)` 再把结果作为第二参传给
 * apply（`cordis/lib/index.js:358-365`）——`fiber.config`/`fiber.rawConfig` 只是
 * 原始输入，活 Ref 在 `fiber.effectiveConfig` 里（`_commitVolatile` 同样从
 * `effectiveConfig` 取 refs，loader `:526-528`）。
 *
 * ## 为什么是"模块级"快照
 *
 * 宿主行与工具行是**两次装载**（宿主侧 / 预设子树），能共享的只有**同一次进程内的
 * 模块实例**（refresh-bus 同理，见 `lib/refresh-bus.js` 的模块头）。
 * 预设子树与宿主 include 是否解析到同一模块实例**静态不可证**（装载路径取决于宿主
 * 的解析布局），因此：
 * - 快照缺席（`undefined`）是**合法状态**：工具行退回本行默认值并在 stderr 说出口
 *   （静默早退是排查黑洞，见 `lib/index.js` 的接线说明）；
 * - "改设置 → 描述刷新"这条链**必须在验证实例端到端**（设计 §8 验证设计），不能只靠单测。
 *
 * ## 快照的可逆性（需求 §7.2 生命周期释放）
 *
 * seed 与事件监听都挂在**宿主行自己的 ctx** 上：宿主行卸载时 disposer 清空快照并
 * 撤销监听——插件效应完全跟随插件生命周期（需求 §7.2「按各自生命周期释放」），
 * 没有跨装载的残留。
 *
 * @module dsh-async-tools/lib/settings
 */
import { readFileSync, watch as fsWatch } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import {
  LOG_PREFIX, isConfigValidationArmed, isOwnConfigCandidate, isOwnRowFiber, resolveConfig,
  resolveSettingsReport, resolveSettingsValue, setConfigValidationArmed,
  setConfigValidationDegraded, settingsAtDegradedBaseline
} from './config.js';
import { emitLifecycleNotice } from './notice.js';
import { escapeLogValue } from './output.js';
import { t } from './text.js';

/**
 * 当前快照；`undefined` = 宿主行未播报（未装载或装载在另一个模块实例）。
 * 冻结对象：读方不得就地改，写方只整体替换。
 */
let snapshot;

/**
 * 当前降级详情；`undefined` = 生效配置自检通过、无降级。
 *
 * 需求 §5.1「运行中收到非法配置时保留上一合法值并告警」的**模型可见**侧：
 * stderr 告警（`lib/notice.js`）只到操作者，模型看不到；降级事实登记在这里，
 * `lib/descriptions.js` 构建描述时拼一段警示——模型每次调用工具都看得到
 * 「当前配置自检失败、工具按回退快照运行——启动失败为出厂默认值，运行中
 * 失败为上一合法值」，不再零线索。恢复（下次合法提交）时清空并再触发一次
 * 描述刷新，警示段随之消失（行为差异而非"存在但空"）。
 */
let degradedDetail;

/**
 * 降级模式（READOUT-01，设计 §4.1）：`'startup'`＝启动自检失败、当前快照为
 * 出厂默认值；`'runtime'`＝运行中拒绝非法更新、当前快照仍是上一合法值。
 * `undefined`＝无降级。与 `degradedDetail` 同生同灭：登记时写入，清空时一并
 * 清除。`readDegraded()` 的字符串契约不变（描述警示段只认有没有降级）。
 */
let degradedMode;

/**
 * 启动降级的结构化坏值明细（CFG-STARTUP-RECOVERY-022，设计 §4.5）：只在
 * `degradedMode === 'startup'` 时非空，与降级详情/模式同生同灭。运行中拒绝的
 * 坏值没有落盘，明细置空；启动降级期间同一持久值的再解析保持原明细。
 */
let degradedIssues = [];

/**
 * 启动降级的修复位置（apply 时从 `profileContext` 与 `process.argv` 求得；
 * 设计 §4.5/§5.8）。取不到的项缺席，不猜、不填别的 HOME。
 */
let degradedFixLocations;

/**
 * 宿主的 profile 补丁文件名：`@deepseek-ai/dsh-app-boot` 导出的常量
 * `PROFILE_PATCH_FILENAME`（rc.5 `lib/index.js:1332`）。修复位置只在降级回执里
 * 显示路径、不读写这两个文件；`profileContext.patchPath` 在场时取其文件名，
 * 缺席时才退回这个字面。
 */
const PROFILE_PATCH_FILENAME = 'cordis.patch.yml';

/**
 * 解析启动命令行里的 `--patch <path>`／`--patch=<path>`（宿主 CLI 的 commander
 * 选项，可重复；相对路径按 `cwd` 解析，无 `cwd` 的相对路径缺席）。`--patch` 后随
 * 另一选项（以 `-` 开头）或空值时不当作路径；`--` 之后是透传给应用的位置参数，
 * 不再扫描。`profileContext.overlays` 只带解析后的补丁内容、不带来源路径，
 * 路径只能从 `process.argv` 取——取不到的项缺席（不猜别的路径）。
 */
function parseCliPatchPaths(argv, cwd) {
  const out = [];
  if (!Array.isArray(argv)) return out;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') break;
    let value;
    if (arg === '--patch') {
      if (index + 1 >= argv.length) break;
      const next = argv[index + 1];
      // 后随另一选项：不是路径（宿主 CLI 对此报「--patch needs a path」）。不吞
      // 这个选项——它可能正是下一个 `--patch`，从它继续扫描。
      if (typeof next !== 'string' || next.startsWith('-')) continue;
      value = next;
      index += 1;
    } else if (typeof arg === 'string' && arg.startsWith('--patch=')) {
      value = arg.slice('--patch='.length);
    }
    if (typeof value !== 'string' || value === '') continue;
    if (isAbsolute(value)) out.push(value);
    else if (typeof cwd === 'string' && cwd !== '') out.push(resolve(cwd, value));
  }
  return out;
}

/**
 * 求启动降级的实际修复位置（设计 §4.5）：`profilePatch`＝`profileContext.patchPath`
 * （缺席时＝`dir` 拼补丁文件名）；`homePatch`＝`home` 拼同一文件名；`cliPatches`
 * ＝本次启动的 `--patch` 路径。取不到的项缺席。
 * @param {object} ctx - 宿主行上下文。
 * @returns {{profilePatch?: string, homePatch?: string, cliPatches?: string[]}}
 */
function computeFixLocations(ctx) {
  const out = {};
  try {
    const profileContext = typeof ctx?.get === 'function' ? ctx.get('profileContext') : undefined;
    if (profileContext === null || typeof profileContext !== 'object') return out;
    // 文件名优先取 `patchPath` 的 basename（宿主常量 `PROFILE_PATCH_FILENAME` 的
    // 实际取值）；`patchPath` 缺席时用该常量的字面，`homePatch` 不因此丢。
    const filename = typeof profileContext.patchPath === 'string' && basename(profileContext.patchPath) !== ''
      ? basename(profileContext.patchPath) : PROFILE_PATCH_FILENAME;
    if (typeof profileContext.patchPath === 'string' && profileContext.patchPath !== '') {
      out.profilePatch = profileContext.patchPath;
    } else if (typeof profileContext.dir === 'string' && profileContext.dir !== '') {
      out.profilePatch = join(profileContext.dir, filename);
    }
    if (typeof profileContext.home === 'string' && profileContext.home !== '') {
      out.homePatch = join(profileContext.home, filename);
    }
    const cwd = typeof profileContext.cwd === 'string' && profileContext.cwd !== ''
      ? profileContext.cwd : undefined;
    const cliPatches = parseCliPatchPaths(process.argv, cwd);
    if (cliPatches.length > 0) out.cliPatches = cliPatches;
  } catch { /* 取不到的项缺席（不猜别的 HOME/路径） */ }
  return out;
}

/**
 * 登记降级详情、模式与结构化明细（volatile 提交自检失败 / 首播自检失败 /
 * internal/config 自检失败三处调用）。
 * @param {string} detail - 自检失败的原文诊断（resolveConfig 抛错信息）。
 * @param {'startup'|'runtime'} [mode] - 降级发生的时机；缺席时保持既有模式
 *   （只有旧调用形态才省略——现有登记点都传）。
 * @param {object[]} [issues] - 结构化坏值明细；缺省＝空数组。启动降级期间
 *   （模式已是 `startup`）再登记空明细时保留原明细——持久值未变。
 * @returns {void}
 */
export function seedDegraded(detail, mode, issues) {
  const previousMode = degradedMode;
  degradedDetail = typeof detail === 'string' ? detail : String(detail);
  if (mode === 'startup' || mode === 'runtime') degradedMode = mode;
  const nextIssues = Array.isArray(issues) ? issues : [];
  const keepStartupIssues = degradedMode === 'startup' && previousMode === 'startup'
    && nextIssues.length === 0 && degradedIssues.length > 0;
  if (!keepStartupIssues) degradedIssues = nextIssues;
}

/**
 * 清空降级详情、模式、明细与修复位置（合法提交自愈 / 宿主行卸载时）。
 * @returns {void}
 */
export function clearDegraded() {
  degradedDetail = undefined;
  degradedMode = undefined;
  degradedIssues = [];
  degradedFixLocations = undefined;
}

/**
 * 读取降级详情（描述警示段消费）。
 * @returns {string|undefined} 降级原文或 `undefined`（无降级）。
 */
export function readDegraded() {
  return degradedDetail;
}

/**
 * 读取降级模式（设置卡运行时状态通道消费）。
 * @returns {'startup'|'runtime'|undefined} 启动降级／运行中拒绝／无降级。
 */
export function readDegradedMode() {
  return degradedMode;
}

/**
 * 读取启动降级的结构化坏值明细（`async-tools-settings/state` 消费）。
 * 非启动降级时恒为空数组。
 * @returns {object[]} `{key, kind, raw, rawReadable, peers?, message}` 条目。
 */
export function readDegradedIssues() {
  return degradedIssues;
}

/**
 * 读取启动降级的修复位置（`async-tools-settings/state` 消费）；非启动降级时
 * 缺席。
 * @returns {object|undefined} `{profilePatch?, homePatch?, cliPatches?}`。
 */
export function readFixLocations() {
  return degradedFixLocations;
}

/**
 * 宿主行播报一次生效配置（整体替换快照）。
 *
 * 值必须已经 `resolveConfig` 过（普通值、夹紧、跨字段自检都做完）。
 * @param {object} config - 冻结后的生效配置。
 * @returns {void}
 */
export function seedSnapshot(config) {
  snapshot = config;
  // 编辑提交生效判定：宿主提交生效即终止在途候选链（见「活配置读数」节）。
  reconcilePendingFlip(config?.agentManageGoal);
  // 十一轮补充②（701d27e2 终审）：快照**提交生效即同步播报**——每次合法提交生效各播
  // 一次（首播、volatile 提交、就地重载），不按摘要去重、不合并身份；消费方
  //（Token 装配侧）据此为每次提交生效的有效选择独立固定保存身份（同批 live
  // commit 下动态 import 的广播只带最后一份，提交生效队列不丢中间那份）。
  for (const listener of snapshotLandingListeners) {
    try { listener(config); } catch { /* 播报失败不阻断落快照 */ }
  }
}

const snapshotLandingListeners = new Set();

/**
 * 订阅快照提交生效（同步、每次提交生效各一次）。返回退订函数。
 * @param {(config: object) => void} listener - 提交生效监听（收生效配置）。
 * @returns {() => void} 退订。
 */
export function onSnapshotLanded(listener) {
  snapshotLandingListeners.add(listener);
  return () => { snapshotLandingListeners.delete(listener); };
}

/**
 * 读取快照。缺席时返回 `undefined`，由调用方决定回退（工具行退本行默认值）。
 * @returns {object|undefined} 生效配置或 `undefined`。
 */
export function readSnapshot() {
  return snapshot;
}

/**
 * 清空快照（宿主行卸载时由 disposer 调用；测试间复位也用它）。
 * @returns {void}
 */
export function clearSnapshot() {
  snapshot = undefined;
}

/**
 * 捕获共享快照件（`snapshot`＋降级两件＋活配置源与在途候选链）——测试隔离
 * （TEST-CONFIG-ISOLATION-022）。测试装置消费；不改变生产行为。活源与在途链
 * 是目标继续读数的输入（设计 3.7.2）：漏捕获会让上游套件遗留的活源把后续
 * 用例的授权读数固定在旧值上。
 * @returns {{snapshot:object|undefined, degradedDetail:string|undefined,
 *   degradedMode:'startup'|'runtime'|undefined, degradedIssues:object[],
 *   degradedFixLocations:object|undefined, liveConfigSource:object|undefined,
 *   liveConfigCtx:object|undefined, pendingFlipChain:boolean,
 *   pendingSwitchFlip:boolean|undefined, pendingFlipSince:number}} 可整份交回
 *   restore 的快照。
 */
export function captureSettingsSharedState() {
  return {
    snapshot,
    degradedDetail,
    degradedMode,
    degradedIssues,
    degradedFixLocations,
    liveConfigSource,
    liveConfigCtx,
    pendingFlipChain,
    pendingSwitchFlip,
    pendingFlipSince
  };
}

/**
 * 原样恢复 `captureSettingsSharedState` 的快照。
 * @param {{snapshot:object|undefined, degradedDetail:string|undefined,
 *   degradedMode:'startup'|'runtime'|undefined, degradedIssues:object[],
 *   degradedFixLocations:object|undefined, liveConfigSource:object|undefined,
 *   liveConfigCtx:object|undefined, pendingFlipChain:boolean,
 *   pendingSwitchFlip:boolean|undefined, pendingFlipSince:number}} captured - 捕获快照。
 * @returns {void}
 */
export function restoreSettingsSharedState(captured) {
  snapshot = captured?.snapshot;
  degradedDetail = typeof captured?.degradedDetail === 'string'
    ? captured.degradedDetail : undefined;
  degradedMode = captured?.degradedMode === 'startup' || captured?.degradedMode === 'runtime'
    ? captured.degradedMode : undefined;
  degradedIssues = Array.isArray(captured?.degradedIssues) ? captured.degradedIssues : [];
  degradedFixLocations = captured?.degradedFixLocations;
  liveConfigSource = captured?.liveConfigSource;
  liveConfigCtx = captured?.liveConfigCtx;
  pendingFlipChain = captured?.pendingFlipChain === true;
  pendingSwitchFlip = captured?.pendingSwitchFlip;
  pendingFlipSince = typeof captured?.pendingFlipSince === 'number' ? captured.pendingFlipSince : 0;
}

// ─── 目标继续的活配置读数（设计 4.4，M12／R4／R5）──────────────────────────
//
// 快照是**事件派发链上的缓存**：`loader/volatile-update` 在 loader 就地提交的
// 同一同步段内派发，但整条提交链在它之前还有原子写盘与 profile 和解（编辑先过
// `internal/config` 候选、再落盘、再 reconcile 到 loader）。写盘期间活 Ref 与
// 快照都还是旧值，跨进程宿主上这段窗口可达数秒。因此目标继续的授权读数分三层，
// 失效安全方向一律是「不授予新许可」：
//
// 1. **在途开关候选链**（`readPendingAgentManageGoal`）——候选 waterfall 是进程内
//    最早看到「用户已提交翻转」的信号；登记期间读数按不可确认处理；
// 2. **活配置现值**（`readLiveSettings`）——从宿主行 apply 第二参现物化，不经事件
//    派发链；提交生效后的值即使快照更新尚未追上也按现值为准；
// 3. **缓存快照**（活源缺席时）——快照缺席或降级登记在场＝不可确认。
// 链的终止：宿主提交生效（`seedSnapshot`）或 60 秒 TTL（提交被拒／回滚不产生提交
// 生效事件）。profile 文档哨兵覆盖「写盘到 reconcile」窗口；哨兵不可读时该窗口
// 未覆盖（交验事实登记），不冒充已覆盖。

/** 宿主行活配置源（`attachSnapshotSource` 登记的 apply 第二参＝`fiber.effectiveConfig`）。 */
let liveConfigSource;

/** 宿主行上下文：读取时经 `Symbol.for('cordis.entry')` 现取当前 fiber 的活配置。 */
let liveConfigCtx;

/** 在途开关候选链：已有与生效值不同的候选进入宿主提交链、尚未提交生效。 */
let pendingFlipChain = false;

/** 在途链的最新候选值；`undefined`＝无在途翻转。 */
let pendingSwitchFlip;

/** 在途链起点毫秒（TTL 用）。 */
let pendingFlipSince = 0;

/** 链防卡死上限：与 021 同值（60 秒覆盖最慢合法提交链）。 */
const PENDING_FLIP_TTL_MS = 60000;

/**
 * 提交生效即终止在途候选链（`seedSnapshot` 内部调用；首播与 volatile 提交共用）。
 * @param {unknown} effectiveSwitch - 新生效快照里的 `agentManageGoal`。
 * @returns {void}
 */
function reconcilePendingFlip(effectiveSwitch) {
  void effectiveSwitch;
  if (pendingFlipChain) {
    pendingFlipChain = false;
    pendingSwitchFlip = undefined;
    pendingFlipSince = 0;
  }
}

/**
 * 登记宿主行活配置源（`attachSnapshotSource` 内部调用；测试直挂）。
 * @param {object|undefined} liveConfig - apply 第二参；`undefined`＝清源。
 * @param {object} [ctx] - 宿主行 apply 上下文（读取时经 entry 现取当前 fiber）。
 * @returns {void}
 */
export function registerLiveConfigSource(liveConfig, ctx) {
  liveConfigSource = liveConfig;
  liveConfigCtx = ctx;
}

/** 读取时刻解析**当前**活配置容器：优先经 entry 现取活跃 fiber 的 config，否则回退
 * apply 时捕获的容器（测试直挂、宿主形态变化）。 */
function currentLiveConfig() {
  if (liveConfigCtx !== undefined) {
    try {
      const entry = liveConfigCtx[Symbol.for('cordis.entry')];
      const fiber = entry?.fiber;
      if (fiber !== undefined && fiber.state === 2 && fiber.config !== undefined) return fiber.config;
    } catch { /* 回退捕获容器 */ }
  }
  return liveConfigSource;
}

/** profile 文档哨兵状态（模块级：同进程内一次装载一份）。 */
let documentWatchState;

/**
 * 从 profile 文档文本里取本行 ns 条目的 `agentManageGoal`（块式 YAML 序列条目）。
 * @param {string} text - 文档全文。
 * @param {string} ns - 本行 entry id。
 * @returns {boolean|undefined} 观察值；`undefined`＝未观察到。
 */
function readFlagFromDocumentText(text, ns) {
  if (typeof text !== 'string') return undefined;
  const lines = text.split('\n');
  let inRow = false;
  for (const line of lines) {
    const rowStart = line.match(/^-\s+id:\s*(\S+)\s*$/);
    if (rowStart !== null) { inRow = rowStart[1] === ns; continue; }
    if (!inRow) continue;
    const flag = line.match(/^\s+agentManageGoal:\s*(true|false)\s*$/);
    if (flag !== null) return flag[1] === 'true';
  }
  return undefined;
}

/**
 * 启动 profile 文档哨兵：宿主把设置提交编排在宿主服务侧，文档写盘先于 reconcile
 * 且与本插件同机共享——fs.watch 毫秒级可见，是「用户已提交翻转」在本侧最早的
 * 可靠信号。只观察本行 ns 条目的 `agentManageGoal`；读到与上次不同的值即按与
 * `internal/config` 候选相同的链语义登记在途翻转。不可读或解析失败＝哨兵缺席，
 * 不影响装载，只把该窗口登记为未覆盖。
 * @param {object} ctx - 宿主行 ctx（取 configEditor.documentPath 与 entry id）。
 * @param {(flag: unknown, source: string) => void} noteFlip - 在途翻转登记。
 * @returns {() => void} 处置器（撤销 watch）。
 */
function startDocumentSentinel(ctx, noteFlip) {
  let docPath;
  let ns;
  try {
    docPath = ctx.get('configEditor')?.documentPath;
    const entry = ctx[Symbol.for('cordis.entry')];
    ns = entry?.options?.id;
  } catch { /* 哨兵缺席 */ }
  if (typeof docPath !== 'string' || typeof ns !== 'string') return () => {};
  const state = { last: undefined, timer: undefined, watcher: undefined, closed: false };
  const observe = () => {
    if (state.closed) return;
    try {
      const flag = readFlagFromDocumentText(readFileSync(docPath, 'utf8'), ns);
      if (flag !== undefined && flag !== state.last) {
        state.last = flag;
        noteFlip(flag, 'doc');
      }
    } catch { /* 读失败不登记 */ }
  };
  try {
    state.watcher = fsWatch(docPath, { persistent: false }, () => {
      if (state.closed) return;
      if (state.timer !== undefined) clearTimeout(state.timer);
      state.timer = setTimeout(observe, 50);
    });
    state.watcher.on('error', () => { /* 出错即静默缺席 */ });
    // 只有 watch 真正建立后才登记哨兵在场；watch 抛错＝哨兵缺席（测试接缝
    // documentSentinelActive 不把失败报成在场）。
    documentWatchState = state;
  } catch {
    documentWatchState = undefined;
  }
  return () => {
    state.closed = true;
    if (state.timer !== undefined) clearTimeout(state.timer);
    try { state.watcher?.close(); } catch { /* noop */ }
    if (documentWatchState === state) documentWatchState = undefined;
  };
}

/**
 * 写时刻同步直读宿主行活配置的当前生效值（每次重新物化，不经事件派发链）。
 * @returns {{ok: true, value: object}|{ok: false, reason: 'absent'|'illegal'}}
 *   `ok`＝活源在场且物化成功；`absent`＝活源未登记（读取方回退快照口径）；
 *   `illegal`＝活源在场但现值物化失败（当前值合法性不明）。
 */
export function readLiveSettings() {
  const liveConfig = currentLiveConfig();
  if (liveConfig === undefined) return { ok: false, reason: 'absent' };
  try {
    return { ok: true, value: snapshotFromConfig(liveConfig) };
  } catch {
    return { ok: false, reason: 'illegal' };
  }
}

/**
 * 读在途开关候选（目标继续的许可读数第一层）。
 * 超时未提交生效的链按无在途处理（见 PENDING_FLIP_TTL_MS）。
 * @returns {boolean|undefined} 候选值；`undefined`＝无在途翻转。
 */
export function readPendingAgentManageGoal() {
  if (pendingFlipChain && Date.now() - pendingFlipSince > PENDING_FLIP_TTL_MS) {
    pendingFlipChain = false;
    pendingSwitchFlip = undefined;
    pendingFlipSince = 0;
  }
  return pendingSwitchFlip;
}

/**
 * 测试接缝：把在途链起点回拨 `ageMs`（模拟时间流逝，不依赖真实等待）。
 * 无在途链时无操作；生产代码不消费。
 * @param {number} ageMs - 回拨毫秒数（非负有限数）。
 * @returns {void}
 */
export function agePendingAgentManageGoalForTests(ageMs) {
  if (!pendingFlipChain || typeof ageMs !== 'number' || !Number.isFinite(ageMs) || ageMs < 0) return;
  pendingFlipSince = Date.now() - ageMs;
}

/** 清在途开关候选（测试复位用；生产登记/撤销走候选 waterfall 与提交生效判定）。 */
export function clearPendingAgentManageGoal() {
  pendingFlipChain = false;
  pendingSwitchFlip = undefined;
  pendingFlipSince = 0;
}

/**
 * 文档哨兵是否已登记（测试接缝：未覆盖登记的依据；生产代码不消费）。
 * @returns {boolean} 哨兵状态在场为真。
 */
export function documentSentinelActive() {
  return documentWatchState !== undefined;
}


/**
 * 把一份活配置（apply 第二参 = `fiber.effectiveConfig`）物化并解析成生效快照（seed 的取值侧）。
 *
 * 独立导出是为了让"物化 → 解析"这条链可以被单测直接喂假 Ref（cosmokit
 * `createVolatile` 形状：冻结的 `{get}`，`cosmokit/lib/index.js:102-110`）。
 *
 * @param {object} liveConfig - 活配置对象（volatile 字段可能是 Ref，也可能是普通值
 *   ——测试与直挂路径两种形态都合法）。
 * @returns {object} 冻结后的生效配置。
 */
export function snapshotFromConfig(liveConfig) {
  return resolveConfig(liveConfig);
}

/** stderr 审计出口统一走 `lib/notice.js`（中文文案：操作者一侧，不进模型上下文，设计 §6.3）。 */

/**
 * 接上 volatile 提交监听并播报首份快照（宿主行 apply 的全部接线）。
 *
 * 故障姿态（设计 §5.1 生效数据流）：
 * - **装配侧自检决定回调形态（三形）**：自检成功即武装
 *   （`setConfigValidationArmed(true)`——schema 层的写入拒绝与运行中重载拦截
 *   就位）；自检失败即走降级（`setConfigValidationDegraded`，携带降级基线）。
 *   启动遇非法持久值时降级态保住行装配与设置卡片（describe 只收激活行，
 *   `dsh-settings/lib/index.js:413-419`），这是「修复入口不死」的交换；降级
 *   基线只放行与降级时刻自检失败值深度相等的提交（回调只见解析值，无法
 *   区分 loader 再解析与用户原样重存——放行不改变持久状态），与基线不同的
 *   非法写入照常拒绝，首次合法保存清基线并重新武装。
 * - **首播失败 = 降级运行，不 fail-fast**：跨字段违例能走到自检抛错的入口只剩
 *   降级基线（与基线等值的再解析／重存；与基线不同的非法值在 edit 落盘前被
 *   武装判据拒绝），此时若抛错让行不激活，设置卡片
 *   整个消失——用户失去唯一的应用内修复通道。所以首播失败的姿态是：
 *   **回退出厂默认值快照 + stderr 说明 + 行保持激活**（卡片继续显示原始
 *   非法值，用户改正保存即恢复，volatile-update 监听会自动接上）。
 * - **刷新失败 = 用户输入问题，保旧快照**：能走到自检抛错的包括字段级违例
 *   （类型、范围、整数性、枚举、名单、Token 形状）与跨字段违例。
 *   保住上一份合法快照、stderr 说明、工具继续按旧快照运行——绝不打掉宿主行，
 *   也绝不静默（"保存成功但行为没变且零线索"正是要防的缺陷形态，需求 §5.1）。
 * - **运行中非法重载保旧＋告警**：武装态下 loader 的就地提交在 resolve 处被
 *   transform 回调拒绝（refs 不变、`loader/volatile-update` 不派发——loader
 *   `_commitVolatile` 的 catch 分支，`cordis-plugin-loader/lib/index.js:532-538`），
 *   本函数的 volatile 监听收不到事件。「最近提交原始值自检失败」的降级明细
 *   改在 `internal/config` waterfall 上登记（loader 在 resolve 前必经该
 *   waterfall），下次合法提交自愈。
 *
 * @param {object} ctx - 宿主行上下文（只用于事件监听与日志）。
 * @param {object} liveConfig - apply 第二参（= `fiber.effectiveConfig`）：`settings`
 *   子树是活 Ref，loader 就地提交**原地**改写；每次重物化都从它现读。
 * @returns {{ seeded: boolean, degraded: boolean, dispose: () => void }} 接线结果与处置器（调用方挂到 `ctx.effect`）。
 */
export function attachSnapshotSource(ctx, liveConfig) {
  let degraded = false;
  /** 描述刷新转达（降级登记与清除两向共用；失败只影响描述，不影响状态）。 */
  const notifyDescriptionRefresh = () => {
    void import('./refresh-bus.js').then((bus) => {
      bus.notifySettingsChanged(ctx.logger);
    }).catch((e) => {
      ctx.logger?.warn?.(`${LOG_PREFIX} 降级警示的描述刷新失败：${e instanceof Error ? e.message : String(e)}`);
    });
  };
  /** 降级登记 + 描述刷新转达（失败方向也要刷：警示段要出现；自愈再刷一次消失）。 */
  const markDegraded = (detail, mode, issues) => {
    seedDegraded(detail, mode, issues);
    notifyDescriptionRefresh();
  };
  /**
   * 运行中降级的自愈（合法提交成功）：清登记、换回无基线武装回调并刷新描述。
   *
   * 等值合法写回与现值深度相等，loader `_commitVolatile` 不刷新 refs、不发
   * `loader/volatile-update`（rc.5 loader `:539-549`），所以原来的
   * volatile-update 成功路径收不到这次提交；internal/config 的自检成功分支是
   * 它唯一可见的「下次合法提交」。startup 降级不清：其回退快照是出厂默认，
   * 模式留给真正生效的合法提交路径（volatile-update）处理。
   */
  const clearRuntimeDegraded = () => {
    if (degradedMode !== 'runtime') return;
    // 调用点已确认武装态且候选通过完整自检：换回无基线武装回调，不让下一份
    // 与旧基线相等的非法值被放行。
    setConfigValidationArmed(true);
    clearDegraded();
    notifyDescriptionRefresh();
  };
  try {
    seedSnapshot(snapshotFromConfig(liveConfig));
    // 装配侧自检通过：武装（schema 层写入拒绝 + 重载拦截就位，设计 §5.1）。
    setConfigValidationArmed(true);
  } catch (error) {
    degraded = true;
    const detail = error instanceof Error ? error.message : String(error);
    // 降级态（携带降级基线，设计 §5.1 回调三形）：行必须活着、卡片必须在场
    // ——基线＝当次自检失败的已解析值（非对象 settings 时另带原始值子句），与
    // 它深度相等的输入放行（loader 再解析与用户原样重存在回调上不可区分），
    // 与基线不同的非法写入照常拒绝。
    const report = resolveSettingsReport(liveConfig);
    setConfigValidationDegraded(report.value, report.settingsRaw);
    // 修复位置在 apply 时从宿主 profileContext 与 process.argv 求得（设计 §4.5）：
    // 启动降级回执只带这些真实路径，不在页面另写指引句。
    degradedFixLocations = computeFixLocations(ctx);
    // 回退出厂默认而不是拒绝激活：行死了设置卡片就消失（describe 只收激活行），
    // 用户在应用内就没有修复通道了——卡片活着显示原始值，改完保存即恢复。
    seedSnapshot(resolveConfig({}));
    // 首播降级也登记：工具行此刻多半还没建描述，读点在构建时（无需此刻刷描述；
    // 若已有行，刷新转达只会重拼同一段警示，无害）。模式＝startup（快照是出厂值）。
    // 结构化明细随登记交给 `async-tools-settings/state`（设计 §4.5）。
    markDegraded(detail, 'startup', report.issues);
    // WAIT-F04（设计 §6.3）：detail 可能携带模型可控或宿主原错的多行文本——
    // logger.warn 插值一律经 escapeLogValue 单行化（jobs 注册拒绝出口同款），
    // 多行 detail 不拆成多条告警行。
    ctx.logger?.warn?.(`${LOG_PREFIX} 宿主行配置自检失败，忽略持久化设置、按出厂默认运行：${escapeLogValue(detail)}（设置页显示的是原始值，改正后保存即恢复）`);
    emitLifecycleNotice(`${LOG_PREFIX} 宿主行忽略持久化的非法设置，按出厂默认运行：${detail}`);
  }

  // 活配置读数源登记（设计 4.4，M12）：apply 第二参＝活 Ref 容器；连同行上下文
  // 一起登记，读取时经 entry 现取当前 fiber 的容器（普通重挂换容器、事件链滞后
  // 都不影响现值口径）。装配签名不变。
  registerLiveConfigSource(liveConfig, ctx);

  const off = ctx.on('loader/volatile-update', () => {
    let next;
    try {
      next = snapshotFromConfig(liveConfig);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // 首次失败写降级基线（当次已解析值）；已在降级中的刷新失败维持既有
      // 基线、不因刷新重写（设计 §5.1）。武装态下的刷新失败与回调判据同源、
      // 常规不可达（refs 能更新说明回调已放行）——此处按防御性口径处理
      // 复检与回调判据意外漂移的形态。
      if (!degraded) {
        setConfigValidationDegraded(resolveSettingsValue(liveConfig));
      }
      // 模型可见告警（需求 §5.1）：降级登记进模块存储，描述警示段随之拼出。
      // 运行中拒绝＝runtime；启动降级期间同一事件保持既有 startup（模式不改写），
      // 明细保留启动时的持久坏值（本次坏值未落盘，不替换明细）。
      markDegraded(detail, degradedMode ?? 'runtime', []);
      // WAIT-F04：同款单行化（volatile 刷新失败）。
      ctx.logger?.warn?.(`${LOG_PREFIX} volatile 提交后配置自检失败，保留旧快照：${escapeLogValue(detail)}`);
      emitLifecycleNotice(`${LOG_PREFIX} volatile 提交未生效（配置自检失败，保留旧值）：${detail}`);
      return;
    }
    degraded = false;
    // 每次合法 volatile 提交都重新确认武装（设计 §5.1；换回无基线的武装回调
    // 即清基线）；自愈：降级登记清空（警示段随本次刷新消失）。
    setConfigValidationArmed(true);
    clearDegraded();
    seedSnapshot(next);
    // 描述刷新经 refresh-bus 转达（工具行与宿主行不在同一 fiber）。
    // 动态 import 避免模块环：refresh-bus 不依赖本模块，但保持单向更稳。
    // `.catch` 必须有——这条 promise 只可能 reject（import 失败/广播抛错），
    // 快照已落，失败只影响描述刷新转达，不该因此能杀死实例。
    void import('./refresh-bus.js').then((bus) => {
      bus.notifySettingsChanged(ctx.logger);
    }).catch((e) => {
      ctx.logger?.warn?.(`${LOG_PREFIX} 设置变更广播失败：${e instanceof Error ? e.message : String(e)}`);
    });
  });

  // 运行中非法重载的降级登记（设计 §5.1）：loader 的就地提交在 resolve 前必经
  // `internal/config` waterfall——武装态提交会在其后被 resolve 拒绝（refs 不变、
  // volatile-update 不派发），「最近提交原始值自检失败」只能在这里看见。候选是
  // 物化之前的用户原文：`settings` 是 transform 节点，`simplify` 原样返回传入值
  //（设计 §9.3），形状可能是整份也可能是稀疏——本监听不依赖「最小形状」假设；
  // 缺键的候选经 resolve 补默认值后判据同样成立；本监听只登记、不改写候选（resolve 侧才是权威判据），始终放行
  // `next()`。降级态下与基线等值的提交会通过 resolve 并走到 volatile-update
  // 监听的 catch（保旧＋告警双登记，同一份降级事实）；与基线不同的非法提交
  // 仍在这里登记（edit 随后拒绝、文件不动），下次合法提交自愈。
  //
  // 唯一的例外是显式空允许集合（设计 §5.1，与原生同向）：本监听在 resolve 前的
  // **原料层**用本包词典文案先行拒绝。覆盖范围依据 cordis 源码
  // （`Fiber.resolveConfig` 经 `fiber.context.waterfall("internal/config", …)`，
  // rc.1 cordis/lib/index.js）：**每一次**配置 resolve——装载、重挂、volatile
  // 就地提交——都让原始候选（物化之前的用户原文）流经 internal/config
  // waterfall、再由内建尾链做 schema 解析。本包候选
  // （归属甄别先行，外来候选直接续链）带该键且为空数组 → 抛错中断本次
  // resolve（装载／重挂：fiber 置 inactive、行不激活；volatile 提交：
  // loader 捕获记 warn、refs 不动、不重装载）。抛错通道无语言上下文，
  // 线上形态取英文档（词典两语成对，见 text.js）。
  //
  // 第二层在 schema：`allowedAgentPresets` 声明为
  // `z.array(z.string().min(1)).min(1).default(void 0)`（lib/config.js，
  // 原生同形）——缺席键解析为 undefined（不物化），config-editor 落盘前的
  // resolve 与客户端草稿校验直接吃 schema，由这层拦截（两层判据同源：
  // 在场空数组＝非法）。
  //
  // 候选先过归属甄别（形状＋行归属，N-CFG-01）：waterfall 是全树级的，宿主自身
  // 与其他插件的行（真实实例上已见 `subagent`／`subagent_fork`，嵌套组合的
  // config-editor 行还携带 `{settings: {...}}` 形状的候选）同样流经——形状判据
  //（isOwnConfigCandidate）挡不住键集碰撞的行，须再判 fiber 首参的模块身份
  //（isOwnRowFiber：fiber.runtime.name＝本包名）。两判据都成立才自检；非本包
  // 行直接续链（假降级会污染模型可见的描述警示段）。
  //
  // rc.1 监听形态（dsh 0.2.2 适配）：`internal/config` waterfall 的监听器收到
  // `(fiber, next)`——候选对象不再作为首参直给（rc.5 形态），原始候选改在链
  // 尾 fallback 里（`Fiber.resolveConfig` 的闭包入参，装载／重挂／volatile 就
  // 地提交三路径同源）。监听器先 `next()` 取内层返回值（本监听器无改写意图，
  // 透传即续链），再对原料做甄别与自检；抛错沿 waterfall 向外传播，volatile
  // 提交被 loader 捕获记 warn（refs 不动）、装载／重挂 fiber 置 inactive——
  // 与 rc.5 相同的中断语义。
  // 在途开关候选链的登记口（`internal/config` 候选与 profile 文档哨兵共用，见
  // 「活配置读数」节与 startDocumentSentinel 的头注）：链语义——首个与生效快照
  // **不同**的观察开启链（编辑已进入宿主提交链、尚未提交生效）；链开启期间到达
  // 的后续观察只更新链上的最新值，**不与陈旧快照比较来提前撤销**（快速连续翻转
  // 的净回摆不重开授予窗）。链的唯一终止点是宿主提交生效（reconcilePendingFlip）
  // 或 TTL；无链时观察==生效值＝无净变化，不开启。
  const noteFlip = (flag, source) => {
    void source;
    if (typeof flag !== 'boolean') return;
    if (pendingFlipChain) {
      pendingSwitchFlip = flag;
    } else if (flag !== snapshot?.agentManageGoal) {
      pendingFlipChain = true;
      pendingFlipSince = Date.now();
      pendingSwitchFlip = flag;
    } else {
      pendingSwitchFlip = undefined;
    }
  };

  const offInternalConfig = ctx.on('internal/config', (fiber, next) => {
    const raw = next();
    if (isOwnRowFiber(fiber) && isOwnConfigCandidate(raw, { allowCorruptSettings: true })) {
      if (Object.prototype.hasOwnProperty.call(raw, 'allowedAgentPresets')
        && Array.isArray(raw.allowedAgentPresets)
        && raw.allowedAgentPresets.length === 0) {
        throw new Error(`${LOG_PREFIX} ${t('en', 'error.config.allowedPresetsEmpty')}`);
      }
      // 启动降级期间与降级基线等值（或同一 corrupt 原始值）的候选跳过自检与
      // 告警（设计 §4.4）：持久坏值让每次 `_commitVolatile` 都登记降级的话，
      // loader 与本包各打一条告警；没有差异时 `_commitVolatile` 本就不执行，
      // 这里不改变既有语义。与基线不同的候选照常自检并登记。
      if (degradedMode === 'startup') {
        try {
          const report = resolveSettingsReport(raw);
          if (settingsAtDegradedBaseline(report.settingsRaw)) return raw;
        } catch { /* 解析失败按既有自检登记，不跳过 */ }
      }
      let legalCandidate = false;
      let resolvedCandidate;
      try {
        resolvedCandidate = snapshotFromConfig(raw);
        legalCandidate = true;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        markDegraded(`recent commit failed self-check, keeping last legal values: ${detail}`,
          degradedMode ?? 'runtime', []);
        // WAIT-F04：同款单行化（internal/config 自检失败）。
        ctx.logger?.warn?.(`${LOG_PREFIX} 最近提交的原始值自检失败，保留上一合法值：${escapeLogValue(detail)}`);
        emitLifecycleNotice(`${LOG_PREFIX} 最近提交的设置未生效（自检失败，保留上一合法值）：${detail}`);
      }
      // 等值合法写回与现值深度相等：loader `_commitVolatile` 不刷新 refs、不发
      // `loader/volatile-update`（rc.5 loader `:539-549`），internal/config 的
      // 成功分支是这次合法提交的唯一出口。只在武装态清：降级回调对「与基线
      // 深度相等的非法重放」同样放行，那种成功不是修复（设计 §5.1 表），
      // 清掉会让后面的非法值借旧基线继续通过。只认宿主行候选（不带 `toolName`）
      // ——工具行同样装载本模块，其 resolve 不是设置提交，不能冒充合法修复
      //（021 的同一判据语义）。startup 也不清（回退快照是出厂默认，模式留给
      // 真正生效的合法提交路径）。
      if (legalCandidate && isConfigValidationArmed()
        && !Object.prototype.hasOwnProperty.call(raw, 'toolName')) clearRuntimeDegraded();
      // 在途开关候选链（取物化后的开关值）；自检失败的候选不登记——坏候选的
      // 翻转意图不单独留存，降级口径已把可见事实交给 degraded 登记。
      if (legalCandidate) noteFlip(resolvedCandidate.agentManageGoal, 'cand');
    }
    return raw;
  });

  // profile 文档哨兵（跨进程宿主上本侧最早的「已提交翻转」信号，早于 loader
  // 提交生效链；头注见 startDocumentSentinel）。不可读时不影响装载，只把该窗口
  // 登记为未覆盖。
  const offDocumentSentinel = startDocumentSentinel(ctx, noteFlip);

  return {
    seeded: true,
    get degraded() { return degraded; },
    dispose: () => {
      off();
      offInternalConfig();
      offDocumentSentinel();
      // 活源只在仍是本次登记时清（行重挂可能已由新一次 attach 顶替登记）。
      if (liveConfigSource === liveConfig) {
        liveConfigSource = undefined;
        liveConfigCtx = undefined;
      }
      clearPendingAgentManageGoal();
      clearSnapshot();
      clearDegraded();
    }
  };
}
