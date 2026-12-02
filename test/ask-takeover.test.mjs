/**
 * 提问接管单测（需求 §4.2 提问接管与待答交互、§2.2.5 插话与通知通道；设计
 * §4.3 服务依赖与接线、§2.6 交付账目——判据 J1–J24 + E1–E8 + 变异）。
 *
 * ## 这条需求修的是什么
 *
 * 根 Agent 发 `ask_user_question` 时，人不在浏览器前 ⇒ 问题悬空到会话超时。需求 §4
 * 让本包两预设的提问在开关打开时浮上全局待答界面：窗口内作答原样回流、窗口耗尽
 * 放行（合成空选答案，不代答）、迟到作答以**通知形**（自声明 `source.kind` +
 * `form:'notice'` + `summary`，正文自含完整题目内容）经 `agent.followup()` 注入
 * （需求 §4.4）。总开关默认关——关时判定①恒不满足，零行为变化。
 *
 * ## 判据 → 各挡什么（J 编号与需求 §4 逐条对应）
 *
 * | 判据 | 挡的缺陷形态 |
 * |---|---|
 * | J1 开关关 → next()、注册表空 | 默认关被架空 ⇒ 未同意就劫持提问通道 |
 * | J2–J5 四条件缺一 → next()；agents 缺席仍接管 | 边界漏风 ⇒ 计划评审/标准预设也被接管 |
 * | J6 窗口内作答逐字段回流 | answers 形状漂移 ⇒ ask() 解析失败静默饿死 |
 * | J7 超时只含真实作答＋结算系统通知（en/zh） | 写 custom 冒充用户作答 ⇒ 回看记录谎报（ASK-TRANSCRIPT-STATUS-01） |
 * | J8 等待中 abort 形状 | ASK_ABORTED 被合成答案盖过 ⇒ 中止语义丢失 |
 * | J9 超时后 abort 无操作 | 监听器泄漏 ⇒ 悬空抛错或重复注入 |
 * | J10 齐答撤定时器、无双结 | 双结 ⇒ 两个 resolve 竞速，answers 互相覆盖 |
 * | J11 迟到作答 followup 恰一次、通知形、正文自含题目内容 | steer/inject 通道/重复注入/题目内容缺字段 ⇒ 插话判定误命中、死信、压缩后模型失忆 |
 * | J12 迟到忽略模板（自含题目内容） | 模板漂移 ⇒ 注入正文与词典脱钩 |
 * | J13 窗口内忽略不出答案项 | 忽略写进 custom ⇒ 谎报用户填写（状态由系统通知承载） |
 * | J14 state() 形状与递减 | 轮询数据形状漂移 ⇒ 客户端白屏 |
 * | J15 wire 对账 + 单层包裹 | 双重包裹 ⇒ 宿主收到 `{submission:{submission}}` |
 * | J66 结算系统通知两级送达 | 通知只调发送不进组稿队列 ⇒ 模型看不见状态事实 |
 * | J67 裸答案读法（空 answers/真实 custom） | 未答写 custom ⇒ 回看记录谎报用户填写 |
 * | J68 state RPC 暴露 statusGaps/statusPending | 白名单漏字段 ⇒ 验证侧读不到缺口通道（P2·71e656ec） |
 * | J16 座位只换呈现层 | 座位枚举漏进宿主管线 ⇒ J16 违约 |
 * | J17 卸载交还 next()；已结批不再交还 | 卸载吞批次/晚调 next ⇒ 悬死或幻影原生卡 |
 * | J18 客户端模型：准入控制/轮询/裸传/失败路径 | 包裹漂移、failed 静默 ⇒ 迟到答案无声丢失 |
 * | J19 面板渲染条件 + lostAnswers 计入 | 关/无题不消隐（无题只剩播报区，ASK-PANEL-EMPTY-01）、报错名单永不显示 |
 * | J-EMPTY-1–6 无题消隐与延迟撤下窗口 | 无题常驻空面板 ⇒ 违反需求 5.7.7「不保留面板入口」；窗口被 poll 截断、到期不重渲、窗口内新题误撤载体；无题→首题重挂播报区 ⇒ 首题播报回归（J51 扩断言）；到期回调 notify 先于撤下 ⇒ 监听器抛错时载体滞留 |
 * | J20 expired 批 TTL | 无限留列 ⇒ 内存与徽标双重无界 |
 * | J21 待答界面语言三档（auto 跟宿主） | auto 死写 en ⇒ 「恒英文」死角复发 |
 * | 单选替换 chips | 回退恒 toggle ⇒ 单选题可多选 |
 * | 注册 label 活词典 | label 硬编码 ⇒ 换语言不翻 |
 *
 * 替身约定：`fakeTimer` 记录武装/撤销（J10 断言撤销）；`fakeAgent.steer/followup/inject`
 * 三通道计数（J11 断言只有 followup 被调）；signal 用真 `AbortController`（事件语义与
 * 宿主一致，J8/J9 不自造中止形状）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { LATE_ANSWER_EVENT, LATE_ANSWER_SOURCE, USER_MESSAGE_SOURCE, watchLateAnswer, watchWakeSignal } from '../lib/interrupts.js';
import { resolveConfig } from '../lib/config.js';
import { seedSnapshot, clearSnapshot } from '../lib/settings.js';
import { t } from '../lib/text.js';
import { fakeCtx } from './_helpers.mjs';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';

// 宿主链动态守卫：`lib/ask-takeover.js`（→ `@deepseek-ai/dsh-llm` /
// `@deepseek-ai/dsh-typert-protocol`）与 `lib/host.js`（→ ask-takeover.js）在
// 离线形态缺席——依赖它们的用例自跳过并打印理由（ci.yml offline 作业的契约）；
// 其余用例（纯文本判据、客户端模型装载）离线照常跑。
const askModule = await loadOfflineSafe('../lib/ask-takeover.js');
const hostModule = await loadOfflineSafe('../lib/host.js');
const { AskBatchRegistry, AskTakeoverService, shouldTakeover, readSessionPreset, makeOperationId } = askModule ?? {};
// 结算状态通知判读本体与来源常量（零依赖模块）——离线照常跑。ASK_STATUS_SOURCE
// 只从宿主半边取时离线为 undefined，R30 判读会把结构化通知整体当成非状态通知而误红。
import { askTimeoutNoticeOf, askTargetOfItems, ASK_STATUS_SOURCE } from '../lib/ask-constants.mjs';
const { isPresetBound } = await loadOfflineSafe('../lib/descriptions.js');
const { applyHostHalf } = hostModule ?? {};
const hostTest = await hostTestFor('../lib/ask-takeover.js', '../lib/host.js');

const ROOT = resolve(import.meta.dirname, '..');

// 与运行时词典独立：逐字检查通知原文，防止待批措辞漂移。
const STATUS_TEXT = {
  en: {
    skip: (id) => `[Question status] The user chose to skip this question while the pending window was open.\nQuestion id: ${id}\nQuestion: 问题文本 ${id}`,
    timeout: (id) => `[Question status] The pending window ended without an answer to this question.\nQuestion id: ${id}\nQuestion: 问题文本 ${id}\nYou can still answer in the original session while the question is marked “Can still answer”. The agent gets a separate notice. Records more than 24 hours past the deadline are cleared only when the plugin handles a new batch of questions.`
  },
  zh: {
    skip: (id) => `［提问状态］用户在等待窗口内选择不答本题。\n问题 id：${id}\n题干：问题文本 ${id}`,
    timeout: (id) => `［提问状态］等待窗口已结束，本题未获作答。\n问题 id：${id}\n题干：问题文本 ${id}\n仍标为「可补答」时，可在原会话回答，答案会另行通知 Agent。下一批提问出现时，才会清除逾期超过 24 小时的记录。`
  }
};

// ── 替身 ───────────────────────────────────────────────────────────────────

/** 假 timer：记录每次武装与撤销（J10 的"定时器已撤"证据就是 `cancelled`）。 */
function fakeTimer() {
  const armed = [];
  return {
    timeout(fn, ms) {
      const entry = { fn, ms, cancelled: false };
      armed.push(entry);
      return () => { entry.cancelled = true; };
    },
    armed,
    /** 触发 armed 下标 index 处的定时器（默认 0；不跳过已撤销项——调用方按武装
     *  次序自己拿对下标，散见 J/K 各用例；K6 等处不经本方法、按 armed 项 .fn()
     *  直发）。 */
    fire(index = 0) {
      const entry = armed[index];
      assert.ok(entry !== undefined, '定时器必须已武装');
      entry.fn();
    }
  };
}

/** 假根 Agent：完整驱动侧——status（默认 running：接管时发问方
 * 本就在回合里）+ 收件箱两列表 + followup/inject/steer 三通道各记各的 + whenIdle
 * 空闲观察。followup 立即开跑（status → running）。finishTurn 按
 * 真机闩序重演：回合收尾**先**领取（claim）滞留件、**再**转 idle 释放 whenIdle
 * 等待者（dsh-agent-loop 870-875 do-while 的驱动边界顺序）——所以补醒观察醒来
 * 时正常路径下滞留件已被顺走；`claim:false` 才是末步竞态形态（滞留给观察发现）。 */
function fakeAgent(id = 'session-abc123def0', { status = 'running' } = {}) {
  const agent = {
    id,
    status,
    inbox: { nextTurn: [], nextStep: [] },
    steerCalls: [],
    followupCalls: [],
    injectCalls: [],
    idleWaiters: new Set()
  };
  agent.steer = (message) => { agent.steerCalls.push(message); agent.inbox.nextStep.push(message); };
  agent.followup = (message) => {
    agent.followupCalls.push(message);
    agent.inbox.nextTurn.push(message);
    if (agent.status === 'idle') agent.status = 'running';
  };
  agent.inject = (message) => { agent.injectCalls.push(message); agent.inbox.nextStep.push(message); };
  agent.whenIdle = () => {
    if (agent.status === 'idle') return Promise.resolve();
    return new Promise((resolve) => { agent.idleWaiters.add(resolve); });
  };
  /** 模拟宿主领取（claim）：整批取走 next-step，可选连取一条 next-turn。
   * `claim:false` = 末步竞态形态：回合收尾**没有**再领取一次（消息滞留）。 */
  agent.claimStep = ({ withTurn = false } = {}) => {
    const claimed = agent.inbox.nextStep.splice(0, agent.inbox.nextStep.length);
    if (withTurn && agent.inbox.nextTurn.length > 0) claimed.push(agent.inbox.nextTurn.shift());
    return claimed;
  };
  /** 回合边界：默认先领取再转 idle（正常收尾）；`claim:false` 模拟末步竞态滞留。 */
  agent.finishTurn = ({ claim = true } = {}) => {
    if (claim) agent.claimStep({ withTurn: true });
    agent.status = 'idle';
    for (const waiter of [...agent.idleWaiters]) waiter();
    agent.idleWaiters.clear();
  };
  return agent;
}

/** 微任务冲刷：补醒观察的 whenIdle 续段在微任务里跑完。 */
const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });

/** 三服务替身（判定②④的取数来源；preset/roots/抛错全可配）。roots 传
 *  'omit' 构造「agents 服务在场但 roots 方法缺席」形态（宿主 0.2.2-rc.2+
 *  改 initiator/lifecycle 机制后的真实形态）。 */
function fakeServices(agent, {
  preset = 'dsh-async', roots = null, presetThrows = false, rootThrows = false
} = {}) {
  return {
    sessions: { get: (id) => (id === agent.id ? { id } : undefined) },
    // 0.2.2 起预设读取走 agentPresets.presetForSession(session)（设计 §1.3）。
    agentPresets: { presetForSession: (session) => {
      if (presetThrows) throw new Error('preset read boom');
      return session.id === agent.id ? preset : undefined;
    } },
    agents: roots === null ? undefined
      : roots === 'omit' ? {}
        : { roots: () => {
          if (rootThrows) throw new Error('roots boom');
          return roots;
        } }
  };
}

/** 单题请求形状（questions + agent + signal）。 */
function makeRequest(agent, questions, extra = {}) {
  return { questions, agent, ...extra };
}
const Q = (id, extra = {}) => ({
  id,
  question: `问题文本 ${id}`,
  options: [{ label: '选项一' }, { label: '选项二' }],
  ...extra
});

/** 构造符合新 wire 契约（ASK-STALE-STATE-01，设计 §4.3）的动作载荷：共同字段
 * {action, sessionId, operationId, generation}——operationId 经 makeOperationId
 * 生成（带代标签与创建时刻，时刻取注册表自己的时钟：受理窗按服务端钟判，
 * 测试注入的小值假钟下用 Date.now 会被判超前超窗），generation 取注册表当前
 * 服务启动代。 */
function envelope(action, sessionId, registry, extra = {}) {
  const tag = String(registry.serviceGeneration).replace(/[^0-9a-zA-Z]/g, '').slice(0, 8) || 'x';
  return {
    action,
    sessionId,
    operationId: makeOperationId(tag, registry.now()),
    generation: registry.serviceGeneration,
    ...extra
  };
}

/** 注册表测试夹具（快速装配）：假 timer + 可变快照（默认窗口 5000 ms、en 档）；
 * clock 可注入——固定时钟会让时延恒 0、判据无区分度。
 * `#onExpiry` 有真期限复验（需求 §4.3：未到 expiresAt 的触发只重挂不结清）——
 * 冻结在 1_000_000 的裸假钟会让到期回调永远判「未到」。默认 timer 因此带
 * **自走钟**：`fire()` 把假钟推到该次武装的到期时刻，旧 J 族（纯 fire 驱动
 * 到期）零迁移；显式注入 clock 的用例（E 族/K13 后继）不受影响。
 * emit 默认记进 `emitted` 数组（J22 事件判据）。 */
function makeRegistry({ timeoutMs = 5000, agentLang = 'en', timer, clock } = {}) {
  let snapshot = { askTakeover: true, askTimeoutMs: timeoutMs, agentLang };
  const emitted = [];
  // `#onExpiry` 有真期限复验（需求 §4.3：未到 expiresAt 的触发只重挂不结清）——冻结在
  // 1_000_000 的裸假钟会让到期回调永远判「未到」。默认（未注入 timer）时给假
  // timer 配**自走钟**：fire() 把假钟推到该次武装的到期时刻，旧 J 族（纯 fire
  // 驱动到期）零迁移。注入 timer 的用例（E8 的调度钟）自带 dueAt 语义——包装
  // 层不得覆写其 entry.dueAt（否则把到期点改到过去，advance 陷入同步重挂环）。
  let fakeNow = 1_000_000;
  const effective = timer ?? (() => {
    const base = fakeTimer();
    return {
      armed: base.armed,
      timeout(fn, ms) {
        const disposer = base.timeout(fn, ms);
        const entry = base.armed[base.armed.length - 1];
        if (entry !== undefined) entry.dueAt = fakeNow + ms;
        return disposer;
      },
      fire(index = 0) {
        const entry = base.armed[index];
        if (entry?.dueAt !== undefined) fakeNow = Math.max(fakeNow, entry.dueAt);
        return base.fire(index);
      }
    };
  })();
  const registry = new AskBatchRegistry({
    timer: effective,
    readSnapshot: () => snapshot,
    emit: (name, payload) => { emitted.push({ name, payload }); },
    now: clock ?? (() => fakeNow)
  });
  return {
    registry,
    timer: registry.timer,
    emitted,
    setSnapshot: (next) => { snapshot = next; }
  };
}

/**
 * 挂真实宿主接线（`lib/host.js` 的 ask 子 scope），取回 waterfall 监听器本体。
 * J1–J5/J16 走这里——判定的 next() 语义只有在真实监听器里才是可观察行为。
 * services 透传进注入的子 scope（J16 判定②要读到预设；J1 在条件①短路，不需要）。
 */
function mountListener({ timer, clock, config, services }) {
  const f = fakeCtx();
  // 时钟挂在 timer 服务上（host 半边从 timer.now 可选读取——不新增 ctx 面）。
  if (clock !== undefined) timer.now = clock;
  f.ctx.timer = timer;
  const injectFns = new Map();
  f.ctx.inject = (list, fn) => { injectFns.set(list.join(','), fn); };
  f.ctx.effect = () => () => {};
  // 注意：ask 配置必须走 applyHostHalf 的**第二参**——attachSnapshotSource 会用它
  // 重播种模块快照（先 seedSnapshot 会被这次覆盖成 toolName-only 的默认关档）。
  applyHostHalf(f.ctx, resolveConfig(config));
  const askInject = injectFns.get('sessions,agentPresets,agents');
  assert.ok(typeof askInject === 'function', 'ask 三服务子 scope 必须注册');
  let captured = null;
  askInject({
    ...(services ?? {}),
    on: (event, listener, opts) => { captured = { event, listener, opts }; }
  });
  assert.ok(captured !== null, '子 scope 里必须挂 user-questions/request 监听');
  return captured;
}

// ── 判定序（J1–J5，经真实接线观察 next() 语义）────────────────────────────

hostTest('readSessionPreset＋isPresetBound（F3 范围判定基件，PRESET-BIND-01）：三态读取路径 + 名单匹配 + 失效安全方向＝关', () => {
  // 与 shouldTakeover 判定②同一条读取路径（sessions.get →
  // agentPresets.presetForSession(session)），供 lib/jobs.js 的 guardPresetFor／
  // 组稿纪律复用——三处口径必须一致。
  const scope = (preset, session = { id: 's1' }) => ({
    sessions: { get: (id) => (id === 's1' ? session : undefined) },
    agentPresets: { presetForSession: () => preset }
  });
  assert.equal(readSessionPreset(scope('dsh-async'), 's1'), 'dsh-async', '读得会话实际预设 id');
  assert.equal(readSessionPreset(scope('standard'), 's1'), 'standard', '非本包预设照常读得（匹配交名单）');
  assert.equal(readSessionPreset(scope('dsh-async'), 's-other'), undefined, '会话查无 ⇒ undefined');
  assert.equal(readSessionPreset({}, 's1'), undefined, '服务缺席 ⇒ undefined（失效安全＝关）');
  assert.equal(
    readSessionPreset({ sessions: { get: () => { throw new Error('boom'); } }, agentPresets: {} }, 's1'),
    undefined, '读取抛错 ⇒ undefined（不把异常泄给诊断路径）'
  );
  // 名单匹配（需求 9.4.1：按会话当前实际预设 ID 匹配）：缺席配置 → 默认两名单；
  // 显式名单决定归属；快照缺席回退默认（boundList 的缺席分支）。
  assert.equal(isPresetBound(undefined, 'dsh-async'), true, '快照缺席 → 默认名单含主预设');
  assert.equal(isPresetBound(undefined, 'rwkv'), false, '快照缺席 → 默认名单不含自建预设');
  assert.equal(isPresetBound({ boundPresets: ['rwkv'] }, 'rwkv'), true, '显式名单匹配自建预设');
  assert.equal(isPresetBound({ boundPresets: ['rwkv'] }, 'dsh-async'), false, '显式名单不再含内置主预设（未选预设天然隔离）');
  assert.equal(isPresetBound({ boundPresets: [] }, 'dsh-async'), false, '空名单＝解除全部绑定');
  assert.equal(isPresetBound({ boundPresets: [] }, 'rwkv'), false, '空名单对任何预设都不匹配');
  assert.equal(isPresetBound({ boundPresets: 'oops' }, 'dsh-async'), true, '非数组名单折回默认（快照在场恒为数组的回退形态）');
});

hostTest('P12（PRESET-BIND-01）：shouldTakeover 按名单匹配——无预设/读取失败不误匹配', () => {
  const agent = fakeAgent();
  // 名单内自建预设（rwkv）→ 接管；名单外预设 → 原生；null/抛错 → 原生（不误匹配）。
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { preset: 'rwkv' }), { askTakeover: true, boundPresets: ['rwkv'] }
  ).takeover, true, '名单内自建预设 → 接管（无须行声明）');
  for (const preset of ['dsh-standard', 'code-review', null]) {
    assert.equal(shouldTakeover(
      makeRequest(agent, [Q('q1')]), fakeServices(agent, { preset }), { askTakeover: true, boundPresets: ['rwkv'] }
    ).takeover, false, `名单外预设 ${String(preset)} → 原生`);
  }
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { presetThrows: true }), { askTakeover: true, boundPresets: ['rwkv'] }
  ).takeover, false, '投影读取抛错 → 原生（不猜）');
  // 名单移除内置预设后，内置预设会话交还原生（取消绑定的语义）。
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { preset: 'dsh-async' }), { askTakeover: true, boundPresets: ['rwkv'] }
  ).takeover, false, '名单不含 dsh-async → 该预设会话走原生');
});

hostTest('P10（PRESET-BIND-01）：绑定名单与 askTakeover 开关正交——名单在、开关关仍零接管', () => {
  const agent = fakeAgent();
  // 名单含会话预设，但总开关关（判定①先于预设判定）→ 原生：名单只定范围，不代替开关。
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { preset: 'rwkv' }), { askTakeover: false, boundPresets: ['rwkv'] }
  ).takeover, false, '开关关 → 原生（名单不越权开启）');
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { preset: 'rwkv' }), { boundPresets: ['rwkv'] }
  ).takeover, false, '开关缺席（非字面 true）→ 原生');
});

hostTest('J1：总开关关 → next() 被调、零接管（默认关 = 零行为的接线侧证据）', () => {
  try {
    const timer = fakeTimer();
    const { listener, opts } = mountListener({
      timer, config: { toolName: 'async_run', askTakeover: false }
    });    assert.deepEqual(opts, { prepend: true }, '监听必须 prepend 抢在原生转发器之前');
    const agent = fakeAgent();
    let nextArg = null;
    const next = () => { nextArg = 'called'; return 'native-result'; };
    const request = makeRequest(agent, [Q('q1')]);
    const result = listener(request, next);
    assert.equal(nextArg, 'called', '开关关 ⇒ 交还原生链');
    assert.equal(result, 'native-result', '返回值 = next() 的返回值（不吞不改）');
    assert.equal(timer.armed.length, 0, '定时器零武装——注册表零批次');
  } finally {
    clearSnapshot();
  }
});

hostTest('J2–J5：四条件逐一缺一 → 原生；agents 缺席仍接管（三态第三态）', () => {
  const agent = fakeAgent();
  // ② 无 agent：
  assert.equal(shouldTakeover({ questions: [Q('q1')] }, fakeServices(agent), { askTakeover: true }).takeover, false,
    '无 agent 的编程式请求 → 原生');
  // ③ plan-review intent：
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1', { intent: { kind: 'plan-review' } })]),
    fakeServices(agent), { askTakeover: true }
  ).takeover, false, '计划评审批次 → 原生（需求 4.2：审批与计划评审不被接管）');
  // ② 非本包预设（null = 投影缺席；undefined 会被解构默认值吃掉）：
  for (const preset of ['dsh-standard', 'code-review', null]) {
    assert.equal(shouldTakeover(
      makeRequest(agent, [Q('q1')]), fakeServices(agent, { preset }), { askTakeover: true }
    ).takeover, false, `预设 ${String(preset)} → 原生`);
  }
  // ② 预设读取抛错 → 保守原生：
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { presetThrows: true }), { askTakeover: true }
  ).takeover, false, '投影读取抛错 → 原生（不猜）');
  // ④ 非根：
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { roots: [fakeAgent('other')] }), { askTakeover: true }
  ).takeover, false, '不在根表 → 原生');
  // ④ roots 读取抛错 → 保守原生：
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { roots: [agent], rootThrows: true }), { askTakeover: true }
  ).takeover, false, '根复验抛错 → 原生');
  // ④ agents 服务缺席 → 冗余防线缺席不挡接管：
  const absentAgents = fakeServices(agent, { roots: null });
  assert.equal(absentAgents.agents, undefined, '替身侧：agents 服务缺席');
  assert.equal(shouldTakeover(makeRequest(agent, [Q('q1')]), absentAgents, { askTakeover: true }).takeover, true,
    'agents 缺席 + 其余条件全过 → 接管');
  // ④ agents 服务在场但 roots 方法缺席（宿主 0.2.2-rc.2+ 形态：改 initiator/
  //  lifecycle 机制、方法下线）→ 与服务缺席同归「防线不可用」，跳过复验接管
  //（方法缺席不得误判成「非根」短路拒接管——rc.2–rc.5 实例验证定案的静默失效）。
  const methodAbsent = fakeServices(agent, { roots: 'omit' });
  assert.equal(typeof methodAbsent.agents?.roots, 'undefined', '替身侧：roots 方法缺席');
  assert.equal(shouldTakeover(makeRequest(agent, [Q('q1')]), methodAbsent, { askTakeover: true }).takeover, true,
    'roots 方法缺席 + 其余条件全过 → 接管（防线不可用不挡）');
  // 全过（含根）→ 接管并带 agent：
  const verdict = shouldTakeover(
    makeRequest(agent, [Q('q1')]), fakeServices(agent, { roots: [agent] }), { askTakeover: true }
  );
  assert.equal(verdict.takeover, true, '四条件全过 → 接管');
  assert.equal(verdict.agent, agent, '接管判定携带 agent（迟注通道要用）');
  // 本包两预设字符串逐字（同串判据）：
  for (const preset of ['dsh-async', 'dsh-async-create']) {
    assert.equal(shouldTakeover(
      makeRequest(agent, [Q('q1')]), fakeServices(agent, { preset }), { askTakeover: true }
    ).takeover, true, `预设 ${preset} → 接管`);
  }
});

hostTest('J2b（保守分流，需求 §4.1/设计 §4.1）：带 wait 或任一非普通 intent 的批次整批交还——只有无 wait 的普通 legacy ask 才接管', () => {
  const agent = fakeAgent();
  const services = fakeServices(agent, { roots: [agent] });
  const snapshot = { askTakeover: true };
  // ① 带 wait（限时提问 / 经 wait.callId 阻断等待的提问）→ 整批原生：
  for (const [name, wait] of [
    ['wait.timed（限时提问）', { kind: 'timed', until: 123_456 }],
    ['wait.callId（阻断等待中的提问）', { callId: 'call-1' }],
    ['wait 其他形态（不逐 kind 枚举）', { kind: 'future-shape' }]
  ]) {
    assert.equal(shouldTakeover(makeRequest(agent, [Q('q1')], { wait }), services, snapshot).takeover,
      false, `${name} → 原生`);
  }
  // wait 显式 null（宿主对普通 ask 的序列化形态之一）→ 不触发分流：
  assert.equal(shouldTakeover(makeRequest(agent, [Q('q1')], { wait: null }), services, snapshot).takeover,
    true, 'wait: null 的普通 ask → 接管（分流只认在场非 null）');
  // ② 任一题带 intent（approval / plan-review / 其他宿主形态）→ 整批原生：
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1', { intent: { kind: 'approval', payload: { target: '/tmp/x' } } })]),
    services, snapshot
  ).takeover, false, 'approval intent 单题批次 → 原生');
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1'), Q('q2', { intent: { kind: 'plan-review' } })]), services, snapshot
  ).takeover, false, '普通题＋intent 题混合批次 → 整批原生（保守按整批判）');
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1', { intent: { kind: 'host-future-kind' } })]), services, snapshot
  ).takeover, false, '未知 intent kind → 原生（不逐 kind 枚举，在场即交还）');
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1', { intent: {} })]), services, snapshot
  ).takeover, false, 'intent 无 kind 字段 → 原生（intent 在场即非普通题标记）');
  // ③ 反例（不误伤）：无 wait、无 intent 的普通单选/多选题照常接管。
  assert.equal(shouldTakeover(makeRequest(agent, [Q('q1')]), services, snapshot).takeover, true,
    '普通单题 → 接管（分流不扩大）');
  assert.equal(shouldTakeover(
    makeRequest(agent, [Q('q1', { multiSelect: true }), Q('q2', { multiSelect: true })]), services, snapshot
  ).takeover, true, '普通多选题多题批次 → 接管');
  // ④ 接线层（mountListener）：wait 批次走监听器路径 → next() 被调、返回原生值、零武装。
  try {
    const timer = fakeTimer();
    const { listener } = mountListener({ timer, config: { toolName: 'async_run', askTakeover: true } });
    let nextArg = null;
    const next = () => { nextArg = 'called'; return 'native-wait-result'; };
    const result = listener(makeRequest(agent, [Q('q1')], { wait: { callId: 'call-9' } }), next);
    assert.equal(nextArg, 'called', 'wait 批次在监听器层交还原生链');
    assert.equal(result, 'native-wait-result', '返回值 = next() 的返回值');
    assert.equal(timer.armed.length, 0, 'wait 分流零登记——注册表零批次、零定时器');
  } finally {
    clearSnapshot();
  }
});

// ── 窗口内路径（J6/J10/J13/J14）────────────────────────────────────────────

hostTest('J6：窗口内作答 → answers 逐字段原样回流（selected/custom 逐字）', async () => {
  const agent = fakeAgent();
  const { registry } = makeRegistry();
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent, () => ({ late: true }));
  const state = registry.stateItems();
  assert.equal(state.items.length, 1, '接管即入列');
  const delivered = registry.submitAnswer({
    batchId: state.items[0].batchId, questionId: 'q1',
    selected: [1], custom: '补充说明'
  });
  assert.equal(delivered, 'delivered');
  const answers = await pending;
  assert.deepEqual(answers, {
    answers: [{ id: 'q1', selected: ['选项二'], custom: '补充说明' }]
  }, ' 形状：id/selected/custom 逐字段原样');
  assert.equal(registry.batches.size, 0, '齐答出列');
});

hostTest('J10：多题齐答提前结清 → 定时器撤销、混合形状、无双结', async () => {
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
  const { items } = registry.stateItems();
  const byQ = Object.fromEntries(items.map((item) => [item.questionId, item.batchId]));
  registry.submitAnswer({ batchId: byQ.q1, questionId: 'q1', selected: [0] });
  // J13：窗口内忽略 → 不出答案项（状态事实由结算系统通知承载）。
  registry.submitIgnore({ batchId: byQ.q2, questionId: 'q2' });
  assert.equal(timer.armed.length, 1, '接管武装恰一个定时器');
  assert.equal(timer.armed[0].cancelled, true, '齐答结清在同一同步段撤销定时器（防双结）');
  const answers = await pending;
  assert.deepEqual(answers, {
    answers: [
      { id: 'q1', selected: ['选项一'], custom: undefined }
    ]
  }, '混合真实作答＋窗口内跳过 ⇒ 只含真实答案项（跳过状态由系统通知承载）');
  const notice = agent.injectCalls.find((m) => m.source?.kind === ASK_STATUS_SOURCE);
  assert.ok(notice !== undefined, '齐答结清同样交付结算系统通知（q2 忽略 → 独立载体在场）');
  assert.equal(notice.content[0].text,
    STATUS_TEXT.en.skip('q2'), '通知只含逐题状态原文（含题号与题干）');
  assert.equal(notice.source.form, 'system-notice', 'form=system-notice（系统定性）');
  assert.equal(notice.source.summary, t('en', 'ask.statusSummary', { count: 1 }), '聚合 summary 计数 1');
  assert.equal(registry.batches.size, 0, '结清出列');
  timer.fire(0); // 已撤销的定时器被外部误触发也不得双结——resolve 幂等由 settled 护栏保证。
  assert.equal(registry.batches.size, 0, '误触发无副作用（批次已不在）');
});

hostTest('J14：state() 载荷形状 + 作答递减 + 清零出列 + expired 批留列', async () => {
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  registry.take(makeRequest(agent, [Q('q1', { multiSelect: true }), Q('q2')]), agent);
  let state = registry.stateItems();
  assert.equal(state.items.length, 2, '两题各一条');
  const first = state.items[0];
  assert.deepEqual(
    ['batchId', 'sessionId', 'questionId', 'question', 'options', 'multiSelect', 'receivedAt', 'expiresAt', 'phase'],
    Object.keys(first)
  , '载荷字段集合 = 批记录投影（设计 §4.1；无 paused 键）');
  assert.equal(first.sessionId, agent.id, 'sessionId = agent.id（分组与跳转键）');
  assert.equal(first.question, '问题文本 q1');
  assert.deepEqual(first.options, [{ label: '选项一' }, { label: '选项二' }]);
  assert.equal(first.multiSelect, true, 'multiSelect 透传（客户端 chips 语义要用）');
  assert.equal(state.items[1].multiSelect, false, '缺省 multiSelect 归一为 false');
  assert.equal(first.receivedAt, 1_000_000, 'receivedAt = 接管时刻（假钟锚定）');
  assert.equal(first.expiresAt, 1_005_000, 'expiresAt = receivedAt + 窗口（5000 ms 配置）');
  assert.equal(first.phase, 'open');
  assert.equal(typeof state.serverNow, 'number', 'serverNow 在场（客户端时差校准）');

  registry.submitAnswer({ batchId: first.batchId, questionId: 'q1', selected: [0] });
  state = registry.stateItems();
  assert.equal(state.items.length, 1, '作答即递减（open 题才上屏）');
  assert.equal(state.items[0].questionId, 'q2');

  timer.fire(0); // 超时放行（q2 open ⇒ expired 留列）
  await Promise.resolve();
  state = registry.stateItems();
  assert.equal(state.items.length, 1, 'expired 批的 open 题仍上屏（迟到作答入口）');
  assert.equal(state.items[0].phase, 'expired', 'phase 转 expired');
});

hostTest('F4：到期后回调未及的提交必须复查真期限——按 gone 走迟到路径，不翻案', async () => {
  // 竞态窗口：真钟已越过 expiresAt、到期回调尚未 fire（timer 排队/宿主繁忙）。
  // 提交入口若只看批 phase（还是 open），会把过期提交当 delivered、用迟到答案
  // 翻案一个已该超时放行的批——提交前必须复查 now >= expiresAt（需求 §4.3）。
  const agent = fakeAgent('s-f4');
  let clockNow = 1_000_000;
  const { registry } = makeRegistry({ clock: () => clockNow });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  const batchId = items[0].batchId;
  assert.equal(items[0].expiresAt, 1_005_000, '前置：到期点 = 1_000_000 + 5000 窗口');

  clockNow = 1_005_001; // 真钟越过窗口；到期回调全程不 fire（竞态窗口敞开）
  assert.equal(
    registry.submitAnswer({ batchId, questionId: 'q1', selected: [0] }),
    'gone',
    '过期批的提交按 gone 退回——不得冒充 delivered 用迟到答案翻案'
  );
  assert.equal(
    registry.submitIgnore({ batchId, questionId: 'q1' }),
    'gone',
    '忽略入口同样复查真期限（两条提交路径一个口径）'
  );

  const settled = await pending;
  assert.ok(Array.isArray(settled.answers), '批经 expire 结清（幂等——两次提交只结一次）');
  assert.deepEqual(
    settled.answers.map((a) => [a.id, a.selected]),
    [],
    '超时不代答（未答题不出答案项——空答案集），不是被迟到提交改写'
  );
  const state = registry.stateItems();
  assert.equal(state.items[0].phase, 'expired', '批相转 expired——迟到作答入口仍可见');
});

// ── 超时与中止（J7/J8/J9）──────────────────────────────────────────────────

hostTest('J7：超时 → answers 只含真实作答（en/zh 两档；未答题不出项）＋结算系统通知在场', async () => {
  for (const agentLang of ['en', 'zh']) {
    const agent = fakeAgent();
    const { registry, timer } = makeRegistry({ agentLang });
    const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
    const { items } = registry.stateItems();
    // 窗口内答掉 q1：结算只含真实作答（q2 未答＝不出答案项）。
    registry.submitAnswer({ batchId: items[0].batchId, questionId: 'q1', selected: [1] });
    timer.fire(0);
    const settled = await pending;
    assert.deepEqual(settled.answers,
      [{ id: 'q1', selected: ['选项二'], custom: undefined }],
      `${agentLang}：部分作答 ⇒ 只含真实答案项`);
    const notice = agent.injectCalls.find((m) => m.source?.kind === ASK_STATUS_SOURCE);
    assert.ok(notice !== undefined, `${agentLang}：结算系统通知在场（独立载体）`);
    assert.equal(notice.content[0].text, STATUS_TEXT[agentLang].timeout('q2'),
      `${agentLang}：通知只投递超时原文，含题号和题干`);
    assert.equal(notice.source.form, 'system-notice', `${agentLang}：form=system-notice（系统定性）`);
    assert.equal(notice.source.system, true, `${agentLang}：source 标系统（非用户发言形态）`);
    assert.ok(notice.content[0].text.includes(agentLang === 'zh' ? '超过 24 小时' : 'more than 24 hours'),
      `${agentLang}：超时通知写明只清超时超过 24 小时的记录（惰性清扫条件，防再省略）`);
  }
});

hostTest('J8：等待中 abort → ASK_ABORTED 形状拒绝，合成答案不出现', async () => {
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const controller = new AbortController();
  const pending = registry.take(makeRequest(agent, [Q('q1')], { signal: controller.signal }), agent);
  controller.abort();
  await assert.rejects(pending, (error) => {
    assert.equal(error.name, 'UserQuestionError');
    assert.equal(error.code, 'ASK_ABORTED');
    assert.equal(error.message, 'ask_user_question was aborted before the user answered');
    return true;
  }, '拒绝形状 = ASK_ABORTED 还原锚（restoreUserQuestionError 逐字消费）');
  assert.equal(timer.armed[0].cancelled, true, '中止路径撤销定时器');
  assert.equal(registry.batches.size, 0, '中止出列');
  // 入口即中止（接管时 signal 已 aborted）同形状：
  const controller2 = new AbortController();
  controller2.abort();
  const pending2 = registry.take(makeRequest(fakeAgent('s2'), [Q('q1')], { signal: controller2.signal }), agent);
  await assert.rejects(pending2, (error) => error.code === 'ASK_ABORTED', '入口中止同形状');
});

hostTest('J9：超时后 abort → 无操作（监听器已摘的证据）', async () => {
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const controller = new AbortController();
  const pending = registry.take(makeRequest(agent, [Q('q1')], { signal: controller.signal }), agent);
  timer.fire(0);
  const settled = await pending;
  assert.equal(settled.answers.length, 0, '超时已放行（整批未答＝空答案集——显式结果，非失败）');
  // 超时后 abort：finishAbort 若仍挂着会把已 resolve 的批次再 reject（不可达路径）——
  // 可观察结果是「不抛、不注入、批次仍留列供迟到作答」。
  controller.abort();
  assert.equal(registry.batches.size, 1, 'expired 批仍留列（迟到作答入口未被中止冲掉）');
  assert.equal(agent.steerCalls.length, 0, '零注入');
});

// ── 迟到作答（J11/J12：按状态选通道，用户裁定）──────────────────

hostTest('J11-a：运行中投递 → inject 恰一次、通知形（自声明 kind + form/summary/questionId）、正文自含题目内容', async () => {
  const agent = fakeAgent(); // 默认 running（接管时发问方在回合里；超时放行后仍在收尾）
  const { registry, timer, emitted } = makeRegistry({ agentLang: 'zh' });
  const pending = registry.take(makeRequest(agent, [Q('q1', { multiSelect: true })]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  const settled = await pending;
  assert.equal(settled.answers.length, 0, '超时已放行（整批未答＝空答案集，非失败）');

  const outcome = registry.submitLate({
    batchId: items[0].batchId, questionId: 'q1', kind: 'answer',
    selected: [0, 1], custom: '注意顺序'
  });
  assert.equal(outcome, 'late');
  // 方法名断言（可失败判据，通道选择）：运行中 → inject——折入下一领取点，
  // 同窗口多条由宿主整批领取；followup 会在运行中开新回合（串行多回合，
  // 实测病灶），steer 会伪装用户插话（插话判定命中）。
  assert.equal(agent.injectCalls.length, 2, '运行中 → inject 两次（先超时状态通知、后迟到作答）');
  assert.equal(agent.followupCalls.length, 0, '运行中 → followup 零调用（不串行开新回合）');
  assert.equal(agent.steerCalls.length, 0, 'steer 零调用（通知形不走插话通道）');
  const message = agent.injectCalls[agent.injectCalls.length - 1];
  assert.ok(agent.inbox.nextStep.includes(message), '落点 next-step（下一领取点整批领取）');
  // kind 断言 + 互斥：自声明串，≠ 'user'——改回 'user' 时这条与 wait 侧互斥联测都红。
  assert.equal(message.source.kind, LATE_ANSWER_SOURCE,
    'source.kind = 本包自声明串（与 interrupts.js 同源导入）');
  assert.notEqual(message.source.kind, USER_MESSAGE_SOURCE, '与用户插话判定字面互斥（需求 4.4：插话判定不得误命中）');
  assert.equal(message.source.form, 'notice', 'form=notice（通知形）');
  assert.equal(message.source.questionId, 'q1', 'questionId 进 source（待读登记配对与唤醒题号）');
  const expectedSummary = t('zh', 'ask.lateSummary', {
    qid: 'q1',
    answer: '选项一、选项二；自定义回答：注意顺序'
  });
  assert.equal(message.source.summary, expectedSummary, 'summary = 一句话作答摘要（词典模板，含题号；与正文同一组实际答案）');
  assert.equal(message.content[0].type, 'text');
  // 正文自含完整题目内容（用户裁定）：稳定 id / 题干全文 / 选项标签全集 /
  // multiSelect / 作答（已选预设项 + 自定义回答**并列**）/ 时延——逐字段断言，
  // 删任一字段必红；自定义是独立答案条目，不是预设答案的附加说明。
  const expectedAnswer = '选项一、选项二；' + t('zh', 'ask.lateCustomAnswer', { custom: '注意顺序' });
  const expectedText = t('zh', 'ask.lateAnswer', {
    qid: 'q1',
    question: '问题文本 q1',
    options: '选项一、选项二',
    multiSelect: 'true',
    answer: expectedAnswer,
    // 自走钟：fire(0) 把假钟推到到期时刻（receivedAt+5000）——时延即窗口长度。
    delay: 5
  });
  assert.equal(message.content[0].text, expectedText, '正文 = 词典模板逐字（自含题目内容全字段）');
  const text = message.content[0].text;
  assert.match(text, /\[迟到作答\]/, '锚句在场');
  for (const field of ['q1', '问题文本 q1', '选项一', '选项二', 'multiSelect=true', '注意顺序']) {
    assert.ok(text.includes(field), `自含字段在场：${field}`);
  }
  assert.match(text, /时延/, '时延字段在场（提问时间或时延——需求 §4.4 的时间信息）');
  // 唤醒事件已发（投递被宿主接受之后才发——设计 §4.4 投递次序先于唤醒判定；
  // 载荷细节 J22 专项）。
  assert.equal(emitted.length, 1, '事件恰一次');
  // 同一题二次提交 → gone，不重复注入：
  assert.equal(
    registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
    'gone'
  );
  assert.equal(agent.injectCalls.length, 2, '同一题二次提交 → gone，不重复注入（仍只有状态通知＋首条迟到作答）');

  // en 批的分隔符：
  const agent2 = fakeAgent('s-en');
  const { registry: registry2, timer: timer2 } = makeRegistry({ agentLang: 'en' });
  const pending2 = registry2.take(makeRequest(agent2, [Q('q9')]), agent2);
  const items2 = registry2.stateItems().items;
  timer2.fire(0);
  await pending2;
  registry2.submitLate({ batchId: items2[0].batchId, questionId: 'q9', kind: 'answer', selected: [0, 1] });
  assert.match(agent2.injectCalls[agent2.injectCalls.length - 1].content[0].text, /选项一, 选项二/, 'en 标签以逗号空格相接');
});

hostTest('J24（A10）：选项说明进通知正文——同标签异说明不丢差异；无说明选项不拼空', async () => {
  // 互异标签配不同操作/风险说明：只拼 label 会让「重建/重启」这类近似标签的
  // 真实区别消失（通知自含完整题目，不依赖旧工具调用记忆——用户裁定）。同标签
  // 异说明按联合唯一放行，通知保留两条说明不合并。
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry({ agentLang: 'zh' });
  const q = Q('qd', {
    multiSelect: true,
    options: [
      { label: '执行', description: '立即运行，不可撤销' },
      { label: '执行', description: '先出计划，等待批准' },
      { label: '跳过' }
    ]
  });
  const pending = registry.take(makeRequest(agent, [q]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  const outcome = registry.submitLate({
    batchId: items[0].batchId, questionId: 'qd', kind: 'answer',
    selected: [0, 2]
  });
  assert.equal(outcome, 'late');
  const message = agent.injectCalls[agent.injectCalls.length - 1];
  const text = message.content[0].text;
  // 两条同标签的说明都在场（丢了任一条就无法区分用户选的是哪种「执行」）。
  assert.ok(text.includes('执行：立即运行，不可撤销'), '说明一在场（zh 冒号连接）');
  assert.ok(text.includes('执行：先出计划，等待批准'), '说明二在场——同标签异说明不合并');
  assert.ok(text.includes('跳过、') || text.includes('跳过\n'), '无说明选项照常拼入（不残留空说明连接符）');
  assert.doesNotMatch(text, /跳过：/, '无 description 的选项不拼「：」');
  assert.ok(text.includes('multiSelect=true'), '多选属性在场');
  // RA-OPTION-IDENTITY：selected=[0,2]（第一个「执行」＋「跳过」）；答案行用
  // 「标签＋说明」复合串逐字对照选项行——同标签差异不靠猜，与 summary 同一组。
  const expectedAnswer = '执行：立即运行，不可撤销、跳过';
  assert.ok(text.includes(expectedAnswer), '答案行复合串定位第一个「执行」（与选项行逐字对照）');
  assert.equal(message.source.summary, t('zh', 'ask.lateSummary', { qid: 'qd', answer: expectedAnswer }),
    'summary 与正文表达同一组实际答案（复合串）');
  assert.match(text, /时延/, '时间信息在场');

  // en 档：说明用 ": " 连接，选项间仍是 ", "。
  const agentEn = fakeAgent('s-en24');
  const { registry: regEn, timer: timEn } = makeRegistry({ agentLang: 'en' });
  const qEn = Q('qe', {
    options: [
      { label: 'Run', description: 'executes immediately' },
      { label: 'Skip' }
    ]
  });
  const pendingEn = regEn.take(makeRequest(agentEn, [qEn]), agentEn);
  const itemsEn = regEn.stateItems().items;
  timEn.fire(0);
  await pendingEn;
  regEn.submitLate({ batchId: itemsEn[0].batchId, questionId: 'qe', kind: 'answer', selected: [0] });
  const textEn = agentEn.injectCalls[agentEn.injectCalls.length - 1].content[0].text;
  assert.ok(textEn.includes('Run: executes immediately'), 'en 说明用冒号空格连接');
  assert.ok(textEn.includes('Skip,') || textEn.includes('Skip\n'), '无说明选项照常拼入');
  assert.doesNotMatch(textEn, /Skip:/, '无 description 不拼冒号');
});

hostTest('J11-b：空闲且无未领取的本包投递 → followup 恰一次（唤醒开回合，单条也立即）', async () => {
  const agent = fakeAgent('s-idle', { status: 'idle' });
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;

  const outcome = registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  assert.equal(outcome, 'late');
  assert.equal(agent.followupCalls.length, 1, '空闲 → 超时状态通知经 followup（settle 时刻可读、无未领取——立即唤醒）');
  assert.equal(agent.followupCalls[0].source.kind, ASK_STATUS_SOURCE, '先到的是状态通知（按批聚合一条）');
  assert.equal(agent.injectCalls.length, 1, '随后的迟到作答走 inject（followup 已把 agent 转运行中，并入下一领取点）');
  assert.ok(agent.inbox.nextTurn.includes(agent.followupCalls[0]), '通知落点 next-turn（自开回合领取）');
  assert.equal(agent.status, 'running', 'followup 已开跑（假 agent 镜像 wakeDriver 同步分支）');
  // 同批第二题此时已"运行中"→ 并入该回合下一领取点（inject）：
  assert.equal(
    registry.submitLate({ batchId: items[0].batchId, questionId: 'q2', kind: 'answer', selected: [0] }),
    'gone', '（单题批出列即删——gone）'
  );
});

hostTest('J11-c：同窗口多条（运行中）→ 全部 inject 同落 next-step，一个领取点整批领走', async () => {
  const agent = fakeAgent('s-batch'); // running
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2'), Q('q3')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  for (const qid of ['q3', 'q1', 'q2']) { // 乱序到达
    assert.equal(registry.submitLate({ batchId: items[0].batchId, questionId: qid, kind: 'answer', selected: [0] }), 'late');
  }
  assert.equal(agent.injectCalls.length, 4, '四条 inject（超时状态通知按批聚合一＋三条迟到作答）');
  assert.equal(agent.followupCalls.length, 0, '零 followup（不串行开三个回合）');
  assert.equal(agent.inbox.nextStep.length, 4, '四条同落 next-step 列表');
  const claimed = agent.claimStep({ withTurn: false }); // 一个领取点：整批
  assert.equal(claimed.length, 4, '单个领取点整批领取四条（插件不建队列——批次是宿主语义）');
});

hostTest('J11-d：空闲但自家 followup 尚未开跑（收件箱有未领取的本包通知）→ 后到者改走 inject，由闩住回合顺走、不补醒', async () => {
  const agent = fakeAgent('s-latch', { status: 'idle' });
  // 构造空窗口：一条本包通知已 followup（落 next-turn）但回合尚未开跑（wake 被
  // maintenance 闩住——宿主 856 行语义；假 agent 直接按未开跑形态摆）。
  agent.inbox.nextTurn.push({ source: { kind: LATE_ANSWER_SOURCE, form: 'notice', summary: 's-older', questionId: 'q0' } });
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  assert.equal(registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] }), 'late');
  assert.equal(agent.injectCalls.length, 2, '空窗口：超时状态通知与迟到作答都走 inject（由闩住的那个回合首次领取顺走）');
  // 状态通知（inject 路、空闲未领取）正常接受也登记待领观察——观察在 await
  // pending 的微任务里先跑（agent 空闲），对账仍待领 → 补醒恰一条（催领条，
  // 开新回合领取滞留件；末步竞态防护的设计行为）。
  assert.equal(agent.followupCalls.length, 1, '状态通知滞留（空闲未领取）→ 补醒恰一条（正常接受也观察）');
  assert.equal(agent.followupCalls[0].source.form, 'reminder', '补醒条 form:reminder（不冒充答案/状态通知）');
  // 真机语义：闩住的回合结束时**先**整批领取滞留件、再结算
  // whenIdle 的等待者——所以本观察醒来时滞留件已被顺走，**不会**再补醒提醒。
  // 假 agent 没有这层"领取先于结算"的闩，用 finishTurn 显式重演：领取滞留件
  // → 转空闲（释放 whenIdle）→ flush 观察续跑。
  agent.finishTurn({ claim: true });
  await flush();
  assert.equal(agent.followupCalls.length, 1,
    '闩住回合顺走滞留件后转空闲：观察对账为空，不叠加第二条提醒（每消息恰一次）');
});

hostTest('J12：迟到忽略 → 通知形正文 = ask.lateIgnore 模板；两通道同步抛错 → failed 且题回滚可再投', async () => {
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  const outcome = registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'ignore' });
  assert.equal(outcome, 'late');
  const message = agent.injectCalls[agent.injectCalls.length - 1];
  assert.equal(message.source.form, 'notice', '忽略路径同是通知形');
  assert.equal(message.source.summary, t('en', 'ask.lateIgnoreSummary', { qid: 'q1' }),
    '忽略路径 summary 在册（一句话跳过摘要）');
  assert.equal(message.content[0].text, t('en', 'ask.lateIgnore', {
    qid: 'q1', question: '问题文本 q1', options: '选项一, 选项二', multiSelect: 'false', delay: 5
  }), '迟到忽略正文 = 词典模板逐字（自含题目内容：id/题干/选项/multiSelect/时延——自走钟下时延=窗口 5 s）');

  // inject 抛错（运行中通道，agent 引用失效的最坏形态）：审计 + 回滚为 open +
  // failed（ASK-LATE-FAILED-RETRY：未送达的题保持可再投，不伪装成「已有答案」）。
  const broken = fakeAgent('s-broken');
  broken.inject = () => { throw new Error('agent gone'); };
  const pending2 = registry.take(makeRequest(broken, [Q('q3')]), broken);
  // 批 1 的 q2 仍 open——stateItems 混着两批的题，必须按 questionId 寻址。
  const q3Item = registry.stateItems().items.find((item) => item.questionId === 'q3');
  timer.fire(1);
  await pending2;
  assert.equal(
    registry.submitLate({ batchId: q3Item.batchId, questionId: 'q3', kind: 'answer', selected: [0] }),
    'failed', 'inject 失败返回 failed（调用方可上屏重试语义——重试即重新投递，设计 §4.4）'
  );
  assert.ok(
    registry.stateItems().items.some((item) => item.questionId === 'q3'),
    'failed 后 q3 仍 open（回轮询列表——失败不等于出列）'
  );

  // followup 抛错（空闲通道）同样 failed：
  const broken2 = fakeAgent('s-broken2', { status: 'idle' });
  broken2.followup = () => { throw new Error('agent gone idle'); };
  const pending3 = registry.take(makeRequest(broken2, [Q('q4')]), broken2);
  const q4Item = registry.stateItems().items.find((item) => item.questionId === 'q4');
  timer.fire(2);
  await pending3;
  assert.equal(
    registry.submitLate({ batchId: q4Item.batchId, questionId: 'q4', kind: 'answer', selected: [0] }),
    'failed', 'followup 失败返回 failed（设计 §4.4：任一通道同步抛错）'
  );
  assert.ok(
    registry.stateItems().items.some((item) => item.questionId === 'q4'),
    'failed 后 q4 仍 open（两通道同一回滚口径）'
  );
});

hostTest('注入时刻活读 agentLang + 时延非零（假钟前进 37 s）', async () => {
  const agent = fakeAgent('s-live-lang');
  let now = 1_000_000;
  // 接管时 en 档；注入前活快照翻 zh + 时钟前进 37 s。
  const { registry, timer, setSnapshot } = makeRegistry({ agentLang: 'en', clock: () => now });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  // #onExpiry 有真期限复验（需求 §4.3）：假钟必须走到到期点再触发（真机上定时器
  // 延迟就是走表；测试里由时钟显式步进）。
  now += 5000;
  timer.fire(0);
  await pending;
  now += 37_000;
  setSnapshot({ askTakeover: true, askTimeoutMs: 5000, agentLang: 'zh' });

  const outcome = registry.submitLate({
    batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0, 1]
  });
  assert.equal(outcome, 'late');
  const message = agent.injectCalls[agent.injectCalls.length - 1];
  assert.match(message.content[0].text, /\[迟到作答\]/, '注入语言跟随注入时刻活读（en 批 → zh 注入）');
  assert.match(message.content[0].text, /选项一、选项二/, 'zh 档分隔符（顿号）');
  assert.match(message.content[0].text, /时延：提问后 42 秒/, '时延 = 注入时刻 − receivedAt（窗口 5 s + 迟到 37 s）');
  assert.match(message.source.summary, /问题 q1 的迟到作答/, 'summary 同档（活读语言）');

  //  活读**回退分支**——readSnapshot 抛错（配置读取故障）时以批次档
  // 注入、不丢消息（outcome 仍 late）。
  const agentFb = fakeAgent('s-lang-fallback');
  let snapshotBroken = false;
  let fbNow = 1_000_000;
  const registryFb = new AskBatchRegistry({
    timer: fakeTimer(),
    readSnapshot: () => {
      if (snapshotBroken) throw new Error('settings unavailable');
      return { askTakeover: true, askTimeoutMs: 5000, agentLang: 'zh' };
    },
    now: () => fbNow
  });
  const pendingFb = registryFb.take(makeRequest(agentFb, [Q('q7')]), agentFb);
  const fbItem = registryFb.stateItems().items[0];
  fbNow += 5000; // 拨表到到期点（真期限复验 §4.2）
  registryFb.timer.fire(0);
  await pendingFb;
  snapshotBroken = true;
  assert.equal(
    registryFb.submitLate({ batchId: fbItem.batchId, questionId: 'q7', kind: 'answer', selected: [0] }),
    'late', '活读抛错不丢注入（outcome=late）'
  );
  assert.match(agentFb.injectCalls[agentFb.injectCalls.length - 1].content[0].text, /\[迟到作答\]/,
    '回退批次档（zh）注入——配置侧故障不改变注入语言');
});

// ── 服务接口与 wire 对账（J15）───────────────────────────────────────────────

hostTest('J15：wire 核对——参数名/描述符/单层包裹三项', async () => {
  // ① 服务方法参数名 = submission（Function.prototype.toString 防重构漂移）。
  //    新契约（ASK-STALE-STATE-01，设计 §4.3）：四方法统一 submission 单参——
  //    state 也不再把会话留在服务端全局，envelope 携会话身份。
  assert.match(AskTakeoverService.prototype.state.toString(), /\bstate\(submission\)\s*{/, 'state(submission)');
  assert.match(AskTakeoverService.prototype.answer.toString(), /\banswer\(submission\)\s*{/, 'answer(submission)');
  assert.match(AskTakeoverService.prototype.ignore.toString(), /\bignore\(submission\)\s*{/, 'ignore(submission)');
  assert.match(AskTakeoverService.prototype.extend.toString(), /\bextend\(submission\)\s*{/, 'extend(submission)');

  // ② 客户端 ASK_REMOTE 描述符：wire 名与方法集逐字镜像。
  let loaded;
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react'
    ? { createElement: () => null, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: () => ({ current: null }), useReducer: () => [new Set(), () => {}], useSyncExternalStore: () => null }
    : {}));
  assert.equal(product.ASK_NAMESPACE, 'async-tools-ask', '命名空间三同串之一');
  // C4 起描述符表还承载 goal／token-stop 命名空间（同有 state 方法）；本表只看 ask 四条。
  const methods = Object.fromEntries(
    product.ASK_REMOTE.descriptors
      .filter((descriptor) => descriptor.namespace === 'async-tools-ask')
      .map((descriptor) => [descriptor.method, descriptor]));
  assert.deepEqual(Object.keys(methods).sort(), ['answer', 'extend', 'ignore', 'state'], '四方法描述符齐（state/answer/ignore/extend）');
  for (const [method, descriptor] of Object.entries(methods)) {
    assert.equal(descriptor.namespace, 'async-tools-ask', `${method} 命名空间同串`);
    assert.equal(descriptor.service, 'asyncToolsAsk', `${method} 服务键同串`);
    assert.equal(descriptor.invocation.kind, 'direct', `${method} 直调`);
    for (const parameter of descriptor.parameters) {
      assert.equal(parameter.name, 'submission', `${method} 参数名 = 服务方法形参名`);
      assert.equal(parameter.wire, 'submission', `${method} wire 名 = 参数名（裸传通道）`);
    }
  }
  assert.deepEqual(methods.state.parameters.map((p) => p.name), ['submission'], 'state 也单参 submission（envelope 契约）');
  // ②-b：typert-registry 的 validateCodec 要求 strict codec 的
  // create 是**函数工厂**——对象形或缺席，$mount 当场炸
  // "strict codec has no create() factory"，整个待答界面消失。
  for (const [method, descriptor] of Object.entries(methods)) {
    const codecs = [...descriptor.parameters.map((p) => p.codec), descriptor.result];
    for (const codec of codecs) {
      assert.equal(codec.mode, 'strict', `${method} codec strict`);
      assert.ok(typeof codec.typeSymbol === 'string' && codec.typeSymbol.length > 0,
        `${method} typeSymbol 非空`);
      assert.equal(typeof codec.create, 'function',
        `${method} create 必须是函数工厂（真机实测：对象形/缺席会炸 $mount）`);
    }
  }

  // ③ 假 RPC 单层包裹：prepareInvocation 按 wire 把位置参数组装成 {submission: 载荷}——
  //    宿主收到的就是载荷本身。
  const payload = { batchId: 'ask-1-abc', questionId: 'q1', selected: [0], custom: '注' };
  const positional = [payload];
  const invocation = Object.fromEntries(
    methods.answer.parameters.map((parameter, index) => [parameter.wire, positional[index]])
  );
  assert.deepEqual(invocation, { submission: payload }, '单层包裹：宿主收到 submission=载荷，不是 {submission:{submission}}');

  // ④ 服务接口行为：answer 窗口内 delivered / gone→迟到；ignore 同理（载荷经服务方法进注册表）。
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const service = new AskTakeoverService(fakeReflectCtx, registry);
  // 双构造幂等（装饰器工厂 + 伪 context 标记路径走官方 mark()：同名同形幂等早退，
  // 共享 reader 表保证跨实例同形）。
  new AskTakeoverService(fakeReflectCtx, registry);
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  const result = await service.answer(envelope('answer', agent.id, registry,
    { batchId: items[0].batchId, questionId: 'q1', selected: [0] }));
  assert.deepEqual(result, { outcome: 'delivered' }, '窗口内作答回执');
  const answers = await pending;
  assert.deepEqual(answers.answers[0].selected, ['选项一'], '服务接口进本批记录');
  const lateResult = await service.answer(envelope('answer', agent.id, registry,
    { batchId: items[0].batchId, questionId: 'q1', selected: [0] }));
  assert.deepEqual(lateResult, { outcome: 'gone', undelivered: true },
    '批次已结清出列 → gone＋undelivered（记录缺席口径，界面显示未送达）');
  // 迟到通道经 ignore 走一遍：
  const pending2 = registry.take(makeRequest(agent, [Q('q5')]), agent);
  const items2 = registry.stateItems().items;
  timer.fire(1);
  await pending2;
  const lateIgnore = await service.ignore(envelope('ignore', agent.id, registry,
    { batchId: items2[0].batchId, questionId: 'q5' }));
  assert.deepEqual(lateIgnore, { outcome: 'late' }, '超时后 ignore → 迟到注入（通知形，通道按状态）');
  assert.equal(agent.injectCalls.length, 2, '迟到忽略：先状态通知（inject）、后迟到注入——共两次 inject');
  const state = await service.state(envelope('state', agent.id, registry));
  assert.equal(state.items.length, 0, '清零出列（迟到注入后批次删尽）');
  assert.equal(state.generation, registry.serviceGeneration, 'state 回执携带服务启动代（协商值）');
});

// ── 网关派发形状锚（Proxy 接收者——cand-022-20261121 b-3/4 回归防线）───────────

hostTest('网关派发形状：Proxy 接收者逐方法调用零品牌错误（Remote 方法体不得触类私有成员）', async () => {
  // 宿主 typertGateway.prepareInvocation：receiverContext.extend({invocation})
  // .get(service) 取服务的每次调用 Proxy 接收者，Reflect.apply(method, proxy,
  // args) 进入方法体。V8 私有成员品牌检查不认 Proxy——方法体任何 `this.#x`
  // 访问即抛「Receiver must be an instance of class AskTakeoverService」
  // （网关包成 gateway/internal；实例验证 cand-022-20261121 b-3/4、根因
  // cand-021-20261121 ask-rpc-rootcause.md）。裸 Proxy 全转发与宿主服务视图
  // 同构：品牌检查只认真实实例，任何 Proxy 都复现该失败——四方法经它逐路径
  // 调用即锚，防辅助链再被挪回类私有成员。
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent('s-proxy');
  const { registry } = makeRegistry({ agentLang: 'zh' });
  const service = new AskTakeoverService(fakeReflectCtx, registry);
  // 与宿主派发同形：Reflect.get(proxy, method) → Reflect.apply(fn, proxy, args)。
  const proxy = new Proxy(service, {});
  const dispatch = (method, submission) => Reflect.get(proxy, method)
    .apply(proxy, submission === undefined ? [] : [submission]);
  const assertNotBrand = (error, method) => assert.ok(
    !/Receiver must be an instance of class/.test(String(error?.message)),
    `${method} 经 Proxy 接收者抛 V8 私有品牌错误——Remote 方法体触了 this.#x：${String(error?.message)}`);

  // state（b-3/4 的主故障面：真实网关下 state 即 gateway/internal）。
  const state = await dispatch('state', { action: 'state', sessionId: agent.id });
  assert.equal(state.generation, registry.serviceGeneration, 'state 经 Proxy 正常返回（generation 在场）');
  assert.deepEqual(state.items, [], 'state.items 空批形状');

  // envelope 前段（readAskEnvelope/askBadTargetError）：可见拒绝先于品牌检查。
  await assert.rejects(() => dispatch('answer', null),
    (error) => { assertNotBrand(error, 'answer'); return error.code === 'async-tools/bad-envelope'; },
    'answer 非对象载荷：bad-envelope 可见拒绝（非品牌错误）');
  await assert.rejects(
    () => dispatch('ignore', envelope('ignore', agent.id, registry, { batchId: '', questionId: 'q1' })),
    (error) => { assertNotBrand(error, 'ignore'); return error.code === 'async-tools/bad-envelope'; },
    'ignore 坏目标：bad-envelope 可见拒绝（非品牌错误）');

  // extend（startAskOperation 受理路径）：无在窗批也是成功动作。
  const extendResult = await dispatch('extend', envelope('extend', agent.id, registry));
  assert.deepEqual(extendResult, { extended: 0 }, 'extend 经 Proxy：无在窗批 {extended:0}');

  // 真实批：answer 窗口内 delivered + 非法作答可见拒绝（rejectAskOperation 落账）。
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
  const batchId = registry.stateItems(agent.id).items[0].batchId;
  await assert.rejects(
    () => dispatch('answer', envelope('answer', agent.id, registry,
      { batchId, questionId: 'q2', selected: [], custom: '   ' })),
    (error) => { assertNotBrand(error, 'answer'); return error.code === 'async-tools/answer-rejected'; },
    '非法作答：answer-rejected 可见拒绝（非品牌错误）');
  const delivered = await dispatch('answer', envelope('answer', agent.id, registry,
    { batchId, questionId: 'q1', selected: [0] }));
  assert.deepEqual(delivered, { outcome: 'delivered' }, 'answer 窗口内 delivered（经 Proxy）');

  // ignore 窗口内 delivered（startAskOperation + hasQuestion 路径）。
  const ignored = await dispatch('ignore', envelope('ignore', agent.id, registry,
    { batchId, questionId: 'q2' }));
  assert.deepEqual(ignored, { outcome: 'delivered' }, 'ignore 窗口内 delivered（经 Proxy）');
  const answers = await pending;
  assert.deepEqual(answers.answers.map((entry) => entry.id).sort(), ['q1'],
    '窗口回流只含真实作答（q2 忽略不出答案项——状态由系统通知承载）');
  assert.ok(agent.injectCalls.some((m) => m.source?.kind === ASK_STATUS_SOURCE),
    '忽略题的结算系统通知经网关路径投递（独立载体）');

  // 批次结清出列后的缺席口径（undelivered 分支）也经 Proxy 走一遍。
  const missing = await dispatch('answer', envelope('answer', agent.id, registry,
    { batchId, questionId: 'q1', selected: [0] }));
  assert.deepEqual(missing, { outcome: 'gone', undelivered: true },
    '记录缺席：gone＋undelivered（经 Proxy）');
});

// ── 作答有效性校验（需求 §4.2.4：服务端按原题拒绝非法作答）──────────────────

hostTest('作答有效性校验——非法作答可见拒绝、不记已答、不投递；迟到路径同判', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry({ agentLang: 'zh' });
  const service = new AskTakeoverService(fakeReflectCtx, registry);
  const pending = registry.take(makeRequest(agent, [Q('q1', { multiSelect: true }), Q('q2')]), agent);
  const batchId = registry.stateItems().items[0].batchId;
  const openOf = () => registry.stateItems().items
    .filter((entry) => entry.batchId === batchId).map((entry) => entry.questionId).sort();

  // 窗口内非法形态（序号校验，RA-OPTION-IDENTITY）：未作答 / 空白自定义 /
  // 未知选项（旧 wire 字符串残留——真实标签的字符串同样不认、非整数、负下标、
  // 越界）/ 单选多项（含重复序号——按原始数组判）/ 单选预设+自定义。
  const bad = [
    { questionId: 'q2', selected: [], custom: undefined },
    { questionId: 'q2', selected: [], custom: '   ' },
    { questionId: 'q2', selected: ['不在选项里'], custom: undefined },
    { questionId: 'q2', selected: ['选项一'], custom: undefined },
    { questionId: 'q2', selected: [0.5], custom: undefined },
    { questionId: 'q2', selected: [-1], custom: undefined },
    { questionId: 'q2', selected: [9], custom: undefined },
    { questionId: 'q2', selected: [0, 1], custom: undefined },
    { questionId: 'q2', selected: [0, 0], custom: undefined },
    { questionId: 'q2', selected: [0], custom: '还要补充' }
  ];
  for (const submission of bad) {
    await assert.rejects(
      () => service.answer(envelope('answer', agent.id, registry, { batchId, ...submission })),
      (error) => error.message.startsWith(t('zh', 'ask.answerRejectedError', { reason: '' })),
      `非法作答可见拒绝：${JSON.stringify(submission)}`);
  }
  assert.deepEqual(openOf(), ['q1', 'q2'], `${bad.length} 次拒绝全部不记已答（两题仍开放）`);
  assert.equal(agent.injectCalls.length + agent.followupCalls.length, 0, '拒绝路径零投递');

  // 合法多选组合放行：已选预设与自定义并列。
  const ok = await service.answer(envelope('answer', agent.id, registry,
    { batchId, questionId: 'q1', selected: [0, 1], custom: '注意顺序' }));
  assert.deepEqual(ok, { outcome: 'delivered' }, '合法组合：窗口内 delivered');
  assert.deepEqual(openOf(), ['q2'], 'q1 落定、q2 仍开放（批次未结清）');

  // gone 两口径（需求 §4.4）：q1 已落定而批次仍在 → 普通 gone（不带 undelivered，
  // 题目已有答案，界面交轮询收敛）。
  const decided = await service.answer(envelope('answer', agent.id, registry,
    { batchId, questionId: 'q1', selected: [0] }));
  assert.deepEqual(decided, { outcome: 'gone' }, '已落定题：普通 gone，不报未送达');

  // 迟到路径同样校验（§4.2.4 不因迟到放松）：到期后空白自定义 → 拒绝、不投递。
  timer.fire(0);
  await pending;
  await assert.rejects(
    () => service.answer(envelope('answer', agent.id, registry,
      { batchId, questionId: 'q2', selected: [], custom: '  ' })),
    (error) => error.message.includes(t('zh', 'ask.rejectBlankCustom')),
    '迟到路径：空白自定义可见拒绝（原因可读、随 agentLang 两语）');
  assert.equal(agent.injectCalls.filter((m) => m.source?.kind !== ASK_STATUS_SOURCE).length, 0,
    '非法迟到作答零投递（结算状态通知不算迟到投递）');
  assert.deepEqual(openOf(), ['q2'], '非法迟到作答不记已答（条目仍开放）');

  // 合法迟到单选（仅自定义）：late 投递，自定义是独立答案条目、无预设标签冒充。
  const late = await service.answer(envelope('answer', agent.id, registry,
    { batchId, questionId: 'q2', selected: [], custom: '改主意了' }));
  assert.deepEqual(late, { outcome: 'late' }, '合法迟到作答：late');
  assert.equal(agent.injectCalls.filter((m) => m.source?.kind !== ASK_STATUS_SOURCE).length, 1,
    '恰一次迟到投递（状态通知在外）');
  const text = agent.injectCalls[agent.injectCalls.length - 1].content[0].text;
  assert.ok(text.includes('自定义回答：改主意了'), '迟到正文：自定义作独立答案条目');
  assert.ok(!text.includes('选项一；自定义回答'), '无已选预设时不出现预设标签');
  assert.ok(agent.injectCalls[agent.injectCalls.length - 1].source.summary.includes('自定义回答：改主意了'),
    'summary 与正文表达同一组实际答案');

  // 记录缺席（需求 §4.4）：两题落定、批次结清出列后再提交 → gone＋undelivered
  // （区分字段，outcome 枚举不变；界面据此显示未送达）。
  const missing = await service.answer(envelope('answer', agent.id, registry,
    { batchId, questionId: 'q2', selected: [0] }));
  assert.deepEqual(missing, { outcome: 'gone', undelivered: true }, '记录缺席：undelivered 区分字段');
  // 忽略提交同口径（需求 §4.4）：命中缺席批次 → 同 undelivered 区分。
  const missingIgnore = await service.ignore(envelope('ignore', agent.id, registry,
    { batchId, questionId: 'q2' }));
  assert.deepEqual(missingIgnore, { outcome: 'gone', undelivered: true }, '忽略命中记录缺席：同口径 undelivered');
});

// ── RA-OPTION-IDENTITY：选项身份与答案表达（题内序号＋冻结副本＋干净判据）──────

hostTest('身份：selected 为题内序号——同标签异说明各自独立；answers 按冻结题映射表达串', async () => {
  // 同标签异说明（en，单选）：两个「Run」按序号各自可选、答案复合串互异。
  const agent = fakeAgent('s-ident');
  const { registry } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1', {
    options: [
      { label: 'Run', description: 'immediately' },
      { label: 'Run', description: 'after a plan' }
    ]
  })]), agent);
  const { items } = registry.stateItems();
  registry.submitAnswer({ batchId: items[0].batchId, questionId: 'q1', selected: [1] });
  const answers = await pending;
  assert.deepEqual(answers.answers[0].selected, ['Run: after a plan'],
    '窗口 answers：重复标签按「标签＋说明」复合串表达（选中的是第二个 Run）');

  // 两批同标签不同说明、同一序号 → answers 表达串互异（映射各自成立）；唯一
  // 标签题答案仍纯标签（无重复标签时与历史逐字节一致——正常题零回归）。
  const agentB = fakeAgent('s-ident2');
  const { registry: regB } = makeRegistry({ agentLang: 'zh' });
  const p1 = regB.take(makeRequest(agentB, [Q('q1', {
    options: [{ label: '执行', description: '先出计划，等待批准' }, { label: '执行', description: '立即执行' }]
  })]), agentB);
  const p2 = regB.take(makeRequest(agentB, [Q('q2', {
    options: [{ label: '执行', description: '先出计划，等待批准' }, { label: '跳过' }]
  })]), agentB);
  const its = regB.stateItems().items;
  regB.submitAnswer({ batchId: its[0].batchId, questionId: 'q1', selected: [0] });
  regB.submitAnswer({ batchId: its[1].batchId, questionId: 'q2', selected: [0] });
  const [a1, a2] = await Promise.all([p1, p2]);
  assert.deepEqual(a1.answers[0].selected, ['执行：先出计划，等待批准'],
    '批一 [0] → 复合串（同标签项）');
  assert.deepEqual(a2.answers[0].selected, ['执行'],
    '批二 [0] → 纯标签（「执行」在批二唯一——不同批次同序号可分辨）');

  // 冻结副本：接管后宿主侧改原载荷不改变映射基准（state 与表达都读接单抄录）。
  const agentC = fakeAgent('s-ident3');
  const { registry: regC, timer: timC } = makeRegistry({ agentLang: 'zh' });
  const req = makeRequest(agentC, [Q('q3', { options: [{ label: '甲' }, { label: '乙' }] })]);
  const pendingC = regC.take(req, agentC);
  req.questions[0].options.push({ label: '丙' });   // 原载荷事后追加
  req.questions[0].options[0] = { label: '掉包' };  // 原载荷事后改写
  const itemC = regC.stateItems().items[0];
  assert.equal(itemC.options.length, 2, 'state 读接单冻结副本（追加不进面板）');
  assert.equal(itemC.options[0].label, '甲', '改写不影响冻结副本（序号基准不漂移）');
  timC.fire(0);
  await pendingC;
  regC.submitLate({ batchId: itemC.batchId, questionId: 'q3', kind: 'answer', selected: [1] });
  assert.ok(agentC.injectCalls[agentC.injectCalls.length - 1].content[0].text.includes('乙'),
    '迟到表达按冻结题映射（序号 [1]＝冻结副本的「乙」，不含「掉包/丙」）');
});

hostTest('序号规范化：多选重复/乱序序号首现去重后放行，answers 表达不重复', async () => {
  const agent = fakeAgent('s-norm');
  const { registry } = makeRegistry({ agentLang: 'zh' });
  const pending = registry.take(makeRequest(agent, [Q('q1', { multiSelect: true })]), agent);
  const item = registry.stateItems().items[0];
  registry.submitAnswer({ batchId: item.batchId, questionId: 'q1', selected: [1, 0, 1] });
  const answers = await pending;
  assert.deepEqual(answers.answers[0].selected, ['选项二', '选项一'],
    '首现顺序去重（不排序、不重复；重复序号不产生重复表达串）');
});

hostTest('表达干净判据：任一判据不满足 → 整题 #序号 回退（选项行带同款前缀）；干净题保持现状', async () => {
  // 全部为合法输入（接单不拒）——表达层判据见 ask-takeover.js 的干净判据注释：
  // 标签含任何结构分隔符（含 descSep）、说明含 join/并列/模板前缀/换行回车、
  // 重复标签复合串含模板前缀，任一命中即整题 ordinal。历史攻击（join 歧义、
  // 拼接 customMark、行重复、跨集合同文、前缀切分歧义 F7/F8）逐案在列。
  const attacks = [
    { lang: 'zh', options: [{ label: '甲、乙' }, { label: '甲' }], selected: [1], row: '#2 甲' },
    { lang: 'en', options: [{ label: 'Run' }, { label: 'Yes, do it' }], selected: [0], row: '#1 Run' },
    { lang: 'zh', options: [{ label: '乙' }, { label: '甲', description: '乙、继续' }], selected: [1], row: '#2 甲：乙、继续' },
    { lang: 'zh', options: [{ label: '甲', description: '先备份；再执行' }], selected: [0], row: '#1 甲：先备份；再执行' },
    { lang: 'zh', options: [{ label: '甲', description: '两行\n说明' }], selected: [0], row: '#1 甲：两行' },
    { lang: 'en', options: [{ label: 'Go' }, { label: 'Skip; all' }], selected: [1], row: '#2 Skip; all' },
    { lang: 'zh', options: [{ label: '自定义回答', description: '甲' }, { label: '自定义回答', description: '乙' }], selected: [0], row: '#1 自定义回答：甲' },
    { lang: 'en', options: [{ label: 'Run', description: 'custom answer: now' }], selected: [0], row: '#1 Run: custom answer: now' },
    { lang: 'zh', options: [{ label: '甲', description: '自定义回答：伪装' }], selected: [0], row: '#1 甲：自定义回答：伪装' },
    { lang: 'zh', options: [{ label: '执行：先备份' }, { label: '执行', description: '先备份' }], selected: [0], row: '#1 执行：先备份' },
    { lang: 'zh', options: [{ label: 'A', description: 'B' }, { label: 'A：B', description: 'C' }], selected: [1], row: '#2 A：B：C' },
    { lang: 'en', options: [{ label: 'A: B' }, { label: 'A', description: 'B: C' }], selected: [0], row: '#1 A: B' },
    { lang: 'zh', options: [{ label: '执：行' }, { label: '执', description: '行书' }], selected: [1], row: '#2 执：行书' },
    { lang: 'en', options: [{ label: 'run: backup' }, { label: 'run', description: 'backup plan' }], selected: [1], row: '#2 run: backup plan' }
  ];
  for (const [index, attack] of attacks.entries()) {
    const agent = fakeAgent(`s-ordinal-${index}`);
    const { registry, timer } = makeRegistry({ agentLang: attack.lang });
    const pending = registry.take(
      makeRequest(agent, [Q('q1', { multiSelect: true, options: attack.options })]), agent);
    const item = registry.stateItems().items[0];
    timer.fire(0);
    await pending;
    const outcome = registry.submitLate({
      batchId: item.batchId, questionId: 'q1', kind: 'answer', selected: attack.selected
    });
    assert.equal(outcome, 'late', `attack ${index}：late`);
    const text = agent.injectCalls[agent.injectCalls.length - 1].content[0].text;
    const ordinal = `#${attack.selected[0] + 1}`;
    assert.equal(agent.injectCalls[agent.injectCalls.length - 1].source.summary,
      t(attack.lang, 'ask.lateSummary', { qid: 'q1', answer: ordinal }),
      `attack ${index}：答案行＝纯序号（不含任何标签/说明内容，不同选择集必然互异）`);
    assert.ok(text.includes(attack.row), `attack ${index}：选项行带同款前缀（说明信息不丢）`);
  }

  // 正向对照：说明含 descSep（标签干净）、同标签一空一非空说明——判据放行，
  // 表达保持现状形状（首个 descSep 切分仍唯一还原标签；空说明退化纯标签）。
  const positives = [
    { lang: 'zh', options: [{ label: '执行', description: '风险：不可撤销' }], selected: [0], answer: '执行', row: '执行：风险：不可撤销' },
    { lang: 'en', options: [{ label: 'Proceed', description: 'risk: irreversible' }], selected: [0], answer: 'Proceed', row: 'Proceed: risk: irreversible' },
    { lang: 'zh', options: [{ label: '执行', description: '先备份' }, { label: '执行' }], selected: [1], answer: '执行', row: '执行：先备份' }
  ];
  for (const [index, positive] of positives.entries()) {
    const agent = fakeAgent(`s-content-${index}`);
    const { registry, timer } = makeRegistry({ agentLang: positive.lang });
    const pending = registry.take(
      makeRequest(agent, [Q('q1', { options: positive.options })]), agent);
    const item = registry.stateItems().items[0];
    timer.fire(0);
    await pending;
    const outcome = registry.submitLate({
      batchId: item.batchId, questionId: 'q1', kind: 'answer', selected: positive.selected
    });
    assert.equal(outcome, 'late', `positive ${index}：late`);
    const message = agent.injectCalls[agent.injectCalls.length - 1];
    assert.equal(message.source.summary,
      t(positive.lang, 'ask.lateSummary', { qid: 'q1', answer: positive.answer }),
      `positive ${index}：答案＝${positive.answer}（content 模式，无 #序号）`);
    assert.ok(message.content[0].text.includes(positive.row),
      `positive ${index}：选项行保持现状构造`);
    assert.ok(!message.content[0].text.includes(`#${positive.selected[0] + 1} `),
      `positive ${index}：无序号前缀（干净题零回归）`);
  }
});

// ── 接单入口校验（ASK-DUPLICATE-01 产品决定 + RA-ROBUSTNESS 契约外防御）──────

hostTest('接单入口拒绝——同标签同说明或均无说明整批拒绝并指明重复项；同标签异说明与跨题同标签放行', async () => {
  // ASK-DUPLICATE-01（label＋description 联合唯一）：
  // 「标签＋说明」完全相同、或标签相同且均无说明的两条选项无法区分，接单即
  // 拒绝整次载荷并说明重复的是哪些（重复项带说明摘要）；同标签异说明放行
  // （通知语义见证 J24）；跨题同标签不跨题拒绝。
  const agent = fakeAgent();
  const dupNoDesc = Q('q1', { options: [{ label: '执行' }, { label: '执行' }, { label: '跳过' }] });
  const { registry, timer } = makeRegistry({ agentLang: 'zh' });
  await assert.rejects(
    registry.take(makeRequest(agent, [dupNoDesc]), agent),
    (error) => error instanceof Error
      && error.message.includes(t('zh', 'ask.rejectDuplicateOptionLabels', { qid: 'q1', labels: '执行' })),
    '同标签且均无说明 → 整批拒绝（重复项只写标签，zh 档词典逐字）'
  );
  assert.equal(registry.batches.size, 0, '拒绝发生在进注册表之前（零批次记录）');
  assert.equal(timer.armed.length, 0, '定时器零武装');
  // 同标签且说明相同 → 同判拒绝，重复项带说明摘要：
  await assert.rejects(
    registry.take(makeRequest(agent, [Q('q2', {
      options: [
        { label: '执行', description: '立即运行，不可撤销' },
        { label: '跳过' },
        { label: '执行', description: '立即运行，不可撤销' }
      ]
    })]), agent),
    (error) => error.message.includes(
      t('zh', 'ask.rejectDuplicateOptionLabels', { qid: 'q2', labels: '执行(立即运行，不可撤销)' })
    ),
    '同标签且说明相同 → 整批拒绝（重复项带说明摘要）'
  );
  // 任一题命中即整批拒绝（第二题重复同样拒）：
  await assert.rejects(
    registry.take(makeRequest(agent, [Q('ok1'), dupNoDesc]), agent),
    () => true,
    '多题载荷中任一题重复 → 整批拒绝'
  );
  // 同标签异说明 → 放行（联合唯一：说明区分真实差别；通知语义见证 J24）：
  const agentTwins = fakeAgent('s-twin-labels');
  const { registry: regTwins } = makeRegistry({ agentLang: 'en' });
  const pendingQ3 = regTwins.take(makeRequest(agentTwins, [Q('q3', {
    options: [
      { label: 'Run', description: 'immediately' },
      { label: 'Run', description: 'after a plan' },
      { label: 'Skip' }
    ]
  })]), agentTwins);
  assert.equal(regTwins.stateItems().items.length, 1, '同标签异说明放行（批次入列）');
  // 标签相同、一条有说明一条无说明：两条不同选项，同样放行：
  const pendingQ4 = regTwins.take(makeRequest(agentTwins, [Q('q4', {
    options: [{ label: 'Go' }, { label: 'Go', description: 'with backup' }]
  })]), agentTwins);
  assert.equal(regTwins.stateItems().items.length, 2, '同标签一有一无说明也放行（不同选项）');
  const twinItems = regTwins.stateItems().items;
  regTwins.submitAnswer({ batchId: twinItems[0].batchId, questionId: 'q3', selected: [0] });
  regTwins.submitAnswer({ batchId: twinItems[1].batchId, questionId: 'q4', selected: [0] });
  await Promise.all([pendingQ3, pendingQ4]);
  // en 档两语齐（均无说明的重复）：
  const agentEn = fakeAgent('s-dup-en');
  const { registry: regEn } = makeRegistry({ agentLang: 'en' });
  await assert.rejects(
    regEn.take(makeRequest(agentEn, [Q('q9', { options: [{ label: 'a' }, { label: 'b' }, { label: 'a' }] })]), agentEn),
    (error) => error.message.includes(t('en', 'ask.rejectDuplicateOptionLabels', { qid: 'q9', labels: 'a' })),
    'en 档拒绝文案 = 词典逐字'
  );
  // 跨题同标签不拒绝（唯一性只按题内判定）：
  const agentOk = fakeAgent('s-cross');
  const { registry: regOk } = makeRegistry({ agentLang: 'en' });
  const pending = regOk.take(makeRequest(agentOk, [
    Q('q1', { options: [{ label: '继续' }, { label: '停止' }] }),
    Q('q2', { options: [{ label: '继续' }, { label: '取消' }] })
  ]), agentOk);
  assert.equal(regOk.stateItems().items.length, 2, '跨题同标签不受影响（两题都入列）');
  const { items } = regOk.stateItems();
  regOk.submitAnswer({ batchId: items[0].batchId, questionId: 'q1', selected: [0] });
  regOk.submitAnswer({ batchId: items[0].batchId, questionId: 'q2', selected: [1] });
  const settled = await pending;
  assert.equal(settled.answers.length, 2, '合法路径齐答结清（不回归）');
});

hostTest('接单入口防御——契约外非数组 questions 可读拒绝而非 TypeError（RA-ROBUSTNESS）', async () => {
  const agent = fakeAgent();
  // 前置：判定序把非数组 questions 按「无题」放行（③ 强转空集不命中），接管
  // 可达——宿主契约恒数组、没有合法反例，防线只能在 take 的接单入口，纯防御。
  const { registry, timer } = makeRegistry({ agentLang: 'zh' });
  for (const bad of [undefined, 'oops', { 0: Q('q1') }]) {
    await assert.rejects(
      registry.take(makeRequest(agent, bad), agent),
      (error) => error instanceof Error
        && !(error instanceof TypeError)
        && error.message.includes(t('zh', 'ask.rejectQuestionsShape')),
      `契约外 questions=${JSON.stringify(bad) ?? 'undefined'} → 可读拒绝（非 TypeError）`
    );
  }
  assert.equal(registry.batches.size, 0, '零批次登记');
  assert.equal(timer.armed.length, 0, '定时器零武装');
  assert.equal(registry.seq, 0, '批次序号未消耗（拒绝在任何登记之前）');
});

hostTest('忽略入口题级缺席（ASK-IGNORE-MISSING）——批次在册而题号不在批内 → gone＋undelivered（与作答一致）；真实题号不回归', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const service = new AskTakeoverService(fakeReflectCtx, registry);
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
  const { items } = registry.stateItems();
  const batchId = items[0].batchId;

  // 批次在册、题号不在批内：与作答入口 validateAnswer 的 'missing' 同口径，
  // 不把不明送达状态写成成功。
  assert.deepEqual(
    await service.ignore(envelope('ignore', agent.id, registry, { batchId, questionId: 'nope' })),
    { outcome: 'gone', undelivered: true },
    '批次在册而题号不在批内 → gone＋undelivered'
  );
  assert.deepEqual(
    await service.answer(envelope('answer', agent.id, registry, { batchId, questionId: 'nope', selected: [0] })),
    { outcome: 'gone', undelivered: true },
    '作答入口同载荷同口径（既有行为对照）'
  );

  // 正常客户端从 state() 取真实题号：忽略照常 delivered；已落定题普通 gone。
  assert.deepEqual(
    await service.ignore(envelope('ignore', agent.id, registry, { batchId, questionId: 'q1' })),
    { outcome: 'delivered' },
    '真实题号忽略 → delivered（正常路径不回归）'
  );
  assert.deepEqual(
    await service.ignore(envelope('ignore', agent.id, registry, { batchId, questionId: 'q1' })),
    { outcome: 'gone' },
    '已落定题 → 普通 gone（不带 undelivered，交轮询收敛）'
  );

  // 批次缺席（清扫/结清出列/交还）保持既有未送达回执：
  assert.deepEqual(
    await service.ignore(envelope('ignore', agent.id, registry, { batchId: 'ask-9-none', questionId: 'q1' })),
    { outcome: 'gone', undelivered: true },
    '批次缺席 → undelivered（既有）'
  );

  // expired 批上：错误题号同样题级缺席；真实题号照常迟到注入。
  timer.fire(0);
  await pending;
  assert.deepEqual(
    await service.ignore(envelope('ignore', agent.id, registry, { batchId, questionId: 'nope' })),
    { outcome: 'gone', undelivered: true },
    'expired 批上错误题号 → undelivered（与作答一致，原实现只回普通 gone）'
  );
  assert.deepEqual(
    await service.ignore(envelope('ignore', agent.id, registry, { batchId, questionId: 'q2' })),
    { outcome: 'late' },
    'expired 批上真实题号 → 迟到注入不受影响'
  );
  assert.equal(agent.injectCalls.length, 2, '状态通知＋迟到注入共两次投递（迟到注入恰一次）');
});

// ── 座位与快照活性（J16 + 变异：开关活读）─────────────────────────────────

hostTest('J16：座位枚举只换呈现层——真实接线两座位取值下接管路径逐字一致', async () => {
  for (const askUiSeat of ['overlay', 'sidebar']) {
    try {
      const timer = fakeTimer();
      let now = 1_000_000;
      const agent = fakeAgent();
      // 座位进快照（变异「座位枚举漏进宿主管线」——例如实现写成
      // `if (snap.askUiSeat !== 'overlay') return next()` ——在此必红）。
      const { listener } = mountListener({
        timer, clock: () => now,
        config: { toolName: 'async_run', askTakeover: true, askUiSeat, askTimeoutMs: 30000 },
        services: fakeServices(agent, { roots: null })
      });
      let nextCalls = 0;
      const result = listener(makeRequest(agent, [Q('q1')]), () => { nextCalls += 1; return 'n'; });
      assert.equal(nextCalls, 0, `askUiSeat=${askUiSeat}：座位不影响接管判定`);
      assert.ok(result instanceof Promise, `askUiSeat=${askUiSeat}：接管照常发生`);
      // 用注入的假 timer 触发超时结清（接管路径的宿主半边走完整链）。
      // #onExpiry 真期限复验（需求 §4.3）：先拨表到到期点再触发。
      now += 30000;
      timer.fire(0);
      const settled = await result;
      assert.equal(settled.answers.length, 0, `askUiSeat=${askUiSeat}：超时结清＝空答案集（未答不出项）`);
    } finally {
      clearSnapshot();
    }
  }
});

hostTest('变异（可失败）：开关与窗口都是活快照——首问后翻转，次问吃到新值（真实接线）', async () => {
  try {
    const timer = fakeTimer();
    let now = 1_000_000;
    const agent = fakeAgent();
    const services = fakeServices(agent, { roots: null });
    const { listener } = mountListener({
      timer, clock: () => now,
      config: { toolName: 'async_run', askTakeover: true, askTimeoutMs: 30000 }, services
    });
    // 首问：开 → 接管（timer 武装 + 超时结清）。
    let nextCalls = 0;
    const first = listener(makeRequest(agent, [Q('q1')]), () => { nextCalls += 1; return 'n'; });
    assert.equal(nextCalls, 0, '开：首问被接管');
    assert.equal(timer.armed.length, 1, '接管武装定时器');
    now += 30000; // 真期限复验：拨表到到期点再触发
    timer.fire(0);
    const settledFirst = await first;
    assert.equal(settledFirst.answers.length, 0, '首问按快照 A 的窗口结清（空答案集）');
    // 翻转：关。次问必须吃到新快照（构造快照会让次问仍被接管——快照行为差异判据）。
    seedSnapshot(resolveConfig({ toolName: 'async_run', askTakeover: false, askTimeoutMs: 30000 }));
    const second = listener(makeRequest(agent, [Q('q2')]), () => { nextCalls += 1; return 'native'; });
    assert.equal(nextCalls, 1, '关：次问交还原生链（判定读到的是翻转后的活快照）');
    assert.equal(second, 'native', '返回值 = next() 原样');
    assert.equal(timer.armed.length, 1, '次问零武装');
    // 再翻：窗口 15000 → 第三问的定时器口径 = 新值。
    seedSnapshot(resolveConfig({ toolName: 'async_run', askTakeover: true, askTimeoutMs: 15000 }));
    const third = listener(makeRequest(agent, [Q('q3')]), () => { nextCalls += 1; return 'n'; });
    assert.equal(timer.armed.length, 2, '再开：第三问接管');
    assert.equal(timer.armed[1].ms, 15000, '窗口读翻转后的新值（活读，不是构造快照）');
    now += 15000; // 拨表到第三问到期点
    timer.fire(1);
    await third;
  } finally {
    clearSnapshot();
  }
});

// ── 卸载（J17）─────────────────────────────────────────────────────────────

hostTest('J17：卸载交还——disposeAll → 未结批 next()、已结/expired 批不再 next', async () => {
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const nativeA = { native: 'a' };
  const nextA = () => Promise.resolve(nativeA);
  let nextCallsA = 0;
  const pendingA = registry.take(makeRequest(agent, [Q('q1')]), agent, () => { nextCallsA += 1; return nextA(); });
  // 一个 expired 批（超时已放行——它的 next 已不该再被调）。
  const expiredNext = fakeAgent('s-exp');
  let expiredNextCalls = 0;
  const pendingExp = registry.take(
    makeRequest(expiredNext, [Q('q9')]), expiredNext,
    () => { expiredNextCalls += 1; return { native: 'exp' }; }
  );
  timer.fire(1);
  await pendingExp;
  assert.equal(expiredNextCalls, 0, '超时放行不是 next 路径（expired 批已结）');
  const pendingB = registry.take(makeRequest(fakeAgent('s2'), [Q('q2')]), fakeAgent('s2'), () => ({ native: 'b' }));
  assert.equal(timer.armed.length, 3, '三批各武装一个定时器');
  registry.disposeAll();
  assert.equal(timer.armed.every((entry) => entry.cancelled), true, '卸载撤尽定时器');
  assert.equal(registry.batches.size, 0, '注册表清空');
  //  的可失败路径：expired 批的 next 在卸载时**不得**被晚调（cordis waterfall 闭包
  // 无护栏，晚调会重入原生转发器 → 幻影问题卡）。
  assert.equal(expiredNextCalls, 0, 'expired 批卸载时不得再调 next()（晚调用无护栏）');
  assert.equal(nextCallsA, 1, '未结批恰好交还一次');
  // resolve(next()) 的 thenable 收养：原生转发器的等待成为本 Promise 的等待。
  assert.deepEqual(await pendingA, nativeA, '交还后原生结果原样回流');
  assert.deepEqual(await pendingB, { native: 'b' }, '同批次多批逐批交还');
  // next 抛错的最坏形态：按中止形状拒绝，不悬空。
  const pendingC = registry.take(makeRequest(fakeAgent('s3'), [Q('q3')]), fakeAgent('s3'), () => { throw new Error('native gone'); });
  registry.disposeAll();
  await assert.rejects(pendingC, (error) => error.code === 'ASK_ABORTED', 'next 抛错 → 中止形状拒绝');
  // 无 next 的异常形态同样不悬空：
  const pendingD = registry.take(makeRequest(fakeAgent('s4'), [Q('q4')]), fakeAgent('s4'));
  registry.disposeAll();
  await assert.rejects(pendingD, (error) => error.code === 'ASK_ABORTED', '缺 next → 中止形状拒绝');
});

// ── expired 批寿命（J20）──────────────────────────────────────────

hostTest('J20：expired 批 TTL——超龄清扫、龄内保留', async () => {
  let clock = 1_000_000;
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry({});
  registry.now = () => clock; // 可变假钟：接管后拨表模拟 25 h 过去
  const pendingOld = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const oldBatchId = registry.stateItems().items[0].batchId;
  clock += 5000; // 真期限复验（§4.2）：拨表到到期点再触发
  timer.fire(0);
  await pendingOld;
  assert.equal(registry.batches.size, 1, 'expired 批留列');
  clock += 25 * 60 * 60 * 1000; // 25 h > 24 h TTL
  const pendingNew = registry.take(makeRequest(fakeAgent('s-new'), [Q('q2')]), fakeAgent('s-new'));
  assert.equal(registry.batches.size, 1, '新批次接管时超龄 expired 批被清扫（只剩新批）');
  assert.equal(registry.batches.has(oldBatchId), false, '被清的就是那一个超龄批');
  const items = registry.stateItems().items;
  registry.submitAnswer({ batchId: items[0].batchId, questionId: 'q2', selected: [0] });
  await pendingNew;
  assert.equal(registry.batches.size, 0, '新批齐答出列');
  // 龄内（< 24 h）不受影响：放一个 expired 批，2 h 后再接管，清扫不得动它。
  const pending3 = registry.take(makeRequest(fakeAgent('s-new3'), [Q('q4')]), fakeAgent('s-new3'));
  clock += 5000; // 拨表到 q4 批到期点
  registry.timer.fire(registry.timer.armed.length - 1);
  await pending3;
  assert.equal(registry.batches.size, 1, 'expired 批在场');
  clock += 2 * 60 * 60 * 1000; // 2 h < TTL
  registry.take(makeRequest(fakeAgent('s-new4'), [Q('q5')]), fakeAgent('s-new4'));
  assert.equal(registry.batches.size, 2, '龄内 expired 批不被清扫（迟到窗口有效）');
});

// ── 客户端模型与座位（J18/J19）────────────────

/** 装载 client.js 产物（CJS 包裹成例）；windowExtras 并进引导对象——eval 包裹的
 * `window` 形参就是模块闭包里的 window，假窗必须从这里进去（globalThis 不生效）。 */
async function loadClientProduct(reactStub, windowExtras = {}) {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(reactStub);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } }, ...windowExtras });
  return loaded.factory((name) => (name === 'react' ? reactStub : double));
}

/**
 * 迷你 React shim：组件函数直调，hook 状态存组件闭包。`useReducer` 是**真**实现
 * （dispatch 归约后自动重渲染当前组件——单选替换判据要靠它驱动 chips 点击）；
 * `useSyncExternalStore` 订阅一次后每次读最新快照（单组件单树，无协调器）。
 */
function makeMiniReact() {
  let hooks = [];
  let cursor = 0;
  let current = null;
  function begin() { cursor = 0; }
  function runCurrent() {
    if (current === null) throw new Error('shim：没有当前组件');
    begin();
    react.__lastTree = current();
    return react.__lastTree;
  }
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: (initial) => {
      const slot = cursor; cursor += 1;
      hooks[slot] = hooks[slot] ?? initial;
      return [hooks[slot], (value) => {
        hooks[slot] = typeof value === 'function' ? value(hooks[slot]) : value;
        if (current !== null) runCurrent();
      }];
    },
    useReducer: (reducer, initial) => {
      const slot = cursor; cursor += 1;
      if (hooks[slot] === undefined) hooks[slot] = initial;
      return [hooks[slot], (action) => {
        hooks[slot] = reducer(hooks[slot], action);
        if (current !== null) runCurrent();
      }];
    },
    useRef: (initial) => {
      const slot = cursor; cursor += 1;
      hooks[slot] = hooks[slot] ?? { current: initial };
      return hooks[slot];
    },
    useEffect: (effect) => {
      // run-once 语义（本项目组件的 effect 全部空依赖）：首次执行并存清理函数；
      // 重渲染不重跑。
      const slot = cursor; cursor += 1;
      if (hooks[slot] === undefined) hooks[slot] = { disposer: effect() };
    },
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const slot = cursor; cursor += 1;
      if (hooks[slot] === undefined) hooks[slot] = { dispose: subscribe(() => {}) };
      return getSnapshot();
    },
    Fragment: Symbol.for('react.fragment'),
    /** 渲染一个组件函数（props 闭包进 current；dispatch/重渲染都重跑它）。 */
    render(fn) {
      current = fn;
      hooks = [];
      begin();
      react.__lastTree = current();
      return react.__lastTree;
    },
    __begin: begin
  };
  return react;
}

/** AskPanel 返回树的两个形态（ASK-PANEL-EMPTY-01）：根恒为 Fragment，子节点固定两位——
 *  [0] 面板 div（key 'panel'；不可见时为 false）、[1] 带 key 'announcer' 的 AskAnnouncer。
 *  播报区跨形态位置与 key 不变：React 协调按类型＋key 匹配，无题→首题只改播报区文本，
 *  不重建 live region 节点（mini shim 无协调器，这里核对元素树的位置与 key）。 */
const REACT_FRAGMENT = Symbol.for('react.fragment');
const announcerAt = (node) => (node?.type === REACT_FRAGMENT ? node.children[1] : undefined);
/** 树内 AskAnnouncer 元素的路径（元素顶层 children 的下标序列；找不到为 null）。 */
const announcerPath = (product, node, path = []) => {
  if (node === null || node === undefined || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const hit = announcerPath(product, node[i], [...path, i]);
      if (hit !== null) return hit;
    }
    return null;
  }
  if (node.type === product.AskAnnouncer) return path;
  return announcerPath(product, node.children, path);
};
const isAnnouncerOnlyTree = (product, node) => node !== null && node !== undefined && node.type === REACT_FRAGMENT
  && node.children.length === 2 && node.children[0] === false
  && announcerAt(node)?.type === product.AskAnnouncer && announcerAt(node)?.props?.key === 'announcer';
const isPanelWithAnnouncerTree = (product, node) => node !== null && node !== undefined && node.type === REACT_FRAGMENT
  && node.children.length === 2
  && node.children[0]?.type === 'div' && node.children[0]?.props?.key === 'panel'
  && node.children[0]?.props?.className === 'ats-ask-panel'
  && announcerAt(node)?.type === product.AskAnnouncer && announcerAt(node)?.props?.key === 'announcer';
/** 从 AskPanel 返回树取面板 div（无题形态为 undefined；enabled=false 的 null 原样返回）。 */
const panelOf = (node) => {
  if (node === null || node === undefined || node.type !== REACT_FRAGMENT) return node;
  return node.children.find((child) => child?.props?.className === 'ats-ask-panel');
};

test('J18：客户端模型行为——准入控制/轮询/裸传/失败路径（经 createAskModel 产品路径）', async () => {
  const react = makeMiniReact();
  // 假 window（node 无 DOM）：轮询间隔与清除走这里（并进 eval 引导对象——见装载器头注）。
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  try {
    // 可变设置快照 + 可变 remote 记录器。
    let snap = { status: 'ready', value: {}, user: {} };
    const scope = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      mutate: async () => true
    };
    const remoteCalls = { state: [], answer: [], ignore: [] };
    let stateResult = { ok: true, value: { serverNow: 10_000, items: [] } };
    let answerResult = { ok: true, value: { outcome: 'delivered' } };
    const remoteNs = {
      state: (...args) => { remoteCalls.state.push(args); return Promise.resolve(stateResult); },
      answer: (...args) => { remoteCalls.answer.push(args); return Promise.resolve(answerResult); },
      ignore: (...args) => { remoteCalls.ignore.push(args); return Promise.resolve({ ok: true, value: { outcome: 'delivered' } }); }
    };
    const ctx = { configForms: { get: () => scope } };

    // ① 开关关：零轮询。
    let model = product.createAskModel(ctx, remoteNs);
    assert.equal(intervals.length, 0, '关：间隔零武装（零行为）');
    model.dispose();

    // ② 开：间隔武装 + 构造期首询（会话域 envelope——登记面板会话后才有身份）。
    snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
    model = product.createAskModel(ctx, remoteNs);
    model.actions.notePanelSession('s1');
    assert.equal(intervals.length, 1, '开：轮询间隔武装');
    assert.equal(intervals[0].ms, product.ASK_STATE_POLL_MS, '间隔 = ASK_STATE_POLL_MS（1000）');
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(remoteCalls.state.length >= 1, 'state() 已被调用（登记即首询或间隔触发）');
    for (const args of remoteCalls.state) {
      assert.deepEqual(args.map((payload) => payload.action), ['state'], 'state() 会话域 envelope（action=state）');
      assert.deepEqual(args.map((payload) => payload.sessionId), ['s1'], 'state() 载荷携带面板会话（会话域读取）');
    }
    await intervals[0].fn();
    await Promise.resolve();
    await Promise.resolve();

    // ③ answer 裸传。
    stateResult = { ok: true, value: { serverNow: 10_000, items: [{
      batchId: 'ask-1-x', sessionId: 's1', questionId: 'q1', question: '题目',
      options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 20_000, phase: 'open'
    }] } };
    await intervals[0].fn();
    const item = model.store.getSnapshot().items[0];
    assert.equal(item.questionId, 'q1', '轮询结果进快照');
    let doneFlag = null;
    model.actions.answer(item, [0], '注', (ok) => { doneFlag = ok; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(remoteCalls.answer.length, 1, 'answer 恰一次');
    const answerPayload = remoteCalls.answer[0][0];
    assert.equal(answerPayload.action, 'answer', 'answer 载荷 envelope（action=answer，ASK-STALE-STATE-01）');
    assert.equal(answerPayload.sessionId, 's1', 'envelope 会话 = 条目所属会话');
    assert.equal(typeof answerPayload.operationId, 'string', 'envelope 带操作 ID（服务端去重键）');
    assert.deepEqual(
      { batchId: answerPayload.batchId, questionId: answerPayload.questionId, selected: answerPayload.selected, custom: answerPayload.custom },
      { batchId: 'ask-1-x', questionId: 'q1', selected: [0], custom: '注' },
      '载荷裸传（envelope 内业务字段原样，无 {submission:…} 包裹）');
    assert.equal(doneFlag, true, 'delivered → onDone(true)');

    // ④ 失败路径：outcome:'failed' → onDone(false) + lostAnswers 记名。
    answerResult = { ok: true, value: { outcome: 'failed' } };
    let doneFlag2 = null;
    model.actions.answer(item, [0], undefined, (ok) => { doneFlag2 = ok; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(doneFlag2, false, 'failed → onDone(false)（不冒充成功）');
    assert.deepEqual(model.store.getSnapshot().lostAnswers,
      [{ batchId: 'ask-1-x', questionId: 'q1', question: '题目', sessionId: 's1', kind: 'answer' }],
      '没送达的迟到答案记名进 lostAnswers（面板报错名单；带所属会话 id 与动作分档——原会话出路句按档给「直接回复」还是「说明不作答」）');
    // 复合键去重——同 questionId 不同批次的两条丢失**都**要记（单 questionId
    // 键会吞第二条）。
    const item2 = { ...item, batchId: 'ask-2-y' };
    model.actions.answer(item2, ['a'], undefined, () => {});
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(model.store.getSnapshot().lostAnswers.length, 2, '跨批次同 questionId 不吞（复合键）');
    // 同一条重复 failed 不重复记：
    model.actions.answer(item, ['a'], undefined, () => {});
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(model.store.getSnapshot().lostAnswers.length, 2, '同复合键去重');
    // 消除动作：dismissLost 逐条收走（「知道了」）。
    model.actions.dismissLost('ask-1-x', 'q1');
    assert.deepEqual(model.store.getSnapshot().lostAnswers,
      [{ batchId: 'ask-2-y', questionId: 'q1', question: '题目', sessionId: 's1', kind: 'answer' }], '消除指定条');
    model.actions.dismissLost('ask-2-y', 'q1');
    assert.equal(model.store.getSnapshot().lostAnswers.length, 0, '消除后面板回到消隐口径');
    // RPC ok:false → onDone(false)，不进 lostAnswers（传输失败可重试）。
    answerResult = { ok: false, error: { code: 'x' } };
    let doneFlag3 = null;
    model.actions.answer(item, ['a'], undefined, (ok) => { doneFlag3 = ok; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(doneFlag3, false, 'RPC 失败 → onDone(false)');
    assert.equal(model.store.getSnapshot().lostAnswers.length, 0, 'RPC 失败不记 lost（可重试路径）');

    // ⑥ 迟到作答通道（需求 §4.4）：竞态补醒失败名单经 state().lost 随轮询并入——与本地
    // 记名同键去重；「知道了」消除后同名单不回弹。
    stateResult = {
      ok: true, value: { serverNow: 20_000, items: [], lost: [{ batchId: 'ask-9-z', questionId: 'q7', question: '题 7' }] }
    };
    await intervals[0].fn();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(model.store.getSnapshot().lostAnswers,
      [{ batchId: 'ask-9-z', questionId: 'q7', question: '题 7', kind: 'answer' }],
      '服务端 lost 名单随轮询并入面板报错（补醒失败可被人看到；缺 kind 补默认 answer 档）');
    await intervals[0].fn();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(model.store.getSnapshot().lostAnswers.length, 1, '同名单重复轮询不重复记');
    model.actions.dismissLost('ask-9-z', 'q7');
    await intervals[0].fn();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(model.store.getSnapshot().lostAnswers.length, 0, '消除后同名单不回弹（已消除集挡住）');
    model.dispose();
  } finally {
    // 假窗并进 eval 引导对象，无需还原 globalThis。
  }
});

test('J23（失败三分）：明确拒绝 ≠ 未收到确认；延长失败先复查真期限；读取恢复清错', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  let stateResult = { ok: true, value: { serverNow: 10_000, items: [] } };
  let stateCalls = 0;
  let answerMode = 'ok';
  let ignoreMode = 'ok';
  let extendMode = 'ok';
  const remoteNs = {
    state: () => { stateCalls += 1; return Promise.resolve(stateResult); },
    answer: () => answerMode === 'reject'
      ? Promise.reject(new Error('response lost'))
      : answerMode === 'refuse' ? Promise.resolve({ ok: false })
      : answerMode === 'refuseReason' ? Promise.resolve({
        ok: false, error: { code: 'async-tools/answer-rejected', message: '[async-tools] 作答被拒：未作答', details: {} }
      })
      : answerMode === 'goneMissing' ? Promise.resolve({ ok: true, value: { outcome: 'gone', undelivered: true } })
      : answerMode === 'goneDecided' ? Promise.resolve({ ok: true, value: { outcome: 'gone' } })
      : Promise.resolve({ ok: true, value: { outcome: 'delivered' } }),
    ignore: () => Promise.resolve(ignoreMode === 'goneMissing'
      ? { ok: true, value: { outcome: 'gone', undelivered: true } }
      : { ok: true, value: { outcome: 'delivered' } }),
    extend: () => extendMode === 'reject'
      ? Promise.reject(new Error('response lost'))
      : Promise.resolve(extendMode === 'refuse' ? {
        ok: false, error: { code: 'async-tools/operation-capacity', message: '[async-tools] 延长被拒', details: {} }
      } : { ok: true, value: { extended: 1 } })
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  model.actions.notePanelSession('s1');
  stateResult = { ok: true, value: { serverNow: 10_000, items: [{
    batchId: 'ask-3-a', sessionId: 's1', questionId: 'q3', question: '题目',
    options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 20_000, phase: 'open'
  }] } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  const item = model.store.getSnapshot().items[0];

  // ① RPC 拒绝（服务端可能已执行、只是响应丢失）→ 'submit'：不断定"未送达"。
  answerMode = 'reject';
  let done = null;
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(model.store.getSnapshot().callFailed, 'submit', 'RPC 拒绝＝没有确认');

  // ② 宿主明确拒绝（ok:false＋error 对象，请求已送达、服务端拒绝通道零副作用）
  //    → 'answerRejected'，与 ① 分开；缺 error 对象的 ok:false＝无有效确认
  //（'submit'，见 J23d 回执矩阵）。
  answerMode = 'refuseReason';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(model.store.getSnapshot().callFailed, 'answerRejected', '明确拒绝有专属旗标');
  assert.equal(model.store.getSnapshot().answerRejectReason, '[async-tools] 作答被拒：未作答',
    '回执 error.message 原样进拒绝原因');

  // ③ 读取恢复：成功轮询刷新面板（真实状态收敛不确定态），动作旗标不闪没；
  //    下一次同动作成功才清除。
  answerMode = 'ok';
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'answerRejected', '复查轮询不把动作旗标闪没（报错要能被看到）');
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(model.store.getSnapshot().callFailed, null, '同动作成功后清除失败旗标');

  // ③b 跨动作不牵连：提交被明确拒绝（answerRejected 挂起）→ 无关的延长成功
  //     不得抹掉提交族报错；随后同动作成功才清除（旗标族分歧的回归锚）。
  answerMode = 'refuseReason';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'answerRejected', '前置：提交族报错在场');
  extendMode = 'ok';
  model.actions.extendSession('s1', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'answerRejected',
    '延长成功只清延长族——提交失败的重试提示不得被无关动作的成功抹掉');
  answerMode = 'ok';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(model.store.getSnapshot().callFailed, null, '同动作（提交族）成功后清除');

  // ③c gone 两口径（需求 §4.4）：他处已落定的普通 gone 不记名（题目已有答案，
  //     交轮询收敛）；记录缺席（undelivered:true）→ 未送达名单——可消除、轮询
  //     不清、成功不清（逐条事实，与 lostAnswers 同款）。
  answerMode = 'goneDecided';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(model.store.getSnapshot().undelivered.length, 0,
    '他处已落定的普通 gone 不报未送达（收敛交轮询，不记名）');
  answerMode = 'goneMissing';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.deepEqual(model.store.getSnapshot().undelivered,
    [{ batchId: 'ask-3-a', questionId: 'q3', question: '题目', sessionId: 's1', kind: 'answer' }],
    '记录缺席的 gone：未送达名单逐字记入（复合键；带会话 id 与动作分档供所属会话面板归属渲染）');
  // 轮询清空 items（记录不在，state() 不再列出）——未送达名单必须保留：
  // 座位渲染条件（askHasFace）计名单，报错不能随条目清空闪没（需求 §4.4 判据）。
  stateResult = { ok: true, value: { serverNow: 12_000, items: [], lost: [] } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().items.length, 0, '前置：轮询已清空条目');
  assert.equal(model.store.getSnapshot().undelivered.length, 1, '轮询不清未送达名单');
  // 成功不清名单（未读失败不算处理完）——只有「知道了」手动消除。
  answerMode = 'ok';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(model.store.getSnapshot().undelivered.length, 1, '提交成功不清未送达名单');
  model.actions.dismissUndelivered('ask-3-a', 'q3');
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '「知道了」消除收走该条');

  // ③d 忽略提交同口径（需求 §4.4）：记录缺席的忽略 → 同一未送达名单；
  //     消除后再提交同题会重新记入（新尝试、新的未送达事实）。
  ignoreMode = 'goneMissing';
  model.actions.ignore(item, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(model.store.getSnapshot().undelivered.length, 1, '忽略命中记录缺席：未送达名单（与作答同口径）');
  ignoreMode = 'ok';
  model.actions.ignore(item, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(model.store.getSnapshot().undelivered.length, 1, '忽略成功同样不清名单');
  model.actions.dismissUndelivered('ask-3-a', 'q3');
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '手动消除后归零');

  // ③e 拒绝原因透传：回执 error 是 gateway rpcFailure 对象（{code,message,
  //     details}，voice-input 同款读法）——message 携带服务端拒绝原因（随
  //     agentLang）→ answerRejectReason 原样展示；message 缺席 → null（不猜因）；
  //     成功清除。
  answerMode = 'refuseReason';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(model.store.getSnapshot().callFailed, 'answerRejected', '明确拒绝档旗标');
  assert.equal(model.store.getSnapshot().answerRejectReason, '[async-tools] 作答被拒：未作答',
    '回执 error 原因串透传（不预判原因）');
  answerMode = 'ok';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(model.store.getSnapshot().answerRejectReason, null, '成功清除拒绝原因串');
  assert.equal(model.store.getSnapshot().callFailed, null, '成功清除拒绝旗标');

  // ④ 延长三分：RPC 拒绝 → 'extend' 且立即 poll() 复查真期限（state 再被调）。
  const stateCallsBefore = stateCalls;
  extendMode = 'reject';
  model.actions.extendSession('s1', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extend');
  assert.ok(stateCalls > stateCallsBefore, '延长失败路径必须补一次轮询（重试前核对真实期限）');

  // ⑤ 宿主明确拒绝延长（ok:false）→ 'extendRejected'，同样补轮询。
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  const stateCallsBefore2 = stateCalls;
  extendMode = 'refuse';
  model.actions.extendSession('s1', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extendRejected', '延长明确拒绝专属旗标');
  assert.ok(stateCalls > stateCallsBefore2, '明确拒绝后同样复查真期限');

  // ⑥ 重复操作语义保持：再次成功延长照常累加（不伪幂等）——回执 {extended:n} 透传。
  extendMode = 'ok';
  let extended = null;
  model.actions.extendSession('s1', (ok) => { extended = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(extended, true, '重复点击仍真实请求（累计行为在服务端，客户端不拦截）');

  // ⑦ 失败三分措辞（与需求 5.7.7 逐键一致）：未确认档不断定「未送达」也不冒称
  //    送达；明确拒绝档可断定未执行；未送达档直说未送达＋出路句独立成键
  //    （面板把出路行拼在名单行尾，J19 锚定）；加时两档各带刷新指引句。
  const zh = product.DICTIONARIES.zh, en = product.DICTIONARIES.en;
  assert.match(zh['ask.callFailed'], /无法确认/, 'zh 未确认档：不确定执行与否（不断定）');
  assert.doesNotMatch(zh['ask.callFailed'], /没有送达|未送达/, 'zh 未确认档不得断定未送达');
  assert.match(en['ask.callFailed'], /Couldn’t confirm/, 'en 未确认档同');
  assert.match(zh['ask.answerRejected'], /未提交/, 'zh 明确拒绝档：可断定未执行（未提交）');
  assert.match(en['ask.answerRejected'], /wasn’t submitted/, 'en 明确拒绝档同');
  assert.match(zh['ask.undelivered'], /未送达[\s\S]*无法在面板里重试/, 'zh 未送达档：直说未送达且不给面板重试假象');
  assert.match(en['ask.undelivered'], /wasn’t delivered[\s\S]*can’t be retried/, 'en 未送达档同');
  assert.match(zh['ask.lostReplySession'], /在原会话/, 'zh 未送达出路句（面板名单行尾拼装，J19 锚定）');
  assert.match(en['ask.lostReplySession'], /original session/, 'en 出路句同');
  assert.match(zh['ask.extendFailed'], /无法确认是否已加时/, 'zh 延长未确认：不确定执行与否');
  assert.match(zh['ask.extendFailedRefresh'], /等剩余时间刷新[\s\S]*避免重复加时/, 'zh 延长未确认：刷新指引诚实（重复加时会累加）');
  assert.match(en['ask.extendFailedRefresh'], /before extending again/, 'en 刷新指引同');
  assert.match(zh['ask.extendRejected'], /未能增加等待时间/, 'zh 延长明确拒绝档');
  assert.match(en['ask.extendRejected'], /No time was added/, 'en 延长明确拒绝档');
  assert.match(zh['ask.extendRejectedRefresh'], /刷新后的剩余时间/, 'zh 延长拒绝档：带刷新出路');
  assert.match(en['ask.extendRejectedRefresh'], /after the panel refreshes/, 'en 刷新出路同');
  model.dispose();
});

test('J23b（F03 空回执与终态回退处理）：answer/ignore 空回执＝未收到确认档（不冒称被拒、不悬置 busy）；处理异常同档释放', async () => {
  // 设计 §4.3（F03）：answer/ignore 的空回执（undefined/null/非对象——gateway
  // 异常形态下 resolve 出的非回执值）＝没有确认：不同于宿主明确拒绝（ok:false，
  // 可断定未执行），不冒称被拒、不对非对象回执取 result.error；按「未收到确认」
  // 档（ask.callFailed）交回并释放 busy。回执处理自身的异常同样以该档收尾——
  // 动作链末端的回退处理不悬置 busy。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  let stateResult = { ok: true, value: { serverNow: 10_000, items: [] } };
  let answerMode = 'ok';
  let ignoreMode = 'ok';
  const remoteNs = {
    state: () => Promise.resolve(stateResult),
    // 空回执三形态＋malformed（对象但字段读取抛错——终态回退处理腿用）。
    answer: () => answerMode === 'emptyUndef' ? Promise.resolve(undefined)
      : answerMode === 'emptyNull' ? Promise.resolve(null)
      : answerMode === 'primitive' ? Promise.resolve('receipt lost')
      : answerMode === 'malformed'
        ? Promise.resolve({ get ok() { throw new Error('malformed receipt'); } })
      : Promise.resolve({ ok: true, value: { outcome: 'delivered' } }),
    ignore: () => ignoreMode === 'emptyUndef' ? Promise.resolve(undefined)
      : ignoreMode === 'emptyNull' ? Promise.resolve(null)
      : ignoreMode === 'primitive' ? Promise.resolve('')
      : Promise.resolve({ ok: true, value: { outcome: 'delivered' } }),
    extend: () => Promise.resolve({ ok: true, value: { extended: 1 } })
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  model.actions.notePanelSession('s1');
  stateResult = { ok: true, value: { serverNow: 10_000, items: [{
    batchId: 'ask-f03-a', sessionId: 's1', questionId: 'qf', question: '题目',
    options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 20_000, phase: 'open'
  }] } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  const item = model.store.getSnapshot().items[0];

  // ① answer 空回执＝没有确认：三形态都进「未收到确认」档并释放按钮（修前红：
  //    undefined/null 形态读 result.error 抛 TypeError、busy 悬置〔done 不被
  //    调用〕；原语形态冒称 answerRejected）。
  for (const mode of ['emptyUndef', 'emptyNull', 'primitive']) {
    answerMode = mode;
    let done = null;
    model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(done, false, `answer 空回执（${mode}）：onDone(false) 释放按钮（修前红＝悬置）`);
    assert.equal(model.store.getSnapshot().callFailed, 'submit',
      `answer 空回执（${mode}）：未收到确认档（修前红＝冒称明确拒绝/抛错）`);
  }
  // ② ignore 同口径（修前红同判据）。
  for (const mode of ['emptyUndef', 'emptyNull', 'primitive']) {
    ignoreMode = mode;
    let done = null;
    model.actions.ignore(item, (ok) => { done = ok; });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(done, false, `ignore 空回执（${mode}）：onDone(false) 释放按钮`);
    assert.equal(model.store.getSnapshot().callFailed, 'submit',
      `ignore 空回执（${mode}）：未收到确认档`);
  }
  // ③ 处理异常时的终态回退处理：回执字段读取抛错 → 记日志、同档释放（修前红＝busy 悬置）。
  answerMode = 'malformed';
  let doneBoom = null;
  model.actions.answer(item, ['a'], undefined, (ok) => { doneBoom = ok; });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(doneBoom, false, '处理异常：onDone(false) 释放按钮（修前红＝悬置）');
  assert.equal(model.store.getSnapshot().callFailed, 'submit', '处理异常：未收到确认档收尾');
  // ④ 契约不回归：正常回执照常 onDone(true) 且清档。
  answerMode = 'ok';
  let doneOk = null;
  model.actions.answer(item, ['a'], undefined, (ok) => { doneOk = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(doneOk, true, '正常回执照常成功释放');
  assert.equal(model.store.getSnapshot().callFailed, null, '成功清失败档');
  model.dispose();
});

test('J23d（RPC-SHAPE/R-02 回执矩阵）：三动作 × 回执形态——畸形/空/缺字段/未知码/空载荷＝未确认（保留在途、立即 state 刷新、释放恰一次）；仅可证写前拒绝（已知零副作用码）才明确拒绝；ok:true 载荷形状无效不冒充成功', async () => {
  // 021 同口径（readEnvelope）：封套与载荷先于业务判读。修前红——answer/ignore
  // 的对象形缺 ok／ok 非布尔／ok:false 缺 error 对象都误入「明确拒绝」分支
  //（清在途＋answerRejected）；extend resolve(undefined/null) 先清在途再读
  // result.error 抛 TypeError（then 第二参数接不到、busy 悬置、无 poll）；
  // ok:true 无 value 误报「无在窗批」。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  let stateResult = { ok: true, value: { serverNow: 10_000, items: [] } };
  let answerResult = { ok: true, value: { outcome: 'delivered' } };
  let ignoreResult = { ok: true, value: { outcome: 'delivered' } };
  let extendResult = { ok: true, value: { extended: 1 } };
  let stateCalls = 0;
  let lastSubmission = null;
  const remoteNs = {
    state: (submission) => { stateCalls += 1; lastSubmission = submission; return Promise.resolve(stateResult); },
    answer: () => Promise.resolve(answerResult),
    ignore: () => Promise.resolve(ignoreResult),
    extend: () => Promise.resolve(extendResult)
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  model.actions.notePanelSession('s1');
  stateResult = { ok: true, value: { serverNow: 10_000, items: [{
    batchId: 'ask-r02-a', sessionId: 's1', questionId: 'qr', question: '题目',
    options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 20_000, phase: 'open'
  }] } };
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  await intervals[0].fn();
  await flush();
  const item = model.store.getSnapshot().items[0];
  const REFUSAL = { ok: false, error: { code: 'async-tools/answer-rejected', message: '[async-tools] 拒绝', details: {} } };
  // 对照形态在前（在途登记干净时可断言「终局已清」）；未确认形态在后——
  // 它们的在途登记按设计保留（后续 state 读取继续携带 operationId 核对），
  // 不再让后面的终局腿断言「不携带」（残留是保留语义，不是泄漏）。
  const shapes = [
    { name: '合法成功（对照）', receipt: null, kind: 'ok' },
    { name: '合法明确拒绝（对照，已知零副作用码）', receipt: REFUSAL, kind: 'rejected' },
    { name: 'resolve undefined', receipt: undefined, kind: 'unconfirmed' },
    { name: 'resolve null', receipt: null, kind: 'unconfirmed' },
    { name: '空对象缺 ok', receipt: {}, kind: 'unconfirmed' },
    { name: 'ok 非布尔', receipt: { ok: 'yes' }, kind: 'unconfirmed' },
    { name: 'ok:false 缺 error 对象', receipt: { ok: false }, kind: 'unconfirmed' },
    { name: 'ok:false+error 无码对象（{}）', receipt: { ok: false, error: {} }, kind: 'unconfirmed' },
    { name: 'gateway/internal（执行后包装，不能证未执行）', receipt: {
      ok: false, error: { code: 'gateway/internal', message: 'after dispatch', details: {} }
    }, kind: 'unconfirmed' },
    { name: 'ok:true 无 value', receipt: { ok: true }, kind: 'unconfirmed' },
    { name: 'ok:true+空 value 对象（缺 outcome/extended）', receipt: { ok: true, value: {} }, kind: 'unconfirmed' },
    { name: '未知 outcome 串', receipt: { ok: true, value: { outcome: 'weird' } }, kind: 'unconfirmed' }
  ];
  const submitExpect = { unconfirmed: 'submit', rejected: 'answerRejected', ok: null };
  const extendExpect = { unconfirmed: 'extend', rejected: 'extendRejected', ok: null };
  const doneExpect = { unconfirmed: false, rejected: false, ok: true };
  for (const shape of shapes) {
    const okReceipt = shape.kind === 'ok';
    // answer：未确认＝'submit'＋立即刷新＋在途保留；拒绝＝'answerRejected'＋在途清；
    // 成功＝清档＋在途清。
    answerResult = okReceipt ? { ok: true, value: { outcome: 'delivered' } } : shape.receipt;
    let doneCount = 0; let doneValue = null;
    const callsBefore = stateCalls;
    model.actions.answer(item, ['a'], undefined, (ok) => { doneCount += 1; doneValue = ok; });
    await flush();
    assert.equal(doneCount, 1, `answer（${shape.name}）：onDone 恰一次（修前红＝异常形态悬置）`);
    assert.equal(doneValue, doneExpect[shape.kind], `answer（${shape.name}）：onDone 值`);
    if (shape.kind === 'ok') {
      // 成功只清提交族——延长族旗标（上一形态的 extend 腿残留）不受牵连，
      // 断言只核提交族已清。
      assert.ok(!['submit', 'answerRejected'].includes(model.store.getSnapshot().callFailed),
        `answer（${shape.name}）：提交族旗标已清（成功只清本族）`);
    } else {
      assert.equal(model.store.getSnapshot().callFailed, submitExpect[shape.kind],
        `answer（${shape.name}）：callFailed=${submitExpect[shape.kind]}`);
    }
    if (shape.kind === 'unconfirmed') {
      assert.ok(stateCalls > callsBefore, `answer（${shape.name}）：立即补一次 state 刷新（修前红＝只释放不刷新）`);
      await intervals[0].fn();
      await flush();
      assert.equal(typeof lastSubmission.operationId, 'string',
        `answer（${shape.name}）：未确认保留在途登记（state 读取携带 operationId 核对，不自动重发）`);
    } else {
      await intervals[0].fn();
      await flush();
      assert.equal(lastSubmission.operationId, undefined,
        `answer（${shape.name}）：终局（成功/明确拒绝）在途已清（state 读取不携带 operationId）`);
    }
    // ignore：同口径。
    ignoreResult = okReceipt ? { ok: true, value: { outcome: 'delivered' } } : shape.receipt;
    doneCount = 0;
    const ignoreCallsBefore = stateCalls;
    model.actions.ignore(item, (ok) => { doneCount += 1; doneValue = ok; });
    await flush();
    assert.equal(doneCount, 1, `ignore（${shape.name}）：onDone 恰一次`);
    assert.equal(doneValue, doneExpect[shape.kind], `ignore（${shape.name}）：onDone 值`);
    if (shape.kind === 'ok') {
      assert.ok(!['submit', 'answerRejected'].includes(model.store.getSnapshot().callFailed),
        `ignore（${shape.name}）：提交族旗标已清（成功只清本族）`);
    } else {
      assert.equal(model.store.getSnapshot().callFailed, submitExpect[shape.kind],
        `ignore（${shape.name}）：callFailed=${submitExpect[shape.kind]}`);
    }
    if (shape.kind === 'unconfirmed') {
      assert.ok(stateCalls > ignoreCallsBefore, `ignore（${shape.name}）：立即补一次 state 刷新`);
    }
    // extend：未确认＝'extend'（可能已生效）且不冒「无在窗批」；拒绝＝
    // 'extendRejected'；成功＝清档（extended:1 非零）。
    extendResult = okReceipt ? { ok: true, value: { extended: 1 } } : shape.receipt;
    doneCount = 0;
    const extendCallsBefore = stateCalls;
    model.actions.extendSession('s1', (ok) => { doneCount += 1; doneValue = ok; });
    await flush();
    assert.equal(doneCount, 1, `extend（${shape.name}）：onDone 恰一次（修前红＝undefined/null 读 error 抛错悬置）`);
    assert.equal(doneValue, doneExpect[shape.kind], `extend（${shape.name}）：onDone 值`);
    assert.equal(model.store.getSnapshot().callFailed, extendExpect[shape.kind],
      `extend（${shape.name}）：callFailed=${extendExpect[shape.kind]}`);
    assert.equal(model.store.getSnapshot().extendNoWaitingSession, null,
      `extend（${shape.name}）：无在窗批标记不误触（修前红＝ok:true 缺 value 误报无在窗批）`);
    if (shape.kind === 'unconfirmed') {
      assert.ok(stateCalls > extendCallsBefore, `extend（${shape.name}）：立即复查真期限`);
    }
  }
  // 返修八③：onDone 首次调用后抛错 ⇒ 落入终端 catch 不再重复回调（once
  // guard 覆盖 catch 路径——修前红＝catch 再调一次共 2）；按「未收到确认」档
  // 收尾并补 poll。
  extendResult = { ok: true, value: { extended: 1 } };
  let boomCalls = 0;
  const boomCallsBefore = stateCalls;
  model.actions.extendSession('s1', () => { boomCalls += 1; throw new Error('onDone boom'); });
  await flush();
  assert.equal(boomCalls, 1, 'onDone 抛错后终端 catch 不再重复回调（once guard）');
  assert.equal(model.store.getSnapshot().callFailed, 'extend', 'onDone 抛错落入 catch：按未收到确认档收尾');
  assert.ok(stateCalls > boomCallsBefore, 'catch 路径同样补 poll（返修八④）');
  // extend 回执 value getter 抛错（封套判读读取 value 即抛）⇒ 同样一次收尾。
  extendResult = { ok: true, get value() { throw new Error('malformed'); } };
  let getterCalls = 0;
  model.actions.extendSession('s1', () => { getterCalls += 1; });
  await flush();
  assert.equal(getterCalls, 1, 'value getter 抛错：onDone 恰一次（终端回退处理）');
  assert.equal(model.store.getSnapshot().callFailed, 'extend', 'getter 抛错：未收到确认档收尾');
  // 收尾对照：extended:0 仍如实报「无在窗批」（成功形态内的既有行为不回归）。
  extendResult = { ok: true, value: { extended: 0 } };
  let doneZero = null;
  model.actions.extendSession('s1', (ok) => { doneZero = ok; });
  await flush();
  assert.equal(doneZero, true, 'extended:0 是合法成功');
  assert.equal(model.store.getSnapshot().extendNoWaitingSession, 's1', 'extended:0 如实报无在窗批（既有行为不回归）');
  model.dispose();
});

test('J23e（extend 回执 extended 取值，设计 §4.2）：非负安全整数才是有效确认——0、1、Number.MAX_SAFE_INTEGER 成功（onDone(true)、清延长族旗标、读取不带 operationId）；1.5、-1、"1"、2**53 按回执无法确认处理（onDone(false)、callFailed=extend、不报无在窗批、立即刷新、在途登记保留）', async () => {
  // 修前红：客户端只查「数值、有限、非负」，1.5 与 2**53 被当作成功——清在途
  // 登记、不报未确认。成功腿在前：未确认腿留下的在途登记会让后面的读取携带
  // operationId（保留语义：轮询按会话带上最近一条未确认动作的操作 ID）。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  const stateResult = { ok: true, value: { serverNow: 10_000, items: [] } };
  let extendResult = { ok: true, value: { extended: 1 } };
  let stateCalls = 0;
  let extendCalls = 0;
  let lastSubmission = null;
  const remoteNs = {
    state: (submission) => { stateCalls += 1; lastSubmission = submission; return Promise.resolve(stateResult); },
    answer: () => Promise.resolve({ ok: true, value: { outcome: 'delivered' } }),
    ignore: () => Promise.resolve({ ok: true, value: { outcome: 'delivered' } }),
    extend: () => { extendCalls += 1; return Promise.resolve(extendResult); }
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  model.actions.notePanelSession('s1');
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  await intervals[0].fn();
  await flush();
  /** 一腿：改 extendResult → extendSession('s1') → flush；记下 onDone、紧随的读取次数与本次 extend 调用数。 */
  const extend = async (extended) => {
    extendResult = { ok: true, value: { extended } };
    const done = { count: 0, value: null };
    const callsBefore = stateCalls;
    const extendBefore = extendCalls;
    model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
    await flush();
    return { done, reads: stateCalls - callsBefore, extendCalls: extendCalls - extendBefore };
  };
  const snapshot = () => model.store.getSnapshot();
  const MAX = Number.MAX_SAFE_INTEGER;

  // 成功腿 S1–S3。
  for (const [leg, extended] of [['S1', 0], ['S2', 1], ['S3', MAX]]) {
    if (leg === 'S2') {
      // 新模型上延长族旗标本来为空，「被清除」恒真——先送一次明确拒绝挂起
      // extendRejected，再断言成功回执把它清掉。
      extendResult = { ok: false, error: { code: 'async-tools/operation-capacity', message: '[async-tools] 拒绝', details: {} } };
      model.actions.extendSession('s1', () => {});
      await flush();
      assert.equal(snapshot().callFailed, 'extendRejected', '装置自检：明确拒绝挂起 extendRejected');
    }
    const { done, reads, extendCalls: extendCallsThisLeg } = await extend(extended);
    assert.equal(extendCallsThisLeg, 1, `${leg}：extend 替身恰被调用一次`);
    assert.equal(done.count, 1, `${leg}（extended=${extended}）：onDone 恰一次`);
    assert.equal(done.value, true, `${leg}：onDone(true)`);
    assert.ok(!['extend', 'extendRejected'].includes(snapshot().callFailed),
      `${leg}：成功清延长族失败旗标`);
    assert.equal(snapshot().extendNoWaitingSession, extended === 0 ? 's1' : null,
      `${leg}：无在窗批标记只在 extended 为 0 时置位`);
    assert.equal(reads, 1, `${leg}：成功后立即补一次状态读取`);
    await intervals[0].fn();
    await flush();
    assert.equal(lastSubmission.operationId, undefined, `${leg}：随后那次读取不带 operationId`);
  }

  // 未确认腿 U1–U4（修前红＝U1、U4 被当作成功）。四腿共用一个模型，callFailed 与
  // 在途登记沿用前腿取值；每腿先断言 extend 替身恰被调用一次，再断言这两项——
  // 本腿确实发出了调用而成功分支会清掉它们，它们仍在即由本腿的未确认处置留下。
  for (const [leg, extended] of [['U1', 1.5], ['U2', -1], ['U3', '1'], ['U4', 2 ** 53]]) {
    const { done, reads, extendCalls: extendCallsThisLeg } = await extend(extended);
    assert.equal(extendCallsThisLeg, 1, `${leg}：extend 替身恰被调用一次`);
    assert.equal(done.count, 1, `${leg}（extended=${extended}）：onDone 恰一次`);
    assert.equal(done.value, false, `${leg}：onDone(false)——非负安全整数之外的取值不是有效确认`);
    assert.equal(snapshot().callFailed, 'extend', `${leg}：callFailed=extend（可能已生效）`);
    assert.equal(snapshot().extendNoWaitingSession, null, `${leg}：不报无在窗批`);
    assert.equal(reads, 1, `${leg}：调用后立即多一次状态读取`);
    await intervals[0].fn();
    await flush();
    assert.equal(typeof lastSubmission.operationId, 'string',
      `${leg}：在途登记保留——随后那次读取携带 operationId 核对，不自动重发`);
  }
  model.dispose();
});

// ── J23f／J23g／J23h（延长调用同步抛错、extended 单次读取、收尾逐步保护；设计 §4.2）──

/** 延长回执装置：s1 会话已观察、首读完成。命名空间方法经 `rig.remote` 暴露，各腿
 * 在调用前改写或删除（方法撤下）。每腿新建一套模型——前腿留在途登记会让后面的
 * 读取携带 operationId，干扰本腿对登记的观测。 */
async function makeExtendRig(product, intervals, flush) {
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  const rig = { stateCalls: 0, extendCalls: 0, lastSubmission: null };
  const before = intervals.length;
  const remote = {
    state: (submission) => {
      rig.stateCalls += 1;
      rig.lastSubmission = submission;
      return Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [] } });
    },
    answer: () => Promise.resolve({ ok: true, value: { outcome: 'delivered' } }),
    ignore: () => Promise.resolve({ ok: true, value: { outcome: 'delivered' } }),
    extend: () => { rig.extendCalls += 1; return Promise.resolve({ ok: true, value: { extended: 1 } }); }
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remote);
  const own = intervals.slice(before); // 只驱动本模型登记的轮询槽
  model.actions.notePanelSession('s1');
  await flush();
  for (const slot of own) await slot.fn(); // 驱动一次完成首读
  await flush();
  return Object.assign(rig, { model, remote, own });
}

/** state 读取是否携带在途操作 ID（只核对、不自动重发的那一个）。 */
const opIdState = (submission) => (submission.operationId === undefined ? 'absent' : 'carried');

/** 驱动一次轮询读取（模拟下一个轮询 tick）。 */
async function nextPoll(rig, flush) {
  for (const slot of rig.own) await slot.fn();
  await flush();
}

test('J23f（extend 调用同步抛错，设计 §4.2）：RPC 方法调用本身同步抛错＝请求从未发出——不向调用方抛出、onDone 恰一次且为 false、callFailed=extend（不报无在窗批）、立即复查且在途登记已撤销（本次与随后的读取都不带 operationId）、错误只记录；onDone 自身抛错或复查读取也发不出时同样不向调用方抛出；面板按既有键报未确认；对照：Promise 拒绝＝请求可能已送达，在途登记保留', async () => {
  // 修前红：remote.extend(...) 不在 try 内，同步抛错原样冒到点击处、onDone 零次；
  // 在途登记已在调用前写入，随后的每次读取都携带这个从未发出的 operationId。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
  // 模型的失败记录走全局 console.error：只截留延长处理的记录，其余原样转给原函数。
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[dsh-async-tools] ask extend handling failed')) errors.push(args.map(String).join(' '));
    else originalError(...args);
  };
  try {
    // 1. 同步抛错三形态：替身直接抛错；方法已撤下（真实宿主下唯一可达的形态：
    //    命名空间 remove 经 Reflect.deleteProperty 删掉方法属性）；返回值无 then。
    //    改写后的替身自行计入 extendCalls：调用过再抛错／返回无 then 的值记 1，方法
    //    已撤下记 0。
    const forms = [
      ['替身直接抛错', (rig) => { rig.remote.extend = () => { rig.extendCalls += 1; throw new Error('sync boom'); }; }, 'sync boom', 1],
      ['方法已撤下', (rig) => { delete rig.remote.extend; }, 'remote.extend is not a function', 0],
      ['返回值无 then', (rig) => { rig.remote.extend = () => { rig.extendCalls += 1; return undefined; }; }, undefined, 1]
    ];
    for (const [form, rewire, message, extendCalls] of forms) {
      const rig = await makeExtendRig(product, intervals, flush);
      rewire(rig);
      const done = { count: 0, value: null };
      const readsBefore = rig.stateCalls;
      const errorsBefore = errors.length;
      let thrown = null;
      try {
        rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      } catch (error) { thrown = error; }
      const readsRightAfter = rig.stateCalls - readsBefore;
      const opIdRightAfter = opIdState(rig.lastSubmission);
      await nextPoll(rig, flush);
      const snapshot = rig.model.store.getSnapshot();
      assert.deepEqual({
        thrown: thrown === null ? null : String(thrown.message),
        done, callFailed: snapshot.callFailed, noWaiting: snapshot.extendNoWaitingSession,
        extendCalls: rig.extendCalls, readsRightAfter, opIdRightAfter, opIdNextRead: opIdState(rig.lastSubmission),
        logged: errors.length - errorsBefore
      }, {
        thrown: null, done: { count: 1, value: false }, callFailed: 'extend', noWaiting: null,
        extendCalls, readsRightAfter: 1, opIdRightAfter: 'absent', opIdNextRead: 'absent', logged: 1
      }, `${form}：未确认收尾、在途登记已撤销`);
      assert.ok(errors[errorsBefore].includes(message ?? 'ask extend handling failed'),
        `${form}：记录的是原错误（${errors[errorsBefore]}）`);
      rig.model.dispose();
    }

    // 2. onDone 自身抛错：只记录（同步抛错与回调抛错各一条），不向调用方抛出，不再重复回调。
    {
      const rig = await makeExtendRig(product, intervals, flush);
      rig.remote.extend = () => { throw new Error('sync boom'); };
      const errorsBefore = errors.length;
      let calls = 0;
      let thrown = null;
      try {
        rig.model.actions.extendSession('s1', () => { calls += 1; throw new Error('onDone boom'); });
      } catch (error) { thrown = error; }
      assert.equal(thrown, null, 'onDone 抛错：不向调用方抛出');
      assert.deepEqual(
        { calls, callFailed: rig.model.store.getSnapshot().callFailed, opId: opIdState(rig.lastSubmission), logged: errors.length - errorsBefore },
        { calls: 1, callFailed: 'extend', opId: 'absent', logged: 2 }, 'onDone 抛错：回调恰一次、未确认收尾、登记已撤销');
      assert.ok(errors[errorsBefore + 1].includes('onDone boom'), 'onDone 抛错：回调的错误被记录');
      rig.model.dispose();
    }

    // 3. 复查读取也发不出（state 方法同已撤下）：完成回调照常，按钮不悬置忙态。
    {
      const rig = await makeExtendRig(product, intervals, flush);
      delete rig.remote.extend;
      delete rig.remote.state;
      const errorsBefore = errors.length;
      const done = { count: 0, value: null };
      let thrown = null;
      try {
        rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      } catch (error) { thrown = error; }
      assert.equal(thrown, null, '复查读取发不出：不向调用方抛出');
      assert.deepEqual(done, { count: 1, value: false }, '复查读取发不出：onDone 恰一次且为 false');
      assert.equal(rig.model.store.getSnapshot().callFailed, 'extend', '复查读取发不出：未确认档');
      assert.deepEqual(errors.slice(errorsBefore).map((line) => /remote\.(extend|state) is not a function/.exec(line)?.[0]),
        ['remote.extend is not a function', 'remote.state is not a function'], '调用抛错与复查读取发起失败各记录一条');
      rig.model.dispose();
    }

    // 4. 点击处：延长按钮的 onClick 不接回调——方法撤下后点击不抛错，面板按既有键报未确认。
    {
      let snap = { status: 'ready', value: {}, user: {} };
      let scopeListener = null;
      const scope = {
        getSnapshot: () => snap,
        subscribe: (fn) => { scopeListener = fn; return () => {}; },
        mutate: async () => true
      };
      const remote = {
        state: () => Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [] } }),
        extend: () => Promise.resolve({ ok: true, value: { extended: 1 } })
      };
      // E7 同款骨架：开关关闭时构造（跳过构造期首询）→ 开启后注入 → 直接渲染 AskPanel。
      const model = product.createAskModel({ configForms: { get: () => scope }, remote: {} }, remote);
      snap = { status: 'ready', value: { askTakeover: true }, user: {} };
      scopeListener();
      model.store.getSnapshot().items = [
        { batchId: 'B1', sessionId: 's-ext', questionId: 'q1', question: '题目', options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' }
      ];
      const renderPanel = () => panelOf(react.render(() => product.AskPanel({ ask: model, sessionId: 's-ext' })));
      const button = renderPanel().children
        .find((child) => child?.props?.className === 'ats-ask-headrow')?.children
        .find((child) => child?.props?.className === 'ats-ask-extend');
      assert.equal(typeof button?.props?.onClick, 'function', '装置自检：标题行有延长按钮');
      delete remote.extend;
      assert.doesNotThrow(() => button.props.onClick(), '方法撤下后点击不抛错');
      await flush();
      let failedLine;
      (function walk(node) {
        if (failedLine !== undefined || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (node?.props?.className === 'ats-ask-failed' && failedLine === undefined) failedLine = node;
        if (node?.props?.children) walk(node.props.children);
        if (node?.children) walk(node.children);
      })(renderPanel());
      assert.equal(String(failedLine?.children),
        product.DICTIONARIES.en['ask.extendFailed'] + ' ' + product.DICTIONARIES.en['ask.extendFailedRefresh'],
        '面板按既有键 ask.extendFailed＋ask.extendFailedRefresh 报未确认');
      model.dispose();
    }

    // 5. 对照：Promise 拒绝＝请求可能已送达——同样未确认收尾，但在途登记保留。
    {
      const rig = await makeExtendRig(product, intervals, flush);
      rig.remote.extend = () => Promise.reject(new Error('response lost'));
      const done = { count: 0, value: null };
      const errorsBefore = errors.length;
      let thrown = null;
      try {
        rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      } catch (error) { thrown = error; }
      await nextPoll(rig, flush);
      assert.deepEqual({
        thrown, done, callFailed: rig.model.store.getSnapshot().callFailed,
        opIdNextRead: opIdState(rig.lastSubmission), logged: errors.length - errorsBefore
      }, { thrown: null, done: { count: 1, value: false }, callFailed: 'extend', opIdNextRead: 'carried', logged: 0 },
      'Promise 拒绝：未确认收尾、在途登记保留');
      rig.model.dispose();
    }
  } finally {
    console.error = originalError;
  }
});

test('J23g（extended 单次读取，设计 §4.2）：成功回执的 extended 只读一次成普通值，判读与「无在窗批」组装用同一读值——首读 1 后读 0 的 getter：确认成功、不报无在窗批、恰读一次；首读 0 后读 1 的 getter：报无在窗批、恰读一次；extended 取值抛错：按回执无法确认收尾（onDone 恰一次 false、callFailed=extend、不报无在窗批、在途登记保留并立即复查）', async () => {
  // 修前红：判读读两次、组装读一次（共三次）——首读 1 后读 0 的 getter 同时报成功
  // 与「没有还在等待回答的问题」。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[dsh-async-tools] ask extend handling failed')) errors.push(args.map(String).join(' '));
    else originalError(...args);
  };
  /** 带 getter 的成功回执：`extended` 首读返回 first，之后返回另一侧；计读取次数。 */
  const receiptWithGetter = (onRead) => {
    let reads = 0;
    const value = {};
    Object.defineProperty(value, 'extended', {
      get() { reads += 1; return onRead(reads); },
      enumerable: true
    });
    return { value, reads: () => reads };
  };
  try {
    // 1. 判读与组装同一读值。
    for (const [leg, first, noWaiting] of [['首读 1 后读 0', 1, null], ['首读 0 后读 1', 0, 's1']]) {
      const rig = await makeExtendRig(product, intervals, flush);
      const receipt = receiptWithGetter((reads) => (reads === 1 ? first : 1 - first));
      rig.remote.extend = () => Promise.resolve({ ok: true, value: receipt.value });
      const done = { count: 0, value: null };
      rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      await nextPoll(rig, flush);
      assert.deepEqual({
        done, noWaiting: rig.model.store.getSnapshot().extendNoWaitingSession,
        callFailed: rig.model.store.getSnapshot().callFailed, reads: receipt.reads(), opIdNextRead: opIdState(rig.lastSubmission)
      }, { done: { count: 1, value: true }, noWaiting, callFailed: null, reads: 1, opIdNextRead: 'absent' },
      `${leg}：extended 恰读一次，成功确认与无在窗批判断用同一读值`);
      rig.model.dispose();
    }

    // 2. 取值抛错：请求已送达（Promise 已结算成功），按回执无法确认处理——在途登记保留。
    {
      const rig = await makeExtendRig(product, intervals, flush);
      const errorsBefore = errors.length;
      const value = {};
      Object.defineProperty(value, 'extended', { get() { throw new Error('malformed extended'); }, enumerable: true });
      rig.remote.extend = () => Promise.resolve({ ok: true, value });
      const done = { count: 0, value: null };
      const readsBefore = rig.stateCalls;
      let thrown = null;
      try {
        rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      } catch (error) { thrown = error; }
      await flush();
      const readsRightAfter = rig.stateCalls - readsBefore;
      const opIdRightAfter = opIdState(rig.lastSubmission);
      await nextPoll(rig, flush);
      assert.deepEqual({
        thrown, done, callFailed: rig.model.store.getSnapshot().callFailed,
        noWaiting: rig.model.store.getSnapshot().extendNoWaitingSession,
        readsRightAfter, opIdRightAfter, opIdNextRead: opIdState(rig.lastSubmission), logged: errors.length - errorsBefore
      }, {
        thrown: null, done: { count: 1, value: false }, callFailed: 'extend', noWaiting: null,
        readsRightAfter: 1, opIdRightAfter: 'carried', opIdNextRead: 'carried', logged: 1
      }, 'extended 取值抛错：未确认收尾、立即复查、在途登记保留');
      assert.ok(errors[errorsBefore].includes('malformed extended'), 'extended 取值抛错：记录的是原错误');
      rig.model.dispose();
    }
  } finally {
    console.error = originalError;
  }
});

test('J23h（延长收尾逐步保护，设计 §4.2）：「未收到确认」档收尾的标记与通知、复查读取、收尾回调逐个各自保护——成功回执处理里的复查读取抛错、落入 Promise 链末端的回退处理后再抛：onDone 恰一次 false、在途登记已撤销、各记录一条、无未处理拒绝；末端回退处理里的通知抛错：复查读取照发、onDone 恰一次 false、在途登记保留；RPC 调用同步抛错且通知抛错：复查读取不被跳过', async () => {
  // 修前红：末端回退处理与同步 catch 都没有逐步保护——通知或复查读取抛错时，末端
  // 回退处理自己抛出成为未处理的拒绝、onDone 零次；同步 catch 里通知抛错则跳过复查。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[dsh-async-tools] ask extend handling failed')) errors.push(args.map(String).join(' '));
    else originalError(...args);
  };
  // 未处理拒绝由本用例自己记录：挂上监听后 node 不再按默认方式抛出，等一轮宏任务
  // 让它发出，再断言有没有。
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(String(reason?.message ?? reason)); };
  process.on('unhandledRejection', onUnhandled);
  const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  /** 只在接下来 times 次通知时抛错的 store 订阅回调：之后的轮询结算照常通知，装置自己不坏。 */
  const subscribeBoom = (model, times) => {
    let left = times;
    return model.store.subscribe(() => {
      if (left > 0) {
        left -= 1;
        throw new Error('listener boom');
      }
    });
  };
  try {
    // 1. 成功回执处理里的复查读取抛错（state 方法已撤下）→ 落入末端回退处理，那里的
    //    复查读取再抛。
    {
      const rig = await makeExtendRig(product, intervals, flush);
      delete rig.remote.state;
      const done = { count: 0, value: null };
      const errorsBefore = errors.length;
      const unhandledBefore = unhandled.length;
      let thrown = null;
      try {
        rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      } catch (error) { thrown = error; }
      await flush();
      await settled();
      assert.deepEqual({
        thrown, done, callFailed: rig.model.store.getSnapshot().callFailed,
        logged: errors.length - errorsBefore, unhandled: unhandled.length - unhandledBefore
      }, { thrown: null, done: { count: 1, value: false }, callFailed: 'extend', logged: 2, unhandled: 0 },
      '回执处理里复查读取抛错：末端回退处理照常收尾，无未处理拒绝');
      assert.deepEqual(errors.slice(errorsBefore).map((line) => /remote\.state is not a function/.test(line)), [true, true],
        '回执处理里的错误与末端回退处理里再次发不出的复查读取各记录一条');
      rig.remote.state = (submission) => {
        rig.lastSubmission = submission;
        return Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [] } });
      };
      await nextPoll(rig, flush);
      assert.equal(opIdState(rig.lastSubmission), 'absent', '成功分支已撤销在途登记：随后的读取不带 operationId');
      rig.model.dispose();
    }

    // 2. 通知抛错（store 订阅回调抛错）：无有效确认回执 → 回执处理里的通知抛错 →
    //    末端回退处理里的通知再抛 → 复查读取照发。
    {
      const rig = await makeExtendRig(product, intervals, flush);
      const off = subscribeBoom(rig.model, 2);
      rig.remote.extend = () => Promise.resolve({ ok: true });
      const done = { count: 0, value: null };
      const readsBefore = rig.stateCalls;
      const errorsBefore = errors.length;
      const unhandledBefore = unhandled.length;
      let thrown = null;
      try {
        rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      } catch (error) { thrown = error; }
      await flush();
      await settled();
      const readsRightAfter = rig.stateCalls - readsBefore;
      const opIdRightAfter = opIdState(rig.lastSubmission);
      off();
      assert.deepEqual({
        thrown, done, callFailed: rig.model.store.getSnapshot().callFailed,
        readsRightAfter, opIdRightAfter, logged: errors.length - errorsBefore, unhandled: unhandled.length - unhandledBefore
      }, {
        thrown: null, done: { count: 1, value: false }, callFailed: 'extend',
        readsRightAfter: 1, opIdRightAfter: 'carried', logged: 2, unhandled: 0
      }, '末端回退处理里通知抛错：复查读取照发、未确认收尾、在途登记保留、无未处理拒绝');
      assert.deepEqual(errors.slice(errorsBefore).map((line) => line.includes('listener boom')), [true, true],
        '回执处理里与末端回退处理里的通知错误各记录一条');
      rig.model.dispose();
    }

    // 3. RPC 调用同步抛错且通知抛错：复查读取不被跳过。
    {
      const rig = await makeExtendRig(product, intervals, flush);
      const off = subscribeBoom(rig.model, 1);
      rig.remote.extend = () => { throw new Error('sync boom'); };
      const done = { count: 0, value: null };
      const readsBefore = rig.stateCalls;
      const errorsBefore = errors.length;
      let thrown = null;
      try {
        rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      } catch (error) { thrown = error; }
      const readsRightAfter = rig.stateCalls - readsBefore;
      off();
      assert.deepEqual({
        thrown, done, callFailed: rig.model.store.getSnapshot().callFailed,
        readsRightAfter, opIdRightAfter: opIdState(rig.lastSubmission), logged: errors.length - errorsBefore
      }, {
        thrown: null, done: { count: 1, value: false }, callFailed: 'extend',
        readsRightAfter: 1, opIdRightAfter: 'absent', logged: 2
      }, '同步抛错且通知抛错：未确认收尾、登记已撤销、复查读取未被跳过');
      assert.deepEqual(errors.slice(errorsBefore).map((line) => /sync boom|listener boom/.exec(line)?.[0]),
        ['sync boom', 'listener boom'], '调用抛错与通知错误各记录一条');
      rig.model.dispose();
    }
  } finally {
    process.off('unhandledRejection', onUnhandled);
    console.error = originalError;
  }
});

test('J23c（U2-B 标题计数三态）：首读失败无缓存＝无面板不报数（不以 0 冒充）；失败有缓存＝上次读取计数；恢复后＝实际计数', async () => {
  // 设计 §4.3（U2-B）：面板标题（.ats-ask-title）计数三态——读取失败且从未成功读过
  // （无缓存题目）→ 不渲染面板、只留播报区（ASK-PANEL-EMPTY-01：需求 :467「无已知题
  // 的读取失败不生成一张问题卡」，不以 0 冒充确证零题）；读取失败但有缓存题目 →
  // ask.countStale（{n}＝缓存计数，如实标注「上次读取」）；读取正常 → ask.count。
  // 徽标侧计数逻辑不变（UI-STATE-04-B 两态）。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  let snap = { status: 'ready', value: {}, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const cachedItem = () => ({ batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q', options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' });
  let stateOk = false;
  const remoteNs = {
    state: () => Promise.resolve(stateOk
      ? { ok: true, value: { serverNow: 10_000, items: [cachedItem()] } }
      : { ok: false })
  };
  const ctx = { configForms: { get: () => scope }, remote: {} };
  const model = product.createAskModel(ctx, remoteNs);
  const summaryTexts = () => {
    const parts = [];
    (function walk(node) {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node?.props?.className === 'ats-ask-summary') parts.push(String(node.children));
      if (node?.props?.children) walk(node.props.children);
      if (node?.children) walk(node.children);
    })(react.render(() => product.AskPanel({ ask: model, sessionId: 's1' })));
    return parts;
  };
  const titleText = () => {
    const panel = panelOf(react.render(() => product.AskPanel({ ask: model, sessionId: 's1' })));
    const head = panel.children.find((child) => child?.props?.className === 'ats-ask-headrow');
    return String(head.children.find((child) => child?.props?.className === 'ats-ask-title').children);
  };
  const en = product.DICTIONARIES.en;
  const zh = product.DICTIONARIES.zh;
  // 词典契约：countStale＝状态句（不带计数——计数由摘要行承载，需求 5.7.7）。
  assert.equal(zh['ask.countStale'], '正在显示上次读取的问题。', 'zh countStale＝需求 5.7.7 文本');
  assert.equal(en['ask.countStale'], 'Showing questions from the last successful refresh.',
    'en countStale＝需求 5.7.7 文本');
  // 开门（enabled）→ 首读失败且从未成功读过（fetchedAt===0）、无缓存题目 → 无面板、
  // 只留播报区（修前红＝面板在场、标题「title · 0 pending」冒充确证零题）。会话域
  // state（设计 §4.3）：先登记面板会话，开启的轮询才有会话身份可读。
  model.actions.notePanelSession('s1');
  snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  scopeListener();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'state', '前置：首读失败档');
  assert.equal(model.store.getSnapshot().items.length, 0, '前置：无缓存题目');
  const firstFailed = react.render(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(isAnnouncerOnlyTree(product, firstFailed),
    '① 首读失败无缓存：无面板、只留播报区（修前红＝面板在场、标题 title · 0 pending）');
  // ② 读取失败但有缓存题目（真实形态＝上一次成功读取的残留；装置手工注入，
  //    失败读取不覆盖缓存）→ 标题＝上次读取状态句；摘要行仍报缓存计数。
  model.store.getSnapshot().items = [cachedItem()];
  assert.equal(model.store.getSnapshot().callFailed, 'state', '前置：失败档保持');
  assert.equal(titleText(), `${en['ask.title']} · ${en['ask.countStale']}`,
    '② 失败有缓存：标题＝上次读取状态句（修前红＝title · 1 pending 冒充当前读数）');
  assert.equal(summaryTexts().length, 1, '② 缓存计数走摘要行（不塞进标题）');
  assert.ok(summaryTexts()[0].includes('1'), '② 摘要行如实报缓存 1 题');
  // ③ 恢复对照：读取成功 → callFailed 清、标题回常态（状态句退场，摘要仍报数）。
  stateOk = true;
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, null, '前置：读取恢复');
  assert.equal(titleText(), en['ask.title'], '③ 读取正常：标题不带状态句（常态）');
  assert.equal(summaryTexts().length, 1, '③ 摘要行报实际在等数');
  model.dispose();
});

test('J19：会话面板渲染前置条件——按会话过滤/标题三态/丢失与未送达归属/折叠/无题消隐（ASK-PANEL-EMPTY-01）', async () => {
  const react = makeMiniReact();
  // 轮询 interval 桩：测试手动驱动 pollFns（J52 同款），读取回执经 pendingState 可控兑现。
  const pollFns = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { pollFns.push({ fn, ms }); return pollFns.length; },
    clearInterval: () => {}
  });
  const flushMicro = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  // 面板随会话渲染（设计 §4.3）：AskPanel 收 ownerProps（sessionId）＋注入的
  // ask 模型；按 sessionId 过滤全局轮询快照。座位/徽标/跳转随 askUiSeat 退役。
  let snap = { status: 'ready', value: {}, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const ctx = { configForms: { get: () => scope }, remote: {} };
  // remote.state 可控兑现（J52 同款）：未兑现的读取不落账，不覆盖手工塞的 items。
  const pendingState = [];
  const model = product.createAskModel(ctx, { state: () => new Promise((res) => { pendingState.push(res); }) });
  const renderPanel = (sessionId) => react.render(() => product.AskPanel({ ask: model, sessionId }));
  // 树内字符串收集（makeMiniReact 的 children 在元素顶层，两处都要走）。
  const textsOf = (node) => {
    const parts = [];
    (function walk(node2) {
      if (Array.isArray(node2)) { node2.forEach(walk); return; }
      if (typeof node2 === 'string') { parts.push(node2); return; }
      if (node2?.props?.children) walk(node2.props.children);
      if (node2?.children) walk(node2.children);
    })(node);
    return parts.join(' ');
  };

  // ① 关 → null（迟到渲染的回退处理：载体已撤、万一在途渲染到达不开「僵尸面板」）。
  assert.equal(renderPanel('s1'), null, '关 → 面板 null');

  // ② 开 + 本会话无题 → 面板不渲染、只留播报区（ASK-PANEL-EMPTY-01；需求 5.7.7
  //    「不保留面板入口或会话提醒」）。回执可控兑现（pendingState），不依赖「微任务
  //    未跑」：首读失败且从未成功读过不渲染（需求 :467「无已知题的读取失败不生成
  //    一张问题卡」），空读成功同样不渲染。标题三态与正文区断言挪到 ③（有题后）。
  snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  scopeListener();
  pendingState.shift()({ ok: false }); // 首读失败落账
  await flushMicro();
  const firstReadFailed = renderPanel('s1');
  assert.ok(isAnnouncerOnlyTree(product, firstReadFailed),
    '首读失败且从未成功读过 → 无面板、只留播报区（需求 :467）');
  pollFns[0].fn(); // 下一次轮询再发一路读取
  await flushMicro();
  pendingState.shift()({ ok: true, value: { serverNow: 1000, items: [] } }); // 空读成功落账
  await flushMicro();
  assert.notEqual(model.store.getSnapshot().fetchedAt, 0, '前置：空读成功已落账（fetchedAt !== 0）');
  assert.equal(model.store.getSnapshot().callFailed, null, '前置：失败档已清');
  const emptyNode = renderPanel('s1');
  assert.ok(isAnnouncerOnlyTree(product, emptyNode), '无题 → 无面板、只留播报区（面板位为 false，播报区在 [1]）');
  assert.ok(!textsOf(emptyNode).includes(product.DICTIONARIES.en['ask.empty']),
    '无题时不再有空态行（空态收尾只在延迟撤下窗口内，见 J-EMPTY-2）');

  // ③ 会话过滤（§4.3 核心口径）：items 按 sessionId 分流——s1 面板只见 s1 题，
  //    s2 面板不见 s1 题（快照是全局的，过滤在组件层）。
  const live = model.store.getSnapshot();
  live.items = [
    { batchId: 'b1', sessionId: 's1', questionId: 'q1', question: 'q1', options: [], multiSelect: false, receivedAt: 0, expiresAt: live.serverNow + 60000, phase: 'open' },
    { batchId: 'b1', sessionId: 's1', questionId: 'q2', question: 'q2', options: [], multiSelect: false, receivedAt: 0, expiresAt: live.serverNow - 1, phase: 'expired' },
    { batchId: 'b2', sessionId: 's2', questionId: 'q3', question: 'q3', options: [], multiSelect: false, receivedAt: 0, expiresAt: live.serverNow + 60000, phase: 'open' }
  ];
  const s1Tree = renderPanel('s1');
  assert.ok(isPanelWithAnnouncerTree(product, s1Tree),
    '有题 → Fragment[面板 div(key panel), 播报区(key announcer)]：播报区与无题形态同位置同 key（首题到来不重建 live region 节点）');
  assert.equal(announcerAt(s1Tree)?.props.sessionId, 's1', '播报区按会话挂载');
  const s1Panel = panelOf(s1Tree);
  const s1Region = s1Panel.children.find((child) => child?.props?.id === 'ats-ask-panel-s1');
  assert.ok(s1Region !== undefined, '面板正文区 id 按会话命名空间化（aria-controls 关联）');
  const s1TitleBtn = s1Panel.children.find((child) => child?.props?.className === 'ats-ask-headrow')
    .children.find((child) => child?.props?.className === 'ats-ask-title');
  assert.ok(String(s1TitleBtn.children).startsWith(product.DICTIONARIES.en['ask.title']),
    '标题走词典（auto 档回退 en，不裸键名）');
  assert.equal(s1TitleBtn.props['aria-expanded'], 'true', '展开态 aria-expanded=true');
  assert.equal(s1TitleBtn.props['aria-controls'], 'ats-ask-panel-s1', 'aria-controls 指向正文区 id');
  const s1Summaries = [];
  (function walk(node) {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node?.props?.className === 'ats-ask-summary') s1Summaries.push(node);
    if (node?.props?.children) walk(node.props.children);
    if (node?.children) walk(node.children);
  })(s1Panel);
  assert.equal(s1Summaries.length, 2, 's1 面板：在等 1 题 + 可补答 1 题 → 两行摘要（只显正数）');
  const s1Head = s1Panel.children.find((child) => child?.props?.className === 'ats-ask-headrow');
  assert.ok(String(s1Head.children.find((c) => c?.props?.['data-late'] === 'true').children)
    .includes('1'), '可补答摘要带 data-late 标记');
  const s2Panel = renderPanel('s2');
  const s2Items = [];
  (function walk2(node) {
    if (Array.isArray(node)) { node.forEach(walk2); return; }
    if (node?.props?.className === 'ats-ask-summary') s2Items.push(node);
    if (node?.props?.children) walk2(node.props.children);
    if (node?.children) walk2(node.children);
  })(s2Panel);
  assert.equal(s2Items.length, 1, 's2 面板只见 s2 的在等题（全局快照按会话过滤）');

  // ③b 可访问名称按实际开合状态选择（ASK-PANEL-COPY-01，需求 5.7.7 行 799）：
  //     展开态 → 动作是收起；收起后 → 动作是展开；aria-expanded 同步。收起判定
  //     需要该会话有在场批次（无批次的空面板收不起——togglePanel 对空集是 no-op）。
  const openHead = s1Panel.children.find((child) => child?.props?.className === 'ats-ask-headrow');
  const openBtn = openHead.children.find((child) => child?.props?.className === 'ats-ask-title');
  assert.equal(openBtn.props['aria-label'], product.DICTIONARIES.en['ask.toggle.collapse'],
    '展开态可访问名称＝收起提问面板（按动作命名）');
  model.actions.togglePanel('s1', true);
  const collapsedPanel = panelOf(renderPanel('s1'));
  const collapsedHead = collapsedPanel.children
    .find((child) => child?.props?.className === 'ats-ask-headrow');
  const collapsedBtn = collapsedHead.children.find((child) => child?.props?.className === 'ats-ask-title');
  assert.equal(collapsedBtn.props['aria-expanded'], 'false', '收起态 aria-expanded=false');
  assert.equal(collapsedBtn.props['aria-label'], product.DICTIONARIES.en['ask.toggle.expand'],
    '收起态可访问名称＝展开提问面板');
  model.actions.togglePanel('s1', false);

  // ④ 丢失/未送达名单的会话归属（§4.4 不静默＋§4.3 归属）：带 sessionId 的条目
  //    只在所属会话面板显示；缺 sessionId（历史形态）视为全局——所有面板都显示。
  //    （③b 的 togglePanel 走 notify 轮换了快照引用——重取当前快照再改。）
  const live4 = model.store.getSnapshot();
  live4.items = [];
  live4.lostAnswers = [{ batchId: 'b1', questionId: 'q1', question: 'q1', sessionId: 's1', kind: 'answer' }];
  live4.undelivered = [{ batchId: 'b9', questionId: 'q9', question: 'q9', sessionId: 's2', kind: 'answer' }];
  const lostS1 = renderPanel('s1');
  const lostS2 = renderPanel('s2');
  assert.ok(textsOf(lostS1).includes(product.DICTIONARIES.en['ask.lostAnswer']),
    's1 面板显示丢失答案行（所属会话）');
  assert.ok(!textsOf(lostS2).includes(product.DICTIONARIES.en['ask.lostAnswer']),
    's2 面板不显示 s1 的丢失行（归属过滤）');
  assert.ok(textsOf(lostS2).includes(product.DICTIONARIES.en['ask.undelivered']),
    's2 面板显示未送达行（所属会话）');
  assert.ok(!textsOf(lostS1).includes(product.DICTIONARIES.en['ask.undelivered']),
    's1 面板不显示 s2 的未送达行');
  // 出路句（§4.4 可行下一步）：面板重试句 + 原会话出路句；「知道了」逐条消除。
  assert.ok(textsOf(lostS1).includes(product.DICTIONARIES.en['ask.lostRetryPanel'])
    && textsOf(lostS1).includes(product.DICTIONARIES.en['ask.lostReplySession']),
    '丢失行带重试与原会话出路句');
  let dismissBtn = null;
  (function walk3(node) {
    if (Array.isArray(node)) { node.forEach(walk3); return; }
    if (node?.props?.className === 'ats-ask-dismiss') dismissBtn = node;
    if (node?.props?.children) walk3(node.props.children);
    if (node?.children) walk3(node.children);
  })(lostS1);
  assert.ok(dismissBtn !== null, '丢失行带「知道了」消除按钮');
  dismissBtn.props.onClick();
  assert.equal(model.store.getSnapshot().lostAnswers.length, 0, '点击消除收走该条');
  // 消除完 + 无题 → 面板不渲染、只留播报区（ASK-PANEL-EMPTY-01 不变式：名单消除导致
  // 的全清不经延迟撤下窗口——late 面貌不发布载体，面板立即只剩播报区）。
  const afterDismiss = renderPanel('s1');
  assert.ok(isAnnouncerOnlyTree(product, afterDismiss), '名单清空后无题 → 无面板、只留播报区');

  // ⑤ 折叠（§4.3 开合）：标题按钮 aria-expanded 同步；收起时正文 region 不渲染。
  //（折叠按在场批次记档——先给 s2 放回一题在等题，收起才有批次可挂。notify 后
  // 快照引用换代（useSyncExternalStore 口径），取新引用再塞。）
  model.store.getSnapshot().items = [{ batchId: 'b2', sessionId: 's2', questionId: 'q3', question: 'q3', options: [], multiSelect: false, receivedAt: 0, expiresAt: model.store.getSnapshot().serverNow + 60000, phase: 'open' }];
  const openPanel = panelOf(renderPanel('s2'));
  const s2Head = openPanel.children.find((child) => child?.props?.className === 'ats-ask-headrow');
  const s2Title = s2Head.children.find((child) => child?.props?.className === 'ats-ask-title');
  assert.equal(s2Title.props['aria-expanded'], 'true', '默认展开');
  s2Title.props.onClick();
  assert.equal(model.store.getSnapshot().panelCollapsedBySession.s2, true, '折叠态记在模型（按会话）');
  const closedPanel = panelOf(renderPanel('s2'));
  assert.ok(closedPanel.children.find((child) => child?.props?.id === 'ats-ask-panel-s2') === undefined,
    '收起时正文 region 不渲染（真卸载，不是视觉隐藏）');
  assert.equal(closedPanel.children.find((child) => child?.props?.className === 'ats-ask-headrow') !== undefined, true,
    '收起时标题行仍在（可再展开）');
  model.dispose();
});

test('AskItem 作答选择与提交（需求 §4.2.1–§4.2.4）——单选互斥、多选组合、草稿排除与两侧有效性', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const t = (key) => key;
  const submitted = [];
  const ask = {
    actions: {
      answer(item, selected, custom, onDone) {
        submitted.push({ selected, custom });
        if (typeof onDone === 'function') onDone();
      },
      ignore() {}, dismissLost() {}
    },
    store: null
  };
  const base = { batchId: 'b', sessionId: 's', question: 'q', receivedAt: 0,
    expiresAt: Date.now() + 60000, phase: 'open' };
  const opts = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-opts').children;
  const optionStates = () => opts().filter((n) => n?.type === 'button' && n?.props?.role !== undefined)
    .map((n) => n.props['aria-checked'] === 'true');
  const customCtl = () => opts()[opts().length - 1].children[0];
  const customInput = () => opts()[opts().length - 1].children[1];
  const row = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-row');
  const submitBtn = () => row().children[0];
  const reason = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-reason');

  // ── 单选（multiSelect 缺省 false）────────────────────────────────────────
  const single = { ...base, questionId: 'q1', multiSelect: false,
    options: [{ label: 'a' }, { label: 'b' }] };
  react.render(() => product.AskItem({ item: single, t, ask, serverNow: 0, fetchedAt: 0 }));
  assert.deepEqual(optionStates(), [false, false], '初始无选择（不默认选推荐项）');
  assert.equal(submitBtn().props.disabled, true, '无选择禁用提交（就近说明在场）');
  assert.equal(reason()?.children[0], 'ask.needAnswer', '就近说明：需要选择答案');
  assert.notEqual(row().children[1].props.disabled, true, '忽略不受有效性限制（独立于作答）');
  opts()[0].props.onClick();
  assert.deepEqual(optionStates(), [true, false], '单选：点 a 只选 a');
  assert.equal(submitBtn().props.disabled, false, '有选择可提交');
  opts()[1].props.onClick();
  assert.deepEqual(optionStates(), [false, true], '单选：点 b **替换**为 b（回退成恒 toggle 时这里会是 [true,true]→红）');
  opts()[1].props.onClick();
  assert.deepEqual(optionStates(), [false, true], '单选：重复点 b 保持 b（替换语义，非 toggle）');

  // 单选与自定义互斥（§4.2.1）：输入文本选中自定义 → 预设弹回；草稿保留。
  customInput().props.onChange({ target: { value: '我的答案' } });
  assert.equal(customCtl().props['aria-checked'], 'true', '输入非空白文本选中自定义项');
  assert.deepEqual(optionStates(), [false, false], '单选：自定义与预设互斥（b 弹回）');
  assert.equal(customInput().props.value, '我的答案', '草稿随组件保存');
  customCtl().props.onClick();
  assert.equal(customCtl().props['aria-checked'], 'false', '选择控件取消自定义选择');
  assert.equal(customInput().props.value, '我的答案', '取消选择不清草稿');
  assert.equal(submitBtn().props.disabled, true, '回到无选择：禁用提交');
  customInput().props.onClick();
  assert.equal(customCtl().props['aria-checked'], 'true', '再次点击输入框重新选中');
  assert.equal(customInput().props.onFocus, undefined, '键盘焦点移动不改选择（无 onFocus 选择副作用）');

  // 清空已选自定义文本（§4.2.2）：保持选中、禁用提交、不恢复旧预设。
  customInput().props.onChange({ target: { value: '' } });
  assert.equal(customCtl().props['aria-checked'], 'true', '清空文本保持自定义选中');
  assert.deepEqual(optionStates(), [false, false], '不自动恢复预设选择');
  assert.equal(submitBtn().props.disabled, true, '选中的自定义空白：禁用提交');
  assert.equal(reason()?.children[0], 'ask.needCustom', '就近说明换档：自定义空白');
  // 多行输入（§4.2.2）：Enter 是换行、不是提交快捷键（提交走按钮）；输入法
  // 组合期确认不误提交由 textarea/IME 默认行为承担。无效状态下提交仍被禁。
  assert.equal(customInput().props.onKeyDown, undefined, 'Enter 不再绑定为提交快捷键（换行语义）');
  assert.equal(submitted.length, 0, '空白自定义：不可提交');
  // 填回文本：载荷只含自定义原文（空白检查不改写用户文本）。
  customInput().props.onChange({ target: { value: ' 前后空白 ' } });
  submitBtn().props.onClick();
  assert.deepEqual(submitted[submitted.length - 1], { selected: [], custom: ' 前后空白 ' },
    '按钮提交：自定义原文照发（未选中草稿不存在）');

  // 草稿排除（§4.2.2）：取消自定义、改选预设 a → 未选中草稿不进载荷。
  customCtl().props.onClick();
  opts()[0].props.onClick();
  submitBtn().props.onClick();
  assert.deepEqual(submitted[submitted.length - 1], { selected: [0], custom: undefined },
    '未选中的自定义草稿不进提交载荷');

  // ── 多选（multiSelect=true）─────────────────────────────────────────────
  const multi = { ...base, questionId: 'q2', multiSelect: true,
    options: [{ label: 'a' }, { label: 'b' }] };
  react.render(() => product.AskItem({ item: multi, t, ask, serverNow: 0, fetchedAt: 0 }));
  opts()[0].props.onClick();
  opts()[1].props.onClick();
  assert.deepEqual(optionStates(), [true, true], '多选：a、b 叠加');
  opts()[0].props.onClick();
  assert.deepEqual(optionStates(), [false, true], '多选：a 弹回、b 保留');
  // 多选空白自定义不被预设掩盖（§4.2.4）。
  customInput().props.onChange({ target: { value: 'x' } });
  assert.equal(customCtl().props['aria-checked'], 'true', '多选：自定义独立选中');
  assert.deepEqual(optionStates(), [false, true], '多选：自定义选中不清预设');
  customInput().props.onChange({ target: { value: ' ' } });
  assert.equal(submitBtn().props.disabled, true, '多选：空白自定义仍禁用提交（已选预设不能掩盖）');
  assert.equal(reason()?.children[0], 'ask.needCustom', '就近说明指向自定义空白');
  customInput().props.onChange({ target: { value: '又一条' } });
  assert.equal(submitBtn().props.disabled, false, '填回有效文本可提交');
  submitBtn().props.onClick();
  assert.deepEqual(submitted[submitted.length - 1], { selected: [1], custom: '又一条' },
    '多选组合载荷：已选预设与自定义并列');

  // ── 无预设项（§4.2.1：没有预设项时同样可自定义作答）────────────────────
  const free = { ...base, questionId: 'q3', multiSelect: false, options: [] };
  react.render(() => product.AskItem({ item: free, t, ask, serverNow: 0, fetchedAt: 0 }));
  assert.equal(opts().length, 1, '无预设项：只渲染自定义项');
  assert.equal(submitBtn().props.disabled, true, '初始无选择禁用提交');
  customInput().props.onClick();
  customInput().props.onChange({ target: { value: '自由作答' } });
  submitBtn().props.onClick();
  assert.deepEqual(submitted[submitted.length - 1], { selected: [], custom: '自由作答' },
    '无预设项：仅自定义作答');
});

test('恢复可见即刻本地重算——同步 notify 先于 poll 往返，重新聚焦不闪旧值（v3）', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  let stateCalls = 0;
  // state() 永不 resolve：模拟宿主忙（v2/v3 实测轮询往返可达数十秒）。
  const remoteNs = { state: () => { stateCalls += 1; return new Promise(() => {}); }, answer() {}, ignore() {} };
  const visibilityListeners = [];
  const fakeDocument = {
    visibilityState: 'visible',
    addEventListener: (event, fn) => { if (event === 'visibilitychange') visibilityListeners.push(fn); },
    removeEventListener: () => {},
    getElementById: () => null,
    createElement: () => ({ textContent: '' }),
    head: { appendChild() {} }
  };
  globalThis.document = fakeDocument;
  try {
    const model = product.createAskModel(
      { configForms: { get: () => scope } },
      remoteNs
    );
    model.actions.notePanelSession('s1');
    assert.ok(visibilityListeners.length >= 1, '可见性监听已挂（headless 守卫在真 DOM 缺席时不挂，这里给了假 DOM）');
    let notified = 0;
    model.store.subscribe(() => { notified += 1; });
    const stateCallsBefore = stateCalls;
    visibilityListeners[visibilityListeners.length - 1]();
    // 同步断言（不 await）：notify 必须在 poll 的往返之前就把订阅者叫醒——
    // 倒计时文本按 Date.now() 现算，首帧即当前剩余。
    assert.ok(notified >= 1, '恢复可见触发同步 notify（本地重算不等 RPC 往返）');
    assert.ok(stateCalls > stateCallsBefore, '同时发起补询 poll（服务端期限仍权威）');
    model.dispose();
    assert.ok(true, 'dispose 清理可见性监听不炸');
  } finally {
    delete globalThis.document;
  }
});

test('AskItem 本地走秒——轮询挂起时读数照走，不冻结在最后一次成功轮询的值（V2-1）', async () => {  const react = makeMiniReact();
  // 假 window：捕获 AskItem 挂的本地秒级定时器（1 s 间隔），与模型层轮询间隔无关。
  const localTicks = [];
  const clearIntervalSeen = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { localTicks.push({ fn, ms }); return localTicks.length; },
    clearInterval: (id) => { clearIntervalSeen.push(id); }
  });
  const t = (key) => ({
    'ask.deadline': '{时间}',
    'readout.seconds': '{数值} s',
    'readout.subSecond': '<0.01 s'
  }[key] ?? key);
  const ask = { actions: { answer() {}, ignore() {}, dismissLost() {} }, store: null };

  // 伪钟：倒计时文本按 Date.now() 现算，用可拨的钟避免真实等待与秒界抖动。
  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  try {
    const item = { batchId: 'b', sessionId: 's', questionId: 'q1', question: 'q', options: [],
      multiSelect: false, receivedAt: 0, expiresAt: fakeNow + 60000, phase: 'open' };
    react.render(() => product.AskItem({ item, t, ask, serverNow: 0, fetchedAt: 0 }));
    const leftSecondsNode = () => {
      const row = react.__lastTree.children.find((child) => child?.props?.className === 'ats-ask-row');
      return row.children.find((child) => String(child?.props?.className ?? '').startsWith('ats-ask-left'));
    };
    // 文本收集：ats-ask-left 下含倒计时与实际截止时刻两段（5.7.7 行 809——
    // 剩余读数与可查看的截止时刻并排；替身 t 未映射 ask.deadlineAt 时键名回显，
    // 其中 {截止时间} 已被真实格式化值替换）。
    const leftTextsOf = () => {
      const parts = [];
      (function collect(node) {
        if (Array.isArray(node)) { node.forEach(collect); return; }
        if (typeof node === 'string') { parts.push(node); return; }
        if (node?.children) collect(node.children);
      })(leftSecondsNode());
      return parts.join(' ');
    };
    assert.match(leftTextsOf(), /60 s/, '初始读数 60 s');
    assert.match(leftTextsOf(), /ask\.deadlineAt/, '并排渲染实际截止时刻（ask.deadlineAt 键在场）');
    assert.doesNotMatch(leftTextsOf(), /\{截止时间\}/, '截止时刻占位符已被真实格式化值替换');
    // 「轮询挂起」模拟：之后**只有**本地秒级定时器驱动重渲（无任何 store notify / poll 返回）。
    const tick = localTicks.find((entry) => entry.ms === 1000);
    assert.ok(tick !== undefined, 'AskItem 挂本地秒级定时器（1000 ms）');
    fakeNow += 1000; tick.fn();
    assert.match(leftTextsOf(), /59 s/, '+1 s：读数走秒（本地定时器驱动倒计时刷新）');
    fakeNow += 4000; tick.fn();
    assert.match(leftTextsOf(), /55 s/, '+5 s 累计：继续走');
    // 出窗：读数翻「已超时」同样由本地定时器驱动（键名即 t 的回显）。
    fakeNow += 60000; tick.fn();
    assert.ok(leftTextsOf().includes('ask.item.late'),
      '越过期限后本地定时器也能翻到可补答态（不再给剩余读数）');
    // 卸载清理：重渲染同组件不重复挂定时器（run-once effect）；清理函数在位。
    const disposers = react.__lastTree; // 树本身不含 disposer——清理走 effect 槽
    assert.equal(localTicks.filter((entry) => entry.ms === 1000).length, 1, '本地秒级定时器只挂一次');
    void disposers;
  } finally {
    Date.now = realNow;
  }
});

test('dock entry 注册——经 apply 产品路径：独立槽在场、注入递 ask 模型、不注册任何座位', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  // 本轮起面板随会话渲染（设计 §4.3，ASK-APPROVAL-VISIBILITY-01）：apply 只注册
  // 设置卡 + conversation.input.dock 独立槽 entry（session list 槽——面板常驻
  // 会话视图，不与原生待回答互斥）；座位（shell.overlay / sidebar.footer.action）
  // 与 label 闭包随 askUiSeat 退役。注入的 ask 模型由 entry.inject 递进组件
  //（模型带 store/actions）。
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const registrations = [];
  const published = [];
  const askRemoteNs = { state: () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [] } }) };
  const fakeAgentPresets = { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
  const ctx = {
    configForms: {
      get: () => scope,
      whileServed: (entries, fn) => { const off = fn(); return () => off?.(); }
    },
    slots: {
      inject: (slot, factory) => { const off = factory(); return () => off?.(); },
      register: (meta, renderFn) => { registrations.push({ meta, renderFn }); return () => {}; }
    },
    // 真机同款路径：ask 接线经**动态** ctx.inject(['remote.async-tools-ask']) 拿
    // 命名空间代理；预设目录服务（remote.agentPresets）经同一动态 inject 形态注入。
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': askRemoteNs, agentPresets: fakeAgentPresets } }),
    locale: { register: () => () => {} },
    // uiSession 待回答域（设计 §4.3）：registerPendingInteraction 返回 publish。
    uiSession: { registerPendingInteraction: () => (interaction) => { published.push(interaction); return () => {}; } },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
  product.apply(ctx);
  await Promise.resolve();
  await Promise.resolve();
  const names = registrations.map((reg) => reg.meta.name);
  assert.ok(names.includes('conversation.input.dock'), 'input.dock 独立槽 entry 注册经 apply 生效');
  assert.equal(names.filter((name) => name === 'conversation.input.dock').length, 1, '恰一个 dock entry');
  assert.ok(!names.includes('shell.overlay'), 'overlay 座位不再注册（askUiSeat 退役）');
  assert.ok(!names.includes('sidebar.footer.action'), 'sidebar 座位不再注册（askUiSeat 退役）');
  const entry = registrations.find((reg) => reg.meta.name === 'conversation.input.dock');
  // list 槽登记合约（宿主 SlotCore.register）：条目身份是 `id`、`order` 参与同列排序；
  // 以 `key` 登记会被宿主以「list slot … requires options.id」拒绝（DOCK-REG 装置一钉住）。
  assert.equal(entry.meta.id, product.PACKAGE_NAME, 'entry 条目身份 = 包名');
  assert.equal(entry.meta.order, 30, 'entry 排在宿主 todo 0／forge 5／goal 10／queue 20 之后');
  assert.equal(entry.meta.key, undefined, 'list 槽不带 key');
  assert.equal(entry.meta.locale, 'settings.async-tools', 'entry 绑本插件词典命名空间');
  assert.equal(entry.renderFn, product.AskPanel, 'entry 注册的组件是 AskPanel');
  const injected = entry.meta.inject();
  assert.ok(injected.ask && typeof injected.ask.store.getSnapshot === 'function'
    && typeof injected.ask.actions.extendSession === 'function',
    'entry.inject() 递进完整 ask 模型（store + actions）');
  // 域载体按成功读取驱动（§4.3）：空目录的成功读取不发布任何载体——
  // published 留空（载体规则由 J40/J41 与 J19c 侧钉）。
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(published.length, 0, '无待答题时不发布载体（空读不发布）');
  injected.ask.dispose();
});

// ── 装置一：宿主同款槽登记校验（DOCK-REG）───────────────────────────────────
//
// `conversation.input.dock` 是 list 槽，宿主以 `options.id` 作条目身份；候选曾以
// `key` 登记，在全部支持宿主上被拒（控制台 `list slot "conversation.input.dock"
// requires options.id`），待答面板从未渲染。既有装置的 `slots.register` 替身接受
// 任何 options，这条缺陷在测试里不可见。本装置镜像宿主前端包 SlotCore.register
//（0.2.2-rc.5 取证）：
// - 声明表只有本包用到的两个槽：dock（list／session）与设置卡（keyed／root）；
// - `register(options, Component)` 按槽类型校验，以宿主**原文**抛错：list 缺 id 抛
//   `list slot "X" requires options.id`，keyed 缺 key 抛 `keyed slot "X" requires
//   options.key`，同 (id 或 key, priority) 重复抛 `already has an entry …`，未声明抛
//   `slot "X" is not declared (a parent entry's children table must declare it)`；
// - options 只复制宿主已知键（key/id/order/label/priority/select/inject/children/
//   store/locale/registrant），其余静默丢弃；list 条目按 (priority ?? 0, order ?? 0)
//   稳定排序，keyed 条目按 priority 排序；
// - `inject(name, cb)`：槽已声明即同步跑 cb（回调抛错同步上抛），未声明只挂起、
//   不抛错（宿主 dsh-client-ui-renderer registry.ts 的等待语义）；
// - 预置宿主自带 dock 条目 todo 0／forge-panel.worktree 5／goal 10／queue 20。
/**
 * @returns {{register: Function, inject: Function, entriesOf: Function, pendingOf: Function}}
 *   宿主 `ctx.slots` 同形替身。`entriesOf(name)` 读该槽当前登记（list 已排序），
 *   `pendingOf(name)` 读未声明槽上挂起的回调。
 */
function makeHostSlotRegistry() {
  const declared = new Map([
    ['conversation.input.dock', { kind: 'list', scope: 'session' }],
    ['plugins.bundle.config', { kind: 'keyed', scope: 'root' }]
  ]);
  const KNOWN_OPTIONS = ['key', 'id', 'order', 'label', 'priority', 'select', 'inject',
    'children', 'store', 'locale', 'registrant'];
  const slots = new Map();
  const pending = new Map();
  const live = (name) => slots.get(name) ?? [];
  function register(options, Component) {
    const spec = declared.get(options.name);
    if (spec === undefined) {
      throw new Error(`slot "${options.name}" is not declared (a parent entry's children table must declare it)`);
    }
    const priority = options.priority ?? 0;
    const shadowNote = (hit) => `at priority ${priority}${hit.options.registrant !== undefined
      ? ` (registered by ${hit.options.registrant})` : ''} — register at a different priority to shadow it (lowest renders)`;
    const identity = spec.kind === 'keyed' ? 'key' : 'id';
    if (options[identity] === undefined) {
      throw new Error(`${spec.kind} slot "${options.name}" requires options.${identity}`);
    }
    const duplicate = live(options.name).find((entry) => entry.options[identity] === options[identity]
      && (entry.options.priority ?? 0) === priority);
    if (duplicate !== undefined) {
      throw new Error(`${spec.kind} slot "${options.name}" already has an entry `
        + `${spec.kind === 'keyed' ? `for key "${options.key}"` : `with id "${options.id}"`} ${shadowNote(duplicate)}`);
    }
    const copied = {};
    for (const key of KNOWN_OPTIONS) if (options[key] !== undefined) copied[key] = options[key];
    const entry = { component: Component, options: copied };
    const next = [...live(options.name), entry];
    next.sort(spec.kind === 'list'
      ? (a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0)
        || (a.options.order ?? 0) - (b.options.order ?? 0)
      : (a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0));
    slots.set(options.name, next);
    return () => { slots.set(options.name, live(options.name).filter((one) => one !== entry)); };
  }
  function inject(name, callback) {
    if (!declared.has(name)) {
      if (!pending.has(name)) pending.set(name, []);
      pending.get(name).push(callback);
      return () => {};
    }
    const dispose = callback();
    return () => { if (typeof dispose === 'function') dispose(); };
  }
  for (const [id, order] of [['todo', 0], ['forge-panel.worktree', 5], ['goal', 10], ['queue', 20]]) {
    register({ name: 'conversation.input.dock', id, order }, function HostDockEntry() { return null; });
  }
  return {
    register,
    inject,
    entriesOf: (name) => [...live(name)],
    pendingOf: (name) => [...(pending.get(name) ?? [])]
  };
}

/** DOCK-REG 的 apply 上下文：`ctx.slots` 用装置一；注入替身给 ask／预设目录／goal／
 *  token-stop 四个命名空间的成功回执；注入回调返回的清理记入 `cleanups` 供收尾。 */
function makeDockRigCtx(cleanups) {
  const ok = (value) => () => Promise.resolve({ ok: true, value });
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { askTakeover: true }, user: {} }),
    subscribe: () => () => {},
    mutate: async () => true
  };
  const remote = {
    'async-tools-ask': { state: ok({ serverNow: 0, items: [] }) },
    'async-tools-goal': { state: ok({ state: 'off', generation: 1, revision: 0 }) },
    'async-tools-token-stop': { state: ok({ presets: {} }) },
    agentPresets: { list: ok({ presets: [] }) }
  };
  return {
    configForms: {
      get: () => scope,
      whileServed: (entries, fn) => { const off = fn(); return () => off?.(); }
    },
    slots: makeHostSlotRegistry(),
    inject: (list, fn) => {
      const cleanup = fn({ remote });
      if (typeof cleanup === 'function') cleanups.push(cleanup);
      return { dispose() {} };
    },
    locale: { register: () => () => {} },
    uiSession: { registerPendingInteraction: () => () => () => {} },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
}

test('DOCK-REG-a：dock entry 登记合约——id／order／locale／组件／inject，无诊断行（修前红：登记被拒、entry 不在）', async () => {
  const errors = []; // window.console.error 捕获（每项为实参数组）
  const react = makeMiniReact();
  const product = await loadClientProduct(react, {
    setInterval: () => 0,
    clearInterval: () => {},
    console: { error: (...args) => { errors.push(args); } }
  });
  const cleanups = [];
  const ctx = makeDockRigCtx(cleanups);
  try {
    product.apply(ctx);
    await Promise.resolve();
    await Promise.resolve();
    const entries = ctx.slots.entriesOf('conversation.input.dock');
    const entry = entries.find((one) => one.options.id === 'dsh-async-tools');
    assert.ok(entry !== undefined, 'dock entry 以 id＝包名登记在册（修前：list 槽缺 id 被拒＝红）');
    assert.equal(entry.options.order, 30, 'order 30：排在宿主 todo 0／forge 5／goal 10／queue 20 之后');
    assert.equal(entry.options.locale, 'settings.async-tools', 'entry 绑本插件词典命名空间');
    assert.equal(entry.component, product.AskPanel, 'entry 登记的组件是 AskPanel');
    const injected = entry.options.inject('sess-1');
    assert.deepEqual(Object.keys(injected), ['ask'], 'inject 返回形状 { ask }（会话作用域键作首参，面板不靠它取会话）');
    assert.equal(typeof injected.ask.store, 'object', 'ask 模型带 store');
    assert.equal(entry.options.key, undefined, 'list 槽不带 key（key 对 list 槽只存不用）');
    assert.equal(errors.filter((args) => String(args[0]).includes('ask input dock slot unavailable')).length, 0,
      '无「ask input dock slot unavailable」诊断行');
    assert.deepEqual(errors, [], '稳态零诊断行');
    injected.ask.dispose();
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
});

test('DOCK-REG-b：dock 行序——本包面板在宿主四条之后且 order 不与任何条目并列（修前红：entry 缺席）', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const cleanups = [];
  const ctx = makeDockRigCtx(cleanups);
  try {
    product.apply(ctx);
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(ctx.slots.entriesOf('conversation.input.dock').map((entry) => entry.options.id),
      ['todo', 'forge-panel.worktree', 'goal', 'queue', 'dsh-async-tools'],
      '按 order 升序：本包条目是最后一行（最靠近输入栏）');
    const orders = ctx.slots.entriesOf('conversation.input.dock').map((entry) => entry.options.order);
    assert.equal(new Set(orders).size, orders.length,
      'order 不与任何在场条目并列（并列时行序退回登记先后，取决于装载次序）');
    for (const entry of ctx.slots.entriesOf('conversation.input.dock')) {
      // 清理只认面板条目自己递出的模型（对照用例不靠 inject 形状判红）。
      if (entry.component === product.AskPanel) entry.options.inject('sess-1').ask?.dispose();
    }
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
});

test('DOCK-REG-c：bundle 卡 keyed 登记载置一照常通过（对照，修前亦绿）', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const cleanups = [];
  const ctx = makeDockRigCtx(cleanups);
  try {
    product.apply(ctx);
    await Promise.resolve();
    await Promise.resolve();
    const cards = ctx.slots.entriesOf('plugins.bundle.config');
    assert.equal(cards.length, 1, '恰一张设置卡');
    assert.equal(cards[0].options.key, 'dsh-async-tools', 'keyed 槽仍以 key＝包名登记（合约不变）');
    assert.equal(cards[0].options.locale, 'settings.async-tools', '设置卡绑本插件词典命名空间');
    assert.equal(typeof cards[0].component, 'function', '设置卡组件是函数');
    for (const entry of ctx.slots.entriesOf('conversation.input.dock')) {
      if (entry.component === product.AskPanel) entry.options.inject('sess-1').ask?.dispose();
    }
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
});

test('DOCK-REG-d：装置自检——宿主错误原文、选项只复制已知键、并列保持登记先后（修前亦绿）', () => {
  const slots = makeHostSlotRegistry();
  assert.throws(() => slots.register({ name: 'conversation.input.dock', key: 'x', order: 30 }, function X() { return null; }),
    (error) => error.message === 'list slot "conversation.input.dock" requires options.id',
    'list 缺 id：宿主原文');
  assert.throws(() => slots.register({ name: 'plugins.bundle.config', id: 'x' }, function Y() { return null; }),
    (error) => error.message === 'keyed slot "plugins.bundle.config" requires options.key',
    'keyed 缺 key：宿主原文');
  assert.throws(() => slots.register({ name: 'conversation.input.dock', id: 'queue', order: 99 }, function Z() { return null; }),
    (error) => error.message.startsWith('list slot "conversation.input.dock" already has an entry with id "queue"'),
    '同 (id, priority) 重复：宿主原文');
  assert.throws(() => slots.register({ name: 'nope' }, function W() { return null; }),
    (error) => error.message === 'slot "nope" is not declared (a parent entry\'s children table must declare it)',
    '未声明槽：register 抛宿主原文');
  let ran = 0;
  const off = slots.inject('nope', () => { ran += 1; });
  assert.equal(ran, 0, '未声明槽：inject 只挂起，回调零次');
  assert.equal(typeof off, 'function', '挂起的 inject 仍返回处置器');
  assert.equal(slots.pendingOf('nope').length, 1, '回调挂在未声明槽上等待声明');
  off();
  // 未知键不进 options；并列 order 保持登记先后（宿主稳定排序）。
  slots.register({ name: 'conversation.input.dock', id: 'probe', order: 1, bogus: 'dropped' }, function P() { return null; });
  const probe = slots.entriesOf('conversation.input.dock').find((entry) => entry.options.id === 'probe');
  assert.deepEqual(Object.keys(probe.options).sort(), ['id', 'order'], '只复制已知键：bogus 不进 options');
  slots.register({ name: 'conversation.input.dock', id: 'tie-a', order: 10 }, function A() { return null; });
  slots.register({ name: 'conversation.input.dock', id: 'tie-b', order: 10 }, function B() { return null; });
  assert.deepEqual(slots.entriesOf('conversation.input.dock').map((entry) => entry.options.id),
    ['todo', 'probe', 'forge-panel.worktree', 'goal', 'tie-a', 'tie-b', 'queue'],
    'list 按 (priority, order) 升序；order 10 三条并列时保持登记先后（goal、tie-a、tie-b）');
});

// ── 两个状态模型的诊断行（NS-MOUNT-e）───────────────────────────────────────

test('NS-MOUNT-e：诊断行三处（两个模型）——unavailable／read failed／read rejected 各一行，第二参只带标签或原错误（修前红）', async () => {
  const react = makeMiniReact();
  const errors = []; // window.console.error 捕获（每项为实参数组）
  const all = [];    // 全程累计（第 (7) 项逐行核对）
  const product = await loadClientProduct(react, {
    console: { error: (...args) => { errors.push(args); all.push(args); } }
  });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(typeof product.createGoalAuth, 'function', '导出 createGoalAuth（测试注入伪服务驱动诊断行）');
  assert.equal(typeof product.createTokenStopState, 'function', '导出 createTokenStopState');

  async function checkModel(label, model, receipts) {
    const { unavailable, readFailed, rejected, ready, badShape } = receipts;
    // (1) 未 attach 即读取：service 为 null＝命名空间从未注入。
    model.load();
    await tick();
    assert.deepEqual(errors.splice(0), [[unavailable, 'service not attached']], `${label} (1) 未 attach：unavailable＋service not attached`);
    // (2) 有对象无 state 方法＝方法面缺席。
    model.attach({});
    await tick();
    assert.deepEqual(errors.splice(0), [[unavailable, 'state is not a function']], `${label} (2) 方法缺席：unavailable＋state is not a function`);
    model.detach();
    // (3) state() 拒绝：记原错误。
    const boom = new Error(`${label} transport cut`);
    model.attach({ state: () => Promise.reject(boom) });
    await tick();
    assert.deepEqual(errors.splice(0), [[rejected, boom]], `${label} (3) 拒绝：read rejected＋原错误`);
    assert.equal(model.store.getSnapshot().status, 'error', `${label} (3) 快照 error`);
    model.detach();
    // (4) 失败封套：只记错误码，不记载荷。
    model.attach({ state: () => Promise.resolve({ ok: false, error: { code: 'gateway/forbidden', message: 'denied' } }) });
    await tick();
    assert.deepEqual(errors.splice(0), [[readFailed, 'gateway/forbidden']], `${label} (4) 失败封套：read failed＋错误码`);
    model.detach();
    model.attach({ state: () => Promise.resolve({ ok: false }) });
    await tick();
    assert.deepEqual(errors.splice(0), [[readFailed, 'no error code']], `${label} (4b) 失败封套无错误码对象：no error code`);
    model.detach();
    // (5) 回执形状不成立：只记形状结论。
    model.attach({ state: () => Promise.resolve(badShape) });
    await tick();
    assert.deepEqual(errors.splice(0), [[readFailed, 'result shape']], `${label} (5) 形状不成立：read failed＋result shape`);
    assert.equal(model.store.getSnapshot().status, 'error', `${label} (5) 快照 error`);
    model.detach();
    // (6) ready 回执与 detach 零行（detach 置 error 是主动拆除，不记）。
    model.attach({ state: () => Promise.resolve(ready) });
    await tick();
    assert.equal(model.store.getSnapshot().status, 'ready', `${label} (6) ready`);
    model.detach();
    await tick();
    assert.deepEqual(errors.splice(0), [], `${label} (6) ready 与 detach 零行`);
  }

  await checkModel('token-stop', product.createTokenStopState(), {
    unavailable: '[dsh-async-tools] token stop state unavailable',
    readFailed: '[dsh-async-tools] token stop state read failed',
    rejected: '[dsh-async-tools] token stop state read rejected',
    ready: { ok: true, value: { presets: { 'dsh-async': { application: { status: 'confirmed' }, items: [] } } } },
    badShape: { ok: true }
  });
  await checkModel('goal', product.createGoalAuth(), {
    unavailable: '[dsh-async-tools] goal auth state unavailable',
    readFailed: '[dsh-async-tools] goal auth state read failed',
    rejected: '[dsh-async-tools] goal auth state read rejected',
    ready: { ok: true, value: { state: 'off', generation: 1, revision: 0 } },
    badShape: { ok: true, value: { state: 'bogus' } }
  });
  // (7) 第二参一律是字符串标签或 Error，不带整个回执对象。
  assert.equal(all.length, 12, '两个模型各六行诊断（(1)(2)(3)(4)(4b)(5) 各一行）');
  for (const args of all) {
    assert.equal(args.length, 2, '(7) 每行恰两参');
    assert.ok(typeof args[1] === 'string' || args[1] instanceof Error, `(7) 第二参是标签或原错误：${String(args[0])}`);
    assert.ok(args[1] === null || typeof args[1] !== 'object' || !('ok' in args[1]), '(7) 第二参不是回执对象');
  }
});

// ── J21：待答界面语言三档（读取范围）─────────────────────────

test('J21：语言三档——auto 经 ctx.locale 跟宿主语言，zh/en 钉住本包词典；locale 推送驱动重渲', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });

  /** 假 locale 服务（LocaleRuntime 读取接口形状：getSnapshot 渲染订阅、
   * getLocale 一次性读——返回值是快照对象；subscribe 靠 revision 推送）。 */
  function makeLocale(initial) {
    let active = initial;
    const listeners = new Set();
    return {
      getSnapshot: () => ({ active, revision: 1 }),
      getLocale: () => ({ active, revision: 1 }),
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      setActive(next) { active = next; listeners.forEach((fn) => fn()); }
    };
  }

  // ① askTranslator 三档直查（产品侧）：auto 跟宿主、zh/en 钉住、locale 缺席回退 en。
  const zhTitle = product.DICTIONARIES.zh['ask.title'];
  const enTitle = product.DICTIONARIES.en['ask.title'];
  assert.equal(product.askTranslator('auto', makeLocale('zh'))('ask.title'), zhTitle,
    'auto + 宿主 zh → zh 词典（修正点：恒英文死角消除）');
  assert.equal(product.askTranslator('auto', makeLocale('en'))('ask.title'), enTitle,
    'auto + 宿主 en → en 词典');
  assert.equal(product.askTranslator('auto', null)('ask.title'), enTitle,
    'locale 服务缺席（旧装载环境/单测未注入）→ 回退 en，不抛错');
  assert.equal(product.askTranslator('zh', makeLocale('en'))('ask.title'), zhTitle, 'zh 档钉住（不跟宿主）');
  assert.equal(product.askTranslator('en', makeLocale('zh'))('ask.title'), enTitle, 'en 档钉住');
  // 降级读取路径：getSnapshot 缺席、只有 getLocale（一次性读）时 auto 仍取宿主语言。
  assert.equal(product.askTranslator('auto', { getLocale: () => ({ active: 'zh' }) })('ask.title'), zhTitle,
    'getLocale 一次性读取也生效（返回快照对象，读 active）');

  // ② 模型侧：createAskModel 持 ctx.locale 引用；宿主语言切换（revision 推送）→
  // store notify → AskPanel 以新语言重渲（useSyncExternalStore 的重渲入口）。
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const locale = makeLocale('zh');
  const askRemote = { state: () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [] } }) };
  const ctx = {
    configForms: { get: () => scope }, remote: askRemote, locale
  };
  const model = product.createAskModel(ctx, askRemote);
  assert.equal(model.locale, locale, '模型持有 locale 读取侧引用（AskPanel 的 t 从这里解析 auto 档）');
  model.store.getSnapshot().items = [{
    batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q', options: [],
    multiSelect: false, receivedAt: 0, expiresAt: 1, phase: 'open'
  }];
  const before = model.store.getSnapshot();
  const titleText = (node) => String(panelOf(node).children
    .find((child) => child?.props?.className === 'ats-ask-headrow').children
    .find((child) => child?.props?.className === 'ats-ask-title').children);
  let panelNode = react.render(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(titleText(panelNode).startsWith(zhTitle), '宿主 zh：auto 档面板中文');

  locale.setActive('en');
  assert.notEqual(model.store.getSnapshot(), before, 'locale revision 推送驱动 store notify（重渲入口被点火）');
  panelNode = react.render(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(titleText(panelNode).startsWith(enTitle), '宿主切 en：auto 档面板整段跟随');

  // ③ 三档边界：uiLang=zh 钉住——宿主语言再切也不动（设置卡语义，非 auto 档不跟）。
  snap = { status: 'ready', value: { askTakeover: true, uiLang: 'zh' }, user: {} };
  scopeListener();
  locale.setActive('en');
  panelNode = react.render(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(titleText(panelNode).startsWith(zhTitle), 'zh 档不被宿主语言搬动（钉住语义）');
  model.dispose();
});

// ── J22：唤醒事件 + 末步竞态补醒 + 起始检查对账（迟到作答通道，需求 §4.4）──────

hostTest('J22-①：作答/忽略投递接受后发本包事件恰一次，作答与忽略同形、载荷含 agent 标识与题号', async () => {
  const agent = fakeAgent('s-evt');
  const { registry, timer, emitted } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q2', kind: 'ignore' });
  assert.equal(emitted.length, 2, '每条到达恰一次事件');
  const [answerEvent, ignoreEvent] = emitted;
  assert.equal(answerEvent.name, LATE_ANSWER_EVENT, '事件名 = LATE_ANSWER_SOURCE 派生常量');
  assert.equal(answerEvent.payload.agentId, 's-evt', '载荷含 agent 标识');
  assert.equal(answerEvent.payload.questionId, 'q1', '载荷含题号');
  assert.equal(answerEvent.payload.kind, 'answer', '作答 kind');
  assert.equal(answerEvent.payload.summary, t('en', 'ask.lateSummary', { qid: 'q1', answer: '选项一' }), '载荷含摘要');
  assert.deepEqual(
    Object.keys(ignoreEvent.payload).sort(),
    Object.keys(answerEvent.payload).sort(),
    '忽略与作答同形（同键集）'
  );
  assert.equal(ignoreEvent.payload.kind, 'ignore', '忽略 kind');
  // 窗口内作答不发事件（无迟到投递，无需唤醒）：
  const agent2 = fakeAgent('s-evt2');
  const { registry: r2, emitted: emitted2 } = makeRegistry({ agentLang: 'en' });
  const pending2 = r2.take(makeRequest(agent2, [Q('q1')]), agent2);
  const item2 = r2.stateItems().items[0];
  r2.submitAnswer({ batchId: item2.batchId, questionId: 'q1', selected: [0] });
  await pending2;
  assert.equal(emitted2.length, 0, '窗口内作答零事件（直达工具结果，无迟到通道）');
});

hostTest('J22-②：末步竞态防护——inject 后回合收尾再无领取点，空闲观察发现滞留 → 补一条极小提醒恰一次', async () => {
  const agent = fakeAgent('s-race');
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q2', kind: 'answer', selected: [0] });
  assert.equal(agent.followupCalls.length, 0, '投递时零补醒（还在回合里）');
  // 末步竞态：回合的最后一次领取已过 → 两通知滞留 next-step，回合收尾转 idle。
  agent.finishTurn({ claim: false }); // 模拟回合结束（不再有领取点）
  await flush();
  assert.equal(agent.followupCalls.length, 1, '空闲观察发现滞留 → 补一条 followup 恰一次');
  const reminder = agent.followupCalls[0];
  assert.equal(reminder.source.kind, LATE_ANSWER_SOURCE, '提醒仍是本包 kind');
  assert.equal(reminder.source.form, 'reminder', 'form=reminder（催领条，不是答案）');
  assert.equal(reminder.source.summary, t('en', 'ask.lateReminderSummary'), '提醒摘要');
  assert.equal(reminder.content[0].text, t('en', 'ask.lateReminder'), '极小提醒正文 = 词典模板');
  assert.ok(!reminder.content[0].text.includes('q1') && !reminder.content[0].text.includes('问题文本'),
    '不含作答正文/题目内容（不重复投递）');
  // 恰一次：两个滞留件也只补一条（新回合首个领取点整批顺走全部）。
  await flush();
  assert.equal(agent.followupCalls.length, 1, '不重复补醒');
});

hostTest('J22-②b（P2·71e656ec）：仅状态通知滞留的补醒档——中性 statusReminder 文案（不点名迟到作答、不承诺本回合进入）、摘要按实际种类计数', async () => {
  const agent = fakeAgent('s-statusonly');
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  timer.fire(0);
  await pending; // 结清：状态通知注入 next-step（running → inject 路），待领登记 watch armed
  assert.ok(registry.stateItems(agent.id).statusPending.length === 1, '前置：状态待领登记在册（watch armed）');
  // 末步竞态形态：回合收尾不再领取 → 状态通知滞留 next-step，转 idle 释放观察。
  agent.finishTurn({ claim: false });
  await flush();
  assert.equal(agent.followupCalls.length, 1, 'status 单独滞留 → 空闲观察补一条催领恰一次');
  const reminder = agent.followupCalls[0];
  assert.equal(reminder.source.kind, LATE_ANSWER_SOURCE, '提醒仍是本包 kind（催领路由按 form 区分）');
  assert.equal(reminder.source.form, 'reminder', 'form=reminder（催领条，不是答案）');
  assert.equal(reminder.content[0].text, t('en', 'ask.statusReminder'), '正文＝中性状态档词典模板（新键）');
  assert.ok(!reminder.content[0].text.includes('late-answer'), '不点名迟到作答（实际种类是结算状态通知）');
  assert.ok(!reminder.content[0].text.includes('turn now opening'), '不承诺本回合进入上下文');
  assert.equal(reminder.source.summary, t('en', 'ask.statusSummary', { count: 1 }), '摘要＝状态通知计数档（复用既有键）');
  await flush();
  assert.equal(agent.followupCalls.length, 1, '不重复补醒（status 待领已补醒即出册）');
});

hostTest('J22-③：滞留件已被领取 → 空闲观察不补醒（账本懒剪除）', async () => {
  const agent = fakeAgent('s-claimed');
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  // 正常路径：下一领取点把 next-step 整批领走，回合收尾转 idle。
  agent.finishTurn();
  await flush();
  assert.equal(agent.followupCalls.length, 0, '已领取 → 无滞留 → 不补醒');
  assert.equal(registry.lateLedger.length, 0, '账本随领取懒剪除');
  assert.deepEqual(registry.stateItems().lost, [], '无 lost');
});

hostTest('J22-④：补醒失败 → 滞留条目转 lost 名单（复合键去重、上限 20），经 state() 供界面报错', async () => {
  const agent = fakeAgent('s-sweepfail');
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  // 补醒时 agent 引用失效：followup 抛错。
  agent.followup = () => { throw new Error('agent gone before sweep'); };
  agent.finishTurn({ claim: false });
  await flush();
  assert.deepEqual(registry.stateItems().lost, [{
    batchId: items[0].batchId, questionId: 'q1', question: '问题文本 q1',
    sessionId: 's-sweepfail'
  }], '补醒失败 → lost 名单（含题目内容供面板报错；携带所属会话 id 供恢复入口）');
  assert.equal(registry.lateLedger.length, 0, '转 lost 后账本出清');
});

hostTest('J22-⑤：空闲通道（followup）不武装补醒；dispose 后不再补醒', async () => {
  const agent = fakeAgent('s-nosweep', { status: 'idle' });
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  assert.equal(agent.followupCalls.length, 1, '空闲 → followup 自开回合');
  // 该回合开跑后立刻结束（无其他滞留）→ 不应有第二条 followup。
  agent.finishTurn();
  await flush();
  assert.equal(agent.followupCalls.length, 1, 'followup 通道不武装补醒（自开回合即领取）');

  // dispose 面：inject 滞留后卸载 → 不再补醒。
  const agent2 = fakeAgent('s-dispose');
  const { registry: r2, timer: t2 } = makeRegistry({ agentLang: 'en' });
  const pending2 = r2.take(makeRequest(agent2, [Q('q1')]), agent2);
  const items2 = r2.stateItems().items;
  t2.fire(0);
  await pending2;
  r2.submitLate({ batchId: items2[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  r2.disposeAll();
  agent2.finishTurn();
  await flush();
  assert.equal(agent2.followupCalls.length, 0, '卸载后不再补醒（观察随 fiber 消失）');
});

hostTest('J22-⑥：投递核对——注册表投递后，等待方的起始检查立即命中（同包两侧）', async () => {
  const { ctx } = fakeCtx();
  const agent = fakeAgent('s-bridge');
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  // 作答先到、等待后开：watchLateAnswer 起始检查从 agent.inbox 命中滞留通知。
  const watcher = watchLateAnswer(ctx, agent);
  const signal = await watcher.promise;
  assert.equal(signal.kind, 'late-answer');
  assert.equal(signal.qid, 'q1', '起始检查透传题号（source.questionId）');
  assert.equal(signal.summary, t('en', 'ask.lateSummary', { qid: 'q1', answer: '选项一' }), 'summary 与投递同源');
  watcher.dispose();
});

hostTest('J22-⑦：投递侧 inbox 不可读（getter 抛错）→ 按「有未领取」保守走 inject', async () => {
  const agent = fakeAgent('s-deadinbox', { status: 'idle' });
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  // 空闲但 inbox getter 抛错（projection 注销的设计内错误，dsh-agent-loop
  // `current()`）。保守方向：宁走 inject——死 agent 的投递错落 'failed' 回执，
  // 不错走 followup 在运行中开新回合。假件 inject 覆写成只记录，是为**隔离
  // 通道选择这一步**；真机上 inject() 首行就经 send→mutate 读同一投影，同根因
  // 会直接抛错 → 收敛 'failed' 回执（J12 已钉该情形）。
  agent.inject = (message) => { agent.injectCalls.push(message); };
  const realInbox = agent.inbox;
  Object.defineProperty(agent, 'inbox', {
    configurable: true,
    get() { throw new Error('projection registration is not active'); }
  });
  assert.equal(registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] }), 'late');
  assert.equal(agent.injectCalls.length, 1, 'inbox 不可读 → inject（保守方向）');
  assert.equal(agent.followupCalls.length, 1, '先到的结算状态通知经 followup（settle 时刻 inbox 尚可读）');
  assert.equal(agent.followupCalls[0].source.kind, ASK_STATUS_SOURCE, 'followup 那条是状态通知（非迟到作答）');
  Object.defineProperty(agent, 'inbox', { configurable: true, value: realInbox });
});

hostTest('J22-⑧：补醒观察期 inbox 不可读 → 观察失败防护（不炸、账本保留、恢复后仍能补醒）', async () => {
  const agent = fakeAgent('s-sweepblind');
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  timer.fire(0);
  await pending;
  registry.submitLate({ batchId: items[0].batchId, questionId: 'q1', kind: 'answer', selected: [0] });
  assert.equal(agent.injectCalls.length, 2, '运行中 → 状态通知＋迟到作答两次 inject + 武装观察');
  // 观察在途时 inbox getter 抛错（projection 注销形态）。旧病灶：observe 的
  // 账本读裸奔在 try 外 → reject 被 void 丢弃 → unhandledRejection，
  // 整实例退出。现在：audit + 放弃本观察，账本条目保留。
  const realInbox = agent.inbox;
  Object.defineProperty(agent, 'inbox', {
    configurable: true,
    get() { throw new Error('projection registration is not active'); }
  });
  agent.finishTurn({ claim: false }); // 末步竞态形态：滞留 + 转空闲
  await flush();
  assert.equal(agent.followupCalls.length, 0, '观察对账读失败 → 不补醒也不炸（audit 落审计）');
  assert.equal(registry.stateItems().lost.length, 0, '读失败不是投递失败 → 不进 lost');
  // 账本条目保留（未按已领取剪除）：恢复可读后下一批投递重新武装 → 补醒成功。
  Object.defineProperty(agent, 'inbox', { configurable: true, value: realInbox });
  const pending2 = registry.take(makeRequest(agent, [Q('q2')]), agent);
  timer.fire(1);
  await pending2;
  const q2Item = registry.stateItems().items.find((item) => item.questionId === 'q2');
  registry.submitLate({ batchId: q2Item.batchId, questionId: 'q2', kind: 'answer', selected: [0] });
  agent.finishTurn({ claim: false });
  await flush();
  assert.equal(agent.followupCalls.length, 2,
    '恢复可读后补醒——每消息恰一次：第一条覆盖 q1 迟到作答＋两批状态通知（观察在第二批到期时先跑），第二条覆盖 q2 迟到作答（其投递后的新观察）；不叠加第三条');
  for (const reminder of agent.followupCalls) {
    assert.equal(reminder.source.form, 'reminder', '补醒条 form:reminder（不冒充答案）');
  }
});

hostTest('J25（A-F08）：投递次序先于唤醒判定——投递抛错不制造到达事实，等待方按原预算继续；成功投递恰一次事件+账本在册+等待方唤醒', async () => {
  // 反例形态（sol core-probes「late delivery rejection still wakes an active
  // wait」）：合法超时题迟到提交、主体 inject 抛错、outcome=failed——旧次序先发
  // 事件，活动等待在数毫秒内被「答案已到」唤醒，收件箱却为空。等待方用真实的
  // watchLateAnswer（async_wait_* 的迟到唤醒信号源）模拟；注册表的 emit 同步
  // 转发进 fakeCtx 的 ctx.emit，事件侧与起始检查侧两路命中口径都真实可观察。
  const { ctx } = fakeCtx();
  const emitted = [];
  let clockNow = 1_000_000;
  const registry = new AskBatchRegistry({
    timer: fakeTimer(),
    readSnapshot: () => ({ askTakeover: true, askTimeoutMs: 5000, agentLang: 'en' }),
    emit: (name, payload) => { emitted.push({ name, payload }); ctx.emit(name, payload); },
    now: () => clockNow
  });

  // ── 反例组：运行中（走 inject）+ inject 同步抛错 ──
  const broken = fakeAgent('s-latefail'); // 默认 running → inject 通道
  const pendingBad = registry.take(makeRequest(broken, [Q('q1')]), broken);
  const badItem = registry.stateItems().items[0];
  clockNow += 5000;
  registry.timer.fire(0);
  await pendingBad;
  broken.inject = () => { throw new Error('agent gone'); };
  // 等待方先挂（收件箱为空——起始检查不命中），再迟到提交：
  const waiting = watchLateAnswer(ctx, broken);
  assert.equal(
    registry.submitLate({ batchId: badItem.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
    'failed', '投递抛错 → outcome=failed（既有回执路径）'
  );
  assert.equal(emitted.length, 0, '零 LATE_ANSWER_EVENT——宿主没收下，不制造到达事实');
  assert.equal(registry.lateLedger.length, 0, '待领账本零登记');
  assert.equal(registry.sweeps.size, 1, '仅状态通知（先投、正常接受）在观察；迟到投递失败不新增武装');
  assert.equal(registry.stateItems().lost.length, 0, '投递失败不进 lost（那是补醒失败名单）');
  assert.equal(registry.batches.size, 1, 'failed 回滚为 open——题保持可再投、批次留驻（ASK-LATE-FAILED-RETRY，替代旧「仍出列」口径）');
  // 等待方不被「答案已到」打断：事件没发、收件箱为空（事件与起始检查两路都
  // 不命中），等待保持原预算继续、到期照常交回。已 resolve 的 promise 在微任务
  // 里先于 flush（宏任务）胜出——quiet ＝ 确实没醒（旧次序此处必得 woken）。
  const raceBad = await Promise.race([
    waiting.promise.then(() => 'woken'),
    flush().then(() => 'quiet')
  ]);
  assert.equal(raceBad, 'quiet', '等待方未被唤醒（收件箱为空的「答案已到」不出现）');
  waiting.dispose();

  // ── followup 通道（空闲）抛错同判：事件同样不发 ──
  const brokenIdle = fakeAgent('s-latefail-idle', { status: 'idle' });
  const pendingIdle = registry.take(makeRequest(brokenIdle, [Q('q2')]), brokenIdle);
  const idleItem = registry.stateItems().items.find((item) => item.questionId === 'q2');
  clockNow += 5000;
  // followup 先坏：超时结算的状态通知（空闲、可读、无未领取 → followup 通道）
  // 与随后的迟到忽略同走该通道、同判抛错——否则状态通知先把 agent 转运行中，
  // 迟到忽略会改走 inject、测不到 followup 抛错路径。
  brokenIdle.followup = () => { throw new Error('agent gone idle'); };
  registry.timer.fire(registry.timer.armed.length - 1);
  await pendingIdle;
  const waitingIdle = watchLateAnswer(ctx, brokenIdle);
  assert.equal(
    registry.submitLate({ batchId: idleItem.batchId, questionId: 'q2', kind: 'ignore' }),
    'failed', 'followup 抛错 → failed（两通道一个口径）'
  );
  assert.equal(emitted.length, 0, 'followup 失败同样零事件');
  assert.equal(
    (await Promise.race([waitingIdle.promise.then(() => 'woken'), flush().then(() => 'quiet')])),
    'quiet', '空闲通道失败同样不唤醒等待方'
  );
  waitingIdle.dispose();

  // ── 对照组：同批形状、inject 成功 → 事件恰一次、账本在册、等待方唤醒 ──
  const agent = fakeAgent('s-lateok');
  const pendingOk = registry.take(makeRequest(agent, [Q('q3')]), agent);
  const okItem = registry.stateItems().items.find((item) => item.questionId === 'q3');
  clockNow += 5000;
  registry.timer.fire(registry.timer.armed.length - 1);
  await pendingOk;
  const waitingOk = watchLateAnswer(ctx, agent);
  assert.equal(
    registry.submitLate({ batchId: okItem.batchId, questionId: 'q3', kind: 'answer', selected: [0] }),
    'late', '投递接受 → late'
  );
  assert.equal(emitted.length, 1, '事件恰一次');
  assert.equal(emitted[0].name, LATE_ANSWER_EVENT, '事件名 = 本包常量');
  assert.equal(emitted[0].payload.questionId, 'q3', '载荷含题号');
  assert.equal(registry.lateLedger.length, 1, '账本在册');
  assert.equal(registry.lateLedger[0].questionId, 'q3', '账本条目配对题号');
  const signal = await Promise.race([
    waitingOk.promise,
    flush().then(() => null)
  ]);
  assert.ok(signal !== null, '等待方被唤醒（投递接受后事件即达）');
  assert.equal(signal.qid, 'q3', '唤醒信号透传题号');
  waitingOk.dispose();

  // ── ASK-LATE-FAILED-RETRY（探针 M1 双故障形态回归）：q1 首投 failed（回执可
  // 能丢失——主体侧只看到题仍在列表）后，通道恢复、重试同一提交＝重新投递，
  // 不落进「已有答案」的无说明 gone。
  assert.ok(
    registry.stateItems().items.some((item) => item.questionId === 'q1'),
    'q1 投递失败后回滚为 open——仍在轮询列表（「从未投出」与「已投递」可区分）'
  );
  const healedDeliveries = [];
  broken.inject = (message) => { healedDeliveries.push(message); };
  assert.equal(
    registry.submitLate({ batchId: badItem.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
    'late', '通道恢复后重试同一提交 → 重新投递成功（不是 gone）'
  );
  assert.equal(healedDeliveries.length, 1, '重试真投递恰一次');
  assert.equal(
    emitted.filter((e) => e.name === LATE_ANSWER_EVENT && e.payload.questionId === 'q1').length, 1,
    '重试成功后 q1 事件恰一次'
  );
  assert.ok(
    !registry.stateItems().items.some((item) => item.questionId === 'q1'),
    '重试成功后 q1 正常出列'
  );
});

hostTest('J26（ASK-PENDING-IDENTITY）：待领账本按批次＋题号对账——同摘要不同批次领取其一后，账本只留未领取项', async () => {
  // 同批题号、同答案的两条迟到通知 summary 逐字相同：按字符串相等推定身份时，
  // 领取其一后收件箱仍留同串摘要，两条都判「未领取」——已领取项滞留账本，
  // 补醒与 lost 名单随之多算。对账必须按稳定批次标识＋题号逐条区分。
  const agent = fakeAgent('s-twins');
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pendingA = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const pendingB = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const [a, b] = registry.stateItems().items;
  assert.notEqual(a.batchId, b.batchId, '前置：两批批次标识不同');
  timer.fire(0);
  await pendingA;
  timer.fire(1);
  await pendingB;
  assert.equal(registry.submitLate({ batchId: a.batchId, questionId: 'q1', kind: 'answer', selected: [0] }), 'late');
  assert.equal(registry.submitLate({ batchId: b.batchId, questionId: 'q1', kind: 'answer', selected: [0] }), 'late');
  const lateMsgs = agent.injectCalls.filter((m) => m.source.kind === LATE_ANSWER_SOURCE);
  assert.equal(lateMsgs.length, 2, '前置：两条迟到作答通知（状态通知另行聚合，不入待领账本）');
  const [msgA, msgB] = lateMsgs;
  assert.equal(msgA.source.summary, msgB.source.summary, '前置：两通知摘要逐字相同（字符串相等不可区分身份）');
  assert.equal(msgA.source.batchId, a.batchId, '通知 source 携带批次标识（甲）');
  assert.equal(msgB.source.batchId, b.batchId, '通知 source 携带批次标识（乙）');
  assert.equal(registry.lateLedger.length, 2, '两条都在待领账本');
  // 宿主只领取第一条（claim 移出收件箱）；第二条滞留（末步竞态形态）。
  agent.inbox.nextStep.splice(agent.inbox.nextStep.indexOf(msgA), 1);
  agent.finishTurn({ claim: false });
  await flush();
  assert.equal(agent.followupCalls.length, 1, '滞留一条 → 补醒提醒恰一条');
  assert.equal(registry.lateLedger.length, 1, '账本剪除已领取条目（按批次＋题号对账）');
  assert.equal(registry.lateLedger[0].batchId, b.batchId, '保留的是未领取的那条（批次可逐条区分）');
  assert.deepEqual(registry.stateItems().lost, [], '补醒成功 → 无 lost 名单');

  // 正常领取（两情形之全部领取）：同摘要两批都被领走 → 账本清空、不补醒。
  const agent2 = fakeAgent('s-twins-both');
  const { registry: reg2, timer: tim2 } = makeRegistry({ agentLang: 'en' });
  const pA = reg2.take(makeRequest(agent2, [Q('q1')]), agent2);
  const pB = reg2.take(makeRequest(agent2, [Q('q1')]), agent2);
  const [iA, iB] = reg2.stateItems().items;
  tim2.fire(0);
  await pA;
  tim2.fire(1);
  await pB;
  assert.equal(reg2.submitLate({ batchId: iA.batchId, questionId: 'q1', kind: 'answer', selected: [0] }), 'late');
  assert.equal(reg2.submitLate({ batchId: iB.batchId, questionId: 'q1', kind: 'answer', selected: [0] }), 'late');
  const late2 = agent2.injectCalls.filter((m) => m.source.kind === LATE_ANSWER_SOURCE);
  assert.equal(late2[0].source.summary, late2[1].source.summary, '前置：摘要仍逐字相同');
  agent2.finishTurn(); // 正常收尾：先整批领取再转空闲
  await flush();
  assert.equal(agent2.followupCalls.length, 0, '全部已领取 → 不补醒');
  assert.equal(reg2.lateLedger.length, 0, '账本清空（两条都剪除）');
});

// ═══════════════════ 延长等待（需求 §4.3，判据 E1–E8）═════════════════════
//
// 延长等待语义：无组级暂停/恢复，用户点「增加等待时间」把在窗批的
// 到期点向后推（快照现读 askExtendMs），定时器按新剩余重挂（分段封顶 2^31-1），
// 提前触发读真钟哑火重挂。判据 → 各挡什么：
//
// | 判据 | 挡的缺陷形式 |
// |---|---|
// | E1 批过滤与到期点（open 且 now<expiresAt 才延） | 已结/expired 批被复活 ⇒ 合成答案迟到翻案 |
// | E2 重挂定时器（撤旧挂新，ms=新剩余；分段封顶） | 元数据延了定时器没延 ⇒ 加时是假的 |
// | E3 提前触发哑火（真钟未到 → 重挂不结清） | 早触发把在窗批放行 ⇒ 加时无效 |
// | E4 服务接口 extend（单层包裹 {extended:n}） | 载荷/参数名漂移 ⇒ 宿主收双包裹 |
// | E5 跨会话隔离 | 会话 A 的加时平移会话 B 的批次 |
// | E6 出窗批返 0（不复活；新批照常全额计时） | 过窗加时 ⇒ 悬死批或新批继承错窗口 |
// | E7 客户端组头按钮（extend 裸传 + 失败面板顶报错 + 成功立即轮询） | 双动作按钮回潮、失败静默、期限显示滞后 |
// | E8 时钟调度边界（到期前不结、恰一次合成、重复投递哑火；extend 后按新剩余） | 武装 delay 与 expiresAt 脱钩 ⇒ 元数据正确行为错误 |

/**  中止形状断言（plain object，非 Error——按 code 判）。 */
const isAskAborted = (error) => error?.name === 'UserQuestionError' && error?.code === 'ASK_ABORTED';

/** 夹具注入时钟（剩余与平移判据要有可推进的钟）。 */
function makeClock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms) => { now += ms; return now; } };
}

/**
 * 时钟调度替身：armed 项记 `dueAt = now + ms`，`advance()` 按到期序（同一时刻按
 * 武装序）触发**未撤销**项——「到期前不结、到期恰一次合成」两边界判据靠它
 * 可失败：把 take/extend 的武装 delay 改错（缩短/重置全窗口）而保留
 * expiresAt 元数据时，手动 fire 推不红，按到期序推进才红。`fakeTimer` +
 * 手动 `fire()` 一族照旧使用；本族也保留 `fire()`（直发路径防御），
 * 两族互不干扰。
 */
function makeScheduledClock(start = 1_000_000) {
  let now = start;
  let seq = 0;
  const armed = [];
  const clock = {
    now: () => now,
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = armed
          .filter((e) => !e.cancelled && !e.fired && e.dueAt <= target)
          .sort((a, b) => a.dueAt - b.dueAt || a.seq - b.seq)[0];
        if (due === undefined) break;
        now = due.dueAt; // 回调内 extend 读到的是触发时刻的钟
        due.fired = true;
        due.fn();
      }
      now = target;
      return now;
    }
  };
  const timer = {
    timeout(fn, ms) {
      const entry = { fn, ms, dueAt: now + ms, cancelled: false, fired: false, seq: seq++ };
      armed.push(entry);
      return () => { entry.cancelled = true; };
    },
    armed,
    fire(index = 0) {
      const entry = armed[index];
      assert.ok(entry !== undefined, '定时器必须已武装');
      entry.fired = true;
      entry.fn();
    }
  };
  return { clock, timer };
}

hostTest('E1：extend 只作用于 open 且在窗的批——到期点 += 点击时刻快照的 askExtendMs，计数回执', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const agent = fakeAgent();
  const pending = registry_take(rig, agent, 'q1');
  const batch = [...rig.registry.batches.values()][0];

  clock.advance(2000); // 烧掉 2 s，剩 3 s
  assert.equal(rig.registry.extend(agent.id), 1, '在窗 open 批恰一条被延长');
  assert.equal(batch.expiresAt, 1_012_000, '到期点 = 原到期点(1_005_000) + askExtendMs(7000)——点击时刻现读快照');
  const item = rig.registry.stateItems().items[0];
  assert.equal(item.expiresAt, batch.expiresAt, 'state() 反映新到期点（客户端倒计时经 serverNow 校准）');

  // 快照切换步长：加时是活读，不是首问快照。
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 3000, agentLang: 'en' });
  assert.equal(rig.registry.extend(agent.id), 1, '第二次延长仍命中（幂等叠加）');
  assert.equal(batch.expiresAt, 1_015_000, '第二次按新步长叠加（1_012_000 + 3000）');

  rig.registry.disposeAll();
  await assert.rejects(pending, isAskAborted);
});

hostTest('E2：extend 撤旧定时器并按新剩余重挂——剩余越过 2^31-1 时分段封顶', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const agent = fakeAgent();
  const pending = registry_take(rig, agent, 'q1');

  clock.advance(1000);
  const armedBefore = rig.timer.armed.length;
  assert.equal(rig.registry.extend(agent.id), 1);
  assert.equal(rig.timer.armed[0].cancelled, true, '延长必须撤旧 timer（cancelTimer）');
  const rearmed = rig.timer.armed[rig.timer.armed.length - 1];
  assert.equal(armedBefore + 1, rig.timer.armed.length, '恰挂一个新 timer');
  assert.equal(rearmed.ms, 5000 - 1000 + 7000, '新 timer.ms = 新到期点 - now（新剩余，非全窗口）');

  // 分段武装：askExtendMs 巨大 → 剩余越过 2^31-1，单次武装必须封顶（setTimeout
  // 越界会被置 1ms 立即触发——分段由到期回调的真钟校验接力，E3 守哑火重挂）。
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 4_000_000_000, agentLang: 'en' });
  rig.registry.extend(agent.id);
  const segmented = rig.timer.armed[rig.timer.armed.length - 1];
  assert.equal(segmented.ms, 2147483647, '剩余 > 2^31-1 时单段武装封顶 2147483647');

  rig.registry.disposeAll();
  await assert.rejects(pending, isAskAborted);
});

hostTest('E3：到期回调提前触发（真钟未到）→ 哑火重挂，不结清在窗批', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const agent = fakeAgent();
  const pending = registry_take(rig, agent, 'q1');
  const batch = [...rig.registry.batches.values()][0];

  clock.advance(1000);
  rig.registry.extend(agent.id);
  // 真实形态：定时器早触发（宿主钟与到期回调的竞态窗口、或分段接力边界）。
  const armedCount = rig.timer.armed.length;
  rig.timer.fire(armedCount - 1);
  assert.equal(batch.phase, 'open', '真钟未到不得结清（#onExpiry 读 now vs expiresAt）');
  assert.equal(rig.timer.armed.length, armedCount + 1, '早触发重挂一段（继续守剩余）');
  const rearmed = rig.timer.armed[rig.timer.armed.length - 1];
  assert.equal(rearmed.ms, 5000 - 1000 + 7000, '重挂 ms = 剩余（相对触发时刻）');

  // 走到新到期点 → 正常合成放行（延长后的窗口真实生效）。
  clock.advance(5000 - 1000 + 7000);
  rig.timer.fire(rig.timer.armed.length - 1);
  const answers = await pending;
  assert.equal(answers.answers.length, 0, '延长后按新到期点恰一次结清（空答案集）');
  assert.equal(batch.phase, 'expired');
});

hostTest('E4：服务接口 extend——envelope 契约、首效固定目标、回执 {extended:n} 单层包裹', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const fakeReflectCtx = { reflect: { provide() {} } };
  const service = new AskTakeoverService(fakeReflectCtx, rig.registry);
  const agent = fakeAgent('session-e4');
  const pending = registry_take(rig, agent, 'q1');

  // extend 是查询形回执（不是 outcome 形）：宿主只关心延长了多少条。
  assert.deepEqual(await service.extend(envelope('extend', agent.id, rig.registry)), { extended: 1 });
  // 无匹配批 → extended:0 仍是成功回执（不是错误——窗口外点击是合法现场）。
  assert.deepEqual(await service.extend(envelope('extend', 'no-such-session', rig.registry)), { extended: 0 });
  // submission 缺席 = 非法 envelope（ASK-STALE-STATE-01：先验形状，不进业务判读）。
  await assert.rejects(() => service.extend(undefined),
    (error) => error.code === 'async-tools/bad-envelope', 'submission 缺席 → bad-envelope 可见拒绝');
  // 同 ID 重放只读原回执（首效固定目标：不再延长、不重复累加）。
  const replayId = makeOperationId(
    String(rig.registry.serviceGeneration).replace(/[^0-9a-zA-Z]/g, '').slice(0, 8), rig.registry.now());
  const replayEnvelope = {
    action: 'extend', sessionId: agent.id, operationId: replayId,
    generation: rig.registry.serviceGeneration
  };
  const first = await service.extend(replayEnvelope);
  const again = await service.extend(replayEnvelope);
  assert.deepEqual(again, first, '同 operationId 重放回原回执（extended 不翻倍）');

  rig.registry.disposeAll();
  await assert.rejects(pending, isAskAborted);
});

hostTest('E9：操作账本服务端（ASK-STALE-STATE-01）——去重/冲突/受理窗/三态回执/跨会话零泄漏/容量与 TTL 逐出', async () => {
  // 可控钟：受理窗（±5 分钟）与终局 TTL（24 h）都按服务端钟判。
  let now = 1_000_000;
  const { registry } = makeRegistry({ clock: () => now });
  const service = new AskTakeoverService({ reflect: { provide() {} } }, registry);
  const agentA = fakeAgent('s-opA');
  const agentB = fakeAgent('s-opB');
  const pendA = registry.take(makeRequest(agentA, [Q('qa1'), Q('qa2')]), agentA);
  const pendB = registry.take(makeRequest(agentB, [Q('qb1')]), agentB);
  const batchA = registry.stateItems(agentA.id).items[0].batchId;
  const batchB = registry.stateItems(agentB.id).items[0].batchId;
  const tag = () => String(registry.serviceGeneration).replace(/[^0-9a-zA-Z]/g, '').slice(0, 8);

  // ① 旧服务代（客户端协商的是重启前的代）→ stale-generation 可见拒绝；
  //    state 不要求代一致——照常返回当前代供再协商。
  const staleGen = { ...envelope('answer', agentA.id, registry), generation: 'g0.deadbeef' };
  await assert.rejects(() => service.answer(staleGen),
    (error) => error.code === 'async-tools/stale-generation', '① 旧代动作 → stale-generation');
  const renegotiate = await service.state({ action: 'state', sessionId: agentA.id });
  assert.equal(renegotiate.generation, registry.serviceGeneration, '① state 恒回当前代（再协商入口）');

  // ② 受理窗（±5 分钟，服务端钟判）：窗外的 operationId → operation-expired；
  //    窗内（含恰好边界）→ 正常受理。
  const tooOld = makeOperationId(tag(), now - 5 * 60 * 1000 - 1);
  await assert.rejects(
    () => service.answer({ ...envelope('answer', agentA.id, registry), operationId: tooOld,
      batchId: batchA, questionId: 'qa1', selected: [0] }),
    (error) => error.code === 'async-tools/operation-expired', '② 超窗 ID → operation-expired（零副作用）');
  const edge = makeOperationId(tag(), now - 5 * 60 * 1000);
  assert.deepEqual(await service.answer({ ...envelope('answer', agentA.id, registry), operationId: edge,
    batchId: batchA, questionId: 'qa1', selected: [0] }),
  { outcome: 'delivered' }, '② 恰在窗边界 → 受理');

  // ③ 同 ID 重放＝只读原回执；同 ID 异载荷 → operation-conflict（不泄露既有记录）。
  const opAnswer = envelope('answer', agentA.id, registry, { batchId: batchA, questionId: 'qa2', selected: [0] });
  assert.deepEqual(await service.answer(opAnswer), { outcome: 'delivered' }, '③ 首次作答 delivered');
  assert.deepEqual(await service.answer(opAnswer), { outcome: 'delivered' },
    '③ 同 ID 同载荷重放 → 原回执（不重复执行）');
  await assert.rejects(
    () => service.answer({ ...opAnswer, selected: [0], custom: '偷换正文' }),
    (error) => error.code === 'async-tools/operation-conflict' && /different action, session, or target/.test(error.message),
    '③ 同 ID 换载荷 → conflict（digest 锁 selected/custom）');
  await assert.rejects(
    () => service.answer({ ...opAnswer, sessionId: agentB.id }),
    (error) => error.code === 'async-tools/operation-conflict',
    '③ 同 ID 换会话身份 → conflict');

  // ④ 回执三态重查（state 携原 ID）：accepted 原回执；未知 ID → unconfirmed；
  //    in-flight（响应丢失的迟到作答）→ inflight。
  const q1 = await service.state({ action: 'state', sessionId: agentA.id, operationId: edge });
  assert.deepEqual(q1.receipt, { state: 'accepted', receipt: { outcome: 'delivered' } }, '④ accepted 带原回执');
  const unknown = await service.state({
    action: 'state', sessionId: agentA.id,
    operationId: makeOperationId(tag(), now), generation: registry.serviceGeneration
  });
  assert.deepEqual(unknown.receipt, { state: 'unconfirmed' }, '④ 未记录 ID → unconfirmed（不猜）');
  const inflightId = makeOperationId(tag(), now);
  registry.beginOperation({ action: 'answer', sessionId: agentA.id, operationId: inflightId,
    target: { batchId: batchA, questionId: 'qa1' }, digest: '[0]' });
  const inflight = await service.state({ action: 'state', sessionId: agentA.id, operationId: inflightId });
  assert.deepEqual(inflight.receipt, { state: 'inflight' }, '④ 在途登记 → inflight（响应丢失不重发）');

  // ⑤ 跨会话零泄漏：A 的 envelope 指到 B 的**在册**批次 → 与任意缺席同形（gone＋
  //    undelivered），不证实批次存在、不动 B 的批次；B 自己随后照常作答。
  //    B 用 A 的操作 ID 重查 → unconfirmed。
  const crossAnswer = envelope('answer', agentA.id, registry, { batchId: batchB, questionId: 'qb1', selected: [0] });
  assert.deepEqual(await service.answer(crossAnswer), { outcome: 'gone', undelivered: true },
    '⑤ 跨会话作答与缺席同形（零泄漏）');
  const crossIgnore = envelope('ignore', agentA.id, registry, { batchId: batchB, questionId: 'qb1' });
  assert.deepEqual(await service.ignore(crossIgnore), { outcome: 'gone', undelivered: true },
    '⑤ 跨会话忽略同形');
  const crossState = await service.state({ action: 'state', sessionId: agentB.id, operationId: edge });
  assert.deepEqual(crossState.receipt, { state: 'unconfirmed' }, '⑤ 跨会话回执重查 → unconfirmed');
  assert.deepEqual(await service.answer(envelope('answer', agentB.id, registry,
    { batchId: batchB, questionId: 'qb1', selected: [0] })),
  { outcome: 'delivered' }, '⑤ B 自己的批次不受跨会话探询影响（照常作答）');
  assert.equal(registry.stateItems(agentA.id).items.length, 0,
    '⑤ A 的批次已结清（两题已答，非跨会话操作的副作用）');

  // ⑥ 容量与过期终局逐出（OPERATION_FINALS_PER_SESSION=256；过期＝过受理窗或
  //    超 24 h TTL——TTL 比窗长，实际逐出以窗口先闭为主，两者同一清扫路径）：
  //    满额时先逐出过期终局；无过期可逐（全在窗在途）→ capacity 拒新（零副作用）。
  const opId = (offset) => makeOperationId(tag(), now + offset);
  const sCap = fakeAgent('s-opC').id;
  const capIds = [];
  for (let i = 0; i < 256; i += 1) {
    const id = opId(i);
    capIds.push(id);
    const started = registry.beginOperation({ action: 'answer', sessionId: sCap,
      operationId: id, target: { batchId: batchA, questionId: `q${i}` }, digest: `[${i}]` });
    assert.equal(started.kind, 'started', `⑥ 前置：第 ${i + 1} 条登记成功`);
    registry.finishOperation(id, 'accepted', { outcome: 'delivered' });
  }
  // 推进钟 6 分钟：全部终局已过受理窗 → 第 257 条触发逐出（回收而非拒绝）。
  now += 6 * 60 * 1000;
  const evicted = registry.beginOperation({ action: 'answer', sessionId: sCap,
    operationId: opId(100), target: { batchId: batchB, questionId: 'q-after' }, digest: '[]' });
  assert.equal(evicted.kind, 'started', '⑥ 满额＋终局过窗 → 逐出后受理新操作');
  assert.deepEqual(registry.receiptOf(capIds[1], sCap), { state: 'unconfirmed' },
    '⑥ 被逐出的旧 ID 重查 → unconfirmed');
  // 全在窗且满额（在途占位不可逐）→ capacity。
  const sFull = fakeAgent('s-opD').id;
  for (let i = 0; i < 256; i += 1) {
    registry.beginOperation({ action: 'answer', sessionId: sFull,
      operationId: opId(1000 + i), target: { batchId: batchA, questionId: `q${i}` }, digest: `[${i}]` });
  }
  const capped = registry.beginOperation({ action: 'answer', sessionId: sFull,
    operationId: opId(2000), target: { batchId: batchA, questionId: 'q-cap' }, digest: '[]' });
  assert.equal(capped.kind, 'capacity', '⑥ 全在窗满额 → capacity 拒新（零副作用）');
  // 长期终局（超 24 h TTL，同清扫路径）：满额会话推进一天后新操作仍可逐出回收。
  now += 24 * 60 * 60 * 1000 + 1;
  const ttlSweep = registry.beginOperation({ action: 'answer', sessionId: sCap,
    operationId: opId(3000), target: { batchId: batchB, questionId: 'q-ttl' }, digest: '[]' });
  assert.equal(ttlSweep.kind, 'started', '⑥ 超期终局按过期清扫逐出（含 TTL 档）');

  await pendA;
  await pendB; // ⑤ 中 B 已作答 qb1（批次结清，正常合成放行）
  registry.disposeAll();
});

hostTest('E5：跨会话隔离——A 加时不动 B 的到期点与定时器', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const agentA = fakeAgent('session-extA');
  const agentB = fakeAgent('session-extB');
  const pendingA = registry_take(rig, agentA, 'qa');
  const pendingB = registry_take(rig, agentB, 'qb');
  const batchB = [...rig.registry.batches.values()].find((b) => b.sessionId === agentB.id);
  const bExpiresAt = batchB.expiresAt;
  const bTimer = rig.timer.armed[1]; // B 的原装 timer（武装序第二）

  assert.equal(rig.registry.extend(agentA.id), 1, '只延长 A 的批');
  assert.equal(batchB.expiresAt, bExpiresAt, 'B 的到期点不动');
  assert.equal(bTimer.cancelled, false, 'B 的 timer 未被撤（撤的只是 A 的）');

  // B 按原窗口到期合成（A 的加时不推迟 B）。A 的原装 timer 在 B 之前武装且
  // 已被撤销——真钟 1_005_000 时误触发它只会哑火重挂（E3 口径），不影响 B。
  clock.advance(5000);
  rig.timer.fire(1);
  const answersB = await pendingB;
  assert.equal(answersB.answers.length, 0, 'B 按原窗口放行（空答案集）');
  rig.registry.disposeAll();
  await assert.rejects(pendingA, isAskAborted);
});

hostTest('E6：出窗批 extend 返 0（不复活）；随后新批照常全额计时', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const agent = fakeAgent();
  const pending = registry_take(rig, agent, 'q1');
  const batch = [...rig.registry.batches.values()][0];

  // 窗口耗尽后（真实形态：到期回调与点击同一时刻竞态）→ expired 相不可复活。
  clock.advance(6000);
  rig.timer.fire(0);
  await Promise.resolve();
  assert.equal(batch.phase, 'expired');
  assert.equal(rig.registry.extend(agent.id), 0, '出窗批零延长（now < expiresAt 过滤）');
  assert.equal(batch.expiresAt, 1_000_000 + 5000, '到期点不被出窗点击平移');
  await pending;

  // 新批照常全额计时（无残留状态）。
  const armedBefore = rig.timer.armed.length;
  const pending2 = registry_take(rig, agent, 'q2');
  const batch2 = [...rig.registry.batches.values()].find((b) => b.questions.has('q2'));
  assert.equal(rig.timer.armed[rig.timer.armed.length - 1].ms, 5000, '新批 timer.ms=全额窗口');
  assert.equal(batch2.phase, 'open');
  assert.equal(rig.timer.armed.length, armedBefore + 1);
  assert.equal(rig.registry.submitAnswer({ batchId: batch2.batchId, questionId: 'q2', selected: [0] }), 'delivered');
  await pending2;
});

hostTest('E8：时钟调度边界——到期前不结、恰一次合成、重复投递哑火；extend 后按新剩余到期', async () => {
  const { clock, timer } = makeScheduledClock();
  const rig = makeRegistry({ timeoutMs: 5000, timer, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 3000, agentLang: 'en' });
  const agent = fakeAgent('session-e8');
  let settles = 0;
  const track = (pending) => { pending.then(() => { settles += 1; }, () => { settles += 1; }); return pending; };

  // (a) 新批：timer.ms=全额 + 到期边界（武装 delay 缩短而 expiresAt 元数据
  // 照旧时，advance(4999) 已结 ⇒ 红）。
  const pending1 = track(registry_take(rig, agent, 'q1'));
  const batch1 = [...rig.registry.batches.values()].find((b) => b.questions.has('q1'));
  assert.equal(timer.armed[0].ms, 5000, '新批 timer.ms=5000（全额窗口）');
  clock.advance(4999);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(settles, 0, '到期前不结（4999/5000 仍 open）');
  assert.equal(batch1.phase, 'open', '批 1 仍 open');
  clock.advance(1);
  const answers1 = await pending1;
  assert.equal(answers1.answers.length, 0, '到期恰一次结清（空答案集）');
  assert.equal(batch1.phase, 'expired', '批 1 转 expired');
  clock.advance(60_000);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(settles, 1, '恰一次兑现（Promise 最终结算观察）');

  // (b) 延长剩余：烧 2 s 加时 3 s → 重挂 ms=6000（非全窗口 5000——重置成
  // 全窗口的变异在 ms 断言与到期双边界必红）；到期点 = 原到期点 + 3000。
  // （(a) 已把钟推到 1_065_000；q2 于此刻接管，原到期点 = 1_070_000。）
  const pending2 = track(registry_take(rig, agent, 'q2'));
  const batch2 = [...rig.registry.batches.values()].find((b) => b.questions.has('q2'));
  clock.advance(2000);
  assert.equal(rig.registry.extend(agent.id), 1);
  const rearmed = timer.armed[timer.armed.length - 1];
  assert.equal(rearmed.ms, 6000, '延长重挂 ms=新剩余 6000（非全窗口 5000）');
  assert.equal(batch2.expiresAt, 1_070_000 + 3000, '到期点=原到期点+3000');
  clock.advance(5999);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(settles, 1, '延长后到期前不结（5999/6000 仍 open）');
  assert.equal(batch2.phase, 'open', '批 2 仍 open');
  clock.advance(1);
  const answers2 = await pending2;
  assert.equal(answers2.answers.length, 0, '延长后按新剩余到期恰一次结清（空答案集）');
  assert.equal(batch2.phase, 'expired', '批 2 转 expired');
  clock.advance(60_000);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(settles, 2, '全程恰两次兑现（两批各一次——Promise 结算观察；防双结护栏在 (c)）');

  // (c) 防双结护栏：到期后主动重复投递同一到期回调（模拟误挂双回调），
  // `batch.resolve` 包计数作可见副作用——Promise.then 天生单结算，不能当
  // 「恰一次」的证据。已结防御必须吞掉第二次 expire。
  const pending3 = registry_take(rig, agent, 'q3');
  const batch3 = [...rig.registry.batches.values()].find((b) => b.questions.has('q3'));
  let resolveCalls = 0;
  const realResolve = batch3.resolve;
  assert.equal(typeof realResolve, 'function', '批上有 resolve 可包计数');
  batch3.resolve = (value) => { resolveCalls += 1; return realResolve(value); };
  const entry3 = timer.armed[timer.armed.length - 1];
  clock.advance(4999);
  assert.equal(resolveCalls, 0, '到期前零 resolve');
  clock.advance(1);
  assert.equal(resolveCalls, 1, '到期恰一次 resolve（包计数——非 Promise 天生单结算）');
  assert.equal(batch3.phase, 'expired', '批 3 转 expired');
  entry3.fn(); // 重复投递同一回调（已 fired 项直发——不经过调度器的去重）
  assert.equal(resolveCalls, 1, '重复投递被已结防御吞掉');
  assert.equal(batch3.phase, 'expired', '重复投递不改批相');
  const answers3 = await pending3;
  assert.equal(answers3.answers.length, 0, '批 3 空答案集结清（兑现观察）');
});

test('E7：客户端组头延长按钮——extend 裸传 {sessionId}、失败面板顶报错、成功立即轮询', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, {
    setInterval: () => 0,
    clearInterval: () => {}
  });
  // J19 同款骨架：关门构造（跳过构造期首询）→ 开门注入 → 直接渲染 AskList。
  let snap = { status: 'ready', value: {}, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const extendCalls = [];
  const stateCalls = [];
  let extendResult = { ok: true, value: { extended: 1 } };
  const remoteNs = {
    state: (...args) => { stateCalls.push(args); return Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [] } }); },
    // 'reject' 哨兵模拟 RPC 拒绝（响应丢失——服务端可能已执行）。
    extend: (...args) => { extendCalls.push(args); return extendResult === 'reject'
      ? Promise.reject(new Error('response lost')) : Promise.resolve(extendResult); }
  };
  const ctx = { configForms: { get: () => scope }, remote: {} };
  const model = product.createAskModel(ctx, remoteNs);
  snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  scopeListener();
  const live = model.store.getSnapshot();
  live.items = [
    { batchId: 'B1', sessionId: 's-ext', questionId: 'q1', question: '题目', options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' }
  ];
  const renderComp = (fn) => react.render(fn);

  // ① 标题行恰一个「增加等待时间」按钮（类名 + aria-label；暂停/恢复按钮不回潮）。
  const panel = panelOf(renderComp(() => product.AskPanel({ ask: model, sessionId: 's-ext' })));
  const head = panel.children.find((child) => child?.props?.className === 'ats-ask-headrow');
  assert.ok(head !== undefined, '标题行在场');
  const toggles = head.children.filter((child) => child?.props?.className === 'ats-ask-extend'
    || child?.props?.className === 'ats-ask-pause' || child?.props?.className === 'ats-ask-resume');
  assert.equal(toggles.length, 1, '标题行恰一个动作按钮');
  assert.equal(toggles[0].props.className, 'ats-ask-extend', '动作按钮是延长（暂停/恢复已随需求移除）');
  assert.equal(toggles[0].props['aria-label'], product.DICTIONARIES.en['ask.extend'], 'aria-label 同步延长语义（无障碍侧）');

  // ② 点击 → remote.extend(envelope) 裸传（位置参数 = 载荷本身）+ 成功立即轮询。
  const stateCallsBefore = stateCalls.length;
  toggles[0].props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  const extendPayload = extendCalls[extendCalls.length - 1][0];
  assert.equal(extendPayload.action, 'extend', 'extend 载荷 envelope（action=extend，ASK-STALE-STATE-01）');
  assert.equal(extendPayload.sessionId, 's-ext', 'envelope 组键 sessionId（会话组延长）');
  assert.equal(typeof extendPayload.operationId, 'string', 'envelope 带操作 ID（首效固定目标/去重键）');
  assert.ok(stateCalls.length > stateCallsBefore, '成功 → 立即补一次轮询（新期限经 serverNow 校准显示）');
  assert.equal(model.store.getSnapshot().callFailed, null, '成功清回无失败态（null，不残留类别旗标）');

  // ③ 失败路径（失败三分）：回执 ok:false＋error 对象是宿主**明确拒绝** →
  // callFailed='extendRejected'（面板顶按类别报错），不假报加时成功。缺 error
  // 对象的 ok:false＝无有效确认（'extend'，见 J23d 回执矩阵）。
  extendResult = { ok: false, error: { code: 'async-tools/operation-capacity', message: '[async-tools] 延长被拒', details: {} } };
  toggles[0].props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extendRejected', "明确拒绝 → callFailed='extendRejected'（与未确认档分开）");
  const panel2 = renderComp(() => product.AskPanel({ ask: model, sessionId: 's-ext' }));
  let failedLine;
  (function walk(node) {
    if (failedLine !== undefined || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node?.props?.className === 'ats-ask-failed' && failedLine === undefined) failedLine = node;
    if (node?.props?.children) walk(node.props.children);
    if (node?.children) walk(node.children);
  })(panel2);
  assert.ok(failedLine !== undefined, '失败文案渲染在面板顶');
  assert.ok(String(failedLine.children).startsWith(product.DICTIONARIES.en['ask.extendRejected']),
    '明确拒绝用专属文案开头（不与其他失败混用；第二句为刷新指引）');

  // ④ 未确认路径：RPC 拒绝（响应丢失，执行与否未知）→ 'extend' 档。
  extendResult = 'reject';
  toggles[0].props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extend', "RPC 拒绝 → callFailed='extend'（未收到确认档）");

  model.dispose();
});

/** E 族便捷封装：makeRegistry 不返回 take 便捷方法（与旧 K 族直呼 registry.take 同一形状）。 */
function registry_take(rig, agent, questionId) {
  return rig.registry.take(makeRequest(agent, [Q(questionId)]), agent);
}

// ---------------------------------------------------------------------------
// 状态读取代际（设计 §4.3）。反例形态（受控客户端实测）：A 先发、B 后发
// 先回，随后 A 的旧响应把新题目与期限回退；开关关闭后，在途回执仍把题目
// 写回隐藏状态。下列用例用手控 Promise 复现这些时序，验证代际判定——
// 较旧响应不回退已取得的新题目、计数与期限，旧代迟到回执零写入。
// ---------------------------------------------------------------------------

test('J40：状态读取代际——同代乱序：后发先回先应用，较旧回执不回退题目与期限', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  // 手控 remote：state 的回执由测试按任意次序兑现（乱序的装置形态）。
  const pending = [];
  const remoteNs = { state: () => new Promise((res) => { pending.push(res); }) };
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };

  const model = product.createAskModel(ctx, remoteNs);
  model.actions.notePanelSession('s1');
  await flush();
  assert.equal(pending.length, 1, '开启即发起首查（不等第一个轮询间隔）');

  // 定时轮询发起第二读（A=首查 seq1，B=seq2）；B 先回：serverNow=200、items=[]。
  await intervals[0].fn();
  await flush();
  assert.equal(pending.length, 2, '两读在途（重叠）');
  pending[1]({ ok: true, value: { serverNow: 200, items: [] } });
  await flush();
  let s = model.store.getSnapshot();
  assert.equal(s.serverNow, 200, '后发的新状态先应用');
  const fetchedAtB = s.fetchedAt;

  // A 后回：serverNow=100、items=[OLD] —— 较旧回执丢弃。
  pending[0]({ ok: true, value: { serverNow: 100, items: [{ batchId: 'OLD', questionId: 'q', sessionId: 's' }] } });
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.serverNow, 200, '较旧回执不回退 serverNow');
  assert.equal(s.items.length, 0, '已处理的问题不因过期响应重新出现');
  assert.equal(s.fetchedAt, fetchedAtB, 'fetchedAt 不回退');
  model.dispose();
});

test('J41：状态读取代际——关闭／重开／卸载：迟到成功与失败回执零写入，失败旗标不跨代', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const pending = [];
  const remoteNs = { state: () => new Promise((res) => { pending.push(res); }) };
  const scopeListeners = [];
  let snap = { status: 'ready', value: {}, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListeners.push(fn); return () => {}; },
    mutate: async () => true
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
  const setSnap = (value) => { snap = value; scopeListeners.forEach((fn) => fn()); };
  const ENABLED = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  const DISABLED = { status: 'ready', value: {}, user: {} };

  const model = product.createAskModel(ctx, remoteNs);
  // 会话域 state（设计 §4.3）：先登记面板会话——开启后的首查才有会话身份。
  model.actions.notePanelSession('s1');
  await flush();
  assert.equal(pending.length, 0, '初始关：零读取');

  // ① 开启 → 首查 A 在途；关闭 → 代数推进、题目与 serverNow 清空。
  setSnap(ENABLED);
  await flush();
  assert.equal(pending.length, 1, '开启即首查');
  setSnap(DISABLED);
  await flush();
  let s = model.store.getSnapshot();
  assert.equal(s.enabled, false);
  assert.equal(s.items.length, 0, '关闭清题目');
  assert.equal(s.serverNow, 0, '关闭清 serverNow');

  // ② A 成功迟到（带题目、serverNow=300）——旧代回执丢弃。
  pending[0]({ ok: true, value: { serverNow: 300, items: [{ batchId: 'LATE', questionId: 'q2', sessionId: 's' }] } });
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.serverNow, 0, '关闭后的迟到成功回执零写入');
  assert.equal(s.items.length, 0, '题目不回填隐藏状态');

  // ③ 重开 → 新代首查 B；B 应用新状态（新生命周期不被旧代污染）。
  setSnap(ENABLED);
  await flush();
  assert.equal(pending.length, 2, '重开即首查');
  pending[1]({ ok: true, value: { serverNow: 400, items: [{ batchId: 'NEW', questionId: 'q3', sessionId: 's' }] } });
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.serverNow, 400, '新代正常应用');
  assert.equal(s.items[0]?.batchId, 'NEW', '新代题目在场');

  // ④ 失败迟到不跨代：开启期再发一轮读取（C 在途；粘性观察把 B 帧里的会话
  // 's' 并入观察集——本轮按观察会话发两路），关闭后 C 失败返回——旧代失败
  // 不立 callFailed:'state'。
  await intervals[1].fn();
  await flush();
  assert.equal(pending.length, 4, '开启期第二轮读取在途（观察集两会话各一路）');
  setSnap(DISABLED);
  await flush();
  pending[2](undefined);
  pending[3](undefined);
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.callFailed, null, "关闭后的迟到失败不立 callFailed='state'");

  // ⑤ 卸载：重开、首查 D 在途，dispose 后 D 成功返回——零写入。④ 的关闭
  // 已把 serverNow／items 清零，这里是「卸载后不得再被回执改写」的基线。
  setSnap(ENABLED);
  await flush();
  assert.equal(pending.length, 6, '重开即首查（dispose 前；两会话各一路）');
  model.dispose();
  pending[4]({ ok: true, value: { serverNow: 500, items: [{ batchId: 'AFTER-DISPOSE', questionId: 'q4', sessionId: 's' }] } });
  pending[5]({ ok: true, value: { serverNow: 500, items: [] } });
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.serverNow, 0, '卸载后的迟到成功回执零写入（保持关闭清零后的基线）');
  assert.equal(s.items.length, 0, '题目不被卸载后的回执改写');
  assert.equal(s.callFailed, null, '卸载后的回执不立失败旗标');
});

// ---------------------------------------------------------------------------
// 新题温和提醒（ASK-ANNOUNCE-01，需求 §4.2 新题温和提醒行／设计 §4.3，J1-J8）：
// 复合键集合差的播报、代际配合、失败恢复、生命周期、两语冻结、
// AskAnnouncer 树形状与 wireAskSeats 接线。
// ---------------------------------------------------------------------------

test('J50：新题温和提醒——首查合并计数、增量、乱序/旧代、失败恢复、生命周期、两语冻结', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const pending = [];
  const remoteNs = { state: () => new Promise((res) => { pending.push(res); }) };
  const scopeListeners = [];
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar', uiLang: 'zh' }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListeners.push(fn); return () => {}; },
    mutate: async () => true
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const flush = async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };
  const setSnap = (value) => { snap = value; scopeListeners.forEach((fn) => fn()); };
  const it = (batchId, questionId) => ({
    batchId, questionId, sessionId: 's1', question: `题 ${questionId}`, options: [],
    multiSelect: false, receivedAt: 0, expiresAt: 20_000, phase: 'open'
  });
  const zhText = product.DICTIONARIES.zh['ask.announce'];
  const zhTextOne = product.DICTIONARIES.zh['ask.announceOne'];
  const enTextOne = product.DICTIONARIES.en['ask.announceOne'];
  const announceOf = (aModel) => aModel.store.getSnapshot().announceBySession.s1;

  const model = product.createAskModel(ctx, remoteNs);
  // 会话域 state（设计 §4.3）：登记面板会话，开启后的首查才有会话身份。
  model.actions.notePanelSession('s1');
  await flush();

  // J1 首查合并：3 题合成一条数量播报（zh 档）；同 items 再读 announce 引用不变。
  pending[0]({ ok: true, value: { serverNow: 10_000, items: [it('b1', 'q1'), it('b1', 'q2'), it('b1', 'q3')] } });
  await flush();
  let announce = announceOf(model);
  assert.ok(announce !== null, '首查生成播报（重载/重开视角：在场待答都是新事实）');
  assert.equal(announce.text, zhText.replace('{题数}', '3'), '3 题合并成一条（zh 词典值）');
  assert.equal(announce.seq, 1, '播报序号从 1 起');
  await intervals[0].fn();
  await flush();
  pending[1]({ ok: true, value: { serverNow: 10_500, items: [it('b1', 'q1'), it('b1', 'q2'), it('b1', 'q3')] } });
  await flush();
  assert.equal(announceOf(model), announce, '同 items 重复轮询：announce 引用不变（DOM 文本不变，不重播）');

  // J2 增量：新 batchId 两题到达→只播增量 2，旧题不重播。
  await intervals[0].fn();
  await flush();
  pending[2]({ ok: true, value: { serverNow: 11_000, items: [it('b1', 'q1'), it('b2', 'q4'), it('b2', 'q5')] } });
  await flush();
  announce = announceOf(model);
  assert.equal(announce.text, zhText.replace('{题数}', '2'), '增量只计新键（2），已播旧题不重播');
  assert.equal(announce.seq, 2, '播报序号递增');

  // J3 乱序：同代较旧回执后到→代际检查丢弃，不产生播报、不把旧键漏进已播集合。
  await intervals[0].fn();
  await flush(); // pending[3]（seq 较旧）在途
  await intervals[0].fn();
  await flush(); // pending[4]（seq 较新）发出——后发先回，先兑现较新回执
  pending[4]({ ok: true, value: { serverNow: 12_000, items: [it('b1', 'q1'), it('b2', 'q4'), it('b2', 'q5')] } });
  await flush();
  const beforeStale = announceOf(model);
  pending[3]({ ok: true, value: { serverNow: 11_500, items: [it('b0', 'q0'), it('b2', 'q4'), it('b2', 'q5')] } });
  await flush();
  assert.equal(announceOf(model), beforeStale, '较旧回执被代际检查丢弃：无新播报');
  // 旧键 b0/q0 未被旧回执漏进已播集合——下一次合法读取仍会把它当新题播报。
  await intervals[0].fn();
  await flush();
  pending[5]({ ok: true, value: { serverNow: 12_500, items: [it('b0', 'q0'), it('b2', 'q4'), it('b2', 'q5')] } });
  await flush();
  assert.equal(announceOf(model).text, zhTextOne, '旧键未被乱序回执吞掉（漏进已播集合会这里少播；单数走 One 变体键）');

  // J4 读失败恢复：失败夹在两次成功之间→已播集合保留，恢复读取只播新增。
  await intervals[0].fn();
  await flush();
  pending[6](undefined); // 读取失败：不播报、不动已播集合
  await flush();
  assert.equal(model.store.getSnapshot().callFailed, 'state', '读取失败立 state 旗标（重连窗口）');
  await intervals[0].fn();
  await flush();
  pending[7]({ ok: true, value: { serverNow: 13_000, items: [it('b0', 'q0'), it('b2', 'q4'), it('b2', 'q5'), it('b3', 'q6')] } });
  await flush();
  announce = announceOf(model);
  assert.equal(announce.text, zhTextOne, '恢复后只播断线期间新增（b3/q6），断线前旧题不重播');

  // J6 两语与冻结：切 en 后已冻结 text 不重写；下一次新键才用新语言。
  setSnap({ status: 'ready', value: { askTakeover: true, uiLang: 'en' }, user: {} });
  const frozen = announceOf(model);
  assert.equal(frozen.text, zhTextOne, '语言切换不重写已冻结文本（不触发旧消息重播）');
  await intervals[0].fn();
  await flush();
  pending[8]({ ok: true, value: { serverNow: 14_000, items: [it('b0', 'q0'), it('b2', 'q4'), it('b2', 'q5'), it('b3', 'q6'), it('b4', 'q7')] } });
  await flush();
  announce = announceOf(model);
  assert.equal(announce.text, enTextOne, '新键播报用切换后的语言（en 词典值）');

  // J5 生命周期：关闭→announce 置空、已播集合清空；重开首查重新播报；旧代迟到回执不播。
  const openPending = pending.length;
  await intervals[0].fn();
  await flush(); // 旧代在途回执（关闭后到达）
  setSnap({ status: 'ready', value: { askTakeover: false }, user: {} });
  assert.ok(announceOf(model) == null, '关闭清空播报（区域文本不残留失效消息）');
  pending[openPending]({ ok: true, value: { serverNow: 15_000, items: [it('b9', 'q9')] } });
  await flush();
  assert.ok(announceOf(model) == null, '旧代迟到成功回执不产生播报（代际检查先拒）');
  setSnap({ status: 'ready', value: { askTakeover: true, uiLang: 'zh' }, user: {} });
  await flush();
  pending[openPending + 1]({ ok: true, value: { serverNow: 16_000, items: [it('b1', 'q1'), it('b2', 'q4')] } });
  await flush();
  announce = announceOf(model);
  assert.equal(announce.text, zhText.replace('{题数}', '2'), '重开首查按首查口径重新播报（已播集合已清空）');
  assert.ok(announce.seq > 4, '播报序号跨生命周期单调递增');
  model.dispose();
});

test('J51：AskAnnouncer 树形状——role=status＋polite＋atomic＋视觉隐藏类、零宽空格交替、无渲染门槛、经 AskPanel 两态同位置同 key', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  // 手工快照模型：Announcer 只读 store（subscribe/getSnapshot），不碰 actions。
  // 本轮起播报按会话分册（announceBySession），Announcer 按 sessionId 取本册。
  const makeModel = (announce) => ({
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({
        enabled: false, uiLang: 'auto', serverNow: 0, fetchedAt: 0,
        items: [], callFailed: null, answerRejectReason: null,
        lostAnswers: [], undelivered: [],
        announceBySession: { s1: announce }, panelCollapsedBySession: {}
      })
    },
    locale: null
  });
  const spanOf = (model) => react.render(() => product.AskAnnouncer({ ask: model, sessionId: 's1' }));

  // 关态（enabled=false、无题目）仍渲染本体：区域不设门槛。
  const empty = spanOf(makeModel(null));
  assert.ok(empty !== null && empty.type === 'span', '关/无题态：播报区域仍在场（不设渲染门槛）');
  assert.equal(empty.props.className, 'ats-ask-sr', '视觉隐藏类在身');
  assert.equal(empty.props.role, 'status', 'role=status（隐含 polite/atomic）');
  assert.equal(empty.props['aria-live'], 'polite', '显式 polite（温和提醒：不打断当前朗读）');
  assert.equal(empty.props['aria-atomic'], 'true', '显式 atomic（整条朗读，不半句拼接）');
  assert.equal(String(empty.children), '', 'announce=null 时 children 为空');

  const a1 = spanOf(makeModel({ text: '新增 1 个待答问题', seq: 1 }));
  const a2 = spanOf(makeModel({ text: '新增 1 个待答问题', seq: 2 }));
  assert.equal(String(a1.children), '新增 1 个待答问题', 'text 进 children');
  assert.equal(String(a2.children), '新增 1 个待答问题\u200B', '连续同文按 seq 奇偶交替追加零宽空格（文本恒有差异）');
  assert.notEqual(String(a1.children), String(a2.children), '两次同文播报的 DOM 文本不同（部分读屏才重播）');

  // 经 AskPanel 挂载：无题与有题两态都返回 Fragment[面板位, 播报区]，播报区是位置稳定、
  // key 固定（'announcer'）的兄弟节点——首题到来时 React 按同类型＋同 key 原地更新
  // live region、只改文本，不重建节点（ASK-PANEL-EMPTY-01；修前红＝无题态 Fragment[0]
  // 是播报区、有题态根是 div、播报区在 [2]，根类型一变整棵子树重挂）。makeModel 的快照
  // enabled=false，AskPanel 在 enabled 退出会退 null，这里把 enabled 置真、actions 置
  // 空对象（notePanelSession 的 typeof 守卫跳过）；手拼快照不含 lingerBySession，字段
  // 缺席须视同不在延迟撤下窗口。
  {
    const announce = { text: '新增 1 个待答问题', seq: 1 };
    const makePanelModel = (items) => {
      const panelModel = makeModel(announce);
      panelModel.store.getSnapshot = () => ({
        ...makeModel(announce).store.getSnapshot(), enabled: true, items, announceBySession: { s1: announce }
      });
      panelModel.actions = {};
      return panelModel;
    };
    const emptyOut = react.render(() => product.AskPanel({ ask: makePanelModel([]), sessionId: 's1' }));
    const question = { batchId: 'b1', sessionId: 's1', questionId: 'q1', question: 'q', options: [], multiSelect: false, receivedAt: 0, expiresAt: 99999, phase: 'open' };
    const fullOut = react.render(() => product.AskPanel({ ask: makePanelModel([question]), sessionId: 's1' }));
    assert.deepEqual(announcerPath(product, fullOut), announcerPath(product, emptyOut),
      '两态播报区同一路径（修前红：无题 [0]、有题 [2]——根类型 Fragment→div 整棵子树重挂，首题播报回归）');
    assert.deepEqual(announcerPath(product, emptyOut), [1], '播报区路径固定在面板位之后 [1]');
    assert.ok(isAnnouncerOnlyTree(product, emptyOut),
      '无题经 AskPanel → Fragment[false, AskAnnouncer(key announcer)]（不是 div.ats-ask-panel、也不是 null）');
    assert.ok(isPanelWithAnnouncerTree(product, fullOut),
      '有题经 AskPanel → Fragment[div.ats-ask-panel(key panel), AskAnnouncer(key announcer)]');
    assert.equal(announcerAt(fullOut)?.props?.key, announcerAt(emptyOut)?.props?.key, '两态播报区 key 相同（announcer）');
    assert.equal(emptyOut.children.indexOf(announcerAt(emptyOut)), 1, '无题态播报区路径 [1]');
    assert.equal(fullOut.children.indexOf(announcerAt(fullOut)), 1, '有题态播报区路径 [1]——与无题态同位置，首题到来不重建节点');
    assert.equal(emptyOut.children[0], false, '无题态面板位为 false（React 不渲染、位置保留）');
    assert.equal(fullOut.children[0]?.props?.key, 'panel', '有题态面板 div 带 key panel');
    const span = react.render(() => product.AskAnnouncer(announcerAt(fullOut).props));
    assert.equal(span.props.className, 'ats-ask-sr', '播报区经 AskPanel 仍挂载（不设渲染门槛）');
    assert.equal(String(span.children), '新增 1 个待答问题', '播报文本经 AskPanel 路径照常进 children');
  }
});

test('J52：wireAskPanel 接线与载体发布规则——成功读取驱动发布、失败不动载体、清空延迟撤下、迟到类载体', async () => {
  const react = makeMiniReact();
  // 延迟撤下（ask.empty 告别窗）走 setTimeout——手控定时器按序放行。
  const pendingTimers = new Map();
  let timerSeq = 0;
  const pollFns = []; // 模型轮询 interval 桩（enable 时武装一次，测试手动驱动）
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { pollFns.push({ fn, ms }); return pollFns.length; },
    clearInterval: () => {},
    setTimeout: (fn) => { timerSeq += 1; pendingTimers.set(timerSeq, fn); return timerSeq; },
    clearTimeout: (id) => { pendingTimers.delete(id); }
  });
  // 手控 state()：读取回执由测试按任意次序兑现。
  const pendingState = [];
  const askRemoteNs = { state: () => new Promise((res) => { pendingState.push(res); }) };
  const fakeAgentPresets = { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
  const scopeListeners = [];
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListeners.push(fn); return () => {}; },
    mutate: async () => true
  };
  // uiSession 域替身：记录发布/撤下序列（published[i] = {interaction, delegate}）。
  const published = [];
  const withdrawn = [];
  let publishSeq = 0;
  const makePublish = () => (interaction, delegate) => {
    publishSeq += 1;
    const entry = { seq: publishSeq, interaction, delegate };
    published.push(entry);
    return () => { withdrawn.push(entry); };
  };
  const registrations = [];
  const ctx = {
    configForms: {
      get: () => scope,
      whileServed: (entries, fn) => { const off = fn(); return () => off?.(); }
    },
    slots: {
      inject: (slot, factory) => { const off = factory(); return () => off?.(); },
      register: (meta, renderFn) => { registrations.push({ meta, renderFn }); return () => {}; }
    },
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': askRemoteNs, agentPresets: fakeAgentPresets } }),
    locale: { register: () => () => {} },
    uiSession: { registerPendingInteraction: () => makePublish() },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
  product.apply(ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  await flush();
  const entry = registrations.find((reg) => reg.meta.name === 'conversation.input.dock');
  assert.ok(entry !== undefined, 'input.dock 独立槽 entry 注册在场（面板随会话视图渲染）');
  // 会话域 state（设计 §4.3）：渲染 s1 的面板登记观察会话——首查由此发起。
  // 替身 state 忽略 envelope 参数、返回全局帧：s1 的一路读取即可喂进多会话
  // 条目（帧合并按条目 sessionId 归档）。
  react.render(() => entry.renderFn({ sessionId: 's1', ...entry.meta.inject() }));
  await flush();
  const it = (batchId, questionId, sessionId, expiresAt) => ({
    batchId, questionId, sessionId, question: `题 ${questionId}`, options: [],
    multiSelect: false, receivedAt: 0, expiresAt, phase: 'open'
  });

  // 兑现全部在途读取（会话域读取按观察会话各发一路；粘性观察把帧内其它会话
  // 并入观察集——替身 state 忽略 envelope，多路同帧语义与旧单路一致）。
  let resolveCursor = 0;
  const resolveOutstanding = (frame) => {
    for (; resolveCursor < pendingState.length; resolveCursor += 1) pendingState[resolveCursor](frame);
  };

  // ① 空读成功 → 不发布任何载体（无在等题即无待回答，§4.3 发布只由「有在等
  //    题」的成功读取驱动）。
  resolveOutstanding({ ok: true, value: { serverNow: 1000, items: [] } });
  await flush();
  assert.equal(published.length, 0, '空读成功不发布载体');

  // ② 首个有在等题的成功读取 → 每个有题会话恰一枚 question 载体。载体 kind 恒
  //    'question'（late 档已退役）、优先级固定 -1（ASK-APPROVAL-VISIBILITY-01）。
  pollFns[0].fn();
  await flush();
  resolveOutstanding({
    ok: true,
    value: {
      serverNow: 5000,
      items: [it('b1', 'q1', 's1', 9000), it('b1', 'q2', 's2', 9000)]
    }
  });
  await flush();
  assert.equal(published.length, 2, '两个有在等题的会话各发布一枚载体');
  assert.deepEqual(published.map((entry2) => entry2.interaction.kind), ['question', 'question'],
    '在等题一律 question 档（优先级固定 -1，不夺原生入口）');
  assert.ok(published.every((entry2) => entry2.interaction instanceof product.AtsAskInteraction),
    '发布的是本包载体类（域 precedence 只认本类）');
  assert.ok(published.some((entry2) => entry2.interaction.key === 'dsh-async-tools-ask:s1'),
    '载体 key 按会话命名空间化（s1）');

  // ②b 会话只剩过期题（服务端期限已过）→ 该会话不再发布（「待回答」只反映仍在
  //     等待的题，late 面板经 dock 槽直接可达，不经载体）；在册载体按撤下分档走
  //     延迟窗（面板当时打开 → ask.empty 告别窗后撤）；新会话在等题照常发布。
  pollFns[0].fn();
  await flush();
  resolveOutstanding({
    ok: true,
    value: {
      serverNow: 9500,
      // s2 的题已过服务端期限（9000 < 9500）→ 该会话只剩可补答形态；s1/s3 仍在等。
      items: [it('b1', 'q1', 's1', 99000), it('b1', 'q2', 's2', 9000), it('b1', 'q3', 's3', 99000)]
    }
  });
  await flush();
  assert.equal(published.filter((entry2) => entry2.interaction.key === 'dsh-async-tools-ask:s2').length, 1,
    's2 载体只此一枚（过期后不再发布）');
  assert.equal(published.length, 3, 's3 新会话在等题照常发布（观察集只约束发起读取的会话域，不约束帧内其它会话的载体同步）');
  assert.ok(pendingTimers.size >= 1, 's2 载体进入延迟撤下（面板打开——告别窗在场）');
  for (const fire of [...pendingTimers.values()]) fire();
  await flush();
  assert.equal(withdrawn.filter((entry2) => entry2.interaction.key === 'dsh-async-tools-ask:s2').length, 1,
    '窗口到期 s2 载体撤下（待回答不反映可补答名单）');

  // ③ 读取失败 → 不发布新载体、不撤既有载体（载体只由最新成功读取驱动；失败不推断）。
  pollFns[0].fn();
  await flush();
  resolveOutstanding(undefined);
  await flush();
  assert.equal(published.length, 3, '读取失败不发布新载体');
  assert.equal(withdrawn.length, 1, '读取失败不撤既有载体（不动为上）');

  // ④ 条目清空的**成功**读取 → 延迟撤下（延迟窗口内面板还能显示 ask.empty 告别
  //    行）；窗口到期才真撤。窗口内再读到新题 → 撤下取消。
  pollFns[0].fn();
  await flush();
  resolveOutstanding({ ok: true, value: { serverNow: 6000, items: [] } });
  await flush();
  assert.equal(withdrawn.length, 1, '清空即撤是延迟的（ask.empty 告别窗口在场）');
  assert.ok(pendingTimers.size >= 1, '延迟撤下排进定时器');
  for (const fire of [...pendingTimers.values()]) fire(); // 每个在场载体一枚延迟定时器，全放行
  await flush();
  assert.equal(withdrawn.length, 3, '窗口到期在场载体都撤下（s1＋s3）');
  assert.deepEqual(withdrawn.slice(1).map((entry2) => entry2.interaction.key).sort(),
    ['dsh-async-tools-ask:s1', 'dsh-async-tools-ask:s3'], '撤下按载体 key 对号');

  // ⑤ 同会话新批次（窗口外再出现）→ 再发布（先撤后发，同键不叠）。
  pollFns[0].fn();
  await flush();
  resolveOutstanding({ ok: true, value: { serverNow: 7000, items: [it('b2', 'q9', 's1', 9900)] } });
  await flush();
  assert.equal(published.filter((entry2) => entry2.interaction.key === 'dsh-async-tools-ask:s1').length, 2,
    '同会话再次有题 → 重新发布（上一枚已撤，不重叠）');
  assert.equal(withdrawn.length, 3, '未再增撤下（新发布不撤别人）');

  // ⑥ 关闭开关 → 载体全撤（域解绑前先收干净自己发布的载体）。
  snap = { status: 'ready', value: { askTakeover: false }, user: {} };
  scopeListeners.forEach((fn) => fn());
  await flush();
  assert.equal(withdrawn.length, 4, '关闭把在场载体全部撤下');
});

test('J63：全收起面板批次全离场帧——立即撤下无空态窗（修剪时序：撤下分档判据用修剪前收起集）', async () => {
  const react = makeMiniReact();
  const pendingTimers = new Map();
  let timerSeq = 0;
  const pollFns = [];
  const storage = new Map();
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { pollFns.push({ fn, ms }); return pollFns.length; },
    clearInterval: () => {},
    setTimeout: (fn) => { timerSeq += 1; pendingTimers.set(timerSeq, fn); return timerSeq; },
    clearTimeout: (id) => { pendingTimers.delete(id); },
    sessionStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, v)
    }
  });
  // 预置收起记忆：s1 的批 b1 已收起（刷新/重连恢复形态——无需面板动作）。
  //（v1 记录——替身帧不带代数，generation 留空视同相容；已见集合随记录恢复，
  //  b1 对恢复模型是已知旧批，不触发新批自动展开。）
  storage.set('dsh-async-tools:ask:v1',
    JSON.stringify({ v: 1, generation: null, seen: ['b1'], collapsed: ['b1'], drafts: {} }));
  const pendingState = [];
  const askRemoteNs = { state: () => new Promise((res) => { pendingState.push(res); }) };
  const fakeAgentPresets = { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  const published = [];
  const withdrawn = [];
  let publishSeq = 0;
  const makePublish = () => (interaction, delegate) => {
    publishSeq += 1;
    const entry = { seq: publishSeq, interaction, delegate };
    published.push(entry);
    return () => { withdrawn.push(entry); };
  };
  const registrations = [];
  const ctx = {
    configForms: { get: () => scope, whileServed: (entries, fn) => { const off = fn(); return () => off?.(); } },
    slots: {
      inject: (slot, factory) => { const off = factory(); return () => off?.(); },
      register: (meta, renderFn) => { registrations.push({ meta, renderFn }); return () => {}; }
    },
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': askRemoteNs, agentPresets: fakeAgentPresets } }),
    locale: { register: () => () => {} },
    uiSession: { registerPendingInteraction: () => makePublish() },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
  product.apply(ctx);
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  await flush();
  const dockEntry = registrations.find((reg) => reg.meta.name === 'conversation.input.dock');
  assert.ok(dockEntry !== undefined, 'input.dock 独立槽 entry 注册在场');
  // 会话域 state（设计 §4.3）：渲染 s1 面板登记观察会话——首查由此发起；
  // 替身 state 忽略 envelope、返回全局帧，s1 一路读取喂进 s1+s2 两会话条目。
  react.render(() => dockEntry.renderFn({ sessionId: 's1', ...dockEntry.meta.inject() }));
  await flush();
  const it = (batchId, questionId, sessionId) => ({
    batchId, questionId, sessionId, question: `题 ${questionId}`, options: [],
    multiSelect: false, receivedAt: 0, expiresAt: 99000, phase: 'open'
  });

  // 兑现全部在途读取（会话域读取按观察会话各发一路；粘性观察把帧内其它会话
  // 并入观察集——替身 state 忽略 envelope，多路同帧语义与旧单路一致）。
  let resolveCursor = 0;
  const resolveOutstanding = (frame) => {
    for (; resolveCursor < pendingState.length; resolveCursor += 1) pendingState[resolveCursor](frame);
  };

  // 帧1：s1（b1，恢复的收起键——面板收起态）与 s2（b2，展开）各发布一枚载体。
  resolveOutstanding({ ok: true, value: { serverNow: 5000, items: [it('b1', 'q1', 's1'), it('b2', 'q2', 's2')] } });
  await flush();
  assert.equal(published.length, 2, '两个有题会话各发布一枚载体');
  assert.equal(published.filter((e) => e.interaction.key === 'dsh-async-tools-ask:s1').length, 1,
    '前置：s1 载体在场（收起态面板——载体仍发布，渲染侧呈收起）');

  // 帧2：批次全部离场（清空帧）。撤下分档判据按上一帧批次查**修剪前**收起集：
  // s1 当时全收起 → 立即撤下（无空态告别窗）；s2 当时打开 → 延迟撤下。若修剪
  // 先行清掉 b1，s1 会被误判「当时打开」而延迟撤下、短暂弹开空态（审查观察）。
  pollFns[0].fn();
  await flush();
  resolveOutstanding({ ok: true, value: { serverNow: 6000, items: [] } });
  await flush();
  assert.equal(withdrawn.length, 1, '全收起面板在批次全离场帧立即撤下（不延迟）');
  assert.equal(withdrawn[0].interaction.key, 'dsh-async-tools-ask:s1', '立即撤的是收起面板 s1');
  assert.equal(pendingTimers.size, 1, '唯一延迟定时器属展开面板 s2（告别窗）');
  // 收起记忆已按在场集修剪＋写回（离场键 b1 清理，防无界增长与重启复活）。
  assert.deepEqual(JSON.parse(storage.get('dsh-async-tools:ask:v1')).collapsed, [],
    '离场收起键同帧清理＋写回（修剪仍在本次成功读取内完成）');
  // 放行 s2 告别窗 → 两枚载体都收干净。
  for (const fire of [...pendingTimers.values()]) fire();
  await flush();
  assert.equal(withdrawn.length, 2, '窗口到期展开面板 s2 撤下');
});

// ---------------------------------------------------------------------------
// 组合期提交限制（ASK-IME-SUBMIT-01，需求 §4.2.4／设计 §4.3）：每题组合状态、
// 平台层 disabled、submit 复查、compositionend/onBlur 复位与重校验。
// ---------------------------------------------------------------------------

test('J53：组合期提交限制——置位/拦截/复查/复位/重校验/不答隔离/多选组合期/blur 复位', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const t = (key) => key;
  const submitted = [];
  const ignored = [];
  const ask = {
    actions: {
      answer(item, selected, custom, onDone) {
        submitted.push({ selected, custom });
        if (typeof onDone === 'function') onDone(true);
      },
      ignore(item, onDone) { ignored.push(item.questionId); if (typeof onDone === 'function') onDone(true); },
      dismissLost() {}
    },
    store: null
  };
  const base = { batchId: 'b', sessionId: 's', question: 'q', receivedAt: 0,
    expiresAt: Date.now() + 60000, phase: 'open' };
  const opts = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-opts').children;
  const customInput = () => opts()[opts().length - 1].children[1];
  const row = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-row');
  const submitBtn = () => row().children[0];
  const skipBtn = () => row().children[1];
  const reason = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-reason');
  const root = () => react.__lastTree;

  // ── J9/J10/J11：单选自定义项的主线 ──────────────────────────────────────
  const single = { ...base, questionId: 'q1', multiSelect: false, options: [{ label: 'a' }] };
  react.render(() => product.AskItem({ item: single, t, ask, serverNow: 0, fetchedAt: 0 }));
  // 前置：自定义有效文本→可提交；组合开始→平台层禁用＋就近原因＋探针锚点。
  customInput().props.onChange({ target: { value: '拼音组合中' } });
  assert.equal(submitBtn().props.disabled, false, '前置：有效自定义可提交');
  customInput().props.onCompositionStart();
  assert.equal(submitBtn().props.disabled, true, '组合开始：平台层 disabled（鼠标/触屏/键盘三入口同拦）');
  assert.equal(reason()?.children[0], 'ask.composing', '就近原因=组合中（优先于有效性档）');
  assert.equal(root().props['data-composing'], 'true', 'data-composing=true（探针锚点）');
  // 组合中 onChange 输入非空白：自定义保持选中，仍禁用。
  customInput().props.onChange({ target: { value: '拼音组合中续' } });
  assert.equal(submitBtn().props.disabled, true, '组合中输入照进草稿，但提交仍禁用');
  // J10 复查：组合中直接调 submit 的 onClick（绕过 disabled 的合成点击）→零调用。
  submitBtn().props.onClick();
  assert.equal(submitted.length, 0, '组合中被拒动作当场终结（提交入口复查读 ref）');
  // J11 compositionend→按有效性恢复：有效（非空白自定义）→enabled、原因行退场。
  customInput().props.onCompositionEnd();
  assert.equal(submitBtn().props.disabled, false, '组合结束：有效性现算恢复启用');
  assert.equal(reason(), undefined, '有效态无就近原因');
  assert.equal(root().props['data-composing'], 'false', '组合结束复位探针锚点');
  // 组合结束后同一 onClick→恰一次（须再次明确动作；不自动补发被拒动作）。
  submitBtn().props.onClick();
  assert.equal(submitted.length, 1, '组合结束后显式提交成功一次');
  assert.deepEqual(submitted[0], { selected: [], custom: '拼音组合中续' }, '载荷＝组合确认后的草稿原文');
  // J11b 无效恢复档：组合结束后空白自定义→disabled＋needCustom；无选择→needAnswer。
  customInput().props.onChange({ target: { value: ' ' } });
  assert.equal(submitBtn().props.disabled, true, '组合结束后空白自定义：按有效性禁用');
  assert.equal(reason()?.children[0], 'ask.needCustom', '就近原因回到有效性档：自定义空白');
  customInput().props.onClick(); // 重新选中后清空
  customInput().props.onChange({ target: { value: '' } });
  react.render(() => product.AskItem({ item: single, t, ask, serverNow: 0, fetchedAt: 0 }));
  assert.equal(submitBtn().props.disabled, true, '新实例无选择：禁用');
  assert.equal(reason()?.children[0], 'ask.needAnswer', '就近原因：需要选择答案');

  // ── J12 不答隔离 ───────────────────────────────────────────────────────
  const skipCase = { ...base, questionId: 'q2', multiSelect: false, options: [{ label: 'a' }] };
  react.render(() => product.AskItem({ item: skipCase, t, ask, serverNow: 0, fetchedAt: 0 }));
  customInput().props.onChange({ target: { value: '组合中不答' } });
  customInput().props.onCompositionStart();
  assert.notEqual(skipBtn().props.disabled, true, '「不答」不受组合位置 disabled（仅既有 busy 拦截）');
  skipBtn().props.onClick();
  assert.deepEqual(ignored, ['q2'], '组合中可直接不答该题（提交限制不管忽略入口）');

  // ── J15 多选（预设＋自定义）组合期────────────────────────────────
  const multi = { ...base, questionId: 'q3', multiSelect: true, options: [{ label: 'a' }, { label: 'b' }] };
  react.render(() => product.AskItem({ item: multi, t, ask, serverNow: 0, fetchedAt: 0 }));
  opts()[0].props.onClick(); // 已选预设 a
  customInput().props.onChange({ target: { value: '多选自定义' } });
  assert.equal(submitBtn().props.disabled, false, '前置：预设＋有效自定义可提交');
  customInput().props.onCompositionStart();
  assert.equal(submitBtn().props.disabled, true, '多选组合期：整题禁提交（disabled 是题级判定）');
  assert.equal(reason()?.children[0], 'ask.composing', '多选组合期就近原因');
  submitBtn().props.onClick();
  assert.equal(submitted.filter((s) => s.custom === '多选自定义').length, 0, '多选组合中被拒动作零调用');
  customInput().props.onCompositionEnd();
  assert.equal(submitBtn().props.disabled, false, '组合结束：「预设＋有效自定义」恢复可提交');
  submitBtn().props.onClick();
  assert.deepEqual(submitted[submitted.length - 1], { selected: [0], custom: '多选自定义' },
    '多选组合结束后提交：预设与自定义并列进载荷');

  // ── J16 blur 单独复位（历史引擎失焦不派发 compositionend——限制不卡死）──
  const blurCase = { ...base, questionId: 'q4', multiSelect: false, options: [{ label: 'a' }] };
  react.render(() => product.AskItem({ item: blurCase, t, ask, serverNow: 0, fetchedAt: 0 }));
  customInput().props.onChange({ target: { value: '失焦复位' } });
  customInput().props.onCompositionStart();
  assert.equal(submitBtn().props.disabled, true, '前置：组合中禁用');
  customInput().props.onBlur(); // 只有 blur、没有 compositionend
  assert.equal(submitBtn().props.disabled, false, 'blur 同步复位组合位（提交限制不卡死）');
  assert.equal(root().props['data-composing'], 'false', 'blur 后探针锚点复位');
  const countAfterBlur = submitted.length;
  customInput().props.onCompositionEnd(); // 迟到的 compositionend：幂等复位、无补发
  assert.equal(submitted.length, countAfterBlur, '迟到 compositionend 不自动提交（无存储意图可补发）');
  assert.equal(submitBtn().props.disabled, false, '幂等复位不改变按有效性恢复的结果');

  // ── J13 多题隔离：A 组合不改 B 的提交可用性（两实例共用一次渲染会话）──
  const itemA = { ...base, questionId: 'qa', multiSelect: false, options: [{ label: 'a' }] };
  const itemB = { ...base, questionId: 'qb', multiSelect: false, options: [{ label: 'b' }] };
  react.render(() => [
    product.AskItem({ item: itemA, t, ask, serverNow: 0, fetchedAt: 0 }),
    product.AskItem({ item: itemB, t, ask, serverNow: 0, fetchedAt: 0 })
  ]);
  const treeOf = (i) => react.__lastTree[i];
  const inputOf = (i) => {
    const o = treeOf(i).children.find((c) => c?.props?.className === 'ats-ask-opts').children;
    return o[o.length - 1].children[1];
  };
  const submitOf = (i) => treeOf(i).children.find((c) => c?.props?.className === 'ats-ask-row').children[0];
  inputOf(0).props.onChange({ target: { value: 'A 组合' } });
  inputOf(1).props.onChange({ target: { value: 'B 有效' } });
  assert.equal(submitOf(1).props.disabled, false, '前置：两题各自有效');
  inputOf(0).props.onCompositionStart();
  assert.equal(submitOf(0).props.disabled, true, '题 A 组合中：A 禁用');
  assert.equal(submitOf(1).props.disabled, false, '题 B 不受题 A 组合影响（每题状态独立）');
  inputOf(1).props.onCompositionStart();
  assert.equal(submitOf(1).props.disabled, true, '题 B 自己的组合同样生效');
  inputOf(0).props.onCompositionEnd();
  assert.equal(submitOf(0).props.disabled, false, 'A 结束组合恢复，B 仍处自己的组合期');

  // ── J14 词典两语值 ─────────────────────────────────────────────────────
  const zh = product.DICTIONARIES.zh, en = product.DICTIONARIES.en;
  assert.match(zh['ask.composing'], /组词|候选/, 'zh ask.composing 含组合语义');
  assert.doesNotMatch(zh['ask.composing'], /compos|ref|state/i, 'zh 不含内部术语');
  assert.match(en['ask.composing'], /composing/i, 'en ask.composing 含 composition 语义');
  assert.match(zh['ask.announce'], /新增 \{题数\} 个待答问题/, 'zh ask.announce 数量句式（需求 5.7.7）');
  assert.match(en['ask.announce'], /\{题数\} new questions/, 'en ask.announce 数量句式');
  assert.equal(zh['ask.announceOne'], '新增 1 个待答问题', 'zh 单数变体键（en 分单复数、zh 同值注册）');
});

// ASK-UI-REJECTION-LANG：真实服务拒绝 → gateway 错误字段 → 客户端模型 → 面板。
// 传输替身遵循宿主 rpcFailure / rebuiltFailure 契约；JSON 往返避免误用 Error
// 未序列化的附加属性。原因来自真实 answer()，不由界面替身预设。
for (const [uiLang, agentLang] of [['zh', 'en'], ['en', 'zh']]) {
  hostTest(`ASK-UI-REJECTION-LANG：uiLang=${uiLang} / agentLang=${agentLang} 两条语言通道独立`, async () => {
    const { RemoteError, remoteErrorOf } = await import('@deepseek-ai/dsh-typert-protocol');
    const react = makeMiniReact();
    const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
    // 时钟取真实 Date.now：客户端 envelope 的 operationId 带真实创建时刻
    //（ASK-STALE-STATE-01），服务端按受理窗判——冻结假钟会把真实时刻判成超前
    // 超窗（operation-expired），本测试要测的是 answer-rejected。
    const { registry } = makeRegistry({ agentLang, clock: () => Date.now() });
    const agent = fakeAgent();
    const sid = agent.id; // 面板按会话过滤（§4.3）：条目 sessionId＝代理会话 id。
    const pending = registry.take(makeRequest(agent, [Q('q-lang')]), agent);
    const service = new AskTakeoverService({ reflect: { provide() {} } }, registry);
    let receipt;
    const remote = {
      state: async (submission) => ({ ok: true, value: await service.state(submission) }),
      answer: async (submission) => {
        try {
          return { ok: true, value: await service.answer(submission) };
        } catch (error) {
          const failure = remoteErrorOf(error);
          assert.ok(failure, '真实 answer() 必须抛出可携带 details 的 RemoteError');
          const wire = JSON.parse(JSON.stringify({
            code: failure.code, message: failure.message, details: failure.details
          }));
          receipt = { ok: false, error: new RemoteError(wire.code, wire.message, wire.details) };
          return receipt;
        }
      }
    };
    const scope = {
      getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, uiLang }, user: {} }),
      subscribe: () => () => {}
    };
    const model = product.createAskModel({ configForms: { get: () => scope } }, remote);
    // 会话域 state（设计 §4.3）：登记面板会话，首查才有会话身份可读。
    model.actions.notePanelSession(sid);
    const banner = () => {
      let hit;
      (function walk(node) {
        if (hit !== undefined || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (node?.props?.className === 'ats-ask-failed' && hit === undefined) hit = node;
        if (node?.props?.children) walk(node.props.children);
        if (node?.children) walk(node.children);
      })(react.render(() => product.AskPanel({ ask: model, sessionId: sid })));
      return hit === undefined ? undefined : String(hit.children);
    };
    const submit = (item, selected, custom) => new Promise((resolve) => {
      model.actions.answer(item, selected, custom, resolve);
    });
    // 客户端展示键映射（设计 §4.3/需求 5.7.7）：服务端拒绝键 ask.rejectSingleBoth
    // 在面板侧用单选多选句（ask.rejectSingleMultiple）表达——两套键语义一致、
    // 展示键收拢为四句。
    const uiKeyOf = (reasonKey) => (reasonKey === 'ask.rejectSingleBoth'
      ? 'ask.rejectSingleMultiple' : reasonKey);
    try {
      await flush();
      const item = model.store.getSnapshot().items[0];
      const cases = [
        ['ask.rejectUnknownOption', ['不存在的选项'], undefined],
        ['ask.rejectUnknownOption', [9], undefined],
        ['ask.rejectSingleMultiple', [0, 1], undefined],
        ['ask.rejectBlankCustom', [], '  '],
        ['ask.rejectSingleBoth', [0], '补充'],
        ['ask.rejectNothing', [], undefined]
      ];
      for (const [reasonKey, selected, custom] of cases) {
        assert.equal(await submit(item, selected, custom), false);
        assert.equal(receipt.error.code, 'async-tools/answer-rejected');
        assert.equal(receipt.error.details.reasonKey, reasonKey);
        assert.equal(receipt.error.message, t(agentLang, 'ask.answerRejectedError', { reason: t(agentLang, reasonKey) }),
          '同一回执的模型侧错误文案仍由 agentLang 管理');
        assert.equal(model.store.getSnapshot().answerRejectReasonKey, reasonKey);
        assert.equal(model.store.getSnapshot().answerRejectReason, receipt.error.message, '原串同时保留');
        assert.equal(banner(), product.DICTIONARIES[uiLang]['ask.answerRejected'] + ' '
          + product.DICTIONARIES[uiLang][uiKeyOf(reasonKey)],
          '横幅＝本包界面词典的未提交句＋拒绝原因句（展示键四句，需求 5.7.7）');
        assert.ok(!banner().includes(t(agentLang, reasonKey)), '界面不混入另一语言的原因句');
      }
      assert.equal(registry.stateItems().items.length, 1, '所有拒绝均不记已答');
      assert.equal(await submit(item, [0], undefined), true, '正常作答仍成功');
      assert.deepEqual((await pending).answers[0].selected, ['选项一']);
      assert.equal(model.store.getSnapshot().answerRejectReason, null);
      assert.equal(model.store.getSnapshot().answerRejectReasonKey, null, '成功清除原因键');
      assert.equal(banner(), undefined, '成功清除拒绝横幅');
    } finally {
      model.dispose();
      registry.disposeAll();
    }
  });
}

test('ASK-UI-REJECTION-LANG：无键或未知键保留原串，忽略拒绝不沿用旧原因键', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
  const item = { batchId: 'b', questionId: 'q', sessionId: 's', question: 'q', options: [] };
  let result = { ok: false, error: { code: 'async-tools/answer-rejected', message: 'unchanged diagnostic', details: {} } };
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, uiLang: 'zh' }, user: {} }),
    subscribe: () => () => {}
  };
  const model = product.createAskModel({ configForms: { get: () => scope } }, {
    state: async () => ({ ok: true, value: { serverNow: 0, items: [item] } }),
    answer: async () => result,
    ignore: async () => result
  });
  const banner = () => {
    const tree = react.render(() => product.AskPanel({ ask: model, sessionId: 's' }));
    let hit;
    (function walk(node) {
      if (hit !== undefined || node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node?.props?.className === 'ats-ask-failed' && hit === undefined) hit = node;
      if (node?.props?.children) walk(node.props.children);
      if (node?.children) walk(node.children);
    })(tree);
    return String(hit?.children ?? '');
  };
  const submit = () => new Promise((resolve) => model.actions.answer(item, [], undefined, resolve));
  try {
    await flush();
    await submit();
    assert.equal(banner(), product.DICTIONARIES.zh['ask.answerRejected'] + ' unchanged diagnostic');
    result.error.details.reasonKey = 'ask.futureReason';
    await submit();
    assert.equal(banner(), product.DICTIONARIES.zh['ask.answerRejected'] + ' unchanged diagnostic');
    result.error.details.reasonKey = 'ask.rejectNothing';
    await submit();
    assert.ok(banner().includes(product.DICTIONARIES.zh['ask.rejectNothing']));
    result = { ok: false, error: { code: 'async-tools/answer-rejected', message: 'ignore diagnostic' } };
    await new Promise((resolve) => model.actions.ignore(item, resolve));
    assert.equal(model.store.getSnapshot().answerRejectReasonKey, null);
    assert.equal(banner(), product.DICTIONARIES.zh['ask.answerRejected'] + ' ignore diagnostic');
  } finally {
    model.dispose();
  }
});

// ---------------------------------------------------------------------------
// 手势组合位（ASK-COMPOSITION-GESTURE，需求 §4.2.4 组合期行）：组合期按下提交按
// 钮 → 按下使输入框失焦 → blur 复位当前组合位、按钮重新可用 → 同一手势抬起才派
// 发 click——该 click 必须被当场拒绝（手势开始时的组合状态决定该次拒绝，blur/end
// 不让同一手势获准），草稿与已选项保留、不排队补发。残余清理：被中断的手势（按
// 下后拖离、无 click）经 document 级 pointerup/pointercancel 捕获监听＋宏任务清
// 位，不残留影响键盘 Enter 提交；键盘路径的 click（无指针按下）不查手势位。
// ---------------------------------------------------------------------------

test('J54：手势组合位——组合中开始的提交手势迟到 click 被拒；中断手势清位后键盘提交不受残留影响', async () => {
  const react = makeMiniReact();
  // 假 window 的宏任务队列：清位定时器进 Map、由测试按序放行——钉住「清位必须排
  // 在 click 之后」的次序（pointerup 已到、定时器未跑时的 click 仍被拒）。
  const pendingTimers = new Map();
  let timerSeq = 0;
  const product = await loadClientProduct(react, {
    setInterval: () => 0, clearInterval: () => {},
    setTimeout: (fn) => { timerSeq += 1; pendingTimers.set(timerSeq, fn); return timerSeq; },
    clearTimeout: (id) => { pendingTimers.delete(id); }
  });
  // 假 document（裸 `document` 经 globalThis 动态解析，v3 用例同款）：捕获 AskItem
  // 挂的 document 级 pointerup/pointercancel 捕获监听。
  const docListeners = [];
  globalThis.document = {
    addEventListener: (event, fn, opts) => { docListeners.push({ event, fn, opts }); },
    removeEventListener: () => {},
    getElementById: () => null,
    createElement: () => ({ textContent: '' }),
    head: { appendChild() {} }
  };
  try {
    const t = (key) => key;
    const submitted = [];
    const ask = {
      actions: {
        answer(item, selected, custom, onDone) {
          submitted.push({ selected, custom });
          if (typeof onDone === 'function') onDone(true);
        },
        ignore() {}, dismissLost() {}
      },
      store: null
    };
    const base = { batchId: 'b', sessionId: 's', question: 'q', receivedAt: 0,
      expiresAt: Date.now() + 60000, phase: 'open' };
    const opts = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-opts').children;
    const customInput = () => opts()[opts().length - 1].children[1];
    const row = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-row');
    const submitBtn = () => row().children[0];
    const pointerUp = (event) => {
      for (const entry of docListeners.filter((l) => l.event === 'pointerup')) entry.fn(event);
    };
    const runTimeouts = () => {
      const fns = [...pendingTimers.values()];
      pendingTimers.clear();
      for (const fn of fns) fn();
    };

    // ── 1. 组合中按下提交按钮 → blur → compositionend → click：被拒，草稿与选择保留 ──
    const gesture = { ...base, questionId: 'q1', multiSelect: true, options: [{ label: 'a' }] };
    react.render(() => product.AskItem({ item: gesture, t, ask, serverNow: 0, fetchedAt: 0 }));
    // 挂载即注册 document 级捕获监听（中断手势的清位通道）。
    assert.ok(docListeners.some((l) => l.event === 'pointerup' && l.opts === true),
      'document 级 pointerup 捕获监听在挂载时注册（capture）');
    assert.ok(docListeners.some((l) => l.event === 'pointercancel' && l.opts === true),
      'pointercancel 捕获监听同注册（手势被取消也走清位）');
    opts()[0].props.onClick();                                      // 预设 a 已选
    customInput().props.onChange({ target: { value: '组合草稿' } }); // 多选：自定义与预设并存
    assert.equal(submitBtn().props.disabled, false, '前置：有效答案可提交');
    customInput().props.onCompositionStart();                       // 组合中
    submitBtn().props.onPointerDown();                              // 手势开始：抄录组合位（组合中）
    customInput().props.onBlur();                                   // 按下使输入框失焦：当前组合位复位
    customInput().props.onCompositionEnd();                         // 组合随后正式结束
    assert.equal(submitBtn().props.disabled, false, 'blur/end 后按钮按有效性重新可用（同一手势仍不得获准）');
    submitBtn().props.onClick();                                    // 同一手势抬起的 click
    assert.equal(submitted.length, 0, '组合中开始的手势：迟到 click 被当场拒绝，不排队补发');
    assert.equal(customInput().props.value, '组合草稿', '被拒后草稿保留');
    assert.equal(opts()[0].props['aria-checked'], 'true', '被拒后预设选择保留');
    assert.equal(submitBtn().props.disabled, false, '被拒后仍处可提交态（等待新的明确操作）');
    // 新手势（pointerdown 时非组合）→ click 正常提交。
    pointerUp();                                                    // 上一手势结束
    runTimeouts();
    submitBtn().props.onPointerDown();                              // 新手势：非组合中开始
    submitBtn().props.onClick();
    assert.equal(submitted.length, 1, '新手势（非组合中开始）的 click 正常提交');
    assert.deepEqual(submitted[0], { selected: [0], custom: '组合草稿' },
      '载荷＝被拒手势保留下的草稿与选择（新的明确操作才可提交）');

    // ── 2. 键盘路径：无指针按下时的 click（模拟 Enter 激活按钮）不受手势位影响 ──
    const keyboard = { ...base, questionId: 'q2', multiSelect: false, options: [{ label: 'a' }] };
    react.render(() => product.AskItem({ item: keyboard, t, ask, serverNow: 0, fetchedAt: 0 }));
    customInput().props.onChange({ target: { value: '键盘提交' } });
    customInput().props.onCompositionStart();
    customInput().props.onCompositionEnd();                         // 组合结束，全程无 pointerdown
    submitBtn().props.onClick();
    assert.equal(submitted.length, 2, '无指针手势的 click 不查手势位（实现若把「无手势记录」当拒绝形态，这里必红）');

    // ── 3. 被中断手势：pointerdown（组合中）→ 拖离无 click → 宏任务清位后键盘 click 可提交 ──
    const interrupted = { ...base, questionId: 'q3', multiSelect: false, options: [{ label: 'a' }] };
    react.render(() => product.AskItem({ item: interrupted, t, ask, serverNow: 0, fetchedAt: 0 }));
    customInput().props.onChange({ target: { value: '拖离草稿' } });
    customInput().props.onCompositionStart();
    submitBtn().props.onPointerDown();                              // 组合中按下
    customInput().props.onBlur();                                   // 按下即失焦（拖离不改这一步）
    pointerUp();                                                    // 拖离后抬起：无 click
    // 次序探针：click 在 pointerup 之后同步派发、清位定时器尚未运行——同一手势的
    // click 仍被拒（清位若提前到该手势 click 之前，这里必红）。
    submitBtn().props.onClick();
    assert.equal(submitted.length, 2, 'pointerup 已到、清位未跑：手势位在场，click 仍被拒');
    runTimeouts();                                                  // 宏任务清位
    submitBtn().props.onClick();                                    // 键盘 Enter 激活（无新手势）
    assert.equal(submitted.length, 3, '中断手势清位后：键盘 click 不被残留手势位挡住');
    assert.deepEqual(submitted[2], { selected: [], custom: '拖离草稿' }, '清位后的键盘提交照常送出草稿原文');

    // ── 3b. 多指针续判：组合手势仍按住时，另一指针的抬起不得清位 ──
    //   攻击形状：指针 7 组合中按下提交（位＝true）→ 他指针 9 抬起（若清位不限
    //   pointerId，位被误清）→ 指针 7 的组合已被失焦结束 → 指针 7 抬起派发
    //   click——修复后该 click 仍被拒；只有指针 7 自己的结束才清位。
    const multiPointer = { ...base, questionId: 'q4', multiSelect: true, options: [{ label: 'a' }] };
    react.render(() => product.AskItem({ item: multiPointer, t, ask, serverNow: 0, fetchedAt: 0 }));
    opts()[0].props.onClick();
    customInput().props.onChange({ target: { value: '两指草稿' } });
    customInput().props.onCompositionStart();
    submitBtn().props.onPointerDown({ pointerId: 7 });                // 组合手势：指针 7 按下
    customInput().props.onBlur();                                     // 失焦结束组合
    pointerUp({ pointerId: 9 });                                      // 他指针抬起：不得清位
    runTimeouts();
    submitBtn().props.onClick();                                      // 指针 7 抬起派发的 click
    assert.equal(submitted.filter((s) => s.custom === '两指草稿').length, 0,
      '他指针的 pointerup 不清仍按住的手势位——组合中开始的 click 仍被拒');
    pointerUp({ pointerId: 7 });                                      // 同一指针结束：清位
    runTimeouts();
    submitBtn().props.onClick();                                      // 清位后的键盘/新动作提交
    assert.equal(submitted.filter((s) => s.custom === '两指草稿').length, 1,
      '同一指针的 pointerup 清位后：后续提交恢复正常');

    // 泄漏看守（源级）：卸载清理必须成对摘除两类监听并撤销未触发的清位定时器。
    const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
    assert.match(source, /removeEventListener\("pointerup"/, '卸载清理摘除 pointerup 监听');
    assert.match(source, /removeEventListener\("pointercancel"/, '卸载清理摘除 pointercancel 监听');
    assert.match(source, /clearTimeout\(gestureClearTimerRef\.current\)/, '卸载清理撤销未触发的清位定时器');
  } finally {
    delete globalThis.document;
  }
});

// ── 待答面板 fiber 生命周期（SOL-REQ-02）───────────────────────────────────
//
// 面板接线住在 configForms.whileServed 条件内：`ctx.inject` 同步返回 fiber
// 本体（可能为 undefined 或 {dispose, catch} 形态）。现行不变量：句柄保存，
// 停用时 dispose 一次；注入回调可重入（服务实现变化），重入先释放上一套
// 面板接线（ask 模型轮询／设置订阅／uiSession 域／composer 槽注册）再装新
// 套；停用后回调才跑（迟到激活）时，新建的接线立即回收。句柄丢弃或覆盖旧
// inner 会让每次启用向宿主多挂一份接线、旧 ask 模型的轮询与槽注册各自滞留
//（需求 7.2 生命周期释放）。
test('J55：待答面板 fiber 生命周期——句柄停用时 dispose；回调重入先释放旧接线；迟到激活立即回收（SOL-REQ-02）', async () => {
  const react = makeMiniReact();
  const armed = [];   // window.setInterval 武装记录（每套接线一个 ask 模型轮询）
  const cleared = []; // window.clearInterval 撤销记录
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { armed.push(ms); return armed.length; },
    clearInterval: (id) => { cleared.push(id); }
  });
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    mutate: async () => true
  };
  // whileServed 受控开合：serve／unserved 对每个已注册块重跑 setup／停用清理
  //（宿主行重新服务／停止服务同名空间的语义）。
  let served = true;
  const servedBlocks = [];
  const serve = () => { served = true; for (const block of servedBlocks) block.run(); };
  const unserved = () => { served = false; for (const block of servedBlocks) block.stop(); };
  // 槽注册记录表：按 `${name}/${id ?? key}` 追踪在册条数（每套接线＝dock entry 一条；
  // list 槽以 id 为身份、keyed 槽仍以 key）。
  const composerKey = `conversation.input.dock/${product.PACKAGE_NAME}`;
  const liveRegs = new Map();
  const regLog = [];
  const slots = {
    inject: (slot, factory) => { const off = factory(); return () => off?.(); },
    register: (meta) => {
      const key = `${meta.name}/${meta.id ?? meta.key}`;
      liveRegs.set(key, (liveRegs.get(key) ?? 0) + 1);
      regLog.push(`wired:${key}`);
      return () => { liveRegs.set(key, (liveRegs.get(key) ?? 0) - 1); regLog.push(`unwired:${key}`); };
    }
  };
  // uiSession 域注册记录（每套接线一枚 publish 句柄）。
  const domains = [];
  const uiSession = {
    registerPendingInteraction: () => {
      domains.push(1);
      return () => () => {};
    }
  };
  // fiber 形态的受控 inject：返回 {dispose, catch} 句柄（计数可断言），注入
  // 回调由测试手动激活／重入（不随 inject 自动跑），mount 时序同样受控。
  const askNsList = `remote.${product.ASK_NAMESPACE}`;
  const askInjects = []; // 每次 ask 命名空间 inject 的 {callback, fiber}
  let resolveMount;
  const mountP = new Promise((r) => { resolveMount = r; });
  const ctx = {
    configForms: {
      get: () => scope,
      whileServed: (entries, fn) => {
        let off = null;
        const block = {
          run: () => { if (off === null) off = fn(); },
          stop: () => { if (off !== null) { off(); off = null; } }
        };
        servedBlocks.push(block);
        if (served) block.run();
        return block.stop;
      }
    },
    slots,
    uiSession,
    inject: (list, callback) => {
      const fiber = {
        disposed: 0,
        dispose() { this.disposed += 1; },
        catch(cb) { this.catchFn = cb; }
      };
      if (Array.isArray(list) && list.join(',') === askNsList) askInjects.push({ callback, fiber });
      return fiber;
    },
    locale: { register: () => () => {} },
    remote: { $mount: () => mountP, $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
  const askRemoteNs = { state: () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [] } }) };
  const presetNs = { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
  const scopeOf = () => ({ remote: { [product.ASK_NAMESPACE]: askRemoteNs, agentPresets: presetNs } });
  const liveComposer = () => liveRegs.get(composerKey) ?? 0;
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

  try {
    product.apply(ctx);
    resolveMount(() => {});
    await flush();
    // ① 启用：mount 生效后 ask 命名空间 inject 恰一次；回调激活装一套面板接线
    //    （域注册 + composer entry + 模型轮询）。
    assert.equal(askInjects.length, 1, '① 启用：ask 命名空间 inject 恰一次');
    askInjects[0].callback(scopeOf());
    assert.equal(liveComposer(), 1, '① 回调激活：composer entry 注册在册');
    assert.equal(domains.length, 1, '① uiSession 域注册一枚（publish 句柄）');
    assert.equal(armed.length, 1, '① ask 模型轮询间隔武装（一套）');

    // ② 回调重入（服务实现变化：fiber 重跑回调）：先释放上一套接线再装新套。
    askInjects[0].callback(scopeOf());
    assert.equal(liveComposer(), 1, '② 重入后在册仍一套（修前：旧 inner 被 overwrite、两套并存＝2＝红）');
    assert.equal(domains.length, 2, '② 重入注册新域句柄（旧句柄随旧接线释放）');
    assert.equal(armed.length, 2, '② 新 ask 模型武装自己的轮询');
    assert.equal(cleared.length, 1, '② 旧 ask 模型的轮询被撤销（修前：滞留＝红）');
    assert.deepEqual(regLog.slice(-2),
      [`unwired:${composerKey}`, `wired:${composerKey}`],
      '② 旧面板接线先摘除、新接线后装（释放先于装配）');

    // ③ 停用→再启用：停用时 fiber 句柄 dispose 恰一次；再启用 inject 第二次。
    unserved();
    assert.equal(liveComposer(), 0, '③ 停用清 composer 注册');
    assert.equal(cleared.length, 2, '③ 停用撤销轮询');
    assert.equal(askInjects[0].fiber.disposed, 1,
      '③ 首个 fiber 在首次停用时 dispose 恰一次（修前：句柄丢弃＝0＝红）');
    assert.equal(askInjects.length, 1, '③ 停用不发新 inject');
    serve();
    await flush();
    assert.equal(askInjects.length, 2, '③ 再启用：inject 第二次（累计恰两次）');
    askInjects[1].callback(scopeOf());
    assert.equal(liveComposer(), 1, '③ 再启用后一套新接线在册');
    assert.equal(armed.length, 3, '③ 新模型武装');

    // ④ 迟到激活：停用后回调才跑 → 新建的接线立即回收，不留无人引用的活模型。
    unserved(); // wiring③ 拆除、fiber② dispose
    serve();
    await flush(); // inject③（cancelled=false），回调未激活
    assert.equal(askInjects.length, 3, '④ 第三次启用：inject 第三次');
    unserved(); // 停用先于回调：cancelled=true、fiber③ dispose、inner 尚空
    assert.equal(askInjects[2].fiber.disposed, 1, '④ 停用 dispose fiber③');
    askInjects[2].callback(scopeOf()); // 迟到激活
    assert.equal(liveComposer(), 0, '④ 迟到激活的接线立即回收（修前：滞留在册＝1＝红）');
    assert.equal(armed.length, 4, '④ 迟到激活仍创建了新模型（随后即回收）');
    assert.equal(cleared.length, 4, '④ 新模型立即 dispose（撤销自己的轮询）');
  } finally {
    unserved();
  }
});

// ── 面板接线抛错路径（SOL-REQ-02 补锚）─────────────────────────────────────
//
// wireAskPanel 装配的原子性与诊断可见性：uiSession 域注册抛错时先 dispose
// 已建的 ask 模型再上抛（「不留半套」对「模型在、域全无」的形态同样成立，
// 需求 7.2）；composer 链槽缺席（slots.inject 抛错）按设计 §4.3 不炸整卡——
// 记装配不可用旗标并打诊断行，模型保留轮询（域载体仍发布，待答状态点在）。

test('J56：面板接线半套不留——uiSession 域注册抛错时 ask 模型先行释放再上抛；dock 槽缺席降级不炸（SOL-REQ-02 补锚）', async () => {
  const react = makeMiniReact();
  const errors = [];
  const armed = [];
  const cleared = [];
  const product = await loadClientProduct(react, {
    console: { error: (...args) => { errors.push(args); } },
    setInterval: (fn, ms) => { armed.push(ms); return armed.length; },
    clearInterval: (id) => { cleared.push(id); }
  });
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  let served = true;
  const servedBlocks = [];
  const serve = () => { served = true; for (const block of servedBlocks) block.run(); };
  const unserved = () => { served = false; for (const block of servedBlocks) block.stop(); };
  const liveRegs = new Map();
  const regLog = [];
  const slotInjects = [];
  let composerThrows = false; // dock 槽注入按需抛错（受控故障注入）
  let domainThrows = false;   // uiSession 域注册按需抛错（受控故障注入）
  const slots = {
    inject: (slot, factory) => {
      slotInjects.push(slot);
      if (slot === 'conversation.input.dock' && composerThrows) {
        throw new Error('J56 dock slot refused');
      }
      const off = factory();
      return () => off?.();
    },
    register: (meta) => {
      const key = `${meta.name}/${meta.id ?? meta.key}`;
      liveRegs.set(key, (liveRegs.get(key) ?? 0) + 1);
      regLog.push(`wired:${key}`);
      return () => { liveRegs.set(key, (liveRegs.get(key) ?? 0) - 1); regLog.push(`unwired:${key}`); };
    }
  };
  const domains = [];
  const uiSession = {
    registerPendingInteraction: () => {
      if (domainThrows) throw new Error('J56 domain refused');
      domains.push(1);
      return () => () => {};
    }
  };
  const askNsList = `remote.${product.ASK_NAMESPACE}`;
  const askInjects = [];
  let resolveMount;
  const mountP = new Promise((r) => { resolveMount = r; });
  const ctx = {
    configForms: {
      get: () => scope,
      whileServed: (entries, fn) => {
        let off = null;
        const block = {
          run: () => { if (off === null) off = fn(); },
          stop: () => { if (off !== null) { off(); off = null; } }
        };
        servedBlocks.push(block);
        if (served) block.run();
        return block.stop;
      }
    },
    slots,
    uiSession,
    inject: (list, callback) => {
      const fiber = { disposed: 0, dispose() { this.disposed += 1; }, catch(cb) { this.catchFn = cb; } };
      if (Array.isArray(list) && list.join(',') === askNsList) askInjects.push({ callback, fiber });
      return fiber;
    },
    locale: { register: () => () => {} },
    remote: { $mount: () => mountP, $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
  const askRemoteNs = { state: () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [] } }) };
  const presetNs = { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
  const scopeOf = () => ({ remote: { [product.ASK_NAMESPACE]: askRemoteNs, agentPresets: presetNs } });
  const composerKey = `conversation.input.dock/${product.PACKAGE_NAME}`;
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

  try {
    product.apply(ctx);
    resolveMount(() => {});
    await flush();
    assert.equal(askInjects.length, 1, '前置：ask 命名空间 inject 在场');
    // ① uiSession 域注册抛错：ask 模型已建（订阅＋轮询）无人收拾——先 dispose
    //    再上抛；零槽装上（composer 槽不被尝试）。
    domainThrows = true;
    assert.throws(() => askInjects[0].callback(scopeOf()),
      /J56 domain refused/,
      '域注册抛错原样上抛（不吞）');
    assert.deepEqual(slotInjects, ['plugins.bundle.config'], '① 只尝试过设置卡槽（composer 未达）');
    assert.equal(regLog.filter((e) => e === `wired:${composerKey}`).length, 0,
      '① 零 dock entry 装上');
    assert.equal(armed.length, 1, '① ask 模型确实建过（轮询武装过一次）');
    assert.equal(cleared.length, 1, '① ask 模型随回滚 dispose（修前：活模型滞留＝红）');
    // ② dock 槽缺席（宿主无该槽——如替换输入栏的宿主版本）：按设计 §4.3 不上抛
    //    ——记装配不可用旗标＋诊断行，模型保留轮询（域载体仍发布）。
    domainThrows = false;
    composerThrows = true;
    askInjects[0].callback(scopeOf());
    const slotErrors = errors.filter((args) => String(args[0]).includes('ask input dock slot unavailable'));
    assert.equal(slotErrors.length, 1, '② 槽缺席打「input dock slot unavailable」诊断行（不静默）');
    assert.equal(slotErrors[0]?.[1]?.message, 'J56 dock slot refused', '② 诊断行携带原始异常');
    assert.equal(domains.length, 1, '② 域注册在场（载体仍发布——待答状态点保留）');
    assert.equal(armed.length, 2, '② 第二次装配又建过 ask 模型');
    // 停用收尾：inner 装上（域+模型），fiber 句柄照常 dispose；模型活到停用。
    unserved();
    assert.equal(cleared.length, 2, '② 该模型随后停用被 dispose（活到停用，不半途泄）');
    assert.equal(askInjects[0].fiber.disposed, 1, '停用时 fiber 句柄照常 dispose');
  } finally {
    unserved();
  }
});

test('J57：面板接线同步抛错可见——ctx.inject 同步抛错走单链 catch 打印 wiring failed，停用不炸（SOL-REQ-02 补锚）', async () => {
  const react = makeMiniReact();
  const errors = []; // window.console.error 捕获
  const armed = [];
  const product = await loadClientProduct(react, {
    console: { error: (...args) => { errors.push(args); } },
    setInterval: (fn, ms) => { armed.push(ms); return armed.length; },
    clearInterval: () => {}
  });
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  let served = true;
  const servedBlocks = [];
  const serve = () => { served = true; for (const block of servedBlocks) block.run(); };
  const unserved = () => { served = false; for (const block of servedBlocks) block.stop(); };
  const liveRegs = new Map();
  const slots = {
    inject: (slot, factory) => { const off = factory(); return () => off?.(); },
    register: (meta) => {
      const key = `${meta.name}/${meta.id ?? meta.key}`;
      liveRegs.set(key, (liveRegs.get(key) ?? 0) + 1);
      return () => { liveRegs.set(key, (liveRegs.get(key) ?? 0) - 1); };
    }
  };
  const domains = [];
  const uiSession = {
    registerPendingInteraction: () => { domains.push(1); return () => () => {}; }
  };
  const askNsList = `remote.${product.ASK_NAMESPACE}`;
  const askInjects = [];
  let resolveMount;
  const mountP = new Promise((r) => { resolveMount = r; });
  const ctx = {
    configForms: {
      get: () => scope,
      whileServed: (entries, fn) => {
        let off = null;
        const block = {
          run: () => { if (off === null) off = fn(); },
          stop: () => { if (off !== null) { off(); off = null; } }
        };
        servedBlocks.push(block);
        if (served) block.run();
        return block.stop;
      }
    },
    slots,
    uiSession,
    // ask 命名空间注入同步抛错（受控故障注入）：外层单链 .catch 应承接
    // onFulfilled 内的同步抛错并打印诊断行。
    inject: (list, callback) => {
      if (Array.isArray(list) && list.join(',') === askNsList) {
        throw new Error('J57 inject refused');
      }
      return { dispose() {}, catch() {} };
    },
    locale: { register: () => () => {} },
    remote: { $mount: () => mountP, $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
  const flushDeep = async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve(); // mount→onFulfilled 抛错→catch 打印
  };

  try {
    product.apply(ctx);
    resolveMount(() => {});
    await flushDeep();
    const wiringErrors = errors.filter((args) => String(args[0]).includes('ask panel wiring failed'));
    assert.equal(wiringErrors.length, 1,
      '同步抛错经单链 catch 打印 wiring failed（修前：双参 then 不承接、诊断行缺席＝红）');
    assert.equal(wiringErrors[0]?.[1]?.message, 'J57 inject refused', '诊断行携带原始异常');
    assert.equal(askInjects.length, 0, '注入未成立（fiber 未取得）');
    assert.equal(liveRegs.get(`conversation.input.dock/${product.PACKAGE_NAME}`) ?? 0, 0, '无面板装上');
    assert.equal(domains.length, 0, '无域注册');
    assert.equal(armed.length, 0, '无 ask 模型武装');
    // 停用不炸：inner/fiber 均空、异常已被 catch 消化。
    unserved();
    assert.equal(errors.length, wiringErrors.length, '停用不产生新诊断');
  } finally {
    unserved();
  }
});


// ── 探针守卫静态锚（DOC-06：全退出路径统一清理运行目录）─────────────────────
//
// verify/probe-recovery-identity.mjs 的三处守卫以源码静态核对钉住（切片风格
// 同 test/live-probe-teardown.test.mjs：读源断言，不执行探针顶层语句）：
// pack spawnSync 判空走 die 先于首处 stdout.match（spawn 层失败时 stdout 缺失，
// 直接 match 会 TypeError 绕过一切收尾）；认证首跳 try/catch 承接（主 try 之外
// 裸抛同样绕过收尾）；进程级 uncaughtException／unhandledRejection 统一转 die
// 清运行目录。
test('J58：探针守卫静态锚——pack 判空先于首处 stdout.match、认证首跳承接走 die、进程级异常统一 die、承接先于建目录、退出码含清理档、cleanup 三段结构化、运行期错误身份判别（DOC-03-N1/DOC-06）', () => {
  const source = readFileSync(resolve(ROOT, 'verify/probe-recovery-identity.mjs'), 'utf8');
  // ① pack spawnSync 判空守卫：在场，且先于首处 packRun.stdout.match。
  const guardPos = source.indexOf('packRun.error !== undefined');
  const matchPos = source.indexOf('packRun.stdout.match(');
  assert.notEqual(guardPos, -1, 'pack 判空守卫在场（修前：缺失＝stdout 缺失时 TypeError 绕过收尾＝红）');
  assert.notEqual(matchPos, -1, 'pack stdout.match 判定在场');
  assert.ok(guardPos < matchPos, '判空守卫先于首处 stdout.match');
  assert.ok(source.indexOf('die(2', guardPos) < matchPos, '判空守卫走 die（统一清理运行目录）');
  // ② 认证首跳 try/catch 承接：首跳判定在 try 内、catch 走 die。
  const catchPos = source.indexOf('catch (authError)');
  assert.notEqual(catchPos, -1, '认证首跳承接 catch 在场（修前：裸抛绕过收尾＝红）');
  assert.ok(source.indexOf('authCookieFromFirstHop', catchPos - 600) !== -1
    && source.indexOf('authCookieFromFirstHop', catchPos - 600) < catchPos,
    '首跳判定在 try 内（承接覆盖 fetch 与判定两段）');
  assert.ok(source.indexOf('die(2', catchPos) < catchPos + 300, '首跳失败走 die');
  // ③ 进程级异常守卫：未捕获异常／未处理拒绝统一转 die 清运行目录。
  assert.match(source, /process\.on\('uncaughtException',\s*\(err\) => \{ die\(/,
    'uncaughtException 守卫走 die（修前：默认路径泄漏运行目录＝红）');
  assert.match(source, /process\.on\('unhandledRejection',\s*\(err\) => \{ die\(/,
    'unhandledRejection 守卫走 die');
  // ④ 进程级异常承接先于运行目录创建：不留「目录已建、承接未挂」的窗口
  //（mkdirSync(RUN_DIR) 之前装置段任何未捕获异常都已有承接接管）。
  const uncaughtPos = source.indexOf("process.on('uncaughtException'");
  const runDirPos = source.indexOf('mkdirSync(RUN_DIR');
  assert.ok(uncaughtPos !== -1 && runDirPos !== -1 && uncaughtPos < runDirPos,
    '④ 承接注册先于 mkdirSync(RUN_DIR)（修前：承接后挂＝目录已建无承接的窗口＝红）');
  // ⑤ 主 try 的 catch 置 aborted、finally 按档收束：装置故障（aborted 或清理
  // 未证实）以退出码 2 与核心判据失败（退出码 1）区分——空 verdicts 不得读成
  // 全过，核心全 PASS 而清理未证实不得退出 0（DOC-06-RESULT）。
  const abortedDeclPos = source.indexOf('let aborted = false');
  const abortedSetPos = source.indexOf('aborted = true');
  const finallyPos = source.indexOf('} finally {');
  assert.ok(abortedDeclPos !== -1 && abortedSetPos !== -1 && abortedDeclPos < abortedSetPos,
    '⑤ aborted 初值先于 catch 置位');
  assert.ok(finallyPos !== -1 && abortedSetPos < finallyPos,
    '⑤ catch 置位在主 try 段内（finally 之前）');
  assert.ok(source.includes('process.exit(aborted ? 2 : (failed > 0 ? 1 : (cleanupResult.ok ? 0 : 2)))'),
    '⑤ finally 按 aborted／failed／cleanupResult 四档收束退出码（修前：核心全过而清理失败仍退出 0＝红）');
  // ⑥ cleanup 三段结构化（DOC-06）：终止（taskkill 回执＋ESRCH 结束复核）→
  // 归属（pid＋探针名双身份）→删除（删除后存在性核对）；任一段未证实即留
  // 现场交接 pid／目录；rmSync 包 try（Windows 文件锁 EBUSY/EPERM 只留现场）
  // ——cleanup 自身永不抛（承接路径里再抛会把 Node 打成 fatal）。「已清除」
  // 只在核实后出现（reportCleanup），失败交接目录路径与进程标识。
  const cleanupStart = source.indexOf('const cleanup');
  const dieStart = source.indexOf('const die', cleanupStart);
  assert.ok(cleanupStart !== -1 && dieStart !== -1, '⑥ cleanup 函数在场');
  const cleanupBody = source.slice(cleanupStart, dieStart);
  assert.ok(cleanupBody.indexOf('try') !== -1 && cleanupBody.indexOf('try') < cleanupBody.indexOf('rmSync(RUN_DIR'),
    '⑥ rmSync 包 try（修前：裸抛把承接路径打成 fatal＝红）');
  assert.ok(cleanupBody.includes('ESRCH'),
    '⑥ 终止段带进程结束复核（ESRCH＝不存在的可证信号；修前：只凭 taskkill 状态 0＝红）');
  assert.ok(cleanupBody.includes("owned.probe !== 'probe-recovery-identity'"),
    '⑥ 归属段核 pid＋探针名双身份（修前：只核 pid＝红）');
  assert.ok(cleanupBody.includes('!existsSync(RUN_DIR)'),
    '⑥ 删除段带删除后存在性核对（修前：rmSync 返回即当作已清除＝红）');
  assert.ok(source.indexOf('const reportCleanup') !== -1 && source.indexOf('已清除并核实') !== -1,
    '⑥ 「已清除」只在核实后出现（reportCleanup 报告实际结果）');
  // 运行期错误档位判定（DOC-03-N1）：按**阶段位点＋稳定 code**分类（设计 §8.3
  // 补丁边界条：启动期解析失败→装置 2，运行期暴露的解析失败→核心 FAIL 1 不升
  // 格；前提条：凭据不足致会话失败→装置 2），不再用 /patch|yaml|model.?rout/i
  // 词面匹配（transport dispatch failed 因含 patch 被误判核心 FAIL＝红），也
  // 不做 message 词面合取（词面路线可被「missing API key 不含 credential 词」
  //「401 响应解码错误带 SyntaxError 形态」穿透——与 dsh-llm HarnessError
  // 契约一致：route on code, never by parsing message）。行为锚：从探针源码提取
  // 判别函数注入「带阶段证据与稳定 code 的错误对象」断言档位——五条反例（均
  // 不得 core FAIL）与正例（启动段→2 由位点结构承担；运行期真实解析失败→1）
  // 都有行为断言，静态「新装置自证」不再单独成立。
  assert.ok(!/\/patch\|yaml\|model\.\?rout\/i/.test(source),
    '⑥ 运行期分类不再按词面 regex（修前：dispatch 含 patch 被误判＝红）');
  assert.ok(!source.includes('patchParseCoreFailure'),
    '⑥ message 词面合取判别（patchParseCoreFailure）已删（修前被 missing API key／401 解码两条反例穿透＝红）');
  const probeSource = readFileSync(resolve(ROOT, 'verify/probe-recovery-identity.mjs'), 'utf8');
  const fnStart = probeSource.indexOf('function classifySessionFailure');
  assert.notEqual(fnStart, -1, '⑥ 档位判定函数 classifySessionFailure 在场（DOC-03-N1 阶段＋code 结构判别）');
  const codesStart = probeSource.indexOf('const DEVICE_PRECONDITION_CODES');
  const fnClose = probeSource.indexOf('\n}', fnStart);
  const fnSource = probeSource.slice(codesStart, fnClose + 2);
  const { classifySessionFailure } = new Function(`${fnSource}\nreturn { classifySessionFailure };`)();
  // 反例五条（装置前提故障族——凭据无效／文件缺失／传输层失败／网关状态
  // 码，均为会话外环境故障：按 DOC-03-N1 判装置档、不得 core FAIL）：
  const deviceCases = [
    ['⑥ 带路径的凭据失败（公开 code INVALID_CREDENTIAL）→装置 2',
      Object.assign(new Error('model routing: provider credential unavailable (routing.example.yml)'), { code: 'INVALID_CREDENTIAL' })],
    ['⑥ 补丁文件读出失败（系统 errno ENOENT）→装置 2',
      Object.assign(new Error('ENOENT: no such file routing.example.yml'), { code: 'ENOENT' })],
    ['⑥ 带路径的传输失败（cause 链连接层 errno）→装置 2',
      (() => { const inner = new Error('connect failed'); inner.code = 'ECONNRESET';
        const outer = new Error('unrelated transport failure in route/routing.example.yml'); outer.cause = inner; return outer; })()],
    ['⑥ 缺 API key（HTTP 401 网关凭据层状态，message 无 credential 词）→装置 2',
      Object.assign(new Error('Invalid configuration in routing.example.yml: missing API key'), { status: 401 })],
    ['⑥ 401 响应解码错误（HTTP 401 状态＋SyntaxError 形态——非补丁解析）→装置 2',
      Object.assign(new SyntaxError('Unexpected token < in JSON response; HTTP 401 Unauthorized; model patch routing.example.yml'), { status: 401 })]
  ];
  for (const [label, sample] of deviceCases) {
    assert.equal(classifySessionFailure(sample), 'device', label);
  }
  // 正例：运行期真实解析失败（YAML 异常对象无稳定 code/status）与身份未知的
  // 运行期失败——一律 core FAIL 1（不升格装置、不靠词面归因）。样例 message 用
  // 相对路径（档位判定只认 code/status/cause——message 里写不写盘符不影响
  // 断言语义；交付范围零盘符字面量——机器坐标一律外部传入，见探针参数段）。
  assert.equal(classifySessionFailure(new Error('YAMLException: bad indentation of a mapping entry (routing.example.yml:3:1)')), 'core',
    '⑥ 运行期真实解析失败→核心 FAIL 1（不升格为装置故障）');
  assert.equal(classifySessionFailure(new Error('something broke mid-session')), 'core',
    '⑥ 身份未知的运行期失败如实按核心 FAIL 报错');
  // code 优先于 message 词面（HarnessError 契约）：稳定 code 在场即按 code 分档，
  // message 写什么（哪怕是纯解析词面）不参与判定。
  assert.equal(classifySessionFailure(Object.assign(new Error('YAMLException: bad indentation'), { code: 'INVALID_CREDENTIAL' })), 'device',
    '⑥ 按 code 不按词面：message 是解析形态而 code 是凭据类→装置档');
  assert.equal(classifySessionFailure(new Error('provider credential unavailable (routing.example.yml)')), 'core',
    '⑥ 无稳定信号不凭 message 猜凭据（词面含 credential 无 code→如实 core FAIL）');
  // 启动段（try 外位点）恒装置 2——静态结构锚：起实例与就绪等待都在主 try 之前
  // 且就绪失败走 die(2)（阶段即结构，不依赖错误文本）。
  const readyFailPos = source.indexOf('实例 120s 未就绪');
  const mainTryPos = source.indexOf('} catch (probeError)');
  assert.ok(readyFailPos !== -1 && mainTryPos !== -1 && readyFailPos < mainTryPos,
    '⑥ 启动段失败位点在主 try（会话段 catch）之外——启动期解析失败按位点归装置 2');
  // ⑦ 唯一收尾出口（L02）：运行目录创建之后的全部退出统一经 finalizeExit——
  // die 是其薄封装、finally 判级收尾只调用它、判级退出码表只在它内部出现恰一
  // 处；参数阶段（目录未建、无可清理）的退出保持直接 process.exit(2) 不经它。
  // 修前红：finalizeExit 缺席、判级退出码表散落 die/finally 两处。
  const finStart = source.indexOf('const finalizeExit');
  assert.notEqual(finStart, -1, '⑦ finalizeExit 在场（修前：收尾逻辑散落 die／finally 两处＝红）');
  assert.ok(source.includes('const die = (code, message) => { console.error(message); finalizeExit({ faultCode: code }); };'),
    '⑦ die 是 finalizeExit 的薄封装（fault 位点不再自带收尾逻辑）');
  assert.ok(/^[ \t]*finalizeExit\(\);[ \t]*$/m.test(source.slice(finallyPos)),
    '⑦ finally 判级收尾只调用 finalizeExit（证据落盘与退出码判定不再散落）');
  assert.equal((source.match(/process\.exit\(aborted \? 2/g) ?? []).length, 1,
    '⑦ 判级退出码表恰一处（finalizeExit 内——verify/README 退出码表与此同步）');
  assert.ok((source.slice(0, finStart).match(/process\.exit\(2\)/g) ?? []).length >= 5,
    '⑦ 参数阶段（目录未建）退出保持直接 process.exit(2)（不经收尾出口）');
  // ⑧ 标签独占锁＋原子写＋按本次构造（VERIFY-LABEL-EVIDENCE-01，静态结构锚；
  //    行为面由 J65 进程内自检承担）：锁在运行目录之前抢（写出口更早）、释放在
  //    证据写之后；三处证据写出口全走原子写；fault 分支不再读取合并旧记录。
  const lockAcquirePos = source.indexOf('acquireLockCore(LOCK_DIR');
  const runDirCreatePos = source.indexOf('mkdirSync(RUN_DIR)');
  assert.ok(lockAcquirePos !== -1 && runDirCreatePos !== -1 && lockAcquirePos < runDirCreatePos,
    '⑧ 标签锁先于运行目录创建（任何写出口之前取得独占权）');
  assert.ok((source.match(/releaseLabelLock\(\);/g) ?? []).length === 2,
    '⑧ 锁随证据原子写完成后释放（fault 与判级两分支各一次）');
  assert.equal((source.match(/writeEvidenceAtomic\(/g) ?? []).length, 4,
    '⑧ 三处证据写出口全走原子写（SKIP／fault／判级；第四处为本地封装定义）');
  assert.ok(source.includes('buildFaultRecord({'),
    '⑧ fault 记录经 buildFaultRecord 按本次构造（核心实现与自检共用）');
  assert.ok(!source.includes('...(prior ?? {}),'),
    '⑧ fault 分支不读取合并旧记录（修前：旧判据/skipped 随 fault 收条复活＝红）');
  assert.ok(source.includes('prior.at === skippedMarkedAt'),
    '⑧ SKIP 并入按落盘时刻戳核对归属（只并本进程写的 skipped，不并旧运行残留）');
});

// ── 探针证据纪律自检（VERIFY-LABEL-EVIDENCE-01，设计 §8.3「复跑对照」）────────
//
// 行为锚：进程内驱动与探针写出口同一实现的核心模块（受限沙箱禁 node→node
// spawn——EPERM；跨进程并发形态由 CLI `--self-check` 在非受限环境承担，探针
// 自身接线由 J58 ⑧ 静态锚钉住）。临时 --repo 内：①种入带旧判据＋skipped 的
// 同标签报告后走 fault 写出口，最终只保有本次记录；②锁被他人持有时抢锁失
// 败、在用报告字节不变、归属不符的锁不被误删、释放后复跑可取得锁；③原子写
// 无 .tmp 残留；①b 本进程 SKIP 标记按时刻戳归属并入。
test('J65：探针证据纪律自检——同标签 fault 只留本次记录、并发锁不覆盖在用报告、原子写无残留（VERIFY-LABEL-EVIDENCE-01）', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'reid-selfcheck-'));
  try {
    const { selfCheck } = await import('../verify/probe-recovery-identity-self-check.mjs');
    const { code, results } = selfCheck({ repo, label: 'sc1' });
    assert.equal(code, 0, `自检全过（FAIL 项：${results.filter((r) => !r.ok).map((r) => r.name).join('；')}）`);
    const passed = new Set(results.filter((r) => r.ok).map((r) => r.name));
    for (const expect of [
      '① fault 写出口先取得标签锁',
      '① fault 证据不含旧判据（verdicts 不复活）',
      '① fault 证据不含旧 skipped 标记',
      '① fault 收条与清理结果在场',
      '① 标签锁已随证据落盘释放',
      '①b 本进程 SKIP 标记并入 fault 记录',
      '①b 无本进程 SKIP 时不并入任何 skipped',
      '② 锁被占用时抢锁失败',
      '② 在用报告字节不变',
      '② 归属不符的锁不被误删',
      '② 释放锁后同标签复跑可取得锁',
      '③ 原子写无 .tmp 残留'
    ]) {
      assert.ok(passed.has(expect), `自检判据须在场且 PASS：${expect}`);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// ── 依赖撤下承接（设计 §4.3）：connection/reset → 探测 → 按结果分判 ─────────
//
// ask 命名空间的服务依赖撤下（宿主行停止服务）不产生明确事件——只有
// `connection/reset` 这类粗信号。承接是幂等三态：探测证实缺席才回收、探测
// 成功零动作（瞬态闪断自愈）、其余未决（下次重探）。装置＝J55 骨架＋
// `ctx.on` 捕获 connection/reset 监听＋`lastNs.state()` 探测回执由用例手工
// 编排（回执形态与时点全部受控——三态分判必须精确编排探测回执）。
test('J59：依赖撤下承接——reset 探测三态分判＋证实回收幂等＋恢复经既有装配路径重建（§4.3，修前红）', async () => {
  const react = makeMiniReact();
  const armed = [];
  const cleared = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { armed.push(ms); return armed.length; },
    clearInterval: (id) => { cleared.push(id); }
  });
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    mutate: async () => true
  };
  let served = true;
  const servedBlocks = [];
  const serve = () => { served = true; for (const block of servedBlocks) block.run(); };
  const unserved = () => { served = false; for (const block of servedBlocks) block.stop(); };
  const liveRegs = new Map();
  const slots = {
    inject: (slot, factory) => { const off = factory(); return () => off?.(); },
    register: (meta) => {
      const key = `${meta.name}/${meta.id ?? meta.key}`;
      liveRegs.set(key, (liveRegs.get(key) ?? 0) + 1);
      return () => { liveRegs.set(key, (liveRegs.get(key) ?? 0) - 1); };
    }
  };
  const uiSession = { registerPendingInteraction: () => () => () => {} };
  const askNsList = `remote.${product.ASK_NAMESPACE}`;
  const askInjects = [];
  let resolveMount;
  const mountP = new Promise((r) => { resolveMount = r; });
  // connection/reset 监听捕获（CL-INJECT 形态）：探测行为的驱动入口。
  const resetListeners = [];
  const ctx = {
    configForms: {
      get: () => scope,
      whileServed: (entries, fn) => {
        let off = null;
        const block = {
          run: () => { if (off === null) off = fn(); },
          stop: () => { if (off !== null) { off(); off = null; } }
        };
        servedBlocks.push(block);
        if (served) block.run();
        return block.stop;
      }
    },
    slots,
    uiSession,
    inject: (list, callback) => {
      const fiber = { disposed: 0, dispose() { this.disposed += 1; }, catch() {} };
      if (Array.isArray(list) && list.join(',') === askNsList) askInjects.push({ callback, fiber });
      return fiber;
    },
    locale: { register: () => () => {} },
    remote: { $mount: () => mountP, $on: () => () => {} },
    on: (event, fn) => { if (event === 'connection/reset') resetListeners.push(fn); return () => {}; },
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
  // lastNs.state() 手控：计数＋回执形态可切换（三态分判的编排点）。
  let stateCalls = 0;
  let stateResult = () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [] } });
  const askRemoteNs = { state: () => { stateCalls += 1; return stateResult(); } };
  const presetNs = { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
  const scopeOf = () => ({ remote: { [product.ASK_NAMESPACE]: askRemoteNs, agentPresets: presetNs } });
  const overlayKey = 'conversation.input.dock/dsh-async-tools';
  const liveAskRegs = () => liveRegs.get(overlayKey) ?? 0;
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
  const fireReset = async () => { for (const fn of [...resetListeners]) fn(); await flush(); };

  try {
    product.apply(ctx);
    resolveMount(() => {});
    await flush();
    askInjects[0].callback(scopeOf());
    assert.equal(liveAskRegs(), 1, '前置：一套面板接线在册');
    assert.equal(armed.length, 1, '前置：ask 模型轮询武装');

    // 腿 ① 服务在场（探测成功）：reset 不回收——瞬态闪断重连后面板自愈。
    //（ask 模型装配时有一次自己的首拉，判据用差值：reset 恰触发一次探测。）
    const probeBase = stateCalls;
    await fireReset();
    assert.equal(stateCalls, probeBase + 1, '腿 ① reset 恰触发一次服务状态探测');
    assert.equal(liveAskRegs(), 1, '腿 ① 探测成功＝零回收（接线原样保持）');
    assert.equal(cleared.length, 0, '腿 ① 轮询不被撤销');

    // 腿 ② 证实缺席（gateway/invocation-unavailable）：幂等回收本期接线。
    stateResult = () => Promise.resolve({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'service gone' } });
    await fireReset();
    assert.equal(liveAskRegs(), 0, '腿 ② 证实缺席＝回收本期接线（修前：reset 不触发回收＝1＝红）');
    assert.equal(cleared.length, 1, '腿 ② ask 模型轮询随回收撤销');
    // 幂等：已回收后重复 reset 再探——证实回执仍是缺席，零副作用（不再拆已空的接线）。
    const callsBefore = stateCalls;
    await fireReset();
    assert.equal(stateCalls, callsBefore, '腿 ② 幂等：回收后 inner 已空，重复 reset 不再发探测');
    assert.equal(liveAskRegs(), 0, '腿 ② 幂等：重复证实零副作用');

    // 腿 ③ 传输失败（探测 reject）＝未决：不回收、不推断成因，下次 reset 重探。
    askInjects[0].callback(scopeOf()); // 服务恢复注入（重建一套——既有装配路径）
    assert.equal(liveAskRegs(), 1, '腿 ③ 前置：注入回调重入重建接线');
    assert.equal(armed.length, 2, '腿 ③ 前置：新 ask 模型武装');
    const rebuildBase = stateCalls; // 重建的 ask 模型有自己的首拉，差值从重建后起算
    stateResult = () => Promise.reject(new Error('transport broken'));
    await fireReset();
    assert.equal(stateCalls, rebuildBase + 1, '腿 ③ 未决也消耗一次探测（reject 被承接）');
    assert.equal(liveAskRegs(), 1, '腿 ③ 传输失败＝未决：不回收（不把未决当缺席）');
    assert.equal(cleared.length, 1, '腿 ③ 轮询保持（未决不拆接线）');
    await fireReset();
    assert.equal(stateCalls, rebuildBase + 2, '腿 ③ 未决后下一次 reset 重探（仍按结果分判）');

    // 腿 ④ 服务恢复：探测成功后接线已在（零动作）；缺席回收后的重建走注入
    // 回调重入的既有装配路径（腿 ③ 前置已证），无并行第二套机制。
    stateResult = () => Promise.resolve({ ok: true, value: { serverNow: 1, items: [] } });
    await fireReset();
    assert.equal(liveAskRegs(), 1, '腿 ④ 服务在场＝零动作（恢复不重复装配）');
    assert.equal(armed.length, 2, '腿 ④ 不额外武装第二套轮询');

    // 腿 ⑤ 探测在途时的重入交错（§4.3 竞态防护）：探测发起后注入回调重跑
    // 重建接线——旧代理的迟到缺席回执按探测快照令牌作废，不拆新接线
    //（修前只判 inner 非空：新接线在场即被迟到回执误拆＝红）。
    let gateResolve = null;
    stateResult = () => new Promise((r) => { gateResolve = r; });
    for (const fn of [...resetListeners]) fn(); // 触发探测（不 flush——回执悬置）
    await Promise.resolve(); // 让探测链跑到 state() 调用点（gate 未解＝回执在途）
    assert.ok(typeof gateResolve === 'function', '腿 ⑤ 前置：探测在途（回执悬置）');
    const armedBeforeRace = armed.length;
    askInjects[0].callback(scopeOf()); // fiber 重跑回调：重入重建一套新接线
    assert.equal(liveAskRegs(), 1, '腿 ⑤ 前置：重入重建后新接线在册（旧接线已拆）');
    assert.equal(armed.length, armedBeforeRace + 1, '腿 ⑤ 前置：新 ask 模型武装');
    const clearedBeforeRace = cleared.length;
    gateResolve({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'late stale probe' } });
    await flush();
    assert.equal(liveAskRegs(), 1,
      '腿 ⑤ 迟到缺席回执不拆新接线（探测快照令牌校验——修前：inner 非空即拆＝0＝红）');
    assert.equal(cleared.length, clearedBeforeRace,
      '腿 ⑤ 新接线的轮询不被迟到回执撤销');
  } finally {
    unserved();
  }
});

test('J60：面板标题计数三态——首读失败无缓存不以 0 冒充确证零题，恢复后计数回真、确无题不摆摘要（UI-STATE-04-B，修前红）', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    mutate: async () => true
  };
  // 首查被拒：callFailed＝'state' 档＋无缓存题目——§4.3 计数未知态（UI-STATE-04-B）。
  const ctx = { configForms: { get: () => scope }, remote: {} };
  const model = product.createAskModel(ctx, { state: async () => ({ ok: false }) });
  // 会话域 state（设计 §4.3）：登记面板会话后，开启轮询才有会话身份可读。
  model.actions.notePanelSession('s1');
  const renderComp = (fn) => react.render(fn);
  const titleText = (sessionId) => String(panelOf(renderComp(() => product.AskPanel({ ask: model, sessionId })))
    .children.find((child) => child?.props?.className === 'ats-ask-headrow').children
    .find((child) => child?.props?.className === 'ats-ask-title').children);
  const summaryTexts = (sessionId) => {
    const parts = [];
    (function walk(node) {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node?.props?.className === 'ats-ask-summary') parts.push(String(node.children));
      if (node?.props?.children) walk(node.props.children);
      if (node?.children) walk(node.children);
    })(renderComp(() => product.AskPanel({ ask: model, sessionId })));
    return parts;
  };
  await Promise.resolve(); await Promise.resolve(); // 首查失败落账（microtask 链）
  const live = model.store.getSnapshot();
  assert.equal(live.callFailed, 'state', '前置：首读失败档在场');
  assert.equal(live.items.length, 0, '前置：无缓存题目');
  // 首读失败且从未成功读过（fetchedAt===0）→ 无面板、只留播报区（需求 :467「无已知题
  // 的读取失败不生成一张问题卡」；ASK-PANEL-EMPTY-01）。
  const firstFailed = renderComp(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(isAnnouncerOnlyTree(product, firstFailed),
    '首读失败无缓存 → 无面板、不报「计数未知」（修前红：标题含 ask.countUnknown）');
  // 有缓存题目＋读取失败：缓存计数照常显示（上次读取口径，countStale 句标注）。该段直改
  // 快照（live.items=…），不是真实读取链路——链路由 J23/J41 锚定。
  live.items = [{ batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q', options: [], multiSelect: false, receivedAt: 0, expiresAt: live.serverNow + 60000, phase: 'open' }];
  assert.ok(titleText('s1').includes(product.DICTIONARIES.en['ask.countStale']),
    '失败＋有缓存 → 标题标注「上次读取」（ask.countStale）');
  assert.equal(summaryTexts('s1').length, 1, '缓存题目照常计入摘要（不因失败虚增或隐藏）');
  assert.ok(summaryTexts('s1')[0].includes('1'), '缓存计数 1（真实缓存数）');
  // 恢复：下一次成功读取清失败档（直改快照模拟——清档链由 J23/J41 锚定）。
  live.callFailed = null;
  assert.ok(!titleText('s1').includes(product.DICTIONARIES.en['ask.countStale']),
    '恢复后标题不再标注上次读取');
  assert.equal(summaryTexts('s1').length, 1, '恢复后摘要报实际在等数');
  // 确无题且无错误 → 无面板、只留播报区（修前红：空态行在场）。
  live.items = []; live.lostAnswers = []; live.undelivered = [];
  const cleared = renderComp(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(isAnnouncerOnlyTree(product, cleared), '确无题 → 无面板、只留播报区');
  model.dispose();
});

// ---------------------------------------------------------------------------
// ask.unavailable 触发链（设计 §4.3 三分支）：服务缺席读取证实→两句在场；
// 普通读取失败→stateFailed 档且本键缺席；第二句两前置（题已确认＋装配在场）
// 各有反例。装配缺席反例＝无渲染面（J56 ② 已锚：槽注入失败只置旗标＋诊断行）。
// ---------------------------------------------------------------------------

test('J61：ask.unavailable 触发链——服务缺席读取证实→两句在场；普通失败→stateFailed 档且本键缺席；前置反例与恢复', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    mutate: async () => true
  };
  const item = () => ({ batchId: 'b1', sessionId: 's1', questionId: 'q1', question: 'q',
    options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' });
  // 手控 state()：先成功读到题（确立 takeoverConfirmed），再按分支切换回执形态。
  let stateResult = () => Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [item()] } });
  const remoteOf = () => ({ state: () => stateResult() });
  const ctx = { configForms: { get: () => scope }, remote: {} };
  const model = product.createAskModel(ctx, remoteOf());
  const en = product.DICTIONARIES.en;
  const panelTexts = (m) => {
    const parts = [];
    (function walk(node) {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node === 'string') { parts.push(node); return; }
      if (node?.props?.children) walk(node.props.children);
      if (node?.children) walk(node.children);
    })(react.render(() => product.AskPanel({ ask: m, sessionId: 's1' })));
    return parts.join(' ');
  };
  const flush = async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };

  // 前置：首读成功确立「题在场已确认」。会话域 state（设计 §4.3）：先登记面板
  // 会话，开启轮询才有会话身份可读。
  model.actions.notePanelSession('s1');
  await flush();
  assert.equal(model.store.getSnapshot().takeoverConfirmed, true, '前置：成功读取确立 takeoverConfirmed');

  // ① 服务缺席（gateway/invocation-unavailable 类读取回执）→ ask.unavailable 两句
  //    在场（第二句前置＝题已确认＋装配在场——本面板可渲染即 composer 槽已注入，
  //    同座位属主的原生入口在场）；不与 stateFailed 同屏。
  stateResult = () => Promise.resolve({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'service gone' } });
  await intervals[0].fn();
  await flush();
  const goneTexts = panelTexts(model);
  assert.ok(goneTexts.includes(en['ask.unavailable']),
    '① 服务缺席：ask.unavailable 第一句在场（读取回执证实，非一次失败）');
  assert.ok(goneTexts.includes(en['ask.unavailableNative']),
    '① 题已确认＋装配在场 → 第二句（改用原生提问入口）在场');
  assert.ok(!goneTexts.includes(en['ask.stateFailed']),
    '① 服务缺席档不与 stateFailed 同屏（两档互斥）');
  assert.equal(model.store.getSnapshot().serviceGone, true, '① 服务缺席档在模型侧立位');

  // ② 前置反例一（题未确认）：首读即服务缺席的模型 → 仅第一句，无第二句。
  stateResult = () => Promise.resolve({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'never confirmed' } });
  const model2 = product.createAskModel(ctx, remoteOf());
  model2.actions.notePanelSession('s1');
  await flush();
  const neverTexts = panelTexts(model2);
  assert.ok(neverTexts.includes(en['ask.unavailable']), '② 首读即缺席：第一句在场（服务事实成立）');
  assert.ok(!neverTexts.includes(en['ask.unavailableNative']),
    '② 题未确认（takeoverConfirmed=false）→ 第二句缺席（不指路一个未被接手的现场）');
  assert.equal(model2.store.getSnapshot().takeoverConfirmed, false, '② 前置：题从未确认');
  model2.dispose();

  // ③ 普通读取失败（无码）→ 维持 stateFailed 档，ask.unavailable 缺席。
  stateResult = () => Promise.resolve({ ok: false });
  await intervals[0].fn();
  await flush();
  const plainTexts = panelTexts(model);
  assert.ok(plainTexts.includes(en['ask.stateFailed']), '③ 普通失败：stateFailed 档在场（自动重试）');
  assert.ok(!plainTexts.includes(en['ask.unavailable']),
    '③ 普通失败不冒充服务缺席（ask.unavailable 缺席）');
  assert.equal(model.store.getSnapshot().serviceGone, false, '③ 服务缺席档复位');

  // ④ 恢复：下一次成功读取 → 服务缺席/失败档全部退场。
  stateResult = () => Promise.resolve({ ok: true, value: { serverNow: 12_000, items: [item()] } });
  await intervals[0].fn();
  await flush();
  const backTexts = panelTexts(model);
  assert.ok(!backTexts.includes(en['ask.unavailable']) && !backTexts.includes(en['ask.stateFailed']),
    '④ 读取恢复：两档失败文案全部退场');
  model.dispose();
});

// ---------------------------------------------------------------------------
// 收起记忆与自动展开（设计 §4.3，N2 专项锚）：sessionStorage 持久化（实现键名
// dsh-async-tools:ask:v1 的 v1 记录，ASK-COLLAPSE-DRAFT-01）＋刷新/重连恢复
//（首查播种不清收起）＋新批次不继承收起（自动展开）＋同帧重复轮询不误展开＋
// 写回值＝收起全集。
// ---------------------------------------------------------------------------

test('J62：收起记忆与自动展开——持久化、首查恢复、新批次不继承、同帧重复不误展开、写回全集', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const storage = new Map(); // sessionStorage 替身（window 通道注入）
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    sessionStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, v)
    }
  });
  const KEY = 'dsh-ask-state';
  const REAL_KEY = 'dsh-async-tools:ask:v1';
  assert.notEqual(KEY, REAL_KEY, '前置：键名常量＝实现名（非占位）');
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  let scopeListener = () => {};
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const it = (batchId) => ({ batchId, sessionId: 's1', questionId: `q-${batchId}`, question: 'q',
    options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' });
  // 手控帧：model1 首帧 b1；model2 首帧 b1（播种）→ 二帧 b1+b2（新批）→ 同帧重复 → b1 出列帧。
  const frames = [];
  let frameIdx = 0;
  const remoteOf = () => ({ state: () => Promise.resolve(frames[Math.min(frameIdx, frames.length - 1)] ?? { ok: true, value: { serverNow: 10_000, items: [] } }) });
  const ctx = { configForms: { get: () => scope }, remote: {} };
  const flush = async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };
  // v1 记读取助手（ASK-COLLAPSE-DRAFT-01）：{v,generation,seen,collapsed,drafts}。
  const record = () => JSON.parse(storage.get(REAL_KEY));
  const stored = () => record().collapsed;

  // ① 收起写回：首帧 b1 → 收起 s1 → 持久化记录的收起集合恰为 [b1]（实现键名）。
  //    会话域 state（设计 §4.3）：先登记面板会话，首查才有会话身份可读。
  frames.push({ ok: true, value: { serverNow: 10_000, items: [it('b1')] } });
  const model1 = product.createAskModel(ctx, remoteOf());
  model1.actions.notePanelSession('s1');
  await flush();
  model1.actions.togglePanel('s1', true);
  assert.equal(model1.store.getSnapshot().panelCollapsedBySession.s1, true, '① 收起记在模型');
  assert.equal(record().v, 1, '① 记录版本 v1');
  assert.deepEqual(stored(), ['b1'], '① 收起写回 sessionStorage（实现键名 dsh-async-tools:ask:v1 的记录）');
  model1.dispose();

  // ② 刷新/重连恢复：新模型同 storage，首查读到同批 b1 → 首查播种不解除收起。
  frameIdx = 0; // 新模型首查重新从首帧读
  const model2 = product.createAskModel(ctx, remoteOf());
  model2.actions.notePanelSession('s1');
  await flush();
  assert.equal(model2.store.getSnapshot().panelCollapsedBySession.s1, true,
    '② 首查播种恢复收起（刷新/重连读到同一批仍收起，需求 §4.2 恢复行）');

  // ③ 新批次不继承收起：二帧 b1+b2 → b2 自动展开，b1 保持收起。
  //（驱动 model2 自己的轮询 interval——intervals[0] 属已 dispose 的 model1。）
  const poll2 = () => intervals[intervals.length - 1].fn();
  frameIdx = 1;
  frames.push({ ok: true, value: { serverNow: 11_000, items: [it('b1'), it('b2')] } });
  await poll2();
  await flush();
  assert.equal(model2.store.getSnapshot().panelCollapsedBySession.s1, false,
    '③ 新批次不继承收起——同会话有新批即面板展开（§4.2 新批不继承收起）');

  // ④ 同帧重复轮询不误展开已收起批次：把 b2 也收起后再读同一帧 → 双双保持。
  model2.actions.togglePanel('s1', true);
  assert.equal(model2.store.getSnapshot().panelCollapsedBySession.s1, true, '④ 前置：b1+b2 全收起');
  await poll2();
  await flush();
  assert.equal(model2.store.getSnapshot().panelCollapsedBySession.s1, true,
    '④ 同帧重复轮询不解除收起（已见批次不重复触发自动展开）');

  // ⑤ 离场键即时清理（设计 §4.3：每次成功读取后按在场 batchId 修剪）：b1/b2
  //    出列、b3 在场 → 离场收起键清理＋写回，在场键保留，新批自动展开不受影响。
  frameIdx = 2;
  frames.push({ ok: true, value: { serverNow: 12_000, items: [it('b3')] } });
  await poll2();
  await flush();
  assert.equal(model2.store.getSnapshot().panelCollapsedBySession.s1, false,
    '⑤ 前置：b3 为新批自动展开');
  assert.deepEqual(stored(), [],
    '⑤ 离场批次键即时清理＋写回（防无界增长；batchId 唯一故同键不复活）');
  model2.actions.togglePanel('s1', true);
  assert.deepEqual(stored(), ['b3'], '⑤ 在场键保留——收起 b3 后写回恰为在场收起全集');
  model2.dispose();

  // ⑥ 恢复键防误清：刷新/重连恢复的记录含在场批与离场批 → 首查快照到场后
  //    在场键保留（恢复语义不受修剪影响）、离场键即时清理，持久层同步。
  //（直接种 v1 记录——generation 缺省视同相容，替身帧不带代数；已见集合随
  //  记录恢复——r1 对恢复模型是已知旧批，不是「新批」。）
  storage.set(REAL_KEY, JSON.stringify(
    { v: 1, generation: null, seen: ['r1', 'rX'], collapsed: ['r1', 'rX'], drafts: {} }));
  frames.length = 0;
  frameIdx = 0;
  frames.push({ ok: true, value: { serverNow: 20_000, items: [it('r1')] } });
  const model3 = product.createAskModel(ctx, remoteOf());
  model3.actions.notePanelSession('s1');
  await flush();
  assert.equal(model3.store.getSnapshot().panelCollapsedBySession.s1, true,
    '⑥ 在场恢复键保留（首查播种不清在位收起，需求 §4.2 恢复行）');
  assert.deepEqual(stored(), ['r1'],
    '⑥ 离场恢复键即时清理＋写回（以首查快照在场集为准，不误清在场键）');
  model3.dispose();
});

test('J64：模型侧草稿（ASK-COLLAPSE-DRAFT-01）——收起卸载还原/刷新还原/批离场修剪/新服务代丢弃/损坏记录丢弃', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const storage = new Map();
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    sessionStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, v)
    }
  });
  const REAL_KEY = 'dsh-async-tools:ask:v1';
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    mutate: async () => true
  };
  const itemOf = (batchId, questionId = 'q1', sessionId = 's1') => ({
    batchId, questionId, sessionId, question: '题', options: [{ label: '甲' }, { label: '乙' }],
    multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open'
  });
  // 手控帧（替身 state 忽略 envelope，恒回当前帧；带 generation 供代数判读）。
  let frame = null;
  const remoteOf = () => ({ state: () => Promise.resolve(frame ?? { ok: true, value: { serverNow: 10_000, items: [] } }) });
  const ctx = { configForms: { get: () => scope }, remote: {} };
  const flush = async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };
  const record = () => JSON.parse(storage.get(REAL_KEY));
  const draftKeys = () => Object.keys(record()?.drafts ?? {});

  // ① 选中项与草稿写回模型：AskItem 交互（预设选中＋自定义文本）后，v1 记录
  //    的 drafts 按三段身份（会话\u0000批\u0000题）落一条；同批另一题独立成键。
  frame = { ok: true, value: { serverNow: 10_000,
    items: [itemOf('b1'), itemOf('b1', 'q2')] } };
  const model = product.createAskModel(ctx, remoteOf());
  model.actions.notePanelSession('s1');
  await flush();
  const q1 = model.store.getSnapshot().items.find((it2) => it2.questionId === 'q1');
  const q2 = model.store.getSnapshot().items.find((it2) => it2.questionId === 'q2');
  model.actions.noteDraft(q1, { selected: [0], custom: false });
  model.actions.noteDraft(q1, { draft: '备注草稿' });
  model.actions.noteDraft(q2, { selected: [1], custom: true, draft: 'q2 文本' });
  assert.deepEqual(record().drafts['s1\u0000b1\u0000q1'],
    { selected: [0], custom: false, draft: '备注草稿' }, '① 选择＋草稿按三段身份合并落记录');
  assert.equal(draftKeys().length, 2, '① 同批两题各自独立成键');
  assert.equal(model.actions.draftOf(q1).draft, '备注草稿', '① draftOf 取回同一条');

  // ② 收起卸载/切换会话/刷新还原：AskItem 初始化从模型取回——卸载重挂后选择
  //    与文本都在（收起只改显示，需求 §4.2 收起行）。
  const askRef = { actions: {
    answer() {}, ignore() {}, dismissLost() {},
    draftOf: (it2) => model.actions.draftOf(it2),
    noteDraft: (it2, patch) => model.actions.noteDraft(it2, patch)
  }, store: null };
  const t = (key) => key;
  react.render(() => product.AskItem({ item: q1, t, ask: askRef, serverNow: 10_000, fetchedAt: 1 }));
  const findAll = (className) => {
    const found = [];
    (function walk(node) {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node?.props?.className === className) found.push(node);
      if (node?.props?.children) walk(node.props.children);
      if (node?.children) walk(node.children);
    })(react.__lastTree);
    return found;
  };
  const textarea1 = findAll('ats-ask-input')[0];
  assert.equal(textarea1.props.value, '备注草稿', '② AskItem 重挂后草稿从模型还原');
  const checkedOpt = findAll('ats-ask-opts')[0].children
    .find((child) => child?.props?.role !== undefined && child?.props['aria-checked'] === 'true');
  assert.ok(checkedOpt !== undefined, '② 已选预设项还原（aria-checked=true）');
  // 新模型（刷新形态）同 storage：记录读回，首个带代读取相容（无代）→ 保留。
  const model2 = product.createAskModel(ctx, remoteOf());
  model2.actions.notePanelSession('s1');
  await flush();
  assert.equal(model2.actions.draftOf(q1)?.draft, '备注草稿', '② 刷新（新模型）后草稿仍可还原');

  // ③ 新批同题号：旧批 b1 的草稿不挂到新批 b1'（同题号不同批独立身份）。
  const qNew = itemOf('b9', 'q1');
  assert.equal(model2.actions.draftOf(qNew), null, '③ 同题号不同批：无草稿（身份按批隔离）');

  // ④ 新服务代丢弃：记录带 g-old、首个成功读取读到 g-new → 草稿/收起/已见
  //    全部丢弃（同号新批不复用旧代草稿）。显式种带代记录（前段替身帧无代，
  //    记录 generation 为空——不构成判读条件）。
  model.dispose();
  model2.dispose();
  frame = { ok: true, value: { serverNow: 11_000, generation: 'g-new-1',
    items: [itemOf('b1')] } };
  storage.set(REAL_KEY, JSON.stringify({
    v: 1, generation: 'g-old', seen: [], collapsed: ['b1'],
    drafts: { 's1\u0000b1\u0000q1': { selected: [0], custom: false, draft: '旧代草稿' } }
  }));
  const model3 = product.createAskModel(ctx, remoteOf());
  model3.actions.notePanelSession('s1');
  await flush();
  assert.equal(model3.actions.draftOf(q1), null, '④ 新服务代：旧代草稿整体丢弃');
  assert.equal(model3.store.getSnapshot().panelCollapsedBySession.s1, false,
    '④ 新服务代：旧代收起也一并丢弃（新批自动展开）');
  assert.deepEqual(record().drafts, {}, '④ 记录写回空草稿（丢弃同步落盘）');
  model3.dispose();

  // ⑤ 同代保留：记录带 g-same、读到 g-same → 草稿保留（服务未换代不算新代）。
  frame = { ok: true, value: { serverNow: 12_000, generation: 'g-same',
    items: [itemOf('b1')] } };
  storage.set(REAL_KEY, JSON.stringify({
    v: 1, generation: 'g-same', seen: [], collapsed: [],
    drafts: { 's1\u0000b1\u0000q1': { selected: [0], custom: false, draft: '同代草稿' } }
  }));
  const model4 = product.createAskModel(ctx, remoteOf());
  model4.actions.notePanelSession('s1');
  await flush();
  assert.equal(model4.actions.draftOf(q1)?.draft, '同代草稿', '⑤ 同代读取：草稿保留');

  // ⑥ 批离场修剪：成功权威读取证明 b1 不再在场 → 该批草稿丢弃（读取失败不
  //    走此路径，不按空名单清草稿）。
  frame = { ok: true, value: { serverNow: 13_000, generation: 'g-same', items: [] } };
  await intervals[intervals.length - 1].fn();
  await flush();
  assert.equal(model4.actions.draftOf(q1), null, '⑥ 批离场（权威空帧）：草稿修剪');
  assert.deepEqual(record().drafts, {}, '⑥ 修剪同步写回');
  model4.dispose();

  // ⑦ 损坏记录丢弃：非 v1 / 非法字段形状 → 整体丢弃（不猜、不抛）。
  for (const bad of [
    'not-json{',
    JSON.stringify({ v: 2, drafts: {} }),
    JSON.stringify({ v: 1, generation: null, seen: 'x', collapsed: [], drafts: {} }),
    JSON.stringify({ v: 1, generation: null, seen: [], collapsed: [], drafts: { k: { selected: 'no' } } })
  ]) {
    storage.set(REAL_KEY, bad);
    frame = { ok: true, value: { serverNow: 14_000, generation: 'g2', items: [itemOf('b7')] } };
    const modelBad = product.createAskModel(ctx, remoteOf());
    modelBad.actions.notePanelSession('s1');
    await flush();
    assert.equal(modelBad.actions.draftOf(itemOf('b7', 'q7')), null,
      '⑦ 损坏/版本不符记录整体丢弃（不猜）');
    modelBad.dispose();
  }
});

// ── 结算系统通知与裸答案（ASK-TRANSCRIPT-STATUS-01，设计 §4.1 状态载体）──────

hostTest('J66-SETTLE-NOTICE（结算系统通知）：两级送达断言——①发送调用含 source 定性与正文、②消息进入组稿队列；按批聚合逐题定性（真机判据＝真实模型请求内容含该通知，交验收侧执行）', async () => {
  // 混合批：q1 窗口内忽略（skip 定性）、q2/q3 超时（timeout 定性）——齐答结清
  //（q1 落定后批仍在窗，q2/q3 open 到超时）→ 走 expire 路径一次聚合。
  const agent = fakeAgent('s-j66', { status: 'idle' }); // idle＋无未领取 → followup 路也覆盖
  const { registry, timer } = makeRegistry({ agentLang: 'zh' });
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2'), Q('q3')]), agent);
  const { items } = registry.stateItems();
  const batchId = items[0].batchId;
  const batch = registry.batches.get(batchId);
  const events = [];
  const followup = agent.followup.bind(agent);
  const resolveBatch = batch.resolve;
  agent.followup = (message) => { events.push('send'); return followup(message); };
  batch.resolve = (result) => { events.push('resolve'); return resolveBatch(result); };
  registry.submitIgnore({ batchId, questionId: 'q1' });
  timer.fire(0);
  assert.deepEqual(await pending, { answers: [] });
  assert.deepEqual(events, ['send', 'resolve'], '恰一次发送，且先于工具 Promise 结算');
  const notices = [...agent.followupCalls, ...agent.injectCalls]
    .filter((message) => message?.source?.kind === ASK_STATUS_SOURCE);
  assert.equal(notices.length, 1, '同批恰一条状态正文');
  const [notice] = notices;
  assert.deepEqual(notice.source, {
    kind: ASK_STATUS_SOURCE, form: 'system-notice', system: true, summary: '提问状态通知 × 3', batchId,
    questionIds: ['q1', 'q2', 'q3']
  });
  assert.equal(notice.role, 'user', '装置中的降级载体仍是 user 角色，不证明模型侧可区分');
  const expectedText = [STATUS_TEXT.zh.skip('q1'), STATUS_TEXT.zh.timeout('q2'), STATUS_TEXT.zh.timeout('q3')].join('\n\n');
  assert.deepEqual(notice.content, [{ type: 'text', text: expectedText }]);

  // ② 组稿队列层：消息确实进入宿主组稿队列（替身收件箱）——不是只调了发送。
  assert.ok(agent.inbox.nextTurn.includes(notice),
    '②消息进入组稿队列（followup → next-turn 列表——宿主下一回合组稿可见）');

  // inject 路（运行中）同判：组稿队列落点 next-step。
  {
    const agentB = fakeAgent('s-j66b'); // running → inject
    const { registry: registryB, timer: timerB } = makeRegistry({ agentLang: 'zh' });
    const pendingB = registryB.take(makeRequest(agentB, [Q('q1')]), agentB);
    timerB.fire(0);
    await pendingB;
    const noticeB = agentB.injectCalls.find((message) => message?.source?.kind === ASK_STATUS_SOURCE);
    assert.ok(noticeB !== undefined, '②inject 路发送在场');
    assert.ok(agentB.inbox.nextStep.includes(noticeB),
      '②inject 路消息进入组稿队列（next-step 列表——下一领取点组稿可见）');
  }

  // 必发通知终不可达 → 一级开放缺口（unconfirmed 登记非静默；报需求方）。
  {
    const agentC = fakeAgent('s-j66c');
    agentC.inject = () => { throw new Error('no channel'); };
    agentC.followup = () => { throw new Error('no channel'); };
    const { registry: registryC, timer: timerC } = makeRegistry();
    const pendingC = registryC.take(makeRequest(agentC, [Q('q1')]), agentC);
    timerC.fire(0);
    await pendingC;
    const gaps = registryC.stateItems().statusGaps;
    assert.equal(gaps.length, 1, '终不可达 → 开放缺口登记（一级缺口面——验收/需求方可见）');
    assert.equal(gaps[0].kind, 'unconfirmed', '缺口档＝unconfirmed（不猜）');
  }
});

hostTest('J67-BARE-ANSWERS（裸答案读法腿）：整批未答 ⇒ 空 answers（显式结果非失败）；部分作答 ⇒ 只含真实答案项（真实 custom 保留）；缺席答案项的宿主读法为承载路径（逐版核交验收侧）', async () => {
  // 整批未答：两题全 open → 空 answers ＋ 聚合系统通知（timeout 定性）。
  {
    const agent = fakeAgent('s-j67a');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
    timer.fire(0);
    const settled = await pending;
    assert.deepEqual(settled.answers, [], '整批未答 ⇒ 空 answers（显式空结果，不是失败）');
    const notice = agent.injectCalls.find((message) => message?.source?.kind === ASK_STATUS_SOURCE);
    assert.ok(notice !== undefined, '空结果集同批必配聚合系统通知（状态事实不因空结果缺席）');
    assert.equal(notice.source.summary, t('en', 'ask.statusSummary', { count: 2 }), '聚合计数 2');
    // 「宿主不得显示为工具错误」是宿主侧读法——本包产出形状钉住；逐版核
    //（宿主缺项读法＋空 answers 投影）升必查、交验收侧执行，结果入 facts。
    assert.ok(Array.isArray(settled.answers), 'answers 恒为数组（空＝合法形状，宿主读法承载路径）');
  }
  // 部分作答：真实 custom 原文保留、未答项不出（不写占位、不写状态 custom）。
  {
    const agent = fakeAgent('s-j67b');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
    const { items } = registry.stateItems();
    registry.submitAnswer({ batchId: items[0].batchId, questionId: 'q1', selected: [0], custom: '原文保留' });
    timer.fire(0);
    const settled = await pending;
    assert.deepEqual(settled.answers,
      [{ id: 'q1', selected: ['选项一'], custom: '原文保留' }],
      '部分作答 ⇒ 只含真实答案项（custom 原文保留；q2 未答不出项——旧「裸 {id,selected:[]}」与 timeoutCustom/windowSkip 用户字段写法已随设计 §4.1 移除）');
    const windowSkipText = t('en', 'ask.windowSkip');
    const allInjected = agent.injectCalls.map((message) => message.content[0].text).join('\n');
    assert.ok(!allInjected.includes('The user has not answered within'),
      '用户字段写法零回流（timeoutCustom 旧用法已移除——词典键仅存历史读取）');
    assert.ok(!allInjected.includes(windowSkipText), 'windowSkip 旧用户字段写法零回流');
  }
});

hostTest('J68-STATE-GAPS（P2·71e656ec）：state RPC 回执携带 statusGaps/statusPending——同会话可查、跨会话不可读（会话过滤在 stateItems 投影）、有/无 operationId 两路径同形；客户端面板不接（022 范围决定）', async () => {
  // 装置：agentA 运行中（inject 路＋whenIdle 在场）→ 状态通知接受＋pending-claim
  // watch armed（statusPending）；agentB 通道终不可达 → 开放缺口（statusGaps）。
  const agentA = fakeAgent('s-j68a');
  const agentB = fakeAgent('s-j68b');
  agentB.inject = () => { throw new Error('no channel'); };
  agentB.followup = () => { throw new Error('no channel'); };
  const { registry, timer } = makeRegistry();
  const pendA = registry.take(makeRequest(agentA, [Q('qa')]), agentA);
  const pendB = registry.take(makeRequest(agentB, [Q('qb')]), agentB);
  // 两批各武装一个到期项：按武装次序逐个触发（fire 不跳过已撤销项——只发
  // 第一个会让 B 批永不到期，await pendB 悬挂）。
  timer.fire(0);
  await pendA;
  timer.fire(1);
  await pendB;
  const batchA = registry.stateItems(agentA.id).statusPending[0]?.batchId;
  assert.ok(typeof batchA === 'string', '前置：agentA 的待领登记在册（inject 路接受＋watch armed）');

  const service = new AskTakeoverService({ reflect: { provide() {} } }, registry);
  const tag = () => String(registry.serviceGeneration).replace(/[^0-9a-zA-Z]/g, '').slice(0, 8);

  // ① 无 operationId 路径：同会话可查（statusPending 恰本会话一条、watch armed）。
  const stateA = await service.state({ action: 'state', sessionId: agentA.id });
  assert.equal(stateA.statusPending.length, 1, '同会话可查：待领登记恰一条');
  assert.equal(stateA.statusPending[0].sessionId, agentA.id, 'sessionId＝本会话');
  assert.equal(stateA.statusPending[0].batchId, batchA, '批号与登记一致');
  assert.deepEqual(stateA.statusPending[0].questionIds, ['qa']);
  assert.equal(stateA.statusPending[0].watch, 'armed', 'watch 档如实（armed——whenIdle 在场）');
  assert.equal(stateA.statusGaps.length, 0, '本会话无开放缺口');
  // ② 跨会话不可读：以 A 身份读不到 B 的缺口（会话过滤在 stateItems 投影内，
  //    白名单不放大范围）——注册表内确有 B 的缺口（全局投影佐证过滤真实发生）。
  assert.equal(registry.stateItems().statusGaps.length, 1, '全局投影：B 的缺口在册');
  assert.equal(registry.stateItems().statusGaps[0].kind, 'unconfirmed', '缺口档＝unconfirmed');
  const stateB = await service.state({ action: 'state', sessionId: agentB.id });
  assert.equal(stateB.statusGaps.length, 1, 'B 自己可读本会话缺口');
  assert.equal(stateB.statusGaps[0].sessionId, agentB.id, '缺口 sessionId＝B');
  assert.equal(stateB.statusPending.length, 0, 'B 无待领登记（未接受）');
  const crossA = await service.state({ action: 'state', sessionId: agentA.id });
  assert.equal(crossA.statusGaps.length, 0, '以 A 身份读不到 B 的缺口（跨会话零读泄露）');

  // ③ 有 operationId 路径同形（两字段随 base 进回执，不因带 ID 丢失）。
  const withOp = await service.state({
    action: 'state', sessionId: agentA.id,
    operationId: makeOperationId(tag(), registry.now()), generation: registry.serviceGeneration
  });
  assert.deepEqual(withOp.statusPending, stateA.statusPending, '有 operationId 路径 statusPending 同形');
  assert.deepEqual(withOp.statusGaps, stateA.statusGaps, '有 operationId 路径 statusGaps 同形');
  assert.ok(withOp.receipt !== undefined, '回执重查在场（与既有 state 契约并存）');
});

// R30-JUDGMENT：探针目标通知绑定判读的反例覆盖——判读本体在零依赖模块
// lib/ask-constants.mjs（askTimeoutNoticeOf；探针 askTimeoutNotice 是薄包装）。
// 反例：他批通知＋本调用结果不得通过；外层错误（event.data.error）不得 settled；
// 多调用不通过；正向腿缺目标不通过；题集不等（子集/超集/多重集）不通过；
// ③「未结」＝调用在场且无任何 tool/result；重复调用/重复结果/重复通知/空坏
// callId/多批目标各反例不通过；通知结构计数先行＋noticePresent 独立在场布尔。
test('R30-JUDGMENT：唯一调用＋题集多重集相等锁定；两层 error 缺席才结算；重复调用/重复结果/重复通知/空坏 callId/多重集不等/多批目标各反例不通过；通知结构计数先行＋noticePresent 独立在场布尔', () => {
  const ANCHOR = '[Question status] The pending window ended without an answer to this question.';
  const callOf = (callId, questions) => ({ event: { type: 'tool/call',
    data: { callId, name: 'ask_user_question', arguments: JSON.stringify({ questions }) } } });
  // tool/result 形状：message（toolCallId/content/isError/message.error）＋可选
  // **外层** error（event.data.error——真 error 层）。
  const resultOf = (callId, opts = {}) => ({ event: { type: 'tool/result',
    data: {
      message: {
        toolCallId: callId,
        ...(opts.isError === true ? { isError: true } : {}),
        ...(opts.messageError !== undefined ? { error: opts.messageError } : {}),
        content: opts.content ?? [{ type: 'text', text: '{"answers":[]}' }]
      },
      ...(opts.outerError !== undefined ? { error: opts.outerError } : {})
    } } });
  const noticeOf = (batchId, questionIds, text = ANCHOR) => ({ event: { type: 'user/message', data: {
    source: { kind: ASK_STATUS_SOURCE, batchId, questionIds },
    content: [{ type: 'text', text }] } } });
  const target = { batchId: 'ask-1', questionIds: ['qa', 'qb'] };
  const base = [callOf('c1', [{ id: 'qa' }, { id: 'qb' }])];

  // 正例：唯一调用（题集相等）＋配对裸答案＋同批同题（题集相等）通知。
  let j = askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.deepEqual(j, { called: true, settled: true, unresolved: false, noticeSeen: true,
    noticePresent: true, emptyAnswers: true },
    '正例：唯一调用＋题集相等＋裸答案（恰空 answers）＋配对通知全过');
  // 返修三（P2·71e656ec 复验第二项）：settled 只证 {answers:[…]} 形状——
  // 非空合成载荷（含任选 custom，非两枚旧 timeoutCustom 字符串形态）同样
  // settled=true；①/⑤ 全超时腿靠 emptyAnswers 拒它（修前假阳性）。
  const syntheticResult = resultOf('c1', {
    content: [{ type: 'text', text: '{"answers":[{"id":"qa","selected":[],"custom":"wrong synthetic"}]}' }]
  });
  j = askTimeoutNoticeOf([...base, syntheticResult, noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, true, '非空合成 answers：形状上仍是结算（settled 只证形状）');
  assert.equal(j.emptyAnswers, false, '非空合成 answers ⇒ emptyAnswers=false（全超时腿据此拒绝）');
  assert.equal(j.noticeSeen, true, '通知配对不受合成载荷影响（两步判据各自独立）');
  // 反例①（他批通知＋本调用结果）：通知来自他批（含本题）——不得通过。
  j = askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-2', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, true, '裸答案结算本身成立');
  assert.equal(j.noticeSeen, false, '他批通知（含同题集）不配对（every-includes 形态会放行）');
  // 反例②（通知题集为子集/超集）：精确比对（题集相等）才认。
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa'])], ANCHOR, target).noticeSeen,
    false, '通知题集为目标的子集 → 不配对');
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb', 'qc'])], ANCHOR, target).noticeSeen,
    false, '通知题集为目标的超集 → 不配对');
  // 反例③（外层错误不得 settled）：真 error 在 event.data.error——message 仍可带
  // settled 形文本，只核 message.error 会误判。
  j = askTimeoutNoticeOf([...base, resultOf('c1', { outerError: { code: 'X' } }), noticeOf('ask-1', ['qa', 'qb'])],
    ANCHOR, target);
  assert.equal(j.settled, false, '外层 error（event.data.error）在场 → 不算结算');
  assert.equal(j.unresolved, false, '有 tool/result（错误形态）→ 非「未结」档（错误按不结算消费）');
  // 反例④（message.error / isError）：同样不算结算。
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1', { messageError: { code: 'X' } })], ANCHOR, target).settled,
    false, 'message.error 在场 → 不算结算');
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1', { isError: true })], ANCHOR, target).settled,
    false, 'isError → 不算结算');
  // 反例⑤（悬置形态）：{pending:true} 不算结算。
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1', { content: [{ type: 'text', text: '{"pending":true}' }] })],
    ANCHOR, target).settled, false, '悬置形态不算结算');
  // 反例⑥（多调用——a/b 两调用、b 裸答案＋a 批通知）：不通过。
  j = askTimeoutNoticeOf([
    callOf('c-a', [{ id: 'qa' }]), callOf('c-b', [{ id: 'qb' }]),
    resultOf('c-b'), noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, false, '多调用 → 不以「任一调用」放行（b 裸答案＋a 批通知即通过的旧形态被挡）');
  assert.equal(j.called, true, 'called 仍真（在场事实）');
  // 反例⑦（题集不等锁定）：唯一调用但题面与目标不等 → 不通过。
  assert.equal(askTimeoutNoticeOf([callOf('c1', [{ id: 'qa' }, { id: 'qz' }]), resultOf('c1'),
    noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target).settled,
    false, '调用题面与目标题集不等 → 不结算（批题也约束 ask 调用）');
  // 反例⑧（正向腿缺目标不通过）：target null → settled 恒 false。
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1')], ANCHOR, null).settled,
    false, '缺目标 → 正向判据不通过');
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, null).noticeSeen,
    true, '缺目标时通知只按在场＋锚句判（③ 对照腿口径）');
  // ③「未结」档：调用在场且无任何 tool/result。
  j = askTimeoutNoticeOf([...base, noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.deepEqual(j, { called: true, settled: false, unresolved: true, noticeSeen: true,
    noticePresent: true, emptyAnswers: false },
    '无任何 tool/result → unresolved（③ 的「未结」档）');
  j = askTimeoutNoticeOf([], ANCHOR, null);
  assert.deepEqual(j, { called: false, settled: false, unresolved: false, noticeSeen: false,
    noticePresent: false, emptyAnswers: false },
    '无 ask 调用 → 全 false（不判产品红，判未验证）');
  // —— 严格性 ——
  // 反例⑨（同 callId 多条调用记录）：转录重复/重放不得当唯一调用——集合比较
  // 不拒重复。
  j = askTimeoutNoticeOf([callOf('c1', [{ id: 'qa' }, { id: 'qb' }]), callOf('c1', [{ id: 'qa' }, { id: 'qb' }]),
    resultOf('c1'), noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, false, '同 callId 重复调用记录 → 不结算');
  assert.equal(j.reason, 'duplicate-call', '记 reason:duplicate-call');
  assert.equal(j.called, true, 'called 仍真（在场事实）');
  // 反例⑩（题集多重集不等）：[qa,qa] 对 [qa,qb]——长度相等且互相包含，集合
  // 语义会误判相等；含重复计数的多重集精确相等才配对。
  assert.equal(askTimeoutNoticeOf([callOf('c1', [{ id: 'qa' }, { id: 'qa' }]), resultOf('c1'),
    noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target).settled,
    false, '调用题面 [qa,qa] 对目标 [qa,qb] → 不结算（多重集不等）');
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qa'])], ANCHOR, target).noticeSeen,
    false, '通知题集 [qa,qa] 对目标 [qa,qb] → 不配对（多重集不等）');
  assert.equal(askTimeoutNoticeOf([callOf('c1', [{ id: 'qa' }, { id: 'qa' }]), resultOf('c1'),
    noticeOf('ask-1', ['qa', 'qa'])], ANCHOR, { batchId: 'ask-1', questionIds: ['qa', 'qa'] }).settled,
    true, '两侧同为 [qa,qa]（多重集相等，含重复）→ 照常结算');
  // 反例⑪（同 callId 多 result）：任一成功不得遮蔽另一错误/重复——不配对，
  // settled=false 且记 reason。
  j = askTimeoutNoticeOf([...base, resultOf('c1'), resultOf('c1', { isError: true }),
    noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, false, '同 callId 多条 result（一条成功一条错误）→ 不结算（成功不遮蔽错误）');
  assert.equal(j.reason, 'multiple-results', '记 reason:multiple-results');
  assert.equal(j.unresolved, false, '有 result（多条）→ 非「未结」档');
  j = askTimeoutNoticeOf([...base, resultOf('c1'), resultOf('c1'),
    noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, false, '同 callId 两条同形成功 result（重复）→ 同样不配对');
  // 多调用（不同 callId）与多 result 的 reason 区分。
  j = askTimeoutNoticeOf([
    callOf('c-a', [{ id: 'qa' }]), callOf('c-b', [{ id: 'qb' }]),
    resultOf('c-b'), noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.reason, 'multiple-calls', '多调用（不同 callId）→ reason:multiple-calls');
  // —— 边界 ——
  // 反例⑫（空/坏 callId）：callId 空串或非字符串（缺席）的调用记录不能当唯一
  // 调用锁定——无法与 tool/result 的 toolCallId 可靠配对，转录异形不冒充可证；
  // called 仍真（在场事实）、不可锁定故非「未结」档。
  j = askTimeoutNoticeOf([callOf('', [{ id: 'qa' }, { id: 'qb' }]), resultOf(''),
    noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, false, '空 callId 调用记录 → 不结算（唯一调用不可锁定）');
  assert.equal(j.called, true, 'called 仍真（在场事实）');
  const badCallRecord = { event: { type: 'tool/call',
    data: { name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'qa' }, { id: 'qb' }] }) } } };
  j = askTimeoutNoticeOf([badCallRecord, noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, false, 'callId 缺席（非字符串）→ 不结算');
  assert.equal(j.unresolved, false, '不可锁定的调用 → 非「未结」档');
  // 反例⑬（重复通知）：同批同题（questionIds 多重集完全相同）的通知两条及以
  // 上 → 不配对——重发/转录重复与真实重复同形，「恰一条」不可证。
  j = askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb']),
    noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, true, '裸答案结算不受重复通知影响');
  assert.equal(j.noticeSeen, false, '两条同批同题通知 → 不配对（重复不可证「恰一条」）');
  assert.equal(j.reason, 'duplicate-notice', '记 reason:duplicate-notice');
  assert.equal(askTimeoutNoticeOf([noticeOf('ask-1', ['qa', 'qb']), noticeOf('ask-1', ['qa', 'qb'])],
    ANCHOR, null).noticeSeen, false, '缺目标时同批同题重复同样不配对（重复判定与目标无关）');
  // —— 结构计数先行＋noticePresent ——
  // 反例⑭（同批同题第二条结构通知无锚句）：修前锚句过滤先于计数——无锚句的
  // 第二条逃过重复判定，noticeSeen=true 正向误证「恰一条」；修后按结构
  // （user/message＋source.kind＋批/题键）计数，无锚句的第二条同样算重复。
  j = askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb']),
    noticeOf('ask-1', ['qa', 'qb'], '[Question status] (resend without anchor)')], ANCHOR, target);
  assert.equal(j.noticeSeen, false, '同批同题第二条无锚句 → 仍判重复（结构计数先行）');
  assert.equal(j.reason, 'duplicate-notice', '记 reason:duplicate-notice（无锚句第二条计入结构计数）');
  assert.equal(j.settled, true, '裸答案结算不受通知判读影响');
  assert.equal(askTimeoutNoticeOf([noticeOf('ask-1', ['qa', 'qb']),
    noticeOf('ask-1', ['qa', 'qb'], '(no anchor)')], ANCHOR, null).noticeSeen, false,
    '缺目标时无锚句第二条同样算重复（与 ⑬ 同口径）');
  // 反例⑮（noticePresent＝在场事实，与配对/重复无关）：③ 原生对照腿判「无独
  // 状态通知」不得用 !noticeSeen——重复形态下 noticeSeen=false 是「恰一条不
  // 可证」不是「无通知」。
  j = askTimeoutNoticeOf([noticeOf('ask-1', ['qa', 'qb']), noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, null);
  assert.equal(j.noticeSeen, false, '两条同形通知 → 不可证恰一条');
  assert.equal(j.noticePresent, true, '两条同形通知在场 → noticePresent=true（在场事实，非无通知）');
  j = askTimeoutNoticeOf([noticeOf('ask-1', ['qa', 'qb'], '[Question status] (wrong language anchor)')], ANCHOR, null);
  assert.equal(j.noticePresent, true, '锚句不匹配（如另一语言档）的结构通知 → 在场仍真');
  assert.equal(j.noticeSeen, false, '锚句不匹配 → 不配对（配对判据不通过，非不在场）');
  j = askTimeoutNoticeOf([...base, resultOf('c1')], ANCHOR, target);
  assert.equal(j.noticePresent, false, '无任何结构化状态通知 → noticePresent=false（③-b 的「无通知」口径）');
  // 对照：不同批/不同题集的两条通知不是重复——各自独立判配对。
  j = askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb']),
    noticeOf('ask-2', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.noticeSeen, true, '不同批的两条通知 ≠ 重复（ask-1 各自判配对，成立）');
  // askTargetOfItems（自探针 askTargetOf 抽出的判读本体）：多批（模型重问）→
  // null；无在列/非数组 → null；单一批次 → 该批全部题号。
  assert.deepEqual(askTargetOfItems([
    { batchId: 'ask-1', questionId: 'qa', sessionId: 's1' },
    { batchId: 'ask-1', questionId: 'qb', sessionId: 's1' }], 's1'),
  { batchId: 'ask-1', questionIds: ['qa', 'qb'] }, '单一批次 → 该批全部题号');
  assert.equal(askTargetOfItems([
    { batchId: 'ask-1', questionId: 'qa', sessionId: 's1' },
    { batchId: 'ask-2', questionId: 'qb', sessionId: 's1' }], 's1'),
  null, '该会话跨多批（模型重问）→ null（不把首批 ID 与所有题合并冒充配对）');
  assert.equal(askTargetOfItems([{ batchId: 'ask-1', questionId: 'qa', sessionId: 's2' }], 's1'),
    null, '该会话无在列条目 → null');
  assert.equal(askTargetOfItems(undefined, 's1'), null, '非数组（读不到）→ null');
  assert.equal(askTargetOfItems([], 's1'), null, '空在列 → null');
});

// R30-PROBE-WIRING（P2·71e656ec；返修三实测反证升级）：022 探针接线判据——
// 修前缺陷：探针把任何转录 data JSON 化后裸搜超时锚句，且未用
// lib/ask-constants.mjs 的判读本体；state 载荷先按 021 空对象形、又错摆
// {action,sessionId}——两者都不符 022 wire。本腿锁**接线事实**（判据本体引
// 入、结构化消费在场、state 调用统一走 askStateRpc helper）；**wire 形的
// 判定不靠 regex**——由 R30-PROBE-WIRE（hostTest）以真实 rc.5 网关
// prepareInvocation 按产品 descriptor 执行校验。锚句同源与判读路径照旧离线
// 可跑（探针锚 = ask.statusTimeout 渲染首行——函数与锚都在此经真实判读本体
// 验证通过；真机腿交验收侧执行）。
test('R30-PROBE-WIRING：探针接线结构化判据——ask-constants 引入、①/③/⑤ 结构化判定在场（含 emptyAnswers 全超时腿）、state 调用统一走 askStateRpc、超时锚句与词典渲染逐字同源且经真实判读本体配对', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'verify', 'probe-r30-ask-takeover.mjs'), 'utf8');
  // ① 接线：共享常量与判读本体来自零依赖模块（P2 根因——修前探针裸搜文本）。
  for (const name of ['ASK_TOOL_NAME', 'ASK_STATUS_SOURCE', 'askTimeoutNoticeOf', 'askTargetOfItems']) {
    assert.ok(new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*'\\.\\./lib/ask-constants\\.mjs'`).test(source),
      `探针 import ${name} from lib/ask-constants.mjs`);
  }
  // ② 结构化判据消费在场（①-b/③-b/⑤-b——settled/noticeSeen/noticePresent，
  //    不再裸搜锚句判核心判据；返修三：全超时腿另核 emptyAnswers）。
  assert.ok(source.includes('notice1.settled && notice1.noticeSeen && notice1.emptyAnswers'),
    '①-b 结构化判据（唯一调用已结算＋恰空 answers＋独立状态通知）');
  assert.ok(source.includes('notice3.called && notice3.unresolved && !notice3.noticePresent'), '③-b 结构化对照判据（未结＋无独立状态通知）');
  assert.ok(source.includes('notice5.settled && notice5.noticeSeen && notice5.emptyAnswers'),
    '⑤-b 结构化判据（重启相同法＋恰空 answers）');
  assert.ok(source.includes('!text1.includes(\'"custom"\')'),
    '①-b2 保留旧锚句缺席反例并加合成 custom 字段缺席反例');
  // ③ state 调用统一走 askStateRpc helper（wire 形的**执行**校验在
  //    R30-PROBE-WIRE——真实网关按 descriptor 精确过滤 args 字段；此处只锁
  //    「全部经 helper」的接线事实，不再以 regex 断言载荷形状本身）。
  assert.ok(source.includes('async function askStateRpc(sessionId)'), 'state wire helper askStateRpc 在场');
  const directStateCalls = [...source.matchAll(/rpc\('async-tools-ask\/state'/g)].length
    - (source.includes("rpc('async-tools-ask/state', { submission:") ? 1 : 0);
  assert.equal(directStateCalls, 0, 'state 直调零残留（唯一 rpc 调用在 helper 内）');
  assert.ok(source.includes("{ submission: { action: 'state', sessionId } }"),
    'helper 载荷＝{submission:{action,sessionId}}（022 网关唯一 wire 字段）');
  // ④ 锚句同源＋真实判读路径：探针 ANCHORS 的超时锚（en/zh 两档）逐字＝
  //    ask.statusTimeout 渲染首行；以该锚经 askTimeoutNoticeOf 配对「宿主半边
  //    真实发送的全文通知」成立（探针 askTimeoutNotice 的实际调用路径）。
  const anchors = [...source.matchAll(/timeout: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(anchors.length, 2, '探针 ANCHORS 恰两档（en/zh）超时锚');
  const renderedByLang = { en: t('en', 'ask.statusTimeout', { qid: 'qa', question: 'Q?' }),
    zh: t('zh', 'ask.statusTimeout', { qid: 'qa', question: 'Q?' }) };
  for (const anchor of anchors) {
    const lang = anchor === anchors[0] ? 'en' : 'zh';
    assert.equal(renderedByLang[lang].split('\n')[0], anchor, `探针超时锚（${lang}）＝词典渲染首行`);
  }
  const target = { batchId: 'ask-1', questionIds: ['qa'] };
  const call = { event: { type: 'tool/call',
    data: { callId: 'c1', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'qa' }] }) } } };
  const result = { event: { type: 'tool/result',
    data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: '{"answers":[]}' }] } } } };
  for (const lang of ['en', 'zh']) {
    const notice = { event: { type: 'user/message', data: {
      source: { kind: ASK_STATUS_SOURCE, batchId: 'ask-1', questionIds: ['qa'] },
      content: [{ type: 'text', text: renderedByLang[lang] }] } } };
    const j = askTimeoutNoticeOf([call, result, notice], renderedByLang[lang].split('\n')[0], target);
    assert.equal(j.settled, true, `${lang} 档：唯一调用＋空 answers 结算`);
    assert.equal(j.emptyAnswers, true, `${lang} 档：恰空 answers（全超时腿证据）`);
    assert.equal(j.noticeSeen, true, `${lang} 档：全文通知（词典渲染原文）以探针锚配对成立——探针调用路径真实执行通过`);
  }
});

// R30-PROBE-WIRE（返修三，P2·71e656ec 复验实测反证）：探针 state 调用的
// **wire 形**以真实 rc.5 网关执行校验——不再 regex 断形状。装置＝真
// TypertGatewayService.prototype.prepareInvocation（this.ctx 为夹具）＋产品
// descriptor（client.js ASK_REMOTE——与 J15 同源装载）＋真实 AskTakeoverService
// 接收器（typertRemote 绑定为夹具）。判据：①探针形 args=
// {submission:{action:'state',sessionId}} 过网关（assertExactArguments＋
// 参数解析）且 decoded submission 直达真实 state()（执行成功）；②旧形
// {action,sessionId}（返修二误摆的形状）被网关拒（实测反证：
// gateway/arguments-invalid … unexpected "action","sessionId"）；③探针
// _rpc.mjs 的序列化通道把第二参摆进 payload.args（网关 remoteRequest 唯一
// 接受的 payload 字段）——整条链等价于真实请求。
const gatewayTest = await hostTestFor('@deepseek-ai/dsh-api-gateway');
gatewayTest('R30-PROBE-WIRE：真实网关按产品 descriptor 校验探针 state wire——{submission:…} 通过并直达 state()；旧形 {action,sessionId} 被网关拒（实测反证复现）', async () => {
  const { TypertGatewayService } = await import('@deepseek-ai/dsh-api-gateway');
  // 产品 descriptor（J15 同法装载 client.js ASK_REMOTE）。
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react'
    ? { createElement: () => null, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: () => ({ current: null }), useReducer: () => [new Set(), () => {}], useSyncExternalStore: () => null }
    : {}));
  const stateDescriptor = product.ASK_REMOTE.descriptors.find((d) => d.method === 'state');
  assert.ok(stateDescriptor !== undefined, '产品 state descriptor 在场（client.js ASK_REMOTE）');
  assert.equal(stateDescriptor.parameters.length, 1, 'state 单参');
  assert.equal(stateDescriptor.parameters[0].wire, 'submission', '唯一 wire 字段＝submission');
  // 真实接收器：AskTakeoverService（typertRemote 绑定为夹具——形状按网关
  // readBinding 校验要求）。装置：running agent＋已结批（J68 同款）。
  const agent = fakeAgent('s-probe-wire');
  const { registry, timer } = makeRegistry({ agentLang: 'en' });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  timer.fire(0);
  await pending;
  const service = new AskTakeoverService({ reflect: { provide() {} } }, registry);
  service.typertRemote = { service: service, serviceKey: 'asyncToolsAsk', namespace: 'async-tools-ask' };
  // 夹具 ctx：descriptor 注册表（typert.local）＋接收器解析（get/extend——
  // direct invocation 的 receiverContext 即 ctx）。
  const endpoint = 'async-tools-ask/state';
  const ctx = {
    typert: { local: { get: (ep) => (ep === endpoint ? stateDescriptor : undefined), hasSeen: () => true } },
    remoteAccess: { decide: () => ({ kind: 'allow' }) },
    reflect: { props: {} },
    get: (key) => (key === 'asyncToolsAsk' ? service : undefined),
    extend: () => ({ get: (key) => (key === 'asyncToolsAsk' ? service : undefined) })
  };
  // 以原型方法直调（this 夹具继承全部服务方法——构造不走 cordis 生命周期）。
  const gateway = Object.create(TypertGatewayService.prototype);
  gateway.ctx = ctx;
  const control = new AbortController();
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal };
  const requestOf = (args) => ({ namespace: 'async-tools-ask', method: 'state', args, peer });
  // ① 探针形（askStateRpc 的 wire 载荷）通过真实网关并直达真实 state()。
  const probeArgs = { submission: { action: 'state', sessionId: agent.id } };
  const prepared = await TypertGatewayService.prototype.prepareInvocation.call(gateway, requestOf(probeArgs), control);
  assert.deepEqual(prepared.args, [{ action: 'state', sessionId: agent.id }],
    '探针形过网关：参数按 wire 解析为单位置参（submission 裸传直达 state）');
  const value = await TypertGatewayService.prototype.invokePrepared.call(gateway, prepared);
  assert.ok(Array.isArray(value.items) && value.items.every((i) => i.sessionId === agent.id),
    '真实 state() 执行成功（在列条目限本会话）');
  // ② 旧形（返修二误摆的 {action,sessionId}；021 空对象形同类）被网关拒——
  //    实测反证复现：gateway/arguments-invalid（unexpected action/sessionId）。
  await assert.rejects(
    TypertGatewayService.prototype.prepareInvocation.call(gateway, requestOf({ action: 'state', sessionId: agent.id }), control),
    (error) => String(error?.code).includes('arguments-invalid') && /action|sessionId/.test(String(error?.message ?? error)),
    '旧形 {action,sessionId} 被网关拒（assertExactArguments：unexpected action/sessionId）');
  await assert.rejects(
    TypertGatewayService.prototype.prepareInvocation.call(gateway, requestOf({}), control),
    (error) => String(error?.code).includes('arguments-invalid'),
    '021 空对象形同样被网关拒（missing submission）');
  // ③ 探针序列化通道：_rpc.mjs 把 rpc 第二参摆进 payload.args（网关
  //    remoteRequest 唯一接受的 payload 字段）——调用路径等价于真实请求。
  const rpcSource = readFileSync(join(import.meta.dirname, '..', 'verify', '_rpc.mjs'), 'utf8');
  assert.ok(rpcSource.includes('payload: { args }'),
    '_rpc.mjs 序列化＝payload:{args:第二参}（与网关 remoteRequest 契约吻合——helper 的 {submission:…} 即网关 args）');
});

// ── J23i／J23j（读取链末端承接、面板会话登记的补读承接；设计 §4.2）──

test('J23i（读取链末端承接，设计 §4.2）：周期轮询的状态读取在通知 store 监听器时抛错——链末承接记录一条、无未处理拒绝，回执照常吸收（下一次读取不再携带在途 operationId）', async () => {
  // 修前红：`remote.state(submission).then(settle, …)` 无链末承接，监听器抛错成为
  // 未处理拒绝；settle 先 applyRead 后 absorbReceipts，抛错时回执吸收被跳过，
  // 在途登记一直保留、随后的读取继续携带 operationId。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[dsh-async-tools] ask state read handling failed')) errors.push(args.map(String).join(' '));
    else originalError(...args);
  };
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(String(reason?.message ?? reason)); };
  process.on('unhandledRejection', onUnhandled);
  const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  try {
    const rig = await makeExtendRig(product, intervals, flush);
    // 在途回执：extend 回 {ok:true}（无有效确认）→ 在途登记保留，随后的读取携带
    // operationId（J23f 对照腿的形态）。
    rig.remote.extend = () => Promise.resolve({ ok: true });
    rig.model.actions.extendSession('s1', () => {});
    await flush();
    assert.equal(opIdState(rig.lastSubmission), 'carried', '前置：在途登记在场、读取携带 operationId');
    // 读取替身回带终局回执的成功帧；只在接下来 1 次通知时抛错的 store 监听器。
    rig.remote.state = (submission) => {
      rig.lastSubmission = submission;
      return Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [], receipt: { state: 'accepted' } } });
    };
    let left = 1;
    const off = rig.model.store.subscribe(() => {
      if (left > 0) { left -= 1; throw new Error('listener boom'); }
    });
    const unhandledBefore = unhandled.length;
    await nextPoll(rig, flush);
    await settled();
    off();
    const afterFirst = opIdState(rig.lastSubmission);
    await nextPoll(rig, flush);
    await settled();
    assert.deepEqual({
      unhandled: unhandled.length - unhandledBefore, logged: errors.length, afterFirst, afterSecond: opIdState(rig.lastSubmission)
    }, { unhandled: 0, logged: 1, afterFirst: 'carried', afterSecond: 'absent' },
    '监听器抛错：无未处理拒绝、记录一条；回执照常吸收——第二次读取不再携带 operationId（修前未处理拒绝 1、第二次仍 carried）');
    assert.ok(errors[0].includes('listener boom'), `记录带上监听器抛出的错误（${errors[0]}）`);
    rig.model.dispose();
  } finally {
    process.off('unhandledRejection', onUnhandled);
    console.error = originalError;
  }
});

test('J23j（面板会话登记的补读承接，设计 §4.2）：notePanelSession 触发的补读在 remote.state 同步抛错时不向挂载处抛出，只记录；恢复后轮询照常读取', async () => {
  // 修前红：补读 `poll()` 无保护，`remote.state` 同步抛错外逸到面板挂载处。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[dsh-async-tools] ask state read handling failed')) errors.push(args.map(String).join(' '));
    else originalError(...args);
  };
  try {
    const rig = await makeExtendRig(product, intervals, flush);
    assert.ok(rig.own.length === 1, '前置：开关已开、轮询槽已武装');
    delete rig.remote.state;
    let thrown = null;
    try {
      rig.model.actions.notePanelSession('s2');
    } catch (error) { thrown = error; }
    assert.equal(thrown, null, '补读抛错不向挂载处外逸（修前：remote.state is not a function 冒到调用处）');
    await flush();
    assert.equal(errors.length, 1, '记录恰一条');
    assert.ok(errors[0].includes('remote.state is not a function'), `记录带上原错误（${errors[0]}）`);
    // 恢复 state 方法后轮询照常读取（新会话已进观察集，两次读取各自发出）。
    const reads = [];
    rig.remote.state = (submission) => { reads.push(submission.sessionId); return Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [] } }); };
    await nextPoll(rig, flush);
    assert.deepEqual([...reads].sort(), ['s1', 's2'], '恢复后轮询对两个观察会话各读一次');
    assert.equal(errors.length, 1, '恢复后不再记录');
    rig.model.dispose();
  } finally {
    console.error = originalError;
  }
});

test('J23k（帧合并先于读取处理求值，设计 §4.2）：mergeFrames 抛错——读取未应用、在途回执不吸收（下一次读取仍携带 operationId）、原始错误被记录、无未处理拒绝', async () => {
  // 设计 §3.2 改动 12：settle 先求值 mergeFrames、再进 try／finally——合并抛错时
  // 读取未应用，回执也不吸收（合并挪进 try 则 finally 把回执吸走，在途登记被撤销、
  // 随后的读取不再核对它）。装置：读取替身回一个 items 取值即抛的帧——settle 登记
  // 回执只读 value.receipt，合并帧时取 items 才抛。
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[dsh-async-tools] ask state read handling failed')) errors.push(args.map(String).join(' '));
    else originalError(...args);
  };
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(String(reason?.message ?? reason)); };
  process.on('unhandledRejection', onUnhandled);
  const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  try {
    const rig = await makeExtendRig(product, intervals, flush);
    rig.remote.extend = () => Promise.resolve({ ok: true });
    rig.model.actions.extendSession('s1', () => {});
    await flush();
    assert.equal(opIdState(rig.lastSubmission), 'carried', '前置：在途登记在场、读取携带 operationId');
    const serverNowBefore = rig.model.store.getSnapshot().serverNow;
    rig.remote.state = (submission) => {
      rig.lastSubmission = submission;
      const frame = { serverNow: 20_000, receipt: { state: 'accepted' } };
      Object.defineProperty(frame, 'items', {
        enumerable: true, get() { throw new Error('merge boom'); }
      });
      return Promise.resolve({ ok: true, value: frame });
    };
    const unhandledBefore = unhandled.length;
    await nextPoll(rig, flush);
    await settled();
    assert.deepEqual({
      unhandled: unhandled.length - unhandledBefore, logged: errors.length,
      serverNow: rig.model.store.getSnapshot().serverNow, afterFirst: opIdState(rig.lastSubmission)
    }, { unhandled: 0, logged: 1, serverNow: serverNowBefore, afterFirst: 'carried' },
    '合并抛错：读取未应用、链末记录一条、无未处理拒绝');
    assert.ok(errors[0].includes('merge boom'), `记录的是合并抛出的原始错误（${errors[0]}）`);
    await nextPoll(rig, flush);
    await settled();
    assert.equal(opIdState(rig.lastSubmission), 'carried',
      '合并不在 try 内：回执未被吸收，下一次读取仍携带 operationId（挪进 try 则为 absent）');
    assert.equal(unhandled.length - unhandledBefore, 0, '第二次读取同样无未处理拒绝');
    rig.model.dispose();
  } finally {
    process.off('unhandledRejection', onUnhandled);
    console.error = originalError;
  }
});

// ---------------------------------------------------------------------------
// 无题消隐（ASK-PANEL-EMPTY-01，设计 4.3；需求 5.7.7「不保留面板入口或会话提醒」、
// :467「无已知题的读取失败不生成一张问题卡」）：接管开启、本会话无题、无 lost／
// undelivered、无待处理故障且不在延迟撤下窗口 → dock 内不再有 .ats-ask-panel，只留
// 播报区（live region 须常驻，首题到来靠文本变化触发朗读）；面板与播报区是同一
// Fragment 下位置稳定、带 key 的兄弟节点，形态切换不重建播报区节点。延迟窗口活到
// 定时器到期，不再被窗口内的下一次 poll 截断。装置：J52 同款手控定时器／可控 state
// 兑现，经 product.apply 注册 dock entry 后以 entry.renderFn 渲染面板。
// ---------------------------------------------------------------------------

/** 无题消隐用例的共用装置（每个用例各建一份，互不继承状态）。 */
async function makeAskPanelRig() {
  const react = makeMiniReact();
  const pendingTimers = new Map();
  let timerSeq = 0;
  const pollFns = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { pollFns.push({ fn, ms }); return pollFns.length; },
    clearInterval: () => {},
    // 手控定时器：放行即从在途表移除（与真实 setTimeout 到期后不再可撤一致）。
    setTimeout: (fn) => {
      timerSeq += 1;
      const id = timerSeq;
      pendingTimers.set(id, () => { pendingTimers.delete(id); fn(); });
      return id;
    },
    clearTimeout: (id) => { pendingTimers.delete(id); }
  });
  const pendingState = [];
  const askRemoteNs = { state: () => new Promise((res) => { pendingState.push(res); }) };
  const fakeAgentPresets = { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
  const scopeListeners = [];
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListeners.push(fn); return () => {}; },
    mutate: async () => true
  };
  const published = [];
  const withdrawn = [];
  let publishSeq = 0;
  const makePublish = () => (interaction, delegate) => {
    publishSeq += 1;
    const entry = { seq: publishSeq, interaction, delegate };
    published.push(entry);
    return () => { withdrawn.push(entry); };
  };
  const registrations = [];
  const ctx = {
    configForms: {
      get: () => scope,
      whileServed: (entries, fn) => { const off = fn(); return () => off?.(); }
    },
    slots: {
      inject: (slot, factory) => { const off = factory(); return () => off?.(); },
      register: (meta, renderFn) => { registrations.push({ meta, renderFn }); return () => {}; }
    },
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': askRemoteNs, agentPresets: fakeAgentPresets } }),
    locale: { register: () => () => {} },
    uiSession: { registerPendingInteraction: () => makePublish() },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); }
  };
  product.apply(ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  await flush();
  const entry = registrations.find((reg) => reg.meta.name === 'conversation.input.dock');
  assert.ok(entry !== undefined, '装置：input.dock 槽 entry 注册在场');
  const model = entry.meta.inject().ask;
  let resolveCursor = 0;
  const resolve = async (frame) => {
    for (; resolveCursor < pendingState.length; resolveCursor += 1) pendingState[resolveCursor](frame);
    await flush();
  };
  return {
    react, product, model, entry, pendingState, pendingTimers, published, withdrawn,
    en: product.DICTIONARIES.en,
    renderPanel: (sessionId = 's1') => react.render(() => entry.renderFn({ sessionId, ...entry.meta.inject() })),
    it: (batchId, questionId, sessionId, expiresAt, options = []) => ({
      batchId, questionId, sessionId, question: `题 ${questionId}`, options,
      multiSelect: false, receivedAt: 0, expiresAt, phase: 'open'
    }),
    /** 兑现全部在途读取（替身 state 忽略 envelope，多路同帧）。 */
    resolve,
    /** 驱动一次轮询并兑现全部在途读取。 */
    pollAndResolve: async (frame) => { pollFns[0].fn(); await flush(); await resolve(frame); },
    fireAllTimers: async () => {
      for (const fire of [...pendingTimers.values()]) fire();
      await flush();
    },
    /** 切换接管开关（经设置 scope 的订阅回调走 applyConfig）。 */
    setTakeover: async (on) => {
      snap = { status: 'ready', value: { askTakeover: on }, user: {} };
      scopeListeners.forEach((fn) => fn());
      await flush();
    },
    /** 树内字符串收集（makeMiniReact 的 children 在元素顶层，两处都要走）。 */
    textsOf: (node) => {
      const parts = [];
      (function walk(node2) {
        if (Array.isArray(node2)) { node2.forEach(walk); return; }
        if (typeof node2 === 'string') { parts.push(node2); return; }
        if (node2?.props?.children) walk(node2.props.children);
        if (node2?.children) walk(node2.children);
      })(node);
      return parts.join(' ');
    },
    /** 从 AskPanel 返回树取面板 div（无题形态为 undefined）。 */
    panel: panelOf,
    /** 断言「仅含播报区的 Fragment」（面板位为 false；不是 div.ats-ask-panel、也不是
     *  null），展开 AskAnnouncer 核对 span.ats-ask-sr[role=status] 后返回该 span。 */
    assertAnnouncerOnly: (node, label) => {
      assert.ok(node !== null && node !== undefined, `${label}：返回树非 null`);
      assert.ok(isAnnouncerOnlyTree(product, node),
        `${label}：Fragment[false, AskAnnouncer(key announcer)]——无 .ats-ask-panel、播报区位置 [1] 不变`);
      const span = react.render(() => product.AskAnnouncer(announcerAt(node).props));
      assert.equal(span.type, 'span', `${label}：播报区是 span`);
      assert.equal(span.props.className, 'ats-ask-sr', `${label}：播报区带视觉隐藏类`);
      assert.equal(span.props.role, 'status', `${label}：播报区 role=status`);
      return span;
    },
    /** 断言「面板＋播报区」形态（Fragment[div.ats-ask-panel(key panel), AskAnnouncer(key announcer)]）
     *  并返回面板 div。 */
    assertPanelWithAnnouncer: (node, label) => {
      assert.ok(isPanelWithAnnouncerTree(product, node),
        `${label}：Fragment[div.ats-ask-panel(key panel), AskAnnouncer(key announcer)]——播报区仍在其稳定位置 [1]`);
      return panelOf(node);
    }
  };
}

test('J-EMPTY-1：冷启动、无题、空读成功 → 无面板、只留播报区；面板渲染函数仍登记观察会话并发起来读（ASK-PANEL-EMPTY-01，修前红）', async () => {
  const rig = await makeAskPanelRig();
  // 首读在途（尚无任何成功读取）：面板不渲染（需求 5.7.7「正在读取」限定已打开的面板）。
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '首读在途');
  assert.equal(rig.pendingState.length, 1, '面板渲染函数登记观察会话后 poll 真的发了读取（不只看观察集身份）');
  // 空读成功落账 → 仍无面板；不发布载体、不排延迟定时器、无窗口。
  await rig.resolve({ ok: true, value: { serverNow: 1000, items: [] } });
  const afterEmpty = rig.renderPanel('s1');
  rig.assertAnnouncerOnly(afterEmpty, '空读成功后');
  assert.ok(!rig.textsOf(afterEmpty).includes(rig.en['ask.empty']), '无题时没有空态行（空态收尾只在延迟撤下窗口内）');
  assert.equal(rig.published.length, 0, '空读不发布载体');
  assert.equal(rig.pendingTimers.size, 0, '无延迟撤下定时器');
  assert.deepEqual(rig.model.store.getSnapshot().lingerBySession, {}, 'lingerBySession 为空（从未有在等题的会话不进窗口）');
  assert.ok(rig.pendingState.length >= 1, '登记后 poll 真的发了读取');
  rig.model.dispose();
});

test('J-EMPTY-2：延迟撤下窗口——窗口内仍渲染空态、窗口内再空读不截断、到期自行 notify 后只剩播报区、窗口内关闭开关复位（ASK-PANEL-EMPTY-01，修前红）', async () => {
  const rig = await makeAskPanelRig();
  rig.renderPanel('s1');
  await rig.resolve({ ok: true, value: { serverNow: 5000, items: [rig.it('b1', 'q1', 's1', 9000)] } });
  const withQuestion = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '有在等题');
  assert.equal(rig.published.length, 1, '有在等题发布一枚载体');
  assert.deepEqual(rig.model.store.getSnapshot().lingerBySession, {}, '前置：无窗口');

  // 全清（面板当时打开）→ 延迟撤下窗口武装：面板照常渲染、空态收尾行可见。
  await rig.pollAndResolve({ ok: true, value: { serverNow: 6000, items: [] } });
  const inWindow = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '窗口内');
  assert.ok(rig.textsOf(inWindow).includes(rig.en['ask.empty']), '窗口内空态收尾行可见（ask.empty）');
  assert.equal(rig.model.store.getSnapshot().lingerBySession.s1, true, 'lingerBySession.s1 置位（窗口投影）');
  assert.equal(rig.withdrawn.length, 0, '窗口内载体不撤');
  assert.equal(rig.pendingTimers.size, 1, '一枚延迟撤下定时器在途');

  // 窗口内再 poll 兑现空帧（真实节奏下必发生）：窗口不截断、定时器不重排。
  await rig.pollAndResolve({ ok: true, value: { serverNow: 6500, items: [] } });
  const inWindowAgain = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '窗口内再空读');
  assert.ok(rig.textsOf(inWindowAgain).includes(rig.en['ask.empty']), '窗口内再空读：空态收尾行仍可见');
  assert.equal(rig.model.store.getSnapshot().lingerBySession.s1, true, '窗口内再空读：lingerBySession.s1 保持');
  assert.equal(rig.pendingTimers.size, 1, '窗口内再空读：仍是一枚定时器在途');
  assert.equal(rig.withdrawn.length, 0, '窗口内再空读：载体仍不撤');
  assert.equal(rig.published.length, 1, '窗口内再空读：不重发载体');

  // 定时器到期在 applyRead 之外发生 → 回调自行 notify：订阅驱动的重渲读到窗口已清、
  // 面板只剩播报区（不等下一次 poll）。
  let notified = 0;
  let rerendered = null;
  const off = rig.model.store.subscribe(() => { notified += 1; rerendered = rig.renderPanel('s1'); });
  await rig.fireAllTimers();
  off();
  assert.equal(rig.withdrawn.length, 1, '窗口到期载体撤下');
  assert.deepEqual(rig.model.store.getSnapshot().lingerBySession, {}, '窗口到期 lingerBySession 清位');
  assert.equal(notified, 1, '定时器到期自行 notify 恰一次');
  rig.assertAnnouncerOnly(rerendered, '窗口过后（订阅驱动重渲）');
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '窗口过后（直调）');
  assert.equal(rig.pendingTimers.size, 0, '定时器已清');

  // 窗口内关闭开关 → 窗口投影复位、在途定时器清空、载体立即撤、面板退 null。
  await rig.pollAndResolve({ ok: true, value: { serverNow: 7000, items: [rig.it('b2', 'q2', 's1', 99000)] } });
  assert.equal(rig.published.length, 2, '窗口过后再出题 → 载体重新发布');
  await rig.pollAndResolve({ ok: true, value: { serverNow: 7500, items: [] } });
  assert.equal(rig.model.store.getSnapshot().lingerBySession.s1, true, '前置：窗口重新武装');
  assert.equal(rig.pendingTimers.size, 1, '前置：定时器在途');
  await rig.setTakeover(false);
  assert.deepEqual(rig.model.store.getSnapshot().lingerBySession, {}, '窗口内关闭开关 → lingerBySession 复位');
  assert.equal(rig.pendingTimers.size, 0, '窗口内关闭开关 → 在途定时器清空');
  assert.equal(rig.withdrawn.length, 2, '窗口内关闭开关 → 在册载体立即撤下');
  assert.equal(rig.renderPanel('s1'), null, '窗口内关闭开关 → 面板退 null');
  rig.model.dispose();
});

test('J-EMPTY-3：窗口过后再出新题 → 面板重挂、载体重发、草稿由模型还原；窗口内再出新题 → 定时器取消、载体不撤不重发（ASK-PANEL-EMPTY-01，修前红）', async () => {
  const rig = await makeAskPanelRig();
  rig.renderPanel('s1');
  await rig.resolve({ ok: true, value: { serverNow: 5000, items: [rig.it('b1', 'q1', 's1', 9000)] } });
  await rig.pollAndResolve({ ok: true, value: { serverNow: 6000, items: [] } });
  assert.equal(rig.model.store.getSnapshot().lingerBySession.s1, true, '前置：窗口武装');
  await rig.fireAllTimers();
  assert.equal(rig.withdrawn.length, 1, '前置：窗口到期载体撤下');
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '前置：窗口过后');

  // 窗口过后再出新题（新批 b2）：面板重新渲染、载体重新发布；草稿从模型还原。
  const q9 = rig.it('b2', 'q9', 's1', 99000, [{ label: 'a' }, { label: 'b' }]);
  rig.model.actions.noteDraft(q9, { selected: [1], custom: false });
  await rig.pollAndResolve({ ok: true, value: { serverNow: 7000, items: [q9] } });
  const rehung = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '窗口过后再出题');
  assert.equal(rig.published.length, 2, '窗口过后再出题 → s1 载体再发布一枚');
  assert.equal(rig.withdrawn.length, 1, '新发布的载体不撤');
  const bodyEl = rehung.children.find((child) => child?.props?.id === 'ats-ask-panel-s1');
  const itemEl = bodyEl.children.find((child) => child?.type === rig.product.AskItem && child.props.item?.questionId === 'q9');
  assert.ok(itemEl !== undefined, '新题以 AskItem 渲染');
  rig.react.render(() => rig.product.AskItem(itemEl.props));
  const optionStates = () => rig.react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-opts').children
    .filter((n) => n?.type === 'button' && n?.props?.role !== undefined)
    .map((n) => n.props['aria-checked'] === 'true');
  assert.deepEqual(optionStates(), [false, true], '重挂后草稿由模型还原（第二项选中）');

  // 窗口内再出新题（新批 b3）：面貌未变（waiting→waiting）→ 取消在途延迟撤下，
  // 载体不撤不重发；定时器已清，放行也无到期误撤。
  await rig.pollAndResolve({ ok: true, value: { serverNow: 7500, items: [] } });
  assert.equal(rig.model.store.getSnapshot().lingerBySession.s1, true, '前置：窗口武装');
  assert.equal(rig.pendingTimers.size, 1, '前置：定时器在途');
  const publishedBefore = rig.published.length;
  const withdrawnBefore = rig.withdrawn.length;
  await rig.pollAndResolve({ ok: true, value: { serverNow: 8000, items: [rig.it('b3', 'q3', 's1', 99000)] } });
  const inWindowNew = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '窗口内再出题');
  const itemIds = (panel) => (panel.children.find((child) => child?.props?.id === 'ats-ask-panel-s1')?.children ?? [])
    .filter((child) => child?.type === rig.product.AskItem).map((child) => child.props.item?.questionId);
  assert.deepEqual(itemIds(inWindowNew), ['q3'], '窗口内再出题 → 新题在场（AskItem 按题渲染）');
  assert.ok(!rig.textsOf(inWindowNew).includes(rig.en['ask.empty']), '窗口内再出题 → 无空态行');
  assert.notEqual(rig.model.store.getSnapshot().lingerBySession.s1, true, '窗口内再出题 → lingerBySession 清位');
  assert.equal(rig.pendingTimers.size, 0, '窗口内再出题 → 在途定时器取消');
  assert.equal(rig.published.length, publishedBefore, '窗口内再出题 → 不重发载体');
  assert.equal(rig.withdrawn.length, withdrawnBefore, '窗口内再出题 → 不撤在用载体');
  await rig.fireAllTimers();
  assert.equal(rig.withdrawn.length, withdrawnBefore, '无残留定时器到期误撤');
  assert.deepEqual(itemIds(rig.panel(rig.renderPanel('s1'))), ['q3'], '题目仍在面板');
  rig.model.dispose();
});

test('J-EMPTY-4：故障档不消隐——有过成功读取后的读取失败、服务缺席、加时无在窗批、所属会话的动作失败照常渲染；首读失败且从未成功读过 → 仅播报区（ASK-PANEL-EMPTY-01 不变式；对照项修前红）', async () => {
  const rig = await makeAskPanelRig();
  // 对照：首次读取失败且从未成功读过（fetchedAt===0）→ 仅播报区（与 J-EMPTY-1／J60 一致）。
  rig.renderPanel('s1');
  await rig.resolve(undefined);
  assert.equal(rig.model.store.getSnapshot().callFailed, 'state', '前置：读取失败档');
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '首读失败（fetchedAt=0）');
  // 空读成功（fetchedAt !== 0）→ 仍仅播报区。
  await rig.pollAndResolve({ ok: true, value: { serverNow: 1000, items: [] } });
  assert.notEqual(rig.model.store.getSnapshot().fetchedAt, 0, '前置：已有成功读取');
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '空读成功');
  // 有过成功读取后的读取失败（无题）→ 面板在场、读取失败行可见。
  await rig.pollAndResolve(undefined);
  const stateFailed = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '有过成功读取后的失败');
  assert.ok(rig.textsOf(stateFailed).includes(rig.en['ask.stateFailed']), '读取失败行在场（ask.stateFailed）');
  assert.ok(rig.textsOf(stateFailed).includes(rig.en['ask.submitBlocked']), '状态未核实关提交入口行在场');
  // 服务缺席（回执证实 gateway/invocation-unavailable）→ 面板在场、ask.unavailable 可见。
  await rig.pollAndResolve({ ok: false, error: { code: 'gateway/invocation-unavailable' } });
  const gone = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '服务缺席');
  assert.ok(rig.textsOf(gone).includes(rig.en['ask.unavailable']), '服务缺席行在场（ask.unavailable）');
  // 恢复：空读成功 → 无面板。
  await rig.pollAndResolve({ ok: true, value: { serverNow: 2000, items: [] } });
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '恢复后');
  // 加时无在窗批（直改快照：extend 链路由 J23e／E7 锚定）→ 面板在场、行可见。
  const live = rig.model.store.getSnapshot();
  live.extendNoWaitingSession = 's1';
  const noWaiting = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '加时无在窗批');
  assert.ok(rig.textsOf(noWaiting).includes(rig.en['ask.extendNoWaiting']), '加时无在窗批行在场（ask.extendNoWaiting）');
  // 所属会话的动作失败（直改快照：提交链路由 J23 锚定）→ 面板在场；他方会话不冒充。
  live.extendNoWaitingSession = null;
  live.callFailed = 'submit';
  live.lastActionSession = 's1';
  const actionFailed = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '所属会话动作失败');
  assert.ok(rig.textsOf(actionFailed).includes(rig.en['ask.callFailed']), '动作失败行在场（ask.callFailed）');
  rig.renderPanel('s2');
  rig.assertAnnouncerOnly(rig.renderPanel('s2'), '他方会话（动作失败不冒充）');
  rig.model.dispose();
});

test('J-EMPTY-5：面板收起时全清 → 立即撤下、无窗口、只剩播报区（ASK-PANEL-EMPTY-01，修前红）', async () => {
  const rig = await makeAskPanelRig();
  rig.renderPanel('s1');
  await rig.resolve({ ok: true, value: { serverNow: 5000, items: [rig.it('b1', 'q1', 's1', 9000)] } });
  assert.equal(rig.published.length, 1, '前置：有在等题发布一枚载体');
  rig.model.actions.togglePanel('s1', true);
  assert.equal(rig.model.store.getSnapshot().panelCollapsedBySession.s1, true, '前置：面板收起');
  await rig.pollAndResolve({ ok: true, value: { serverNow: 6000, items: [] } });
  const span = rig.assertAnnouncerOnly(rig.renderPanel('s1'), '收起态全清后');
  // 播报文本保留上一条（announceBySession 只在新题到来时替换）：live region 常驻、
  // 文本不变，不触发新的朗读。
  assert.equal(String(span.children), rig.en['ask.announceOne'].replace('{题数}', '1'),
    '播报区 span 在场，文本仍是上一条播报');
  assert.equal(rig.withdrawn.length, 1, '收起态全清 → 载体立即撤下（无延迟窗口）');
  assert.equal(rig.pendingTimers.size, 0, '无延迟撤下定时器');
  assert.deepEqual(rig.model.store.getSnapshot().lingerBySession, {}, 'lingerBySession 为空（无窗口）');
  rig.model.dispose();
});

test('J-EMPTY-6：窗口到期回调里 store 监听器抛错——撤下载体与窗口清位已先行完成、异常不吞（实现盲审 S1）', async () => {
  const rig = await makeAskPanelRig();
  rig.renderPanel('s1');
  await rig.resolve({ ok: true, value: { serverNow: 5000, items: [rig.it('b1', 'q1', 's1', 9000)] } });
  await rig.pollAndResolve({ ok: true, value: { serverNow: 6000, items: [] } });
  assert.equal(rig.pendingTimers.size, 1, '前置：窗口武装、定时器在途');
  // notify 不保护监听器（与 poll 路径的链末承接不同）：回调把撤下与清位放在 notify
  // 之前，监听器抛错只影响本次通知，不留下多挂一个轮询间隔的载体。
  let boomed = 0;
  const off = rig.model.store.subscribe(() => {
    if (boomed === 0) { boomed += 1; throw new Error('listener boom'); }
  });
  await assert.rejects(rig.fireAllTimers(), /listener boom/, '监听器抛错不被吞，仍向上抛');
  off();
  assert.equal(boomed, 1, '前置：监听器确实在到期回调里被调用');
  assert.equal(rig.withdrawn.length, 1, '监听器抛错不跳过撤下：载体已撤');
  assert.deepEqual(rig.model.store.getSnapshot().lingerBySession, {}, '窗口投影已清位');
  assert.equal(rig.pendingTimers.size, 0, '定时器已清');
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '到期后');
  rig.model.dispose();
});
