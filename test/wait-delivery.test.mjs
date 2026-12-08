/**
 * 一次性交付在**真实注册表**上的回归（判据 1/2/3；需求 §2.2.3/2.2.5/9.3.1、
 * 设计 §2.4/§2.6/§4.3）。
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
import { closeSync, openSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';
import { resolveConfig } from '../lib/config.js';
import { LATE_ANSWER_EVENT } from '../lib/interrupts.js';
import { JOB_RESULT_EVENT } from '../lib/delivery-sources.js';
import { t } from '../lib/text.js';
import { subagentContract } from '../lib/host-contract.js';
import { AgentTarget, resetAgentBaselines, describeEntry } from '../lib/wait-agent-target.js';
import { assertOutputShape, checkedTool, descendantRows, inboxPayload, unpinSubagentForm, validateJsonSchemaValue } from './_helpers.mjs';

// delivery.js 静态依赖 @deepseek-ai/dsh-llm（宿主链）——离线守卫禁止测试文件
// 静态闭包触达宿主链，与 workflow/wait 同走 loadOfflineSafe 动态装载。
const deliveryModule = await loadOfflineSafe('../lib/delivery.js');
const { ledger, resetDeliveryLedger, projectBatchEntry, terminalFacts, entryNoteLines, clampNote } = deliveryModule ?? {};
// PJ 系列（ACCEPT-PUBLIC-JOB-01 分册）直接消费 JobTarget 的入账/读取面——同样走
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
// PRESTEP-CHAIN-01b 载体路径腿用：宿主真实 agent 事件分派助手（agentEvents
// ＝scopeTarget 载体＋载荷融合 agent 的 waterfall 分派），依赖同自 rc.1 宿主树
// 解析；离线形态缺席时该腿与同锚用例自跳过。
const dshAgentModule = await loadOfflineSafe('@deepseek-ai/dsh-agent');
const { Context } = cordisModule ?? {};
const { LocalJobRegistry } = jobsLocalModule ?? {};
const { agentEvents } = dshAgentModule ?? {};
const hostTest = await hostTestFor(
  '../lib/workflow.js', '../lib/wait.js', '../lib/index.js', '../lib/jobs.js',
  '@deepseek-ai/cordis', '@deepseek-ai/dsh-jobs-local'
);
const agentEventsTest = await hostTestFor('@deepseek-ai/dsh-agent');

/**
 * 组装被测环境：真 Context + 真 LocalJobRegistry + 受控引擎替身。
 * `finisher()` 让引擎以 completed 结算（value 带 `AT_FINAL_PAYLOAD` 标记）。
 */
async function buildRig(label, childRows = [], options = {}) {
  // 每装置整体复位账本（与下方 t7Rig 同款）：账本是模块级单例，而装置每次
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
  // 子代理目录替身（形状行为用例，**双键**——设计 §7.4.7）：childRows 由调用方给
  // （catalog 行／判别联合行／诊断行三种形态都从这里进）；options.listChildren 可
  // 整替（挂起/抛错/竞速用例）。两键路由到**同一实现**——「恰一次」用例按两键合计
  // 计数（分派层按记忆化形态只取其一）；listDescendants 行按 rc.2+ 结构派生
  // parentId/depth（诊断行同样 depth:1）。options.listDescendants 可单独桥接
  // （T-ZW-1 真栈：rc.2 树无 listChildren，桥在场才造）。
  const childServiceImpl = options.listChildren === undefined ? async () => childRows : options.listChildren;
  base.provide('subagents', {
    listChildren: (owner, signal) => childServiceImpl(owner, signal),
    listDescendants: options.listDescendants !== undefined
      ? options.listDescendants
      : async (owner, signal) => descendantRows(owner, await childServiceImpl(owner, signal)),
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
  // options.runTool：补一个真实 `async_run` 工具（RR-R6b 的让出批次回滚腿，构造法
  // 同下方 t7Rig）。shell 替身起真实 node 子进程（脚本由 setScript 指定），进程句柄
  // 形状与宿主 shell 契约一致；子进程输出写临时文件、按偏移同步读回——带管道
  // stdio 的子进程在受限沙箱下被拒（spawn EPERM），文件形态同样给出真实的退出码、
  // 信号与时序。真实路由只有「命令文本 → 脚本」一处受控。
  let runTool = null;
  let setScript = null;
  let outputDir = null;
  if (options.runTool === true && typeof buildRunTool === 'function') {
    outputDir = await mkdtemp(join(tmpdir(), 'at-rr-run-'));
    const outputFile = join(outputDir, 'stdout.txt');
    let script = '';
    const outputText = () => {
      try {
        return readFileSync(outputFile, 'utf8');
      } catch {
        return '';
      }
    };
    const shell = {
      sandboxMode: undefined,
      resolve: (request) => ({ ...request }),
      execute: () => {
        const fd = openSync(outputFile, 'w');
        const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', fd, fd] });
        closeSync(fd);
        let killRequested = false;
        let emitted = 0;
        const proc = {
          status: 'running',
          exitCode: null,
          signal: null,
          done: new Promise((resolve) => {
            child.on('close', (code, signal) => {
              const byRequest = killRequested && signal === null;
              proc.exitCode = byRequest ? null : code;
              proc.signal = byRequest ? 'SIGTERM' : signal;
              proc.status = proc.signal !== null ? 'killed' : 'completed';
              resolve(proc);
            });
            child.on('error', () => {
              proc.status = 'failed';
              resolve(proc);
            });
          }),
          observed: {
            stdout: {
              readFrom: (from) => {
                const text = outputText();
                return { text: text.slice(Math.max(0, from)), nextOffset: text.length, lossy: false };
              }
            },
            stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }
          },
          readOutput: () => {
            const delta = emitted === 0 ? outputText() : '';
            emitted += 1;
            return { delta, lossy: false };
          },
          kill: () => {
            killRequested = true;
            child.kill('SIGTERM');
          }
        };
        return Promise.resolve(proc);
      }
    };
    runTool = checkedTool(buildRunTool({
      ...adapter,
      workingDirectory: { ensure: async () => '/at-rr-work' },
      shell,
      shellEnv: { collect: () => '' }
    }, resolveConfig({
      toolName: 'async_run', minYieldMs: 1, defaultYieldMs: 20, maxYieldMs: 1000
    })));
    setScript = (code) => { script = code; };
  }
  const exec = () => ({ agent: parent, signal: new AbortController().signal });
  return {
    ctx,
    parent,
    workflow,
    waiter,
    runTool,
    setScript,
    exec,
    followups,
    injections,
    finisher: (runIndex, value) => runs[runIndex === undefined ? runs.length - 1 : runIndex]
      ._finish({
        stopReason: 'completed', agentsStarted: 0,
        value: value === undefined ? { proof: 'AT_FINAL_PAYLOAD' } : value
      }),
    dispose: async () => {
      await ctx.jobs.disposeAll();
      detach();
      if (outputDir !== null) await rm(outputDir, { recursive: true, force: true });
    }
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
    assert.equal(subject.batch, null, '末个认领注销 ⇒ 复查后关批');
    // §2.6 输入代记账：续取发生在下一次模型输入（看到两个直付结果后才发
    // wait）——组稿边界（agent/pre-step）重置内容预算，续段才能以全额整装
    //（装置未挂行监听，事件重置以手工置代等价替代；同代合计约束由 RC-GEN 锚专证）。
    subject.generation.spent = 0;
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
    // 引擎替身无输出来源：手填运行中增量（账面形态与真增量同构，同 R58-n 装置形态）。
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

// R58-o（需求 9.3.1 混合目标行为区分）：合法混合多目标（job+agent ≥2 元素）的行为区分——
// 9.3.1「多目标任一满足即返回；返回时说明触发目标及其他目标的已知状态」。
// 此前仓库内 targets 用例全为单元素（多目标行为只经实例探针现证），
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

// RA-SPILL-LOCATOR（ACCEPT-SPILL-LOCATOR-01）：留存路径是定位数据，不是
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
  assert.ok(listedMany.length >= 1, '预算内至少列入一条（分页续取不永不可达）');
  assert.ok(listedMany.every((line) => /^Retained at the host-reported path: M\d+-x+$/.test(line)),
    '列出的留存行都完整（无中途截断）');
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

hostTest('子代理目录行形状（WAIT-DIR-UNKNOWN-01）：诊断行不构成关系证据也不构成查无——只有诊断行的指名目标按存在性未定交回（unconfirmed＋诊断 reason）', async () => {
  // 修前红：指名目标仅有诊断行（identity 丢失）时按 error.unknownAgent 查无
  // 拒绝——把「identity 未知」误写成「查无」（诊断行在场恰恰说明宿主认得这个
  // id、只是读不出身份）。修后（设计 §3.2.2 两面判据）：「确认查无」只由清单
  // 成功返回且不含该 id 的任何行（含诊断）成立——只有诊断行按**关系未确认**
  // 处理：正等待沿用屏障重查、耗尽仍只有诊断行→按存在性未定交回（unconfirmed
  // 档、附诊断行 reason，targets 行 unknown）；诊断行 reason 保形进查无清单的
  // 展示口径不变（真实查无的拒绝文案仍带 reason）。
  const rig = await buildRig('shape-diag', [
    { id: 'shape-live', label: '调研丙', activity: 'running' },
    { id: 'shape-diag', kind: 'diagnostic', reason: 'registry unreadable' }
  ], { pollIntervalMs: 10 });
  try {
    const outcome = await rig.waiter.execute(
      { wait_ms: 80, targets: [{ kind: 'agent', id: 'shape-diag' }] }, rig.exec()
    );
    assert.equal(outcome.status, 'unconfirmed',
      '只有诊断行的指名目标按存在性未定交回（修前红＝unknownAgent 查无拒绝）');
    assert.deepEqual(outcome.targets, [{ kind: 'agent', id: 'shape-diag', status: 'unknown' }],
      '未证实关系目标行如实标 unknown（不猜不存在、不猜终态、不读注册表）');
    assert.match(outcome.note, /shape-diag/, '说明点名受影响目标');
    assert.match(outcome.note, /registry unreadable/, '附诊断行 reason（list.diagnostic 保形）');
  } finally {
    await rig.dispose();
  }
});

hostTest('WAIT-DIR-UNKNOWN-01 零等待腿：共享清单里指名目标只有诊断行——按未确认交回（targets 行 unknown），不放大成调用错误', async () => {
  // 修前红：零等待共享查询返回后按 unknownAgent 整次拒绝；修后（设计 §3.2.2）：
  // 清单成功返回＋该 id 只有诊断行＝关系未确认——unconfirmed 档、targets 行
  // 如实 unknown。
  const rig = await buildWaitRig('dirunknown-zw', [
    { id: 'zw-diag', kind: 'diagnostic', reason: 'identity lost (rc.2 flat)' }
  ], { pollIntervalMs: 10 });
  try {
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-diag' }] }, rig.exec()
    );
    assert.equal(outcome.status, 'unconfirmed', '按存在性未定交回（修前红＝unknownAgent 拒绝）');
    assert.deepEqual(outcome.targets, [{ kind: 'agent', id: 'zw-diag', status: 'unknown' }]);
    assert.match(outcome.note, /identity lost/, '附诊断行 reason');
  } finally {
    await rig.dispose();
  }
});

hostTest('WAIT-DIR-UNKNOWN-01 无目标腿：清单全部为诊断行——unconfirmed 附诊断原因，不报 no-work；混有已证运行行时照常挂起（诊断行不阻断）', async () => {
  // 修前红：waitWorthyWork 静默跳过诊断行（continue），清单全部为诊断行时
  // work:false／unknown:false → no-work（把关系未知误写成确认无工作）；修后
  //（设计 §3.2.5）：诊断行按 unknown 计数、不静默跳过——全部为诊断行时
  // unconfirmed 附诊断原因；清单含其他已证运行行时照常挂起（对照腿：预算
  // 到期 budget，诊断行不阻断挂起）。
  const rig = await buildWaitRig('dirunknown-notarget', [], {
    pollIntervalMs: 10,
    listChildren: () => Promise.resolve([
      { id: 'nt-diag-1', kind: 'diagnostic', reason: 'registry unreadable' },
      { id: 'nt-diag-2', kind: 'diagnostic', reason: 'identity lost' }
    ])
  });
  try {
    const outcome = await rig.waiter.execute({ wait_ms: 300 }, rig.exec());
    assert.equal(outcome.status, 'unconfirmed',
      '全部为诊断行的清单按无法确认等待条件交回（修前红＝no-work）');
    assert.match(outcome.note, /registry unreadable/, '附诊断原因（list.diagnostic 保形）');
    assert.match(outcome.note, /identity lost/, '多条诊断原因都随附');

    // 对照腿：清单含已证运行行（注册表现读 running）→ 照常挂起至预算到期
    //（诊断行只计 unknown、不阻断挂起资格）。
    const rig2 = await buildWaitRig('dirunknown-mixed', [], {
      pollIntervalMs: 10,
      listChildren: () => Promise.resolve([
        { id: 'nt-diag-1', kind: 'diagnostic', reason: 'registry unreadable' },
        { id: 'nt-live', label: 'live', activity: 'running' }
      ]),
      agentsGet: (id) => ({ id, status: 'running' })
    });
    try {
      const outcome2 = await rig2.waiter.execute({ wait_ms: 200 }, rig2.exec());
      assert.equal(outcome2.status, 'budget', '混有已证运行行时照常挂起（到期 budget 档）');
    } finally {
      await rig2.dispose();
    }
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-AGENT-RECHECK-DEADLINE：重查睡眠醒后总截止已过 → 不再发起新的目录查询，按未证实交回', async () => {
  // 受控 40ms 预算＋远大于预算的轮询间隔：首查查无后睡眠被封顶到剩余预算，
  // setTimeout 只会晚醒不会早醒，醒来时刻必然 ≥ 总截止（受控复现形态 40ms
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
// R58（需求 9.3.1「有目标等待的 continue 路径」/9.3.2 完成消息预算与重复交付
// /9.3.4 进度日志筛选）：钉住三类已证缺陷形态的修正后行为——「竞速循环复用
// 已 resolve 的一次性 Promise → 无限自旋 OOM」「完成消息绕过批次预算」
// 「delivered 后被动双投」。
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
    // 550 字符——#takeShare 修正后与批次共用同一分配管线）。余量 200＝状态行/
    // 省略标记；D2/COPY-RESULT-LOCATION-01 起截断条目另随 5.7.10 规定的当次
    // 上限行＋定位行（按词典实长推导，不写魔法数；完成消息载体与等待出口/
    // 批次投影同享 entryNoteLines——三载体一致）。
    const { charLimitLines } = await import('../lib/output.js');
    const mandated = charLimitLines('en', 40).join('\n').length + 1;
    assert.ok(text.includes('Character limit for this result: 40')
      && text.includes('Async tool settings → What the agent receives → Result character limit'),
      '完成消息载体随截断带当次上限行＋定位行（en 档）');
    assert.ok(text.length <= 40 + 200 + mandated,
      `完成消息长度 ${String(text.length)} 应受批次预算约束（预算 40 + 状态行/省略标记余量 + 两行规定文案）`);
    assert.match(text, /truncated|省略/, '截断必须带省略标记（不静默丢弃）');
  } finally {
    await rig.dispose();
  }
});

hostTest('R58-note：完成消息头部 (N chars) 计正文字符——截断标注行不计数（TEXT-NOTE-01）', async () => {
  const rig = await buildRig('r58n', [], { maxResultChars: 40 });
  try {
    // 双作业批额度 40：结算 result 是返回值的原始 JSON（字符串含两侧引号），
    // value 取 28 字符串 → JSON 恰 30 字符。第一条满取 30（不截断），第二条
    // 只取剩余 10（6:4 首尾切分、内嵌标注行）。头部「(N chars)」必须报正文
    // 字符数（30 与 10）——截断标注行属说明行、不占内容份额（与预算扣减
    // 同口径）；把标注行计进 N 会让读者按 N 核对批额度 40 时对不上（修前
    // 形态：第二条头部报 10+标注行长度）。
    const argsOf = (mark, name) => ({
      script: `return ${JSON.stringify(mark.repeat(28))}`,
      meta: { name, description: 'note accounting' },
      yield_ms: 20
    });
    const a = await rig.workflow.execute(argsOf('a', 'r58n-a'), rig.exec());
    const b = await rig.workflow.execute(argsOf('b', 'r58n-b'), rig.exec());
    assert.equal(a.status, 'running', '前置：作业 A 让出');
    assert.equal(b.status, 'running', '前置：作业 B 让出');
    rig.finisher(0, 'a'.repeat(28));
    rig.finisher(1, 'b'.repeat(28));
    await new Promise((resolve) => { setTimeout(resolve, 120); });
    // 同窗则合并恰一条（RI-4 形态）、错峰则两条——两种时序都合法；份额按
    // 共同输入代记账（RC-GEN：同代按 maxResultChars−代内已交付开批），第二
    // 条条目无论落哪条消息都只拿剩余 10。
    const sends = [...rig.followups, ...rig.injections];
    assert.ok(sends.length >= 1 && sends.length <= 2,
      `双作业完成消息 1–2 条（同窗合并或错峰两条；实得 ${String(sends.length)} 条）`);
    const text = sends.map((send) => send.content.map((part) => part.text).join('')).join('\n');
    assert.ok(text.includes(a.job_id) && text.includes(b.job_id), '两作业标识同条在场');
    assert.match(text, /\(30 chars\)/, '未截断条目头部报全文正文字符数 30');
    assert.match(text, /\(10 chars\)/,
      '截断条目头部报本批正文 10（只计首尾正文，不含截断标注行）');
  } finally {
    await rig.dispose();
  }
});

hostTest('R58-d：首次等待直付后不再被动双投——armed 链按已交付事实短路（9.3.2「只出现一次」）', async () => {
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
    // R58-i：已交付作业再次作为目标等待——返回必须**说明**已交付
    //（note 键），不得让空 output 被误读成「完成且无输出」。首等直付与
    // 等待返回同列载体登记恢复副本（设计 §3.2 判据表第一行）——先经回合
    // 收尾事件确认（真实生产里本回合全部 tool/result 提交后发出），此后
    // 显式零等待点名严格按第 2 档交回：已交付说明＋空正文（恢复第 1 档
    // 的重发形态由 RC 系列与 T-MIX-1 锚定，不在此放宽）。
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
    assert.ok(dbgEntry.confirmedAt !== null, '回合收尾已确认首等直付副本');
    assert.equal(again.status, 'completed', '再次等待按终态返回');
    assert.ok(typeof again.note === 'string' && again.note.length > 0,
      '已交付事实以 note 说明');
    assert.ok(/already finished|先前已交付/.test(again.note),
      `note 严格按已交付口径说明（不含副本措辞）；实得 ${JSON.stringify(again.note)}`);
    assert.equal(again.output, '', '正文不重复出现（恰一次）');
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

// R58-g（需求 9.3.2 批预算耗尽的让位复查）：让位复查不投截断空壳——正文保留、经领取出路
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
    // §2.6 输入代记账：领取是模型的下一回合（看到首批截断与延后说明后才发
    // 零等待点名）——回合边界重置内容预算，B 才能整装进新批（装置未挂行监听，
    // 事件重置以手工置代等价替代；同代合计约束由 RC-GEN 锚专证）。
    ledger.subjects.get(rig.parent.id).generation.spent = 0;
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
// 受控回归登记的缺口：no-work/unconfirmed 出口、资格与诊断清单的竞速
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
    // §2.6 输入代记账：第二次 wait 是模型的下一回合（看到首访截断后才再发
    // 等待）——回合边界重置内容预算，续段才能整装（装置未挂行监听，事件重置
    // 以手工置代等价替代；同代合计约束由 RC-GEN 专证）。
    ledger.subjects.get(rig.parent.id).generation.spent = 0;
    // 无目标正等待：入口汇集就绪续段，不进入资格检查挂起。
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
    // 起不到激励作用（激励须走真实事件通道）。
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
  // 子代理目录（**双键**，设计 §7.4.7）：childRows 由调用方给（通知所有者必须在
  // 册）；options.listChildren 可整替（抛错／计数用例）——两键路由到同一实现，
  // 「恰一次」用例按两键合计计数；listDescendants 行按 rc.2+ 结构派生
  // parentId/depth。
  const childServiceImpl = options.listChildren === undefined ? async () => childRows : options.listChildren;
  base.provide('subagents', {
    listChildren: (owner, signal) => childServiceImpl(owner, signal),
    listDescendants: async (owner, signal) => descendantRows(owner, await childServiceImpl(owner, signal)),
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
  // 返回 changed，越过本应抛出的 unknownAgent 整次拒绝（D13 同类残留）；修后查无
  // 事实照常判定成立，消息留收件箱未被消费。装置：listChildren 第 1–3 次调用（屏
  // 障三周期）返回空（证查无），第 4 次（纠错清单）挂起受控（竞速窗口），期间注
  // 入目标消息并真实发 `agent/inbox/inserted` 事件；20ms 轮询使三周期在注入前完成。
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
    const pending = rig.waiter.execute(
      { wait_ms: 4000, targets: [{ kind: 'agent', id: 'at-mix-f-ghost' }] },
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
    assert.ok(
      rig.parent.inbox.nextStep.length === 1
        && rig.parent.inbox.nextStep[0]?.id === message.id,
      '拒绝不消费消息：next-step 仍是同一条目标消息'
    );
    assert.ok(childCalls >= 5, `唤醒后纠错清单重查一次新查询（listChildren ≥5 次，实得 ${String(childCalls)}）`);
  } finally {
    releaseKnown();
    await rig.dispose();
  }
});

hostTest('WAIT-REL-MIX-01：混合目标（已证作业＋关系未证子代理）中 sender 命中未证目标的 relay 不升格——等待继续至预算到期、该目标注册表零读取', async () => {
  resetAgentBaselines();
  // 修前红：目录查询挂起期间（关系未证实）sender 命中该目标的普通转达照常唤醒
  // ——屏障超时后的入口扫描把它当目标变化，按 changed 提前交回（未证关系被
  // 转达升格，还把「内容唤醒」与「关系证据」混为一谈）。修后（设计 §2.2 证据
  // 两级）：未证目标集合内的 sender 非权威消息在订阅与补扫两侧都滤除——等待
  // 继续至预算到期（已证作业行 running、未证目标行 unknown），且全程不触发
  // 读取该目标的注册表（agents.get 对该 id 零次）。
  const agentsReads = [];
  const rig = await buildWaitRig('relmix', [], {
    pollIntervalMs: 10,
    listChildren: () => new Promise(() => {}), // 目录挂起：子代理目标关系未证实
    agentsGet: (id) => { agentsReads.push(id); return { id, status: 'running' }; },
    jobsList: () => [{ id: 'relmix-job', status: 'running', owner: undefined }]
  });
  try {
    const pending = rig.waiter.execute(
      {
        wait_ms: 400,
        targets: [
          { kind: 'job', id: 'relmix-job' },
          { kind: 'agent', id: 'relmix-child' }
        ]
      },
      rig.exec()
    );
    await sleep(80); // 屏障已在挂起查询上竞速（目录永不应答）
    rig.ctx.emit('agent/inbox/inserted', inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'unconfirmed child relay', senderSessionId: 'relmix-child', target: 'next-step'
    }));
    const outcome = await pending; // 修前：≈400ms 处按 changed 提前交回；修后：等满预算
    assert.equal(outcome.status, 'running',
      'relay 不升格未证目标：预算到期按有目标 running 档交回（修前红＝changed 提前交回）');
    const rows = outcome.targets ?? [];
    assert.ok(rows.some((row) => row.id === 'relmix-job' && row.status === 'running'),
      '已证作业目标行如实 running');
    assert.ok(rows.some((row) => row.id === 'relmix-child' && row.status === 'unknown'),
      '未证目标行按 unknown 交回（不以 relay 升格）');
    assert.ok(agentsReads.every((id) => id !== 'relmix-child'),
      '未证目标的注册表零读取（relay 不触发 agents.get——关系证据只来自目录屏障或权威结算通知）');
    assert.ok(rig.parent.inbox.nextStep.some((message) => message.source?.senderSessionId === 'relmix-child'),
      'relay 留在收件箱未被消费（宿主领取节奏不变）');
  } finally {
    await rig.dispose();
  }
});

hostTest('WAIT-STEER-PREP-01：已证目标的 relay 消费唤醒信号后同窗口用户插话到达——修前插话被拖延、修后按插话及时交回', async () => {
  resetAgentBaselines();
  // 修前红：准备期唤醒观察是一次性信号——非用户唤醒（本例：sender 为**已证**
  // 目标的 relay，合法命中）消费后 wakeSpent 置位，同一挂起查询的后续周期不再
  // 与用户插话竞速；同窗口到达的插话只能等查询收束后被入口扫描兜住。修后
  //（设计 §2.1「唤醒观察耗竭后重挂」）：消费即重挂新观察（新订阅＋补扫已到
  // 消息），后续查询周期恢复与插话竞速——插话在挂起查询期间就按 interrupted
  // 及时交回。装置：目录第 1 次调用返回两行（A 即刻证实），第 2 次（B 的屏障
  // 查询）受控挂起；relay 由 A 发出（已证 sender，修前修后都合法命中）。
  let releaseChildren;
  const gate = new Promise((resolve) => { releaseChildren = resolve; });
  const rows = [
    { id: 'steer-a', label: 'agent a', activity: 'running' },
    { id: 'steer-b', label: 'agent b', activity: 'running' }
  ];
  let calls = 0;
  const rig = await buildWaitRig('steerprep', [], {
    pollIntervalMs: 10,
    listChildren: () => {
      calls += 1;
      return calls === 1 ? Promise.resolve(rows) : gate.then(() => rows);
    },
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 4000, targets: [{ kind: 'agent', id: 'steer-a' }, { kind: 'agent', id: 'steer-b' }] },
      rig.exec()
    );
    await sleep(80); // A 的屏障查询已证实（第 1 次），B 的查询（第 2 次）挂起中
    assert.ok(calls >= 2, `前置：B 的屏障查询确实挂起（listChildren ≥2 次，实得 ${String(calls)}）`);
    // 已证 sender 的 relay：修前修后都命中（合法的目标变化候选）——消费当前
    // 世代的唤醒信号。
    rig.ctx.emit('agent/inbox/inserted', inboxPayload({
      agent: rig.parent, sourceKind: 'agent-message', form: 'relay',
      summary: 'confirmed relay from a', senderSessionId: 'steer-a', target: 'next-step'
    }));
    await sleep(40); // 消费落定（修前 wakeSpent；修后重挂新观察）
    // 同窗口用户插话到达——修后新观察命中、B 的挂起查询竞速成员里有用户档。
    rig.ctx.emit('agent/inbox/inserted', inboxPayload({
      agent: rig.parent, sourceKind: 'user', text: '停一下，先交回', target: 'next-step'
    }));
    const outcome = await Promise.race([
      pending,
      sleep(300).then(() => null)
    ]);
    assert.ok(outcome !== null, '插话在挂起查询期间就交回（不被查询拖延）');
    assert.equal(outcome.status, 'interrupted',
      '按用户插话及时交回（修前红＝仍挂在挂起查询上，插话被拖延到查询收束）');
    assert.match(outcome.note, /Wait interrupted|user message has arrived/i,
      '按插话口径交回（等待被用户消息打断的说明）');
  } finally {
    releaseChildren();
    await rig.dispose();
  }
});

hostTest('WAIT-READ-DEADLINE-01：慢隐藏读取不拖住出口——有界让出（回执迟到到达、零等待点名续取）、取消及时交回', async () => {
  resetAgentBaselines();
  // 修前红（设计 §2.4「全部读取入口限时让出」）：readSettled 无界 await
  // jobs.read——1200ms 才返回的慢读取把 wait_ms=250 的出口拖到 ≈1200ms
  //（waited_ms>600）；取消腿更严重：exec 取消后出口仍挂在读取上不交回。
  // 修后：读取与「本次调用剩余预算∧专用读取窗」及调用取消信号三方竞速——
  // 截止先到即让出本次读取（readFailed 口径的暂不可读＋重试出路，不冒充空
  // 输出），在途尝试继续运行、回执迟到到达后入账本缓冲；下一次零等待点名自
  // 游标续取交付正文；取消信号先到及时交回。
  const rig = await buildWaitRig('readdeadline', [], {
    pollIntervalMs: 10,
    jobsList: () => [{ id: 'rd-job', status: 'completed', owner: undefined }],
    jobsRead: () => new Promise((resolve) => {
      setTimeout(() => resolve({ chunks: [], result: 'late body' }), 1200);
    })
  });
  try {
    // ① 截止腿：预算 250ms 内交回（窗口容差 ≤600），出口不被读取拖住。
    const outcome = await rig.waiter.execute(
      { wait_ms: 250, targets: [{ kind: 'job', id: 'rd-job' }] }, rig.exec()
    );
    assert.equal(outcome.status, 'completed', '终态出口照常（快照行终态）');
    assert.ok(outcome.waited_ms <= 600,
      `出口不被慢读取拖住（waited_ms=${String(outcome.waited_ms)} ≤600；修前红≈1200）`);
    assert.match(String(outcome.output ?? ''), /rd-job/,
      '本次读取让出时按读取失败口径给可读标记与重试出路（不冒充空输出）');

    // ② 迟到到达：在途读取完成后回执入账本——零等待点名续取交付正文。
    await sleep(1100); // 越过 1200ms 的慢读取完成点
    const pickup = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'rd-job' }] }, rig.exec()
    );
    assert.match(String(pickup.output ?? ''), /late body/,
      '在途回执迟到到达后入缓冲，下一次点名自游标续取交付（结果不丢）');
  } finally {
    await rig.dispose();
  }

  // ③ 取消腿：读取悬挂＋调用取消 → 出口及时交回（修前红＝挂在读取上不交回）。
  const rig2 = await buildWaitRig('readdeadline-cancel', [], {
    pollIntervalMs: 10,
    jobsList: () => [{ id: 'rdc-job', status: 'completed', owner: undefined }],
    jobsRead: () => new Promise(() => {}) // 永不返回的悬挂读取
  });
  try {
    const controller = new AbortController();
    const exec = () => ({ agent: rig2.parent, signal: controller.signal });
    const pending = rig2.waiter.execute(
      { wait_ms: 5000, targets: [{ kind: 'job', id: 'rdc-job' }] }, exec()
    );
    await sleep(80); // 读取已在途
    controller.abort(new Error('test-cancel'));
    const outcome = await Promise.race([
      pending,
      sleep(400).then(() => null)
    ]);
    assert.ok(outcome !== null, '取消后出口及时交回（不被隐藏读取拖住）');
    assert.ok(outcome.waited_ms <= 600, `取消交回及时（waited_ms=${String(outcome.waited_ms)}）`);
  } finally {
    await rig2.dispose();
  }
});

hostTest('WAIT-NOTICE-ID-01（集成腿）：缺 senderSessionId、正文含目标 id 的结算通知不作为该目标的结算证据——等待不附「结算通知已见」附注', async () => {
  resetAgentBaselines();
  // 单元锚在 test/interrupt.test.mjs（正文匹配回退档删除）。本腿钉住等待侧：
  // 修前 watchSubagentActivity 经正文匹配 resolve settled（via=settlement-text），
  // 注册表仍 running 时按 WAIT-SETTLE-GATE-01 记「结算通知已见」并重建观察器——
  // 预算到期 note 带待确认附注；修后该通知不构成任何目标的结算证据，到期 note
  // 干净（不附 settleNoticePending）。装置：目录行证实目标、注册表恒 running、
  // 通知无 sender 且正文恰含目标编号。
  const rig = await buildWaitRig('noticeid', [{ id: 'notice-child', label: 'n', activity: 'running' }], {
    pollIntervalMs: 10,
    agentsGet: (id) => ({ id, status: 'running' })
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 300, targets: [{ kind: 'agent', id: 'notice-child' }] },
      rig.exec()
    );
    await sleep(60); // 屏障证实、观察器接线
    rig.ctx.emit('agent/inbox/inserted', inboxPayload({
      agent: rig.parent, sourceKind: 'subagent-settled', form: 'notice',
      summary: 'someone settled', text: 'Background subagent notice-child finished. Closing: done',
      target: 'next-step'
    }));
    const outcome = await pending;
    assert.equal(outcome.status, 'running', '通知不结算目标：预算到期按 running 档交回');
    assert.ok(!outcome.note.includes('settlement notice'),
      '到期 note 不附「结算通知已见」待确认附注（修前红＝正文匹配升格为已见标记）');
    assert.ok(rig.parent.inbox.nextStep.some((message) => message.source?.kind === 'subagent-settled'),
      '通知留在收件箱未被消费');
  } finally {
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

hostTest('W-OBSERVE-B：复查节奏与 pollIntervalMs 一致（间隔调大后时延随之）；全程上界仍 有效wait_ms+300ms', async () => {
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
  assert.ok(slow.wall >= 600, `慢周期（700 ms）交回不早于首个周期（实耗 ${String(slow.wall)} ms）——节奏与 pollIntervalMs 一致`);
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
  //（受控实跑复现在案——本断言对旧代码必红）。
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
    assert.equal(outcome.status, 'settled', '非运行读数：停止胜出按现行交付 settled（检查放行）');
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

hostTest('W-GATE-C：检查后目标维持运行→到期按 running 交回＋目标已证状态＋settleNoticePending 说明（不误报静止）', async () => {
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
    // 预算、按 running 交回（受控复现实测形态 402ms）——「条件未证实」被冒充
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

hostTest('W-GATE-E：入口未领取结算通知同样触发现读——running→changed＋settleNoticeArrived；idle→现行 settled', async () => {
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

hostTest('W-RACE-TERM：终态竞速不丢——已结算未消费的作业终态保持竞速候选，ready 先序后下一轮交回（SOL-REQ-03 修前红）', async () => {
  // 竞速候选纪律（设计 §3.2.4）：作业事件通道的终态 resolve 完成后，若同轮
  // 竞速被先序信号（内容就绪事件）赢走、循环只 continue，下一轮候选必须保留
  // 该已结算条目——Promise 已 resolve 不阻塞竞速。过滤掉它会令终态事实再无
  // 消费载体：本次等待预算耗尽按顶层 running 交回，而目标实为 completed、
  // 正文滞留账本缓冲。
  const rig = await buildRig('wrace', []);
  const originalWait = rig.ctx.jobs.wait;
  const realWait = originalWait.bind(rig.ctx.jobs);
  try {
    const wf = await rig.workflow.execute(
      { ...WF_ARGS, meta: { ...WF_ARGS.meta, name: 'wrace-wf' } }, rig.exec()
    );
    const jobId = wf.job_id;
    // 受控放行：包装 jobs.wait——注册表结算先在底层 promise 完成，何时向竞速
    // 成员放行由测试编排，用于精确构造「终态 resolve 已排队、就绪回调先消费
    // 同轮竞速」的微任务次序。
    const gated = [];
    rig.ctx.jobs.wait = (...args) => new Promise((resolve) => {
      realWait(...args).then((view) => { gated.push(() => resolve(view)); }, () => {});
    });
    const started = performance.now();
    const pending = rig.waiter.execute(
      { wait_ms: 1200, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    await sleep(120); // 等待已挂起进竞速循环、作业事件通道已武装
    rig.finisher();   // 引擎结算：底层 wait promise resolve（放行进队列）
    await sleep(40);  // 结算链与账本 beat（内容就绪事件的自然先序）完成
    // 同刻同步块编排微任务次序：先放行终态 resolve（then-handler 入队、条目
    // 记录 settled＋resolvedTerminal），随即发就绪事件——就绪回调后入队但
    // 早于终态条目的竞速回调执行，本轮竞速由 ready 赢走（有目标不结束、仅
    // continue）；下一轮建候选时终态条目已结算未消费。
    for (const release of gated.splice(0)) release();
    rig.ctx.emit(JOB_RESULT_EVENT, { owner: rig.parent.id });
    const outcome = await pending;
    const wall = performance.now() - started;
    assert.equal(outcome.status, 'completed',
      '已结算未消费的终态保持竞速候选、下一轮交回（修前：候选过滤排除已结算条目、预算耗尽按 running 交回＝红）');
    assert.ok(String(outcome.output ?? '').includes('AT_FINAL_PAYLOAD'),
      '正文随终态出口交付（不滞留账内）');
    assert.ok(wall < 1000, `不耗尽本次等待预算（实耗 ${String(Math.round(wall))} ms）`);
  } finally {
    rig.ctx.jobs.wait = originalWait;
    await rig.dispose();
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

  // 时点一（早期，另一形）：resolveConfig 的判据源对跨字段违例抛错——同档断言。
  // 文案是需求 5.7.4 的冲突原文（`左键=左值 > 右键=右值`）：冲突条目的对侧字段
  // 是链式配对的右键——`minYieldMs` 的对侧是 `defaultYieldMs`（不是 `maxYieldMs`），
  // `error.issues` 的冲突条目与之同判。
  resetDeliveryLedger();
  const rig1b = rowRig();
  assert.throws(() => applyRow(rig1b.ctx, {
    toolName: 'async_run', settings: { minYieldMs: 30000, maxYieldMs: 25000 }
  }), (error) => /cross-field violation: minYieldMs=30000 > defaultYieldMs=20000/.test(error.message)
    && !/type violation/.test(error.message)
    && error.issues.some((issue) => issue.key === 'minYieldMs' && issue.kind === 'conflict'),
  '跨字段违例在 resolveConfig 抛错（判据源冲突原文；issues 带冲突条目）');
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
 * 受控 jobs 读取。`injectFailsAt`＝第 N 次 inject 抛错（0＝永不）；
 * `followupThrows`＝followup 抛错；`agentsGet` 可整替（注册表缺失形）；
 * `releaseFailsAt`＝第 N 次通道调用（`inject`／`followup` 合计）正常返回后，让
 * 接受点的 `#releaseClaims` 在份额登记内抛错（`claim release refused`）一次：
 * 通道调用体末尾把 `ledger.now` 换成一次性替身，下一次 `now()` 抛错后交还原
 * 函数——通道返回后的第一个 `now()` 在 `#releaseClaims`→`#registerRecovery` 内
 * （`#sweepRecoveries` 或份额的 `registeredAt`），位于 `claimedBy = null` 之后，
 * 与生产可达的抛错点同形。用完调返回的 `restoreClock`（finally；替身未触发时
 * 由它复原）。
 */
function sRig({ injectFailsAt = 0, followupThrows = false, agentsGet, budget = 4000, lang = 'en', status = 'running', fullCommandEcho = false, releaseFailsAt = 0 } = {}) {
  resetDeliveryLedger();
  const calls = { inject: [], followup: [] };
  const OWNER = 'at-s-owner';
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
      if (calls.inject.length === injectFailsAt) {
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
  // GB/NI 系列：假收件箱排空装置。宿主每步 preStep() 先 inbox.claim() 逐消息发
  // agent/inbox/claimed（带 message.id）；装置里的「收件箱」＝已记录的
  // followup/inject 载体消息。claimInbox() 对每条尚未领取的消息发一次 claimed
  //（带 message.id，宿主逐消息恰一次），无未领消息时发一次裸事件（无消息载荷
  // 的领取形态）——否则未领取尾部登记（unclaimedSends）在装置上永不清除，
  // 「投递后关批＋断言后续满额」类锚会假红。
  const claimedIds = new Set();
  const claimInbox = () => {
    let firedAny = false;
    for (const message of [...calls.followup, ...calls.inject]) {
      if (claimedIds.has(message.id)) continue;
      claimedIds.add(message.id);
      firedAny = true;
      listeners.get('agent/inbox/claimed')({ agent: { id: OWNER }, message: { id: message.id }, turn: 1 });
    }
    if (!firedAny) listeners.get('agent/inbox/claimed')({ agent: { id: OWNER } });
  };
  /** 登记一个已就绪（终态＋增量已读）的作业；facts 并入注册表行，readExtras 并入读取回执，
   * echo（`{ echoText, echoKind }`）经 noteJobStarted 的注册时参数入账（ECHO-WORKFLOW-01）。 */
  const readyJob = async (jobId, text, facts, readExtras, echo) => {
    reads.set(jobId, { chunks: [{ channel: 'stdout', text }], ...(readExtras ?? {}) });
    if (facts !== undefined) rowFacts.set(jobId, facts);
    ledger.noteJobStarted(ctx, config, jobId, OWNER, echo);
    await ledger.readSettled(jobId);
  };
  return {
    agent, calls, OWNER, config, ctx, reads, listeners, readyJob, claimInbox,
    restoreClock: () => { clockArmed = false; ledger.now = realNow; }
  };
}

/** 装置产出的消息正文（inject/followup 的 content 拼接）。 */
const textOf = (message) => message.content.map((part) => part.text).join('');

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

// ═══ 认领生命周期／读取失败注记／条目上限（受控回归；公开问题单 REC 系列）═══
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
  // 等待出口关批 → 零等待领取续段（full 预算）：只交付中段，不重发首尾。
  ledger.closeBatchIfIdle(rig.OWNER);
  // §2.6 输入代记账：零等待领取在下一回合——装置内手工重置代（同代合计约束由 RC-GEN 专证）。
  ledger.subjects.get(rig.OWNER).generation.spent = 0;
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
  // 关批后再次装配（模拟下一等待出口领取），随后模拟通道失败回滚：
  // 装配后缓冲＝remainder；再追加增量（模拟 readIncremental/保活链新读）后回滚，
  // 凭据必须恢复「装配前原文＋追加增量」——修前凭据丢弃 remainder，回滚退成
  // 「空 original ＋ tail」，装配份额（中段原文）永久丢失。
  ledger.closeBatchIfIdle(rig.OWNER);
  // §2.6 输入代记账：再次装配＝下一回合领取——装置内手工重置代（同代合计由 RC-GEN 专证）。
  ledger.subjects.get(rig.OWNER).generation.spent = 0;
  const { delivered } = ledger.collectBatch(rig.OWNER, {});
  assert.equal(delivered.length, 1, '续段装配成功（前置）');
  entry.buffer += 'APPENDED-INCREMENT';
  ledger.undoClaim(rig.OWNER, delivered);
  const expected = (delivered[0].original ?? '') + 'APPENDED-INCREMENT';
  assert.equal(entry.buffer, expected,
    '回滚退回装配前原文＋装配后追加增量（original/remainder 凭据）');
  assert.equal(entry.claimedBy, null, '回滚撤销认领');
  // 已交付事实恢复为装配前的值（RC-G6）：完成消息已交付的首尾不因续段回滚
  // 失去交付事实——写空会让随后的点名续取重读宿主一次性 result。事实仍是
  // partial 且缓冲非空，续段照常可重投（collectBatch 的 partial 例外）。
  assert.deepEqual(entry.deliveredFact, { via: 'message', partial: true },
    '回滚恢复装配前的交付事实（完成消息的部分交付事实），续段仍可重投');
});

hostTest('REC-C：空正文条目注入失败回滚——凭据不带 original，缓冲保持、交付事实恢复装配前的值、可重投（REL-SEND-02）', async () => {
  const rig = sRig({ injectFailsAt: 1 });
  // readSettled 即投：空正文状态行消息，inject 失败 ⇒ 回滚。
  await rig.readyJob('job-rec-c', '');
  const entry = ledger.jobs.get('job-rec-c');
  assert.equal(rig.calls.inject.length, 1, '注入尝试恰一次（失败）');
  assert.equal(entry.buffer, '', '空正文回滚后缓冲仍为空（不误造正文）');
  assert.equal(entry.claimedBy, null, '回滚撤销认领');
  assert.equal(entry.deliveredFact, null, '恢复为装配前的值（本例装配前为空）——空输出作业的结局不得被误记已交付');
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

hostTest('REC-D：条目上限对空正文条目同样生效——12 条空输出作业一批至多 10 条，余者延后说明＋下一批补投（REL-BATCH-02）', async () => {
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
    assert.match(text, /did not fit this delivery batch|没有排进当前交付批次/, '延后说明形态');
    assert.match(text, /wait_ms=0/, '延后说明给领取出路');
  }
  // 同代清理（WAIT-NOTES-BATCH-01）：关批＋再次让位复查不产生新 send——条目
  // 由代承载（spentItems=10 → 新批满批）、延后说明去重随代（d11/d12 本代已
  // 说明过，不重复注入）。
  ledger.closeBatchIfIdle(rig.OWNER);
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 12,
    '同代清理零新 send（条目随代满批＋说明去重随代——修前红＝新批配额重置再注 2 条）');
  // 换代（E6 真换代装置口径：排空领取＋pre-step——代额度与说明配额随代复位）
  // 后：剩余两条以状态行补投。
  rig.claimInbox();
  await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
  const token3 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token3, rig.OWNER);
  assert.equal(rig.calls.inject.length, 14, '换代后补投剩余两条状态行');
  assert.match(textOf(rig.calls.inject[12]), /job-rec-d11/, '第 11 条补投在场');
  assert.match(textOf(rig.calls.inject[13]), /job-rec-d12/, '第 12 条补投在场');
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
  assert.match(notice, /Retry async_wait|请重试 async_wait/, '重试出路在场');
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
  // 结果为空」加长后）完整在场。44 字符安全线腿并入 NI-1a（en 直落 .minimal、
  // job_list 出路完整——修前英文档模板固定 188 字符、44 字符 id 超界截断）。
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
  assert.match(notice, /wait_ms=\.\.\.\)/, '重试调用的闭合尾部完整（修前截断必红）');
  assert.match(notice, /Retry async_wait|请重试 async_wait/, '重试出路在场');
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

hostTest('REC-H：满批后到达的读取失败结算——注记按条目上限延后（不认领、不清占位），下一批投递', async () => {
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
  // 关批 → 领取出册 → 下一代边界（pre-step 重置条目占用为清零尾部；022 代
  // 语义——WAIT-ITEMS-01 后条目配额不在关批点即时复位）→ 下一窗口：注记本体投递。
  ledger.closeBatchIfIdle(rig.OWNER);
  rig.claimInbox(); // 11 条消息领取出册（尾部条目清零）
  await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 12, '注记本体在下一批投递');
  const notice = textOf(rig.calls.inject[11]);
  assert.match(notice, /\[read failed\]|\[读取失败\]/, '失败标记在场');
  assert.match(notice, /killed/, '真实结局（killed 状态行）在场');
  assert.equal(entry.readFailedNoted, true, '投递后占位置位');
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

hostTest('RR-R10c（WAIT-READ-NOTICE-ROLLBACK-01）：宿主明确拒绝「读取失败」完成通知——退回条目名额并清提示占位，条目不记已送达、不把未知正文当成已交付；读取恢复后同一编号照常投正文、不再投读取失败注记。对照确已送达——占位保持、不重复提示，读取恢复后同一编号同样投正文', async () => {
  const seedFailed = async (rig, jobId) => {
    ledger.noteJobStarted(rig.ctx, rig.config, jobId, rig.OWNER);
    const entry = ledger.jobs.get(jobId);
    entry.terminal = { status: 'completed' };
    return entry;
  };
  // 拒绝腿：第一条 inject（读取失败注记）被宿主拒绝。
  {
    const rig = sRig({ injectFailsAt: 1 });
    const entry = await seedFailed(rig, 'job-rr10c-a');
    let failing = true;
    rig.ctx.jobs.read = async () => {
      if (failing) throw new Error('rr10c read down');
      return { chunks: [{ channel: 'stdout', text: 'BODY-RR10C-A' }] };
    };
    await ledger.readSettled('job-rr10c-a');
    assert.equal(entry.readFailed, true, '前置：读取失败');
    assert.equal(rig.calls.inject.length, 1, '注记尝试投递恰一次（无活等待：定论即投）');
    assert.equal(entry.readFailedNoted, false, '被拒：提示占位已清（下一次仍会提示）');
    assert.equal(entry.deliveredFact, null, '被拒：不记已送达');
    assert.equal(entry.buffer, '', '被拒：未知正文没有进入已交付缓冲');
    const subject = ledger.subjects.get(rig.OWNER);
    assert.equal(subject.batch.items, 0, '被拒：条目名额退回');
    assert.equal(subject.generation.spentItems, 0, '被拒：代内条目计数退回');
    // 下一次结算：注记重投（被拒不等于提示过）。
    await ledger.releaseWait(ledger.claimWait(rig.OWNER), rig.OWNER);
    assert.equal(rig.calls.inject.length, 2, '注记重投恰一条');
    assert.match(textOf(rig.calls.inject[1]), /\[read failed\]|\[读取失败\]/, '重投的是读取失败注记');
    assert.equal(entry.readFailedNoted, true, '重投送达后占位置位');
    // 读取恢复：同一编号重查读到正文——投正文，不再投读取失败注记。
    failing = false;
    assert.notEqual(await ledger.readSettled('job-rr10c-a'), null, '同一编号可重查');
    assert.equal(entry.readFailed, false);
    await ledger.releaseWait(ledger.claimWait(rig.OWNER), rig.OWNER);
    assert.equal(rig.calls.inject.length, 3, '重查后恰投一条完成消息');
    assert.match(textOf(rig.calls.inject[2]), /BODY-RR10C-A/, '投的是正文');
    assert.ok(!/\[read failed\]|\[读取失败\]/.test(textOf(rig.calls.inject[2])), '不再投读取失败注记');
    assert.equal(entry.deliveredFact.via, 'message', '正文送达后记事实');
  }
  // 对照腿：注记确已送达。
  {
    const rig = sRig();
    const entry = await seedFailed(rig, 'job-rr10c-b');
    let failing = true;
    rig.ctx.jobs.read = async () => {
      if (failing) throw new Error('rr10c read down');
      return { chunks: [{ channel: 'stdout', text: 'BODY-RR10C-B' }] };
    };
    await ledger.readSettled('job-rr10c-b');
    await ledger.releaseWait(ledger.claimWait(rig.OWNER), rig.OWNER);
    assert.equal(rig.calls.inject.length, 1, '注记投递恰一次');
    assert.equal(entry.readFailedNoted, true, '送达：占位保持');
    assert.equal(entry.deliveredFact, null, '送达注记不等于正文已送达');
    await ledger.releaseWait(ledger.claimWait(rig.OWNER), rig.OWNER);
    assert.equal(rig.calls.inject.length, 1, '同一次失败不重复提示');
    failing = false;
    assert.notEqual(await ledger.readSettled('job-rr10c-b'), null, '占位不阻止同一编号重查');
    await ledger.releaseWait(ledger.claimWait(rig.OWNER), rig.OWNER);
    assert.equal(rig.calls.inject.length, 2);
    assert.match(textOf(rig.calls.inject[1]), /BODY-RR10C-B/, '重查后投正文');
  }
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
  assert.equal(entry.deliveredFact, null, '恢复为装配前的值（本例装配前为空，正文可重投）');
  assert.equal(rig.calls.inject.length, 0, '通道未送达（前置：记录器只在真通道上计数）');
  // 关批 → 下一批装配见到完整缓冲（凭据链完整性经装配的 original 再现）。
  ledger.closeBatchIfIdle(rig.OWNER);
  // §2.6 输入代记账（断言级）：被拒装配的份额与名额已由回滚退还（投递回滚退还
  // 批内容字符与条目名额，RR 系列专证；此处随凭据链完整性一并受锚）——回滚
  // 不退还的形态下 8 保持计入，更早无代记账时读不到任何值，两者皆红。
  const generation = ledger.subjects.get(rig.OWNER).generation;
  assert.equal(generation.spent, 0, '回滚退还装配份额：代记账为 0');
  assert.equal(generation.spentItems, 0, '回滚退还条目名额');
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
  assert.match(notice, /Retry async_wait|请重试 async_wait/, '重试出路在场');
});

hostTest('REC-O：让位终局复查投 partial 续段——中段经完成消息第三载体恢复（REL-RECOVER-02）', async () => {
  const rig = sRig({ budget: 8 });
  const { omittedMiddle } = await import('../lib/output.js');
  await rig.readyJob('job-rec-o', 'ABCDEFGHIJKL'); // readSettled 即投截断首条
  const entry = ledger.jobs.get('job-rec-o');
  assert.equal(entry.deliveredFact.partial, true, '前置：partial 形态（首尾已付、中段留缓冲）');
  const middle = omittedMiddle('ABCDEFGHIJKL', 8);
  // 让位终局复查（无活等待后的被动投递）是 partial 续段的第三载体——认领已随
  // 宿主接受点释放，复查按 partial 例外投中段，不重发首尾。首条消息的批次在
  // 无活等待时按关批判定关闭（下一批恢复全额预算）。
  ledger.closeBatchIfIdle(rig.OWNER);
  // §2.6 输入代记账：让位复查＝下一回合的被动载体——装置内手工重置代（同代合计由 RC-GEN 专证）。
  ledger.subjects.get(rig.OWNER).generation.spent = 0;
  const token = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '续段经完成消息恢复（让位复查载体）');
  const second = textOf(rig.calls.inject[1]);
  assert.ok(second.includes(middle), '中段原文在场');
  assert.ok(!second.includes('ABC'), '不重发首段（已交付首尾阻断）');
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
    // §2.6 输入代记账：每次续访都发生在下一次模型输入（看到上批结果后才再发
    // 等待）——组稿边界（agent/pre-step）重置内容预算，续段才能逐批推进
    //（装置未挂行监听，事件重置以手工置代等价替代；同代合计约束由 RC-GEN 专证）。
    const nextTurn = () => {
      ledger.subjects.get(rig.parent.id).generation.spent = 0;
      return rig.waiter.execute(waitArgs(jobId), rig.exec());
    };
    // 续访：trigger 携带续段（预算 40 < 缓冲 144 ⇒ 再截断）——双事实并陈：
    // 已附带份额（partialDelivered，chars＝装配条目份额＝output 长度）＋待领取
    // 份额（partialPending，chars＝剩余缓冲长度）。
    const second = await nextTurn();
    assert.equal(second.status, 'completed');
    assert.ok(second.output.length > 0, '续段正文随 output 附带');
    assert.match(second.note ?? '', /attached with this batch/, '已附带份额注记在场（partialDelivered）');
    // TEXT-NOTE-01 口径：chars＝本批附带的续段**正文**份额（trigger.chars＝装配
    // take），output 另含内嵌截断标注行——「省略的中段约 N 字符已附带」的 N
    // 不把标注行算进省略中段（修前口径＝output 全长，把标注行谎报为中段）。
    const marker = second.output.match(/\[output truncated: \d+ chars omitted\]/);
    assert.ok(marker !== null, '续段仍截断 ⇒ 内嵌标注行在场（前置）');
    const attachedBody = second.output.length - marker[0].length - 4;
    assert.ok(second.note.includes(`about ${String(attachedBody)} chars`),
      `chars 口径＝本批续段正文（${String(attachedBody)}），不含截断标注行`);
    assert.match(second.note ?? '', /about \d+ chars of the omitted middle were not attached this time/,
      '待领取份额并陈（partialPending）——只报其一即谎报');
    assert.ok(!second.output.includes('HEAD-9-CHARS'), '续段不重发首访已付正文');
    // 末段：续访直到整条装下（每次 40 份额）——最后一访只陈述附带份额
    //（无剩余 ⇒ 不再有 partialPending）；随后事实完全 ⇒ alreadyDelivered。
    let latest = second;
    for (let i = 0; i < 6 && latest.truncated === true; i += 1) {
      latest = await nextTurn();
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


// ── CRE 系列（ACCEPT-BATCH-01，设计 §2.6「批次与窗口」：创建认领）──────────
// 创建类调用（async_run/async_workflow）在 execute 入口登记「在途创建」（0.2.2
// 线自参数校验起登记，机制面相同）；窗口成员＝活等待∪在途创建。认领在场：
// closeBatchIfIdle 不关批、#deliverIfNoWait 让位；认领清空＝窗口空闲，先让位
// 终局复查、后关批（与等待返回路径同序）。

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
  // 认领清空＝窗口空闲：复查（无待投）＋关批。
  await ledger.releaseCreation(creation, rig.OWNER);
  assert.equal(subject.batch, null, '认领清空 ⇒ 复查后关批（下一批恢复全额预算）');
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
  assert.equal(ledger.subjects.get(rig.OWNER).batch, null,
    '复查后批次已关（关批在复查之后）——下一载体恢复全额预算');
  // §2.6 输入代记账：下一载体＝下一回合——装置内手工重置代（同代合计由 RC-GEN 专证）。
  ledger.subjects.get(rig.OWNER).generation.spent = 0;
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


// ═══ 完成消息路径延后说明的限量（REL-NOTES-01＋WAIT-NOTES-BATCH-01）═══
//
// RN 系列（ledger 级受控回归）：完成消息路径两个超限分支（readFailed 超限与
// 正文超限）的延后说明每个输入代至多 3 条逐条（delivery.deferredNotice）＋1 条
// 聚合摘要（delivery.deferredAggregate，不带 targets 的一并领取示例），同代同
// 作业去重，配额与去重随共同输入（代级）记账、只在输入代边界（agent/pre-step）
// 复位——修前形态（可辨反例）：每个超限候选各投一条说明、条数与字符随同批候选
// 数线性增长（受控反例：100 候选 → 90 条说明、共 100 条物理消息、14949 字符），
// WAIT-NOTES-BATCH-01 之前配额还挂在临时批对象上、同代多次关批即重置（同代重复
// 注入同一作业的延后提示）。

hostTest('RN-A：12 条空输出结算——10 状态行＋2 逐条延后说明（配额内不投聚合），行为与 REC-D 一致', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 12; i += 1) {
    await rig.readyJob(`job-rn-a${String(i).padStart(2, '0')}`, '');
  }
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 12, '10 状态行＋2 逐条说明（2 ≤ 配额 3，无聚合）');
  for (const text of rig.calls.inject.slice(10).map(textOf)) {
    assert.match(text, /did not fit this delivery batch|没有排进当前交付批次/, '逐条说明形态');
    assert.match(text, /wait_ms=0/, '领取出路照抄（定向示例）');
    assert.ok(!/also deferred|同样延后/.test(text), '配额内不投聚合');
  }
});

hostTest('RN-B：100 条空输出结算——物理消息恰 14（10＋3＋1），说明字符合计 ≤800；关批后下一批补投 FIFO（再 14 条封顶）', async () => {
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
    assert.match(text, /did not fit this delivery batch|没有排进当前交付批次/, '逐条说明恰 3 条（配额）');
  }
  const aggregate = textOf(rig.calls.inject[13]);
  assert.match(aggregate, /were also deferred|同样延后/, '聚合摘要在场');
  assert.match(aggregate, /wait_ms=0/, '聚合带领取出路');
  assert.ok(!/targets=/.test(aggregate), '聚合示例不带 targets（一并领取全部就绪结果）');
  const notesText = [...individual, aggregate].join('\n');
  // 上限口径与题文一致（≤800）：四条说明各经 clampNote(200) 入界＋3 个 join
  // 分隔符＝上限 803 理论值；现行 en 词典（含 §2.6 领取时机句）实得 ~717，
  // 上限 800 钉住「clampNote 入界＋无界增长必红」两个方向。
  assert.ok(notesText.length <= 800, `说明字符合计 ${String(notesText.length)} ≤ 800（数值固定可测）`);
  // 时机句在场（§2.6 领取时机——WAIT-BUDGET-01 口径＝下一次模型输入＋剩余
  // 额度限定）：三键 en 带最短时机句——本断言缺席时，en 档被 clampNote(200)
  // 截去时机句的回归（长句形态）不会被锚面捕获；回退 turn end 或无限定绝对
  // 时机（available … 即红）表述即红（GB-5 同判，此处锚渲染层）。
  for (const text of individual) {
    assert.match(text, /in the next model input while budget allows|在下一次模型输入内按剩余额度/, '逐条说明带限定领取时机句（截断、回退 turn end 或回退无限定绝对时机即红）');
  }
  assert.match(aggregate, /in the next model input while budget allows|collectable in the next model input|在下一次模型输入内按剩余额度/, '聚合说明带限定领取时机句（截断、回退 turn end 或回退无限定绝对时机即红）');
  // en 聚合文案实测 181 字符（{count:1} 口径；999 计数 183）≤200——收紧后
  // 不经 clampNote 截尾，尾部限定词「while budget allows」完整存活（三分支
  // 锚可见段＋末分支完整段同时命中）；弃旧无限定形态仍重复锚定。
  assert.ok(!/[Ll]eftovers follow at turn end/.test(notesText), '弃 turn end 旧表述（DOC-U01）');
  // 未逐一说明的候选不静默丢失：内容在缓冲（空正文零内容）＋换代 FIFO 补投。
  // §2.6 代记账（E6 真换代装置口径）：下一批＝消息成为输入后的下一代——
  // 排空领取（份额出册）＋pre-step（代额度与说明配额随代复位，WAIT-NOTES-
  // BATCH-01；不在关批点即时复位）。
  ledger.closeBatchIfIdle(rig.OWNER);
  rig.claimInbox();
  await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 28, '下一代再 10 条目＋3 逐条＋1 聚合（配额随代复位）');
  assert.match(textOf(rig.calls.inject[14]), /job-rn-b011/, 'FIFO：第 11 条最先补投');
  // 真实宿主作业编号形态（async-command-<16hex>＝30 字符）：{jobId} 只在
  // wait 示例出现一次（叙述句无插值），全文 ≤200 且时机句完整存活——
  // 12 字符夹具编号（上文逐条）恰好掩盖 clampNote(200) 截尾把时机句整句
  // 截掉的风险（两处插值在真实编号下超界即截尾）。
  const notice30 = t('en', 'delivery.deferredNotice', { jobId: 'async-command-a61a75aea0a94c0d' });
  assert.ok(notice30.length <= 200, `真实编号（30 字符）形态全文 ${String(notice30.length)} ≤ 200`);
  assert.ok(notice30.includes('Collect in the next model input while budget allows'),
    '真实编号形态时机句完整存活（两处插值回归即红）');
  assert.ok(!/[Ll]eftovers follow at turn end/.test(notice30), '真实编号形态弃 turn end 旧表述');
  assert.ok(!/[Aa]vailable in the next model input/.test(notice30), '真实编号形态弃无限定绝对时机旧句（WAIT-BUDGET-01）');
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
    // §2.6 代记账（E6 同款装置口径）：零等待批＝下一代——手工重置代（条目
    // 配额随代复位，WAIT-ITEMS-01 后不在关批点即时复位）。
    ledger.subjects.get(rig.OWNER).generation.spent = 0;
    ledger.subjects.get(rig.OWNER).generation.spentItems = 0;
    const { delivered } = ledger.collectBatch(rig.OWNER, {});
    assert.equal(delivered.length, 10, '零等待批装配交付 10 条延后正文');
    assert.equal(delivered[0].text, 'Z', '延后正文完整恢复（全额批预算）');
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
// 下一批生效」同源）。反例判据沿用 jobs.test 开启向 label 断言的结构：以「变异
// → 指定断言必红」实施；R2 另做受控重演（清一次性状态后重装配，证明「恰一次」
// 合计判据在双附形态下必红——判据活性证明，结构同 T7）。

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
  // 第二批（关批恢复全额预算）：续段 50 字符完整交付，原文 42 ≤ 剩余 50 → 附上。
  ledger.closeBatchIfIdle(rig.OWNER);
  // §2.6 输入代记账：第二批＝下一回合——装置内手工重置代（同代合计由 RC-GEN 专证）。
  ledger.subjects.get(rig.OWNER).generation.spent = 0;
  const token2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(token2, rig.OWNER);
  assert.equal(rig.calls.inject.length, 2, '续段批恰一条');
  const second = textOf(rig.calls.inject[1]);
  assert.ok(second.includes('E6-ECHO-MARK'), '续段批附上原文');
  assert.equal([...rig.calls.inject.map(textOf)].filter((t) => t.includes('E6-ECHO-MARK')).length, 1,
    '原文全窗恰一次（跨批一次性——E6 判据主体）');
  assert.equal(entry.echoAttached, true);
  // R2 受控重演（判据活性，结构同 T7）：清一次性状态与交付事实（模拟「实现丢失
  // echoAttached 去重」的变异形态）后由下一载体再装配 → 原文第二次进入装配产物。
  // 断言第二次携带原文：证明上方「恰一次」合计判据在同窗双附变异下必红。
  entry.echoAttached = false;
  entry.deliveredFact = null;
  entry.claimedBy = null;
  entry.buffer = 'E6-RETRY-BODY';
  entry.readyAt = ledger.now();
  ledger.closeBatchIfIdle(rig.OWNER);
  // §2.6 输入代记账：重演装配＝再下一回合——手工重置代（与上一重置同一装置口径）。
  ledger.subjects.get(rig.OWNER).generation.spent = 0;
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
  // 关批（off 批开出的批对象仍持有旧定值——翻转后下一批生效，机制同 E16 反向）。
  ledger.closeBatchIfIdle(rig.OWNER);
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
  // 关批 → 下一批重取 config（off）→ 不附。
  ledger.closeBatchIfIdle(rig.OWNER);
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
  ledger.closeBatchIfIdle(rig.OWNER);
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

// ═══ COPY-S01：完成消息折叠标题的计数与措辞（需求 5.7.10 表）═══
//
// 标题只数**实际呈现的已就绪结果**：延后说明、读取失败注记都不算结果。
// 四情形分别为单结果点名作业、多结果报数量、仅延后提醒报待领取、其余报更新。
// 修前形态（可辨反例）：一律「async job result × {count}」，count 取 queue.length
// ——把延后项与读错注记一并算成结果；单结果不点名作业。
hostTest('COPY-S01a：单个就绪结果标题点名该作业（用宿主作业 ID）', async () => {
  const rig = sRig({});
  await rig.readyJob('job-copy-s01-a1', 'A1-BODY');
  assert.equal(rig.calls.inject.length, 1, '前置：单个就绪结果一条完成消息');
  assert.equal(rig.calls.inject[0].source.summary, 'Job result: job-copy-s01-a1',
    '单个结果用该作业实际 ID');
});

hostTest('COPY-S01b：多个就绪结果——空闲合并消息报「{数量} 份作业结果」（两语）', async () => {
  {
    const rig = sRig({ status: 'idle' });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-copy-s01-b1', 'B1-BODY');
    await rig.readyJob('job-copy-s01-b2', 'B2-BODY');
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, '前置：空闲路径合并为一条 followup');
    assert.equal(rig.calls.followup[0].source.summary, '2 job results',
      '两份就绪结果计数 2');
  }
  {
    const rig = sRig({ status: 'idle', lang: 'zh' });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-copy-s01-b3', 'B3-BODY');
    await rig.readyJob('job-copy-s01-b4', 'B4-BODY');
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, '前置：zh 空闲路径合并为一条 followup');
    assert.equal(rig.calls.followup[0].source.summary, '2 份作业结果',
      'zh 计数档逐字');
  }
});

hostTest('COPY-S01c：延后项不计——10 份就绪＋2 份延后合并标题报 10', async () => {
  const rig = sRig({ status: 'idle' });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 12; i += 1) {
    await rig.readyJob(`job-copy-s01-c${String(i).padStart(2, '0')}`, `C-${String(i)}`);
  }
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.followup.length, 1, '前置：空闲路径合并为一条 followup');
  const message = rig.calls.followup[0];
  assert.equal(message.source.summary, '10 job results',
    `延后 2 项不计（实得 ${String(message.source.summary)}）`);
  const text = textOf(message);
  assert.equal((text.match(/C-\d+/g) ?? []).length, 10, '正文实际呈现 10 份结果');
  assert.match(text, /job-copy-s01-c11/, '第 11 项以延后说明在场（未丢）');
  assert.match(text, /job-copy-s01-c12/, '第 12 项以延后说明在场（未丢）');
});

hostTest('COPY-S01d：仅待领取——单条延后提醒标题报待领取，不报 1 份结果', async () => {
  const rig = sRig({});
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 11; i += 1) {
    await rig.readyJob(`job-copy-s01-d${String(i).padStart(2, '0')}`, `D-${String(i)}`);
  }
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 11, '前置：10 条结果＋1 条延后说明');
  assert.equal(rig.calls.inject[10].source.summary, 'Job result pending',
    '通知仅含延后提醒＝待领取');
});

hostTest('COPY-S01e：读取失败不算结果——读错注记标题报更新', async () => {
  const rig = sRig({});
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-copy-s01-e1', rig.OWNER);
  const entry = ledger.jobs.get('job-copy-s01-e1');
  entry.terminal = { status: 'completed' };
  rig.ctx.jobs.read = async () => { throw new Error('copy-s01 read failed'); };
  await ledger.readSettled('job-copy-s01-e1');
  assert.equal(entry.readFailed, true, '前置：读取失败定论');
  assert.equal(rig.calls.inject.length, 1, '前置：失败注记一条');
  assert.match(textOf(rig.calls.inject[0]), /\[read failed\]|\[读取失败\]/,
    '前置：注记含失败标记');
  assert.equal(rig.calls.inject[0].source.summary, 'Job result update',
    '读错只报更新，不冒充结果数');
});

hostTest('COPY-S01f：completed＋无输出（仅状态）——标题报更新，两语都不报作业结果', async () => {
  // 正常投递分支同样接收空正文合成条目（状态行、结局行、诊断行齐备），但它
  // 不是「实际呈现的结果」。判据取 `items[].text` 是否非空，不取投递分支或
  // summaryKind 的字面值。
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang });
    await rig.readyJob('job-copy-s01-f1', '');
    assert.equal(rig.calls.inject.length, 1, `${lang}：仅状态完成消息恰一条`);
    assert.equal(rig.calls.inject[0].source.summary,
      lang === 'en' ? 'Job result update' : '作业结果更新',
      `${lang}：completed＋无输出只报更新，不报作业结果或结果计数`);
  }
});

hostTest('COPY-S01g：两个真实结果＋一个读取失败——计数只数 2，读错不计（两语）', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang, status: 'idle' });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-copy-s01-g1', 'G1-BODY');
    await rig.readyJob('job-copy-s01-g2', 'G2-BODY');
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-copy-s01-g3', rig.OWNER);
    ledger.jobs.get('job-copy-s01-g3').terminal = { status: 'completed' };
    rig.ctx.jobs.read = async () => { throw new Error('copy-s01-g read failed'); };
    await ledger.readSettled('job-copy-s01-g3');
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, `${lang}：同窗合并一条完成消息`);
    assert.match(textOf(rig.calls.followup[0]), /\[read failed\]|\[读取失败\]/,
      `${lang}：读错注记在同一载体内（前置）`);
    assert.equal(rig.calls.followup[0].source.summary,
      lang === 'en' ? '2 job results' : '2 份作业结果',
      `${lang}：两个真实结果计 2，读错注记不计数`);
  }
});

hostTest('COPY-S01h：单个真实结果＋延后提醒——仍点名该结果，不因延后降为更新（两语）', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang, status: 'idle', budget: 1 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-copy-s01-h1', 'X'); // 恰好耗尽 1 字符预算
    await rig.readyJob('job-copy-s01-h2', 'Y'); // 剩余为零 → 整条延后
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, `${lang}：同窗合并一条完成消息`);
    const text = textOf(rig.calls.followup[0]);
    assert.match(text, /job-copy-s01-h2/, `${lang}：h2 以延后说明在场（前置）`);
    assert.equal(rig.calls.followup[0].source.summary,
      lang === 'en' ? 'Job result: job-copy-s01-h1' : '作业结果：job-copy-s01-h1',
      `${lang}：至少一个真实结果时点名该作业，延后项只影响正文到达而不改写标题`);
  }
});

hostTest('COPY-S01i：单个真实结果＋一个读取失败——仍点名该结果，读错不计成 2（两语）', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang, status: 'idle' });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-copy-s01-i1', 'I1-BODY');
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-copy-s01-i2', rig.OWNER);
    ledger.jobs.get('job-copy-s01-i2').terminal = { status: 'completed' };
    rig.ctx.jobs.read = async () => { throw new Error('copy-s01-i read failed'); };
    await ledger.readSettled('job-copy-s01-i2');
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.followup.length, 1, `${lang}：同窗合并一条完成消息`);
    const text = textOf(rig.calls.followup[0]);
    assert.match(text, /I1-BODY/, `${lang}：真实结果正文在场（前置）`);
    assert.match(text, /\[read failed\]|\[读取失败\]/,
      `${lang}：读错注记在同一载体内（前置）`);
    assert.equal(rig.calls.followup[0].source.summary,
      lang === 'en' ? 'Job result: job-copy-s01-i1' : '作业结果：job-copy-s01-i1',
      `${lang}：单个真实结果点名该作业，读错注记不计成「2 份结果」`);
  }
});

hostTest('COPY-S01j：读取失败条目超限的延后说明没有确认副本——批满后单独冲刷时标题报更新（两语），不报「待领取」；对照：有留存副本的真实延后同样单独冲刷时报待领取', async () => {
  for (const lang of ['en', 'zh']) {
    const rig = sRig({ lang });
    const token = ledger.claimWait(rig.OWNER);
    for (let i = 1; i <= 10; i += 1) {
      await rig.readyJob(`job-copy-s01-j${String(i).padStart(2, '0')}`, `J${i}`);
    }
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 10, `${lang}：前置：10 条正文已冲刷，批未关（未领取）`);
    assert.equal(ledger.subjects.get(rig.OWNER).batch.items, 10, '前置：批条目仍满');
    // 第 11 条读取失败：条目上限已满 → 走延后说明；无活等待 → 立即单独冲刷。
    ledger.noteJobStarted(rig.ctx, rig.config, 'job-copy-s01-j11', rig.OWNER);
    ledger.jobs.get('job-copy-s01-j11').terminal = { status: 'completed' };
    rig.ctx.jobs.read = async (jobId) => {
      if (jobId === 'job-copy-s01-j11') throw new Error('copy-s01-j read failed');
      return rig.reads.get(jobId);
    };
    await ledger.readSettled('job-copy-s01-j11');
    assert.equal(rig.calls.inject.length, 11, `${lang}：延后说明单独冲刷`);
    assert.match(textOf(rig.calls.inject[10]), /job-copy-s01-j11/, '前置：延后说明点名该作业');
    assert.equal(rig.calls.inject[10].source.summary,
      lang === 'en' ? 'Job result update' : '作业结果更新',
      `${lang}：没有确认副本的延后不报「待领取」`);
    // 对照：正文已在缓冲的第 12 条同样超限 → 延后说明单独冲刷 → 待领取。
    await rig.readyJob('job-copy-s01-j12', 'J12');
    assert.equal(rig.calls.inject.length, 12, `${lang}：真实延后说明单独冲刷`);
    assert.match(textOf(rig.calls.inject[11]), /job-copy-s01-j12/, '前置：延后说明点名该作业');
    assert.equal(rig.calls.inject[11].source.summary,
      lang === 'en' ? 'Job result pending' : '作业结果待领取',
      `${lang}：有留存副本的延后报待领取`);
  }
});

hostTest('RN-F：两处关批点后配额复位——单独触发得新批条目交付（非说明）；再次超限时 3＋1 按新批重计、聚合计数只含新批成员', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  for (let i = 1; i <= 14; i += 1) {
    await rig.readyJob(`job-rn-g${String(i).padStart(2, '0')}`, '');
  }
  await ledger.releaseWait(token, rig.OWNER);
  assert.equal(rig.calls.inject.length, 14, '前置：10＋3＋1');
  // 关批点①：claimed 监听（领取事件）——逐消息形态（生产形态：领取事件携带
  // message.id，份额出册）。裸事件（无 message.id 的兼容形态）只关批、零份额
  // 确认——已注入消息留在尾部、条目照 WAIT-ITEMS-01 由代承载，配额不因裸事件
  // 复位；测试以「排空领取＋pre-step 真换代」（E6 装置口径——代额度与说明
  // 配额随代复位，WAIT-NOTES-BATCH-01）构造复位前提。
  const claimed = rig.listeners.get('agent/inbox/claimed');
  assert.ok(typeof claimed === 'function', '前置：claimed 监听已挂（attachClaimedListener）');
  rig.claimInbox(); // 排空领取：14 条消息份额出册
  await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
  // 下一代单独再触发一个延后就绪条目：新批 items=0 → 条目交付，不产生说明。
  await rig.readyJob('job-rn-g15', '');
  assert.equal(rig.calls.inject.length, 15, '新批条目交付（一条状态行）');
  assert.match(textOf(rig.calls.inject[14]), /job-rn-g15/, '第 15 条以状态行交付');
  assert.ok(!/did not fit|没有排进/.test(textOf(rig.calls.inject[14])), '不是延后说明（条目分支）');
  // 关批点②：closeBatchIfIdle（活等待全提交）＋换代（排空领取＋pre-step，E6
  // 装置口径）——再 17 个就绪条目再次超限：前 10 条（16..25）FIFO 入批，26..28
  // 逐条，29 聚合。结算路径（readSettled）即时冲刷：聚合计数＝冲刷时集合大小
  //（1，恰含 29），30..32 入集合不追加 send——「计数＝最终值」的形态由 RN-G ①
  //（deferFlush 循环）覆盖。
  ledger.closeBatchIfIdle(rig.OWNER);
  rig.claimInbox();
  await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
  for (let i = 16; i <= 32; i += 1) {
    await rig.readyJob(`job-rn-g${String(i).padStart(2, '0')}`, '');
  }
  assert.equal(rig.calls.inject.length, 29, '再一批：10 条目＋3 逐条＋1 聚合（配额随换代从 0 重计）');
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
    // 各自完整（分两次触发的前提是账本不发现外来终态，已不成立）。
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
  // 等待/完成消息的比较基准：必要结局（标记行＋诊断首行＋结构化字段）已知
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
  // WAIT-ITEMS-01：条目额度只随 agent/pre-step 输入代边界重置（onPreStep 经
  // attachClaimedListener 接线），本装置挂真实监听以便尾部做真实 pre-step 续接。
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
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
    assert.match(third.note ?? '', /deferred by the batch budget|因批次预算延后/,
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
      assert.match(text, /did not fit this delivery batch|没有排进当前交付批次/, '逐条说明形态');
    }
    const aggregate = textOf(rig.injections[3]);
    assert.match(aggregate, /12 more settled job|另有 12 个/, '聚合计数＝12（集合最终值）');
    assert.ok(!/targets=/.test(aggregate), '聚合示例不带 targets（一并领取）');
    // 同批重查去重：再次压住-释放循环，零新消息。
    const rehold = ledger.claimWait(rig.parent.id);
    await ledger.releaseWait(rehold, rig.parent.id);
    assert.equal(rig.injections.length, 4, '同批重复让位复查零新 send');
    // 延后候选不丢（WAIT-ITEMS-01 条目额度同代承载）：关批只复位批级状态，
    // 条目额度 spentItems 只随 agent/pre-step 输入代边界重置——同代内零等待
    // 收集容量为零、15 个延后候选原样留存；真实 pre-step 续接（宿主 waterfall
    // 同形）后条目额度归零，下一批按 FIFO 恢复波二 10 条完整正文（波三 5 条
    // 续延至再下一代）。
    ledger.closeBatchIfIdle(rig.parent.id);
    const sameGeneration = ledger.collectBatch(rig.parent.id, {});
    assert.equal(sameGeneration.delivered.length, 0, '关批不重置条目额度：同代内收集 0 条');
    assert.deepEqual([...sameGeneration.deferred].sort(), [...wave2.ids, ...wave3.ids].sort(),
      '15 个延后候选（波二 10＋波三 5）同代内原样留存');
    let preStepContinuation = 0;
    const preStepDecision = { kind: 'enter', messages: [] };
    const stepped = await rig.ctx.waterfall('agent/pre-step', {
      agent: rig.parent, messages: [], turn: 1, step: 2,
      signal: new AbortController().signal, modelSelection: {}
    }, async () => { preStepContinuation += 1; return preStepDecision; });
    assert.equal(preStepContinuation, 1, 'agent/pre-step 续接恰一次');
    assert.strictEqual(stepped, preStepDecision, 'agent/pre-step 返回下游决定原对象');
    assert.equal(ledger.subjects.get(rig.parent.id).generation.spentItems, 0,
      '输入代边界后条目额度归零（尾部说明条目不占结果条目额度）');
    const { delivered } = ledger.collectBatch(rig.parent.id, {});
    assert.deepEqual(delivered.map((item) => item.jobId), wave2.ids,
      '新输入代批装配：延后条目按 FIFO 恢复（波二 10 条）');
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
    detachLedger();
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

hostTest('ZW-C2（WAIT-F02）：零等待检查窗口内用户插话先到——立即 interrupted 交回，不等窗口耗尽（修前红＝约一秒后仍以 unconfirmed 返回）', async () => {
  // WAIT-F02：零等待的统一检查窗口内，用户插话与在途查询竞速——取消已有
  // 竞速成员（ZW-C），插话修前不在成员之列：共享 listChildren 挂起时窗口
  // （ZERO_WAIT_CHECK_MS=1000ms）耗尽按 unconfirmed 交回，真实中断原因
  //（用户已插话）被吞。修后插话先到立即以 interrupted 交回（目标消息不
  // 切断校验，§3.2.2——竞速成员只认 user 档）。
  const rig = await buildRig('zw-c2', [], { listChildren: () => new Promise(() => {}) });
  try {
    const started = Date.now();
    const pending = rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'agent', id: 'zw-c2-child' }] },
      rig.exec()
    );
    setTimeout(() => {
      const { message } = inboxPayload({
        agent: rig.parent, sourceKind: 'user', form: 'message',
        summary: 'user steer during zero-wait window', target: 'next-step'
      });
      rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message });
    }, 150);
    const outcome = await pending;
    const wall = Date.now() - started;
    assert.equal(outcome.status, 'interrupted',
      'WAIT-F02：插话先到——检查窗口内立即以 interrupted 交回（修前红＝unconfirmed）');
    assert.ok(wall < 700,
      `不等窗口耗尽（实耗 ${String(wall)} ms；修前≈1000ms 窗口后交回）`);
    const row = (outcome.targets ?? []).find((one) => one.id === 'zw-c2-child');
    assert.ok(row !== undefined && row.status === 'unknown',
      '未证实目标行如实标 unknown（挂起查询不猜状态）');
  } finally {
    await rig.dispose();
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

hostTest('RC-A：完成消息接受点登记副本（via=message）；领取事件确认后显式点名不重发', async () => {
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
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: rig.parent.id }, message: { id: rig.injections[0].id }, turn: 1 });
    const entry = ledger.jobs.get(jobId);
    assert.notEqual(entry.confirmedAt ?? null, null, '领取确认：confirmedAt 置位');
    assert.equal(ledger.subjects.get(rig.parent.id)?.recoveries?.get(jobId), undefined,
      '确认清副本');
    const again = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
    );
    assert.equal(again.status, 'completed', '终态照常');
    assert.equal(again.output, '', '第 2 档：确认后不重发正文');
    assert.ok(/already finished|先前已交付|已交付/.test(again.note),
      '现行 alreadyDelivered 说明（不误读为无输出）');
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

// RM-MATRIX（ACCEPT-RECOVERY-MESSAGE-01）：份额确认/退回按**载体消息身份**
// 匹配——一条消息多份额（同 id 全确认）、多消息各份额（逐 id）、无关消息零变动、
// 事件无消息身份零变动、退回在先领取在后（M1：returned 不被确认复活）、热更边界
// 前的旧份额（无 messageId）保守滞留。
hostTest('RM-MATRIX：份额按载体消息身份确认/退回——无关消息、无身份事件、旧份额零变动', async () => {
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
    // ③ 同 id 领取：该消息的份额确认即清。
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: owner }, message: { id: rig.injections[0].id }, turn: 1 });
    assert.ok(ledger.jobs.get(j[0]).confirmedAt !== null, '③ 同 id 领取：#1 确认');
    assert.equal(ledger.subjects.get(owner)?.recoveries?.get(j[0]), undefined, '③ 确认清副本');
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

// RM-IDLE（ACCEPT-RECOVERY-MESSAGE-01）：空闲路径多作业合并成**一条**完成消息
// （followup，S5 同款确定性装置）——一份载体、多份额同 messageId；领取该 id
// 一次性确认全部。
hostTest('RM-IDLE：合并载体一消息多份额同 id——领取一次全确认', async () => {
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
    assert.ok(ledger.jobs.get(id).confirmedAt !== null, `同 id 领取：${id} 确认`);
    assert.equal(ledger.subjects.get(rig.OWNER)?.recoveries?.get(id), undefined,
      `确认清副本：${id}`);
  }
});

// RM-ABORT（ACCEPT-ABORT-VALIDATION-01）：取消早退不豁免参数语义校验——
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

// RA-SPILL-PAGE（ACCEPT-SPILL-LOCATOR-01 续）：留存行分页续取——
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

// RA-SPILL-RESET（ACCEPT-SPILL-LOCATOR-01 续）：宿主报告的留存清单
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
    // 领取确认（份额在册会占第 1 档——确认后第 2 档领取组才是本测断言面）：
    // 同 id 领取事件确认该份额（sRig 的 inject 记录＝真实载体消息 id）。
    assert.equal(rig.calls.inject.length, 1, '前置：完成消息经 inject 接受');
    rig.listeners.get('agent/inbox/claimed')(
      { agent: { id: rig.OWNER }, message: { id: rig.calls.inject[0].id } });
    assert.ok(entry.confirmedAt !== null, '前置：领取确认（confirmedAt 置位）');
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
    entry.confirmedAt = ledger.now();
    const tier = ledger.stageRecovery('job-rst', rig.OWNER);
    assert.equal(tier?.tier, 2, '④ 点名按第 2 档');
    assert.deepEqual(tier?.spillGroup?.paths, [A, B, C, D], '④ 领取组自游标 0 全量交回');
    assert.equal(entry.spillListed, 4, '④ 领取组推进游标（预算内四条一批）');
  } finally {
    ledger.detachJob('job-rst');
  }
});

// RA-SPILL-ZW（ACCEPT-SPILL-LOCATOR-01 续·零等待主出口）：零等待主出口的留存领取组——运行中作业＋已确认
// （confirmedAt）＋缓冲空＋留存余量＋显式零等待点名 → stageRecovery 第 2 档随取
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

// RA-SPILL-RB（ACCEPT-SPILL-LOCATOR-01 续·回退凭据）：undoClaim 的留存游标回退凭据两种形态——
// 等待出口直传 collectBatch 原始装配（spillFrom）与完成消息路径预映射
// （spillBefore）同值同义，缺一即失败载体已列的说明行永不重列。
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

// RA-SPILL-TE（ACCEPT-SPILL-LOCATOR-01 续·入口终态分支）：入口终态分支的领取组渲染——终态＋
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

// RA-SPILL-TE②（ACCEPT-SPILL-LOCATOR-01 续·事实注记未准入）：入口终态分支的事实注记未准入形态——终态＋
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
    entry.deliveredFact = null; // 受控形态：从未整段交付（factBefore=null）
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
    // §2.6 输入代记账：恢复点名是首装后的下一回合——装置内手工重置代（跨回合
    // 领取的自然模型流形态；同代合计约束由 RC-GEN 专证）。
    subject.generation.spent = 0;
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
      subject.generation.spent = 0; // 下一次点名＝下一次模型输入（装置内手工重置代）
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
    // §2.6 输入代记账：第二批装配＝下一回合——装置内手工重置代（同代合计由 RC-GEN 专证；
    // spentItems 一并清零——条目配额随代复位，WAIT-ITEMS-01）。
    subject.generation.spent = 0;
    subject.generation.spentItems = 0;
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
      // §2.6 输入代记账：逐批装配＝逐回合领取——装置内手工重置代（否则第二批
      // 起只剩代内余量 100，份额被截断登记，字符上限断言失真；spentItems 一并
      // 清零——条目配额随代复位，WAIT-ITEMS-01）。
      ledger.subjects.get(ownerB).batch = null;
      ledger.subjects.get(ownerB).generation.spent = 0;
      ledger.subjects.get(ownerB).generation.spentItems = 0;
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
    assert.equal(entry.deliveredFact, null, '恢复为装配前的值（本例装配前为空）');
    assert.ok(entry.buffer.includes('AT_FINAL_PAYLOAD'), '正文按装配前原文退回缓冲');
    const pickup = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    const out = pickup.outputs.find((item) => item.job_id === jobId);
    assert.ok(out !== undefined && out.text.includes('AT_FINAL_PAYLOAD'),
      '等待载体完整交付（不因通道故障丢失）');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-G2：首等直付截断后的让位复查通知被拒——直付照常返回，首等交付事实与省略中段不受回滚影响，同主体就绪条目可领取，不重发不丢失', async () => {
  // 窗口：首次等待在等待内结算并直付——正文超份额被裁剪，省略中段经
  // pendingTail 入账、首等交付事实置位；创建调用收尾注销创建认领时做让位终局
  // 复查，同主体其他就绪条目与省略中段此刻投完成消息或延后说明。通道若恰在
  // 此刻失败，回滚只能落在被拒通知对应的条目上：直付调用照常返回，首等交付
  // 事实与省略中段不被回滚波及。RC-G 覆盖的是让出后（保活链结算）的通道失败。
  // 同主体另两条就绪条目各代表一种通知形态：B＝有正文——直付已用尽本批份额，
  // B 按额度延后、只投延后说明（说明型投递无回滚凭据）；C＝空输出——投状态行
  // 完成消息（带回滚凭据）。忙路径逐条注入，首条被拒即自该项起整队回滚。
  // 受控点：B 的结算时刻（finisher）、通道（inject 抛错）、输入代边界
  //（agent/pre-step）。
  const rig = await buildRig('rc-g2', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  try {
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
    // ② 让位复查的投递：三条通知排队（B 的延后说明、C 的状态行、A 自身省略中段
    //    的延后说明——直付已用尽本批份额），首条被拒即止。
    assert.equal(refused, 1, '复查恰发起一次 inject（首条被拒即止，不重试）');
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 1/3')),
      '诊断行如实记录失败位置（队内 3 条，第 1 条被拒）');
    assert.equal(rig.followups.length, 0, '窗口内无 followup 被接受');
    assert.equal(rig.injections.length, 0, '窗口内无注入被接受');
    // ③ 回滚只落在被拒通知对应的条目上：首等事实与中段原样。
    assert.deepEqual(entryA.deliveredFact, { via: 'first-wait', partial: true }, '首等交付事实不被回滚波及');
    assert.equal(entryA.claimedBy, null, '首等条目无悬挂认领');
    assert.ok(entryA.buffer.includes('A_MID'), '省略中段原样在缓冲');
    assert.ok(!entryA.buffer.includes('A_HEAD') && !entryA.buffer.includes('A_TAIL'),
      '缓冲只含中段（首尾不重复进入续段）');
    const middle = entryA.buffer;
    const copyA = (subject.recoveries.get(jobA) ?? [])[0];
    assert.ok(copyA !== undefined && copyA.via === 'firstwait' && copyA.returned === false,
      '首等恢复份额仍在册、未退回');
    assert.ok(entryC.claimedBy === null && entryC.deliveredFact === null && entryC.readyAt !== null,
      'C 的状态行完成消息被拒后回滚：不认领、不记已交付、保持就绪');
    assert.ok(entryB.claimedBy === null && entryB.deliveredFact === null && entryB.buffer.includes('B_PAYLOAD'),
      'B 正文未记已交付、缓冲完整');
    assert.equal(subject.unclaimedSends.size, 0, '被拒投递不滞留尾部登记（下一批取全额预算）');
    // ④ 通道恢复后的下一次让位终局复查（等待、创建认领释放走同一入口）：被回滚
    //    的 C 由完成消息补投。B 只在缓冲待领取（等待载体可取）。
    const bodyBBefore = entryB.buffer;
    const notices = () => [...rig.followups, ...rig.injections].map(messageText);
    rig.parent.inject = originalInject;
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    assert.ok(notices().some((text) => text.includes(jobC)), '被回滚的 C 由完成消息补投');
    assert.equal(entryC.deliveredFact?.via, 'message', 'C 经完成消息交付');
    assert.ok(entryB.deliveredFact === null && entryB.buffer === bodyBBefore, 'B 仍在缓冲、未记已交付');
    // ⑤ 下一步（输入代边界后批预算恢复）按句柄点名续取中段，B 随同一批次到达。
    await preStepOf(rig);
    const byHandle = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: jobA }] }, rig.exec());
    assert.equal(byHandle.job_id, jobA, '点名按句柄返回');
    assert.ok(byHandle.output.includes('A_MID'), 'A 省略中段按句柄续取到');
    assert.ok(!byHandle.output.includes('A_HEAD') && !byHandle.output.includes('A_TAIL'),
      '续段不重发直付已付的首尾');
    assert.equal(byHandle.truncated, false, '中段一次交齐');
    assert.match(byHandle.note ?? '', /attached with this batch/, '附带续段注记在场（partialDelivered）');
    // 点名形态：触发目标的续段在 output，同批其余成员在 outputs。
    assert.equal(byHandle.output, middle, 'A 中段原样一次交齐（与入账的省略中段逐字相同）');
    const textOf = (result, id) => (result.outputs ?? [])
      .find((item) => item.job_id === id)?.text;
    assert.equal(textOf(byHandle, b.job_id), bodyBBefore, 'B 正文原样随批交付');
    assert.equal(entryA.buffer, '', 'A 中段交齐（缓冲清空）');
    assert.equal(entryB.buffer, '', 'B 正文交齐');
    // ⑥ 不重发：再次无目标零等待不再出现任何已交付正文，完成消息也不携带 A、B
    //    的正文。
    const again = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.equal((again.delivered ?? []).length, 0, '再次零等待无已交付正文重现');
    const carried = [direct.result, byHandle.output,
      ...(byHandle.outputs ?? []).map((item) => item.text ?? ''),
      ...((again.outputs ?? []).map((item) => item.text ?? '')),
      again.output ?? ''];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（续取）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'B_PAYLOAD'), 1, 'B 正文恰出现一次（等待批次）');
    assert.equal(rig.followups.length, 0, '全程无 followup');
    assert.ok(!notices().some((text) => /A_HEAD|A_MID|A_TAIL|B_PAYLOAD/.test(text)),
      '完成消息不携带 A、B 的正文（已交付条目不补投）');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    detachLedger();
    await rig.dispose();
  }
});

/**
 * 首次等待内结算的直付：发起编排作业，等它的首次等待登记在册后让最新一轮结算，
 * 返回直付结果、作业标识与账面条目。
 */
const directPayInFirstWait = async (rig, label, value) => {
  const known = new Set(rig.ctx.jobs.list(rig.parent.id).map((row) => row.id));
  const pending = rig.workflow.execute(
    { ...WF_ARGS, yield_ms: 1000, meta: { name: label, description: label } }, rig.exec());
  for (let i = 0; i < 200 && ledger.subjects.get(rig.parent.id).activeWaits.size < 1; i += 1) {
    await sleep(5);
  }
  rig.finisher(undefined, value);
  const direct = await pending;
  const jobId = rig.ctx.jobs.list(rig.parent.id).map((row) => row.id).find((id) => !known.has(id));
  return { direct, jobId, entry: ledger.jobs.get(jobId) };
};

/** 该主体的输入代边界（agent/pre-step）：内容预算重置为未领取尾部、批视图丢弃。 */
const preStepOf = (rig) => rig.ctx.waterfall('agent/pre-step', {
  agent: rig.parent, messages: [], turn: 1, step: 2,
  signal: new AbortController().signal, modelSelection: {}
}, () => {});

/** 在账本登记一条已就绪的作业（终态＋缓冲正文）；登记序晚于此前入账的作业。 */
const readyLedgerJob = (rig, tag, body) => {
  const jobId = `rc-g-${tag}-${Math.random().toString(36).slice(2, 8)}`;
  ledger.noteJobStarted(rig.ctx, { agentLang: 'en', maxResultChars: 600 }, jobId, rig.parent.id);
  const entry = ledger.jobs.get(jobId);
  entry.terminal = { status: 'completed' };
  entry.buffer = body;
  return jobId;
};

/** 载体消息的正文（content 各文本段拼接）。 */
const messageText = (message) => message.content.map((part) => part.text).join('');

/** 文本片段中标记的出现次数（不重发判据）。 */
const occurrences = (parts, marker) => parts.reduce((sum, text) => sum + text.split(marker).length - 1, 0);

hostTest('RC-G3：让位复查以完成消息投递省略中段时被通道拒绝——按装配前原文整段退回缓冲、认领撤销、不记完成消息交付；通道恢复后恰补投一次，首尾不重发', async () => {
  // 窗口：首等直付截断后的下一步（输入代边界后批预算恢复）——同主体另一创建
  // 调用在首次等待内结算并直付，其收尾注销创建认领时的让位终局复查以完成
  // 消息投递前者留在缓冲的省略中段（直付不装配批次，此刻没有等待载体携带
  // 它）。省略中段仍超单份预算，复查的投递自身也被裁剪；通道此刻拒绝，回滚
  // 须按装配前原文整段退回——按裁剪文本退回会丢掉中段的后半。受控点：两次
  // 首等结算的时刻（finisher）、通道（inject 抛错）、输入代边界（agent/pre-step）。
  const rig = await buildRig('rc-g3', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  try {
    // A：首次等待内结算的直付。正文（原始 JSON）远超 600 份额——省略中段
    // （含 A_MID）仍超过单份预算，首尾（含 A_HEAD／A_TAIL）已随直付交付。
    const a = await directPayInFirstWait(rig, 'rc-g3-a',
      { proof: `A_HEAD${'h'.repeat(900)}A_MID${'m'.repeat(400)}A_TAIL` });
    assert.equal(a.direct.truncated, true, '前置：直付按份额裁剪');
    assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true }, '前置：首等交付事实置位');
    const middle = a.entry.buffer;
    assert.ok(middle.includes('A_MID') && middle.length > 600, '前置：省略中段入账且仍超单份预算');
    await preStepOf(rig);
    const noticesBefore = rig.injections.length;
    const subject = ledger.subjects.get(rig.parent.id);
    const unclaimedBefore = subject.unclaimedSends.size;
    // 通道故障：此后 inject 一律拒绝并计数；诊断走模块级 console.warn，就地捕获。
    let refused = 0;
    rig.parent.inject = () => { refused += 1; throw new Error('rc-g3 inject refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    // E：另一创建调用的首等直付——收尾的让位复查装配 A 的省略中段并被拒。
    const e = await directPayInFirstWait(rig, 'rc-g3-e', { proof: 'E_BODY' });
    console.warn = originalWarn;
    // ① 并发调用的直付不受通道失败影响；复查恰发起一次注入。
    assert.equal(e.direct.status, 'completed', 'E 的直付照常返回');
    assert.ok(e.direct.result.includes('E_BODY') && e.direct.truncated !== true, 'E 直付完整');
    assert.equal(refused, 1, '复查恰发起一次 inject（被拒即止，不重试）');
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 1/1')),
      '诊断行如实记录失败位置（队内仅省略中段一条）');
    assert.equal(rig.injections.length, noticesBefore, '被拒投递未被接受');
    // ② 回滚：省略中段按装配前原文整段退回（不是裁剪后的首尾），认领撤销，
    //    被拒的完成消息不记交付、不登记副本、不滞留尾部登记。
    assert.equal(a.entry.claimedBy, null, '认领撤销');
    assert.equal(a.entry.buffer, middle, '省略中段按装配前原文整段退回缓冲');
    // RC-G6 收紧（原为「为空或仍为首等」的析取）：回滚恢复装配前的交付事实，
    // 不写空——写空会让随后的点名续取重读宿主一次性 result。
    assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true },
      '被拒的完成消息不记已交付：交付事实仍是装配前的首等直付部分交付事实');
    assert.ok(a.entry.readyAt !== null, '条目保持就绪');
    const copiesA = () => subject.recoveries.get(a.jobId) ?? [];
    assert.equal(copiesA().length, 1, '被拒投递不登记副本（仍只有首等直付的份额）');
    assert.equal(copiesA()[0].via, 'firstwait', '首等份额原样在册');
    assert.equal(subject.unclaimedSends.size, unclaimedBefore, '被拒投递不滞留尾部登记');
    // ③ 通道恢复后、下一步的让位终局复查：省略中段经完成消息补投恰一次——按
    //    单份预算裁剪、余段留缓冲；消息不含已付首尾与 E 的正文。
    rig.parent.inject = originalInject;
    await preStepOf(rig);
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    const message = rig.injections[noticesBefore];
    assert.equal(rig.injections.length, noticesBefore + 1, '省略中段补投恰一次');
    const text = messageText(message);
    assert.ok(text.includes(a.jobId), '消息归属 A');
    assert.match(text, /truncated/i, '补投按单份预算裁剪并标注');
    assert.ok(!text.includes('A_HEAD') && !text.includes('A_TAIL') && !text.includes('E_BODY'),
      '消息不重发直付已付的首尾，也不带 E 的正文');
    assert.deepEqual(a.entry.deliveredFact, { via: 'message', partial: true }, '补投记完成消息交付（仍为部分）');
    assert.equal(a.entry.claimedBy, null, '认领在宿主接受点释放');
    const remainder = a.entry.buffer;
    // 补投按单份预算首尾保留裁剪：余段＝省略中段里再次被省略的中段原文。
    const paid = Number(/\((\d+) chars\)/.exec(text)?.[1]);
    assert.equal(paid, 600, '补投取满单份预算（新输入代批预算已恢复）');
    const { omittedMiddle } = await import('../lib/output.js');
    assert.equal(remainder, omittedMiddle(middle, paid), '余段＝省略中段按单份预算裁剪后省略的中段');
    assert.ok(remainder !== '' && middle.includes(remainder) && remainder.length < middle.length,
      '余段非空，且是省略中段的一部分');
    assert.ok(copiesA().some((copy) => copy.via === 'message' && copy.messageId === message.id),
      '补投份额按载体消息登记');
    // ④ 再下一步（宿主已领取补投消息——尾部登记随之退出、批预算恢复）按句柄
    //    点名续取余段：一次交齐，不重读宿主。
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: rig.parent.id }, message: { id: message.id }, turn: 2 });
    assert.equal(subject.unclaimedSends.has(message.id), false, '补投消息被领取后退出尾部登记');
    await preStepOf(rig);
    const byHandle = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    assert.equal(byHandle.output, remainder, '余段原样一次交齐');
    assert.equal(byHandle.truncated, false, '余段未再裁剪');
    assert.equal(a.entry.buffer, '', '余段交齐（缓冲清空）');
    // ⑤ 不重发：各标记在全部载体中恰出现一次。
    const carried = [a.direct.result, e.direct.result, text, byHandle.output,
      ...(byHandle.outputs ?? []).map((item) => item.text ?? '')];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（完成消息或续取）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'E_BODY'), 1, 'E 正文恰出现一次（直付）');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RC-G4：让位复查队列中省略中段已被宿主接受、后续条目被拒——已接受的中段保持交付、不回滚不重发；被拒条目按原文退回并可补投', async () => {
  // 同一次让位复查的两条投递按账本登记序排队：前者是首等直付截断条目的省略
  // 中段，宿主接受；后者是同主体另一就绪正文，通道拒绝。回滚边界按宿主提交点
  // 划——已接受项的交付事实、认领释放与份额登记保持，只有失败项及其后退回。
  // 受控点：首等结算时刻（finisher）、通道（第 2 次 inject 抛错）、输入代边界。
  const rig = await buildRig('rc-g4', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  try {
    const a = await directPayInFirstWait(rig, 'rc-g4-a',
      { proof: `A_HEAD${'h'.repeat(500)}A_MID${'m'.repeat(400)}A_TAIL` });
    assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true }, '前置：首等直付截断、省略中段入账');
    // S：登记序晚于 A 的就绪正文——复查队列排在省略中段之后。
    const jobS = readyLedgerJob(rig, 's', 'S_PAYLOAD');
    const entryS = ledger.jobs.get(jobS);
    const subject = ledger.subjects.get(rig.parent.id);
    await preStepOf(rig);
    const noticesBefore = rig.injections.length;
    const unclaimedBefore = subject.unclaimedSends.size;
    // 通道故障：第 1 次注入接受，第 2 次起拒绝并计数。
    let attempts = 0;
    rig.parent.inject = (message) => {
      attempts += 1;
      if (attempts >= 2) throw new Error('rc-g4 inject refused');
      originalInject(message);
    };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    console.warn = originalWarn;
    // ① 两次注入尝试：省略中段已接受，S 被拒。
    assert.equal(attempts, 2, '恰尝试两次 inject（第 2 次被拒即止）');
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 2/2')),
      '诊断行如实记录失败位置（队内 2 条，第 2 条被拒）');
    assert.equal(rig.injections.length, noticesBefore + 1, '省略中段已注入（恰一条）');
    const message = rig.injections[noticesBefore];
    const text = messageText(message);
    assert.ok(text.includes(a.jobId) && text.includes('A_MID'), '注入的是 A 的省略中段');
    assert.ok(!text.includes('A_HEAD') && !text.includes('A_TAIL') && !text.includes('S_PAYLOAD'),
      '消息不重发直付已付的首尾，也不带 S 的正文');
    // ② 已接受项不回滚：交付事实与份额登记保持，认领已在宿主接受点释放。
    assert.deepEqual(a.entry.deliveredFact, { via: 'message' }, '省略中段记完成消息交付');
    assert.equal(a.entry.claimedBy, null, '认领在宿主接受点释放');
    assert.equal(a.entry.buffer, '', '省略中段交齐（缓冲清空）');
    assert.ok((subject.recoveries.get(a.jobId) ?? [])
      .some((copy) => copy.via === 'message' && copy.messageId === message.id),
    '已接受项的份额按载体消息登记');
    assert.equal(subject.unclaimedSends.size, unclaimedBefore + 1, '已接受项的尾部登记保留');
    // ③ 失败项退回：不认领、不记已交付、正文原样、保持就绪；不登记副本。
    assert.ok(entryS.claimedBy === null && entryS.deliveredFact === null && entryS.readyAt !== null,
      'S 被拒后回滚：不认领、不记已交付、保持就绪');
    assert.equal(entryS.buffer, 'S_PAYLOAD', 'S 正文按原文退回缓冲');
    assert.equal(subject.recoveries.get(jobS), undefined, '被拒项不登记副本');
    // ④ 通道恢复后的下一次让位终局复查：只补投 S，省略中段不再出现。
    rig.parent.inject = originalInject;
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    assert.equal(rig.injections.length, noticesBefore + 2, '补投恰一条');
    const retry = messageText(rig.injections.at(-1));
    assert.ok(retry.includes(jobS) && retry.includes('S_PAYLOAD'), 'S 经完成消息补投');
    assert.ok(!retry.includes('A_MID'), '省略中段不重投');
    assert.equal(entryS.deliveredFact?.via, 'message', 'S 经完成消息交付');
    // ⑤ 不重发：各标记在全部载体中恰出现一次；再次零等待无已交付正文。
    const again = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    const carried = [a.direct.result, text, retry,
      ...(again.outputs ?? []).map((item) => item.text ?? ''), again.output ?? ''];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（完成消息）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'S_PAYLOAD'), 1, 'S 正文恰出现一次（完成消息）');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RC-G5：主体空闲时的让位复查合并投递被拒——含省略中段的整队回滚；通道恢复后合并消息恰一条', async () => {
  // 空闲通道单次 followup 投递整队合并消息，无部分接受——失败即整队回滚：队内
  // 的省略中段与同主体就绪正文都按装配前原文退回缓冲、认领撤销。受控点：首等
  // 结算时刻（finisher）、主体状态与 followup（抛错）、输入代边界（agent/pre-step）。
  const rig = await buildRig('rc-g5', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalFollowup = rig.parent.followup;
  try {
    const a = await directPayInFirstWait(rig, 'rc-g5-a',
      { proof: `A_HEAD${'h'.repeat(500)}A_MID${'m'.repeat(400)}A_TAIL` });
    assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true }, '前置：首等直付截断、省略中段入账');
    const middle = a.entry.buffer;
    const jobS = readyLedgerJob(rig, 's', 'S_PAYLOAD');
    const entryS = ledger.jobs.get(jobS);
    const subject = ledger.subjects.get(rig.parent.id);
    await preStepOf(rig);
    const injectionsBefore = rig.injections.length;
    const unclaimedBefore = subject.unclaimedSends.size;
    // 主体空闲，合并 followup 被拒；诊断走模块级 console.warn，就地捕获。
    let attempts = 0;
    rig.parent.status = 'idle';
    rig.parent.followup = () => { attempts += 1; throw new Error('rc-g5 followup refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    console.warn = originalWarn;
    // ① 单条合并 followup 被拒：无任何投递被接受。
    assert.equal(attempts, 1, '恰发起一次 followup（整队合并，被拒即止）');
    assert.equal(rig.followups.length, 0, '无 followup 被接受');
    assert.equal(rig.injections.length, injectionsBefore, '空闲通道不走 inject');
    assert.ok(warnings.some((text) => text.includes('completion delivery for')
      && text.includes('failed: rc-g5 followup refused')), '诊断行如实记录失败原因');
    // ② 整队回滚：省略中段与 S 正文按原文退回、认领撤销、不记已交付；被拒的
    //    合并消息不滞留尾部登记。
    assert.equal(a.entry.claimedBy, null, '省略中段的认领撤销');
    assert.equal(a.entry.buffer, middle, '省略中段按原文退回缓冲');
    // RC-G6 收紧（原为「为空或仍为首等」的析取）：整队回滚恢复装配前的交付事实。
    assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true },
      '被拒的合并投递不记已交付：交付事实仍是装配前的首等直付部分交付事实');
    assert.ok(entryS.claimedBy === null && entryS.deliveredFact === null && entryS.buffer === 'S_PAYLOAD',
      'S 认领撤销、未记已交付、正文原样');
    assert.equal(subject.unclaimedSends.size, unclaimedBefore, '被拒的合并消息不滞留尾部登记');
    assert.equal(subject.recoveries.get(jobS), undefined, '被拒项不登记副本');
    // ③ 通道恢复后、下一步的让位终局复查：合并消息恰一条，省略中段与 S 正文各
    //    恰一次，不重发直付已付的首尾。被拒装配的计费与名额已由回滚退还（RR-R13
    //    专证不越过代边界的同窗一腿）；这里按原判据越过输入代边界后复查。
    rig.parent.followup = originalFollowup;
    await preStepOf(rig);
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    assert.equal(rig.followups.length, 1, '合并 followup 恰一条');
    const text = messageText(rig.followups[0]);
    assert.ok(text.includes(a.jobId) && text.includes(jobS), '合并消息归属 A 与 S');
    assert.deepEqual(a.entry.deliveredFact, { via: 'message' }, '省略中段经完成消息交付');
    assert.equal(entryS.deliveredFact?.via, 'message', 'S 经完成消息交付');
    const carried = [a.direct.result, text];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（合并消息）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'S_PAYLOAD'), 1, 'S 正文恰出现一次（合并消息）');
  } finally {
    console.warn = originalWarn;
    rig.parent.followup = originalFollowup;
    detachLedger();
    await rig.dispose();
  }
});

// ── RC-G6：续段装配被拒的回滚恢复装配前的已交付事实（设计 §2.6 在途仲裁）──
// 窗口：首等直付截断（事实 { via: 'first-wait', partial: true }、省略中段在缓冲）
// 之后，续段由完成消息或等待批次装配，投递被拒或等待出口抛错而回滚。回滚凭据
// 须携带装配前的已交付事实，undoClaim 恢复该值而不是写空。修前回滚把事实写空，
// 随后按句柄点名续取经 readSettled 重读宿主一次性 result，已付首尾与中段重复
// 进入模型（A_HEAD／A_MID／A_TAIL 在全部载体合计各出现 2 次）。标记计数口径同
// RC-G2 ⑥：正确交付下各标记在全部模型可见载体合计恰 1 次。

/** RC-G6 各腿共用的首等直付载荷：直付保留首尾（A_HEAD／A_TAIL），省略中段含 A_MID。 */
const RC_G6_PROOF = { proof: `A_HEAD${'h'.repeat(500)}A_MID${'m'.repeat(400)}A_TAIL` };

/**
 * 包一层宿主 `jobs.read`，计数对指定作业的读取。点名续取不得重读宿主一次性
 * `result`（需求 2.2.5：状态可重复查询，结果不可重复交付）。
 */
const countHostReads = (rig, jobId) => {
  const realRead = rig.ctx.jobs.read;
  let count = 0;
  rig.ctx.jobs.read = (...args) => {
    if (args[0] === jobId) count += 1;
    return realRead.apply(rig.ctx.jobs, args);
  };
  return { count: () => count, restore: () => { rig.ctx.jobs.read = realRead; } };
};

/** 回滚后的条目状态：交付事实恢复为装配前的首等直付部分交付事实，认领撤销，缓冲即省略中段。 */
const assertRestoredFact = (a, middle, label) => {
  assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true },
    `${label}：回滚后交付事实仍为首等直付的部分交付事实（不写空）`);
  assert.equal(a.entry.claimedBy, null, `${label}：认领撤销`);
  assert.equal(a.entry.buffer, middle, `${label}：缓冲逐字等于省略中段`);
};

/** 等待出口的异常接缝（同 RA-EXIT-CLEANUP 的出口回滚路径）：装配之后的下一次 entryFor 抛错一次。 */
const armAfterAssemblyFailure = () => {
  const realCollect = ledger.collectBatch;
  const realEntryFor = ledger.entryFor;
  let armed = false;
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
  return () => { ledger.collectBatch = realCollect; ledger.entryFor = realEntryFor; };
};

hostTest('RC-G6-a：首等直付截断后，忙路径复查投递省略中段被拒——回滚恢复首等交付事实，点名续取只交中段、不重读宿主', async () => {
  // 窗口同 RC-G3：A 首等直付截断 → 下一步另一创建调用 E 的首等直付收尾触发让位
  // 终局复查，以完成消息（inject）投 A 的省略中段、被拒 → 回滚。修前：事实被写
  // 空，按句柄点名续取重读宿主，返回含 A_HEAD／A_TAIL，合计 2／2／2，且不带续段
  // 注记。受控点：两次首等结算时刻（finisher）、通道（inject 抛错）、输入代边界。
  const rig = await buildRig('rc-g6-a', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  let reads = null;
  try {
    const a = await directPayInFirstWait(rig, 'rc-g6-a-job', RC_G6_PROOF);
    assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true }, '前置：首等直付截断、首等交付事实置位');
    const middle = a.entry.buffer;
    assert.ok(middle.includes('A_MID'), '前置：省略中段入账');
    await preStepOf(rig);
    const noticesBefore = rig.followups.length + rig.injections.length;
    reads = countHostReads(rig, a.jobId);
    // 通道故障：此后 inject 一律拒绝并计数；诊断走模块级 console.warn，就地捕获。
    let refused = 0;
    rig.parent.inject = () => { refused += 1; throw new Error('rc-g6 inject refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    const e = await directPayInFirstWait(rig, 'rc-g6-e', { proof: 'E_BODY' });
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    assert.equal(e.direct.status, 'completed', 'E 的直付照常返回');
    assert.equal(refused, 1, '复查恰发起一次 inject（被拒即止，不重试）');
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 1/1')),
      '诊断行如实记录失败位置');
    assert.equal(rig.followups.length + rig.injections.length, noticesBefore, '被拒投递未被接受');
    // ① 回滚状态。
    assertRestoredFact(a, middle, '忙路径');
    // ② 点名续取不读宿主；③ 只交中段并附续段注记。
    await preStepOf(rig);
    const byHandle = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    assert.equal(reads.count(), 0, '回滚到点名续取之后，对宿主 jobs.read 该作业的调用次数为 0');
    assert.equal(byHandle.job_id, a.jobId, '点名按句柄返回');
    assert.equal(byHandle.output, middle, '续取只交省略中段（与入账的中段逐字相同）');
    assert.equal(byHandle.truncated, false, '中段一次交齐');
    assert.match(byHandle.note ?? '', /attached with this batch/, '附续段注记（partialDelivered）');
    assert.ok(!/not attached this time/.test(byHandle.note ?? ''),
      '中段一次交齐，不带待领取注记（partialPending）');
    assert.equal(a.entry.buffer, '', 'A 中段交齐');
    // ④ 全部载体各标记恰一次；完成消息不携带 A 的正文。
    const notices = () => [...rig.followups, ...rig.injections].map(messageText);
    const carried = [a.direct.result, byHandle.output, e.direct.result,
      ...(byHandle.outputs ?? []).map((item) => item.text ?? ''), ...notices()];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（续取）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'E_BODY'), 1, 'E 正文恰出现一次（直付）');
    assert.ok(!notices().some((text) => /A_HEAD|A_MID|A_TAIL/.test(text)), '完成消息不携带 A 的正文');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    reads?.restore();
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RC-G6-b：首等直付截断后，主体空闲时的让位复查合并投递被拒——整队回滚恢复首等交付事实，点名续取只交中段、不重读宿主', async () => {
  // 窗口同 RC-G5：A 的省略中段与同主体就绪正文 S 合并为一条 followup，被拒即
  // 整队回滚。修前点名续取重读宿主，合计 2／2／2。受控点：首等结算时刻
  //（finisher）、主体状态与 followup（抛错）、输入代边界（agent/pre-step）。
  const rig = await buildRig('rc-g6-b', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalFollowup = rig.parent.followup;
  const originalStatus = rig.parent.status;
  let reads = null;
  try {
    const a = await directPayInFirstWait(rig, 'rc-g6-b-job', RC_G6_PROOF);
    const middle = a.entry.buffer;
    const jobS = readyLedgerJob(rig, 's', 'S_PAYLOAD');
    const entryS = ledger.jobs.get(jobS);
    await preStepOf(rig);
    reads = countHostReads(rig, a.jobId);
    // 主体空闲，合并 followup 被拒；诊断走模块级 console.warn，就地捕获。
    let attempts = 0;
    rig.parent.status = 'idle';
    rig.parent.followup = () => { attempts += 1; throw new Error('rc-g6 followup refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    console.warn = originalWarn;
    rig.parent.followup = originalFollowup;
    rig.parent.status = originalStatus;
    assert.equal(attempts, 1, '恰发起一次 followup（整队合并，被拒即止）');
    assert.ok(warnings.some((text) => text.includes('completion delivery for')
      && text.includes('rc-g6 followup refused')), '诊断行如实记录失败原因');
    // ① 回滚状态：A 的事实恢复；S 按原文退回、不记已交付。
    assertRestoredFact(a, middle, '空闲合并');
    assert.ok(entryS.claimedBy === null && entryS.deliveredFact === null && entryS.buffer === 'S_PAYLOAD',
      'S 认领撤销、未记已交付、正文原样');
    // ② ③ 点名续取：A 的中段随触发目标返回，S 正文随同一批次到达。
    await preStepOf(rig);
    const byHandle = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    assert.equal(reads.count(), 0, '回滚到点名续取之后，对宿主 jobs.read 该作业的调用次数为 0');
    assert.equal(byHandle.output, middle, '续取只交省略中段（与入账的中段逐字相同）');
    assert.equal(byHandle.truncated, false, '中段一次交齐');
    assert.match(byHandle.note ?? '', /attached with this batch/, '附续段注记（partialDelivered）');
    const textOf = (result, id) => (result.outputs ?? []).find((item) => item.job_id === id)?.text;
    assert.equal(textOf(byHandle, jobS), 'S_PAYLOAD', 'S 正文原样随批交付');
    // ④ 同 RC-G2 ⑥：再次零等待不重现，全部载体各标记恰一次，完成消息不携带 A、S 的正文。
    const again = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    assert.equal((again.delivered ?? []).length, 0, '再次零等待无已交付正文重现');
    const notices = () => [...rig.followups, ...rig.injections].map(messageText);
    const carried = [a.direct.result, byHandle.output,
      ...(byHandle.outputs ?? []).map((item) => item.text ?? ''),
      ...((again.outputs ?? []).map((item) => item.text ?? '')), again.output ?? '', ...notices()];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（续取）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'S_PAYLOAD'), 1, 'S 正文恰出现一次（等待批次）');
    assert.ok(!notices().some((text) => /A_HEAD|A_MID|A_TAIL|S_PAYLOAD/.test(text)),
      '完成消息不携带 A、S 的正文（已交付条目不补投）');
  } finally {
    console.warn = originalWarn;
    rig.parent.followup = originalFollowup;
    rig.parent.status = originalStatus;
    reads?.restore();
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RC-G6-c：等待出口装配省略中段后抛错回滚，让位复查的完成消息同被拒——两次回滚都恢复首等交付事实，点名续取只交中段、不重读宿主', async () => {
  // 窗口：按句柄点名续取，collectBatch 装配之后的下一次 entryFor 抛错一次 →
  // 等待出口 catch 按 lastCollected 回滚 → 出口清理的让位终局复查以完成消息投
  // 中段、通道拒绝 → 再次回滚。等待出口的回滚条目直传 collectBatch 的原始装配，
  // 完成消息路径的回滚经凭据映射——两处凭据都要携带装配前的交付事实。修前两次
  // 回滚都把事实写空，再点名即重读宿主，合计 2／2／2。
  const rig = await buildRig('rc-g6-c', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  let reads = null;
  let disarm = () => {};
  try {
    const a = await directPayInFirstWait(rig, 'rc-g6-c-job', RC_G6_PROOF);
    const middle = a.entry.buffer;
    await preStepOf(rig);
    const noticesBefore = rig.followups.length + rig.injections.length;
    reads = countHostReads(rig, a.jobId);
    disarm = armAfterAssemblyFailure();
    let refused = 0;
    rig.parent.inject = () => { refused += 1; throw new Error('rc-g6 inject refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    let thrown = '';
    try {
      await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    } catch (error) {
      thrown = String(error?.message ?? error);
    }
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    disarm();
    assert.ok(thrown.includes('rc-g6 after-assembly failure'), '出口异常原样上抛');
    assert.equal(refused, 1, '让位复查的完成消息恰尝试一次、被拒');
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 1/1')),
      '诊断行如实记录失败位置');
    assert.equal(rig.followups.length + rig.injections.length, noticesBefore, '被拒投递未被接受');
    // ① 回滚状态。
    assertRestoredFact(a, middle, '等待出口');
    // ② ③ 点名续取。
    await preStepOf(rig);
    const byHandle = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    assert.equal(reads.count(), 0, '回滚到点名续取之后，对宿主 jobs.read 该作业的调用次数为 0');
    assert.equal(byHandle.output, middle, '续取只交省略中段（与入账的中段逐字相同）');
    assert.equal(byHandle.truncated, false, '中段一次交齐');
    assert.match(byHandle.note ?? '', /attached with this batch/, '附续段注记（partialDelivered）');
    assert.equal(a.entry.buffer, '', 'A 中段交齐');
    // ④ 全部载体各标记恰一次；完成消息不携带 A 的正文。
    const notices = () => [...rig.followups, ...rig.injections].map(messageText);
    const carried = [a.direct.result, byHandle.output,
      ...(byHandle.outputs ?? []).map((item) => item.text ?? ''), ...notices()];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（续取）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.ok(!notices().some((text) => /A_HEAD|A_MID|A_TAIL/.test(text)), '完成消息不携带 A 的正文');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    disarm();
    reads?.restore();
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RC-G6-d：首等直付截断条目的读取失败注记被拒——回滚恢复首等交付事实、清注记占位、保缓冲（只断言回滚状态）', async () => {
  // 读取失败注记的回滚凭据同样携带装配前的交付事实（三类凭据形态一致）。装置：
  // 首等直付截断后直接置 entry.readFailed = true（与 readIncremental 失败分支同一
  // 置位），让位复查投读取失败注记时通道拒绝。带部分事实且 readFailed 为真的条目
  // 在生产流程中不可达——readIncremental 只对显式点名的运行中作业调用，首等内
  // 结算的作业在此之前没有被等待载体点名过；定论读取的失败分支排在事实短路之后。
  // 不继续点名：点名走事实短路不读宿主，readFailed 不会被清除，collectBatch 先走
  // 读取失败分支、交回读取失败注记而不是中段，那个结局不是本例的判据。
  const rig = await buildRig('rc-g6-d', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  try {
    const a = await directPayInFirstWait(rig, 'rc-g6-d-job', RC_G6_PROOF);
    const middle = a.entry.buffer;
    await preStepOf(rig);
    a.entry.readFailed = true;
    const noticesBefore = rig.followups.length + rig.injections.length;
    let refused = 0;
    rig.parent.inject = () => { refused += 1; throw new Error('rc-g6 inject refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    await ledger.releaseWait(ledger.claimWait(rig.parent.id), rig.parent.id);
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    assert.equal(refused, 1, '让位复查恰投一次读取失败注记（被拒即止）');
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 1/1')),
      '诊断行如实记录失败位置');
    assert.equal(rig.followups.length + rig.injections.length, noticesBefore, '被拒注记未被接受');
    assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true },
      '回滚后交付事实仍为首等直付的部分交付事实（不写空）');
    assert.equal(a.entry.readFailedNoted, false, '注记没送达：通知占位复位（允许下一载体重投）');
    assert.equal(a.entry.claimedBy, null, '认领撤销');
    assert.equal(a.entry.buffer, middle, '注记凭据不带原文：走保缓冲分支，缓冲逐字等于省略中段');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RC-G6-g：首等直付截断条目的读取失败注记经等待批次装配后出口回滚——恢复首等交付事实、清注记占位、保缓冲（只断言回滚状态）', async () => {
  // 同 RC-G6-d 的条目状态，换等待载体：collectBatch 的读取失败分支把注记条目
  // 交进批次，等待出口按 lastCollected 直传该条目回滚——注记条目同样须携带
  // 装配前的交付事实。出口清理的让位复查会再投一次注记，通道同样拒绝。
  const rig = await buildRig('rc-g6-g', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  let disarm = () => {};
  try {
    const a = await directPayInFirstWait(rig, 'rc-g6-g-job', RC_G6_PROOF);
    const middle = a.entry.buffer;
    await preStepOf(rig);
    a.entry.readFailed = true;
    const noticesBefore = rig.followups.length + rig.injections.length;
    disarm = armAfterAssemblyFailure();
    let refused = 0;
    rig.parent.inject = () => { refused += 1; throw new Error('rc-g6 inject refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    let thrown = '';
    try {
      await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    } catch (error) {
      thrown = String(error?.message ?? error);
    }
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    disarm();
    assert.ok(thrown.includes('rc-g6 after-assembly failure'), '出口异常原样上抛');
    assert.equal(refused, 1, '让位复查恰再投一次读取失败注记（被拒即止）');
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 1/1')),
      '诊断行如实记录失败位置');
    assert.equal(rig.followups.length + rig.injections.length, noticesBefore, '被拒注记未被接受');
    assert.deepEqual(a.entry.deliveredFact, { via: 'first-wait', partial: true },
      '回滚后交付事实仍为首等直付的部分交付事实（不写空）');
    assert.equal(a.entry.readFailedNoted, false, '注记没送达：通知占位复位（允许下一载体重投）');
    assert.equal(a.entry.claimedBy, null, '认领撤销');
    assert.equal(a.entry.buffer, middle, '注记条目不带原文：走保缓冲分支，缓冲逐字等于省略中段');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    disarm();
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RC-G6-e：续段的续段再回滚——等待续取再截断后等待出口回滚，事实恢复为装配前的续段事实（不是首等事实），点名不重读', async () => {
  // 回滚恢复的是**装配前**的值，不是常量：第二次装配前的事实已是续段的
  // { via: 'wait', partial: true }（省略中段仍超单份预算，等待续取再被裁剪），
  // 等待出口回滚后须恢复为它——恢复成首等事实或写空都不对（写空即点名重读）。
  const rig = await buildRig('rc-g6-e', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  let reads = null;
  let disarm = () => {};
  try {
    const a = await directPayInFirstWait(rig, 'rc-g6-e-job',
      { proof: `A_HEAD${'h'.repeat(900)}A_MID${'m'.repeat(400)}A_TAIL` });
    const middle = a.entry.buffer;
    assert.ok(middle.length > 600, '前置：省略中段仍超单份预算');
    await preStepOf(rig);
    const first = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    assert.equal(first.truncated, true, '前置：等待续取再被裁剪');
    assert.deepEqual(a.entry.deliveredFact, { via: 'wait', partial: true }, '前置：续段的部分交付事实');
    const remainder = a.entry.buffer;
    assert.ok(remainder !== '', '前置：余段在缓冲');
    // 第二次等待：装配余段后出口抛错回滚，让位复查的完成消息同被通道拒绝。
    await preStepOf(rig);
    reads = countHostReads(rig, a.jobId);
    disarm = armAfterAssemblyFailure();
    let refused = 0;
    rig.parent.inject = () => { refused += 1; throw new Error('rc-g6 inject refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    let thrown = '';
    try {
      await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    } catch (error) {
      thrown = String(error?.message ?? error);
    }
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    disarm();
    assert.ok(thrown.includes('rc-g6 after-assembly failure'), '出口异常原样上抛');
    assert.equal(refused, 1, '让位复查的完成消息恰尝试一次、被拒');
    assert.deepEqual(a.entry.deliveredFact, { via: 'wait', partial: true },
      '回滚恢复装配前的续段事实（不写空，也不退回首等事实）');
    assert.equal(a.entry.claimedBy, null, '认领撤销');
    assert.equal(a.entry.buffer, remainder, '缓冲逐字等于第二次装配前的余段');
    // 点名不重读：余段一次交齐。
    await preStepOf(rig);
    const again = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: a.jobId }] }, rig.exec());
    assert.equal(reads.count(), 0, '回滚到点名续取之后，对宿主 jobs.read 该作业的调用次数为 0');
    assert.equal(again.output, remainder, '余段原样一次交齐');
    assert.equal(again.truncated, false, '余段未再裁剪');
    assert.equal(a.entry.buffer, '', '余段交齐');
    assert.match(again.note ?? '', /attached with this batch/, '附续段注记（partialDelivered）');
    // 全部载体各标记恰一次；完成消息不携带 A 的正文。
    const notices = () => [...rig.followups, ...rig.injections].map(messageText);
    const carried = [a.direct.result, first.output, again.output,
      ...(first.outputs ?? []).map((item) => item.text ?? ''),
      ...(again.outputs ?? []).map((item) => item.text ?? ''), ...notices()];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（等待续取）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
    assert.ok(!notices().some((text) => /A_HEAD|A_MID|A_TAIL/.test(text)), '完成消息不携带 A 的正文');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    disarm();
    reads?.restore();
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RC-G6-f（对照）：同窗口回滚后改为不带目标的零等待领取——不读宿主，各标记恰一次', async () => {
  // 对照：不带目标的零等待经 discoverForeignResults 对已证终态条目跳过读取、
  // 直接取缓冲，修前修后都不重读——重复只发生在按句柄点名的 readSettled 路径。
  // 本例锁定零等待领取不因回滚恢复事实而改变。
  const rig = await buildRig('rc-g6-f', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const warnings = [];
  const originalWarn = console.warn;
  const originalInject = rig.parent.inject;
  let reads = null;
  try {
    const a = await directPayInFirstWait(rig, 'rc-g6-f-job', RC_G6_PROOF);
    const middle = a.entry.buffer;
    await preStepOf(rig);
    reads = countHostReads(rig, a.jobId);
    rig.parent.inject = () => { throw new Error('rc-g6 inject refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    const e = await directPayInFirstWait(rig, 'rc-g6-e', { proof: 'E_BODY' });
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    assert.ok(warnings.some((text) => text.includes('completion delivery for') && text.includes('failed at item 1/1')),
      '诊断行记录：复查投递省略中段被拒（与 RC-G6-a 同一窗口）');
    await preStepOf(rig);
    const pickup = await rig.waiter.execute({ wait_ms: 0 }, rig.exec());
    const textOf = (result, id) => (result.outputs ?? []).find((item) => item.job_id === id)?.text;
    assert.equal(textOf(pickup, a.jobId), middle, '零等待自缓冲领取省略中段（与入账的中段逐字相同）');
    assert.equal(reads.count(), 0, '全程对宿主 jobs.read 该作业的调用次数为 0');
    const carried = [a.direct.result, e.direct.result,
      ...(pickup.outputs ?? []).map((item) => item.text ?? ''), pickup.output ?? ''];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰出现一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰出现一次（零等待）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰出现一次（直付）');
  } finally {
    console.warn = originalWarn;
    rig.parent.inject = originalInject;
    reads?.restore();
    detachLedger();
    await rig.dispose();
  }
});


// ── RR 系列（投递回滚退还批内容字符与条目名额，设计 §2.6 在途仲裁）──────────────
//
// 修前：装配时扣掉的批内容字符与条目名额在回滚时不恢复。本线的记账单位是输入代
// （generation.spent／spentItems，批视图只是当前批的投影），被拒装配让 spent 虚高，
// 同代内其后每一次开批的视图都被压低，直到下一个 agent/pre-step——同窗的让位复查
// 只能发延后说明、正文零交付（盲测 RB-1／RB-3／RB-9），同一正文连续失败逐步吃掉
// 余量（RB-2）。修后：四类凭据（#takeShare 正文、空正文合成条目、读取失败注记、
// 恢复条目）带计费时的批视图与计费字符，undoClaim 只在该视图仍是主体的开放批时
// 退还被拒装配自己的字符与 1 个条目名额，同一凭据只退一次；延后说明的名额与首等
// 直付的名额不在本系列范围（首等名额不退是既有决定，见 RA-FIRSTWAIT-ITEMS）。
//
// 读数口径：bookOf＝输入代 spent／spentItems 与开放批视图 remaining／items。出口
// 收尾的让位复查紧随回滚，事后再读看到的是已接受装配的计费，所以回滚后的读数经
// 包装 undoClaim 在真实回滚返回之后取。

/** 记账读数：输入代的 spent／spentItems 与开放批视图的 remaining／items（无开放批为 null）。 */
const bookOf = (owner) => {
  const subject = ledger.subjects.get(owner);
  return {
    spent: subject.generation.spent,
    spentItems: subject.generation.spentItems,
    remaining: subject.batch === null ? null : subject.batch.remaining,
    items: subject.batch === null ? null : subject.batch.items
  };
};

/** sRig 装置上的让位终局复查（无目标等待的注销）与输入代边界（agent/pre-step）。 */
const rrReview = (rig) => ledger.releaseWait(ledger.claimWait(rig.OWNER), rig.OWNER);
const rrStep = (rig) => rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});

/** 说明型消息（延后说明）的识别：完成消息通道里正文以外的 send。 */
const RR_NOTE = /did not fit this|more settled|also deferred|deferred by the batch budget/i;

/** 通道替身连续拒绝前 times 次 inject；被拒的尝试照常记入 calls.inject，accepted＝其后的接受记录。 */
const refuseInject = (rig, times) => {
  const original = rig.agent.inject;
  let left = times;
  rig.agent.inject = (message) => {
    rig.calls.inject.push(message);
    if (left > 0) {
      left -= 1;
      throw new Error(`inject refused (${String(times - left)}/${String(times)})`);
    }
  };
  return {
    accepted: () => rig.calls.inject.slice(times),
    restore: () => { rig.agent.inject = original; }
  };
};

/** 同 refuseInject，针对空闲通道的 followup。 */
const refuseFollowup = (rig, times) => {
  const original = rig.agent.followup;
  let left = times;
  rig.agent.followup = (message) => {
    rig.calls.followup.push(message);
    if (left > 0) {
      left -= 1;
      throw new Error(`followup refused (${String(times - left)}/${String(times)})`);
    }
  };
  return {
    accepted: () => rig.calls.followup.slice(times),
    restore: () => { rig.agent.followup = original; }
  };
};

/** 包一层 sRig 的 jobs.read：计数对指定作业的宿主读取（一次性 result 不重读的判据）。 */
const countRigReads = (rig, jobId) => {
  const realRead = rig.ctx.jobs.read;
  let count = 0;
  rig.ctx.jobs.read = async (jobId) => {
    if (jobId === jobId) count += 1;
    return realRead(jobId);
  };
  return { count: () => count, restore: () => { rig.ctx.jobs.read = realRead; } };
};

/** 关批后的等待领取：逐次点名直到无内容，返回全部交付条目。 */
const rrPick = async (rig, jobIds, rounds) => {
  const picked = [];
  for (let round = 0; round < rounds; round += 1) {
    const token = ledger.claimWait(rig.OWNER);
    const batch = ledger.collectBatch(rig.OWNER, { triggerJobIds: jobIds });
    picked.push(...batch.delivered);
    await ledger.releaseWait(token, rig.OWNER);
    if (batch.delivered.length === 0) break;
  }
  return picked;
};

/** 轮询到条件成立；超过上限毫秒抛错。 */
const untilTrue = async (predicate, limitMs = 3000) => {
  const deadline = Date.now() + limitMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('untilTrue: timed out');
    await sleep(10);
  }
};

/** 包装 undoClaim：在真实回滚返回之后取一次记账读数（回滚之后的即时状态）。 */
const captureAfterRollback = (owner) => {
  const realUndo = ledger.undoClaim;
  const readings = [];
  ledger.undoClaim = (...args) => {
    const out = realUndo.apply(ledger, args);
    readings.push(bookOf(owner));
    return out;
  };
  return { readings, restore: () => { ledger.undoClaim = realUndo; } };
};

hostTest('RR-R1 忙路径紧预算：裁剪交付的完成消息被拒后回滚退还字符与名额，同窗让位复查投出正文；关批后领取余量、各标记恰一次、宿主读取恰一次（修前红）', async () => {
  // RB-1 形态：预算 60、正文 66，主体忙、无活等待；结算走完成消息路径，首次 inject
  // 被拒。修前回滚后 remaining = 0、items = 1（spent 60、spentItems 1）——同窗的
  // 让位复查只能发一条延后说明、正文零交付。修后同窗投出截断 60 的正文、0 条
  // 说明；领取后关批、越过代边界，经等待载体领取余下 6 字符。
  const rig = sRig({ injectFailsAt: 1, budget: 60 });
  const reads = countRigReads(rig, 'job-rr1');
  const body = `H1${'h'.repeat(30)}M1${'m'.repeat(30)}T1`; // 66 字符
  await rig.readyJob('job-rr1', body);
  const entry = ledger.jobs.get('job-rr1');
  assert.equal(rig.calls.inject.length, 1, 'inject 恰尝试一次、被拒');
  assert.ok(entry.deliveredFact === null && entry.claimedBy === null, '回滚后事实为空、认领撤销');
  assert.equal(entry.buffer, body, '回滚后缓冲为原文');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 60, items: 0 },
    '回滚退还：代记账与批视图回到装配前');
  // 同窗让位复查。
  await rrReview(rig);
  assert.equal(rig.calls.inject.length, 2, '复查恰再投一条');
  const accepted = textOf(rig.calls.inject[1]);
  assert.ok(accepted.includes('H1') && accepted.includes('T1') && !RR_NOTE.test(accepted),
    '同窗投出的是正文，不是延后说明');
  assert.deepEqual(entry.deliveredFact, { via: 'message', partial: true }, '截断交付＝部分交付事实');
  assert.equal(entry.buffer.length, body.length - 60, '省略的 6 字符留在缓冲');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 60, spentItems: 1, remaining: 0, items: 1 },
    '已接受的装配照常计费');
  // 领取后关批、越过代边界：余量经等待载体交齐。
  rig.claimInbox();
  await rrStep(rig);
  const picked = await rrPick(rig, ['job-rr1'], 3);
  assert.deepEqual(picked.map((item) => item.chars), [body.length - 60], '余量一次交齐');
  const visible = [accepted, ...picked.map((item) => item.text)];
  for (const mark of ['H1', 'M1', 'T1']) {
    assert.equal(occurrences(visible, mark), 1, `${mark} 恰一次`);
  }
  assert.equal(reads.count(), 1, '宿主读取恰一次（领取余量不重读）');
});

hostTest('RR-R2 忙路径充裕预算：同一正文连续两次被拒，每次回滚都退还，第三次恰交付一次（修前红）', async () => {
  // RB-2 形态：修前每次失败占一个条目名额并扣一份字符（两次被拒后 spent 16、
  // spentItems 2），余量被零交付的尝试逐步吃掉。
  const rig = sRig({ budget: 4000 });
  const channel = refuseInject(rig, 2);
  await rig.readyJob('job-rr2', 'BODY_RR2'); // 第 1 次被拒
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 4000, items: 0 },
    '第 1 次被拒后记账恢复');
  await rrReview(rig); // 第 2 次被拒
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 4000, items: 0 },
    '第 2 次被拒后记账恢复');
  await rrReview(rig); // 第 3 次被接受
  await rrReview(rig); // 已交付：无内容
  assert.equal(rig.calls.inject.length, 3, '恰尝试三次，此后不再重投');
  const accepted = channel.accepted().map(textOf);
  assert.equal(accepted.length, 1, '接受恰一次');
  assert.equal(occurrences(accepted, 'BODY_RR2'), 1, '正文恰一次');
  const entry = ledger.jobs.get('job-rr2');
  assert.deepEqual(entry.deliveredFact, { via: 'message' }, '完全交付');
  assert.equal(entry.buffer, '', '缓冲清空');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 'BODY_RR2'.length, spentItems: 1, remaining: 3992, items: 1 },
    '只有已接受的装配计费');
});

hostTest('RR-R3 空闲合并被拒（紧预算）：整队回滚退还两条的字符与名额；下一次复查合并为一条、两正文恰一次、0 条说明（修前红）', async () => {
  // RB-3／RB-4 形态：主体空闲，整队合并成一条 followup 投递，被拒即整队回滚。修前
  // 回滚后 remaining = 0、items = 2，同窗复查只剩两条延后说明。
  const rig = sRig({ budget: 60, status: 'idle' });
  const channel = refuseFollowup(rig, 1);
  const hold = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rr3a', 'A3-'.repeat(10)); // 30 字符
  await rig.readyJob('job-rr3b', 'B3-'.repeat(10)); // 30 字符
  await ledger.releaseWait(hold, rig.OWNER); // 让位复查：合并 followup 被拒
  assert.equal(rig.calls.followup.length, 1, '合并 followup 恰尝试一次、被拒');
  for (const id of ['job-rr3a', 'job-rr3b']) {
    const entry = ledger.jobs.get(id);
    assert.ok(entry.deliveredFact === null && entry.claimedBy === null, `${id} 整队回滚`);
  }
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 60, items: 0 },
    '整队回滚退还两条的字符与名额');
  await rrReview(rig);
  assert.equal(channel.accepted().length, 1, '重试合并为一条 followup');
  const merged = textOf(channel.accepted()[0]);
  assert.ok(merged.includes('A3-') && merged.includes('B3-') && !RR_NOTE.test(merged), '两正文同在、无延后说明');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 60, spentItems: 2, remaining: 0, items: 2 }, '已接受的装配照常计费');
  for (const id of ['job-rr3a', 'job-rr3b']) {
    assert.deepEqual(ledger.jobs.get(id).deliveredFact, { via: 'message' }, `${id} 经合并消息交付`);
  }
  assert.equal(rig.calls.followup.length, 2, '此后不再重投');
});

hostTest('RR-R4 等待出口装配后抛错：回滚退还；出口收尾的让位复查经完成消息投出正文，点名续取交齐余量、不重读宿主（修前红）', async () => {
  // RB-5 形态：结算落在等待窗口内，等待出口装配截断条目后的下一次 entryFor 抛错
  // （接缝同 RC-G6-c）→ 出口 catch 按 lastCollected 回滚 → finally 的清理经
  // releaseWait 紧随一次让位复查。修前回滚不退还，复查开批时本代额度已被同一次
  // 装配占满（spent 600），正文只能延后。
  const rig = await buildRig('rr4', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const owner = rig.parent.id;
  let disarm = () => {};
  let reads = null;
  let capture = null;
  try {
    const handle = await rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 20, meta: { name: 'rr4', description: 'rr4' } }, rig.exec());
    reads = countHostReads(rig, handle.job_id);
    capture = captureAfterRollback(owner);
    let thrown = '';
    try {
      const pending = rig.waiter.execute(
        { wait_ms: 1000, targets: [{ kind: 'job', id: handle.job_id }] }, rig.exec());
      disarm = armAfterAssemblyFailure();
      rig.finisher(undefined, {
        proof: `RR4_HEAD${'h'.repeat(500)}RR4_MID${'m'.repeat(400)}RR4_TAIL`
      });
      await pending;
    } catch (error) {
      thrown = String(error?.message ?? error);
    }
    disarm();
    capture.restore();
    assert.ok(thrown.includes('rc-g6 after-assembly failure'), '出口异常原样上抛');
    assert.deepEqual(capture.readings, [{ spent: 0, spentItems: 0, remaining: 600, items: 0 }],
      '回滚退还：视图回到装配前的全额');
    // 出口收尾的让位复查：同窗经完成消息投出截断正文（首尾），恰一次。
    assert.equal(rig.injections.length, 1, '完成消息恰投出一条');
    const notice = messageText(rig.injections[0]);
    assert.ok(notice.includes('RR4_HEAD') && notice.includes('RR4_TAIL') && !notice.includes('RR4_MID'),
      '完成消息携带截断正文的首尾、不含省略中段');
    const entry = ledger.jobs.get(handle.job_id);
    assert.deepEqual(entry.deliveredFact, { via: 'message', partial: true }, '完成消息＝部分交付');
    const remainder = entry.buffer;
    assert.ok(remainder.includes('RR4_MID'), '省略中段留在缓冲');
    // 出口收尾：复查之后关批（视图置空），已接受的装配留在代记账里。
    assert.deepEqual(bookOf(owner), { spent: 600, spentItems: 1, remaining: null, items: null },
      '已接受的装配照常计费');
    // 领取后越过代边界：点名续取交齐余量，不重读宿主。
    rig.ctx.emit('agent/inbox/claimed',
      { agent: { id: owner }, message: { id: rig.injections[0].id }, turn: 1 });
    await preStepOf(rig);
    const byHandle = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: handle.job_id }] }, rig.exec());
    assert.equal(byHandle.output, remainder, '续取只交省略中段（与缓冲逐字相同）');
    assert.equal(reads.count(), 1, '宿主读取恰一次（等待窗口内的那一次）');
    // 回滚退还凭据（batch／charged／refunded）只在账本内流转，不进结构化输出。
    const serialized = JSON.stringify(byHandle);
    assert.ok(serialized.length > 0, '返回值可序列化（前置）');
    assert.equal(/"(?:batch|charged|refunded)"/.test(serialized), false, '等待返回不携带凭据字段');
    const carried = [notice, byHandle.output];
    assert.equal(occurrences(carried, 'RR4_HEAD'), 1, '首段恰一次');
    assert.equal(occurrences(carried, 'RR4_MID'), 1, '中段恰一次');
    assert.equal(occurrences(carried, 'RR4_TAIL'), 1, '尾段恰一次');
  } finally {
    disarm();
    capture?.restore();
    reads?.restore();
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RR-R5 让位批次回滚（账本级）：回滚后视图回到全额；注销持有的另一等待时同窗复查投出 Y、W 正文与 Z 的说明各一条；关批后 Z 经等待载体恰一次（修前红）', async () => {
  // RB-9 形态：预算 100，Y 60、W 40 进批，Z 50 延后；让位出口的活等待注销后抛错
  // 回滚（持有的另一等待在场，此刻不复查、不关批）。修前回滚后 remaining = 0，
  // 同窗复查投出 3 条说明、0 条正文。
  const rig = sRig({ budget: 100 });
  const hold = ledger.claimWait(rig.OWNER);
  // 分配次序＝触发目标 → 就绪时刻 → 作业 id 字典序；就绪时刻同毫秒时按 id 排，
  // 作业名按分配序取 a／b／c，Y 先于 W 装配才是本例要的形态。
  await rig.readyJob('job-rr5a', 'Y5'.repeat(30)); // 60 字符
  await rig.readyJob('job-rr5b', 'W5'.repeat(20)); // 40 字符
  await rig.readyJob('job-rr5c', 'Z5'.repeat(25)); // 50 字符
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: null, items: null },
    '前置：持有的等待压住完成消息路径，尚未开批');
  const token = ledger.claimWait(rig.OWNER);
  const batch = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr5a', 'job-rr5b'] });
  assert.deepEqual(batch.delivered.map((item) => item.jobId), ['job-rr5a', 'job-rr5b']);
  assert.deepEqual(batch.deferred, ['job-rr5c'], 'Z 因额度不足延后');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 100, spentItems: 2, remaining: 0, items: 2 }, '装配计费');
  await ledger.releaseWait(token, rig.OWNER); // 让位出口的活等待注销：持有的等待仍在，不复查
  ledger.closeBatchIfIdle(rig.OWNER); // 持有的等待在场：不关批
  ledger.undoClaim(rig.OWNER, batch.delivered); // 让位出口抛错的回滚
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 100, items: 0 }, '回滚退还');
  for (const id of ['job-rr5a', 'job-rr5b']) {
    const entry = ledger.jobs.get(id);
    assert.ok(entry.deliveredFact === null && entry.claimedBy === null && entry.buffer !== '',
      `${id} 事实为空、缓冲为原文`);
  }
  assert.equal(rig.calls.inject.length, 0, '尚无复查、无投递');
  await ledger.releaseWait(hold, rig.OWNER); // 注销持有的等待 → 让位终局复查
  const accepted = rig.calls.inject.map(textOf);
  assert.equal(accepted.length, 3, '同窗投出三条');
  assert.ok(accepted[0].includes('Y5') && !RR_NOTE.test(accepted[0]), 'Y 正文');
  assert.ok(accepted[1].includes('W5') && !RR_NOTE.test(accepted[1]), 'W 正文');
  assert.ok(!accepted[2].includes('Z5') && RR_NOTE.test(accepted[2]), 'Z 的延后说明（正文未投）');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 100, spentItems: 2, remaining: 0, items: 2 },
    'Y 与 W 照常计费，说明型 send 不计');
  // 领取已投消息后越过代边界：Z 的余量经等待载体交齐。
  rig.claimInbox();
  ledger.closeBatchIfIdle(rig.OWNER);
  await rrStep(rig);
  const picked = await rrPick(rig, ['job-rr5c'], 3);
  const visible = [...accepted, ...picked.map((item) => item.text)];
  assert.equal(occurrences(visible, 'Y5'), 30, 'Y 正文恰一次');
  assert.equal(occurrences(visible, 'W5'), 20, 'W 正文恰一次');
  assert.equal(occurrences(visible, 'Z5'), 25, 'Z 正文恰一次（经等待载体）');
});

/**
 * R6 共用：持有的等待下备好两条就绪条目，装入 releaseWait 包装后发起一次让出
 * （`startYield`＝让出调用的启动函数，此刻才发起——先发起会占装置的第 0 个 run）。
 * 返回两条的句柄、装配前缓冲与回滚后的读数。
 */
const rr6YieldRollback = async (rig, startYield) => {
  const owner = rig.parent.id;
  const hold = ledger.claimWait(owner);
  const proofs = ['RR6_A_PAYLOAD', 'RR6_B_PAYLOAD'];
  // 两个创建并发起跑、都先让出（让出出口都在结算之前，见不到就绪条目——先起的
  // 作业若已结算，后起的让出出口会把它结构化携带走，构造就不是本例的形态）。
  const handles = await Promise.all(proofs.map((proof, index) => rig.workflow.execute(
    { ...WF_ARGS, yield_ms: 20, meta: { name: `rr6-${String(index)}`, description: `rr6 ${String(index)}` } },
    rig.exec())));
  proofs.forEach((proof, index) => rig.finisher(index, { proof }));
  // 等两次结算读入账本（持有的等待压住完成消息路径）。
  const ready = () => handles.every((handle) => {
    const entry = ledger.jobs.get(handle.job_id);
    return entry !== undefined && entry.terminal !== null && entry.buffer !== '';
  });
  for (let tick = 0; tick < 300 && !ready(); tick += 1) await sleep(10);
  assert.ok(ready(), `两条就绪读入账本：${JSON.stringify(handles.map((handle) => {
    const entry = ledger.jobs.get(handle.job_id);
    const row = rig.ctx.jobs.list(owner).find((candidate) => candidate.id === handle.job_id);
    return {
      id: handle.job_id,
      registry: row?.status ?? null,
      terminal: entry?.terminal ?? null,
      buffer: entry?.buffer?.length ?? null,
      readFailed: entry?.readFailed ?? null,
      fact: entry?.deliveredFact ?? null
    };
  }))}`);
  const originals = handles.map((handle) => ledger.jobs.get(handle.job_id).buffer);
  const originalReleaseWait = ledger.releaseWait;
  let armed = false;
  ledger.releaseWait = async (...args) => {
    await originalReleaseWait.apply(ledger, args);
    if (armed) {
      armed = false;
      throw new Error('rr6 releaseWait refused');
    }
  };
  const capture = captureAfterRollback(owner);
  try {
    armed = true;
    let thrown = '';
    try {
      await startYield();
    } catch (error) {
      thrown = String(error?.message ?? error);
    }
    assert.equal(thrown, 'rr6 releaseWait refused', '调用以包装错误拒绝');
  } finally {
    ledger.releaseWait = originalReleaseWait;
    capture.restore();
  }
  assert.deepEqual(capture.readings, [{ spent: 0, spentItems: 0, remaining: 600, items: 0 }],
    '回滚退还：视图回到全额');
  handles.forEach((handle, at) => {
    const entry = ledger.jobs.get(handle.job_id);
    assert.ok(entry.deliveredFact === null && entry.claimedBy === null,
      `${entry.jobId} 回滚后事实为空、认领撤销`);
    assert.equal(entry.buffer, originals[at], `${entry.jobId} 缓冲为原文`);
  });
  assert.equal(rig.injections.length, 0, '尚无复查、无投递');
  assert.equal(ledger.subjects.get(owner).inFlightCreations.size, 0, '让出调用的创建认领已注销');
  return { handles, hold, originals };
};

/** R6 共用：注销持有的等待 → 让位终局复查经完成消息投出两条正文各恰一次、0 条说明。 */
const rr6Review = async (rig, rollback) => {
  const owner = rig.parent.id;
  await ledger.releaseWait(rollback.hold, owner);
  assert.equal(rig.injections.length, 2, '两条正文各投出一次');
  const texts = rig.injections.map(messageText);
  assert.ok(texts[0].includes('RR6_A_PAYLOAD') && !texts[0].includes('RR6_B_PAYLOAD')
    && texts[1].includes('RR6_B_PAYLOAD') && !texts[1].includes('RR6_A_PAYLOAD'), '两条正文各归其位');
  assert.ok(!texts.some((text) => RR_NOTE.test(text)), '0 条说明');
  const charged = rollback.originals.reduce((sum, text) => sum + text.length, 0);
  assert.deepEqual(bookOf(owner), { spent: charged, spentItems: 2, remaining: 600 - charged, items: 2 },
    '只有已接受的装配计费');
  rollback.handles.forEach((handle) => {
    const entry = ledger.jobs.get(handle.job_id);
    assert.deepEqual(entry.deliveredFact, { via: 'message' }, `${entry.jobId} 经完成消息交付`);
    assert.equal(entry.buffer, '', `${entry.jobId} 缓冲清空`);
  });
};

hostTest('RR-R6a 让出批次回滚（async_workflow 真实工具）：releaseWait 抛错后回滚退还，同窗复查投出两条正文各恰一次（修前红）', async () => {
  // 预算 600（装置选项；两条默认结局形态的正文合计约 56 字符）。RC-G6-5 走到过
  // 这段回滚但不断言记账；本线此前没有让出批次回滚的用例。
  const rig = await buildRig('rr6a', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  try {
    const rollback = await rr6YieldRollback(rig, () => rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 20, meta: { name: 'rr6-yield', description: 'rr6 yield' } }, rig.exec()));
    await rr6Review(rig, rollback);
  } finally {
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RR-R6b 让出批次回滚（async_run 真实工具）：releaseWait 抛错后回滚退还，同窗复查投出两条正文各恰一次（修前红）', async () => {
  // 命令是 150 ms 后退出的真实 node 进程（T7 的形态），20 ms 首次预算内不结算 → 让出。
  const rig = await buildRig('rr6b', [], { maxResultChars: 600, runTool: true });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  try {
    rig.setScript('setTimeout(function(){process.exit(0)},150)');
    const rollback = await rr6YieldRollback(rig, () => rig.runTool.execute(
      { command: 'node rr6b', description: 'rr6b exits after 150ms', yield_ms: 20 }, rig.exec()));
    await rr6Review(rig, rollback);
    // 让后台命令自行退出（不等保活链；dispose 之前的清理）。
    const running = rig.ctx.jobs.list(rig.parent.id).filter((row) => row.status === 'running');
    await untilTrue(() => running.every((row) => rig.ctx.jobs.list(rig.parent.id)
      .find((candidate) => candidate.id === row.id)?.status !== 'running'));
  } finally {
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RR-R7 同代内关批后的迟到凭据不退：spent 与旧视图都不变，新批按 full − spent 派生（对照）', async () => {
  // 真实路径上回滚总在失败的同一次调用内同步发生、早于收尾关批，这里直驱构造迟到
  // 形态：装配 → 注销等待 → 关批（视图置空）→ 再对同一份凭据 undoClaim。关批后的
  // 视图从 spent 派生，迟到退还会凭空放宽。
  const rig = sRig({ budget: 100 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rr7y', 'Y7-'.repeat(20)); // 60 字符
  const batch = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr7y'] });
  const stale = ledger.subjects.get(rig.OWNER).batch;
  assert.deepEqual(bookOf(rig.OWNER), { spent: 60, spentItems: 1, remaining: 40, items: 1 }, '前置：等待载体装配计费');
  await ledger.releaseWait(token, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  ledger.undoClaim(rig.OWNER, batch.delivered);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 60, spentItems: 1, remaining: null, items: null },
    '迟到凭据不退：spent 保持、无开放批');
  assert.deepEqual({ remaining: stale.remaining, items: stale.items }, { remaining: 40, items: 1 },
    '凭据不改写旧批视图');
  // 迟到回滚按既有语义仍会恢复该条目的可投状态（正文重现）；本例只断言记账不退。
  // 新批从 spent 派生：只剩 full − 60 = 40，重现的 Y 被裁剪。
  const token2 = ledger.claimWait(rig.OWNER);
  const again = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr7y'] });
  assert.ok(ledger.subjects.get(rig.OWNER).batch !== stale, '新批是新视图');
  assert.deepEqual({ chars: again.delivered[0].chars, truncated: again.delivered[0].truncated },
    { chars: 40, truncated: true }, '新批只剩 full − spent = 40：Y 被裁剪');
  await ledger.releaseWait(token2, rig.OWNER);
});

hostTest('RR-R8 同一份凭据连续两次回滚只退一次（修前红）', async () => {
  const rig = sRig({ budget: 100 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rr8a', 'A8-'.repeat(10)); // 30 字符
  await rig.readyJob('job-rr8b', 'B8-'.repeat(10)); // 30 字符
  const batch = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr8a', 'job-rr8b'] });
  assert.deepEqual(batch.delivered.map((item) => item.jobId), ['job-rr8a', 'job-rr8b']);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 60, spentItems: 2, remaining: 40, items: 2 }, '前置：两条装配计费');
  ledger.undoClaim(rig.OWNER, [batch.delivered[0]]);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 30, spentItems: 1, remaining: 70, items: 1 }, '第一次回滚退还 A');
  ledger.undoClaim(rig.OWNER, [batch.delivered[0]]);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 30, spentItems: 1, remaining: 70, items: 1 }, '同一份凭据再回滚：不再退还');
  ledger.undoClaim(rig.OWNER, batch.delivered);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 100, items: 0 }, '整份凭据回滚：B 退还、A 不重复');
  await ledger.releaseWait(token, rig.OWNER);
});

hostTest('RR-R9 恢复切片被拒：退还切片字符与条目名额，游标回退，recoveryAssembled 保持；关批后下一批重装全文（修前红）', async () => {
  // 恢复条目的退还在恢复流身份校验之前执行，依赖两个前提：recoveryAssembled 不随
  // 回滚复位（被拒的恢复条目留到下一批再装）；同一批视图至多装配一个恢复条目。
  const rig = sRig({ budget: 100 });
  const first = ledger.claimWait(rig.OWNER);
  const text = 'R9-'.repeat(25); // 75 字符：整段交付，登记恢复份额
  await rig.readyJob('job-rr9', text);
  const paid = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr9'] });
  assert.equal(paid.delivered[0].chars, text.length, '前置：整段交付');
  await ledger.releaseWait(first, rig.OWNER);
  await rrStep(rig);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: null, items: null },
    '前置：越过代边界，等待返回不入尾部');
  assert.equal(ledger.stageRecovery('job-rr9', rig.OWNER)?.tier, 1, '点名挂起恢复请求');
  const batch = ledger.collectBatch(rig.OWNER, { consumeRecovery: true, lang: 'en' });
  const slice = batch.delivered.find((item) => item.recovery === true);
  assert.ok(slice !== undefined && slice.chars === text.length, '前置：恢复切片装配');
  assert.deepEqual(bookOf(rig.OWNER), { spent: text.length, spentItems: 1, remaining: 100 - text.length, items: 1 },
    '切片计费与名额');
  ledger.undoClaim(rig.OWNER, batch.delivered);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 100, items: 0 },
    '回滚退还切片字符与名额');
  assert.equal(ledger.subjects.get(rig.OWNER).batch.recoveryAssembled, true, 'recoveryAssembled 不随回滚复位');
  assert.equal(ledger.subjects.get(rig.OWNER).recoveryStreams.get('job-rr9').offset, 0, '游标回退到装配前');
  // 同批不再装恢复条目；关批后下一批自流起点重装。
  ledger.stageRecovery('job-rr9', rig.OWNER);
  const sameBatch = ledger.collectBatch(rig.OWNER, { consumeRecovery: true, lang: 'en' });
  assert.ok(sameBatch.delivered.every((item) => item.recovery !== true)
    && sameBatch.deferred.includes('job-rr9'), '同批不再装恢复条目');
  ledger.closeBatchIfIdle(rig.OWNER);
  ledger.stageRecovery('job-rr9', rig.OWNER);
  const next = ledger.collectBatch(rig.OWNER, { consumeRecovery: true, lang: 'en' });
  assert.equal(next.delivered.find((item) => item.recovery === true)?.text, text,
    '下一批重装全文');
});

hostTest('RR-R10a 读取失败注记经完成消息被拒：名额恢复（注记零字符）、占位复位；复查重投注记恰一次（修前红）', async () => {
  const rig = sRig({ budget: 4000 });
  const realRead = rig.ctx.jobs.read;
  let failures = 1;
  rig.ctx.jobs.read = async (jobId) => {
    if (jobId === 'job-rr10a' && failures > 0) {
      failures -= 1;
      throw new Error('read failed');
    }
    return realRead(jobId);
  };
  rig.reads.set('job-rr10a', { chunks: [{ channel: 'stdout', text: 'BODY_RR10A' }] });
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rr10a', rig.OWNER);
  const channel = refuseInject(rig, 1);
  await ledger.readSettled('job-rr10a'); // 读取失败 → 注记经完成消息投递 → 被拒
  const entry = ledger.jobs.get('job-rr10a');
  assert.equal(entry.readFailed, true, '前置：读取失败');
  assert.equal(channel.accepted().length, 0, '注记恰尝试一次、被拒');
  assert.equal(entry.readFailedNoted, false, '占位复位');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 4000, items: 0 },
    '回滚退还条目名额（注记零字符）');
  await rrReview(rig);
  assert.equal(channel.accepted().length, 1, '复查重投注记恰接受一次');
  assert.equal(entry.readFailedNoted, true, '占位已置');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 1, remaining: 4000, items: 1 },
    '已接受的注记占一个名额');
  await rrReview(rig);
  assert.equal(channel.accepted().length, 1, '占位已置：不再重投');
});

hostTest('RR-R10b 读取失败注记经等待批次装配后出口回滚：名额恢复、占位复位；出口收尾的复查重投注记恰一次（修前红）', async () => {
  const rig = sRig({ budget: 4000 });
  const token = ledger.claimWait(rig.OWNER);
  const realRead = rig.ctx.jobs.read;
  let failures = 1;
  rig.ctx.jobs.read = async (jobId) => {
    if (jobId === 'job-rr10b' && failures > 0) {
      failures -= 1;
      throw new Error('read failed');
    }
    return realRead(jobId);
  };
  rig.reads.set('job-rr10b', { chunks: [{ channel: 'stdout', text: 'BODY_RR10B' }] });
  ledger.noteJobStarted(rig.ctx, rig.config, 'job-rr10b', rig.OWNER);
  await ledger.readSettled('job-rr10b');
  const entry = ledger.jobs.get('job-rr10b');
  assert.equal(entry.readFailed, true, '前置：读取失败（活等待在场，注记尚未投出）');
  const batch = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr10b'] });
  assert.equal(batch.delivered.length, 1);
  assert.equal(batch.delivered[0].readFailed, true, '前置：注记进批');
  assert.equal(entry.readFailedNoted, true);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 1, remaining: 4000, items: 1 }, '注记占一个名额');
  ledger.undoClaim(rig.OWNER, batch.delivered);
  assert.equal(entry.readFailedNoted, false, '占位复位');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 4000, items: 0 }, '回滚退还名额');
  await ledger.releaseWait(token, rig.OWNER); // 出口收尾的让位复查
  assert.equal(rig.calls.inject.length, 1, '注记经完成消息重投恰一次');
  assert.equal(entry.readFailedNoted, true);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 1, remaining: 4000, items: 1 },
    '已接受的注记占一个名额');
});

hostTest('RR-R12 代边界后的迟到凭据不退：新代的 spent／spentItems 保持重置值，旧视图不被改写，新批按 full − 尾部派生（对照）', async () => {
  // 直驱构造：装配 → 注销等待 → 步边界 → 再对同一份凭据 undoClaim。尾部留一条
  // 已注入未领取的完成消息，新代的 spent 非零——迟到退还会把它压低。
  const rig = sRig({ budget: 100 });
  await rig.readyJob('job-rr12x', 'X2-'.repeat(3)); // 9 字符：经完成消息投出、尚未领取
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rr12y', 'Y2-'.repeat(20)); // 60 字符
  const batch = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr12y'] });
  const stale = ledger.subjects.get(rig.OWNER).batch;
  await ledger.releaseWait(token, rig.OWNER);
  await rrStep(rig);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 9, spentItems: 1, remaining: null, items: null },
    '前置：代边界把 spent／spentItems 重置为未领取尾部');
  ledger.undoClaim(rig.OWNER, batch.delivered);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 9, spentItems: 1, remaining: null, items: null },
    '迟到凭据不退：新代记账不变');
  // 开批时视图从代记账派生：起点 full − 9 = 91、条目 1；装入 Y 后剩 31、条目 2。
  assert.deepEqual({ remaining: stale.remaining, items: stale.items }, { remaining: 31, items: 2 },
    '凭据不改写旧批视图');
  // 迟到回滚按既有语义仍会恢复该条目的可投状态（正文重现）；本例只断言记账不退。
  // 新批从新代派生：full − 尾部 9 = 91，重现的 Y 整段装入后剩 31。
  const token2 = ledger.claimWait(rig.OWNER);
  const again = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr12y'] });
  assert.ok(ledger.subjects.get(rig.OWNER).batch !== stale, '新批是新视图');
  assert.deepEqual({ chars: again.delivered[0].chars, truncated: again.delivered[0].truncated },
    { chars: 60, truncated: false }, '新批按 full − 尾部 = 91 开额：Y 整段重装');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 69, spentItems: 2, remaining: 31, items: 2 }, '装入后剩 31、条目 2');
  await ledger.releaseWait(token2, rig.OWNER);
});

hostTest('RR-R13 空闲合并被拒的整队回滚退还本代额度：同窗（不越过代边界）复查的合并消息恰一条，省略中段整段交付（修前红）', async () => {
  // RC-G5 的同窗一腿：整队回滚后先关批（视图置空，下一视图从 spent 派生）再复查，
  // 不发 pre-step。修后回滚把省略中段与 S 的计费退回，spent 为 0；修前 spent 虚高，
  // 新视图被压到不足一段省略中段。
  const rig = await buildRig('rr13', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  const owner = rig.parent.id;
  const warnings = [];
  const originalWarn = console.warn;
  const originalFollowup = rig.parent.followup;
  try {
    const a = await directPayInFirstWait(rig, 'rr13-a', RC_G6_PROOF);
    const middle = a.entry.buffer;
    const jobS = readyLedgerJob(rig, 's13', 'S_RR13');
    const entryS = ledger.jobs.get(jobS);
    await preStepOf(rig);
    rig.parent.status = 'idle';
    rig.parent.followup = () => { throw new Error('rr13 followup refused'); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    await ledger.releaseWait(ledger.claimWait(owner), owner);
    console.warn = originalWarn;
    assert.equal(rig.followups.length, 0, '合并 followup 被拒');
    assert.ok(a.entry.claimedBy === null && entryS.claimedBy === null, '整队回滚');
    const subject = ledger.subjects.get(owner);
    assert.deepEqual({ spent: subject.generation.spent, spentItems: subject.generation.spentItems },
      { spent: 0, spentItems: 0 }, '整队回滚退还省略中段与 S 的计费与名额');
    // 同窗复查：关批后新视图从 spent 派生。
    rig.parent.followup = originalFollowup;
    ledger.closeBatchIfIdle(owner);
    await ledger.releaseWait(ledger.claimWait(owner), owner);
    assert.equal(rig.followups.length, 1, '合并 followup 恰一条');
    const text = messageText(rig.followups[0]);
    assert.ok(text.includes(jobS) && text.includes('S_RR13'), '合并消息含 S 正文');
    assert.ok(text.includes(middle), '省略中段整段在合并消息内（同窗额度未被占用）');
    assert.deepEqual(a.entry.deliveredFact, { via: 'message' }, '省略中段经完成消息整段交付');
    assert.equal(entryS.deliveredFact?.via, 'message', 'S 经完成消息交付');
    const carried = [a.direct.result, text];
    assert.equal(occurrences(carried, 'A_HEAD'), 1, 'A 首段恰一次（直付）');
    assert.equal(occurrences(carried, 'A_MID'), 1, 'A 中段恰一次（合并消息）');
    assert.equal(occurrences(carried, 'A_TAIL'), 1, 'A 尾段恰一次（直付）');
    assert.equal(occurrences(carried, 'S_RR13'), 1, 'S 正文恰一次');
  } finally {
    console.warn = originalWarn;
    rig.parent.followup = originalFollowup;
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RR-R14 忙路径部分回滚只退失败项：已接受的 A 照常计费，回滚后 spent = A、spentItems = 1；下一次复查只补投 B（修前红）', async () => {
  const rig = sRig({ injectFailsAt: 2, budget: 100 });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rr14a', 'A'.repeat(30));
  await rig.readyJob('job-rr14b', 'B'.repeat(40));
  await ledger.releaseWait(token, rig.OWNER); // 复查：忙路径逐条 inject，第 2 条被拒
  assert.equal(rig.calls.inject.length, 2, 'inject 恰尝试两次');
  const a = ledger.jobs.get('job-rr14a');
  const b = ledger.jobs.get('job-rr14b');
  assert.deepEqual(a.deliveredFact, { via: 'message' }, 'A 已被接受：交付事实保持');
  assert.ok(b.deliveredFact === null && b.claimedBy === null && b.buffer === 'B'.repeat(40), 'B 回滚');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 30, spentItems: 1, remaining: 70, items: 1 },
    '只退被拒的 B');
  await rrReview(rig);
  assert.equal(rig.calls.inject.length, 3, '下一次复查只补投 B');
  const texts = rig.calls.inject.map(textOf);
  assert.ok(texts[0].includes('AAAA') && !texts[0].includes('BBBB'), '第 1 条＝A');
  assert.ok(texts[2].includes('BBBB') && !texts[2].includes('AAAA'), '第 3 条＝B（A 不再出现）');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 70, spentItems: 2, remaining: 30, items: 2 }, '两条照常计费');
  await rrReview(rig);
  assert.equal(rig.calls.inject.length, 3, '此后不再重投');
});

hostTest('RR-R15a 回显份额随正文一并退还：等待载体与完成消息载体两次被拒后计费都回到装配前，重投时原文重附（修前红）', async () => {
  const rig = sRig({ budget: 200, fullCommandEcho: true });
  const token = ledger.claimWait(rig.OWNER);
  await rig.readyJob('job-rr15a', 'BODY_RR15A', undefined, undefined,
    { echoText: 'ECHO_RR15A', echoKind: 'command' });
  const entry = ledger.jobs.get('job-rr15a');
  const body = 'BODY_RR15A';
  const echo = 'ECHO_RR15A';
  const charged = body.length + echo.length;
  const batch = ledger.collectBatch(rig.OWNER, { triggerJobIds: ['job-rr15a'] });
  assert.deepEqual({ chars: batch.delivered[0].chars, echoChars: batch.delivered[0].echoChars },
    { chars: body.length, echoChars: echo.length }, '前置：正文份额与回显份额各扣一份');
  assert.deepEqual(bookOf(rig.OWNER), { spent: charged, spentItems: 1, remaining: 200 - charged, items: 1 },
    '装配计费');
  ledger.undoClaim(rig.OWNER, batch.delivered);
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 200, items: 0 },
    '等待载体回滚：正文份额与回显份额一并退还');
  assert.equal(entry.echoAttached, false, '回显一次性状态已清');
  const channel = refuseInject(rig, 1);
  await ledger.releaseWait(token, rig.OWNER); // 出口收尾的让位复查：完成消息被拒
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 200, items: 0 },
    '完成消息载体回滚：凭据同样带两份份额');
  assert.equal(entry.echoAttached, false);
  await rrReview(rig);
  assert.equal(channel.accepted().length, 1, '重投恰接受一次');
  assert.ok(textOf(channel.accepted()[0]).includes('BODY_RR15A')
    && textOf(channel.accepted()[0]).includes('ECHO_RR15A'), '重投时原文重附');
  assert.deepEqual(bookOf(rig.OWNER), { spent: charged, spentItems: 1, remaining: 200 - charged, items: 1 },
    '已接受的装配照常计费');
});

hostTest('RR-R15b 空正文条目的回显份额退还：完成消息被拒后计费与名额回到装配前，重投时原文重附（修前红）', async () => {
  const rig = sRig({ budget: 200, fullCommandEcho: true });
  const channel = refuseInject(rig, 1);
  await rig.readyJob('job-rr15b', '', undefined, undefined,
    { echoText: 'ECHO_RR15B', echoKind: 'command' });
  const entry = ledger.jobs.get('job-rr15b');
  assert.equal(channel.accepted().length, 0, '空正文条目的完成消息恰尝试一次、被拒');
  assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 200, items: 0 },
    '回滚退还回显份额与名额');
  assert.equal(entry.echoAttached, false, '回显一次性状态已清');
  await rrReview(rig);
  assert.equal(channel.accepted().length, 1, '重投恰接受一次');
  assert.ok(textOf(channel.accepted()[0]).includes('ECHO_RR15B'), '重投时原文重附');
  assert.deepEqual(bookOf(rig.OWNER),
    { spent: 'ECHO_RR15B'.length, spentItems: 1, remaining: 200 - 'ECHO_RR15B'.length, items: 1 },
    '已接受的装配只计回显份额');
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
    // 份额 2：续段装配（缓冲的中段）——续段领取发生在下一次模型输入（装置内
    // 手工重置代，等价 agent/pre-step 到达）；旧守卫下 returned 份额阻止新登记
    //（份额 2 永久丢失＝修前红）；份额模型下两份并存。
    subjectOf().generation.spent = 0;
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
      subjectOf().generation.spent = 0; // §2.6 输入代记账：逐批领取＝逐次模型输入——装置内手工重置代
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
    // §2.6 输入代记账：下一批恢复＝下一回合领取——装置内手工重置代（同代合计由 RC-GEN 专证）。
    subject.generation.spent = 0;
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
    // §2.6 输入代记账：续取点名是下一回合——装置内关批＋手工重置代（同代合计由 RC-GEN 专证）。
    subject.batch = null;
    subject.generation.spent = 0;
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
    // §2.6 输入代记账：恢复点名是首装后的下一回合——装置内手工重置代（跨回合
    // 领取的自然模型流形态；同回合串行合计约束由 RC-GEN 专证）。
    subject.generation.spent = 0;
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
      if (more) {
        subject.batch = null; // 关批后下一批自游标续
        subject.generation.spent = 0; // 下一次点名＝下一次模型输入（装置内手工重置代）
      }
    }
    assert.equal(served, 900, '三批合计＝份额全文（区间无重叠、无跳空）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-Q：推进的确认与回退——中止信号回退游标并重发同区间；未中止对照份额清除＋确认转第 2 档', async () => {
  // §2.6「推进的确认与回退」：恢复切片的推进记录带本次恢复调用的取消信号，回合
  // 收尾复检——中止者回退（游标回到装配前、份额保留，重取区间按可能重复标记交
  // 回）；未中止者定案（份额服务到末尾即清除、作业确认标记置位，后续点名按
  // 第 2 档只交状态）。确认/回退判据挂在行监听（attachClaimedListener）。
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
    subjectA.generation.spent = 0; // 重发领取＝下一次模型输入（装置内手工重置代）
    assert.equal(ledger.stageRecovery('rc-q-job-a', ownerA)?.tier, 1, '回退后份额仍可恢复');
    const resend = ledger.collectBatch(ownerA, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(resend !== undefined && resend.text === 'q'.repeat(200), '重发同一区间全文');
    assert.ok(resend.recoveryHead.includes(t('en', 'delivery.recoveryPosition', {
      index: 1, from: 1, to: 200, state: t('en', 'delivery.recoveryDone')
    })), '位置行区间与上批相同（可能重复由标记行表达）');
    assert.ok(resend.recoveryHead.includes(t('en', 'delivery.recoveryMarker', { jobId: 'rc-q-job-a' })),
      '重发携带可能重复标记行');

    // 对照分支：信号未中止 → 回合收尾定案：份额清除＋确认，再次点名第 2 档。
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
    assert.equal(subjectB.recoveries.get('rc-q-job-b'), undefined,
      '未中止推进定案：份额清除（服务到末尾）');
    assert.notEqual(ledger.jobs.get('rc-q-job-b').confirmedAt, null, '作业确认标记置位');
    assert.deepEqual(ledger.stageRecovery('rc-q-job-b', ownerB), { tier: 2 },
      '再次点名按第 2 档交回（不重发正文）');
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
      // 逐次增量＝逐次模型输入（§2.6 输入代记账——装置内手工重置代，等价
      // agent/pre-step 到达；emit turn-stopping 只承担上方的中止复检退回）。
      ledger.subjects.get(owner).generation.spent = 0;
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

hostTest('RC-S：流取尽待定案——同回合再次点名返回 drained 形态不挂起；收尾定案清除份额并置确认', async () => {
  // §2.6 恢复出口「流已取尽、待回合收尾定案」：份额被切片服务到末尾而推进尚未
  // 定案时，同回合的重复恢复请求不装配正文、不挂起（{tier:1,drained:true}）；
  // 回合收尾（推进信号未中止）把份额定案清除并置作业确认标记——经恢复载体完成
  // 交付。首装信号在此前中止，使份额不走等待载体的确认清除、专测推进定案路径。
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
    firstCarrier.aborted = true; // 首装份额落退回窗口：收尾不走确认清除，走推进定案
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    assert.equal(subject.recoveries.get('rc-s-job'), undefined,
      '推进定案：份额清除（经恢复载体完成交付）');
    assert.notEqual(ledger.jobs.get('rc-s-job').confirmedAt, null, '作业确认标记置位');
    assert.deepEqual(ledger.stageRecovery('rc-s-job', owner), { tier: 2 }, '后续点名按第 2 档');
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
      // §2.6 输入代记账：下一作业首装＝下一回合——装置内手工重置代（同代合计由
      // RC-GEN 专证；spentItems 一并清零——条目配额随代复位，WAIT-ITEMS-01）。
      ledger.subjects.get(owner).generation.spent = 0;
      ledger.subjects.get(owner).generation.spentItems = 0;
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
      // §2.6 输入代记账：逐次增量＝逐次模型输入——装置内手工重置代（spentItems
      // 一并清零，否则第 11 份因条目配额占用而缺席、逐出断言失真）。
      ledger.subjects.get(owner3).generation.spent = 0;
      ledger.subjects.get(owner3).generation.spentItems = 0;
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

// ── RC-V～RC-Z（SOL-RC-01／SOL-RC-02：稳定份额身份、清空出口的流校正、
// 部分确认档）──────────────────────────────────────────────────────────────

hostTest('RC-V：稳定份额身份——份额清空（确认）后序号不复位、流记录同步清理，新份额自位置 0 完整服务（修前红）', async () => {
  // 份额身份与恢复流的不变量：同一主体×作业的份额序号按单调计数终身递增
  //（确认／到期／逐出清空在册份额都不复位）；在册份额清空的出口同步清流
  // 记录。可观察后果：份额清空后再登记的新份额，恢复流从新份额位置 0 起
  // 完整服务——序号复用会让滞留游标按「游标之前＝已服务」把新输出的前部
  // 跳过（首段部分恢复并确认后，后续增量重发只剩尾部片段仍称全部重发的
  // 形态）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-v-owner-${rcSuffix()}`;
    const carrier = { aborted: false };
    const entry = seedTerminalJob(
      ctx, owner, 'rc-v-job', { maxResultChars: 400, agentLang: 'en' }, 'v'.repeat(200)
    );
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', carrierSignal: carrier });
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    // ① 首段部分恢复：份额 1 服务 60/200，游标推进到 {份额 1, 偏移 60}。
    assert.equal(ledger.stageRecovery('rc-v-job', owner)?.tier, 1, '前置：第 1 档可恢复');
    subject.batch = { remaining: 60, items: 0, recoveryAssembled: false, echoOn: false };
    const partial = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', carrierSignal: carrier })
      .delivered.find((one) => one.recovery === true);
    assert.ok(partial !== undefined && partial.chars === 60, '前置：恢复切片 60/200');
    const stream = subject.recoveryStreams.get('rc-v-job');
    assert.ok(stream !== undefined && stream.ord === 1 && stream.offset === 60,
      '前置：游标 {份额 1, 偏移 60}');
    subject.batch = null;
    // ② 回合收尾确认（信号未中止）：份额清空＋作业确认标记，流记录一并清。
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    assert.equal(subject.recoveries.get('rc-v-job'), undefined, '确认清份额');
    assert.notEqual(ledger.jobs.get('rc-v-job').confirmedAt ?? null, null, '作业确认标记置位');
    assert.equal(subject.recoveryStreams.get('rc-v-job'), undefined,
      '确认清空份额时同步清流记录（修前：游标 {份额 1, 偏移 60} 滞留＝红）');
    // ③ 新份额登记：序号自单调计数继续（2），不复位为 1。运行中增量装配
    // 形态（增量登记不置已交付事实——条目字段直接拨到该形态，同 RC-R）；
    // 新份额领取＝下一次模型输入（装置内手工重置代，spentItems 一并清零）。
    subject.generation.spent = 0;
    subject.generation.spentItems = 0;
    entry.terminal = null;
    entry.deliveredFact = null;
    entry.buffer = 'w'.repeat(200);
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    const portions = subject.recoveries.get('rc-v-job');
    assert.ok(portions !== undefined && portions.length === 1 && portions[0].ord === 2,
      '新份额序号继续单调（修前：份额清空后序号从 1 复用＝红）');
    assert.equal(subject.recoverySeqs.get('rc-v-job'), 2, '计数器在册（清空不复位）');
    subject.batch = null;
    // ④ 恢复流自新份额位置 0 完整服务：不按旧游标跳过前部。
    assert.equal(ledger.stageRecovery('rc-v-job', owner)?.tier, 1, '新份额第 1 档可恢复');
    const full = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' })
      .delivered.find((one) => one.recovery === true);
    assert.ok(full !== undefined && full.text === 'w'.repeat(200),
      '自位置 0 交齐新份额全文（修前：按滞留游标跳过前 60、只得尾段＝红）');
    assert.ok(full.recoveryHead.includes(t('en', 'delivery.recoveryPosition', {
      index: 2, from: 1, to: 200, state: t('en', 'delivery.recoveryDone')
    })), '位置行按新份额序号 2、区间 1–200 交齐');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-W：清空出口清流——到期清扫、条数逐出与推进定案清空在册份额时，恢复流记录一并移除（修前红）', async () => {
  // 在册份额清空的其余出口（期限惰性清扫／条数逐出／推进定案）同样同步清
  // 流记录：滞留游标指向已不存在的份额，序号单调后新份额必取更大序号、自
  // 位置 0 服务——旧位置不再有语义，滞留只会让「流取尽」误判与序号语义漂移。
  resetDeliveryLedger();
  const realClock = ledger.now;
  const rows = [];
  try {
    // ① 期限清扫清空：未服务完即到期 → 份额消失记丢失，流记录同步清；
    //    随后新份额序号继续（计数不复位）。
    const ownerA = `rc-w-a-${rcSuffix()}`;
    const rowA = new Context();
    rows.push(rowA);
    ledger.registerRow(rowA);
    seedTerminalJob(rowA, ownerA, 'rc-w-t', { maxResultChars: 400, agentLang: 'en' }, 'x'.repeat(200));
    ledger.collectBatch(ownerA, { consumeRecovery: true, lang: 'en' }); // 已交付事实＋份额 1
    const subjectA = ledger.subjects.get(ownerA);
    subjectA.batch = null;
    ledger.stageRecovery('rc-w-t', ownerA);
    subjectA.batch = { remaining: 60, items: 0, recoveryAssembled: false, echoOn: false };
    ledger.collectBatch(ownerA, { consumeRecovery: true, lang: 'en' }); // 游标 {1, 60}
    subjectA.batch = null;
    assert.ok(subjectA.recoveryStreams.get('rc-w-t') !== undefined, '前置：部分服务游标在册');
    let fake = ledger.now() + 31 * 60 * 1000;
    ledger.now = () => (fake += 31 * 60 * 1000);
    const tier3 = ledger.stageRecovery('rc-w-t', ownerA);
    ledger.now = realClock;
    assert.deepEqual(tier3,
      { tier: 3, terminal: { status: 'completed', exitCode: 0 }, spillPaths: [], lost: [1] },
      '到期清扫后按第 3 档如实说明缺失');
    assert.equal(subjectA.recoveries.get('rc-w-t'), undefined, '到期份额被清扫');
    assert.equal(subjectA.recoveryStreams.get('rc-w-t'), undefined,
      '到期清空份额时同步清流记录（修前：游标滞留＝红）');
    const entryA = ledger.jobs.get('rc-w-t');
    entryA.terminal = null;
    entryA.deliveredFact = null;
    entryA.buffer = 'y'.repeat(120);
    ledger.collectBatch(ownerA, { consumeRecovery: true, lang: 'en', includeRunning: true });
    assert.equal(subjectA.recoveries.get('rc-w-t')?.[0]?.ord, 2,
      '清扫清空后新份额序号继续（修前：复位 1＝红）');
    assert.equal(subjectA.recoverySeqs.get('rc-w-t'), 2, '计数不复位');

    // ② 条数逐出清空：他作业的登记把最旧份额逐出、该作业份额清空时流记录
    //    同步清（步进时钟覆盖全部登记，保证登记时刻可比；已服务完的份额被
    //    逐出不记丢失）。
    const ownerB = `rc-w-b-${rcSuffix()}`;
    const rowB = new Context();
    rows.push(rowB);
    ledger.registerRow(rowB);
    let tick = ledger.now();
    ledger.now = () => (tick += 1000);
    seedTerminalJob(rowB, ownerB, 'rc-w-e1', { maxResultChars: 400, agentLang: 'en' }, 'a'.repeat(100));
    ledger.collectBatch(ownerB, { consumeRecovery: true, lang: 'en' });
    const subjectB = ledger.subjects.get(ownerB);
    subjectB.batch = null;
    ledger.stageRecovery('rc-w-e1', ownerB);
    ledger.collectBatch(ownerB, { consumeRecovery: true, lang: 'en' }); // 服务完份额 1 → 游标 {1, 100}
    subjectB.batch = null;
    assert.ok(subjectB.recoveryStreams.get('rc-w-e1') !== undefined, '前置：e1 流游标在册');
    // §2.6 输入代记账：e2 的逐次增量装配＝后续回合——装置内手工重置代（首装与
    // 恢复装配已占 200，不重置则 e2 首次开批按 100−200 取 0、份额缺席；
    // spentItems 一并清零——条目配额随代复位，否则后段增量缺席、逐出断言失真）。
    subjectB.generation.spent = 0;
    subjectB.generation.spentItems = 0;
    ledger.noteJobStarted(rowB, { maxResultChars: 100, agentLang: 'en' }, 'rc-w-e2', ownerB);
    ledger.jobs.get('rc-w-e2').terminal = null;
    for (let i = 1; i <= 10; i += 1) {
      ledger.jobs.get('rc-w-e2').buffer = `p${i}-chunk`;
      ledger.collectBatch(ownerB, { consumeRecovery: true, lang: 'en', includeRunning: true });
      subjectB.batch = null; // 逐次关批（增量各自成份额，同 RC-U ③）
      subjectB.generation.spent = 0; // §2.6 输入代记账：逐次增量＝逐次模型输入——装置内手工重置代
      subjectB.generation.spentItems = 0;
    }
    ledger.now = realClock;
    assert.equal(subjectB.recoveries.get('rc-w-e1'), undefined, '第 11 份登记逐出最旧（e1 份额清空）');
    assert.equal(subjectB.recoveryStreams.get('rc-w-e1'), undefined,
      '逐出清空份额时同步清流记录（修前：游标滞留＝红）');
    assert.equal(subjectB.lostPortions.get('rc-w-e1'), undefined, '已服务完的份额被逐出不记丢失');
    assert.deepEqual(subjectB.recoveries.get('rc-w-e2')?.map((one) => one.ord),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'e2 十份增量份额并存（作业内计数各自发放）');

    // ③ 推进定案清空：恢复流服务到末尾、回合收尾定案清除份额并置确认——
    //    流记录随之移除（游标滞留在已定案份额上的形态）。
    const ownerC = `rc-w-c-${rcSuffix()}`;
    const rowC = new Context();
    rows.push(rowC);
    ledger.registerRow(rowC);
    ledger.attachClaimedListener(rowC);
    const firstCarrier = { aborted: false };
    seedTerminalJob(rowC, ownerC, 'rc-w-f', { maxResultChars: 400, agentLang: 'en' }, 'f'.repeat(150));
    ledger.collectBatch(ownerC, { consumeRecovery: true, lang: 'en', carrierSignal: firstCarrier });
    const subjectC = ledger.subjects.get(ownerC);
    subjectC.batch = null;
    ledger.stageRecovery('rc-w-f', ownerC);
    const steady = { aborted: false };
    ledger.collectBatch(ownerC, { consumeRecovery: true, lang: 'en', carrierSignal: steady });
    subjectC.batch = null;
    firstCarrier.aborted = true; // 首装份额落退回窗口：收尾不走确认清除、走推进定案
    rowC.emit('agent/turn-stopping', { agent: { id: ownerC } });
    assert.equal(subjectC.recoveries.get('rc-w-f'), undefined, '推进定案清除份额');
    assert.notEqual(ledger.jobs.get('rc-w-f').confirmedAt ?? null, null, '定案置作业确认标记');
    assert.equal(subjectC.recoveryStreams.get('rc-w-f'), undefined,
      '定案清空份额时同步清流记录（修前：游标滞留在已定案份额＝红）');
  } finally {
    ledger.now = realClock;
    for (const row of rows) {
      if (ledger.rows.has(row)) ledger.disposeRow(row);
    }
  }
});

hostTest('RC-X：部分确认档——作业级确认在场而丢失清单非空 → 第 3 档 partialConfirmed 逐条列 lost；丢失清单空才第 2 档（修前红）', async () => {
  // 份额聚合确认的档位口径：confirmedAt 只说明「此前已有份额送达」——其他
  // 份额到期或被逐出（丢失清单非空）时，后段确认不能掩盖前段不可用，按
  // 第 3 档如实说明缺失（partialConfirmed＝此前另有份额已确认送达），不伪
  // 称全部已交付（tier2 的「已交付」会误导放弃找回缺失段）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-x-owner-${rcSuffix()}`;
    seedTerminalJob(ctx, owner, 'rc-x-job', { maxResultChars: 400, agentLang: 'en' }, 'x'.repeat(50));
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }); // 已交付事实在册
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    subject.recoveries.delete('rc-x-job'); // 在册份额清空（确认清除的等价形态）
    ledger.jobs.get('rc-x-job').confirmedAt = ledger.now();
    subject.lostPortions.set('rc-x-job', [1, 3]);
    assert.deepEqual(ledger.stageRecovery('rc-x-job', owner), {
      tier: 3,
      terminal: { status: 'completed', exitCode: 0 },
      spillPaths: [],
      lost: [1, 3],
      partialConfirmed: true
    }, '确认在场＋丢失非空 → 第 3 档 partialConfirmed（修前：按第 2 档「已交付」返回＝红）');
    subject.lostPortions.delete('rc-x-job');
    assert.deepEqual(ledger.stageRecovery('rc-x-job', owner), { tier: 2 },
      '对照：丢失清单空 → 第 2 档（状态行＋已交付说明）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-Y：部分确认档渲染——入口终态分支与事实注记未准入分支按 recoveryPartialConfirmed 逐条列 lost（修前红）', async () => {
  // 渲染侧两处（lib/wait.js）：入口终态分支的事实注记（factBefore≠null）与
  // 事实注记未准入、说明单独成注的分支（factBefore=null＋领取组在场）都按
  // partialConfirmed 选 wait.recoveryPartialConfirmed 词典键并逐条列丢失
  // 序号——不按 tier2 的 alreadyDelivered 一笔带过。
  const rig = await buildRig('rc-y', []);
  try {
    const hold = ledger.claimWait(rig.parent.id); // 压住完成消息：job1 正文走等待载体
    const wf1 = await rig.workflow.execute(
      { ...WF_ARGS, meta: { ...WF_ARGS.meta, name: 'rc-y-wf1' } }, rig.exec());
    const wf2 = await rig.workflow.execute(
      { ...WF_ARGS, meta: { ...WF_ARGS.meta, name: 'rc-y-wf2' } }, rig.exec());
    rig.finisher(0);
    rig.finisher(1);
    await sleep(150);
    // ① 事实注记准入形态：job1 经等待载体交付（已交付事实在册）→ 确认标记
    //    ＋丢失清单 [1,3]、在册份额清位 → 点名按部分确认档说明。
    const job1 = wf1.job_id;
    const first = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: job1 }] }, rig.exec()
    );
    assert.ok((first.delivered ?? []).some((item) => item.job_id === job1),
      '前置：job1 正文经等待载体交付');
    const subject = ledger.subjects.get(rig.parent.id);
    const entry1 = ledger.jobs.get(job1);
    assert.notEqual(entry1.deliveredFact ?? null, null, '前置：已交付事实在册');
    subject.recoveries.delete(job1);
    entry1.confirmedAt = ledger.now();
    subject.lostPortions.set(job1, [1, 3]);
    const outcome1 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: job1 }] }, rig.exec()
    );
    assert.equal(outcome1.status, 'completed', '终态照常交回');
    assert.equal(outcome1.output, '', '部分确认档不重发正文');
    assert.ok(outcome1.note.includes(t('en', 'wait.recoveryPartialConfirmed', { jobId: job1 })),
      '事实注记准入：选 recoveryPartialConfirmed 键（修前：按 tier2 alreadyDelivered＝红）');
    assert.ok(outcome1.note.includes(t('en', 'wait.recoveryPortionsLost', { ords: '1, 3' })),
      '丢失序号逐条列出');
    assert.ok(!outcome1.note.includes(t('en', 'wait.alreadyDelivered', { jobId: job1 })),
      '不误称全部已交付');
    // ② 事实注记未准入形态：job2 从未整段交付（factBefore=null）＋留存余量
    //    ——tier3 说明行与领取组行单独成注交回（不谎称 alreadyDelivered）。
    await ledger.releaseWait(hold, rig.parent.id); // 让位终局复查：job2 走完成消息
    await sleep(30);
    const job2 = wf2.job_id;
    const entry2 = ledger.jobs.get(job2);
    subject.recoveries.delete(job2);
    entry2.deliveredFact = null;
    entry2.confirmedAt = ledger.now();
    entry2.buffer = '';
    entry2.spillPaths = ['/spill/rc-y-part.bin'];
    entry2.spillListed = 0;
    subject.lostPortions.set(job2, [1]);
    const outcome2 = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: job2 }] }, rig.exec()
    );
    assert.ok(outcome2.note.includes(t('en', 'wait.recoveryPartialConfirmed', { jobId: job2 })),
      '事实注记未准入：partialConfirmed 行单独成注（修前：tier2 只交领取组行＝红）');
    assert.ok(outcome2.note.includes(t('en', 'wait.recoveryPortionsLost', { ords: '1' })),
      '丢失序号随注交回');
    assert.ok(outcome2.note.includes('/spill/rc-y-part.bin'), '留存领取组行同注在场');
    assert.ok(!outcome2.note.includes(t('en', 'wait.alreadyDelivered', { jobId: job2 })),
      '无事实可陈述：不谎称 alreadyDelivered');
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-Z：部分确认档渲染——零等待主出口按 partialConfirmed 列 lost，不误称全部已交付（修前红）', async () => {
  // 渲染侧第三处（lib/wait.js 零等待主出口的 deliveredNotes else 链）：入口
  // 快照运行中、检查窗口内转终态的目标，主出口按 partialConfirmed 选
  // recoveryPartialConfirmed 并逐条列 lost——tier2 的 alreadyDelivered 会把
  // 「部分份额已确认、其余丢失」折叠成「全部已交付」。窗口内翻转由增量读取
  // 副作用承载（有主外来作业按裸键入账，readIncremental 才可达条目）。
  const owner = `rc-z-owner-${Math.random().toString(36).slice(2, 8)}`;
  const row = { id: 'ext-rcz', status: 'completed', exitCode: 0, owner };
  let windowFlip = false;
  const rig = await buildRig('rc-z', [], {
    jobsList: () => [row],
    jobsRead: async () => {
      if (windowFlip) {
        row.status = 'completed'; // 检查窗口内静默翻转（读取副作用时点）
        row.exitCode = 0;
        return { chunks: [] };
      }
      return { chunks: [{ channel: 'stdout', text: 'RC-Z-BODY-唯一正文' }] };
    }
  });
  const waitExec = () => ({ agent: { ...rig.parent, id: owner }, session: { append() {} }, signal: undefined });
  try {
    const first = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-rcz' }] }, waitExec()
    );
    assert.ok((first.delivered ?? []).some((item) => item.job_id === 'ext-rcz'),
      '前置：正文经入口终态分支交付（已交付事实在册）');
    const subject = ledger.subjects.get(owner);
    // 有主外来作业按裸键入账（§2.6 分账）：readIncremental 的无主体调用可达。
    const entry = ledger.jobs.get('ext-rcz');
    assert.ok(entry !== undefined && entry.owner === owner, '前置：外来作业经点名入账（裸键）');
    subject.recoveries.delete('ext-rcz');
    entry.confirmedAt = ledger.now();
    subject.lostPortions.set('ext-rcz', [1]);
    // 入口快照改回运行中、读取侧在检查窗口内翻转回终态：主出口分支接管。
    row.status = 'running';
    row.exitCode = undefined;
    windowFlip = true;
    const outcome = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: 'ext-rcz' }] }, waitExec()
    );
    assert.equal(outcome.status, 'running', '入口快照运行中：主出口状态照快照口径');
    assert.ok(outcome.note.includes(t('en', 'wait.recoveryPartialConfirmed', { jobId: 'ext-rcz' })),
      '主出口按 partialConfirmed 键说明（修前：tier2 alreadyDelivered＝红）');
    assert.ok(outcome.note.includes(t('en', 'wait.recoveryPortionsLost', { ords: '1' })),
      '丢失序号逐条列出');
    assert.ok(!outcome.note.includes(t('en', 'wait.alreadyDelivered', { jobId: 'ext-rcz' })),
      '不误称全部已交付');
  } finally {
    await rig.dispose();
  }
});

hostTest('PJ-DISPOSE：无主分册作业行卸载清恢复四表——按裸 id 命中（修前：按分册键删＝漏清红）', async () => {
  // 分册键与恢复键不同源（PUBLIC-JOB-01 分册）：无主外来作业在账本以
  // `jobId\0owner` 分册键在册，而恢复四表（份额／流游标／丢失清单／序号
  // 计数）按裸 jobId 登记。行卸载清恢复账目必须按裸 id 命中——按分册键删
  // 会四表漏清，份额滞留到期限清扫（账目失真、内存滞留）。主体因他行作业
  // 保留在场：只清本行作业的恢复账目，不动他行作业。
  resetDeliveryLedger();
  const rowS = new Context();
  const rowS2 = new Context();
  ledger.registerRow(rowS);
  ledger.registerRow(rowS2);
  try {
    const owner = `pj-dispose-owner-${rcSuffix()}`;
    // 主体的他行在册作业：本行卸载后主体记录保留（只清本行账目）。
    ledger.noteJobStarted(rowS2, { maxResultChars: 400, agentLang: 'en' }, 'pj-keep-job', owner);
    // 无主外来作业（分册键入账）＋恢复账目：份额、流游标、丢失清单、序号
    // 计数、挂起消费标记（丢失清单与挂起标记直接构造，同 RC-X 口径）。
    const entry = ledger.ensureForeignJob(
      rowS, { maxResultChars: 400, agentLang: 'en' }, 'pj-f-j', owner, { unowned: true }
    );
    assert.notEqual(entry, null, '前置：无主外来作业经分册键入账');
    entry.terminal = { status: 'completed', exitCode: 0 };
    entry.buffer = 'p'.repeat(200);
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }); // 份额 1（序号计数随发）
    const subject = ledger.subjects.get(owner);
    subject.batch = null;
    ledger.stageRecovery('pj-f-j', owner);
    subject.batch = { remaining: 60, items: 0, recoveryAssembled: false, echoOn: false };
    ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }); // 流游标 {1, 60}
    subject.batch = null;
    subject.lostPortions.set('pj-f-j', [1]);
    subject.stagedRecovery = { jobId: 'pj-f-j' };
    assert.ok(subject.recoveries.get('pj-f-j') !== undefined, '前置：份额在册');
    assert.ok(subject.recoveryStreams.get('pj-f-j') !== undefined, '前置：流游标在册');
    assert.equal(subject.recoverySeqs.get('pj-f-j'), 1, '前置：序号计数在册');
    // 行卸载：只清本行（rowS）作业的账目——恢复四表按裸 id 命中。
    ledger.disposeRow(rowS);
    assert.equal(ledger.entryFor('pj-f-j', owner), undefined, '分册条目随行卸载撤销');
    assert.ok([...ledger.jobs.keys()].every((key) => !String(key).startsWith('pj-f-j')),
      '分册条目按账本键移除（detachJob：裸键与分册键均无 pj-f-j 残留）');
    const kept = ledger.subjects.get(owner);
    assert.ok(kept !== undefined, '主体因他行作业保留在场');
    assert.equal(kept.recoveries.get('pj-f-j'), undefined,
      '份额表无残留（修前：按分册键删＝漏清红）');
    assert.equal(kept.recoveryStreams.get('pj-f-j'), undefined,
      '流游标表无残留（修前同）');
    assert.equal(kept.lostPortions.get('pj-f-j'), undefined,
      '丢失清单表无残留（修前同）');
    assert.equal(kept.recoverySeqs.get('pj-f-j'), undefined,
      '序号计数表无残留（修前同）');
    assert.equal(kept.stagedRecovery, null, '挂起消费标记已清（修前：指向不符＝滞留红）');
    assert.ok(ledger.entryFor('pj-keep-job', owner) !== undefined, '他行作业不受本行卸载影响');
  } finally {
    if (ledger.rows.has(rowS)) ledger.disposeRow(rowS);
    if (ledger.rows.has(rowS2)) ledger.disposeRow(rowS2);
  }
});

hostTest('PJ-DISPOSE-B：主体保留条件含在途创建认领——只余认领（无作业/等待/待投递）时行卸载不删主体；认领释放后无窗口成员才可删（修前：卸载即删主体＝红）', async () => {
  // 准备期窗口成员（ACCEPT-BATCH-01）：在途创建认领与活等待同列——行卸载的
  // 主体保留条件必须把它算进去（与 #deliverIfNoWait／closeBatchIfIdle 的
  // 同窗判据一致）。卸载窄窗内删主体会丢开批与占位，随后并行新调用重建主体、
  // 开新批取全额预算——正是准备期窗口要防的双份预算形态。认领随自身正规
  // 出口（releaseCreation）注销后，主体才恢复「无窗口成员可整体释放」。
  resetDeliveryLedger();
  const rowA = new Context();
  const rowB = new Context();
  const rowC = new Context(); // 常驻行：防 disposeRow 末行整体释放干扰主体级断言
  ledger.registerRow(rowA);
  ledger.registerRow(rowB);
  ledger.registerRow(rowC);
  try {
    const owner = `pj-dispose-b-${rcSuffix()}`;
    ledger.noteJobStarted(rowA, { maxResultChars: 400, agentLang: 'en' }, 'pj-b-j1', owner);
    const token = ledger.claimCreation(owner, 'run');
    const subject = ledger.subjects.get(owner);
    assert.ok(subject !== undefined && subject.inFlightCreations.size === 1, '前置：认领在册');
    // 行卸载（rowA 撤主体唯一在册作业）：主体只余在途创建认领——不得删。
    ledger.disposeRow(rowA);
    assert.ok(ledger.subjects.get(owner) !== undefined,
      '只余在途创建认领时主体保留（修前：卸载即删主体＝红）');
    assert.equal(ledger.entryFor('pj-b-j1', owner), undefined, 'rowA 作业照常撤销');
    // 认领释放（正规出口）后再无窗口成员——下一次行卸载删主体（rowC 在册，
    // 非末行整体释放：删主体只能来自保留条件判定本身）。
    ledger.noteJobStarted(rowB, { maxResultChars: 400, agentLang: 'en' }, 'pj-b-j2', owner);
    await ledger.releaseCreation(token, owner);
    assert.equal(subject.inFlightCreations.size, 0, '认领已注销');
    ledger.disposeRow(rowB);
    assert.equal(ledger.subjects.get(owner), undefined, '无窗口成员后主体可删（保留条件放行）');
  } finally {
    if (ledger.rows.has(rowA)) ledger.disposeRow(rowA);
    if (ledger.rows.has(rowB)) ledger.disposeRow(rowB);
    if (ledger.rows.has(rowC)) ledger.disposeRow(rowC);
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
    // §2.6 输入代记账：让出载体是下一回合的调用（首装属更早回合）——装置内
    // 手工重置代，让出批才有整批额度装配就绪条目（同代合计由 RC-GEN 专证）。
    subject.generation.spent = 0;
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
    // 恢复仍可经等待载体装配（consumeRecovery 显式选择加入）：自游标（份额 1 起点）续取全文。
    subject.batch = null; // 关批（让出批不再延续）——等待载体自新批装配
    subject.generation.spent = 0; // §2.6 输入代记账：等待载体＝下一次模型输入（装置内手工重置代）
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
    // §2.6 输入代记账：让出载体是下一回合的调用——装置内手工重置代（同 RC-Y1 口径）。
    subject.generation.spent = 0;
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
    rig.finisher(0);
    await sleep(150);
    // §2.6 输入代记账：显式零等待点名发生在让出后的下一次模型输入——装置内
    // 关批＋手工重置代（不发 turn-stopping：装置直达装配的份额无载波信号，
    // 事件定案会把在册份额确认清除、误伤本锚的恢复点名前提）。
    ledger.subjects.get(owner).batch = null;
    ledger.subjects.get(owner).generation.spent = 0;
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
// ① 直接子列举热路径（活会话目录投影）与冷路径（落盘日志读取＋投影）单次延迟
//（按真栈在场键采样：rc.1 listChildren／rc.2+ listDescendants，§7.4.2 窗口
// 复核在 rc.2 树重跑本组即取 listDescendants 真实路径）；② 混合五目标
//（3 作业＋2 子代理）零等待全程真时钟 ≤1200 ms。
// **语料与预算按形态分档（实现轮裁定）**：rc.2+ `listDescendants` 是全子树
// 遍历——逐子会话观察，成本线性于子数且两径差异大：真实（在场）子会话实测
// ~0.2-0.3 ms/子（N=100 热 p95≈26 ms）；仅目录事件无子会话的「幽灵子」走
// 观察失败路径，实测 ~1.6 ms/子（N=2000 时 p95≈1.7 s，超出 1000 ms 零等待
// 窗口本身）。该成本属宿主侧，本包分派层只做 depth 过滤；大子树在扁平形态
// 下零等待按未确认回退是设计内行为，登记于设计 §7.4.8。另实证行形状：幽灵
// 子呈 depth-1 diagnostic:unavailable 行——分派层按 §7.4.2 排除其关系证据
// 资格（行为正确），语料因此按形态构造真实子会话。锚按宿主形态取语料与
// 预算：嵌套 2000 子、热 p95<100 ms／冷<800 ms 原值；扁平 100 子、热
// p95<800 ms／冷<800 ms——扁平预算的含义是「单次列举须在 1000 ms 零等待
// 窗口内完成」（留两成余量），不是与嵌套档同值延迟。五目标零等待共享单次
// 列举（ZW-B 恰一次锚）保证分派层不放大调用数。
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

tzwGate('T-ZW-1 实测：真栈直接子列举热/冷路径采样＋混合五目标零等待 ≤1200 ms（语料按宿主形态分档）', async () => {
  // 本锚读**生产形态**（按锚树实析）——先清形态注入记忆：单进程全量跑时，
  // 更早加载的 host-contract/index 测试文件可能留下 fixture 钉扎残迹，不清
  // 会在 rc.2+ 锚上按嵌套档取样、走错列举键（T-ZW-1 曾因此实测走 reject 桥
  // 而非真实 listDescendants 路径）。
  unpinSubagentForm();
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

    // 语料：N 条 one-shot 目录事件（与宿主 subagent/catalog 事件同形）。N 按
    // 宿主形态分档（见本组头注）：嵌套 2000／扁平 100——预算含义两档不同。
    const flat = subagentContract() === 'flat';
    const N = flat ? 100 : 2000;
    const buildCorpus = (session, prefix = 'tzw-child') => {
      // 扁平档：目录行要成为 kind:'child'（可证关系），宿主 listDescendants
      // 须能观察到每个子会话——先建真实（空）子会话再挂目录事件；仅事件无
      // 会话的「幽灵子」呈 depth-1 diagnostic:unavailable 行，被分派层正确
      // 排除出关系证据（行形状经探针实证，见头注）。嵌套档 listChildren 只读
      // 父投影，目录事件即足。
      if (flat) {
        for (let i = 0; i < N; i += 1) root.sessions.create(`${prefix}-${i}`, { meta: { cwd: tmp } });
      }
      for (let i = 0; i < N; i += 1) {
        session.append('subagent/catalog', {
          version: 0, childId: `${prefix}-${i}`, childCreatedAt: 1000 + i, mode: 'one-shot'
        });
      }
      return session.snapshotEvents();
    };
    const proto = root.sessions.create('tzw-proto', { meta: { cwd: tmp } });
    const seed = buildCorpus(proto);
    const hot = root.sessions.create('tzw-hot', { seed, meta: { cwd: tmp } });
    // 冷语料：四个独立落盘会话（各全量 N 条）——每次观察都是完整的
    // stat→读取→解析→投影路径（不走活会话，不走观察缓存）。
    const persistence = root.sessionPersistence;
    for (let k = 0; k < 4; k += 1) {
      // rc.1：prepare 返回未 enter 的会话（append 拒绝「outside a SessionStore」）；
      // 语料容器与热会话统一走 create（= prepare + enter + announce，append 可用）。
      const p = root.sessions.create(`tzw-cold-${k}`, { meta: { cwd: tmp } });
      const events = buildCorpus(p, `tzw-cold-${k}-child`);
      const handle = await persistence.create(p.header, { inheritedEventCount: 0 });
      await handle.append(events);
      await handle.close();
    }

    // ① 采样：热路径 20 次（活会话目录投影）、冷路径 4 次（各独立会话）。采样经
    // 真栈实际在场的直接子列举键（rc.1 listChildren／rc.2+ listDescendants——
    // §7.4.2 的窗口复核按宿主形态各取其真实路径，不在 rc.2 树上造 listChildren）。
    const subagents = root.subagents;
    const listDirectOnStack = (id) => (typeof subagents.listChildren === 'function'
      ? subagents.listChildren(id)
      : subagents.listDescendants(id));
    const hotSamples = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      const children = await listDirectOnStack('tzw-hot');
      hotSamples.push(performance.now() - t0);
      if (i === 0) assert.equal(children.length, N, '热路径目录全量可见');
    }
    const coldSamples = [];
    for (let k = 0; k < 4; k += 1) {
      const t0 = performance.now();
      const children = await listDirectOnStack(`tzw-cold-${k}`);
      coldSamples.push(performance.now() - t0);
      assert.equal(children.length, N, '冷路径目录全量可见');
    }
    const pct = (arr, p) => [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))];
    const hotP50 = pct(hotSamples, 0.5);
    const hotP95 = pct(hotSamples, 0.95);
    const coldMax = Math.max(...coldSamples);
    console.log(`[T-ZW-1] N=${String(N)} hot p50=${hotP50.toFixed(1)}ms p95=${hotP95.toFixed(1)}ms `
      + `cold(max of 4)=${coldMax.toFixed(1)}ms`);
    // 预算按形态分档（实现轮裁定，见本组头注）：嵌套档维持原预算（实测
    // ~0.03 ms/子）；扁平档 listDescendants 实测 ~1.6 ms/子（线性，含逐子
    // 会话观察；幽灵子呈 depth-1 诊断行）——预算取「单次列举须在 1000 ms
    // 零等待窗口内完成」（≤800 ms，留两成余量），锚的问题是窗口适配，
    // 不是与嵌套档的同值延迟。
    if (flat) {
      assert.ok(hotP95 < 800, `扁平档热路径 p95 <800 ms（单次列举须盖过 1000 ms 零等待窗口；实得 ${hotP95.toFixed(1)} ms）`);
      assert.ok(coldMax < 800, `扁平档冷路径单次 <800 ms（实得 ${coldMax.toFixed(1)} ms）`);
    } else {
      assert.ok(hotP95 < 100, `嵌套档热路径 p95 <100 ms（实得 ${hotP95.toFixed(1)} ms）`);
      assert.ok(coldMax < 800, `嵌套档冷路径单次 <800 ms（实得 ${coldMax.toFixed(1)} ms）`);
    }

    // ② 混合五目标零等待全程真时钟：直接子列举桥到真引擎（**双键按真服务在场
    // 性搭桥**——rc.1 树 listChildren、rc.2+ 树 listDescendants，缺席不造；主体＝
    // 热会话，N 子目录在场），3 个作业目标走真注册表清单。
    resetDeliveryLedger();
    const rig = await buildRig('tzw1', [], {
      jobsList: () => [
        { id: 'tzw-job-1', status: 'running' },
        { id: 'tzw-job-2', status: 'running' },
        { id: 'tzw-job-3', status: 'running' }
      ],
      jobsRead: async () => ({ chunks: [] }),
      listChildren: (parentId, signal) => (typeof root.subagents.listChildren === 'function'
        ? root.subagents.listChildren(parentId, signal)
        : Promise.reject(new Error('real stack exposes no listChildren (rc.2+ tree)'))),
      listDescendants: (rootId, signal) => (typeof root.subagents.listDescendants === 'function'
        ? root.subagents.listDescendants(rootId, signal)
        : Promise.reject(new Error('real stack exposes no listDescendants (rc.1 tree)')))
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
          { kind: 'agent', id: 'tzw-child-50' },
          { kind: 'agent', id: 'tzw-child-99' }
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

// ── 首等直付副本、恢复回滚隔离、恰一次失败形态、出口中止登记现查 ──────────

hostTest('RC-I：首等直付登记恢复副本——改写取消后可恢复', async () => {
  // noteFirstWaitEnded('delivered') 必须调用 #registerRecovery：直付被宿主
  // 改写取消后 deliveredFact 已置位、阻断完成消息与批次重投，无恢复副本时
  // 显式零等待只能得到第 3 档「副本已过期」。首等直付与等待返回同列载体
  //（设计 §3.2 判据表第一行）。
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

hostTest('RC-J：出口中止的登记现查——装配时信号已中止即置 returned（修前红）', async () => {
  // 残余窗口（中止竞速窗口）：装配后、回合收尾前中止＋同回合续段再装配——无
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
    // §2.6 输入代记账：第二载体按下一回合近似——装置内手工重置代（本锚验登记
    // 现查〔signal.aborted〕，代合计行为由 RC-GEN 专证）。
    subject.generation.spent = 0;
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
    // M1：回合收尾确认未标记份额（份额 1 删除）、带标记份额免疫确认信号。
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    const rest = ledger.subjects.get(owner).recoveries.get('rc-j-job') ?? [];
    assert.equal(rest.length, 1, '份额 1 经回合收尾确认清除');
    assert.equal(rest[0]?.returned, true, '带标记份额对确认信号免疫（仍可恢复）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-K：恢复条目回滚＝游标回退——undoClaim 不写作业缓冲、不清交付事实', async () => {
  // 出口异常时不得把恢复条目当普通条目回滚——original 回写 buffer、
  // deliveredFact 清位会让后续批次把标记行再当作业正文投一次。份额模型下恢复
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
    // 回合收尾定案（载体信号未中止）：份额清除＋确认，后续恢复第 2 档、批次
    // 不再投该作业。
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    assert.equal(subject.recoveries.get('rc-k-job'), undefined, '定案清除份额');
    assert.equal(ledger.stageRecovery('rc-k-job', owner)?.tier, 2, '确认后第 2 档');
    subject.batch = null;
    const later = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.equal(later.delivered.filter((item) => item.job_id === 'rc-k-job').length, 0,
      '后续批次不再投该作业（修前：标记行当正文再投＝红）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

// ── RC-GEN／RC-AA～RC-AD（§2.6 修订：输入代记账、迟到回滚身份校验、
// 恢复出口第 3 档与交付事实解耦）────────────────────────────────────────

hostTest('RC-GEN：输入代记账——两次组稿之间合计封顶、关批不重置、pre-step 重置、turn-stopping 不重置、中止空闲结转（R-B1 修前红）', async () => {
  // §2.6「共同输入的预算记账」：记账单位是输入代（代边界＝该主体的
  // agent/pre-step——宿主每步模型组稿恰发一次、先于模型调用），不是批次
  // ——两次组稿之间交付的本包计费内容（正文份额、恢复条目正文切片、回显
  // 原文）合计 ≤ maxResultChars。修前红形态＝旧回合口径（代边界挂在
  // agent/turn-stopping）：首付耗尽额度后，同回合后续模型步骤的零等待续取
  // 持续空正文、仅回合收尾后可取（R-B1／SOL-BATCH-01-B）。六个
  // 独立期望：
  // ① 同代第二批按「maxResultChars − 代内已交付」开批（修前每批全额）；
  // ② 关批（batch 置空）不重置代额度——下一批仍按代内剩余开；
  // ③ agent/pre-step 重置代（每步组稿恰一次、重复到达幂等）——其后新批恢复
  //    全额（R-B1 主断言：同回合下一模型步骤在新代内可用全额，中段不滞留到
  //    回合末）；
  // ③b agent/turn-stopping 不重置代（回合收尾只承担份额确认与退回）——
  //    修前红＝回合口径在此断言上即红（turn-stopping 后 spent 仍满、续取仍空）；
  // ④ 中止／回合结束后的空闲投递窗口无组稿事件——额度结转、如实保持
  //    （只关批不重置；followup 按投递时刻的代剩余装配）；
  // ⑤ 回显原文与恢复切片同计代额度（合计约束覆盖全部扣减点）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-gen-owner-${rcSuffix()}`;
    // 两作业：A 恰满额 400（首装整装）、B 100（同代第二批的候选）。
    const entryA = seedTerminalJob(
      ctx, owner, 'rc-gen-a', { maxResultChars: 400, agentLang: 'en' }, 'g'.repeat(400)
    );
    seedTerminalJob(
      ctx, owner, 'rc-gen-b', { maxResultChars: 400, agentLang: 'en' }, 'h'.repeat(100)
    );
    // ① 同代串行第二次装配：首装 400 用尽整代额度 → 同代第二批开 0 → 整条延后。
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['rc-gen-a'] });
    const subject = ledger.subjects.get(owner); // collectBatch 建主体后现读
    assert.ok(first.delivered.length === 1 && first.delivered[0].jobId === 'rc-gen-a'
      && first.delivered[0].truncated === false,
      '前置：首装 A 整装 400（恰满额）');
    assert.equal(subject.generation.spent, 400, '代内已交付＝首装份额');
    subject.batch = null; // 关批＝批级边界，不是代边界
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['rc-gen-b'] });
    assert.ok(second.delivered.length === 0 && second.deferred.includes('rc-gen-b'),
      '② 关批不重置代额度：同代第二批开 0、B 整条延后（修前：新批全额交付＝红）');
    assert.equal(subject.generation.spent, 400, '延后零扣减、代内已交付保持');
    // ③b turn-stopping 不重置代（§2.6：回合记账把同回合后续步骤的合法
    //    续取压到回合末——修前红＝此处 spent 被 turn-stopping 清零）。
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    assert.equal(subject.generation.spent, 400,
      '③b turn-stopping 不重置代（重复发出同样不动额度——修前红＝回合口径清零）');
    subject.batch = null; // 回合收尾关批（既有批级行为）
    const stillDeferred = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['rc-gen-b'] });
    assert.ok(stillDeferred.delivered.length === 0 && stillDeferred.deferred.includes('rc-gen-b'),
      '③b 回合收尾后（无组稿）续取仍按代内剩余：B 仍延后');
    // ③ 代边界重置＝agent/pre-step（宿主每步模型组稿；重复到达幂等）——其后
    //    新批恢复全额：R-B1 主断言（同回合下一模型步骤的续取不空正文）。分派
    //    按宿主真实形态走 waterfall（PRESTEP-CHAIN-01：该事件是步骤准入
    //    waterfall，监听器签名 (payload, next)）。
    await ctx.waterfall('agent/pre-step', { agent: { id: owner } }, () => {});
    await ctx.waterfall('agent/pre-step', { agent: { id: owner } }, () => {});
    assert.equal(subject.generation.spent, 0, '③ pre-step 重置代（每步组稿恰一次、重复到达幂等）');
    subject.batch = null;
    const third = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['rc-gen-b'] });
    assert.ok(third.delivered.length === 1 && third.delivered[0].truncated === false,
      '③ 新代内续取可用全额：B 完整交付（修前红＝回合口径下同回合续取持续空正文）');
    assert.equal(subject.generation.spent, 100, '代内已交付随新批继续记账');
    // ④ 中止／空闲结转：不发任何代边界事件（中止路径无组稿）、关批后再装——
    //    新批仍按代内剩余开（不重置、不凭关批恢复全额）。
    subject.batch = null;
    entryA.terminal = null;
    entryA.deliveredFact = null;
    entryA.buffer = 'z'.repeat(300); // 增量 300 恰等于代内剩余 300 → 全额入账
    const fourth = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    const inc = fourth.delivered.find((item) => item.jobId === 'rc-gen-a');
    assert.ok(inc !== undefined && inc.text === 'z'.repeat(300),
      '④ 代内剩余容纳增量全额（300 ≤ 400−100）');
    assert.equal(subject.generation.spent, 400, '④ 代内已交付跨批累计（100＋300 恰 400 封顶）');
    subject.batch = null;
    entryA.buffer = 'w'.repeat(10); // 再一笔小额增量——代额度已耗尽 → 整条延后
    const fifth = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    assert.ok(fifth.delivered.every((item) => item.jobId !== 'rc-gen-a'),
      '④ 代额度耗尽后同代新载体零份额：小额增量同样延后（修前：关批即全额＝红）');
    assert.ok(fifth.deferred.includes('rc-gen-a'), '延后随 deferred 清单可见');

    // ⑤ 回显原文与恢复切片同计代额度（§2.6 合计约束覆盖全部扣减点：普通
    // 份额（#takeShare）、回显（#takeEchoShare）、恢复条目正文（chargeDelivery）
    // ——任一路径漏记＝同代超发＝红）。回显：正文 150＋原文 60 恰可并批
    //（E ≤ R 全量附、扣 E）→ spent 210；同代关批后下一批按剩余 190 开。
    await ctx.waterfall('agent/pre-step', { agent: { id: owner } }, () => {});
    subject.batch = null;
    const entryC = seedTerminalJob(
      ctx, owner, 'rc-gen-c', { maxResultChars: 400, agentLang: 'en', fullCommandEcho: true }, 'e'.repeat(150)
    );
    entryC.echoText = 'E'.repeat(60);
    entryC.echoKind = 'command';
    const echoBatch = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['rc-gen-c'] });
    const echoItem = echoBatch.delivered.find((item) => item.jobId === 'rc-gen-c');
    assert.ok(echoItem !== undefined && echoItem.echoAttached === true, '⑤ 前置：回显原文随批附带（E ≤ R 全量附）');
    assert.equal(subject.generation.spent, 150 + 60,
      '⑤ 回显份额计入代内已交付（正文 150＋原文 60——修前：echo 不记账＝150＝红）');
    subject.batch = null;
    seedTerminalJob(ctx, owner, 'rc-gen-d', { maxResultChars: 400, agentLang: 'en' }, 'd'.repeat(250));
    const echoNext = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['rc-gen-d'] });
    const dItem = echoNext.delivered.find((item) => item.jobId === 'rc-gen-d');
    assert.ok(dItem?.truncated === true && /\[output truncated: 60 chars omitted\]/.test(dItem.text),
      '⑤ 回显扣减后同代下一批按剩余 190 开（250 截 190、省略量 60——修前：漏记回显＝开 400 整条＝红）');
    // D2/COPY-RESULT-LOCATION-01（需求 5.7.10）：交付载体随裁剪事实带当次上限
    // ＋定位——limitChars＝本条目本次装配的实际份额（190，非配置 400）；投影
    // note 经共享 entryNoteLines 呈现两行（等待出口／批次投影／完成消息三载体
    // 一致），未截断条目不带。
    assert.equal(dItem.limitChars, 190, '裁剪事实携带当次份额（limitChars＝本批 take）');
    const dProjected = projectBatchEntry(dItem, 'en');
    assert.ok(String(dProjected.note ?? '').includes('Character limit for this result: 190'),
      '投影 note 带当次上限行（en，值＝份额 190 非 400）');
    assert.ok(String(dProjected.note ?? '').includes('Async tool settings → What the agent receives → Result character limit'),
      '投影 note 带定位行（en 路径档逐字）');
    const echoProjected = projectBatchEntry(echoItem, 'en');
    assert.equal(echoProjected.note, undefined, '未截断条目不带上限行（无注记不添键）');
    // ⑥ 恢复条目正文切片：同上口径（chargeDelivery 同一记账点）——切片 200
    // 计入 spent；同代下一批按剩余 200 开。装置先清 ⑤ 截断残留的续段候选
    //（d 的省略中段在缓冲，FIFO 会先装它——与⑥判据无关的旁路候选）。
    ledger.jobs.get('rc-gen-d').buffer = '';
    await ctx.waterfall('agent/pre-step', { agent: { id: owner } }, () => {});
    subject.batch = null;
    subject.recoveries.set('rc-gen-c', [
      { ord: 1, text: 'r'.repeat(200), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rc-gen-c', 1);
    assert.equal(ledger.stageRecovery('rc-gen-c', owner)?.tier, 1, '⑥ 前置：恢复份额可取');
    const recBatch = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    const recItem = recBatch.delivered.find((item) => item.recovery === true);
    assert.ok(recItem !== undefined && recItem.chars === 200, '⑥ 前置：恢复切片 200 装配');
    assert.equal(subject.generation.spent, 200,
      '⑥ 恢复切片计入代内已交付（修前：恢复路径不记账＝0＝红）');
    subject.batch = null;
    seedTerminalJob(ctx, owner, 'rc-gen-e', { maxResultChars: 400, agentLang: 'en' }, 'f'.repeat(250));
    const recNext = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['rc-gen-e'] });
    const fItem = recNext.delivered.find((item) => item.jobId === 'rc-gen-e');
    assert.ok(fItem?.truncated === true && /\[output truncated: 50 chars omitted\]/.test(fItem.text),
      '⑥ 恢复切片计入后同代下一批按剩余 200 开（250 截 200、省略量 50——缺此断言则 ⑥ 末腿为死变量）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

// ── GB 系列（WAIT-BUDGET-01：代重置保留未领取尾部——领取与步骤事件之间结算
// 的正文不再因步骤事件清零而漏计；开放批视图随步骤丢弃）──────────────────────

hostTest('GB-1（19/10 反例锚）：领取后组稿间隙注入 A→pre-step 重置为未领取尾部→B 按 full−A 开额；同输入合计 ≤ 上限（修前红＝清零后 B 取满、合计 19）', async () => {
  // 宿主时序（rc.1 dsh-agent-loop 源码事实）：每步 preStep() 先 inbox.claim()
  // （逐消息发 agent/inbox/claimed），后 await 组稿间隙，再 agent/pre-step，
  // 最后模型调用——间隙内结算注入的完成消息（nextStep）要到下一步骤 claim 才
  // 入输入，但其计费必须压在「下一步骤等待返回所落的那次输入」上：pre-step 把
  // spent 重置为**未领取尾部**（而非 0），B 的批按 full − A 开额。
  const rig = sRig({ budget: 10 }); // 忙路径（running）→ 逐条 inject
  const preStep = () => rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
  {
    // ① 领取点：当前窗口的 claim 已过（假收件箱为空 → 裸事件形态）。
    rig.claimInbox();
    // ② 组稿间隙内结算 A（9 字符）→ 完成消息注入，按载体消息 id 登记计费。
    await rig.readyJob('job-gb1-a', 'A'.repeat(9));
    assert.equal(rig.calls.inject.length, 1, '前置：A 在组稿间隙经 inject 注入（忙路径）');
    const subject = ledger.subjects.get(rig.OWNER);
    assert.deepEqual(subject.unclaimedSends.get(rig.calls.inject[0].id), { chars: 9, items: 1 },
      '前置：A 按载体消息 id 登记计费 9 与条目 1（WAIT-ITEMS-01 同址双计）');
    // ③ pre-step：spent ＝未领取尾部（A 计费），并丢弃开放批视图。
    await preStep();
    assert.equal(subject.generation.spent, 9,
      'pre-step 重置为未领取尾部（A 计费 9，非 0）——修前红＝清零为 0');
    assert.equal(subject.batch, null, 'pre-step 丢弃开放批视图（修前红＝批对象滞留）');
    // ④ 真实等待收尾关批（无活等待＋无在途创建）。
    ledger.closeBatchIfIdle(rig.OWNER);
    // ⑤ 间隙外结算 B（10 字符）→ 新批按 full − spent ＝ 1 开额。
    await rig.readyJob('job-gb1-b', 'B'.repeat(10));
    assert.equal(rig.calls.inject.length, 2, 'B 结算注入');
    assert.deepEqual(subject.unclaimedSends.get(rig.calls.inject[1].id), { chars: 1, items: 1 },
      'B 按 full − A ＝ 1 开额（修前红＝取满 10）');
    let total = 0;
    let totalItems = 0;
    for (const value of subject.unclaimedSends.values()) { total += value.chars; totalItems += value.items; }
    assert.ok(total <= 10, `同一后续输入合计 ≤ 上限 10（实测 ${String(total)}）——修前红＝9＋10＝19`);
    assert.equal(totalItems, 2, '同一后续输入条目合计 2（各批 1 条）');
  }
});

hostTest('GB-2：零额开放批跨步骤滞留——pre-step 丢弃批视图，续取按新代全额装配（修前红＝首次续取仍延后）', async () => {
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `gb2-owner-${rcSuffix()}`;
    seedTerminalJob(ctx, owner, 'gb2-x', { maxResultChars: 400, agentLang: 'en' }, 'x'.repeat(1000));
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(first.delivered.length === 1 && first.delivered[0].truncated === true,
      '前置：首装截断 400、开放批剩余 0（批不关）');
    const subject = ledger.subjects.get(owner);
    assert.equal(subject.batch.remaining, 0, '前置：开放批 remaining＝0');
    await ctx.waterfall('agent/pre-step', { agent: { id: owner } }, () => {});
    assert.equal(subject.batch, null, 'pre-step 丢弃开放批视图（修前红：零额批滞留）');
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(second.delivered.length === 1 && second.delivered[0].chars === 400,
      '续取按新代全额装配（修前红＝整条延后、delivered 空）');
    assert.ok(!second.deferred.includes('gb2-x'), '续段不再延后（修前红＝仍在 deferred）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('GB-3：条目满批跨步骤滞留——pre-step 后续取得新条目配额（修前红＝仍延后）', async () => {
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `gb3-owner-${rcSuffix()}`;
    for (let i = 1; i <= 11; i += 1) {
      // 空正文条目：按状态行入批、不受字符预算约束，只受条目上限约束。
      seedTerminalJob(ctx, owner, `gb3-j${String(i).padStart(2, '0')}`,
        { maxResultChars: 400, agentLang: 'en' }, i === 11 ? 'TAIL' : '');
    }
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.equal(first.delivered.length, 10, '前置：单批条目上限 10');
    assert.ok(first.deferred.includes('gb3-j11'), '前置：第 11 条延后（条目满批）');
    await ctx.waterfall('agent/pre-step', { agent: { id: owner } }, () => {});
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' });
    assert.ok(second.delivered.some((item) => item.jobId === 'gb3-j11'),
      '新批条目配额复位、第 11 条交付（修前红＝仍延后）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('GB-4（RC-GEN ③腿更新）：spent 重置值＝未领取尾部——已领取为 0、已注入未领取为其计费、deferFlush 间隙在 pendingSends 计', async () => {
  // 腿①：消息已领取（claimed 带 message.id → 登记移除）→ 尾部为空 → 0。
  {
    const rig = sRig({ budget: 400 });
    await rig.readyJob('gb4-a', 'A'.repeat(50));
    rig.claimInbox(); // 排空假收件箱：对该消息发 claimed（带 message.id）
    const subject = ledger.subjects.get(rig.OWNER);
    await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
    assert.equal(subject.generation.spent, 0, '已领取：尾部为空 → spent 0（RC-GEN 既有腿不变）');
  }
  // 腿②：已注入未领取 → spent ＝其计费、spentItems ＝其条目数。
  {
    const rig = sRig({ budget: 400 });
    await rig.readyJob('gb4-b', 'B'.repeat(50));
    await rig.readyJob('gb4-b2', '');
    const subject = ledger.subjects.get(rig.OWNER);
    await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
    assert.equal(subject.generation.spent, 50, '已注入未领取：spent ＝其计费');
    assert.equal(subject.generation.spentItems, 2, '已注入未领取：spentItems ＝尾部条目数（正文＋空正文合成）');
  }
  // 腿③：deferFlush 间隙（已计费未冲刷的 pendingSends）→ billed 与条目计入尾部。
  {
    const rig = sRig({ budget: 400 });
    const token = ledger.claimWait(rig.OWNER);
    const subject = ledger.subjects.get(rig.OWNER);
    subject.pendingSends.push({
      kind: 'completion', jobId: 'gb4-c', lang: 'en', items: [{ jobId: 'gb4-c', text: 'C7' }], billed: 7, render: () => ''
    });
    await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
    assert.equal(subject.generation.spent, 7, 'deferFlush 间隙：pendingSends 的 billed 计入尾部');
    assert.equal(subject.generation.spentItems, 1, 'deferFlush 间隙：pendingSends 的条目数计入尾部');
    ledger.releaseWait(token, rig.OWNER);
  }
});

test('GB-5（文案一致性）：延后三键的领取时机句带「按剩余额度／while budget allows」限定；未限定的绝对时机形态不回潮', () => {
  for (const lang of ['en', 'zh']) {
    const lines = {
      'delivery.deferred': t(lang, 'delivery.deferred', { count: 2 }),
      'delivery.deferredNotice': t(lang, 'delivery.deferredNotice', { jobId: 'job-gb5-demo' }),
      'delivery.deferredAggregate': t(lang, 'delivery.deferredAggregate', { count: 2 })
    };
    for (const [key, line] of Object.entries(lines)) {
      if (lang === 'en') {
        assert.ok(line.includes('while budget allows'), `${lang} ${key}：时机句带剩余额度限定`);
        assert.ok(!line.includes('are available in the next model input'), `${lang} ${key}：未限定绝对形态不回潮`);
        assert.ok(!line.includes('Available in the next model input:'), `${lang} ${key}：旧 deferredNotice 绝对形态不回潮`);
      } else {
        assert.ok(line.includes('按剩余额度'), `${lang} ${key}：时机句带剩余额度限定`);
        assert.ok(!line.includes('至迟在下一次模型输入内可领取'), `${lang} ${key}：未限定绝对形态不回潮`);
      }
    }
  }
});

hostTest('GB-6（WAIT-ITEMS-01）：代记账条目结转——①后 10 空正文结算→pre-step（spentItems＝尾部 10）→再 10 个：后到条目整条延后（修前红＝同窗 20 条状态行）', async () => {
  // 可辨反例：同一次后续领取不应收 20 条真实终态状态行（上限 10）。字符预算不
  // 约束空正文条目——条目占用单独记账：pre-step 把 spentItems 重置为未领取尾部
  // 条目数，新代批视图按其结转、满批判定不变（说明配额仍 3＋1，结转不放大）。
  const rig = sRig({ budget: 4000 }); // 忙路径（running）→ 逐条 inject
  {
    // ① 领取点：当前窗口的 claim 已过（假收件箱为空 → 裸事件形态）。
    rig.claimInbox();
    // ② 组稿间隙内结算 A 波 10 条空正文 → 状态行注入、未领取。
    for (let i = 1; i <= 10; i += 1) await rig.readyJob(`job-gb6-a${String(i)}`, '');
    assert.equal(rig.calls.inject.length, 10, '前置：A 波 10 条空正文状态行已注入（未领取）');
    const subject = ledger.subjects.get(rig.OWNER);
    // ③ pre-step：spentItems ＝未领取尾部条目数，并丢弃批视图。
    await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
    assert.equal(subject.generation.spentItems, 10, 'pre-step 重置条目占用＝未领取尾部条目数（修前红＝条目不记账）');
    assert.equal(subject.batch, null, 'pre-step 丢弃批视图');
    // ④ 间隙外结算 B 波 10 条 → 新代条目起点 10 → 满批、整条延后。
    for (let i = 1; i <= 10; i += 1) await rig.readyJob(`job-gb6-b${String(i)}`, '');
    const texts = rig.calls.inject.map(textOf);
    assert.equal(texts.filter((x) => /\(0 chars\)/.test(x)).length, 10,
      '同窗真实条目合计恰 10（修前红＝20）');
    assert.equal(texts.filter((x) => /did not fit|未排进|also deferred|同样延后/.test(x)).length, 4,
      'B 波按批级配额 3 逐条＋1 聚合延后说明（结转不放大说明预算）');
    // ⑤ 领取出册 → 下一代边界重置条目占用：B 波随零等待批交付（022 代语义——
    //    配额恢复落在领取后的下一个 pre-step，不在领取事件上即时复位）。
    rig.claimInbox();
    await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
    assert.equal(subject.generation.spentItems, 0, '领取出册后新一代条目占用归零');
    const { delivered } = ledger.collectBatch(rig.OWNER, {});
    assert.equal(delivered.filter((item) => item.jobId.startsWith('job-gb6-b')).length, 10,
      '领取出册后条目配额恢复，B 波 10 条全部进批');
  }
});

// ── NI-1（WAIT-NOTE-ID-01，按现文案分档实测）：定向示例渲染点按整行 ≤200 分档
// ——定向变体→.noTarget→.minimal／聚合形，超长 id 不再截出无效调用串。现文案
//（「不代表结果为空」、job_list 出路）实测：en readFailed 定向 id ≤33、
// id ≥38 直落 .minimal（en 的 .noTarget 恒超界）；zh readFailed 定向 id ≤~55、
// 60..~110 落 .noTarget（裸 id＋job_list 双出路）、更长落 .minimal；en
// spillOverflow 定向 id ≥60 超限（noTarget 不含 id、恒 ≤200，.minimal 为不可达
// 的末档）；zh 各键相应阈值更高。

hostTest('NI-1a：readFailed／spillOverflow 渲染点分档——短 id 定向完整、超限落 .noTarget／.minimal（修前红＝clampNote 截出无效调用串）', async () => {
  // readFailed：{jobId} 在模板中出现两次（正文点名＋定向示例）。按现文案
  // 实测阈值：en 定向变体 id ≤33、id ≥38 直落
  // .minimal（en 的 .noTarget 恒超界——该档为不可达中间档，分档规则语言无关、
  // zh 仍有 .noTarget 带）；zh 定向 id ≤~55、60..~110 落 .noTarget（裸 id 点名
  // ＋job_list 双出路）、更长落 .minimal（无 id、job_list 出路）。
  const shortId = 'n1' + 'a'.repeat(18);
  for (const lang of ['en', 'zh']) {
    const lineShort = entryNoteLines({ readFailed: true, jobId: shortId }, lang)[0];
    assert.ok(lineShort.length <= 200, `${lang} 短 id：整行 ≤200`);
    assert.ok(lineShort.includes(`async_wait(targets=[{kind:"job", id:"${shortId}"}], wait_ms=`),
      `${lang} 短 id：定向示例完整在场`);
  }
  // en 中长（38）：定向与 .noTarget 均超界 → .minimal（job_list 出路完整）。
  {
    const line = entryNoteLines({ readFailed: true, jobId: 'n1' + 'b'.repeat(36) }, 'en')[0];
    assert.ok(line.length <= 200, 'en 中长 id：整行 ≤200');
    assert.ok(!line.includes('targets='), 'en 中长 id：无被截断的定向调用串（直落 .minimal）');
    assert.ok(line.includes('job_list'), 'en .minimal：job_list 取完整编号出路在场（WAIT-NOTE-ID-01 残余——不指认状态行）');
    assert.ok(/retry async_wait naming that id/.test(line), 'en .minimal：按编号点名重试出路完整可执行');
  }
  // zh 分档腿：60 落 .noTarget（裸 id＋点名重试＋job_list 双出路）、200 落 .minimal。
  {
    const idNoTarget = 'n1' + 'd'.repeat(58);
    const lineMid = entryNoteLines({ readFailed: true, jobId: idNoTarget }, 'zh')[0];
    assert.ok(lineMid.length <= 200, 'zh 中长 id：整行 ≤200（.noTarget）');
    assert.ok(!lineMid.includes('targets='), 'zh 中长 id：无被截断的定向调用串（落 .noTarget）');
    assert.ok(/async_wait\(wait_ms=\.\.\.\)/.test(lineMid), 'zh .noTarget：点名重试出路完整可执行');
    assert.ok(lineMid.includes(idNoTarget), 'zh .noTarget：行内点名该作业（编号可执行）');
    assert.ok(lineMid.includes('job_list'), 'zh .noTarget：job_list 取完整编号的第二出路在场');
    const lineLong = entryNoteLines({ readFailed: true, jobId: 'n1' + 'c'.repeat(198) }, 'zh')[0];
    assert.ok(lineLong.length <= 200 && !lineLong.includes('n1' + 'c'.repeat(50)), 'zh 超长 id：落 .minimal（不内嵌 id）');
    assert.ok(lineLong.includes('job_list'), 'zh .minimal：job_list 出路在场');
  }
  // spillOverflow：{jobId} 一次（定向示例）＋{listed}/{total}/{count}。
  const spillItem = (id) => ({
    lossy: true, spillPaths: ['p1', 'p2', 'p3'], spillFrom: 0, spillCount: 1, jobId: id
  });
  const spillShort = entryNoteLines(spillItem(shortId), 'en');
  assert.ok(spillShort.some((line) => line.includes(`async_wait(targets=[{kind:"job", id:"${shortId}"}], wait_ms=0)`)),
    'spillOverflow 短 id：定向示例完整在场');
  const spillMid = entryNoteLines(spillItem('n1' + 'e'.repeat(63)), 'en');
  assert.ok(spillMid.some((line) => !line.includes('targets=') && /async_wait\(wait_ms=0\)/.test(line)),
    'spillOverflow 超限 id：落 .noTarget（出路完整、无截断调用串）');
});

hostTest('NI-1b：deferredNotice 渲染点分档——短 id 定向、44 字符 id 落 .noTarget、超长 id 落聚合形（修前红＝截断）', async () => {
  const deferredNoticeLine = async (jobId) => {
    const rig = sRig({ budget: 10 }); // 忙路径：完成消息逐条 inject
    // 首作业耗尽批预算（25 字符截为 10）→ 第二作业非空正文整条延后 → 逐条说明。
    await rig.readyJob(`${jobId}-p`, 'x'.repeat(25));
    await rig.readyJob(jobId, 'y');
    assert.ok(rig.calls.inject.length >= 2, '前置：延后说明已投递');
    // 最后一条说明 send 即该作业的 deferredNotice 渲染。
    const notice = rig.calls.inject[rig.calls.inject.length - 1];
    return textOf(notice);
  };
  // 短 id（20）：en 定向 184 ≤200——定向示例完整。
  const shortLine = await deferredNoticeLine('n1b' + 'a'.repeat(17));
  assert.ok(shortLine.length <= 200, '短 id：整行 ≤200');
  assert.ok(/async_wait\(targets=\[\{kind:"job", id:"n1b/.test(shortLine), '短 id：定向示例在场');
  // 中长 id（44）：en 定向 208 >200 → .noTarget（194 ≤200）。
  const midLine = await deferredNoticeLine('n1b' + 'b'.repeat(41));
  assert.ok(midLine.length <= 200, '中长 id：整行 ≤200');
  assert.ok(!midLine.includes('targets='), '中长 id：无被截断的定向调用串（落 .noTarget）');
  assert.ok(midLine.includes('async_wait(wait_ms=0)'), '中长 id：完整可执行出路在场');
  assert.ok(midLine.includes('n1b'), '中长 id：行内点名该作业');
  // 超长 id（200）：noTarget 350 >200 → 聚合形（{count:1} 插值；en 实测 181
  // ≤200 直接存活；zh 113 同）——不含 id、出路不带 targets。
  const longLine = await deferredNoticeLine('n1b' + 'c'.repeat(197));
  assert.ok(longLine.length <= 200 && !longLine.includes('c'.repeat(50)), '超长 id：落聚合形（不内嵌 id）');
  assert.ok(/1 more settled job\(s\)|另有 1 个已结算作业/.test(longLine), '超长 id：聚合形 {count:1}');
  assert.ok(!longLine.includes('targets='), '超长 id：无截断调用串');
});

// ── RN-E（WAIT-NOTE-ID-01 残余／WAIT-NOTE-ESCAPE-01，两线同步）：
// 说明键死路承诺缺席、job_list 出路在场；id 位 JSON 转义 ───────────────────
// 两类死路：①「编号见（其）状态行／id in its status line」（clampNote 200 档可
// 裁短编号，恰是该档触发场景）；②「不带 targets 零等待（先）取回状态」（
// readFailedNoted 按次一次性、已装配条目在无目标收集中被跳过）。统一可靠出路＝
// job_list 取完整编号→定向 async_wait；延后键的「无 targets 一并领取」为真实
// 承诺、保留在场。旧「（非空）／(not empty)」措辞同步缺席。转义（ESCAPE-01）：
// 含双引号／反斜杠的合法 ID 内嵌调用示例仍为有效调用串（id 位 JSON 编码形态），
// 点名续取类键与子代理标识同规则，自然语言位按宿主原文。
hostTest('RN-E（022）：说明键不指认状态行为编号来源、不承诺无目标零等待取回状态；job_list 出路在场；id 位 JSON 转义', async () => {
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
    assert.match(t(lang, 'delivery.deferredNotice.noTarget', { jobId: 'job-rn-e' }), /async_wait\(wait_ms=0\)|不带 targets|no targets/,
      `${lang} 延后 noTarget：一并领取真实出路保留`);
  }
  // 转义腿（WAIT-NOTE-ESCAPE-01）。
  const escId = 'a"b\\c'; // 双引号＋反斜杠（宿主允许非空 jobKind 含两者）
  const rfEsc = entryNoteLines({ readFailed: true, jobId: escId }, 'en')[0];
  assert.ok(rfEsc.includes('id:"a\\"b\\\\c"'), 'en：读失败定向示例 id 位为 JSON 编码（引号／反斜杠转义在场）');
  assert.ok(!rfEsc.includes('id:"a"b\\c"'), 'en：未转义形态缺席（修前红＝无效调用串）');
  const waitAgain = t('zh', 'note.waitAgain', { jobId: escId, waitedMs: 5, maxWaitMs: 600000 });
  assert.ok(waitAgain.includes('id:"a\\"b\\\\c"'), 'zh：点名续取类键（note.waitAgain）同规则转义');
  const agentStarted = t('en', 'note.agentStarted', { agentId: 'x"y', defaultWaitMs: 60000 });
  assert.ok(agentStarted.includes('id:"x\\"y"'), 'en：子代理标识同规则（{agentIdEsc}）');
  const partialPending = t('zh', 'wait.partialPending', { jobId: escId, chars: 30 });
  assert.ok(partialPending.includes('id:"a\\"b\\\\c"'), 'zh：外来续段键——示例位转义');
  assert.ok(partialPending.includes(escId), 'zh：自然语言位按宿主原文（不转义）');
});

// ── PRESTEP-CHAIN-01（F01／CORE-B-01：agent/pre-step 步骤准入 waterfall 的
// 中间件续接契约）────────────────────────────────────────────────────────

/** PRESTEP-CHAIN 装置的载荷公共步：与宿主 agent-loop 的真实分派同形。 */
function preStepPayload(owner, turn, step) {
  return {
    agent: { id: owner }, messages: [], turn, step,
    signal: new AbortController().signal, modelSelection: {}
  };
}

hostTest('PRESTEP-CHAIN-01a：黑盒直调 waterfall——续接恰一次、下游决定原样转达（首步无账目／后续步复位两腿＋拒绝／改写／错误转达；修前红＝续接 0 次、返回 undefined）', async () => {
  // 宿主以 waterfall 模式分派 agent/pre-step（rc.1 dsh-agent-loop 的
  // preStep：waterfall("agent/pre-step", {messages, ...position, signal,
  // modelSelection}, 内置续接)）——监听器签名 (payload, next)，不调用 next
  // 即否决链条其余部分（包括内置行为）。本包监听器只是输入代记账的附随职责
  // （§2.6 PRESTEP-CHAIN-01）：无条件续接、完整返回下游决定；记账复位不改变
  // 准入结果，复位自身异常不外抛进 waterfall。装置＝真实 Cordis Context 黑盒
  // 直调（E2 探针同形，锚自含于本套件），不借本包内部状态构造断言前提。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    // 首步腿：主体尚无账目（subjects 无该 owner）——空记账只是无复位动作，
    // 不是短路理由。
    const owner = `pc-owner-${rcSuffix()}`;
    let continuation = 0;
    const enterDecision = { kind: 'enter', messages: [] };
    const firstStep = await ctx.waterfall('agent/pre-step', preStepPayload(owner, 1, 1),
      async () => { continuation += 1; return enterDecision; });
    assert.equal(continuation, 1, '首步腿：续接恰一次（修前红＝0）');
    assert.strictEqual(firstStep, enterDecision,
      '首步腿：返回值为下游决定原对象（修前红＝undefined）');
    // 下游拒绝与改写同样原样转达：监听器不吞、不替换、不自行构造决定。
    const rejectDecision = { kind: 'reject', reason: 'blocked-by-test' };
    const rejected = await ctx.waterfall('agent/pre-step', preStepPayload(owner, 1, 2),
      async () => rejectDecision);
    assert.strictEqual(rejected, rejectDecision, '下游拒绝原样转达（修前红＝undefined）');
    const rewritten = await ctx.waterfall('agent/pre-step', preStepPayload(owner, 1, 3),
      async () => ({ kind: 'enter', messages: [{ id: 'rewritten' }] }));
    assert.ok(rewritten?.kind === 'enter' && rewritten?.messages?.[0]?.id === 'rewritten',
      '下游改写消息原样转达（修前红＝undefined）');
    // 下游错误原样上抛：不吞错（同一错误对象穿透）。
    const downstreamError = new Error('pc-downstream-rejected');
    await assert.rejects(
      () => ctx.waterfall('agent/pre-step', preStepPayload(owner, 1, 4),
        async () => { throw downstreamError; }),
      (error) => error === downstreamError,
      '下游错误原样上抛（修前红＝undefined 吞掉下游错误）');
    // 后续步腿：主体有账目、代内已交付 > 0——spent 复位为 0 且续接仍恰一次、
    // 返回值仍为下游决定（记账不改变准入结果）。
    seedTerminalJob(ctx, owner, 'pc-job-a', { maxResultChars: 400, agentLang: 'en' }, 'g'.repeat(400));
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['pc-job-a'] });
    assert.ok(first.delivered.length === 1 && first.delivered[0].jobId === 'pc-job-a',
      '前置：首装 400 入账');
    const subject = ledger.subjects.get(owner);
    assert.equal(subject.generation.spent, 400, '前置：代内已交付 400');
    subject.batch = null; // 关批（领取事件在生产中承担；装置内直达置空）
    let laterContinuation = 0;
    const laterDecision = { kind: 'enter', messages: [] };
    const nextStep = await ctx.waterfall('agent/pre-step', preStepPayload(owner, 2, 1),
      async () => { laterContinuation += 1; return laterDecision; });
    assert.equal(laterContinuation, 1, '后续步腿：续接恰一次（修前红＝0）');
    assert.strictEqual(nextStep, laterDecision, '后续步腿：返回值为下游决定原对象');
    assert.equal(subject.generation.spent, 0, '后续步腿：输入代记账复位为 0');
  } finally {
    ledger.disposeRow(ctx);
  }
});

agentEventsTest('PRESTEP-CHAIN-01b：载体路径腿——经行 ctx 注册的监听器由 agent 作用域载体分派（agentEvents 真实路径）同款断言（修前红＝续接 0 次、返回 undefined）', async () => {
  // 宿主真实分派路径：dsh-agent 的 agentEvents(ctx, agent) 把主体 agent 融合
  // 进载荷并经 scopeTarget 作用域载体（Context.filter 过滤的 thisArg）分派
  // waterfall——行 ctx 注册的未打标签监听器照常收到 (payload, next)。直调腿
  // 绿不能证明载体路径不截断（过滤层在直调中不执行），故单独锚定。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `pc-carrier-${rcSuffix()}`;
    const dispatch = agentEvents(ctx, { id: owner, status: 'running' });
    // 首步腿：主体尚无账目。
    let continuation = 0;
    const enterDecision = { kind: 'enter', messages: [] };
    const firstStep = await dispatch.waterfall('agent/pre-step', {
      messages: [], turn: 1, step: 1,
      signal: new AbortController().signal, modelSelection: {}
    }, async () => { continuation += 1; return enterDecision; });
    assert.equal(continuation, 1, '载体腿／首步：续接恰一次（修前红＝0）');
    assert.strictEqual(firstStep, enterDecision,
      '载体腿／首步：返回值为下游决定原对象（修前红＝undefined）');
    // 后续步腿：有账目、spent > 0——复位且续接一次。
    seedTerminalJob(ctx, owner, 'pc-carrier-job', { maxResultChars: 300, agentLang: 'en' }, 'k'.repeat(300));
    const first = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', triggerJobIds: ['pc-carrier-job'] });
    assert.ok(first.delivered.length === 1, '前置：首装入账');
    const subject = ledger.subjects.get(owner);
    assert.equal(subject.generation.spent, 300, '前置：代内已交付 300');
    subject.batch = null;
    let laterContinuation = 0;
    const laterDecision = { kind: 'enter', messages: [] };
    const nextStep = await dispatch.waterfall('agent/pre-step', {
      messages: [], turn: 1, step: 2,
      signal: new AbortController().signal, modelSelection: {}
    }, async () => { laterContinuation += 1; return laterDecision; });
    assert.equal(laterContinuation, 1, '载体腿／后续步：续接恰一次（修前红＝0）');
    assert.strictEqual(nextStep, laterDecision, '载体腿／后续步：返回值为下游决定原对象');
    assert.equal(subject.generation.spent, 0, '载体腿／后续步：输入代记账复位为 0');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-AA：迟到回滚身份校验——流已前进不动游标只丢自身记录；流已移除零操作（修前红）', async () => {
  // §2.6「回退以推进凭据与流前缀一致为前提」：undoClaim 的恢复回滚先验身份——
  // 凭据份额序＝当前流份额序且其后无新推进才回退游标；流已在新份额上（迟到
  // 凭据）只丢弃该凭据自身的推进记录、不动游标（已按可能重复警示交回的内容
  // 不回退重取，避免旧份额的迟到回滚把新流重置到已发位置、从新份额头部重发）；
  // 流已移除（份额序不复用）零操作——不重建流、不复活旧序号。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-aa-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 1000, agentLang: 'en' }, 'rc-aa-job', owner);
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    // 腿 ① 流已前进（份额 2 在服务中）：份额 1 的凭据迟到。
    subject.recoveries.set('rc-aa-job', [
      { ord: 1, text: 'a'.repeat(400), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: true, via: 'wait' },
      { ord: 2, text: 'b'.repeat(500), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rc-aa-job', 2);
    subject.recoveryStreams.set('rc-aa-job', {
      ord: 2, offset: 250,
      advances: [
        { ord: 1, from: 0, to: 400, signal: null },
        { ord: 2, from: 0, to: 250, signal: null }
      ]
    });
    ledger.undoClaim(owner, [{ recovery: true, jobId: 'rc-aa-job', recoveryOrd: 1, recoveryFrom: 0 }]);
    const stream = subject.recoveryStreams.get('rc-aa-job');
    assert.ok(stream !== undefined && stream.ord === 2 && stream.offset === 250,
      '腿 ① 迟到凭据不动游标：仍在份额 2、偏移 250（修前：重置回份额 1 起点＝红）');
    assert.deepEqual(stream.advances.map((adv) => adv.ord), [2],
      '腿 ① 只丢弃该凭据自身的推进记录（份额 1 的记录出册、份额 2 的保留）');
    // 腿 ① 行为面：下一次恢复装配自份额 2 游标续取——不从份额 2 头部重发。
    assert.equal(ledger.stageRecovery('rc-aa-job', owner)?.tier, 1, '腿 ① 前置：份额 2 可恢复');
    const item = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(item !== undefined && item.text === 'b'.repeat(250),
      '腿 ① 续取自游标 250（份额 2 的后半）——不重置到头部重发前 250（修前红）');
    assert.ok(item.recoveryHead.includes(t('en', 'delivery.recoveryPosition', {
      index: 2, from: 251, to: 500, state: t('en', 'delivery.recoveryDone')
    })), '腿 ① 位置行区间＝251–500（续取而非重发）');
    // 腿 ② 流已移除（份额清空后的流校正）：凭据零操作——不重建流、不复活序号。
    subject.recoveries.set('rc-aa-job', [
      { ord: 3, text: 'c'.repeat(100), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoveryStreams.delete('rc-aa-job');
    ledger.undoClaim(owner, [
      { recovery: true, jobId: 'rc-aa-job', recoveryOrd: 1, recoveryFrom: 0 },
      { recovery: true, jobId: 'rc-aa-job', recoveryOrd: 2, recoveryFrom: 250 }
    ]);
    assert.equal(subject.recoveryStreams.get('rc-aa-job'), undefined,
      '腿 ② 流已移除：零操作（不重建流、不复活旧序号——修前：重建 {ord:1}＝红）');
    // 关批再取（腿 ① 批已装过恢复条目：recoveryAssembled 在批上，同批不再装）。
    subject.batch = null;
    subject.generation.spent = 0; // 装置内手工重置代（领取＝下一次模型输入）
    assert.equal(ledger.stageRecovery('rc-aa-job', owner)?.tier, 1, '腿 ② 份额 3 照常可恢复');
    const fresh = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(fresh !== undefined && fresh.text === 'c'.repeat(100),
      '腿 ② 新份额自位置 0 交齐（序号语义不受旧凭据影响）');
    assert.ok(fresh.recoveryHead.includes('portion 3'), '腿 ② 位置行按新份额序号 3');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-AB：合法回滚对照——凭据与流前缀一致才回退；同份额更后推进＝迟到（修前红）', async () => {
  // RC-AA 的对照锚：身份校验放行的形态照常回退（回滚能力未被身份校验误伤）；
  // 同一份额上存在更后推进（装配后流已越过凭据区间）时按迟到分档——不回退。
  // 凭据与推进记录按现行形态携带装配实例（CORE-LEG-B-01：三重身份＝份额序＋
  // 装配实例＋发放时游标位置）；无实例标识的旧凭据走保守腿（RC-AI 保守锚）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-ab-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 1000, agentLang: 'en' }, 'rc-ab-job', owner);
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    subject.recoveries.set('rc-ab-job', [
      { ord: 1, text: 'a'.repeat(400), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: true, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rc-ab-job', 1);
    // ① 合法回滚：凭据实例是流前缀尾部、流游标停在发放位置 → 游标回退、记录清。
    subject.recoveryStreams.set('rc-ab-job', {
      ord: 1, offset: 400, advances: [{ ord: 1, from: 0, to: 400, signal: null, inst: 1 }]
    });
    ledger.undoClaim(owner, [{
      recovery: true, jobId: 'rc-ab-job', recoveryOrd: 1, recoveryFrom: 0,
      recoveryInst: 1, recoveryOffset: 400
    }]);
    const rolled = subject.recoveryStreams.get('rc-ab-job');
    assert.ok(rolled !== undefined && rolled.ord === 1 && rolled.offset === 0,
      '① 合法回滚：游标回退到装配前（份额 1、偏移 0）');
    assert.equal(rolled.advances.length, 0, '① 回退点之后的推进记录清空');
    // ② 同份额更后推进：凭据 from=0（实例 1）但流已推进到 400→480——凭据实例
    //    不再是流前缀尾部，按迟到分档：只丢自身记录、游标不动。
    subject.recoveryStreams.set('rc-ab-job', {
      ord: 1, offset: 480,
      advances: [
        { ord: 1, from: 0, to: 400, signal: null, inst: 1 },
        { ord: 1, from: 400, to: 480, signal: null, inst: 2 }
      ]
    });
    ledger.undoClaim(owner, [{
      recovery: true, jobId: 'rc-ab-job', recoveryOrd: 1, recoveryFrom: 0,
      recoveryInst: 1, recoveryOffset: 400
    }]);
    const late = subject.recoveryStreams.get('rc-ab-job');
    assert.ok(late !== undefined && late.ord === 1 && late.offset === 480,
      '② 同份额更后推进＝迟到：游标不动（仍在偏移 480）');
    assert.deepEqual(late.advances.map((adv) => adv.from), [400],
      '② 只丢弃凭据自身记录（from 0 的出册、from 400 的保留）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

// ── RC-AI（CORE-LEG-B-01：恢复回滚的装配实例三重身份——同区间重装形态下
// 「份额序＋份额内区间」两重身份失效，装配实例标识补齐区分）──────────────

hostTest('RC-AI-1：同区间重装后旧凭据二次回滚——游标不回退、新装配的推进记录保留、下一片自流当前位置续取（修前红）', async () => {
  // §2.6 三重身份：份额 P 的装配合法回滚后，同区间再次装配（新装配的凭据区
  // 间与 P 相同、起点恰为 P 的回滚起点），P 的迟到第二次回滚凭据与流位置一
  // 致、其后没有「区间更靠后」的新推进可判迟到——修前两重身份核对会再次回
  // 退游标、下一片重发已交付前缀。装配实例单调递增（跨份额、不随份额清理复
  // 位）补齐区分：旧凭据的实例不再是流前缀尾部 → 迟到，只作废自身推进记录
  // （已随首次回滚出册），游标不动。装置走真实装配链（stageRecovery＋
  // collectBatch 两轮装配＋undoClaim 三次递交）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-ai1-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 250, agentLang: 'en' }, 'rc-ai1-job', owner);
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    subject.recoveries.set('rc-ai1-job', [
      { ord: 1, text: 'a'.repeat(400), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rc-ai1-job', 1);
    // 第一轮装配 [0,250)（批剩余 250），凭据取真实装配条目上的三重身份字段。
    assert.equal(ledger.stageRecovery('rc-ai1-job', owner)?.tier, 1, '前置：份额可恢复');
    const firstAssembled = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(firstAssembled !== undefined && firstAssembled.chars === 250, '前置：首轮装配 [0,250)');
    const firstCredential = {
      recovery: true, jobId: 'rc-ai1-job',
      recoveryOrd: firstAssembled.recoveryOrd,
      recoveryFrom: firstAssembled.recoveryFrom,
      ...(firstAssembled.recoveryInst === undefined ? {} : { recoveryInst: firstAssembled.recoveryInst }),
      ...(firstAssembled.recoveryOffset === undefined ? {} : { recoveryOffset: firstAssembled.recoveryOffset })
    };
    // 首次回滚合法（凭据实例是流前缀尾部）：游标回 0、推进记录清空。
    ledger.undoClaim(owner, [firstCredential]);
    const rolled = subject.recoveryStreams.get('rc-ai1-job');
    assert.ok(rolled !== undefined && rolled.ord === 1 && rolled.offset === 0 && rolled.advances.length === 0,
      '前置：首次回滚合法（游标回退到装配前）');
    // 同区间重装：关批＋重置代（装置内手工重置，等价下一回合领取）后再次装配
    // ——新装配的凭据区间同为 [0,250)。
    subject.batch = null;
    subject.generation.spent = 0;
    assert.equal(ledger.stageRecovery('rc-ai1-job', owner)?.tier, 1, '前置：同区间重装可恢复');
    const reAssembled = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(reAssembled !== undefined && reAssembled.chars === 250, '前置：同区间重装 [0,250)');
    // 旧凭据的迟到第二次回滚（调用方持有的首轮凭据重复递交）：游标不回退、
    // 新装配的推进记录保留（修前：两重身份与流位置一致 → 回退 0 → 下一片重
    // 发已交付前 250）。
    ledger.undoClaim(owner, [firstCredential]);
    const stream = subject.recoveryStreams.get('rc-ai1-job');
    assert.ok(stream !== undefined && stream.ord === 1 && stream.offset === 250,
      '迟到二次回滚不动游标（仍在偏移 250——修前红＝回退 0）');
    assert.equal(stream.advances.length, 1,
      '新装配的推进记录保留（旧凭据自身记录已随首次回滚出册）');
    // 下一片自流当前位置续取：[250,400)（150 字符），不重发已交付前缀。
    subject.batch = null;
    subject.generation.spent = 0;
    assert.equal(ledger.stageRecovery('rc-ai1-job', owner)?.tier, 1, '续取可恢复');
    const next = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(next !== undefined && next.text === 'a'.repeat(150),
      '下一片自 250 续取至份额尾（150 字符——修前红＝自 0 重发 250）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-AI-2：迟到凭据按装配实例只作废自身推进记录——回合收尾中止复检不得再按其信号定案', async () => {
  // 三重身份任一不符＝迟到：按装配实例定位，只作废该次装配自身的推进记录，
  // 其余装配的推进记录与游标不动。被作废记录的中止信号不得再驱动回合收尾的
  // 回退定案——若收尾仍按其信号回退，游标会退回已按迟到分档交回的内容。
  // 装置：同一份额两轮装配（首轮信号装配后置中止），份额标记 returned 绕开
  // 收尾确认环、由推进定案环单独定案——作废在场时按未中止的后续推进定案
  // （份额清除＋确认＋流移除），对照＝作废缺席时中止信号驱动回退（份额滞留、
  // 游标退回）。生产凭据携带装配实例（三重身份字段按现行形状取真实装配条目）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  ledger.attachClaimedListener(ctx);
  try {
    const owner = `rc-ai2-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 250, agentLang: 'en' }, 'rc-ai2-job', owner);
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    subject.recoveries.set('rc-ai2-job', [
      { ord: 1, text: 'b'.repeat(400), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: true, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rc-ai2-job', 1);
    // 第一轮装配 [0,250)（批剩余 250）：装配调用携带尚未中止的信号，装配完成
    // 后置中止——推进记录上的信号即「装配后取消」，收尾复检本会按它回退。
    assert.equal(ledger.stageRecovery('rc-ai2-job', owner)?.tier, 1, '前置：份额可恢复');
    const cancelLater = new AbortController();
    const firstAssembled = ledger.collectBatch(
      owner, { consumeRecovery: true, lang: 'en', carrierSignal: cancelLater.signal }
    ).delivered.find((one) => one.recovery === true);
    assert.ok(firstAssembled !== undefined && firstAssembled.chars === 250,
      '前置：首轮装配 [0,250)');
    cancelLater.abort();
    let stream = subject.recoveryStreams.get('rc-ai2-job');
    assert.ok(stream?.advances?.[0]?.signal?.aborted === true,
      '前置：首轮推进记录携带已中止信号');
    // 第二轮装配 [250,400)（续段、未中止）：旧凭据由此不再是流前缀尾部。
    subject.batch = null;
    subject.generation.spent = 0;
    assert.equal(ledger.stageRecovery('rc-ai2-job', owner)?.tier, 1, '前置：续段可恢复');
    const second = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(second !== undefined && second.chars === 150, '前置：续段装配 [250,400)');
    // 旧凭据迟到递交：按实例只作废自身推进记录——游标不动、续段推进保留。
    ledger.undoClaim(owner, [{
      recovery: true, jobId: 'rc-ai2-job',
      recoveryOrd: firstAssembled.recoveryOrd,
      recoveryFrom: firstAssembled.recoveryFrom,
      ...(firstAssembled.recoveryInst === undefined ? {} : { recoveryInst: firstAssembled.recoveryInst }),
      ...(firstAssembled.recoveryOffset === undefined ? {} : { recoveryOffset: firstAssembled.recoveryOffset })
    }]);
    stream = subject.recoveryStreams.get('rc-ai2-job');
    assert.ok(stream !== undefined && stream.ord === 1 && stream.offset === 400,
      '迟到凭据不动游标（仍在偏移 400）');
    assert.deepEqual(stream.advances.map((adv) => adv.from), [250],
      '迟到凭据只作废自身推进记录（中止的首轮记录出册、续段推进保留）');
    // 回合收尾：被作废记录的中止信号不得再驱动回退定案——在册的续段推进未
    // 中止且服务到末尾，按定案清除份额并置作业确认标记（对照＝作废缺席时
    // 中止信号驱动回退：份额滞留在册、游标退回 0、不置确认）。
    ctx.emit('agent/turn-stopping', { agent: { id: owner } });
    assert.equal(subject.recoveries.get('rc-ai2-job'), undefined,
      '收尾按在册信号定案：份额清除（被作废的中止记录不参与定案）');
    assert.equal(ledger.jobs.get('rc-ai2-job')?.confirmedAt !== undefined, true, '作业置恢复确认标记');
    assert.equal(subject.recoveryStreams.get('rc-ai2-job'), undefined, '流随定案移除（不回退滞留）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-AI-3：合法回滚对照——携带实例的现行有效凭据正常回退（RC-AB 判据不回归）', async () => {
  // RC-AB ① 同判据的真实装配形态：凭据实例是流前缀尾部、流游标停在发放位
  // 置 → 整体回退合法（游标回装配前、回退点之后的推进记录清空），三重身份
  // 核对不误伤现行有效凭据；回退后同区间续取自回退点起。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-ai3-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 300, agentLang: 'en' }, 'rc-ai3-job', owner);
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    subject.recoveries.set('rc-ai3-job', [
      { ord: 1, text: 'd'.repeat(500), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rc-ai3-job', 1);
    assert.equal(ledger.stageRecovery('rc-ai3-job', owner)?.tier, 1, '前置：份额可恢复');
    const assembled = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(assembled !== undefined && assembled.chars === 300, '前置：装配 [0,300)');
    const credential = {
      recovery: true, jobId: 'rc-ai3-job',
      recoveryOrd: assembled.recoveryOrd,
      recoveryFrom: assembled.recoveryFrom,
      ...(assembled.recoveryInst === undefined ? {} : { recoveryInst: assembled.recoveryInst }),
      ...(assembled.recoveryOffset === undefined ? {} : { recoveryOffset: assembled.recoveryOffset })
    };
    ledger.undoClaim(owner, [credential]);
    const rolled = subject.recoveryStreams.get('rc-ai3-job');
    assert.ok(rolled !== undefined && rolled.ord === 1 && rolled.offset === 0,
      '合法回滚：游标回退到装配前（份额 1、偏移 0）');
    assert.equal(rolled.advances.length, 0, '回退点之后的推进记录清空');
    // 回退后续取自回退点起（0），整段重取。
    subject.batch = null;
    subject.generation.spent = 0;
    assert.equal(ledger.stageRecovery('rc-ai3-job', owner)?.tier, 1, '回退后可恢复');
    const again = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(again !== undefined && again.text === 'd'.repeat(300),
      '续取自回退点 0 重取整段（合法回滚的重取语义不变）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-AI 保守腿：无实例标识旧凭据（热更边界）按份额序与区间作废自身记录、不回退游标（修前红）', async () => {
  // 计数器引入前的在册凭据（热更边界）没有装配实例可核对——保守处理：按份
  // 额序与区间定位作废自身推进记录，不回退游标（回退需要三重身份证实，缺实
  // 例时无法证实；宁可保留已交回内容不重取）。修前红＝两重身份一致即回退
  // （RC-AB ① 的旧形态对无实例凭据也回退 0）。装置：流推进记录按热更边界形
  // 态手工构造（无 inst），凭据不带实例字段。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-aic-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 1000, agentLang: 'en' }, 'rc-aic-job', owner);
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    subject.recoveries.set('rc-aic-job', [
      { ord: 1, text: 'e'.repeat(400), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rc-aic-job', 1);
    // 热更边界形态：推进记录与凭据都无实例标识（计数器引入前在册）。
    subject.recoveryStreams.set('rc-aic-job', {
      ord: 1, offset: 400, advances: [{ ord: 1, from: 0, to: 400, signal: null }]
    });
    ledger.undoClaim(owner, [{ recovery: true, jobId: 'rc-aic-job', recoveryOrd: 1, recoveryFrom: 0 }]);
    const stream = subject.recoveryStreams.get('rc-aic-job');
    assert.ok(stream !== undefined && stream.ord === 1 && stream.offset === 400,
      '无实例凭据不回退游标（仍在偏移 400——修前红＝回退 0）');
    assert.equal(stream.advances.length, 0, '按份额序与区间作废自身推进记录');
    // 行为面：续取自游标 400 起——份额取尽，按流取尽待定案档（不重发前缀）。
    assert.equal(ledger.stageRecovery('rc-aic-job', owner)?.tier, 1,
      '流取尽待定案（第 1 档 drained——份额在册、服务到末尾）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('RC-AC：运行中份额过期＝第 3 档如实说明缺失——与交付事实解耦、不伪造终态（修前红）', async () => {
  // §2.6 恢复出口第 3 档解耦：丢失清单非空即如实说明缺失——运行中作业（无整体
  // 交付事实）同样进第 3 档：报当前状态（仍在运行）＋已过期份额序号＋留存线索
  // （如有），不伪造终态、不伪称已送达；零等待出口 note 给运行中缺失说明
  // （wait.recoveryRunningLost）。装置＝真 rig（注册表行保持 running）＋账面
  // 直达份额过期（RC-HDUP-NT 同款）。
  const rig = await buildRig('rc-ac', []);
  try {
    const owner = rig.parent.id;
    let finishJob;
    const jobDone = new Promise((resolve) => { finishJob = resolve; });
    const jobId = rig.ctx.jobs.start({
      kind: 'at-rc-ac', label: 'RC-AC running lost', owner,
      run() {
        return {
          cancel() { finishJob({ status: 'completed', detail: 'cancelled' }); },
          done: jobDone
        };
      }
    });
    // 账面：运行中条目＋份额登记（via wait、未确认），缓冲空（无未交付内容——
    // 续取优先不适用，恢复出口按份额判档）。
    ledger.noteJobStarted(rig.ctx, { maxResultChars: 400, agentLang: 'en' }, jobId, owner);
    const entry = ledger.jobs.get(jobId);
    entry.terminal = null;
    entry.buffer = '';
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    subject.recoveries.set(jobId, [
      { ord: 1, text: 'ac'.repeat(100), partial: false, terminal: null, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoverySeqs.set(jobId, 1);
    // 份额过期（假时钟）：丢失清单记序号 1、份额清空。
    const realClock = ledger.now;
    let fake = realClock();
    ledger.now = () => fake;
    try {
      fake += 31 * 60 * 1000;
      const staged = ledger.stageRecovery(jobId, owner);
      assert.deepEqual(staged, { tier: 3, terminal: null, spillPaths: [], lost: [1] },
        '运行中丢失份额＝第 3 档：terminal 如实为 null（仍在运行）、lost 逐号（修前：无交付事实即 null＝红）');
      // 零等待点名（等待载体）：note 给运行中缺失说明＋序号清单。
      ledger.subjects.get(owner).batch = null;
      ledger.subjects.get(owner).generation.spent = 0; // 装置内手工重置代（点名＝下一次模型输入）
      const answered = await rig.waiter.execute(
        { wait_ms: 0, targets: [{ kind: 'job', id: jobId }] }, rig.exec()
      );
      const note = String(answered.note ?? '');
      assert.ok(note.includes(t('en', 'wait.recoveryRunningLost', { jobId })),
        '运行中缺失说明在场（wait.recoveryRunningLost——仍在运行＋份额过期不再保留）');
      assert.ok(note.includes(t('en', 'wait.recoveryPortionsLost', { ords: '1' })),
        '缺失份额序号逐条列出（wait.recoveryPortionsLost）');
      assert.equal(String(answered.output ?? ''), '', '不伪造正文');
      assert.notEqual(note.includes(t('en', 'wait.recoveryExpired', { jobId })), true,
        '不误用已交付形态的过期文案（运行中无终态事实可援引）');
    } finally {
      ledger.now = realClock;
    }
    finishJob({ status: 'completed', detail: 'done' });
  } finally {
    await rig.dispose();
  }
});

hostTest('RC-AD：运行中丢失份额后——后续增量照常装配，丢失清单不阻断增量游标（修前红）', async () => {
  // §2.6 第 3 档解耦的推论：已知缺失（丢失清单）与增量交付互不干扰——份额
  // 过期只说明该份额不可恢复，后续新增量照常经正常批次路径装配前进；有未交付
  // 内容时恢复请求按续取优先（null），不重发过期份额、不因丢失清单阻断。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rc-ad-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 400, agentLang: 'en' }, 'rc-ad-job', owner);
    const entry = ledger.jobs.get('rc-ad-job');
    entry.terminal = null;
    entry.buffer = '';
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    subject.recoveries.set('rc-ad-job', [
      { ord: 1, text: 'd'.repeat(200), partial: false, terminal: null, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rc-ad-job', 1);
    const realClock = ledger.now;
    let fake = realClock();
    ledger.now = () => fake;
    fake += 31 * 60 * 1000;
    assert.deepEqual(ledger.stageRecovery('rc-ad-job', owner), { tier: 3, terminal: null, spillPaths: [], lost: [1] },
      '前置：过期份额入丢失清单、按第 3 档说明');
    ledger.now = realClock;
    // 新增量到达（运行中作业继续产出）：正常批次路径装配前进。
    subject.batch = null;
    subject.generation.spent = 0; // 装置内手工重置代（增量装配＝下一次模型输入）
    entry.buffer = 'NEW-INCREMENT-AFTER-LOSS';
    const batch = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    const inc = batch.delivered.find((item) => item.jobId === 'rc-ad-job');
    assert.ok(inc !== undefined && inc.text === 'NEW-INCREMENT-AFTER-LOSS',
      '后续增量照常装配交付（丢失清单不阻断增量——修前按缺失短路＝红）');
    assert.equal(entry.buffer, '', '增量交付清缓冲（增量游标前进）');
    // 有未交付内容时恢复请求按续取优先；缓冲清空后再次过期清扫形态下，
    // 丢失清单保持记录（不因增量装配被清）且新份额登记照常。
    entry.buffer = 'SECOND-INCREMENT';
    assert.equal(ledger.stageRecovery('rc-ad-job', owner), null,
      '有未交付内容 → 续取优先（null），不重发过期份额');
    subject.batch = null;
    subject.generation.spent = 0;
    const batch2 = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en', includeRunning: true });
    assert.ok(batch2.delivered.some((item) => item.jobId === 'rc-ad-job' && item.text === 'SECOND-INCREMENT'),
      '第二笔增量同样照常装配');
    assert.deepEqual(subject.lostPortions.get('rc-ad-job'), [1],
      '丢失清单保持记录（不因后续增量被清——已知缺失仍可查）');
  } finally {
    ledger.disposeRow(ctx);
  }
});

hostTest('ZW-E：零等待清单失败形态同样恰一次——入口失败后出口对账不再补查（修前红）', async () => {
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

// ── 设计 §5.2 真实装置系列（T-FD-1／T-RC-1／T-MIX-1）───────────────────────

hostTest('T-FD-1 真实注册表：外来作业静默结算→保活链完成消息交付，一次性 result 只消费一次（设计 §5.2／§2.6）', async () => {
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
    // 定向零等待观察：存在证据入账（terminal 空）＋观察期保活链就位（运行中
    // 外来作业与自有作业同一条链——§2.6 均一保活；旧「零窗口交接」形态不再）。
    const observe = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: foreignId }] }, rig.exec()
    );
    assert.equal(observe.status, 'running', '前置：外来作业运行中');
    const observedOut = (observe.outputs ?? []).find((item) => item.job_id === foreignId);
    assert.ok(String(observedOut?.text ?? '').includes('T-FD-1-STDOUT'),
      '前置：ring 增量经运行中观察交付（消费式游标推进，恰一次）');
    // 静默结算（一次性 result 在注册表侧就位）→ 保活链醒（结算释放 wait 队列），
    // 读取结算正文并即时投完成消息——不再等下一次调用的对账发现。
    settleForeign({ status: 'completed', result: 'T-FD-1-FINAL' });
    await sleep(30);
    const sends = [...rig.followups, ...rig.injections];
    assert.equal(sends.length, 1, '无活等待：完成消息恰一条（发现路径不重复投）');
    const sentText = sends[0].content.map((part) => part.text).join('');
    assert.ok(sentText.includes('T-FD-1-FINAL'), '一次性 result 并入完成消息正文');
    assert.ok(!sentText.includes('T-FD-1-STDOUT'),
      '已消费的 ring 增量不重复出现（消费式游标恰一次）');
    // 后续无目标等待：条目已交付事实在册——不重复交付、不二次消费。
    const outcome = await rig.waiter.execute({ wait_ms: 900 }, rig.exec());
    const row = (outcome.delivered ?? []).find((item) => item.job_id === foreignId);
    assert.equal(row, undefined, '已交付条目不再随批出现（恰一次）');
    const out = (outcome.outputs ?? []).find((item) => item.job_id === foreignId);
    assert.equal(out, undefined, '等待载体同样不再携带（无重复）');
    assert.equal(rig.followups.length + rig.injections.length, 1, '消息总数保持恰一条');
    // 一次性通道只消费一次：注册表裸读不再有 result。
    const rawNext = rig.ctx.jobs.read(foreignId, rig.parent.id);
    assert.equal(rawNext.result, undefined, '一次性 result 已被链读取消费');
    assert.notEqual(ledger.jobs.get(foreignId)?.deliveredFact, null, '已交付事实在册');
  } finally {
    await rig.dispose();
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
    // rc.1 适配事实：turnBoundary 不再是会话投影——真 AgentLoop 只注册 inbox，
    // turn 边界读取迁移到 agents 服务的 turnBoundaryOf（rc.1 dsh-agent-loop
    // lib/index.js「agents.turnBoundaryOf(session)」；本装置 agents 为占位假件，
    // 服务方法不在装置面，按「投影无边界内容」锚定迁移事实。rc.5 注册表对
    // 缺席投影返回惰性空态（全 null 字段）而非 undefined——两形态都锚
    // 「无边界内容」，④段的 turn-stopping 事件时序断言不受影响——账本消费
    // 的是宿主事件而非投影。
    const boundary = root.sessionProjections.stateOf(session, 'turnBoundary');
    assert.ok(boundary === undefined
      || (boundary.openTurnStartSeq === null && boundary.lastStepBoundary === null),
      'rc.1 起 turnBoundary 不承载边界内容（迁移到 agents.turnBoundaryOf）');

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

      // ④ turn-stopping 时序断言：tool/result 持久提交**先于**回合收尾信号——
      // 真会话日志在事件发射前已含 tool/result（生产顺序＝先 append 后 emit，
      // rc.2 dsh-agent-loop lib/index.js L970/L984 与 L1000-1005 的程序序）。
      //（真实回执带 surfaceOp 标记——rc.2 dsh-agent-loop lib/index.js L984-986 同款
      // 第三参，dsh-session 对 surface-eligible 事件强制要求）。
      session.append('tool/result', { callId: 'trc1-call', output: 'trc1-ok' },
        { surfaceOp: 'append' });
      assert.ok(session.snapshotEvents().some((event) => event.type === 'tool/result'),
        '前置：tool/result 已持久提交（真会话日志在场）');
      root.emit('agent/turn-stopping',
        { agent: { id: 'trc1-hot' }, turn: 1, signal: new AbortController().signal });
      assert.equal(ledger.subjects.get('trc1-hot').recoveries.get(wfJobId), undefined,
        '回合收尾确认等待载体副本（真事件时序：tool/result 先在册）');
      assert.ok(ledger.jobs.get(wfJobId)?.confirmedAt !== null, '条目已确认');

      // ⑤ 完成消息载体（领取确认）：无活等待后 run1 结算 → inject 接受＝副本
      // 登记 → 完成消息插入真收件箱（append 同形）→ claim（纯删除 splice＋逐条
      // claimed emit，源码 L103-111 同形）→ 副本确认即清。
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
      assert.ok(ledger.jobs.get(msgJobId)?.confirmedAt !== null,
        '领取事件确认消息载体副本（真实领取时序）');
      assert.equal(ledger.subjects.get('trc1-hot').recoveries.get(msgJobId), undefined,
        '确认即清副本');

      // ⑥ 退回（取消待处理输入）：run2 结算 → 第二条完成消息（副本 #2）→
      // remove 语义＝outcome:'canceled' 的持久 splice＋逐条 discarded emit
      //（源码 L195-205 同形）→ 副本置 returned、保持未确认。
      rig.finisher(2);
      await sleep(150);
      assert.equal(rig.injections.length, 2, '前置：第二条完成消息接受');
      assert.equal(msgCopies().length, 1, '前置：第二份消息副本在册');
      const dropJobId = msgCopies()[0][0];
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
      for (const name of ['agent/inbox/claimed', 'agent/inbox/discarded', 'agent/pre-step', 'agent/turn-stopping']) {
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
    // 恢复：两作业各自显式零等待点名——第 1 档重发，互不干扰。
    rig.ctx.emit('agent/inbox/claimed', { agent: { id: rig.parent.id } }); // 关批（生产里隔一次领取）
    const recWf = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: handle.job_id }] }, rig.exec()
    );
    // 同批单恢复条目（§2.6）：第二份额的恢复经领取关批后进新批（生产里两次
    // 点名之间隔一次领取——与既有装置节奏一致）。
    rig.ctx.emit('agent/inbox/claimed', { agent: { id: rig.parent.id } });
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
    await ledger.releaseWait(hold, rig.parent.id);
    await sleep(50);
    assert.equal(rig.followups.length, 0, '让位终局复查无残留可投');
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

hostTest('PJ-3：无主公开运行作业零等待读得当前增量——读取凭据带主体（R-B2 修前红）', async () => {
  // §2.6 分账条（R-B2／W2）：零等待与等待路径对运行中作业的增量读取凭据携带
  // 调用主体——裸键只命中本包创建的主表条目，读不到无主公开作业的分册游标，
  // 主体有权访问的无主公开运行作业在零等待下读不到当前增量（修前红＝受控
  // 合法可见运行行仅报 running、读取零次）。等待路径（定向目标分支）凭据已
  // 带主体，本锚钉零等待调用点；对照腿＝同作业经主体分册读得增量（修前红时
  // 对照腿空正文）。
  let inc = 'PUB-INC-1';
  let readCount = 0;
  const rig = await buildRig('pj3', [], {
    jobsList: () => [{ id: 'pub-rb2', status: 'running' }],
    jobsRead: async () => { readCount += 1; return { chunks: [{ channel: 'stdout', text: inc }] }; }
  });
  try {
    const owner = rig.parent.id;
    // 首次零等待点名：RA-FOREIGN-DISCOVERY 对账把无主公开运行行按主体分册
    // 入账（运行中不预读正文——待领取增量此时未并入）。
    const first = await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id: 'pub-rb2' }] }, rig.exec());
    assert.equal(first.status, 'running', '前置：目标运行中');
    assert.notEqual(ledger.entryFor('pub-rb2', owner), undefined, '前置：无主公开行按主体分册入账');
    // 第二次零等待：受控 read 供给新增量——凭据带主体即命中分册游标、并入缓冲。
    inc = 'PUB-INC-2';
    readCount = 0;
    const second = await rig.waiter.execute({ wait_ms: 0, targets: [{ kind: 'job', id: 'pub-rb2' }] }, rig.exec());
    assert.equal(second.status, 'running', '目标仍运行中');
    assert.ok(readCount > 0, '增量读取发生（修前红：裸键不中分册、读取零次）');
    const entry = (second.outputs ?? []).find((item) => item.job_id === 'pub-rb2');
    assert.ok(entry !== undefined, '运行中增量条目在 outputs');
    assert.equal(entry.text, 'PUB-INC-2', '当前增量随零等待交付（修前红：仅报 running、增量缺席）');
    // 分册缓冲推进：已发增量不滞留（下一次零等待无新增量即空装配）。
    assert.equal(ledger.entryFor('pub-rb2', owner).buffer, '', '分册游标推进（已交付增量不重发）');
  } finally {
    await rig.dispose();
  }
});

// ── BD 系列（ACCEPT-FOREIGN-RESULT-022 正文去向三档判别，设计 §2.3）──────────
// 结算未经本包在册 waiter 观察（observedSettlement=false）、读取无可消费正文
//（空增量且无一次性 result——宿主结算预读已消费的形态）时，账本只读主体自身
// 待领取列表（nextStep）中的宿主完成通知定论：通知带正文＝arrived；只有
// job_output 引导（含截断形态）＝held；通知不在场＝unknown。结论随首个终态
// 条目载体呈现——三载体共用 entryNoteLines，首行取 delivery.body_* 对应键。
// 装置仿 PJ 系列的受控 ctx 形（读取层受控、判别输入 nextStep 受控）。

hostTest('BD-1：正文去向三档判别——nextStep 通知形态 arrived/held/unknown 定论，结论行随完成消息呈现', async () => {
  resetDeliveryLedger();
  const mkNotice = (text) => ({ content: [{ type: 'text', text }], source: { kind: 'tool-jobs' } });
  const cases = [
    {
      tag: 'arrived', jobId: 'job-bd-arr', expect: 'arrived',
      nextStep: [mkNotice('background job job-bd-arr finished [status: completed].\nOutput:\nPUBLIC-BODY-INLINE')]
    },
    {
      tag: 'held-plain', jobId: 'job-bd-held', expect: 'held',
      nextStep: [mkNotice('background job job-bd-held finished [status: completed]. Read its output with job_output.')]
    },
    {
      tag: 'held-truncated', jobId: 'job-bd-held2', expect: 'held',
      nextStep: [mkNotice('background job job-bd-held2 finished [status: completed] (output truncated).\nDone; job_output.')]
    },
    {
      tag: 'unknown', jobId: 'job-bd-unk', expect: 'unknown',
      // 待领取列表只有**他作业**的通知：本作业通知不在场 ⇒ 无法确认。
      nextStep: [mkNotice('background job job-bd-other finished [status: completed]. Read its output with job_output.')]
    }
  ];
  for (const c of cases) {
    resetDeliveryLedger();
    // 隐藏形态主体（HELD-RECOVER-01）：通道启用但本装置 ctx 无 tools 服务——
    // 解析不可用、如实保留 held／unknown 档（通道失败形态）。
    ledger.jobOutputHiddenFor = () => true;
    const OWNER = 'at-bd-owner';
    const calls = { inject: [], followup: [] };
    const agent = {
      id: OWNER,
      status: 'running',
      inject(message) { calls.inject.push(message); },
      followup(message) { calls.followup.push(message); },
      inbox: { nextStep: c.nextStep, nextTurn: [] }
    };
    const ctx = {
      emit() {},
      on: () => () => {},
      get: (name) => (name === 'agents'
        ? { get: (id) => (id === OWNER ? agent : undefined) }
        : undefined),
      jobs: {
        list: () => [{ id: c.jobId, status: 'completed', exitCode: 0 }],
        // 空正文＋无 result：宿主结算预读已消费、账本无从读回的形态。
        read: async () => ({ chunks: [] })
      }
    };
    const config = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
    ledger.noteJobStarted(ctx, config, c.jobId, OWNER);
    await ledger.readSettled(c.jobId, { status: 'completed', exitCode: 0 });
    const entry = ledger.jobs.get(c.jobId);
    assert.equal(entry.bodyDisposition, c.expect, `${c.tag}：判别结论＝${c.expect}`);
    // 结论行随完成消息载体呈现（entryNoteLines 首行＝delivery.body_* 对应键；
    // 必要说明不经 200 字符裁剪——HELD-RECOVER-01，长出路文案完整在场）。
    assert.equal(calls.inject.length, 1, `${c.tag}：空正文终态条目经完成消息投递（状态行载体）`);
    const expectedLine = t('en', `delivery.body_${c.expect}`, { jobId: c.jobId });
    assert.ok(textOf(calls.inject[0]).includes(expectedLine),
      `${c.tag}：结论行经 entryNoteLines 首行在场（delivery.body_${c.expect}）`);
  }
});

hostTest('BD-2：判别前置收窄——在册观察下的结算与有正文读取不置去向（不冒称）', async () => {
  resetDeliveryLedger();
  const bodyLinesAbsent = (notice, jobId) => ['arrived', 'held', 'held_native', 'unknown', 'unknown_native']
    .every((d) => !notice.includes(t('en', `delivery.body_${d}`, { jobId })));
  // ① 观察下结算（observed=true）：宿主 awaited 抑制成立，正文不可能被宿主
  // 通知层消费——即使 nextStep 有引导形通知、读取为空，也不进判别。
  {
    const OWNER = 'at-bd-obs';
    const calls = { inject: [], followup: [] };
    const agent = {
      id: OWNER,
      status: 'running',
      inject(message) { calls.inject.push(message); },
      followup(message) { calls.followup.push(message); },
      inbox: {
        nextStep: [{
          content: [{ type: 'text', text: 'background job job-bd-obs finished [status: completed]. Read its output with job_output.' }],
          source: { kind: 'tool-jobs' }
        }],
        nextTurn: []
      }
    };
    const ctx = {
      emit() {},
      on: () => () => {},
      get: (name) => (name === 'agents'
        ? { get: (id) => (id === OWNER ? agent : undefined) }
        : undefined),
      jobs: { list: () => [], read: async () => ({ chunks: [] }) }
    };
    const config = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
    ledger.noteJobStarted(ctx, config, 'job-bd-obs', OWNER);
    await ledger.readSettled('job-bd-obs', { status: 'completed', exitCode: 0 }, undefined, true);
    assert.equal(ledger.jobs.get('job-bd-obs').bodyDisposition, null,
      '观察下结算不进判别（suppress 成立——不冒称去向）');
    assert.equal(calls.inject.length, 1, '终态条目照常投递（状态行载体）');
    assert.ok(bodyLinesAbsent(textOf(calls.inject[0]), 'job-bd-obs'), '完成消息不带正文去向结论行');
  }
  // ② 读取有可消费正文：判别不触发（结论只属「无可消费正文」形态），正文
  // 照常进完成消息——nextStep 通知形态不影响有正文读取的交付。
  resetDeliveryLedger();
  {
    const OWNER = 'at-bd-body';
    const calls = { inject: [], followup: [] };
    const agent = {
      id: OWNER,
      status: 'running',
      inject(message) { calls.inject.push(message); },
      followup(message) { calls.followup.push(message); },
      inbox: {
        nextStep: [{
          content: [{ type: 'text', text: 'background job job-bd-body finished [status: completed]. Read its output with job_output.' }],
          source: { kind: 'tool-jobs' }
        }],
        nextTurn: []
      }
    };
    const ctx = {
      emit() {},
      on: () => () => {},
      get: (name) => (name === 'agents'
        ? { get: (id) => (id === OWNER ? agent : undefined) }
        : undefined),
      jobs: {
        list: () => [{ id: 'job-bd-body', status: 'completed', exitCode: 0 }],
        read: async () => ({ chunks: [{ channel: 'stdout', text: 'STILL-READABLE' }] })
      }
    };
    const config = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
    ledger.noteJobStarted(ctx, config, 'job-bd-body', OWNER);
    await ledger.readSettled('job-bd-body', { status: 'completed', exitCode: 0 });
    assert.equal(ledger.jobs.get('job-bd-body').bodyDisposition, null, '有正文读取不进判别');
    assert.equal(calls.inject.length, 1, '完成消息投递（前置）');
    assert.match(textOf(calls.inject[0]), /STILL-READABLE/, '正文照常进完成消息（不受通知形态影响）');
    assert.ok(bodyLinesAbsent(textOf(calls.inject[0]), 'job-bd-body'), '不带正文去向结论行');
  }
});

hostTest('BD-3：entryNoteLines 首行锚——各档结论用 delivery.body_* 对应键（en 档），无结论条目零注记行', async () => {
  resetDeliveryLedger();
  for (const d of ['arrived', 'held', 'held_native', 'unknown', 'unknown_native']) {
    const lines = entryNoteLines({ jobId: `job-bd-key-${d}`, bodyDisposition: d }, 'en');
    assert.equal(lines.length, 1, `${d}：该形态条目只有结论行（无 lossy／留存行与之并陈）`);
    // 必要说明完整在场（HELD-RECOVER-01）：不经 clampNote——held 档英文出路
    // 文案超 200 字符也完整呈现，不被说明裁剪截尾。
    assert.equal(lines[0], t('en', `delivery.body_${d}`, { jobId: `job-bd-key-${d}` }),
      `${d}：首行＝delivery.body_${d} 键文案（三载体共用本构造器、不裁剪）`);
  }
  assert.ok(t('en', 'delivery.body_held', { jobId: 'x' }).length > 200,
    'held 档英文文案本体超 200 字符——本断言组同时是不裁剪判据的形态前提');
  assert.deepEqual(entryNoteLines({ jobId: 'job-bd-none' }, 'en'), [], '无结论条目零注记行');
  assert.deepEqual(entryNoteLines({ jobId: 'job-bd-raw', bodyDisposition: null }, 'en'), [], 'bodyDisposition=null 同不产行');
  // D2/COPY-RESULT-LOCATION-01（需求 5.7.10）单元锚：截断条目（truncated＋
  // 当次份额）尾随当次上限行＋定位行——zh 档占位名 {上限} 按需求表存储、
  // 运行时字面替换；未截断条目零附行（末行锚）。
  assert.deepEqual(entryNoteLines({ jobId: 'job-bd-tr', truncated: true, limitChars: 40 }, 'zh'),
    ['本次结果字符上限：40', '异步工具设置 → 发送给 Agent 的内容 → 结果字符上限'],
    'zh 档截断条目注记＝当次上限行＋定位行逐字（无结论/lossy 行时不产行）');
  assert.deepEqual(entryNoteLines({ jobId: 'job-bd-tr2', truncated: false, limitChars: 40 }, 'en'), [],
    '未截断条目（truncated=false）不带上限行');
});

// ── HR 系列（HELD-RECOVER-01 held 档正文恢复通道，设计 §2.3）──────────────────
// 装置仿 BD 系列：tools 服务为受控替身，get('job_output', undefined) 返回受控
// 定义；execute 按 rc.1 宿主语义仿真（消费式读取命中持有记录时删记录、撤回主体
// 收件箱通知、持有正文前拼残余增量——dsh-tool-jobs 的 job_output.execute 形态）。
// 真实插件组合上的取证（首见终态、原实例正对照、独立实例反对照等）按设计 §2.3
// 待核验对象另行执行，本组为受控判据锚。

/** 造一个 HR 装置环境：nextStep 通知形态、tool-jobs 持有记录与 execute 行为全部受控。 */
function mkHeldEnv({ jobId, OWNER, noticeText, pendingText, executeMode, hidden = true }) {
  const calls = { inject: [], followup: [], execute: 0 };
  const notice = noticeText === null ? null
    : { content: [{ type: 'text', text: noticeText }], source: { kind: 'tool-jobs' } };
  const agent = {
    id: OWNER,
    status: 'running',
    inject(message) { calls.inject.push(message); },
    followup(message) { calls.followup.push(message); },
    inbox: {
      nextStep: notice === null ? [] : [notice],
      nextTurn: []
    }
  };
  // tool-jobs 替身：持有表＋job_output 定义（execute 仿真宿主三步——消费式读取、
  // 命中删记录并撤回通知、持有正文前拼）。
  const pending = new Map(pendingText === undefined ? [] : [[jobId, { held: pendingText }]]);
  const def = {
    async execute(args, exec) {
      calls.execute += 1;
      assert.equal(args.job_id, jobId, '通道以 {job_id} 调用（不带 wait）');
      assert.equal(args.wait, undefined, '不传 wait——等待分支不触及');
      assert.equal(exec.agent, agent, 'caller＝主体 Agent 对象（进程内主体身份）');
      if (executeMode === 'throw') throw new Error('job owner mismatch');
      const record = pending.get(args.job_id);
      if (record === undefined) return { text: '', job: { status: 'completed' } };
      pending.delete(args.job_id);
      const idx = agent.inbox.nextStep.indexOf(notice);
      if (idx >= 0) agent.inbox.nextStep.splice(idx, 1);
      return { text: record.held, job: { status: 'completed' } };
    }
  };
  const tools = {
    get(name, scope) {
      if (name !== 'job_output') return undefined;
      if (executeMode === 'no-row') return undefined;
      assert.equal(scope, undefined, '以省略 scope 的全局视图解析（组合层注册同层可见）');
      return def;
    }
  };
  const ctx = {
    emit() {},
    on: () => () => {},
    get: (name) => {
      if (name === 'agents') return { get: (id) => (id === OWNER ? agent : undefined) };
      if (name === 'tools') return tools;
      return undefined;
    },
    jobs: {
      list: () => [{ id: jobId, status: 'completed', exitCode: 0 }],
      read: async () => ({ chunks: [] })
    }
  };
  return { calls, agent, ctx, pending };
}

hostTest('HR-1：held 档通道取回正文——组合层解析原定义、主体 caller 消费持有记录，正文走正常批次路径且撤回状态型通知', async () => {
  resetDeliveryLedger();
  ledger.jobOutputHiddenFor = () => true;
  const OWNER = 'at-hr-1';
  const HELD = `HELD-BODY-${'x'.repeat(3000)}`; // 超通知限的最终正文形态（受控复现 3015 字符样本）
  const { calls, agent, ctx, pending } = mkHeldEnv({
    jobId: 'job-hr-1', OWNER,
    noticeText: 'background job job-hr-1 finished [status: completed]. Read its output with job_output.',
    pendingText: HELD
  });
  const config = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
  ledger.noteJobStarted(ctx, config, 'job-hr-1', OWNER);
  await ledger.readSettled('job-hr-1', { status: 'completed', exitCode: 0 });
  const entry = ledger.jobs.get('job-hr-1');
  assert.equal(calls.execute, 1, '通道恰一次调用 job_output 原定义');
  assert.equal(entry.bodyDisposition, null, '取回即清去向结论（不再给 held 说明）');
  assert.equal(entry.heldRecovered, true, '恢复成功标记（诊断锚）');
  assert.equal(pending.size, 0, '持有记录一次性消费（宿主 job_output 语义）');
  assert.equal(agent.inbox.nextStep.length, 0, '指向已隐藏入口的状态型通知被撤回');
  const message = textOf(calls.inject[0]);
  assert.match(message, /HELD-BODY-/, '取回正文经完成消息载体交付（正常批次路径）');
  assert.ok(!message.includes('held in the host notice layer'), '不再把可取回的正文写成留存说明');
});

hostTest('HR-2：通道解析不可用（组合未装载 tool-jobs 行）——如实保留 held 档、不冒称已交付', async () => {
  resetDeliveryLedger();
  ledger.jobOutputHiddenFor = () => true;
  const OWNER = 'at-hr-2';
  const { calls, ctx } = mkHeldEnv({
    jobId: 'job-hr-2', OWNER,
    noticeText: 'background job job-hr-2 finished [status: completed]. Read its output with job_output.',
    executeMode: 'no-row'
  });
  const config = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
  ledger.noteJobStarted(ctx, config, 'job-hr-2', OWNER);
  await ledger.readSettled('job-hr-2', { status: 'completed', exitCode: 0 });
  assert.equal(calls.execute, 0, '定义缺席不发起调用');
  assert.equal(ledger.jobs.get('job-hr-2').bodyDisposition, 'held', '按 held 档如实说明');
  assert.ok(textOf(calls.inject[0]).includes(t('en', 'delivery.body_held', { jobId: 'job-hr-2' })),
    'held 结论行完整在场（不裁剪、不指路换组合）');
});

hostTest('HR-3：原生入口可见主体（隐藏判据不成立）——不代读不撤通知，held_native 指路原生 job_output', async () => {
  resetDeliveryLedger();
  ledger.jobOutputHiddenFor = () => false;
  const OWNER = 'at-hr-3';
  const { calls, agent, ctx } = mkHeldEnv({
    jobId: 'job-hr-3', OWNER,
    noticeText: 'background job job-hr-3 finished [status: completed]. Read its output with job_output.',
    pendingText: 'SHOULD-NOT-BE-READ'
  });
  const config = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
  ledger.noteJobStarted(ctx, config, 'job-hr-3', OWNER);
  await ledger.readSettled('job-hr-3', { status: 'completed', exitCode: 0 });
  assert.equal(calls.execute, 0, '可见主体不经通道代读');
  assert.equal(agent.inbox.nextStep.length, 1, '不撤其状态型通知（原生出路照常在场）');
  assert.equal(ledger.jobs.get('job-hr-3').bodyDisposition, 'held_native', 'held_native 档');
  assert.ok(textOf(calls.inject[0]).includes(t('en', 'delivery.body_held_native', { jobId: 'job-hr-3' })),
    '指路原生 job_output 的合法出口文案在场');
});

hostTest('HR-4：通道空回可再试——不清记录不推进游标，下次点名再次尝试；unknown 档（通知已领取）持有记录仍可取回', async () => {
  resetDeliveryLedger();
  ledger.jobOutputHiddenFor = () => true;
  const OWNER = 'at-hr-4';
  // 通知已被领取（nextStep 无该作业通知）＝unknown 档；非内联持有记录不随
  // 通知领取清除——通道仍可取回。
  const { calls, ctx } = mkHeldEnv({
    jobId: 'job-hr-4', OWNER,
    noticeText: null,
    pendingText: 'LATE-HELD-BODY'
  });
  const config = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
  ledger.noteJobStarted(ctx, config, 'job-hr-4', OWNER);
  await ledger.readSettled('job-hr-4', { status: 'completed', exitCode: 0 });
  assert.equal(ledger.jobs.get('job-hr-4').bodyDisposition, null, 'unknown 档经通道取回（结论清空）');
  assert.equal(calls.execute, 1, '恰一次尝试');
  assert.match(textOf(calls.inject[0]), /LATE-HELD-BODY/, '正文交付');
  // 空回形态（无持有记录）＋投递通道失败回滚：held 档保留、已交付事实未置位，
  // 下一轮定论读取再次尝试通道（持有记录在消费或丢失前存续——不推进任何游标）。
  resetDeliveryLedger();
  ledger.jobOutputHiddenFor = () => true;
  const OWNER2 = 'at-hr-4b';
  const env2 = mkHeldEnv({
    jobId: 'job-hr-4b', OWNER: OWNER2,
    noticeText: 'background job job-hr-4b finished [status: completed]. Read its output with job_output.'
  });
  let refuseDelivery = true;
  const realInject = env2.agent.inject.bind(env2.agent);
  env2.agent.inject = (message) => {
    if (refuseDelivery) throw new Error('inject #1 refused');
    realInject(message);
  };
  const config2 = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
  ledger.noteJobStarted(env2.ctx, config2, 'job-hr-4b', OWNER2);
  await ledger.readSettled('job-hr-4b', { status: 'completed', exitCode: 0 });
  assert.equal(ledger.jobs.get('job-hr-4b').bodyDisposition, 'held', '空回＝未取得（无持有记录）');
  assert.equal(env2.calls.execute, 1, '首轮恰一次尝试');
  refuseDelivery = false;
  const r2 = await ledger.readSettled('job-hr-4b', { status: 'completed', exitCode: 0 });
  assert.equal(env2.calls.execute, 2, '投递回滚后下一轮定论读取再次尝试通道');
  assert.equal(ledger.jobs.get('job-hr-4b').bodyDisposition, 'held', '仍未取得，结论稳定');
  assert.equal(r2.terminal.status, 'completed', '第二轮照常交付终态事实（状态行＋held 说明）');
});

hostTest('HR-5：通道调用抛错（跨主体拒绝形态）——按未取得处理，不外抛不冒称', async () => {
  resetDeliveryLedger();
  ledger.jobOutputHiddenFor = () => true;
  const OWNER = 'at-hr-5';
  const { calls, ctx } = mkHeldEnv({
    jobId: 'job-hr-5', OWNER,
    noticeText: 'background job job-hr-5 finished [status: completed]. Read its output with job_output.',
    executeMode: 'throw'
  });
  const config = Object.freeze({ maxResultChars: 4000, agentLang: 'en' });
  ledger.noteJobStarted(ctx, config, 'job-hr-5', OWNER);
  await ledger.readSettled('job-hr-5', { status: 'completed', exitCode: 0 });
  assert.equal(calls.execute, 1, '尝试后抛错被通道承接');
  assert.equal(ledger.jobs.get('job-hr-5').bodyDisposition, 'held', '按 held 档如实说明（不把拒绝写成已交付）');
});

hostTest('HR-6：首见即终态不挂保活链＋同批多目标双恢复——observedSettlement 不得被挂链误置（修前红）', async () => {
  resetDeliveryLedger();
  // ① 首见即终态（证据行已证终态）：入账不挂链——挂链后 jobs.wait 立即以终态
  // 视图释放，#beat 会误置 observedSettlement（抑制前提不成立：结算发生在
  // 挂链之前，宿主可能已消费式预读持有正文），§2.3 判别与恢复通道随之被跳过
  //——多目标同批点名时首个目标在通道耗时窗口内完成判别、其余被误置位跳过，
  // 正文静默搁浅（受控复现形态）。
  const ctxA = { jobs: { list: () => [], read: async () => ({ chunks: [] }) } };
  const config = Object.freeze({ maxResultChars: 8000, agentLang: 'en' });
  const termEntry = ledger.observeForeignJob(ctxA, config, 'job-hr-6-term', 'at-hr-6', {
    unowned: false, terminal: true
  });
  assert.notEqual(termEntry, null, '终态证据入账成功');
  assert.equal(termEntry.chain, null, '首见即终态不挂保活链（链会使 jobs.wait 立即释放并误置观察）');
  assert.equal(termEntry.observedSettlement, false, '未误置 observedSettlement');
  // 运行中证据照常挂链（对照——结算观察与抑制语义不变）。
  const ctxB = { jobs: { list: () => [], read: async () => ({ chunks: [] }), wait: async () => ({ status: 'completed' }) } };
  const runEntry = ledger.observeForeignJob(ctxB, config, 'job-hr-6-run', 'at-hr-6', {
    unowned: false, terminal: false
  });
  assert.notEqual(runEntry.chain, null, '运行中证据照常挂链（对照）');
  // ② JobTarget.ensureRegistered 对终态证据行同样不挂链（点名路径入口）。
  const { JobTarget } = await import('../lib/wait-job-target.js');
  const ctxC = { jobs: { list: () => [], read: async () => ({ chunks: [] }) } };
  const target = new JobTarget({ ctx: ctxC, config, jobId: 'job-hr-6-named', owner: 'at-hr-6', t, lang: 'en' });
  target.ensureRegistered({ id: 'job-hr-6-named', status: 'completed', owner: 'at-hr-6' });
  assert.equal(ledger.entryFor('job-hr-6-named', 'at-hr-6').chain, null,
    '点名路径：终态证据行入账不挂链');
  // ③ 同批双恢复（d5 形态受控化）：同一主体的两个首见终态＋持有形作业在同一
  // 批窗口内逐一定论读取，两个都经通道取回正文——不存在「首个恢复、其余搁浅」。
  // 装置用**共享单主体**（真实宿主一名册一主体一 Agent 对象；mkHeldEnv 的
  // 逐环境 Agent 在同主体形态下是伪影）。
  ledger.jobOutputHiddenFor = () => true;
  const PAIR_OWNER = 'at-hr-6-p';
  const pairNotices = [1, 2].map((n) => ({
    content: [{ type: 'text', text: `background job job-hr-6-p${n} finished [status: completed]. Read its output with job_output.` }],
    source: { kind: 'tool-jobs' }
  }));
  const pairInjected = [];
  const pairAgent = {
    id: PAIR_OWNER,
    status: 'running',
    inject(message) { pairInjected.push(String(message?.content?.[0]?.text ?? message)); },
    followup() {},
    inbox: { nextStep: [...pairNotices], nextTurn: [] }
  };
  const pairPending = new Map([
    ['job-hr-6-p1', { held: `PAIR-BODY-1-${'y'.repeat(500)}` }],
    ['job-hr-6-p2', { held: `PAIR-BODY-2-${'y'.repeat(500)}` }]
  ]);
  let pairExecutes = 0;
  const pairDef = {
    async execute(args, exec) {
      pairExecutes += 1;
      assert.equal(exec.agent, pairAgent, '通道 caller＝共享主体对象');
      const record = pairPending.get(args.job_id);
      if (record === undefined) return { text: '', job: { status: 'completed' } };
      pairPending.delete(args.job_id);
      const notice = pairNotices[Number(args.job_id.endsWith('1')) ? 0 : 1];
      const idx = pairAgent.inbox.nextStep.indexOf(notice);
      if (idx >= 0) pairAgent.inbox.nextStep.splice(idx, 1);
      return { text: record.held, job: { status: 'completed' } };
    }
  };
  const pairTools = { get: (name) => (name === 'job_output' ? pairDef : undefined) };
  const mkPairCtx = (jobId) => ({
    emit() {},
    on: () => () => {},
    get: (name) => {
      if (name === 'agents') return { get: (id) => (id === PAIR_OWNER ? pairAgent : undefined) };
      if (name === 'tools') return pairTools;
      return undefined;
    },
    jobs: {
      list: () => [{ id: jobId, status: 'completed', exitCode: 0 }],
      read: async () => ({ chunks: [] })
    }
  });
  const pairCfg = Object.freeze({ maxResultChars: 8000, agentLang: 'en' });
  // 入场走点名/枚举发现同款路径（wait.js 对账循环同形）：JobTarget 携终态证据行
  // ensureRegistered（修复分支——修前此处会挂链并误置 observedSettlement）
  // 后 readSettled 定论；不经 noteJobStarted（自有作业的链从不走 observeForeignJob，
  // 修前该形态同样会绿，不能作红绿锚）。
  const mkPairTarget = (jobId) => new JobTarget({
    ctx: mkPairCtx(jobId), config: pairCfg, jobId, owner: PAIR_OWNER, t, lang: 'en'
  });
  const pairRow = (jobId) => ({ id: jobId, status: 'completed', exitCode: 0, owner: PAIR_OWNER });
  const target1 = mkPairTarget('job-hr-6-p1');
  const target2 = mkPairTarget('job-hr-6-p2');
  target1.ensureRegistered(pairRow('job-hr-6-p1'));
  assert.equal(ledger.entryFor('job-hr-6-p1', PAIR_OWNER).chain, null,
    '作业一经终态证据入账不挂链（修复分支本体）');
  target2.ensureRegistered(pairRow('job-hr-6-p2'));
  assert.equal(ledger.entryFor('job-hr-6-p2', PAIR_OWNER).chain, null,
    '作业二经终态证据入账不挂链（d5 修前此处挂链→observedSettlement 误置→判别与通道被跳过）');
  await target1.readSettled(pairRow('job-hr-6-p1'));
  await target2.readSettled(pairRow('job-hr-6-p2'));
  const e1 = ledger.jobs.get('job-hr-6-p1');
  const e2 = ledger.jobs.get('job-hr-6-p2');
  assert.equal(e1.bodyDisposition, null, '作业一取回（结论清空）');
  assert.equal(e2.bodyDisposition, null, '作业二取回（结论清空——d5 修前此处为 chars:0 搁浅）');
  assert.equal(e1.heldRecovered, true, '作业一恢复标记');
  assert.equal(e2.heldRecovered, true, '作业二恢复标记（同批不因首个目标的通道耗时而搁浅）');
  // 正文断言对准实际交付形态：running 主体经完成消息直付（缓冲随之消费），
  // 注入文本须各含两作业的持有正文。
  assert.ok(pairInjected.some((text) => text.includes('PAIR-BODY-1')), '作业一正文经完成消息在场');
  assert.ok(pairInjected.some((text) => text.includes('PAIR-BODY-2')), '作业二正文经完成消息在场（修前此处永不送达）');
  assert.equal(pairPending.size, 0, '两条持有记录均一次性消费');
  assert.equal(pairAgent.inbox.nextStep.length, 0, '两条状态型通知均撤回');
});

// ═════════════════════════════════════════════════════════════════════
// 等待／交付运行期修复的回归锚（RA-BARRIER-WAKE、RA-UNKNOWN-SUSPEND、
// RA-SYNC-LISTING-GUARD、BA-05、RA-SPILL-PATH、RA-STATUSLINE-DRIFT、
// RA-FIRSTWAIT-ITEMS、RA-EXIT-CLEANUP——公开问题单对应各用例头注）。
// ═════════════════════════════════════════════════════════════════════

hostTest('RA-BARRIER-WAKE-A：屏障查询在途窗口到达的合法目标消息不切断校验——同一在途查询重等完成、消息由返回条件消费（changed）', async () => {
  resetAgentBaselines();
  // 受控形态 P1：目标 A 的目录关系查询在途时，目标 B 的 relay 消息到达。
  // 修前：一次性唤醒信号 resolve 后，A 按未证实（timeout 标记）交回、B 的
  // 屏障查询再与它竞速立即败北 → 整次 ~85ms 交回 unconfirmed（预算 5000ms）。
  // 修后：唤醒标记已消费（后续竞速排除该信号），A 的同一在途查询只与取消、
  // 总截止竞速重等；全部目标校验完成后由入口 earlyWake 扫描消费消息——
  // changed＋出口指向 B（与消息先于调用在场的 P1b 形态同款结果）。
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
  // 受控形态 P2：通知到达于屏障在途窗口。修前同款按未证实提前交回；修后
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

// ── RA-UNCONFIRMED-EXIT（F02，设计 §3.2.6：未证实关系的子代理目标在全部
// 出口都以 unknown 呈现——关系证据未取得前不读注册表现读猜测）────────────

hostTest('RA-UNCONFIRMED-EXIT-A：屏障在途取消——未证实目标行报 unknown 且全程零注册表读取（修前红＝现读注册表冒认 running）', async () => {
  resetAgentBaselines();
  // F02：目标的关系证据（目录行/结算通知）未取得时，注册表现读的 running/idle
  // 都是对未证实关系的猜测——目标可能不是本主体的子代理，注册表按 id 现读
  // 会把同名无关主体冒认成目标。屏障在途被打断（本腿＝取消信号）时未走完的
  // 目标保留在未证实集合中，出口 targets 行一律 unknown 且不读注册表。装置：
  // listChildren 永挂（屏障在途不可完成）、注册表 get 计数（目标在场且状态
  // running——修前出口行冒认 running＝红、读取 ≥1＝红）。
  const targetId = 'at-ue-a-target';
  let registryReads = 0;
  const rig = await buildWaitRig('ue-a', [], {
    agentsGet: (id) => {
      if (id === targetId) registryReads += 1;
      return { id, status: 'running' };
    },
    listChildren: () => new Promise(() => {})
  });
  try {
    const controller = new AbortController();
    const pending = rig.waiter.execute(
      { wait_ms: 5000, targets: [{ kind: 'agent', id: targetId }] },
      { agent: rig.parent, signal: controller.signal }
    );
    setTimeout(() => controller.abort(new Error('tool call aborted')), 150);
    const outcome = await pending;
    assert.equal(outcome.status, 'cancelled', '前置：取消出口');
    const row = (outcome.targets ?? []).find((one) => one.id === targetId);
    assert.ok(row !== undefined, 'targets 行在场');
    assert.equal(row.status, 'unknown',
      '未证实目标行报 unknown（修前红＝注册表现读冒认 running）');
    assert.equal(registryReads, 0,
      `全程零注册表读取（修前红＝出口现读注册表，实得 ${String(registryReads)} 次）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-UNCONFIRMED-EXIT-B：屏障在途用户插话——未证实目标行报 unknown 且全程零注册表读取（修前红）', async () => {
  resetAgentBaselines();
  // F02 同判据的插话出口：屏障查询在途窗口内用户插话到达并切断校验（§3.2.2
  // 只有用户插话切断）——中断出口对未走完的目标同样不读注册表、报 unknown。
  const targetId = 'at-ue-b-target';
  let registryReads = 0;
  const rig = await buildWaitRig('ue-b', [], {
    agentsGet: (id) => {
      if (id === targetId) registryReads += 1;
      return { id, status: 'running' };
    },
    listChildren: () => new Promise(() => {})
  });
  try {
    const pending = rig.waiter.execute(
      { wait_ms: 5000, targets: [{ kind: 'agent', id: targetId }] },
      rig.exec()
    );
    await sleep(80); // 屏障查询在途（listChildren 永挂）
    const { message } = inboxPayload({
      agent: rig.parent, sourceKind: 'user', form: 'message',
      summary: 'user interjects during barrier', target: 'next-step'
    });
    rig.ctx.emit('agent/inbox/inserted', { agent: { id: rig.parent.id }, message });
    const outcome = await pending;
    assert.equal(outcome.status, 'interrupted', '前置：插话出口');
    const row = (outcome.targets ?? []).find((one) => one.id === targetId);
    assert.ok(row !== undefined, 'targets 行在场');
    assert.equal(row.status, 'unknown',
      '未证实目标行报 unknown（修前红＝注册表现读冒认 running）');
    assert.equal(registryReads, 0,
      `全程零注册表读取（修前红＝出口现读注册表，实得 ${String(registryReads)} 次）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('RA-UNCONFIRMED-EXIT-C：对照——屏障已证实的目标行照常现读注册表（unknown 口径不误伤已证目标）', async () => {
  resetAgentBaselines();
  // F02 对照锚：目录行命中即关系证据——目标从未证实集合移除，出口行照常现读
  // 注册表报真实状态（running）、读取恰一次。未证实口径只压「关系未证」的
  // 目标，不把已证目标一并压成 unknown（修前同样绿；防修正过冲）。
  const targetId = 'at-ue-c-target';
  let registryReads = 0;
  const rig = await buildWaitRig('ue-c', [{ id: targetId, label: '已证目标', activity: 'running' }], {
    agentsGet: (id) => {
      if (id === targetId) registryReads += 1;
      return { id, status: 'running' };
    }
  });
  try {
    // 预置用户插话（屏障校验完成后由入口返回条件消费——P1b 同款形态）。
    inboxPayload({
      agent: rig.parent, sourceKind: 'user', form: 'message',
      summary: 'user interjects', target: 'next-step'
    });
    const outcome = await rig.waiter.execute(
      { wait_ms: 500, targets: [{ kind: 'agent', id: targetId }] },
      rig.exec()
    );
    assert.equal(outcome.status, 'interrupted', '前置：插话出口');
    const row = (outcome.targets ?? []).find((one) => one.id === targetId);
    assert.ok(row !== undefined, 'targets 行在场');
    assert.equal(row.status, 'running',
      '已证目标行按注册表现读报真实状态（不因未证实口径误伤）');
    assert.ok(registryReads >= 1,
      `已证目标照常读注册表（实得 ${String(registryReads)} 次）`);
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
    // ③ 恢复方式：窗口关闭（释放手动 token → 批关闭）＋下一代（手工重置代，
    // E6 装置口径——条目配额随代复位、不在关批点即时复位）后，下一次零等待
    // 新批交付。
    await ledger.releaseWait(token, owner);
    ledger.closeBatchIfIdle(owner);
    ledger.subjects.get(owner).generation.spent = 0;
    ledger.subjects.get(owner).generation.spentItems = 0;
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

// ── WAIT-F03／WAIT-ITEMS-01 残余／WAIT-ID-BOUND-01／WAIT-NOTES-BATCH-01 ──────
// （022 缺陷轮 B 组＋A 组补完；锚 ID 与修前红判据见各用例注释。）

hostTest('ZW-D（WAIT-F03）：混合目标＝已确认运行作业＋关系查询未确认子代理——保留未知标记并按剩余预算等待已确认工作（修前红＝屏障窗口耗尽即整体 unconfirmed 提前退出、不利用剩余预算）', async () => {
  // 修前形态锚定必红：屏障校验遍里 timedOutIds 非空（子代理关系查询挂起）时
  // 无条件整体返回 unconfirmed——已确认运行的作业目标从不进入竞速循环，剩余
  // 预算（预算 8 s、屏障三周期约 6 s 后仍余约 2 s）被整体丢弃。修复＝保留
  // unknown 标记（未证实目标不读注册表、全部出口按 unknown 交回），同时按
  // 要求等待已确认工作：作业在 7 s 结算、竞速循环经作业事件通道按 completed
  // 交回（修前红＝status unconfirmed、无 job_id、waited_ms ≈ 屏障窗口）。
  resetAgentBaselines();
  const rig = await buildRig('zw-d', [], { listChildren: () => new Promise(() => {}) });
  try {
    // 运行中的已确认作业目标：workflow 先让出（yield_ms=20），7 s 后 finisher 结算。
    const started = await rig.workflow.execute(
      { ...WF_ARGS, meta: { name: 'at-zw-d-run', description: 'ZW-D confirmed running job' } },
      rig.exec()
    );
    assert.equal(started.status, 'running', '前置：作业让出转后台（运行中）');
    setTimeout(() => rig.finisher(), 7000);
    const outcome = await rig.waiter.execute(
      { wait_ms: 8000, targets: [
        { kind: 'job', id: started.job_id },
        { kind: 'agent', id: 'zw-d-child' }
      ] },
      rig.exec()
    );
    assert.equal(outcome.status, 'completed',
      'WAIT-F03：按剩余预算等待已确认工作——作业结算经竞速循环交回（修前红＝unconfirmed）');
    assert.equal(outcome.job_id, started.job_id, '触发目标＝已确认作业（修前红＝无 job_id）');
    assert.match(String(outcome.output ?? ''), /AT_FINAL_PAYLOAD/,
      '作业正文随返回交付（不是被提前出口吞掉）');
    const row = (outcome.targets ?? []).find((one) => one.id === 'zw-d-child');
    assert.ok(row !== undefined && row.status === 'unknown',
      '未证实目标的行如实标 unknown（不读注册表猜状态）');
    assert.ok(outcome.waited_ms > 6300,
      `剩余预算被利用（实耗 ${String(outcome.waited_ms)} ms > 6300；修前红 ≈ 屏障 3×2000 ms 即返回）`);
  } finally {
    await rig.dispose();
  }
});

hostTest('FW-DEFER（WAIT-ITEMS-01 残余）：代内条目已满时编排在首等内结算——真实返回不携带额外完成条目、整条延后并保留领取出口（修前红＝仍直付第 11 条终态条目且记已交付）', async () => {
  // 修前形态锚定必红：openFirstWaitShare 满批返回 0 份额，但调用方不区分
  // 「条目满」与「字符预算 0」——份额 0 仍构造并返回终态条目（状态行/结局
  // 线索照常进模型输入＝第 11 条），且 noteFirstWaitEnded('delivered') 把
  // 空结果记成已交付。修复＝条目满时真实返回改为「真实结局＋延后句柄」：
  // 不交付正文与状态行、不置已交付事实，账面按 settled 读取入缓冲，后续
  // 零等待领取完整交付（覆盖空正文、非零退出、终止与非空正文的同一机制）。
  resetAgentBaselines();
  const rig = await buildRig('fw-defer', []);
  try {
    const owner = rig.parent.id;
    const cfg = { agentLang: 'en', maxResultChars: 400 };
    const token = ledger.claimWait(owner);
    for (let i = 0; i < 10; i += 1) {
      const share = ledger.openFirstWaitShare(owner, cfg);
      ledger.settleFirstWaitShare(owner, cfg, share, 0);
    }
    assert.equal(ledger.subjects.get(owner).batch.items, 10, '前置：代内条目已满 10 条');
    const pending = rig.workflow.execute(
      { ...WF_ARGS, meta: { name: 'at-fw-defer-run', description: 'FW-DEFER settles inside first wait' } },
      rig.exec()
    );
    setTimeout(() => rig.finisher(), 5);
    const outcome = await pending;
    assert.ok(outcome.job_id !== undefined,
      '真实返回＝延后句柄（携带 job_id；修前红＝直付终态条目、无 job_id）');
    assert.equal(outcome.result, undefined, '不携带直付正文（result 键缺席；修前红＝在场）');
    assert.equal(outcome.output, undefined, '不携带直付正文（output 键缺席）');
    assert.match(String(outcome.note ?? ''), /deferred/i, 'note 说明整条延后与领取出口');
    const entry = ledger.jobs.get(outcome.job_id);
    assert.ok(entry !== undefined && entry.deliveredFact === null,
      '未记已交付（修前红＝deliveredFact 置位——空结果被记已交付而不是整条延后）');
    // 续取出口：窗口关闭＋手工换代（E6 装置口径）后，显式零等待领取整条交付。
    await ledger.releaseWait(token, owner);
    ledger.closeBatchIfIdle(owner);
    ledger.subjects.get(owner).generation.spent = 0;
    ledger.subjects.get(owner).generation.spentItems = 0;
    const pick = await rig.waiter.execute(
      { wait_ms: 0, targets: [{ kind: 'job', id: outcome.job_id }] }, rig.exec()
    );
    // 续取出口＝入口快照分支（§3.2.3）：正文随 output 字段交付（条目行为
    // 状态行＋结构化字段）。整份返回里恰一次完整正文即可。
    assert.ok(/AT_FINAL_PAYLOAD/.test(String(pick.output ?? '')),
      '延后条目保留可续取路径：零等待领取完整交付（正文随 output 交付）');
    const wfEntry2 = ledger.jobs.get(outcome.job_id);
    assert.ok(wfEntry2 !== undefined && wfEntry2.deliveredFact !== null,
      '领取后交付事实置位（整条延后→显式领取＝唯一交付点）');
  } finally {
    await rig.dispose();
  }
});

hostTest('IDB-1（WAIT-ID-BOUND-01）：统一等待渲染的分隔标题与目标行按行预算约束长编号——结构化 ID 原样保留（修前红＝完整原始编号直插行内、行长随编号长度增长）', async () => {
  // 修前形态锚定必红：renderTargetLines 与 outputs 分隔标题 `── <job_id> ──`
  // 都直接插值完整原始编号——合法超长 jobKind／外来作业编号（如 293 字符）
  // 使预算外标识随编号长度增长（附带条目的状态行已 clampNote 裁短，这两处
  // 渲染却整段裸插）。修复＝渲染行 ≤200（编号裁短保首尾、带省略量标记），
  // 完整编号的恢复入口＝结构化 job_id／targets[].id（原样不裁）与 job_list。
  resetAgentBaselines();
  const rig = await buildRig('idb1', []);
  try {
    const longJobId = `foreign-kind-${'x'.repeat(280)}`;
    const longAgentId = `agent-kind-${'y'.repeat(260)}`;
    const value = {
      status: 'running',
      waited_ms: 5,
      note: 'note-line',
      outputs: [{ job_id: longJobId, status_line: 'job settled (0 chars)', text: 'BODY' }],
      targets: [
        { kind: 'job', id: longJobId, status: 'running' },
        { kind: 'agent', id: longAgentId, status: 'unknown' }
      ]
    };
    const text = rig.waiter.output.render(undefined, value).map((p) => p.text).join('\n');
    for (const line of text.split('\n')) {
      assert.ok(line.length <= 200,
        `渲染行 ≤200（实测 ${String(line.length)}）——修前红＝完整原始编号直插`);
    }
    assert.ok(text.includes('foreign-kind-') && text.includes('agent-kind-'),
      '裁短后的编号首段在场（行内仍可辨识目标）');
    assert.equal(value.outputs[0].job_id, longJobId, '结构化 job_id 不因渲染改写（准确编号恢复入口）');
    assert.equal(value.targets[0].id, longJobId, '结构化 targets[].id 原样不裁');
  } finally {
    await rig.dispose();
  }
});

hostTest('IDB-2（WAIT-ID-BOUND-01）：编排让出渲染的分隔标题同受行预算约束（修前红＝`── <job_id> ──` 完整原始编号直插）', async () => {
  resetAgentBaselines();
  const rig = await buildRig('idb2', []);
  try {
    const longJobId = `foreign-kind-${'x'.repeat(280)}`;
    const value = {
      status: 'running', job_id: 'at-idb2-handle', elapsed_ms: 1, note: 'note-line',
      outputs: [{ job_id: longJobId, status_line: 'job settled (0 chars)', text: 'BODY' }]
    };
    const text = rig.workflow.output.render(undefined, value).map((p) => p.text).join('\n');
    const sep = text.split('\n').find((line) => line.includes('foreign-kind-'));
    assert.ok(sep !== undefined, '前置：分隔标题行在场');
    assert.ok(sep.length <= 200,
      `分隔标题行 ≤200（实测 ${String(sep.length)}）——修前红＝完整 293 字符编号直插`);
    assert.ok(/x{6}/.test(sep), '裁短后的编号保留首段（可辨识）');
    assert.equal(value.outputs[0].job_id, longJobId, '结构化 job_id 原样（准确编号恢复入口）');
  } finally {
    await rig.dispose();
  }
});

hostTest('NB-GEN（WAIT-NOTES-BATCH-01）：延后说明的配额与去重随共同输入（代级）记账——同代多次等待清理不重复注入同一作业的延后提示、3＋1 配额不随批重建复位、pre-step 正常复位（修前红＝配额挂批对象、关批即重置）', async () => {
  // 修前形态锚定必红：#pushBoundedDeferredNote 的配额与去重状态挂在批对象
  // （subject.batch.deferredNotes），同一输入代内每次等待清理（claim→release→
  // 关批→下次复查重开批）都重建临时批对象——同一作业的延后提示被重复注入、
  // 3 条逐条＋1 条聚合的配额随之重置（说明数量与总长随调用数增长）。修复＝
  // 配额与去重随共同输入记账（代级字段，agent/pre-step 与代额度同一监听器
  // 复位）：覆盖串行等待与滚动派发（同代多次关批），跨步骤正常复位。
  const rig = sRig({ budget: 400 });
  const individualNotes = () => [...rig.calls.followup, ...rig.calls.inject]
    .map(textOf)
    .filter((text) => text.includes('did not fit this delivery batch'));
  const aggregateNotes = () => [...rig.calls.followup, ...rig.calls.inject]
    .map(textOf)
    .filter((text) => text.includes('were also deferred'));
  // 前置：代内条目占满 10 条（份额取得即占名额、空结账只退字符）。
  for (let i = 0; i < 10; i += 1) {
    const share = ledger.openFirstWaitShare(rig.OWNER, rig.config);
    ledger.settleFirstWaitShare(rig.OWNER, rig.config, share, 0);
  }
  // 清理①：就绪未交付条目 → 逐条延后说明 1/3。等待返回提交后关批（closeBatchIfIdle，
  // 真实宿主＝每次等待返回即丢弃批视图——「多次等待关闭并重建临时批对象」）。
  await rig.readyJob('nb-gen-a', 'NB-GEN-A-BODY');
  const t1 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(t1, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  assert.equal(individualNotes().length, 1, '清理①：延后说明恰一条（逐条 1/3）');
  // 清理②（同代、批对象已重建）：同一作业仍有未交付内容——去重随代记账，
  // 不再注入第二条提示（修前红＝新批配额重置、再次注入＝2 条）。
  const t2 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(t2, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  assert.equal(individualNotes().length, 1,
    '清理②（同代）：同一作业的延后提示不重复注入（修前红＝2）');
  // 配额腿：同代 3 逐条＋1 聚合合计封顶——b/c 用尽逐条配额、d 进聚合；e 在
  // 同代不再获得任何说明（修前红＝新批配额重置、e 又得逐条说明）。
  await rig.readyJob('nb-gen-b', 'NB-GEN-B-BODY');
  await rig.readyJob('nb-gen-c', 'NB-GEN-C-BODY');
  await rig.readyJob('nb-gen-d', 'NB-GEN-D-BODY');
  const t3 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(t3, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  assert.equal(individualNotes().length, 3, '清理③：逐条说明合计 3 条（a/b/c——代级配额）');
  assert.equal(aggregateNotes().length, 1, '清理③：聚合说明合计 1 条（d）');
  await rig.readyJob('nb-gen-e', 'NB-GEN-E-BODY');
  const t4 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(t4, rig.OWNER);
  ledger.closeBatchIfIdle(rig.OWNER);
  assert.equal(individualNotes().length, 3,
    '清理④（同代）：逐条配额已满不再追加（修前红＝新批重置后 e 再得 1 条）');
  assert.equal(aggregateNotes().length, 1, '清理④（同代）：聚合配额已满不再追加');
  // 复位腿：agent/pre-step（代边界）复位配额与去重——新代内占满条目后，新
  // 延后作业重新获得逐条说明（防止修复走向「永不再说明」的过度限制）。
  await rig.listeners.get('agent/pre-step')({ agent: { id: rig.OWNER } }, () => {});
  ledger.closeBatchIfIdle(rig.OWNER);
  for (let i = 0; i < 10; i += 1) {
    const share = ledger.openFirstWaitShare(rig.OWNER, rig.config);
    ledger.settleFirstWaitShare(rig.OWNER, rig.config, share, 0);
  }
  await rig.readyJob('nb-gen-f', 'NB-GEN-F-BODY');
  const t5 = ledger.claimWait(rig.OWNER);
  await ledger.releaseWait(t5, rig.OWNER);
  assert.equal(individualNotes().filter((text) => text.includes('nb-gen-f')).length, 1,
    'pre-step 复位：新代内延后说明配额重新可用（f 获得逐条说明恰一条）');
});

// ═══ 接受点按条各自成立（设计 §2.6 在途仲裁；盲测 A11／A13 的真实路径）═══
//
// 冲刷的两条 catch 只撤销尚未被宿主接受的 send（queue.slice(acceptedCount)）：
// 忙路径每条 inject 正常返回、空闲路径 followup 正常返回即为接受点。此前外层
// catch 对整队 undoClaim，后一条载体构造抛错或某条在接受点释放认领抛错时，
// 已入箱的正文被回滚、下次复查重复投递（需求 2.2.5「只出现一次」）；空闲路径
// 还会删掉已入箱合并消息的尾部登记。

/** 捕获模块级 console.warn（冲刷失败的诊断出口）；用完调 restore。 */
const captureWarn = () => {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => { lines.push(args.map(String).join(' ')); };
  return { lines, restore: () => { console.warn = original; } };
};

/** 主体尾部登记的读数 `[条数, 字符合计, 条目合计]`。 */
const acceptedTail = (rig) => {
  const tail = [...(ledger.subjects.get(rig.OWNER)?.unclaimedSends ?? new Map()).values()];
  return [tail.length, tail.reduce((sum, one) => sum + one.chars, 0), tail.reduce((sum, one) => sum + one.items, 0)];
};

/** 无周期串：第 i 个字符取自互质步长的字母表游走，原文的任何真前缀都不等于
 * 它的中段——回滚复原判别（`startsWith(remainder)`）不会假匹配。 */
const aperiodic = (length) => Array.from({ length }, (_, i) => String.fromCharCode(65 + ((i * 7) % 26))).join('');

/** 构造抛错装置（探针 A11 的装置）：给条目的 `terminal.detail` 置访问器——
 * `armed()` 调用前返回原值，之后第一次读取抛 `render boom` 一次、再后返回原值。
 * 宿主 `createUserMessage` 不抛错，让 send 渲染读终态 `detail` 时抛错即与构造抛错
 * 走同一外层 catch，不加生产接入点。 */
const armDetailThrow = (entry) => {
  const realDetail = entry.terminal.detail;
  let poisoned = false;
  let thrown = false;
  Object.defineProperty(entry.terminal, 'detail', {
    configurable: true, enumerable: true,
    get() {
      if (poisoned && !thrown) { thrown = true; throw new Error('render boom'); }
      return realDetail;
    }
  });
  return () => { poisoned = true; };
};

hostTest('S8 忙路径后一条载体构造抛错：已接受正文不回滚（盲测 A11 形态，REL-SEND-01）', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ budget: 100 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-s8a', 'A'.repeat(60));
    await rig.readyJob('job-s8b', 'B'.repeat(20));
    // 第 1 条注入返回后才给 B 的终态置位：B 的 send 构造（渲染读 detail）抛错。
    const poison = armDetailThrow(ledger.jobs.get('job-s8b'));
    const realInject = rig.agent.inject;
    rig.agent.inject = (message) => { realInject(message); poison(); };
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 1, 'inject 恰 1 次（第 2 条在构造期抛错，未到通道）');
    const a = ledger.jobs.get('job-s8a');
    const b = ledger.jobs.get('job-s8b');
    assert.deepEqual(a.deliveredFact, { via: 'message' }, 'A 已被宿主接受：事实保持（修前回滚清空）');
    assert.equal(a.buffer, '', 'A 缓冲保持为空（修前复原为 60 字符原文）');
    assert.ok(b.deliveredFact === null && b.claimedBy === null, 'B 构造失败：事实空、认领撤销');
    assert.equal(b.buffer, 'B'.repeat(20), 'B 正文按原文退回缓冲');
    assert.deepEqual(bookOf(rig.OWNER), { spent: 60, spentItems: 1, remaining: 40, items: 1 },
      '只退 B：记账＝A 的计费（修前连 A 一起退：0／0／100／0）');
    assert.equal(ledger.subjects.get(rig.OWNER).unclaimedSends.size, 1, '尾部 1 条：A 的登记在册');
    assert.ok(warn.lines.some((line) => line.includes('render boom')), '诊断行记录构造失败');
    await rrReview(rig);
    const texts = rig.calls.inject.map(messageText);
    assert.equal(texts.length, 2, '复查后累计接受两条完成消息');
    assert.equal(occurrences(texts, 'A'.repeat(60)), 1, 'A 正文合计恰一次（修前复查后再投：2 次）');
    assert.equal(occurrences(texts, 'B'.repeat(20)), 1, 'B 正文合计恰一次');
    assert.deepEqual(bookOf(rig.OWNER), { spent: 80, spentItems: 2, remaining: 20, items: 2 }, '接受后的记账＝两次装配');
    assert.deepEqual(acceptedTail(rig), [2, 80, 2], '尾部 2 条共 80 字符（修前 A 重复登记：140）');
  } finally {
    warn.restore();
  }
});

hostTest('S8-对照 首条载体构造抛错：整队回滚不变', async () => {
  const warn = captureWarn();
  try {
    const rig = sRig({ budget: 100 });
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-s8ca', 'A'.repeat(60));
    await rig.readyJob('job-s8cb', 'B'.repeat(20));
    armDetailThrow(ledger.jobs.get('job-s8ca'))(); // 从一开始就置位
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 0, '首条在构造期抛错：零通道调用');
    for (const id of ['job-s8ca', 'job-s8cb']) {
      const entry = ledger.jobs.get(id);
      assert.ok(entry.deliveredFact === null && entry.claimedBy === null, `${id} 整队回滚：事实空、认领撤销`);
      assert.notEqual(entry.buffer, '', `${id} 正文退回缓冲`);
    }
    assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 100, items: 0 }, '记账回到装配前');
    assert.equal(ledger.subjects.get(rig.OWNER).unclaimedSends.size, 0, '尾部零登记');
  } finally {
    warn.restore();
  }
});

hostTest('S9 忙路径接受点释放认领抛错：该条视为已接受，只回滚其后', async () => {
  const warn = captureWarn();
  const rig = sRig({ budget: 100, releaseFailsAt: 1 });
  try {
    const token = ledger.claimWait(rig.OWNER);
    await rig.readyJob('job-s9a', 'A'.repeat(60));
    await rig.readyJob('job-s9b', 'B'.repeat(20));
    await ledger.releaseWait(token, rig.OWNER);
    assert.equal(rig.calls.inject.length, 1, 'inject 恰 1 次：A 已入箱，抛错在接受点之后、B 未构造');
    const a = ledger.jobs.get('job-s9a');
    const b = ledger.jobs.get('job-s9b');
    const subject = ledger.subjects.get(rig.OWNER);
    assert.deepEqual(a.deliveredFact, { via: 'message' }, 'A 事实保持（修前整队回滚清空）');
    assert.equal(a.buffer, '', 'A 缓冲保持为空');
    assert.equal(a.claimedBy, null, 'A 认领已清（抛错点在认领清除之后）');
    assert.equal((subject.recoveries.get('job-s9a') ?? []).length, 0, 'A 的份额未登记（抛错在份额入册之前；按已知限制登记）');
    assert.equal(subject.unclaimedSends.size, 1, 'A 的尾部登记在册');
    assert.ok(b.deliveredFact === null && b.claimedBy === null, 'B 回滚：事实空、认领撤销');
    assert.equal(b.buffer, 'B'.repeat(20), 'B 正文退回缓冲');
    assert.deepEqual(bookOf(rig.OWNER), { spent: 60, spentItems: 1, remaining: 40, items: 1 }, '只退 B 的计费与名额');
    assert.ok(warn.lines.some((line) => line.includes('claim release refused')), '诊断行记录接受点抛错');
    // DELIVERY-LOG-01：A 已被宿主接受，日志不得把它写成整条发送失败。
    assert.ok(warn.lines.some((line) => line.includes('1/2 already accepted by the host')),
      '日志写明第 1 条已接受');
    assert.ok(!warn.lines.some((line) => line.includes('completion delivery for at-s-owner failed:')),
      '已接受形态不得写成 failed（误报发送失败）');
    await rrReview(rig);
    const texts = rig.calls.inject.map(messageText);
    assert.equal(occurrences(texts, 'A'.repeat(60)), 1, 'A 正文合计恰一次（修前回滚后再投：2 次）');
    assert.equal(occurrences(texts, 'B'.repeat(20)), 1, 'B 正文合计恰一次');
    assert.deepEqual(bookOf(rig.OWNER), { spent: 80, spentItems: 2, remaining: 20, items: 2 }, '接受后的记账＝两次装配');
  } finally {
    rig.restoreClock();
    warn.restore();
  }
});

hostTest('S10 空闲路径 followup 后释放认领抛错：零回滚、合并登记保留、逐 send 承接、截断续段仍可取', async () => {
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
    assert.deepEqual(bookOf(rig.OWNER), { spent: 200, spentItems: 2, remaining: 0, items: 2 }, '记账＝两次装配（修前退还整队：0／0／200／0）');
    assert.deepEqual(acceptedTail(rig), [1, 200, 2], '尾部 1 条：合并消息 id、200 字符、2 条目（修前合并登记被删：0 条）');
    assert.equal([...subject.unclaimedSends.keys()][0], merged.id, '合并消息的尾部登记在册');
    assert.ok(warn.lines.some((line) => line.includes('claim release refused')), '诊断行记录接受点抛错');
    // DELIVERY-LOG-01：整队合并消息已被宿主接受（followup 正常返回），日志须
    // 写明 2/2 已接受，不得写成发送失败。
    assert.ok(warn.lines.some((line) => line.includes('2/2 already accepted by the host')),
      '日志写明整队 2/2 已接受');
    assert.ok(!warn.lines.some((line) => line.includes('completion delivery for at-s-owner failed:')),
      '已接受形态不得写成 failed（误报发送失败）');
    // 领取合并消息、越过代边界（输入代记账按未领取尾部重置），再点名续取 B 的余段。
    const remainderB = b.buffer;
    rig.claimInbox();
    assert.equal(subject.unclaimedSends.size, 0, '领取后合并消息出册');
    rrStep(rig);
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

hostTest('RR-R16 同一份凭据连续两次回滚：缓冲不放大（盲测 A3 两腿）', async () => {
  for (const [label, length] of [['未截断腿', 60], ['截断腿', 150]]) {
    const rig = sRig({ budget: 100 });
    const token = ledger.claimWait(rig.OWNER);
    const original = aperiodic(length);
    const jobId = `job-rr16-${String(length)}`;
    await rig.readyJob(jobId, original);
    const batch = ledger.collectBatch(rig.OWNER, { triggerJobIds: [jobId] });
    assert.equal(batch.delivered.length, 1, `${label}前置：装配一条`);
    const entry = ledger.jobs.get(jobId);
    assert.deepEqual(bookOf(rig.OWNER), { spent: Math.min(length, 100), spentItems: 1, remaining: 100 - Math.min(length, 100), items: 1 },
      `${label}前置：装配扣减`);
    ledger.undoClaim(rig.OWNER, batch.delivered);
    assert.equal(entry.buffer, original, `${label}第一次回滚：缓冲＝原文`);
    assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 100, items: 0 }, `${label}第一次回滚：记账回到装配前`);
    ledger.undoClaim(rig.OWNER, batch.delivered);
    assert.equal(entry.buffer, original, `${label}第二次回滚：缓冲仍＝原文（修前未截断腿 120）`);
    assert.equal(entry.deliveredFact, null, `${label}事实空`);
    assert.equal(entry.claimedBy, null, `${label}认领撤销`);
    assert.deepEqual(bookOf(rig.OWNER), { spent: 0, spentItems: 0, remaining: 100, items: 0 }, `${label}第二次回滚：记账不变（RR-R8 的只退一次）`);
    await ledger.releaseWait(token, rig.OWNER);
  }
});

/**
 * RR-R6c／R6d 共用（复制 rr6YieldRollback）：持有的等待下备好两条就绪条目，
 * `releaseWait` 包装改为调原函数后给 `handles[0]` 的 `terminal.detail` 置一次性
 * 抛错访问器（`rr6c render boom`）——让出返回对象构造时读 `detail` 抛错一次，
 * 按让出出口（jobs.js／workflow.js）的真实路径触发返回构造段抛错。
 */
const rr6YieldConstructThrow = async (rig, startYield) => {
  const owner = rig.parent.id;
  const hold = ledger.claimWait(owner);
  const proofs = ['RR6_A_PAYLOAD', 'RR6_B_PAYLOAD']; // 载荷名沿用 rr6Review 的断言
  const handles = await Promise.all(proofs.map((proof, index) => rig.workflow.execute(
    { ...WF_ARGS, yield_ms: 20, meta: { name: `rr6c-${String(index)}`, description: `rr6c ${String(index)}` } },
    rig.exec())));
  proofs.forEach((proof, index) => rig.finisher(index, { proof }));
  const ready = () => handles.every((handle) => {
    const entry = ledger.jobs.get(handle.job_id);
    return entry !== undefined && entry.terminal !== null && entry.buffer !== '';
  });
  for (let tick = 0; tick < 300 && !ready(); tick += 1) await sleep(10);
  assert.ok(ready(), '两条就绪读入账本');
  const originals = handles.map((handle) => ledger.jobs.get(handle.job_id).buffer);
  const firstEntry = ledger.jobs.get(handles[0].job_id);
  const realDetail = firstEntry.terminal.detail;
  let thrown = false;
  const originalReleaseWait = ledger.releaseWait;
  let armed = false;
  ledger.releaseWait = async (...args) => {
    await originalReleaseWait.apply(ledger, args);
    if (armed) {
      armed = false;
      Object.defineProperty(firstEntry.terminal, 'detail', {
        configurable: true, enumerable: true,
        get() { if (!thrown) { thrown = true; throw new Error('rr6c render boom'); } return realDetail; }
      });
    }
  };
  const capture = captureAfterRollback(owner);
  try {
    armed = true;
    let caught = '';
    try {
      await startYield();
    } catch (error) {
      caught = String(error?.message ?? error);
    }
    assert.equal(caught, 'rr6c render boom', '调用以返回构造抛出的错误拒绝');
  } finally {
    ledger.releaseWait = originalReleaseWait;
    capture.restore();
  }
  assert.deepEqual(capture.readings, [{ spent: 0, spentItems: 0, remaining: 600, items: 0 }],
    '回滚退还：视图回到全额（修前返回构造抛错无回滚：读数为空、计费仍被占着）');
  handles.forEach((handle, at) => {
    const entry = ledger.jobs.get(handle.job_id);
    assert.ok(entry.deliveredFact === null && entry.claimedBy === null,
      `${entry.jobId} 回滚后事实为空、认领撤销（修前事实已置为 wait 交付、零投递）`);
    assert.equal(entry.buffer, originals[at], `${entry.jobId} 缓冲为原文`);
  });
  assert.equal(rig.injections.length, 0, '尚无复查、无投递');
  return { handles, hold, originals };
};

hostTest('RR-R6c 让出出口返回构造抛错（async_workflow 真实工具）：按真实装配回滚，同窗复查投出两条正文各恰一次、零说明', async () => {
  const rig = await buildRig('rr6c', [], { maxResultChars: 600 });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  try {
    const rollback = await rr6YieldConstructThrow(rig, () => rig.workflow.execute(
      { ...WF_ARGS, yield_ms: 20, meta: { name: 'rr6c-yield', description: 'rr6c yield' } }, rig.exec()));
    await rr6Review(rig, rollback);
  } finally {
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RR-R6d 让出出口返回构造抛错（async_run 真实工具）：按真实装配回滚，同窗复查投出两条正文各恰一次、零说明', async () => {
  const rig = await buildRig('rr6d', [], { maxResultChars: 600, runTool: true });
  const detachLedger = ledger.attachClaimedListener(rig.ctx);
  try {
    rig.setScript('setTimeout(function(){process.exit(0)},150)');
    const rollback = await rr6YieldConstructThrow(rig, () => rig.runTool.execute(
      { command: 'node rr6d', description: 'rr6d exits after 150ms', yield_ms: 20 }, rig.exec()));
    await rr6Review(rig, rollback);
    const running = rig.ctx.jobs.list(rig.parent.id).filter((row) => row.status === 'running');
    await untilTrue(() => running.every((row) => rig.ctx.jobs.list(rig.parent.id)
      .find((candidate) => candidate.id === row.id)?.status !== 'running'));
  } finally {
    detachLedger();
    await rig.dispose();
  }
});

hostTest('RR-R17 同一凭据先按正文回滚、再以恢复凭据形态进入 undoClaim：恢复分支先于 undone 守卫，身份校验照常生效', () => {
  // 守卫放在恢复分支之后这一结构性质，用自然形态观测不到：恢复凭据二次到达在
  // 现行代码下本就是零操作（退还由 refunded 单独把关；身份校验要作废的推进记录
  // 已随首次回滚出册——RC-AI-1 锚定「不动游标、新装配的推进记录保留」）。可观测
  // 的构造：同一凭据对象先以正文形态经产品自己的守卫回滚一次（打上 undone），
  // 再带上真实装配的恢复身份字段进入 undoClaim——恢复分支在前时身份校验照常
  // 回退游标；守卫挪到恢复分支之前时同一对象被拦下，游标与推进记录原样不动。
  // 装置同 RC-AI-1（真实装配链：stageRecovery＋collectBatch）。
  resetDeliveryLedger();
  const ctx = new Context();
  ledger.registerRow(ctx);
  try {
    const owner = `rr17-owner-${rcSuffix()}`;
    ledger.noteJobStarted(ctx, { maxResultChars: 250, agentLang: 'en' }, 'rr17-rec', owner);
    ledger.collectBatch(owner, { lang: 'en' }); // 建主体（空候选：零装配、零扣减）
    const subject = ledger.subjects.get(owner);
    subject.recoveries.set('rr17-rec', [
      { ord: 1, text: 'r'.repeat(400), partial: false, terminal: { status: 'completed' }, registeredAt: ledger.now(), returned: false, via: 'wait' }
    ]);
    subject.recoverySeqs.set('rr17-rec', 1);
    assert.equal(ledger.stageRecovery('rr17-rec', owner)?.tier, 1, '前置：份额可恢复');
    const rec = ledger.collectBatch(owner, { consumeRecovery: true, lang: 'en' }).delivered
      .find((one) => one.recovery === true);
    assert.ok(rec !== undefined && rec.chars === 250, '前置：首轮装配 [0,250)');
    const stream = subject.recoveryStreams.get('rr17-rec');
    assert.ok(stream !== undefined && stream.offset === 250 && stream.advances.length === 1,
      '前置：流在偏移 250、推进记录 1 条');
    // 同一凭据对象第一次到达：正文形态（不带 original，走前置退回分支），由守卫标记。
    ledger.noteJobStarted(ctx, { maxResultChars: 250, agentLang: 'en' }, 'rr17-txt', owner);
    const credential = { jobId: 'rr17-txt', text: '' };
    ledger.undoClaim(owner, [credential]);
    // 第二次到达：恢复凭据形态，身份字段取自真实装配的恢复条目。
    Object.assign(credential, {
      recovery: true, jobId: 'rr17-rec',
      recoveryOrd: rec.recoveryOrd, recoveryFrom: rec.recoveryFrom,
      recoveryInst: rec.recoveryInst, recoveryOffset: rec.recoveryOffset
    });
    ledger.undoClaim(owner, [credential]);
    const after = subject.recoveryStreams.get('rr17-rec');
    assert.ok(after.offset === 0 && after.advances.length === 0,
      '恢复分支先于守卫：身份校验照常回退游标到装配前、清推进记录（守卫挪前则被拦：仍为偏移 250、记录 1 条）');
  } finally {
    ledger.disposeRow(ctx);
  }
});
