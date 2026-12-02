/**
 * 私有预设声明入口（需求 §3.6.2，设计 §1.1/§1.2、:988/:1010/:1012/:1654/:1999
 * 仲裁修订；TOKEN-STOP-01）。
 *
 * 两份 bundle 补丁把本包自有预设声明行的模块从宿主
 * `@deepseek-ai/dsh-agent-preset` 改指本入口（各一行级改动）。本入口与宿主
 * 形态完全同构（`agentPresets` 注入、`Symbol.for("cordis.group")` 组键＝
 * 保留子行表达式不提前插值、同形 Config schema），差别只在注册内容：
 *
 * - **基线克隆**：loader 应用后的本行完整原始配置原样克隆（普通数据结构化
 *   克隆、`!!js` 包装与函数按引用保真；相对行名判来源歧义拒绝——见
 *   `lib/token-stop.js` 头注），绝不回写用户配置。
 * - **装载注册（一次基线）**：装载时注册基线＋代内标记行（`savedRevision: 0`、
 *   `denyTools: []`），随后按同一套读回确认（见下）确认基线代。装载时已有保存
 *   选择 ⇒ 修订 1，紧接按分阶段协议求值（基线确认不单独落「已确认」——修订
 *   序号按实际绑定的代记，不把基线记到较高的保存修订）。
 * - **分阶段应用（设计 :988 仲裁定稿；停用分支出厂已被否决）**：保存 →
 *   ①**候选预检**（进程内纯计算：按宿主精确版本、预设 ID、声明身份、基础
 *   配置、此前已确认版本、保存修订与选择生成候选，核对行路径/模块/来源/
 *   条件/联动——预检只计算和比对声明，**不等同独立试装**）→ ②**试装凭证
 *   核对**（同版 DSH 独立实例的试装由验收侧受控工具完成并签署〔`async-tools-token-stop/trial`
 *   RPC 交凭证〕；运行时只核签、核身份：来源不可信/身份不符/宿主版本缺席/
 *   过期/结论未过 ⇒ 「未确认」＋缺口诊断。候选就是上一已确认配置时（撤销
 *   停用回到已确认形态）不需要新凭证）→ ③**绑定窗口决定**（需求方已裁定
 *   接受窗口风险〔2026-11-23〕：决定位缺省 resolved-accept；仍须凭证齐全且
 *   其余各步全过才进入切换）→ ④**正式切换**（每预设队列内重核快照/凭证/
 *   决定绑定；先撤旧后同 ID 注册——在途注册先有界等应答，因为宿主入册先于
 *   应答；跨 `await` 按**最新实际快照＋凭证＋所有者/决定**重核，不经内部记录
 *   间接自证；卸载或较新修订使迟到结果作废）→ ⑤**读回确认**（注册不代表
 *   确认；设计 :1012 双租约：第一租约读代键与同键代内标记 → 宿主健康 →
 *   注册文档标记行 → 组合清单〔目标行确关、级联行确移除、标记行在场〕→
 *   持原租约再取第二租约，复核两键同一、标记与尝试未变；读数不同不确认）。
 * - **失败与超时**：读回**明确失配**（代不健康、标记异代、清单与候选不符）⇒
 *   先注销本次失败注册（只清自己的）→ 再以同 ID 恢复上一已确认配置（恢复本身
 *   经同一套读回证实）；恢复失败报告「新会话可能不可建或无法确认」，保持驻
 *   留代、不循环重试。观察/读回**超时或读数不可得 ≠ 明确失败**：归「未确认」，
 *   不触发恢复。
 * - **注册槽与迟到应答**：每个声明同时至多一份在册注册（宿主同 ID 只容一份）。
 *   注册观察超时后，迟到应答只在队列外记自己的句柄（已卸载时就地释放），
 *   然后把复核**排进同一串行队列**——队列外不写应用状态、不恢复、不切换；
 *   下一次注册前先排空槽（在途则有界等应答），避免撞宿主的重复拒绝。
 *   卸载不发起恢复注册，只排空自己的在册注册。
 * - **随摘要变化的修订**：`savedRevision` 只随停用选择摘要实际变化递增（空/纪律-
 *   only 同为 base；启动已有选择计为初始修订 1）；重求值（凭证到达/再通知）
 *   不递增修订。
 * - **冷启动两种装载顺序**：宿主行先装载 ⇒ 装载即见已存选择；本行先装载 ⇒
 *   宿主行首播不广播（`lib/settings.js` attachSnapshotSource），**首播提交生效事件**
 *   一次性触发重求值（`onSnapshotLanded`——TOKEN-STOP-COLD-SEED-022：不依赖
 *   退避窗口、也不等下一次设置变更，首播落在窗口外同样应用已存选择）；此后
 *   提交生效只记账，求值义务仍由广播／restrict 登记表通知承担。退避窗口内的有界重读只是
 *   加速路径，窗口内快照始终缺席只影响加速诊断。宿主行不在本模块实例 ⇒
 *   无提交生效事件也无快照（快照缺席是合法状态），放弃。
 *
 * 应用状态经 `lib/token-stop.js` 的模块级状态面暴露（宿主行 RPC 读取）。
 * 装载失败不 fail-fast：注册/确认的任何故障都落进应用状态（failed/unconfirmed
 * ＋诊断），行保持激活——设置卡片与修复入口不死（与宿主行降级姿态同款取舍）。
 * 诊断里的重要结论以 ASCII 代码 `[code]` 收尾——英文界面过滤中文原文后仍
 *  保留失败与恢复信息（人读两语原文待批）。
 *
 * @module dsh-async-tools/lib/preset-assembly
 */
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { createRequire } from 'node:module';
import { onSettingsChanged } from './refresh-bus.js';
import { onSnapshotLanded, readSnapshot } from './settings.js';
import {
  MARKER_MODULE, MARKER_ROW_ID, STOP_CATALOG, bumpRegistryStamp, clearRegistered, cloneTree,
  findRow, markWithdrawing, markerRegistry,
  onRestrictLedgerChanged, parsePresetContent, readBaseline,
  recordApplication, recordBaseline, recordCandidate, recordRegistered,
  refKey, restrictLedger, rowMatchesRef, stableDigest, synthesizeDefinition, trialCredentialVerdict
} from './token-stop.js';

/** 本声明入口的模块名（候选身份的声明身份要素）。 */
const DECLARATION_MODULE = 'dsh-async-tools/lib/preset-assembly';

/** 模块级世代计数：行每次装载递增——行重载后旧尝试全部失效。 */
let moduleEpoch = 0;

/** 注册与确认观察的有界上限（毫秒）：到期＝尚未确认，不算失败。 */
let observationBudgetMs = 15000;

/** 测试注入口：缩短有界观察（生产面保持 15s；测试装置用短预算驱动有界腿）。 */
export function setConfirmBudgetForTests(ms) {
  if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 1) observationBudgetMs = ms;
}

/**
 * 绑定窗口专项决定（设计 §9.5.1）：替换窗口中的绑定风险不随试装通过自动
 * 放行。需求方已裁定接受该窗口风险（2026-11-23）——决定位缺省
 * `resolved-accept`（来源标注即裁定本身，不是测试注入口）；进入正式切换
 * 仍须凭证齐全且分阶段协议其余各步全过。
 */
const WINDOW_BINDING_DECISION_RESOLVED = Object.freeze({
  state: 'resolved-accept', source: '需求方 2026-11-23 裁定'
});
let windowBindingDecision = WINDOW_BINDING_DECISION_RESOLVED;

/** 测试注入口：驱动「决定未定」分支（生产面不得置 `'undecided'`）。 */
export function setWindowBindingDecisionForTests(decision) {
  windowBindingDecision = decision === 'undecided'
    ? { state: 'undecided', source: 'test' } : WINDOW_BINDING_DECISION_RESOLVED;
}

/** 冷启动后到快照的有界重读退避（毫秒）：合计约 25s。 */
const DEFAULT_LATE_SNAPSHOT_BACKOFF_MS = Object.freeze([100, 200, 400, 800, 1600, 3200, 6400, 12800]);
let lateSnapshotBackoffMs = DEFAULT_LATE_SNAPSHOT_BACKOFF_MS;

/**
 * 测试注入口：替换冷启动退避重读表（生产面保持默认表；测试用它驱动
 * 「退避窗口耗尽后快照才提交生效」的冷启动形态——TOKEN-STOP-COLD-SEED-022）。
 * 非数组或含非法项 ⇒ 恢复默认表。
 * @param {number[]|null} msList - 退避间隔表（毫秒）或 null（恢复默认）。
 * @returns {void}
 */
export function setLateSnapshotBackoffForTests(msList) {
  lateSnapshotBackoffMs = Array.isArray(msList) && msList.length > 0
    && msList.every((ms) => typeof ms === 'number' && Number.isFinite(ms) && ms >= 1)
    ? [...msList] : DEFAULT_LATE_SNAPSHOT_BACKOFF_MS;
}

/**
 * 完整求值（stageChoices）计数：跨实例进程内累计（P2·71e656ec 测试观察面
 *——T6f/T6f-b 断言冷启动首播提交生效「恰一次」完整求值；recordApplication 的
 * 内容去重会让重复求值在外部状态上不可见，attempt 序号也不出界）。只作
 * 测试断言面，不参与任何生产判定。
 */
let fullEvaluations = 0;

/** 测试注入口：清零完整求值计数。 */
export function resetFullEvaluationsForTests() {
  fullEvaluations = 0;
}

/** 测试观察面：读完整求值计数。 */
export function fullEvaluationsForTests() {
  return fullEvaluations;
}

/**
 * 停用选择摘要（判「修订是否递增」）：只含停用成员；纪律（guidance）不算，
 * **空/纪律-only 同为 `'base'`**（从空切仅纪律不得伪增修订）。
 */
function digestOf(choices) {
  const plugins = Array.isArray(choices?.disabledPlugins) ? choices.disabledPlugins : [];
  const tools = Array.isArray(choices?.disabledTools) ? choices.disabledTools : [];
  if (plugins.length === 0 && tools.length === 0) return 'base';
  return JSON.stringify({
    p: plugins.map(refKey).sort(),
    t: tools.map(refKey).sort()
  });
}

/** 停用选择里的 restrict 工具名（候选标记行 denyTools；无则空）。 */
function denyToolsOf(choices) {
  return Array.isArray(choices?.disabledTools)
    ? choices.disabledTools.map((ref) => ref?.tool).filter((tool) => typeof tool === 'string')
    : [];
}

/** 读当前快照里该预设的停用选择（总开关关 ⇒ 无选择；读取失败 ⇒ 无选择）。 */
function startupChoicesOf(presetId) {
  let snap;
  try {
    snap = readSnapshot();
  } catch {
    return undefined;
  }
  return snap?.tokenOptimization === true ? snap?.tokenPresetChoices?.[presetId] : undefined;
}

/** 快照是否已播报（`undefined`＝宿主行尚未装载或不在本模块实例）。 */
function snapshotPresent() {
  try {
    return readSnapshot() !== undefined;
  } catch {
    return false;
  }
}

/** 单行化诊断（日志与状态面都不接受多行原文）。 */
function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

const requireFromHere = createRequire(import.meta.url);

/** 宿主精确版本读数（候选身份要素）：解析宿主 `@deepseek-ai/dsh` 清单；不可解析＝undefined。 */
function hostVersionOf() {
  try {
    const manifest = requireFromHere('@deepseek-ai/dsh/package.json');
    return typeof manifest?.version === 'string' ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 候选产物摘要：整份定义（标记行 `attempt`/`savedRevision` 归一——尝试身份
 * 是代身份、保存修订是账面序号，都不是产物内容；同一组合的不同尝试/修订
 * 同摘要——「同组合不重复换代」的比较口径，五轮返修：不把 savedRevision
 * 当产物差异）。
 */
function artifactDigestOf(definition) {
  const plugins = (Array.isArray(definition?.plugins) ? definition.plugins : []).map((row) => (
    row?.id === MARKER_ROW_ID
      ? { ...row, config: { ...(row.config ?? {}), attempt: '', savedRevision: 0 } }
      : row));
  return stableDigest({ ...definition, plugins });
}

/** 定义里标记行的 config（缺席＝空对象）。 */
function markerConfigOf(definition) {
  return (Array.isArray(definition?.plugins) ? definition.plugins : [])
    .find((row) => row?.id === MARKER_ROW_ID)?.config ?? {};
}

/** 幂等包装（宿主 disposer 幂等是契约；这里再保证本包对同一句柄只调一次）。 */
function once(fn) {
  let done = false;
  return async () => {
    if (done) return;
    done = true;
    await fn();
  };
}

/** 组装一个预设的声明生命周期（`Service.init` 内构造，disposer 交还宿主）。 */
function createAssemblyOwner(ctx, baseline) {
  const presetId = typeof baseline?.id === 'string' ? baseline.id : '(unknown)';
  const epoch = (moduleEpoch += 1);
  recordBaseline(presetId, baseline);
  // 候选身份的声明与基础配置要素：声明＝本入口模块＋预设 ID＋声明行解析基点；
  // 基础配置＝loader 应用后的本行完整配置。
  const declarationDigest = stableDigest({
    presetId, module: DECLARATION_MODULE,
    baseUrl: typeof ctx?.baseUrl === 'string' ? ctx.baseUrl : null
  });
  const baseConfigDigest = stableDigest(Array.isArray(baseline?.plugins) ? baseline.plugins : null);
  const baselineRows = readBaseline(presetId)?.rows ?? [];
  const rowStopRefs = STOP_CATALOG
    .filter((entry) => entry.kind === 'plugin' && entry.stop === 'row').map((entry) => entry.ref);
  const cascadeRefs = STOP_CATALOG.flatMap((entry) => entry.cascadeRemove ?? []);

  let disposed = false;
  let attemptSeq = 0;
  let activeAttempt = null;
  // 启动基线：装载时读**已保存**停用选择——已有选择 ⇒ 初始修订 1（随后按分阶段
  // 协议求值）；无选择 ⇒ 修订 0。后续广播与该基线比对，已有选择不被任意广播
  // 伪计成首修订。
  const initialDigest = digestOf(startupChoicesOf(presetId));
  const snapshotAbsentAtLoad = !snapshotPresent();
  /** TOKEN-STOP-COLD-SEED-022：装载时快照缺席 ⇒ 首播提交生效一次性触发重求值（见 offLandedSaves）。 */
  let coldSeedArmed = snapshotAbsentAtLoad;
  let latest = initialDigest === 'base'
    ? { revision: 0, digest: 'base', terminal: true }
    : { revision: 1, digest: initialDigest, terminal: false };
  /** 本所有者的唯一在册注册：`{attempt, definition, promise, release, failed, timedOut}`。 */
  let slot = null;
  /** 上一已确认配置（恢复目标）与其保存修订；基线＝修订 0。七轮①：连同
   * `confirmedSlot` 记**实际确认过的在册注册**（对象身份）——只有它（或经读回
   * 证实的恢复代重链）能触发同组合免凭证快径；未确认恢复的克隆绝不因产物
   * 摘要相同转 confirmed。 */
  let confirmedDefinition = null;
  let confirmedSlot = null;
  let confirmedRevision = 0;
  /** 十轮复审 P2（十一轮并入，sol 701d27e2）：整组确认对应的**在册代标记身份**
   * （不是求值序号——快径/就地确认/恢复各路径的求值 attempt 与在册代标记不必然
   * 相等；RPC 的整组确认检查比对这一身份，任一缺席 ⇒ 不按整组确认呈现）。 */
  let confirmedGenerationAttempt = null;
  /** 九轮P1②（6fcd2827 八轮终审）：**当前部分注册**（session-restricted——只有
   * 会话级证据的代）与「可签/可恢复的已确认基线」分开记：部分代不覆盖
   * confirmedDefinition/confirmedSlot/confirmedRevision（恢复目标与凭证的
   * previousConfirmedRevision 绑定同取最近**整组**确认），只记本引用供同组合
   * 快径识别（不换代、不重过凭证）。 */
  let activePartialRegistration = null;
  /** restrict 登记表证据指纹（七轮⑤：按预设/代过滤＋合并去重——同代同restrict 登记表内容不重复
   * 触发完整求值；变化才重核已确认代）。 */
  let lastLedgerFingerprint = null;
  /** 九轮补充②：按代合并连续restrict 登记表通知——已有待运行求值时不重复排队（运行中的
   * 求值自然读到最新restrict 登记表）。 */
  let stageQueued = false;
  /** 十轮P1①→十一轮补充②（701d27e2 终审）：**保存事件序号**——保存身份在
   * **快照提交生效时刻**同步固定：设置链的 loader/volatile-update 回调把每次提交生效的
   * 有效选择摘要**按提交生效顺序逐份比对上一份提交生效摘要**（比较发生在每次提交生效的
   * 同步时刻——同批 live commit 下 B、A₂ 两次都提交生效、两个动态 import 广播却
   * 都只见最终 A₂ 时，B≠A₁、A₂≠B 各计一次；十轮「通知时刻按最终摘要计数」
   * 在同批提交下把 B 那次漏掉——A₁ 旧凭证冒充 A₂）。与上一份提交生效同摘要的重
   * 播不伪增（T6d「无关写入不伪增」：无关字段写入提交生效后的选择摘要不变、其后
   * 首个内容不同的提交生效才推进；构造时初始修订视为第 0 次提交生效）。求值/通知
   * 出口消费队列推进 epoch；stillCurrent 系与 settingsCycle 均以 saveEpoch
   * 为准。 */
  let saveEpoch = 0;
  let lastEvaluatedEpoch = 0;
  const landedSaves = [];
  let lastLandedDigest = initialDigest;
  const offLandedSaves = onSnapshotLanded((config) => {
    const choices = config?.tokenOptimization === true ? config?.tokenPresetChoices?.[presetId] : undefined;
    const digest = digestOf(choices);
    // TOKEN-STOP-COLD-SEED-022：装载时快照缺席（本行先装载）的**首播**提交生效是
    // 冷启动唯一「拉取」机会——首播没有广播可等（volatile-update 只在提交时
    // 派发），提交生效即排队重求值，不依赖退避窗口是否仍在。一次性：首次提交生效后
    // 恢复既有口径——提交生效只记账（保存身份以提交生效为准），求值义务仍由广播／
    // restrict 登记表通知承担（「未广播的提交生效不产生求值义务」——T6e 腿二十一② 的维护
    // 口径不动）。scheduleSettingsCycle 在下方以 const 声明：本监听只在构造
    // 完成后的提交生效事件里被调（构造体内无 await），无 TDZ 风险。
    if (coldSeedArmed) {
      coldSeedArmed = false;
      if (digest !== lastLandedDigest) {
        lastLandedDigest = digest;
        landedSaves.push(digest);
        // 提交生效事件接手即撤退避重读（P2·71e656ec）：首播提交生效的求值义务已由本分支
        // 排队，退避 tick 不再补第二路（修前：提交生效事件排一次＋tick 直接 schedule
        // 又一次 ⇒ 同保存身份双重完整求值）。stopWatch 为下方 const——本监听
        // 只在构造完成后的提交生效事件里被调（构造体内无 await），无 TDZ 风险。
        stopWatch();
        scheduleSettingsCycle();
      }
      return;
    }
    if (digest === lastLandedDigest) return;
    lastLandedDigest = digest;
    landedSaves.push(digest);
  });
  const consumeLandedSaves = () => {
    if (landedSaves.length === 0) return;
    saveEpoch += landedSaves.length;
    landedSaves.length = 0;
  };
  /** 注册观察超时后，迟到应答要排进队列的复核闭包（只认设置它的那次尝试）。 */
  let lateConfirm = null;
  let watchTimer = null;
  let queue = Promise.resolve();
  const registry = () => {
    const service = ctx.get?.('agentPresets');
    return typeof service?.register === 'function' ? service : null;
  };
  const warn = (message) => {
    try { ctx.logger?.warn?.(`[async-tools] token-stop ${presetId}: ${message}`); } catch { /* 日志不可用不阻断 */ }
  };

  /** 过期回执护栏：只有当前 attempt 链上的状态写入生效。 */
  const writeStatus = (attempt, record) => {
    if (disposed || attempt !== activeAttempt) return;
    recordApplication(presetId, { ...record, attempt });
  };

  /** 有界求值：超时回 `'timeout'` 哨兵（不算失败；设计 :1007 有界观察）。 */
  const bounded = (work, deadline) => Promise.race([
    Promise.resolve().then(work),
    new Promise((resolve) => {
      setTimeout(() => resolve('timeout'), Math.max(0, deadline - Date.now()));
    })
  ]);

  /**
   * 读回确认的期望（设计 :1012「固定尝试、基础修订和登记」）：尝试身份、标记
   * 行 config、本功能在该定义里停用的行级条目（原生禁用不算）与移除的级联行。
   */
  const expectationsOf = (definition, markerConfig) => ({
    attempt: markerConfig.attempt,
    savedRevision: markerConfig.savedRevision,
    denyTools: [...(markerConfig.denyTools ?? [])],
    config: markerConfig,
    stopRows: rowStopRefs.filter((ref) => (
      baselineRows.find((row) => rowMatchesRef(row, ref))?.disabled !== true
      && findRow(definition?.plugins, ref)?.disabled === true)),
    removedRows: cascadeRefs.filter((ref) => findRow(definition?.plugins, ref) === undefined
      && baselineRows.some((row) => rowMatchesRef(row, ref)))
  });

  /**
   * 注册一个定义（唯一注册点）：真实 registry 入册先于应答（rc.5 :495）——观察
   * 窗口内 ID 已在名册。应答迟到 ⇒ 只记本尝试自己的句柄（已卸载就地释放），
   * 复核排进队列；`register` 拒绝 ⇒ 明确失败。返回
   * `{ok:true}|{ok:false, timeout?|soft?|aborted?, error?}`。
   */
  const registerDocument = async (definition, attempt) => {
    const presets = registry();
    if (presets === null) {
      // 服务缺席是环境事实（尚不能尝试），不是候选/切换的明确失败 ⇒ soft。
      return { ok: false, soft: true, error: 'agentPresets service unavailable [registry-unavailable]' };
    }
    if (slot !== null) return { ok: false, soft: true, error: 'registration slot busy [registration-slot-busy]' };
    let pending;
    try {
      pending = Promise.resolve(presets.register(definition));
    } catch (error) {
      return { ok: false, error: `${oneLine(error)} [register-rejected]` };
    }
    const record = { attempt, definition, promise: pending, release: null, failed: false, timedOut: false };
    slot = record;
    pending.then((unregister) => {
      record.release = once(typeof unregister === 'function' ? unregister : () => {});
      if (disposed) {
        // 卸载后迟到：就地释放本尝试的注册（只清自己的；不写状态）。
        record.release().catch((error) => warn(`late unregister failed: ${oneLine(error)}`));
        return;
      }
      recordRegistered(presetId, definition);
      if (!record.timedOut) return; // 正常应答由发起步继续处理
      // 迟到应答（未卸载）：队列外只记账；复核排进同一串行队列——不并发恢复/切换。
      const confirm = lateConfirm;
      lateConfirm = null;
      if (confirm !== null && activeAttempt === attempt) schedule(confirm);
      else if (latest.terminal !== true) schedule(settingsCycle);
    }, () => {
      record.failed = true;
      // 七轮补②：注册 Promise **迟到 rejection** 不长期悬置——排一次复核
      // （按父尝试绑定；恢复被拒 ⇒ 复核读回失配/不可得 ⇒ 诊断如实回到上一
      // 已确认或未确认，不留假 confirmed）。
      if (disposed || !record.timedOut) return;
      const confirm = lateConfirm;
      lateConfirm = null;
      if (confirm !== null && activeAttempt === attempt) schedule(confirm);
      else if (latest.terminal !== true) schedule(settingsCycle);
    });
    const answer = await bounded(() => pending.then(() => 'ok', (error) => ({ error })),
      Date.now() + observationBudgetMs);
    if (answer === 'timeout') {
      record.timedOut = true;
      return { ok: false, timeout: true };
    }
    if (answer !== 'ok') {
      retireSlotRecord(record);
      return { ok: false, error: `${oneLine(answer.error)} [register-rejected]` };
    }
    if (disposed) {
      retireSlotRecord(record);
      await record.release();
      return { ok: false, aborted: true };
    }
    recordRegistered(presetId, definition);
    return { ok: true };
  };

  /** 十轮P2③（双审九轮终审）：注册槽退役时同步清除指向该注册的部分代引用
   * （对象身份比对——不残留指向已释放注册的快径识别）。 */
  const retireSlotRecord = (record) => {
    if (slot === record) slot = null;
    if (activePartialRegistration === record) activePartialRegistration = null;
  };

  /**
   * 排空注册槽：在途应答有界等待（入册先于应答——不等即撞宿主重复拒绝），
   * 然后释放**本所有者**的在册注册并撤其镜像登记。返回 `{drained:true}` 或
   * `{pending:true}`（在途未应答，调用方不得再注册同 ID）。
   */
  const drainSlot = async () => {
    const record = slot;
    if (record === null) return { drained: true };
    // 十五轮P1（701d27e2 复审 327ec30）：撤销的**变动登记先于任何 await**——
    // 排空/宿主释放的 await 窗口内状态 RPC 不应再按旧代出整组确认/停用结论。
    bumpRegistryStamp(presetId);
    // 十六轮P1（701d27e2 复审 85ccacd）：**撤销中**持久标识——变更是先于 RPC
    // 开始发生时变更戳窗口比对检不出（前后戳相等），宿主已同步删定义而
    // release Promise 未返回期间同样不得按旧镜像出整组确认。
    markWithdrawing(presetId);
    if (record.release === null && !record.failed) {
      const answer = await bounded(() => record.promise.then(() => 'ok', () => 'error'),
        Date.now() + observationBudgetMs);
      if (answer === 'timeout') return { pending: true }; // 戳已递增——在途撤销保守降级
    }
    retireSlotRecord(record);
    if (record.release !== null) await record.release();
    if (!record.failed) clearRegistered(presetId, markerConfigOf(record.definition).attempt);
    return { drained: true };
  };

  /** 租约读取失败的分类：宿主自有码＝明确失配；其他＝读数不可得。 */
  const leaseProblem = (error, fallback) => {
    const code = error?.code;
    if (code === 'agent-preset/invalid') {
      return { ok: false, kind: 'mismatch', reason: `generation unhealthy: ${oneLine(error?.message ?? error)} [generation-broken]` };
    }
    if (code === 'agent-preset/not-found') {
      return { ok: false, kind: 'mismatch', reason: 'generation left the registry [generation-not-found]' };
    }
    return { ok: false, kind: 'unknown', reason: `${fallback}: ${oneLine(error?.message ?? error)} [read-failed]` };
  };

  /** 注册文档标记行与期望 config 的只读回读比对（真实契约 content 解析）。 */
  const verifyDocumentMarker = async (expectedConfig, deadline) => {
    const presets = registry();
    if (presets === null) return { ok: false, kind: 'unknown', reason: 'agentPresets service unavailable [registry-unavailable]' };
    let doc;
    try {
      doc = await bounded(() => presets.readDocument(presetId), deadline);
    } catch (error) {
      return leaseProblem(error, 'document read failed');
    }
    if (doc === 'timeout') return { ok: false, kind: 'timeout', reason: 'document observation timeout [document-observation-timeout]' };
    const parsed = parsePresetContent(typeof doc?.content === 'string' ? doc.content : undefined);
    if (!parsed.readable) return { ok: false, kind: 'unknown', reason: 'registered document unreadable [document-unreadable]' };
    if (parsed.marker === null) return { ok: false, kind: 'mismatch', reason: 'marker row absent from registered document [marker-absent-document]' };
    if (parsed.marker.extraKeys.length > 0) {
      return { ok: false, kind: 'mismatch', reason: `registered marker carries unexpected ${parsed.marker.extraKeys[0]} [marker-extra-key]` };
    }
    for (const [key, value] of Object.entries(expectedConfig)) {
      if (JSON.stringify(parsed.marker.config[key]) !== JSON.stringify(value)) {
        return { ok: false, kind: 'mismatch', reason: `registered marker mismatch at ${key} [marker-mismatch-document]` };
      }
    }
    return { ok: true };
  };

  /**
   * 代内 Agent 绑定证据判据（七轮④：与目录交集口径统一——**全称**，不再 any）：
   * deny 代确认须「该代**全部**已绑定 Agent 均有非 failed 记录且 applied ⊇
   * denyTools」；任一绑定 Agent 失败/缺挂 ⇒ 不可证（unknown——不冒称整组，
   * 只证「该会话限制已挂」的会话层口径；派发面 Native/PTC 宿主未暴露＝不可
   * 证，design §9.5.1 登记）。无绑定 Agent ⇒ 缺证据（同五轮①）。
   * 返回 null＝证据齐全；否则不可证原因（ASCII 码）。
   */
  const agentEvidenceProblem = (expected) => {
    if (expected.denyTools.length === 0) return null;
    const bound = [...restrictLedger.values()].filter((record) => record?.presetId === presetId
      && record.attempt === expected.attempt);
    if (bound.length === 0) {
      return 'generation has no live bound Agent with the deny applied [agent-binding-missing]';
    }
    if (bound.some((record) => record.failed === true || !Array.isArray(record.applied))) {
      return 'a bound Agent failed to apply the session restriction [agent-restrict-failed]';
    }
    if (bound.some((record) => !expected.denyTools.every((tool) => record.applied.includes(tool)))) {
      return 'not every bound Agent has the deny applied [agent-binding-partial]';
    }
    return null;
  };

  /**
   * 读回确认（设计 :1012 双租约）：第一租约读代键与**同键**代内标记 → 宿主健康
   * （`resolve`）→ 注册文档标记行 → 组合清单（目标行确关、级联行确移除、标记
   * 行在场）→ 持原租约再取第二租约，复核两键同一、标记与尝试未变。deny 代
   * 还须有**该代实际绑定 Agent** 的运行证据（五轮返修①＋七轮④全称口径——
   * 无 Agent 或任一绑定 Agent 失败归 unconfirmed，标记行写入不冒充运行
   * 证据）。任何读数
   * 不同＝`mismatch`（明确失败）；超时或读数不可得＝`timeout`/`unknown`（不确认、
   * 不算失败）。两租约均释放（迟到句柄到达时就地释放——五轮返修②）；不以同
   * ID 代替同键。
   */
  const confirmGeneration = async (expected) => {
    const presets = registry();
    if (presets === null) return { ok: false, kind: 'unknown', reason: 'agentPresets service unavailable [registry-unavailable]' };
    if (typeof presets.acquireScope !== 'function') {
      return { ok: false, kind: 'unknown', reason: 'acquireScope unavailable: host version unknown [lease-unavailable]' };
    }
    const deadline = Date.now() + observationBudgetMs;
    const markerProblem = (key) => {
      const marker = markerRegistry.get(key);
      if (marker === undefined) return 'registered generation carries no in-generation marker [marker-absent]';
      if (marker.presetId !== presetId || marker.attempt !== expected.attempt) {
        return `registered marker belongs to another attempt (${String(marker.attempt)}) [marker-attempt-mismatch]`;
      }
      if (JSON.stringify([...(marker.denyTools ?? [])]) !== JSON.stringify(expected.denyTools)) {
        return 'registered marker denyTools differ from the candidate [marker-deny-mismatch]';
      }
      return null;
    };
    const inventoryProblem = (rows) => {
      for (const ref of expected.stopRows) {
        const row = rows.find((item) => rowMatchesRef(item, ref));
        if (row === undefined) return `inventory lacks stopped row ${refKey(ref)} [inventory-row-missing]`;
        if (row.enabled !== false) return `inventory row ${refKey(ref)} is not disabled [inventory-target-enabled]`;
      }
      for (const ref of expected.removedRows) {
        if (rows.some((item) => rowMatchesRef(item, ref))) {
          return `inventory still carries removed row ${refKey(ref)} [inventory-cascade-present]`;
        }
      }
      const markerRow = rows.find((item) => (item.moduleName ?? item.module) === MARKER_MODULE);
      if (markerRow === undefined) return 'inventory lacks the in-generation marker row [inventory-marker-missing]';
      if (markerRow.enabled === false) return 'inventory marker row is disabled [inventory-marker-disabled]';
      return null;
    };
    const releaseLease = async (lease) => {
      try { await lease?.[Symbol.asyncDispose]?.(); } catch { /* 幂等 */ }
    };
    // 五轮返修②：有界取租约——超时返回后迟到句柄到达时**就地释放**（确认已按
    // 超时口径返回，迟到租约没有消费者；不滞留到卸载后）。正常/失败路径仍由
    // finally 释放（宿主 disposer 幂等契约下双挂无害）。
    const acquireLeaseBounded = async (deadline) => {
      const work = Promise.resolve().then(() => presets.acquireScope(presetId));
      const answer = await bounded(() => work, deadline);
      if (answer !== 'timeout') return answer;
      work.then((late) => {
        if (late === null || typeof late !== 'object') return;
        try { Promise.resolve(late[Symbol.asyncDispose]?.()).catch(() => { /* 幂等 */ }); } catch { /* 同步抛忽略 */ }
      }, () => { /* 取租约本身失败：无句柄可释放 */ });
      return 'timeout';
    };
    let leaseA = null;
    let leaseB = null;
    try {
      let answer;
      try {
        answer = await acquireLeaseBounded(deadline);
      } catch (error) {
        return leaseProblem(error, 'lease read failed');
      }
      if (answer === 'timeout') return { ok: false, kind: 'timeout', reason: 'lease observation timeout [lease-observation-timeout]' };
      if (answer === null || typeof answer !== 'object' || answer.key === undefined) {
        return { ok: false, kind: 'unknown', reason: 'lease malformed [lease-malformed]' };
      }
      leaseA = answer;
      const problemMarkerA = markerProblem(leaseA.key);
      if (problemMarkerA !== null) return { ok: false, kind: 'mismatch', reason: problemMarkerA };
      if (typeof presets.resolve !== 'function') {
        return { ok: false, kind: 'unknown', reason: 'resolve unavailable: host version unknown [health-unavailable]' };
      }
      try {
        const health = await bounded(() => Promise.resolve(presets.resolve(presetId)), deadline);
        if (health === 'timeout') return { ok: false, kind: 'timeout', reason: 'health observation timeout [health-observation-timeout]' };
        if (health === null || typeof health !== 'object' || health.id !== presetId) {
          return { ok: false, kind: 'unknown', reason: 'health read malformed [health-malformed]' };
        }
        if (health.broken !== undefined) {
          return { ok: false, kind: 'mismatch', reason: `generation broken: ${oneLine(health.broken)} [generation-broken]` };
        }
      } catch (error) {
        return leaseProblem(error, 'health read failed');
      }
      const doc = await verifyDocumentMarker(expected.config, deadline);
      if (!doc.ok) return doc;
      let inventory;
      try {
        inventory = await bounded(() => Promise.resolve(presets.compositionInventory?.())
          .then((all) => (Array.isArray(all) ? all.find((entry) => entry?.id === presetId) : undefined)?.rows), deadline);
      } catch (error) {
        return leaseProblem(error, 'inventory read failed');
      }
      if (inventory === 'timeout') return { ok: false, kind: 'timeout', reason: 'inventory observation timeout [inventory-observation-timeout]' };
      if (!Array.isArray(inventory)) return { ok: false, kind: 'unknown', reason: 'inventory unavailable for this preset [inventory-unavailable]' };
      const problemInventory = inventoryProblem(inventory);
      if (problemInventory !== null) return { ok: false, kind: 'mismatch', reason: problemInventory };
      try {
        answer = await acquireLeaseBounded(deadline);
      } catch (error) {
        return leaseProblem(error, 'second lease read failed');
      }
      if (answer === 'timeout') return { ok: false, kind: 'timeout', reason: 'second lease observation timeout [lease-observation-timeout]' };
      leaseB = answer;
      if (leaseB === null || typeof leaseB !== 'object' || leaseB.key !== leaseA.key) {
        return { ok: false, kind: 'mismatch', reason: 'generation replaced during confirmation [generation-replaced]' };
      }
      const problemMarkerB = markerProblem(leaseB.key);
      if (problemMarkerB !== null) return { ok: false, kind: 'mismatch', reason: problemMarkerB };
      // 五轮返修①＋七轮④：deny 代确认须「该代全部绑定 Agent」证据（全称口径，
      // 与 host 目录交集判据同源——见 agentEvidenceProblem）。
      const agentProblem = agentEvidenceProblem(expected);
      if (agentProblem !== null) {
        return { ok: false, kind: 'unknown', reason: agentProblem };
      }
      // 八轮P1②（6ff825a6）：判据读数指纹——检查通过**时刻**的restrict 登记表形态；检查
      // 与发布之间隔着 finally 的租约释放 await，期间到达的失败/撤销靠发布前
      // 与它比对拦下（不等则重跑判据）。
      return { ok: true, checkedFingerprint: ledgerFingerprint() };
    } finally {
      await releaseLease(leaseB);
      await releaseLease(leaseA);
    }
  };

  /**
   * 同 ID 恢复上一已确认配置（恢复本身经同一套读回证实；恢复是**另一个代**——
   * 标记行 attempt 独立）。卸载不发起恢复注册。返回
   * `{status: 'restored'|'restore-failed'|'restore-unconfirmed', diagnostic}`。
   */
  const restoreConfirmed = async (attempt, cause, context, isCurrent = null, publishLate = null) => {
    const restoreAttempt = `${attempt}:restore`;
    const target = confirmedDefinition;
    const tail = '（新会话可能不可建或无法确认——保持驻留代，恢复后请核对版本并新建）';
    if (target === null) {
      return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：无可恢复的已确认配置${tail} [restore-no-confirmed-config]` };
    }
    const cloned = cloneTree(target);
    if (!cloned.ok) {
      return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：已确认配置克隆不保真（${cloned.problem}）${tail} [restore-clone-unfaithful]` };
    }
    const restated = cloned.value;
    const markerRow = (Array.isArray(restated.plugins) ? restated.plugins : [])
      .find((row) => row?.id === MARKER_ROW_ID);
    if (markerRow === undefined) {
      return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：已确认配置缺代内标记行${tail} [restore-marker-missing]` };
    }
    markerRow.config = { ...(markerRow.config ?? {}), attempt: restoreAttempt };
    if (disposed) return { status: 'restore-failed', diagnostic: `${cause}；恢复未执行：声明已卸载 [restore-aborted-unload]` };
    const expected = expectationsOf(restated, markerRow.config);
    // 六轮①：恢复注册绑定**父尝试**（activeAttempt 对照才成立）——标记行仍用
    // 独立 `:restore` 尝试身份；否则迟到应答的复核永远排不上（注册 attempt ≠
    // activeAttempt ⇒ lateConfirm 不触发）。
    const result = await registerDocument(restated, attempt);
    if (result.aborted === true) {
      return { status: 'restore-failed', diagnostic: `${cause}；恢复中止：声明已卸载 [restore-aborted-unload]` };
    }
    if (result.soft === true) {
      return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：${result.error}${tail}` };
    }
    if (result.timeout === true) {
      // 恢复注册观察超时：迟到应答后在队列内复核；当前如实「恢复未确认」。
      lateConfirm = async () => {
        lateConfirm = null;
        if (disposed || activeAttempt !== attempt) return;
        let verified = await confirmGeneration(expected);
        if (disposed) return;
        // 九轮补充①（6fcd2827 八轮终审）：恢复路径同样消费判据指纹——证据检查
        // 与发布之间隔着 finally 的租约释放 await，期间退化（失败/撤销到达）的
        // 代不得写 restored/重链。
        if (verified.ok && verified.checkedFingerprint !== undefined
          && ledgerFingerprint() !== verified.checkedFingerprint) {
          const lateProblem = agentEvidenceProblem(expected);
          if (lateProblem !== null) {
            verified = { ok: false, kind: 'unknown',
              reason: `agent evidence degraded during release await: ${lateProblem}` };
          }
        }
        // 七轮补①：await 后按**活快照/凭证**重核（与切换分支同口径）——过期
        // 尝试不写旧失败（较新修订的求值接管状态面）。
        if (isCurrent !== null && !isCurrent()) return;
        const restored = verified.ok
          ? { status: 'restored', diagnostic: cause }
          : verified.kind === 'mismatch'
            ? { status: 'restore-failed', diagnostic: `${cause}；恢复读回未证实：${verified.reason}${tail}` }
            : { status: 'restore-unconfirmed', diagnostic: `${cause}；恢复读回未完成：${verified.reason}` };
        if (verified.ok) {
          // 七轮①：经读回证实的恢复代重链「实际确认过的在册注册」——后续同
          // 组合快径对它成立；未证实/失败的克隆绝不重链（不因摘要相同转
          // confirmed）。confirmedRevision 不动（恢复目标就是原已确认修订）。
          confirmedDefinition = restated;
          confirmedSlot = slot;
          // 十轮复审 P2：在册代标记身份随恢复重链更新（恢复代标记带 :restore）。
          confirmedGenerationAttempt = markerConfigOf(slot.definition)?.attempt ?? null;
        }
        // 八轮新①（6ff825a6 终审）：迟到恢复的发布由调用方口径承担——切换/失配
        // 路径记 failed＋restore；trial-gap 维护路径记 unconfirmed＋restore（凭证
        // 缺失不是失败）。
        if (publishLate !== null) {
          publishLate(restored);
          return;
        }
        latest = { ...latest, terminal: true };
        writeStatus(attempt, { ...context, status: 'failed', diagnostic: restored.diagnostic, restore: restored });
      };
      return { status: 'restore-unconfirmed', diagnostic: `${cause}；恢复注册观察超时——迟到应答后复核${tail} [restore-observation-timeout]` };
    }
    if (!result.ok) {
      return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：${result.error}${tail}` };
    }
    // 九轮补充①：同步验证点同样消费判据指纹（与迟到复核同口径）。
    let verified = await confirmGeneration(expected);
    if (verified.ok && verified.checkedFingerprint !== undefined
      && ledgerFingerprint() !== verified.checkedFingerprint) {
      const lateProblem = agentEvidenceProblem(expected);
      if (lateProblem !== null) {
        verified = { ok: false, kind: 'unknown',
          reason: `agent evidence degraded during release await: ${lateProblem}` };
      }
    }
    if (verified.ok) {
      // 七轮①：恢复经读回证实 ⇒ 恢复代成为「实际确认过的在册注册」。
      confirmedDefinition = restated;
      confirmedSlot = slot;
      return { status: 'restored', diagnostic: cause };
    }
    if (verified.kind === 'mismatch') {
      return { status: 'restore-failed', diagnostic: `${cause}；恢复读回未证实：${verified.reason}${tail}` };
    }
    return { status: 'restore-unconfirmed', diagnostic: `${cause}；恢复读回未完成：${verified.reason}` };
  };

  /** 装载步：注册基线＋读回确认；启动已有选择 ⇒ 紧接按分阶段协议求值。 */
  const initCycle = async () => {
    const attempt = `${epoch}:init`;
    activeAttempt = attempt;
    const base = { savedRevision: latest.revision, digest: latest.digest };
    const synth = synthesizeDefinition(baseline, undefined, { attempt, presetId, savedRevision: 0, denyTools: [] });
    if (!synth.ok) {
      latest = { ...latest, terminal: true };
      writeStatus(attempt, { ...base, status: 'failed', diagnostic: `baseline rejected: ${synth.problem} [baseline-rejected]` });
      return;
    }
    const expected = expectationsOf(synth.definition, markerConfigOf(synth.definition));
    const settleBaseline = async () => {
      lateConfirm = null;
      if (disposed || activeAttempt !== attempt) return;
      const verified = await confirmGeneration(expected);
      if (disposed) return;
      if (verified.ok) {
        confirmedDefinition = synth.definition;
        confirmedSlot = slot; // 七轮①：基线确认＝实际在册且健康的定义
        confirmedRevision = 0;
        confirmedGenerationAttempt = markerConfigOf(synth.definition)?.attempt ?? null;
        if (latest.revision > 0 && latest.terminal !== true) {
          // 启动已有保存选择：基线确认不单独落「已确认」（修订按实际绑定的代记），
          // 直接按分阶段协议求值（修订 1 已计）。
          await stageChoices();
          return;
        }
        latest = { ...latest, terminal: true };
        writeStatus(attempt, { status: 'confirmed', savedRevision: 0, digest: latest.digest,
          generationAttempt: confirmedGenerationAttempt ?? undefined });
        return;
      }
      if (verified.kind === 'mismatch') {
        // 基线代读回明确失配：注销本次注册；没有上一已确认配置可恢复 ⇒ 如实
        // 报告恢复失败，不循环重试。
        await drainSlot();
        if (disposed) return;
        latest = { ...latest, terminal: true };
        writeStatus(attempt, { ...base, status: 'failed',
          diagnostic: `baseline generation not confirmed: ${verified.reason}`,
          restore: { status: 'restore-failed', diagnostic: `恢复失败：无可恢复的已确认配置（新会话可能不可建或无法确认——保持驻留代，恢复后请核对版本并新建） [restore-no-confirmed-config]` } });
        return;
      }
      // 读回超时/读数不可得 ≠ 明确失败：未确认、不触发恢复；修订 0 时保持可重求值。
      latest = { ...latest, terminal: latest.revision === 0 ? false : latest.terminal };
      writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic: `baseline confirmation incomplete: ${verified.reason}` });
    };
    const result = await registerDocument(synth.definition, attempt);
    if (result.aborted === true) return;
    if (result.soft === true) {
      writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic: `switch not attempted: ${result.error}` });
      return;
    }
    if (result.timeout === true) {
      lateConfirm = settleBaseline;
      writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic: 'register observation timeout; confirmation follows the late answer [register-observation-timeout]' });
      return;
    }
    if (!result.ok) {
      latest = { ...latest, terminal: true };
      writeStatus(attempt, { ...base, status: 'failed', diagnostic: `register failed: ${result.error}` });
      return;
    }
    await settleBaseline();
  };

  /**
   * 分阶段求值（保存/重通知触发；设计 :988）。摘要与修订已由调用方核对——
   * 这里只推进阶段；每阶段失败/缺口都如实写状态，不冒称。
   */
  const stageChoices = async () => {
    fullEvaluations += 1; // 测试观察面（见 fullEvaluationsForTests）：不参与判定
    const seq = (attemptSeq += 1);
    const attempt = `${epoch}:s${seq}`;
    activeAttempt = attempt;
    const revision = latest.revision;
    const digest = latest.digest;
    // 十轮P1①：本求值服务的保存事件（通知时刻的保存序号）——确认/发布的跨
    // await 重核以它为准（修订号只在求值运行时读摘要，A→B→A 回潮会被它误判）。
    const epochAtStart = saveEpoch;
    const saveStillOurs = () => !disposed && saveEpoch === epochAtStart
      && digestOf(startupChoicesOf(presetId)) === digest;
    const base = { savedRevision: revision, digest };
    const choices = startupChoicesOf(presetId);
    // ① 候选预检（进程内纯计算；不等同独立试装）。
    const synth = synthesizeDefinition(baseline, choices ?? {},
      { attempt, presetId, savedRevision: revision, denyTools: denyToolsOf(choices) });
    const artifactDigest = synth.ok ? artifactDigestOf(synth.definition) : null;
    const identity = { presetId, hostVersion: hostVersionOf(), savedRevision: revision, digest,
      declarationDigest, baseConfigDigest, artifactDigest, previousConfirmedRevision: confirmedRevision };
    recordCandidate(presetId, identity);
    const unconfirmed = (diagnostic) => {
      if (disposed) return;
      latest = { ...latest, terminal: false };
      writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic });
    };
    if (!synth.ok) {
      latest = { ...latest, terminal: true };
      writeStatus(attempt, { ...base, status: 'failed', diagnostic: `candidate rejected: ${synth.problem} [candidate-rejected]` });
      return;
    }
    // 九轮P1①（6fcd2827 八轮终审）：合成 skipped/unmatched 非空＝**已知未应用
    // 项**（如已存 office_convert 的 !!js Office 行被跳过⇒产物同当前基线）——
    // 快径与正式路径同口径：不得 confirmed/appliedRevision（页面不冒「新会话
    // 将使用更新后的工具与插件」），发 unconfirmed＋[skipped-unmatched] 列项。
    const partialItems = [
      ...(Array.isArray(synth.skipped) ? synth.skipped : []),
      ...(Array.isArray(synth.unmatched)
        ? synth.unmatched.map((ref) => ({ ref, reason: 'unmatched' })) : [])
    ];
    const refLabel = (ref) => (typeof ref === 'string' ? ref
      : [ref?.group, ref?.id, ref?.tool].filter((part) => part !== undefined).join('/')
        || JSON.stringify(ref));
    const partialProblem = partialItems.length > 0
      ? `candidate has known-unapplied items: ${partialItems
        .map((item) => `${refLabel(item.ref)} (${item.reason})`).join('; ')} [skipped-unmatched]`
      : null;
    // 候选就是上一已确认组合（撤销停用回到已确认形态——同组合判定不含
    // savedRevision，五轮返修③）：不需要新试装；在册代就是它时也不重复换代，
    // 修订按实际绑定记。六轮③：免凭证豁免**只在「同组合＝上一已确认且在册代
    // 就是它」**时成立——slot 指向其他对象（如未确认候选）时，重注回已确认
    // 组合仍是正式切换，须过试装凭证（与 design :1999 裁定一致）。
    const sameAsConfirmed = confirmedDefinition !== null && artifactDigestOf(confirmedDefinition) === artifactDigest;
    // 七轮①＋6ff825a6 反例：按「实际确认过的在册注册」核对——slot 必须**就是**
    // confirmedSlot（对象身份），且同 ID＋同产物摘要。恢复未确认（悬置/失败）的
    // 克隆绝不因产物摘要相同转 confirmed/appliedRevision。
    const confirmedInRoster = sameAsConfirmed && slot !== null && slot === confirmedSlot
      && slot.definition?.id === confirmedDefinition.id
      && artifactDigestOf(slot.definition) === artifactDigest;
    // 九轮P1②：**当前部分注册**（session-restricted 代）的快径识别——对象身份
    // 对照 activePartialRegistration（部分代不进 confirmedSlot——恢复目标与凭证
    // 绑定保持最近整组确认）。
    const partialInRoster = activePartialRegistration !== null && slot !== null
      && slot === activePartialRegistration
      && artifactDigestOf(slot.definition) === artifactDigest;
    if (confirmedInRoster || partialInRoster) {
      // 九轮P1①：已知未应用项在册 ⇒ 快径同样不得 confirmed/appliedRevision。
      if (partialProblem !== null) {
        unconfirmed(partialProblem);
        return;
      }
      // 七轮补①（6ff825a6）：已确认代收到restrict 登记表证据变化（Agent 失败/撤销）须重核
      // ——证据退化 ⇒ 降级 unconfirmed＋诊断，不维持正式 confirmed（恢复证据 ⇒
      // 快径重新确认）。指纹去重由 settingsCycle 承担（无关写入不重排）。
      const slotMarkerConfig = markerConfigOf(slot.definition);
      const degraded = slotMarkerConfig !== null
        ? agentEvidenceProblem(expectationsOf(slot.definition, slotMarkerConfig)) : 'marker row unreadable [marker-unreadable]';
      if (degraded !== null) {
        latest = { ...latest, terminal: false };
        writeStatus(attempt, { ...base, status: 'unconfirmed',
          diagnostic: `confirmed composition agent evidence degraded: ${degraded}` });
        return;
      }
      if (Array.isArray(slotMarkerConfig?.denyTools) && slotMarkerConfig.denyTools.length > 0) {
        // 八轮P1①：deny 组合的快径同样只发逐会话事实状态（不发 confirmed/
        // appliedRevision——与切换路径同口径）。
        latest = { ...latest, terminal: true };
        writeStatus(attempt, { ...base, status: 'session-restricted',
          diagnostic: 'single-tool stops verified per session only; whole-group effect unprovable on dispatch faces [session-restricted]' });
        return;
      }
      if (partialInRoster) {
        // 防御：无 deny、无 skipped 的部分注册不该存在——如实退回未确认。
        unconfirmed('partial registration without session-level stops [partial-inconsistent]');
        return;
      }
      latest = { ...latest, terminal: true };
      // 十轮复审 P2（十一轮并入）：confirmed 记录带**在册代标记身份**
      //（generationAttempt——RPC 整组确认检查与快径/就地确认/恢复各路径的求值序号无关）。
      confirmedGenerationAttempt = slotMarkerConfig?.attempt ?? null;
      writeStatus(attempt, { ...base, status: 'confirmed', appliedRevision: revision,
        generationAttempt: confirmedGenerationAttempt ?? undefined });
      return;
    }
    const expected = expectationsOf(synth.definition, markerConfigOf(synth.definition));
    // ② 试装凭证核对（独立试装由验收侧受控工具完成并签署；运行时只核签、核身份）。
    // 五轮返修③：base 候选（清空选择/关总开关）同样要过凭证——撤旧重注就是
    // 正式切换（设计 :989/:1999「正式切换均过凭证」）；唯一豁免是同组合＝
    // 上一已确认配置**且在册代就是它**（上方分支，不产生新注册）。
    const trialRequired = !confirmedInRoster;
    const trial = trialRequired ? trialCredentialVerdict(presetId, identity) : { ok: true };
    // 跨 await 重核：卸载/尝试身份 + **最新实际快照** + 凭证 + 决定绑定（不经 latest 间接自证）。
    // 八轮补①（TDZ）：在所有使用分支（含下方凭证缺口的 trial-gap 维护）之前
    // 定义——此前 trial-gap 的惰性引用捕获到永未初始化的绑定，触发即
    // ReferenceError。
    const stillCurrent = () => {
      if (disposed || activeAttempt !== attempt) return false;
      // 九轮补充②：摘要相等≠同一保存事件（A→B→A）——按活快照**修订号**绑定
      //（latest.revision 变化＝新保存事件，即使摘要回到本组合）。十轮P1①：
      // 修订号只在求值运行时才读摘要——B→A₂ 均落在本求值的 await 窗口内时
      // 修订号尚未前进，追加**通知时刻的保存序号**比对（saveEpoch）。
      if (latest.revision !== revision) return false;
      if (saveEpoch !== epochAtStart) return false;
      if (digestOf(startupChoicesOf(presetId)) !== digest) return false;
      if (windowBindingDecision.state !== 'resolved-accept') return false;
      return !trialRequired || trialCredentialVerdict(presetId, identity).ok;
    };
    // 八轮新①（6ff825a6 终审）：trial-gap **维护路径**的迟到恢复发布判据——不
    // 以凭证为前置条件（该分支本就是凭证缺失触发的维护）；独立核「维护结果/活
    // 保存」：本次维护所服务的保存是否仍是当前保存。九轮补充②：同样按修订号
    // 绑定（摘要回潮不算仍在服务）。
    const maintenanceStillCurrent = () => {
      if (disposed || activeAttempt !== attempt) return false;
      if (latest.revision !== revision) return false;
      // 十轮P1①：同上——维护路径的迟到发布同样以通知时刻保存序号为准。
      if (saveEpoch !== epochAtStart) return false;
      return digestOf(startupChoicesOf(presetId)) === digest;
    };
    // 九轮补充①：trial-gap 同步返回跨 drain/restore 的 await 后不能只检 disposed
    //——活保存已再变时不发布过期 B（较新求值接管状态面）。十轮P1①：追加保存
    // 序号比对（A→B→A 回潮不冒充仍在服务）。
    const liveSaveStillOurs = () => !disposed && latest.revision === revision
      && saveEpoch === epochAtStart
      && digestOf(startupChoicesOf(presetId)) === digest;
    if (!trial.ok) {
      // 六轮②：凭证缺口照常落未确认——但名册里不得滞留**过期候选**（被超越
      // 尝试留下的在册代：既不是当前候选组合、也不是上一已确认组合）——先清
      // 理并恢复上一已确认组合（可用性维护；无已确认配置时如实记恢复失败，
      // 不冒报）。当前候选自己的在册代（等待凭证的分阶段状态）不动。
      if (slot !== null && artifactDigestOf(slot.definition) !== artifactDigest
        && (confirmedDefinition === null || artifactDigestOf(slot.definition) !== artifactDigestOf(confirmedDefinition))) {
        const staleAttempt = slot.attempt;
        // 七轮补③：先等 drain 完成——在册注册仍在途 ⇒ 不抢注（slot busy）、清理
        // 延后如实上报。
        const drainedStale = await drainSlot();
        if (disposed) return;
        if (drainedStale.pending === true) {
          // 九轮补充①：跨 drain 的 await 后按活保存重核再发布（不短暂发布过期 B）。
          if (liveSaveStillOurs()) {
            unconfirmed(`独立试装证据未核证 [${trial.reason}]——过期候选 ${String(staleAttempt)} 的在册注册仍在途，清理延后 [stale-cleanup-pending]`);
          }
          return;
        }
        // 八轮新①：晚恢复按活保存独立重核（凭证失效不是维护发布的放行条件）；迟到
        // 复核的发布走**维护口径**（unconfirmed＋restore——凭证缺失不是失败）。
        const restored = await restoreConfirmed(attempt, `candidate superseded while trial evidence missing [${trial.reason}]`, base,
          maintenanceStillCurrent, (late) => {
            latest = { ...latest, terminal: false };
            writeStatus(attempt, { ...base, status: 'unconfirmed',
              diagnostic: `独立试装证据未核证 [${trial.reason}]——正式切换不进行；由验收侧受控试装工具提交凭证后重求值`,
              restore: late });
          });
        warn(`token 停用：清理过期候选 ${String(staleAttempt)} 并恢复上一已确认组合（${restored.status}）`);
        // 七轮补③：restore 结果按 restore.status 如实随状态面（失败/未确认不被
        // 缺凭证诊断覆盖；恢复成功则只报缺凭证）。九轮补充①：跨 await 后按活
        // 保存（修订号＋摘要）重核——不短暂发布过期 B。
        if (restored.status !== 'restored') {
          if (!liveSaveStillOurs()) return;
          latest = { ...latest, terminal: false };
          writeStatus(attempt, { ...base, status: 'unconfirmed',
            diagnostic: `独立试装证据未核证 [${trial.reason}]——正式切换不进行；由验收侧受控试装工具提交凭证后重求值`,
            restore: restored });
          return;
        }
      }
      if (!liveSaveStillOurs()) return;
      unconfirmed(`独立试装证据未核证 [${trial.reason}]——正式切换不进行；由验收侧受控试装工具提交凭证后重求值`);
      return;
    }
    // ③ 绑定窗口决定（需求方 2026-11-23 裁定：接受窗口风险；缺省即 resolved-accept）。
    if (windowBindingDecision.state === 'undecided') {
      latest = { ...latest, terminal: false };
      writeStatus(attempt, { ...base, status: 'pending-decision', diagnostic: '候选已通过独立试装核对；正式切换等待绑定窗口专项决定 [decision-pending]' });
      return;
    }
    const failedWith = (restored) => {
      if (disposed) return;
      latest = { ...latest, terminal: true };
      writeStatus(attempt, { ...base, status: 'failed', diagnostic: restored.diagnostic, restore: restored });
    };
    // 读回确认后的处置（正常路径与迟到复核共用；只在队列内运行）。六轮②：
    // 可带参数——对在册代（同组合复确认）读回时用其标记行身份；七轮①：
    // `confirmedArtifact`＝本次确认的**实际对象**（快径切换＝synth.definition
    //（已注册）；就地复确认＝slot.definition（在册代））——confirmedDefinition/
    // confirmedSlot 只记实际注册且经读回（含健康）证实的定义。
    const settleSwitch = async (confirmExpected = expected, confirmedArtifact = synth.definition) => {
      lateConfirm = null;
      if (disposed || activeAttempt !== attempt) return;
      const verified = await confirmGeneration(confirmExpected);
      if (disposed) return;
      if (verified.ok) {
        if (!stillCurrent()) {
          // 读回期间快照/凭证/决定变化（五轮⑤＋六轮①）：清理与恢复分开——刚注册
          // 的健康候选不滞留名册，恢复上一已确认组合；旧结论不写给新修订（较新
          // 修订的求值随后接管）。同组合＝在册代就是上一已确认（无需恢复写）；
          // 异组合先 drainSlot 等在册释放再恢复（六轮①：不 drain 即撞 slot
          // busy，恢复必然失败）；诊断按 restore.status 如实（恢复失败/延后不
          // 写 restored）。
          let restored;
          if (confirmedDefinition !== null && artifactDigestOf(confirmedDefinition) === artifactDigest) {
            restored = { status: 'restored', diagnostic: 'candidate matches the confirmed composition' };
          } else {
            const drained = await drainSlot();
            if (disposed || activeAttempt !== attempt) return;
            if (drained.pending === true) {
              restored = { status: 'restore-unconfirmed',
                diagnostic: 'confirmation overtaken by a newer snapshot or credential; restore deferred: previous registration still pending [apply-superseded-restore-pending]' };
            } else {
              restored = await restoreConfirmed(attempt, 'confirmation overtaken by a newer snapshot or credential [apply-superseded]', base, stillCurrent);
            }
          }
          // 七轮补②（6ff825a6）：发布判据改**活快照摘要**（修订口径）——快照已
          // 前进到其他组合时不写旧结论（较新求值接管状态面）；快照回到本组合
          // （用户改回）时如实发布被超越＋已恢复。九轮补充②：摘要相等≠同一保存
          // 事件（A→B→A）——追加**修订号**绑定（latest.revision 变化＝新保存事件，
          // 即使摘要回到本组合）。十轮P1①：追加**通知时刻保存序号**——两次保存
          // 都落在本确认的 await 窗口内（修订号尚未前进）时同样不得发布。
          if (disposed || latest.revision !== revision
            || saveEpoch !== epochAtStart
            || digestOf(startupChoicesOf(presetId)) !== digest) return;
          latest = { ...latest, terminal: false };
          writeStatus(attempt, { ...base, status: 'unconfirmed',
            diagnostic: restored.status === 'restored'
              ? 'confirmation overtaken by a newer snapshot or credential; previous confirmed composition restored [apply-superseded-restored]'
              : restored.diagnostic,
            restore: restored });
          return;
        }
        // 九轮P1①：已知未应用项 ⇒ 正式路径同样不得 confirmed——如实 unconfirmed
        // ＋[skipped-unmatched] 列项（appliedRevision 不发布）。
        if (partialProblem !== null) {
          activePartialRegistration = slot;
          latest = { ...latest, terminal: false };
          writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic: partialProblem });
          return;
        }
        // 八轮P1②（6ff825a6 终审）：发布前重核restrict 登记表——Agent 证据检查（取样于
        // confirmGeneration :539）与发布之间隔着 finally 的租约释放 await，期间
        // 到达的失败/撤销不得被已过期的检查放行：判据指纹不同 ⇒ 重跑判据。
        if (verified.checkedFingerprint !== undefined
          && ledgerFingerprint() !== verified.checkedFingerprint) {
          const lateProblem = agentEvidenceProblem(confirmExpected);
          if (lateProblem !== null) {
            latest = { ...latest, terminal: false };
            writeStatus(attempt, { ...base, status: 'unconfirmed',
              diagnostic: `confirmed composition agent evidence degraded: ${lateProblem}` });
            return;
          }
        }
        if (Array.isArray(confirmExpected?.denyTools) && confirmExpected.denyTools.length > 0) {
          // 八轮P1①（需求 :436/:440＋design :1013「三处均验证/部分不冒充整体」）：
          // deny 候选只证会话层——dispatch 面（Native/PTC）不可证 ⇒ 不发
          // confirmed/appliedRevision，保留**逐会话事实**状态 session-restricted；
          // 整组确认不冒称（已接受的只是绑定窗口风险）。九轮P1②：部分代只记
          // activePartialRegistration——不覆盖 confirmedDefinition/confirmedSlot/
          // confirmedRevision（恢复目标与凭证 previousConfirmedRevision 绑定同取
          // 最近**整组**确认）。
          activePartialRegistration = slot;
          latest = { ...latest, terminal: true };
          writeStatus(attempt, { ...base, status: 'session-restricted',
            diagnostic: 'single-tool stops verified per session only; whole-group effect unprovable on dispatch faces [session-restricted]' });
          return;
        }
        confirmedDefinition = confirmedArtifact;
        confirmedSlot = slot;
        confirmedRevision = revision;
        // 十轮复审 P2（十一轮并入）：在册代标记身份随整组确认写入（快径切换＝
        // synth.definition〔已注册〕；就地复确认＝slot.definition〔在册代〕——
        // 求值序号 attempt 不入 RPC 整组确认检查）。
        confirmedGenerationAttempt = markerConfigOf(confirmedArtifact)?.attempt ?? null;
        latest = { ...latest, terminal: true };
        writeStatus(attempt, { ...base, status: 'confirmed', appliedRevision: revision,
          generationAttempt: confirmedGenerationAttempt ?? undefined });
        return;
      }
      if (verified.kind !== 'mismatch') {
        // 超时/读数不可得 ≠ 明确失败：未确认，不触发恢复。
        unconfirmed(`confirmation incomplete: ${verified.reason}`);
        return;
      }
      // 明确失败：先注销本次失败注册（只清自身）。六轮②：**维护可用性与发布
      // 分离**——drain 后无论是否 stillCurrent，先恢复上一已确认基线（名册不
      // 空窗；无已确认配置时如实记恢复失败）；过期尝试不发布旧失败（新修订的
      // 求值随后接管注册面与状态面），仍当前才如实记失败。发布判据用
      // stillCurrent（活快照/凭证/决定）——同队列内 activeAttempt 不足以识别
      // 等待期间到达的新保存（六轮②）。
      await drainSlot();
      if (disposed) return;
      const restored = await restoreConfirmed(attempt, `apply failed: ${verified.reason}`, base, stillCurrent);
      if (disposed || !stillCurrent()) return;
      failedWith(restored);
    };
    // ④ 正式切换：先撤旧（在途则有界等应答——入册先于应答）后同 ID 注册。
    // 六轮②：在册代已是本候选同组合（此前未确认——如缺 Agent 绑定证据）⇒
    // **不撤下重注**：直接对在册代读回确认（无关设置变更/restrict 登记表通知到达触发的重求值
    // 不反复换代）。七轮①：就地复确认的确认对象＝**实际在册代**（slot.
    // definition——synth.definition 从未注册，不得作为 confirmed 记录）。
    if (slot !== null && artifactDigestOf(slot.definition) === artifactDigest) {
      const slotMarker = markerConfigOf(slot.definition);
      if (slotMarker !== null) {
        await settleSwitch(expectationsOf(slot.definition, slotMarker), slot.definition);
        return;
      }
    }
    // 十轮P1②（双审九轮终审）：切换开始（排空在册旧代之前）即把应用状态降为
    // unconfirmed——新代读回确认前，旧代的 confirmed 不代表新代整组（新 deny 代
    // 在册、restrict 登记表已有记录而读回悬置时，RPC/设置页不得用旧确认给新代目录放行 stopped
    // 或返回旧确认）。
    writeStatus(attempt, { ...base, status: 'unconfirmed',
      diagnostic: 'formal switch in progress; previous whole-group confirmation does not speak for the incoming generation [switch-in-flight]' });
    const drained = await drainSlot();
    if (drained.pending === true) {
      unconfirmed('previous registration still pending; switch not attempted [previous-registration-pending]');
      return;
    }
    if (disposed) return; // 卸载：不发起恢复注册
    if (!stillCurrent()) {
      // 撤旧后尝试已作废（快照/凭证/决定在等待期间变化）：恢复上一已确认配置
      // 一次，不留下空窗；较新修订由其求值接管。
      const restored = await restoreConfirmed(attempt, 'switch aborted before registration [apply-aborted-superseded]', base, stillCurrent);
      if (disposed) return;
      // 十轮P2③（双审九轮终审）：恢复 await 后不能只检 disposed——活保存已再变
      // 时不发布过期结论（较新求值接管状态面；与 :955 发布判据同口径）。
      if (latest.revision !== revision
        || saveEpoch !== epochAtStart
        || digestOf(startupChoicesOf(presetId)) !== digest) return;
      writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic: restored.diagnostic, restore: restored });
      return;
    }
    const result = await registerDocument(synth.definition, attempt);
    if (result.aborted === true) return;
    if (result.soft === true) {
      unconfirmed(`switch not attempted: ${result.error}`);
      return;
    }
    if (result.timeout === true) {
      lateConfirm = settleSwitch; // 迟到应答后在队列内复核（队列外不恢复/切换）
      unconfirmed('switch register observation timeout; confirmation follows the late answer [register-observation-timeout]');
      return;
    }
    if (!result.ok) {
      // 注册被拒（未入册，无自身副作用可清）。六轮②：撤旧已发生——无论是否
      // stillCurrent 先恢复上一已确认（名册不空窗），过期尝试不发布旧失败
      // （发布判据用活快照 stillCurrent，不用 activeAttempt——同队列不足以识
      // 别等待期间的新保存）。
      const restored = await restoreConfirmed(attempt, `apply failed: ${result.error}`, base, stillCurrent);
      if (disposed || !stillCurrent()) return;
      failedWith(restored);
      return;
    }
    await settleSwitch();
  };

  /**
   * 设置步（串行队列内）：停用选择摘要变化 ⇒ 修订递增并重新分阶段求值；摘要
   * 不变且已终态（confirmed/failed）⇒ 无事发生；摘要不变但未终态（试装缺口/
   * 决定未定/超时）⇒ 重求值（凭证到达后经 trial RPC 的通知驱动），不递增修订。
   * 七轮⑤＋补①（6ff825a6）：同摘要终态**不再无条件跳过**——restrict 登记表证据变化（Agent
   * 失败/撤销/到达）也要重核（已确认代可能须降级、同组合在册候选可就地复确
   * 认）。指纹按预设/代过滤（只计当前在册代 attempt 的记录）＋内容合并去重：
   * 无关写入（他预设/他代/同内容重复事件）不重排完整求值。
   */
  const ledgerFingerprint = () => {
    if (slot === null) return 'no-slot';
    const markerConfig = markerConfigOf(slot.definition);
    if (markerConfig === null) return 'no-marker';
    const rows = [...restrictLedger.values()]
      .filter((record) => record?.presetId === presetId && record.attempt === markerConfig.attempt)
      .map((record) => JSON.stringify([
        record.sessionId ?? null, record.failed === true,
        Array.isArray(record.applied) ? [...record.applied].sort() : null
      ]))
      .sort();
    return JSON.stringify([markerConfig.attempt, rows]);
  };
  const settingsCycle = async () => {
    if (disposed) return;
    // 十一轮补充②：先消费提交生效队列（设置广播迟到/失败时，restrict 登记表触发的求值也能
    // 看见已提交生效的保存事件——保存身份以提交生效为准，不依赖广播到达）。
    consumeLandedSaves();
    const digest = digestOf(startupChoicesOf(presetId));
    const fingerprint = ledgerFingerprint();
    if (digest === latest.digest && latest.terminal === true && fingerprint === lastLedgerFingerprint
      && saveEpoch === lastEvaluatedEpoch) return;
    // 十轮P1①：修订号递增的判据追加 saveEpoch——A→B→A 回潮（两次保存都在上一
    // 求值的 await 窗口内通知、执行被合并）按通知时刻的保存身份识别为**新保存
    // 事件**（摘要回到旧值不吞掉中间那次保存）。
    if (digest !== latest.digest || saveEpoch !== lastEvaluatedEpoch) {
      latest = { revision: latest.revision + 1, digest, terminal: false };
    }
    lastEvaluatedEpoch = saveEpoch;
    await stageChoices();
    // 求值后记录**落定态**的指纹——切换/恢复换代不是restrict 登记表变化，不得因 attempt
    // 变化把刚落定的终态再掀起重求值（七轮⑤：去重锚在落定态，不在发起态）。
    lastLedgerFingerprint = ledgerFingerprint();
  };

  const schedule = (step) => {
    queue = queue
      .then(step)
      .catch((error) => { warn(`apply failed: ${oneLine(error)}`); });
    return queue;
  };
  // 九轮补充②：按代合并连续设置/restrict 登记表通知——已有待运行的求值时不重复排队
  //（队列串行，运行中的求值自然读到最新restrict 登记表与快照；连续 notify 不放大成整轮
  // 求值次数）。
  const scheduleSettingsCycle = () => {
    if (stageQueued) return queue;
    stageQueued = true;
    return schedule(() => { stageQueued = false; return settingsCycle(); });
  };

  /** 冷启动后到快照的有界重读（加速路径——提交生效事件已是主触发器；见模块头）。 */
  const stopWatch = () => {
    if (watchTimer !== null) {
      clearTimeout(watchTimer);
      watchTimer = null;
    }
  };
  const startLateSnapshotWatch = () => {
    if (!snapshotAbsentAtLoad) return;
    let index = 0;
    const tick = () => {
      watchTimer = null;
      if (disposed) return;
      if (snapshotPresent()) {
        // 十轮P1①→十一轮补充②：迟到快照**提交生效时**已由 onSnapshotLanded 记账
        //（同口径：提交生效＝保存事件）——此处只需消费并排队。走 scheduleSettingsCycle
        //（按代合并，P2·71e656ec）：提交生效监听已排过队时不补第二路（修前此处
        // 直接 schedule 绕过合并 ⇒ 同保存身份双重完整求值）。
        consumeLandedSaves();
        scheduleSettingsCycle();
        return;
      }
      if (index >= lateSnapshotBackoffMs.length) return;
      watchTimer = setTimeout(tick, lateSnapshotBackoffMs[index]);
      watchTimer.unref?.();
      index += 1;
    };
    watchTimer = setTimeout(tick, lateSnapshotBackoffMs[0]);
    watchTimer.unref?.();
    index = 1;
  };

  const off = onSettingsChanged(() => {
    // 十轮P1①→十一轮补充②：保存身份在快照**提交生效时刻**固定（提交生效队列各记一
    // 条；通知/排队会被合并，但提交生效身份不受合并影响）——此处消费队列再排队。
    consumeLandedSaves();
    scheduleSettingsCycle();
  });
  // 六轮返修②＋七轮⑤：Agent 绑定证据（restrict 登记表写入/回收——marker 首挂与 host
  // 对账写点均发通知）到达即重求值——同组合在册候选走就地复确认（不撤下重
  // 注）；已确认代证据退化时降级。去重/按代过滤由 settingsCycle 的指纹承担
  // （无关写入与同内容重复事件不重排完整求值）。
  const offLedger = onRestrictLedgerChanged(() => { scheduleSettingsCycle(); });
  const ready = schedule(initCycle);
  startLateSnapshotWatch();

  return {
    ready,
    /** 测试／宿主半边可点发一次重算（同串行队列）。 */
    reapply: () => schedule(settingsCycle),
    dispose: async () => {
      disposed = true;
      activeAttempt = null;
      lateConfirm = null;
      stopWatch();
      try { off(); } catch { /* 注销失败不阻断 */ }
      try { offLedger(); } catch { /* 注销失败不阻断 */ }
      try { offLandedSaves(); } catch { /* 注销失败不阻断 */ }
      // 先排空队列（装载注册是最长步骤；有界观察保证退出）。
      try { await queue; } catch { /* 队列异常已由 schedule 吸收 */ }
      // 卸载不发起恢复注册；只排空自己的在册注册——入册先于应答，在途注册
      // 有界等应答（最多两个观察预算），仍无应答则迟到处置就地释放。
      let drained = await drainSlot();
      if (drained.pending === true) drained = await drainSlot();
    }
  };
}

/**
 * 私有预设声明行（与宿主 AgentPreset 同形态）：装载克隆基线并承担注册→
 * 读回确认→分阶段应用→确认/恢复的生命周期；卸载即注销并撤销本包规则，
 * 不写宿主或自建组合。
 */
export class PresetAssembly {
  static inject = ['agentPresets'];
  /** 与宿主 AgentPreset 同款组键：loader 对本行 config 不做插值（表达式保留给子行自己的装载期求值）。 */
  static [Symbol.for('cordis.group')] = true;
  static Config = z.object({
    id: z.string().required(),
    name: z.string(),
    description: z.string(),
    order: z.number(),
    plugins: z.array(z.any()).required()
  });

  /**
   * @param {object} ctx - 本行装载上下文（profile 层）。
   * @param {object} config - 声明行完整配置（基线；本入口只读克隆，不回写）。
   */
  constructor(ctx, config) {
    this.ctx = ctx;
    this.config = config;
  }

  async *[Service.init]() {
    const owner = createAssemblyOwner(this.ctx, this.config);
    await owner.ready;
    yield () => owner.dispose();
  }
}

export default PresetAssembly;
