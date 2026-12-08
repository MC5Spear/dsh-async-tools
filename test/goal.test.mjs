/**
 * 目标继续（async_goal，需求 3.5／8.5；设计 3.7）的进程内侧测试。
 *
 * 装置（受控夹具模拟宿主面）：
 * - 真实 cordis、真实 dsh-scope、真实官方锚装载（同旧测试）；
 * - ToolRuntime／goals／agents／systemPrompt／sessionProjections／agentPresets
 *   是行为完整的假件；
 * - 组稿守卫变量与 `agent/pre-step` 都按宿主的 signal 配对：变量收到
 *   `{agent, signal}`，pre-step 载荷携带同一 signal 对象，许可才绑定。
 *
 * 覆盖：
 * 1. 资格链正例与各跳反例（G1）。
 * 2. 供给可见性：开启／关闭后的组稿、重开、登记与许可分离（G-SUPPLY、
 *    G-SUPPLY-R、G-PERMIT-1／2／5）。
 * 3. 目标状态只认 `paused`；`active`（两态）／`blocked`／`complete`／轮次
 *    用尽拒绝（G2'、G3）。
 * 4. 步骤边界：步骤结束后、下一 step/start 前的迟到调用拒绝（G-STATE-STEP）。
 * 5. 许可配对：同一 signal 才绑定；不一致或无 signal 不授予（G-PERMIT-4）。
 * 6. 许可消费一次：同一请求第二次写入被拒（G-PERMIT-3）。
 * 7. 撤下失败两形态：暂时失败重试、接口无撤下复用旧对象（G-DEF-1／2）。
 * 8. 持久终端共存：非本包 `internal/dispatch` 监听不影响供给与写入（G-TERM）。
 * 9. 参数、PTC 嵌套、修订冲突、顶层判定、语言跟随、结果未知分类与词典。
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
const systemPromptHostModule = await loadOfflineSafe('@deepseek-ai/dsh-system-prompt');

/** 依赖任一宿主锚缺席即整组自跳过（防假跳过契约见 _host-gate.mjs）。 */
const gated = goalModule === undefined || cordisModule === undefined || scopeModule === undefined
  || settingsModule === undefined || textModule === undefined || toolsHostModule === undefined
  || agentLoopModule === undefined || goalHostModule === undefined;

/** 官方锚路径：宿主树内文件（同树解析出与测试导入同实例的三包）。 */
function anchorPath() {
  return fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-tools'));
}

/** 宿主信封事件（`Session.append` 形状 `{type, seq, time, data}`）。 */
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

/** 行卸载并等惯性收尾；先收敛在途复验，再清共享快照与降级登记，防模块级状态外溢。 */
async function disposeRig(rig) {
  // 本包模块级状态跨夹具共享：先等本轮在途复验结算（含未 await 的刷新触发），
  // 否则旧夹具的复验可能在下一个夹具装载后改写 agentEntries。
  try { await goalModule.__internals.revalidateAll(rig.rowFiber.ctx); } catch { /* 旧 ctx 已不可读 */ }
  await flush();
  await Promise.resolve(rig.rowFiber.dispose());
  while (rig.rowFiber.inertia !== undefined) await rig.rowFiber.inertia;
  settingsModule.clearSnapshot();
  settingsModule.clearDegraded();
  settingsModule.registerLiveConfigSource(undefined);
  settingsModule.clearPendingAgentManageGoal();
  await flush();
}

/** 本步 signal：变量与 pre-step 必须用同一对象才绑定许可。 */
function stepSignal() {
  return new AbortController().signal;
}

/**
 * 组装受控夹具。`overrides`：`mode`（PTC）、`noAgentPresets`、
 * `noProfileContext`、`noOfficialGoalRuntime`、`composition`、`initialGoal`、
 * `noToolDisposer`（工具注册返回非函数）。
 * @returns {Promise<object>} 夹具。
 */
async function makeRig(overrides = {}) {
  const { Context } = cordisModule;
  const { createScope } = scopeModule;
  const {
    seedSnapshot, clearSnapshot, clearDegraded, snapshotFromConfig,
    registerLiveConfigSource, clearPendingAgentManageGoal
  } = settingsModule;
  const G = goalModule.__internals;

  // 模块级状态复位（--test-isolation=none 下多文件共进程）。
  clearSnapshot();
  clearDegraded();
  registerLiveConfigSource(undefined);
  clearPendingAgentManageGoal();
  for (const entry of [...G.agentEntries.values()]) G.disposeEntry(entry);
  G.retiredEntries.clear();

  const control = { toolDisposeFailures: 0 };
  const registered = new Map();
  for (const name of ['get_goal', 'create_goal', 'update_goal']) registered.set(name, { name });
  const registrations = { tool: 0, section: 0, variable: 0 };
  const timeline = [];
  const mark = (op, kind) => timeline.push({ seq: timeline.length, op, kind });
  const rig = { control, sessionEvents: [], registered, registrations, timeline };
  const toolRuntime = {
    register: (definition) => {
      registrations.tool += 1;
      mark('register', 'tool');
      // 真宿主的工具名按作用域隔离：同一名册可同时有根 Agent 与子 Agent 的
      // 同名定义。夹具只保留当前可见的一份，供 `agentTool()` 读取。
      registered.set(definition.name, definition);
      if (overrides.noToolDisposer === true) return undefined;
      return () => {
        if (rig.control.toolDisposeFailures > 0) {
          rig.control.toolDisposeFailures -= 1;
          throw new Error('tool dispose failed');
        }
        mark('dispose', 'tool');
        if (registered.get(definition.name) === definition) registered.delete(definition.name);
      };
    },
    get: (name) => registered.get(name),
    view: () => ({ tools: [...registered.values()] }),
    modeFor: () => overrides.mode ?? 'native'
  };

  const sessionEvents = rig.sessionEvents;
  const session = {
    snapshotEvents: () => sessionEvents,
    append: (event) => { sessionEvents.push(event); }
  };
  let goalState = overrides.initialGoal ?? {
    id: 'goal-1', revision: 3, phase: 'paused', activation: 'disarmed',
    roundsStarted: 1, maxGoalRounds: 10
  };
  const resumeCalls = [];
  const goalImpl = {
    get: () => goalState,
    resume: (agent, ref) => {
      resumeCalls.push([agent, ref]);
      if (goalState.id !== ref.id || goalState.revision !== ref.revision) {
        const error = new Error(`stale goal ref "${ref.id}" revision ${ref.revision}`);
        error.code = 'GOAL_STALE_REVISION';
        throw error;
      }
      goalState = { ...goalState, phase: 'active', activation: 'armed', revision: goalState.revision + 1 };
      const event = {
        type: 'goal/change', seq: sessionEvents.length, time: 0,
        data: {
          kind: 'goal/change', version: 1, operation: 'resume',
          goal: { ...goalState }, roundsStarted: goalState.roundsStarted ?? 0,
          createdAt: 0, updatedAt: 0
        }
      };
      sessionEvents.push(event);
      return { ...goalState };
    }
  };
  rig.goalImpl = goalImpl;
  rig.resumeCalls = resumeCalls;
  rig.setGoal = (value) => { goalState = value; };
  rig.getGoal = () => goalState;

  const agentObj = { id: 'agent-1', status: 'running', session };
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
  rig.agentObj = agentObj;
  rig.toolRuntime = toolRuntime;
  rig.agents = agentsImpl;
  rig.childObj = childObj;
  rig.childSessionEvents = childSessionEvents;
  rig.promptSections = promptSections;
  rig.promptVariables = promptVariables;
  const boundary = { openTurnStartSeq: 1, lastStepStartSeq: 2, lastStepBoundary: { kind: 'start', seq: 2 } };
  rig.boundary = boundary;
  const sessionProjectionsImpl = {
    stateOf: (aSession, key) => ((aSession === session || aSession === childSession) && key === 'turnBoundary'
      ? rig.boundary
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

  const presetKey = { name: 'preset-scope' };
  rig.agentKey = { name: 'agent-scope' };
  rig.childKey = { name: 'child-scope' };
  const presetScope = createScope(root, presetKey);
  const agentScope = createScope(root, rig.agentKey, { parent: presetKey });
  const childScope = createScope(root, rig.childKey, { parent: presetKey });
  rig.presetScopeCtx = presetScope.ctx;
  rig.agentCtx = agentScope.ctx;
  rig.childCtx = childScope.ctx;
  agentObj.ctx = rig.agentCtx;
  childObj.ctx = rig.childCtx;

  const officialPlugin = { name: 'tool-goal-fixture', inject: ['tools', 'goals'], apply() {} };
  rig.officialFiber = await mountOn(rig.presetScopeCtx, officialPlugin, {});
  assert.equal(rig.officialFiber.state, 2, '夹具官方行必须激活');
  assert.ok(rig.officialFiber.store?.goals !== undefined, '真 store 必须含 goals 实现记录');

  const refs = await G.loadOfficialRefs(anchorPath());
  assert.ok(refs !== null, '官方锚装载必须成功（夹具前置）');
  const runtime = root.registry.get(officialPlugin);
  assert.ok(runtime !== undefined, '夹具插件必须已在真 registry 登记');
  root.registry._internal.set(refs.toolGoalApply, runtime);
  root.registry._internal.set(refs.goalPlugin, { fibers: [rig.officialFiber.store.goals.fiber] });
  if (overrides.noOfficialGoalRuntime === true) root.registry._internal.delete(refs.goalPlugin);

  const bundle = await import('../lib/index.js');
  rig.rowFiber = await mountOn(root, {
    name: bundle.name, inject: bundle.inject, Config: bundle.Config, apply: bundle.apply
  }, { toolName: 'async_goal' });
  assert.equal(rig.rowFiber.state, 2, 'async_goal 接线行必须激活');
  await G.revalidateAll(rig.rowFiber.ctx);
  await flush();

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
  after(() => {
    settingsModule.clearSnapshot();
    settingsModule.clearDegraded();
    settingsModule.registerLiveConfigSource(undefined);
    settingsModule.clearPendingAgentManageGoal();
  });
}

async function registerCases() {
  const G = goalModule.__internals;

  /** 授权开启的基线夹具。 */
  async function armedRig(overrides = {}) {
    const rig = await makeRig(overrides);
    await rig.authorize(true);
    return rig;
  }

  /**
   * 走一次完整的「组稿守卫变量 → pre-step」并取回当步工具。
   * @param {object} rig - 夹具。
   * @param {number} turn - 回合号。
   * @param {number} step - 步骤号。
   * @param {object} [signal] - 组稿与 pre-step 共用的 signal。
   * @param {object} [payloadSignal] - pre-step 实际携带的 signal（默认同 signal）。
   * @returns {object|undefined} 名册中的 async_goal。
   */
  function admitStep(rig, turn, step, signal = stepSignal(), payloadSignal = signal) {
    const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
    assert.ok(typeof provider === 'function', '组稿期守卫变量必须登记在 Agent ctx');
    const before = G.agentEntries.get(rig.agentObj.id);
    provider({ agent: rig.agentObj, signal });
    const after = G.agentEntries.get(rig.agentObj.id);
    if (before !== after) throw new Error('assembly entry was replaced during the guard variable');
    if (after === undefined) throw new Error('assembly entry missing after the guard variable');
    if (after.pendingAssembly === null) throw new Error('guard variable did not grant a permit candidate');
    rig.root.waterfall(rig.root, 'agent/pre-step', { agent: rig.agentObj, turn, step, signal: payloadSignal }, () => {});
    if (payloadSignal === signal && after.admission.get(`${turn}:${step}`) === undefined) {
      const pending = after.pendingAssembly;
      throw new Error(`permit was not bound by agent/pre-step (pending=${pending === null ? 'null'
        : `${String(pending?.generation)}/${String(pending?.signal === signal)}`})`);
    }
    return rig.agentTool();
  }

  /** 只铺开一个步骤（不绑定许可），供需要插入关闭等动作的用例使用。 */
  function openStep(rig, turn = 1, step = 1) {
    rig.sessionEvents.length = 0;
    envelope(rig.sessionEvents, 'turn/start', { turn });
    envelope(rig.sessionEvents, 'step/start', { turn, step });
    rig.boundary = { openTurnStartSeq: 0, lastStepStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
  }

  /** 铺一个开着的步骤并取得当步工具；目标状态不要求任何停止事件。 */
  function simulateStep(rig, { turn = 1, step = 1, signal = stepSignal() } = {}) {
    openStep(rig, turn, step);
    return admitStep(rig, turn, step, signal);
  }

  /** 目标工具成功路径的公共断言。 */
  function expectCompleted(value, round = 1) {
    assert.equal(value.status, 'completed');
    assert.equal(value.goal_id, 'goal-1');
    assert.equal(value.revision, round + 3);
    assert.equal(value.phase, 'active');
    assert.equal(value.activation, 'armed');
    assert.ok(value.note.length > 0, '成功回执带提示句');
  }

  rawTest('G1：资格链正例——资格成立即登记工具、指引段与守卫变量（登记不以开关为前提）', async () => {
    const rig = await makeRig();
    assert.ok(rig.agentTool() !== undefined, '资格成立的顶层 Agent 必须登记 async_goal');
    assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '目标继续指引段必须在 Agent 作用域在场');
    assert.ok(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '组稿期守卫变量必须登记');
    assert.deepEqual([...rig.registered.keys()].sort(),
      ['async_goal', 'create_goal', 'get_goal', 'update_goal'],
      '名册＝三个原生工具＋async_goal，接线行不新增其它全局名');
    // 默认关闭只影响组稿可见性，不撤登记。
    await rig.authorize(false);
    assert.ok(G.agentEntries.has('agent-1'), '关闭不撤登记');
    await disposeRig(rig);
  });

  rawTest('G1：资格链反例——服务缺席／官方行死亡／视图遮蔽／PTC／组合无 tool-goal／提供者链不可证', async () => {
    const rigA = await makeRig({ noAgentPresets: true });
    await rigA.authorize(true);
    assert.ok(rigA.agentTool() === undefined, '组合目录服务缺席＝无法交叉印证 → 不登记');
    await disposeRig(rigA);

    const rigB = await armedRig();
    assert.ok(rigB.agentTool() !== undefined, '前置：登记在场');
    await Promise.resolve(rigB.officialFiber.dispose());
    while (rigB.officialFiber.inertia !== undefined) await rigB.officialFiber.inertia;
    await G.revalidateAll(rigB.rowFiber.ctx);
    await flush();
    assert.ok(rigB.agentTool() === undefined, '官方 fiber 死亡 → 撤下登记');
    await disposeRig(rigB);

    const rigC = await makeRig();
    const origGet = rigC.toolRuntime.get;
    rigC.toolRuntime.get = (name, scope) => (name === 'get_goal' && scope === rigC.agentKey
      ? { name: 'get_goal-restricted' } : origGet(name, scope));
    await rigC.authorize(true);
    assert.ok(rigC.agentTool() === undefined, '名册视图不一致 → 不登记');
    await disposeRig(rigC);

    const rigD = await makeRig({ mode: 'ptc' });
    await rigD.authorize(true);
    assert.ok(rigD.agentTool() === undefined, 'PTC 会话不登记');
    await disposeRig(rigD);

    const rigE = await makeRig({ composition: 'noToolGoal' });
    await rigE.authorize(true);
    assert.ok(rigE.agentTool() === undefined, '组合目录交叉印证失败 → 不登记');
    await disposeRig(rigE);

    const rigF = await makeRig({ noOfficialGoalRuntime: true });
    await rigF.authorize(true);
    assert.ok(rigF.agentTool() === undefined, 'goals 提供者链不可证 → 不登记');
    await disposeRig(rigF);
  });

  rawTest('G-SUPPLY：开启＋合资格 ⇒ 本次组稿含工具与指引；关闭后的下一次组稿不含；重开后新组稿再含', async () => {
    const rig = await armedRig();
    let tool = simulateStep(rig);
    assert.ok(tool !== undefined, '开启＋合资格：本次组稿可见');
    assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '本次组稿指引在场');

    await rig.authorize(false);
    assert.ok(rig.agentTool() !== undefined, '关闭本身不撤登记');
    const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
    assert.equal(typeof provider, 'function', '关闭后守卫变量仍登记到下一次组稿');
    provider({ agent: rig.agentObj, signal: stepSignal() });
    assert.equal(rig.agentTool(), undefined, '关闭后的下一次组稿不含工具');
    assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, '关闭后的下一次组稿不含指引');
    assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), false, '关闭后的下一次组稿撤下守卫变量');
    assert.equal(G.agentEntries.size, 0, '本次请求撤下整套装配');

    await rig.authorize(true);
    assert.ok(rig.agentTool() !== undefined, '重开后重新登记');
    tool = simulateStep(rig);
    assert.ok(tool !== undefined, '重开后的新组稿再含工具');
    await disposeRig(rig);
  });

  rawTest('G-SUPPLY-R：关闭前已获许可的请求仍放行且恰写一次；关闭后新组稿不含；重开不向旧组稿补发', async () => {
    const rig = await armedRig();
    const oldTool = simulateStep(rig);
    const bound = G.agentEntries.get('agent-1').admission.get('1:1');
    assert.ok(bound !== undefined && bound.consumed === false, '前置：已绑定未消费的许可');

    await rig.authorize(false);
    assert.equal(rig.agentTool(), oldTool, '关闭不撤已登记对象');
    const value = await oldTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(value);
    assert.equal(rig.resumeCalls.length, 1, '关闭前许可的请求恰写一次');

    rig.setGoal({ id: 'goal-1', revision: 3, phase: 'paused', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 });
    rig.promptVariables.get(G.GOAL_VARIABLE_NAME)({ agent: rig.agentObj, signal: stepSignal() });
    assert.equal(rig.agentTool(), undefined, '关闭后新组稿不含工具');

    await rig.authorize(true);
    assert.ok(rig.agentTool() !== undefined, '重开登记新对象');
    await assert.rejects(
      () => oldTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /Couldn’t verify this call’s permit|无法确认本次调用的许可/,
      '重开不向旧组稿补发：旧闭包仍拒'
    );
    assert.equal(rig.resumeCalls.length, 1, '旧闭包零追加写入');
    const freshTool = simulateStep(rig);
    const freshValue = await freshTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(freshValue);
    assert.equal(rig.resumeCalls.length, 2, '新组稿取得新许可并写入一次');
    await disposeRig(rig);
  });

  rawTest('G-PERMIT-1：默认 false——无可见性、无许可、零写；与开启正例同批', async () => {
    const rig = await makeRig();
    const oldTool = rig.agentTool();
    assert.ok(oldTool !== undefined, '登记存在（登记不是许可）');
    const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
    provider({ agent: rig.agentObj, signal: stepSignal() });
    assert.equal(rig.agentTool(), undefined, '默认关闭的本次组稿无工具');
    assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, '无指引');
    // 单行哨兵：先卸载零可见夹具，再装开启正例（同一测试内同批判定）。
    await disposeRig(rig);
    const fresh = await armedRig();
    assert.ok(simulateStep(fresh) !== undefined, '同批正例：开启后可见');
    await disposeRig(fresh);
  });

  rawTest('G-PERMIT-2：读取失败／降级／在途翻转——本次组稿不含工具与指引、零写', async () => {
    const rig = await armedRig();
    const guard = () => rig.promptVariables.get(G.GOAL_VARIABLE_NAME);

    settingsModule.seedDegraded('test degraded');
    guard()({ agent: rig.agentObj, signal: stepSignal() });
    assert.ok(rig.agentTool() === undefined, '降级＝unknown → 撤下');
    settingsModule.clearDegraded();
    await rig.authorize(true);
    settingsModule.clearSnapshot();
    guard()({ agent: rig.agentObj, signal: stepSignal() });
    assert.ok(rig.agentTool() === undefined, '快照缺席＝unknown → 撤下');
    await rig.authorize(true);
    const liveValues = { agentManageGoal: true };
    const attachment = settingsModule.attachSnapshotSource(rig.root, { settings: { get: () => liveValues } });
    try {
      rig.root.waterfall(
        { runtime: { name: 'dsh-async-tools' } }, 'internal/config',
        { settings: { agentManageGoal: false } }, () => {}
      );
      guard()({ agent: rig.agentObj, signal: stepSignal() });
      assert.ok(rig.agentTool() === undefined, '在途候选＝unknown → 本次组稿撤下');
      assert.equal(rig.resumeCalls.length, 0, '三种读数都零写');
    } finally {
      attachment.dispose();
      await disposeRig(rig);
    }
  });

  rawTest('G-PERMIT-3：同一请求第二次写入被拒；第一次恰一次 goals.resume', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig);
    const first = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(first);
    assert.equal(rig.resumeCalls.length, 1, '第一次写入恰一次');
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /same active turn or current step|同一个活动回合或当前步骤/,
      '同一请求第二次写入 → 许可已消费，拒绝'
    );
    assert.equal(rig.resumeCalls.length, 1, '第二次零宿主进入');
    await disposeRig(rig);
  });

  rawTest('G-PERMIT-4：同一 signal 对象才绑定；手动／重入组稿用可区分 signal 或无 signal → 不授予', async () => {
    const rig = await armedRig();
    // 正例：组稿与 pre-step 同一 signal A。
    const signalA = stepSignal();
    const tool = simulateStep(rig, { signal: signalA });
    const bound = G.agentEntries.get('agent-1').admission.get('1:1');
    assert.ok(bound !== undefined && bound.signal === signalA, '同一 signal → 绑定');
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(value);

    // 负例：组稿 signal B，pre-step 携带 A → 清除标记、不绑定。
    rig.setGoal({ id: 'goal-1', revision: 3, phase: 'paused', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 });
    rig.sessionEvents.length = 0;
    envelope(rig.sessionEvents, 'turn/start', { turn: 2 });
    envelope(rig.sessionEvents, 'step/start', { turn: 2, step: 1 });
    rig.boundary = { openTurnStartSeq: 0, lastStepStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
    provider({ agent: rig.agentObj, signal: stepSignal() });
    rig.root.waterfall(rig.root, 'agent/pre-step', {
      agent: rig.agentObj, turn: 2, step: 1, signal: signalA
    }, () => {});
    assert.equal(G.agentEntries.get('agent-1').pendingAssembly, null, '不一致 → 清除标记');
    assert.equal(G.agentEntries.get('agent-1').admission.get('2:1'), undefined, '不一致 → 不绑定');
    await assert.rejects(
      () => rig.agentTool().execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /same active turn or current step|同一个活动回合或当前步骤/,
      '无许可 → 拒绝'
    );
    assert.equal(rig.resumeCalls.length, 1, '零追加写入');

    // 负例：组稿无 signal → 不可配对，pre-step 携带 A 也不绑定。
    provider({ agent: rig.agentObj, signal: undefined });
    rig.root.waterfall(rig.root, 'agent/pre-step', {
      agent: rig.agentObj, turn: 2, step: 1, signal: signalA
    }, () => {});
    assert.equal(G.agentEntries.get('agent-1').admission.get('2:1'), undefined, '无 signal → 不授予');
    await disposeRig(rig);
  });

  rawTest('G-PERMIT-5：组稿变量求值后关闭——本次请求许可保留；下一个步骤组稿不含', async () => {
    const rig = await armedRig();
    const signal = stepSignal();
    openStep(rig, 1, 1);
    const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
    provider({ agent: rig.agentObj, signal });
    await rig.authorize(false);
    assert.ok(rig.agentTool() !== undefined, '关闭不撤本次在途请求的登记');
    // 关闭发生在变量求值之后：pre-step 仍按已记下的信号绑定许可。
    rig.root.waterfall(rig.root, 'agent/pre-step', {
      agent: rig.agentObj, turn: 1, step: 1, signal
    }, () => {});
    const tool = rig.agentTool();
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(value);
    assert.equal(rig.resumeCalls.length, 1, '在途许可仍写入一次');
    // 下一个步骤的组稿已关闭 → 不含。
    const nextSignal = stepSignal();
    provider({ agent: rig.agentObj, signal: nextSignal });
    assert.equal(rig.agentTool(), undefined, '下一个步骤组稿不含工具');
    await disposeRig(rig);
  });

  rawTest('G-PERMIT-6：关闭态非请求组稿不覆盖开启组稿的可配对标记，旧请求仍取得许可', async () => {
    const rig = await armedRig();
    const entry = G.agentEntries.get('agent-1');
    const signalA = stepSignal();
    const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
    assert.equal(provider({ agent: rig.agentObj, signal: signalA }), undefined);
    assert.ok(entry.pendingAssembly?.signal === signalA, '前置：A 组稿留下可配对标记');
    await rig.authorize(false);
    const signalB = stepSignal();
    provider({ agent: rig.agentObj, signal: signalB });
    assert.equal(G.agentEntries.get('agent-1'), entry, '关闭态非请求组稿不清条目');
    assert.ok(entry.pendingAssembly?.signal === signalA, 'A 的可配对标记未被覆盖');
    assert.ok(rig.agentTool() !== undefined, '共享定义仍对旧请求可见');
    openStep(rig, 1, 1);
    rig.root.waterfall(rig.root, 'agent/pre-step', {
      agent: rig.agentObj, turn: 1, step: 1, signal: signalA
    }, () => {});
    const admitted = entry.admission.get('1:1');
    assert.ok(admitted !== undefined && admitted.consumed === false, 'A 仍取得当步许可');
    const value = await rig.agentTool().execute(
      { action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }
    );
    expectCompleted(value);
    assert.equal(rig.resumeCalls.length, 1, '旧请求在关闭后仍写入一次');
    await disposeRig(rig);
  });

  rawTest('G2\'：暂停目标在同一活动回合内继续成功（不要求暂停后新回合）', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    const violations = toolsHostModule.validateJsonSchemaValue(G.GOAL_OUTPUT_SCHEMA, value, 'value');
    assert.deepEqual(violations, [], '成功输出必须符合声明的 output.schema');
    expectCompleted(value);
    assert.equal(rig.resumeCalls.length, 1, '恰一次宿主写入');
    await disposeRig(rig);
  });

  rawTest('G3：仍活动（两态）／受阻／完成／轮次用尽 → notResumable，零写', async () => {
    for (const [label, goal] of [
      ['active+armed', { id: 'goal-1', revision: 3, phase: 'active', activation: 'armed', roundsStarted: 1, maxGoalRounds: 10 }],
      ['active+disarmed', { id: 'goal-1', revision: 3, phase: 'active', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 }],
      ['blocked', { id: 'goal-1', revision: 3, phase: 'blocked', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 }],
      ['complete', { id: 'goal-1', revision: 3, phase: 'complete', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 }],
      ['rounds exhausted', { id: 'goal-1', revision: 3, phase: 'paused', activation: 'disarmed', roundsStarted: 10, maxGoalRounds: 10 }]
    ]) {
      const rig = await armedRig({ initialGoal: goal });
      const tool = simulateStep(rig);
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        /not resumable|不可继续/,
        `${label} → error.goal.notResumable`
      );
      assert.equal(rig.resumeCalls.length, 0, `${label}：零宿主写入`);
      await disposeRig(rig);
    }
  });

  rawTest('G-STATE-STEP：步骤结束后、下一 step/start 前调用 → 拒绝、零写；步骤内 → 放行', async () => {
    const rig = await armedRig();
    const signal = stepSignal();
    openStep(rig, 1, 1);
    const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
    provider({ agent: rig.agentObj, signal });
    rig.root.waterfall(rig.root, 'agent/pre-step', { agent: rig.agentObj, turn: 1, step: 1, signal }, () => {});
    // 步骤已结束：绑定仍在，但 lastStepBoundary.kind !== 'start'。
    rig.boundary = { openTurnStartSeq: 0, lastStepStartSeq: 1, lastStepBoundary: { kind: 'end', seq: 2 } };
    const tool = rig.agentTool();
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /same active turn or current step|同一个活动回合或当前步骤/,
      '步骤结束后的迟到调用拒绝'
    );
    assert.equal(rig.resumeCalls.length, 0, '迟到调用零写');
    // 步骤内（start）放行。
    rig.boundary = { openTurnStartSeq: 0, lastStepStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(value);
    await disposeRig(rig);
  });

  rawTest('G-DEF-1：暂时性撤下失败——中性文案、可撤句柄已撤、零写；下一次复验重试成功后恢复可见', async () => {
    const rig = await armedRig();
    const entry = G.agentEntries.get('agent-1');
    const oldTool = entry.tool;
    rig.control.toolDisposeFailures = 1;
    G.disposeEntry(entry);
    assert.equal(G.agentEntries.has('agent-1'), false, '条目已从在册登记移除');
    assert.equal(oldTool.description, textModule.t('en', 'goal.definition.temporary'),
      '暂时失败使用中性文案');
    assert.doesNotMatch(oldTool.description, /host cannot remove|宿主无法撤下/,
      '暂时失败不得使用接口无撤下措辞');
    assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, '指引段已撤下');
    assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), false, '变量已撤下');
    const record = G.retiredEntries.get('agent-1');
    assert.ok(record !== undefined && record.pending.includes('tool'), '失败句柄进入退役登记');
    await assert.rejects(
      () => oldTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /Couldn’t verify this call’s permit|无法确认本次调用的许可/,
      '旧闭包零写'
    );
    assert.equal(rig.resumeCalls.length, 0, '退役后零宿主写入');
    // 下一次复验：重试成功、清理退役登记并重新登记。
    await G.revalidateAll(rig.rowFiber.ctx);
    await flush();
    assert.equal(G.retiredEntries.has('agent-1'), false, '重试成功清理退役登记');
    const restored = rig.agentTool();
    assert.ok(restored !== undefined && restored !== oldTool, '重新登记新对象');
    assert.equal(restored.description, textModule.t('en', 'tool.goal.description'), '恢复可用说明');
    const tool = simulateStep(rig);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(value);
    await disposeRig(rig);
  });

  rawTest('G-DEF-1b：暂时性撤下重试仍失败——复用旧定义对象，不新建同名定义', async () => {
    const rig = await armedRig();
    const entry = G.agentEntries.get('agent-1');
    const oldTool = entry.tool;
    const registrationsBefore = rig.registrations.tool;
    // 第一次撤下失败＋组稿重试与复验重试也失败：保留退役登记并复用。
    rig.control.toolDisposeFailures = 4;
    G.disposeEntry(entry);
    const record = G.retiredEntries.get('agent-1');
    assert.ok(record !== undefined && record.pending.includes('tool'), '前置：暂时性失败进入退役登记');
    await rig.authorize(true);
    const reused = G.agentEntries.get('agent-1');
    assert.ok(reused !== undefined && reused.agent === rig.agentObj, '重开复用旧对象建立新条目');
    assert.ok(reused.tool === oldTool, '复用旧定义对象');
    assert.ok(rig.agentTool() === oldTool, '名册仍是旧定义，不新建同名定义');
    assert.equal(rig.registrations.tool, registrationsBefore, '没有再次调用工具注册');
    assert.equal(oldTool.description, textModule.t('en', 'tool.goal.description'), '恢复可用说明');
    assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '重新登记指引段');
    assert.ok(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '重新登记守卫变量');
    const tool = simulateStep(rig);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(value);
    // 复用后转移所有权：退役记录已消费，后续重试成功不得撤下正在使用的句柄。
    rig.control.toolDisposeFailures = 0;
    await G.revalidateAll(rig.rowFiber.ctx);
    assert.equal(G.retiredEntries.has('agent-1'), false, '复用后退役记录被消费');
    assert.ok(G.agentEntries.get('agent-1') === reused, '复用条目仍在册');
    assert.ok(rig.agentTool() === oldTool, '后续重试成功不撤下当前工具');
    assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '指引段仍在');
    assert.ok(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '守卫变量仍在');
    rig.setGoal({ id: 'goal-1', revision: 4, phase: 'paused', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 });
    const secondTool = simulateStep(rig, { turn: 1, step: 2, signal: stepSignal() });
    const secondValue = await secondTool.execute(
      { action: 'resume', goal_id: 'goal-1', revision: 4 }, { agent: rig.agentObj }
    );
    expectCompleted(secondValue, 2);
    assert.equal(rig.resumeCalls.length, 2, '复用后仍可继续写入');
    await disposeRig(rig);
  });

  rawTest('G-DEF-1c：pre-step 重试撤下失败——无装配条目时也重试，成功清理后由复验补挂', async () => {
    const rig = await armedRig();
    const entry = G.agentEntries.get('agent-1');
    const oldTool = entry.tool;
    rig.control.toolDisposeFailures = 2;
    G.disposeEntry(entry);
    assert.equal(G.agentEntries.has('agent-1'), false, '前置：条目已撤下');
    assert.ok(G.retiredEntries.get('agent-1')?.pending.includes('tool'), '前置：暂时失败进入退役登记');
    const preStep = () => rig.root.waterfall(rig.root, 'agent/pre-step', {
      agent: rig.agentObj, turn: 1, step: 2, signal: stepSignal()
    }, () => {});
    preStep();
    assert.ok(G.retiredEntries.get('agent-1')?.pending.includes('tool'), '第一次 pre-step 重试失败，记录保留');
    preStep();
    assert.equal(G.retiredEntries.has('agent-1'), false, '第二次 pre-step 重试成功，清理退役登记');
    assert.equal(G.agentEntries.has('agent-1'), false, 'pre-step 只清理，不重新登记');
    await G.revalidateAll(rig.rowFiber.ctx);
    await flush();
    const restored = G.agentEntries.get('agent-1');
    assert.ok(restored !== undefined && restored.tool !== oldTool, '复验补挂新定义对象');
    assert.ok(rig.agentTool() !== undefined, '工具恢复可见');
    assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '指引段恢复');
    assert.ok(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '守卫变量恢复');
    await disposeRig(rig);
  });

  rawTest('G-DEF-2：接口无撤下——不可用文案、无指引、零许可；重开复用旧对象且不重名', async () => {
    const rig = await armedRig({ noToolDisposer: true });
    const entry = G.agentEntries.get('agent-1');
    const oldTool = entry.tool;
    assert.equal(entry.disposeTool, undefined, '前置：工具注册没有返回撤下函数');
    G.disposeEntry(entry);
    const record = G.retiredEntries.get('agent-1');
    assert.ok(record !== undefined && record.kind === G.RETIRED_UNAVAILABLE, '进入接口无撤下形态');
    assert.equal(oldTool.description, textModule.t('en', 'goal.definition.unavailable'),
      '使用宿主无法撤下的占位文案');
    assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, '无指引段');
    assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), false, '无守卫变量');
    await assert.rejects(
      () => oldTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /Couldn’t verify this call’s permit|无法确认本次调用的许可/,
      '不可用定义不能取得许可'
    );
    assert.equal(rig.resumeCalls.length, 0, '零写');
    // 重开：复用旧定义对象，重新登记指引段与变量，不新建同名定义。
    const toolRegistrations = rig.registrations.tool;
    await rig.authorize(true);
    assert.equal(rig.registrations.tool, toolRegistrations, '不为复用对象再调用一次工具注册（不新建同名定义）');
    assert.equal(rig.agentTool(), oldTool, '复用旧定义对象（不重名注册）');
    assert.equal(oldTool.description, textModule.t('en', 'tool.goal.description'), '恢复可用说明');
    assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '重新登记指引段');
    assert.ok(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), '重新登记守卫变量');
    const tool = simulateStep(rig);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    expectCompleted(value);
    await disposeRig(rig);
  });

  rawTest('G-TERM：非本包 internal/dispatch 监听（模拟终端栅栏）不影响供给与写入', async () => {
    const rig = await armedRig();
    const off = rig.root.on('internal/dispatch', () => {});
    try {
      const tool = simulateStep(rig);
      assert.ok(tool !== undefined, '终端监听在场时仍供给');
      assert.ok(rig.promptSections.has(G.GOAL_SECTION_NAME), '指引仍在');
      const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
      expectCompleted(value);
      assert.equal(rig.resumeCalls.length, 1, '终端监听不阻断写入');
    } finally {
      off();
      await disposeRig(rig);
    }
  });

  rawTest('G7：修订冲突与目标不符 → staleRevision（不自动采纳较新修订）', async () => {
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
    assert.equal(rig.resumeCalls.length, 0, '写前自拒零宿主进入');
    await disposeRig(rig);
  });

  rawTest('G7：陈旧请求——旧代际闭包／未绑定步骤 → 各自拒绝', async () => {
    const rig = await armedRig();
    const oldTool = simulateStep(rig);
    G.disposeEntry(G.agentEntries.get('agent-1'));
    await G.revalidateAll(rig.rowFiber.ctx);
    await flush();
    assert.ok(rig.agentTool() !== undefined && rig.agentTool() !== oldTool, '前置：翻新后的新工具对象');
    await assert.rejects(
      () => oldTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /Couldn’t verify this call’s permit|无法确认本次调用的许可/,
      '旧代际闭包 → error.goal.authorizationInvalid'
    );
    const freshTool = rig.agentTool();
    await assert.rejects(
      () => freshTool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      /same active turn or current step|同一个活动回合或当前步骤/,
      '未绑定步骤的调用 → error.goal.noNewTurn'
    );
    assert.equal(rig.resumeCalls.length, 0, '零写');
    await disposeRig(rig);
  });

  rawTest('G6/PTC：嵌套调用（exec.parent 在场）→ combinationUnsupported（只接受直接工具调用）', async () => {
    const rig = await armedRig();
    const tool = simulateStep(rig);
    await assert.rejects(
      () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 },
        { agent: rig.agentObj, parent: { id: 'outer-call' } }),
      /direct tool calls|直接工具调用/,
      'PTC 嵌套 → error.goal.combinationUnsupported'
    );
    assert.equal(rig.resumeCalls.length, 0, '零写');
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
    await assert.rejects(
      () => tool.execute({ action: 'pause', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      (error) => error?.name === 'ToolArgsError',
      'schema 层：action 非 resume 在参数枚举层被拒'
    );
    const resumeEntry = G.agentEntries.get('agent-1');
    assert.ok(resumeEntry !== undefined, '前置：装配登记在场');
    await assert.rejects(
      () => G.executeResume(rig.rowFiber.ctx, resumeEntry, resumeEntry.generation,
        { action: 'pause', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
      (error) => error instanceof G.GoalToolError && error.key === 'error.goal.unsupportedArgs',
      '工具体复验：action 非 resume → error.goal.unsupportedArgs'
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

  rawTest('G：词典两语——目标继续族键集与关键原文（paused 限定／同一活动回合／不可用定义）', async () => {
    const keys = [
      'goal.continuation', 'tool.goal.description',
      'param.goal.action', 'param.goal.goal_id', 'param.goal.revision',
      'error.goal.notResumable', 'error.goal.noNewTurn',
      'error.goal.authorizationInvalid', 'error.goal.combinationUnsupported',
      'error.goal.staleRevision', 'error.goal.serviceUnavailable',
      'error.goal.invalidGoalId', 'error.goal.invalidRevision', 'error.goal.unsupportedArgs',
      'goal.definition.temporary', 'goal.definition.unavailable',
      'goal.error.unconfirmed',
      'render.goal.resumed', 'note.goal.resumed'
    ];
    for (const key of keys) {
      assert.ok(typeof textModule.t('en', key) === 'string' && textModule.t('en', key).length > 0, `en 档缺 ${key}`);
      assert.ok(typeof textModule.t('zh', key) === 'string' && textModule.t('zh', key).length > 0, `zh 档缺 ${key}`);
    }
    assert.equal(textModule.t('zh', 'error.goal.notResumable'),
      '当前目标不可继续（进行中（无论是否已停止自动续轮）、已受阻、已完成或轮次已用尽）；未继续目标。');
    assert.equal(textModule.t('en', 'error.goal.noNewTurn'),
      'This call does not belong to the same active turn or current step of the original session; no goal was resumed.');
    assert.equal(textModule.t('zh', 'error.goal.authorizationInvalid'),
      '无法确认本次调用的许可或执行者归属；未继续目标。请核对设置或使用 DSH 原有目标入口。');
    assert.equal(textModule.t('en', 'error.goal.combinationUnsupported'),
      'This tool accepts only direct tool calls from the top-level agent of the original session; no goal was resumed.');
    assert.equal(textModule.t('zh', 'goal.definition.temporary'),
      '目标继续已关闭；本定义当前不提供继续操作。');
    assert.equal(textModule.t('en', 'goal.definition.unavailable'),
      'Goal continuation is off. This definition is kept only because the host cannot remove it; no resume is provided.');
    assert.equal(textModule.t('zh', 'goal.error.unconfirmed'),
      '目标写入结果未确认；以 get_goal 核实当前状态，不自动重试。');
    assert.ok(!Object.prototype.hasOwnProperty.call(textModule.TEXT.en, 'error.goal.transitionRejected'),
      '旧键 error.goal.transitionRejected 已删除');
  });

  rawTest('G-COPY：工具说明与指引只描述 paused 与保留轮次，不含旧「停止自动续轮可继续／暂停后新回合」', async () => {
    for (const lang of ['en', 'zh']) {
      const copy = [
        textModule.t(lang, 'goal.continuation'),
        textModule.t(lang, 'tool.goal.description')
      ].join('\n');
      assert.doesNotMatch(copy, /停止自动续轮[^。；]*可继续|暂停后[^。；]*新回合|new turn|stopped goal/,
        `${lang} 档不得残留旧可继续条件`);
      assert.match(copy, lang === 'zh' ? /已暂停/ : /paused/, `${lang} 档必须说明 paused 限定`);
      assert.match(copy, lang === 'zh' ? /进行中/ : /active/, `${lang} 档必须说明 active 不能继续`);
    }
  });

  rawTest('G：接线行分派——toolName=async_goal 不注册全局工具；goal 状态流三档', async () => {
    const rig = await makeRig();
    assert.equal(rig.registered.get('async_goal') !== undefined, true, '资格成立即登记（登记不是许可）');
    assert.equal(rig.toolRuntime.view().tools.length, 4, '接线行自身不注册额外全局工具');
    const service = rig.rowFiber.ctx.get(G.GOAL_SERVICE_KEY, false);
    assert.ok(service !== undefined, '目标继续状态流服务必须在行装载时在场');
    assert.equal((await service.state()).status, 'unknown', '快照缺席 → 状态流 unknown 档');
    await rig.authorize(true);
    assert.equal((await service.state()).status, 'enabled', '开启 → enabled 档');
    await rig.authorize(false);
    assert.equal((await service.state()).status, 'disabled', '关闭 → disabled 档');
    await disposeRig(rig);
  });

  rawTest('G22：写前自拒零进入；宿主抛错／坏回执一律结果未知；恰一次提交；不自动重试', async () => {
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    const UNCONFIRMED_TEXT = {
      en: 'The goal write is unconfirmed; verify the current state with get_goal and do not auto-retry.',
      zh: '目标写入结果未确认；以 get_goal 核实当前状态，不自动重试。'
    };
    const setLang = (rig, lang) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true, agentLang: lang } }));
    };
    const expectUnconfirmed = async (tool, rig, label) => {
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT.en
          || String(error?.message ?? '') === UNCONFIRMED_TEXT.zh,
        `${label}：结果未知文案必须是 goal.error.unconfirmed 两语原文之一`
      );
    };

    const rigA = await armedRig();
    const toolA = simulateStep(rigA);
    await assert.rejects(
      () => toolA.execute({ action: 'resume', goal_id: 'goal-1', revision: 2 }, { agent: rigA.agentObj }),
      /does not match the current goal|与当前目标不一致/,
      '写前自拒（自有核对）→ 确定拒绝 staleRevision'
    );
    assert.equal(rigA.resumeCalls.length, 0, '写前自拒：resume 零进入');
    await disposeRig(rigA);

    // 宿主抛错：每语档独立夹具、独立许可，证明不自动重试。
    for (const lang of ['en', 'zh']) {
      const rig = await armedRig();
      let entered = 0;
      rig.goalImpl.resume = () => {
        entered += 1;
        throw new Error('host transition failed');
      };
      const tool = simulateStep(rig);
      setLang(rig, lang);
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT[lang],
        `宿主提交前抛错（${lang}）→ 逐字 goal.error.unconfirmed`
      );
      assert.equal(entered, 1, '每语档恰一次 resume、无第二次自动尝试');
      await disposeRig(rig);
    }

    // 宿主提交后观察者抛错：已入账但回执未知，不重试。
    for (const lang of ['en', 'zh']) {
      const rig = await armedRig();
      const original = rig.goalImpl.resume;
      let commits = 0;
      rig.goalImpl.resume = (agent, ref) => {
        original(agent, ref);
        commits += 1;
        throw new Error('observer threw after commit');
      };
      const tool = simulateStep(rig);
      const before = rig.sessionEvents.length;
      setLang(rig, lang);
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        (error) => String(error?.message ?? '') === UNCONFIRMED_TEXT[lang],
        `提交后抛错（${lang}）→ goal.error.unconfirmed`
      );
      assert.equal(commits, 1, '一次提交、不重试');
      assert.equal(rig.sessionEvents.length, before + 1, '已入账但回执未知：goal/change 恰一条');
      await disposeRig(rig);
    }

    for (const [label, makeResume] of [
      ['宿主同码错误', () => {
        const error = new Error('stale revision');
        error.code = 'GOAL_STALE_REVISION';
        throw error;
      }],
      ['同码普通 Error', () => {
        const error = new Error('goal write window check failed (forged)');
        error.code = 'ASYNC_TOOLS_GOAL_WINDOW';
        throw error;
      }],
      ['code/message getter 抛错', () => {
        throw Object.create(Error.prototype, {
          code: { get() { throw new Error('code getter threw'); } },
          message: { get() { throw new Error('message getter threw'); } }
        });
      }],
      ['伪造 symbol 标记的 Proxy', () => {
        throw new Proxy(new Error('after commit'), {
          get(target, key) { return typeof key === 'symbol' ? true : Reflect.get(target, key); }
        });
      }]
    ]) {
      const rig = await armedRig();
      rig.goalImpl.resume = makeResume;
      const tool = simulateStep(rig);
      await expectUnconfirmed(tool, rig, label);
      assert.equal(rig.resumeCalls.length, 0, `${label}：不经夹具正常路径`);
      await disposeRig(rig);
    }
  });

  rawTest('G22：坏回执各形态→结果未知；回执快照每字段只读一次', async () => {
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
    let calls = 0;
    for (const shape of badShapes) {
      // 每次坏回执都消费一次许可：重铺步骤、重新绑定，才是在测回执判定而不是许可耗尽。
      const tool = simulateStep(rig);
      rig.goalImpl.resume = () => { calls += 1; return shape; };
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj }),
        (error) => /unconfirmed|未确认/.test(String(error?.message ?? ''))
          && /get_goal/.test(String(error?.message ?? '')),
        `坏回执（${String(Object.prototype.toString.call(shape))}）→ 写入结果未知`
      );
    }
    assert.equal(calls, badShapes.length, '每形态恰一次 resume、零自动重试');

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
    rig.setGoal({ id: 'goal-1', revision: 3, phase: 'paused', activation: 'disarmed', roundsStarted: 1, maxGoalRounds: 10 });
    rig.goalImpl.resume = () => view;
    const tool = simulateStep(rig);
    const value = await tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.agentObj });
    assert.equal(value.status, 'completed');
    for (const key of ['id', 'revision', 'phase', 'activation', 'roundsStarted', 'maxGoalRounds']) {
      assert.equal(reads.get(key), 1, `回执字段 ${key} 只读一次`);
    }
    await disposeRig(rig);
  });

  rawTest('G-CHILD：非顶层 Agent 零登记；直达执行零写；移出根名册后拒绝；同 ID 换对象先撤旧再登记', async () => {
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    const using = async (rig, run) => {
      try { await run(rig); } finally { await disposeRig(rig); }
    };
    const registrationDelta = (rig, baseline) => ({
      tool: rig.registrations.tool - baseline.tool,
      section: rig.registrations.section - baseline.section,
      variable: rig.registrations.variable - baseline.variable
    });
    const NOTHING = { tool: 0, section: 0, variable: 0 };
    const traceQualification = (rig) => {
      const seen = [];
      const original = rig.agentPresets.inspectCompositions;
      rig.agentPresets.inspectCompositions = (ctx) => {
        seen.push(scopeModule.scopeOf(ctx));
        return original(ctx);
      };
      return seen;
    };

    await using(await armedRig(), async (rig) => {
      const baseline = { ...rig.registrations };
      const qualified = traceQualification(rig);
      rig.root.emit('agent/created', { agent: rig.childObj, source: 'child' });
      await flush();
      assert.equal(G.agentEntries.has(rig.childObj.id), false, '子 Agent 没有装配条目');
      assert.deepEqual(registrationDelta(rig, baseline), NOTHING, '子 Agent 三项都不登记');
      assert.equal(qualified.includes(rig.childKey), false, '子 Agent 不进入资格判定');
      rig.agents.list = () => [rig.agentObj, rig.childObj];
      await G.revalidateAll(rig.rowFiber.ctx);
      await flush();
      assert.equal(G.agentEntries.has(rig.childObj.id), false, '全量复验同样不给子 Agent 装配');
      assert.deepEqual(registrationDelta(rig, baseline), NOTHING, '全量复验通道三项零登记');
      rig.agents.roots = () => [rig.agentObj, rig.childObj];
      rig.root.emit('agent/created', { agent: rig.childObj, source: 'child' });
      await flush();
      const childEntry = G.agentEntries.get(rig.childObj.id);
      assert.ok(childEntry !== undefined && childEntry.agent === rig.childObj,
        '对照：在根名册中的 Agent 经同一通道被装配');
      assert.equal(qualified.includes(rig.childKey), true, '对照：在根名册中的 Agent 进入资格判定');
    });

    await using(await armedRig(), async (rig) => {
      const goalBefore = rig.goalImpl.get();
      const eventsBefore = rig.sessionEvents.length;
      const attempt = () => G.executeResume(rig.rowFiber.ctx, { agent: rig.childObj, generation: 1 }, 1,
        { action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.childObj });
      const authorizationInvalid = (error) => error instanceof G.GoalToolError
        && error.key === 'error.goal.authorizationInvalid';
      await assert.rejects(attempt, authorizationInvalid, '当前发起者是根 Agent：子 Agent 的调用拒绝');
      rig.agents.currentInitiator = () => rig.childObj;
      await assert.rejects(attempt, authorizationInvalid, '发起者是子 Agent 但根名册不含它：同样拒绝');
      assert.equal(rig.resumeCalls.length, 0, '两腿都零宿主 resume');
      assert.equal(rig.sessionEvents.length, eventsBefore, '会话事件数不变');
      assert.deepEqual(rig.goalImpl.get(), goalBefore, '目标状态不变');
      for (const name of ['get_goal', 'create_goal', 'update_goal']) {
        assert.ok(rig.registered.get(name) !== undefined, `原生 ${name} 仍在名册`);
      }
    });

    await using(await armedRig(), async (rig) => {
      rig.agents.roots = () => [rig.agentObj, rig.childObj];
      rig.root.emit('agent/created', { agent: rig.childObj, source: 'child' });
      await flush();
      const childEntry = G.agentEntries.get(rig.childObj.id);
      assert.ok(childEntry !== undefined && childEntry.agent === rig.childObj, '前置：子 Agent 在根名册中完成装配');
      const tool = rig.registered.get('async_goal');
      assert.equal(tool, childEntry.tool, '前置：名册里的 async_goal 是子 Agent 的已登记定义');
      const childEvents = rig.childObj.session.snapshotEvents();
      envelope(childEvents, 'turn/start', { turn: 2 });
      envelope(childEvents, 'step/start', { turn: 2, step: 1 });
      rig.boundary = { openTurnStartSeq: 0, lastStepStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
      const signal = stepSignal();
      const guard = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
      assert.equal(guard({ agent: rig.childObj, signal }), undefined, '守卫变量回调返回 undefined');
      rig.root.waterfall(rig.root, 'agent/pre-step', { agent: rig.childObj, turn: 2, step: 1, signal }, () => {});
      const admitted = childEntry.admission.get('2:1');
      assert.ok(admitted !== undefined && admitted.generation === childEntry.generation
        && admitted.consumed === false, '前置：子 Agent 取得当步许可');
      rig.agents.roots = () => [rig.agentObj];
      rig.agents.currentInitiator = () => rig.childObj;
      await assert.rejects(
        () => tool.execute({ action: 'resume', goal_id: 'goal-1', revision: 3 }, { agent: rig.childObj }),
        /Couldn’t verify this call’s permit|无法确认本次调用的许可/,
        '移出根名册后经已登记工具调用 → authorizationInvalid'
      );
      assert.equal(rig.resumeCalls.length, 0, '零宿主 resume');
      assert.equal(childEvents.length, 2, '子 Agent 会话事件数不变');
    });

    await using(await armedRig(), async (rig) => {
      rig.agents.roots = () => [];
      const guard = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
      assert.ok(typeof guard === 'function', '前置：守卫变量已登记');
      assert.equal(guard({ agent: rig.agentObj, signal: stepSignal() }), undefined, '守卫变量回调返回 undefined');
      assert.equal(rig.agentTool(), undefined, '工具已撤下');
      assert.equal(rig.promptSections.has(G.GOAL_SECTION_NAME), false, '指引段已撤下');
      assert.equal(rig.promptVariables.has(G.GOAL_VARIABLE_NAME), false, '守卫变量已撤下');
      assert.equal(G.agentEntries.size, 0, '没有装配条目在册');
    });

    await using(await makeRig(), async (rig) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
      const baseline = { ...rig.registrations };
      rig.agents.roots = () => [rig.agentObj, rig.childObj];
      const pending = G.registerForAgent(rig.rowFiber.ctx, rig.childObj);
      rig.agents.roots = () => [rig.agentObj];
      assert.equal(await pending, false, '资格判定让出期间移出根名册：复核不过，返回 false');
      await flush();
      assert.equal(G.agentEntries.has(rig.childObj.id), false, '不留下装配条目');
      assert.deepEqual(registrationDelta(rig, baseline), NOTHING, '子 Agent 三项零登记');
    });

    await using(await makeRig(), async (rig) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true } }));
      const baseline = { ...rig.registrations };
      const qualified = traceQualification(rig);
      const brokenRoots = [
        ['roots 抛错', () => { throw new Error('roots unavailable'); }],
        ['roots 返回非数组', () => ({ length: 1, 0: rig.agentObj, includes: (agent) => agent === rig.agentObj })]
      ];
      for (const [label, roots] of brokenRoots) {
        rig.agents.roots = roots;
        assert.doesNotThrow(() => rig.root.emit('agent/created', { agent: rig.agentObj, source: 'fresh' }),
          `${label}：agent/created 监听不向外抛错`);
        await flush();
        assert.deepEqual(registrationDelta(rig, baseline), NOTHING, `${label}：三项零登记`);
        assert.deepEqual(qualified, [], `${label}：不进入资格判定`);
      }
    });

    await using(await armedRig(), async (rig) => {
      const firstEntry = G.agentEntries.get(rig.agentObj.id);
      assert.ok(firstEntry !== undefined && rig.agentTool() === firstEntry.tool, '前置：根 Agent 已装配');
      const rebornAgent = () => {
        const reborn = { id: rig.agentObj.id, status: 'running', session: rig.agentObj.session, ctx: rig.agentCtx };
        rig.agents.get = (id) => (id === reborn.id ? reborn : id === rig.childObj.id ? rig.childObj : undefined);
        rig.agents.list = () => [reborn];
        rig.agents.currentInitiator = () => reborn;
        rig.agents.roots = () => [reborn];
        return reborn;
      };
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

  rawTest('G-LANG：定义语言跟随——同会话切语后下一次组稿就地改写；换语失败撤装配且不改写', async () => {
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    const { t } = textModule;
    const PARAM_TEXTS = [
      ['action', 'param.goal.action'], ['goal_id', 'param.goal.goal_id'], ['revision', 'param.goal.revision']
    ];
    const expectTexts = (tool, lang, label) => {
      assert.equal(tool.description, t(lang, 'tool.goal.description'), `${label}：工具说明是 ${lang} 档`);
      for (const [key, name] of PARAM_TEXTS) {
        assert.equal(tool.parameters.properties[key].description, t(lang, name), `${label}：参数 ${key} 的说明是 ${lang} 档`);
      }
    };
    const broadcast = async (rig, agentLang) => {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true, agentLang } }));
      G.refreshAuthorization(rig.rowFiber.ctx);
      await G.revalidateAll(rig.rowFiber.ctx);
      await flush();
    };
    const langRig = async (agentLang, run) => {
      const rig = await makeRig();
      try {
        await broadcast(rig, agentLang);
        // 语言变更从下一次组稿起生效：由守卫变量就地改写定义文本。
        const guard = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
        assert.ok(typeof guard === 'function', `前置：${agentLang} 档下守卫变量已登记`);
        guard({ agent: rig.agentObj, signal: stepSignal() });
        assert.ok(rig.agentTool() !== undefined, `前置：${agentLang} 档下已装配`);
        await run(rig);
      } finally {
        await disposeRig(rig);
      }
    };
    const guardOf = (rig) => {
      const provider = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
      assert.ok(typeof provider === 'function', '前置：组稿期守卫变量已登记');
      return provider;
    };

    await langRig('zh', async (rig) => {
      expectTexts(rig.agentTool(), 'zh', '冷启动 zh 快照下装配');
    });

    await langRig('en', async (rig) => {
      const entry = G.agentEntries.get(rig.agentObj.id);
      const generation = entry.generation;
      const tool = rig.agentTool();
      const parameters = tool.parameters;
      const registerCalls = rig.registrations.tool;
      expectTexts(tool, 'en', 'en 档下装配');
      for (const lang of ['zh', 'en']) {
        await broadcast(rig, lang);
        assert.equal(guardOf(rig)({ agent: rig.agentObj, signal: stepSignal() }), undefined, `${lang}：守卫变量回调返回 undefined`);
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
        const descriptionsBefore = PARAM_TEXTS.map(([key]) => tool.parameters.properties[key]?.description);
        await broadcast(rig, 'zh');
        const guard = guardOf(rig);
        let returned = 'unset';
        assert.doesNotThrow(() => { returned = guard({ agent: rig.agentObj, signal: stepSignal() }); },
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

  const seamTest = await hostTestByProbe(systemPromptHostModule === undefined);
  seamTest('G-LANG 接缝锁：真 dsh-system-prompt 组稿先求守卫变量、后收集工具定义——切换语言后同一次组稿收集到新语言', async () => {
    const { seedSnapshot, snapshotFromConfig } = settingsModule;
    const { t } = textModule;
    const rig = await makeRig();
    const seam = new cordisModule.Context();
    let seamFiber;
    try {
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true, agentLang: 'en' } }));
      G.refreshAuthorization(rig.rowFiber.ctx);
      await flush();
      const tool = rig.agentTool();
      const guard = rig.promptVariables.get(G.GOAL_VARIABLE_NAME);
      assert.ok(tool !== undefined && typeof guard === 'function', '前置：守卫变量与已登记定义在场');
      seamFiber = await mountOn(seam, systemPromptHostModule.SystemPrompt, {});
      await flush();
      assert.equal(seamFiber.state, 2, '真 SystemPrompt 服务必须激活');
      seam.systemPrompt.variable(G.GOAL_VARIABLE_NAME, guard);
      seam.systemPrompt.tools(() => ({ schemas: [tool] }));
      const signal = stepSignal();
      const before = await seam.systemPrompt.assemble({ agent: rig.agentObj, signal });
      assert.equal(before.tools.length, 1, '真组稿收集到本行登记的 async_goal');
      assert.equal(before.tools[0].description, t('en', 'tool.goal.description'), '切换前：en 档说明');
      seedSnapshot(snapshotFromConfig({ settings: { agentManageGoal: true, agentLang: 'zh' } }));
      G.refreshAuthorization(rig.rowFiber.ctx);
      const after = await seam.systemPrompt.assemble({ agent: rig.agentObj, signal });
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
