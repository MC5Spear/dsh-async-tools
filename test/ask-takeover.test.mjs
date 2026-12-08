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

// 独立转录的已核准原文：逐字检查通知正文，防止措辞漂移。夹具不取自运行时词典，
// 也不随实现追加句子；改动须先经需求原文核准。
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

hostTest('J7b（ASK-TRANSCRIPT-STATUS-01）：到期与不答各恰一条可辨认状态、先于工具结果可观察、不算用户答案或许可——同批「已答＋不答＋到期」只发一条状态通知且三种题各有归属；通知在任何 await 之前已在收件箱；到期后补选不答只按 4.4 发迟到通知、不重发初次状态；只读读取能区分到期（留列、phase=expired）与不答（离场）', async () => {
  for (const agentLang of ['en', 'zh']) {
    const agent = fakeAgent();
    const { registry, timer } = makeRegistry({ agentLang });
    const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2'), Q('q3')]), agent);
    const { items } = registry.stateItems();
    const batchId = items[0].batchId;
    registry.submitAnswer({ batchId, questionId: 'q1', selected: [1] });
    registry.submitIgnore({ batchId, questionId: 'q2' });
    assert.equal(agent.injectCalls.length, 0, `${agentLang}：未到期不发状态通知`);
    timer.fire(0);
    // 同步核对：定时器回调返回时（任何 await 之前）通知已在收件箱——它先于工具
    // 结果的结算进入宿主通道；首个实际模型输入里状态与空答案结果同批到场。
    const notices = agent.injectCalls.filter((m) => m.source?.kind === ASK_STATUS_SOURCE);
    assert.equal(notices.length, 1, `${agentLang}：恰一条状态通知（按批聚合）`);
    assert.ok(agent.inbox.nextStep.includes(notices[0]), `${agentLang}：通知已在收件箱（先于结果可观察）`);
    const text = notices[0].content[0].text;
    const lines = text.split('\n\n');
    assert.equal(lines.length, 2, `${agentLang}：逐题两行（q2 不答、q3 到期），已答的 q1 不出行`);
    assert.equal(lines[0], STATUS_TEXT[agentLang].skip('q2'), `${agentLang}：不答行＝独立转录的已核准原文`);
    assert.equal(lines[1], STATUS_TEXT[agentLang].timeout('q3'), `${agentLang}：到期行＝独立转录的已核准原文`);
    // 已核准原文用第一行区分不答与到期（到期是等待窗口结束，不是用户选择不答），
    // 不追加表外边界句；来源标记与 answers 为空共同承担「不算用户发言或许可」。
    assert.notEqual(lines[0].split('\n')[0], lines[1].split('\n')[0],
      `${agentLang}：两种状态的定性句不同`);
    if (agentLang === 'zh') {
      assert.ok(!text.includes('这不是许可') && !text.includes('这不是用户选择不答'),
        '中文状态通知不得追加未获核准的边界句');
    } else {
      assert.ok(!/not permission|not the user choosing to skip/i.test(text),
        '英文状态通知不得追加未获核准的边界句');
    }
    assert.ok(!/grants? permission|授予许可|视为许可|构成许可/i.test(text), `${agentLang}：不授予许可`);
    assert.equal(notices[0].source.system, true, `${agentLang}：source 标系统`);
    assert.equal(notices[0].source.form, 'system-notice', `${agentLang}：form=system-notice`);
    assert.notEqual(notices[0].source.kind, USER_MESSAGE_SOURCE, `${agentLang}：与用户发言来源互斥`);
    const settled = await pending;
    assert.deepEqual(settled.answers, [{ id: 'q1', selected: ['选项二'], custom: undefined }],
      `${agentLang}：answers 只有真实作答——不答与到期不出答案项、不写 custom`);
    // 只读读取：到期题留列（phase=expired、仍可补答）；不答题离场——两类可区分。
    const after = registry.stateItems();
    assert.deepEqual(after.items.map((it) => it.questionId), ['q3'], `${agentLang}：到期题留列、不答题离场`);
    assert.equal(after.items[0].phase, 'expired', `${agentLang}：到期题标 expired`);
    assert.equal(registry.submitLate({ batchId, questionId: 'q2', kind: 'ignore' }), 'gone',
      `${agentLang}：不答题没有补答入口`);
    // 到期后补选不答：只发迟到通知（4.4），不重发初次状态；最后一道未定题落定后批次出列。
    assert.equal(registry.submitLate({ batchId, questionId: 'q3', kind: 'ignore' }), 'late');
    assert.equal(agent.injectCalls.filter((m) => m.source?.kind === ASK_STATUS_SOURCE).length, 1,
      `${agentLang}：初次状态不重复发送`);
    assert.equal(agent.injectCalls[agent.injectCalls.length - 1].source.kind, LATE_ANSWER_SOURCE,
      `${agentLang}：到期后不答走迟到作答通知`);
    assert.deepEqual(registry.stateItems().items, [], `${agentLang}：全部落定后批次出列`);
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

hostTest('J12：迟到忽略 → 通知形正文 = ask.lateIgnore 模板；两通道同步抛错且无在册证据 → 接受未知、题不回滚、不重试', async () => {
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

  // inject 抛错（运行中通道）且收件箱无在册证据：接受未知——消息可能已入箱后
  // 被领取，缺席不能证明没收下；不回滚、不提供重试，避免重复通知。
  const broken = fakeAgent('s-broken');
  broken.inject = () => { throw new Error('agent gone'); };
  const pending2 = registry.take(makeRequest(broken, [Q('q3')]), broken);
  // 批 1 的 q2 仍 open——stateItems 混着两批的题，必须按 questionId 寻址。
  const q3Item = registry.stateItems().items.find((item) => item.questionId === 'q3');
  timer.fire(1);
  await pending2;
  assert.equal(
    registry.submitLate({ batchId: q3Item.batchId, questionId: 'q3', kind: 'answer', selected: [0] }),
    'unconfirmed', 'inject 抛错且无在册证据返回 unconfirmed（接受未知）'
  );
  assert.equal(
    registry.stateItems().items.some((item) => item.questionId === 'q3'), false,
    'unconfirmed 后 q3 按已落定出列（不回滚，避免重复投递）'
  );

  // followup 抛错（空闲通道）同判：接受未知、不回滚。
  const broken2 = fakeAgent('s-broken2', { status: 'idle' });
  broken2.followup = () => { throw new Error('agent gone idle'); };
  const pending3 = registry.take(makeRequest(broken2, [Q('q4')]), broken2);
  const q4Item = registry.stateItems().items.find((item) => item.questionId === 'q4');
  timer.fire(2);
  await pending3;
  assert.equal(
    registry.submitLate({ batchId: q4Item.batchId, questionId: 'q4', kind: 'answer', selected: [0] }),
    'unconfirmed', 'followup 抛错且无在册证据返回 unconfirmed（两通道一个口径）'
  );
  assert.equal(
    registry.stateItems().items.some((item) => item.questionId === 'q4'), false,
    'unconfirmed 后 q4 同样按已落定出列'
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
  //    state 也不再把会话留在服务端全局，envelope 携会话身份。发现读取 discover
  //    （ASK-SESSION-DISCOVERY-022）同为 submission 单参，载荷只有 action。
  assert.match(AskTakeoverService.prototype.state.toString(), /\bstate\(submission\)\s*{/, 'state(submission)');
  assert.match(AskTakeoverService.prototype.answer.toString(), /\banswer\(submission\)\s*{/, 'answer(submission)');
  assert.match(AskTakeoverService.prototype.ignore.toString(), /\bignore\(submission\)\s*{/, 'ignore(submission)');
  assert.match(AskTakeoverService.prototype.extend.toString(), /\bextend\(submission\)\s*{/, 'extend(submission)');
  assert.match(AskTakeoverService.prototype.discover.toString(), /\bdiscover\(submission\)\s*{/, 'discover(submission)');

  // ② 客户端 ASK_REMOTE 描述符：wire 名与方法集逐字镜像。
  let loaded;
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react'
    ? { createElement: () => null, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: () => ({ current: null }), useReducer: () => [new Set(), () => {}], useSyncExternalStore: () => null }
    : {}));
  assert.equal(product.ASK_NAMESPACE, 'async-tools-ask', '命名空间三同串之一');
  // C4 起描述符表还承载 goal／token-stop 命名空间（同有 state 方法）；本表只看 ask 五条。
  const methods = Object.fromEntries(
    product.ASK_REMOTE.descriptors
      .filter((descriptor) => descriptor.namespace === 'async-tools-ask')
      .map((descriptor) => [descriptor.method, descriptor]));
  assert.deepEqual(Object.keys(methods).sort(), ['answer', 'discover', 'extend', 'ignore', 'state'],
    '五方法描述符齐（state/answer/ignore/extend＋发现读取 discover）');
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
  // 题目已有答案）。区分字段只供诊断：客户端对两种 gone 显示同一行（J82d）。
  const decided = await service.answer(envelope('answer', agent.id, registry,
    { batchId, questionId: 'q1', selected: [0] }));
  assert.deepEqual(decided, { outcome: 'gone' }, '已落定题：普通 gone，不带 undelivered');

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
    '已落定题 → 普通 gone（不带 undelivered；客户端显示同一行）'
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
  // effect 内同步 setState 的重渲标记（设计 §8.0「模拟被动阶段」）：外层 render 拿到
  // 的树是首帧，effect 触发的重渲已经写入 __lastTree；外层不得用首帧覆盖它，否则
  // 「effect 里 setState」的组件（如 AskItem 的 answerRejected→attempted）在替身里
  // 永远读不到稳定后的树。真实 React 中该重渲发生在提交之后，替身返回最新树。
  let rerendered = false;
  // 只读展开进行中的深度（见 peek）：期间 effect 不跑、外部存储不订阅、setter 不重渲。
  let peeking = 0;
  function begin() { cursor = 0; }
  function runCurrent(fn, instanceHooks) {
    if (fn === null || fn === undefined) throw new Error('shim：没有当前组件');
    // 事件处理器可能在别的组件渲染之后才被调用：按该实例自己的 hook 槽重跑，
    // 不能借全局 hooks（那是最近一次渲染的组件）。effect 内的同步重渲也要在
    // 返回时恢复外层 hooks，外层渲染才能继续用它的槽。
    const outerHooks = hooks;
    const outerCurrent = current;
    if (instanceHooks !== undefined) hooks = instanceHooks;
    current = fn;
    begin();
    try {
      react.__lastTree = fn();
    } finally {
      hooks = outerHooks;
      current = outerCurrent;
    }
    rerendered = true;
    return react.__lastTree;
  }
  // 持久渲染（设计 §6／§8.0）：renderKept(token, fn) 按 token 保留 hooks——跨多次
  // renderKept 调用 useRef/useState 不重置（AskPanel 的焦点落定父级要在前后两帧
  // 之间比较键集）。render(fn) 仍是每次全新实例。
  const kept = new Map();
  // 最近一次 render() 的组件函数与其 hook 槽：__rerender 按它重跑同一实例。
  let lastRender = null;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: (initial) => {
      const slot = cursor; cursor += 1;
      const mine = hooks;
      const owner = current;
      mine[slot] = mine[slot] ?? initial;
      return [mine[slot], (value) => {
        if (peeking > 0) return;
        mine[slot] = typeof value === 'function' ? value(mine[slot]) : value;
        if (owner !== null) runCurrent(owner, mine);
      }];
    },
    useReducer: (reducer, initial) => {
      const slot = cursor; cursor += 1;
      const mine = hooks;
      const owner = current;
      if (mine[slot] === undefined) mine[slot] = initial;
      return [mine[slot], (action) => {
        if (peeking > 0) return;
        mine[slot] = reducer(mine[slot], action);
        if (owner !== null) runCurrent(owner, mine);
      }];
    },
    useRef: (initial) => {
      const slot = cursor; cursor += 1;
      hooks[slot] = hooks[slot] ?? { current: initial };
      return hooks[slot];
    },
    useEffect: (effect, deps) => {
      // 依赖语义（设计 §6／§8.0）：deps 缺席 → 每次渲染后都执行（先跑上一次的
      // 清理）——React 无依赖数组的 effect 按提交执行；deps 是数组 → run-once
      //（首渲染执行并存清理函数，重渲染不重跑；本项目带依赖的 effect 只关心该
      // 依赖的翻转，替身不比对依赖值）。清理函数存在 hook 槽里，__unmount 按挂载
      // 序统一运行。
      const slot = cursor; cursor += 1;
      if (peeking > 0) return;
      if (deps !== undefined && deps !== null) {
        if (hooks[slot] === undefined) {
          hooks[slot] = { running: true }; // 先占槽：effect 内同步 setState 重渲染不再重入
          // effect 内同步 setState 会重跑整个组件：重跑会用掉 cursor，必须恢复到
          // effect 前的钩子位置，外层渲染才能继续登记后续钩子（否则钩子错位）。
          const resume = cursor;
          hooks[slot].disposer = effect();
          cursor = resume;
          hooks[slot].running = false;
        }
        return;
      }
      const prev = hooks[slot];
      if (prev !== undefined && prev.running) return;
      if (prev !== undefined && typeof prev.disposer === 'function') prev.disposer();
      hooks[slot] = { running: true };
      const resume = cursor;
      hooks[slot].disposer = effect();
      cursor = resume;
      hooks[slot].running = false;
    },
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const slot = cursor; cursor += 1;
      if (hooks[slot] === undefined) hooks[slot] = peeking > 0 ? {} : { dispose: subscribe(() => {}) };
      return getSnapshot();
    },
    Fragment: Symbol.for('react.fragment'),
    /** 渲染一个组件函数（props 闭包进 current；dispatch/重渲染都重跑它）——每次全新实例。 */
    render(fn) {
      current = fn;
      hooks = [];
      rerendered = false;
      react.__renderHooks = hooks; // __unmount 的对象：最近一次非持久渲染的实例
      lastRender = { fn, hooks };
      begin();
      const tree = current();
      if (!rerendered) react.__lastTree = tree;
      rerendered = false;
      return react.__lastTree;
    },
    /** 持久渲染：同一 token 复用 hooks（见上方说明）；setters 重渲染的也是该实例。 */
    renderKept(token, fn) {
      let k = kept.get(token);
      if (k === undefined) { k = { hooks: [] }; kept.set(token, k); }
      current = fn;
      hooks = k.hooks;
      rerendered = false;
      begin();
      const tree = current();
      if (!rerendered) react.__lastTree = tree;
      rerendered = false;
      return react.__lastTree;
    },
    __begin: begin,
    /** 只读展开：用一组一次性 hook 槽渲染一个组件的首帧——不跑 effect、不订阅、setter
     *  不重渲，也不动最近一次 render() 的实例与 __lastTree。用来把子组件的树挂进调用方
     *  的树里（面板树里的题卡）；该组件的副作用仍由 renderItem 的真实挂载驱动。 */
    peek(fn) {
      const outer = { hooks, current, tree: react.__lastTree, rerendered, cursor };
      hooks = [];
      current = fn;
      begin();
      peeking += 1;
      try {
        return fn();
      } finally {
        peeking -= 1;
        ({ hooks, current, rerendered, cursor } = outer);
        react.__lastTree = outer.tree;
      }
    },
    /** 按最近一次 render() 的那个实例重跑一遍：同一 props 对象、同一组 hook 槽——
     *  ref 与 state 保留，调用方改 props 对象的字段相当于父级传入新 props。只等价于
     *  同一实例的重渲：没有协调器，不比对子树，返回的是整棵新建的树。 */
    __rerender() {
      if (lastRender === null) throw new Error('shim：没有可重渲的实例');
      return runCurrent(lastRender.fn, lastRender.hooks);
    },
    /** 卸载最近一次 render() 的组件实例（不含 renderKept 的面板）：按挂载序运行
     *  effect 清理函数（一次性）。 */
    __unmount() {
      const list = [];
      for (const h of react.__renderHooks) if (h && typeof h.disposer === 'function') list.push(h.disposer);
      for (const h of react.__renderHooks) if (h) h.disposer = undefined;
      for (const dispose of list) dispose();
    }
  };
  react.__renderHooks = [];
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
/** 结果播报区恒在面板树的第三位（ASK-ACTION-FEEDBACK-01）：新题播报区之后。 */
const resultsAnnouncerAt = (node) => node?.children?.[2];
const hasResultAnnouncer = (product, node) => resultsAnnouncerAt(node)?.type === product.AskResultAnnouncer
  && resultsAnnouncerAt(node)?.props?.key === 'results';
const isAnnouncerOnlyTree = (product, node) => node !== null && node !== undefined && node.type === REACT_FRAGMENT
  && node.children.length === 3 && node.children[0] === false
  && announcerAt(node)?.type === product.AskAnnouncer && announcerAt(node)?.props?.key === 'announcer'
  && hasResultAnnouncer(product, node);
const isPanelWithAnnouncerTree = (product, node) => node !== null && node !== undefined && node.type === REACT_FRAGMENT
  && node.children.length === 3
  && node.children[0]?.type === 'div' && node.children[0]?.props?.key === 'panel'
  && node.children[0]?.props?.className === 'ats-ask-panel'
  && announcerAt(node)?.type === product.AskAnnouncer && announcerAt(node)?.props?.key === 'announcer'
  && hasResultAnnouncer(product, node);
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

/** 动作故障读法（ASK-ACTION-RECEIPT-022；读取失败档按会话分册 readFailedBySession）：按会话／
 *  动作／批次／题取当前故障条目——加时无题级身份，batchId／questionId 传 null。 */
const faultOf = (snapshot, action, batchId = null, questionId = null, sessionId = 's1') => (snapshot.actionFaults ?? [])
  .find((f) => f.action === action && f.batchId === batchId && f.questionId === questionId
    && (typeof f.sessionId === 'string' ? f.sessionId : '') === sessionId);
const faultKind = (snapshot, action, batchId, questionId, sessionId) =>
  faultOf(snapshot, action, batchId, questionId, sessionId)?.kind ?? null;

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

  // ① RPC 拒绝（服务端可能已执行、只是响应丢失）→ 没有确认：不立即出行，在途登记
  //    保留等待回执核对（ASK-ACTION-FEEDBACK-01）；不断定"未送达"，也不冒称被拒。
  answerMode = 'reject';
  let done = null;
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  const q3Key = pendingKey('s1', 'ask-3-a', 'q3');
  assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), null,
    'RPC 拒绝＝没有确认：不落故障（等待反馈到点出现）');
  assert.ok(model.store.getSnapshot().pendingByQuestion[q3Key] !== undefined, '在途登记保留');
  // 回执重查证实已受理：登记落账、出确认行，本题不再占用。
  const plainState = stateResult;
  stateResult = { ok: true, value: { ...plainState.value, receipt: { state: 'accepted' } } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  stateResult = plainState;
  assert.equal(model.store.getSnapshot().pendingByQuestion[q3Key]?.settled, true,
    '重查 accepted：在途落账（题仍在列表，题卡离场前保持锁定，设计 §3.4）');

  // ② 宿主明确拒绝（ok:false＋error 对象，请求已送达、服务端拒绝通道零副作用）
  //    → rejected 故障（作答键），与 ① 分开；缺 error 对象的 ok:false＝无有效确认
  //（unconfirmed，见 J23d 回执矩阵）。
  answerMode = 'refuseReason';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), 'rejected', '明确拒绝有专属档');
  assert.equal(faultOf(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3').reasonText, '[async-tools] 作答被拒：未作答',
    '回执 error.message 原样进拒绝原因（reasonText；设计 §4.5 直接拒绝带原因）');

  // ③ 读取恢复：成功轮询刷新面板（真实状态收敛不确定态），动作故障不闪没；
  //    下一次同动作成功才清除。
  answerMode = 'ok';
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), 'rejected', '复查轮询不把动作故障闪没（报错要能被看到）');
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(faultOf(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), undefined, '同动作成功后清除故障');
  assert.equal(model.store.getSnapshot().readFailedBySession.s1, undefined, '读取档不受牵连');

  // ③b 跨动作不牵连：提交被明确拒绝（rejected 挂起）→ 无关的延长成功
  //     不得抹掉提交族报错；随后同动作成功才清除（故障键入的回归锚）。
  answerMode = 'refuseReason';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), 'rejected', '前置：提交族报错在场');
  extendMode = 'ok';
  model.actions.extendSession('s1', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), 'rejected',
    '延长成功只清延长族——提交失败的重试提示不得被无关动作的成功抹掉');
  answerMode = 'ok';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(faultOf(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), undefined, '同动作（提交族）成功后清除');

  // ③c gone 两口径（需求 4.2.5、§4.4）：gone 是这道题本次提交没有记入的可靠结果，
  //     两种 gone 都记入未送达名单——他处已落定的普通 gone（不带 undelivered）与
  //     记录缺席（undelivered:true）对用户是同一件事，等待提示不能只是被撤掉；
  //     名单可消除、轮询不清、同一道题后来成功时由成功结果替换（与 lostAnswers
  //     同款）。面板行与播报见 J82d。
  const confirmationsBefore = model.store.getSnapshot().askConfirmations.length;
  answerMode = 'goneDecided';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.deepEqual(model.store.getSnapshot().undelivered,
    [{ batchId: 'ask-3-a', questionId: 'q3', question: '题目', sessionId: 's1', kind: 'answer' }],
    '他处已落定的 gone：同样记入未送达名单（修前红＝名单为空，结果静默）');
  assert.equal(model.store.getSnapshot().askConfirmations.length, confirmationsBefore,
    'gone 不新增成功确认行——他处的结算不归给本操作');
  model.actions.dismissUndelivered('ask-3-a', 'q3');
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '前置：他处落定那一条已消除');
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
  // 同一道题后来成功：它的未送达名单行随成功结果退场（一道题同一时刻只出一行，
  // 设计 §3.2；题离场、收起再展开与服务端名单并回的完整形态由 J80t 锚定）。
  answerMode = 'ok';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '同题提交成功：未送达名单行退场');
  model.actions.dismissUndelivered('ask-3-a', 'q3');
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '名单保持为空');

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
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '忽略成功同样清掉同题的名单行');
  model.actions.dismissUndelivered('ask-3-a', 'q3');
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '手动消除对已清的条目无事可做');

  // ③e 拒绝原因透传：回执 error 是 gateway rpcFailure 对象（{code,message,
  //     details}，voice-input 同款读法）——message 携带服务端拒绝原因（随
  //     agentLang）→ 故障条目 reasonText 原样保存、面板原样展示；message 缺席 →
  //     null（不猜因）；成功清除。
  answerMode = 'refuseReason';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), 'rejected', '明确拒绝档故障');
  assert.equal(faultOf(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3').reasonText, '[async-tools] 作答被拒：未作答',
    '回执 error 原因串透传（不预判原因）');
  assert.equal(faultOf(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3').reasonKey, null,
    '回执无 details.reasonKey → reasonKey 为 null（不猜因）');
  answerMode = 'ok';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(faultOf(model.store.getSnapshot(), 'answer', 'ask-3-a', 'q3'), undefined, '成功清除拒绝故障（含原因串）');

  // ④ 延长三分：RPC 拒绝 → 没有确认：在途登记保留、立即 poll() 复查真期限（state 再
  // 被调），不立即出行（ASK-ACTION-FEEDBACK-01）。前置：恢复一题在窗题（③c 的轮询已
  // 清空条目）——点击时集合非空才发 RPC；空集合按 no-waiting 本地显示、不发请求（设计 §4.9）。
  stateResult = { ok: true, value: { serverNow: 12_000, items: [
    { ...item, expiresAt: 90_000 }
  ] } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  const stateCallsBefore = stateCalls;
  extendMode = 'reject';
  model.actions.extendSession('s1', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(faultKind(model.store.getSnapshot(), 'extend', null, null), null, '加时 RPC 拒绝＝没有确认：不落故障');
  assert.equal(typeof model.store.getSnapshot().pendingExtendBySession.s1, 'string', '加时在途登记保留');
  assert.ok(stateCalls > stateCallsBefore, '延长失败路径必须补一次轮询（重试前核对真实期限）');
  // 重查证实已受理：加时在途落账。
  const plainState4 = stateResult;
  stateResult = { ok: true, value: { ...plainState4.value, receipt: { state: 'accepted' } } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  stateResult = plainState4;
  assert.equal(model.store.getSnapshot().pendingExtendBySession.s1, undefined, '重查 accepted：加时在途落账');

  // ⑤ 宿主明确拒绝延长（ok:false）→ rejected 故障，同样补轮询。
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  const stateCallsBefore2 = stateCalls;
  extendMode = 'refuse';
  model.actions.extendSession('s1', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(faultKind(model.store.getSnapshot(), 'extend', null, null), 'rejected', '延长明确拒绝专属档');
  assert.ok(stateCalls > stateCallsBefore2, '明确拒绝后同样复查真期限');

  // ⑥ 重复操作语义保持：再次成功延长照常累加（不伪幂等）——回执 {extended:n} 透传。
  extendMode = 'ok';
  let extended = null;
  model.actions.extendSession('s1', (ok) => { extended = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(extended, true, '重复点击仍真实请求（累计行为在服务端，客户端不拦截）');

  // ⑦ 失败三分措辞（与需求 5.7.7 逐键一致）：未确认档不断定「未送达」也不冒称
  //    送达；明确拒绝档可断定未执行；行 862 未送达档直说不可处理并用独立出路句
  //    （面板把出路句拼在名单行尾，J19 锚定）；在途满 7 秒附「正在核对结果。」
  //    （ASK-ACTION-FEEDBACK-01），转档后不再附原会话记录句。
  const zh = product.DICTIONARIES.zh, en = product.DICTIONARIES.en;
  assert.match(zh['ask.callFailed'], /无法确认/, 'zh 未确认档：不确定执行与否（不断定）');
  assert.doesNotMatch(zh['ask.callFailed'], /没有送达|未送达/, 'zh 未确认档不得断定未送达');
  assert.match(en['ask.callFailed'], /Couldn’t confirm/, 'en 未确认档同');
  assert.match(zh['ask.answerRejected'], /未提交/, 'zh 明确拒绝档：可断定未执行（未提交）');
  assert.match(en['ask.answerRejected'], /wasn’t submitted/, 'en 明确拒绝档同');
  assert.match(zh['ask.gone'], /无法在面板里处理/, 'zh 行 862：直说题目记录已不可处理');
  assert.match(en['ask.gone'], /no longer available/, 'en 行 862 同');
  assert.match(zh['ask.goneReply'], /原会话/, 'zh 行 862 出路句（名单行尾拼装，J19 锚定）');
  assert.match(en['ask.goneReply'], /original session/, 'en 出路句同');
  assert.match(zh['ask.extendFailed'], /无法确认是否已加时/, 'zh 延长未确认：不确定执行与否');
  assert.equal(zh['ask.checking'], '正在核对结果。', 'zh 面板核对句逐字（需求 5.7.7）');
  assert.equal(en['ask.checking'], 'Checking the result.', 'en 面板核对句逐字');
  assert.equal('ask.pendingCheck' in zh, false, '旧的「面板会核对……」句退役');
  assert.equal('ask.recordsSession' in zh, false, '原会话记录句退役（ASK-ACTION-FEEDBACK-01）');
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
    assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-f03-a', 'qf'), null,
      `answer 空回执（${mode}）：不冒称明确拒绝、不立即出行（ASK-ACTION-FEEDBACK-01）`);
    assert.ok(model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'ask-f03-a', 'qf')] !== undefined,
      `answer 空回执（${mode}）：在途登记保留等待核对`);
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
    assert.equal(faultKind(model.store.getSnapshot(), 'ignore', 'ask-f03-a', 'qf'), null,
      `ignore 空回执（${mode}）：不冒称明确拒绝、不立即出行`);
    assert.ok(model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'ask-f03-a', 'qf')] !== undefined,
      `ignore 空回执（${mode}）：在途登记保留等待核对`);
  }
  // ③ 处理异常时的终态回退处理：回执字段读取抛错 → 记日志、同档释放（修前红＝busy 悬置）。
  answerMode = 'malformed';
  let doneBoom = null;
  model.actions.answer(item, ['a'], undefined, (ok) => { doneBoom = ok; });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(doneBoom, false, '处理异常：onDone(false) 释放按钮（修前红＝悬置）');
  assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-f03-a', 'qf'), null, '处理异常：没有确认——在途保留、不立即出行');
  assert.ok(model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'ask-f03-a', 'qf')] !== undefined, '处理异常：在途登记保留');
  // ④ 契约不回归：正常回执照常 onDone(true) 且清档。
  answerMode = 'ok';
  let doneOk = null;
  model.actions.answer(item, ['a'], undefined, (ok) => { doneOk = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(doneOk, true, '正常回执照常成功释放');
  assert.equal(faultOf(model.store.getSnapshot(), 'answer', 'ask-f03-a', 'qf'), undefined, '成功清本题作答故障');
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
  }, {
    // 一直没被作答的在窗题：加时的点击时目标集合恒有它（已答完的题不计入，
    // ASK-SESSION-DISCOVERY-022），各形态的加时腿照常发请求。
    batchId: 'ask-r02-e', sessionId: 's1', questionId: 'qe', question: '加时目标',
    options: [{ label: 'b' }], multiSelect: false, receivedAt: 0, expiresAt: 20_000, phase: 'open'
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
  // 未确认形态不立即落故障（ASK-ACTION-FEEDBACK-01：在途保留，等待反馈到点出现）。
  const submitExpect = { unconfirmed: null, rejected: 'rejected', ok: null };
  const extendExpect = { unconfirmed: null, rejected: 'rejected', ok: null };
  const doneExpect = { unconfirmed: false, rejected: false, ok: true };
  // 未确认形态留下的在途登记用一次携带 accepted 回执的读取落账，不带入下一形态。
  const settlePending = async () => {
    const plain = stateResult;
    stateResult = { ok: true, value: { ...plain.value, receipt: { state: 'accepted' } } };
    await intervals[0].fn();
    await flush();
    stateResult = plain;
  };
  for (const shape of shapes) {
    const okReceipt = shape.kind === 'ok';
    // answer：未确认＝unconfirmed 故障＋立即刷新＋在途保留；拒绝＝rejected 故障＋在途清；
    // 成功＝清同键故障＋在途清。
    answerResult = okReceipt ? { ok: true, value: { outcome: 'delivered' } } : shape.receipt;
    let doneCount = 0; let doneValue = null;
    const callsBefore = stateCalls;
    model.actions.answer(item, ['a'], undefined, (ok) => { doneCount += 1; doneValue = ok; });
    await flush();
    assert.equal(doneCount, 1, `answer（${shape.name}）：onDone 恰一次（修前红＝异常形态悬置）`);
    assert.equal(doneValue, doneExpect[shape.kind], `answer（${shape.name}）：onDone 值`);
    if (shape.kind === 'ok') {
      // 成功只清本题作答键的故障——加时键的故障（上一形态的 extend 腿残留）不受牵连。
      assert.equal(faultOf(model.store.getSnapshot(), 'answer', 'ask-r02-a', 'qr'), undefined,
        `answer（${shape.name}）：作答故障已清（成功只清本题本动作）`);
    } else {
      assert.equal(faultKind(model.store.getSnapshot(), 'answer', 'ask-r02-a', 'qr'), submitExpect[shape.kind],
        `answer（${shape.name}）：故障 kind=${submitExpect[shape.kind]}`);
    }
    if (shape.kind === 'unconfirmed') {
      assert.ok(stateCalls > callsBefore, `answer（${shape.name}）：立即补一次 state 刷新（修前红＝只释放不刷新）`);
      await intervals[0].fn();
      await flush();
      assert.equal(typeof lastSubmission.operationId, 'string',
        `answer（${shape.name}）：未确认保留在途登记（state 读取携带 operationId 核对，不自动重发）`);
      await settlePending();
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
      assert.equal(faultOf(model.store.getSnapshot(), 'ignore', 'ask-r02-a', 'qr'), undefined,
        `ignore（${shape.name}）：不答故障已清（成功只清本题本动作）`);
    } else {
      assert.equal(faultKind(model.store.getSnapshot(), 'ignore', 'ask-r02-a', 'qr'), submitExpect[shape.kind],
        `ignore（${shape.name}）：故障 kind=${submitExpect[shape.kind]}`);
    }
    if (shape.kind === 'unconfirmed') {
      assert.ok(stateCalls > ignoreCallsBefore, `ignore（${shape.name}）：立即补一次 state 刷新`);
      await settlePending();
    }
    // extend：未确认＝在途保留（可能已生效）且不冒「无在窗批」；拒绝＝
    // rejected 故障；成功＝清档（extended:1 非零）。
    extendResult = okReceipt ? { ok: true, value: { extended: 1 } } : shape.receipt;
    doneCount = 0;
    const extendCallsBefore = stateCalls;
    model.actions.extendSession('s1', (ok) => { doneCount += 1; doneValue = ok; });
    await flush();
    assert.equal(doneCount, 1, `extend（${shape.name}）：onDone 恰一次（修前红＝undefined/null 读 error 抛错悬置）`);
    assert.equal(doneValue, doneExpect[shape.kind], `extend（${shape.name}）：onDone 值`);
    assert.equal(faultKind(model.store.getSnapshot(), 'extend', null, null), extendExpect[shape.kind],
      `extend（${shape.name}）：故障 kind=${extendExpect[shape.kind]}`);
    assert.notEqual(faultKind(model.store.getSnapshot(), 'extend', null, null), 'no-waiting',
      `extend（${shape.name}）：无在窗批故障不误触（修前红＝ok:true 缺 value 误报无在窗批）`);
    if (shape.kind === 'unconfirmed') {
      assert.ok(stateCalls > extendCallsBefore, `extend（${shape.name}）：立即复查真期限`);
      await settlePending();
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
  assert.equal(faultKind(model.store.getSnapshot(), 'extend', null, null), null,
    'onDone 抛错落入 catch：没有确认就不出行——在途已随成功回执撤销');
  assert.ok(stateCalls > boomCallsBefore, 'catch 路径同样补 poll（返修八④）');
  // extend 回执 value getter 抛错（封套判读读取 value 即抛）⇒ 同样一次收尾。
  extendResult = { ok: true, get value() { throw new Error('malformed'); } };
  let getterCalls = 0;
  model.actions.extendSession('s1', () => { getterCalls += 1; });
  await flush();
  assert.equal(getterCalls, 1, 'value getter 抛错：onDone 恰一次（终端回退处理）');
  assert.equal(faultKind(model.store.getSnapshot(), 'extend', null, null), null,
    'getter 抛错：没有确认就不出行（在途保留，等待反馈到点出现）');
  // 收尾对照：extended:0 仍如实报「无在窗批」（成功形态内的既有行为不回归）。
  extendResult = { ok: true, value: { extended: 0 } };
  let doneZero = null;
  model.actions.extendSession('s1', (ok) => { doneZero = ok; });
  await flush();
  assert.equal(doneZero, true, 'extended:0 是合法成功');
  const noWaitingFault = faultOf(model.store.getSnapshot(), 'extend', null, null);
  assert.equal(noWaitingFault?.kind, 'no-waiting', 'extended:0 如实报无在窗批（按会话键入的动作故障，设计 §4.5）');
  assert.equal(noWaitingFault?.sessionId, 's1', '无在窗批故障带会话身份（他会话的加时不影响本会话的行）');
  model.dispose();
});

test('J23e（extend 回执 extended 取值，设计 §4.2）：非负安全整数才是有效确认——0、1、Number.MAX_SAFE_INTEGER 成功（onDone(true)、清延长键故障、0 记 no-waiting 故障、读取不带 operationId）；1.5、-1、"1"、2**53 按回执无法确认处理（onDone(false)、unconfirmed 故障、不报无在窗批、立即刷新、在途登记保留）', async () => {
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
  const stateResult = { ok: true, value: { serverNow: 10_000, items: [
    { batchId: 'b1', questionId: 'q1', sessionId: 's1', question: '题 q1', options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' }
  ] } };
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
      // 新模型上加时键的故障本来为空，「被清除」恒真——先送一次明确拒绝挂起
      // rejected 故障，再断言成功回执把它清掉。
      extendResult = { ok: false, error: { code: 'async-tools/operation-capacity', message: '[async-tools] 拒绝', details: {} } };
      model.actions.extendSession('s1', () => {});
      await flush();
      assert.equal(faultKind(snapshot(), 'extend', null, null), 'rejected', '装置自检：明确拒绝挂起 rejected 故障');
      assert.equal(faultOf(snapshot(), 'extend', null, null)?.reasonText, '[async-tools] 拒绝', '直接拒绝：服务端原文记在 reasonText');
      assert.equal(faultOf(snapshot(), 'extend', null, null)?.reasonKey, null, '无 details.reasonKey → reasonKey=null');
    }
    const { done, reads, extendCalls: extendCallsThisLeg } = await extend(extended);
    assert.equal(extendCallsThisLeg, 1, `${leg}：extend 替身恰被调用一次`);
    assert.equal(done.count, 1, `${leg}（extended=${extended}）：onDone 恰一次`);
    assert.equal(done.value, true, `${leg}：onDone(true)`);
    assert.equal(faultKind(snapshot(), 'extend', null, null), extended === 0 ? 'no-waiting' : null,
      `${leg}：成功清加时键故障；extended 为 0 时记 no-waiting 故障（按会话键入，设计 §4.5）`);
    assert.equal(faultOf(snapshot(), 'extend', null, null)?.sessionId, extended === 0 ? 's1' : undefined,
      `${leg}：无在窗批故障带会话身份`);
    assert.equal(reads, 1, `${leg}：成功后立即补一次状态读取`);
    await intervals[0].fn();
    await flush();
    assert.equal(lastSubmission.operationId, undefined, `${leg}：随后那次读取不带 operationId`);
  }

  // 未确认腿 U1–U4（修前红＝U1、U4 被当作成功）。四腿共用一个模型，加时键故障与
  // 在途登记沿用前腿取值；每腿先断言 extend 替身恰被调用一次，再断言这两项——
  // 本腿确实发出了调用而成功分支会清掉它们，它们仍在即由本腿的未确认处置留下。
  for (const [leg, extended] of [['U1', 1.5], ['U2', -1], ['U3', '1'], ['U4', 2 ** 53]]) {
    const { done, reads, extendCalls: extendCallsThisLeg } = await extend(extended);
    assert.equal(extendCallsThisLeg, 1, `${leg}：extend 替身恰被调用一次`);
    assert.equal(done.count, 1, `${leg}（extended=${extended}）：onDone 恰一次`);
    assert.equal(done.value, false, `${leg}：onDone(false)——非负安全整数之外的取值不是有效确认`);
    assert.equal(faultKind(snapshot(), 'extend', null, null), null, `${leg}：没有确认就不落故障（ASK-ACTION-FEEDBACK-01）`);
    assert.equal(typeof snapshot().pendingExtendBySession.s1, 'string', `${leg}：加时在途登记保留（可能已生效）`);
    assert.notEqual(faultKind(snapshot(), 'extend', null, null), 'no-waiting', `${leg}：不报无在窗批`);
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
      return Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [
        { batchId: 'b1', questionId: 'q1', sessionId: 's1', question: '题 q1', options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' }
      ] } });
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

test('J23f（extend 调用同步抛错，设计 §4.2）：RPC 方法调用本身同步抛错＝请求从未发出——不向调用方抛出、onDone 恰一次且为 false、记 not-sent 故障（不报无在窗批）、立即复查且在途登记已撤销（本次与随后的读取都不带 operationId）、错误只记录；onDone 自身抛错或复查读取也发不出时同样不向调用方抛出；面板对 not-sent 档不显示事实句（D1 待产品决定）；对照：Promise 拒绝＝请求可能已送达，unconfirmed 故障、在途登记保留', async () => {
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
        done, fault: faultKind(snapshot, 'extend', null, null),
        noWaiting: faultOf(snapshot, 'extend', null, null)?.kind === 'no-waiting' ? 's1' : null,
        extendCalls: rig.extendCalls, readsRightAfter, opIdRightAfter, opIdNextRead: opIdState(rig.lastSubmission),
        logged: errors.length - errorsBefore
      }, {
        thrown: null, done: { count: 1, value: false }, fault: 'not-sent', noWaiting: null,
        extendCalls, readsRightAfter: 1, opIdRightAfter: 'absent', opIdNextRead: 'absent', logged: 1
      }, `${form}：未发出收尾（not-sent 故障）、在途登记已撤销`);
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
        { calls, fault: faultKind(rig.model.store.getSnapshot(), 'extend', null, null), opId: opIdState(rig.lastSubmission), logged: errors.length - errorsBefore },
        { calls: 1, fault: 'not-sent', opId: 'absent', logged: 2 }, 'onDone 抛错：回调恰一次、未发出收尾、登记已撤销');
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
      assert.equal(faultKind(rig.model.store.getSnapshot(), 'extend', null, null), 'not-sent', '复查读取发不出：未发出档');
      assert.deepEqual(errors.slice(errorsBefore).map((line) => /remote\.(extend|state) is not a function/.exec(line)?.[0]),
        ['remote.extend is not a function', 'remote.state is not a function'], '调用抛错与复查读取发起失败各记录一条');
      rig.model.dispose();
    }

    // 4. 点击处：延长按钮的 onClick 不接回调——方法撤下后点击不抛错；面板按
    //    需求 5.7.7 行 852／853 显示未发出事实句＋（仍有在窗批次时）重试句，并带
    //    「知道了」（设计 §4.11）。故障本身仍记在模型（第 1 步已断言）。
    {
      let snap = { status: 'ready', value: {}, user: {} };
      let scopeListener = null;
      const scope = {
        getSnapshot: () => snap,
        subscribe: (fn) => { scopeListener = fn; return () => {}; },
        mutate: async () => true
      };
      const remote = {
        state: () => Promise.resolve({ ok: true, value: { serverNow: 10_000, items: [
          { batchId: 'B1', sessionId: 's-ext', questionId: 'q1', question: '题目', options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' }
        ] } }),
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
      assert.equal(faultKind(model.store.getSnapshot(), 'extend', null, null, 's-ext'), 'not-sent',
        '模型记 not-sent 故障（按会话 s-ext 键入）');
      const panelTree = renderPanel();
      const failedLines = [];
      (function walk(node) {
        if (node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (node?.props?.className === 'ats-ask-failed') failedLines.push(node);
        if (node?.props?.children) walk(node.props.children);
        if (node?.children) walk(node.children);
      })(panelTree);
      const failedTextParts = [];
      (function walkTexts(node) {
        if (node === null || node === undefined) return;
        if (Array.isArray(node)) { node.forEach(walkTexts); return; }
        if (typeof node === 'string') { failedTextParts.push(node); return; }
        if (node?.props?.children !== undefined) walkTexts(node.props.children);
        if (node?.children !== undefined) walkTexts(node.children);
      })(failedLines);
      const failedText = failedTextParts.join(' ');
      assert.ok(failedText.includes(product.DICTIONARIES.en['ask.notSent.extend']),
        '面板显示未发出事实句（ask.notSent.extend）');
      assert.ok(failedText.includes(product.DICTIONARIES.en['ask.retry.extend']),
        '仍有在窗批次 → 附重试句（ask.retry.extend）');
      assert.equal(failedText.includes(product.DICTIONARIES.en['ask.extendFailed']), false,
        '不借用无法确认句 ask.extendFailed');
      let dismiss = null;
      (function walk(node) {
        if (dismiss !== null || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (node?.props?.className === 'ats-ask-dismiss') dismiss = node;
        if (node?.props?.children) walk(node.props.children);
        if (node?.children) walk(node.children);
      })(panelTree);
      assert.ok(dismiss !== null, '未发出行带「知道了」消除按钮');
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
        thrown, done, fault: faultKind(rig.model.store.getSnapshot(), 'extend', null, null),
        opIdNextRead: opIdState(rig.lastSubmission), logged: errors.length - errorsBefore
      }, { thrown: null, done: { count: 1, value: false }, fault: null, opIdNextRead: 'carried', logged: 0 },
      'Promise 拒绝：没有确认——不落故障、在途登记保留等待核对');
      rig.model.dispose();
    }
  } finally {
    console.error = originalError;
  }
});

test('J23g（extended 单次读取，设计 §4.2）：成功回执的 extended 只读一次成普通值，判读与「无在窗批」组装用同一读值——首读 1 后读 0 的 getter：确认成功、不报无在窗批、恰读一次；首读 0 后读 1 的 getter：报无在窗批、恰读一次；extended 取值抛错：按回执无法确认收尾（onDone 恰一次 false、unconfirmed 故障、不报无在窗批、在途登记保留并立即复查）', async () => {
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
    // 1. 判读与组装同一读值（extended 首读 0 → no-waiting 故障按会话键入）。
    for (const [leg, first] of [['首读 1 后读 0', 1], ['首读 0 后读 1', 0]]) {
      const rig = await makeExtendRig(product, intervals, flush);
      const receipt = receiptWithGetter((reads) => (reads === 1 ? first : 1 - first));
      rig.remote.extend = () => Promise.resolve({ ok: true, value: receipt.value });
      const done = { count: 0, value: null };
      rig.model.actions.extendSession('s1', (ok) => { done.count += 1; done.value = ok; });
      await nextPoll(rig, flush);
      const fault = faultOf(rig.model.store.getSnapshot(), 'extend', null, null);
      assert.deepEqual({
        done, noWaiting: fault?.kind === 'no-waiting' ? fault.sessionId : null,
        fault: fault === undefined ? undefined : fault.kind, reads: receipt.reads(), opIdNextRead: opIdState(rig.lastSubmission)
      }, { done: { count: 1, value: true }, noWaiting: first === 0 ? 's1' : null,
        fault: first === 0 ? 'no-waiting' : undefined, reads: 1, opIdNextRead: 'absent' },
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
        thrown, done, fault: faultKind(rig.model.store.getSnapshot(), 'extend', null, null),
        noWaiting: faultOf(rig.model.store.getSnapshot(), 'extend', null, null)?.kind === 'no-waiting',
        readsRightAfter, opIdRightAfter, opIdNextRead: opIdState(rig.lastSubmission), logged: errors.length - errorsBefore
      }, {
        thrown: null, done: { count: 1, value: false }, fault: null, noWaiting: false,
        readsRightAfter: 1, opIdRightAfter: 'carried', opIdNextRead: 'carried', logged: 1
      }, 'extended 取值抛错：没有确认——不落故障、立即复查、在途登记保留');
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
        thrown, done, fault: faultKind(rig.model.store.getSnapshot(), 'extend', null, null),
        logged: errors.length - errorsBefore, unhandled: unhandled.length - unhandledBefore
      }, { thrown: null, done: { count: 1, value: false }, fault: null, logged: 2, unhandled: 0 },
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

    // 2. 通知抛错（store 订阅回调抛错）：明确拒绝回执 → 回执处理里的通知抛错 →
    //    末端回退处理里的复查读取照发。故障先于撤销在途记下：结果不丢，在途留待
    //    重查回执收尾。
    {
      const rig = await makeExtendRig(product, intervals, flush);
      const off = subscribeBoom(rig.model, 2);
      rig.remote.extend = () => Promise.resolve({
        ok: false, error: { code: 'async-tools/operation-capacity', message: 'cap' }
      });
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
        thrown, done, fault: faultKind(rig.model.store.getSnapshot(), 'extend', null, null),
        readsRightAfter, opIdRightAfter, logged: errors.length - errorsBefore, unhandled: unhandled.length - unhandledBefore
      }, {
        thrown: null, done: { count: 1, value: false }, fault: 'rejected',
        readsRightAfter: 1, opIdRightAfter: 'carried', logged: 1, unhandled: 0
      }, '回执处理里通知抛错：故障已记、末端回退处理的复查读取照发、在途留待重查、无未处理拒绝');
      assert.deepEqual(errors.slice(errorsBefore).map((line) => line.includes('listener boom')), [true],
        '回执处理里的通知错误记录一条');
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
        thrown, done, fault: faultKind(rig.model.store.getSnapshot(), 'extend', null, null),
        readsRightAfter, opIdRightAfter: opIdState(rig.lastSubmission), logged: errors.length - errorsBefore
      }, {
        thrown: null, done: { count: 1, value: false }, fault: 'not-sent',
        readsRightAfter: 1, opIdRightAfter: 'absent', logged: 1
      }, '同步抛错且通知抛错：未发出收尾、登记已撤销、复查读取未被跳过');
      // 监听器抛错发生在在途登记时（ASK-ACTION-FEEDBACK-01：登记即通知），已由登记处
      // 捕获并记「ask pending registration notify failed」一行，不进「处理失败」记录。
      assert.deepEqual(errors.slice(errorsBefore).map((line) => /sync boom|listener boom/.exec(line)?.[0]),
        ['sync boom'], '处理失败记录只有调用抛错一条');
      rig.model.dispose();
    }
  } finally {
    process.off('unhandledRejection', onUnhandled);
    console.error = originalError;
  }
});

test('J23c（U2-B 摘要计数三态，按会话分册）：首读失败无缓存＝无面板不报数（不以 0 冒充）；成功后失败＝摘要位 ask.countStale 替代缓存计数、标题不带状态句；恢复后＝实际计数', async () => {
  // 设计 §4.4／§5.1（U2-B，ASK-STALE-STATE-01）：面板标题（.ats-ask-title）只在首读
  // 在途时带 ask.loading；摘要位（.ats-ask-summary）三态——读取失败且该会话从未成功
  // 读过 → 不渲染面板、只留播报区（ASK-PANEL-EMPTY-01：需求 :467「无已知题的读取
  // 失败不生成一张问题卡」，不以 0 冒充确证零题）；成功读过后再失败（stale，缓存
  // 题目在场）→ 摘要位＝ask.countStale、不显示缓存计数（缓存数字不作实时计数）；
  // 读取正常 → 在等／可补答计数。读取状态按会话分册（readFailedBySession／
  // readBySession），他方会话的成功不清本会话的失败档。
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
  // 开门（enabled）→ 首读失败且从未成功读过（readBySession 缺席）、无缓存题目 → 无
  // 面板、只留播报区（修前红＝面板在场、标题「title · 0 pending」冒充确证零题）。
  // 会话域 state（设计 §4.3）：先登记面板会话，开启的轮询才有会话身份可读。
  model.actions.notePanelSession('s1');
  snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  scopeListener();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().readFailedBySession.s1, true, '前置：首读失败档（按会话分册）');
  assert.equal(model.store.getSnapshot().readBySession.s1, undefined, '前置：该会话无成功读取分册');
  assert.equal(model.store.getSnapshot().items.length, 0, '前置：无缓存题目');
  const firstFailed = react.render(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(isAnnouncerOnlyTree(product, firstFailed),
    '① 首读失败无缓存：无面板、只留播报区（修前红＝面板在场、标题 title · 0 pending）');
  // ② 先成功读取（缓存 1 题到场）→ 常态：标题不带状态句、摘要报 1 题待回答。
  stateOk = true;
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().readFailedBySession.s1, undefined, '② 前置：成功读取清本会话失败档');
  assert.equal(titleText(), en['ask.title'], '② 正常态：标题不带状态句');
  assert.equal(summaryTexts().length, 1, '② 摘要行报实际在等数');
  assert.ok(summaryTexts()[0].includes('1'), '② 摘要行如实报 1 题待回答');
  // ③ 此后读取失败但有缓存题目（真实形态＝上一成功帧的残留，条目带 stale）→ 摘要位
  //    ＝ask.countStale、不显示缓存计数；标题仍不带状态句（「上次读取」由摘要承载）。
  stateOk = false;
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  const staleSnapshot = model.store.getSnapshot();
  assert.equal(staleSnapshot.readFailedBySession.s1, true, '③ 前置：失败档（本会话）');
  assert.equal(staleSnapshot.items.length, 1, '③ 前置：缓存题目保留');
  assert.equal(staleSnapshot.items[0].stale, true, '③ 缓存题目带 stale:true');
  assert.equal(titleText(), en['ask.title'], '③ 失败有缓存：标题不带状态句（不冒充当前读数）');
  assert.deepEqual(summaryTexts(), [en['ask.countStale']],
    '③ 失败有缓存：摘要位＝ask.countStale，不显示「1 pending」（修前红＝缓存计数当实时读数）');
  const stalePanel = panelOf(react.render(() => product.AskPanel({ ask: model, sessionId: 's1' })));
  assert.ok(textsOfTree(stalePanel).includes(en['ask.stateFailed']),
    '③ 读取失败事实行在场');
  // ④ 恢复对照：读取成功 → 失败档清、摘要回实际计数。
  stateOk = true;
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().readFailedBySession.s1, undefined, '④ 前置：读取恢复');
  assert.equal(titleText(), en['ask.title'], '④ 读取正常：标题不带状态句（常态）');
  assert.equal(summaryTexts().length, 1, '④ 摘要行报实际在等数');
  model.dispose();
});

/** 树内字符串收集（makeMiniReact 的 children 在元素顶层，两处都要走）。 */
const textsOfTree = (node) => {
  const parts = [];
  (function walk(node2) {
    if (Array.isArray(node2)) { node2.forEach(walk); return; }
    if (typeof node2 === 'string') { parts.push(node2); return; }
    if (node2?.props?.children) walk(node2.props.children);
    if (node2?.children) walk(node2.children);
  })(node);
  return parts.join(' ');
};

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
  assert.notEqual(model.store.getSnapshot().readBySession.s1, undefined, '前置：空读成功已落账（readBySession.s1 在场）');
  assert.equal(model.store.getSnapshot().readFailedBySession.s1, undefined, '前置：失败档已清');
  const emptyNode = renderPanel('s1');
  assert.ok(isAnnouncerOnlyTree(product, emptyNode), '无题 → 无面板、只留播报区（面板位为 false，播报区在 [1]）');
  assert.ok(!textsOf(emptyNode).includes(product.DICTIONARIES.en['ask.empty']),
    '无题时不再有空态行（空态收尾只在延迟撤下窗口内，见 J-EMPTY-2）');

  // ③ 会话过滤（§4.3 核心口径）：items 按 sessionId 分流——s1 面板只见 s1 题，
  //    s2 面板不见 s1 题（快照是全局的，过滤在组件层）。
  const live = model.store.getSnapshot();
  const sn = live.readBySession.s1.serverNow; // 会话分册里的服务时钟（设计 §4.4）
  live.items = [
    { batchId: 'b1', sessionId: 's1', questionId: 'q1', question: 'q1', options: [], multiSelect: false, receivedAt: 0, expiresAt: sn + 60000, phase: 'open' },
    { batchId: 'b1', sessionId: 's1', questionId: 'q2', question: 'q2', options: [], multiSelect: false, receivedAt: 0, expiresAt: sn - 1, phase: 'expired' },
    { batchId: 'b2', sessionId: 's2', questionId: 'q3', question: 'q3', options: [], multiSelect: false, receivedAt: 0, expiresAt: sn + 60000, phase: 'open' }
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
  assert.ok(textsOf(lostS2).includes(product.DICTIONARIES.en['ask.gone']),
    's2 面板显示未送达行（所属会话，行 862 事实句）');
  assert.ok(textsOf(lostS2).includes(product.DICTIONARIES.en['ask.goneReply']),
    '未送达行带原会话出路句（ask.goneReply）');
  assert.ok(!textsOf(lostS1).includes(product.DICTIONARIES.en['ask.gone']),
    's1 面板不显示 s2 的未送达行');
  // 行 861（题已离场——本腿 items 为空：只保留事实句与原会话句，不拼指向不可用
  // 动作的重试句；「知道了」逐条消除）。
  assert.ok(textsOf(lostS1).includes(product.DICTIONARIES.en['ask.lostReplySession']),
    '丢失行带原会话出路句');
  assert.equal(textsOf(lostS1).includes(product.DICTIONARIES.en['ask.retry.answer']), false,
    '题已离场：不拼重试句（§6.3 判据不成立，行 869）');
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
  // 自定义项收起态（ASK-PANEL-READABILITY-022）：未选中且无草稿时无输入框，点自定义控件展开。
  assert.ok(!opts()[opts().length - 1].children[1], '无草稿未选中：输入框收起');
  customCtl().props.onClick();
  assert.ok(opts()[opts().length - 1].children[1], '点自定义控件：输入框展开');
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
  // 多选空白自定义不被预设掩盖（§4.2.4）。先展开输入框（收起态无输入框）。
  customCtl().props.onClick();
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
  customCtl().props.onClick();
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
 *  token-stop／settings 五个命名空间的成功回执；注入回调返回的清理记入 `cleanups` 供收尾。 */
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
    // READOUT-01：设置卡运行时通道的应答（空 settings 合法；读数未知不影响本用例）。
    'async-tools-settings': { state: ok({ settings: {}, degraded: 'none', issues: [] }) },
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

test('DOCK-REG-a：dock entry 登记合约——id／order／locale／组件／inject，无诊断行', async () => {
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

test('DOCK-REG-b：dock 行序——本包面板在宿主四条之后且 order 不与任何条目并列', async () => {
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

test('DOCK-REG-c：bundle 卡 keyed 登记载置一照常通过', async () => {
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

test('DOCK-REG-d：装置自检——宿主错误原文、选项只复制已知键、并列保持登记先后', () => {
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

test('NS-MOUNT-e：诊断行三处（两个模型）——unavailable／read failed／read rejected 各一行，第二参只带标签或原错误', async () => {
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

hostTest('J25（A-F08）：投递次序先于唤醒判定——投递抛错不制造到达事实，接受未知不回滚、不重试，等待方按原预算继续；明确拒收才回滚可重试；成功投递恰一次事件+账本在册+等待方唤醒', async () => {
  // 反例形态：合法超时题迟到提交，主体 inject 抛错后旧次序先发事件，活动等待在
  // 数毫秒内被「答案已到」唤醒，收件箱却为空。等待方用真实的 watchLateAnswer
  //（async_wait_* 的迟到唤醒信号源）模拟；注册表的 emit 同步转发进 fakeCtx 的
  // ctx.emit，事件侧与起始检查侧两路命中口径都真实可观察。
  const { ctx } = fakeCtx();
  const emitted = [];
  let clockNow = 1_000_000;
  const registry = new AskBatchRegistry({
    timer: fakeTimer(),
    readSnapshot: () => ({ askTakeover: true, askTimeoutMs: 5000, agentLang: 'en' }),
    emit: (name, payload) => { emitted.push({ name, payload }); ctx.emit(name, payload); },
    now: () => clockNow
  });

  // ── 接受未知组：运行中（走 inject），宿主先入箱、随后被领取，再抛错 ──
  const claimed = fakeAgent('s-lateclaimed'); // 默认 running → inject 通道
  const pendingClaimed = registry.take(makeRequest(claimed, [Q('q1')]), claimed);
  const claimedItem = registry.stateItems().items[0];
  clockNow += 5000;
  registry.timer.fire(0);
  await pendingClaimed;
  // 模拟 rc.5 的「先持久入箱、后唤醒」：入箱后在同一个调用里被领取（列表清空），
  // 最后才向调用方抛错。catch 里读到的收件箱为空，但这不是拒收证据。
  claimed.inject = (message) => {
    claimed.inbox.nextStep.push(message);
    claimed.inbox.nextStep.length = 0;
    throw new Error('claimed then failed');
  };
  const waitingClaimed = watchLateAnswer(ctx, claimed);
  assert.equal(
    registry.submitLate({ batchId: claimedItem.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
    'unconfirmed', '入箱后被领取、列表为空 ⇒ 接受未知，不判拒收'
  );
  assert.equal(emitted.length, 0, '接受未知不制造「答案已到」事件');
  assert.equal(registry.lateLedger.length, 0, '接受未知不写待领账本');
  assert.equal(registry.stateItems().lost.length, 0, '接受未知不进 lost（不是已知失败）');
  assert.deepEqual(registry.stateItems().items, [], '题目按已落定出列，不回滚、不提供重试');
  assert.equal(
    registry.submitLate({ batchId: claimedItem.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
    'gone', '再次提交不会重复投递（题已落定）'
  );
  const raceClaimed = await Promise.race([
    waitingClaimed.promise.then(() => 'woken'),
    flush().then(() => 'quiet')
  ]);
  assert.equal(raceClaimed, 'quiet', '等待方未被「收件箱为空的答案已到」唤醒');
  waitingClaimed.dispose();

  // ── 明确拒收组：通道不存在（调用前即确定没收下）⇒ failed、可重试 ──
  const broken = fakeAgent('s-latefail'); // 默认 running → inject 通道
  const pendingBad = registry.take(makeRequest(broken, [Q('q9')]), broken);
  const badItem = registry.stateItems().items.find((item) => item.questionId === 'q9');
  clockNow += 5000;
  registry.timer.fire(registry.timer.armed.length - 1);
  await pendingBad;
  broken.inject = undefined;
  assert.equal(
    registry.submitLate({ batchId: badItem.batchId, questionId: 'q9', kind: 'answer', selected: [0] }),
    'failed', '通道不存在＝明确拒收 → failed（已知失败、可重试）'
  );
  assert.equal(registry.stateItems().lost.length, 0, '已知失败不进 lost（那是补醒失败名单）');
  assert.equal(registry.batches.size, 1, 'failed 回滚为 open——题保持可再投、批次留驻（ASK-LATE-FAILED-RETRY）');

  // ── followup 通道（空闲）抛错、列表为空同样只是接受未知 ──
  const brokenIdle = fakeAgent('s-latefail-idle', { status: 'idle' });
  const pendingIdle = registry.take(makeRequest(brokenIdle, [Q('q2')]), brokenIdle);
  const idleItem = registry.stateItems().items.find((item) => item.questionId === 'q2');
  clockNow += 5000;
  // followup 先坏：超时结算的状态通知（空闲、可读、无未领取 → followup 通道）
  // 与随后的迟到忽略同走该通道——否则状态通知先把 agent 转运行中，迟到忽略会改走
  // inject，测不到 followup 抛错路径。
  brokenIdle.followup = () => { throw new Error('agent gone idle'); };
  registry.timer.fire(registry.timer.armed.length - 1);
  await pendingIdle;
  const waitingIdle = watchLateAnswer(ctx, brokenIdle);
  assert.equal(
    registry.submitLate({ batchId: idleItem.batchId, questionId: 'q2', kind: 'ignore' }),
    'unconfirmed', 'followup 抛错且无在册证据 → 接受未知（两通道一个口径）'
  );
  assert.equal(emitted.length, 0, '接受未知同样零事件');
  assert.equal(
    (await Promise.race([waitingIdle.promise.then(() => 'woken'), flush().then(() => 'quiet')])),
    'quiet', '空闲通道接受未知同样不唤醒等待方'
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

  // ── ASK-LATE-FAILED-RETRY（探针 M1 双故障形态回归）：q9 首投 failed（回执可
  // 能丢失——主体侧只看到题仍在列表）后，通道恢复、重试同一提交＝重新投递，
  // 不落进「已有答案」的无说明 gone。
  assert.ok(
    registry.stateItems().items.some((item) => item.questionId === 'q9'),
    'q9 投递失败后回滚为 open——仍在轮询列表（「从未投出」与「已投递」可区分）'
  );
  const healedDeliveries = [];
  broken.inject = (message) => { healedDeliveries.push(message); broken.inbox.nextStep.push(message); };
  assert.equal(
    registry.submitLate({ batchId: badItem.batchId, questionId: 'q9', kind: 'answer', selected: [0] }),
    'late', '通道恢复后重试同一提交 → 重新投递成功（不是 gone）'
  );
  assert.equal(healedDeliveries.length, 1, '重试真投递恰一次');
  assert.equal(
    emitted.filter((e) => e.name === LATE_ANSWER_EVENT && e.payload.questionId === 'q9').length, 1,
    '重试成功后 q9 事件恰一次'
  );
  assert.ok(
    !registry.stateItems().items.some((item) => item.questionId === 'q9'),
    '重试成功后 q9 正常出列'
  );
});

hostTest('J25b（ASK-LATE-DELIVERY-RECEIPT-01）：迟到投递四对照——接收后报错按已到达处理（重试不重复通知）；通道缺失的明确拒收落已知失败终局（直接回执、同 ID 重放、只读重查同一结果），新 ID 重试可恢复；抛错但无在册证据（含已入箱后被领取、列表为空）按接受未知，不回滚、不重试、同 ID 只读为 unconfirmed 终局；接收后报错的只读重查得到送达', async () => {
  let now = 1_000_000;
  const { registry } = makeRegistry({ clock: () => now });
  const service = new AskTakeoverService({ reflect: { provide() {} } }, registry);
  const tag = () => String(registry.serviceGeneration).replace(/[^0-9a-zA-Z]/g, '').slice(0, 8);
  const expire = async (agent, ...questions) => {
    const pending = registry.take(makeRequest(agent, questions), agent);
    now += 5000;
    registry.timer.fire(registry.timer.armed.length - 1);
    await pending;
    return registry.stateItems(agent.id).items[0].batchId;
  };

  // ── ① 接收后报错：宿主把通知收进收件箱之后才抛错 ──
  const lateThrow = fakeAgent('s-late-throws');
  const batchA = await expire(lateThrow, Q('q1'));
  let injectAttempts = 0;
  lateThrow.inject = (message) => {
    injectAttempts += 1;
    lateThrow.inbox.nextStep.push(message);
    throw new Error('wake driver exploded after splice');
  };
  const opA = envelope('answer', lateThrow.id, registry, { batchId: batchA, questionId: 'q1', selected: [0] });
  assert.deepEqual(await service.answer(opA), { outcome: 'late' },
    '① 通知已在收件箱：按已到达回执（不报未送达）');
  assert.equal(registry.stateItems(lateThrow.id).items.length, 0, '① 题目不回滚（已落定，出列）');
  assert.equal(registry.lateLedger.length, 1, '① 待领账本登记（补醒观察照常）');
  const accepted = await service.state({ action: 'state', sessionId: lateThrow.id, operationId: opA.operationId });
  assert.deepEqual(accepted.receipt, { state: 'accepted', receipt: { outcome: 'late' } },
    '① 直接回执丢失时，只读重查得到送达');
  // 同 ID 重放＝只读原回执；换新 ID 再答同一题：批已结清出列，按记录缺席回执
  // （gone＋undelivered，既有口径）；两次都不再投递。
  assert.deepEqual(await service.answer(opA), { outcome: 'late' }, '① 同 ID 重放回原回执');
  assert.deepEqual(await service.answer(envelope('answer', lateThrow.id, registry,
    { batchId: batchA, questionId: 'q1', selected: [1] })), { outcome: 'gone', undelivered: true },
  '① 新 ID 再答已落定（批已出列）的题 → 记录缺席');
  assert.equal(injectAttempts, 1, '① 已收进收件箱的答复不重复通知 Agent');

  // ── ② 明确拒收：投递通道不存在（调用前即确定没收下） ──
  const refused = fakeAgent('s-late-refused');
  const batchB = await expire(refused, Q('q2'));
  const injectCalls = [];
  refused.inject = undefined;
  const opB = envelope('answer', refused.id, registry, { batchId: batchB, questionId: 'q2', selected: [1] });
  assert.deepEqual(await service.answer(opB), { outcome: 'failed' }, '② 直接回执＝未送达');
  assert.ok(registry.stateItems(refused.id).items.some((item) => item.questionId === 'q2'),
    '② 题目回滚为 open——仍可重试');
  // 直接回执丢失后的只读重查：得到已知失败（不再读成无法确认）。
  const recheck = await service.state({ action: 'state', sessionId: refused.id, operationId: opB.operationId });
  assert.deepEqual(recheck.receipt, { state: 'undelivered', receipt: { outcome: 'failed' } },
    '② 只读重查与直接回执同一结果');
  assert.deepEqual(await service.answer(opB), { outcome: 'failed' }, '② 同 ID 重放回同一失败回执');
  assert.equal(injectCalls.length, 0, '② 重放不重复投递（通道缺失时调用前即失败）');
  // 通道恢复：新操作 ID 重试 → 重新投递成功（上一条从未入箱）。
  refused.inject = (message) => { injectCalls.push(message); refused.inbox.nextStep.push(message); };
  assert.deepEqual(await service.answer(envelope('answer', refused.id, registry,
    { batchId: batchB, questionId: 'q2', selected: [1] })), { outcome: 'late' }, '② 恢复后新 ID 重试 → 送达');
  assert.equal(injectCalls.length, 1, '② 重试真投递恰一次');
  assert.equal(registry.stateItems(refused.id).items.length, 0, '② 重试成功后出列');

  // ── ②c 明确拒收的另一通道：空闲态走 followup，缺少 followup 同样是调用前
  //    可确定的拒收（与 inject 缺失同构）——回滚可重试、终局 undelivered。
  const idleRefused = fakeAgent('s-late-followup-refused', { status: 'idle' });
  const batchFollowup = await expire(idleRefused, Q('q3'));
  idleRefused.finishTurn();
  idleRefused.followup = undefined;
  const opFollowup = envelope('answer', idleRefused.id, registry,
    { batchId: batchFollowup, questionId: 'q3', selected: [0] });
  assert.deepEqual(await service.answer(opFollowup), { outcome: 'failed' }, '②c 空闲态缺 followup：直接回执＝未送达');
  assert.ok(registry.stateItems(idleRefused.id).items.some((item) => item.questionId === 'q3'),
    '②c 题目回滚为 open——仍可重试');
  assert.deepEqual((await service.state({ action: 'state', sessionId: idleRefused.id, operationId: opFollowup.operationId })).receipt,
    { state: 'undelivered', receipt: { outcome: 'failed' } }, '②c 只读重查与直接回执同一结果');
  assert.deepEqual(await service.answer(opFollowup), { outcome: 'failed' }, '②c 同 ID 重放回同一失败回执');
  assert.equal(idleRefused.injectCalls.length, 0, '②c 走 followup 分支，未回落到 inject');
  const refusedFollowupCalls = [];
  idleRefused.followup = (message) => {
    refusedFollowupCalls.push(message);
    idleRefused.inbox.nextTurn.push(message);
    idleRefused.status = 'running';
  };
  assert.deepEqual(await service.answer(envelope('answer', idleRefused.id, registry,
    { batchId: batchFollowup, questionId: 'q3', selected: [0] })), { outcome: 'late' }, '②c 恢复 followup 后新 ID 重试 → 送达');
  assert.equal(refusedFollowupCalls.length, 1, '②c 重试真投递恰一次');
  assert.equal(registry.stateItems(idleRefused.id).items.length, 0, '②c 重试成功后出列');

  // ── ②b 接受未知：抛错前通知已入箱、随后被领取，catch 时列表为空 ──
  const ambiguous = fakeAgent('s-late-ambiguous');
  const batchD = await expire(ambiguous, Q('q4'));
  let ambiguousAttempts = 0;
  ambiguous.inject = (message) => {
    ambiguousAttempts += 1;
    ambiguous.inbox.nextStep.push(message);
    ambiguous.inbox.nextStep.length = 0; // 宿主在同一调用里领取
    throw new Error('claimed before wake failed');
  };
  const opD = envelope('answer', ambiguous.id, registry, { batchId: batchD, questionId: 'q4', selected: [0] });
  assert.deepEqual(await service.answer(opD), { outcome: 'unconfirmed' },
    '②b 无在册证据 ⇒ 接受未知（不冒称送达，也不判拒收）');
  assert.ok(!registry.stateItems(ambiguous.id).items.some((item) => item.questionId === 'q4'),
    '②b 题目不回滚（可能已送达，回滚会允许重复投递）');
  assert.deepEqual((await service.state({ action: 'state', sessionId: ambiguous.id, operationId: opD.operationId })).receipt,
    { state: 'unconfirmed', receipt: { outcome: 'unconfirmed' } },
    '②b 操作落 unconfirmed 终局，客户端据此立即显示结果、结清在途');
  assert.deepEqual(await service.answer(opD), { outcome: 'unconfirmed' },
    '②b 同 ID 重放回原终局（不再投递）');
  assert.deepEqual(await service.answer(envelope('answer', ambiguous.id, registry,
    { batchId: batchD, questionId: 'q4', selected: [1] })), { outcome: 'gone', undelivered: true },
  '②b 新 ID 再答已落定的题 → 记录缺席（不重复投递）');
  assert.equal(ambiguousAttempts, 1, '②b 不自动重发');

  // ── ③ 「不答」同一口径：接收后报错按已到达；拒收落已知失败 ──
  const idle = fakeAgent('s-late-idle-throws', { status: 'idle' });
  const batchC = await expire(idle, Q('q3'));
  // 超时状态通知走默认 followup（主体转运行中、通知留在 next-turn）；回合收尾领取
  // 并转回空闲后，迟到忽略走 followup 通道。
  idle.finishTurn();
  idle.followup = (message) => {
    idle.inbox.nextTurn.push(message);
    throw new Error('followup wake failed after splice');
  };
  const opC = envelope('ignore', idle.id, registry, { batchId: batchC, questionId: 'q3' });
  assert.deepEqual(await service.ignore(opC), { outcome: 'late' }, '③ followup 接收后报错 → 已到达');
  assert.deepEqual((await service.state({ action: 'state', sessionId: idle.id, operationId: opC.operationId })).receipt,
    { state: 'accepted', receipt: { outcome: 'late' } }, '③ 只读重查得到送达');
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

hostTest('E10：账本满额且无可逐出的登记——加时经服务接口被拒（async-tools/operation-capacity），本次不执行、批次与账本逐项不变；腾出名额后同一入口照常加时', async () => {
  // 判据：同一会话的操作登记已满 256 条，且都还在受理窗内、没有被逐出的余地时，
  // 经服务接口的 extend 以 async-tools/operation-capacity 可见拒绝。拒绝发生在登记
  // 与执行之前：批次的到期点、在武装的到期定时器与 state 投影都不变；账本里 256
  // 条登记逐项不变；这次的操作编号不入账，重查得 unconfirmed。终局过了受理窗、
  // 有可逐出的登记之后，同一入口用新的操作编号照常加时并落终局。
  // 反例后果：容量分支不拒而照常执行，这次加时就没有终局登记——回执丢失后重查
  // 恒为 unconfirmed，用户照提示再加时就重复累加，账本也越过上限；拒绝码换成别的
  // 码，面板不把它当作可证的写前拒绝，而按回执不明处理——按钮锁到 7 秒出「无法
  // 确认是否已加时。」，转档后仍锁定，而这次加时其实没有发生。
  let now = 1_000_000;
  const clock = makeClock(now);
  const timeoutMs = 30 * 60 * 1000;
  const rig = makeRegistry({ timeoutMs, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: timeoutMs, askExtendMs: 7000, agentLang: 'en' });
  const service = new AskTakeoverService({ reflect: { provide() {} } }, rig.registry);
  const agent = fakeAgent('s-opFull');
  const pending = rig.registry.take(makeRequest(agent, [Q('q1')]), agent);
  const batch = [...rig.registry.batches.values()].find((b) => b.sessionId === agent.id);
  assert.equal(batch.expiresAt, now + timeoutMs, '前置：批在窗，到期点＝现在＋等待时长');
  const tag = () => String(rig.registry.serviceGeneration).replace(/[^0-9a-zA-Z]/g, '').slice(0, 8);

  // 前置：同一会话 256 条加时登记都已结清、都还在受理窗内——满额且无可逐出。
  const filled = [];
  for (let i = 0; i < 256; i += 1) {
    const id = makeOperationId(tag(), now);
    filled.push(id);
    assert.equal(rig.registry.beginOperation({ action: 'extend', sessionId: agent.id,
      operationId: id, target: { allInWindowBatches: true } }).kind, 'started',
    `前置：第 ${i + 1} 条登记成功`);
    rig.registry.finishOperation(id, 'accepted', { extended: 1 });
  }
  assert.equal(rig.registry.operationsBySession.get(agent.id).size, 256, '前置：该会话的操作登记已满额');

  const ledgerOf = () => structuredClone([...rig.registry.operations.entries()]);
  const sessionLedgerOf = () => [...rig.registry.operationsBySession.get(agent.id)];
  const stateOf = () => rig.registry.stateItems(agent.id);
  const ledgerBefore = ledgerOf();
  const stateBefore = stateOf();
  const expiresBefore = batch.expiresAt;
  const timerBefore = batch.cancelTimer;

  const rejected = envelope('extend', agent.id, rig.registry);
  await assert.rejects(() => service.extend(rejected), (error) => {
    assert.equal(error.code, 'async-tools/operation-capacity', '拒绝码是 operation-capacity');
    assert.equal(error.message, '[async-tools] operation ledger for this session is full',
      '拒绝消息说明该会话的操作账本已满');
    return true;
  }, '账本满额且无可逐出 → 加时经服务接口被拒');

  assert.equal(batch.expiresAt, expiresBefore, '到期点不变——本次加时没有执行');
  assert.ok(batch.cancelTimer === timerBefore, '到期定时器没有被重挂');
  assert.deepEqual(stateOf(), stateBefore, 'state 投影不变');
  assert.deepEqual(ledgerOf(), ledgerBefore, '账本 256 条登记逐项不变');
  assert.deepEqual(sessionLedgerOf(), filled, '该会话的登记集合恰是前置的 256 条，次序与成员不变');
  assert.equal(rig.registry.operations.has(rejected.operationId), false, '被拒的操作编号不入账');
  assert.deepEqual(rig.registry.receiptOf(rejected.operationId, agent.id), { state: 'unconfirmed' },
    '重查被拒的编号 → unconfirmed');

  // 对照：终局过了受理窗，满额会话有可逐出的登记——同一入口、新的操作编号照常加时。
  clock.advance(6 * 60 * 1000);
  const accepted = envelope('extend', agent.id, rig.registry);
  assert.deepEqual(await service.extend(accepted), { extended: 1 }, '可逐出后同一入口照常加时');
  assert.equal(batch.expiresAt, expiresBefore + 7000, '到期点按 askExtendMs 延长一段');
  assert.deepEqual(rig.registry.receiptOf(accepted.operationId, agent.id),
    { state: 'accepted', receipt: { extended: 1 } }, '这次加时落了终局，重查可得');
  assert.deepEqual(rig.registry.receiptOf(rejected.operationId, agent.id), { state: 'unconfirmed' },
    '被拒的编号始终没有登记');

  rig.registry.disposeAll();
  await assert.rejects(pending, isAskAborted);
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
  // 状态读取返回当前面板题（首次点击前为空——点击时集合按快照计算，空集合不发
  // RPC；成功后的补读带来题，使后续失败腿仍有在窗批次可延）。
  let stateItems = [];
  const remoteNs = {
    state: (...args) => { stateCalls.push(args); return Promise.resolve({ ok: true, value: { serverNow: 10_000, items: stateItems } }); },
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
  stateItems = live.items;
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
  assert.equal(faultOf(model.store.getSnapshot(), 'extend', null, null, 's-ext'), undefined, '成功清回无加时故障（extended:1 不留 no-waiting，不残留 rejected）');

  // ③ 失败路径（失败三分）：回执 ok:false＋error 对象是宿主**明确拒绝** →
  // rejected 故障（加时键；面板顶按类别报错），不假报加时成功。缺 error
  // 对象的 ok:false＝无有效确认（unconfirmed，见 J23d 回执矩阵）。
  extendResult = { ok: false, error: { code: 'async-tools/operation-capacity', message: '[async-tools] 延长被拒', details: {} } };
  toggles[0].props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(faultKind(model.store.getSnapshot(), 'extend', null, null, 's-ext'), 'rejected', "明确拒绝 → rejected 故障（与未确认档分开）");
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

  // ④ 未确认路径：RPC 拒绝（响应丢失，执行与否未知）→ 没有确认：不落故障、加时
  // 在途登记保留，等待反馈到点出现（ASK-ACTION-FEEDBACK-01）；上一步的拒绝行原样保留。
  extendResult = 'reject';
  toggles[0].props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  assert.notEqual(faultKind(model.store.getSnapshot(), 'extend', null, null, 's-ext'), 'unconfirmed',
    "RPC 拒绝 → 没有确认：不落故障（上一步的拒绝行原样保留）");
  assert.equal(typeof model.store.getSnapshot().pendingExtendBySession['s-ext'], 'string', '加时在途登记保留');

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
  assert.equal(s.readBySession.s1.serverNow, 200, '后发的新状态先应用（本会话分册）');
  const fetchedAtB = s.readBySession.s1.fetchedAt;

  // A 后回：serverNow=100、items=[OLD] —— 较旧回执丢弃。
  pending[0]({ ok: true, value: { serverNow: 100, items: [{ batchId: 'OLD', questionId: 'q', sessionId: 's' }] } });
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.readBySession.s1.serverNow, 200, '较旧回执不回退 serverNow');
  assert.equal(s.items.length, 0, '已处理的问题不因过期响应重新出现');
  assert.equal(s.readBySession.s1.fetchedAt, fetchedAtB, 'fetchedAt 不回退');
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
  assert.deepEqual(s.readBySession, {}, '关闭清每会话时钟分册');

  // ② A 成功迟到（带题目、serverNow=300）——旧代回执丢弃。
  pending[0]({ ok: true, value: { serverNow: 300, items: [{ batchId: 'LATE', questionId: 'q2', sessionId: 's' }] } });
  await flush();
  s = model.store.getSnapshot();
  assert.deepEqual(s.readBySession, {}, '关闭后的迟到成功回执零写入');
  assert.equal(s.items.length, 0, '题目不回填隐藏状态');

  // ③ 重开 → 新代首查 B；B 应用新状态（新生命周期不被旧代污染）。
  setSnap(ENABLED);
  await flush();
  assert.equal(pending.length, 2, '重开即首查');
  pending[1]({ ok: true, value: { serverNow: 400, items: [{ batchId: 'NEW', questionId: 'q3', sessionId: 's' }] } });
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.readBySession.s1.serverNow, 400, '新代正常应用');
  assert.equal(s.items[0]?.batchId, 'NEW', '新代题目在场');

  // ④ 失败迟到不跨代：开启期再发一轮读取（C 在途；粘性观察把 B 帧里的会话
  // 's' 并入观察集——本轮按观察会话发两路），关闭后 C 失败返回——旧代失败
  // 不立 readFailedBySession。
  await intervals[1].fn();
  await flush();
  assert.equal(pending.length, 4, '开启期第二轮读取在途（观察集两会话各一路）');
  setSnap(DISABLED);
  await flush();
  pending[2](undefined);
  pending[3](undefined);
  await flush();
  s = model.store.getSnapshot();
  assert.deepEqual(s.readFailedBySession, {}, '关闭后的迟到失败不立失败档（按会话分册为空）');

  // ⑤ 卸载：重开、首查 D 在途，dispose 后 D 成功返回——零写入。④ 的关闭
  // 已把 readBySession／items 清零，这里是「卸载后不得再被回执改写」的基线。
  setSnap(ENABLED);
  await flush();
  assert.equal(pending.length, 6, '重开即首查（dispose 前；两会话各一路）');
  model.dispose();
  pending[4]({ ok: true, value: { serverNow: 500, items: [{ batchId: 'AFTER-DISPOSE', questionId: 'q4', sessionId: 's' }] } });
  pending[5]({ ok: true, value: { serverNow: 500, items: [] } });
  await flush();
  s = model.store.getSnapshot();
  assert.deepEqual(s.readBySession, {}, '卸载后的迟到成功回执零写入（保持关闭清零后的基线）');
  assert.equal(s.items.length, 0, '题目不被卸载后的回执改写');
  assert.deepEqual(s.readFailedBySession, {}, '卸载后的回执不立失败档');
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
  assert.equal(model.store.getSnapshot().readFailedBySession.s1, true, '读取失败立本会话失败档（重连窗口）');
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
        enabled: false, uiLang: 'auto',
        items: [], lostAnswers: [], undelivered: [],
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
  // 手控 state()：读取回执由测试按任意次序兑现。会话域读取（设计 §4.3）：替身记下
  // 每路读取的 sessionId，兑现时按会话给各自的帧（真实服务只回该会话的条目）。
  const pendingState = [];
  const askRemoteNs = { state: (submission) => new Promise((res) => { pendingState.push({ sid: submission.sessionId, res }); }) };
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
  // 会话域 state（设计 §4.3）：渲染面板登记观察会话——首查由此发起。s1／s2／s3
  // 三个面板各登记一次，每轮轮询对三个观察会话各读一路。
  react.render(() => entry.renderFn({ sessionId: 's1', ...entry.meta.inject() }));
  react.render(() => entry.renderFn({ sessionId: 's2', ...entry.meta.inject() }));
  react.render(() => entry.renderFn({ sessionId: 's3', ...entry.meta.inject() }));
  await flush();
  const it = (batchId, questionId, sessionId, expiresAt) => ({
    batchId, questionId, sessionId, question: `题 ${questionId}`, options: [],
    multiSelect: false, receivedAt: 0, expiresAt, phase: 'open'
  });

  // 兑现全部在途读取：frameFor(sid) 给该会话的帧（同帧多路＝同一服务时刻）。
  let resolveCursor = 0;
  const resolveOutstanding = (frameFor) => {
    const bySid = typeof frameFor === 'function' ? frameFor : () => frameFor;
    for (; resolveCursor < pendingState.length; resolveCursor += 1) {
      const pending = pendingState[resolveCursor];
      pending.res(bySid(pending.sid));
    }
  };
  /** 该会话在 items 里的条目成帧（空则 []）。 */
  const frameOf = (items, serverNow) => (sid) => ({
    ok: true,
    value: { serverNow, items: items.filter((item) => item.sessionId === sid) }
  });

  // ① 空读成功 → 不发布任何载体（无在等题即无待回答，§4.3 发布只由「有在等
  //    题」的成功读取驱动）。
  resolveOutstanding({ ok: true, value: { serverNow: 1000, items: [] } });
  await flush();
  assert.equal(published.length, 0, '空读成功不发布载体');
  // 三个面板是先后挂载的：每次登记新会话各触发一次补读，初始在途会累积；先兑现
  // 这些补读，再手动驱动一轮轮询，核对「每轮对三个观察会话各发一路」。
  const issuedBefore = pendingState.length;
  pollFns[0].fn();
  await flush();
  assert.equal(pendingState.length - issuedBefore, 3, '三个观察会话各发一路读取');
  resolveOutstanding({ ok: true, value: { serverNow: 1000, items: [] } });
  await flush();

  // ② 首个有在等题的成功读取 → 每个有题会话恰一枚 question 载体。载体 kind 恒
  //    'question'（late 档已退役）、优先级固定 -1（ASK-APPROVAL-VISIBILITY-01）。
  //    载体按会话分册（设计 §4.4「载体」）：各会话的成功读取只发布自己的载体。
  pollFns[0].fn();
  await flush();
  resolveOutstanding(frameOf([it('b1', 'q1', 's1', 9000), it('b1', 'q2', 's2', 9000)], 5000));
  await flush();
  assert.deepEqual(published.map((entry2) => entry2.interaction.key), ['dsh-async-tools-ask:s1', 'dsh-async-tools-ask:s2'],
    '有在等题的两个会话各发布一枚自己的载体（s3 空读不发布）');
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
  resolveOutstanding(frameOf([
    // s2 的题已过服务端期限（9000 < 9500）→ 该会话只剩可补答形态；s1/s3 仍在等。
    it('b1', 'q1', 's1', 99000), it('b1', 'q2', 's2', 9000), it('b1', 'q3', 's3', 99000)
  ], 9500));
  await flush();
  assert.equal(published.filter((entry2) => entry2.interaction.key === 'dsh-async-tools-ask:s2').length, 1,
    's2 载体只此一枚（过期后不再发布）');
  assert.equal(published.length, 3, 's3 自己的成功读取发布 s3 的载体（观察集只约束发起读取的会话域）');
  assert.ok(pendingTimers.size >= 1, 's2 载体进入延迟撤下（面板打开——告别窗在场）');
  assert.equal(pendingTimers.size, 1, '只有 s2 一枚延迟撤下定时器');
  for (const id of [...pendingTimers.keys()]) { const fire = pendingTimers.get(id); pendingTimers.delete(id); fire(); }
  await flush();
  assert.equal(withdrawn.filter((entry2) => entry2.interaction.key === 'dsh-async-tools-ask:s2').length, 1,
    '窗口到期 s2 载体撤下（待回答不反映可补答名单）');

  // ③ 读取失败（本轮全部会话失败）→ 不发布新载体；失败会话的既有载体**立即撤下**
  //    （设计 §4.4「载体」：失败会话不进目标集合，撤下不经延迟窗口、不置空态窗——
  //    修前红：失败不动载体，stale 态下缓存题仍挂着「待回答」载体）。
  assert.equal(pendingTimers.size, 0, '前置：②b 的告别窗已放行，无在途定时器');
  pollFns[0].fn();
  await flush();
  resolveOutstanding(undefined);
  await flush();
  assert.equal(published.length, 3, '读取失败不发布新载体');
  assert.equal(withdrawn.length, 3, '失败会话的在场载体（s1＋s3）立即撤下');
  assert.deepEqual(withdrawn.slice(1).map((entry2) => entry2.interaction.key).sort(),
    ['dsh-async-tools-ask:s1', 'dsh-async-tools-ask:s3'], '按载体 key 对号撤下');
  assert.equal(pendingTimers.size, 0, '失败撤下不走延迟窗口（无空态告别定时器）');
  assert.deepEqual(modelLive(rigSnapshot(entry)).readFailedBySession, { s1: true, s2: true, s3: true },
    '三个观察会话各立自己的失败档');

  // ③b 恢复读取（有题）→ 载体按各自的成功读取重新发布（两会话同一轮各读各的）。
  pollFns[0].fn();
  await flush();
  resolveOutstanding({ ok: true, value: { serverNow: 6000, items: [it('b1', 'q1', 's1', 99000), it('b1', 'q3', 's3', 99000)] } });
  await flush();
  assert.equal(published.length, 5, '恢复后 s1＋s3 各重新发布一枚载体');
  assert.deepEqual(modelLive(rigSnapshot(entry)).readFailedBySession, {}, '恢复读取清各会话失败档');

  // ④ 条目清空的**成功**读取 → 延迟撤下（延迟窗口内面板还能显示 ask.empty 告别
  //    行）；窗口到期才真撤。窗口内再读到新题 → 撤下取消。
  pollFns[0].fn();
  await flush();
  resolveOutstanding({ ok: true, value: { serverNow: 6000, items: [] } });
  await flush();
  assert.equal(withdrawn.length, 3, '清空即撤是延迟的（ask.empty 告别窗口在场）');
  assert.equal(pendingTimers.size, 2, '每个在场载体一枚延迟撤下定时器');
  for (const id of [...pendingTimers.keys()]) { const fire = pendingTimers.get(id); pendingTimers.delete(id); fire(); }
  await flush();
  assert.equal(withdrawn.length, 5, '窗口到期在场载体都撤下（s1＋s3）');
  assert.deepEqual(withdrawn.slice(3).map((entry2) => entry2.interaction.key).sort(),
    ['dsh-async-tools-ask:s1', 'dsh-async-tools-ask:s3'], '撤下按载体 key 对号');

  // ⑤ 同会话新批次（窗口外再出现）→ 再发布（先撤后发，同键不叠）。
  pollFns[0].fn();
  await flush();
  resolveOutstanding({ ok: true, value: { serverNow: 7000, items: [it('b2', 'q9', 's1', 9900)] } });
  await flush();
  assert.equal(published.filter((entry2) => entry2.interaction.key === 'dsh-async-tools-ask:s1').length, 3,
    '同会话再次有题 → 重新发布（上一枚已撤，不重叠）');
  assert.equal(withdrawn.length, 5, '未再增撤下（新发布不撤别人）');

  // ⑥ 关闭开关 → 载体全撤（域解绑前先收干净自己发布的载体）。
  snap = { status: 'ready', value: { askTakeover: false }, user: {} };
  scopeListeners.forEach((fn) => fn());
  await flush();
  assert.equal(withdrawn.length, 6, '关闭把在场载体全部撤下');
});

/** J52 用：从 dock entry 的注入里取 ask 模型快照（载体规则断言要读按会话分册的读取档）。 */
const rigSnapshot = (entry) => entry.meta.inject().ask;
const modelLive = (model) => model.store.getSnapshot();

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
  //（v1 记录——替身帧不带代数，generation 留空视同相容；已见集合随记录按会话
  //  恢复（seen 为会话映射，设计 §4.4），b1 对恢复模型是已知旧批，不触发新批
  //  自动展开。）
  storage.set('dsh-async-tools:ask:v1',
    JSON.stringify({ v: 1, generation: null, seen: { s1: ['b1'] }, collapsed: ['b1'], drafts: {} }));
  const pendingState = [];
  const askRemoteNs = { state: (submission) => new Promise((res) => { pendingState.push({ sid: submission.sessionId, res }); }) };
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
  const askModel = dockEntry.meta.inject().ask;
  // 会话域 state（设计 §4.3）：渲染 s1 面板登记观察会话——首查由此发起；
  // 替身 state 忽略 envelope、返回全局帧，s1 一路读取喂进 s1+s2 两会话条目。
  react.render(() => dockEntry.renderFn({ sessionId: 's1', ...dockEntry.meta.inject() }));
  await flush();
  const it = (batchId, questionId, sessionId) => ({
    batchId, questionId, sessionId, question: `题 ${questionId}`, options: [],
    multiSelect: false, receivedAt: 0, expiresAt: 99000, phase: 'open'
  });

  // 兑现全部在途读取：按会话给帧（真实服务只回该会话的条目——注入组合帧会把
  // 别的会话批次算进本会话，已见/收起判据都会串）。
  let resolveCursor = 0;
  const resolveOutstanding = (frameFor) => {
    const bySid = typeof frameFor === 'function' ? frameFor : () => frameFor;
    for (; resolveCursor < pendingState.length; resolveCursor += 1) {
      const pending = pendingState[resolveCursor];
      pending.res(bySid(pending.sid));
    }
  };
  const frameOf = (items, serverNow) => (sid) => ({
    ok: true,
    value: { serverNow, items: items.filter((item) => item.sessionId === sid) }
  });

  // 帧1：s1（b1，恢复的收起键——面板收起态）与 s2（b2，展开）各发布一枚载体。
  // 载体按会话分册（设计 §4.4）：s1 的一路读取只发布 s1 的载体；s2 经粘性观察
  // 进入观察集，再来一轮读取（按 s2 自己的帧）才发布 s2 的载体。
  resolveOutstanding(frameOf([it('b1', 'q1', 's1')], 5000));
  await flush();
  assert.equal(published.length, 1, 's1 自己的成功读取只发布 s1 的载体（s2 尚无自己的读取）');
  // s2 进入观察集（另一会话的面板/曾见名单；本用例不渲染它的面板，直接登记）。
  askModel.actions.notePanelSession('s2');
  await flush();
  resolveOutstanding(frameOf([it('b1', 'q1', 's1'), it('b2', 'q2', 's2')], 5000));
  await flush();
  assert.equal(published.length, 2, '两个有题会话各发布一枚载体');
  assert.equal(published.filter((e) => e.interaction.key === 'dsh-async-tools-ask:s1').length, 1,
    '前置：s1 载体在场（收起态面板——载体仍发布，渲染侧呈收起）');

  // 帧2：批次全部离场（清空帧）。撤下分档判据按上一帧批次查**修剪前**收起集：
  // s1 当时全收起 → 立即撤下（无空态告别窗）；s2 当时打开 → 延迟撤下。若修剪
  // 先行清掉 b1，s1 会被误判「当时打开」而延迟撤下、短暂弹开空态（审查观察）。
  pollFns[0].fn();
  await flush();
  resolveOutstanding((sid) => ({ ok: true, value: { serverNow: 6000, items: [] } }));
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
  // 自定义项收起态（ASK-PANEL-READABILITY-022）：新实例未选中、无草稿时无输入框——
  // 各段组合期用例先点自定义控件展开。
  const expandCustom = () => { opts()[opts().length - 1].children[0].props.onClick(); };
  const row = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-row');
  const submitBtn = () => row().children[0];
  const skipBtn = () => row().children[1];
  const reason = () => react.__lastTree.children.find((c) => c?.props?.className === 'ats-ask-reason');
  const root = () => react.__lastTree;

  // ── J9/J10/J11：单选自定义项的主线 ──────────────────────────────────────
  const single = { ...base, questionId: 'q1', multiSelect: false, options: [{ label: 'a' }] };
  react.render(() => product.AskItem({ item: single, t, ask, serverNow: 0, fetchedAt: 0 }));
  // 前置：自定义有效文本→可提交；组合开始→平台层禁用＋就近原因＋探针锚点。
  expandCustom();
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
  expandCustom();
  customInput().props.onChange({ target: { value: '组合中不答' } });
  customInput().props.onCompositionStart();
  assert.notEqual(skipBtn().props.disabled, true, '「不答」不受组合位置 disabled（仅既有 busy 拦截）');
  skipBtn().props.onClick();
  assert.deepEqual(ignored, ['q2'], '组合中可直接不答该题（提交限制不管忽略入口）');

  // ── J15 多选（预设＋自定义）组合期────────────────────────────────
  const multi = { ...base, questionId: 'q3', multiSelect: true, options: [{ label: 'a' }, { label: 'b' }] };
  react.render(() => product.AskItem({ item: multi, t, ask, serverNow: 0, fetchedAt: 0 }));
  opts()[0].props.onClick(); // 已选预设 a
  expandCustom();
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
  expandCustom();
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
  const optsOf = (i) => treeOf(i).children.find((c) => c?.props?.className === 'ats-ask-opts').children;
  const inputOf = (i) => optsOf(i)[optsOf(i).length - 1].children[1];
  const submitOf = (i) => treeOf(i).children.find((c) => c?.props?.className === 'ats-ask-row').children[0];
  // 收起态：两题各先展开自定义输入框。
  optsOf(0)[optsOf(0).length - 1].children[0].props.onClick();
  optsOf(1)[optsOf(1).length - 1].children[0].props.onClick();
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
    // 拒绝行落在题卡的状态格里；面板树里的题卡是未展开的组件，先只读展开再找。
    const banner = () => {
      let hit;
      (function walk(node) {
        if (hit !== undefined || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (node?.type === product.AskItem) node.children = [react.peek(() => product.AskItem(node.props))];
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
        assert.equal(model.store.getSnapshot().actionFaults.find((f) => f.action === 'answer')?.reasonKey, reasonKey,
          '拒绝原因键记在作答故障条目上');
        assert.equal(model.store.getSnapshot().actionFaults.find((f) => f.action === 'answer')?.reasonText, receipt.error.message, '原串同时保留（reasonText）');
        assert.equal(banner(), product.DICTIONARIES[uiLang]['ask.answerRejected'] + ' '
          + product.DICTIONARIES[uiLang][uiKeyOf(reasonKey)],
          '横幅＝本包界面词典的未提交句＋拒绝原因句（展示键四句，需求 5.7.7）');
        assert.ok(!banner().includes(t(agentLang, reasonKey)), '界面不混入另一语言的原因句');
      }
      assert.equal(registry.stateItems().items.length, 1, '所有拒绝均不记已答');
      assert.equal(await submit(item, [0], undefined), true, '正常作答仍成功');
      assert.deepEqual((await pending).answers[0].selected, ['选项一']);
      assert.equal(model.store.getSnapshot().actionFaults.some((f) => f.action === 'answer'), false, '成功清除作答故障（含原因键）');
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
  // 同一道题新的结果替换旧行（设计 §3.5）——作答与不答各落在一道题上，两条行才同时成立。
  const item2 = { batchId: 'b', questionId: 'q2', sessionId: 's', question: 'q2', options: [] };
  let result = { ok: false, error: { code: 'async-tools/answer-rejected', message: 'unchanged diagnostic', details: {} } };
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, uiLang: 'zh' }, user: {} }),
    subscribe: () => () => {}
  };
  const model = product.createAskModel({ configForms: { get: () => scope } }, {
    state: async () => ({ ok: true, value: { serverNow: 0, items: [item, item2] } }),
    answer: async () => result,
    ignore: async () => result
  });
  const banners = () => {
    const hits = [];
    (function walk(node) {
      if (node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node?.props?.className === 'ats-ask-failed') hits.push(String(node.children ?? ''));
      if (node?.props?.children) walk(node.props.children);
      if (node?.children) walk(node.children);
    })(react.render(() => product.AskPanel({ ask: model, sessionId: 's' })));
    return hits;
  };
  const banner = () => banners()[0];
  const answerFault = () => model.store.getSnapshot().actionFaults.find((f) => f.action === 'answer');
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
    // 忽略拒绝按 ignore 键入自己的故障：不沿用作答故障的原因键；另一道题上的作答
    // 拒绝行不被牵连。直接拒绝带原因（设计 §4.5）：无已知原因键时横幅拼服务端原文
    //（reasonText）。
    result = { ok: false, error: { code: 'async-tools/answer-rejected', message: 'ignore diagnostic' } };
    await new Promise((resolve) => model.actions.ignore(item2, resolve));
    const ignoreFault = model.store.getSnapshot().actionFaults.find((f) => f.action === 'ignore');
    assert.equal(ignoreFault?.kind, 'rejected', '忽略拒绝落 ignore 键的 rejected 故障');
    assert.equal(ignoreFault?.reasonKey ?? null, null, '忽略拒绝不沿用旧原因键');
    assert.equal(ignoreFault?.reasonText, 'ignore diagnostic', '直接拒绝的服务端原文记在 reasonText');
    assert.deepEqual(banners(), [
      product.DICTIONARIES.zh['ask.answerRejected'] + ' ' + product.DICTIONARIES.zh['ask.rejectNothing'],
      product.DICTIONARIES.zh['ask.ignoreRejected'] + ' ignore diagnostic'
    ], '作答拒绝行（带原因句）与不答拒绝行（直接拒绝带原文）各自独立');
    assert.equal(answerFault()?.reasonKey, 'ask.rejectNothing', '作答故障的原因键未被忽略拒绝改写');
    // 同一道题新的结果替换旧行（设计 §3.5）：不答落在作答那道题上，作答拒绝行退场。
    await new Promise((resolve) => model.actions.ignore(item, resolve));
    assert.ok(!banners().some((line) => line.startsWith(product.DICTIONARIES.zh['ask.answerRejected'])),
      '同一道题只留最新一行：作答拒绝行退场');
    assert.equal(answerFault(), undefined, '被替换的作答故障不再留在记录里');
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
    // 自定义项收起态（ASK-PANEL-READABILITY-022）：各段用例先点自定义控件展开输入框。
    const expandCustom = () => { opts()[opts().length - 1].children[0].props.onClick(); };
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
    expandCustom();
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
    expandCustom();
    customInput().props.onChange({ target: { value: '键盘提交' } });
    customInput().props.onCompositionStart();
    customInput().props.onCompositionEnd();                         // 组合结束，全程无 pointerdown
    submitBtn().props.onClick();
    assert.equal(submitted.length, 2, '无指针手势的 click 不查手势位（实现若把「无手势记录」当拒绝形态，这里必红）');

    // ── 3. 被中断手势：pointerdown（组合中）→ 拖离无 click → 宏任务清位后键盘 click 可提交 ──
    const interrupted = { ...base, questionId: 'q3', multiSelect: false, options: [{ label: 'a' }] };
    react.render(() => product.AskItem({ item: interrupted, t, ask, serverNow: 0, fetchedAt: 0 }));
    expandCustom();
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
    expandCustom();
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
test('J59：依赖撤下承接——reset 探测三态分判＋证实回收幂等＋恢复经既有装配路径重建', async () => {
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

test('J60：面板摘要计数三态（按会话分册）——首读失败无缓存不以 0 冒充确证零题；成功后失败摘要位＝countStale 不摆缓存计数；恢复后计数回真、确无题不摆摘要', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const pendingTimers = new Map();
  let timerSeq = 0;
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    setTimeout: (fn) => { timerSeq += 1; pendingTimers.set(timerSeq, fn); return timerSeq; },
    clearTimeout: (id) => { pendingTimers.delete(id); }
  });
  let snap = { status: 'ready', value: { askTakeover: true }, user: {} };
  const scope = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    mutate: async () => true
  };
  // 首查被拒：readFailedBySession.s1＝true＋无缓存题目——§5.1 unknown 态（UI-STATE-04-B）。
  // 读取结果可切换，走真实读取链路（J23/J41 锚定代际；这里只看面板三态）。
  let stateResult = { ok: false };
  const ctx = { configForms: { get: () => scope }, remote: {} };
  const model = product.createAskModel(ctx, { state: async () => stateResult });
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
  const flush = async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };
  const poll = async () => { await intervals[0].fn(); await flush(); };
  await flush(); // 首查失败落账
  const live = model.store.getSnapshot();
  assert.equal(live.readFailedBySession.s1, true, '前置：首读失败档在场（本会话）');
  assert.equal(live.items.length, 0, '前置：无缓存题目');
  // 首读失败且从未成功读过 → 无面板、只留播报区（需求 :467「无已知题的读取失败不生成
  // 一张问题卡」；ASK-PANEL-EMPTY-01）。
  const firstFailed = renderComp(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(isAnnouncerOnlyTree(product, firstFailed),
    '首读失败无缓存 → 无面板、不报「计数未知」（修前红：标题含 ask.countUnknown）');
  // 成功读取：缓存 1 题到场 → 常态计数。
  stateResult = { ok: true, value: { serverNow: 1000, items: [{ batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q', options: [], multiSelect: false, receivedAt: 0, expiresAt: 61_000, phase: 'open' }] } };
  await poll();
  assert.equal(model.store.getSnapshot().readFailedBySession.s1, undefined, '前置：成功读取清失败档');
  assert.equal(summaryTexts('s1').length, 1, '常态：摘要报实际在等数');
  assert.ok(summaryTexts('s1')[0].includes('1'), '常态：计数 1');
  // 此后读取失败＋有缓存（真实链路：上一成功帧的条目保留并带 stale）→ 摘要位＝
  // ask.countStale，不显示缓存计数；标题不带状态句（设计 §4.4／§5.1）。
  stateResult = { ok: false };
  await poll();
  assert.equal(model.store.getSnapshot().readFailedBySession.s1, true, '前置：失败档');
  assert.deepEqual(summaryTexts('s1'), [product.DICTIONARIES.en['ask.countStale']],
    '失败＋有缓存 → 摘要位标注「上次读取」（ask.countStale），缓存计数不当实时读数');
  assert.equal(titleText('s1'), product.DICTIONARIES.en['ask.title'], '失败＋有缓存：标题不带状态句');
  // 恢复：下一次成功读取清失败档，摘要回实际在等数。
  stateResult = { ok: true, value: { serverNow: 1000, items: [{ batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q', options: [], multiSelect: false, receivedAt: 0, expiresAt: 61_000, phase: 'open' }] } };
  await poll();
  assert.ok(!summaryTexts('s1').includes(product.DICTIONARIES.en['ask.countStale']),
    '恢复后摘要不再标注上次读取');
  assert.equal(summaryTexts('s1').length, 1, '恢复后摘要报实际在等数');
  // 确无题且无错误 → 延迟撤下窗口内空态行可见、不摆摘要；窗口过后无面板、只留播报区
  //（修前红：空态行常驻）。
  stateResult = { ok: true, value: { serverNow: 1000, items: [] } };
  await poll();
  assert.deepEqual(summaryTexts('s1'), [], '全清帧：摘要不摆 0、不摆缓存计数');
  for (const fire of [...pendingTimers.values()]) fire();
  await flush();
  const cleared = renderComp(() => product.AskPanel({ ask: model, sessionId: 's1' }));
  assert.ok(isAnnouncerOnlyTree(product, cleared), '确无题（窗口过后）→ 无面板、只留播报区');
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
  assert.deepEqual(record().seen, { s1: ['b1'] }, '① 已见批次按会话分册写回（seen 为会话 → 批次数组映射，设计 §4.4）');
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
  //  记录按会话恢复——r1 对恢复模型是已知旧批，不是「新批」。）
  storage.set(REAL_KEY, JSON.stringify(
    { v: 1, generation: null, seen: { s1: ['r1', 'rX'] }, collapsed: ['r1', 'rX'], drafts: {} }));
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
  assert.deepEqual(record().seen, { s1: ['r1'] },
    '⑥ 恢复的已见映射按会话播种并裁剪到在场批次（rX 离场键清理）');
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

  // ⑦ 损坏记录丢弃：非 v1 / 非法字段形状 → 整体丢弃（不猜、不抛）。已见映射的
  //    值不是字符串数组（如 {s1:'b1'}）同样算损坏。
  for (const bad of [
    'not-json{',
    JSON.stringify({ v: 2, drafts: {} }),
    JSON.stringify({ v: 1, generation: null, seen: 'x', collapsed: [], drafts: {} }),
    JSON.stringify({ v: 1, generation: null, seen: { s1: 'b1' }, collapsed: [], drafts: {} }),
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

  // ⑧ 旧形状（扁平 seen 数组）＝无会话归属：只丢弃已见部分，记录其余部分照常
  //    恢复（收起 b7 保留）；该会话首次成功读取自行播种。
  storage.set(REAL_KEY, JSON.stringify({
    v: 1, generation: null, seen: ['b7'], collapsed: ['b7'], drafts: {}
  }));
  frame = { ok: true, value: { serverNow: 15_000, items: [itemOf('b7')] } };
  const modelLegacy = product.createAskModel(ctx, remoteOf());
  modelLegacy.actions.notePanelSession('s1');
  await flush();
  assert.equal(modelLegacy.store.getSnapshot().panelCollapsedBySession.s1, true,
    '⑧ 旧记录的扁平 seen 不致整条丢弃（收起照常恢复）');
  assert.deepEqual(record().seen, { s1: ['b7'] }, '⑧ 首次成功读取按会话重新播种并写回新形状');
  modelLegacy.dispose();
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

/** 无题消隐用例的共用装置（每个用例各建一份，互不继承状态）。
 *  设计 §8.0 的装置扩展（ASK-PANEL-READABILITY-022／ACTION-RECEIPT-022／SYNC-THROW-01）：
 *  - `state` 读取按会话分路兑现（`resolveFor(sid, frame)`）并记录每次 envelope
 *    （`stateSubmissions`，含轮转核对携带的 operationId）；
 *  - 动作替身按 `plan(action, {throwSync | reject | resolve})` 分档，每次调用记进
 *    `actionLog[action]`（默认 resolve undefined＝封套不明）；
 *  - `withDocument(fn)` 安装并还原 `globalThis.document` 替身：`elementFromPoint`
 *    按用例设定的 `hit` 返回、`getElementById` 查用例登记的元素、`hasFocus()` 读
 *    用例经 `setWindowFocused(bool)` 设定的窗口聚焦位（缺省聚焦）、监听只记调用；
 *  - `unmountItem()` 模拟 AskItem 卸载：先把 `activeElement` 复位到 body（DOM 已
 *    移除的真实形态），再运行该实例的 effect 清理——焦点落定的「清理先于父级
 *    effect」顺序由用例按「子级卸载 → 父级 renderPanel」驱动；
 *  - `makeAskPanelRig({ storage })` 把一个 Map 当 sessionStorage（window 通道经
 *    装载包裹注入），记录读回发生在模型构造期——用例须先种好 Map；
 *  - `renderPanel(sid)` 持久渲染（同一会话复用 hooks：AskPanel 的焦点落定父级
 *    要跨帧比较键集）。 */
async function makeAskPanelRig(options = {}) {
  const react = makeMiniReact();
  const pendingTimers = new Map();
  // 每个在途定时器登记时的延迟（毫秒）：等待反馈与收尾窗口的时长断言用。
  const timerDelays = new Map();
  let timerSeq = 0;
  const pollFns = [];
  const storage = options.storage ?? null;
  const product = await loadClientProduct(react, {
    ...(storage === null ? {} : {
      sessionStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => { storage.set(k, v); }
      }
    }),
    setInterval: (fn, ms) => { pollFns.push({ fn, ms }); return pollFns.length; },
    clearInterval: () => {},
    // 手控定时器：放行即从在途表移除（与真实 setTimeout 到期后不再可撤一致）；
    // 延迟毫秒数另记一份，用例按它断言等待反馈的定时器何时到点。
    setTimeout: (fn, ms) => {
      timerSeq += 1;
      const id = timerSeq;
      timerDelays.set(id, ms);
      pendingTimers.set(id, () => {
        pendingTimers.delete(id);
        timerDelays.delete(id);
        fn();
      });
      return id;
    },
    clearTimeout: (id) => { pendingTimers.delete(id); timerDelays.delete(id); }
  });
  const pendingState = [];
  const stateSubmissions = [];
  const actionLog = { answer: [], ignore: [], extend: [] };
  const actionPlan = {};
  // 被 {hang:true} 扣住的请求：用例稍后经 settleHeld 兑现或拒绝。
  const heldActions = [];
  const act = (name, submission) => {
    actionLog[name].push(submission);
    const plan = actionPlan[name] ?? {};
    if (plan.throwSync === true) throw new Error(`sync boom: ${name}`);
    if (plan.reject === true) return Promise.reject(new Error(`rpc reject: ${name}`));
    if (plan.hang === true) return new Promise((res, rej) => { heldActions.push({ name, res, rej }); });
    return Promise.resolve(plan.resolve);
  };
  const askRemoteNs = {
    state: (submission) => {
      stateSubmissions.push(submission);
      return new Promise((res) => { pendingState.push({ sid: submission.sessionId, res, done: false }); });
    },
    answer: (submission) => act('answer', submission),
    ignore: (submission) => act('ignore', submission),
    extend: (submission) => act('extend', submission)
  };
  // 发现读取替身（J79 系列，`options.discover` 显式开启）：缺省不挂——既有用例的
  // 命名空间代理保持「不含 discover」的形态（产品对缺方法按发现不可用计，不发
  // 请求、不记诊断）。开启后每次调用记进 discoverLog，回执由用例按到达次序兑现。
  const discoverLog = [];
  const pendingDiscover = [];
  if (options.discover === true) {
    askRemoteNs.discover = (submission) => {
      discoverLog.push(submission);
      return new Promise((res) => { pendingDiscover.push(res); });
    };
  }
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
  const resolveMatching = async (predicate, frame) => {
    for (const pending of pendingState) {
      if (pending.done || !predicate(pending)) continue;
      pending.done = true;
      pending.res(frame);
    }
    await flush();
  };
  // document 替身（设计 §8.0）：elementFromPoint 返回用例设定的 doc.hit；getElementById
  // 查 elementsById；监听只记调用。只在 withDocument 内安装，退出即还原——其他用例
  // 仍按「无 DOM 装载环境」跑。
  const docListeners = [];
  const elementsById = new Map();
  const focusLog = [];
  // 窗口聚焦位（AskItem onBlur 三分支：relatedTarget 空＋窗口失焦 → 焦点算仍在题内）。
  const focusState = { windowFocused: true };
  const doc = {
    visibilityState: 'visible',
    addEventListener: (event, fn, opts) => { docListeners.push({ event, fn, opts }); },
    removeEventListener: (event, fn) => {
      const at = docListeners.findIndex((l) => l.event === event && l.fn === fn);
      if (at >= 0) docListeners.splice(at, 1);
    },
    getElementById: (id) => elementsById.get(id) ?? null,
    createElement: () => ({ textContent: '' }),
    head: { appendChild() {} },
    elementFromPoint: () => doc.hit ?? null,
    activeElement: null,
    hasFocus: () => focusState.windowFocused
  };
  doc.body = { id: 'body' };
  /** 登记一个可聚焦元素替身：focus() 记进 focusLog；可带 querySelector 的首个按钮。 */
  const focusable = (id, firstButton = null) => {
    const element = {
      id,
      focus: () => { focusLog.push(id); doc.activeElement = element; },
      querySelector: (selector) => (selector === 'button' ? firstButton : null)
    };
    elementsById.set(id, element);
    return element;
  };
  /** 第一个选项按钮的替身（焦点落定目标）：focus() 记进 focusLog 并成 activeElement。 */
  const optionButton = (label) => {
    const element = { label, focus: () => { focusLog.push(label); doc.activeElement = element; } };
    return element;
  };
  /** 树内按类名找元素（props.children 与 children 两处都走）。 */
  const findByClass = (node, className) => {
    let hit;
    (function walk(node2) {
      if (hit !== undefined || node2 === null || typeof node2 !== 'object') return;
      if (Array.isArray(node2)) { node2.forEach(walk); return; }
      if (node2?.props?.className === className && hit === undefined) hit = node2;
      if (node2?.props?.children) walk(node2.props.children);
      if (node2?.children) walk(node2.children);
    })(node);
    return hit;
  };
  const allByClass = (node, className) => {
    const found = [];
    (function walk(node2) {
      if (node2 === null || typeof node2 !== 'object') return;
      if (Array.isArray(node2)) { node2.forEach(walk); return; }
      if (node2?.props?.className === className) found.push(node2);
      if (node2?.props?.children) walk(node2.props.children);
      if (node2?.children) walk(node2.children);
    })(node);
    return found;
  };
  /** 树内指定题的 AskItem 元素（props 即 AskPanel 传给 AskItem 的全部属性）。 */
  const askItemOf = (node, questionId) => {
    let hit;
    (function walk(node2) {
      if (hit !== undefined || node2 === null || typeof node2 !== 'object') return;
      if (Array.isArray(node2)) { node2.forEach(walk); return; }
      if (node2?.type === product.AskItem && node2.props?.item?.questionId === questionId && hit === undefined) hit = node2;
      if (node2?.props?.children) walk(node2.props.children);
      if (node2?.children) walk(node2.children);
    })(node);
    return hit;
  };
  const rig = {
    react, product, model, entry, pendingState, pendingTimers, published, withdrawn,
    stateSubmissions, actionLog, doc, elementsById, focusLog, focusable, optionButton, storage,
    discoverLog, timerDelays,
    /** 结算最早一条被扣住的 name 请求：{resolve:回执} 或 {reject:错误}。 */
    settleHeld: (name, outcome) => {
      const at = heldActions.findIndex((held) => held.name === name);
      assert.ok(at >= 0, `装置：${name} 没有被扣住的请求`);
      const [held] = heldActions.splice(at, 1);
      if (outcome.reject !== undefined) held.rej(outcome.reject);
      else held.res(outcome.resolve);
    },
    /** 兑现全部在途发现读取（装置须以 `{ discover: true }` 构造）。 */
    resolveDiscover: async (frame) => {
      for (const res of pendingDiscover.splice(0)) res(frame);
      await flush();
    },
    /** 只兑现最早发出的一条在途发现读取（同一周期内回执先后到达的时序用）。 */
    resolveDiscoverFirst: async (frame) => {
      const res = pendingDiscover.shift();
      if (res !== undefined) res(frame);
      await flush();
    },
    en: product.DICTIONARIES.en,
    /** 渲染面板，并把每张题卡只读展开（题卡的首帧树挂在该题的 AskItem 元素下）：
     *  面板树因此带着面板里看得到的全部文字与行——题卡里的故障行、提示行、确认行
     *  从面板树上找得到。题卡不跑 effect、不订阅，不占用 renderItem 的实例。整树按
     *  类名找会把题卡里的行混进来：断言「面板级」的行用 panelLevelRowsOf。 */
    renderPanel: (sessionId = 's1') => {
      const tree = react.renderKept('panel:' + sessionId,
        () => entry.renderFn({ sessionId, ...entry.meta.inject() }));
      (function expand(node) {
        if (node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(expand); return; }
        if (node.type === product.AskItem) node.children = [react.peek(() => product.AskItem(node.props))];
        if (node.props?.children) expand(node.props.children);
        if (node.children) expand(node.children);
      })(tree);
      return tree;
    },
    /** 窗口聚焦位切换（document.hasFocus 替身）。 */
    setWindowFocused: (on) => { focusState.windowFocused = on; },
    /** 模拟 AskItem 卸载：activeElement 先复位到 body（DOM 已移除），再跑清理。 */
    unmountItem: () => { doc.activeElement = doc.body; react.__unmount(); },
    it: (batchId, questionId, sessionId, expiresAt, options = []) => ({
      batchId, questionId, sessionId, question: `题 ${questionId}`, options,
      multiSelect: false, receivedAt: 0, expiresAt, phase: 'open'
    }),
    /** 动作替身分档：{throwSync:true} 调用即抛；{reject:true} 返回拒绝 Promise；
     *  {resolve:值} 兑现该回执（缺省 undefined＝封套不明）；{hang:true} 扣住请求
     *  不兑现（等待反馈的各时点靠它把在途期撑开），由 settleHeld 结算。 */
    plan: (action, next) => { actionPlan[action] = next; },
    /** 兑现全部在途读取（替身 state 忽略 envelope，多路同帧）。 */
    resolve: (frame) => resolveMatching(() => true, frame),
    /** 只兑现指定会话的在途读取（按会话分路）。 */
    resolveFor: (sid, frame) => resolveMatching((pending) => pending.sid === sid, frame),
    /** 安装 document 替身跑一段，退出还原（监听记录随之作废）。 */
    withDocument: async (fn) => {
      globalThis.document = doc;
      try {
        return await fn(doc);
      } finally {
        delete globalThis.document;
      }
    },
    /** 渲染面板并返回指定题的 AskItem 元素。 */
    itemEl: (questionId, sessionId = 's1') => askItemOf(rig.renderPanel(sessionId), questionId),
    /** 以给定 props 挂载一个 AskItem（新组件实例，hooks 从头开始）。 */
    renderItem: (props) => react.render(() => product.AskItem(props)),
    findByClass, allByClass, askItemOf,
    /** document 替身与其监听记录（页签可见性用例驱动 visibilitychange）。 */
    doc, docListeners,
    /** 让已排队的 Promise 回调跑完（动作回执处理、补读发出）。 */
    flush: async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); },
    /** 重挂：dispose 当前模型后用同一 storage 新造一套装置（J76 刷新恢复腿共用）。 */
    remount: async () => {
      model.dispose();
      return makeAskPanelRig(options);
    },
    /** 驱动一次轮询并兑现全部在途读取。 */
    pollAndResolve: async (frame) => { pollFns[0].fn(); await flush(); await resolveMatching(() => true, frame); },
    /** 驱动一次轮询（不兑现），返回这次读取携带的 envelope。 */
    pollOnly: async (sid) => {
      pollFns[0].fn();
      await flush();
      return sid === undefined ? stateSubmissions[stateSubmissions.length - 1]
        : [...stateSubmissions].reverse().find((submission) => submission.sessionId === sid);
    },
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
    /** 整体替换设置 scope 快照并通知（值层／用户层任意形状；走 applyConfig）。 */
    setSnap: async (next) => {
      snap = next;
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
  return rig;
}

test('J-EMPTY-1：冷启动、无题、空读成功 → 无面板、只留播报区；面板渲染函数仍登记观察会话并发起来读', async () => {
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

test('J-EMPTY-2：延迟撤下窗口——窗口内仍渲染空态、窗口内再空读不截断、到期自行 notify 后只剩播报区、窗口内关闭开关复位', async () => {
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

test('J-EMPTY-3：窗口过后再出新题 → 面板重挂、载体重发、草稿由模型还原；窗口内再出新题 → 定时器取消、载体不撤不重发', async () => {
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

test('J-EMPTY-4：故障档不消隐——有过成功读取后的读取失败、服务缺席、加时无在窗批、所属会话的动作失败照常渲染；首读失败且从未成功读过 → 仅播报区', async () => {
  const rig = await makeAskPanelRig();
  // 对照：首次读取失败且从未成功读过（readBySession 缺席）→ 仅播报区（与 J-EMPTY-1／J60 一致）。
  rig.renderPanel('s1');
  await rig.resolve(undefined);
  assert.equal(rig.model.store.getSnapshot().readFailedBySession.s1, true, '前置：读取失败档（本会话）');
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '首读失败（无成功分册）');
  // 空读成功（readBySession.s1 在场）→ 仍仅播报区。
  await rig.pollAndResolve({ ok: true, value: { serverNow: 1000, items: [] } });
  assert.notEqual(rig.model.store.getSnapshot().readBySession.s1, undefined, '前置：已有成功读取');
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '空读成功');
  // 有过成功读取后的读取失败（无题）→ 面板在场、读取失败行可见（stale 含零条目，
  // 设计 §5.1）；无条目时不出「提交入口已关闭」行（没有可关的入口）。
  await rig.pollAndResolve(undefined);
  const stateFailed = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '有过成功读取后的失败');
  assert.ok(rig.textsOf(stateFailed).includes(rig.en['ask.stateFailed']), '读取失败行在场（ask.stateFailed）');
  assert.ok(rig.textsOf(stateFailed).includes(rig.en['ask.stateRetrying']), '轮询在册 → 追加自动重试句');
  assert.ok(!rig.textsOf(stateFailed).includes(rig.en['ask.submitBlocked']), '无条目时不摆提交入口关闭行');
  // 服务缺席（回执证实 gateway/invocation-unavailable）→ 面板在场、ask.unavailable 可见。
  await rig.pollAndResolve({ ok: false, error: { code: 'gateway/invocation-unavailable' } });
  const gone = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '服务缺席');
  assert.ok(rig.textsOf(gone).includes(rig.en['ask.unavailable']), '服务缺席行在场（ask.unavailable）');
  assert.ok(!rig.textsOf(gone).includes(rig.en['ask.stateFailed']), '服务缺席档不与 stateFailed 同屏');
  // 恢复：空读成功 → 无面板。
  await rig.pollAndResolve({ ok: true, value: { serverNow: 2000, items: [] } });
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '恢复后');
  // 加时无在窗批（直改快照：extend 链路由 J23e／E7 锚定；按会话键入的动作故障，
  // 设计 §4.5）→ 面板在场、行可见。
  const live = rig.model.store.getSnapshot();
  live.actionFaults = [{ sessionId: 's1', action: 'extend', batchId: null, questionId: null, kind: 'no-waiting' }];
  const noWaiting = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '加时无在窗批');
  assert.ok(rig.textsOf(noWaiting).includes(rig.en['ask.extendNoWaiting']), '加时无在窗批行在场（ask.extendNoWaiting）');
  // 所属会话的动作失败（直改快照：提交链路由 J23 锚定）→ 面板在场；他方会话不冒充。
  live.actionFaults = [{ sessionId: 's1', action: 'answer', batchId: 'b1', questionId: 'q1', kind: 'unconfirmed' }];
  const actionFailed = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '所属会话动作失败');
  assert.ok(rig.textsOf(actionFailed).includes(rig.en['ask.callFailed']), '动作失败行在场（ask.callFailed）');
  rig.renderPanel('s2');
  rig.assertAnnouncerOnly(rig.renderPanel('s2'), '他方会话（动作失败不冒充）');
  // 在途登记同样计入面貌：加时在途（题已清空）到提示时点后面板不消隐，面板级提示行
  // 在场（ASK-ACTION-FEEDBACK-01：不足 7 秒时零题会话不显示面板——J80l 锚定）。
  live.actionFaults = [];
  live.pendingExtendBySession = { s1: 'op.x.pending' };
  live.pendingAtByOp = { 'op.x.pending': Date.now() - 7000 };
  const pendingPanel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '加时在途');
  assert.ok(rig.textsOf(pendingPanel).includes(rig.en['ask.extendFailed'])
    && rig.textsOf(pendingPanel).includes(rig.en['ask.checking']),
    '面板级提示行按动作分句＋ask.checking（设计 §4.6）');
  rig.model.dispose();
});

test('J-EMPTY-5：面板收起时全清 → 立即撤下、无窗口、只剩播报区', async () => {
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

// ---------------------------------------------------------------------------
// 提问面板包一（round-1202 设计 §4.7：ASK-PANEL-READABILITY-022／ASK-ACTION-
// RECEIPT-022／ASK-SYNC-THROW-01）。装置为 §8.0 扩展后的 makeAskPanelRig：面板
// 经真实模型渲染，AskItem 元素以 AskPanel 传入的 props 挂载；组件状态变化由
// shim 自行重渲（rig.react.__lastTree），面板级 props 变化须重新渲染面板再挂载。
// ---------------------------------------------------------------------------

/** AskItem 渲染树的常用部位（不传 tree 时读 shim 的最近一次渲染）。 */
function itemParts(rig) {
  const cur = () => rig.react.__lastTree;
  const opts = (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-opts');
  return {
    cur,
    opts,
    row: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-row'),
    submit: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-submit'),
    skip: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-skip'),
    reason: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-reason'),
    pending: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-pending'),
    note: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-note'),
    custom: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-custom'),
    optctl: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-optctl'),
    textarea: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-input'),
    question: (tree) => rig.findByClass(tree ?? cur(), 'ats-ask-text'),
    /** 选第一个预设项。 */
    pickFirst: (tree) => opts(tree).children[0].props.onClick(),
    /** 树内可聚焦元素计数：button／textarea 且未 disabled。 */
    focusables: (tree) => {
      const found = [];
      (function walk(node) {
        if (node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if ((node?.type === 'button' || node?.type === 'textarea') && node.props?.disabled !== true) found.push(node);
        if (node?.props?.children) walk(node.props.children);
        if (node?.children) walk(node.children);
      })(tree ?? cur());
      return found;
    }
  };
}
const pendingKey = (sid, batchId, questionId) => `${sid}\u0000${batchId}\u0000${questionId}`;
const faultKeyOf = (f) => [f.sessionId, f.action, f.batchId, f.questionId].map((v) => (typeof v === 'string' ? v : '')).join('\u0000');
const faultsOf = (snapshot, action, batchId, questionId) => (snapshot.actionFaults ?? [])
  .filter((f) => faultKeyOf(f) === faultKeyOf({ sessionId: 's1', action, batchId, questionId }));
/** 回执重查：先兑现在途的读取（动作自带的立即复查会占轮转位，且不能与重查帧串
 * 台），再按轮转找到携带目标 operationId 的那次读取——中间轮到的其他在途按
 * unconfirmed 兑现（不改变任何登记）——最后用给定回执兑现。 */
async function recheck(rig, expectedOpId, receipt, items) {
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items } });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const env = await rig.pollOnly('s1');
    const hit = env.operationId === expectedOpId;
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items, receipt: hit ? receipt : { state: 'unconfirmed' } } });
    if (hit) return;
  }
  assert.fail(`轮转 4 次内未核对到目标 operationId ${expectedOpId}`);
}
const deliveredFrame = (items) => ({ ok: true, value: { serverNow: 5000, items } });

test('J70：首看引导非错误——原因行 data-tone=guide、aria-describedby 关联、aria-invalid 缺席；按下禁用提交（含按钮内子孙）才转错误色；选择变化复位', async () => {
  // 修前：首帧原因行即错误色且无 data-tone；行上无 onPointerDown；选项组无 aria-describedby。
  const rig = await makeAskPanelRig();
  await rig.withDocument(async (doc) => {
    const multi = { ...rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }, { label: 'b' }]), multiSelect: true };
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([multi]));
    const p = itemParts(rig);
    rig.renderItem(rig.itemEl('q1').props);
    // 首帧：引导色、说明行与选项组／提交关联、无 aria-invalid。
    assert.equal(p.reason().props['data-tone'], 'guide', '首帧 data-tone=guide（修前：属性不存在）');
    assert.equal(String(p.reason().children), rig.en['ask.needAnswerMulti'], '文本＝ask.needAnswerMulti（多选题）');
    assert.ok(typeof p.reason().props.id === 'string' && p.reason().props.id !== '', '原因行有稳定 id');
    assert.equal(p.opts().props['aria-describedby'], p.reason().props.id, '选项组 aria-describedby 指向原因行 id');
    assert.equal(p.submit().props['aria-describedby'], p.reason().props.id, '提交按钮 aria-describedby 指向原因行 id');
    assert.equal(p.opts().props['aria-invalid'], undefined, '引导档无 aria-invalid');
    assert.equal(p.submit().props.disabled, true, '前置：未选择时提交禁用');
    assert.equal(typeof p.row().props.onPointerDown, 'function', '.ats-ask-row 挂 onPointerDown（修前：不在 row 的 props 上）');
    // 指针落在别处：不算尝试。
    doc.hit = { closest: () => null };
    p.row().props.onPointerDown({ clientX: 50, clientY: 22 });
    assert.equal(p.reason().props['data-tone'], 'guide', '按下位置不是提交按钮：仍为引导');
    // 指针落在禁用提交按钮上（几何命中由 elementFromPoint 判，命中为按钮内 span 同样算）。
    const submitAtFirst = p.submit();
    for (const hit of [
      { className: 'ats-ask-submit', closest: (sel) => (sel === '.ats-ask-submit' ? submitAtFirst : null) },
      { className: 'ats-ask-inner', closest: (sel) => (sel === '.ats-ask-submit' ? submitAtFirst : null) }
    ]) {
      doc.hit = hit;
      p.row().props.onPointerDown({ clientX: 50, clientY: 22 });
      assert.equal(p.reason().props['data-tone'], 'error', `按下禁用提交（命中 ${hit.className}）→ data-tone=error`);
      assert.equal(p.opts().props['aria-invalid'], 'true', '选项组 aria-invalid="true"');
      assert.equal(String(p.reason().children), rig.en['ask.needAnswerMulti'], '原因行文本不变');
      assert.equal(p.opts().props['aria-describedby'], p.reason().props.id, 'aria-describedby 关联保持');
    }
    // 无坐标事件（非指针）：不改 attempted。
    doc.hit = null;
    p.row().props.onPointerDown({});
    assert.equal(p.reason().props['data-tone'], 'error', '无坐标事件不改状态');
    // 选择一项 → 原因行消失、aria-describedby 退场；取消选择 → 原因行回 guide（attempted 复位）。
    p.pickFirst();
    assert.equal(p.reason(), undefined, '有效选择：无原因行');
    assert.equal(p.submit().props['aria-describedby'], undefined, '无原因行时提交不带 aria-describedby');
    assert.equal(p.submit().props.disabled, false, '有效选择可提交');
    p.pickFirst(); // 多选：再点取消
    assert.equal(p.reason().props['data-tone'], 'guide', '取消选择后原因行回 guide（修前变异：删 attempted 复位则仍 error）');
    assert.equal(p.opts().props['aria-invalid'], undefined, '复位后无 aria-invalid');
    // 在途题按下禁用提交不置 attempted（审查注意 2）：pendingOp 在场时按下不转错误色。
    const pendingProps = { ...rig.itemEl('q1').props, pendingOp: { action: 'answer', operationId: 'op.x.1.a' } };
    rig.renderItem(pendingProps);
    doc.hit = { closest: (sel) => (sel === '.ats-ask-submit' ? p.submit() : null) };
    p.row().props.onPointerDown({ clientX: 50, clientY: 22 });
    assert.equal(p.reason().props['data-tone'], 'guide', '在途题按下禁用提交：attempted 不置真，仍引导色');
    rig.model.dispose();
  });
});

test('J70b：组合期引导色——组合中原因行为中性引导且提交禁用；组合结束按 attempted 与有效性复位', async () => {
  const rig = await makeAskPanelRig();
  await rig.withDocument(async (doc) => {
    const single = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([single]));
    const p = itemParts(rig);
    rig.renderItem(rig.itemEl('q1').props);
    p.optctl().props.onClick(); // 展开自定义（选中、草稿空 → needCustom）
    assert.equal(p.reason().props['data-tone'], 'guide', '自定义空白：引导色');
    assert.equal(String(p.reason().children), rig.en['ask.needCustom'], '就近原因＝ask.needCustom');
    p.textarea().props.onCompositionStart();
    assert.equal(String(p.reason().children), rig.en['ask.composing'], '组合中原因＝ask.composing');
    assert.equal(p.reason().props['data-tone'], 'guide', '组合中仍为引导色（修前变异：组合期并进错误档则色错）');
    assert.equal(p.submit().props.disabled, true, '组合中提交禁用');
    assert.equal(p.opts().props['aria-invalid'], undefined, '未尝试过：无 aria-invalid');
    p.textarea().props.onCompositionEnd();
    assert.equal(String(p.reason().children), rig.en['ask.needCustom'], '组合结束回到有效性档');
    assert.equal(p.reason().props['data-tone'], 'guide', '未尝试过：仍引导色');
    // 曾按下禁用提交（attempted）再进入组合：组合句中性，aria-invalid 仍在；结束后转错误色。
    doc.hit = { closest: (sel) => (sel === '.ats-ask-submit' ? p.submit() : null) };
    p.row().props.onPointerDown({ clientX: 50, clientY: 22 });
    assert.equal(p.reason().props['data-tone'], 'error', '按下后：错误色');
    p.textarea().props.onCompositionStart();
    assert.equal(String(p.reason().children), rig.en['ask.composing'], '组合中原因优先');
    assert.equal(p.reason().props['data-tone'], 'guide', '组合句恒中性');
    assert.equal(p.opts().props['aria-invalid'], 'true', 'attempted 已真：aria-invalid 保持');
    p.textarea().props.onCompositionEnd();
    assert.equal(p.reason().props['data-tone'], 'error', '组合结束：attempted＋无效 → 错误色');
    p.textarea().props.onChange({ target: { value: '自定义回答' } });
    assert.equal(p.reason(), undefined, '填写有效文本：原因行退场');
    assert.equal(p.submit().props.disabled, false, '可提交');
    rig.model.dispose();
  });
});

/** 收集树内所有 id 与 aria 引用（J70c／J70d 用：IDREF 必须在树内解析得到）。 */
function domIdAudit(tree) {
  const ids = [];
  const refs = [];
  (function walk(node) {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const p = node.props ?? {};
    if (typeof p.id === 'string' && p.id !== '') ids.push(p.id);
    for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
      if (typeof p[attr] === 'string' && p[attr] !== '') {
        for (const ref of p[attr].split(/\s+/)) refs.push({ attr, ref });
      }
    }
    if (p.children) walk(p.children);
    if (node.children) walk(node.children);
  })(tree);
  return { ids, refs };
}

test('J70c：含空白题号的 id 合法——题干 id 未被二次编码、原因行／输入框 id 用独立前缀且对题号编码；全部 IDREF 在树内可解析', async () => {
  const rig = await makeAskPanelRig();
  const q = rig.it('ask-1-ab', 'q 1\tb', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q]));
  const p = itemParts(rig);
  const props = rig.itemEl('q 1\tb').props;
  const tree = rig.renderItem(props);
  assert.equal(p.question(tree).props.id, 'ats-q-ask-1-ab-q%201%09b',
    '题干 id 沿用现有 questionDomId（题号编码一次，不双重编码）');
  assert.equal(p.reason(tree).props.id, 'ats-ask-r-ask-1-ab.q%201%09b', '原因行 id＝独立前缀＋编码后的批次.题号');
  assert.equal(p.opts(tree).props['aria-labelledby'], p.question(tree).props.id, '选项组 aria-labelledby 指向题干 id');
  assert.equal(p.opts(tree).props['aria-describedby'], p.reason(tree).props.id, '选项组 aria-describedby 指向原因行 id');
  assert.ok(String(p.submit(tree).props['aria-describedby']).split(' ').includes(p.reason(tree).props.id),
    '提交按钮 aria-describedby 含原因行 id');
  // 展开自定义输入框：id 独立前缀；aria-controls 指向它。
  p.optctl(tree).props.onClick();
  const expanded = rig.react.__lastTree;
  assert.equal(p.textarea(expanded).props.id, 'ats-ask-i-ask-1-ab.q%201%09b', '输入框 id＝独立前缀＋编码后的批次.题号');
  assert.equal(p.optctl(expanded).props['aria-controls'], p.textarea(expanded).props.id, 'aria-controls 指向输入框 id');
  const audit = domIdAudit(expanded);
  for (const id of audit.ids) assert.doesNotMatch(id, /\s/, `id 不含 ASCII 空白：${JSON.stringify(id)}`);
  for (const { attr, ref } of audit.refs) assert.ok(audit.ids.includes(ref), `${attr} 的引用 ${ref} 在树内可解析`);
  rig.model.dispose();
});

test('J70d：跨题不撞 id——同批 q1="q"、q2="q-reason" 时原因行／输入框 id 与任一题干 id 不同；两题 IDREF 各自解析到本题', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('ask-2-cd', 'q', 's1', 9000, [{ label: 'a' }]);
  const q2 = rig.it('ask-2-cd', 'q-reason', 's1', 9000, [{ label: 'b' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1, q2]));
  const p = itemParts(rig);
  const trees = ['q', 'q-reason'].map((qid) => rig.renderItem(rig.itemEl(qid).props));
  const all = [];
  for (const tree of trees) {
    p.optctl(tree).props.onClick();
    all.push(rig.react.__lastTree);
  }
  const ids = all.flatMap((tree) => domIdAudit(tree).ids);
  assert.equal(new Set(ids).size, ids.length, `树内 id 无重复：${JSON.stringify(ids)}`);
  const q1ReasonId = p.reason(all[0]).props.id;
  const q2QuestionId = p.question(all[1]).props.id;
  const q1InputId = p.textarea(all[0]).props.id;
  assert.equal(q1ReasonId, 'ats-ask-r-ask-2-cd.q', 'q1 原因行 id（独立前缀）');
  assert.equal(q2QuestionId, 'ats-q-ask-2-cd-q-reason', 'q2 题干 id（现有 ats-q- 空间）');
  assert.notEqual(q1ReasonId, q2QuestionId, 'q1 原因行 id 不与 q2 题干 id 相撞（修前变异：questionDomId+"-reason" 会同 id）');
  assert.notEqual(q1InputId, q2QuestionId, 'q1 输入框 id 不与任一题干 id 相撞');
  for (const [index, tree] of all.entries()) {
    const audit = domIdAudit(tree);
    for (const { attr, ref } of audit.refs) assert.ok(audit.ids.includes(ref), `题 ${index + 1} 的 ${attr} 引用 ${ref} 在本题树内可解析`);
    assert.equal(p.opts(tree).props['aria-labelledby'], p.question(tree).props.id, `题 ${index + 1} 选项组名称指向本题题干`);
    assert.equal(p.opts(tree).props['aria-describedby'], p.reason(tree).props.id, `题 ${index + 1} 说明指向本题原因行`);
  }
  rig.model.dispose();
});

test('J71：自定义项收起／展开——无草稿时只一行选择项；选中或有草稿时展开三行输入框；可聚焦站点数随之增减', async () => {
  // 修前：首帧恒有 textarea。
  const rig = await makeAskPanelRig();
  const opts2 = [{ label: 'a' }, { label: 'b' }];
  const single = rig.it('b1', 'q1', 's1', 9000, opts2);
  const multi = { ...rig.it('b1', 'q2', 's1', 9000, opts2), multiSelect: true };
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([single, multi]));
  const p = itemParts(rig);
  // 收起态：无 textarea、无 aria-controls。
  let tree = rig.renderItem(rig.itemEl('q1').props);
  assert.equal(p.textarea(tree), undefined, '无草稿：.ats-ask-custom 内无 textarea（修前：恒有）');
  assert.equal(p.optctl(tree).props['aria-checked'], 'false', '自定义未选中');
  assert.equal(p.optctl(tree).props['aria-controls'], undefined, '收起态无 aria-controls');
  assert.equal(p.focusables(tree).length, opts2.length + 2, '收起且提交禁用：n 个预设＋自定义控件＋不答');
  p.pickFirst(tree);
  assert.equal(p.focusables().length, opts2.length + 3, '收起且有效：每题 n＋3（预设 n＋自定义控件＋提交＋不答）');
  // 展开：点击自定义控件 → textarea 出现、rows=3、aria-controls 指向它。
  p.optctl().props.onClick();
  assert.ok(p.textarea() !== undefined, '选中自定义 → textarea 出现');
  assert.equal(p.textarea().props.rows, 3, '多行输入框 rows=3');
  assert.equal(p.optctl().props['aria-controls'], p.textarea().props.id, 'aria-controls 指向输入框 id');
  assert.equal(p.focusables().length, opts2.length + 3, '展开但自定义空白（提交禁用）：n＋3');
  p.textarea().props.onChange({ target: { value: '我的回答' } });
  assert.equal(p.focusables().length, opts2.length + 4, '展开且有效：n＋4');
  // 取消选择、草稿非空 → 输入框仍在；清空草稿并取消 → 消失。
  p.optctl().props.onClick();
  assert.equal(p.optctl().props['aria-checked'], 'false', '取消自定义选择');
  assert.ok(p.textarea() !== undefined, '草稿非空：输入框仍在（修前变异：展开条件去掉 draft 则不可见）');
  assert.equal(p.textarea().props.value, '我的回答', '草稿保留');
  p.textarea().props.onChange({ target: { value: '' } });
  assert.equal(p.textarea(), undefined, '草稿清空且未选中：输入框收起');
  // 模型草稿还原：有草稿的题重挂即展开。
  const q2 = rig.model.store.getSnapshot().items.find((it) => it.questionId === 'q2');
  rig.model.actions.noteDraft(q2, { custom: false, draft: '还原草稿' });
  tree = rig.renderItem(rig.itemEl('q2').props);
  assert.ok(p.textarea(tree) !== undefined, '重挂时模型有草稿 → 直接展开');
  assert.equal(p.textarea(tree).props.value, '还原草稿', '草稿从模型还原');
  rig.model.dispose();
});

test('J72：无内滚动与题组属性——每题 role=group＋aria-posinset／aria-setsize／aria-labelledby；无可见题位行；.ats-ask-panel 不再内滚、题间分隔线在场', async () => {
  const rig = await makeAskPanelRig();
  const items = [rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]), rig.it('b1', 'q2', 's1', 9000), rig.it('b2', 'q3', 's1', 9000, [{ label: 'x' }, { label: 'y' }])];
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame(items));
  const p = itemParts(rig);
  const panel = rig.renderPanel('s1');
  assert.equal(rig.allByClass(panel, 'ats-ask-pos').length, 0, '无可见题位行节点（.ats-ask-pos 不做）');
  for (const [index, item] of items.entries()) {
    const el = rig.askItemOf(panel, item.questionId);
    assert.ok(el !== undefined, `题 ${item.questionId} 的 AskItem 在场`);
    const tree = rig.renderItem(el.props);
    assert.equal(tree.props.className, 'ats-ask-q', '题根节点 .ats-ask-q');
    assert.equal(tree.props.role, 'group', `题 ${item.questionId} role="group"（修前：无）`);
    assert.equal(tree.props['aria-posinset'], index + 1, `aria-posinset＝${index + 1}`);
    assert.equal(tree.props['aria-setsize'], items.length, 'aria-setsize＝题数（修前变异：删则读屏无总数）');
    assert.equal(tree.props['aria-labelledby'], p.question(tree).props.id, 'aria-labelledby 指向题干 id');
    assert.equal(el.props.position, index + 1, 'AskPanel 传 position');
    assert.equal(el.props.setSize, items.length, 'AskPanel 传 setSize');
  }
  const css = rig.product.ASK_CSS;
  const panelRule = /\.ats-ask-panel\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.ok(panelRule !== '', '前置：.ats-ask-panel 规则在场（审查 S1：规则整体缺席时下面两条 doesNotMatch 会空转）');
  assert.doesNotMatch(panelRule, /max-height/, '.ats-ask-panel 不含 max-height（修前：60vh）');
  assert.doesNotMatch(panelRule, /overflow/, '.ats-ask-panel 不含 overflow（修前：auto——窄屏仍内滚）');
  const separator = /\.ats-ask-q \+ \.ats-ask-q\{([^}]*)\}/.exec(css)?.[1];
  assert.ok(separator !== undefined, '题间分隔规则 .ats-ask-q + .ats-ask-q 在场');
  assert.match(separator, /var\(--dsw-alias-border-l4\)/, '分隔线取主题边框变量');
  rig.model.dispose();
});

test('J72b：提交后焦点——题落定卸载时焦点到下一题第一个选项；无下一题到面板标题；题仍在场（收起／切换）不动焦点；窗口失焦不算离开本题', async () => {
  // 修前：焦点落 body（无落定逻辑，替身记 null）。装置按设计 §8.0：AskItem 卸载由
  // unmountItem() 模拟（activeElement 先复位到 body、再跑 effect 清理 → 上报
  // onFocusLostOnUnmount），父级 AskPanel 持久渲染（renderPanel 复用 hooks）在
  // 渲染时对比前后两帧键集、在提交后的 effect 里聚焦；registerFirstOption(key,
  // node) 是父级取得聚焦目标的唯一途径（替身无 querySelector、不调 ref）。
  const rig = await makeAskPanelRig();
  await rig.withDocument(async () => {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 9000, [{ label: 'b' }, { label: 'c' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2]));
    const p = itemParts(rig);
    const q1Props = rig.itemEl('q1').props;
    const q2El = rig.itemEl('q2');
    const q2Props = q2El.props;
    assert.equal(typeof q1Props.onFocusLostOnUnmount, 'function', '题带 onFocusLostOnUnmount 回调（卸载上报）');
    assert.equal(typeof q1Props.registerFirstOption, 'function', '题带 registerFirstOption 回调（第一个选项登记）');
    assert.equal(q1Props.titleId, undefined, '题不再带面板标题 id（落位由父级决定）');
    assert.equal(q1Props.nextOptsId, undefined, '题不再带下一题选项组 id（落位由父级按键集计算）');
    // 第一选项按钮经 ref 回调登记（替身不调 ref：用例直接调节点上的 ref）。
    const firstOptRef = p.opts(rig.renderItem(q2Props)).children[0].props.ref;
    assert.equal(typeof firstOptRef, 'function', '第一个选项按钮带 ref 回调');
    const optOfQ2 = rig.optionButton('opt:q2');
    firstOptRef(optOfQ2);
    // 非首项不带 ref。
    assert.equal(p.opts().children[1].props.ref, undefined, '非首个选项不登记');
    const titleId = 'ats-ask-title-s1';
    rig.focusable(titleId);
    /** 题落定的装置：焦点放进题（renderItem＋onFocus），可选地先经历一次 blur，
     *  再兑现下一帧（题离场），先渲染父级（算 nextKeyAfter；此时无上报不聚焦），
     *  再模拟卸载（activeElement→body＋清理上报），最后渲染父级跑 effect。返回
     *  这一腿新增的 focusLog。 */
    const settle = async (props, blur, nextItems) => {
      const before = rig.focusLog.length;
      const tree = rig.renderItem(props);
      tree.props.onFocus();
      if (blur) blur(tree);
      await rig.pollAndResolve(deliveredFrame(nextItems));
      rig.renderPanel('s1');
      rig.unmountItem();
      assert.equal(rig.doc.activeElement, rig.doc.body, '卸载时 activeElement 已是 body（清理里不能再读它）');
      rig.renderPanel('s1');
      return rig.focusLog.slice(before);
    };
    // 题仍在场（收起／切换会话形态）→ 面板整体卸载子树：清理上报，但键集没变，
    // 父级不产生落位动作。
    {
      const before = rig.focusLog.length;
      rig.renderItem(q1Props).props.onFocus();
      rig.model.actions.togglePanel('s1', true);
      rig.unmountItem();
      const collapsedPanel = rig.renderPanel('s1');
      assert.equal(rig.findByClass(collapsedPanel, 'ats-ask-row'), undefined, '前置：收起态无题体');
      assert.equal(rig.focusLog.length, before, '题仍在场时卸载（收起）：不动焦点');
      rig.model.actions.togglePanel('s1', false);
      rig.renderPanel('s1');
    }
    // onBlur 三分支（设计 §6）：
    // ① relatedTarget 非空（焦点去了别处）→ 焦点不在本题内：题落定不抢焦点。
    assert.deepEqual(await settle(q1Props, (tree) => tree.props.onBlur({ relatedTarget: { id: 'elsewhere' } }), [q2]),
      [], 'relatedTarget 非空：已离开本题，落定卸载不动焦点');
    // ② relatedTarget 空且窗口仍聚焦 → 同样算离开。
    assert.deepEqual(await settle(q2Props, (tree) => tree.props.onBlur({ relatedTarget: null }), []),
      [], 'relatedTarget 空且窗口聚焦：算离开本题，落定卸载不动焦点');
    // ③ relatedTarget 空且窗口失焦 → 焦点算仍在题内；末题落定 → 焦点到面板标题
    //（空态延迟窗口内标题按钮仍在）。
    const q3 = rig.it('b3', 'q3', 's1', 9000);
    await rig.pollAndResolve(deliveredFrame([q3]));
    rig.renderPanel('s1');
    const q3Props = rig.itemEl('q3').props;
    assert.deepEqual(await settle(q3Props, (tree) => {
      rig.setWindowFocused(false);
      tree.props.onBlur({ relatedTarget: null });
      rig.setWindowFocused(true);
    }, []), [titleId], '窗口失焦期卸载：仍按「焦点在本题内」落位——末题 → 面板标题');
    // 主例：焦点在题内、题落定（下一帧只剩题 2）→ 焦点到题 2 第一个选项按钮。
    // 顺序：子级清理（上报）先于父级 effect（聚焦）——父级 effect 若先跑则无上报、
    // 不聚焦（settle 内先渲染父级那一腿已证：无上报时 effect 空转），再按正确顺序
    //（卸载 → 父级 effect）落位。
    await rig.fireAllTimers();
    const q4 = rig.it('b4', 'q4', 's1', 9000);
    const q5 = rig.it('b4', 'q5', 's1', 9000, [{ label: 'b' }, { label: 'c' }]);
    await rig.pollAndResolve(deliveredFrame([q4, q5]));
    rig.renderPanel('s1');
    const q4Props = rig.itemEl('q4').props;
    const q5Props = rig.itemEl('q5').props;
    const optOfQ5 = rig.optionButton('opt:q5');
    p.opts(rig.renderItem(q5Props)).children[0].props.ref(optOfQ5); // 替身不调 ref：用例直接调
    assert.deepEqual(await settle(q4Props, null, [q5]), ['opt:q5'], '落定卸载 → 下一题第一个选项按钮获得焦点');
    assert.equal(rig.doc.activeElement, optOfQ5, '焦点确已落到该按钮替身');
    // 节点注销（ref(null)）后不再作为落位目标。
    p.opts(rig.renderItem(q5Props)).children[0].props.ref(null);
    // 焦点不在题内（用户在别处）→ 不抢焦点。
    const q6 = rig.it('b6', 'q6', 's1', 9000);
    await rig.pollAndResolve(deliveredFrame([q6]));
    rig.renderPanel('s1');
    const q6Props = rig.itemEl('q6').props;
    const before = rig.focusLog.length;
    rig.renderItem(q6Props);
    await rig.pollAndResolve(deliveredFrame([]));
    rig.renderPanel('s1');
    rig.unmountItem();
    rig.renderPanel('s1');
    assert.equal(rig.focusLog.length, before, '焦点不在题内：卸载不调 focus');
    rig.model.dispose();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 包二：两会话读取分册（ASK-STALE-STATE-01，设计 §4.4／§5.1；J73 系列）
// ───────────────────────────────────────────────────────────────────────────

const askFrame = (items, serverNow = 5000) => ({ ok: true, value: { serverNow, items } });
const askFail = () => ({ ok: false });
/** 兑现当前所有在途读取：按会话分别给帧（一成一败、时钟不同等）。 */
async function settleReads(rig, frames) {
  for (const [sid, frame] of Object.entries(frames)) await rig.resolveFor(sid, frame);
  await rig.flush();
}
/** 驱动一次轮询并按会话兑现（每次观察会话各一路）。 */
async function pollMixed(rig, frames) {
  await rig.pollOnly();
  await settleReads(rig, frames);
}
const askPanelTitle = (rig, sid) => {
  const title = rig.findByClass(rig.renderPanel(sid), 'ats-ask-title');
  return title === undefined ? null : String(title.children);
};
const askSummaries = (rig, sid) => rig.allByClass(rig.renderPanel(sid), 'ats-ask-summary')
  .map((node) => String(node.children));
const askRecord = (storage) => JSON.parse(storage.get('dsh-async-tools:ask:v1'));

test('J73：两会话一成一败保草稿——S2 失败后条目仍在且标 stale、草稿/收起保留、摘要位 countStale 不摆缓存计数、期限显示上次确认、S2 载体撤下且名单也不重发', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  const q2 = rig.it('b2', 'q2', 's2', 90_000);
  rig.renderPanel('s1');
  rig.renderPanel('s2');
  await settleReads(rig, { s1: askFrame([q1], 5000), s2: askFrame([q2], 5000) });
  // S2 收起＋草稿（失败帧不得清）。
  rig.model.actions.togglePanel('s2', true);
  rig.model.actions.noteDraft(q2, { selected: [0], custom: false, draft: '' });
  const s2KeysBefore = rig.published.filter((entry) => entry.interaction.key === 'dsh-async-tools-ask:s2').length;
  assert.equal(s2KeysBefore, 1, '前置：S2 载体已发布');
  // 名单腿：S2 另有一条 lost 记录且缓存题未到期——仍不得重新发布载体。
  const liveBefore = rig.model.store.getSnapshot();
  liveBefore.lostAnswers = [{ batchId: 'b2', questionId: 'q2', question: '题 q2', kind: 'answer', sessionId: 's2' }];
  await pollMixed(rig, { s1: askFrame([q1], 6000), s2: askFail() });
  const live = rig.model.store.getSnapshot();
  const stale = live.items.find((it) => it.sessionId === 's2' && it.questionId === 'q2');
  assert.ok(stale !== undefined, 'S2 条目保留在 state.items');
  assert.equal(stale.stale, true, '失败会话条目带 stale 标记（视图用）');
  assert.deepEqual(rig.model.actions.draftOf(q2), { selected: [0], custom: false, draft: '' },
    'S2 草稿不被 S1 的成功帧清掉');
  assert.equal(live.panelCollapsedBySession.s2, true, 'S2 收起快照保留');
  assert.equal(rig.published.filter((entry) => entry.interaction.key === 'dsh-async-tools-ask:s2').length,
    s2KeysBefore, '失败会话不进目标集合：不新增 S2 载体（名单在册同判）');
  assert.ok(rig.withdrawn.some((entry) => entry.interaction.key === 'dsh-async-tools-ask:s2'),
    '失败会话的载体立即撤下（不经延迟窗口）');
  assert.equal(rig.pendingTimers.size, 0, '撤下不走延迟窗口：无空态定时器');
  // 收起态标题/摘要可见：摘要位＝countStale，标题不再拼同一句、不显示 loading。
  assert.deepEqual(askSummaries(rig, 's2'), [rig.en['ask.countStale']], '摘要位＝ask.countStale');
  assert.equal(askPanelTitle(rig, 's2').includes(rig.en['ask.countStale']), false, '标题按钮不拼 countStale');
  assert.equal(askPanelTitle(rig, 's2').includes(rig.en['ask.loading']), false, 'S2 失败不被误判为读取中');
  // 展开后检查条目：提交入口关闭、期限＝上次确认的截止时间（不是 unknown）。
  rig.model.actions.togglePanel('s2', false);
  rig.renderPanel('s2');
  const itemProps = rig.itemEl('q2', 's2').props;
  assert.equal(itemProps.stateUnverified, true, '条目传入 stateUnverified（提交入口关闭）');
  assert.equal(itemProps.stateStale, true, '条目传入 stateStale');
  assert.equal(itemProps.serverNow, 5000, 'S2 时钟沿用自己上一成功帧（不是 S1 的 6000）');
  const itemTexts = rig.textsOf(rig.renderItem(itemProps));
  assert.equal(rig.findByClass(rig.renderItem(itemProps), 'ats-ask-submit').props.disabled, true, '提交禁用');
  const lastPrefix = rig.en['ask.deadline.last'].split('{截止时间}')[0];
  assert.ok(itemTexts.includes(lastPrefix), '期限显示 ask.deadline.last');
  assert.equal(itemTexts.includes(rig.en['ask.deadline.unknown']), false, '不是 ask.deadline.unknown');
  rig.model.dispose();
});

test('J73a：读零题后失败保留面板＋只报 stateFailed（不用 countUnknown、不摆计数）；从未成功即失败不渲染题目面板', async () => {
  const rig = await makeAskPanelRig();
  rig.renderPanel('s1');
  rig.renderPanel('s3');
  await settleReads(rig, { s1: askFrame([], 5000), s3: askFail() });
  // S1 再失败：曾成功读过（含零题）→ stale 无条目，仍保留标题＋故障行。
  await pollMixed(rig, { s1: askFail(), s3: askFail() });
  const s1Tree = rig.renderPanel('s1');
  const s1Texts = rig.textsOf(s1Tree);
  assert.ok(rig.panel(s1Tree) !== undefined, 'S1 曾成功读零题后失败：面板仍渲染');
  assert.ok(s1Texts.includes(rig.en['ask.stateFailed']), '行＝ask.stateFailed');
  assert.ok(s1Texts.includes(rig.en['ask.stateRetrying']), '轮询在册：追加自动重试句');
  assert.equal(s1Texts.includes(rig.en['ask.countUnknown']), false, '不使用 ask.countUnknown');
  assert.deepEqual(askSummaries(rig, 's1'), [], '不摆任何计数（缓存数字不作实时计数）');
  // S3 从未成功即失败：无题目面板，只留播报区；标题/计数都不出现。
  const s3Tree = rig.renderPanel('s3');
  assert.ok(isAnnouncerOnlyTree(rig.product, s3Tree), 'S3 从未成功即失败：只留播报区');
  assert.equal(rig.textsOf(s3Tree).includes(rig.en['ask.countUnknown']), false, 'S3 不拼 countUnknown');
  rig.model.dispose();
});

test('J73b：全部失败不报旧数——摘要位 countStale、无「题待回答」；恢复成功 1 题摘要回真', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  const q2 = rig.it('b1', 'q2', 's1', 90_000);
  rig.renderPanel('s1');
  await rig.pollAndResolve(askFrame([q1, q2], 5000));
  assert.equal(askSummaries(rig, 's1').length >= 1, true, '前置：成功帧摆计数');
  await rig.pollAndResolve(askFail());
  assert.deepEqual(askSummaries(rig, 's1'), [rig.en['ask.countStale']], '全失败：摘要位只摆 countStale');
  // 恢复成功 1 题。
  await rig.pollAndResolve(askFrame([q1], 6000));
  assert.deepEqual(askSummaries(rig, 's1').map((text) => text.replace(/\D/g, '')), ['1'],
    '恢复后按实际在等数报 1 题');
  rig.model.dispose();
});

test('J73c：读取失败不盖动作故障——S1 的未确认行仍在 S1 面板；S2 读取失败只在 S2 报 stateFailed', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  const q2 = rig.it('b2', 'q2', 's2', 90_000);
  rig.renderPanel('s1');
  rig.renderPanel('s2');
  await settleReads(rig, { s1: askFrame([q1], 5000), s2: askFrame([q2], 5000) });
  // 直改快照模拟「S1 有一条未确认动作故障」（动作链路由 J74 锚定；本用例只查
  // 读取失败不覆盖动作故障、也不串会话）。
  rig.model.store.getSnapshot().actionFaults = [{
    sessionId: 's1', action: 'answer', batchId: 'b1', questionId: 'q1', kind: 'unconfirmed'
  }];
  await pollMixed(rig, { s1: askFrame([q1], 6000), s2: askFail() });
  const s1Texts = rig.textsOf(rig.renderPanel('s1'));
  assert.ok(s1Texts.includes(rig.en['ask.callFailed']), 'S1 面板的未确认行仍在（读取失败不覆盖动作族）');
  const s2Texts = rig.textsOf(rig.renderPanel('s2'));
  assert.ok(s2Texts.includes(rig.en['ask.stateFailed']), 'S2 面板读取失败行在场');
  assert.equal(s2Texts.includes(rig.en['ask.callFailed']), false, 'S1 的动作故障不串到 S2 面板');
  rig.model.dispose();
});

test('J73d：恢复后不重播旧题——S2 断线期间 S1 成功多轮不改变 S2 播报序号；恢复同题不重播、只播新增 1 题', async () => {
  const rig = await makeAskPanelRig();
  const s1q = rig.it('b1', 'q1', 's1', 90_000);
  const a = rig.it('b2', 'a', 's2', 90_000);
  const b = rig.it('b2', 'b', 's2', 90_000);
  rig.renderPanel('s1');
  rig.renderPanel('s2');
  await settleReads(rig, { s1: askFrame([s1q], 5000), s2: askFrame([a, b], 5000) });
  const base = rig.model.store.getSnapshot().announceBySession.s2;
  assert.equal(base.text, rig.en['ask.announce'].replace('{题数}', '2'), '前置：首查播报 2 题');
  for (let round = 0; round < 3; round += 1) {
    await pollMixed(rig, { s1: askFrame([s1q], 6000 + round), s2: askFail() });
    const failedLive = rig.model.store.getSnapshot();
    assert.equal(failedLive.announceBySession.s2.seq, base.seq, `第 ${round + 1} 轮失败不改 S2 播报序号`);
    assert.equal(failedLive.readFailedBySession.s2, true, `第 ${round + 1} 轮：S2 读取失败按会话落账`);
    assert.equal(failedLive.readFailedBySession.s1, undefined, `第 ${round + 1} 轮：S1 成功帧不写自己的失败；S2 的失败不受影响`);
    assert.equal(failedLive.retryArmedBySession.s2, true, `第 ${round + 1} 轮：S2 失败且轮询在册 → 重试已安排`);
    assert.equal(failedLive.readBySession.s2.serverNow, 5000, `第 ${round + 1} 轮：S2 时钟仍是自己上一成功帧的 T0`);
  }
  await pollMixed(rig, { s1: askFrame([s1q], 7000), s2: askFrame([a, b], 7000) });
  const recovered = rig.model.store.getSnapshot();
  assert.equal(recovered.announceBySession.s2.seq, base.seq, '恢复同 2 题不重播旧题');
  assert.equal(recovered.readFailedBySession.s2, undefined, '恢复成功：S2 读取失败标志清除');
  assert.equal(recovered.retryArmedBySession.s2, undefined, '恢复成功：S2 重试安排清除');
  await pollMixed(rig, { s1: askFrame([s1q], 8000), s2: askFrame([a, b, rig.it('b2', 'c', 's2', 90_000)], 8000) });
  const after = rig.model.store.getSnapshot().announceBySession.s2;
  assert.ok(after.seq > base.seq, '新增 1 题：播报序号前进');
  assert.equal(after.text, rig.en['ask.announceOne'].replace('{题数}', '1'), '只播断线期间真正新增的 1 题');
  rig.model.dispose();
});

test('J73e：倒计时时钟基准按会话——S1 成功帧 serverNow=T1 不覆盖 S2 上一成功帧 T0；S2 条目按 T0 取基准', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  const q2 = rig.it('b2', 'q2', 's2', 6000); // T0=5000 时在窗；T1=20000 时已过期
  rig.renderPanel('s1');
  rig.renderPanel('s2');
  await settleReads(rig, { s1: askFrame([q1], 5000), s2: askFrame([q2], 5000) });
  const s2FetchedAt = rig.model.store.getSnapshot().readBySession.s2.fetchedAt;
  await pollMixed(rig, { s1: askFrame([q1], 20_000), s2: askFail() });
  const props2 = rig.itemEl('q2', 's2').props;
  assert.equal(props2.serverNow, 5000, 'S2 条目沿用自己上一成功帧的 serverNow（不是 S1 的 20000）');
  assert.equal(props2.fetchedAt, s2FetchedAt, 'S2 条目沿用自己上一成功帧的 fetchedAt');
  assert.equal(props2.stateStale, true, 'S2 处于 stale');
  const itemTexts = rig.textsOf(rig.renderItem(props2));
  assert.ok(itemTexts.includes(rig.en['ask.deadline.last'].split('{截止时间}')[0]),
    'S2 期限显示上次确认的截止时间（按 T0 判在窗，但不跑缓存倒计时）');
  const props1 = rig.itemEl('q1').props;
  assert.equal(props1.serverNow, 20_000, 'S1 用自己的新时钟');
  assert.equal(props1.stateStale, false, 'S1 fresh');
  rig.model.dispose();
});

test('J73f：失败期间收起态不自动展开——S2 失败 3 轮（S1 成功帧不包含 S2 批次）后恢复同批，已见集合不丢、收起保持、不重新展开', async () => {
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  const a = rig.it('b2', 'a', 's2', 90_000);
  const b = rig.it('b2', 'b', 's2', 90_000);
  rig.renderPanel('s1');
  rig.renderPanel('s2');
  await settleReads(rig, { s1: askFrame([q1], 5000), s2: askFrame([a, b], 5000) });
  rig.model.actions.togglePanel('s2', true);
  assert.equal(rig.model.store.getSnapshot().panelCollapsedBySession.s2, true, '前置：S2 收起');
  assert.deepEqual(askRecord(storage).seen.s2, ['b2'], '前置：S2 已见集合按会话写入记录');
  for (let round = 0; round < 3; round += 1) {
    await pollMixed(rig, { s1: askFrame([q1], 6000 + round), s2: askFail() });
    assert.deepEqual(askRecord(storage).seen.s2, ['b2'], `失败第 ${round + 1} 轮：S2 已见集合不动（S1 帧只含 S1）`);
  }
  await pollMixed(rig, { s1: askFrame([q1], 8000), s2: askFrame([a, b], 8000) });
  const live = rig.model.store.getSnapshot();
  assert.equal(live.panelCollapsedBySession.s2, true, '恢复同批：收起状态保持（不自动展开）');
  assert.deepEqual(askRecord(storage).seen.s2, ['b2'], '恢复同批：已见集合仍在（不被当成新批）');
  assert.equal(rig.published.filter((entry) => entry.interaction.key === 'dsh-async-tools-ask:s2').length, 2,
    '恢复后在等题重新发布自己的载体（失败时已撤下；旧批不重新展开/播报）');
  rig.model.dispose();
});

test('J73f2：修剪按会话分册——S2 失败时 S1 成功帧只修剪 S1 自己的旧草稿；S2 草稿/条目/已见保持；跨会话同批号不互相保留', async () => {
  // 输入源说明：本用例锁的是**行为结果**（S1 旧草稿按 S1 自己的册修剪、S2 失败
  // 时草稿/条目/已见不丢、跨会话同批号不互相保），不是 `syncCarriers` 实参的
  // 输入源。设计原写「修剪输入取本次成功帧的 batchesBySession」，实现按本轮
  // 独立增量审查的结论改成按会话从全部 `ledgers` 取册（成功会话取本次成功
  // 帧、失败会话取自己上一成功帧）；`syncCarriers` 仍只由成功帧驱动。该输入源
  // 在本模型的公开快照/动作面上不可观察，补断言需要新钩子（不引入）；此注释与
  // 设计 §4.4 及 `docs/design.md` 的 `ASK-COLLAPSE-DRAFT-01` 同步句共同登记这
  // 一限制。
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  const s1q = rig.it('b1', 'q1', 's1', 90_000);
  const s2q = rig.it('b2', 'q2', 's2', 90_000);
  rig.renderPanel('s1');
  rig.renderPanel('s2');
  await settleReads(rig, { s1: askFrame([s1q], 5000), s2: askFrame([s2q], 5000) });
  rig.model.actions.noteDraft(s1q, { selected: [1], custom: false, draft: 's1-old' });
  rig.model.actions.noteDraft(s2q, { selected: [0], custom: false, draft: 's2' });
  const s1New = rig.it('b1-new', 'q1-new', 's1', 90_000);
  await pollMixed(rig, { s1: askFrame([s1New], 6000), s2: askFail() });
  const live = rig.model.store.getSnapshot();
  assert.ok(live.items.some((it) => it.sessionId === 's2' && it.questionId === 'q2' && it.stale === true),
    'S2 stale 条目仍在 state.items（渲染用）');
  assert.ok(live.items.some((it) => it.sessionId === 's1' && it.questionId === 'q1-new' && it.stale !== true),
    'S1 新条目按本次成功帧进场');
  assert.equal(rig.model.actions.draftOf(s1q), null,
    'S1 旧批草稿按 S1 自己的新帧修剪（旧批已离场）');
  assert.deepEqual(rig.model.actions.draftOf(s2q), { selected: [0], custom: false, draft: 's2' },
    'S2 草稿保留（失败会话的键不参与修剪）');
  assert.deepEqual(askRecord(storage).seen.s2, ['b2'], 'S2 已见集合保持');
  assert.deepEqual(askRecord(storage).seen.s1, ['b1-new'], 'S1 已见集合按本次成功帧更新（旧批已离场清理）');
  assert.equal(live.readFailedBySession.s2, true, 'S2 读取失败落账');
  assert.equal(live.readFailedBySession.s1, undefined, 'S1 成功帧不写 S1 的失败；S2 的失败不受影响');
  assert.equal(rig.published.filter((entry) => entry.interaction.key === 'dsh-async-tools-ask:s2').length, 1,
    '失败会话不重新发布载体');
  assert.equal(rig.pendingTimers.size, 0, '失败撤下不经延迟窗口');
  // 跨会话同批号腿：草稿键带会话段，修剪必须按段里的会话取册，不能用全册批次并集
  // ——否则 S2 的 stale 批次「b-shared」会把 S1 已离场的同号草稿保下来。
  const collision = await makeAskPanelRig({ storage: new Map() });
  const c1 = collision.it('b-shared', 'q1', 's1', 90_000);
  const c2 = collision.it('b-shared', 'q2', 's2', 90_000);
  collision.renderPanel('s1');
  collision.renderPanel('s2');
  await settleReads(collision, { s1: askFrame([c1], 5000), s2: askFrame([c2], 5000) });
  collision.model.actions.noteDraft(c1, { selected: [0], custom: false, draft: 'c1-old' });
  collision.model.actions.noteDraft(c2, { selected: [1], custom: false, draft: 'c2' });
  const c1New = collision.it('b-s1-new', 'q1-new', 's1', 90_000);
  await pollMixed(collision, { s1: askFrame([c1New], 6000), s2: askFail() });
  assert.equal(collision.model.actions.draftOf(c1), null,
    '同批号跨会话：S1 离场草稿按 S1 自己的册修剪（不被 S2 的 stale 批次保住）');
  assert.deepEqual(collision.model.actions.draftOf(c2), { selected: [1], custom: false, draft: 'c2' },
    '同批号跨会话：S2 失败草稿仍按 S2 自己的册保留');
  const collisionLive = collision.model.store.getSnapshot();
  assert.ok(collisionLive.items.some((it) => it.sessionId === 's2' && it.batchId === 'b-shared' && it.stale === true),
    'S2 同号 stale 条目保留');
  collision.model.dispose();
  rig.model.dispose();
});

test('J73g：加时无在窗批按会话且不与在途同显——S1 的 extendNoWaiting 不被 S2 加时清除；S1 新加时发起即撤旧行、在途行取代；落定后按结果重写', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  const q2 = rig.it('b2', 'q2', 's2', 90_000);
  rig.renderPanel('s1');
  rig.renderPanel('s2');
  await settleReads(rig, { s1: askFrame([q1], 5000), s2: askFrame([q2], 5000) });
  const extendTexts = (sid) => rig.textsOf(rig.renderPanel(sid));
  const extendBtn = (sid) => rig.findByClass(rig.renderPanel(sid), 'ats-ask-extend');
  const runExtend = (sid, value) => new Promise((resolve) => {
    rig.plan('extend', { resolve: value });
    rig.model.actions.extendSession(sid, resolve);
  });
  await runExtend('s1', { ok: true, value: { extended: 0 } });
  assert.ok(extendTexts('s1').includes(rig.en['ask.extendNoWaiting']), 'S1 加时 0：行＝ask.extendNoWaiting');
  await runExtend('s2', { ok: true, value: { extended: 1 } });
  assert.ok(extendTexts('s1').includes(rig.en['ask.extendNoWaiting']), 'S2 加时成功不清 S1 的行');
  assert.equal(extendTexts('s2').includes(rig.en['ask.extendNoWaiting']), false, 'S2 无 no-waiting 行');
  // S1 再发起（不兑现）：旧 no-waiting 立即撤下；RPC 往返期由在途登记锁按钮，不足
  // 7 秒不出面板级行（ASK-ACTION-FEEDBACK-01）；到提示时点由在途提示行取代。
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const done = new Promise((resolve) => {
    rig.plan('extend', { resolve: gate });
    rig.model.actions.extendSession('s1', resolve);
  });
  const pendingOpId = rig.actionLog.extend[2].operationId;
  const quietTexts = extendTexts('s1');
  assert.equal(quietTexts.includes(rig.en['ask.extendNoWaiting']), false, '新加时发起：旧 no-waiting 行撤下');
  assert.equal(quietTexts.includes(rig.en['ask.extendFailed'])
    || quietTexts.includes(rig.en['ask.checking']), false, '在途不足 7 秒：无面板级提示行');
  assert.equal(extendBtn('s1').props['aria-disabled'], 'true', '在途：加时按钮按在途锁标注（设计 §3.4）');
  extendBtn('s1').props.onClick();
  await Promise.resolve();
  assert.equal(rig.actionLog.extend.length, 3, '在途期点击加时不重发');
  assert.equal(extendBtn('s1').props['aria-disabled'], 'true', '在途登记期间按在途锁标注');
  assert.equal(extendBtn('s1').props['data-pending'], pendingOpId, '在途锁绑定本次操作');
  rig.model.store.getSnapshot().pendingAtByOp[pendingOpId] = Date.now() - 7000;
  const pendingTexts = extendTexts('s1');
  assert.ok(pendingTexts.includes(rig.en['ask.extendFailed'])
    && pendingTexts.includes(rig.en['ask.checking']), '到提示时点：在途行＝ask.extendFailed＋ask.checking');
  assert.equal(extendBtn('s1').props['aria-disabled'], 'true', '提示阶段：加时按钮仍在在途锁内');
  release({ ok: true, value: { extended: 1 } });
  await done;
  await rig.flush();
  const settledTexts = extendTexts('s1');
  assert.equal(settledTexts.includes(rig.en['ask.extendNoWaiting']), false, '兑现 extended:1：no-waiting 退场');
  assert.equal(settledTexts.includes(rig.en['ask.extendFailed'])
    || settledTexts.includes(rig.en['ask.checking']), false, '兑现后无在途行');
  assert.equal(extendBtn('s1').props.disabled, false, '兑现后按钮恢复');
  // 再次 extended:0 → 行重新出现。
  await runExtend('s1', { ok: true, value: { extended: 0 } });
  assert.ok(extendTexts('s1').includes(rig.en['ask.extendNoWaiting']), '再次 extended:0：行重新出现');
  rig.model.dispose();
});

test('J73h：时钟与标题按会话——S1 成功、S2 失败时 S2 用 T0 判在窗但不发布载体、标题不显示读取中；S3 从未成功即失败不渲染标题/计数', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  const q2 = rig.it('b2', 'q2', 's2', 6000);
  rig.renderPanel('s1');
  rig.renderPanel('s2');
  await settleReads(rig, { s1: askFrame([q1], 5000), s2: askFrame([q2], 5000) });
  const s2PublishedBefore = rig.published.filter((entry) => entry.interaction.key === 'dsh-async-tools-ask:s2').length;
  await pollMixed(rig, { s1: askFrame([q1], 20_000), s2: askFail() });
  const live = rig.model.store.getSnapshot();
  assert.equal(live.readBySession.s2.serverNow, 5000, 'S2 的读取时钟仍是 T0（不被 S1 的 T1 覆盖）');
  assert.equal(rig.itemEl('q2', 's2').props.serverNow, 5000, 'S2 条目按 T0 取基准');
  assert.equal(askPanelTitle(rig, 's2').includes(rig.en['ask.loading']), false, 'S2 失败：标题不显示读取中');
  assert.equal(rig.published.filter((entry) => entry.interaction.key === 'dsh-async-tools-ask:s2').length,
    s2PublishedBefore, 'S2 失败：不因缓存题在窗（按 T0）重新发布载体');
  // S3 从未成功即失败：不渲染题目面板，也不拼 countUnknown。
  rig.renderPanel('s3');
  await pollMixed(rig, { s1: askFrame([q1], 21_000), s3: askFail() });
  const s3Tree = rig.renderPanel('s3');
  assert.ok(isAnnouncerOnlyTree(rig.product, s3Tree), 'S3 从未成功：不渲染题目面板');
  assert.equal(rig.textsOf(s3Tree).includes(rig.en['ask.countUnknown']), false, 'S3 不拼 countUnknown');
  rig.model.dispose();
});

test('J73i：unknown 故障壳——从未成功即失败但有动作故障时只渲染故障行，无标题/摘要/加时；无故障时仍只有播报区', async () => {
  const rig = await makeAskPanelRig();
  rig.renderPanel('s3');
  await pollMixed(rig, { s3: askFail() });
  rig.assertAnnouncerOnly(rig.renderPanel('s3'), '从未成功即失败且无动作故障');
  // 动作故障表是模型内存态；用快照直置模拟「刷新后恢复了动作故障」（J76 持久化
  // 未实现）。该壳的触发路径本轮只做模型层验证；页面判据未跑（A04i 记未验）。
  rig.model.store.getSnapshot().actionFaults = [{
    sessionId: 's3', action: 'answer', batchId: 'b3', questionId: 'q3', kind: 'unconfirmed'
  }];
  const tree = rig.renderPanel('s3');
  assert.ok(rig.panel(tree) !== undefined, '故障壳渲染面板');
  assert.equal(rig.findByClass(tree, 'ats-ask-title'), undefined, 'unknown 壳无标题按钮');
  assert.equal(rig.allByClass(tree, 'ats-ask-summary').length, 0, 'unknown 壳无摘要位');
  assert.equal(rig.findByClass(tree, 'ats-ask-extend'), undefined, 'unknown 壳无「增加等待时间」');
  const texts = rig.textsOf(tree);
  assert.ok(texts.includes(rig.en['ask.stateFailed']), '读取失败事实行在场');
  assert.ok(texts.includes(rig.en['ask.callFailed']), '所属会话的动作故障行在场');
  assert.equal(texts.includes(rig.en['ask.countUnknown']), false, '不拼 countUnknown');
  rig.model.dispose();
});

test('J74：未确认期间锁同题——封套不明后在途登记驱动提交／不答的进行中锁（标签仍是「提交」「不答」）；题下在途行满 7 秒才出现（分动作句＋核对句，不足 7 秒不同屏「无法确认」句）；程序化再点不二次提交', async () => {
  // 反例都要红：回执不明后按钮解锁、第二次点击被受理；往返期把标签换成「正在提交…」
  // 一类的忙碌文案，在途行立即出现。
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.plan('answer', {}); // 兑现 undefined＝封套不明
  rig.renderItem(rig.itemEl('q1').props);
  p.pickFirst();
  assert.equal(p.submit().props.disabled, false, '前置：可提交');
  p.submit().props.onClick();
  await rig.flush();
  assert.equal(rig.actionLog.answer.length, 1, '替身 answer 调用一次');
  assert.equal(rig.actionLog.answer[0].operationId.slice(0, 3), 'op.', 'envelope 带操作 ID');
  // 面板重渲后：在途登记驱动按钮锁（busy 已释放）；不足 7 秒不出行、标签不变。
  const pendingProps = rig.itemEl('q1').props;
  assert.equal(pendingProps.pendingOp?.action, 'answer', 'AskPanel 按题传入 pendingOp（动作）');
  assert.equal(pendingProps.pendingOp?.operationId, rig.actionLog.answer[0].operationId, 'pendingOp 绑定本次操作');
  assert.equal(pendingProps.pendingOp?.question, '题 q1', 'pendingOp 带题干（公开通道）');
  assert.equal(typeof pendingProps.pendingOp?.at, 'number', 'pendingOp 带登记时刻（显示时点由它算）');
  rig.renderItem(pendingProps);
  assert.equal(p.submit().props.disabled, false, '在途不足 7 秒：提交不是原生禁用（锁由在途登记承担，设计 §3.4）');
  assert.equal(p.submit().props['aria-disabled'], 'true', '在途：提交按在途锁标注');
  assert.equal(p.submit().props['data-pending'], rig.actionLog.answer[0].operationId, '在途锁绑定本次操作');
  assert.equal(buttonLabel(p.submit()), rig.en['ask.answer'], '提交标签仍是「提交」');
  assert.equal(p.skip().props.disabled, false, '在途：不答不是原生禁用');
  assert.equal(p.skip().props['aria-disabled'], 'true', '在途：不答同锁');
  assert.equal(buttonLabel(p.skip()), rig.en['ask.ignore'], '不答文本不变（不是不答的在途）');
  assert.equal(p.note(), undefined, '不足 7 秒：题下没有在途行');
  // 到提示时点（满 7000 毫秒）：题下出在途行，提交按钮的可及说明指向它。
  await agedCard(rig, pendingKey('s1', 'b1', 'q1'), 7000);
  assert.equal(p.submit().props['aria-disabled'], 'true', '提示阶段：在途锁仍在');
  assert.ok(p.note() !== undefined, '到提示时点：题下在途行出现');
  assert.equal(String(p.note().children), hintText(rig, 'answer'),
    '在途行＝ask.callFailed＋ask.checking（行 859／860）');
  const described = String(p.submit().props['aria-describedby']).split(' ');
  assert.equal(described[0], p.note().props.id, '提交按钮 aria-describedby 首指在途行');
  // 在途期不落故障（设计 §3.3）：面板只到点出在途行；「知道了」要到转档（5 分钟
  // 窗口内重查仍不明）后才出现——那时按钮才恢复。题下在途行 id 按独立前缀拼（设计
  // §6），按钮 aria-describedby 只指它。
  assert.deepEqual(faultsOf(rig.model.store.getSnapshot(), 'answer', 'b1', 'q1'), [], '在途期模型无故障');
  const panelTree = rig.renderPanel('s1');
  const failedRows = rig.allByClass(panelTree, 'ats-ask-failed');
  assert.equal(failedRows.length, 0, '在途期面板无故障行（不与在途行同屏）');
  // 题下的在途行在 AskItem 子组件树里，面板树只展开到 AskItem 元素；两段合看。
  const panelTexts = rig.textsOf(panelTree) + ' ' + rig.textsOf(rig.renderItem(rig.itemEl('q1').props));
  assert.ok(panelTexts.includes(rig.en['ask.callFailed'])
    && panelTexts.includes(rig.en['ask.checking']), '提示阶段的行＝无法确认句＋核对句（行 859／860）');
  assert.equal(panelTexts.includes(rig.en['ask.retry.answer']), false, '在途期不拼重试句');
  assert.deepEqual(described, [p.note().props.id], '提交按钮 aria-describedby 只指在途行');
  assert.match(p.note().props.id, /^ats-ask-p-b1\.q1$/, '在途行 id 用独立前缀 ats-ask-p-批次.题');
  rig.renderItem(rig.itemEl('q1').props);
  p.submit().props.onClick();
  p.skip().props.onClick();
  assert.equal(rig.actionLog.answer.length, 1, '程序化再点提交：answer 计数仍为 1（修前：2）');
  assert.equal(rig.actionLog.ignore.length, 0, '程序化点不答：ignore 不发出');
  assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')].operationId, rig.actionLog.answer[0].operationId,
    'pendingByQuestion 按会话／批次／题身份登记');
  rig.model.dispose();
});
test('J74b：回执重查落账——accepted 出确认行、题离场前保持锁定且无故障；rejected 落故障并按作答句报；undelivered 记入未送达名单', async () => {
  // 修前：absorbReceipts 只删键不落账，rejected 后无行。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const p = itemParts(rig);
    const snapshot = () => rig.model.store.getSnapshot();
    const submitUnconfirmed = async () => {
      rig.plan('answer', {});
      rig.renderItem(rig.itemEl('q1').props);
      p.pickFirst();
      p.submit().props.onClick();
      await rig.flush();
      return rig.actionLog.answer[rig.actionLog.answer.length - 1].operationId;
    };
    // ① accepted → 在途落账为已核实、题下出确认行、题离场前保持锁定；无故障行。
    let opId = await submitUnconfirmed();
    assert.ok(snapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], '前置：在途登记在场');
    await recheck(rig, opId, { state: 'accepted', receipt: { outcome: 'delivered' } }, [q1]);
    assert.equal(snapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')]?.settled, true,
      'accepted：在途落账为已核实（不再等待重查）');
    assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'q1').length, 0, 'accepted：无故障');
    assert.equal(rig.itemEl('q1').props.confirmation?.operationId, opId, '题下确认行绑定本次操作');
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(String(itemParts(rig).note().children), rig.en['ask.submitted'], '题下出「回答已提交。」');
    assert.equal(rig.textsOf(rig.renderPanel('s1')).includes(rig.en['ask.callFailed']), false, '无故障行');
    // 确认行停留 5 秒后离场；锁保持到题离场（下一次读取题不在列表）。
    clock.advance(rig.product.ASK_RESULT_NOTE_MS);
    await rig.fireAllTimers();
    assert.equal(snapshot().askConfirmations.length, 0, '确认行满 5 秒清掉');
    assert.equal(rig.itemEl('q1').props.pendingOp?.settled, true, '锁保持到题离场');
    await rig.pollAndResolve(deliveredFrame([]));
    assert.equal(snapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined, '题离场：锁解除');
    await rig.pollAndResolve(deliveredFrame([q1]));
    assert.equal(rig.itemEl('q1').props.pendingOp, undefined, '题再进场不带锁');
    // ② rejected → 故障 {rejected, answer, 批次, 题}；面板作答拒绝句。
    opId = await submitUnconfirmed();
    await recheck(rig, opId, { state: 'rejected' }, [q1]);
    assert.equal(snapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined, 'rejected：在途清');
    const rejected = faultsOf(snapshot(), 'answer', 'b1', 'q1');
    assert.equal(rejected.length, 1, 'rejected 落一条故障');
    assert.equal(rejected[0].kind, 'rejected', '故障 kind=rejected');
    assert.equal(rejected[0].action, 'answer', '故障按动作键入');
    assert.equal(rejected[0].batchId, 'b1', '故障带批次');
    assert.equal(rejected[0].questionId, 'q1', '故障带题');
    assert.equal(rejected[0].sessionId, 's1', '故障带会话');
    // 重查 rejected 不附原因（设计 §4.5）：回执只有 state，没有 error 对象可取；
    // 两个字段只来自直接拒绝。
    assert.equal('reasonKey' in rejected[0], false, '重查 rejected：无 reasonKey');
    assert.equal('reasonText' in rejected[0], false, '重查 rejected：无 reasonText');
    const faultRowTexts = () => rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').map((node) => rowText(node));
    assert.deepEqual(faultRowTexts(), [rig.en['ask.answerRejected']],
      '面板行恰为作答拒绝句（不拼原因句、不拼刷新句；修前变异：复用直接拒绝路径则多出原因）');
    assert.equal(rig.itemEl('q1').props.pendingOp, undefined, 'rejected：按钮恢复');
    assert.equal(rig.itemEl('q1').props.answerRejected, true, '重查 rejected 同样置本题 answerRejected（题内 aria-invalid，设计 §4.1）');
    // ③ undelivered → 未送达名单 +1（作答档、带会话），故障清。
    opId = await submitUnconfirmed();
    await recheck(rig, opId, { state: 'undelivered', receipt: { outcome: 'gone', undelivered: true } }, [q1]);
    assert.equal(snapshot().undelivered.length, 1, 'undelivered：未送达名单 +1');
    assert.equal(snapshot().undelivered[0].kind, 'answer', '作答档');
    assert.equal(snapshot().undelivered[0].sessionId, 's1', '带会话');
    assert.equal(snapshot().undelivered[0].questionId, 'q1', '带题');
    assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'q1').length, 0, '终局落账：该题作答故障清');
    assert.equal(rig.itemEl('q1').props.pendingOp, undefined, 'undelivered：按钮恢复');
    // ④ inflight（服务端仍占位）→ 在途保留。
    opId = await submitUnconfirmed();
    await recheck(rig, opId, { state: 'inflight' }, [q1]);
    assert.equal(snapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')]?.operationId, opId, 'inflight：在途保留');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});
test('J74b2：直接拒绝带原因——动作 RPC 同步回 ok:false 写 {kind:rejected, reasonKey, reasonText}；已知键经 uiLang 翻译、无键保留服务端原文；题内 aria-invalid 置真', async () => {
  // 修前变异：直接拒绝不带原因（或复用重查路径的 {kind} 形态）→ 面板行无原因句。
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  const snapshot = () => rig.model.store.getSnapshot();
  const submitDirect = async (error) => {
    rig.plan('answer', { resolve: { ok: false, error } });
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
  };
  const failedRows = () => rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').map((node) => String(node.children));
  // ① 已知原因键：details.reasonKey 经 uiLang 翻译；reasonText 保留服务端原文。
  await submitDirect({ code: 'async-tools/answer-rejected', message: '[async-tools] rejected: nothing', details: { reasonKey: 'ask.rejectNothing' } });
  let fault = faultsOf(snapshot(), 'answer', 'b1', 'q1')[0];
  assert.equal(fault?.kind, 'rejected', '直接拒绝：kind=rejected');
  assert.equal(fault?.reasonKey, 'ask.rejectNothing', '直接拒绝：reasonKey 取 details.reasonKey');
  assert.equal(fault?.reasonText, '[async-tools] rejected: nothing', '直接拒绝：reasonText 取 error.message');
  assert.deepEqual(failedRows(), [rig.en['ask.answerRejected'] + ' ' + rig.en['ask.rejectNothing']],
    '面板行＝作答拒绝句＋已知键的翻译句');
  const props = rig.itemEl('q1').props;
  assert.equal(props.answerRejected, true, '面板向本题传入 answerRejected');
  const tree = rig.renderItem(props);
  assert.equal(tree.props['data-attempted'], 'true', '服务端拒绝作答 → attempted 置真（题根 data-attempted，设计 §4.1）');
  assert.equal(p.opts(tree).props['aria-invalid'], 'true', '题内 aria-invalid 置真（本题答案有效也置：拒绝由服务端判定）');
  assert.ok(failedRows()[0].length > rig.en['ask.answerRejected'].length, '前置：原因句在场');
  // 选择变化复位 attempted（持续到选择变化）：按同一拒绝不再重新置位。
  p.opts(tree).children[0].props.onClick();
  const tree2 = rig.react.__lastTree;
  assert.equal(tree2.props['data-attempted'], 'false', '选择变化 → attempted 复位（拒绝行仍由面板承载）');
  assert.equal(p.opts(tree2).props['aria-invalid'], undefined, '复位后 aria-invalid 缺席');
  // ② 无键／未知键：保留服务端原文。
  await submitDirect({ code: 'async-tools/answer-rejected', message: '[async-tools] rejected: future', details: {} });
  fault = faultsOf(snapshot(), 'answer', 'b1', 'q1')[0];
  assert.equal(fault?.reasonKey, null, '无 details.reasonKey → reasonKey=null（不猜因）');
  assert.equal(fault?.reasonText, '[async-tools] rejected: future', 'reasonText 保留原文');
  assert.deepEqual(failedRows(), [rig.en['ask.answerRejected'] + ' [async-tools] rejected: future'], '面板行＝作答拒绝句＋原文');
  await submitDirect({ code: 'async-tools/answer-rejected', message: 'future key text', details: { reasonKey: 'ask.futureReason' } });
  fault = faultsOf(snapshot(), 'answer', 'b1', 'q1')[0];
  assert.equal(fault?.reasonKey, 'ask.futureReason', '未知键原样保存');
  assert.deepEqual(failedRows(), [rig.en['ask.answerRejected'] + ' future key text'], '未知键：面板显示原文');
  // ③ 同键只留一条（重查与直接拒绝写同一故障槽）。
  assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'q1').length, 1, '同题同动作故障恰一条');
  // ④ 不答的直接拒绝同样带原因；加时的直接拒绝在刷新句前拼原文。
  rig.plan('ignore', { resolve: { ok: false, error: { code: 'async-tools/answer-rejected', message: 'ignore: not allowed' } } });
  await new Promise((resolve) => rig.model.actions.ignore(q1, resolve));
  await rig.flush();
  const ignoreFault = faultsOf(snapshot(), 'ignore', 'b1', 'q1')[0];
  assert.equal(ignoreFault?.kind, 'rejected', '不答直接拒绝：rejected');
  assert.equal(ignoreFault?.reasonText, 'ignore: not allowed', '不答直接拒绝：reasonText');
  assert.ok(failedRows().includes(rig.en['ask.ignoreRejected'] + ' ignore: not allowed'), '不答行＝ask.ignoreRejected＋原文');
  rig.plan('extend', { resolve: { ok: false, error: { code: 'async-tools/operation-capacity', message: 'capacity full' } } });
  await new Promise((resolve) => rig.model.actions.extendSession('s1', resolve));
  await rig.flush();
  const extendFault = faultsOf(snapshot(), 'extend', null, null)[0];
  assert.equal(extendFault?.kind, 'rejected', '加时直接拒绝：rejected');
  assert.equal(extendFault?.reasonText, 'capacity full', '加时直接拒绝：reasonText');
  assert.ok(failedRows().includes(rig.en['ask.extendRejected'] + ' capacity full ' + rig.en['ask.extendRejectedRefresh']),
    '加时行＝ask.extendRejected＋原文＋刷新句');
  rig.model.dispose();
});

test('J74b3：故障按题键入——题 A 的拒绝行不被题 B 的成功清掉；题 A 再提交成功才清', async () => {
  const rig = await makeAskPanelRig();
  const qA = rig.it('b1', 'qa', 's1', 9000, [{ label: 'a' }]);
  const qB = rig.it('b1', 'qb', 's1', 9000, [{ label: 'b' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([qA, qB]));
  const p = itemParts(rig);
  const snapshot = () => rig.model.store.getSnapshot();
  const submitUnconfirmed = async (questionId) => {
    rig.plan('answer', {});
    rig.renderItem(rig.itemEl(questionId).props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    return rig.actionLog.answer[rig.actionLog.answer.length - 1].operationId;
  };
  const opA = await submitUnconfirmed('qa');
  const opB = await submitUnconfirmed('qb');
  await recheck(rig, opA, { state: 'rejected' }, [qA, qB]);
  assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'qa')[0]?.kind, 'rejected', '前置：题 A 拒绝故障在场');
  await recheck(rig, opB, { state: 'accepted', receipt: { outcome: 'delivered' } }, [qA, qB]);
  assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'qa').length, 1, '题 B 的 accepted 不清题 A 的拒绝故障（修前变异：按会话单槽则被清）');
  assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'qb').length, 0, '题 B 无故障');
  assert.ok(rig.textsOf(rig.renderPanel('s1')).includes(rig.en['ask.answerRejected']), '题 A 的拒绝行仍在场');
  // 题 A 再提交成功 → 拒绝行消失；题 B 无故障。
  rig.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
  rig.renderItem(rig.itemEl('qa').props);
  p.pickFirst();
  p.submit().props.onClick();
  await rig.flush();
  assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'qa').length, 0, '同题同动作成功 → 拒绝故障清');
  assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'qb').length, 0, '题 B 仍无故障');
  assert.equal(rig.textsOf(rig.renderPanel('s1')).includes(rig.en['ask.answerRejected']), false, '拒绝行退场');
  rig.model.dispose();
});

test('J74c：不答独立文案——ignore 在途不足 7 秒只有进行中锁（标签仍是「不答」），到提示时点题下出 ask.ignoreFailed＋核对句；rejected 显示 ask.ignoreRejected（重查不附原因）；转档后行只写 ask.ignoreFailed＋「知道了」（非作答句、不拼重试句）并保持锁定', async () => {
  // 修前：显示作答句 ask.callFailed／ask.answerRejected。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const p = itemParts(rig);
    const snapshot = () => rig.model.store.getSnapshot();
    rig.plan('ignore', {});
    rig.renderItem(rig.itemEl('q1').props);
    p.skip().props.onClick();
    await rig.flush();
    assert.equal(rig.actionLog.ignore.length, 1, '替身 ignore 调用一次');
    const opId = rig.actionLog.ignore[0].operationId;
    const pendingProps = rig.itemEl('q1').props;
    assert.equal(pendingProps.pendingOp?.action, 'ignore', '在途登记带动作 ignore');
    assert.equal(pendingProps.pendingOp?.operationId, opId, 'pendingOp 绑定本次操作');
    assert.equal(pendingProps.pendingOp?.question, '题 q1', '在途登记带题干');
    rig.renderItem(pendingProps);
    assert.equal(buttonLabel(p.skip()), rig.en['ask.ignore'], '不答按钮文本仍是「不答」');
    assert.equal(p.skip().props['aria-disabled'], 'true', '不答按在途锁标注');
    assert.equal(p.submit().props['aria-disabled'], 'true', '提交同锁');
    // 题下在途行的文本在 AskItem 子组件树里：面板行与题目树两段合看。
    const textsNow = () => rig.textsOf(rig.renderPanel('s1'))
      + ' ' + rig.textsOf(rig.renderItem(rig.itemEl('q1').props));
    let texts = textsNow();
    assert.equal(texts.includes(rig.en['ask.ignoreFailed']), false, '不足 7 秒：题下无行、不同屏「无法确认」句');
    assert.deepEqual(faultsOf(snapshot(), 'ignore', 'b1', 'q1'), [], '在途期模型无故障');
    // 到提示时点（设计 §5.2「作答同理」）：题下行＝分动作句 ask.ignoreFailed＋
    //「正在核对结果。」。
    clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS);
    await rig.fireAllTimers();
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(String(itemParts(rig).note().children), hintText(rig, 'ignore'),
      '到提示时点：在途行＝ask.ignoreFailed＋ask.checking（题下）');
    texts = textsNow();
    assert.equal(texts.includes(rig.en['ask.recordsSession']), false, '在途期不附原会话句');
    assert.equal(texts.includes(rig.en['ask.callFailed']), false, '不显示作答句 ask.callFailed');
    rig.renderItem(pendingProps);
    p.skip().props.onClick();
    assert.equal(rig.actionLog.ignore.length, 1, '在途期间不答不二次发出');
    // 重查 rejected → ask.ignoreRejected（不作答拒绝句；重查不附原因）。
    await recheck(rig, opId, { state: 'rejected' }, [q1]);
    const fault = faultsOf(snapshot(), 'ignore', 'b1', 'q1')[0];
    assert.equal(fault?.kind, 'rejected', 'ignore 拒绝故障按 ignore 键入');
    assert.equal('reasonText' in fault, false, '重查 rejected 不附原因');
    texts = textsNow();
    assert.ok(texts.includes(rig.en['ask.ignoreRejected']), '行＝ask.ignoreRejected');
    assert.equal(texts.includes(rig.en['ask.answerRejected']), false, '不作答拒绝句');
    assert.equal(texts.includes(rig.en['ask.ignoreFailed']), false, '未确认句退场');
    assert.equal(rig.itemEl('q1').props.pendingOp, undefined, 'rejected：按钮恢复');
    // 转档后（在途登记撤销、5 分钟窗口内重查仍不明）：行只写分动作句＋「知道了」，
    // 题保持锁定；不是作答句，不拼重试句。
    rig.plan('ignore', {});
    rig.renderItem(rig.itemEl('q1').props);
    p.skip().props.onClick();
    await rig.flush();
    const opId2 = rig.actionLog.ignore[1].operationId;
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig, opId2, { state: 'unconfirmed' }, [q1]);
    assert.equal(snapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined, '转档：在途清');
    const transferred = faultsOf(snapshot(), 'ignore', 'b1', 'q1')[0];
    assert.equal(transferred?.kind, 'unconfirmed', '转档落未确认故障');
    assert.equal(transferred?.locked, true, '转档后保持锁定（等「知道了」）');
    texts = textsNow();
    assert.ok(texts.includes(rig.en['ask.ignoreFailed']), '转档后行＝ask.ignoreFailed');
    assert.equal(texts.includes(rig.en['ask.callFailed']), false, '非作答句');
    assert.equal(texts.includes(rig.en['ask.retry.ignore']), false, '转档后不拼重试句');
    assert.equal(texts.includes(rig.en['ask.checking']), false, '转档后不再附核对句');
    assert.equal(texts.includes(rig.en['ask.recordsSession']), false, '转档后不附原会话句');
    assert.equal(itemParts(rig).submit().props['data-locked'], 'stopped', '转档后按钮带 data-locked=stopped');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});
test('J74d：多条在途轮转核对——同会话两条在途，state 的 operationId 按登记序轮转 A→B→A', async () => {
  // 修前：恒为最后一条。
  const rig = await makeAskPanelRig();
  const qA = rig.it('b1', 'qa', 's1', 9000, [{ label: 'a' }]);
  const qB = rig.it('b1', 'qb', 's1', 9000, [{ label: 'b' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([qA, qB]));
  const p = itemParts(rig);
  rig.plan('answer', {});
  for (const questionId of ['qa', 'qb']) {
    rig.renderItem(rig.itemEl(questionId).props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
  }
  const [opA, opB] = rig.actionLog.answer.map((s) => s.operationId);
  // 动作自带的立即复查先各占一轮转位（提交 A 后 [A]→A，提交 B 后 [A,B]→A），先兑现它们。
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [qA, qB] } });
  const seen = [];
  for (let round = 0; round < 4; round += 1) {
    const env = await rig.pollOnly();
    seen.push(env.operationId);
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [qA, qB], receipt: { state: 'unconfirmed' } } });
  }
  // 轮转与起点无关：相邻两次不重复、两条都轮到、按两条一循环。
  assert.deepEqual([...new Set(seen)].sort(), [opA, opB].sort(), '两条在途都轮到');
  assert.equal(seen[0], seen[2], '两条一循环：第 1 次＝第 3 次');
  assert.equal(seen[1], seen[3], '第 2 次＝第 4 次');
  assert.notEqual(seen[0], seen[1], '相邻两次核对不同在途（修前变异：游标不前进则恒一条）');
  assert.equal(Object.keys(rig.model.store.getSnapshot().pendingByQuestion).length, 2, '未到转档时限：两条在途都保留');
  rig.model.dispose();
});

test('J74e：转档顺序——先重查再判超时：计时超 5 分钟但不重查不转档；重查回 unconfirmed 且 at 超 5 分钟才转未确认档（行只写分动作句＋「知道了」、保持锁定）；未超 5 分钟重查 unconfirmed 保留；按「知道了」解除后重试用新 operationId', async () => {
  // 反例：只看计时、不看重查——计时一到即转档。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const p = itemParts(rig);
    const snapshot = () => rig.model.store.getSnapshot();
    rig.plan('answer', {});
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    const opA = rig.actionLog.answer[0].operationId;
    const key = pendingKey('s1', 'b1', 'q1');
    // 单纯计时：前进 5 分 1 秒、不兑现 poll → 在途仍在、按钮仍锁、无故障。
    clock.advance(5 * 60 * 1000 + 1000);
    rig.renderPanel('s1');
    let props = rig.itemEl('q1').props;
    assert.equal(props.pendingOp?.operationId, opA, '单纯计时不转档：在途仍在（修前变异：去掉先重查条件则计时即转档）');
    assert.equal(p.submit(rig.renderItem(props)).props['aria-disabled'], 'true', '按钮仍在在途锁内');
    assert.deepEqual(faultsOf(snapshot(), 'answer', 'b1', 'q1'), [], '未转档前无故障');
    // 重查回 unconfirmed 且 at 超 5 分钟 → 转档：在途清、落保持锁定的未确认故障；行＝
    // 分动作句＋「知道了」。
    await recheck(rig, opA, { state: 'unconfirmed' }, [q1]);
    assert.equal(snapshot().pendingByQuestion[key], undefined, '转档：在途清');
    const fault = faultsOf(snapshot(), 'answer', 'b1', 'q1')[0];
    assert.equal(fault?.kind, 'unconfirmed', '转档故障 {unconfirmed, answer}');
    assert.equal(fault?.action, 'answer', '故障按作答键入');
    assert.equal(fault?.locked, true, '转档后保持锁定');
    rig.renderPanel('s1');
    props = rig.itemEl('q1').props;
    assert.equal(props.pendingOp, undefined, '转档后在途登记不再占题');
    rig.renderItem(props);
    assert.equal(p.submit().props['aria-disabled'], 'true', '转档后按钮仍由未确认故障锁住');
    assert.equal(p.submit().props['data-locked'], 'stopped', '转档后按钮带 data-locked=stopped');
    assert.equal(p.note(), undefined, '转档后无在途行');
    const texts = rig.textsOf(rig.renderPanel('s1'));
    assert.ok(texts.includes(rig.en['ask.callFailed']), '转档后行＝ask.callFailed');
    assert.ok(texts.includes(rig.en['ask.dismissLost']), '转档后行带「知道了」');
    assert.equal(texts.includes(rig.en['ask.retry.answer']), false, '转档后不拼重试句（§6.3）');
    assert.equal(texts.includes(rig.en['ask.recordsSession']), false, '转档后不附原会话句');
    // 锁定期间程序化再点不发出；按「知道了」解除后重试用新 operationId。
    rig.renderItem(props);
    p.submit().props.onClick();
    assert.equal(rig.actionLog.answer.length, 1, '锁定期间程序化再点提交不发出');
    rig.findByClass(rig.renderPanel('s1'), 'ats-ask-dismiss').props.onClick();
    assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'q1').length, 0, '「知道了」清未确认故障');
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(p.submit().props['aria-disabled'], undefined, '解除后在途锁标注消失');
    assert.equal(p.submit().props.disabled, false, '解除后可提交（选择由模型还原，ASK-COLLAPSE-DRAFT-01）');
    p.submit().props.onClick();
    await rig.flush();
    const opB = rig.actionLog.answer[1].operationId;
    assert.notEqual(opB, opA, '转档后重试用新 operationId');
    assert.equal(snapshot().pendingByQuestion[key]?.operationId, opB, '新在途登记');
    // 反例：假时钟未到 5 分钟、poll 回 unconfirmed → 在途保留。
    await recheck(rig, opB, { state: 'unconfirmed' }, [q1]);
    assert.equal(snapshot().pendingByQuestion[key]?.operationId, opB, '未超 5 分钟：在途保留（修前变异：去掉 5 分钟条件则首个 unconfirmed 即转档）');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});
test('J74f：加时在途行——未兑现时按钮锁定、不足 7 秒无行；回执不明后仍保留在途，到提示时点出 ask.extendFailed＋核对句；假时钟过 5 分钟且重查 unconfirmed 才转档为 ask.extendFailed＋「知道了」、按钮保持锁定，锁定随记录恢复，「知道了」只收起提示——同批仍在等待时锁继续、再点重新显示原因行，锁定的批次不再等待后解除', async () => {
  const clock = useFakeClock();
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  try {
    const q1 = rig.it('b1', 'q1', 's1', 90_000);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const extendBtn = () => rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend');
    const texts = () => rig.textsOf(rig.renderPanel('s1'));
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const done = new Promise((resolve) => {
      rig.plan('extend', { resolve: gate });
      rig.model.actions.extendSession('s1', resolve);
    });
    assert.equal(extendBtn().props['aria-disabled'], 'true', '在途：加时按钮按在途锁标注（修前：在途无行、按钮可用）');
    extendBtn().props.onClick();
    await Promise.resolve();
    assert.equal(rig.actionLog.extend.length, 1, '在途期点击加时不重发');
    assert.equal(texts().includes(rig.en['ask.extendFailed']), false, '不足 7 秒：无面板级行');
    // 兑现一个不可读回执（封套不明）→ 在途保留、无故障；到提示时点出在途行。
    release(undefined);
    await done;
    await rig.flush();
    const opId = rig.actionLog.extend[0].operationId;
    assert.equal(rig.model.store.getSnapshot().pendingExtendBySession.s1, opId, '封套不明：在途登记保留');
    assert.deepEqual(faultsOf(rig.model.store.getSnapshot(), 'extend', null, null), [], '封套不明不落故障');
    assert.equal(texts().includes(rig.en['ask.extendFailed']), false, '封套不明后不足 7 秒仍无行');
    clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS);
    await rig.fireAllTimers();
    assert.ok(texts().includes(rig.en['ask.extendFailed'])
      && texts().includes(rig.en['ask.checking']), '到提示时点：在途行＝ask.extendFailed＋ask.checking');
    assert.equal(texts().includes(rig.en['ask.recordsSession']), false, '在途期间不提前附原会话句');
    assert.equal(extendBtn().props['aria-disabled'], 'true', '回执不明后按钮由在途登记继续锁');
    // 单纯计时不转档；重查回 unconfirmed 且登记已超 5 分钟才转档。
    clock.advance(5 * 60 * 1000 + 1000);
    assert.equal(rig.model.store.getSnapshot().pendingExtendBySession.s1, opId, '未重查：在途仍在');
    await recheck(rig, opId, { state: 'unconfirmed' }, [q1]);
    assert.equal(rig.model.store.getSnapshot().pendingExtendBySession.s1, undefined, '转档：在途清');
    const after = texts();
    assert.ok(after.includes(rig.en['ask.extendFailed']), '转档后行＝ask.extendFailed');
    assert.ok(after.includes(rig.en['ask.dismissLost']), '转档后行带「知道了」');
    assert.equal(after.includes(rig.en['ask.retry.extend']), false, '转档后不拼重试句（§6.3）');
    assert.equal(after.includes(rig.en['ask.checking']), false, '转档后不再附核对句');
    // 转档后保持锁定（设计 §3.4）：这次加时可能已经生效，再点会重复加时——与作答／
    // 不答的转档同款，锁到「知道了」为止；锁不用原生 disabled，按钮保持可聚焦并经
    // aria-describedby 指向锁定行。
    assert.equal(faultsOf(rig.model.store.getSnapshot(), 'extend', null, null)[0]?.locked, true,
      '转档：加时故障带锁定');
    const lockedRow = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed')
      .find((node) => node.props['data-op'] === opId);
    assert.equal(lockedRow?.props['data-note-kind'], 'unconfirmed', '锁定行在场');
    assert.equal(extendBtn().props.disabled, false, '锁定不用原生 disabled（按钮保持可聚焦）');
    assert.equal(extendBtn().props['aria-disabled'], 'true', '转档后按钮保持锁定');
    assert.equal(extendBtn().props['data-locked'], 'stopped', '锁定以 data-locked 标注');
    assert.equal(extendBtn().props['data-pending'], undefined, '已不在途');
    assert.equal(extendBtn().props['aria-busy'], undefined, '锁定不标忙碌');
    assert.deepEqual(describedOf(extendBtn()), [lockedRow.props.id], '加时按钮指向锁定行');
    extendBtn().props.onClick();
    await rig.flush();
    assert.equal(rig.actionLog.extend.length, 1, '锁定期点击加时不发请求');
    // 模型入口同样拦截（不依赖按钮的守卫），拦截时不清掉锁定故障。
    let modelDone;
    rig.model.actions.extendSession('s1', (ok) => { modelDone = ok; });
    await rig.flush();
    assert.equal(modelDone, false, '锁定期直接调用模型动作：收尾回调报未成功');
    assert.equal(rig.actionLog.extend.length, 1, '锁定期直接调用模型动作同样不发请求');
    assert.equal(faultsOf(rig.model.store.getSnapshot(), 'extend', null, null)[0]?.locked, true,
      '被拦的调用不清掉锁定故障');
    assert.deepEqual(askRecord(storage).faults, [{
      sessionId: 's1', action: 'extend', batchId: null, questionId: null,
      kind: 'unconfirmed', operationId: opId, locked: true, question: null, lockBatchIds: ['b1']
    }], '锁定（含点击时在等待的批次）随加时未确认故障写回记录');
    // 同页签刷新：锁定直接恢复（假时钟下由用例驱动一次读取）。
    const again = await rig.remount();
    again.renderPanel('s1');
    await again.pollAndResolve(deliveredFrame([q1]));
    assert.equal(again.model.store.getSnapshot().askLocks.bySession.s1, opId, '刷新后加时锁定仍在');
    const againBtn = () => again.findByClass(again.renderPanel('s1'), 'ats-ask-extend');
    assert.equal(againBtn().props['aria-disabled'], 'true', '刷新后加时按钮仍锁定');
    // 「知道了」只收起提示行（ASK-ACTION-RECEIPT-022）：点击时在等待的 b1 仍在等待，
    // 防重复加时的锁继续——关闭提示不等于可以对相同批次重试。
    const againRow = () => again.allByClass(again.renderPanel('s1'), 'ats-ask-failed')
      .find((node) => node.props['data-op'] === opId);
    assert.equal(againRow()?.props['data-note-kind'], 'unconfirmed', '重挂后锁定行在场');
    assert.deepEqual(describedOf(againBtn()), [againRow().props.id], '重挂后加时按钮指向锁定行');
    again.findByClass(againRow(), 'ats-ask-dismiss').props.onClick();
    await again.flush();
    assert.equal(againRow(), undefined, '「知道了」后提示行收起');
    assert.equal(againBtn().props['aria-disabled'], 'true', '同一批仍在等待：「知道了」后按钮仍锁定');
    assert.equal(againBtn().props['data-locked'], 'stopped', '锁定标注保留');
    assert.equal(again.model.store.getSnapshot().askLocks.bySession.s1, opId, '锁定索引保留');
    assert.deepEqual(describedOf(againBtn()), [], '没有可指向的行');
    assert.deepEqual(askRecord(storage).faults, [{
      sessionId: 's1', action: 'extend', batchId: null, questionId: null,
      kind: 'unconfirmed', operationId: opId, locked: true, question: null,
      hidden: true, lockBatchIds: ['b1']
    }], '收起状态与锁定目标随记录落盘（刷新后锁继续）');
    // 再点加时：同一批仍在等待 → 重新显示原因行、不发请求。
    againBtn().props.onClick();
    await again.flush();
    assert.equal(againRow()?.props['data-note-kind'], 'unconfirmed', '再点：原因行重新显示');
    assert.equal(again.actionLog.extend.length, 0, '再点：同一批仍在等待，不发请求');
    // 锁定的批次不再等待（b1 已出窗，新批次 b2 在窗）：再点时锁解除，按本次点击
    // 发请求。
    const q2 = again.it('b2', 'q2', 's1', 90_000);
    again.plan('extend', { resolve: { ok: true, value: { extended: 1 } } });
    await again.pollAndResolve(deliveredFrame([q2]));
    assert.equal(againRow()?.props['data-op'], opId, '前置：未确认行仍在（随点击前的结果行撤除）');
    againBtn().props.onClick();
    await again.flush();
    assert.equal(again.actionLog.extend.length, 1, '锁定的批次不再等待：点击照常发请求');
    assert.equal(again.model.store.getSnapshot().askLocks.bySession.s1, undefined, '锁解除');
    assert.equal(againRow(), undefined, '旧的未确认行随新请求撤除');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});
test('J74g：在途锁不置 attempted——未选题点「不答」（不置 attempted）→ ignore 回执不明（在途锁标注两钮）→ 行上按下禁用提交仍 guide、无 aria-invalid；题离场再进场、在途结束后再按下才转 error', async () => {
  const rig = await makeAskPanelRig();
  await rig.withDocument(async (doc) => {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const p = itemParts(rig);
    rig.plan('ignore', {});
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(p.cur().props['data-attempted'], 'false', '前置：未尝试');
    p.skip().props.onClick();
    await rig.flush();
    const pendingProps = rig.itemEl('q1').props;
    assert.deepEqual(pendingProps.pendingOp.action, 'ignore', '前置：ignore 在途');
    rig.renderItem(pendingProps);
    assert.equal(p.cur().props['data-attempted'], 'false', '点「不答」不置 attempted（attempted 只关提交答案）');
    assert.equal(p.submit().props.disabled, true, '在途：未选题的提交原生禁用（因未选，不因在途）');
    assert.equal(p.submit().props['aria-disabled'], 'true', '在途：提交另带在途锁标注');
    assert.equal(p.skip().props['aria-disabled'], 'true', '在途：不答同锁');
    assert.equal(p.note(), undefined, '不足 7 秒：题下无在途行');
    // 几何命中禁用的提交按钮：因 pendingOp 在场，noteAttempt 不置位。
    doc.hit = { closest: (sel) => (sel === '.ats-ask-submit' ? p.submit() : null) };
    p.row().props.onPointerDown({ clientX: 50, clientY: 22 });
    assert.equal(p.cur().props['data-attempted'], 'false', '在途期按下禁用提交不置 attempted');
    assert.equal(p.reason().props['data-tone'], 'guide', '原因行仍为引导色');
    assert.equal(p.opts().props['aria-invalid'], undefined, '无 aria-invalid');
    assert.equal(p.note(), undefined, '不足 7 秒仍无在途行');
    // 回执落账（accepted）→ 题下出确认行、题离场前保持锁定；题离场再进场后 pendingOp 清。
    await recheck(rig, rig.actionLog.ignore[0].operationId, { state: 'accepted', receipt: { outcome: 'delivered' } }, [q1]);
    assert.equal(rig.itemEl('q1').props.pendingOp?.settled, true, '回执落账：确认行期间题保持锁定');
    await rig.pollAndResolve(deliveredFrame([]));
    await rig.pollAndResolve(deliveredFrame([q1]));
    assert.equal(rig.itemEl('q1').props.pendingOp, undefined, '题离场再进场：pendingOp 清');
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(p.submit().props.disabled, true, '未选：提交仍因无效禁用');
    doc.hit = { closest: (sel) => (sel === '.ats-ask-submit' ? p.submit() : null) };
    p.row().props.onPointerDown({ clientX: 50, clientY: 22 });
    assert.equal(p.cur().props['data-attempted'], 'true', '对照腿：在途结束后按下禁用提交 → attempted 置真');
    assert.equal(p.reason().props['data-tone'], 'error', '对照腿：原因行转错误色');
    assert.equal(p.opts().props['aria-invalid'], 'true', '对照腿：选项组 aria-invalid');
    assert.notEqual(p.note()?.props['data-note-kind'], 'checking', '对照腿：没有核对中的在途行（确认行可停留 5 秒）');
    rig.model.dispose();
  });
});
test('J75：同步抛错释放 busy——answer／ignore 调用同步抛错＝请求未发出：不向调用方抛、onDone 恰一次 false、在途撤销、故障 {not-sent}、面板不显示事实句（D1 待产品决定；不借用「无法确认」句、无重试句／刷新句）、按钮恢复、无未处理拒绝', async () => {
  // 修前：异常冒到 onClick，busyRef 卡住，在途登记留着。
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  const snapshot = () => rig.model.store.getSnapshot();
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[dsh-async-tools] ask ')) errors.push(args.map(String).join(' '));
    else originalError(...args);
  };
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(String(reason?.message ?? reason)); };
  process.on('unhandledRejection', onUnhandled);
  const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  try {
    // ① 模型级：answer 同步抛错。
    rig.plan('answer', { throwSync: true });
    const done = { count: 0, value: null };
    let thrown = null;
    try { rig.model.actions.answer(q1, [0], undefined, (ok) => { done.count += 1; done.value = ok; }); }
    catch (error) { thrown = error; }
    await rig.flush();
    await settled();
    assert.equal(thrown, null, '不向调用方抛出（修前：冒到 onClick）');
    assert.deepEqual(done, { count: 1, value: false }, 'onDone 恰一次 false');
    assert.equal(Object.keys(snapshot().pendingByQuestion).length, 0, '在途登记已撤销（修前变异：clearPending 改为保留 → 下次 poll 携带死 ID）');
    const env = await rig.pollOnly();
    assert.equal(env.operationId, undefined, '随后的读取不带 operationId');
    await rig.resolve(deliveredFrame([q1]));
    const fault = faultsOf(snapshot(), 'answer', 'b1', 'q1')[0];
    assert.equal(fault?.kind, 'not-sent', '故障 {not-sent, answer}');
    assert.equal(fault?.action, 'answer', '按作答键入');
    const texts = rig.textsOf(rig.renderPanel('s1'));
    // 未发出档（需求 5.7.7 行 852／853）：事实句＋（题仍在列表、读取已核实、无在途
    // → 可安全重试）重试句，并带「知道了」；不借用「无法确认」句，也不附转档后的
    // 原会话句（设计 §6.1／§6.3）。
    assert.ok(texts.includes(rig.en['ask.notSent.answer']), '行含未发出事实句 ask.notSent.answer');
    assert.ok(texts.includes(rig.en['ask.retry.answer']), '题仍可处理 → 附重试句 ask.retry.answer');
    assert.equal(texts.includes(rig.en['ask.callFailed']), false, '不借用 ask.callFailed（无法确认）');
    assert.equal(texts.includes(rig.en['ask.recordsSession']), false, '未发出档不附转档后的原会话句');
    assert.equal(texts.includes(rig.en['ask.checking']), false, '未发出档不附核对句');
    assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 1, '面板恰一行未发出事实');
    assert.equal(rig.itemEl('q1').props.faultIds.length, 1, '提交按钮 aria-describedby 关联该未发出行');
    let dismissBtn = null;
    (function walkDismiss(node) {
      if (dismissBtn !== null || node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walkDismiss); return; }
      if (node?.props?.className === 'ats-ask-dismiss') dismissBtn = node;
      if (node?.props?.children) walkDismiss(node.props.children);
      if (node?.children) walkDismiss(node.children);
    })(rig.renderPanel('s1'));
    assert.ok(dismissBtn !== null, '未发出行带「知道了」消除按钮（设计 §4.11）');
    assert.equal(errors.length, 1, '错误只记录一条');
    assert.match(errors[0], /sync boom: answer/, '记录的是同步抛错');
    // ② 组件级：点提交 → busy 释放、按钮恢复、文本回「提交」。
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    let tree = rig.renderItem(rig.itemEl('q1').props);
    assert.equal(p.submit(tree).props.disabled, false, '按钮恢复可用（修前：busyRef 卡住）');
    assert.equal(buttonLabel(p.submit(tree)), rig.en['ask.answer'], '文本回「提交」');
    assert.equal(p.pending(tree), undefined, '无在途行');
    assert.equal(rig.actionLog.answer.length, 2, '组件路径只调用一次');
    // ③ ignore 同形：故障 {not-sent, ignore}、行＝未发出事实句＋重试句。
    rig.plan('ignore', { throwSync: true });
    const doneIgnore = { count: 0, value: null };
    let thrownIgnore = null;
    try { rig.model.actions.ignore(q1, (ok) => { doneIgnore.count += 1; doneIgnore.value = ok; }); }
    catch (error) { thrownIgnore = error; }
    await rig.flush();
    await settled();
    assert.equal(thrownIgnore, null, 'ignore：不向调用方抛出');
    assert.deepEqual(doneIgnore, { count: 1, value: false }, 'ignore：onDone 恰一次 false');
    assert.equal(faultsOf(snapshot(), 'ignore', 'b1', 'q1')[0]?.kind, 'not-sent', 'ignore 故障 {not-sent, ignore}');
    const ignoreTexts = rig.textsOf(rig.renderPanel('s1'));
    assert.ok(ignoreTexts.includes(rig.en['ask.notSent.ignore'])
      && ignoreTexts.includes(rig.en['ask.retry.ignore']), 'ignore 行＝ask.notSent.ignore＋ask.retry.ignore');
    assert.equal(ignoreTexts.includes(rig.en['ask.ignoreFailed']), false, 'ignore：不借用 ask.ignoreFailed（无法确认）');
    assert.equal(faultsOf(snapshot(), 'answer', 'b1', 'q1').length, 0, '同一道题新的结果替换旧行：作答的未发出故障退场（设计 §3.5）');
    assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 1,
      '同一道题只留最新一行：只剩 ignore 的未发出事实行');
    assert.equal(Object.keys(snapshot().pendingByQuestion).length, 0, 'ignore：无在途登记');
    assert.equal(unhandled.length, 0, '无未处理拒绝');
    // ①② 各一次 answer 同步抛错、③ 一次 ignore 同步抛错——各记录一条。
    assert.deepEqual(errors.map((line) => /sync boom: \w+/.exec(line)[0]), ['sync boom: answer', 'sync boom: answer', 'sync boom: ignore'], '每次同步抛错各记录一条');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    console.error = originalError;
  }
  rig.model.dispose();
});

test('J75b：链末保护——回执处理里的通知抛错：重查照发、onDone 恰一次、无未处理拒绝；同步抛错且通知抛错：复查读取不被跳过', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const snapshot = () => rig.model.store.getSnapshot();
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[dsh-async-tools] ask ')) errors.push(args.map(String).join(' '));
    else originalError(...args);
  };
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(String(reason?.message ?? reason)); };
  process.on('unhandledRejection', onUnhandled);
  const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  /** 只在接下来 times 次通知时抛错的 store 订阅回调（J23h 同款）。 */
  const subscribeBoom = (times) => {
    let left = times;
    return rig.model.store.subscribe(() => {
      if (left > 0) {
        left -= 1;
        throw new Error('listener boom');
      }
    });
  };
  try {
    // ① 封套不明回执：在途登记时的通知抛错只记录、不向调用方冒泡；回执没有确认——
    //    补读照发、onDone 恰一次、在途保留、无未处理拒绝。
    for (const action of ['answer', 'ignore']) {
      rig.plan(action, {});
      const off = subscribeBoom(2);
      const done = { count: 0, value: null };
      const readsBefore = rig.stateSubmissions.length;
      const errorsBefore = errors.length;
      const unhandledBefore = unhandled.length;
      const call = (ok) => { done.count += 1; done.value = ok; };
      if (action === 'answer') rig.model.actions.answer(q1, [0], undefined, call);
      else rig.model.actions.ignore(q1, call);
      await rig.flush();
      await settled();
      off();
      const pendingNow = Object.values(snapshot().pendingByQuestion).some((entry) => entry.action === action);
      assert.deepEqual({
        done, reads: rig.stateSubmissions.length - readsBefore, pendingNow,
        unhandled: unhandled.length - unhandledBefore
      }, { done: { count: 1, value: false }, reads: 1, pendingNow: true, unhandled: 0 },
      `${action}：通知抛错 → 补读照发、onDone 恰一次、在途保留、无未处理拒绝（修前：删 guarded 则红）`);
      assert.deepEqual(errors.slice(errorsBefore).map((line) => /listener boom/.exec(line)?.[0]), ['listener boom'],
        `${action}：登记时的通知抛错记录一条，不向调用方冒泡`);
      // 在途经重查落账（accepted）：出确认行、题离场前保持锁定；题离场后在途清——
      // 下一档从干净登记开始。
      await recheck(rig, rig.actionLog[action].at(-1).operationId, { state: 'accepted', receipt: { outcome: 'delivered' } }, [q1]);
      assert.equal(Object.values(snapshot().pendingByQuestion).some((entry) => entry.action === action && entry.settled !== true), false,
        `${action}：accepted 落账后不再等待重查`);
      await rig.pollAndResolve(deliveredFrame([]));
      assert.equal(Object.keys(snapshot().pendingByQuestion).length, 0, `${action}：题离场后在途清`);
      await rig.pollAndResolve(deliveredFrame([q1]));
    }
    // ② 同步抛错且通知抛错：复查读取不被跳过，登记已撤销。
    for (const action of ['answer', 'ignore']) {
      rig.plan(action, { throwSync: true });
      const off = subscribeBoom(1);
      const done = { count: 0, value: null };
      const readsBefore = rig.stateSubmissions.length;
      const errorsBefore = errors.length;
      const call = (ok) => { done.count += 1; done.value = ok; };
      if (action === 'answer') rig.model.actions.answer(q1, [0], undefined, call);
      else rig.model.actions.ignore(q1, call);
      const readsRightAfter = rig.stateSubmissions.length - readsBefore;
      off();
      assert.deepEqual({ done, readsRightAfter, pending: Object.keys(snapshot().pendingByQuestion).length },
        { done: { count: 1, value: false }, readsRightAfter: 1, pending: 0 },
        `${action}：同步抛错＋通知抛错 → 复查读取未被跳过、登记已撤销`);
      assert.deepEqual(errors.slice(errorsBefore).map((line) => /sync boom: \w+|listener boom/.exec(line)?.[0]),
        ['listener boom', `sync boom: ${action}`], '登记时的通知错误与调用抛错各记录一条');
      await rig.resolve(deliveredFrame([q1]));
      await settled();
    }
    assert.equal(unhandled.length, 0, '全程无未处理拒绝');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    console.error = originalError;
  }
  rig.model.dispose();
});

// ═══════════════════════════════════════════════════════════════════════════
// 增补二（0.2.2 线）：刷新恢复在途登记与未确认故障（J76）、未发出档（J77）、
// 无预设题直显输入框（J78）、加时点击时目标集合（J74j）。装置同 makeAskPanelRig；
// 「重挂」＝ dispose 后用同一 storage 新造一套（读回发生在模型构造期）。
// ═══════════════════════════════════════════════════════════════════════════

const ASK_STORAGE_KEY = 'dsh-async-tools:ask:v1';
/** 预置页签记录（模型构造期读回）：补丁覆盖默认空字段。 */
function seedAskState(storage, patch = {}) {
  storage.set(ASK_STORAGE_KEY, JSON.stringify({
    v: 1, generation: null, seen: {}, collapsed: [], drafts: {},
    pending: {}, faults: [], ...patch
  }));
}
/** 可控假钟（跨 rig 复用；恢复/转档计时都读 Date.now）。 */
function useFakeClock(start = 1_700_000_000_000) {
  const real = Date.now;
  let now = start;
  Date.now = () => now;
  return {
    get now() { return now; },
    advance(ms) { now += ms; },
    restore() { Date.now = real; }
  };
}

/** 动作故障行（不是读取失败那条面板级行）：带「知道了」子节点的行即动作故障；
 * 读取失败行的 children 只有一句状态文本。题在列表里时行在该题卡的状态格里——
 *  面板树里的题卡已只读展开，从面板树上找得到。 */
function actionFaultRow(rig, sid = 's1') {
  const rows = rig.allByClass(rig.renderPanel(sid), 'ats-ask-failed');
  return rows.find((row) => Array.isArray(row.children) && row.children.length > 1) ?? rows[0];
}

test('J76a：在途登记写回记录——提交回执不明后 storage 的 pending 恰七字段、at 取登记时刻', async () => {
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const clock = useFakeClock();
  try {
    const p = itemParts(rig);
    rig.plan('answer', {});
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    const op = rig.actionLog.answer.at(-1).operationId;
    const rec = askRecord(storage);
    assert.deepEqual(rec.pending[op], {
      action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
      question: '题 q1', at: clock.now, generation: null
    }, 'pending 条目恰为七字段（含 at／generation，不写未用字段）');
  } finally {
    clock.restore();
  }
  rig.model.dispose();
});

test('J76b：重挂恢复在途锁——记录里的 pending 恢复成 pendingByQuestion（含题干）并锁题', async () => {
  const storage = new Map();
  const at = Date.now();
  seedAskState(storage, { pending: { opA: {
    action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
    question: '题一', at, generation: 'g1'
  } } });
  const rig = await makeAskPanelRig({ storage });
  rig.renderPanel('s1');
  const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
  await rig.resolve(deliveredFrame([q1]));
  const key = pendingKey('s1', 'b1', 'q1');
  const index = rig.model.store.getSnapshot().pendingByQuestion[key];
  assert.equal(index?.action, 'answer', 'pendingByQuestion 恢复动作');
  assert.equal(index?.operationId, 'opA', 'pendingByQuestion 恢复原 operationId');
  assert.equal(index?.question, '题一', 'pendingByQuestion 带题干（孤儿行通道）');
  const item = rig.itemEl('q1');
  assert.equal(item.props.pendingOp?.operationId, 'opA', '题从首帧起带 pendingOp');
  const p = itemParts(rig);
  rig.renderItem(item.props);
  assert.equal(p.submit().props['aria-disabled'], 'true', '提交按在途锁标注');
  assert.equal(p.skip().props['aria-disabled'], 'true', '不答同锁');
  assert.equal(buttonLabel(p.submit()), rig.en['ask.answer'], '提交标签仍是「提交」');
  assert.equal(p.note(), undefined, '登记未满 7 秒：题下无在途行');
  // 计时沿用记录里的登记时刻：回拨到提示时点即出行。
  await agedCard(rig, key, 7000);
  assert.equal(String(p.note().children), hintText(rig, 'answer'), '题下在途行＝分动作句＋核对句');
  rig.model.dispose();
});

test('J76c：恢复后的首次读取携带 operationId 只读核对；inflight 保留、accepted 落账清行', async () => {
  const storage = new Map();
  seedAskState(storage, { pending: { opA: {
    action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
    question: '题一', at: Date.now(), generation: 'g1'
  } } });
  const rig = await makeAskPanelRig({ storage });
  rig.renderPanel('s1');
  assert.equal(rig.stateSubmissions[0]?.operationId, 'opA', '首次读取携带恢复的 operationId');
  const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1], receipt: { state: 'inflight' } } });
  assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')]?.operationId,
    'opA', 'inflight：在途保留');
  await recheck(rig, 'opA', { state: 'accepted', receipt: { outcome: 'delivered' } }, []);
  assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined,
    'accepted：在途清');
  assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 0, '无故障行');
  rig.model.dispose();
});

test('J76d：计时从登记的 at 起算——刷新前 4 分钟的登记刷新后 1 分钟转档，行＝859＋863＋知道了', async () => {
  const clock = useFakeClock();
  try {
    const storage = new Map();
    const registeredAt = clock.now - 4 * 60 * 1000;
    seedAskState(storage, { pending: { opA: {
      action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
      question: '题一', at: registeredAt, generation: 'g1'
    } } });
    const rig = await makeAskPanelRig({ storage });
    rig.renderPanel('s1');
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    await recheck(rig, 'opA', { state: 'unconfirmed' }, [q1]);
    assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')]?.operationId,
      'opA', '距登记 4 分钟：未超受理窗，在途保留');
    clock.advance(61 * 1000);
    await recheck(rig, 'opA', { state: 'unconfirmed' }, [q1]);
    const fault = faultsOf(rig.model.store.getSnapshot(), 'answer', 'b1', 'q1')[0];
    assert.equal(fault?.kind, 'unconfirmed', '转档：unconfirmed 故障');
    assert.equal(fault?.operationId, 'opA', '转档故障带 operationId');
    assert.equal(fault?.locked, true, '转档后保持锁定');
    const row = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed')[0];
    const text = String(row.children[0]);
    assert.ok(text.includes(rig.en['ask.callFailed']), '行＝ask.callFailed（只写分动作句）');
    assert.equal(text.includes(rig.en['ask.recordsSession']), false, '转档后不附原会话句');
    assert.equal(text.includes(rig.en['ask.retry.answer']), false, '转档后不拼重试句');
    assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-dismiss').length, 1, '带「知道了」');
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(itemParts(rig).submit().props['data-locked'], 'stopped', '题在列表：按钮保持锁定直到「知道了」');
    rig.model.dispose();
  } finally {
    clock.restore();
  }
});

test('J76e：刷新后首读换代——旧代 pending 转未确认故障、null 代仍交重查、草稿按既有规则清', async () => {
  const storage = new Map();
  const at = Date.now();
  seedAskState(storage, {
    generation: 'g1',
    drafts: { [pendingKey('s1', 'b1', 'q1')]: { selected: [0], custom: false, draft: 'draft' } },
    pending: {
      opG1: { action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1', question: '题一', at, generation: 'g1' },
      opNull: { action: 'answer', sessionId: 's1', batchId: 'b2', questionId: 'q2', question: '题二', at, generation: null }
    }
  });
  const rig = await makeAskPanelRig({ storage });
  rig.renderPanel('s1');
  const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1], generation: 'g2' } });
  const live = rig.model.store.getSnapshot();
  assert.equal(live.pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined, '旧代在途转档');
  assert.equal(live.pendingByQuestion[pendingKey('s1', 'b2', 'q2')]?.operationId, 'opNull',
    'null 代条目不转、交重查判');
  assert.equal(faultsOf(live, 'answer', 'b1', 'q1')[0]?.kind, 'unconfirmed', '旧代转 unconfirmed 故障');
  assert.equal(rig.model.actions.draftOf(q1), null, '记录代变化：草稿按既有规则清');
  const row = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed')
    .find((node) => String(node.props.id ?? '').includes('answer'));
  const text = String(row.children[0]);
  assert.ok(text.includes(rig.en['ask.callFailed']), '转档行＝无法确认句（只写分动作句）');
  assert.equal(text.includes(rig.en['ask.recordsSession']), false, '转档行不附原会话句');
  assert.equal(text.includes(rig.en['ask.retry.answer']), false, '转档行不拼重试句');
  rig.model.dispose();
});

test('J76e2：页面开着时换代立即转档——同一 rig 第二次读取 g2 后旧代在途转档、null 代对照保留', async () => {
  const storage = new Map();
  const at = Date.now();
  seedAskState(storage, {
    generation: 'g1',
    pending: {
      opNull: { action: 'answer', sessionId: 's1', batchId: 'b9', questionId: 'q9', question: '题九', at, generation: null }
    }
  });
  const rig = await makeAskPanelRig({ storage });
  rig.renderPanel('s1');
  const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1], generation: 'g1' } });
  const p = itemParts(rig);
  rig.plan('answer', {});
  rig.renderItem(rig.itemEl('q1').props);
  p.pickFirst();
  p.submit().props.onClick();
  await rig.flush();
  const op = rig.actionLog.answer.at(-1).operationId;
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1], generation: 'g1' } });
  assert.ok(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], '前置：g1 在途');
  await rig.pollOnly();
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [], generation: 'g2' } });
  const live = rig.model.store.getSnapshot();
  assert.equal(live.pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined, '第二次读取换代：旧代在途清');
  assert.equal(faultsOf(live, 'answer', 'b1', 'q1')[0]?.operationId, op, '转档故障带原 operationId');
  assert.equal(live.pendingByQuestion[pendingKey('s1', 'b9', 'q9')]?.operationId, 'opNull',
    '对照：null 代条目仍在途');
  rig.model.dispose();
});

test('J76f：孤儿在途行——题不在列表时满 7 秒出「按动作分句 · 题干＋核对句」；不足 7 秒不成行；核对 accepted 后换成确认行', async () => {
  const storage = new Map();
  seedAskState(storage, { pending: { opA: {
    action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
    question: '题一', at: Date.now(), generation: 'g1'
  } } });
  const rig = await makeAskPanelRig({ storage });
  rig.renderPanel('s1');
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [] } });
  const live = rig.model.store.getSnapshot();
  assert.equal(live.pendingByQuestion[pendingKey('s1', 'b1', 'q1')]?.question, '题一', '公开快照带题干');
  let tree = rig.renderPanel('s1');
  assert.equal(rig.allByClass(tree, 'ats-ask-q').length, 0, '无题');
  rig.assertAnnouncerOnly(tree, '孤儿在途不足 7 秒：不成行、不显示面板');
  // 回拨登记时刻到提示时点：面板级行带动作句、题干与核对句。
  live.pendingByQuestion[pendingKey('s1', 'b1', 'q1')].at = Date.now() - 7000;
  tree = rig.renderPanel('s1');
  const row = rig.findByClass(tree, 'ats-ask-note');
  assert.ok(row !== undefined, '面板级在途行在场');
  assert.equal(String(row.children),
    rig.en['ask.callFailed'] + ' · 题一 ' + rig.en['ask.checking'],
    '行＝事实句 · 题干＋核对句');
  assert.equal(row.props['data-note-kind'], 'checking', '行是核对中');
  assert.equal(row.props['data-op'], 'opA', '行按 operationId 编码（探针锚点）');
  assert.equal(row.props.role, 'status', '行是状态播报');
  await recheck(rig, 'opA', { state: 'accepted', receipt: { outcome: 'delivered' } }, []);
  assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-note')
    .filter((node) => node.props['data-note-kind'] === 'checking').length, 0, 'accepted：核对行消失');
  assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined,
    '索引清');
  assert.ok(rig.textsOf(rig.renderPanel('s1')).includes(rig.en['ask.submitted']),
    'accepted：换成「回答已提交。」停留 5 秒');
  // 对照腿：旧记录无题干 → 不出「 · 」与空题干。
  const storage2 = new Map();
  seedAskState(storage2, { pending: { opB: {
    action: 'ignore', sessionId: 's1', batchId: 'b2', questionId: 'q2', at: Date.now() - 7000, generation: 'g1'
  } } });
  const rig2 = await makeAskPanelRig({ storage: storage2 });
  rig2.renderPanel('s1');
  await rig2.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [] } });
  const row2 = rig2.findByClass(rig2.renderPanel('s1'), 'ats-ask-note');
  assert.equal(String(row2.children),
    rig2.en['ask.ignoreFailed'] + ' ' + rig2.en['ask.checking'],
    '题干缺失：只含事实句＋核对句，不出空题干');
  rig2.model.dispose();
  rig.model.dispose();
});
test('J76g：孤儿查不清——未满 7 秒不成行、到点出在途行；超窗后转档为分动作句 · 题干＋知道了、不拼重试句', async () => {
  const clock = useFakeClock();
  try {
    const storage = new Map();
    seedAskState(storage, { pending: { opA: {
      action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
      question: '题一', at: clock.now, generation: 'g1'
    } } });
    const rig = await makeAskPanelRig({ storage });
    rig.renderPanel('s1');
    await recheck(rig, 'opA', { state: 'unconfirmed' }, []);
    assert.ok(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], '未超窗：在途保留');
    assert.equal(rig.findByClass(rig.renderPanel('s1'), 'ats-ask-note'), undefined, '未满 7 秒：孤儿在途不成行');
    clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS);
    await rig.fireAllTimers();
    assert.equal(String(rig.findByClass(rig.renderPanel('s1'), 'ats-ask-note')?.children),
      rig.en['ask.callFailed'] + ' · 题一 ' + rig.en['ask.checking'], '到提示时点：行是在途形态');
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig, 'opA', { state: 'unconfirmed' }, []);
    const tree = rig.renderPanel('s1');
    const row = rig.allByClass(tree, 'ats-ask-failed')[0];
    const text = String(row.children[0]);
    assert.ok(text.includes(rig.en['ask.callFailed'] + ' · 题一'),
      '转档行＝分动作句 · 题干（题已离场，行里靠题干辨认）');
    assert.equal(text.includes(rig.en['ask.recordsSession']), false, '不附原会话句');
    assert.equal(text.includes(rig.en['ask.retry.answer']), false, '不拼重试句');
    assert.equal(rig.allByClass(tree, 'ats-ask-dismiss').length, 1, '带「知道了」');
    rig.model.dispose();
  } finally {
    clock.restore();
  }
});
test('J76h：恢复不自动展开——seen/collapsed/pending 恢复后仍收起、不渲染题、不抢焦点', async () => {
  const storage = new Map();
  seedAskState(storage, {
    seen: { s1: ['b1'] }, collapsed: ['b1'],
    pending: { opA: {
      action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
      question: '题一', at: Date.now(), generation: 'g1'
    } }
  });
  const rig = await makeAskPanelRig({ storage });
  rig.renderPanel('s1');
  const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1] } });
  assert.equal(rig.model.store.getSnapshot().panelCollapsedBySession.s1, true, '仍收起');
  assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-q').length, 0, '正文不渲染题');
  assert.deepEqual(rig.focusLog, [], '不抢焦点');
  assert.ok(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], '在途索引在场');
  rig.model.dispose();
});

test('J76i：无 sessionStorage 降级——提交不明不抛；重建后无在途、无故障（设计 §4.8，新行为守卫）', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.plan('answer', {});
  rig.renderItem(rig.itemEl('q1').props);
  p.pickFirst();
  assert.doesNotThrow(() => p.submit().props.onClick(), '无存储：提交不明不抛错');
  await rig.flush();
  rig.model.dispose();
  const next = await makeAskPanelRig();
  assert.deepEqual(next.model.store.getSnapshot().pendingByQuestion, {}, '重建后无在途');
  assert.deepEqual(next.model.store.getSnapshot().actionFaults, [], '重建后无故障');
  next.model.dispose();
});

test('J76j：坏条目逐条丢弃与同键去重——容器形状、未来 at、非法代、非数组 faults 各自处理', async () => {
  const now = Date.now();
  const storage = new Map();
  const draftKey = pendingKey('s1', 'b1', 'q1');
  seedAskState(storage, {
    drafts: { [draftKey]: { selected: [0], custom: false, draft: 'keep' } },
    pending: {
      opA: { action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1', question: '题一', at: now, generation: 'g1' },
      opBadAt: { action: 'answer', sessionId: 's1', batchId: 'b2', questionId: 'q2', at: 'x', generation: 'g1' },
      opFuture: { action: 'answer', sessionId: 's1', batchId: 'b3', questionId: 'q3', at: now + 10 * 60 * 1000, generation: 'g1' },
      opBadGen: { action: 'answer', sessionId: 's1', batchId: 'b4', questionId: 'q4', at: now, generation: 123 }
    },
    faults: [
      { sessionId: 's1', action: 'answer', batchId: 'b1', questionId: 'q1', kind: 'unconfirmed', operationId: 'opA' },
      { sessionId: 's1', action: 'answer', batchId: 'b5', questionId: 'q5', kind: 'unconfirmed', operationId: 'opF' },
      { sessionId: 's1', action: 'answer', batchId: 'b6', questionId: 'q6', kind: 'unconfirmed', operationId: 'opD1' },
      { sessionId: 's1', action: 'answer', batchId: 'b6', questionId: 'q6', kind: 'unconfirmed', operationId: 'opD2' },
      { sessionId: null, action: 'answer', batchId: 'b7', questionId: 'q7', kind: 'unconfirmed', operationId: 'opN' },
      { sessionId: 's1', action: 'answer', batchId: 'b8', questionId: 'q8', kind: 'unconfirmed' }
    ]
  });
  const rig = await makeAskPanelRig({ storage });
  const live = rig.model.store.getSnapshot();
  assert.deepEqual(Object.keys(live.pendingByQuestion).sort(),
    [pendingKey('s1', 'b1', 'q1'), pendingKey('s1', 'b4', 'q4')].sort(),
    '只在途 opA 与非法代（按 null 保留）者；坏 at 与未来 at 丢弃');
  assert.equal(live.pendingByQuestion[pendingKey('s1', 'b4', 'q4')]?.operationId, 'opBadGen', '非法代条目保留');
  assert.deepEqual(live.actionFaults.map((f) => f.operationId).sort(), ['opD2', 'opF'],
    '同四元组去重留最后一条；与 pending 同 ID、sessionId 空、缺 operationId 的丢弃');
  assert.deepEqual(rig.model.actions.draftOf(rig.it('b1', 'q1', 's1')),
    { selected: [0], custom: false, draft: 'keep' }, '同记录里的合法草稿仍在（坏条目不拖累整条记录）');
  // 容器形状腿：pending 数组整体按空；faults 对象整体按空。
  const s2 = new Map();
  seedAskState(s2, { pending: [{ action: 'answer' }], faults: {} });
  const rig2 = await makeAskPanelRig({ storage: s2 });
  assert.deepEqual(rig2.model.store.getSnapshot().pendingByQuestion, {}, 'pending 是数组 → 整体按空');
  assert.deepEqual(rig2.model.store.getSnapshot().actionFaults, [], 'faults 非数组 → 整体按空');
  // 对照：同一条记录里的合法草稿仍在（坏条目不拖累整条记录）。
  const s3 = new Map();
  seedAskState(s3, {
    drafts: { [draftKey]: { selected: [1], custom: false, draft: 'keep' } },
    pending: { opBad: { action: 'bogus', sessionId: 's1', at: now } }
  });
  const rig3 = await makeAskPanelRig({ storage: s3 });
  assert.deepEqual(rig3.model.actions.draftOf(rig3.it('b1', 'q1', 's1')),
    { selected: [1], custom: false, draft: 'keep' }, '坏 pending 条目单独丢弃、草稿仍在');
  rig3.model.dispose();
  rig2.model.dispose();
  rig.model.dispose();
});

test('J76k：转档后的未确认故障持久化——重挂后行仍在且题保持锁定（题在场也不拼重试句）；「知道了」删记录，随后同题可再提交', async () => {
  const clock = useFakeClock();
  try {
    const storage = new Map();
    const rig = await makeAskPanelRig({ storage });
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const p = itemParts(rig);
    rig.plan('answer', {});
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    const op = rig.actionLog.answer.at(-1).operationId;
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1] } });
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig, op, { state: 'unconfirmed' }, [q1]);
    const rec = askRecord(storage);
    assert.deepEqual(rec.faults, [{
      sessionId: 's1', action: 'answer', batchId: 'b1', questionId: 'q1',
      kind: 'unconfirmed', operationId: op, locked: true, question: '题 q1'
    }], '记录写回 faults（八字段：含保持锁定标记与题干）');
    const next = await rig.remount();
    next.renderPanel('s1');
    await next.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q1] } });
    const row = next.allByClass(next.renderPanel('s1'), 'ats-ask-failed')[0];
    const text = String(row.children[0]);
    assert.ok(text.includes(next.en['ask.callFailed']), '重挂后行＝无法确认句');
    assert.equal(text.includes(next.en['ask.recordsSession']), false, '不附原会话句');
    assert.equal(text.includes(next.en['ask.retry.answer']), false, '题在场也不拼重试句');
    next.renderItem(next.itemEl('q1').props);
    assert.equal(itemParts(next).submit().props['data-locked'], 'stopped', '重挂后题保持锁定（等「知道了」）');
    const np = itemParts(next);
    np.submit().props.onClick();
    assert.equal(next.actionLog.answer.length, 0, '锁定期间程序化再点不发出');
    // 「知道了」解除锁定并删记录；随后同题可再提交，成功后记录 faults 仍为空。
    next.findByClass(next.renderPanel('s1'), 'ats-ask-dismiss').props.onClick();
    assert.deepEqual(askRecord(storage).faults, [], '「知道了」删记录并落盘');
    next.renderItem(next.itemEl('q1').props);
    assert.equal(itemParts(next).submit().props['aria-disabled'], undefined, '解除后按钮恢复');
    next.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    next.renderItem(next.itemEl('q1').props);
    np.pickFirst();
    np.submit().props.onClick();
    await next.flush();
    assert.equal(next.actionLog.answer.length, 1, '解除后同题可再提交');
    assert.equal(faultsOf(next.model.store.getSnapshot(), 'answer', 'b1', 'q1').length, 0, '成功后无故障');
    assert.deepEqual(askRecord(storage).faults, [], '记录 faults 仍为空');
    next.model.dispose();
  } finally {
    clock.restore();
  }
});
test('J76l：转档行可消除——「知道了」删记录并落盘、aria-describedby 随 id 消失；在途行无该按钮', async () => {
  const clock = useFakeClock();
  try {
    const storage = new Map();
    const rig = await makeAskPanelRig({ storage });
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const p = itemParts(rig);
    rig.plan('answer', {});
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    const op = rig.actionLog.answer.at(-1).operationId;
    assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-dismiss').length, 0, '在途行无消除按钮');
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1] } });
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig, op, { state: 'unconfirmed' }, [q1]);
    const faultId = rig.itemEl('q1').props.faultIds[0];
    assert.ok(typeof faultId === 'string' && faultId !== '', '转档行 id 进入 aria-describedby');
    let dismiss = null;
    (function walk(node) {
      if (dismiss !== null || node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node?.props?.className === 'ats-ask-dismiss') dismiss = node;
      if (node?.props?.children) walk(node.props.children);
      if (node?.children) walk(node.children);
    })(rig.renderPanel('s1'));
    dismiss.props.onClick();
    await rig.flush();
    assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 0, '行消失');
    assert.equal(rig.itemEl('q1').props.faultIds.length, 0, 'aria-describedby 不再指向该 id');
    assert.deepEqual(askRecord(storage).faults, [], '记录删该条并落盘');
    const next = await rig.remount();
    next.renderPanel('s1');
    await next.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1] } });
    assert.equal(next.allByClass(next.renderPanel('s1'), 'ats-ask-failed').length, 0, '重挂不回弹');
    next.model.dispose();
  } finally {
    clock.restore();
  }
});

test('J76m：代变化转档时订阅者抛错——本帧其余步骤与落盘已完成，下一帧无残留半帧（设计 §4.7，新行为守卫）', async () => {
  const storage = new Map();
  seedAskState(storage, { generation: 'g1', pending: { opA: {
    action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
    question: '题一', at: Date.now(), generation: 'g1'
  } } });
  const rig = await makeAskPanelRig({ storage });
  rig.renderPanel('s1');
  const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
  let boom = true;
  const off = rig.model.store.subscribe(() => {
    if (boom) { boom = false; throw new Error('listener boom'); }
  });
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => { errors.push(args.map(String).join(' ')); };
  try {
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1], generation: 'g2' } });
    await rig.flush();
    const rec = askRecord(storage);
    assert.equal(Object.keys(rec.pending).length, 0, '记录里的旧代在途已删');
    assert.equal(rec.faults.length, 1, '记录里已写未确认故障（帧末落盘完成）');
    assert.equal(rec.generation, 'g2', '记录代更新为新代');
    assert.equal(rig.model.store.getSnapshot().items.length, 1, 'items 已按该帧落定');
    off();
    await rig.pollOnly();
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 6000, items: [q1], generation: 'g2' } });
    assert.equal(rig.model.store.getSnapshot().items.length, 1, '下一帧读取正常、无残留半帧');
  } finally {
    console.error = originalError;
  }
  rig.model.dispose();
});

test('J76n：关闭接管不清记录——转档后的 unconfirmed 与 not-sent 保留、rejected 清；重挂后未确认行回来、not-sent 不回来；转档后没有在途操作，重开后的读取不携带 operationId（设计 §4.2／§3.3，守卫）', async () => {
  const clock = useFakeClock();
  try {
    const storage = new Map();
    const rig = await makeAskPanelRig({ storage });
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
    const q3 = rig.it('b1', 'q3', 's1', 90_000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2, q3]));
    const p = itemParts(rig);
    rig.plan('answer', {});
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    const op = rig.actionLog.answer.at(-1).operationId;
    // 未确认故障只在 5 分钟窗口内重查仍不明后转档产生（ASK-ACTION-FEEDBACK-01：
    // 回执没有确认时先保留在途）。
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1, q2, q3] } });
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig, op, { state: 'unconfirmed' }, [q1, q2, q3]);
    assert.equal(faultsOf(rig.model.store.getSnapshot(), 'answer', 'b1', 'q1')[0]?.kind, 'unconfirmed',
      '前置：q1 已转未确认故障');
    // rejected 行（已确认结果，关闭时清）——换一题提交。
    rig.plan('answer', { resolve: { ok: false, error: { code: 'async-tools/answer-rejected', message: 'no' } } });
    rig.renderItem(rig.itemEl('q2').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    // not-sent 行（未处理的事实，关闭保留）——再换一题。
    rig.plan('ignore', { throwSync: true });
    rig.renderItem(rig.itemEl('q3').props);
    p.skip().props.onClick();
    await rig.flush();
    const before = rig.model.store.getSnapshot();
    assert.equal(faultsOf(before, 'answer', 'b1', 'q2')[0]?.kind, 'rejected', '前置：rejected 行');
    assert.ok(rig.textsOf(rig.renderPanel('s1')).includes(rig.en['ask.notSent.ignore']),
      '前置：not-sent 行在面板上');
    await rig.setTakeover(false);
    const after = rig.model.store.getSnapshot();
    const kinds = after.actionFaults.map((f) => f.kind).sort();
    assert.deepEqual(kinds, ['not-sent', 'unconfirmed'], '关闭后保留 unconfirmed 与 not-sent、清 rejected');
    assert.equal(after.pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined,
      '转档后内存 pending 已清（交未确认故障与「知道了」）');
    const rec = askRecord(storage);
    assert.equal(rec.pending[op], undefined, '记录 pending 已随转档移出');
    assert.equal(rec.faults.length, 1, '记录 faults 仍是 unconfirmed 一条');
    const next = await rig.remount();
    next.renderPanel('s1');
    await next.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q1] } });
    const texts = next.textsOf(next.renderPanel('s1'));
    assert.ok(texts.includes(next.en['ask.callFailed']), '重挂：未确认行回来');
    assert.equal(texts.includes(next.en['ask.notSent.ignore']), false,
      'not-sent 不持久化：重挂后不回来（记录只存 pending 与 unconfirmed）');
    // 重开接管后读取照常发出；这条用例里在途已转档，没有待核对的操作，读取不携带
    // operationId。在途期间关闭再重开的核对由 J76q 覆盖。
    const submission = next.stateSubmissions[next.stateSubmissions.length - 1];
    assert.equal(typeof submission, 'object', '重开后的读取照常发出');
    assert.equal(submission.operationId, undefined, '转档后没有待核对的操作，读取不携带 operationId');
    next.model.dispose();
  } finally {
    clock.restore();
  }
});
test('J76o：首读前落盘保留记录代——点标题不把 generation 写成 null，刷新后首读换代仍重置', async () => {
  const q1 = { batchId: 'b1', questionId: 'q1', sessionId: 's1', question: '题一', options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' };
  const storage = new Map();
  const draftKey = pendingKey('s1', 'b1', 'q1');
  seedAskState(storage, {
    generation: 'g1',
    drafts: { [draftKey]: { selected: [1], custom: false, draft: 'keep' } },
    seen: { s1: ['b1'] }, collapsed: [],
    // 登记已过提示时点（ASK-ACTION-FEEDBACK-01：孤儿在途只在提示阶段成行）——
    // 首读前面板因这一行可见，标题可点。
    pending: { opA: {
      action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1',
      question: '题一', at: Date.now() - 8000, generation: 'g1'
    } }
  });
  const rig = await makeAskPanelRig({ storage });
  const title = () => rig.findByClass(rig.renderPanel('s1'), 'ats-ask-title');
  assert.equal(typeof title()?.props?.onClick, 'function', '装置自检：首读前标题可点');
  title().props.onClick();
  assert.deepEqual(askRecord(storage).generation, 'g1', '首读前落盘保留记录代');
  const next = await rig.remount();
  next.renderPanel('s1');
  await next.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1], generation: 'g2' } });
  assert.equal(next.model.actions.draftOf(q1), null, '首读换代：草稿仍按记录代重置');
  assert.equal(askRecord(storage).generation, 'g2', '首读后的落盘写新代');
  next.model.dispose();
  rig.model.dispose();
});

test('J76p：题干 200 字符上限——记录与公开快照均为 200＋「…」，孤儿行用截断值且不产生子元素', async () => {
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  const long = '题'.repeat(240);
  const q1 = { ...rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]), question: long };
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.plan('answer', {});
  rig.renderItem(rig.itemEl('q1').props);
  p.pickFirst();
  p.submit().props.onClick();
  await rig.flush();
  const op = rig.actionLog.answer.at(-1).operationId;
  const clipped = askRecord(storage).pending[op].question;
  assert.equal(clipped.length, 201, '记录题干长度 200＋截断标记');
  assert.equal(clipped.at(-1), '…', '末字符是截断标记');
  assert.equal(clipped.slice(0, 200), long.slice(0, 200), '首 200 字符与原文一致');
  const next = await rig.remount();
  next.renderPanel('s1');
  await next.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [] } });
  const index = next.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')];
  assert.equal(index.question, clipped, '恢复后公开快照与记录同值');
  // 孤儿行满 7 秒才出（ASK-ACTION-FEEDBACK-01）：回拨登记时刻到提示时点。
  index.at = Date.now() - 7000;
  const row = next.findByClass(next.renderPanel('s1'), 'ats-ask-note');
  assert.equal(row.children.length, 1, '行用单个文本节点（不拼 HTML、无子元素）');
  assert.equal(typeof row.children[0], 'string', '子节点是文本');
  assert.ok(row.children[0].includes(clipped), '行文本用截断值');
  assert.equal(row.children[0].includes(long), false, '不出现完整 240 字原文');
  next.model.dispose();
});

test('J74j：加时点击时目标集合——载荷带点击时在窗批次；空集合不发请求、按 no-waiting 显示', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const done = new Promise((resolve) => {
    rig.plan('extend', { resolve: gate });
    rig.model.actions.extendSession('s1', resolve);
  });
  const payload = rig.actionLog.extend[0];
  assert.deepEqual(payload.batchIds, ['b1'], '载荷携带点击时在窗批次集合');
  // 点击后、兑现前新帧带来 b2：载荷不被改写、集合仍是点击时快照。
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1, rig.it('b2', 'q2', 's1', 90_000)] } });
  assert.deepEqual(payload.batchIds, ['b1'], '新到批次不进入本次载荷');
  release({ ok: true, value: { extended: 1 } });
  await done;
  await rig.flush();
  // 空集合腿：渲染时在窗，点击前批次已过期 → 不发新请求、显示 no-waiting。
  const callsBefore = rig.actionLog.extend.length;
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    now += 6000;
    const extendBtn = rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend');
    extendBtn.props.onClick();
    await rig.flush();
    assert.equal(rig.actionLog.extend.length, callsBefore, '空集合：不发 extend RPC');
    const texts = rig.textsOf(rig.renderPanel('s1'));
    assert.ok(texts.includes(rig.en['ask.extendNoWaiting']), '按 no-waiting 显示');
    assert.equal(texts.includes(rig.en['ask.pendingCheck']), false, '不显示未确认行');
    assert.equal(rig.model.store.getSnapshot().pendingExtendBySession.s1, undefined, '无在途登记');
  } finally {
    Date.now = realNow;
  }
  rig.model.dispose();
});

hostTest('J74j（服务端）：extend 只延集合内仍 open／未过期批次；空数组合法零延长；非法 batchIds 拒绝零副作用；同 ID 重放不再延长（设计 §4.9）', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 60_000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 60_000, askExtendMs: 7000, agentLang: 'en' });
  const service = new AskTakeoverService({ reflect: { provide() {} } }, rig.registry);
  const agent = fakeAgent('session-j74j');
  const pend1 = registry_take(rig, agent, 'q1');
  const pend2 = registry_take(rig, agent, 'q2');
  const [batch1, batch2] = [...rig.registry.batches.values()];
  const envelopeFor = (id) => ({
    action: 'extend', sessionId: agent.id, operationId: id,
    generation: rig.registry.serviceGeneration
  });
  const tag = String(rig.registry.serviceGeneration).replace(/[^0-9a-zA-Z]/g, '').slice(0, 8);
  const b1Before = batch1.expiresAt;
  const b2Before = batch2.expiresAt;
  // 点击时集合只有 b1：b2 在请求到达前新到也不延。
  const opA = makeOperationId(tag, rig.registry.now());
  assert.deepEqual(await service.extend({ ...envelopeFor(opA), batchIds: [batch1.batchId] }), { extended: 1 });
  clock.advance(1000);
  assert.equal(batch1.expiresAt, b1Before + 7000, 'b1 被延长');
  assert.equal(batch2.expiresAt, b2Before, 'b2 不在集合内：不延');
  // 同 ID 重放（即使带不同 batchIds）只读旧回执、不再延长。
  const replay = await service.extend({ ...envelopeFor(opA), batchIds: [batch2.batchId] });
  assert.deepEqual(replay, { extended: 1 }, '同 ID 重放回原回执');
  assert.equal(batch2.expiresAt, b2Before, '重放不再延长');
  // 空数组：合法零延长。
  const opEmpty = makeOperationId(tag, rig.registry.now());
  assert.deepEqual(await service.extend({ ...envelopeFor(opEmpty), batchIds: [] }), { extended: 0 });
  // 缺省 batchIds：旧行为（全部在窗）——b1、b2 都被延长。
  const before = batch2.expiresAt;
  const opAll = makeOperationId(tag, rig.registry.now());
  assert.deepEqual(await service.extend(envelopeFor(opAll)), { extended: 2 });
  assert.equal(batch2.expiresAt, before + 7000, '缺省 batchIds：按旧行为延长全部在窗');
  // 非法 batchIds：bad-envelope、零副作用（不登记操作、不延长）。
  for (const bad of ['x', [''], [1], Array.from({ length: 65 }, (_, i) => `b${i}`)]) {
    const opBad = makeOperationId(tag, rig.registry.now());
    const expiresBefore = batch1.expiresAt;
    await assert.rejects(() => service.extend({ ...envelopeFor(opBad), batchIds: bad }),
      (error) => error.code === 'async-tools/bad-envelope', `非法 batchIds 拒绝：${JSON.stringify(bad).slice(0, 20)}`);
    assert.equal(batch1.expiresAt, expiresBefore, '非法载荷零副作用');
    assert.equal(rig.registry.operations.get(opBad), undefined, '非法载荷不登记操作');
  }
  rig.registry.disposeAll();
  await assert.rejects(pend1, isAskAborted);
  await assert.rejects(pend2, isAskAborted);
});

hostTest('J74k（服务端，ASK-EXTEND-TARGET-TIME-022）：extend 采用点击时刻的 askExtendMs——载荷带值时不再读处理时刻的快照；缺省保持旧客户端口径（现读快照）；越界或坏类型按 bad-envelope 拒绝零副作用；同 ID 重放（异 askExtendMs）只读原回执、不再延长；点击后新到的批次保留原期限', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 60_000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 60_000, askExtendMs: 7000, agentLang: 'en' });
  const service = new AskTakeoverService({ reflect: { provide() {} } }, rig.registry);
  const agent = fakeAgent('session-j74k');
  const pend1 = registry_take(rig, agent, 'q1');
  const [batch1] = [...rig.registry.batches.values()];
  const tag = String(rig.registry.serviceGeneration).replace(/[^0-9a-zA-Z]/g, '').slice(0, 8);
  const envelopeFor = (id, extra = {}) => ({
    action: 'extend', sessionId: agent.id, operationId: id,
    generation: rig.registry.serviceGeneration, ...extra
  });
  // 点击时观察到 12000；点击后、处理前设置改成 3000——仍按点击时刻的 12000 延长。
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 60_000, askExtendMs: 3000, agentLang: 'en' });
  const before1 = batch1.expiresAt;
  const opA = makeOperationId(tag, rig.registry.now());
  assert.deepEqual(await service.extend(envelopeFor(opA, { askExtendMs: 12000 })), { extended: 1 });
  assert.equal(batch1.expiresAt, before1 + 12000, '采用点击时刻的时长，不用处理时刻的快照 3000');
  // 同 ID 重放带不同的 askExtendMs：只读原回执、不再延长。
  assert.deepEqual(await service.extend(envelopeFor(opA, { askExtendMs: 99999 })), { extended: 1 }, '同 ID 重放回原回执');
  assert.equal(batch1.expiresAt, before1 + 12000, '重放不再延长');
  // 缺省：旧客户端口径——现读快照（此刻是 3000）。
  const opOld = makeOperationId(tag, rig.registry.now());
  assert.deepEqual(await service.extend(envelopeFor(opOld)), { extended: 1 });
  assert.equal(batch1.expiresAt, before1 + 15000, '缺省 askExtendMs 按旧口径现读快照');
  // 越界／坏类型：bad-envelope、零副作用、不登记操作。
  for (const bad of [0, -1, 1.5, '7000', null, 2 ** 31, Number.MAX_SAFE_INTEGER]) {
    const opBad = makeOperationId(tag, rig.registry.now());
    const expiresBefore = batch1.expiresAt;
    await assert.rejects(() => service.extend(envelopeFor(opBad, { askExtendMs: bad })),
      (error) => error.code === 'async-tools/bad-envelope', `非法 askExtendMs 拒绝：${String(bad)}`);
    assert.equal(batch1.expiresAt, expiresBefore, `非法 askExtendMs（${String(bad)}）零副作用`);
    assert.equal(rig.registry.operations.get(opBad), undefined, '非法载荷不登记操作');
  }
  // 点击后新到的批次：不在点击时集合内，保留原期限。
  const pend2 = registry_take(rig, agent, 'q2');
  const batch2 = [...rig.registry.batches.values()].find((b) => b !== batch1);
  const before2 = batch2.expiresAt;
  const opB = makeOperationId(tag, rig.registry.now());
  assert.deepEqual(await service.extend(envelopeFor(opB, { batchIds: [batch1.batchId], askExtendMs: 5000 })), { extended: 1 });
  assert.equal(batch1.expiresAt, before1 + 20000, '点击前在等待的批次按点击时刻的时长延长');
  assert.equal(batch2.expiresAt, before2, '点击后新到的批次保留原期限');
  rig.registry.disposeAll();
  await assert.rejects(pend1, isAskAborted);
  await assert.rejects(pend2, isAskAborted);
});

test('J74k（客户端，ASK-EXTEND-TARGET-TIME-022）：加时载荷带点击时观察到的 askExtendMs——取自设置快照的生效值层（值层缺席时用户层）；点击后设置改动不改已发出的载荷、下一次点击才带新值；快照无可采用的值（缺席／越界／坏类型）时不带该字段', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const clickExtend = async (plan) => {
    rig.plan('extend', plan);
    await new Promise((resolve) => { rig.model.actions.extendSession('s1', resolve); });
    await rig.flush();
    return rig.actionLog.extend[rig.actionLog.extend.length - 1];
  };
  // 缺席：不带字段（服务端按旧客户端口径现读快照）。
  let payload = await clickExtend({ resolve: { ok: true, value: { extended: 1 } } });
  assert.equal('askExtendMs' in payload, false, '快照无 askExtendMs：载荷不带该字段');
  // 值层 12000：载荷带 12000；点击后、兑现前设置改成 3000，已发出的载荷不改写。
  await rig.setSnap({ status: 'ready', value: { askTakeover: true, askExtendMs: 12000 }, user: {} });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const held = clickExtend({ resolve: gate });
  await rig.flush();
  payload = rig.actionLog.extend[rig.actionLog.extend.length - 1];
  assert.equal(payload.askExtendMs, 12000, '载荷带点击时观察到的加时时长');
  await rig.setSnap({ status: 'ready', value: { askTakeover: true, askExtendMs: 3000 }, user: {} });
  assert.equal(payload.askExtendMs, 12000, '点击后设置改动不改已发出的载荷');
  release({ ok: true, value: { extended: 1 } });
  await held;
  payload = await clickExtend({ resolve: { ok: true, value: { extended: 1 } } });
  assert.equal(payload.askExtendMs, 3000, '下一次点击带新值');
  // 越界／坏类型：不带字段。
  for (const bad of [0, -5, 1.5, '7000', 2 ** 31, null]) {
    await rig.setSnap({ status: 'ready', value: { askTakeover: true, askExtendMs: bad }, user: {} });
    payload = await clickExtend({ resolve: { ok: true, value: { extended: 1 } } });
    assert.equal('askExtendMs' in payload, false, `坏值 ${String(bad)}：不带字段`);
  }
  // 值层缺席、用户层有合法值：采用用户层。
  await rig.setSnap({ status: 'ready', value: { askTakeover: true }, user: { askExtendMs: 8000 } });
  payload = await clickExtend({ resolve: { ok: true, value: { extended: 1 } } });
  assert.equal(payload.askExtendMs, 8000, '值层缺席时采用用户层的合法值');
  rig.model.dispose();
});

test('J77：作答未发出——事实句＋（题仍可处理时）重试句＋「知道了」；不借用无法确认句；按钮立即可用', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.plan('answer', { throwSync: true });
  rig.renderItem(rig.itemEl('q1').props);
  p.pickFirst();
  p.submit().props.onClick();
  await rig.flush();
  assert.equal(rig.actionLog.answer.length, 1, '替身 answer 调用一次');
  const tree = rig.renderPanel('s1');
  const rows = rig.allByClass(tree, 'ats-ask-failed');
  assert.equal(rows.length, 1, '一行未发出事实');
  const text = String(rows[0].children[0]);
  assert.ok(text.includes(rig.en['ask.notSent.answer']) && text.includes(rig.en['ask.retry.answer']),
    '文本含事实句＋重试句');
  assert.equal(text.includes(rig.en['ask.callFailed']), false, '不借用无法确认句');
  assert.equal(rig.allByClass(tree, 'ats-ask-dismiss').length, 1, '带「知道了」');
  assert.equal(rig.itemEl('q1').props.faultIds[0], rows[0].props.id, '行 id 在该题提交按钮的故障关联里');
  rig.renderItem(rig.itemEl('q1').props);
  assert.equal(p.cur().props['data-attempted'], 'false', '未发出行不置 attempted');
  assert.equal(p.opts().props['aria-invalid'], undefined, '选项组无 aria-invalid');
  assert.equal(p.submit().props.disabled, false, '按钮立即可用');
  assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined,
    '无在途登记');
  rig.model.dispose();
});

test('J77b：题离场保留事实句、只隐重试句；读取失败同样隐；恢复题在场重试句回来；「知道了」删该条', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.plan('answer', { throwSync: true });
  rig.renderItem(rig.itemEl('q1').props);
  p.pickFirst();
  p.submit().props.onClick();
  await rig.flush();
  // 读取失败：行保留、只含事实句。
  await rig.resolve({ ok: false });
  let text = String(actionFaultRow(rig).children[0]);
  assert.ok(text.includes(rig.en['ask.notSent.answer']), '读取失败：事实句保留');
  assert.equal(text.includes(rig.en['ask.retry.answer']), false, '读取失败：重试句隐去');
  // 恢复成功且题在场：重试句回来。
  await rig.pollOnly();
  await rig.resolve(deliveredFrame([q1]));
  text = String(actionFaultRow(rig).children[0]);
  assert.ok(text.includes(rig.en['ask.retry.answer']), '恢复后重试句回来');
  // 成功读取但题离场：事实句保留、重试句隐去。
  await rig.pollOnly();
  await rig.resolve(deliveredFrame([]));
  text = String(actionFaultRow(rig).children[0]);
  assert.ok(text.includes(rig.en['ask.notSent.answer']), '题离场：事实句仍保留');
  assert.equal(text.includes(rig.en['ask.retry.answer']), false, '题离场：重试句隐去');
  assert.equal(rig.model.actions.draftOf(q1), null, '题与草稿不变（无草稿）');
  // 「知道了」删该条。
  let dismiss = null;
  (function walk(node) {
    if (dismiss !== null || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node?.props?.className === 'ats-ask-dismiss') dismiss = node;
    if (node?.props?.children) walk(node.props.children);
    if (node?.children) walk(node.children);
  })(rig.renderPanel('s1'));
  dismiss.props.onClick();
  await rig.flush();
  assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 0, '行消失');
  assert.equal(faultsOf(rig.model.store.getSnapshot(), 'answer', 'b1', 'q1').length, 0, '故障删除');
  rig.model.dispose();
});

test('J77c：新尝试在途时未发出行不同显（在途行满 7 秒才出）；回执不明先保留在途，转档后同题换成未确认行、不拼重试句', async () => {
  const clock = useFakeClock();
  try {
    const rig = await makeAskPanelRig();
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const p = itemParts(rig);
    rig.plan('answer', { throwSync: true });
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 1, '前置：未发出行');
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    rig.plan('answer', { resolve: gate });
    rig.renderItem(rig.itemEl('q1').props);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 0,
      '新尝试在途：未发出行不与在途行同显');
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(p.note(), undefined, '未满 7 秒：题下无在途行');
    clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS);
    await rig.fireAllTimers();
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(String(p.note()?.children), hintText(rig, 'answer'), '到提示时点：题内在途行在场');
    release(undefined);
    await rig.flush();
    assert.equal(faultsOf(rig.model.store.getSnapshot(), 'answer', 'b1', 'q1')
      .some((f) => f.kind === 'unconfirmed'), false, '回执不明：不立即落未确认故障，在途保留');
    assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 0,
      '在途期间未发出行不回来');
    const op = rig.actionLog.answer.at(-1).operationId;
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1] } });
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig, op, { state: 'unconfirmed' }, [q1]);
    const row = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed')[0];
    const text = String(row.children[0]);
    assert.ok(text.includes(rig.en['ask.callFailed']), '转档行＝无法确认句');
    assert.equal(text.includes(rig.en['ask.recordsSession']), false, '转档行不附原会话句');
    assert.equal(text.includes(rig.en['ask.retry.answer']), false, '转档行不拼重试句');
    const panelTexts = rig.textsOf(rig.renderPanel('s1'));
    assert.equal(panelTexts.includes(rig.en['ask.notSent.answer']), false,
      '同一道题新的结果替换旧行：未发出行不再出现');
    rig.model.dispose();
  } finally {
    clock.restore();
  }
});
test('J77d：不答未发出——事实句＋重试句，不置 attempted', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.plan('ignore', { throwSync: true });
  rig.renderItem(rig.itemEl('q1').props);
  assert.equal(p.cur().props['data-attempted'], 'false', '前置：未尝试');
  p.skip().props.onClick();
  await rig.flush();
  const text = String(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed')[0].children[0]);
  assert.ok(text.includes(rig.en['ask.notSent.ignore']) && text.includes(rig.en['ask.retry.ignore']),
    '不答行＝事实句＋重试句');
  assert.equal(text.includes(rig.en['ask.notSent.answer']), false, '不误用作答事实句');
  rig.renderItem(rig.itemEl('q1').props);
  assert.equal(p.cur().props['data-attempted'], 'false', '不答未发出不置 attempted');
  rig.model.dispose();
});

test('J77e：加时未发出——有在窗批次附重试句；无在窗批／读取失败只留事实句', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  rig.plan('extend', { throwSync: true });
  await new Promise((resolve) => rig.model.actions.extendSession('s1', resolve));
  await rig.flush();
  let text = String(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed')[0].children[0]);
  assert.ok(text.includes(rig.en['ask.notSent.extend']) && text.includes(rig.en['ask.retry.extend']),
    '有在窗批次：事实句＋重试句');
  const extendBtn = rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend');
  assert.equal(extendBtn.props.disabled, false, '加时按钮可用');
  // 读取失败帧：只留事实句。
  await rig.resolve({ ok: false });
  text = String(actionFaultRow(rig).children[0]);
  assert.equal(text.includes(rig.en['ask.retry.extend']), false, '读取失败：重试句隐去');
  // 恢复成功但已无在窗批（只剩可补答题）：事实句仍在、重试句隐去。
  const late = { ...q1, phase: 'expired' };
  await rig.pollOnly();
  await rig.resolve(deliveredFrame([late]));
  text = String(actionFaultRow(rig).children[0]);
  assert.ok(text.includes(rig.en['ask.notSent.extend']), '无在窗批：事实句仍在');
  assert.equal(text.includes(rig.en['ask.retry.extend']), false, '无在窗批：不拼重试句');
  rig.model.dispose();
});

test('J77f：未发出档不持久化——记录 faults 不含该条；重挂无行（设计 §4.2／§6.4，新行为守卫）', async () => {
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.plan('answer', { throwSync: true });
  rig.renderItem(rig.itemEl('q1').props);
  p.pickFirst();
  p.submit().props.onClick();
  await rig.flush();
  assert.deepEqual(askRecord(storage).faults, [], '记录 faults 不含 not-sent');
  assert.deepEqual(askRecord(storage).pending, {}, '记录 pending 空');
  const next = await rig.remount();
  next.renderPanel('s1');
  await next.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1] } });
  assert.equal(next.allByClass(next.renderPanel('s1'), 'ats-ask-failed').length, 0, '重挂无行');
  next.model.dispose();
});

test('J77g：未发出行可消除——「知道了」删条目并通知；题、草稿、按钮可用性不变（设计 §4.11，新行为守卫）', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  rig.model.actions.noteDraft(q1, { selected: [0], custom: false, draft: 'draft' });
  const p = itemParts(rig);
  rig.plan('answer', { throwSync: true });
  rig.renderItem(rig.itemEl('q1').props);
  p.pickFirst();
  p.submit().props.onClick();
  await rig.flush();
  let dismiss = null;
  (function walk(node) {
    if (dismiss !== null || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node?.props?.className === 'ats-ask-dismiss') dismiss = node;
    if (node?.props?.children) walk(node.props.children);
    if (node?.children) walk(node.children);
  })(rig.renderPanel('s1'));
  dismiss.props.onClick();
  await rig.flush();
  assert.equal(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').length, 0, '行消失');
  assert.equal(faultsOf(rig.model.store.getSnapshot(), 'answer', 'b1', 'q1').length, 0, '条目删除');
  assert.equal(rig.itemEl('q1').props.faultIds.length, 0, 'aria-describedby 不再指向该 id');
  assert.deepEqual(rig.model.actions.draftOf(q1), { selected: [0], custom: false, draft: 'draft' },
    '草稿不变');
  rig.renderItem(rig.itemEl('q1').props);
  assert.equal(p.submit().props.disabled, false, '按钮仍可用');
  rig.model.dispose();
});

test('J78：无预设题首帧直显输入框——textarea 在场、aria-controls 指向它、未选中、提交禁用、引导色原因行', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.renderItem(rig.itemEl('q1').props);
  const textarea = p.textarea();
  assert.ok(textarea !== undefined, '无预设：首帧就有 textarea');
  assert.equal(textarea.props.rows, 3, 'rows=3');
  assert.equal(textarea.props.id, 'ats-ask-i-b1.q1', 'textarea id 用独立前缀');
  assert.equal(p.optctl().props['aria-controls'], textarea.props.id, '选择控件 aria-controls 指向输入框');
  assert.equal(p.optctl().props['aria-checked'], 'false', '展示不等于选中');
  assert.equal(p.custom().props['data-selected'], 'false', '自定义项 data-selected=false');
  assert.equal(p.submit().props.disabled, true, '未选中：提交禁用');
  assert.equal(String(p.reason().children), rig.en['ask.needAnswer'], '原因行＝ask.needAnswer');
  assert.equal(p.reason().props['data-tone'], 'guide', '原因行引导色');
  assert.equal(p.focusables().length, 3, '可聚焦站点＝选择控件、textarea、不答');
  // 多选腿。
  const multi = { ...q1, questionId: 'q2', multiSelect: true };
  await rig.pollOnly();
  await rig.resolve(deliveredFrame([q1, multi]));
  rig.renderItem(rig.itemEl('q2').props);
  assert.ok(p.textarea() !== undefined, '多选无预设：同样直显');
  assert.equal(p.optctl().props.role, 'checkbox', '多选控件 role=checkbox');
  assert.equal(String(p.reason().children), rig.en['ask.needAnswerMulti'], '原因行＝ask.needAnswerMulti');
  // options 缺席腿与 [] 同判（不抛 TypeError）。
  const absent = { batchId: 'b2', questionId: 'q3', sessionId: 's1', question: '题 q3', multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' };
  await rig.pollOnly();
  await rig.resolve(deliveredFrame([q1, multi, absent]));
  assert.doesNotThrow(() => rig.renderItem(rig.itemEl('q3').props), 'options 缺席不抛');
  rig.renderItem(rig.itemEl('q3').props);
  assert.ok(p.textarea() !== undefined, 'options 缺席：同样直显输入框');
  rig.model.dispose();
});

test('J78b：展开不选中——焦点/渲染不选中；点击控件或输入非空白才选中；取消后输入框仍在、草稿不变', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.renderItem(rig.itemEl('q1').props);
  p.textarea().props.onFocus?.();
  assert.equal(p.optctl().props['aria-checked'], 'false', '仅聚焦不选中');
  assert.equal(p.custom().props['data-selected'], 'false', 'data-selected 仍 false');
  p.optctl().props.onClick();
  assert.equal(p.optctl().props['aria-checked'], 'true', '点击控件选中');
  p.optctl().props.onClick();
  assert.equal(p.optctl().props['aria-checked'], 'false', '再点取消选择');
  assert.ok(p.textarea() !== undefined, '取消选择后输入框仍在');
  assert.equal(p.textarea().props.value, '', '草稿不变');
  p.textarea().props.onChange({ target: { value: '  ' } });
  assert.equal(p.optctl().props['aria-checked'], 'false', '输入空白不选中');
  p.textarea().props.onChange({ target: { value: '有效' } });
  assert.equal(p.optctl().props['aria-checked'], 'true', '输入非空白选中');
  rig.model.dispose();
});

test('J78c：有预设维持收起——两预设题首帧无 textarea；点开、取消、清草稿后收回（设计 §7.1 对照腿）', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }, { label: 'b' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.renderItem(rig.itemEl('q1').props);
  assert.equal(p.textarea(), undefined, '有预设且未选中/无草稿：收起');
  p.optctl().props.onClick();
  assert.ok(p.textarea() !== undefined, '选中后展开');
  p.optctl().props.onClick();
  assert.equal(p.textarea(), undefined, '取消且无草稿：收回');
  rig.model.dispose();
});

test('J78d：无预设草稿往返——键入草稿写记录；重挂后输入框仍在、文本与选中位按记录恢复', async () => {
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  const q1 = rig.it('b1', 'q1', 's1', 90_000);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const p = itemParts(rig);
  rig.renderItem(rig.itemEl('q1').props);
  p.textarea().props.onChange({ target: { value: '草稿内容' } });
  await rig.flush();
  const rec = askRecord(storage);
  assert.equal(rec.drafts[pendingKey('s1', 'b1', 'q1')]?.draft, '草稿内容', '记录写回草稿');
  const next = await rig.remount();
  next.renderPanel('s1');
  await next.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1] } });
  const np = itemParts(next);
  next.renderItem(next.itemEl('q1').props);
  assert.ok(np.textarea() !== undefined, '重挂后输入框在场');
  assert.equal(np.textarea().props.value, '草稿内容', '草稿回填');
  assert.equal(np.custom().props['data-selected'], 'true', '选中位按记录恢复');
  next.model.dispose();
});

// ───────────────────────────────────────────────────────────────────────────
// 发现读取（ASK-SESSION-DISCOVERY-022，设计 ask-discovery-022 §4.1／§4.3／§4.6；J79 系列）
//
// 从未打开过的会话有在等题时，宿主会话列表要能显示「待回答」。载体只随该会话自己
// 的会话域读取发布，所以客户端每个轮询周期先发只回计数的 `async-tools-ask/discover`，
// 把有在等题或未送达名单的会话并入观察集。「修前红」在候选 22005c4 上运行即失败；
// 「守卫」按变异腿跑一次失败证明判别力。装置 `makeAskPanelRig({ discover: true })`。
// ───────────────────────────────────────────────────────────────────────────

const discoverFrame = (sessions) => ({ ok: true, value: { serverNow: 5000, sessions } });
const discovered = (sessionId, waiting = 1, lost = 0) => ({ sessionId, waiting, lost });
const carrierKey = (sessionId) => 'dsh-async-tools-ask:' + sessionId;
/** 会话当前已发布未撤下的载体数。 */
const liveCarriers = (rig, sessionId) => rig.published.filter((entry) => entry.interaction.key === carrierKey(sessionId)).length
  - rig.withdrawn.filter((entry) => entry.interaction.key === carrierKey(sessionId)).length;
const publishCount = (rig, sessionId) => rig.published.filter((entry) => entry.interaction.key === carrierKey(sessionId)).length;
/** 自 from 起的会话域读取涉及哪些会话（观察集的直接证据）。 */
const watchedSince = (rig, from) => new Set(rig.stateSubmissions.slice(from).map((submission) => submission.sessionId));
const itemSessionIds = (snapshot) => [...new Set(snapshot.items.map((it) => it.sessionId))].sort();
/** 临时接管 console.error：把每次调用的参数交给 lines，退出还原。 */
async function captureErrors(fn) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => { lines.push(args); };
  try {
    return await fn(lines);
  } finally {
    console.error = original;
  }
}

hostTest('J79a：发现读取逐会话过滤——判可见替身对 B 返回 false 时只列 A；条目只有会话与两个计数，不含题干、选项、题号、批号', async () => {
  const agentA = fakeAgent('s-alpha');
  const agentB = fakeAgent('s-beta');
  const { registry } = makeRegistry();
  registry.take(makeRequest(agentA, [Q('q1')]), agentA);
  registry.take(makeRequest(agentB, [Q('q2')]), agentB);
  const asked = [];
  const listed = registry.discoverItems((sessionId) => { asked.push(sessionId); return sessionId !== 's-beta'; });
  assert.deepEqual(listed, [{ sessionId: 's-alpha', waiting: 1, lost: 0 }], '只有 A；waiting＝1、lost＝0');
  assert.deepEqual([...asked].sort(), ['s-alpha', 's-beta'], 'allows 逐会话调用（有在等题的会话各一次）');
  assert.deepEqual(Object.keys(listed[0]), ['sessionId', 'waiting', 'lost'], '条目恰三个字段');
  const wire = JSON.stringify(listed);
  for (const hidden of ['问题文本', '选项一', 'q1', 'q2', 'ask-1']) {
    assert.equal(wire.includes(hidden), false, `回执不含 ${hidden}`);
  }
  // 服务层：方法体内现读 remoteAccess，以 {kind:"session", id} 逐会话问 allows（与宿主
  // 会话列表 list／search 的资源形状相同）。
  const seen = [];
  const ctx = {
    reflect: { provide() {} },
    get: (name) => (name === 'remoteAccess'
      ? { allows: (resource) => { seen.push(resource); return resource.id !== 's-beta'; } }
      : undefined)
  };
  const receipt = await new AskTakeoverService(ctx, registry).discover({ action: 'discover' });
  assert.equal(receipt.serverNow, registry.now(), 'serverNow 取注册表时钟');
  assert.deepEqual(receipt.sessions, [{ sessionId: 's-alpha', waiting: 1, lost: 0 }], '服务回执按 allows 过滤');
  assert.deepEqual(seen, [{ kind: 'session', id: 's-alpha' }, { kind: 'session', id: 's-beta' }], '资源形状＝{kind:"session", id}');
  assert.deepEqual(registry.discoverItems(() => false), [], '全部无权即空列表');
  assert.throws(() => registry.discoverItems(), TypeError, '无判可见函数不默认放行');
});

hostTest('J79b：列入口径——在窗批次只数 open 题计 waiting、到期批次不计、结清出列不计、lost 按会话计数；按 sessionId 排序', async () => {
  const expired = fakeAgent('s-expired');
  const live = fakeAgent('s-live');
  const done = fakeAgent('s-done');
  const { registry, timer } = makeRegistry();
  const service = new AskTakeoverService({ reflect: { provide() {} } }, registry);
  // 已到期仍开放：到期后不计入 waiting，会话不列。
  registry.take(makeRequest(expired, [Q('q3')]), expired);
  timer.fire(0);
  assert.equal(registry.stateItems('s-expired').items[0]?.phase, 'expired', '前置：批次已到期');
  // 在窗：两题答一题，waiting 只数仍 open 的一题。
  registry.take(makeRequest(live, [Q('q1'), Q('q2')]), live);
  const liveBatch = registry.stateItems('s-live').items[0].batchId;
  assert.deepEqual(await service.answer(envelope('answer', 's-live', registry, { batchId: liveBatch, questionId: 'q1', selected: [0] })),
    { outcome: 'delivered' }, '前置：s-live 窗口内答一题');
  // 已结清出列：唯一一题答完，批次离开注册表。
  registry.take(makeRequest(done, [Q('q4')]), done);
  const doneBatch = registry.stateItems('s-done').items[0].batchId;
  await service.answer(envelope('answer', 's-done', registry, { batchId: doneBatch, questionId: 'q4', selected: [0] }));
  await Promise.resolve();
  assert.equal(registry.stateItems('s-done').items.length, 0, '前置：s-done 的批次已结清出列');
  // lost 名单：按会话计数，没有在等题的会话也列。
  registry.lost.push(
    { batchId: 'ask-9-a', questionId: 'q9', question: 'x', sessionId: 's-lost' },
    { batchId: 'ask-9-b', questionId: 'q10', question: 'x', sessionId: 's-lost' },
    { batchId: 'ask-9-c', questionId: 'q11', question: 'x', sessionId: 's-live' },
  );
  assert.deepEqual(registry.discoverItems(() => true), [
    { sessionId: 's-live', waiting: 1, lost: 1 },
    { sessionId: 's-lost', waiting: 0, lost: 2 },
  ], '只有到期未答题的会话不列；waiting 不计到期批次；lost 按会话计数；按 sessionId 排序');
});

hostTest('J79c：发现 envelope——{action:"discover"} 放行；非对象、action 不符、带 sessionId 或 operationId 等其余字段、action 只在原型链上，一律 bad-envelope 且零副作用；原型标记不带资源', async () => {
  const { registry } = makeRegistry();
  const agent = fakeAgent('s-env');
  registry.take(makeRequest(agent, [Q('q1')]), agent);
  let traversed = 0;
  const original = registry.discoverItems;
  registry.discoverItems = function (allowed) { traversed += 1; return original.call(this, allowed); };
  const service = new AskTakeoverService({ reflect: { provide() {} }, get: () => ({ allows: () => true }) }, registry);
  const receipt = await service.discover({ action: 'discover' });
  assert.deepEqual(itemSessionIds({ items: receipt.sessions }), ['s-env'], '只有 action：放行');
  assert.equal(traversed, 1, '放行的一次遍历注册表');
  const bad = [
    null, undefined, 'discover', 42, [], {}, { action: 'state' }, { action: 'discover', sessionId: 's-env' },
    { action: 'discover', operationId: 'op.1.2.3' }, { action: 'discover', generation: 'g1' },
    Object.assign(Object.create({ action: 'discover' }), { extra: 1 }),
    Object.create({ action: 'discover' }),
  ];
  for (const [index, submission] of bad.entries()) {
    await assert.rejects(() => service.discover(submission),
      (error) => error.code === 'async-tools/bad-envelope', `载荷 ${index}：bad-envelope`);
  }
  assert.equal(traversed, 1, '拒绝零副作用：没有再遍历注册表（含 action 只在原型链上的载荷）');
  // 原型标记：discover 是不带资源的直调端点；四方法仍声明会话资源 reader。
  const { remoteMethods } = await import('@deepseek-ai/dsh-typert-protocol');
  const markers = Object.fromEntries(remoteMethods(service).map((marker) => [marker.method, marker]));
  assert.equal(markers.discover?.invocation?.kind, 'direct', 'discover 直调');
  assert.equal(markers.discover?.resources, undefined, 'discover 不声明资源（逐会话授权在方法体内）');
  for (const name of ['state', 'answer', 'ignore', 'extend']) {
    assert.ok(markers[name]?.resources !== undefined, `${name} 仍声明会话资源 reader`);
  }
});

const discoverHostTest = await hostTestFor('@deepseek-ai/cordis', '@deepseek-ai/dsh-api-remote-access');

/** 与网关取调用接收者的做法相同（`dsh-api-gateway/src/index.ts:854–860`）：以带本次
 *  invocation 的上下文 `extend` 后取服务，再 `Reflect.get`／`Reflect.apply`。 */
const callAsGateway = (ctx, methodName, invocation, args) => {
  const receiver = ctx.extend({ invocation }).get('asyncToolsAsk');
  return Reflect.apply(Reflect.get(receiver, methodName), receiver, args);
};
const viewerCall = {
  peer: { principal: { kind: 'j79-viewer', id: 'p1' } },
  request: { namespace: 'async-tools-ask', method: 'discover' },
};
const ownerCall = { peer: { principal: { kind: 'owner' } }, request: viewerCall.request };
const sessionIdsOf = (receipt) => receipt.sessions.map((entry) => entry.sessionId);

discoverHostTest('J79d：过滤读取携带调用身份——真实 Context＋真实 RemoteAccessService：受限主体只得到有绑定的会话；读取改成调用之外捕获的代理或原始实例后无绑定的会话也被列出（两条对照腿）；owner 全部列出（设计 §4.1／§4.2，守卫）', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { RemoteAccessService } = await import('@deepseek-ai/dsh-api-remote-access');
  const agentA = fakeAgent('s-alpha');
  const agentB = fakeAgent('s-beta');
  const { registry } = makeRegistry();
  registry.take(makeRequest(agentA, [Q('qa')]), agentA);
  registry.take(makeRequest(agentB, [Q('qb')]), agentB);
  const ctx = new Context();
  const access = new RemoteAccessService(ctx);
  access.registerPolicy('j79-viewer', {
    bindings() {
      return [
        { role: { name: 'j79-visible-session', resource: 'session', actions: ['async-tools-ask/discover'] }, resource: { kind: 'session', id: 's-alpha' } },
        { role: { name: 'j79-global', resource: 'global', actions: ['async-tools-ask/discover'] }, resource: { kind: 'global' } },
      ];
    },
  });
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  new AskTakeoverService(ctx, registry);
  // 调用之外持有的两种引用：绑定在捕获时上下文上的服务代理、原始实例。
  const closureCaptured = ctx.get('remoteAccess');
  const rawInstance = access;
  assert.deepEqual(sessionIdsOf(await callAsGateway(ctx, 'discover', viewerCall, [{ action: 'discover' }])), ['s-alpha'],
    '正向腿：受限主体只得到有绑定的会话');
  assert.deepEqual(sessionIdsOf(await callAsGateway(ctx, 'discover', ownerCall, [{ action: 'discover' }])), ['s-alpha', 's-beta'],
    'owner 腿：全部列出');
  /** 对照腿装置：接收者照网关做法取（带调用身份），只把这个上下文上的 `get` 换成
   *  返回「调用之外持有的引用」。返回的是不带 tracker 的普通适配器——cordis 会把经
   *  上下文取出的可追踪值重新绑定到当前访问者，直接返回代理模拟不出「调用之外调用」。 */
  const callWithCaptured = (reference) => {
    const receiverContext = ctx.extend({ invocation: viewerCall });
    const receiver = receiverContext.get('asyncToolsAsk');
    Object.defineProperty(receiverContext, 'get', {
      value: (name) => (name === 'remoteAccess'
        ? { allows: (resource) => reference.allows(resource) }
        : ctx.get(name)),
    });
    return Reflect.apply(Reflect.get(receiver, 'discover'), receiver, [{ action: 'discover' }]);
  };
  assert.deepEqual(sessionIdsOf(await callWithCaptured(closureCaptured)), ['s-alpha', 's-beta'],
    '对照腿一：调用之外捕获的代理读不到调用身份，allows 退化为全放行——无绑定的会话被列出');
  assert.deepEqual(sessionIdsOf(await callWithCaptured(rawInstance)), ['s-alpha', 's-beta'],
    '对照腿二：原始实例同样读不到调用身份——无绑定的会话被列出');
  // 对照腿确实带着调用身份到达方法体：把读取改回现读，同一接收者路径仍按会话过滤。
  assert.deepEqual(sessionIdsOf(await callAsGateway(ctx, 'discover', viewerCall, [{ action: 'discover' }])), ['s-alpha'],
    '复验：现读路径不受对照腿影响');
});

test('J79e：冷发现——只挂载 A 的面板、B 有在窗题：两个周期内 B 的「待回答」载体发布，A 无题不发布', async () => {
  const rig = await makeAskPanelRig({ discover: true });
  try {
    rig.renderPanel('s-a');
    await rig.flush();
    const qb = rig.it('b-b1', 'q1', 's-b', 90_000, [{ label: 'x' }]);
    assert.deepEqual(rig.discoverLog, [{ action: 'discover' }, { action: 'discover' }],
      '构造首查与面板登记各发一次发现读取，载荷只有 {action:"discover"}');
    assert.equal(rig.stateSubmissions.length, 1, '面板登记后会话域读取只针对 A');
    await rig.resolveFor('s-a', askFrame([]));
    // 周期 1：发现帧列出 B。
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    assert.equal(rig.published.length, 0, '发现帧本身不发布载体');
    // 周期 2：B 进入观察集，会话域帧落账后发布。
    await rig.pollOnly();
    assert.deepEqual(watchedSince(rig, 1), new Set(['s-a', 's-b']), '自下一周期起读取 B');
    await settleReads(rig, { 's-a': askFrame([]), 's-b': askFrame([qb]) });
    assert.deepEqual(rig.published.map((entry) => ({
      key: entry.interaction.key, kind: entry.interaction.kind, sessionId: entry.interaction.sessionId,
    })), [{ key: 'dsh-async-tools-ask:s-b', kind: 'question', sessionId: 's-b' }], 'B 的待回答载体已发布，A 无题不发布');
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
  } finally {
    rig.model.dispose();
  }
});

test('J79f：发现帧不写分册——readBySession[B] 直到 B 的会话域帧落账才出现，载体也只在那时发布（设计 §4.3，守卫）', async () => {
  const rig = await makeAskPanelRig({ discover: true });
  try {
    rig.renderPanel('s-a');
    await rig.flush();
    await rig.resolveFor('s-a', askFrame([]));
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    assert.equal(rig.model.store.getSnapshot().readBySession['s-b'], undefined, '发现帧落账后仍没有 B 的分册');
    assert.equal(rig.published.length, 0, '发现帧不发布载体');
    await rig.pollOnly();
    assert.equal(rig.model.store.getSnapshot().readBySession['s-b'], undefined, 'B 的读取在途：到齐前不写');
    await settleReads(rig, { 's-a': askFrame([]), 's-b': askFrame([rig.it('b-b1', 'q1', 's-b', 90_000)]) });
    const read = rig.model.store.getSnapshot().readBySession['s-b'];
    assert.equal(read?.serverNow, 5000, '会话域帧落账后才立分册');
    assert.equal(typeof read?.fetchedAt, 'number', '分册带取回时刻');
    assert.equal(rig.published.length, 1, '载体随会话域帧发布');
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
  } finally {
    rig.model.dispose();
  }
});

test('J79g：发现路径不抢焦点、不展开、不导航——发现并入 B 并后台读到题前后，A 的收起状态、面板 aria-expanded、播报、输入草稿、togglePanel 调用与替身 document.activeElement 都不变（设计 §2／§4.3，守卫）', async () => {
  const rig = await makeAskPanelRig({ discover: true });
  try {
    const qa = rig.it('b-a1', 'q1', 's-a', 90_000, [{ label: 'a' }, { label: 'b' }]);
    const qb = rig.it('b-b1', 'q1', 's-b', 90_000);
    rig.renderPanel('s-a');
    await rig.flush();
    await rig.resolveFor('s-a', askFrame([qa]));
    await rig.resolveDiscover(discoverFrame([]));
    await rig.withDocument(async (doc) => {
      rig.renderItem(rig.itemEl('q1', 's-a').props);
      rig.model.actions.noteDraft(qa, { selected: [0], custom: false, draft: '还在输入' });
      assert.equal(rig.model.actions.draftOf(qa)?.draft, '还在输入', '前置：草稿已登记');
      // 用户停在 A：收起面板，焦点在输入框。
      rig.model.actions.togglePanel('s-a', true);
      const composer = rig.focusable('composer-a');
      doc.activeElement = composer;
      const toggleCalls = [];
      const originalToggle = rig.model.actions.togglePanel;
      rig.model.actions.togglePanel = (...args) => { toggleCalls.push(args); return originalToggle(...args); };
      const announceBefore = rig.model.store.getSnapshot().announceBySession['s-a'];
      // 发现并入 B，B 后台读到题，再到一题。
      await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
      await pollMixed(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb]) });
      await rig.resolveDiscover(discoverFrame([discovered('s-b', 2)]));
      await pollMixed(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb, rig.it('b-b2', 'q2', 's-b', 90_000)]) });
      const live = rig.model.store.getSnapshot();
      assert.equal(liveCarriers(rig, 's-b'), 1, '前置成立：B 的题经发现读到并发布载体');
      assert.equal(live.panelCollapsedBySession['s-a'], true, 'A 仍收起（发现路径不清收起集合）');
      assert.equal(rig.findByClass(rig.renderPanel('s-a'), 'ats-ask-title').props['aria-expanded'], 'false',
        '面板标题 aria-expanded 仍为假（没有自动展开）');
      assert.deepEqual(toggleCalls, [], 'togglePanel 未被调用');
      assert.equal(live.announceBySession['s-a'], announceBefore, 'A 的播报引用不变');
      assert.equal(rig.model.actions.draftOf(qa)?.draft, '还在输入', '输入草稿不变');
      assert.equal(doc.activeElement, composer, '替身 document.activeElement 不变');
      assert.deepEqual(rig.focusLog, [], '没有任何 focus() 调用');
    });
  } finally {
    rig.model.dispose();
  }
});

test('J79h：播报只对挂载过面板的会话结算——B 被发现并后台读到题不生成播报；进入 B 后下一周期播报一次且不重复；挂载过面板的 A 后台新到题照现状播报（设计 §4.3，守卫）', async () => {
  const rig = await makeAskPanelRig({ discover: true });
  try {
    const qa = rig.it('b-a1', 'q1', 's-a', 90_000);
    const qb = rig.it('b-b1', 'q1', 's-b', 90_000);
    const qb2 = rig.it('b-b2', 'q2', 's-b', 90_000);
    rig.renderPanel('s-a');
    await rig.flush();
    await rig.resolveFor('s-a', askFrame([qa]));
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    const announceA = rig.model.store.getSnapshot().announceBySession['s-a'];
    assert.equal(announceA?.text, rig.en['ask.announceOne'], '前置：A 的首查播报在场');
    // B 后台读到题，再到一题：不播报。
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    await pollMixed(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb]) });
    assert.equal(rig.model.store.getSnapshot().announceBySession['s-b'], undefined, 'B 未挂载面板：不生成播报');
    await rig.resolveDiscover(discoverFrame([discovered('s-b', 2)]));
    await pollMixed(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb, qb2]) });
    const background = rig.model.store.getSnapshot();
    assert.equal(background.announceBySession['s-b'], undefined, 'B 后台新到题：仍不播报');
    assert.equal(background.announceBySession['s-a'], announceA, 'A 的播报引用不变（A 没有新题）');
    // 进入 B：面板挂载，下一周期按首查口径播报当时全部待答题。
    rig.renderPanel('s-b');
    await rig.flush();
    await rig.resolveDiscover(discoverFrame([discovered('s-b', 2)]));
    await pollMixed(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb, qb2]) });
    const entered = rig.model.store.getSnapshot().announceBySession['s-b'];
    assert.equal(entered?.text, rig.en['ask.announce'].replace('{题数}', '2'), '进入 B：播报全部 2 题一次');
    await rig.resolveDiscover(discoverFrame([discovered('s-b', 2)]));
    await pollMixed(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb, qb2]) });
    assert.equal(rig.model.store.getSnapshot().announceBySession['s-b'], entered, '再次读取：播报引用不变（不重复）');
    // 挂载过面板的 A（面板已不再渲染）后台新到题：照现状结算。
    const qa2 = rig.it('b-a2', 'q2', 's-a', 90_000);
    await rig.resolveDiscover(discoverFrame([discovered('s-b', 2)]));
    await pollMixed(rig, { 's-a': askFrame([qa, qa2]), 's-b': askFrame([qb, qb2]) });
    assert.equal(rig.model.store.getSnapshot().announceBySession['s-a']?.text, rig.en['ask.announceOne'],
      '挂载过面板的 A 后台新到题：照现状播报');
  } finally {
    rig.model.dispose();
  }
});

test('J79i：在途登记跨会话核对——页签记录含未打开会话 B 的 pending、只挂载 A：第一周期即发 B 的 state 并携原 operationId，没有第二条动作请求；accepted 回执清 B 的在途', async () => {
  const storage = new Map();
  seedAskState(storage, { pending: { opB: {
    action: 'answer', sessionId: 's-b', batchId: 'b-b1', questionId: 'q1', question: '题一', at: Date.now(), generation: 'g1'
  } } });
  const rig = await makeAskPanelRig({ storage });
  try {
    rig.renderPanel('s-a');
    await rig.flush();
    // 构造首查的观察集里只有 B（来自页签记录）：第一条会话域读取就是 B 的核对。
    assert.deepEqual(rig.stateSubmissions.slice(0, 2).map((submission) => submission.sessionId), ['s-b', 's-b'],
      '首查与面板登记的补读都以 B 为对象');
    assert.ok(rig.stateSubmissions.every((submission) => submission.action === 'state'), '只有 state 请求');
    assert.equal(rig.stateSubmissions[0]?.operationId, 'opB', 'B 的 state 请求携带原 operationId');
    assert.equal(rig.stateSubmissions.some((submission) => submission.sessionId === 's-a' && submission.operationId !== undefined), false,
      'A 没有在途登记：读取不带 operationId');
    assert.deepEqual(rig.actionLog, { answer: [], ignore: [], extend: [] }, '没有第二条动作请求');
    const qb = rig.it('b-b1', 'q1', 's-b', 90_000);
    await settleReads(rig, {
      's-a': askFrame([]),
      's-b': { ok: true, value: { serverNow: 5000, items: [qb], receipt: { state: 'accepted', receipt: { outcome: 'delivered' } } } },
    });
    const live = rig.model.store.getSnapshot();
    assert.equal(live.pendingByQuestion[pendingKey('s-b', 'b-b1', 'q1')]?.settled, true,
      'accepted：B 的在途落账（题离场前保持锁定）');
    assert.equal(live.askConfirmations.some((entry) => entry.operationId === 'opB'), true, '出确认行');
    assert.equal(askRecord(storage).pending.opB, undefined, '页签记录同步');
    assert.equal(live.items.some((it) => it.sessionId === 's-b'), true, 'B 的题经这次读取进入合并视图');
    assert.equal(rig.allByClass(rig.renderPanel('s-a'), 'ats-ask-note').length, 0, 'A 的面板不显示 B 的行');
    // B 的题离场后锁解除。
    await pollMixed(rig, { 's-a': askFrame([]), 's-b': askFrame([]) });
    assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s-b', 'b-b1', 'q1')], undefined,
      'B 的题离场：锁解除');
  } finally {
    rig.model.dispose();
  }
});

test('J79j：代变化对未打开会话生效——记录含 B 的旧代 pending，B 的会话域帧带回新代 → 转未确认故障；故障行只在 B 的面板且不拼重试句', async () => {
  const storage = new Map();
  seedAskState(storage, { pending: { opB: {
    action: 'answer', sessionId: 's-b', batchId: 'b-b1', questionId: 'q1', question: '题一', at: Date.now(), generation: 'g1'
  } } });
  const rig = await makeAskPanelRig({ storage });
  try {
    rig.renderPanel('s-a');
    await rig.flush();
    const qb = rig.it('b-b1', 'q1', 's-b', 90_000);
    await settleReads(rig, { 's-a': askFrame([]), 's-b': { ...askFrame([qb]), value: { serverNow: 5000, items: [qb], generation: 'g2' } } });
    const live = rig.model.store.getSnapshot();
    assert.deepEqual(live.actionFaults, [{
      sessionId: 's-b', action: 'answer', batchId: 'b-b1', questionId: 'q1', kind: 'unconfirmed', operationId: 'opB',
      question: '题一'
    }], 'B 的旧代登记转未确认故障（换代收尾不保持锁定，带题干）');
    assert.equal(live.pendingByQuestion[pendingKey('s-b', 'b-b1', 'q1')], undefined, '在途清');
    assert.equal(askRecord(storage).faults[0]?.operationId, 'opB', '页签记录同步');
    assert.equal(rig.allByClass(rig.renderPanel('s-a'), 'ats-ask-failed').length, 0, 'A 的面板没有故障行');
    const row = rig.allByClass(rig.renderPanel('s-b'), 'ats-ask-failed')
      .find((node) => String(node.props.id ?? '').includes('answer'));
    assert.ok(row !== undefined, 'B 的面板有转档故障行');
    const text = String(row.children[0]);
    assert.ok(text.includes(rig.en['ask.callFailed']), '转档行＝无法确认句');
    assert.equal(text.includes(rig.en['ask.recordsSession']), false, '转档行不附原会话句');
    assert.equal(text.includes(rig.en['ask.retry.answer']), false, '转档行不拼重试句');
  } finally {
    rig.model.dispose();
  }
});

test('J79k：发现会话的移出——发现帧不再列出 B → 周期末 B 退出观察集、分册与读取状态删除、载体立即撤下；面板会话与在途登记会话不移出；发现失败帧不移出（设计 §4.3，守卫）', async () => {
  const storage = new Map();
  seedAskState(storage, { pending: { opR: { action: 'extend', sessionId: 's-r', at: Date.now(), generation: 'g1' } } });
  const rig = await makeAskPanelRig({ storage, discover: true });
  try {
    const qa = rig.it('b-a1', 'q1', 's-a', 90_000);
    const qb = rig.it('b-b1', 'q1', 's-b', 90_000);
    rig.renderPanel('s-a');
    await rig.flush();
    assert.deepEqual(watchedSince(rig, 0), new Set(['s-a', 's-r']), '前置：面板会话与在途登记会话都在观察集');
    // 周期 1：发现列出 B；周期 2：B 读到题，载体发布。
    await rig.resolveFor('s-a', askFrame([qa]));
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    await pollMixed(rig, { 's-a': askFrame([qa]), 's-r': askFrame([]), 's-b': askFrame([qb]) });
    assert.equal(liveCarriers(rig, 's-b'), 1, '前置：B 的载体已发布');
    assert.equal(rig.model.store.getSnapshot().readBySession['s-b']?.serverNow, 5000, '前置：B 有读取状态');
    // 周期 3：发现不再列出 B；B 的会话帧仍带回题（请求发出时题仍在等）。
    await rig.pollOnly();
    await rig.resolveDiscover(discoverFrame([]));
    await settleReads(rig, { 's-a': askFrame([qa]), 's-r': askFrame([]), 's-b': askFrame([qb]) });
    const retired = rig.model.store.getSnapshot();
    assert.deepEqual(itemSessionIds(retired), ['s-a'], 'B 的分册删除（合并视图只剩 A 的题）');
    assert.equal(retired.readBySession['s-b'], undefined, 'B 的读取状态删除');
    assert.equal(liveCarriers(rig, 's-b'), 0, 'B 的载体撤下');
    assert.equal([...rig.timerDelays.values()].some((ms) => ms === 1200), false,
      '撤下立即执行，没有延迟撤下定时器（B 的登记仍在途，显示定时器可以在途）');
    assert.equal(askRecord(storage).seen['s-b'], undefined, 'B 退出的已见集合随帧落盘');
    // 周期 4：观察集只剩面板会话与在途登记会话——发现帧为空也不移出它们。
    let mark = rig.stateSubmissions.length;
    await rig.pollOnly();
    await rig.resolveDiscover(discoverFrame([]));
    await settleReads(rig, { 's-a': askFrame([qa]), 's-r': askFrame([]) });
    assert.deepEqual(watchedSince(rig, mark), new Set(['s-a', 's-r']), 'B 退出观察集；面板会话与在途登记会话保留');
    assert.equal(rig.model.store.getSnapshot().pendingExtendBySession['s-r'], 'opR', '在途登记未被撤销');
    // B 再次被发现（下一周期的会话帧重新发布载体），随后改发失败帧：每一帧期间 B 都不移出、载体不撤。
    await rig.pollOnly();
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    await settleReads(rig, { 's-a': askFrame([qa]), 's-r': askFrame([]) });
    await rig.pollOnly();
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    await settleReads(rig, { 's-a': askFrame([qa]), 's-r': askFrame([]), 's-b': askFrame([qb]) });
    assert.equal(liveCarriers(rig, 's-b'), 1, '前置：B 重新发现后载体再发布');
    const failures = [
      { ok: false, error: { code: 'gateway/invocation-unavailable', message: 'service gone' } },
      { ok: false, error: { code: 'remote-access/denied', message: 'denied', details: { action: 'async-tools-ask/discover' } } },
      { ok: true, value: {} },
    ];
    for (const [index, frame] of failures.entries()) {
      mark = rig.stateSubmissions.length;
      await rig.pollOnly();
      await rig.resolveDiscover(frame);
      await settleReads(rig, { 's-a': askFrame([qa]), 's-r': askFrame([]), 's-b': askFrame([qb], 5000 + index + 1) });
      assert.equal(watchedSince(rig, mark).has('s-b'), true, `失败帧 ${index}：B 仍在观察集`);
      assert.equal(rig.model.store.getSnapshot().readBySession['s-b']?.serverNow, 5000 + index + 1, `失败帧 ${index}：B 的会话帧照常落账`);
      assert.equal(liveCarriers(rig, 's-b'), 1, `失败帧 ${index}：B 的载体不撤`);
    }
  } finally {
    rig.model.dispose();
  }
});

test('J79l：发现失败帧——拒绝、传输失败、授权服务缺席、形状不明都不写分册、不置 serviceGone、不挤占会话帧；方法缺席不发请求不记诊断；连续 3 次失败后第 4–10 个周期不发、第 11 个周期发 1 次，成功后恢复每周期（设计 §4.6，守卫）', async () => {
  const rig = await makeAskPanelRig({ discover: true });
  try {
    const qa = rig.it('b-a1', 'q1', 's-a', 90_000);
    const qb = rig.it('b-b1', 'q1', 's-b', 90_000);
    rig.renderPanel('s-a');
    await rig.flush();
    await rig.resolveFor('s-a', askFrame([qa]));
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    await pollMixed(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb]) });
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    assert.deepEqual(watchedSince(rig, 0), new Set(['s-a', 's-b']), '前置：A、B 都在观察集');
    const failures = [
      { ok: false, error: { code: 'gateway/invocation-unavailable', message: 'service gone' } },
      { ok: false, error: { code: 'remote-access/denied', message: 'denied', details: { action: 'async-tools-ask/discover' } } },
      { ok: false, error: { code: 'async-tools/discovery-unavailable', message: 'no remote access service' } },
      { ok: true, value: {} },
      { ok: true, value: { sessions: [{ sessionId: 's-c' }] } },
      { ok: true, value: { sessions: [{ sessionId: 's-c', waiting: 1, lost: -1 }] } },
      { ok: true, value: { sessions: [{ sessionId: '', waiting: 1, lost: 0 }] } },
      undefined,
    ];
    for (const [index, frame] of failures.entries()) {
      await captureErrors(async (lines) => {
        // 会话读取先挂起，发现失败帧先到，会话帧后到：会话帧照常落账。
        await rig.pollOnly();
        await rig.resolveDiscover(frame);
        await settleReads(rig, { 's-a': askFrame([qa], 5000 + index + 1), 's-b': askFrame([qb], 5000 + index + 1) });
        assert.equal(lines.length, 1, `失败帧 ${index}：恰一行诊断`);
        assert.equal(lines[0][0], '[dsh-async-tools] ask discover read failed', `失败帧 ${index}：诊断标签`);
      });
      const live = rig.model.store.getSnapshot();
      assert.equal(live.serviceGone, false, `失败帧 ${index}：不置 serviceGone`);
      assert.equal(live.readBySession['s-a']?.serverNow, 5000 + index + 1, `失败帧 ${index}：A 的会话帧照常落账`);
      assert.equal(live.readBySession['s-b']?.serverNow, 5000 + index + 1, `失败帧 ${index}：B 的会话帧照常落账`);
      assert.deepEqual(itemSessionIds(live), ['s-a', 's-b'], `失败帧 ${index}：分册不动（形状不明的 s-c 不并入）`);
      assert.equal(liveCarriers(rig, 's-b'), 1, `失败帧 ${index}：B 的载体不撤`);
      // 下一周期以成功帧收尾，失败不连续累计（退避另腿验证）。
      await rig.pollOnly();
      await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
      await settleReads(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb]) });
    }
    // 退避：自失败连败起，第 1–3 个周期各发一次，第 4–10 个周期不发，第 11 个周期发 1 次。
    const sent = [];
    for (let cycle = 1; cycle <= 12; cycle += 1) {
      const before = rig.discoverLog.length;
      await rig.pollOnly();
      sent.push(rig.discoverLog.length - before);
      await captureErrors(() => rig.resolveDiscover({ ok: false, error: { code: 'remote-access/denied', message: 'denied' } }));
      await settleReads(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb]) });
    }
    assert.deepEqual(sent, [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0], '连续 3 次失败后第 4–10 个周期不发请求，第 11 个周期发 1 次');
    assert.deepEqual(watchedSince(rig, rig.stateSubmissions.length - 2), new Set(['s-a', 's-b']), '退避期间 B 不移出');
    // 退避持续到第 21 个周期才再发；那一次改回成功帧 → 恢复每周期一次。
    const quiet = [];
    let recovered = false;
    for (let cycle = 13; cycle <= 22 && !recovered; cycle += 1) {
      const before = rig.discoverLog.length;
      await rig.pollOnly();
      quiet.push(rig.discoverLog.length - before);
      if (rig.discoverLog.length > before) {
        await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
        recovered = true;
      } else {
        await captureErrors(() => rig.resolveDiscover({ ok: false, error: { code: 'remote-access/denied', message: 'denied' } }));
      }
      await settleReads(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb]) });
    }
    assert.deepEqual(quiet, [0, 0, 0, 0, 0, 0, 0, 0, 1], '第 13–20 个周期仍不发，第 21 个周期发 1 次');
    const restored = [];
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const before = rig.discoverLog.length;
      await rig.pollOnly();
      restored.push(rig.discoverLog.length - before);
      await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
      await settleReads(rig, { 's-a': askFrame([qa]), 's-b': askFrame([qb]) });
    }
    assert.deepEqual(restored, [1, 1, 1], '成功后恢复每周期一次');
  } finally {
    rig.model.dispose();
  }
  // 兼容腿：命名空间代理没有 discover 方法（旧描述符表或替身）——不发请求、不抛、不记诊断。
  const legacy = await makeAskPanelRig();
  try {
    await captureErrors(async (lines) => {
      legacy.renderPanel('s1');
      await legacy.flush();
      await settleReads(legacy, { s1: askFrame([]) });
      for (let cycle = 0; cycle < 3; cycle += 1) await pollMixed(legacy, { s1: askFrame([]) });
      assert.deepEqual(lines, [], '方法缺席：没有任何诊断');
    });
    assert.equal(legacy.stateSubmissions.length, 4, '会话域读取照常');
  } finally {
    legacy.model.dispose();
  }
});

test('J79m：观察集为空仍发发现读取——未挂载任何面板时 discover 请求发出、会话域读取为零；发现帧带入的首个会话下一周期被读取', async () => {
  const rig = await makeAskPanelRig({ discover: true });
  try {
    assert.deepEqual(rig.discoverLog, [{ action: 'discover' }], '构造首查即发一次发现读取');
    assert.equal(rig.stateSubmissions.length, 0, '观察集为空：会话域读取为零');
    assert.equal(rig.model.store.getSnapshot().takeoverConfirmed, false, '没有会话帧：不算已确认接管');
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
    await rig.pollOnly();
    assert.deepEqual(watchedSince(rig, 0), new Set(['s-b']), 'B 进入观察集：下一周期读取 B');
    assert.equal(rig.model.store.getSnapshot().takeoverConfirmed, false, '会话帧到齐前仍不算已确认接管');
    await settleReads(rig, { 's-b': askFrame([rig.it('b-b1', 'q1', 's-b', 90_000)]) });
    assert.equal(rig.model.store.getSnapshot().takeoverConfirmed, true, 'B 的会话帧落账：确认接管');
    assert.equal(liveCarriers(rig, 's-b'), 1, 'B 的载体发布');
    await rig.resolveDiscover(discoverFrame([discovered('s-b')]));
  } finally {
    rig.model.dispose();
  }
});

test('J79n：中间态——同一周期的发现回执（不含 X）先于 X 的会话帧到达：X 的帧照常落账，周期末 X 退出观察集、无分册、无载体，撤下后不再发布；发现失败的那一周期不移出；发现回执晚于会话帧的周期顺延到下一周期末（设计 §4.3／§4.5，守卫）', async () => {
  const rig = await makeAskPanelRig({ discover: true });
  try {
    const qa = rig.it('b-a1', 'q1', 's-a', 90_000);
    const qx = rig.it('b-x1', 'q1', 's-x', 90_000);
    rig.renderPanel('s-a');
    await rig.flush();
    await rig.resolveFor('s-a', askFrame([qa]));
    await rig.resolveDiscover(discoverFrame([discovered('s-x')]));
    await rig.resolveDiscover(discoverFrame([discovered('s-x')]));
    await pollMixed(rig, { 's-a': askFrame([qa]), 's-x': askFrame([qx]) });
    assert.equal(liveCarriers(rig, 's-x'), 1, '前置：X 的载体已发布');

    // 腿一：发现回执先到、X 的会话帧后到（请求发出时 X 仍有在等题）。
    await rig.pollOnly();
    await rig.resolveDiscoverFirst(discoverFrame([]));
    assert.equal(liveCarriers(rig, 's-x'), 1, '发现帧落账时 X 的载体仍在（没有先撤的中间态）');
    assert.equal(rig.model.store.getSnapshot().items.some((it) => it.sessionId === 's-x'), true, '发现帧落账时分册未动');
    await settleReads(rig, { 's-a': askFrame([qa]), 's-x': askFrame([qx]) });
    assert.deepEqual(itemSessionIds(rig.model.store.getSnapshot()), ['s-a'], '周期末：X 无分册');
    assert.equal(liveCarriers(rig, 's-x'), 0, '周期末：X 的载体撤下');
    assert.equal(rig.pendingTimers.size, 0, '立即撤下');
    assert.equal(publishCount(rig, 's-x'), 1, '撤下之后没有再发布');
    let mark = rig.stateSubmissions.length;
    await rig.pollOnly();
    await rig.resolveDiscover(discoverFrame([]));
    await settleReads(rig, { 's-a': askFrame([qa]) });
    assert.deepEqual(watchedSince(rig, mark), new Set(['s-a']), 'X 退出观察集');

    // 腿二：X 被重新发现；随后一个周期的发现读取失败——这一周期不移出。
    await rig.pollOnly();
    await rig.resolveDiscover(discoverFrame([discovered('s-x')]));
    await settleReads(rig, { 's-a': askFrame([qa]) });
    await rig.pollOnly();
    await rig.resolveDiscover(discoverFrame([discovered('s-x')]));
    await settleReads(rig, { 's-a': askFrame([qa]), 's-x': askFrame([qx]) });
    assert.equal(liveCarriers(rig, 's-x'), 1, '前置：X 重新发现后载体再发布');
    await rig.pollOnly();
    await captureErrors((lines) => rig.resolveDiscoverFirst({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'gone' } })
      .then(() => assert.equal(lines.length, 1, '失败帧恰一行诊断')));
    await settleReads(rig, { 's-a': askFrame([qa]), 's-x': askFrame([qx]) });
    assert.deepEqual(itemSessionIds(rig.model.store.getSnapshot()), ['s-a', 's-x'], '发现失败的那一周期：X 不移出');
    assert.equal(liveCarriers(rig, 's-x'), 1, '载体不撤');

    // 腿三：发现回执晚于会话帧到达——本周期不移出，顺延到下一周期的帧落账之后。
    await rig.pollOnly();
    await settleReads(rig, { 's-a': askFrame([qa]), 's-x': askFrame([qx]) });
    await rig.resolveDiscover(discoverFrame([]));
    assert.equal(liveCarriers(rig, 's-x'), 1, '发现回执后到：本周期不移出');
    mark = rig.stateSubmissions.length;
    await rig.pollOnly();
    assert.equal(watchedSince(rig, mark).has('s-x'), true, 'X 仍在观察集（下一周期仍读取）');
    await rig.resolveDiscover(discoverFrame([]));
    await settleReads(rig, { 's-a': askFrame([qa]), 's-x': askFrame([qx]) });
    assert.equal(liveCarriers(rig, 's-x'), 0, '下一周期末：X 移出并撤下');
    assert.equal(publishCount(rig, 's-x'), 2, '第二段只发布过一次，撤下后没有再发布');
    mark = rig.stateSubmissions.length;
    await rig.pollOnly();
    await rig.resolveDiscover(discoverFrame([]));
    await settleReads(rig, { 's-a': askFrame([qa]) });
    assert.deepEqual(watchedSince(rig, mark), new Set(['s-a']), 'X 退出观察集');
  } finally {
    rig.model.dispose();
  }
});

discoverHostTest('J79o：授权服务缺席——真实 Context 不提供 remoteAccess 时 discover 拒绝 async-tools/discovery-unavailable，不遍历注册表，不返回会话（设计 §4.1）', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const agent = fakeAgent('s-alpha');
  const { registry } = makeRegistry();
  registry.take(makeRequest(agent, [Q('qa')]), agent);
  let traversed = 0;
  registry.discoverItems = () => { traversed += 1; return []; };
  const ctx = new Context();
  new AskTakeoverService(ctx, registry);
  await assert.rejects(
    () => callAsGateway(ctx, 'discover', ownerCall, [{ action: 'discover' }]),
    (error) => error.code === 'async-tools/discovery-unavailable',
    '服务缺席：明确拒绝 discovery-unavailable（不是空列表）');
  assert.equal(traversed, 0, '不遍历注册表');
});

// ═══════════════════════════════════════════════════════════════════════════
// 提交、不答与加时共用的反馈（ASK-ACTION-FEEDBACK-01，设计 §3 与 §5）。受控锚
// J80a–J80x。等待反馈的两个显示时点（399／7000 毫秒）与确认行停留（5000 毫秒）
// 是产品导出的常量；阶段只由登记入账时刻与当前时刻决定，用例直接回拨快照里在途
// 登记的 at 并放行显示定时器，不等真实时间。
// ═══════════════════════════════════════════════════════════════════════════

/** 按钮标签：没有等待图标时 children 就是标签；有图标时标签在 .ats-ask-label 里。 */
function buttonLabel(node) {
  const label = node.children.find((child) => typeof child === 'object' && child !== null
    && child.props?.className === 'ats-ask-label');
  return label === undefined
    ? node.children.filter((child) => typeof child === 'string').join('')
    : String(label.children);
}
/** 行里的文字部分（不含「知道了」按钮）。 */
const rowText = (row) => row.children.filter((child) => typeof child === 'string').join('');
/** 结果播报区（面板树里 AskAnnouncer 之后的 AskResultAnnouncer）当前文本；零宽空格不计。 */
function resultAnnounceOf(rig, sessionId = 's1') {
  const tree = rig.renderPanel(sessionId);
  const node = tree.children.find((child) => child?.type === rig.product.AskResultAnnouncer);
  assert.ok(node !== undefined, '面板树在新题播报区之后带结果播报区');
  const span = rig.react.render(() => rig.product.AskResultAnnouncer(node.props));
  assert.equal(span.type, 'span', '结果播报区是 span');
  assert.equal(span.props.role, 'status', '结果播报区 role=status');
  assert.equal(span.props['aria-live'], 'polite', '结果播报区礼貌档');
  assert.equal(span.props['aria-atomic'], 'true', '结果播报区整句播报');
  return String(span.children).replace(/\u200B/g, '');
}
/** 让一道题的在途登记一直等不到回执：替身扣住请求。`ready` 为真时不再自己发起
 *  读取（用例已先行发起并要亲自兑现那一帧）。 */
async function holdAction(rig, action = 'answer', frame = {}, ready = false) {
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  if (!ready) await rig.resolve({ ok: true, value: { serverNow: 5000, items: [q1], ...frame } });
  rig.plan(action, { hang: true });
  rig.renderItem(rig.itemEl('q1').props);
  const p = itemParts(rig);
  if (action === 'answer') p.pickFirst();
  (action === 'answer' ? p.submit() : p.skip()).props.onClick();
  await rig.flush();
  assert.equal(rig.actionLog[action].length, 1, '动作请求恰发出一次');
  return { key: pendingKey('s1', 'b1', 'q1'), opId: rig.actionLog[action][0].operationId, q1 };
}
/** 回拨在途登记的入账时刻（只改快照里的索引条目，不动模型时钟）并放行显示
 *  定时器——到点的一次通知让行派生与播报按回拨后的阶段重算。 */
async function backdate(rig, key, elapsed) {
  const entry = rig.model.store.getSnapshot().pendingByQuestion[key];
  assert.ok(entry !== undefined, '在途登记在场');
  entry.at = Date.now() - elapsed;
  await rig.fireAllTimers();
}
/** 回拨后重挂题卡并返回部位。 */
async function agedCard(rig, key, elapsed) {
  await backdate(rig, key, elapsed);
  rig.renderItem(rig.itemEl('q1').props);
  return itemParts(rig);
}
/** 面板 div 里的条目容器（标题行之后带 id 的 div）。 */
function panelBodyOf(panel) {
  return panel.children.find((child) => child?.type === 'div'
    && typeof child.props?.id === 'string' && child.props.id.startsWith('ats-ask-panel-'));
}
/** 面板级行：条目容器的直接子节点里带该类名的行。面板树里的题卡已只读展开，按类名
 *  整树找会把题卡里的行混进来——「面板级」的断言一律按父子关系走这里，不看整树。 */
function panelLevelRowsOf(rig, sessionId, className) {
  return panelBodyOf(rig.assertPanelWithAnnouncer(rig.renderPanel(sessionId), '面板')).children
    .filter((child) => child?.props?.className === className);
}
/** 目标节点相对面板根的子树路径（从面板起的子节点序号序列），找不到返回 null。
 *  迷你 React 没有排版：路径不变是「元素仍在同一父序列、前面没有插入／删除兄弟」
 *  的结构判据，也是矩形不变的必要前提；实际像素矩形只能由实页复测（J81a 节注）。 */
function pathInPanel(root, target) {
  const walk = (node, trail) => {
    if (node === target) return trail;
    const children = Array.isArray(node?.children) ? node.children
      : node?.props?.children !== undefined ? [node.props.children] : [];
    for (let i = 0; i < children.length; i += 1) {
      const hit = walk(children[i], trail.concat(i));
      if (hit !== null) return hit;
    }
    return null;
  };
  return walk(root, []);
}
/** 「无法确认……」＋「正在核对结果。」；题已离场的孤儿行在中间带「 · 题干」。 */
const hintText = (rig, action = 'answer', withQuestion = false) => rig.en[
  action === 'ignore' ? 'ask.ignoreFailed' : action === 'extend' ? 'ask.extendFailed' : 'ask.callFailed']
  + (withQuestion ? ' · 题 q1' : '') + ' ' + rig.en['ask.checking'];

test('J80a（ASK-ACTION-FEEDBACK-01）：可靠结果很快到达——往返期标签仍是「提交」「不答」，成功即出「回答已提交。」「已标记为不答。」，全程没有等待属性', async () => {
  // 反例：往返期把标签换成「正在提交…」「正在标记为不答…」一类的忙碌文案，成功后
  // 没有任何行。
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  const q2 = rig.it('b1', 'q2', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1, q2]));
  rig.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
  rig.renderItem(rig.itemEl('q1').props);
  let p = itemParts(rig);
  p.pickFirst();
  p.submit().props.onClick();
  assert.equal(buttonLabel(p.submit()), rig.en['ask.answer'], '往返期提交标签仍是「提交」');
  assert.equal(buttonLabel(p.skip()), rig.en['ask.ignore'], '往返期不答标签仍是「不答」');
  assert.equal(p.submit().props['data-waiting'], undefined, '点击后不足等待时点，没有等待属性');
  assert.equal(p.submit().props['aria-busy'], undefined, '没有 aria-busy');
  assert.equal(p.note(), undefined, '等待期没有行');
  await rig.flush();
  rig.renderItem(rig.itemEl('q1').props);
  p = itemParts(rig);
  assert.equal(buttonLabel(p.submit()), rig.en['ask.answer'], '成功后标签仍是「提交」');
  assert.equal(p.submit().props['aria-busy'], undefined, '成功后没有等待状态');
  assert.equal(p.submit().props['data-waiting'], undefined, '成功后没有等待属性');
  assert.equal(p.note()?.props['data-note-kind'], 'submitted', '确认行在场');
  assert.equal(String(p.note().children), rig.en['ask.submitted'], '确认行＝「回答已提交。」');
  assert.equal(resultAnnounceOf(rig), rig.en['ask.submitted'], '结果播报区读到确认句');
  rig.plan('ignore', { resolve: { ok: true, value: { outcome: 'delivered' } } });
  rig.renderItem(rig.itemEl('q2').props);
  p = itemParts(rig);
  p.skip().props.onClick();
  assert.equal(buttonLabel(p.skip()), rig.en['ask.ignore'], '往返期不答标签仍是「不答」');
  await rig.flush();
  rig.renderItem(rig.itemEl('q2').props);
  p = itemParts(rig);
  assert.equal(buttonLabel(p.skip()), rig.en['ask.ignore'], '成功后标签仍是「不答」');
  assert.equal(String(p.note().children), rig.en['ask.skipped'], '确认行＝「已标记为不答。」');
  assert.equal(resultAnnounceOf(rig), rig.en['ask.skipped'], '结果播报区读到确认句');
  rig.model.dispose();
});

test('J80b（ASK-ACTION-FEEDBACK-01）：两个显示时点——399 毫秒起按钮内出现等待图标，7000 毫秒起图标退场、出中性提示行；时点前一毫秒都还没有', async () => {
  // 假时钟在两个时点两侧各取一毫秒（398／399、6999／7000）：阶段比较符的方向错了
  // （提前或推迟一毫秒）在这里变红。反例：在途登记一出现就出行、按钮没有等待属性。
  // 等待时点取自本线实测（设计 4.3 的校准条）。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const { key, opId } = await holdAction(rig);
    assert.ok([...rig.timerDelays.values()].some((ms) => ms > 0 && ms <= rig.product.ASK_WAIT_ICON_MS),
      '等待图标时点由模型的显示定时器驱动');
    let p = await agedCard(rig, key, 398);
    assert.equal(rig.findByClass(p.submit(), 'ats-ask-wait'), undefined, '398 毫秒：没有等待图标');
    assert.equal(p.submit().props['data-waiting'], undefined, '398 毫秒：没有等待属性');
    assert.equal(p.note(), undefined, '398 毫秒：没有行');
    p = await agedCard(rig, key, 399);
    // 等待图标与等待属性只带在被点击的「提交」上（需求 5.7.7「辅助技术能识别当前
    // 动作及等待状态」）；被互斥锁住的「不答」只带锁定——J81b 钉住另一按钮不带。
    const waitingSubmit = p.submit();
    const lockedSkip = p.skip();
    assert.ok(rig.findByClass(waitingSubmit, 'ats-ask-wait') !== undefined, '399 毫秒：被点击的「提交」内有等待图标');
    assert.equal(waitingSubmit.props['data-waiting'], 'true', '399 毫秒：带等待属性');
    assert.equal(waitingSubmit.props['aria-busy'], 'true', '399 毫秒：aria-busy');
    assert.equal(waitingSubmit.props['data-pending'], opId, '等待属性绑定本操作编号');
    assert.equal(rig.findByClass(lockedSkip, 'ats-ask-wait'), undefined, '399 毫秒：被互斥锁住的「不答」内没有等待图标');
    assert.equal(lockedSkip.props['aria-disabled'], 'true', '399 毫秒：「不答」只是锁定');
    assert.equal(lockedSkip.props['data-pending'], undefined, '「不答」不带在途操作编号——在途的不是它的动作');
    assert.equal(buttonLabel(p.submit()), rig.en['ask.answer'], '等待期标签不变');
    assert.equal(buttonLabel(p.skip()), rig.en['ask.ignore'], '等待期标签不变');
    assert.equal(p.note(), undefined, '399 毫秒：仍没有提示行');
    p = await agedCard(rig, key, 6999);
    assert.ok(rig.findByClass(p.submit(), 'ats-ask-wait') !== undefined, '6999 毫秒：仍在等待');
    assert.equal(p.note(), undefined, '6999 毫秒：仍没有提示行');
    p = await agedCard(rig, key, 7000);
    assert.equal(p.note()?.props['data-note-kind'], 'checking', '7000 毫秒：提示行出现');
    assert.equal(String(p.note().children), hintText(rig), '提示行＝「无法确认……」＋「正在核对结果。」');
    assert.equal(p.note().props['data-op'], opId, '提示行带操作编号探针');
    assert.equal(p.note().props.role, 'status', '提示行是 status 区域');
    assert.equal(rig.findByClass(p.submit(), 'ats-ask-wait'), undefined, '提示出现：等待图标退场');
    assert.equal(p.submit().props['aria-busy'], undefined, '提示出现：aria-busy 撤掉');
    assert.equal(p.submit().props['data-waiting'], undefined, '提示出现：没有等待属性');
    assert.equal(p.submit().props['aria-disabled'], 'true', '锁仍在');
    assert.deepEqual(describedOf(p.submit()), [p.note().props.id], '提交按钮 aria-describedby 指向提示行');
    // 导出值供静态断言与校准探针读取：等待时点取本线实测值，另两个是试用值。
    assert.equal(rig.product.ASK_WAIT_ICON_MS, 399, '等待图标时点导出为 399 毫秒');
    assert.equal(rig.product.ASK_UNCONFIRMED_HINT_MS, 7000, '提示行时点导出为 7000 毫秒');
    assert.equal(rig.product.ASK_RESULT_NOTE_MS, 5000, '确认行停留导出为 5000 毫秒');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J80c（ASK-ACTION-FEEDBACK-01）：提示行文字——题下「无法确认是否已标记为不答。」＋「正在核对结果。」；题离场后同一行排到条目区末尾并带题干', async () => {
  // 反例：行立即出现，或写成不分动作的一句核对语。
  const rig = await makeAskPanelRig();
  const { key, opId } = await holdAction(rig, 'ignore');
  let p = await agedCard(rig, key, 8000);
  assert.equal(String(p.note().children), hintText(rig, 'ignore'), '不答的提示行按动作分句');
  assert.equal(p.note().props['data-note-kind'], 'checking');
  assert.equal(p.note().props['data-op'], opId);
  assert.equal(buttonLabel(p.skip()), rig.en['ask.ignore'], '标签不变');
  assert.equal(resultAnnounceOf(rig), hintText(rig, 'ignore'), '提示行出现时播报一次');
  // 题离场、收尾窗口过后：登记成为孤儿，行到条目区末尾并带题干；仍是同一操作的一行，
  // 等待进度不重演（不足提示时点的孤儿不成行，见 J80l）。
  await rig.pollAndResolve(deliveredFrame([]));
  await rig.fireAllTimers();
  const panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '孤儿在途已是提示阶段');
  const rows = rig.allByClass(panel, 'ats-ask-note');
  assert.equal(rows.length, 1, '恰一行');
  assert.equal(String(rows[0].children), hintText(rig, 'ignore', true), '孤儿行＝「无法确认……」＋题干＋「正在核对结果。」');
  assert.equal(rows[0].props['data-op'], opId);
  assert.equal(resultAnnounceOf(rig), hintText(rig, 'ignore', true), '文本变化时播报一次');
  rig.model.dispose();
});

test('J80d（ASK-ACTION-FEEDBACK-01）：等待进度随页签记录恢复——已过提示时点的登记一载入就显示提示行；收起再展开、换会话面板、同页签刷新都只前进不重演，也不补播', async () => {
  // 反例：恢复的登记不带阶段，行立即出现且文案不对。
  const storage = new Map();
  seedAskState(storage, {
    pending: {
      'op.restored': {
        action: 'answer', sessionId: 's1', batchId: 'b1', questionId: 'q1', question: '题 q1',
        at: Date.now() - 8000, generation: null
      }
    }
  });
  const q1Of = (rig) => rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  const check = (rig) => {
    rig.renderPanel('s1');
    rig.renderItem(rig.itemEl('q1').props);
    const p = itemParts(rig);
    p.pickFirst(); // 答案有效：原生禁用只可能来自在途锁本身
    assert.equal(String(p.note().children), hintText(rig), '载入即显示提示行（入账时刻随记录恢复）');
    assert.equal(p.note().props['data-op'], 'op.restored');
    assert.equal(p.submit().props['aria-disabled'], 'true', '按钮锁定');
    assert.equal(p.submit().props.disabled, false, '不用原生禁用');
    assert.equal(rig.findByClass(p.submit(), 'ats-ask-wait'), undefined, '已过提示时点，没有等待图标');
  };
  const rig = await makeAskPanelRig({ storage });
  await rig.resolve(deliveredFrame([q1Of(rig)]));
  check(rig);
  assert.equal(resultAnnounceOf(rig), '', '恢复的登记不补播');
  // 收起再展开：阶段只前进。
  rig.model.actions.togglePanel('s1', true);
  rig.model.actions.togglePanel('s1', false);
  check(rig);
  assert.equal(resultAnnounceOf(rig), '', '重开不重演');
  // 换会话面板再回来：另一会话面板不受影响。
  rig.renderPanel('s2');
  assert.equal(resultAnnounceOf(rig, 's2'), '', '另一会话面板没有本会话的结果播报');
  check(rig);
  // 同页签刷新：同一入账时刻，直接显示提示行。
  const again = await rig.remount();
  await again.resolve(deliveredFrame([q1Of(again)]));
  check(again);
  assert.equal(resultAnnounceOf(again), '', '刷新后不补播');
  rig.model.dispose();
  again.model.dispose();
});

test('J80e（ASK-ACTION-FEEDBACK-01）：假时钟越过 7000 毫秒只转提示行，不转档、不重发；转档仍只凭重查回执', async () => {
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const { key, opId } = await holdAction(rig);
    clock.advance(6 * 60 * 1000);
    const p = await agedCard(rig, key, 6 * 60 * 1000);
    assert.equal(String(p.note().children), hintText(rig), '远超 5 分钟仍是提示行');
    assert.equal(faultsOf(rig.model.store.getSnapshot(), 'answer', 'b1', 'q1').length, 0, '单纯计时不转档');
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    for (let round = 0; round < 3; round += 1) await rig.pollAndResolve(deliveredFrame([q1]));
    assert.ok(rig.model.store.getSnapshot().pendingByQuestion[key] !== undefined, '多轮读取不带回执：仍待核对');
    assert.equal(rig.actionLog.answer.length, 1, '不自动重发');
    // 重查回未确认：登记已过受理窗才转档。
    await recheck(rig, opId, { state: 'unconfirmed' }, [q1]);
    const snapshot = rig.model.store.getSnapshot();
    assert.equal(snapshot.pendingByQuestion[key], undefined, '转档后不在途');
    assert.deepEqual(faultsOf(snapshot, 'answer', 'b1', 'q1').map((fault) => fault.kind), ['unconfirmed']);
    rig.model.dispose();
  } finally {
    clock.restore();
  }
});

test('J80f（ASK-ACTION-FEEDBACK-01）：登记超过受理窗且重查仍未确认——转档后保持锁定；行只写「无法确认回答是否送达。」并带「知道了」，不附核对句、重试句；锁定随记录恢复，「知道了」解除', async () => {
  // 反例：转档即解锁，或行附上核对句、重试句。
  const clock = useFakeClock();
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  try {
    const { key, opId } = await holdAction(rig);
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    clock.advance(6 * 60 * 1000);
    await recheck(rig, opId, { state: 'unconfirmed' }, [q1]);
    const snapshot = rig.model.store.getSnapshot();
    assert.equal(snapshot.pendingByQuestion[key], undefined, '转档后不在途');
    assert.equal(faultsOf(snapshot, 'answer', 'b1', 'q1')[0]?.locked, true, '转档故障带锁定');
    assert.equal(snapshot.askLocks.byQuestion[key], opId, '锁定索引保留该题');
    const panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '转档后');
    const rows = rig.allByClass(panel, 'ats-ask-failed');
    assert.equal(rows.length, 1, '恰一行');
    assert.equal(rowText(rows[0]), rig.en['ask.callFailed'], '行只写「无法确认回答是否送达。」');
    assert.equal(rows[0].props['data-note-kind'], 'unconfirmed', '已停止核对的行');
    assert.equal(rows[0].props['data-op'], opId);
    assert.equal(rows[0].children[1]?.props.className, 'ats-ask-dismiss', '带「知道了」');
    const texts = rig.textsOf(panel);
    for (const part of [rig.en['ask.checking'], rig.en['ask.retry.answer']]) {
      assert.equal(texts.includes(part), false, `转档后的行不附：${part}`);
    }
    assert.equal(resultAnnounceOf(rig), rig.en['ask.callFailed'], '行文本变化时播报一次');
    rig.renderItem(rig.itemEl('q1').props);
    const p = itemParts(rig);
    assert.equal(p.submit().props.disabled, false, '不用原生禁用');
    assert.equal(p.submit().props['aria-disabled'], 'true', '转档后按钮仍锁定');
    assert.equal(p.submit().props['data-pending'], undefined, '已停止核对，不带在途操作编号');
    assert.equal(p.submit().props['data-locked'], 'stopped', '锁定以 data-locked=stopped 标注');
    assert.equal(p.submit().props['data-waiting'], undefined, '已停止核对，没有等待图标');
    assert.equal(p.submit().props['aria-busy'], undefined, '没有 aria-busy');
    assert.equal(buttonLabel(p.submit()), rig.en['ask.answer'], '标签不变');
    assert.deepEqual(String(p.submit().props['aria-describedby']).split(' '), [rows[0].props.id],
      '锁定时按钮经 aria-describedby 指向该行');
    p.submit().props.onClick();
    p.skip().props.onClick();
    assert.equal(rig.actionLog.answer.length, 1, '程序化再点：不二次提交');
    assert.equal(rig.actionLog.ignore.length, 0, '程序化点不答：不发出');
    assert.deepEqual(askRecord(storage).faults, [{
      sessionId: 's1', action: 'answer', batchId: 'b1', questionId: 'q1',
      kind: 'unconfirmed', operationId: opId, locked: true, question: '题 q1'
    }], '锁定与题干随未确认故障写回记录');
    // 同页签刷新：直接出行、仍锁定（假时钟下由用例驱动一次读取；面板挂载才会话入观察集）。
    const again = await rig.remount();
    again.renderPanel('s1');
    await again.pollAndResolve(deliveredFrame([q1]));
    assert.equal(again.model.store.getSnapshot().askLocks.byQuestion[key], opId, '刷新后锁定仍在');
    again.renderPanel('s1');
    again.renderItem(again.itemEl('q1').props);
    assert.equal(itemParts(again).submit().props['aria-disabled'], 'true', '刷新后按钮仍锁定');
    // 「知道了」解除。
    rows[0].children[1].props.onClick();
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(itemParts(rig).submit().props['aria-disabled'], undefined, '「知道了」后解锁');
    assert.equal(rig.model.store.getSnapshot().askLocks.byQuestion[key], undefined, '锁定索引清位');
    again.model.dispose();
    rig.model.dispose();
  } finally {
    clock.restore();
  }
});

test('J80g（ASK-ACTION-FEEDBACK-01，守卫）：回执吸收的现行保护——没有请求编号的帧带回执不吸收；状态串不认识按未确认保留在途', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  // 动作发出之前就发起的读取：这一帧没有请求编号，却带回执——登记之后到达也不吸收。
  rig.renderPanel('s1');
  await rig.resolve({ ok: true, value: { serverNow: 5000, items: [q1] } });
  await rig.pollOnly();
  const { key } = await holdAction(rig, 'answer', {}, true);
  await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1], receipt: { state: 'accepted' } } });
  assert.ok(rig.model.store.getSnapshot().pendingByQuestion[key] !== undefined, '没有请求编号的帧带回执不吸收');
  // 另一会话的读取没有请求编号，却带回执：不吸收。
  rig.renderPanel('s2');
  await rig.resolveFor('s2', { ok: true, value: { serverNow: 5000, items: [], receipt: { state: 'accepted' } } });
  assert.ok(rig.model.store.getSnapshot().pendingByQuestion[key] !== undefined, '别会话帧的回执不吸收');
  // 状态串不认识：按未确认，保留在途。
  await recheck(rig, rig.actionLog.answer[0].operationId, { state: 'eventually' }, [q1]);
  assert.ok(rig.model.store.getSnapshot().pendingByQuestion[key] !== undefined, '不认识的状态串不改变登记');
  assert.equal(rig.actionLog.answer.length, 1, '不重发');
  rig.model.dispose();
});

test('J80h（ASK-ACTION-FEEDBACK-01）：在途锁不用原生禁用——提示期间按钮仍可聚焦、焦点不动、程序化点击不重发；状态未核实照旧原生禁用', async () => {
  // 反例：在途登记驱动原生 disabled——键盘与读屏用户失去落点。
  const rig = await makeAskPanelRig();
  const { key } = await holdAction(rig);
  await rig.withDocument(async (doc) => {
    const holder = rig.focusable('holder');
    holder.focus();
    const p = await agedCard(rig, key, 8000);
    for (const button of [p.submit(), p.skip()]) {
      assert.equal(button.props.disabled, false, '在途：不用原生禁用');
      assert.equal(button.props['aria-disabled'], 'true', '在途：aria-disabled 上锁');
      assert.ok(p.focusables().includes(button), '在途：按钮仍在可聚焦序列里');
    }
    assert.match(p.note().props.id, /^ats-ask-p-b1\.q1$/, '提示行沿用题下在途行的 id');
    p.submit().props.onClick();
    p.skip().props.onClick();
    assert.equal(rig.actionLog.answer.length, 1, '程序化再点：不二次提交');
    assert.equal(rig.actionLog.ignore.length, 0, '程序化点不答：不发出');
    assert.equal(rig.focusLog.length, 1, '除前置的 focus() 外没有任何 focus() 调用');
    assert.equal(doc.activeElement, holder, '焦点不动');
    // 读取失败（状态未核实）：原生禁用照旧。
    await rig.pollAndResolve({ ok: false, error: { code: 'gateway/internal', message: 'boom' } });
    rig.renderItem(rig.itemEl('q1').props);
    const stale = itemParts(rig);
    assert.equal(stale.submit().props.disabled, true, '状态未核实：提交原生禁用');
    assert.equal(stale.skip().props.disabled, true, '状态未核实：不答原生禁用');
  });
  rig.model.dispose();
});

test('J80i（ASK-ACTION-FEEDBACK-01，守卫）：加时的可靠结果不出等待反馈——成功只补读、无行无播报；零批次与明确拒绝立即出行', async () => {
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  const panelTree = () => rig.renderPanel('s1');
  rig.plan('extend', { resolve: { ok: true, value: { extended: 1 } } });
  rig.model.actions.extendSession('s1', () => {});
  await rig.flush();
  assert.equal(rig.allByClass(panelTree(), 'ats-ask-note').length, 0, '加时成功：没有提示行');
  assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 0, '加时成功不出确认行');
  assert.equal(resultAnnounceOf(rig), '', '加时成功不播报');
  assert.equal(rig.findByClass(panelTree(), 'ats-ask-wait'), undefined, '加时成功后没有等待图标');
  rig.plan('extend', { resolve: { ok: true, value: { extended: 0 } } });
  rig.model.actions.extendSession('s1', () => {});
  await rig.flush();
  assert.ok(rig.textsOf(panelTree()).includes(rig.en['ask.extendNoWaiting']), '零批次：立即出行');
  assert.equal(resultAnnounceOf(rig), rig.en['ask.extendNoWaiting'], '零批次播报一次');
  rig.plan('extend', { resolve: { ok: false, error: { code: 'async-tools/operation-capacity', message: 'cap' } } });
  rig.model.actions.extendSession('s1', () => {});
  await rig.flush();
  const rejectedTexts = rig.textsOf(panelTree());
  assert.ok(rejectedTexts.includes(rig.en['ask.extendRejected'])
    && rejectedTexts.includes(rig.en['ask.extendRejectedRefresh']), '明确拒绝：两句立即出行');
  assert.equal(rig.model.store.getSnapshot().pendingExtendBySession.s1, undefined, '拒绝后在途登记撤销');
  rig.model.dispose();
});

test('J80j（ASK-SESSION-DISCOVERY-022）：末题确认后——会话列表的「待回答」提醒在收尾窗口结束时撤下，不再等确认行；确认行照常保留到时限，期间面板不撤、确认行离场即撤', async () => {
  // 反例：载体保持到确认行离场——唯一待答题已答完、模型已在继续回答，会话列表还
  // 标着「待回答」最长 5 秒。提醒随实际待答状态更新；结果（确认行）可以短暂保留。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    rig.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    rig.renderItem(rig.itemEl('q1').props);
    const p = itemParts(rig);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    assert.equal(rig.withdrawn.length, 0, '回执落账：面板当时打开，走延迟撤下窗口');
    await rig.pollAndResolve(deliveredFrame([]));
    let panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '末题确认、题已离场');
    assert.equal(String(rig.findByClass(panel, 'ats-ask-note').children), rig.en['ask.submitted'], '确认行留在原位');
    assert.equal(rig.withdrawn.length, 0, '收尾窗口内：载体尚未撤');
    clock.advance(1200);
    await rig.fireAllTimers();
    assert.equal(rig.withdrawn.length, 1, '收尾窗口结束：「待回答」提醒撤下——不等确认行');
    panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '提醒已撤、确认行仍在场');
    assert.equal(String(rig.findByClass(panel, 'ats-ask-note').children), rig.en['ask.submitted'], '确认行照常保留（结果可以短暂保留），面板不撤');
    clock.advance(5000);
    await rig.fireAllTimers();
    assert.equal(rig.withdrawn.length, 1, '确认行离场不再撤一次');
    rig.assertAnnouncerOnly(rig.renderPanel('s1'), '确认行离场后');
    assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 0, '确认行已清');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J80k（ASK-ACTION-FEEDBACK-01）：词典——中英键集相等；新增三句逐字；忙碌标签、面板核对句与原会话记录句退役', async () => {
  // 反例：四个退役键在场，三个新增键缺席。
  const rig = await makeAskPanelRig();
  const { zh, en } = rig.product.DICTIONARIES;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), '中英键集相等');
  assert.equal(zh['ask.submitted'], '回答已提交。');
  assert.equal(en['ask.submitted'], 'Answer submitted.');
  assert.equal(zh['ask.skipped'], '已标记为不答。');
  assert.equal(en['ask.skipped'], 'Question marked as skipped.');
  assert.equal(zh['ask.checking'], '正在核对结果。');
  assert.equal(en['ask.checking'], 'Checking the result.');
  for (const key of ['ask.submitting', 'ask.skipping', 'ask.pendingCheck', 'ask.recordsSession']) {
    assert.equal(zh[key], undefined, `${key} 已退役（中文）`);
    assert.equal(en[key], undefined, `${key} 已退役（英文）`);
  }
  assert.deepEqual([zh['ask.answer'], en['ask.answer'], zh['ask.ignore'], en['ask.ignore']],
    ['提交', 'Submit', '不答', 'Skip'], '按钮动作名不变');
  rig.model.dispose();
});

test('J80l（ASK-ACTION-FEEDBACK-01）：只有面板级行时面板按同一时点出现——孤儿登记与零题会话的加时在途不足 7 秒不显示面板，到点显示恰一行', async () => {
  // 反例：孤儿在途与加时在途立即计入显形。
  const rig = await makeAskPanelRig();
  const { key, opId } = await holdAction(rig);
  await rig.pollAndResolve(deliveredFrame([]));
  await rig.fireAllTimers();
  rig.assertAnnouncerOnly(rig.renderPanel('s1'), '孤儿在途不足 7 秒');
  await backdate(rig, key, 7000);
  let panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '孤儿在途到提示时点');
  assert.equal(rig.allByClass(panel, 'ats-ask-note').length, 1, '恰一行');
  assert.equal(rig.findByClass(panel, 'ats-ask-note')?.props['data-op'], opId);
  rig.model.dispose();
  // 零题会话的加时在途：点击时题目在窗，随后题目全部离场。
  const rig2 = await makeAskPanelRig();
  const q1 = rig2.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig2.renderPanel('s1');
  await rig2.resolve(deliveredFrame([q1]));
  rig2.plan('extend', { hang: true });
  rig2.model.actions.extendSession('s1', () => {});
  await rig2.flush();
  const extendOpId = rig2.actionLog.extend[0].operationId;
  await rig2.pollAndResolve(deliveredFrame([]));
  await rig2.fireAllTimers();
  rig2.assertAnnouncerOnly(rig2.renderPanel('s1'), '加时在途不足 7 秒');
  rig2.model.store.getSnapshot().pendingAtByOp[extendOpId] = Date.now() - 7000;
  panel = rig2.assertPanelWithAnnouncer(rig2.renderPanel('s1'), '加时在途到提示时点');
  const rows = rig2.allByClass(panel, 'ats-ask-note');
  assert.equal(rows.length, 1, '恰一行');
  assert.equal(String(rows[0].children), hintText(rig2, 'extend'), '加时提示行＝「无法确认是否已加时。」＋「正在核对结果。」');
  assert.equal(rows[0].props['data-op'], extendOpId);
  rig2.model.dispose();
});

test('J80m（ASK-ACTION-FEEDBACK-01）：提示在场时可靠结果到达——提示行即刻换成确认行并播报一次；题卡离场前保持锁定；题离场后确认行排到条目区末尾', async () => {
  // 反例：没有确认行、成功后立即解锁；题离场后确认行插在剩余题卡之间，出现与
  // 退场都推移仍在场的题卡与动作按钮。
  const rig = await makeAskPanelRig();
  const { key, q1 } = await holdAction(rig);
  const q0 = rig.it('b1', 'q0', 's1', 9000, [{ label: 'a' }]);
  const q2 = rig.it('b1', 'q2', 's1', 9000, [{ label: 'a' }]);
  await rig.pollAndResolve(deliveredFrame([q0, q1, q2]));
  await agedCard(rig, key, 8000);
  assert.equal(resultAnnounceOf(rig), hintText(rig), '提示行已播报');
  rig.settleHeld('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
  await rig.flush();
  const snapshot = rig.model.store.getSnapshot();
  assert.equal(snapshot.pendingByQuestion[key]?.settled, true, '成功后题卡离场前保持锁定');
  assert.equal(snapshot.askConfirmations.length, 1, '确认行登记在内存');
  rig.renderItem(rig.itemEl('q1').props);
  let p = itemParts(rig);
  assert.equal(p.note()?.props['data-note-kind'], 'submitted', '提示行换成确认行');
  assert.equal(String(p.note().children), rig.en['ask.submitted']);
  assert.equal(p.submit().props['aria-disabled'], 'true', '题卡离场前保持锁定');
  assert.equal(p.submit().props['aria-busy'], undefined);
  assert.equal(p.skip().props['aria-disabled'], 'true');
  p.submit().props.onClick();
  p.skip().props.onClick();
  assert.equal(rig.actionLog.answer.length, 1, '题卡离场前再点：不二次提交');
  assert.equal(rig.actionLog.ignore.length, 0);
  assert.equal(resultAnnounceOf(rig), rig.en['ask.submitted'], '播报确认句');
  const seq = rig.model.store.getSnapshot().resultAnnounce.s1.seq;
  assert.equal(resultAnnounceOf(rig), rig.en['ask.submitted'], '重渲文本不变');
  assert.equal(rig.model.store.getSnapshot().resultAnnounce.s1.seq, seq, '同文不重复播报');
  // 题离场：确认行不插在剩余题卡之间——排到条目区末尾，题卡与其动作按钮不因
  // 这条行出现／退场而移动。标题行下的状态格是条目容器的第一个直接子元素
  //（J81e 钉住），不参与这里的次序。
  await rig.pollAndResolve(deliveredFrame([q0, q2]));
  const layout = () => panelBodyOf(rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '面板'))
    .children.filter((child) => child?.props?.className !== 'ats-ask-hintslot')
    .map((child) => child?.type === rig.product.AskItem
      ? 'card:' + child.props.item.questionId
      : child?.props?.className === 'ats-ask-note' ? 'note' : 'other');
  assert.deepEqual(layout(), ['card:q0', 'card:q2', 'note'], '确认行排在剩余题卡之后');
  // 下一题也离场：确认行仍在条目区末尾（只剩一张题卡时同样不插到它之前）。
  await rig.pollAndResolve(deliveredFrame([q0]));
  assert.deepEqual(layout(), ['card:q0', 'note'], '下一题离场后确认行仍在题卡之后');
  assert.equal(rig.model.store.getSnapshot().pendingByQuestion[key], undefined, '题卡离场即解除锁定');
  // 收起：确认行退场；再展开不回来、不补播（只有未决操作的等待显示按已过时长恢复）。
  const seqBeforeCollapse = rig.model.store.getSnapshot().resultAnnounce.s1.seq;
  rig.model.actions.togglePanel('s1', true);
  assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 0, '收起：确认行清掉');
  rig.model.actions.togglePanel('s1', false);
  assert.deepEqual(layout(), ['card:q0'], '再展开：确认行不回来');
  assert.equal(rig.model.store.getSnapshot().resultAnnounce.s1.seq, seqBeforeCollapse, '不补播');
  rig.model.dispose();
});

test('J80v（ASK-ACTION-FEEDBACK-01）：确认行不跨收起、卸载与同页签刷新——收起面板即清掉该会话的确认行（题下的与题离场后的面板级行），再展开不回来、不补播；另一会话的确认行不受影响；卸载或同页签刷新后同样不出现；成功后保持到题卡离场的锁定不随确认行退场', async () => {
  // 变异「收起不清确认行」必红：收起再展开确认行原样回来。
  const storage = new Map();
  const rig = await makeAskPanelRig({ storage });
  const submitOk = async (r, sessionId, questionId) => {
    r.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    r.renderPanel(sessionId);
    r.renderItem(r.itemEl(questionId, sessionId).props);
    const p = itemParts(r);
    p.pickFirst();
    p.submit().props.onClick();
    await r.flush();
  };
  // ① 题在场时的确认行（挂在题卡内）。
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  const q2 = rig.it('b1', 'q2', 's1', 9000, [{ label: 'a' }]);
  const q3 = rig.it('b1', 'q3', 's1', 9000, [{ label: 'a' }]);
  const q9 = rig.it('b2', 'q9', 's2', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1, q2, q3, q9]));
  await submitOk(rig, 's1', 'q1');
  const key = pendingKey('s1', 'b1', 'q1');
  let snapshot = rig.model.store.getSnapshot();
  assert.equal(snapshot.askConfirmations.length, 1, '前置：确认行登记');
  const seq = snapshot.resultAnnounce.s1.seq;
  rig.renderItem(rig.itemEl('q1').props);
  assert.equal(itemParts(rig).note()?.props['data-note-kind'], 'submitted', '前置：题下确认行在场');
  rig.model.actions.togglePanel('s1', true);
  assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 0, '收起：该会话确认行清掉');
  rig.model.actions.togglePanel('s1', false);
  rig.renderItem(rig.itemEl('q1').props);
  assert.equal(itemParts(rig).note(), undefined, '再展开：题下确认行不回来');
  snapshot = rig.model.store.getSnapshot();
  assert.equal(snapshot.resultAnnounce.s1.seq, seq, '不补播');
  assert.equal(snapshot.pendingByQuestion[key]?.settled, true, '成功后保持到题卡离场的锁定不随确认行退场');
  // ② 另一会话的确认行不受影响；题离场后的面板级确认行同样随收起退场。
  await submitOk(rig, 's2', 'q9');
  await rig.pollAndResolve(deliveredFrame([q1, q2, q3]));
  assert.equal(rig.itemEl('q9', 's2'), undefined, '前置：q9 已离场，s2 没有题卡');
  assert.equal(panelLevelRowsOf(rig, 's2', 'ats-ask-note').length, 1, '前置：q9 的确认行是 s2 的面板级行');
  assert.equal(rig.model.store.getSnapshot().askConfirmations[0]?.sessionId, 's2', '前置：q9 离场后它的确认行成为 s2 的面板级行');
  await submitOk(rig, 's1', 'q2');
  snapshot = rig.model.store.getSnapshot();
  assert.deepEqual(snapshot.askConfirmations.map((confirmation) => confirmation.sessionId), ['s2', 's1'],
    '前置：s2 的面板级行与 s1 的题下行各一条');
  assert.equal(panelLevelRowsOf(rig, 's1', 'ats-ask-note').length, 0,
    '前置：s1 的确认行在题卡里，条目容器的直接子节点里没有结果行');
  // 面板级只数条目容器的直接子节点——题卡里的行不算。
  const panelNotesOf = (sessionId) => panelLevelRowsOf(rig, sessionId, 'ats-ask-note').length;
  rig.model.actions.togglePanel('s1', true);
  snapshot = rig.model.store.getSnapshot();
  assert.deepEqual(snapshot.askConfirmations.map((confirmation) => confirmation.sessionId), ['s2'], '收起 s1：只清 s1 的确认行');
  assert.equal(panelNotesOf('s2'), 1, 's2 的面板级确认行仍在');
  rig.model.actions.togglePanel('s2', true);
  assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 0, '收起 s2：面板级确认行也清掉');
  rig.model.actions.togglePanel('s2', false);
  rig.assertAnnouncerOnly(rig.renderPanel('s2'), '再展开 s2：面板级确认行不回来，没有题也没有行的面板不显示');
  // ③ 同页签刷新与卸载（重挂＝销毁模型后用同一份页签记录重建）：确认行只存内存，
  //    重挂后不出现、不补播。
  rig.model.actions.togglePanel('s1', false);
  await submitOk(rig, 's1', 'q3');
  assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 1, '前置：刷新前确认行在场');
  const next = await rig.remount();
  assert.equal(next.model.store.getSnapshot().askConfirmations.length, 0, '重挂：没有确认行');
  next.renderPanel('s1');
  await next.resolve(deliveredFrame([q1, q2, q3]));
  assert.equal(resultAnnounceOf(next), '', '重挂：不补播');
  assert.equal(panelLevelRowsOf(next, 's1', 'ats-ask-note').length, 0, '重挂：没有面板级确认行');
  next.model.dispose();
});

test('J80n（ASK-ACTION-FEEDBACK-01）：提示在场时明确拒绝到达——提示行消失、拒绝行带原因句、按钮解锁、播报一次', async () => {
  const rig = await makeAskPanelRig();
  const { key } = await holdAction(rig);
  await agedCard(rig, key, 8000);
  rig.settleHeld('answer', {
    resolve: {
      ok: false,
      error: { code: 'async-tools/answer-rejected', message: 'nope', details: { reasonKey: 'ask.rejectNothing' } }
    }
  });
  await rig.flush();
  const snapshot = rig.model.store.getSnapshot();
  assert.equal(snapshot.pendingByQuestion[key], undefined, '拒绝：在途登记撤销');
  assert.equal(faultsOf(snapshot, 'answer', 'b1', 'q1')[0]?.kind, 'rejected');
  const panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '明确拒绝后');
  const rows = rig.allByClass(panel, 'ats-ask-failed');
  assert.equal(rows.length, 1, '恰一行');
  assert.equal(rowText(rows[0]), rig.en['ask.answerRejected'] + ' ' + rig.en['ask.rejectNothing'],
    '拒绝行＝「回答未提交。」＋原因句');
  assert.equal(rig.textsOf(panel).includes(rig.en['ask.checking']), false, '提示行消失');
  assert.equal(resultAnnounceOf(rig), rig.en['ask.answerRejected'] + ' ' + rig.en['ask.rejectNothing'], '播报一次');
  rig.renderItem(rig.itemEl('q1').props);
  const p = itemParts(rig);
  assert.equal(p.note(), undefined, '题下没有提示行');
  assert.equal(p.submit().props['aria-disabled'], undefined, '明确拒绝：立即解锁');
  assert.equal(p.submit().props['data-pending'], undefined);
  rig.model.dispose();
});

test('J80o（ASK-ACTION-FEEDBACK-01）：需刷新拒绝——题级操作改落明确拒绝档，立即解锁；补读证实题目仍在后才附重试句；加时同档并带刷新句', async () => {
  // 反例：题级落未确认档，按钮不因该行得到说明。
  const rig = await makeAskPanelRig();
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  rig.renderPanel('s1');
  await rig.resolve(deliveredFrame([q1]));
  rig.plan('answer', { resolve: { ok: false, error: { code: 'async-tools/stale-generation', message: 'gen' } } });
  rig.renderItem(rig.itemEl('q1').props);
  const p = itemParts(rig);
  p.pickFirst();
  p.submit().props.onClick();
  await rig.flush();
  const key = pendingKey('s1', 'b1', 'q1');
  const snapshot = rig.model.store.getSnapshot();
  assert.equal(snapshot.pendingByQuestion[key], undefined, '登记已撤销');
  const fault = faultsOf(snapshot, 'answer', 'b1', 'q1')[0];
  assert.equal(fault?.kind, 'rejected', '落明确拒绝档');
  assert.equal(fault?.refresh, true, '标记为需刷新拒绝');
  rig.renderItem(rig.itemEl('q1').props);
  assert.equal(itemParts(rig).submit().props['aria-disabled'], undefined, '立即解锁');
  const rowsOf = () => rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed');
  assert.equal(rowText(rowsOf()[0]), rig.en['ask.answerRejected'], '补读前只有事实句（无原因句、无重试句）');
  await rig.resolve(deliveredFrame([q1]));
  assert.equal(rowText(rowsOf()[0]), rig.en['ask.answerRejected'] + ' ' + rig.en['ask.retry.answer'],
    '补读证实题目仍在、读取已核实：附「可以再次提交回答。」');
  // 加时的需刷新拒绝：事实句＋刷新句，补读核实后附重试句。
  rig.plan('extend', { resolve: { ok: false, error: { code: 'async-tools/stale-generation', message: 'gen' } } });
  rig.model.actions.extendSession('s1', () => {});
  await rig.flush();
  const extendFault = rig.model.store.getSnapshot().actionFaults.find((entry) => entry.action === 'extend');
  assert.equal(extendFault?.kind, 'rejected', '加时同落明确拒绝档');
  assert.equal(extendFault?.refresh, true);
  await rig.resolve(deliveredFrame([q1]));
  const extendRow = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed')
    .find((row) => rowText(row).includes(rig.en['ask.extendRejected']));
  assert.equal(rowText(extendRow), rig.en['ask.extendRejected'] + ' ' + rig.en['ask.extendRejectedRefresh'] + ' '
    + rig.en['ask.retry.extend'], '加时行＝「未能增加等待时间。」＋刷新句＋重试句');
  rig.model.dispose();
});

test('J80p（ASK-ACTION-FEEDBACK-01）：换代收尾——登记的服务代落后时转未确认故障并立即解锁；行只写「无法确认……」并带「知道了」', async () => {
  // 反例：行除「无法确认……」与「知道了」外还带别的句子。
  const rig = await makeAskPanelRig();
  const { key, opId } = await holdAction(rig, 'answer', { generation: 'g1' });
  const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
  await rig.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q1], generation: 'g2' } });
  const snapshot = rig.model.store.getSnapshot();
  assert.equal(snapshot.pendingByQuestion[key], undefined, '换代：在途登记转档');
  const fault = faultsOf(snapshot, 'answer', 'b1', 'q1')[0];
  assert.equal(fault?.kind, 'unconfirmed');
  assert.equal(fault?.operationId, opId);
  assert.equal(fault?.locked, undefined, '换代收尾按既有规则解除');
  const panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '换代收尾后');
  const rows = rig.allByClass(panel, 'ats-ask-failed');
  assert.equal(rows.length, 1, '恰一行');
  assert.equal(rowText(rows[0]), rig.en['ask.callFailed'], '行只写「无法确认回答是否送达。」');
  assert.equal(rows[0].children[1]?.props.className, 'ats-ask-dismiss', '带「知道了」');
  assert.equal(rig.textsOf(panel).includes(rig.en['ask.checking']), false, '已停止核对，不附核对句');
  rig.renderItem(rig.itemEl('q1').props);
  const p = itemParts(rig);
  assert.equal(p.note(), undefined, '题下没有提示行');
  assert.equal(p.submit().props['aria-disabled'], undefined, '换代：立即解锁');
  assert.equal(p.submit().props['data-pending'], undefined);
  rig.model.dispose();
});

test('J80q（ASK-ACTION-FEEDBACK-01）：确认行停留 5 秒；同题更新的结果替换旧行；页面恢复可见时显示定时器重新安排', async () => {
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2]));
    rig.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    rig.renderItem(rig.itemEl('q1').props);
    const p = itemParts(rig);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(String(itemParts(rig).note().children), rig.en['ask.submitted'], '前置：一道确认行');
    // 同题更新的结果（不答被拒）替换确认行。
    clock.advance(1000);
    rig.plan('ignore', { resolve: { ok: false, error: { code: 'async-tools/answer-rejected', message: 'nope' } } });
    rig.model.actions.ignore(rig.model.store.getSnapshot().items[0], () => {});
    await rig.flush();
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(itemParts(rig).note(), undefined, '同题更新的结果替换确认行（题下无行）');
    const panelTexts = rig.textsOf(rig.renderPanel('s1'));
    assert.equal(panelTexts.includes(rig.en['ask.submitted']), false, '确认行不再出现');
    assert.ok(panelTexts.includes(rig.en['ask.ignoreRejected']), '新的拒绝行在场');
    // 第二道题的确认行停留 5 秒。
    rig.plan('ignore', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    rig.renderItem(rig.itemEl('q2').props);
    itemParts(rig).skip().props.onClick();
    await rig.flush();
    rig.renderItem(rig.itemEl('q2').props);
    assert.equal(String(itemParts(rig).note().children), rig.en['ask.skipped'], '前置：第二道确认行');
    clock.advance(4999);
    await rig.fireAllTimers();
    rig.renderItem(rig.itemEl('q2').props);
    assert.equal(String(itemParts(rig).note()?.children), rig.en['ask.skipped'], '未满 5 秒：确认行仍在');
    clock.advance(1);
    await rig.fireAllTimers();
    assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 0, '满 5 秒：确认行清掉');
    rig.renderItem(rig.itemEl('q2').props);
    assert.equal(itemParts(rig).note(), undefined, '满 5 秒：确认行离场');
    rig.model.dispose();
  } finally {
    clock.restore();
  }
  // 页面恢复可见：隐藏时显示定时器清掉，恢复可见时重新瞄准。
  const outer = await makeAskPanelRig();
  await outer.withDocument(async () => {
    const rig = await makeAskPanelRig();
    try {
      await holdAction(rig);
      assert.ok(rig.pendingTimers.size >= 1, '前置：显示定时器在途');
      outer.doc.visibilityState = 'hidden';
      outer.docListeners.filter((listener) => listener.event === 'visibilitychange').forEach((listener) => listener.fn());
      assert.equal(rig.pendingTimers.size, 0, '页签隐藏：显示定时器清掉');
      outer.doc.visibilityState = 'visible';
      outer.docListeners.filter((listener) => listener.event === 'visibilitychange').forEach((listener) => listener.fn());
      assert.ok([...rig.timerDelays.values()].some((ms) => ms >= 0 && ms <= rig.product.ASK_WAIT_ICON_MS),
        '恢复可见：定时器重新瞄准等待图标时点');
    } finally {
      rig.model.dispose();
    }
  });
  outer.model.dispose();
});

/** 经面板 onClick 驱动一次加时并给收尾回调计数：面板传入的 onDone 由模型动作转发，
 *  在模型动作外包一层即可数到调用次数（面板每次渲染都读 ask.actions.extendSession）。 */
function countExtendDone(rig) {
  let doneCalls = 0;
  const realExtend = rig.model.actions.extendSession;
  rig.model.actions.extendSession = (sessionId, onDone) => {
    realExtend(sessionId, (ok) => { doneCalls += 1; onDone(ok); });
  };
  return () => doneCalls;
}
/** 按钮 aria-describedby 里的 id 列表（属性缺席为空列表）。 */
const describedOf = (node) => String(node.props['aria-describedby'] ?? '').split(' ').filter((id) => id !== '');

test('J80r（ASK-ACTION-FEEDBACK-01）：加时按钮经面板点击——RPC 往返期不用原生禁用（disabled 为 false、aria-disabled 上锁），再点不发出第二次加时，收尾回调恰一次；等待与提示阶段保持可聚焦', async () => {
  // 反例：往返期加时按钮是原生 disabled——键盘激活后失焦（需求 4.2.5「不移动焦点」）。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    // 期限取宽：假时钟推进到提示时点后，这道题相对读取时钟仍在窗，第二次点击才发请求。
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const doneCalls = countExtendDone(rig);
    const extendBtn = () => rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend');
    const iconMs = rig.product.ASK_WAIT_ICON_MS;
    const hintMs = rig.product.ASK_UNCONFIRMED_HINT_MS;
    rig.plan('extend', { hang: true });
    extendBtn().props.onClick();
    await rig.flush();
    assert.equal(rig.actionLog.extend.length, 1, '加时请求恰发出一次');
    const opId = rig.actionLog.extend[0].operationId;
    let button = extendBtn();
    assert.equal(button.props.disabled, false, '往返期不用原生禁用');
    assert.equal(button.props['aria-disabled'], 'true', '往返期以 aria-disabled 上锁');
    assert.equal(button.props['data-pending'], opId, '锁绑定本次操作编号');
    assert.equal(button.props['aria-busy'], undefined, '不足等待图标时点没有 aria-busy');
    assert.equal(button.props['data-waiting'], undefined, '不足等待图标时点没有等待属性');
    extendBtn().props.onClick();
    await rig.flush();
    assert.equal(rig.actionLog.extend.length, 1, '往返期程序化再点：不发出第二次加时');
    assert.equal(doneCalls(), 0, '回执未到：收尾回调未调用');
    // 等待阶段：图标出现，按钮仍可聚焦（不用原生禁用）。
    clock.advance(iconMs);
    await rig.fireAllTimers();
    button = extendBtn();
    assert.equal(button.props.disabled, false, '等待阶段不用原生禁用');
    assert.equal(button.props['aria-disabled'], 'true', '等待阶段仍锁定');
    assert.equal(button.props['aria-busy'], 'true', '等待阶段 aria-busy');
    assert.equal(button.props['data-waiting'], 'true', '等待阶段带等待属性');
    assert.ok(rig.findByClass(button, 'ats-ask-wait') !== undefined, '等待阶段按钮内有等待图标');
    assert.equal(buttonLabel(button), rig.en['ask.extend'], '等待阶段标签不变');
    // 提示阶段：图标退场，锁仍在，再点不重发。
    clock.advance(hintMs - iconMs);
    await rig.fireAllTimers();
    button = extendBtn();
    assert.equal(button.props.disabled, false, '提示阶段不用原生禁用');
    assert.equal(button.props['aria-disabled'], 'true', '提示阶段仍锁定');
    assert.equal(button.props['aria-busy'], undefined, '提示出现：aria-busy 撤掉');
    assert.equal(button.props['data-waiting'], undefined, '提示出现：等待属性撤掉');
    const hintRow = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-note')[0];
    assert.equal(hintRow?.props['data-note-kind'], 'checking', '提示阶段面板上有加时在途行');
    assert.deepEqual(describedOf(button), [hintRow.props.id],
      '加时在途行经 aria-describedby 关联到加时按钮');
    extendBtn().props.onClick();
    await rig.flush();
    assert.equal(rig.actionLog.extend.length, 1, '提示阶段程序化再点：不发出第二次加时');
    // 可靠结果到达：收尾回调恰一次、解锁，之后可以再次加时。
    rig.settleHeld('extend', { resolve: { ok: true, value: { extended: 1 } } });
    await rig.flush();
    assert.equal(doneCalls(), 1, '收尾回调恰一次');
    button = extendBtn();
    assert.equal(button.props['aria-disabled'], undefined, '成功后解锁');
    assert.equal(button.props['data-pending'], undefined, '成功后在途锁清位');
    assert.equal(button.props.disabled, false, '成功后可用');
    rig.plan('extend', { resolve: { ok: true, value: { extended: 1 } } });
    extendBtn().props.onClick();
    await rig.flush();
    assert.equal(rig.actionLog.extend.length, 2, '解锁后可再次加时（新操作）');
    assert.equal(doneCalls(), 2, '第二次加时的收尾回调恰一次');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J80s（ASK-ACTION-FEEDBACK-01）：三个按钮的可及说明——提示行、已停止核对的锁定行、确认行在场时，提交、不答与增加等待时间三个按钮都经 aria-describedby 指向该行；不答按钮不挂答案有效性的原因行', async () => {
  // 反例：不答按钮与加时按钮没有 aria-describedby，读屏用户感知不到锁定的原因。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    // 不答在途且未选答案：原因行在场，但不答按钮的说明只指向结果行。
    const { key, opId } = await holdAction(rig, 'ignore');
    let p = await agedCard(rig, key, 8000);
    assert.equal(p.note()?.props['data-note-kind'], 'checking', '提示行在场');
    assert.ok(p.reason() !== undefined, '前置：未选答案的原因行在场');
    assert.deepEqual(describedOf(p.submit()), [p.reason().props.id, p.note().props.id],
      '提示阶段：提交指向原因行与提示行');
    assert.deepEqual(describedOf(p.skip()), [p.note().props.id],
      '提示阶段：不答指向提示行，不挂答案有效性的原因行');
    // 登记超过受理窗且重查仍不明：转档为保持锁定的行，两钮的说明改指向它。
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig, opId, { state: 'unconfirmed' }, [q1]);
    const lockRow = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed')
      .find((row) => row.props['data-op'] === opId);
    assert.equal(lockRow?.props['data-note-kind'], 'unconfirmed', '锁定行在场');
    rig.renderItem(rig.itemEl('q1').props);
    p = itemParts(rig);
    assert.equal(p.note(), undefined, '转档后题下没有提示行');
    assert.ok(p.reason() !== undefined, '前置：原因行仍在场');
    for (const button of [p.submit(), p.skip()]) {
      assert.equal(button.props['aria-disabled'], 'true', '转档后保持锁定');
    }
    assert.deepEqual(describedOf(p.submit()), [p.reason().props.id, lockRow.props.id],
      '锁定行：提交指向原因行与锁定行');
    assert.deepEqual(describedOf(p.skip()), [lockRow.props.id], '锁定行：不答指向锁定行');
    // 「知道了」解除后同题提交成功：确认行在场，两钮在题卡离场前保持锁定并指向确认行。
    lockRow.children[1].props.onClick();
    rig.renderItem(rig.itemEl('q1').props);
    p = itemParts(rig);
    p.pickFirst();
    rig.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    p.submit().props.onClick();
    await rig.flush();
    rig.renderItem(rig.itemEl('q1').props);
    p = itemParts(rig);
    assert.equal(p.note()?.props['data-note-kind'], 'submitted', '确认行在场');
    for (const button of [p.submit(), p.skip()]) {
      assert.equal(button.props['aria-disabled'], 'true', '题卡离场前保持锁定');
      assert.deepEqual(describedOf(button), [p.note().props.id], '确认行：提交与不答都指向该行');
    }
    // 唯一的题已答完（只等下一帧离场）：没有在等的题，不提供加时入口
    //（ASK-SESSION-DISCOVERY-022）——确认行照常在场。
    await rig.pollAndResolve(deliveredFrame([q1]));
    assert.equal(rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend'), undefined,
      '已答完的唯一题在列表里时不显示「增加等待时间」');
    // 加时在途到提示时点：加时按钮的说明指向加时在途行（新批次在窗，补读一帧）。
    const q2 = rig.it('b2', 'q2', 's1', 9000, [{ label: 'b' }]);
    await rig.pollAndResolve(deliveredFrame([q1, q2]));
    rig.plan('extend', { hang: true });
    const extendBtn = () => rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend');
    assert.ok(extendBtn() !== undefined, '有在等的题：加时入口在场');
    extendBtn().props.onClick();
    await rig.flush();
    const extendOpId = rig.actionLog.extend[0].operationId;
    assert.equal(describedOf(extendBtn()).length, 0, '不足提示时点：加时按钮没有可及说明（没有行可指）');
    rig.model.store.getSnapshot().pendingAtByOp[extendOpId] = Date.now() - 8000;
    const extendRow = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-note')
      .find((row) => row.props['data-op'] === extendOpId);
    assert.equal(extendRow?.props['data-note-kind'], 'checking', '加时在途行在场');
    assert.deepEqual(describedOf(extendBtn()), [extendRow.props.id], '加时按钮指向加时在途行');
    rig.settleHeld('extend', { resolve: { ok: true, value: { extended: 1 } } });
    await rig.flush();
    assert.equal(describedOf(extendBtn()).includes(extendRow.props.id), false, '加时落定后在途行退场，按钮不再指向它');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J80t（ASK-ACTION-FEEDBACK-01）：同一道题先未送达、后成功——成功落账时该题的丢失／未送达名单行与出路句退场；题离场、收起再展开与下一轮读取都不回来（直接回执与重查已接受两条路径）', async () => {
  // 反例：成功只清故障行、名单行留着——面板同屏出现「回答已提交。」与「回答未送达。」。
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }, { label: 'b' }]);
    const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2]));
    const texts = () => rig.textsOf(rig.renderPanel('s1'));
    const hasLostRow = () => texts().includes(rig.en['ask.lostAnswer'] + ' · ' + q1.question);
    const hasGoneRow = () => texts().includes(rig.en['ask.gone'] + ' · ' + q2.question);
    const submit = async (questionId, plan) => {
      rig.plan('answer', plan);
      rig.renderItem(rig.itemEl(questionId).props);
      const parts = itemParts(rig);
      parts.pickFirst();
      parts.submit().props.onClick();
      await rig.flush();
    };
    // ① q1 提交回执 failed：进丢失名单，事实行、重试句与出路句在场。
    await submit('q1', { resolve: { ok: true, value: { outcome: 'failed' } } });
    assert.equal(rig.model.store.getSnapshot().lostAnswers.length, 1, '前置：failed 记入丢失名单');
    assert.ok(hasLostRow(), '前置：丢失名单行在场');
    assert.ok(texts().includes(rig.en['ask.retry.answer'])
      && texts().includes(rig.en['ask.lostReplySession']), '前置：重试句与出路句在场');
    // 对照：另一题的未送达名单条目（记录缺席的提交——该形态下题记录已不在、不能再
    // 提交成功，直置快照模拟在场的条目）不受 q1 的结果牵连。
    rig.model.store.getSnapshot().undelivered = [{
      batchId: 'b1', questionId: 'q2', question: q2.question, kind: 'answer', sessionId: 's1'
    }];
    // ② q1 再提交成功：名单行与出路句随成功结果退场，确认行挂在题卡内，另一题的
    // 条目不动。
    await submit('q1', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    assert.equal(rig.model.store.getSnapshot().lostAnswers.length, 0, '成功落账：该题的丢失名单条目清掉');
    assert.equal(hasLostRow(), false, '成功后：丢失名单行退场');
    assert.equal(texts().includes(rig.en['ask.lostReplySession']), false, '成功后：出路句退场');
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(itemParts(rig).note()?.props['data-note-kind'], 'submitted', '成功后：确认行挂在题卡内');
    assert.ok(hasGoneRow(), '对照：另一题的未送达名单行不受牵连');
    // ③ q1 离场：确认行留在面板，名单行不回来。
    await rig.pollAndResolve(deliveredFrame([q2]));
    assert.ok(texts().includes(rig.en['ask.submitted']), '题离场后确认行留在面板');
    assert.equal(hasLostRow(), false, '题离场后名单行不回来');
    // ④ 收起再展开：不回来。
    rig.model.actions.togglePanel('s1', true);
    assert.equal(rig.model.store.getSnapshot().panelCollapsedBySession.s1, true, '前置：面板收起');
    rig.model.actions.togglePanel('s1', false);
    assert.equal(hasLostRow(), false, '收起再展开后名单行不回来');
    // ⑤ 下一轮读取的服务端丢失名单仍列出该题：不并回。
    await rig.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q2], lost: [
      { batchId: 'b1', questionId: 'q1', question: q1.question, sessionId: 's1' }
    ] } });
    assert.equal(hasLostRow(), false, '服务端名单随后列出该题也不并回');
    assert.equal(rig.model.store.getSnapshot().lostAnswers.length, 0, '丢失名单仍为空');
    // ⑥ 重查已接受同样清名单：q2 提交后回执不明，重查回 accepted。
    await submit('q2', {});
    assert.ok(hasGoneRow(), '前置：q2 在途期间它的未送达名单行仍在');
    await recheck(rig, rig.actionLog.answer.at(-1).operationId, { state: 'accepted' }, [q2]);
    assert.equal(rig.model.store.getSnapshot().undelivered.length, 0, '重查已接受：该题的未送达名单条目清掉');
    assert.equal(hasGoneRow(), false, '重查已接受：未送达名单行退场');
    rig.renderItem(rig.itemEl('q2').props);
    assert.equal(itemParts(rig).note()?.props['data-note-kind'], 'submitted', '重查已接受：确认行挂在题卡内');
  } finally {
    rig.model.dispose();
  }
});

test('J80y（ASK-ACTION-RECEIPT-022）：服务端回 unconfirmed＝终局——作答与不答都立即结清在途、题卡内出可关闭的未确认行，不补读、不派生核对行、不持续重查；重查带终局标记同样收尾', async () => {
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2]));
    const submitUnconfirmed = async (questionId, method) => {
      rig.plan(method, { resolve: { ok: true, value: { outcome: 'unconfirmed' } } });
      rig.renderItem(rig.itemEl(questionId).props);
      const parts = itemParts(rig);
      if (method === 'answer') parts.pickFirst();
      (method === 'answer' ? parts.submit() : parts.skip()).props.onClick();
      await rig.flush();
      return rig.actionLog[method].at(-1).operationId;
    };
    const snapshot = () => rig.model.store.getSnapshot();
    const faultOf = (action, questionId) => snapshot().actionFaults.find((fault) =>
      fault.action === action && fault.questionId === questionId);
    const panelText = () => rig.textsOf(rig.renderPanel('s1'));

    // 作答：结清在途、出 ask.callFailed，不排 7 秒核对行定时器。
    const answerOp = await submitUnconfirmed('q1', 'answer');
    assert.deepEqual(snapshot().pendingByQuestion, {}, '作答 unconfirmed：在途索引清空');
    assert.equal(snapshot().pendingAtByOp[answerOp], undefined, '作答 unconfirmed：在途时刻清空');
    const answerFault = faultOf('answer', 'q1');
    assert.equal(answerFault?.kind, 'unconfirmed', '作答 unconfirmed：落同键未确认故障');
    assert.equal(answerFault?.locked, undefined, '作答 unconfirmed：不再保持锁定（服务端已终局）');
    assert.ok(panelText().includes(rig.en['ask.callFailed']), '作答 unconfirmed：显示未确认句');
    assert.equal(panelText().includes(rig.en['ask.checking']), false, '作答 unconfirmed：不派生核对句');
    assert.equal([...rig.timerDelays.values()].includes(7000), false,
      '作答 unconfirmed：不排 7 秒核对行定时器（不持续重查）');
    const dismiss = rig.allByClass(rig.renderPanel('s1'), 'ats-ask-dismiss');
    assert.ok(dismiss.length >= 1, '作答 unconfirmed：结果行带「知道了」可关闭');
    dismiss[0].props.onClick({});
    await rig.flush();
    assert.equal(faultOf('answer', 'q1'), undefined, '点「知道了」后未确认行清掉');

    // 不答：同一终局口径，事实句换 ask.ignoreFailed。
    const ignoreOp = await submitUnconfirmed('q2', 'ignore');
    assert.deepEqual(snapshot().pendingByQuestion, {}, '不答 unconfirmed：在途索引清空');
    assert.equal(snapshot().pendingAtByOp[ignoreOp], undefined, '不答 unconfirmed：在途时刻清空');
    assert.equal(faultOf('ignore', 'q2')?.kind, 'unconfirmed', '不答 unconfirmed：落同键未确认故障');
    assert.ok(panelText().includes(rig.en['ask.ignoreFailed']), '不答 unconfirmed：显示不答未确认句');
    assert.equal(panelText().includes(rig.en['ask.checking']), false, '不答 unconfirmed：不派生核对句');

    // 回执不明后的只读重查带回终局标记：与直接回执同款立即收尾，不等受理窗。
    rig.plan('answer', {});
    rig.renderItem(rig.itemEl('q2').props);
    const parts = itemParts(rig);
    parts.pickFirst();
    parts.submit().props.onClick();
    await rig.flush();
    const pendingOp = rig.actionLog.answer.at(-1).operationId;
    assert.ok(snapshot().pendingAtByOp[pendingOp] !== undefined, '前置：回执不明保留在途');
    await recheck(rig, pendingOp, { state: 'unconfirmed', receipt: { outcome: 'unconfirmed' } }, [q2]);
    assert.equal(snapshot().pendingAtByOp[pendingOp], undefined, '重查终局：在途结清');
    assert.equal(faultOf('answer', 'q2')?.kind, 'unconfirmed', '重查终局：落未确认行');
    assert.equal(faultOf('answer', 'q2')?.locked, undefined, '重查终局：不保持锁定');
  } finally {
    rig.model.dispose();
  }
});

test('J76q：在途期间关闭接管——在途登记在内存与记录里都保留；同一页签重开、以及关闭后同页签刷新，首次读取都携带原 operationId 只读核对、不重发提交；重查已接受后落账（设计 §4.2／§3.3，守卫）', async () => {
  // 变异「关闭分支清掉在途记录」必红：两条腿的重开首读都不再携带 operationId。
  const clock = useFakeClock();
  try {
    const storage = new Map();
    const rig = await makeAskPanelRig({ storage });
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2]));
    const p = itemParts(rig);
    const submitHeld = async (questionId) => {
      rig.plan('answer', {});
      rig.renderItem(rig.itemEl(questionId).props);
      p.pickFirst();
      p.submit().props.onClick();
      await rig.flush();
      return rig.actionLog.answer.at(-1).operationId;
    };
    const inMemory = (r, questionId, op) =>
      r.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', questionId)]?.operationId === op;
    const inRecord = (op) => askRecord(storage).pending[op] !== undefined;
    // 腿 ① 同一页签关闭再重开：关闭只停轮询，在途登记（内存与记录）都保留。
    const op1 = await submitHeld('q1');
    assert.ok(inMemory(rig, 'q1', op1) && inRecord(op1), '前置：在途登记在内存与记录里');
    await rig.setTakeover(false);
    assert.equal(rig.model.store.getSnapshot().enabled, false, '前置：接管已关');
    assert.ok(inMemory(rig, 'q1', op1) && inRecord(op1), '关闭后在途登记仍在（内存与记录）');
    const readsBefore = rig.stateSubmissions.length;
    await rig.setTakeover(true);
    assert.ok(rig.stateSubmissions.length > readsBefore, '重开后发起一次状态读取');
    const reopened = rig.stateSubmissions[rig.stateSubmissions.length - 1];
    assert.equal(reopened.operationId, op1, '重开后的首次读取携带原 operationId');
    assert.equal(rig.actionLog.answer.length, 1, '重开不重发提交');
    await rig.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1, q2], receipt: { state: 'accepted' } } });
    assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')]?.settled, true,
      '重查已接受：落账，题卡离场前保持锁定');
    assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 1, '出确认行');
    assert.equal(rig.actionLog.answer.length, 1, '核对全程只读，没有第二次提交');
    // 腿 ② 在途期间关闭后同页签刷新：在途登记从记录恢复，首次读取同样携带原 operationId。
    const op2 = await submitHeld('q2');
    assert.ok(inMemory(rig, 'q2', op2) && inRecord(op2), '前置：q2 在途登记在内存与记录里');
    await rig.setTakeover(false);
    assert.ok(inMemory(rig, 'q2', op2) && inRecord(op2), '关闭后 q2 在途登记仍在');
    const next = await rig.remount();
    next.renderPanel('s1');
    assert.equal(next.stateSubmissions[0]?.operationId, op2, '关闭后刷新：首次读取携带原 operationId');
    assert.equal(next.actionLog.answer.length, 0, '刷新不重发提交');
    await next.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q1, q2], receipt: { state: 'accepted' } } });
    assert.equal(next.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q2')]?.settled, true,
      '重查已接受：落账');
    next.renderItem(next.itemEl('q2').props);
    assert.equal(itemParts(next).note()?.props['data-note-kind'], 'submitted', '确认行挂在题卡内');
    next.model.dispose();
  } finally {
    clock.restore();
  }
});

test('J80u（ASK-ACTION-FEEDBACK-01）：一轮里新出现的结果行多于三条时只播报前三条——同一会话四道题同时在途、同到提示时点，播报文本恰为按登记序的前三句；四行在面板上都在，之后不补播', async () => {
  // 变异（每轮取四条）必红。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const qs = ['q1', 'q2', 'q3', 'q4'].map((questionId) => rig.it('b1', questionId, 's1', 90_000, [{ label: 'a' }]));
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame(qs));
    const keys = [];
    // 登记序：q1、q2 作答，q3、q4 不答——两族提示句不同，播报里才分得出取了哪几行。
    for (const [index, q] of qs.entries()) {
      const action = index < 2 ? 'answer' : 'ignore';
      rig.plan(action, { hang: true });
      rig.renderItem(rig.itemEl(q.questionId).props);
      const p = itemParts(rig);
      if (action === 'answer') p.pickFirst();
      (action === 'answer' ? p.submit() : p.skip()).props.onClick();
      await rig.flush();
      keys.push(pendingKey('s1', 'b1', q.questionId));
    }
    assert.equal(rig.actionLog.answer.length, 2, '两次作答请求');
    assert.equal(rig.actionLog.ignore.length, 2, '两次不答请求');
    assert.equal(resultAnnounceOf(rig), '', '不足 7 秒：没有结果行，不播报');
    // 四条登记同到提示时点：先全部回拨，再放行显示定时器——一次通知里四行同轮出现。
    for (const key of keys) {
      rig.model.store.getSnapshot().pendingByQuestion[key].at = Date.now() - 8000;
    }
    await rig.fireAllTimers();
    assert.equal(resultAnnounceOf(rig),
      [hintText(rig), hintText(rig), hintText(rig, 'ignore')].join(' '),
      '播报文本恰为按登记序的前三句');
    assert.equal(rig.model.store.getSnapshot().resultAnnounce.s1.seq, 1, '一次通知只播报一次');
    // 四行在面板上都在；第四行之后不补播。
    for (const q of qs) {
      rig.renderItem(rig.itemEl(q.questionId).props);
      assert.equal(itemParts(rig).note()?.props['data-note-kind'], 'checking', `${q.questionId} 的提示行在场`);
    }
    await rig.pollAndResolve(deliveredFrame(qs));
    assert.equal(rig.model.store.getSnapshot().resultAnnounce.s1.seq, 1, '第四行不补播');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J80w（ASK-ACTION-FEEDBACK-01）：换代收尾解除已转档的锁定——带锁定的未确认故障（加时与题级）遇服务代变化的读取帧后去掉锁定，行与「知道了」保留，该会话可以再加时、该题可以再提交；同代读取不解锁；刷新后首读换代同样解锁', async () => {
  // 变异「换代不去锁」必红：换代只把仍在途的旧代登记转成不带锁的故障，已转档
  // 的故障锁定照旧。
  const clock = useFakeClock();
  try {
    // ① 加时：带锁故障 → 同代读取仍锁定（对照）→ 换代帧去锁。
    const storage = new Map();
    const rig = await makeAskPanelRig({ storage });
    const q1 = rig.it('b1', 'q1', 's1', 90_000);
    rig.renderPanel('s1');
    await rig.resolve({ ok: true, value: { serverNow: 5000, items: [q1], generation: 'g1' } });
    const extendBtn = () => rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend');
    const extendTexts = () => rig.textsOf(rig.renderPanel('s1'));
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const done = new Promise((resolve) => {
      rig.plan('extend', { resolve: gate });
      rig.model.actions.extendSession('s1', resolve);
    });
    release(undefined);
    await done;
    await rig.flush();
    const opId = rig.actionLog.extend[0].operationId;
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig, opId, { state: 'unconfirmed' }, [q1]);
    assert.equal(faultsOf(rig.model.store.getSnapshot(), 'extend', null, null)[0]?.locked, true, '前置：转档后带锁定');
    await rig.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q1], generation: 'g1' } });
    assert.equal(faultsOf(rig.model.store.getSnapshot(), 'extend', null, null)[0]?.locked, true, '同代读取：锁定保持');
    assert.equal(extendBtn().props['aria-disabled'], 'true', '同代读取：加时按钮仍锁定');
    await rig.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q1], generation: 'g2' } });
    let fault = faultsOf(rig.model.store.getSnapshot(), 'extend', null, null)[0];
    assert.equal(fault?.kind, 'unconfirmed', '换代：故障记录保留，行不退场');
    assert.equal(fault?.operationId, opId, '换代：操作编号不变');
    assert.equal(fault?.locked, undefined, '换代：锁定去掉');
    assert.equal(rig.model.store.getSnapshot().askLocks.bySession.s1, undefined, '换代：加时锁定索引清位');
    assert.equal(extendBtn().props['aria-disabled'], undefined, '换代：加时按钮解锁');
    assert.equal(extendBtn().props['data-locked'], undefined, '换代：锁定标注撤掉');
    assert.deepEqual(describedOf(extendBtn()), [], '换代：加时按钮不再指向锁定行');
    assert.ok(extendTexts().includes(rig.en['ask.extendFailed']), '行仍在');
    assert.ok(extendTexts().includes(rig.en['ask.dismissLost']), '行仍带「知道了」');
    assert.equal(extendTexts().includes(rig.en['ask.checking']), false, '不附核对句');
    assert.equal(askRecord(storage).faults[0]?.locked, undefined, '去掉的锁定写回记录');
    rig.plan('extend', { resolve: { ok: true, value: { extended: 0 } } });
    extendBtn().props.onClick();
    await rig.flush();
    assert.equal(rig.actionLog.extend.length, 2, '解锁后该会话可以再加时');
    rig.model.dispose();
    // ② 题级：带锁故障 → 换代帧去锁，行与「知道了」保留，随后同题可以再提交。
    const storage2 = new Map();
    const rig2 = await makeAskPanelRig({ storage: storage2 });
    const q2 = rig2.it('b1', 'q2', 's1', 9000, [{ label: 'a' }]);
    rig2.renderPanel('s1');
    await rig2.resolve({ ok: true, value: { serverNow: 5000, items: [q2], generation: 'g1' } });
    const submitHeld = async (r, questionId) => {
      r.plan('answer', {});
      r.renderItem(r.itemEl(questionId).props);
      const p = itemParts(r);
      p.pickFirst();
      p.submit().props.onClick();
      await r.flush();
      return r.actionLog.answer.at(-1).operationId;
    };
    const op2 = await submitHeld(rig2, 'q2');
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig2, op2, { state: 'unconfirmed' }, [q2]);
    assert.equal(faultsOf(rig2.model.store.getSnapshot(), 'answer', 'b1', 'q2')[0]?.locked, true, '前置：题级转档后带锁定');
    rig2.renderItem(rig2.itemEl('q2').props);
    assert.equal(itemParts(rig2).submit().props['data-locked'], 'stopped', '前置：题卡按钮锁定');
    await rig2.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q2], generation: 'g2' } });
    fault = faultsOf(rig2.model.store.getSnapshot(), 'answer', 'b1', 'q2')[0];
    assert.equal(fault?.kind, 'unconfirmed', '换代：故障记录保留');
    assert.equal(fault?.operationId, op2);
    assert.equal(fault?.locked, undefined, '换代：题级锁定去掉');
    assert.equal(rig2.model.store.getSnapshot().askLocks.byQuestion[pendingKey('s1', 'b1', 'q2')], undefined, '题级锁定索引清位');
    const rows = rig2.allByClass(rig2.renderPanel('s1'), 'ats-ask-failed');
    assert.equal(rows.length, 1, '恰一行');
    assert.equal(rowText(rows[0]), rig2.en['ask.callFailed'], '行仍在＝「无法确认回答是否送达。」');
    assert.equal(rows[0].children[1]?.props.className, 'ats-ask-dismiss', '行仍带「知道了」');
    assert.equal(askRecord(storage2).faults[0]?.locked, undefined, '去掉的锁定写回记录');
    rig2.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    rig2.renderItem(rig2.itemEl('q2').props);
    itemParts(rig2).pickFirst();
    itemParts(rig2).submit().props.onClick();
    await rig2.flush();
    assert.equal(rig2.actionLog.answer.length, 2, '解锁后该题可以再提交');
    // ③ 刷新后首读换代同样解锁；首读同代保持锁定（对照）。
    const q3 = rig2.it('b1', 'q3', 's1', 9000, [{ label: 'a' }]);
    await rig2.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q2, q3], generation: 'g2' } });
    const op3 = await submitHeld(rig2, 'q3');
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig2, op3, { state: 'unconfirmed' }, [q2, q3]);
    assert.equal(askRecord(storage2).faults.find((f) => f.questionId === 'q3')?.locked, true,
      '前置：带锁故障写回记录');
    const same = await rig2.remount();
    same.renderPanel('s1');
    await same.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q2, q3], generation: 'g2' } });
    assert.equal(faultsOf(same.model.store.getSnapshot(), 'answer', 'b1', 'q3')[0]?.locked, true,
      '刷新后首读同代：锁定保持');
    same.renderItem(same.itemEl('q3').props);
    assert.equal(itemParts(same).submit().props['data-locked'], 'stopped', '首读同代：题卡按钮仍锁定');
    same.model.dispose();
    const changed = await rig2.remount();
    changed.renderPanel('s1');
    await changed.resolveFor('s1', { ok: true, value: { serverNow: 5000, items: [q2, q3], generation: 'g3' } });
    const restored = faultsOf(changed.model.store.getSnapshot(), 'answer', 'b1', 'q3')[0];
    assert.equal(restored?.kind, 'unconfirmed', '刷新后首读换代：行在');
    assert.equal(restored?.operationId, op3);
    assert.equal(restored?.locked, undefined, '刷新后首读换代：锁定去掉');
    changed.renderItem(changed.itemEl('q3').props);
    assert.equal(itemParts(changed).submit().props['aria-disabled'], undefined, '刷新后首读换代：题卡按钮解锁');
    assert.equal(askRecord(storage2).faults.find((f) => f.questionId === 'q3')?.locked, undefined,
      '去掉的锁定写回记录');
    changed.model.dispose();
    rig2.model.dispose();
  } finally {
    clock.restore();
  }
});

test('J80x（ASK-ACTION-FEEDBACK-01）：确认行每个会话最多保留 8 行——同一会话连续成功超过 8 次时最旧的确认行退场、最新 8 行在场；另一会话的确认行不计入也不受影响；被挤掉的题的锁定保留到题卡离场', async () => {
  // 变异「确认行不设上限」必红。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const own = Array.from({ length: 10 }, (_, i) => rig.it('b1', `q${i + 1}`, 's1', 9000, [{ label: 'a' }]));
    const other = rig.it('b2', 'o1', 's2', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([...own, other]));
    const submitOk = async (sessionId, questionId) => {
      rig.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
      rig.renderPanel(sessionId);
      rig.renderItem(rig.itemEl(questionId, sessionId).props);
      const p = itemParts(rig);
      p.pickFirst();
      p.submit().props.onClick();
      await rig.flush();
      await rig.resolve(deliveredFrame([...own, other]));
    };
    const rowsOf = (sid) => rig.model.store.getSnapshot().askConfirmations
      .filter((confirmation) => confirmation.sessionId === sid).map((confirmation) => confirmation.questionId);
    for (let i = 1; i <= 8; i += 1) await submitOk('s1', `q${i}`);
    assert.deepEqual(rowsOf('s1'), ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8'], '前 8 次：确认行全部在场');
    await submitOk('s2', 'o1');
    await submitOk('s1', 'q9');
    assert.deepEqual(rowsOf('s1'), ['q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9'], '第 9 次：该会话最旧的确认行退场');
    assert.deepEqual(rowsOf('s2'), ['o1'], '另一会话的确认行不计入上限，也不受影响');
    await submitOk('s1', 'q10');
    assert.deepEqual(rowsOf('s1'), ['q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10'], '第 10 次：只留最新 8 行');
    rig.renderItem(rig.itemEl('q2').props);
    assert.equal(itemParts(rig).note(), undefined, '被挤掉的题下没有确认行');
    assert.equal(rig.model.store.getSnapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q2')]?.settled, true,
      '被挤掉的题的锁定保留到题卡离场');
    assert.equal(rig.itemEl('q2').props.pendingOp?.settled, true, '题卡仍按已核实的登记锁定');
    rig.renderItem(rig.itemEl('q10').props);
    assert.notEqual(itemParts(rig).note(), undefined, '最新的确认行在场');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 等待反馈不挪动按钮（需求 4.2.5「等待反馈本身不改变按钮尺寸、位置或换行」、
// 5.7.7「辅助技术能识别当前动作及等待状态」；ASK-ACTION-FEEDBACK-01）。受控锚
// J81a–J81f。迷你 React 没有排版：按钮、题卡与面板矩形的实际不变只能由实页复测；
// 这里钉住几何依赖的结构不变量——题卡与面板条目容器的直接子元素序列在锁定、
// 等待图标、7 秒提示、结果行到达前后不变；提示行与结果行落在常驻的状态格里，
// 格高由隐藏占位决定的样式规则在场；等待状态只带在被点击的按钮上。
// ═══════════════════════════════════════════════════════════════════════════

/** 元素的直接子元素形状（类名序列；没有类名的宿主元素记标签名，未实例化的组件
 *  记组件名；null 与布尔位略去）。 */
function askChildShape(node) {
  return node.children
    .filter((child) => child !== null && child !== undefined && typeof child === 'object')
    .map((child) => typeof child.props.className === 'string' ? child.props.className
      : typeof child.type === 'function' ? child.type.name : String(child.type));
}

/** 状态格（askHintSlot）：隐藏占位、格内容器与格内的行。题卡里是动作行与就近原因
 *  行之后的直接子元素；面板里是条目容器的第一个直接子元素。 */
function askSlotOf(node) {
  const slot = node.children.find((child) => child?.props?.className === 'ats-ask-hintslot');
  assert.ok(slot !== undefined, '状态格在场');
  const reserves = slot.children.filter((child) => child?.props?.className === 'ats-ask-reserve');
  const body = slot.children.find((child) => child?.props?.className === 'ats-ask-slotbody') ?? null;
  const rows = body === null ? [] : body.children.filter((child) => child?.props?.['data-note-kind'] !== undefined);
  return {
    reserves, body, rows,
    reserveTexts: reserves.map((child) => child.props['data-text']),
    rowsOf: () => rows.map((row) => [row.props['data-note-kind'], rowText(row)])
  };
}

test('J81a（ASK-ACTION-FEEDBACK-01）：未选选项点「不答」——点击当拍、静默、等待图标、7 秒提示四个时刻原因行都留在原位，题卡直接子元素序列不变；等待图标与等待属性只在「不答」里，「提交」只带互斥锁', async () => {
  // 反例：原因行随本题操作在途退场——题卡矮一行，其上的题面与按钮挪动；两个按钮
  // 共用一份等待状态，读屏分不清哪个动作在执行。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    rig.plan('ignore', { hang: true });
    const key = pendingKey('s1', 'b1', 'q1');
    // 面板给这道题的 props 对象：题卡实例闭包引用它，面板随后的在途记录经它送进同一
    // 实例（题卡自己的忙位在回调前一直为真）。
    const cardProps = rig.itemEl('q1').props;
    const reasonOf = (tree) => tree.children.find((child) => child?.props?.className === 'ats-ask-reason') ?? null;
    const buttonsOf = (tree) => rig.findByClass(tree, 'ats-ask-row').children;
    const idleTree = rig.renderItem(cardProps);
    const shapeIdle = askChildShape(idleTree);
    assert.equal(String(reasonOf(idleTree).children), rig.en['ask.needAnswer'], '前置：未选选项时原因行在场（单选引导句）');
    itemParts(rig).skip().props.onClick();
    // 点击当拍：忙位已置、面板的在途记录还没到。
    let tree = rig.react.__lastTree;
    assert.ok(reasonOf(tree) !== null, '点击当拍：原因行仍在场');
    assert.deepEqual(askChildShape(tree), shapeIdle, '点击当拍：题卡直接子元素序列不变');
    assert.equal(rig.actionLog.ignore.length, 1, '不答请求恰发出一次');
    await rig.flush();
    cardProps.pendingOp = rig.model.store.getSnapshot().pendingByQuestion[key];
    assert.ok(cardProps.pendingOp !== undefined, '前置：在途登记已入模型');
    const iconMs = rig.product.ASK_WAIT_ICON_MS;
    const stages = [['静默阶段', 0], ['等待图标阶段', iconMs], ['提示阶段', rig.product.ASK_UNCONFIRMED_HINT_MS]];
    for (const [stage, elapsed] of stages) {
      cardProps.pendingOp.at = clock.now - elapsed;
      tree = rig.react.__rerender();
      assert.ok(reasonOf(tree) !== null, `${stage}：原因行仍在场`);
      assert.equal(String(reasonOf(tree).children), rig.en['ask.needAnswer'], `${stage}：原因行文案不变`);
      assert.deepEqual(askChildShape(tree), shapeIdle, `${stage}：题卡直接子元素序列不变`);
      const [submit, skip] = buttonsOf(tree);
      assert.equal(submit.props['aria-disabled'], 'true', `${stage}：提交被互斥锁定`);
      assert.equal(skip.props['aria-disabled'], 'true', `${stage}：不答锁定`);
      assert.equal(submit.props['data-pending'], undefined, `${stage}：提交不带在途操作编号——在途的是不答`);
      assert.equal(skip.props['data-pending'], rig.actionLog.ignore[0].operationId, `${stage}：不答带本次操作编号`);
      for (const [name, button] of [['提交', submit], ['不答', skip]]) {
        const waiting = name === '不答' && elapsed === iconMs;
        assert.equal(rig.findByClass(button, 'ats-ask-wait') !== undefined, waiting,
          `${stage}：${name}${waiting ? '有' : '没有'}等待图标`);
        assert.equal(button.props['data-waiting'], waiting ? 'true' : undefined, `${stage}：${name}的等待属性`);
        assert.equal(button.props['aria-busy'], waiting ? 'true' : undefined, `${stage}：${name}的 aria-busy`);
      }
    }
    assert.equal(rig.actionLog.ignore.length, 1, '在途期间没有第二个请求');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J81b（ASK-ACTION-FEEDBACK-01）：等待状态只带在被点击的按钮上——慢提交：提交带等待图标／data-waiting／aria-busy，不答只带互斥锁（aria-disabled，不带在途操作编号，不用原生 disabled）；慢不答时对调；提示出现后两边都没有等待状态、仍锁定', async () => {
  // 反例：同题两个按钮共用一份等待状态——提交与不答同时出图标、同带 aria-busy，
  // 读屏只能靠焦点间接判断哪个动作在执行。
  const clock = useFakeClock();
  const probe = async (action) => {
    const rig = await makeAskPanelRig();
    try {
      const { key, opId } = await holdAction(rig, action);
      const buttonsOf = (parts) => ({ submit: parts.submit(), skip: parts.skip() });
      const waiting = buttonsOf(await agedCard(rig, key, rig.product.ASK_WAIT_ICON_MS));
      const hinted = buttonsOf(await agedCard(rig, key, rig.product.ASK_UNCONFIRMED_HINT_MS));
      return { rig, opId, waiting, hinted };
    } finally {
      rig.model.dispose();
    }
  };
  const stateOf = (card, button) => [card.rig.findByClass(button, 'ats-ask-wait') !== undefined,
    button.props['data-waiting'], button.props['aria-busy']];
  const slowAnswer = await probe('answer');
  assert.deepEqual(stateOf(slowAnswer, slowAnswer.waiting.submit), [true, 'true', 'true'], '慢提交：提交带等待图标与等待属性');
  assert.deepEqual(stateOf(slowAnswer, slowAnswer.waiting.skip), [false, undefined, undefined], '慢提交：不答不带任何等待状态');
  assert.deepEqual([slowAnswer.waiting.skip.props['aria-disabled'], slowAnswer.waiting.skip.props.disabled !== true], ['true', true],
    '慢提交：不答只带互斥锁，不用原生 disabled');
  assert.deepEqual([slowAnswer.waiting.submit.props['data-pending'], slowAnswer.waiting.skip.props['data-pending']],
    [slowAnswer.opId, undefined], '慢提交：只有提交带本次操作编号，不答不带');
  const slowSkip = await probe('ignore');
  assert.deepEqual(stateOf(slowSkip, slowSkip.waiting.skip), [true, 'true', 'true'], '慢不答：不答带等待图标与等待属性');
  assert.deepEqual(stateOf(slowSkip, slowSkip.waiting.submit), [false, undefined, undefined], '慢不答：提交不带任何等待状态');
  // 未选选项时提交按钮本就原生禁用（答案无效），锁定另由 aria-disabled 表达。
  assert.deepEqual([slowSkip.waiting.submit.props['aria-disabled'], slowSkip.waiting.submit.props['data-pending'],
    slowSkip.waiting.skip.props['data-pending']], ['true', undefined, slowSkip.opId],
  '慢不答：提交被互斥锁定且不带在途操作编号，不答带本次操作编号');
  for (const [label, card] of [['慢提交', slowAnswer], ['慢不答', slowSkip]]) {
    for (const [name, button] of [['提交', card.hinted.submit], ['不答', card.hinted.skip]]) {
      assert.deepEqual(stateOf(card, button), [false, undefined, undefined], `${label}：提示出现后${name}没有等待状态`);
      assert.equal(button.props['aria-disabled'], 'true', `${label}：提示出现后${name}仍锁定`);
    }
  }
  clock.restore();
});

test('J81c（ASK-ACTION-FEEDBACK-01）：题卡状态格——点击前就带着两份隐藏占位（提交、不答各自的未确认提示原文）；静默、等待图标、7 秒提示三个阶段题卡直接子元素序列不变，提示行落在格内、按钮经 aria-describedby 指向它；提示退场后格内无行、占位原样', async () => {
  // 反例：提示行作为题卡的直接子元素追加——题卡高一行，其上的题面与按钮随之挪动；
  // 点击前没有占位，格高无从恒定。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const key = pendingKey('s1', 'b1', 'q1');
    const look = () => {
      const tree = rig.renderItem(rig.itemEl('q1').props);
      return { tree, shape: askChildShape(tree), slot: askSlotOf(tree) };
    };
    const reserves = [hintText(rig, 'answer'), hintText(rig, 'ignore')];
    const idle = look();
    assert.deepEqual(idle.slot.reserveTexts, reserves, '点击前：两份占位各带一句本动作可能的未确认提示原文');
    for (const reserve of idle.slot.reserves) {
      assert.equal(reserve.props['aria-hidden'], 'true', '占位对辅助技术隐藏');
      assert.equal(reserve.props['data-note-kind'], undefined, '占位不是结果行');
      assert.deepEqual(reserve.children, [], '占位没有子节点——文字由样式表按 data-text 生成');
    }
    assert.equal(idle.slot.body, null, '点击前格内没有行');
    rig.plan('ignore', { hang: true });
    itemParts(rig).skip().props.onClick();
    await rig.flush();
    const backdateTo = async (elapsed) => {
      const entry = rig.model.store.getSnapshot().pendingByQuestion[key];
      assert.ok(entry !== undefined, '在途登记在场');
      entry.at = clock.now - elapsed;
      await rig.fireAllTimers();
    };
    await backdateTo(0);
    const silent = look();
    await backdateTo(rig.product.ASK_WAIT_ICON_MS);
    const waitingIcon = look();
    await backdateTo(rig.product.ASK_UNCONFIRMED_HINT_MS);
    const hinted = look();
    for (const [stage, current] of [['静默阶段', silent], ['等待图标阶段', waitingIcon], ['提示阶段', hinted]]) {
      assert.deepEqual(current.shape, idle.shape, `${stage}：题卡直接子元素序列不变`);
      assert.deepEqual(current.slot.reserveTexts, reserves, `${stage}：两份占位原样在场`);
      assert.equal(current.tree.children.some((child) => child?.props?.['data-note-kind'] !== undefined), false,
        `${stage}：题卡直接子元素里没有流内的结果行`);
    }
    assert.equal(silent.slot.rows.length, 0, '静默阶段格内无行');
    assert.equal(waitingIcon.slot.rows.length, 0, '等待图标阶段格内无行');
    assert.deepEqual(hinted.slot.rowsOf(), [['checking', hintText(rig, 'ignore')]], '7 秒提示行落在格内');
    assert.equal(rig.allByClass(hinted.tree, 'ats-ask-note').length, 1, '提示行只有这一行');
    assert.deepEqual(describedOf(rig.findByClass(hinted.tree, 'ats-ask-skip')), [hinted.slot.rows[0].props.id],
      '不答按钮经 aria-describedby 指向格内的提示行');
    // 提示退场（回到等待图标阶段）：格回到没有行的样子，占位不变。
    await backdateTo(rig.product.ASK_WAIT_ICON_MS);
    const again = look();
    assert.deepEqual(again.shape, idle.shape, '提示退场后题卡直接子元素序列不变');
    assert.equal(again.slot.rows.length, 0, '提示退场后格内无行');
    assert.deepEqual(again.slot.reserveTexts, reserves, '提示退场后占位原样在场');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J81d（ASK-ACTION-FEEDBACK-01）：状态格样式——一层网格、占位与行叠在同一格，占位不可见、不收指针，文字取 data-text 的生成内容、与结果行同一档字号；格内行只留上边距，规则排在结果行与错误行规则之后', async () => {
  // 反例：占位用颜色或透明度隐藏（读屏照读）、文字直接写进占位（与真行的折行不一致）；
  // 格内行的边距规则排在结果行规则之前——同优先级时被覆盖，提示行出现时多出下边距。
  const rig = await makeAskPanelRig();
  try {
    const css = rig.product.ASK_CSS;
    const rules = [
      ['格是一层网格', /\.ats-ask-hintslot\{display:grid\}/],
      ['占位与行叠在同一格', /\.ats-ask-hintslot>\*\{grid-area:1\/1;min-width:0\}/],
      ['占位不可见、不收指针、只留上边距', /\.ats-ask-hintslot \.ats-ask-reserve\{visibility:hidden;pointer-events:none;margin:4px 0 0;font-size:12px\}/],
      ['占位文字取 data-text', /\.ats-ask-hintslot \.ats-ask-reserve::before\{content:attr\(data-text\)\}/],
      ['格内行只留上边距', /\.ats-ask-slotbody>\*\{margin:4px 0 0\}/],
      ['格内多行间距', /\.ats-ask-slotbody>\*\+\*\{margin-top:4px\}/]
    ];
    for (const [label, pattern] of rules) assert.match(css, pattern, label);
    assert.match(css, /\.ats-ask-note\{margin:4px 0;font-size:12px\}/, '结果行的字号 12px（与占位同一档）');
    const slotRuleAt = css.indexOf('.ats-ask-slotbody>*{margin:4px 0 0}');
    assert.ok(slotRuleAt > css.indexOf('.ats-ask-note{') && slotRuleAt > css.indexOf('.ats-ask-failed{'),
      '格内行的边距规则排在结果行与错误行规则之后——同优先级时后者胜');
  } finally {
    rig.model.dispose();
  }
});

test('J81e（ASK-ACTION-FEEDBACK-01）：加时行落在标题行下的状态格里——加时在途与 7000 ms 提示行出现时面板和条目容器的直接子元素序列不变，行紧随标题行、排在题卡之前；明确拒绝与没有在窗题的结果行落在同一格；没有标题行的故障壳不留空位', async () => {
  // 反例：提示行与结果行作为条目容器的直接子元素插入——其下的题卡整体挪动；
  // 加时行排在全部题卡之后，点「增加等待时间」处看不到结果。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2]));
    const look = () => {
      const panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '有在等题');
      const body = panelBodyOf(panel);
      return { panel, body, panelShape: askChildShape(panel), bodyShape: askChildShape(body), slot: askSlotOf(body) };
    };
    const idle = look();
    assert.deepEqual(idle.panelShape, ['ats-ask-headrow', 'div'], '前置：面板＝标题行＋条目容器');
    assert.deepEqual(idle.bodyShape, ['ats-ask-hintslot', 'AskItem', 'AskItem'], '前置：条目容器＝状态格＋两张题卡');
    assert.deepEqual(idle.slot.reserveTexts, [hintText(rig, 'extend')], '标题行下的状态格带着加时未确认提示的占位');
    assert.equal(idle.slot.body, null, '没有加时行时格内没有行');
    rig.plan('extend', { hang: true });
    rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend').props.onClick();
    await rig.flush();
    const pending = look();
    assert.deepEqual(pending.bodyShape, idle.bodyShape, '加时在途：条目容器直接子元素序列不变');
    assert.equal(pending.slot.rows.length, 0, '加时在途不足提示时点：格内没有行');
    clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS);
    await rig.fireAllTimers();
    const hinted = look();
    assert.deepEqual(hinted.panelShape, idle.panelShape, '7000 ms 提示行出现：面板直接子元素序列不变');
    assert.deepEqual(hinted.bodyShape, idle.bodyShape, '7000 ms 提示行出现：条目容器直接子元素序列不变');
    assert.deepEqual(hinted.slot.rowsOf(), [['checking', hintText(rig, 'extend')]], '加时提示行落在标题行下的状态格里');
    assert.deepEqual(describedOf(rig.findByClass(hinted.panel, 'ats-ask-extend')), [hinted.slot.rows[0].props.id],
      '加时按钮经 aria-describedby 指向格内的提示行');
    assert.equal(typeof hinted.body.children.at(-1).type, 'function', '条目容器最后一个直接子元素仍是题卡');
    rig.settleHeld('extend', { resolve: { ok: false, error: { code: 'async-tools/operation-capacity', message: 'cap' } } });
    await rig.flush();
    const rejected = look();
    assert.deepEqual(rejected.bodyShape, idle.bodyShape, '加时结果行到达：条目容器直接子元素序列不变');
    assert.deepEqual(rejected.slot.rows.map((row) => row.props['data-note-kind']), ['rejected'], '明确拒绝行落在同一格里，替换提示行');
    const rejectedText = rowText(rejected.slot.rows[0]);
    assert.ok(rejectedText.startsWith(rig.en['ask.extendRejected']) && rejectedText.endsWith(rig.en['ask.extendRejectedRefresh']),
      `拒绝行＝加时拒绝句＋原因＋刷新句（实得：${rejectedText}）`);
    rig.plan('extend', { resolve: { ok: true, value: { extended: 0 } } });
    rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend').props.onClick();
    await rig.flush();
    const noWaiting = look();
    assert.deepEqual(noWaiting.bodyShape, idle.bodyShape, '没有在窗题的行到达：条目容器直接子元素序列不变');
    assert.deepEqual(noWaiting.slot.rowsOf(), [['no-waiting', rig.en['ask.extendNoWaiting']]], '没有在窗题的加时行落在同一格里，替换上一行');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
  // 故障壳（从未成功读取、带着恢复的动作故障）：没有标题行就没有「增加等待时间」，
  // 不留状态格的空位，加时故障行照常在场。动作故障表是模型内存态，这里直置快照。
  const shell = await makeAskPanelRig();
  try {
    shell.renderPanel('s3');
    await pollMixed(shell, { s3: askFail() });
    shell.model.store.getSnapshot().actionFaults = [{ sessionId: 's3', action: 'extend', kind: 'unconfirmed' }];
    const shellTree = shell.renderPanel('s3');
    assert.ok(shell.panel(shellTree) !== undefined, '前置：故障壳渲染面板');
    assert.equal(shell.allByClass(shellTree, 'ats-ask-hintslot').length, 0, '故障壳没有状态格');
    assert.equal(shell.allByClass(shellTree, 'ats-ask-reserve').length, 0, '故障壳没有占位');
    assert.ok(shell.textsOf(shellTree).includes(shell.en['ask.extendFailed']), '故障壳里加时故障行照常在场');
  } finally {
    shell.model.dispose();
  }
});

test('J81f（ASK-ACTION-FEEDBACK-01）：题级结果行落在状态格里——确认行到达后落在格内、按钮经 aria-describedby 指向它，题卡直接子元素序列不变；确认行退场后格内没有行、占位原样', async () => {
  // 反例：确认行作为题卡的直接子元素追加在末尾——题卡高一行，其上的题面与按钮
  // 随之挪动。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    const look = () => {
      const tree = rig.renderItem(rig.itemEl('q1').props);
      return { tree, shape: askChildShape(tree), slot: askSlotOf(tree) };
    };
    // 先选一个选项再取基线：原因行只随答案有效性变化，确认行到达前后答案不变。
    rig.renderItem(rig.itemEl('q1').props);
    itemParts(rig).pickFirst();
    const idle = look();
    assert.equal(idle.shape.includes('ats-ask-reason'), false, '前置：已选选项，题卡没有原因行');
    rig.plan('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    itemParts(rig).submit().props.onClick();
    await rig.flush();
    const confirmed = look();
    assert.deepEqual(confirmed.shape, idle.shape, '确认行到达：题卡直接子元素序列不变');
    assert.deepEqual(confirmed.slot.rowsOf(), [['submitted', rig.en['ask.submitted']]], '确认行落在格内');
    assert.deepEqual(describedOf(rig.findByClass(confirmed.tree, 'ats-ask-submit')), [confirmed.slot.rows[0].props.id],
      '提交按钮经 aria-describedby 指向格内的确认行');
    clock.advance(rig.product.ASK_RESULT_NOTE_MS);
    await rig.fireAllTimers();
    const gone = look();
    assert.deepEqual(gone.shape, idle.shape, '确认行退场：题卡直接子元素序列不变');
    assert.equal(gone.slot.rows.length, 0, '确认行退场后格内没有行');
    assert.deepEqual(gone.slot.reserveTexts, idle.slot.reserveTexts, '确认行退场后占位原样在场');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J81g（ASK-ACTION-FEEDBACK-01）：四类加时结果行——明确拒绝、没有在窗题、请求未发出、转档后停止核对——都落在标题行下的状态格里，条目容器的直接子元素序列与点击前相同，流内不留故障行', async () => {
  // 反例：某一类加时行仍作为条目容器的直接子元素插入——行到达时其下的题卡整体挪动，
  // 也不在「增加等待时间」旁的状态格里。
  const clock = useFakeClock();
  const clickExtend = (rig) => rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend').props.onClick();
  const lastOpId = (rig) => rig.actionLog.extend[0].operationId;
  const producers = [
    ['rejected', async (rig) => {
      rig.plan('extend', { resolve: { ok: false, error: { code: 'async-tools/operation-capacity', message: 'cap' } } });
      clickExtend(rig);
      return lastOpId(rig);
    }],
    ['no-waiting', async (rig) => {
      rig.plan('extend', { resolve: { ok: true, value: { extended: 0 } } });
      clickExtend(rig);
      return lastOpId(rig);
    }],
    ['not-sent', async (rig) => {
      // 调用同步抛错：请求从未发出，立即成行并解锁，不进入 7 秒提示。
      rig.plan('extend', { throwSync: true });
      clickExtend(rig);
      return lastOpId(rig);
    }],
    ['unconfirmed', async (rig) => {
      // 回执封套不明：在途保留；满 7 秒出提示行；登记超过受理窗且重查仍不明才转档。
      rig.plan('extend', { hang: true });
      clickExtend(rig);
      await rig.flush();
      rig.settleHeld('extend', { resolve: undefined });
      await rig.flush();
      clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS);
      await rig.fireAllTimers();
      clock.advance(5 * 60 * 1000 + 1000);
      const opId = lastOpId(rig);
      await recheck(rig, opId, { state: 'unconfirmed' }, [
        rig.model.store.getSnapshot().items[0], rig.model.store.getSnapshot().items[1]
      ]);
      return opId;
    }]
  ];
  for (const [kind, produce] of producers) {
    const rig = await makeAskPanelRig();
    try {
      const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
      const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
      rig.renderPanel('s1');
      await rig.resolve(deliveredFrame([q1, q2]));
      const look = () => {
        const panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '有在等题');
        const body = panelBodyOf(panel);
        return { panel, body, shape: askChildShape(body), slot: askSlotOf(body) };
      };
      const idle = look();
      const opId = await produce(rig);
      await rig.flush();
      const after = look();
      assert.deepEqual(after.shape, idle.shape, `${kind}：加时结果行到达，条目容器的直接子元素序列不变`);
      assert.deepEqual(after.slot.rows.map((row) => row.props['data-note-kind']), [kind], `${kind}：加时结果行落在标题行下的状态格里`);
      assert.equal(after.body.children.some((child) => child?.props?.className === 'ats-ask-failed'), false,
        `${kind}：条目容器的直接子元素里没有流内的加时故障行`);
      assert.equal(after.slot.reserveTexts[0], hintText(rig, 'extend'), `${kind}：占位原样在场`);
      if (kind === 'unconfirmed') {
        // 转档后的锁定行带操作编号，加时按钮经 aria-describedby 指向它；其余三类的
        // 故障记录不带操作编号，按钮也不指向该行。
        assert.equal(after.slot.rows[0].props['data-op'], opId, '转档：行绑定本次操作编号');
        assert.deepEqual(describedOf(rig.findByClass(after.panel, 'ats-ask-extend')), [after.slot.rows[0].props.id],
          '转档后保持锁定：加时按钮经 aria-describedby 指向格内的锁定行');
      }
    } finally {
      rig.model.dispose();
    }
  }
  clock.restore();
});

test('J81h（ASK-ACTION-FEEDBACK-01）：读取状态行在场时，状态格仍排在服务行之后、第一张题卡之前——读取失败档（读取失败行＋提交入口关闭行）与服务缺席档（面板不可用行）下加时行都落在格里', async () => {
  // 反例：状态格排到服务行之前——读取失败时加时行压在「读取失败」之上，先于说明面板
  // 当前能不能用的句子出现。
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2]));
    // 条目容器的直接子元素按行键记名：服务行带固定键，状态格与故障行没有键时记类名。
    const labelsOf = () => panelBodyOf(rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '面板'))
      .children.filter((child) => child !== null && child !== undefined && typeof child === 'object')
      .map((child) => typeof child.type === 'function' ? child.type.name
        : child.props.key ?? child.props.className);
    rig.plan('extend', { resolve: { ok: true, value: { extended: 0 } } });
    rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend').props.onClick();
    await rig.flush();
    assert.deepEqual(labelsOf(), ['ats-ask-hintslot', 'AskItem', 'AskItem'], '前置：读取正常时条目容器＝状态格＋两张题卡');
    // 读取失败档：有过成功读取之后的读取失败，已知题目保留，提交入口关闭。
    await rig.pollAndResolve(undefined);
    const failedLabels = labelsOf();
    assert.deepEqual(failedLabels, ['state-failed', 'submit-blocked', 'ats-ask-hintslot', 'AskItem', 'AskItem'],
      '读取失败档：读取失败行、提交入口关闭行在前，状态格其后，题卡最后');
    // 服务缺席档：由面板不可用行替代读取失败行。
    await rig.pollAndResolve({ ok: false, error: { code: 'gateway/invocation-unavailable' } });
    const goneLabels = labelsOf();
    assert.deepEqual(goneLabels, ['unavailable', 'ats-ask-hintslot', 'AskItem', 'AskItem'],
      '服务缺席档：面板不可用行在前，状态格其后，题卡最后');
    for (const [stage, labels] of [['读取失败档', failedLabels], ['服务缺席档', goneLabels]]) {
      const at = labels.indexOf('ats-ask-hintslot');
      assert.ok(at > 0, `${stage}：状态格不在最前`);
      assert.ok(at < labels.indexOf('AskItem'), `${stage}：状态格排在第一张题卡之前`);
    }
    const body = panelBodyOf(rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '服务缺席档'));
    assert.deepEqual(askSlotOf(body).rowsOf(), [['no-waiting', rig.en['ask.extendNoWaiting']]], '服务缺席档：加时结果行仍在格里');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});

test('J82a（ASK-ACTION-FEEDBACK-01）：提示不早于 7000 毫秒——提交、不答、加时的提示行都从点击当拍的登记时刻起算：5700 毫秒与 6999 毫秒仍在等待、没有提示行，7000 毫秒才出提示行、等待图标退场；显示定时器到点与面板重渲都不改起点（需求 4.2.5）', async () => {
  // 反例：起点提前——登记时刻被回拨，或阶段计算多算一段——等待图标与提示行都提前
  //（约 5.7 秒就出提示）；或起点取自某次重渲的时刻。
  const clock = useFakeClock();
  const cardLook = (rig, buttonOf) => () => {
    rig.renderItem(rig.itemEl('q1').props);
    const p = itemParts(rig);
    return {
      note: p.note()?.props['data-note-kind'],
      waiting: rig.findByClass(buttonOf(p), 'ats-ask-wait') !== undefined
    };
  };
  const extendLook = (rig) => () => {
    const panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '加时在途');
    const button = rig.findByClass(panel, 'ats-ask-extend');
    return {
      note: askSlotOf(panelBodyOf(panel)).rows[0]?.props['data-note-kind'],
      waiting: rig.findByClass(button, 'ats-ask-wait') !== undefined
    };
  };
  const starts = [
    ['提交', async (rig) => {
      const { opId } = await holdAction(rig);
      return { opId, look: cardLook(rig, (p) => p.submit()) };
    }],
    ['不答', async (rig) => {
      const { opId } = await holdAction(rig, 'ignore');
      return { opId, look: cardLook(rig, (p) => p.skip()) };
    }],
    ['加时', async (rig) => {
      const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
      rig.renderPanel('s1');
      await rig.resolve(deliveredFrame([q1]));
      rig.plan('extend', { hang: true });
      rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend').props.onClick();
      await rig.flush();
      assert.equal(rig.actionLog.extend.length, 1, '加时请求恰发出一次');
      return { opId: rig.actionLog.extend[0].operationId, look: extendLook(rig) };
    }]
  ];
  try {
    for (const [label, start] of starts) {
      const rig = await makeAskPanelRig();
      try {
        const { opId, look } = await start(rig);
        const hintMs = rig.product.ASK_UNCONFIRMED_HINT_MS;
        const at = rig.model.store.getSnapshot().pendingAtByOp[opId];
        assert.equal(at, clock.now, `${label}：起点＝点击当拍的登记时刻`);
        clock.advance(5700);
        await rig.fireAllTimers();
        let seen = look();
        assert.equal(seen.note, undefined, `${label}：5700 毫秒没有提示行`);
        assert.equal(seen.waiting, true, `${label}：5700 毫秒仍在等待`);
        assert.equal(rig.model.store.getSnapshot().pendingAtByOp[opId], at, `${label}：定时器到点与重渲都不改起点`);
        clock.advance(hintMs - 5700 - 1);
        seen = look();
        assert.equal(seen.note, undefined, `${label}：${hintMs - 1} 毫秒仍没有提示行`);
        assert.equal(seen.waiting, true, `${label}：${hintMs - 1} 毫秒仍在等待`);
        clock.advance(1);
        await rig.fireAllTimers();
        seen = look();
        assert.equal(seen.note, 'checking', `${label}：${hintMs} 毫秒提示行出现`);
        assert.equal(seen.waiting, false, `${label}：提示出现后等待图标退场`);
      } finally {
        rig.model.dispose();
      }
    }
  } finally {
    clock.restore();
  }
});

test('J82b（ASK-ACTION-FEEDBACK-01）：题仍在列表里时本题的故障行落在该题卡的状态格里——明确拒绝、请求未发出、转档后保持锁定的行都紧跟这道题的动作行，条目容器的直接子元素序列不变、别的题卡不多出行，两个按钮经 aria-describedby 指向格内的行；题离场后同一行排到条目区末尾、未确认档附题干（需求 4.2.5、4.3）', async () => {
  // 反例：题级故障行作为条目容器的直接子元素排在全部题卡之前——面板长、窄屏滚到
  // 下面的题时，刚点的那道题的结果落在视口外，行出现时还把题卡整体推下去。
  const clock = useFakeClock();
  /** 在第二道题上点按钮（`pick` 为真时先选第一个预设项）。 */
  const click = (rig, button, pick) => {
    rig.renderItem(rig.itemEl('q2').props);
    const p = itemParts(rig);
    if (pick) p.pickFirst();
    p[button]().props.onClick();
  };
  const kinds = [
    ['明确拒绝', async (rig, items) => {
      rig.plan('answer', { resolve: { ok: false, error: { code: 'async-tools/answer-rejected', message: 'no', details: { reasonKey: 'ask.rejectUnknownOption' } } } });
      click(rig, 'submit', true);
      await rig.flush();
    }, (rig) => rig.en['ask.answerRejected'] + ' ' + rig.en['ask.rejectUnknownOption']],
    ['请求未发出', async (rig, items) => {
      rig.plan('ignore', { throwSync: true });
      click(rig, 'skip', false);
      await rig.flush();
    }, (rig) => rig.en['ask.notSent.ignore'] + ' ' + rig.en['ask.retry.ignore']],
    ['转档后保持锁定', async (rig, items) => {
      rig.plan('answer', { hang: true });
      click(rig, 'submit', true);
      await rig.flush();
      rig.settleHeld('answer', { resolve: undefined });
      await rig.flush();
      clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS);
      await rig.fireAllTimers();
      clock.advance(5 * 60 * 1000 + 1000);
      await recheck(rig, rig.actionLog.answer[0].operationId, { state: 'unconfirmed' }, items);
    }, (rig) => rig.en['ask.callFailed']]
  ];
  try {
    for (const [label, act, textOf] of kinds) {
      const rig = await makeAskPanelRig();
      try {
        const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
        const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
        const items = [q1, q2];
        rig.renderPanel('s1');
        await rig.resolve(deliveredFrame(items));
        const idle = askChildShape(panelBodyOf(rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), label)));
        assert.deepEqual(idle, ['ats-ask-hintslot', 'AskItem', 'AskItem'], `${label}：前置——条目容器＝状态格＋两张题卡`);
        await act(rig, items);
        const panel = rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), label);
        const body = panelBodyOf(panel);
        assert.deepEqual(askChildShape(body), idle, `${label}：条目容器直接子元素序列不变`);
        assert.equal(body.children.some((child) => child?.props?.className === 'ats-ask-failed'), false,
          `${label}：题卡之前没有本题的故障行`);
        const card2 = rig.itemEl('q2').children[0];
        const slot2 = askSlotOf(card2);
        const kind = slot2.rows[0]?.props['data-note-kind'];
        assert.deepEqual(slot2.rowsOf(), [[kind, textOf(rig)]], `${label}：行落在该题卡的状态格里`);
        assert.ok(kind !== undefined, `${label}：格内有行`);
        assert.equal(rig.allByClass(panel, 'ats-ask-failed').length, 1, `${label}：面板里这一行只有一处`);
        assert.deepEqual(askSlotOf(rig.itemEl('q1').children[0]).rows, [], `${label}：另一道题卡里没有行`);
        for (const cls of ['ats-ask-submit', 'ats-ask-skip']) {
          assert.ok(describedOf(rig.findByClass(card2, cls)).includes(slot2.rows[0].props.id),
            `${label}：本题的 ${cls} 经 aria-describedby 指向格内的行`);
        }
        // 题离场：没有题卡可挂，同一行排到条目区末尾——不插在剩余题卡之前。
        await rig.pollAndResolve(deliveredFrame([q1]));
        const orphanBody = panelBodyOf(rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '题离场'));
        const orphanShape = askChildShape(orphanBody);
        const orphanRows = orphanBody.children.filter((child) => child?.props?.className === 'ats-ask-failed');
        assert.equal(orphanShape[0], 'ats-ask-hintslot', `${label}：题离场后标题行下的状态格仍在最前`);
        assert.deepEqual(orphanShape, ['ats-ask-hintslot', 'AskItem', 'ats-ask-failed'], `${label}：题离场后的故障行排在剩余题卡之后`);
        assert.equal(orphanRows[0]?.props['data-note-kind'], kind, `${label}：题离场后仍是同一种行`);
        if (label === '转档后保持锁定') {
          assert.equal(rowText(orphanRows[0]), rig.en['ask.callFailed'] + ' · 题 q2', '未确认档离场后附题干作辨认锚');
          assert.equal(orphanRows[0].children.length, 2, '仍带「知道了」');
        }
        assert.deepEqual(askSlotOf(rig.itemEl('q1').children[0]).rows, [], `${label}：留在列表里的题卡不多出行`);
      } finally {
        rig.model.dispose();
      }
    }
  } finally {
    clock.restore();
  }
});

test('J82c（ASK-ACTION-FEEDBACK-01）：data-pending 只标在本按钮自己在途的动作上——在途期只有被点击的按钮带本次操作编号，互斥锁住的另一个只带 aria-disabled；成功后保持到题卡离场的锁定、转档后停止核对的锁定都不再是在途，两个按钮都不带 data-pending（后者以 data-locked=stopped 标注），「知道了」解除后标注撤掉；在途从等待阶段起两钮带 data-locked=waiting、静默阶段不带（需求 4.2.5、5.7.7；ASK-FEEDBACK-ACCESS-01）', async () => {
  // 反例：锁住的另一个按钮也带在途操作编号，或已结算的保持锁定仍标成在途——按属性
  // 找「在途操作」会把没在执行的按钮也算进去，测量终点也读不准。
  const clock = useFakeClock();
  const marksOf = (button) => [button.props['aria-disabled'], button.props['data-pending'], button.props['data-locked']];
  const rig = await makeAskPanelRig();
  try {
    // ① 慢提交：提交带本次操作编号，不答只带互斥锁。静默阶段两钮外观不变（不带
    //    data-locked）；等待阶段起两钮都带 data-locked=waiting——被锁的另一个按钮
    //    不再「看起来能用」（ASK-FEEDBACK-ACCESS-01）。
    const { key, opId } = await holdAction(rig);
    rig.renderItem(rig.itemEl('q1').props);
    let p = itemParts(rig);
    assert.deepEqual(marksOf(p.submit()), ['true', opId, undefined], '静默阶段：提交锁定并带本次操作编号，外观不变');
    assert.deepEqual(marksOf(p.skip()), ['true', undefined, undefined], '静默阶段：不答只带互斥锁，外观不变');
    await agedCard(rig, key, rig.product.ASK_WAIT_ICON_MS);
    rig.renderItem(rig.itemEl('q1').props);
    p = itemParts(rig);
    assert.deepEqual(marksOf(p.submit()), ['true', opId, 'waiting'], '等待阶段：提交锁定、带本次操作编号与 data-locked=waiting');
    assert.deepEqual(marksOf(p.skip()), ['true', undefined, 'waiting'], '等待阶段：不答只带互斥锁，同样带 data-locked=waiting');
    // ② 成功：确认行在场、题卡离场前保持锁定——操作已结算，不再是在途。
    rig.settleHeld('answer', { resolve: { ok: true, value: { outcome: 'delivered' } } });
    await rig.flush();
    rig.renderItem(rig.itemEl('q1').props);
    p = itemParts(rig);
    assert.equal(p.note()?.props['data-note-kind'], 'submitted', '前置：确认行在场');
    assert.deepEqual(marksOf(p.submit()), ['true', undefined, undefined], '成功后保持锁定：提交 aria-disabled，不带在途操作编号');
    assert.deepEqual(marksOf(p.skip()), ['true', undefined, undefined], '成功后保持锁定：不答同上');
  } finally {
    rig.model.dispose();
  }
  // ③ 转档后停止核对：锁定以 data-locked=stopped 标注，同样不带在途操作编号；
  // 「知道了」解除后标注撤掉。
  const rig2 = await makeAskPanelRig();
  try {
    const { opId } = await holdAction(rig2);
    const q1 = rig2.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    rig2.settleHeld('answer', { resolve: undefined });
    await rig2.flush();
    clock.advance(rig2.product.ASK_UNCONFIRMED_HINT_MS);
    await rig2.fireAllTimers();
    clock.advance(5 * 60 * 1000 + 1000);
    await recheck(rig2, opId, { state: 'unconfirmed' }, [q1]);
    rig2.renderItem(rig2.itemEl('q1').props);
    let p = itemParts(rig2);
    assert.deepEqual(marksOf(p.submit()), ['true', undefined, 'stopped'], '转档后停止核对：提交 aria-disabled＋data-locked=stopped，不带在途操作编号');
    assert.deepEqual(marksOf(p.skip()), ['true', undefined, 'stopped'], '转档后停止核对：不答同上');
    const dismiss = rig2.findByClass(rig2.renderPanel('s1'), 'ats-ask-dismiss');
    assert.ok(dismiss !== undefined, '前置：锁定行在场并带「知道了」');
    dismiss.props.onClick();
    await rig2.flush();
    rig2.renderItem(rig2.itemEl('q1').props);
    p = itemParts(rig2);
    assert.deepEqual(marksOf(p.submit()), [undefined, undefined, undefined], '「知道了」解除后：提交不带任何锁定标注');
    assert.deepEqual(marksOf(p.skip()), [undefined, undefined, undefined], '「知道了」解除后：不答不带任何锁定标注');
  } finally {
    rig2.model.dispose();
    clock.restore();
  }
});

test('J82j（ASK-ACTION-FEEDBACK-01）：题在核对中离场——孤儿提示行排到条目区末尾，不插到仍在场的题之前；q2 的题卡与提交／不答／加时三按钮在面板内的结构位置不变、面板开合不变；末题离场且面板已收起时不自行展开', async () => {
  // 反例：提示行出现时按面板顶部插入——排在 q2 之前，q2 的题卡与按钮随之下移。
  // 迷你 React 没有排版：这里断言的「结构位置」是矩形不变的父序列前提（元素在
  // 同一父序列、前面没有增删）；像素矩形由实页复测。
  const clock = useFakeClock();
  try {
    const rig = await makeAskPanelRig();
    try {
      const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
      const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
      rig.renderPanel('s1');
      await rig.resolve(deliveredFrame([q1, q2]));
      rig.plan('answer', { hang: true });
      rig.renderItem(rig.itemEl('q1').props);
      const p = itemParts(rig);
      p.pickFirst();
      p.submit().props.onClick();
      await rig.flush();
      const opId = rig.actionLog.answer.at(-1).operationId;
      // 题在提示时点前离场：先没有孤儿行，q2 是条目容器的最后一张题卡。
      await rig.pollAndResolve(deliveredFrame([q2]));
      const panelOf = () => rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '题离场后');
      const pathsOf = (panel) => {
        const body = panelBodyOf(panel);
        const card = body.children.find((child) => child?.type === rig.product.AskItem
          && child.props.item.questionId === 'q2');
        assert.ok(card !== undefined, '前置：q2 题卡仍在场');
        return {
          card: pathInPanel(panel, card),
          submit: pathInPanel(panel, rig.findByClass(card, 'ats-ask-submit')),
          skip: pathInPanel(panel, rig.findByClass(card, 'ats-ask-skip')),
          extend: pathInPanel(panel, rig.findByClass(panel, 'ats-ask-extend')),
          header: pathInPanel(panel, rig.findByClass(panel, 'ats-ask-headrow')),
          cardShape: askChildShape(card)
        };
      };
      const before = pathsOf(panelOf());
      ['card', 'submit', 'skip', 'extend', 'header'].forEach((name) => {
        assert.ok(Array.isArray(before[name]), `前置：${name} 在面板树内可定位`);
      });
      assert.deepEqual(before.card, [1, 1], '前置：q2 题卡紧跟状态格（面板树：标题行、条目区、状态格、题卡）');
      const snapshotBefore = rig.model.store.getSnapshot();
      assert.equal(snapshotBefore.panelCollapsedBySession.s1, false, '前置：面板展开');
      assert.equal(panelLevelRowsOf(rig, 's1', 'ats-ask-note').length, 0, '提示时点前：没有孤儿行');
      // 到 7 秒：孤儿提示行出现，必须排到 q2 之后。
      clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS);
      await rig.fireAllTimers();
      const panel = panelOf();
      const body = panelBodyOf(panel);
      const rows = body.children.filter((child) => child?.props?.className === 'ats-ask-note');
      assert.equal(rows.length, 1, '到提示时点：孤儿提示行恰一条');
      assert.equal(rows[0].props['data-op'], opId, '行的操作编号对应 q1 的这次提交');
      assert.equal(String(rows[0].children), hintText(rig, 'answer', true), '行仍是「无法确认…… · 题干」＋核对句');
      assert.equal(body.children[body.children.length - 1], rows[0], '孤儿行是条目容器的最后一个子节点');
      assert.equal(body.children[0]?.props?.className, 'ats-ask-hintslot', '标题行下的状态格仍在最前');
      assert.equal(body.children[1]?.type, rig.product.AskItem, 'q2 题卡紧跟状态格，未被孤儿行挤后');
      assert.deepEqual(pathsOf(panel), before, 'q2 题卡与提交／不答／加时三按钮的结构位置不变');
      assert.equal(rig.model.store.getSnapshot().panelCollapsedBySession.s1, false, '提示行出现不改面板开合');
    } finally {
      rig.model.dispose();
    }
    // 末题离场：面板此前已由用户收起——只剩孤儿状态时不自行展开，用户展开后才看到行。
    const rig2 = await makeAskPanelRig();
    try {
      const q1 = rig2.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
      rig2.renderPanel('s1');
      await rig2.resolve(deliveredFrame([q1]));
      rig2.plan('answer', { hang: true });
      rig2.renderItem(rig2.itemEl('q1').props);
      const p2 = itemParts(rig2);
      p2.pickFirst();
      p2.submit().props.onClick();
      await rig2.flush();
      rig2.model.actions.togglePanel('s1', true);
      assert.equal(rig2.model.store.getSnapshot().panelCollapsedBySession.s1, true, '前置：面板已收起');
      await rig2.pollAndResolve(deliveredFrame([]));
      clock.advance(rig2.product.ASK_UNCONFIRMED_HINT_MS);
      await rig2.fireAllTimers();
      const collapsedPanel = rig2.assertPanelWithAnnouncer(rig2.renderPanel('s1'), '末题离场、面板收起');
      assert.deepEqual(askChildShape(collapsedPanel), ['ats-ask-headrow'], '收起时只有标题行，条目区不渲染');
      assert.equal(panelBodyOf(collapsedPanel), undefined, '末题离场后不自行展开条目区');
      assert.equal(rig2.model.store.getSnapshot().panelCollapsedBySession.s1, true, '面板仍是收起态');
      // 用户手动展开：孤儿行作为唯一的结果行排在末尾（此处也就是状态格之后）。
      rig2.model.actions.togglePanel('s1', false);
      const expandedBody = panelBodyOf(rig2.assertPanelWithAnnouncer(rig2.renderPanel('s1'), '手动展开'));
      assert.equal(expandedBody.children.at(-1)?.props['data-note-kind'], 'checking', '手动展开后孤儿行仍在末尾');
      assert.equal(expandedBody.children.at(-1)?.props['data-op'], rig2.actionLog.answer[0].operationId);
    } finally {
      rig2.model.dispose();
    }
  } finally {
    clock.restore();
  }
});

test('J82d（ASK-ACTION-FEEDBACK-01）：题在途期间离场、回执 gone——面板级的等待提示换成「这道题已无法在面板里处理。」行并播报，不登记成功确认行、不留故障；不带与带 undelivered 两种回执、作答与不答同一行，gone 后立即补读，「知道了」消除（需求 4.2.5、4.4、5.7.7）', async () => {
  // 反例：gone 只撤销在途登记——孤儿提示行随登记消失，面板上没有任何结果，读屏
  // 停在「正在核对结果。」。另一页签把同一道题答掉或标不答（批次里还有别的题，
  // 记录仍在）是不带 undelivered 的 gone；整批出列是带 undelivered 的 gone。
  const clock = useFakeClock();
  const variants = [
    { label: '作答·他处已落定', action: 'answer', value: { outcome: 'gone' } },
    { label: '作答·记录缺席', action: 'answer', value: { outcome: 'gone', undelivered: true } },
    { label: '不答·他处已落定', action: 'ignore', value: { outcome: 'gone' } }
  ];
  try {
    for (const variant of variants) {
      const { label, action, value } = variant;
      const rig = await makeAskPanelRig();
      try {
        const { key } = await holdAction(rig, action);
        // 这道题在他处落定：下一帧它离开列表，在途登记成孤儿；7 秒后面板出提示行。
        await rig.pollAndResolve(deliveredFrame([]));
        assert.equal(rig.itemEl('q1'), undefined, `${label}：前置——题已离场`);
        await backdate(rig, key, rig.product.ASK_UNCONFIRMED_HINT_MS);
        const hint = panelLevelRowsOf(rig, 's1', 'ats-ask-note');
        assert.equal(hint.length, 1, `${label}：前置——面板级提示行在场`);
        assert.equal(rowText(hint[0]), hintText(rig, action, true), `${label}：前置——「无法确认……」＋题干＋核对句`);
        assert.equal(resultAnnounceOf(rig), hintText(rig, action, true), `${label}：前置——提示行已播报`);
        const readsBefore = rig.stateSubmissions.length;
        rig.settleHeld(action, { resolve: { ok: true, value } });
        await rig.flush();
        const snapshot = rig.model.store.getSnapshot();
        assert.equal(snapshot.pendingByQuestion[key], undefined, `${label}：在途登记撤销`);
        assert.deepEqual(snapshot.undelivered,
          [{ batchId: 'b1', questionId: 'q1', question: '题 q1', sessionId: 's1', kind: action }],
          `${label}：记入未送达名单（复合键、带会话与动作分档）`);
        assert.equal(snapshot.askConfirmations.length, 0, `${label}：不登记成功确认行——他处的结算不归给本操作`);
        assert.equal((snapshot.actionFaults ?? []).length, 0, `${label}：不落故障`);
        assert.equal(rig.stateSubmissions.length, readsBefore + 1, `${label}：gone 后立即补读一次`);
        await rig.resolve(deliveredFrame([]));
        const failed = panelLevelRowsOf(rig, 's1', 'ats-ask-failed');
        assert.equal(failed.length, 1, `${label}：面板级结果行恰一条`);
        assert.equal(rowText(failed[0]), rig.en['ask.gone'] + ' · 题 q1 ' + rig.en['ask.goneReply'] + ' ',
          `${label}：行＝这道题已无法在面板里处理。＋题干＋原会话出路句`);
        assert.equal(failed[0].children.length, 2, `${label}：行尾是「知道了」按钮`);
        assert.equal(String(failed[0].children[1].children), rig.en['ask.dismissLost'], `${label}：按钮文字「知道了」`);
        assert.equal(panelLevelRowsOf(rig, 's1', 'ats-ask-note').length, 0, `${label}：等待提示与确认行都不在场`);
        assert.equal(resultAnnounceOf(rig), rig.en['ask.gone'] + ' · 题 q1', `${label}：结果行已播报`);
        rig.findByClass(failed[0], 'ats-ask-dismiss').props.onClick();
        await rig.flush();
        assert.equal(rig.model.store.getSnapshot().undelivered.length, 0, `${label}：「知道了」消除名单条目`);
        // 无题、无名单、无故障：面板收起，只剩播报区。
        rig.assertAnnouncerOnly(rig.renderPanel('s1'), `${label}：「知道了」消除后`);
      } finally {
        rig.model.dispose();
      }
    }
  } finally {
    clock.restore();
  }
});

test('J82e（ASK-ACTION-FEEDBACK-01）：重查得到 gone——已接受而结局是 gone、未送达而回执是 gone 两种口径都不出成功确认行、不播报「回答已提交。」，与直接回执同款记未送达名单、播报结果行，并立即补读（题卡随补读离场，结果行留在面板级、不重播）；结局 delivered 的 accepted 照常出确认行且不补读', async () => {
  // 反例：重查只看终局状态——服务端把 gone 也记为 accepted，另一页签答掉的题在本
  // 页签被报成「回答已提交。」，而直接回执对同一事实却什么都不显示；重查分支还
  // 漏了补读，题卡留在列表里直到下一次定时轮询。
  const clock = useFakeClock();
  const goneRowText = (rig) => rig.en['ask.gone'] + ' · 题 q1 ' + rig.en['ask.goneReply'] + ' ';
  const variants = [
    { label: 'accepted＋gone（题已在他处落定）', receipt: { state: 'accepted', receipt: { outcome: 'gone' } } },
    { label: 'undelivered＋gone＋undelivered:true（记录缺席）', receipt: { state: 'undelivered', receipt: { outcome: 'gone', undelivered: true } } }
  ];
  try {
    for (const variant of variants) {
      const { label, receipt } = variant;
      const rig = await makeAskPanelRig();
      try {
        const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
        rig.renderPanel('s1');
        await rig.resolve(deliveredFrame([q1]));
        const snapshot = () => rig.model.store.getSnapshot();
        const announceSeq = () => snapshot().resultAnnounce.s1?.seq;
        rig.plan('answer', {});
        rig.renderItem(rig.itemEl('q1').props);
        const p = itemParts(rig);
        p.pickFirst();
        p.submit().props.onClick();
        await rig.flush();
        const opId = rig.actionLog.answer.at(-1).operationId;
        const readsBefore = rig.stateSubmissions.length;
        await recheck(rig, opId, receipt, [q1]);
        assert.equal(snapshot().askConfirmations.length, 0, `${label}：不出成功确认行——他处的结算不归给本操作`);
        assert.deepEqual(snapshot().undelivered,
          [{ batchId: 'b1', questionId: 'q1', question: '题 q1', sessionId: 's1', kind: 'answer' }],
          `${label}：记入未送达名单（与直接回执同款）`);
        assert.equal(snapshot().pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined, `${label}：在途撤销`);
        assert.deepEqual(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').map(rowText), [goneRowText(rig)],
          `${label}：补读兑现前，面板行与直接回执同文`);
        assert.equal(resultAnnounceOf(rig), rig.en['ask.gone'] + ' · 题 q1', `${label}：播报结果行，不是「回答已提交。」`);
        assert.equal(resultAnnounceOf(rig).includes(rig.en['ask.submitted']), false, `${label}：播报里没有成功句`);
        const seq = announceSeq();
        assert.equal(rig.stateSubmissions.length, readsBefore + 2, `${label}：核对用的那次读取之外，立即补读一次`);
        // 补读帧里这道题已不在列表：题卡随这一帧离场，结果行留在面板级。
        await rig.resolve(deliveredFrame([]));
        assert.equal(rig.itemEl('q1'), undefined, `${label}：题卡随补读离场`);
        assert.deepEqual(panelLevelRowsOf(rig, 's1', 'ats-ask-failed').map(rowText), [goneRowText(rig)],
          `${label}：结果行留在面板级`);
        assert.equal(resultAnnounceOf(rig), rig.en['ask.gone'] + ' · 题 q1', `${label}：补读后结果行文字不变`);
        assert.equal(announceSeq(), seq, `${label}：同一行不重播`);
      } finally {
        rig.model.dispose();
      }
    }
    // 对照：accepted＋delivered 照常出确认行并播报成功句；它不是 gone，不补读。
    const rig = await makeAskPanelRig();
    try {
      const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
      rig.renderPanel('s1');
      await rig.resolve(deliveredFrame([q1]));
      rig.plan('answer', {});
      rig.renderItem(rig.itemEl('q1').props);
      const p = itemParts(rig);
      p.pickFirst();
      p.submit().props.onClick();
      await rig.flush();
      const readsBefore = rig.stateSubmissions.length;
      await recheck(rig, rig.actionLog.answer.at(-1).operationId, { state: 'accepted', receipt: { outcome: 'delivered' } }, [q1]);
      assert.equal(rig.model.store.getSnapshot().askConfirmations.length, 1, 'accepted＋delivered：出确认行');
      assert.equal(resultAnnounceOf(rig), rig.en['ask.submitted'], 'accepted＋delivered：播报「回答已提交。」');
      assert.equal(rig.stateSubmissions.length, readsBefore + 1,
        'accepted＋delivered：核对那次读取之外不补读——补读只在两种 gone 口径发生');
    } finally {
      rig.model.dispose();
    }
  } finally {
    clock.restore();
  }
});

test('J82f（ASK-ACTION-FEEDBACK-01）：丢失名单行进结果播报——回执 failed 记入的与 state().lost 并入的「回答未送达。」行出现时都播报行首的事实句与题干，按「知道了」消除不产生新的播报（需求 5.7.7）', async () => {
  // 反例：结果播报只算确认行、在途行与故障行——名单行只在视觉上出现，读屏用户
  // 不知道作答没送达。
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    rig.plan('answer', { resolve: { ok: true, value: { outcome: 'failed' } } });
    rig.renderItem(rig.itemEl('q1').props);
    const p = itemParts(rig);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    const seqOf = () => rig.model.store.getSnapshot().resultAnnounce.s1?.seq;
    const row = rig.findByClass(rig.renderPanel('s1'), 'ats-ask-failed');
    assert.ok(row !== undefined && row !== null, '前置——丢失名单行在场');
    assert.equal(rowText(row), rig.en['ask.lostAnswer'] + ' · 题 q1 ', '前置——行＝事实句＋题干');
    assert.equal(resultAnnounceOf(rig), rig.en['ask.lostAnswer'] + ' · 题 q1', '名单行出现即播报事实句与题干');
    const seq = seqOf();
    assert.ok(seq >= 1, '前置——播报序号已推进');
    rig.findByClass(row, 'ats-ask-dismiss').props.onClick();
    await rig.flush();
    assert.equal(rig.model.store.getSnapshot().lostAnswers.length, 0, '「知道了」消除名单条目');
    assert.equal(seqOf(), seq, '消除不产生新的播报');
    // 服务端 state().lost 一档（竞态补醒失败名单随轮询并入）：同一句、同样播报。
    await rig.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [], lost: [
      { batchId: 'b2', questionId: 'q9', question: '题 q9', sessionId: 's1' }
    ] } });
    const serverRow = rig.findByClass(rig.renderPanel('s1'), 'ats-ask-failed');
    assert.ok(serverRow !== undefined && serverRow !== null, 'state().lost 并入的丢失行在场');
    assert.equal(rowText(serverRow), rig.en['ask.lostAnswer'] + ' · 题 q9 ', '并入的丢失行＝事实句＋题干（恒按作答档）');
    assert.equal(resultAnnounceOf(rig), rig.en['ask.lostAnswer'] + ' · 题 q9', '并入的丢失行出现即播报事实句与题干');
    assert.ok(seqOf() > seq, '并入的行推进播报序号');
  } finally {
    rig.model.dispose();
  }
});

test('J82g（ASK-ACTION-FEEDBACK-01）：同一道题只留一行——先 failed 后 gone 时未送达行替换丢失行，该题的键进已消除集，服务端丢失名单随后仍列出该题也不并回（未送达行在场时与「知道了」消除之后都一样）；未送达行在场时本地 failed 不再给这道题记丢失行', async () => {
  // 反例：两个名单各记各的——同一道题先出「回答未送达。」，重试遇到 gone 又出
  // 「这道题已无法在面板里处理。」，两行各带「知道了」；下一轮轮询还把丢失行并回来。
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 9000, [{ label: 'a' }]);
    const q3 = rig.it('b1', 'q3', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2, q3]));
    const snapshot = () => rig.model.store.getSnapshot();
    const lostIds = () => snapshot().lostAnswers.map((lost) => lost.questionId);
    const undeliveredIds = () => snapshot().undelivered.map((und) => und.questionId);
    const serverLost = (question) => ({ batchId: 'b1', questionId: question.questionId, question: question.question, sessionId: 's1' });
    const submit = async (questionId, value) => {
      rig.plan('answer', { resolve: { ok: true, value } });
      rig.renderItem(rig.itemEl(questionId).props);
      const p = itemParts(rig);
      p.pickFirst();
      p.submit().props.onClick();
      await rig.flush();
    };
    // ① q1 这次迟到投递失败：丢失行在场，题仍在列表。
    await submit('q1', { outcome: 'failed' });
    assert.deepEqual(lostIds(), ['q1'], '前置：failed 记入丢失名单');
    // ② 重试，题已在他处落定：未送达行替换丢失行，面板上这道题只剩一行。
    await submit('q1', { outcome: 'gone' });
    assert.deepEqual(lostIds(), [], 'gone 后：同一道题的丢失行被未送达行替换');
    assert.deepEqual(undeliveredIds(), ['q1'], 'gone 后：未送达名单一条');
    assert.deepEqual(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').map(rowText),
      [rig.en['ask.gone'] + ' · 题 q1 ' + rig.en['ask.goneReply'] + ' '], '面板上这道题只有未送达行');
    // ③ 补读前的旧帧短暂带回这道题：未送达行在场，本地 failed 不再记丢失行。
    await rig.pollAndResolve(deliveredFrame([q1, q2, q3]));
    await submit('q1', { outcome: 'failed' });
    assert.deepEqual(lostIds(), [], '未送达行在场：本地 failed 不记丢失行');
    assert.deepEqual(undeliveredIds(), ['q1'], '未送达行保持');
    // ④ 先 gone 的 q3：服务端丢失名单（另一页签的补醒失败账）随后列出它，不并入；q2 的照常并入。
    await submit('q3', { outcome: 'gone' });
    await rig.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q2],
      lost: [serverLost(q3), serverLost(q2), { batchId: 'b1', questionId: 'q4', question: '题 q4', sessionId: 's1' }] } });
    assert.deepEqual(undeliveredIds(), ['q1', 'q3'], '两道题各一条未送达');
    assert.deepEqual(lostIds(), ['q2', 'q4'], '服务端名单：q3 不并入，q2 与不在列表的 q4 照常并入');
    // 离场名单行同属 detachedRows：q2 仍在线（丢失行落在它自己的状态格），q1、q3
    // 的未送达行与 q4 的丢失行都已离场——三行都排在 q2 题卡之后，不插到仍在场的
    // 题之前。两个名单、两个分支（undelivered／lost）都走同一末尾目标。
    const listBody = panelBodyOf(rig.assertPanelWithAnnouncer(rig.renderPanel('s1'), '离场名单行'));
    const listCardAt = listBody.children.findIndex((child) => child?.type === rig.product.AskItem
      && child.props.item.questionId === 'q2');
    const listRowAts = listBody.children
      .map((child, index) => (child?.props?.className === 'ats-ask-failed' ? index : -1))
      .filter((index) => index >= 0);
    assert.ok(listCardAt >= 0, '前置：q2 题卡仍在场');
    assert.equal(listRowAts.length, 3, '前置：两条离场未送达行与一条离场丢失行都在面板级');
    assert.ok(listRowAts.every((index) => index > listCardAt), '两个名单的离场行都排在仍在场的题卡之后');
    // ⑤ 「知道了」消除未送达行之后：这道题的丢失行不回弹（两道题都是）。
    rig.model.actions.dismissUndelivered('b1', 'q3');
    await rig.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q2], lost: [serverLost(q3)] } });
    assert.deepEqual(undeliveredIds(), ['q1'], 'q3 的未送达行已消除');
    assert.deepEqual(lostIds(), ['q2', 'q4'], '消除后 q3 的丢失行不回弹（q4 的丢失行保留）');
    rig.model.actions.dismissUndelivered('b1', 'q1');
    await rig.pollAndResolve({ ok: true, value: { serverNow: 5000, items: [q2], lost: [serverLost(q1)] } });
    assert.deepEqual(undeliveredIds(), [], 'q1 的未送达行已消除');
    assert.deepEqual(lostIds(), ['q2', 'q4'], '消除后 q1 的丢失行不回弹（q4 的丢失行保留）');
  } finally {
    rig.model.dispose();
  }
});

test('J82h（ASK-ACTION-FEEDBACK-01）：重查得到未送达而没有 gone 标记——按没送达的答案记丢失行并播报，题卡留在列表里可重试，核对那次读取之外不补读（补读只在两种 gone 口径发生，设计 §4.3）', async () => {
  // 对照 J82e：两种 gone 口径核对后补读，是为了让仍在列表里的题卡随下一帧离场；这一
  // 档题仍可作答、由用户重试，这一帧就是刚读到的列表，再读一次只多一次往返。
  const rig = await makeAskPanelRig();
  try {
    const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1]));
    rig.plan('answer', {});
    rig.renderItem(rig.itemEl('q1').props);
    const p = itemParts(rig);
    p.pickFirst();
    p.submit().props.onClick();
    await rig.flush();
    const readsBefore = rig.stateSubmissions.length;
    await recheck(rig, rig.actionLog.answer.at(-1).operationId, { state: 'undelivered' }, [q1]);
    const snapshot = rig.model.store.getSnapshot();
    assert.deepEqual(snapshot.lostAnswers.map((lost) => lost.questionId), ['q1'], '记入丢失名单（与直接回执的 failed 同款）');
    assert.equal(snapshot.undelivered.length, 0, '不记未送达名单');
    assert.equal(snapshot.askConfirmations.length, 0, '不出确认行');
    assert.equal(snapshot.pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined, '在途撤销');
    const row = rig.findByClass(rig.renderPanel('s1'), 'ats-ask-failed');
    assert.ok(row !== undefined && row !== null, '丢失名单行在场');
    assert.equal(rowText(row), rig.en['ask.lostAnswer'] + ' · 题 q1 ', '行＝事实句＋题干');
    assert.equal(resultAnnounceOf(rig), rig.en['ask.lostAnswer'] + ' · 题 q1', '名单行出现即播报事实句与题干');
    assert.ok(rig.itemEl('q1') !== undefined, '题卡仍在列表');
    assert.notEqual(itemParts(rig).submit(rig.renderItem(rig.itemEl('q1').props)).props.disabled, true, '提交按钮可重试');
    assert.equal(rig.stateSubmissions.length, readsBefore + 1, '核对那次读取之外不补读——补读只在两种 gone 口径发生');
  } finally {
    rig.model.dispose();
  }
});

test('J82i（ASK-LATE-DELIVERY-RECEIPT-01）：直接回执丢失后重查得到「未送达＋投递失败」回执——与直接回执同款记丢失行、撤销在途、不出确认行也不转无法确认，题卡留在列表可重试', async () => {
  // 服务端对确定没送达的迟到投递落 undelivered 终局并带 {outcome:'failed'}；面板
  // 读到这一形态时须给出可重试的未送达结果，不能继续显示「正在核对结果。」。
  const clock = useFakeClock();
  try {
    const rig = await makeAskPanelRig();
    try {
      const q1 = rig.it('b1', 'q1', 's1', 9000, [{ label: 'a' }]);
      rig.renderPanel('s1');
      await rig.resolve(deliveredFrame([q1]));
      rig.plan('answer', {});
      rig.renderItem(rig.itemEl('q1').props);
      const p = itemParts(rig);
      p.pickFirst();
      p.submit().props.onClick();
      await rig.flush();
      const opId = rig.actionLog.answer.at(-1).operationId;
      // 直接回执迟迟不到：在途保留，满提示时点题下出中性的核对行。
      clock.advance(rig.product.ASK_UNCONFIRMED_HINT_MS + 1);
      await rig.fireAllTimers();
      assert.equal(String(itemParts(rig).note(rig.renderItem(rig.itemEl('q1').props)).children), hintText(rig, 'answer'),
        '前置：题下出现「正在核对结果。」提示行');
      await recheck(rig, opId, { state: 'undelivered', receipt: { outcome: 'failed' } }, [q1]);
      const snapshot = rig.model.store.getSnapshot();
      assert.deepEqual(snapshot.lostAnswers.map((lost) => lost.questionId), ['q1'], '记入丢失名单（可重试的未送达）');
      assert.equal(snapshot.undelivered.length, 0, '不记未送达名单（那是一道题一行里「无法处理」的口径）');
      assert.equal(snapshot.askConfirmations.length, 0, '不出确认行');
      assert.equal(snapshot.pendingByQuestion[pendingKey('s1', 'b1', 'q1')], undefined, '在途撤销');
      assert.deepEqual(faultsOf(snapshot, 'answer', 'b1', 'q1'), [], '无故障——不转「无法确认」，已知失败就按已知失败处理');
      assert.equal(itemParts(rig).note(rig.renderItem(rig.itemEl('q1').props)), undefined, '核对提示行撤下');
      const row = rig.findByClass(rig.renderPanel('s1'), 'ats-ask-failed');
      assert.ok(row !== undefined && row !== null, '丢失行在场');
      assert.equal(rowText(row), rig.en['ask.lostAnswer'] + ' · 题 q1 ', '行＝事实句＋题干');
      assert.ok(rig.itemEl('q1') !== undefined, '题卡仍在列表');
      assert.notEqual(itemParts(rig).submit(rig.renderItem(rig.itemEl('q1').props)).props.disabled, true, '提交按钮可重试');
    } finally {
      rig.model.dispose();
    }
  } finally {
    clock.restore();
  }
});

test('J83a（ASK-ACTION-RECEIPT-022）：加时的只读重查与直接回执同一结果——重查证实延长数为 0 时同样显示「本会话没有还在等待回答的问题。」行，延长数大于 0 清行；重查兑现后在途撤销、按钮恢复，再点即发新请求', async () => {
  // 反例：重查分支对加时一律清行——直接回执 extended:0 有行，同一事实经重查到达却
  // 什么都不显示；面板上没有在窗题时连面板都收起，用户无从知道这次点击的结果。
  const cases = [
    { label: '延长数 0', receipt: { state: 'accepted', receipt: { extended: 0 } }, row: true },
    { label: '延长数 1', receipt: { state: 'accepted', receipt: { extended: 1 } }, row: false }
  ];
  for (const one of cases) {
    const rig = await makeAskPanelRig();
    try {
      const q1 = rig.it('b1', 'q1', 's1', 90_000);
      rig.renderPanel('s1');
      await rig.resolve(deliveredFrame([q1]));
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const done = new Promise((resolve) => {
        rig.plan('extend', { resolve: gate });
        rig.model.actions.extendSession('s1', resolve);
      });
      release(undefined);
      await done;
      await rig.flush();
      const opId = rig.actionLog.extend[0].operationId;
      assert.equal(rig.model.store.getSnapshot().pendingExtendBySession.s1, opId, `${one.label}：前置——回执不明，在途保留`);
      await recheck(rig, opId, one.receipt, [q1]);
      const snapshot = rig.model.store.getSnapshot();
      assert.equal(snapshot.pendingExtendBySession.s1, undefined, `${one.label}：重查兑现后在途撤销`);
      assert.deepEqual(faultsOf(snapshot, 'extend', null, null).map((fault) => fault.kind),
        one.row ? ['no-waiting'] : [], `${one.label}：故障账与直接回执同款`);
      const btn = () => rig.findByClass(rig.renderPanel('s1'), 'ats-ask-extend');
      assert.equal(btn().props['aria-disabled'], undefined, `${one.label}：按钮恢复可用`);
      assert.equal(btn().props['data-locked'], undefined, `${one.label}：没有锁定标注`);
      assert.deepEqual(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed').map(rowText),
        one.row ? [rig.en['ask.extendNoWaiting']] : [], `${one.label}：结果行与直接回执同款`);
      // 动作立即可按结果继续：再点发的是新请求，旧结果行随新请求撤除。
      rig.plan('extend', { resolve: { ok: true, value: { extended: 1 } } });
      btn().props.onClick();
      await rig.flush();
      assert.equal(rig.actionLog.extend.length, 2, `${one.label}：确认后动作立即可用`);
      assert.deepEqual(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed'), [], `${one.label}：旧结果行随新请求撤除`);
    } finally {
      rig.model.dispose();
    }
  }
});

test('J83b（ASK-FEEDBACK-ACCESS-01／ASK-CONNECTION-LOCK-022）：深色主题 12px 错误文字提亮到 4.5:1 以上而弱化出路行不跟着提亮；等待阶段锁住的按钮外观可辨；键盘关闭「知道了」把焦点交给面板标题、触摸式关闭不抢焦点；读取失败时提示行只保留已核准的未确认句，不另造离线核对句', async () => {
  // 反例：深色主题照用宿主错误色（约 3.68:1）；被互斥锁住的另一个按钮外观与可用态
  // 相同；关闭结果后焦点落回页面；读取已失败仍写「正在核对结果。」
  const clock = useFakeClock();
  const rig = await makeAskPanelRig();
  try {
    const css = rig.product.ASK_CSS;
    assert.match(css,
      /body\[data-ds-dark-theme\] \.ats-ask-failed:not\(\.ats-ask-howto\)\{color:color-mix\(in srgb,var\(--dsw-alias-state-error-primary\) 65%,white\)\}/,
      '深色主题错误行向白色掺 35%（对宿主深色底约 5.5:1）');
    assert.match(css,
      /body\[data-ds-dark-theme\] \.ats-ask-reason\[data-tone='error'\]\{color:color-mix\(in srgb,var\(--dsw-alias-state-error-primary\) 65%,white\)\}/,
      '深色主题的就近原因行同款提亮');
    assert.match(css, /\.ats-ask-failed\{color:var\(--dsw-alias-state-error-primary\);font-size:12px/,
      '错误行仍是 12px（提亮针对小字）');
    assert.match(css,
      /\.ats-ask-submit\[data-locked='waiting'\],\.ats-ask-skip\[data-locked='waiting'\],\.ats-ask-extend\[data-locked\]\{opacity:\.5;cursor:not-allowed\}/,
      '等待阶段与转档后的锁定都降不透明度并显示禁用光标');
    // 12px 普通文字统一用次要文字色（VIS-CONTRAST-01）：出路行、到期／补答说明、
    // 空态与选项说明都不再使用浅底约 3.7:1 的 tertiary。
    for (const [selector, label] of [
      ['.ats-ask-howto', '出路行'],
      ['.ats-ask-left', '期限行'],
      ['.ats-ask-latenote', '补答说明'],
      ['.ats-ask-empty', '空态行'],
      ['.ats-ask-optdesc', '选项说明']
    ]) {
      const escaped = selector.replace(/\./g, '\\.');
      assert.match(css, new RegExp(`${escaped}\\{[^}]*color:var\\(--dsw-alias-label-secondary\\)`),
        `${label}用次要文字色（12px 达到 4.5:1）`);
      assert.doesNotMatch(css, new RegExp(`${escaped}\\{[^}]*color:var\\(--dsw-alias-label-tertiary\\)`),
        `${label}不得回退到 tertiary`);
    }
    // 两道题各留一条「未发出」结果（请求同步拒绝＝确定没发出）。
    const q1 = rig.it('b1', 'q1', 's1', 90_000, [{ label: 'a' }]);
    const q2 = rig.it('b1', 'q2', 's1', 90_000, [{ label: 'a' }]);
    rig.renderPanel('s1');
    await rig.resolve(deliveredFrame([q1, q2]));
    rig.plan('ignore', { throwSync: true });
    for (const qid of ['q1', 'q2']) {
      rig.renderItem(rig.itemEl(qid).props);
      itemParts(rig).skip().props.onClick();
    }
    await rig.flush();
    // 键盘自然顺序：名单/故障行在本题的状态格里（动作行之后），从本题的按钮继续
    // Tab 即到「知道了」，不必 Shift+Tab 回到面板前部。
    const card2 = rig.renderItem(rig.itemEl('q2').props);
    const slot2 = askSlotOf(card2);
    assert.deepEqual(slot2.rowsOf(), [['not-sent', rig.en['ask.notSent.ignore'] + ' ' + rig.en['ask.retry.ignore']]],
      '前置：未发出的结果落在本题状态格里');
    assert.ok(askChildShape(card2).indexOf('ats-ask-hintslot')
      > askChildShape(card2).indexOf('ats-ask-row'), '状态格排在动作行之后（自然 Tab 顺序）');
    const dismissOf = (qid) => {
      const tree = rig.renderItem(rig.itemEl(qid).props);
      const button = rig.findByClass(tree, 'ats-ask-dismiss');
      assert.ok(button !== undefined, `${qid}：未发出行带「知道了」`);
      return button;
    };
    await rig.withDocument(async (doc) => {
      const title = rig.focusable('ats-ask-title-s1');
      // 触摸式关闭：焦点不在按钮上，不抢焦点；题卡与面板都留下。
      doc.activeElement = doc.body;
      dismissOf('q1').props.onClick({ currentTarget: { id: 'touch-dismiss' } });
      await rig.flush();
      assert.deepEqual(rig.focusLog, [], '焦点不在按钮上：关闭不调用 focus()');
      assert.ok(rig.itemEl('q1') !== undefined, '关闭后题卡仍在面板里');
      // 键盘激活：行卸载前把焦点交给面板标题，留在面板内继续处理。
      const keyboardButton = { id: 'keyboard-dismiss' };
      doc.activeElement = keyboardButton;
      dismissOf('q2').props.onClick({ currentTarget: keyboardButton });
      await rig.flush();
      assert.deepEqual(rig.focusLog, ['ats-ask-title-s1'], '键盘关闭：焦点交给面板标题');
      assert.equal(doc.activeElement, title, '焦点落在面板标题替身上');
    });
    assert.deepEqual(rig.allByClass(rig.renderPanel('s1'), 'ats-ask-failed'), [], '两条结果都被「知道了」收起');
    // 读取失败：提示行只保留需求 5.7.7 行 863 的未确认句；行 864 的核对句只在确有
    // 只读核对进行时出现，离线状态由面板行 842 的读取失败句承担。下面的期望值按
    // 需求原文独立转录，不读产品词典，避免用实现证明实现。
    const approvedCallFailed = 'Couldn’t confirm whether the answer was delivered.';
    const approvedChecking = 'Checking the result.';
    const approvedStateFailed = 'Couldn’t refresh pending questions.';
    const approvedSubmitBlocked = 'Answers can’t be submitted right now.';
    const { key } = await holdAction(rig);
    await rig.pollAndResolve({ ok: false, error: { code: 'gateway/internal', message: 'boom' } });
    const aged = await agedCard(rig, key, rig.product.ASK_UNCONFIRMED_HINT_MS);
    const noteText = rig.textsOf(aged.note());
    assert.ok(noteText.includes(approvedCallFailed), `读取失败：提示行保留未确认句（实得：${noteText}）`);
    assert.equal(noteText.includes(approvedChecking), false, '读取失败：没有核对在进行，不写「正在核对结果」');
    assert.equal(noteText.includes('once the connection is back'), false,
      '读取失败：不得自拟「连接恢复后自动核对」句（需求表无此原文）');
    const panelText = rig.textsOf(rig.renderPanel('s1'));
    assert.ok(panelText.includes(approvedStateFailed), '读取失败：面板用需求行 842 的读取失败句');
    assert.ok(panelText.includes(approvedSubmitBlocked), '读取失败：提交关闭句用需求行 844 原文');
    assert.equal(panelText.includes('You can still choose or write an answer now and submit it later.'), false,
      '读取失败：不得追加需求表外的仍可填写句');
    rig.renderItem(rig.itemEl('q1').props);
    assert.equal(itemParts(rig).submit().props.disabled, true, '读取失败：提交仍原生禁用');
  } finally {
    rig.model.dispose();
    clock.restore();
  }
});
