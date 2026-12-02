/**
 * 目标继续 async_goal（需求 §3.5／§8.2.6，设计 §3.7）：宿主行侧引擎。
 *
 * ## 概览
 *
 * 宿主行（无 `toolName` 的那一行）在装载时创建本引擎并 `attach()`：
 *
 * - **资格链**（设计 3.7.1）：经 `profileContext.installAnchor` 解析官方包
 *   （dsh-tool-goal／dsh-goal／dsh-session／dsh-scope／dsh-tool-executor-native）
 *   取得**同源模块对象**；按 `ctx.registry` 取官方 apply 的活动 fiber（fibers
 *   是 cordis DisposableList——可迭代、非数组，按迭代器消费）；行证据＝每个
 *   fiber 的 **`fiber.entry` 反向引用**（装载器 internal/plugin 钩子维护；
 *   宿主 dsh-agent-preset-registry／dsh-agent-default-model 同款读法）——
 *   预设组合行住在独立 PresetTree，根装载器枚举与 entry-init 事件都拿不到，
 *   fiber.entry 是唯一覆盖根树与预设树两种行证据的通道；要求
 *   `entry.moduleNamespace` 与锚链同一、`entry.disabled` 为假；组合键＝
 *   `scopeParentOf(scopeOf(agent))`（＝预设代作用域；dsh-agent-preset-registry
 *   bind/bindScopeParent 同源语义），要求 `scopeOf(fiber.ctx)` 与之相等；
 *   服务（tools/goals）一律经该真实行上下文解析（同源 Cordis service identity）。
 * - **注册**：`agent/created` 时向该顶层 Agent 的 `agent.ctx.tools` 以
 *   `{when}` 条件注册 async_goal（宿主 ToolLayer 对「按代理变体」的钦定通道；
 *   注册随 agent 作用域纤维处置撤销）。子代理（`origin === 'subagent'`）不
 *   注册——不可见比条件拒绝更强。注册以**候选供给判定**为前置条件（见
 *   `candidateSupply`）：供给未决组合不登记（装配前排除本包公开定义与指引
 *   段贡献），执行入口对任何已登记调用一律拒写。
 * - **准入（when）**：每步现读快照开关、顶层 Agent、Native 执行器
 *   （`instanceof` 官方 NativeToolExecutor——PTC 会话恒不获资格）、完整资格
 *   链；全部成立才返回 true 并**登记一次准入证据**（Agent＋准备信号＋授权
 *   代＋资格事实）。when 永不抛错（抛错＝ToolActivationError＝整步失败）。
 * - **组稿**：`system-prompt/assemble` waterfall（prepend）在最终呈现上核对
 *   真实 toolSet 的准入视图**以对象同一性包含本工具定义**、同 Runtime 下原生
 *   三目标工具与 Agent 可见对象逐一相等后，把 toolSet 与准入证据绑定，并注入
 *   `async-tools:goal-continuation` 指引段（词典 `goal.guidance.*`；语言在组稿
 *   waterfall 入口取定义当前记录的值，与宿主同段快照的工具声明同语）。
 * - **执行**：同步核对（PTC 嵌套拒收→Agent 活性→授权态与代→toolSet 绑定→
 *   资格链复验→服务在场→开放回合与步骤边界→目标状态→停止双锚→严格参数）后
 *   才调用宿主 `goals.resume(agent, ref)`（CAS）。从最后一次核对到
 *   `Session.append` 接收目标事件全在同一个同步栈内，不等待、不调用可重入
 *   用户入口（设计 3.7.2）。
 *
 * ## 授权代（设计 3.7.2 开关证据）
 *
 * 目标继续拥有独立授权状态：只接受本包宿主行快照源**当前可核**的授权事实
 * （on/off/unknown，带生效代）。快照缺席或降级＝unknown——不用最后一次 true、
 * 不用本行默认值充数。状态每次迁移（含 off↔unknown）授权代递增：关闭→旧请求
 * 拒绝，关→马上开不复活旧代；执行入口要求「当前代 === 准入时记录的代」。
 *
 * ## 停止双锚（设计 3.7.2，:882-889；GOAL-PAUSED-EDIT-022 修复）
 *
 * - 暂停形态：权威载体是 `goal/change` 事件；**暂停锚＝最近一次
 *   `operation === 'pause'` 的事件序**，要求 `openTurnStartSeq` 严格更大——
 *   暂停之后的编辑（edit 保序、不改激活）不移动锚，新回合内编辑过的暂停
 *   目标不再被误报「尚未进入新回合」。日志不可读或无 pause 事件＝缺证拒。
 * - 停止续轮形态：`goals.get` 实读 `activation === 'disarmed'` 后取**截至点
 *   四合一**：①截至点目标 id 与实读目标一致；②`openTurnStartSeq >=` 截至点
 *   （截至点是观察时 `sessions.get(id).seq`——下一事件序，回合起点恰在截至点上
 *   合法）；③从截至点（含）起的日志里全部 `goal/change` 都是**同一目标的
 *   edit**——任何非 edit（含 resume/complete/block/clear/再次 pause）＝保守
 *   拒；④修订链连续：首修订＝截至点修订+1、逐项+1、末修订＝实读当前修订
 *   （零 edit 时截至点修订＝实读修订）。expected 原样 CAS，不自动换新修订。
 * - 无截至点（冷恢复）：回退不靠「本包没观察到停用」作证——`goal/activation-
 *   changed` 的派发对早于本监听的抛错不围堵（rc.5 cordis :829-835/:863-866），
 *   宿主先改运行时再 emit（dsh-goal :792-807）：停用可已生效而本监听根本未被
 *   调用，观察缺席不是证据。放行靠**日志正向证据**：武装只经入日志的
 *   `create`/`resume` 提交（dsh-goal :653/:703、:860-879），未武装时 `disarm`
 *   是同值空操作（:627-632、:795）；故「记锚时运行时为 disarmed ＋ 锚后日志
 *   无武装提交」⟹ 运行时自锚起一直 disarmed ⟹ 任何停用都先于锚后的回合。
 *   **首触锚**＝记锚时该会话的 `session.seq`，来源：① `agent/created`（主锚）
 *   ——rc.5 工厂在日志就位（含恢复事件）后 announce（dsh-agent-loop
 *   :1586-1596），调用方拿到 Agent 才驱动回合 append turn/start（:744）；会话
 *   对象新建时运行时初始 disarmed（dsh-goal :781-791）且宿主自身监听置
 *   disarmed（:600-602）；② 行激活时已在册的活会话（行晚于 Agent 装载、换行
 *   重载）＝扫描时的 `session.seq`。两源都要求**可证实地**实读核对：锚模块
 *   已解析＋资格通过＋实读 disarmed（或实读无当前目标——其后任何武装提交
 *   必入日志、由锚后判据拦截）才记锚；未解析、资格失败（含资格链内部吞掉的
 *   异常）、实读 armed、读取抛错都不记锚（盲审 93c9961d 反例修正：宿主派发
 *   created 前已把 Agent 入册，更早的 created 监听可经公开 create/resume 武装，
 *   未核实锚会让被截断通知的同回合停用漏检）。锚模块解析后的补扫对既有锚
 *   重跑实读核对，核对不过即断锚。无锚、锚晚于回合起点、锚后有武装提交或
 *   日志不可读＝旧回合不可证，保守拒（盲审 B1-P1、复审 93c9961d）。停用观察
 *   已到达却未能入账为截至点时**就地**作废锚（改锚到当前序；无锚不新增——
 *   失败路径同守 1024 上限）。活跃会话的截至点被容量淘汰或会话终结时同步断锚。
 * - 暂停形态与停止形态共用「日志不可读＝缺证拒」；截至点四合一见上。
 *
 * ## 写入结果分类（设计 3.7.2 错误报告；GOAL-RESULT-UNKNOWN）
 *
 * 宿主 `resume` 无可信分段错误来源（`dsh-goal` commit :867 append 已提交 →
 * :879 `goal/changed` emit 可抛；同类同码不证出处）——**默认全部宿主抛错＝
 * 写入结果未知**（`goal.error.unconfirmed`：原生 `get_goal` 核对、不自动
 * 重试）。仅本包自有写前码（调用宿主之前自抛：资格/授权/回合/参数/状态/
 * 锚判据、原始 expected 与实读视图的 ID／修订独立比较（本轮实现）与 `goals.get`
 * 失败）＝确定拒绝。坏回执（非对象、`{}`、数组，或字段
 * 缺失／类型错／枚举外——判据与输出 schema 同约束，见 receiptProblem；插件内
 * 先拦：残缺值若流入宿主派发的输出后置校验，宿主只给不带 get_goal 指引的
 * 通用 `ToolOutputError`，dsh-tools pipeline :707-728）与本包组装失败同按
 * 结果未知。回执字段**只读一次成普通值**（receiptSnapshot），判读与组装吃同
 * 一份快照——带状态 getter 不得在判读与组装之间变值，让未经校验的组装值出
 * 界（盲审 B2-P2）；校验的就是将要返回的值，通用输出错误无从覆盖本分类。
 * 宿主派发在工具返回之后独有的故障（输出快照、渲染、呈现投影失败）发生在
 * 本包分类面之外，由宿主语义承接；本工具的输出经上述判据后为纯 JSON 值、
 * 渲染只做 JSON.stringify，该类故障在现行宿主契约下不可达。
 *
 * ## 有意差异与边界
 *
 * - 宿主原生 `update_goal` 不允许模型继续 paused（dsh-tool-goal :348）；本工具
 *   按需求 3.5 放开 paused（不分暂停来源）。
 * - 阻塞（blocked）、完成（complete）、轮次用尽、仍在自动续轮（active+armed）
 *   一律不继续（`goal.error.notResumable`）。
 * - 参数只有一个可判别对象 `expected`（严格 `{id,revision}`，拒绝未知字段——
 *   含 briefing 提过的 `action` 形态；设计 §3.7.2 v2 定稿）。
 *
 * @module dsh-async-tools/lib/goal
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ToolArgsError } from '@deepseek-ai/dsh-tools';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { LOG_PREFIX } from './config.js';
import { readDegraded, readSnapshot } from './settings.js';
import { t } from './text.js';

/** 工具名（与词典 goal.* 家族对应）。 */
export const GOAL_TOOL_NAME = 'async_goal';

/** 原生三目标工具名——资格链中与 Agent 可见对象逐一比对的名单。 */
const NATIVE_GOAL_TOOL_NAMES = ['get_goal', 'create_goal', 'update_goal'];

/** 停用观察截至点表与首触锚表各自的会话数上限。两者都是进程内事实（冷恢复走
 * 首触锚判据，见模块头）；上限只防无限增长，满时优先淘汰**已终结会话**
 * （见 evictWatermarkSlot／recordListenFloor）。 */
const WATERMARK_LIMIT = 1024;

/** 每个 Agent 保留的准入证据条数上限（步骤级；旧信号的证据过期即无效）。 */
const ADMISSION_LIMIT = 64;

/**
 * 候选供给判定（GOAL-ADMISSION-022／GOAL-WRITE-AUTH-01；设计 §3.7.4
 * 「逐组合处置」表＋§9.5.1 路线 B）：022 现行五版宿主均未提供 S11（宿主
 * 派发凭证）、S12（权威定型）与 S13（提交点持续许可）——逐组合表全部
 * 「不启用」，候选供给恒为 false：`agent/created` 不登记工具定义、组稿
 * waterfall 不接线（装配前排除本包公开定义与指引段贡献），执行入口对
 * **任何已登记调用**一律拒写（双保险——旧代登记残留在册或他源影子注册都
 * 不得写入；未证组合 U 只阻断新候选供给，不触发停供文案）。
 *
 * 测试注入翻转仅供受控验证供给侧逻辑与写前核对链本身，不构成供给证据
 *（设计 §9.5.1「不以离线规格、受控拒绝路径代替正例」）；宿主接口实现并
 * 经 §3.7.4 逐组合验收后再换算，不以版本号硬编码放宽。
 */
let candidateSupply = false;

/**
 * 测试注入口：翻转候选供给判定（生产面恒 false——见上）。
 * @param {boolean} value - 供给判定（仅测试装置使用）。
 * @returns {void}
 */
export function setGoalCandidateSupplyForTests(value) {
  candidateSupply = value === true;
}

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
  /** 停用观察截至点：sessionId → `{seq, goalId, revision}`（观察时
   * `sessions.get(id).seq`＝下一事件序，goalId/revision＝观察时目标身份与
   * 修订；锚一全称约束的窗口起点，见模块头）。 */
  const disarmWatermarks = new Map();

  /** 首触锚：sessionId → 记锚时该会话的 `session.seq`（来源：agent/created；
   * 行激活时在册活会话的扫描）。无截至点回退的日志证据链起点：记锚时运行时
   * 实读为 disarmed、锚后日志无武装提交 ⟹ 运行时自锚起一直 disarmed。与截至点
   * 表同上限、各自计数；截至点被淘汰或会话终结时与截至点同断（证据链破即保守）。 */
  const listenFloors = new Map();
  /** 准入证据：agent → Map(signal → admission)。 */
  const admissions = new Map();
  /** toolSet → 绑定（准入证据 + 绑定时的授权代）。WeakMap：toolSet 不可达即回收。 */
  const toolSetBindings = new WeakMap();
  /** 已注册的 Agent（防重复注册；宿主 register 同层重名会抛）。 */
  const registeredAgents = new WeakSet();
  /** 引擎持有的注册 disposers（双保险；agent 作用域处置本就自动撤）。 */
  const disposers = [];
  /** 授权态（含代；见模块头「授权代」）。 */
  let authorization = { state: 'unknown', generation: 1, revision: 0 };
  /** 工具定义（共享单例；初值取创建时快照的 agentLang，快照缺席为 en；描述随
   * 设置变更广播就地刷新；execute 闭包接引擎）。definitionLang 记定义两处文本
   * 当前的语言档：初值与构造同源，refreshDescriptions 写入两处文本后更新——指引段
   * 在组稿入口读它，与宿主同段快照的工具声明同语。 */
  let definitionLang = currentLang();
  const definition = buildDefinition(definitionLang, execute);
  let attached = false;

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

  // 引擎创建即启动装载（异步、不阻塞装载；失败记忆后不再重试）。装载成功
  // 后补扫在册活会话记锚（行激活早于锚模块解析时，attach 内的扫描无从实读
  // ——created 期也不记未核实锚，锚只能由这次补扫或其后的 created 写下，
  // 补扫兼对既有锚重跑实读核对）。
  void resolveAnchorHub().then((hub) => {
    if (hub !== null) sweepLiveAgents();
  });

  /**
   * 读当前授权事实（on/off/unknown，带生效代）。每次调用现读快照与降级位：
   * 快照缺席或自检降级＝unknown。状态迁移（含 off↔unknown）即换代。
   * @returns {{state:'on'|'off'|'unknown', generation:number, revision:number}}
   */
  function readAuthorization() {
    const snap = readSnapshot();
    const degraded = readDegraded() !== undefined;
    let next = 'unknown';
    if (snap !== undefined && !degraded) {
      next = snap.agentManageGoal === true ? 'on' : 'off';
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
   * 截至点表满时的淘汰（盲审 P2-1：朴素 FIFO 可能丢活跃会话的观察）。策略：
   * 先淘汰**已终结会话**的记录（`sessions.get(id)` 查无＝不在册）；全部在册
   * 时退化为最旧优先，并**同步删除该会话的首触锚**——锚是无截至点回退证据链
   * 的起点，截至点一失该链即破，回退分支按缺证拒（盲审 B1-P1：不能让被淘汰
   * 的旧回合经回退放行）。容量 1024 下正常部署不触顶。
   */
  function evictWatermarkSlot() {
    const sessions = ctx.get('sessions');
    for (const sessionId of disarmWatermarks.keys()) {
      if (sessions?.get?.(sessionId) === undefined) {
        disarmWatermarks.delete(sessionId);
        listenFloors.delete(sessionId);
        return;
      }
    }
    const oldest = disarmWatermarks.keys().next().value;
    disarmWatermarks.delete(oldest);
    listenFloors.delete(oldest);
  }

  /**
   * 记锚前提核对（设计 :887）：记锚时点宿主运行时 activation 须**可证实**为
   * disarmed——无截至点回退据此与日志合证「自锚起一直 disarmed」。不可证的
   * 一律不记锚（盲审 93c9961d 反例修正）：①锚模块尚未解析（装载早期）——
   * 宿主在派发 agent/created 前已把 Agent 入册（dsh-agent-loop :1586-1596），
   * 更早注册的 created 监听可经公开 create/resume 武装（dsh-goal :759-774 不
   * 限制 announce 完成），未解析时无从实读，记下即成未核实锚；②资格不通过
   * ——qualifyAgent 内部吞掉的异常同样落为 ok:false，与显式失败一并按不可证
   * 处理；③实读抛错＝不可证。可证分支：资格通过＋实读 armed → 不记锚；
   * 实读 disarmed 或**实读无当前目标**（goals.get 为空——此时不存在可被停
   * 用的运行时状态，其后任何目标都须经入日志的 create/resume 武装，由锚后
   * 武装提交判据拦截）→ 记锚。锚模块解析后的补扫对既有锚重跑本核对，
   * 核对不过即断锚（见 sweepLiveAgents）。
   * @returns {boolean} 运行时是否**不可证实为** disarmed（true＝不记锚）。
   */
  function runtimeNotDisarmed(agent) {
    if (anchorHub === undefined || anchorHub === null) return true;
    let qual;
    try {
      qual = qualifyAgent(agent);
    } catch {
      return true;
    }
    if (qual?.ok !== true) return true;
    try {
      const view = qual.goals.get(agent);
      return view !== undefined && view !== null && view.activation !== 'disarmed';
    } catch {
      return true;
    }
  }

  /**
   * 记录首触锚（记锚时该会话的 `session.seq`；已在册则不动——取最早）。来源：
   * agent/created（主锚）、行激活时在册活会话的扫描（锚模块解析后补扫）。
   * 记锚前提见 runtimeNotDisarmed：未解析、资格失败（含资格链内部吞掉的
   * 异常）、实读 armed、读取抛错都不记锚——未经核实的锚不放行任何旧回合
   * （盲审 93c9961d）。表满时先清已终结会话的锚；仍满则放弃记录——该会话
   * 的回退按缺证拒（保守方向，不挤掉在册会话的锚）。
   */
  function recordListenFloor(agent) {
    try {
      if (attached === false) return;
      const sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || listenFloors.has(sessionId)) return;
      if (runtimeNotDisarmed(agent)) return;
      if (listenFloors.size >= WATERMARK_LIMIT) {
        const sessions = ctx.get('sessions');
        for (const known of listenFloors.keys()) {
          if (sessions?.get?.(known) === undefined) listenFloors.delete(known);
        }
        if (listenFloors.size >= WATERMARK_LIMIT) return;
      }
      const seq = agent.session.seq;
      if (Number.isSafeInteger(seq) && seq >= 0) listenFloors.set(sessionId, seq);
    } catch {
      /* 锚是保守证据，记录失败不阻断其余逻辑 */
    }
  }

  /**
   * 行激活时已在册的活会话记锚（行晚于 Agent 装载、换行重载；锚模块解析后
   * 补扫）：无锚会话经 runtimeNotDisarmed 实读核对后记锚；**既有锚也在补扫
   * 中重跑实读核对**——核对不过（运行时已 armed、资格失效或不可实读）即断锚
   * （盲审 93c9961d：hub 解析后的补扫不得保留未经核实的锚；现行记锚路径下
   * 未核实锚不入册，此核对是对既有锚的运行时复核，防锚记下后运行时已变）。
   * 监听已就位、本行尚未驱动任何步骤——此后任何 turn/start 都不早于该锚，
   * 此前已开放的回合早于它（保守拒）。枚举失败＝无锚。
   */
  function sweepLiveAgents() {
    if (attached === false) return;
    try {
      for (const live of ctx.get('agents')?.list?.() ?? []) {
        const sessionId = live?.session?.id;
        if (typeof sessionId === 'string' && listenFloors.has(sessionId)) {
          if (runtimeNotDisarmed(live)) listenFloors.delete(sessionId);
        } else {
          recordListenFloor(live);
        }
      }
    } catch {
      /* 锚是保守证据：枚举失败只是这些会话走缺证拒 */
    }
  }

  /**
   * 就地作废某会话的首触锚：停用**已被观察到**却未能入账为截至点时调用——
   * 载荷本身证明此刻运行时已 disarmed，旧锚却会把「自旧锚起无停用」继续
   * 外推到此后（盲审 P1：失败保留老首触＝把漏观错作没发生）。改锚到当前
   * 序号（本引擎此后仍在监听：后续停用照常入账或再次作废）；读不到序号即
   * 断锚。只改写已在册的锚、不新增条目（复审 P3：失败路径同守 1024 上限，
   * 无锚会话保持缺证拒）。当前开放回合的起点恒早于新锚，本回合内一律拒。
   */
  function distrustListenFloor(sessionId) {
    if (!listenFloors.has(sessionId)) return;
    try {
      const seq = ctx.get('sessions')?.get?.(sessionId)?.seq;
      if (Number.isSafeInteger(seq) && seq >= 0) {
        listenFloors.set(sessionId, seq);
        return;
      }
    } catch {
      /* 序号不可读即断锚 */
    }
    listenFloors.delete(sessionId);
  }

  /**
   * 记录一次停用观察截至点（`goal/activation-changed` → disarmed 时同步读
   * `sessions.get(id).seq`——下一事件序；事件观察在其后，见设计 :886）。
   * 截至点是 tuple `{seq, goalId, revision}`：goalId 与截至点后窗口的「同一目标」
   * 约束、revision 与修订链首项（锚+1）都取自载荷实读。按 seq 单调：更晚观
   * 察覆盖旧值，同位后观（更 fresh 的目标状态）亦覆盖。载荷缺 id/revision
   * （宿主无目标时不发 goal 键、合成载荷不完整）、会话查无、序号不可读或
   * 记录抛错＝**停用已观察到但未入账**：作废该会话的首触锚
   * （distrustListenFloor），不得沿用旧锚推断「监听期内无停用」。
   */
  function recordDisarmObservation(payload) {
    let sessionId;
    try {
      sessionId = payload?.sessionId;
      if (typeof sessionId !== 'string' || payload?.goal?.activation !== 'disarmed') return;
      const goalId = payload.goal.id;
      const goalRevision = payload.goal.revision;
      if (typeof goalId !== 'string' || goalId.length === 0
        || !Number.isSafeInteger(goalRevision) || goalRevision < 1) throw new Error('payload');
      const session = ctx.get('sessions')?.get?.(sessionId);
      const seq = session?.seq;
      if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('seq');
      const prev = disarmWatermarks.get(sessionId);
      if (prev !== undefined && prev.seq > seq) return;
      if (prev === undefined && disarmWatermarks.size >= WATERMARK_LIMIT) {
        evictWatermarkSlot();
      }
      disarmWatermarks.set(sessionId, { seq, goalId, revision: goalRevision });
    } catch {
      if (typeof sessionId === 'string') distrustListenFloor(sessionId);
    }
  }

  /**
   * 读会话全部事件（`snapshotEvents` 是宿主弃用族中的**既有读取**：
   * dsh-session :1523-1535「既有逻辑可留、禁止新调用」——本引擎的调用先于
   * 该标记存在，按设计 B1「复用既有读取」保留并在此记录）。不可读（抛错或
   * 非数组）返回 `undefined`：两形态都按缺证保守拒，不放回旧开放回合。
   */
  function readEvents(session) {
    try {
      const events = typeof session?.snapshotEvents === 'function'
        ? session.snapshotEvents() : undefined;
      return Array.isArray(events) ? events : undefined;
    } catch {
      return undefined;
    }
  }

  /** 暂停锚：最近一次 `operation === 'pause'` 的 `goal/change` 事件序。 */
  function pauseAnchorSeq(events) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i];
      if (event?.type !== 'goal/change') continue;
      if (event.data?.operation === 'pause') return event.seq;
    }
    return undefined;
  }

  /**
   * 自锚起（seq >= floor）首个**武装提交**的事件序；无则 undefined。武装只经
   * 入日志的 `create`/`resume` 提交（dsh-goal :653/:703；commit :860-879 必
   * append `goal/change`），其余提交与 `disarm()` 都只会置 disarmed。锚后出
   * 现武装提交＝运行时曾离开 disarmed，此后何时回到 disarmed 不在日志里
   * （`disarm()` 不留日志）——无截至点即不可证，回退拒。
   */
  function armingSeqSince(events, floor) {
    for (const event of events) {
      if (event?.type !== 'goal/change') continue;
      const seq = event.seq;
      if (!Number.isSafeInteger(seq) || seq < floor) continue;
      const operation = event.data?.operation;
      if (operation === 'create' || operation === 'resume') return seq;
    }
    return undefined;
  }

  /**
   * 锚一全称约束（设计 :885：从截至点 W 起（含 W）纳入所有 `goal/change`）：
   * 窗口内只允许同一目标（`goalId` 一致）的连续 edit——任何非 edit 的
   * `goal/change`（resume/complete/block/clear/再次 pause）＝保守拒；修订链
   * 连续（首修订＝W.revision+1、逐项+1、末修订＝实读当前修订，零 edit 时
   * W.revision＝实读修订）。窗口读不到（日志不可读／截至点越出日志末端）＝
   * 缺证保守拒，不以更旧事件补位。
   * @param {readonly object[]|undefined} events - 会话事件（readEvents 产物）。
   * @param {{seq:number, goalId:string, revision:number}} watermark - 截至点。
   * @param {number} viewRevision - `goals.get` 实读的当前修订。
   * @returns {string|null} 拒因（null＝通过）。
   */
  function disarmWindowProblem(events, watermark, viewRevision) {
    if (events === undefined) return 'events-unreadable';
    if (watermark.seq > events.length) return 'watermark-beyond-log';
    let expectedRevision = watermark.revision;
    for (const event of events) {
      if (event?.type !== 'goal/change') continue;
      const seq = event.seq;
      if (!Number.isSafeInteger(seq) || seq < watermark.seq) continue;
      const data = event.data;
      if (data?.operation !== 'edit' || data?.goal?.id !== watermark.goalId) {
        return 'non-edit-in-window';
      }
      expectedRevision += 1;
      if (data?.goal?.revision !== expectedRevision) return 'revision-chain-broken';
    }
    if (expectedRevision !== viewRevision) return 'chain-end-mismatch';
    return null;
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

  /** 登记一次准入证据（Agent＋准备信号 → 授权代与资格事实快照）。 */
  function recordAdmission(agent, signal, qual, auth) {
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
      qualification: qual
    });
  }

  /** 取（Agent, 信号）的准入证据。 */
  function admissionFor(agent, signal) {
    return admissions.get(agent)?.get(signal);
  }

  /** 条件准入（宿主每步 resolve 调用；永不抛错）。 */
  function when(context) {
    try {
      // 候选供给未决（设计 §3.7.4 逐组合表「不启用」）：恒不进入模型声明——
      // 正常形态下定义未登记、when 无人调用；此检查作为双保险，覆盖旧代登记残留。
      if (!candidateSupply) return false;
      const agent = context?.agent;
      if (agent === undefined || agent === null || typeof agent !== 'object') return false;
      if (context.signal?.aborted === true) return false;
      if (anchorHub === undefined || anchorHub === null) return false;
      const auth = readAuthorization();
      if (auth.state !== 'on') return false;
      if (agent.session?.header?.origin === 'subagent') return false;
      const registry = ctx.get('agents');
      if (registry === undefined || registry.get?.(agent.id) !== agent) return false;
      const qual = qualifyAgent(agent);
      if (!qual.ok) return false;
      recordAdmission(agent, context.signal, qual, auth);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 执行入口（同步：从核对到 `goals.resume` 落 `Session.append` 同栈完成）。
   * 拒绝原因逐条对应词典 `goal.error.*`（随 agentLang）。
   */
  function execute(args, exec) {
    // 写前自检第零项（GOAL-WRITE-AUTH-01／GOAL-ADMISSION-022）：候选供给
    // 未决（逐组合表「不启用」）——任何已登记调用（旧代登记残留、他源影子
    // 注册）一律拒写、零写入；不区分调用来源形态。
    if (!candidateSupply) throw goalError('goal.error.combinationUnsupported');
    // 写前自检第一项：PTC 嵌套派发拒收（exec.parent 在场即传输子派发）。
    if (exec?.parent !== undefined) {
      throw goalError('goal.error.ineligible');
    }
    const agent = exec?.agent;
    if (agent === undefined || agent === null || typeof agent !== 'object') {
      throw goalError('goal.error.ineligible');
    }
    if (agent.session?.header?.origin === 'subagent') {
      throw goalError('goal.error.ineligible');
    }
    // 活性：registry 必须仍持有**同一 Agent 对象**（宿主权威活性判据）。
    const agents = ctx.get('agents');
    if (agents === undefined || agents.get?.(agent.id) !== agent) {
      throw goalError('goal.error.ineligible');
    }
    // 授权（独立状态，不用可沿用旧值）。
    const auth = readAuthorization();
    if (auth.state === 'unknown') throw goalError('goal.error.authorizationUnknown');
    if (auth.state === 'off') throw goalError('goal.error.disabled');
    // toolSet 绑定：本步 toolSet 必须由真实组稿绑定过准入证据，且属同一 Agent。
    const binding = exec.toolSet === undefined ? undefined : toolSetBindings.get(exec.toolSet);
    if (binding === undefined || binding.admission.agent !== agent) {
      throw goalError('goal.error.ineligible');
    }
    if (binding.generation !== auth.generation) {
      // 代不符＝授权世界已换代（撤回或关闭后重开）：旧请求不复活。
      throw goalError('goal.error.authorizationUnknown');
    }
    // 驱动窗口（设计 :874；官方 dsh-tool-goal :30 同款三联）：Agent 必须仍在
    // 册、状态 running、且是当前发起者——写窗口之外的迟到调用拒收。
    if (agent.status !== 'running' || typeof agents.currentInitiator !== 'function'
      || agents.currentInitiator() !== agent) {
      throw goalError('goal.error.ineligible');
    }
    // 调用证据捕获（同上 :874 的 token/callId 项）：绑定记录补执行调用身份，
    // 事后可核对一次写入对应哪一次调用。
    if (exec.token !== undefined || exec.callId !== undefined) {
      binding.lastCall = { ...(exec.token === undefined ? {} : { token: exec.token }),
        ...(exec.callId === undefined ? {} : { callId: exec.callId }) };
    }
    // 资格链复验（组稿后的世界可能已变：行卸载、fiber 退出、执行器替换）。
    const hub = anchorHub;
    if (hub === undefined || hub === null) throw goalError('goal.error.combinationUnsupported');
    const qual = qualifyAgent(agent);
    if (!qual.ok) {
      throw goalError(qual.reason === 'combination'
        ? 'goal.error.combinationUnsupported' : 'goal.error.ineligible');
    }
    const session = agent.session;
    if (!(session instanceof hub.session.Session)) {
      // 会话类身份与锚链不符＝组合证据不成立（隐藏判据的运行期复核）。
      throw goalError('goal.error.combinationUnsupported');
    }
    const goals = qual.goals;
    // 目标服务运行期身份：官方 GoalService 的实例（①②③ 判据的代码同一性）。
    if (!(goals instanceof hub.goalService.GoalService)) {
      throw goalError('goal.error.combinationUnsupported');
    }
    // 回合与步骤边界：开放回合内、最近步骤边界为 start（执行须在步骤内）。
    const boundary = agents.turnBoundaryOf?.(session);
    const openTurnStartSeq = boundary?.openTurnStartSeq;
    if (!Number.isSafeInteger(openTurnStartSeq) || openTurnStartSeq < 0
      || boundary?.lastStepBoundary?.kind !== 'start') {
      throw goalError('goal.error.newTurnRequired');
    }
    // 严格参数（拒绝未知字段——含 action 等旧形态）；违例句随 agentLang，与
    // goalError 的拒绝原因取同一语言来源。
    const problem = strictArgsProblem(args, currentLang());
    if (problem !== null) throw new ToolArgsError([problem]);
    const expected = { id: args.expected.id, revision: args.expected.revision };
    // 目标状态（实读；`goal/change` 与 activation 观察不含暂停来源）。宿主
    // `goals.get` 返回**扁平视图**（dsh-goal :882-890：{...goal, roundsStarted,
    // createdAt, updatedAt, activation}），无 .goal 键——嵌套 {goal:{…}} 是
    // dsh-tool-goal goalValue() 的模型输出包装，不是服务面形状（盲审 P1-1）。
    let view;
    try {
      view = goals.get(agent);
    } catch {
      throw goalError('goal.error.unavailable');
    }
    if (view === undefined || view === null) throw goalError('goal.error.stale');
    if (view.phase === 'complete' || view.phase === 'blocked'
      || Number.isSafeInteger(view.maxGoalRounds) && view.roundsStarted >= view.maxGoalRounds
      || view.phase === 'active' && view.activation === 'armed') {
      throw goalError('goal.error.notResumable');
    }
    // 停止双锚（设计 :882-889；暂停锚只认 pause 事件、锚一全称约束）。
    const events = readEvents(session);
    if (view.phase === 'paused') {
      // 暂停形态：权威载体＝goal/change（operation pause）；回合起点严格晚于
      // 暂停锚。日志不可读或无 pause 事件＝缺证拒（不以旧事件补位）；暂停后
      // 的 edit 不移动锚（GOAL-PAUSED-EDIT-022：新回合内只被编辑不误报）。
      const pauseSeq = events === undefined ? undefined : pauseAnchorSeq(events);
      if (pauseSeq === undefined || openTurnStartSeq <= pauseSeq) {
        throw goalError('goal.error.newTurnRequired');
      }
    } else if (view.phase === 'active' && view.activation === 'disarmed') {
      const watermark = disarmWatermarks.get(session.id);
      if (watermark !== undefined) {
        // 停止续轮形态·截至点四合一：id 一致＋回合起点不早于截至点（等号合法，
        // 截至点是下一事件序）＋窗口全称约束＋修订链闭合到实读修订。
        if (watermark.goalId !== view.id
          || openTurnStartSeq < watermark.seq
          || disarmWindowProblem(events, watermark, view.revision) !== null) {
          throw goalError('goal.error.newTurnRequired');
        }
      } else {
        // 无截至点（冷恢复）：回退不靠「本包没观察到停用」作证——宿主先改运行时
        // 再 emit（dsh-goal :792-807），派发对早于本监听的抛错不围堵（rc.5
        // cordis :829-835/:863-866）：停用可已生效而本监听未被调用。放行靠
        // 日志正向证据（模块头「无截至点」条）：首触锚（记锚时运行时实读为
        // disarmed：agent/created 或行激活扫描）＋锚后日志无武装提交 ⟹ 运行
        // 时自锚起一直 disarmed ⟹ 任何停用先于锚后的回合；回合起点不早于
        // 锚即新回合可信。无锚（created 未被本行观察、截至点被淘汰或观察失败
        // 断锚）、锚晚于回合起点、锚后有武装提交（此后的停用何时发生不在日
        // 志里）或日志不可读＝旧回合不可证，保守拒（盲审 B1-P1、复审 93c9961d）。
        const floor = listenFloors.get(session.id);
        if (events === undefined || floor === undefined || openTurnStartSeq < floor
          || armingSeqSince(events, floor) !== undefined) {
          throw goalError('goal.error.newTurnRequired');
        }
      }
    } else {
      // 其余状态组合（如 paused 之外的 disarmed 相）不可证可继续。
      throw goalError('goal.error.notResumable');
    }
    // 写前独立比较（022 前缺项，本轮实现）：调用 goals.resume 之前，把原始
    // expected 与实读视图的 ID／修订独立比较——不符＝本包写前确定拒绝
    //（resume 零次、零写）；相符仍把原始 expected 原样交宿主 CAS、不换修订
    // 重试（宿主 CAS 仍生效：实读与提交同栈内再核对一次）。
    if (view.id !== expected.id || view.revision !== expected.revision) {
      throw goalError('goal.error.stale');
    }
    // CAS 写入（同栈，expected 原样交给宿主、不自动换新修订）。宿主 resume
    // 无可信分段错误来源（dsh-goal :860-879：append :867 已提交 → :879 emit
    // 可抛；同类同码不证出处）——默认**全部宿主抛错＝写入结果未知**
    //（GOAL-RESULT-UNKNOWN），经 `goal.error.unconfirmed` 报告：原生 get_goal
    // 核对、不自动重试；本工具不在此区分 GoalError/普通异常/写前写后。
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
    // 让残缺值流入宿主派发后置校验（pipeline :707-728 的通用 ToolOutputError
    // 不带 get_goal 核对指引）；不自动重试（盲审 B2-P2）。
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
        const auth = readAuthorization();
        if (auth.state !== 'on') return inner;
        const admission = admissionFor(agent, context.signal);
        if (admission === undefined) return inner;
        // 真实 toolSet 的准入视图以对象同一性包含本工具定义＝本步 when 确实通过。
        const admitted = ctx.tools.definitions(context.scope, context.toolSet);
        if (!admitted.includes(definition)) return inner;
        // 资格链复验＋与准入证据一致（同一组合、同一行）。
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
        if (auth.generation !== admission.authGeneration) return inner;
        toolSetBindings.set(context.toolSet, {
          admission: {
            ...admission,
            qualification: qual
          },
          generation: auth.generation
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
   * agent/created：向顶层 Agent 注册（宿主钦定的按代理通道）。注册**不以
   * 授权态或资格为前置条件**（盲审 P1-2）：开关开启前已创建的会话是常态场景，若
   * 以授权作为注册前提，开启后这些会话永不获注册。可见性由 `when` 每步现判（授权
   * 态、资格链、执行器都在 when 里），注册本身不授予任何能力——安全面无损失。
   */
  function onAgentCreated(payload) {
    try {
      if (attached === false) return;
      const agent = payload?.agent ?? payload;
      if (agent === undefined || agent === null || typeof agent !== 'object') return;
      if (registeredAgents.has(agent)) return;
      if (agent.session?.header?.origin === 'subagent') return;
      // 首触主锚（设计 :887）：agent/created 必先于该活会话任何 turn/start——
      // rc.5 工厂 initializeAgent 在日志就位（含恢复事件）后 announce
      // （dsh-agent-loop :1586-1596；新建与 resume 同径），调用方拿到 Agent
      // 后才驱动回合 append turn/start（:744）。会话对象新建时运行时初始
      // disarmed（dsh-goal :781-791）；记锚前经资格链实读核对确为 disarmed
      // （runtimeNotDisarmed：未解析、资格失败（含内部吞掉的异常）、实读
      // armed、读取抛错一律不记锚——宿主派发 created 前已把 Agent 入册，
      // 更早的 created 监听可经公开 create/resume 武装，未核实锚不可用）。
      // when()/activation 观察不再记锚：二者都在回合开始之后到达，且
      // activation 派发可被早序监听的抛错截断（rc.5 cordis :829-835/:863-866），
      // 不能作证据链起点。
      recordListenFloor(agent);
      // 候选供给未决（设计 §3.7.4）：装配前排除本包公开定义贡献——不登记
      // async_goal。锚与截至点照记（证据链独立于供给，供给翻转后无需重建）。
      if (!candidateSupply) return;
      const tools = agent.ctx?.tools;
      if (tools === undefined || typeof tools?.register !== 'function') return;
      const dispose = tools.register(definition, { when });
      if (typeof dispose === 'function') disposers.push(dispose);
      registeredAgents.add(agent);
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
      ctx.on('goal/activation-changed', (payload) => {
        // 停用观察只记截至点（入账失败就地作废锚）。不记首触锚：派发可被早序
        // 监听的抛错截断，观察到达不是可依赖的证据链起点。
        recordDisarmObservation(payload);
      }, { global: true }),
      ctx.on('agent/created', onAgentCreated),
      ctx.on('agent/disposed', (payload) => {
        const agent = payload?.agent ?? payload;
        admissions.delete(agent);
        // 会话终结即清其截至点观察与首触锚（终结会话不再需要增强
        // 证据，也让容量淘汰的压力只来自在册会话）。
        const sessionId = agent?.session?.id;
        if (typeof sessionId === 'string') {
          disarmWatermarks.delete(sessionId);
          listenFloors.delete(sessionId);
        }
      })
    ];
    // 候选供给未决（设计 §3.7.4／8.5.5）：指引段贡献同样在装配前排除——
    // 组稿 waterfall 不接线（供给翻转后行重载接线，登记是长期的）。
    if (candidateSupply) offs.push(wireAssembly(ctx));
    // 行激活时已在册的活会话记锚（行晚于 Agent 装载、换行重载）：锚＝扫描时
    // 的 session.seq，须经锚模块实读核对（未解析、资格失败、实读 armed、读取
    // 抛错都不记锚）。锚模块尚未解析时本次扫描无锚可记，装载成功后由创建期
    // 的 resolveAnchorHub().then 补扫（sweepLiveAgents，兼对既有锚重跑核对）。
    // 枚举失败＝无锚。
    if (anchorHub !== undefined && anchorHub !== null) sweepLiveAgents();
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
      disarmWatermarks.clear();
      listenFloors.clear();
    };
  }

  /** 设置卡状态 RPC 供值（见 GoalStateService）。 */
  function state() {
    const auth = readAuthorization();
    return { state: auth.state, generation: auth.generation, revision: auth.revision };
  }

  /** volatile 提交后就地刷新描述（与 refreshToolDescriptions 同一模式）。取值口径
   * 与构造初值相同；两处文本写入后记下 definitionLang——定义写入失败（对象不可
   * 写）时两者都不变，指引段继续跟随定义的现行语言。 */
  function refreshDescriptions() {
    const lang = currentLang();
    definition.description = t(lang, 'goal.tool.description');
    definition.parameters.properties.expected.description = t(lang, 'goal.tool.expected');
    definitionLang = lang;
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
      recordDisarmObservation,
      admissionFor,
      bindToolSet: (toolSet, value) => toolSetBindings.set(toolSet, value),
      bindingFor: (toolSet) => toolSetBindings.get(toolSet),
      watermarkFor: (sessionId) => disarmWatermarks.get(sessionId),
      listenFloorFor: (sessionId) => listenFloors.get(sessionId),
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
