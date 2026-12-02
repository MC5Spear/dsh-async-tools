/**
 * `async_agent` 的单元测试（需求 §2.3 子代理派生与 §3.1 预设 persona 的机制半边；
 * §2.3.1 公共参数兼容、§2.3.2 模型选择实时口径）。
 *
 * 假件纪律：
 * - 假 `subagents` 只实现被测代码真正调用的 `getProvider` / `resolveMaxDepth` / `startActivation`；
 * - **前台 `start` 是哨兵**：记录调用并抛可读错误——实现改走前台路径时，
 *   红因一目了然而不是泛型 TypeError；
 * - **回执形状与宿主 `SubagentActivation` 一致**：`{ childId, result, dispose }`；
 *   `result` 默认**永不落定**——execute 能带着它返回，本身就是"立返不 await
 *   result"的行为证明；测试按需经 `settleActivation` 落定两个分支；
 *   `dispose` 是哨兵：记录并抛可读错误（本包任何路径都不得调用它，设计 §3.3）；
 * - **零等待原语记录器**：`timer`/`on` 只记录不干活——"立返"由
 *   `execute` 全程零调用来证明，形状断言证明不了"没等"；
 * - **假 `subagentModelSelection` 服务**（§2.3.2 实时口径）：`.current()` 可配
 *   （enabled／allowedModels／抛错／逐次脚本），每次读取计数——「现读、重读」
 *   都有可失败判据；服务缺席形态覆盖 §2.3.2 的可读拒绝；
 * - **假 `llm` 服务**（创建前预检）：`resolveCallConfig` 记录参数，可配抛错；
 * - 父路由经 `parentAgentOptionsForDelegation`（真函数）读
 *   `agent.session.requestHeader()`——与 driver 的 `resolveChildAgentOptions`
 *   同一数据源，假件按宿主形态造。
 */
import assert from 'node:assert/strict';
import { hostTestByProbe, hostTestFor, loadOfflineSafe } from './_host-gate.mjs';
import { resolveConfig } from '../lib/config.js';
import { makeConfigView } from '../lib/config-view.js';
import { TEXT } from '../lib/text.js';
import { validateJsonSchemaValue, checkedTool, pinSubagentForm } from './_helpers.mjs';

// 宿主链动态守卫：`lib/agent.js`（→ dsh-tools / dsh-subagent）与 `lib/index.js`
// （refreshToolDescriptions 所在，经 ask-takeover → dsh-llm 拉进宿主包）在离线
// 形态缺席——全部用例自跳过并打印理由（ci.yml offline 作业的契约）。
const agentModule = await loadOfflineSafe('../lib/agent.js');
const hostModule = await loadOfflineSafe('../lib/index.js');
const { createAgentTool } = agentModule ?? {};
const { refreshToolDescriptions } = hostModule ?? {};
const hostTest = await hostTestFor('../lib/agent.js', '../lib/index.js');

// 形态基线（设计 §7.4.1／§7.4.7）：本文件既有断言全部钉 rc.1 嵌套形态——
// startActivation spec 的 request 形状、supported 键清单、回执行与 effort 预检
// 的嵌套口径。`node --test --test-isolation=none` 下形态记忆是**进程级单例**，
// 文件加载即显式 pin，绿读数不依赖 DSAT_HOST_MODULES 锚树版本；扁平形态
//（rc.2+）的分档锚在 test/host-contract.test.mjs，用例内 pin／复原不串扰本文件。
pinSubagentForm('nested');

/** 白名单基线：`zai/glm-5.3` 与父路由 `deepseek-official/deepseek-flash` 都在。 */
const ROUTES = [
  { provider: 'zai', model: 'glm-5.3' },
  { provider: 'deepseek-official', model: 'deepseek-flash' }
];

/**
 * 构造测试环境：假 subagents 服务 + 假模型选择服务 + 假 llm + 零等待原语记录器。
 *
 * @param {object} [options]
 * @param {Record<string, object>} [options.providers] 注册表（默认 spawn/fork 都支持
 *   continuable＋agentOptions；spawn 额外声明 agentPreset 能力）。
 * @param {object|'absent'|'throws'|Array} [options.selection] 模型选择服务形态：
 *   对象=恒定状态；'absent'=服务缺席；'throws'=current() 抛错；数组=逐次脚本
 *   （首读／重读逐项消费，耗尽后重复末项——开关中途翻转的可失败判据）。
 * @param {object} [options.rowConfig] 行级委托键（agentOptions/agentPreset/
 *   allowedAgentPresets——自定义行形态，需求 §2.3.1）。
 * @param {number|Array} [options.maxDepth] 宿主深度上限解析脚本（§3.3 AG-01）：
 *   数值=恒定返回；数组=逐次脚本（耗尽后重复末项）；缺省=undefined——宿主真实
 *   缺省是 1，受控缺省走 undefined 以保持既有用例的 request 形状断言不变，数值
 *   路径（含 0）由显式脚本触发；抛错形态由用例直接覆写 resolveMaxDepth。
 * @param {string} [options.llmMode] 'ok'（默认）｜'absent'｜'reject'。
 * @returns {object} 环境与探针。
 */
function agentEnv({ providers, selection = { enabled: true, allowedModels: ROUTES }, rowConfig, llmMode = 'ok', maxDepth } = {}) {
  const registry = providers ?? {
    spawn: {
      name: 'spawn',
      prepareContinuable() {},
      capabilities: { agentOptions: true, agentPreset: true }
    },
    fork: { name: 'fork', prepareContinuable() {}, capabilities: { agentOptions: true } }
  };
  const getProviderQueries = [];
  const activations = [];
  const resolveMaxDepthCalls = [];
  /** 每次派生的 result 落定器（resolve/reject），测试按需驱动观察通道两分支。 */
  const settlers = [];
  /** dispose 哨兵记录：本包任何路径不得调用（设计 §3.3）。 */
  const disposeCalls = [];
  /** 前台哨兵：宿主公开接口没有前台 `start`——实现若走它，当场可读地红。 */
  const foregroundStarts = [];
  const timerUses = [];
  const onUses = [];

  const subagents = {
    getProvider(name) {
      getProviderQueries.push(name);
      return Object.prototype.hasOwnProperty.call(registry, name) ? registry[name] : undefined;
    },
    // 假深度上限解析（§3.3 AG-01）：逐次脚本式，与假模型选择服务同款；记录实参
    // 供「恰以 undefined 调用、每次一次」判据使用。
    resolveMaxDepth(configured) {
      resolveMaxDepthCalls.push(configured);
      if (Array.isArray(maxDepth)) {
        const item = maxDepth[Math.min(resolveMaxDepthCalls.length - 1, maxDepth.length - 1)];
        if (item instanceof Error) throw item;
        return item;
      }
      return maxDepth;
    },
    async startActivation(call) {
      activations.push(call);
      let resolve;
      let reject;
      const result = new Promise((res, rej) => { resolve = res; reject = rej; });
      settlers.push({ resolve, reject });
      return {
        childId: `child-${activations.length}`,
        result,
        dispose() {
          disposeCalls.push(activations.length);
          throw new Error('[test sentinel] activation.dispose was called — async_agent must never dispose (host owns the activation lifecycle)');
        }
      };
    },
    // 哨兵：**调用**即记录并抛（访问本体会返回这个函数，不访问实现就测不到）。
    start(_provider, _request) {
      foregroundStarts.push({ provider: _provider, request: _request });
      throw new Error('[test sentinel] ctx.subagents.start was called — async_agent must delegate via startActivation only');
    }
  };

  // 假模型选择服务（§2.3.2）：读取计数＋逐次脚本。
  const selectionReads = [];
  const script = Array.isArray(selection) ? [...selection] : null;
  const selectionService = selection === 'absent' ? undefined : {
    current() {
      selectionReads.push(selectionReads.length);
      if (selection === 'throws') throw new Error('enabled with empty allowed list');
      if (script !== null) {
        const item = script[Math.min(selectionReads.length - 1, script.length - 1)];
        if (item instanceof Error) throw item;
        return item;
      }
      return selection;
    }
  };

  // 假 llm 服务（创建前预检）：记录调用，可配抛错。
  const preflightCalls = [];
  const llm = llmMode === 'absent' ? undefined : {
    async resolveCallConfig(config, signal) {
      preflightCalls.push({ config, signal });
      if (llmMode === 'reject') throw new Error('unknown reasoning effort "absurd"');
      return { config, signal };
    }
  };

  const ctx = {
    subagents,
    sessionProjections: { stateOf() { return null; } },
    get(name) {
      if (name === 'subagentModelSelection') return selectionService;
      if (name === 'llm') return llm;
      return undefined;
    },
    timer: {
      timeout(...args) { timerUses.push(['timeout', ...args]); return () => {}; },
      interval(...args) { timerUses.push(['interval', ...args]); return () => {}; }
    },
    on(...args) { onUses.push(args); return () => {}; }
  };

  let rawConfig = rowConfig ?? {};
  let current = resolveConfig(rawConfig);
  const view = makeConfigView(() => current);

  return {
    ctx,
    view,
    getProviderQueries,
    activations,
    resolveMaxDepthCalls,
    settlers,
    disposeCalls,
    foregroundStarts,
    timerUses,
    onUses,
    selectionReads,
    preflightCalls,
    registry,
    /** 落定第 i 次（默认最近一次）派生的 result——驱动观察通道的两个分支。 */
    settleActivation(index) { return settlers.at(index ?? -1); },
    /** 模拟设置改写：与既有配置**合并**（行级一次性键不随设置快照丢失），视图按次现取。 */
    setConfig(raw) { rawConfig = { ...rawConfig, ...raw }; current = resolveConfig(rawConfig); },
    getConfig() { return current; }
  };
}

/** 父路由假件：宿主形态——`agent.session.requestHeader()?.config` 优先（同一数据源），
 *  `options` 恒在（真函数解构它；requestHeader 有 config 时被覆盖性忽略）。 */
const EXEC_AGENT = {
  id: 'session-parent-1',
  options: {},
  session: {
    requestHeader() {
      return { config: { provider: 'deepseek-official', model: 'deepseek-flash' } };
    }
  }
};
const EXEC = { agent: EXEC_AGENT };

hostTest('async_agent：立返 started + agent_id，note 含可复制的等待调用与生效数字（R13/R5）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  const result = await tool.execute({ description: '调研甲', prompt: '完成调研并报告三个要点。' }, EXEC);

  assert.equal(result.status, 'started');
  assert.equal(result.agent_id, 'child-1');
  // note 里的数字现读现取（默认 defaultWaitMs=30000）；改设置后必须跟着变（下一条用例）。
  assert.match(result.note, /async_wait\(targets=\[\{kind:"agent", id:"child-1"\}\], wait_ms=30000\)/,
    'note 必须给出可复制的下一步调用，数字取自生效配置');
  assert.match(result.note, /arrives as its own message in the conversation/);
  // 模型只看得见 render——agent_id 必须出现在 render 文本里。
  const rendered = tool.output.render({}, result);
  assert.match(rendered[0].text, /child-1/, 'render 文本必须含 agent_id（模型可见层）');
});

hostTest('async_agent：note 示例数字随 defaultWaitMs 设置变化（现读现取，R5）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  // 显式 minWaitMs：保留合法显式下限的同时给出合法组合（出厂 20000 会把
  // 1234 顶爆配对校验——本用例测的是示例数字现读现取，不是下限行为）。
  env.setConfig({ defaultWaitMs: 1234, minWaitMs: 250 });
  const result = await tool.execute({ description: '调研乙', prompt: '报告。' }, EXEC);
  assert.match(result.note, /wait_ms=1234/);
});

hostTest('async_agent：startActivation 恰一次，spec 逐字段与宿主契约一致且不含透传键（R13）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));
  const exec = { agent: EXEC_AGENT, signal: new AbortController().signal };

  await tool.execute({ description: '标签甲', prompt: '任务书。' }, exec);

  assert.equal(env.activations.length, 1, '恰调用一次');
  const call = env.activations[0];
  assert.equal(call.provider, 'spawn');
  assert.equal(call.label, '标签甲', '展示名走 startActivation 顶层 label');
  assert.equal(call.delivery, 'parent', '投递策略固定 parent：答案经宿主通知进入父会话');
  assert.equal(call.signal, exec.signal, '创建 signal 传 exec.signal（只管发布前取消）');
  assert.deepEqual(call.request.prompt, [{ type: 'text', text: '任务书。' }]);
  assert.equal(call.request.parent, EXEC_AGENT, 'parent 必须是 exec.agent（宿主校验注册表同一活 Agent）');
  // 参数集合=结构保证：无任何路由／预设请求时 request 的键集恰 prompt/parent；
  // spec 顶层恰五键（label/delivery/signal 是顶层字段，不进 request）。
  assert.deepEqual(Object.keys(call.request).sort(), ['parent', 'prompt']);
  assert.deepEqual(Object.keys(call).sort(), ['delivery', 'label', 'provider', 'request', 'signal']);
});

hostTest('async_agent：名单命中的 provider+model → 现读策略＋预检＋启动前重读，agentOptions 恰两键（§2.3.2）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));
  const exec = { agent: EXEC_AGENT, signal: new AbortController().signal };

  const result = await tool.execute(
    { description: '审查文档', prompt: '完成审查并报告要点。', provider: 'zai', model: 'glm-5.3' },
    exec
  );

  // 通道：requested 经 request.agentOptions 交给 driver 合并（继承/覆盖都在宿主侧）。
  assert.equal(env.activations.length, 1);
  assert.deepEqual(env.activations[0].request.agentOptions, { provider: 'zai', model: 'glm-5.3' });
  assert.match(result.note, /Child LLM route: zai\/glm-5\.3 \(requested\)\./, 'note 必须回执实际请求的路由');
  // 实时口径：current() 至少两次（合并前读一份＋启动前重读一份）。
  assert.ok(env.selectionReads.length >= 2,
    `策略必须现读＋启动前重读（实读 ${String(env.selectionReads.length)} 次）`);
  // 创建前预检：llm.resolveCallConfig 收到有效路由与创建 signal。
  assert.equal(env.preflightCalls.length, 1, '预检恰一次');
  assert.deepEqual(env.preflightCalls[0].config, { provider: 'zai', model: 'glm-5.3' });
  assert.equal(env.preflightCalls[0].signal, exec.signal);
});

hostTest('async_agent：名单中途撤回（重读）→ routeRecheckFailed 撤销口径可读拒绝且零派生（§2.3.2、设计 §3.3 诊断③）', async () => {
  // 脚本：首读 enabled＋名单含 zai/glm-5.3；重读时名单已撤走该路由。
  const env = agentEnv({
    selection: [
      { enabled: true, allowedModels: [{ provider: 'zai', model: 'glm-5.3' }] },
      { enabled: true, allowedModels: [{ provider: 'x', model: 'y' }] }
    ]
  });
  const tool = createAgentTool(env.ctx, env.view);

  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC),
    /allowed list re-read immediately before the start no longer contains the selected route|async_list_subagent_models/
  );
  assert.deepEqual(env.activations, [], '重读撤回不得派生');
});

hostTest('async_agent：开关中途关闭（重读）→ selectionDisabled 可读拒绝且零派生（§2.3.2、设计 §3.3 诊断②）', async () => {
  const env = agentEnv({
    selection: [
      { enabled: true, allowedModels: ROUTES },
      { enabled: false, allowedModels: ROUTES }
    ]
  });
  const tool = createAgentTool(env.ctx, env.view);

  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC),
    /explicit child model selection is currently disabled|omit provider/
  );
  assert.deepEqual(env.activations, [], '开关关闭不得派生');
});

hostTest('async_agent：重读读取失败 → routeRecheckReadFailed 带原错的可读拒绝且零派生（设计 §3.3 诊断①）', async () => {
  // 脚本：首读正常；重读抛传输错误——读取失败≠设置已变化，文案须带真实原错
  // 并保留重试/查询出路，不得误报名单撤销（routeRecheckFailed）。
  const env = agentEnv({
    selection: [
      { enabled: true, allowedModels: [{ provider: 'zai', model: 'glm-5.3' }] },
      new Error('settings transport unavailable')
    ]
  });
  const tool = createAgentTool(env.ctx, env.view);

  let caught;
  try {
    await tool.execute({ description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, '必须以可读错误拒绝');
  assert.match(String(caught?.message), /re-reading the model-selection settings right before the start failed: settings transport unavailable/);
  assert.match(String(caught?.message), /no subagent was started — retry the call, or re-check the current routes with async_list_subagent_models/,
    '出路半句（重试＋查询工具）必须随行');
  assert.deepEqual(env.activations, [], '重读读取失败不得派生');
});

hostTest('async_agent：重读读取失败的完整原错进操作者日志——模型侧截断、stderr 不截断（§6.3）', async () => {
  // 原错长于模型侧 500 字符上限：stderr 通告必须带全文（单行化、不截断），
  // 模型侧只吃截断段。两侧口径的分离在此落锚——实现若把 stderr 也回退到
  // 截断段，本用例必红。
  const tail = 'x'.repeat(600);
  const env = agentEnv({
    selection: [
      { enabled: true, allowedModels: [{ provider: 'zai', model: 'glm-5.3' }] },
      new Error(`settings transport unavailable - ${tail}`)
    ]
  });
  const tool = createAgentTool(env.ctx, env.view);
  const captured = await captureStderr(async () => {
    let caught;
    try {
      await tool.execute({ description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error, '必须可读拒绝');
    assert.ok(!caught.message.includes(tail), '模型侧只吃截断段（600 字符尾不得整段在场）');
  });
  const lines = captured.split('\n');
  const notice = lines.find((line) => line.includes('子代理启动前重读模型选择设置失败'));
  assert.ok(notice !== undefined, '重读读取失败必须有一行操作者日志');
  assert.ok(notice.includes(tail), 'stderr 通告携带未截断的完整原错（600 字符尾整段在场）');
  assert.deepEqual(env.activations, [], '零派生保持');
});

hostTest('async_agent：未传模型 → request 不带 agentOptions 键，note 报告继承的父路由；策略零读取（§2.3.2）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  const result = await tool.execute({ description: '调研甲', prompt: '任务。' }, EXEC);

  assert.equal('agentOptions' in env.activations[0].request, false,
    '未选择路由时 request 必须不带 agentOptions 键（driver 走父继承）');
  // 父路由现读：与 driver 的 resolveChildAgentOptions 同一数据源（requestHeader().config）。
  assert.match(result.note, /Child LLM route: deepseek-official\/deepseek-flash \(inherited from this agent\)\./);
  // 纯默认/继承不读策略（§2.3.2）：名单变化不影响这条路径。
  assert.deepEqual(env.selectionReads, [], '未选择路由时不得读模型选择设置（纯继承不进策略）');
  assert.deepEqual(env.preflightCalls, [], '无路由请求且无路由类配置默认时不预检');
});

hostTest('async_agent：未声明键显式报错并零派生——零容忍的对冲（R13）；基础键集含 cwd/reasoning_effort', async () => {
  for (const extra of [
    { run_in_background: true },
    { persona: 'reviewer' },
    { max_depth: 2 },
    { foo: 'bar', another: 1 }
  ]) {
    const env = agentEnv();
    const tool = createAgentTool(env.ctx, env.view);
    const args = { description: 'x', prompt: 'y', ...extra };
    const promise = tool.execute(args, EXEC);
    // 错误要点名实际键名、枚举支持键（两个半句都锁——删掉"supported"枚举半句
    // 会把模型引向宿主 subagent 工具参数集合的错误猜测）。
    await assert.rejects(
      promise,
      new RegExp(`unsupported argument\\(s\\): ${Object.keys(extra).join(', ').replace(/[.()*+?^${}|[\]\\]/g, '\\$&')}`)
    );
    await assert.rejects(
      tool.execute(args, EXEC),
      /supported: description, prompt, cwd, provider, model, reasoning_effort/
    );
    assert.deepEqual(env.activations, [], '报错路径不得派生');
  }
});

hostTest('async_agent：agent_preset 在未配置允许集合的行上属未声明键（需求 §2.3.1 条件参数）', async () => {
  const env = agentEnv();
  const tool = createAgentTool(env.ctx, env.view);
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', agent_preset: 'reviewer' }, EXEC),
    /unsupported argument\(s\): agent_preset/
  );
  assert.deepEqual(env.activations, []);
  // 本包两份预设的工具行不配置这些键：参数表面不得出现 agent_preset。
  assert.equal('agent_preset' in tool.parameters.properties, false, '未配置行不得暴露 agent_preset');
});

hostTest('async_agent：配置了允许集合的行——agent_preset 暴露、校验、透传与缺省默认（§2.3.1）', async () => {
  const env = agentEnv({
    rowConfig: { allowedAgentPresets: ['reviewer', 'writer'], agentPreset: 'writer' }
  });
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  // ① 参数暴露（spawn 声明 agentPreset 能力）＋文案列出可选值。
  assert.ok(tool.parameters.properties.agent_preset, '配置行必须暴露 agent_preset');
  assert.match(tool.parameters.properties.agent_preset.description, /reviewer, writer/);

  // ② 显式选择在允许集合内：透传到 request.agentPreset。
  await tool.execute({ description: '甲', prompt: '任务。', agent_preset: 'reviewer' }, EXEC);
  assert.equal(env.activations[0].request.agentPreset, 'reviewer');

  // ③ 缺省用行配置默认（与宿主同款：config.agentPreset 也是携带值）。
  await tool.execute({ description: '乙', prompt: '任务。' }, EXEC);
  assert.equal(env.activations[1].request.agentPreset, 'writer');

  // ④ 集合外的值：可读拒绝且零派生。
  await assert.rejects(
    tool.execute({ description: '丙', prompt: '任务。', agent_preset: 'nope' }, EXEC),
    /agent_preset must be one of: reviewer, writer/
  );
  assert.equal(env.activations.length, 2, '越界预设不得派生');
});

hostTest('async_agent：后端不支持独立预设 → 参数 schema 与校验集合同步收窄；行配置默认仍按能力可读拒绝（§2.3.2 四处同步）', async () => {
  const env = agentEnv({
    rowConfig: { allowedAgentPresets: ['reviewer'] }
  });
  // 后端名在建工具前就指向 fork：构建期即知不支持 → 不暴露 agent_preset。
  env.setConfig({ subagentProvider: 'fork' });
  const tool = createAgentTool(env.ctx, env.view);
  assert.equal('agent_preset' in tool.parameters.properties, false,
    '构建时已知后端不支持 → 不暴露 agent_preset');

  // 校验集合与暴露的参数键同步重算（设计 §5.2）：后端不支持时 agent_preset 是
  // 未声明键——显式传入报 unsupported argument，静默吞键没有窗口。
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', agent_preset: 'reviewer' }, EXEC),
    /unsupported argument\(s\): agent_preset/
  );
  assert.deepEqual(env.activations, [], '未声明键路径不得派生');

  // 行配置默认预设（无显式参数）走能力拒绝：fork 未声明 agentPreset 能力，
  // presetNoBackend 在派生前可读拒绝（设计 §3.3 的错误类经默认路径保留）。
  const envDefault = agentEnv({
    rowConfig: { allowedAgentPresets: ['reviewer'], agentPreset: 'reviewer' }
  });
  envDefault.setConfig({ subagentProvider: 'fork' });
  await assert.rejects(
    createAgentTool(envDefault.ctx, envDefault.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    /"fork" does not support independent agent preset selection/
  );
  assert.deepEqual(envDefault.activations, [], '后端不支持不得派生');
});

hostTest('async_agent：cwd 透传（缺省不带键），不影响其余通道（§2.3.1）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  await tool.execute({ description: '甲', prompt: '任务。', cwd: '/build/sub' }, EXEC);
  assert.equal(env.activations[0].request.cwd, '/build/sub', 'cwd 原样透传（解析在宿主）');

  await tool.execute({ description: '乙', prompt: '任务。' }, EXEC);
  assert.equal('cwd' in env.activations[1].request, false, '缺省不带 cwd 键（继承父当前有效目录）');
});

hostTest('async_agent：reasoning_effort 可单独指定——按有效路由校验、附注回执、预检带强度（§2.3.1）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  const result = await tool.execute({ description: '甲', prompt: '任务。', reasoning_effort: 'high' }, EXEC);

  // 有效路由 = 配置默认⊕父值 = 父路由（在名单内）→ 通过；agentOptions 恰强度一键。
  assert.deepEqual(env.activations[0].request.agentOptions, { reasoningEffort: 'high' });
  assert.match(result.note, /\(reasoning effort: high\)/, 'note 必须回执推理强度');
  assert.deepEqual(env.preflightCalls[0].config,
    { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
    '预检按最终有效路由＋强度（父继承参与：无路由默认且未换路由）');
  // 策略现读：effort-only 请求也是显式请求（宿主 assertAllowedModelSelection 同口径）。
  assert.ok(env.selectionReads.length >= 2);
});

hostTest('async_agent：reasoning_effort 的有效路由不在名单 → 可读拒绝（effort-only 也查名单）', async () => {
  // 名单只含 zai/glm-5.3；父路由 deepseek-official 不在。
  const env = agentEnv({
    selection: { enabled: true, allowedModels: [{ provider: 'zai', model: 'glm-5.3' }] }
  });
  const tool = createAgentTool(env.ctx, env.view);

  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', reasoning_effort: 'high' }, EXEC),
    /route "deepseek-official\/deepseek-flash" is not allowed by the current model-selection settings/
  );
  assert.deepEqual(env.activations, [], '名单外有效路由不得派生');
});

hostTest('async_agent：reasoning_effort 空串拒绝（与 provider/model 同款非空纪律）', async () => {
  const env = agentEnv();
  const tool = createAgentTool(env.ctx, env.view);
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', reasoning_effort: '' }, EXEC),
    /reasoning_effort` must be non-empty/
  );
  assert.deepEqual(env.activations, []);
});

hostTest('async_agent：路由合并——行配置默认在无请求时携带；同路由保留配置强度；换路由丢配置强度（§2.3.1）', async () => {
  // 行配置了路由类默认（触发携带与预检；宿主 requiresRoutePreflight 同形）。
  const env = agentEnv({
    rowConfig: { agentOptions: { provider: 'zai', model: 'glm-5.3', reasoningEffort: 'low' } }
  });
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  // ① 无显式请求：配置默认原样携带。
  const first = await tool.execute({ description: '甲', prompt: '任务。' }, EXEC);
  assert.deepEqual(env.activations[0].request.agentOptions,
    { provider: 'zai', model: 'glm-5.3', reasoningEffort: 'low' },
    '无请求时携带行配置默认（不携带则父继承交宿主派生侧）');
  assert.equal(env.preflightCalls.length, 1, '路由类配置默认也触发创建前预检');
  // 回执行按携带值逐值标注来源（A-F05）：路由与强度都来自行配置 → 工具配置
  // 默认档，不谎称继承父路由。
  assert.match(first.note, /Child LLM route: zai\/glm-5\.3 \(tool-configured default\)\./);
  assert.match(first.note, /\(reasoning effort: low, tool-configured default\)/);
  // 配置默认路由按名单校验吗？——不：显式请求才查名单（宿主同口径）。
  assert.deepEqual(env.selectionReads, [], '无显式请求不读模型选择设置');

  // ② 同路由请求不带强度：配置强度保留（显式请求档回执）。
  const second = await tool.execute({ description: '乙', prompt: '任务。', provider: 'zai', model: 'glm-5.3' }, EXEC);
  assert.deepEqual(env.activations[1].request.agentOptions,
    { provider: 'zai', model: 'glm-5.3', reasoningEffort: 'low' },
    '同路由换模型值相同 → 配置强度保留');
  assert.match(second.note, /Child LLM route: zai\/glm-5\.3 \(requested\)\./);
  assert.match(second.note, /\(reasoning effort: low, tool-configured default\)/);

  // ③ 换路由不带强度：配置强度丢弃（换路由未指定 → 不沿用旧路由强度）。
  await tool.execute(
    { description: '丙', prompt: '任务。', provider: 'deepseek-official', model: 'deepseek-flash' },
    EXEC
  );
  assert.deepEqual(env.activations[2].request.agentOptions,
    { provider: 'deepseek-official', model: 'deepseek-flash' },
    '换路由且未指定强度 → 配置默认的强度不携带');
});

hostTest('async_agent：非路由类配置默认（仅 maxTokens）参与携带但不触发预检（requiresRoutePreflight 同形）', async () => {
  const env = agentEnv({ rowConfig: { agentOptions: { maxTokens: 4096 } } });
  const tool = createAgentTool(env.ctx, env.view);

  await tool.execute({ description: '甲', prompt: '任务。' }, EXEC);
  assert.deepEqual(env.activations[0].request.agentOptions, { maxTokens: 4096 },
    '配置的非路由默认仍携带（它是行配置 agentOptions）');
  assert.deepEqual(env.preflightCalls, [], '仅 maxTokens 不触发路由预检');
});

hostTest('async_agent：后端路由默认参与合并——无请求时默认⊕行配置为携带值（§2.3.1）', async () => {
  const env = agentEnv({
    providers: {
      spawn: {
        name: 'spawn',
        prepareContinuable() {},
        capabilities: { agentOptions: true },
        agentRouteDefaults: { provider: 'zai', model: 'glm-5.3' }
      }
    },
    rowConfig: { agentOptions: { reasoningEffort: 'low' } }
  });
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  const result = await tool.execute({ description: '甲', prompt: '任务。' }, EXEC);
  // 行配置无路由键 → 不触发预检、不折后端默认（宿主 requiresRoutePreflight 同形）；
  // 这里行配置带 reasoningEffort（路由类）→ 触发：默认路由 ⊕ 行配置强度。
  assert.deepEqual(env.activations[0].request.agentOptions,
    { provider: 'zai', model: 'glm-5.3', reasoningEffort: 'low' });
  assert.equal(env.preflightCalls.length, 1);
  // 回执来源分档（A-F05）：路由无行配置键 → 后端默认档；强度有行配置键 →
  // 工具配置默认档——两者并存时行配置覆盖，各归其位。
  assert.match(result.note, /Child LLM route: zai\/glm-5\.3 \(backend route default\)\./);
  assert.match(result.note, /\(reasoning effort: low, tool-configured default\)/);
});

hostTest('async_agent：指定路由但 provider 未声明 agentOptions 能力 → 当场报错且零派生（零容忍）', async () => {
  // 假件形状与宿主注册表保持一致：后端对象带 capabilities 字典；这里造一个不声明的。
  // UI-SETTINGS-AX-DESCRIPTION：后端不声明 agentOptions 时，路由三键在参数表与
  // 校验集合同步移除——携带它们首先按未声明键拒绝（supported 清单不含路由键），
  // 不再等到步 9b 的 agentOptions 文案；描述侧同步换 p4NoRoute 档。
  const env = agentEnv({
    providers: { legacy: { name: 'legacy', prepareContinuable() {}, capabilities: {} } }
  });
  env.setConfig({ subagentProvider: 'legacy' });
  const tool = createAgentTool(env.ctx, env.view);
  // 构造即按真实能力条件化（agentConditionalKeys 现算，agent.js rebuildText 同源）：
  assert.equal('provider' in tool.parameters, false, '参数表不含 provider（与执行校验同一条件）');
  assert.equal('model' in tool.parameters, false, '参数表不含 model');
  assert.equal('reasoning_effort' in tool.parameters, false, '参数表不含 reasoning_effort');
  assert.match(tool.description, /does not declare support for agent route options/,
    '描述换 p4NoRoute 档（不宣告不可用的输入面）');

  await assert.rejects(
    tool.execute(
      { description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' },
      EXEC
    ),
    /unsupported argument\(s\): provider, model.*supported: description, prompt, cwd/
  );
  assert.deepEqual(env.activations, [], '功能不达标不得派生');

  // 同一 provider 不指定路由且无路由类配置默认时不受影响（携带值不存在）。
  const pass = await tool.execute({ description: 'x', prompt: 'y' }, EXEC);
  assert.equal(pass.status, 'started');
});

hostTest('async_agent：provider 与 model 必须成对且非空（宿主同款文案，R13）', async () => {
  // 只传其一（两个方向都要红）。
  for (const partial of [{ provider: 'zai' }, { model: 'glm-5.3' }]) {
    const env = agentEnv();
    const tool = createAgentTool(env.ctx, env.view);
    await assert.rejects(
      tool.execute({ description: 'x', prompt: 'y', ...partial }, EXEC),
      /`provider` and `model` must be supplied together/
    );
    assert.deepEqual(env.activations, []);
  }
  // 空串（DSL 的 type:'string' 不挡空串，执行层必须挡）。
  for (const blank of [{ provider: '', model: 'glm-5.3' }, { provider: 'zai', model: '' }]) {
    const env = agentEnv();
    const tool = createAgentTool(env.ctx, env.view);
    await assert.rejects(
      tool.execute({ description: 'x', prompt: 'y', ...blank }, EXEC),
      /must be non-empty/
    );
    assert.deepEqual(env.activations, []);
  }
});

hostTest('async_agent：名单外的路由被拒且零派生——文案指路 async_list_subagent_models 并保留目标工具条件（§2.3.1 末条）', async () => {
  const env = agentEnv({
    selection: { enabled: true, allowedModels: [{ provider: 'zai', model: 'glm-5.3' }] }
  });
  const tool = createAgentTool(env.ctx, env.view);
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', provider: 'zai', model: 'glm-4.9' }, EXEC),
    (error) => /is not allowed by the current model-selection settings/.test(error.message)
      && error.message.includes('async_list_subagent_models')
      && error.message.includes('target_tool="async_agent"')
  );
  assert.deepEqual(env.activations, [], '越界路由不得派生');
});

hostTest('async_agent：实时口径的四种拒绝形态互可区分且零派生（§2.3.2）', async () => {
  const route = { description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' };

  // ① 开关关闭：显式选择被拒，文案给默认/继承出路。
  const envOff = agentEnv({ selection: { enabled: false, allowedModels: ROUTES } });
  await assert.rejects(
    createAgentTool(envOff.ctx, envOff.view).execute(route, EXEC),
    /explicit child model selection is currently disabled.*omit provider, model, and reasoning_effort/s
  );
  assert.deepEqual(envOff.activations, []);

  // ② 服务缺席（宿主组合未提供 subagentModelSelection）。
  const envAbsent = agentEnv({ selection: 'absent' });
  await assert.rejects(
    createAgentTool(envAbsent.ctx, envAbsent.view).execute(route, EXEC),
    /does not provide the subagentModelSelection service/
  );
  assert.deepEqual(envAbsent.activations, []);

  // ③ current() 抛错（启用空名单等坏配置）：拒绝带真实原因。
  const envThrows = agentEnv({ selection: 'throws' });
  await assert.rejects(
    createAgentTool(envThrows.ctx, envThrows.view).execute(route, EXEC),
    /settings could not be read.*enabled with empty allowed list/s
  );
  assert.deepEqual(envThrows.activations, []);

  // ④ 开关实时生效：同一名单服务先关后开——同一环境、同一工具实例，关时拒绝、
  // 开时放行（不重载、不重建）。selection 数组＝逐次脚本：第一次调用在首读即
  // 拒绝（恰消费第 1 项）；第二次调用首读取第 2 项（开）、启动前重读耗尽后
  // 重复末项（仍开）→ 恰一次派生。
  const envFlip = agentEnv({ selection: [
    { enabled: false, allowedModels: ROUTES },
    { enabled: true, allowedModels: ROUTES }
  ] });
  const flipTool = createAgentTool(envFlip.ctx, envFlip.view);
  await assert.rejects(flipTool.execute(route, EXEC), /currently disabled/);
  assert.equal(envFlip.selectionReads.length, 1, '关态拒绝发生在首读，只消费一次策略读取');
  assert.deepEqual(envFlip.activations, [], '关态不得派生');
  const ok = await flipTool.execute(route, EXEC);
  assert.equal(ok.status, 'started', '开关开启后同一工具下一次调用即可用（同一环境、同一工具实例）');
  assert.equal(envFlip.activations.length, 1, '开态放行恰好派生一次');
  assert.ok(envFlip.selectionReads.length >= 3, '第二次调用现读＋启动前重读（实时读，无会话冻结）');
});

hostTest('async_agent：策略服务契约外坏形状 → policyShapeRejected 可读拒绝、形状原错挂 rawReason 且零派生（RA-ROBUSTNESS）', async () => {
  // 坏形状原先在名单校验的属性读取处崩成裸 TypeError；承接后错误说明实际形状
  // （无空格紧凑记号进 reason），不改写成开关关闭或名单拒绝的正常宿主口径，
  // 也不把各形状统一成同一句措辞——每类形状保留各自的真实原因。
  const shapes = [
    ['nope', 'string'],
    [null, 'null'],
    [[['zai/glm-5.3']], 'array'],
    [{ enabled: true }, 'allowedModels=missing'],
    [{ enabled: true, allowedModels: 'zai/glm-5.3' }, 'allowedModels=string'],
    [{ enabled: true, allowedModels: [{ provider: 'zai', model: 'glm-5.3' }, null] }, 'allowedModels[1]=null']
  ];
  for (const [snapshot, shape] of shapes) {
    const env = agentEnv({ selection: snapshot });
    let caught;
    try {
      await createAgentTool(env.ctx, env.view).execute(
        { description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC
      );
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error && !(caught instanceof TypeError),
      `${shape}：可读错误拒绝（非裸 TypeError）`);
    assert.ok(caught.message.includes(shape), `${shape}：错误说明实际形状`);
    assert.ok(caught.message.includes('instead of a policy object with an allowedModels array'),
      `${shape}：policyShapeRejected 口径`);
    assert.ok(!caught.message.includes('currently disabled'), `${shape}：不改写成开关关闭口径`);
    assert.ok(!caught.message.includes('not allowed by the current model-selection'), `${shape}：不改写成名单拒绝口径`);
    assert.equal(caught.rawReason?.message, `subagentModelSelection.current():${shape}`,
      `${shape}：形状 TypeError 作为原错挂 rawReason`);
    assert.deepEqual(env.activations, [], `${shape}：零派生`);
  }
  // zh 档两语齐（词典键进 zh 表）：
  const envZh = agentEnv({ selection: { enabled: true } });
  envZh.setConfig({ agentLang: 'zh' });
  await assert.rejects(
    createAgentTool(envZh.ctx, envZh.view).execute(
      { description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC
    ),
    (error) => error.message.includes('不是带 allowedModels 数组的策略对象') && error.message.includes('allowedModels=missing'),
    'zh 档承接文案'
  );
});

hostTest('async_agent：启动前重读遇到坏形状 → routeRecheckReadFailed 承载形状原错（诊断①口径，不误报名单撤销）', async () => {
  const env = agentEnv({
    selection: [
      { enabled: true, allowedModels: [{ provider: 'zai', model: 'glm-5.3' }] },
      { enabled: true }
    ]
  });
  await assert.rejects(
    createAgentTool(env.ctx, env.view).execute(
      { description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC
    ),
    (error) => error.message.includes('re-reading the model-selection settings right before the start failed')
      && error.message.includes('subagentModelSelection.current():allowedModels=missing')
      && !error.message.includes('no longer contains the selected route'),
    '重读坏形状 → 读取失败诊断带形状原错'
  );
  assert.deepEqual(env.activations, [], '零派生（预检已过、启动前拒绝）');
});

hostTest('async_agent：getProvider 抛错 → providerQueryFailed 承载原始错误文本、完整原文进 stderr、零派生（RA-ROBUSTNESS）', async () => {
  // 后端查询的契约外故障不裸抛、也不改写成「未注册」的正常宿主口径；{reason}
  // 承载原始错误文本（单行化截断），完整原文进操作者日志（与预检拒绝同通道）。
  const env = agentEnv();
  env.ctx.subagents.getProvider = () => {
    throw new Error('provider registry exploded\nwith a second line');
  };
  let caught;
  const captured = await captureStderr(async () => {
    try {
      await createAgentTool(env.ctx, env.view).execute({ description: 'x', prompt: 'y' }, EXEC);
    } catch (error) {
      caught = error;
    }
  });
  assert.ok(caught instanceof Error, '可读错误拒绝');
  assert.ok(caught.message.includes('looking up subagent provider "spawn" failed'), 'providerQueryFailed 口径');
  assert.ok(caught.message.includes('provider registry exploded'), '{reason} 承载原始错误文本');
  assert.ok(!caught.message.includes('is not registered'), '不改写成「未注册」的正常宿主口径');
  assert.ok(!/[\r\n\t]/.test(caught.message), '模型侧单行化');
  // D2/COPY-RESULT-LOCATION-01（需求 5.7.11）：读取失败不冒充未注册——摘要取
  // 「无法核实」态，定位行带实际后端 ID；先表定事实再附模型侧细节（单行）。
  assert.ok(caught.message.startsWith('[async-tools] Couldn’t verify whether the subagent backend is available.'),
    '查询失败 ⇒ 摘要为「暂时无法确认子代理后端是否可用」态（en）');
  assert.ok(caught.message.includes('Backend for this request: spawn'), '定位行带实际后端 ID（en）');
  assert.deepEqual(env.activations, [], '零派生');
  const notice = captured.split('\n').find((line) => line.includes('subagent provider lookup failed'));
  assert.ok(notice !== undefined, '操作者日志有一行承接通告');
  assert.ok(notice.includes('with a second line'), 'stderr 携带完整原文（转义后仍在同一行）');

  // zh 档两语齐：
  const envZh = agentEnv();
  envZh.ctx.subagents.getProvider = () => { throw new Error('boom-zh'); };
  envZh.setConfig({ agentLang: 'zh' });
  await assert.rejects(
    createAgentTool(envZh.ctx, envZh.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('查询子代理后端 "spawn" 失败：boom-zh')
      && error.message.startsWith('[async-tools] 暂时无法确认子代理后端是否可用。')
      && error.message.includes('本次后端：spawn')
      && !/[\r\n\t]/.test(error.message),
    'zh 档承接文案（摘要＋定位行随档）'
  );
});

// ── AG-01 宿主委派深度上限（设计 §3.3、8.2.1-H）───────────────────────────
/** 声明 depthLimit 的可续后端（矩阵里数值上限路径的注册表形态）。 */
const DEPTH_PROVIDERS = {
  spawn: {
    name: 'spawn',
    prepareContinuable() {},
    capabilities: { agentOptions: true, agentPreset: true, depthLimit: true }
  }
};

hostTest('async_agent：深度上限逐次解析——恰以 undefined 实参、每次恰一次；数值（含 0）条件携带、undefined 无键且不做能力检查', async () => {
  {
    const env = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 2 });
    await createAgentTool(env.ctx, env.view).execute({ description: 'x', prompt: 'y' }, EXEC);
    assert.deepEqual(env.resolveMaxDepthCalls, [undefined], '实参恰为 undefined、每次 execute 恰一次');
    assert.equal(env.activations.length, 1, '数值上限照常派生');
    assert.equal(env.activations[0].request.maxDepth, 2, '解析值写入 request.maxDepth');
  }
  {
    // 零值合法（宿主值域非负整数）：照常携带；宿主侧首调即拒是宿主行为（真机档核对）。
    const env = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 0 });
    await createAgentTool(env.ctx, env.view).execute({ description: 'x', prompt: 'y' }, EXEC);
    assert.equal(env.activations[0].request.maxDepth, 0, '零值照常携带');
  }
  {
    // undefined → request 无该键；无 depthLimit 能力的默认后端照常派生——能力检查
    // 与宿主 assertCapabilities 同为条件式，undefined 不触发。
    const env = agentEnv();
    await createAgentTool(env.ctx, env.view).execute({ description: 'x', prompt: 'y' }, EXEC);
    assert.ok(!('maxDepth' in env.activations[0].request), 'undefined → request 无该键');
    assert.equal(env.activations.length, 1, '无 depthLimit 能力的默认 spawn 照常派生');
    assert.deepEqual(env.resolveMaxDepthCalls, [undefined]);
  }
});

hostTest('async_agent：深度上限热变更——脚本 1→0，第二次按新值执行，不用首调用缓存', async () => {
  const env = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: [1, 0] });
  const tool = createAgentTool(env.ctx, env.view);
  await tool.execute({ description: 'a', prompt: 'b' }, EXEC);
  await tool.execute({ description: 'c', prompt: 'd' }, EXEC);
  assert.equal(env.activations[0].request.maxDepth, 1, '第一次按脚本首项');
  assert.equal(env.activations[1].request.maxDepth, 0, '第二次按新值执行（volatile 现读，不缓存）');
});

hostTest('async_agent：解析时点——预检、启动前重读、后端复查之后，startActivation 之前（次序断言）', async () => {
  const env = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 1 });
  const order = [];
  const selection = env.ctx.get('subagentModelSelection');
  const origCurrent = selection.current.bind(selection);
  selection.current = () => { order.push('selection'); return origCurrent(); };
  env.ctx.get('llm').resolveCallConfig = async (config, signal) => { order.push('preflight'); return { config, signal }; };
  // 后端查询插桩：键集计算／步 6 首查／步 11 尾复查等全部经 getProvider——
  // 每次都记点（低-2：「后端复查之后」有直接判据：深度解析晚于最后一次查询）。
  const origGetProvider = env.ctx.subagents.getProvider.bind(env.ctx.subagents);
  env.ctx.subagents.getProvider = (name) => {
    order.push('provider');
    return origGetProvider(name);
  };
  env.ctx.subagents.resolveMaxDepth = (configured) => { order.push('depth'); return 1; };
  const origStart = env.ctx.subagents.startActivation.bind(env.ctx.subagents);
  env.ctx.subagents.startActivation = async (call) => { order.push('start'); return origStart(call); };
  // 显式路由触发完整链：步 5 首读 → 步 11 预检（唯一让出点）→ 步 11 尾后端
  // 复查 → 步 12 重读 → 步 12b 深度 → startActivation。
  await createAgentTool(env.ctx, env.view).execute(
    { description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC
  );
  const depthAt = order.indexOf('depth');
  assert.ok(depthAt > order.lastIndexOf('provider'), '深度解析在最后一次后端查询（步 11 尾复查）之后');
  assert.ok(order.indexOf('preflight') < depthAt, '深度解析在预检让出点之后');
  assert.equal(order.filter((item) => item === 'selection').length, 2, '策略恰两读（步 5 首读＋步 12 重读）');
  assert.ok(order.lastIndexOf('selection') < depthAt, '深度解析在启动前重读之后');
  assert.equal(depthAt, order.length - 2, '深度解析紧邻 startActivation——读取值与携带值之间只剩同步代码');
  assert.equal(order.at(-1), 'start', 'startActivation 是最后一环');
});

hostTest('async_agent：深度计算受控契约模拟——假 startActivation 复刻 resolveChildDepth 契约（根放行／深层拒／恢复会话持久头为底／零值首调即拒）', async () => {
  // 矩阵 8.2.1-H 第 6 条后半句的受控半边：假父代理造 header.delegationDepth／
  // options.subagentDepth，假 startActivation 按宿主契约模拟深度判定
  // （max(头,运行时)+1 > maxDepth ⇒ name:'SubagentDepthError' 带 attemptedDepth／
  // maxDepth 字段——与真实实现同形）。本锚只做受控模拟；真实宿主上的同契约
  // 核对未做，不由本测试声称。
  let spawns = 0;
  const mkExec = (headerDepth, runtimeDepth) => ({
    agent: {
      id: `parent-${headerDepth}-${runtimeDepth ?? 'x'}`,
      options: runtimeDepth === undefined ? {} : { subagentDepth: runtimeDepth },
      session: {
        header: headerDepth === undefined ? {} : { delegationDepth: headerDepth },
        requestHeader() { return { config: { provider: 'deepseek-official', model: 'deepseek-flash' } }; }
      }
    }
  });
  const env = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 1 });
  env.ctx.subagents.startActivation = async (call) => {
    const parent = call.request.parent;
    const runtime = parent.options?.subagentDepth;
    const base = Math.max(parent.session?.header?.delegationDepth ?? 0, runtime ?? 0);
    const attempted = base + 1;
    if (call.request.maxDepth !== undefined && attempted > call.request.maxDepth) {
      throw Object.assign(
        new Error(`subagent depth ${attempted} exceeds maxDepth ${call.request.maxDepth}`),
        { name: 'SubagentDepthError', attemptedDepth: attempted, maxDepth: call.request.maxDepth }
      );
    }
    spawns += 1;
    return { childId: `contract-child-${spawns}`, result: new Promise(() => {}), dispose() {} };
  };
  const tool = createAgentTool(env.ctx, env.view);

  // 默认上限 1：根代理（无头无运行时）派生成功。
  const root = await tool.execute({ description: 'x', prompt: 'y' }, mkExec(undefined, undefined));
  assert.equal(root.status, 'started', '根代理默认上限 1 放行');

  // 深层代理（头 1＋运行时 1）→ attempted 2 > 1 → depthExceeded(2/1)。
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y' }, mkExec(1, 1)),
    (error) => error.message.includes('would reach delegation depth 2') && error.message.includes('above the host limit 1'),
    '深层代理按 2/1 拒绝'
  );

  // 恢复会话持久头为底：运行时已回浅（0），头仍 2 → attempted 3 > 1。
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y' }, mkExec(2, 0)),
    (error) => error.message.includes('would reach delegation depth 3') && error.message.includes('above the host limit 1'),
    '持久头深度为底不得按运行时回浅'
  );

  // 运行时可加深：头 0＋运行时 2 → attempted 3 > 1。
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y' }, mkExec(0, 2)),
    (error) => error.message.includes('would reach delegation depth 3'),
    '运行时深度加深计入'
  );

  // 零值上限：首次调用即拒（attempted 1 > 0），零派生。
  const envZero = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 0 });
  let zeroSpawns = 0;
  envZero.ctx.subagents.startActivation = async (call) => {
    const parent = call.request.parent;
    const attempted = Math.max(parent.session?.header?.delegationDepth ?? 0, parent.options?.subagentDepth ?? 0) + 1;
    if (call.request.maxDepth !== undefined && attempted > call.request.maxDepth) {
      throw Object.assign(
        new Error(`subagent depth ${attempted} exceeds maxDepth ${call.request.maxDepth}`),
        { name: 'SubagentDepthError', attemptedDepth: attempted, maxDepth: call.request.maxDepth }
      );
    }
    zeroSpawns += 1;
    return { childId: `zero-child-${zeroSpawns}`, result: new Promise(() => {}), dispose() {} };
  };
  await assert.rejects(
    createAgentTool(envZero.ctx, envZero.view).execute({ description: 'x', prompt: 'y' }, mkExec(undefined, undefined)),
    (error) => error.message.includes('would reach delegation depth 1') && error.message.includes('above the host limit 0'),
    '零值上限首调即拒（受控模拟承接，非仅携带断言）'
  );
  assert.equal(zeroSpawns, 0, '零值首调零派生');
  assert.equal(spawns, 1, '默认档仅根代理派生一次（四拒绝零派生）');
});

hostTest('async_agent：无 depthLimit 后端＋数值上限 → noDepthLimit 可读拒绝、零派生；undefined 形态同后端照常派生', async () => {
  const providers = {
    spawn: { name: 'spawn', prepareContinuable() {}, capabilities: { agentOptions: true, agentPreset: true } }
  };
  const env = agentEnv({ providers, maxDepth: 1 });
  await assert.rejects(
    createAgentTool(env.ctx, env.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('subagent provider "spawn" cannot enforce the delegation-depth limit')
      && error.message.includes('no subagent was started')
  );
  assert.deepEqual(env.activations, [], '零 startActivation 调用');
  const envZh = agentEnv({ providers, maxDepth: 1 });
  envZh.setConfig({ agentLang: 'zh' });
  await assert.rejects(
    createAgentTool(envZh.ctx, envZh.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('子代理后端 "spawn" 无法执行委派深度上限')
  );
  // 同一后端在 undefined 形态照常派生——能力检查逐次、只在数值在场时触发。
  const envPass = agentEnv({ providers });
  const result = await createAgentTool(envPass.ctx, envPass.view).execute({ description: 'x', prompt: 'y' }, EXEC);
  assert.equal(result.status, 'started', 'undefined 形态同后端照常派生');
});

hostTest('async_agent：resolveMaxDepth 抛错 → maxDepthResolveFailed 含单行化原因、stderr 完整原文、零派生', async () => {
  const env = agentEnv({ providers: DEPTH_PROVIDERS });
  env.ctx.subagents.resolveMaxDepth = () => {
    throw new TypeError('subagent.maxDepth must be a non-negative integer\nat assertSubagentMaxDepth');
  };
  let caught;
  const captured = await captureStderr(async () => {
    try {
      await createAgentTool(env.ctx, env.view).execute({ description: 'x', prompt: 'y' }, EXEC);
    } catch (error) {
      caught = error;
    }
  });
  assert.ok(caught instanceof Error, '可读错误拒绝');
  assert.ok(caught.message.includes('resolving the host delegation-depth limit failed'), 'maxDepthResolveFailed 口径');
  assert.ok(caught.message.includes('subagent.maxDepth must be a non-negative integer'), '{reason} 承载原始错误文本');
  assert.ok(!/[\r\n\t]/.test(caught.message), '模型侧单行化');
  assert.ok(caught.message.includes('fix the dsh "subagent.maxDepth" setting'), '指路设置修正');
  assert.deepEqual(env.activations, [], '零派生');
  const notice = captured.split('\n').find((line) => line.includes('子代理委派深度上限解析失败'));
  assert.ok(notice !== undefined, '操作者日志有一行承接通告');
  assert.ok(notice.includes('at assertSubagentMaxDepth'), 'stderr 携带完整原文（转义后仍在同一行）');
  // zh 档两语齐：
  const envZh = agentEnv({ providers: DEPTH_PROVIDERS });
  envZh.setConfig({ agentLang: 'zh' });
  envZh.ctx.subagents.resolveMaxDepth = () => { throw new TypeError('depth setting unreadable'); };
  await assert.rejects(
    createAgentTool(envZh.ctx, envZh.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('解析宿主委派深度上限失败') && error.message.includes('depth setting unreadable'),
    'zh 档承接文案'
  );
});

hostTest('async_agent：SubagentDepthError 承接——字段在场含实际深度与上限；字段缺席退通用文案不编造数字；name 不匹配原样冒泡', async () => {
  const depthError = () => Object.assign(
    new Error('subagent depth 2 exceeds maxDepth 1'),
    { name: 'SubagentDepthError', attemptedDepth: 2, maxDepth: 1 }
  );
  const env = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 1 });
  env.ctx.subagents.startActivation = async () => { throw depthError(); };
  await assert.rejects(
    createAgentTool(env.ctx, env.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('would reach delegation depth 2')
      && error.message.includes('above the host limit 1')
      && error.message.includes('carry out the work directly'),
    'depthExceeded 含实际深度与上限（en 档）'
  );
  const envZh = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 1 });
  envZh.setConfig({ agentLang: 'zh' });
  envZh.ctx.subagents.startActivation = async () => { throw depthError(); };
  await assert.rejects(
    createAgentTool(envZh.ctx, envZh.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('将达到委派深度 2') && error.message.includes('超过宿主上限 1'),
    'depthExceeded（zh 档）'
  );
  // 字段缺席：通用文案、不编造数字。
  const envGeneric = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 1 });
  envGeneric.ctx.subagents.startActivation = async () => {
    throw Object.assign(new Error('subagent depth exceeds maxDepth'), { name: 'SubagentDepthError' });
  };
  await assert.rejects(
    createAgentTool(envGeneric.ctx, envGeneric.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('would exceed the host delegation-depth limit') && !/[0-9]/.test(error.message),
    'depthExceededGeneric：通用文案、无编造数字'
  );
  // name 不匹配的启动错误原样冒泡（宿主数据损坏形态不由本包改写）。
  const envPassthrough = agentEnv({ providers: DEPTH_PROVIDERS, maxDepth: 1 });
  envPassthrough.ctx.subagents.startActivation = async () => {
    throw Object.assign(new Error('boom-start'), { name: 'SubagentError' });
  };
  await assert.rejects(
    createAgentTool(envPassthrough.ctx, envPassthrough.view).execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message === 'boom-start',
    'name 不匹配 → 原样冒泡不改写'
  );
});

hostTest('async_agent：四个深度词典键 en/zh 键集相同、占位符一致（8.2.1-H 文案完整性）', () => {
  const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const KEYS = {
    'error.maxDepthResolveFailed': 'reason',
    'error.noDepthLimit': 'provider',
    'error.depthExceeded': 'attempted,max',
    'error.depthExceededGeneric': ''
  };
  for (const [key, expected] of Object.entries(KEYS)) {
    assert.ok(typeof TEXT.en[key] === 'string' && TEXT.en[key].length > 0, `en 键在场：${key}`);
    assert.ok(typeof TEXT.zh[key] === 'string' && TEXT.zh[key].length > 0, `zh 键在场：${key}`);
    assert.equal(placeholders(TEXT.en[key]), expected, `en 占位符恰为 {${expected}}：${key}`);
    assert.equal(placeholders(TEXT.zh[key]), expected, `zh 占位符恰为 {${expected}}：${key}`);
  }
});

hostTest('async_agent：预检拒绝保留单行化原因＋查询指引（含目标工具条件），完整原因进 stderr（A-F07）', async () => {
  const env = agentEnv({ llmMode: 'reject' });
  // 覆盖拒绝原文：多行宿主原文验证单行化（需求 §6.2——模型侧不进 CR/LF/TAB）。
  env.ctx.get('llm').resolveCallConfig = async () => {
    throw new Error('unsupported model zz\n  at resolveCallConfig (llm/runtime.js:12:3)\n\tdetail: no such route');
  };
  const tool = createAgentTool(env.ctx, env.view);
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC),
    (error) => error.message.includes('unsupported model zz')
      && error.message.includes('selected child LLM route was rejected before creation')
      && !/[\r\n\t]/.test(error.message)
      && error.message.includes('call async_list_subagent_models (target_tool="async_agent")')
  );
  assert.deepEqual(env.activations, [], '预检失败不得派生（零派生、不返回 child id）');
});

hostTest('async_agent：预检拒绝的操作者日志把路由标识单行化——模型可控换行不得伪造日志行（R5-F04，§6.2）', async () => {
  // 路由标识经参数进入（模型可控值）：注入换行后的 provider/model 若裸插值，
  // 操作者日志里会出现一条「看起来是系统写的」伪造行。名单先放行该路由，
  // 让失败恰好落在预检日志站点。
  const injected = { provider: 'za\ni', model: 'glm-5.3\n[FAKE] forged operator-log line' };
  const env = agentEnv({
    llmMode: 'reject',
    selection: { enabled: true, allowedModels: [injected] }
  });
  const tool = createAgentTool(env.ctx, env.view);
  const captured = await captureStderr(async () => {
    await assert.rejects(
      tool.execute({ description: 'x', prompt: 'y', provider: injected.provider, model: injected.model }, EXEC),
      (error) => error.message.includes('selected child LLM route was rejected before creation')
        && !/[\r\n\t]/.test(error.message)
    );
  });
  const lines = captured.split('\n');
  const notice = lines.find((line) => line.includes('路由预检拒绝'));
  assert.ok(notice !== undefined, '预检拒绝必须有一行操作者日志');
  assert.ok(notice.includes('[FAKE]'), '路由标识转义后原文仍在同一行内可读（单行化不丢信息）');
  assert.ok(lines.every((line) => !line.trimStart().startsWith('[FAKE]')),
    '换行被转义——模型可控的伪造独立日志行不得出现');
});

hostTest('async_agent：llm 服务缺席时显式路由 → 可读拒绝（不静默跳过预检）（§2.3.1）', async () => {
  const env = agentEnv({ llmMode: 'absent' });
  const tool = createAgentTool(env.ctx, env.view);
  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC),
    /llm service is unavailable/
  );
  assert.deepEqual(env.activations, []);
  // 无路由请求时不需要 llm：照常派生（预检条件与宿主 requiresRoutePreflight 同形）。
  const pass = await tool.execute({ description: '甲', prompt: '任务。' }, EXEC);
  assert.equal(pass.status, 'started');
});

hostTest('async_agent：预检窗口内后端被替换 → providerChanged 可读拒绝且零派生（宿主同款复查）', async () => {
  const env = agentEnv();
  // 预检 awaited 期间换注册表：resolveCallConfig 的假件里替换 spawn 定义。
  const realResolve = env.ctx.get('llm').resolveCallConfig;
  env.ctx.get('llm').resolveCallConfig = async (config, signal) => {
    env.registry.spawn = { name: 'spawn', prepareContinuable() {}, capabilities: { agentOptions: true, agentPreset: true }, replaced: true };
    return realResolve(config, signal);
  };
  const tool = createAgentTool(env.ctx, env.view);

  await assert.rejects(
    tool.execute({ description: 'x', prompt: 'y', provider: 'zai', model: 'glm-5.3' }, EXEC),
    /provider "spawn" changed while resolving/
  );
  assert.deepEqual(env.activations, [], '后端替换后不得按旧引用派生');
});

hostTest('async_agent：零前台（哨兵不动）+ 零等待原语（timer/on 零调用）——"立返"的可失败判据（R13）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  await tool.execute({ description: '丙', prompt: '任务。' }, EXEC);

  assert.deepEqual(env.foregroundStarts, [], '不得走前台 start（宿主的非 continuable 回退路径）');
  // 实现约束"不注册任何定时器、监听器、作业"：删掉这层保护（实现里加个定时器）
  // 会让这里变红。
  assert.deepEqual(env.timerUses, [], 'async_agent 不得使用任何定时器（不等待就没有打断问题）');
  assert.deepEqual(env.onUses, [], 'async_agent 不得注册任何监听器（等待交给 async_wait）');
});

hostTest('async_agent：三种基础错误态互相可区分，且一个子代理都不派生（R13）', async () => {
  // ① agent-less 驱动（与单次提权用例同款纪律）。
  const envA = agentEnv();
  const toolA = createAgentTool(envA.ctx, envA.view);
  await assert.rejects(
    toolA.execute({ description: 'x', prompt: 'y' }, { agent: undefined }),
    /requires an initiator agent/
  );
  assert.deepEqual(envA.activations, [], '报错路径不得派生');

  // ② provider 未注册（设置里写了个不存在的名字）。
  //    D2/COPY-RESULT-LOCATION-01：后端归因失败按 5.7.11 附用户可见摘要＋定位
  //    （三态之一＋实际后端 ID），先表定事实再附模型侧细节、保持单行。
  const envB = agentEnv();
  const toolB = createAgentTool(envB.ctx, envB.view);
  envB.setConfig({ subagentProvider: 'nope' });
  await assert.rejects(
    toolB.execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('subagent provider "nope" is not registered')
      && error.message.includes("'subagentProvider'")
      && error.message.startsWith('[async-tools] The subagent backend is unavailable.')
      && error.message.includes('Backend for this request: nope')
      && !/[\r\n\t]/.test(error.message)
  );
  assert.deepEqual(envB.activations, []);

  // ③ provider 不支持 continuable 后台（缺 prepareContinuable——宿主以该方法
  //    在场性选择本地执行，本包预检在派生前）。不支持态摘要同在（D2）。
  const envC = agentEnv({ providers: { codex: { name: 'codex' } } });
  const toolC = createAgentTool(envC.ctx, envC.view);
  envC.setConfig({ subagentProvider: 'codex' });
  await assert.rejects(
    toolC.execute({ description: 'x', prompt: 'y' }, EXEC),
    (error) => error.message.includes('"codex" does not support background delegation (missing prepareContinuable)')
      && error.message.startsWith('[async-tools] The subagent backend doesn’t support this request.')
      && error.message.includes('Backend for this request: codex')
  );
  assert.deepEqual(envC.activations, []);
});

hostTest('async_agent：subagentProvider 设置改名后 getProvider 的查询对象跟着变（行为差异，R10）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  await tool.execute({ description: '甲', prompt: '任务。' }, EXEC);
  assert.equal(env.getProviderQueries.at(-1), 'spawn');

  env.setConfig({ subagentProvider: 'fork' });
  await tool.execute({ description: '乙', prompt: '任务。' }, EXEC);
  assert.equal(env.getProviderQueries.at(-1), 'fork', '行为必须跟设置走，不停留在组合行默认');
});

hostTest('async_agent：描述里的 provider 名随设置改名就地刷新（第五条改写规则）', async () => {
  const env = agentEnv();
  const tool = createAgentTool(env.ctx, env.view);

  // 构造时的描述写的是当时的名字。
  assert.match(tool.description, /currently: spawn/);
  // 设置改名 → refreshToolDescriptions 就地改写（行为活、描述也活）。
  env.setConfig({ subagentProvider: 'fork' });
  refreshToolDescriptions(tool, env.view);
  assert.match(tool.description, /currently: fork/);
  assert.doesNotMatch(tool.description, /currently: spawn/, '旧名字必须被改写掉，不能两处并存');
});

hostTest('async_agent：provider 名是自由文本时，连续 refresh 描述不累积不展开', () => {
  // subagentProvider 是设置页的自由文本（仅 trim，无字符集校验）——刷新规则必须
  // 在怪名下仍然成立：①锚吃到 `)` 句界（`[^)]+`：窄锚会在带空格名下越刷越长，
  // 排除 `.` 的锚会让 `node.dev`/`claude-3.7` 这类版本号形态逐次累积、纯点号名空转）；
  // ②函数替换器（字符串替换器会把 `$&` 展开成匹配文本）。去掉任何一条本用例必红。
  const env = agentEnv();
  for (const weird of ['my provider', 'node.dev', 'claude-3.7', '..']) {
    env.setConfig({ subagentProvider: weird });
    const tool = createAgentTool(env.ctx, env.view);
    const first = tool.description;
    // 纯子串断言（名字里的正则元字符不掺和）：构造期描述必须含 `currently: <名字>)`。
    assert.ok(first.includes(`currently: ${weird})`),
      `构造期描述必须含完整名字 ${JSON.stringify(weird)}`);
    refreshToolDescriptions(tool, env.view);
    refreshToolDescriptions(tool, env.view);
    assert.equal(tool.description, first,
      `${JSON.stringify(weird)} 连续两次刷新后描述必须与首次一字不差（不累积尾缀）`);
  }

  // 纯点号名不得让规则空转：改名后描述必须跟着走。
  env.setConfig({ subagentProvider: '..' });
  const tool = createAgentTool(env.ctx, env.view);
  env.setConfig({ subagentProvider: 'fork' });
  refreshToolDescriptions(tool, env.view);
  assert.match(tool.description, /currently: fork\)/, '纯点号名之后改名，描述必须刷新');

  // `$&`/`$1` 这类序列在函数替换器下按字面保留（字符串替换器会把它们展开成匹配文本）。
  env.setConfig({ subagentProvider: 'a$&b' });
  refreshToolDescriptions(tool, env.view);
  assert.match(tool.description, /currently: a\$&b\)/, '$ 序列按字面保留（不做替换串展开）');
});

hostTest('async_agent：缺 prompt 在宿主同款参数校验器下被拒', () => {
  const env = agentEnv();
  const tool = createAgentTool(env.ctx, env.view);

  // 宿主执行层对模型参数用的正是这份编译后的 parameters schema（dsh-tools
  // defineTool 内部的 validate 即 `validateJsonSchemaValue(parameters, args)`）——
  // 单测直调同一入口，断言"必填"真的被执行层消费。
  const missing = validateJsonSchemaValue(tool.parameters, { description: '只有描述' }, '');
  assert.ok(missing.length > 0, '缺 prompt 必须产生违规');
  assert.match(missing.join('; '), /prompt/, '违规文案必须点名 prompt');
  assert.deepEqual(
    validateJsonSchemaValue(tool.parameters, { description: 'd', prompt: 'p' }, ''),
    [],
    '两键齐全必须通过'
  );
});

hostTest('async_agent：parameters 契约——两键必填、公共参数集合同形、没有 run_in_background（R13 的结构保证）', () => {
  const env = agentEnv();
  const tool = createAgentTool(env.ctx, env.view);

  // `defineTool` 把 DSL 参数转换并固化成 JSON Schema（required 数组由宿主执行层
  // 用于调用期校验）——这里锚定"只有 description/prompt 必填；其余可选"。
  assert.deepEqual([...tool.parameters.required].sort(), ['description', 'prompt']);
  assert.deepEqual(Object.keys(tool.parameters.properties).sort(),
    ['cwd', 'description', 'model', 'prompt', 'provider', 'reasoning_effort'],
    '参数集合与原生创建工具同形（§2.3.1）——run_in_background 一概不暴露'
      + '（后台不是模型的选择）；agent_preset 按行配置条件暴露（本用例未配置）。');
});

/** 捕获 stderr 一段窗口内的输出（notice 出口的默认落点），用完恢复。 */
async function captureStderr(action) {
  const original = process.stderr.write;
  const chunks = [];
  process.stderr.write = (chunk) => { chunks.push(String(chunk)); return true; };
  try {
    await action();
    // 观察处理器在 result 落定后的微任务里运行——让出一个宏任务再收网。
    await new Promise((r) => { setImmediate(r); });
  } finally {
    process.stderr.write = original;
  }
  return chunks.join('');
}

hostTest('async_agent：result 观察通道——completed 静默，非完成结局与拒绝走 stderr 且附 child id（设计 §3.3）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  // ① 正常结算：不产生任何 stderr 行（答案交付归宿主通知，本包不复述）。
  const first = await tool.execute({ description: '甲', prompt: '任务。' }, EXEC);
  const quiet = await captureStderr(() => env.settleActivation().resolve({ stopReason: 'completed', output: [] }));
  assert.equal(quiet, '', 'completed 结算不得产生诊断行');
  assert.equal(env.disposeCalls.length, 0, '结算后也不得调用 dispose（宿主自然释放）');

  // ② 非完成结局：stderr 一行，含准确 child id、stopReason 与 diagnostic。
  await tool.execute({ description: '乙', prompt: '任务。' }, EXEC);
  const abnormal = await captureStderr(() => env.settleActivation().resolve({
    stopReason: 'error',
    output: [],
    diagnostic: 'transport reset'
  }));
  assert.match(abnormal, /child-2/, '诊断必须附准确 child id');
  assert.match(abnormal, /stopReason=error/, '诊断必须点名非完成结局');
  assert.match(abnormal, /transport reset/, 'provider 诊断文本保留');

  // ③ 基础设施拒绝（capture 失败）：stderr 一行，含 child id 与拒绝事实。
  await tool.execute({ description: '丙', prompt: '任务。' }, EXEC);
  const rejected = await captureStderr(() => env.settleActivation().reject(new Error('capture failed: EPIPE')));
  assert.match(rejected, /child-3/, '拒绝诊断必须附准确 child id');
  assert.match(rejected, /capture failed: EPIPE/, '拒绝原文保留');

  // 三个 activation 都已落定，dispose 全程零调用（设计 §3.3：本包从不 dispose）。
  assert.equal(env.disposeCalls.length, 0, '任何路径都不得调用 dispose');
  assert.equal(first.status, 'started');
});

hostTest('async_agent：result 永不落定时 execute 照常立返（不 await result 的行为证明）', async () => {
  const env = agentEnv();
  const tool = checkedTool(createAgentTool(env.ctx, env.view));

  // 假件 result 默认永不落定：execute 若 await 了 result，本用例会超时挂死——
  // 这就是「调用只等启动被接受」的可失败判据（与零 timer/on 用例互补）。
  const result = await tool.execute({ description: '挂起', prompt: '任务。' }, EXEC);
  assert.equal(result.status, 'started');
  assert.equal(result.agent_id, 'child-1');
  assert.deepEqual(env.disposeCalls, []);
});

// ── A-F05 回归：回执行按携带值逐值标注来源（四档，zh 档同锁） ──────────────

hostTest('async_agent：行配置路由＋省略模型 → 回执写工具配置默认，不谎称继承父路由（A-F05 反例）', async () => {
  // 反例形态（sol probes 第六组）：父路由 deepseek-official/deepseek-flash、
  // 行级 agentOptions 指定 zai/glm-5.3、调用省略模型——请求正确携带配置值，
  // note 必须如实标注来源（写成 inherited from this agent 即为谎报）。
  const env = agentEnv({
    rowConfig: { agentOptions: { provider: 'zai', model: 'glm-5.3' } }
  });
  const tool = createAgentTool(env.ctx, env.view);

  const result = await tool.execute({ description: '调研', prompt: '任务。' }, EXEC);
  assert.equal(result.status, 'started');
  assert.deepEqual(env.activations[0].request.agentOptions, { provider: 'zai', model: 'glm-5.3' });
  assert.match(result.note, /Child LLM route: zai\/glm-5\.3 \(tool-configured default\)\./,
    '携带值来自行配置 → 工具配置默认档');
  assert.doesNotMatch(result.note, /inherited from this agent/,
    '配置默认在场时不得谎称父继承');
});

hostTest('async_agent：行配置单侧给出的混合路由——provider 与 model 分写来源（R3-F03）', async () => {
  // 反例形态：行级 agentOptions 只配 provider（省略 model）——请求只携带
  // {provider}，宿主合并出混合路由（provider=行配置、model=父继承）。整条写
  // 「继承父路由」的回执会谎称 provider 也来自父继承。
  const envPartial = agentEnv({ rowConfig: { agentOptions: { provider: 'zai' } } });
  const toolPartial = createAgentTool(envPartial.ctx, envPartial.view);
  const partial = await toolPartial.execute({ description: '甲', prompt: '任务。' }, EXEC);
  assert.deepEqual(envPartial.activations[0].request.agentOptions, { provider: 'zai' },
    '部分携带：行配置只给 provider 时携带恰该键');
  assert.match(partial.note,
    /Child LLM route: provider zai \(tool-configured default\); model deepseek-flash \(inherited from this agent\)\./,
    '混合路由按 provider／model 分写来源，有效 model 取父值（宿主合并结果）');
  assert.doesNotMatch(partial.note, /inherits parent route/, '不得整条谎称继承');

  // 行配置与后端默认各供一侧：provider=行配置（覆盖）、model=后端默认补齐。
  const envMixed = agentEnv({
    providers: {
      spawn: {
        name: 'spawn',
        prepareContinuable() {},
        capabilities: { agentOptions: true },
        agentRouteDefaults: { model: 'glm-5.3' }
      }
    },
    rowConfig: { agentOptions: { provider: 'zai' } }
  });
  const mixed = await createAgentTool(envMixed.ctx, envMixed.view)
    .execute({ description: '乙', prompt: '任务。' }, EXEC);
  assert.deepEqual(envMixed.activations[0].request.agentOptions, { provider: 'zai', model: 'glm-5.3' });
  assert.match(mixed.note,
    /Child LLM route: provider zai \(tool-configured default\); model glm-5\.3 \(backend route default\)\./,
    '后端默认补的一侧按后端默认标注，不冒称工具配置默认');

  // zh 档混合行文案同步。
  const envZh = agentEnv({ rowConfig: { agentOptions: { provider: 'zai' } } });
  envZh.setConfig({ agentLang: 'zh' });
  const zh = await createAgentTool(envZh.ctx, envZh.view)
    .execute({ description: '丙', prompt: '任务。' }, EXEC);
  assert.match(zh.note,
    /子代理 LLM 路由：供应商 zai（工具配置默认）；模型 deepseek-flash（继承自本代理）。/);
});

hostTest('async_agent：推理强度回执四档——显式/工具配置/后端/父继承各归其位（A-F05，en+zh）', async () => {
  // 父路由带强度（宿主 requestHeader 形态）：父继承档的判定输入。
  const execWithEffort = {
    agent: {
      id: 'session-parent-effort',
      options: {},
      session: {
        requestHeader() {
          return { config: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'medium' } };
        }
      }
    }
  };

  // ① 父继承档：无显式、无配置默认、后端无路由默认、有效路由未变 → 继承
  //    父强度并标注 inherited（spawn 假件无 agentRouteDefaults）。
  const envInherit = agentEnv();
  const inheritResult = await createAgentTool(envInherit.ctx, envInherit.view)
    .execute({ description: '甲', prompt: '任务。' }, execWithEffort);
  assert.match(inheritResult.note, /Child LLM route: deepseek-official\/deepseek-flash \(inherited from this agent\)\./);
  assert.match(inheritResult.note, /\(reasoning effort: medium, inherited\)/,
    '有效路由未变且后端无路由默认 → 强度按父继承标注');

  // ② 后端默认档：agentRouteDefaults 带强度、行配置无路由键但有路由类触发
  //    （宿主同款：行配置 reasoningEffort 触发携带）——行配置覆盖强度后是
  //    配置档；改用行配置 maxTokens 触发不了携带，这里直接验证后端强度经
  //    覆盖判定：行配置只配 provider（覆盖路由）时强度来自后端默认。
  const envBackend = agentEnv({
    providers: {
      spawn: {
        name: 'spawn',
        prepareContinuable() {},
        capabilities: { agentOptions: true },
        agentRouteDefaults: { provider: 'zai', model: 'glm-5.3', reasoningEffort: 'low' }
      }
    },
    rowConfig: { agentOptions: { provider: 'deepseek-official', model: 'deepseek-flash' } }
  });
  const backendResult = await createAgentTool(envBackend.ctx, envBackend.view)
    .execute({ description: '乙', prompt: '任务。' }, execWithEffort);
  assert.match(backendResult.note, /Child LLM route: deepseek-official\/deepseek-flash \(tool-configured default\)\./);
  assert.match(backendResult.note, /\(reasoning effort: low, backend default\)/,
    '强度来自 agentRouteDefaults 且行配置未覆盖 → 后端默认档');

  // ③ zh 档四档文案：显式请求档 + 工具配置默认档（zh 锚）。
  const envZh = agentEnv({ rowConfig: { agentOptions: { provider: 'zai', model: 'glm-5.3', reasoningEffort: 'low' } } });
  envZh.setConfig({ agentLang: 'zh' });
  const zhResult = await createAgentTool(envZh.ctx, envZh.view)
    .execute({ description: '丙', prompt: '任务。' }, execWithEffort);
  assert.match(zhResult.note, /子代理 LLM 路由：zai\/glm-5\.3（工具配置默认）。/);
  assert.match(zhResult.note, /（推理强度：low，工具配置默认）/);
});

// ── A-F06 回归：条件参数随刷新增删；继承上下文的两套文案 ────────────────────

hostTest('async_agent：agent_preset 随后端能力变化就地增删——刷新与 execute 两个重算点（A-F06 反例一）', async () => {
  // 后端从无 capabilities.agentPreset 起步（spawn 假件不声明该能力）。
  const env = agentEnv({
    rowConfig: { allowedAgentPresets: ['reviewer'] },
    providers: {
      spawn: { name: 'spawn', prepareContinuable() {}, capabilities: { agentOptions: true } }
    }
  });
  const tool = createAgentTool(env.ctx, env.view);
  assert.equal('agent_preset' in tool.parameters.properties, false,
    '构造时后端不支持 → 不暴露（反例前状态）');

  // 后端注册成支持：刷新（重算点一）→ 借用 schema 原地新增条件键，不等设置变化。
  env.registry.spawn.capabilities = { agentOptions: true, agentPreset: true };
  refreshToolDescriptions(tool, env.view);
  assert.ok(tool.parameters.properties.agent_preset, '后端换成支持 + 刷新 → schema 出现 agent_preset');
  assert.match(tool.parameters.properties.agent_preset.description, /reviewer/,
    '新增键的说明取自行配置允许集合');

  // 反向移除：刷新 → 键从借用 schema 消失。
  env.registry.spawn.capabilities = { agentOptions: true };
  refreshToolDescriptions(tool, env.view);
  assert.equal('agent_preset' in tool.parameters.properties, false,
    '后端撤回支持 + 刷新 → agent_preset 消失');

  // execute 侧重算点（重算点二）：后端再次换成支持后，一次普通调用就地补键
  // （后端变化不等待下一次设置变化即生效——宿主下一次投影即见）。
  env.registry.spawn.capabilities = { agentOptions: true, agentPreset: true };
  await tool.execute({ description: '甲', prompt: '任务。' }, EXEC);
  assert.ok(tool.parameters.properties.agent_preset,
    '后端换成支持 + execute → 借用 schema 就地补上条件键');
});

hostTest('async_agent：路由三键随后端 agentOptions 能力双向变化就地增删——刷新与 execute 两个重算点（L-SOL-01 残留反例）', async () => {
  // 起步：后端不声明 agentOptions → 路由三键不暴露（构造时条件），描述同档。
  const env = agentEnv({
    providers: {
      spawn: { name: 'spawn', prepareContinuable() {}, capabilities: {} }
    }
  });
  const tool = createAgentTool(env.ctx, env.view);
  const ROUTE_KEYS = ['provider', 'model', 'reasoning_effort'];
  for (const key of ROUTE_KEYS) {
    assert.equal(key in tool.parameters.properties, false,
      `构造时后端不支持 agentOptions → ${key} 不暴露`);
  }
  assert.match(tool.description, /not accepted here/, '描述与 schema 同为不支持档');

  // 能力增：刷新（重算点一）→ 三键就地新增，描述同步换支持档。
  env.registry.spawn.capabilities = { agentOptions: true };
  refreshToolDescriptions(tool, env.view);
  for (const key of ROUTE_KEYS) {
    assert.ok(tool.parameters.properties[key],
      `后端换成支持 + 刷新 → schema 出现 ${key}`);
  }
  assert.match(tool.description, /Optionally supply provider and model/,
    '刷新后描述与 schema 同为支持档（模型选择不再与 schema 脱节）');

  // 能力撤回：execute（重算点二）→ 一次普通调用就地删键；描述文案经任一刷新点
  // 跟上（execute 只同步借用 schema 的条件键，描述整段重建在刷新入口——设计
  // §5.2「执行正确不能证明模型投影已及时刷新」的事件缺失对照同口径）。
  env.registry.spawn.capabilities = {};
  await tool.execute({ description: '甲', prompt: '任务。' }, EXEC);
  for (const key of ROUTE_KEYS) {
    assert.equal(key in tool.parameters.properties, false,
      `后端撤回支持 + execute → ${key} 从借用 schema 消失`);
  }
  refreshToolDescriptions(tool, env.view);
  assert.match(tool.description, /not accepted here/,
    '撤回后经刷新点描述不再宣告路由键可用（旧 schema 诱导输入已拒键的形态关闭）');
});

hostTest('async_agent：继承上下文后端（fork）的描述与 prompt 说明如实写继承，spawn 保留自包含（A-F06 反例二）', () => {
  // fork 假件声明 inheritsParentContext：描述与 prompt 参数说明切换继承档。
  const envFork = agentEnv({
    providers: {
      fork: { name: 'fork', prepareContinuable() {}, capabilities: { agentOptions: true }, inheritsParentContext: true }
    }
  });
  envFork.setConfig({ subagentProvider: 'fork' });
  const forkTool = createAgentTool(envFork.ctx, envFork.view);
  assert.match(forkTool.description, /inherits the parent conversation context/,
    'fork 描述如实说明继承父对话上下文');
  assert.doesNotMatch(forkTool.description, /does not see this conversation/,
    '继承型后端不得写"看不到本对话"');
  assert.match(forkTool.parameters.properties.prompt.description,
    /inherits this conversation/,
    'fork 的 prompt 参数说明按继承语义生成');
  assert.doesNotMatch(forkTool.parameters.properties.prompt.description, /cannot see this conversation/);

  // zh 档同锁。
  envFork.setConfig({ agentLang: 'zh' });
  const forkZh = createAgentTool(envFork.ctx, envFork.view);
  assert.match(forkZh.description, /继承父对话上下文/);
  assert.doesNotMatch(forkZh.description, /看不到本对话/);
  assert.match(forkZh.parameters.properties.prompt.description, /继承本对话的上下文/);

  // 对照：spawn（非继承）保留自包含要求。
  const envSpawn = agentEnv();
  const spawnTool = createAgentTool(envSpawn.ctx, envSpawn.view);
  assert.match(spawnTool.description, /does not see this conversation/);
  assert.match(spawnTool.parameters.properties.prompt.description, /cannot see this conversation/);
});

// ── R3-F04 回归：宿主后端事件驱动模型侧刷新（真实 Cordis／ToolRuntime） ──────

const cordisModule = await loadOfflineSafe('@deepseek-ai/cordis');
const systemPromptModule = await loadOfflineSafe('@deepseek-ai/dsh-system-prompt');
const toolsHostModule = await loadOfflineSafe('@deepseek-ai/dsh-tools');
const realCordisTest = await hostTestByProbe(
  [agentModule, hostModule, cordisModule, systemPromptModule, toolsHostModule].some((m) => m === undefined)
);

realCordisTest('async_agent：宿主 subagent/provider-added／removed 事件后模型侧 schema 与任务书文案即时同步（R3-F04，真实 Cordis）', async () => {
  const { Context } = cordisModule;
  const { SystemPrompt } = systemPromptModule;
  const { ToolRuntime } = toolsHostModule;
  const { fakeCtx } = await import('./_helpers.mjs');

  const f = fakeCtx();
  const ctx = new Context();
  // 后端替身：能力与继承方式在测试中就地改写（宿主侧只经重注册广播——
  // 事件载荷带后端现值，与 registerProvider 的 emit 形态一致）。
  let current = {
    name: 'probe-backend', inheritsParentContext: false,
    capabilities: { agentPreset: false, agentOptions: true }, prepareContinuable() {}
  };
  ctx.provide('subagents', { getProvider: () => current });
  for (const key of ['jobs', 'shell', 'shellEnv', 'timer', 'sessionProjections', 'workingDirectory']) {
    ctx.provide(key, f.ctx[key]);
  }
  ctx.provide('agentPresets', { presetForSession: () => null });
  ctx.provide('agents', { get() {} });
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(ToolRuntime);
  await ctx.plugin(hostModule, {
    toolName: 'async_agent', allowedAgentPresets: ['standard'],
    settings: { subagentProvider: 'probe-backend' }
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const snap = () => {
    const schema = ctx.tools.schemas().find((entry) => entry.name === 'async_agent');
    return {
      presetKey: schema?.parameters?.properties?.agent_preset !== undefined,
      promptDesc: schema?.parameters?.properties?.prompt?.description,
      description: schema?.description
    };
  };

  try {
    const initial = snap();
    assert.equal(initial.presetKey, false, '后端不声明 agentPreset 能力时 agent_preset 不暴露');

    // 能力增：provider-added 事件（载荷＝后端现值）→ 条件键即时出现，
    // 不等待设置变化、不先经一次创建调用。
    current = { ...current, capabilities: { agentPreset: true, agentOptions: true } };
    ctx.emit('subagent/provider-added', current);
    await tick();
    const afterCapability = snap();
    assert.equal(afterCapability.presetKey, true, 'provider-added 后 agent_preset 即时暴露（R3-F04 反例翻转）');

    // 继承方式变化按宿主语义＝注销＋重注册成对事件；任务书两语形态随之刷新。
    const beforeInherit = snap();
    current = { ...current, inheritsParentContext: true };
    ctx.emit('subagent/provider-removed', 'probe-backend');
    ctx.emit('subagent/provider-added', current);
    await tick();
    const afterInherit = snap();
    assert.notEqual(afterInherit.promptDesc, beforeInherit.promptDesc,
      'provider-removed＋added 成对事件后任务书文案按继承语义刷新（R3-F04 反例翻转）');
    assert.match(afterInherit.promptDesc, /inherits this conversation/);

    // 移除：provider-removed 事件 → 条件键即时收回。
    current = { ...current, capabilities: { agentOptions: true } };
    ctx.emit('subagent/provider-removed', 'probe-backend');
    await tick();
    assert.equal(snap().presetKey, false, 'provider-removed 后 agent_preset 即时收回');
  } finally {
    await ctx.fiber.dispose();
  }

  // zh 档事件刷新：语言档经 configView 现读，事件路径与设置路径共用同一刷新
  // 函数——中文行的任务书文案须随事件就地切到中文继承形态（若事件路径丢失
  // 语言处理固定 en，本腿红）。
  const zhCtx = new Context();
  let zhBackend = {
    name: 'probe-backend-zh', inheritsParentContext: false,
    capabilities: { agentOptions: true }, prepareContinuable() {}
  };
  zhCtx.provide('subagents', { getProvider: () => zhBackend });
  for (const key of ['jobs', 'shell', 'shellEnv', 'timer', 'sessionProjections', 'workingDirectory']) {
    zhCtx.provide(key, f.ctx[key]);
  }
  zhCtx.provide('agentPresets', { presetForSession: () => null });
  zhCtx.provide('agents', { get() {} });
  await zhCtx.plugin(SystemPrompt);
  await zhCtx.plugin(ToolRuntime);
  const zhProduct = await zhCtx.plugin(hostModule, {
    toolName: 'async_agent',
    settings: { subagentProvider: 'probe-backend-zh', agentLang: 'zh' }
  });
  const zhSnap = () => zhCtx.tools.schemas().find((entry) => entry.name === 'async_agent')
    ?.parameters?.properties?.prompt?.description;
  try {
    assert.match(zhSnap(), /看不到本对话/, 'zh 行初始任务书按自包含中文形态');
    zhBackend = { ...zhBackend, inheritsParentContext: true };
    zhCtx.emit('subagent/provider-added', zhBackend);
    await tick();
    assert.match(zhSnap(), /继承本对话的上下文/,
      'zh 行经 provider-added 事件后任务书切中文继承形态（事件路径不丢语言档）');
    assert.doesNotMatch(zhSnap(), /inherits this conversation/, '不得回落英文形态');

    // off() 取消效果：行卸载后订阅必须退订——改后端再发事件，描述不得再变
    //（若清理失效、订阅仍活，描述会翻回自包含形态，本断言红）。
    const settledDesc = zhSnap();
    await zhProduct.dispose();
    zhBackend = { ...zhBackend, inheritsParentContext: false };
    zhCtx.emit('subagent/provider-added', zhBackend);
    await tick();
    assert.equal(zhSnap() ?? settledDesc, settledDesc,
      '行卸载后事件订阅已退订——描述不再随事件刷新（off() 生效）');
  } finally {
    await zhCtx.fiber.dispose();
  }
});

hostTest('async_agent 参数说明（COPY-RC-EFFORT-01）：reasoning_effort 键按契约形态分档——嵌套可单独提供、扁平走正断言口径', () => {
  // 修前红：单键 param.agent.reasoning_effort 不分形态，扁平形态（rc.2+）的参数
  // 说明也含「可单独提供」（may be supplied alone）——对扁平宿主是错误承诺
  //（单独提供在创建前被 effortRequiresRoute 拒绝）。修后：.nested／.flat 两键，
  // 消费点（descriptions.js 参数表）按 subagentContract() 形态选键——与
  // param.wait.targets.idFlat 同款分档用法；形态锚＝check-model-text 口径
  //（en.flat 零 CJK 且不含 “may be supplied alone”，en.nested 含该句）。
  // flat 的语义按需求 2.3.1（rc.2–rc.5 行）用正断言陈述：显式强度要求同调用
  // 提供 provider＋model；只显式选择路由而省略强度时用所选模型默认值
  //（不沿用父代理或配置中的强度）；三者全省略按配置默认与兼容继承处理——
  // 不再以「三键齐备或全省略」的排他句表达（负向措辞把合法的只选路由
  // 形态说成了非法变体）。
  const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
  assert.ok(!CJK.test(TEXT.en['param.agent.reasoning_effort.flat']), 'en.flat 零 CJK（check-model-text 口径）');
  assert.ok(!TEXT.en['param.agent.reasoning_effort.flat'].includes('may be supplied alone'),
    'en.flat 不得含「可单独提供」——修前红＝扁平形态说明含该句（大小写两态都算）');
  assert.ok(!/may be supplied alone/i.test(TEXT.en['param.agent.reasoning_effort.flat']
    .replace('May be supplied alone', '')), 'en.flat 任何大小写形态都不含「可单独提供」承诺');
  assert.match(TEXT.en['param.agent.reasoning_effort.flat'],
    /provider and model must be supplied in the same call/i,
    'en.flat 正断言①：显式指定强度要求同一调用同时提供 provider 与 model');
  assert.match(TEXT.en['param.agent.reasoning_effort.flat'],
    /selected model's default effort/i,
    'en.flat 正断言②：只显式选择路由而省略强度时使用所选模型默认值');
  assert.match(TEXT.en['param.agent.reasoning_effort.flat'], /omitting all three/i,
    'en.flat 正断言③：三者全省略的继承口径在场');
  assert.match(TEXT.en['param.agent.reasoning_effort.nested'], /may be supplied alone/i,
    'en.nested 保留「可单独提供」（rc.1 嵌套形态现行行为）');
  assert.match(TEXT.zh['param.agent.reasoning_effort.flat'], /必须在同一调用里同时提供 provider 与 model/,
    'zh.flat 正断言①：显式强度要求同调用提供 provider 与 model');
  assert.match(TEXT.zh['param.agent.reasoning_effort.flat'], /使用所选模型的默认值/,
    'zh.flat 正断言②：省略强度时用所选模型默认值（与需求 2.3.1 同句式）');
  assert.ok(CJK.test(TEXT.zh['param.agent.reasoning_effort.flat']), 'zh.flat 在场且含中文');
  assert.ok(CJK.test(TEXT.zh['param.agent.reasoning_effort.nested']), 'zh.nested 在场且含中文');
  // 消费点选键：构造期按形态取描述（defineTool 固化为 JSON Schema 的参数表）。
  const env = agentEnv();
  try {
    pinSubagentForm('nested');
    const nestedTool = createAgentTool(env.ctx, env.view);
    assert.equal(nestedTool.parameters.properties.reasoning_effort.description,
      TEXT.en['param.agent.reasoning_effort.nested'], '嵌套形态选 nested 键');
    pinSubagentForm('flat');
    const flatTool = createAgentTool(env.ctx, env.view);
    assert.equal(flatTool.parameters.properties.reasoning_effort.description,
      TEXT.en['param.agent.reasoning_effort.flat'], '扁平形态选 flat 键');
  } finally {
    // 本文件形态基线＝嵌套（文件头注释）：复原，不串扰既有断言。
    pinSubagentForm('nested');
  }
});
