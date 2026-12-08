/**
 * 目标继续（`async_goal` 行，需求 3.5；设计 3.7）。本行是 bundle 补丁里的
 * **独立接线行**（`toolName: async_goal`）：不注册任何全局工具，只给资格成立
 * 的**顶层 Agent 作用域**登记一个 `async_goal` 定义、一段目标继续指引与一个
 * 组稿期守卫变量。
 *
 * 许可模型（设计 3.7.1／3.7.3）：
 * 1. **登记不等于许可**。资格成立即登记（开关关闭也不撤登记），登记对象本身
 *    不向模型授予任何执行权限。
 * 2. **每次组稿授予一次请求许可**。组稿期守卫变量读当前授权：`enabled` 时
 *    记下本轮装配的 `context.signal` 与装配世代；`disabled`／`unknown` 时在
 *    宿主收集工具定义之前撤下本次组稿的工具、指引与变量。宿主每步只组稿一次
 *    （`dsh-agent-loop` preStep），因此开放步骤内不会再发生组稿。
 * 3. **`agent/pre-step` 只按同一 signal 对象配对**，把组稿标记绑定为
 *    `(turn, step)` 的许可记录（含授予时的授权修订与授权代、消费位）。signal
 *    不一致或无 signal 时清除标记、不绑定。
 * 4. **执行入口核对许可后原样 CAS**：参数、派发形态、Agent 身份／顶层／
 *    发起者、装配世代、许可记录（存在、同一世代、未消费）、资格、目标现状
 *    （`phase === 'paused'` 且轮次未用尽），然后消费许可并把原始
 *    `{id, revision}` 交给 `goals.resume`。写入结果未确认时统一
 *    `goal.error.unconfirmed`，不自动重试、不改调原生工具。
 *
 * 已知限制（需求 3.5）：旧版 DSH 没有在目标实际写入的瞬间再次核验许可的
 * 接口；插件保留执行入口的全部核对，宿主对目标 ID、修订与轮次的检查不变。
 * 宿主也没有签发不可伪造派发凭证的公开接口，派发归属按执行上下文认定，属于
 * 交验材料中的未满足验证项，不写成已通过。
 *
 * 关闭后的撤下（设计 2.1.1）：正常路径由下一次组稿的守卫变量撤下三项；
 * 撤下抛错时把失败句柄与定义对象保留在按 Agent 的 `retiredEntries`，在下一次
 * 组稿或复验时重试。宿主接口没有撤下入口时保留旧定义对象并标为不可用，重开
 * 时复用该对象，不新建同名定义。
 *
 * 操作者一侧的诊断（logger）与开发期断言用英文短句，模型可见文案一律经
 * `lib/text.js` 的词典键。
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

/** 授权状态：行装载后由 refreshAuthorization 维护。 */
const AUTH_UNKNOWN = 'unknown';
const AUTH_ENABLED = 'enabled';
const AUTH_DISABLED = 'disabled';

/** 浏览器状态流的服务身份（需求 5.7.4「授权无法确认」行的数据源）。 */
const GOAL_SERVICE_KEY = 'asyncToolsGoal';
const GOAL_NAMESPACE = 'async-tools-goal';

/** 退役形态：暂时撤下失败／宿主接口无撤下。 */
const RETIRED_TEMPORARY = 'temporary';
const RETIRED_UNAVAILABLE = 'unavailable';

/** 官方锚模块导入缓存：installAnchor → Promise<refs|null>。 */
const refsCache = new Map();
/** 逐 Agent 装配登记：agent.id → entry。 */
const agentEntries = new Map();
/**
 * 按 Agent 的退役登记：agent.id → {
 *   agent, id, kind, tool, lang, official,
 *   disposeTool, disposeSection, disposeVariable, pending, toolUnremovable
 * }。暂时性撤下失败的 `pending` 列出仍需重试的句柄名；接口无撤下的记录
 * `pending` 为空、重开时复用旧定义对象。
 */
const retiredEntries = new Map();
/** 授权状态流（行级单份；多行装载时共享模块级状态，状态来源同一设置）。 */
let authStatus = AUTH_UNKNOWN;
/** 授权事实单调序：每次状态翻转递增，浏览器状态流与许可记录对账用。 */
let authRevision = 0;
/** 授权代：与授权事实同点递增，许可记录保存授予时的值（执行时不比较）。 */
let authGeneration = 0;
/** 状态流服务世代（每实例自增；随 `state()` 回执带出）。 */
let serviceGenerationCounter = 0;
/** 装配代际：每次登记／撤下递增，执行入口核对闭包所属装配。 */
let generationCounter = 0;

// ─── 授权读取（设计 3.7.2）────────────────────────────────────────────────

/**
 * 读当前授权事实（设计 3.7.2）。写时刻权威口径分三层（失效安全方向＝不可确认）：
 * 1. **在途开关翻转**＝unknown——编辑已进入宿主提交链（候选过
 *    `internal/config` waterfall）但宿主尚未提交生效；期间活 Ref 与快照都还是
 *    旧值，不能冒充确认值；
 * 2. **活配置现值**（`readLiveSettings`）——宿主行 fiber.config 现物化，不经
 *    事件派发链：提交生效后的值即使快照更新尚未追上也按现值为准；物化失败
 *    （合法性不明）＝unknown；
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

// ─── 资格链（设计 3.7.1）──────────────────────────────────────────────────

/**
 * 对单个 Agent 做完整资格判定。任何一跳失败返回 null；成功返回捕获的官方
 * 运行时事实（后续所有一致性核对待复用同一批对象，不重复扫描注册表）。
 *
 * 判定序（设计 3.7.1）：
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

// ─── 回合边界与目标现状（设计 2.4、3.7.3）────────────────────────────────

/**
 * 会话投影的回合／步骤边界（openTurnStartSeq／lastStepStartSeq／
 * lastStepBoundary）。任一缺席、步骤已结束或 step 事件形状不符 → null
 * （新回合与步骤身份不可证）。`lastStepBoundary.kind === 'start'` 拒绝步骤
 * 结束后、下一 `step/start` 前的迟到调用（M3）。
 * @param {object} ctx - 本行 ctx（静态 inject 已含 sessionProjections）。
 * @param {object} session - 目标会话。
 * @returns {{openTurnStartSeq: number, turn: number, step: number}|null}
 *   当前回合首消息序号与本步身份。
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
  const lastStepBoundary = boundary.lastStepBoundary;
  if (lastStepBoundary === null || typeof lastStepBoundary !== 'object'
    || lastStepBoundary.kind !== 'start') return null;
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
 * 目标现状判定（设计 2.4）：只认 `phase === 'paused'` 与轮次未用尽。
 * `active`（无论是否已停止自动续轮）、`blocked`、`complete` 都不能继续；
 * 插件不判断暂停来源，不要求新回合或暂停时点证据。
 * @param {object} goal - 官方 `goals.get` 返回值。
 * @returns {'resumable'|'not-resumable'} 判定。
 */
function goalStatusVerdict(goal) {
  if (goal === null || typeof goal !== 'object') return 'not-resumable';
  if (goal.phase !== 'paused') return 'not-resumable';
  if (Number.isInteger(goal.maxGoalRounds) && goal.roundsStarted >= goal.maxGoalRounds) return 'not-resumable';
  return 'resumable';
}

// ─── 装配登记与退役（设计 2.1.1、3.7.2）──────────────────────────────────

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
 * 顶层判定（设计 3.7.1）：Agent 对象在宿主根名册 `agents.roots()` 中才是顶层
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
 * 同步复核一既有装配是否仍然成立（资格丢失、名册变化后调用）。
 * 只重验**同步可证**的部分（活体、身份、顶层、视图、模式），不重扫注册表，
 * 也不读取授权：许可由组稿时刻产生，后续开关读数不撤销已授予的许可。
 * @param {object} ctx - 本行 ctx。
 * @param {object} entry - 装配登记。
 * @returns {boolean} true＝仍然成立。
 */
function registrationStillValid(ctx, entry) {
  if (agentEntries.get(entry.agent.id) !== entry) return false;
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
  return true;
}

/**
 * 把已登记定义改写为「不可用」显示文本。暂时性撤下失败用中性文案，宿主接口
 * 无撤下时用占位文案（设计 2.1.1／8.3）。改写失败只影响显示回退，可见性判定
 * 仍以守卫变量的撤下为准。
 * @param {object} tool - 已登记定义对象。
 * @param {string} lang - 语言档。
 * @param {'temporary'|'unavailable'} kind - 退役形态。
 * @returns {void}
 */
function markDefinitionUnavailable(tool, lang, kind) {
  try {
    if (tool === null || typeof tool !== 'object') return;
    if (typeof tool.description !== 'string') return;
    tool.description = t(lang, kind === RETIRED_TEMPORARY
      ? 'goal.definition.temporary'
      : 'goal.definition.unavailable');
  } catch { /* 显示回退失败不阻断撤下 */ }
}

/**
 * 撤下一个 Agent 的整套装配（工具＋段＋变量；幂等；世代随撤下递增）。
 *
 * 先保存三项句柄与定义对象，再逐个撤下；暂时抛错的句柄与旧对象进入
 * `retiredEntries`，在下一次组稿或复验时重试。宿主接口没有撤下入口（注册
 * 返回的不是函数）时保留旧对象、标为不可用，重开时复用。
 * @param {object} entry - 装配登记。
 */
function disposeEntry(entry) {
  if (entry === undefined || entry === null) return;
  if (agentEntries.get(entry.agent.id) === entry) agentEntries.delete(entry.agent.id);
  entry.pendingAssembly = null;
  const record = {
    agent: entry.agent,
    id: entry.agent.id,
    kind: RETIRED_TEMPORARY,
    tool: entry.tool,
    lang: entry.lang,
    entryRef: entry.entryRef,
    official: entry.official,
    disposeTool: typeof entry.disposeTool === 'function' ? entry.disposeTool : undefined,
    disposeSection: typeof entry.disposeSection === 'function' ? entry.disposeSection : undefined,
    disposeVariable: typeof entry.disposeVariable === 'function' ? entry.disposeVariable : undefined,
    pending: [],
    toolUnremovable: entry.disposeTool === undefined
  };
  entry.disposeTool = undefined;
  entry.disposeSection = undefined;
  entry.disposeVariable = undefined;
  generationCounter += 1;
  const handles = [
    ['variable', record.disposeVariable],
    ['section', record.disposeSection],
    ['tool', record.disposeTool]
  ];
  for (const [kind, dispose] of handles) {
    if (typeof dispose !== 'function') continue;
    try {
      dispose();
    } catch {
      record.pending.push(kind);
    }
  }
  const unremovable = record.disposeTool === undefined
    || record.disposeSection === undefined || record.disposeVariable === undefined;
  if (record.pending.length > 0) {
    markDefinitionUnavailable(record.tool, record.lang, RETIRED_TEMPORARY);
    retiredEntries.set(record.id, record);
    return;
  }
  if (unremovable) {
    record.kind = RETIRED_UNAVAILABLE;
    markDefinitionUnavailable(record.tool, record.lang, RETIRED_UNAVAILABLE);
    retiredEntries.set(record.id, record);
  }
}

/**
 * 重试退役登记的撤下。只重试上次失败的句柄；全部成功即清理退役登记。
 * @param {object} record - 退役登记。
 * @returns {boolean} true＝没有待重试的失败句柄。
 */
function retryRetiredDisposals(record) {
  if (record === undefined || record === null) return true;
  if (record.kind === RETIRED_UNAVAILABLE) return true;
  if (record.pending.length === 0) return true;
  const remaining = [];
  for (const kind of record.pending) {
    const dispose = kind === 'tool' ? record.disposeTool
      : kind === 'section' ? record.disposeSection : record.disposeVariable;
    if (typeof dispose !== 'function') {
      remaining.push(kind);
      continue;
    }
    try {
      dispose();
    } catch {
      remaining.push(kind);
    }
  }
  record.pending = remaining;
  return remaining.length === 0;
}

/**
 * 读取并结算某 Agent 的退役登记：暂时性失败重试成功即清除；接口无撤下时保留
 * 记录供重开复用；仍在失败时报告阻断，暂不登记新对象。
 * @param {object} agent - 目标 Agent。
 * @returns {{reuse?: object}} 登记准备结果。
 */
function prepareRetired(agent) {
  const record = retiredEntries.get(agent.id);
  if (record === undefined) return {};
  if (record.agent !== agent) {
    retiredEntries.delete(agent.id);
    return {};
  }
  if (record.kind === RETIRED_UNAVAILABLE) {
    // 复用即转移所有权：定义对象交由新条目使用，退役登记不再单独重试。
    retiredEntries.delete(agent.id);
    return { reuse: record };
  }
  // 暂时性撤下失败：先重试；成功则按新对象重新登记，仍失败则复用旧对象
  // （设计 2.1.1——重开不新建同名定义）。复用后撤销退役登记：记录里的
  // disposer 与新条目共享，若保留，后续任一次重试成功都会撤下正在使用的
  // 工具/指引/变量；所有权转给新条目的 `dispose*`，由它承担下一次撤下。
  if (record.pending.length > 0 && !retryRetiredDisposals(record)) {
    retiredEntries.delete(agent.id);
    return { reuse: record };
  }
  retiredEntries.delete(agent.id);
  return {};
}

/** 组稿期就地重试暂时性撤下失败（不登记新对象，交由复验补挂）。 */
function retryRetiredForAgent(agent) {
  const record = retiredEntries.get(agent.id);
  if (record === undefined || record.agent !== agent) return;
  if (record.kind === RETIRED_UNAVAILABLE) return;
  if (record.pending.length === 0 || retryRetiredDisposals(record)) retiredEntries.delete(agent.id);
}

/** 撤下与清理某 Agent 的全部退役句柄（Agent 处置／行卸载）。 */
function dropRetiredForAgent(agent) {
  const record = retiredEntries.get(agent.id);
  if (record === undefined) return;
  if (record.agent === agent) {
    if (record.kind !== RETIRED_UNAVAILABLE) retryRetiredDisposals(record);
    retiredEntries.delete(agent.id);
  }
}

// ─── 工具体（许可核对＋同一同步段写路径）──────────────────────────────────

/**
 * 工具体（许可核对＋写路径）。拒绝路径全部抛 `GoalToolError`（携带词典键与
 * 插值），由 defineTool 的包装转成模型可见错误；成功返回结构化结果＋提示。
 * 执行体通过定义对象上的可变 `owner`／`ownerGeneration` 找到当前装配，使
 * 宿主接口无撤下入口时重开的旧对象能复用。
 * @param {object} ctx - 本行 ctx。
 * @param {object} entry - 装配登记。
 * @param {number} capturedGeneration - 所属装配代际。
 * @param {{action: string, goal_id: string, revision: number}} args - 调用参数。
 * @param {object} exec - 工具执行环境（agent／signal／parent）。
 * @returns {object} 结构化输出。
 */
async function executeResume(ctx, entry, capturedGeneration, args, exec) {
  const lang = currentAgentLang();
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
  // PTC 三拒绝点之一：嵌套调用（exec.parent 在场）不是顶层直接调用。
  if (exec?.parent !== undefined) {
    throw new GoalToolError('error.goal.combinationUnsupported');
  }
  if (entry === undefined || entry === null) {
    throw new GoalToolError('error.goal.authorizationInvalid');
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
  // 许可记录：本次调用必须属于当前活动回合的当前步骤，且许可未消费。
  const boundary = currentTurnBoundary(ctx, agent.session);
  if (boundary === null) {
    throw new GoalToolError('error.goal.noNewTurn');
  }
  const admitted = entry.admission.get(`${boundary.turn}:${boundary.step}`);
  if (admitted === undefined || admitted.consumed !== false
    || admitted.generation !== entry.generation || admitted.generation !== capturedGeneration) {
    throw new GoalToolError('error.goal.noNewTurn');
  }
  // 目标现状：先读官方目标，再核对 ID／修订与 paused＋轮次。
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
  if (goalStatusVerdict(goal) !== 'resumable') throw new GoalToolError('error.goal.notResumable');
  // 写路径：消费许可后把原始 {id, revision} 原样交给宿主做 CAS。许可在
  // 宿主调用前的同步段内消费，同一请求的第二次写入不再放行。
  admitted.consumed = true;
  let updated;
  try {
    updated = entry.official.goals.resume(agent, { id: goalId, revision });
  } catch (error) {
    throw mapResumeError(error);
  }
  // 回执快照＋判读＋组装同段（GOAL-RESULT-UNKNOWN）：宿主回执每字段只读一次
  // 成纯值，判读与组装吃同一份快照——坏回执一律按写入结果未确认在插件内拦下。
  let snapshot;
  try {
    snapshot = receiptSnapshot(updated);
  } catch {
    snapshot = null;
  }
  if (snapshot === null || receiptProblem(snapshot) !== null) {
    throw new GoalToolError('goal.error.unconfirmed');
  }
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
 * 把 `goals.resume` 的失败映射为**写入结果未知**（设计 2.5）。宿主 `resume`
 * 抛错一律按 `goal.error.unconfirmed` 报告（指向原生 `get_goal` 复查、禁止自动
 * 重试、不换修订或目标再试）——宿主 `commit` 可在追加入账后才因观察者抛错，
 * 同码同形的宿主错误不构成写前出处自证。不读取抛出对象的任何属性。
 * @returns {GoalToolError} 结果未知的错误。
 */
function mapResumeError() {
  return new GoalToolError('goal.error.unconfirmed');
}

/**
 * 宿主回执快照：每个字段**只读一次**成普通值（022 同构移植，适配 021 回执
 * 形态——本包只消费 id／revision／phase／activation／roundsStarted／
 * maxGoalRounds）。带状态 getter 可在两次读取之间变值——判读与组装都只吃
 * 这份快照，校验的就是将要返回的同一个值。读属性即抛（Proxy 陷阱）由调用方
 * 按写入结果未确认承接。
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
 * 全部通过才登记。登记不以开关为前置条件；同一 Agent ID 在册的是别的对象
 * 时，先撤下旧条目再登记。
 * @param {object} ctx - 本行 ctx。
 * @param {object} agent - 目标 Agent。
 * @returns {Promise<boolean>} true＝装配成功。
 */
async function registerForAgent(ctx, agent) {
  if (!isRootAgent(ctx, agent)) return false;
  const existing = agentEntries.get(agent.id);
  if (existing !== undefined && existing.agent === agent) return true;
  const prep = prepareRetired(agent);
  const official = prep.reuse !== undefined ? prep.reuse.official : await qualifyAgent(ctx, agent);
  if (official === null) return false;
  // await 之后复核顶层：资格判定让出期间 Agent 可能已离开根名册。
  if (!isRootAgent(ctx, agent)) return false;
  const generation = ++generationCounter;
  const lang = currentAgentLang();
  let tool;
  let entry;
  let entryRef;
  let pending = new Set();
  if (prep.reuse !== undefined) {
    // 复用旧定义对象：更新说明与语言，只重新登记已成功撤下的句柄；仍挂在
    // 宿主上的失败句柄沿用旧句柄（设计 2.1.1）。
    const reused = prep.reuse;
    pending = new Set(reused.pending ?? []);
    tool = reused.tool;
    entryRef = reused.entryRef ?? { current: null };
    entry = {
      agent, generation, official,
      tool, lang: reused.lang, entryRef,
      disposeTool: pending.has('tool') ? reused.disposeTool : undefined,
      disposeSection: pending.has('section') ? reused.disposeSection : undefined,
      disposeVariable: pending.has('variable') ? reused.disposeVariable : undefined,
      admission: new Map(), admissionTurn: -1, pendingAssembly: null
    };
    entryRef.current = entry;
    if (!syncEntryLanguage(entry, true)) {
      ctx.logger?.warn?.(
        `${LOG_PREFIX} goal definition text could not be restored for agent ${String(agent.id ?? '(unknown)')}`
      );
      retiredEntries.set(agent.id, reused);
      return false;
    }
  } else {
    tool = defineTool({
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
          return await executeResume(ctx, tool.owner, tool.ownerGeneration, args ?? {}, exec);
        } catch (error) {
          if (error instanceof GoalToolError) {
            throw new Error(t(currentAgentLang(), error.key, error.values));
          }
          throw error;
        }
      }
    });
    entryRef = { current: null };
    entry = {
      agent, generation, official,
      tool, lang, entryRef,
      disposeTool: undefined, disposeSection: undefined, disposeVariable: undefined,
      admission: new Map(), admissionTurn: -1, pendingAssembly: null
    };
    entryRef.current = entry;
  }
  tool.owner = entry;
  tool.ownerGeneration = generation;
  // 同一 Agent ID 换成新对象时先撤下旧条目的三项再登记，与 revalidateAll
  // 同序：宿主对同一作用域内的重名登记抛错，旧条目在场时新条目登记不上。
  const stale = agentEntries.get(agent.id);
  if (stale !== undefined) disposeEntry(stale);
  try {
    const registerTool = prep.reuse === undefined
      || (!pending.has('tool') && prep.reuse.disposeTool !== undefined);
    if (registerTool) {
      const disposeTool = agent.ctx.tools?.register(tool);
      // 注册返回的不是函数＝宿主接口没有撤下入口：保留定义对象，关闭时按
      // 不可用形态处理（设计 2.1.1）。
      if (typeof disposeTool === 'function') entry.disposeTool = disposeTool;
    }
    const promptService = typeof agent.ctx.get === 'function' ? agent.ctx.get('systemPrompt') : undefined;
    let order;
    try {
      order = promptService?.getSectionOrder?.('TOOL_GOAL');
    } catch { order = undefined; }
    if (!pending.has('section')) {
      const disposeSection = promptService?.section?.({
        name: GOAL_SECTION_NAME,
        order,
        text: () => t(currentAgentLang(), 'goal.continuation')
      });
      entry.disposeSection = typeof disposeSection === 'function' ? disposeSection : undefined;
    }
    if (!pending.has('variable')) {
      const disposeVariable = promptService?.variable?.(GOAL_VARIABLE_NAME, (context) => {
        admissionVariable(ctx, entryRef.current, context);
        return undefined;
      });
      entry.disposeVariable = typeof disposeVariable === 'function' ? disposeVariable : undefined;
    }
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
 * 定义语言跟随（设计 2.6）：当前快照语言与装配时不同，就按 5.2 的同一做法
 * 就地改写已登记定义的工具说明与三个参数说明，并记下新的语言。不注销再登记：
 * 登记对象与代际不变，同一步内已获许可的调用不因换语失效。`force` 用于复用
 * 旧对象时恢复被标为不可用的说明文本。
 * 先核对三个参数节点都在且说明是字符串，再把四段文本全部构建完才写入；文本
 * 构建抛错、任一节点无法确认或任一写入抛错时返回 false——不改写（写入中途
 * 抛错时已写入的恢复原值）、不记新语言。
 * @param {object} entry - 装配登记。
 * @param {boolean} [force] - true＝即使语言相同也重写（复用旧对象时恢复文本）。
 * @returns {boolean} true＝语言已一致，或已改写成功。
 */
function syncEntryLanguage(entry, force = false) {
  const lang = currentAgentLang();
  if (!force && lang === entry.lang) return true;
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
 * 组稿期守卫变量（设计 3.7.1）：SystemPrompt.assemble 先求全部变量再收集
 * 工具段——变量求值时同步复核装配仍在并把定义文本换到当前语言，再按当前
 * 授权决定本次请求是否可见：`enabled` 时记下组稿 signal 与装配世代，等待
 * `agent/pre-step` 配对；`disabled`／`unknown` 时撤下本次组稿的工具、指引与
 * 变量，但已有可配对标记（更早一次开启组稿、尚未 pre-step）时保留标记与登记
 * （设计 3.4）——本次非请求组稿可能仍看见旧定义，拿不到新许可。返回值恒
 * undefined。
 * @param {object} ctx - 本行 ctx。
 * @param {object} entry - 装配登记。
 * @param {object} context - 组稿上下文（含 agent、signal）。
 */
function admissionVariable(ctx, entry, context) {
  const agent = context?.agent;
  if (agent === undefined || agent !== entry.agent) return;
  if (agentEntries.get(agent.id) !== entry) {
    // 旧登记的变量句柄在撤下失败时仍可能被宿主调用：清除标记、重试退役，
    // 不授予任何新许可。
    entry.pendingAssembly = null;
    retryRetiredForAgent(agent);
    return;
  }
  const status = readGoalAuthorization().status;
  if (status !== AUTH_ENABLED) {
    // 设计 3.4：关闭／未知只清不可配对的旧标记，不覆盖已有可配对标记。
    // 已有标记属于更早一次开启组稿且尚未 pre-step 的请求；撤下共享定义会
    // 连带毁掉它的工具可见性，因此保留该标记与登记，本次非请求组稿仍可能
    // 看见旧定义（共享登记残余），其 pre-step 不会取得新许可。
    const pending = entry.pendingAssembly;
    const pairable = pending !== null && pending !== undefined
      && pending.generation === entry.generation
      && pending.signal !== undefined;
    if (pairable) return;
    entry.pendingAssembly = null;
    disposeEntry(entry);
    return;
  }
  if (!registrationStillValid(ctx, entry) || !syncEntryLanguage(entry)) {
    disposeEntry(entry);
    return;
  }
  // 本次组稿授予许可候选：只有 pre-step 携带同一 signal 对象时才绑定。
  entry.pendingAssembly = { generation: entry.generation, signal: context?.signal };
}

// ─── 浏览器状态流服务（需求 5.7.4 授权无法确认行）────────────────────────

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

  /** 当前授权状态快照（每次现读，不缓存模块态——快照缺席／降级即刻反映）。 */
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
 * - `agent/pre-step`（waterfall）：把组稿期标记按同一 signal 绑定为
 *   `(turn, step)` 的许可记录；
 * - `internal/status`／`tools/change`：官方运行时与名册变化 → 全量复验；
 * - 刷新总线（onSettingsChanged）：设置提交 → 授权读数与全量复验。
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
  entryContext = ctx;
  ctx.effect(() => () => {
    if (entryContext === ctx) entryContext = null;
  }, 'async-tools: goal wiring');

  const disposers = [];
  disposers.push(ctx.on('agent/created', (payload) => {
    // 载荷形状＝{agent, source, signal?}（`dsh-agent/lib/index.js` :581-585）。
    // 登记不以创建时刻的授权态为前置条件；子 Agent 由入口的顶层判定排除。
    const agent = payload?.agent;
    if (agent === undefined || agent === null) return;
    void registerForAgent(ctx, agent).catch(() => { /* 注册失败＝不合资格，零可见 */ });
  }));
  disposers.push(ctx.on('agent/disposed', (payload) => {
    // 载荷形状＝{agent}（`dsh-agent/lib/index.js` :549-554）。
    const agent = payload?.agent;
    const entry = agentEntries.get(agent?.id);
    if (entry !== undefined && entry.agent === agent) disposeEntry(entry);
    dropRetiredForAgent(agent);
  }));
  disposers.push(ctx.on('agent/pre-step', (payload, next) => {
    try { bindAdmission(payload); } catch { /* 绑定失败＝该步无许可，工具体拒绝 */ }
    // waterfall 监听必须放行内层：不调 next 等于否决宿主步骤。next 缺席
    //（事件被以非 waterfall 形态派发）时无从放行，直接返回。
    if (typeof next === 'function') return next();
  }));
  disposers.push(ctx.on('internal/status', (runtime) => {
    if (runtime === undefined || runtime === null) return;
    scheduleRevalidate(ctx);
  }));
  disposers.push(ctx.on('tools/change', () => {
    scheduleRevalidate(ctx);
  }));
  disposers.push(onSettingsChanged(() => { refreshAuthorization(ctx); }));

  ctx.effect(() => {
    new GoalStatusService(ctx);
    return () => { /* Service 随 ctx 处置自撤（同 ask 接线服务成例） */ };
  }, 'async-tools: goal status service');

  ctx.effect(() => () => {
    // 行重载先退役旧代（disposeEntry 撤三句柄并递增世代），再清退役登记。
    for (const entry of [...agentEntries.values()]) disposeEntry(entry);
    for (const record of [...retiredEntries.values()]) {
      if (record.kind !== RETIRED_UNAVAILABLE) retryRetiredDisposals(record);
    }
    retiredEntries.clear();
    for (const dispose of disposers.splice(0)) {
      try { dispose(); } catch { /* 行卸载清理不阻断 */ }
    }
  }, 'async-tools: goal wiring listeners');

  refreshAuthorization(ctx);
}

/**
 * pre-step 绑定（设计 3.4）：组稿标记 → 本步许可。只接受组稿期 `context.signal`
 * 与 `agent/pre-step` 载荷 signal **同一对象**的配对；不一致、任一侧无 signal
 * 或标记缺席时清除标记、不绑定。新回合清空旧许可；记录上限 64。
 * @param {object} payload - waterfall 载荷（{agent, turn, step, signal}）。
 */
function bindAdmission(payload) {
  const agent = payload?.agent;
  if (agent === undefined) return;
  // 设计 3.4：pre-step 是撤下失败后的稳定重试钩子，即使当前没有装配条目
  // 也要先重试，不能只等 revalidateAll／下一次组稿。
  retryRetiredForAgent(agent);
  const entry = agentEntries.get(agent.id);
  if (entry === undefined || entry.agent !== agent) return;
  const pending = entry.pendingAssembly;
  entry.pendingAssembly = null;
  if (pending === null || pending === undefined) return;
  if (pending.signal === undefined || payload.signal === undefined) return;
  if (pending.signal !== payload.signal) return;
  if (entry.admissionTurn !== payload.turn) {
    entry.admission.clear();
    entry.admissionTurn = payload.turn;
  }
  entry.admission.set(`${payload.turn}:${payload.step}`, {
    generation: entry.generation,
    authRevision,
    authGeneration,
    granted: true,
    consumed: false,
    turn: payload.turn,
    step: payload.step,
    signal: payload.signal
  });
  while (entry.admission.size > 64) {
    const oldest = entry.admission.keys().next().value;
    entry.admission.delete(oldest);
  }
}

// ─── 授权状态机与复验 ─────────────────────────────────────────────────────

/**
 * 刷新授权状态（设置提交、行装载）。状态翻转时递增事实序与授权代并发布失效
 * 通知；不再因关闭撤下登记（登记本身不是许可），只做全量复验以补挂缺登记、
 * 撤下失配旧代。
 * @param {object} ctx - 行 ctx。
 */
function refreshAuthorization(ctx) {
  const status = readGoalAuthorization().status;
  if (status !== authStatus) {
    authStatus = status;
    authRevision += 1;
    authGeneration += 1;
    try {
      ctx.emit('settings/document-updated', GOAL_NAMESPACE, authRevision);
    } catch { /* 通知失败不影响状态机本身；客户端按重连／保存结算时重读 */ }
  }
  void revalidateAll(ctx);
}

/**
 * 全量复验：对在册 Agent 逐个同步复核，失配撤下重挂；对不在册的新 Agent
 * 补挂，非顶层 Agent 不补挂（`registerForAgent` 入口的顶层判定）。同一轮先
 * 重试 `retiredEntries` 的撤下。`internal/status` 在装载风暴期高频到达——
 * 用微任务级合并压成一次实际扫描；并发调用共享同一次在途扫描，避免同一轮
 * 重复登记与撤下。
 * @param {object} ctx - 行 ctx。
 */
let revalidateQueued = false;
/** 同一 ctx 的在途全量复验（WeakMap 随 ctx 回收）。 */
const revalidateFlights = new WeakMap();
function scheduleRevalidate(ctx) {
  if (revalidateQueued) return;
  revalidateQueued = true;
  void Promise.resolve().then(() => {
    revalidateQueued = false;
    void revalidateAll(ctx);
  });
}

async function revalidateAll(ctx) {
  const inFlight = revalidateFlights.get(ctx);
  if (inFlight !== undefined) return inFlight;
  const run = runRevalidate(ctx).finally(() => {
    if (revalidateFlights.get(ctx) === run) revalidateFlights.delete(ctx);
  });
  revalidateFlights.set(ctx, run);
  return run;
}

async function runRevalidate(ctx) {
  let agents;
  try { agents = ctx.agents.list(); } catch { return; }
  const seen = new Set();
  for (const agent of agents) {
    if (!agent || agent.ctx === undefined) continue;
    seen.add(agent.id);
    retryRetiredForAgent(agent);
    const entry = agentEntries.get(agent.id);
    if (entry !== undefined && entry.agent === agent && registrationStillValid(ctx, entry)) continue;
    if (entry !== undefined) disposeEntry(entry);
    try { await registerForAgent(ctx, agent); } catch { /* 不合资格＝零可见 */ }
  }
  for (const [id, entry] of [...agentEntries]) {
    if (!seen.has(id)) disposeEntry(entry);
  }
  for (const [id, record] of [...retiredEntries]) {
    if (!seen.has(id)) dropRetiredForAgent(record.agent);
  }
}

// ─── 测试支持（受控夹具的进程内检视；不进产品路径）────────────────────────

export const __internals = {
  AUTH_ENABLED, AUTH_DISABLED, AUTH_UNKNOWN,
  GOAL_SERVICE_KEY, GOAL_NAMESPACE, GOAL_SECTION_NAME, GOAL_VARIABLE_NAME,
  RETIRED_TEMPORARY, RETIRED_UNAVAILABLE,
  goalStatusVerdict, currentTurnBoundary,
  readGoalAuthorization, qualifyAgent, registerForAgent, revalidateAll,
  refreshAuthorization, loadOfficialRefs, disposeEntry, retryRetiredDisposals,
  bindAdmission, agentEntries, retiredEntries, executeResume,
  mapResumeError, receiptSnapshot, receiptProblem,
  GoalToolError, GOAL_OUTPUT_SCHEMA
};
