/**
 * 目标继续（`async_goal` 行，需求 §3.5；设计 §3.7 v2 定稿）。
 *
 * 本行是 bundle 补丁里的**独立接线行**（`toolName: async_goal`）：不注册任何
 * 全局工具，只对资格与授权齐备的**顶层 Agent 作用域**装配一个
 * `async_goal` 工具、一段目标继续指引与一个组稿期守卫变量；顶层（宿主根
 * 名册）、资格、授权或宿主组合任一不成立时零可见（工具、指引均不在），旧
 * 调用一律拒绝。已登记工具定义的说明与参数说明在组稿期随 `agentLang` 切换。
 *
 * 三项前置条件（设计 §3.7.1）：
 * 1. **资格**：Agent ctx 的作用域链上存在**官方** `dsh-tool-goal` 行（同一
 *    ToolRuntime、可证提供者链、名册视图逐项一致、组合目录交叉印证、
 *    native 模式）且本行能取到官方模块实例——任何一跳失败＝不合资格。
 * 2. **授权**：设置 `agentManageGoal` 为 true 且设置读取无降级；关闭或读取
 *    不可确认（快照缺席／降级＝当前值合法性不明）＝授权不成立，不让旧
 *    真值接管（设计 §3.7.2）。
 * 3. **组合安全**：`internal/dispatch` 枢纽的监听者全部可枚举为「本行自有的
 *    置检监听」或「Agent ctx 上的 global 声明」——出现任何其他监听者
 *    （含未证名的写前审查）即组合不可证安全，隐藏工具并拒绝调用。
 *
 * 写入路径（设计 §3.7.4）：同一同步段内「结构上捕获官方 goals 服务对象 →
 * 登记待写 → 调 `goals.resume`」，`internal/dispatch` 在 `log.push` 前同步
 * 流经本行的置检监听；监听者对待写目标做活体复核，复核不过即抛错阻断
 * 写入——三层「不写外部可观察状态」检查中的第三层（写前窗口置检）。
 *
 * 失败事实分开报告（设计 §3.7.3）：不在可继续状态／无新回合／授权无法
 * 确认／修订冲突／转换拒绝／服务不可用各有独立词典键，不互相冒充；任何
 * 失败都不自动重试、不自动改调原生 `update_goal`。
 *
 * 操作者一侧的诊断（logger）与开发期断言用英文短句，模型可见文案一律经
 * `lib/text.js` 的词典键（见 tools/check-model-text.mjs 的分层判据）。
 *
 * 候选供给检查（设计 §3.7.4「逐组合处置」，022 同款口径、裁定 a）：逐组合表
 * 全行「未证（U）＋不启用」——S11（派发凭据）、S12（权威定型）、S13（提交点
 * 持续许可）三项宿主前置均未实现，候选供给在生产路径上恒为否。供给为否时
 * `registerForAgent` 入口即阻断（工具、指引段、守卫变量三项登记都不发生，
 * 各补挂通道随之零补挂）；对任何已登记调用（旧代登记残留、他源影子注册）
 * 执行入口第一项即按 `error.goal.combinationUnsupported` 拒写、零宿主写入。
 * 设置开关（§3.5 `agentManageGoal`）只是必要条件：开启不改变供给判定；授权
 * 状态机、设置状态 RPC 与原生三目标工具照常。测试注入口仅供受控翻转验证
 * 供给侧逻辑本身，不构成供给证据；宿主接口实现并经逐组合验收后再换算，
 * 不以版本号硬编码放宽。
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { GOAL_TOOL_NAME, LOG_PREFIX } from './config.js';
import { onSettingsChanged } from './refresh-bus.js';
import {
  readDegraded, readSnapshot, readLiveSettings, readPendingAgentManageGoal
} from './settings.js';
import { t } from './text.js';

/** 官方锚：工具行（apply）、目标服务（class 插件）、作用域工具（scopeOf）。 */
const OFFICIAL_TOOL_GOAL_SPEC = '@deepseek-ai/dsh-tool-goal';
const OFFICIAL_GOAL_SPEC = '@deepseek-ai/dsh-goal';
const OFFICIAL_SCOPE_SPEC = '@deepseek-ai/dsh-scope';
/** 官方原生目标工具名（视图一致性逐项核对的三项）。 */
const NATIVE_GOAL_TOOL_NAMES = ['get_goal', 'create_goal', 'update_goal'];
/** 目标继续指引段与组稿期守卫变量的登记名。 */
const GOAL_SECTION_NAME = 'async-tools:goal-continuation';
const GOAL_VARIABLE_NAME = 'async_goal_admission';

/** 授权状态（§3.7.2）：行装载后由 refreshAuthorization 维护。 */
const AUTH_UNKNOWN = 'unknown';
const AUTH_ENABLED = 'enabled';
const AUTH_DISABLED = 'disabled';

/**
 * 候选供给判定（设计 §3.7.4「逐组合处置」；022 同款口径，裁定 a）：逐组合
 * 表全行「未证（U）＋不启用」，生产路径恒为 false——装配前排除本包公开定义与
 * 指引段贡献，任何已登记调用一律拒写（双保险：旧代登记残留在册或他源影子
 * 注册都不得写入）。开关开启只是必要条件，不改变该判定。
 */
let candidateSupply = false;

/**
 * 测试注入口：翻转候选供给判定（生产路径恒 false——见上；仅受控测试装置使用，
 * 不构成供给证据，设计 §3.7.4「不以离线规格、受控路径代替正例」）。
 * @param {boolean} value - 供给判定。
 * @returns {void}
 */
export function setGoalCandidateSupplyForTests(value) {
  candidateSupply = value === true;
}

/**
 * 浏览器状态流的服务身份（需求 §5.7.4「授权无法确认」行的数据源）。
 * 命名空间同时是失效通知的判别名（`settings/document-updated` 载荷）。
 */
const GOAL_SERVICE_KEY = 'asyncToolsGoal';
const GOAL_NAMESPACE = 'async-tools-goal';

/** 停止锚观察记录：sessionId → { seq, goalId, revision }（§3.7.3 第 2 条）。 */
const disarmObservations = new Map();
/** 行自有置检监听的回调集合（组合安全清单的排除名单）。 */
const checkCallbacks = new Set();
/** 本行接线 ctx 集合（fiber 私有，只有本行代码能在此注册监听——cordis 会包
 * 装回调函数身份，自有监听按注册 ctx 归属）。 */
const wiringContexts = new Set();
/** 写前窗口的待写登记：session → 复核所需的最小事实（§3.7.4）。 */
const pendingWrites = new Map();
/** 官方锚模块导入缓存：installAnchor → Promise<refs|null>。 */
const refsCache = new Map();
/** 逐 Agent 装配登记：agent.id → entry。 */
const agentEntries = new Map();
/** 授权状态流（行级单份；多行装载时共享模块级状态，状态来源同一设置）。 */
let authStatus = AUTH_UNKNOWN;
/** 授权事实单调序：每次状态翻转递增，浏览器状态流与写前复核对账用。 */
let authRevision = 0;
/** 状态流服务世代（每实例自增；随 `state()` 回执带出，旧回执由客户端按自身
 *  的读取序号与注入代际丢弃，不读这个数）。 */
let serviceGenerationCounter = 0;
/** 装配代际（§3.7.3 请求绑定）：资格或授权事实每次变化递增。 */
let generationCounter = 0;

// ─── 授权读取（§3.7.2）────────────────────────────────────────────────────

/**
 * 读当前授权事实（§3.7.2）。写时刻权威口径分三层（失效安全方向＝不可确认）：
 * 1. **在途开关翻转**＝unknown——编辑已进入宿主提交链（候选过
 *    `internal/config` waterfall）但宿主尚未提交生效（写盘＋和解可观察超 9 秒，
 *    盲测 cand-021 缺陷 1）；期间活 Ref 与快照都还是旧值，不能冒充确认值；
 * 2. **活配置现值**（`readLiveSettings`，`lib/settings.js`「写时刻权威读数」）
 *    ——宿主行 fiber.config 现物化，不经事件派发链：提交生效后的值即使快照更新
 *    尚未追上也按现值为准；现值物化失败（合法性不明）＝unknown；
 * 3. 活源缺席（宿主行未装载或与工具行不在同一模块实例）→ 回退缓存快照口径：
 *    快照缺席或降级登记在场一律 unknown，值类型异常同样不可确认。
 * @returns {{status: 'enabled'|'disabled'|'unknown'}} 当前授权状态。
 */
export function readGoalAuthorization() {
  const flip = readPendingAgentManageGoal();
  const live = readLiveSettings();
  const snapshot = readSnapshot();
  if (flip !== undefined) return { status: AUTH_UNKNOWN };
  if (live.ok) {
    const value = live.value.agentManageGoal;
    if (typeof value !== 'boolean') return { status: AUTH_UNKNOWN };
    return { status: value === true ? AUTH_ENABLED : AUTH_DISABLED };
  }
  if (live.reason === 'illegal') return { status: AUTH_UNKNOWN };
  if (snapshot === undefined) return { status: AUTH_UNKNOWN };
  if (readDegraded() !== undefined) return { status: AUTH_UNKNOWN };
  const value = snapshot.agentManageGoal;
  if (typeof value !== 'boolean') return { status: AUTH_UNKNOWN };
  return { status: value === true ? AUTH_ENABLED : AUTH_DISABLED };
}

/** 当前模型侧语言（工具体执行时刻现读；缺快照回英文档）。 */
function currentAgentLang() {
  return readSnapshot()?.agentLang === 'zh' ? 'zh' : 'en';
}

// ─── 官方锚装载（资格链第 1 跳）──────────────────────────────────────────

/**
 * 按 profile 安装锚装载官方模块实例。锚定的 resolve＋`pathToFileURL` 动态
 * import 保证拿到**宿主装载链上的同一实例**（apply 对象身份成立）；锚缺席
 * （非 profile 启动）或任何一跳失败 → null（保守不合资格）。同一锚只装一次，
 * 失败结果同样缓存（缺锚是部署形态，不是瞬时故障）。
 * @param {string} anchor - `ctx.get('profileContext').installAnchor`。
 * @returns {Promise<{toolGoalApply: Function, goalPlugin: Function,
 *   scopeOf: Function, scopeChainOf: Function}|null>} 官方锚，或 null。
 */
function loadOfficialRefs(anchor) {
  const cached = refsCache.get(anchor);
  if (cached !== undefined) return cached;
  const promise = (async () => {
    try {
      const require = createRequire(anchor);
      const resolve = (spec) => pathToFileURL(require.resolve(spec)).href;
      const [toolGoalUrl, goalUrl, scopeUrl] = [
        resolve(OFFICIAL_TOOL_GOAL_SPEC), resolve(OFFICIAL_GOAL_SPEC), resolve(OFFICIAL_SCOPE_SPEC)
      ];
      const [toolGoal, goal, scope] = await Promise.all([import(toolGoalUrl), import(goalUrl), import(scopeUrl)]);
      if (typeof toolGoal?.apply !== 'function') return null;
      if (typeof goal?.GoalService !== 'function') return null;
      if (typeof scope?.scopeOf !== 'function' || typeof scope?.scopeChainOf !== 'function') return null;
      return {
        toolGoalApply: toolGoal.apply,
        goalPlugin: goal.GoalService,
        scopeOf: scope.scopeOf,
        scopeChainOf: scope.scopeChainOf
      };
    } catch {
      return null;
    }
  })();
  refsCache.set(anchor, promise);
  return promise;
}

/** fiber 是否「活着且已落定」：active 状态、无在途迁移、服务快照在场。 */
function isLiveFiber(fiber) {
  return fiber !== null && typeof fiber === 'object'
    && fiber.state === 2 && fiber.inertia === undefined
    && fiber.store !== null && typeof fiber.store === 'object';
}

// ─── 资格链（§3.7.1 三项前置条件之一）─────────────────────────────────────

/**
 * 对单个 Agent 做完整资格判定。任何一跳失败返回 null；成功返回捕获的官方
 * 运行时事实（后续所有一致性核对待复用同一批对象，不重复扫描注册表）。
 *
 * 判定序（设计 §3.7.1）：
 * 1. profile 锚在场 → 官方模块实例可装载；
 * 2. 官方 `dsh-tool-goal` 行在注册表中有活 fiber，其作用域 ∈ Agent 作用域链
 *    （链上最近者优先，根层最后）；逐候选核对**同一 ToolRuntime**（本行
 *    `tools` 实现记录与候选行一致）、**可证提供者链**（`goals` 实现的
 *    provider fiber ∈ 官方 `dsh-goal` 运行时的活 fiber 集）、**名册视图一致**
 *    （三个原生目标工具在 Agent 作用域与候选作用域的可见定义逐项同一——
 *    遮蔽或限制即不一致）；
 * 3. Agent 处于 native 工具模式（PTC 会话一律不合资格）；
 * 4. `agentPresets.inspectCompositions` 交叉印证组合确实包含 tool-goal 行
 *    （根层候选免组合内印证——它本就是全树基础）；服务缺席或组合为空＝
 *    保守不合资格。
 *
 * @param {object} ctx - 本行 ctx。
 * @param {object} agent - 候选 Agent（`agents` 服务条目）。
 * @returns {Promise<object|null>} 捕获的官方运行时事实，或 null。
 */
async function qualifyAgent(ctx, agent) {
  const anchor = ctx.get('profileContext')?.installAnchor;
  if (typeof anchor !== 'string' || anchor.length === 0) return null;
  const refs = await loadOfficialRefs(anchor);
  if (refs === null) return null;
  const registry = ctx.registry;
  if (registry === undefined || typeof registry.get !== 'function') return null;
  const toolGoalRuntime = registry.get(refs.toolGoalApply);
  const goalRuntime = registry.get(refs.goalPlugin);
  if (toolGoalRuntime === undefined || goalRuntime === undefined) return null;
  if (!agent || typeof agent !== 'object' || agent.ctx === undefined) return null;
  const agentScope = refs.scopeOf(agent.ctx);
  if (agentScope === undefined) return null;
  const chain = refs.scopeChainOf(agentScope);
  if (!Array.isArray(chain)) return null;
  // 候选收集：官方活 fiber 里作用域在链上的，按链位（根层垫底）排序。
  const candidates = [];
  for (const fiber of toolGoalRuntime.fibers) {
    if (!isLiveFiber(fiber)) continue;
    const scope = refs.scopeOf(fiber.ctx);
    const at = scope === undefined ? chain.length : chain.indexOf(scope);
    if (scope !== undefined && at < 0) continue;
    candidates.push({ fiber, scope, at });
  }
  candidates.sort((a, b) => a.at - b.at);
  const ourToolsImpl = ctx.fiber?.store?.tools;
  const agentPresets = ctx.get('agentPresets');
  let compositions;
  if (agentPresets !== undefined && typeof agentPresets.inspectCompositions === 'function') {
    try {
      compositions = agentPresets.inspectCompositions(agent.ctx);
    } catch {
      compositions = undefined;
    }
    if (!Array.isArray(compositions) || compositions.length === 0) return null;
  } else {
    // 组合目录服务缺席：无法交叉印证 → 保守不合资格（见模块头）。
    return null;
  }
  for (const candidate of candidates) {
    const store = candidate.fiber.store;
    const toolsImpl = store.tools;
    const goalsImpl = store.goals;
    if (toolsImpl === undefined || goalsImpl === undefined) continue;
    if (ourToolsImpl !== undefined && toolsImpl !== ourToolsImpl) continue;
    let providerOfficial = false;
    for (const providerFiber of goalRuntime.fibers) {
      if (providerFiber === goalsImpl.fiber && isLiveFiber(providerFiber)) {
        providerOfficial = true;
        break;
      }
    }
    if (!providerOfficial) continue;
    const toolRuntime = toolsImpl.value;
    const goals = goalsImpl.value;
    if (toolRuntime === undefined || goals === undefined) continue;
    if (typeof toolRuntime.get !== 'function' || typeof toolRuntime.modeFor !== 'function') continue;
    if (typeof goals.get !== 'function' || typeof goals.resume !== 'function') continue;
    const viewScope = candidate.scope;
    let viewsMatch = true;
    for (const name of NATIVE_GOAL_TOOL_NAMES) {
      const own = toolRuntime.get(name, viewScope);
      if (own === undefined) { viewsMatch = false; break; }
      if (own !== toolRuntime.get(name, agentScope)) { viewsMatch = false; break; }
    }
    if (!viewsMatch) continue;
    // PTC 会话（非 native 模式）不合资格——三个宿主拒绝点之外本行先不装配。
    if (toolRuntime.modeFor(agentScope) !== 'native') return null;
    if (viewScope !== undefined) {
      const inComposition = compositions.some((composition) => Array.isArray(composition?.modules)
        && composition.modules.some((module) => module?.moduleName === 'tool-goal'
          || module?.moduleName === OFFICIAL_TOOL_GOAL_SPEC));
      if (!inComposition) continue;
    }
    return {
      fiber: candidate.fiber, toolsImpl, goalsImpl, toolRuntime, goals,
      scope: viewScope, agentScope, refs
    };
  }
  return null;
}

// ─── 组合安全清单（§3.7.1 前置条件之三；§3.7.4 第一层）────────────────────

/**
 * `internal/dispatch` 枢纽的可枚举性检查：非数组枢纽（宿主形态变化）或存在
 * 清单外监听者 → 不可证安全。清单只有两类：本行自有的置检监听（按注册
 * ctx 归属——cordis `on()` 会用 `ctx.reflect.bind` 包装回调，函数身份不可
 * 依赖，而 fiber 私有 ctx 只有本行代码能注册）与 Agent ctx 上的 `global`
 * 声明（宿主终局栅栏的既定形态）。
 * @param {object} ctx - 本行 ctx。
 * @returns {boolean} true＝全部可枚举为两类已知形态。
 */
function combinationSafe(ctx) {
  let hooks;
  try {
    hooks = ctx.events?._hooks?.['internal/dispatch'];
  } catch {
    return false;
  }
  if (!Array.isArray(hooks)) return false;
  const liveAgentCtxs = new Set();
  try {
    for (const agent of ctx.agents.list()) liveAgentCtxs.add(agent.ctx);
  } catch {
    return false;
  }
  for (const hook of hooks) {
    if (hook === null || typeof hook !== 'object') return false;
    if ((typeof hook.callback === 'function' && checkCallbacks.has(hook.callback))
      || (hook.ctx !== undefined && wiringContexts.has(hook.ctx))) continue;
    if (hook.global === true && liveAgentCtxs.has(hook.ctx)) continue;
    return false;
  }
  return true;
}

// ─── 停止锚（§3.7.3）─────────────────────────────────────────────────────

/**
 * 会话日志中最近一条 `goal/change`（含 edit）的序号；无则 -1。可选
 * `operation` 只认该操作（暂停形态锚取进入暂停的那条 `pause`）；指定操作
 * 在日志中缺席时保守回退最近任意 `goal/change`（锚不可证时不放宽）。
 * 载荷坐标：宿主会话事件是 `Session.append` 信封 `{type, seq, time, data}`
 * （`dsh-session` :1528-1534），`operation` 在 `event.data`——与宿主 goal
 * 折叠同读法（`dsh-goal` :267 `decodeGoalChange(event.data)`）。
 * @param {object} session - Agent 的 session 服务。
 * @param {string} [operation] - 只匹配的 goal/change 操作名。
 * @returns {number} 最近 goal/change 事件序号。
 */
function latestGoalChangeSeq(session, operation) {
  try {
    const events = session.snapshotEvents();
    let anySeq = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i];
      if (event?.type !== 'goal/change') continue;
      if (operation === undefined) return i;
      if (anySeq < 0) anySeq = i;
      if (event.data?.operation === operation) return i;
    }
    return anySeq;
  } catch { /* 读不到日志＝锚不可证，由调用方按失败路径处理 */ }
  return -1;
}

/**
 * 会话投影的回合边界（openTurnStartSeq／lastStepStartSeq）。任一缺席或
 * step 事件形状不符 → null（新回合与步骤身份不可证）。
 * @param {object} ctx - 本行 ctx（静态 inject 已含 sessionProjections）。
 * @param {object} session - 目标会话。
 * @returns {{openTurnStartSeq: number, turn: number, step: number}|null}
 *   当前回合首个用户消息序号与本步身份。
 */
function currentTurnBoundary(ctx, session) {
  let boundary;
  try {
    boundary = ctx.sessionProjections.stateOf(session, 'turnBoundary');
  } catch {
    return null;
  }
  if (boundary === null || typeof boundary !== 'object') return null;
  const openSeq = boundary.openTurnStartSeq;
  const lastSeq = boundary.lastStepStartSeq;
  if (!Number.isInteger(openSeq) || !Number.isInteger(lastSeq) || openSeq < 0 || lastSeq < 0) return null;
  let events;
  try {
    events = session.snapshotEvents();
  } catch {
    return null;
  }
  const stepEvent = events[lastSeq];
  if (stepEvent?.type !== 'step/start') return null;
  // 回合/步骤身份在信封 `data`：宿主 step/start 载荷 `{turn, step}`
  // （`dsh-agent-loop` :970-973），turnBoundary 投影同读 `event.data.turn`
  // （:1388）——顶层字段在真机恒 undefined。
  const turn = stepEvent.data?.turn;
  const step = stepEvent.data?.step;
  if (!Number.isInteger(turn) || !Number.isInteger(step)) return null;
  return { openTurnStartSeq: openSeq, turn, step };
}

/**
 * 停止锚判定（§3.7.3 第 2 条）：目标「已停止」且原会话「已进入新回合」
 * 两个事实都比锚更早落定。
 *
 * - `paused`：停止锚＝最近一条 goal/change(pause)（进入暂停的那条）；日志
 *   中无 pause 操作事件时保守回退最近任意 goal/change，不因锚缺席放宽；
 * - `active`：goal/change 支＝最近任意 goal/change（停止前的最后活动痕迹，
 *   回合起点须严格晚于它）；disarm 观察记录的 seq 是「下一事件序号的截至点」
 *   （观察时日志长度——disarm 后第一个事件的下标恰等于它），判定为不早于
 *   该截至点（>=：对截至点用严格大于，会在 turn/start 恰为 disarm 后第一个
 *   事件时差一误拒）。观察记录缺席时退回仅比对 goal/change（进程重启丢观察
 *   的已知弱化，方向保守：多放行一轮判定不在此处，无新回合仍拒绝）。
 *
 * @param {object} agent - 目标 Agent。
 * @param {object} goal - 当前目标（官方 goals.get 的返回值）。
 * @param {number} openTurnStartSeq - 当前回合首消息序号。
 * @returns {'stopped-new-turn'|'not-resumable'|'no-new-turn'} 判定结果。
 */
function stopAnchorVerdict(agent, goal, openTurnStartSeq) {
  if (goal.phase === 'blocked' || goal.phase === 'complete') return 'not-resumable';
  if (goal.phase !== 'active' && goal.phase !== 'paused') return 'not-resumable';
  if (goal.phase === 'active' && goal.activation !== 'disarmed') return 'not-resumable';
  if (Number.isInteger(goal.maxGoalRounds) && goal.roundsStarted >= goal.maxGoalRounds) return 'not-resumable';
  const changeSeq = latestGoalChangeSeq(
    agent.session, goal.phase === 'paused' ? 'pause' : undefined
  );
  if (openTurnStartSeq <= changeSeq) return 'no-new-turn';
  if (goal.phase === 'active') {
    const observation = disarmObservations.get(agent.id);
    if (observation !== undefined && Number.isInteger(observation.seq)
      && openTurnStartSeq < observation.seq) {
      return 'no-new-turn';
    }
  }
  return 'stopped-new-turn';
}

// ─── 装配登记（工具＋指引段＋组稿期守卫）──────────────────────────────────

/** 输出 schema（模型可见结构；宿主按 JSON Schema 校验——本 DSL 的必填按
 * 逐属性 `required: true` 声明，顶层 required 数组不受支持）。 */
const GOAL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', required: true, enum: ['completed', 'rejected'] },
    goal_id: { type: 'string', required: true },
    revision: { type: 'number', required: true },
    phase: { type: 'string', required: true, enum: ['active', 'paused', 'blocked', 'complete'] },
    activation: { type: 'string', required: true, enum: ['armed', 'disarmed'] },
    rounds_started: { type: 'number', required: true },
    max_goal_rounds: { required: true, oneOf: [{ type: 'number' }, { type: 'null' }] },
    note: { type: 'string', required: true }
  }
};

/**
 * 顶层判定（设计 §3.7.1）：Agent 对象在宿主根名册 `agents.roots()` 中才是顶层
 * Agent。根名册是宿主创建时没有属主 Agent 的运行时根，同一 Agent 存活期间
 * 不变；不取 `currentInitiator()`——子 Agent 的创建发生在父 Agent 的发起者
 * 边界内，并随时间变化。读取抛错或返回值不是数组都按非顶层处理（无法确认
 * 即不提供）。
 * @param {object} ctx - 本行 ctx。
 * @param {object} agent - 候选 Agent。
 * @returns {boolean} true＝在根名册中。
 */
function isRootAgent(ctx, agent) {
  try {
    const roots = ctx.agents?.roots?.();
    return Array.isArray(roots) && roots.includes(agent);
  } catch {
    return false;
  }
}

/**
 * 同步复核一既有装配是否仍然成立（授权翻转、资格丢失、组合变化后调用）。
 * 只重验**同步可证**的部分（活体、身份、顶层、视图、模式、清单），不重扫注册表。
 * @param {object} ctx - 本行 ctx。
 * @param {object} entry - 装配登记。
 * @returns {boolean} true＝仍然成立。
 */
function registrationStillValid(ctx, entry) {
  if (agentEntries.get(entry.agent.id) !== entry) return false;
  if (readGoalAuthorization().status !== AUTH_ENABLED) return false;
  let agent;
  try {
    agent = ctx.agents.get(entry.agent.id);
  } catch {
    return false;
  }
  if (agent !== entry.agent) return false;
  if (!isRootAgent(ctx, entry.agent)) return false;
  if (!isLiveFiber(entry.official.fiber)) return false;
  if (entry.official.fiber.store.tools !== entry.official.toolsImpl) return false;
  if (entry.official.fiber.store.goals !== entry.official.goalsImpl) return false;
  if (entry.official.fiber.store.goals.fiber !== entry.official.goalsImpl.fiber) return false;
  let viewsMatch = true;
  for (const name of NATIVE_GOAL_TOOL_NAMES) {
    try {
      const own = entry.official.toolRuntime.get(name, entry.official.scope);
      if (own === undefined || own !== entry.official.toolRuntime.get(name, entry.official.agentScope)) {
        viewsMatch = false;
        break;
      }
    } catch {
      viewsMatch = false;
      break;
    }
  }
  if (!viewsMatch) return false;
  try {
    if (entry.official.toolRuntime.modeFor(entry.official.agentScope) !== 'native') return false;
  } catch {
    return false;
  }
  return combinationSafe(ctx);
}

/** 撤下一个 Agent 的整套装配（工具＋段＋变量；幂等；世代随撤下递增）。 */
function disposeEntry(entry) {
  if (agentEntries.get(entry.agent.id) === entry) agentEntries.delete(entry.agent.id);
  for (const dispose of [entry.disposeVariable, entry.disposeSection, entry.disposeTool]) {
    if (typeof dispose === 'function') {
      try { dispose(); } catch { /* 撤下失败不阻断其余句柄 */ }
    }
  }
  entry.disposeVariable = undefined;
  entry.disposeSection = undefined;
  entry.disposeTool = undefined;
  generationCounter += 1;
}

/**
 * 工具体（同一同步段写路径＋全链复核）。拒绝路径全部抛 `GoalToolError`
 * （携带词典键与插值），由 defineTool 的包装转成模型可见错误；成功返回
 * 结构化结果＋提示。闭包持有装配时的 entry 与 generation——世代失配的
 * 陈旧调用（装配已翻新）按授权无法确认拒绝（§3.7.3 第 3 条）。
 * @param {object} ctx - 本行 ctx。
 * @param {object} entry - 装配登记（闭包捕获时的对象）。
 * @param {number} capturedGeneration - 闭包捕获的装配代际。
 * @param {{action: string, goal_id: string, revision: number}} args - 调用参数。
 * @param {object} exec - 工具执行环境（agent／signal／parent）。
 * @returns {object} 结构化输出。
 */
async function executeResume(ctx, entry, capturedGeneration, args, exec) {
  const lang = currentAgentLang();
  // 候选供给检查（设计 §3.7.4，022 同款双保险）：供给未决＝对**任何已登记调用**
  // 一律拒写、零宿主 resume/goal/change/修订/续轮——不区分调用来源形态
  //（旧代登记残留、他源影子注册同拒），先于其余写前自检执行。
  if (candidateSupply !== true) {
    throw new GoalToolError('error.goal.combinationUnsupported');
  }
  // PTC 三拒绝点之一：嵌套调用（exec.parent 在场）不是顶层直接调用。
  if (exec?.parent !== undefined) {
    throw new GoalToolError('error.goal.combinationUnsupported');
  }
  // 参数形状：根对象只收三个键（defineTool 生成的 schema 不封根对象）。
  const allowed = ['action', 'goal_id', 'revision'];
  for (const key of Object.keys(args ?? {})) {
    if (!allowed.includes(key)) {
      throw new GoalToolError('error.goal.unsupportedArgs', {
        keys: `[${key}]`, supported: '[action, goal_id, revision]'
      });
    }
  }
  // action 复验（防御纵深）：schema 层已枚举限 resume，工具体不依赖该层成立。
  if (args?.action !== 'resume') {
    throw new GoalToolError('error.goal.unsupportedArgs', {
      keys: '[action]', supported: '[action, goal_id, revision]'
    });
  }
  const goalId = args?.goal_id;
  const revision = args?.revision;
  if (typeof goalId !== 'string' || goalId.length === 0 || goalId.trim() !== goalId) {
    throw new GoalToolError('error.goal.invalidGoalId');
  }
  if (!Number.isInteger(revision) || revision < 1) {
    throw new GoalToolError('error.goal.invalidRevision');
  }
  // Agent 身份与代际：活体、在运行、顶层、装配仍是捕获的那一代。
  const agent = entry.agent;
  let live;
  try {
    live = ctx.agents.get(agent.id);
  } catch {
    live = undefined;
  }
  if (live !== agent || agent.status !== 'running') {
    throw new GoalToolError('error.goal.authorizationInvalid');
  }
  let currentInitiator;
  try {
    currentInitiator = ctx.agents.currentInitiator();
  } catch {
    currentInitiator = undefined;
  }
  let roots;
  try {
    roots = ctx.agents.roots();
  } catch {
    roots = undefined;
  }
  if (currentInitiator !== agent || !Array.isArray(roots) || !roots.includes(agent)) {
    throw new GoalToolError('error.goal.authorizationInvalid');
  }
  if (agentEntries.get(agent.id) !== entry || entry.generation !== capturedGeneration) {
    throw new GoalToolError('error.goal.authorizationInvalid');
  }
  if (!registrationStillValid(ctx, entry)) {
    throw new GoalToolError('error.goal.authorizationInvalid');
  }
  if (!combinationSafe(ctx)) {
    throw new GoalToolError('error.goal.combinationUnsupported');
  }
  // 回合身份：组装时记录、pre-step 绑定的 (turn, step) 与当前投影一致。
  const boundary = currentTurnBoundary(ctx, agent.session);
  if (boundary === null) {
    throw new GoalToolError('error.goal.authorizationInvalid');
  }
  const admitted = entry.admission.get(`${boundary.turn}:${boundary.step}`);
  if (admitted === undefined || admitted.generation !== capturedGeneration
    || admitted.generation !== entry.generation) {
    throw new GoalToolError('error.goal.authorizationInvalid');
  }
  // 停止锚：先读官方目标，再判状态与回合事实。
  let goal;
  try {
    goal = entry.official.goals.get(agent);
  } catch (error) {
    throw new GoalToolError('error.goal.serviceUnavailable', {
      reason: String(error?.message ?? error)
    });
  }
  if (goal === undefined || goal === null) {
    throw new GoalToolError('error.goal.notResumable');
  }
  if (goal.id !== goalId || goal.revision !== revision) {
    throw new GoalToolError('error.goal.staleRevision', { id: goalId, revision: String(revision) });
  }
  const verdict = stopAnchorVerdict(agent, goal, boundary.openTurnStartSeq);
  if (verdict === 'not-resumable') throw new GoalToolError('error.goal.notResumable');
  if (verdict === 'no-new-turn') throw new GoalToolError('error.goal.noNewTurn');
  // 写前授权末读（同一同步段的第一步）。
  const authAtWrite = readGoalAuthorization();
  if (authAtWrite.status !== AUTH_ENABLED) {
    throw new GoalToolError('error.goal.authorizationInvalid');
  }
  // ── 写路径：结构捕获 → 待写登记 → resume → 撤登记，同一同步段（§3.7.4）──
  const official = entry.official;
  const writeRecord = {
    sessionId: agent.id,
    agent, entry,
    generation: entry.generation,
    authRevision: authRevision,
    toolRuntime: official.toolRuntime,
    goals: official.goals,
    goalsImpl: official.goalsImpl,
    fiber: official.fiber
  };
  pendingWrites.set(agent.session, writeRecord);
  let updated;
  try {
    updated = official.goals.resume(agent, { id: goalId, revision });
  } catch (error) {
    // 窗口拒绝只认**对象同一性**：checkListener 把本次抛出的错误对象存入
    // writeRecord.windowError，这里只比较引用，不读抛出对象的任何属性——
    // Symbol 属性可被 Proxy 无需知情地伪造、真实已打标对象可被宿主保留后
    // 跨次重抛，读取属性（含 instanceof）一律不可信。命中即用后清空字段，
    // 防同一对象在后续写入中被再次重抛冒用。
    if (writeRecord.windowError !== undefined && error === writeRecord.windowError) {
      writeRecord.windowError = undefined;
      throw new GoalToolError('error.goal.authorizationInvalid');
    }
    throw mapResumeError(error);
  } finally {
    pendingWrites.delete(agent.session);
  }
  // 回执快照＋判读＋组装同段（GOAL-RESULT-UNKNOWN，022 同构）：宿主回执
  // 每字段只读一次成纯值，判读与组装吃同一份快照——坏回执（非对象／数组／
  // 字段缺失／类型错／枚举外／读属性即抛）一律按写入结果未确认在插件内拦下，
  // 不让残缺值流出，也不误报「目标未变更」。
  let snapshot;
  try {
    snapshot = receiptSnapshot(updated);
  } catch {
    snapshot = null;
  }
  if (snapshot === null || receiptProblem(snapshot) !== null) {
    // 结果未知一律走 goal.error.unconfirmed（022 线已核准原文逐字移植）：
    // 指向 get_goal 复查、不自动重试，不推断「目标未变更」。
    throw new GoalToolError('goal.error.unconfirmed');
  }
  // 组装同段吃同一份快照（B.2 第 4 项「本包组装失败」同归结果未知）：组装
  // 期任何抛错不让残缺结果外流，按写入结果未确认在插件内拦下。
  try {
    return {
      status: 'completed',
      goal_id: snapshot.id,
      revision: snapshot.revision,
      phase: snapshot.phase,
      activation: snapshot.activation,
      rounds_started: snapshot.roundsStarted,
      max_goal_rounds: snapshot.maxGoalRounds ?? null,
      note: t(lang, 'note.goal.resumed')
    };
  } catch {
    throw new GoalToolError('goal.error.unconfirmed');
  }
}

/**
 * 把 `goals.resume` 的失败映射为**写入结果未知**（§3.7.3；GOAL-RESULT-UNKNOWN，
 * 022 同构改造）。宿主 `resume` 抛错一律按 `goal.error.unconfirmed` 报告（指向
 * 原生 `get_goal` 复查、禁止自动重试、不换修订或目标再试）——宿主 `commit` 可
 * 在追加入账后才因观察者抛错，同码同形的宿主错误不构成写前出处自证。不读取
 * 抛出对象的任何属性（`code`／`message` 读取可抛、Proxy 可伪造标记），诊断
 * 失败与伪造形态同样归未知。确定拒绝（本包窗口置检）由调用方以**对象同一性**
 * 先行判别，不经本函数。
 * @returns {GoalToolError} 结果未知的错误。
 */
function mapResumeError() {
  return new GoalToolError('goal.error.unconfirmed');
}

/**
 * 宿主回执快照：每个字段**只读一次**成普通值（022 同构移植，适配 021 回执
 * 形态——本包只消费 id／revision／phase／activation／roundsStarted／
 * maxGoalRounds）。带状态 getter 可在两次读取之间变值——判读与组装都只吃
 * 这份快照，校验的就是将要返回的同一个值。读属性即抛（Proxy 陷阱）由调用
 * 方按写入结果未确认承接。
 * @param {unknown} view - 宿主回执。
 * @returns {object|null} 快照（纯值）；非对象／数组／null 回 null。
 */
function receiptSnapshot(view) {
  if (view === undefined || view === null || typeof view !== 'object' || Array.isArray(view)) {
    return null;
  }
  return {
    id: view.id,
    revision: view.revision,
    phase: view.phase,
    activation: view.activation,
    roundsStarted: view.roundsStarted,
    maxGoalRounds: view.maxGoalRounds
  };
}

/**
 * 宿主回执形状判据（入参是 receiptSnapshot 产出的纯值快照）：id 非空字符串、
 * 修订正安全整数、phase／activation 在枚举内、roundsStarted 整数、
 * maxGoalRounds 缺省／null（无上限）或整数。不合格即本包可识别的坏回执：
 * 按写入结果未确认在插件内拦下，不让残缺值流入宿主输出校验。
 * @param {object|null} snapshot - 回执快照。
 * @returns {string|null} 违例字段名；null＝合格。
 */
function receiptProblem(snapshot) {
  if (snapshot === null) return 'receipt';
  if (typeof snapshot.id !== 'string' || snapshot.id.length === 0) return 'id';
  if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1) return 'revision';
  if (!['active', 'paused', 'blocked', 'complete'].includes(snapshot.phase)) return 'phase';
  if (snapshot.activation !== 'armed' && snapshot.activation !== 'disarmed') return 'activation';
  if (!Number.isSafeInteger(snapshot.roundsStarted)) return 'roundsStarted';
  if (snapshot.maxGoalRounds !== undefined && snapshot.maxGoalRounds !== null
    && !Number.isSafeInteger(snapshot.maxGoalRounds)) {
    return 'maxGoalRounds';
  }
  return null;
}

/** 本包目标工具错误：词典键＋插值，defineTool 包装直接抛给模型。 */
class GoalToolError extends Error {
  /**
   * @param {string} key - 词典键（error.goal.*／error.unsupportedArgs）。
   * @param {object} [values] - 插值。
   */
  constructor(key, values = {}) {
    super(`${LOG_PREFIX} ${key}`);
    this.name = 'GoalToolError';
    this.key = key;
    this.values = values;
  }
}

/**
 * 对单个 Agent 建整套装配。先判顶层，再做资格判定（异步，首次锚导入）；
 * 全部通过才登记。同一 Agent ID 在册的是别的对象时，先撤下旧条目再登记。
 * @param {object} ctx - 本行 ctx。
 * @param {object} agent - 目标 Agent。
 * @returns {Promise<boolean>} true＝装配成功。
 */
async function registerForAgent(ctx, agent) {
  // 候选供给检查（设计 §3.7.4，022 同款）：供给未决＝装配前排除本包公开定义
  // 与指引段贡献——入口同步早退，工具／段／守卫变量三项登记都不发生；开关
  // 开启、资格链齐备也不供给（U 只是不触发正式停供定性，绝非放行）。
  if (candidateSupply !== true) return false;
  if (readGoalAuthorization().status !== AUTH_ENABLED) return false;
  // 顶层判定（设计 §3.7.1）：非顶层 Agent 直接返回，不进入资格判定，三项都
  // 不登记。放在函数入口而不只放在 agent/created 监听里——全量复验等调用方
  // 同样经过这里；先判顶层也让子 Agent 不触发安装锚导入与注册表扫描。
  if (!isRootAgent(ctx, agent)) return false;
  const existing = agentEntries.get(agent.id);
  if (existing !== undefined && existing.agent === agent) return true;
  const official = await qualifyAgent(ctx, agent);
  if (official === null) return false;
  // await 之后复核供给（资格判定异步）：可变测试探针不得经竞态窗口挂入
  // 装配——供给判定以复核时点为准。
  if (candidateSupply !== true) return false;
  if (readGoalAuthorization().status !== AUTH_ENABLED) return false;
  // 同一窗口内 Agent 可能已被处置或离开根名册：复核顶层，不在册即不登记。
  if (!isRootAgent(ctx, agent)) return false;
  if (!combinationSafe(ctx)) {
    ctx.logger?.warn?.(
      `${LOG_PREFIX} goal combination not provably safe; async_goal stays hidden for agent ${String(agent.id ?? '(unknown)')}`
    );
    return false;
  }
  const generation = ++generationCounter;
  const entry = {
    agent, generation, official,
    // 已登记的定义对象与装配时的语言：组稿期换语就地改写定义（syncEntryLanguage）。
    tool: undefined, lang: undefined,
    disposeTool: undefined, disposeSection: undefined, disposeVariable: undefined,
    admission: new Map(), admissionTurn: -1, pendingAssembly: null
  };
  const lang = currentAgentLang();
  const tool = defineTool({
    name: GOAL_TOOL_NAME,
    description: t(lang, 'tool.goal.description'),
    parameters: {
      action: { type: 'string', required: true, enum: ['resume'], description: t(lang, 'param.goal.action') },
      goal_id: { type: 'string', required: true, description: t(lang, 'param.goal.goal_id') },
      revision: { type: 'number', required: true, description: t(lang, 'param.goal.revision') }
    },
    output: {
      schema: GOAL_OUTPUT_SCHEMA,
      render: (_args, value) => [{
        type: 'text',
        text: `${t(currentAgentLang(), 'render.goal.resumed', {
          id: String(value?.goal_id ?? ''),
          revision: String(value?.revision ?? ''),
          rounds: String(value?.rounds_started ?? '')
        })} ${String(value?.note ?? '')}`.trim()
      }]
    },
    async execute(args, exec) {
      try {
        return await executeResume(ctx, entry, generation, args ?? {}, exec);
      } catch (error) {
        if (error instanceof GoalToolError) {
          throw new Error(t(currentAgentLang(), error.key, error.values));
        }
        throw error;
      }
    }
  });
  entry.tool = tool;
  entry.lang = lang;
  // 三项注册都在 Agent ctx（作用域层；Agent 结束随层回收）。任何一项注册
  // 失败都整体撤下——半套装配（有工具没守卫、有段没工具）不进任何中间态。
  // systemPrompt 经 `ctx.get` 惰性读取（本行不把它写成固定依赖：指引段挂在
  // 官方行的作用域层，本行只取那份服务值——缺席时按不合资格保守处理）。
  // 同一 Agent ID 换成新对象时先撤下旧条目的三项再登记，与 revalidateAll
  // 同序：宿主对同一作用域内的重名登记抛错，旧条目在场时新条目登记不上。
  // 放在全部前置检查之后——不合资格的调用不撤在册条目。
  const stale = agentEntries.get(agent.id);
  if (stale !== undefined) disposeEntry(stale);
  try {
    entry.disposeTool = agent.ctx.tools?.register(tool);
    if (typeof entry.disposeTool !== 'function') throw new Error('agent.ctx.tools.register unavailable');
    const promptService = typeof agent.ctx.get === 'function' ? agent.ctx.get('systemPrompt') : undefined;
    let order;
    try {
      order = promptService?.getSectionOrder?.('TOOL_GOAL');
    } catch { order = undefined; }
    entry.disposeSection = promptService?.section?.({
      name: GOAL_SECTION_NAME,
      order,
      text: () => t(currentAgentLang(), 'goal.continuation')
    });
    if (typeof entry.disposeSection !== 'function') throw new Error('agent.ctx.systemPrompt.section unavailable');
    entry.disposeVariable = promptService?.variable?.(GOAL_VARIABLE_NAME, (context) => {
      admissionVariable(ctx, entry, context);
      return undefined;
    });
    if (typeof entry.disposeVariable !== 'function') throw new Error('agent.ctx.systemPrompt.variable unavailable');
  } catch (error) {
    disposeEntry(entry);
    ctx.logger?.warn?.(
      `${LOG_PREFIX} async_goal registration skipped for agent ${String(agent.id ?? '(unknown)')}: ${String(error?.message ?? error)}`
    );
    return false;
  }
  agentEntries.set(agent.id, entry);
  return true;
}

/**
 * 定义语言跟随（设计 §3.7.2、§5.2）：当前快照语言与装配时不同，就按 5.2 的
 * 同一做法就地改写已登记定义的工具说明与三个参数说明，并记下新的语言。
 * 不注销再登记：登记对象与代际不变，同一步内已获准入的调用不因换语失效。
 * 改写在变量求值的同步段内完成，宿主随后在同一段里收集工具定义，收集到的
 * 就是新语言的文本。语言取自设置快照，与指引段、渲染文本、拒绝原因同源。
 * 先核对三个参数节点都在且说明是字符串，再把工具说明与三个参数说明四段文本
 * 全部构建完才写入；文本构建抛错、任一节点无法确认或任一写入抛错时返回
 * false——不改写（写入中途抛错时已写入的恢复原值）、不记新语言。
 * @param {object} entry - 装配登记。
 * @returns {boolean} true＝语言已一致，或已改写成功。
 */
function syncEntryLanguage(entry) {
  const lang = currentAgentLang();
  if (lang === entry.lang) return true;
  try {
    const properties = entry.tool?.parameters?.properties;
    const texts = [
      ['action', 'param.goal.action'],
      ['goal_id', 'param.goal.goal_id'],
      ['revision', 'param.goal.revision']
    ];
    for (const [key] of texts) {
      if (typeof properties?.[key]?.description !== 'string') return false;
    }
    // 四段文本全部构建后才动已登记定义：任一段构建抛错时定义一字未动。
    const writes = [[entry.tool, t(lang, 'tool.goal.description')]];
    for (const [key, name] of texts) writes.push([properties[key], t(lang, name)]);
    const written = [];
    try {
      for (const [node, text] of writes) {
        const previous = node.description;
        node.description = text;
        written.push([node, previous]);
      }
    } catch (error) {
      // 写入中途抛错：已写入的恢复原值，失败不留半套新语言的定义。
      for (const [node, previous] of written.reverse()) {
        try { node.description = previous; } catch { /* 恢复不了的随整套装配撤下 */ }
      }
      throw error;
    }
    entry.lang = lang;
    return true;
  } catch {
    return false;
  }
}

/**
 * 组稿期守卫变量（§3.7.1 可见性判定序）：SystemPrompt.assemble 先求全部变量
 * 再收集工具段——变量求值时同步复核装配仍在并把定义文本换到当前语言，复核
 * 不过或换语失败就当场撤下，使**本次**组稿就不包含工具与指引（失效安全：
 * 撤下先于收集）。返回值恒 undefined（变量不产出文本，只承载复核时机）。
 * 复核失败的具体原因不进模型上下文；换语失败不向宿主组稿抛错。
 * @param {object} ctx - 本行 ctx。
 * @param {object} entry - 装配登记。
 * @param {object} context - 组稿上下文（含 agent）。
 */
function admissionVariable(ctx, entry, context) {
  const agent = context?.agent;
  if (agent === undefined || agent !== entry.agent) return;
  if (!registrationStillValid(ctx, entry) || !syncEntryLanguage(entry)) {
    disposeEntry(entry);
    return;
  }
  // 组装在场标记：pre-step 监听把它绑定为 (turn, step) 的准入记录。
  entry.pendingAssembly = { generation: entry.generation };
}

// ─── 浏览器状态流服务（需求 §5.7.4 授权无法确认行）────────────────────────

/**
 * 目标继续授权状态的只读 RPC 服务：`state()` →
 * `{status:'enabled'|'disabled'|'unknown', generation, revision}`，经宿主
 * 网关包装为 `{ok:true, value}` 封套后交给客户端。generation＝服务世代
 * （自 1 起，服务重建即递增）；revision＝授权事实序（自 0 起）。客户端只
 * 核对这两个字段的形状（非负安全整数），不比较新旧；乱序回执由客户端
 * 自身的读取序号与注入代际丢弃。失效通知经宿主 `settings/document-updated`
 * 事件（载荷 ns＝`async-tools-goal`）发布——与 dsh-settings 的文档失效
 * 同一事件面与载荷形状。
 */
export class GoalStatusService extends TypertRemoteService {
  /** @param {object} ctx - 行 ctx（服务随 ctx 处置）。 */
  constructor(ctx) {
    super(ctx, GOAL_SERVICE_KEY, { namespace: GOAL_NAMESPACE });
    serviceGenerationCounter += 1;
    this.generation = serviceGenerationCounter;
    markRemote(this, ['state']);
  }

  /** 当前授权状态快照（每次现读快照，不缓存模块态——快照缺席／降级即刻反映）。 */
  async state() {
    return { status: readGoalAuthorization().status, generation: this.generation, revision: authRevision };
  }
}

/** 手工标记 RPC 方法（plain JS 无装饰器语法；同 lib/ask-takeover.js 成例）。 */
function markRemote(instance, methods) {
  for (const name of methods) {
    Remote(function () {}, {
      name,
      private: false,
      static: false,
      addInitializer(fn) {
        fn.call(instance);
      }
    });
  }
}

// ─── 行装配入口 ───────────────────────────────────────────────────────────

/** 当前行 ctx（守卫变量回调与监听闭包引用；行级单份）。 */
let entryContext = null;

/**
 * `async_goal` 接线行的 apply 入口（lib/index.js 分派）。
 *
 * 监听面：
 * - `agent/created`／`agent/disposed`（载荷 `{agent, …}`）：装配登记的进出；
 *   创建注册不以授权态为前置条件（关闭期间的创建由开启时全量复验补挂），处置
 *   随事件即撤；
 * - `goal/activation-changed`：disarm 观察记录（停止锚的 active 支）；
 * - `agent/pre-step`（waterfall）：把组稿期标记绑定为 (turn, step) 准入；
 * - `internal/status`／`tools/change`：官方运行时与名册变化 → 全量复验；
 * - 刷新总线（onSettingsChanged）：设置提交 → 授权状态机刷新；
 * - `internal/dispatch`（prepend＋global）：写前窗口置检（§3.7.4 第三层）。
 *
 * @param {object} ctx - 行 ctx。
 * @returns {void}
 */
export function applyGoalWiring(ctx) {
  // 单行哨兵：已有活行在场 → 后行惰性（bundle 只装配一行）。已死行（fiber
  // 非活）不占位——异步拆卸滞后时新行直接接管，singleton 不被死行劫持。
  if (entryContext !== null && entryContext.fiber?.state === 2) {
    ctx.logger?.warn?.(`${LOG_PREFIX} duplicate async_goal wiring row; the later row stays inert`);
    return;
  }
  if (entryContext !== null) wiringContexts.delete(entryContext);
  entryContext = ctx;
  wiringContexts.add(ctx);
  ctx.effect(() => () => {
    if (entryContext === ctx) entryContext = null;
    wiringContexts.delete(ctx);
  }, 'async-tools: goal wiring');

  // 写前窗口置检（O(1) 早退；命中时活体复核，复核不过抛错阻断写入）。
  const checkListener = (mode, name, args, thisArg) => {
    if (pendingWrites.size === 0 || name !== 'session/event') return;
    const [session, event] = args ?? [];
    if (session === undefined || event?.type !== 'goal/change') return;
    const record = pendingWrites.get(session);
    if (record === undefined) return;
    const failures = [];
    if (readGoalAuthorization().status !== AUTH_ENABLED || authRevision !== record.authRevision) {
      failures.push('authorization');
    }
    if (!isLiveFiber(record.fiber) || record.fiber.store?.goals !== record.goalsImpl) {
      failures.push('runtime');
    }
    let liveAgent;
    try { liveAgent = ctx.agents.get(record.agent.id); } catch { liveAgent = undefined; }
    if (liveAgent !== record.agent || record.agent.status !== 'running') failures.push('agent');
    let initiator;
    try { initiator = ctx.agents.currentInitiator(); } catch { initiator = undefined; }
    if (initiator !== record.agent) failures.push('initiator');
    if (agentEntries.get(record.agent.id) !== record.entry
      || record.entry.generation !== record.generation) failures.push('generation');
    if (failures.length > 0) {
      const error = new Error(`${LOG_PREFIX} goal write window check failed: ${failures.join(', ')}`);
      error.code = 'ASYNC_TOOLS_GOAL_WINDOW';
      // 确定拒绝的出处证明＝对象同一性：错误对象存入本次待写登记，调用方
      // 只以 `error === record.windowError` 判别，不读抛出对象的任何属性。
      record.windowError = error;
      throw error;
    }
  };
  checkCallbacks.add(checkListener);

  const disposers = [];
  disposers.push(ctx.on('agent/created', (payload) => {
    // 载荷形状＝{agent, source, signal?}（`dsh-agent/lib/index.js` :581-585）。
    // 注册不以创建时刻的授权态为前置条件（设计 §3.7.2：开启 → refreshAuthorization
    // → revalidateAll 补挂既有会话）——registerForAgent 自身先读授权，非
    // enabled 同步早退，无装配副作用。供给未决（§3.7.4）时 registerForAgent
    // 入口即阻断：本监听照常到达但零补挂（可证但非必需的短路）。子 Agent
    // 同样经本事件到达（宿主对每个 Agent 都发布），入口的顶层判定使它零补挂。
    const agent = payload?.agent;
    if (agent === undefined || agent === null) return;
    void registerForAgent(ctx, agent).catch(() => { /* 注册失败＝不合资格，零可见 */ });
  }));
  disposers.push(ctx.on('agent/disposed', (payload) => {
    // 载荷形状＝{agent}（`dsh-agent/lib/index.js` :549-554）。
    const agent = payload?.agent;
    const entry = agentEntries.get(agent?.id);
    if (entry !== undefined && entry.agent === agent) disposeEntry(entry);
    disarmObservations.delete(agent?.id);
  }));
  disposers.push(ctx.on('goal/activation-changed', (payload) => {
    if (payload?.goal?.activation !== 'disarmed') return;
    const agent = (() => { try { return ctx.agents.get(payload.sessionId); } catch { return undefined; } })();
    const session = agent?.session;
    if (session === undefined) return;
    // seq＝观察时的日志长度＝「下一事件序号的截至点」（disarm 后第一个事件的
    // 下标恰等于它）；判定侧按「回合起点不早于该截至点」比较（stopAnchorVerdict）。
    let seq;
    try { seq = session.snapshotEvents().length; } catch { return; }
    disarmObservations.set(payload.sessionId, {
      seq, goalId: payload.goal.id, revision: payload.goal.revision
    });
  }));
  disposers.push(ctx.on('agent/pre-step', (payload, next) => {
    try { bindAdmission(payload); } catch { /* 绑定失败＝该步无准入，工具体拒绝 */ }
    // waterfall 监听必须放行内层：不调 next 等于否决宿主步骤。next 缺席
    //（事件被以非 waterfall 形态派发）时无从放行，直接返回。
    if (typeof next === 'function') return next();
  }));
  disposers.push(ctx.on('internal/status', (runtime) => {
    if (runtime === undefined || runtime === null) return;
    if (authStatus !== AUTH_ENABLED) return;
    scheduleRevalidate(ctx);
  }));
  disposers.push(ctx.on('tools/change', () => {
    if (authStatus !== AUTH_ENABLED) return;
    scheduleRevalidate(ctx);
  }));
  disposers.push(onSettingsChanged(() => { refreshAuthorization(ctx); }));
  const disposeCheck = ctx.on('internal/dispatch', checkListener, { prepend: true, global: true });
  disposers.push(disposeCheck);

  ctx.effect(() => {
    new GoalStatusService(ctx);
    return () => { /* Service 随 ctx 处置自撤（同 ask 接线服务成例） */ };
  }, 'async-tools: goal status service');

  ctx.effect(() => () => {
    // 行重载先退役旧代（disposeEntry 撤三句柄并递增世代）并清可定位缓存：
    // 装配登记、停止锚观察与待写登记都是模块级可定位状态，重载后不得残留
    // 旧代事实（设计 §3.7.4 供给检查的重载腿）。
    for (const entry of [...agentEntries.values()]) disposeEntry(entry);
    disarmObservations.clear();
    pendingWrites.clear();
    checkCallbacks.delete(checkListener);
    for (const dispose of disposers.splice(0)) {
      try { dispose(); } catch { /* 行卸载清理不阻断 */ }
    }
  }, 'async-tools: goal wiring listeners');

  refreshAuthorization(ctx);
}

/**
 * pre-step 绑定（§3.7.1 可见性判定序第 3 步）：组装在场标记 → 本步准入。
 * 新回合到达时清空旧准入（准入是步骤级事实，不跨回合滞留）。
 * @param {object} payload - waterfall 载荷（{agent, turn, step}）。
 */
function bindAdmission(payload) {
  const agent = payload?.agent;
  if (agent === undefined) return;
  const entry = agentEntries.get(agent.id);
  if (entry === undefined || entry.agent !== agent) return;
  if (entry.pendingAssembly === null) return;
  if (entry.admissionTurn !== payload.turn) {
    entry.admission.clear();
    entry.admissionTurn = payload.turn;
  }
  entry.admission.set(`${payload.turn}:${payload.step}`, {
    generation: entry.pendingAssembly.generation
  });
  entry.pendingAssembly = null;
}

// ─── 授权状态机与复验 ─────────────────────────────────────────────────────

/**
 * 刷新授权状态（设置提交、行装载）。状态翻转时递增事实序并发布失效通知；
 * 开启→全量复验（供给未决时经 registerForAgent 入口阻断＝零补挂，只负责
 * 撤下失配旧代），关闭／未知→全量撤下（设计 §3.7.2；供给检查见 §3.7.4）。
 * 状态机本身与设置状态 RPC 不受供给判定影响——开关语义照常呈现。
 * @param {object} ctx - 行 ctx。
 */
function refreshAuthorization(ctx) {
  const status = readGoalAuthorization().status;
  if (status !== authStatus) {
    authStatus = status;
    authRevision += 1;
    try {
      ctx.emit('settings/document-updated', GOAL_NAMESPACE, authRevision);
    } catch { /* 通知失败不影响状态机本身；客户端按重连／保存结算时重读 */ }
  }
  if (status === AUTH_ENABLED) {
    void revalidateAll(ctx);
  } else {
    for (const entry of [...agentEntries.values()]) disposeEntry(entry);
  }
}

/**
 * 全量复验：对在册 Agent 逐个同步复核，失配撤下重挂；对不在册的新 Agent
 * （授权刚开启／官方运行时刚变化）补挂，非顶层 Agent 不补挂（`registerForAgent`
 * 入口的顶层判定），在册 Agent 离开根名册按失配撤下。异步竞态由装配内的授权、
 * 组合与供给复核再拦一次（复验后状态又变则下一次复验收敛）。`internal/status`
 * 在装载风暴期高频到达——用微任务级合并压成一次实际扫描。供给未决（§3.7.4）
 * 时补挂经 `registerForAgent` 入口阻断（重挂＝零；撤下失配旧代照常）。
 * @param {object} ctx - 行 ctx。
 */
let revalidateQueued = false;
function scheduleRevalidate(ctx) {
  if (revalidateQueued) return;
  revalidateQueued = true;
  void Promise.resolve().then(() => {
    revalidateQueued = false;
    void revalidateAll(ctx);
  });
}

async function revalidateAll(ctx) {
  if (readGoalAuthorization().status !== AUTH_ENABLED) return;
  let agents;
  try { agents = ctx.agents.list(); } catch { return; }
  const seen = new Set();
  for (const agent of agents) {
    if (!agent || agent.ctx === undefined) continue;
    seen.add(agent.id);
    const entry = agentEntries.get(agent.id);
    if (entry !== undefined && entry.agent === agent && registrationStillValid(ctx, entry)) continue;
    if (entry !== undefined) disposeEntry(entry);
    try { await registerForAgent(ctx, agent); } catch { /* 不合资格＝零可见 */ }
  }
  for (const [id, entry] of [...agentEntries]) {
    if (!seen.has(id)) disposeEntry(entry);
  }
}

// ─── 测试支持（受控夹具的进程内检视；不进产品路径）────────────────────────

export const __internals = {
  AUTH_ENABLED, AUTH_DISABLED, AUTH_UNKNOWN,
  GOAL_SERVICE_KEY, GOAL_NAMESPACE, GOAL_SECTION_NAME, GOAL_VARIABLE_NAME,
  combinationSafe, stopAnchorVerdict, currentTurnBoundary, latestGoalChangeSeq,
  readGoalAuthorization, qualifyAgent, registerForAgent, revalidateAll,
  refreshAuthorization, loadOfficialRefs, disposeEntry, bindAdmission,
  agentEntries, pendingWrites, checkCallbacks, executeResume,
  disarmObservations, mapResumeError, receiptSnapshot, receiptProblem,
  GoalToolError, GOAL_OUTPUT_SCHEMA
};
