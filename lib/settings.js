/**
 * 生效配置快照（设计 §5.1 生效数据流）。
 *
 * ## 机制：宿主行播报、工具行读快照（设计 §5.1）
 *
 * 设置表单改的是**宿主行 entry**（`async-tools-host`）的 volatile 字段；
 * 提交走 loader 的**就地提交**（fiber 不重启），并向**拥有该 fiber** 的上下文派发
 * `'loader/volatile-update'`（`cordis-plugin-loader/lib/index.js:393-425`，类型声明
 * `lib/types/index.d.ts:24-29`）。预设子树的工具行**收不到**这个事件——它只发给
 * 宿主行自己。于是取值链是：
 *
 *     宿主行 apply：第二参 liveConfig（= fiber.config，settings 子树是活 Ref）
 *       → materialize → resolveConfig → seedSnapshot() + 装配侧自检武装
 *     volatile 提交：loader `updateVolatile` 原地改 Ref → 派发事件
 *       → 重物化 → 再 seed + refresh-bus 广播 + 重新确认武装
 *     工具行 execute：readSnapshot() ?? 本行默认值
 *
 * **活配置的唯一入口是 apply 的第二参**：cordis 没有 `ctx.config` 访问途径
 * （`ctx.config` 抛 `cannot get property "config" without inject`）；`Fiber.execute`
 * 把 `fiber.config` 作为第二参传给 apply（`cordis/lib/index.js:1068-1071`）。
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
import { isAbsolute, join, resolve as resolvePath } from 'node:path';
import {
  LOG_PREFIX, isOwnConfigCandidate, isOwnRowFiber, readSettingsCallback, resolveConfig,
  resolveSettingsReport, resolveSettingsValue,
  setConfigValidationArmed, setConfigValidationDegraded
} from './config.js';
import { emitLifecycleNotice } from './notice.js';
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
 * 降级模式：`startup`＝启动首播自检失败、按出厂默认运行；`runtime`＝运行中
 * 提交被拒、保留上一合法值；`undefined`＝无降级。与 `degradedDetail` 同生同灭，
 * 只读 RPC `async-tools-settings/state` 与客户端读数行消费（设计 §4.1）。
 */
let degradedMode;

/**
 * 启动降级的问题条目（设计 §4.5）：判据源对启动时那份 `settings` 原值的全部
 * 结构化条目（`{key, kind, raw, rawReadable, peers?, message}`，整体损坏为
 * `key: null` 的一条 `corrupt`）。只读 RPC `async-tools-settings/state` 带给页面，
 * 页面据此给字段标无效、显示原值与生效值。只在 `startup` 模式下有内容：
 * 运行中被拒的提交没有写入磁盘，没有可指认的持久坏值。
 */
let degradedIssues = [];

/**
 * 登记降级详情、模式与问题条目（volatile 提交自检失败 / 首播自检失败 /
 * `internal/config` 自检失败三处调用）。
 * @param {string} detail - 自检失败的原文诊断（判据源抛错信息）。
 * @param {'startup'|'runtime'} [mode] - 降级模式；启动首播传 `startup`，
 *   运行中的提交与 `internal/config` 自检传 `runtime`；已在降级中登记时由调用方
 *   沿用既有模式（启动降级期间与基线等值的重存不改成 `runtime`）。
 * @param {object[]} [issues] - 问题条目；**只在显式传入时替换**（启动首播）。
 *   不传时保留既有条目——启动降级期间的后续登记（与基线等值的重存走到的
 *   刷新失败）不能把条目清空。`mode === 'runtime'` 时置空。
 * @returns {void}
 */
export function seedDegraded(detail, mode, issues) {
  degradedDetail = typeof detail === 'string' ? detail : String(detail);
  if (mode === 'startup' || mode === 'runtime') degradedMode = mode;
  if (issues !== undefined) degradedIssues = Array.isArray(issues) ? issues : [];
  else if (mode === 'runtime') degradedIssues = [];
}

/**
 * 清空降级详情、模式与问题条目（合法提交自愈 / 宿主行卸载时）。
 * @returns {void}
 */
export function clearDegraded() {
  degradedDetail = undefined;
  degradedMode = undefined;
  degradedIssues = [];
}

/**
 * 读取降级详情（描述警示段消费）。
 * @returns {string|undefined} 降级原文或 `undefined`（无降级）。
 */
export function readDegraded() {
  return degradedDetail;
}

/**
 * 读取降级模式（只读 RPC `async-tools-settings/state` 消费）。
 * @returns {'startup'|'runtime'|undefined} 降级模式或 `undefined`（无降级）。
 */
export function readDegradedMode() {
  return degradedMode;
}

/**
 * 读取降级问题条目（只读 RPC `async-tools-settings/state` 消费）。返回同一份数组，
 * 调用方只读；`startup` 以外的模式下为空数组。
 * @returns {object[]} 问题条目，按判据源的收集顺序。
 */
export function readDegradedIssues() {
  return degradedIssues;
}

/** 宿主 home 目录下补丁文件的名字（`dsh-app-boot/lib/index.js:509` 的常量
 * `PROFILE_PATCH_FILENAME` 同值）。插件不能 import 该宿主模块，本包内联同名字符串；
 * 宿主改名时这里的路径会与实际不符，属已知限制。 */
const PROFILE_PATCH_FILENAME = 'cordis.patch.yml';

/**
 * 从命令行参数里取 `--patch <path>`／`--patch=<path>` 的路径（保持出现顺序）。
 * 绝对路径原样收；相对路径按 `cwd` 解析成绝对路径，没有 `cwd` 时不收。
 * @param {string[]} argv - 进程参数（`process.argv`）。
 * @param {string|undefined} cwd - 解析相对路径的基准目录。
 * @returns {string[]} 补丁文件的绝对路径。
 */
function parseCliPatchPaths(argv, cwd) {
  const out = [];
  const list = Array.isArray(argv) ? argv : [];
  const push = (value) => {
    if (typeof value !== 'string' || value === '') return;
    if (isAbsolute(value)) out.push(value);
    else if (typeof cwd === 'string' && cwd !== '') out.push(resolvePath(cwd, value));
  };
  for (let index = 0; index < list.length; index += 1) {
    const arg = list[index];
    if (arg === '--patch') push(list[index + 1]);
    else if (typeof arg === 'string' && arg.startsWith('--patch=')) push(arg.slice('--patch='.length));
  }
  return out;
}

/**
 * 设置可能在哪些文件里被改坏——保存被宿主拒绝时页面要把位置告诉用户。
 * 三项都取不到时对应键缺席，不编造路径：
 * - `profilePatch`：宿主 `profileContext.patchPath`；
 * - `homePatch`：`<profileContext.home>/cordis.patch.yml`；
 * - `cliPatches`：命令行 `--patch` 的各文件，按 `profileContext.cwd` 解析。
 * `ctx.get('profileContext')` 在裸 `Context` 里返回 `undefined`、在测试替身里可能
 * 抛错——两种都按整项缺席处理。
 * @param {object} ctx - 宿主行上下文。
 * @returns {{ profilePatch?: string, homePatch?: string, cliPatches?: string[] }|undefined} 修复位置；
 *   一项都取不到时为 `undefined`。
 */
export function readFixLocations(ctx) {
  const out = {};
  try {
    const profileContext = ctx !== null && typeof ctx?.get === 'function' ? ctx.get('profileContext') : undefined;
    if (profileContext !== null && typeof profileContext === 'object') {
      if (typeof profileContext.patchPath === 'string' && profileContext.patchPath !== '') {
        out.profilePatch = profileContext.patchPath;
      }
      if (typeof profileContext.home === 'string' && profileContext.home !== '') {
        out.homePatch = join(profileContext.home, PROFILE_PATCH_FILENAME);
      }
      const cliPatches = parseCliPatchPaths(process.argv, profileContext.cwd);
      if (cliPatches.length > 0) out.cliPatches = cliPatches;
    }
  } catch {
    // 取不到 profileContext：整项缺席。
  }
  return Object.keys(out).length > 0 ? out : undefined;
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
  // 编辑提交生效判定：宿主提交生效即终止在途候选链（见「写时刻权威读数」节）。
  reconcilePendingFlip(config?.agentManageGoal);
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

// ─── 写时刻权威读数：活配置直读＋在途开关候选 ──────────────────────────────
//
// 快照只是**事件派发链上的缓存**：`loader/volatile-update` 在 loader 就地提交的
// 同一同步段内派发（`cordis-plugin-loader/lib/index.js:412-422`——Ref 原地
// 改写与事件派发之间无空隙），但整条提交链在它**之前**还有原子写盘与 profile
// 和解（`dsh-config-editor/lib/index.js` 的 `edit`：:82 候选先过
// `internal/config` waterfall → :123 `writeFileAtomic` → :125 才 reconcile 到
// loader）。写盘期间的整段时间里，活 Ref 与快照**都还是旧值**——真实宿主上
// 提交到生效可超 9 秒，期间在途旧调用会按旧真值放行写入。写时刻的权威读数
// 因此分两层：
//
// 1. **活配置直读**（`readLiveSettings`）：从宿主行 apply 第二参现物化，不经
//    事件派发链——宿主已提交生效的值即使快照更新尚未追上也按现值为准；
// 2. **在途开关候选链**（`readPendingAgentManageGoal`）：候选 waterfall 是进程内
//    **最早**能看到「用户已提交翻转」的信号（写盘之前）。登记期间授权事实按
//    不可确认处理（`lib/goal.js` 消费），失效安全方向＝零写入。链从首个与
//    生效值不同的候选开启，到宿主提交生效（`seedSnapshot`）终止；期间后续候选
//    只更新链上值、不按陈旧快照提前撤销（快速连续翻转的净回摆不重开写入
//    窗）。链超时未提交生效按无在途处理（提交失败回滚的解卡出口）。

/**
 * 宿主行活配置源（`attachSnapshotSource` 登记的 apply 第二参＝`fiber.config`）。
 * `undefined`＝宿主行未装载（或与读取方不在同一模块实例）。
 */
let liveConfigSource;

/**
 * 宿主行行上下文（apply 的第一参）：用于读取时经 `Symbol.for('cordis.entry')`
 * **现取当前 fiber 的 config**。为什么不能只持有 apply 第二参：普通字段变化会让
 * loader 走普通重挂（remount）——fiber 连同 `fiber.config` 容器一起换新，apply
 * 时捕获的旧容器从此读不到新值；而 `loader/volatile-update` 事件链在宿主负载
 * 高时可观察滞后数秒（真实宿主上可观察到：RPC 已提交、describe
 * 已见新值，事件 8–16 秒后才到）。经 entry 现取 `entry.fiber.config`（state 2
 * 的活 fiber）与宿主 `dsh-settings` describe 读的是同一对象，读取时刻即最新。
 */
let liveConfigCtx;

/** 在途开关候选链状态。`pendingFlipChain`＝有分歧候选已进入宿主提交链且尚未提交生效。 */
let pendingFlipChain = false;

/** 在途链的最新候选值；`undefined`＝无在途翻转。 */
let pendingSwitchFlip;

/** 在途链起点毫秒（防卡死 TTL 用）。 */
let pendingFlipSince = 0;

/**
 * 链防卡死上限：编辑从候选（写盘前的 `internal/config` waterfall）到提交生效
 * （loader volatile 提交 → `seedSnapshot`）在真实宿主上可观察超 9 秒；60 秒
 * 覆盖最慢合法链。超时未提交生效（提交失败且回滚路径
 * 不产生提交生效事件）按无在途处理——活值/快照口径接管，避免授权永久卡在
 * 不可确认档。TTL 是解卡出口，不是正确性路径。
 */
const PENDING_FLIP_TTL_MS = 60000;

/**
 * 编辑提交生效判定：宿主行提交生效（volatile 提交／首播）即终止在途候选链——此后
 * 活值现读是权威口径，链上曾登记的中间候选（含快速连续翻转中被跳过的
 * 中间值，如 off→on 净空转）不再构成「不可确认」。
 * `seedSnapshot` 内部调用（volatile 监听与首播共用同一个提交生效判定入口）。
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
 * @param {object|undefined} liveConfig - apply 第二参（`fiber.config`）；`undefined`＝清源。
 * @param {object} [ctx] - 宿主行 apply 上下文（读取时经 entry 现取当前 fiber）。
 * @returns {void}
 */
export function registerLiveConfigSource(liveConfig, ctx) {
  liveConfigSource = liveConfig;
  liveConfigCtx = ctx;
}

/**
 * 读取时刻解析**当前**活配置容器：优先经 `Symbol.for('cordis.entry')` 从行
 * 上下文现取 `entry.fiber.config`（loader 的 Entry 键，`cordis-plugin-loader/
 * lib/index.js:312`；fiber 活跃＝state 2）。entry 缺席（测试直挂、宿主形态
 * 变化）回退 apply 时捕获的容器。
 * @returns {object|undefined} 当前活配置容器。
 */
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

/**
 * profile 文档哨兵（双进程宿主上最早的可靠信号）。
 *
 * 宿主把 /api 设置提交编排在**宿主服务侧**：edit 先 `writeFileAtomic` 落盘
 * profile 文档、再 reconcile 到 loader（`dsh-config-editor/lib/index.js:69-131`）。
 * 双进程宿主上 loader 与本插件在另一侧，reconcile 的提交生效链
 * （internal/config 候选 → volatile 提交 → 事件）真机可滞后 8–23 秒（
 * 观察到的一例：RPC 0.4 秒回执、写入受理时刻进程内 describe 仍旧值、
 * 23 秒后才提交生效）。**文档写盘先于 reconcile 且与插件同机共享**——fs.watch
 * 毫秒级可见，是「用户已提交翻转」在本侧最早的可靠信号。
 *
 * 哨兵只观察**本行 ns 条目**的 `agentManageGoal` 值变化（其它 ns 的行、本行
 * 其它字段的变化不触动）；观察到与上次不同的值时按与 internal/config 候选
 * 相同的链语义登记在途翻转（开链／更新链上值），提交生效（`seedSnapshot`）照常
 * 终止链。文件不可读或解析失败＝哨兵缺席，各层口径不受影响。
 */
let documentWatchState = undefined;

/**
 * 从 profile 文档文本里取本行 ns 条目的 `agentManageGoal`。
 * 容错解析：YAML 序列条目 `- id: <ns>` 块内的 `agentManageGoal: true|false`
 * 行（块式排版；条目内更深层的同名键不会出现在 settings 平铺层之外）。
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
 * 启动文档哨兵（`attachSnapshotSource` 内部调用）。
 * @param {object} ctx - 宿主行 ctx（取 configEditor.documentPath 与 entry id）。
 * @param {function(boolean): void} noteFlip - 在途翻转登记（与候选 waterfall 同语义）。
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
  documentWatchState = state;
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
  } catch { /* watch 不可用＝哨兵缺席 */ }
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
 *   `ok`＝活源在场且物化成功；`absent`＝活源未登记（读取方回退缓存快照口径）；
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
 * 读在途开关候选（`lib/goal.js` 的写前末读与写窗口置检消费）。
 * 超时未提交生效的链按无在途处理（见 `PENDING_FLIP_TTL_MS`）。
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

/** 清在途开关候选（测试复位用；生产的登记/撤销走候选 waterfall 与提交生效判定）。 */
export function clearPendingAgentManageGoal() {
  pendingFlipChain = false;
  pendingSwitchFlip = undefined;
  pendingFlipSince = 0;
}

/**
 * 把一份活配置（apply 第二参 = `fiber.config`）物化并解析成生效快照（seed 的取值侧）。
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
 * - **首播失败 = 降级运行，不 fail-fast**：字段 schema 不拦坏值（`z.any()` 透传），
 *   启动时任何非法持久值——越界、类型、枚举外、跨字段违例、`settings` 整体不是
 *   对象——都在这里走到自检抛错。此时若让抛错传出去，行不激活、设置卡片
 *   整个消失——用户失去唯一的应用内修复通道。所以首播失败的姿态是：
 *   **回退出厂默认值快照 + stderr 说明 + 行保持激活**，并把判据源的问题条目登记
 *   进降级状态（页面据此标出坏字段、显示原值与生效值）；用户改正保存即恢复，
 *   volatile-update 监听会自动接上。
 * - **刷新失败 = 保旧快照**：能走到自检抛错的是启动降级期间与基线等值的再解析，
 *   以及回调判据与运行侧判据意外漂移的防御形态。保住上一份合法快照、stderr
 *   说明、工具继续按旧快照运行——绝不打掉宿主行，也绝不静默（"保存成功但行为
 *   没变且零线索"正是要防的缺陷形态，需求 §5.1）。
 * - **运行中非法重载保旧＋告警**：武装态下 loader 的就地提交在 resolve 处被
 *   transform 回调拒绝（refs 不变、`loader/volatile-update` 不派发——loader
 *   `_commitVolatile` 的 catch 分支，`cordis-plugin-loader/lib/index.js:395-427`），
 *   本函数的 volatile 监听收不到事件。「最近提交原始值自检失败」的降级明细
 *   改在 `internal/config` waterfall 上登记（loader 在 resolve 前必经该
 *   waterfall），下次合法提交自愈。
 *
 * @param {object} ctx - 宿主行上下文（只用于事件监听与日志）。
 * @param {object} liveConfig - apply 第二参（= `fiber.config`）：`settings`
 *   子树是活 Ref，loader 就地提交**原地**改写；每次重物化都从它现读。
 * @returns {{ seeded: boolean, degraded: boolean, dispose: () => void }} 接线结果与处置器（调用方挂到 `ctx.effect`）。
 */
export function attachSnapshotSource(ctx, liveConfig) {
  let degraded = false;
  /** 降级登记 + 描述刷新转达（失败方向也要刷：警示段要出现；自愈再刷一次消失）。
   * `issues` 只在首播降级时传入（见 `seedDegraded`）。 */
  const markDegraded = (detail, mode, issues) => {
    seedDegraded(detail, mode, issues);
    void import('./refresh-bus.js').then((bus) => {
      bus.notifySettingsChanged(ctx.logger);
    }).catch((e) => {
      ctx.logger?.warn?.(`${LOG_PREFIX} 降级警示的描述刷新失败：${e instanceof Error ? e.message : String(e)}`);
    });
  };
  /** 运行中降级自愈：清登记并转达描述刷新（与 markDegraded 的刷新对称）。 */
  const markRecovered = () => {
    clearDegraded();
    void import('./refresh-bus.js').then((bus) => {
      bus.notifySettingsChanged(ctx.logger);
    }).catch((e) => {
      ctx.logger?.warn?.(`${LOG_PREFIX} 降级解除的描述刷新失败：${e instanceof Error ? e.message : String(e)}`);
    });
  };
  try {
    seedSnapshot(snapshotFromConfig(liveConfig));
    // 装配侧自检通过：武装（schema 层写入拒绝 + 重载拦截就位，设计 §5.1）。
    setConfigValidationArmed(true);
  } catch (error) {
    degraded = true;
    const detail = error instanceof Error ? error.message : String(error);
    // 降级态（携带降级基线与整体损坏原值，设计 §5.1 回调三形）：行必须活着、
    // 卡片必须在场——基线＝当次自检失败的已解析值，与它深度相等的输入放行
    // （loader 再解析与用户原样重存在回调上不可区分），与基线不同的非法写入
    // 照常拒绝。`settings` 整体不是对象时基线各键都是 undefined，另把原值交给
    // 回调放行等值输入。报告在此重新解析一次（不抛）：问题条目给页面登记。
    const report = resolveSettingsReport(liveConfig);
    const corruptRaw = report.issues.some((issue) => issue !== null && typeof issue === 'object' && issue.key === null)
      ? report.settingsRaw : undefined;
    setConfigValidationDegraded(report.value, corruptRaw);
    // 回退出厂默认而不是拒绝激活：行死了设置卡片就消失（describe 只收激活行），
    // 用户在应用内就没有修复通道了——卡片活着显示原始值，改完保存即恢复。
    seedSnapshot(resolveConfig({}));
    // 首播降级也登记（带问题条目）：工具行此刻多半还没建描述，读点在构建时
    // （无需此刻刷描述；若已有行，刷新转达只会重拼同一段警示，无害）。
    markDegraded(detail, 'startup', report.issues);
    ctx.logger?.warn?.(`${LOG_PREFIX} 宿主行配置自检失败，忽略持久化设置、按出厂默认运行：${detail}（设置页显示的是原始值，改正后保存即恢复）`);
    emitLifecycleNotice(`${LOG_PREFIX} 宿主行忽略持久化的非法设置，按出厂默认运行：${detail}`);
  }

  // 写时刻权威读数的活源登记（见「写时刻权威读数」节）：apply 第二参＝
  // fiber.config，settings 子树是 loader 就地提交原地改写的活 Ref；连同
  // 行上下文一起登记——读取时经 entry 现取当前 fiber 的容器（普通重挂换
  // 容器、事件链滞后都不影响现值口径）。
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
      // 已在启动降级中时沿用 startup——与基线等值的原样重存放行但仍走这里，
      // 运行值仍是出厂默认，不能改标成「运行中拒绝、保留上次合法值」。
      markDegraded(detail, degradedMode ?? 'runtime');
      ctx.logger?.warn?.(`${LOG_PREFIX} volatile 提交后配置自检失败，保留旧快照：${detail}`);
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
  // volatile-update 不派发），「最近提交原始值自检失败」只能在这里看见。部分
  // 形状 raw（simplify 写回剥除了与默认值相等的键）经 resolve 补默认值后判据
  // 同样成立；本监听只登记、不改写候选（resolve 侧才是权威判据），始终放行
  // `next()`。降级态下与基线等值的提交会通过 resolve 并走到 volatile-update
  // 监听的 catch（保旧＋告警双登记，同一份降级事实）；与基线不同的非法提交
  // 仍在这里登记（edit 随后拒绝、文件不动），下次合法提交自愈。
  //
  // 唯一的例外是显式空允许集合（设计 §5.1，与原生同向）：本监听在 resolve 前的
  // **原料层**用本包词典文案先行拒绝。覆盖范围依据 cordis 源码
  // （`Fiber._resolveConfig`，cordis/lib/index.js:1346）：**每一次**配置
  // resolve——装载、重挂、volatile 就地提交——都先让原始候选（物化之前的
  // 用户原文）流经 internal/config waterfall、再走 schema 解析。本包候选
  // （归属甄别见下方双判据段，外来行不进自检）带该键且为空数组 → 抛错中断本次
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
  // 候选归属甄别是**双判据**（N-CFG-01）：候选形状（`isOwnConfigCandidate`——见
  // `lib/config.js`）＋行归属（`isOwnRowFiber(this)`）。waterfall 是全树级的，
  // 宿主自身与其他插件的行（真实实例上已见 `subagent`／`subagent_fork`）同样
  // 流经——外来行恰为 `{settings:{…}}` 形状且键名撞车时，只按候选键集判断会把
  // 它误登记为本包降级（假降级污染模型可见的描述警示段）。cordis `dispatch`
  // 把 waterfall 首参 this（正在 resolve 的行 Fiber）绑定到监听器上，因此必须
  // 以**非箭头函数**注册、从 `this` 读行归属；`this.runtime` 缺席（根 fiber 为
  // null、非装载路径的合成调用）按非本包处理——不自检，失效安全方向＝零写入
  // （身份字段保护独立于本层，不受影响）。两判据同时成立才进自检。
  // 在途开关候选链的登记口（internal/config 候选与 profile 文档哨兵共用，
  // 见「写时刻权威读数」节与 startDocumentSentinel 的头注）：链语义——首个
  // 与生效快照**不同**的观察开启链（编辑已进入宿主提交链、尚未提交生效）；链
  // 开启期间到达的后续观察（快速连续翻转，如 off→on）只更新链上的最新值，
  // **不与陈旧快照比较来提前撤销**——快照落后于提交链时（loader 提交生效慢于
  // 编辑，双进程宿主真机滞后 8–23 秒），恰好等于现值的观察也可能是「中间
  // 翻转被跳过后的净回摆」，此时撤销会让关闭前组稿的旧调用按陈旧 enabled
  // 放行。链的唯一终止点是宿主提交生效（reconcilePendingFlip）；
  // 无链时观察==生效值＝无净变化，不开启。
  const noteFlip = (flag, source) => {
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

  const offInternalConfig = ctx.on('internal/config', function ownRowConfigGuard(config, next) {
    if (isOwnRowFiber(this) && isOwnConfigCandidate(config, { allowCorruptSettings: true })) {
      if (Object.prototype.hasOwnProperty.call(config, 'allowedAgentPresets')
        && Array.isArray(config.allowedAgentPresets)
        && config.allowedAgentPresets.length === 0) {
        throw new Error(`${LOG_PREFIX} ${t('en', 'error.config.allowedPresetsEmpty')}`);
      }
      // 启动降级期的等值跳过（设计 §4.7）：loader 对未变化持久值的再解析与用户
      // 原样重存同一坏值，候选经当前活回调（降级态：与基线或整体损坏原值相等
      // 即放行）会通过——它等价于宿主 resolve 会放行，本监听不必再走
      // `snapshotFromConfig` 的运行侧判据（那会把等值重存误记成一次失败）。
      // 谓词只调用、不切换回调形态；回调拒绝的候选照走下方既有路径。
      if (degradedMode === 'startup') {
        const report = resolveSettingsReport(config);
        const callback = readSettingsCallback();
        let admitted = false;
        if (typeof callback === 'function') {
          try {
            callback(report.settingsRaw);
            admitted = true;
          } catch {
            admitted = false;
          }
        }
        if (admitted) {
          noteFlip(report.value.agentManageGoal, 'cand');
          return typeof next === 'function' ? next() : undefined;
        }
      }
      let resolved = null;
      try {
        resolved = snapshotFromConfig(config);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        markDegraded(`recent commit failed self-check, keeping last legal values: ${detail}`,
          degradedMode ?? 'runtime');
        ctx.logger?.warn?.(`${LOG_PREFIX} 最近提交的原始值自检失败，保留上一合法值：${detail}`);
        emitLifecycleNotice(`${LOG_PREFIX} 最近提交的设置未生效（自检失败，保留上一合法值）：${detail}`);
      }
      // 在途开关候选链：取物化后的开关值（部分形状 raw 经 resolve 补默认值
      // 后判据同样成立）。自检失败的候选不登记——降级口径已把可见事实交给
      // degraded 登记，坏候选的翻转意图不单独留存。
      //
      // 运行中降级的自愈点之二（设计 §5.1.5）：与现值深度相等的合法提交不会
      // 刷新 refs、不派发 `loader/volatile-update`（loader `_commitVolatile`
      // 的 paths 为空即返回），volatile 监听收不到事件，只能在这里清。只清
      // runtime——startup 只由修复后成功启动／成功应用调整；只认宿主行候选
      // （不带 `toolName`）——工具行同样装载本模块，其 resolve 不是设置提交。
      if (resolved !== null) {
        if (degradedMode === 'runtime' && !Object.prototype.hasOwnProperty.call(config, 'toolName')) {
          markRecovered();
        }
        noteFlip(resolved.agentManageGoal, 'cand');
      }
    }
    // 真实调用链是 waterfall（第二参 next 必在）；直调/裸 emit 形态没有 next，
    // 缺席时不续链（本监听只读不改写候选，缺席无副作用）。
    return typeof next === 'function' ? next() : undefined;
  });

  // profile 文档哨兵（双进程宿主上本侧最早的「已提交翻转」信号，早于
  // loader 提交生效链 8–23 秒；头注见 startDocumentSentinel）。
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
      pendingFlipChain = false;
      pendingSwitchFlip = undefined;
      pendingFlipSince = 0;
      clearSnapshot();
      clearDegraded();
    }
  };
}
