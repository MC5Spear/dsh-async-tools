/**
 * 一次性交付在**真实注册表**上的回归（判据 1/2/3；需求 §2.2.3/9.3.1、设计 §2.4/§2.6）。
 *
 * 用真 Cordis ＋ 真 rc.2 `LocalJobRegistry`——注册表的一次性 `resultDelivered`、
 * 消费式游标、settled 截流都不是替身模拟的。受控点只有一个：workflow 引擎何时
 * 结算。断言的是正向行为：最终 JSON 必须出现在模型可见输出里，恰一次。
 *
 * L 系列（文件尾）是 REL-LIFECYCLE-01 的行级清扫回归：L1（查询行卸载不清他行
 * 账目）与 L8（挂监听失败行不因他行卸载被整体释放）是受控反例——修前行卸载
 * effect 调 `disposeAll`，两例必红；L9 在装载中途抛错的各时点断言行登记收支。
 *
 * 宿主包不可解析（离线环境/CI）时整文件跳过——跳过不是通过。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';
import { resolveConfig } from '../lib/config.js';
import { LATE_ANSWER_EVENT } from '../lib/interrupts.js';
import { t } from '../lib/text.js';
import { AgentTarget, resetAgentBaselines, describeEntry } from '../lib/wait-agent-target.js';
import { assertOutputShape, checkedTool, inboxPayload, validateJsonSchemaValue } from './_helpers.mjs';

// delivery.js 静态依赖 @deepseek-ai/dsh-llm（宿主链）——离线守卫禁止测试文件
// 静态闭包触达宿主链，与 workflow/wait 同走 loadOfflineSafe 动态装载。
const deliveryModule = await loadOfflineSafe('../lib/delivery.js');
const { ledger, resetDeliveryLedger, projectBatchEntry, terminalFacts } = deliveryModule ?? {};
// PJ 系列（PUBLIC-JOB-01 分册）直接消费 JobTarget 的入账/读取面——同样走
// 动态守卫装载（wait-job-target 静态依赖 delivery 的宿主链）。
const waitJobTargetModule = await loadOfflineSafe('../lib/wait-job-target.js');
const { JobTarget } = waitJobTargetModule ?? {};

// 宿主链动态守卫：lib/workflow.js、lib/wait.js（→ dsh-tools）与真注册表依赖
// （@deepseek-ai/cordis、@deepseek-ai/dsh-jobs-local——后者是宿主树内层包，不在本包
// peer 声明里）在离线形态都缺席，全部用例自跳过并打印理由（ci.yml offline 作业的
// 契约）。探测统一走 loadOfflineSafe：只认「@deepseek-ai/ 不可解析」这一种解析
// 事实，语法错或模块内部抛错原样红，不得被吞成跳过（防假跳过）。
const workflowModule = await loadOfflineSafe('../lib/workflow.js');
const waitModule = await loadOfflineSafe('../lib/wait.js');
const indexModule = await loadOfflineSafe('../lib/index.js');
// T7 真实通道用：lib/jobs.js → dsh-tools（defineTool）。同样走动态守卫装载。
const jobsModule = await loadOfflineSafe('../lib/jobs.js');
const { createWorkflowTool } = workflowModule ?? {};
const { createWaitTool, WAIT_SPIN_LIMIT, budgetTierKey } = waitModule ?? {};
const { apply: applyRow } = indexModule ?? {};
const { createRunTool: buildRunTool } = jobsModule ?? {};
const cordisModule = await loadOfflineSafe('@deepseek-ai/cordis');
const jobsLocalModule = await loadOfflineSafe('@deepseek-ai/dsh-jobs-local');
const { Context } = cordisModule ?? {};
const { LocalJobRegistry } = jobsLocalModule ?? {};
const hostTest = await hostTestFor(
  '../lib/workflow.js', '../lib/wait.js', '../lib/index.js', '../lib/jobs.js',
  '@deepseek-ai/cordis', '@deepseek-ai/dsh-jobs-local'
);

/**
 * 组装被测环境：真 Context + 真 LocalJobRegistry + 受控引擎替身。
 * `finisher()` 让引擎以 completed 结算（value 带 `AT_FINAL_PAYLOAD` 标记）。
 */
async function buildRig(label, childRows = [], options = {}) {
  // 每装置整体复位账本（与下方 t7Rig 同一先例）：账本是模块级单例，而装置每次
  // 新建注册表实例——支持集内（0.2.1 线）注册表发随机后缀作业 id，天然不相撞；
  // 但把套件指向集合外宿主树（如 0.2.0-rc.2，其注册表发**每实例顺序号**）时，
  // 先装置的账本条目会让后装置同号作业在 `noteJobStarted` 去重下静默串账、在
  // JobTarget 防串账守卫上误报 foreign job。装置级复位＝按「每进程一注册表」的
  // 生产形态隔离每个装置，杜绝跨装置账本耦合（对合法锚是隔离加固，对误用锚是
  // 防污染）。
  resetDeliveryLedger();
  const base = new Context();
  const followups = [];
  const injections = [];
  // 假收件箱领取账（fireClaimed 的排空去重）：完成消息对象只领一次——宿主
  // E1/E2 形态下逐消息 claimed 各发一次；followups／injections 仍是断言面，
  // 排空只经此集合记已领，不清空数组。
  const claimedMessages = new Set();
  const parent = {
    id: `at-r57-${label}-${Math.random().toString(36).slice(2, 8)}`,
    ctx: base,
    // session.header.cwd 不携带机器路径：本 rig 只用 workflow/wait 工具，无人消费 cwd
    //（盘符字面量在交付范围代码里受判据 12 管辖）。
    session: { append() {} },
    inbox: { nextStep: [], nextTurn: [] },
    // 完成消息通道记录（R58-c/d 的断言面：deliverIfNoWait 的 followup/inject 落点）。
    followup(message) { followups.push(message); },
    inject(message) { injections.push(message); }
  };
  base.provide('agents', {
    // parent 是本主体；其余 id 默认给 running 形状（子代理目标用例的注册表观察
    // 默认值——需要 absent/idle/unknown 形态的用例经 options.agentsGet 覆盖）。
    get: (id) => (id === parent.id
      ? parent
      : (options.agentsGet === undefined ? { id, status: 'running' } : options.agentsGet(id)))
  });
  // 子代理目录替身（形状行为用例）：childRows 由调用方给（catalog 行／判别联合行／
  // 诊断行三种形态都从这里进）；options.listChildren 可整替（挂起/抛错/竞速用例）。
  base.provide('subagents', {
    listChildren: options.listChildren === undefined ? async () => childRows : options.listChildren,
    interrupt() {}
  });
  await base.plugin(LocalJobRegistry, {
    maxConcurrentJobsPerOwner: 10, retainBytes: 1048576, settledRetainBytes: 1048576, pumpPollMs: 10
  });
  const ctx = await new Promise((resolve) => {
    base.inject(['jobs', 'subagents'], async (c) => resolve(c));
  });
  const detach = ctx.jobs.attachController(`at-r57-${label}`);
  // 多 run 支持（R58-a「等 B 时 A 结算」）：runs 按创建序登记，finisher 不带参
  // = 结算**最新** run（旧用例的单 run 形态不变），带索引 = 结算指定 run。
  const runs = [];
  const engine = {
    start(spec) {
      let finishOne;
      const run = {
        id: `at-r57-run-${label}-${runs.length + 1}`,
        meta: spec.meta,
        result: new Promise((resolve) => { finishOne = resolve; }),
        // 取消必须让 result 结算：disposeAll 对 running 作业走 cancel → 等待
        // result——空壳 cancel 会让「作业仍 running 就 dispose」的用例（如先到
        // 插话判据）在 disposeAll 上挂死。
        cancel() { finishOne({ stopReason: 'cancelled', agentsStarted: 0, value: undefined }); },
        dispose: async () => {}
      };
      run._finish = finishOne;
      runs.push(run);
      return run;
    }
  };
  const adapter = {
    // options.jobsList／options.jobsRead＝受控外来行与受控读取（账本不在册、
    // jobs.list／jobs.read 可见的宿主注册表形——W-OBSERVE-H 的「外来作业静默
    // 结算」与 T5 的终态事实行）；其余服务与 dispose 仍走真注册表。
    jobs: (options.jobsList === undefined && options.jobsRead === undefined)
      ? ctx.jobs
      : {
          ...ctx.jobs,
          ...(options.jobsList === undefined ? {} : { list: options.jobsList }),
          ...(options.jobsRead === undefined ? {} : { read: options.jobsRead })
        },
    subagents: ctx.subagents,
    agents: ctx.agents,
    on: (...args) => ctx.on(...args),
    // `get(name)` 按服务名分派：workflowEngine → 受控引擎替身；agents → 真服务
    //（完成消息的 #agentFor 经注册表条目的 ctx 读 agents——错给引擎会让投递
    // 走「agent registry miss」回滚，R58-c 的完成消息断言面就空了）。
    get: (name) => (name === 'workflowEngine' ? engine : (name === 'agents' ? ctx.agents : undefined)),
    logger: { info() {}, warn() {} },
    timer: {
      timeout: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
      interval: (fn, ms) => { const t = setInterval(fn, ms); return () => clearInterval(t); }
    }
  };
  const config = resolveConfig({
    toolName: 'async_workflow', minYieldMs: 1, defaultYieldMs: 20, maxYieldMs: 1000,
    // 装置显式下限（合法显式设置原样保留）：用例用真定时器的小额 wait_ms
    //（60–500 ms）测预算到期，不吃出厂下限 20000 的夹紧。
    minWaitMs: 1,
    ...(options.maxResultChars === undefined ? {} : { maxResultChars: options.maxResultChars }),
    ...(options.agentLang === undefined ? {} : { agentLang: options.agentLang }),
    ...(options.workflowProgressLog === undefined ? {} : { workflowProgressLog: options.workflowProgressLog }),
    ...(options.fullCommandEcho === undefined ? {} : { fullCommandEcho: options.fullCommandEcho }),
    ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs })
  });
  const workflow = checkedTool(createWorkflowTool(adapter, config));
  const waiter = checkedTool(createWaitTool(adapter, config));
  // 宿主事件接线（§2.6 窗口闭合证据，产品等价）：装载行 apply 挂
  // registerRow＋attachClaimedListener（lib/index.js）；装置对 adapter 挂同一
  // 入口，测试经 rig.fireClaimed／rig.firePreStep 触发领取/步边界事件（无人
  // 触发即惰性，不改既有用例行为）。
  ledger.registerRow(adapter);
  ledger.attachClaimedListener(adapter);
  const exec = () => ({ agent: parent, signal: new AbortController().signal });
  return {
    ctx,
    parent,
    workflow,
    waiter,
    exec,
    followups,
    injections,
    /** 触发窗口闭合证据①（agent/inbox/claimed）：排空假收件箱——逐消息发领取
     * 事件（载荷含 message.id，宿主 E1/E2 逐消息形态：尾部登记与恢复份额按
     * 消息身份出册/确认）；无消息时发一次无身份事件（rc.2–rc.4 旧形态兼容：
     * 只关批、零份额确认）。 */
    fireClaimed: () => {
      const pending = [...followups, ...injections].filter((message) => !claimedMessages.has(message));
      if (pending.length === 0) {
        ctx.emit('agent/inbox/claimed', { agent: { id: parent.id } });
        return;
      }
      for (const message of pending) {
        claimedMessages.add(message);
        ctx.emit('agent/inbox/claimed', { agent: { id: parent.id }, message: { id: message.id } });
      }
    },
    /** 触发窗口闭合证据③（agent/pre-step 步边界瀑布——下一模型步组装前）。 */
    firePreStep: () => { ctx.emit('agent/pre-step', { agent: { id: parent.id }, turn: 1, step: 2 }); },
    finisher: (runIndex, value) => runs[runIndex === undefined ? runs.length - 1 : runIndex]
      ._finish({
        stopReason: 'completed', agentsStarted: 0,
        value: value === undefined ? { proof: 'AT_FINAL_PAYLOAD' } : value
      }),
    dispose: async () => { await ctx.jobs.disposeAll(); detach(); }
  };
}

const WF_ARGS = {
  script: 'return {proof:"AT_FINAL_PAYLOAD"}',
  meta: { name: 'at-r57-recovery', description: 'R57 final-result delivery regression' },
  yield_ms: 20
};

const waitArgs = (jobId) => ({ wait_ms: 500, targets: [{ kind: 'job', id: jobId }] });

hostTest('R57 真实注册表①：workflow 先让出，wait 覆盖结算 → 最终 JSON 在返回中出现恰一次', async () => {
  const rig = await buildRig('yield');
  try {
    const first = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(first.status, 'running', '前置：20 ms 让出窗口内引擎悬置 → 句柄');
    assert.equal(rig.ctx.jobs.list(rig.parent.id)[0].status, 'running');

    const pending = rig.waiter.execute(waitArgs(first.job_id), rig.exec());
    rig.finisher();
    const recovered = await pending;

    assert.equal(recovered.status, 'completed');
    assert.ok(recovered.output.includes('AT_FINAL_PAYLOAD'),
      '最终 JSON 必须出现在模型可见输出里（一次消费通道被本次返回兑现）');
    assert.equal(recovered.output.split('AT_FINAL_PAYLOAD').length, 2,
      '恰一次：同一返回内不得重复拼接最终结果');
    assert.ok(Array.isArray(recovered.delivered) && recovered.delivered.length === 1,
      '交付批次携带本作业条目');
    assert.equal(recovered.delivered[0].job_id, first.job_id);

    // 恰一次：一次性通道已被上面的交付消费，后续读取不得重复。
    const rawNext = rig.ctx.jobs.read(first.job_id, rig.parent.id);
    assert.equal(rawNext.result, undefined, '注册表裸读不再有 result（一次性通道已消费）');
    const again = await rig.waiter.execute(waitArgs(first.job_id), rig.exec());
    assert.equal(again.status, 'completed');
    assert.equal(again.output, '', '交付后的再次读取不重复最终结果（游标已到尾、result 已交；缓冲已清）');
  } finally {
    await rig.dispose();
  }
});

hostTest('R57 真实注册表②：结算后无活等待窗口——正文经完成消息恰一次，wait 只回终态（不重复交付）', async () => {
  const rig = await buildRig('entry');
  try {
    const first = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(first.status, 'running');
    rig.finisher();
    // 短轮询等结算（有界 2 s，5 ms 步进）：固定睡眠在负载高的环境可能抖红。
    const deadline = Date.now() + 2000;
    let settledView;
    while (Date.now() < deadline) {
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      settledView = rig.ctx.jobs.list(rig.parent.id).find((j) => j.id === first.job_id);
      if (settledView?.status === 'completed') break;
    }
    assert.equal(settledView?.status, 'completed', '前置：作业在等待开始前已结算');
    // 无活等待窗口内保活链结算读取 → 完成消息投递（需求 9.3.2「没有活等待时也
    // 适用」）。正文此刻已由完成消息承载（恰一次）。
    const sends = [...rig.followups, ...rig.injections];
    assert.ok(sends.length >= 1 && sends.some((m) => m.content.some((p) => (p.text ?? '').includes('AT_FINAL_PAYLOAD'))),
      '完成消息携带最终 JSON（无活等待路径的直接交付）');

    // 再次 wait（入口已终态分支）：终态事实照常，正文不重复（同一最终结果在正常
    // 交付中只出现一次——claimedBy='message' 与 deliveredFact 双重阻断）。
    const recovered = await rig.waiter.execute(waitArgs(first.job_id), rig.exec());
    assert.equal(recovered.status, 'completed', '入口已终态分支返回终态事实');
    assert.ok(!recovered.output.includes('AT_FINAL_PAYLOAD'),
      'wait 不重复正文（旧形态「入口终态分支再交一次性 result」会造成同一正文两次进入模型上下文）');
  } finally {
    await rig.dispose();
  }
});

hostTest('R57 真实注册表③：无 result 的普通命令作业——增量文本行为不变', async () => {
  const rig = await buildRig('plain');
  try {
    const jobId = rig.ctx.jobs.start({
      kind: 'at-r57-cmd',
      label: 'plain command',
      owner: rig.parent.id,
      run(job) {
        job.append('hello from cmd\n');
        return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'exit code: 0' }) };
      }
    });
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(rig.ctx.jobs.list(rig.parent.id).find((j) => j.id === jobId).status, 'completed');

    const first = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(first.status, 'completed');
    assert.equal(first.output, 'hello from cmd\n', '无 result 的作业：输出＝chunks 增量，不多不少');
    assert.equal(first.truncated, false);

    const second = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(second.output, '', '消费式游标：第二次读取无新增量');
  } finally {
    await rig.dispose();
  }
});

// ── R57 真实注册表④（ACCEPT-BATCH-01，设计 §2.6 创建认领）──────────────────
// 并发双创建：两个 execute 同时在途（引擎悬置）⇒ 两个在途创建认领。首创建直付
// 后窗口不关（次认领在场），次创建直付吃**同批余量**（预算按开着的批次扣减，
// 不是旧形态的「首创建返回即关批、次创建拿新批全额」）；末个认领注销才复查＋
// 关批，续段在下一载体恢复全额预算交回。
hostTest('R57 真实注册表④：并发双创建同窗——首创建直付后窗口不关，次创建吃同批余量；末个认领注销才关批', async () => {
  const { omittedMiddle } = await import('../lib/output.js');
  const rig = await buildRig('cre2', [], { maxResultChars: 60 });
  try {
    // 两个并发创建：引擎悬置、两个 execute 都未返回（在途创建认领双在场）。
    const p1 = rig.workflow.execute(WF_ARGS, rig.exec());
    const p2 = rig.workflow.execute(WF_ARGS, rig.exec());
    // 注册表按启动序给行：[jobA, jobB]（完成载体不再带 job_id，从清单行锚定）。
    const rows = rig.ctx.jobs.list(rig.parent.id).map((row) => row.id);
    assert.equal(rows.length, 2, '两个并发创建各起一行（前置）');
    const [jobA, jobB] = rows;
    const jsonA = JSON.stringify('A'.repeat(50)); // 52 字符 ≤ 批预算 60
    const jsonB = JSON.stringify('B'.repeat(50)); // 52 字符，仅余 8 可付
    rig.finisher(0, 'A'.repeat(50));
    const r1 = await p1;
    assert.equal(r1.status, 'completed', '首创建直付结算（前置）');
    assert.notEqual(r1.truncated, true, '首创建拿本批全额：52 ≤ 60 不截断（前置）');
    assert.ok(r1.result.includes('A'.repeat(50)), '首创建正文完整直付（前置）');
    // 修前形态：首创建返回后 activeWaits 空 ⇒ closeBatchIfIdle 即关批；修后
    // 在途创建认领压住关批——批次仍开，次创建的直付落进同一批。
    const subject = ledger.subjects.get(rig.parent.id);
    assert.notEqual(subject.batch, null, '次创建在途 ⇒ 窗口不关（批次仍开）——本断言钉住关批判定扩容');
    rig.finisher(1, 'B'.repeat(50));
    const r2 = await p2;
    assert.equal(r2.status, 'completed', '次创建直付结算（前置）');
    assert.match(r2.result, new RegExp(`\\[output truncated: ${String(jsonB.length - 8)} chars omitted\\]`),
      `次创建吃同批余量 8（省略 ${String(jsonB.length - 8)}）——旧形态拿新批全额 60 不截断，本断言必红`);
    // 窗口闭合证据（§2.6）：末个认领注销只清必要条件（在册），关批还须闭合
    // 证据——生产由宿主在下一模型步组装前发 agent/pre-step（rc.5），装置经
    // ctx.emit 同点触发（无证据不关批＝新判据；此处模拟步边界到达）。
    rig.firePreStep();
    assert.equal(subject.batch, null, '末个认领注销 ＋ 步边界证据 ⇒ 复查后关批');
    // 续段恢复：关批后的下一载体（wait）以新批全额预算交回次创建被省略的中段。
    const again = await rig.waiter.execute(waitArgs(jobB), rig.exec());
    assert.equal(again.status, 'completed');
    const expectedMiddle = omittedMiddle(jsonB, 8);
    assert.ok(expectedMiddle.length > 0, '前置：确实有省略中段');
    assert.equal(again.output, expectedMiddle, '续段＝省略中段原文（新批全额，不再截断）');
    // 首创建已全额直付：无续段可领。
    const again1 = await rig.waiter.execute(waitArgs(jobA), rig.exec());
    assert.equal(again1.output, '', '全额直付后无新增内容（不重复交付）');
  } finally {
    await rig.dispose();
  }
});

// ── ECHO-E 系列（ECHO-WORKFLOW-01，设计 §8；真实工具行）──────────────────────
//
// 三载体判据的真实接线核对：等待返回载体（wait 的 outputs 投影与 render——
// 修复前该载体在装配层扣预算、置一次性状态后于投影层丢弃原文字段，本系列
// E2/E4/E13/E5 必红）、完成消息载体（22ad447 已修）与同窗合计。装置＝buildRig
// 真注册表＋真 async_workflow／async_wait 工具（脚本原文经 args.script 真实
// 入账）；关闭态（E13）用默认配置（fullCommandEcho 缺省 false）。
const ECHO_WF_ARGS = (tag, marker) => ({
  script: `return {proof:"${tag}"} // ${marker}`,
  meta: { name: `echo-${tag}`, description: 'ECHO-WORKFLOW-01 echo carrier test' },
  yield_ms: 20
});
const waitZeroArgs = (jobId) => ({ wait_ms: 0, targets: [{ kind: 'job', id: jobId }] });
/** 消息／返回里的 marker 出现次数（同窗合计恰一次判据的计数器）。 */
const countMarker = (text, marker) => (text.match(new RegExp(marker, 'g')) ?? []).length;
/** 模型可见文本（工具 render；checkedTool 只包 execute——render 在 output 下）。 */
const visibleText = (tool, value) => tool.output.render(undefined, value).map((part) => part.text).join('\n');

hostTest('ECHO-E2：等待返回载体——结算落在等待窗口内 → outputs 条目附脚本原文（echo/echo_kind），render 含标签行；完成消息让位不重复', async () => {
  const rig = await buildRig('e2', [], { fullCommandEcho: true });
  try {
    const first = await rig.workflow.execute(ECHO_WF_ARGS('E2', 'E2-SCRIPT-MARKER'), rig.exec());
    assert.equal(first.status, 'running', '前置：让出 → 句柄');
    const pending = rig.waiter.execute(waitArgs(first.job_id), rig.exec());
    rig.finisher();
    const recovered = await pending;
    assert.equal(recovered.status, 'completed');
    const entry = (recovered.outputs ?? []).find((item) => item.job_id === first.job_id);
    assert.ok(entry !== undefined, '触发目标条目在 outputs（状态行随批可见，正文走 output）');
    assert.equal(entry.echo, ECHO_WF_ARGS('E2', 'E2-SCRIPT-MARKER').script,
      'outputs 条目 echo＝脚本全文（等待载体投递——修复前该字段被出口投影丢弃，本断言必红）');
    assert.equal(entry.echo_kind, 'script', 'echo_kind 供 render 取标签行');
    assert.equal('echo_truncated' in entry, false, '未截断不携带 echo_truncated');
    const visible = visibleText(rig.waiter, recovered);
    assert.ok(visible.includes('Script:'), '模型可见文本含脚本标签行（render 拼 echo 块——修复前缺）');
    assert.ok(visible.includes('E2-SCRIPT-MARKER'), '模型可见文本含脚本原文');
    // 让位去重：等待返回已交付，完成消息不再携带该原文（claimedBy 仲裁＋交付事实）。
    const sends = [...rig.followups, ...rig.injections].map((m) => m.content.map((p) => p.text).join('')).join('');
    assert.equal(countMarker(sends, 'E2-SCRIPT-MARKER'), 0, '完成消息让位：原文不经第二载体重复');
  } finally {
    await rig.dispose();
  }
});

hostTest('ECHO-E3：完成消息载体——结算落在无活等待窗口 → 消息含「Script:」标签与脚本全文恰一次', async () => {
  const rig = await buildRig('e3', [], { fullCommandEcho: true });
  try {
    const first = await rig.workflow.execute(ECHO_WF_ARGS('E3', 'E3-SCRIPT-MARKER'), rig.exec());
    assert.equal(first.status, 'running');
    rig.finisher();
    const deadline = Date.now() + 2000;
    let sends = '';
    while (Date.now() < deadline) {
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      sends = [...rig.followups, ...rig.injections].map((m) => m.content.map((p) => p.text).join('')).join('');
      if (sends.includes('E3-SCRIPT-MARKER')) break;
    }
    assert.ok(sends.includes('Script:'), '完成消息含脚本标签行');
    assert.equal(countMarker(sends, 'E3-SCRIPT-MARKER'), 1, '脚本原文恰一次（完成消息载体）');
  } finally {
    await rig.dispose();
  }
});

hostTest('ECHO-E4：零等待运行中增量条目——首个携带内容的条目附脚本原文（含 running 形态）', async () => {
  const rig = await buildRig('e4', [], { fullCommandEcho: true });
  try {
    const first = await rig.workflow.execute(ECHO_WF_ARGS('E4', 'E4-SCRIPT-MARKER'), rig.exec());
    assert.equal(first.status, 'running', '前置：引擎悬置（未结算）');
    // 引擎替身无输出来源：按 R58-n 先例手填运行中增量（账面形态与真增量同构）。
    const inc = ledger.jobs.get(first.job_id);
    inc.terminal = null;
    inc.buffer = 'E4-INC-BODY';
    const zero = await rig.waiter.execute(waitZeroArgs(first.job_id), rig.exec());
    assert.equal(zero.status, 'running', '零等待读运行中目标 → 运行中增量条目');
    const entry = (zero.outputs ?? []).find((item) => item.job_id === first.job_id);
    assert.ok(entry !== undefined, '运行中条目在 outputs');
    assert.equal(entry.echo, ECHO_WF_ARGS('E4', 'E4-SCRIPT-MARKER').script,
      '运行中条目同样附脚本原文（修复前等待载体丢弃 echo，本断言必红）');
    assert.equal(entry.echo_kind, 'script');
    assert.ok(visibleText(rig.waiter, zero).includes('Script:'), '模型可见文本含标签行（render 拼 echo 块——修复前缺）');
  } finally {
    await rig.dispose();
  }
});

hostTest('ECHO-E5：同窗多载体合计恰一次——wait 返回（作业 A）＋完成消息（作业 B）各附各的原文、互不重复', async () => {
  const rig = await buildRig('e5', [], { fullCommandEcho: true });
  try {
    const a = await rig.workflow.execute(ECHO_WF_ARGS('E5A', 'E5-SCRIPT-A'), rig.exec());
    const b = await rig.workflow.execute(ECHO_WF_ARGS('E5B', 'E5-SCRIPT-B'), rig.exec());
    assert.equal(a.status, 'running');
    assert.equal(b.status, 'running');
    const pending = rig.waiter.execute(waitArgs(a.job_id), rig.exec());
    rig.finisher(0);
    const recovered = await pending;
    assert.equal(recovered.status, 'completed');
    rig.finisher(1);
    const deadline = Date.now() + 2000;
    let sends = '';
    while (Date.now() < deadline) {
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      sends = [...rig.followups, ...rig.injections].map((m) => m.content.map((p) => p.text).join('')).join('');
      if (sends.includes('E5-SCRIPT-B')) break;
    }
    const window_ = `${visibleText(rig.waiter, recovered)}\n${sends}`;
    assert.equal(countMarker(window_, 'E5-SCRIPT-A'), 1,
      'A 的原文全窗恰一次（等待载体装配后，完成消息让位——合计断言；R2 变异「同窗双附」下必红）');
    assert.equal(countMarker(window_, 'E5-SCRIPT-B'), 1, 'B 的原文全窗恰一次（完成消息载体）');
  } finally {
    await rig.dispose();
  }
});

hostTest('ECHO-E13：默认关闭（fullCommandEcho 缺省 false）——等待载体 outputs 条目无 echo 键、可见文本无标签行与原文（R5 变异必红）', async () => {
  const rig = await buildRig('e13');
  try {
    const first = await rig.workflow.execute(ECHO_WF_ARGS('E13', 'E13-SCRIPT-MARKER'), rig.exec());
    assert.equal(first.status, 'running');
    const pending = rig.waiter.execute(waitArgs(first.job_id), rig.exec());
    rig.finisher();
    const recovered = await pending;
    assert.equal(recovered.status, 'completed');
    const entry = (recovered.outputs ?? []).find((item) => item.job_id === first.job_id);
    assert.ok(entry !== undefined, '前置：条目在场（关闭态照常交付状态行与正文）');
    assert.equal('echo' in entry, false, '关闭态条目不附原文（修复前等待载体本就丢 echo——本例修复后须保持无键）');
    assert.equal('echo_kind' in entry, false);
    const visible = visibleText(rig.waiter, recovered);
    assert.ok(!visible.includes('Script:'), '可见文本无脚本标签行');
    assert.ok(!visible.includes('E13-SCRIPT-MARKER'), '可见文本无脚本原文（R5：若关闭仍装配原文，本断言必红）');
    const sends = [...rig.followups, ...rig.injections].map((m) => m.content.map((p) => p.text).join('')).join('');
    assert.ok(!sends.includes('E13-SCRIPT-MARKER'), '完成消息同样不附（关闭态两载体一致）');
  } finally {
    await rig.dispose();
  }
});

hostTest('ECHO-E22：让出返回载体（async_workflow）——同主体他作业就绪条目随批携带：echo＝script 全文、echo_kind、标签行；让出者自身不入批', async () => {
  const rig = await buildRig('e22', [], { fullCommandEcho: true });
  try {
    const a = await rig.workflow.execute(ECHO_WF_ARGS('E22A', 'E22-SCRIPT-A'), rig.exec());
    assert.equal(a.status, 'running', '前置：A 让出（在册运行）');
    // A 账面定论就绪（R58-n 形态：批候选读账面，不走结算链——B 的让出出口
    // collectBatch 收就绪条目，§2.6 同一领取窗口）。
    const ready = ledger.jobs.get(a.job_id);
    ready.terminal = { status: 'completed' };
    ready.buffer = 'E22-BODY-A';
    ready.readyAt = ledger.now();
    const b = await rig.workflow.execute(ECHO_WF_ARGS('E22B', 'E22-SCRIPT-B'), rig.exec());
    assert.equal(b.status, 'running', '前置：B 让出');
    const entryA = (b.outputs ?? []).find((item) => item.job_id === a.job_id);
    assert.ok(entryA !== undefined, 'A 的就绪条目随 B 的让出返回携带（让出载体）');
    assert.equal(entryA.echo, ECHO_WF_ARGS('E22A', 'E22-SCRIPT-A').script,
      'echo＝A 的脚本全文（projectBatchEntry 让出投影——投影丢 echo 键则本断言红）');
    assert.equal(entryA.echo_kind, 'script', 'echo_kind 供 render 取标签行');
    assert.equal('echo_truncated' in entryA, false, '预算充足未截断不携带');
    assert.equal(entryA.text, 'E22-BODY-A', 'A 的正文随条目');
    assert.ok(!((b.outputs ?? []).some((item) => item.job_id === b.job_id)),
      '让出者 B 自身（running）不入批');
    const visible = rig.workflow.output.render(undefined, b).map((p) => p.text).join('\n');
    assert.ok(visible.includes('Script:'), '模型可见文本含脚本标签行（让出 render 拼 echo 块）');
    assert.ok(visible.includes('E22-SCRIPT-A'), '脚本原文进可见文本');
    const entry = ledger.jobs.get(a.job_id);
    assert.equal(entry.echoAttached, true, '一次性状态置位（同窗后续载体不再附上）');
    assert.equal(entry.deliveredFact?.via, 'wait', '让出载体认领（完成消息让位不重复）');
  } finally {
    await rig.dispose();
  }
});

// ── 入口检查（R55 判据族在统一等待上的工具级回归；inbox 由 rig.parent 直接控制）──────
//
// 旧 wait-job/wait-agent 两份测试退役时，入口检查的工具级用例（先到消息的分流与
// 优先级）没有随迁——统一等待 lib/wait.js 的对应分支长期无测试。以下四例把它
// 钉回：判据 1（user 插话立即交回）、判据 5（作业终态优先于插话）、判据 2 负面
//（转达滞留按 message 出口，不冒充打断）、判据 3 负面（next-turn 排队不命中）。
// 消息形状复用 inboxPayload（test/_helpers.mjs）；「先到」的造法都是**等待开始前**
// 就把消息推进列表（与事件侧的等待中到达互补，那边由 interrupt.test 与 jobs.test 覆盖）。

hostTest('R55（判据 1·统一等待）：wait 开始时 next-step 已有 user 插话 → 立即 interrupted', async () => {
  const rig = await buildRig('pre1');
  try {
    const first = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(first.status, 'running', '前置：作业在跑（等待期未结算）');
    inboxPayload({ agent: rig.parent, sourceKind: 'user', text: '先到的插话', target: 'next-step' });

    const started = Date.now();
    const outcome = await rig.waiter.execute(waitArgs(first.job_id), rig.exec());
    assert.equal(outcome.status, 'interrupted', '先到 user 插话必须立即按 interrupted 交回（不进等待竞速）');
    assert.ok(Date.now() - started < 400, `立即交回（远小于 wait_ms=500；实耗 ${String(Date.now() - started)} ms）`);
    assert.match(outcome.note, /Wait not started: a user message had already arrived/, 'note 按先到插话口径说明（未开始等待）');
    assert.equal(rig.ctx.jobs.list(rig.parent.id).find((j) => j.id === first.job_id).status, 'running',
      '打断只结束等待：作业不受影响');
  } finally {
    await rig.dispose();
  }
});

hostTest('R55（判据 5·作业侧）：作业已终态 + 先到 user 插话并存 → 完成结果（结束优先于打断）', async () => {
  const rig = await buildRig('pre5');
  try {
    const first = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(first.status, 'running');
    rig.finisher();
    const deadline = Date.now() + 2000;
    let settledView;
    while (Date.now() < deadline) {
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      settledView = rig.ctx.jobs.list(rig.parent.id).find((j) => j.id === first.job_id);
      if (settledView?.status === 'completed') break;
    }
    assert.equal(settledView?.status, 'completed', '前置：等待开始前作业已结算');
    inboxPayload({ agent: rig.parent, sourceKind: 'user', text: '同时滞留的插话', target: 'next-step' });

    const outcome = await rig.waiter.execute(waitArgs(first.job_id), rig.exec());
    assert.equal(outcome.status, 'completed', '终态检查在插话分流之前：完成优先（入口侧优先级）');
    // 正文经完成消息恰一次（结算后无活等待窗口，保活链先投）；wait 只回终态，
    // 不重复（同一最终结果只出现一次——9.3.2）。
    const sends = [...rig.followups, ...rig.injections];
    assert.ok(sends.some((m) => m.content.some((p) => (p.text ?? '').includes('AT_FINAL_PAYLOAD'))),
      '完成消息携带正文');
    assert.ok(!outcome.output.includes('AT_FINAL_PAYLOAD'), 'wait 不重复正文');
  } finally {
    await rig.dispose();
  }
});

hostTest('R55（判据 2·负面）：next-step 滞留的是转达消息 → message 出口，不冒充打断', async () => {
  const rig = await buildRig('pre2');
  try {
    inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'a relay arrived early', target: 'next-step'
    });
    // 无目标的等待（纯等待形态）：notice/relay 滞留按 message 出口交回。
    const outcome = await rig.waiter.execute({ wait_ms: 500 }, rig.exec());
    assert.equal(outcome.status, 'message', '转达滞留不打断——message 出口带 summary');
    assert.match(outcome.note, /a relay arrived early/, 'summary 透传到 note');
  } finally {
    await rig.dispose();
  }
});

hostTest('R55（判据 3·负面）：next-turn 的排队 user 消息不命中（排队不唤醒，R12 不回归）', async () => {
  const rig = await buildRig('pre3');
  try {
    // 无目标挂起资格（9.3.1 工作前提）：放一个运行中后台作业——没有可等待
    // 工作时入口按 no-work 立即交回，测不到「预算到期不被排队消息打断」。
    const running = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(running.status, 'running', '前置：同主体运行中作业提供挂起资格');
    inboxPayload({ agent: rig.parent, sourceKind: 'user', text: '排队中的消息', target: 'next-turn' });
    const outcome = await rig.waiter.execute({ wait_ms: 60 }, rig.exec());
    assert.notEqual(outcome.status, 'interrupted', '排队消息不打断（只有插话落点 next-step 参与）');
    assert.equal(outcome.status, 'budget', '无目标无信号的等待按预算到期交回');
  } finally {
    await rig.dispose();
  }
});

// R58-j：零等待与正等待同款入口判定——无目标时先到的 notice/relay
// 按 message 出口交回，不得把消息信息吞进 zeroWaitNoTargets。
hostTest('R58-j：零等待交回已到达的可处理消息——message 出口（入口判定同一）', async () => {
  const rig = await buildRig('r58j');
  try {
    inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'a relay arrived before zero-wait', target: 'next-step'
    });
    const outcome = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.equal(outcome.status, 'message', '零等待也交回先到消息（需求 2.1.2 入口同一判定）');
    assert.match(outcome.note, /a relay arrived before zero-wait/, 'summary 透传到 note');
  } finally {
    await rig.dispose();
  }
});

// R58-k：零等待同样扫先到迟到作答（与正等待入口同一判定）——
// source.kind=async-tools-late-answer 且 form=notice 的滞留消息按 message
// 出口交回，不得吞进 zeroWaitNoTargets。
hostTest('R58-k：零等待交回先到的迟到作答——message 出口（迟到作答入口同一）', async () => {
  const rig = await buildRig('r58k');
  try {
    inboxPayload({
      agent: rig.parent,
      sourceKind: 'async-tools-late-answer',
      form: 'notice',
      summary: 'Late answer for color: red',
      target: 'next-step'
    });
    const outcome = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.equal(outcome.status, 'message', '零等待交回先到迟到作答（不吞进零等待泛化文案）');
    assert.match(outcome.note, /Late answer for color: red/, '作答摘要透传到 note');
  } finally {
    await rig.dispose();
  }
});

// R58-o（验收遗留建议①）：合法混合多目标（job+agent ≥2 元素）的行为区分——
// 9.3.1「多目标任一满足即返回；返回时说明触发目标及其他目标的已知状态」。
// 此前仓库内 targets 用例全为单元素（design 8.2 的多目标声称靠验收探针现证），
// 本装置把三形态固化：终态触发+agent 附注、无满足交回+两目标附注、agent 转达
// 触发（changed 出口，3.2.4）+job 附注且不夹带正文。
hostTest('R58-o：混合多目标三形态——任一满足、无满足、agent 转达触发', async () => {
  // ── 形态 1：job 终态触发 + agent 目标 running 附注（零等待）。
  {
    const rig = await buildRig('r58o1', [{ id: 'agent-r58o1', label: '混合目标子代理', activity: 'running' }]);
    try {
      const { ledger } = await import('../lib/delivery.js');
      const jobA = await rig.workflow.execute(WF_ARGS, rig.exec());
      assert.equal(jobA.status, 'running', '前置：A 让出');
      const entryA = ledger.jobs.get(jobA.job_id);
      entryA.terminal = { status: 'completed' };
      entryA.buffer = 'MIX-A-FINAL';
      entryA.readyAt = ledger.now();
      const result = await rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: jobA.job_id }, { kind: 'agent', id: 'agent-r58o1' }] },
        rig.exec()
      );
      const trigger = result.outputs.find((item) => item.job_id === jobA.job_id);
      assert.ok(trigger !== undefined, '任一满足：触发目标作业以批次条目出现');
      // 零等待主出口无单触发字段——各条目正文随批携带（excludeJobId 只在终态
      // 出口使用，那里正文改由 output 字段携带、批次条目只留状态行）。
      assert.equal(trigger.text, 'MIX-A-FINAL', '触发目标正文随批交付');
      assert.match(trigger.status_line, /completed/, '触发目标状态行随批可见');
      assert.equal(result.status, 'running', '零等待主出口：就绪即取（不空等）');
      const agentNote = (result.targets ?? []).find((t) => t.id === 'agent-r58o1');
      assert.ok(agentNote !== undefined, '混合数组中的 agent 目标出现在 targets 附注');
      assert.equal(agentNote.status, 'running', '其余目标附注已证 running 状态');
    } finally {
      await rig.dispose();
    }
  }
  // ── 形态 2：无任一满足（job 运行中 + agent running）→ 零等待按无目标条件
  // 交回，不误触、不空等，两目标状态齐全。
  {
    const rig = await buildRig('r58o2', [{ id: 'agent-r58o2', label: '混合目标子代理', activity: 'running' }]);
    try {
      const jobB = await rig.workflow.execute(WF_ARGS, rig.exec());
      assert.equal(jobB.status, 'running', '前置：B 让出后运行中');
      const result = await rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: jobB.job_id }, { kind: 'agent', id: 'agent-r58o2' }] },
        rig.exec()
      );
      assert.equal(result.status, 'running', '无任一满足：零等待按无目标条件交回');
      const jobNote = (result.targets ?? []).find((t) => t.id === jobB.job_id);
      const agentNote = (result.targets ?? []).find((t) => t.id === 'agent-r58o2');
      assert.ok(jobNote !== undefined && agentNote !== undefined, '两个目标的已证状态都附注');
      assert.equal(jobNote.status, 'running');
      assert.equal(agentNote.status, 'running');
    } finally {
      await rig.dispose();
    }
  }
  // ── 形态 3：agent 目标的转达消息触发（changed 出口，3.2.4/3.2.6）+ job 目标
  // 附注；返回不夹带消息正文（正文由子代理消息通道交付）。
  {
    const rig = await buildRig('r58o3', [{ id: 'agent-r58o3', label: '混合目标子代理', activity: 'running' }]);
    try {
      const jobB = await rig.workflow.execute(WF_ARGS, rig.exec());
      assert.equal(jobB.status, 'running', '前置：B 让出后运行中');
      rig.parent.inbox.nextStep.push({
        id: 'm-r58o-relay',
        source: { kind: 'agent-message', form: 'relay', senderSessionId: 'agent-r58o3' }
      });
      const result = await rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: jobB.job_id }, { kind: 'agent', id: 'agent-r58o3' }] },
        rig.exec()
      );
      assert.equal(result.status, 'changed', 'agent 目标转达触发混合等待（changed 出口）');
      assert.ok((result.outputs ?? []).length === 0, '返回不夹带消息正文');
      const jobNote = (result.targets ?? []).find((t) => t.id === jobB.job_id);
      assert.ok(jobNote !== undefined && jobNote.status === 'running', 'job 目标随返回附注 running 状态');
    } finally {
      await rig.dispose();
    }
  }
});

// R58-m：运行中作业零等待取增量——includeRunning 装配、只推进
// 游标不终结生命周期；终态后最终结果照常投递。真机缺陷形态：零等待返回称增量
// 已附、装配层把运行中条目整体滤除（collectBatch 候选只收终态）。
hostTest('R58-m：零等待增量装配——运行中条目进批、不置已交付事实、终态后照常投', async () => {
  const rig = await buildRig('r58m');
  try {
    const { ledger } = await import('../lib/delivery.js');
    const owner = rig.parent.id;
    const jobId = `r58m-job-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 4096 }, jobId, owner);
    const entry = ledger.jobs.get(jobId);
    entry.terminal = null; // 运行中
    entry.buffer = 'INC-PART-1';
    // 默认（正等待语义）：运行中条目不装配。
    let batch = ledger.collectBatch(owner, { triggerJobIds: [jobId], lang: 'en' });
    assert.equal(batch.delivered.length, 0, '默认候选只收终态（正等待不带半截输出）');
    // includeRunning（零等待出口）：装配增量，不置认领/已交付事实。
    batch = ledger.collectBatch(owner, { triggerJobIds: [jobId], lang: 'en', includeRunning: true });
    assert.equal(batch.delivered.length, 1, 'includeRunning 装配运行中增量条目');
    assert.equal(batch.delivered[0].text, 'INC-PART-1');
    assert.equal(batch.delivered[0].terminal, null, '运行中条目 terminal 为空（出口层渲染 running）');
    assert.equal(entry.buffer, '', '已发增量不重发（游标推进）');
    assert.equal(entry.claimedBy, null, '不置认领（最终结果仍可投）');
    assert.equal(entry.deliveredFact, null, '不置已交付事实（终态后照常交付）');
    // 无新增量再取：不重复装配。
    batch = ledger.collectBatch(owner, { triggerJobIds: [jobId], lang: 'en', includeRunning: true });
    assert.equal(batch.delivered.length, 0, '无新增量不重复装配');
    // 终态后：最终结果（含剩余缓冲）照常经完成路径交付。
    entry.buffer = 'FINAL-PART';
    entry.terminal = { status: 'completed' };
    if (entry.readyAt === null) entry.readyAt = ledger.now();
    batch = ledger.collectBatch(owner, { triggerJobIds: [jobId], lang: 'en' });
    assert.equal(batch.delivered.length, 1, '终态后最终结果照常装配');
    assert.equal(batch.delivered[0].text, 'FINAL-PART');
    assert.equal(entry.deliveredFact?.via, 'wait');
    ledger.detachJob(jobId);
  } finally {
    await rig.dispose();
  }
});

// R58-n：零等待出口真跑 waiter.execute——运行中目标
// 的增量随返回携带（running 分键状态行），就绪的 lossy 作业随批带两态找回说明。
// checkedTool 全程过 schema：lossy 条目的 note 键未进 outputs schema 即红（真机
// 「宿主校验拒绝整个工具返回」的缺陷形态——离线装置此前缺席该形态）；render 文本
// 不拼 item.note 也红（说明不进模型可见文本的形态）。
hostTest('R58-n：零等待端到端——运行中增量出口投影 + lossy 批次 note（schema 与 render 双锚）', async () => {
  const rig = await buildRig('r58n');
  try {
    const { ledger } = await import('../lib/delivery.js');
    // 两个真 workflow 作业（registry 在册）：A 悬置让出=运行中目标；B 同款悬置，
    // 账面手填终态+lossy 事实（模拟结算读已发生的形态——批候选读账面，不走
    // 结算链，避免完成消息先认领把条目摘出批次）。
    const first = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(first.status, 'running', '前置：A 让出');
    const second = await rig.workflow.execute({ ...WF_ARGS, meta: { name: 'at-r58n-lossy', description: 'R58-n lossy entry' } }, rig.exec());
    assert.equal(second.status, 'running', '前置：B 让出');
    const inc = ledger.jobs.get(first.job_id);
    inc.terminal = null;
    inc.buffer = 'INC-DELTA-BODY';
    const lossy = ledger.jobs.get(second.job_id);
    lossy.terminal = { status: 'completed' };
    lossy.buffer = '';
    lossy.lossy = true;
    lossy.spillPaths = ['at-r58n-spill.txt'];
    lossy.readyAt = ledger.now();
    const result = await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id: first.job_id }] }, rig.exec());
    // 出口投影：运行中目标 status='running'、增量正文在；lossy 条目带 note（schema
    // 未声明 note 即被 checkedTool 拒——H-1 锚）。
    const incEntry = result.outputs.find((item) => item.job_id === first.job_id);
    assert.ok(incEntry !== undefined, '运行中目标必须以批次条目出现（includeRunning 出口接线）');
    assert.match(incEntry.status_line, /is still running/, '运行中条目走 completionItemRunning 分键（不是 settled 措辞）');
    assert.equal(incEntry.text, 'INC-DELTA-BODY');
    assert.equal(result.delivered.find((item) => item.job_id === first.job_id)?.status, 'running');
    const lossyEntry = result.outputs.find((item) => item.job_id === second.job_id);
    assert.ok(lossyEntry !== undefined, '就绪 lossy 作业随批出现（9.3.2 不限于目标列表）');
    assert.match(lossyEntry.note ?? '', /spill/, 'lossy 条目 note 带落盘位置（两态找回说明）');
    // render 可见文本：增量正文与 lossy 说明都进模型可见面（M-1 锚）。
    const rendered = rig.waiter.output.render(undefined, result).map((part) => part.text).join('\n');
    assert.ok(rendered.includes('INC-DELTA-BODY'), '增量正文必须进 render 可见文本');
    assert.ok(rendered.includes('at-r58n-spill.txt'), 'lossy 找回说明必须进 render 可见文本');
  } finally {
    await rig.dispose();
  }
});

// R58-l：预算外说明有界可测（需求 9.3.2「批次还须限制
// 条目数及预算外状态、标识和诊断说明的总量……有限且可测的规则」）——单条
// 说明 ≤200（clampNote 入界，宿主留存路径等无界字符串在此截断）；完成消息内
// 留存行合计 ≤2000（超限合并为一行计数汇总，正文不受限）。
hostTest('R58-l：说明两档上限——单条 200 截断、留存行合计 2000 汇总回退（9.3.2）', async () => {
  const rig = await buildRig('r58l');
  try {
    const { ledger, clampNote, MAX_NOTE_CHARS } = await import('../lib/delivery.js');
    // 单条入界：无界宿主字符串截断到 200（尾部省略号）。
    const longPath = 'S'.repeat(5000);
    const clamped = clampNote(`spill at ${longPath}`);
    assert.ok(clamped.length <= MAX_NOTE_CHARS, `单条说明 ≤200；实得 ${String(clamped.length)}`);
    assert.ok(clamped.endsWith('...'), '截断带尾部省略号');
    assert.ok(clamped.length > 100, '短于上限的原样保留（本条未到界也应尽量保留）');

    // 留存行合计：12 条 ×~200 字符 → 说明合计 >2000 → 汇总回退一行（正文不受限）。
    const owner = rig.parent.id; // 真主体：flush 按主体选通道
    const jobId = `r58l-job-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 4096 }, jobId, owner);
    const entry = ledger.jobs.get(jobId);
    entry.terminal = { status: 'completed' };
    entry.buffer = 'BODY-TEXT';
    entry.spillPaths = Array.from({ length: 12 }, (_, i) => `P${i}-${'x'.repeat(180)}`);
    entry.lossy = true;
    const token = ledger.claimWait(owner);
    await ledger.releaseWait(token, owner);
    const sends = [...rig.followups, ...rig.injections];
    assert.ok(sends.length > 0, '前置：完成消息已投出');
    const text = sends[0].content.map((p) => p.text).join('');
    assert.ok(text.includes('BODY-TEXT'), '正文不受说明上限影响');
    const spillLineCount = (text.match(/P\d+-x+/g) ?? []).length;
    assert.ok(spillLineCount < 12, `留存行被合并（未逐条全列）；实列 ${String(spillLineCount)} 行`);
    assert.match(text, /Retained-path listing is paged|留存路径分批列出/, '超限给计数行（分页续取口径）');
    assert.match(text, /async_wait\(targets=\[\{kind:"job", id:"r58l-job-/,
      '计数行附点名该作业的零等待领取例句');
    ledger.detachJob(jobId);
  } finally {
    await rig.dispose();
  }
});

// RA-SPILL-LOCATOR（验收 ACCEPT-SPILL-LOCATOR-01）：留存路径是定位数据，不是
// 可裁剪说明——248 字符路径不再被 200 字符单行裁剪截尾（完整出现或不出现，
// 不以省略号冒充路径）；投影条目另带全量结构化 spill_paths；说明行预算装不下
// 的路径以计数行报告且不装路径。
hostTest('RA-SPILL-LOCATOR：留存行完整出现或不出现——长路径不截尾、spill_paths 全量、超限走计数行', async () => {
  const { entryNoteLines, projectBatchEntry } = await import('../lib/delivery.js');
  const longPath = `L/${'d'.repeat(40)}/${'e'.repeat(40)}/${'f'.repeat(40)}/tail-${'g'.repeat(114)}.bin`;
  assert.equal(longPath.length, 248, `用例前置：定位串恰 248 字符（实得 ${String(longPath.length)}）`);
  // ① 长路径说明行：整行（前缀＋路径）完整在场——单行 >200 也不经 clampNote。
  const lines = entryNoteLines({
    jobId: 'rsl-1', lossy: true, spillPaths: [longPath]
  }, 'en');
  const spillLine = lines.find((line) => line.includes('Retained at the host-reported path:'));
  assert.ok(spillLine !== undefined, '留存行在场');
  assert.ok(spillLine.endsWith(longPath), `留存行尾部是完整路径（行长 ${String(spillLine.length)}，不被 200 裁剪）`);
  assert.ok(!spillLine.includes('...'), '不用省略号冒充路径');
  // ② 结构化投影：spill_paths 全量、逐字等于输入（可复制）。
  const entry = projectBatchEntry({
    jobId: 'rsl-2', terminal: { status: 'completed' }, chars: 0, truncated: false,
    text: '', lossy: true, spillPaths: [longPath, 'short/a.bin']
  }, 'en');
  assert.deepEqual(entry.spill_paths, [longPath, 'short/a.bin'], 'spill_paths 全量逐字交付');
  // ③ 额度不足对照：留存行单列预算装不下的路径不出现、以计数行报告；结构化
  //    字段仍全量在场。
  const many = Array.from({ length: 12 }, (_, i) => `M${i}-${'x'.repeat(200)}`);
  const linesMany = entryNoteLines({ jobId: 'rsl-3', lossy: true, spillPaths: many }, 'en');
  const listedMany = linesMany.filter((line) => line.includes('Retained at the host-reported path:'));
  assert.ok(listedMany.length < many.length, `超预算留存行不全列（实列 ${String(listedMany.length)}）`);
  assert.ok(listedMany.every((line) => /^Retained at the host-reported path: M\d+-x+$/.test(line)),
    '列出的留存行都完整（无中途截断）');
  assert.ok(listedMany.length >= 1, '预算内至少列入一条（分页续取不永不可达）');
  assert.match(linesMany.join('\n'), /Retained-path listing is paged: 8 of 12 listed this batch/,
    '计数行报告本批列出量与总量');
  assert.match(linesMany.join('\n'), /to list the remaining 4/, '计数行报告余量并附领取例句');
  const entryMany = projectBatchEntry({
    jobId: 'rsl-4', terminal: { status: 'completed' }, chars: 0, truncated: false,
    text: '', lossy: true, spillPaths: many
  }, 'en');
  assert.deepEqual(entryMany.spill_paths, many, '说明行超预算不影响 spill_paths 全量');
});

hostTest('R55（判据 2b·子代理侧）：next-step 滞留目标子代理的未领取结算通知 → settled（结束优先于插话）', async () => {
  // 入口通知的 settled 交付要求注册表现读非运行（与 W-GATE-E 复核同一判定：
  // 通知只是线索，停止事实以注册表为准）。通知出口
  // 位于全部目标必要校验之后、其余入口返回条件（含插话判定）之前（§3.2.2/
  // §3.2.4）——本判据锚「返回条件之内结束优先于插话」这层优先级；校验次序由
  // W-MIX 系列锚定（混合非法目标时整次拒绝、通知不被消费）。装置补静止读数、
  // 断言不变。
  const rig = await buildRig('pre2b', [], { agentsGet: (id) => ({ id, status: 'idle' }) });
  try {
    const childId = `at-r57-child-${Math.random().toString(36).slice(2, 8)}`;
    // 结算通知在等待开始前已滞留 next-step（source.senderSessionId 是权威关联证据）。
    inboxPayload({
      agent: rig.parent, sourceKind: 'subagent-settled', form: 'notice',
      summary: 'child finished', senderSessionId: childId, target: 'next-step'
    });
    inboxPayload({ agent: rig.parent, sourceKind: 'user', text: '同时滞留的插话', target: 'next-step' });

    const outcome = await rig.waiter.execute({ wait_ms: 500, targets: [{ kind: 'agent', id: childId }] }, rig.exec());
    assert.equal(outcome.status, 'settled', '未领取结算通知优先于一切唤醒（含先到插话）——入口侧优先级');
    assert.equal(outcome.agent_id, childId);
  } finally {
    await rig.dispose();
  }
});

// ── 子代理目录行形状（旧 wait-agent 测试的形状判据在统一等待上的迁移）──────────
//
// 行形状消费三态：0.1.7 catalog 行（无 kind）、判别联合行（kind:'child'）、诊断行
// （kind:'diagnostic'——不是可等待的子代理）。前两种是关系证据；诊断行必须排除出
// 存在屏障，但纠错清单里以带 reason 的形态如实列出。

hostTest('子代理目录行形状：无 kind 的 catalog 行与 kind:"child" 行都是关系证据（不报 unknown）', async () => {
  for (const [name, row] of [
    ['catalog 行（无 kind）', { id: 'shape-c1', label: '调研甲', activity: 'running' }],
    ['判别联合行（kind:"child"）', { id: 'shape-c2', kind: 'child', label: '调研乙', mode: 'running' }]
  ]) {
    const rig = await buildRig('shape', [row]);
    try {
      const outcome = await rig.waiter.execute(
        { wait_ms: 80, targets: [{ kind: 'agent', id: row.id }] }, rig.exec()
      );
      assert.equal(outcome.status, 'running', `${name}：存在屏障命中（注册表观察 running，预算到期交回 running）`);
      assert.deepEqual(outcome.targets, [{ kind: 'agent', id: row.id, status: 'running' }]);
    } finally {
      await rig.dispose();
    }
  }
});

hostTest('子代理目录行形状：诊断行不进存在屏障；纠错清单如实列出（带 reason）', async () => {
  // RA-AGENT-RECHECK：正等待查无不立即拒绝——先按 pollIntervalMs 做至多三周期
  // 短暂不可见重查（这里 10ms），仍查无才走查无出口。装置给小轮询间隔使三周期
  // 落在 80ms 预算内，断言保持「诊断行不是可等待目标、按查无拒绝」的原判据。
  const rig = await buildRig('shape-diag', [
    { id: 'shape-live', label: '调研丙', activity: 'running' },
    { id: 'shape-diag', kind: 'diagnostic', reason: 'registry unreadable' }
  ], { pollIntervalMs: 10 });
  try {
    await assert.rejects(
      rig.waiter.execute({ wait_ms: 80, targets: [{ kind: 'agent', id: 'shape-diag' }] }, rig.exec()),
      (error) => {
        // 诊断行不是可等待的子代理：按查无报 unknown，纠错清单列出真实子代理，
        // 诊断行以带 reason 的形态出现（不冒充可等待目标）。
        const message = String(error?.message ?? error);
        return message.includes('shape-live') && message.includes('shape-diag')
          && message.includes('registry unreadable');
      },
      '诊断行必须被存在屏障排除，且纠错清单两种行形状都如实写出'
    );
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-AGENT-RECHECK-DEADLINE：重查睡眠醒后总截止已过 → 不再发起新的目录查询，按未证实交回', async () => {
  // 受控 40ms 预算＋远大于预算的轮询间隔：首查查无后睡眠被封顶到剩余预算，
  // setTimeout 只会晚醒不会早醒，醒来时刻必然 ≥ 总截止（验收受控复现为 40ms
  // 预算、约 96ms 才发起第二查）。判据：任何目录查询的时间戳都必须落在预算窗口
  // 内——修前过期后的第二查必然越窗，修后按 timeout 交回、不发出过期请求，
  // 目标以 unconfirmed 口径如实标注（不冒称查无、不冒称仍在运行）。
  // 测点与容差：start 取在 execute 调用前（产品预算自 execute 内 t0 起算——
  // 从 buildRig 前取样会把装置耗时错算进窗口，全量套件负载下误红）；＋20ms
  // 容差吸收「截止复检通过后、查询体执行前」的调度停顿——修前缺陷形态的第二查
  // 在 ~96ms（≥2.4 倍预算），容差不吞缺陷信号。
  const { performance } = await import('node:perf_hooks');
  const queryTimes = [];
  const rig = await buildRig('recheck-deadline', [], {
    pollIntervalMs: 500,
    listChildren: async () => { queryTimes.push(performance.now()); return []; }
  });
  try {
    const start = performance.now();
    const outcome = await rig.waiter.execute(
      { wait_ms: 40, targets: [{ kind: 'agent', id: 'ghost-deadline' }] },
      rig.exec()
    );
    assert.ok(queryTimes.length >= 1, '前置：至少发生过一次目录查询（首查）');
    for (const ts of queryTimes) {
      assert.ok(ts - start <= 60, `目录查询必须全部落在预算窗口＋容差内（实测查询时刻（ms）：${
        queryTimes.map((t) => Math.round(t - start)).join(',')}）——过期的重查不得再发出`);
    }
    assert.equal(outcome.status, 'unconfirmed', '预算中途到期：三周期重查未完成，按未证实交回');
    assert.match(outcome.note ?? '', /ghost-deadline/, '未证实说明点名目标');
  } finally {
    await rig.dispose();
  }
});

hostTest('分隔规则：增量与一次性 result 之间恰一个换行（已换行结尾不补、非换行结尾必补）', async () => {
  const rig = await buildRig('sep');
  try {
    const startWith = (text) => rig.ctx.jobs.start({
      kind: 'at-r57-sep',
      label: 'separator probe',
      owner: rig.parent.id,
      run(job) {
        job.append(text);
        return {
          cancel() {},
          done: Promise.resolve({ status: 'completed', detail: 'exit code: 0', result: '{"x":1}' })
        };
      }
    });
    const probe = async (text) => {
      const jobId = startWith(text);
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      assert.equal(rig.ctx.jobs.list(rig.parent.id).find((j) => j.id === jobId).status, 'completed');
      const outcome = await rig.waiter.execute(waitArgs(jobId), rig.exec());
      return outcome.output;
    };

    // 非换行结尾的增量：与 result 之间恰补一个换行。
    assert.equal(await probe('partial'), 'partial\n{"x":1}',
      '增量不以换行结尾时，与一次性 result 之间必须恰补一个换行');
    // 已以换行结尾的增量：不得再补第二个换行。
    assert.equal(await probe('partial\n'), 'partial\n{"x":1}',
      '增量已以换行结尾时，不得重复补换行（恰一个分隔）');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------------------------------------------------------
// R58（实现审查轮新增判据——需求 9.3.1「有目标等待的 continue 路径」/9.3.2 完成
// 消息预算与重复交付/9.3.4 进度日志筛选）：审查实证过「竞速循环复用已 resolve
// 的一次性 Promise → 无限自旋 OOM」「完成消息绕过批次预算」「delivered 后被动
// 双投」三类缺陷形态；以下用例钉住修正后的行为。
// ---------------------------------------------------------------------------

hostTest('R58-a：等 B 时 A 结算——有目标等待保持到 B 的事件，A 的内容随批次交付（不自旋、不提前返回）', async () => {
  const rig = await buildRig('r58a');
  try {
    // 先起 B（runs[0]）、再起 A（runs[1]）：等待目标＝B，另一作业 A 在等待中结算。
    const b = await rig.workflow.execute(WF_ARGS, rig.exec());
    const a = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(b.status, 'running');
    assert.equal(a.status, 'running');

    const pending = rig.waiter.execute(
      { wait_ms: 4000, targets: [{ kind: 'job', id: b.job_id }] }, rig.exec()
    );
    // A 结算（等待中另一路径 readSettled → 就绪事件）：就绪内容**不结束**有目标
    // 等待——旧缺陷形态＝就绪信号被 continue 复用 → 微任务自旋（宏任务饿死、
    // 堆耗尽）；修正后 continue 挂新世代，等待继续。
    rig.finisher(1);
    let concluded = false;
    pending.then(() => { concluded = true; }, () => { concluded = true; });
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    assert.equal(concluded, false, 'A 结算不得结束对 B 的等待（自旋/提前返回都是缺陷形态）');

    // B 结算才是出口：交付 B 的结果，A 的就绪内容随同批交付（批次条目带状态行）。
    rig.finisher(0);
    const outcome = await pending;
    assert.equal(outcome.status, 'completed', 'B 的终态是本等待的出口');
    assert.match(outcome.output ?? '', /AT_FINAL_PAYLOAD/, 'B 的最终 JSON 在返回正文');
    const aEntry = (outcome.outputs ?? []).find((item) => item.job_id === a.job_id);
    assert.ok(aEntry !== undefined, 'A 的就绪内容随批次交付（FIFO 并入同批）');
    assert.match(aEntry.status_line ?? '', /settled|已结算/,
      '批次条目带终态状态行（与完成消息同款——设计 2.4）');
    assert.match(aEntry.text ?? '', /AT_FINAL_PAYLOAD/, 'A 的正文在批次条目里');
  } finally {
    await rig.dispose();
  }
});

hostTest('R58-b：等待中非目标 notice 到达——继续等待，不提前交回（消息订阅目标过滤）', async () => {
  const rig = await buildRig('r58b');
  try {
    const started = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(started.status, 'running');
    const pending = rig.waiter.execute(
      { wait_ms: 4000, targets: [{ kind: 'job', id: started.job_id }] }, rig.exec()
    );
    // 等待中到达的非目标 notice（sender 非目标子代理）：不产生唤醒（订阅层过滤），
    // 消息留在收件箱按宿主节奏领取。旧缺陷形态＝wake 胜出后 matched=undefined
    // → continue 复用已 resolve 的 wake → 自旋。
    rig.ctx.emit('agent/inbox/inserted', inboxPayload({
      agent: rig.parent,
      sourceKind: 'tool-jobs',
      form: 'notice',
      summary: 'some other job finished',
      senderSessionId: 'someone-else',
      target: 'next-step'
    }));
    let concluded = false;
    pending.then(() => { concluded = true; }, () => { concluded = true; });
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    assert.equal(concluded, false, '非目标 notice 不提前结束有目标等待（9.3.1 表 2 行）');

    rig.finisher();
    const outcome = await pending;
    assert.equal(outcome.status, 'completed', '作业终态才是出口');
  } finally {
    await rig.dispose();
  }
});

hostTest('R58-c：无活等待的完成消息走批次预算——截断+扣减，不按载体形态倍增（9.3.2）', async () => {
  const rig = await buildRig('r58c', [], { maxResultChars: 40 });
  try {
    // 长值作业让出（yield 到期）→ 无活等待；结算由保活链接管 → 完成消息路径。
    const args = {
      script: 'return "x".repeat(400)',
      meta: { name: 'r58c-budget', description: 'completion budget' },
      yield_ms: 20
    };
    const pending = rig.workflow.execute(args, rig.exec());
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    const handle = await pending;
    assert.equal(handle.status, 'running', '前置：让出（预算 40 内未结算）');
    // 400 字符最终值（JSON 序列化后远超预算 40）——完成消息必须截断。
    rig.finisher(undefined, 'x'.repeat(400));
    await new Promise((resolve) => { setTimeout(resolve, 80); });
    // 本 rig 的 parent 无 status 字段（读作 busy）→ 完成消息走 inject 通道；
    // followup 是 idle 通道（R58-d 同款断言面已覆盖空判）。两通道合并校验。
    const sends = [...rig.followups, ...rig.injections];
    assert.ok(sends.length === 1, `恰一条完成消息（实得 ${String(sends.length)} 条）`);
    const text = sends[0].content.map((part) => part.text).join('');
    // 完成消息正文不得超共享预算：旧缺陷形态＝完成消息不裁不扣（预算 100 实收
    // 550 字符——#takeShare 修正后与批次共用同一分配管线）。余量 200→400＝
    // COPY-RESULT-LOCATION-01（需求 5.7.10）后截断条目另附锁定原文两行（事实
    // 行＋定位行约 140 字符，说明行不占正文预算）；旧缺陷形态 550 仍必红。
    assert.ok(text.length <= 40 + 400,
      `完成消息长度 ${String(text.length)} 应受批次预算约束（预算 40 + 状态行/省略标记/上限说明两行余量）`);
    assert.match(text, /truncated|省略/, '截断必须带省略标记（不静默丢弃）');
  } finally {
    await rig.dispose();
  }
});

hostTest('R58-d：首次等待直付后不再被动双投——armed 链按已交付事实短路；收尾不确认、点名按份额重发（9.3.2「只出现一次」）', async () => {
  const rig = await buildRig('r58d');
  try {
    // 首等内完成 → settleNow 直接交付（'delivered'）；armed 链结算时 deliveredFact
    // 短路读取——旧缺陷形态＝#beat 消费 result 填 buffer → 完成消息再投原始 JSON
    //（触发条件＝完成晚于首次等待半窗，默认配置下常见）。
    const pending = rig.workflow.execute(WF_ARGS, rig.exec());
    rig.finisher();
    const direct = await pending;
    assert.equal(direct.status, 'completed', '前置：首等内直接交付');
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    assert.equal(rig.followups.length, 0,
      '已直付的最终结果不得再以完成消息投递（同一直付路径的被动双投是缺陷形态）');
    assert.equal(rig.injections.length, 0, 'inject 通道同样不得收到重复结果');
    // R58-i：已交付作业再次作为目标等待——返回必须可区分于「完成且无输出」。
    // 首等直付与等待返回同列载体登记恢复副本（设计 §3.2 判据表第一行）；回合
    // 收尾不确认份额（§2.6 送达证据独立——无公开证据通道，收尾只是窗口/清理
    // 观察），未确认份额保持在册：显式零等待点名按第 1 档份额重发正文（可能
    // 重复标记行在场；退回份额的恢复形态由 RC 系列与 T-MIX-1 锚定）。
    const { ledger: dbgLedger } = await import('../lib/delivery.js');
    dbgLedger.attachClaimedListener(rig.ctx);
    rig.ctx.emit('agent/turn-stopping', { agent: { id: rig.parent.id } });
    const settledView = rig.ctx.jobs.list(rig.parent.id)
      .find((j) => j.status === 'completed' && j.kind === 'async-workflow');
    assert.notEqual(settledView, undefined, '前置：注册表里有已结算的编排作业');
    const again = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: settledView.id }] }, rig.exec()
    );
    const dbgEntry = dbgLedger.jobs.get(settledView.id);
    assert.ok(dbgEntry !== undefined, '前置：账本登记在册');
    assert.equal(dbgEntry.confirmedAt ?? null, null, '回合收尾不确认首等直付副本（送达证据独立）');
    assert.equal(again.status, 'completed', '再次等待按终态返回');
    assert.ok(String(again.output ?? '').length > 0, '未确认份额按第 1 档重发正文（恢复出口）');
    assert.match(String(again.output ?? ''), /recovery copy|恢复副本/, '重发携带可能重复标记行（不误读为新产出）');
  } finally {
    await rig.dispose();
  }
});

hostTest('R58-e：交付批回滚按真实装配退回缓冲（undoClaim 非空回滚）', async () => {
  const rig = await buildRig('r58e');
  try {
    const { ledger } = await import('../lib/delivery.js');
    const owner = `r58e-owner-${Math.random().toString(36).slice(2, 8)}`;
    const jobId = `r58e-job-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 4096 }, jobId, owner);
    const entry = ledger.jobs.get(jobId);
    entry.terminal = { status: 'completed' };
    entry.buffer = 'PAYLOAD-TO-ROLLBACK';
    const { delivered } = ledger.collectBatch(owner, {});
    assert.equal(delivered.length, 1, '前置：装配了一条批次条目');
    assert.equal(entry.buffer, '', '装配即消费缓冲');
    // 回滚：正文退回缓冲、认领撤销（旧缺陷形态＝undoClaim(owner, []) 空回滚——
    // 注释宣称回滚而循环体不执行）。
    ledger.undoClaim(owner, delivered);
    assert.equal(entry.buffer, 'PAYLOAD-TO-ROLLBACK', '回滚退回正文');
    assert.equal(entry.claimedBy, null, '回滚撤销认领');
    // 截断条目按**装配前原文**回滚：预算 20 装配出首尾保留的裁剪
    // 文本后，回滚必须退回整条原文——退回裁剪文本会让中段永久丢失（模型从未
    // 见过任何部分，读取游标又已推进）。独立 owner：共享批的剩余预算会让这
    // 条不截断，测不到目标形态。
    const owner2 = `r58e-owner2-${Math.random().toString(36).slice(2, 8)}`;
    const jobId2 = `r58e-job2-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 20 }, jobId2, owner2);
    const entry2 = ledger.jobs.get(jobId2);
    entry2.terminal = { status: 'completed' };
    const original2 = `HEAD${'x'.repeat(80)}TAIL`;
    entry2.buffer = original2;
    const { delivered: delivered2 } = ledger.collectBatch(owner2, {});
    assert.equal(delivered2.length, 1, '前置：截断条目装配成功');
    // WAIT-RECOVER-01（9.3.2 裁剪恢复）：截断装配不清空缓冲——省略中段按装配
    // 前原文保留（partial 事实），续段可再进批；回滚仍退回完整原文。
    assert.ok(entry2.buffer !== '' && entry2.buffer.length < original2.length,
      '截断装配保留省略中段（缓冲非空、小于原文）');
    assert.equal(entry2.deliveredFact?.partial, true, '截断装配置 partial 已交付事实');
    assert.ok(delivered2[0].text.length < original2.length, '前置：装配文本确实被裁剪（预算 20 < 原文 89）');
    assert.notEqual(delivered2[0].text, original2, '前置：装配文本不是原文（截断真实发生）');
    ledger.undoClaim(owner2, delivered2);
    assert.equal(entry2.buffer, original2,
      '截断条目回滚退回装配前原文（不是裁剪文本——中段不得丢失）');
    ledger.detachJob(jobId2);
    ledger.detachJob(jobId);
  } finally {
    await rig.dispose();
  }
});

hostTest('R58-f：workflowProgressLog 两向——默认滤 log 通道；开启后进度并入交付正文', async () => {
  const startJob = (rig) => rig.ctx.jobs.start({
    kind: 'r58f-cmd',
    label: 'log channel probe',
    owner: rig.parent.id,
    run(job) {
      job.append('stdout line\n');
      job.append('▸ Phase One\n', { channel: 'log' });
      return {
        cancel() {},
        done: Promise.resolve({ status: 'completed', detail: 'exit code: 0', result: '{"r":1}' })
      };
    }
  });
  const settle = async (rig, jobId) => {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      if (rig.ctx.jobs.list(rig.parent.id).find((j) => j.id === jobId)?.status === 'completed') return;
    }
    throw new Error('job did not settle in 2s');
  };

  const closed = await buildRig('r58f-off');
  try {
    const id1 = startJob(closed);
    await settle(closed, id1);
    const off = await closed.waiter.execute(waitArgs(id1), closed.exec());
    assert.ok(off.output.includes('stdout line') && off.output.includes('"r":1'),
      '正常输出与一次性 result 照常交付');
    assert.ok(!off.output.includes('Phase One'),
      '默认（workflowProgressLog=false）：log 通道不进模型正文（与宿主 renderModelDelta 同判）');
  } finally {
    await closed.dispose();
  }

  const open = await buildRig('r58f-on', [], { workflowProgressLog: true });
  try {
    const id2 = startJob(open);
    await settle(open, id2);
    const on = await open.waiter.execute(waitArgs(id2), open.exec());
    assert.ok(on.output.includes('stdout line') && on.output.includes('"r":1'),
      '开启向同样保留正常输出与 result');
    assert.ok(on.output.includes('Phase One'),
      '开启（workflowProgressLog=true）：进度日志并入交付正文');
  } finally {
    await open.dispose();
  }
});

// R58-g（复审新-1）：批预算耗尽时让位复查不投截断空壳——正文保留、经领取出路
// 完整交付（9.3.2 防丢失：已消费未交付的内容不得因裁剪永久丢失）。缺陷形态
// ＝最后一个活等待注销的让位复查（releaseWait 先于 closeBatchIfIdle）沿用
// remaining=0 的未关批 → take=0 → 仅截断标注的空壳消息 + 缓冲清空 + 已交付
// 事实置位 → 正文无任何载体、再 wait 也读不到。
hostTest('R58-g：批预算耗尽——完成消息延后不丢正文，wait_ms=0 完整领取', async () => {
  const rig = await buildRig('r58g', [], { maxResultChars: 60 });
  try {
    const startJob = (kind, label, text) => rig.ctx.jobs.start({
      kind, label, owner: rig.parent.id,
      run(job) {
        job.append(text);
        return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'exit code: 0' }) };
      }
    });
    // A 远超预算 60（先装配即占满本批）；B 50 字符（批内放不下、延后后应能完整
    // 装进下一批）。两者都已终态，同一领取窗口并行等待＝同一批次（设计 §2.6）。
    const idA = startJob('r58g-a', 'fills the batch', 'A'.repeat(300));
    const idB = startJob('r58g-b', 'deferred entry', 'B'.repeat(50));
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    const [gotA, gotB] = await Promise.all([
      rig.waiter.execute(waitArgs(idA), rig.exec()),
      rig.waiter.execute(waitArgs(idB), rig.exec())
    ]);
    assert.equal(gotA.status, 'completed');
    assert.equal(gotB.status, 'completed');

    // 让位复查发生在批关闭前（releaseWait→closeBatchIfIdle 次序）：被延后条目
    // 走完成消息路径时不得出现「只含截断标注、无正文」的空壳（正文既不在消息
    // 也不在缓冲＝永久丢失形态）。
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    const sends = [...rig.followups, ...rig.injections];
    const hollow = sends.find((m) => {
      const text = m.content.map((p) => p.text).join('');
      return /truncated|省略/.test(text) && !/[AB]/.test(text.replace(/^[\s\S]{0,200}?(Background job|后台作业)[^\n]*\n?/, ''));
    });
    assert.equal(hollow, undefined, '不得投递只含截断标注的空壳完成消息（正文丢失形态）');
    const batchTextOf = (r) => (r.outputs ?? []).map((item) => item.text).join('');

    // 领取出路照抄有效：被延后作业的正文仍在。断言按「合并可观测性」——装配
    // 次序决定哪条进首批（A 触发先装配＝A 截断入批、B 延后；反向＝B 完整入批、
    // A 截断入批），但无论哪种时序，B 的完整正文（50 字符低于任何单批预算）必须
    // 整体出现在某个载体——等待返回、完成消息或领取——绝不允许只余截断标注。
    // 领取是跨步骤的新调用（§2.6）：先发步边界证据关批，领取批取全额预算。
    rig.firePreStep();
    const pickupB = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: idB }] }, rig.exec()
    );
    const visible = [
      gotA.output ?? '', batchTextOf(gotA),
      gotB.output ?? '', batchTextOf(gotB),
      pickupB.output ?? '', batchTextOf(pickupB),
      ...sends.map((m) => m.content.map((p) => p.text).join(''))
    ].join('\n');
    assert.ok(visible.includes('B'.repeat(50)),
      `B 的完整正文必须在某个载体整体可见（不截断、不空壳、不丢失）；实得可见面 ${String(visible.length)} 字符`);
    // 且 B 不曾被标已交付后变空（无「deliveredFact 置位后正文蒸发」形态）：
    // 若 B 已在任何载体完整可见，再次零等待领取返回空是合法（已交付阻断），
    // 但不得出现「从没见过正文却已阻断」。
    if (!visible.includes('B'.repeat(50))) {
      const againB = await rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: idB }] }, rig.exec()
      );
      assert.ok((againB.output ?? '').includes('B') || batchTextOf(againB).includes('B'),
        'B 从未可见过——领取必须给出正文（永久丢失形态）');
    }
  } finally {
    await rig.dispose();
  }
});

// R58-h：让位终局复查投**全部**就绪条目。单元装置直测
// releaseWait——两 entry terminal+buffer 就绪、两次 claimWait 后逐个
// releaseWait：最后一次注销（activeWaits 归零）触发让位复查，**两条**就绪正文
// 都必须经完成消息投出（旧形态只投 Map 迭代序第一个，第二条滞留缓冲且再无
// 被动载体——违反 9.3.2「不要求专门再调用一次工具领取」）。空正文终态条目
//（N-2）同样有被动载体：投单行状态（不投空串）。
hostTest('R58-h：让位复查投全部就绪作业——两条正文+一条空正文状态行（不滞留缓冲）', async () => {
  const rig = await buildRig('r58h');
  try {
    const { ledger } = await import('../lib/delivery.js');
    const owner = rig.parent.id; // 真主体：flush 按主体选通道（followup/inject 记录器挂在它身上）
    const mk = (tag, text) => {
      const jobId = `r58h-${tag}-${Math.random().toString(36).slice(2, 8)}`;
      ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 4096 }, jobId, owner);
      const entry = ledger.jobs.get(jobId);
      entry.terminal = { status: 'completed' };
      entry.buffer = text;
      return jobId;
    };
    const idA = mk('a', 'ALPHA-PAYLOAD');
    const idB = mk('b', 'BETA-PAYLOAD');
    const idC = mk('c', ''); // 空正文终态（N-2）：状态行载体
    const token1 = ledger.claimWait(owner);
    const token2 = ledger.claimWait(owner);
    // 第一笔注销：仍有活等待——让位复查不触发（无投递）。
    await ledger.releaseWait(token1, owner);
    assert.equal(rig.followups.length + rig.injections.length, 0, '仍有一笔活等待时不投递');
    // 最后一笔注销：复查投全部就绪条目（A、B 正文 + C 状态行）。
    await ledger.releaseWait(token2, owner);
    const sends = [...rig.followups, ...rig.injections];
    const seen = sends.map((m) => m.content.map((p) => p.text).join('')).join('\n');
    assert.ok(seen.includes('ALPHA-PAYLOAD'), 'A 的正文经完成消息投出（不得只投第一个就绪作业）');
    assert.ok(seen.includes('BETA-PAYLOAD'), 'B 的正文经完成消息投出（旧形态滞留缓冲）');
    assert.ok(/r58h-c/.test(seen) && !/^\s*$/.test(seen),
      '空正文终态条目以状态行可见（N-2：不投空串消息）');
    for (const id of [idA, idB, idC]) {
      const entry = ledger.jobs.get(id);
      // 认领生命周期（REL-RECOVER-02）：宿主接受点（followup 正常返回＝整队
      // 已接受）释放认领——修前断言 claimedBy 停留 'message' 至下一轮询周期，
      // 窗口内其他载体只见状态行、partial 续段不可恢复。
      assert.equal(entry.claimedBy, null, `${id} 认领已在宿主接受点释放`);
      assert.notEqual(entry.deliveredFact, null, `${id} 已交付事实保持（阻断重复交付）`);
      ledger.detachJob(id);
    }
  } finally {
    await rig.dispose();
  }
});

// ── WAIT-EMPTY/WAIT-TIME/WAIT-AGENT-02/WAIT-READ/READY/SHARE 补测（B3）────────────
//
// 独立盲审登记的受控缺口：no-work/unconfirmed 出口、资格与诊断清单的竞速
//（挂起/取消切断）、已报告静止目标的资格与轮询周期、读取失败可重试、入口
// 汇集、并行直付份额、有目标等待不以迟到作答结束、混合目标校验顺序。
// 装置沿用真注册表；小额 wait_ms 走真定时器（装置显式 minWaitMs=1）。

hostTest('W-EMPTY-A：无目标且无运行中工作 → no-work 立即返回，不挂起等未来消息', async () => {
  const rig = await buildRig('no-work', []);
  try {
    const result = await rig.waiter.execute({ wait_ms: 250 }, rig.exec());
    assert.equal(result.status, 'no-work', '无可等待工作：未挂起立即交回');
    assert.ok(result.waited_ms < 250, '立即返回（不等满预算——挂起等未来消息是旧缺陷形态）');
    assert.match(result.note, /无需等待|Nothing to wait for/, '出口说明与两语键一致');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EMPTY-B：资格清单查询失败 → unconfirmed，不假装无工作', async () => {
  const rig = await buildRig('unconfirmed', [], {
    listChildren: async () => { throw new Error('catalog down'); }
  });
  try {
    const result = await rig.waiter.execute({ wait_ms: 250 }, rig.exec());
    assert.equal(result.status, 'unconfirmed', '无法证实＝未证实档，不是 no-work');
    assert.match(result.note, /暂时查不到|status check failed/, '未证实档给复查出路');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EMPTY-C：有运行中子代理 → 无目标等待真实挂起至预算到期', async () => {
  const rig = await buildRig('has-work', [{ id: 'at-child-live' }]);
  try {
    const result = await rig.waiter.execute({ wait_ms: 220 }, rig.exec());
    assert.equal(result.status, 'budget', '有可等待工作：挂起到预算，不被资格检查截断');
    assert.ok(result.waited_ms >= 180, '真实等待（提前交回即资格检查误伤）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EMPTY-D：清单合法但单子代理注册表读取失败 → 入口 unconfirmed（不折叠成 no-work）', async () => {
  // WAIT-NO-TARGET-UNKNOWN：agents.get 单行失败保留未证实——全部行无已证运行时
  // 按未确认交回；说明用改写后 unconfirmedWork 的泛化口径。
  const rig = await buildRig('empty-agentread', [{ id: 'at-child-dead' }], {
    agentsGet: () => { throw new Error('registry read exploded'); }
  });
  try {
    const result = await rig.waiter.execute({ wait_ms: 250 }, rig.exec());
    assert.equal(result.status, 'unconfirmed', '读取失败保留未证实——入口不判 no-work');
    assert.match(result.note, /可能是查询失败或超时|status check failed or timed out/,
      '改写后 unconfirmedWork 泛化口径在场（不点名单一来源）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EMPTY-E：读取失败＋他行已证运行 → 挂起至到期，无目标到期说明附未证实注记（E1 单行失败／E2 清单失败同判）', async () => {
  // WAIT-NO-TARGET-UNKNOWN 到期注记：计数单位＝项状态读取（E2 清单失败时受影响
  // 目标数未知）；最近一次完成检查的计数随每次复查刷新。
  const rig1 = await buildRig('e1', [{ id: 'at-e1-throw' }, { id: 'at-e1-live' }], {
    agentsGet: (id) => { if (id === 'at-e1-throw') throw new Error('boom'); return { id, status: 'running' }; }
  });
  try {
    const result = await rig1.waiter.execute({ wait_ms: 220 }, rig1.exec());
    assert.equal(result.status, 'budget', '已证运行支撑挂起，读到失败不提前交回');
    assert.ok(result.waited_ms >= 180, '真实挂起');
    assert.match(result.note, /1 项状态读取无法确认|1 status read\(s\) could not be confirmed/,
      '未证实注记在场（计数＝读取失败项）');
  } finally {
    await rig1.dispose();
  }
  const rig2 = await buildRig('e2', [{ id: 'at-e2-live' }], {
    jobsList: () => { throw new Error('jobs listing down'); }
  });
  try {
    const result = await rig2.waiter.execute({ wait_ms: 220 }, rig2.exec());
    assert.equal(result.status, 'budget', '清单级失败＋已证运行：同样挂起至到期');
    assert.match(result.note, /1 项状态读取无法确认|1 status read\(s\) could not be confirmed/,
      '清单失败同计（泛化口径，不点名单一来源）');
  } finally {
    await rig2.dispose();
  }
});

hostTest('W-OBSERVE-I：挂起中复查遇读取失败（agents.get／jobs.list）→ 不按 workConcluded 交回、续等；对照（读取恢复静止）如期交回', async () => {
  resetAgentBaselines();
  // 失败侧：入口 running 挂起，中途 agents.get 翻转为抛错 → 复查 unknown 续等至
  // 到期（workConcluded 以无未证实读数为前提）。
  let readFails = false;
  const rigFail = await buildRig('obs-i-fail', [{ id: 'at-obsi-a' }], {
    pollIntervalMs: 80,
    agentsGet: (id) => { if (readFails) throw new Error('boom'); return { id, status: 'running' }; }
  });
  try {
    const pending = rigFail.waiter.execute({ wait_ms: 350 }, rigFail.exec());
    await sleep(120);
    readFails = true;
    const outcome = await pending;
    assert.equal(outcome.status, 'budget', '复查遇读取失败：续等不交回 workConcluded');
    assert.ok(outcome.waited_ms >= 300, '挂到预算（提前交回＝把未知折叠成已结束）');
    assert.match(outcome.note, /1 项状态读取无法确认|1 status read\(s\) could not be confirmed/, '到期附未证实注记');
  } finally {
    await rigFail.dispose();
  }
  // 对照侧：同形翻转为 idle（读取恢复、静止可证）→ 复查如期按 workConcluded 交回。
  let idle = false;
  const rigIdle = await buildRig('obs-i-idle', [{ id: 'at-obsi-b' }], {
    pollIntervalMs: 80,
    agentsGet: (id) => (idle ? { id, status: 'idle' } : { id, status: 'running' })
  });
  try {
    const pending = rigIdle.waiter.execute({ wait_ms: 600 }, rigIdle.exec());
    await sleep(120);
    idle = true;
    const outcome = await pending;
    assert.equal(outcome.status, 'no-work', '读取恢复且静止可证：workConcluded 如期交回（回归锚）');
    assert.ok(outcome.waited_ms < 500, '及时交回（不等满预算）');
  } finally {
    await rigIdle.dispose();
  }
});

hostTest('W-EXP-B：全部目标已证运行到期 → 全运行档文案＋逐目标行渲染', async () => {
  resetAgentBaselines();
  const rig = await buildRig('exp-b', [{ id: 'at-expb-agent' }], {
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const outcome = await rig.waiter.execute(
      { wait_ms: 220, targets: [{ kind: 'agent', id: 'at-expb-agent' }] },
      rig.exec()
    );
    assert.equal(outcome.status, 'running', '到期运行口径');
    assert.ok(outcome.note.includes('every listed target is confirmed still executing'),
      '全运行档取键（不再无条件断言「targets are still running」旧文案）');
    assert.ok(!outcome.note.includes('Not every listed target'), '不落 mixed 档');
    const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    assert.match(rendered, /agent at-expb-agent: running/, '逐目标状态行镜像渲染');
    assert.equal((outcome.targets ?? []).length, 1, '结构化 targets 原样');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EXP-A：混合目标到期 → mixed 档＋分类计数串；逐目标行含 unknown（读取失败）限定', async () => {
  resetAgentBaselines();
  // stopped 行来自「静默翻 idle」：轮询间隔拉大到不被观察、也不触发 settled 出口，
  // 到期现读如实归「不再运行」段（idle/absent 在入口或轮询会触发 settled 出口，
  // 不能直接构造）；unknown 行与已证运行行并存照常挂起（RA-UNKNOWN-SUSPEND-B）。
  let silentIdle = false;
  const rig = await buildRig('exp-a', [{ id: 'at-expa-ok' }, { id: 'at-expa-throw' }, { id: 'at-expa-idle' }], {
    pollIntervalMs: 5000,
    agentsGet: (id) => {
      if (id === 'at-expa-throw') throw new Error('boom');
      if (id === 'at-expa-idle') return silentIdle ? { id, status: 'idle' } : { id, status: 'running' };
      return { id, status: 'running' };
    }
  });
  try {
    const pending = rig.waiter.execute(
      {
        wait_ms: 300,
        targets: [
          { kind: 'agent', id: 'at-expa-ok' },
          { kind: 'agent', id: 'at-expa-throw' },
          { kind: 'agent', id: 'at-expa-idle' }
        ]
      },
      rig.exec()
    );
    await sleep(120);
    silentIdle = true;
    const outcome = await pending;
    assert.equal(outcome.status, 'running', '到期运行口径（有已证执行目标）');
    assert.ok(outcome.note.includes('Not every listed target is confirmed still executing'), 'mixed 档取键');
    assert.ok(outcome.note.includes('1 still executing, 1 no longer running, 1 unconfirmed'),
      '分类计数串按段序组合（执行／不再运行／未证实）');
    const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    assert.match(rendered, /agent at-expa-ok: running/, '运行行原词');
    assert.match(rendered, /agent at-expa-throw: unknown \(read failed\)/, 'unknown 行带读取失败行内限定');
    assert.match(rendered, /agent at-expa-idle: idle/, '静默翻转行原词（不再运行段）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EXP-C：入口已证运行、中途全部翻转未证实 → none 档＋未证实计数（不冒称仍在运行）', async () => {
  resetAgentBaselines();
  let readFails = false;
  const rig = await buildRig('exp-c', [{ id: 'at-expc-agent' }], {
    pollIntervalMs: 80,
    agentsGet: (id) => { if (readFails) throw new Error('boom'); return { id, status: 'running' }; }
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 300, targets: [{ kind: 'agent', id: 'at-expc-agent' }] },
      rig.exec()
    );
    await sleep(110);
    readFails = true;
    const outcome = await pending;
    assert.equal(outcome.status, 'running', '到期口径不变');
    assert.ok(outcome.note.includes('no listed target is confirmed still executing'), 'none 档取键');
    assert.ok(outcome.note.includes('1 unconfirmed'), '计数串只含未证实段');
    const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    assert.match(rendered, /agent at-expc-agent: unknown \(read failed\)/, '行内如实标注');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EXP-C2：作业目标快照 stopping（非终态）→ 档位归仍在执行、零等待行原词透传', async () => {
  // 档位归属直测（stopping 不在词表枚举里、又必须归仍在执行——装置无法让真注册表
  // 产出 stopping，jobsList 整替会丢服务原型方法、无法武装作业目标等待，故档位
  // 经导出函数直测；行级原词与结构化透传经零等待路径断言）。
  assert.equal(budgetTierKey([{ kind: 'job', id: 'j1', status: 'stopping' }]), 'wait.budgetTargets',
    'stopping＝非终态已证状态：归仍在执行（全运行档），不落 none 给「不再运行」指引');
  assert.equal(budgetTierKey([
    { kind: 'job', id: 'j1', status: 'stopping' },
    { kind: 'agent', id: 'a1', status: 'idle' }
  ]), 'wait.budgetTargetsMixed', 'stopping 与不再运行并存 → mixed');
  assert.equal(budgetTierKey([{ kind: 'job', id: 'j1', status: 'completed' }]), 'wait.budgetTargetsNone',
    '全已结束 → none');
  const rig = await buildRig('exp-c2', [], {
    jobsList: () => [{ id: 'at-expc2-job', status: 'stopping', startedAt: 0 }]
  });
  try {
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'at-expc2-job' }] },
      rig.exec()
    );
    assert.ok((outcome.targets ?? []).some((row) => row.id === 'at-expc2-job' && row.status === 'stopping'),
      '结构化行原样透传 stopping');
    const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    assert.match(rendered, /job at-expc2-job: stopping/, '可见行状态词原样（不译不换）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EXP-D：零等待主出口携带 targets → 渲染含逐目标状态行＋改写后 zeroWaitTargets 文案（不冒称满足）', async () => {
  resetAgentBaselines();
  const rig = await buildRig('exp-d', [{ id: 'at-expd-agent' }], {
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'at-expd-agent' }] },
      rig.exec()
    );
    assert.equal(outcome.status, 'running', '零等待主出口运行口径');
    assert.ok(outcome.note.includes('Zero-wait check only: no target condition met yet'),
      '改写后 zeroWaitTargets 文案在场（逐目标已证状态列于下方）');
    const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    assert.match(rendered, /agent at-expd-agent: running/, '零等待出口同样渲染逐目标状态行（render 单点）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EXP-E：目标数超上限（10＞8）→ 渲染至多 8 行＋汇总行；结构化 targets 完整', async () => {
  resetAgentBaselines();
  const rows = Array.from({ length: 10 }, (_unused, index) => ({ id: `at-expe-${index}` }));
  const rig = await buildRig('exp-e', rows, {
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const outcome = await rig.waiter.execute(
      { wait_ms: 200, targets: rows.map(({ id }) => ({ kind: 'agent', id })) },
      rig.exec()
    );
    assert.equal((outcome.targets ?? []).length, 10, '结构化 targets 完整 10 行（不受渲染上限影响）');
    const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    const lineCount = rows.filter(({ id }) => rendered.includes(`agent ${id}: running`)).length;
    assert.equal(lineCount, 8, `渲染逐目标行恰为上限 8 行（实渲染 ${String(lineCount)} 行）`);
    assert.match(rendered, /…and 2 more targets \(2 still executing\)/, '超限只保留计数汇总行（溢出行计数串）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-EXP-F：插话出口携带 targets → 渲染含逐目标状态行（render 单点改动的非到期出口覆盖锚）', async () => {
  resetAgentBaselines();
  const rig = await buildRig('exp-f', [{ id: 'at-expf-agent' }], {
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    rig.parent.inbox.nextStep.push(inboxPayload({
      agent: rig.parent, sourceKind: 'user', form: 'message',
      summary: 'user interjects', target: 'next-step'
    }));
    const outcome = await rig.waiter.execute(
      { wait_ms: 500, targets: [{ kind: 'agent', id: 'at-expf-agent' }] },
      rig.exec()
    );
    assert.equal(outcome.status, 'interrupted', '先到 user 插话出口');
    const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    assert.match(rendered, /agent at-expf-agent: running/, '插话出口同样渲染逐目标状态行（取消／changed／settled 同机制）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-TIME-A：资格清单悬置 → 与总截止竞速，周期内交回 unconfirmed（不无界阻塞）', async () => {
  const rig = await buildRig('hang-list', [], {
    listChildren: () => new Promise(() => {})
  });
  try {
    const started = Date.now();
    const result = await rig.waiter.execute({ wait_ms: 300 }, rig.exec());
    const wall = Date.now() - started;
    assert.equal(result.status, 'unconfirmed', '清单挂起：按未证实档交回，不是无界挂死');
    assert.ok(wall < 1500, '受预算约束返回（WAIT-TIME-01 同缺陷类在新路径不复发）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-TIME-B：资格清单悬置期间取消 → cancelled 出口及时切断', async () => {
  const rig = await buildRig('hang-cancel', [], {
    listChildren: () => new Promise(() => {})
  });
  try {
    const controller = new AbortController();
    const pending = rig.waiter.execute({ wait_ms: 5000 }, { agent: rig.parent, signal: controller.signal });
    setTimeout(() => controller.abort(new Error('tool call aborted')), 150);
    const result = await pending;
    assert.equal(result.status, 'cancelled', '取消切断悬置清单（资格检查不吞取消）');
    assert.ok(result.waited_ms < 2000, '及时交回');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-TIME-C：目标屏障悬置 → 周期内交回 unconfirmed，不无界阻塞入口校验', async () => {
  const rig = await buildRig('hang-barrier', [], {
    listChildren: () => new Promise(() => {})
  });
  try {
    const started = Date.now();
    const result = await rig.waiter.execute(
      { wait_ms: 300, targets: [{ kind: 'agent', id: 'at-child-ghost-live' }] }, rig.exec()
    );
    const wall = Date.now() - started;
    assert.equal(result.status, 'unconfirmed', '屏障挂起：未证实档交回');
    assert.ok(wall < 1500, '受预算约束（入口校验不被悬置查询卡死）');
  } finally {
    await rig.dispose();
  }
});

// ── W-UNPROVEN-EXIT（验收 F02／CORE-AB-02；设计 §3.2.6 已证状态
//    的资格前提）────────────────────────────────────────────────────────
// 关系查询挂起时被插话／取消切断的出口，未证关系目标一律 unknown：注册表
// running 只证明该 id 当前驻留且驱动在跑，不证明它与本主体的等待关系成立。
// 未确认集合独立于出口类型——先到的控制信号只结束等待，不放行注册表现值
// 读取。修前红＝屏障被切断的出口直接读全局注册表、未证目标被报 running。

hostTest('W-UNPROVEN-EXIT：关系查询挂起时取消切断——未证关系目标标 unknown，不因注册表恰报 running 改标', async () => {
  resetAgentBaselines();
  const rig = await buildRig('unproven-cancel', [], {
    listChildren: () => new Promise(() => {}),
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const controller = new AbortController();
    const pending = rig.waiter.execute(
      { wait_ms: 5000, targets: [{ kind: 'agent', id: 'at-unproven-a' }] },
      { agent: rig.parent, signal: controller.signal }
    );
    setTimeout(() => controller.abort(new Error('tool call aborted')), 150);
    const result = await pending;
    assert.equal(result.status, 'cancelled', '前置：取消切断挂起的关系查询（W-TIME-B 同款时序）');
    const row = (result.targets ?? []).find((target) => target.id === 'at-unproven-a');
    assert.ok(row !== undefined, 'cancelled 出口附 targets 行（不因切断丢弃观察）');
    assert.equal(row.status, 'unknown',
      '未证关系目标标 unknown——注册表对任意 id 报 running 也不冒充已证观察（修前红＝running）');
    const rendered = rig.waiter.output.render(undefined, result).map((part) => part.text).join('\n');
    assert.match(rendered, /agent at-unproven-a: unknown/, '模型可见文本同判 unknown（render 镜像）');
    assert.doesNotMatch(rendered, /agent at-unproven-a: running/, '不渲染未证 running 行');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-UNPROVEN-EXIT②：关系查询挂起时插话切断——interrupted 出口同判 unknown（集合独立于出口类型）', async () => {
  resetAgentBaselines();
  const rig = await buildRig('unproven-interrupt', [], {
    listChildren: () => new Promise(() => {}),
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 5000, targets: [{ kind: 'agent', id: 'at-unproven-b' }] },
      rig.exec()
    );
    // 屏障查询在途（listChildren 永不结算）时经真实事件总线发用户插话——
    // watchWakeSignal 只认 agent/inbox/inserted 事件，预先入箱不构成唤醒。
    const payload = inboxPayload({
      agent: rig.parent, sourceKind: 'user', form: 'message',
      summary: 'user interjects', text: 'stop and report', target: 'next-step'
    });
    setTimeout(() => {
      rig.parent.inbox.nextStep.push(payload);
      rig.ctx.emit('agent/inbox/inserted', payload);
    }, 120);
    const outcome = await pending;
    assert.equal(outcome.status, 'interrupted', '前置：屏障在途窗口内先到用户插话切断校验');
    const row = (outcome.targets ?? []).find((target) => target.id === 'at-unproven-b');
    assert.ok(row !== undefined, 'interrupted 出口附 targets 行');
    assert.equal(row.status, 'unknown',
      '插话出口同判 unknown——控制信号不放行注册表现值读取（修前红＝running）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-SETTLED-A：已报告静止目标再次等待 → 立即返回「维持静止」，不挂起', async () => {
  const rig = await buildRig('quiet', [{ id: 'at-child-quiet' }], {
    agentsGet: (id) => ({ id, status: 'idle' })
  });
  try {
    const target = { kind: 'agent', id: 'at-child-quiet' };
    const first = await rig.waiter.execute({ wait_ms: 400, targets: [target] }, rig.exec());
    assert.equal(first.status, 'settled', '首次观察静止：停止态返回一次（stop-once）');
    const started = Date.now();
    const again = await rig.waiter.execute({ wait_ms: 400, targets: [target] }, rig.exec());
    const wall = Date.now() - started;
    assert.equal(again.status, 'settled', '维持静止目标不取得挂起资格（WAIT-AGENT-02）');
    assert.ok(wall < 300, '立即返回（挂起等翻转是缺陷形态）');
    assert.match(again.note, /维持上次报告的停止态|remain settled as last reported/,
      '说明目标维持已确认静止');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-SETTLED-B：静止子代理＋运行中作业的混合等待 → 轮询周期不截断，作业结算交回', async () => {
  const rig = await buildRig('mix', [{ id: 'at-child-quiet2' }], {
    agentsGet: (id) => ({ id, status: 'idle' }),
    pollIntervalMs: 80
  });
  try {
    // 建立静止基准（首次 stop-once），此后轮询周期看到的静止是「维持」。
    const target = { kind: 'agent', id: 'at-child-quiet2' };
    await rig.waiter.execute({ wait_ms: 100, targets: [target] }, rig.exec());
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(wf.status, 'running');
    const pending = rig.waiter.execute(
      { wait_ms: 4000, targets: [target, { kind: 'job', id: wf.job_id }] }, rig.exec()
    );
    // 静止周期（~80ms×多个周期）之后作业才结算：旧缺陷会在首个静止周期交回 settled。
    setTimeout(() => rig.finisher(), 500);
    const result = await pending;
    assert.equal(result.status, 'completed', '等待以作业终态交回，不被静止轮询周期截断');
    assert.ok(result.output.includes('AT_FINAL_PAYLOAD'), '作业正文随终态交付');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-READ-A：宿主读取失败 → 失败态可见可重试，正文恰一次交付', async () => {
  const rig = await buildRig('read-fail');
  try {
    const jobId = rig.ctx.jobs.start({
      kind: 'at-r57-cmd', label: 'read fail probe', owner: rig.parent.id,
      run(job) {
        job.append('RECOVERABLE-PAYLOAD\n');
        return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'exit code: 0' }) };
      }
    });
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    // 装置内点状故障：终态后的首次读取抛错（readFailed 置位、不置交付事实）。
    const realRead = rig.ctx.jobs.read.bind(rig.ctx.jobs);
    let failNext = true;
    rig.ctx.jobs.read = (...args) => {
      if (failNext) throw new Error('registry read exploded');
      return realRead(...args);
    };
    const failed = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(failed.status, 'completed', '终态事实照常返回');
    assert.match(failed.output, /读取失败|read failed/i, '读取失败≠空输出：失败标记与重试出路在场');
    assert.ok(!failed.output.includes('RECOVERABLE-PAYLOAD'), '失败当次不交付正文');
    // 故障排除后重试：正文恰好交付一次。
    failNext = false;
    const recovered = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.ok(recovered.output.includes('RECOVERABLE-PAYLOAD'), '失败未置交付事实：正文可重试取得');
    const third = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(third.output, '', '重试后不重复（恰一次）');
    rig.ctx.jobs.read = realRead;
  } finally {
    await rig.dispose();
  }
});

hostTest('WI-01：运行中增量读取失败不静默——零等待注记失败与重试出路，恢复后未消费增量完整交付（WAIT-INCREMENT-01）', async () => {
  const rig = await buildRig('inc-read-fail');
  try {
    // 运行中作业（done 悬置，测试收尾再结算以便 disposeAll 不挂）：先产出一段
    // 未消费增量，供「失败当次不交付、恢复后完整到达」两侧对照。
    let finishLive;
    const jobId = rig.ctx.jobs.start({
      kind: 'at-r57-cmd', label: 'live incremental read fail', owner: rig.parent.id,
      run(job) {
        job.append('LIVE-INCREMENT\n');
        return {
          cancel() { finishLive({ status: 'completed', detail: 'exit code: 0' }); },
          done: new Promise((resolve) => { finishLive = resolve; })
        };
      }
    });
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    // 装置内点状故障：运行中的增量读取抛错（修前缺陷形态＝静默 null，模型侧
    // 只见空增量，不能区分「无输出」与「读取失败」）。
    const realRead = rig.ctx.jobs.read.bind(rig.ctx.jobs);
    let failNext = true;
    rig.ctx.jobs.read = (...args) => {
      if (failNext) throw new Error('incremental read exploded');
      return realRead(...args);
    };
    const failed = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec());
    const failedItem = (failed.outputs ?? []).find((item) => item.job_id === jobId);
    assert.ok(failedItem !== undefined, '失败对象在场：该作业条目随零等待批次交付');
    assert.match(String(failedItem?.note ?? ''), /读取失败|read failed/i,
      '运行中读取失败必须显式注记（携带重试出路），不是空增量');
    assert.equal(failedItem?.text ?? undefined, '',
      '失败当次不交付正文（未消费增量留待恢复后交付）');
    assert.match(String(failedItem?.status_line ?? ''), /仍在运行|still running/i,
      '三要素之「状态行」：失败条目如实报告作业仍在运行（不冒充终态、不改写结局）');
    // 故障排除后零等待重试：游标未被失败消费，未消费增量完整到达且不再注记失败。
    failNext = false;
    const recovered = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec());
    const recoveredItem = (recovered.outputs ?? []).find((item) => item.job_id === jobId);
    assert.ok(String(recoveredItem?.text ?? '').includes('LIVE-INCREMENT'),
      '读取恢复后未消费增量完整交付');
    assert.ok(!/读取失败|read failed/i.test(String(recoveredItem?.note ?? '')),
      '恢复后不再注记失败（读取成功即翻回失败态）');
    rig.ctx.jobs.read = realRead;
    finishLive({ status: 'completed', detail: 'exit code: 0' });
  } finally {
    await rig.dispose();
  }
});

hostTest('W-READY-A：入口已就绪的续段 → 无目标等待不挂起，直接汇集交付（readyCollect）', async () => {
  const rig = await buildRig('ready', [], { maxResultChars: 40 });
  try {
    const jobId = rig.ctx.jobs.start({
      kind: 'at-r57-cmd', label: 'long body', owner: rig.parent.id,
      run(job) {
        job.append(`HEAD-9-CHARS${'y'.repeat(160)}TAIL-10\n`);
        return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'exit code: 0' }) };
      }
    });
    const first = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(first.status, 'completed');
    assert.equal(first.truncated, true, '前置：首访按 40 份额截断（partial 事实，中段留缓冲）');
    // 无目标正等待：入口汇集就绪续段，不进入资格检查挂起。第二次调用是跨步骤
    // 的新调用（§2.6）——先发步边界证据关批，汇集批取全额预算（无证据时续段
    // 仍会因旧批余量为零而延后＝修前红）。
    rig.firePreStep();
    const started = Date.now();
    const again = await rig.waiter.execute({ wait_ms: 300 }, rig.exec());
    const wall = Date.now() - started;
    assert.equal(again.status, 'message', '就绪内容优先于挂起（WAIT-READY-01）');
    assert.ok(again.outputs.some((item) => item.job_id === jobId && item.text.length > 0),
      '续段条目随批交回');
    assert.ok(again.output === '' || again.output === undefined, '无目标出口正文只在批次条目里');
    assert.ok(wall < 250, '立即交付，不等满预算');
    assert.match(again.note, /已汇集就绪|collected at the wait entry/, '汇集说明在场');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-SHARE-A：两个并行直付共享同一份批次预算——后到者只取剩余份额', async () => {
  const rig = await buildRig('share', [], { maxResultChars: 400 });
  try {
    const args = (name) => ({
      script: 'return {proof:"AT_FINAL_PAYLOAD"}',
      meta: { name, description: 'parallel direct share' },
      yield_ms: 200
    });
    const first = rig.workflow.execute(args('share-a'), rig.exec());
    const second = rig.workflow.execute(args('share-b'), rig.exec());
    // 结算落在让出窗口内：两次首次等待都走直接结算（先到先拿份额）。
    rig.finisher(0, { blob: `A-${'a'.repeat(300)}` });
    rig.finisher(1, { blob: `B-${'b'.repeat(300)}` });
    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1.status, 'completed');
    assert.equal(r2.status, 'completed');
    const bodyOf = (result, marker) => {
      const index = result.indexOf(marker);
      return index === -1 ? 0 : result.length - index;
    };
    const b1 = bodyOf(r1.result, 'A-');
    const b2 = bodyOf(r2.result, 'B-');
    // 先到者预留整份份额拿满正文；后到者在预留窗口内份额为零——整条延后
    //（正文进缓冲，续段可领取），同「剩余为零整条延后」同款语义。
    const fullCount = [b1, b2].filter((b) => b >= 300).length;
    assert.equal(fullCount, 1, '恰一个直付拿满正文（先分配再构造，共享同一份预算）');
    assert.ok(b1 + b2 <= 460, '两次直付合计不超过一份生效预算（标注行容差内）');
    const starved = b1 === 0 ? r1 : r2;
    assert.equal(starved.truncated, true, '份额耗尽的后到直付如实标注截断（正文延后）');
    // 被延后正文经 wait_ms=0 续段领取恢复（partial 事实，9.3.2 裁剪恢复）。
    const ids = rig.ctx.jobs.list(rig.parent.id).map((row) => row.id);
    const { ledger } = await import('../lib/delivery.js');
    const resumes = [];
    for (const id of ids) {
      resumes.push(await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id }] }, rig.exec()));
    }
    // 后到者正文不因份额耗尽丢失：账本缓冲有续段，或已由另一载体（完成消息）
    // 投出——两载体合计仍不超一份预算。
    const messageBodies = [...rig.followups, ...rig.injections]
      .map((m) => m.content.map((p) => p.text ?? '').join('')).join('\n');
    const resumedBodies = resumes.map((r) => `${r.output ?? ''}${JSON.stringify(r.outputs ?? [])}`).join('\n');
    const ledgerBodies = ids.map((id) => ledger.jobs.get(id)?.buffer ?? '').join('');
    assert.ok(
      messageBodies.includes('a'.repeat(5)) || messageBodies.includes('b'.repeat(5))
      || resumedBodies.includes('a'.repeat(5)) || resumedBodies.includes('b'.repeat(5))
      || ledgerBodies.includes('a'.repeat(5)) || ledgerBodies.includes('b'.repeat(5)),
      '被延后的正文经完成消息载体、续段领取或账本缓冲之一可恢复（不永久丢失）'
    );
  } finally {
    await rig.dispose();
  }
});

hostTest('W-WAKE-A：有目标等待不以迟到作答提前结束（作答留宿主收件箱）', async () => {
  const rig = await buildRig('late-target', [{ id: 'at-child-live3' }]);
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(wf.status, 'running');
    const pending = rig.waiter.execute(
      { wait_ms: 400, targets: [{ kind: 'job', id: wf.job_id }] }, rig.exec()
    );
    // 等待开始后经真实插件事件投递迟到作答（ask-takeover 通道；无目标等待
    // 才可被它唤醒——9.3.1）。直接改 inbox 数组既不触发事件也不进扫描，
    // 起不到激励作用（盲审计正）。
    setTimeout(() => {
      rig.ctx.emit(LATE_ANSWER_EVENT, {
        agentId: rig.parent.id, questionId: 'late-q', kind: 'answer', summary: 'late answer arrived'
      });
    }, 60);
    const result = await pending;
    assert.equal(result.status, 'running', '迟到作答不结束有目标等待：预算到期按目标仍在运行交回（被唤醒即失败）');
    assert.ok(result.waited_ms >= 350, '真实等到预算（被迟到作答唤醒即失败）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-READ-BUDGET（WAIT-READ-DEADLINE-01）：到期出口里同时完成的外来作业读取悬挂——按预算放行、注记列编号、原编号保留；读取完成后零等待按编号取到', async () => {
  const rig = await buildRig('read-budget', [], { pollIntervalMs: 20 });
  let releaseRead;
  const gate = new Promise((resolve) => { releaseRead = resolve; });
  const readCalls = [];
  // 建后在真注册表实例上包装 list／read（整替 `{...ctx.jobs}` 会丢原型上的
  // start 等方法——W-EXP-C2 注释）：真行 + 一条账本外已终态的外来行；外来行的
  // 读取悬挂（受控放行），其余转交原函数。
  const realList = rig.ctx.jobs.list.bind(rig.ctx.jobs);
  const realRead = rig.ctx.jobs.read.bind(rig.ctx.jobs);
  rig.ctx.jobs.list = (owner) => [...realList(owner), { id: 'ext-rb-slow', status: 'completed', exitCode: 0 }];
  rig.ctx.jobs.read = async (jobId, owner) => {
    readCalls.push(jobId);
    if (jobId === 'ext-rb-slow') { await gate; return { chunks: [{ channel: 'stdout', text: 'RB-BODY-外来正文' }] }; }
    return realRead(jobId, owner);
  };
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(wf.status, 'running');
    const startedAt = Date.now();
    const outcome = await rig.waiter.execute(
      { wait_ms: 200, targets: [{ kind: 'job', id: wf.job_id }] }, rig.exec()
    );
    const elapsed = Date.now() - startedAt;
    assert.equal(outcome.status, 'running', '到期按目标仍在运行交回');
    assert.ok(elapsed < 2000, `到期出口不被悬挂读取拖住（修前红：永久不返回）——实际 ${elapsed}ms`);
    assert.ok(readCalls.includes('ext-rb-slow'), '前置：外来行的读取确实发起');
    assert.ok(outcome.note.includes('ext-rb-slow'), `注记如实列出未读完的编号（修前红：无注记）NOTE=${outcome.note}`);
    assert.ok(outcome.note.includes('call async_wait(targets=[{kind:"job", id:"..."}], wait_ms=0) to read them'),
      '指路按编号零等待重查');
    assert.ok(outcome.targets.some((row) => row.kind === 'job' && row.id === wf.job_id && row.status === 'running'),
      '目标行仍在（不重跑原任务）');
    assert.equal((outcome.delivered ?? []).some((row) => row.job_id === 'ext-rb-slow'), false,
      '未读完的行不按空结果入批');

    // 读取完成后：正文不丢——无活等待时经完成消息进收件箱（带正文，不再按
    // 「0 chars」空壳投出）；随后按编号零等待读到已交付终态（不重跑）。点名
    // 已交付作业触发的恢复副本（RESULT-RECOVERY-01，自带「可能重复」标注）是
    // 既有设计，不计入本缺陷的重复判据。
    releaseRead();
    await sleep(60);
    const resumed = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-rb-slow' }] }, rig.exec()
    );
    assert.equal(resumed.status, 'completed', '读取完成后按编号零等待读到终态');
    const viaMessage = [...rig.followups, ...rig.injections]
      .filter((message) => JSON.stringify(message).includes('RB-BODY-外来正文')).length;
    assert.equal(viaMessage, 1,
      `正文经完成消息恰一次到达（修前红：在途条目按「0 chars」空壳投出并置事实，正文永久丢失）message=${viaMessage}`);
    assert.ok(![...rig.followups, ...rig.injections].some((message) => JSON.stringify(message).includes('completed (0 chars)')),
      '没有「0 chars」空壳完成消息');
    assert.ok(!String(resumed.note ?? '').includes('still being read'), '读完后不再出未读完注记');
  } finally {
    releaseRead();
    await rig.dispose();
  }
});

hostTest('W-READ-BUDGET-ZERO-SYNC（WAIT-READ-DEADLINE-01）：零等待多行同步慢读共用检查窗一个总预算——过截止不再发起新读，注记列未读编号', async () => {
  const busyWait = (ms) => { const until = Date.now() + ms; while (Date.now() < until) { /* 同步读：不可抢占 */ } };
  const rig = await buildRig('read-budget-zero-sync', [], { pollIntervalMs: 20 });
  const realList = rig.ctx.jobs.list.bind(rig.ctx.jobs);
  const realRead = rig.ctx.jobs.read.bind(rig.ctx.jobs);
  // 五个账本外已终态行：每次读取同步忙等 300 ms（rc.5 公开接口的同步形态）。
  // 每行各 1500 ms 的旧口径会把零等待拖过数秒；共用检查窗剩余则只允许前几行
  // 读完，超截止的行不再发起。
  const foreign = Array.from({ length: 5 }, (_, i) => ({
    id: `ext-rbz-${i}`, status: 'completed', exitCode: 0
  }));
  const foreignIds = new Set(foreign.map((row) => row.id));
  const foreignCalls = [];
  rig.ctx.jobs.list = (owner) => [...realList(owner), ...foreign];
  rig.ctx.jobs.read = (jobId, owner) => {
    if (foreignIds.has(jobId)) {
      foreignCalls.push(jobId);
      busyWait(300);
      return { chunks: [{ channel: 'stdout', text: `RBZ-BODY-${jobId}` }] };
    }
    return realRead(jobId, owner);
  };
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(wf.status, 'running');
    const startedAt = Date.now();
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: wf.job_id }] }, rig.exec()
    );
    const elapsed = Date.now() - startedAt;
    assert.equal(outcome.status, 'running');
    // 同步段不可抢占：总量上界＝检查窗＋至多一段同步读＋调度余量；旧每行
    // 1500 ms 口径在五行下会到 7 秒以上。
    assert.ok(elapsed < 2000, `零等待总耗时受共用检查窗约束（修前红：多行各 1500ms 叠加）——实际 ${elapsed}ms`);
    assert.ok(foreignCalls.length <= 4, `过截止不再发起新读（实际发起 ${foreignCalls.length} 行）`);
    const missed = foreign.map((row) => row.id).filter((id) => !foreignCalls.includes(id));
    assert.ok(missed.length > 0, '同步读占满预算后，剩余行未读');
    assert.ok(outcome.note.includes(missed[0]),
      `注记如实列出未读完的编号（实际注记 ${JSON.stringify(outcome.note)}）`);
    assert.ok(outcome.note.includes('call async_wait(targets=[{kind:"job", id:"..."}], wait_ms=0) to read them'),
      '指路按编号零等待重查');
    // 已读部分随批交付；未读行不按空结果混入。
    const deliveredIds = (outcome.delivered ?? []).map((row) => row.job_id);
    for (const id of foreignCalls) assert.ok(deliveredIds.includes(id), `已读行随批交付：${id}`);
    for (const id of missed) assert.ok(!deliveredIds.includes(id), `未读行不按空结果入批：${id}`);
  } finally {
    await rig.dispose();
  }
});

hostTest('W-READ-BUDGET-EXPIRE-SYNC（WAIT-READ-DEADLINE-01）：到期后多行同步慢读共用一段总预算——超预算行记编号、不叠成 N×预算', async () => {
  const busyWait = (ms) => { const until = Date.now() + ms; while (Date.now() < until) { /* 同步读：不可抢占 */ } };
  const rig = await buildRig('read-budget-expire-sync', [], { pollIntervalMs: 20 });
  const realList = rig.ctx.jobs.list.bind(rig.ctx.jobs);
  const realRead = rig.ctx.jobs.read.bind(rig.ctx.jobs);
  const foreign = Array.from({ length: 6 }, (_, i) => ({
    id: `ext-rbe-${i}`, status: 'completed', exitCode: 0
  }));
  const foreignIds = new Set(foreign.map((row) => row.id));
  const foreignCalls = [];
  rig.ctx.jobs.list = (owner) => [...realList(owner), ...foreign];
  rig.ctx.jobs.read = (jobId, owner) => {
    if (foreignIds.has(jobId)) {
      foreignCalls.push(jobId);
      busyWait(600);
      return { chunks: [{ channel: 'stdout', text: `RBE-BODY-${jobId}` }] };
    }
    return realRead(jobId, owner);
  };
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    const startedAt = Date.now();
    const outcome = await rig.waiter.execute(
      { wait_ms: 100, targets: [{ kind: 'job', id: wf.job_id }] }, rig.exec()
    );
    const elapsed = Date.now() - startedAt;
    assert.equal(outcome.status, 'running', '到期按目标仍在运行交回');
    assert.ok(elapsed < 100 + 1500 + 800,
      `到期读取共用一段 1500ms 总预算（加一段同步读不可抢占；修前红：六行各一份）——实际 ${elapsed}ms`);
    assert.ok(foreignCalls.length < foreign.length, `未读完全部行（发起 ${foreignCalls.length}／${foreign.length}）`);
    const missed = foreign.map((row) => row.id).filter((id) => !foreignCalls.includes(id));
    assert.ok(missed.length > 0);
    assert.ok(missed.every((id) => outcome.note.includes(id)),
      `注记列出全部未读完编号（实际 ${JSON.stringify(outcome.note)}）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('W-READ-BUDGET-CANCEL（WAIT-READ-DEADLINE-01）：取消出口不为出口读取另起新读——及时交回', async () => {
  const busyWait = (ms) => { const until = Date.now() + ms; while (Date.now() < until) { /* 同步读：不可抢占 */ } };
  const rig = await buildRig('read-budget-cancel', [], { pollIntervalMs: 20 });
  const realList = rig.ctx.jobs.list.bind(rig.ctx.jobs);
  const realRead = rig.ctx.jobs.read.bind(rig.ctx.jobs);
  const foreign = Array.from({ length: 3 }, (_, i) => ({
    id: `ext-rbc-${i}`, status: 'completed', exitCode: 0
  }));
  const foreignIds = new Set(foreign.map((row) => row.id));
  const foreignCalls = [];
  rig.ctx.jobs.list = (owner) => [...realList(owner), ...foreign];
  rig.ctx.jobs.read = (jobId, owner) => {
    if (foreignIds.has(jobId)) {
      foreignCalls.push(jobId);
      busyWait(400);
      return { chunks: [{ channel: 'stdout', text: `RBC-BODY-${jobId}` }] };
    }
    return realRead(jobId, owner);
  };
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('tool call aborted')), 100);
    const startedAt = Date.now();
    const outcome = await rig.waiter.execute(
      { wait_ms: 5000, targets: [{ kind: 'job', id: wf.job_id }] },
      { agent: rig.parent, signal: controller.signal }
    );
    const elapsed = Date.now() - startedAt;
    assert.equal(outcome.status, 'cancelled', '取消出口');
    assert.ok(elapsed < 800, `取消不等出口读取（修前红：被同步慢读拖住）——实际 ${elapsed}ms`);
    assert.equal(foreignCalls.length, 0, '取消出口不另起新读');
    assert.ok(foreign.every((row) => outcome.note.includes(row.id)),
      '取消出口逐条登记未读编号（设计 §2.1「逐行登记未读编号」）');
    assert.match(outcome.note, /async_wait|继续读取/, '注记指路按编号零等待重查');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-MIX-A：终态作业＋查无子代理的混合目标 → 全部资格校验先于终态读取（拒绝）', async () => {
  // RA-AGENT-RECHECK：查无先经三周期短暂不可见重查（10ms 轮询）再拒绝——
  // 判据不变：校验遍拒绝先于终态作业的读取交付。
  const rig = await buildRig('mix-order', [], { pollIntervalMs: 10 });
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    rig.finisher();
    const deadline = Date.now() + 2000;
    let settledView;
    while (Date.now() < deadline) {
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      settledView = rig.ctx.jobs.list(rig.parent.id).find((j) => j.id === wf.job_id);
      if (settledView?.status === 'completed') break;
    }
    assert.equal(settledView?.status, 'completed', '前置：作业已终态');
    await assert.rejects(
      rig.waiter.execute(
        { wait_ms: 300, targets: [{ kind: 'job', id: wf.job_id }, { kind: 'agent', id: 'at-child-nope' }] },
        rig.exec()
      ),
      (error) => /at-child-nope|not found|查无|unknown/i.test(String(error?.message ?? error)),
      '混合目标：查无子代理在校验遍拒绝，终态作业不被先行读取交付（校验先于返回）'
    );
  } finally {
    await rig.dispose();
  }
});

// ── W-MIX-B/C/D/E（§3.2.2/§3.2.4 校验先于返回——含先到结算通知出口的反例）────
// 装置为 wait 工具面的裁剪 rig（真 Context＋真 LocalJobRegistry；jobs.list／
// jobs.read 与 listChildren 经 options 受控覆盖并计数），与全工具 buildRig 分开。

/**
 * 组装只装 wait 工具面的被测环境（W-MIX 系列）：jobs.list／jobs.read 与
 * listChildren 可经 options 受控覆盖并计数。每装置整体复位模块级账本与跨调用
 * 登记（与 buildRig 同纪律）。
 */
async function buildWaitRig(label, childRows = [], options = {}) {
  resetDeliveryLedger();
  const base = new Context();
  const parent = {
    id: `at-mix-${label}-${Math.random().toString(36).slice(2, 8)}`,
    ctx: base,
    session: { append() {} },
    inbox: { nextStep: [], nextTurn: [] }
  };
  base.provide('agents', {
    // parent 是本主体；其余 id 默认 running，需要 idle／absent 形态的用例经
    // options.agentsGet 覆盖（注册表现读走 agentStatusOf）。
    get: (id) => (id === parent.id
      ? parent
      : (options.agentsGet === undefined ? { id, status: 'running' } : options.agentsGet(id)))
  });
  // 子代理目录：childRows 由调用方给（通知所有者必须在册）；options.listChildren
  // 可整替（抛错／计数用例）。
  base.provide('subagents', {
    listChildren: options.listChildren === undefined ? async () => childRows : options.listChildren,
    interrupt() {}
  });
  await base.plugin(LocalJobRegistry, {
    maxConcurrentJobsPerOwner: 10, retainBytes: 1048576, settledRetainBytes: 1048576, pumpPollMs: 10
  });
  const ctx = await new Promise((resolve) => {
    base.inject(['jobs', 'subagents'], async (c) => resolve(c));
  });
  const detach = ctx.jobs.attachController(`at-mix-${label}`);
  const adapter = {
    // options.jobsList／options.jobsRead＝受控外来行与受控读取（W-MIX-E 的终态
    // 作业行与查询计数经此注入）；其余服务仍走真注册表。
    jobs: (options.jobsList === undefined && options.jobsRead === undefined)
      ? ctx.jobs
      : {
          ...ctx.jobs,
          ...(options.jobsList === undefined ? {} : { list: options.jobsList }),
          ...(options.jobsRead === undefined ? {} : { read: options.jobsRead })
        },
    subagents: ctx.subagents,
    agents: ctx.agents,
    on: (...args) => ctx.on(...args),
    get: () => undefined,
    logger: { info() {}, warn() {} },
    timer: {
      timeout: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
      interval: (fn, ms) => { const timer = setInterval(fn, ms); return () => clearInterval(timer); }
    }
  };
  const config = resolveConfig({
    toolName: 'async_wait',
    // 装置显式下限：正等待用例的小额 wait_ms 不吃出厂下限 20000 的夹紧。
    minWaitMs: 1,
    ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs })
  });
  const waiter = checkedTool(createWaitTool(adapter, config));
  const exec = () => ({ agent: parent, signal: new AbortController().signal });
  return {
    ctx,
    parent,
    waiter,
    exec,
    dispose: async () => { await ctx.jobs.disposeAll(); detach(); }
  };
}

/** 注入一条未领取结算通知（W-GATE-E 同款形态），返回消息 id 供「未被消费」断言。 */
const seedNotice = (rig, agentId) => {
  const { message } = inboxPayload({
    agent: rig.parent, sourceKind: 'subagent-settled', form: 'notice',
    summary: 'child settled', senderSessionId: agentId, target: 'next-step'
  });
  return message.id;
};

/** 通知仍在 next-step 且未被领取（同一条消息、无新增）。 */
const noticeIntact = (rig, noticeId) => rig.parent.inbox.nextStep.length === 1
  && rig.parent.inbox.nextStep[0]?.id === noticeId;

hostTest('W-MIX-B：通知在场＋未知作业目标 → 零等待整次可读拒绝（unknownJob），通知留在收件箱未被消费', async () => {
  resetAgentBaselines();
  const rig = await buildWaitRig('b', [{ id: 'at-mix-b-child', label: '通知所有者', activity: 'idle' }], {
    agentsGet: (id) => ({ id, status: 'idle' })
  });
  try {
    const noticeId = seedNotice(rig, 'at-mix-b-child');
    await assert.rejects(
      rig.waiter.execute(
        {
          wait_ms: 0,
          targets: [{ kind: 'job', id: 'no-such-job' }, { kind: 'agent', id: 'at-mix-b-child' }]
        },
        rig.exec()
      ),
      (error) => String(error?.message ?? error).includes(
        t('en', 'error.unknownJob', { jobId: 'no-such-job' })
      ),
      '校验先于通知出口：未知作业使整次调用可读拒绝，不因结算通知在场交回 settled'
    );
    assert.ok(noticeIntact(rig, noticeId), '拒绝不消费通知：next-step 仍是同一条结算通知');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-MIX-C：通知在场＋清单外子代理目标 → 整次可读拒绝（unknownAgent 附现有清单），通知未被消费', async () => {
  resetAgentBaselines();
  const childRows = [{ id: 'at-mix-c-child', label: '通知所有者', activity: 'idle' }];
  const rig = await buildWaitRig('c', childRows, { agentsGet: (id) => ({ id, status: 'idle' }) });
  try {
    const noticeId = seedNotice(rig, 'at-mix-c-child');
    const known = childRows.map((row) => describeEntry(row, 'en', t)).join('\n');
    await assert.rejects(
      rig.waiter.execute(
        {
          wait_ms: 0,
          targets: [{ kind: 'agent', id: 'at-mix-c-ghost' }, { kind: 'agent', id: 'at-mix-c-child' }]
        },
        rig.exec()
      ),
      (error) => String(error?.message ?? error).includes(t('en', 'error.unknownAgent', {
        agentId: 'at-mix-c-ghost',
        children: known
      })),
      '清单外子代理使整次调用可读拒绝，文案附现有子代理清单；通知所有者仍以通知为关系证据'
    );
    assert.ok(noticeIntact(rig, noticeId), '拒绝不消费通知：next-step 仍是同一条结算通知');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-MIX-D：通知在场＋清单读取失败 → 正等待整次可读拒绝（listingUnavailable），通知未被消费', async () => {
  resetAgentBaselines();
  const rig = await buildWaitRig('d', [], {
    listChildren: () => Promise.reject(new Error('directory down')),
    agentsGet: (id) => ({ id, status: 'idle' })
  });
  try {
    const noticeId = seedNotice(rig, 'at-mix-d-child');
    await assert.rejects(
      rig.waiter.execute(
        {
          wait_ms: 300,
          targets: [{ kind: 'agent', id: 'at-mix-d-barrier' }, { kind: 'agent', id: 'at-mix-d-child' }]
        },
        rig.exec()
      ),
      (error) => String(error?.message ?? error).includes(t('en', 'error.listingUnavailable')),
      '未命中通知的目标屏障查询失败：正等待按 listingUnavailable 整次拒绝，不因通知在场交回 settled'
    );
    assert.ok(noticeIntact(rig, noticeId), '拒绝不消费通知：next-step 仍是同一条结算通知');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-MIX-E：同形拒绝后合法混合零等待正常出口（settled／changed 两形态）——通知命中目标 listChildren 0 次，普通合法目标共享查询恰一次', async () => {
  resetAgentBaselines();
  {
    // ① 同形拒绝（通知＋未知作业）→ ② 纯合法混合（终态作业＋通知命中的子代理），
    // 同一装置连续执行：拒绝不消费通知、不残留状态，下一次调用正常出口。
    const jobId = 'at-mix-e-job';
    let listCalls = 0;
    let childCalls = 0;
    const rig = await buildWaitRig('e-idle', [{ id: 'at-mix-e-child', label: '通知所有者', activity: 'idle' }], {
      agentsGet: (id) => ({ id, status: 'idle' }),
      jobsList: () => { listCalls += 1; return [{ id: jobId, status: 'completed' }]; },
      jobsRead: async () => ({ chunks: [] }),
      listChildren: async () => {
        childCalls += 1;
        return [{ id: 'at-mix-e-child', label: '通知所有者', activity: 'idle' }];
      }
    });
    try {
      const noticeId = seedNotice(rig, 'at-mix-e-child');
      const listBeforeReject = listCalls;
      await assert.rejects(
        rig.waiter.execute(
          {
            wait_ms: 0,
            targets: [{ kind: 'job', id: 'at-mix-e-ghost' }, { kind: 'agent', id: 'at-mix-e-child' }]
          },
          rig.exec()
        ),
        (error) => String(error?.message ?? error).includes(
          t('en', 'error.unknownJob', { jobId: 'at-mix-e-ghost' })
        ),
        '① 同形拒绝：未知作业在校验遍整次拒绝'
      );
      assert.ok(noticeIntact(rig, noticeId), '① 拒绝不消费通知');
      assert.equal(listCalls - listBeforeReject, 1, '① 拒绝路径也只取入口共享快照一次');

      const listBeforeOk = listCalls;
      const settled = await rig.waiter.execute(
        {
          wait_ms: 0,
          targets: [{ kind: 'job', id: jobId }, { kind: 'agent', id: 'at-mix-e-child' }]
        },
        rig.exec()
      );
      assert.equal(settled.status, 'settled', '② 注册表现读 idle：通知按现行 settled 交付');
      assert.equal(settled.agent_id, 'at-mix-e-child', '② 出口指向通知命中的目标');
      assert.ok(settled.note.includes(t('en', 'via.noticePreexisting')), '② via.noticePreexisting 文案在场');
      assert.ok(
        Array.isArray(settled.delivered)
          && settled.delivered.some((item) => item.job_id === jobId && item.status === 'completed'),
        '② 终态作业经对账并入本批（delivered 在场）'
      );
      assert.equal(listCalls - listBeforeOk, 1, `② 本次调用 jobs.list 恰一次（实得 ${String(listCalls - listBeforeOk)}）`);
      assert.equal(childCalls, 0, `② 全部子代理目标都通知命中：不为它发 listChildren（实得 ${String(childCalls)}）`);
    } finally {
      await rig.dispose();
    }
  }
  {
    // ② 变体：注册表现读 running——通知已到、静止未证实，按 changed 交付。
    let listCalls = 0;
    let childCalls = 0;
    const rig = await buildWaitRig('e-run', [{ id: 'at-mix-e-run-child', label: '通知所有者', activity: 'running' }], {
      agentsGet: (id) => ({ id, status: 'running' }),
      jobsList: () => { listCalls += 1; return [{ id: 'at-mix-e-run-job', status: 'completed' }]; },
      jobsRead: async () => ({ chunks: [] }),
      listChildren: async () => { childCalls += 1; return []; }
    });
    try {
      seedNotice(rig, 'at-mix-e-run-child');
      const changed = await rig.waiter.execute(
        {
          wait_ms: 0,
          targets: [{ kind: 'job', id: 'at-mix-e-run-job' }, { kind: 'agent', id: 'at-mix-e-run-child' }]
        },
        rig.exec()
      );
      assert.equal(changed.status, 'changed', '注册表现读 running：不作停止断言，按变化交回');
      assert.ok(changed.note.includes(t('en', 'wait.settleNoticeArrived')), 'settleNoticeArrived 文案在场');
      assert.equal(listCalls, 1, `本次调用 jobs.list 恰一次（实得 ${String(listCalls)}）`);
      assert.equal(childCalls, 0, `通知命中目标不发目录查询（实得 ${String(childCalls)}）`);
    } finally {
      await rig.dispose();
    }
  }
  {
    // ③ 对照：无通知命中的普通合法子代理目标在场 → 共享 listChildren 恰一次。
    let childCalls = 0;
    let listCalls = 0;
    const rig = await buildWaitRig('e-contrast', [
      { id: 'at-mix-e-other', label: '普通合法目标', activity: 'running' },
      { id: 'at-mix-e-contrast-child', label: '通知所有者', activity: 'idle' }
    ], {
      agentsGet: (id) => ({ id, status: 'idle' }),
      jobsList: () => { listCalls += 1; return []; },
      listChildren: async () => {
        childCalls += 1;
        return [
          { id: 'at-mix-e-other', label: '普通合法目标', activity: 'running' },
          { id: 'at-mix-e-contrast-child', label: '通知所有者', activity: 'idle' }
        ];
      }
    });
    try {
      seedNotice(rig, 'at-mix-e-contrast-child');
      const outcome = await rig.waiter.execute(
        {
          wait_ms: 0,
          targets: [
            { kind: 'agent', id: 'at-mix-e-other' },
            { kind: 'agent', id: 'at-mix-e-contrast-child' }
          ]
        },
        rig.exec()
      );
      assert.equal(outcome.status, 'settled', '前置：混合目标全部合法，通知出口正常交付');
      assert.equal(listCalls, 1, `零等待入口 jobs.list 恰一次（实得 ${String(listCalls)}）`);
      assert.equal(childCalls, 1, `无通知命中的目标经共享 listChildren 恰一次（实得 ${String(childCalls)}）`);
    } finally {
      await rig.dispose();
    }
  }
});

hostTest('W-MIX-F：清单外子代理＋正等待——纠错清单竞速窗口内到达的目标消息不切断校验（unknownAgent 整次拒绝、消息不被消费）', async () => {
  resetAgentBaselines();
  // §3.2.2「校验期间只有工具取消与用户插话切断」的竞速窗口反例：正等待下
  // 目录已证查无（三周期重查后 entry＝null，RA-AGENT-RECHECK）、纠错清单查询
  // 进行中时，目标消息恰好到达——修前该唤醒置 barrierWake 并按 sender 命中提前
  // 返回 changed，越过本应抛出的 unknownAgent 整次拒绝（D13 同类残留）；修后
  // （WAIT-STEER-PREP-01 双信号）纠错竞速只挂用户插话信号，通知不进竞速也不
  // 消费任何信号，查无事实照常判定成立（查询持续挂起时由总截止终结），消息
  // 留收件箱未被消费。装置：listChildren 第 1–3 次调用（屏障三周期）返回空
  // （证查无），第 4 次（纠错清单）挂起受控（竞速窗口），期间注入目标消息并
  // 真实发 `agent/inbox/inserted` 事件；20ms 轮询使三周期在注入前完成。
  let childCalls = 0;
  let releaseKnown;
  const gate = new Promise((resolve) => { releaseKnown = resolve; });
  const rig = await buildWaitRig('f', [], {
    pollIntervalMs: 20,
    listChildren: () => {
      childCalls += 1;
      if (childCalls === 4) return gate.then(() => []);
      return Promise.resolve([]);
    },
    agentsGet: (id) => ({ id, status: 'idle' })
  });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      { wait_ms: 1100, targets: [{ kind: 'agent', id: 'at-mix-f-ghost' }] },
      rig.exec()
    );
    await sleep(150); // 屏障三周期（≈60ms）已过，纠错清单（第 4 次调用）竞速中
    assert.ok(childCalls >= 4, `前置：纠错清单确实进入竞速（listChildren ≥4 次，实得 ${String(childCalls)} 次）`);
    const { message } = inboxPayload({
      agent: rig.parent, sourceKind: 'subagent-settled', form: 'notice',
      summary: 'ghost message during race', senderSessionId: 'at-mix-f-ghost', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message });
    await assert.rejects(
      pending,
      (error) => String(error?.message ?? error).includes('at-mix-f-ghost')
        && /unknown|not found|查无/i.test(String(error?.message ?? error)),
      '竞速窗口内的目标消息不切断校验：清单外子代理仍整次可读拒绝（unknownAgent）'
    );
    const wall = Date.now() - started;
    assert.ok(wall >= 1000, `挂起的纠错查询由总截止终结（等待预算 1100ms 耗尽才拒绝，实耗 ${String(wall)} ms）——通知不得提前切断它`);
    assert.ok(
      rig.parent.inbox.nextStep.length === 1
        && rig.parent.inbox.nextStep[0]?.id === message.id,
      '拒绝不消费消息：next-step 仍是同一条目标消息'
    );
    assert.equal(childCalls, 4,
      `通知不进纠错竞速（用户档成员）：同一在途查询跨周期重等，无「唤醒后重发」的第 5 次查询（实得 ${String(childCalls)}）`);
  } finally {
    releaseKnown();
    await rig.dispose();
  }
});

// ═════════════════════════════════════════════════════════════════════
// WAIT-OBSERVE-01／WAIT-SETTLE-GATE-01／W-SPIN（r13 四项修正的受控装置）。
//
// 装置纪律：激励一律走真实通道——子代理状态经注册表替身的真实读取路径
// （`agents.get`，`agentStatusOf` 现读），停止信号经真实 `agent/status` 事件与
// 真实 inbox 投递（`ctx.emit`），作业结算经真 `LocalJobRegistry`；断言锚经
// `t('en', key)` 取运行时文案（变体断言：只断 status 的恒真断言无效）。
// ═════════════════════════════════════════════════════════════════════
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

hostTest('W-OBSERVE-A：无目标挂起中子代理静默转 idle（无消息无通知）→周期复查 ≤pollIntervalMs+容差内按 no-work 交回、note=workConcluded、未耗尽预算', async () => {
  resetAgentBaselines();
  let childStatus = 'running';
  const rig = await buildRig('obs-a', [{ id: 'at-obs-child' }], {
    agentsGet: (id) => ({ id, status: childStatus })
  });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute({ wait_ms: 2000 }, rig.exec());
    await sleep(150);              // 入口资格检查完成、挂起开始（首个周期 500 ms 未到）
    childStatus = 'idle';          // 子代理静默转 idle：无消息、无通知
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'no-work', '复查确认无工作：及时交回（耗尽预算是旧缺陷形态）');
    assert.ok(wall < 1600, `复查在周期内交回（pollIntervalMs=500＋容差；实耗 ${String(wall)} ms）`);
    assert.ok(outcome.waited_ms < 2000, 'waited_ms 为全程实际时长且未耗尽预算');
    assert.ok(outcome.note.includes(t('en', 'wait.workConcluded')), 'note 用 workConcluded 新键');
    assert.ok(!outcome.note.includes(t('en', 'wait.noWork')), '不是入口 no-work 键（两键不得混用）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-OBSERVE-B：复查节奏跟随 pollIntervalMs（间隔调大后时延随之）；全程上界仍 有效wait_ms+300ms', async () => {
  resetAgentBaselines();
  const runOnce = async (label, pollIntervalMs) => {
    let childStatus = 'running';
    const rig = await buildRig(label, [{ id: `${label}-child` }], {
      pollIntervalMs,
      agentsGet: (id) => ({ id, status: childStatus })
    });
    try {
      const started = Date.now();
      const pending = rig.waiter.execute({ wait_ms: 3000 }, rig.exec());
      await sleep(120);
      childStatus = 'idle';
      const outcome = await pending;
      return { wall: Date.now() - started, outcome };
    } finally {
      await rig.dispose();
    }
  };
  const fast = await runOnce('obs-b-fast', 100);
  const slow = await runOnce('obs-b-slow', 700);
  assert.equal(fast.outcome.status, 'no-work', '快周期：复查交回');
  assert.equal(slow.outcome.status, 'no-work', '慢周期：复查交回');
  assert.ok(fast.wall < 450, `快周期（100 ms）应近周期交回（实耗 ${String(fast.wall)} ms）`);
  assert.ok(slow.wall >= 600, `慢周期（700 ms）交回不早于首个周期（实耗 ${String(slow.wall)} ms）——节奏跟随 pollIntervalMs`);
  assert.ok(slow.wall <= 3300, '全程上界仍为有效 wait_ms＋300 ms');
});

hostTest('W-OBSERVE-C：复查周期在途时插话/取消先到→各自既有出口及时交回（竞速切断，不拖到周期结束）', async () => {
  resetAgentBaselines();
  const makeGateRig = async (label) => {
    let calls = 0;
    const gates = [];
    const rig = await buildRig(label, [{ id: `${label}-child` }], {
      pollIntervalMs: 300,
      // 首次调用＝入口资格检查（返回在册）；后续＝复查周期（挂起不答：宿主慢目录形态）。
      listChildren: () => new Promise((resolve) => {
        calls += 1;
        if (calls === 1) return resolve([{ id: `${label}-child` }]);
        gates.push(resolve);
      })
    });
    return { rig, gates };
  };
  {
    const { rig, gates } = await makeGateRig('obs-c-wake');
    try {
      const started = Date.now();
      const pending = rig.waiter.execute({ wait_ms: 5000 }, rig.exec());
      await sleep(450);            // 首个周期 300 ms 已发起、复查查询在途
      rig.ctx.emit('agent/inbox/inserted', inboxPayload({
        agent: rig.parent, sourceKind: 'user', text: 'steer during recheck', target: 'next-step'
      }));
      const outcome = await pending;
      assert.equal(outcome.status, 'interrupted', '复查在途的插话按 interrupted 及时交回');
      assert.ok(Date.now() - started < 2000, '及时（不被在途查询拖住）');
    } finally {
      for (const release of gates) release([]);
      await rig.dispose();
    }
  }
  {
    const { rig, gates } = await makeGateRig('obs-c-cancel');
    try {
      const controller = new AbortController();
      const started = Date.now();
      const pending = rig.waiter.execute(
        { wait_ms: 5000 },
        { agent: rig.parent, signal: controller.signal }
      );
      await sleep(450);
      controller.abort(new Error('tool call aborted'));
      const outcome = await pending;
      assert.equal(outcome.status, 'cancelled', '复查在途的取消按 cancelled 及时交回');
      assert.ok(Date.now() - started < 2000, '及时');
    } finally {
      for (const release of gates) release([]);
      await rig.dispose();
    }
  }
});

hostTest('W-OBSERVE-D：复查周期内 listChildren 挂起→不判无工作、续等不交回；恢复应答后照常按 no-work 交回', async () => {
  resetAgentBaselines();
  let calls = 0;
  const gates = [];
  const rig = await buildRig('obs-d', [{ id: 'at-obs-d-child' }], {
    pollIntervalMs: 250,
    listChildren: () => new Promise((resolve) => {
      calls += 1;
      if (calls === 1) return resolve([{ id: 'at-obs-d-child' }]);
      gates.push(resolve);
    })
  });
  try {
    const started = Date.now();
    let concluded = false;
    const pending = rig.waiter.execute({ wait_ms: 5000 }, rig.exec());
    pending.then(() => { concluded = true; }, () => { concluded = true; });
    await sleep(1200);             // 首个周期 250 ms 发起、查询挂起至今
    assert.equal(concluded, false, '查询挂起＝未证实：续等不交回（把挂起当无工作是缺陷形态）');
    assert.ok(gates.length >= 1, '复查周期确实发起过查询');
    for (const release of gates) release([]);   // 宿主目录恢复应答：清单空＝无运行中子代理
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'no-work', '恢复应答后照常交回（在途周期跳过防线不永久卡死）');
    assert.ok(wall < 1200 + 2500, `恢复后在周期内交回（实耗 ${String(wall)} ms）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('W-OBSERVE-E：账本在册作业运行期间——挂起窗口 listChildren 调用数=0（复查周期账本短路，零目录查询）', async () => {
  resetAgentBaselines();
  let listCalls = 0;
  const rig = await buildRig('obs-e', [{ id: 'at-obs-e-child' }], {
    pollIntervalMs: 100,
    listChildren: async () => { listCalls += 1; return [{ id: 'at-obs-e-child' }]; }
  });
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(wf.status, 'running', '前置：账本在册的运行中作业提供挂起资格');
    const outcome = await rig.waiter.execute({ wait_ms: 1200 }, rig.exec());
    assert.equal(outcome.status, 'budget', '作业仍在跑：挂起到预算（复查周期全部短路续等）');
    assert.equal(listCalls, 0, '账本在册非终态作业使入口检查与每周期复查都同步短路——零目录查询');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-OBSERVE-F：复查确认资格消失时账本就绪内容随 no-work 出口顺带交付（delivered 在场）', async () => {
  resetAgentBaselines();
  let calls = 0;
  const gates = [];
  const rig = await buildRig('obs-f', [{ id: 'at-obs-f-child' }], {
    pollIntervalMs: 300,
    listChildren: () => new Promise((resolve) => {
      calls += 1;
      if (calls === 1) return resolve([{ id: 'at-obs-f-child' }]);
      gates.push(resolve);
    })
  });
  try {
    // 子代理清单提供挂起资格；首个周期（300 ms）复查查询挂起（gate 在途——主循环
    // 此刻不在竞速里，就绪事件不抢先出口）；在途窗口内经真 workflow 起作业并
    // 结算，账本缓冲就绪后再放行 gate：复查确认无工作 → no-work 出口的批次
    // 顺带携带就绪内容（§2.6 随批顺带交付）。
    const pending = rig.waiter.execute({ wait_ms: 4000 }, rig.exec());
    await sleep(450);
    assert.ok(gates.length >= 1, '前置：复查周期查询已发起且在途');
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    assert.equal(wf.status, 'running', '前置：作业让出为 running');
    rig.finisher();                // 结算 → 保活链读取 → 账本缓冲就绪
    const { ledger } = await import('../lib/delivery.js');
    const readyDeadline = Date.now() + 2000;
    while (Date.now() < readyDeadline) {
      const entry = ledger.jobs.get(wf.job_id);
      if (entry?.terminal !== null && entry?.terminal !== undefined) break;
      await sleep(10);
    }
    assert.notEqual(ledger.jobs.get(wf.job_id)?.terminal ?? null, null, '前置：账本条目已终态（就绪内容在册）');
    for (const release of gates) release([]);   // 复查查询应答：无运行中子代理
    const outcome = await pending;
    assert.equal(outcome.status, 'no-work', '复查确认无工作交回');
    assert.ok((outcome.delivered ?? []).some((row) => row.job_id === wf.job_id),
      '账本就绪内容随 no-work 出口顺带交付（delivered 在场）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-OBSERVE-G：复查交回不写跨调用基准——再指定该子代理等待得 via.idle 首次确认（非 targetsSettled 维持静止）', async () => {
  resetAgentBaselines();
  let childStatus = 'running';
  const rig = await buildRig('obs-g', [{ id: 'at-obs-g-child' }], {
    pollIntervalMs: 250,
    agentsGet: (id) => ({ id, status: childStatus })
  });
  try {
    const pending = rig.waiter.execute({ wait_ms: 2000 }, rig.exec());
    await sleep(120);
    childStatus = 'idle';          // 静默转 idle：复查经注册表现读观察到静止
    const first = await pending;
    assert.equal(first.status, 'no-work', '前置：无目标复查按 no-work 交回');
    // 周期复查是只读观察、不写 3.2.4 的跨调用登记：随后指定该子代理的等待仍按
    // 「首次确认」交回停止态一次（via.idle 文案）——若复查写了基准，这里会变成
    // 维持静止文案（本断言必红）。
    const second = await rig.waiter.execute(
      { wait_ms: 500, targets: [{ kind: 'agent', id: 'at-obs-g-child' }] },
      rig.exec()
    );
    assert.equal(second.status, 'settled');
    assert.ok(second.note.includes(t('en', 'via.idle')), 'via.idle 首次确认文案在场');
    assert.ok(!second.note.includes(t('en', 'wait.targetsSettled', { ids: 'at-obs-g-child' })), '不得是 targetsSettled 维持静止文案（写基准的形态必红）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-OBSERVE-H：jobs.list 短路路径后复查不卡死——外来行静默转终态→下一周期 no-work 交回（不耗尽预算）', async () => {
  resetAgentBaselines();
  // 外来（账本不在册）作业在 jobs.list 有 running 行：首个周期复查走第二级同步短路
  //（listChildren 从未发起）。行随后静默转终态＋子代理静默转 idle——复查应在
  // 下一周期确认无工作按 no-work 交回。修复前形态：短路路径不清周期跳过标志，
  // recheckQueryInFlight 永久卡 true，后续复查全部跳过、等待退化到预算到期
  //（盲审实跑复现在案——本断言对旧代码必红）。
  let externalRows = [{ id: 'ext-job-h', status: 'running' }];
  let childStatus = 'running';
  const rig = await buildRig('obs-h', [], {
    pollIntervalMs: 100,
    jobsList: () => externalRows,
    agentsGet: (id) => ({ id, status: childStatus })
  });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute({ wait_ms: 1500 }, rig.exec());
    await sleep(250);               // 首个周期（100 ms 查询周期）已走 jobs.list 短路
    externalRows = [];              // 外来行静默转终态（不经账本、无就绪事件）
    childStatus = 'idle';           // 子代理同步静默转 idle（无消息无通知）
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'no-work', '短路后复查继续工作：确认无工作及时交回（卡死形态＝budget，必红）');
    assert.ok(wall < 900, `下一周期即交回、未耗尽预算（pollIntervalMs=100；实耗 ${String(wall)} ms；卡死形态 ≈1500 ms 必红）`);
    assert.ok(outcome.note.includes(t('en', 'wait.workConcluded')), 'note 用 workConcluded 键');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-GATE-A：停止胜出（agent/status 转 idle）＋注册表现读 idle→按现行交付 settled＋跨调用基准写 idle', async () => {
  resetAgentBaselines();
  let childStatus = 'running';
  const rig = await buildRig('gate-a', [{ id: 'at-gate-a-child' }], {
    pollIntervalMs: 200,
    agentsGet: (id) => ({ id, status: childStatus })
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 3000, targets: [{ kind: 'agent', id: 'at-gate-a-child' }] },
      rig.exec()
    );
    await sleep(120);              // 入口屏障与挂起完成
    childStatus = 'idle';          // 注册表静止与 idle 事件同一时刻到达（复核现读即非运行）
    rig.ctx.emit('agent/status', { agent: { id: 'at-gate-a-child' }, status: 'idle' });
    const outcome = await pending;
    assert.equal(outcome.status, 'settled', '非运行读数：停止胜出按现行交付 settled（复核放行）');
    assert.ok(outcome.note.includes(t('en', 'note.settled', { agentId: 'at-gate-a-child' })), '现行 settledNote 文案（W-GATE-A 钉现行保持）');
    // 基准写 idle：同目标再次等待 → 全部维持已确认静止 → 立即 targetsSettled 返回。
    const again = await rig.waiter.execute(
      { wait_ms: 3000, targets: [{ kind: 'agent', id: 'at-gate-a-child' }] },
      rig.exec()
    );
    assert.equal(again.status, 'settled');
    assert.ok(again.note.includes(t('en', 'wait.targetsSettled', { ids: 'at-gate-a-child' })), '跨调用基准已写 idle（再等待按维持静止交回）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-GATE-B：停止胜出＋现读 running→不报 settled、不写登记；一个周期内转 idle→翻转出口 settled、note 注明结算通知已见；等待不因通知提前结束', async () => {
  resetAgentBaselines();
  let childStatus = 'running';
  const rig = await buildRig('gate-b', [{ id: 'at-gate-b-child' }], {
    pollIntervalMs: 200,
    agentsGet: (id) => ({ id, status: childStatus })
  });
  try {
    let concluded = false;
    const pending = rig.waiter.execute(
      { wait_ms: 4000, targets: [{ kind: 'agent', id: 'at-gate-b-child' }] },
      rig.exec()
    );
    pending.then(() => { concluded = true; }, () => { concluded = true; });
    await sleep(120);
    // 停止信号到达但注册表现读仍 running（投影滞后形态）：复核拦下——不交付、
    // 不写登记、标记续等。
    rig.ctx.emit('agent/status', { agent: { id: 'at-gate-b-child' }, status: 'idle' });
    await sleep(150);
    assert.equal(concluded, false, '注册表仍观察到运行：不报 settled（通知本身不结束等待）');
    childStatus = 'idle';          // ≤一个周期内注册表翻转
    const outcome = await pending;
    assert.equal(outcome.status, 'settled', '翻转出口交付 settled（via.idle 首次确认）');
    assert.ok(outcome.note.includes(t('en', 'via.idle')), '翻转出口的 via.idle 文案');
    assert.ok(outcome.note.includes(t('en', 'via.settleNoticeSeen')), 'note 前缀注明结算通知已见（标记兑现）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-GATE-C：复核拦下后目标维持运行→到期按 running 交回＋目标已证状态＋settleNoticePending 说明（不误报静止）', async () => {
  resetAgentBaselines();
  const rig = await buildRig('gate-c', [{ id: 'at-gate-c-child' }], {
    pollIntervalMs: 200,
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 700, targets: [{ kind: 'agent', id: 'at-gate-c-child' }] },
      rig.exec()
    );
    await sleep(120);
    rig.ctx.emit('agent/status', { agent: { id: 'at-gate-c-child' }, status: 'idle' });
    const outcome = await pending;
    assert.equal(outcome.status, 'running', '静止未证实：到期按运行口径交回（不交 settled）');
    assert.ok((outcome.targets ?? []).some((row) => row.id === 'at-gate-c-child' && row.status === 'running'),
      '目标已证状态附 running');
    assert.ok(outcome.note.includes(t('en', 'wait.settleNoticePending', { ids: 'at-gate-c-child' })), '到期附 settleNoticePending 说明（通知已见、静止未证实）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-GATE-D：注册表读取抛错（unknown）→不制造 settled；无其他已确认运行对象时不挂起、立即按未证实交回（RA-UNKNOWN-SUSPEND）', async () => {
  resetAgentBaselines();
  const rig = await buildRig('gate-d', [{ id: 'at-gate-d-child' }], {
    pollIntervalMs: 200,
    agentsGet: () => { throw new Error('registry down'); }
  });
  try {
    const started = Date.now();
    const outcome = await rig.waiter.execute(
      { wait_ms: 700, targets: [{ kind: 'agent', id: 'at-gate-d-child' }] },
      rig.exec()
    );
    const wall = Date.now() - started;
    // RA-UNKNOWN-SUSPEND：修前唯一目标 unknown（注册表读取抛错）仍挂满 700ms
    // 预算、按 running 交回（验收 P8 的 402ms 实测形态）——「条件未证实」被冒充
    // 成「观察到仍在运行」。修后与无目标等待的未证实证据标准同一口径：没有已确认
    // 运行的目标就不挂起（未知既不能证明运行、也不能证明不存在）。不制造
    // settled 的原始判据保留：unconfirmed 不是停止断言。
    assert.equal(outcome.status, 'unconfirmed', '读取失败不制造停止、也不冒充运行：按未证实交回');
    assert.ok(wall < 600, `不挂满预算（实耗 ${String(wall)} ms）`);
    assert.ok((outcome.targets ?? []).some((row) => row.id === 'at-gate-d-child' && row.status === 'unknown'),
      '目标已证状态为 unknown（未证实档）');
    assert.ok(outcome.note.includes(t('en', 'wait.unconfirmedWork')), '说明用未证实口径（状态清单查询失败）');
  } finally {
    await rig.dispose();
  }
});

hostTest('W-GATE-E：入口未领取结算通知走同一复核现读——running→changed＋settleNoticeArrived；idle→现行 settled', async () => {
  resetAgentBaselines();
  const seedNotice = (rig) => rig.parent.inbox.nextStep.push(
    inboxPayload({
      agent: rig.parent, sourceKind: 'subagent-settled', form: 'notice',
      summary: 'child settled', senderSessionId: 'at-gate-e-child', target: 'next-step'
    })
  );
  {
    const rig = await buildRig('gate-e-run', [{ id: 'at-gate-e-child' }], {
      agentsGet: (id) => ({ id, status: 'running' })
    });
    try {
      seedNotice(rig);
      const outcome = await rig.waiter.execute(
        { wait_ms: 600, targets: [{ kind: 'agent', id: 'at-gate-e-child' }] },
        rig.exec()
      );
      assert.equal(outcome.status, 'changed', '通知已到、静止未证实：按变化交回（不作停止断言）');
      assert.ok(outcome.note.includes(t('en', 'wait.settleNoticeArrived')), 'settleNoticeArrived 文案在场');
    } finally {
      await rig.dispose();
    }
  }
  {
    const rig = await buildRig('gate-e-idle', [{ id: 'at-gate-e-child' }], {
      agentsGet: (id) => ({ id, status: 'idle' })
    });
    try {
      seedNotice(rig);
      const outcome = await rig.waiter.execute(
        { wait_ms: 600, targets: [{ kind: 'agent', id: 'at-gate-e-child' }] },
        rig.exec()
      );
      assert.equal(outcome.status, 'settled', '非运行读数：入口通知按现行 settled 交付');
      assert.ok(outcome.note.includes(t('en', 'via.noticePreexisting')), '现行 via.noticePreexisting 文案');
    } finally {
      await rig.dispose();
    }
  }
});

hostTest('W-GATE-F：同目标重复未证实复核事件不提前按到期交回（实耗≈预算，自旋防线不触发）', async () => {
  resetAgentBaselines();
  const rig = await buildRig('gate-f', [{ id: 'at-gate-f-child' }], {
    pollIntervalMs: 250,
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      { wait_ms: 1500, targets: [{ kind: 'agent', id: 'at-gate-f-child' }] },
      rig.exec()
    );
    await sleep(120);
    // 变异注释（W-GATE-F）：复核未证实分支若不重建观察器（直接 continue），已 resolve
    // 的一次性 settled promise 会被下一轮竞速再次胜出——每轮微任务复用、自旋
    // 计数暴涨，在本预算内提前按到期口径交回（实耗断言必红）。
    for (let i = 0; i < 25; i += 1) {
      rig.ctx.emit('agent/status', { agent: { id: 'at-gate-f-child' }, status: 'idle' });
      await sleep(20);
    }
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'running', '重复未证实事件不误报停止：到期口径交回');
    assert.ok(wall >= 1350, `不提前交回（实耗≈预算 1500；实耗 ${String(wall)} ms）——重建观察器防自旋`);
  } finally {
    await rig.dispose();
  }
});

hostTest('W-SPIN-A：MAX_SPINS 可测锚——注入小上限后超过上限次数的定时周期续排不提前交回（定时周期胜者不计入计数）', async () => {
  resetAgentBaselines();
  const original = WAIT_SPIN_LIMIT.value;
  WAIT_SPIN_LIMIT.value = 3;
  try {
    const rig = await buildRig('spin-a', [{ id: 'at-spin-a-child' }], {
      pollIntervalMs: 50,
      agentsGet: (id) => ({ id, status: 'running' })
    });
    try {
      const started = Date.now();
      // 变异注释（W-SPIN-A）：若定时周期胜者仍计入 spins（旧计数形态——备用轮询周期
      // 曾无条件计入），第 4 个周期（约 200 ms）即触发防线、提前按到期口径交回，
      // 实耗断言（≥570 ms）必红。
      const outcome = await rig.waiter.execute(
        { wait_ms: 600, targets: [{ kind: 'agent', id: 'at-spin-a-child' }] },
        rig.exec()
      );
      const wall = Date.now() - started;
      assert.equal(outcome.status, 'running', '到期口径交回（防线未触发）');
      assert.ok(wall >= 570, `12 个周期（600/50）远超注入上限 3 仍不提前交回（实耗 ${String(wall)} ms）`);
    } finally {
      await rig.dispose();
    }
  } finally {
    WAIT_SPIN_LIMIT.value = original;
  }
});

hostTest('W-SPIN-B：自旋防线出口与预算到期同款三档取键——全运行档文案＋逐目标状态行渲染＋结构化 targets 在场', async () => {
  resetAgentBaselines();
  const original = WAIT_SPIN_LIMIT.value;
  WAIT_SPIN_LIMIT.value = 3;
  try {
    // 轮询间隔拉长到不参与竞争：防线只应由密集的非定时胜者触发（W-SPIN-A
    // 证明定时周期胜者不计入）。目标注册表读数恒 running，逐条 idle 事件都走
    // 「结算通知已见但状态未证实」的续排分支（W-GATE-F 同款事件），每轮计
    // 一次 spins——第 4 轮超过注入上限即触发防线出口。
    const rig = await buildRig('spin-b', [{ id: 'at-spin-b-child' }], {
      pollIntervalMs: 5000,
      agentsGet: (id) => ({ id, status: 'running' })
    });
    try {
      const started = Date.now();
      const pending = rig.waiter.execute(
        { wait_ms: 4000, targets: [{ kind: 'agent', id: 'at-spin-b-child' }] },
        rig.exec()
      );
      await sleep(120); // 挂起就位、观察器在册后再发事件
      // 变异注释（W-SPIN-B）：防线出口若沿用无条件「各目标仍在运行」的旧
      // budgetTargets 文案（不按已证状态分档取键），或逐目标状态行仍不进
      // render（结构化 targets 不渲染），本锚的档位与行断言必红。
      for (let i = 0; i < 10; i += 1) {
        rig.ctx.emit('agent/status', { agent: { id: 'at-spin-b-child' }, status: 'idle' });
        await sleep(15);
      }
      const outcome = await pending;
      const wall = Date.now() - started;
      assert.equal(outcome.status, 'running', '防线出口：有目标按到期口径交回');
      assert.ok(wall < 3000, `防线触发提前交回、不等满预算 4000（实耗 ${String(wall)} ms）`);
      assert.ok(outcome.note.includes('every listed target is confirmed still executing'),
        '全运行档取键（防线出口与预算到期共用三档判定）');
      assert.ok(!outcome.note.includes('Not every listed target'), '不落 mixed 档');
      assert.ok(!outcome.note.includes('no listed target is confirmed still executing'), '不落 none 档');
      const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
      assert.match(rendered, /agent at-spin-b-child: running/, '逐目标状态行镜像渲染');
      assert.ok(Array.isArray(outcome.targets) && outcome.targets.length === 1
        && outcome.targets[0]?.id === 'at-spin-b-child' && outcome.targets[0]?.status === 'running',
        '结构化 targets 在场（状态词原样）');
    } finally {
      await rig.dispose();
    }
  } finally {
    WAIT_SPIN_LIMIT.value = original;
  }
});

// ═══ REL-LIFECYCLE-01：行级归属的账本回收（设计 r14 §2）═══
//
// 测试纪律（本批头注）：L1/L8 是受控反例——先在未修代码上证明红（行卸载
// effect 对每行调 disposeAll），修后绿；激励直接落在被测单元（账本 API 与
// applyWith 装载链），替身只替换装载边界（ctx.on/ctx.tools.register/ctx.effect）。
// 条目内字段（buffer/terminal/deliveredFact）经公开 API 无法到达的形态直接
// 构造在条目上——被测的是 disposeRow 的账目归属，不是字段构造路径。

hostTest('L1 查询行卸载不清其他行的交付账目（REL-LIFECYCLE-01 受控反例）', () => {
  resetDeliveryLedger();
  const queryCtx = { label: 'query-row' };
  const runCtx = { label: 'run-row' };
  ledger.registerRow(queryCtx);
  ledger.registerRow(runCtx);
  ledger.noteJobStarted(runCtx, {}, 'job-l1', 'owner-l1');
  ledger.noteFirstWaitArmed('job-l1', 1000);
  const chain = ledger.jobs.get('job-l1').chain;
  // 修前形态：行卸载调 disposeAll——记录 1→0、链被撤（本例红）。
  ledger.disposeRow(queryCtx);
  assert.equal(ledger.jobs.size, 1, '查询行不创建条目，其卸载不得清他行作业');
  assert.ok(ledger.jobs.has('job-l1'), '生产者行的作业记录仍在');
  assert.ok(chain !== null && !chain.signal.signal.aborted, '他行作业的保活链在册未撤');
  assert.equal(ledger.rowsCount(), 1, '生产者行仍在册（查询行已出册）');
});

hostTest('L2 生产者行卸载只清本行条目：他行三种形态逐字段原样', () => {
  resetDeliveryLedger();
  const ctxA = { label: 'row-a' };
  const ctxB = { label: 'row-b' };
  ledger.registerRow(ctxA);
  ledger.registerRow(ctxB);
  // B 形态一：活动作业＋已武装保活链。
  ledger.noteJobStarted(ctxB, {}, 'job-b1', 'sub-b');
  ledger.noteFirstWaitArmed('job-b1', 2000);
  const b1 = ledger.jobs.get('job-b1');
  // B 形态二：已结算未交付缓冲（截断＋留存路径）。
  ledger.noteJobStarted(ctxB, {}, 'job-b2', 'sub-b');
  const b2 = ledger.jobs.get('job-b2');
  b2.buffer = '正文前段……后段';
  b2.lossy = true;
  b2.spillPaths = ['/tmp/at-spill.txt'];
  b2.terminal = { status: 'completed', exitCode: 0, signal: null, detail: null };
  b2.readyAt = 12345;
  // B 形态三：partial 交付事实＋仍在缓冲的省略中段。
  ledger.noteJobStarted(ctxB, {}, 'job-b3', 'sub-b');
  const b3 = ledger.jobs.get('job-b3');
  b3.buffer = '省略中段原文';
  b3.deliveredFact = { via: 'message', partial: true };
  // A 作业（活动＋武装链）——卸载 A 应撤它的链、删它的条目。
  ledger.noteJobStarted(ctxA, {}, 'job-a1', 'sub-a');
  ledger.noteFirstWaitArmed('job-a1', 2000);
  const a1Chain = ledger.jobs.get('job-a1').chain;
  ledger.disposeRow(ctxA);
  assert.ok(!ledger.jobs.has('job-a1'), 'A 的条目消失');
  assert.ok(a1Chain.signal.signal.aborted, 'A 的保活链撤销（abort 信号置位）');
  assert.ok(ledger.jobs.has('job-b1') && ledger.jobs.get('job-b1') === b1, 'B1 条目原对象保留');
  assert.ok(b1.chain !== null && !b1.chain.signal.signal.aborted, 'B1 保活链未被误撤');
  assert.ok(ledger.jobs.has('job-b2') && ledger.jobs.get('job-b2') === b2, 'B2 条目原对象保留');
  assert.equal(b2.buffer, '正文前段……后段', 'B2 未交付缓冲原样');
  assert.equal(b2.lossy, true, 'B2 截断标记原样');
  assert.deepEqual(b2.spillPaths, ['/tmp/at-spill.txt'], 'B2 留存路径原样');
  assert.deepEqual(b2.terminal, { status: 'completed', exitCode: 0, signal: null, detail: null }, 'B2 终态事实原样');
  assert.equal(b2.readyAt, 12345, 'B2 就绪时刻原样');
  assert.ok(ledger.jobs.has('job-b3') && ledger.jobs.get('job-b3') === b3, 'B3 条目原对象保留');
  assert.equal(b3.buffer, '省略中段原文', 'B3 省略中段仍在缓冲');
  assert.deepEqual(b3.deliveredFact, { via: 'message', partial: true }, 'B3 partial 交付事实原样');
  assert.equal(ledger.rowsCount(), 1, '仅 B 在册');
});

hostTest('L3 跨预设形态：两个预设行的条目按行隔离', () => {
  resetDeliveryLedger();
  const ctxP1 = { label: 'preset-async-row' };
  const ctxP2 = { label: 'preset-async-create-row' };
  ledger.registerRow(ctxP1);
  ledger.registerRow(ctxP2);
  ledger.noteJobStarted(ctxP1, { owningPreset: 'dsh-async' }, 'job-p1', 'sub-x');
  ledger.noteFirstWaitArmed('job-p1', 2000);
  ledger.noteJobStarted(ctxP2, { owningPreset: 'dsh-async-create' }, 'job-p2', 'sub-x');
  ledger.jobs.get('job-p2').buffer = 'p2 未交付缓冲';
  ledger.disposeRow(ctxP1);
  assert.ok(!ledger.jobs.has('job-p1'), '预设 A 行条目清');
  assert.ok(ledger.jobs.has('job-p2'), '预设 B 行条目保留');
  assert.equal(ledger.jobs.get('job-p2').buffer, 'p2 未交付缓冲', '预设 B 行缓冲保留');
  assert.equal(ledger.rowsCount(), 1, '预设 B 行仍在册');
});

hostTest('L4 全部行卸载后账本全空（与原 disposeAll 行为一致）', () => {
  resetDeliveryLedger();
  const ctxA = { on: () => () => {} };
  const ctxB = { on: () => () => {} };
  const ctxQ = {};
  ledger.registerRow(ctxA);
  ledger.registerRow(ctxB);
  ledger.registerRow(ctxQ);
  ledger.attachClaimedListener(ctxA);
  ledger.attachClaimedListener(ctxB);
  ledger.noteJobStarted(ctxA, {}, 'job-a', 'sub-a');
  ledger.noteJobStarted(ctxB, {}, 'job-b', 'sub-b');
  ledger.claimWait('sub-a');
  // 镜像 index.js 卸载次序：先撤本行 claimed 监听，再行级清扫。
  for (const ctx of [ctxA, ctxB, ctxQ]) {
    ledger.claimedDisposers.get(ctx)?.();
    ledger.disposeRow(ctx);
  }
  assert.equal(ledger.jobs.size, 0, '作业全空');
  assert.equal(ledger.subjects.size, 0, '主体全空');
  assert.equal(ledger.claimedDisposers.size, 0, 'claimed 监听全撤');
  assert.equal(ledger.rowsCount(), 0, '在册行集合全空');
});

hostTest('L5 末行判定：只剩查询行在册时卸载之触发整体释放', () => {
  resetDeliveryLedger();
  const runCtx = {};
  const queryCtx = {};
  ledger.registerRow(runCtx);
  ledger.registerRow(queryCtx);
  ledger.noteJobStarted(runCtx, {}, 'job-l5', 'sub-l5');
  ledger.disposeRow(runCtx);
  // 生产者行先卸：作业已清，但查询行仍在册——不整体释放（subjects 可能残留）。
  ledger.claimWait('sub-l5');
  assert.ok(ledger.subjects.size > 0, '查询行在册时不整体释放（主体记录保留）');
  ledger.disposeRow(queryCtx);
  assert.equal(ledger.rowsCount(), 0, '末行出册');
  assert.equal(ledger.subjects.size, 0, '末行卸载触发整体释放（主体清空）');
  assert.equal(ledger.jobs.size, 0, '整体释放后作业为空');
});

hostTest('L7 行卸载撤本行作业保活链：abort 信号置位', () => {
  resetDeliveryLedger();
  const ctx = {};
  ledger.registerRow(ctx);
  ledger.noteJobStarted(ctx, {}, 'job-l7', 'sub-l7');
  ledger.noteFirstWaitArmed('job-l7', 1000);
  const chain = ledger.jobs.get('job-l7').chain;
  ledger.disposeRow(ctx);
  assert.ok(chain.signal.signal.aborted, 'detachJob 撤链＝abort 置位（宿主在册 waiter 抑制解除）');
  assert.equal(ledger.jobs.size, 0, '条目删除');
});

hostTest('L8 挂监听失败的行不因他行卸载被整体释放（M2 反例）', () => {
  resetDeliveryLedger();
  // Rf：attachClaimedListener 内 ctx.on 抛错 → 返回空函数、不占 claimedDisposers
  // 键，但 registerRow 已登记、其作业与缓存在册。
  const rfCtx = {
    on: (event) => {
      if (event === 'agent/inbox/claimed') throw new Error('rf ctx.on refused');
      return () => {};
    }
  };
  const rfDispose = ledger.attachClaimedListener(rfCtx);
  assert.equal(typeof rfDispose, 'function', '失败形态返回可调用空函数');
  assert.equal(ledger.claimedDisposers.size, 0, '挂失败的行不占 claimedDisposers 键');
  ledger.registerRow(rfCtx);
  ledger.noteJobStarted(rfCtx, {}, 'job-rf', 'sub-rf');
  ledger.jobs.get('job-rf').buffer = 'rf 未交付缓冲';
  // R2：正常行（在册、有作业、有 claimed 监听）。
  const r2Ctx = { on: () => () => {} };
  ledger.attachClaimedListener(r2Ctx);
  ledger.registerRow(r2Ctx);
  ledger.noteJobStarted(r2Ctx, {}, 'job-r2', 'sub-r2');
  // 卸载 R2（镜像 index.js 次序）：若末行判定按 claimedDisposers 推断，此刻
  // 键数为 0 会误触发整体释放、删掉 Rf 的在册作业（本例红）。
  ledger.claimedDisposers.get(r2Ctx)?.();
  ledger.disposeRow(r2Ctx);
  assert.ok(ledger.jobs.has('job-rf'), '挂监听失败行的作业保留');
  assert.equal(ledger.jobs.get('job-rf').buffer, 'rf 未交付缓冲', '挂监听失败行的缓冲保留');
  assert.equal(ledger.rowsCount(), 1, '仅 Rf 在册');
  // 最后卸载 Rf：真正的末行，整体释放。
  ledger.disposeRow(rfCtx);
  assert.equal(ledger.rowsCount(), 0, '末行出册');
  assert.equal(ledger.jobs.size, 0, '整体释放');
});

/**
 * 装载边界替身：只替换 ctx.on / ctx.tools.register / ctx.effect 三个装载点。
 * `refuseEvents` 让指定事件的 ctx.on 抛错（选定装载中途抛错的时点）；
 * `refuseRegister` 让工具注册抛错。`state` 记录注册/撤销/事件/卸载体收支。
 */
function rowRig(options = {}) {
  const state = { registered: [], unregistered: [], effectDisposers: [], onCalls: [] };
  const ctx = {
    effect(fn) { state.effectDisposers.push(fn()); },
    on(event, listener) {
      if (options.refuseEvents?.includes(event)) throw new Error(`rowRig ctx.on refused ${event}`);
      const entry = { event, off: false };
      state.onCalls.push(entry);
      return () => { entry.off = true; };
    },
    tools: {
      register(tool) {
        if (options.refuseRegister === true) throw new Error('rowRig tools.register refused');
        state.registered.push(tool.name);
        return () => { state.unregistered.push(tool.name); };
      }
    },
    logger: { info() {}, warn() {} }
  };
  return { ctx, state };
}

/** 依 cordis 卸载语义执行全部已注册 effect 的卸载体。 */
const runRowDisposers = (state) => { for (const dispose of state.effectDisposers) dispose(); };

hostTest('L9 装载中途抛错：行注销恒执行、已就位处置器执行、未就位跳过（三时点）', async () => {
  // 时点一（早期）：未知 toolName——五个清理项全未就位，仅撤行登记。schema 的
  // toolName 枚举在 resolveConfig 内先拒（ValidationError，`applyWith` 的未知
  // 名检查是同判据的纵深防线）；本时点考察的是「抛错后卸载体的收支」，两种
  // 抛错文案都属早期形。
  resetDeliveryLedger();
  const rig1 = rowRig();
  assert.throws(() => applyRow(rig1.ctx, { toolName: 'async_nope' }), /toolName/, '未知 toolName 抛错');
  assert.equal(ledger.rowsCount(), 1, '抛错后行仍在册（cordis 卸载前）');
  runRowDisposers(rig1.state);
  assert.equal(ledger.rowsCount(), 0, '卸载体执行后行出册（在册集合无泄漏）');
  assert.equal(rig1.state.registered.length, 0, '早期形零工具注册');
  assert.equal(rig1.state.onCalls.length, 0, '早期形零监听（五清理项全跳过）');
  assert.equal(ledger.claimedDisposers.size, 0, 'claimed 无残留');

  // 时点一（早期，另一形）：resolveConfig 跨字段违例抛错——同档断言。
  resetDeliveryLedger();
  const rig1b = rowRig();
  assert.throws(() => applyRow(rig1b.ctx, {
    toolName: 'async_run', settings: { minYieldMs: 30000, maxYieldMs: 25000 }
  }), /minYieldMs(?:=\d+)? > maxYieldMs/, '跨字段违例在 resolveConfig 抛错（容忍自检回调与 assertCrossFieldOrder 两种文案）');
  runRowDisposers(rig1b.state);
  assert.equal(ledger.rowsCount(), 0, '行出册无泄漏');
  assert.equal(rig1b.state.onCalls.length, 0, 'resolveConfig 形同样零监听');

  // 时点二（工具注册点抛错；设计「工厂调用形」的替身实现——工厂构造对替身
  // 无可注入抛错点，注册点是首个可达的同档时点：hide 监听已赋值、零工具注册）。
  resetDeliveryLedger();
  const rig2 = rowRig({ refuseRegister: true });
  assert.throws(() => applyRow(rig2.ctx, { toolName: 'async_run' }), /rowRig tools.register refused/, '工具注册抛错');
  runRowDisposers(rig2.state);
  assert.equal(ledger.rowsCount(), 0, '行出册无泄漏');
  assert.equal(rig2.state.registered.length, 0, '零工具注册');
  const hide2 = rig2.state.onCalls.find((entry) => entry.event === 'agent/created');
  assert.ok(hide2 !== undefined && hide2.off === true, '已就位的 job_output 隐藏监听照常撤销');
  assert.ok(rig2.state.onCalls.every((entry) => entry.event !== 'agent/inbox/claimed'),
    'claimed 监听未就位（不误撤）');
  assert.equal(ledger.claimedDisposers.size, 0, 'claimed 无残留');

  // 时点三（tools.register 之后的接线步抛错：provider 事件监听拒绝）——最多
  // 处置器就位的形：工具注销、两类监听撤销、行出册、重装载回 1。
  resetDeliveryLedger();
  const rig3 = rowRig({ refuseEvents: ['subagent/provider-added'] });
  assert.throws(
    () => applyRow(rig3.ctx, { toolName: 'async_run' }),
    /rowRig ctx.on refused subagent\/provider-added/,
    '装载尾段抛错'
  );
  runRowDisposers(rig3.state);
  assert.equal(ledger.rowsCount(), 0, '行出册无泄漏');
  assert.deepEqual(rig3.state.unregistered, ['async_run'], '已注册工具被注销');
  assert.ok(rig3.state.onCalls.filter((entry) => entry.off).length
    === rig3.state.onCalls.length, '全部已挂监听被撤销');
  assert.equal(ledger.claimedDisposers.size, 0, 'claimed 无残留');
  const rig3b = rowRig();
  applyRow(rig3b.ctx, { toolName: 'async_run' });
  assert.equal(ledger.rowsCount(), 1, '同 toolName 再次装载成功（在册数回 1）');
  runRowDisposers(rig3b.state);
  assert.equal(ledger.rowsCount(), 0, '收尾：替身行出册');
});

// ═══ REL-SEND-01：部分投递失败的精确回滚边界（设计 r14 §3）═══
//
// S1 是受控反例：修前 #flushPendingSends 的 catch 对整个 queue 回滚（含宿主
// 已接受的条目）——第二次 inject 抛错后两项正文都重现。驱动走公开调用链：
// claimWait 压住活等待 → readSettled 逐项就绪（不投）→ releaseWait 让位复查
// 逐条 deferFlush 装配后**单次冲刷**（多元素队列的成例路径，delivery.js 的
// releaseWait）。替身只替换装载边界：agents 注册表（可抛错的 inject/followup）
// 与 jobs 读取（list/read 形状与宿主契约一致）。

/**
 * S 系列装置：一个主体的假 Agent（busy→逐条 inject；idle→单条 followup）＋
 * 受控 jobs 读取。`injectFailsAt`＝第 N 次 inject 抛错（0＝永不；可给序号
 * 数组＝多次抛错，DN-9 的双失败点）；`followupThrows`＝followup 抛错；
 * `agentsGet` 可整替（注册表缺失形）；`constructFailsAt`＝第 N 次载体消息构造
 * 抛错（0＝永不）——经账本的 `createUserMessage` 实例字段替换（静态导入测试
 * 替换不了），到次抛错、其余转交原函数，用完调返回的
 * `restoreMessageFactory` 复位（finally）。`releaseFailsAt`＝第 N 次通道调用
 * （`inject`／`followup` 合计）正常返回后，让接受点的 `#releaseClaims` 在份额
 * 登记内抛错（`claim release refused`）一次：通道调用体末尾把 `ledger.now` 换成
 * 一次性替身，下一次 `now()` 抛错后交还原函数——通道返回后的第一个 `now()` 在
 * `#releaseClaims`→`#registerRecovery` 内（`#sweepRecoveries` 或份额的
 * `registeredAt`），位于 `claimedBy = null` 之后，与生产可达的抛错点同形。
 * 用完调返回的 `restoreClock`（finally；替身未触发时由它复原）。
 */
function sRig({ injectFailsAt = 0, followupThrows = false, agentsGet, budget = 4000, lang = 'en', status = 'running', fullCommandEcho = false, constructFailsAt = 0, releaseFailsAt = 0 } = {}) {
  resetDeliveryLedger();
  const calls = { inject: [], followup: [] };
  const OWNER = 'at-s-owner';
  const refusedInjects = new Set(Array.isArray(injectFailsAt) ? injectFailsAt : [injectFailsAt]);
  refusedInjects.delete(0);
  let channelCalls = 0;
  const realNow = ledger.now;
  let clockArmed = false;
  /** 接受点抛错的一次性替身：下一次 `now()` 抛错并自复原。 */
  const armReleaseFailure = () => {
    clockArmed = true;
    ledger.now = () => {
      clockArmed = false;
      ledger.now = realNow;
      throw new Error('claim release refused');
    };
  };
  const afterChannel = () => {
    channelCalls += 1;
    if (releaseFailsAt > 0 && channelCalls === releaseFailsAt) armReleaseFailure();
  };
  const agent = {
    id: OWNER,
    status,
    inject(message) {
      calls.inject.push(message);
      if (refusedInjects.has(calls.inject.length)) {
        throw new Error(`inject #${String(calls.inject.length)} refused`);
      }
      afterChannel();
    },
    followup(message) {
      calls.followup.push(message);
      if (followupThrows) throw new Error('followup refused');
      afterChannel();
    }
  };
  const reads = new Map();
  const config = Object.freeze({ maxResultChars: budget, agentLang: lang, fullCommandEcho });
  // claimed 监听登记（RN 系列关批锚点）：registerRow 会挂 agent/inbox/claimed
  //（两处关批点之一）；假 ctx 无 on 时监听挂不上——提供最小 on 形状，测试经
  // listeners 直接触发关批（不改既有用例行为：无人触发即惰性）。
  const listeners = new Map();
  // T 系列：登记行可携带终态事实（killed/退出码/信号/诊断）与读取回执附注
  //（lossy／留存路径）——readSettled 的终态自证分支从 list 行取事实。
  const rowFacts = new Map();
  const ctx = {
    emit() {},
    on: (name, handler) => { listeners.set(name, handler); return () => listeners.delete(name); },
    get: (name) => (name === 'agents'
      ? { get: (id) => (agentsGet !== undefined ? agentsGet(id) : (id === OWNER ? agent : undefined)) }
      : undefined),
    jobs: {
      list: () => [...reads.keys()].map((id) => ({
        id,
        status: 'completed',
        exitCode: 0,
        ...(rowFacts.get(id) ?? {})
      })),
      read: async (jobId) => reads.get(jobId)
    }
  };
  ledger.registerRow(ctx);
  // 产品接线里 claimed 监听由装载行 apply 挂（lib/index.js）；假 ctx 环境显式
  // 挂同一入口（RN 系列的关批锚点①），惰性——无人经 listeners 触发即不生效。
  ledger.attachClaimedListener(ctx);
  /** 登记一个已就绪（终态＋增量已读）的作业；facts 并入注册表行，readExtras 并入读取回执，
   * echo（`{ echoText, echoKind }`）经 noteJobStarted 的注册时参数入账（ECHO-WORKFLOW-01）。 */
  const readyJob = async (jobId, text, facts, readExtras, echo) => {
    reads.set(jobId, { chunks: [{ channel: 'stdout', text }], ...(readExtras ?? {}) });
    if (facts !== undefined) rowFacts.set(jobId, facts);
    ledger.noteJobStarted(ctx, config, jobId, OWNER, echo);
    await ledger.readSettled(jobId);
  };
  // 构造抛错装置（计次口径同 injectFailsAt：第 N 次构造抛错）。只有需要时才
  // 替换账本字段，其余用例不经替身。
  const messageFactory = ledger.createUserMessage;
  let restoreMessageFactory = () => {};
  if (constructFailsAt > 0) {
    let built = 0;
    ledger.createUserMessage = (spec) => {
      built += 1;
      if (built === constructFailsAt) throw new Error(`message construct #${String(built)} refused`);
      return messageFactory(spec);
    };
    restoreMessageFactory = () => { ledger.createUserMessage = messageFactory; };
  }
  return {
    agent, calls, OWNER, config, ctx, reads, listeners, readyJob, restoreMessageFactory,
    restoreClock: () => { clockArmed = false; ledger.now = realNow; }
  };
}

/** 装置产出的消息正文（inject/followup 的 content 拼接）。 */
const textOf = (message) => message.content.map((part) => part.text).join('');

/** sRig 触发窗口闭合证据①（agent/inbox/claimed）：排空假收件箱——逐消息发领取
 * 事件（载荷含 message.id，宿主 E1/E2 逐消息形态）；无消息时发一次无身份事件
 * （rc.2–rc.4 旧形态兼容：只关批、零份额确认）。已领消息经装置级集合去重。 */
const fireClaimed = (rig) => {
  const seen = rig.claimedMessages ??= new Set();
  const pending = [...rig.calls.followup, ...rig.calls.inject]
    .filter((message) => !seen.has(message));
  if (pending.length === 0) {
    rig.listeners.get('agent/inbox/claimed')({ agent: { id: rig.OWNER } });
    return;
  }
  for (const message of pending) {
    seen.add(message);
    rig.listeners.get('agent/inbox/claimed')({ agent: { id: rig.OWNER }, message: { id: message.id } });
  }
};
/** sRig 触发窗口闭合证据③（agent/pre-step 步边界瀑布——下一模型步组装前）。 */
const firePreStep = (rig) => rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER }, turn: 1, step: 2 });

hostTest('S1 部分失败只回滚失败项：已接受项不重现（REL-SEND-01 受控反例）', async () => {
  const rig = sRig({ injectFailsAt: 2 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-s1a', 'BODY-S1-A');
  await rig.readyJob('job-s1b', 'BODY-S1-B');
  await ledger.releaseWait(token, rig.OWNER);
  // 两次 inject 尝试：第一项被宿主接受，第二项抛错。
  assert.equal(rig.calls.inject.length, 2, 'inject 恰尝试两次（第一项成功、第二项抛错）');
  const firstTexts = rig.calls.inject.map(textOf);
  assert.ok(firstTexts[0].includes('BODY-S1-A'), '第一项正文已投递');
  assert.equal(firstTexts.filter((text) => text.includes('BODY-S1-A')).length, 1,
    '第一项恰投递一次（重复交付计数 1）');
  // 修前形态：catch 对整队回滚——两项都退回缓冲，随后重现（本例红）。
  const a = ledger.jobs.get('job-s1a');
  const b = ledger.jobs.get('job-s1b');
  assert.ok(a.deliveredFact !== null, '已接受项保持交付事实（不回滚）');
  assert.equal(a.buffer, '', '已接受项缓冲为空');
  assert.ok(b.deliveredFact === null && b.claimedBy === null, '失败项认领撤销');
  assert.ok(String(b.buffer).includes('BODY-S1-B'), '失败项正文退回缓冲');
});

hostTest('S2 失败项为截断条目：回滚按装配前原文退缓冲（中段不丢）', async () => {
  // 批预算 25：第一项 9 字符整体装入（余 16），第二项 316 字符被裁剪为
  // 首尾保留（truncated，original＝316 字符装配前原文）。第二项 inject 失败。
  const long = `HEAD-${'m'.repeat(300)}-TAIL`;
  const rig = sRig({ injectFailsAt: 2, budget: 25 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-s2a', 'BODY-S2-A');
  await rig.readyJob('job-s2b', long);
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '前置：恰两次 inject 尝试');
  const a = ledger.jobs.get('job-s2a');
  const b = ledger.jobs.get('job-s2b');
  assert.ok(a.deliveredFact !== null, '第一项（整体装入）保持交付');
  assert.ok(b.deliveredFact === null && b.claimedBy === null, '截断的失败项认领撤销');
  assert.equal(b.buffer, long, '失败项按装配前原文整体退回缓冲（省略中段不丢）');
  // 投出的截断文本确属首尾形（而非误投原文或空投）。
  const sentB = textOf(rig.calls.inject[1]);
  assert.ok(sentB.includes('HEAD-') && sentB.includes('-TAIL'), '截断条目首尾都在');
  assert.ok(!sentB.includes('m'.repeat(50)), '截断条目中段确实被省略');
});

hostTest('S3 失败项重试：换不抛错的通道后只补投失败项，已投项不再出现', async () => {
  const rig = sRig({ injectFailsAt: 2 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-s3a', 'BODY-S3-A');
  await rig.readyJob('job-s3b', 'BODY-S3-B');
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '前置：第二项失败');
  // 换通道重试：不再抛错（injectFailsAt 已耗过）。
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  const all = rig.calls.inject.map(textOf);
  assert.equal(all.filter((text) => text.includes('BODY-S3-A')).length, 1, '第一项不再出现（恰一次）');
  // calls 记录的是「尝试」：BODY-S3-B 共两次＝一次失败尝试＋一次成功补投；
  // 成功补投是最后一次调用（此前失败项已退缓冲、此处才置交付事实）。
  assert.equal(all.filter((text) => text.includes('BODY-S3-B')).length, 2,
    '第二项：一次失败尝试＋一次成功补投（不更多）');
  assert.ok(all.at(-1).includes('BODY-S3-B'), '最后一次 inject 是失败项的成功补投');
  const b = ledger.jobs.get('job-s3b');
  assert.ok(b.deliveredFact !== null, '失败项重试后置交付事实');
  assert.equal(b.buffer, '', '补投后缓冲清空');
});

hostTest('S4 失败位置扫描：首/中/末项失败三形只回滚失败项及其后', async () => {
  for (const failsAt of [1, 2, 3]) {
    const rig = sRig({ injectFailsAt: failsAt });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-s4a', 'BODY-S4-A');
    await rig.readyJob('job-s4b', 'BODY-S4-B');
    await rig.readyJob('job-s4c', 'BODY-S4-C');
    await ledger.releaseWait(token, rig.OWNER);
    const delivered = ['job-s4a', 'job-s4b', 'job-s4c']
      .filter((id) => ledger.jobs.get(id).deliveredFact !== null);
    // 队列按 Map 迭代序＝a,b,c：第 k 项失败 ⇒ 前 k-1 项交付、其余回滚。
    const expected = failsAt === 1 ? [] : failsAt === 2 ? ['job-s4a'] : ['job-s4a', 'job-s4b'];
    assert.deepEqual(delivered.sort(), expected, `inject 第 ${String(failsAt)} 项失败：仅其前保持交付`);
    assert.equal(rig.calls.inject.length, failsAt, `恰尝试到失败项（第 ${String(failsAt)} 次）`);
  }
});

hostTest('S5 空闲路径原子不变：合并 followup 抛错整队回滚', async () => {
  const rig = sRig({ followupThrows: true });
  rig.agent.status = 'idle';
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-s5a', 'BODY-S5-A');
  await rig.readyJob('job-s5b', 'BODY-S5-B');
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.followup.length, 1, '单条合并 followup（空闲路径）');
  for (const id of ['job-s5a', 'job-s5b']) {
    const entry = ledger.jobs.get(id);
    assert.ok(entry.deliveredFact === null && entry.claimedBy === null, `${id} 认领撤销`);
    assert.notEqual(entry.buffer, '', `${id} 正文退回缓冲（整队回滚语义不变）`);
  }
});

hostTest('S6 并发冲刷互不波及：A 队失败回滚不碰 B 队已投项', async () => {
  // 两个主体各自独立冲刷：A 的第二项 inject 抛错，B 全部成功。
  const rigA = sRig({ injectFailsAt: 2 });
  const tokenA = ledger.claimWait(rigA.OWNER);
  await rigA.readyJob('job-s6a1', 'BODY-S6-A1');
  await rigA.readyJob('job-s6a2', 'BODY-S6-A2');
  const OWNER_B = 'at-s-owner-b';
  const agentB = {
    id: OWNER_B,
    status: 'running',
    inject(message) { this.calls.push(message); },
    calls: []
  };
  // B 主体：独立 ctx（agents 只认 B 的注册表项）。
  const readsB = new Map();
  const ctxB = {
    emit() {},
    get: (name) => (name === 'agents' ? { get: (id) => (id === OWNER_B ? agentB : undefined) } : undefined),
    jobs: {
      list: () => [...readsB.keys()].map((id) => ({ id, status: 'completed', exitCode: 0 })),
      read: async (jobId) => readsB.get(jobId)
    }
  };
  ledger.registerRow(ctxB);
  const tokenB = ledger.claimWait(OWNER_B);
  const readyB = async (jobId, text) => {
    readsB.set(jobId, { chunks: [{ channel: 'stdout', text }] });
    ledger.noteJobStarted(ctxB, rigA.config, jobId, OWNER_B);
    await ledger.readSettled(jobId);
  };
  await readyB('job-s6b1', 'BODY-S6-B1');
  await readyB('job-s6b2', 'BODY-S6-B2');
  // 「同一领取窗口」两冲刷：先后触发（取队列到投递间无 await 交错面，见设计 §3.4）。
  await ledger.releaseWait(tokenA, rigA.OWNER);
  await ledger.releaseWait(tokenB, OWNER_B);
  assert.equal(agentB.calls.length, 2, 'B 队两项全部投递成功');
  for (const id of ['job-s6b1', 'job-s6b2']) {
    assert.ok(ledger.jobs.get(id).deliveredFact !== null, `${id}（B 队）交付事实保持`);
  }
  assert.ok(ledger.jobs.get('job-s6a1').deliveredFact !== null, 'A 队第一项保持交付');
  assert.ok(ledger.jobs.get('job-s6a2').deliveredFact === null, 'A 队失败项按预期回滚');
});

hostTest('S7 注册表缺失分支回归：整队回滚行为不变', async () => {
  const rig = sRig({ agentsGet: () => undefined });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-s7a', 'BODY-S7-A');
  await rig.readyJob('job-s7b', 'BODY-S7-B');
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 0, '注册表缺失：零通道调用');
  for (const id of ['job-s7a', 'job-s7b']) {
    const entry = ledger.jobs.get(id);
    assert.ok(entry.deliveredFact === null, `${id} 整队回滚（registry miss 语义不变）`);
    assert.notEqual(entry.buffer, '', `${id} 正文退回缓冲`);
  }
});

// ═══ r15 验收缺陷：认领生命周期／读取失败注记／条目上限（受控回归）═══
//
// REC 系列（lib/delivery.js 的 ledger 级回归，REL-RECOVER-02／REL-READ-02／
// REL-SEND-02／REL-BATCH-02）：全部走 sRig 的受控通道（busy＝逐条 inject），
// 等待出口的批语义经 claimWait/releaseWait/closeBatchIfIdle 显式驱动——
// closeBatchIfIdle 即「等待返回全部提交后的关批判定」，关批后恢复全额批预算。

hostTest('REC-A：完成消息载体 partial——认领在接受点释放，关批后续段整条领取、不重发首尾、不重读宿主（REL-RECOVER-02）', async () => {
  const rig = sRig({ budget: 8 });
  const { truncate, omittedMiddle } = await import('../lib/output.js');
  const readCalls = [];
  const realRead = rig.ctx.jobs.read;
  rig.ctx.jobs.read = async (jobId) => { readCalls.push(jobId); return realRead(jobId); };
  // 结算读取成功且无活等待 ⇒ readSettled 内即走完成消息路径（预算 8 < 正文 12
  // ⇒ 截断交付：首尾保留，中段留缓冲）。
  await rig.readyJob('job-rec-a', 'ABCDEFGHIJKL');
  assert.equal(rig.calls.inject.length, 1, '完成消息恰一条（忙通道逐条 inject）');
  const first = textOf(rig.calls.inject[0]);
  assert.match(first, /job-rec-a/, '状态行在场');
  const entry = ledger.jobs.get('job-rec-a');
  // 认领生命周期（REL-RECOVER-02）：宿主接受点（inject 正常返回）释放认领——
  // 修前认领滞留，窗口内其他载体只见状态行、续段无法恢复。
  assert.equal(entry.claimedBy, null, '认领在宿主接受点已释放');
  assert.equal(entry.deliveredFact.partial, true, '截断交付置 partial 事实');
  const expectedMiddle = omittedMiddle('ABCDEFGHIJKL', 8);
  assert.equal(entry.buffer, expectedMiddle, '省略中段按原文留缓冲');
  assert.ok(truncate('ABCDEFGHIJKL', 8, 'en').text !== 'ABCDEFGHIJKL', '前置：份额确实截断');
  // 等待出口关批判定＋窗口闭合证据①（§2.6：在册清空 ∧ 领取事件——装置经
  // listeners 触发宿主同点事件）→ 零等待领取续段（full 预算）：只交付中段，不重发首尾。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.length, 1, 'partial 续段条目进批（事实的 partial 例外）');
  assert.equal(delivered[0].text, expectedMiddle, '续段＝省略中段原文');
  assert.equal(delivered[0].truncated, false, '关批后恢复全额预算：续段完整交付');
  assert.equal(entry.buffer, '', '续段交付清空缓冲');
  assert.equal(entry.deliveredFact.partial, undefined, '完全交付覆盖事实');
  // 宿主一次性 result 只消费一次（读取计数锚定——续段恢复不重读宿主）。
  assert.equal(readCalls.filter((id) => id === 'job-rec-a').length, 1,
    '宿主 jobs.read 对该作业只调用一次（一次性 result 单次消费）');
  const again = ledger.collectBatch(rig.OWNER, {});
  assert.equal(again.delivered.length, 0, '完全交付后不再有条目（不重复交付）');
});

hostTest('REC-B：完成消息回滚保缓冲与追加增量——凭据四字段（original/remainder）使装配后增量不丢（REL-RECOVER-02）', async () => {
  const rig = sRig({ budget: 8 });
  // readSettled 即投首条截断完成消息（partial 形态前置）。
  await rig.readyJob('job-rec-b', 'HEAD' + 'm'.repeat(24) + 'TAIL');
  const entry = ledger.jobs.get('job-rec-b');
  assert.equal(rig.calls.inject.length, 1, '截断完成消息已投（前置）');
  assert.ok(entry.buffer.length > 0, '中段留缓冲（前置：partial 形态）');
  // 关批判定＋闭合证据①后再次装配（模拟下一等待出口领取），随后模拟通道失败
  // 回滚：装配后缓冲＝remainder；再追加增量（模拟 readIncremental/保活链新读）
  // 后回滚，凭据必须恢复「装配前原文＋追加增量」——修前凭据丢弃 remainder，
  // 回滚退成「空 original ＋ tail」，装配份额（中段原文）永久丢失。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.length, 1, '续段装配成功（前置）');
  entry.buffer += 'APPENDED-INCREMENT';
  ledger.undoClaim(rig.OWNER, delivered);
  const expected = (delivered[0].original ?? '') + 'APPENDED-INCREMENT';
  assert.equal(entry.buffer, expected,
    '回滚退回装配前原文＋装配后追加增量（original/remainder 凭据）');
  assert.equal(entry.claimedBy, null, '回滚撤销认领');
  // 回滚恢复装配前的交付事实（RC-G6）：首条截断完成消息已被接受——首尾已付，
  // 续段只经等待载体重投、不由完成消息补投；修前这里清空事实（凭据不带装配前
  // 事实），续段会被完成消息路径当作首次交付再投。
  assert.deepEqual(entry.deliveredFact, { via: 'message', partial: true },
    '回滚恢复装配前的交付事实（首条截断完成消息的部分交付）');
});

hostTest('REC-C：空正文条目注入失败回滚——凭据不带 original，缓冲保持、事实清除、可重投（REL-SEND-02）', async () => {
  const rig = sRig({ injectFailsAt: 1 });
  // readSettled 即投：空正文状态行消息，inject 失败 ⇒ 回滚。
  await rig.readyJob('job-rec-c', '');
  const entry = ledger.jobs.get('job-rec-c');
  assert.equal(rig.calls.inject.length, 1, '注入尝试恰一次（失败）');
  assert.equal(entry.buffer, '', '空正文回滚后缓冲仍为空（不误造正文）');
  assert.equal(entry.claimedBy, null, '回滚撤销认领');
  assert.equal(entry.deliveredFact, null, '回滚清事实——空输出作业的结局不得被误记已交付');
  // 通道修复后（failOnce 已消耗）：让位终局复查触发重投——状态行可见。
  const token = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '重投：空正文状态行一条');
  assert.match(textOf(rig.calls.inject[1]), /job-rec-c/, '空正文条目重投在场');
  assert.match(textOf(rig.calls.inject[1]), /0 chars|0 字符/, '状态行零字符形态');
  // 新作业结算 ⇒ 独立完成消息（正文路径不受回滚残留影响）。
  await rig.readyJob('job-rec-c2', 'BODY-AFTER-FIX');
  assert.equal(rig.calls.inject.length, 3, '新作业正文独立投递');
  assert.match(textOf(rig.calls.inject[2]), /BODY-AFTER-FIX/, '新作业正文交付');
});

hostTest('REC-D：条目上限对空正文条目同样生效——12 条空输出作业一批至多 10 条，余者延后说明＋等待载体领取（REL-BATCH-02）', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 12; i += 1) {
    await rig.readyJob(`job-rec-d${String(i).padStart(2, '0')}`, '');
  }
  await ledger.releaseWait(token, rig.OWNER);
  // 修前形态：条目上限只对非空正文生效 ⇒ 12 条空正文状态行一次全发。修后：
  // 10 条状态行进批，第 11/12 条不认领、不投注记本体，各投一条延后说明。
  assert.equal(rig.calls.inject.length, 12,
    `10 条状态行 + 2 条延后说明（实得 ${String(rig.calls.inject.length)}）`);
  const batchTexts = rig.calls.inject.slice(0, 10).map(textOf);
  assert.ok(batchTexts.every((text) => /0 chars/.test(text)), '前 10 条都是状态行（零字符形态）');
  assert.ok(!batchTexts.some((text) => /job-rec-d1[12]/.test(text)), '第 11/12 条不在本批');
  for (const text of rig.calls.inject.slice(10).map(textOf)) {
    assert.match(text, /did not fit this batch|未排进当前交付批次/, '延后说明形态');
    assert.match(text, /wait_ms=0/, '延后说明给领取出路');
  }
  // 关批判定＋闭合证据①（§2.6）→ 额度延后条目不参加完成消息补投
  //（deferredByQuota）：再开窗口也不投，剩余状态行由等待载体交付。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 12, '复查不补投额度延后条目（等待载体负责）');
  const second = ledger.collectBatch(rig.OWNER, {});
  assert.deepEqual(second.delivered.map((item) => item.jobId), ['job-rec-d11', 'job-rec-d12'],
    '剩余两条状态行经等待载体交付（FIFO）');
});

hostTest('REC-E：字符预算耗尽但条目未满——空正文条目仍按状态行交付，不因预算延后（REL-BATCH-02 反向）', async () => {
  const rig = sRig({ budget: 8 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rec-e1', 'XXXXXXXX'); // 恰耗尽预算（8/8）
  await rig.readyJob('job-rec-e2', ''); // 空正文：预算为零也不延后
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2,
    '两条都投：预算只约束非空正文（修前把空正文也按预算延后）');
  assert.match(textOf(rig.calls.inject[0]), /XXXXXXXX/, '非空正文消耗预算');
  assert.match(textOf(rig.calls.inject[1]), /job-rec-e2/, '空正文以状态行同窗交付');
});

// ── CRE 系列（ACCEPT-BATCH-01，设计 §2.6「批次与窗口」：创建认领）──────────
// 创建类调用（async_run/async_workflow）在 execute 同步前缀登记「在途创建」；
// 窗口成员＝活等待∪在途创建。认领在场：closeBatchIfIdle 不关批、#deliverIfNoWait
// 让位；认领清空＝窗口空闲，先让位终局复查、后关批（与等待返回路径同序）。

hostTest('CRE-1：创建认领压窗口——等待返回不复查、关批不生效；认领清空才复查＋关批', async () => {
  const rig = sRig({ budget: 8 });
  const waitToken = ledger.claimWait(rig.OWNER);
  const creation = ledger.claimCreation(rig.OWNER, 'run');
  // 就绪条目在活等待下延后（不直投）。
  await rig.readyJob('job-cre-a', 'XY');
  assert.equal(rig.calls.inject.length, 0, '活等待在场 ⇒ 就绪条目不直投（前置）');
  // 等待载体领取：装配开批（批次对象在场、预算被消耗）。
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.length, 1, '等待载体装配成功（前置）');
  const subject = ledger.subjects.get(rig.OWNER);
  assert.notEqual(subject.batch, null, '装配后批次在场（前置）');
  // 认领在场：等待返回不触发让位复查。
  await ledger.releaseWait(waitToken, rig.OWNER);
  assert.equal(rig.calls.inject.length, 0, '在途创建压住让位复查——不投完成消息');
  // 认领在场：关批不生效（窗口未空闲）。
  ledger.closeBatchIfIdle(rig.OWNER);
  assert.notEqual(subject.batch, null, '在途创建压住关批——批次仍开');
  // 认领清空＝窗口空闲：复查（无待投）＋关批判定；关批还须闭合证据①（§2.6
  // ——生产＝宿主领取/收尾/步边界事件，装置经 listeners 同点触发）。
  await ledger.releaseCreation(creation, rig.OWNER);
  fireClaimed(rig);
  assert.equal(subject.batch, null, '认领清空 ＋ 闭合证据 ⇒ 复查后关批（下一批恢复全额预算）');
});

hostTest('CRE-2：同窗多创建——逐个注销不复查，末个注销才让位终局复查', async () => {
  const rig = sRig({ budget: 4000 });
  const c1 = ledger.claimCreation(rig.OWNER, 'run');
  const c2 = ledger.claimCreation(rig.OWNER, 'workflow');
  await rig.readyJob('job-cre-b1', 'BODY-ONE');
  await rig.readyJob('job-cre-b2', 'BODY-TWO');
  assert.notEqual(c1, c2, '认领令牌互异');
  await ledger.releaseCreation(c1, rig.OWNER);
  assert.equal(rig.calls.inject.length, 0, '仍有在途创建 ⇒ 窗口不空闲、不复查');
  await ledger.releaseCreation(c2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '末个认领注销 ⇒ 让位终局复查投全部就绪条目');
  assert.match(textOf(rig.calls.inject[0]), /BODY-ONE/, '条目 1 正文在场');
  assert.match(textOf(rig.calls.inject[1]), /BODY-TWO/, '条目 2 正文在场');
});

hostTest('CRE-3：窗口空闲序＝先复查后关批——复查在旧批上只产延后注记，关批后下一载体全预算交续段', async () => {
  const { omittedMiddle } = await import('../lib/output.js');
  const rig = sRig({ budget: 8 });
  const waitToken = ledger.claimWait(rig.OWNER);
  const creation = ledger.claimCreation(rig.OWNER, 'run');
  // 16 字符正文、预算 8：复查交截断完成消息（首 8 字符），中段恰 8 字符＝
  // 单批全额——关批后下一载体以新批全额预算完整交回（不二次截断）。
  await rig.readyJob('job-cre-c', 'HEAD' + 'm'.repeat(8) + 'TAIL');
  await ledger.releaseWait(waitToken, rig.OWNER);
  await ledger.releaseCreation(creation, rig.OWNER);
  const entry = ledger.jobs.get('job-cre-c');
  assert.equal(rig.calls.inject.length, 1, '让位复查投一条截断完成消息');
  assert.equal(entry.deliveredFact.partial, true, 'partial 事实（前置：截断交付）');
  const expectedMiddle = omittedMiddle('HEAD' + 'm'.repeat(8) + 'TAIL', 8);
  assert.equal(entry.buffer, expectedMiddle, '省略中段按原文留缓冲');
  // 关批判定在复查之后（releaseCreation 内序），闭合证据①随后到达（§2.6——
  // 装置经 listeners 同点触发生产事件）。
  fireClaimed(rig);
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null,
    '复查后批次已关（关批在复查之后）——下一载体恢复全额预算');
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.length, 1, '续段条目进批（partial 例外）');
  assert.equal(delivered[0].text, expectedMiddle, '续段＝省略中段原文');
  assert.equal(delivered[0].truncated, false, '全额预算：续段完整交付（F8 的账本级镜像）');
});

hostTest('CRE-4：回合收尾清扫中止认领——只清集合成员、不触发交付；未中止认领存活', async () => {
  const rig = sRig({ budget: 4000 });
  const abortCtl = new AbortController();
  const aborted = ledger.claimCreation(rig.OWNER, 'run', abortCtl.signal);
  const live = ledger.claimCreation(rig.OWNER, 'run');
  await rig.readyJob('job-cre-d', 'BODY-SWEEP');
  abortCtl.abort();
  const stop = rig.listeners.get('agent/turn-stopping');
  assert.equal(typeof stop, 'function', '装置挂有 turn-stopping 监听（前置）');
  stop({ agent: { id: rig.OWNER } });
  const subject = ledger.subjects.get(rig.OWNER);
  assert.ok(!subject.inFlightCreations.has(aborted), '中止认领被清扫');
  assert.ok(subject.inFlightCreations.has(live), '未中止认领存活（悬挂调用的 finally 是正规出口）');
  assert.equal(rig.calls.inject.length, 0, '清扫不触发交付');
  // 存活认领仍压窗口；其注销（execute 真正退出）是复查的正规出口。
  await ledger.releaseCreation(live, rig.OWNER);
  assert.equal(rig.calls.inject.length, 1, '末个认领注销 ⇒ 复查投递（幂等：清扫后注销对空集）');
  assert.match(textOf(rig.calls.inject[0]), /BODY-SWEEP/, '正文经正规出口交付');
});

hostTest('CRE-5：注销幂等与主体隔离——未知主体/重复注销 no-throw；认领集合按主体互不影响', async () => {
  const rig = sRig({ budget: 8 });
  // 未知主体：subjects 无此键 ⇒ 直接返回，不抛。
  await ledger.releaseCreation({}, 'nobody');
  const token = ledger.claimCreation(rig.OWNER, 'run');
  await ledger.releaseCreation(token, rig.OWNER);
  await ledger.releaseCreation(token, rig.OWNER); // 幂等重注：空集上再删一次无效果
  assert.equal(ledger.subjects.get(rig.OWNER).inFlightCreations.size, 0, '重复注销不残留');
  // 主体隔离：另一主体的认领不压本主体窗口。
  const other = ledger.claimCreation('at-s-other', 'run');
  await rig.readyJob('job-cre-e', 'BODY-ISO');
  const waitToken = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(waitToken, rig.OWNER);
  assert.equal(rig.calls.inject.length, 1, '他主体认领不压本主体让位复查');
  assert.match(textOf(rig.calls.inject[0]), /BODY-ISO/, '正文照常交付');
  await ledger.releaseCreation(other, 'at-s-other');
});

// ═══ WN 系列（§2.6 领取窗口与批次识别重写）═══
// 窗口成员＝活等待∪在途创建；关批＝在册清空（必要条件）∧ 窗口闭合证据
//（①领取 ②回合收尾 ③步边界——任一到达即闭合，最早证据胜）；证据闩锁
//（在册非空时闩而不消费）；无证据批停在「待闭合」——期间到达的本包调用
// 并入当前批（保守合批，静默不构成输入边界证据，SOL-BATCH-01-A／设计
// §2.6 证据 4）。装置经 sRig listeners 触发宿主同点事件
//（fireClaimed/firePreStep）。

hostTest('WN-1：同窗排队调用共享批预算——在册清空无证据不关批，后到装配只吃余量（修前红：等待返回即关批）', async () => {
  const rig = sRig({ budget: 60 });
  const token1 = ledger.claimWait(rig.OWNER);
  const subject0 = ledger.subjects.get(rig.OWNER); // 现读（claimWait 已建主体）
  await rig.readyJob('job-wn1a', 'A'.repeat(52));
  const first = ledger.collectBatch(rig.OWNER, {});
  assert.equal(first.delivered.length, 1, '前置：首批装配一条');
  assert.equal(first.delivered[0].truncated, false, '前置：52 ≤ 60 完整交付（余 8）');
  await ledger.releaseWait(token1, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  // 独立期望：两次装配之间没有任何宿主边界事件（同一步内的排队调用）——
  // 在册清空只是必要条件，无闭合证据批次保持开；旧形态「等待返回即关批」
  // 在此关批、后到者拿新批全额 60（双份预算形态），本断言必红。
  assert.notEqual(ledger.subjects.get(rig.OWNER).batch, null,
    '在册清空 ∧ 无闭合证据 ⇒ 批次仍开（保守合批）');
  // 同窗第二条（排队调用的装配）：只吃余量 8——chars＝计入预算的份额 take，
  // 不含附带的截断/省略标注行（TEXT-NOTE-01 口径），预算扣减同以 take 计。
  const token2 = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-wn1b', 'B'.repeat(52));
  const second = ledger.collectBatch(rig.OWNER, {});
  assert.equal(second.delivered.length, 1, '同窗后到条目照常进批（并入当前批）');
  const itemB = second.delivered.find((one) => one.jobId === 'job-wn1b');
  assert.ok(itemB !== undefined && itemB.truncated === true, '余量 8 < 52 ⇒ 截断（共享批预算，不另开新批）');
  assert.equal(itemB.original, 'B'.repeat(52), '截断凭据保整份原文（中段不丢）');
  assert.equal(ledger.subjects.get(rig.OWNER).batch.remaining, 0, '批余量恰耗尽（8 已付）');
  await ledger.releaseWait(token2, rig.OWNER);
  assert.ok(subject0 === ledger.subjects.get(rig.OWNER), '主体条目稳定（同一窗口对象）');
});

hostTest('WN-2：步边界证据关批——跨步骤的新调用取全额新批预算（①③证据同判据，最早证据胜）', async () => {
  const rig = sRig({ budget: 60 });
  const token1 = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-wn2a', 'A'.repeat(52));
  ledger.collectBatch(rig.OWNER, {});
  await ledger.releaseWait(token1, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  assert.notEqual(ledger.subjects.get(rig.OWNER).batch, null, '前置：无证据批次仍开（余 8）');
  // 就绪条目直建（不经 readSettled——无活等待时它会走完成消息路径先消耗余量，
  // 混淆「跨步新调用取全额」的断言面；直建＝就绪在册、无人投递）。
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-wn2b', rig.OWNER);
  const entryB = ledger.jobs.get('job-wn2b');
  entryB.terminal = { status: 'completed', exitCode: 0 };
  entryB.buffer = 'B'.repeat(52);
  entryB.readyAt = ledger.now();
  // 步边界证据③（rc.5 宿主在下一模型步组装前发 agent/pre-step）：在册已空，
  // 证据到达即闭合——两次装配之间隔着真实的宿主边界。
  firePreStep(rig);
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '证据③ ∧ 在册清空 ⇒ 关批');
  const pickup = ledger.collectBatch(rig.OWNER, {});
  const itemB = pickup.delivered.find((one) => one.jobId === 'job-wn2b');
  assert.ok(itemB !== undefined && itemB.truncated === false, '新批全额 60：B 完整交付（52 ≤ 60）');
  assert.equal(itemB.text, 'B'.repeat(52), '正文完整（无省略中段）');
  // 证据①（领取）同判据：再关一次批后，A 无续段（已全额直付）、B 已完整——
  // 两条都无新增，批不再持有未交付内容。
  fireClaimed(rig);
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '证据①同判据关批（最早证据胜）');
});

hostTest('WN-3：证据闩锁——证据在册非空时闩而不消费，在册清空即闭合（无需证据与清空同时在场）', async () => {
  const rig = sRig({ budget: 4000 });
  const token1 = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-wn3a', 'WN3-BODY');
  ledger.collectBatch(rig.OWNER, {});
  const subject = ledger.subjects.get(rig.OWNER);
  assert.notEqual(subject.batch, null, '前置：装配后批次在场');
  // 独立期望：宿主边界事件与窗口成员离场的次序不保证同拍——证据先到（此刻
  // 活等待仍压住窗口）必须闩住不丢；成员离场路径消费闩完成闭合。「证据只在
  // 到达瞬间有效」的形态会把这条证据丢掉，窗口无限期停在待闭合（静默不构成
  // 输入边界证据，SOL-BATCH-01-A 后无其他关批路径）。
  fireClaimed(rig);
  assert.notEqual(subject.batch, null, '在册非空 ⇒ 证据①不立即关批（必要条件缺）');
  assert.equal(subject.windowEvidence, true, '证据已闩（在册非空时闩而不消费）');
  await ledger.releaseWait(token1, rig.OWNER);
  // 载体提交点（生产＝wait 工具在等待返回提交后调 closeBatchIfIdle）：在册已
  // 清空，此处只复查——没有再发任何事件，批次消费已闩证据闭合。
  ledger.closeBatchIfIdle(rig.OWNER);
  assert.equal(subject.batch, null, '在册清空消费已闩证据 ⇒ 关批（无新证据）');
  assert.equal(subject.windowEvidence, false, '闭合消费清闩（证据不跨窗口滞留）');
  // 反向防御：批对象缺席时证据不闩——旧证据不得闭合后续新开的窗口。
  firePreStep(rig);
  assert.equal(subject.windowEvidence, false, '无批可关 ⇒ 不闩（防旧证据闭合新窗）');
});

hostTest('WN-4：静默不构成输入边界证据（判据反例，SOL-BATCH-01-A）——同步骤两次调用间 1700 ms 非插件工作、无任何证据，批保持开放、后一调用只吃余量（修前红：静默复查窗届满关批、后一调用另取全额）', async () => {
  // 设计 §2.6 证据 4 受控反例（8.4 装置的同判据受控形态）：同一模型步骤的
  // 两次调用之间可以插入任意时长的非插件工作（普通计算、非本包调用）——静默
  // 只能证明「本包在册无活动」，不能证明「宿主当前输入已结束」。受控复现：
  // 份额 A 42 字符消耗批预算 60 的 42，等待返回提交后在册清空；间隔 1700 ms
  // （超过修前静默复查窗的全部门限——K=12 即时节拍 ∧ T_rt=1500 ms 时间下界）
  // 且不发任何输入边界证据（①②③ 均不触发），随后份额 B 42 字符到达——批
  // 必须仍开：B 只取得余量 18（合计 60，不超额）。修前形态（静默复查窗届满
  // 关批）在 1700 ms 间隔中关批、B 另开新批取得全额 60，两份正文合计 84 超
  // 单份 60，本锚必红。任何有限时长阈值都可被同步骤更慢的工作跨过——增大
  // 经验时长不构成修复，静默关批整体退役。
  const rig = sRig({ budget: 60 });
  const token1 = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-wn4a', 'A'.repeat(42));
  const first = ledger.collectBatch(rig.OWNER, {});
  assert.equal(first.delivered.length, 1, '前置：份额 A 装配（42 ≤ 60，余 18）');
  assert.equal(first.delivered[0].truncated, false, '前置：A 完整交付');
  await ledger.releaseWait(token1, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  assert.notEqual(ledger.subjects.get(rig.OWNER).batch, null,
    '前置：在册清空 ∧ 无证据 ⇒ 批待闭合（不武装任何定时器）');
  // 同一模型步骤两次调用之间的 1700 ms 普通非插件工作：超修前静默复查窗的
  // 全部门限（K ∧ T_rt），期间零输入边界证据。真实等待使修前的节拍与定时
  // 自然走完（若在，静默关批已发生）。
  await new Promise((resolve) => { setTimeout(resolve, 1700); });
  const subject = ledger.subjects.get(rig.OWNER);
  assert.notEqual(subject.batch, null,
    '1700 ms 静默 ∧ 无输入边界证据 ⇒ 批仍开（静默不构成证据——修前静默关批在此关批＝红）');
  assert.equal(subject.batch.remaining, 18, '批余量保持 18（未被静默复位）');
  // 同步骤后一调用（无证据间隔后到达）：并入当前批、只吃余量。
  const token2 = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-wn4b', 'B'.repeat(42));
  const second = ledger.collectBatch(rig.OWNER, {});
  const itemB = second.delivered.find((one) => one.jobId === 'job-wn4b');
  assert.ok(itemB !== undefined && itemB.truncated === true,
    'B 只取得余量 18（42 截断）——合计恰 60 不超额（修前：另取全额 60、合计 84 超 60＝红）');
  assert.equal(itemB.original, 'B'.repeat(42), '截断凭据保整份原文（中段不丢）');
  assert.equal(subject.batch.remaining, 0, '批余量恰耗尽（18 已付）');
  // 对照收尾：真实证据到达即闭合——B 的截断中段此后按新批全额续取（与 WN-2
  // 跨步骤判据同款，防「批永开」误读为滞留）。
  await ledger.releaseWait(token2, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  firePreStep(rig);
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '证据③到达 ⇒ 关批（续段新批全额）');
});

hostTest('WN-5：证据③被动放行契约——(payload, next) 瀑布形态记证据后原样放行', async () => {
  // rc.5 的步边界瀑布以 (payload, next) 双参调用监听器：监听器记证据后必须
  // `return next()`——next 恰被调一次、返回值原样透传、载荷零改动、不拒绝
  //（把监听器改成拒绝/吞返回值/代调多次/改写载荷，宿主步进链当场断，本锚
  // 必红）。现有装置 firePreStep（L3218）经单参形态只盖「next 缺席」分支
  //（记证据不代调）；本锚直接以双参瀑布形态驱动 sRig 捕获的监听器本体。
  const rig = sRig({ budget: 60 });
  await rig.readyJob('job-wn5', 'W'.repeat(30));
  ledger.collectBatch(rig.OWNER, {});
  const subject = ledger.subjects.get(rig.OWNER);
  assert.ok(subject.batch !== null, '前置：批在场且在册清空（证据到达即闭合可观测）');

  const listener = rig.listeners.get('agent/pre-step');
  assert.equal(typeof listener, 'function', '装置：pre-step 监听器在场');

  let nextCalls = 0;
  const sentinel = { marker: 'prestep-next-return' };
  const payload = { agent: { id: rig.OWNER }, turn: 2, step: 5 };
  const payloadCopy = structuredClone(payload);
  const result = listener(payload, () => { nextCalls += 1; return sentinel; });

  assert.equal(nextCalls, 1, 'next 恰被调一次（不代调多次、不吞调用）');
  assert.equal(result, sentinel, '监听器返回值＝next() 的返回值（原样透传，不换值不拒绝）');
  assert.deepEqual(payload, payloadCopy, '载荷零改动（不改写、不增删键）');
  assert.equal(subject.batch, null, '证据③照常登记——在册清空 ⇒ 窗口闭合（放行不碍记证据）');

  // 无在册账面的主体：被动契约不因无关载荷变形（不抛错、next 照常恰一次）。
  let strayCalls = 0;
  const strayPayload = { agent: { id: 'wn5-unrelated' } };
  const strayCopy = structuredClone(strayPayload);
  const strayResult = listener(strayPayload, () => { strayCalls += 1; return sentinel; });
  assert.equal(strayCalls, 1, '无关主体：next 照常恰一次');
  assert.equal(strayResult, sentinel, '无关主体：返回值照常透传');
  assert.deepEqual(strayPayload, strayCopy, '无关主体：载荷零改动');
});

hostTest('REC-F：无活等待的读取失败——注记三要素（真实结局＋失败标记＋重试出路）经完成消息可见，不置已交付事实（REL-READ-02）', async () => {
  const rig = sRig({ injectFailsAt: 0 });
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-f', rig.OWNER);
  const entry = ledger.jobs.get('job-rec-f');
  entry.terminal = { status: 'completed' };
  // 读取持续失败：readSettled 捕获 → readFailed 定论 → #deliverIfNoWait 注记。
  const realRead = rig.ctx.jobs.read;
  rig.ctx.jobs.read = async () => { throw new Error('registry read exploded'); };
  await ledger.readSettled('job-rec-f');
  assert.equal(entry.readFailed, true, '读取失败定论置位');
  assert.equal(rig.calls.inject.length, 1, '注记恰一条（完成消息通道）');
  const notice = textOf(rig.calls.inject[0]);
  // 三要素：真实结局（状态行）＋读取失败标记＋重试出路（V1：走完整渲染管线，
  // 修前只有单行标记）。
  assert.match(notice, /job-rec-f/, '真实结局在场（终态状态行）');
  assert.match(notice, /\[read failed\]|\[读取失败\]/, '读取失败标记在场');
  assert.match(notice, /Retry async_wait|可重试 async_wait|— async_wait\(targets=/, '重试出路在场');
  assert.match(notice, /unconfirmed|未经确认/, '消费未确认措辞在场（不承诺安全重试）');
  assert.equal(entry.deliveredFact, null, '注记不置已交付事实（重试成功后正文仍可首次交付）');
  assert.equal(entry.claimedBy, null, '注记接受后认领释放');
  assert.equal(entry.readFailedNoted, true, '一次性占位置位（跨载体）');
  // 让位复查不重复通知：同一次失败的占位在后续扫描中被抑制。
  const token = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 1, '同一次失败不重复通知（readFailedNoted 一次性）');
  // 读取恢复：正文经完成消息首次交付，注记不重发。
  rig.reads.set('job-rec-f', { chunks: [{ channel: 'stdout', text: 'RECOVERED-BODY' }] });
  rig.ctx.jobs.read = realRead;
  await ledger.readSettled('job-rec-f');
  assert.equal(entry.readFailed, false, '成功读取清失败态');
  assert.equal(rig.calls.inject.length, 2, '恢复后的正文交付恰一条');
  assert.ok(textOf(rig.calls.inject[1]).includes('RECOVERED-BODY'), '正文在场');
  assert.ok(!/\[read failed\]|\[读取失败\]/.test(textOf(rig.calls.inject[1])), '正文交付不带失败标记');
});

hostTest('READF-01：读取失败注记的完整重试调用在长作业标识下不被截断（READF-NOTE-LEN-01）', async () => {
  const rig = sRig({});
  // 真实形态为 kind 前缀＋16 位十六进制随机后缀，本包所见前缀最长
  // async-workflow-＝15 字符 → 最长约 31；31 字符 id 下 en 定向变体（「不代表
  // 结果为空」加长后固定约 147 字符）补 wait_ms=0 后约 190 ≤200 完整在场。
  // 44 字符安全线腿：定向放不下时降 .noTarget——裸 id＋点名重试（wait_ms=0）
  // ＋job_list 出路仍完整可执行（修前英文档模板固定 188 字符、44 字符 id 超界
  // 截断，重试调用整体缺失）。
  const longId = `job-readf-${'x'.repeat(21)}`;
  assert.equal(longId.length, 31, '前置：作业 id 恰 31 字符（真实形态上限）');
  ledger.noteJobStarted(rig.ctx, rig.config, longId, rig.OWNER);
  const entry = ledger.jobs.get(longId);
  entry.terminal = { status: 'completed' };
  rig.ctx.jobs.read = async () => { throw new Error('registry read exploded'); };
  await ledger.readSettled(longId);
  assert.equal(rig.calls.inject.length, 1, '注记恰一条（完成消息通道）');
  const notice = textOf(rig.calls.inject[0]);
  assert.ok(notice.includes(longId), '完整作业 id 在场（不截半）');
  assert.ok(notice.includes(`id:"${longId}"`), '重试调用内的作业标识完整在场（31 字符真实上限内定向档保持）');
  assert.match(notice, /\[read failed\]|\[读取失败\]/, '读取失败标记在场');
  assert.match(notice, /wait_ms=0\)\.$/, '重试调用完整收尾且显式传 wait_ms=0（可执行形态；修前截断必红）');
  assert.match(notice, /Retry async_wait|可重试 async_wait|— async_wait\(targets=/, '重试出路在场');
});

hostTest('READF-02：44 字符安全线——定向放不下降 .noTarget；50 字符连 .noTarget 也放不下时 .minimal 出路完整可执行（job_list＋按编号点名重试）', async () => {
  const rig = sRig({});
  // 腿一（44 字符）：定向档 218>200 → .noTarget（198）。真实量取：en 31/44/50
  // → 定向 198／noTarget 198／minimal 175（zh 由 NI-1 覆盖）。
  const longId = `job-readf2-${'x'.repeat(33)}`;
  assert.equal(longId.length, 44, '前置：作业 id 恰 44 字符（安全线）');
  ledger.noteJobStarted(rig.ctx, rig.config, longId, rig.OWNER);
  const entry = ledger.jobs.get(longId);
  entry.terminal = { status: 'completed' };
  rig.ctx.jobs.read = async () => { throw new Error('registry read exploded'); };
  await ledger.readSettled(longId);
  assert.equal(rig.calls.inject.length, 1, '注记恰一条（完成消息通道）');
  const notice = textOf(rig.calls.inject[0]);
  assert.ok(!notice.includes('...'), '注记行未被 clampNote 裁尾（200 档只约束注记行；状态行含长 id 不入该档）');
  assert.ok(notice.includes(longId), '状态行的作业 id 完整在场（不截半、可复制）');
  assert.ok(!notice.includes('targets='), '44 字符＝.noTarget 档（定向调用放不下，降档而非截断）');
  assert.match(notice, /full id in job_list|job_list 取完整编号|job_list 可见完整编号/, 'job_list 取完整编号出路在场（统一可靠出路）');
  assert.match(notice, /retry async_wait naming this job with wait_ms=0|点名该作业以 async_wait\(wait_ms=0\) 重试/,
    '按作业点名重试出路完整可执行（显式 wait_ms=0）');
  // 腿二（50 字符）：noTarget 亦超界 → .minimal（175；job_list 出路仍完整）。
  const longId2 = `job-readf3-${'x'.repeat(39)}`;
  assert.equal(longId2.length, 50, '前置：作业 id 恰 50 字符');
  ledger.noteJobStarted(rig.ctx, rig.config, longId2, rig.OWNER);
  const entry2 = ledger.jobs.get(longId2);
  entry2.terminal = { status: 'completed' };
  await ledger.readSettled(longId2);
  assert.equal(rig.calls.inject.length, 2, '第二条注记恰一条');
  const notice2 = textOf(rig.calls.inject[1]);
  assert.ok(!notice2.includes('targets='), '50 字符＝.minimal 档（无定向调用形）');
  const noteLine2 = notice2.split('\n').find((line) => line.includes('[read failed]'));
  assert.ok(noteLine2 !== undefined, 'minimal 档注记行在场');
  assert.ok(!noteLine2.includes(longId2), '注记行不携带长 id（状态行照常完整携带；id 由 job_list 出路补足）');
  assert.match(notice2, /job_list shows the full id|job_list 可见完整编号/, 'minimal 档 job_list 出路在场');
  assert.match(notice2, /retry async_wait\(wait_ms=0\) naming that id|按编号点名 async_wait\(wait_ms=0\) 重试/,
    'minimal 档按编号点名重试完整可执行（显式 wait_ms=0）');
});

hostTest('REC-G：读取失败再失败——新失败定论清占位恢复通知（每次失败至多一条，不跨载体堆积）', async () => {
  const rig = sRig({});
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-g', rig.OWNER);
  const entry = ledger.jobs.get('job-rec-g');
  entry.terminal = { status: 'completed' };
  rig.ctx.jobs.read = async () => { throw new Error('read fail 1'); };
  await ledger.readSettled('job-rec-g');
  assert.equal(rig.calls.inject.length, 1, '第一次失败通知一条');
  // 第二次尝试仍失败：失败定论清占位 → 新通知（按次一次性，不按条目一次性）。
  await ledger.readSettled('job-rec-g');
  assert.equal(rig.calls.inject.length, 2, '新失败定论 ⇒ 新通知（占位在新定论时清除）');
  // 第三次同样失败：仍按次一条。
  await ledger.readSettled('job-rec-g');
  assert.equal(rig.calls.inject.length, 3, '第三次失败 ⇒ 第三条通知');
});

hostTest('REC-H：满批后到达的读取失败结算——注记按条目上限延后（不认领、不清占位），注记本体由等待载体交付', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 10; i += 1) {
    await rig.readyJob(`job-rec-h${String(i).padStart(2, '0')}`, `BODY-H-${String(i)}`);
  }
  // 第 11 个：读取失败的结算——releaseWait 扫描构造时条目已达上限 ⇒ 延后说明。
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-h11', rig.OWNER);
  const entry = ledger.jobs.get('job-rec-h11');
  entry.terminal = { status: 'killed' };
  rig.ctx.jobs.read = async (jobId) => (jobId === 'job-rec-h11'
    ? Promise.reject(new Error('read fail'))
    : rig.reads.get(jobId));
  await ledger.readSettled('job-rec-h11');
  await ledger.releaseWait(token, rig.OWNER);
  // 10 条正文 + 1 条延后说明（不是注记本体——注记按条目上限延后）。
  assert.equal(rig.calls.inject.length, 11,
    `10 条正文 + 1 条延后说明（实得 ${String(rig.calls.inject.length)}）`);
  const last = textOf(rig.calls.inject[10]);
  assert.match(last, /job-rec-h11/, '延后说明点名作业');
  assert.match(last, /wait_ms=0/, '延后说明给领取出路');
  assert.ok(!/\[read failed\]|\[读取失败\]/.test(last), '失败注记本体不在本批（I2：只投延后说明）');
  assert.equal(entry.claimedBy, null, '延后不认领');
  assert.equal(entry.readFailedNoted, false, '延后不清占位（下一批照常通知）');
  // 关批判定＋闭合证据①（§2.6）→ 额度延后的注记条目不参加完成消息补投
  //（deferredByQuota）：再开窗口也不投，注记本体由等待载体随批交回。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 11, '复查不补投额度延后的注记（等待载体负责）');
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  const noteItem = delivered.find((item) => item.jobId === 'job-rec-h11');
  assert.ok(noteItem !== undefined, '注记本体经等待载体随批交回');
  assert.equal(noteItem.readFailed, true, '读取失败注记形态（不冒充空结果）');
  assert.equal(entry.readFailedNoted, true, '交付后占位置位');
});

hostTest('REC-I：注记与正文完成消息同队列部分失败——注记回滚清占位可重投，已接受正文事实保持', async () => {
  const rig = sRig({ injectFailsAt: 2 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rec-i1', 'BODY-I-ACCEPTED');
  // 第二条：读取失败的注记（busy 逐条 inject 的第 2 条失败 ⇒ 注记回滚）。
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-i2', rig.OWNER);
  const entry = ledger.jobs.get('job-rec-i2');
  entry.terminal = { status: 'completed' };
  rig.ctx.jobs.read = async (jobId) => (jobId === 'job-rec-i2'
    ? Promise.reject(new Error('read fail'))
    : rig.reads.get(jobId));
  await ledger.readSettled('job-rec-i2');
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '第 1 条正文接受、第 2 条（注记）失败');
  const firstEntry = ledger.jobs.get('job-rec-i1');
  assert.equal(firstEntry.claimedBy, null, '已接受正文认领释放');
  assert.notEqual(firstEntry.deliveredFact, null, '已接受正文事实保持（不重现）');
  assert.equal(entry.claimedBy, null, '注记回滚撤销认领');
  assert.equal(entry.readFailedNoted, false, '注记回滚清占位（通知没送达，允许重投）');
  assert.equal(entry.deliveredFact, null, '注记条目不置事实');
  // 重投：注记本体送达。
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 3, '注记重投恰一条');
  assert.match(textOf(rig.calls.inject[2]), /\[read failed\]|\[读取失败\]/, '注记三要素重投在场');
  assert.equal(entry.readFailedNoted, true, '送达后占位置位');
});

hostTest('REC-K：完成消息载体回滚凭据四字段——装配后增量经原路保留（V2 防退化锚，修前红）', async () => {
  // 预算 8 < 正文 32 ⇒ 完成消息按截断形态装配（text≠original）——删凭据的
  // original 走「text 拼接」分支会把截断文本混进缓冲（红），删 remainder 丢
  // 装配后增量（红）：两字段同时受锚。
  const rig = sRig({ budget: 8 });
  const original = 'HEAD' + 'm'.repeat(24) + 'TAIL';
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rec-k', original); // 活等待在场：readSettled 不投
  const entry = ledger.jobs.get('job-rec-k');
  assert.equal(entry.buffer, original, '前置：装配前原文在缓冲');
  // 装配与回滚之间落入增量（模拟保活链/结算读取新到块）：通道抛错前追加——
  // 完成消息路径的凭据映射若丢 original/remainder（修前形态），回滚退成
  // 「截断文本拼接」或丢掉装配后增量，宿主一次性 result 已消费、正文永久缺损。
  const realInject = rig.agent.inject;
  rig.agent.inject = () => {
    entry.buffer += 'INC-AFTER-ASSEMBLY';
    throw new Error('channel refused');
  };
  await ledger.releaseWait(token, rig.OWNER); // 构造（claim＋takeShare 截断）→ flush → inject 抛错 → 回滚
  rig.agent.inject = realInject;
  const expected = original + 'INC-AFTER-ASSEMBLY';
  assert.equal(entry.buffer, expected,
    '回滚＝装配前原文＋装配后增量（完成消息载体凭据带 original/remainder）');
  assert.equal(entry.claimedBy, null, '回滚撤销认领');
  assert.equal(entry.deliveredFact, null, '回滚清事实（正文可重投）');
  assert.equal(rig.calls.inject.length, 0, '通道未送达（前置：记录器只在真通道上计数）');
  // 关批判定＋闭合证据①（§2.6）→ 下一批装配见到完整缓冲（凭据链完整性经装配的 original 再现）。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.length, 1, '重装配进批');
  assert.equal(delivered[0].original, expected, '下一批凭据的 original＝原文＋增量（缓冲未损）');
  assert.equal(delivered[0].truncated, true, '预算 8 仍截断（前置：本批未整条交清）');
});

hostTest('REC-L：读取失败注记回滚保非空缓冲——凭据不带 original（B1 防复发锚，修前红）', async () => {
  const rig = sRig({ injectFailsAt: 1 });
  const token = ledger.claimWait(rig.OWNER);
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-l', rig.OWNER);
  const entry = ledger.jobs.get('job-rec-l');
  // 形态：首等待 partial（中段留缓冲）后终态读取失败——readFailed 与非空缓冲并存。
  entry.terminal = { status: 'completed' };
  entry.buffer = 'MIDDLE-REMAINDER-XXXX';
  entry.readFailed = true;
  entry.deliveredFact = { via: 'wait', partial: true };
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 1, '注记投递尝试恰一次（失败）');
  assert.equal(entry.buffer, 'MIDDLE-REMAINDER-XXXX',
    '注记回滚保非空缓冲（凭据不带 original——修前空 original 分支会清空中段）');
  assert.equal(entry.readFailedNoted, false, '回滚清占位（未送达可重投）');
  assert.equal(entry.claimedBy, null, '回滚撤销认领');
  ledger.closeBatchIfIdle(rig.OWNER);
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '注记重投送达');
  assert.match(textOf(rig.calls.inject[1]), /\[read failed\]|\[读取失败\]/, '注记三要素在场');
  assert.equal(entry.buffer, 'MIDDLE-REMAINDER-XXXX', '注记送达不动缓冲（正文仍待成功读取后交付）');
});

hostTest('REC-M：闲通道 followup 失败——注记与正文整队回滚，缓冲与占位恢复（REC-L 的闲通道形）', async () => {
  const rig = sRig({ followupThrows: true, status: 'idle' });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rec-m1', 'BODY-M-IDLE');
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-m2', rig.OWNER);
  const entry = ledger.jobs.get('job-rec-m2');
  entry.terminal = { status: 'completed' };
  entry.buffer = 'MIDDLE-M-REMAINDER';
  entry.readFailed = true;
  entry.deliveredFact = { via: 'wait', partial: true };
  await ledger.releaseWait(token, rig.OWNER);
  // 空闲路径单次合并 followup、无部分接受：抛错＝整队回滚（正文退回、注记清占位）。
  assert.equal(rig.calls.followup.length, 1, '合并 followup 恰尝试一次（失败）');
  const body = ledger.jobs.get('job-rec-m1');
  assert.equal(body.buffer, 'BODY-M-IDLE', '正文整队回滚退回缓冲');
  assert.equal(body.claimedBy, null, '正文认领回滚');
  assert.equal(entry.buffer, 'MIDDLE-M-REMAINDER', '读取失败条目缓冲原样保留');
  assert.equal(entry.readFailedNoted, false, '注记占位回滚（允许重投）');
  assert.equal(entry.claimedBy, null, '注记认领回滚');
  // 通道修复后同窗口重投：合并一条送达。
  rig.agent.followup = (message) => { rig.calls.followup.push(message); };
  ledger.closeBatchIfIdle(rig.OWNER);
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.followup.length, 2, '重投合并一条 followup');
  const resent = textOf(rig.calls.followup[1]);
  assert.ok(resent.includes('BODY-M-IDLE'), '正文随重投送达');
  assert.match(resent, /\[read failed\]|\[读取失败\]/, '注记随重投送达');
});

hostTest('REC-L2：读取失败完成消息被宿主接受后丢弃——清占位、下一次载体重投（修前红）', async () => {
  // WAIT-READ-NOTICE-ROLLBACK-01：拒绝路径（inject／followup 抛错）已由 undoClaim
  // 清位；缺口在 `agent/inbox/discarded`——消息已被宿主接受、随后被丢弃（如用户
  // 取消回合）时从未进入任何输入，仍按「未送达」清位，下一次载体重投注记。
  const rig = sRig({});
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-l2', rig.OWNER);
  const entry = ledger.jobs.get('job-rec-l2');
  entry.terminal = { status: 'completed' };
  rig.ctx.jobs.read = async () => { throw new Error('read fail'); };
  await ledger.readSettled('job-rec-l2');
  assert.equal(rig.calls.inject.length, 1, '前置：读取失败注记一条');
  const message = rig.calls.inject[0];
  assert.match(textOf(message), /\[read failed\]|\[读取失败\]/, '前置：注记在场');
  assert.equal(entry.readFailedNoted, true, '前置：占位已置（宿主已接受）');
  const subject = ledger.subjects.get(rig.OWNER);
  assert.ok(subject.unclaimedSends.has(message.id), '前置：尾部登记在册（含作业 ID 列表）');
  assert.deepEqual(subject.unclaimedSends.get(message.id).jobs, ['job-rec-l2'],
    '尾部登记记录本消息的作业 ID');
  // 宿主接受后丢弃：尾部出册（既有语义）＋读取失败占位清位（本条新增）。
  rig.listeners.get('agent/inbox/discarded')({ agent: { id: rig.OWNER }, message: { id: message.id } });
  assert.equal(subject.unclaimedSends.has(message.id), false, '丢弃出册（既有语义）');
  assert.equal(entry.readFailedNoted, false, '丢弃清读取失败占位（修前仍为 true）');
  assert.equal(entry.buffer, '', '丢弃不动正文缓冲（本形态为空）');
  assert.equal(entry.deliveredFact, null, '丢弃不动交付事实');
  // 下一次交付尝试：让位终局复查按读取失败注记重投。
  const token = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '下一次交付尝试重投注记（修前零重投）');
  assert.match(textOf(rig.calls.inject[1]), /\[read failed\]|\[读取失败\]/, '重投仍是读取失败注记');
  assert.equal(entry.readFailedNoted, true, '重投送达后占位复位');
});

hostTest('REC-L3：无关消息丢弃与领取后丢弃——不清读取失败占位、不重投（既有语义保持）', async () => {
  // 反例：清位只认「本消息的丢弃」。无关消息的丢弃不动占位；同 id 消息已随
  // 领取事件出册后再丢弃，同样不清位（消息可能已进入输入），不产生重投。
  // ① 无关消息的丢弃。
  {
    const rig = sRig({});
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-l3a', rig.OWNER);
    const entry = ledger.jobs.get('job-rec-l3a');
    entry.terminal = { status: 'completed' };
    rig.ctx.jobs.read = async () => { throw new Error('read fail'); };
    await ledger.readSettled('job-rec-l3a');
    assert.equal(rig.calls.inject.length, 1, '① 前置：注记一条');
    rig.listeners.get('agent/inbox/discarded')({ agent: { id: rig.OWNER }, message: { id: 'rec-l3-unrelated' } });
    assert.equal(entry.readFailedNoted, true, '① 无关消息丢弃不清占位');
    const token = ledger.claimWait(rig.OWNER);
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 1, '① 无关丢弃后不重投');
  }
  // ② 消息已被领取（登记出册）后收到同 id 丢弃。
  {
    const rig = sRig({});
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-l3b', rig.OWNER);
    const entry = ledger.jobs.get('job-rec-l3b');
    entry.terminal = { status: 'completed' };
    rig.ctx.jobs.read = async () => { throw new Error('read fail'); };
    await ledger.readSettled('job-rec-l3b');
    assert.equal(rig.calls.inject.length, 1, '② 前置：注记一条');
    const message = rig.calls.inject[0];
    fireClaimed(rig); // 领取事件：尾部登记按 message.id 出册
    assert.equal(entry.readFailedNoted, true, '② 领取不清占位');
    rig.listeners.get('agent/inbox/discarded')({ agent: { id: rig.OWNER }, message: { id: message.id } });
    assert.equal(entry.readFailedNoted, true, '② 领取后丢弃不清占位（登记已出册）');
    const token = ledger.claimWait(rig.OWNER);
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 1, '② 领取后丢弃不重投');
  }
});

hostTest('REC-N：非零退出码的读取失败注记——真实结局携带退出码行（三要素齐全）', async () => {
  const rig = sRig({});
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rec-n', rig.OWNER);
  const entry = ledger.jobs.get('job-rec-n');
  entry.terminal = { status: 'completed', exitCode: 1, detail: 'exit code: 1' };
  rig.ctx.jobs.read = async () => { throw new Error('read fail'); };
  await ledger.readSettled('job-rec-n');
  assert.equal(rig.calls.inject.length, 1, '注记恰一条');
  const notice = textOf(rig.calls.inject[0]);
  assert.match(notice, /job-rec-n/, '状态行在场');
  assert.match(notice, /exit code: 1|退出码：? ?1|non-zero|非零/, '非零退出码可见（终态细节走完整渲染管线）');
  assert.match(notice, /\[read failed\]|\[读取失败\]/, '读取失败标记在场');
  assert.match(notice, /Retry async_wait|可重试 async_wait|— async_wait\(targets=/, '重试出路在场');
});

hostTest('REC-O：让位终局复查不投 partial 续段——中段由等待载体恢复（REL-RECOVER-02）', async () => {
  const rig = sRig({ budget: 8 });
  const { omittedMiddle } = await import('../lib/output.js');
  await rig.readyJob('job-rec-o', 'ABCDEFGHIJKL'); // readSettled 即投截断首条
  const entry = ledger.jobs.get('job-rec-o');
  assert.equal(entry.deliveredFact.partial, true, '前置：partial 形态（首尾已付、中段留缓冲）');
  const middle = omittedMiddle('ABCDEFGHIJKL', 8);
  // partial 续段不参加完成消息补投（§2.6 部分交付不自动补投——已交付事实
  // 无例外阻断）：让位复查不投中段，续段由等待载体（含零等待领取）交付、
  // 不重发首尾。首条消息的批次在无活等待时按关批判定＋闭合证据①关闭。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const token = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 1, '续段不经完成消息补投（让位复查排除项）');
  const second = ledger.collectBatch(rig.OWNER, {});
  const middleItem = second.delivered.find((item) => item.jobId === 'job-rec-o');
  assert.ok(middleItem !== undefined, '续段经等待载体装配');
  assert.ok(middleItem.text.includes(middle), '中段原文在场');
  assert.ok(!middleItem.text.includes('ABC'), '不重发首段（已交付首尾阻断）');
  assert.equal(entry.buffer, '', '续段投出后缓冲清空');
  assert.equal(entry.deliveredFact.partial, undefined, '完全交付覆盖事实');
});

hostTest('REC-P：partial 后读取再失败——注记只报待领取份额，不声称「约 0 字符已附带」（读取失败形态的 trigger 不算附带）', async () => {  const rig = await buildRig('rec-p', [], { maxResultChars: 40 });
  try {
    const { ledger: led } = await import('../lib/delivery.js');
    const jobId = rig.ctx.jobs.start({
      kind: 'at-r57-cmd', label: 'partial then read fail', owner: rig.parent.id,
      run(job) {
        job.append(`HEAD-9-CHARS${'y'.repeat(160)}TAIL-10\n`);
        return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'exit code: 0' }) };
      }
    });
    // 首访截断（partial 事实，中段留缓冲）。
    const first = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(first.truncated, true, '前置：首访截断');
    const entry = led.jobs.get(jobId);
    assert.equal(entry.deliveredFact.partial, true, '前置：partial 事实');
    // 复合边界：保活链增量读取失败置 readFailed（账本级定论）——再访时该条
    // 目以「状态行＋重试出路」进批（正文 ''、chars 0），不得拼 partialDelivered。
    entry.readFailed = true;
    const second = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(second.status, 'completed');
    // 该形态批条目只带状态行与重试出路（正文 ''、chars 0）——出口 output 为空、
    // 由注记解释；核心断言：不得拼 partialDelivered。
    const note = second.note ?? '';
    assert.ok(!/attached with this batch/.test(note),
      '读取失败形态的 trigger 不算「已附带」——不得声称约 0 字符已随批附带');
    assert.match(note, /were not attached this time|本次未随附/,
      '仍为 partial ⇒ 只报待领取份额（partialPending）');
  } finally {
    await rig.dispose();
  }
});

hostTest('REC-Q：空输出作业首等不误报 alreadyDelivered——第二分支准入＝装配前已有交付事实（状态行 0 chars 即正确解释）', async () => {
  const rig = await buildRig('rec-q', [], { maxResultChars: 40 });
  try {
    const jobId = rig.ctx.jobs.start({
      kind: 'at-r57-cmd', label: 'empty output', owner: rig.parent.id,
      run(job) {
        job.append(''); // 空输出结算（touch/mkdir 类命令的形态）
        return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'exit code: 0' }) };
      }
    });
    // 首次等待（入口终态分支）：本次装配自置 {via:'wait'}——不得把它当
    // 「先前已交付」误报 alreadyDelivered（修前该形态无注记；放宽分支后曾误报，
    // 注记以 factBefore 为启用条件后恢复）。零等待同口径。
    const first = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(first.status, 'completed');
    const note1 = first.note ?? '';
    assert.ok(!/delivered earlier|先前已交付/.test(note1),
      '空输出首达不声称「结果此前已交付、空输出非无产出」——状态行 0 chars 即正确解释');
    // 复等（装配前事实在场）：空输出此时才由 alreadyDelivered 解释（R58 判据）。
    const second = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(second.status, 'completed');
    assert.match(second.note ?? '', /delivered earlier|先前已交付/,
      '复等空输出＝解释空 output（防误读为「完成且无输出」）');
  } finally {
    await rig.dispose();
  }
});

hostTest('REC-J：等待出口注记两分——续段附带给 partialDelivered（trigger.chars 口径），再截断并陈 partialPending；无续段不谎称（REL-RECOVER-02）', async () => {
  const rig = await buildRig('rec-j', [], { maxResultChars: 40 });
  try {
    const { ledger: led } = await import('../lib/delivery.js');
    const jobId = rig.ctx.jobs.start({
      kind: 'at-r57-cmd', label: 'partial notes', owner: rig.parent.id,
      run(job) {
        job.append(`HEAD-9-CHARS${'y'.repeat(160)}TAIL-10\n`);
        return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'exit code: 0' }) };
      }
    });
    // 首访：装配 40 份额截断（partial 事实，中段留缓冲）——首次交付不产生
    // partial 注记（factBefore 为空，无「已附带续段」可陈述）。
    const first = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(first.status, 'completed');
    assert.equal(first.truncated, true, '前置：首访截断（partial 形态）');
    assert.ok(first.note === undefined || !/attached with this batch/.test(first.note),
      '首次交付不声称续段已附带');
    const entry = led.jobs.get(jobId);
    assert.equal(entry.deliveredFact.partial, true, '前置：partial 事实');
    // 续访：trigger 携带续段（预算 40 < 缓冲 ⇒ 再截断）——双事实并陈：
    // 已附带份额（partialDelivered，chars＝装配条目份额＝批扣减口径，TEXT-NOTE-01
    // 后不含裁剪说明行）＋待领取份额（partialPending，chars＝剩余缓冲长度）。
    // 续访是跨步骤的新调用（§2.6）——先发步边界证据关批，续访批取全额预算。
    rig.firePreStep();
    const second = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(second.status, 'completed');
    assert.ok(second.output.length > 0, '续段正文随 output 附带');
    assert.match(second.note ?? '', /attached with this batch/, '已附带份额注记在场（partialDelivered）');
    assert.ok(second.note.includes('about 40 chars'),
      `chars 口径＝本批装配份额（批预算 40，＝计入额度的正文字符数）：partialDelivered 的数值与批扣减一致——output.length=${String(second.output.length)} 是渲染长度（含裁剪说明行），与份额有意不同`);
    assert.match(second.note ?? '', /about \d+ chars of the omitted middle were not attached this time/,
      '待领取份额并陈（partialPending）——只报其一即谎报');
    assert.ok(!second.output.includes('HEAD-9-CHARS'), '续段不重发首访已付正文');
    // 末段：续访直到整条装下（每次 40 份额）——最后一访只陈述附带份额
    //（无剩余 ⇒ 不再有 partialPending）；随后事实完全 ⇒ alreadyDelivered。
    let latest = second;
    for (let i = 0; i < 6 && latest.truncated === true; i += 1) {
      rig.firePreStep(); // 每次续访都是跨步骤的新调用（§2.6）：步边界证据关批取新批份额
      latest = await rig.waiter.execute(waitArgs(jobId), rig.exec());
      assert.equal(latest.status, 'completed', '续访按终态返回');
      assert.match(latest.note ?? '', /attached with this batch/, '附带份额注记在场');
      if (latest.truncated === true) {
        assert.match(latest.note ?? '', /were not attached this time/, '仍有剩余 ⇒ 并陈待领取份额');
      }
    }
    assert.equal(latest.truncated, false, '末访完整交付（循环收敛）');
    assert.ok(!/were not attached this time/.test(latest.note ?? ''), '无剩余 ⇒ 不再有 partialPending');
    const fourth = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.match(fourth.note ?? '', /already finished|先前已交付/, '完全已交付 ⇒ alreadyDelivered 解释空输出');
    assert.equal(fourth.output, '', '正文不重复出现');
  } finally {
    await rig.dispose();
  }
});

hostTest('WAIT-FAILED-OUTPUT-01：空输出失败作业的后续查询带「已交付」注记，failed 出口仍须通过 output.schema（修前必红）', async () => {
  const rig = await buildRig('fail-note');
  try {
    // 作业在启动阶段失败：没有退出码、没有输出（真机形态）。首访交付失败状态，
    // 第二次查询终态已交付、注释走 alreadyDelivered 分支——failed 出口因此可能
    // 携带 note；修前 failed 的 oneOf 分支没有 note，宿主报输出格式不合法，失败
    // 详情随整条结果一起丢失（WAIT-FAILED-OUTPUT-01）。
    const jobId = rig.ctx.jobs.start({
      kind: 'at-r57-cmd', label: 'failed before output', owner: rig.parent.id,
      run() {
        return { cancel() {}, done: Promise.resolve({ status: 'failed', detail: 'spawn ENOENT' }) };
      }
    });
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    const first = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(first.status, 'failed', '前置：启动失败的终态如实返回');
    assert.equal(first.output, '', '前置：失败作业没有输出');
    const second = await rig.waiter.execute(waitArgs(jobId), rig.exec());
    assert.equal(second.status, 'failed', '查询仍按失败终态返回');
    assert.match(second.note ?? '', /already finished|先前已交付/,
      '前置：failed 出口确实携带「已交付」注记');
    // checkedTool 已对每次返回做 output.schema 校验；这里显式再验一次，让本用例
    // 的回归目标（failed 分支缺 note ⇒ 匹配 0 支）在断言信息里直说。
    assertOutputShape(rig.waiter, second, 'failed + note');
    // 活性证明：把同一取值交给「删掉 note 的 failed 分支」（修前形态）必须被判
    // 违规——否则上面两条断言对 schema 缺口恒真。
    const schema = JSON.parse(JSON.stringify(rig.waiter.output.schema));
    const failedBranch = schema.oneOf.find((branch) => branch.properties?.status?.const === 'failed');
    delete failedBranch.properties.note;
    const violations = validateJsonSchemaValue(schema, JSON.parse(JSON.stringify(second)), 'value');
    assert.ok(violations.length > 0, '修前 failed 分支缺 note 的形态必须被判违规');
  } finally {
    await rig.dispose();
  }
});


// ═══ r16 验收缺陷：完成消息路径延后说明的批级限量（REL-NOTES-01）═══
//
// RN 系列（ledger 级受控回归）：完成消息路径两个超限分支（readFailed 超限与
// 正文超限）的延后说明每批至多 3 条逐条（delivery.deferredNotice）＋1 条聚合
// 摘要（delivery.deferredAggregate，不带 targets 的一并领取示例），同批同
// 作业去重，配额随窗口实际关闭复位（§2.6：在册清空 ∧ 闭合证据——装置经
// listeners 触发宿主事件）——修前
// 每个超限候选各投一条说明，条数与字符随同批候选数线性增长（验收受控反例：
// 100 候选 → 90 条说明、共 100 条物理消息、14949 字符）。

hostTest('RN-A：12 条空输出结算——10 状态行＋2 逐条延后说明（配额内不投聚合），行为与 REC-D 一致', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 12; i += 1) {
    await rig.readyJob(`job-rn-a${String(i).padStart(2, '0')}`, '');
  }
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 12, '10 状态行＋2 逐条说明（2 ≤ 配额 3，无聚合）');
  for (const text of rig.calls.inject.slice(10).map(textOf)) {
    assert.match(text, /did not fit this batch|未排进当前交付批次/, '逐条说明形态');
    assert.match(text, /wait_ms=0/, '领取出路照抄（定向示例）');
    assert.ok(!/also deferred|同样延后/.test(text), '配额内不投聚合');
  }
});

hostTest('RN-B：100 条空输出结算——物理消息恰 14（10＋3＋1），说明字符合计 ≤1500；关批后零补投、等待载体 FIFO 交付', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 100; i += 1) {
    await rig.readyJob(`job-rn-b${String(i).padStart(3, '0')}`, '');
  }
  await ledger.releaseWait(token, rig.OWNER);
  // 修前反例：90 条延后说明、共 100 条物理消息、14949 字符（线性无界）。
  assert.equal(rig.calls.inject.length, 14,
    `10 状态行＋3 逐条＋1 聚合（实得 ${String(rig.calls.inject.length)}，修前 100）`);
  const individual = rig.calls.inject.slice(10, 13).map(textOf);
  for (const text of individual) {
    assert.match(text, /did not fit this batch|未排进当前交付批次/, '逐条说明恰 3 条（配额）');
  }
  const aggregate = textOf(rig.calls.inject[13]);
  assert.match(aggregate, /were also deferred|同样延后/, '聚合摘要在场');
  assert.match(aggregate, /wait_ms=0/, '聚合带领取出路');
  assert.ok(!/targets=/.test(aggregate), '聚合示例不带 targets（一并领取全部就绪结果）');
  const notesText = [...individual, aggregate].join('\n');
  // 上限随 2.6「延后说明的可取得时机语义」事实组文本调升（COPY-C04b：旧时机
  // 说明 ≤800 → 时机组 ≤1500 → 额度条件事实组 ≤1600＝4 条 × 400 专用档）：
  // 锚定的是说明体量有界（3 逐条＋1 聚合、与候选数无关），数值固定可测；条数
  // 线性回归由上方恰 14 条物理消息判据承担。
  assert.ok(notesText.length <= 1600, `说明字符合计 ${String(notesText.length)} ≤ 1600（4×400 专用档，数值固定可测）`);
  // 未逐一说明的候选不静默丢失：内容在缓冲（空正文零内容）；额度延后条目
  // 不参加完成消息补投（deferredByQuota）——再开窗口零补投，由等待载体交付。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 14, '复查零补投（额度延后条目由等待载体负责）');
  const second = ledger.collectBatch(rig.OWNER, {});
  assert.equal(second.delivered.length, 10, '等待载体交付下一批 10 条（FIFO）');
  assert.equal(second.delivered[0].jobId, 'job-rn-b011', 'FIFO：第 11 条最先交付');
});

hostTest('RN-C：非空正文超限两形态——预算 1 只容 1 条（1＋3＋1＝5）；预算充足由条目上限触发（10＋3＋1＝14）；延后正文留缓冲可恢复', async () => {
  // 形态①：正文预算 1——首条 1 字符整装（批剩余归零），其余 99 条整条延后。
  {
    const rig = sRig({ budget: 1 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-rn-c1', 'X');
    for (let i = 2; i <= 100; i += 1) {
      await rig.readyJob(`job-rn-c${String(i).padStart(3, '0')}`, 'Y');
    }
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 5, '1 条目＋3 逐条＋1 聚合＝5（预算耗尽触发）');
    assert.ok(textOf(rig.calls.inject[0]).includes('X'), '唯一条目带正文');
    assert.equal(ledger.jobs.get('job-rn-c1').deliveredFact.via, 'message', '首条完整交付（1 字符未截断）');
    for (const id of ['job-rn-c002', 'job-rn-c050', 'job-rn-c100']) {
      const entry = ledger.jobs.get(id);
      assert.equal(entry.buffer, 'Y', `${id} 延后正文整条留缓冲（不丢）`);
      assert.equal(entry.deliveredFact, null, `${id} 未置已交付事实`);
      assert.equal(entry.claimedBy, null, `${id} 未认领`);
    }
    assert.match(textOf(rig.calls.inject[4]), /were also deferred|同样延后/, '聚合在场（预算耗尽形态）');
  }
  // 形态②：预算充足＋100 个小非空输出——条目上限触发（10＋3＋1）；关批后零等待
  // 批装配（collectBatch）完整恢复延后正文。
  {
    const rig = sRig({ budget: 4000 });
    const token = ledger.claimWait(rig.OWNER);
    for (let i = 1; i <= 100; i += 1) {
      await rig.readyJob(`job-rn-d${String(i).padStart(3, '0')}`, 'Z');
    }
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 14, '10 条目＋3 逐条＋1 聚合＝14（条目上限触发）');
    assert.ok(rig.calls.inject.slice(0, 10).map(textOf).every((text) => text.includes('Z')),
      '前 10 条带正文');
    assert.match(textOf(rig.calls.inject[13]), /were also deferred|同样延后/, '聚合在场（条目上限形态）');
    ledger.closeBatchIfIdle(rig.OWNER);
    fireClaimed(rig);
    const { delivered } = ledger.collectBatch(rig.OWNER, {});
    assert.equal(delivered.length, 10, '零等待批装配交付 10 条延后正文');
    assert.equal(delivered[0].text, 'Z', '延后正文完整恢复（全额批预算）');
  }
});

// ── RN-D（验收 U1、WAIT-F01／WAIT-BUDGET-01；设计 §2.6
// 「延后说明的可取得时机语义」）───────────────────────────────────────
// 三键（汇总行／逐条／聚合）按「额度条件交付」如实说明取得条件：后续等待返回
// （含零等待）在额度允许时汇集交付——不承诺任意新完成消息携带旧正文（新作业
// 的完成消息只携带该作业自身的输出、可能先耗额度），也不承诺自动送达；批额度
// 于下一次模型输入边界后复位，待领取的完成消息仍会占用部分额度（nextTurn 限定，
// 汇总行与聚合断言）。旧「随下一个交付载体优先送出」载体承诺与「无需专门领取」
// 「立即领取」全部缺席（修前红＝旧载体承诺在场）。三键插值后 ≤400（防文案增长
// 把出路挤出档位）。恢复出口的零等待领取行为不变——判据只改说明语义，不改交付
// 行为（上方 RN-A/B/C 行为判据照旧全绿即为行为不变的对照锚）。
hostTest('RN-D：延后说明时机语义——正文保留／额度条件交付／新作业只携自身输出／边界后复位事实组在场，自动送达与无需领取承诺缺席', async () => {
  // 汇总行（delivery.deferred）：批预算 1 容不下第二条 → collectBatch 附延后汇总。
  {
    const rig = sRig({ budget: 1 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-rn-e1', 'X');
    await rig.readyJob('job-rn-e2', 'Y');
    const { deferred, deferredNote } = ledger.collectBatch(rig.OWNER, {});
    assert.equal(deferred.length, 1, '前置：预算 1 → 第二条延后（汇总行在场的前提）');
    assert.ok(deferredNote !== undefined && deferredNote.length > 0, '延后汇总行在场');
    assert.ok(deferredNote.length <= 400, '汇总行入界：插值后 ≤ MAX_DEFERRED_NOTE_CHARS（400）');
    assert.match(deferredNote, /the bodies are kept|正文已保留/, '事实组①：正文保留');
    assert.match(deferredNote, /collects them while budget allows|在额度允许时汇集交付/, '事实组②：额度条件交付（等待返回按剩余额度汇集）');
    assert.match(deferredNote, /carries only its own output( and may spend budget first)?|只携带该作业自身的输出(、可能先耗额度)?/, '事实组②b：新作业完成消息只携自身输出（不承诺携带旧正文）');
    assert.match(deferredNote, /resets at the next model input boundary|在下一次模型输入边界后复位/, '事实组③：额度于输入边界后复位');
    assert.match(deferredNote, /a pending completion message may still hold part of it|待领取的完成消息仍会占用部分额度/, '事实组④：待领取完成消息仍占额度（nextTurn 限定，汇总行独有）');
    assert.match(deferredNote, /wait_ms=0/, '主动领取出路在场（边界之后的零等待）');
    assert.ok(!/无需专门领取|no retrieve call is needed/.test(deferredNote), '「无需专门领取」缺席');
    assert.ok(!/go(es)? out first with the next carrier|随下一个交付载体（[^）]*）优先送出/.test(deferredNote), '旧「随下一载体优先送出」承诺缺席（修前红＝在场）');
    assert.ok(!/fetch it now|立即领取/.test(deferredNote), '「立即领取」缺席（防回归）');
    await ledger.releaseWait(token, rig.OWNER);
  }
  // 逐条（delivery.deferredNotice）与聚合（delivery.deferredAggregate）：完成
  // 消息路径的超限说明同判（预算 1 → 1 条目＋3 逐条＋1 聚合）。
  {
    const rig = sRig({ budget: 1 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-rn-f1', 'X');
    for (let i = 2; i <= 6; i += 1) {
      await rig.readyJob(`job-rn-f${String(i)}`, 'Y');
    }
    await ledger.releaseWait(token, rig.OWNER);
    const texts = rig.calls.inject.map(textOf);
    const notices = texts.filter((text) => /did not fit this batch|未排进当前交付批次/.test(text));
    assert.equal(notices.length, 3, '前置：逐条说明恰 3 条（配额）');
    for (const text of notices) {
      assert.ok(text.length <= 400, '逐条入界：插值后 ≤ 400');
      assert.match(text, /is kept|正文已保留/, '逐条·事实组①：正文保留');
      assert.match(text, /while budget allows|在额度允许时汇集交付/, '逐条·事实组②：额度条件交付');
      assert.match(text, /carries only its own output|只携带该作业自身的输出/, '逐条·事实组②b：新作业只携自身输出');
      assert.match(text, /resets at the next model input boundary|在下一次模型输入边界后复位/, '逐条·事实组③：边界后复位');
      assert.match(text, /wait_ms=0\)? after it|边界后可调用/, '逐条·主动领取＝时点限定动作（边界之后）');
      assert.ok(!/无需专门领取|no retrieve call is needed/.test(text), '逐条·「无需专门领取」缺席');
      assert.ok(!/go(es)? out first with the next carrier|随下一个交付载体（[^）]*）优先送出/.test(text), '逐条·旧载体承诺缺席');
      assert.ok(!/fetch it now|立即领取/.test(text), '逐条·「立即领取」缺席（防回归）');
    }
    const aggregate = texts.find((text) => /were also deferred|同样延后/.test(text));
    assert.ok(aggregate !== undefined, '前置：聚合摘要在场');
    assert.ok(aggregate.length <= 400, '聚合入界：插值后 ≤ 400');
    assert.match(aggregate, /the bodies are kept|正文均已保留/, '聚合·事实组①：正文保留');
    assert.match(aggregate, /collects them while budget allows|在额度允许时汇集交付/, '聚合·事实组②：额度条件交付');
    assert.match(aggregate, /carries only its own output|只携带该作业自身的输出/, '聚合·事实组②b：新作业只携自身输出');
    assert.match(aggregate, /resets at the next model input boundary|在下一次模型输入边界后复位/, '聚合·事实组③：边界后复位');
    assert.match(aggregate, /a pending completion message may still hold part of it|待领取的完成消息仍会占用部分额度/, '聚合·事实组④：待领取完成消息仍占额度（nextTurn 限定）');
    assert.ok(!/无需专门领取|no retrieve call is needed/.test(aggregate), '聚合·「无需专门领取」缺席');
    assert.ok(!/go(es)? out first with the next carrier|随下一个交付载体（[^）]*）优先送出/.test(aggregate), '聚合·旧载体承诺缺席');
    assert.ok(!/fetch it now|立即领取/.test(aggregate), '聚合·「立即领取」缺席（防回归）');
  }
});

// ── RN-E（WAIT-NOTE-ID-01 残余／WAIT-NOTE-ESCAPE-01）：说明键死路
// 承诺缺席、job_list 出路在场 ──────────────────────────────────────────
// 两类死路：①「编号见（其）状态行／id in its status line」（clampNote 200 档可
// 裁短编号，恰是该档触发场景）；②「不带 targets 零等待（先）取回状态／
// zero-wait with no targets returns (its) status」（readFailedNoted 按次一次性、
// 已装配条目在无目标收集中被跳过；已交付条目不随无目标零等待重现）。统一可靠
// 出路＝job_list 取完整编号→定向 async_wait；延后键的「无 targets 一并领取」
// 是真实承诺、保留在场。修前红＝死路字样在场。旧「（非空）／(not empty)」措辞
// 同步缺席（zh 语义修正：不代表结果为空）。
hostTest('RN-E：说明键不指认状态行为编号来源、不承诺无目标零等待取回状态；job_list 出路在场（修前红＝死路字样在场）', async () => {
  const { t } = await import('../lib/text.js');
  const keys = [
    'delivery.readFailed', 'delivery.readFailed.noTarget', 'delivery.readFailed.minimal',
    'delivery.spillOverflow', 'delivery.spillOverflow.noTarget', 'delivery.spillOverflow.minimal',
    'delivery.deferredNotice', 'delivery.deferredNotice.noTarget'
  ];
  for (const lang of ['en', 'zh']) {
    for (const key of keys) {
      const text = t(lang, key, { jobId: 'job-rn-e', listed: 1, total: 2, count: 1 });
      assert.ok(!/编号见其状态行|编号见状态行|id in its status line|点名由同批状态行承担/.test(text),
        `${lang} ${key}：状态行编号指认缺席（修前红＝在场）`);
      assert.ok(!/（不带 targets）先取回状态|零等待先取回状态|zero-wait with no targets returns (its )?status|with no targets returns status/.test(text),
        `${lang} ${key}：无目标零等待取回状态承诺缺席（修前红＝在场）`);
      assert.ok(!/（非空）|\(not empty\)/.test(text), `${lang} ${key}：旧「非空／not empty」措辞缺席（修前红＝在场）`);
    }
    for (const key of ['delivery.readFailed.minimal', 'delivery.spillOverflow.minimal']) {
      assert.ok(t(lang, key, { jobId: 'job-rn-e', listed: 1, total: 2, count: 1 }).includes('job_list'),
        `${lang} ${key}：job_list 出路在场（统一可靠出路）`);
    }
    // 延后 noTarget 的「无 targets 一并领取」＝真实承诺（延后条目未交付、无目标
    // 零等待汇集领取），保留在场——与死路②区分。
    assert.match(t(lang, 'delivery.deferredNotice.noTarget', { jobId: 'job-rn-e' }), /async_wait\(wait_ms=0\)|不带 targets|no targets/,
      `${lang} 延后 noTarget：一并领取真实出路保留`);
  }
});

// ── RN-F（WAIT-READ-RETRY-021）：读取失败／重试提示各档示例可执行 ────
// 各档（定向／noTarget／minimal／render 注记）两语示例必须显式传 wait_ms=0
//（wait_ms 必填，照抄缺参形态会被拒）；不得出现「async_wait(targets=[…])」后
// 不带 wait_ms 的裸调用形态。文案保留「消费未确认、重试可能只取回部分或无
// 内容」口径——不保证追回已消费正文。
hostTest('RN-F：读取失败各档两语示例显式 wait_ms=0、无裸 async_wait(targets=…) 缺参形态（WAIT-READ-RETRY-021，修前红＝缺参形态在场）', async () => {
  const { t } = await import('../lib/text.js');
  const keys = [
    'delivery.readFailed', 'delivery.readFailed.noTarget', 'delivery.readFailed.minimal',
    'render.readFailed'
  ];
  for (const lang of ['en', 'zh']) {
    for (const key of keys) {
      const text = t(lang, key, { jobId: 'job-rn-f', agentId: 'agent-rn-f' });
      assert.match(text, /wait_ms=0/, `${lang} ${key}：示例显式传 wait_ms=0`);
      // 裸缺参形态：真实定向调用形如 async_wait(targets=[…]<不含 wait_ms 的
      // 尾段>)——右括号收尾且 ] 到 ) 之间没有 wait_ms。正则锚到「\]…\)」的
      // 完整调用收尾（不匹配悬空的 ]] 断片）；反例自检钉住判据本身是活的。
      const bareCall = /async_wait\(targets=\[[^\]]*\](?![^)\n]*wait_ms)[^)\n]*\)/;
      assert.ok(bareCall.test('Retry async_wait(targets=[{kind:"job",id:"x"}]).'),
        '反例自检：缺参调用形态必须可被检出（判据活性）');
      assert.ok(!bareCall.test(text), `${lang} ${key}：无「async_wait(targets=…)」缺参形态（修前红＝在场）`);
    }
    // 语义口径保留：消费未确认、重试可能只取回部分或无内容（不承诺追回正文）。
    for (const key of ['delivery.readFailed', 'delivery.readFailed.noTarget', 'delivery.readFailed.minimal']) {
      const text = t(lang, key, { jobId: 'job-rn-f' });
      assert.match(text, /消费了?内容未经确认|consumption unconfirmed/, `${lang} ${key}：消费未确认口径在场`);
      assert.match(text, /只取回部分或无内容|无内容可取|may get less\/(?:nothing|none)/, `${lang} ${key}：不承诺追回口径在场`);
    }
  }
});

// ── DOC-U02-RUNTIME：workflowProgressLog 区分句两语在场 ─────────────────
// 「后台读取可附进度」与「首次等待内直接完成只返回完成信息与最终值（结果）」
// 须同时区分（模型侧 tool.workflow.p1 的 log 钩子说明；界面侧 hint 由
// two-planes T18c 夹具锚定）。语义＝需求 5.2.1 现行语义，不改语义。
hostTest('DOC-U02：workflowProgressLog 区分句两语在场（后台读取可附进度／首次等待内完成只返回完成信息与最终值）', async () => {
  const { TEXT } = await import('../lib/text.js');
  const en = TEXT.en['tool.workflow.p1'];
  const zh = TEXT.zh['tool.workflow.p1'];
  assert.match(en, /workflowProgressLog/, 'en：log 钩子说明点名设置开关');
  assert.match(en, /reading a background job's result may attach these notes/,
    'en：后台读取可附进度在场');
  assert.match(en, /a run that settles within the first wait returns only the completion info and the final value, without them/,
    'en：首次等待内完成只返回完成信息与最终值在场');
  assert.match(zh, /workflowProgressLog 设置开启时，后台作业的结果读取可附这些叙述/,
    'zh：后台读取可附进度在场');
  assert.match(zh, /首次等待内直接完成的运行只返回完成信息与最终值，不附它们/,
    'zh：首次等待内完成只返回完成信息与最终值在场');
});

hostTest('TEXT-NOTE-01：截断条目头注 chars＝正文字符数（计入额度的份额），不含裁剪说明行', async () => {
  // 双作业批预算 40、正文各 30：第 1 条整装（头注 30＝全文）；第 2 条份额 10、
  // 截断——chars 若按渲染文本长度计会把说明行＋衔接换行算进去（10 正文＋
  // 「[output truncated: 20 chars omitted]」＋两处空行＝50），模型看到的字数与
  // 被扣的批额度无法对账。本锚钉 chars＝份额口径（与恢复切片 sliceLen 同规）。
  const rig = sRig({ budget: 40 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-tn1-a', 'A'.repeat(30));
  await rig.readyJob('job-tn1-b', 'B'.repeat(30));
  await ledger.releaseWait(token, rig.OWNER);
  const texts = rig.calls.inject.map(textOf);
  const textA = texts.find((text) => text.includes('job-tn1-a'));
  const textB = texts.find((text) => text.includes('job-tn1-b'));
  assert.ok(textA !== undefined && textB !== undefined, '两条目各投一条完成消息（份额 30＋10，无延后）');
  assert.ok(textA.includes('(30 chars)'), '整装条目头注＝全文 30 字符');
  assert.ok(textB.includes('(10 chars)'),
    '截断条目头注＝份额 10（说明行不计入——按渲染文本长度计得 50，此断言即红）');
  assert.ok(textB.includes('[output truncated: 20 chars omitted]'),
    '前置：说明行确在渲染文本中（chars 不含它，字数与额度才可对账）');
  assert.ok(textB.includes('B'.repeat(6)), '截断形态＝6:4 首尾切分（头 6 字符在场）');
});

// ═══ COPY-RESULT-LOCATION-01（需求 5.7.10，盲审 D3）：交付载体的结果字符
// 上限说明两行——事实行报**开批保存的配置值**（不取份额／余额／当前编辑值），
// 定位行锁定原文；先显示找回方式（留存行在前），未截断条目不附。═══

hostTest('CRL-D1（交付载体）：截断条目带上限事实行＋定位原文两行——找回行在前、未截断条目不带', async () => {
  // 单作业批预算 40、正文 50（份额 40 截断）＋ lossy＋留存路径：同一条目同时
  // 带找回线索（留存行）与上限说明行——断言事实行报批保存值 40（不是剩余 0）、
  // 留存（找回）行先于上限行（需求 5.7.10「先显示该次结果的找回方式」）；
  // 对照条目（整装、未截断）不带说明行。
  const rig = sRig({ budget: 40 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-crl-a', 'C'.repeat(50), undefined,
    { lossy: true, job: { output: { spillPaths: ['/spill/a.log'] } } });
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 1, '截断条目照常投递（不因截断延后）');
  const text = textOf(rig.calls.inject[0]);
  assert.ok(text.includes('[output truncated: 10 chars omitted]'), '前置：截断标注在场（省略量另列）');
  // 事实行报批保存值：40（预算基数），不是份额之外剩余 0。
  assert.ok(text.includes('Character limit for this result: 40'),
    '截断条目的事实行报开批保存值 40（剩余 0 不是设置值）');
  assert.ok(text.includes('View result character limit; Async tool settings → What the agent receives → Result character limit'),
    '定位行＝需求 5.7.10 锁定原文（路径形态）');
  assert.ok(!text.includes('](http') && !text.includes('(http'),
    '未证宿主支持跨页导航——不造链接');
  // 找回优先：留存行在上限行之前。
  const spillAt = text.indexOf('Retained at the host-reported path:');
  const limitAt = text.indexOf('Character limit for this result:');
  assert.ok(spillAt >= 0 && limitAt > spillAt, '留存（找回）行先于上限说明行');

  // 对照：关批后新批整装交付的条目（未截断）不带说明行。
  fireClaimed(rig);
  await rig.readyJob('job-crl-b', 'D'.repeat(10));
  const textB = textOf(rig.calls.inject[1]);
  assert.ok(textB.includes('job-crl-b') && textB.includes('D'.repeat(10)), '对照条目整装交付');
  assert.ok(!textB.includes('Character limit for this result:'),
    '未截断条目不带说明行（该设置与未发生的裁剪无关）');
});

hostTest('CRL-D2（交付载体）：旧批在册仍报旧批保存值——设置改动自下一批生效、不取当前编辑值', async () => {
  // 同窗（无窗口闭合证据）两批装配：批以 40 开（保存 limit 40）；第 2 条经
  // **新 config**（maxResultChars=4000）入账——批对象未换，截断说明行仍报 40，
  // 不报 4000（与 echoOn 的「进行中批次不变更」同一纪律，ECHO-E16 同款装置）。
  const rig = sRig({ budget: 40 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-crl2-a', 'A'.repeat(30));
  rig.reads.set('job-crl2-b', { chunks: [{ channel: 'stdout', text: 'B'.repeat(30) }] });
  ledger.noteJobStarted(rig.ctx, { ...rig.config, maxResultChars: 4000 }, 'job-crl2-b', rig.OWNER);
  await ledger.readSettled('job-crl2-b');
  await ledger.releaseWait(token, rig.OWNER);
  const textB = rig.calls.inject.map(textOf).find((text) => text.includes('job-crl2-b'));
  assert.ok(textB !== undefined, '第 2 条照常投递');
  assert.ok(textB.includes('Character limit for this result: 40'),
    '旧批在册：说明行报批保存值 40，不取当前 config 的 4000');
  assert.ok(!textB.includes('Character limit for this result: 4000'),
    '当前编辑值不作设置值（需求 5.7.10：{上限} 为本次实际生效字符数）');
});

hostTest('CRL-D3（交付载体·zh）：zh 档两行逐字＝需求 5.7.10 锁定原文', async () => {
  const rig = sRig({ budget: 10, lang: 'zh' });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-crl3-a', '中'.repeat(30));
  await ledger.releaseWait(token, rig.OWNER);
  const text = textOf(rig.calls.inject[0]);
  assert.ok(text.includes('本次结果字符上限：10'), '事实行（zh）报批保存值');
  assert.ok(text.includes('查看「结果字符上限」；异步工具设置 → 发送给 Agent 的内容 → 结果字符上限'),
    '定位行（zh）逐字＝锁定原文');
});


// ═══ COPY-S01（需求 5.7.10 完成消息折叠标题）：标题只数实际呈现的就绪
// 结果，延后与读取失败不冒充结果；仅延后说明时说清待领取，其余状态收束为
// 更新。判据取需求原文逐字，不取自实现词典。═══

/** 需求 5.7.10 两语折叠标题原文（测试侧锚）。 */
const COPY_S01_TITLES = {
  en: {
    single: (job) => `Job result: ${job}`,
    count: (count) => `${count} job results`,
    pending: 'Job result pending',
    update: 'Job result update'
  },
  zh: {
    single: (job) => `作业结果：${job}`,
    count: (count) => `${count} 份作业结果`,
    pending: '作业结果待领取',
    update: '作业结果更新'
  }
};

hostTest('COPY-S01a：单个就绪结果——折叠标题用该作业实际 ID（两语）', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang });
    await rig.readyJob('job-copy-s01-a', 'COPY-S01-SINGLE');
    assert.equal(rig.calls.inject.length, 1, `${lang}：完成消息恰一条`);
    assert.equal(rig.calls.inject[0].source?.summary, COPY_S01_TITLES[lang].single('job-copy-s01-a'),
      `${lang}：单个作业以实际 ID 呈现`);
  }
});

hostTest('COPY-S01b：多个就绪结果——数量只数实际呈现正文，延后项不计（两语）', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang, status: 'idle', budget: 20 });
    const token = ledger.claimWait(rig.OWNER);
    for (const [job, mark] of [
      ['job-copy-s01-b1', 'A'], ['job-copy-s01-b2', 'B'], ['job-copy-s01-b3', 'C']
    ]) {
      await rig.readyJob(job, mark.repeat(10));
    }
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, `${lang}：同窗三项合并一条完成消息`);
    const text = textOf(rig.calls.followup[0]);
    assert.ok(text.includes('A'.repeat(10)) && text.includes('B'.repeat(10)),
      `${lang}：前两项正文在场`);
    assert.ok(!text.includes('C'.repeat(10)), `${lang}：第三项正文延后（前置）`);
    assert.equal(rig.calls.followup[0].source?.summary, COPY_S01_TITLES[lang].count(2),
      `${lang}：数量只数呈现的两份正文，不把 C 的延后算作到达`);
  }
});

hostTest('COPY-S01c：仅含延后提醒且正文已保留——待领取（两语）', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang, budget: 6 });
    await rig.readyJob('job-copy-s01-c1', 'AAAAAA'); // 恰好耗尽批正文预算
    assert.equal(rig.calls.inject.length, 1, `${lang}：首条结果已投`);
    await rig.readyJob('job-copy-s01-c2', 'PENDING-BODY'); // 剩余为零 → 整条延后
    assert.equal(rig.calls.inject.length, 2, `${lang}：延后说明恰一条`);
    const text = textOf(rig.calls.inject[1]);
    assert.ok(!text.includes('PENDING-BODY'), `${lang}：说明不含正文（正文保留在账本）`);
    assert.match(text, /did not fit this batch|未排进当前交付批次/, `${lang}：延后说明在场`);
    assert.equal(rig.calls.inject[1].source?.summary, COPY_S01_TITLES[lang].pending,
      `${lang}：仅延后提醒时说待领取`);
  }
});

hostTest('COPY-S01d：读取失败或仅状态——更新（两语）', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang });
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-copy-s01-d1', rig.OWNER);
    ledger.jobs.get('job-copy-s01-d1').terminal = { status: 'completed' };
    rig.ctx.jobs.read = async () => { throw new Error('registry read exploded'); };
    await ledger.readSettled('job-copy-s01-d1');
    assert.equal(rig.calls.inject.length, 1, `${lang}：读取失败注记恰一条`);
    assert.match(textOf(rig.calls.inject[0]), /\[read failed\]|\[读取失败\]/, `${lang}：读错标记在场`);
    assert.equal(rig.calls.inject[0].source?.summary, COPY_S01_TITLES[lang].update,
      `${lang}：读错不能报结果数 → 更新`);

    const statusOnly = sRig({ lang });
    await statusOnly.readyJob('job-copy-s01-d2', '');
    assert.equal(statusOnly.calls.inject.length, 1, `${lang}：仅状态完成消息恰一条`);
    assert.equal(statusOnly.calls.inject[0].source?.summary, COPY_S01_TITLES[lang].update,
      `${lang}：只含状态 → 更新`);
  }
});

hostTest('COPY-S01e：一份就绪结果＋一份延后说明——标题仍点名该结果（两语）', async () => {
  // 需求 5.7.10：只有一份实际呈现且能归属到作业的结果时点名该作业，即使通知
  // 还含延后说明。首条件若多要求 pending===0，此形态会落「更新」，本用例必红。
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang, status: 'idle', budget: 1 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-copy-s01-e1', 'X'); // 恰好耗尽 1 字符批预算
    await rig.readyJob('job-copy-s01-e2', 'Y'); // 剩余为零 → 整条延后
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, `${lang}：同窗合并一条完成消息`);
    const text = textOf(rig.calls.followup[0]);
    assert.match(text, /did not fit this batch|未排进当前交付批次/, `${lang}：延后说明在同一载体内（前置）`);
    assert.equal(rig.calls.followup[0].source?.summary,
      COPY_S01_TITLES[lang].single('job-copy-s01-e1'),
      `${lang}：一份呈现结果即使伴有延后说明仍点名该作业`);
  }
});

hostTest('COPY-S01f：一份就绪结果＋一份读取失败说明——标题仍点名该结果（两语）', async () => {
  // 同需求：读取失败说明不是实际呈现的结果，不改变「一份结果」的点名口径；
  // 该形态若落「更新」（other>0 触发首条件失败），本用例必红。
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang, status: 'idle' });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-copy-s01-f1', 'F1-BODY');
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-copy-s01-f2', rig.OWNER);
    ledger.jobs.get('job-copy-s01-f2').terminal = { status: 'completed' };
    rig.ctx.jobs.read = async (jobId) => (jobId === 'job-copy-s01-f2'
      ? Promise.reject(new Error('copy-s01-f read failed'))
      : rig.reads.get(jobId));
    await ledger.readSettled('job-copy-s01-f2');
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, `${lang}：同窗合并一条完成消息`);
    const text = textOf(rig.calls.followup[0]);
    assert.match(text, /F1-BODY/, `${lang}：真实结果正文在场（前置）`);
    assert.match(text, /\[read failed\]|\[读取失败\]/, `${lang}：读取失败说明在同一载体内（前置）`);
    assert.equal(rig.calls.followup[0].source?.summary,
      COPY_S01_TITLES[lang].single('job-copy-s01-f1'),
      `${lang}：一份呈现结果即使伴有读取失败说明仍点名该作业`);
  }
});


// ═══ ECHO-WORKFLOW-01 定案 M3：预期附原文而因预算未附的两形态一律注记 ═══
//
// 形态①＝非空正文恰好整份耗尽剩余（want === remaining、未截断）：条目随即
// 完全交付、不再进批，echoSkipped 注记是该次不附唯一的模型可见说明；形态②
// ＝空正文条目进入分配时剩余已为零（状态行照常交付＋注记）。正文被裁剪的
// 条目不在此列——其原文随续段在下一批分配，不附也不注记（E 系列覆盖）。
hostTest('ECHO-M3：正文恰好耗尽预算与空正文＋零剩余——原文未附、echoSkipped 注记在场、零扣减', async () => {
  const rig = sRig({ budget: 10, fullCommandEcho: true });
  const token = ledger.claimWait(rig.OWNER);
  // 形态①：正文 10 字符恰好整份耗尽批预算（未截断、完全交付）。
  await rig.readyJob('job-echo-m3a', '0123456789', undefined, undefined,
    { echoText: 'echo original a', echoKind: 'command' });
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 1, '形态①：一条完成消息');
  const first = textOf(rig.calls.inject[0]);
  assert.ok(first.includes('0123456789'), '正文整份交付（10 字符未截断）');
  assert.ok(first.includes('(10 chars)'), '状态行按实际交付计量（chars 只计正文份额）');
  assert.ok(!first.includes('echo original a'), '原文未附（正文恰好耗尽剩余）');
  assert.match(first, /original text not attached: batch result budget exhausted/,
    'echoSkipped 注记在场（en 档）');
  assert.deepEqual(ledger.jobs.get('job-echo-m3a').deliveredFact, { via: 'message' },
    '条目完全交付（非 partial，不再进批——注记是永久性不附的唯一说明）');
  assert.equal(ledger.jobs.get('job-echo-m3a').echoAttached, false, '未置一次性状态');
  // 形态②：同批剩余已为零的空正文条目——状态行照常交付＋注记。
  await rig.readyJob('job-echo-m3b', '', undefined, undefined,
    { echoText: 'echo original b', echoKind: 'script' });
  assert.equal(rig.calls.inject.length, 2, '形态②：空正文条目照常投递（不因预算延后）');
  const second = textOf(rig.calls.inject[1]);
  assert.ok(second.includes('job-echo-m3b'), '状态行在场');
  assert.ok(!second.includes('echo original b'), '原文未附（剩余为零）');
  assert.match(second, /original text not attached: batch result budget exhausted/,
    'echoSkipped 注记在场（空正文形态）');
  assert.equal(ledger.jobs.get('job-echo-m3b').echoAttached, false, '未置一次性状态');
  assert.equal(ledger.subjects.get(rig.OWNER).batch.remaining, 0,
    '注记形态零扣减（批剩余保持 0）');
});

// ═══ ECHO-E 账本级系列（ECHO-WORKFLOW-01，设计 §8 E1/E6/E7/E12/E14-E19 与
// R2-R6 反例映射；E2-E5/E13 在文件头部真实工具行区）═══
//
// 载体以完成消息为主（sRig 忙通道逐条 inject）；E15/E16 用「同主体先后两个
// config」构造设置翻转（echoOn 在开批时点读 config 定值——机制与「设置保存后
// 下一批生效」同源）。反例如 R1 先例（jobs.test 开启向 label 断言）以「变异
// → 指定断言必红」的判据结构实施；R2 另做受控重演（清一次性状态后重装配，
// 证明「恰一次」合计判据在双附形态下必红——判据活性证明，T7 先例）。

hostTest('ECHO-E1：完成消息载体（命令 kind）——含「Command:」标签与命令全文恰一次', async () => {
  const rig = sRig({ fullCommandEcho: true });
  await rig.readyJob('job-e1', 'E1-BODY', undefined, undefined,
    { echoText: 'ECHO-E1-COMMAND-ORIGINAL', echoKind: 'command' });
  assert.equal(rig.calls.inject.length, 1, '完成消息恰一条');
  const text = textOf(rig.calls.inject[0]);
  assert.ok(text.includes('E1-BODY'), '正文在场');
  assert.ok(text.includes('Command:'), '命令标签行在场（en 档）');
  assert.equal(countMarker(text, 'ECHO-E1-COMMAND-ORIGINAL'), 1, '命令原文恰一次（全量附上）');
  const entry = ledger.jobs.get('job-e1');
  assert.equal(entry.echoAttached, true, '一次性状态置位');
  assert.deepEqual(entry.deliveredFact, { via: 'message' });
});

hostTest('ECHO-E6＋R2 活性：partial 续段批次附原文恰一次（截断批不附不注记）；清一次性状态重演双附 → 合计判据必红', async () => {
  const body = `HEAD6${'x'.repeat(140)}TAIL6`; // 150 字符
  const echoText = 'E6-ECHO-MARKzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'; // 42 字符
  const rig = sRig({ fullCommandEcho: true, budget: 100 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-e6', body, undefined, undefined, { echoText, echoKind: 'command' });
  await ledger.releaseWait(token, rig.OWNER);
  // 第一批：正文 150 > 100 → 截断（省略中段留缓冲）→ 原文本批不附也不注记
  //（设计 §4.1 推论：随续段下一批分配）。
  assert.equal(rig.calls.inject.length, 1, '第一批恰一条');
  const first = textOf(rig.calls.inject[0]);
  assert.ok(!first.includes('E6-ECHO-MARK'), '截断批不附原文');
  assert.ok(!/original text not attached/.test(first), '截断批不注记（与 M3 两形态区分）');
  const entry = ledger.jobs.get('job-e6');
  assert.equal(entry.deliveredFact.partial, true, 'partial 事实');
  assert.equal(entry.echoAttached, false, '原文未置一次性状态');
  // 第二批（关批恢复全额预算——关批判定＋闭合证据①，§2.6）：partial 续段
  // 不经完成消息补投（已交付事实阻断），由等待载体装配——续段 50 字符完整
  // 交付，原文 42 ≤ 剩余 50 → 附上（跨批恰一次——E6 判据主体）。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const second = ledger.collectBatch(rig.OWNER, {});
  assert.equal(rig.calls.inject.length, 1, '续段不经完成消息（partial 排除项）');
  assert.equal(second.delivered.length, 1, '续段经等待载体装配恰一条');
  assert.ok(String(second.delivered[0].echo).includes('E6-ECHO-MARK'), '续段批附上原文');
  assert.equal(entry.echoAttached, true, '一次性状态置位（等待载体装配同置）');
  // R2 受控重演（判据活性，T7 先例）：清一次性状态与交付事实（模拟「实现丢失
  // echoAttached 去重」的变异形态）后由下一载体再装配 → 原文第二次进入装配产物。
  // 断言第二次携带原文：证明上方「恰一次」合计判据在同窗双附变异下必红。
  entry.echoAttached = false;
  entry.deliveredFact = null;
  entry.claimedBy = null;
  entry.buffer = 'E6-RETRY-BODY';
  entry.readyAt = ledger.now();
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.length, 1, '变异形态下条目可再装配（重演双附窗口）');
  assert.ok(String(delivered[0].echo).includes('E6-ECHO-MARK'),
    'R2 变异形态（无一次性去重）下原文再次装配——恰一次判据必红（活性证明）');
});

hostTest('ECHO-E7（R4 映射）：正文优先、原文用剩余——6:4 首尾裁剪、附上部分＋省略量＝原文长（裁剪量准确判据）', async () => {
  const body = `E7-BODY-${'b'.repeat(142)}`; // 8＋142＝150 字符
  const echoText = 'H'.repeat(60) + 'MID7' + 'T'.repeat(236); // 300 字符
  const rig = sRig({ fullCommandEcho: true, budget: 200 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-e7', body, undefined, undefined, { echoText, echoKind: 'command' });
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 1);
  const text = textOf(rig.calls.inject[0]);
  // R4 映射：正文份额先于原文分配——原文若优先挤占，150 字符正文会被裁，
  // 「全文在场」断言必红。
  assert.ok(text.includes(body), '正文全文在场（正文优先——R4 变异必红）');
  // 剩余 R＝200−150＝50 < E＝300 → 6:4 截断：头 30、尾 20、省略 250。
  assert.ok(text.includes('H'.repeat(30)), '原文头部 30 字符（6:4 首）');
  assert.ok(text.includes('T'.repeat(20)), '原文尾部 20 字符（6:4 尾）');
  assert.ok(!text.includes('MID7'), '省略中段不在场');
  assert.ok(text.includes('[original text truncated: 250 chars omitted]'),
    '标注行写明省略量 E−R＝250（附上 50＋省略 250＝E 300——裁剪量准确判据）');
  assert.equal(ledger.subjects.get(rig.OWNER).batch.remaining, 0, '批预算恰好用尽');
  assert.equal(ledger.jobs.get('job-e7').echoAttached, true);
});

hostTest('ECHO-E12（R3 映射）：批次扣减合计＝Σ正文＋Σ原文 ≤ maxResultChars——echo 与正文同批计量', async () => {
  const rig = sRig({ fullCommandEcho: true, budget: 100 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-e12a', 'A'.repeat(40), undefined, undefined,
    { echoText: 'E'.repeat(30), echoKind: 'command' });
  await rig.readyJob('job-e12b', 'B'.repeat(30));
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '两条都投');
  assert.ok(textOf(rig.calls.inject[0]).includes('E'.repeat(30)), 'A 的原文附上（40＋30）');
  assert.ok(textOf(rig.calls.inject[1]).includes('B'.repeat(30)), 'B 的正文在场（30）');
  // R3 映射：若原文不计预算（额外白送），批剩余将是 30 而非 0——本断言必红。
  assert.equal(ledger.subjects.get(rig.OWNER).batch.remaining, 0,
    '合计恰耗尽：40＋30＋30＝100 ≤ maxResultChars（R3 变异必红）');
});

hostTest('ECHO-E14：显式 fullCommandEcho=false——完成消息不附原文、无标签、无注记（关闭态账本面）', async () => {
  const rig = sRig({ fullCommandEcho: false });
  await rig.readyJob('job-e14', 'E14-BODY', undefined, undefined,
    { echoText: 'ECHO-E14-SILENT-ORIGINAL', echoKind: 'command' });
  assert.equal(rig.calls.inject.length, 1);
  const text = textOf(rig.calls.inject[0]);
  assert.ok(text.includes('E14-BODY'), '正文照常交付');
  assert.ok(!text.includes('ECHO-E14-SILENT-ORIGINAL'), '不附原文（R5：关闭仍装配必红）');
  assert.ok(!text.includes('Command:'), '无标签行');
  assert.ok(!/original text not attached/.test(text), '无未附注记（无预期即无注记）');
  assert.equal(ledger.jobs.get('job-e14').echoAttached, false);
});

hostTest('ECHO-E15：后续生效——off 批交付无原文，翻转后新批交付附原文（同主体两 config）', async () => {
  const rig = sRig({ fullCommandEcho: false });
  await rig.readyJob('job-e15a', 'E15-A-BODY', undefined, undefined,
    { echoText: 'E15-OLD-OFF', echoKind: 'command' });
  assert.equal(rig.calls.inject.length, 1);
  assert.ok(!textOf(rig.calls.inject[0]).includes('E15-OLD-OFF'), 'off 批：原文未附');
  // 关批（off 批开出的批对象仍持有旧定值——翻转后下一批生效，机制同 E16 反向）；
  // 关批判定＋闭合证据①（§2.6）。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  // 翻转＝设置保存后下一批按新值（机制：echoOn 开批时现读 config）。
  const configOn = { maxResultChars: 4000, agentLang: 'en', fullCommandEcho: true };
  rig.reads.set('job-e15b', { chunks: [{ channel: 'stdout', text: 'E15-B-BODY' }] });
  ledger.noteJobStarted(rig.ctx, configOn, 'job-e15b', rig.OWNER,
    { echoText: 'E15-NEW-ON', echoKind: 'command' });
  await ledger.readSettled('job-e15b');
  assert.equal(rig.calls.inject.length, 2);
  const second = textOf(rig.calls.inject[1]);
  assert.ok(second.includes('E15-NEW-ON'), '新批：原文附上');
  assert.ok(second.includes('Command:'), '标签行在场');
  assert.ok(!textOf(rig.calls.inject[0]).includes('E15-NEW-ON'), '旧批不受影响');
});

hostTest('ECHO-E16：进行中批次不变更——批绑定值贯穿同批后续装配，关批后下一批按新值', async () => {
  const rig = sRig({ fullCommandEcho: true });
  // 批开启（A 的完成消息路径开批，echoOn=true 绑定批对象）。
  await rig.readyJob('job-e16a', 'E16-A-BODY', undefined, undefined,
    { echoText: 'E16-A-ECHO', echoKind: 'command' });
  assert.ok(textOf(rig.calls.inject[0]).includes('E16-A-ECHO'), 'A 附原文（批 echoOn=true）');
  // 同批后续条目（config 已翻转 off——批未关，echoOn 仍按开批值）。
  const configOff = { maxResultChars: 4000, agentLang: 'en', fullCommandEcho: false };
  rig.reads.set('job-e16b', { chunks: [{ channel: 'stdout', text: 'E16-B-BODY' }] });
  ledger.noteJobStarted(rig.ctx, configOff, 'job-e16b', rig.OWNER,
    { echoText: 'E16-B-ECHO', echoKind: 'command' });
  await ledger.readSettled('job-e16b');
  assert.ok(textOf(rig.calls.inject[1]).includes('E16-B-ECHO'),
    '同批后续装配仍按旧值附原文（进行中批次不变更）');
  // 关批判定＋闭合证据①（§2.6）→ 下一批重取 config（off）→ 不附。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  rig.reads.set('job-e16c', { chunks: [{ channel: 'stdout', text: 'E16-C-BODY' }] });
  ledger.noteJobStarted(rig.ctx, configOff, 'job-e16c', rig.OWNER,
    { echoText: 'E16-C-ECHO', echoKind: 'command' });
  await ledger.readSettled('job-e16c');
  const third = textOf(rig.calls.inject[2]);
  assert.ok(third.includes('E16-C-BODY'), 'C 正文照常交付');
  assert.ok(!third.includes('E16-C-ECHO'), '新批按新值：原文不附');
});

hostTest('ECHO-E17：已构造内容不重算——已投交付文本不受后续设置翻转影响', async () => {
  const rig = sRig({ fullCommandEcho: true });
  await rig.readyJob('job-e17a', 'E17-A-BODY', undefined, undefined,
    { echoText: 'E17-A-ECHO', echoKind: 'command' });
  const firstText = textOf(rig.calls.inject[0]);
  assert.ok(firstText.includes('E17-A-ECHO'), '前置：已投消息含原文（render 闭包捕获装配值）');
  // 翻转＋关批＋新交付：已投文本不可变（pendingSends 的 render 闭包在装配时捕获
  // 原文与标注；「登记→冲刷」窗口在 releaseWait 循环内同步完成，测试不可插入
  // 翻转点——可观察面＝已投文本不变＋新批按新值，机制注释见 #takeEchoShare）。
  // 关批判定＋闭合证据①（§2.6）。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  const configOff = { maxResultChars: 4000, agentLang: 'en', fullCommandEcho: false };
  rig.reads.set('job-e17b', { chunks: [{ channel: 'stdout', text: 'E17-B-BODY' }] });
  ledger.noteJobStarted(rig.ctx, configOff, 'job-e17b', rig.OWNER,
    { echoText: 'E17-B-ECHO', echoKind: 'command' });
  await ledger.readSettled('job-e17b');
  assert.equal(textOf(rig.calls.inject[0]), firstText, '已投消息文本不被重算（逐字不变）');
  assert.ok(!textOf(rig.calls.inject[1]).includes('E17-B-ECHO'), '新批按新值（off 不附）');
});

hostTest('ECHO-E18（R6 映射）：小预算下必要结局行全数在场——退出码标记、诊断首行、lossy／留存行不被原文挤占', async () => {
  const body = `E18-BODY-${'b'.repeat(31)}`; // 40 字符
  const echoText = 'E18-ECHO-HEAD-' + 'q'.repeat(31); // 45 字符
  const rig = sRig({ fullCommandEcho: true, budget: 60 });
  await rig.readyJob('job-e18', body,
    { exitCode: 3, detail: 'E18-DIAG-FIRST\nE18-DIAG-SECOND' },
    // lossy／留存走读取回执（lossy 顶层、spillPaths 在 job.output——spillPathsOf 契约）。
    { lossy: true, job: { output: { spillPaths: ['e18-spill-path.txt'] } } },
    { echoText, echoKind: 'command' });
  assert.equal(rig.calls.inject.length, 1);
  const text = textOf(rig.calls.inject[0]);
  // R6 映射：若原文分配挤占必要结局行，以下断言必红（必要结局不入降级序列）。
  assert.ok(text.includes('E18-BODY-'), '正文在场（40 ≤ 预算 60）');
  assert.ok(text.includes('[exit code: 3]'), '非零退出码标记行在场');
  assert.ok(text.includes('E18-DIAG-FIRST'), '诊断首行在场');
  assert.ok(text.includes('e18-spill-path.txt'), 'lossy 留存行在场');
  // 剩余 R＝20 < E＝45 → 截断附上（头 12＋尾 8、省略 25）——原文不白送也不吞结局。
  assert.ok(text.includes(echoText.slice(0, 12)), '原文头部在场（12 字符）');
  assert.ok(text.includes(echoText.slice(-8)), '原文尾部在场（8 字符）');
  assert.ok(text.includes('[original text truncated: 25 chars omitted]'), '省略量标注在场');
});

hostTest('ECHO-E19：读取失败注记不附原文；重试成功后正文与原文齐备（E19/E19b）', async () => {
  const rig = sRig({ fullCommandEcho: true });
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-e19', rig.OWNER,
    { echoText: 'E19-ECHO-ORIGINAL', echoKind: 'command' });
  const entry = ledger.jobs.get('job-e19');
  entry.terminal = { status: 'completed' };
  const realRead = rig.ctx.jobs.read;
  rig.ctx.jobs.read = async () => { throw new Error('registry read exploded'); };
  await ledger.readSettled('job-e19');
  assert.equal(rig.calls.inject.length, 1, '读取失败注记恰一条');
  const notice = textOf(rig.calls.inject[0]);
  assert.match(notice, /\[read failed\]/, '读取失败标记在场');
  assert.ok(!notice.includes('E19-ECHO-ORIGINAL'), '注记不附原文（随重试成功的正文交付）');
  assert.ok(!notice.includes('Command:'), '注记无标签行');
  assert.equal(entry.echoAttached, false, '未置一次性状态（重试成功后仍可首次附上）');
  // 重试成功：正文＋原文齐备（E19 后半）。
  rig.reads.set('job-e19', { chunks: [{ channel: 'stdout', text: 'E19-RECOVERED-BODY' }] });
  rig.ctx.jobs.read = realRead;
  await ledger.readSettled('job-e19');
  assert.equal(rig.calls.inject.length, 2);
  const recovered = textOf(rig.calls.inject[1]);
  assert.ok(recovered.includes('E19-RECOVERED-BODY'), '重试正文在场');
  assert.ok(recovered.includes('E19-ECHO-ORIGINAL'), '原文随正文齐备附上');
  assert.ok(recovered.includes('Command:'), '标签行在场');
});

hostTest('RN-D：读取失败超限共用配额——20 个 readFailed 候选：10 注记条目＋3 逐条＋1 聚合（计数 7）；超限不认领、不清占位', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  rig.ctx.jobs.read = async () => { throw new Error('registry read exploded'); };
  for (let i = 1; i <= 20; i += 1) {
    const id = `job-rn-e${String(i).padStart(2, '0')}`;
    rig.reads.set(id, { chunks: [{ channel: 'stdout', text: '' }] });
    ledger.noteJobStarted(rig.ctx, rig.config, id, rig.OWNER);
    const entry = ledger.jobs.get(id);
    entry.terminal = { status: 'completed' };
    await ledger.readSettled(id);
  }
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 14, '10 注记条目＋3 逐条＋1 聚合（readFailed 超限共用配额）');
  for (const id of ['job-rn-e11', 'job-rn-e12', 'job-rn-e13']) {
    assert.match(rig.calls.inject.slice(10, 13).map(textOf).join('\n'), new RegExp(id), `${id} 逐条说明`);
  }
  const aggregate = textOf(rig.calls.inject[13]);
  assert.match(aggregate, /7 more settled job|另有 7 个/, '聚合计数＝7（14..20，活计数）');
  for (const id of ['job-rn-e11', 'job-rn-e20']) {
    const entry = ledger.jobs.get(id);
    assert.equal(entry.claimedBy, null, `${id} 超限未认领`);
    assert.equal(entry.readFailedNoted, false, `${id} 占位未清（下一批仍可投注记）`);
    assert.equal(entry.readFailed, true, `${id} 读取失败事实保持（可重试）`);
  }
});

hostTest('RN-E：同批重复释放或重查——第二次触发零新 send；聚合计数不因重复注册放大', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 15; i += 1) {
    await rig.readyJob(`job-rn-f${String(i).padStart(2, '0')}`, '');
  }
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 14, '前置：10＋3＋1（11..13 逐条，14 聚合，15 入集合不追加 send）');
  // 同批（未关批）重复让位复查：已交付条目被事实阻断，已说明条目被同批去重。
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 14, '第二次 releaseWait 零新 send');
  // 重复结算重查（readSettled 重跑）同样零新 send——Set 重复注册计数不变。
  await ledger.readSettled('job-rn-f14');
  await ledger.readSettled('job-rn-f15');
  assert.equal(rig.calls.inject.length, 14, '重复 readSettled 零新 send');
  assert.match(textOf(rig.calls.inject[13]), /2 more settled job|另有 2 个/,
    '聚合计数＝2（14/15），不因重查放大');
});

hostTest('RN-F：两处关批点后配额复位——单独触发得新批条目交付（非说明）；再次超限时 3＋1 按新批重计、聚合计数只含新批成员', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 14; i += 1) {
    await rig.readyJob(`job-rn-g${String(i).padStart(2, '0')}`, '');
  }
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 14, '前置：10＋3＋1');
  // 关批点①：claimed 监听（领取事件）——逐消息形态（生产形态：每条领取事件
  // 携带 message.id，尾部条目随领取出册，配额随批复位）。裸事件（无 message.id
  // 的 rc.2–rc.4 兼容形态）只关批、零份额确认——已注入消息留在尾部、条目照
  // WAIT-ITEMS-01 结转（保守方向，WI-1 ③腿同判），配额不因裸事件复位。
  const claimed = rig.listeners.get('agent/inbox/claimed');
  assert.ok(typeof claimed === 'function', '前置：claimed 监听已挂（attachClaimedListener）');
  fireClaimed(rig); // 排空领取：14 条消息（10 条目＋4 说明）出册，尾部清零
  // 关批后单独再触发一个延后就绪条目：新批 items＝0（尾部已清）→ 条目交付。
  await rig.readyJob('job-rn-g15', '');
  assert.equal(rig.calls.inject.length, 15, '新批条目交付（一条状态行）');
  assert.match(textOf(rig.calls.inject[14]), /job-rn-g15/, '第 15 条以状态行交付');
  assert.ok(!/did not fit|排进当前交付批次/.test(textOf(rig.calls.inject[14])), '不是延后说明（条目分支）');
  // 关批点②：closeBatchIfIdle（活等待全提交的关批判定）＋闭合证据①（§2.6——
  // 在册清空为必要条件，claimed 事件为闭合证据；生产两事件天然同点到达）——
  // 再 17 个就绪条目再次超限：
  // 前 10 条（16..25）FIFO 入批，26..28 逐条，29 聚合。结算路径（readSettled）
  // 即时冲刷：聚合计数＝冲刷时集合大小（1，恰含 29），30..32 入集合不追加
  // send——「计数＝最终值」的形态由 RN-G ①（deferFlush 循环）覆盖。
  ledger.closeBatchIfIdle(rig.OWNER);
  fireClaimed(rig);
  for (let i = 16; i <= 32; i += 1) {
    await rig.readyJob(`job-rn-g${String(i).padStart(2, '0')}`, '');
  }
  assert.equal(rig.calls.inject.length, 29, '再一批：10 条目＋3 逐条＋1 聚合（配额从 0 重计）');
  assert.match(textOf(rig.calls.inject[28]), /1 more settled job|另有 1 个/,
    '新批聚合计数＝冲刷时集合大小（1），旧批成员不并入');
});

hostTest('RN-G：聚合活计数与关批竞速——deferFlush 先登记后冲刷得最终计数；push 与冲刷之间关批：渲染不抛、计数保持、不回滚', async () => {
  // ① 活计数：releaseWait 的 deferFlush 循环先登记、末尾单次冲刷——render 现读
  // push 时捕获的 aggJobs 集合，计数＝冲刷时最终大小（7），非首触发的中间值。
  {
    const rig = sRig({ budget: 4000 });
    const token = ledger.claimWait(rig.OWNER);
    for (let i = 1; i <= 20; i += 1) {
      await rig.readyJob(`job-rn-h${String(i).padStart(2, '0')}`, '');
    }
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 14, '10＋3＋1');
    assert.match(textOf(rig.calls.inject[13]), /7 more settled job|另有 7 个/,
      '聚合计数＝7（14..20 全部登记后的最终值）');
  }
  // ② 关批竞速：冲刷读 agent.status 时（push 之后、render 之前）触发 claimed——
  // subject.batch 置 null；聚合 render 只读捕获引用，渲染不抛、投递不回滚。
  // （若 render 经 subject.batch 重寻址，此处抛 TypeError → 整队回滚，本例红。）
  {
    const rig = sRig({ budget: 4000 });
    const token = ledger.claimWait(rig.OWNER);
    for (let i = 1; i <= 14; i += 1) {
      await rig.readyJob(`job-rn-i${String(i).padStart(2, '0')}`, '');
    }
    const claimed = rig.listeners.get('agent/inbox/claimed');
    let fired = false;
    Object.defineProperty(rig.agent, 'status', {
      get() {
        if (!fired) { fired = true; claimed({ agent: { id: rig.OWNER } }); }
        return 'running';
      }
    });
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(fired, true, '前置：claimed 在冲刷读 status 时（push 之后、render 之前）触发');
    assert.equal(rig.calls.inject.length, 14, '渲染不抛、整队投递不回滚（busy 逐条 14 条）');
    assert.match(textOf(rig.calls.inject[13]), /1 more settled job|另有 1 个/,
      '聚合计数保持该批最终值（捕获引用不受关批影响）');
    for (let i = 1; i <= 10; i += 1) {
      assert.ok(ledger.jobs.get(`job-rn-i${String(i).padStart(2, '0')}`).deliveredFact !== null,
        `第 ${String(i)} 条交付事实保持（不回滚）`);
    }
  }
});


// ═══ 延后说明未被接受时的重投（设计 §2.6「延后说明未被接受时的重投」）═══
//
// DN 系列（ledger 级受控回归）：完成消息路径的延后说明
//（delivery.deferredNotice／delivery.deferredAggregate）是说明型投递登记——
// items 为空，不带正文回滚凭据。修前冲刷失败对它不做任何事，去重集合仍把该
// 作业记作「已说明」：说明没到达模型，同批不再说明，完成消息路径上没有时间
// 或次数上的界（验收受控反例：说明失败后同批复查零新说明）。改法＝只重新
// 说明，正文的载体规则不变——未被宿主接受的说明撤销登记（去重集合与名额；
// 入队次数不退），所述条目仍处于额度延后则记「延后说明未被接受」；让位终局
// 复查到达该条目时只按当批剩余名额重新入队说明（逐条名额用尽时入聚合），
// 同批每作业合计至多入队 2 次。装置沿用 sRig（injectFailsAt／followupThrows／
// agentsGet／constructFailsAt）与 RC-G2 的 buildRig（DN-8）。

/** 捕获模块级 console.warn（冲刷失败的诊断出口）；用完调 restore。 */
const captureWarn = () => {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => { lines.push(args.map(String).join(' ')); };
  return { lines, restore: () => { console.warn = original; } };
};
const pad2 = (i) => String(i).padStart(2, '0');
/** 逐条延后说明的完整文本（en 首变体——作业编号短，adaptiveNote 取首个入界变体）。 */
const noteTextOf = (jobId) => t('en', 'delivery.deferredNotice', { jobId });
/** 完成消息路径延后说明的形态（逐条或聚合，en）。 */
const NOTE_SHAPE = /did not fit this batch|more settled job/;
/** 聚合说明的计数短语（en：`N more settled job(s) were also deferred`）。 */
const AGGREGATE_NOTE = /(\d+) more settled job/;
const occurrences = (text, needle) => text.split(needle).length - 1;

/** 空输出作业在活等待压住时就绪，返回活等待令牌。默认 15 个（10 正文＋3 逐条＋
 * 1 聚合的成例形态，RN-E）；`from` 起号，用于分段就绪。 */
const readyJobs = async (rig, prefix, count = 15, from = 1) => {
  const token = ledger.claimWait(rig.OWNER);
  for (let i = from; i < from + count; i += 1) {
    await rig.readyJob(`${prefix}${pad2(i)}`, '');
  }
  return token;
};
/** 同批再做一次让位终局复查（等待返回提交、活等待注销走同一入口）。 */
const review = (rig) => ledger.releaseWait(ledger.claimWait(rig.OWNER), rig.OWNER);

hostTest('DN-1：忙路径说明项注入失败——同批复查只重投说明（第 12、13 作业逐条、聚合计数 2），正文不投；每作业入队 2 次，被接受的说明仍 ≤3＋1', async () => {
  const rig = sRig({ injectFailsAt: 12 }); // 第 12 次 inject＝队内第 2 条逐条说明
  const warn = captureWarn();
  try {
    await ledger.releaseWait(await readyJobs(rig, 'job-dn1-'), rig.OWNER);
    // 首次到达：队内 14 条（10 正文＋3 逐条＋1 聚合），第 12 次注入抛错；前 11 条
    // 被接受（10 正文＋第 11 作业的说明）。
    assert.equal(rig.calls.inject.length, 12, '首次到达注入 12 次');
    assert.ok(warn.lines.some((text) => text.includes('failed at item 12/14')),
      '诊断行记录失败位置（队内 14 条，第 12 条被拒）');
    assert.equal(textOf(rig.calls.inject[11]), noteTextOf('job-dn1-12'), '前置：失败项＝第 12 作业的逐条说明');
    // 同批复查：只重投说明，正文不投。
    await review(rig);
    assert.equal(rig.calls.inject.length, 15, '新增 3 条说明，共 15 次注入（修前仍 12 次）');
    const retried = rig.calls.inject.slice(12).map(textOf);
    assert.deepEqual(retried.slice(0, 2), [noteTextOf('job-dn1-12'), noteTextOf('job-dn1-13')],
      '第 12、13 作业各一条逐条说明');
    assert.match(retried[2], /2 more settled job/, '聚合计数 2（第 14、15 作业）');
    assert.ok(retried.every((text) => NOTE_SHAPE.test(text)), '重投的 3 条都是说明');
    // 入队次数（同批每作业合计至多 2 次）：首次到达与重投各入队一次。inject
    // 只数到达注入的项——首次到达自第 12 项起即止，第 13 作业的说明与聚合说明
    // 首次没有到达 inject；入队次数读批对象上的计数。
    const texts = rig.calls.inject.map(textOf);
    assert.equal(texts.filter((text) => text === noteTextOf('job-dn1-12')).length, 2,
      '第 12 作业的逐条说明注入 2 次（失败尝试与重投都到达 inject）');
    const attempts = ledger.subjects.get(rig.OWNER).batch.deferredNotes.attempts;
    assert.equal(attempts.get('job-dn1-11'), 1, '第 11 作业的说明入队 1 次（首次即被接受）');
    for (let i = 12; i <= 15; i += 1) {
      assert.equal(attempts.get(`job-dn1-${pad2(i)}`), 2, `第 ${String(i)} 作业入队 2 次（首次失败＋重投）`);
    }
    // 被宿主接受的说明每批仍至多 3 逐条＋1 聚合（同批入队 7 次、接受 4 次）。
    const accepted = texts.filter((_, index) => index !== 11).filter((text) => NOTE_SHAPE.test(text));
    assert.equal(accepted.filter((text) => AGGREGATE_NOTE.test(text)).length, 1, '被接受的聚合说明 1 条');
    assert.equal(accepted.length, 4, '被接受的说明合计 4 条＝3 逐条＋1 聚合');
    for (let i = 11; i <= 15; i += 1) {
      const entry = ledger.jobs.get(`job-dn1-${pad2(i)}`);
      assert.ok(entry.deferredByQuota === true && entry.deferredNoteUnaccepted === false,
        `第 ${String(i)} 作业：仍额度延后（正文留缓冲）、说明已被接受`);
      assert.equal(entry.deliveredFact, null, `第 ${String(i)} 作业正文未经完成消息投递`);
    }
    await review(rig);
    assert.equal(rig.calls.inject.length, 15, '同批第三次复查零新 send');
  } finally {
    warn.restore();
  }
});

hostTest('DN-2：连续失败的上限——通道持续抛错、同批三次到达：说明入队 2 次后第三次不再构造；关批后的新批重新入队说明', async () => {
  // 首次到达（忙路径）：10 正文被接受，首条说明注入抛错——4 个作业的说明各
  // 入队 1 次后撤销登记。
  const rig = sRig({ injectFailsAt: 11 });
  await ledger.releaseWait(await readyJobs(rig, 'job-dn2-'), rig.OWNER);
  assert.equal(rig.calls.inject.length, 11, '前置：10 正文被接受、4 个作业的说明入队 1 次后失败');
  // 连续失败阶段走空闲路径：每次到达把整队合并成一条 followup，通道每次都拒绝
  // ——正文已被交付事实阻断，队列只含说明，合并消息的正文即该次到达入队的
  // 全部说明（忙路径逐条注入在首条被拒即止，看不到队内后续）。
  rig.agent.status = 'idle';
  rig.agent.followup = (message) => { rig.calls.followup.push(message); throw new Error('followup refused'); };
  const notesOf = (message) => {
    const text = textOf(message);
    const individual = [11, 12, 13]
      .reduce((sum, i) => sum + occurrences(text, noteTextOf(`job-dn2-${pad2(i)}`)), 0);
    return individual + occurrences(text, 'were also deferred');
  };
  await review(rig);
  assert.equal(rig.calls.followup.length, 1, '第二次到达：合并 followup 被拒');
  assert.equal(notesOf(rig.calls.followup[0]), 4, '第二次到达入队 4 条说明（各作业第 2 次）');
  await review(rig);
  assert.equal(rig.calls.followup.length, 1, '第三次到达零新投递：说明入队已满 2 次、不再构造（入队上限的断言；修前第二次到达已零投递，红在上一条）');
  const subject = ledger.subjects.get(rig.OWNER);
  assert.ok(subject.batch !== null, '前置：三次到达同属一批');
  assert.deepEqual([11, 12, 13, 14, 15].map((i) => subject.batch.deferredNotes.attempts.get(`job-dn2-${pad2(i)}`)),
    [2, 2, 2, 2, 2], '同批每作业入队恰 2 次');
  for (let i = 11; i <= 15; i += 1) {
    const entry = ledger.jobs.get(`job-dn2-${pad2(i)}`);
    assert.ok(entry.deferredByQuota === true && entry.deferredNoteUnaccepted === true,
      `第 ${String(i)} 作业：仍额度延后、标记仍在（说明始终未被接受）`);
  }
  fireClaimed(rig); // 关批：入队次数与名额随批对象复位
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '前置：批已关闭');
  await review(rig);
  assert.equal(rig.calls.followup.length, 2, '新批到达再投一条合并 followup');
  assert.equal(notesOf(rig.calls.followup[1]), 4, '新批重新入队说明（次数从 0 重计）');
});

hostTest('DN-3：空闲路径合并投递失败后恢复、投递注册表缺席后恢复——下一次复查的消息含重投的说明；重投被接受后同批零新 send', async () => {
  // ① followup 抛错后恢复。正文先经忙路径交付；主体转为空闲后第 11–15 作业就绪
  // ——说明首次入队即走空闲路径，合并 followup 被拒、整队撤销登记；通道恢复后
  // 的下一次复查再投一条合并 followup，队列只含说明，正文可逐条核对。
  {
    const rig = sRig();
    await ledger.releaseWait(await readyJobs(rig, 'job-dn3a-', 10), rig.OWNER);
    assert.equal(rig.calls.inject.length, 10, '前置：10 条正文经忙路径交付');
    rig.agent.status = 'idle';
    rig.agent.followup = (message) => { rig.calls.followup.push(message); throw new Error('followup refused'); };
    await ledger.releaseWait(await readyJobs(rig, 'job-dn3a-', 15, 11), rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, '前置：空闲路径的合并 followup 被拒');
    assert.equal(rig.calls.inject.length, 10, '前置：被拒的到达零注入');
    rig.agent.followup = (message) => { rig.calls.followup.push(message); };
    await review(rig);
    assert.equal(rig.calls.followup.length, 2, '恢复后的复查再投一条合并 followup（修前零新投递）');
    const merged = textOf(rig.calls.followup[1]);
    for (const i of [11, 12, 13]) {
      assert.equal(occurrences(merged, noteTextOf(`job-dn3a-${pad2(i)}`)), 1,
        `第 ${String(i)} 作业的逐条说明重投恰一次`);
    }
    assert.equal(occurrences(merged, 'were also deferred'), 1, '聚合说明重投恰一次');
    assert.match(merged, /2 more settled job/, '聚合说明计数 2（第 14、15 作业）');
    assert.ok(!merged.includes('job-dn3a-01'), '合并消息不含已交付的正文');
    await review(rig);
    assert.equal(rig.calls.followup.length, 2, '重投被接受后同批复查零新 send');
    for (let i = 11; i <= 15; i += 1) {
      const entry = ledger.jobs.get(`job-dn3a-${pad2(i)}`);
      assert.ok(entry.deferredByQuota === true && entry.deferredNoteUnaccepted === false,
        `第 ${String(i)} 作业：仍额度延后，未被接受标记已清`);
    }
  }
  // ② 投递注册表缺席后恢复。
  {
    const rig = sRig();
    const warn = captureWarn();
    try {
      await ledger.releaseWait(await readyJobs(rig, 'job-dn3b-', 10), rig.OWNER);
      assert.equal(rig.calls.inject.length, 10, '前置：10 条正文经忙路径交付');
      const originalGet = rig.ctx.get;
      rig.ctx.get = () => undefined; // 投递注册表缺席
      await ledger.releaseWait(await readyJobs(rig, 'job-dn3b-', 15, 11), rig.OWNER);
      assert.equal(rig.calls.inject.length, 10, '前置：说明的投递整队回滚、零注入');
      assert.ok(warn.lines.some((text) => text.includes('agent registry miss')),
        '前置：诊断行记录注册表缺席');
      rig.ctx.get = originalGet;
      await review(rig);
      const texts = rig.calls.inject.map(textOf);
      assert.equal(texts.length, 14, '恢复后的复查重投 4 条说明（修前零新说明）');
      assert.deepEqual(texts.slice(10, 13), [11, 12, 13].map((i) => noteTextOf(`job-dn3b-${pad2(i)}`)),
        '逐条说明重投 3 条');
      assert.match(texts[13], /2 more settled job/, '聚合说明重投（计数 2）');
      for (let i = 11; i <= 15; i += 1) {
        const entry = ledger.jobs.get(`job-dn3b-${pad2(i)}`);
        assert.ok(entry.deferredByQuota === true && entry.deferredNoteUnaccepted === false,
          `第 ${String(i)} 作业：仍额度延后，未被接受标记已清`);
      }
    } finally {
      warn.restore();
    }
  }
});

hostTest('DN-4：说明被接受后不重复——失败→同批重投被接受→关批→新批复查零新说明（接受点清标记）', async () => {
  const rig = sRig({ injectFailsAt: 12 });
  await ledger.releaseWait(await readyJobs(rig, 'job-dn4-'), rig.OWNER);
  assert.equal(rig.calls.inject.length, 12, '前置：第 12 次注入抛错');
  await review(rig);
  assert.equal(rig.calls.inject.length, 15, '同批复查重投 3 条说明并被接受（修前零新说明）');
  // 同批内看不出接受点是否清标记：失败一次加重投一次已到 2 次上限。
  await review(rig);
  assert.equal(rig.calls.inject.length, 15, '同批再复查零新 send');
  fireClaimed(rig); // 关批：入队次数与名额随批对象复位
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '前置：批已关闭');
  await review(rig);
  assert.equal(rig.calls.inject.length, 15, '新批复查零新说明——重投已被接受，标记已清');
  for (let i = 11; i <= 15; i += 1) {
    const entry = ledger.jobs.get(`job-dn4-${pad2(i)}`);
    assert.ok(entry.deferredByQuota === true && entry.deferredNoteUnaccepted === false,
      `第 ${String(i)} 作业：仍额度延后，未被接受标记已清`);
  }
});

/** 「说明在队时条目被等待载体交付、随后说明冲刷失败」装置（DN-5 ②、DN-7 ②）：
 * 首次到达的队列＝10 正文＋4 说明；冲刷读 agent.status 时（登记之后、注入之前，
 * RN-G ② 形态的关批竞速点）同步重入——领取事件关批，等待载体点名领取第 12
 * 作业（新批额度充足，延后条目全部随批交付）。随后正文逐条被接受、首条说明
 * 注入抛错，未被接受的说明撤销登记。返回装置（`picked`＝等待载体的装配结果）。 */
const pickupDuringFlush = async (prefix) => {
  const rig = sRig({ injectFailsAt: 11 }); // 首条说明注入抛错
  const token = await readyJobs(rig, prefix);
  const claimed = rig.listeners.get('agent/inbox/claimed');
  let fired = false;
  Object.defineProperty(rig.agent, 'status', {
    get() {
      if (!fired) {
        fired = true;
        claimed({ agent: { id: rig.OWNER } });
        rig.picked = ledger.collectBatch(rig.OWNER, { triggerJobIds: [`${prefix}12`] });
      }
      return 'running';
    }
  });
  await ledger.releaseWait(token, rig.OWNER);
  return rig;
};

hostTest('DN-5：说明失败后等待载体仍可领取——点名领取交付正文、额度延后与未被接受标记一并清除，之后复查零说明；说明在队时条目被等待载体交付则不置标记', async () => {
  // ① 失败后不复查，直接走等待载体点名领取（领取事件先关批，与生产同序）。
  {
    const rig = sRig({ injectFailsAt: 12 });
    await ledger.releaseWait(await readyJobs(rig, 'job-dn5a-'), rig.OWNER);
    assert.equal(rig.calls.inject.length, 12, '前置：第 12 作业的说明注入被拒');
    assert.equal(ledger.jobs.get('job-dn5a-12').deferredNoteUnaccepted, true, '前置：第 12 作业记未被接受标记');
    fireClaimed(rig);
    const { delivered, deferred } = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-dn5a-12'] });
    assert.equal(delivered[0].jobId, 'job-dn5a-12', '点名领取：第 12 作业经等待载体交付');
    assert.deepEqual(deferred, [], '新批额度充足，无延后');
    for (let i = 11; i <= 15; i += 1) {
      const entry = ledger.jobs.get(`job-dn5a-${pad2(i)}`);
      assert.ok(entry.deferredByQuota === false && entry.deferredNoteUnaccepted === false,
        `第 ${String(i)} 作业：额度延后与未被接受标记都为假`);
      assert.equal(entry.deliveredFact?.via, 'wait', `第 ${String(i)} 作业经等待载体交付`);
    }
    await review(rig);
    assert.equal(rig.calls.inject.length, 12, '之后复查零说明');
  }
  // ② 说明在队时条目被等待载体交付、随后说明冲刷失败：条目上无标记，之后零说明。
  const rig = await pickupDuringFlush('job-dn5b-');
  assert.equal(rig.calls.inject.length, 11, '前置：10 正文被接受、首条说明注入抛错');
  assert.deepEqual(rig.picked.delivered.map((item) => item.jobId).slice(0, 2), ['job-dn5b-12', 'job-dn5b-11'],
    '前置：说明在队时，等待载体点名领取在新批交付延后条目');
  assert.equal(rig.picked.delivered.length, 5, '前置：第 11–15 作业全部经等待载体交付');
  for (let i = 11; i <= 15; i += 1) {
    const entry = ledger.jobs.get(`job-dn5b-${pad2(i)}`);
    assert.ok(entry.deferredByQuota === false && entry.deferredNoteUnaccepted === false,
      `第 ${String(i)} 作业已被等待载体交付：说明撤销时不置标记`);
    assert.equal(entry.deliveredFact?.via, 'wait', `第 ${String(i)} 作业经等待载体交付`);
  }
  await review(rig);
  assert.equal(rig.calls.inject.length, 11, '之后复查零新 send（零说明）');
});

hostTest('DN-6：REL-NOTES-01 不回归——聚合说明注入失败后同批只重投聚合一条；被接受的说明每批仍至多 3 逐条＋1 聚合', async () => {
  const rig = sRig({ injectFailsAt: 14 }); // 第 14 次 inject＝聚合说明（队内末项）
  await ledger.releaseWait(await readyJobs(rig, 'job-dn6-'), rig.OWNER);
  assert.equal(rig.calls.inject.length, 14, '前置：10 正文＋3 逐条说明被接受，聚合说明注入被拒');
  assert.match(textOf(rig.calls.inject[13]), /2 more settled job/, '前置：失败项＝聚合说明');
  for (const i of [11, 12, 13]) {
    assert.equal(ledger.jobs.get(`job-dn6-${pad2(i)}`).deferredNoteUnaccepted, false,
      `第 ${String(i)} 作业的逐条说明已被接受`);
  }
  for (const i of [14, 15]) {
    assert.equal(ledger.jobs.get(`job-dn6-${pad2(i)}`).deferredNoteUnaccepted, true,
      `第 ${String(i)} 作业（聚合成员）记未被接受标记`);
  }
  await review(rig);
  assert.equal(rig.calls.inject.length, 15, '同批复查只重投聚合说明一条（修前零新说明）');
  assert.match(textOf(rig.calls.inject[14]), /2 more settled job/, '重投的聚合说明计数 2');
  const texts = rig.calls.inject.map(textOf);
  const accepted = texts.filter((_, index) => index !== 13).filter((text) => NOTE_SHAPE.test(text));
  assert.equal(accepted.filter((text) => AGGREGATE_NOTE.test(text)).length, 1, '被接受的聚合说明 1 条');
  assert.equal(accepted.length, 4, '被接受的说明合计 4 条＝3 逐条＋1 聚合（同批入队 5 次）');
  await review(rig);
  assert.equal(rig.calls.inject.length, 15, '同批再复查零新 send');
});

hostTest('DN-7：并发形态——①登记与冲刷之间关批且注入抛错：不抛错、新批复查重投；②说明在队时条目被等待载体交付：之后零说明；③忙路径部分失败：已接受说明的去重保持；④忙路径构造抛错：已接受说明保持登记、其后未接受的说明撤销登记（同批新到的作业照常得到说明，关批后在新批重投）', async () => {
  // ① 关批竞速（RN-G ② 形态）：冲刷读 agent.status 时（登记之后、注入之前）
  // 领取事件关批；首条说明注入抛错——撤销作用于登记时捕获的批对象，不抛错。
  // 本腿区分不了「只重投说明」与「落入正文路径」：裸 claimed 只关批，新批的条目
  // 额度仍被 10 条未领取的正文尾部占满，第 11–15 作业即使进入正文投递路径也
  // 整条延后、照样产生说明，`retried` 两种做法下相同。「不投正文」只由 ④ 关批后
  // 的新批断言锚定（尾部已清空，`fresh` 恰为 3 条说明）；DN-5 ① 锚定的是另一半
  //——条目经等待载体交付后（不再额度延后、标记已清）复查不再说明。
  {
    const rig = sRig({ injectFailsAt: 11 }); // 第 11 次 inject＝首条说明
    const token = await readyJobs(rig, 'job-dn7a-');
    const claimed = rig.listeners.get('agent/inbox/claimed');
    let fired = false;
    Object.defineProperty(rig.agent, 'status', {
      get() {
        if (!fired) { fired = true; claimed({ agent: { id: rig.OWNER } }); }
        return 'running';
      }
    });
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(fired, true, '前置：登记之后、冲刷读 status 时关批');
    assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '前置：批对象已丢弃');
    assert.equal(rig.calls.inject.length, 11, '不抛错：10 正文被接受、首条说明被拒即止');
    for (let i = 11; i <= 15; i += 1) {
      assert.equal(ledger.jobs.get(`job-dn7a-${pad2(i)}`).deferredNoteUnaccepted, true,
        `第 ${String(i)} 作业记未被接受标记`);
    }
    await review(rig);
    const retried = rig.calls.inject.slice(11).map(textOf);
    assert.equal(retried.length, 4, '新批复查重投 4 条说明（修前零新说明）');
    assert.deepEqual(retried.slice(0, 3), [11, 12, 13].map((i) => noteTextOf(`job-dn7a-${pad2(i)}`)),
      '逐条说明 3 条');
    assert.match(retried[3], /2 more settled job/, '聚合说明 1 条（计数 2）');
  }
  // ② 说明在队时条目被等待载体交付（装置同 DN-5 ②），之后零说明。
  {
    const rig = await pickupDuringFlush('job-dn7b-');
    assert.equal(rig.calls.inject.length, 11, '前置：10 正文被接受、首条说明注入抛错');
    assert.equal(rig.picked.delivered.length, 5, '前置：第 11–15 作业经等待载体交付');
    await review(rig);
    assert.equal(rig.calls.inject.length, 11, '之后复查零新 send（零说明）');
  }
  // ③ 忙路径部分失败（内层 catch）：inject 在已接受的说明之后抛错。
  {
    const rig = sRig({ budget: 10, injectFailsAt: 3 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-dn7c-1', 'A'.repeat(10)); // 正文占满批预算
    await rig.readyJob('job-dn7c-2', 'BODY-DN7C-2'); // 预算耗尽 → 逐条说明
    await rig.readyJob('job-dn7c-3', ''); // 空正文 → 状态行
    await rig.readyJob('job-dn7c-4', 'BODY-DN7C-4'); // 预算耗尽 → 逐条说明
    await rig.readyJob('job-dn7c-5', ''); // 空正文 → 状态行
    // 队列＝[正文 1、说明 2、状态行 3、说明 4、状态行 5]；第 3 次注入（状态行 3）
    // 抛错——失败项及其后回滚，下标之前的说明 2 已被接受。
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 3, '前置：前 3 项被接受，第 3 次注入抛错');
    assert.equal(textOf(rig.calls.inject[1]), noteTextOf('job-dn7c-2'), '前置：第 2 作业的说明已被接受');
    const entry2 = ledger.jobs.get('job-dn7c-2');
    const entry4 = ledger.jobs.get('job-dn7c-4');
    assert.ok(entry2.deferredByQuota === true && entry2.deferredNoteUnaccepted === false,
      '第 2 作业：说明已被接受，无标记');
    assert.ok(entry4.deferredByQuota === true && entry4.deferredNoteUnaccepted === true,
      '第 4 作业：说明未被接受，记标记');
    await review(rig);
    const again = rig.calls.inject.slice(3).map(textOf);
    assert.equal(again.length, 3, '重投失败项及其后：状态行 3、说明 4、状态行 5（修前只有两条状态行）');
    assert.match(again[0], /job-dn7c-3/, '状态行 3 补投');
    assert.equal(again[1], noteTextOf('job-dn7c-4'), '说明 4 在队内的位置保持（先于其后的状态行）');
    assert.match(again[2], /job-dn7c-5/, '状态行 5 补投');
    assert.equal(rig.calls.inject.map(textOf).filter((text) => text === noteTextOf('job-dn7c-2')).length, 1,
      '已接受的说明（第 2 作业）去重保持：不重投');
  }
  // ④ 忙路径构造抛错（外层 catch）。队列须只含说明：沿用 DN-1 的首次到达（10 条
  // 正文已交付、4 个作业的说明失败，各入队 1 次），第二次到达的队列＝3 条 send
  //（第 12、13 作业的逐条说明与第 14、15 作业的聚合说明，覆盖 4 个作业）：
  // 第 1 条（累计第 13 次构造）构造并注入后被接受，第 2 条（累计第 14 次构造）
  // 的载体消息构造抛错。队列只含说明——本腿断言的是说明的登记与名额；已接受
  // 正文在同队后续构造抛错时不回滚，由 S8 单独锚定。抛错项及其后的说明入队
  // 已满 2 次、同批不再构造，撤销对不对只能从登记状态、同批新到的延后作业与
  // 关批后的新批看出。
  {
    const rig = sRig({ injectFailsAt: 12, constructFailsAt: 14 });
    const warn = captureWarn();
    try {
      await ledger.releaseWait(await readyJobs(rig, 'job-dn7d-'), rig.OWNER);
      assert.equal(rig.calls.inject.length, 12, '前置：10 正文已交付、4 个作业的说明失败');
      await review(rig);
      assert.equal(rig.calls.inject.length, 13, '构造抛错前的 1 条说明被接受，其后不再注入');
      assert.ok(warn.lines.some((text) => text.includes('completion delivery for')
        && text.includes('message construct #14 refused')),
      '诊断行记录构造抛错（外层 catch）');
      assert.equal(textOf(rig.calls.inject[12]), noteTextOf('job-dn7d-12'), '前置：被接受的是第 12 作业的说明');
      // 登记状态：已接受的说明保持登记；构造抛错项及其后未接受的说明撤销登记
      //（去重集合与名额），入队次数不退。
      const notes = ledger.subjects.get(rig.OWNER).batch.deferredNotes;
      assert.deepEqual([...notes.individualJobs], ['job-dn7d-11', 'job-dn7d-12'],
        '已接受的逐条说明保持登记，未接受的移出去重集合');
      assert.equal(notes.individual, 2, '逐条名额只占被接受的 2 条');
      assert.equal(notes.aggJobs.size, 0, '聚合集合清空');
      assert.equal(notes.aggSent, 0, '聚合名额退回');
      assert.deepEqual([12, 13, 14, 15].map((i) => notes.attempts.get(`job-dn7d-${pad2(i)}`)), [2, 2, 2, 2],
        '入队次数不退：各 2 次');
      for (const i of [11, 12]) {
        assert.equal(ledger.jobs.get(`job-dn7d-${pad2(i)}`).deferredNoteUnaccepted, false,
          `第 ${String(i)} 作业：说明已被接受，标记已清`);
      }
      for (const i of [13, 14, 15]) {
        assert.equal(ledger.jobs.get(`job-dn7d-${pad2(i)}`).deferredNoteUnaccepted, true,
          `第 ${String(i)} 作业：未接受的说明已撤销登记，标记仍在`);
      }
      await review(rig);
      assert.equal(rig.calls.inject.length, 13, '同批再复查零新 send（未接受的说明入队已满 2 次）');
      // 同批新到的延后作业：名额没有被未接受的说明占住，照常得到逐条说明。
      await rig.readyJob('job-dn7d-16', '');
      assert.equal(rig.calls.inject.length, 14, '同批新到的第 16 作业入队说明');
      assert.equal(textOf(rig.calls.inject[13]), noteTextOf('job-dn7d-16'), '第 16 作业得到逐条说明（撤销退回的名额可用）');
      // 跨批：关批后入队次数复位，仍带标记的 13–15 作业在新批重新入队说明；已接受
      // 的 11、12、16 作业无标记，不重投——撤销若误伤已接受的说明，会在这里显形。
      fireClaimed(rig);
      assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '前置：批已关闭');
      await review(rig);
      const fresh = rig.calls.inject.slice(14).map(textOf);
      assert.deepEqual(fresh, [13, 14, 15].map((i) => noteTextOf(`job-dn7d-${pad2(i)}`)),
        '新批只为仍带标记的 13–15 作业重新入队说明（各一条逐条）');
    } finally {
      warn.restore();
      rig.restoreMessageFactory();
    }
  }
});

hostTest('DN-9：逐条与聚合合并计数——同一作业先经逐条说明失败、重投时逐条名额已被占满而入聚合又失败；同批第三次到达不再为该作业构造说明', async () => {
  const rig = sRig({ injectFailsAt: [12, 15] });
  // 逐个结算（readSettled 即时冲刷），主体无活等待。
  for (let i = 1; i <= 10; i += 1) {
    await rig.readyJob(`job-dn9-${pad2(i)}`, '');
  }
  await rig.readyJob('job-dn9-11', ''); // 逐条说明：接受
  await rig.readyJob('job-dn9-12', ''); // 逐条说明：第 12 次注入抛错
  assert.equal(rig.calls.inject.length, 12, '前置：第 12 作业的逐条说明注入被拒（失败尝试也计入）');
  await rig.readyJob('job-dn9-13', ''); // 逐条说明 2：接受
  await rig.readyJob('job-dn9-14', ''); // 逐条说明 3：接受，逐条名额占满
  assert.equal(rig.calls.inject.length, 14, '前置：第 13、14 作业的逐条说明被接受，逐条名额占满');
  await review(rig);
  assert.equal(rig.calls.inject.length, 15, '第 12 作业重投：入聚合，第 15 次注入抛错（修前仍 14 次）');
  assert.match(textOf(rig.calls.inject[14]), /1 more settled job/, '重投的是聚合说明（计数 1）');
  assert.equal(ledger.jobs.get('job-dn9-12').deferredNoteUnaccepted, true, '聚合说明又失败：标记仍在');
  await review(rig);
  assert.equal(rig.calls.inject.length, 15,
    '同批第三次到达不再为第 12 作业构造说明（逐条与聚合合并计满 2 次）');
});


// ═══ WAIT-BUDGET-01：组稿间隙的预算记账（设计 §2.6）═══
//
// 宿主时序（rc.5 dsh-agent-loop，E1/E2）：preStep 内 inbox.claim()（逐消息发
// agent/inbox/claimed①）→ await 组稿间隙（systemPrompt.assemble 等）→
// agent/pre-step 瀑布③ → 模型调用。间隙内及之后注入的完成消息都进**同一次**
// 未来输入——旧实现在每处关批点把下一批复位为全额，①与③重复关批使同一输入
// 内的两次开批各取一份（受控反例：上限 10、两次合计 20）。修复＝开批一律按
// 存活尾部派生（#newBatch：full − Σ未领取完成消息计费字符，unclaimedSends
// 按载体消息 id 记账），①②③与关批零预算写入；条目随领取/丢弃出册。WB-1
// 锚定反例（修前红＝合计 20），WB-2 锚 nextTurn 滞留的跨窗压缩（E2：followup
// 落 nextTurn、claim('next-turn') 每次仅取队首 1 条），WB-3 锚②关批不触碰
// 预算，WB-4 白盒锚记账口径（含部分失败保留已接受项），WB-5 锚批缺席证据
// 链无陈旧扣除。

hostTest('WB-1：领取与步边界间的完成消息共享同一份预算——①→A 注入计费→③关批→B 开批 full−10 为 0 整条延后（修前红：合计 20）', async () => {
  const rig = sRig({ budget: 10 });
  fireClaimed(rig); // ①（此时无消息：裸事件，只闩/关批）
  await rig.readyJob('job-wb1-a', 'A'.repeat(10)); // 组稿间隙内结算 → 完成消息注入（批1 开 full−0）
  assert.equal(rig.calls.inject.length, 1, '前置：A 的完成消息已注入');
  assert.ok(textOf(rig.calls.inject[0]).includes('A'.repeat(10)), '前置：A 正文整份在场');
  firePreStep(rig); // ③（同一 preStep 的瀑布段——其后注入仍进同一次未来输入）
  await rig.readyJob('job-wb1-b', 'B'.repeat(10)); // B 结算 → 新批开 full − 存活尾部(10)
  const texts = rig.calls.inject.map(textOf);
  assert.equal(texts.length, 2, 'B 得到延后说明载体（非正文）');
  assert.ok(!texts[1].includes('B'.repeat(10)), 'B 整条延后：同输入合计恰 ≤ 一份（修前红＝B 再取 10，合计 20）');
  assert.match(texts[1], /did not fit this batch|未排进当前交付批次/, 'B 得到延后说明（正文保留）');
  const bodyTens = (texts.join('\n').match(/[AB]{10}/g) ?? []).length;
  assert.equal(bodyTens, 1, '同窗两次开批的正文合计恰一份 10（额度不按关批次数倍增）');
  // 领取出册 → 回全额：①排空（A 被领取、尾部清零），零等待领取 B 完整恢复。
  fireClaimed(rig);
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.length, 1, '领取后 B 随零等待批交付');
  assert.equal(delivered[0].text, 'B'.repeat(10), 'B 全额恢复（A 出册后开批回 full）');
});

hostTest('WB-2：nextTurn 滞留的跨窗压缩——followup 整队按合并消息 id 登记一条，无关①不消费，领取后出册回全额', async () => {
  const rig = sRig({ status: 'idle', budget: 10 }); // 空闲 → followup（宿主投递落 nextTurn）
  await rig.readyJob('job-wb2-a', 'A'.repeat(10));
  assert.equal(rig.calls.followup.length, 1, '前置：A 经合并 followup 投递（落 nextTurn）');
  const merged = rig.calls.followup[0];
  const subject = ledger.subjects.get(rig.OWNER);
  assert.deepEqual(subject.unclaimedSends.get(merged.id), { chars: 10, items: 1, jobs: ['job-wb2-a'] }, '整队计费字符、条目数与作业 ID 列表按合并消息 id 登记一条（WAIT-ITEMS-01 同址双计）');
  firePreStep(rig); // 步边界③关批
  // 中间①领取了**别的**消息：nextTurn 滞留不在本次领取内（E2 事实——
  // claim('next-step') 不取 nextTurn、claim('next-turn') 每次仅取队首 1 条）。
  rig.listeners.get('agent/inbox/claimed')({ agent: { id: rig.OWNER }, message: { id: 'wb2-unrelated' } });
  assert.deepEqual(subject.unclaimedSends.get(merged.id), { chars: 10, items: 1, jobs: ['job-wb2-a'] }, '无关领取不清滞留条目（份额继续占用）');
  await rig.readyJob('job-wb2-c', 'C'.repeat(10)); // 空闲 → 合并 followup（延后说明）
  assert.equal(rig.calls.followup.length, 2, 'C 的载体到达（延后说明，非正文）');
  assert.ok(!textOf(rig.calls.followup[1]).includes('C'.repeat(10)),
    'nextTurn 滞留压缩：C 的批开 full−10 为 0，正文延后（方向保守）');
  fireClaimed(rig); // 排空：滞留 followup 与延后说明一并领取 → 尾部清零
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered[0]?.text, 'C'.repeat(10), '领取出册后开批回全额，C 完整恢复');
});

hostTest('WB-3：回合收尾②关批不触碰预算——滞留尾部继续压缩开额；无滞留时②后照常全额（回归腿）', async () => {
  {
    const rig = sRig({ budget: 10 });
    await rig.readyJob('job-wb3-a', 'A'.repeat(10)); // 完成消息注入（计费 10 入尾，未领取）
    rig.listeners.get('agent/turn-stopping')({ agent: { id: rig.OWNER } }); // ②关批
    assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '前置：②已关批（丢弃批对象）');
    await rig.readyJob('job-wb3-b', 'B'.repeat(10)); // 回合后新载体
    const bText = textOf(rig.calls.inject[1] ?? { content: [] });
    assert.ok(!bText.includes('B'.repeat(10)), '滞留尾部仍压缩：B 延后（②不释放额度）');
    fireClaimed(rig); // 排空领取（A 出册）
    const { delivered } = ledger.collectBatch(rig.OWNER, {});
    assert.equal(delivered[0]?.text, 'B'.repeat(10), '领取后开批回全额，B 完整交付');
  }
  {
    const rig = sRig({ budget: 10 });
    await rig.readyJob('job-wb3-c', 'C'.repeat(10));
    fireClaimed(rig); // 领取出册（尾部清零）
    rig.listeners.get('agent/turn-stopping')({ agent: { id: rig.OWNER } });
    await rig.readyJob('job-wb3-d', 'D'.repeat(10));
    assert.ok(textOf(rig.calls.inject[1]).includes('D'.repeat(10)), '回归腿：无滞留时②后照常全额交付');
  }
});

hostTest('WB-4：尾部记账口径——领取/丢弃出册、注入失败回滚移除、部分失败保留已接受项', async () => {
  {
    const rig = sRig({ budget: 10 });
    await rig.readyJob('job-wb4-a', 'A'.repeat(10));
    const subject = ledger.subjects.get(rig.OWNER);
    const [id] = [...subject.unclaimedSends.keys()];
    assert.deepEqual(subject.unclaimedSends.get(id), { chars: 10, items: 1, jobs: ['job-wb4-a'] }, '注入登记：载体消息 id → {chars, items, jobs}（正文份额＝1 条目，WAIT-ITEMS-01）');
    rig.listeners.get('agent/inbox/discarded')({ agent: { id: rig.OWNER }, message: { id } });
    assert.equal(subject.unclaimedSends.size, 0, '丢弃出册（份额随派生值自然释放）');
  }
  {
    const rig = sRig({ injectFailsAt: 1, budget: 10 });
    await rig.readyJob('job-wb4-b', 'B'.repeat(10));
    const subject = ledger.subjects.get(rig.OWNER);
    assert.equal(subject.unclaimedSends.size, 0, '注入失败回滚：未入箱的计费不滞留尾部');
    assert.equal(ledger.jobs.get('job-wb4-b').buffer, 'B'.repeat(10), '正文退回缓冲（既有回滚行为不变）');
  }
  {
    const rig = sRig({ injectFailsAt: 2, budget: 10 }); // 第二次 inject 抛错
    await rig.readyJob('job-wb4-c1', 'C'.repeat(5));
    await rig.readyJob('job-wb4-c2', 'D'.repeat(5));
    const subject = ledger.subjects.get(rig.OWNER);
    assert.equal(subject.unclaimedSends.size, 1, '部分失败：已接受项登记保留，失败项已移除');
    assert.ok([...subject.unclaimedSends.values()][0].chars <= 5, '保留条目＝已接受项的计费份额');
  }
});

hostTest('WB-5：批缺席的①不留陈旧扣除——③关批后①到达（批 null），随后开批不残留旧扣（派生值无陈旧）', async () => {
  const rig = sRig({ budget: 10 });
  await rig.readyJob('job-wb5-a', 'A'.repeat(10));
  fireClaimed(rig); // ①排空（A 领取出册）→ 关批
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '前置：已关批');
  fireClaimed(rig); // 批缺席的①（无新消息：裸事件）
  firePreStep(rig); // 再来一次③（批仍 null）
  await rig.readyJob('job-wb5-b', 'B'.repeat(10));
  assert.ok(textOf(rig.calls.inject[1]).includes('B'.repeat(10)),
    '批缺席证据链不产生陈旧扣除：B 按全额开批交付（无存储结转＝无陈旧可留）');
  assert.equal(ledger.subjects.get(rig.OWNER).unclaimedSends.size, 1, '当前在册＝B 自身（旧消息已出册）');
});

// ── WI 系列（WAIT-ITEMS-01）：条目占用的尾部记账 ────
// 计量单位＝完成消息载体内的作业条目数（正文条目、空正文合成条目与读取失败
// 注记各计 1；纯说明型 send 计 0——说明预算仍由批级 3＋1 配额独立有界，结转
// 不放大）。unclaimedSends 字符与条目同址双计、按载体消息 id 记账，#newBatch
// 条目起点＝存活尾部条目数、满批判定不变。WI-1 锚定修前红反例（领取点后
// 10 空正文结算、③关批后再 10——修前同次后续领取可收 20 条真实终态状态行，
// 超过共同输入 10 条配额），WI-2 锚读取失败注记腿，WI-3 锚 deferFlush 组稿
// 间隙腿，WI-4 锚 nextTurn 跨回合滞留腿，WI-5 白盒锚记账口径。

hostTest('WI-1：空正文条目按共同领取窗口结转——①后 10 空正文结算→③关批→再 10 个：后到 10 条整条延后（修前红：同窗 20 条状态行）', async () => {
  const rig = sRig({ budget: 4000 });
  fireClaimed(rig); // ①（无消息：裸事件，闩/关批）
  for (let i = 1; i <= 10; i += 1) await rig.readyJob(`job-wi1-a${String(i)}`, '');
  assert.equal(rig.calls.inject.length, 10, '前置：A 波 10 条空正文状态行已注入（未领取）');
  firePreStep(rig); // ③关批（批对象丢弃；条目占用保持在尾部登记，不随关批清除）
  for (let i = 1; i <= 10; i += 1) await rig.readyJob(`job-wi1-b${String(i)}`, '');
  const texts = rig.calls.inject.map(textOf);
  // 状态行条目（0 chars 形态）只应来自 A 波：B 波条目起点＝尾部 10 → 整条延后。
  const statusLineItems = texts.filter((text) => /\(0 chars\)/.test(text));
  assert.equal(statusLineItems.length, 10, `同窗真实条目合计恰 10（实得 ${String(statusLineItems.length)}；修前红＝20）`);
  const notices = texts.filter((text) => /did not fit this batch|未排进当前交付批次|were also deferred|同样延后/.test(text));
  assert.equal(notices.length, 4, 'B 波按批级配额附 3 逐条＋1 聚合延后说明（结转不放大说明预算）');
  // 领取出册 → 条目配额恢复：B 波随零等待批交付（10 条状态行进批）。
  fireClaimed(rig);
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.filter((item) => item.jobId.startsWith('job-wi1-b')).length, 10, '领取后 B 波 10 条全部进批（条目出册恢复配额）');
});

hostTest('WI-2：读取失败注记同样结转——③前 10 条注记在册，③后再结算的读取失败条目整条延后', async () => {
  const rig = sRig({ budget: 4000 });
  fireClaimed(rig);
  const failSettle = async (jobId) => {
    ledger.noteJobStarted(rig.ctx, rig.config, jobId, rig.OWNER);
    const entry = ledger.jobs.get(jobId);
    entry.terminal = { status: 'completed' };
    const realRead = rig.ctx.jobs.read;
    rig.ctx.jobs.read = async () => { throw new Error('registry read exploded'); };
    await ledger.readSettled(jobId);
    rig.ctx.jobs.read = realRead;
  };
  for (let i = 1; i <= 10; i += 1) await failSettle(`job-wi2-a${String(i)}`);
  assert.equal(rig.calls.inject.length, 10, '前置：10 条读取失败注记已注入（各计 1 条目）');
  firePreStep(rig);
  await failSettle('job-wi2-b1');
  const texts = rig.calls.inject.map(textOf);
  const bStatus = texts.filter((text) => /job-wi2-b1/.test(text) && /\(0 chars\)/.test(text));
  assert.equal(bStatus.length, 0, '满批判定对读取失败注记生效：后到注记不进批（修前红＝第 11 条状态行入批）');
  assert.ok(texts.some((text) => /job-wi2-b1/.test(text) && /did not fit this batch|未排进当前交付批次/.test(text)), '后到注记按延后说明可见（出路完整）');
});

hostTest('WI-3：deferFlush 组稿间隙的待投递项按条目数并入——pendingSends 在册时新批条目起点承接', async () => {
  const rig = sRig({ budget: 4000 });
  fireClaimed(rig);
  // 白盒构造 #yieldFinalReview 的间隙形态（逐条构造〔deferFlush〕与单次冲刷
  // 之间的窗口，L2048/L2051）：pendingSends 持有已计费 send、尚未登记消息 id。
  ledger.claimWait(rig.OWNER); // 经 #subject 建主体账目（活等待在册，不冲刷 pendingSends）
  const subject = ledger.subjects.get(rig.OWNER);
  for (let i = 1; i <= 10; i += 1) {
    subject.pendingSends.push({
      kind: 'completion', jobId: `job-wi3-g${String(i)}`, lang: 'en',
      billed: 0, items: [{ jobId: `job-wi3-g${String(i)}`, text: '' }],
      render: () => `gap item ${String(i)}`
    });
  }
  // 公开开批入口（首等份额）：条目起点须＝间隙在册条目数 → 满批、份额 0
  //（修前红＝条目从 0 起、照常开正份额）。
  const share = ledger.openFirstWaitShare(rig.OWNER, rig.config);
  assert.equal(share, 0, '间隙条目计入开批：满批 → 首等份额 0（修前红＝正份额）');
  assert.equal(subject.batch.items, 10, '批条目起点＝间隙在册条目数（WAIT-ITEMS-01）');
});

hostTest('WI-4：nextTurn 跨回合滞留的条目占用——合并 followup 在册（未领取），新批条目起点承接', async () => {
  const rig = sRig({ status: 'idle', budget: 4000 }); // 空闲 → followup（落 nextTurn）
  for (let i = 1; i <= 10; i += 1) await rig.readyJob(`job-wi4-a${String(i)}`, '');
  assert.equal(rig.calls.followup.length, 10, '前置：A 波 10 条 followup 已投（各滞留 nextTurn，未领取）');
  firePreStep(rig); // 步边界关批（滞留 followup 不被消费）
  rig.listeners.get('agent/inbox/claimed')({ agent: { id: rig.OWNER }, message: { id: 'wi4-unrelated' } }); // 无关领取不清滞留
  await rig.readyJob('job-wi4-b1', '');
  assert.equal(rig.calls.followup.length, 11, 'B1 经 followup 到达（延后说明，非状态行）');
  assert.ok(!/\(0 chars\)/.test(textOf(rig.calls.followup[10])),
    'nextTurn 滞留的 10 条目跨窗占用：B1 整条延后（修前红＝状态行进 followup）');
  fireClaimed(rig); // 排空领取（滞留 followup 与延后说明一并领取 → 条目出册）
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.ok(delivered.some((item) => item.jobId === 'job-wi4-b1'), '领取出册后条目配额恢复，B1 进批交付');
});

hostTest('WI-5：条目记账白盒——unclaimedSends 同址双计，claim/discard 出册，批条目起点派生', async () => {
  const rig = sRig({ budget: 4000 });
  fireClaimed(rig);
  await rig.readyJob('job-wi5-a', 'AAAA');
  await rig.readyJob('job-wi5-b', '');
  const subject = ledger.subjects.get(rig.OWNER);
  const entries = [...subject.unclaimedSends.entries()];
  assert.equal(entries.length, 2, '两条载体消息在册');
  const chars = entries.reduce((sum, [, value]) => sum + value.chars, 0);
  const items = entries.reduce((sum, [, value]) => sum + value.items, 0);
  assert.equal(chars, 4, '字符合计＝正文份额（空正文计 0）');
  assert.equal(items, 2, '条目合计＝2（正文条目＋空正文合成条目各 1）');
  const [bodyId] = entries.find(([, value]) => value.items === 1 && value.chars === 4);
  rig.listeners.get('agent/inbox/discarded')({ agent: { id: rig.OWNER }, message: { id: bodyId } });
  const rest = [...subject.unclaimedSends.values()];
  assert.equal(rest.length, 1, '丢弃出册：仅剩空正文条目载体');
  assert.equal(rest[0].items, 1, '条目随消息出册（存活尾部条目数＝1）');
  firePreStep(rig);
  await rig.readyJob('job-wi5-c', '');
  const texts = rig.calls.inject.map(textOf);
  assert.equal(texts.filter((text) => /\(0 chars\)/.test(text)).length, 2,
    '丢弃后条目占用＝1：新批可再装（C 状态行进批——起点派生＝存活尾部条目数）');
});

// ── NI-1（WAIT-NOTE-ID-01）：长 ID 自适应说明行（设计 §2.6／adaptiveNote）──
//
// 分档按**渲染长度**实测：定向变体整行 ≤ 上限用之；超限降无 targets 变体
//（裸 id 一次＋零等待出路——任意合法 ID 下可执行）；仍超限降无 id 最小行
//（点名出路＝job_list 取完整编号后定向调用——状态行经 clampNote 可裁短编号，
// 不指认它为编号来源）；末档 clampNote 收尾。说明预算不放大（cap 即该行
// 既有上限）。观测阈值（en：deferredNotice 定向约 38 字符 id 起、readFailed
// 定向约 47 字符 id 起溢出）写注释不写判据——判据锚分档行为本身。
hostTest('NI-1：任意合法作业 ID 下延后/读失败/留存溢出说明仍有完整可执行出路——分档按渲染长度（en/zh）', async () => {
  const { entryNoteLines } = await import('../lib/delivery.js');
  for (const lang of ['en', 'zh']) {
    const shortId = 'j'.repeat(20);
    const midId = 'm'.repeat(104);
    const longId = 'L'.repeat(200);
    // 延后说明三档（完成消息路径，预算 1 触发延后）；按「未排进批次」特征取
    // 通知消息（超长 id 档降为无 id 聚合形，不能按 id 找）。
    const settle = async (rig, id) => {
      const token = ledger.claimWait(rig.OWNER);
      await rig.readyJob(`job-ni1-${lang}-fill`, 'S');
      await rig.readyJob(id, 'T');
      await ledger.releaseWait(token, rig.OWNER);
      return rig.calls.inject.map(textOf).find((text) => /did not fit this batch|未排进当前交付批次|were also deferred|同样延后/.test(text));
    };
    {
      const rig = sRig({ budget: 1, lang });
      const notice = await settle(rig, shortId);
      assert.ok(notice !== undefined && notice.length <= 400, `${lang}：短 id 定向变体整行 ≤400`);
      assert.ok(notice.includes(`targets=[{kind:"job", id:"${shortId}"}]`), `${lang}：定向示例完整在场（未被截断）`);
    }
    {
      const rig = sRig({ budget: 1, lang });
      const notice = await settle(rig, midId);
      assert.ok(notice !== undefined && notice.length <= 400, `${lang}：中长 id（104 字符）整行 ≤400`);
      if (lang === 'en') {
        assert.ok(!notice.includes('targets='), 'en：104 字符 id 降 .noTarget（定向示例放不下，398/400 紧界）');
        assert.ok(notice.includes(midId), 'en：裸 id 一次在场');
      } else {
        assert.ok(notice.includes(`targets=[{kind:"job", id:"${midId}"}]`), 'zh：定向变体保持（zh 富余，按语言分别断言）');
      }
      assert.match(notice, /async_wait\((targets=\[[^\]]*\], )?wait_ms=0\)/, `${lang}：完整可执行的零等待出路在场（定向形或无 targets 形）`);
      assert.ok(!notice.includes('...'), `${lang}：未被 clampNote 裁尾（出路不被截成无效调用）`);
    }
    {
      const rig = sRig({ budget: 1, lang });
      const notice = await settle(rig, longId);
      assert.ok(notice !== undefined && notice.length <= 400, `${lang}：超长 id（200 字符）整行 ≤400`);
      assert.ok(!notice.includes('targets='), `${lang}：无内嵌定向示例（降 .noTarget／聚合形）`);
      assert.match(notice, /async_wait\(wait_ms=0\)/, `${lang}：聚合形一并领取出路完整（真实承诺）`);
      assert.ok(!notice.includes('...'), `${lang}：无裁尾`);
    }
    // 读失败注记三档（entryNoteLines 单元层；同 adaptiveNote 通道）。观测阈值
    //（en：定向约 47 字符 id 起溢出、.noTarget 容至约 55、更长降 .minimal）写
    // 注释不写判据——判据锚分档行为本身，按语言分别断言。
    {
      const rfShort = entryNoteLines({ readFailed: true, jobId: 'r'.repeat(20) }, lang).join('\n');
      assert.ok(rfShort.length <= 200, `${lang}：读失败短 id ≤200`);
      assert.ok(new RegExp(`targets=\\[\\{kind:"job", ?id:"${'r'.repeat(20)}"\\}\\]`).test(rfShort), `${lang}：读失败定向重试完整`);
      const rfMid = entryNoteLines({ readFailed: true, jobId: 'q'.repeat(50) }, lang).join('\n');
      assert.ok(rfMid.length <= 200, `${lang}：读失败中长 id（50 字符）≤200`);
      if (lang === 'en') {
        assert.ok(!rfMid.includes('targets='), 'en：定向示例放不下，降档（.noTarget 亦超界时直达 .minimal——「不代表结果为空」加长后）');
        assert.match(rfMid, /job_list/, 'en：.minimal 的 job_list 出路在场（取完整编号后定向重试）');
      } else {
        assert.ok(rfMid.includes('targets='), 'zh：定向变体保持（zh 富余，按语言分别断言）');
      }
      const rfLong = entryNoteLines({ readFailed: true, jobId: 'w'.repeat(200) }, lang).join('\n');
      assert.ok(rfLong.length <= 200, `${lang}：读失败超长 id ≤200`);
      assert.ok(!rfLong.includes('targets=') && !rfLong.includes('w'.repeat(50)), `${lang}：降 .minimal（无 id 内嵌）`);
      assert.match(rfLong, /job_list/, `${lang}：.minimal 出路＝job_list 取完整编号（WAIT-NOTE-ID-01 残余——不指认状态行）`);
      assert.match(rfLong, /async_wait/, `${lang}：定向 async_wait 重试出路在场`);
      assert.ok(!/编号见其状态行|id in its status line/.test(rfLong), `${lang}：状态行编号指认缺席（修前红＝在场）`);
    }
    // 留存溢出行三档（entryNoteLines 单元层）。
    {
      const spill = (jobId) => entryNoteLines(
        { jobId, spillPaths: ['p1', 'p2', 'p3'], spillFrom: 0, spillCount: 1 }, lang
      ).find((line) => /Retained-path listing is paged|留存路径分批列出/.test(line)) ?? '';
      assert.ok(spill('s'.repeat(20)).includes(`targets=[{kind:"job", id:"${'s'.repeat(20)}"}]`),
        `${lang}：留存溢出短 id 定向`);
      const spLong = spill('t'.repeat(200));
      assert.ok(spLong.length <= 200 && !spLong.includes('targets='), `${lang}：留存溢出超长 id 降档入界`);
      assert.match(spLong, /async_wait\(wait_ms=0\)/, `${lang}：留存溢出降档出路完整`);
      assert.match(spLong, /job_list/, `${lang}：留存溢出 .minimal 出路＝job_list（不指认状态行）`);
    }
    // 转义扩展（WAIT-NOTE-ESCAPE-01）：含双引号／反斜杠的合法 ID
    // 内嵌调用示例仍为有效调用串（id 位为 JSON 编码形态）；点名续取类键与
    // 子代理标识同规则；自然语言位置按宿主原文转述（不转义）。
    {
      const { t } = await import('../lib/text.js');
      const escId = 'a"b\\c'; // 双引号＋反斜杠（宿主允许非空 jobKind 含两者）
      const rfEsc = entryNoteLines({ readFailed: true, jobId: escId }, lang).join('\n');
      assert.ok(rfEsc.includes('id:"a\\"b\\\\c"'), `${lang}：读失败定向示例 id 位为 JSON 编码（引号／反斜杠转义在场）`);
      assert.ok(!rfEsc.includes('id:"a"b\\c"'), `${lang}：未转义形态缺席（修前红＝无效调用串）`);
      const waitAgain = t(lang, 'note.waitAgain', { jobId: escId, waitedMs: 5, maxWaitMs: 600000 });
      assert.ok(waitAgain.includes('id:"a\\"b\\\\c"'), `${lang}：点名续取类键（note.waitAgain）同规则转义`);
      const agentStarted = t(lang, 'note.agentStarted', { agentId: 'x"y', defaultWaitMs: 60000 });
      assert.ok(agentStarted.includes('id:"x\\"y"'), `${lang}：子代理标识同规则（{agentIdEsc}）`);
      const partialPending = t(lang, 'wait.partialPending', { jobId: escId, chars: 30 });
      assert.ok(partialPending.includes('id:"a\\"b\\\\c"'), `${lang}：外来续段键——示例位转义`);
      assert.ok(partialPending.includes(escId), `${lang}：自然语言位按宿主原文（不转义）`);
    }
  }
});


// ═══ REL-TERMINAL-01：终态细节进完成消息与等待返回（设计 r14 §4）═══
//
// T1 是受控反例：修前完成消息只渲染 {jobId, status, chars}——killed＋信号＋
// 非零退出码＋诊断在两条路径上都只有 killed 一个词。修后行序（§4.2）：
// 状态行→正文→结局标记行（与前台 jobs.js exitStatusMarker 同判据：信号优先、
// 其次非零退出码、成功无标记）→诊断行（首行必要、第二行可降级＋省略计数）
// →lossy／留存行。
//
// 设计 T1 矩阵行写「断言含 143」；规范节 §4.2 的标记判据是信号优先（与前台
// 逐字一致），信号在场时不另投退出码行——按规范节实现，退出码可见性由本组
// T1 的无信号退出码断言与 T5 结构化字段覆盖。

hostTest('T1 受控反例两语：killed＋SIGTERM＋非零退出码＋唯一诊断文本全部可见（修前红）', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-t1', 'T1-BODY', {
      status: 'killed', exitCode: 143, signal: 'SIGTERM', detail: 'UNIQUE-DIAG-7f3a'
    });
    await rig.readyJob('job-t1b', 'T1-BODY-B', { status: 'completed', exitCode: 7, detail: 'DIAG-EXIT-7' });
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 2, `${lang}：两条完成消息（忙路径逐条）`);
    const killed = textOf(rig.calls.inject[0]);
    // 信号优先（§4.2 与 jobs.js:304-310 同判据）：killed＋信号→信号标记行，
    // 不再叠加退出码行（与前台逐字一致；143 与信号是同一次终止的两个读数）。
    assert.ok(killed.includes('SIGTERM'), `${lang}：信号标记在场`);
    assert.ok(killed.includes('UNIQUE-DIAG-7f3a'), `${lang}：唯一诊断文本在场（修前只有 killed）`);
    assert.ok(!killed.includes('143'), `${lang}：信号在场不另投退出码行（前台同口径）`);
    // 无信号的非零退出码：退出码标记行必须可见（真实结局不因载体丢失）。
    const exited = textOf(rig.calls.inject[1]);
    assert.ok(exited.includes('7'), `${lang}：非零退出码可见`);
    assert.ok(exited.includes('DIAG-EXIT-7'), `${lang}：completed 条目的诊断行在场`);
  }
});

hostTest('T2 零退出成功条目：无标记行（不添噪声），诊断仍随事实渲染', async () => {
  const rig = sRig({ lang: 'en' });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-t2', 'T2-BODY', { status: 'completed', exitCode: 0 });
  await ledger.releaseWait(token, rig.OWNER);
  const text = textOf(rig.calls.inject[0]);
  assert.ok(!text.includes('exit code'), '零退出：无退出码标记行（成功由无失败标记表达）');
  assert.ok(!text.includes('signal'), '无信号：无信号标记行');
  assert.ok(text.includes('T2-BODY') && text.includes('completed'), '状态与正文照常');
});

hostTest('T3 killed＋信号＋退出码＋诊断：标记行与诊断首行都在，正文与标记不重复渲染', async () => {
  const rig = sRig({ lang: 'zh' });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-t3', 'T3-BODY-唯一正文', {
    status: 'killed', exitCode: 137, signal: 'SIGKILL', detail: 'T3-DIAG-唯一诊断'
  });
  await ledger.releaseWait(token, rig.OWNER);
  const text = textOf(rig.calls.inject[0]);
  assert.equal(text.split('T3-BODY-唯一正文').length - 1, 1, '正文恰一次');
  assert.equal(text.split('SIGKILL').length - 1, 1, '标记行恰一次（不与正文重复）');
  assert.equal(text.split('T3-DIAG-唯一诊断').length - 1, 1, '诊断首行恰一次');
});

hostTest('T4 极端多行诊断（40 行）：状态/标记/诊断首行仍在，仅 2 行诊断＋省略计数', async () => {
  const rig = sRig({ lang: 'en' });
  const detail = Array.from({ length: 40 }, (_, i) => `DIAG-LINE-${String(i + 1).padStart(2, '0')}`).join('\n');
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-t4', '', { status: 'killed', exitCode: 143, signal: 'SIGTERM', detail });
  await ledger.releaseWait(token, rig.OWNER);
  const text = textOf(rig.calls.inject[0]);
  assert.ok(text.includes('SIGTERM'), '标记行在（预算压力下不丢）');
  assert.ok(text.includes('DIAG-LINE-01'), '诊断首行在（必要结局，永不丢）');
  assert.ok(text.includes('DIAG-LINE-02'), '诊断第二行在（预算内可降级但未超限）');
  assert.ok(!text.includes('DIAG-LINE-03'), '第三行起省略');
  assert.ok(text.includes('38 more diagnostic lines'), '省略行数如实计数（40−2）');
});

hostTest('T5 等待返回结构化字段：已知才有、未知则无键；status_line 追加行与完成消息同词', async () => {
  const rig = await buildRig('t5', [], {
    jobsList: () => [
      { id: 'ext-t5', status: 'killed', exitCode: 143, signal: 'SIGTERM', detail: 'T5-DIAG-A\nT5-DIAG-B\nT5-DIAG-C' },
      { id: 'ext-t5b', status: 'completed', exitCode: 0 }
    ],
    jobsRead: async (jobId) => ({ chunks: [{ channel: 'stdout', text: `BODY-${String(jobId)}` }] })
  });
  try {
    // 一次零等待触发零退出目标 ext-t5b：批次除触发目标外，还按 RA-FOREIGN-
    // DISCOVERY 捎带账本外已终态的 ext-t5（同一领取窗口的可用结果随批交付，
    // 需求 9.3.2「内容随等待返回交付」）——两个条目的断言面在同一次返回上
    // 各自完整（旧版分两次触发的前提是账本不发现外来终态，已不成立）。
    const okOutcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-t5b' }] }, rig.exec()
    );
    assert.equal(okOutcome.status, 'completed', '前置：零退出目标已终态，零等待即完成');
    const okRow = okOutcome.delivered.find((row) => row.job_id === 'ext-t5b');
    assert.ok(okRow !== undefined, '零退出条目在批');
    assert.ok(!('exit_code' in okRow) && !('signal' in okRow) && !('detail' in okRow),
      '零退出完成条目：三个新字段全部无键（没值就不写这个键）');
    const okOut = okOutcome.outputs.find((row) => row.job_id === 'ext-t5b');
    assert.ok(okOut.status_line !== undefined && !okOut.status_line.includes('\n'),
      '零退出条目 status_line 仍单行（无追加行）');

    // 捎带的 killed 条目（RA-FOREIGN-DISCOVERY＋RA-YIELD-FACTS 同批断言）：
    const ride = okOutcome.delivered.find((row) => row.job_id === 'ext-t5');
    assert.ok(ride !== undefined, '账本外终态作业随批捎带（9.3.2，不再要求显式点名）');
    assert.equal(ride.exit_code, 143, 'killed 条目 exit_code 已知非零→携带');
    assert.equal(ride.signal, 'SIGTERM', 'killed 条目 signal 已知→携带');
    assert.ok(ride.detail.includes('T5-DIAG-A'), 'detail 首行在场');
    assert.ok(ride.detail.includes('2 more diagnostic lines'), '多行 detail 尾接省略计数');
    const rideOut = okOutcome.outputs.find((row) => row.job_id === 'ext-t5');
    assert.ok(rideOut.status_line.includes('[killed by signal: SIGTERM]'), 'status_line 追加标记行（与完成消息同词）');
    assert.ok(rideOut.status_line.includes('T5-DIAG-A'), 'status_line 追加诊断首行');
    assert.equal(rideOut.exit_code, 143, 'outputs 条目同带结构化字段');

    // 再以 ext-t5 为目标：RESULT-RECOVERY-01 之后，显式零等待点名一个
    // 已交付但**送达未经确认**的作业是恢复出口（设计 §3.3 第 1 档）——标记行
    //＋副本正文重发（标记行与首次交付可区分，模型据此不把重发当成新产出）；
    // 确认后的重发阻断由 RC-F 覆盖（本装置内无 turn-stopping 事件，副本保持
    // 未确认）。
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-t5' }] }, rig.exec()
    );
    assert.equal(outcome.status, 'killed', '前置：killed 目标已终态，零等待即完成');
    assert.ok(String(outcome.output ?? '').includes(t('en', 'delivery.recoveryMarker', { jobId: 'ext-t5' })),
      '恢复标记行在 output 首行（与首次交付可区分）');
    assert.ok(String(outcome.output ?? '').includes('BODY-ext-t5'),
      '未确认副本正文随恢复出口重发（标记行＋正文）');
    assert.ok(!outcome.outputs.some((row) => row.job_id === 'ext-t5' && row.text !== ''),
      '触发目标的 outputs 条目不重复渲染正文（既有去重口径保持）');
  } finally {
    await rig.dispose();
  }
});

// ── WAIT-ID-BOUND-01（设计 §2.4/8.2）────────────────────────────────────
// 合法超长 jobKind 与超长外来编号的渲染预算：分隔标题、目标行、状态行整行
// ≤200（MAX_ID_LINE_CHARS），超长编号保首尾＋`…(+省略量)` 标记中段；结构化
// job_id／targets[].id 原样不裁（完整编号的恢复入口）。修前红＝整行随编号
// 长度无界增长、全文内插（line ≤200 与「全文不在场」两断言必红其一）。
hostTest('WAIT-ID-BOUND：超长 jobKind 与超长外来编号——行 ≤200 保首尾＋省略量标记，结构化 id 原样不裁', async () => {
  // ① 超长 jobKind：真注册表按 kind 前缀铸造作业 id（async_run 同款
  // ctx.jobs.start({kind: config.jobKind, ...})）——kind ≥200 直接进 id。
  const longKind = `KINDHEAD-${'k'.repeat(190)}-TAILKIND`; // 196 字符＋随机后缀 ⇒ id >200
  const kindRig = await buildRig('idbound1', []);
  try {
    const jobId = kindRig.ctx.jobs.start({
      kind: longKind,
      label: 'long-kind-bound',
      owner: kindRig.parent.id,
      outputLimitBytes: 30000,
      output: [],
      run: () => ({ cancel() {}, done: Promise.resolve({ status: 'completed', exitCode: 0 }) })
    });
    // 注册表经自身泵（pumpPollMs）异步收 done——留一拍让它落到终态再等待。
    await new Promise((resolveBeat) => { setTimeout(resolveBeat, 50); });
    assert.ok(jobId.length > 200, `前置：长 kind 铸出超长编号（实得 ${String(jobId.length)} 字符）`);
    assert.ok(jobId.startsWith('KINDHEAD-') && jobId.includes('TAILKIND-'), '前置：id 保带首尾标记');
    const outcome = await kindRig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, kindRig.exec()
    );
    assert.equal(outcome.status, 'completed', '前置：目标已终态，零等待即完成');
    // 结构化恢复入口原样不裁：顶层 job_id／delivered[].job_id 逐字等于完整编号
    //（完成出口的编号恢复入口；targets 行是运行/切断类出口的附面）。
    assert.equal(outcome.job_id, jobId, 'job_id 原样（结构化恢复入口）');
    const row = (outcome.delivered ?? []).find((item) => item.job_id === jobId);
    assert.ok(row !== undefined && row.job_id === jobId, 'delivered[].job_id 原样不裁');
    // 渲染面（判据点名的载体＝分隔标题／目标行／状态行；note 说明行家族走
    // 可裁剪说明预算另册，不入本判据的整行断言）：分隔标题行 ≤200、保首尾＋
    // 省略量标记、全文编号不在该行。
    const rendered = kindRig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    const separator = rendered.split('\n').find((line) => line.startsWith('──'));
    assert.ok(separator !== undefined, '批次条目分隔标题在场（── <编号> ──）');
    assert.ok(separator.length <= 200,
      `分隔标题整行 ≤200（实得 ${String(separator.length)}；修前红＝随编号无界增长）`);
    assert.ok(!separator.includes(jobId), '完整编号不内插分隔标题行（只在结构化字段）');
    assert.match(separator, /KINDHEAD-/, '首段保留（可辨识）');
    assert.match(separator, /TAILKIND-/, '尾段保留（可辨识）');
    assert.match(separator, /…\(\+\d+\)/, '中段省略量标记在场（不静默截断）');
    const statusLine = String((outcome.outputs ?? []).find((item) => item.job_id === jobId)?.status_line ?? '');
    for (const line of statusLine.split('\n')) {
      assert.ok(line.length <= 200, `状态行整行 ≤200（实得 ${String(line.length)}）`);
    }
    assert.ok(!statusLine.includes(jobId), '完整编号不内插状态行');
    assert.match(statusLine, /…\(\+\d+\)/, '状态行中段省略量标记在场');
  } finally {
    await kindRig.dispose();
  }
  // ② 超长外来编号：受控外来行（宿主注册表可见、本包账本不在册）——运行中
  // 行走目标行渲染（renderTargetLines），终态行走批次条目（捎带发现）。
  const longForeign = `FOREIGNHEAD-${'f'.repeat(190)}-FOREIGNTAIL`;
  let rows = [
    { id: longForeign, status: 'running' },
    { id: 'ext-idbound-trig', status: 'running' }
  ];
  const foreignRig = await buildRig('idbound2', [], {
    jobsList: () => rows,
    jobsRead: async (jobId) => ({ chunks: [{ channel: 'stdout', text: `BODY-${String(jobId).slice(0, 12)}` }] })
  });
  try {
    // ②-a 运行中目标行：目标行渲染单独一面（wait.targetLine.job 模板）。
    const runningOutcome = await foreignRig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: longForeign }] }, foreignRig.exec()
    );
    assert.equal(runningOutcome.status, 'running', '前置：运行中目标，零等待主出口');
    assert.equal(runningOutcome.targets?.[0]?.id, longForeign, '运行中 targets[].id 原样不裁');
    const runningRendered = foreignRig.waiter.output.render(undefined, runningOutcome).map((part) => part.text).join('\n');
    const targetLine = runningRendered.split('\n').find((line) => line.includes('FOREIGNHEAD-'));
    assert.ok(targetLine !== undefined, '目标行在场（含裁短编号）');
    assert.ok(targetLine.length <= 200, `目标行整行 ≤200（实得 ${String(targetLine.length)}）`);
    assert.ok(!targetLine.includes(longForeign), '完整外来编号不内插目标行');
    assert.match(targetLine, /FOREIGNHEAD-/, '目标行首段保留');
    assert.match(targetLine, /FOREIGNTAIL/, '目标行尾段保留');
    assert.match(targetLine, /…\(\+\d+\)/, '目标行中段省略量标记在场');
    // ②-b 终态批次条目：触发目标＋捎带发现各一条超长/常规条目，分隔标题与
    // 状态行同预算。
    rows = [
      { id: longForeign, status: 'completed', exitCode: 0 },
      { id: 'ext-idbound-trig', status: 'completed', exitCode: 0 }
    ];
    const doneOutcome = await foreignRig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-idbound-trig' }] }, foreignRig.exec()
    );
    assert.equal(doneOutcome.status, 'completed', '前置：触发目标终态即完成');
    const ride = (doneOutcome.delivered ?? []).find((item) => item.job_id === longForeign);
    assert.ok(ride !== undefined && ride.job_id === longForeign, '捎带条目 job_id 原样不裁');
    const doneRendered = foreignRig.waiter.output.render(undefined, doneOutcome).map((part) => part.text).join('\n');
    const rideSep = doneRendered.split('\n').find((line) => line.startsWith('──') && line.includes('FOREIGNHEAD-'));
    assert.ok(rideSep !== undefined, '超长外来条目分隔标题在场');
    assert.ok(rideSep.length <= 200, `外来分隔标题整行 ≤200（实得 ${String(rideSep.length)}）`);
    assert.ok(!rideSep.includes(longForeign), '完整外来编号不内插分隔标题行');
    assert.match(rideSep, /…\(\+\d+\)/, '外来分隔标题中段省略量标记在场');
    const rideOut = (doneOutcome.outputs ?? []).find((item) => item.job_id === longForeign);
    for (const line of String(rideOut?.status_line ?? '').split('\n')) {
      assert.ok(line.length <= 200, `外来状态行整行 ≤200（实得 ${String(line.length)}）`);
    }
    assert.ok(!String(rideOut?.status_line ?? '').includes(longForeign), '完整外来编号不内插状态行');
  } finally {
    await foreignRig.dispose();
  }
});

hostTest('RA-FOREIGN-DISCOVERY：账本外终态作业读取失败 → 状态行＋readFailed 注记随批交回（可重试，不冒充空结果）', async () => {
  // 发现路径的失败形态：入账成功、jobs.read 抛错——readSettled 按读取失败
  // 定论（不写成空结果），条目以状态行＋结构化结局＋readFailed 注记（重试
  // 出路）随批交付；等待出口本身不因发现失败而抛错。
  const rig = await buildRig('fd1', [], {
    jobsList: () => [
      { id: 'ext-fd', status: 'failed', exitCode: 2, signal: null, detail: 'FD-DIAG-唯一诊断' }
    ],
    jobsRead: async () => { throw new Error('registry read exploded'); }
  });
  try {
    const outcome = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.equal(outcome.status, 'budget', '零等待无目标主出口照常（发现失败不放大成调用错误）');
    const row = outcome.delivered.find((item) => item.job_id === 'ext-fd');
    assert.ok(row !== undefined, '外来终态作业入批（发现路径）');
    assert.equal(row.status, 'failed', '真实结局如实');
    assert.equal(row.exit_code, 2, '已知非零退出码随行');
    const out = outcome.outputs.find((item) => item.job_id === 'ext-fd');
    assert.ok(out !== undefined, 'outputs 条目在场');
    assert.ok(out.status_line.includes('FD-DIAG-唯一诊断'), '诊断首行进 status_line（必要结局不因读取失败丢失）');
    assert.ok(String(out.note).includes('ext-fd'), 'readFailed 注记点名作业（重试出路）');
    assert.equal(out.text, '', '读取失败不写成空结果——无正文即无 text 内容');
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-YIELD-FACTS：projectBatchEntry 投影——结局线索三载体逐字一致（单元锁）', async () => {
  // 共享投影（delivery.projectBatchEntry/terminalFacts）是让出出口与统一
  // 等待/完成消息的共同基准：必要结局（标记行＋诊断首行＋结构化字段）已知
  // 才有；note 读取失败优先于 lossy；零退出成功不添噪声键。
  // ① 失败结局：非零退出码＋信号＋多行诊断。
  const failed = projectBatchEntry({
    jobId: 'job-yf-1',
    terminal: { status: 'failed', exitCode: 5, signal: 'SIGTERM', detail: 'YF-DIAG-A\nYF-DIAG-B' },
    chars: 12,
    truncated: false,
    text: 'YF-BODY'
  }, 'zh');
  assert.equal(failed.job_id, 'job-yf-1');
  assert.equal(failed.exit_code, 5, '非零退出码已知才有');
  assert.equal(failed.signal, 'SIGTERM', '信号已知才有');
  assert.ok(failed.detail.includes('YF-DIAG-A'), 'detail 取诊断首行');
  assert.ok(failed.detail.includes(t('zh', 'delivery.detailOverflow', { count: 1 })),
    '多行诊断尾接省略计数');
  assert.ok(failed.status_line.includes('YF-DIAG-A'), 'status_line 追加诊断首行');
  assert.ok(failed.status_line.includes('SIGTERM'), 'status_line 追加标记行（与完成消息同词）');
  assert.equal(failed.note, undefined, '非 lossy 非读取失败无 note');
  assert.equal(failed.text, 'YF-BODY');
  // ② 零退出成功：无标记行、无结构化字段、单行 status_line。
  const ok = projectBatchEntry({
    jobId: 'job-yf-2',
    terminal: { status: 'completed', exitCode: 0 },
    chars: 3,
    truncated: false,
    text: 'OK!'
  }, 'zh');
  assert.ok(!('exit_code' in ok) && !('signal' in ok) && !('detail' in ok), '零退出不添键');
  assert.ok(!ok.status_line.includes('\n'), '零退出 status_line 单行');
  // ③ 读取失败优先于 lossy（读取失败条目无正文，注记即重试出路）。
  const readFailed = projectBatchEntry({
    jobId: 'job-yf-3',
    terminal: { status: 'failed', exitCode: 1 },
    chars: 0,
    truncated: false,
    text: '',
    lossy: true,
    readFailed: true
  }, 'zh');
  assert.ok(String(readFailed.note).includes('job-yf-3'), 'readFailed 注记点名作业');
  // ④ lossy 两态：有落盘副本给位置、无副本如实说明（落点用无盘符路径——
  // R29-f 判据 12：交付范围代码与测试正文不写盘符字面量）。
  const lossyKept = projectBatchEntry({
    jobId: 'job-yf-4', terminal: { status: 'completed' }, chars: 5, truncated: false,
    text: 'PART', lossy: true, spillPaths: ['spill/34/yf-part.txt']
  }, 'zh');
  assert.ok(String(lossyKept.note).includes('spill/34/yf-part.txt'), 'lossy 带落点');
  const lossyGone = projectBatchEntry({
    jobId: 'job-yf-5', terminal: { status: 'completed' }, chars: 5, truncated: false,
    text: 'PART', lossy: true
  }, 'zh');
  assert.ok(!String(lossyGone.note).includes('spill/34/'), 'lossy 无落点不伪造位置');
  // ⑤ terminalFacts 与投影内字段同源（三载体一致性锚）。
  assert.deepEqual(
    { ...terminalFacts({ status: 'failed', exitCode: 5, signal: 'SIGTERM', detail: 'YF-DIAG-A\nYF-DIAG-B' }, 'zh') },
    { exit_code: failed.exit_code, signal: failed.signal, detail: failed.detail }
  );
});

hostTest('T6 上界推导三层：单条目必要 ≤460、单批必要 ≤4600（10 条目）、可降级单条目渲染内 ≤2000', async () => {
  // （a）单条目必要行：状态行（≤200）＋标记行（<60）＋诊断首行（≤200）≤460。
  {
    const rig = sRig({ lang: 'en' });
    const longDiag = `D-${'x'.repeat(196)}`;
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-t6a', '', { status: 'completed', exitCode: 9, detail: longDiag });
    await ledger.releaseWait(token, rig.OWNER);
    const lines = textOf(rig.calls.inject[0]).split('\n');
    const necessary = lines[0].length + lines[1].length + lines[2].length;
    assert.ok(necessary <= 460, `单条目必要行合计 ${String(necessary)} ≤ 460`);
  }
  // （b）单批必要行：10 条目合并一条 followup，必要行合计 ≤4600（条目上限 10
  // × 单条目 460；断言不含可降级行——本例每条目只有必要行，超出部分仅换行
  // 与段间分隔）。
  {
    const rig = sRig({ lang: 'en' });
    rig.agent.status = 'idle';
    const token = ledger.claimWait(rig.OWNER);
    for (let i = 0; i < 10; i += 1) {
      await rig.readyJob(`job-t6b-${String(i).padStart(2, '0')}`, '', {
        status: 'completed', exitCode: 3, detail: `DIAG-${String(i)}`
      });
    }
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, '空闲路径合并为一条 followup');
    const text = textOf(rig.calls.followup[0]);
    assert.equal(text.split('[exit code: 3]').length - 1, 10, '10 条目逐条有标记行');
    // 必要行＝全部行（本例无正文、无 lossy／留存、诊断恰一行、无省略计数）；
    // 分隔符余量：条目内 2×10 换行＋条目间 '\n\n' 9 处。
    assert.ok(text.length <= 4600 + 2 * 10 + 9,
      `10 条目必要行＋分隔合计 ${String(text.length)} ≤ 4600+分隔余量`);
  }
  // （c）可降级说明（lossy／留存行）：单条目渲染内合计 ≤2000（MAX_NOTES_TOTAL
  // 的实际粒度是单条目渲染，非整条物理消息——设计 §4.4-3）。
  {
    const rig = sRig({ lang: 'en' });
    const spillPaths = Array.from({ length: 40 }, (_, i) => `/spill/${'p'.repeat(140)}-${String(i)}`);
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-t6c', 'BODY-T6C', { status: 'completed', exitCode: 1, detail: 'DIAG-T6C' },
      { lossy: true, job: { output: { spillPaths } } });
    await ledger.releaseWait(token, rig.OWNER);
    const text = textOf(rig.calls.inject[0]);
    assert.ok(text.includes('DIAG-T6C') && text.includes('[exit code: 1]'), '必要结局行不被留存行挤掉');
    assert.ok(text.length <= 460 + 2000 + 120,
      `单条目渲染合计（必要＋可降级＋分隔）${String(text.length)} ≤ 460+2000+分隔余量`);
  }
});

/**
 * T7 真实通道装置：真 Context＋真 LocalJobRegistry＋真实 `createRunTool`
 * （lib/jobs.js 产品代码），shell.execute 用真实 node 子进程（spawn）实现——
 * 进程句柄形状与宿主 shell 契约一致（状态/退出码/信号/done/增量读/kill），
 * 只有「命令文本→脚本」的路由是受控的（命令字符串照常进作业元数据）。
 */
async function t7Rig() {
  resetDeliveryLedger();
  const base = new Context();
  const injections = [];
  const parent = {
    id: 'at-t7-owner',
    ctx: base,
    session: { append() {} },
    inbox: { nextStep: [], nextTurn: [] },
    inject(message) { injections.push(message); }
  };
  base.provide('agents', { get: (id) => (id === parent.id ? parent : undefined) });
  await base.plugin(LocalJobRegistry, {
    maxConcurrentJobsPerOwner: 10, retainBytes: 1048576, settledRetainBytes: 1048576, pumpPollMs: 10
  });
  const ctx = await new Promise((resolve) => {
    base.inject(['jobs'], async (c) => resolve(c));
  });
  const detach = ctx.jobs.attachController('at-t7');
  /** 当前脚本（受控路由：execute 忽略命令文本、按本变量起真实 node 进程）。 */
  let script = '';
  const adapter = {
    jobs: ctx.jobs,
    agents: ctx.agents,
    on: (...args) => ctx.on(...args),
    get: (name) => (name === 'agents' ? ctx.agents : undefined),
    // 会话当前有效目录（jobs.js 在审批后、注册前 ensure）：受控返回固定目录，
    // 不触盘（本装置的进程启动不经 spec.workdir）。
    workingDirectory: { ensure: async () => '/at-t7-work' },
    logger: { info() {}, warn() {} },
    timer: {
      timeout: (fn, ms) => { const h = setTimeout(fn, ms); return () => clearTimeout(h); },
      interval: (fn, ms) => { const h = setInterval(fn, ms); return () => clearInterval(h); }
    },
    shell: {
      sandboxMode: undefined,
      resolve: (request) => ({ ...request }),
      execute: () => {
        const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let killRequested = false;
        child.stdout.on('data', (chunk) => { out += String(chunk); });
        let emitted = 0;
        const proc = {
          status: 'running',
          exitCode: null,
          signal: null,
          done: new Promise((resolve) => {
            child.on('close', (code, signal) => {
              // Windows 上 kill() 终止的子进程 close 事件给 code=1、signal=null
              //（信号是 POSIX 语义）。宿主 shell 层对主动 kill 报告信号名——本装置
              // 按同一契约仿真：killRequested 时报告 SIGTERM/killed/无退出码。
              const killedByRequest = killRequested && signal === null;
              proc.exitCode = killedByRequest ? null : code;
              proc.signal = killedByRequest ? 'SIGTERM' : signal;
              proc.status = proc.signal !== null ? 'killed' : 'completed';
              resolve(proc);
            });
            child.on('error', () => {
              proc.status = 'failed';
              resolve(proc);
            });
          }),
          observed: {
            stdout: { readFrom: (from) => ({ text: out.slice(Math.max(0, from)), nextOffset: out.length, lossy: false }) },
            stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }
          },
          readOutput: () => {
            const delta = emitted === 0 ? out : '';
            emitted += 1;
            return { delta, lossy: false };
          },
          kill: () => { killRequested = true; child.kill('SIGTERM'); }
        };
        return Promise.resolve(proc);
      }
    },
    shellEnv: { collect: () => '' }
  };
  const config = resolveConfig({
    toolName: 'async_run', minYieldMs: 1, defaultYieldMs: 20, maxYieldMs: 1000
  });
  const runTool = checkedTool(buildRunTool(adapter, config));
  return {
    ctx, detach, injections, parent, runTool,
    exec: () => ({ agent: parent, signal: new AbortController().signal }),
    setScript: (code) => { script = code; },
    dispose: async () => { await ctx.jobs.disposeAll(); detach(); }
  };
}

hostTest('T7 真实通道：后台 node 退出 3 与 kill 终止的完成消息带真实退出码/信号（双锚）', async () => {
  const rig = await t7Rig();
  try {
    // 退出 3：150 ms 后退出，超出 20 ms 首次预算 → 转后台；轮询真注册表至终态。
    rig.setScript('setTimeout(function(){process.exit(3)},150)');
    const handle = await rig.runTool.execute(
      { command: 'node exit-3', description: 'exit 3 after 150ms', yield_ms: 20 }, rig.exec()
    );
    assert.equal(handle.status, 'running', '前置：预算内未结算，转后台（真实进程仍在跑）');
    let row = null;
    for (let i = 0; i < 100 && row === null; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      const found = rig.ctx.jobs.list(rig.parent.id).find((candidate) => candidate?.id === handle.job_id);
      if (found !== undefined && ['completed', 'killed', 'failed'].includes(found.status)) row = found;
    }
    assert.ok(row !== null, '5 秒内轮询到终态（不等保活链 60 秒周期）');
    await ledger.readSettled(handle.job_id);
    assert.equal(rig.injections.length, 1, '无活等待→完成消息恰一条（忙路径 inject）');
    const text = textOf(rig.injections[0]);
    // 真实 dsh-jobs 的 JobView 不带 exitCode/signal 独立字段（终态缘由在
    // detail 文本：`exit code: 3`）——真实通道上退出码经诊断行可见；结构化
    // 字段与方括号标记行由携带结构化终态事实的行触发（T5 的受控行）。
    assert.ok(text.includes('exit code: 3'), '真实退出码 3 在完成消息（经诊断行，真实通道端到端）');

    // kill 终止：真注册表 kill 入口 → 子进程终止 → killed＋信号/缘由在消息。
    rig.setScript('setTimeout(function(){},8000)');
    const second = await rig.runTool.execute(
      { command: 'node long-run', description: 'long run for kill', yield_ms: 20 }, rig.exec()
    );
    assert.equal(second.status, 'running', '前置：长作业转后台');
    rig.ctx.jobs.kill(second.job_id, rig.parent.id, 'test-kill');
    let killedRow = null;
    for (let i = 0; i < 100 && killedRow === null; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      const found = rig.ctx.jobs.list(rig.parent.id).find((candidate) => candidate?.id === second.job_id);
      if (found !== undefined && ['completed', 'killed', 'failed'].includes(found.status)) killedRow = found;
    }
    assert.ok(killedRow !== null, 'kill 后 5 秒内到终态');
    await ledger.readSettled(second.job_id);
    const killText = textOf(rig.injections[1]);
    assert.ok(killText.includes('SIGTERM') || killText.includes('信号'), '真实终止信号在完成消息');
    assert.ok(killText.includes('killed') || killText.includes('已终止'), 'killed 状态可见');
    assert.ok(killText.includes('test-kill'), 'kill 缘由（killReason 并入 detail）可见');
  } finally {
    await rig.dispose();
  }
});

hostTest('T8 真实注册表：准入上限与领取窗口解耦——触顶拒收零进程；让出出口结构化携带就绪批，超限延后在消息载体上恰 3＋1（REL-NOTES-01）', async () => {
  const rig = await t7Rig();
  try {
    // (b) 领取窗口侧（真实载体的自然形态）：压住一个活等待令牌（claimWait，
    // 模拟主体正在等待调用中——#beat 的结算读取让位不投、closeBatchIfIdle 不
    // 关批）。波一 10 作业结算就绪后，波二首个 async_run 的让出出口经
    // collectBatch 把 10 条**结构化**附进返回（delivered/outputs——一条载体，
    // 非 10 条消息）；批 items 满后，波三出口对超限候选附延后说明（单条 note）；
    // 释放活等待时，15 个延后候选经完成消息路径收拢为 3 逐条＋1 聚合——修前
    // 15 条线性消息。运行上限 10 只约束并发，不约束领取窗口累计候选数。
    const hold = ledger.claimWait(rig.parent.id);
    const startWave = async (count, script) => {
      rig.setScript(script);
      const ids = [];
      const handles = [];
      for (let i = 0; i < count; i += 1) {
        const handle = await rig.runTool.execute(
          { command: 'node t8-wave', description: 't8 wave job', yield_ms: 20 }, rig.exec()
        );
        assert.equal(handle.status, 'running', '波内作业转后台（真实进程，窗口内未结算）');
        ids.push(handle.job_id);
        handles.push(handle);
      }
      return { ids, handles };
    };
    const awaitTerminal = async (ids) => {
      for (const id of ids) {
        let done = false;
        for (let i = 0; i < 100 && !done; i += 1) {
          await new Promise((resolve) => { setTimeout(resolve, 50); });
          const row = rig.ctx.jobs.list(rig.parent.id).find((candidate) => candidate?.id === id);
          if (row !== undefined && ['completed', 'killed', 'failed'].includes(row.status)) done = true;
        }
        assert.ok(done, `5 秒内到终态：${String(id)}`);
      }
    };
    // 注册表终态 ≠ 账本就绪：#beat 的 readSettled（置 terminal、读正文）在结算
    // 后异步到达——下一波起跑前先等账本就绪，消除携带条数的竞态。
    const awaitReady = async (ids) => {
      for (const id of ids) {
        let done = false;
        for (let i = 0; i < 100 && !done; i += 1) {
          await new Promise((resolve) => { setTimeout(resolve, 50); });
          const entry = ledger.jobs.get(id);
          if (entry !== undefined && entry.terminal !== null && entry.readFailed === false) done = true;
        }
        assert.ok(done, `5 秒内账本就绪（terminal 置位且读取成功）：${String(id)}`);
      }
    };
    // 波一：10 × 2500ms（脚本寿命＞波内 execute 跨度——含 spawn 延迟每次
    // execute 实占 60-100ms、重载下 spawn 单次可近 150ms，2500ms 保有约 2 倍
    // 余量；波内不得有结算，否则后续出口会携带本波条目）。
    // 结算就绪（#beat 读入账本，活等待压住不投）。
    const wave1 = await startWave(10, 'setTimeout(function(){process.stdout.write("T8")},2500)');
    await awaitTerminal(wave1.ids);
    await awaitReady(wave1.ids);
    assert.equal(rig.injections.length, 0, '波一就绪候选被活等待压住（零消息）');
    // 波二：10 × 2500ms——首个让出出口把波一 10 条结构化附进返回（一条载体）。
    const wave2 = await startWave(10, 'setTimeout(function(){process.stdout.write("T8")},2500)');
    assert.equal(wave2.handles[0].delivered?.length ?? 0, 10, '首个让出出口结构化携带 10 条（delivered）');
    assert.equal(wave2.handles[0].outputs?.length ?? 0, 10, 'outputs 同 10 条（正文随行）');
    assert.ok(wave2.handles[0].outputs.every((item) => item.text === 'T8'), '携带正文完整（T8）');
    assert.ok(wave2.handles.slice(1).every((handle) => (handle.delivered?.length ?? 0) === 0),
      '后续出口无就绪内容（波二自身未结算）');
    assert.equal(rig.injections.length, 0, '结构化携带不产生消息');
    await awaitTerminal(wave2.ids);
    await awaitReady(wave2.ids);
    // 波三：5 × 2500ms——批 items 已满（10），首个出口对波二超限候选附延后说明。
    const wave3 = await startWave(5, 'setTimeout(function(){process.stdout.write("T8")},2500)');
    const third = wave3.handles[0];
    assert.equal(third.deferred?.length ?? 0, 10, '首个让出出口附延后清单（10 条结构化 deferred）');
    assert.match(third.note ?? '', /deferred by the batch budget|因批次额度延后/,
      '让出出口的延后说明在场（单条 note，非逐条线性）');
    assert.equal(rig.injections.length, 0, '让出出口仍零消息（载体是工具返回）');
    await awaitTerminal(wave3.ids);
    await awaitReady(wave3.ids);
    // 释放活等待：15 个延后候选（波二 10＋波三 5）经完成消息路径——修前 15 条
    // 线性消息；修后 3 逐条＋1 聚合（deferFlush 先登记后单次冲刷，其余 12 个
    // 候选并入聚合计数、不各自追加消息——首个候选触发聚合 send，其后零追加）。
    await ledger.releaseWait(hold, rig.parent.id);
    assert.equal(rig.injections.length, 4,
      `15 个延后候选：恰 3 逐条＋1 聚合（实得 ${String(rig.injections.length)}，修前 15）`);
    for (const text of rig.injections.slice(0, 3).map(textOf)) {
      assert.match(text, /did not fit this batch|未排进当前交付批次/, '逐条说明形态');
    }
    const aggregate = textOf(rig.injections[3]);
    assert.match(aggregate, /12 more settled job|另有 12 个/, '聚合计数＝12（集合最终值）');
    assert.ok(!/targets=/.test(aggregate), '聚合示例不带 targets（一并领取）');
    // 同批重查去重：再次压住-释放循环，零新消息。
    const rehold = ledger.claimWait(rig.parent.id);
    await ledger.releaseWait(rehold, rig.parent.id);
    assert.equal(rig.injections.length, 4, '同批重复让位复查零新 send');
    // 延后候选不丢：关批后批装配交付下一批 10 条完整正文。
    // §2.6 装置内关批：生产形态里两次领取之间隔着回合边界——先到回合收尾
    // （② agent/turn-stopping）或步边界（③ agent/pre-step）窗口才闭合（工具
    // 结果不是收件箱消息，证据①不因工具结算触发），延后候选按新批全额预算
    // 恢复。本装置时钟受控且无宿主事件；此处按 RC 系列装置先例直达置空批
    // 对象模拟该边界——直达 poke 绕过生产闭合路径、不校验「在册清空」必要
    // 条件（测试隔离取舍；closeBatchIfIdle 在 §2.6 下只凭证据关批，批已置空
    // 时它走「无窗可关」的清闩路径，无副作用）。
    const t8Subject = ledger.subjects.get(rig.parent.id);
    if (t8Subject !== undefined) {
      t8Subject.batch = null;
      t8Subject.windowEvidence = false;
    }
    ledger.closeBatchIfIdle(rig.parent.id);
    const { delivered } = ledger.collectBatch(rig.parent.id, {});
    assert.equal(delivered.length, 10, '零等待批装配：延后条目下一批 FIFO 恢复');
    assert.ok(delivered.every((item) => item.text === 'T8'), '延后正文完整（T8）');

    // (a) 准入侧：10 个长作业在跑 → 第 11 个 async_run 在注册表准入被拒（触顶）：
    // 进程未启动（清单无新增运行行），错误可读（limit 注记）。
    rig.setScript('setTimeout(function(){},8000)');
    const longIds = [];
    for (let i = 0; i < 10; i += 1) {
      const handle = await rig.runTool.execute(
        { command: 'node t8-long', description: 't8 long job', yield_ms: 20 }, rig.exec()
      );
      assert.equal(handle.status, 'running', '长作业转后台');
      longIds.push(handle.job_id);
    }
    await assert.rejects(
      () => rig.runTool.execute(
        { command: 'node t8-over', description: 't8 over cap', yield_ms: 20 }, rig.exec()
      ),
      (error) => {
        assert.match(String(error.message), /limit: 10/, '触顶错误带 limit 注记（可读可行动）');
        return true;
      },
      '第 11 个并发运行被准入拒绝'
    );
    const listed = rig.ctx.jobs.list(rig.parent.id);
    assert.equal(longIds.filter((id) => listed.some((row) => row?.id === id)).length, 10,
      '10 个长作业在册');
    assert.ok(!listed.some((row) => row?.status === 'running' && !longIds.includes(row.id)),
      '被拒作业零注册零进程（清单无第 11 个运行行）');
  } finally {
    await rig.dispose();
  }
});

// ── FD 系列（RA-FOREIGN-DISCOVERY）：构造不预注册＋账本内对账＋清单资格──────
// 本组四例（FD-A/B/C/G）按「修前红」纪律先于实现编写：对未改 lib 代码必须红。

hostTest('FD-A：无效作业 id 拒绝不落账——构造不预注册，账本零残留（修前红）', async () => {
  // 修前形态：JobTarget 构造先 noteJobStarted 再校验——查无抛错已留残条
  //（terminal 空）。本断言对旧代码必红（设计 §1.2.1）。
  const rig = await buildRig('fd-a', []);
  try {
    await assert.rejects(
      () => rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: 'fd-a-missing' }] }, rig.exec()
      ),
      (error) => String(error.message).includes('fd-a-missing'),
      '查无 id 以可读拒绝交回'
    );
    assert.equal(ledger.jobs.has('fd-a-missing'), false,
      '拒绝路径不留账本条目（修前：构造先注册＝条目在场＝红）');
  } finally {
    await rig.dispose();
  }
});

hostTest('FD-B：FD-A 拒绝后无目标等待——清单证无工作即 no-work 交回，不因残留条目挂起（修前红）', async () => {
  // FD-A 的缺陷连带：残条 terminal 空让 waitWorthyWork 的账本资格段判「有工作」
  // → 无目标等待挂起到预算到期。修后资格只来自清单非终态行与目录运行行。
  const rig = await buildRig('fd-b', []);
  try {
    await assert.rejects(
      () => rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: 'fd-b-missing' }] }, rig.exec()
      ),
      () => true
    );
    const started = Date.now();
    const outcome = await rig.waiter.execute({ wait_ms: 400 }, rig.exec());
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'no-work',
      '清单与目录均无工作：按 no-work 立即交回（修前：残条挂起＝budget＝红）');
    assert.ok(wall < 350,
      `即时交回（实耗 ${String(wall)} ms；挂起形态 ≈400 ms 必红）`);
    assert.ok(outcome.note.includes(t('en', 'wait.noWork')), 'note 用入口 noWork 键');
  } finally {
    await rig.dispose();
  }
});

hostTest('FD-C：外来 running→completed 静默翻转——无目标正等待经对账发现交付正文（修前红）', async () => {
  // 修前形态：发现跳过账本内条目（`if (ledger.jobs.has(row.id)) continue`），
  // 外来作业一经观察入账就再也走不到终态读取。修后对账双向：账本内 terminal 空
  // ＋清单行已终态 → 补读取并就绪广播（设计 §1.2.3）。
  let rows = [{ id: 'ext-fdc', status: 'running' }];
  const rig = await buildRig('fd-c', [], {
    pollIntervalMs: 100,
    jobsList: () => rows,
    jobsRead: async () => ({ chunks: [{ channel: 'stdout', text: 'FD-C-BODY-唯一正文' }] })
  });
  try {
    // 显式零等待观察外来运行作业：入口校验的存在证据入账（terminal 空）。
    const observe = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-fdc' }] }, rig.exec()
    );
    assert.equal(observe.status, 'running', '前置：外来作业运行中，零等待按运行交回');
    rows = [{ id: 'ext-fdc', status: 'completed', exitCode: 0 }];
    const started = Date.now();
    const outcome = await rig.waiter.execute({ wait_ms: 900 }, rig.exec());
    const wall = Date.now() - started;
    assert.ok(['message', 'no-work'].includes(outcome.status),
      '入口就绪或周期复查交回（不耗尽预算）');
    const row = (outcome.delivered ?? []).find((item) => item.job_id === 'ext-fdc');
    assert.ok(row !== undefined,
      '对账发现交付外来终态条目（修前：账本内条目被跳过＝无交付＝红）');
    const out = outcome.outputs.find((item) => item.job_id === 'ext-fdc');
    assert.equal(out?.text, 'FD-C-BODY-唯一正文', '正文完整');
    assert.ok(wall < 700, `预算内交回（实耗 ${String(wall)} ms；挂起形态 ≈900 ms 必红）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('FD-C2：外来翻转发生在挂起后——周期复查路径经对账发现交付正文（入口快照不可见）', async () => {
  // FD-C 锚定入口对账（翻转在第二次调用前、入口快照直接看到终态）；本变体把
  // 翻转移到等待挂起之后——入口快照只见 running，终态发现只能出自周期复查的
  // jobs.list 重取与对账（§1.2.3 复查路径——issues 完成条件「入口及周期检查」
  // 的后半）。修前形态（复查不重取清单／复查对账缺席）＝挂起到预算＝红。
  let rows = [{ id: 'ext-fdc2', status: 'running' }];
  const rig = await buildRig('fd-c2', [], {
    pollIntervalMs: 100,
    jobsList: () => rows,
    jobsRead: async () => ({ chunks: [{ channel: 'stdout', text: 'FD-C2-BODY-唯一正文' }] })
  });
  try {
    // 显式零等待观察外来运行作业：入口校验的存在证据入账（terminal 空）。
    const observe = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-fdc2' }] }, rig.exec()
    );
    assert.equal(observe.status, 'running', '前置：外来作业运行中');
    const started = Date.now();
    let settledEarly = false;
    const pending = rig.waiter.execute({ wait_ms: 4000 }, rig.exec())
      .then((r) => { settledEarly = true; return r; });
    await sleep(300); // 入口快照已取（仍 running）＋至少一个复查周期在旧状态下走过
    assert.equal(settledEarly, false,
      '前置：入口对账只见 running——不交付、不交回（本用例与 FD-C 的判别点）');
    rows = [{ id: 'ext-fdc2', status: 'completed', exitCode: 0 }];
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.ok(['message', 'no-work'].includes(outcome.status),
      '周期复查交回（不耗尽预算）');
    const row = (outcome.delivered ?? []).find((item) => item.job_id === 'ext-fdc2');
    assert.ok(row !== undefined,
      '复查对账发现并交付外来终态条目（复查不重取清单＝挂起＝红）');
    const out = outcome.outputs.find((item) => item.job_id === 'ext-fdc2');
    assert.equal(out?.text, 'FD-C2-BODY-唯一正文', '正文完整');
    assert.ok(wall < 2000, `复查周期内交回（实耗 ${String(wall)} ms；挂起形态 ≈4000 ms 必红）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('FD-G：清单查询失败＋在册本包运行作业——按未确认交回，不因账本挂起（修前红）', async () => {
  // 修前形态：jobs.list 抛错后账本资格段改判「有工作」→ 挂起到预算。修后
  // waitWorthyWork 不再用账本判资格（清单抛错＝条件未确认，如实交回）。
  // 注意 jobsList 覆盖走 buildRig 的对象展开会丢原型方法（workflow 需要
  // jobs.start）——本用例直接补丁真注册表的 list，编排与等待共用同一实例。
  const rig = await buildRig('fd-g', [], { pollIntervalMs: 100 });
  try {
    const realList = rig.ctx.jobs.list.bind(rig.ctx.jobs);
    let broken = false;
    rig.ctx.jobs.list = (owner) => {
      if (broken) throw new Error('fd-g list down');
      return realList(owner);
    };
    const wf = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    assert.equal(wf.status, 'running', '前置：本包编排作业运行中（在册）');
    broken = true;
    const started = Date.now();
    const outcome = await rig.waiter.execute({ wait_ms: 400 }, rig.exec());
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'unconfirmed',
      '清单失败＝条件未确认（修前：账本段改判有工作、挂起到 budget＝红）');
    assert.ok(wall < 350, `未确认及时交回（实耗 ${String(wall)} ms）`);
    assert.ok(outcome.note.includes(t('en', 'wait.unconfirmedWork')),
      'note 用入口 unconfirmedWork 键（如实报条件未确认）');
  } finally {
    await rig.dispose();
  }
});

// ── RC 系列（RESULT-RECOVERY-01）：送达确认与有限恢复──────────────────────

hostTest('RC-B2：改写取消时序——副本标记 returned 不被 turn-stopping 确认清除，恢复出口可用（修前红）', async () => {
  // M1 确认豁免（设计 §3.2）：出口时 exec.signal 中止的等待载体副本，回合随后
  // 正常收尾时 turn-stopping 照常发出——若按确认列字面处理会清掉唯一副本。副本
  // 记录装配调用的 exec.signal，监听内复检中止即按退回标记（R3 收窄）。修前无
  // 副本机制：本断言对旧代码必红。
  const rig = await buildRig('rc-b2', []);
  // 宿主装载行挂账本监听（生产形态由 index.js 的行装载承担；装置内显式挂——
  // 确认/退回判据都在监听里，见 attachClaimedListener）。
  ledger.attachClaimedListener(rig.ctx);
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    const jobId = wf.job_id;
    // 压住活等待：结算内容不走向完成消息，由本用例的零等待装配（等待载体）。
    const hold = ledger.claimWait(rig.parent.id);
    rig.finisher();
    await sleep(150);
    const controller = new AbortController();
    const outcome = await rig.waiter.execute({ wait_ms: 0 }, { agent: rig.parent, signal: controller.signal });
    await ledger.releaseWait(hold, rig.parent.id);
    const row = (outcome.delivered ?? []).find((item) => item.job_id === jobId);
    assert.ok(row !== undefined, '前置：零等待装配交付编排终值');
    const copies = ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? [];
    assert.equal(copies.length, 1, '装配登记恢复份额（修前：无 recoveries＝红）');
    assert.equal(copies[0].via, 'wait', '等待载体份额');
    // 改写取消时序：出口后工具信号中止 → turn-stopping 复检命中 → 按退回标记。
    controller.abort();
    rig.ctx.emit('agent/turn-stopping', { agent: { id: rig.parent.id } });
    const after = ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? [];
    assert.equal(after.length, 1, 'turn-stopping 不清除 returned 份额（M1 豁免）');
    assert.equal(after[0].returned, true, '复检中止信号 → 份额按退回标记');
    assert.equal(ledger.jobs.get(jobId)?.confirmedAt ?? null, null, '条目保持未确认');
    // 恢复出口：显式零等待点名 → 标记行＋副本正文（第 1 档）。触发目标正文由
    // 出口 `output` 字段携带（outputs 条目按既有去重口径置空 text）。
    const recovery = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    assert.equal(recovery.status, 'completed', '终态照常交回');
    assert.ok(String(recovery.output ?? '').includes('AT_FINAL_PAYLOAD'),
      '副本正文随恢复出口交付（output 字段）');
    assert.ok(String(recovery.output ?? '').includes(t('en', 'delivery.recoveryMarker', { jobId })),
      '恢复标记行在场（与首次交付可区分）');
  } finally {
    await rig.dispose();
  }
});

hostTest('REQ03-TERMINAL-CANDIDATE：ready 先胜 continue 后终态仍交回——目标作业 completed 直达，不按顶层 running 交回（SOL-REQ-03）', async () => {
  // 竞速候选与 armJobWaits 重排都必须接受「已结算未消费的终态」：就绪内容
  //（ready）在有作业目标的等待里只 continue 续等；此后目标作业终态结算时，
  // 其事件通道 promise 已 resolve——若 settled 条目被过滤出候选且 armJobWaits
  // 不为同目标重排，终态事实再无消费载体，预算耗尽只能按顶层 running 交回
  //（目标实为 completed、正文滞留账内）。装置＝RC-B2 同款 buildRig（真注册表
  // ＋受控引擎，finisher 按索引结算多 run）：A 先结算制造 ready 先序分支，
  // B（点名目标）随后终态结算。
  const rig = await buildRig('req03', []);
  try {
    const handleA = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    const handleB = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    assert.equal(handleA.status, 'running', '前置：作业 A 挂起（让出窗口）');
    assert.equal(handleB.status, 'running', '前置：目标作业 B 挂起（让出窗口）');
    const pending = rig.waiter.execute(
      { wait_ms: 3000, targets: [{ kind: 'job', id: handleB.job_id }] }, rig.exec()
    );
    await sleep(150); // 等待已挂起：ready 订阅与 B 的 jobs.wait 事件通道均已武装
    rig.finisher(0, { proof: 'REQ03-A-READY' }); // A 先结算：内容就绪事件胜出第一轮 → continue 续等
    await sleep(150); // ready 轮已消费，等待仍在挂起（B 尚未终态）
    const settleStart = performance.now();
    rig.finisher(1, { proof: 'REQ03-B-TARGET' }); // B 终态结算：事件通道 resolve 为终态
    const outcome = await pending;
    const settleWall = performance.now() - settleStart;
    assert.equal(outcome.status, 'completed',
      '目标作业终态交回（修前：终态候选被过滤→预算耗尽按顶层 running 交回＝红）');
    assert.equal(outcome.job_id, handleB.job_id, '交回的是点名目标 B（不是顶层状态行）');
    assert.ok(String(outcome.output ?? '').includes('REQ03-B-TARGET'), 'B 的终值随出口交付');
    assert.ok(settleWall < 2000,
      `终态在剩余预算内交回（结算后实耗 ${settleWall.toFixed(1)} ms；挂到 3000 ms 预算耗尽＝红）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('FD-D（对照）：清单在册的运行中外来作业——无目标等待真实挂起到预算（资格来自公开清单）', async () => {
  // 对照例：修复去掉的是「账本在册」资格段，「清单在册」资格保留——外来作业
  // 在 jobs.list 有运行行时无目标等待照常挂起（不是见了残条就 no-work）。
  const rig = await buildRig('fd-d', [], {
    pollIntervalMs: 100,
    jobsList: () => [{ id: 'ext-fdd', status: 'running' }]
  });
  try {
    const started = Date.now();
    const outcome = await rig.waiter.execute({ wait_ms: 500 }, rig.exec());
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'budget', '清单运行行提供挂起资格：预算到期交回');
    assert.ok(wall >= 450, `真实挂起（实耗 ${String(wall)} ms；即时交回＝红）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('FD-E：对账读取失败可重试——readFailed 注记随批，重试出口读到完整正文', async () => {
  let fail = true;
  const rig = await buildRig('fd-e', [], {
    jobsList: () => [{ id: 'ext-fde', status: 'completed', exitCode: 0 }],
    jobsRead: async () => {
      if (fail) throw new Error('fd-e read down');
      return { chunks: [{ channel: 'stdout', text: 'FD-E-BODY-唯一正文' }] };
    }
  });
  try {
    const first = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    const row = first.delivered.find((item) => item.job_id === 'ext-fde');
    assert.ok(row !== undefined, '前置：外来终态条目在对账后入批');
    const out = first.outputs.find((item) => item.job_id === 'ext-fde');
    assert.ok(String(out.note).includes('ext-fde'), 'readFailed 注记点名（重试出路）');
    assert.equal(out.text, '', '失败不写成空结果');
    fail = false;
    const retry = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-fde' }] }, rig.exec()
    );
    assert.equal(retry.status, 'completed', '终态照常');
    assert.ok(String(retry.output ?? '').includes('FD-E-BODY-唯一正文'),
      '重试读取的正文完整交付（游标语义不受对账失败影响）');
  } finally {
    await rig.dispose();
  }
});

hostTest('FD-F（对照）：对账交付后的条目不再重复入批（deliveredFact 阻断跨出口一致）', async () => {
  let rows = [{ id: 'ext-fdf', status: 'running' }];
  const rig = await buildRig('fd-f', [], {
    pollIntervalMs: 100,
    jobsList: () => rows,
    jobsRead: async () => ({ chunks: [{ channel: 'stdout', text: 'FD-F-BODY-唯一正文' }] })
  });
  try {
    await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-fdf' }] }, rig.exec()
    );
    rows = [{ id: 'ext-fdf', status: 'completed', exitCode: 0 }];
    const delivered = await rig.waiter.execute({ wait_ms: 300 }, rig.exec());
    const row = (delivered.delivered ?? []).find((item) => item.job_id === 'ext-fdf');
    assert.ok(row !== undefined, '前置：对账交付正文恰一次');
    const again = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.ok(!(again.delivered ?? []).some((item) => item.job_id === 'ext-fdf'),
      '已完全交付的条目不再入批（正常交付只出现一次）');
  } finally {
    await rig.dispose();
  }
});

hostTest('ZW-A：混合五目标零等待真时钟 ≤1200 ms；慢/挂起/失败 listChildren → unconfirmed 及时交回（DOC-ZERO-01）', async () => {
  // 快路径：3 作业＋2 子代理目标全部在场（清单/目录立即可答）——全程真时钟
  // ≤1200 ms（1000 ms 检查窗＋200 ms 容差，设计 §2.1；T-ZW-1 实测见文末）。
  const fast = await buildRig('zw-a', [{ id: 'zw-a-child1' }, { id: 'zw-a-child2' }], {
    jobsList: () => [
      { id: 'zw-job-1', status: 'running' },
      { id: 'zw-job-2', status: 'running' },
      { id: 'zw-job-3', status: 'running' }
    ],
    jobsRead: async () => ({ chunks: [] })
  });
  try {
    const started = Date.now();
    const outcome = await fast.waiter.execute({
      wait_ms: 0,
      targets: [
        { kind: 'job', id: 'zw-job-1' },
        { kind: 'job', id: 'zw-job-2' },
        { kind: 'job', id: 'zw-job-3' },
        { kind: 'agent', id: 'zw-a-child1' },
        { kind: 'agent', id: 'zw-a-child2' }
      ]
    }, fast.exec());
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'running', '全部目标运行中：零等待主出口');
    assert.ok(wall <= 1200,
      `快路径全程 ≤1200 ms（实耗 ${String(wall)} ms）`);
    assert.equal((outcome.targets ?? []).length, 5, '五目标已证状态齐备');
  } finally {
    await fast.dispose();
  }
  // 慢路径：共享 listChildren 挂起——窗口耗尽按 unconfirmed 交回（不无界阻塞）。
  const slow = await buildRig('zw-a2', [], { listChildren: () => new Promise(() => {}) });
  try {
    const started = Date.now();
    const outcome = await slow.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-a2-child' }] }, slow.exec()
    );
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'unconfirmed', '窗口耗尽：目标资格未证实（不猜状态）');
    assert.ok(wall <= 1200, `窗口内交回（实耗 ${String(wall)} ms）`);
    assert.ok((outcome.targets ?? []).some((row) => row.id === 'zw-a2-child' && row.status === 'unknown'),
      'targets 行如实标 unknown');
  } finally {
    await slow.dispose();
  }
  // 失败路径：listChildren reject——raceQuery 归一后与挂起同径（unconfirmed）。
  const failing = await buildRig('zw-a3', [], {
    listChildren: async () => { throw new Error('zw-a3 down'); }
  });
  try {
    const outcome = await failing.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-a3-child' }] }, failing.exec()
    );
    assert.equal(outcome.status, 'unconfirmed',
      '失败查询与挂起同径：unconfirmed（零等待不放大成调用错误）');
  } finally {
    await failing.dispose();
  }
});

hostTest('ZW-B：零等待查询恰一次——入口 jobs.list 与共享 listChildren 各 1 次（3 作业＋2 子代理）', async () => {
  let listCalls = 0;
  let childCalls = 0;
  const rig = await buildRig('zw-b', [{ id: 'zw-b-c1' }, { id: 'zw-b-c2' }], {
    jobsList: () => {
      listCalls += 1;
      return [
        { id: 'zw-b-j1', status: 'running' },
        { id: 'zw-b-j2', status: 'running' },
        { id: 'zw-b-j3', status: 'running' }
      ];
    },
    jobsRead: async () => ({ chunks: [] }),
    listChildren: async () => {
      childCalls += 1;
      return [{ id: 'zw-b-c1' }, { id: 'zw-b-c2' }];
    }
  });
  try {
    const outcome = await rig.waiter.execute({
      wait_ms: 0,
      targets: [
        { kind: 'job', id: 'zw-b-j1' },
        { kind: 'job', id: 'zw-b-j2' },
        { kind: 'job', id: 'zw-b-j3' },
        { kind: 'agent', id: 'zw-b-c1' },
        { kind: 'agent', id: 'zw-b-c2' }
      ]
    }, rig.exec());
    assert.equal(outcome.status, 'running', '前置：目标运行中，主出口交回');
    assert.equal(listCalls, 1, `jobs.list 恰一次（实得 ${String(listCalls)}）`);
    assert.equal(childCalls, 1, `listChildren 恰一次（实得 ${String(childCalls)}）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('ZW-C：检查窗口内取消先到——立即 cancelled 交回（不等窗口耗尽、不等在途查询）', async () => {
  const rig = await buildRig('zw-c', [], { listChildren: () => new Promise(() => {}) });
  try {
    const controller = new AbortController();
    const started = Date.now();
    const pending = rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-c-child' }] },
      { agent: rig.parent, signal: controller.signal }
    );
    setTimeout(() => controller.abort(new Error('zw-c aborted')), 150);
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'cancelled', '取消先到：立即交回');
    assert.ok(wall < 700, `不等窗口耗尽（实耗 ${String(wall)} ms）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('ZW-D：窗口耗尽后迟到完成的查询被丢弃——无状态回填、新一轮重新发起', async () => {
  let resolveChildren;
  const rig = await buildRig('zw-d', [], {
    listChildren: () => new Promise((resolve) => { resolveChildren = resolve; })
  });
  try {
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-d-child' }] }, rig.exec()
    );
    assert.equal(outcome.status, 'unconfirmed', '前置：窗口耗尽按未确认交回');
    resolveChildren([{ id: 'zw-d-child' }]); // 迟到结果：只读观察，落败丢弃
    await sleep(50);
    const after = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-d-child' }] }, rig.exec()
    );
    assert.equal(after.status, 'unconfirmed', '迟到结果不回填状态（新一轮查询重新发起）');
  } finally {
    await rig.dispose();
  }
});

hostTest('ZW-F2a：零等待检查窗内用户插话先到——按插话口径及时交回、真实结束原因在场（WAIT-F02）', async () => {
  // 修前红＝竞速对象没有 user 档视图：插话在窗内到达也不切断在途查询，
  // 等满 1000 ms 检查窗按 unconfirmed 交回（实耗墙钟≈1000 ms 且无插话口径）。
  const rig = await buildRig('zw-f2a', [], { listChildren: () => new Promise(() => {}) });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-f2a-child' }] }, rig.exec()
    );
    // 共享目录查询在途（永不结算）时经真实事件总线注入用户插话：150 ms 落点在
    // 1000 ms 检查窗内、且晚于入口订阅（watchWakeSignal 已武装）。
    const payload = inboxPayload({
      agent: rig.parent, sourceKind: 'user', form: 'message',
      summary: 'user interjects', text: 'ZW-F2A stop and report'
    });
    setTimeout(() => {
      rig.parent.inbox.nextStep.push(payload.message);
      rig.ctx.emit('agent/inbox/inserted', payload);
    }, 150);
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'interrupted', '窗内用户插话切断在途查询、按插话口径交回（不等窗口耗尽）');
    assert.ok(wall < 700, `及时交回（实耗 ${String(wall)} ms；修前红＝等满窗口）`);
    // 真实结束原因在场：note 写明用户消息到达（waitedMs 与 waited_ms 同源、
    // 真实时长），且插话去向（下一条输入）与恢复出路同段可见。
    assert.ok(typeof outcome.waited_ms === 'number' && outcome.waited_ms >= 0 && outcome.waited_ms < 700,
      'waited_ms 报真实等待时长（不冒报 0、不冒报窗口全额）');
    assert.match(outcome.note, /user message|用户消息/, '结束原因＝用户消息到达（真实口径）');
    assert.match(outcome.note, /next input|下一条输入/, '插话去向可见');
    // 被切断的查询不留假状态：目标行如实 unknown（W-UNPROVEN-EXIT 同判）。
    const row = (outcome.targets ?? []).find((target) => target.id === 'zw-f2a-child');
    assert.equal(row?.status, 'unknown', '在途查询被切断：目标行如实 unknown');
  } finally {
    await rig.dispose();
  }
});

hostTest('ZW-F2b（对照）：非用户消息先到不切断校验——窗口耗尽按 unconfirmed、唤醒信号未被消费（WAIT-F02）', async () => {
  // 与 ZW-F2a 同装置，唯一变量＝消息档位：sender 命中目标的 notice 通过目标
  // 过滤、唤醒信号确实 resolve——但零等待竞速只认 user 档（userWakeView 对非
  // user 档永不 settle），校验不被切断；信号不被本出口消费（通知留在收件箱，
  // 后续等待仍可见——「不消费」的行为证据）。
  const rig = await buildRig('zw-f2b', [], { listChildren: () => new Promise(() => {}) });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-f2b-child' }] }, rig.exec()
    );
    const payload = inboxPayload({
      agent: rig.parent, sourceKind: 'subagent-settled', form: 'notice',
      summary: 'zw-f2b child settled notice', senderSessionId: 'zw-f2b-child'
    });
    setTimeout(() => {
      rig.parent.inbox.nextStep.push(payload.message);
      rig.ctx.emit('agent/inbox/inserted', payload);
    }, 150);
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'unconfirmed', 'notice 不切断校验：窗口耗尽按未确认交回（§3.2.2 目标消息不切断校验）');
    assert.ok(wall >= 900 && wall <= 1200,
      `按窗口节奏交回、不为通知提前（实耗 ${String(wall)} ms）`);
    // 唤醒信号未被消费：通知原样留在收件箱（未被领取、未被吞）。
    assert.ok(rig.parent.inbox.nextStep.some((message) => message?.id === payload.message.id),
      '通知仍在 next-step 收件箱（本出口零消费）');
    // 行为证据：紧接着的无目标零等待经入口扫描按 message 出口交回同一条通知
    //（R58-j 同判定）——第一出口若误消费了唤醒信号/消息，这里就无消息可交。
    const after = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.equal(after.status, 'message', '后续无目标等待交回该通知（唤醒信号未被消费的行为证据）');
    assert.match(after.note, /zw-f2b child settled notice/, '交回的就是同一条通知（summary 透传）');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-A：完成消息接受点登记副本（via=message）；领取不确认、显式点名经份额重发', async () => {
  const rig = await buildRig('rc-a', []);
  ledger.attachClaimedListener(rig.ctx);
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    const jobId = wf.job_id;
    rig.finisher();
    await sleep(150); // #beat → deliverIfNoWait → inject（主体忙）→ 接受点
    assert.ok(rig.injections.length > 0, '前置：完成消息经 inject 接受');
    const copies = ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? [];
    assert.equal(copies.length, 1, '接受点登记份额（inject 正常返回＝已持久入箱）');
    assert.equal(copies[0].via, 'message', '完成消息载体');
    assert.ok(copies[0].messageId === rig.injections[0].id,
      '份额按载体消息构造期 id 登记（messageId）');
    // 无关消息的领取零份额变动（ACCEPT-RECOVERY-MESSAGE-01）：id 不匹配→保持。
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: rig.parent.id }, message: { id: 'unrelated-msg-id' }, turn: 1 });
    assert.equal(ledger.jobs.get(jobId).confirmedAt ?? null, null,
      '无关消息领取：份额保持未确认');
    // 同 id 领取：不确认份额（§2.6 送达证据独立——领取只是窗口观察），
    // 副本保持在册；后续显式点名经第 1 档份额重发（带可能重复标记行）。
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: rig.parent.id }, message: { id: rig.injections[0].id }, turn: 1 });
    const entry = ledger.jobs.get(jobId);
    assert.equal(entry.confirmedAt ?? null, null, '同 id 领取：仍不确认');
    assert.equal((ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? []).length, 1,
      '副本保持在册（未确认，可恢复）');
    const again = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    assert.equal(again.status, 'completed', '终态照常');
    assert.ok(String(again.output ?? '').length > 0, '第 1 档：未确认份额重发正文');
    assert.ok(String(again.output ?? '').includes(t('en', 'delivery.recoveryMarker', { jobId })),
      '重发携带可能重复标记行（与首次交付可区分）');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-C：领取前丢弃（agent/inbox/discarded）→ 副本退回未确认（returned），恢复出口可用', async () => {
  const rig = await buildRig('rc-c', []);
  ledger.attachClaimedListener(rig.ctx);
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    const jobId = wf.job_id;
    rig.finisher();
    await sleep(150);
    const copies = ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? [];
    assert.equal(copies.length, 1, '前置：完成消息接受点登记份额');
    // 无关消息的丢弃零份额变动（ACCEPT-RECOVERY-MESSAGE-01）：id 不匹配→原样。
    rig.ctx.emit('agent/inbox/discarded',
      { agent: { id: rig.parent.id }, message: { id: 'unrelated-msg-id' } });
    assert.equal((ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? [])[0]?.returned, false,
      '无关消息丢弃：份额不退回');
    rig.ctx.emit('agent/inbox/discarded',
      { agent: { id: rig.parent.id }, message: { id: rig.injections[0].id } });
    const after = ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? [];
    assert.equal(after.length, 1, '丢弃退回：份额保持（可恢复）');
    assert.equal(after[0].returned, true, 'returned 标记置位');
    assert.equal(ledger.jobs.get(jobId)?.confirmedAt ?? null, null, '未确认');
    const recovery = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    assert.ok(String(recovery.output ?? '').includes('AT_FINAL_PAYLOAD'),
      '退回副本经恢复出口重发');
    assert.ok(String(recovery.output ?? '').includes(t('en', 'delivery.recoveryMarker', { jobId })),
      '恢复标记行在场');
  } finally {
    await rig.dispose();
  }
});


// RM-MATRIX（验收 ACCEPT-RECOVERY-MESSAGE-01）：份额退回按**载体消息身份**匹配
// ——同 id 丢弃置 returned、领取不确认份额（§2.6 送达证据独立：领取只是窗口
// 观察）、无关消息零变动、事件无消息身份零变动、退回在先领取在后（M1：
// returned 不被复活）、热更边界前的旧份额（无 messageId）保守滞留。
hostTest('RM-MATRIX：份额退回按载体消息身份匹配、领取不确认——无关消息、无身份事件、旧份额零变动', async () => {
  const rig = await buildRig('rm-mx', []);
  ledger.attachClaimedListener(rig.ctx);
  try {
    const j = [];
    for (let i = 0; i < 2; i += 1) {
      const wf = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
      j.push(wf.job_id);
    }
    rig.finisher(0);
    rig.finisher(1);
    await sleep(150); // 两条完成消息经 inject 各自接受（busy 路径逐 send 一条）
    assert.equal(rig.injections.length, 2, '前置：两条完成消息各自注入（逐条 id）');
    const owner = rig.parent.id;
    const copiesOf = (jobId) => ledger.subjects.get(owner)?.recoveries?.get(jobId) ?? [];
    assert.equal(copiesOf(j[0]).length, 1, '前置：份额 #1 在册');
    assert.equal(copiesOf(j[1]).length, 1, '前置：份额 #2 在册');
    assert.ok(copiesOf(j[0])[0].messageId === rig.injections[0].id
      && copiesOf(j[1])[0].messageId === rig.injections[1].id,
      '两份额各按其载体消息构造期 id 登记（不同 id）');
    // ① 无关消息领取：零变动。
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: owner }, message: { id: 'rm-unrelated' }, turn: 1 });
    assert.equal(ledger.jobs.get(j[0]).confirmedAt ?? null, null, '① 无关消息：#1 未确认');
    assert.equal(ledger.jobs.get(j[1]).confirmedAt ?? null, null, '① 无关消息：#2 未确认');
    // ② 无消息身份的领取事件（旧宿主/降级形态）：保守零变动（保恢复能力）。
    rig.ctx.emit('agent/inbox/claimed', { agent: { id: owner } });
    assert.equal(ledger.jobs.get(j[0]).confirmedAt ?? null, null, '② 无身份事件：#1 仍未确认');
    // ③ 同 id 领取：不确认份额（§2.6 送达证据独立）——份额保持在册，可经恢复出口重发。
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: owner }, message: { id: rig.injections[0].id }, turn: 1 });
    assert.equal(ledger.jobs.get(j[0]).confirmedAt ?? null, null, '③ 同 id 领取：#1 仍不确认（领取不确认份额）');
    assert.equal(copiesOf(j[0]).length, 1, '③ 副本保持在册（未确认，可恢复）');
    assert.equal(ledger.jobs.get(j[1]).confirmedAt ?? null, null, '③ 他份额不受牵连');
    // ④ 退回在先（同 id 丢弃）→ returned 置位；随后领取同一 id 不复活（M1）。
    rig.ctx.emit('agent/inbox/discarded',
      { agent: { id: owner }, message: { id: rig.injections[1].id } });
    assert.equal(copiesOf(j[1])[0]?.returned, true, '④ 退回置位');
    assert.equal(ledger.jobs.get(j[1]).confirmedAt ?? null, null, '④ 未确认');
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: owner }, message: { id: rig.injections[1].id }, turn: 2 });
    assert.equal(copiesOf(j[1])[0]?.returned, true, '④ returned 不因后续领取复活（M1）');
    assert.equal(ledger.jobs.get(j[1]).confirmedAt ?? null, null, '④ 仍未确认');
    // ⑤ 热更边界前的旧份额（无 messageId）：任何事件都不匹配，保守滞留在册。
    const legacyJob = `rm-legacy-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 4096 }, legacyJob, owner);
    ledger.jobs.get(legacyJob).terminal = { status: 'completed' };
    ledger.subjects.get(owner).recoveries.set(legacyJob, [{
      ord: 1, text: 'LEGACY-BODY', partial: false, terminal: { status: 'completed' },
      registeredAt: ledger.now(), returned: false, via: 'message' // 无 messageId（旧版本登记形态）
    }]);
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: owner }, message: { id: rig.injections[0].id }, turn: 3 });
    rig.ctx.emit('agent/inbox/discarded',
      { agent: { id: owner }, message: { id: rig.injections[0].id } });
    assert.equal((ledger.subjects.get(owner)?.recoveries?.get(legacyJob) ?? []).length, 1,
      '⑤ 旧份额保守滞留（不被任何领取/丢弃事件匹配）');
    assert.equal(ledger.subjects.get(owner)?.recoveries?.get(legacyJob)[0].returned, false,
      '⑤ 旧份额不误退回');
    ledger.detachJob(legacyJob);
  } finally {
    await rig.dispose();
  }
});

// RM-IDLE（验收 ACCEPT-RECOVERY-MESSAGE-01）：空闲路径多作业合并成**一条**完成消息
// （followup，S5 同款确定性装置）——一份载体、多份额同 messageId；领取该 id
// 不确认任何份额（§2.6 送达证据独立），全部保持在册待恢复。
hostTest('RM-IDLE：合并载体一消息多份额同 id——领取不确认、份额保持在册', async () => {
  const rig = sRig({ status: 'idle' });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rm-ia', 'BODY-RM-A');
  await rig.readyJob('job-rm-ib', 'BODY-RM-B');
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.followup.length, 1, '前置：两项合并为一条完成消息（followup）');
  for (const id of ['job-rm-ia', 'job-rm-ib']) {
    const copies = ledger.subjects.get(rig.OWNER)?.recoveries?.get(id) ?? [];
    assert.equal(copies.length, 1, `份额 ${id} 在册`);
    assert.equal(copies[0].messageId, rig.calls.followup[0].id, `合并载体：${id} 同 messageId`);
  }
  rig.listeners.get('agent/inbox/claimed')(
    { agent: { id: rig.OWNER }, message: { id: rig.calls.followup[0].id } });
  for (const id of ['job-rm-ia', 'job-rm-ib']) {
    assert.equal(ledger.jobs.get(id).confirmedAt ?? null, null, `同 id 领取：${id} 不确认（送达证据独立）`);
    assert.equal((ledger.subjects.get(rig.OWNER)?.recoveries?.get(id) ?? []).length, 1,
      `副本保持在册：${id}`);
  }
});

// RM-ABORT（验收 ACCEPT-ABORT-VALIDATION-01）：取消早退不豁免参数语义校验——
// wait_ms=-1 且入口信号已中止时按非法预算**拒绝**，不返回 cancelled（校验次序：
// 统一预算/目标规范化 → 取消早退）。
hostTest('RM-ABORT：入口已中止＋wait_ms=-1 → 非法预算错误（非 cancelled）', async () => {
  const rig = await buildRig('rm-ab');
  try {
    const abortedExec = () => ({
      agent: rig.parent,
      signal: AbortSignal.abort()
    });
    await assert.rejects(
      rig.waiter.execute({ wait_ms: -1, targets: [{ kind: 'job', id: 'rm-ab-x' }] }, abortedExec()),
      (error) => /wait_ms must be a finite number >= 0/.test(String(error?.message ?? error)),
      '非法预算按校验错误拒绝（校验先于取消早退）'
    );
    // 对照：合法预算＋已中止 → 仍是取消口径零返回（行为不变）。
    const cancelled = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'rm-ab-x' }] }, abortedExec()
    );
    assert.equal(cancelled.status, 'cancelled', '对照：合法请求已中止仍按 cancelled');
  } finally {
    await rig.dispose();
  }
});

// RA-SPILL-PAGE（验收 ACCEPT-SPILL-LOCATOR-01 返修）：留存行分页续取——
// spillListCount 至少一条、单条超预算整条列入（2102 受控形态一次取回）、页序
// 取尽幂等（游标在尾 → 0）；stageRecovery 第 2 档领取组按「至少一条」推进游标、
// 取尽后不再附组。
hostTest('RA-SPILL-PAGE：留存行分页——至少一条、2102 单路径整取、取尽幂等', async () => {
  const { spillListCount } = await import('../lib/delivery.js');
  // ① 单条超预算（2102 受控形态）：整条列入本批（不永不可达）。
  const huge = `H/${'h'.repeat(2090)}/tail.bin`;
  assert.ok(huge.length > 2000, '前置：单条超 MAX_SPILL_TOTAL');
  assert.equal(spillListCount([huge], 0, 'en'), 1, '① 单条超预算整条列入');
  assert.equal(spillListCount([huge], 1, 'en'), 0, '① 取尽后 0（幂等）');
  // ② 12 × ~220：每页至少一条、逐页推进、合计恰 12、游标在尾后 0。
  const paths = Array.from({ length: 12 }, (_, i) => `S${i}-${'p'.repeat(210)}`);
  let cursor = 0;
  const pages = [];
  while (cursor < paths.length) {
    const n = spillListCount(paths, cursor, 'en');
    assert.ok(n >= 1, `② 第 ${String(pages.length + 1)} 页至少一条`);
    pages.push(n);
    cursor += n;
  }
  assert.equal(cursor, 12, '② 分页合计恰取尽');
  assert.equal(pages.length > 1, true, '② 超预算确需多页（对照：单页装不下）');
  assert.equal(spillListCount(paths, 12, 'en'), 0, '② 游标在尾 → 0（幂等不重发）');
  // ③ stageRecovery 第 2 档领取组：真实账本驱动——确认后点名反复领取直到取尽，
  //    组消失后档位回 plain {tier:2}（不再附组）。
  const rig = await buildRig('rsl-pg');
  try {
    const owner = rig.parent.id;
    const jobId = `rsl-pg-job-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 4096 }, jobId, owner);
    ledger.claimWait(owner); // 建主体分册（subjects 随首个 #subject 调用创建）
    const entry = ledger.jobs.get(jobId);
    entry.terminal = { status: 'completed' };
    entry.spillPaths = paths;
    entry.confirmedAt = ledger.now();
    const seen = [];
    for (;;) {
      const tier = ledger.stageRecovery(jobId, owner);
      assert.equal(tier?.tier, 2, '③ 已确认作业恒第 2 档');
      if (tier.spillGroup === undefined) break;
      assert.ok(tier.spillGroup.count >= 1, '③ 领取组至少一条');
      seen.push(...tier.spillGroup.paths);
    }
    assert.deepEqual(seen, paths, '③ 领取组逐页取尽、次序不乱');
    assert.deepEqual(ledger.stageRecovery(jobId, owner), { tier: 2 }, '③ 取尽后不再附组（幂等）');
    ledger.detachJob(jobId);
  } finally {
    await rig.dispose();
  }
});

// RA-SPILL-RESET（验收 ACCEPT-SPILL-LOCATOR-01 返修）：宿主报告的留存清单
// **重排**时已列游标归零重列（重复列出无害、按游标跳过有错位风险）；同序追加
// 新路径不重排、按去重并入。真读路径驱动（jobs.read 的 spillPaths 次序受控）。
hostTest('RA-SPILL-RESET：留存清单重排 → 已列游标归零；同序追加不重排、去重并入', async () => {
  const mk = (tag) => `${tag}/${'r'.repeat(80)}/spill.bin`;
  const A = mk('A');
  const B = mk('B');
  const C = mk('C');
  const D = mk('D');
  const rig = sRig(); // 受控读取装置（sRig 的 jobs.read 直接回放 reads 表）
  try {
    // ① 首次装配：终态正文＋留存 [A,B,C] → 批次列出三条、游标推进到尾。
    rig.reads.set('job-rst', {
      chunks: [{ channel: 'stdout', text: 'RST-BODY' }],
      job: { output: { spillPaths: [A, B, C] } }
    });
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-rst', rig.OWNER);
    await ledger.readSettled('job-rst');
    const token = ledger.claimWait(rig.OWNER);
    await ledger.releaseWait(token, rig.OWNER);
    const entry = ledger.jobs.get('job-rst');
    assert.equal(entry.spillListed, 3, '前置：首批三条全列（游标推进到尾）');
    assert.equal(entry.spillPaths.length, 3, '在册清单三条');
    // 已确认前置（RA-SPILL-PAGE ③ 同款直接置位）：领取事件不确认份额（§2.6
    // 送达证据独立），份额在册会占第 1 档——本测断言面是留存清单游标重置，
    // 与份额档位无关，置位同时清份额保持原断言面（第 2 档领取组）。
    assert.equal(rig.calls.inject.length, 1, '前置：完成消息经 inject 接受');
    entry.confirmedAt = ledger.now();
    ledger.subjects.get(rig.OWNER)?.recoveries?.delete('job-rst');
    // ② 重排（同集不同序）：真读路径（readIncremental 的读取回执）→ 归零重列。
    rig.reads.set('job-rst', {
      chunks: [],
      job: { output: { spillPaths: [C, B, A] } }
    });
    await ledger.readIncremental('job-rst', rig.OWNER);
    assert.equal(entry.spillListed, 0, '② 重排检测：已列游标归零（重列不跳过）');
    assert.equal(entry.spillPaths.length, 3, '② 同集去重：不重复入账');
    // ③ 同序追加（无重排）：游标不动、新路径去重并入。
    rig.reads.set('job-rst', {
      chunks: [],
      job: { output: { spillPaths: [A, B, C, D] } }
    });
    await ledger.readIncremental('job-rst', rig.OWNER);
    assert.equal(entry.spillListed, 0, '③ 同序不重排（游标不动）');
    assert.deepEqual(entry.spillPaths, [A, B, C, D], '③ 新路径追加并入、旧路径不重复');
    // ④ 归零后的重列出口：点名第 2 档领取组自游标 0 起全量交回。
    const tier = ledger.stageRecovery('job-rst', rig.OWNER);
    assert.equal(tier?.tier, 2, '④ 点名按第 2 档');
    assert.deepEqual(tier?.spillGroup?.paths, [A, B, C, D], '④ 领取组自游标 0 全量交回');
    assert.equal(entry.spillListed, 4, '④ 领取组推进游标（预算内四条一批）');
  } finally {
    ledger.detachJob('job-rst');
  }
});

// RA-SPILL-ZW（盲审 #1 返修补）：零等待主出口的留存领取组——运行中作业＋已确认
//（confirmedAt）＋缓冲空＋留存余量＋显式零等待点名 → stageRecovery 第 2 档随取
// 随推进游标，主出口必须把领取组渲染进 note（否则该页被静默烧掉）；重复零等待
// 分页取尽，取尽后不再附组。
hostTest('RA-SPILL-ZW：零等待主出口渲染留存领取组——分页取尽、取尽不附组', async () => {
  const paths = Array.from({ length: 12 }, (_, i) => `Z${i}-${'z'.repeat(210)}`);
  const rig = await buildRig('rsl-zw');
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, meta: { ...WF_ARGS.meta, name: 'rsl-zw-wf' } }, rig.exec());
    const jobId = wf.job_id;
    assert.equal(wf.status, 'running', '前置：编排作业运行中');
    const entry = ledger.jobs.get(jobId);
    entry.confirmedAt = ledger.now(); // 已确认（第 2 档资格）
    entry.spillPaths = paths;
    entry.spillListed = 0;
    assert.equal(entry.buffer, '', '前置：缓冲空（无未交付增量）');
    const countLines = (note) => note.split('Retained at the host-reported path:').length - 1;
    // 第 1 页：组行 8 条＋计数行（余 4）。
    const page1 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, { agent: rig.parent }
    );
    assert.equal(page1.status, 'running', '运行中目标：零等待出口状态 running');
    assert.equal(countLines(page1.note), 8, '第 1 页组行 8 条');
    assert.match(page1.note, /Retained-path listing is paged: 8 of 12 listed this batch/, '第 1 页计数行');
    assert.match(page1.note, /to list the remaining 4/, '计数行附余量与领取例句');
    assert.equal(entry.spillListed, 8, '游标推进到 8');
    // 第 2 页：余 4 条、无计数行。
    const page2 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, { agent: rig.parent }
    );
    assert.equal(countLines(page2.note), 4, '第 2 页组行 4 条');
    assert.doesNotMatch(page2.note, /Retained-path listing is paged/, '取尽页无计数行');
    assert.equal(entry.spillListed, 12, '游标取尽');
    // 第 3 页：不再附组（幂等不重发）。
    const page3 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, { agent: rig.parent }
    );
    assert.equal(countLines(page3.note), 0, '取尽后不附组');
    assert.deepEqual(ledger.stageRecovery(jobId, rig.parent.id), { tier: 2 }, '档位回 plain');
  } finally {
    await rig.dispose();
  }
});

// RA-SPILL-RB（盲测 P7(b) 返修补）：undoClaim 的留存游标回退凭据两种形态——
// 等待出口直传 collectBatch 原始装配（spillFrom）与完成消息路径预映射
//（spillBefore）同值同义，缺一即失败载体已列的说明行永不重列。
hostTest('RA-SPILL-RB：undoClaim 游标回退——spillFrom／spillBefore 两凭据同效', async () => {
  const mk = (tag) => `${tag}/${'b'.repeat(80)}/spill.bin`;
  const paths = [mk('B0'), mk('B1'), mk('B2'), mk('B3'), mk('B4'), mk('B5')];
  const rig = sRig();
  try {
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-rb', rig.OWNER);
    ledger.claimWait(rig.OWNER); // 建主体分册（entryFor 随 #subject 创建）
    const entry = ledger.jobs.get('job-rb');
    entry.terminal = { status: 'completed' };
    entry.spillPaths = paths;
    // ① 等待出口形态：原始装配条目携带 spillFrom＝装配时游标（0），回滚回 0。
    entry.spillListed = 4;
    ledger.undoClaim(rig.OWNER, [{ jobId: 'job-rb', text: '', spillFrom: 0, spillCount: 4 }]);
    assert.equal(entry.spillListed, 0, '① spillFrom 凭据回退到装配前');
    // ② 完成消息路径形态：#releaseClaims 预映射 spillBefore，同效。
    entry.spillListed = 5;
    ledger.undoClaim(rig.OWNER, [{ jobId: 'job-rb', text: '', spillBefore: 1 }]);
    assert.equal(entry.spillListed, 1, '② spillBefore 凭据同效');
    // ③ 两键同在以显式 spillBefore 为准（消息路径语义）。
    entry.spillListed = 4;
    ledger.undoClaim(rig.OWNER, [{ jobId: 'job-rb', text: '', spillBefore: 2, spillFrom: 0 }]);
    assert.equal(entry.spillListed, 2, '③ 同在时 spillBefore 优先');
    // ④ 清单重排已归零后旧凭据（归零前游标 5）到达：Math.min 下界维持归零，
    // 不回退到重排前进度跳过重列；归零后已重列 3、旧凭据 5 到达同理不回退。
    entry.spillListed = 0;
    ledger.undoClaim(rig.OWNER, [{ jobId: 'job-rb', text: '', spillBefore: 5 }]);
    assert.equal(entry.spillListed, 0, '④ 归零后旧凭据不恢复归零前游标');
    entry.spillListed = 3;
    ledger.undoClaim(rig.OWNER, [{ jobId: 'job-rb', text: '', spillBefore: 5 }]);
    assert.equal(entry.spillListed, 3, '④ 归零后已重列的进度不被旧凭据回退');
  } finally {
    ledger.detachJob('job-rb');
  }
});

// RA-SPILL-TE（二轮盲审测试缺口①返补）：入口终态分支的领取组渲染——终态＋
// 已确认（confirmedAt）＋缓冲空＋留存余量＋显式零等待点名时，首个终态目标走
// 入口终态分支（与零等待主出口互斥），该分支同样必须把 #spillGroup 领取组
// 渲染进 note（否则该页被静默烧掉）；重复零等待分页取尽。
hostTest('RA-SPILL-TE：入口终态分支渲染留存领取组——分页取尽、取尽不附组', async () => {
  const paths = Array.from({ length: 12 }, (_, i) => `T${i}-${'t'.repeat(210)}`);
  const rig = await buildRig('rsl-te');
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, meta: { ...WF_ARGS.meta, name: 'rsl-te-wf' } }, rig.exec());
    const jobId = wf.job_id;
    rig.finisher(); // 引擎结算：终态入账、完成消息登记未确认份额（tier 1 资格）
    await sleep(150);
    const entry = ledger.jobs.get(jobId);
    assert.ok(entry.terminal, '前置：终态已入账');
    // 份额在册会先走第 1 档——份额属状态装配（确认事件清理），不入本锚范围，
    // 直接清位后构造第 2 档资格（已确认＋缓冲空＋留存余量）。
    ledger.subjects.get(rig.parent.id)?.recoveries?.delete(jobId);
    entry.confirmedAt = ledger.now();
    entry.buffer = '';
    entry.spillPaths = paths;
    entry.spillListed = 0;
    const countLines = (note) => note.split('Retained at the host-reported path:').length - 1;
    const page1 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, { agent: rig.parent }
    );
    assert.equal(countLines(page1.note), 8, '第 1 页组行 8 条');
    assert.match(page1.note, /Retained-path listing is paged: 8 of 12 listed this batch/, '第 1 页计数行');
    assert.doesNotMatch(page1.note, /AT_FINAL_PAYLOAD/, '缓冲空：终态正文不再随批重发');
    assert.equal(entry.spillListed, 8, '游标推进到 8');
    const page2 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, { agent: rig.parent }
    );
    assert.equal(countLines(page2.note), 4, '第 2 页组行 4 条');
    assert.doesNotMatch(page2.note, /Retained-path listing is paged/, '取尽页无计数行');
    const page3 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, { agent: rig.parent }
    );
    assert.equal(countLines(page3.note), 0, '取尽后不附组');
  } finally {
    await rig.dispose();
  }
});

// RA-SPILL-TE②（盲测 F-1 返修锚）：入口终态分支的事实注记未准入形态——终态＋
// confirmedAt（增量确认遗留）＋deliveredFact=null（从未整段交付）＋缓冲空＋留存
// 余量：stageRecovery 已按「取了就交回」推进游标，组行必须单独成注交回，不随
// 事实注记三联条件（factBefore≠null）一同省略；tier 2 无事实可陈述，不谎称
// alreadyDelivered。
hostTest('RA-SPILL-TE②：入口终态分支事实注记未准入——领取组单独成注交回', async () => {
  const paths = Array.from({ length: 12 }, (_, i) => `U${i}-${'u'.repeat(210)}`);
  const rig = await buildRig('rsl-te2');
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, meta: { ...WF_ARGS.meta, name: 'rsl-te2-wf' } }, rig.exec());
    const jobId = wf.job_id;
    rig.finisher();
    await sleep(150);
    const entry = ledger.jobs.get(jobId);
    assert.ok(entry.terminal, '前置：终态已入账');
    ledger.subjects.get(rig.parent.id)?.recoveries?.delete(jobId);
    entry.confirmedAt = ledger.now();
    entry.deliveredFact = null; // 盲测 F-1 形态：从未整段交付（factBefore=null）
    entry.buffer = '';
    entry.spillPaths = paths;
    entry.spillListed = 0;
    const countLines = (note) => note.split('Retained at the host-reported path:').length - 1;
    const page1 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, { agent: rig.parent }
    );
    assert.equal(countLines(page1.note), 8, '第 1 页组行 8 条（推进即交回）');
    assert.match(page1.note, /Retained-path listing is paged: 8 of 12 listed this batch/, '第 1 页计数行');
    assert.doesNotMatch(page1.note, /already delivered/i, '无事实可陈述：不谎称 alreadyDelivered');
    // 同响应双页并列（与主出口同语义）：组页 [0,8) 在注记、余量 [8,12) 随批
    // 条目说明行列出——全量 12 可见、游标 12，无烧页。
    const whole1 = JSON.stringify(page1);
    assert.equal(whole1.split('Retained at the host-reported path:').length - 1, 12, '第 1 页全量可见：注记组 8＋批条目 4');
    assert.equal(entry.spillListed, 12, '游标推进与可见行数一致');
    const page2 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, { agent: rig.parent }
    );
    assert.equal(countLines(page2.note), 0, '取尽后不附组');
  } finally {
    await rig.dispose();
  }
});

/** 字面量子串计数（split 版，不做正则解释——标记行含 `[]` 等正则元字符）。 */
const countLiteral = (text, needle) => text.split(needle).length - 1;

hostTest('RC-HDUP-EN：零等待触发恢复的 render 消重——恢复标记与正文各恰一次，触发条目不再重复 recovery_line', async () => {
  // 触发目标＝恢复条目时，出口 output 把恢复头（标记行＋位置说明行）置于正文
  // 前；修前触发条目仍带 recovery_line，render 先拼 output 再拼条目会把头呈现
  // 两次而正文只有一次（FUNC-RECOVERY-HEADER-DUP）。本测走真实 execute＋真实
  // render（checkedTool 固定覆盖 output.schema 合法）。
  const rig = await buildRig('rc-hdup-en', []);
  ledger.attachClaimedListener(rig.ctx);
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    const jobId = wf.job_id;
    rig.finisher();
    await sleep(150); // 完成消息经 inject 接受点登记未确认副本（RC-C 同款）
    const copies = ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? [];
    assert.equal(copies.length, 1, '前置：未确认份额在册（恢复出口可用）');
    const recovery = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    assert.equal(recovery.status, 'completed', '终态照常交回');
    const marker = t('en', 'delivery.recoveryMarker', { jobId });
    assert.ok(String(recovery.output ?? '').startsWith(marker),
      'output 以恢复头开头——可能重复／作业归属／位置警示先于任何恢复正文');
    const rendered = visibleText(rig.waiter, recovery);
    assert.equal(countLiteral(rendered, marker), 1,
      '恢复标记行在模型可见文本中恰一次（修前：output 头＋条目 recovery_line 双拼成两次）');
    assert.equal(countLiteral(rendered, 'AT_FINAL_PAYLOAD'), 1, '恢复正文恰一次');
    const triggerEntry = recovery.outputs.find((item) => item.job_id === jobId);
    assert.ok(triggerEntry !== undefined, '触发条目仍在批（状态行可见）');
    assert.ok(!('recovery_line' in triggerEntry), '触发条目不重复携带恢复头（头由 output 承载）');
    assert.equal(triggerEntry.text, '', '触发条目正文置空（正文由 output 携带，不双拼）');
    assert.ok(triggerEntry.status_line.includes(jobId), '触发条目状态行在场');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-HDUP-ZH：zh 档零等待触发恢复同样消重——标记恰一次、正文恰一次、位置说明行在场', async () => {
  const rig = await buildRig('rc-hdup-zh', [], { agentLang: 'zh' });
  ledger.attachClaimedListener(rig.ctx);
  try {
    const wf = await rig.workflow.execute(WF_ARGS, rig.exec());
    const jobId = wf.job_id;
    rig.finisher();
    await sleep(150);
    const copies = ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) ?? [];
    assert.equal(copies.length, 1, '前置：未确认份额在册');
    const recovery = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    assert.equal(recovery.status, 'completed', '终态照常交回');
    const marker = t('zh', 'delivery.recoveryMarker', { jobId });
    assert.ok(String(recovery.output ?? '').startsWith(marker),
      'output 以 zh 恢复头开头（警示前置不随语言档改变）');
    const rendered = visibleText(rig.waiter, recovery);
    assert.equal(countLiteral(rendered, marker), 1, 'zh 恢复标记行恰一次');
    assert.equal(countLiteral(rendered, 'AT_FINAL_PAYLOAD'), 1, '恢复正文恰一次');
    assert.ok(rendered.includes('份额 1：字符'),
      '位置说明行在场（份额序＋字符区间——归属与位置警示完整）');
    const triggerEntry = recovery.outputs.find((item) => item.job_id === jobId);
    assert.ok(triggerEntry !== undefined && !('recovery_line' in triggerEntry),
      '触发条目不重复携带恢复头');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-HDUP-NT：非触发恢复条目完整头随批；窄预算增量恢复逐批各带一次头', async () => {
  // 触发侧消重不得波及非触发恢复条目：挂起恢复经主零等待出口批次消费时
  //（B 非触发），条目须保留 recovery_line＋完整正文；窄预算下份额按批切片，
  // 每批各带自己的头（位置区间推进——增量恢复不丢头）。
  const rig = await buildRig('rc-hdup-nt', []);
  try {
    const owner = rig.parent.id;
    // 注册表真实行（保持 running——入口存在性校验要过、终态分支不触发，恢复
    // 消费走主零等待出口）；账本条目另按 RC-P 同款直达置终态与缓冲。cancel
    // 必须结算 done（rig 卸载的 disposeAll 会等取消结果——空壳 cancel 会挂死）。
    let finishJob;
    const jobDone = new Promise((resolve) => { finishJob = resolve; });
    const jobId = rig.ctx.jobs.start({
      kind: 'at-rc-hdup-nt',
      label: 'RC-HDUP-NT recovery source',
      owner,
      run() {
        return {
          cancel() { finishJob({ status: 'completed', detail: 'cancelled' }); },
          done: jobDone
        };
      }
    });
    const body = 'N'.repeat(400);
    seedTerminalJob(rig.ctx, owner, jobId, { maxResultChars: 400, agentLang: 'en' }, body);
    ledger.jobs.get(jobId).readyAt = ledger.now();
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.equal(first.delivered.length, 1, '前置：首装交付、份额登记在册');
    const subject = ledger.subjects.get(owner);
    subject.batch = null; // 关批（装置内直达置空，同 RC-P）
    ledger.jobs.get(jobId).config = { maxResultChars: 100, agentLang: 'en' }; // 恢复批窄预算
    const marker = t('en', 'delivery.recoveryMarker', { jobId });
    const heads = [];
    for (let round = 0; round < 2; round += 1) {
      const pick = await rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
      );
      const entry = pick.outputs.find((item) => item.job_id === jobId);
      assert.ok(entry !== undefined, `第 ${round + 1} 批：恢复条目在批`);
      assert.ok(entry.recovery_line !== undefined,
        `第 ${round + 1} 批：非触发恢复条目保留完整恢复头（触发侧消重不丢头）`);
      assert.ok(entry.recovery_line.includes(marker), `第 ${round + 1} 批：头含标记行`);
      assert.equal(entry.text, 'N'.repeat(100), `第 ${round + 1} 批：条目正文＝切片 100 字符`);
      const rendered = visibleText(rig.waiter, pick);
      assert.equal(countLiteral(rendered, marker), 1, `第 ${round + 1} 批：标记恰一次`);
      assert.equal(countLiteral(rendered, 'N'.repeat(100)), 1, `第 ${round + 1} 批：正文恰一次`);
      heads.push(entry.recovery_line);
      subject.batch = null; // 关批后再取下一片（装置内直达，同 RC-P）
    }
    assert.notEqual(heads[0], heads[1], '两批头不同（位置说明行各自）');
    assert.ok(heads[0].includes('characters 1–100') && heads[1].includes('characters 101–200'),
      '位置说明行给出各自字符区间（增量恢复逐批带头）');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-D：副本期限惰性清扫——过期后恢复按第 3 档如实说明；期限内取消等待不动副本', async () => {
  const rig = await buildRig('rc-d', []);
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    const jobId = wf.job_id;
    const hold = ledger.claimWait(rig.parent.id);
    rig.finisher();
    await sleep(150);
    await rig.waiter.execute({ wait_ms: 0 }, rig.exec()); // 等待载体装配登记
    await ledger.releaseWait(hold, rig.parent.id);
    // 期限内：一次取消口径的等待出口不触碰副本（取消/预算到期/释放都不是清理点）。
    const controller = new AbortController();
    controller.abort(new Error('rc-d cancelled'));
    await rig.waiter.execute({ wait_ms: 0 }, { agent: rig.parent, signal: controller.signal });
    assert.ok(ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId) !== undefined,
      '期限内取消等待：副本仍在');
    // 期限外（30 分钟）：恢复请求触发惰性清扫 → 第 3 档。
    const realNow = ledger.now;
    let fake = realNow();
    ledger.now = () => fake;
    try {
      fake += 31 * 60 * 1000;
      const recovery = await rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
      );
      assert.equal(recovery.status, 'completed', '终态照常');
      assert.ok(String(recovery.note).includes(t('en', 'wait.recoveryExpired', { jobId })),
        '第 3 档注记：副本过期、正文不可重发（如实说明）');
      assert.ok(String(recovery.note).includes(t('en', 'wait.recoveryPortionsLost', { ords: '1' })),
        '第 3 档附缺失份额序号（§2.6——到期未服务完的份额入丢失清单）');
      assert.equal(recovery.output, '', '不伪造正文');
    } finally {
      ledger.now = realNow;
    }
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-E：副本上限与行清扫——条数 10 FIFO、字符 2×maxResultChars FIFO、disposeRow 清本行副本', async () => {
  const ctxA = new Context();
  ledger.registerRow(ctxA);
  const ownerA = `rc-e-owner-a-${Math.random().toString(36).slice(2, 8)}`;
  const ownerB = `rc-e-owner-b-${Math.random().toString(36).slice(2, 8)}`;
  const mk = (owner, i, len, maxChars) => {
    const jobId = `rc-e-job-${owner.slice(-4)}-${i}`;
    ledger.noteJobStarted(ctxA, { maxResultChars: maxChars, agentLang: 'en' }, jobId, owner);
    const e = ledger.jobs.get(jobId);
    e.terminal = { status: 'completed', exitCode: 0 };
    e.buffer = 'X'.repeat(len);
    return jobId;
  };
  try {
    // ① 条数上限（按份额记录计）：11 个就绪候选一批至多装配 10（条目上限），
    // 份额恰 10；关批后装配延后者 → FIFO 逐出最旧份额。
    const idsA = [];
    for (let i = 0; i < 11; i += 1) idsA.push(mk(ownerA, i, 10, 100000));
    ledger.collectBatch(ownerA, { lang: 'en' });
    const subject = ledger.subjects.get(ownerA);
    let portionsA = 0;
    for (const portions of subject.recoveries.values()) portionsA += portions.length;
    assert.equal(portionsA, 10, '份额条数上限 10（延后候选不入份额）');
    subject.batch = null;
    ledger.collectBatch(ownerA, { lang: 'en' });
    portionsA = 0;
    for (const portions of subject.recoveries.values()) portionsA += portions.length;
    assert.equal(portionsA, 10, '仍 10（新进旧出）');
    assert.equal(subject.recoveries.has(idsA[0]), false, '最旧份额被逐出');
    assert.equal(subject.recoveries.has(idsA[10]), true, '最新份额在册');
    // ② 字符上限 2×maxResultChars：500×2＝1000；逐批装配 400 字符×3 →
    // 第三份登记时总量 1200>1000 → 逐出最旧（本次登记项受保护）。
    const idsB = [];
    for (let i = 0; i < 3; i += 1) {
      idsB.push(mk(ownerB, i, 400, 500));
      ledger.collectBatch(ownerB, { lang: 'en' });
      ledger.subjects.get(ownerB).batch = null;
    }
    const subB = ledger.subjects.get(ownerB);
    let total = 0;
    let portionCount = 0;
    for (const portions of subB.recoveries.values()) {
      for (const one of portions) { total += one.text.length; portionCount += 1; }
    }
    assert.ok(total <= 1000, `份额字符总量 ≤2×maxResultChars（实得 ${String(total)}）`);
    assert.equal(portionCount, 2, '超限逐出到恰 2 份');
    assert.equal(subB.recoveries.has(idsB[2]), true, '本次登记项受保护');
    // ③ 行卸载清本行作业副本。
    ledger.disposeRow(ctxA);
    assert.equal(ledger.subjects.get(ownerA)?.recoveries?.size ?? 0, 0, '行卸载清空 ownerA 副本');
    assert.equal(ledger.subjects.get(ownerB)?.recoveries?.size ?? 0, 0, '行卸载清空 ownerB 副本');
  } finally {
    ledger.disposeRow(ctxA);
  }
});

hostTest('RC-F：确认后的重复等待零新消息；恢复份额计入同批预算（与正常条目共享 maxResultChars）', async () => {
  // 恢复不放大预算：maxResultChars=100 下，恢复条目（标记行＋60 字符副本）与
  // 同批就绪的外来正文（80 字符）合计按 100 封顶——恢复条目截断、外来条目延后。
  const rig = await buildRig('rc-f', [], { maxResultChars: 100 });
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    const jobId = wf.job_id;
    const hold = ledger.claimWait(rig.parent.id);
    rig.finisher();
    await sleep(150);
    await rig.waiter.execute({ wait_ms: 0 }, rig.exec()); // 装配登记（等待载体）
    await ledger.releaseWait(hold, rig.parent.id);
    const messagesBefore = rig.followups.length + rig.injections.length;
    const recovery = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    assert.ok(String(recovery.output ?? '').includes('AT_FINAL_PAYLOAD'), '副本重发在场');
    // 新口径（§2.6）：标记行＋位置说明行入必要说明层——完整在场、不裁剪、
    // 不占内容预算；正文切片计入当批内容预算（≤maxResultChars＝100）。
    const outputLines = String(recovery.output ?? '').split('\n');
    assert.ok(outputLines[0].includes(t('en', 'delivery.recoveryMarker', { jobId })),
      '标记行完整在场（必要说明层不裁剪）');
    assert.ok(outputLines[1].includes('portion 1'), '位置说明行在场（份额序＋字符区间）');
    const sliceLen = outputLines.slice(2).join('\n').length;
    assert.ok(sliceLen <= 100 && sliceLen > 0,
      `恢复切片计入同批内容预算（实得 ${String(sliceLen)} ≤100；标记/位置行另计）`);
    assert.equal(rig.followups.length + rig.injections.length, messagesBefore,
      '恢复出口零新完成消息（载体是工具返回）');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-G：完成消息通道失败→不登记副本；正文回滚后由等待载体完整交付', async () => {
  const rig = await buildRig('rc-g', []);
  try {
    const wf = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    const jobId = wf.job_id;
    rig.parent.inject = () => { throw new Error('rc-g inject refused'); };
    rig.finisher();
    await sleep(150); // #beat → flush → inject 抛错 → undoClaim（未到接受点）
    assert.equal(ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId), undefined,
      '通道失败不登记副本（登记点＝宿主接受点）');
    const entry = ledger.jobs.get(jobId);
    assert.equal(entry.deliveredFact, null, '回滚清交付事实');
    assert.ok(entry.buffer.includes('AT_FINAL_PAYLOAD'), '正文按装配前原文退回缓冲');
    const pickup = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    const out = pickup.outputs.find((item) => item.job_id === jobId);
    assert.ok(out !== undefined && out.text.includes('AT_FINAL_PAYLOAD'),
      '等待载体完整交付（不因通道故障丢失）');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-G2（WAIT-S01）：首等直付窗口的通知失败——省略中段已入账、等待已注销后让位复查投递被拒，只回滚被拒通知；直付照常返回，中段与同主体条目可领取、不重发不丢失', async () => {
  // 窗口（WAIT-S01「异常通知失败窗口」）：首次等待在等待内结算并直付——正文
  // 超份额被裁剪，省略中段经 pendingTail 入账、首等交付事实置位；随后
  // releaseWait 注销等待并做让位终局复查，同主体其他就绪条目此刻投完成消息。
  // 通道若恰在此刻失败，回滚只能落在那些条目上：直付调用照常返回，首等交付
  // 事实与中段不被回滚波及。RC-G 只覆盖让出后（保活链结算）的通道失败。
  // 同主体另两条就绪条目各代表一种通知形态：B＝有正文——首等直付已用尽本批
  // 份额，B 按额度延后、只投延后说明（说明型投递不带正文回滚凭据，发送失败时撤销说明登记）；C＝空输出——
  // 投状态行完成消息（带回滚凭据）。忙路径逐条 inject，首条被拒即自该项起
  // 整队回滚。受控点：B 的结算时刻（finisher）、通道（inject 抛错）。
  const rig = await buildRig('rc-g2', [], { maxResultChars: 600 });
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  try {
    // B：真实编排作业，先让出（句柄路径）。结算时主体有本包活等待占位——完成
    // 消息让位，正文留在缓冲、未认领。
    const b = await rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 20, meta: { name: 'rc-g2-b', description: 'sibling body' } }, rig.exec());
    assert.equal(b.status, 'running', '前置：B 让出');
    const hold = ledger.claimWait(rig.parent.id);
    rig.finisher(0, { proof: 'B_PAYLOAD' });
    const entryB = ledger.jobs.get(b.job_id);
    for (let i = 0; i < 400 && (entryB.terminal === null || !entryB.buffer.includes('B_PAYLOAD')); i += 1) {
      await sleep(5);
    }
    assert.ok(entryB.terminal !== null && entryB.buffer.includes('B_PAYLOAD'), '前置：B 结算入账，正文在缓冲');
    assert.equal(entryB.deliveredFact, null, '前置：B 就绪而未交付（活等待在场让位）');
    // C：真实注册表作业、空输出结算；终态直接登记账本（结算不经本包等待）。
    const jobC = rig.ctx.jobs.start({
      kind: 'at-r57-cmd', label: 'empty output', owner: rig.parent.id,
      run(job) {
        job.append(''); // 空输出结算（touch/mkdir 类命令的形态）
        return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'exit code: 0' }) };
      }
    });
    ledger.noteJobStarted(rig.ctx, resolveConfig({ maxResultChars: 600 }), jobC, rig.parent.id);
    const entryC = ledger.jobs.get(jobC);
    entryC.terminal = { status: 'completed', exitCode: 0 };
    // 通道故障：此后 inject 一律拒绝并计数；诊断走模块级 console.warn，就地捕获。
    let refused = 0;
    rig.parent.inject = () => { refused += 1; throw new Error('rc-g2 inject refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    // A：首次等待内结算的直付。正文（原始 JSON）超过 600 份额——省略中段含
    // A_MID，保留下来的首尾含 A_HEAD／A_TAIL。
    const known = new Set(rig.ctx.jobs.list(rig.parent.id).map((row) => row.id));
    const pendingA = rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 1000, meta: { name: 'rc-g2-a', description: 'first-wait direct payment' } },
      rig.exec());
    for (let i = 0; i < 200 && ledger.subjects.get(rig.parent.id).activeWaits.size < 2; i += 1) {
      await sleep(5);
    }
    assert.equal(ledger.subjects.get(rig.parent.id).activeWaits.size, 2,
      '前置：占位等待与 A 的首次等待都在册');
    await ledger.releaseWait(hold, rig.parent.id); // A 的首次等待仍在册：此刻不复查
    await sleep(10);
    assert.equal(refused, 0, '前置：通道尚未被使用');
    rig.finisher(1, { proof: `A_HEAD${'h'.repeat(500)}A_MID${'m'.repeat(400)}A_TAIL` });
    const direct = await pendingA;
    console.warn = originalWarn;
    const jobA = rig.ctx.jobs.list(rig.parent.id).map((row) => row.id).find((id) => !known.has(id));
    const entryA = ledger.jobs.get(jobA);
    const subject = ledger.subjects.get(rig.parent.id);
    // ① 直付：通道失败不吞直付——调用照常返回，首尾在场、中段省略。
    assert.equal(direct.status, 'completed', '直付照常返回 completed');
    assert.equal(direct.truncated, true, '直付按 600 份额裁剪');
    assert.ok(direct.result.includes('A_HEAD') && direct.result.includes('A_TAIL'), '直付保留首尾');
    assert.ok(!direct.result.includes('A_MID'), '直付不含省略中段');
    // ② 让位复查的投递：两条通知排队（B 延后说明、C 状态行），首条被拒即止。
    assert.equal(refused, 1, '复查恰发起一次 inject（首条被拒即止，不重试）');
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 1/2')),
      '诊断行如实记录失败位置（队内 2 条，第 1 条被拒）');
    assert.equal(rig.followups.length, 0, '窗口内无 followup 被接受');
    assert.equal(rig.injections.length, 0, '窗口内无注入被接受');
    // ③ 回滚只落在被拒通知对应的条目上：首等事实与中段原样。
    assert.deepEqual(entryA.deliveredFact, { via: 'first-wait', partial: true }, '首等交付事实不被回滚波及');
    assert.equal(entryA.claimedBy, null, '首等条目无悬挂认领');
    assert.ok(entryA.buffer.includes('A_MID'), '省略中段原样在缓冲');
    assert.ok(!entryA.buffer.includes('A_HEAD') && !entryA.buffer.includes('A_TAIL'),
      '缓冲只含中段（首尾不重复进入续段）');
    const copyA = (subject.recoveries.get(jobA) ?? [])[0];
    assert.ok(copyA !== undefined && copyA.via === 'firstwait' && copyA.returned === false,
      '首等恢复份额仍在册、未退回');
    assert.ok(entryC.claimedBy === null && entryC.deliveredFact === null && entryC.readyAt !== null,
      'C 的状态行完成消息被拒后回滚：不认领、不记已交付、保持就绪');
    assert.ok(entryB.claimedBy === null && entryB.deliveredFact === null && entryB.buffer.includes('B_PAYLOAD'),
      'B 正文未记已交付、缓冲完整');
    assert.equal(subject.unclaimedSends.size, 0, '被拒投递不滞留尾部登记（下一批取全额预算）');
    // ④ 通道恢复后的下一次让位终局复查（等待、创建认领释放走同一入口）：被回滚
    // 的 C 由完成消息补投。B 的延后说明发送失败后登记已撤销（DN 系列，设计
    // §2.6「延后说明未被接受时的重投」）——本次复查只重投说明一条，正文仍只在
    // 缓冲待领取（等待载体可取，不由完成消息补投）。
    const middleBefore = entryA.buffer;
    const bodyBBefore = entryB.buffer;
    const notices = () => [...rig.followups, ...rig.injections].map((message) => JSON.stringify(message));
    rig.parent.inject = originalInject;
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    assert.ok(notices().some((text) => text.includes(jobC)), '被回滚的 C 由完成消息补投');
    assert.equal(entryC.deliveredFact?.via, 'message', 'C 经完成消息交付');
    const bNotes = notices().filter((text) => text.includes(b.job_id)
      && /did not fit this batch|未排进当前交付批次/.test(text));
    assert.equal(bNotes.length, 1, 'B 的延后说明重投一条（修前零条：说明失败后同批不再说明）');
    assert.ok(entryB.deliveredFact === null && entryB.buffer === bodyBBefore,
      'B 仍在缓冲、未记已交付（重投的只有说明）');
    // ⑤ 下一步（步边界证据关批取新批份额）按句柄点名续取中段，B 随同一批次到达。
    rig.firePreStep();
    const byHandle = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobA }] }, rig.exec());
    assert.equal(byHandle.job_id, jobA, '点名按句柄返回');
    assert.ok(byHandle.output.includes('A_MID'), 'A 省略中段按句柄续取到');
    assert.ok(!byHandle.output.includes('A_HEAD') && !byHandle.output.includes('A_TAIL'),
      '续段不重发直付已付的首尾');
    assert.equal(byHandle.truncated, false, '中段一次交齐');
    assert.match(byHandle.note ?? '', /attached with this batch/, '附带续段注记在场（partialDelivered）');
    // 点名形态：触发目标的续段在 output，同批其余成员在 outputs。
    assert.equal(byHandle.output, middleBefore, 'A 中段原样一次交齐（与入账的省略中段逐字相同）');
    const textOf = (result, id) => (result.outputs ?? [])
      .find((item) => item.job_id === id)?.text;
    assert.equal(textOf(byHandle, b.job_id), bodyBBefore, 'B 正文原样随批交付');
    assert.equal(entryA.buffer, '', 'A 中段交齐（缓冲清空）');
    assert.equal(entryB.buffer, '', 'B 正文交齐');
    // ⑥ 不重发：再次无目标零等待不再出现任何已交付正文，完成消息也不携带 A、B
    // 的正文。
    rig.firePreStep();
    const again = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    const carried = [direct.result, byHandle.output,
      ...(byHandle.outputs ?? []).map((item) => item.text ?? ''),
      ...((again.outputs ?? [{ text: again.output ?? '' }]).map((item) => item.text ?? ''))];
    const count = (marker) => carried.reduce((sum, text) => sum + text.split(marker).length - 1, 0);
    assert.equal(count('A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(count('A_MID'), 1, 'A 中段恰出现一次（续取）');
    assert.equal(count('A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.equal(count('B_PAYLOAD'), 1, 'B 正文恰出现一次（等待批次）');
    assert.equal(rig.followups.length, 0, '全程无 followup');
    assert.ok(!notices().some((text) => /A_HEAD|A_MID|A_TAIL|B_PAYLOAD/.test(text)),
      '完成消息不携带 A、B 的正文（已交付条目不补投）');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    await rig.dispose();
  }
});

// ══ 投递回滚恢复装配前的已交付事实（WAIT-S01 续；设计 §2.6「在途仲裁」回滚句）═══
//
// RC-G6：首等直付被裁剪的条目带 `{ via: 'first-wait', partial: true }` 事实与省略
// 中段缓冲。修前 undoClaim 无条件把事实写空：续段装配（等待出口、让出批次）回滚
// 后事实为空、缓冲仍是省略中段——出口清理的让位终局复查把中段当作首次交付以
// 完成消息投出；该完成消息同被通道拒绝、或同主体另有活等待占位时，事实保持为
// 空，下一次点名续取经 readSettled 重读宿主一次性 result，已付首尾与中段重复
// 进入模型（设计探针读数 2／2／2）。改法＝三类回滚凭据（有正文条目、空正文
// 条目、读取失败注记）一律带装配前的已交付事实 factBefore，undoClaim 恢复该值
// 而不是写空。修后本线有一处行为变化：单次等待出口回滚后事实恢复为部分交付，
// 完成消息路径对任何事实直接返回，让位终局复查不再以完成消息补投中段——中段
// 只等下一次等待类调用（设计 §2.6「截断尾部不参加完成消息补投」）。
// 标记计数口径：A_HEAD／A_MID／A_TAIL 在原始结果中各出现一次，正确交付下全部
// 模型可见载体（直付、点名返回、完成消息）合计各为 1。

/** RC-G6 首等直付：同主体只有 A，正文（原始 JSON）超过份额被裁剪。返回
 * `{ jobId, entry, direct, middle }`，`middle`＝入账的省略中段（续段的比对基准）。 */
const rcG6FirstWaitDirect = async (rig, label, proof) => {
  const known = new Set(rig.ctx.jobs.list(rig.parent.id).map((row) => row.id));
  const pending = rig.workflow.execute(
    { ...WF_ARGS, yield_ms: 1000, meta: { name: label, description: 'first-wait direct payment' } },
    rig.exec());
  for (let i = 0; i < 200 && ledger.subjects.get(rig.parent.id)?.activeWaits.size < 1; i += 1) await sleep(5);
  assert.equal(ledger.subjects.get(rig.parent.id)?.activeWaits.size, 1, '前置：A 的首次等待在册');
  rig.finisher(undefined, proof);
  const direct = await pending;
  const jobId = rig.ctx.jobs.list(rig.parent.id).map((row) => row.id).find((id) => !known.has(id));
  const entry = ledger.jobs.get(jobId);
  assert.equal(direct.status, 'completed', '前置：直付照常返回');
  assert.equal(direct.truncated, true, '前置：直付按份额裁剪');
  assert.ok(direct.result.includes('A_MID') === false && entry.buffer.includes('A_MID'),
    '前置：省略中段含 A_MID、留在缓冲（首尾已付）');
  assert.deepEqual(entry.deliveredFact, { via: 'first-wait', partial: true }, '前置：首等事实为部分交付');
  return { jobId, entry, direct, middle: entry.buffer };
};

/** 计数宿主 `jobs.read` 对指定作业的调用（点名续取不得重读一次性 result）。 */
const rcG6CountHostReads = (rig, jobId) => {
  const realRead = rig.ctx.jobs.read;
  const state = { count: 0 };
  rig.ctx.jobs.read = async (id, owner, signal) => {
    if (id === jobId) state.count += 1;
    return realRead.call(rig.ctx.jobs, id, owner, signal);
  };
  state.restore = () => { rig.ctx.jobs.read = realRead; };
  return state;
};

/** 全部模型可见载体的标记计数（直付结果、点名返回、完成消息正文）。 */
const rcG6MarkerCount = (texts, marker) => texts
  .reduce((sum, text) => sum + String(text ?? '').split(marker).length - 1, 0);
const rcG6Notices = (rig) => [...rig.followups, ...rig.injections].map((message) => JSON.stringify(message));

/** 等待出口「装配后抛错一次」接缝（与设计探针 PROBE-EXIT 同款）：collectBatch
 * 返回后，下一次 ledger.entryFor 抛错——此刻 wait.js 已记下 lastCollected，异常
 * 落入出口 catch → undoClaim 按本次装配的真实条目回滚；随后 finally 的清理照常
 * （releaseWait → 让位终局复查）。`refuse`＝复查投完成消息时 inject 抛错。 */
const rcG6FailingWaitExit = async (rig, jobId, { refuse = false } = {}) => {
  const realCollect = ledger.collectBatch;
  const realEntryFor = ledger.entryFor;
  const realInject = rig.parent.inject;
  let armed = false;
  let refused = 0;
  ledger.collectBatch = (...args) => {
    const batch = realCollect.apply(ledger, args);
    armed = true;
    return batch;
  };
  ledger.entryFor = (...args) => {
    if (armed) {
      armed = false;
      throw new Error('rc-g6 after-assembly failure');
    }
    return realEntryFor.apply(ledger, args);
  };
  if (refuse) rig.parent.inject = () => { refused += 1; throw new Error('rc-g6 inject refused'); };
  let thrown = '';
  try {
    await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec());
  } catch (error) {
    thrown = String(error?.message ?? error);
  } finally {
    delete ledger.collectBatch;
    delete ledger.entryFor;
    rig.parent.inject = realInject;
  }
  assert.match(thrown, /rc-g6 after-assembly failure/, '前置：等待出口在装配之后抛错一次');
  return { refused };
};

/** 回滚状态断言：事实恢复为 `fact`（装配前的值）、缓冲逐字等于 `buffer`、认领为空。 */
const rcG6AssertRolledBack = (a, fact, buffer, label) => {
  assert.deepEqual(a.entry.deliveredFact, fact, `${label}：回滚后事实恢复为装配前的值`);
  assert.equal(a.entry.buffer, buffer, `${label}：缓冲逐字等于回滚前入账的省略中段`);
  assert.equal(a.entry.claimedBy, null, `${label}：认领为空`);
};

/** 按句柄零等待点名续取并核对：宿主零读取、返回只含 `expectText`（续段）、附
 * partialDelivered 注记；`carried`＝此前全部载体文本，续取后各标记合计恰 1 次、
 * 事实经等待载体收尾。 */
const rcG6PickupAndCount = async (rig, a, carried, reads, expectText) => {
  const byHandle = await rig.waiter.execute(
    { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
  assert.equal(reads.count, 0, '点名续取对宿主 jobs.read 该作业零调用（事实短路，不重读一次性 result）');
  assert.equal(byHandle.job_id, a.jobId, '点名按句柄返回');
  assert.equal(byHandle.output, expectText, '返回只含省略中段，与入账的中段逐字相同（不重发已付首尾）');
  assert.equal(byHandle.truncated, false, '中段一次交齐');
  assert.match(byHandle.note ?? '', /attached with this batch/, '附续段注记（partialDelivered）');
  const texts = [...carried, byHandle.output,
    ...(byHandle.outputs ?? []).map((item) => item.text ?? ''), ...rcG6Notices(rig)];
  for (const marker of ['A_HEAD', 'A_MID', 'A_TAIL']) {
    assert.equal(rcG6MarkerCount(texts, marker), 1, `${marker} 全部载体合计恰 1 次`);
  }
  assert.deepEqual(a.entry.deliveredFact, { via: 'wait' }, '点名续取后事实经等待载体收尾');
};

/** RC-G6 共用正文：789 字符（原始 JSON），直付取 600 份额，省略中段 189 字符
 * （含 A_MID）。回滚退还批额度：中段装配扣掉的字符与条目名额随回滚归还在用的
 * 批（余额回到开批时的 600、名额回到 0，见 undoClaim 注释），活等待占位（批不
 * 关）的形态下点名续取按全额开额一次交齐。 */
const RC_G6_PROOF = `A_HEAD${'h'.repeat(460)}A_MID${'m'.repeat(300)}A_TAIL`;

hostTest('RC-G6-1：等待出口装配续段后抛错回滚、出口清理的让位复查投完成消息时通道拒绝——回滚后事实为首等部分交付，点名续取不重读宿主、只交中段、各标记恰 1 次', async () => {
  const rig = await buildRig('rc-g6-refuse', [], { maxResultChars: 600 });
  const warn = captureWarn();
  try {
    const a = await rcG6FirstWaitDirect(rig, 'rc-g6-refuse-a', RC_G6_PROOF);
    const reads = rcG6CountHostReads(rig, a.jobId);
    rig.firePreStep();
    await rcG6FailingWaitExit(rig, a.jobId, { refuse: true });
    rcG6AssertRolledBack(a, { via: 'first-wait', partial: true }, a.middle, 'RC-G6-1');
    rig.firePreStep();
    await rcG6PickupAndCount(rig, a, [a.direct.result], reads, a.middle);
  } finally {
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RC-G6-2：回滚时同主体另有活等待占位（出口清理的让位复查不投完成消息，点名期间不释放）——回滚后事实为首等部分交付，点名续取不重读宿主、只交中段、各标记恰 1 次', async () => {
  const rig = await buildRig('rc-g6-hold', [], { maxResultChars: 600 });
  let hold = null;
  try {
    const a = await rcG6FirstWaitDirect(rig, 'rc-g6-hold-a', RC_G6_PROOF);
    const reads = rcG6CountHostReads(rig, a.jobId);
    rig.firePreStep();
    hold = ledger.claimWait(rig.parent.id);
    await rcG6FailingWaitExit(rig, a.jobId);
    assert.equal(rcG6Notices(rig).length, 0, '前置：占位期间没有完成消息');
    rcG6AssertRolledBack(a, { via: 'first-wait', partial: true }, a.middle, 'RC-G6-2');
    rig.firePreStep(); // 活等待在场，批不关：点名用回滚后批内余额
    await rcG6PickupAndCount(rig, a, [a.direct.result], reads, a.middle);
  } finally {
    if (hold !== null) await ledger.releaseWait(hold, rig.parent.id);
    await rig.dispose();
  }
});

hostTest('RC-G6-3：单次等待出口回滚（复查的完成消息不被拒）——事实恢复为部分交付后让位复查不再以完成消息补投中段，点名续取只交中段、各标记恰 1 次', async () => {
  // 修前事实为空，复查把中段当作首次交付以完成消息投出一条；修后完成消息路径
  // 对任何事实直接返回，中段只等下一次等待类调用（设计 §2.6「截断尾部不参加
  // 完成消息补投」）。
  const rig = await buildRig('rc-g6-single', [], { maxResultChars: 600 });
  try {
    const a = await rcG6FirstWaitDirect(rig, 'rc-g6-single-a', RC_G6_PROOF);
    const reads = rcG6CountHostReads(rig, a.jobId);
    rig.firePreStep();
    const { refused } = await rcG6FailingWaitExit(rig, a.jobId);
    assert.equal(refused, 0, '回滚后的让位复查不再投完成消息（通道零调用）');
    assert.equal(rcG6Notices(rig).length, 0, '回滚后到点名前没有完成消息（修前有一条携带中段）');
    rcG6AssertRolledBack(a, { via: 'first-wait', partial: true }, a.middle, 'RC-G6-3');
    rig.firePreStep();
    await rcG6PickupAndCount(rig, a, [a.direct.result], reads, a.middle);
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-G6-4：续段的续段再回滚——等待载体两轮装配后第二段装配被拒，事实恢复为等待载体的部分交付（装配前的值，不是首等事实常量），点名续取不重读宿主', async () => {
  // 正文 1629 字符：中段 1029，首次续取仍按 600 份额裁剪，余 429（含 A_MID）。
  const rig = await buildRig('rc-g6-twice', [], { maxResultChars: 600 });
  try {
    const a = await rcG6FirstWaitDirect(rig, 'rc-g6-twice-a', `A_HEAD${'h'.repeat(900)}A_MID${'m'.repeat(700)}A_TAIL`);
    const reads = rcG6CountHostReads(rig, a.jobId);
    rig.firePreStep();
    const first = await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    assert.equal(first.truncated, true, '前置：首次续取仍按 600 份额裁剪');
    assert.equal(first.output.includes('A_MID'), false, '前置：A_MID 仍在缓冲');
    assert.deepEqual(a.entry.deliveredFact, { via: 'wait', partial: true }, '前置：等待载体的事实为部分交付');
    const rest = a.entry.buffer;
    rig.firePreStep();
    await rcG6FailingWaitExit(rig, a.jobId);
    assert.equal(rcG6Notices(rig).length, 0, '续段回滚后没有完成消息');
    rcG6AssertRolledBack(a, { via: 'wait', partial: true }, rest, 'RC-G6-4');
    assert.equal(reads.count, 0, '回滚后点名前宿主零读取');
    rig.firePreStep();
    await rcG6PickupAndCount(rig, a,
      [a.direct.result, first.output, ...(first.outputs ?? []).map((item) => item.text ?? '')], reads, rest);
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-G6-5：让出批次回滚（async_workflow 到期让出时 releaseWait 抛错）——回滚后事实为首等部分交付，让位复查不再投完成消息，点名续取不重读宿主、只交中段、各标记恰 1 次', async () => {
  // 让出出口：collectBatch 装配同主体续段后 releaseWait 抛错 → undoClaim
  //（async_run 让出出口是同一段回滚代码）。releaseWait 只注销等待：本次调用的
  // 在途创建认领尚未注销，它直接返回、不复查，然后才由本例的包装抛错。修前投出
  // 中段的是 finally 里 releaseCreation 注销创建认领后在回滚之后触发的让位终局
  // 复查（本例让通道拒绝）。
  const rig = await buildRig('rc-g6-yield', [], { maxResultChars: 600 });
  const warn = captureWarn();
  const realReleaseWait = ledger.releaseWait;
  const realInject = rig.parent.inject;
  let armed = true;
  let refused = 0;
  try {
    const a = await rcG6FirstWaitDirect(rig, 'rc-g6-yield-a', RC_G6_PROOF);
    const reads = rcG6CountHostReads(rig, a.jobId);
    rig.firePreStep();
    ledger.releaseWait = async (...args) => {
      const result = await realReleaseWait.apply(ledger, args);
      if (armed) {
        armed = false;
        throw new Error('rc-g6 releaseWait exploded');
      }
      return result;
    };
    rig.parent.inject = () => { refused += 1; throw new Error('rc-g6 inject refused'); };
    let thrown = '';
    try {
      await rig.workflow.execute(
        { ...WF_ARGS, yield_ms: 20, meta: { name: 'rc-g6-yield-b', description: 'yield batch rollback' } }, rig.exec());
    } catch (error) {
      thrown = String(error?.message ?? error);
    } finally {
      delete ledger.releaseWait;
      rig.parent.inject = realInject;
    }
    assert.match(thrown, /rc-g6 releaseWait exploded/, '前置：让出出口的 releaseWait 抛错、调用以该错误拒绝');
    assert.equal(refused, 0, '让出出口回滚后的让位复查不再投完成消息（修前投出中段、被通道拒绝）');
    rcG6AssertRolledBack(a, { via: 'first-wait', partial: true }, a.middle, 'RC-G6-5');
    rig.firePreStep();
    await rcG6PickupAndCount(rig, a, [a.direct.result], reads, a.middle);
  } finally {
    delete ledger.releaseWait;
    rig.parent.inject = realInject;
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RC-G6-6：读取失败注记被拒——回滚后事实恢复为首等部分交付、注记占位复位、缓冲逐字不变（只断言回滚状态，不继续点名）', async () => {
  // 首等直付截断后直接置 readFailed（与 readIncremental 失败分支同一置位），
  // 让位复查投读取失败注记时通道拒绝。不继续点名：带事实且 readFailed 为真的
  // 条目在生产流程中不可达（点名走事实短路、readFailed 不会被清除，collectBatch
  // 先走读取失败分支，交回注记而不是中段），那个结局不作断言。
  const rig = await buildRig('rc-g6-readfail', [], { maxResultChars: 600 });
  const warn = captureWarn();
  const realInject = rig.parent.inject;
  try {
    const a = await rcG6FirstWaitDirect(rig, 'rc-g6-readfail-a', RC_G6_PROOF);
    a.entry.readFailed = true;
    rig.parent.inject = () => { throw new Error('rc-g6 inject refused'); };
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    assert.equal(rig.injections.length, 0, '前置：读取失败注记的完成消息被拒');
    rcG6AssertRolledBack(a, { via: 'first-wait', partial: true }, a.middle, 'RC-G6-6');
    assert.equal(a.entry.readFailedNoted, false, '注记占位复位（通知没送达，允许下一载体重投）');
  } finally {
    rig.parent.inject = realInject;
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RC-G6-7：读取失败注记经等待批次装配后出口回滚——恢复首等交付事实、注记占位复位、缓冲逐字不变（只断言回滚状态，不继续点名）', async () => {
  // 同 RC-G6-6 的条目状态（带事实且 readFailed 为真，生产流程不可达——理由见
  // RC-G6-6 注释），换等待载体：collectBatch 的读取失败分支把注记条目交进批次，
  // 等待出口按 lastCollected 直传该条目回滚——注记条目须携带装配前的交付事实
  // （factBefore），否则回滚把事实写空。出口清理的让位复查再投一次注记，通道
  // 同样拒绝（RC-G6-6 走的就是这条完成消息路径）。
  const rig = await buildRig('rc-g6-readfail-wait', [], { maxResultChars: 600 });
  const warn = captureWarn();
  try {
    const a = await rcG6FirstWaitDirect(rig, 'rc-g6-readfail-wait-a', RC_G6_PROOF);
    a.entry.readFailed = true;
    rig.firePreStep();
    const { refused } = await rcG6FailingWaitExit(rig, a.jobId, { refuse: true });
    assert.equal(refused, 1, '让位复查恰再投一次读取失败注记（被拒即止）');
    rcG6AssertRolledBack(a, { via: 'first-wait', partial: true }, a.middle, 'RC-G6-7');
    assert.equal(a.entry.readFailedNoted, false, '注记占位复位（通知没送达，允许下一载体重投）');
  } finally {
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RC-G6-8（WAIT-READ-NOTICE-ROLLBACK-01）：读取失败注记被拒后通道恢复——按原编号零等待点名仍可见注记与重试出路、不把未知正文当已送达；确实送达后的点名不重投', async () => {
  const rig = await buildRig('rc-g6-readfail-requery', [], { maxResultChars: 600 });
  const warn = captureWarn();
  const realInject = rig.parent.inject;
  try {
    const a = await rcG6FirstWaitDirect(rig, 'rc-g6-readfail-rq-a', RC_G6_PROOF);
    a.entry.readFailed = true;
    // ① 拒绝：完成消息投递抛错 → 回滚退额度、占位复位。
    rig.parent.inject = () => { throw new Error('rc-g6-8 inject refused'); };
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    assert.equal(a.entry.readFailedNoted, false, '被拒不留下已提示标记');
    assert.equal(rig.injections.length, 0, '前置：注记确实未发出');
    // ② 通道恢复后按原编号零等待点名：注记与重试出路照常可见，不被上次的拒绝吞掉。
    rig.parent.inject = realInject;
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec()
    );
    const rendered = rig.waiter.output.render(undefined, outcome).map((part) => part.text).join('\n');
    // 点名即重查：宿主读取此刻成功 → 省略中段实际交付（比注记更好的结局）；
    // 读取仍失败 → 注记与重试出路。两档都不被上一次拒绝吞掉。
    const recovered = rendered.includes('A_MID');
    const noted = /\[read failed\]/i.test(rendered);
    assert.ok(recovered || noted, `按原编号重查可见结果或注记（修前红：被拒后不再提示）RENDERED=${rendered}`);
    if (recovered) {
      assert.equal(a.entry.readFailed, false, '读取成功清失败标志');
      assert.ok(!/\[read failed\]/i.test(rendered), '读到正文时不出失败注记');
    } else {
      assert.ok(rendered.includes('async_wait(targets=[{kind:"job",id:"' + a.jobId + '"}],wait_ms=0)')
        || rendered.includes('async_wait(targets=[{kind:"job", id:"' + a.jobId + '"}], wait_ms=0)'),
        '重试出路按原编号给出');
      assert.ok(/consumption unconfirmed/i.test(rendered), '注记明说正文去向未确认（不把未知正文当已送达）');
      assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true },
        '注记不置已交付事实——未知正文没被当成已送达');
      assert.equal(a.entry.buffer, a.middle, '缓冲逐字不变');
    }
    // ③ 再点名一次：同一失败不重投（不堆积）／已交付的续段不重复交付。
    const again = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec()
    );
    const renderedAgain = rig.waiter.output.render(undefined, again).map((part) => part.text).join('\n');
    assert.equal((renderedAgain.match(/\[read failed\]/gi) ?? []).length, 0,
      '第二次点名不重投同一失败注记（注记已装配／读取已成功）');
    if (recovered) {
      assert.equal((renderedAgain.match(/A_MID/g) ?? []).length, 0, '已交付的中段不再重复交付');
    }
  } finally {
    rig.parent.inject = realInject;
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RC-H：份额按登记序并存——连续取消的各份额都可先后恢复（无单槽覆盖守卫）', async () => {
  // §2.6 份额登记：每份装配必登记、不设覆盖守卫——returned 份额不被顶掉、也
  // 不阻止新份额入册（旧单槽守卫的缺陷形态：连续取消时后续份额无副本可恢复、
  // 永久丢失）。恢复流按登记序逐份交回。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-h-owner-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 400, agentLang: 'en' }, 'rc-h-job', owner);
    const entry = ledger.jobs.get('rc-h-job');
    entry.terminal = { status: 'completed', exitCode: 0 };
    entry.buffer = `HEAD-${'a'.repeat(600)}TAIL`;
    const subjectOf = () => ledger.subjects.get(owner);
    const portions = () => subjectOf()?.recoveries.get('rc-h-job') ?? [];
    // 份额 1：首装在 400 预算下截断（partial）——载体随后改写取消（中止复检退回）。
    const carrier1 = new AbortController();
    ledger.collectBatch(owner, { lang: 'en', carrierSignal: carrier1.signal });
    assert.equal(portions().length, 1, '前置：首装登记份额 1');
    assert.equal(portions()[0].partial, true, '截断份额记 partial');
    carrier1.abort();
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    assert.equal(portions()[0].returned, true, '中止复检：份额 1 置 returned（不确认、不清除）');
    subjectOf().batch = null; // 关批（生产＝领取关批）
    // 份额 2：续段装配（缓冲的中段）——旧守卫下 returned 份额阻止新登记（份额 2
    // 永久丢失＝修前红）；份额模型下两份并存。
    const carrier2 = new AbortController();
    ledger.collectBatch(owner, { lang: 'en', carrierSignal: carrier2.signal });
    assert.equal(portions().length, 2, '份额 2 与份额 1 并存（修前：被守卫挡掉＝红）');
    assert.equal(portions()[1].returned, false, '份额 2 未标记');
    carrier2.abort();
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    assert.equal(portions().length, 2, '两份 returned 份额都保持（M1 豁免）');
    assert.ok(portions().every((one) => one.returned === true), '两份额均按退回标记');
    // 缓冲已清空（首尾＋中段都装配过）→ 恢复流：按登记序逐份交回。
    assert.equal(entry.buffer, '', '前置：无未交付内容（续取优先不适用）');
    subjectOf().batch = null; // 关批后进入恢复流（生产＝领取关批）
    let served = '';
    // 份额 1 全文 441 字符（截断装配含省略标注）超一批预算（400）——恢复流按
    // 游标分批：份额 1 两批（400＋41）、份额 2 一批；期望份额序序列 [1, 1, 2]。
    for (const expectedOrd of [1, 1, 2]) {
      assert.equal(ledger.stageRecovery('rc-h-job', owner)?.tier, 1,
        `份额 ${String(expectedOrd)} 第 1 档可恢复`);
      const batch = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
      const item = batch.delivered.find((one) => one.recovery === true);
      assert.ok(item !== undefined, `份额 ${String(expectedOrd)} 恢复条目在批`);
      assert.ok(item.recoveryHead.includes(`portion ${String(expectedOrd)}`),
        `位置说明行报份额序 ${String(expectedOrd)}`);
      assert.ok(item.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-h-job' })),
        '标记行在场（必要说明层，不入正文预算）');
      served += item.text;
      subjectOf().batch = null;
    }
    assert.equal(ledger.stageRecovery('rc-h-job', owner)?.drained, true,
      '两份额服务完：流取尽待定案');
    assert.equal(served, portions().map((one) => one.text).join(''),
      '两份额全文按登记序交回（份额 1 在前、份额 2 在后）');
    // 载体构造失败的对照（RC-K 详测）：undoClaim 回退游标、份额仍在册可重取。
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-L：恢复条目批满/预算尽整条延后——挂起保持、随 deferred 清单可见、下一批恢复', async () => {
  // collectBatch 恢复装配的延后分支（批条目满或剩余预算为零且正文非空）：恢复
  // 请求不清挂起、不消费副本——stagedRecovery 保持，本次出口不带标记行；批
  // 关闭后的下一次装配（此处直达账本重开批，生产由领取关批）正常第 1 档恢复
  //（§3.3「批满/预算尽整条延后，保持挂起，下一批恢复」）。进入第 1 档的前提
  // 是目标无未交付内容（§2.6 续取优先）：首装恰好完整交付、副本未确认、缓冲
  // 为空——这是本用例的构造形态。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-l-owner-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 400, agentLang: 'en' }, 'rc-l-job', owner);
    const entry = ledger.jobs.get('rc-l-job');
    entry.terminal = { status: 'completed', exitCode: 0 };
    entry.buffer = `HEAD-${'a'.repeat(395)}`; // 首装恰好用尽批预算（完整交付、无截断）
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(first.delivered.length === 1 && first.delivered[0].truncated === false,
      '前置：首装完整交付（剩余 0、缓冲空）');
    const subject = ledger.subjects.get(owner);
    assert.ok(subject.recoveries.get('rc-l-job') !== undefined, '前置：副本在册（未确认）');
    assert.equal(ledger.stageRecovery('rc-l-job', owner)?.tier, 1, '前置：无未交付内容、副本未确认——第 1 档可恢复');
    // 同批再装配：恢复条目撞预算尽 → 整条延后（直达账本形态下批不自动关闭）。
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(second.delivered.every((item) => item.recovery !== true),
      '恢复条目延后：本次出口无标记行副本（立即恢复形态必红）');
    assert.ok(second.deferred.includes('rc-l-job'), '延后随 deferred 清单可见');
    assert.equal(subject.stagedRecovery?.jobId, 'rc-l-job', '挂起保持（不清）');
    assert.ok(subject.recoveries.get('rc-l-job') !== undefined, '副本未被消费');
    // 批关闭（生产＝领取关批；此处直达账本置空重开）→ 下一批第 1 档恢复：自
    // 游标起顺序切片（标记行＋位置说明行入必要说明层，不入正文预算）。
    subject.batch = null;
    const third = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const recoveryItem = third.delivered.find((item) => item.recovery === true);
    assert.ok(recoveryItem !== undefined, '下一批恢复交付（标记行＋正文切片＋位置说明行）');
    assert.ok(recoveryItem.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-l-job' })),
      '标记行在恢复头（必要说明层，不再占用/挤占正文预算）');
    assert.ok(recoveryItem.recoveryHead.includes('portion 1'),
      '位置说明行报份额序与字符区间');
    assert.equal(recoveryItem.text, 'HEAD-' + 'a'.repeat(395),
      '切片＝份额全文（400 预算恰好容纳，顺序切片不首尾裁剪）');
    const stream = subject.recoveryStreams.get('rc-l-job');
    assert.equal(stream?.ord, 1, '游标在份额 1');
    assert.equal(stream?.offset, 400, '游标推进到份额末尾');
    assert.equal(subject.stagedRecovery, null, '恢复后挂起清空');
    assert.equal(ledger.stageRecovery('rc-l-job', owner)?.drained, true,
      '同回合重复请求：流取尽待定案（状态说明口径，不重发正文）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-M：续取优先——有未交付内容时不重发副本、中段持续前进；无未交付内容才按第 1 档交回', async () => {
  // §2.6 恢复出口两形态辨析：显式零等待点名先辨「未交付内容续取」与「未确认
  // 副本重发」——省略中段/延后条目仍在缓冲时本次经正常批次路径交付续段（副本
  // 不在同批重发，否则份额被副本占满、中段在反复零等待下永不前进）；缓冲清空
  // 且副本仍未确认时按第 1 档交回（标记行＋副本正文）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-m-owner-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 400, agentLang: 'en' }, 'rc-m-job', owner);
    const entry = ledger.jobs.get('rc-m-job');
    entry.terminal = { status: 'completed', exitCode: 0 };
    entry.buffer = `HEAD-${'a'.repeat(600)}TAIL`;
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(first.delivered.length === 1 && first.delivered[0].truncated === true,
      '前置：首装截断，中段留缓冲');
    const subject = ledger.subjects.get(owner);
    subject.batch = null; // 关批（生产＝领取关批）
    assert.equal(ledger.stageRecovery('rc-m-job', owner), null,
      '有未交付内容 → 不走恢复档（续取优先）');
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['rc-m-job'] });
    assert.ok(second.delivered.every((item) => item.recovery !== true),
      '同批不重发副本（标记行不得在场）');
    assert.ok(second.delivered.some((item) => (item.text ?? '') !== ''), '续段进正文（中段前进）');
    assert.equal(entry.buffer, '', '缓冲清空——反复零等待下中段持续前进');
    subject.batch = null;
    assert.equal(ledger.stageRecovery('rc-m-job', owner)?.tier, 1,
      '无未交付内容、副本未确认 → 第 1 档');
    const third = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const item = third.delivered.find((i) => i.recovery === true);
    assert.ok(item !== undefined
      && item.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-m-job' })),
      '第 1 档交回：标记行（恢复头）＋副本正文');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-N：运行中增量登记副本——无新增量时按第 1 档交回（已交付事实缺席不否决）', async () => {
  // §2.6 副本登记点＝collectBatch 终态条目与运行中增量装配（includeRunning）：
  // 宿主改写取消错误时增量份额同样有恢复入口（9.3.2 丢失防护不区分增量与终态
  // 正文）；不置认领与已交付事实——副本在册即构成恢复语义。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-n-owner-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 400, agentLang: 'en' }, 'rc-n-job', owner);
    const entry = ledger.jobs.get('rc-n-job');
    entry.terminal = null; // 运行中
    entry.buffer = `INC1-${'a'.repeat(100)}`;
    const carrier = { aborted: false };
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true, carrierSignal: carrier });
    assert.ok(first.delivered.length === 1, '前置：运行中增量入批（includeRunning）');
    assert.equal(entry.deliveredFact, null, '不置已交付事实');
    assert.equal(entry.claimedBy, null, '不置认领');
    const subject = ledger.subjects.get(owner);
    const copy = (subject.recoveries.get('rc-n-job') ?? [])[0];
    assert.ok(copy !== undefined && copy.terminal === null && copy.via === 'wait',
      '增量份额在册（终态空、等待载体）');
    assert.strictEqual(copy.signal, carrier,
      '增量份额记本次等待调用的取消信号——改写取消退回判据的凭据（删除传参即红）');
    assert.equal(entry.buffer, '', '增量完整交付、缓冲空');
    subject.batch = null;
    assert.equal(ledger.stageRecovery('rc-n-job', owner)?.tier, 1,
      '份额在册即有恢复语义（运行中作业同样成立）');
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const item = second.delivered.find((i) => i.recovery === true);
    assert.ok(item !== undefined
      && item.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-n-job' })),
      '第 1 档交回：标记行（恢复头）＋增量份额正文');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-O：多目标恢复同批单条——单槽末位胜出，其余副本保持在册可再请求', async () => {
  // §2.6 恢复装配单槽：显式零等待点名多个第 1 档资格目标时，本批只装配一个
  // 恢复条目（stagedRecovery 单槽、末位胜出），其余目标的副本保持在册，下一次
  // 恢复请求逐批交回——不丢内容、不并批放大预算。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-o-owner-${Math.random().toString(36).slice(2, 8)}`;
    for (const id of ['rc-o-a', 'rc-o-b']) {
      ledger.noteJobStarted(ctx, { maxResultChars: 400, agentLang: 'en' }, id, owner);
      const e = ledger.jobs.get(id);
      e.terminal = { status: 'completed', exitCode: 0 };
      e.buffer = `HEAD-${'a'.repeat(60)}TAIL`;
    }
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.equal(first.delivered.length, 2, '前置：两作业完整交付（缓冲空、副本未确认）');
    const subject = ledger.subjects.get(owner);
    // 与 wait.js 零等待主出口同序：逐目标决定——末位胜出挂起。
    assert.equal(ledger.stageRecovery('rc-o-a', owner)?.tier, 1, 'A 亦可恢复');
    assert.equal(ledger.stageRecovery('rc-o-b', owner)?.tier, 1, 'B 亦可恢复');
    assert.equal(subject.stagedRecovery?.jobId, 'rc-o-b', '单槽末位胜出');
    subject.batch = null;
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const recoveryItems = second.delivered.filter((item) => item.recovery === true);
    assert.equal(recoveryItems.length, 1, '同批只装配一个恢复条目');
    assert.equal(recoveryItems[0].jobId, 'rc-o-b', '挂起者交回');
    assert.ok(subject.recoveries.get('rc-o-a') !== undefined, 'A 副本保持在册（未消费）');
    assert.equal(ledger.stageRecovery('rc-o-a', owner)?.tier, 1, 'A 可再请求逐批交回');
  } finally {
    ledger.disposeRow(ctx);
  }
});

// ── RC-P～RC-U（§2.6 恢复份额模型：游标分批、推进回退与定案、多份额并存、
// 流取尽待定案、同批单条与预算口径、清除与丢失边界）──────────────────────

/** 主体后缀：随机串隔离各装置的主体键。 */
const rcSuffix = () => Math.random().toString(36).slice(2, 8);

/**
 * 直达账本装置的公共步：开作业账并把终态与缓冲拨到待交付形态
 *（noteJobStarted 只建账；terminal／buffer 由装置直接置位，同上方
 * RC-L／RC-M／RC-N 装置）。
 */
function seedTerminalJob(ctx, owner, jobId, config, body) {
  ledger.noteJobStarted(ctx, config, jobId, owner);
  const entry = ledger.jobs.get(jobId);
  entry.terminal = { status: 'completed', exitCode: 0 };
  entry.buffer = body;
  return entry;
}

hostTest('RC-P：恢复流游标分批——切片＝min(批剩余,未服务长)，位置行给字符区间与后续态，跨批续取至份额交齐', async () => {
  // §2.6 恢复流装配：份额内正文按字符顺序切片，长度＝剩余批预算与未服务长度的
  // 较小值；读取游标（份额序＋偏移）在装配点推进，标记行＋位置行随条目携带。
  // 首装用宽预算让 900 字符整段成一份额，随后把作业额度改窄到 400——恢复批按
  // 400＋400＋100 三批取完，逐批核对切片区间与游标落点。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-p-owner-${rcSuffix()}`;
    const entry = seedTerminalJob(
      ctx, owner, 'rc-p-job', { maxResultChars: 1000, agentLang: 'en' }, 'b'.repeat(900)
    );
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(first.delivered.length === 1 && first.delivered[0].chars === 900,
      '前置：首装整段交付成单一份额（900 字符）');
    const subject = ledger.subjects.get(owner);
    assert.equal(subject.recoveries.get('rc-p-job')?.[0]?.text, 'b'.repeat(900),
      '前置：份额正文在册');
    subject.batch = null; // 关批（生产＝领取事件或全部活等待提交；装置内直达置空）
    entry.config = { maxResultChars: 400, agentLang: 'en' }; // 恢复批按 400 额度开
    const plan = [400, 400, 100];
    let served = 0;
    for (let i = 0; i < plan.length; i += 1) {
      const sliceLen = plan[i];
      assert.equal(ledger.stageRecovery('rc-p-job', owner)?.tier, 1,
        `第 ${i + 1} 批：第 1 档可恢复`);
      const item = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
        .find((one) => one.recovery === true);
      assert.ok(item !== undefined, `第 ${i + 1} 批：恢复条目在批`);
      assert.equal(item.chars, sliceLen,
        `第 ${i + 1} 批：切片长恰为 min(批剩余, 未服务)＝${sliceLen}`);
      assert.equal(item.text, 'b'.repeat(900).slice(served, served + sliceLen),
        `第 ${i + 1} 批：切片＝未服务区间的正文`);
      const more = i < plan.length - 1;
      assert.ok(item.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-p-job' })),
        '标记行随每次恢复条目携带（恢复类别＋可能重复警示）');
      assert.ok(item.recoveryHead.includes(t('en', 'delivery.recoveryPosition', {
        index: 1,
        from: served + 1,
        to: served + sliceLen,
        state: t('en', more ? 'delivery.recoveryMore' : 'delivery.recoveryDone')
      })), `位置行给字符区间 ${served + 1}–${served + sliceLen}${more ? ' 且注明还有后续' : ' 且注明交齐'}`);
      served += sliceLen;
      const stream = subject.recoveryStreams.get('rc-p-job');
      assert.ok(stream !== undefined && stream.ord === 1 && stream.offset === served,
        `第 ${i + 1} 批后游标：份额 1、偏移 ${served}`);
      if (more) subject.batch = null; // 关批后下一批自游标续
    }
    assert.equal(served, 900, '三批合计＝份额全文（区间无重叠、无跳空）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-Q：推进的回退与未中止对照——中止信号回退游标并重发同区间；未中止对照份额保留未确认（drained）', async () => {
  // §2.6「推进的确认与回退」：恢复切片的推进记录带本次恢复调用的取消信号，
  // 回合收尾复检——中止者回退（游标回到装配前、份额置退回标记，重取区间按
  // 可能重复标记交回）；未中止者不确认份额（§2.6 送达证据独立——收尾只是
  // 窗口/清理观察）：份额保持在册、本回合流取尽后点名按 drained 形态交回。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    // 回退分支：切片信号在装配后中止 → 游标回起点、份额退回保留、下次重发同区间。
    const ownerA = `rc-q-a-${rcSuffix()}`;
    seedTerminalJob(ctx, ownerA, 'rc-q-job-a', { maxResultChars: 400, agentLang: 'en' }, 'q'.repeat(200));
    const carrier = { aborted: false };
    assert.equal(ledger.collectBatch(ownerA, { consumeRecovery: true, lang: 'en', carrierSignal: carrier }).delivered.length, 1,
      '前置：首装交付份额');
    const subjectA = ledger.subjects.get(ownerA);
    subjectA.batch = null;
    assert.equal(ledger.stageRecovery('rc-q-job-a', ownerA)?.tier, 1, '前置：第 1 档可恢复');
    const rolled = ledger.collectBatch(ownerA, { consumeRecovery: true, lang: 'en', carrierSignal: carrier }).delivered
      .find((one) => one.recovery === true);
    assert.ok(rolled !== undefined && rolled.chars === 200, '前置：恢复切片一次取完份额');
    carrier.aborted = true; // 装配后中止（宿主改写取消窗口）
    ctx.emit('agent/turn-stopping', { agent: { id: ownerA } });
    const streamA = subjectA.recoveryStreams.get('rc-q-job-a');
    assert.ok(streamA !== undefined && streamA.ord === 1 && streamA.offset === 0,
      '中止推进被回退：游标回到装配前（份额 1、偏移 0）');
    assert.equal(streamA.advances.length, 0, '回退后本回合推进记录清空');
    const portionsA = subjectA.recoveries.get('rc-q-job-a');
    assert.ok(portionsA !== undefined && portionsA.length === 1 && portionsA[0].returned === true,
      '份额保留（退回标记置位，确认信号对其无效）');
    subjectA.batch = null;
    assert.equal(ledger.stageRecovery('rc-q-job-a', ownerA)?.tier, 1, '回退后份额仍可恢复');
    const resend = ledger.collectBatch(ownerA, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(resend !== undefined && resend.text === 'q'.repeat(200), '重发同一区间全文');
    assert.ok(resend.recoveryHead.includes(t('en', 'delivery.recoveryPosition', {
      index: 1, from: 1, to: 200, state: t('en', 'delivery.recoveryDone')
    })), '位置行区间与上批相同（可能重复由标记行表达）');
    assert.ok(resend.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-q-job-a' })),
      '重发携带可能重复标记行');

    // 对照分支：信号未中止 → 收尾不确认、不清除（送达证据独立）：份额保留在
    // 册、确认标记不置；本回合流已取尽，再次点名按 drained 形态交回。
    const ownerB = `rc-q-b-${rcSuffix()}`;
    seedTerminalJob(ctx, ownerB, 'rc-q-job-b', { maxResultChars: 400, agentLang: 'en' }, 'w'.repeat(200));
    const steady = { aborted: false };
    ledger.collectBatch(ownerB, { consumeRecovery: true, lang: 'en', carrierSignal: steady });
    const subjectB = ledger.subjects.get(ownerB);
    subjectB.batch = null;
    ledger.stageRecovery('rc-q-job-b', ownerB);
    assert.ok(ledger.collectBatch(ownerB, { consumeRecovery: true, lang: 'en', carrierSignal: steady }).delivered
      .some((one) => one.recovery === true), '前置：恢复切片一次取完份额');
    ctx.emit('agent/turn-stopping', { agent: { id: ownerB } });
    const portionsB = subjectB.recoveries.get('rc-q-job-b');
    assert.ok(portionsB !== undefined && portionsB.length === 1 && portionsB[0].returned === false,
      '未中止对照：份额保留未确认（收尾不确认、不清除）');
    assert.equal(ledger.jobs.get('rc-q-job-b').confirmedAt ?? null, null,
      '确认标记不置（领取/收尾均不确认）');
    assert.deepEqual(ledger.stageRecovery('rc-q-job-b', ownerB), { tier: 1, drained: true },
      '本回合流已取尽：drained 形态（不挂起、不重发）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-R：连续取消多份额并存——两份额退回在册不被覆盖，恢复按登记序逐份全文交回', async () => {
  // §2.6 份额登记「每份装配必登记、不设覆盖守卫」：同一作业的连续装配各成一份额
  //（此处用运行中增量的两次装配），各自在取消窗口退回后都保留恢复锚点；恢复流
  // 按登记次序逐份服务，单个恢复条目只交一份额、不跨份额拼接。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-r-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 400, agentLang: 'en' }, 'rc-r-job', owner);
    const entry = ledger.jobs.get('rc-r-job');
    entry.terminal = null; // 运行中：增量装配逐次登记份额
    const portions = [`INC1-${'a'.repeat(96)}`, `INC2-${'b'.repeat(96)}`];
    for (const text of portions) {
      entry.buffer = text;
      const carrier = { aborted: false };
      assert.equal(
        ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true, carrierSignal: carrier })
          .delivered.length,
        1, '前置：增量入批（includeRunning）'
      );
      carrier.aborted = true; // 装配后中止：份额落在退回窗口
      ctx.emit('agent/turn-stopping', { agent: { id: owner } });
      ledger.subjects.get(owner).batch = null;
    }
    const subject = ledger.subjects.get(owner);
    const inBook = subject.recoveries.get('rc-r-job');
    assert.ok(inBook !== undefined && inBook.length === 2, '两份份额并存在册（不覆盖、不顶掉）');
    assert.deepEqual(inBook.map((one) => one.ord), [1, 2], '份额序按登记次序');
    assert.ok(inBook.every((one) => one.returned === true), '两份额都按退回标记保留');
    assert.deepEqual(inBook.map((one) => one.text), portions, '两份额原文完整（连续取消不丢正文）');
    for (let index = 1; index <= 2; index += 1) {
      const text = portions[index - 1];
      assert.equal(ledger.stageRecovery('rc-r-job', owner)?.tier, 1, `份额 ${index}：第 1 档可恢复`);
      const item = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
        .find((one) => one.recovery === true);
      assert.ok(item !== undefined, `份额 ${index}：恢复条目在批`);
      assert.equal(item.text, text, `份额 ${index}：单批交齐该份额全文（预算充足）`);
      assert.ok(item.recoveryHead.includes(t('en', 'delivery.recoveryPosition', {
        index, from: 1, to: text.length, state: t('en', 'delivery.recoveryDone')
      })), `位置行点名份额 ${index} 且注明交齐`);
      subject.batch = null; // 关批后下一批交下一份额
    }
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-S：流取尽待定案——同回合再次点名返回 drained 形态不挂起；收尾复检退回中止份额、不确认', async () => {
  // §2.6 恢复出口「流已取尽、待回合收尾定案」：份额被切片服务到末尾而推进尚未
  // 定案时，同回合的重复恢复请求不装配正文、不挂起（{tier:1,drained:true}）；
  // 回合收尾不再定案（送达证据独立）：中止信号份额经复检置退回标记保留在册、
  // 确认标记不置。首装信号在此前中止，专测收尾复检对首装份额的退回路径。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-s-owner-${rcSuffix()}`;
    const firstCarrier = { aborted: false };
    seedTerminalJob(ctx, owner, 'rc-s-job', { maxResultChars: 400, agentLang: 'en' }, 's'.repeat(150));
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', carrierSignal: firstCarrier });
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    assert.equal(ledger.stageRecovery('rc-s-job', owner)?.tier, 1, '前置：第 1 档可恢复');
    const steady = { aborted: false };
    assert.ok(ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', carrierSignal: steady }).delivered
      .some((one) => one.recovery === true), '前置：恢复切片一次服务到份额末尾');
    const stream = subject.recoveryStreams.get('rc-s-job');
    assert.ok(stream !== undefined && stream.offset === 150, '前置：游标偏移＝正文长');
    assert.deepEqual(ledger.stageRecovery('rc-s-job', owner), { tier: 1, drained: true },
      '同回合再次点名：drained 形态（不带正文、不挂起）');
    assert.equal(subject.stagedRecovery, null, 'drained 不挂起消费标记');
    firstCarrier.aborted = true; // 首装份额信号中止：收尾复检置退回标记（保留在册）
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    const portions = subject.recoveries.get('rc-s-job');
    assert.ok(portions !== undefined && portions.length === 1 && portions[0].returned === true,
      '收尾复检：中止信号份额置退回标记（保留在册、确认信号对其无效）');
    assert.equal(ledger.jobs.get('rc-s-job').confirmedAt ?? null, null,
      '推进不定案：确认标记不置（收尾不确认）');
    assert.deepEqual(ledger.stageRecovery('rc-s-job', owner), { tier: 1, drained: true },
      '后续点名仍 drained 形态（份额在册可恢复、本回合不重发）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-T：同批单恢复条目与预算口径——单槽末位胜出、批预算只扣切片、recoveryAssembled 后同批不装第二条', async () => {
  // §2.6 恢复装配的单批口径：挂起消费标记单槽（多目标点名末位胜出，一次
  // collectBatch 只装配一个恢复条目）；批内容预算只扣正文切片——标记行＋位置行
  // 属必要说明层不占预算，份额恰等于批预算时全文交付、剩余归零；同批已装过恢复
  // 条目（recoveryAssembled 置位）后，再挂起的恢复整条延后、随 deferred 清单可见。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-t-owner-${rcSuffix()}`;
    for (const [id, mark] of [['rc-t-a', 'A'], ['rc-t-b', 'B']]) {
      seedTerminalJob(ctx, owner, id, { maxResultChars: 100, agentLang: 'en' }, mark.repeat(100));
      assert.equal(ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered.length, 1,
        `前置：${id} 整段交付成份额`);
      ledger.subjects.get(owner).batch = null;
    }
    const subject = ledger.subjects.get(owner);
    assert.equal(ledger.stageRecovery('rc-t-a', owner)?.tier, 1, 'A 第 1 档可恢复');
    assert.equal(ledger.stageRecovery('rc-t-b', owner)?.tier, 1, 'B 第 1 档可恢复');
    assert.equal(subject.stagedRecovery?.jobId, 'rc-t-b', '单槽末位胜出（B 挂起、A 无挂起）');
    const recoveryItems = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .filter((one) => one.recovery === true);
    assert.equal(recoveryItems.length, 1, '一次 collectBatch 只装配一个恢复条目');
    assert.equal(recoveryItems[0].jobId, 'rc-t-b', '挂起者（B）交回');
    assert.equal(recoveryItems[0].chars, 100, '份额恰 100 字符＝批预算：切片为全文');
    assert.equal(recoveryItems[0].text, 'B'.repeat(100), '全文交付（不裁剪）');
    assert.equal(subject.batch.remaining, 0, '批剩余恰为切片全额扣减（说明行不占预算）');
    assert.equal(subject.batch.items, 1, '恢复条目计一个条目名额');
    assert.ok(subject.recoveries.get('rc-t-a') !== undefined, 'A 份额保持在册（未消费）');
    // 同批剩额：他条目先行消耗预算（批剩余 60、条目余量足够）后，恢复切片恰为
    // 剩余量——说明行不占剩余预算，下一批自游标续取剩余部分。
    subject.batch = { remaining: 60, items: 1, recoveryAssembled: false, echoOn: false };
    assert.equal(ledger.stageRecovery('rc-t-a', owner)?.tier, 1, 'A 点名挂起（同批剩额形态）');
    const partialSlice = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(partialSlice !== undefined && partialSlice.chars === 60,
      '切片恰为同批剩余量（min(批剩余, 未服务)＝60）');
    assert.equal(partialSlice.text, 'A'.repeat(60), '切片自份额起点（游标 0 起）');
    assert.ok(partialSlice.recoveryHead.includes(t('en', 'delivery.recoveryMore')),
      '位置行注明还有后续（未取尽）');
    const streamA = subject.recoveryStreams.get('rc-t-a');
    assert.ok(streamA !== undefined && streamA.offset === 60, '游标推进到 60（下一批自游标续取）');
    subject.batch = null;
    // 同批不再装第二条：批已装过恢复条目时整条延后——直接改批对象隔离该标记
    //（剩余与条目数都留余量，延后只可归因于 recoveryAssembled）。
    subject.batch = { remaining: 100, items: 0, recoveryAssembled: true, echoOn: false };
    assert.equal(ledger.stageRecovery('rc-t-a', owner)?.tier, 1, 'A 再次点名挂起');
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(second.delivered.every((one) => one.recovery !== true), '同批不装第二条恢复条目');
    assert.ok(second.deferred.includes('rc-t-a'), '整条延后随 deferred 清单可见');
    assert.equal(subject.stagedRecovery?.jobId, 'rc-t-a', '挂起保持（下一批自游标续）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-U：清除与丢失边界——行卸载清份额/游标/丢失清单；期限清扫与条数逐出记录丢失序号并按第 3 档交回', async () => {
  // §2.6「副本上限与生命周期」：行卸载按行清三账（份额、恢复流游标、丢失清单，
  // 与他行作业隔离）；份额期限 30 分钟按登记时刻惰性清扫——恢复请求时点现查现
  // 清，未服务完即消失的序号记入丢失清单，有已交付事实时第 3 档附缺失序号与
  // 终态事实；条数上限 10 逐出跨作业按登记时刻 FIFO，被逐出的未服务份额同录丢失。
  resetDeliveryLedger();
  const realClock = () => Number(process.hrtime.bigint() / 1_000_000n);
  const rows = [];
  try {
    // ① 行卸载：卸载一行只清该行创建作业的份额、游标与丢失清单，他行作业照旧。
    const owner1 = `rc-u-o1-${rcSuffix()}`;
    const row1 = new Context();
    const row2 = new Context();
    rows.push(row1, row2);
    ledger.registerRow(row1);
    ledger.registerRow(row2);
    seedTerminalJob(row1, owner1, 'rc-u-j1', { maxResultChars: 400, agentLang: 'en' }, 'x'.repeat(120));
    seedTerminalJob(row2, owner1, 'rc-u-j2', { maxResultChars: 400, agentLang: 'en' }, 'y'.repeat(120));
    for (const id of ['rc-u-j1', 'rc-u-j2']) {
      ledger.collectBatch(owner1, { consumeRecovery: true, lang: 'en' });
      ledger.subjects.get(owner1).batch = null;
    }
    const subject1 = ledger.subjects.get(owner1);
    ledger.stageRecovery('rc-u-j1', owner1); // 建 J1 的恢复流游标
    assert.ok(ledger.collectBatch(owner1, { consumeRecovery: true, lang: 'en' }).delivered
      .some((one) => one.recovery === true), '前置：J1 恢复流游标在册');
    // 丢失清单的写入机制由 ②期限清扫与 ③条数逐出实测；此处按数据形状预置，
    // 专测行卸载对三账的清理边界。
    subject1.lostPortions.set('rc-u-j1', [1]);
    ledger.disposeRow(row1);
    assert.equal(ledger.jobs.get('rc-u-j1'), undefined, '行卸载清该行作业条目');
    assert.equal(subject1.recoveries.get('rc-u-j1'), undefined, '行卸载清该行作业份额');
    assert.equal(subject1.recoveryStreams.get('rc-u-j1'), undefined, '行卸载清该行作业恢复流游标');
    assert.equal(subject1.lostPortions.get('rc-u-j1'), undefined, '行卸载清该行作业丢失清单');
    assert.ok(subject1.recoveries.get('rc-u-j2') !== undefined, '他行作业份额不受影响（按行隔离）');

    // ② 期限惰性清扫：份额未服务完即到期——假时钟把每次读数都推到期限之外，
    // stageRecovery 现查现清；已交付事实在场 → 第 3 档附缺失份额序号与终态事实。
    const owner2 = `rc-u-o2-${rcSuffix()}`;
    const row3 = new Context();
    rows.push(row3);
    ledger.registerRow(row3);
    seedTerminalJob(row3, owner2, 'rc-u-t3', { maxResultChars: 400, agentLang: 'en' }, 'z'.repeat(120));
    ledger.collectBatch(owner2, { consumeRecovery: true, lang: 'en' }); // 已交付事实在册、份额未确认
    const subject2 = ledger.subjects.get(owner2);
    let fake = ledger.now() + 31 * 60 * 1000;
    ledger.now = () => (fake += 31 * 60 * 1000);
    const tier3 = ledger.stageRecovery('rc-u-t3', owner2);
    ledger.now = realClock;
    assert.deepEqual(tier3,
      { tier: 3, terminal: { status: 'completed', exitCode: 0 }, spillPaths: [], lost: [1] },
      '第 3 档：缺失份额序号在场、终态事实随行、不伪造正文');
    assert.equal(subject2.recoveries.get('rc-u-t3'), undefined, '到期份额被清扫（未服务完即消失）');
    assert.deepEqual(subject2.lostPortions.get('rc-u-t3'), [1], '丢失清单记录其份额序号');

    // ③ 条数逐出（上限 10，跨作业 FIFO）：两作业交错登记 11 份增量份额，第 11 份
    // 入册时最旧一份被逐出并记丢失；步进时钟保证登记次序可比。
    const owner3 = `rc-u-o3-${rcSuffix()}`;
    const row4 = new Context();
    rows.push(row4);
    ledger.registerRow(row4);
    let tick = 1_000_000;
    ledger.now = () => (tick += 1);
    for (const id of ['rc-u-ea', 'rc-u-eb']) {
      ledger.noteJobStarted(row4, { maxResultChars: 100, agentLang: 'en' }, id, owner3);
      ledger.jobs.get(id).terminal = null; // 运行中：增量装配逐次登记份额
    }
    for (let i = 1; i <= 11; i += 1) {
      const id = i % 2 === 1 ? 'rc-u-ea' : 'rc-u-eb';
      ledger.jobs.get(id).buffer = `p${i}-chunk`;
      const outcome = ledger.collectBatch(owner3, { consumeRecovery: true, lang: 'en', includeRunning: true });
      assert.equal(outcome.delivered.length, 1, `第 ${i} 份：增量入批登记份额`);
      ledger.subjects.get(owner3).batch = null; // 逐次关批（主体记录由装配创建）
    }
    const subject3 = ledger.subjects.get(owner3);
    assert.deepEqual(subject3.recoveries.get('rc-u-ea')?.map((one) => one.ord), [2, 3, 4, 5, 6],
      'A 存留 5 份（最旧的份额 1 被逐出）');
    assert.deepEqual(subject3.recoveries.get('rc-u-eb')?.map((one) => one.ord), [1, 2, 3, 4, 5],
      'B 存留 5 份（逐出跨作业按登记时刻 FIFO）');
    assert.deepEqual(subject3.lostPortions.get('rc-u-ea'), [1], '被逐出的未服务份额序号记入丢失清单');
    assert.equal(subject3.lostPortions.get('rc-u-eb'), undefined, 'B 无丢失记录');
  } finally {
    ledger.now = realClock; // 复位时钟（②③用假钟，resetDeliveryLedger 之外的自恢复）
    for (const row of rows) {
      if (ledger.rows.has(row)) ledger.disposeRow(row);
    }
  }
});

hostTest('RC-STABLE-ORD：份额清空后序号不复位＋新份额自 0 服务——首段部分恢复并确认后再登记，恢复流交新份额全文（SOL-RC-01）', async () => {
  // §2.6 稳定份额身份：恢复份额序号按主体×作业单调递增，份额清空（期限／到
  // 期／逐出）不复位；份额清空的出口同步清恢复流记录。两者合成的不变量：首段
  // 部分恢复并经期限清空后再登记新份额，恢复流从新份额位置 0 完整服务——序号
  // 复位会让新份额顶用旧序号，滞留游标把新输出前部当作「已服务」跳过。装置＝
  // RC-P 同款 ledger 直驱＋假时钟期限清扫（RC-U ② 形态）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-so-owner-${rcSuffix()}`;
    const body1 = 'a'.repeat(600);
    const entry = seedTerminalJob(ctx, owner, 'rc-so-job', { maxResultChars: 1000, agentLang: 'en' }, body1);
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(first.delivered.length === 1 && first.delivered[0].chars === 600,
      '前置：首装整段交付（份额 1 在册）');
    const subject = ledger.subjects.get(owner);
    const ord1 = subject.recoveries.get('rc-so-job')[0].ord;
    subject.batch = null;
    // 首段部分恢复：批额度 250 → 游标推进到份额 1 偏移 250（未到末尾）。
    entry.config = { maxResultChars: 250, agentLang: 'en' };
    assert.equal(ledger.stageRecovery('rc-so-job', owner)?.tier, 1, '前置：第 1 档可恢复');
    const partial = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(partial !== undefined && partial.chars === 250, '前置：部分恢复 250/600');
    const streamAfterPartial = subject.recoveryStreams.get('rc-so-job');
    assert.ok(streamAfterPartial !== undefined
      && streamAfterPartial.ord === ord1 && streamAfterPartial.offset === 250,
      `前置：游标在份额 ${String(ord1)} 偏移 250`);
    subject.batch = null;
    // 份额清空改经期限（§2.6：收尾不确认——未确认份额保留至期限/逐出/行卸载）：
    // 假时钟推进过恢复期限（RECOVERY_TTL_MS＝30 分钟），stageRecovery 现查现清
    // （RC-U ② 同款）。
    const realClockSO = ledger.now;
    let fakeSO = ledger.now() + 31 * 60 * 1000;
    ledger.now = () => (fakeSO += 31 * 60 * 1000);
    const swept = ledger.stageRecovery('rc-so-job', owner);
    ledger.now = realClockSO;
    assert.equal(swept?.tier, 3, '期限到期：份额清扫入丢失清单（第 3 档附终态）');
    assert.equal(subject.recoveries.get('rc-so-job'), undefined, '期限清空在册份额');
    assert.equal(subject.recoveryStreams.get('rc-so-job'), undefined,
      '份额清空出口同步清流记录（修前：游标滞留在已清份额＝红）');
    // 再登记份额 2：运行中增量装配（RC-U 形态——无已交付事实的增量条目）——
    // 序号自单调计数发放，不复位。
    const body2 = 'c'.repeat(500);
    entry.terminal = null;
    entry.deliveredFact = null; // 回到运行中增量形态（已交付阻断不滤除增量条目）
    entry.buffer = body2;
    entry.config = { maxResultChars: 1000, agentLang: 'en' };
    const increment = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    assert.equal(increment.delivered.length, 1, '前置：增量入批登记份额 2');
    const portions2 = ledger.subjects.get(owner).recoveries.get('rc-so-job');
    assert.equal(portions2.length, 1, '份额 2 独立在册');
    assert.ok(portions2[0].ord > ord1,
      `份额 2 序号单调递增（${String(portions2[0].ord)} > ${String(ord1)}；修前：清空后序号复位＝红）`);
    assert.equal(ledger.jobs.get('rc-so-job').confirmedAt, null, '新份额登记回到未确认');
    ledger.subjects.get(owner).batch = null;
    // 恢复流服务份额 2：自位置 0 完整服务（前部不跳）。
    assert.equal(ledger.stageRecovery('rc-so-job', owner)?.tier, 1, '第 1 档可恢复');
    const served = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(served !== undefined, '恢复条目在批');
    assert.equal(served.chars, 500,
      '切片＝份额 2 全文 500（修前：复位序号＋滞留游标跳前部→250＝红）');
    assert.equal(served.text, body2, '正文＝份额 2 全文（自位置 0 服务、前部不跳）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-V1：undoClaim 恢复凭据三重身份核对（R-01-A-SAME-PORTION）——份额序＋装配实例＋发放时游标位置全符才回退；迟到旧凭据（跨份额或同份额较早装配）只作废过期推进记录、不回退流位置；流缺席/凭据无序号零操作（修前红）', async () => {
  // §2.6 游标回退的身份核对（RC-V1＋R-01-A-SAME-PORTION）：回退凭据按「装配
  // 时刻的恢复流位置」发放，三重身份＝份额序号＋装配实例标识＋发放时游标
  // 位置。跨份额：份额清空重建（确认/到期/逐出）后流已在新份额序上推进——
  // 迟到的旧凭据（recoveryOrd＝旧序）不得回退 ord/offset（拖回旧位置会让新
  // 份额已交付区间被滞留游标当「已服务」跳过，SOL-RC-01 同族缺陷形态）。
  // 同份额：份额序相同不构成「当前凭据」证据——同份额可多次装配（续取／
  // 回滚后重装），较早装配的凭据迟到时不回退（ABCD→EFGH 后旧 ABCD 凭据
  // 不得拉回，续取 IJKL）。过时凭据只作废**可按身份定位**的过期推进记录；
  // 流已移除（份额清空出口）＝零操作（不重建流）；凭据无份额序（不可定位）
  // ＝零操作。当前凭据照常整体回退（RC-K 的既有判据，对照钉住身份核对未
  // 误伤）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-v1-owner-${rcSuffix()}`;
    const entry = seedTerminalJob(ctx, owner, 'rc-v1-job', { maxResultChars: 4000, agentLang: 'en' }, 'v'.repeat(80));
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }); // 建主体＋份额 1 在册
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    // 部分恢复份额 1（80 取前 40）——该条目即后面「迟到」的旧凭据。
    entry.config = { maxResultChars: 40, agentLang: 'en' };
    assert.equal(ledger.stageRecovery('rc-v1-job', owner)?.tier, 1, '前置：第 1 档可恢复');
    const staleItem = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(staleItem !== undefined && staleItem.chars === 40, '前置：部分恢复 40/80');
    assert.equal(staleItem.recoveryOrd, 1, '前置：凭据份额序＝1');
    const stream = subject.recoveryStreams.get('rc-v1-job');
    assert.ok(stream !== undefined && stream.ord === 1 && stream.offset === 40,
      '前置：流在份额 1 偏移 40');
    subject.batch = null;
    // 份额清空重建（直接置组形态，RC-PARTIAL-CONF 先例）：旧份额 1 出清、新
    // 份额 2 在册，恢复流服务份额 2 全文——流推进到新序。
    subject.recoveries.set('rc-v1-job', [{
      ord: 2,
      text: 'n'.repeat(50),
      partial: false,
      terminal: { status: 'completed', exitCode: 0 },
      registeredAt: ledger.now(),
      returned: false,
      via: 'wait'
    }]);
    entry.config = { maxResultChars: 4000, agentLang: 'en' }; // 恢复批按新批全额开（份额 2 全文可装）
    assert.equal(ledger.stageRecovery('rc-v1-job', owner)?.tier, 1, '前置：份额 2 可恢复（游标份额不在册 ⇒ 自 0 服务）');
    const served2 = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(served2 !== undefined && served2.chars === 50, '前置：份额 2 全文服务');
    const stream2 = subject.recoveryStreams.get('rc-v1-job');
    assert.ok(stream2 !== undefined && stream2.ord === 2 && stream2.offset === 50,
      '前置：流在份额 2 偏移 50');
    // 迟到旧凭据（recoveryOrd=1 ≠ 流位置 2）：只清 ord=1 的推进记录——ord/
    // offset 不动（修前：整体回退把流拖回份额 1 偏 0＝红）。
    ledger.undoClaim(owner, [staleItem]);
    const after = subject.recoveryStreams.get('rc-v1-job');
    assert.ok(after !== undefined && after.ord === 2 && after.offset === 50,
      '迟到旧凭据不回退新流位置（新份额已交付区间不被跳过）');
    assert.ok(after.advances.every((adv) => adv.ord === 2),
      '旧序推进记录被作废（按凭据份额序定位），新份额推进记录保持');
    // 凭据无份额序（不可定位）：零操作。
    ledger.undoClaim(owner, [{ recovery: true, jobId: 'rc-v1-job', text: 'x' }]);
    const afterNullOrd = subject.recoveryStreams.get('rc-v1-job');
    assert.ok(afterNullOrd !== undefined && afterNullOrd.ord === 2 && afterNullOrd.offset === 50,
      '凭据无份额序＝零操作（流不动）');
    // 流已移除（份额清空出口，SOL-RC-01）：零操作、不重建流、不抛。
    subject.recoveryStreams.delete('rc-v1-job');
    ledger.undoClaim(owner, [staleItem]);
    assert.equal(subject.recoveryStreams.get('rc-v1-job'), undefined,
      '流缺席＝零操作（不重建流记录）');

    // 对照：同序凭据照常整体回退（身份核对不误伤既有判据，RC-K 全量锚）。
    const ownerB = `rc-v1-b-${rcSuffix()}`;
    seedTerminalJob(ctx, ownerB, 'rc-v1-b-job', { maxResultChars: 4000, agentLang: 'en' }, 'b'.repeat(80));
    ledger.collectBatch(ownerB, { consumeRecovery: true, lang: 'en' });
    ledger.subjects.get(ownerB).batch = null;
    assert.equal(ledger.stageRecovery('rc-v1-b-job', ownerB)?.tier, 1, '前置：份额 1 可恢复');
    const servedB = ledger.collectBatch(ownerB, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(servedB !== undefined && servedB.recoveryOrd === 1, '前置：份额 1 全文服务（凭据同序）');
    ledger.undoClaim(ownerB, [servedB]);
    const rolledB = ledger.subjects.get(ownerB).recoveryStreams.get('rc-v1-b-job');
    assert.ok(rolledB !== undefined && rolledB.ord === 1 && rolledB.offset === 0,
      '同序凭据照常回退（ord 保持、offset 回到装配前起点）');

    // 同份额迟到（R-01-A-SAME-PORTION）：份额序号一致、装配实例与发放时游标
    // 位置不一致——同份额较早装配的凭据迟到＝过时丢弃不回退（ABCD→EFGH 后
    // 旧 ABCD 凭据不得拉回，续取 IJKL）；修前按「份额序相同」整体回退＝红。
    const ownerC = `rc-v1-c-${rcSuffix()}`;
    seedTerminalJob(ctx, ownerC, 'rc-v1-c-job', { maxResultChars: 4000, agentLang: 'en' }, 'c'.repeat(120));
    ledger.collectBatch(ownerC, { consumeRecovery: true, lang: 'en' }); // 建主体＋份额 1 在册（全文交付）
    ledger.subjects.get(ownerC).batch = null;
    ledger.jobs.get('rc-v1-c-job').config = { maxResultChars: 40, agentLang: 'en' };
    assert.equal(ledger.stageRecovery('rc-v1-c-job', ownerC)?.tier, 1, '前置：份额 1 可恢复（120 全文）');
    const abc = ledger.collectBatch(ownerC, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(abc !== undefined && abc.chars === 40 && abc.recoveryOrd === 1,
      '前置：装配 1＝ABCD（0→40，实例 I1）');
    ledger.subjects.get(ownerC).batch = null;
    assert.equal(ledger.stageRecovery('rc-v1-c-job', ownerC)?.tier, 1, '前置：份额 1 续段可恢复');
    const efgh = ledger.collectBatch(ownerC, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(efgh !== undefined && efgh.chars === 40 && efgh.recoveryFrom === 40,
      '前置：装配 2＝EFGH（40→80，实例 I2）');
    const streamC = ledger.subjects.get(ownerC).recoveryStreams.get('rc-v1-c-job');
    assert.ok(streamC.offset === 80 && streamC.instance === efgh.recoveryInstance,
      '前置：流停在装配 2 发放时刻（份额 1、偏移 80）');
    // 旧 ABCD 凭据迟到（载体 1 构造失败后到）：份额序相同但装配实例与发放时
    // 游标位置都不符 ⇒ 过时丢弃。
    ledger.undoClaim(ownerC, [abc]);
    const afterC = ledger.subjects.get(ownerC).recoveryStreams.get('rc-v1-c-job');
    assert.ok(afterC !== undefined && afterC.offset === 80 && afterC.instance === efgh.recoveryInstance,
      '同份额旧凭据不回退（修前：份额序相同即整体回退到 0＝红）');
    assert.ok(afterC.advances.every((adv) => adv.instance !== abc.recoveryInstance),
      '过时装配的推进记录被作废（按装配实例定位），当前装配推进记录保持');
    // 续取 IJKL：下一装配自 80 续（修前：被拉回 0、重发 ABCD）。
    ledger.subjects.get(ownerC).batch = null;
    assert.equal(ledger.stageRecovery('rc-v1-c-job', ownerC)?.tier, 1, '前置：续段可恢复');
    const ijkl = ledger.collectBatch(ownerC, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(ijkl !== undefined && ijkl.recoveryFrom === 80 && ijkl.chars === 40,
      '续取 IJKL（80→120）——不被旧凭据拉回（修前：自 0 重发 ABCD＝红）');
    // 有效当前凭据照旧回退：此刻流的当前身份＝IJKL 装配（EFGH 已被续取超越，
    // 其凭据在上一步按过时丢弃正是本锚判据）；当前凭据三重全符 ⇒ 整体回退。
    ledger.undoClaim(ownerC, [ijkl]);
    const rolledC = ledger.subjects.get(ownerC).recoveryStreams.get('rc-v1-c-job');
    assert.ok(rolledC !== undefined && rolledC.offset === 80 && rolledC.instance === ijkl.recoveryInstance,
      '当前凭据照旧整体回退（offset 回到 80 起点、实例保持）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-V2：运行中增量份额过期——第 3 档缺失说明与已交付事实解耦：terminal 随行作业当前事实（null，不伪造终态）、不阻断后续增量登记', async () => {
  // §2.6 第 3 档与已交付事实解耦（RC-V2）：丢失清单非空即如实说明缺失——
  // 运行中作业（terminal null、增量交付不置已交付事实）的份额过期后同样有
  // 此形态。修前门槛（deliveredFact === null → return null）把该形态判成
  // 「无恢复语义」：点名悄无声息，模型不知道有过未确认的份额已不可恢复。
  // 缺失说明不阻断后续交付：点名后新到增量照常装配、新份额照常登记。渲染
  // 走 wait.recoveryExpiredNoFact（lib/wait.js 零等待主出口的未准入分支）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  const realClock = ledger.now;
  let fakeNow = 1000;
  ledger.now = () => fakeNow;
  try {
    const owner = `rc-v2-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 4000, agentLang: 'en' }, 'rc-v2-job', owner);
    const entry = ledger.jobs.get('rc-v2-job');
    entry.terminal = null; // 运行中（增量载体形态，RC-N 先例）
    entry.buffer = 'RUNNING-INC-1';
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    const subject = ledger.subjects.get(owner);
    assert.equal((subject.recoveries.get('rc-v2-job') ?? []).length, 1,
      '前置：增量份额在册（ord 1）');
    assert.equal(entry.deliveredFact, null, '前置：增量交付不置已交付事实');
    assert.equal(entry.buffer, '', '前置：已发增量不滞留缓冲');
    subject.batch = null;
    // 假时钟推进过恢复期限（RECOVERY_TTL_MS＝30 分钟）：份额 1 未服务完即
    // 到期，序号入丢失清单——stageRecovery 现查现清后按第 3 档交回。
    fakeNow += 30 * 60 * 1000 + 1;
    const tier = ledger.stageRecovery('rc-v2-job', owner);
    assert.ok(tier !== null && tier.tier === 3,
      '丢失清单非空 ⇒ 第 3 档（修前：deliveredFact null → return null＝红）');
    assert.equal(tier.terminal, null, 'terminal 随行作业当前事实（运行中＝null，不伪造终态）');
    assert.deepEqual(tier.lost, [1], '丢失份额序号如实说明');
    assert.equal(entry.confirmedAt, null, '作业保持未确认（说明不冒充定案）');
    // 缺失说明不阻断后续交付：新到增量照常装配、新份额照常登记（不再过期）。
    fakeNow += 1;
    entry.buffer = 'RUNNING-INC-2';
    entry.readyAt = fakeNow;
    const inc2 = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    assert.ok(inc2.delivered.some((one) => one.jobId === 'rc-v2-job' && one.text === 'RUNNING-INC-2'),
      '点名后的新到增量照常装配（缺失说明不阻断交付）');
    const portions2 = subject.recoveries.get('rc-v2-job');
    assert.ok(portions2 !== undefined && portions2.length === 1 && portions2[0].ord === 2,
      '新份额照常登记（ord 2，序号单调）');
    subject.batch = null;
    assert.equal(ledger.stageRecovery('rc-v2-job', owner)?.tier, 1, '新份额按第 1 档可恢复（阻断否证）');
  } finally {
    ledger.now = realClock;
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-PARTIAL-CONFIRM：领取不确认、全部份额到期——stageRecovery 按第 3 档交回全量丢失清单（SOL-RC-02）', async () => {
  // §2.6 送达证据独立：无公开证据通道能证明载体消息送达——领取事件（含消息
  // 身份匹配的同 id 领取）不确认份额、不清在册；份额只经期限、逐出、行卸载
  // 或恢复流服务清理。到期后 stageRecovery 按第 3 档如实说明缺失（丢失序号
  // 随终态事实），不伪称已交付。装置＝RC-P 同款 ledger 直驱：份额按完成消息
  // 载体形态在册（via 'message'＋messageId，RC-U 合成份额先例），领取走真实
  // claimed 事件，假时钟推进过恢复期限（RECOVERY_TTL_MS＝30 分钟）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  const realClock = ledger.now;
  let fakeNow = 1000;
  ledger.now = () => fakeNow;
  try {
    const owner = `rc-pc-owner-${rcSuffix()}`;
    const entry = seedTerminalJob(ctx, owner, 'rc-pc-job', { maxResultChars: 4000, agentLang: 'en' }, 'm'.repeat(60));
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }); // 建主体＋清缓冲（份额随后整组替换）
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    // 三份额＝同一作业的三次完成消息送达（各自载体消息身份；中段那份将被确认）。
    const terminal = { status: 'completed', exitCode: 0 };
    const makePortion = (ord, messageId) => ({
      ord,
      text: `share-${String(ord)}-`.repeat(10),
      partial: false,
      terminal,
      registeredAt: fakeNow,
      returned: false,
      via: 'message',
      messageId
    });
    subject.recoveries.set('rc-pc-job', [
      makePortion(1, 'mid-1'), makePortion(2, 'mid-2'), makePortion(3, 'mid-3')
    ]);
    // 身份不匹配的领取事件：零份额变动（保守——保恢复能力）。
    ctx.emit('agent/inbox/claimed', { agent: { id: owner }, message: { id: 'mid-unknown' } });
    assert.equal(subject.recoveries.get('rc-pc-job').length, 3, '身份不匹配：零份额变动');
    assert.equal(entry.confirmedAt, null, '身份不匹配：不置确认');
    // 同 id 领取（mid-2）：不确认份额、不清在册（送达证据独立——消息身份
    // 只用于退回匹配，不构成确认证据）。
    ctx.emit('agent/inbox/claimed', { agent: { id: owner }, message: { id: 'mid-2' } });
    assert.equal(subject.recoveries.get('rc-pc-job').length, 3,
      '同 id 领取：份额保持在册（领取不确认、不清理）');
    assert.equal(entry.confirmedAt ?? null, null, '领取不置确认标记');
    // 假时钟推进过恢复期限——份额未服务完即到期，序号全部入丢失清单。
    fakeNow += 30 * 60 * 1000 + 1;
    assert.deepEqual(ledger.stageRecovery('rc-pc-job', owner), {
      tier: 3,
      terminal,
      spillPaths: [],
      lost: [1, 2, 3]
    }, '第 3 档：全部份额序号入丢失清单、终态事实随行（不伪造正文）');
  } finally {
    ledger.now = realClock;
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-Y1：恢复请求批满延后在场——async_run 首次等待让出不消费（形状过校验、outputs 无 recovery_line、挂起保持）', async () => {
  // RECOVERY-YIELD-CARRIER（rework5 §3.5）：恢复消费限定等待载体——让出批次
  // 不传 consumeRecovery，挂起的恢复请求跨让出原样保持，延后的份额等下一
  // 等待载体批次自游标续取。让出载体的 outputs schema（additionalProperties:
  // false）没有 recovery_line 键：恢复条目若被让出批次消费，checkedTool 的
  // 形状校验当场拒绝（修前形态＝collectBatch 无条件消费，本锚必红）。装置＝
  // RC-L 的批满延后前置＋T7 真实通道的让出（真实 node 进程寿命远超让出窗口）。
  const rig = await t7Rig();
  try {
    const owner = rig.parent.id;
    const recoveryBody = `HEAD-${'a'.repeat(395)}`; // 400 字符恰用尽首装批预算
    seedTerminalJob(rig.ctx, owner, 'rc-y1-job', { maxResultChars: 400, agentLang: 'en' }, recoveryBody);
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const subject = ledger.subjects.get(owner); // collectBatch 建主体后现读
    assert.ok(first.delivered.length === 1 && first.delivered[0].truncated === false,
      '前置：首装完整交付（批剩余 0、缓冲清空、份额在册）');
    assert.equal(ledger.stageRecovery('rc-y1-job', owner)?.tier, 1, '前置：恢复请求挂起（第 1 档）');
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(second.deferred.includes('rc-y1-job'), '前置：批预算尽整条延后（挂起保持）');
    assert.equal(subject.stagedRecovery?.jobId, 'rc-y1-job', '前置：stagedRecovery 在场');
    subject.batch = null; // 关批（生产＝领取关批）——让出批次自新批装配
    // 就绪条目锚（非空 outputs 形态）：同主体他作业照常随让出批携带，恢复条目不在其中。
    seedTerminalJob(rig.ctx, owner, 'rc-y1-ready', { maxResultChars: 400, agentLang: 'en' }, 'RC-Y1-READY-BODY');
    ledger.jobs.get('rc-y1-ready').readyAt = ledger.now();

    rig.setScript('setTimeout(function(){},2500)');
    const handle = await rig.runTool.execute(
      { command: 'node rc-y1-hold', description: 'rc-y1 yield carrier probe', yield_ms: 20 }, rig.exec()
    );
    assert.equal(handle.status, 'running', '让出路径：窗口内未结算（返回已过 checkedTool 形状校验、无异常抛出）');
    assert.equal((handle.outputs ?? []).length, 1, '让出批恰携带一条就绪条目（无恢复条目混入）');
    assert.equal(handle.outputs[0].job_id, 'rc-y1-ready', '就绪条目＝rc-y1-ready（批次照常装配）');
    assert.ok((handle.outputs ?? []).every((item) => !('recovery_line' in item)),
      '让出 outputs 无 recovery_line 形态（恢复条目不属于让出载体）');
    assert.equal(ledger.subjects.get(owner).stagedRecovery?.jobId, 'rc-y1-job',
      'stagedRecovery 未被让出批次消费（挂起原样保持）');
    // §2.6 装置内关批：生产形态里让出载体结果先经回合收尾（②
    // agent/turn-stopping）或步边界（③ agent/pre-step）之后才发生下一次等待
    // 调用——工具结果不是收件箱消息，证据①不因工具结算触发；恢复切片按新
    // 装置无宿主事件（前面的批置空只服务让出批自身），此处按 RC 系列装置
    // 先例直达置空复现该回合边界（恢复切片按新批全额预算装配，不受让出批
    // 已用份额挤占）。
    subject.batch = null;
    subject.windowEvidence = false;
    // 恢复仍可经等待载体装配（consumeRecovery 显式选择加入）：自游标（份额 1 起点）续取全文。
    const served = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const item = served.delivered.find((one) => one.recovery === true);
    assert.ok(item !== undefined, '恢复条目在等待载体批次装配');
    assert.ok(item.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-y1-job' })),
      '标记行随恢复条目在场');
    assert.equal(item.text, recoveryBody, '切片＝份额全文（游标自起点续取、不因让出错位）');
    assert.equal(ledger.subjects.get(owner).stagedRecovery, null, '等待载体消费后挂起清空');
  } finally {
    ledger.detachJob('rc-y1-job');
    ledger.detachJob('rc-y1-ready');
    await rig.dispose();
  }
});

hostTest('RC-Y2：同形态 async_workflow 让出——恢复请求不被消费；显式零等待（等待载体）自游标装配恢复', async () => {
  // RC-Y1 的编排载体同判据（rework5 §3.5）：lib/workflow.js 让出路径的批次
  // 装配同样不传 consumeRecovery——延后的恢复请求跨让出保持挂起；随后显式
  // 零等待点名（等待载体，RC-C 同款装置）装配「标记行＋份额全文」。
  const rig = await buildRig('rc-y2', []);
  try {
    const owner = rig.parent.id;
    const a = await rig.workflow.execute(
      { ...WF_ARGS, meta: { name: 'at-rc-y2-a', description: 'RC-Y2 recovery source run' } }, rig.exec()
    );
    assert.equal(a.status, 'running', '前置：A 让出（注册表在册运行、账目条目已建）');
    // A 账面定论就绪（R58-n／ECHO-E22 形态：批候选读账面，不走结算链）；条目
    // 预算改窄到 400（RC-P 同款改写）——400 字符正文恰用尽首装批预算。
    const recoveryBody = `HEAD-${'a'.repeat(395)}`;
    const entryA = ledger.jobs.get(a.job_id);
    entryA.terminal = { status: 'completed', exitCode: 0 };
    entryA.buffer = recoveryBody;
    entryA.readyAt = ledger.now();
    entryA.config = { maxResultChars: 400, agentLang: 'en' };
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const subject = ledger.subjects.get(owner); // 现读（A 的首次等待已建主体，此处统一现读）
    assert.ok(first.delivered.length === 1 && first.delivered[0].truncated === false,
      '前置：首装完整交付（批剩余 0、份额在册）');
    assert.equal(ledger.stageRecovery(a.job_id, owner)?.tier, 1, '前置：恢复请求挂起');
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(second.deferred.includes(a.job_id), '前置：批预算尽整条延后（挂起保持）');
    subject.batch = null; // 关批（生产＝领取关批）
    // 就绪条目锚（非空 outputs 形态）：随 B 的让出批携带，恢复条目不在其中。
    seedTerminalJob(rig.ctx, owner, 'rc-y2-ready', { maxResultChars: 400, agentLang: 'en' }, 'RC-Y2-READY-BODY');
    ledger.jobs.get('rc-y2-ready').readyAt = ledger.now();

    const b = await rig.workflow.execute(
      { ...WF_ARGS, meta: { name: 'at-rc-y2-b', description: 'RC-Y2 yield carrier run' } }, rig.exec()
    );
    assert.equal(b.status, 'running', '让出路径（返回已过 checkedTool 形状校验、无异常抛出）');
    assert.equal((b.outputs ?? []).length, 1, '让出批恰携带一条就绪条目（无恢复条目混入）');
    assert.equal(b.outputs[0].job_id, 'rc-y2-ready', '就绪条目＝rc-y2-ready（批次照常装配）');
    assert.ok((b.outputs ?? []).every((item) => !('recovery_line' in item)),
      '让出 outputs 无 recovery_line 形态');
    assert.equal(ledger.subjects.get(owner).stagedRecovery?.jobId, a.job_id,
      'stagedRecovery 未被让出批次消费（挂起原样保持）');

    // 等待载体装配（生产路径）：A 注册表行结算后显式零等待点名 → 标记行＋份额全文。
    // 点名是跨步骤的新调用（§2.6）：B 让出开的批在窗口内保持（同窗份额共享、
    // 余量 383 放不下 400 全文）——先发步边界证据关批，点名批按 A 条目配置开
    // 全额预算（不发证据＝份额按同批余量截断，正是保守合批语义的对照面）。
    rig.finisher(0);
    await sleep(150);
    rig.firePreStep();
    const recovered = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.job_id }] }, rig.exec()
    );
    assert.equal(recovered.status, 'completed', '恢复点名按终态返回');
    assert.ok(String(recovered.output ?? '').includes(t('en', 'delivery.recoveryMarker', { jobId: a.job_id })),
      '恢复标记行经等待载体装配（让出不消费的后果断言）');
    assert.ok(String(recovered.output ?? '').includes(recoveryBody),
      '份额全文自游标续取（切片完整）');
    assert.equal(rig.followups.length, 0, '全程零完成消息（交付都走工具返回载体）');
    assert.equal(rig.injections.length, 0, 'inject 通道零增量');
  } finally {
    ledger.detachJob('rc-y2-ready');
    await rig.dispose();
  }
});

// ── T-ZW-1 实测（真 sessionQuery/sessionStore/persistence/subagent 栈）────
// 设计 §2.1 要求检查窗口 1000 ms 按支持宿主实测确定——本组用真栈量化：
// ① listChildren 热路径（活会话目录投影）与冷路径（落盘日志读取＋投影）单次
// 延迟；② 混合五目标（3 作业＋2 子代理）零等待全程真时钟 ≤1200 ms。
// 离线形态五包缺席自跳过（与 hostTest 同一守卫）。
const tzwGate = await hostTestFor(
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-persistence-jsonl',
  '@deepseek-ai/dsh-session-projection',
  '@deepseek-ai/dsh-session-query',
  '@deepseek-ai/dsh-subagent',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-jobs-local',
  '../lib/wait.js'
);
const sessionMod = await loadOfflineSafe('@deepseek-ai/dsh-session');
const sessionJsonlMod = await loadOfflineSafe('@deepseek-ai/dsh-session-persistence-jsonl');
const sessionProjMod = await loadOfflineSafe('@deepseek-ai/dsh-session-projection');
const sessionQueryMod = await loadOfflineSafe('@deepseek-ai/dsh-session-query');
const subagentMod = await loadOfflineSafe('@deepseek-ai/dsh-subagent');

tzwGate('T-ZW-1 实测：真栈 listChildren 热/冷路径采样＋混合五目标零等待 ≤1200 ms', async () => {
  const SessionStore = sessionMod?.default ?? sessionMod?.SessionStore;
  const jsonlPlugin = sessionJsonlMod?.default ?? sessionJsonlMod;
  const SessionProjectionRegistry = sessionProjMod?.default ?? sessionProjMod?.SessionProjectionRegistry;
  const SessionQueryEngine = sessionQueryMod?.default ?? sessionQueryMod?.SessionQueryEngine;
  const SubagentRuntime = subagentMod?.default ?? subagentMod?.SubagentRuntime;
  const tmp = await mkdtemp(join(tmpdir(), 'tzw1-'));
  let root;
  try {
    // 组合（与 dsh 宿主同一插件序）：sessionStore → jsonl 持久化 → 投影注册表
    // → 查询引擎 → 子代理运行时（inject: workingDirectory/sessions）。
    root = new Context();
    root.provide('workingDirectory', { ensure: async () => tmp });
    await root.plugin(SessionStore);
    await root.plugin(jsonlPlugin, { root: tmp, compression: 'none' });
    await root.plugin(SessionProjectionRegistry);
    await root.plugin(SessionQueryEngine);
    await root.plugin(SubagentRuntime);

    // 语料：N 条 one-shot 目录事件（与宿主 subagent/catalog 事件同形）。
    const N = 2000;
    const buildCorpus = (session) => {
      for (let i = 0; i < N; i += 1) {
        session.append('subagent/catalog', {
          version: 0, childId: `tzw-child-${i}`, childCreatedAt: 1000 + i, mode: 'one-shot'
        });
      }
      return session.snapshotEvents();
    };
    const proto = root.sessions.prepare('tzw-proto', { meta: { cwd: tmp } });
    const seed = buildCorpus(proto);
    const hot = root.sessions.create('tzw-hot', { seed, meta: { cwd: tmp } });
    // 冷语料：四个独立落盘会话（各全量 N 条）——每次观察都是完整的
    // stat→读取→解析→投影路径（不走活会话，不走观察缓存）。
    const persistence = root.sessionPersistence;
    for (let k = 0; k < 4; k += 1) {
      const p = root.sessions.prepare(`tzw-cold-${k}`, { meta: { cwd: tmp } });
      const events = buildCorpus(p);
      const handle = await persistence.create(p.header, { inheritedEventCount: 0 });
      await handle.append(events);
      await handle.close();
    }

    // ① 采样：热路径 20 次（活会话目录投影）、冷路径 4 次（各独立会话）。
    const subagents = root.subagents;
    const hotSamples = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      const children = await subagents.listChildren('tzw-hot');
      hotSamples.push(performance.now() - t0);
      if (i === 0) assert.equal(children.length, N, '热路径目录全量可见');
    }
    const coldSamples = [];
    for (let k = 0; k < 4; k += 1) {
      const t0 = performance.now();
      const children = await subagents.listChildren(`tzw-cold-${k}`);
      coldSamples.push(performance.now() - t0);
      assert.equal(children.length, N, '冷路径目录全量可见');
    }
    const pct = (arr, p) => [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))];
    const hotP50 = pct(hotSamples, 0.5);
    const hotP95 = pct(hotSamples, 0.95);
    const coldMax = Math.max(...coldSamples);
    console.log(`[T-ZW-1] N=${String(N)} hot p50=${hotP50.toFixed(1)}ms p95=${hotP95.toFixed(1)}ms `
      + `cold(max of 4)=${coldMax.toFixed(1)}ms`);
    assert.ok(hotP95 < 100, `热路径 p95 <100 ms（实得 ${hotP95.toFixed(1)} ms）`);
    assert.ok(coldMax < 800, `冷路径单次 <800 ms（实得 ${coldMax.toFixed(1)} ms）`);

    // ② 混合五目标零等待全程真时钟：listChildren 桥到真引擎（主体＝热会话，
    // 2000 子目录在场），3 个作业目标走真注册表清单。
    resetDeliveryLedger();
    const rig = await buildRig('tzw1', [], {
      jobsList: () => [
        { id: 'tzw-job-1', status: 'running' },
        { id: 'tzw-job-2', status: 'running' },
        { id: 'tzw-job-3', status: 'running' }
      ],
      jobsRead: async () => ({ chunks: [] }),
      listChildren: (parentId, signal) => root.subagents.listChildren(parentId, signal)
    });
    try {
      rig.parent.id = 'tzw-hot'; // 主体＝热会话：共享目录屏障命中真引擎全量目录
      const started = Date.now();
      const outcome = await rig.waiter.execute({
        wait_ms: 0,
        targets: [
          { kind: 'job', id: 'tzw-job-1' },
          { kind: 'job', id: 'tzw-job-2' },
          { kind: 'job', id: 'tzw-job-3' },
          { kind: 'agent', id: 'tzw-child-100' },
          { kind: 'agent', id: 'tzw-child-200' }
        ]
      }, rig.exec());
      const wall = Date.now() - started;
      assert.ok((outcome.targets ?? []).length === 5, '五目标已证状态齐备');
      assert.ok(['running', 'settled'].includes(outcome.status),
        `真栈目标可判（实得 ${String(outcome.status)}）`);
      assert.ok(wall <= 1200,
        `混合五目标零等待全程 ≤1200 ms（实得 ${String(wall)} ms）`);
    } finally {
      await rig.dispose();
    }
  } finally {
    try { if (root !== undefined) await root.dispose(); } catch { /* 采样后清理不放大 */ }
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

// ── 首等直付副本与恢复回滚隔离（含恰一次失败形态、出口中止登记现查） ──────

hostTest('RC-I：首等直付登记恢复副本——改写取消后可恢复（IMPL-M1 修前红）', async () => {
  // 缺陷形态（无副本）：noteFirstWaitEnded('delivered') 不调用 #registerRecovery
  //——直付被宿主改写取消后 deliveredFact 已置位、阻断完成消息与批次重投，显式
  // 零等待只能得到第 3 档「副本已过期」。正确形态按设计 §3.2 判据表第一行登记
  //（首等直付与等待返回同列载体），本用例三断言在无副本形态下全红。
  const rig = await buildRig('rc-i');
  ledger.attachClaimedListener(rig.ctx);
  try {
    const controller = new AbortController();
    const pending = rig.workflow.execute(WF_ARGS, { agent: rig.parent, signal: controller.signal });
    rig.finisher();
    const direct = await pending;
    assert.equal(direct.status, 'completed', '前置：首等内直接交付');
    const jobId = rig.ctx.jobs.list(rig.parent.id)
      .find((j) => j.status === 'completed' && j.kind === 'async-workflow').id;
    const subject = ledger.subjects.get(rig.parent.id);
    const copy = (subject.recoveries.get(jobId) ?? [])[0];
    assert.ok(copy !== undefined, '首等直付登记恢复份额（修前：无副本＝红）');
    assert.equal(copy.via, 'firstwait', '份额载体＝判据表第一行（firstwait）');
    assert.ok(copy.text.includes('AT_FINAL_PAYLOAD'), '份额记本次直付文本');
    // 改写取消窗口：装配后、回合收尾前中止——退回不确认（M1 豁免）。
    controller.abort();
    rig.ctx.emit('agent/turn-stopping', { agent: { id: rig.parent.id } });
    const returnedCopies = subject.recoveries.get(jobId) ?? [];
    assert.equal(returnedCopies.length, 1, '退回份额保持未确认（修前：无副本可退＝红）');
    assert.equal(returnedCopies[0].returned, true, '中止复检置 returned（不确认）');
    // 恢复出口：显式零等待点名 → 第 1 档（标记行＋副本正文重发）。
    const recovered = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    assert.equal(recovered.status, 'completed', '恢复点名按终态返回');
    assert.ok(String(recovered.output ?? '').includes('AT_FINAL_PAYLOAD'),
      '副本正文随恢复重发（修前：第 3 档空正文＝红）');
    assert.match(String(recovered.output ?? ''), /recovery copy|恢复副本/,
      '重发带恢复标记行（与首次交付可区分）');
    assert.equal(rig.followups.length, 0, '恢复不产生完成消息');
    assert.equal(rig.injections.length, 0, '恢复不产生注入');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-J：出口中止的登记现查——装配时信号已中止即置 returned（minor ⑤，修前红）', async () => {
  // 残余窗口（评审 minor ⑤）：装配后、回合收尾前中止＋同回合续段再装配——无
  // 登记现查时新装配不带标记，份额级退回判据漏保护该份额。修后 #registerRecovery
  // 在登记时现查 signal.aborted，中止窗口内的装配直接带 returned 落册。
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-j-owner-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 500, agentLang: 'en' }, 'rc-j-job', owner);
    const entry = ledger.jobs.get('rc-j-job');
    entry.terminal = { status: 'completed', exitCode: 0 };
    entry.buffer = `HEAD-${'a'.repeat(350)}TAIL-${'b'.repeat(350)}`;
    const carrier1 = new AbortController();
    // 首次装配（信号未中止）：份额 1 不带标记。
    ledger.collectBatch(owner, { lang: 'en', carrierSignal: carrier1.signal });
    const subject = ledger.subjects.get(owner);
    const firstCopy = (subject.recoveries.get('rc-j-job') ?? [])[0];
    assert.ok(firstCopy !== undefined && firstCopy.returned === false, '前置：首装份额未标记');
    subject.batch = null;
    // 中止发生在两次装配之间：第二次装配在改写取消窗口内——登记现查必须置
    // returned（修前：份额 2.returned === false＝红）。两载体各持独立信号：
    // 份额 1 的信号保持未中止（回合收尾按未中止确认），份额 2 现查即退回。
    const carrier2 = new AbortController();
    carrier2.abort();
    entry.buffer = `CONT-${'c'.repeat(300)}`;
    ledger.collectBatch(owner, { lang: 'en', carrierSignal: carrier2.signal });
    const copies = subject.recoveries.get('rc-j-job') ?? [];
    assert.equal(copies.length, 2, '两份额并存（中止窗口内的装配同样登记）');
    assert.equal(copies[1]?.returned, true,
      '中止窗口内的装配直接带 returned 落册（登记现查）');
    // M1：回合收尾不确认未标记份额（§2.6 送达证据独立）——份额 1 保持在册；
    // 带标记份额免疫一切确认信号（仍可恢复）。
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    const rest = ledger.subjects.get(owner).recoveries.get('rc-j-job') ?? [];
    assert.equal(rest.length, 2, '收尾不确认、不清除：两份额均在册');
    assert.equal(rest[0]?.returned, false, '份额 1 保持未退回（其载体信号未中止）');
    assert.equal(rest[1]?.returned, true, '带标记份额保持退回（仍可恢复）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-K：恢复条目回滚＝游标回退——undoClaim 不写作业缓冲、不清交付事实（minor ①）', async () => {
  // 修前形态：出口异常把恢复条目当普通条目回滚——original 回写 buffer、
  // deliveredFact 清位，后续批次把标记行再当作业正文投一次。份额模型下恢复
  // 条目的回滚＝恢复游标回退到装配前位置（载体构造失败时切片自游标重发），
  // 不写作业缓冲、不置认领、不重置已交付事实、不登记新份额。
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-k-owner-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 4000, agentLang: 'en' }, 'rc-k-job', owner);
    const entry = ledger.jobs.get('rc-k-job');
    entry.terminal = { status: 'completed', exitCode: 0 };
    entry.buffer = 'RC-K-BODY-唯一正文';
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }); // 首装：deliveredFact 置位＋份额登记
    assert.notEqual(entry.deliveredFact, null, '前置：已交付事实在册');
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    // 恢复出口装配（第 1 档）：stagedRecovery → collectBatch 产出 recovery 条目。
    assert.equal(ledger.stageRecovery('rc-k-job', owner)?.tier, 1, '前置：第 1 档可恢复');
    const { delivered } = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const recoveryItem = delivered.find((item) => item.recovery === true);
    assert.ok(recoveryItem !== undefined, '前置：恢复条目在批');
    assert.equal(recoveryItem.text, 'RC-K-BODY-唯一正文', '条目正文＝切片（标记行不入正文）');
    assert.ok(recoveryItem.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-k-job' })),
      '恢复头带标记行');
    const stream = subject.recoveryStreams.get('rc-k-job');
    assert.equal(stream?.offset, 'RC-K-BODY-唯一正文'.length, '前置：游标推进到切片末尾');
    // 出口异常路径的回滚凭据携带恢复条目——游标回退，不破坏任何账面状态。
    ledger.undoClaim(owner, delivered);
    assert.notEqual(ledger.jobs.get('rc-k-job').deliveredFact, null,
      '恢复回滚不清已交付事实（修前：清位＝红）');
    assert.equal(ledger.jobs.get('rc-k-job').buffer, '',
      '不回写作业缓冲（修前：original 回写＝红）');
    const rolled = subject.recoveryStreams.get('rc-k-job');
    assert.equal(rolled?.ord, 1, '回滚后游标仍在份额 1');
    assert.equal(rolled?.offset, 0, '游标回退到装配前位置（切片自起点重发）');
    assert.ok((subject.recoveries.get('rc-k-job') ?? []).length === 1,
      '份额本体不受回滚影响（仍可再次恢复）');
    // 重取：再次挂起＋装配 → 同区间切片重发（载体构造失败不丢份额）。
    subject.batch = null;
    assert.equal(ledger.stageRecovery('rc-k-job', owner)?.tier, 1, '回退后第 1 档仍可恢复');
    const next = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const again = next.delivered.find((item) => item.recovery === true);
    assert.equal(again?.text, 'RC-K-BODY-唯一正文', '同区间切片重发（游标回退即送达保护）');
    // 回合收尾不确认份额（§2.6 送达证据独立）：份额保持在册、后续点名仍按
    // 第 1 档自游标续取；批次不再按普通条目投该作业（已交付事实阻断——修前：
    // 标记行当正文再投＝红）。
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    assert.ok((subject.recoveries.get('rc-k-job') ?? []).length === 1, '定案不发生：份额保持在册');
    assert.equal(ledger.stageRecovery('rc-k-job', owner)?.tier, 1, '收尾后仍第 1 档（可恢复）');
    subject.batch = null;
    const later = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.equal(later.delivered.filter((item) => item.job_id === 'rc-k-job' && item.recovery !== true).length, 0,
      '后续批次不再按普通条目投该作业');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('ZW-E：零等待清单失败形态同样恰一次——入口失败后出口对账不再补查（minor ②，修前红）', async () => {
  // 修前形态：入口 jobs.list 抛错后 sharedRows 留空，batchOutcome 把 undefined
  // 当「未提供」传给对账发现再次现查——失败形态恰两次。修后空集哨兵关闭补查。
  const rig = await buildRig('zw-e', []);
  try {
    let listCalls = 0;
    rig.ctx.jobs.list = () => {
      listCalls += 1;
      throw new Error('zw-e: listing unavailable');
    };
    const outcome = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.equal(outcome.status, 'budget', '无目标零等待主出口形态');
    assert.equal(listCalls, 1,
      `清单失败形态恰一次 jobs.list（修前：出口对账补查＝2 次；实得 ${String(listCalls)}）`);
  } finally {
    await rig.dispose();
  }
});

// ── 返修轮 minor ③：设计 §5.2 真实装置系列（T-FD-1／T-RC-1／T-MIX-1）───────

hostTest('T-FD-1 真实注册表：外来作业静默结算→发现交付，一次性 result 只消费一次（设计 §5.2）', async () => {
  const rig = await buildRig('t-fd-1', [], { pollIntervalMs: 100 });
  try {
    // 真注册表注册外来作业（非本包工具创建；owner＝本主体会话 id，注册表与清单
    // 全真——FD-C 的受控 jobsList/jobsRead 替身在此不用）。生产者持有 done，
    // 静默结算＝resolve 完成 outcome，不经任何本包通知路径。
    let settleForeign;
    const done = new Promise((resolve) => { settleForeign = resolve; });
    const foreignId = rig.ctx.jobs.start({
      kind: 'external-tool',
      label: 'T-FD-1 foreign',
      owner: rig.parent.id,
      run: (job) => {
        job.append('T-FD-1-STDOUT');
        return {
          cancel() { settleForeign({ status: 'killed' }); },
          done
        };
      }
    });
    // 定向零等待观察：存在证据入账（terminal 空）。
    const observe = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: foreignId }] }, rig.exec()
    );
    assert.equal(observe.status, 'running', '前置：外来作业运行中');
    const observedOut = (observe.outputs ?? []).find((item) => item.job_id === foreignId);
    assert.ok(String(observedOut?.text ?? '').includes('T-FD-1-STDOUT'),
      '前置：ring 增量经运行中观察交付（消费式游标推进，恰一次）');
    // 静默结算（一次性 result 在注册表侧就位）。
    settleForeign({ status: 'completed', result: 'T-FD-1-FINAL' });
    await sleep(30);
    // 无目标正等待：入口/周期复查无工作 → 对账发现 → 正文随批交付。
    const outcome = await rig.waiter.execute({ wait_ms: 900 }, rig.exec());
    const row = (outcome.delivered ?? []).find((item) => item.job_id === foreignId);
    assert.ok(row !== undefined, '对账发现交付外来终态条目');
    const out = outcome.outputs.find((item) => item.job_id === foreignId);
    assert.ok(String(out?.text ?? '').includes('T-FD-1-FINAL'),
      '一次性 result 并入正文（ring 增量已在观察时消费，不重复）');
    assert.ok(!String(out?.text ?? '').includes('T-FD-1-STDOUT'),
      '已消费的 ring 增量不重复出现（消费式游标恰一次）');
    // 一次性通道只消费一次：注册表裸读不再有 result。
    const rawNext = rig.ctx.jobs.read(foreignId, rig.parent.id);
    assert.equal(rawNext.result, undefined, '一次性 result 已被对账读取消费');
    assert.equal(rig.followups.length, 0, '本包活等待在场：无完成消息');
    assert.equal(rig.injections.length, 0, 'inject 通道同样为零');
    assert.notEqual(ledger.jobs.get(foreignId)?.deliveredFact, null, '已交付事实在册');
  } finally {
    await rig.dispose();
  }
});

// ── PJ 系列（ACCEPT-PUBLIC-JOB-01，设计 §2.6「宿主所有权与交付分账」）────────
// 无主公开作业按「主体×作业」分册：第二主体经自身可见性证实后建自己的分册
//（自己的预算/游标/份额），不再被「属他会话」拒绝；有主作业单条记录，可见性
// 拒绝统一走目标解析查无口径（error.foreignJob 词典键删除）；宿主一次性
// result 与读取游标全局唯一——第二主体只得此后增量。

hostTest('PJ-1：无主公开作业分册——第二主体不拒、各自条目独立；一次性 result 全局唯一', async () => {
  resetDeliveryLedger();
  // 受控宿主形：清单对任意 caller 都给同一无主行；读取一次性 result 只随首次
  // 终态读取交付（与 dsh-jobs-local 契约同形），此后只剩增量。
  let resultServed = false;
  const ctx = {
    jobs: {
      list: () => [{ id: 'pub-1', status: 'completed', exitCode: 0 }],
      read: async () => (resultServed
        ? { chunks: [] }
        : (resultServed = true, { chunks: [{ channel: 'stdout', text: 'PUBLIC-BODY' }], result: 'PUBLIC-RESULT' }))
    }
  };
  const config = Object.freeze({ maxResultChars: 100, agentLang: 'en' });
  const row = { id: 'pub-1', status: 'completed', exitCode: 0, owner: undefined };
  const first = new JobTarget({ ctx, config, jobId: 'pub-1', owner: 'pj-s1', t, lang: 'en' });
  const second = new JobTarget({ ctx, config, jobId: 'pub-1', owner: 'pj-s2', t, lang: 'en' });
  assert.equal(first.snapshot().state, 'found', '前置：主体一可见');
  // 第二主体等待同一无主作业：不再被「属他会话」拒绝（修前 error.foreignJob
  // 必红），各自建分册条目。
  first.ensureRegistered(row);
  second.ensureRegistered(row);
  const e1 = ledger.entryFor('pub-1', 'pj-s1');
  const e2 = ledger.entryFor('pub-1', 'pj-s2');
  assert.ok(e1 !== undefined && e2 !== undefined, '两主体各有一条目（分册不拒）');
  assert.notEqual(e1, e2, '分册条目互异（预算/游标/份额按主体维护）');
  assert.equal(ledger.jobs.get('pub-1'), undefined, '无主作业不占裸键（有主命名空间不受污染）');
  // 一次性 result 全局唯一：主体一首次终态读取拿全量；主体二只剩「此后增量」
  //——无新内容，终态照常交付、正文为空（不为空输出伪造或重复旧正文）。
  const r1 = await first.readSettled(row);
  assert.equal(r1.text, 'PUBLIC-BODY\nPUBLIC-RESULT', '主体一：正文＋一次性 result 并入缓冲（前置）');
  const r2 = await second.readSettled(row);
  assert.equal(r2.terminal.status, 'completed', '主体二：终态事实照常');
  assert.equal(r2.text, '', '主体二：一次性 result 已被主体一消费——只得此后增量（此处为空）');
  // 幂等：同主体重复 ensureRegistered 不重复建册。
  second.ensureRegistered(row);
  assert.equal(ledger.entryFor('pub-1', 'pj-s2'), e2, '幂等入账（同主体不重复建册）');
});

hostTest('PJ-2：有主作业可见性拒绝走查无口径——error.foreignJob 词典键绝迹', async () => {
  resetDeliveryLedger();
  // 他主有主行（owner 字段在场且非本主体）：ensureRegistered 按查无口径拒绝
  //（与入口校验同词 error.unknownJob——宿主 jobs.list(caller) 过滤后正常不可见，
  // 此为防御路径的口径统一）。
  const ctx = {
    jobs: {
      list: () => [{ id: 'own-9', status: 'running', owner: 'pj-owner-9' }],
      read: async () => ({ chunks: [] })
    }
  };
  const config = Object.freeze({ maxResultChars: 100, agentLang: 'en' });
  const target = new JobTarget({ ctx, config, jobId: 'own-9', owner: 'pj-s1', t, lang: 'en' });
  assert.throws(() => target.ensureRegistered({ id: 'own-9', status: 'running', owner: 'pj-owner-9' }),
    /unknown job "own-9"/, '他主有主条目按查无口径拒绝（修前为 foreignJob 文案）');
  assert.equal(ledger.entryFor('own-9', 'pj-s1'), undefined, '拒绝零落账');
  // 词典键删除锚：两语的 error.foreignJob 都不再注册（t 的缺键形态＝抛错）。
  assert.throws(() => t('en', 'error.foreignJob'), /missing text key/, 'en 档 error.foreignJob 已删除');
  assert.throws(() => t('zh', 'error.foreignJob'), /missing text key/, 'zh 档 error.foreignJob 已删除');
});

hostTest('PJ-BEAT：无主外来作业保活链结算读取——终态释放即投递正文，无需再等（SOL-REQ-01／PUBLIC-JOB-01）', async () => {
  // #beat 终态分支的结算读取必须携带 entry.owner：无主外来作业按分册键
  //（jobId\0owner，PUBLIC-JOB-01）入账，裸键解析查无即静默 return——宿主通知
  // 又已被在册 waiter 抑制，漏传 owner 会让正文在无任何等待调用时永不可达
  //（修前形态）。装置＝PJ-1 同款受控宿主形（ctx.jobs 替身）＋真实挂链：
  // observeForeignJob(unowned) 挂保活链，驱动 jobs.wait 以终态视图释放。
  resetDeliveryLedger();
  const owner = `pj-beat-owner-${rcSuffix()}`;
  const injects = [];
  const agent = { id: owner, inject: (message) => { injects.push(message); } }; // 无 status 字段 → 忙时注入通道
  let settleWait = null;
  const rowCtx = {
    jobs: {
      wait: (jobId, ms, ownerArg, signal) => new Promise((resolve) => { settleWait = resolve; }),
      read: async () => ({ chunks: [{ channel: 'stdout', text: 'PJ-BEAT-BODY-唯一正文' }] }),
      list: () => []
    },
    get: (name) => (name === 'agents' ? { get: (id) => (id === owner ? agent : undefined) } : undefined),
    emit() {}
  };
  try {
    const entry = ledger.observeForeignJob(rowCtx, { maxResultChars: 1000, agentLang: 'en' },
      'pj-beat-job', owner, { unowned: true });
    assert.ok(entry !== null, '前置：无主外来作业入账并挂保活链');
    assert.equal(ledger.jobs.get('pj-beat-job'), undefined, '前置：分册键入账——裸键查无（PUBLIC-JOB-01）');
    // 保活窗口以终态视图释放（宿主 jobs.wait 的结算 resolve）：链释放路径就地
    // 定论读取并投递——全程零 async_wait 调用。
    settleWait({ status: 'completed', exitCode: 0 });
    await sleep(80); // 链释放→结算读取→无活等待投递（微任务＋一次异步读取）
    assert.equal(injects.length, 1,
      '完成消息恰一条（修前：裸键解析查无→静默 return＝无任何载体＝红）');
    assert.ok(JSON.stringify(injects[0]).includes('PJ-BEAT-BODY-唯一正文'), '完成消息携带正文（正文可达）');
    assert.equal(entry.terminal?.status, 'completed', '终态事实入账（分册条目定论）');
    assert.equal(entry.chain, null, '链已释放（终态停窗）');
  } finally {
    ledger.disposeRow(rowCtx); // 行卸载收尾（末行 → 整体复位）
  }
});

hostTest('PJ-DISPOSEROW：无主分册条目行卸载——恢复四表按裸 id 清，主体按活等待保留后无残留（PUBLIC-JOB-01）', async () => {
  // 行卸载的份额级清理键＝条目裸 id（恢复映射的登记键）——无主分册条目的
  // 账本 Map 键带 U+0000 主体后缀，与恢复映射键不同源（PUBLIC-JOB-01 分册）；
  // 按账本 Map 键删四表会整体漏清（修前形态）。装置：活等待保留主体（使残留
  // 可观察），份额经真实增量装配登记，流记录／丢失清单／序号计数／挂起恢复
  // 请求直接置位主体记录（RC-U 合成份额同款直驱面）。
  resetDeliveryLedger();
  const ctx = new Context();
  const keepRow = new Context(); // 次行在场：被测行卸载不触发末行整体释放（disposeAll）
  ledger.registerRow(ctx);
  ledger.registerRow(keepRow);
  const owner = `pj-dr-owner-${rcSuffix()}`;
  const hold = ledger.claimWait(owner); // 主体保留凭据（activeWaits 在场）
  try {
    const entry = ledger.ensureForeignJob(ctx, { maxResultChars: 1000, agentLang: 'en' },
      'pj-dr-job', owner, { unowned: true });
    assert.ok(entry !== null, '前置：无主外来作业分册入账');
    entry.buffer = 'pj-dr-body';
    const increment = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    assert.equal(increment.delivered.length, 1, '前置：增量入批登记恢复份额（键＝裸 id）');
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    subject.recoveryStreams.set('pj-dr-job', { ord: 1, offset: 3, advances: [] });
    subject.lostPortions.set('pj-dr-job', [1]);
    subject.recoverySeqs.set('pj-dr-job', 1);
    subject.stagedRecovery = { jobId: 'pj-dr-job' };
    assert.ok(subject.recoveries.has('pj-dr-job'), '前置：份额在册');
    ledger.disposeRow(ctx);
    assert.equal(ledger.entryFor('pj-dr-job', owner), undefined,
      '分册条目本身随行撤销（detachJob 按账本 Map 键删除，不残留条目）');
    const after = ledger.subjects.get(owner);
    assert.ok(after !== undefined, '主体保留（活等待在场，行卸载不清消费状态）');
    assert.equal(after.recoveries.has('pj-dr-job'), false, '份额表无 J 残留（修前：按账本 Map 键删→漏清＝红）');
    assert.equal(after.recoveryStreams.has('pj-dr-job'), false, '流记录表无 J 残留');
    assert.equal(after.lostPortions.has('pj-dr-job'), false, '丢失清单无 J 残留');
    assert.equal(after.recoverySeqs.has('pj-dr-job'), false, '序号计数无 J 残留');
    assert.equal(after.stagedRecovery, null, '挂起恢复请求同清');
  } finally {
    await ledger.releaseWait(hold, owner);
    ledger.disposeRow(keepRow); // 撤次行 → 末行 → 整体复位
  }
});

hostTest('DR-KEEP-CREATION：行卸载主体保留条件含在途创建认领——认领在册不删，认领释放后末行卸载可删（ACCEPT-BATCH-01）', async () => {
  // 卸载窄窗防御锚：主体仅剩一项在途创建认领（无作业无活等待无待投递）时
  // disposeRow 不得删主体——认领的正规出口随后还要复用该主体的批与占位，
  // 删后并行重建主体会开新批取全额预算（准备期窗口要防的双份预算形态，
  // ACCEPT-BATCH-01）；判据与 #deliverIfNoWait/closeBatchIfNoWait 同口径。
  // 修前判据缺 inFlightCreations（修前形态＝卸载即删主体＝红）。
  resetDeliveryLedger();
  const ctx = new Context();
  const keepRow = new Context(); // 次行在场：被测行卸载不触发末行整体释放（disposeAll）
  ledger.registerRow(ctx);
  ledger.registerRow(keepRow);
  const owner = `dr-kc-owner-${rcSuffix()}`;
  try {
    const entry = ledger.ensureForeignJob(ctx, { maxResultChars: 1000, agentLang: 'en' },
      'dr-kc-job', owner);
    assert.ok(entry !== null, '前置：主体条目入账（使 owner 进入行撤销清单）');
    const creation = ledger.claimCreation(owner, 'run');
    const subject = ledger.subjects.get(owner);
    assert.ok(subject !== undefined && subject.inFlightCreations.size === 1,
      '前置：在途创建认领在册（无活等待无待投递）');
    ledger.disposeRow(ctx);
    assert.ok(ledger.subjects.get(owner) !== undefined,
      '认领在册：主体保留（修前：判据缺在途创建→卸载即删＝红）');
    assert.equal(ledger.entryFor('dr-kc-job', owner), undefined, '条目随行撤销（detachJob）');
    // 认领正规出口（releaseCreation）：不删主体（批与占位由行卸载/末行释放统一收）。
    await ledger.releaseCreation(creation, owner);
    assert.ok(ledger.subjects.get(owner) !== undefined,
      '认领释放不删主体（releaseCreation 只复查＋关批）');
    // 认领已释放且主体再无任何成员：末行卸载走主体删除分支＋整体释放。
    const keepEntry = ledger.ensureForeignJob(keepRow, { maxResultChars: 1000, agentLang: 'en' },
      'dr-kc-keep', owner);
    assert.ok(keepEntry !== null, '前置：末行挂同主体条目（进入末行撤销清单）');
    ledger.disposeRow(keepRow);
    assert.equal(ledger.subjects.get(owner), undefined,
      '认领已释放且无其他成员：末行卸载删除主体（整体释放路径覆盖）');
  } finally {
    ledger.disposeRow(ctx);
    ledger.disposeRow(keepRow); // finally 双行重复撤销 → 末行 → 整体复位
  }
});

// T-RC-1（真 agent-loop 装置，设计 §5.2）：真 AgentLoop 插件装载（注册真 inbox
// 投影）＋真会话栈；ReactLoopInbox 类本身在 rc.2–rc.5 均未导出（已核两树
// export 列表），驱动入口按源码同形调用复刻——持久 splice 事件与
// rc.2 dsh-agent-loop lib/index.js L196-206（mutate：append＋逐条 emit）与
// L103-111（claim：纯删除 splice＋逐条 emit）逐字同形；事件载荷按
// dsh-agent runtime-types.d.ts L277-291/L387-391 的类型契约（claimed＝
// {agent, message, turn}、discarded＝{agent, message}、turn-stopping＝
// {agent, turn, signal}——agent 由宿主 scope-dispatch 层注入）。
const trcGate = await hostTestFor(
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-persistence-jsonl',
  '@deepseek-ai/dsh-session-projection',
  '@deepseek-ai/dsh-agent-loop',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-jobs-local',
  '../lib/wait.js'
);
const agentLoopMod = await loadOfflineSafe('@deepseek-ai/dsh-agent-loop');

trcGate('T-RC-1 真 agent-loop 装置：真投影折叠＋真实事件时序驱动确认与退回（设计 §5.2）', async () => {
  const AgentLoop = agentLoopMod?.default ?? agentLoopMod?.AgentLoop;
  const SessionStore = sessionMod?.default ?? sessionMod?.SessionStore;
  const jsonlPlugin = sessionJsonlMod?.default ?? sessionJsonlMod;
  const SessionProjectionRegistry = sessionProjMod?.default ?? sessionProjMod?.SessionProjectionRegistry;
  const tmp = await mkdtemp(join(tmpdir(), 'trc1-'));
  let root;
  try {
    // ① 组合：sessionStore → jsonl → 投影注册表 → 真 AgentLoop（其声明的注入
    // llm/tools/systemPrompt/agents 以最小占位满足装载——本装置只消费它注册
    // 的 inbox/turnBoundary 真投影与事件契约，不跑回合）。
    root = new Context();
    root.provide('workingDirectory', { ensure: async () => tmp });
    await root.plugin(SessionStore);
    await root.plugin(jsonlPlugin, { root: tmp, compression: 'none' });
    await root.plugin(SessionProjectionRegistry);
    root.provide('llm', {});
    root.provide('tools', {});
    root.provide('systemPrompt', { variable: () => () => {} });
    root.provide('agents', { setFactory() {}, get() { return undefined; } });
    await root.plugin(AgentLoop, { agents: [], maxParallelToolCalls: 1 });
    const session = root.sessions.create('trc1-hot', { seed: [], meta: { cwd: tmp } });
    // 真 inbox 投影由真插件注册（非测试自带替身）；初始空态。
    assert.deepEqual(root.sessionProjections.stateOf(session, 'inbox'),
      { 'next-turn': [], 'next-step': [] }, '真 inbox 投影在场');
    assert.ok(root.sessionProjections.stateOf(session, 'turnBoundary') !== undefined,
      '真 turnBoundary 投影在场');

    // ② 真折叠：与 ReactLoopInbox.mutate 同形的持久 splice（insert）。
    const notice = { id: 'trc1-m1', kind: 'notice', source: { kind: 'async-tools-job-result' } };
    session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [notice] });
    assert.equal(root.sessionProjections.stateOf(session, 'inbox')['next-step'].length, 1,
      '插入经真投影折叠可见');
    // 真折叠校验：重复 MessageId 被拒（真折叠的重复 id 守卫，非替身模拟）——
    // 在独立会话上验证，污染不波及主会话流（投影拒绝可发生在 append 折叠或
    // stateOf 重放，两处都在本断言的执行块内）。
    const dupSession = root.sessions.create('trc1-dup', { seed: [], meta: { cwd: tmp } });
    root.sessionProjections.stateOf(dupSession, 'inbox');
    dupSession.append('agent/inbox/spliced',
      { target: 'next-step', start: 0, inserted: [{ id: 'trc1-dup-m1', kind: 'notice' }] });
    assert.throws(() => {
      dupSession.append('agent/inbox/spliced',
        { target: 'next-step', start: 1, inserted: [{ id: 'trc1-dup-m1', kind: 'notice' }] });
      root.sessionProjections.stateOf(dupSession, 'inbox');
    }, /invalid persisted inbox splice|already pending/, '重复 MessageId 由真投影拒绝');

    // ③ 账本接线：三个编排 run——run0＝等待载体副本（真 wait 流程装配），
    // run1＝消息载体副本（接受点登记→领取确认），run2＝消息载体副本（退回）。
    resetDeliveryLedger();
    const rig = await buildRig('t-rc-1');
    ledger.attachClaimedListener(root); // 账本监听挂到真树：真事件直接驱动确认
    try {
      rig.parent.id = 'trc1-hot'; // 主体＝真会话（事件载荷 agent.id 与账本主体同 id）
      const wfArgs = (n) => ({ ...WF_ARGS, meta: { ...WF_ARGS.meta, name: `trc1-wf-${n}` } });
      const handles = [];
      for (let n = 0; n < 3; n += 1) {
        handles.push(await rig.workflow.execute(wfArgs(n), rig.exec()));
        assert.equal(handles[n].status, 'running', `前置：编排 ${n} 让出`);
      }
      const hold = ledger.claimWait('trc1-hot'); // 压住完成消息路径：正文留给等待载体
      rig.finisher(0);
      await sleep(150); // armed 链节拍消费 result 入缓冲（活等待在场，不投消息）
      const controller = new AbortController();
      const waitOut = await rig.waiter.execute(
        { wait_ms: 0 }, { agent: rig.parent, signal: controller.signal }
      );
      assert.ok((waitOut.delivered ?? []).length === 1, '前置：等待载体装配条目');
      const wfJobId = waitOut.delivered[0].job_id;

      // ④ turn-stopping：真会话日志在回合收尾信号前已含 tool/result（生产顺序＝
      // 先 append 后 emit，rc.2 dsh-agent-loop 的程序序；真实回执带 surfaceOp 标记
      // ——dsh-session 对 surface-eligible 事件强制要求）——收尾事件到达时份额
      // 不确认（§2.6 送达证据独立）：等待载体副本保持在册、确认标记不置。
      session.append('tool/result', { callId: 'trc1-call', output: 'trc1-ok' },
        { surfaceOp: 'append' });
      assert.ok(session.snapshotEvents().some((event) => event.type === 'tool/result'),
        '前置：tool/result 已持久提交（真会话日志在场）');
      root.emit('agent/turn-stopping',
        { agent: { id: 'trc1-hot' }, turn: 1, signal: new AbortController().signal });
      assert.equal((ledger.subjects.get('trc1-hot').recoveries.get(wfJobId) ?? []).length, 1,
        '回合收尾不确认等待载体副本（送达证据独立）——份额保持在册');
      assert.equal(ledger.jobs.get(wfJobId)?.confirmedAt ?? null, null,
        '条目不确认（收尾只是窗口/清理观察）');

      // ⑤ 完成消息载体（领取不确认）：无活等待后 run1 结算 → inject 接受＝副本
      // 登记 → 完成消息插入真收件箱（append 同形）→ claim（纯删除 splice＋逐条
      // claimed emit）→ 领取不确认份额（§2.6 送达证据独立），副本保持在册。
      await ledger.releaseWait(hold, 'trc1-hot');
      rig.finisher(1);
      await sleep(150);
      assert.equal(rig.injections.length, 1, '前置：完成消息经 inject 接受（宿主接受点）');
      const msgCopies = () => [...ledger.subjects.get('trc1-hot').recoveries.entries()]
        .flatMap(([jobId, portions]) => portions
          .filter((copy) => copy.via === 'message')
          .map((copy) => [jobId, copy]));
      assert.equal(msgCopies().length, 1, '前置：消息载体副本在接受点登记');
      const msgJobId = msgCopies()[0][0];
      session.append('agent/inbox/spliced', {
        target: 'next-step', start: 0, inserted: [{ id: rig.injections[0].id, kind: 'notice' }]
      });
      session.append('agent/inbox/spliced',
        { target: 'next-step', start: 0, removedCount: 1, inserted: [] });
      root.emit('agent/inbox/claimed',
        { agent: { id: 'trc1-hot' }, message: { id: rig.injections[0].id }, turn: 2 });
      assert.equal(ledger.jobs.get(msgJobId)?.confirmedAt ?? null, null,
        '领取事件不确认消息载体副本（送达证据独立）');
      assert.equal((ledger.subjects.get('trc1-hot').recoveries.get(msgJobId) ?? []).length, 1,
        '副本保持在册（未确认，可恢复）');

      // ⑥ 退回（取消待处理输入）：run2 结算 → 第二条完成消息（副本 #2）→
      // remove 语义＝outcome:'canceled' 的持久 splice＋逐条 discarded emit
      //（源码 L195-205 同形）→ 副本置 returned、保持未确认。
      rig.finisher(2);
      await sleep(150);
      assert.equal(rig.injections.length, 2, '前置：第二条完成消息接受');
      const dropPair = msgCopies().find(([, copy]) => copy.messageId === rig.injections[1].id);
      assert.ok(dropPair !== undefined, '前置：第二份消息副本在册（按 messageId 定位）');
      const dropJobId = dropPair[0];
      session.append('agent/inbox/spliced', {
        target: 'next-step', start: 0, inserted: [{ id: rig.injections[1].id, kind: 'notice' }]
      });
      session.append('agent/inbox/spliced',
        { target: 'next-step', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' });
      root.emit('agent/inbox/discarded',
        { agent: { id: 'trc1-hot' }, message: { id: rig.injections[1].id } });
      assert.equal((ledger.subjects.get('trc1-hot').recoveries.get(dropJobId) ?? [])[0]?.returned, true,
        '取消待处理输入＝份额退回（保持未确认，可恢复）');
    } finally {
      await rig.dispose();
    }

    // ⑦ rc.3/rc.4 事件在场静态核对（设计 §3.2：缺席某事件时确认信号降级——
    // 本断言锚「三事件在 rc.3/rc.4 源码在场」这一静态事实；树缺席时显式跳过
    // 并注明，不冒称已核对。宿主树根从当前锚派生（判据 12：机器路径不落字面量）。
    const anchorRoot = process.env.DSAT_HOST_MODULES ?? '';
    const serviceRoot = anchorRoot === '' ? '' : join(dirname(anchorRoot), '..');
    for (const rc of ['rc.3', 'rc.4']) {
      const src = serviceRoot === '' ? undefined : await readFile(
        join(serviceRoot, `dsh-0.2.1-${rc}`, 'node_modules',
          '@deepseek-ai', 'dsh-agent-loop', 'lib', 'index.js'),
        'utf8'
      ).catch(() => undefined);
      if (src === undefined) {
        console.log(`[T-RC-1] rc=${rc} dsh-agent-loop 源码缺席：静态核对跳过（不冒称已核对）`);
        continue;
      }
      for (const name of ['agent/inbox/claimed', 'agent/inbox/discarded', 'agent/turn-stopping']) {
        assert.ok(src.includes(`"${name}"`), `rc=${rc} 事件 ${name} 在场（静态核对）`);
      }
    }
  } finally {
    try { if (root !== undefined) await root.dispose(); } catch { /* 装置清理不放大 */ }
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

hostTest('T-MIX-1 三项组合：外来静默完成＋等待返回被改写取消＋恢复——同一装置端到端互不干扰（设计 §5.2）', async () => {
  const rig = await buildRig('t-mix-1', [], { pollIntervalMs: 100 });
  ledger.attachClaimedListener(rig.ctx);
  try {
    // 项三（RA-FOREIGN-DISCOVERY）：外来作业在真注册表静默完成。
    let settleForeign;
    const done = new Promise((resolve) => { settleForeign = resolve; });
    const foreignId = rig.ctx.jobs.start({
      kind: 'external-tool',
      label: 'T-MIX-1 foreign',
      owner: rig.parent.id,
      run: (job) => {
        job.append('TMIX-F-STDOUT');
        return { cancel() { settleForeign({ status: 'killed' }); }, done };
      }
    });
    // 项一（RESULT-RECOVERY-01 素材）：本包编排作业让出后结算（持有活等待压住
    // 完成消息路径，正文留给等待载体）。
    const pending = rig.workflow.execute(WF_ARGS, rig.exec());
    const handle = await pending;
    assert.equal(handle.status, 'running', '前置：编排让出');
    const hold = ledger.claimWait(rig.parent.id);
    rig.finisher();
    settleForeign({ status: 'completed', result: 'TMIX-F-FINAL' });
    await sleep(150); // armed 链节拍消费编排 result 入缓冲；外来静默终态就位
    // 项一（RESULT-RECOVERY-01 素材）：等待载体登记副本；项二（RA-FOREIGN-
    // DISCOVERY）：入口对账发现外来终态。就绪汇集与对账共用入口一次 jobs.list
    // 快照——「恰一次」是 DOC-ZERO-01 的零等待专属口径，此处仅复用同一快照，
    // 不引入第二次查询。两作业同批交付；载体信号受控（改写取消窗口素材）。
    const controller = new AbortController();
    const outcome = await rig.waiter.execute(
      { wait_ms: 400 }, { agent: rig.parent, signal: controller.signal }
    );
    const deliveredIds = (outcome.delivered ?? []).map((item) => item.job_id);
    assert.ok(deliveredIds.includes(handle.job_id), '编排正文随等待载体交付');
    assert.ok(deliveredIds.includes(foreignId), '外来终态经对账发现同批交付');
    const subject = ledger.subjects.get(rig.parent.id);
    assert.ok((subject.recoveries.get(handle.job_id) ?? [])[0]?.via === 'wait', '编排份额（等待载体）');
    assert.ok((subject.recoveries.get(foreignId) ?? [])[0]?.via === 'wait', '外来份额（等待载体）');
    // 改写取消：装配后、回合收尾前中止——两份额一并退回（M1 豁免）。
    controller.abort();
    rig.ctx.emit('agent/turn-stopping', { agent: { id: rig.parent.id } });
    assert.equal((subject.recoveries.get(handle.job_id) ?? [])[0]?.returned, true, '编排份额退回');
    assert.equal((subject.recoveries.get(foreignId) ?? [])[0]?.returned, true, '外来份额退回');
    // 恢复：两作业各自显式零等待点名——第 1 档重发，互不干扰。生产节奏＝两次
    // 点名之间隔一次领取：先注销 hold（在册清空；改写取消后两条目已置交付事实，
    // 让位复查无可投、零消息载体保持），回合收尾已锁存的闭合证据随在册清空
    // 生效关批，份额各自进新批（§2.6 关批＝在册清空 ∧ 闭合证据的合取）。
    await ledger.releaseWait(hold, rig.parent.id);
    rig.ctx.emit('agent/inbox/claimed', { agent: { id: rig.parent.id } }); // 领取①：关批（生产里隔一次领取）
    const recWf = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: handle.job_id }] }, rig.exec()
    );
    // 同批单恢复条目（§2.6）：第二份额的恢复经领取关批后进新批（生产里两次
    // 点名之间隔一次领取——与既有装置节奏一致）。
    rig.ctx.emit('agent/inbox/claimed', { agent: { id: rig.parent.id } }); // 领取②：关批
    const recForeign = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: foreignId }] }, rig.exec()
    );
    assert.ok(String(recWf.output ?? '').includes('AT_FINAL_PAYLOAD'),
      '编排副本正文随恢复重发（带标记行）');
    assert.match(String(recWf.output ?? ''), /recovery copy|恢复副本/, '编排恢复带标记');
    assert.ok(String(recForeign.output ?? '').includes('TMIX-F-FINAL'),
      '外来副本正文随恢复重发（带标记行）');
    assert.match(String(recForeign.output ?? ''), /recovery copy|恢复副本/, '外来恢复带标记');
    // 全程零消息载体（活等待在场压住完成消息；恢复不自动投递）。
    assert.equal(rig.followups.length, 0, 'followup 零增量');
    assert.equal(rig.injections.length, 0, 'inject 零增量');
    await sleep(50);
    assert.equal(rig.followups.length, 0, '让位终局复查无残留可投');
  } finally {
    await rig.dispose();
  }
});

// ═════════════════════════════════════════════════════════════════════
// 等待／交付运行期修复的回归锚（RA-BARRIER-WAKE、RA-UNKNOWN-SUSPEND、
// RA-SYNC-LISTING-GUARD、BA-05、RA-SPILL-PATH、RA-STATUSLINE-DRIFT、
// RA-FIRSTWAIT-ITEMS、RA-EXIT-CLEANUP——验收 088e846 问题单 §2）。
// ═════════════════════════════════════════════════════════════════════

hostTest('RA-BARRIER-WAKE-A：屏障查询在途窗口到达的合法目标消息不切断校验——同一在途查询重等完成、消息由返回条件消费（changed）', async () => {
  resetAgentBaselines();
  // 验收 P1 形态：目标 A 的目录关系查询在途时，目标 B 的 relay 消息到达。
  // 修前：一次性唤醒信号 resolve 后，A 按未证实（timeout 标记）交回、B 的
  // 屏障查询再与它竞速立即败北 → 整次 ~85ms 交回 unconfirmed（预算 5000ms）。
  // 修后（WAIT-STEER-PREP-01 双信号形态）：屏障准备竞速只挂用户插话信号，
  // 转达不进竞速也不消费任何信号；A 的同一在途查询只与取消、总截止竞速
  // 重等；全部目标校验完成后由入口 earlyWake 扫描消费消息——changed＋出口
  // 指向 B（与消息先于调用在场的 P1b 形态同款结果）。
  let childCalls = 0;
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const rows = [
    { id: 'at-bw-a-first', label: '屏障挂起目标', activity: 'running' },
    { id: 'at-bw-a-second', label: '消息来源目标', activity: 'running' }
  ];
  const rig = await buildWaitRig('bw-a', rows, {
    agentsGet: (id) => ({ id, status: 'running' }),
    listChildren: () => {
      childCalls += 1;
      return childCalls === 1 ? gate.then(() => rows) : Promise.resolve(rows);
    }
  });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      {
        wait_ms: 4000,
        targets: [{ kind: 'agent', id: 'at-bw-a-first' }, { kind: 'agent', id: 'at-bw-a-second' }]
      },
      rig.exec()
    );
    await sleep(80); // A 的屏障查询在途（listChildren 第 1 次挂起）
    const { message } = inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'barrier-window relay', senderSessionId: 'at-bw-a-second', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message });
    await sleep(40); // 唤醒在竞速中胜出（修前在此按未证实提前交回）
    releaseFirst();
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'changed', '合法目标消息是返回条件不是中断：校验完成后按变化交回');
    assert.equal(outcome.agent_id, 'at-bw-a-second', '出口指向消息来源目标');
    assert.ok(outcome.note.includes(t('en', 'wait.targetMessage', { summary: 'barrier-window relay' })),
      'targetMessage 文案在场');
    assert.ok(wall < 1500, `不等满预算（实耗 ${String(wall)} ms）`);
    assert.ok(
      rig.parent.inbox.nextStep.length === 1 && rig.parent.inbox.nextStep[0]?.id === message.id,
      '消息留收件箱（等待以它为返回条件，不由等待侧删除）'
    );
    assert.equal(childCalls, 2,
      `屏障期唤醒不重发宿主查询（A 重等同一在途查询、B 一次新查询；实得 ${String(childCalls)} 次）`);
  } finally {
    releaseFirst();
    await rig.dispose();
  }
});

hostTest('RA-BARRIER-WAKE-B：屏障在途窗口到达的结算通知——校验完成后由通知出口消费（changed＋settleNoticeArrived）', async () => {
  resetAgentBaselines();
  // 验收 P2 形态：通知到达于屏障在途窗口。修前同款按未证实提前交回；修后
  // 屏障完成校验，通知出口（先于消息返回条件）交回 changed＋通知说明。
  let childCalls = 0;
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const rows = [
    { id: 'at-bw-b-first', label: '屏障挂起目标', activity: 'running' },
    { id: 'at-bw-b-second', label: '通知来源目标', activity: 'running' }
  ];
  const rig = await buildWaitRig('bw-b', rows, {
    agentsGet: (id) => ({ id, status: 'running' }),
    listChildren: () => {
      childCalls += 1;
      return childCalls === 1 ? gate.then(() => rows) : Promise.resolve(rows);
    }
  });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      {
        wait_ms: 4000,
        targets: [{ kind: 'agent', id: 'at-bw-b-first' }, { kind: 'agent', id: 'at-bw-b-second' }]
      },
      rig.exec()
    );
    await sleep(80);
    const { message } = inboxPayload({
      agent: rig.parent, sourceKind: 'subagent-settled', form: 'notice',
      summary: 'barrier-window notice', senderSessionId: 'at-bw-b-second', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message });
    await sleep(40);
    releaseFirst();
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'changed', '结算通知经通知出口交回（不作停止断言）');
    assert.equal(outcome.agent_id, 'at-bw-b-second', '出口指向通知来源目标');
    assert.ok(outcome.note.includes(t('en', 'wait.settleNoticeArrived')), 'settleNoticeArrived 文案在场');
    assert.ok(wall < 1500, `不等满预算（实耗 ${String(wall)} ms）`);
    assert.ok(
      rig.parent.inbox.nextStep.length === 1 && rig.parent.inbox.nextStep[0]?.id === message.id,
      '通知留收件箱未被消费'
    );
    assert.equal(childCalls, 2, `同一在途查询重等、B 一次新查询（实得 ${String(childCalls)} 次）`);
  } finally {
    releaseFirst();
    await rig.dispose();
  }
});

hostTest('WAIT-STEER-PREP-01-A（D1 锚）：目录持续挂起＋同主体目标转达→用户插话——插话及时 interrupted，不被先到的转达挤占', async () => {
  // 盲审 D1 形态：单目标的目录关系查询持续挂起（入口屏障不放行），窗口内先到同主体
  // 转达、其后到达用户插话。修前（单一次性唤醒信号＋wakeSpent 排除）：转达
  // resolve 信号后，插话在整个准备／挂起期不可观察——等待烧满预算按 unconfirmed
  // 交回（违反需求 2.1.2 及时打断）。修后（双信号）：准备竞速只挂用户插话信号，
  // 转达 settle 通用信号但不消费用户信号——插话到达即胜出屏障竞速，按 interrupted
  // 及时交回；转达留收件箱（未被等待侧消费），关系未证仍按 unknown 标注。
  resetAgentBaselines();
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const rows = [{ id: 'at-sp-a-child', label: '挂起目录目标', activity: 'running' }];
  const rig = await buildWaitRig('sp-a', rows, {
    agentsGet: (id) => ({ id, status: 'running' }),
    listChildren: () => gate.then(() => rows)
  });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      { wait_ms: 4000, targets: [{ kind: 'agent', id: 'at-sp-a-child' }] },
      rig.exec()
    );
    await sleep(80); // 屏障查询在途（目录挂起）
    const { message: relay } = inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'relay before steer', senderSessionId: 'at-sp-a-child', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message: relay });
    await sleep(60); // 转达已 settle 通用信号；目录仍挂起
    const { message: steer } = inboxPayload({
      agent: rig.parent, sourceKind: 'user', text: '用户插话打断', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message: steer });
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'interrupted', '先转达后插话：插话必须及时打断（不被转达消费信号挤占）');
    assert.ok(wall < 1500, `不等满预算（实耗 ${String(wall)} ms；修前形态烧满 4000ms 按 unconfirmed 交回）`);
    assert.match(outcome.note, /async_wait\(wait_ms=/, 'interrupted 附恢复指引');
    assert.ok(Array.isArray(outcome.targets) && outcome.targets.length === 1
      && outcome.targets[0].kind === 'agent' && outcome.targets[0].status === 'unknown',
      '关系未证：被切断校验的目标在 targets 行按 unknown 如实标注（不猜关系）');
    assert.ok(
      rig.parent.inbox.nextStep.some((entry) => entry?.id === relay.id),
      '转达留收件箱（interrupted 出口不消费它——正文留给宿主领取节奏）'
    );
  } finally {
    releaseGate();
    await rig.dispose();
  }
});

hostTest('WAIT-STEER-PREP-01-B（对照·仅转达）：目录持续挂起＋只有转达、无插话——烧窗口按 unconfirmed 交回，转达不被消费', async () => {
  resetAgentBaselines();
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const rows = [{ id: 'at-sp-b-child', label: '挂起目录目标', activity: 'running' }];
  const rig = await buildWaitRig('sp-b', rows, {
    agentsGet: (id) => ({ id, status: 'running' }),
    listChildren: () => gate.then(() => rows)
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 1100, targets: [{ kind: 'agent', id: 'at-sp-b-child' }] },
      rig.exec()
    );
    await sleep(80);
    const { message: relay } = inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'relay without steer', senderSessionId: 'at-sp-b-child', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message: relay });
    const outcome = await pending;
    assert.equal(outcome.status, 'unconfirmed', '仅转达、目录挂起：目标资格未证实按 unconfirmed 交回（转达不作关系证据）');
    assert.match(outcome.note, /at-sp-b-child/, 'unconfirmed 附未证实目标清单');
    assert.ok(
      rig.parent.inbox.nextStep.some((entry) => entry?.id === relay.id),
      '转达留收件箱未被消费'
    );
  } finally {
    releaseGate();
    await rig.dispose();
  }
});

hostTest('WAIT-STEER-PREP-01-C（对照·排队插话）：目录挂起＋转达＋排队（next-turn）用户消息——排队不 settle 插话信号，按 unconfirmed 交回', async () => {
  // 设计 §8.6 对照组：排队消息（target next-turn）只在轮次边界投递，本轮内
  // 不可见——不得打断等待（R12）；它与转达并存也不改变 unconfirmed 结局。
  resetAgentBaselines();
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const rows = [{ id: 'at-sp-c-child', label: '挂起目录目标', activity: 'running' }];
  const rig = await buildWaitRig('sp-c', rows, {
    agentsGet: (id) => ({ id, status: 'running' }),
    listChildren: () => gate.then(() => rows)
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 1100, targets: [{ kind: 'agent', id: 'at-sp-c-child' }] },
      rig.exec()
    );
    await sleep(80);
    const { message: relay } = inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'relay then queued', senderSessionId: 'at-sp-c-child', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message: relay });
    const { message: queued } = inboxPayload({
      agent: rig.parent, sourceKind: 'user', text: '排队的消息', target: 'next-turn'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message: queued });
    const outcome = await pending;
    assert.equal(outcome.status, 'unconfirmed', '排队消息不 settle 插话信号：结局与仅转达相同（不错打断）');
    assert.ok(
      rig.parent.inbox.nextTurn.some((entry) => entry?.id === queued.id),
      '排队消息仍在 next-turn（未被当作插话消费）'
    );
  } finally {
    releaseGate();
    await rig.dispose();
  }
});

hostTest('WAIT-STEER-PREP-01-D（对照·他人插话）：目录挂起＋转达＋其他主体收到的插话——不命中本等待，按 unconfirmed 交回', async () => {
  resetAgentBaselines();
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const rows = [{ id: 'at-sp-d-child', label: '挂起目录目标', activity: 'running' }];
  const rig = await buildWaitRig('sp-d', rows, {
    agentsGet: (id) => ({ id, status: 'running' }),
    listChildren: () => gate.then(() => rows)
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 1100, targets: [{ kind: 'agent', id: 'at-sp-d-child' }] },
      rig.exec()
    );
    await sleep(80);
    const { message: relay } = inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'relay then foreign steer', senderSessionId: 'at-sp-d-child', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message: relay });
    // 别的主体的插话：forAgent 过滤（payload.agent.id ≠ 等待方）不命中本订阅。
    const foreign = { id: 'session-someone-else', session: {}, inbox: { nextStep: [], nextTurn: [] } };
    const { message: foreignMsg } = inboxPayload({
      agent: foreign, sourceKind: 'user', text: '别人的插话', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: foreign.id }, message: foreignMsg });
    const outcome = await pending;
    assert.equal(outcome.status, 'unconfirmed', '他人插话不命中本等待的插话信号（不越权打断）');
  } finally {
    releaseGate();
    await rig.dispose();
  }
});

hostTest('WAIT-STEER-PREP-01-E（对照·转达后目录完成）：单目标挂起＋转达→目录及时返回——校验完成，转达由返回条件消费（changed）', async () => {
  // RA-BARRIER-WAKE-A 的单目标形态：转达不切断校验（§3.2.2），目录完成后由
  // 入口 earlyWake 扫描消费转达 → changed＋出口指向该目标。
  resetAgentBaselines();
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const rows = [{ id: 'at-sp-e-child', label: '挂起目录目标', activity: 'running' }];
  const rig = await buildWaitRig('sp-e', rows, {
    agentsGet: (id) => ({ id, status: 'running' }),
    listChildren: () => gate.then(() => rows)
  });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      { wait_ms: 4000, targets: [{ kind: 'agent', id: 'at-sp-e-child' }] },
      rig.exec()
    );
    await sleep(80);
    const { message: relay } = inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'relay then release', senderSessionId: 'at-sp-e-child', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message: relay });
    await sleep(40);
    releaseGate();
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'changed', '目录完成后转达由返回条件消费（changed，不误报 interrupted）');
    assert.equal(outcome.agent_id, 'at-sp-e-child', '出口指向消息来源目标');
    assert.ok(outcome.note.includes(t('en', 'wait.targetMessage', { summary: 'relay then release' })),
      'targetMessage 文案在场');
    assert.ok(wall < 1500, `不等满预算（实耗 ${String(wall)} ms）`);
    assert.ok(
      rig.parent.inbox.nextStep.some((entry) => entry?.id === relay.id),
      '转达留收件箱（等待以它为返回条件，不由等待侧删除）'
    );
  } finally {
    releaseGate();
    await rig.dispose();
  }
});

hostTest('RA-BARRIER-LATE-ROW：重查周期后清单在场目标＝关系证据——按屏障命中继续校验（不以「清单在场却拒绝」自相矛盾）', async () => {
  resetAgentBaselines();
  // RA-AGENT-RECHECK 的清单命中出口（wait.js lateRow 分支）：三周期重查都查无
  // 后，诊断清单里目标却在场＝窗口内变为可见。修前形态＝清单在场仍按
  // unknownAgent 拒绝（错误与自证清单自相矛盾）；修后＝按屏障命中继续校验，
  // 等待正常挂起到预算到期，目标行按已证 running 交回。
  let calls = 0;
  const targetRow = { id: 'at-lr-late', label: '窗口内可见目标', activity: 'running' };
  const rowsWithout = [{ id: 'at-lr-other', label: '另一子代理', activity: 'running' }];
  const rowsWith = [rowsWithout[0], targetRow];
  const rig = await buildWaitRig('lr', rowsWith, {
    pollIntervalMs: 10,
    agentsGet: (id) => ({ id, status: 'running' }),
    listChildren: () => {
      calls += 1;
      // 第 1–3 次＝屏障三周期（查无），第 4 次起＝清单查询/后续（目标在场）。
      return Promise.resolve(calls <= 3 ? rowsWithout : rowsWith);
    }
  });
  try {
    const outcome = await rig.waiter.execute(
      { wait_ms: 300, targets: [{ kind: 'agent', id: targetRow.id }] },
      rig.exec()
    );
    assert.equal(outcome.status, 'running',
      '清单命中＝关系证据：校验继续、挂起到预算（不抛 unknownAgent）');
    const rows = outcome.targets ?? [];
    assert.ok(rows.some((row) => row.id === targetRow.id && row.status === 'running'),
      '目标行按已证 running 交回（清单行成为关系证据）');
    assert.equal(calls, 4,
      `恰 3 次重查＋1 次清单查询（实得 ${String(calls)} 次）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-UNKNOWN-SUSPEND-B：unknown 目标混入已确认运行目标——不提前交回，挂起观察至预算到期（running＋两行已证状态）', async () => {
  resetAgentBaselines();
  // RA-UNKNOWN-SUSPEND 的边界：立即按未证实交回仅适用于「没有任何已确认运行
  // 目标」的形态；混入真实运行目标时挂起资格已证实，照常等待到预算到期。
  const rig = await buildWaitRig('us-b', [
    { id: 'at-us-b-unknown', label: '注册表读取失败目标', activity: 'running' },
    { id: 'at-us-b-running', label: '运行中目标', activity: 'running' }
  ], {
    pollIntervalMs: 200,
    agentsGet: (id) => {
      if (id === 'at-us-b-unknown') throw new Error('registry down for one target');
      return { id, status: 'running' };
    }
  });
  try {
    const started = Date.now();
    const outcome = await rig.waiter.execute(
      {
        wait_ms: 500,
        targets: [{ kind: 'agent', id: 'at-us-b-unknown' }, { kind: 'agent', id: 'at-us-b-running' }]
      },
      rig.exec()
    );
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'running', '有已确认运行目标：正常挂起到期（不误伤混合等待）');
    assert.ok(wall >= 450 && wall < 1500, `挂满预算后到期交回（实耗 ${String(wall)} ms）`);
    const rows = outcome.targets ?? [];
    assert.ok(rows.some((row) => row.id === 'at-us-b-unknown' && row.status === 'unknown'),
      '读取失败目标行如实标 unknown');
    assert.ok(rows.some((row) => row.id === 'at-us-b-running' && row.status === 'running'),
      '运行目标行如实标 running');
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-SYNC-LISTING-GUARD：listChildren 同步 throw 与异步 reject 同径——目标零等待 unconfirmed、无目标等待 unconfirmed（不冒成调用错误）', async () => {
  resetAgentBaselines();
  {
    // 目标零等待：共享查询的宿主调用同步抛错 → 工厂内归一为查询失败。
    const rig = await buildWaitRig('sg-z', [], {
      listChildren: () => { throw new Error('sync listing boom'); },
      agentsGet: (id) => ({ id, status: 'idle' })
    });
    try {
      const outcome = await rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'agent', id: 'at-sg-z-child' }] }, rig.exec()
      );
      assert.equal(outcome.status, 'unconfirmed',
        '同步 throw 经 Promise 工厂归一为查询失败：按未证实交回（修前冒成整次调用拒绝）');
      assert.ok((outcome.targets ?? []).some((row) => row.id === 'at-sg-z-child' && row.status === 'unknown'),
        'targets 行如实标 unknown');
    } finally {
      await rig.dispose();
    }
  }
  {
    // 无目标正等待：资格检查的目录查询同步抛错 → 与异步失败同径 unconfirmed。
    const rig = await buildWaitRig('sg-n', [], {
      listChildren: () => { throw new Error('sync listing boom'); }
    });
    try {
      const outcome = await rig.waiter.execute({ wait_ms: 300 }, rig.exec());
      assert.equal(outcome.status, 'unconfirmed', '资格检查同径：未证实（不假装无工作、不冒成调用错误）');
      assert.ok(outcome.note.includes(t('en', 'wait.unconfirmedWork')), 'note 用未证实口径');
    } finally {
      await rig.dispose();
    }
  }
});

hostTest('BA-05：零等待主出口 waited_ms 报实际检查耗时（统一检查窗内的真实成本，不固定冒报 0、仍不挂起）', async () => {
  resetAgentBaselines();
  const rig = await buildWaitRig('ba05', [], {
    listChildren: () => sleep(150).then(() => [{ id: 'at-ba05-child', activity: 'running' }]),
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const started = Date.now();
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'at-ba05-child' }] }, rig.exec()
    );
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'running', '前置：目标运行中，零等待主出口');
    assert.ok(outcome.waited_ms >= 100,
      `waited_ms 反映实际检查耗时（受控目录延迟 ≥100ms 应入账；实得 ${String(outcome.waited_ms)} ms）`);
    assert.ok(outcome.waited_ms <= 1200 && wall <= 1200,
      `仍受统一检查窗约束、不挂起（1000ms＋容差；实耗 ${String(wall)} ms）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-SPILL-PATH：宿主报告的留存路径不按 lossy 筛选——批次投影、等待载体与完成消息三处一致交付', async () => {
  resetAgentBaselines();
  // ① 批次投影单元（让出出口同一函数）：lossy=false＋宿主报告路径 → note 带路径。
  const projected = projectBatchEntry({
    jobId: 'ra-spill-unit', terminal: { status: 'completed', exitCode: 0 }, chars: 4,
    text: 'BODY', truncated: false, lossy: false, spillPaths: ['synthetic/ra-spill-unit.bin']
  }, 'en');
  assert.ok(String(projected.note ?? '').includes('synthetic/ra-spill-unit.bin'),
    'lossy=false 的宿主报告路径不被筛掉（注册表经读取回执报告合成路径的形态）');
  const clean = projectBatchEntry({
    jobId: 'ra-spill-unit2', terminal: { status: 'completed', exitCode: 0 }, chars: 0,
    text: '', truncated: false, lossy: false, spillPaths: []
  }, 'en');
  assert.equal(clean.note, undefined, '无路径且未丢失不添注记（不声称有真实文件在场）');

  // ② 端到端：真注册表装置手填 lossy=false＋spillPaths——等待载体（统一等待
  // 出口，条目投影＝projectBatchEntry 同一实现）与完成消息载体都带路径。
  const rig = await buildRig('ra-spill', []);
  try {
    const first = await rig.workflow.execute(
      { ...WF_ARGS, meta: { name: 'at-ra-spill-run', description: 'RA-SPILL-PATH wait carrier' } }, rig.exec()
    );
    const spillId = `ra-spill-wait-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 4096 }, spillId, rig.parent.id);
    const entry = ledger.jobs.get(spillId);
    entry.terminal = { status: 'completed', exitCode: 0 };
    entry.buffer = '';
    entry.lossy = false;
    entry.spillPaths = ['synthetic/ra-spill-wait.bin'];
    entry.readyAt = ledger.now();
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: first.job_id }] }, rig.exec()
    );
    const waitItem = (outcome.outputs ?? []).find((item) => item.job_id === spillId);
    assert.ok(waitItem !== undefined, '就绪条目随批出现（不限于目标列表）');
    assert.ok(String(waitItem.note ?? '').includes('synthetic/ra-spill-wait.bin'),
      '等待载体：未丢失条目的宿主报告路径照常交付（修前仅 lossy 条目带路径）');
    const unitMirror = projectBatchEntry({
      jobId: spillId, terminal: { status: 'completed', exitCode: 0 }, chars: 0,
      text: '', truncated: false, lossy: false, spillPaths: ['synthetic/ra-spill-wait.bin']
    }, 'en');
    assert.equal(waitItem.note, unitMirror.note,
      '等待载体注记与批次投影逐字一致（RA-STATUSLINE-DRIFT：同一构造器）');

    // ③ 完成消息载体（无活等待投递）：同款事实注记在场。
    const msgId = `ra-spill-msg-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 4096 }, msgId, rig.parent.id);
    const msgEntry = ledger.jobs.get(msgId);
    msgEntry.terminal = { status: 'completed', exitCode: 0 };
    msgEntry.buffer = 'SPILL-MSG-BODY';
    msgEntry.lossy = false;
    msgEntry.spillPaths = ['synthetic/ra-spill-msg.bin'];
    msgEntry.readyAt = ledger.now();
    const token = ledger.claimWait(rig.parent.id);
    await ledger.releaseWait(token, rig.parent.id);
    const sends = [...rig.followups, ...rig.injections];
    assert.ok(sends.length > 0, '前置：完成消息已投出');
    const text = sends[sends.length - 1].content.map((p) => p.text).join('');
    assert.ok(text.includes('SPILL-MSG-BODY'), '完成消息正文在场');
    assert.ok(text.includes('synthetic/ra-spill-msg.bin'), '完成消息：未丢失条目的留存路径照常交付');
    ledger.detachJob(spillId);
    ledger.detachJob(msgId);
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-STATUSLINE-DRIFT：运行中增量与恢复条目的投影统一在 projectBatchEntry（等待载体不再自带副本）', async () => {
  // 等待出口的运行中分键（completionItemRunning）与恢复头（recovery_line）
  // 由共享投影直接支持——此前这两形态只在 lib/wait.js 的自带副本里，与让出
  // 投影漂移（RA-STATUSLINE-DRIFT 的病根）。单元锚 + 载体一致性锚（上一测）。
  const running = projectBatchEntry({
    jobId: 'ra-drift-run', terminal: null, chars: 7, text: 'INC-BODY', truncated: false
  }, 'en');
  assert.match(running.status_line, /is still running/, '运行中条目走 completionItemRunning 分键');
  assert.equal(running.exit_code, undefined, '运行中条目不带终态字段（exit_code）');
  assert.equal(running.signal, undefined, '运行中条目不带终态字段（signal）');
  assert.equal(running.detail, undefined, '运行中条目不带终态字段（detail）');
  assert.equal(running.note, undefined, '无丢失无失败不加注记');
  const recovered = projectBatchEntry({
    jobId: 'ra-drift-rec', terminal: { status: 'completed' }, chars: 5, text: 'REC', truncated: false,
    recovery: true, recoveryHead: '== recovery head =='
  }, 'en');
  assert.equal(recovered.recovery_line, '== recovery head ==', '恢复头经共享投影携带（render 置于状态行后）');
});

hostTest('RA-FIRSTWAIT-ITEMS：首次直付份额计入条数配额——空结果不再绕过单批 10 条、满批后同窗批次条目延后可恢复', async () => {
  resetAgentBaselines();
  const rig = await buildRig('fw-items', []);
  try {
    const owner = rig.parent.id;
    const cfg = { agentLang: 'en', maxResultChars: 400 };
    const token = ledger.claimWait(owner);
    // ① 逐份「开份额→空结果结账（字符全额退还）」×12：字符预算每份都在，修前
    // 条目名额从不计入——12 个并行空结果全部直付，绕过单批 10 条上限。
    const shares = [];
    for (let i = 0; i < 12; i += 1) {
      const share = ledger.openFirstWaitShare(owner, cfg);
      shares.push(share);
      ledger.settleFirstWaitShare(owner, cfg, share, 0);
    }
    const subject = ledger.subjects.get(owner);
    assert.equal(shares.filter((s) => s > 0).length, 10,
      `前 10 份有份额、第 11/12 份为 0（条数与字符取更严者；实得 [${shares.join(',')}])`);
    assert.equal(subject.batch.items, 10, '条目名额按直付累计（修前只扣字符）');
    assert.ok(subject.batch.remaining > 0, '空结果结账退还字符：批字符预算未耗尽（正是修前绕过形态）');
    // ② 多载体交错：同窗就绪的终态条目因条目名额满而延后（正文在册）。
    const overflowId = `fw-items-over-${Math.random().toString(36).slice(2, 8)}`;
    ledger.noteJobStarted(rig.ctx, cfg, overflowId, owner);
    const overEntry = ledger.jobs.get(overflowId);
    overEntry.terminal = { status: 'completed' };
    overEntry.buffer = 'FW-ITEMS-OVERFLOW-BODY';
    overEntry.readyAt = ledger.now();
    const deferredPick = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.ok((deferredPick.deferred ?? []).includes(overflowId),
      '满批的就绪条目延后（同领取窗口的条目总量受 10 条约束）');
    assert.ok((deferredPick.delivered ?? []).every((item) => item.job_id !== overflowId),
      '延后条目不进本批 delivered');
    // ③ 恢复方式：关批判定（释放手动 token 后在册清空）＋闭合证据③（步边界
    // ——下一次零等待是跨步骤的新调用，§2.6）后，新批交付。
    await ledger.releaseWait(token, owner);
    ledger.closeBatchIfIdle(owner);
    rig.firePreStep();
    const recoveredPick = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    const rec = (recoveredPick.delivered ?? []).find((item) => item.job_id === overflowId);
    assert.ok(rec !== undefined, '关批后新批交付延后条目（恢复出口）');
    const recOut = (recoveredPick.outputs ?? []).find((item) => item.job_id === overflowId);
    assert.equal(recOut?.text, 'FW-ITEMS-OVERFLOW-BODY', '延后正文完整随恢复批交付');
    ledger.detachJob(overflowId);
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-EXIT-CLEANUP：清理步骤抛错不覆盖出口——releaseWait 炸时正常结果原样返回；回滚炸时原始错误原样上抛', async () => {
  resetAgentBaselines();
  {
    // 正常出口：finally 里 cleanup 的 releaseWait 抛错（修前 finally 抛错吞掉
    // 返回值，整次调用以清理错误拒绝）——修后记 warn、结果原样返回。
    const rig = await buildWaitRig('ec-ok', []);
    const realRelease = ledger.releaseWait;
    ledger.releaseWait = async () => { throw new Error('release exploded'); };
    try {
      const outcome = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
      assert.equal(outcome.status, 'budget', '清理步骤抛错被隔离：正常出口不受影响');
    } finally {
      ledger.releaseWait = realRelease;
      await rig.dispose();
    }
  }
  {
    // 错误出口：catch 的 undoClaim 抛错（修前覆盖原始错误上抛）——修后记 warn、
    // 原始 unknownAgent 错误原样上抛。
    const rig = await buildWaitRig('ec-err', []);
    const realUndo = ledger.undoClaim;
    ledger.undoClaim = () => { throw new Error('rollback exploded'); };
    try {
      await assert.rejects(
        rig.waiter.execute(
          { wait_ms: 0, targets: [{ kind: 'job', id: 'ec-err-ghost' }] }, rig.exec()
        ),
        (error) => String(error?.message ?? error).includes('ec-err-ghost')
          && !String(error?.message ?? error).includes('rollback exploded'),
        '回滚失败不覆盖原始错误（unknownJob 原样上抛）'
      );
    } finally {
      ledger.undoClaim = realUndo;
      await rig.dispose();
    }
  }
});

hostTest('RA-BASELINE-LIFECYCLE：真实行卸载回调仅在末行清空全部观察登记', () => {
  resetDeliveryLedger();
  resetAgentBaselines();
  const first = rowRig();
  const last = rowRig();
  const a = new AgentTarget({ owner: 'baseline-owner-a', agentId: 'child' });
  const b = new AgentTarget({ owner: 'baseline-owner-b', agentId: 'child' });
  try {
    applyRow(first.ctx, { toolName: 'async_run' });
    applyRow(last.ctx, { toolName: 'async_wait' });
    a.noteReported('idle');
    b.noteReported('running');
    runRowDisposers(first.state);
    assert.equal(ledger.rowsCount(), 1);
    assert.equal(a.baseline(), 'idle', '非末行卸载保留已报告静止');
    assert.equal(b.baseline(), 'running', '非末行卸载保留其他主体登记');
    runRowDisposers(last.state);
    assert.equal(ledger.rowsCount(), 0);
    assert.equal(a.baseline(), undefined, '末行整体卸载清空静止登记');
    assert.equal(b.baseline(), undefined, '末行整体卸载清空所有主体登记');
  } finally {
    if (ledger.rows.has(first.ctx)) runRowDisposers(first.state);
    if (ledger.rows.has(last.ctx)) runRowDisposers(last.state);
    resetDeliveryLedger();
    resetAgentBaselines();
  }
});

hostTest('RA-BASELINE-LIFECYCLE：存在屏障确认查无清除已报告登记', async () => {
  resetAgentBaselines();
  const rig = await buildWaitRig('baseline-missing', []);
  const target = new AgentTarget({ owner: rig.parent.id, agentId: 'baseline-missing-child' });
  try {
    target.noteReported('idle');
    await assert.rejects(
      rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'agent', id: target.agentId }] }, rig.exec()
      ),
      (error) => String(error?.message ?? error).includes(target.agentId)
    );
    assert.equal(target.baseline(), undefined, '查无出口清除旧登记');
  } finally {
    await rig.dispose();
  }
});

// RA-BASELINE-LIFECYCLE 的终态保留由 W-GATE-A 覆盖：停止交付后再次等待得到
// settled 与 targetsSettled「维持已确认静止」，不能把终态交付当作登记清理时机。

// ═══ RR：投递回滚退还批内容字符与条目名额（设计 §2.6「在途仲裁」）═══
//
// 修前被拒的装配（通道注入被拒、等待出口装配后抛错、让出出口回滚）没进模型
// 输入，却占着批的内容字符与条目名额：紧预算的批次在通道失败一次之后余额为
// 零，同窗的下一次让位复查对同一份内容只能投延后说明（盲测 RB-1／DN-2 的
// 形态）。修后四类凭据（正文、空正文合成条目、读取失败注记、恢复条目）带计费
// 时的批对象引用与本条计费字符，undoClaim 只在该批仍是主体当前的开放批时退
// 还被拒装配自己的字符与 1 个条目名额，同一凭据只退一次；延后说明的名额与首等
// 直付的条目名额不退，关批或步边界之后到达的回滚不退。
//
// 判据结构同 S 系列：装置只替换装载边界（agents 的 inject／followup、jobs
// 读取），驱动走账本的公开调用链；R6 两腿走真实工具的让出出口。设计清单的
// R12／R13 针对 0.2.2 线的 spent 记账，本线没有该记账，不适用。

/** 宿主实际接受的消息（inject 与 followup 两条通道）——sRig 的 calls 记的是
 * 尝试，含被拒的那几次。记录器包在通道最外层：须在拒绝类装置之后安装，
 * 被拒的那次（原函数已返回、外层包装再抛错）不计入。 */
const rrAccepted = (rig) => {
  const accepted = [];
  for (const channel of ['inject', 'followup']) {
    const real = rig.agent[channel];
    rig.agent[channel] = (message) => {
      real(message);
      accepted.push(message);
    };
  }
  return accepted;
};

/** followup 抛错一次，其后转交原函数（空闲合并投递的通道失败一次）。 */
const rrRefuseFollowupOnce = (rig) => {
  let refused = false;
  const real = rig.agent.followup;
  rig.agent.followup = (message) => {
    real(message);
    if (refused) return;
    refused = true;
    throw new Error('rr followup refused');
  };
};

/** 宿主 jobs.read 对指定作业抛错一次（读取失败注记的触发点），其后恢复。 */
const rrFailReadOnce = (rig, jobId) => {
  let failed = false;
  const real = rig.ctx.jobs.read;
  rig.ctx.jobs.read = async (id, owner, signal) => {
    if (id === jobId && !failed) {
      failed = true;
      throw new Error('rr host read failed');
    }
    return real(id, owner, signal);
  };
};

/** 宿主 jobs.read 对指定作业的调用次数（点名续取不得重读一次性 result）。 */
const rrCountHostReads = (rig, jobId) => {
  const real = rig.ctx.jobs.read;
  const state = { count: 0 };
  rig.ctx.jobs.read = async (id, owner, signal) => {
    if (id === jobId) state.count += 1;
    return real(id, owner, signal);
  };
  return state;
};

/** 主体当前批的记账读数 `[remaining, items]`；未开批为 null。 */
const rrBatch = (rig) => {
  const batch = ledger.subjects.get(rig.OWNER)?.batch ?? null;
  return batch === null ? null : [batch.remaining, batch.items];
};

/** 账面条目的回滚状态快照：事实、认领、缓冲。 */
const rrSnapshot = (entry) => ({ fact: entry.deliveredFact, claimedBy: entry.claimedBy, buffer: entry.buffer });

/** 延后说明的判别短语（en：完成消息与等待载体的逐条、聚合、合计句）。 */
const RR_NOTE = /did not fit this batch|more settled job|more results deferred by the batch budget/;

/** 文本数组合计某片段的出现次数。 */
const rrCount = (texts, needle) => texts.reduce((sum, text) => sum + occurrences(text, needle), 0);

/** 让出出口的 releaseWait 抛错一次（RC-G6-5 同款包装）：先转交原函数（等待照常
 * 注销），再抛错——让出路径的 catch 按本次装配的条目回滚后原样上抛。返回前
 * 包装已撤除。 */
const rrYieldWithReleaseFailure = async (run) => {
  const realReleaseWait = ledger.releaseWait;
  let armed = true;
  ledger.releaseWait = async (...args) => {
    const result = await realReleaseWait.apply(ledger, args);
    if (armed) {
      armed = false;
      throw new Error('rr releaseWait exploded');
    }
    return result;
  };
  let thrown = '';
  try {
    await run();
  } catch (error) {
    thrown = String(error?.message ?? error);
  } finally {
    delete ledger.releaseWait;
  }
  assert.match(thrown, /rr releaseWait exploded/, '前置：让出出口的 releaseWait 抛错、调用以该错误拒绝');
};

/** RR-R6 两腿的回滚后共同判据：记账回到装配前、两条就绪条目的事实与缓冲回到
 * 装配前；注销占位的等待触发让位终局复查，两条正文经 inject 各恰一次、零说明，
 * 接受后的记账＝两次装配。 `injections`＝装置的完成消息记录数组。 */
const rrAssertYieldRefund = async (owner, hold, injections, entries, before) => {
  const batch = ledger.subjects.get(owner).batch;
  assert.ok(batch !== null, '前置：让出批次装配过两条正文（批已开）');
  assert.deepEqual([batch.remaining, batch.items], [100, 0],
    '回滚后记账等于装配前（修前：两条正文的计费与两个条目名额仍被占着）');
  assert.deepEqual(entries.map(rrSnapshot), before, '两条的事实、认领、缓冲回到装配前');
  assert.equal(injections.length, 0, '回滚后到注销占位前没有完成消息');
  await ledger.releaseWait(hold, owner);
  const texts = injections.map(textOf);
  assert.equal(texts.length, 2, '让位复查经 inject 投出两条完成消息');
  for (const [index, one] of before.entries()) {
    assert.equal(rrCount(texts, one.buffer), 1, `第 ${String(index + 1)} 条正文恰一次`);
    assert.deepEqual(entries[index].deliveredFact, { via: 'message' },
      `第 ${String(index + 1)} 条的交付事实为完成消息`);
  }
  assert.equal(texts.some((text) => RR_NOTE.test(text)), false, '零说明');
  assert.deepEqual([batch.remaining, batch.items],
    [100 - before.reduce((sum, one) => sum + one.buffer.length, 0), 2], '接受后的记账＝两次装配');
};

/**
 * RR-R6b 装置：真 Context＋真 LocalJobRegistry＋真实 `createRunTool`，进程句柄
 * 形状与 T7 装置一致（状态／退出码／信号／done／观测读／增量读／kill），由
 * 计时器驱动而不是真实子进程：命令含 `long` 的作业不自行结束、只响应 kill
 * （供装置处置），其余 150 ms 后以退出码 0 结束并给出 stdout。真实子进程的
 * 启动在开发沙箱被拒（spawn EPERM，T7 因此常红），那一形态未在本例验证。
 */
async function rrRunRig(label, { maxResultChars } = {}) {
  resetDeliveryLedger();
  const base = new Context();
  const injections = [];
  const followups = [];
  const parent = {
    id: `at-rr-run-${label}-${Math.random().toString(36).slice(2, 8)}`,
    ctx: base,
    session: { append() {} },
    inbox: { nextStep: [], nextTurn: [] },
    followup(message) { followups.push(message); },
    inject(message) { injections.push(message); }
  };
  base.provide('agents', { get: (id) => (id === parent.id ? parent : { id, status: 'running' }) });
  base.provide('subagents', { listChildren: async () => [], interrupt() {} });
  await base.plugin(LocalJobRegistry, {
    maxConcurrentJobsPerOwner: 10, retainBytes: 1048576, settledRetainBytes: 1048576, pumpPollMs: 10
  });
  const ctx = await new Promise((resolve) => {
    base.inject(['jobs', 'subagents'], async (c) => resolve(c));
  });
  const detach = ctx.jobs.attachController(`at-rr-run-${label}`);
  const living = new Set();
  const adapter = {
    jobs: ctx.jobs,
    subagents: ctx.subagents,
    agents: ctx.agents,
    on: (...args) => ctx.on(...args),
    get: (name) => (name === 'agents' ? ctx.agents : undefined),
    workingDirectory: { ensure: async () => '/at-rr-work' },
    logger: { info() {}, warn() {} },
    timer: {
      timeout: (fn, ms) => { const handle = setTimeout(fn, ms); return () => clearTimeout(handle); },
      interval: (fn, ms) => { const handle = setInterval(fn, ms); return () => clearInterval(handle); }
    },
    shell: {
      sandboxMode: undefined,
      resolve: (request) => ({ ...request }),
      execute: (request) => {
        const out = `RR-R6B-OUT:${String(request?.command ?? '')}`;
        const long = out.includes('long');
        let shown = '';
        let killed = false;
        let timer = null;
        let finish = () => {};
        const proc = {
          status: 'running',
          exitCode: null,
          signal: null,
          done: new Promise((resolve) => {
            finish = () => {
              proc.exitCode = killed ? null : 0;
              proc.signal = killed ? 'SIGTERM' : null;
              proc.status = killed ? 'killed' : 'completed';
              living.delete(proc);
              resolve(proc);
            };
            if (!long) timer = setTimeout(() => { shown = out; finish(); }, 150);
          }),
          observed: {
            stdout: { readFrom: (from) => ({ text: shown.slice(Math.max(0, from)), nextOffset: shown.length, lossy: false }) },
            stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }
          },
          readOutput: () => ({ delta: '', lossy: false }),
          kill: () => {
            killed = true;
            if (timer !== null) clearTimeout(timer);
            finish();
          }
        };
        living.add(proc);
        return Promise.resolve(proc);
      }
    },
    shellEnv: { collect: () => '' }
  };
  ledger.registerRow(adapter);
  ledger.attachClaimedListener(adapter);
  const config = resolveConfig({
    toolName: 'async_run', minYieldMs: 1, defaultYieldMs: 20, maxYieldMs: 1000,
    ...(maxResultChars === undefined ? {} : { maxResultChars })
  });
  const runTool = checkedTool(buildRunTool(adapter, config));
  return {
    ctx, detach, injections, followups, parent, runTool,
    exec: () => ({ agent: parent, signal: new AbortController().signal }),
    dispose: async () => {
      for (const proc of [...living]) proc.kill();
      await ctx.jobs.disposeAll();
      detach();
    }
  };
}

hostTest('RR-R1：忙路径紧预算（盲测 RB-1 形态）——注入被拒的截断装配退还批内容字符与条目名额，同窗复查投出正文恰一次、零说明', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ injectFailsAt: 1, budget: 60 });
    const accepted = rrAccepted(rig);
    // 66 字符：份额 60，省略 6 个 m；首尾保留后三处标记都仍在场。
    const body = `H1${'h'.repeat(30)}M1${'m'.repeat(30)}T1`;
    await rig.readyJob('job-r1', body);
    assert.equal(rig.calls.inject.length, 1, '前置：恰一次 inject 尝试，被宿主拒绝');
    const entry = ledger.jobs.get('job-r1');
    assert.ok(entry.deliveredFact === null && entry.claimedBy === null && entry.buffer === body,
      '前置：事实、认领与缓冲回到装配前');
    assert.deepEqual(rrBatch(rig), [60, 0], '回滚后批内容字符与条目名额回到装配前（修前 0／1）');
    // 同窗的下一次让位复查：同一份批预算重新装配，截断的 60 字符被接受。
    await review(rig);
    assert.equal(accepted.length, 1, '同窗恰接受一条完成消息');
    const text = textOf(accepted[0]);
    assert.ok(text.includes('H1') && text.includes('M1') && text.includes('T1'), '首尾保留的截断正文（三处标记在场）');
    assert.ok(text.includes('(60 chars)'), '状态行按实际交付计量（60 字符）');
    assert.equal(RR_NOTE.test(text), false, '零说明（修前：余额为零，只能投一条延后说明）');
    assert.deepEqual(rrBatch(rig), [0, 1], '接受后的记账＝这一次装配');
    // 关批后经等待领取省略的 6 个字符：各标记在全部载体合计恰一次。
    fireClaimed(rig);
    firePreStep(rig);
    const token = ledger.claimWait(rig.OWNER);
    const rest = ledger.collectBatch(rig.OWNER, {});
    await ledger.releaseWait(token, rig.OWNER);
    assert.deepEqual(rest.delivered.map((one) => one.jobId), ['job-r1'], '续段经等待载体领取');
    const carriers = [text, ...rest.delivered.map((one) => one.text)];
    for (const marker of ['H1', 'M1', 'T1']) {
      assert.equal(rrCount(carriers, marker), 1, `${marker} 全部载体合计恰一次`);
    }
    assert.equal(entry.buffer, '', '续段领取后缓冲为空');
  } finally {
    warn.restore();
  }
});

hostTest('RR-R2：连续被拒两次（盲测 RB-2 形态）——每次回滚后记账都是装配前的值、不累加，第三次恰交付一次', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ injectFailsAt: [1, 2] });
    const accepted = rrAccepted(rig);
    await rig.readyJob('job-r2', 'BODY-RB2');
    assert.equal(rig.calls.inject.length, 1, '前置：第一次 inject 被拒');
    assert.deepEqual(rrBatch(rig), [4000, 0], '第一次回滚后：全额、零条目（修前 3992／1）');
    await review(rig);
    assert.equal(rig.calls.inject.length, 2, '前置：第二次 inject 被拒');
    assert.deepEqual(rrBatch(rig), [4000, 0], '第二次回滚后仍是装配前的值（退还不累加）');
    await review(rig);
    assert.equal(rrCount(accepted.map(textOf), 'BODY-RB2'), 1, '第三次恰交付一次');
    assert.deepEqual(rrBatch(rig), [3992, 1], '接受后的记账＝一次装配');
    assert.deepEqual(ledger.jobs.get('job-r2').deliveredFact, { via: 'message' }, '交付事实为完成消息');
  } finally {
    warn.restore();
  }
});

hostTest('RR-R3：空闲合并投递被拒一次（盲测 RB-3 形态）——整队回滚后记账恢复，下一次复查仍合并为一条、两份正文各恰一次、零说明', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ budget: 100, status: 'idle' });
    rrRefuseFollowupOnce(rig); // 先装拒绝装置，再在其外记录宿主实际接受的消息
    const accepted = rrAccepted(rig);
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-r3a', 'A'.repeat(60));
    await rig.readyJob('job-r3b', `H3${'h'.repeat(30)}M3${'m'.repeat(30)}T3`); // 66 字符：余 40，省略 26
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, '前置：单条合并 followup 被拒');
    for (const id of ['job-r3a', 'job-r3b']) {
      const entry = ledger.jobs.get(id);
      assert.ok(entry.deliveredFact === null && entry.claimedBy === null && entry.buffer !== '', `${id} 整队回滚`);
    }
    assert.deepEqual(rrBatch(rig), [100, 0], '整队回滚后两次装配的计费都退还（修前 0／2）');
    await review(rig);
    assert.equal(accepted.length, 1, '下一次复查合并为一条消息');
    const text = textOf(accepted[0]);
    assert.equal(rrCount([text], 'A'.repeat(60)), 1, '第一份正文恰一次（未截断）');
    assert.ok(text.includes('H3') && text.includes('T3') && !text.includes('M3'), '第二份正文按 40 字符首尾保留');
    assert.equal(RR_NOTE.test(text), false, '零说明（修前：余额为零，两份都只能投延后说明）');
    assert.deepEqual(rrBatch(rig), [0, 2], '接受后的记账＝两次装配');
  } finally {
    warn.restore();
  }
});

hostTest('RR-R4：等待出口装配后抛错（盲测 RB-5 形态，带一次性 result）——回滚后记账等于装配前，出口清理的让位复查经完成消息投出正文恰一次、零说明，宿主读取 1 次', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ budget: 100 });
    const accepted = rrAccepted(rig);
    const chunks = `H4${'h'.repeat(50)}M4${'m'.repeat(50)}T4`;
    const result = 'RES_END_R4';
    const body = `${chunks}\n${result}`; // 117 字符：份额 100，省略 17 个 m
    const reads = rrCountHostReads(rig, 'job-r4');
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-r4', chunks, undefined, { result });
    const entry = ledger.jobs.get('job-r4');
    assert.equal(entry.buffer, body, '前置：缓冲＝增量＋换行＋一次性 result');
    const first = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-r4'] });
    assert.equal(first.delivered.length, 1, '前置：等待载体装配该条目');
    assert.deepEqual(rrBatch(rig), [0, 1], '前置：装配后份额用尽');
    ledger.undoClaim(rig.OWNER, first.delivered); // 出口 catch 的回滚（装配后抛错）
    assert.deepEqual(rrBatch(rig), [100, 0], '回滚后记账等于装配前（修前 0／1）');
    assert.deepEqual(rrSnapshot(entry), { fact: null, claimedBy: null, buffer: body }, '事实、认领、缓冲回到装配前');
    await ledger.releaseWait(token, rig.OWNER); // 出口 finally 的 releaseWait → 让位终局复查
    assert.equal(accepted.length, 1, '复查经完成消息投出恰一条');
    const text = textOf(accepted[0]);
    assert.ok(text.includes('H4') && text.includes('T4'), '截断正文（100 字符）首尾保留');
    assert.equal(RR_NOTE.test(text), false, '零说明（修前：余额为零，只能投延后说明）');
    assert.deepEqual(rrBatch(rig), [0, 1], '接受后的记账＝这一次装配');
    // 关批后经等待领取省略的 17 个字符：宿主读取不再发生（一次性 result 不重读）。
    fireClaimed(rig);
    firePreStep(rig);
    const token2 = ledger.claimWait(rig.OWNER);
    const rest = ledger.collectBatch(rig.OWNER, {});
    await ledger.releaseWait(token2, rig.OWNER);
    assert.deepEqual(rest.delivered.map((one) => one.jobId), ['job-r4'], '省略部分经等待载体领取');
    const carriers = [text, ...rest.delivered.map((one) => one.text)];
    for (const marker of ['H4', 'M4', 'T4', result]) {
      assert.equal(rrCount(carriers, marker), 1, `${marker} 全部载体合计恰一次`);
    }
    assert.equal(entry.buffer, '', '领取后缓冲为空');
    assert.equal(reads.count, 1, '宿主读取恰 1 次（一次性 result 不重读）');
  } finally {
    warn.restore();
  }
});

hostTest('RR-R5：让出批次回滚（盲测 RB-9 形态）——两条就绪正文的计费与名额退还，让位复查投出两份正文加一条说明，关批后第三份经等待领取恰一次', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ budget: 100 });
    const accepted = rrAccepted(rig);
    const hold = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-r5y', 'Y'.repeat(60));
    await rig.readyJob('job-r5w', 'W'.repeat(40));
    await rig.readyJob('job-r5z', 'Z'.repeat(50));
    assert.equal(rig.calls.inject.length, 0, '前置：持有等待期间没有完成消息');
    const token = ledger.claimWait(rig.OWNER);
    const assembled = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-r5y', 'job-r5w'] });
    assert.deepEqual(assembled.delivered.map((one) => one.jobId).sort(), ['job-r5w', 'job-r5y'],
      '前置：让出批次装配 Y、W');
    assert.deepEqual(assembled.deferred, ['job-r5z'], '前置：Z 额度不足延后');
    assert.deepEqual(rrBatch(rig), [0, 2], '前置：份额用尽、两个条目');
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 0, '前置：占位的等待在场，releaseWait 不复查');
    ledger.undoClaim(rig.OWNER, assembled.delivered); // 让出出口 catch 的回滚
    assert.deepEqual(rrBatch(rig), [100, 0], '回滚后记账等于装配前（修前 0／2）');
    for (const id of ['job-r5y', 'job-r5w']) {
      const entry = ledger.jobs.get(id);
      assert.ok(entry.deliveredFact === null && entry.claimedBy === null, `${id} 事实与认领回到装配前`);
    }
    await ledger.releaseWait(hold, rig.OWNER); // 让位终局复查
    const texts = accepted.map(textOf);
    assert.equal(texts.length, 3, '同窗接受三条完成消息');
    assert.ok(texts[0].includes('job-r5y') && texts[1].includes('job-r5w'), '前两条是 Y、W 的正文');
    assert.equal(texts.slice(0, 2).some((one) => RR_NOTE.test(one)), false, '前两条没有说明');
    assert.ok(texts[2].includes('job-r5z') && RR_NOTE.test(texts[2]), '第三条是 Z 的延后说明');
    assert.deepEqual(rrBatch(rig), [0, 2], '接受后的记账＝两次装配');
    fireClaimed(rig);
    firePreStep(rig);
    const token2 = ledger.claimWait(rig.OWNER);
    const rest = ledger.collectBatch(rig.OWNER, {});
    await ledger.releaseWait(token2, rig.OWNER);
    assert.deepEqual(rest.delivered.map((one) => one.jobId), ['job-r5z'], 'Z 经等待载体领取');
    const carriers = [...texts, ...rest.delivered.map((one) => one.text)];
    for (const [marker, label] of [['Y'.repeat(60), 'Y 正文'], ['W'.repeat(40), 'W 正文'], ['Z'.repeat(50), 'Z 正文']]) {
      assert.equal(rrCount(carriers, marker), 1, `${label}全部载体合计恰一次`);
    }
  } finally {
    warn.restore();
  }
});

hostTest('RR-R6a：让出出口回滚（真实 async_workflow：到期让出时 releaseWait 抛错）——两条就绪正文的计费与名额退还，让位复查投出两条正文各恰一次、零说明', async () => {
  const rig = await buildRig('rr-r6a', [], { maxResultChars: 100 });
  const owner = rig.parent.id;
  const warn = captureWarn();
  let hold = null;
  try {
    hold = ledger.claimWait(owner);
    const handles = [];
    for (const name of ['rr-r6a-a', 'rr-r6a-b']) {
      handles.push(await rig.workflow.execute(
        { ...WF_ARGS, yield_ms: 20, meta: { name, description: 'yield batch rollback' } }, rig.exec()));
    }
    rig.finisher(0, { proof: 'RR_R6A_A' });
    rig.finisher(1, { proof: 'RR_R6A_B' });
    await sleep(150); // 结算读取：活等待在场，两条完成消息都让位
    assert.equal(rig.injections.length, 0, '前置：持有等待期间没有完成消息');
    const entries = handles.map((handle) => ledger.jobs.get(handle.job_id));
    const before = entries.map(rrSnapshot);
    assert.ok(before.every((one) => one.fact === null && one.buffer.length > 0), '前置：两条就绪、未交付');
    assert.equal(new Set(before.map((one) => one.buffer)).size, 2, '前置：两条正文互不相同');
    await rrYieldWithReleaseFailure(() => rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 20, meta: { name: 'rr-r6a-carrier', description: 'yield batch rollback' } }, rig.exec()));
    await rrAssertYieldRefund(owner, hold, rig.injections, entries, before);
    hold = null;
  } finally {
    delete ledger.releaseWait;
    if (hold !== null) await ledger.releaseWait(hold, owner);
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RR-R6b：让出出口回滚（真实 async_run：到期让出时 releaseWait 抛错）——两条就绪正文的计费与名额退还，让位复查投出两条正文各恰一次、零说明', async () => {
  const rig = await rrRunRig('r6b', { maxResultChars: 100 });
  const owner = rig.parent.id;
  const warn = captureWarn();
  let hold = null;
  try {
    hold = ledger.claimWait(owner);
    const handles = [];
    for (const command of ['rr-r6b-one', 'rr-r6b-two']) {
      const handle = await rig.runTool.execute(
        { command, description: `rr ${command}`, yield_ms: 20 }, rig.exec());
      assert.equal(handle.status, 'running', '前置：预算内未结算，转后台');
      handles.push(handle);
    }
    // 轮询真注册表到终态，再由账本读取（活等待在场：完成消息让位）。
    for (const handle of handles) {
      let row = null;
      for (let i = 0; i < 100 && row === null; i += 1) {
        await sleep(20);
        const found = rig.ctx.jobs.list(owner).find((candidate) => candidate?.id === handle.job_id);
        if (found !== undefined && ['completed', 'killed', 'failed'].includes(found.status)) row = found;
      }
      assert.ok(row !== null, '前置：轮询到终态');
      await ledger.readSettled(handle.job_id);
    }
    assert.equal(rig.injections.length, 0, '前置：持有等待期间没有完成消息');
    const entries = handles.map((handle) => ledger.jobs.get(handle.job_id));
    const before = entries.map(rrSnapshot);
    assert.ok(before.every((one) => one.fact === null && one.buffer.length > 0), '前置：两条就绪、未交付');
    assert.equal(new Set(before.map((one) => one.buffer)).size, 2, '前置：两条正文互不相同');
    await rrYieldWithReleaseFailure(() => rig.runTool.execute(
      { command: 'rr-r6b-long-carrier', description: 'rr carrier', yield_ms: 20 }, rig.exec()));
    await rrAssertYieldRefund(owner, hold, rig.injections, entries, before);
    hold = null;
  } finally {
    delete ledger.releaseWait;
    if (hold !== null) await ledger.releaseWait(hold, owner);
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RR-R7：迟到凭据（装配已被接受，关批与步边界之后才回滚）——零退还：新批记账不变，旧批对象也不被改写', async () => {
  // 生产里装配被接受后局部队列已释放、凭据不再可达；本例直驱 undoClaim，只为
  // 钉住「只对主体当前的开放批退还」的判定。
  const rig = sRig({ budget: 100 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-r7', 'R'.repeat(60));
  const first = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-r7'] });
  const oldBatch = ledger.subjects.get(rig.OWNER).batch;
  await ledger.releaseWait(token, rig.OWNER);
  assert.deepEqual([oldBatch.remaining, oldBatch.items], [40, 1], '前置：等待载体提交，装配的计费在批');
  fireClaimed(rig);
  firePreStep(rig);
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null, '前置：领取与步边界证据关批');
  const hold = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-r7b', 'B'.repeat(10));
  ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-r7b'] });
  const newBatch = ledger.subjects.get(rig.OWNER).batch;
  assert.notEqual(newBatch, oldBatch, '前置：下一批是新对象');
  assert.deepEqual([newBatch.remaining, newBatch.items], [90, 1], '前置：新批按全额开（等待返回不入尾部）');
  ledger.undoClaim(rig.OWNER, first.delivered); // 迟到凭据
  assert.deepEqual([newBatch.remaining, newBatch.items], [90, 1], '新批记账不变（零退还）');
  assert.deepEqual([oldBatch.remaining, oldBatch.items], [40, 1], '旧批对象不被改写');
  await ledger.releaseWait(hold, rig.OWNER);
});

hostTest('RR-R8：同一份凭据连续两次回滚——只退一次', async () => {
  const rig = sRig({ budget: 100 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-r8', 'E'.repeat(60));
  const first = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-r8'] });
  const batch = ledger.subjects.get(rig.OWNER).batch;
  assert.deepEqual([batch.remaining, batch.items], [40, 1], '前置：装配扣减');
  ledger.undoClaim(rig.OWNER, first.delivered);
  assert.deepEqual([batch.remaining, batch.items], [100, 0], '第一次回滚退还');
  ledger.undoClaim(rig.OWNER, first.delivered);
  assert.deepEqual([batch.remaining, batch.items], [100, 0], '第二次回滚不再退还（去掉只退一次的标记时为 160／0）');
  await ledger.releaseWait(token, rig.OWNER);
});

hostTest('RR-R9：恢复条目被拒——退还切片字符与条目名额，recoveryAssembled 保持（同批不再装配恢复条目），游标回退', () => {
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rr-r9-owner-${rcSuffix()}`;
    const entry = seedTerminalJob(ctx, owner, 'rr-r9-job', { maxResultChars: 4000, agentLang: 'en' }, 'v'.repeat(80));
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }); // 建主体＋份额 1 在册
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    entry.config = { maxResultChars: 40, agentLang: 'en' }; // 恢复批按 40 额度开：切片 40/80
    assert.equal(ledger.stageRecovery('rr-r9-job', owner)?.tier, 1, '前置：份额 1 可恢复');
    const item = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    const batch = subject.batch;
    assert.ok(item !== undefined && item.chars === 40, '前置：恢复切片 40/80');
    assert.deepEqual([batch.remaining, batch.items, batch.recoveryAssembled], [0, 1, true],
      '前置：切片占满额度、计一个条目');
    ledger.undoClaim(owner, [item]);
    assert.deepEqual([batch.remaining, batch.items, batch.recoveryAssembled], [40, 0, true],
      '退还切片字符与条目名额；recoveryAssembled 保持（修前 0／1）');
    assert.equal(subject.recoveryStreams.get('rr-r9-job')?.offset, 0, '游标回退到装配前起点（既有判据）');
    // 被拒的恢复条目留到下一批再装：同批再来的恢复请求不装配（recoveryAssembled 未复位）。
    assert.equal(ledger.stageRecovery('rr-r9-job', owner)?.tier, 1, '份额 1 仍可恢复');
    const again = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.equal(again.delivered.some((one) => one.recovery === true), false, '同一批不再装配恢复条目');
    assert.deepEqual([batch.remaining, batch.items], [40, 0], '同批的恢复请求不改变记账');
  } finally {
    resetDeliveryLedger();
  }
});

hostTest('RR-R10a：读取失败注记被拒（完成消息载体）——回滚退还条目名额、字符按 0 退，注记占位复位、缓冲不变，下一次复查重投注记', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ injectFailsAt: 1, budget: 100 });
    const accepted = rrAccepted(rig);
    rig.reads.set('job-r10a', { chunks: [] }); // 注册表行在册（已结算）；读取由下方装置抛错
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-r10a', rig.OWNER);
    ledger.jobs.get('job-r10a').buffer = 'KEPT_R10A'; // 已消费未交付的增量：回滚不得清空
    rrFailReadOnce(rig, 'job-r10a');
    await ledger.readSettled('job-r10a');
    const entry = ledger.jobs.get('job-r10a');
    assert.equal(rig.calls.inject.length, 1, '前置：注记的 inject 被拒');
    assert.equal(entry.readFailed, true, '前置：读取失败已记');
    assert.deepEqual(rrBatch(rig), [100, 0], '回滚退还条目名额、字符按 0 退（修前 100／1）');
    assert.equal(entry.readFailedNoted, false, '注记占位复位');
    assert.equal(entry.buffer, 'KEPT_R10A', '缓冲不变（注记的回滚走保缓冲分支）');
    await review(rig);
    assert.equal(accepted.length, 1, '下一次复查重投注记恰一条');
    assert.match(textOf(accepted[0]), /\[read failed\] job-r10a/, '重投的是读取失败注记');
    assert.deepEqual(rrBatch(rig), [100, 1], '接受后的记账＝一个条目、零字符');
  } finally {
    warn.restore();
  }
});

hostTest('RR-R10b：读取失败注记被拒（等待载体）——回滚退还条目名额、字符按 0 退，注记占位复位', async () => {
  const rig = sRig({ budget: 100 });
  const token = ledger.claimWait(rig.OWNER);
  rig.reads.set('job-r10b', { chunks: [] }); // 注册表行在册（已结算）；读取由下方装置抛错
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-r10b', rig.OWNER);
  ledger.jobs.get('job-r10b').buffer = 'KEPT_R10B';
  rrFailReadOnce(rig, 'job-r10b');
  await ledger.readSettled('job-r10b');
  assert.equal(rig.calls.inject.length, 0, '前置：活等待在场，没有完成消息');
  const assembled = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-r10b'] });
  assert.equal(assembled.delivered.length, 1, '前置：等待载体装配一条');
  assert.equal(assembled.delivered[0].readFailed, true, '前置：等待载体装配的是读取失败注记');
  assert.deepEqual(rrBatch(rig), [100, 1], '前置：注记占一个条目名额、零字符');
  ledger.undoClaim(rig.OWNER, assembled.delivered);
  assert.deepEqual(rrBatch(rig), [100, 0], '回滚退还条目名额、字符按 0 退（修前 100／1）');
  assert.equal(ledger.jobs.get('job-r10b').readFailedNoted, false, '注记占位复位');
  assert.equal(ledger.jobs.get('job-r10b').buffer, 'KEPT_R10B', '缓冲不变');
  await ledger.releaseWait(token, rig.OWNER);
});

hostTest('RR-R14：忙路径部分回滚（队列为 A、B，B 的注入被拒）——只退失败项：A 的计费与名额保留，下一次复查只补投 B', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ injectFailsAt: 2, budget: 200 });
    const accepted = rrAccepted(rig);
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-r14a', 'A'.repeat(60));
    await rig.readyJob('job-r14b', 'B'.repeat(40));
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 2, '前置：两次 inject 尝试，第二次被拒');
    assert.deepEqual(ledger.jobs.get('job-r14a').deliveredFact, { via: 'message' }, '前置：A 已交付');
    const b = ledger.jobs.get('job-r14b');
    assert.ok(b.deliveredFact === null && b.buffer === 'B'.repeat(40), '前置：B 回滚');
    assert.deepEqual(rrBatch(rig), [140, 1], '只退 B：记账＝全额减 A 的计费（不退时 100／2，连 A 一起退时 200／0）');
    await review(rig);
    const texts = accepted.map(textOf);
    assert.equal(texts.length, 2, '累计接受两条完成消息');
    assert.ok(texts[0].includes('job-r14a') && texts[1].includes('job-r14b'), '下一次复查只补投 B');
    assert.equal(rrCount(texts, 'A'.repeat(60)), 1, 'A 正文合计恰一次');
    assert.equal(rrCount(texts, 'B'.repeat(40)), 1, 'B 正文合计恰一次');
    assert.deepEqual(rrBatch(rig), [100, 2], '接受后的记账＝两次装配');
  } finally {
    warn.restore();
  }
});

hostTest('RR-R15a：回显份额随正文份额一起退还（fullCommandEcho；正文加回显的注入被拒一次）——回滚后计费回到装配前、一次性状态已清，重投时原文重新附上', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ injectFailsAt: 1, budget: 100, fullCommandEcho: true });
    const accepted = rrAccepted(rig);
    const echoText = 'ECHO-R15A-COMMAND-ORIGINAL';
    await rig.readyJob('job-r15a', 'B'.repeat(40), undefined, undefined, { echoText, echoKind: 'command' });
    assert.equal(rig.calls.inject.length, 1, '前置：inject 被拒');
    const entry = ledger.jobs.get('job-r15a');
    assert.equal(entry.echoAttached, false, '回滚清一次性状态');
    assert.deepEqual(rrBatch(rig), [100, 0], '回滚后计费回到装配前（只退正文份额时 60／0；修前 34／1）');
    await review(rig);
    assert.equal(accepted.length, 1, '重投恰一条');
    const text = textOf(accepted[0]);
    assert.equal(rrCount([text], 'B'.repeat(40)), 1, '正文恰一次');
    assert.equal(rrCount([text], echoText), 1, '原文重新附上、恰一次');
    assert.deepEqual(rrBatch(rig), [100 - 40 - echoText.length, 1], '接受后的记账＝正文份额＋回显份额');
  } finally {
    warn.restore();
  }
});

hostTest('RR-R15b：空正文条目的回显份额退还（fullCommandEcho；空正文加回显的注入被拒一次）——名额与回显字符都回滚，重投时原文重新附上', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ injectFailsAt: 1, budget: 100, fullCommandEcho: true });
    const accepted = rrAccepted(rig);
    const echoText = 'ECHO-R15B-SCRIPT-ORIGINAL';
    await rig.readyJob('job-r15b', '', undefined, undefined, { echoText, echoKind: 'script' });
    assert.equal(rig.calls.inject.length, 1, '前置：inject 被拒');
    const entry = ledger.jobs.get('job-r15b');
    assert.ok(entry.deliveredFact === null && entry.echoAttached === false, '回滚清事实与一次性状态');
    assert.deepEqual(rrBatch(rig), [100, 0], '回滚后计费回到装配前（空正文凭据不带计费时 75／0；修前 75／1）');
    await review(rig);
    assert.equal(accepted.length, 1, '重投恰一条');
    const text = textOf(accepted[0]);
    assert.ok(text.includes('job-r15b'), '状态行在场');
    assert.equal(rrCount([text], echoText), 1, '原文重新附上、恰一次');
    assert.deepEqual(rrBatch(rig), [100 - echoText.length, 1], '接受后的记账＝回显份额＋一个条目');
  } finally {
    warn.restore();
  }
});

hostTest('RR-OUTPUTS：回滚退还凭据只留在账本内部——让出返回（delivered／outputs）与点名等待返回（outputs／trigger）都不携带内部字段', async () => {
  const rig = await buildRig('rr-outputs', [], { maxResultChars: 4000 });
  const owner = rig.parent.id;
  const INTERNAL_KEYS = /"(batch|charged|original|remainder|refunded|factBefore)"/;
  let hold = null;
  try {
    hold = ledger.claimWait(owner);
    const first = await rig.workflow.execute({ ...WF_ARGS, yield_ms: 20 }, rig.exec());
    rig.finisher(0);
    await sleep(150); // 结算读取：活等待在场，完成消息让位
    const yielded = await rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 20, meta: { name: 'rr-outputs-carrier', description: 'outputs projection' } }, rig.exec());
    assert.equal(yielded.status, 'running', '前置：第二次调用让出');
    assert.deepEqual(yielded.delivered.map((one) => one.job_id), [first.job_id], '前置：让出返回携带同主体的就绪条目');
    assert.equal(yielded.outputs.length, 1, '前置：条目投影在场');
    assert.doesNotMatch(JSON.stringify(yielded), INTERNAL_KEYS, '让出返回不携带内部凭据字段');
    // 点名等待返回：第二条作业在活等待下就绪，零等待点名经等待载体交付。
    const second = await rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 20, meta: { name: 'rr-outputs-second', description: 'outputs projection' } }, rig.exec());
    rig.finisher();
    await sleep(150);
    const body = ledger.jobs.get(second.job_id).buffer;
    assert.ok(body.length > 0, '前置：第二条作业就绪');
    const picked = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: second.job_id }] }, rig.exec());
    assert.ok((picked.output ?? '').includes(body), '前置：点名返回携带该作业正文');
    assert.doesNotMatch(JSON.stringify(picked), INTERNAL_KEYS, '点名等待返回不携带内部凭据字段');
  } finally {
    if (hold !== null) await ledger.releaseWait(hold, owner);
    await rig.dispose();
  }
});

// ═══ 接受点按条各自成立（设计 §2.6 在途仲裁；盲测 A1／A3／A13 的真实路径）═══
//
// 冲刷的两条 catch 只撤销尚未被宿主接受的 send（queue.slice(acceptedCount)）：
// 忙路径每条 inject 正常返回、空闲路径 followup 正常返回即为接受点。此前外层
// catch 对整队 undoClaim，后一条载体构造抛错或某条在接受点释放认领抛错时，
// 已入箱的正文被回滚、下次复查重复投递（需求 2.2.5「只出现一次」）。

/** 主体尾部登记的读数 `[条数, 字符合计, 条目合计]`。 */
const acceptedTail = (rig) => {
  const tail = [...(ledger.subjects.get(rig.OWNER)?.unclaimedSends ?? new Map()).values()];
  return [tail.length, tail.reduce((sum, one) => sum + one.chars, 0), tail.reduce((sum, one) => sum + one.items, 0)];
};

/** 无周期串：第 i 个字符取自互质步长的字母表游走，原文的任何真前缀都不等于
 * 它的中段——回滚复原判别（`startsWith(remainder)`）不会假匹配。 */
const aperiodic = (length) => Array.from({ length }, (_, i) => String.fromCharCode(65 + ((i * 7) % 26))).join('');

hostTest('S8 忙路径后一条载体构造抛错：已接受正文不回滚（盲测 A1 形态，REL-SEND-01）', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ budget: 100, constructFailsAt: 2 });
    const accepted = rrAccepted(rig);
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-s8a', 'A'.repeat(60));
    await rig.readyJob('job-s8b', 'B'.repeat(20));
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 1, 'inject 恰 1 次（第 2 条在构造期抛错，未到通道）');
    const a = ledger.jobs.get('job-s8a');
    const b = ledger.jobs.get('job-s8b');
    assert.deepEqual(a.deliveredFact, { via: 'message' }, 'A 已被宿主接受：事实保持（修前回滚清空）');
    assert.equal(a.buffer, '', 'A 缓冲保持为空（修前复原为 60 字符原文）');
    assert.ok(b.deliveredFact === null && b.claimedBy === null, 'B 构造失败：事实空、认领撤销');
    assert.equal(b.buffer, 'B'.repeat(20), 'B 正文按原文退回缓冲');
    assert.deepEqual(rrBatch(rig), [40, 1], '只退 B：记账＝全额减 A 的计费（修前连 A 一起退：100／0）');
    assert.deepEqual(acceptedTail(rig), [1, 60, 1], '尾部 1 条：A 的登记在册');
    assert.ok(warn.lines.some((line) => line.includes('message construct #2 refused')), '诊断行记录构造失败');
    await review(rig);
    const texts = accepted.map(textOf);
    assert.equal(texts.length, 2, '复查后累计接受两条完成消息');
    assert.equal(rrCount(texts, 'A'.repeat(60)), 1, 'A 正文合计恰一次（修前复查后再投：2 次）');
    assert.equal(rrCount(texts, 'B'.repeat(20)), 1, 'B 正文合计恰一次');
    assert.deepEqual(rrBatch(rig), [20, 2], '接受后的记账＝两次装配');
    assert.deepEqual(acceptedTail(rig), [2, 80, 2], '尾部 2 条共 80 字符（修前 A 重复登记：140）');
  } finally {
    warn.restore();
  }
});

hostTest('S8-对照 首条载体构造抛错：整队回滚不变', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ budget: 100, constructFailsAt: 1 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-s8ca', 'A'.repeat(60));
    await rig.readyJob('job-s8cb', 'B'.repeat(20));
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 0, '首条在构造期抛错：零通道调用');
    for (const id of ['job-s8ca', 'job-s8cb']) {
      const entry = ledger.jobs.get(id);
      assert.ok(entry.deliveredFact === null && entry.claimedBy === null, `${id} 整队回滚：事实空、认领撤销`);
      assert.notEqual(entry.buffer, '', `${id} 正文退回缓冲`);
    }
    assert.deepEqual(rrBatch(rig), [100, 0], '记账回到装配前');
    assert.deepEqual(acceptedTail(rig), [0, 0, 0], '尾部零登记');
  } finally {
    warn.restore();
  }
});

hostTest('S9 忙路径接受点释放认领抛错：该条视为已接受，只回滚其后', async () => {
  const warn = captureWarn();
  const rig = sRig({ budget: 100, releaseFailsAt: 1 });
  try {
    const accepted = rrAccepted(rig);
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-s9a', 'A'.repeat(60));
    await rig.readyJob('job-s9b', 'B'.repeat(20));
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 1, 'inject 恰 1 次：A 已入箱，抛错在接受点之后、B 未构造');
    const a = ledger.jobs.get('job-s9a');
    const b = ledger.jobs.get('job-s9b');
    assert.deepEqual(a.deliveredFact, { via: 'message' }, 'A 事实保持（修前整队回滚清空）');
    assert.equal(a.buffer, '', 'A 缓冲保持为空');
    assert.equal(a.claimedBy, null, 'A 认领已清（抛错点在认领清除之后）');
    const shares = ledger.subjects.get(rig.OWNER).recoveries.get('job-s9a') ?? [];
    assert.equal(shares.length, 0, 'A 的份额未登记（抛错在份额入册之前；按已知限制登记）');
    assert.deepEqual(acceptedTail(rig), [1, 60, 1], 'A 的尾部登记在册');
    assert.ok(b.deliveredFact === null && b.claimedBy === null, 'B 回滚：事实空、认领撤销');
    assert.equal(b.buffer, 'B'.repeat(20), 'B 正文退回缓冲');
    assert.deepEqual(rrBatch(rig), [40, 1], '只退 B 的计费与名额');
    assert.ok(warn.lines.some((line) => line.includes('claim release refused')), '诊断行记录接受点抛错');
    // DELIVERY-LOG-01：A 已被宿主接受，日志不得把它写成整条发送失败。
    assert.ok(warn.lines.some((line) => line.includes('1/2 already accepted by the host')),
      '日志写明第 1 条已接受');
    assert.ok(!warn.lines.some((line) => line.includes('completion delivery for at-s-owner failed:')),
      '已接受形态不得写成 failed（误报发送失败）');
    await review(rig);
    const texts = accepted.map(textOf);
    assert.equal(rrCount(texts, 'A'.repeat(60)), 1, 'A 正文合计恰一次（修前回滚后再投：2 次）');
    assert.equal(rrCount(texts, 'B'.repeat(20)), 1, 'B 正文合计恰一次');
    assert.deepEqual(rrBatch(rig), [20, 2], '接受后的记账＝两次装配');
  } finally {
    rig.restoreClock();
    warn.restore();
  }
});

hostTest('S10 空闲路径 followup 后释放认领抛错：零回滚、逐 send 承接、截断续段仍可取', async () => {
  const warn = captureWarn();
  const rig = sRig({ status: 'idle', budget: 200, releaseFailsAt: 1 });
  try {
    const token = ledger.claimWait(rig.OWNER);
    const textB = aperiodic(150);
    await rig.readyJob('job-s10a', aperiodic(60));
    await rig.readyJob('job-s10b', textB);
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, 'followup 恰 1 次（整队合并）');
    const merged = rig.calls.followup[0];
    const a = ledger.jobs.get('job-s10a');
    const b = ledger.jobs.get('job-s10b');
    const subject = ledger.subjects.get(rig.OWNER);
    assert.deepEqual(a.deliveredFact, { via: 'message' }, 'A 事实保持（修前整队回滚清空）');
    assert.equal(a.buffer, '', 'A 缓冲保持为空');
    assert.equal(a.claimedBy, null, 'A 认领已清');
    assert.equal((subject.recoveries.get('job-s10a') ?? []).length, 0, 'A 的份额未登记（抛错 send）');
    assert.deepEqual(b.deliveredFact, { via: 'message', partial: true }, 'B 事实保持：截断交付（修前清空）');
    assert.equal(b.buffer.length, 10, 'B 缓冲为 10 字符省略中段（150−140）');
    assert.ok(textB.includes(b.buffer), 'B 的余段是原文中段（首尾已随合并消息投出）');
    assert.equal(b.claimedBy, null, 'B 认领已清（逐 send 承接：A 抛错不中断 B 的释放；修前 B 滞留 message）');
    const sharesB = subject.recoveries.get('job-s10b') ?? [];
    assert.equal(sharesB.length, 1, 'B 的份额 1 份（A 抛错不影响 B 的登记）');
    assert.equal(sharesB[0].via, 'message', 'B 的份额按完成消息载体登记');
    assert.equal(sharesB[0].messageId, merged.id, 'B 的份额按合并消息 id 关联载体');
    assert.deepEqual(rrBatch(rig), [0, 2], '记账＝两次装配（修前退还整队：200／0）');
    assert.deepEqual(acceptedTail(rig), [1, 200, 2], '尾部 1 条：合并消息 id、200 字符、2 条目');
    assert.equal([...subject.unclaimedSends.keys()][0], merged.id, '合并消息的尾部登记在册');
    assert.ok(warn.lines.some((line) => line.includes('claim release refused')), '诊断行记录接受点抛错');
    // DELIVERY-LOG-01：整队合并消息已被宿主接受（followup 正常返回），日志须
    // 写明 2/2 已接受，不得写成发送失败。
    assert.ok(warn.lines.some((line) => line.includes('2/2 already accepted by the host')),
      '日志写明整队 2/2 已接受');
    assert.ok(!warn.lines.some((line) => line.includes('completion delivery for at-s-owner failed:')),
      '已接受形态不得写成 failed（误报发送失败）');
    // 领取后点名续取：合并消息出册关批，新批取回 B 的余段；A 已完全交付不再取。
    const remainderB = b.buffer;
    assert.equal(remainderB.length, 10, '前置：续取前 B 的余段为 10 字符');
    fireClaimed(rig);
    assert.equal(subject.unclaimedSends.size, 0, '领取后合并消息出册');
    const again = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-s10b'] });
    assert.deepEqual(again.delivered.map((one) => one.jobId), ['job-s10b'], '点名续取只取 B 的余段（不含 A）');
    assert.equal(again.delivered[0].text, remainderB, '续段＝B 的 10 字符余段');
    assert.equal(ledger.jobs.get('job-s10b').buffer, '', '续取后 B 缓冲清空');
    assert.equal(rig.calls.followup.length, 1, 'followup 仍 1 次（无重复投递）');
  } finally {
    rig.restoreClock();
    warn.restore();
  }
});

hostTest('RR-R16 同一凭据连续两次回滚：缓冲不放大（盲测 A3 两腿）', async () => {
  for (const [label, length] of [['未截断腿', 60], ['截断腿', 150]]) {
    const rig = sRig({ budget: 100 });
    const token = ledger.claimWait(rig.OWNER);
    const original = aperiodic(length);
    await rig.readyJob(`job-r16-${String(length)}`, original);
    const first = ledger.collectBatch(rig.OWNER, { triggerJobIds: [`job-r16-${String(length)}`] });
    assert.equal(first.delivered.length, 1, `${label}前置：装配一条`);
    const entry = ledger.jobs.get(`job-r16-${String(length)}`);
    const batch = ledger.subjects.get(rig.OWNER).batch;
    assert.deepEqual([batch.remaining, batch.items], [100 - Math.min(length, 100), 1], `${label}前置：装配扣减（截断腿按份额 100 扣）`);
    ledger.undoClaim(rig.OWNER, first.delivered);
    assert.equal(entry.buffer, original, `${label}第一次回滚：缓冲＝原文`);
    ledger.undoClaim(rig.OWNER, first.delivered);
    assert.equal(entry.buffer, original, `${label}第二次回滚：缓冲仍＝原文（修前未截断腿 120）`);
    assert.equal(entry.deliveredFact, null, `${label}事实空`);
    assert.equal(entry.claimedBy, null, `${label}认领撤销`);
    assert.deepEqual([batch.remaining, batch.items], [100, 0], `${label}记账回到装配前（RR-R8 的只退一次不变）`);
    await ledger.releaseWait(token, rig.OWNER);
  }
});

/** 让出出口的返回构造抛错一次：先转交原 `releaseWait`（等待照常注销），再对第一
 * 条装配条目的 `terminal.detail` 置一次性抛错访问器——让出返回对象的 `terminalFacts`
 * 读 `detail` 时抛 `rr6c render boom` 一次（其后返回原值），按 jobs.js／workflow.js
 * 的真实路径触发返回构造段抛错。返回前包装已撤除。 */
const rrYieldWithConstructThrow = async (run, entries) => {
  const realReleaseWait = ledger.releaseWait;
  let armed = true;
  ledger.releaseWait = async (...args) => {
    const result = await realReleaseWait.apply(ledger, args);
    if (armed) {
      armed = false;
      const terminal = entries[0].terminal;
      const realDetail = terminal.detail;
      let thrown = false;
      Object.defineProperty(terminal, 'detail', {
        configurable: true, enumerable: true,
        get() {
          if (!thrown) { thrown = true; throw new Error('rr6c render boom'); }
          return realDetail;
        }
      });
    }
    return result;
  };
  let caught = '';
  try {
    await run();
  } catch (error) {
    caught = String(error?.message ?? error);
  } finally {
    delete ledger.releaseWait;
  }
  assert.match(caught, /rr6c render boom/, '前置：让出出口的返回构造抛错、调用以该错误拒绝');
};

hostTest('RR-R6c：让出出口返回构造抛错（真实 async_workflow）——按真实装配回滚，让位复查投出两条正文各恰一次、零说明', async () => {
  const rig = await buildRig('rr-r6c', [], { maxResultChars: 100 });
  const owner = rig.parent.id;
  const warn = captureWarn();
  let hold = null;
  try {
    hold = ledger.claimWait(owner);
    const handles = [];
    for (const name of ['rr-r6c-a', 'rr-r6c-b']) {
      handles.push(await rig.workflow.execute(
        { ...WF_ARGS, yield_ms: 20, meta: { name, description: 'yield construct rollback' } }, rig.exec()));
    }
    rig.finisher(0, { proof: 'RR_R6C_A' });
    rig.finisher(1, { proof: 'RR_R6C_B' });
    await sleep(150); // 结算读取：活等待在场，两条完成消息都让位
    assert.equal(rig.injections.length, 0, '前置：持有等待期间没有完成消息');
    const entries = handles.map((handle) => ledger.jobs.get(handle.job_id));
    const before = entries.map(rrSnapshot);
    assert.ok(before.every((one) => one.fact === null && one.buffer.length > 0), '前置：两条就绪、未交付');
    assert.equal(new Set(before.map((one) => one.buffer)).size, 2, '前置：两条正文互不相同');
    await rrYieldWithConstructThrow(() => rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 20, meta: { name: 'rr-r6c-carrier', description: 'yield construct rollback' } }, rig.exec()), entries);
    await rrAssertYieldRefund(owner, hold, rig.injections, entries, before);
    hold = null;
  } finally {
    delete ledger.releaseWait;
    if (hold !== null) await ledger.releaseWait(hold, owner);
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RR-R6d：让出出口返回构造抛错（真实 async_run）——按真实装配回滚，让位复查投出两条正文各恰一次、零说明', async () => {
  const rig = await rrRunRig('r6d', { maxResultChars: 100 });
  const owner = rig.parent.id;
  const warn = captureWarn();
  let hold = null;
  try {
    hold = ledger.claimWait(owner);
    const handles = [];
    for (const command of ['rr-r6d-one', 'rr-r6d-two']) {
      const handle = await rig.runTool.execute(
        { command, description: `rr ${command}`, yield_ms: 20 }, rig.exec());
      assert.equal(handle.status, 'running', '前置：预算内未结算，转后台');
      handles.push(handle);
    }
    for (const handle of handles) {
      let row = null;
      for (let i = 0; i < 100 && row === null; i += 1) {
        await sleep(20);
        const found = rig.ctx.jobs.list(owner).find((candidate) => candidate?.id === handle.job_id);
        if (found !== undefined && ['completed', 'killed', 'failed'].includes(found.status)) row = found;
      }
      assert.ok(row !== null, '前置：轮询到终态');
      await ledger.readSettled(handle.job_id);
    }
    assert.equal(rig.injections.length, 0, '前置：持有等待期间没有完成消息');
    const entries = handles.map((handle) => ledger.jobs.get(handle.job_id));
    const before = entries.map(rrSnapshot);
    assert.ok(before.every((one) => one.fact === null && one.buffer.length > 0), '前置：两条就绪、未交付');
    assert.equal(new Set(before.map((one) => one.buffer)).size, 2, '前置：两条正文互不相同');
    await rrYieldWithConstructThrow(() => rig.runTool.execute(
      { command: 'rr-r6d-long-carrier', description: 'rr carrier', yield_ms: 20 }, rig.exec()), entries);
    await rrAssertYieldRefund(owner, hold, rig.injections, entries, before);
    hold = null;
  } finally {
    delete ledger.releaseWait;
    if (hold !== null) await ledger.releaseWait(hold, owner);
    warn.restore();
    await rig.dispose();
  }
});

hostTest('RR-R17 同一凭据先按正文回滚、再以恢复凭据形态进入 undoClaim：恢复分支先于 undone 守卫，身份校验照常生效', () => {
  // 守卫放在恢复分支之后这一结构性质，用自然形态观测不到：恢复凭据二次到达在
  // 现行代码下本就是零操作（退还由 refunded 单独把关；身份校验要作废的推进记录
  // 已随首次回滚出册——RC-V1 锚定「不动游标、只丢自身记录」）。可观测的构造：同一
  // 凭据对象先以正文形态经产品自己的守卫回滚一次（打上 undone），再带上真实装配
  // 的恢复身份字段进入 undoClaim——恢复分支在前时身份校验照常回退游标；守卫挪到
  // 恢复分支之前时同一对象被拦下，游标与推进记录原样不动。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rr17-owner-${rcSuffix()}`;
    const entry = seedTerminalJob(ctx, owner, 'rr17-rec', { maxResultChars: 4000, agentLang: 'en' }, 'r'.repeat(80));
    seedTerminalJob(ctx, owner, 'rr17-txt', { maxResultChars: 4000, agentLang: 'en' }, 't'.repeat(20));
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }); // 建主体＋份额 1 在册
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    entry.config = { maxResultChars: 40, agentLang: 'en' };
    assert.equal(ledger.stageRecovery('rr17-rec', owner)?.tier, 1, '前置：第 1 档可恢复');
    const rec = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(rec !== undefined && rec.chars === 40, '前置：部分恢复 40/80');
    const stream = subject.recoveryStreams.get('rr17-rec');
    assert.ok(stream !== undefined && stream.offset === 40 && stream.advances.length === 1,
      '前置：流在偏移 40、推进记录 1 条');
    // 同一凭据对象第一次到达：正文形态（不带 original，走前置退回分支），由守卫标记。
    const credential = { jobId: 'rr17-txt', text: '' };
    ledger.undoClaim(owner, [credential]);
    // 第二次到达：恢复凭据形态，身份字段取自真实装配的恢复条目。
    Object.assign(credential, {
      recovery: true, jobId: 'rr17-rec',
      recoveryOrd: rec.recoveryOrd, recoveryFrom: rec.recoveryFrom, recoveryTo: rec.recoveryTo,
      recoveryInstance: rec.recoveryInstance
    });
    ledger.undoClaim(owner, [credential]);
    const after = subject.recoveryStreams.get('rr17-rec');
    assert.ok(after.offset === 0 && after.advances.length === 0,
      '恢复分支先于守卫：身份校验照常回退游标到装配前、清推进记录（守卫挪前则被拦：仍为偏移 40、记录 1 条）');
  } finally {
    ledger.disposeRow(ctx);
  }
});
