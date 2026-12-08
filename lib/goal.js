/**
 * 目标继续 async_goal（需求 §3.5／§8.5；设计 §3.7 本轮修订）：宿主行侧引擎。
 *
 * ## 概览
 *
 * 宿主行（无 `toolName` 的那一行）在装载时创建本引擎并 `attach()`：
 *
 * - **资格链**（设计 3.7.1）：经 `profileContext.installAnchor` 解析官方包
 *   （dsh-tool-goal／dsh-goal／dsh-session／dsh-scope／dsh-tool-executor-native）
 *   取得**同源模块对象**；按 `ctx.registry` 取官方 apply 的活动 fiber（行证据＝
 *   每个 fiber 的 **`fiber.entry` 反向引用**），要求模块对象同一、未被停用、
 *   行作用域＝`scopeParentOf(scopeOf(agent))`；服务（tools/goals）经该真实行
 *   上下文解析；执行器须为官方 NativeToolExecutor（PTC 恒不合资格）；原生三
 *   目标工具对 Agent 可见。
 * - **登记**：`agent/created` 与行激活补扫时，向该顶层 Agent 的
 *   `agent.ctx.tools` 以 `{when}` 条件注册 async_goal（宿主 ToolLayer 的按代理
 *   通道；随 agent 作用域纤维处置撤销）。子代理不注册——不可见比条件拒绝更强。
 *   登记本身不授予任何权限（登记对象不是许可）。
 * - **许可（when）**：每步 `tools.resolve` 对登记定义求值 `when(context)`：现读
 *   开关（活值→快照，见 `readAuthorization`）、非子代理、注册表持有同一 Agent、
 *   顶层、Native 执行器、完整资格链；全部成立才返回 true 并记一条**请求许可**
 *   （Agent、阶段 signal、授予时授权代、资格事实与开放回合起点）。
 * - **组稿**：`system-prompt/assemble` waterfall（prepend）在 `next()` 之后按该
 *   步骤的许可记录（以阶段 signal 配对）绑定 `context.toolSet`，并注入
 *   `async-tools:goal-continuation` 指引段。此步不读当前开关、不比较授权代：
 *   关闭前已获许可的请求不因之后关闭失去许可（M2）。
 * - **执行**：同步核对（参数→PTC 嵌套拒收→Agent 活性→顶层→许可记录未消费→
 *   资格复验→开放回合且步骤仍在执行→目标 `paused`＋轮次→原样 CAS→回执）后
 *   才调用宿主 `goals.resume(agent, ref)`。步骤身份只用 `exec.toolSet` 绑定：
 *   宿主派发前会把 `exec.signal` 换成新 AbortSignal，执行期不比较 signal（M1）。
 *
 * ## 许可模型（设计 2.1／2.3，M10）
 *
 * 许可在 DSH 为一次模型请求选定工具清单时授予：只有 `enabled` 读数才授予；读取
 * 失败、配置降级、有效值未知、在途提交未落定一律不授予。许可只在该请求内有效：
 * 关闭前已获许可的请求不失格；关闭后新组装的请求不授予、重新组稿不继承；重新
 * 开启只对新组装请求生效，不补发旧请求。许可在通过写前核对、准备调用宿主时消费
 * 一次——同一请求内第二次写入不再放行，写前核对失败的调用不消费。
 *
 * **传输重试的观测界限（M10，主代理决定，待需求负责人书面确认）**：宿主无法区分
 * 同一请求的传输重试与首发；本实现把同一请求内的传输重试视为同一请求（仍受
 * 「恰好一次写入」约束），关闭后**新的模型请求或重新组稿**不得沿用旧许可。
 * 8.5.5 在交验材料中列为未满足项，不写成已通过。
 *
 * ## 已知限制（需求 3.5；设计 2.5）
 *
 * - 旧版 DSH 没有在目标实际写入瞬间再次核验许可或取消状态的接口。保留执行入口
 *   能够进行的核对与宿主自身对 ID／修订／轮次的检查；若许可在插件核对后、宿主
 *   写入前失效，旧版宿主可能仍完成写入。不据此停供，也不把写入后读回失败当成
 *   可证明的零写入。
 * - 「调用确由 DSH 派发」按宿主执行上下文认定（`exec` 由工具管线传入、定义只挂
 *   在本包登记处、无其他调用入口、非 PTC 嵌套）；旧版宿主没有签发不可伪造派发
 *   凭证的公开接口——8.5.3／8.5.5 登记为未满足验证项（M11）。
 * - 顶层判定优先用宿主根名册 `agents.roots()`；0.2.2 rc.5 无该接口，按会话元数据
 *   `origin === 'subagent'` 排除子代理（观测界限，登记于交验事实）。
 *
 * ## 写入结果分类（设计 2.5 错误报告）
 *
 * 宿主 `resume` 无可信分段错误来源（append 已提交后 emit 可抛）——**全部宿主抛错
 * ＝写入结果未知**（`goal.error.unconfirmed`：原生 `get_goal` 核对、不自动重试）。
 * 本包自有写前码（调用宿主之前自抛）＝确定拒绝。坏回执（非对象、`{}`、数组，或
 * 字段缺失／类型错／枚举外）与本包组装失败同按结果未知；回执字段只读一次成普通值，
 * 判读与组装吃同一份快照。
 *
 * ## 有意差异与边界
 *
 * - 宿主原生 `update_goal` 不允许模型继续 paused；本工具按需求 3.5 放开 paused
 *   （不分暂停来源，也不要求日志证明暂停时点或暂停后已另开一轮）。
 * - `active`（无论是否已停止自动续轮）、`blocked`、`complete`、轮次用尽一律
 *   不继续（`goal.error.notResumable`）。
 * - 参数只有一个可判别对象 `expected`（严格 `{id,revision}`，拒绝未知字段）。
 *
 * @module dsh-async-tools/lib/goal
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ToolArgsError } from '@deepseek-ai/dsh-tools';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { LOG_PREFIX } from './config.js';
import { readDegraded, readLiveSettings, readPendingAgentManageGoal, readSnapshot } from './settings.js';
import { t } from './text.js';

/** 工具名（与词典 goal.* 家族对应）。 */
export const GOAL_TOOL_NAME = 'async_goal';

/** 原生三目标工具名——资格链中与 Agent 可见对象逐一比对的名单。 */
const NATIVE_GOAL_TOOL_NAMES = ['get_goal', 'create_goal', 'update_goal'];

/** 每个 Agent 保留的许可记录条数上限（步骤级；旧信号的记录过期即无效）。 */
const ADMISSION_LIMIT = 64;

/**
 * 官方包名 → 锚链解析名单。全部经 `profileContext.installAnchor` 的
 * `createRequire(anchor).resolve()` 解析后按 file:// URL 动态 import：与本包
 * 依赖闭包无关（package.json 不新增依赖面），且与宿主装载的官方树做**模块
 * 对象同一性**比较——解析布局分歧（环境级 node_modules 遮蔽等）会以身份不
 * 符 conservative 落到不可用，而不是静默比错对象。
 */
const ANCHOR_SPECS = {
  goalTools: '@deepseek-ai/dsh-tool-goal',
  goalService: '@deepseek-ai/dsh-goal',
  session: '@deepseek-ai/dsh-session',
  scope: '@deepseek-ai/dsh-scope',
  nativeExecutor: '@deepseek-ai/dsh-tool-executor-native'
};

/** 锚模块枢纽缓存（installAnchor 字符串 → Promise<hub>）。失败不缓存：下次重试。 */
const anchorHubCache = new Map();

/**
 * 经安装锚解析并装载官方模块枢纽（设计 3.7.1 官方身份）。
 * @param {string} anchorPath - dsh 应用 package.json 的绝对路径。
 * @returns {Promise<object|null>} 五包命名空间对象；任一失败返回 null。
 */
async function loadAnchorHubThrough(anchorPath) {
  let hub = {};
  try {
    const require = createRequire(anchorPath);
    for (const [key, spec] of Object.entries(ANCHOR_SPECS)) {
      const url = pathToFileURL(require.resolve(spec)).href;
      hub[key] = await import(url);
    }
    // 形状自检：缺任一关键导出＝枢纽不成立（不猜用途）。
    if (typeof hub.goalTools?.apply !== 'function'
      || typeof hub.goalService?.GoalService !== 'function'
      || typeof hub.goalService?.GoalError !== 'function'
      || typeof hub.session?.Session !== 'function'
      || typeof hub.scope?.scopeOf !== 'function'
      || typeof hub.scope?.scopeParentOf !== 'function'
      || typeof hub.nativeExecutor?.NativeToolExecutor !== 'function') {
      return null;
    }
    return hub;
  } catch {
    return null;
  }
}

/**
 * 目标继续状态 RPC（设计 3.7.2 设置卡专用状态通道）：命名空间
 * `async-tools-goal`，单方法 `state()` → `{state,generation,revision}`。
 * generation 由宿主行本次激活产生、随授权态迁移递增；客户端只把它当重读
 * 触发与「授权未知」展示依据，不据此推断写权限（写权限只认引擎执行入口）。
 */
export class GoalStateService extends TypertRemoteService {
  /**
   * @param {object} ctx - 宿主行 Context（服务随 ctx 处置）。
   * @param {object} engine - `createGoalEngine` 产物的 `state()` 供值方。
   */
  constructor(ctx, engine) {
    super(ctx, 'asyncToolsGoal', { namespace: 'async-tools-goal' });
    this.engine = engine;
    // 远端标记（ask-takeover 的 markRemote 同款成例）：无资源 reader——state
    // 是全局设置读，网关按本行命名空间派发即可。缺标记时网关端点枚举不可见
    //（盲审 P1-3）。箭头捕获构造中的实例＝标记落在服务实例上。
    Remote(function () {}, {
      name: 'state',
      private: false,
      static: false,
      addInitializer: (fn) => fn.call(this)
    });
  }

  /** 当前授权态（网关回执经 `{ok:true,value}` 包装）。 */
  async state() {
    return this.engine.state();
  }
}

/**
 * 创建 async_goal 引擎（宿主行装载时一次）。
 *
 * @param {object} parts
 * @param {object} parts.ctx - 宿主行 Context。
 * @param {() => Promise<object|null>} [parts.loadAnchorHub] - 测试注入的锚模块
 *   装载函数；缺省按 `profileContext.installAnchor` 真实解析。
 * @returns {object} 引擎（`attach`/`dispose`/`state`/`refreshDescriptions`）。
 */
export function createGoalEngine({ ctx, loadAnchorHub }) {
  /** 锚模块枢纽（resolved 后不变；装载失败以 null 记忆，避免每步重试 IO）。 */
  let anchorHub;
  let anchorHubFailed = false;
  /** 请求许可：agent → Map(阶段 signal → 许可记录)。 */
  const admissions = new Map();
  /** 一次性 `when` 行为探针窗口内的 Agent（其 `when` 恒返回 false）。 */
  const probingAgents = new Set();
  /** 在途探针（测试接缝等待结算；生产只在回调里读结果）。 */
  const probePromises = new Set();
  /** 探针超时哨兵与上限（`resolve` 永不结算时按不可证处理）。 */
  const PROBE_TIMEOUT = Symbol('goal-probe-timeout');
  const PROBE_TIMEOUT_MS = 2000;
  let definitionProbeTimeoutMs = PROBE_TIMEOUT_MS;
  /** toolSet → 绑定（许可记录 + 绑定时的资格事实）。WeakMap：toolSet 不可达即回收。 */
  const toolSetBindings = new WeakMap();
  /** 已注册的 Agent（防重复注册；宿主 register 同层重名会抛）。 */
  const registeredAgents = new WeakSet();
  /** agent.id → 已登记条目（G-REG：行重载换对象时先撤旧条目再登记）。 */
  const registeredById = new Map();
  /** 引擎持有的注册 disposers（双保险；agent 作用域处置本就自动撤）。 */
  const disposers = [];
  /** 授权态（含代；见模块头「许可模型」）。 */
  let authorization = { state: 'unknown', generation: 1, revision: 0 };
  /** 工具定义（共享单例；初值取创建时快照的 agentLang，快照缺席为 en；描述随
   * 设置变更广播就地刷新；execute 闭包接引擎）。definitionLang 记定义两处文本
   * 当前的语言档：初值与构造同源，refreshDescriptions 写入两处文本后更新——指引段
   * 在组稿入口读它，与宿主同段快照的工具声明同语。 */
  let definitionLang = currentLang();
  const definition = buildDefinition(definitionLang, execute);
  let attached = false;
  /**
   * 不可用定义状态位（设计 2.1.1，M9／R2，补充：状态位同时是许可门禁）：
   * 仅当登记接口探测确认「无 disposer **且** `when` 不能把定义排除在工具清单外」
   * 时为真。为真时保留共享定义、说明写不可用文案、不接指引；`when` 一律返回
   * false 且不记许可，组稿不绑定 toolSet，执行入口拒绝——即使宿主调用 `when`
   * 却忽略返回值，也不能取得任何准入、绑定、指引或写入。重开/接口恢复时重新
   * 探测，任一接口恢复即置假并恢复说明与指引。
   */
  let unavailableDefinition = false;

  /** 经注入或真实链装载锚模块枢纽（resolved/failed 记忆在引擎实例内）。
   * 缺省 loader 是**返回 Promise 的函数**（P0：曾写成 `(() => …)()` 立即求值，
   * 缺省路径下 loader 成了 Promise 本身，`await loader()` 抛 "loader is not a
   * function" 被吞 → anchorHubFailed 永久置位 → 锚恒 null → when() 恒 false，
   * 真实实例上 async_goal 永不生效；单测注入函数型 loader 恰好绕开）。 */
  async function resolveAnchorHub() {
    if (anchorHub !== undefined) return anchorHub;
    if (anchorHubFailed) return null;
    const loader = loadAnchorHub ?? (() => {
      let anchorPath;
      try {
        anchorPath = ctx.get('profileContext')?.installAnchor;
      } catch {
        anchorPath = undefined;
      }
      if (typeof anchorPath !== 'string' || anchorPath.length === 0) return Promise.resolve(null);
      if (!anchorHubCache.has(anchorPath)) {
        anchorHubCache.set(anchorPath, loadAnchorHubThrough(anchorPath));
      }
      return anchorHubCache.get(anchorPath);
    });
    let hub = null;
    try {
      hub = await loader();
    } catch {
      hub = null;
    }
    if (hub === null) {
      anchorHubFailed = true;
      return null;
    }
    anchorHub = hub;
    return hub;
  }

  // 引擎创建即启动装载（异步、不阻塞装载；失败记忆后不再重试）。装载成功后补扫
  // 在册 Agent 登记（行激活早于锚模块解析时，attach 内的扫描无从判定资格；锚模块
  // 解析后按顶层身份补登记，见 sweepRegistrations／G-REG）。
  void resolveAnchorHub().then((hub) => {
    if (hub !== null) sweepRegistrations();
  });

  /**
   * 读当前授权事实（on/off/unknown，带生效代）。优先级（设计 4.4，R4）：
   * 在途候选链 → unknown（不按旧活值授予）；否则活配置现值 → 快照 → unknown。
   * 值类型非法按 unknown，不把默认值或旧值当确认值。状态迁移（含 off↔unknown）
   * 即换代——授权代只供状态卡读数，执行入口不再比较它。
   * @returns {{state:'on'|'off'|'unknown', generation:number, revision:number}}
   */
  function readAuthorization() {
    let next = 'unknown';
    const pending = readPendingAgentManageGoal();
    if (pending === undefined) {
      const live = readLiveSettings();
      if (live.ok) {
        const value = live.value.agentManageGoal;
        next = typeof value === 'boolean' ? (value ? 'on' : 'off') : 'unknown';
      } else if (live.reason === 'absent') {
        const snap = readSnapshot();
        const value = snap?.agentManageGoal;
        if (snap !== undefined && readDegraded() === undefined && typeof value === 'boolean') {
          next = value ? 'on' : 'off';
        }
      }
    }
    if (next !== authorization.state) {
      authorization = {
        state: next,
        generation: authorization.generation + 1,
        revision: authorization.revision + 1
      };
    }
    return authorization;
  }

  /**
   * 资格链（设计 3.7.1）：对给定顶层 Agent 同步求值完整官方资格。
   * @param {object} agent - 候选 Agent。
   * @returns {{ok:true, compositionKey:object, entry:object, fiber:object,
   *   tools:object, goals:object}|{ok:false, reason:'combination'|'scope'|'services'}}
   */
  function qualifyAgent(agent) {
    const hub = anchorHub;
    if (hub === undefined || hub === null) return { ok: false, reason: 'combination' };
    try {
      const scope = hub.scope.scopeOf(agent.ctx);
      if (scope === undefined) return { ok: false, reason: 'scope' };
      const compositionKey = hub.scope.scopeParentOf(scope);
      if (compositionKey === undefined) return { ok: false, reason: 'scope' };
      // 官方 apply 的 runtime：registry 记录其全部 fiber。fibers 是 cordis
      // DisposableList——可迭代、有 length，但**不是数组**（实例验证 P0 第
      // 四层：Array.isArray 判据在真实实例恒 false，资格链恒拒）。
      const registry = ctx.registry;
      const runtime = typeof registry?.get === 'function' ? registry.get(hub.goalTools.apply) : undefined;
      const fibers = runtime?.fibers;
      if (runtime === undefined || fibers === undefined || typeof fibers[Symbol.iterator] !== 'function') {
        return { ok: false, reason: 'scope' };
      }
      const matches = [];
      for (const fiber of fibers) {
        if (fiber?.uid == null || fiber.state !== 2 || fiber.inertia !== undefined) continue;
        // 活动完成（state 2 且无在途转换）＋装载行证据齐备才算「这一 fiber
        // 由官方行装载」。行证据＝**fiber.entry 反向引用**（装载器在
        // internal/plugin 钩子里为每个条目 fiber 挂 `fiber.entry`；宿主侧
        // dsh-agent-preset-registry／dsh-agent-default-model 同款读法）——
        // 预设组合行住在独立 PresetTree 里，根装载器枚举与 entry-init 事件
        // 都拿不到它们（实例验证 P0 第五层），fiber.entry 是唯一覆盖两种
        // 树形的行证据。模块对象与锚链同一、未被停用，再按组合键对行作用域。
        const entry = fiber.entry;
        if (entry === undefined || entry === null) continue;
        if (entry.disabled) continue;
        if (entry.moduleNamespace !== hub.goalTools) continue;
        if (hub.scope.scopeOf(fiber.ctx) === compositionKey) matches.push({ entry, fiber });
      }
      if (matches.length !== 1) {
        // 0＝该组合没有可证的官方行；>1＝同层多行（provide 重名本应失败），
        // 证据自相矛盾按组合不支持处理。
        return { ok: false, reason: matches.length === 0 ? 'scope' : 'combination' };
      }
      const { entry, fiber } = matches[0];
      // 服务经该真实行上下文解析（同源 Cordis service identity；不比代理包装）。
      const rowCtx = fiber.ctx;
      const tools = rowCtx.get('tools');
      const goals = rowCtx.get('goals');
      if (tools === undefined || goals === undefined
        || typeof tools.get !== 'function' || typeof tools.selectExecutor !== 'function'
        || typeof goals.get !== 'function' || typeof goals.resume !== 'function') {
        return { ok: false, reason: 'services' };
      }
      // 执行器：Agent 作用域链上选中的必须是官方 NativeToolExecutor（PTC 恒不获资格）。
      const executor = tools.selectExecutor(scope);
      if (!(executor instanceof hub.nativeExecutor.NativeToolExecutor)) {
        return { ok: false, reason: 'scope' };
      }
      // 原生三目标工具必须对 Agent 可见（同 Runtime、未被遮蔽）。
      for (const name of NATIVE_GOAL_TOOL_NAMES) {
        if (tools.get(name, scope) === undefined) return { ok: false, reason: 'services' };
      }
      return { ok: true, compositionKey, entry, fiber, tools, goals, scope };
    } catch {
      return { ok: false, reason: 'combination' };
    }
  }

  /**
   * 不可用定义形态的一次性行为探针（设计 2.1.1／R2）：宿主没有撤下句柄时，必须
   * 证明 `when` 真能把定义排除在本次准入视图外。探针不另登记定义——用本定义自
   * 身，在探针窗口内让本 Agent 的 `when` 恒返回 false（`probingAgents`），再经
   * 宿主 `resolve` 取得 toolSet、读 `definitions(agent, toolSet)`：定义仍在清单
   * ⇒ 宿主调用却忽略 `when`（或根本不调用），`when` 不能排除，进入不可用形态。
   * **结论只有三种**：true＝忽略；false＝生效；undefined＝不可证（抛错、接口
   * 不可用、返回不可解析、超时）。调用方按 fail-closed 处理 undefined（见
   * `registerAgent`／`reprobeUnavailableDefinition`）：不能证明可排除就不放行。
   * 探针互斥到 Agent，窗口内该 Agent 的并发 resolve 只会少给工具，不会多给。
   * @param {object} agent - 已登记 Agent。
   * @returns {Promise<boolean|undefined>} true＝宿主忽略 when；false＝when 生效；
   *   undefined＝不可证（含超时）。
   */
  function probeWhenExclusion(agent) {
    const tools = agent?.ctx?.tools;
    if (typeof tools?.resolve !== 'function' || typeof tools?.definitions !== 'function') {
      return Promise.resolve(undefined);
    }
    const probe = (async () => {
      let toolSet;
      let timer;
      try {
        // 有界等待：`resolve` 永不结算时按不可证处理，不永久占住探针窗口。
        const timedOut = new Promise((resolve) => {
          timer = setTimeout(() => resolve(PROBE_TIMEOUT), definitionProbeTimeoutMs);
          if (typeof timer.unref === 'function') timer.unref();
        });
        const resolved = await Promise.race([
          tools.resolve({ agent, modelSelection: undefined, signal: new AbortController().signal }),
          timedOut
        ]);
        if (resolved === PROBE_TIMEOUT) return undefined;
        toolSet = resolved;
        if (toolSet === undefined || toolSet === null || typeof toolSet !== 'object') return undefined;
        const visible = tools.definitions(agent, toolSet);
        if (!Array.isArray(visible)) return undefined;
        return visible.includes(definition);
      } catch {
        return undefined;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        try {
          toolSet?.dispose?.();
        } catch {
          /* 处置失败不影响结论 */
        }
      }
    })();
    probePromises.add(probe);
    probe.then(() => probePromises.delete(probe), () => probePromises.delete(probe));
    return probe;
  }

  /** 等全部一次性探针结算（测试接缝；`refreshDescriptions` 的恢复探测是异步的）。 */
  async function settleDefinitionProbe() {
    while (probePromises.size > 0) await Promise.all([...probePromises]);
  }

  /** 读 Agent 注册表服务（`ctx.get` 缺席的受控/非装载上下文返回 undefined）。 */
  function agentsService() {
    try {
      return ctx.get?.('agents');
    } catch {
      return undefined;
    }
  }

  /** 记一条请求许可（Agent＋阶段 signal → 授予时授权代、开放回合起点与资格事实）。
   * 许可只是本请求的凭据，不改变登记对象或任何设置状态。 */
  function recordAdmission(agent, signal, qual, auth, boundary) {
    let bySignal = admissions.get(agent);
    if (bySignal === undefined) {
      bySignal = new Map();
      admissions.set(agent, bySignal);
    }
    if (bySignal.size >= ADMISSION_LIMIT && !bySignal.has(signal)) {
      bySignal.delete(bySignal.keys().next().value);
    }
    bySignal.set(signal, {
      agent,
      signal,
      authGeneration: auth.generation,
      qualification: qual,
      turnStartSeq: boundary?.openTurnStartSeq,
      consumed: false
    });
  }

  /** 取（Agent, 阶段 signal）的许可记录。 */
  function admissionFor(agent, signal) {
    return admissions.get(agent)?.get(signal);
  }

  /**
   * 顶层判定（设计 2.2）：子代理不登记、不授予许可。宿主提供根名册
   * `agents.roots()` 时按对象身份核对；0.2.2 rc.5 无该接口，按会话元数据
   * `origin === 'subagent'` 排除（观测界限，登记于交验事实）。
   */
  function isTopLevelAgent(agent, agents) {
    if (agent?.session?.header?.origin === 'subagent') return false;
    if (typeof agents?.roots === 'function') {
      try {
        const roots = agents.roots();
        return Array.isArray(roots) && roots.includes(agent);
      } catch {
        return false;
      }
    }
    return true;
  }

  /**
   * 条件许可（宿主每步 `tools.resolve` 调用；永不抛错）。这里只决定「本次请求
   * 能否取得许可」并记录许可；关闭后的可见性由下一次 `when` 求值为否体现。
   */
  function when(context) {
    try {
      // 不可用定义状态位是许可门禁（设计 2.1.1，补充）：即使宿主调用 when 却
      // 忽略返回值，也不得记下任何许可。
      if (unavailableDefinition) return false;
      const agent = context?.agent;
      if (agent === undefined || agent === null || typeof agent !== 'object') return false;
      // 一次性探针窗口：本 Agent 的 when 恒否——探针用它在宿主 resolve 里制造
      // 「when 返回 false」的输入，不记许可。
      if (probingAgents.has(agent)) return false;
      if (context.signal?.aborted === true) return false;
      if (anchorHub === undefined || anchorHub === null) return false;
      const auth = readAuthorization();
      if (auth.state !== 'on') return false;
      const agents = ctx.get('agents');
      if (agents === undefined || agents.get?.(agent.id) !== agent) return false;
      if (!isTopLevelAgent(agent, agents)) return false;
      const qual = qualifyAgent(agent);
      if (!qual.ok) return false;
      const boundary = agents.turnBoundaryOf?.(agent.session);
      recordAdmission(agent, context.signal, qual, auth, boundary);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 执行入口（同步：从核对到 `goals.resume` 落 `Session.append` 同栈完成）。
   * 拒绝原因逐条对应词典 `goal.error.*`（随 agentLang）。核对次序按设计 2.3：
   * 参数→派发归属→执行者→许可→资格→目标现状→原样 CAS→回执。
   */
  function execute(args, exec) {
    // 1. 严格参数（拒绝未知字段——含 action 等旧形态）；违例句随 agentLang。
    const problem = strictArgsProblem(args, currentLang());
    if (problem !== null) throw new ToolArgsError([problem]);
    const expected = { id: args.expected.id, revision: args.expected.revision };
    // 不可用定义状态位是许可门禁（设计 2.1.1／3.7.2，M1）：即使旧 toolSet 绑定
    // 仍在（行重载、接口恢复竞态或测试注入口），也不得取得任何写入。清单位与
    // 组稿已有同一门禁；此处是第三处，拒绝零写。
    if (unavailableDefinition) throw goalError('goal.error.ineligible');
    // 2. 派发归属：PTC 嵌套派发拒收（exec.parent 在场即传输子派发）；本包的
    //    工具体只挂在唯一一个登记定义上，没有其他调用入口。
    if (exec?.parent !== undefined) throw goalError('goal.error.ineligible');
    const agent = exec?.agent;
    if (agent === undefined || agent === null || typeof agent !== 'object') {
      throw goalError('goal.error.ineligible');
    }
    // 3. 执行者仍是原会话顶层 Agent：会话元数据排除子代理、注册表持有同一
    //    对象、状态 running、当前发起者。
    if (agent.session?.header?.origin === 'subagent') throw goalError('goal.error.ineligible');
    const agents = agentsService();
    if (agents === undefined || agents.get?.(agent.id) !== agent) {
      throw goalError('goal.error.ineligible');
    }
    if (!isTopLevelAgent(agent, agents)) throw goalError('goal.error.ineligible');
    if (agent.status !== 'running' || typeof agents.currentInitiator !== 'function'
      || agents.currentInitiator() !== agent) {
      throw goalError('goal.error.ineligible');
    }
    // 4. 本次调用的许可：toolSet 绑定存在、同一 Agent、未消费、同一开放回合与
    //    当前步骤仍在执行。步骤身份只用 toolSet 绑定承担；exec.signal 是宿主
    //    派发前替换的新 AbortSignal，不参与任何比较（M1）。
    const binding = exec.toolSet === undefined ? undefined : toolSetBindings.get(exec.toolSet);
    if (binding === undefined || binding.admission.agent !== agent
      || binding.admission.consumed === true) {
      throw noPermitError();
    }
    const boundary = agents.turnBoundaryOf?.(agent.session);
    const openTurnStartSeq = boundary?.openTurnStartSeq;
    if (!Number.isSafeInteger(openTurnStartSeq) || openTurnStartSeq < 0
      || boundary?.lastStepBoundary?.kind !== 'start'
      || binding.admission.turnStartSeq !== openTurnStartSeq) {
      throw goalError('goal.error.newTurnRequired');
    }
    // 调用证据捕获：绑定记录补执行调用身份，事后可核对一次写入对应哪一次调用。
    if (exec.token !== undefined || exec.callId !== undefined) {
      binding.lastCall = { ...(exec.token === undefined ? {} : { token: exec.token }),
        ...(exec.callId === undefined ? {} : { callId: exec.callId }) };
    }
    // 5. 资格链复验（组稿后的世界可能已变：行卸载、fiber 退出、执行器替换）。
    const hub = anchorHub;
    if (hub === undefined || hub === null) throw goalError('goal.error.ineligible');
    const qual = qualifyAgent(agent);
    if (!qual.ok) throw goalError('goal.error.ineligible');
    const session = agent.session;
    if (!(session instanceof hub.session.Session)) throw goalError('goal.error.ineligible');
    const goals = qual.goals;
    if (!(goals instanceof hub.goalService.GoalService)) throw goalError('goal.error.ineligible');
    // 6. 目标现状（实读；宿主 `goals.get` 返回**扁平视图**，无 .goal 键）。
    let view;
    try {
      view = goals.get(agent);
    } catch {
      throw goalError('goal.error.unavailable');
    }
    if (view === undefined || view === null) throw goalError('goal.error.stale');
    if (view.id !== expected.id || view.revision !== expected.revision) {
      throw goalError('goal.error.stale');
    }
    // 只按当前状态判定：paused（不分暂停来源）且轮次未用尽才能继续。active
    // 即使已停止自动续轮、blocked、complete、轮次用尽一律拒绝。
    if (view.phase !== 'paused'
      || Number.isSafeInteger(view.maxGoalRounds) && view.roundsStarted >= view.maxGoalRounds) {
      throw goalError('goal.error.notResumable');
    }
    // 7. 写入：许可在调用宿主前消费一次（同步段内，不 await）；expected 原样
    //    交宿主 CAS，不换目标、不换修订、不重试。写前核对失败不消费（模型可
    //    以在同一请求内用修正后的参数重试）。同时消费原始许可记录：组稿按
    //    signal 配对时以该记录为准，同一 signal 的再次组稿不得重新绑定（设计
    //    2.3；wireAssembly 的 `consumed` 检查因此不是死代码）。
    binding.admission.consumed = true;
    if (binding.sourceAdmission !== undefined) binding.sourceAdmission.consumed = true;
    let resumed;
    try {
      resumed = goals.resume(agent, expected);
    } catch {
      throw goalError('goal.error.unconfirmed');
    }
    // 回执快照、判读与组装同在一个 try 内：坏回执（非对象、`{}`、数组、字段
    // 类型错、读属性即抛——判据见 receiptProblem）与本包组装失败一律写入结果
    // 未确认——写入可能已提交。先快照（每字段只读一次）再判读再组装：判读与
    // 组装吃同一份纯值，带状态 getter 无从让未校验的值出界。插件内先拦，不
    // 让残缺值流入宿主派发后置校验；不自动重试。
    try {
      const snapshot = receiptSnapshot(resumed);
      if (snapshot === null || receiptProblem(snapshot) !== null) {
        throw new Error('bad receipt'); // 文案不外露
      }
      return goalValue(snapshot);
    } catch {
      throw goalError('goal.error.unconfirmed');
    }
  }

  /** 无许可诊断：读数只用于解释拒绝，不得反过来拒绝已经持有许可的调用。 */
  function noPermitError() {
    if (unavailableDefinition) return goalError('goal.error.ineligible');
    const auth = readAuthorization();
    if (auth.state === 'off') return goalError('goal.error.disabled');
    if (auth.state === 'unknown') return goalError('goal.error.authorizationUnknown');
    return goalError('goal.error.ineligible');
  }

  /** agentLang 现读（快照缺席或 agentLang 非字符串时用 en：执行入口的上游已要求
   * 快照在场，创建引擎时快照可以缺席）。定义初值、定义刷新、指引段与拒绝原因
   * 共用这一取值口径。 */
  function currentLang() {
    const snap = readSnapshot();
    return typeof snap?.agentLang === 'string' ? snap.agentLang : 'en';
  }

  /** 拒绝错误构造（消息随 agentLang；理由键随错误对象供诊断）。 */
  function goalError(key) {
    const error = new Error(t(currentLang(), key));
    error.goalReason = key;
    return error;
  }

  /** 组稿 waterfall：绑定 toolSet＋注入指引段（见模块头）。 */
  function wireAssembly(scope) {
    return scope.on('system-prompt/assemble', async (presentation, context, next) => {
      // 指引段语言在入口取定义当前记录的值（await next() 之前）：宿主在进入本
      // waterfall 的同一同步段已经快照工具声明（收集工具 → 排序 → waterfall，其间
      // 没有 await），入口取到的语言与那份快照同语；刷新若落在 await next() 期间，
      // 只影响下一次组稿。
      //
      // 这依赖本监听之外没有在调 next() 之前 await 的监听。监听的内外由登记时刻
      // 决定（同为 prepend 登记时后登记者更外），不由组合层序保证。实机冷启动
      // 核对（0.2.2 rc.1 与 rc.5 两个真实实例，读 system-prompt/assemble 监听器
      // 表）结构相同：组稿时在册三个监听，由外到内是
      //   [0] 本包 Token 纪律段监听（async-tools-host 行的另一个 fiber）
      //   [1] 本监听
      //   [2] 宿主 dsh-working-directory 的监听
      // 即登记次序是 dsh-working-directory 先、本监听第二、Token 纪律段监听第三。
      // dsh-working-directory 的监听在 await ensure() 之后才调 next()，但它在
      // 本监听内侧，那次等待落在入口取值之后；Token 纪律段监听在本监听外侧，
      // 调 next() 之前不 await。前提在这两个版本上成立。
      // 残余：若有更外层的监听在调 next() 之前 await（其它版本、其它插件或
      // 登记时机变化），那次组稿的换语窗口重新出现——刷新可落在工具快照与
      // 入口取值之间，同一次请求里工具声明与指引段不同语。
      const lang = definitionLang;
      const inner = await next();
      try {
        const agent = context?.agent;
        if (agent === undefined || agent === null) return inner;
        if (context.scope !== agent) return inner;
        if (context.toolSet === undefined || context.signal === undefined) return inner;
        // 不可用定义状态位不接指引、不绑定（补充：状态位同时是许可门禁）。
        if (unavailableDefinition) return inner;
        // 按该步骤的许可记录绑定：只认与本次组稿阶段 signal 配对的许可；此步
        // 不读当前开关、不比较授权代——关闭前已获许可的请求不因之后关闭失格。
        const admission = admissionFor(agent, context.signal);
        if (admission === undefined || admission.consumed === true) return inner;
        // 真实 toolSet 的准入视图以对象同一性包含本工具定义＝本步 when 确实通过。
        const admitted = ctx.tools.definitions(context.scope, context.toolSet);
        if (!admitted.includes(definition)) return inner;
        // 资格链复验＋与许可记录一致（同一组合、同一行）。
        const qual = qualifyAgent(agent);
        if (!qual.ok || !sameQualification(qual, admission.qualification)) return inner;
        // 同 Runtime 复核：原生三目标工具在 Agent 可见视图与本 toolSet 准入
        // 视图中的对象逐一相等。**降级登记（盲审 P3-1）**：`tools.get(name,
        // scope)` 不带 toolSet＝合并视图，与 admitted 同源自比较不证「层出处」
        //——另一层（如 Agent 层）对同名工具的影子注册会在两侧同现、比较恒过。
        // 官方层注册对象身份不经公开面可达，此比较钉住的是「toolSet 与运行时
        // 解析一致」（Agent 当步看到的原生目标工具恰是本 toolSet 里的那组）；
        // 层出处的防御由资格链（官方 Entry/fiber/moduleNamespace 同一性）＋
        // 实机版本矩阵承接，不由此比较冒充。
        for (const name of NATIVE_GOAL_TOOL_NAMES) {
          const viaRow = qual.tools.get(name, qual.scope);
          const viaToolSet = admitted.find((d) => d?.name === name);
          if (viaRow === undefined || viaToolSet !== viaRow) return inner;
        }
        toolSetBindings.set(context.toolSet, {
          admission: {
            ...admission,
            qualification: qual
          },
          // 原始许可记录（执行消费时一并置位，封住同一 signal 的再次组稿）。
          sourceAdmission: admission
        });
        // 指引段（词典 goal.guidance.*，两行）。落位**恒在 token-guidance 与
        // agent-discipline 两段中最后一段之后**（盲审 P3-4）：两段互换顺序或
        // 只有其一在场，目标继续段都不越过 token-guidance；两段都不在场则
        // 追加到末尾（lastIndexOf 语义——同名段以最后一次出现为准）。
        const text = `${t(lang, 'goal.guidance.scope')}\n${t(lang, 'goal.guidance.conditions')}`;
        const sections = [...inner.sections];
        const names = sections.map((entry) => entry?.name);
        const tokenLast = names.lastIndexOf('async-tools:token-guidance');
        const disciplineLast = names.lastIndexOf('async-tools:agent-discipline');
        const anchorLast = Math.max(tokenLast, disciplineLast);
        const insertAt = anchorLast === -1 ? sections.length : anchorLast + 1;
        sections.splice(insertAt, 0, { name: 'async-tools:goal-continuation', text });
        return { ...inner, sections };
      } catch {
        return inner;
      }
    }, { prepend: true });
  }

  /** 两次资格判定是否同一组合（对象身份比较）。 */
  function sameQualification(a, b) {
    return a.compositionKey === b.compositionKey && a.entry === b.entry && a.fiber === b.fiber;
  }

  /**
   * 登记接口探测（设计 2.1.1／R2）：`when` 能否把定义排除在本次工具清单外，按
   * 宿主服务是否提供逐步骤准入接口（`resolve`＋带 toolSet 的 `definitions`）判定；
   * 行为由一次性探针（`probeWhenExclusion`）核实，不再只看方法是否存在。
   * disposer 可用性无法在登记前版本级证明，登记后按返回值校正：返回函数即正常
   * 路径；返回非函数时再按探针结论决定是否进入例外形态。
   */
  function probeDefinitionInterfaces(tools) {
    return {
      when: typeof tools?.resolve === 'function'
        && typeof tools?.definitions === 'function'
    };
  }

  /**
   * 例外形态的登记证据（设计 2.1.1）：顶层、native 直调、官方目标工具与服务
   * 齐备。PTC 的模型清单与程序内清单都取自各自 scope 的可见定义；本定义只登记
   * 在 native 顶层会话的 scope 上，PTC 会话未登记即不可见。无法证明时不登记，
   * 该宿主按功能缺口登记，不把定义暴露给 PTC。
   */
  function unavailableExceptionEvidence(agent) {
    const agents = agentsService();
    if (agents === undefined || agents.get?.(agent.id) !== agent) return false;
    if (!isTopLevelAgent(agent, agents)) return false;
    return qualifyAgent(agent).ok === true;
  }

  /** 就地写定义两处文本：不可用状态位为真时写不可用文案，离开状态时恢复正常
   * 文案；语言取当前快照。 */
  function applyDefinitionText() {
    const lang = currentLang();
    definition.description = unavailableDefinition
      ? t(lang, 'goal.tool.unavailable')
      : t(lang, 'goal.tool.description');
    definition.parameters.properties.expected.description = t(lang, 'goal.tool.expected');
    definitionLang = lang;
  }

  /**
   * 例外形态的接口恢复探测（设计 2.1.1／R2）：每次设置广播与重开时重新探测两项
   * 接口事实。`when` 恢复生效即置假、恢复说明与指引；旧定义无撤下句柄时，
   * disposer 恢复只能靠宿主/行代变化（新引擎重新登记）或按名撤下入口（旧版
   * 宿主没有），不做无意义重试。恢复判据与登记时同源：接口在场＋一次性探针
   * 证明 `when` 能排除定义。探针异步结算，测试接缝 `settleDefinitionProbe`。
   */
  function reprobeUnavailableDefinition() {
    if (!unavailableDefinition) return;
    for (const entry of registeredById.values()) {
      if (entry.dispose !== undefined) continue;
      if (!probeDefinitionInterfaces(entry.agent?.ctx?.tools).when) continue;
      void probeWhenExclusion(entry.agent).then((ignored) => {
        if (ignored !== false || !unavailableDefinition) return;
        unavailableDefinition = false;
        for (const current of registeredById.values()) current.whenUsable = true;
        applyDefinitionText();
      }).catch(() => { /* 不可证＝保持现状 */ });
    }
  }

  /**
   * 向一个顶层 Agent 登记 async_goal（幂等）。注册不以授权态为前提：开关开启前
   * 已创建的会话是常态场景；可见性由 `when` 每步现判，登记本身不授予任何权限。
   * 行晚于 Agent 装载时由 `sweepRegistrations` 补扫；同一 id 换成新对象时先撤
   * 旧条目再登记（G-REG）。
   */
  function registerAgent(agent) {
    if (attached === false) return;
    if (agent === undefined || agent === null || typeof agent !== 'object') return;
    if (registeredAgents.has(agent)) return;
    if (agent.session?.header?.origin === 'subagent') return;
    const agents = agentsService();
    // 顶层核对（设计 3.7.1）：名册缺席＝无法确认顶层，按保守方向不登记；
    // 名册在场按 roots() 对象身份核对（行晚于 Agent 装载的补扫与 created 同一
    // 判据），无 roots 的宿主（022 rc.5）按会话元数据排除子代理。
    if (agents === undefined) return;
    if (!isTopLevelAgent(agent, agents)) return;
    const tools = agent.ctx?.tools;
    if (tools === undefined || typeof tools?.register !== 'function') return;
    const facts = probeDefinitionInterfaces(tools);
    // 例外形态（无 disposer 且 when 不可用）下的登记限制：完整资格＋PTC 不可见
    // 证据，否则不登记。`when` 不可用时无法在登记前知晓 disposer 是否可用，先按
    // 证据限定登记，再由返回值决定是否进入例外形态。
    if (unavailableDefinition || facts.when === false) {
      if (!unavailableExceptionEvidence(agent)) return;
    }
    const previous = registeredById.get(agent.id);
    if (previous !== undefined && previous.agent !== agent) {
      try {
        previous.dispose?.();
      } catch {
        /* 旧条目撤下失败不阻断新登记；旧 Agent 的 scope 通常已随处置撤销 */
      }
      registeredById.delete(agent.id);
    }
    let dispose;
    try {
      dispose = tools.register(definition, { when });
    } catch (error) {
      try {
        ctx.logger?.warn?.(`${LOG_PREFIX} async_goal 注册失败（该 Agent 不可用目标继续）：${String(error?.message ?? error)}`);
      } catch {
        /* 日志通道自身失败不再外抛 */
      }
      return;
    }
    registeredAgents.add(agent);
    if (typeof dispose === 'function') {
      disposers.push(dispose);
      registeredById.set(agent.id, { agent, dispose, whenUsable: facts.when });
      return;
    }
    // 无 disposer：`when` 可用则走正常路径（关闭后 when 为否、定义不在清单）；
    // 两者都不可用才进入例外形态——保留共享定义、说明标为不可用、不接指引。
    if (!facts.when) {
      unavailableDefinition = true;
      applyDefinitionText();
      registeredById.set(agent.id, { agent, dispose: undefined, whenUsable: false });
      return;
    }
    registeredById.set(agent.id, { agent, dispose: undefined, whenUsable: true });
    // 有准入接口但无撤下句柄：一次性探针核实宿主是否真尊重 when（调用却忽略
    // 返回值也算不能排除）。**fail-closed**：只有探针明确返回 false（when 生效）
    // 才保留正常路径；true 与 undefined（抛错、接口不可用、返回不可解析、超时）
    // 一律置不可用并改写说明——不能证明可排除就不放行。探针窗口保持到结论落地
    // 才移除（窗口内 when 恒 false，不记新许可）。
    probingAgents.add(agent);
    const settle = (ignored) => {
      if (ignored !== false) {
        unavailableDefinition = true;
        const entry = registeredById.get(agent.id);
        if (entry !== undefined) entry.whenUsable = false;
        applyDefinitionText();
      }
      probingAgents.delete(agent);
    };
    void probeWhenExclusion(agent).then(settle, () => settle(undefined));
  }

  /** 行激活补扫：为已在册的顶层 Agent 补登记（行晚于 Agent 装载、换行重载）。 */
  function sweepRegistrations() {
    if (attached === false) return;
    let list;
    try {
      list = ctx.get('agents')?.list?.() ?? [];
    } catch {
      return;
    }
    for (const agent of list) registerAgent(agent);
  }

  /** agent/created：登记该顶层 Agent（子代理在 registerAgent 内排除）。 */
  function onAgentCreated(payload) {
    try {
      if (attached === false) return;
      registerAgent(payload?.agent ?? payload);
    } catch (error) {
      try {
        ctx.logger?.warn?.(`${LOG_PREFIX} async_goal 注册失败（该 Agent 不可用目标继续）：${String(error?.message ?? error)}`);
      } catch {
        /* 日志通道自身失败不再外抛 */
      }
    }
  }

  /** 装载本引擎的全部效应；返回 disposer。 */
  function attach() {
    if (attached) throw new Error('goal engine already attached');
    attached = true;
    const offs = [
      ctx.on('agent/created', onAgentCreated),
      ctx.on('agent/disposed', (payload) => {
        const agent = payload?.agent ?? payload;
        admissions.delete(agent);
        registeredAgents.delete(agent);
        // 同一 id 的登记条目随 Agent 处置失效；旧塞柄在作用域撤销时已失效。
        const entry = registeredById.get(agent?.id);
        if (entry !== undefined && entry.agent === agent) registeredById.delete(agent.id);
      })
    ];
    // 组稿 waterfall 始终接线（供给位已删除）；关闭后的可见性由 when 与组稿
    // 许可判定体现。
    offs.push(wireAssembly(ctx));
    // 行激活时已在册的顶层 Agent 补登记（行晚于 Agent 装载、换行重载）。锚模块
    // 尚未解析时本次扫描无从核对资格，装载成功后由 resolveAnchorHub().then 补扫。
    if (anchorHub !== undefined && anchorHub !== null) sweepRegistrations();
    return function dispose() {
      attached = false;
      for (const off of offs) {
        try {
          off?.();
        } catch {
          /* 撤销失败不阻断其余 */
        }
      }
      while (disposers.length > 0) {
        try {
          disposers.pop()();
        } catch {
          /* 同上 */
        }
      }
      admissions.clear();
      registeredById.clear();
    };
  }

  /** 设置卡状态 RPC 供值（见 GoalStateService）。 */
  function state() {
    const auth = readAuthorization();
    return { state: auth.state, generation: auth.generation, revision: auth.revision };
  }

  /**
   * 只有 disposer、没有 `when` 的宿主：关闭后撤下定义，重开时重新登记（设计
   * 2.1.1 的正常撤下路径之一）。`when` 可用的宿主不在此列——定义保留、由
   * `when` 把定义排除在工具清单外。
   */
  function applyInterfaceVisibility() {
    if (attached === false) return;
    let state = 'unknown';
    try {
      state = readAuthorization().state;
    } catch {
      state = 'unknown';
    }
    if (state === 'on') {
      sweepRegistrations();
      return;
    }
    for (const [agentId, entry] of [...registeredById]) {
      if (entry.whenUsable !== false || typeof entry.dispose !== 'function') continue;
      try {
        entry.dispose();
      } catch {
        continue; // 撤下失败＝无法证明已撤，保留条目（保守方向）
      }
      registeredAgents.delete(entry.agent);
      registeredById.delete(agentId);
    }
  }

  /** volatile 提交后就地刷新描述（与 refreshToolDescriptions 同一模式）。先探测
   * 例外形态的接口恢复，再按状态位写正常／不可用文案；两处文本写入后记下
   * definitionLang——定义写入失败（对象不可写）时两者都不变。设置广播也是
   * 「只有 disposer、没有 when」宿主撤下／重新登记的时点。 */
  function refreshDescriptions() {
    applyInterfaceVisibility();
    reprobeUnavailableDefinition();
    applyDefinitionText();
  }
  return {
    attach,
    state,
    refreshDescriptions,
    definition,
    execute,
    when,
    /** 测试接缝（受控装置用；生产代码不消费）。 */
    internals: {
      resolveAnchorHub,
      readAuthorization,
      qualifyAgent,
      isTopLevelAgent,
      admissionFor,
      bindToolSet: (toolSet, value) => toolSetBindings.set(toolSet, value),
      bindingFor: (toolSet) => toolSetBindings.get(toolSet),
      registeredEntry: (agentId) => registeredById.get(agentId),
      sweepRegistrations,
      probeDefinitionInterfaces,
      probeWhenExclusion,
      settleDefinitionProbe,
      setDefinitionProbeTimeoutForTests: (ms) => {
        definitionProbeTimeoutMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0
          ? ms : PROBE_TIMEOUT_MS;
      },
      unavailableDefinition: () => unavailableDefinition,
      goalError,
      definitionRef: definition
    }
  };
}

/**
 * 严格参数判据（设计 §3.7.2：唯一可判别对象 expected，拒绝未知字段）。每次只
 * 报首先命中的一条；六条违例文案取词典 `goal.error.*` 的参数违例键。
 * @param {unknown} args - 模型实参。
 * @param {string} [lang] - 语言档（`agentLang` 的现读值）；缺省或不在 LANGS 内时
 *   `t()` 取英文档。
 * @returns {string|null} 违例描述（`ToolArgsError.violations` 的元素，句末无
 *   句号）；null＝合法。
 */
export function strictArgsProblem(args, lang) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return t(lang, 'goal.error.argsNotObject');
  }
  const keys = Object.keys(args).sort();
  if (keys.length !== 1 || keys[0] !== 'expected') {
    return t(lang, 'goal.error.argsKeysInvalid', { keys: keys.join(', ') });
  }
  const expected = args.expected;
  if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) {
    return t(lang, 'goal.error.expectedNotObject');
  }
  const ekeys = Object.keys(expected).sort();
  if (ekeys.length !== 2 || ekeys[0] !== 'id' || ekeys[1] !== 'revision') {
    return t(lang, 'goal.error.expectedKeysInvalid', { keys: ekeys.join(', ') });
  }
  const { id, revision } = expected;
  if (typeof id !== 'string' || id.length === 0 || id !== id.trim()) {
    return t(lang, 'goal.error.expectedIdInvalid');
  }
  if (!Number.isSafeInteger(revision) || revision < 1) {
    return t(lang, 'goal.error.expectedRevisionInvalid');
  }
  return null;
}

/**
 * 宿主回执快照：每个字段**只读一次**成普通值（盲审 B2-P2：带状态 getter 可
 * 在判读与组装之间变值——objective 初读字符串、次读对象——让未经校验的组装
 * 值出界，仍成宿主通用 ToolOutputError）。判读与组装都只吃这份快照：校验的
 * 就是将要返回的同一个值。读属性即抛（Proxy 陷阱）由调用方按结果未确认承接。
 * @param {unknown} view - 宿主回执。
 * @returns {object|null} 快照（纯值；blockedReason 为 undefined 或 {code,message}
 *   纯值对）；非对象／数组／null 回 null。
 */
function receiptSnapshot(view) {
  if (view === undefined || view === null || typeof view !== 'object' || Array.isArray(view)) {
    return null;
  }
  const reason = view.blockedReason;
  return {
    id: view.id,
    revision: view.revision,
    objective: view.objective,
    phase: view.phase,
    roundsStarted: view.roundsStarted,
    maxGoalRounds: view.maxGoalRounds,
    blockedReason: reason === undefined ? undefined : { code: reason?.code, message: reason?.message },
    activation: view.activation
  };
}

/**
 * 宿主回执形状判据（与模型可见输出的 GOAL_RESULT_SCHEMA 同约束；入参是
 * receiptSnapshot 产出的纯值快照）：id 非空字符串、修订正安全整数、objective
 * 字符串、phase 在枚举内、roundsStarted/maxGoalRounds 整数、activation 在枚举
 * 内、blockedReason（若有）为 {code,message} 字符串对。不合格即本包可识别的
 * 坏回执：按结果未确认在插件内拦下，不让残缺值流入宿主派发后置校验。
 * @param {object|null} snapshot - 回执快照。
 * @returns {string|null} 违例字段名；null＝合格。
 */
function receiptProblem(snapshot) {
  if (snapshot === null) return 'receipt';
  if (typeof snapshot.id !== 'string' || snapshot.id.length === 0) return 'id';
  if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1) return 'revision';
  if (typeof snapshot.objective !== 'string') return 'objective';
  if (!['active', 'paused', 'blocked', 'complete'].includes(snapshot.phase)) return 'phase';
  if (!Number.isSafeInteger(snapshot.roundsStarted) || !Number.isSafeInteger(snapshot.maxGoalRounds)) {
    return 'rounds';
  }
  if (snapshot.activation !== 'armed' && snapshot.activation !== 'disarmed') return 'activation';
  if (snapshot.blockedReason !== undefined) {
    const reason = snapshot.blockedReason;
    if (reason === null || typeof reason !== 'object'
      || typeof reason.code !== 'string' || typeof reason.message !== 'string') {
      return 'blockedReason';
    }
  }
  return null;
}

/** 模型可见结果：与官方 get_goal 的 goalValue 同形（吃宿主**扁平视图**
 * dsh-goal :882-890 / dsh-tool-goal :220-236——{...goal, roundsStarted,
 * createdAt, updatedAt, activation}；包装成模型已熟悉的 {goal:{…}, activation}）。
 * 入参是 receiptSnapshot 的纯值快照——重读幂等，组装值即校验值。 */
function goalValue(snapshot) {
  return {
    goal: {
      id: snapshot.id,
      revision: snapshot.revision,
      objective: snapshot.objective,
      phase: snapshot.phase,
      roundsStarted: snapshot.roundsStarted,
      maxGoalRounds: snapshot.maxGoalRounds,
      ...snapshot.blockedReason === undefined ? {} : { blockedReason: {
        code: snapshot.blockedReason.code,
        message: snapshot.blockedReason.message
      } }
    },
    activation: snapshot.activation
  };
}

/** 结果值 JSON Schema（与官方 goalValue 输出同形；按 dsh-tools 强制输出子集
 * 改写：对象级 `required` 为字符串数组、枚举只在标量上、`additionalProperties`
 * 为布尔——属性级 `required:true` 是 schemastery 输入侧写法，会被输出子集
 * 校验器以 UNSUPPORTED_SCHEMA 拒绝，即注册当场失败（实例验证 P0 第三层）。
 * resume 成功恒返回 {goal:{…}, activation}，无 null 分支。） */
const GOAL_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['goal', 'activation'],
  properties: {
    goal: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'revision', 'objective', 'phase', 'roundsStarted', 'maxGoalRounds'],
      properties: {
        id: { type: 'string' },
        revision: { type: 'integer' },
        objective: { type: 'string' },
        phase: { type: 'string', enum: ['active', 'paused', 'blocked', 'complete'] },
        roundsStarted: { type: 'integer' },
        maxGoalRounds: { type: 'integer' },
        blockedReason: {
          type: 'object',
          additionalProperties: false,
          required: ['code', 'message'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' }
          }
        }
      }
    },
    activation: { type: 'string', enum: ['armed', 'disarmed'] }
  }
};

/**
 * 构造工具定义（严格参数 schema：根与 expected 均拒绝未知字段——defineTool
 * 的参数根是开放形态，满足不了「严格对象」，故手写 schema＋执行期 strict 判据）。
 * @param {string} lang - 创建时快照的 agentLang，快照缺席或非字符串为 en；设置变更后由
 *   refreshDescriptions 就地刷新。
 * @param {Function} execute - 引擎执行闭包（同步核对＋CAS 写入）。
 */
function buildDefinition(lang, execute) {
  return {
    name: GOAL_TOOL_NAME,
    description: t(lang, 'goal.tool.description'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['expected'],
      properties: {
        expected: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'revision'],
          description: t(lang, 'goal.tool.expected'),
          properties: {
            id: { type: 'string' },
            revision: { type: 'integer' }
          }
        }
      }
    },
    output: {
      schema: GOAL_RESULT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
    },
    execute(args, exec) {
      return execute(args, exec);
    }
  };
}
