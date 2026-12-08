/**
 * 宿主半边（**角色**，不是独立入口）：播报设置快照，不注册任何工具。
 *
 * ## 定位（设计 §5.1）
 *
 * 宿主角色不做设置命名空间注册，也不接入预设生命周期：
 *
 * - 设置表单来自 **entry Config 的 volatile 字段**（宿主行 `async-tools-host` 的
 *   `dsh.bundle.patch` 行配置），由插件管理页的 **`plugins.bundle.config`** keyed 槽渲染在
 *   **本包插件页的描述与组件行之间**（键 = 包名，`client.js` 注册；设计 §5.3）——
 *   不需要任何命名空间注册代码；
 * - 预设行生命周期由 loader 拥有：补丁在，预设就在；补丁移除，预设消失。
 *
 * 于是宿主角色只剩一件事：**把本行 config 物化成生效快照、并跟随 volatile 提交刷新**
 * （`lib/settings.js` 的 `attachSnapshotSource`）。
 *
 * ## 为什么宿主半边仍必须待在宿主侧
 *
 * `dsh-client-modules` 只遍历 `ctx.loader.entries()`（`dsh-client-modules/lib/index.js:558`
 * 与 `:854`）来决定把哪些包的前端代码发给浏览器，而**预设子树不在
 * 那个集合里**——设置卡片要能出现，本包就必须是宿主侧的一行（由 `cordis.patch.yml` 的无 `toolName`
 * 行承担，见 `lib/index.js`）。
 *
 * 反方向的约束同样不变：宿主侧的行**不得注册工具**（需求 §3.2：那会进全局工具层，塞给
 * 所有预设）。本模块零工具注册。
 *
 * ## 故障姿态
 *
 * - **首播失败 = 降级运行**（`lib/settings.js` 内 catch）：本行 config 坏（跨字段
 *   违例——逐字段校验拦不住、只有跨字段判据能拦）时**不 fail-fast**——若抛错
 *   让行不激活，`describe` 只收激活行、设置卡片整个消失，用户就失去应用内修复
 *   通道。降级 = 回退出厂默认值快照 + stderr 说明 + 降级基线（回调三形，设计
 *   §5.1：与降级时刻自检失败值深度相等的提交放行，与基线不同的非法写入照常
 *   拒绝），行保持激活，改正保存即恢复（清基线再武装）。
 * - **volatile 刷新失败 = 用户输入问题，保旧快照**（`lib/settings.js` 内已 catch）：
 *   不打掉本行、不静默。
 *
 * ## 静默失败防护 c 防线：常驻纪律段（需求 §6.3）
 *
 * 宿主半边在快照播报之外**多注册三件事**，同一 `ctx.inject(['systemPrompt'], …)`
 * 子 scope 内完成。第一件：运行时 context（`async-tools:discipline`，order 130）
 * ——开关开时向组稿目标为**名单内预设**（`boundPresets`）的新会话注入执行纪律段，
 * 由 `isPresetBound` 按组稿上下文现读；其余预设（含宿主行自身的其他会话）的
 * text 返回空串，由 `dsh-system-prompt` 的渲染层过滤（空串
 * 段不出现），context 本身不注销（避免注册窗口闪烁）。预设按组稿上下文现查
 * （`ctx.get('sessions')` + `ctx.get('agentPresets')` 域读 `presetForSession`，
 * 与提问接管判定②同一条读取路径，设计 1.3），两服务缺席或读取失败时 text 恒空
 * 串，纪律段不出现
 * （失效安全方向 = 关）。
 *
 * 第二件：预设执行纪律 section（`async-tools:agent-discipline`，需求 §5.3/§9.1
 * ASK-01）——落在系统提示正文（persona 之后），向名单内预设的会话注入异步等待／
 * 委托／提问角色纪律（内置两预设用专属变体，名单内其他预设用通用变体）；
 * 语言档现读快照 `agentLang`，不受 `silentFailureGuard` 控制。
 * 详见 applyHostHalf 内的注册注释。
 *
 * 第三件：Token 优化可选纪律段（`async-tools:token-guidance`，需求 §3.6.1，
 * 设计 §3.8.1）——`system-prompt/assemble` waterfall 上的组稿贡献，按当次请求
 * 的实际准入工具集与 PTC 呈现证据求值 16 条纪律的适用性；只在有适用短句时
 * 追加一个系统提示段。详见 applyHostHalf 内的注册注释。
 *
 * 第四件：目标继续引擎（`lib/goal.js`，需求 §3.5，设计 §3.7）——宿主行的
 * async_goal 装载点：引擎收集官方行证据、在 `agent/created` 时向顶层 Agent
 * 注册条件工具、组稿时绑定 toolSet 并注入 `async-tools:goal-continuation`
 * 指引段；另挂 `async-tools-goal` 状态 RPC（设置卡「授权未知」提示的供值
 * 方）。工具注册走 Agent 自己的作用域层（宿主钦定的按代理通道），宿主行自身
 * 仍零工具注册（§3.2 约束不破）。
 *
 * 注册层依据（宿主真实收集链）：`SystemPrompt.assemble` 经 `layers.merge(scope)`
 * 收集 **global 层 ＋ agent scope 父链**上的 contexts——宿主行（bundle patch 层）
 * 无 scope 标签，注册落 global 层、所有会话组稿可见，与宿主成例
 * `working-directory:current`（`dsh-working-directory/lib/index.js:41`，装载于
 * dsh-base 的插件行直接 `ctx.systemPrompt.context()`）同一层。
 *
 * 这是**运行时 inject 而非静态表**（sandbox-policy 成例）：静态 `inject` 列保持不变，
 * system-prompt 只在开关开的会话组稿时才被真正用到；没有 systemPrompt 服务的部署里
 * 子 scope 永不激活，插件照常装载（a/b 两防线不受影响）。
 *
 * @module dsh-async-tools/lib/host
 */
import { AskBatchRegistry, AskTakeoverService, shouldTakeover } from './ask-takeover.js';
import { isPresetBound } from './descriptions.js';
import { createGoalEngine, GoalStateService } from './goal.js';
import { notifySettingsChanged, onSettingsChanged } from './refresh-bus.js';
import { attachSnapshotSource, readSnapshot } from './settings.js';
import { SettingsStateService } from './settings-state.js';
import {
  applyDeny, ownedPresetIds, parsePresetContent,
  readApplications, readBaseline, readCandidate, readRegistered, readRegistryStamps,
  readWithdrawing, readRestrictFailures,
  recordRestrictFailure, recordTrialCredential, refreshRestrictFailureRepresentation,
  restrictLedger, markerRegistry,
  residentGenerationEvidence, synthesizeCatalog, verifyTrialSignature,
  notifyRestrictLedgerChanged
} from './token-stop.js';
import { rowConfigOf } from './tool-rows.js';
import { DISCIPLINE_PRESET_VARIANTS, nativeDelegationEntry, renderTokenGuidance, selectTokenGuidance, t } from './text.js';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope';
import { createRequire } from 'node:module';

/**
 * 失败登记写入 restrict 登记表（九轮补充②·6ff825a6 八轮终审）：失败与成功同生命周期——Agent
 * effect 停止/卸载时按**本代**条件清掉失败登记并通知，不长期污分母；登记本身
 * 也是 restrict 登记表变化（通知装配侧重求值）。
 */
const failedLedgerWithCleanup = (agent, presetId, attempt, failedTools) => {
  restrictLedger.set(agent, { presetId, attempt, dispose: undefined, failed: true,
    failedTools: Array.isArray(failedTools) ? [...failedTools] : undefined });
  // 十一轮P1（701d27e2 终审）：真 Cordis `ctx.effect(execute)` 注册时执行
  // execute、收集其**返回的 disposer**——清理必须作为返回值（`() => cleanup`）。
  agent?.ctx?.effect?.(() => () => {
    const held = restrictLedger.get(agent);
    if (held?.attempt === attempt) {
      restrictLedger.delete(agent);
      // 十一轮P2：预设级失败按存活 Agent 的失败工具集合重算。
      refreshRestrictFailureRepresentation(presetId, attempt);
      try { notifyRestrictLedgerChanged(); } catch { /* 通知失败不阻断清理 */ }
    }
  }, 'async-tools: token tool stop (failed)');
  try { notifyRestrictLedgerChanged(); } catch { /* 通知失败不阻断对账 */ }
};

/**
 * 换代对账（设计 :1011/:1653②；详见 applyHostHalf 内注册注释）：读 Agent 当前
 * 所在代的标记（`scopeParentOf(scopeOf(agent.ctx))`＝预设代作用域键 → markerRegistry），
 * 与已挂 restrict（restrictLedger）的尝试身份比对；不一致先撤旧再按新代重挂。
 * deny 挂载走 `applyDeny`（整批被拒 ⇒ 逐条退化——独立合法项不因邻居被牵连，
 * 盲审 P1③增量）；仍失败的条目按**该代** attempt 逐条投影到状态面（旧代失败
 * 不污染新代）。失效方向＝开放（restrict 抛错时保留工具可用，不冒称已停）。
 * @param {object} context - 组稿上下文（`{agent, scope, …}`）。
 * @returns {void}
 */
export function reconcileRestrict(context) {
  const agent = context?.agent;
  if (agent === undefined || agent === null || agent.ctx === undefined) return;
  let generationKey;
  try {
    generationKey = scopeParentOf(scopeOf(agent.ctx));
  } catch {
    generationKey = undefined;
  }
  const current = generationKey === undefined ? undefined : markerRegistry.get(generationKey);
  const held = restrictLedger.get(agent);
  if (held !== undefined && held.attempt === current?.attempt) return;
  // 换代（或旧代退役）：先撤旧限制句柄——挂 Agent 世代 effect 的句柄由宿主
  // 回收，这里只清 restrict 登记表并补挂新代 deny（同一 Agent 上旧 dispose 已随世代回收，
  // 双撤无害幂等）。
  if (held !== undefined) {
    try { held.dispose?.(); } catch { /* 幂等双撤 */ }
    restrictLedger.delete(agent);
    // 十轮P2⑤→十一轮P2：换代退役时按存活 Agent 的失败工具集合重算预设级失败。
    if (typeof held.presetId === 'string') {
      refreshRestrictFailureRepresentation(held.presetId, held.attempt);
    }
    try { notifyRestrictLedgerChanged(); } catch { /* 通知失败不阻断对账 */ }
  }
  if (current === undefined) return;
  if (!Array.isArray(current.denyTools) || current.denyTools.length === 0) return;
  if (restrictLedger.has(agent)) return;
  try {
    const restrict = agent.ctx.tools?.restrict?.bind(agent.ctx.tools);
    if (typeof restrict !== 'function') throw new Error('agent.ctx.tools.restrict unavailable');
    const outcome = applyDeny(current.denyTools, (deny) => restrict({ deny }));
    if (outcome.applied.length > 0) {
      const dispose = () => { for (const item of outcome.disposes) { try { item?.(); } catch { /* 幂等 */ } } };
      // 八轮新③：effect 清理按**本代**条件删除并通知——旧代 effect 在换代后触发
      // 时不得清掉该 Agent 在新代的登记；清理本身也是 restrict 登记表变化（须通知）。十一轮
      // P1（701d27e2 终审）：清理作为 disposer **返回**（真 Cordis effect 语义——
      // 注册时执行 execute、收集返回值；直接把清理当 execute 会注册即自撤）。
      agent.ctx.effect?.(() => () => {
        dispose();
        const held = restrictLedger.get(agent);
        if (held?.attempt === current.attempt) {
          restrictLedger.delete(agent);
          // 十一轮P2：预设级失败按存活 Agent 的失败工具集合重算。
          refreshRestrictFailureRepresentation(current.presetId, current.attempt);
          try { notifyRestrictLedgerChanged(); } catch { /* 通知失败不阻断清理 */ }
        }
      }, 'async-tools: token tool stop (reconciled)');
      restrictLedger.set(agent, {
        presetId: current.presetId, attempt: current.attempt, dispose, applied: [...outcome.applied],
        sessionId: typeof agent.id === 'string' ? agent.id : null,
        // 十轮复审 P2（sol 701d27e2）：部分失败带 partial＋failedTools——失败代表
        // 判定覆盖该形态（同代尚有部分失败 Agent ⇒ 预设级失败登记不清）。
        ...(outcome.failed.length > 0 ? { partial: true, failedTools: [...outcome.failed] } : {})
      });
      // 七轮④：对账写点是**生产路径**—— restrict 登记表变化必须发通知（装配侧就地重确认
      // 靠它驱动；漏发 ⇒ Agent 证据到达也不复核）。
      try { notifyRestrictLedgerChanged(); } catch { /* 通知失败不阻断对账 */ }
    }
    if (outcome.failed.length > 0 && typeof current.presetId === 'string') {
      recordRestrictFailure(current.presetId, current.attempt, outcome.failed,
        `reconcile restrict failed: ${outcome.error ?? 'unknown'}`);
      ctxLogger()?.warn?.(
        `[async-tools] token 停用对账 restrict 部分未挂（工具照常可见）：${String(outcome.error ?? '')}`);
      if (outcome.applied.length === 0) {
        failedLedgerWithCleanup(agent, current.presetId, current.attempt, outcome.failed);
      }
    } else if (outcome.applied.length === 0) {
      throw new Error(outcome.error ?? 'restrict applied nothing');
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (typeof current.presetId === 'string') {
      recordRestrictFailure(current.presetId, current.attempt, current.denyTools,
        `reconcile restrict failed: ${message}`);
    }
    failedLedgerWithCleanup(agent, current.presetId, current.attempt, current.denyTools);
    ctxLogger()?.warn?.(
      `[async-tools] token 停用对账 restrict 未挂（工具照常可见）：${message}`);
  }
}

/** reconcileRestrict 的日志出口（applyHostHalf 装配时注入宿主行 logger）。 */
let reconcileLogger;
const ctxLogger = () => reconcileLogger;

/**
 * Token 停用状态 RPC（需求 §3.6.2 反馈通道，设计 :988/:1011；四轮返修后按
 * 分阶段应用重做）：命名空间 `async-tools-token-stop`，方法 `state()` →
 * `{presets: {id: {application, candidate?, items, generations, restrictFailed?,
 * inventoryAvailable, healthy} | {foreign:true}}, hostVersion?}` 与
 * `trial(credential)` → `{ok:true, accepted, trusted, reason}`（试装凭证交入口：
 * 运行时只核签、核身份，不试装、不采信自报来源）。
 *
 * - **items 的逐条运行证据取组合清单**（盲审 P1②/P1④；四轮返修改正「注册
 *   镜像冒充运行证据」）：行级条目「已停」＝清单里该行确实关且本功能声明过该
 *   停用；restrict 条目「已停」＝deny 已对该代至少一个 Agent 实际挂上，只在代
 *   内登记的 deny 报 `scheduled`（不当实际停用）；清单缺席 ⇒ `unknown`。
 *   `affects`／`retained` 按基线行核对实际供应后随条目下发。
 * - **健康核对**：`resolve(id)` 报 broken 或名册无此 ID ⇒ `healthy:false`，逐条
 *   按 unknown 呈现（坏代的清单只是声明，不是运行证据）；读不到 ⇒ `healthy:null`。
 * - **generations**：驻留旧代以 **Agent 代身份**佐证（restrictLedger 活条目，
 *   需求 :1017）——任意存活标记/租约不算。
 * - **restrictFailed**：按当前代 attempt 过滤（旧代失败不污染新代）。
 * - **foreign**：名册里有、但不在本包基线登记的预设——目录表不适用于它，
 *   客户端据此与「读取失败」区分呈现。
 * - **有界读**：文档/清单/名册/健康读取各设 3s 上限，超时按缺席处理
 *   （unknown/inventoryAvailable:false/healthy:null），RPC 不无限阻塞。
 * - **trial 可信来源**：进程内直调（无 `ctx.invocation`＝宿主自有代码）视为可信；
 *   经 Remote 的提交须携带运行时密钥的 HMAC 签名（`DSH_ASYNC_TOOLS_TRIAL_KEY`，
 *   密钥不出 RPC），否则只记为不可信凭证——状态面不显示「已试装」。
 * 只读投影：确认只能由装配侧读取更新，本服务不写。
 */
const requireFromHere = createRequire(import.meta.url);

/** 宿主版本缺省读数：解析宿主 `@deepseek-ai/dsh` 清单；不可解析＝undefined。 */
function defaultReadHostVersion() {
  try {
    const manifest = requireFromHere('@deepseek-ai/dsh/package.json');
    return typeof manifest?.version === 'string' ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

export class TokenStopStateService extends TypertRemoteService {
  /**
   * @param {object} ctx - 宿主行 Context（服务随 ctx 处置）。
   * @param {object} [parts] - `{readSnapshot, readHostVersion}` 供值方（测试注入
   *   用；缺省用 lib/settings 与宿主清单解析）。
   */
  constructor(ctx, parts = {}) {
    super(ctx, 'asyncToolsTokenStop', { namespace: 'async-tools-token-stop' });
    this.readSnapshot = typeof parts.readSnapshot === 'function' ? parts.readSnapshot : readSnapshot;
    // 宿主版本读数（需求 :1288「缺口须标明版本」）：从本包模块位置解析宿主
    // `@deepseek-ai/dsh` 的清单；解析不到（独立测试树等）＝undefined，客户端
    // 缺口明细随之省略版本段——不冒称。
    this.readHostVersion = typeof parts.readHostVersion === 'function'
      ? parts.readHostVersion : defaultReadHostVersion;
    // 远端标记（GoalStateService 同款成例）：无资源 reader，state 是全局读。
    Remote(function () {}, {
      name: 'state',
      private: false,
      static: false,
      addInitializer: (fn) => fn.call(this)
    });
    // 试装凭证交入口（设计 :988 分阶段②）：验收侧受控试装工具调用；入账后点
    // 发设置通知驱动装配侧重求值（修订不递增——摘要未变，只重核凭证）。
    Remote(function () {}, {
      name: 'trial',
      private: false,
      static: false,
      addInitializer: (fn) => fn.call(this)
    });
  }

  /**
   * 记入独立试装凭证（`async-tools-token-stop/trial`）。运行时只核签、核身份：
   * 身份八字段须与 `state()` 暴露的 `candidate` 逐项一致才会被采信；来源可信
   * ＝进程内直调（宿主自有代码）或经 Remote 的提交携带运行时密钥的 HMAC
   * 签名。不可信、已失效（不是关于当前候选）或更旧的输入不覆盖已采信凭证。
   * 入账（被接受）即点发重求值。
   * @param {object} credential - `{presetId, hostVersion, savedRevision, digest,
   *   declarationDigest, baseConfigDigest, artifactDigest, previousConfirmedRevision,
   *   verdict: {targetsOk, nonTargetsOk, rollbackOk}, at, source?, signature?}`。
   * @returns {Promise<{ok: true, accepted: boolean, trusted: boolean, reason: string}>}
   *   网关回执经 `{ok:true,value}` 包装。
   */
  async trial(credential) {
    if (credential === null || typeof credential !== 'object'
      || typeof credential.presetId !== 'string' || credential.presetId === '') {
      throw new Error('trial credential requires presetId');
    }
    // Remote 调用的接收 ctx 携带 invocation（typert-protocol）；进程内直调没有。
    const inProcess = this.ctx?.invocation === undefined;
    const trusted = inProcess || verifyTrialSignature(credential);
    const receipt = recordTrialCredential(credential.presetId, credential, { trusted });
    if (receipt.accepted) {
      try { notifySettingsChanged(); } catch { /* 总线异常不阻断入账（下次保存仍会重求值） */ }
    }
    return { ok: true, accepted: receipt.accepted, trusted, reason: receipt.reason };
  }

  /** 全部预设的停用目录与应用状态（网关回执经 `{ok:true,value}` 包装）。 */
  async state() {
    const presets = this.ctx?.get?.('agentPresets');
    // 有界且吞错（缺席/超时/抛错同按缺席处理——RPC 不无限阻塞、不外抛）。
    const safe = (work) => Promise.race([
      Promise.resolve().then(work).catch(() => 'unavailable'),
      new Promise((resolve) => { setTimeout(() => resolve('timeout'), 3000); })
    ]);
    let inventory = null;
    let roster = undefined;
    const health = new Map();
    // 查看者会话身份（七轮③＋六轮④复核定论）：rc.5 `RemoteInvocation` 只有
    // `peer.id`（连接期 **Peer 身份**，dsh-typert-protocol types :353-381）与
    // `principal`——**没有会话身份字段**；peer.id 与 restrict 登记表里的 sessionId（agent.id）
    // 不同源，不做异源标识的字符串比较（碰撞即冒认）。无可信会话身份 ⇒
    // 「此会话仍按原配置」注记保守省略（失效安全；缺口登记 design §9.5.1——
    // 待宿主在 GatewayInvocation 暴露会话身份后接线）。
    let hostVersion;
    try {
      hostVersion = await Promise.resolve(this.readHostVersion()).catch(() => undefined);
    } catch {
      hostVersion = undefined;
    }
    // 十一轮P1(c)→十二轮P1②（701d27e2 复审）：**最终回执同一切片**——实际文档、
    // restrict 登记表、应用状态、预设级失败登记全部在**最后一个 await（版本读取）之后**
    // 读取；此前文档在版本 await 之前读，版本窗口内换代（在册 e8:1→e8:2、已发
    // [switch-in-flight]）时 RPC 仍按早读的 e8:1 配旧确认回 confirmed。现在：
    // 文档重读在版本之后（换代已可见），应用状态最后读；早于任一 await 换代 ⇒
    // 三者不同代 ⇒ 检查不放行（应用头部与目录**共同降级**，见下方 wholeGroup 检查
    // 与 applicationProjection——以最后一次同步切片为准，不以早读 attempt 为准）。
    //
    // 十三轮P1（701d27e2 复审 3598e16）：**清单/名册/健康同样绑定最终切片**＋
    // 文档「读—复核」双遍。十二轮只把文档移到版本之后，清单（composition-
    // Inventory）与健康（resolve＋名册）仍在版本 await **之前**取——版本窗口内
    // 换代（A 整组关父插件 → B 恢复父、仅 deny schedule_view）时，目录用旧代
    // 清单给新代条目判 parent-disabled（应 scheduled）；且逐预设文档读的 await
    // 也会让先读预设的文档相对后读预设时变旧。修：全部宿主读数移到版本之后；
    // 文档读两遍（pass1 → 清单/名册/健康 → 复核遍）：复核遍与 pass1 不同（读
    // 期间换代）⇒ 该预设文档按读不到处理、健康降 null（目录行级 unknown）、
    // 清单整体弃用（受影响条目 unknown——不沿用旧代清单/健康）。
    const docs2 = new Map();
    if (presets !== undefined && presets !== null) {
      // 十四轮P1（701d27e2 复审 7040173）：宿主读窗口的**注册变更戳快照**——
      // 窗口内任何 recordRegistered（换代注册/恢复）都会递增；最终同步段比对
      // 前后快照即可判定「文档/清单证据链是否可能与实时在册代错位」。复核遍
      // 检不出「第一预设两遍都读到旧代、换代落在第二预设 await 内」的形态
      //（跨预设读旧）——变更戳不依赖读数内容，按写入时序定论。
      const stampsBefore = readRegistryStamps();
      for (const presetId of ownedPresetIds()) {
        // eslint-disable-next-line no-await-in-loop -- 顺序有界读，各 3s 上限
        const doc = await safe(() => presets.readDocument?.(presetId));
        if (doc !== 'timeout' && doc !== 'unavailable') docs2.set(presetId, doc);
      }
      const inventoryRows = await safe(() => presets.compositionInventory?.());
      if (Array.isArray(inventoryRows)) inventory = inventoryRows;
      roster = await safe(() => presets.list?.());
      for (const presetId of ownedPresetIds()) {
        // 代健康（设计 :1012「宿主健康」）：坏代的清单只是声明，不作运行证据。
        // 名册（list）在场的 ID 上 resolve 报 not-found 是读数矛盾（不是「名册
        // 无此 ID」）——按读不到（null）处理，不武断判坏。
        // eslint-disable-next-line no-await-in-loop -- 顺序有界读，各 3s 上限
        const resolved = await safe(() => Promise.resolve(presets.resolve?.(presetId)).then(
          (value) => (value !== null && typeof value === 'object' && value.id === presetId
            ? (value.broken !== undefined ? 'broken' : 'ok') : 'unavailable'),
          (error) => (error?.code === 'agent-preset/not-found' ? 'not-found' : 'unavailable')));
        const rosterHas = Array.isArray(roster) && roster.some((row) => row?.id === presetId);
        health.set(presetId, resolved === 'ok' ? true
          : (resolved === 'broken' || (resolved === 'not-found' && Array.isArray(roster) && !rosterHas)
            ? false : null));
      }
      // 复核遍：其后每个 await 都可能让先前读数变旧——文档重读一遍与 pass1 比
      // 对，不同 ⇒ 换代已落在读窗口内 ⇒ 该预设降级（文档不可得＋健康 unknown），
      // 清单整体弃用（inventory=null ⇒ 行级 unknown）。**十四轮P1②：复核读到
      // timeout 也按证据缺失处理**（不保留先读——超时不是「确认没变」，先读值
      // 无法与实时在册代核对一致 ⇒ 停用结论没有完整证据链）；复核读到有效文档而
      // pass1 没读到 ⇒ 采纳复核值。
      let inventoryStale = false;
      for (const presetId of ownedPresetIds()) {
        // eslint-disable-next-line no-await-in-loop -- 顺序有界读，各 3s 上限
        const again = await safe(() => presets.readDocument?.(presetId));
        if (again === 'timeout') {
          // 证据缺失：先读值不被复核确认 ⇒ 弃用（不冒称）。
          if (docs2.has(presetId)) {
            docs2.delete(presetId);
            health.set(presetId, null);
            inventoryStale = true;
          }
          continue;
        }
        if (again === 'unavailable') {
          if (docs2.has(presetId)) {
            docs2.delete(presetId);
            health.set(presetId, null);
            inventoryStale = true;
          }
          continue;
        }
        if (!docs2.has(presetId)) { docs2.set(presetId, again); continue; }
        if (JSON.stringify(docs2.get(presetId)) !== JSON.stringify(again)) {
          docs2.delete(presetId);
          health.set(presetId, null);
          inventoryStale = true;
        }
      }
      // 十四轮P1①：**最终同步段变更戳核对**——读窗口内（含跨第二预设 await）
      // 发生过注册 ⇒ 该预设的文档/清单证据链不可信（文档可能是换代前旧代——
      // 复核遍两遍同读旧代检不出）⇒ 该预设降级＋清单整体弃用。清单本身无代
      // 身份可绑定 ⇒ 任一预设戳变即弃用整份清单（既有 inventory=null 降级路径）。
      const stampsAfter = readRegistryStamps();
      // 十六轮P1（701d27e2 复审 85ccacd）：**撤销中**标识——drain 发起（先于本
      // RPC，变更戳窗口检不出）至成功删除/新代确证全程在场。宿主已同步删定义、
      // release Promise 未返回期间，在册镜像残旧、文档 not-found——不得回退旧
      // ledger.attempt 出整组确认；该预设文档/清单按证据缺失（unknown）。
      const withdrawingSet = readWithdrawing();
      for (const presetId of ownedPresetIds()) {
        if (withdrawingSet.has(presetId)) {
          docs2.delete(presetId);
          health.set(presetId, null);
          inventoryStale = true;
        }
        if (stampsBefore.get(presetId) !== stampsAfter.get(presetId)) {
          docs2.delete(presetId);
          health.set(presetId, null);
          inventoryStale = true;
        }
      }
      if (inventoryStale) inventory = null;
    }
    const applications = readApplications();
    const restrictFailures = readRestrictFailures();
    // 十六轮P1：撤销中集合在最终同步段重读（覆盖宿主读全不可得的路径）。
    const withdrawingFinal = readWithdrawing();
    const out = {};
    for (const presetId of ownedPresetIds()) {
      const baseline = readBaseline(presetId);
      const ledger = readRegistered(presetId);
      const doc = docs2.get(presetId);
      // 实际注册文档优先（盲审 P1②增量：装载登记只是意图，文档才是挂载面）。
      // 真实契约（rc.5 :629-:646）：`{agentPreset: id, content: YAML}`——身份与
      // deny 名单按 `content` 解析的标记行定论；行清单无法从 dump 通用回读
      // （!!js 标签），装载登记行只作「本功能声明过停用」的旁证。
      const parsed = parsePresetContent(typeof doc?.content === 'string' ? doc.content : undefined);
      const registeredRows = ledger?.rows;
      const denyTools = parsed.marker?.config?.denyTools ?? ledger?.denyTools ?? [];
      const currentAttempt = parsed.marker?.config?.attempt ?? ledger?.attempt;
      const healthy = health.get(presetId) ?? null;
      // 六轮④：代健康未核（null）不放进清单证据——行级结论只在健康确证
      // （true）时给出，否则按清单不可得降级 unknown（不冒称）。
      const inventoryRows = inventory === null || healthy !== true ? null
        : inventory.flatMap((entry) => (entry?.id === presetId && Array.isArray(entry.rows) ? entry.rows : []));
      // 当前代已对 Agent 实际挂上的 deny（登记 ≠ 已停）。五轮返修⑦＋六轮③：
      // 逐 Agent 下发运行证据（会话身份＋applied）；预设级「已停」**不取并集**
      // ——一个工具只有在**该代全部已绑定 Agent** 都实际挂上时才算 applied
      // （缺任一 Agent ⇒ 该工具留在「已登记待应用」，按部分/未知呈现，不冒充
      // 预设全局事实；Native/PTC 派发面宿主未在 Agent 对象上暴露，字段缺席＝
      // 不可证，不编造）。
      const appliedEvidence = [];
      const boundAppliedLists = [];
      let restrictFailedSessions = 0;
      for (const record of restrictLedger.values()) {
        if (record?.presetId !== presetId || record.attempt !== currentAttempt) continue;
        if (record.failed === true || !Array.isArray(record.applied)) {
          // 七轮②：绑定 Agent 的失败记录计入**分母**——任一绑定 Agent 失败 ⇒
          // 预设级不得 stopped（行留部分/未知，失败会话计数随证据下发）。
          restrictFailedSessions += 1;
          continue;
        }
        // 绑定但未挂任何工具的记录也计入「已绑定 Agent」（六轮③：缺任一 Agent
        // 的 applied 即不冒充预设级 stopped）。
        boundAppliedLists.push([...record.applied]);
        if (record.applied.length > 0) {
          appliedEvidence.push({ sessionId: record.sessionId ?? null, applied: [...record.applied] });
        }
      }
      const appliedDenyTools = boundAppliedLists.length === 0 ? []
        : boundAppliedLists[0].filter((tool) => typeof tool === 'string'
          && boundAppliedLists.every((list) => list.includes(tool)));
      // 十二轮P2③：失败登记按「预设×代」分桶——host 按当前在册代选桶：精确
      // 匹配优先；null 桶（旧形态无代身份）匹配任何代；当前代不可得时保守取
      // 首桶（与旧口径一致）。旧代桶不因迟到写入覆盖当前代的选择。
      const failureBuckets = restrictFailures[presetId];
      const failure = Array.isArray(failureBuckets)
        ? (failureBuckets.find((r) => currentAttempt !== undefined && r.attempt === currentAttempt)
          ?? failureBuckets.find((r) => r.attempt === null)
          ?? (currentAttempt === undefined ? failureBuckets[0] : undefined))
        : undefined;
      const failureCurrent = failure !== undefined;
      // 九轮补充①（6ff825a6 八轮终审）：目录级 stopped 只在整组 confirmed 时
      // 产出——deny 行仅有会话证据时 scheduled＋reason 保留。九轮补充②： restrict 登记表
      // 只含走过 created/对账的 Agent；宿主未用按代的绑定全集枚举 API
      // （recompose/select 不重发 created）时，会话级证据范围保持 unknown——
      // deny 行不冒整组（stopped 的放行条件＝整组 confirmed，见上）。十轮P1②（双审九
      // 轮终审）：整组确认**绑定代**——确认记录与当前在册代不一致（或
      // appliedRevision ≠ savedRevision）时不得给新代目录放行 stopped；装配侧
      // 在切换开始（排空旧代之前）也会先把应用状态降为 unconfirmed（双保险：
      // RPC 侧不依赖装配侧写时序）。十一轮P1（701d27e2 终审）：比对字段是
      // **在册代标记身份** `generationAttempt`（装配侧随整组确认写入——快径/
      // 就地确认/恢复各路径的求值序号 attempt 与在册代标记不必然相等）；任一
      // 身份缺席 ⇒ 不按整组确认（未知不放行）。
      const application = applications[presetId];
      // 十五轮P1②（701d27e2 复审 327ec30）：**在册登记缺席 ⇒ 不按整组确认**——
      // 撤销（clearRegistered 已删镜像、宿主定义已移除）后即使文档残留旧代
      // attempt，也不得以已删除/撤销中的代作为整组确认依据（应用投影降级
      // unconfirmed、目录不冒 stopped）。在册代**在场**即满足（不比对
      // ledger.attempt——「文档优先于装载登记」口径不变）。
      const wholeGroupConfirmed = ledger !== undefined
        && !withdrawingFinal.has(presetId) // 十六轮P1：撤销中不以残旧镜像出整组确认
        && healthy === true // 十六轮P1②：健康失败（明确 not-found/broken）不以 ledger 放行
        && application?.status === 'confirmed'
        && application.appliedRevision !== undefined
        && application.savedRevision !== undefined
        && application.appliedRevision === application.savedRevision
        && currentAttempt !== undefined
        && application.generationAttempt !== undefined
        && application.generationAttempt === currentAttempt;
      // 十一轮P1(b)：RPC 的 application 投影与目录走**同一**整组确认证据——代
      // 不校验通过时不输出 confirmed/appliedRevision（改投影 unconfirmed＋
      // stale-generation 说明）；否则头部冒称已应用、目录却降级（T8 负腿实证）。
      const applicationProjection = application === undefined
        ? { status: 'unconfirmed', savedRevision: 0 }
        : (wholeGroupConfirmed || application.status !== 'confirmed')
          ? application
          : { ...application, status: 'unconfirmed', appliedRevision: undefined,
            generationAttempt: undefined,
            diagnostic: 'confirmed record does not match the registered generation [stale-generation]' };
      const candidate = readCandidate(presetId);
      // 驻留证据按实际文档标记行的 attempt 定当前代（覆盖装载登记）。
      // residentOldForViewer：无可信查看者会话身份 ⇒ 不置（见上）。
      const generations = residentGenerationEvidence(presetId, currentAttempt);
      out[presetId] = {
        application: applicationProjection,
        // 候选身份（分阶段①输出）：验收侧试装工具按此身份签署凭证。
        ...(candidate !== undefined ? { candidate } : {}),
        items: synthesizeCatalog({
          baselineRows: baseline?.rows,
          inventoryRows,
          registeredRows,
          registeredDenyTools: denyTools,
          appliedDenyTools,
          restrictFailedSessions,
          wholeGroupConfirmed
        }).items,
        ...(appliedEvidence.length > 0 ? { appliedEvidence } : {}),
        ...(restrictFailedSessions > 0 ? { restrictFailedSessions } : {}),
        generations,
        ...(failureCurrent ? { restrictFailed: failure } : {}),
        inventoryAvailable: inventory !== null,
        healthy
      };
    }
    // 外预设（名册在场、不在本包基线登记）：目录表不适用——与读取失败区分。
    if (Array.isArray(roster)) {
      for (const row of roster) {
        const presetId = row?.id;
        if (typeof presetId !== 'string' || presetId === '' || presetId in out) continue;
        out[presetId] = { foreign: true, inventoryAvailable: false, healthy: null, items: [] };
      }
    }
    return {
      presets: out,
      ...(typeof hostVersion === 'string' && hostVersion !== '' ? { hostVersion } : {})
    };
  }
}


/**
 * 宿主半边接入：播报快照 + 接 volatile 监听 + 纪律段注入（c 防线 context 与
 * 预设执行纪律 section）。
 *
 * 快照链**无服务依赖**（`'loader/volatile-update'` 是 loader 派发给**本 fiber** 的
 * 事件，`cordis-plugin-loader/lib/index.js:393-425`，监听挂在宿主行自己的 ctx 上）；
 * 纪律段则 `ctx.inject(['systemPrompt'], …)`（静态 inject 列不动，见文件头）。
 *
 * @param {object} ctx - 宿主行上下文。
 * @param {object} liveConfig - apply 的第二参（= `fiber.effectiveConfig`）：本代
 *   激活对象——经 `internal/config` 解析校验的生效配置，volatile 字段是**活 Ref**
 *   （`Schema.resolve` 包的 `createVolatile` 产物），loader 的就地提交通过
 *   `updateVolatile` **原地**改写它们（`_commitVolatile`，
 *   `cordis-plugin-loader/lib/index.js:526-548`）。注意 `fiber.config` 只是保留
 *   的原始输入（未求值未校验），不是激活收到的对象。cordis **没有 `ctx.config`**
 *   这个访问途径（`ctx.config` 抛 `cannot get property "config" without inject`，
 *   活配置唯一入口就是 apply 的第二参）——快照链必须持有这个对象。
 */
export function applyHostHalf(ctx, liveConfig) {
  const wiring = attachSnapshotSource(ctx, liveConfig);
  ctx.effect(() => wiring.dispose, '[async-tools] host snapshot source');

  // 静默失败 c 防线：`systemPrompt` 子 scope 的运行时 context 注册。`name` 命名空间化照
  // `sandbox:policy` 成例；`order` 直接传字面量 130——`getContextOrder` 只解析三个
  // 内置名（110/115/120），未知名返回 undefined 而 `context()` 要求有限数，
  // 130 排在 SUBAGENT_DELEGATION 之后、与策略簇相邻。
  //
  // 注册层与依赖范围（按宿主真实机制）：宿主组稿收集链是 `SystemPrompt.assemble(
  // {agent, scope})` → `layers.merge(scope)`（`dsh-system-prompt/lib/index.js` 的
  // assemble：global 层无条件收集 ＋ `chainLayers(scope)` 沿 agent 的 scope 父链）。
  // 全局可见 context 的宿主成例（`dsh-working-directory/lib/index.js:41` 的
  // `working-directory:current`）就是**装载于全局层的插件行**在自己的 ctx 上注册——
  // 宿主行（bundle patch 层、无 kScope）经 cordis caller 机制（服务方法内 `this.ctx`
  // 解析为访问者 ctx，`scopeOf` 沿原型链查标签）落 **global 层**，主会话组稿可见。
  // 依赖范围只锁 `systemPrompt`（组稿必需服务，等价于成例的行级注入），**不把
  // sessions/agentPresets 拉进等待**：两者经 `ctx.get()` 在 text 内现读
  // （`ctx.get` 无 inject 要求、服务缺席返回 undefined），缺席 ⇒ 空串 ⇒ 段不出现
  // （失效安全方向 = 关；相比同时注入三条服务，少两个永不满足的失败条件）。
  //
  // 注入线（组稿产物去向）：assemble 的产物是**双线**——sections 经 `renderPrompt`
  // 进 system prompt（system/message 事件的采样位置）；contexts（含本纪律段）经
  // `renderContextSections`+`joinContextSections` 产出「Current runtime context.」
  // 快照、由 `dsh-agent-loop` 的 preStep 作为**消息**追加进 step 消息流
  // （`messages: [...claimed, context]`），不进 system prompt 文本——验证装置必须
  // 采样 runtime-context 消息线，只看 system 消息对本段天然失明。
  ctx.inject(['systemPrompt'], (scope) => {
    scope.systemPrompt.context({
      name: 'async-tools:discipline',
      order: 130,
      // text 是函数，每次组稿现求：读**当前快照**的开关、语言档与预设绑定
      // 名单，并按组稿目标会话的实际预设过滤——开关翻转/语言切换/名单增删/
      // 预设变化都不需要重注册，下一次组稿即换。快照缺席、开关关、sessions/
      // agentPresets 缺席或读取抛错、会话预设不在绑定名单、无 agent 的
      // 组稿一律 ''（失效安全方向 = 关），空串段由 `dsh-system-prompt` 的
      // 渲染层过滤。
      text: (assembly) => {
        try {
          const snap = readSnapshot();
          if (snap?.silentFailureGuard !== true) return '';
          const agent = assembly?.agent;
          if (agent === undefined || agent === null) return '';
          // 与提问接管判定②、`lib/jobs.js` 的 guardPresetFor 同一条同步读取路径
          // （`sessions.get(主体 id)` → `agentPresets.presetForSession(session)`
          // 域读，设计 1.3）。
          const session = ctx.get('sessions')?.get?.(agent.id);
          if (session === undefined || session === null) return '';
          const preset = ctx.get('agentPresets')?.presetForSession?.(session);
          return isPresetBound(snap, preset) ? t(snap.agentLang, 'discipline.block') : '';
        } catch {
          return '';
        }
      }
    });
    // 预设执行纪律 section（需求 §5.3/§9.1 ASK-01＋9.4 绑定名单，设计 §3.5）：
    // 与 c 防线同一个 systemPrompt 子 scope 里的第二件事，但走 **section**——落
    // 系统提示正文（persona 前缀段之后），不进「Current runtime context.」快照
    // 消息。本包两份预设的 persona prefix 与宿主基线身份句逐字一致，本包执行
    // 纪律（异步等待／委托规则／提问角色纪律）全部由本段运行时注入。语言档现读
    // 快照 `agentLang`（en／zh 两档语义与约束相同）；变体按组稿目标会话的实际
    // 预设选择（需求 9.4.1）：会话预设 ∈ 绑定名单才注入——两内置预设用专用变体
    // （词典键 `discipline.preset.<预设 id>`，差异句保留在各自文案里），其余
    // 绑定的自建预设用通用变体 `discipline.preset.generic`（只写行为规则与
    // 条件形首句，不写组合事实与部署级总起断言）；变体可用集合以 text.js 导出
    // 的 `DISCIPLINE_PRESET_VARIANTS` 判定——`t()` 缺键即抛，必须显式选择，
    // 不能靠缺键回退。段名命名空间化照 `sandbox:policy` 成例；`order` 传字面量
    // 500——宿主段序表 persona 前缀档（0）之后的紧邻档值，与 `plan:policy` 同档
    // 共存，同档由宿主 `comparePromptSections` 以段名为次级键稳定排序。
    // 本段是常驻执行纪律，**不受 `silentFailureGuard` 开关控制**（该开关只管
    // 上面的 c 防线段）；名单外预设、无 agent、快照缺席、服务缺席或读取失败
    // 一律空串（渲染层过滤，段不出现）。
    scope.systemPrompt.section({
      name: 'async-tools:agent-discipline',
      order: 500,
      // text 是函数，每次组稿现求——开关、语言、名单、预设变化都不需要重注册。
      text: (assembly) => {
        try {
          const snap = readSnapshot();
          const agent = assembly?.agent;
          if (snap === undefined || agent === undefined || agent === null) return '';
          // 与 c 防线、提问接管判定②同一条同步读取路径。
          const session = ctx.get('sessions')?.get?.(agent.id);
          if (session === undefined || session === null) return '';
          const preset = ctx.get('agentPresets')?.presetForSession?.(session);
          if (!isPresetBound(snap, preset)) return '';
          const variantKey = DISCIPLINE_PRESET_VARIANTS.has(preset)
            ? `discipline.preset.${preset}`
            : 'discipline.preset.generic';
          return t(snap.agentLang, variantKey);
        } catch {
          return '';
        }
      }
    });

    // Token 优化可选纪律段（需求 §3.6.1/§5.7.13，设计 §3.8.1）：独立组稿贡献
    // `async-tools:token-guidance`。与上面两个注册不同，它走
    // **`system-prompt/assemble` waterfall**（prepend＝最外层）：`await next()` 的
    // 回值是其余监听器与注册段求值后的最终呈现——PTC 证据（`tools:ptc-only` 与
    // `tools:sdk` 两段均真实非空）只能在那之后确认，注册段 text 函数看不到
    // 别段的求值结果。
    //
    // 只处理 `scope === agent` 且宿主传入**真实在场、允许为空**的 `toolSet`、
    // `modelSelection` 与当步 `signal` 的组稿——真实形态来自 `dsh-agent-loop`
    // preStep 的 `assemble({...assembleContextFor(agent, signal), modelSelection,
    // toolSet})`；本包路由查询的手动 assemble（`lib/list-models.js` 只传
    // `{agent, scope}`，没有该组合的当步准入集）不注入、不登记状态、不触发
    // 诊断。适用性按 `tools.definitions(scope, toolSet)` 取当步实际准入（不是
    // 全部注册名）；真实空准入集仍可出通用句。委派句（第 15 行）走双通道判据
    // （TOKEN-DELEGATION-022，设计 §3）：本包工具（async_agent／async_workflow）
    // 按登记簿对象同一性核对（`lib/tool-rows.js`），原生委派工具
    // （subagent／subagent_fork／workflow）按「当步准入名＋代内模块证据」交叉
    // 核对——只有名字不发（见下方 delegationEntry 计算处）。
    //
    // 每次组稿现读快照：总开关关／预设未配置／无适用短句 → 整段省略（不加
    // 空段）；旧会话（含旧预设版本驻留）后续组稿用当前快照的纪律选择与
    // `agentLang`。只在非空时向返回的呈现追加一个段，按下表顺序拼接原文、每
    // 句单独一行，不加面向设置页的说明或额外模型指令；落位＝`agent-discipline`
    // 段之后（同 500 档，段名次级键在后；presentation 数组不携带 order，
    // 注册层的规范排序已在 waterfall 前完成）。
    //
    // 生效证据边界（设计 §3.8.1）：本层 waterfall 返回的中间段**不**
    // 判成功——注入是否成立只以「同作用域／步骤／配置修订的最终请求」确认；
    // 当前不做 complete 覆盖检测与只读状态记录（`token.state.guidanceCurrent`
    // 等状态键在词典在场、UI 不驱动），取证留待接线复核。异常一律按失效安全
    // 方向＝不注入、返回原呈现。
    // 读 Agent 实际加入代的组合行（通道 2 的证据源）：inspectCompositions 按
    // Agent 上下文回「实际加入的那一代」的活跃模块行；服务缺席、无 Agent 上下文
    // 或读取抛错一律回 null（判据按不成立处理，失效安全＝不发，不冒充证据）。
    const readJoinedComposition = (context) => {
      try {
        const presets = ctx.get('agentPresets');
        if (typeof presets?.inspectCompositions !== 'function') return null;
        const agentContext = context?.agent?.ctx;
        if (agentContext === undefined || agentContext === null) return null;
        return presets.inspectCompositions(agentContext) ?? [];
      } catch {
        return null;
      }
    };
    scope.on('system-prompt/assemble', async (presentation, context, next) => {
      // 单工具停用的换代对账（需求 §3.6.2，设计 :1007；TOKEN-STOP-01）：
      // restrict 句柄挂 Agent 作用域，但空白会话被 recompose/select 换代时
      // 宿主不重发 agent/created——首挂（代内标记行，lib/token-marker.js）
      // 不会再来。这里在每次组稿时顺带比对「Agent 当前所在代的标记」与
      // 「已挂 restrict 的尝试身份」：不一致＝换代残留，先 dispose 旧限制，
      // 再按新代标记决定重挂（同 lib/index.js installJobOutputHide 的调用
      // 形态）。稳态（一致）零开销直过；对账与下方纪律检查**相互独立**（工具
      // 停用独立于纪律选择）。
      //
      // 时点（盲审 P1③）：对账必须在 `await next()` **之前**完成——内层
      // waterfall 与 tools:sdk 段在本步渲染内求值，tools.restrict 只能减不能
      // 增，晚挂只影响后续步骤。此处（组稿瀑布最外层 prepend）是宿主公开面
      // 上最早的可挂点；对「重组代首步准入已定型」的残余窗口按设计登记缺口
      // （§7.4.9），不冒称无缝。任何异常吞掉（失效安全＝维持现状，不冒充已
      // 对账；失败逐条投影进状态面后仍放行组稿——fail-open）。
      try {
        reconcileRestrict(context);
      } catch { /* 对账失败不阻断组稿 */ }
      const inner = await next();
      try {
        if (context.agent === undefined || context.agent === null) return inner;
        if (context.scope !== context.agent) return inner;
        if (context.toolSet === undefined || context.modelSelection === undefined
          || context.signal === undefined) {
          return inner;
        }
        const snap = readSnapshot();
        if (snap?.tokenOptimization !== true) return inner;
        const session = ctx.get('sessions')?.get?.(context.agent.id);
        if (session === undefined || session === null) return inner;
        const preset = ctx.get('agentPresets')?.presetForSession?.(session);
        if (typeof preset !== 'string' || preset.length === 0) return inner;
        const choice = snap.tokenPresetChoices?.[preset];
        const guidance = Array.isArray(choice?.guidance) ? choice.guidance : [];
        if (guidance.length === 0) return inner;
        const definitions = typeof ctx.tools?.definitions === 'function'
          ? ctx.tools.definitions(context.scope, context.toolSet) : [];
        const admitted = new Set(definitions.map((def) => def?.name));
        // 委派句双通道判据（需求 §3.6.1，设计 §3；TOKEN-DELEGATION-022）：
        // 通道 1＝本包工具按登记簿对象同一性核对（`lib/tool-rows.js`）；
        // 通道 2＝原生命中（subagent／subagent_fork／workflow）＋代内模块证据
        // （`inspectCompositions` 读回 Agent 实际加入代的活跃行）。只看名字不发
        // （按名遮蔽残留）、只看模块不发（当步未准入）；读取失败按不成立处理
        // （失效安全＝不发）。通道 2 的残余（近层同名遮蔽仍发句）见设计 §7 第 4 条。
        const delegationEntry = definitions.some((def) =>
          (def?.name === 'async_agent' || def?.name === 'async_workflow')
          && rowConfigOf(def) !== undefined)
          || nativeDelegationEntry(admitted, readJoinedComposition(context));
        const sectionNonEmpty = (name) => {
          const found = inner.sections.find((entry) => entry?.name === name);
          return typeof found?.text === 'string' && found.text.length > 0;
        };
        const ptcConfirmed = sectionNonEmpty('tools:ptc-only') && sectionNonEmpty('tools:sdk');
        const ids = selectTokenGuidance(guidance, {
          hasTool: (name) => admitted.has(name),
          ptcConfirmed,
          delegationEntry
        });
        if (ids.length === 0) return inner;
        const text = renderTokenGuidance(snap.agentLang, ids);
        if (text === '') return inner;
        const sections = [...inner.sections];
        const disciplineAt = sections.findIndex((entry) => entry?.name === 'async-tools:agent-discipline');
        let insertAt;
        if (disciplineAt !== -1) {
          insertAt = disciplineAt + 1;
        } else {
          const laterAt = sections.findIndex((entry) =>
            entry?.name === 'tools:ptc-only' || entry?.name === 'tools:sdk');
          insertAt = laterAt === -1 ? sections.length : laterAt;
        }
        sections.splice(insertAt, 0, { name: 'async-tools:token-guidance', text });
        return { ...inner, sections };
      } catch {
        return inner;
      }
    }, { prepend: true });
  });

  // 提问接管（需求 §4.1/设计 §4.1）：宿主半边在 `user-questions/request` waterfall 上 prepend
  // 抢先应答者。判定与服务都活读快照；总开关默认关 → 判定①恒不满足 → 行为与原生
  // 逐字一致（零行为变化承诺）。
  //
  // 为什么是运行时 inject 而非静态表：三服务（sessions/agentPresets/agents）
  // 只在接管判定里用到；无任一服务的部署里子 scope 永不激活，插件照常装载（与
  // c 防线同款取舍）。注册表与服务实例**在 inject 外构造一次**（子 scope 若因服务
  // 循环重激活，监听器重挂而注册表/服务不重建——服务键重复注册会炸，批次状态也
  // 不该丢）。
  const askRegistry = new AskBatchRegistry({
    timer: ctx.timer,
    // 时钟经已注入的 timer 服务可选携带（timer.now 存在则用之；生产 timer 无
    // now → 注册表落 Date.now 默认）。不读 ctx.now——那是未注入属性，cordis
    // 上下文读它会抛 cannot get property without inject。测试经 timer.now 拨表
    // 驱动「到期」（设计 §4.2 到期回调有真期限复验，不走表的假钟无法触发）。
    now: ctx.timer === undefined ? undefined : ctx.timer.now,
    readSnapshot,
    // 迟到作答唤醒事件的发布侧（需求 §4.4）：普通 cordis 频道事件，宿主行 emit 对
    // 全部 ctx.on 监听器可达（async_wait_* 在工具行订阅，LATE_ANSWER_EVENT 同源）。
    emit: (name, payload) => ctx.emit(name, payload)
  });
  new AskTakeoverService(ctx, askRegistry);
  let askDisposeListener;
  ctx.inject(['sessions', 'agentPresets', 'agents'], (scope) => {
    if (askDisposeListener !== undefined) askDisposeListener();
    askDisposeListener = scope.on('user-questions/request', (request, next) => {
      const verdict = shouldTakeover(request, {
        sessions: scope.sessions,
        agentPresets: scope.agentPresets,
        agents: scope.agents
      }, readSnapshot());
      if (!verdict.takeover) return next();
      return askRegistry.take(request, verdict.agent, next);
    }, { prepend: true });
  });
  ctx.effect(() => () => {
    if (askDisposeListener !== undefined) askDisposeListener();
    askRegistry.disposeAll();
  }, '[async-tools] ask takeover wiring');

  // 目标继续 async_goal（需求 §3.5，设计 §3.7）：引擎与状态服务在 inject 外构造
  // 一次（与 ask 同款取舍：服务键重复注册会炸、引擎内部状态不该被子 scope 重激活
  // 重建）。引擎自身不新增静态 inject——loader/entry-init、agent/created 是普通
  // 事件（宿主行 emit/监听全 ctx 可达），sessions/agents 经 `ctx.get()` 现读
  // （与 c 防线 text 同一条读取路径）。
  const goalEngine = createGoalEngine({ ctx });
  new GoalStateService(ctx, goalEngine);
  const goalDispose = goalEngine.attach();
  let goalOffBus;
  ctx.effect(() => {
    // volatile 提交 → refresh-bus 广播 → 就地刷新 async_goal 描述（与工具行的
    // refreshToolDescriptions 同一模式；语言切换不需重注册）。
    goalOffBus = onSettingsChanged(() => { goalEngine.refreshDescriptions(); });
    return () => {
      goalOffBus?.();
      goalOffBus = undefined;
      goalDispose();
    };
  }, '[async-tools] goal continuation wiring');

  // Token 停用状态 RPC（需求 §3.6.2 反馈通道，设计 :1011）：只读投影服务——
  // 读 token-stop 状态面（preset-assembly 写、本服务读）。与 GoalStateService
  // 同款取舍（inject 外构造一次，服务键重复注册会炸）。换代对账的降级日志也
  // 经宿主行 logger 输出。
  reconcileLogger = ctx.logger;
  new TokenStopStateService(ctx);

  // 运行时设置状态 RPC（READOUT-01，设计 §4.1）：与 GoalStateService／
  // TokenStopStateService 同款——只读投影模块级运行时快照与降级模式，供设置卡
  // 的「生效」读数区分实际采用值（启动降级＝出厂值、运行中拒绝＝上次合法值）。
  new SettingsStateService(ctx);
}
