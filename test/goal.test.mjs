/**
 * 目标继续（async_goal，需求 §3.5／§8.5；设计 §3.7）的进程内侧测试。
 *
 * ## 装置（受控夹具模拟宿主面）
 *
 * - **真实 cordis**：真 Context／真 fiber／真事件枢纽——`internal/dispatch` 的
 *   监听者清单、waterfall、effect 清理都是原生行为，不是替身。
 * - **真实 dsh-scope**：用真 `createScope`／`bindScopeParent` 建「预设层 →
 *   Agent 层」作用域链——`scopeOf`／`scopeChainOf` 的符号标记只有真模块能写。
 * - **真实官方锚装载**：`profileContext.installAnchor` 指向宿主树内文件，
 *   `lib/goal.js` 的 `createRequire(anchor).resolve` + 动态 import 装载的就是
 *   同一棵树里的真 `dsh-tool-goal`／`dsh-goal`／`dsh-scope`——apply 对象身份
 *   与作用域符号都与夹具侧同实例（宿主锚缺席的离线形态整组自跳过，同
 *   _host-gate 契约）。
 * - **替身只在宿主服务值层**：ToolRuntime／goals／agents／systemPrompt／
 *   sessionProjections／agentPresets 是行为完整的假件；官方 `dsh-tool-goal`
 *   行以「真 runtime 记录＋真 fiber」的形态登记进真 registry（键＝真 apply
 *   身份）——资格链读到的结构形态与真机一致。
 *
 * ## 覆盖（§8.5 七行的进程内侧）
 *
 * 1. 资格链正例＋各跳反例（服务缺席／fiber 死亡／视图遮蔽／PTC／组合无
 *    tool-goal／提供者链不可证）；默认关期间创建的会话在开启后补挂、
 *    开启中的创建按宿主载荷形状 {agent} 即时装配。
 * 2. 停止锚两形态＋重启回退（观察记录缺席时仅比对 goal/change）；disarm
 *    观察腿真实触发／armed 与他会话过滤／截至点判定（含「回合起点序号＝截至点」
 *    差一边界与 mid-turn disarm 封锁）；暂停锚＝最近 goal/change(pause)
 *    （新回合内先 edit 后 resume 的正常序列不误拒）；夹具会话事件用宿主
 *    信封形状（载荷嵌 data），并有真投影/真折叠的信封形状锁。
 * 3. 自拒面（仍武装／阻塞／完成／轮次尽／无新回合／修订冲突／陈旧代际）。
 * 4. 写前窗口置检（goal/change 落日志前复核不过 → 写入被阻断）。
 * 5. 组合安全清单（清单外监听者 → 隐藏＋恢复）。
 * 6. 授权状态机（未知读取三态、开关翻转撤装、快照缺席零可见）；开关撤销
 *    在途窗口——关闭已提交、宿主未提交生效（候选登记＝进程内最早信号）时旧调用
 *    拒绝＋零写入；活配置现值直读两向优先、非法现值＝不可确认；off→on 在途
 *    对称面（关→开后旧授权不复活）与候选回滚撤销。
 * 7. 参数形状拒绝（未知键／空白 ID／非正整数修订／PTC 嵌套调用）。
 * 8. 顶层判定（G-CHILD，GOAL-CHILD-021）：非顶层 Agent 组稿前排除——两项补挂
 *    通道零登记、直达执行体零写、已装配并获准入后移出根名册的调用拒绝且零写、
 *    移出根名册即撤下、根名册不可读不登记；原生三工具与原生继续不受影响；
 *    同一 Agent ID 换成新对象时先撤旧条目再登记新条目（两项补挂通道同序）。
 * 9. 定义语言跟随（G-LANG，GOAL-LANG-021）：同一会话切换 `agentLang` 后，
 *    下一次组稿就地改写工具说明与三个参数说明；换语失败时已登记定义保持
 *    原文、撤下整套装配；真宿主 `assemble` 先求变量、后收集工具定义。
 * 另有成功路径的结构化输出对账（含 output.schema 校验）与词典两语在场。
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { hostTestByProbe, loadOfflineSafe, HOST_SKIP_REASON } from './_host-gate.mjs';
import { test as rawTest, after } from 'node:test';

const goalModule = await loadOfflineSafe('../lib/goal.js');
const cordisModule = await loadOfflineSafe('@deepseek-ai/cordis');
const scopeModule = await loadOfflineSafe('@deepseek-ai/dsh-scope');
const settingsModule = await loadOfflineSafe('../lib/settings.js');
const textModule = await loadOfflineSafe('../lib/text.js');
const toolsHostModule = await loadOfflineSafe('@deepseek-ai/dsh-tools');
const agentLoopModule = await loadOfflineSafe('@deepseek-ai/dsh-agent-loop');
const goalHostModule = await loadOfflineSafe('@deepseek-ai/dsh-goal');
// 真组稿服务只供 G-LANG 的接缝锁使用：缺席时仅那一条自跳过，不并入整组判定。
const systemPromptHostModule = await loadOfflineSafe('@deepseek-ai/dsh-system-prompt');

/** 依赖任一宿主锚缺席即整组自跳过（防假跳过契约见 _host-gate.mjs）。 */
const gated = goalModule === undefined || cordisModule === undefined || scopeModule === undefined
  || settingsModule === undefined || textModule === undefined || toolsHostModule === undefined
  || agentLoopModule === undefined || goalHostModule === undefined;

/** 官方锚路径：宿主树内文件（同树解析出与测试导入同实例的三包）。 */
function anchorPath() {
  return fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-tools'));
}

/** 宿主信封事件（`Session.append` 形状 `{type, seq, time, data}`，dsh-session
 * :1528-1534——载荷嵌 `data`，`type/seq/time` 在顶层；信封形状由「真宿主
 * 投影/折叠」用例对真模块锁死，防止夹具退回顶层字段的假形状）。 */
function envelope(events, type, data) {
  const event = { type, seq: events.length, time: 0, data };
  events.push(event);
  return event;
}

/** 真装载辅助：挂插件并等 fiber 激活。 */
async function mountOn(ctx, plugin, config) {
  const fiber = ctx.plugin(plugin, config);
  for (let turn = 0; turn < 64 && fiber.state !== 2; turn += 1) await Promise.resolve();
  return fiber;
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => { setTimeout(resolve, 0); });
}

/** 行卸载并等惯性收尾（cordis 拆卸是异步的；不等完会占位 singleton 行）。
 * 收尾同时清共享快照与降级登记——夹具播种的模块级状态不外溢到同进程的
 * 后续测试文件（T20 的 zh 档断言会读到残留 agentLang）。 */
async function disposeRig(rig) {
  await Promise.resolve(rig.rowFiber.dispose());
  while (rig.rowFiber.inertia !== undefined) await rig.rowFiber.inertia;
  settingsModule.clearSnapshot();
  settingsModule.clearDegraded();
  await flush();
}

/**
 * 组装受控夹具。`rig` 持有全部可操纵面（假件、官方行、被测接线行、授权开关）。
 * @param {object} [overrides] - `mode`（PTC 反例）、`noAgentPresets`、
 *   `noProfileContext`、`noOfficialGoalRuntime`、`composition`、`initialGoal`。
 * @returns {Promise<object>} 夹具。
 */
async function makeRig(overrides = {}) {
  const { Context } = cordisModule;
  const { createScope } = scopeModule;
  const {
    seedSnapshot, clearSnapshot, clearDegraded, snapshotFromConfig, attachSnapshotSource,
    registerLiveConfigSource, clearPendingAgentManageGoal
  } = settingsModule;
  const G = goalModule.__internals;

  // 模块级状态复位（--test-isolation=none 下多文件共进程）。
  clearSnapshot();
  clearDegraded();
  registerLiveConfigSource(undefined);
  clearPendingAgentManageGoal();
  for (const entry of [...G.agentEntries.values()]) G.disposeEntry(entry);
  G.disarmObservations.clear();
  G.pendingWrites.clear();
  // 受控翻转：本文件各用例验证「供给判定为真」世界的完整行为链（资格、
  // 授权、写入分类）；生产供给面（恒否）由 G-SUPPLY 用例单独钉住。
  goalModule.setGoalCandidateSupplyForTests(true);

  // ── 假件：ToolRuntime（名册视图与模式可由测试后续改写）──
  // 官方 dsh-tool-goal 行注册的三个原生目标工具先在场（资格链的名册视图
  // 判据按名字读取它们；官方行在夹具里是替身，不真注册）。
  const registered = new Map();
  for (const name of ['get_goal', 'create_goal', 'update_goal']) registered.set(name, { name });
  // 三项登记（工具／指引段／守卫变量）的调用次数：零登记与「不重新登记」的断言读它。
  const registrations = { tool: 0, section: 0, variable: 0 };
  // 登记与处置的共同时间线：两类调用共用一个递增序号，断言「处置早于登记」
  // 比的是同一条时间线上的先后（各记各的计数比不出先后）。每项记
  // { seq, op: 'register'｜'dispose', kind: 'tool'｜'section'｜'variable' }。
  const timeline = [];
  const mark = (op, kind) => timeline.push({ seq: timeline.length, op, kind });
  const toolRuntime = {
    register: (definition) => {
      registrations.tool += 1;
      mark('register', 'tool');
      registered.set(definition.name, definition);
      return () => { mark('dispose', 'tool'); registered.delete(definition.name); };
    },
    get: (name) => registered.get(name),
    view: () => ({ tools: [...registered.values()] }),
    modeFor: () => overrides.mode ?? 'native'
  };

  // ── 会话日志与 goals 服务（CAS 语义与 goal/change 日志顺序仿照真宿主：
  //    internal/dispatch 窗口在 log.push 之前同步派发）──
  const sessionEvents = [];
  const session = {
    snapshotEvents: () => sessionEvents,
    append: (event) => { sessionEvents.push(event); }
  };
  let goalState = overrides.initialGoal ?? {
    id: 'goal-1', revision: 3, phase: 'paused', activation: 'disarmed',
    roundsStarted: 1, maxGoalRounds: 10
  };
  const goalImpl = {
    get: () => goalState,
    resume: (agent, ref) => {
      if (goalState.id !== ref.id || goalState.revision !== ref.revision) {
        const error = new Error(`stale goal ref "${ref.id}" revision ${ref.revision}`);
        error.code = 'GOAL_STALE_REVISION';
        throw error;
      }
      goalState = { ...goalState, phase: 'active', activation: 'armed', revision: goalState.revision + 1 };
      // 与真宿主同形（dsh-session :1517-1537）：append 构造信封（载荷在
      // data），internal/dispatch 在 log.push 之前携带同一事件。
      const event = {
        type: 'goal/change', seq: sessionEvents.length, time: 0,
        data: {
          kind: 'goal/change', version: 1, operation: 'resume',
          goal: { ...goalState }, roundsStarted: goalState.roundsStarted ?? 0,
          createdAt: 0, updatedAt: 0
        }
      };
      root.emit('internal/dispatch', 'emit', 'session/event', [session, event], undefined);
      sessionEvents.push(event);
      return { ...goalState };
    }
  };

  // ── 假件：agents／systemPrompt／sessionProjections／agentPresets ──
  const agentObj = { id: 'agent-1', status: 'running', session };
  // 第二个 Agent：独立会话；默认在册（`get` 可得）但不在根名册、不在 `list()`
  // ——宿主子 Agent 的形态。用例按需改写 rig.agents 的四个方法。
  const childSessionEvents = [];
  const childSession = {
    snapshotEvents: () => childSessionEvents,
    append: (event) => { childSessionEvents.push(event); }
  };
  const childObj = { id: 'agent-2', status: 'running', session: childSession };
  const agentsImpl = {
    get: (id) => (id === agentObj.id ? agentObj : id === childObj.id ? childObj : undefined),
    list: () => [agentObj],
    currentInitiator: () => agentObj,
    roots: () => [agentObj]
  };
  const promptSections = new Map();
  const promptVariables = new Map();
  const systemPromptImpl = {
    // 段登记保留 text 函数：用例求值即得该次组稿的指引文本。
    section: ({ name, text }) => {
      registrations.section += 1;
      mark('register', 'section');
      promptSections.set(name, { text });
      return () => { mark('dispose', 'section'); promptSections.delete(name); };
    },
    variable: (name, provider) => {
      registrations.variable += 1;
      mark('register', 'variable');
      promptVariables.set(name, provider);
      return () => { mark('dispose', 'variable'); promptVariables.delete(name); };
    },
    getSectionOrder: () => 550
  };
  const rig = {
    sessionEvents, promptSections, promptVariables, G, agentObj, toolRuntime, registered, goalImpl,
    agents: agentsImpl, childObj, registrations, timeline
  };
  const sessionProjectionsImpl = {
    stateOf: (aSession, key) => ((aSession === session || aSession === childSession) && key === 'turnBoundary'
      ? rig.boundary ?? { openTurnStartSeq: 1, lastStepStartSeq: 2 }
      : null)
  };
  const agentPresetsImpl = {
    inspectCompositions: (ctx) => {
      if (overrides.composition === 'empty') return [];
      if (overrides.composition === 'noToolGoal') return [{ id: 'dsh-async', modules: [{ moduleName: 'other' }] }];
      const scope = scopeModule.scopeOf(ctx);
      const hit = scope === rig.agentKey || scope === rig.childKey;
      return hit ? [{ id: 'dsh-async', modules: [{ moduleName: '@deepseek-ai/dsh-tool-goal' }] }] : [];
    }
  };

  // ── 根上下文：九项静态依赖＋goals／systemPrompt＋可选服务 ──
  const root = new Context();
  rig.root = root;
  const services = {
    tools: toolRuntime,
    goals: goalImpl,
    jobs: { list: () => [], get: () => undefined, start: () => 'j', wait: async () => ({}), read: () => ({ chunks: [] }) },
    shell: { resolve: (r) => r, async execute() { throw new Error('unused'); } },
    shellEnv: { collect: () => Object.freeze({}) },
    subagents: { listChildren: async () => [] },
    timer: { timeout: () => () => {}, interval: () => () => {} },
    sessionProjections: sessionProjectionsImpl,
    agents: agentsImpl,
    workingDirectory: { ensure: async () => 'D:\\work' },
    systemPrompt: systemPromptImpl,
    logger: { info() {}, warn() {}, debug() {}, error() {} }
  };
  for (const [name, value] of Object.entries(services)) root.provide(name, value);
  if (overrides.noProfileContext !== true) {
    root.provide('profileContext', { installAnchor: anchorPath() });
  }
  if (overrides.noAgentPresets !== true) root.provide('agentPresets', agentPresetsImpl);
  rig.agentPresets = agentPresetsImpl;

  // ── 官方 dsh-tool-goal 行：真作用域＋真 fiber＋真 runtime 记录 ──
  // 父子链由 createScope 的 options.parent 一次性建立（bindScopeParent 单独
  // 再调即「已绑定」报错——真宿主同款防重链语义）。
  const presetKey = { name: 'preset-scope' };
  rig.agentKey = { name: 'agent-scope' };
  rig.childKey = { name: 'child-scope' };
  const presetScope = createScope(root, presetKey);
  const agentScope = createScope(root, rig.agentKey, { parent: presetKey });
  // 第二个 Agent 的作用域同以预设层为父，与第一个 Agent 的作用域是兄弟——宿主
  // 子 Agent 的作用域父级是预设代际作用域，不是父 Agent 的作用域。
  const childScope = createScope(root, rig.childKey, { parent: presetKey });
  rig.presetScopeCtx = presetScope.ctx;
  rig.agentCtx = agentScope.ctx;
  rig.childCtx = childScope.ctx;
  agentObj.ctx = rig.agentCtx;
  childObj.ctx = rig.childCtx;

  // 官方行插件（inject 声明让真 cordis 填 store 的 tools/goals 实现记录，其
  // .fiber 即提供者 fiber——提供者链判据读的就是它）。挂在预设层作用域 ctx
  // 上：fiber.ctx 继承 kScope 标记 ⇒ scopeOf(officialFiber.ctx) === presetKey。
  const officialPlugin = { name: 'tool-goal-fixture', inject: ['tools', 'goals'], apply() {} };
  rig.officialFiber = await mountOn(rig.presetScopeCtx, officialPlugin, {});
  assert.equal(rig.officialFiber.state, 2, '夹具官方行必须激活');
  assert.ok(rig.officialFiber.store?.goals !== undefined, '真 store 必须含 goals 实现记录');

  // 真官方锚装载（与被测行同一缓存），把真 runtime 记录按真 apply 身份登记进
  // 真 registry；dsh-goal 的 GoalService 同样以「提供者 fiber 集合」形态登记。
  const refs = await G.loadOfficialRefs(anchorPath());
  assert.ok(refs !== null, '官方锚装载必须成功（夹具前置）');
  const runtime = root.registry.get(officialPlugin);
  assert.ok(runtime !== undefined, '夹具插件必须已在真 registry 登记');
  root.registry._internal.set(refs.toolGoalApply, runtime);
  root.registry._internal.set(refs.goalPlugin, { fibers: [rig.officialFiber.store.goals.fiber] });
  if (overrides.noOfficialGoalRuntime === true) root.registry._internal.delete(refs.goalPlugin);

  // ── 目标继续接线行（被测主体）：真 cordis 装载 lib/index.js ──
  const bundle = await import('../lib/index.js');
  rig.rowFiber = await mountOn(root, {
    name: bundle.name, inject: bundle.inject, Config: bundle.Config, apply: bundle.apply
  }, { toolName: 'async_goal' });
  assert.equal(rig.rowFiber.state, 2, 'async_goal 接线行必须激活');

  rig.authorize = async (enabled) => {
    seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: enabled } }));
    G.refreshAuthorization(rig.rowFiber.ctx);
    await G.revalidateAll(rig.rowFiber.ctx);
    await flush();
  };
  rig.agentTool = () => registered.get('async_goal');
  return rig;
}

if (gated) {
  rawTest('goal.test.mjs：' + HOST_SKIP_REASON, (t) => { t.skip(HOST_SKIP_REASON); });
} else {
  await registerCases();
  // 进程内共享的模块级快照必须复位（--test-isolation=none 下后续文件读同
  // 一快照；残留会让别文件的 zh 档／默认值断言读到本文件的遗留状态）。
  after(() => {
    settingsModule.clearSnapshot();
    settingsModule.clearDegraded();
    settingsModule.registerLiveConfigSource(undefined);
    settingsModule.clearPendingAgentManageGoal();
    // 供给判定复位回生产路径（恒否）——受控翻转不外溢到同进程的后续测试文件。
    goalModule.setGoalCandidateSupplyForTests(false);
  });
}

async function registerCases() {
  const G = goalModule.__internals;

  /** 组装「已授权＋已装配」的基线夹具。 */
  async function armedRig(overrides = {}) {
    const rig = await makeRig(overrides);
    await rig.authorize(true);
    return rig;
  }

  /** 走「组稿守卫 → pre-step 绑定」并取回当步工具（自定义日志布局的用例共用）。 */
  function admitStep(rig, turn, step) {
    const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
    assert.ok(typeof provider === 'function', '组稿期守卫变量必须登记在 Agent ctx');
    provider({ agent: rig.agentObj });
    rig.root.waterfall(rig.root, 'agent/pre-step', { agent: rig.agentObj, turn, step }, () => {});
    const tool = rig.agentTool();
    assert.ok(tool !== undefined, '前置：本步必须拿到已装配的 async_goal');
    return tool;
  }

  /**
   * 铺一回合规的会话日志与边界投影，再走「组稿守卫 → pre-step 绑定」。
   * - `paused-before-turn`：goal/change(pause)(seq0) → turn/start(seq1) → step/start(seq2)。
   * - `same-turn`：turn/start(seq0) → step/start(seq1) → goal/change(pause)(seq2)。
   */
  function simulateStep(rig, { layout = 'paused-before-turn', turn = 2, step = 1 } = {}) {
    rig.sessionEvents.length = 0;
    if (layout === 'same-turn') {
      envelope(rig.sessionEvents, 'turn/start', { turn });
      envelope(rig.sessionEvents, 'step/start', { turn, step });
      envelope(rig.sessionEvents, 'goal/change', { operation: 'pause', goal: { id: 'goal-1', revision: 3, phase: 'paused' } });
      rig.boundary = { openTurnStartSeq: 0, lastStepStartSeq: 1 };
    } else {
      envelope(rig.sessionEvents, 'goal/change', { operation: 'pause', goal: { id: 'goal-1', revision: 3, phase: 'paused' } });
      envelope(rig.sessionEvents, 'turn/start', { turn });
      envelope(rig.sessionEvents, 'step/start', { turn, step });
      rig.boundary = { openTurnStartSeq: 1, lastStepStartSeq: 2 };
    }
    return admitStep(rig, turn, step);
  }

  rawTest('G1：资格链正例——授权开启后按 Agent 作用域装配工具、指引段与守卫变量', async () => {
    const rig = await armedRig();
    assert.ok(rig.agentTool() !== undefined, '合格 Agent 必须见到 async_goal 工具');
    assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '目标继续指引段必须在 Agent 作用域在场');
    assert.ok(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '组稿期守卫变量必须登记');
    // 夹具的假名册是平表：三个原生目标工具＋装配出的 async_goal。本行不借
    // 全局注册装配（真机的 Agent 作用域层在假件里没有独立面，以“无第 5 个
    // 名字”钉住不外溢）。
    assert.deepEqual([...rig.registered.keys()].sort(),
      ['async_goal', 'create_goal', 'get_goal', 'update_goal'],
      '名册＝三个原生工具＋async_goal，接线行不新增其它全局名');
    await disposeRig(rig);
  });

  rawTest('G1：资格链反例——服务缺席／官方行死亡／视图遮蔽／PTC／组合无 tool-goal／提供者链不可证', async () => {
    // ① agentPresets 服务缺席 → 保守不合资格。
    const rigA = await makeRig({ noAgentPresets: true });
    await rigA.authorize(true);
    assert.ok(rigA.agentTool() === undefined, '组合目录服务缺席＝无法交叉印证 → 不装配');
    await rigA.rowFiber.dispose();

    // ② 官方 fiber 死亡（卸载）→ 不合资格。
    const rigB = await armedRig();
    assert.ok(rigB.agentTool() !== undefined, '前置：装配在场');
    await Promise.resolve(rigB.officialFiber.dispose());
    while (rigB.officialFiber.inertia !== undefined) await rigB.officialFiber.inertia;
    await G.revalidateAll(rigB.rowFiber.ctx);
    await flush();
    assert.ok(rigB.agentTool() === undefined, '官方 fiber 死亡 → 撤下装配');
    await rigB.rowFiber.dispose();

    // ③ 视图遮蔽：Agent 作用域看到的 get_goal 与候选层不同 → 不采信该候选。
    const rigC = await makeRig();
    const origGet = rigC.toolRuntime.get;
    rigC.toolRuntime.get = (name, scope) => (name === 'get_goal' && scope === rigC.agentKey
      ? { name: 'get_goal-restricted' } : origGet(name, scope));
    await rigC.authorize(true);
    assert.ok(rigC.agentTool() === undefined, '名册视图不一致（限制/遮蔽）→ 不装配');
    await rigC.rowFiber.dispose();

    // ④ PTC 模式：modeFor 非 native → 一律不合资格（宿主拒绝点一的装配侧）。
    const rigD = await makeRig({ mode: 'ptc' });
    await rigD.authorize(true);
    assert.ok(rigD.agentTool() === undefined, 'PTC 会话不注册');
    await rigD.rowFiber.dispose();

    // ⑤ 组合不含 tool-goal 行 → 链上候选不采信。
    const rigE = await makeRig({ composition: 'noToolGoal' });
    await rigE.authorize(true);
    assert.ok(rigE.agentTool() === undefined, '组合目录交叉印证失败 → 不装配');
    await rigE.rowFiber.dispose();

    // ⑥ 官方 dsh-goal 运行时不在 registry → 提供者链不可证。
    const rigF = await makeRig({ noOfficialGoalRuntime: true });
    await rigF.authorize(true);
    assert.ok(rigF.agentTool() === undefined, 'goals 提供者链不可证 → 不装配');
    await rigF.rowFiber.dispose();
  });

  rawTest('G1/G6：默认关期间创建的会话——开启后补挂注册且整链可用；开启中的创建即时装配（宿主载荷形状）', async () => {
    const rig = await makeRig();
    await rig.authorize(false);
    assert.ok(rig.agentTool() === undefined, '前置：授权关闭＝零装配');
    // 宿主真实载荷形状 {agent, source}（dsh-agent :581-585）：关闭期间的创建
    // 事件不装配——registerForAgent 自读授权同步早退（授权关闭本身零可见）。
    rig.root.emit('agent/created', { agent: rig.agentObj, source: 'fresh' });
    assert.ok(rig.agentTool() === undefined, '关闭期间的创建事件不装配');
    // 开启：refreshAuthorization → revalidateAll 补挂「关闭期间已存在」的会话。
    await rig.authorize(true);
    assert.ok(rig.agentTool() !== undefined, '开启后既有会话补挂注册（不因创建时刻关闭而漏）');
    // 开启状态下的新创建（撤装后重放创建边）：即时装配——按载荷解构 {agent}。
    G.disposeEntry(G.agentEntries.get('agent-1'));
    assert.ok(rig.agentTool() === undefined, '前置：撤下装配');
    rig.root.emit('agent/created', { agent: rig.agentObj, source: 'fresh' });
    await flush();
    assert.ok(rig.agentTool() !== undefined, '开启状态下的创建事件即时装配（载荷解构 {agent}）');
    // 补挂的装配整链可用：组稿守卫 → pre-step → resume。
    const tool = simulateStep(rig);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    assert.equal(value.status, 'completed', '补挂注册的整链可用');
    await disposeRig(rig);
  });

  rawTest('G-SUPPLY（GOAL-ADMISSION-021／GOAL-WRITE-AUTH-01，裁定 a——022 同款口径）：候选供给未决 ⇒ 三项贡献零登记、各补挂通道零补挂、重载退役旧代清缓存、残留执行一律拒写（belt）；原生三工具照常', async () => {
    // 生产供给面（恒否）。makeRig 铺的是受控真世界夹具（资格链、官方行齐备），
    // 翻转在夹具就绪后进行——验证的是「开关真＋资格齐备也不供给」。
    const rig = await makeRig();
    goalModule.setGoalCandidateSupplyForTests(false);
    try {
      await rig.authorize(true);
      assert.ok(rig.agentTool() === undefined, '开关真＋资格链齐备 ⇒ 工具不登记（U 不进入候选供给，绝非放行）');
      assert.ok(!rig.promptSections.has(G.GOAL_SECTION_NAME), '指引段零登记（三项贡献之一）');
      assert.ok(!rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '守卫变量零登记（三项贡献之一）');
      // 补挂通道一：agent/created（监听照常到达，入口阻断＝零装配）。
      rig.root.emit('agent/created', { agent: rig.agentObj, source: 'fresh' });
      await flush();
      assert.ok(rig.agentTool() === undefined, 'agent/created 零补挂');
      // 补挂通道二：运行时变化（internal/status／tools/change）→ 全量复验。
      rig.root.emit('internal/status', {});
      rig.root.emit('tools/change', {});
      await flush();
      assert.ok(rig.agentTool() === undefined, 'internal/status／tools/change 复验零补挂');
      // 授权状态机不受供给判定影响：翻转照常走（此处顺带确认无在册装配）。
      await rig.authorize(false);
      assert.equal(G.agentEntries.size, 0, '供给未决 ⇒ 无装配在册');
      await rig.authorize(true);
      // 残留执行 belt：模拟旧代登记残留／他源影子注册直达执行体——一律拒写。
      const resumeCalls = [];
      const originalResume = rig.goalImpl.resume;
      rig.goalImpl.resume = (...callArgs) => { resumeCalls.push(callArgs); return originalResume(...callArgs); };
      await assert.rejects(
        () => G.executeResume(rig.rowFiber.ctx, { agent: rig.agentObj, generation: 1 }, 1,
          { action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        (error) => error instanceof G.GoalToolError && error.key === 'error.goal.combinationUnsupported',
        '已登记调用一律 error.goal.combinationUnsupported（不区分来源形态）'
      );
      assert.equal(resumeCalls.length, 0, '残留执行零宿主 resume／goal／change／修订／续轮');
      // 行重载：退役旧代并清可定位缓存；重载后仍零补挂。
      const bundle = await import('../lib/index.js');
      await Promise.resolve(rig.rowFiber.dispose());
      while (rig.rowFiber.inertia !== undefined) await rig.rowFiber.inertia;
      await flush();
      rig.rowFiber = await mountOn(rig.root, { name: bundle.name, inject: bundle.inject, Config: bundle.Config, apply: bundle.apply }, { toolName: 'async_goal' });
      assert.equal(rig.rowFiber.state, 2, '重载行激活');
      await flush();
      assert.ok(rig.registered.get('async_goal') === undefined, '重载后仍不登记 async_goal');
      assert.equal(G.agentEntries.size, 0, '旧代装配退役（无在册条目）');
      assert.equal(G.disarmObservations.size, 0, '可定位缓存清空（停止锚观察）');
      // 原生继续：三个原生目标工具不受供给检查影响。
      for (const name of ['get_goal', 'create_goal', 'update_goal']) {
        assert.ok(rig.registered.get(name) !== undefined, `原生 ${name} 照常在场`);
      }
    } finally {
      goalModule.setGoalCandidateSupplyForTests(true);
      await disposeRig(rig);
    }
    // 对照（受控翻转——验证供给侧逻辑本身，不构成供给证据）：供给为真时
    // 照常装配（G1 资格链正例即此世界的完整行为链）。
    const rig2 = await armedRig();
    assert.ok(rig2.agentTool() !== undefined, '供给判定为真（测试翻转）⇒ 照常装配（G1 已覆盖整链）');
    await disposeRig(rig2);
  });

  rawTest('G-SUPPLY-R（复验并入）：真旧代在册转供给未决——旧闭包执行拒且零 resume、卸载清三句柄与三表、原宿主上下文重载后仍零补挂且旧闭包再拒', async () => {
    // 与 G-SUPPLY 的差别：G-SUPPLY 的重载腿从「空」开始卸载（从未挂过旧代），
    // 证明不了「真旧代退役」。这条腿先在供给真世界**真正挂入三句柄**取得旧代，
    // 预置停止锚观察与待写登记，再转供给未决——复验者已独立实证的行为落为测试。
    const rig = await makeRig();
    try {
      // 供给真＋授权开 ⇒ 三句柄挂入（旧代在册）。
      await rig.authorize(true);
      const oldTool = rig.agentTool();
      assert.ok(oldTool !== undefined, '前置：供给真世界三句柄挂入（工具在场）');
      const oldEntry = G.agentEntries.get(rig.agentObj.id);
      assert.ok(oldEntry !== undefined, '前置：旧代装配条目在册');
      const oldGeneration = oldEntry.generation;
      assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '前置：指引段在册（旧代三句柄之二）');
      assert.ok(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '前置：守卫变量在册（旧代三句柄之三）');
      const resumeCalls = [];
      const originalResume = rig.goalImpl.resume;
      rig.goalImpl.resume = (...callArgs) => { resumeCalls.push(callArgs); return originalResume(...callArgs); };
      // 预置可定位缓存的旧代事实：停止锚观察（goal/activation-changed 形状）
      // 与待写登记（executeResume 写路径形状）。
      G.disarmObservations.set(rig.agentObj.id, { seq: 7, goalId: 'goal-1', revision: 3 });
      G.pendingWrites.set(rig.agentObj.session, {
        sessionId: rig.agentObj.id, agent: rig.agentObj, entry: oldEntry,
        generation: oldGeneration, authRevision: 1,
        toolRuntime: oldEntry.official.toolRuntime, goals: oldEntry.official.goals,
        goalsImpl: oldEntry.official.goalsImpl, fiber: oldEntry.official.fiber
      });
      // 转供给未决：旧代闭包执行一律拒、零宿主写入。工具层闭包经 defineTool
      // 包装（GoalToolError 已渲染为两语原文），直达执行体层仍是 GoalToolError
      // 携键——两层断言各自认自己那一档。
      goalModule.setGoalCandidateSupplyForTests(false);
      const rejected = (error) => (error instanceof G.GoalToolError && error.key === 'error.goal.combinationUnsupported')
        || /combinationUnsupported/.test(String(error?.message ?? error));
      const rejectedTool = (error) => /cannot be proven safe for goal writes|无法证明/.test(String(error?.message ?? error));
      await assert.rejects(
        () => oldTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        rejectedTool, '旧代工具闭包执行按 error.goal.combinationUnsupported 拒写（渲染原文）'
      );
      await assert.rejects(
        () => G.executeResume(rig.rowFiber.ctx, oldEntry, oldGeneration,
          { action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        rejected, '旧代条目直达执行体同样拒（belt 不区分调用形态）'
      );
      assert.equal(resumeCalls.length, 0, '旧代执行零宿主 resume／goal／change／修订／续轮');
      // 卸载：清三句柄与三表（装配登记、停止锚观察、待写登记——含预置旧代事实）。
      await Promise.resolve(rig.rowFiber.dispose());
      while (rig.rowFiber.inertia !== undefined) await rig.rowFiber.inertia;
      await flush();
      assert.equal(rig.registered.get('async_goal'), undefined, '旧代三句柄之工具撤下');
      assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, '旧代三句柄之指引段撤下');
      assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), false, '旧代三句柄之守卫变量撤下');
      assert.equal(G.agentEntries.size, 0, '三表之装配登记清空（真旧代退役，非「本来就空」）');
      assert.equal(G.disarmObservations.size, 0, '三表之停止锚观察清空（含预置旧代事实）');
      assert.equal(G.pendingWrites.size, 0, '三表之待写登记清空（含预置旧代事实）');
      // 原宿主上下文重载：仍零补挂（含授权刷新通道）；旧闭包再执行仍拒。
      const bundle = await import('../lib/index.js');
      rig.rowFiber = await mountOn(rig.root, { name: bundle.name, inject: bundle.inject, Config: bundle.Config, apply: bundle.apply }, { toolName: 'async_goal' });
      assert.equal(rig.rowFiber.state, 2, '重载行激活');
      await flush();
      assert.equal(rig.registered.get('async_goal'), undefined, '原宿主重载零补挂（工具）');
      await rig.authorize(true);
      await flush();
      assert.equal(rig.registered.get('async_goal'), undefined, '重载后授权刷新通道仍零补挂（工具）');
      assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, '重载零补挂（指引段）');
      assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), false, '重载零补挂（守卫变量）');
      assert.equal(G.agentEntries.size, 0, '重载零补挂（无在册条目）');
      await assert.rejects(
        () => oldTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        rejectedTool, '旧代闭包在重载后再执行仍拒（不因行翻新而复活）'
      );
      assert.equal(resumeCalls.length, 0, '全程零宿主写入');
      // 原生三工具不受供给检查影响。
      for (const name of ['get_goal', 'create_goal', 'update_goal']) {
        assert.ok(rig.registered.get(name) !== undefined, `原生 ${name} 照常在场`);
      }
    } finally {
      goalModule.setGoalCandidateSupplyForTests(true);
      await disposeRig(rig);
    }
  });

  rawTest('G2/G8：停止锚 paused＋新回合 → resume 成功，结构化输出过 schema', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    const violations = toolsHostModule.validateJsonSchemaValue(G.GOAL_OUTPUT_SCHEMA, value, 'value');
    assert.deepEqual(violations, [], '成功输出必须符合声明的 output.schema');
    assert.equal(value.status, 'completed');
    assert.equal(value.goal_id, 'goal-1');
    assert.equal(value.revision, 4, '宿主确认后返回新修订');
    assert.equal(value.phase, 'active');
    assert.equal(value.activation, 'armed');
    assert.ok(value.note.length > 0, '成功回执带提示句');
    assert.ok(rig.sessionEvents.some((event) => event.type === 'goal/change'), '窗口通过后 goal/change 进会话日志');
    await disposeRig(rig);
  });

  rawTest('G2：停止锚 paused＋同回合（goal/change 晚于回合首消息）→ noNewTurn', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig, { layout: 'same-turn', turn: 1, step: 1 });
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /has not entered a new turn|尚未进入新回合/,
      '目标停止后原会话未进入新回合 → error.goal.noNewTurn'
    );
    assert.ok(!rig.sessionEvents.some((event) => event.type === 'goal/change' && event.data?.goal?.phase === 'active'),
      '拒绝路径不写入目标');
    await disposeRig(rig);
  });

  rawTest('G2：停止锚 active＋disarmed——观察记录在回合前放行；观察缺席的重启回退口径', async () => {
    const rig = await armedRig({
      initialGoal: { id: 'goal-1', revision: 3, phase: 'active', activation: 'disarmed', roundsStarted: 2, maxGoalRounds: 10 }
    });
    // 无 disarm 观察记录（模拟进程重启丢观察）：回退口径＝仅比对最近
    // goal/change（在回合首消息之前）→ 放行；armed 目标不因回退多放行。
    const tool = simulateStep(rig);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    assert.equal(value.status, 'completed', '重启回退口径下「已停止＋新回合」仍可继续');
    await disposeRig(rig);
  });

  /** active-disarmed 形态的目标初值（disarm 观察腿用例共用）。 */
  const ACTIVE_DISARMED_GOAL = {
    id: 'goal-1', revision: 3, phase: 'active', activation: 'disarmed',
    roundsStarted: 2, maxGoalRounds: 10
  };

  /** 受控触发 goal/activation-changed（载荷形状同宿主 setActivation，dsh-goal :798-805）。 */
  function emitActivation(rig, sessionId = 'agent-1', activation = 'disarmed', goal = { id: 'goal-1', revision: 3 }) {
    rig.root.emit('goal/activation-changed', { sessionId, goal: { ...goal, activation } });
  }

  rawTest('G2：disarm 观察腿——activation-changed 真实触发记录截至点；armed 载荷与他会话被过滤', async () => {
    const rig = await armedRig({ initialGoal: ACTIVE_DISARMED_GOAL });
    rig.sessionEvents.length = 0;
    envelope(rig.sessionEvents, 'goal/change', { operation: 'edit', goal: { id: 'goal-1', revision: 3, phase: 'active' } });
    envelope(rig.sessionEvents, 'user/message', { text: 'old turn tail' });
    // activation 非 disarmed：监听者早退，不记录。
    emitActivation(rig, 'agent-1', 'armed');
    assert.equal(G.disarmObservations.get('agent-1'), undefined, 'armed 载荷不记录观察');
    // 他会话：agents 注册表查无该 sessionId → 过滤，不记录。
    emitActivation(rig, 'agent-other', 'disarmed');
    assert.equal(G.disarmObservations.get('agent-other'), undefined, '他会话事件被 sessionId 过滤');
    // 本会话 disarmed：记录截至点＝观察时日志长度（下一事件序号的截至点）。
    emitActivation(rig, 'agent-1', 'disarmed');
    assert.deepEqual(G.disarmObservations.get('agent-1'),
      { seq: 2, goalId: 'goal-1', revision: 3 },
      'disarmed 载荷记录截至点＝当时日志长度（下一事件序号＝2）');
    await disposeRig(rig);
  });

  rawTest('G2：停止锚 active——回合起点晚于 disarm 截至点 → 放行成功', async () => {
    const rig = await armedRig({ initialGoal: ACTIVE_DISARMED_GOAL });
    rig.sessionEvents.length = 0;
    envelope(rig.sessionEvents, 'goal/change', { operation: 'edit', goal: { id: 'goal-1', revision: 3, phase: 'active' } }); // seq0
    envelope(rig.sessionEvents, 'user/message', { text: 'old turn tail' }); // seq1
    emitActivation(rig); // 截至点＝2（下一事件序号）
    envelope(rig.sessionEvents, 'user/message', { text: 'still old turn' }); // seq2
    envelope(rig.sessionEvents, 'turn/start', { turn: 2 }); // seq3 回合起点
    envelope(rig.sessionEvents, 'step/start', { turn: 2, step: 1 }); // seq4
    rig.boundary = { openTurnStartSeq: 3, lastStepStartSeq: 4 };
    const tool = admitStep(rig, 2, 1);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    assert.equal(value.status, 'completed', '回合起点（seq3）晚于截至点（2）→ 放行成功');
    await disposeRig(rig);
  });

  rawTest('G2：停止锚 active——mid-turn disarm 竞态（disarm 落在新回合起点之后）→ 封锁拒绝 noNewTurn', async () => {
    const rig = await armedRig({ initialGoal: ACTIVE_DISARMED_GOAL });
    rig.sessionEvents.length = 0;
    envelope(rig.sessionEvents, 'goal/change', { operation: 'edit', goal: { id: 'goal-1', revision: 3, phase: 'active' } }); // seq0
    envelope(rig.sessionEvents, 'turn/start', { turn: 2 }); // seq1 回合起点
    envelope(rig.sessionEvents, 'step/start', { turn: 2, step: 1 }); // seq2
    // disarm 在新回合起点**之后**被观察：截至点 3 > openTurnStartSeq 1——仅凭
    // goal/change 支会放行（1 > 0），观察腿必须封锁该竞态。
    emitActivation(rig);
    rig.boundary = { openTurnStartSeq: 1, lastStepStartSeq: 2 };
    const tool = admitStep(rig, 2, 1);
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /has not entered a new turn|尚未进入新回合/,
      'disarm 晚于回合起点 → error.goal.noNewTurn（观察腿封锁 mid-turn 竞态）'
    );
    assert.ok(!rig.sessionEvents.some((event) => event.type === 'goal/change' && event.data?.operation === 'resume'),
      '拒绝路径不写入目标');
    await disposeRig(rig);
  });

  rawTest('G2：停止锚 active——差一边界（turn/start 恰为 disarm 后第一个事件，序号＝截至点）→ 放行', async () => {
    const rig = await armedRig({ initialGoal: ACTIVE_DISARMED_GOAL });
    rig.sessionEvents.length = 0;
    envelope(rig.sessionEvents, 'goal/change', { operation: 'edit', goal: { id: 'goal-1', revision: 3, phase: 'active' } }); // seq0
    emitActivation(rig); // 截至点＝1：下一个落入日志的事件序号恰为 1
    envelope(rig.sessionEvents, 'turn/start', { turn: 2 }); // seq1 回合起点＝截至点（差一边界）
    envelope(rig.sessionEvents, 'step/start', { turn: 2, step: 1 }); // seq2
    rig.boundary = { openTurnStartSeq: 1, lastStepStartSeq: 2 };
    const tool = admitStep(rig, 2, 1);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    assert.equal(value.status, 'completed',
      '回合起点序号＝截至点（不早于成立）→ 放行；旧判据 openTurnStartSeq > max(changeSeq, disarmSeq) 在此差一误拒');
    await disposeRig(rig);
  });

  rawTest('G2：停止锚 paused——新回合内先原生 edit 再 async_goal → 放行（锚＝最近 goal/change(pause)）', async () => {
    const rig = await armedRig({
      initialGoal: { id: 'goal-1', revision: 4, phase: 'paused', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 }
    });
    rig.sessionEvents.length = 0;
    envelope(rig.sessionEvents, 'goal/change', { operation: 'pause', goal: { id: 'goal-1', revision: 3, phase: 'paused' } }); // seq0 停止锚
    envelope(rig.sessionEvents, 'turn/start', { turn: 2 }); // seq1 回合起点
    envelope(rig.sessionEvents, 'goal/change', { operation: 'edit', goal: { id: 'goal-1', revision: 4, phase: 'paused' } }); // seq2 新回合内原生 edit
    envelope(rig.sessionEvents, 'step/start', { turn: 2, step: 1 }); // seq3
    rig.boundary = { openTurnStartSeq: 1, lastStepStartSeq: 3 };
    const tool = admitStep(rig, 2, 1);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 4 }, { agent: rig.agentObj });
    assert.equal(value.status, 'completed',
      '暂停锚取 pause 事件序号（seq0）：新回合内的 edit（seq2）不顶掉停止锚——旧「最近任意 goal/change」口径在此误拒');
    await disposeRig(rig);
  });

  rawTest('G：信封形状锁——夹具会话事件被真宿主投影/折叠按原样消费（data.turn／data.operation）', async () => {
    // 严格锚点（防夹具退回顶层字段的假形状、也防本行读法偏离宿主坐标）：用真
    // dsh-agent-loop 的 turnBoundary 投影与真 dsh-goal 的 foldGoal 直接消费
    // envelope() 产物——载荷摆错层（顶层 vs event.data）时真模块读不到，必红。
    const events = [];
    const change = (operation, goal, extra = {}) => ({
      kind: 'goal/change', version: goalHostModule.GOAL_CHANGE_VERSION,
      operation, goal, roundsStarted: 0, createdAt: 5, updatedAt: 5, ...extra
    });
    envelope(events, 'goal/change', change('create',
      { id: 'goal-1', revision: 1, objective: 'o', phase: 'active', maxGoalRounds: 10 }));
    envelope(events, 'goal/change', change('pause',
      { id: 'goal-1', revision: 2, objective: 'o', phase: 'paused', maxGoalRounds: 10 }, { updatedAt: 6 }));
    envelope(events, 'turn/start', { turn: 2 });
    envelope(events, 'step/start', { turn: 2, step: 1 });
    // ① 真 turnBoundary 投影：turn/start 读 event.data.turn（dsh-agent-loop
    //    :1388），回合/步骤边界各记自身 seq。
    const boundaryDef = agentLoopModule.turnBoundaryProjectionDefinition;
    let state = boundaryDef.init();
    for (const event of events) state = boundaryDef.apply(state, event);
    assert.equal(state.openTurnStartSeq, 2, '真投影把 turn/start 的 seq 记为回合起点');
    assert.equal(state.lastTurn, 2, '真投影从 event.data.turn 读回合号（夹具顶层 turn 必红）');
    assert.equal(state.lastStepStartSeq, 3, '真投影把 step/start 的 seq 记为步骤起点');
    // ② 真 goal 折叠：goal/change 载荷在 event.data（dsh-goal :267
    //    decodeGoalChange），经 create→pause 全链校验。
    const folded = goalHostModule.foldGoal(events);
    assert.equal(folded.goal?.id, 'goal-1', '真折叠从 event.data 解码 goal/change（夹具顶层载荷必红）');
    assert.equal(folded.goal?.phase, 'paused', '真折叠按 data.operation 走 create→pause');
    assert.deepEqual(folded.lastRef, { id: 'goal-1', revision: 2 }, '真折叠读到暂停后的修订');
  });

  rawTest('G3：自拒面——仍武装／阻塞／完成／轮次尽 → notResumable（分键不冒充）', async () => {
    for (const [label, goal] of [
      ['仍武装（自动续轮启用）', { id: 'goal-1', revision: 3, phase: 'active', activation: 'armed', roundsStarted: 1, maxGoalRounds: 10 }],
      ['已阻塞', { id: 'goal-1', revision: 3, phase: 'blocked', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 }],
      ['已完成', { id: 'goal-1', revision: 3, phase: 'complete', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 }],
      ['轮次已用尽', { id: 'goal-1', revision: 3, phase: 'paused', activation: 'disarmed', roundsStarted: 10, maxGoalRounds: 10 }]
    ]) {
      const rig = await armedRig({ initialGoal: goal });
      const tool = simulateStep(rig);
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        /not resumable|不在可继续状态/,
        `${label} → error.goal.notResumable`
      );
      await disposeRig(rig);
    }
  });

  rawTest('G7：修订冲突与目标不符 → staleRevision（ABA：同 id 不同修订不自动采纳）', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig);
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 2 }, { agent: rig.agentObj }),
      /does not match the current goal|与当前目标不一致/,
      '修订落后 → error.goal.staleRevision'
    );
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-other', revision: 3 }, { agent: rig.agentObj }),
      /does not match the current goal|与当前目标不一致/,
      '目标 ID 不符 → error.goal.staleRevision'
    );
    await disposeRig(rig);
  });

  rawTest('G7：陈旧请求——旧代际闭包／未绑定步骤 → authorizationInvalid', async () => {
    const rig = await armedRig();
    const oldTool = simulateStep(rig);
    // 翻新装配：撤旧挂新，旧工具闭包的代际失配。
    G.disposeEntry(G.agentEntries.get('agent-1'));
    await G.revalidateAll(rig.rowFiber.ctx);
    await flush();
    assert.ok(rig.agentTool() !== undefined && rig.agentTool() !== oldTool, '前置：翻新后的新工具对象');
    await assert.rejects(
      () => oldTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /could not be verified|无法确认当前目标继续授权/,
      '旧代际闭包 → error.goal.authorizationInvalid'
    );
    // 新工具但步骤未绑定（无组稿/无 pre-step）→ 拒绝。
    const freshTool = rig.agentTool();
    await assert.rejects(
      () => freshTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /could not be verified|无法确认当前目标继续授权/,
      '未绑定步骤的调用 → error.goal.authorizationInvalid'
    );
    await disposeRig(rig);
  });

  rawTest('G4：写前窗口置检——goal/change 落日志前复核不过 → 写入被阻断（零外部可观察状态）', async () => {
    const rig = await armedRig();
    // 注入翻转 resume：进入 resume 后先把授权关掉，再走窗口派发——置检监听者
    // 必须抛错阻断，且 log.push 不执行（写入线性点在 dispatch 之后）。
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    const original = rig.goalImpl.resume;
    rig.goalImpl.resume = (agent, ref) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: false } }));
      try {
        return original(agent, ref);
      } finally {
        seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
      }
    };
    const tool = simulateStep(rig);
    const before = rig.sessionEvents.length;
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /could not be verified|无法确认当前目标继续授权/,
      '窗口复核（授权翻转）失败 → error.goal.authorizationInvalid'
    );
    assert.equal(rig.sessionEvents.length, before, '写入被阻断：goal/change 不得进会话日志');
    await disposeRig(rig);
  });

  rawTest('G5：组合安全清单——internal/dispatch 出现清单外监听者 → 撤装；撤下后恢复', async () => {
    const rig = await armedRig();
    assert.ok(rig.agentTool() !== undefined, '前置：装配在场');
    // 清单外监听者：挂在根 ctx（非 Agent ctx）的非 global 监听——宿主终局栅栏
    // 的既定形态是 global＋Agent ctx，两者都不满足即不可证安全。
    const disposeSpy = rig.root.on('internal/dispatch', () => {});
    await G.revalidateAll(rig.rowFiber.ctx);
    await flush();
    assert.ok(rig.agentTool() === undefined, '清单外监听者在场 → 组合不可证安全 → 撤下装配');
    disposeSpy();
    await G.revalidateAll(rig.rowFiber.ctx);
    await flush();
    assert.ok(rig.agentTool() !== undefined, '清单恢复（监听者撤下）→ 重新装配');
    await disposeRig(rig);
  });

  rawTest('G6：授权状态机——快照缺席＝unknown；降级＝unknown；开关翻转撤装；关闭零可见', async () => {
    const rig = await makeRig();
    assert.equal(G.readGoalAuthorization().status, 'unknown', '快照缺席 → unknown（不让旧真值接管）');
    await rig.authorize(true);
    assert.ok(rig.agentTool() !== undefined, '开启 → 装配');
    settingsModule.seedDegraded('test degraded');
    assert.equal(G.readGoalAuthorization().status, 'unknown', '降级在场 → unknown');
    settingsModule.clearDegraded();
    await rig.authorize(false);
    assert.ok(rig.agentTool() === undefined, '关闭 → 工具零可见');
    assert.ok(!rig.promptSections.has(G.GOAL_SECTION_NAME), '指引段随撤');
    assert.ok(!rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '守卫变量随撤');
    await disposeRig(rig);
  });

  rawTest('G6：写前授权末读——快照缺席时的调用 → authorizationInvalid（不回退默认值放行）', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig);
    settingsModule.clearSnapshot();
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /could not be verified|无法确认当前目标继续授权/,
      '执行时刻授权不可确认 → 拒绝'
    );
    await disposeRig(rig);
  });

  // ── 开关撤销在途窗口（盲测 cand-021-20261121 goal-blindtest 缺陷 1 回归）──
  // 宿主时序（dsh-config-editor edit）：候选过 internal/config waterfall 在
  // 原子写盘**之前**——写盘＋和解期间活 Ref 与快照都还是旧值（观察 >9 秒），
  // 在途候选登记是进程内最早的「用户已提交关闭」信号。
  rawTest('G6：开关撤销在途窗口——关闭已提交、快照未刷新时旧调用拒绝＋零写入', async () => {
    const rig = await armedRig();                       // 快照 ON、装配就绪（ON 期组稿）
    const liveValues = { agentManageGoal: true };       // 活 Ref 仍旧值（宿主未提交生效）
    const attachment = settingsModule.attachSnapshotSource(rig.root, { settings: { get: () => liveValues } });
    try {
      const tool = simulateStep(rig);                   // ON 期组稿 → pre-step 绑定
      // 用户提交关闭：编辑进入宿主提交链（internal/config 候选，写盘前）。
      rig.root.waterfall(
        { runtime: { name: 'dsh-async-tools' } }, 'internal/config',
        { settings: { agentManageGoal: false } }, () => {}
      );
      assert.equal(settingsModule.readPendingAgentManageGoal(), false, '在途关闭候选已登记');
      assert.equal(rig.G.readGoalAuthorization().status, 'unknown', '在途翻转＝授权不可确认（旧真值不冒充确认值）');
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        /could not be verified|无法确认当前目标继续授权/,
        '关闭提交后的在途旧调用 → 写前末读拒绝'
      );
      const after = rig.goalImpl.get();
      assert.equal(after.revision, 3, '零写入：目标修订不变');
      assert.equal(after.phase, 'paused', '零写入：目标相位不变');
      assert.ok(!rig.sessionEvents.some((e) => e.type === 'goal/change' && e.data?.operation === 'resume'),
        '零写入：无 resume 事件入日志');
      // 链中候选回到陈旧快照值（off→on 净回摆，快照自始为 ON）→ 链**不撤销**：
      // 提交链上被跳过的中间翻转（off 已提交）不因净空转重开写入窗（盲测 RT2-C）。
      rig.root.waterfall(
        { runtime: { name: 'dsh-async-tools' } }, 'internal/config',
        { settings: { agentManageGoal: true } }, () => {}
      );
      assert.equal(settingsModule.readPendingAgentManageGoal(), true, '链中候选只更新值（净回摆不撤销链）');
      assert.equal(rig.G.readGoalAuthorization().status, 'unknown', '链未提交生效 → 控制器仍不可确认');
      // 编辑提交生效（活值与快照一起翻）→ disabled；提交生效终止链（不再 unknown）。
      liveValues.agentManageGoal = false;
      await rig.authorize(false);
      assert.equal(settingsModule.readPendingAgentManageGoal(), undefined, '提交生效后候选链终止');
      assert.equal(rig.G.readGoalAuthorization().status, 'disabled', '关闭提交生效＝disabled（活值直读）');
    } finally {
      attachment.dispose();
      await disposeRig(rig);
    }
  });

  rawTest('G6：活配置现值直读——快照滞后于活 Ref 时以现值为准；非法现值＝不可确认；活源缺席回退快照', async () => {
    const rig = await armedRig();                       // 快照 ON
    const liveValues = { agentManageGoal: false };      // 宿主已提交生效为关闭、快照更新滞后
    settingsModule.registerLiveConfigSource({ settings: { get: () => liveValues } });
    try {
      assert.equal(rig.G.readGoalAuthorization().status, 'disabled', '现值优先于滞后快照（盲测缺陷 1 的提交生效后半窗）');
      // 反向：快照 OFF、活值 ON → enabled（重开已提交生效的事实不被旧快照压制）。
      const { seedSnapshot, snapshotFromConfig } = settingsModule;
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: false } }));
      liveValues.agentManageGoal = true;
      assert.equal(rig.G.readGoalAuthorization().status, 'enabled', '重开提交生效 → enabled（现值优先）');
      // 非法现值（物化抛错）＝不可确认——不回退缓存快照放行。
      liveValues.maxWaitMs = 1e12;
      assert.equal(settingsModule.readLiveSettings().ok, false, '前置：活现值物化失败');
      assert.equal(rig.G.readGoalAuthorization().status, 'unknown', '非法现值＝不可确认');
      delete liveValues.maxWaitMs;
      // 活源缺席 → 回退缓存快照口径（既有语义）。
      settingsModule.registerLiveConfigSource(undefined);
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
      assert.equal(rig.G.readGoalAuthorization().status, 'enabled', '活源缺席 → 回退快照');
    } finally {
      settingsModule.registerLiveConfigSource(undefined);
      await disposeRig(rig);
    }
  });

  rawTest('G6：在途翻开对称面——off→on 候选同样不可确认（盲测 R5/R6 变体的机制锚）', async () => {
    const rig = await makeRig();
    await rig.authorize(false);                         // 生效 OFF、零装配
    const attachment = settingsModule.attachSnapshotSource(rig.root, { settings: { get: () => ({ agentManageGoal: false }) } });
    try {
      rig.root.waterfall(
        { runtime: { name: 'dsh-async-tools' } }, 'internal/config',
        { settings: { agentManageGoal: true } }, () => {}
      );
      assert.equal(settingsModule.readPendingAgentManageGoal(), true, '在途翻开候选登记');
      assert.equal(rig.G.readGoalAuthorization().status, 'unknown',
        '翻开在途＝不可确认——不因旧 OFF 快照冒充、也不提前放行（关→开后旧授权不复活）');
    } finally {
      attachment.dispose();
      await disposeRig(rig);
    }
  });

  // 盲测 RT2-C：off→on 两次 CAS 提交都回读确认、loader 未及
  // 提交生效（净空转）时，旧调用仍写入。真机定位：第二轮候选恰好等于**陈旧快照**值，
  // 第一轮「候选==生效值即撤销」规则把关闭链错撤销 → 写前末读回退陈旧 enabled。
  // 链修复锚：链中候选只更新值；唯一终止点＝宿主提交生效。
  rawTest('G6-RT2C：off→on 净回摆——快照始终 ON、无提交生效，关闭前组稿的旧调用仍拒绝＋零写入', async () => {
    const rig = await armedRig();                       // 快照 ON、装配就绪（ON 期组稿）
    const liveValues = { agentManageGoal: true };       // 活 Ref 全程未提交生效（净空转）
    const attachment = settingsModule.attachSnapshotSource(rig.root, { settings: { get: () => liveValues } });
    try {
      const tool = simulateStep(rig);                   // ON 期组稿 → pre-step 绑定
      // 用户提交关闭（候选 #1，写盘前）→ 链开启。
      rig.root.waterfall(
        { runtime: { name: 'dsh-async-tools' } }, 'internal/config',
        { settings: { agentManageGoal: false } }, () => {}
      );
      assert.equal(settingsModule.readPendingAgentManageGoal(), false, '在途关闭候选登记');
      // 用户随即提交重开（候选 #2，loader 一次都未提交生效）→ 链继续、只更新值。
      rig.root.waterfall(
        { runtime: { name: 'dsh-async-tools' } }, 'internal/config',
        { settings: { agentManageGoal: true } }, () => {}
      );
      assert.equal(settingsModule.readPendingAgentManageGoal(), true, '链中候选只更新值（不与陈旧快照比较撤销）');
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        /could not be verified|无法确认当前目标继续授权/,
        '净回摆窗内的旧调用 → 写前末读拒绝（中间已提交的关闭不放行）'
      );
      const after = rig.goalImpl.get();
      assert.equal(after.revision, 3, '零写入：目标修订不变');
      assert.equal(after.phase, 'paused', '零写入：目标相位不变');
      assert.ok(!rig.sessionEvents.some((e) => e.type === 'goal/change' && e.data?.operation === 'resume'),
        '零写入：无 resume 事件入日志');
      // 净空转后提交生效（快照重播 ON、活值本就 ON）→ 链终止，恢复确认 enabled。
      const { seedSnapshot, snapshotFromConfig } = settingsModule;
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
      assert.equal(settingsModule.readPendingAgentManageGoal(), undefined, '净空转提交生效 → 链终止');
      assert.equal(rig.G.readGoalAuthorization().status, 'enabled', '提交生效后恢复确认（此后组稿按现值）');
    } finally {
      attachment.dispose();
      await disposeRig(rig);
    }
  });

  rawTest('G6/PTC：嵌套调用（exec.parent 在场）→ combinationUnsupported（宿主拒绝点之二）', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig);
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 },
        { agent: rig.agentObj, parent: { id: 'outer-call' } }),
      /cannot be proven safe|无法证明目标写入安全/,
      'PTC 嵌套 token 调用 → error.goal.combinationUnsupported'
    );
    await disposeRig(rig);
  });

  rawTest('G7：参数形状拒绝——未知键／空白 ID／非正整数修订 → 各自分键', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig);
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3, force: true }, { agent: rig.agentObj }),
      /unsupported argument|不支持的参数/,
      '未知参数键 → error.goal.unsupportedArgs（根对象显式拒绝）'
    );
    // action 复验（防御纵深）分两层：schema 枚举在 wrapper 层先拒（ToolArgsError）；
    // 工具体自身的复验不经 wrapper，直调 executeResume 钉住「不依赖 schema 层成立」。
    await assert.rejects(
      () => tool.execute({ action: 'pause', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      (error) => error?.name === 'ToolArgsError',
      'schema 层：action 非 resume 在参数枚举层被拒（wrapper 路径）'
    );
    const resumeEntry = G.agentEntries.get('agent-1');
    assert.ok(resumeEntry !== undefined, '前置：装配登记在场');
    await assert.rejects(
      () => G.executeResume(rig.rowFiber.ctx, resumeEntry, resumeEntry.generation,
        { action: 'pause', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      (error) => error instanceof G.GoalToolError && error.key === 'error.goal.unsupportedArgs',
      '工具体复验：action 非 resume → error.goal.unsupportedArgs（同键，防御纵深）'
    );
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: ' ', revision: 3 }, { agent: rig.agentObj }),
      /exact non-empty goal id|非空精确目标 ID/,
      '空白 goal_id → error.goal.invalidGoalId'
    );
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 0 }, { agent: rig.agentObj }),
      /exact positive integer revision|精确正整数修订/,
      '非正整数修订 → error.goal.invalidRevision'
    );
    await disposeRig(rig);
  });

  rawTest('G：词典两语——目标继续族全部键两档在场且四条拒绝原文锚定设计 §3.7.2', async () => {
    const keys = [
      'goal.continuation', 'tool.goal.description',
      'param.goal.action', 'param.goal.goal_id', 'param.goal.revision',
      'error.goal.notResumable', 'error.goal.noNewTurn',
      'error.goal.authorizationInvalid', 'error.goal.combinationUnsupported',
      'error.goal.staleRevision', 'error.goal.transitionRejected',
      'error.goal.serviceUnavailable', 'error.goal.invalidGoalId',
      'error.goal.invalidRevision', 'error.goal.unsupportedArgs',
      'goal.error.unconfirmed',
      'render.goal.resumed', 'note.goal.resumed'
    ];
    for (const key of keys) {
      assert.ok(typeof textModule.t('en', key) === 'string' && textModule.t('en', key).length > 0, `en 档缺 ${key}`);
      assert.ok(typeof textModule.t('zh', key) === 'string' && textModule.t('zh', key).length > 0, `zh 档缺 ${key}`);
    }
    assert.equal(textModule.t('zh', 'error.goal.notResumable'),
      '当前目标不在可继续状态（仍启用自动续轮、已阻塞、已完成或轮次已用尽）；未继续目标。');
    assert.equal(textModule.t('en', 'error.goal.noNewTurn'),
      'The original session has not entered a new turn since the goal stopped; no goal was resumed.');
    assert.equal(textModule.t('en', 'error.goal.authorizationInvalid'),
      'Current goal continuation authorization could not be verified. No goal was resumed. Check settings or use DSH’s built-in goal controls.');
    assert.equal(textModule.t('zh', 'error.goal.combinationUnsupported'),
      '当前宿主组合无法证明目标写入安全；本次调用未写入目标。请使用 DSH 原有目标入口。');
    // goal.error.unconfirmed：022 线已核准原文逐字移植（本线本轮唯一新增键）。
    assert.equal(textModule.t('zh', 'goal.error.unconfirmed'),
      '目标写入结果未确认；以 get_goal 核实当前状态，不自动重试。');
    assert.equal(textModule.t('en', 'goal.error.unconfirmed'),
      'The goal write is unconfirmed; verify the current state with get_goal and do not auto-retry.');
  });

  rawTest('G：接线行分派——toolName=async_goal 不注册全局工具；goal 状态流三档', async () => {
    const rig = await makeRig();
    assert.equal(rig.registered.get('async_goal'), undefined, '授权关闭时零工具登记');
    assert.equal(rig.toolRuntime.view().tools.length, 3, '接线行自身不得注册全局工具');
    // 状态流读行上既有实例（行装配 effect 已建；同 ctx 二次 provide 会撞名）。
    const service = rig.rowFiber.ctx.get(G.GOAL_SERVICE_KEY, false);
    assert.ok(service !== undefined, '目标继续状态流服务必须在行装载时在场');
    assert.equal((await service.state()).status, 'unknown', '快照缺席 → 状态流 unknown 档');
    await rig.authorize(true);
    assert.equal((await service.state()).status, 'enabled', '开启 → enabled 档');
    await rig.authorize(false);
    assert.equal((await service.state()).status, 'disabled', '关闭 → disabled 档');
    await disposeRig(rig);
  });

  // ── G22（GOAL-RESULT-UNKNOWN，022 同构改造腿）：宿主抛错默认结果未知 ──
  // 确定拒绝只认本包写前核对；宿主 resume 抛错（含 GoalError 同类同码）一律
  // 结果未知（goal.error.unconfirmed，022 线已核准原文逐字移植）。
  rawTest('G22：写前自拒 resume 零进入；宿主提交前／后抛错零／一次提交均报未知；同码错误不再分类；窗口拒绝只认私有来源；无第二次自动尝试', async () => {
    // ① 写前自拒（本包核对：修订不符）＝确定拒绝，resume 零进入。
    const rigA = await armedRig();
    let callsA = 0;
    const origA = rigA.goalImpl.resume;
    rigA.goalImpl.resume = (agent, ref) => { callsA += 1; return origA(agent, ref); };
    const toolA = simulateStep(rigA);
    await assert.rejects(
      () => toolA.execute({ action: 'resume', goal_id: 'goal-1', revision: 2 }, { agent: rigA.agentObj }),
      /does not match the current goal|与当前目标不一致/,
      '写前自拒（自有核对）→ 确定拒绝 staleRevision'
    );
    assert.equal(callsA, 0, '写前自拒：resume 零进入、零提交');
    await disposeRig(rigA);

    // ②③④ 逐档（en/zh）真调用并**逐字**断言 goal.error.unconfirmed 对应语
    // 原文（含 get_goal 提示）——不依赖 OR regex 或默认语言档。
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    const UNCONFIRMED_TEXT = {
      en: 'The goal write is unconfirmed; verify the current state with get_goal and do not auto-retry.',
      zh: '目标写入结果未确认；以 get_goal 核实当前状态，不自动重试。'
    };
    const setLang = (rig, lang) => {
      // settings 子树字段解析后平铺到快照根（agentLang 与 agentManageGoal 同层）。
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true, agentLang: lang } }));
    };
    const expectUnconfirmedVerbatim = async (tool, rig, label) => {
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT.en || String(error?.message ?? '') === UNCONFIRMED_TEXT.zh,
        `${label}：结果未知文案必须是 goal.error.unconfirmed 两语原文之一`
      );
    };

    // ② 宿主提交前抛错（进入 resume、事件未入账）→ 零提交、结果未知。
    const rigB = await armedRig();
    let enteredB = 0;
    rigB.goalImpl.resume = () => {
      enteredB += 1;
      const error = new Error('host transition failed');
      error.code = 'GOAL_INVALID_TRANSITION';
      throw error;
    };
    const toolB = simulateStep(rigB);
    const beforeB = rigB.sessionEvents.length;
    for (const lang of ['en', 'zh']) {
      setLang(rigB, lang);
      await assert.rejects(
        () => toolB.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rigB.agentObj }),
        (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT[lang],
        `② 宿主提交前抛错（${lang}）→ 逐字断言 goal.error.unconfirmed（不按宿主 code/消息分类，含 get_goal 提示）`
      );
    }
    assert.equal(enteredB, 2, '每语档恰一次 resume、无第二次自动尝试（不自动重试、不换修订再试）');
    assert.equal(rigB.sessionEvents.length, beforeB, '零提交：无 goal/change 入日志');
    await disposeRig(rigB);

    // ③ 宿主提交后观察者抛错（事件已入账）→ 一次提交、仍报结果未知。
    // 逐档各自用新夹具（提交会把目标转成 active/armed，同夹具续跑会落入
    // 写前 notResumable 而不是未知路径）。
    for (const lang of ['en', 'zh']) {
      const rigC = await armedRig();
      const origC = rigC.goalImpl.resume;
      let commitsC = 0;
      rigC.goalImpl.resume = (agent, ref) => {
        const value = origC(agent, ref); // 夹具：事件在此入账（真宿主 :867 append → :879 emit）
        commitsC += 1;
        throw new Error('observer threw after commit');
      };
      const toolC = simulateStep(rigC);
      const beforeC = rigC.sessionEvents.length;
      setLang(rigC, lang);
      await assert.rejects(
        () => toolC.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rigC.agentObj }),
        (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT[lang],
        `③ 提交后抛错（${lang}，写入可能已入账）→ 逐字断言 goal.error.unconfirmed（含 get_goal 提示）`
      );
      assert.equal(commitsC, 1, '③ 一次提交（事件已入账）、不重试');
      assert.equal(rigC.sessionEvents.length, beforeC + 1,
        '③ 已入账但回执未知形态：goal/change 恰一条入日志（提交事件数核对）');
      assert.equal(rigC.sessionEvents[rigC.sessionEvents.length - 1]?.data?.goal?.revision, 4,
        '③ 宿主修订已前进（修订+1），本包仍按未知申报、不换修订重试');
      await disposeRig(rigC);
    }

    // ④ 宿主同码错误不再分类为确定拒绝：写前已核对一致、宿主仍抛
    //    GOAL_STALE_REVISION → 结果未知（旧 mapResumeError 按码分类已废）。
    const rigD = await armedRig();
    rigD.goalImpl.resume = () => {
      const error = new Error('stale revision');
      error.code = 'GOAL_STALE_REVISION';
      throw error;
    };
    const toolD = simulateStep(rigD);
    for (const lang of ['en', 'zh']) {
      setLang(rigD, lang);
      await assert.rejects(
        () => toolD.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rigD.agentObj }),
        (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT[lang],
        `④ 宿主同码错误（${lang}）→ 逐字断言 goal.error.unconfirmed（不推断是否写入）`
      );
    }
    await disposeRig(rigD);

    // ⑤ 同码冒用不自证：宿主／第三方抛同码 ASYNC_TOOLS_GOAL_WINDOW 的普通
    //    Error（非本次登记中的错误对象）→ 不认确定拒绝，按结果未知申报。
    const rigE = await armedRig();
    rigE.goalImpl.resume = () => {
      const error = new Error('goal write window check failed (forged)');
      error.code = 'ASYNC_TOOLS_GOAL_WINDOW';
      throw error;
    };
    const toolE = simulateStep(rigE);
    await expectUnconfirmedVerbatim(toolE, rigE, '⑤ 同码普通 Error');
    await assert.rejects(
      () => toolE.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rigE.agentObj }),
      (error) => !/could not be verified|无法确认当前目标继续授权/.test(String(error?.message ?? '')),
      '⑤ 同码普通 Error → 不冒作写前确定拒绝（authorizationInvalid 文案缺席）'
    );
    await disposeRig(rigE);

    // ⑥ 诊断访问可抛：code／message getter 抛错的错误对象 → 判读不逸出，
    //    仍按结果未知申报（判读根本不读抛出对象的任何属性）。
    const rigF = await armedRig();
    rigF.goalImpl.resume = () => {
      throw Object.create(Error.prototype, {
        code: { get() { throw new Error('code getter threw'); } },
        message: { get() { throw new Error('message getter threw'); } }
      });
    };
    const toolF = simulateStep(rigF);
    await expectUnconfirmedVerbatim(toolF, rigF, '⑥ code/message getter 抛错');
    await disposeRig(rigF);

    // ⑦ 标记属性伪造不自证：Proxy 对一切 symbol 键返回 true（无需知道本包
    //    用什么 Symbol 即可伪造「携带标记」的假象）→ 判读不读属性，归未知。
    const rigG = await armedRig();
    rigG.goalImpl.resume = () => {
      throw new Proxy(new Error('after commit'), {
        get(target, key) { return typeof key === 'symbol' ? true : Reflect.get(target, key); }
      });
    };
    const toolG = simulateStep(rigG);
    await assert.rejects(
      () => toolG.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rigG.agentObj }),
      (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT.en,
      '⑦ 伪造 symbol 标记的 Proxy → 结果未知（对象同一性判别不受属性伪造影响）'
    );
    await disposeRig(rigG);

    // ⑧ 跨次重抛不自证：先以真实窗口置检失败取得本包抛出的错误对象（首次
    //    按对象同一性判确定拒绝），再在新一次写入中重抛同一对象 → 与本次
    //    登记不同一（且用后已清空），归结果未知。
    const rigH = await armedRig();
    const originalH = rigH.goalImpl.resume;
    let captured;
    rigH.goalImpl.resume = (agent, ref) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: false } }));
      try {
        return originalH(agent, ref);
      } catch (error) {
        captured = error;
        throw error;
      } finally {
        seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
      }
    };
    const toolH = simulateStep(rigH);
    const beforeH = rigH.sessionEvents.length;
    // 夹具的 resume 在窗口派发**之前**就已推进内存 goalState（真宿主在
    // log.push 才落账，插件以 goals.get 的实读为准）：捕获后冻结回旧视图，
    // 使第二次调用仍走「写前核对通过 → resume 抛错」的未知路径。
    const frozenGoal = { ...rigH.goalImpl.get() };
    await assert.rejects(
      () => toolH.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rigH.agentObj }),
      /could not be verified|无法确认当前目标继续授权/,
      '⑧ 前置：真实窗口置检失败（授权翻转）→ 首次按对象同一性判确定拒绝'
    );
    assert.ok(captured !== undefined, '⑧ 前置：已捕获本包窗口错误对象');
    assert.equal(rigH.sessionEvents.length, beforeH, '⑧ 前置：窗口阻断零提交');
    rigH.goalImpl.get = () => frozenGoal;
    rigH.goalImpl.resume = () => { throw captured; };
    await assert.rejects(
      () => toolH.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rigH.agentObj }),
      (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT.en,
      '⑧ 跨次重抛同一已打标错误对象（新一次写入）→ 结果未知，不复用旧出处'
    );
    await disposeRig(rigH);
  });

  rawTest('G22：坏回执各形态→结果未知；回执快照每字段只读一次（变值 getter 无从出界）', async () => {
    // 坏回执形态：非对象／null／数组／字段缺失／类型错／枚举外／读属性抛错。
    const badShapes = [
      undefined,
      null,
      'goal-1',
      42,
      [],
      {},
      { id: 'goal-1', revision: 3, phase: 'active', activation: 'armed', roundsStarted: 1, maxGoalRounds: 'ten' },
      { id: 'goal-1', revision: 3.5, phase: 'active', activation: 'armed', roundsStarted: 1 },
      { id: 'goal-1', revision: 3, phase: 'running', activation: 'armed', roundsStarted: 1 },
      { id: 'goal-1', revision: 3, phase: 'active', activation: 'live', roundsStarted: 1 },
      { id: 'goal-1', revision: 3, phase: 'active', activation: 'armed', roundsStarted: 1.5 },
      new Proxy({ id: 'goal-1', revision: 3, phase: 'active', activation: 'armed', roundsStarted: 1 }, {
        get(target, key) {
          if (key === 'activation') throw new Error('getter trap');
          return target[key];
        }
      })
    ];
    const rig = await armedRig();
    const tool = simulateStep(rig);
    let calls = 0;
    for (const shape of badShapes) {
      rig.goalImpl.resume = () => { calls += 1; return shape; };
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        (error) => /unconfirmed|未确认/.test(String(error?.message ?? ''))
          && /get_goal/.test(String(error?.message ?? '')),
        `坏回执（${String(Object.prototype.toString.call(shape))}）→ 写入结果未知（带 get_goal 复查提示）`
      );
    }
    assert.equal(calls, badShapes.length, '每形态恰一次 resume、零自动重试');
    // 变值 getter 只读一次：每个字段恰读一次，首读值即校验值即返回值。
    const reads = new Map();
    const view = {};
    for (const [key, value] of Object.entries({
      id: 'goal-1', revision: 4, phase: 'active', activation: 'armed',
      roundsStarted: 1, maxGoalRounds: 10
    })) {
      Object.defineProperty(view, key, {
        enumerable: true,
        get() { reads.set(key, (reads.get(key) ?? 0) + 1); return value; }
      });
    }
    rig.goalImpl.resume = () => view;
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    assert.equal(value.status, 'completed');
    assert.equal(value.goal_id, 'goal-1');
    assert.equal(value.revision, 4);
    assert.equal(value.phase, 'active');
    assert.equal(value.activation, 'armed');
    assert.equal(value.rounds_started, 1);
    assert.equal(value.max_goal_rounds, 10);
    for (const key of ['id', 'revision', 'phase', 'activation', 'roundsStarted', 'maxGoalRounds']) {
      assert.equal(reads.get(key), 1, `回执字段 ${key} 只读一次（快照成纯值）`);
    }
    // 第二读变坏：getter 首读返回正常值、再读抛错或变值——快照只读一次，
    // 判读与组装吃同一份首读值，坏值无从进入返回。
    const flaky = {};
    let flakyReads = 0;
    for (const [key, value] of Object.entries({
      id: 'goal-1', revision: 4, phase: 'active', activation: 'armed',
      roundsStarted: 1, maxGoalRounds: 10
    })) {
      Object.defineProperty(flaky, key, {
        enumerable: true,
        get() {
          if (key === 'activation') {
            flakyReads += 1;
            if (flakyReads > 1) throw new Error('second read throws');
            return value;
          }
          return value;
        }
      });
    }
    rig.goalImpl.resume = () => flaky;
    const flakyValue = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    assert.equal(flakyValue.activation, 'armed', '第二读变坏的 getter：首读值即返回值');
    assert.equal(flakyReads, 1, '变坏 getter 仍只读一次（第二次读取从未发生）');
    await disposeRig(rig);
  });

  // ── G-CHILD（GOAL-CHILD-021）：组稿前排除非顶层 Agent（设计 §3.7.1 顶层判定）──
  // 夹具的第二个 Agent 在册、资格链各判据对它与对根 Agent 相同；只有宿主根名册
  // agents.roots() 把它与顶层 Agent 区分开。
  rawTest('G-CHILD（GOAL-CHILD-021）：非顶层 Agent 组稿前排除——agent/created 与全量复验两项补挂通道零登记（对照：只加进根名册即装配）、直达执行体两腿零写、已装配并获准入后移出根名册的调用拒绝且零写、装配后移出根名册组稿即撤下、资格判定让出期间移出根名册不登记、原生三工具与原生继续不受影响、停供零注册、根名册不可读不登记、同 ID 换对象先撤旧条目再登记新条目', async () => {
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    /** 用完即卸载夹具：断言失败时也不把在册的行与装配留给后续用例。 */
    const using = async (rig, run) => {
      try { await run(rig); } finally { await disposeRig(rig); }
    };
    /** 三项登记调用数相对基线的增量。 */
    const registrationDelta = (rig, baseline) => ({
      tool: rig.registrations.tool - baseline.tool,
      section: rig.registrations.section - baseline.section,
      variable: rig.registrations.variable - baseline.variable
    });
    const NOTHING = { tool: 0, section: 0, variable: 0 };
    /** 记录资格判定读过哪些 Agent 作用域的组合目录（inspectCompositions）。 */
    const traceQualification = (rig) => {
      const seen = [];
      const original = rig.agentPresets.inspectCompositions;
      rig.agentPresets.inspectCompositions = (ctx) => {
        seen.push(scopeModule.scopeOf(ctx));
        return original(ctx);
      };
      return seen;
    };

    // ① 三项零登记（agent/created 通道）；全量复验通道结果相同。
    await using(await armedRig(), async (rig) => {
      const baseline = { ...rig.registrations };
      const qualified = traceQualification(rig);
      rig.root.emit('agent/created', { agent: rig.childObj, source: 'child' });
      await flush();
      assert.equal(G.agentEntries.has(rig.childObj.id), false, '子 Agent 没有装配条目');
      assert.deepEqual(registrationDelta(rig, baseline), NOTHING, '子 Agent 的工具、指引段、守卫变量三项都不登记');
      assert.equal(qualified.includes(rig.childKey), false, '子 Agent 不进入资格判定（不触发安装锚导入与注册表扫描）');
      rig.agents.list = () => [rig.agentObj, rig.childObj];
      await G.revalidateAll(rig.rowFiber.ctx);
      await flush();
      assert.equal(G.agentEntries.has(rig.childObj.id), false, '全量复验同样不给子 Agent 装配');
      assert.deepEqual(registrationDelta(rig, baseline), NOTHING, '全量复验通道三项零登记');
      assert.equal(qualified.includes(rig.childKey), false, '全量复验同样不让子 Agent 进入资格判定');
      // 对照：只把子 Agent 加进根名册，其余不变——同一发布与等待之后它进入资格
      // 判定并被装配，证明上面的排除只来自顶层判据。
      rig.agents.roots = () => [rig.agentObj, rig.childObj];
      rig.root.emit('agent/created', { agent: rig.childObj, source: 'child' });
      await flush();
      const childEntry = G.agentEntries.get(rig.childObj.id);
      assert.ok(childEntry !== undefined && childEntry.agent === rig.childObj,
        '对照：在根名册中的 Agent 经同一通道被装配');
      assert.equal(qualified.includes(rig.childKey), true, '对照：在根名册中的 Agent 进入资格判定');
    });

    // ② 实际尝试零写（直达执行体，做法同 G-SUPPLY 的残留执行）：当前发起者是
    //    根 Agent；当前发起者设为子 Agent 但根名册不含它。
    // ③ 原生不受影响：当前发起者是子 Agent 时，三个原生目标工具仍在名册，原生
    //    继续照常写入并入账，本行置检监听不抛错。发起者由本步自设，不沿用 ②
    //    留下的设置。
    await using(await armedRig(), async (rig) => {
      const resumeCalls = [];
      const originalResume = rig.goalImpl.resume;
      rig.goalImpl.resume = (...callArgs) => { resumeCalls.push(callArgs); return originalResume(...callArgs); };
      const goalBefore = rig.goalImpl.get();
      const eventsBefore = rig.sessionEvents.length;
      const attempt = () => G.executeResume(rig.rowFiber.ctx, { agent: rig.childObj, generation: 1 }, 1,
        { action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.childObj });
      const authorizationInvalid = (error) => error instanceof G.GoalToolError
        && error.key === 'error.goal.authorizationInvalid';
      await assert.rejects(attempt, authorizationInvalid, '当前发起者是根 Agent：子 Agent 的调用按 authorizationInvalid 拒绝');
      rig.agents.currentInitiator = () => rig.childObj;
      await assert.rejects(attempt, authorizationInvalid, '当前发起者是子 Agent 但根名册不含它：同样拒绝');
      assert.equal(resumeCalls.length, 0, '两腿都零宿主 resume');
      assert.equal(rig.sessionEvents.length, eventsBefore, '会话事件数不变');
      assert.deepEqual(rig.goalImpl.get(), goalBefore, '目标状态不变');
      // ③ 自设发起者（与 ② 留下的值相同；本步不依赖前一步的设置）。
      rig.agents.currentInitiator = () => rig.childObj;
      for (const name of ['get_goal', 'create_goal', 'update_goal']) {
        assert.ok(rig.registered.get(name) !== undefined, `原生 ${name} 仍在名册`);
      }
      assert.doesNotThrow(() => rig.goalImpl.resume(rig.childObj, { id: 'goal-1', revision: 3 }),
        '原生继续不被本行置检阻断');
      assert.equal(rig.sessionEvents[rig.sessionEvents.length - 1]?.type, 'goal/change', '原生继续的 goal/change 入账');
    });

    // ④ 已装配条目到达执行入口（隔离顶层判据）：子 Agent 先在根名册中完成装配，
    //    走「组稿守卫 → pre-step 绑定」取得当步准入，随后移出根名册；调用经它
    //    已登记的工具定义发出——活体、发起者、条目与代际、准入、停止锚全部成立，
    //    拒绝只来自顶层判据，零宿主 resume。
    await using(await armedRig(), async (rig) => {
      const resumeCalls = [];
      const originalResume = rig.goalImpl.resume;
      rig.goalImpl.resume = (...callArgs) => { resumeCalls.push(callArgs); return originalResume(...callArgs); };
      const goalBefore = rig.goalImpl.get();
      rig.agents.roots = () => [rig.agentObj, rig.childObj];
      rig.root.emit('agent/created', { agent: rig.childObj, source: 'child' });
      await flush();
      const childEntry = G.agentEntries.get(rig.childObj.id);
      assert.ok(childEntry !== undefined && childEntry.agent === rig.childObj, '前置：子 Agent 在根名册中完成装配');
      const tool = rig.registered.get('async_goal');
      assert.equal(tool, childEntry.tool, '前置：名册里的 async_goal 是子 Agent 的已登记定义');
      // 子 Agent 自己的会话按 simulateStep 的 paused-before-turn 布局铺事件，再走守卫与 pre-step。
      const childEvents = rig.childObj.session.snapshotEvents();
      envelope(childEvents, 'goal/change', { operation: 'pause', goal: { id: 'goal-1', revision: 3, phase: 'paused' } });
      envelope(childEvents, 'turn/start', { turn: 2 });
      envelope(childEvents, 'step/start', { turn: 2, step: 1 });
      rig.boundary = { openTurnStartSeq: 1, lastStepStartSeq: 2 };
      const guard = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
      assert.equal(guard({ agent: rig.childObj }), undefined, '守卫变量回调返回 undefined');
      rig.root.waterfall(rig.root, 'agent/pre-step', { agent: rig.childObj, turn: 2, step: 1 }, () => {});
      assert.deepEqual(childEntry.admission.get('2:1'), { generation: childEntry.generation }, '前置：子 Agent 取得当步准入');
      // 移出根名册；此后不再求守卫变量，装配与准入原样留着。
      rig.agents.roots = () => [rig.agentObj];
      rig.agents.currentInitiator = () => rig.childObj;
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.childObj }),
        /could not be verified|无法确认当前目标继续授权/,
        '已装配并获准入的子 Agent 移出根名册后经已登记工具调用：按 authorizationInvalid 拒绝'
      );
      assert.equal(resumeCalls.length, 0, '零宿主 resume');
      assert.deepEqual(rig.goalImpl.get(), goalBefore, '目标状态不变');
      assert.equal(childEvents.length, 3, '子 Agent 会话事件数不变');
    });

    // ⑤ 组稿期撤下：装配后把该 Agent 移出根名册，求守卫变量即撤下三处登记。
    await using(await armedRig(), async (rig) => {
      assert.ok(rig.agentTool() !== undefined, '前置：根 Agent 已装配');
      rig.agents.roots = () => [];
      const guard = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
      assert.ok(typeof guard === 'function', '前置：守卫变量已登记');
      assert.equal(guard({ agent: rig.agentObj }), undefined, '守卫变量回调照常返回 undefined');
      assert.equal(rig.agentTool(), undefined, '工具已撤下');
      assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, '指引段已撤下');
      assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), false, '守卫变量已撤下');
      assert.equal(G.agentEntries.size, 0, '没有装配条目在册');
    });

    // ⑥ await 之后的复核：子 Agent 先在根名册中，registerForAgent 在资格判定的
    //    await 处让出；让出期间把它移出根名册，恢复后不登记。
    await using(await makeRig(), async (rig) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
      rig.agents.roots = () => [rig.agentObj, rig.childObj];
      const pending = G.registerForAgent(rig.rowFiber.ctx, rig.childObj);
      rig.agents.roots = () => [rig.agentObj];
      assert.equal(await pending, false, '资格判定让出期间移出根名册：复核不过，返回 false');
      await flush();
      assert.equal(G.agentEntries.has(rig.childObj.id), false, '不留下装配条目');
      assert.deepEqual(rig.registrations, NOTHING, '三项零登记');
    });

    // ⑦ 停供下不注册任何定义：对根 Agent 与子 Agent 各发布 agent/created。
    await using(await makeRig(), async (rig) => {
      goalModule.setGoalCandidateSupplyForTests(false);
      try {
        seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
        for (const agent of [rig.agentObj, rig.childObj]) {
          rig.root.emit('agent/created', { agent, source: 'fresh' });
        }
        await flush();
        assert.equal(G.agentEntries.size, 0, '停供 ⇒ 没有装配在册');
        assert.deepEqual(rig.registrations, NOTHING, '停供 ⇒ 三项零登记');
      } finally {
        goalModule.setGoalCandidateSupplyForTests(true);
      }
    });

    // ⑧ 根名册不可读：roots 抛错、再返回非数组——根 Agent 也不登记，监听不向外抛错。
    await using(await makeRig(), async (rig) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
      const qualified = traceQualification(rig);
      // 非数组一腿用类数组对象：带 length、下标与 includes，includes 对根 Agent
      // 返回 true；它与数组的差别只有 Array.isArray 判定能分辨。
      const brokenRoots = [
        ['roots 抛错', () => { throw new Error('roots unavailable'); }],
        ['roots 返回非数组', () => ({ length: 1, 0: rig.agentObj, includes: (agent) => agent === rig.agentObj })]
      ];
      for (const [label, roots] of brokenRoots) {
        rig.agents.roots = roots;
        assert.doesNotThrow(() => rig.root.emit('agent/created', { agent: rig.agentObj, source: 'fresh' }),
          `${label}：agent/created 监听不向外抛错`);
        await flush();
        assert.equal(G.agentEntries.size, 0, `${label}：没有装配条目在册`);
        assert.deepEqual(rig.registrations, NOTHING, `${label}：三项零登记`);
        assert.deepEqual(qualified, [], `${label}：不进入资格判定`);
      }
    });

    // ⑨ 同 ID 换对象（agent/created 通道）：在册条目的 Agent 被同 ID 的新对象
    //    替换时，先撤下旧条目的三项、再登记新条目的三项——旧条目三项处置器各
    //    恰一次，且都早于新条目的第一次登记（共同时间线）；新条目三项在册、
    //    条目指向新对象。装置的段／变量替身按名存、处置器直接按名删除：顺序
    //    反过来（先登记再撤旧）时，新条目的三项会被旧处置器删掉。
    //    对照：全量复验通道结果相同。
    await using(await armedRig(), async (rig) => {
      const firstEntry = G.agentEntries.get(rig.agentObj.id);
      assert.ok(firstEntry !== undefined && rig.agentTool() === firstEntry.tool, '前置：根 Agent 已装配');
      /** 把根名册与各读取口换成同 ID 的新对象。 */
      const rebornAgent = () => {
        const reborn = { id: rig.agentObj.id, status: 'running', session: rig.agentObj.session, ctx: rig.agentCtx };
        rig.agents.get = (id) => (id === reborn.id ? reborn : id === rig.childObj.id ? rig.childObj : undefined);
        rig.agents.list = () => [reborn];
        rig.agents.currentInitiator = () => reborn;
        rig.agents.roots = () => [reborn];
        return reborn;
      };
      /** 一段时间线内「先撤旧三项、后登记新三项」，新条目三项在册；返回新条目。 */
      const expectSwap = (label, events, previous, reborn) => {
        const disposes = events.filter((item) => item.op === 'dispose');
        const registers = events.filter((item) => item.op === 'register');
        assert.deepEqual(disposes.map((item) => item.kind).sort(), ['section', 'tool', 'variable'],
          `${label}：旧条目三项处置器各恰一次`);
        assert.deepEqual(registers.map((item) => item.kind).sort(), ['section', 'tool', 'variable'],
          `${label}：新条目三项各登记一次`);
        assert.ok(Math.max(...disposes.map((item) => item.seq)) < Math.min(...registers.map((item) => item.seq)),
          `${label}：旧条目的三次处置都早于新条目的第一次登记`);
        assert.equal(events.length, 6, `${label}：这段时间线只有这六次调用`);
        const entry = G.agentEntries.get(reborn.id);
        assert.ok(entry !== undefined && entry !== previous && entry.agent === reborn, `${label}：条目指向新对象`);
        assert.notEqual(entry.tool, previous.tool, `${label}：名册中的 async_goal 是新条目的定义`);
        assert.equal(rig.agentTool(), entry.tool, `${label}：工具在册`);
        assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), true, `${label}：指引段在册`);
        assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), true, `${label}：守卫变量在册`);
        assert.equal(G.agentEntries.size, 1, `${label}：只有新条目在册`);
        return entry;
      };
      let reborn = rebornAgent();
      let since = rig.timeline.length;
      rig.root.emit('agent/created', { agent: reborn, source: 'resume' });
      await flush();
      const createdEntry = expectSwap('created 通道', rig.timeline.slice(since), firstEntry, reborn);

      reborn = rebornAgent();
      since = rig.timeline.length;
      await G.revalidateAll(rig.rowFiber.ctx);
      await flush();
      expectSwap('全量复验通道', rig.timeline.slice(since), createdEntry, reborn);
    });
  });

  // ── G-LANG（GOAL-LANG-021）：定义语言跟随 agentLang（设计 §3.7.2）──
  rawTest('G-LANG（GOAL-LANG-021）：定义语言跟随——冷启动 zh 快照按 zh 构造；同一会话 en→zh、zh→en 切换后下一次组稿就地改写工具说明与三个参数说明（登记对象、代际、定义对象不变，不重新登记），指引段与拒绝原因同语；换语失败不改写已登记定义、不向组稿抛错，撤下整套装配且不记新语言', async () => {
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    const { t } = textModule;
    const PARAM_TEXTS = [
      ['action', 'param.goal.action'], ['goal_id', 'param.goal.goal_id'], ['revision', 'param.goal.revision']
    ];
    /** 断言工具说明与三个参数说明都是 lang 档原文。 */
    const expectTexts = (tool, lang, label) => {
      assert.equal(tool.description, t(lang, 'tool.goal.description'), `${label}：工具说明是 ${lang} 档`);
      for (const [key, name] of PARAM_TEXTS) {
        assert.equal(tool.parameters.properties[key].description, t(lang, name), `${label}：参数 ${key} 的说明是 ${lang} 档`);
      }
    };
    /** 播报设置快照并走设置变更回调；授权状态不变时不触发全量复验、不重新登记。 */
    const broadcast = (rig, agentLang) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true, agentLang } }));
      G.refreshAuthorization(rig.rowFiber.ctx);
    };
    /** 以指定语言装配完成的夹具；用完即卸载。 */
    const langRig = async (agentLang, run) => {
      const rig = await makeRig();
      try {
        broadcast(rig, agentLang);
        await flush();
        assert.ok(rig.agentTool() !== undefined, `前置：${agentLang} 档下已装配`);
        await run(rig);
      } finally {
        await disposeRig(rig);
      }
    };
    /** 取组稿期守卫变量——语言变更后的刷新点。 */
    const guardOf = (rig) => {
      const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
      assert.ok(typeof provider === 'function', '前置：组稿期守卫变量已登记');
      return provider;
    };

    // ① 冷启动 zh 快照：装配时工具说明与三个参数说明就是 zh 档。
    await langRig('zh', async (rig) => {
      expectTexts(rig.agentTool(), 'zh', '冷启动 zh 快照下装配');
    });

    // ②③ 同一会话 en→zh、再 zh→en：下一次组稿就地改写，四处（说明、参数说明、
    //    指引段、拒绝原因）同语。
    await langRig('en', async (rig) => {
      const entry = G.agentEntries.get(rig.agentObj.id);
      const generation = entry.generation;
      const tool = rig.agentTool();
      const parameters = tool.parameters;
      const registerCalls = rig.registrations.tool;
      expectTexts(tool, 'en', 'en 档下装配');
      for (const lang of ['zh', 'en']) {
        broadcast(rig, lang);
        assert.equal(guardOf(rig)({ agent: rig.agentObj }), undefined, `${lang}：守卫变量回调返回 undefined`);
        assert.equal(G.agentEntries.get(rig.agentObj.id), entry, `${lang}：登记对象不变（不注销再登记）`);
        assert.equal(entry.generation, generation, `${lang}：代际不变`);
        assert.equal(rig.agentTool(), tool, `${lang}：已登记定义仍是原对象（就地改写）`);
        assert.equal(tool.parameters, parameters, `${lang}：参数 schema 仍是原对象`);
        assert.equal(rig.registrations.tool, registerCalls, `${lang}：没有重新登记`);
        expectTexts(tool, lang, `切换到 ${lang} 后的下一次组稿`);
        assert.equal(rig.promptSections.get(G.GOAL_SECTION_NAME).text(), t(lang, 'goal.continuation'),
          `${lang}：指引段是 ${lang} 档`);
        const admitted = simulateStep(rig);
        await assert.rejects(
          () => admitted.execute({ action: 'resume', goal_id: 'goal-1', revision: 2 }, { agent: rig.agentObj }),
          (error) => String(error?.message ?? '') === t(lang, 'error.goal.staleRevision', { id: 'goal-1', revision: '2' }),
          `${lang}：拒绝原因逐字是 ${lang} 档`
        );
      }
    });

    // ④ 换语失败不向组稿抛错（先切换语言）：已登记定义被冻结；参数节点的说明
    //    缺失、不是字符串或不可写。四段文本全部构建后才写入，写入中途抛错时
    //    已写入的恢复原值——失败时工具说明与三个参数说明都保持切换前的文字。
    const breakTool = [
      ['已登记定义被冻结', (entry) => { entry.tool = Object.freeze(entry.tool); }],
      ['参数节点说明缺失', (entry) => { delete entry.tool.parameters.properties.goal_id.description; }],
      ['参数节点说明不是字符串', (entry) => { entry.tool.parameters.properties.revision.description = 42; }],
      ['参数节点不可写', (entry) => { Object.freeze(entry.tool.parameters.properties.revision); }]
    ];
    for (const [label, breakIt] of breakTool) {
      await langRig('en', async (rig) => {
        const entry = G.agentEntries.get(rig.agentObj.id);
        const tool = rig.agentTool();
        const descriptionBefore = tool.description;
        breakIt(entry);
        // 三个参数说明在破坏之后、切换之前取原值（说明缺失一腿的原值是 undefined）。
        const descriptionsBefore = PARAM_TEXTS.map(([key]) => tool.parameters.properties[key]?.description);
        broadcast(rig, 'zh');
        const guard = guardOf(rig);
        let returned = 'unset';
        assert.doesNotThrow(() => { returned = guard({ agent: rig.agentObj }); },
          `${label}：守卫变量回调不向宿主组稿抛错`);
        assert.equal(returned, undefined, `${label}：回调返回 undefined`);
        assert.equal(entry.lang, 'en', `${label}：不记新语言`);
        assert.equal(tool.description, descriptionBefore, `${label}：工具说明保持切换前的文字`);
        PARAM_TEXTS.forEach(([key], index) => {
          assert.equal(tool.parameters.properties[key]?.description, descriptionsBefore[index],
            `${label}：参数 ${key} 的说明保持切换前的文字`);
        });
        assert.equal(rig.agentTool(), undefined, `${label}：工具已撤下`);
        assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, `${label}：指引段已撤下`);
        assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), false, `${label}：守卫变量已撤下`);
        assert.equal(G.agentEntries.size, 0, `${label}：没有装配条目在册`);
      });
    }
  });

  // 真宿主组稿接缝：真 dsh-system-prompt 的 assemble 先求全部变量、后收集工具
  // 定义——守卫变量求值时就地改写已登记定义，同一次组稿收集到的说明与参数说明
  // 已是新语言。宿主包缺席的离线形态下只有这一条自跳过（_host-gate 契约）。
  const seamTest = await hostTestByProbe(systemPromptHostModule === undefined);
  seamTest('G-LANG 接缝锁：真 dsh-system-prompt 组稿先求守卫变量、后收集工具定义——切换语言后同一次组稿收集到的说明与参数说明已是新语言', async () => {
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    const { t } = textModule;
    const rig = await makeRig();
    // 独立的真 Context：夹具根上的 systemPrompt 是替身，与真服务同名。
    const seam = new cordisModule.Context();
    let seamFiber;
    try {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true, agentLang: 'en' } }));
      G.refreshAuthorization(rig.rowFiber.ctx);
      await flush();
      const tool = rig.agentTool();
      const guard = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
      assert.ok(tool !== undefined && typeof guard === 'function', '前置：本行守卫变量与已登记定义在场');
      seamFiber = await mountOn(seam, systemPromptHostModule.SystemPrompt, {});
      await flush();
      assert.equal(seamFiber.state, 2, '真 SystemPrompt 服务必须激活');
      seam.systemPrompt.variable(G.GOAL_VARIABLE_NAME, guard);
      seam.systemPrompt.tools(() => ({ schemas: [tool] }));
      const before = await seam.systemPrompt.assemble({ agent: rig.agentObj });
      assert.equal(before.tools.length, 1, '真组稿收集到本行登记的 async_goal');
      assert.equal(before.tools[0].description, t('en', 'tool.goal.description'), '切换前：en 档说明');
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true, agentLang: 'zh' } }));
      G.refreshAuthorization(rig.rowFiber.ctx);
      const after = await seam.systemPrompt.assemble({ agent: rig.agentObj });
      assert.notEqual(after.tools[0], tool, '组稿产物是收集时的克隆，不是已登记定义本身');
      assert.equal(after.tools[0].description, t('zh', 'tool.goal.description'), '切换后同一次组稿：工具说明是 zh 档');
      for (const [key, name] of [['action', 'param.goal.action'], ['goal_id', 'param.goal.goal_id'], ['revision', 'param.goal.revision']]) {
        assert.equal(after.tools[0].parameters.properties[key].description, t('zh', name),
          `切换后同一次组稿：参数 ${key} 的说明是 zh 档`);
      }
    } finally {
      if (seamFiber !== undefined) {
        await Promise.resolve(seamFiber.dispose());
        while (seamFiber.inertia !== undefined) await seamFiber.inertia;
      }
      await disposeRig(rig);
    }
  });
}
