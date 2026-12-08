/**
 * `async_workflow` 工具的单测（对应设计 §3.5 编排作业）。
 *
 * 断言骨架（单元层）：
 * - **执行即注册**：准入先于引擎启动；label=meta.name、kind=
 *   'async-workflow'、owner=会话 id；meta.description 进 progress 行；
 * - **引擎同步抛不冒充准入拒绝**：run() 内的同步错误按原样重抛（诚实工具错误：
 *   什么都没跑），宿主 start 的准入错误才包装成可读拒绝；
 * - **首次等待＝五信号竞速**：结算/插话/迟到作答/abort/预算——任何信号
 *   只结束等待，run.cancel 只属于 job_kill（abort 不接）；
 * - **宿主保真**：renderWorkflowResult 文本、jobOutcomeOf 三支、
 *   mirror 的 log 通道事件、recorder 的四类会话记录、append 失败永久停录。
 *
 * 引擎与注册表都是测试替身（`_helpers.mjs` 的 fakeCtx/fake jobs）；引擎替身只
 * 实现本插件真正调用到的成员（start → {id, meta, result, cancel, dispose}）。
 */
import assert from 'node:assert/strict';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';
import { resolveConfig } from '../lib/config.js';
import { LATE_ANSWER_EVENT } from '../lib/interrupts.js';
import { checkedTool, fakeAgent, fakeCtx, freezeTimers, inboxPayload } from './_helpers.mjs';

// 宿主链动态守卫（lib/workflow.js、lib/wait.js → dsh-tools/descriptions）：
// 离线形态锚缺席时本文件仍可加载，全部用例自跳过并打印理由（ci.yml offline 作业的契约）。
// lib/delivery.js 同属宿主链（静态依赖 @deepseek-ai/dsh-llm）——账本经同一
// 动态守卫装载（判据 C：测试文件不得静态闭包触达宿主链）。
const workflowModule = await loadOfflineSafe('../lib/workflow.js');
const waitModule = await loadOfflineSafe('../lib/wait.js');
const deliveryModule = await loadOfflineSafe('../lib/delivery.js');
const { createWorkflowTool: buildWorkflowTool, wrapScriptWithRootGuard: wrapScript } = workflowModule ?? {};
const { createWaitTool: buildWaitTool } = waitModule ?? {};
const { ledger } = deliveryModule ?? {};
const hostTestForWorkflow = await hostTestFor('../lib/workflow.js', '../lib/wait.js');
// §2.6 输入代记账的装置近似（同 test/jobs.test.mjs 的口径）：真实宿主里模型
// 的每次工具调用之间隔着新输入（代边界重置内容预算）；锚共用主体 id 且装置
// 不发 agent/turn-stopping——每个锚开始时把全部主体的代额度归零＝「锚＝新
// 输入代」（WAIT-ITEMS-01 起条目额度 spentItems 同归零），锚内串行调用仍按
// 同代合计（受控合计判据由 RC-GEN 专证）。
const hostTest = (name, fn) => hostTestForWorkflow(name, async (...args) => {
  for (const subject of ledger?.subjects.values() ?? []) {
    subject.generation.spent = 0;
    subject.generation.spentItems = 0;
  }
  return fn(...args);
});

const createWorkflowTool = (ctx, config) => checkedTool(buildWorkflowTool(ctx, config));
const createWaitTool = (ctx, config) => checkedTool(buildWaitTool(ctx, config));

/**
 * 引擎替身：`start(spec)` 返回 run（result 悬置到测试调 `_resolve`）。探针：
 * `calls`（start 的 spec 序列）、`runs`（各 run）、每个 run 的
 * `cancelCalls`/`lastCancelReason`/`disposeCalls`。
 * 保真点：`cancel(reason)` 让 `result` 以 `stopReason:'cancelled'` 结算
 * （宿主引擎契约——否则 done 链永远悬置，kill 路径测不出来）。
 * `onStart` 在每次 `start(spec)` 入口同步调用——确定性时钟用它在**引擎启动
 * 阶段**推进可控耗时（见 `controllableClock`）。
 * @param {{ onStart?: () => void }} [options]
 */
function fakeEngine({ onStart } = {}) {
  const calls = [];
  const runs = [];
  const engine = {
    calls,
    runs,
    start(spec) {
      calls.push(spec);
      onStart?.();
      const run = {
        id: `wf-run-${calls.length}`,
        meta: spec.meta,
        cancelCalls: 0,
        lastCancelReason: undefined,
        disposeCalls: 0,
        cancel(reason) {
          run.cancelCalls += 1;
          run.lastCancelReason = reason;
          run._resolve({ stopReason: 'cancelled', agentsStarted: 0 });
        },
        dispose() { run.disposeCalls += 1; return Promise.resolve(); }
      };
      run.result = new Promise((resolve) => { run._resolve = resolve; });
      runs.push(run);
      return run;
    }
  };
  return { engine, calls, runs };
}

/**
 * 组装一次被测环境：假 ctx + 引擎替身 + 会话 append 探针。
 * @param {object} [configOverrides]
 * @param {{ clock?: { advance: (ms: number) => void, restore: () => void } }} [options]
 *   `clock` 给定时，引擎启动阶段按 `STARTUP_COST_MS` 推进可控时钟——让出窗口
 *   用例以此获得**确定性的启动前后差**（见 `controllableClock`）。
 */
function rig(configOverrides = {}, { clock } = {}) {
  const f = fakeCtx();
  const { engine, calls, runs } = fakeEngine({
    onStart: clock === undefined ? undefined : () => clock.advance(STARTUP_COST_MS)
  });
  f.ctx.get = (key) => (key === 'workflowEngine' ? engine : undefined);
  const agent = fakeAgent();
  const appends = [];
  agent.session.append = (type, data) => { appends.push([type, data]); };
  const config = resolveConfig({ toolName: 'async_workflow', ...configOverrides });
  const tool = createWorkflowTool(f.ctx, config);
  return { f, engine, calls, runs, agent, appends, config, tool };
}

const BASE_ARGS = {
  script: 'return 1;',
  meta: { name: 'wf-demo', description: 'demo workflow for tests' },
  yield_ms: 600000
};

/**
 * 确定性时钟下引擎启动/注册阶段的可控耗时（毫秒）。让出窗口用例断言
 * `elapsed_ms` 恰等于它：t0 在 execute 入口的实现读到这个差值，而把 t0 挪到
 * 竞速入口/结束处或让 elapsed 恒为 0 的变异都读不到（详见 `controllableClock`）。
 */
const STARTUP_COST_MS = 7;

/**
 * 可控时钟：只替换 `Date.now` 的读数，测试全程不等待真实时间。
 *
 * 用途是给 `elapsed_ms` 一个**确定性的启动前后差**：产品在 execute 入口取
 * t0、在竞速定局后取终值。时钟只在引擎 `start` 的入口推进一次
 * （`STARTUP_COST_MS`），竞速内零推进——于是 `elapsed_ms` 的读数完全由
 * t0 的取点决定，不依赖真实调度。以前用「实测墙钟 − 2ms 容差」当下界的写法
 * 抓不住「t0 挪到竞速入口」的变异（测试自己的 sleep 同样计入竞速，两种取点
 * 都过界），也不保证下界为正；本装置两个缺口都补上。
 *
 * 只影响 `Date.now`；产品的等待与超时语义（`ctx.timer`、`jobs.wait`）不经过它，
 * 本装置不改产品时长语义。
 *
 * @param {number} [startAt] - 起始读数。
 * @returns {{ advance: (ms: number) => void, restore: () => void }} 时钟句柄。
 */
function controllableClock(startAt = 1000) {
  const realDateNow = Date.now;
  let now = startAt;
  Date.now = () => now;
  return {
    advance(ms) { now += ms; },
    restore() { Date.now = realDateNow; }
  };
}

hostTest('async_workflow（R34-a/b/g）：预算内完成 → 宿主同形结算文本；注册字段与呈现层齐全', async () => {
  const { f, runs, agent, appends, tool } = rig();
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  // 预算内完成：run.result 在让出窗口里 resolve（五信号竞速的 wait 支带终态）。
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 2, value: { ok: true } });
  const result = await pending;

  assert.equal(result.status, 'completed');
  assert.equal(
    result.result,
    'workflow "wf-demo" completed (2 agents).\nReturn value:\n{\n  "ok": true\n}',
    '结算文本与宿主 renderResult 逐字同形（:204-209）'
  );
  // 执行即注册——准入字段。
  assert.equal(f.jobsFake.registeredSpecs.length, 1, '执行即注册（哪怕预算内就结算）');
  const spec = f.jobsFake.registeredSpecs[0];
  assert.equal(spec.kind, 'async-workflow');
  assert.equal(spec.label, 'wf-demo', 'R34-g：label=meta.name');
  assert.equal(spec.owner, agent.id);
  // meta.description 进 progress 行。
  assert.equal(f.jobsFake.views()[0].progress, 'demo workflow for tests');
  // 预算内结算的等待是活 waiter → 宿主不补发完成通知。
  assert.equal(f.jobsFake.wasAwaited(spec === null ? '' : f.jobsFake.views()[0].id), true,
    '预算内结算 → awaited=true → 不补发通知');
  // recorder：run-start + run-end 两条会话记录（stopReason 在册）。
  assert.deepEqual(appends[0], ['tool-workflow/run-start', { runId: 'wf-run-1', name: 'wf-demo' }]);
  assert.deepEqual(appends[appends.length - 1], ['tool-workflow/run-end', { runId: 'wf-run-1', stopReason: 'completed' }]);
  // dispose 在 done 链先于 finish（宿主次序）。
  assert.equal(runs[0].disposeCalls, 1, 'done 链先 dispose 引擎 run');
  // 呈现层：generic 卡 + 标题 wf 名 + rawInput=script。
  const card = tool.presentCall(BASE_ARGS);
  assert.equal(card.card, 'generic');
  assert.equal(card.title, 'workflow: wf-demo');
  assert.equal(card.rawInput, 'return 1;');
});

hostTest('async_workflow（R34-b）：准入先于引擎启动（注册表 start 在 engine.start 之前）', async () => {
  const { f, engine, runs, agent, tool } = rig();
  const order = [];
  const originalStart = f.ctx.jobs.start.bind(f.ctx.jobs);
  f.ctx.jobs.start = (spec) => {
    order.push('admission');
    return originalStart(spec);
  };
  engine.start = new Proxy(engine.start, {
    apply(target, thisArg, args) {
      order.push('engine');
      return Reflect.apply(target, thisArg, args);
    }
  });
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 0, value: null });
  await pending;
  assert.deepEqual(order, ['admission', 'engine'], '引擎只许在准入之后启动（R34-b）');
});

hostTest('async_workflow（R34-b）：引擎同步抛 → 原样重抛（不冒充准入拒绝、不包装）', async () => {
  const f = fakeCtx();
  const { engine } = fakeEngine();
  let engineCalls = 0;
  f.ctx.get = () => {
    engineCalls += 1;
    return {
      start() { throw new Error('script failed to parse: unexpected token }'); }
    };
  };
  const agent = fakeAgent();
  agent.session.append = () => {};
  const tool = createWorkflowTool(f.ctx, resolveConfig({ toolName: 'async_workflow' }));
  // 并发安全声明：未声明＝exclusive 独占（批次调度语义见 facts 登记簿）——
  // 一次编排的后台生命周期会把同批其他调用全部串行挡住。五工具同口径 true。
  // 宿主包装器对参数不合法的调用返回 false（dsh-tools :882-885），须带合法参数。
  assert.equal(tool.isConcurrencySafe(BASE_ARGS), true, 'async_workflow 必须声明并发安全');
  await assert.rejects(
    () => tool.execute(BASE_ARGS, { agent, signal: new AbortController().signal }),
    // 恰为原文（逐字相等）：包装成 startRefused 文案的变异在此必红——包装文案
    // 嵌入宿主原文后不再逐字相等（负向红条件）。
    (error) => error.message === 'script failed to parse: unexpected token }',
    '引擎的同步错误必须原样到达模型侧（诚实：什么都没跑；非 startRefused 文案）'
  );
  assert.equal(engineCalls, 1, '服务现读恰好一次');
});

hostTest('async_workflow（R34-b/R8）：宿主注册表拒绝 → 可读的启动前拒绝文案；引擎零调用', async () => {
  const { f, engine, agent, tool } = rig();
  f.ctx.jobs.start = () => { throw new Error('owner limit: 10 concurrent jobs reached'); };
  await assert.rejects(
    () => tool.execute(BASE_ARGS, { agent, signal: new AbortController().signal }),
    (error) => /refused before the process launched/.test(error.message)
      && /owner limit: 10/.test(error.message),
    '准入拒绝必须带宿主原文与行动出路（R8/R29-f），不是裸甩'
  );
  assert.equal(engine.calls.length, 0, '引擎不得启动（没有可取消的 run）');
  assert.equal(f.jobsFake.registeredSpecs.length, 0);
});

hostTest('async_workflow（RA-FIRSTWAIT-LEAK）：终态分支结算构造失败也注销等待登记', async () => {
  // stopReason:'error' → 结局 failed → directSettle 的 settleNow 抛错原样重抛
  //（与宿主前台 stopReasonError 同向）——该抛错出口必须同时注销 claimWait
  // 的登记（验收 RA-FIRSTWAIT-LEAK 的 workflow 侧；与 async_run 同款缺陷形态）。
  const { f, runs, agent, tool } = rig();
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  runs[0]._resolve({ stopReason: 'error', error: 'engine exploded', agentsStarted: 0, value: null });
  await assert.rejects(
    () => pending,
    (error) => error.message === 'engine exploded',
    'failed 结局按原错重抛（不包装）'
  );
  const subject = ledger.subjects.get(agent.id);
  assert.ok(subject === undefined || subject.activeWaits.size === 0,
    '结算构造失败出口必须注销等待登记（RA-FIRSTWAIT-LEAK）');
});

hostTest('async_workflow（B-SOL-01／需求 §2.4.1）：根值守卫——undefined 根（显式／无 return）脚本层抛错，null 与对象原样通过', async () => {
  // 宿主引擎对根 undefined 有「物化为 null」例外（进程内放行＋跨进程载体折叠），
  // 显式 return null 与漏写返回值在引擎侧不可区分。守卫在脚本层判定：
  // 包装产物按引擎同款外层 async 语境直接求值，正反判据都取实际行为。
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  // 守卫文案经 text.js 双语键传入（error.workflowRootGuard）——这里用 en 档原文。
  const guardMessage = 'workflow script returned no JSON-serializable value (undefined root); '
    + 'return an explicit value, or null if null is intended';
  const evalWrapped = async (script) => new AsyncFunction(wrapScript(script, guardMessage))();

  await assert.rejects(() => evalWrapped('return undefined;'), /undefined root/,
    '显式 return undefined 按运行错误失败（不折成 null 冒充成功）');
  await assert.rejects(() => evalWrapped('const x = 1;'), /undefined root/,
    '无 return 的脚本同样失败（漏写返回值不再显示为 null）');
  await assert.rejects(() => evalWrapped('return await Promise.resolve(undefined);'), /undefined root/,
    '异步求值得到 undefined 同样失败（顶层 await 语义保留在包装内层）');
  assert.equal(await evalWrapped('return null;'), null, '合法 null 原样通过（与 undefined 区分开）');
  assert.deepEqual(await evalWrapped('return { marker: "B-SOL-01", n: 3 };'),
    { marker: 'B-SOL-01', n: 3 }, '普通 JSON 对象原样通过');
  assert.equal(await evalWrapped('await Promise.resolve(1); return 5;'), 5,
    '顶层 await＋返回数字正常');
  // 引擎注入的钩子在外层作用域（经函数形参可见）：包装不隔离钩子名。
  const viaHook = await new AsyncFunction('agent', wrapScript('return await agent("p");', guardMessage))(
    async (prompt) => `done:${prompt}`
  );
  assert.equal(viaHook, 'done:p', '包装后的脚本仍能看到外层钩子绑定');
});

hostTest('async_workflow（B-SOL-02／WORKFLOW-ERROR-SOURCE-LINES）：守卫前缀与脚本首行同行——运行错误行号零偏移，多行错误保持可定位', async () => {
  // 守卫包装不再给原脚本前插一行：前缀与首行同写一行，原脚本第 K 行仍是包装
  // 产物第 K 行。判据三层：结构（逐行对照）、行为（第 1／第 3 行运行错误的报
  // 行号与无包装基线的差恰为「原行号−1」＝守卫贡献零偏移）、边界说明（经
  // Function 构造器编译的语法错误在本运行时没有 <anonymous> 行号帧——行号
  // 保真覆盖运行错误栈帧；语法错误的定位本就不走行号，包装不吞错误类别）。
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const guardMessage = 'guard';
  const firstAnonymousLine = (error) => {
    const hit = /<anonymous>:(\d+):\d+/.exec(error?.stack ?? '');
    return hit === null ? null : Number(hit[1]);
  };

  // 结构：原脚本第 K 行＝包装产物第 K 行（首行带前缀；列偏移不属行号）。
  const wrapped = wrapScript('let a = 1;\nlet b = 2;\nreturn a + b;\n', guardMessage);
  const lines = wrapped.split('\n');
  assert.match(lines[0], /let a = 1;$/, '原第 1 行语句仍在产物第 1 行（守卫前缀同行，不另起行）');
  assert.match(lines[1], /^let b = 2;/, '原第 2 行位置不变');
  assert.match(lines[2], /^return a \+ b;/, '原第 3 行位置不变');

  // 行为：先量本机基线（无包装、单行 throw 的报行号——AsyncFunction 函数体自
  // 第 3 行起，具体数值随运行时，不写死），再对包装产物在第 1／第 3 行植入
  // 运行错误，报行号差必须恰为 K−1。
  const baselineError = await new AsyncFunction('throw new Error("baseline");')().catch((e) => e);
  const baseline = firstAnonymousLine(baselineError);
  assert.ok(Number.isInteger(baseline), '基线可测（stack 含 <anonymous> 行号帧）');
  const lineOf = async (script) => firstAnonymousLine(await new AsyncFunction(script)().catch((e) => e));
  assert.equal(await lineOf(wrapScript('throw new Error("boom-1");', guardMessage)), baseline,
    '原第 1 行运行错误报行号＝基线（守卫零偏移）');
  assert.equal(await lineOf(wrapScript('\n\nthrow new Error("boom-3");', guardMessage)), baseline + 2,
    '原第 3 行运行错误报行号＝基线+2（多行脚本行号原样可定位）');

  // 边界对照：语法错误在构造期抛 SyntaxError（包装不吞、不改变错误类别），
  // 本运行时的构造器语法错误无 <anonymous> 行号帧——如实记为「不走行号定位」。
  let syntaxError = null;
  let syntaxFrame = 'not-thrown';
  try {
    new AsyncFunction(wrapScript('let a = 1;\nlet x = ;\nreturn 1;', guardMessage));
  } catch (error) {
    syntaxError = error;
    syntaxFrame = firstAnonymousLine(error);
  }
  assert.ok(syntaxError instanceof SyntaxError, '语法错误按 SyntaxError 在构造期抛出（错误类别不被包装改写）');
  assert.equal(syntaxFrame, null, '构造器语法错误无行号帧（定位不走行号——与包装无关的运行时形态，如实记录）');
});

hostTest('async_workflow（B-SOL-01）：engine.start 收到守卫包装后的脚本；completed＋undefined 根按防御支失败', async () => {
  const { runs, calls, agent, tool } = rig();
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  assert.match(calls[0].script, /__dshAsyncWorkflowRootValue/, '引擎收到守卫包装脚本');
  assert.match(calls[0].script, /return 1;/, '用户脚本原文完整保留在内层');
  // 防御闭合：引擎契约若漂移成 completed＋undefined（守卫被绕过或引擎变更），
  // 结算按需求 §2.4.1 判失败，不渲染字面 undefined、不冒充 null。
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 0, value: undefined });
  await assert.rejects(() => pending, /unserializable root value/,
    'completed＋undefined 根按防御支失败');
});

hostTest('async_workflow（R34-a）：无 agent 语境 → 拒绝且零注册零引擎', async () => {
  const { f, engine, tool } = rig();
  await assert.rejects(
    () => tool.execute(BASE_ARGS, { signal: new AbortController().signal }),
    /async_workflow must be called from a model turn/,
    '无 agent 语境拒绝（设计 §3.1，与 async_run 同理）'
  );
  assert.equal(f.jobsFake.registeredSpecs.length, 0);
  assert.equal(engine.calls.length, 0);
});

hostTest('async_workflow（R34-a/需求 §3.2）：workflowEngine 缺席 → 可读错误；工具仍注册', async () => {
  const f = fakeCtx();
  f.ctx.get = () => undefined; // 组外行/无引擎部署的恒 miss 形态（需求 §3.2：可读拒绝）
  const agent = fakeAgent();
  agent.session.append = () => {};
  const tool = createWorkflowTool(f.ctx, resolveConfig({ toolName: 'async_workflow' }));
  await assert.rejects(
    () => tool.execute(BASE_ARGS, { agent, signal: new AbortController().signal }),
    /workflowEngine service is not available/,
    '引擎缺席必须可读（装载侧指引），不是 undefined 崩溃'
  );
  assert.equal(f.jobsFake.registeredSpecs.length, 0);
});

hostTest('async_workflow（需求 §2.1.3）：空 meta.name → 自解释前置错误；零注册零引擎', async () => {
  // 宿主 jobs.start 对空 label 抛「invalid job label」——若不在插件侧先拦，
  // 这句参数校验错误会被准入拒绝包装带上"存活的作业…用 job_kill"的触顶出路，
  // 误导模型去杀无关作业。前置校验必须先于注册（变异：删前置校验 → 本测红）。
  const { f, engine, agent, tool } = rig();
  for (const badName of ['', '   ']) {
    await assert.rejects(
      () => tool.execute(
        { ...BASE_ARGS, meta: { ...BASE_ARGS.meta, name: badName } },
        { agent, signal: new AbortController().signal }
      ),
      (error) => /meta\.name must be a non-empty string/.test(error.message)
        && !/job_kill|存活的作业/.test(error.message),
      '空 name 必须给自解释错误，不得复用准入触顶模板'
    );
  }
  assert.equal(f.jobsFake.registeredSpecs.length, 0, '零注册（启动前拒绝）');
  assert.equal(engine.calls.length, 0, '引擎不得启动');
});

hostTest('async_workflow（R34-c·killed）：job_kill → run.cancel 一次；返回 killed 形状', async () => {
  const { f, runs, agent, tool } = rig();
  freezeTimers(f.ctx);
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  await new Promise((r) => { setTimeout(r, 5); });
  const jobId = f.jobsFake.views()[0].id;
  // kill-reason 合并是注册表行为（真实 dsh-jobs-local 把理由并进 detail）——替身
  // 侧由 settleJob 先占结算模拟同一快照形状。
  f.jobsFake.killJob(jobId, 'user killed via job_kill');
  f.jobsFake.settleJob(jobId, { status: 'killed', detail: 'user killed via job_kill' });
  const result = await pending;

  assert.equal(result.status, 'killed', 'kill 路径按 killed 形状返回');
  assert.match(result.detail, /user killed via job_kill/, 'kill 理由来自注册表合并');
  assert.equal(runs[0].cancelCalls, 1, '取消只经注册表 hooks.cancel → run.cancel，恰一次');
  assert.equal(runs[0].lastCancelReason, 'user killed via job_kill');
  // cancel 后引擎 run.result 以 cancelled 结算 → done 链 dispose 过引擎。
  assert.equal(runs[0].disposeCalls, 1, 'cancelled 结算同样走 dispose（宿主次序）');
});

hostTest('async_workflow（R34-c·插话）：让出窗口内用户消息 → 句柄 + 提前让出注记；run 存活', async () => {
  // 确定性装置：可控时钟 + 竞速入口注入，全程零真实等待。插话监听在
  // `raceFirstWait` 里先于 `ctx.jobs.wait` 武装——在 `jobs.wait` 的包装里发事件，
  // 事件必然落在让出窗口内。
  const clock = controllableClock();
  const { f, runs, agent, tool } = rig({}, { clock });
  freezeTimers(f.ctx);
  const realWait = f.ctx.jobs.wait.bind(f.ctx.jobs);
  f.ctx.jobs.wait = (id, timeoutMs, caller, signal) => {
    const wait = realWait(id, timeoutMs, caller, signal);
    f.emit('agent/inbox/inserted', inboxPayload({ agent, sourceKind: 'user', text: 'hold on', target: 'next-step' }));
    return wait;
  };
  const exec = { agent, signal: new AbortController().signal };
  try {
    const pending = tool.execute(BASE_ARGS, exec);

    const result = await pending;
    assert.equal(result.status, 'running', '插话 → 转后台句柄（恢复通道 = 完成通知）');
    assert.match(result.note, /ended early: a user message arrived/);
    assert.match(result.note, /async_wait\(targets=\[\{kind:"job", id:"/, '恢复示例照带');
    // elapsed 确定性读数：恰等于引擎启动阶段的可控耗时。时钟只在引擎 start
    // 入口推进——t0 取在 execute 入口才读得到这个差值；t0 挪到竞速入口或
    // 结束处、以及 elapsed 恒 0 的变异都得 0，在此必红。下界恒为正
    // （STARTUP_COST_MS > 0），不存在 `max(0, …)` 掩盖的零下界。
    assert.equal(result.elapsed_ms, STARTUP_COST_MS,
      `t0 取点在 execute 入口（实得 ${String(result.elapsed_ms)}，期望恰为启动阶段耗时 ${String(STARTUP_COST_MS)}）`);
    assert.ok(result.elapsed_ms < 600000, '插话先于预算到期返回');
    assert.equal(runs[0].cancelCalls, 0, '插话只结束等待，绝不取消 run（同款）');
    assert.equal(f.jobsFake.views()[0].status, 'running', '作业存活');
    assert.equal(f.jobsFake.waitersOf(result.job_id), 0, '竞速定局即撤销 waiter');
    runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: 1 });
    f.jobsFake.settleJob(result.job_id, { status: 'completed', detail: '1 agent' });
    assert.equal(f.jobsFake.wasAwaited(result.job_id), false, '撤销后的结算 → 完成通知照发');
  } finally {
    clock.restore();
  }
});

hostTest('async_workflow（R34-c·迟到作答）：迟到作答不提前结束首次等待（9.3.1 收紧）——正文留收件箱，结算才交回', async () => {
  const { f, runs, agent, tool } = rig();
  freezeTimers(f.ctx);
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  await new Promise((r) => { setTimeout(r, 5); });
  f.emit(LATE_ANSWER_EVENT, { agentId: agent.id, questionId: 'color', kind: 'answer', summary: 'Late answer for color: red' });

  // 迟到作答到达后一小段：等待不得收敛（非目标消息不提前结束首次等待）。
  let concluded = false;
  pending.then(() => { concluded = true; }, () => { concluded = true; });
  await new Promise((r) => { setTimeout(r, 10); });
  assert.equal(concluded, false, '迟到作答不再秒回句柄（旧形态已按 9.3.1 移除）');

  // 编排终态才是合法交回点：结算 → 直接交付（不是句柄）。
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: 'done' });
  const result = await pending;
  assert.equal(result.status, 'completed', '结算路径直接交付');
  assert.ok(!/lateArrived|Late answer/i.test(String(result.result ?? '') + String(result.note ?? '')),
    '作答摘要不进返回——留在收件箱按宿主节奏领取');
});

hostTest('async_workflow（R34-c·abort）：GUI 停止 → 句柄形状、run 存活、cancel 零调用', async () => {
  // 确定性装置（与 R34-c·插话用例同款）：可控时钟 + 竞速入口注入。exec.signal
  // 的 abort 转发监听同样在 `ctx.jobs.wait` 之前武装——在 wait 包装里触发 abort，
  // 事件必然落在让出窗口内。
  const clock = controllableClock();
  const { f, runs, agent, tool } = rig({}, { clock });
  freezeTimers(f.ctx);
  const controller = new AbortController();
  const realWait = f.ctx.jobs.wait.bind(f.ctx.jobs);
  f.ctx.jobs.wait = (id, timeoutMs, caller, signal) => {
    const wait = realWait(id, timeoutMs, caller, signal);
    controller.abort(new Error('tool call aborted'));
    return wait;
  };
  const exec = { agent, signal: controller.signal };
  try {
    const pending = tool.execute(BASE_ARGS, exec);

    const result = await pending;
    assert.equal(result.status, 'running', 'abort 分支按句柄口径（宿主整体改写，形状合法即可）');
    // elapsed 确定性读数：同 R34-c·插话用例——恰等于引擎启动阶段的可控耗时，
    // t0 挪到竞速入口/结束或 elapsed 恒 0 的变异在此必红。
    assert.equal(result.elapsed_ms, STARTUP_COST_MS,
      `t0 取点在 execute 入口（实得 ${String(result.elapsed_ms)}，期望恰为启动阶段耗时 ${String(STARTUP_COST_MS)}）`);
    assert.ok(result.elapsed_ms < 600000, 'abort 先于预算到期返回');
    assert.equal(runs[0].cancelCalls, 0, 'abort 不接 run.cancel（R34-e：真取消走 job_kill）');
    assert.equal(f.jobsFake.views()[0].status, 'running', '作业必须存活');
    assert.equal(f.jobsFake.waitersOf(result.job_id), 0, 'wait 已被 abort 摘除');
  } finally {
    clock.restore();
  }
});

hostTest('async_workflow（R34-c·预算）：yield 到期 → 句柄 + 预算口径 note；引擎零扰动', async () => {
  // minYieldMs:5 让 yield_ms:5 真生效（默认 1000 会把它夹紧——复查 N-2：
  // 下界必须锚生效窗口，否则「没等满」的变异不红）。
  const { f, runs, agent, tool } = rig({ minYieldMs: 5 });
  freezeTimers(f.ctx);
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute({ ...BASE_ARGS, yield_ms: 5 }, exec);
  const result = await pending;

  assert.equal(result.status, 'running', '首次等待到期 → 作业编号（默认首次等待 20 s 的同款语义）');
  assert.match(result.note, /first wait/, 'note 说明按首次等待到期让出');
  assert.match(result.note, /async_wait\(targets=\[\{kind:"job", id:"/);
  // 与 async_run 的 elapsed 口径同款：elapsed 覆盖整个**生效**首次等待窗口（t0 挪到
  // 等待开始之后、或没等满 5 ms 的变异在此必红）。
  assert.ok(result.elapsed_ms >= 5, `elapsed 覆盖生效首次等待窗口（实得 ${String(result.elapsed_ms)}）`);
  assert.equal(runs[0].cancelCalls, 0, '预算让出绝不取消 run');
  assert.equal(f.jobsFake.views()[0].status, 'running');
  assert.equal(f.jobsFake.waitersOf(result.job_id), 0, '预算路同撤 waiter（四路同款，I-5）');
});

hostTest('async_workflow（F-C·未证实档）：yield 到期且复查读取失败 → 未证实口径＋工作流称谓，不冒称命令', async () => {
  // 设计 §3.5／§2.5：编排首次等待同受证据分级——jobs.list 抛错按不可证处理，
  // note 换未证实变体（不作「仍在运行」断言），句柄与复查出路保留；共享模板
  // 的主体称谓按路径取「工作流」，编排不得误称命令。
  const { f, runs, agent, tool } = rig({ minYieldMs: 5 });
  f.ctx.jobs.list = () => { throw new Error('registry read failed'); };
  const exec = { agent, signal: new AbortController().signal };

  const result = await tool.execute({ ...BASE_ARGS, yield_ms: 20 }, exec);

  assert.equal(result.status, 'running', '句柄照常交付');
  assert.match(result.note, /could not confirm/, '未证实档：复查失败不作「仍在运行」断言');
  assert.match(result.note, /workflow/, '主体称谓是 workflow（共享模板分档）');
  assert.doesNotMatch(result.note, /\bcommand\b/, '编排不冒称 command');
  assert.match(result.note, /async_wait\(targets=\[\{kind:"job", id:"/);
  assert.equal(runs[0].cancelCalls, 0, '复查失败不影响 run 存活');
});

hostTest('async_workflow（F-D）：killed 无 detail → 渲染带终态状态行，不得为空串', () => {
  // 设计 §3.1（与需求 §2.2.2 的要求一致）：编排 killed 无 detail 的可见文本同样非空——
  // 与 async_run 的 killed 渲染同口径（设计 §3.5 称谓分档之外的一致形态）。
  const { tool } = rig();

  const bare = tool.output.render(BASE_ARGS, { status: 'killed' }).map((p) => p.text).join('\n');
  assert.notEqual(bare, '', '无 detail 的 killed 不得渲染成空串');
  assert.match(bare, /\[job killed\]/, '终态状态行回退在场');

  const withDetail = tool.output.render(BASE_ARGS, { status: 'killed', detail: 'kill reason: budget' }).map((p) => p.text).join('\n');
  assert.match(withDetail, /^kill reason: budget/, 'detail 在场时头条仍是 detail，维持既有形态');
});

hostTest('async_workflow（总预算平上界）：首次等待路径全程不得超有效 yield_ms + 300ms', async () => {
  // 首次等待路径同口径（设计 §2.1／§8.2 总预算行，真时钟）：全程上界＝
  // 有效 yield_ms＋300ms。engine 永不 resolve（真实形态：编排长时间运行），
  // 让出由首次等待到期驱动——让出之后的收尾（作业结算注册、note 组装）
  // 不得另行拖延。
  const { f, runs, tool } = rig({ minYieldMs: 20 });
  const exec = { agent: fakeAgent(), signal: new AbortController().signal };
  const startedAt = Date.now();
  const result = await tool.execute({ ...BASE_ARGS, yield_ms: 40 }, exec);
  const took = Date.now() - startedAt;
  assert.equal(result.status, 'running');
  assert.ok(took <= 340, `总时长 ${String(took)} ms 不得超过有效 40ms + 300ms = 340ms`);
  assert.equal(runs[0].cancelCalls, 0, '预算让出不取消 run（同款前提）');
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: 1 });
  f.jobsFake.settleJob(result.job_id, { status: 'completed', detail: '1 agent' });
});

hostTest('async_workflow（R34-d·mirror）：引擎生命周期事件 → 作业卡 log 通道与 progress', async () => {
  const { f, runs, agent, tool } = rig();
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  await new Promise((r) => { setTimeout(r, 5); });
  const runId = runs[0].id;
  const jobId = f.jobsFake.views()[0].id;

  f.emit('workflow/phase', { id: runId }, 'Phase One');
  f.emit('workflow/log', { id: runId }, 'planning fan-out');
  f.emit('workflow/agent-start', { id: runId }, { seq: 1, label: 'auditor', phase: 'audit', childId: 'child-1' });
  f.emit('workflow/agent-end', { id: runId }, { seq: 1, outcome: 'final answer delivered' });
  // 别的 run 的事件不得串卡（info.id 过滤，宿主 :21-35 同款）。
  f.emit('workflow/phase', { id: 'wf-run-999' }, 'unrelated');

  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: 'done' });
  await pending;

  assert.equal(f.jobsFake.views()[0].progress, 'Phase One', 'phase → updateProgress');
  const read = f.ctx.jobs.read(jobId, agent.id);
  const logText = read.chunks.filter((c) => c.channel === 'log').map((c) => c.text).join('');
  assert.match(logText, /▸ Phase One\n/, 'phase → log 通道追加（宿主 :25-27 同形）');
  assert.match(logText, /planning fan-out\n/);
  assert.match(logText, /agent #1 auditor started\n/, 'agent-start 文本（宿主 :29-31 同形）');
  assert.match(logText, /agent #1 final answer delivered\n/);
  assert.ok(!logText.includes('unrelated'), '他 run 的事件不得写进本作业卡');
  // mirror.stop 的结算后防御：结算后再发事件，不得再进卡。
  f.emit('workflow/log', { id: runId }, 'post-settle leak');
  f.emit('workflow/phase', { id: runId }, 'Post-Settle Phase');
  const read2 = f.ctx.jobs.read(jobId, agent.id);
  const logText2 = read2.chunks.filter((c) => c.channel === 'log').map((c) => c.text).join('');
  assert.ok(!logText2.includes('post-settle leak'), 'mirror.stop 后事件不进 log 通道');
  assert.equal(f.jobsFake.views()[0].progress, 'Phase One', 'mirror.stop 后 progress 不再更新');
});

hostTest('async_workflow（R34-d·recorder）：四类会话记录在册（run-start/agent-start/agent-end/run-end）', async () => {
  const { f, runs, agent, appends, tool } = rig();
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  await new Promise((r) => { setTimeout(r, 5); });
  const runId = runs[0].id;

  f.emit('workflow/agent-start', { id: runId }, { seq: 1, label: 'auditor', phase: 'audit', childId: 'child-1' });
  f.emit('workflow/agent-end', { id: runId }, { seq: 1, outcome: 'final answer delivered' });
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: 'done' });
  await pending;

  assert.deepEqual(appends, [
    ['tool-workflow/run-start', { runId, name: 'wf-demo' }],
    ['tool-workflow/agent-start', { runId, seq: 1, label: 'auditor', phase: 'audit', childId: 'child-1' }],
    ['tool-workflow/agent-end', { runId, seq: 1, outcome: 'final answer delivered' }],
    ['tool-workflow/run-end', { runId, stopReason: 'completed' }]
  ], '四类记录的载荷与宿主 recorder :83-124 同形');
  // 结算后防御的落档半边：finish+abandon 之后事件不再
  // 进会话档案（漏停录的变异在此必红）。
  f.emit('workflow/agent-end', { id: runId }, { seq: 2, outcome: 'post-settle record' });
  assert.equal(appends.length, 4, '结算后 recorder 不再写任何记录');
});

hostTest('async_workflow（R34-d/recordsRun）：PTC 子调度调用不写持久记录（[0.2.1-rc.2] 宿主 :393/:406 同判定）', async () => {
  const { f, runs, agent, appends, tool } = rig();
  // exec.parent 是 PTC transport 的子调度标记——宿主只让顶层调用写档
  // （[0.2.1-rc.2] README:173「durable records are top-level and
  // observational」），与宿主同判定。
  const exec = { agent, signal: new AbortController().signal, parent: {} };
  const pending = tool.execute(BASE_ARGS, exec);
  await new Promise((r) => { setTimeout(r, 5); });
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: 1 });
  await pending;
  assert.equal(appends.length, 0, '子调度不写持久记录（run-start 也不写）');
});

hostTest('async_workflow（R34-d·recorder 失败路径）：append 抛错 → warn + 该 run 永久停录', async () => {
  const f = fakeCtx();
  const { engine, runs } = fakeEngine();
  f.ctx.get = () => engine;
  const agent = fakeAgent();
  const appends = [];
  agent.session.append = (type) => {
    appends.push(type);
    if (type === 'tool-workflow/agent-start') throw new Error('session sealed');
  };
  const tool = createWorkflowTool(f.ctx, resolveConfig({ toolName: 'async_workflow' }));
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  await new Promise((r) => { setTimeout(r, 5); });
  const runId = runs[0].id;

  f.emit('workflow/agent-start', { id: runId }, { seq: 1, label: 'a', childId: 'c' });
  f.emit('workflow/agent-end', { id: runId }, { seq: 1, outcome: 'ok' }); // 已停录：不得再 append
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: 1 });
  await pending;

  assert.deepEqual(appends, ['tool-workflow/run-start', 'tool-workflow/agent-start'],
    '第一次 agent-start 失败后，同 run 的后续记录全部停录（宿主 :87-94 永久停录）');
  assert.ok(f.logs.some(([level, text]) => level === 'warn' && /disabled durable record/.test(text)),
    '停录必须 warn（不是静默）');
});

hostTest('async_workflow（R34-g）：超长返回值截断——保首尾、标省略量（与读取路径同款）', async () => {
  const { f, runs, agent, tool } = rig({ maxResultChars: 40 });
  agent.session.append = () => {};
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: { blob: 'x'.repeat(200) } });
  const result = await pending;
  assert.equal(result.result.slice(0, 20), 'workflow "wf-demo" c', '头部说明与正文开头必须保留');
  assert.match(result.result, /\[output truncated: 176 chars omitted\]/, '省略量标注必须在场（双语键 render.truncated）');
  assert.ok(result.result.includes('"\n}\n'), 'JSON 尾部必须保留——尾部内容不得因首截断永久丢失（需求 §2.2.3）');
  // D2/COPY-RESULT-LOCATION-01（需求 5.7.10）：编排直付被份额裁剪 ⇒ 正文尾随
  // 当次上限行＋定位行（值＝本次实际生效份额 40，非当前编辑值；说明行不计
  // 正文份额——bodyChars 口径不变，见 R34-h）。
  assert.ok(result.result.endsWith('Async tool settings → What the agent receives → Result character limit'),
    '定位行收尾（en 档路径档逐字）');
  assert.ok(result.result.includes('Character limit for this result: 40'), '当次上限行在场（值＝份额 40）');
});

hostTest('async_workflow（R34-g·zh）：完成渲染与截断标注随 agentLang 切换', async () => {
  const { f, runs, agent, tool } = rig({ maxResultChars: 40, agentLang: 'zh' });
  agent.session.append = () => {};
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 2, value: { blob: 'x'.repeat(200) } });
  const result = await pending;
  assert.match(result.result, /workflow「wf-demo」已完成（2 个子代理）。/, '中文档头部说明必须为中文（需求 §5.3）');
  assert.match(result.result, /\[输出已截断：省略 176 字符\]/, '截断标注必须随语言档切换');
  assert.ok(result.result.includes('"\n}\n'), '中文档同样保首尾');
  assert.ok(result.result.includes('本次结果字符上限：40'), 'zh 档当次上限行逐字（{上限} 占位名按需求表存储）');
  assert.ok(result.result.endsWith('异步工具设置 → 发送给 Agent 的内容 → 结果字符上限'), 'zh 档定位行逐字收尾');
  // WAIT-S01：编排首等直付被裁剪时同样直接附句柄与续取调用（zh 档），先于上限行。
  const jobId = f.jobsFake.views()[0].id;
  const zhContinuation = `作业 ${jobId}：本次输出省略的中段已保留，没有丢失。需要继续读取时调用：\n  async_wait(wait_ms=0, targets=[{kind:"job", id:"${jobId}"}])`;
  assert.ok(result.result.includes(zhContinuation), 'zh 档续取说明在场、可直接照抄');
  assert.ok(result.result.indexOf(zhContinuation) < result.result.indexOf('本次结果字符上限：40'),
    '续取说明先于上限行（需求 5.7.10「先显示该次结果的找回方式」）');
});

hostTest('async_workflow（R34-h）：首直付预算只限正文——状态头整段保留，头部额度不得流入结果尾部', async () => {
  const { f, runs, agent, tool } = rig({ maxResultChars: 1 });
  agent.session.append = () => {};
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: { blob: 'x'.repeat(30) } });
  const result = await pending;
  const head = 'workflow "wf-demo" completed (1 agent).\nReturn value:\n';
  const body = JSON.stringify({ blob: 'x'.repeat(30) }, null, 2);
  assert.ok(result.result.startsWith(head), '状态头必须整段保留（需求 §2.2.3：状态说明另计、不占内容份额）');
  assert.ok(result.result.includes(`[output truncated: ${String(body.length - 1)} chars omitted]`),
    `省略量必须按正文计算（正文 ${String(body.length)} 字符、份额 1）`);
  const jobId = f.jobsFake.views()[0].id;
  const limitTail = 'Character limit for this result: 1\nAsync tool settings → What the agent receives → Result character limit';
  const continuation = `Job ${jobId}: the omitted middle of this output is kept, not lost. To continue reading it, call:\n  async_wait(wait_ms=0, targets=[{kind:"job", id:"${jobId}"}])`;
  assert.ok(result.result.includes(`}\n${continuation}\n${limitTail}`),
    '正文可见尾恰为份额 1 的最后一个字符；续取说明（WAIT-S01：直接附句柄与调用）先于上限行随裁剪事实附在正文尾（说明行不占份额）');
  const markerless = result.result.slice(head.length)
    .replace(/\[output truncated: \d+ chars omitted\]/, '')
    .replace(`\n${continuation}\n${limitTail}`, '\n');
  assert.ok(!/x/.test(markerless), '正文可见字符不得超过份额（markerless 段不得含任何 x）');
  // RA-WORKFLOW-BODY-BUDGET 的对象面锚：内部计量 bodyChars 不得
  // 泄漏进返回对象——宿主层 output.schema 对 completed 载体拒额外键，泄漏即整条
  // 结果被拒；直接断言对象形状，不依赖宿主层才红。
  assert.ok(!('bodyChars' in result), 'completed 返回对象不得携带内部计量键 bodyChars');
  assert.deepEqual(Object.keys(result).sort(), ['result', 'status', 'truncated'],
    '返回对象键集与 output.schema 的 completed 载体一致（status/result/truncated）');
});

// ---------------------------------------------------------------------------
// F8/F9（需求 §2.2.3/§2.1.2）：注册表收原始 JSON（后台读取整体只裁一次，
// 预算不被实施两次）；取消与预算到期分别说明。
// ---------------------------------------------------------------------------

hostTest('async_workflow（F8）：注册表收原始 JSON；已直付的最终结果不再重复交付', async () => {
  // 账本跨用例残留隔离：假注册表的作业 id 每用例从 1 重编，同 id 的上一用例条目
  // 会把「一次性 result 已消费」事实带进本用例——本用例专门钉这个读取通道，开头
  // 重置账本获得干净基线。动态 import：lib/delivery.js 静态依赖宿主链
  // （@deepseek-ai/dsh-llm），顶层引入会破离线形态（离线守卫判据 C）。
  const { resetDeliveryLedger } = await import('../lib/delivery.js');
  resetDeliveryLedger();
  const { f, runs, agent, tool } = rig({ maxResultChars: 5 });
  agent.session.append = () => {};
  const exec = { agent, signal: new AbortController().signal };
  const pending = tool.execute(BASE_ARGS, exec);
  // 26 字符串值 → JSON 序列化恰 28 字符；预算 5 → 省略量按原始内容计＝23。
  runs[0]._resolve({ stopReason: 'completed', agentsStarted: 1, value: 'x'.repeat(26) });
  const result = await pending;

  // 直接结算路径：完成头（状态提示另计）＋对原始 JSON 的单次裁剪。
  assert.match(result.result, /\[output truncated: 23 chars omitted\]/,
    '直接结算的省略量按原始 JSON 计算（28−5=23）');

  // 注册表：outcome 存**原始序列化值**——一次性通道的消费事实由裸读反推
  //（见用例末）。**已直付的首尾不再进任何后续载体**（需求 9.3.2「同一最终
  // 结果在正常交付中只出现一次」）：再次等待同一作业，终态正文（首尾）不重复
  // 展开；直付时被份额裁剪省略的**中段**按 9.3.2 裁剪恢复续段交付——那是
  // 模型从未见过的内容，不是重复。
  const views = f.jobsFake.views();
  const jobId = views[0].id;
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  // §2.6 输入代记账：直付按份额 5 已用尽本代额度；宿主在直付返回、模型收尾
  // 回合时重置代——再次等待领取发生在下一回合（同代串行合计封顶由
  // wait-delivery 的 RC-GEN 专证；本锚验一次性通道不重复消费，装置内手工
  // 重置代＝下回合近似）。
  ledger.subjects.get(agent.id).generation.spent = 0;
  // 装置显式 minWaitMs=1：本用例走入口终态分支立即返回，但装置不走夹紧歧义。
  const waiter = createWaitTool(f.ctx, resolveConfig({ toolName: 'async_wait', maxResultChars: 5, minWaitMs: 1 }));
  const again = await waiter.execute({ wait_ms: 30000, targets: [{ kind: 'job', id: jobId }] }, exec);
  assert.equal(again.status, 'completed', '终态事实照常返回（入口快照终态分支）');
  // 已直付的首尾不再重复（readSettled 按已交付事实短路，不从宿主再消费一次性
  // result），本次 output 只交**未领的中段续段**（模型从未见过的内容）。
  assert.ok((again.output ?? '').length > 0, '省略中段以续段交回（裁剪恢复，9.3.2）');
  assert.ok(!again.output.includes('"'),
    '续段只含被省略的中段（JSON 引号在首尾，已交付过——不重复出现）');
  const entryNote = (again.outputs ?? []).find((item) => item.job_id === jobId);
  assert.ok(entryNote !== undefined && entryNote.text === '',
    '触发目标批次条目只带状态行（正文由 output 携带，不双投）');

  // 一次性通道在已交付事实短路下**不再被消费**：中段已由直付方经 pendingTail
  // 进账本缓冲，本包不从宿主重复读取（读取会再把一次性 result 与已交付首尾
  // 拼出重复正文）。宿主副本留待外部读取者，本包不再触碰。
  const rawNext = f.jobsFake.service.read(jobId, agent.id);
  assert.equal(rawNext.result, '"xxxxxxxxxxxxxxxxxxxxxxxxxx"',
    '短路读取不消费一次性 result（「只出现一次」由交付事实与缓冲续段共同保证）');
});

hostTest('async_workflow（F9）：取消与预算到期分别说明——abort 的 note 不冒称超出预算', async () => {
  const { f, agent, tool } = rig();
  freezeTimers(f.ctx);
  const controller = new AbortController();
  const exec = { agent, signal: controller.signal };
  const pending = tool.execute(BASE_ARGS, exec);
  await new Promise((r) => { setTimeout(r, 5); });
  controller.abort(new Error('tool call aborted'));

  const result = await pending;
  assert.equal(result.status, 'running');
  assert.match(result.note, /cancelled during the first wait/, '内部结果按取消口径给原因（需求 §2.1.2）');
  assert.doesNotMatch(result.note, /outlived the /, '不得把取消冒称超出预算');
  assert.match(result.note, /was not terminated by the cancellation/, '取消没有终止命令的口径保留（行为陈述，不作运行断言）');
});
