/**
 * 提问接管单测（需求 §4 提问接管与待答交互，判据 J1–J24 + E1–E8 + 变异）。
 *
 * ## 这条需求修的是什么
 *
 * 根 Agent 发 `ask_user_question` 时，人不在浏览器前 ⇒ 问题悬空到会话超时。需求 §4
 * 让本包两预设的提问在开关打开时浮上全局待答界面：窗口内作答原样回流、窗口耗尽
 * 按空答案集放行（不代答；未答与不答走独立的结算系统通知）、迟到作答以**通知形**（自声明 `source.kind` +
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
 * | J7 到期放行（en/zh） | 漏发空答案集/代答/写占位 ⇒ 模型卡死或谎报用户选择 |
 * | J8 等待中 abort 形状 | ASK_ABORTED 被退回的答案集盖过 ⇒ 中止语义丢失 |
 * | J9 超时后 abort 无操作 | 监听器泄漏 ⇒ 悬空抛错或重复注入 |
 * | J10 齐答撤定时器、无双结 | 双结 ⇒ 两个 resolve 竞速，answers 互相覆盖 |
 * | J11 迟到作答 followup 恰一次、通知形、正文自含题目内容 | steer/inject 通道/重复注入/题目内容缺字段 ⇒ 插话判定误命中、死信、压缩后模型失忆 |
 * | J12 迟到忽略模板（自含题目内容） | 模板漂移 ⇒ 注入正文与词典脱钩 |
 * | J13 窗口内忽略 windowSkip | 忽略不回流 ⇒ 模型看不见「选择不答」 |
 * | J14 state() 形状与递减 | 轮询数据形状漂移 ⇒ 客户端白屏 |
 * | J15 wire 对账 + 单层包裹 | 双重包裹 ⇒ 宿主收到 `{submission:{submission}}` |
 * | J16 座位只换呈现层 | 座位枚举漏进宿主管线 ⇒ J16 违约 |
 * | J17 卸载交还 next()；已结批不再交还 | 卸载吞批次/晚调 next ⇒ 悬死或幻影原生卡 |
 * | J18 客户端模型：准入控制/轮询/裸传/失败路径 | 包裹漂移、failed 静默 ⇒ 迟到答案无声丢失 |
 * | J19 座位渲染条件 + lostAnswers 计入 | 关/空/错座不消隐，报错名单永不显示 |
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
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
const { AskBatchRegistry, AskTakeoverService, shouldTakeover, readSessionPreset,
  makeAskOperationId, resolveAskHostVersion, askHostVersionFromEntry, operationCreatedAt } = askModule ?? {};
const { isPresetBound } = await loadOfflineSafe('../lib/descriptions.js');
const { applyHostHalf } = hostModule ?? {};
const hostTest = await hostTestFor('../lib/ask-takeover.js', '../lib/host.js');
// R30 探针判读本体与来源常量（判读本体在零依赖模块 lib/ask-constants.mjs）——离线照常跑。
// ASK_STATUS_SOURCE 只从宿主半边取时离线为 undefined，R30 判读会把结构化通知
// 整体当成非状态通知而误红。
import { askTimeoutNoticeOf, askTargetOfItems, ASK_SESSION_PROTOCOL, ASK_STATUS_SOURCE } from '../lib/ask-constants.mjs';

const ROOT = resolve(import.meta.dirname, '..');

// 与运行时词典独立：逐字检查获准旧文，防止待批三句提前进入通知。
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
    session: { id },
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

/** 三服务替身（判定②④的取数来源；preset/roots/抛错全可配）。 */
function fakeServices(agent, {
  preset = 'dsh-async', roots = null, presetThrows = false, rootThrows = false
} = {}) {
  return {
    sessions: { get: (id) => (id === agent.id ? agent.session : undefined) },
    sessionProjections: { stateOf: (session, key) => {
      if (presetThrows) throw new Error('projection boom');
      return session.id === agent.id && key === 'agentPreset' ? preset : undefined;
    } },
    agents: roots === null ? undefined : { roots: () => {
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

/** 注册表快配：假 timer + 可变快照（默认窗口 5000 ms、en 档）；clock 可注入——
 * 固定时钟会让时延恒 0、判据无区分度。
 * `#onExpiry` 有真期限复验（需求 §4.3：未到 expiresAt 的触发只重挂不结清）——
 * 冻结在 1_000_000 的裸假钟会让到期回调永远判「未到」。默认 timer 因此带
 * **自走钟**：`fire()` 把假钟推到该次武装的到期时刻，旧 J 族（纯 fire 驱动
 * 到期）零迁移；显式注入 clock 的用例（E 族/K13 后继）不受影响。
 * emit 默认记进 `emitted` 数组（J22 事件判据）。 */
function makeRegistry({ timeoutMs = 5000, agentLang = 'en', timer, clock, createUserMessage: makeMessage } = {}) {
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
    now: clock ?? (() => fakeNow),
    ...(typeof makeMessage === 'function' ? { createUserMessage: makeMessage } : {})
  });
  return {
    registry,
    timer: registry.timer,
    emitted,
    clockNow: () => fakeNow,
    setSnapshot: (next) => { snapshot = next; }
  };
}

/** 服务写调用 envelope（ASK-SUBMISSION-SCOPE-01 判序 ⓪）：按服务世代＋假钟时刻
 * 生成合法载荷（操作 ID 的创建时刻必须落在注册表假钟的受理窗内——真 Date.now
 * 距假钟 1e6 差出天文数字会被 operation-expired 拒收）；extra 原样并入
 * （batchId/questionId/selected/custom/sessionId…）。 */
function envelopeOf(service, action, extra = {}, { createdAt, sessionId = 'session-abc123def0' } = {}) {
  return {
    action,
    sessionId: extra.sessionId ?? sessionId,
    operationId: extra.operationId ?? makeAskOperationId('t', createdAt ?? 1_000_000),
    generation: service.generation,
    ...extra
  };
}

class GatewayFixture { invoke() {} }
class AccessFixture { allows() {} decide() {} }
const capabilityServices = {
  typertGateway: new GatewayFixture(), remoteAccess: new AccessFixture(),
  typert: { lookups: { get: () => ({ parameter: 'session', wire: 'sessionId', resource: 'session',
    hostTypeSymbol: '@deepseek-ai/dsh-session#Session', wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
    resolve() {} }) } }
};

// Business scenarios exercise the Remote body with a test-only resolved Session and invocation.
// Authorization precedes that boundary in ask-official-auth.test.mjs, using actual Host classes.
function makeAskService(_ctx, registry) {
  const ctx = { reflect: { provide() {} }, get: () => ({ get: (id) => registry.sessionScopes.get(id)?.session }) };
  const service = new AskTakeoverService(ctx, registry, () => true);
  return new Proxy(service, { get(target, method) {
    if (!['state', 'answer', 'ignore', 'extend', 'receipts'].includes(method)) return Reflect.get(target, method);
    return (submission) => {
      const id = submission?.sessionId;
      if (typeof id === 'string' && id !== '' && !registry.sessionScopes.has(id)) {
        registry.sessionScopes.set(id, { session: { id }, sessionGeneration: 'fixture' });
      }
      const scope = registry.sessionScopes.get(id);
      const wire = submission && typeof submission === 'object' ? { protocol: ASK_SESSION_PROTOCOL,
        ...(method === 'receipts' ? { generation: target.generation } : {}), ...submission,
        sessionGeneration: scope?.sessionGeneration } : submission;
      ctx.invocation = { service: 'asyncToolsAsk', peer: { principal: { kind: 'owner' } },
        request: { namespace: 'async-tools-ask', method, args: { sessionId: id, submission: wire } } };
      return method === 'state' ? target.state() : target[method](scope?.session, wire);
    };
  } });
}

function mountListener({ timer, clock, config, services, askAuth = true }) {
  const f = fakeCtx();
  // 时钟挂在 timer 服务上（host 半边从 timer.now 可选读取——不新增 ctx 面）。
  if (clock !== undefined) timer.now = clock;
  // These listener tests drive user-facing deadlines, not maintenance.
  f.ctx.timer = { ...timer, timeout: (fn, ms) => ms === 60_000 ? () => {} : timer.timeout(fn, ms) };
  const injectFns = new Map();
  f.ctx.inject = (list, fn) => { injectFns.set(list.join(','), fn); };
  f.ctx.effect = () => () => {};
  // 注意：ask 配置必须走 applyHostHalf 的**第二参**——attachSnapshotSource 会用它
  // 重播种模块快照（先 seedSnapshot 会被这次覆盖成 toolName-only 的默认关档）。
  applyHostHalf(f.ctx, resolveConfig(config), askAuth === null ? undefined
    : { askAuthority: { Gateway: GatewayFixture, Access: AccessFixture } });
  if (askAuth !== null) injectFns.get('remoteAccess,typertGateway,typert')({ get: (key) => capabilityServices[key] });
  // Keep the existing fake-time batch indices independent of the lifecycle timer.
  timer.armed.splice(0, timer.armed.length);
  const askInject = injectFns.get('sessions,sessionProjections,agents');
  assert.ok(typeof askInject === 'function', 'ask 三服务子 scope 必须注册');
  let captured = null;
  askInject({
    ...(services ?? {}),
    on: (event, listener, opts) => { if (event === 'user-questions/request') captured = { event, listener, opts }; }
  });
  assert.ok(captured !== null, '子 scope 里必须挂 user-questions/request 监听');
  return captured;
}

// ── 判定序（J1–J5，经真实接线观察 next() 语义）────────────────────────────

hostTest('readSessionPreset＋isPresetBound（F3 范围判定基件，PRESET-BIND-01）：三态读取路径 + 名单匹配 + 失效安全方向＝关', () => {
  // 与 shouldTakeover 判定②同一条读取路径（sessions.get → stateOf('agentPreset')），
  // 供 lib/jobs.js 的 guardPresetFor／组稿纪律复用——三处口径必须一致。
  const scope = (preset, session = { id: 's1' }) => ({
    sessions: { get: (id) => (id === 's1' ? session : undefined) },
    sessionProjections: { stateOf: () => preset }
  });
  assert.equal(readSessionPreset(scope('dsh-async'), 's1'), 'dsh-async', '读得会话实际预设 id');
  assert.equal(readSessionPreset(scope('standard'), 's1'), 'standard', '非本包预设照常读得（匹配交名单）');
  assert.equal(readSessionPreset(scope('dsh-async'), 's-other'), undefined, '会话查无 ⇒ undefined');
  assert.equal(readSessionPreset({}, 's1'), undefined, '服务缺席 ⇒ undefined（失效安全＝关）');
  assert.equal(
    readSessionPreset({ sessions: { get: () => { throw new Error('boom'); } }, sessionProjections: {} }, 's1'),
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
  ).takeover, false, '计划评审批次 → 原生（R30 边界）');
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
  // J13：窗口内忽略 → windowSkip 文案进 answers（本批第二题）。
  registry.submitIgnore({ batchId: byQ.q2, questionId: 'q2' });
  assert.equal(timer.armed.length, 1, '接管武装恰一个定时器');
  assert.equal(timer.armed[0].cancelled, true, '齐答结清在同一同步段撤销定时器（防双结）');
  const answers = await pending;
  assert.deepEqual(answers, {
    answers: [
      { id: 'q1', selected: ['选项一'], custom: undefined }
    ]
  }, '混合真实作答＋窗口内跳过 ⇒ 只含真实答案项（§12.1；跳过状态由系统通知承载，statusCarrierOk）');
  const notice = agent.injectCalls.find((m) => m.source?.kind === 'async-tools-ask-status');
  assert.ok(notice !== undefined, '齐答结清同样交付结算系统通知（q2 忽略 → 独立载体在场）');
  assert.equal(notice.content[0].text,
    STATUS_TEXT.en.skip('q2'), '通知只含已核准的逐题状态原文');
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
    ['batchId', 'sessionId', 'sessionGeneration', 'questionId', 'question', 'options', 'multiSelect', 'receivedAt', 'expiresAt', 'phase'],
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
    '超时不代答（§12.1 未答题不出答案项——空答案集），不是被迟到提交改写'
  );
  const state = registry.stateItems();
  assert.equal(state.items[0].phase, 'expired', '批相转 expired——迟到作答入口仍可见');
});

// ── 超时与中止（J7/J8/J9）──────────────────────────────────────────────────

hostTest('J7：超时 → answers 只含真实作答（en/zh 两档；§12.1 未答题不出项）＋结算系统通知在场', async () => {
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
      `${agentLang}：部分作答 ⇒ 只含真实答案项（§12.1）`);
    const notice = agent.injectCalls.find((m) => m.source?.kind === 'async-tools-ask-status');
    assert.ok(notice !== undefined, `${agentLang}：结算系统通知在场（独立载体）`);
    assert.equal(notice.content[0].text, STATUS_TEXT[agentLang].timeout('q2'),
      `${agentLang}：只投递已核准的超时原文，含题号和题干`);
    assert.equal(notice.source.form, 'system-notice', `${agentLang}：form=system-notice（系统定性）`);
    assert.equal(notice.source.system, true, `${agentLang}：source 标系统（非用户发言形态）`);
  }
});

hostTest('J8：等待中 abort → ASK_ABORTED 形状拒绝，退回的答案集不出现', async () => {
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
  assert.equal(settled.answers.length, 0, '超时已放行（§12.1 整批未答＝空答案集，非失败）');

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
  assert.notEqual(message.source.kind, USER_MESSAGE_SOURCE, '与用户插话判定字面互斥（R12 不命中）');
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
  // 异说明按联合唯一（ASK-DUPLICATE-01 口径）放行，通知保留两条说明不合并。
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
  assert.equal(agent.followupCalls[0].source.kind, 'async-tools-ask-status', '先到的是状态通知（按批聚合一条）');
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
  // 状态通知（inject 路、空闲未领取）正常接受也登记待领观察——观察
  // 在 await pending 的微任务里先跑（agent 空闲），对账仍待领 → 补醒恰一条
  //（催领条，开新回合领取滞留件；这是末步竞态防护的**设计行为**，不断零）。
  assert.equal(agent.followupCalls.length, 1, '状态通知滞留（空闲未领取）→ 补醒恰一条（P2③ 正常接受也观察）');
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

hostTest('J12：迟到忽略 → 通知形正文 = ask.lateIgnore 模板；两通道不可接收 → failed 且题回滚可再投；调用抛错、收件箱可读且为空 → unconfirmed 且不回滚', async () => {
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

  // 通道不可接收（运行中 inject 缺失：交给宿主之前即可证未送达）：审计 + 回滚为
  // open + failed（ASK-LATE-FAILED-RETRY：未送达的题保持可再投，不伪装成「已有
  // 答案」）。调用抛错而无法核对收件箱的情形按无法确认处置，见 J25b。
  const broken = fakeAgent('s-broken');
  broken.inject = null;
  const pending2 = registry.take(makeRequest(broken, [Q('q3')]), broken);
  // 批 1 的 q2 仍 open——stateItems 混着两批的题，必须按 questionId 寻址。
  const q3Item = registry.stateItems().items.find((item) => item.questionId === 'q3');
  timer.fire(1);
  await pending2;
  assert.equal(
    registry.submitLate({ batchId: q3Item.batchId, questionId: 'q3', kind: 'answer', selected: [0] }),
    'failed', '通道不可接收返回 failed（调用方可上屏重试语义——重试即重新投递，设计 §4.4）'
  );
  assert.ok(
    registry.stateItems().items.some((item) => item.questionId === 'q3'),
    'failed 后 q3 仍 open（回轮询列表——失败不等于出列）'
  );

  // followup 不可接收（空闲通道）同样 failed：
  const broken2 = fakeAgent('s-broken2', { status: 'idle' });
  broken2.followup = null;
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

  // 调用已发生、随后抛错，而收件箱可读且为空：rc.5 的领取可把已入箱条目移走，
  // 「按身份缺席」不能证明拒收（设计 §4.4 证据边界）——必须按 unconfirmed
  // 保持已决、不回滚重试；此路径此前只有可证未交给宿主（通道 null）的 failed 用例。
  const emptyInbox = fakeAgent('s-throw-empty');
  const pending4 = registry.take(makeRequest(emptyInbox, [Q('q5')]), emptyInbox);
  const q5Item = registry.stateItems().items.find((item) => item.questionId === 'q5');
  timer.fire(3);
  await pending4;
  let injectAttempts = 0;
  emptyInbox.inject = () => {
    injectAttempts += 1;
    throw new Error('wakeDriver failed after the call was attempted');
  };
  assert.equal(
    registry.submitLate({ batchId: q5Item.batchId, questionId: 'q5', kind: 'answer', selected: [0] }),
    'unconfirmed', '调用抛错、收件箱可读且为空＝无法确认（不按拒收回滚）'
  );
  assert.equal(injectAttempts, 1, '前置：投递调用确实发生过');
  assert.equal(
    registry.stateItems().items.some((item) => item.questionId === 'q5'), false,
    'unconfirmed 后 q5 保持已决，不出现在可重试的 open 列表'
  );
  assert.equal(
    registry.submitLate({ batchId: q5Item.batchId, questionId: 'q5', kind: 'answer', selected: [0] }),
    'gone', '同一题不再接受第二次投递（已决）'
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
  assert.match(AskTakeoverService.prototype.state.toString(), /\bstate\(\)\s*{/, 'state 零参');
  assert.match(AskTakeoverService.prototype.answer.toString(), /\banswer\(session, submission\)\s*{/, 'answer(session, submission)');
  assert.match(AskTakeoverService.prototype.ignore.toString(), /\bignore\(session, submission\)\s*{/, 'ignore(session, submission)');
  assert.match(AskTakeoverService.prototype.extend.toString(), /\bextend\(session, submission\)\s*{/, 'extend(session, submission)');

  // ② 客户端 ASK_REMOTE 描述符：wire 名与方法集逐字镜像。
  let loaded;
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react'
    ? { createElement: () => null, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: () => ({ current: null }), useReducer: () => [new Set(), () => {}], useSyncExternalStore: () => null }
    : {}));
  assert.equal(product.ASK_NAMESPACE, 'async-tools-ask', '命名空间三同串之一');
  // 合并后描述符表还承载 goal 命名空间（同有 state 方法）；本表只看 ask 五条。
  const methods = Object.fromEntries(
    product.ASK_REMOTE.descriptors
      .filter((descriptor) => descriptor.namespace === 'async-tools-ask')
      .map((descriptor) => [descriptor.method, descriptor]));
  assert.deepEqual(Object.keys(methods).sort(), ['answer', 'extend', 'ignore', 'receipts', 'state'], '五方法描述符齐（state/answer/ignore/extend/receipts）');
  for (const [method, descriptor] of Object.entries(methods)) {
    assert.equal(descriptor.namespace, 'async-tools-ask', `${method} 命名空间同串`);
    assert.equal(descriptor.service, 'asyncToolsAsk', `${method} 服务键同串`);
    assert.equal(descriptor.invocation.kind, 'direct', `${method} 直调`);
    if (method !== 'state') {
      assert.deepEqual(descriptor.parameters.map(({ name, wire, source, lookup }) => [name, wire, source, lookup]),
        [['session', 'sessionId', 'lookup', 'session'], ['submission', 'submission', 'json', undefined]]);
    }
  }
  assert.deepEqual(methods.state.parameters, [], 'state 零参');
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
  const positional = ['s1', payload];
  const invocation = Object.fromEntries(
    methods.answer.parameters.map((parameter, index) => [parameter.wire, positional[index]])
  );
  assert.deepEqual(invocation, { sessionId: 's1', submission: payload }, '单层包裹：宿主收到 submission=载荷，不是 {submission:{submission}}');

  // ④ 服务接口行为：answer 窗口内 delivered / gone→迟到；ignore 同理（载荷经服务方法进注册表）。
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const service = makeAskService(fakeReflectCtx, registry);
  // 双构造幂等（伪 context 标记路径走官方 mark()：同名同形幂等早退；带 reader
  // 的共享装饰器在第二实例上同形早退——ASK-SUBMISSION-SCOPE-01 的幂等前提）。
  makeAskService(fakeReflectCtx, registry);
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  const opA = makeAskOperationId('t', 1_000_000);
  const result = await service.answer(envelopeOf(service, 'answer',
    { batchId: items[0].batchId, questionId: 'q1', selected: [0], sessionId: agent.id, operationId: opA }));
  assert.deepEqual(result,
    { action: 'answer', generation: service.generation, operationId: opA, sessionId: agent.id, batchId: items[0].batchId, questionId: 'q1', outcome: 'delivered' },
    '窗口内作答回执（ASK-SUBMISSION-SCOPE-01：动作名＋世代＋operationId＋sessionId＋范围全回显）');
  const answers = await pending;
  assert.deepEqual(answers.answers[0].selected, ['选项一'], '服务接口进本批记录');
  const lateResult = await service.answer(envelopeOf(service, 'answer',
    { batchId: items[0].batchId, questionId: 'q1', selected: [0], sessionId: agent.id }));
  assert.deepEqual(lateResult,
    { action: 'answer', generation: service.generation, operationId: lateResult.operationId, sessionId: agent.id, batchId: items[0].batchId, questionId: 'q1', outcome: 'gone', final: 'answered' },
    '批次已结清出列 → 终局登记可对（sessionId）→ gone＋final（交轮询收敛；undelivered 只用于可证清扫/记录从未存在）');
  // 迟到通道经 ignore 走一遍：
  const pending2 = registry.take(makeRequest(agent, [Q('q5')]), agent);
  const items2 = registry.stateItems().items;
  timer.fire(1);
  await pending2;
  const lateIgnore = await service.ignore(envelopeOf(service, 'ignore', { batchId: items2[0].batchId, questionId: 'q5', sessionId: agent.id }));
  assert.deepEqual(lateIgnore,
    { action: 'ignore', generation: service.generation, operationId: lateIgnore.operationId, sessionId: agent.id, batchId: items2[0].batchId, questionId: 'q5', outcome: 'late' },
    '超时后 ignore → 迟到注入（通知形，通道按状态）');
  assert.equal(agent.injectCalls.length, 2, '两次 inject（超时状态通知＋迟到忽略；运行中默认档）');
  const state = await service.state();
  assert.equal(state.items.length, 0, '清零出列（迟到注入后批次删尽）');
  // state 载荷带能力标记（ASK-SUBMISSION-SCOPE-01 混跑识别）与开放缺口名单。
  assert.deepEqual(state.capabilities, { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL }, 'capabilities 标记在场（G3）');
  assert.deepEqual(state.statusGaps, [], 'statusGaps 名单在场（初始空）');
});

// ── 作答有效性校验（需求 §4.2.4：服务端按原题拒绝非法作答）──────────────────

hostTest('作答有效性校验——非法作答可见拒绝、不记已答、不投递；迟到路径同判', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry({ agentLang: 'zh' });
  const service = makeAskService(fakeReflectCtx, registry);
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
      () => service.answer(envelopeOf(service, 'answer', { batchId, ...submission })),
      (error) => error.message.startsWith(t('zh', 'ask.answerRejectedError', { reason: '' })),
      `非法作答可见拒绝：${JSON.stringify(submission)}`);
  }
  assert.deepEqual(openOf(), ['q1', 'q2'], `${bad.length} 次拒绝全部不记已答（两题仍开放）`);
  assert.equal(agent.injectCalls.length + agent.followupCalls.length, 0, '拒绝路径零投递');

  // 合法多选组合放行：已选预设与自定义并列。
  const ok = await service.answer(envelopeOf(service, 'answer', { batchId, questionId: 'q1', selected: [0, 1], custom: '注意顺序' }));
  assert.deepEqual(ok,
    { action: 'answer', generation: service.generation, operationId: ok.operationId, sessionId: agent.id, batchId, questionId: 'q1', outcome: 'delivered' },
    '合法组合：窗口内 delivered');
  assert.deepEqual(openOf(), ['q2'], 'q1 落定、q2 仍开放（批次未结清）');

  // gone 两口径（需求 §4.4）：q1 已落定而批次仍在 → 普通 gone＋final（终局登记
  // 可对——身份回执带 sessionId，final 键按会话命中）。
  const decided = await service.answer(envelopeOf(service, 'answer', { batchId, questionId: 'q1', selected: [0] }));
  assert.deepEqual(decided,
    { action: 'answer', generation: service.generation, operationId: decided.operationId, sessionId: agent.id, batchId, questionId: 'q1', outcome: 'gone', final: 'answered' },
    '已落定题：gone＋final（交轮询收敛）');

  // 迟到路径同样校验（§4.2.4 不因迟到放松）：到期后空白自定义 → 拒绝、不投递。
  timer.fire(0);
  await pending;
  await assert.rejects(
    () => service.answer(envelopeOf(service, 'answer', { batchId, questionId: 'q2', selected: [], custom: '  ' })),
    (error) => error.message.includes(t('zh', 'ask.rejectBlankCustom')),
    '迟到路径：空白自定义可见拒绝（原因可读、随 agentLang 两语）');
  assert.equal(agent.injectCalls.filter((m) => m.source?.kind !== ASK_STATUS_SOURCE).length, 0,
    '非法迟到作答零投递（超时状态通知除外——它不是答案）');
  assert.deepEqual(openOf(), ['q2'], '非法迟到作答不记已答（条目仍开放）');

  // 合法迟到单选（仅自定义）：late 投递，自定义是独立答案条目、无预设标签冒充。
  const late = await service.answer(envelopeOf(service, 'answer', { batchId, questionId: 'q2', selected: [], custom: '改主意了' }));
  assert.deepEqual(late,
    { action: 'answer', generation: service.generation, operationId: late.operationId, sessionId: agent.id, batchId, questionId: 'q2', outcome: 'late' },
    '合法迟到作答：late');
  assert.equal(agent.injectCalls.length, 2, '投递恰两次（超时状态通知＋迟到作答）');
  const lateMessage = agent.injectCalls[agent.injectCalls.length - 1];
  const text = lateMessage.content[0].text;
  assert.ok(text.includes('自定义回答：改主意了'), '迟到正文：自定义作独立答案条目');
  assert.ok(!text.includes('选项一；自定义回答'), '无已选预设时不出现预设标签');
  assert.ok(lateMessage.source.summary.includes('自定义回答：改主意了'),
    'summary 与正文表达同一组实际答案');

  // 记录缺席（ASK-SUBMISSION-SCOPE-01 判序 ③；设计 §4.3）：两题落定、批次结清
  // 出列后提交——同会话对上终局登记 → gone＋final（交轮询收敛）；他会话身份
  // 提交 → 终局按会话键查无且从未发生逐出 → **未送达**（req :419「批次或题记
  // 录缺席，同判未送达」；与 A 自己的可证缺席同形零泄露）。
  const missing = await service.answer(envelopeOf(service, 'answer',
    { batchId, questionId: 'q2', selected: [0], sessionId: agent.id }));
  assert.deepEqual(missing,
    { action: 'answer', generation: service.generation, operationId: missing.operationId, sessionId: agent.id, batchId, questionId: 'q2', outcome: 'gone', final: 'late-delivered' },
    '终局登记在场：gone＋final（q2 经迟到作答落定）');
  const missingIgnore = await service.ignore(envelopeOf(service, 'ignore',
    { batchId, questionId: 'q2', sessionId: 'session-other-0000' }));
  assert.deepEqual(missingIgnore,
    { action: 'ignore', generation: service.generation, operationId: missingIgnore.operationId, sessionId: 'session-other-0000', batchId, questionId: 'q2', outcome: 'gone', undelivered: true },
    '他会话身份对不上登记：同形未送达（零泄露，不冒领他方终局）');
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
    const lateMessage = agent.injectCalls[agent.injectCalls.length - 1];
    const text = lateMessage.content[0].text;
    const ordinal = `#${attack.selected[0] + 1}`;
    assert.equal(lateMessage.source.summary,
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

hostTest('忽略入口题级缺席（ASK-IGNORE-MISSING）——批次在册而题号不在批内 → 题级普通 gone（未知档，与作答一致）；真实题号不回归', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const service = makeAskService(fakeReflectCtx, registry);
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
  const { items } = registry.stateItems();
  const batchId = items[0].batchId;

  // 批次在册、题号不在批内：与作答入口 validateAnswer 的 'missing' 同口径；
  // 无终局登记而该会话登记从未被逐出 → 可证「记录从未存在」＝未送达
  //（ASK-SUBMISSION-SCOPE-01 判序 ③，req :419「批次或题记录缺席，同判未送达」
  //——不伪称成功，也不把可证缺席说成未知）。
  const goneNope = await service.ignore(envelopeOf(service, 'ignore', { batchId, questionId: 'nope' }));
  assert.deepEqual(goneNope,
    { action: 'ignore', generation: service.generation, operationId: goneNope.operationId, sessionId: agent.id, batchId, questionId: 'nope', outcome: 'gone', undelivered: true },
    '批次在册而题号不在批内 → 未送达（记录从未存在＝可证）'
  );
  const goneNope2 = await service.answer(envelopeOf(service, 'answer', { batchId, questionId: 'nope', selected: [0] }));
  assert.deepEqual(goneNope2,
    { action: 'answer', generation: service.generation, operationId: goneNope2.operationId, sessionId: agent.id, batchId, questionId: 'nope', outcome: 'gone', undelivered: true },
    '作答入口同载荷同口径（既有行为对照）'
  );

  // 正常客户端从 state() 取真实题号：忽略照常 delivered；已落定题 gone＋final。
  const delivered = await service.ignore(envelopeOf(service, 'ignore', { batchId, questionId: 'q1' }));
  assert.deepEqual(delivered,
    { action: 'ignore', generation: service.generation, operationId: delivered.operationId, sessionId: agent.id, batchId, questionId: 'q1', outcome: 'delivered' },
    '真实题号忽略 → delivered（正常路径不回归）'
  );
  const decided = await service.ignore(envelopeOf(service, 'ignore', { batchId, questionId: 'q1' }));
  assert.deepEqual(decided,
    { action: 'ignore', generation: service.generation, operationId: decided.operationId, sessionId: agent.id, batchId, questionId: 'q1', outcome: 'gone', final: 'ignored' },
    '已落定题 → gone＋final（交轮询收敛）'
  );

  // 从未在册的批次：无任何终局登记 → 同未送达（可证「已清扫」与「从未存在」
  // 同形；未知档只在账本逐出后退场，见 J55-SCOPE）。
  const goneBatch = await service.ignore(envelopeOf(service, 'ignore', { batchId: 'ask-9-none', questionId: 'q1' }));
  assert.deepEqual(goneBatch,
    { action: 'ignore', generation: service.generation, operationId: goneBatch.operationId, sessionId: agent.id, batchId: 'ask-9-none', questionId: 'q1', outcome: 'gone', undelivered: true },
    '批次缺席（无登记）→ 未送达'
  );

  // expired 批上：错误题号同样题级缺席；真实题号照常迟到注入。
  timer.fire(0);
  await pending;
  const goneNope3 = await service.ignore(envelopeOf(service, 'ignore', { batchId, questionId: 'nope' }));
  assert.deepEqual(goneNope3,
    { action: 'ignore', generation: service.generation, operationId: goneNope3.operationId, sessionId: agent.id, batchId, questionId: 'nope', outcome: 'gone', undelivered: true },
    'expired 批上错误题号 → 未送达（与作答一致）'
  );
  const lateIgnore = await service.ignore(envelopeOf(service, 'ignore', { batchId, questionId: 'q2' }));
  assert.deepEqual(lateIgnore,
    { action: 'ignore', generation: service.generation, operationId: lateIgnore.operationId, sessionId: agent.id, batchId, questionId: 'q2', outcome: 'late' },
    'expired 批上真实题号 → 迟到注入不受影响'
  );
  assert.equal(agent.injectCalls.length, 2, '两次投递（超时状态通知＋迟到忽略）');
});

hostTest('缺席之 swept（设计 §4.3 判序 ③）——超龄 expired 批被新批接管清扫 → 已清扫题可证未送达；他会话身份同形未送达（零泄露）', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent('s-swept');
  let now = 1_000_000;
  const { registry, timer } = makeRegistry({ clock: () => now });
  const service = makeAskService(fakeReflectCtx, registry);
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  now += 5000;
  timer.fire(0);                        // q1 超时放行 → 批转 expired（q1 仍 open）
  await pending;
  now += 25 * 60 * 60 * 1000;           // 越过超龄保留期（EXPIRED_TTL_MS = 24 h）
  registry.take(makeRequest(fakeAgent('s-next'), [Q('q2')]), fakeAgent('s-next')); // 新批接管 → 超龄批清扫（open 题记 swept）
  const swept1 = await service.answer(envelopeOf(service, 'answer',
    { batchId: items[0].batchId, questionId: 'q1', selected: [0], sessionId: agent.id },
    { sessionId: 's-swept', createdAt: now }));
  assert.deepEqual(swept1,
    { action: 'answer', generation: service.generation, operationId: swept1.operationId, sessionId: 's-swept', batchId: items[0].batchId, questionId: 'q1', outcome: 'gone', undelivered: true },
    '已清扫（可证事实）→ gone＋undelivered（界面显示未送达，不在面板重试）'
  );
  const swept2 = await service.ignore(envelopeOf(service, 'ignore',
    { batchId: items[0].batchId, questionId: 'q1', sessionId: agent.id },
    { sessionId: 's-swept', createdAt: now }));
  assert.deepEqual(swept2,
    { action: 'ignore', generation: service.generation, operationId: swept2.operationId, sessionId: 's-swept', batchId: items[0].batchId, questionId: 'q1', outcome: 'gone', undelivered: true },
    '忽略入口同口径（可证清扫 → 未送达）'
  );
  const other = await service.answer(envelopeOf(service, 'answer',
    { batchId: items[0].batchId, questionId: 'q1', selected: [0], sessionId: 'session-other-0000' },
    { sessionId: 'session-other-0000', createdAt: now }));
  assert.deepEqual(other,
    { action: 'answer', generation: service.generation, operationId: other.operationId, sessionId: 'session-other-0000', batchId: items[0].batchId, questionId: 'q1', outcome: 'gone', undelivered: true },
    '他会话身份对不上登记（终局键按会话存）→ 同形未送达（零泄露，不冒领他方终局）'
  );
});

// ---------------------------------------------------------------------------
// ASK-SUBMISSION-SCOPE-01／ASK-TRANSCRIPT-STATUS-01（设计 §4.3 判序与 §4.1
// 状态载体；锚 J55–J59）。服务侧判序：鉴权（网关 reader，见 J15 与
// GATEWAY 用例）→ 同会话账本/终局查重放 → 普通新操作查活批/题；envelope 检查
// 先于一切账本与批次读取（混跑矩阵行 1 的零执行承诺）。
// ---------------------------------------------------------------------------

hostTest('J55-SCOPE（ASK-SUBMISSION-SCOPE-01）：envelope 档先于一切执行——缺项/异 action/坏 operationId/旧世代全部可读拒绝零执行；同 ID 重放回原回执', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent();
  const { registry, timer } = makeRegistry();
  const service = makeAskService(fakeReflectCtx, registry);
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  const { items } = registry.stateItems();
  const batchId = items[0].batchId;
  const opOk = makeAskOperationId('t', 1_000_000);

  // 缺项/异形逐项：非对象、action 异名、sessionId 空、operationId 空。全部
  // async-tools/bad-envelope。
  const badCases = [
    undefined, null, 'x',
    { ...envelopeOf(service, 'answer', { batchId, questionId: 'q1', selected: [0] }), action: 'ignore' },
    envelopeOf(service, 'answer', { batchId, questionId: 'q1', selected: [0], sessionId: '' }),
    envelopeOf(service, 'answer', { batchId, questionId: 'q1', selected: [0], operationId: '' })
  ];
  for (const bad of badCases) {
    await assert.rejects(() => service.answer(bad), (error) => error.code === 'async-tools/bad-envelope',
      `envelope 异形可见拒绝：${JSON.stringify(bad)}`);
  }
  // operationId 无创建时刻（不可解析）＝账本档过期：受理窗无法判定 → 拒新，
  // 零执行（不落入 bad-envelope——形状已合法，是账本语义拒绝）。
  await assert.rejects(
    () => service.answer({ ...envelopeOf(service, 'answer', { batchId, questionId: 'q1', selected: [0] }), operationId: 'op-no-time' }),
    (error) => error.code === 'async-tools/operation-expired',
    'operationId 不可解析（无创建时刻）→ 过期拒绝（账本档）');
  // 旧世代（旧页签无 generation／换代后的旧代值）：可读「需刷新」拒绝，零执行。
  // 判据：即使批次/题号全是捏造，也必须先死在世代档——envelope 检查先于活批
  // 与终局的任何读取（混跑矩阵行 1）。拒绝 details 只回显封套四项（
  // action／operationId／sessionId／**服务端当前世代**——与收到的世代按定义失配，
  // 客户端据「在场且 ≠ 发送世代」判读 stale 可证）；范围键按判序无从回显。
  for (const generation of [undefined, service.generation + 1, service.generation - 1]) {
    await assert.rejects(
      () => service.answer({ action: 'answer', sessionId: agent.id, operationId: opOk, generation,
        batchId: 'ask-fabricated', questionId: 'q-fabricated', selected: [0] }),
      (error) => error.code === 'async-tools/stale-generation'
        && error.message.includes('nothing was executed')
        && error.details.action === 'answer' && error.details.operationId === opOk
        && error.details.sessionId === agent.id && error.details.generation === service.generation
        && error.details.generation !== generation
        && !('batchId' in error.details) && !('questionId' in error.details),
      `世代失配（${String(generation)}）→ 可读拒绝且零执行`);
  }
  assert.equal(registry.stateItems().items.length, 1, '批次原样在册（envelope 拒绝不触批次——条目仍开放）');
  assert.equal(agent.injectCalls.length + agent.followupCalls.length, 0, '零投递');
  assert.equal(registry.operations.size, 0, '操作账零登记（拒绝先于账本）');

  // receipts envelope 档：异 action / 空 sessionId / 空数组 / 超 32 / 空串成员。
  await assert.rejects(() => service.receipts({ action: 'state', sessionId: agent.id, operationIds: [opOk] }),
    (error) => error.code === 'async-tools/bad-envelope', 'receipts 异 action');
  await assert.rejects(() => service.receipts({ action: 'receipts', sessionId: '', operationIds: [opOk] }),
    (error) => error.code === 'async-tools/bad-envelope', 'receipts 空 sessionId');
  await assert.rejects(() => service.receipts({ action: 'receipts', sessionId: agent.id, operationIds: [] }),
    (error) => error.code === 'async-tools/bad-envelope', 'receipts 空数组');
  await assert.rejects(
    () => service.receipts({ action: 'receipts', sessionId: agent.id, operationIds: Array.from({ length: 33 }, (_, i) => `op-x-${i}`) }),
    (error) => error.code === 'async-tools/bad-envelope', 'receipts 超 32');
  await assert.rejects(() => service.receipts({ action: 'receipts', sessionId: agent.id, operationIds: ['ok', ''] }),
    (error) => error.code === 'async-tools/bad-envelope', 'receipts 空串成员');

  // 同 ID 重放＝原回执直读：首击 delivered；批次结清出列后重放同一 envelope →
  // 逐字原回执（账本幂等，不因批次记录缺席改判 gone——判序 ② 先于 ③）。
  const first = await service.answer(envelopeOf(service, 'answer',
    { batchId, questionId: 'q1', selected: [0], operationId: opOk }));
  assert.equal(first.outcome, 'delivered', '首击照常执行');
  const replayAfterGone = await service.answer(envelopeOf(service, 'answer',
    { batchId, questionId: 'q1', selected: [0], operationId: opOk }));
  assert.deepEqual(replayAfterGone, first, '批次出列后重放同 envelope → 原回执逐字（重放先于活批检查）');

  // ── 跨会话 B 腿（V-S1 单元矩阵）：账本按会话级键——B 携 A 的 opId 提交
  // 不命中 A 的记录（无 conflict、无原回执泄露），按批缺席同形判 undelivered；
  // B 携同 ID 的 receipts 查询同样查无（unconfirmed）。A 的原记录不受影响。
  {
    const opB = makeAskOperationId('t', 1_000_000);
    const agentB = fakeAgent('s-j55-b');
    const { registry: registryB, timer: timerB } = makeRegistry();
    const serviceB = makeAskService(fakeReflectCtx, registryB);
    const pendingB = registryB.take(makeRequest(agentB, [Q('q1')]), agentB);
    const batchB = registryB.stateItems().items[0].batchId;
    const firstB = await serviceB.answer(envelopeOf(serviceB, 'answer',
      { batchId: batchB, questionId: 'q1', selected: [0], operationId: opB }, { sessionId: 's-j55-b' }));
    assert.equal(firstB.outcome, 'delivered', 'B 腿前置：B 首击 delivered');
    timerB.fire(0);
    await pendingB;
    // receipts 跨会话查同 ID → 与真缺席同形（从未逐出的会话＝
    // 明确 absent——跨会话探询与真缺席零区分，读泄露面不变；此时 A 尚未提交
    // 过该 ID——A 的提交会为自己的键立新账，纯跨会话探询须在其前）。
    const rcCross = await serviceB.receipts({ action: 'receipts', sessionId: 's-j55-a', operationIds: [opB] });
    assert.deepEqual(rcCross.receipts[opB], { state: 'absent', acceptanceOpen: true },
      '跨会话 receipts → absent（与真缺席同形；七轮收尾 ①：受理窗内附 acceptanceOpen——absent 只证明读时未入账）');
    // A 会话携 B 的 opId 对 B 批提交：会话级键不命中 B 的记录 → 按批缺席同形
    //（非 conflict、非 B 的原回执）。
    const crossA = await serviceB.answer(envelopeOf(serviceB, 'answer',
      { batchId: batchB, questionId: 'q1', selected: [0], operationId: opB }, { sessionId: 's-j55-a' }));
    assert.equal(crossA.outcome, 'gone', '错会话携同 ID → 不命中账本（批已出列 → gone 路径）');
    assert.equal(crossA.undelivered, true, '错会话携同 ID → 与真缺席同形（undelivered，零读泄露）');
    assert.equal(crossA.final, undefined, '不泄露 B 的终局（原回执/答案不跨会话暴露）');
    // B 自己重放同 ID 仍取原回执（A 的探询与 A 的新账都没动 B 的记录）。
    const replayB = await serviceB.answer(envelopeOf(serviceB, 'answer',
      { batchId: batchB, questionId: 'q1', selected: [0], operationId: opB }, { sessionId: 's-j55-b' }));
    assert.deepEqual(replayB, firstB, 'B 原记录不受跨会话探询影响（重放＝原回执）');
  }
  timer.fire(0);
  await pending;
});

hostTest('J56-LEDGER（ASK-SUBMISSION-SCOPE-01）：操作账——冲突拒绝不泄内容、受理窗双向、容量满零副作用拒新、evicted 后跨会话仍零读泄露', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent('s-j56');
  let now = 1_000_000;
  const { registry, timer } = makeRegistry({ clock: () => now });
  const service = makeAskService(fakeReflectCtx, registry);
  // q3 全程未答也未忽略：供末尾的拒绝身份腿（批到期后题仍在册、state=open）。
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2'), Q('q3')]), agent);
  const { items } = registry.stateItems();
  const batchId = items[0].batchId;

  // 同 ID 异载荷 → 冲突拒绝（不泄露既有记录内容）；原 ID 原载荷重放 → 首击
  // 回执逐字（冲突拒绝零执行——账上仍是首击的事实）。
  const opA = makeAskOperationId('t', now);
  const firstA = await service.answer(envelopeOf(service, 'answer', { batchId, questionId: 'q1', selected: [0], operationId: opA }, { sessionId: 's-j56', createdAt: now }));
  assert.equal(firstA.outcome, 'delivered', '前置：首击 delivered');
  await assert.rejects(
    () => service.answer(envelopeOf(service, 'answer', { batchId, questionId: 'q1', selected: [1], operationId: opA }, { sessionId: 's-j56', createdAt: now })),
    (error) => error.code === 'async-tools/operation-conflict' && error.details.operationId === opA
      && error.details.action === 'answer' && error.details.sessionId === 's-j56'
      && error.details.batchId === batchId && error.details.questionId === 'q1'
      && error.details.generation === service.generation,
    '同 ID 异选择 → 冲突（相同 ID 不准替换选择；详情回显本次身份含范围键与世代）');
  await assert.rejects(
    () => service.ignore(envelopeOf(service, 'ignore', { batchId, questionId: 'q1', operationId: opA }, { sessionId: 's-j56', createdAt: now })),
    (error) => error.code === 'async-tools/operation-conflict',
    '同 ID 异动作 → 冲突');
  const replayA = await service.answer(envelopeOf(service, 'answer',
    { batchId, questionId: 'q1', selected: [0], operationId: opA }, { sessionId: 's-j56', createdAt: now }));
  assert.deepEqual(replayA, firstA, '原载荷重放 → 首击回执逐字（冲突拒绝零执行）');

  // 账本档拒绝的 details 回显完整身份：封套四项＋动作目标（题级
  // 动作的批次/题号）——与 answer-rejected 同口径，客户端据此核对范围键。
  const fullIdentity = (error, opId, questionId) => error.details.action === 'answer' && error.details.operationId === opId
    && error.details.sessionId === 's-j56' && error.details.batchId === batchId && error.details.questionId === questionId
    && error.details.generation === service.generation;

  // 受理窗双向：过去超窗（过期 opId）与未来超窗（时钟倒走）都不受理。
  const expiredOp = makeAskOperationId('t', now - 5 * 60 * 1000 - 1);
  await assert.rejects(
    () => service.answer(envelopeOf(service, 'answer',
      { batchId, questionId: 'q2', selected: [0], operationId: expiredOp }, { sessionId: 's-j56' })),
    (error) => error.code === 'async-tools/operation-expired' && fullIdentity(error, expiredOp, 'q2'),
    '创建时刻早于受理窗 → 过期拒绝（详情回显完整身份）');
  await assert.rejects(
    () => service.answer(envelopeOf(service, 'answer',
      { batchId, questionId: 'q2', selected: [0], operationId: makeAskOperationId('t', now + 5 * 60 * 1000 + 1) }, { sessionId: 's-j56' })),
    (error) => error.code === 'async-tools/operation-expired',
    '创建时刻晚于当前钟（倒走）→ 同样不受理');

  // 容量：账上已有 opA（accepted，窗内不可逐出）——再灌 255 至满 256，然后
  // 拒绝新操作（零副作用——批次与账本都不动）；过窗终局可逐出后放行。
  // 直接经 registry.beginOperation 打满（服务路径同账本）。
  const fill = [];
  for (let i = 0; i < 255; i += 1) {
    const id = makeAskOperationId('t', now - i - 1);
    const verdict = registry.beginOperation({ action: 'answer', generation: service.generation,
      sessionId: 's-j56', operationId: id, target: { batchId: 'ask-fill', questionId: `f${i}` }, digest: `d${i}` });
    assert.equal(verdict.kind, 'started', `填充 ${i} 登记`);
    // 会话级键：finishOperation 首参＝sessionId——账本键 = sessionId\0opId。
    registry.finishOperation('s-j56', id, 'rejected', undefined, { code: 'async-tools/answer-rejected' });
    fill.push(id);
  }
  await assert.rejects(
    () => service.ignore(envelopeOf(service, 'ignore', { batchId, questionId: 'q2', operationId: makeAskOperationId('t', now + 1000) }, { sessionId: 's-j56', createdAt: now + 1000 })),
    (error) => error.code === 'async-tools/operation-capacity' && error.message.includes('nothing was executed'),
    '容量满 → 零副作用拒新');
  // 拒绝详情带**完整身份**（不只 operationId）；零副作用独立
  // 断言——批次状态、账本键集、投递计数三项在拒绝前后逐项不变。
  {
    const itemsBefore = JSON.stringify(registry.stateItems().items);
    const ledgerKeysBefore = JSON.stringify([...registry.operations.keys()]);
    const deliveriesBefore = agent.injectCalls.length + agent.followupCalls.length;
    const capacityOp = makeAskOperationId('t', now + 2000);
    await assert.rejects(
      () => service.ignore(envelopeOf(service, 'ignore', { batchId, questionId: 'q2', operationId: capacityOp }, { sessionId: 's-j56', createdAt: now + 2000 })),
      (error) => error.code === 'async-tools/operation-capacity'
        && error.details.action === 'ignore' && error.details.sessionId === 's-j56'
        && error.details.operationId === capacityOp
        && error.details.batchId === batchId && error.details.questionId === 'q2'
        && error.details.generation === service.generation,
      '容量拒绝详情带完整身份（action/sessionId/operationId＋范围键＋世代）');
    assert.equal(JSON.stringify(registry.stateItems().items), itemsBefore, '批次状态零变化');
    assert.equal(JSON.stringify([...registry.operations.keys()]), ledgerKeysBefore, '账本键集零变化（不占位）');
    assert.equal(agent.injectCalls.length + agent.followupCalls.length, deliveriesBefore, '投递零变化');
  }
  now += 5 * 60 * 1000 + 2000; // 全部填充过窗 → 可逐出（批同时到期——放行本身才是判据）
  const afterEvict = await service.ignore(envelopeOf(service, 'ignore',
    { batchId, questionId: 'q2', operationId: makeAskOperationId('t', now) }, { sessionId: 's-j56', createdAt: now }));
  assert.equal(afterEvict.outcome, 'late', '过窗终局逐出后放行新操作（批已到期走迟到注入——不再被容量挡）');

  // 逐出后 receipts 查旧 ID → 有逐出史且缺逐操
  // 作证据时缺席一律 unconfirmed——「创建早于首次逐出且过窗」不能证明缺席（被
  // 逐出的**已执行**操作同样满足：opA 已 accepted、fill 已入账，逐出后不可与
  // 从未入账区分）；从未执行＋被逐出（freshOld 从未提交）同样 unconfirmed（三者若都被误回
  // acceptanceClosed，客户端会据此解锁）。在册同会话 →
  // accepted＋原回执；跨会话查在册 ID 同保守档（零读泄露——receiptOf 按会话
  // 键核）。
  const freshOld = makeAskOperationId('t', now - 5 * 60 * 1000 - 1);
  const rc = await service.receipts({ action: 'receipts', sessionId: 's-j56', operationIds: [fill[0], opA, freshOld, afterEvict.operationId] });
  assert.deepEqual(rc.receipts[fill[0]], { state: 'unconfirmed' },
    '入账后被逐出（fill，rejected 终局）→ unconfirmed（缺逐操作证据，缺席不可证）');
  assert.deepEqual(rc.receipts[opA], { state: 'unconfirmed' },
    '已执行（opA accepted）后被逐出 → unconfirmed（九轮收尾 ①：不回 acceptanceClosed——'
      + '否则客户端解锁、可再发同会话加时）');
  assert.deepEqual(rc.receipts[freshOld], { state: 'unconfirmed' },
    '从未执行＋被逐出 → 同样 unconfirmed（与已执行不可区分——不猜）');
  assert.equal(rc.receipts[afterEvict.operationId].state, 'accepted', '在册同会话 → accepted＋原回执');
  const rcOther = await service.receipts({ action: 'receipts', sessionId: 'session-other-0000', operationIds: [afterEvict.operationId] });
  assert.deepEqual(rcOther.receipts[afterEvict.operationId], { state: 'absent', acceptanceOpen: true },
    '跨会话探在册 ID → absent＋acceptanceOpen（零读泄露——与他自己的真缺席同形；'
      + '受理窗内（本会话从未逐出——逐出标记只对本会话生效），七轮收尾 ①）');
  // absent 的三档：受理窗内（above）附 acceptanceOpen:true；
  // 受理窗届满后同 ID 无记录 → acceptanceClosed（原写再不能入账——首次提交不再
  // 被受理）；创建时刻超前服务端超窗（future）→ future:true（ID 不可信，按
  // unconfirmed 处置——时钟追上后同 ID 仍可能首次入账）。
  {
    const staleAgeOp = makeAskOperationId('t', now - 5 * 60 * 1000 - 1);
    const rcAged = await service.receipts({ action: 'receipts', sessionId: 'session-other-0000', operationIds: [staleAgeOp] });
    assert.deepEqual(rcAged.receipts[staleAgeOp], { state: 'absent', acceptanceClosed: true },
      '受理窗届满后的无记录 → acceptanceClosed（同 ID 首次提交已不可受理，原写再不能入账）');
    const futureOp = makeAskOperationId('t', now + 5 * 60 * 1000 + 1);
    const rcFuture = await service.receipts({ action: 'receipts', sessionId: 'session-other-0000', operationIds: [futureOp] });
    assert.deepEqual(rcFuture.receipts[futureOp], { state: 'absent', future: true },
      '创建时刻超前超窗（future ID）→ future:true（不可信——不能按缺席证明任何事实）');
  }

  // 作答拒绝与重放到的拒绝同样回显完整身份：非法作答落 rejected
  // 后原载荷重放 → 按原拒绝重建的错误封套可证（范围键＋世代）。批已到期但 q3
  // 仍在册（state=open），非法选择先于窗口判序被拒。
  const opR = makeAskOperationId('t', now);
  const rejectedPayload = () => envelopeOf(service, 'answer',
    { batchId, questionId: 'q3', selected: [9], operationId: opR }, { sessionId: 's-j56', createdAt: now });
  await assert.rejects(() => service.answer(rejectedPayload()),
    (error) => error.code === 'async-tools/answer-rejected' && error.details.reasonKey === 'ask.rejectUnknownOption'
      && fullIdentity(error, opR, 'q3'),
    '作答拒绝详情回显完整身份（范围键＋世代）');
  await assert.rejects(() => service.answer(rejectedPayload()),
    (error) => error.code === 'async-tools/answer-rejected' && error.details.reasonKey === 'ask.rejectUnknownOption'
      && fullIdentity(error, opR, 'q3'),
    '重放拒绝同样回显完整身份');

  timer.fire(0);
  await pending;
});

// J56b-ABSENT：absent 的瞬时性分档——受理窗内
// 附 acceptanceOpen（原写可能仍在途），窗届满附 acceptanceClosed（原写再不能
// 入账），超前超窗附 future（ID 不可信）；逐出标记集有界，超限整体降档（保守
// unconfirmed）。
hostTest('J56b-ABSENT（八轮收尾 ①）：absent 三档（acceptanceOpen/acceptanceClosed/future）；逐出标记集有界超限→缺席档保守降 unconfirmed', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  let now = 1_000_000;
  const { registry } = makeRegistry({ clock: () => now });
  const service = makeAskService(fakeReflectCtx, registry);
  const WINDOW = 5 * 60 * 1000;
  const receiptsOf = async (sessionId, operationId) => (await service.receipts(
    { action: 'receipts', sessionId, operationIds: [operationId] })).receipts[operationId];
  // ① 受理窗内：absent＋acceptanceOpen（absent 只证明读时未入账——原写可能仍在途）。
  const inWindow = makeAskOperationId('t', now - 1000);
  assert.deepEqual(await receiptsOf('s-j56b', inWindow), { state: 'absent', acceptanceOpen: true },
    '窗内无记录 → absent＋acceptanceOpen（客户端对 extend 保持加时阻止）');
  // ② 受理窗届满（过去超窗）→ acceptanceClosed——同 ID 首次提交已不可受理，
  // 原写再不能入账（服务端证据，客户端本地时钟不参与）；倒走（未来超窗）→
  // future——ID 不可信，按 unconfirmed 处置（时钟追上后同 ID 仍可能首次入账）。
  assert.deepEqual(await receiptsOf('s-j56b', makeAskOperationId('t', now - WINDOW - 1)),
    { state: 'absent', acceptanceClosed: true }, '过去超窗的无记录 → acceptanceClosed');
  assert.deepEqual(await receiptsOf('s-j56b', makeAskOperationId('t', now + WINDOW + 1)),
    { state: 'absent', future: true }, '倒走超窗的无记录 → future（不可信，非纯缺席）');
  // ②-b 创建时刻不可解析的异形 ID：首次提交会被 expired 拒绝（受理窗对它恒已
  // 届满）→ acceptanceClosed。
  assert.deepEqual(await receiptsOf('s-j56b', 'garbage-id'),
    { state: 'absent', acceptanceClosed: true }, '不可解析时刻的 ID → acceptanceClosed（恒不可受理）');


  // ④ 逐出标记集有界：预置满标记（公共字段直填——钉语义），再触发一次真实
  // 逐出 → 标记集整体清空＋dropped → 缺席档全局降 unconfirmed（保守——遗忘
  // 任何会话的逐出史都会让该会话的 absent 重新「可证」）。
  for (let i = 0; i < 256; i += 1) registry.operationEvictions.add(`s-mark-${i}`);
  for (let i = 0; i < 256; i += 1) {
    const id = makeAskOperationId('t', now - i - 1);
    assert.equal(registry.beginOperation({ action: 'answer', generation: service.generation,
      sessionId: 's-cap', operationId: id, target: { batchId: 'ask-b', questionId: `q${i}` },
      digest: `d${i}` }).kind, 'started', `填充 ${i} 登记`);
    registry.finishOperation('s-cap', id, 'rejected', undefined, { code: 'async-tools/answer-rejected' });
  }
  now += WINDOW + 2000; // 填充全部过窗 → 可逐出
  const overflowOp = makeAskOperationId('t', now);
  assert.equal(registry.beginOperation({ action: 'answer', generation: service.generation,
    sessionId: 's-cap', operationId: overflowOp, target: { batchId: 'ask-b', questionId: 'qx' },
    digest: 'dx' }).kind, 'started', '过窗终局逐出后放行（触发标记溢出）');
  assert.equal(registry.operationEvictionsDropped, true, '标记集超限 → dropped（保守降档）');
  assert.deepEqual(await receiptsOf('s-never-evicted', makeAskOperationId('t', now)),
    { state: 'unconfirmed' }, '降档后从未逐出的会话也不再判 absent（保守 unconfirmed）');
  // ⑤ 超限降档后（逐出史不可证其
  // 缺席）——无论创建时刻早晚、受理窗是否届满，缺席一律 unconfirmed（被逐出的
  // 已执行操作与从未入账不可区分；用户出路＝既有未确认显示行指明原会话对账，
  // §4.3 如实登记「逐出后永久 unknown」）。
  assert.deepEqual(await receiptsOf('s-cap', makeAskOperationId('t', now - WINDOW - 1)),
    { state: 'unconfirmed' },
    '降档后：创建早于逐出且过窗 → unconfirmed（修前红：误回 acceptanceClosed）');
  assert.equal((await receiptsOf('s-cap', makeAskOperationId('t', now + 1000))).state, 'unconfirmed',
    '降档后：窗内操作 → unconfirmed（原写可能仍在途，不可证）');
  registry.finishOperation('s-cap', overflowOp, 'accepted',
    { action: 'answer', generation: service.generation, operationId: overflowOp, sessionId: 's-cap', outcome: 'delivered' });
  assert.equal((await receiptsOf('s-cap', overflowOp)).state, 'accepted', '降档不影响在册回执（同会话直读）');
});

// J56b-MONOTONIC：判窗用不可回退的
// 单调读数。若判窗用可回拨的时钟：原 extend 创建于 t0、直回执丢失，t0+300001
// 重查回 acceptanceClosed → 客户端解锁；替代 extend（新 op）提交生效（deadline
// +60s）；服务钟回拨 2 ms 后迟到的原 extend 到达——now−createdAt 重新落回窗内
// → 原写再次执行（deadline 再 +60s、合计 +120s）。实例级单调钟保持已见
// 最大值——迟到原写仍 expired（零执行），期限只 +60s 一次。
hostTest('J56b-MONOTONIC（十一轮收尾 ①）：闭窗→替代 extend 生效→钟回拨→迟到原 extend 拒绝；期限只 +60s 一次', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  let now = 1_000_000;
  // 窗口 10 分钟（大于 5 分钟受理窗）——替代加时提交时批仍在窗（有真实加时对象）。
  const { registry } = makeRegistry({ timeoutMs: 10 * 60 * 1000, clock: () => now });
  const service = makeAskService(fakeReflectCtx, registry);
  const WINDOW = 5 * 60 * 1000;
  const holder = fakeAgent('s-j56m');
  registry.take(makeRequest(holder, [Q('q1')]), holder);
  const batch = Array.from(registry.batches.values()).find((b) => b.sessionId === 's-j56m');
  assert.ok(batch !== undefined, '前置：s-j56m 有在窗真批（open＋未答）');
  const deadlineBefore = batch.expiresAt;
  // ① 原写创建于 t0，RPC 在途（直回执丢失——不调 service.extend，服务端无记录）。
  const originalOp = makeAskOperationId('t', now);
  now += WINDOW + 1; // t0+300001：客户端回执重查。
  assert.deepEqual((await service.receipts({ action: 'receipts', sessionId: 's-j56m',
    operationIds: [originalOp] })).receipts[originalOp],
    { state: 'absent', acceptanceClosed: true },
    '① 窗届满重查 → acceptanceClosed（客户端据此解锁、可发替代加时）');
  // ② 替代 extend：新 op 创建于当前时刻 → 受理、真实生效（deadline +60s）。
  const substitute = await service.extend({
    action: 'extend', sessionId: 's-j56m', operationId: makeAskOperationId('t', now),
    generation: service.generation
  });
  assert.equal(substitute.extended, 1, '② 替代加时实际接单（extended>0）');
  assert.equal(batch.expiresAt, deadlineBefore + 60_000, '② 期限 +60s（快照缺省 askExtendMs）');
  // ③ 服务钟回拨 2 ms：迟到的原写（创建于 t0）此时到达——rawNow 落回窗内，
  // 单调读数保持已见最大值 → 仍 expired（否则重新落入窗内、两笔均执行）。
  now -= 2;
  await assert.rejects(
    () => service.extend({
      action: 'extend', sessionId: 's-j56m', operationId: originalOp,
      generation: service.generation
    }),
    (error) => error.code === 'async-tools/operation-expired',
    '③ 回拨后迟到原 extend → 仍 expired（单调读数不重开已关闭的窗）');
  assert.equal(batch.expiresAt, deadlineBefore + 60_000,
    '③ 期限仍只 +60s 一次（原写零执行；修前红：+120s）');
  // ④ 回拨后重查同一原写：窗不因回拨重开（不出现 acceptanceOpen↔closed 震荡）。
  assert.deepEqual((await service.receipts({ action: 'receipts', sessionId: 's-j56m',
    operationIds: [originalOp] })).receipts[originalOp],
    { state: 'absent', acceptanceClosed: true },
    '④ 回拨后重查同一原写 → 仍 acceptanceClosed（窗不因回拨重开）');
});

// J56c-EVICT-UNLOCK（真实服务＋真实客户端）：
// 「absent/open → 服务端真实迟到执行（accepted 落账）→ 终局因容量逐出 → 重查」
// 必须回 unconfirmed——误回 acceptanceClosed 会让客户端解锁 →
// 第二笔加时真实发出、两笔均执行。逐出后：已执行被逐出、从未执行被逐出都
// 不可证缺席；客户端 absent 待证实记录保持、同会话加时仍被阻止，出路＝既有
// 未确认显示行指明原会话对账。
hostTest('J56c-EVICT-UNLOCK（九轮收尾 ①）：已执行＋直回执丢失＋随后被逐出 → unconfirmed 不解锁（f9e2f370 回归）', async () => {
  fixtureScopes.clear();
  for (const id of ["s-j56c"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {} };
  const WINDOW = 5 * 60 * 1000;
  let now = 10_000;
  const realNow = Date.now;
  Date.now = () => now;
  try {
    const { registry } = makeRegistry({ clock: () => now });
    const service = makeAskService({ reflect: { provide() {} } }, registry);
    // 建在窗真批（未答题＋deadline）——加时必须实际生效。若用
    // items:[] 且无 take() 的形态，两笔 service.extend 都得 accepted extended:0，
    // 只证 RPC/账本/客户端不出第三笔，未证真实加时变化。
    const holder = fakeAgent('s-j56c');
    registry.take(makeRequest(holder, [Q('q1')]), holder);
    const liveBatch = Array.from(registry.batches.values())
      .find((b) => b.sessionId === 's-j56c');
    assert.ok(liveBatch !== undefined, '前置：s-j56c 有在窗真批（open＋未答）');
    const deadlineBefore = liveBatch.expiresAt;
    // ASK-EXTEND-TARGET-TIME-021：客户端随加时请求发送点击时刻（服务端按接单
    // 时刻选择点击时仍在等待的批）与在窗批次快照（供旧服务端求交）——在窗真批
    // 出现在 state.items 里，点击才有可加时的目标。
    const stateValue = { serverNow: now, items: [{ batchId: liveBatch.batchId,
      sessionId: 's-j56c', questionId: 'q1', question: '题', options: [{ label: 'a' }],
      multiSelect: false, receivedAt: now, expiresAt: liveBatch.expiresAt, phase: 'open' }],
      generation: service.generation, capabilities: { operations: 1, receipts: 1 } };
    const extendSubmissions = [];
    const remoteNs = {
      state: () => Promise.resolve({ ok: true, value: stateValue }),
      // 写请求发出但直回执恒丢失（promise 永不兑现）；服务端执行由测试按迟到
      // 时序直接驱动真实 service.extend（入账→执行→accepted 落账）。
      extend: (p) => { extendSubmissions.push(p); return new Promise(() => {}); },
      receipts: async (p) => ({ ok: true, value: await service.receipts(p) })
    };
    // 跳转出口的真实调用断言需要 uiWorkspace 探针（jump → openSession）。
    const openedSessions = [];
    const model = product.createAskModel({ configForms: { get: () => scope },
      uiWorkspace: { openSession: (sid) => { openedSessions.push(sid); } } }, remoteNs);
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
    await settle();
    // ① 第一笔加时：真实迟到执行（accepted）→ 重查 accepted → 解锁（正常恢复）。
    model.actions.extendSession('s-j56c', () => {});
    await settle();
    const opA = model.store.getSnapshot().unconfirmedOps[0].opId;
    const receiptA = await service.extend(extendSubmissions[0]);
    // 真实加时断言——第一笔在窗真批上实际生效（extended>0 且
    // deadline 实际延长），不只证 RPC/账本路径。
    assert.equal(receiptA.action, 'extend', '第一笔回执动作');
    assert.equal(receiptA.extended, 1, '第一笔实际接单：在窗真批被延长（extended>0）');
    assert.equal(liveBatch.expiresAt, deadlineBefore + 60_000,
      '第一笔实际加时：deadline += 快照缺省 askExtendMs(60s)（修前形态：extended 恒 0 无从断言）');
    intervals[0].fn();
    await settle();
    // ② 第二笔加时：发出后直回执丢失、服务端暂未执行 → 重查 absent/open → 阻止。
    // （写 promise 恒不兑现——onDone 不回调是「直回执丢失」形态的一部分；发送
    // 事实以 extendSubmissions 与账本记录核。opA 的 accepted 终局按设计留在账
    // 本占位，第二笔从未决记录取。）
    model.actions.extendSession('s-j56c', () => {});
    await settle();
    assert.equal(extendSubmissions.length, 2, '前置：第一笔已证终局 → 第二笔可发');
    const opB = model.store.getSnapshot().unconfirmedOps.find((r) => r.state === 'unconfirmed').opId;
    intervals[0].fn();
    await settle();
    // absent 待证实记录退出容量账本、进 absent 池（不占 64），但
    // **仍在显示派生中**（collectUnconfirmedOps 合成——用户出路不随移池消失）。
    const afterAbsent = model.store.getSnapshot();
    assert.ok(afterAbsent.absentExtendSessions instanceof Set
      && afterAbsent.absentExtendSessions.has('s-j56c'),
      '前置：第二笔 absent 待证实态（退出容量账本、进 absent 池）');
    assert.ok(afterAbsent.unconfirmedOps.some((r) => r.opId === opB && r.state === 'unconfirmed'),
      '前置：absent 待证实记录仍出现在未确认显示派生（移池不掉出行）');
    let blockedDone = null;
    model.actions.extendSession('s-j56c', (ok) => { blockedDone = ok; });
    await settle();
    assert.equal(blockedDone, false, '前置：absent/open 阻止第三笔');
    // ③ 服务端迟到执行第二笔（真实 accepted 落账）——第二笔同样断言
    // 实际接单（extended>0＋deadline 再延长），随后才走容量逐出。
    const receiptB = await service.extend(extendSubmissions[1]);
    assert.equal(receiptB.extended, 1, '第二笔（将随后被逐出）实际接单：extended>0');
    assert.equal(liveBatch.expiresAt, deadlineBefore + 120_000,
      '第二笔实际加时：deadline 再 +60s（累加语义——两笔均真实生效，逐出只影响回执可证性）');
    // ④ 容量逐出：填满至 256（opA/opB 已终局＋254 条过窗终局），推钟过窗后新
    // 操作触发逐出——opA/opB 连同填充一并被逐出（真实账本路径，非替身）。
    for (let i = 0; i < 254; i += 1) {
      const id = makeAskOperationId('t', now - i - 1);
      assert.equal(registry.beginOperation({ action: 'answer', generation: service.generation,
        sessionId: 's-j56c', operationId: id, target: { batchId: 'ask-fill', questionId: `f${i}` },
        digest: `d${i}` }).kind, 'started', `填充 ${i} 登记`);
      registry.finishOperation('s-j56c', id, 'rejected', undefined, { code: 'async-tools/answer-rejected' });
    }
    now += WINDOW + 2000; // opA/opB/填充全部过窗 → 可逐出
    const trigger = makeAskOperationId('t', now);
    assert.equal(registry.beginOperation({ action: 'answer', generation: service.generation,
      sessionId: 's-j56c', operationId: trigger, target: { batchId: 'ask-b', questionId: 'qx' },
      digest: 'dx' }).kind, 'started', '过窗终局逐出后放行（触发逐出）');
    assert.ok(registry.operations.get('s-j56c\u0000' + opB) === undefined, '前置：opB 已被逐出');
    // ⑤ 重查：已执行被逐出（opB）→ unconfirmed（不回 acceptanceClosed）；
    // 从未执行＋被逐出（freshOld 从未提交）→ 同样 unconfirmed。
    const freshOld = makeAskOperationId('t', now - WINDOW - 1);
    const rc = await service.receipts({ action: 'receipts', sessionId: 's-j56c',
      operationIds: [opB, opA, freshOld] });
    assert.deepEqual(rc.receipts[opB], { state: 'unconfirmed' },
      '已执行（accepted）＋直回执丢失＋被逐出 → unconfirmed（九轮收尾 ①：不回 acceptanceClosed）');
    assert.deepEqual(rc.receipts[opA], { state: 'unconfirmed' }, '已执行被逐出（opA）→ 同样 unconfirmed');
    assert.deepEqual(rc.receipts[freshOld], { state: 'unconfirmed' }, '从未执行＋被逐出 → unconfirmed（不猜）');
    // ⑥ 客户端侧：poll 重查收 unconfirmed → absent 待证实记录保持、第三笔仍被
    // 拒——acceptanceClosed 解锁会让第三笔真实发出。
    intervals[0].fn();
    await settle();
    // J56c 覆盖路径（永久 unknown 加时）的用户出路——ASK-ACTION-
    // FEEDBACK-01 设计 §3.1/§3.5：在途 7 秒内没有任何提示行；满 7 秒出
    // 「无法确认是否已加时。 正在核对结果。」，零题时同样显形（组头＋组内行）。
    const faceState = model.store.getSnapshot();
    assert.ok(faceState.unconfirmedOps.some((r) => r.opId === opB && r.state === 'unconfirmed'
      && r.sessionId === 's-j56c'),
      '未确认行含被逐出操作号（原会话可跳转）');
    const noteRowsOf = (tree) => {
      const out = [];
      (function walk(node) {
        if (node === null || node === undefined || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (node.props?.['data-note-kind'] !== undefined) {
          out.push(node.props['data-note-kind'] + ':' + String(node.children[0]).trim());
        }
        walk(node.children);
      })(tree);
      return out;
    };
    const faceState2 = model.store.getSnapshot();
    const opBView = faceState2.unconfirmedOps.find((r) => r.opId === opB);
    assert.ok(opBView !== undefined, '前置：absent 待证实记录仍在显示派生');
    // 入账不足 7 秒：没有任何提示行、面板不显形（等待反馈只在按钮上）。
    opBView.at = Date.now();
    const earlyRows = noteRowsOf(react.render(() => product.AskList({ ask: model })));
    assert.deepEqual(earlyRows.filter((row) => row.startsWith('checking:')), [],
      '入账 7 秒内：账本／absent 池里仍在途的记录没有提示行（其余行：' + earlyRows.join(' | ') + '）');
    // 面板此时有一道在窗题（题目本身计入显形）：零题形态用快照的浅拷贝判读——
    // 入账不足 7 秒时未决加时自身不使面板显形。
    const earlySnap = model.store.getSnapshot();
    const earlyFace = product.askHasFace({ ...earlySnap, items: [] });
    assert.equal(earlyFace, false,
      '入账 7 秒内：零题＋absent 池未决加时在册也不显形（其余行：' + earlyRows.join(' | ') + '；快照：callFailed='
        + earlySnap.callFailed + ' readFailed=' + earlySnap.readFailed
        + ' legacy=' + earlySnap.legacyServer + ' lost=' + earlySnap.lostAnswers.length + ' undel=' + earlySnap.undelivered.length
        + ' stopped=' + earlySnap.stoppedOps.length + ' feedback=' + JSON.stringify(earlySnap.accessFailures) + '）');
    opBView.at = Date.now() - product.ASK_UNCONFIRMED_HINT_MS;
    assert.ok(product.askHasFace({ ...model.store.getSnapshot(), items: [] }),
      '满 7 秒：零题＋absent 池未决加时在册 → 面板显形（修前：面板消失、出路不可达）');
    const facePanel = react.render(() => product.AskList({ ask: model }));
    const findByClass = (node, cls) => {
      if (node === null || node === undefined || typeof node !== 'object') return undefined;
      if (String(node.props?.className ?? '').split(' ').includes(cls)) return node;
      const kids = Array.isArray(node.children) ? node.children : [node.children];
      for (const kid of kids) {
        const hit = findByClass(kid, cls);
        if (hit !== undefined) return hit;
      }
      return undefined;
    };
    // 需求 §4.2.5／§4.3：仍在核对的行渲染在所属会话组；零题时仍有该会话的组头
    //（会话标识＋打开会话）与组内行，用户出路不随移池/逐出消失。
    const opRow = findByClass(facePanel, 'ats-ask-note');
    assert.ok(opRow !== undefined, '核对中提示渲染在所属会话组（零题也有组头）');
    assert.equal(opRow.props['data-note-kind'], 'checking', '行类别＝核对中');
    assert.equal(String(opRow.children[0]).trim(),
      product.DICTIONARIES.en['ask.extendUnconfirmed'] + ' ' + product.DICTIONARIES.en['ask.checking'],
      '组内提示文案（需求 5.7.7：无法确认句＋正在核对结果）');
    assert.equal(findByClass(opRow, 'ats-ask-dismiss'), undefined, '仍在核对的行没有「知道了」');
    assert.ok(findByClass(facePanel, 'ats-ask-jump') !== undefined,
      '会话组头带原会话跳转按钮（用户出路）');
    // 「题在列」形态——面板有题时核对中提示同样
    // 在场、组头「增加等待时间」按钮锁定（aria-disabled，与显示派生同源的 absent
    // 池在册），跳转按钮**真实调用** openSession(原会话)。
    stateValue.items = [{ batchId: 'ask-live', sessionId: 's-j56c', questionId: 'q1', question: '在列题',
      options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: now + 60_000, phase: 'open' }];
    intervals[0].fn();
    await settle();
    const withItemsPanel = react.render(() => product.AskList({ ask: model }));
    const withItemsRow = findByClass(withItemsPanel, 'ats-ask-note');
    assert.ok(withItemsRow !== undefined, '题在列形态：核对中提示仍在会话组（出路不依赖零题显形档）');
    const headExtend = findByClass(withItemsPanel, 'ats-ask-extend');
    assert.ok(headExtend !== undefined && headExtend.props['aria-disabled'] === 'true',
      '题在列形态：组头「增加等待时间」按钮锁定（absent 待证实加时在册）');
    const opJump = findByClass(withItemsPanel, 'ats-ask-jump');
    assert.ok(opJump !== undefined, '题在列形态：组头跳转按钮在场');
    opJump.props.onClick();
    assert.deepEqual(openedSessions, ['s-j56c'], '点击跳转真实调用 openSession(原会话)');
    // 回到零题形态续跑「知道了」断言（后续判据要求 items 为空）。
    stateValue.items = [];
    intervals[0].fn();
    await settle();
    // 仍在核对的行不提供「知道了」：直接调用 dismissUnconfirmedOp 不改变行与抑制
    //（设计 §4.1，J56c）——第二笔仍不发。
    model.actions.dismissUnconfirmedOp(opB);
    const dismissedState = model.store.getSnapshot();
    assert.ok(product.askHasFace(dismissedState),
      '对仍在核对的记录调用「知道了」不收行');
    assert.ok(dismissedState.unconfirmedOps.some((r) => r.opId === opB && r.state === 'unconfirmed'),
      '记录仍在缺席待证实池');
    let thirdDone = null;
    model.actions.extendSession('s-j56c', (ok) => { thirdDone = ok; });
    await settle();
    assert.equal(thirdDone, false, '被逐出的 unconfirmed 不解锁——同会话加时仍被阻止');
    assert.equal(extendSubmissions.length, 2, '第三笔不发出（修前红：两笔已执行后还可再发；dismiss 也不放出）');
    model.dispose();
  } finally {
    Date.now = realNow;
  }
});

test('J57-UNCONFIRMED-OP（客户端）：未确认名单「知道了」只收行不解除抑制；receipts 终局才解除；任何路径都不自动重投', async () => {
  fixtureScopes.clear();
  for (const id of ["s1","s-other","other"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  const stateValue = { serverNow: 10_000, items: [{
    batchId: 'ask-57', sessionId: 's1', questionId: 'q1', question: '题目',
    options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open'
  }], generation: 9, capabilities: { operations: 1, receipts: 1 } };
  let answerMode = 'reject';
  const sentOps = [];
  // receipts 响应封套带 action/sessionId 回显（服务端 readReceiptsEnvelope
  // 响应形状）——客户端重查按封套核对后才应用。
  let receiptsValue = { action: 'receipts', sessionId: 's1', generation: 9, receipts: {} };
  const remoteNs = {
    state: () => Promise.resolve({ ok: true, value: stateValue }),
    receipts: () => Promise.resolve({ ok: true, value: receiptsValue }),
    answer: (...args) => {
      const p = args[0] ?? {};
      sentOps.push(p.operationId);
      return answerMode === 'reject'
        ? Promise.reject(new Error('response lost'))
        : Promise.resolve({ ok: true, value: { action: 'answer', generation: p.generation, operationId: p.operationId, sessionId: p.sessionId, batchId: p.batchId, questionId: p.questionId, outcome: 'delivered' } });
    }
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  const item = model.store.getSnapshot().items[0];

  // ① RPC 拒绝 → 逐操作未确认账本记入 + 该题提交抑制（响应丢失＝执行与否未知）。
  let done = null;
  model.actions.answer(item, [0], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false, 'onDone(false)');
  const snap1 = model.store.getSnapshot();
  assert.equal(snap1.unconfirmedOps.length, 1, '逐操作未确认账本记入（渲染行源）');
  assert.equal(snap1.unconfirmedOps[0].scope.questionId, 'q1', '记录带目标范围');
  assert.ok(snap1.suppressedKeys.has('ask-57/q1'), '该题提交抑制（防重复投递）');

  // ②（ASK-ACTION-FEEDBACK-01，设计 §4.1）：仍在核对的记录没有「知道了」——
  // 调用 dismissUnconfirmedOp 不改变行与抑制（抑制仍在：终局未知前不得再投）。
  const op1 = snap1.unconfirmedOps[0].opId;
  model.actions.dismissUnconfirmedOp(op1);
  const snap2 = model.store.getSnapshot();
  assert.equal(snap2.unconfirmedOps.length, 1, '账本原记录保持（回执重查继续跑）');
  assert.equal(snap2.dismissedOpIds.has(op1), false, '仍在核对的记录：不记「已收起」');
  assert.ok(snap2.suppressedKeys.has('ask-57/q1'), '抑制不随「知道了」解除');
  // 换一条 plain gone（无档位缺席）进历史集的记录：「知道了」只收行、不解除抑制。
  stateValue.items.push({ ...stateValue.items[0], questionId: 'q2', question: '题目二' });
  await intervals[0].fn();
  await flush();
  let doneLost = null;
  model.actions.answer(model.store.getSnapshot().items[1], [0], undefined, (ok) => { doneLost = ok; });
  await flush();
  assert.equal(doneLost, false, '第二笔同样响应丢失');
  const op2 = sentOps[1];
  receiptsValue = { action: 'receipts', sessionId: 's1', generation: 9, receipts: { [op2]: { state: 'absent' } } };
  await intervals[0].fn();
  await flush();
  const historyState = model.store.getSnapshot();
  assert.equal(historyState.goneOpCount, 1, '无档位的缺席进历史集（不再重查）');
  assert.ok(historyState.stoppedOps.some((r) => r.opId === op2 && r.locked === true),
    '出「已停止核对、仍未确认」的行，带在途锁');
  model.actions.dismissUnconfirmedOp(op2);
  const dismissedState = model.store.getSnapshot();
  assert.ok(dismissedState.dismissedOpIds.has(op2), '历史集记录：行只隐藏不销账');
  assert.equal(dismissedState.goneOpCount, 1, '历史集记录不随「知道了」删除');
  assert.equal(dismissedState.stoppedOps.some((r) => r.opId === op2), false, '行收起');
  assert.ok(dismissedState.suppressedKeys.has('ask-57/q2'), '抑制不随「知道了」解除');
  receiptsValue = { action: 'receipts', sessionId: 's1', generation: 9, receipts: {} };

  // ③ 轮询期间零自动重投（无路径自动重发——恢复只能经用户重试或终局收敛）。
  const sentBeforePoll = sentOps.length;
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(sentOps.length, sentBeforePoll, '轮询/回执重查不触发任何自动重投');
  assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-57/q1'), '终局未回 → 抑制保持（诚实态）');

  // ③b 封套核验：rejected 终局经**封套不符**的响应（sessionId 回显错误）
  // 到达 → 不应用（不把别的调用/会话的响应当本次确认——抑制保持）。
  receiptsValue = { action: 'receipts', sessionId: 's-other', generation: 9,
    receipts: { [sentOps[0]]: { state: 'rejected', rejection: { code: 'async-tools/answer-rejected' } } } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-57/q1'),
    '封套不符（会话回显错误）→ 响应作废，抑制保持（不误解除）');
  receiptsValue = { action: 'receipts', sessionId: 's1', generation: 8,
    receipts: { [sentOps[0]]: { state: 'rejected', rejection: { code: 'async-tools/answer-rejected' } } } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-57/q1'),
    '世代失配（generation≠当前）→ 响应作废，抑制保持');

  // ④ receipts 交回 rejected 终局（重放原拒绝）→ 抑制解除：该题回到可提交
  //（用户可换答案重试——「知道了」不曾解除的抑制由终局解除）。
  const rejection = { action: 'answer', operationId: sentOps[0], sessionId: 's1', generation: 9,
    batchId: 'ask-57', questionId: 'q1', code: 'async-tools/answer-rejected', reasonKey: 'ask.rejectNothing' };
  const receiptEnvelope = (entry) => ({ action: 'receipts', sessionId: 's1', generation: 9, receipts: { [sentOps[0]]: entry } });
  for (const invalid of [
    { ...rejection, action: 'ignore' }, { ...rejection, operationId: 'other' }, { ...rejection, sessionId: 'other' },
    { ...rejection, generation: undefined }, { ...rejection, batchId: 'other' }, { ...rejection, questionId: 'other' }
  ]) {
    receiptsValue = receiptEnvelope({ state: 'rejected', rejection: invalid });
    intervals[0].fn();
    await flush();
    assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-57/q1'), '拒绝身份不完整或错误不解除抑制');
  }
  for (const invalid of [{ generation: undefined }, { batchId: 'other' }, { questionId: 'other' }]) {
    receiptsValue = receiptEnvelope({ state: 'accepted', receipt: { ...rejection, outcome: 'delivered', ...invalid } });
    intervals[0].fn();
    await flush();
    assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-57/q1'), '成功回执同样核对题目及世代');
  }
  receiptsValue = receiptEnvelope({ state: 'rejected', rejection });
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(!model.store.getSnapshot().suppressedKeys.has('ask-57/q1'), 'rejected 终局解除抑制（可换答案重试）');

  // ⑤ 解除后用户手动重试照常（成功路径不回归）。
  answerMode = 'ok';
  let done2 = null;
  model.actions.answer(model.store.getSnapshot().items[0], [0], undefined, (ok) => { done2 = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done2, true, '重试成功 onDone(true)');
  model.dispose();
});

test('J57b-REQUERY（客户端 P2④ 返修）：按会话公平轮转重查（不饿死）；迟到 inflight 不改回终局；plain-gone 未知不落 accepted/不解除抑制；账本容量逐出不解除抑制', async () => {
  fixtureScopes.clear();
  for (const id of ["s1","s2","s3"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  const stateValue = { serverNow: 10_000, items: [], generation: 9, capabilities: { operations: 1, receipts: 1 } };
  const receiptsCalls = [];
  let answerCalls = 0;
  let staleReply;
  let holdNextS1 = false;
  let receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 9, receipts: {} } };
  const remoteNs = {
    state: () => Promise.resolve({ ok: true, value: stateValue }),
    receipts: (payload) => {
      receiptsCalls.push(payload);
      if (holdNextS1 && payload.sessionId === 's1') {
        holdNextS1 = false;
        return new Promise((resolve) => { staleReply = resolve; });
      }
      return Promise.resolve(receiptsValue);
    },
    answer: (...args) => { answerCalls += 1; return Promise.reject(new Error('response lost')); }
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

  // ① 两会话各一题、answer 全部 RPC 拒绝 → 两会话各有未终局记录。
  stateValue.items = [
    { batchId: 'ask-s1', sessionId: 's1', questionId: 'q1', question: '题一', options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' },
    { batchId: 'ask-s2', sessionId: 's2', questionId: 'q1', question: '题二', options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' }
  ];
  await intervals[0].fn();
  await settle();
  const snapItems = model.store.getSnapshot().items;
  for (const item of snapItems) {
    let done = null;
    model.actions.answer(item, [0], undefined, (ok) => { done = ok; });
    await settle();
    assert.equal(done, false, 'RPC 拒绝 → onDone(false)');
  }
  const ops = model.store.getSnapshot().unconfirmedOps;
  assert.equal(ops.length, 2, '两会话各一记录');
  assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-s1/q1'), 's1 抑制在场');
  assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-s2/q1'), 's2 抑制在场');

  // ② 公平轮转：连续两次轮询的 receipts 各查一个会话、来回轮换（固定单会话
  // 样本会让他会话永远查不到、队头饿死）。① 的两次 RPC 拒绝各带一次立即复查
  // （RPC-SHAPE／R-02），此前已各发过 receipts——这里只看两次轮询的相对增量；
  // 轮转起点随此前复查次数而定，不钉会话先后，只钉「两轮各查一个会话且互补」。
  const receiptsBefore = receiptsCalls.length;
  await intervals[0].fn();
  await settle();
  await intervals[0].fn();
  await settle();
  const polled = receiptsCalls.slice(receiptsBefore);
  assert.equal(polled.length, 2, '两轮轮询各发一次 receipts');
  assert.deepEqual([...new Set(polled.map((call) => call.sessionId))].sort(), ['s1', 's2'],
    '两轮分查两个会话（轮转——不饿死）');
  assert.deepEqual(polled[0].operationIds, polled[0].operationIds.filter((id) => true), '载荷形状');
  assert.equal(polled[0].operationIds.length, 1, '每会话只带自己的操作（≤32）');

  // ③ 迟到 inflight 不改回终局（单调）：s1 记录先经 receipts 落 accepted，
  // 同一记录再回 inflight → 保持 accepted（抑制不回弹）。
  const s1Op = ops.find((record) => record.sessionId === 's1').opId;
  holdNextS1 = true;
  const beforeHold = receiptsCalls.length;
  intervals[0].fn();
  intervals[0].fn();
  // 轮询两次（两会话各轮到一次）：查 s1 的那一次被扣住，响应稍后才返回。
  const held = receiptsCalls.slice(beforeHold).filter((call) => call.sessionId === 's1');
  assert.equal(typeof staleReply, 'function', 's1 的重查被扣住（响应尚未返回）');
  assert.equal(held.length, 1, '两次轮询里恰一次查 s1');
  assert.equal(held[0].operationIds[0], s1Op, '延迟的响应确实是同一操作的较早查询');
  receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 9,
    receipts: { [s1Op]: { state: 'accepted', receipt: { action: 'answer', operationId: s1Op, sessionId: 's1', generation: 9, batchId: 'ask-s1', questionId: 'q1', outcome: 'delivered' } } } } };
  // 再轮询两次：s1 必有一次带新回执重查（轮转起点不定，不以单次轮询押会话）。
  intervals[0].fn();
  intervals[0].fn();
  await settle();
  assert.equal(model.store.getSnapshot().unconfirmedOps.find((r) => r.opId === s1Op).state, 'accepted', 's1 经 receipts 落 accepted');
  assert.ok(!model.store.getSnapshot().suppressedKeys.has('ask-s1/q1'), '证实的终局解除抑制');
  staleReply({ ok: true, value: { action: 'receipts', sessionId: 's1', generation: 9,
    receipts: { [s1Op]: { state: 'rejected', rejection: { action: 'answer', operationId: s1Op,
      sessionId: 's1', generation: 9, batchId: 'ask-s1', questionId: 'q1' } } } } });
  await settle();
  assert.equal(model.store.getSnapshot().unconfirmedOps.find((r) => r.opId === s1Op).state, 'accepted',
    '同一操作迟到的拒绝终局不能覆盖 accepted');
  assert.ok(!model.store.getSnapshot().suppressedKeys.has('ask-s1/q1'), '抑制不回弹');

  // ④ plain-gone（批次缺席、无终局登记、非未送达）＝未知：不落 accepted、
  // 不解除抑制，只补未确认显示行；记录移入历史集（不占容量、
  // 不再重查：同代重查恒 plain gone，留在重查池只会占满容量）。
  const s2Op = ops.find((record) => record.sessionId === 's2').opId;
  receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's2', generation: 9,
    receipts: { [s2Op]: { state: 'accepted', receipt: { action: 'answer', operationId: s2Op, sessionId: 's2', generation: 9, batchId: 'ask-s2', questionId: 'q1', outcome: 'gone' } } } } };
  await intervals[0].fn();
  await settle();
  assert.equal(model.store.getSnapshot().unconfirmedOps.find((r) => r.opId === s2Op), undefined,
    'plain-gone 记录移入历史集（退出账本——不占容量、不再重查）');
  assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-s2/q1'), '未知不解除抑制（防他处重投双答——历史集同样抑制）');
  // ASK-ACTION-FEEDBACK-01（设计 §4.1）：行不经 state.unconfirmed 名单补出，而由
  // 结果行派生从历史集取——「已停止核对、仍未确认」（无法确认句），带「知道了」。
  assert.ok(model.store.getSnapshot().stoppedOps.some((r) => r.opId === s2Op && r.locked === true),
    'plain-gone 出「已停止核对、仍未确认」的行（结果行派生）');
  // 题在列：行渲染在题卡内（AskItem 元素在面板树里只是未实例化的元素）——实例化
  // 题卡后核对文案（行键＝note-s2 操作号-stopped）。
  const stoppedRow = askNoteWhere(
    react,
    react.render(() => product.AskList({ ask: model })),
    (rowKey) => rowKey === 'note-' + s2Op + '-stopped'
  );
  assert.ok(stoppedRow !== undefined
    && String(stoppedRow.children[0]).trim() === product.DICTIONARIES.en['ask.submitUnconfirmed'],
    '面板经结果行派生在题卡内渲染该行');
  // 历史集不放开旧操作抑制、不自动重投：随后轮询不再查 s2（无未决记录），
  // 也没有任何 answer 重发。
  const answerCallsAfterGone = answerCalls;
  const receiptsCallsAfterGone = receiptsCalls.length;
  await intervals[0].fn();
  await settle();
  assert.equal(answerCalls, answerCallsAfterGone, '历史集不自动重投（零自动重发）');
  assert.ok(!receiptsCalls.slice(receiptsCallsAfterGone).some((call) => call.sessionId === 's2'),
    's2 已无未决记录——不再进入重查轮转');

  // ⑤ 账本容量只逐出**已终局**记录，未决记录永不被
  // 逐出（它们是回执重查的唯一来源，逐出即直回执丢失后永不解锁）：258 题全 RPC
  // 拒绝 → s1Op（accepted）在容量满时被逐出；s2Op 已入历史集不占容量，s3 前 64
  // 条未决填满；第 65 条起**明确拒绝新增**（不发请求、不占抑制），面板按「未
  // 提交＋到原会话查看」既有两键报（全未决占满容量时「等刷新」
  // 不再是可靠出路）。重查四轮（s2 无未决不再轮转）覆盖 s3 全部 64 条。
  stateValue.items = Array.from({ length: 258 }, (_, i) => ({
    batchId: 'ask-s3', sessionId: 's3', questionId: `q${i}`, question: `题三-${i}`, options: [{ label: 'a' }],
    multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open'
  }));
  await intervals[0].fn();
  await settle();
  const s3Items = model.store.getSnapshot().items;
  assert.equal(s3Items.length, 258, '前置：258 题在列');
  for (const item of s3Items) {
    model.actions.answer(item, [0], undefined, () => {});
    await settle();
  }
  const snap5 = model.store.getSnapshot();
  assert.equal(snap5.unconfirmedOps.length, 64, '账本上限 64');
  assert.ok(!snap5.unconfirmedOps.some((r) => r.opId === s1Op), '已终局记录（s1Op accepted）在容量满时被逐出（显示面）');
  assert.ok(!snap5.unconfirmedOps.some((r) => r.opId === s2Op), '历史集记录（s2Op plain-gone）不占容量——恢复路径分离（五轮收尾 ⑤）');
  const ledgerS3 = snap5.unconfirmedOps.filter((r) => r.sessionId === 's3');
  assert.equal(ledgerS3.length, 64, 's3 留存 64 条未决（历史集让出的容量可继续对账新操作）');
  assert.equal(answerCalls, 66, '第 65 条起明确拒绝新增：不发请求（258 题只发出 64 条＋前两题）');
  assert.equal(snap5.callFailed, 'submitRefused', '拒绝新增按可读旗标报');
  // ASK-ACTION-FEEDBACK-01（设计 §4.1）：拒绝新增只出「回答未提交。」单独一句
  //（旧句「到原会话查看」随 state.unconfirmed 名单退出）；行在该题卡片内。
  const refusedRow = askNoteWhere(
    react,
    react.render(() => product.AskList({ ask: model })),
    (rowKey) => rowKey.endsWith('-notSent')
  );
  assert.ok(refusedRow !== undefined
    && String(refusedRow.children[0]).trim() === product.DICTIONARIES.en['ask.notSubmitted'],
  '拒绝新增（账本满且全未决）出「回答未提交。」');
  assert.equal(JSON.stringify(refusedRow).includes('Check the original session first'), false, '不再拼接「到原会话查看」');
  assert.ok(snap5.suppressedKeys.has('ask-s3/q0') && snap5.suppressedKeys.has('ask-s3/q63'),
    '最早与最晚留存记录的抑制在场');
  assert.ok(!snap5.suppressedKeys.has('ask-s3/q64') && !snap5.suppressedKeys.has('ask-s3/q257'),
    '被拒绝的提交不占抑制（零副作用——未发送）');
  const after = receiptsCalls.length;
  for (let i = 0; i < 4; i += 1) {
    intervals[0].fn();
    await settle();
  }
  const s3Pages = receiptsCalls.slice(after).filter((call) => call.sessionId === 's3').map((call) => call.operationIds);
  assert.equal(s3Pages.length, 4, '四轮全查 s3（s2 无未决——历史集不进轮转）');
  assert.equal(new Set(s3Pages.flat()).size, 64, '四轮覆盖 s3 全部 64 条未决（32/轮×4）');
  assert.ok(s3Pages.flat().includes(ledgerS3[0].opId), '最早留存记录仍在重查范围（未被逐出）');

  // ⑥ absent：服务端明确「无此操作记录」——请求从未抵达服务端
  // 账本（区别于读失败/超时的 unconfirmed：那是传输层未知，保持重查）。与
  // plain-gone 同处置：移入历史集（不占容量、不解除抑制、不重投），未确认
  // 显示行照补。两轮重查（32/轮）覆盖 s3 全部 64 条未决。
  const absentReceipts = {};
  ledgerS3.forEach((record) => { absentReceipts[record.opId] = { state: 'absent' }; });
  receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's3', generation: 9,
    receipts: absentReceipts } };
  for (let i = 0; i < 2; i += 1) {
    intervals[0].fn();
    await settle();
  }
  const snap6 = model.store.getSnapshot();
  assert.equal(snap6.unconfirmedOps.length, 0, 'absent 记录全部退出账本（请求从未抵达——修前红：永久 unconfirmed 占满容量）');
  assert.equal(snap6.goneOpCount, 65, '历史集计数经快照可读（s3 的 64 条 absent＋④ 的 s2 plain-gone＝65）');
  assert.ok(snap6.suppressedKeys.has('ask-s3/q0'), 'absent 不解除抑制（防他处重投双答）');
  // ASK-ACTION-FEEDBACK-01（设计 §4.1）：无档位缺席处置不变（进历史集），显示行
  // 断言改经结果行派生。
  assert.ok(snap6.stoppedOps.some((r) => r.sessionId === 's3' && r.scope.questionId === 'q0'),
    'absent 记录经结果行派生出「已停止核对、仍未确认」的行');

  // ⑦ 同代恢复腿（J57b ⑤ 补）：absent 让出容量后**同代**即可继续
  // 对账新操作——否则 64 条永久 unconfirmed 会令容量永久拒绝新提交。
  const item100 = s3Items.find((it) => it.questionId === 'q100');
  let done100 = null;
  model.actions.answer(item100, [0], undefined, (ok) => { done100 = ok; });
  await settle();
  assert.equal(done100, false, 'RPC 拒绝 → onDone(false)');
  assert.equal(model.store.getSnapshot().unconfirmedOps.length, 1, '容量已恢复——新操作入账（修前红：submitRefused 拒绝新增）');
  assert.equal(model.store.getSnapshot().callFailed, 'submit', '新操作按 RPC 拒绝档报（非 submitRefused）');
  const item100Op = model.store.getSnapshot().unconfirmedOps[0].opId;

  // ⑧ 换代收尾：只剩历史集/抑制残留时换代，expired=false 也要
  // 派生——历史集清空、旧代抑制条目按代剪除（否则旧抑制跨代残留）。
  stateValue.generation = 10;
  intervals[0].fn();
  await settle();
  const snap8 = model.store.getSnapshot();
  assert.equal(snap8.generation, 10, '世代推进被采纳');
  assert.equal(snap8.goneOpCount, 0, '换代清空历史集');
  assert.equal(snap8.unconfirmedOps.filter((r) => r.state === 'unconfirmed' || r.state === 'inflight').length,
    0, '旧代未决记录落 stale 终局（显示面退出未决档）');
  assert.ok(!snap8.suppressedKeys.has('ask-s3/q0'), '旧代抑制条目换代剪除（修前红：跨代残留）');
  // ASK-ACTION-FEEDBACK-01（设计 §4.1）：换代收尾的旧代未决记录出一行「已停止
  // 核对、仍未确认」，抑制照旧解除。
  assert.ok(snap8.stoppedOps.some((r) => r.opId === item100Op && r.state === 'stale' && r.locked === false),
    '换代收尾的旧代未决记录出「已停止核对、仍未确认」的行（锁已解除）');

  stateValue.items = [];
  stateValue.statusGaps = [
    { batchId: 'g', sessionId: 's3', kind: 'unconfirmed', questionIds: ['timeout-q'] },
    { batchId: 'g', sessionId: 's3', kind: 'relinquish-undelivered', questionIds: ['revoked-q'] }
  ];
  stateValue.statusPending = [
    { batchId: 'watch', sessionId: 's3', watch: 'failed', questionIds: ['unknown-q'] },
    { batchId: 'armed', sessionId: 's3', watch: 'armed', questionIds: ['waiting-q'] }
  ];
  intervals[0].fn();
  await settle();
  // ASK-ACTION-FEEDBACK-01（设计 §五、AF-14）：面板不渲染 statusGaps 行、显形
  // 不计入；缺口与观察登记留在快照里供诊断与交付对账，「知道了」照旧只收快照里
  // 的该条。
  const gapState = model.store.getSnapshot();
  const hasGap = (snapshot, kind) => snapshot.statusGaps.some((gap) => gap.batchId === 'g' && gap.kind === kind);
  assert.ok(hasGap(gapState, 'unconfirmed') && hasGap(gapState, 'relinquish-undelivered'), '预置缺口仍在快照里');
  assert.equal(gapState.statusPending.length, 2, '观察登记仍在快照里');
  const panel = () => JSON.stringify(react.render(() => product.AskList({ ask: model })));
  assert.doesNotMatch(panel(), /timeout-q/, '面板不再渲染开放缺口行');
  assert.doesNotMatch(panel(), /revoked-q/, '撤权未送达缺口同样不出行');
  assert.doesNotMatch(panel(), /unknown-q/, '观察降级行不出行');
  assert.doesNotMatch(panel(), /waiting-q/, '观察在途行不出行');
  model.actions.dismissStatusGap('g', 'unconfirmed');
  intervals[0].fn();
  await settle();
  const afterDismiss = model.store.getSnapshot();
  assert.ok(!hasGap(afterDismiss, 'unconfirmed'), '「知道了」仍收走快照里的该条缺口');
  assert.ok(afterDismiss.statusGaps.some((gap) => gap.kind === 'relinquish-undelivered'),
    '关闭同批未知行不影响撤权缺口');
  model.dispose();
});

test('J57c-WRITE-BLOCK（客户端 P2⑤ 返修）：写契约未确认（旧线）→ 题卡提交/不答按钮原生 disabled；零题＋legacyServer 时面板横幅可见（座位不消隐）', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  // 旧线：成功读取而无 capabilities 标记 → legacyServer + writeCapable false。
  const stateValue = { serverNow: 10_000, items: [], generation: null };
  const remoteNs = { state: () => Promise.resolve({ ok: true, value: stateValue }) };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
  await intervals[0].fn();
  await settle();
  const state = model.store.getSnapshot();
  assert.equal(state.legacyServer, true, '无能力标记 → 旧线判定');
  assert.equal(state.writeCapable, false, '写契约未确认');

  // 零题＋legacyServer：面板不消隐——横幅可见（座位可见性条件若漏
  // legacyServer，零题时指引不可达）。
  assert.ok(product.askHasFace(state), 'askHasFace 含 legacyServer（零题也显形）');
  const panelNode = react.render(() => product.AskList({ ask: model }));
  assert.equal(panelNode.props.className, 'ats-ask-panel', '零题旧线：面板本体仍渲染');
  const bannerText = JSON.stringify(panelNode);
  assert.ok(bannerText.includes(product.DICTIONARIES.en['ask.panelUnavailable']),
    '旧线横幅在场（panelUnavailable）');

  // 有题时：题卡提交/不答按钮原生 disabled（writeBlocked）。AskItem 是组件
  // 函数——先从 AskList 树中找出其实例节点，再实例化一层取按钮。
  state.items = [{
    batchId: 'ask-legacy', sessionId: 's1', questionId: 'q1', question: '题',
    options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open'
  }];
  const panelWithItem = react.render(() => product.AskList({ ask: model }));
  const findAskItem = (node) => {
    if (node === null || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = findAskItem(child);
        if (found !== null) return found;
      }
      return null;
    }
    if (typeof node.type === 'function' && node.props?.item?.questionId === 'q1') return node;
    return findAskItem(node.children);
  };
  const askItemNode = findAskItem(panelWithItem);
  assert.ok(askItemNode !== null, 'AskItem 实例节点在树中');
  const itemTree = react.render(() => askItemNode.type(askItemNode.props));
  const disabledButtons = [];
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.props?.className === 'ats-ask-submit' || node.props?.className === 'ats-ask-skip') {
      disabledButtons.push(node);
    }
    walk(node.children);
  };
  walk(itemTree);
  assert.equal(disabledButtons.length, 2, '提交/不答两按钮在树中');
  for (const button of disabledButtons) {
    assert.equal(button.props.disabled, true, `${button.props.className} 原生 disabled（写契约未确认）`);
  }
  model.dispose();
});

// J57d-EXTEND-PERSIST（§4.3「禁止无证据新加时」）：同代停用不清未决
// 加时——关闭清账后重开即可在未对账时再次加时（前一次可能已生效，新
// opId 会再次累加）。保留的记录在重开后的回执重查中照常对账，落终局后恢复。
test('J57d-EXTEND-PERSIST（六轮收尾）：同代停用不清未决加时；重开后未对账前不得再加时；回执对账落终局后恢复', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  let scopeListener = null;
  const scope = { getSnapshot: () => snap, subscribe: (fn) => { scopeListener = fn; return () => {}; } };
  const stateValue = { serverNow: 10_000, items: [], generation: 4, capabilities: { operations: 1, receipts: 1 } };
  let receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 4, receipts: {} } };
  const extendCalls = [];
  const remoteNs = {
    state: () => Promise.resolve({ ok: true, value: stateValue }),
    // extend 的回执按发送载荷逐项回显（identityMatches 用）——成功档可控翻转。
    extendReply: null,
    extend: (p) => {
      extendCalls.push(p);
      return remoteNs.extendReply === null
        ? Promise.reject(new Error('response lost'))
        : Promise.resolve(remoteNs.extendReply(p));
    },
    receipts: () => Promise.resolve(receiptsValue)
  };
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, remoteNs);
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
  // 首查完成（writeCapable＋世代证实）后再动作——与真实面板时序一致。
  await settle();
  // ① 未确认加时在册（RPC 拒绝——响应丢失形态）。
  model.actions.extendSession('s1', () => {});
  await settle();
  assert.equal(extendCalls.length, 1, '前次加时已发出');
  assert.equal(model.store.getSnapshot().unconfirmedOps.length, 1, '未决加时入账');
  // ② 同代停用：未决 extend 记录不清账（其余记录照旧清）。
  snap = { status: 'ready', value: { askTakeover: false }, user: {} };
  scopeListener();
  assert.equal(model.store.getSnapshot().unconfirmedOps.filter((r) => r.action === 'extend').length, 1,
    '停用不清未决加时（修前红：清掉后重开即可无证据再加时）');
  // ③ 重开（同代）：前次未对账——再次加时被动作层拒绝（不发请求）。
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  scopeListener();
  await settle();
  let extendDone = null;
  model.actions.extendSession('s1', (ok) => { extendDone = ok; });
  await settle();
  assert.equal(extendDone, false, '未对账的加时 → onDone(false)');
  assert.equal(extendCalls.length, 1, '不发起第二次加时（禁止无证据新加时）');
  assert.equal(model.store.getSnapshot().callFailed, 'extend', '按「可能已生效」档报');
  // ④ 回执重查证实前次加时落终局（accepted）→ 恢复加时。
  const pendingOp = model.store.getSnapshot().unconfirmedOps.find((r) => r.action === 'extend').opId;
  receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 4,
    receipts: { [pendingOp]: { state: 'accepted', receipt: { action: 'extend', operationId: pendingOp,
      sessionId: 's1', generation: 4, extended: 1 } } } } };
  intervals[0].fn();
  await settle();
  assert.equal(model.store.getSnapshot().unconfirmedOps.find((r) => r.opId === pendingOp).state, 'accepted',
    '重查证实前次加时终局');
  remoteNs.extendReply = (p) => ({ ok: true, value: { ...p, extended: 1 } });
  let reopenDone = null;
  model.actions.extendSession('s1', (ok) => { reopenDone = ok; });
  await settle();
  assert.equal(extendCalls.length, 2, '前次落终局后恢复加时');
  assert.equal(reopenDone, true, '恢复后的加时按成功回执报');
  model.dispose();
});

// J57d-ABSENT：absent 只证明「读时未
// 入账」——原写 RPC 可能仍在途（网关受理有异步步骤，重查可先于原写到达）。
// 未证截止 absent 的 extend 记录移入「absent 待证实」态：不占容量、留在只读
// 重查池，sessionExtendPending 继续阻止——删除未决记录即解锁，第二次
// 加时可在第一次延迟到达前发出、两笔均执行。**解锁只凭服务端证据**
//（acceptanceClosed／已证终局／换代），客户端本地时钟不参与——快钟/慢钟行为
// 一致；换代按记录世代清理。
test('J57d-ABSENT（八轮收尾 ①）：未证截止 absent 不解阻止且不占容量——客户端时钟（快/慢）不参与解锁；服务端 acceptanceClosed 才回收', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {} };
  const stateValue = { serverNow: 10_000, items: [], generation: 4, capabilities: { operations: 1, receipts: 1 } };
  const extendCalls = [];
  let receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 4, receipts: {} } };
  const remoteNs = {
    state: () => Promise.resolve({ ok: true, value: stateValue }),
    // 第一笔加时的响应**永不到达**（延迟形态——原写可能在途）。
    extend: (p) => { extendCalls.push(p); return new Promise(() => {}); },
    receipts: () => Promise.resolve(receiptsValue)
  };
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, remoteNs);
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
  const realNow = Date.now;
  let fakeNow = 1_000_000_000;
  Date.now = () => fakeNow;
  try {
    await settle();
    // ① 未确认加时在册（响应丢失——原写在途）。
    model.actions.extendSession('s1', () => {});
    await settle();
    assert.equal(extendCalls.length, 1, '前次加时已发出');
    assert.equal(model.store.getSnapshot().unconfirmedOps.length, 1, '未决加时入账');
    const absentOp = model.store.getSnapshot().unconfirmedOps[0].opId;
    // ② 回执重查先到：受理窗内的 absent（服务端 acceptanceOpen:true）→ 记录
    // 退出账本（让出容量）但**不进历史集、不解除加时阻止**。
    receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 4,
      receipts: { [absentOp]: { state: 'absent', acceptanceOpen: true } } } };
    intervals[0].fn();
    await settle();
    assert.ok(model.store.getSnapshot().absentExtendSessions instanceof Set
      && model.store.getSnapshot().absentExtendSessions.has('s1'),
      'absent 待证实记录退出容量账本、进 absent 池（让出容量——修前红：占着重查池/容量；十轮收尾 ① 后仍经显示派生出行）');
    assert.equal(model.store.getSnapshot().goneOpCount, 0, '不进历史集（窗内缺席对题级与加时同样进池，历史集只收 plain gone 与无档位缺席）');
    // ③ 重复点击：原写可能在途——第二次加时不发（absent 即删记录即解锁、
    // 两笔均执行）。快钟不参与解锁——本地时钟偏差/跳变不得早放行。
    let againDone = null;
    model.actions.extendSession('s1', (ok) => { againDone = ok; });
    await settle();
    assert.equal(againDone, false, 'absent 待证实期间（本地钟已超窗）→ onDone(false)');
    assert.equal(extendCalls.length, 1, '不发起第二次加时（本地时钟不参与解锁）');
    assert.equal(model.store.getSnapshot().callFailed, null,
      '本地零执行拒绝不写未确认旗标（未发送不报成结果未知）');
    // ④ absent 待证实记录仍在只读重查池：仍 acceptanceOpen 的重查不改变状态；
    // 服务端回执升格 acceptanceClosed（服务端时刻距创建时刻超窗——原写再不能
    // 入账）→ 回收解锁，新加时可发。**慢钟**（本地时刻远滞后）同样不影响——
    // 解锁凭服务端标记，不凭本地计时。
    fakeNow -= 10 * 60 * 1000;
    intervals[0].fn();
    await settle();
    assert.ok(model.store.getSnapshot().absentExtendSessions instanceof Set
      && model.store.getSnapshot().absentExtendSessions.has('s1'), '重查仍 open 的 absent：状态不变（仍在 absent 池）');
    let blockedDone = null;
    model.actions.extendSession('s1', (ok) => { blockedDone = ok; });
    await settle();
    assert.equal(blockedDone, false, '慢钟下未证截止仍阻止（钟不一致方向同样保守）');
    assert.equal(extendCalls.length, 1, '慢钟不产生第二笔');
    receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 4,
      receipts: { [absentOp]: { state: 'absent', acceptanceClosed: true } } } };
    intervals[0].fn();
    await settle();
    let unlockedDone = null;
    model.actions.extendSession('s1', (ok) => { unlockedDone = ok; });
    await settle();
    assert.equal(extendCalls.length, 2, '服务端 acceptanceClosed → absent 回收 → 新加时发出');
    assert.notEqual(extendCalls[1].operationId, extendCalls[0].operationId, '新操作号（新一次加时）');
    // ⑤ 换代收尾腿：只剩 absent 待证实残留时换代——清空并解锁
    // （④ 的新加时响应同样永不到达，形成「仅有 absentExtendOps/未决残留」形态）。
    stateValue.generation = 12;
    intervals[0].fn();
    await settle();
    let afterGenDone = null;
    model.actions.extendSession('s1', (ok) => { afterGenDone = ok; });
    await settle();
    assert.equal(extendCalls.length, 3, '换代清空 absent 待证实残留＋旧代未决 → 恢复加时');
  } finally {
    Date.now = realNow;
    model.dispose();
  }
});

// J57e-ABSENT-LATE：「首次
// absent→旧写在受理窗内成功、直回执丢失」的形态——服务端**延迟入账**（真实
// AskTakeoverService：迟到执行后落 accepted 终局），此后 receipts 重查返回真实
// accepted 回执 → 回收待证实记录、解除加时阻止（不依赖 acceptanceClosed；抑制
// 同步解除）；此前 absent/acceptanceOpen 不解锁。本用例用真实服务的延迟入账，
// 不用写入替身加手工构造的 accepted 回执（替身不证服务端行为）。
hostTest('J57e-ABSENT-LATE（九轮收尾 ②）：真实服务迟到执行（延迟入账）→ 重查 accepted 才回收解锁；此前 absent/open 不解锁', async () => {
  fixtureScopes.clear();
  for (const id of ["s-j57e"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {} };
  // 真实服务半边：注册表假钟与客户端 Date.now 共用同一 `now`（操作 ID 创建时刻
  // 与服务端受理窗在同一时间轴上）。
  let now = 10_000;
  const realNow = Date.now;
  Date.now = () => now;
  try {
    const { registry } = makeRegistry({ clock: () => now });
    const service = makeAskService({ reflect: { provide() {} } }, registry);
    // 建在窗真批——迟到执行须实际接单（extended>0
    // 且 deadline 延长），不只证 absent/accepted 的状态机走位。
    const holder = fakeAgent('s-j57e');
    registry.take(makeRequest(holder, [Q('q1')]), holder);
    const liveBatch = Array.from(registry.batches.values())
      .find((b) => b.sessionId === 's-j57e');
    assert.ok(liveBatch !== undefined, '前置：s-j57e 有在窗真批（open＋未答）');
    const deadlineBefore = liveBatch.expiresAt;
    // ASK-EXTEND-TARGET-TIME-021：点击时面板显示在窗批次，客户端随请求带上点击
    // 时刻（权威选择依据）与批次快照（旧服务端兼容）。
    const stateValue = { serverNow: now, items: [{ batchId: liveBatch.batchId,
      sessionId: 's-j57e', questionId: 'q1', question: '题', options: [{ label: 'a' }],
      multiSelect: false, receivedAt: now, expiresAt: liveBatch.expiresAt, phase: 'open' }],
      generation: service.generation, capabilities: { operations: 1, receipts: 1 } };
    const extendSubmissions = [];
    // 延迟入账：写请求已发出但服务端尚未执行（网关异步步骤只延迟时序，不改执
    // 行语义——执行与回执都出自真实服务）；直回执恒丢失（promise 永不兑现）。
    const remoteNs = {
      state: () => Promise.resolve({ ok: true, value: stateValue }),
      extend: (p) => { extendSubmissions.push(p); return new Promise(() => {}); },
      receipts: async (p) => ({ ok: true, value: await service.receipts(p) })
    };
    const model = product.createAskModel({ configForms: { get: () => scope } }, remoteNs);
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
    await settle();
    model.actions.extendSession('s-j57e', () => {});
    await settle();
    const absentOp = model.store.getSnapshot().unconfirmedOps[0].opId;
    // ① 重查（服务端尚未执行）：真实 receiptOf → 无记录且受理窗内 →
    // absent+acceptanceOpen——不解锁（原写可能仍在途）。
    intervals[0].fn();
    await settle();
    assert.ok(model.store.getSnapshot().absentExtendSessions instanceof Set
      && model.store.getSnapshot().absentExtendSessions.has('s-j57e'), '前置：absent 待证实态（退出容量账本、进 absent 池）');
    let blockedDone = null;
    model.actions.extendSession('s-j57e', (ok) => { blockedDone = ok; });
    await settle();
    assert.equal(blockedDone, false, '前置：absent/open 仍阻止（不解锁）');
    assert.equal(extendSubmissions.length, 1, '不发起第二笔加时');
    // ② 服务端迟到执行：真实 service.extend（入账→执行→accepted 终局落账）；
    // 直回执保持丢失（客户端的写 promise 不兑现）。
    const lateReceipt = await service.extend(extendSubmissions[0]);
    assert.equal(lateReceipt.action, 'extend', '真实服务执行并落 accepted（迟到入账）');
    // 迟到执行实际接单——在窗真批被延长（extended>0 且 deadline 实际
    // 延长；items:[] 的形态无接单、extended 恒 0 无从断言）。
    assert.equal(lateReceipt.extended, 1, '迟到执行实际接单：在窗真批被延长（extended>0）');
    assert.equal(liveBatch.expiresAt, deadlineBefore + 60_000, '迟到执行实际加时：deadline += 缺省 askExtendMs(60s)');
    // ③ 重查：真实 accepted 回执（完整身份）→ 回收待证实记录、恢复加时。
    intervals[0].fn();
    await settle();
    model.actions.extendSession('s-j57e', () => {});
    await settle();
    assert.equal(extendSubmissions.length, 2, '已证终局（真实 accepted）→ 回收待证实记录 → 恢复加时（第二笔真实发出）');
    model.dispose();
  } finally {
    Date.now = realNow;
  }
});

// J57f-ABSENT-REOPEN：停用置
// generation=null 后重开，服务世代未变（同代）——首读不得无条件清 absent 待
// 证实记录——否则一次启停即清空、第二笔加时被放出；只有
// 记录世代≠当前服务世代的条目才随换代清理。
test('J57f-ABSENT-REOPEN（八轮收尾 ①(c)）：同代停用重开不清 absent 待证实记录——仍阻止第二笔；世代真换才清理', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  let scopeListener = null;
  const scope = { getSnapshot: () => snap, subscribe: (fn) => { scopeListener = fn; return () => {}; } };
  const stateValue = { serverNow: 10_000, items: [], generation: 4, capabilities: { operations: 1, receipts: 1 } };
  const extendCalls = [];
  let receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 4, receipts: {} } };
  const remoteNs = {
    state: () => Promise.resolve({ ok: true, value: stateValue }),
    extend: (p) => { extendCalls.push(p); return new Promise(() => {}); },
    receipts: () => Promise.resolve(receiptsValue)
  };
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, remoteNs);
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
  await settle();
  model.actions.extendSession('s1', () => {});
  await settle();
  const absentOp = model.store.getSnapshot().unconfirmedOps[0].opId;
  receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 4,
    receipts: { [absentOp]: { state: 'absent', acceptanceOpen: true } } } };
  intervals[0].fn();
  await settle();
  assert.ok(model.store.getSnapshot().absentExtendSessions instanceof Set
    && model.store.getSnapshot().absentExtendSessions.has('s1'), '前置：absent 待证实态（退出容量账本、进 absent 池）');
  // ① 停用（generation=null）→ 重开：服务世代仍 4（同代）——首读不清同代记录。
  snap = { status: 'ready', value: { askTakeover: false }, user: {} };
  scopeListener();
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  scopeListener();
  await settle();
  let reopenedDone = null;
  model.actions.extendSession('s1', (ok) => { reopenedDone = ok; });
  await settle();
  assert.equal(reopenedDone, false, '同代重开：absent 待证实记录仍在 → 拒绝（修前红：一次启停即放出第二笔）');
  assert.equal(extendCalls.length, 1, '同代重开不发起第二次加时');
  // ② 真换服务世代（4→9）：记录世代≠当前世代 → 清理、恢复。
  stateValue.generation = 9;
  intervals[0].fn();
  await settle();
  model.actions.extendSession('s1', () => {});
  await settle();
  assert.equal(extendCalls.length, 2, '世代真换 → 清理 absent 待证实残留 → 恢复加时');
  model.dispose();
});

// J57b-GEN-WRAP（换代收尾「仅有历史/抑制残留」形态）：账本无未决
// 记录、只剩 gone 历史集与抑制残留（以及 absent 待证实 extend 残留）时换代，
// 收尾派生仍须执行——历史集清空、旧代抑制剪除、absentExtendOps 清空。
test('J57b-GEN-WRAP（七轮收尾 ⑤）：仅有历史集/抑制残留的换代清空派生；absent 待证实残留随换代清空并解除加时阻止', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {} };
  const stateValue = { serverNow: 10_000, items: [], generation: 6, capabilities: { operations: 1, receipts: 1 } };
  let receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 6, receipts: {} } };
  const extendCalls = [];
  const remoteNs = {
    state: () => Promise.resolve({ ok: true, value: stateValue }),
    answer: () => Promise.reject(new Error('response lost')),
    extend: (p) => { extendCalls.push(p); return new Promise(() => {}); },
    receipts: () => Promise.resolve(receiptsValue)
  };
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, remoteNs);
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
  const realNow = Date.now;
  Date.now = () => 1_000_000_000;
  try {
    await settle();
    // ① 题级无档位的缺席（历史集＋抑制残留——账本无未决记录）。
    stateValue.items = [{ batchId: 'ask-w', sessionId: 's1', questionId: 'q1', question: '题',
      options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' }];
    intervals[0].fn();
    await settle();
    model.actions.answer(model.store.getSnapshot().items[0], [0], undefined, () => {});
    await settle();
    const goneOp = model.store.getSnapshot().unconfirmedOps[0].opId;
    receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 6,
      receipts: { [goneOp]: { state: 'absent' } } } };
    intervals[0].fn();
    await settle();
    assert.equal(model.store.getSnapshot().unconfirmedOps.length, 0, '前置：账本无未决（仅历史集/抑制残留）');
    assert.equal(model.store.getSnapshot().goneOpCount, 1, '前置：历史集在册');
    assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-w/q1'), '前置：抑制残留');
    // ① 补（ASK-ACTION-FEEDBACK-01 设计 §4.1）：带 acceptanceOpen 的题级记录进缺席
    // 待证实池，同题抑制在场。
    stateValue.items.push({ ...stateValue.items[0], questionId: 'q2', question: '题二' });
    intervals[0].fn();
    await settle();
    model.actions.answer(model.store.getSnapshot().items[1], [0], undefined, () => {});
    await settle();
    const openOp = model.store.getSnapshot().unconfirmedOps[0].opId;
    receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 6,
      receipts: { [goneOp]: { state: 'absent' }, [openOp]: { state: 'absent', acceptanceOpen: true } } } };
    intervals[0].fn();
    await settle();
    assert.equal(model.store.getSnapshot().unconfirmedOps.length, 1, '带 acceptanceOpen 的题级记录留在缺席待证实池');
    assert.equal(model.store.getSnapshot().unconfirmedOps[0].opId, openOp, '就是那条记录');
    assert.ok(model.store.getSnapshot().suppressedKeys.has('ask-w/q2'), '同题提交/不答抑制在场');
    // ② absent 待证实的 extend 残留（受理窗内——阻止新加时）。
    model.actions.extendSession('s1', () => {});
    await settle();
    const extendOp = model.store.getSnapshot().unconfirmedOps.find((record) => record.action === 'extend').opId;
    receiptsValue = { ok: true, value: { action: 'receipts', sessionId: 's1', generation: 6,
      receipts: { [goneOp]: { state: 'absent' }, [openOp]: { state: 'absent', acceptanceOpen: true },
        [extendOp]: { state: 'absent', acceptanceOpen: true } } } };
    intervals[0].fn();
    await settle();
    assert.ok(model.store.getSnapshot().absentExtendSessions instanceof Set
      && model.store.getSnapshot().absentExtendSessions.has('s1'), '前置：extend 也只剩 absent 待证实残留');
    let blockedDone = null;
    model.actions.extendSession('s1', (ok) => { blockedDone = ok; });
    await settle();
    assert.equal(blockedDone, false, '前置：absent 待证实残留仍阻止加时');
    assert.equal(extendCalls.length, 1, '前置：不发起第二次加时');
    // ③ 换代（仅残留形态——账本无未决记录，expired=false 路径）：收尾派生仍执行。
    stateValue.generation = 7;
    intervals[0].fn();
    await settle();
    const wrapped = model.store.getSnapshot();
    assert.equal(wrapped.goneOpCount, 0, '仅有历史集残留的换代清空（派生执行——修前漏处理形态）');
    assert.ok(!wrapped.suppressedKeys.has('ask-w/q1'), '仅有抑制残留的换代剪除');
    // ASK-ACTION-FEEDBACK-01（设计 §4.1）：池内题级与加时记录换代时清出池、抑制按代
    // 剪除，各出一行「已停止核对、仍未确认」（结果行派生），锁随之解除。
    assert.ok(!wrapped.suppressedKeys.has('ask-w/q2'), '池内题级记录的抑制按代剪除');
    assert.equal(wrapped.absentExtendSessions.has('s1'), false, '加时缺席待证实残留随换代清出');
    assert.equal(wrapped.unconfirmedOps.some((record) => record.state === 'unconfirmed'), false, '无未决记录残留');
    assert.ok(wrapped.stoppedOps.some((r) => r.opId === openOp && r.state === 'stale' && r.locked === false),
      '池内题级记录换代收尾：出一行「已停止核对、仍未确认」');
    assert.ok(wrapped.stoppedOps.some((r) => r.opId === extendOp && r.state === 'stale'),
      '加时缺席待证实残留同样出一行「已停止核对、仍未确认」');
    let reopenedDone = null;
    model.actions.extendSession('s1', (ok) => { reopenedDone = ok; });
    await settle();
    assert.equal(extendCalls.length, 2, 'absent 待证实残留随换代清空 → 加时恢复');
  } finally {
    Date.now = realNow;
    model.dispose();
  }
});

hostTest('J58b-CAPABILITY：从实际入口识别宿主；能力缺席交原生；撤权交还保留业务语义', async () => {
  // 两个邻近安装的版本不同；只有实际 CLI 入口所属包能提供版本。
  const fixture = mkdtempSync(join(ROOT, '.ask-host-'));
  try {
    const install = (at, version) => {
      const root = join(at, 'node_modules', '@deepseek-ai', 'dsh');
      const entry = join(root, 'lib', 'bin.js');
      mkdirSync(join(root, 'lib'), { recursive: true });
      writeFileSync(entry, '');
      writeFileSync(join(root, 'package.json'), JSON.stringify({
        name: '@deepseek-ai/dsh', version, bin: { dsh: 'lib/bin.js' }, exports: { './package.json': './package.json' }
      }));
      return entry;
    };
    install(fixture, '0.2.1-rc.4');
    const actual = install(join(fixture, 'actual'), '0.2.1-rc.5');
    assert.equal(askHostVersionFromEntry(actual), '0.2.1-rc.5');
    mkdirSync(join(fixture, 'lib'));
    const wrapper = join(fixture, 'lib', 'bin.js');
    writeFileSync(wrapper, '');
    assert.equal(askHostVersionFromEntry(wrapper), null, '能解析到祖先宿主包不等于由该包启动');
    assert.equal(askHostVersionFromEntry(join(fixture, 'missing.js')), null);
    assert.equal(resolveAskHostVersion(), null, '测试进程入口不是 DSH CLI');
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }

  // 运行时解析路径（mountListener askAuth:null → applyHostHalf 无覆盖）：出厂
  // 空表 → 能力检查不放行。判据：四条件全满足也交还原生链——能力检查先于判定①。
  try {
    const timer = fakeTimer();
    const agent = fakeAgent();
    const { listener } = mountListener({
      timer, askAuth: null,
      config: { toolName: 'async_run', askTakeover: true },
      services: fakeServices(agent)
    });
    let nextArg = null;
    const next = () => { nextArg = 'called'; return 'native-result'; };
    const result = listener(makeRequest(agent, [Q('q1')]), next);
    assert.equal(nextArg, 'called', '未验证宿主＝不接管新请求（fail-closed 交还原生）');
    assert.equal(result, 'native-result', '返回值透传原生链');
    assert.equal(timer.armed.length, 0, '零批次（能力检查先于 take）');
  } finally {
    clearSnapshot();
  }

  // 翻转关 → relinquish 安全交还（host.js 的 auth-config-lost 路径语义；分两
  // 形态）：
  // 形态一（无落定题的未结批）：以 next() 结果回投（原生链接管继续等人）；
  // 形态二（部分已答的未结批）：不再整批交还（next() 会把已答题重新问一遍——
  // 丢已答又重问）——已收集答案经迟到通道补投后原调用按取消形状显式拒绝；
  // 两种形态交还后批次记录都缺席 → 后续提交按「未送达」如实回（不冒领终局）。
  const fakeReflectCtx = { reflect: { provide() {} } };
  // 形态一：全 open 批 → next() 可逆交还。
  {
    const agentU = fakeAgent('s-rlq-u');
    const { registry, timer } = makeRegistry();
    const service = makeAskService(fakeReflectCtx, registry);
    const nextU = () => ({ native: true });
    const pendingU = registry.take(makeRequest(agentU, [Q('q1')]), agentU, nextU);
    registry.relinquish('auth-config-lost:h1/remoteAccess:a,b');
    const handed = await pendingU;
    assert.deepEqual(handed, { native: true }, '全 open 未结批以 next() 结果交还原生链');
    assert.equal(registry.batches.size, 0, '注册表清空');
  }
  // 形态二：部分已答批 → 取消拒绝＋已答补投。
  const agent2 = fakeAgent('s-rlq');
  const { registry: registry2, timer: timer2 } = makeRegistry();
  const service2 = makeAskService(fakeReflectCtx, registry2);
  const next2 = () => ({ native: true });
  const pending2 = registry2.take(makeRequest(agent2, [Q('q1'), Q('q2')]), agent2, next2);
  const { items: items2 } = registry2.stateItems();
  const batch2Id = items2[0].batchId;
  const answered = await service2.answer(envelopeOf(service2, 'answer',
    { batchId: batch2Id, questionId: 'q1', selected: [0] }, { sessionId: 's-rlq' }));
  assert.equal(answered.outcome, 'delivered', '前置：q1 已答（批未结）');
  registry2.relinquish('auth-config-lost:h1/remoteAccess:a,b');
  await assert.rejects(() => pending2, (error) => error?.code === 'ASK_ABORTED',
    '部分已答批 → 原调用按取消形状显式拒绝（不重问）');
  assert.equal(registry2.batches.size, 0, '注册表清空');
  // q1 已答事实经迟到作答通道补投（通知形——模型仍能看到用户已给的事实）。
  const lateNotice = (agent2.injectCalls ?? []).find(
    (message) => message?.source?.kind === 'async-tools-late-answer' && message?.source?.questionId === 'q1');
  assert.ok(lateNotice !== undefined, '已收集答案经迟到通道补投（不丢已答）');
  assert.ok(typeof lateNotice.content[0].text === 'string' && lateNotice.content[0].text.includes('问题文本 q1'),
    '补投通知自含题面（迟到作答同款通知形）');
  // 未送达题（q2 open）按批入账——relinquish-undelivered 缺口可
  // 见（取消通知只覆盖已决题，剩余未送达题不静默）；补投武装的滞留观察保持
  // armed（不再被撤权清掉——末步竞态防护延续）。
  const gaps2 = registry2.stateItems().statusGaps;
  assert.ok(gaps2.some((gap) => gap.kind === 'relinquish-undelivered' && gap.questionIds.includes('q2')),
    'A④：未送达题（q2）按批登记 relinquish-undelivered 缺口（账本可见）');
  assert.ok(registry2.sweeps.size >= 1, 'A④：补投武装的滞留观察保持 armed（relinquish 不清观察）');
  const afterLoss = await service2.answer(envelopeOf(service2, 'answer',
    { batchId: batch2Id, questionId: 'q2', selected: [0] }, { sessionId: 's-rlq' }));
  assert.deepEqual(afterLoss,
    { action: 'answer', generation: service2.generation, operationId: afterLoss.operationId,
      sessionId: 's-rlq', batchId: batch2Id, questionId: 'q2', outcome: 'gone', undelivered: true },
    '交还后提交＝记录缺席同判未送达（req :419）');
  // 补投状态无法确认的已答题进 lost 名单（可见、不静默，行说「无法确认」）。
  {
    const agentL = fakeAgent('s-rlq-l');
    agentL.inject = () => { throw new Error('late channel down'); };
    const { registry, timer } = makeRegistry();
    const service = makeAskService(fakeReflectCtx, registry);
    const pending = registry.take(makeRequest(agentL, [Q('q1'), Q('q2')]), agentL, () => ({ native: true }));
    const { items } = registry.stateItems();
    const answeredL = await service.answer(envelopeOf(service, 'answer',
      { batchId: items[0].batchId, questionId: 'q1', selected: [0] }, { sessionId: 's-rlq-l' }));
    assert.equal(answeredL.outcome, 'delivered', '前置：q1 已答');
    registry.relinquish('auth-config-lost:test');
    const lost = registry.stateItems().lost;
    assert.equal(lost.length, 1, '补投状态无法确认 → lost 名单（可见，不静默）');
    assert.equal(lost[0].questionId, 'q1', '题号正确');
    assert.equal(lost[0].unknown, true, '调用抛错且收件箱无同 id 消息：按无法确认，不冒充未送达');
    timer.fire(0);
    await pending.then(() => {}, () => {});
  }

  // 已结批（expired 留驻）交还：不改写结果，open 题记 swept 终局——后续提交
  // 按可证清扫事实回未送达。
  const agent3 = fakeAgent('s-rlq2');
  agent3.inject = () => { throw new Error('status channel unavailable'); };
  const { registry: registry3, timer: timer3 } = makeRegistry();
  const service3 = makeAskService(fakeReflectCtx, registry3);
  const pending3 = registry3.take(makeRequest(agent3, [Q('q3')]), agent3);
  const { items: items3 } = registry3.stateItems();
  const batch3Id = items3[0].batchId;
  timer3.fire(0);
  await pending3;
  registry3.relinquish('auth-config-lost:test');
  const gaps = (await service3.state()).statusGaps.filter((gap) => gap.batchId === batch3Id);
  assert.deepEqual(gaps.map(({ kind, questionIds }) => [kind, questionIds]), [
    ['unconfirmed', ['q3']], ['relinquish-undelivered', ['q3']]
  ], '状态投递未知与撤权交还未送达同时经 state RPC 返回');

  for (const next of [undefined, () => { throw new Error('no native handler'); }]) {
    const agent = fakeAgent('s-rlq-no-next');
    const { registry } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent, next);
    const batchId = registry.stateItems().items[0].batchId;
    registry.relinquish('auth-config-lost:test');
    await assert.rejects(pending, { code: 'ASK_ABORTED' });
    assert.deepEqual(registry.stateItems().statusGaps.map(({ batchId: id, kind, questionIds }) => [id, kind, questionIds]),
      [[batchId, 'relinquish-undelivered', ['q1', 'q2']]]);
  }
  // 交还的 Promise **异步拒绝**——若直接采纳
  // 拒绝的 Promise，会不进同步 catch、无缺口记录且原生错误原样泄给调用方。三形态：
  // (a) 非取消形状的拒绝 → 取消形状（ASK_ABORTED）＋ relinquish-undelivered 缺口；
  {
    const agent = fakeAgent('s-rlq-async');
    const { registry } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent,
      () => Promise.reject(new Error('native answerer crashed')));
    const batchId = registry.stateItems().items[0].batchId;
    registry.relinquish('auth-config-lost:test');
    await assert.rejects(pending, { code: 'ASK_ABORTED' }, '异步拒绝 → 取消形状（原生错误不泄出）');
    await flush();
    assert.deepEqual(registry.stateItems().statusGaps.map(({ batchId: id, kind, questionIds }) => [id, kind, questionIds]),
      [[batchId, 'relinquish-undelivered', ['q1', 'q2']]], '异步拒绝同登记缺口（未送达不静默）');
  }
  // (b) 原生链自己的取消（宿主 UserQuestionError/ASK_ABORTED——用户在原生卡取消
  //     或回合中止）→ 原样透传同一错误对象、不登记缺口（不是交还失败）。
  {
    const agent = fakeAgent('s-rlq-abort');
    const { registry } = makeRegistry();
    const nativeAbort = Object.assign(
      new Error('ask_user_question was aborted before the user answered'),
      { name: 'UserQuestionError', code: 'ASK_ABORTED' });
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent, () => Promise.reject(nativeAbort));
    registry.relinquish('auth-config-lost:test');
    await assert.rejects(pending, (error) => error === nativeAbort, '原生链自己的取消原样透传（同一错误对象）');
    await flush();
    assert.equal(registry.stateItems().statusGaps.length, 0, '原生取消不是交还失败——不登记缺口');
  }
  // (c) disposeAll 路径的异步拒绝 → 同按取消形状（卸载后无账可记，不悬空）。
  {
    const agent = fakeAgent('s-disp-async');
    const { registry } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent,
      () => Promise.reject(new Error('native answerer crashed')));
    registry.disposeAll();
    await assert.rejects(pending, { code: 'ASK_ABORTED' }, '卸载路径异步拒绝同按取消形状');
  }
  // (d) 同步原生取消：next() 同步抛 UserQuestionError/ASK_ABORTED
  //     → 与异步取消共用 isNativeAskAbort 判读——原样透传同一错误对象、不登记
  //     缺口（不改写为合成 ASK_ABORTED、不登记 relinquish-undelivered）。
  {
    const agent = fakeAgent('s-rlq-sync-abort');
    const { registry } = makeRegistry();
    const nativeAbort = Object.assign(
      new Error('ask_user_question was aborted before the user answered'),
      { name: 'UserQuestionError', code: 'ASK_ABORTED' });
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent, () => { throw nativeAbort; });
    registry.relinquish('auth-config-lost:test');
    await assert.rejects(pending, (error) => error === nativeAbort, '同步原生取消原样透传（同一错误对象）');
    assert.equal(registry.stateItems().statusGaps.length, 0, '同步原生取消不登记缺口');
  }
  // (e) thenable 的 then getter 抛错：`typeof handed.then` 若在
  //     try 外读 getter，抛错会中断撤权扫描（后续批次不交还）。Promise 同化把
  //     getter 抛错按拒绝进同一失败路径：本批取消形状＋登记缺口，扫描继续。
  {
    const agent = fakeAgent('s-rlq-getter');
    const { registry } = makeRegistry();
    const pendingBad = registry.take(makeRequest(agent, [Q('q1')]), agent,
      () => ({ get then() { throw new Error('then getter exploded'); } }));
    const pendingGood = registry.take(makeRequest(agent, [Q('q2')]), agent, () => ({ native: true }));
    const badBatchId = registry.stateItems().items.find((i) => i.questionId === 'q1').batchId;
    registry.relinquish('auth-config-lost:test');
    await assert.rejects(pendingBad, { code: 'ASK_ABORTED' }, 'then getter 抛错 → 本批取消形状（不中断）');
    await flush();
    assert.deepEqual(registry.stateItems().statusGaps.map(({ batchId, kind, questionIds }) => [batchId, kind, questionIds]),
      [[badBatchId, 'relinquish-undelivered', ['q1']]], 'getter 抛错同登记缺口（未送达不静默）');
    assert.deepEqual(await pendingGood, { native: true }, '后续批次照常交还（扫描不中断——修前红）');
  }
  // (f) disposeAll 路径的 then getter 抛错 → 同按取消形状（不悬空、不抛出扫描）。
  {
    const agent = fakeAgent('s-disp-getter');
    const { registry } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent,
      () => ({ get then() { throw new Error('then getter exploded'); } }));
    registry.disposeAll();
    await assert.rejects(pending, { code: 'ASK_ABORTED' }, '卸载路径 getter 抛错同按取消形状');
  }
  const afterSwept = await service3.answer(envelopeOf(service3, 'answer',
    { batchId: batch3Id, questionId: 'q3', selected: [0] }, { sessionId: 's-rlq2' }));
  assert.deepEqual(afterSwept,
    { action: 'answer', generation: service3.generation, operationId: afterSwept.operationId,
      sessionId: 's-rlq2', batchId: batch3Id, questionId: 'q3', outcome: 'gone', undelivered: true },
    'expired 批交还后 open 题记 swept → 可证未送达');
});

hostTest('J59-STATUS-VERIFY（ASK-TRANSCRIPT-STATUS-01）：未答题不出答案项（§12.1）；投递证据两分支——已接受→登记＋只补醒不重投、缺席/不可读＝未知→不重投＋未确认缺口（A③：缺席不能证明从未插入）', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };

  // ── 空答案集默认（§12.1/fallback 移除）：载体全通道抛错，整批未答 →
  // 空 answers（显式结果非失败）；缺席＝未知 → 不重投，unconfirmed 缺口。
  {
    const agent = fakeAgent('s-bare');
    let attempts = 0;
    agent.inject = () => { attempts += 1; throw new Error('carrier down'); };
    agent.followup = () => { throw new Error('carrier down'); };
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    const answers = await pending;
    assert.deepEqual(answers.answers, [],
      '整批未答 ⇒ 空 answers（§12.1；状态事实走系统通知，不回退写 custom）');
    const st = registry.stateItems();
    assert.equal(st.statusGaps.length, 1, '两通道皆败 → 开放缺口登记');
    assert.equal(st.statusGaps[0].kind, 'unconfirmed', '缺口档＝unconfirmed（缺席＝未知，不猜 undelivered）');
    assert.deepEqual(st.statusGaps[0].questionIds, ['q1'], '缺口带题号');
    assert.equal(attempts, 1, '缺席不重投（A③：append 先持久、缺席不能证明从未插入——恰一次投递尝试）');
  }

  // ── (a) 首投抛错＋收件箱可读且缺席 → 未知（非可证拒发）：不重发（恰一次
  // 尝试）、unconfirmed 缺口；重发分支在 rc.5 无可证信号面（§9.4 边界）。
  {
    const agent = fakeAgent('s-retry');
    let attempts = 0;
    agent.inject = (message) => { attempts += 1; agent.injectCalls.push(message); throw new Error('transient'); };
    const { registry, timer } = makeRegistry({ agentLang: 'zh' });
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    assert.equal(attempts, 1, '缺席＝未知 → 不重发（原「可证拒发→有界重发」在 rc.5 不可证，不触发）');
    const st = registry.stateItems();
    assert.equal(st.statusGaps.length, 1, '未确认缺口登记（非静默）');
    assert.equal(st.statusGaps[0].kind, 'unconfirmed', '缺口档＝unconfirmed');
    const text = agent.injectCalls[agent.injectCalls.length - 1].content[0].text;
    assert.equal(text, STATUS_TEXT.zh.timeout('q1'), '发送尝试使用获准原文，不含待批头句');
    assert.equal(agent.injectCalls[agent.injectCalls.length - 1].source.kind, ASK_STATUS_SOURCE, 'source.kind 自声明');
  }

  // ── 三分支 (b)：抛错后收件箱**在场**（载体先插入后抛——投递半途形态）→
  // 已接受待领：登记＋武装只补醒观察，不重投正文；空闲后补醒恰一条（催领条，
  // form=reminder）。
  {
    const agent = fakeAgent('s-accepted');
    let attempts = 0;
    agent.inject = (message) => {
      attempts += 1;
      agent.inbox.nextStep.push(message); // 载体已插入（对账按消息身份可见）
      throw new Error('acked then threw');
    };
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    assert.equal(attempts, 1, '已接受 → 不重投正文（收件箱已有同身份消息）');
    assert.equal(registry.stateItems().statusGaps.length, 0, '已接受不是缺口');
    assert.ok(registry.statusPending.length === 1, '「已接受且未领取」登记在场');
    agent.finishTurn({ claim: false });
    await flush();
    assert.equal(agent.followupCalls.length, 1, '空闲观察补醒恰一条（不投正文）');
    assert.equal(agent.followupCalls[0].source.form, 'reminder', '催领条 form:reminder（不冒充答案/状态通知）');
  }

  // ── 三分支 (c)：收件箱不可读（接受不明）→ 不重投、登记未确认缺口。
  // 重投断言不空转——替身**计数每次调用**（只 override 不落
  // injectCalls 时，重投了也验不出来）。
  {
    const agent = fakeAgent('s-blind');
    let attempts = 0;
    agent.inject = () => { attempts += 1; throw new Error('carrier down'); };
    const realInbox = agent.inbox;
    Object.defineProperty(agent, 'inbox', {
      configurable: true,
      get() { throw new Error('projection registration is not active'); }
    });
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    Object.defineProperty(agent, 'inbox', { configurable: true, value: realInbox });
    const st = registry.stateItems();
    assert.equal(st.statusGaps.length, 1, '接受不明 → 开放缺口登记（非静默）');
    assert.equal(st.statusGaps[0].kind, 'unconfirmed', '缺口档＝unconfirmed（不猜）');
    assert.equal(attempts, 1, '不可读分支不重投正文（调用计数＝1，非空转断言）');
  }

  // ── 补充腿一：正常接受后滞留（末步竞态）——正常 accept（inject 路、
  // 零抛错）同样登记待领观察；空闲补醒恰一次（催领条）；领取后登记剪除。
  {
    const agent = fakeAgent('s-strand');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    assert.equal(agent.injectCalls.length, 1, '正常接受走 inject（运行中）');
    assert.equal(registry.statusPending.length, 1, '正常接受（inject 路）也登记待领观察（末步竞态可滞留）');
    assert.equal(registry.statusPending[0].watch, 'armed', '观察可用性入册');
    assert.equal(agent.followupCalls.length, 0, '投递成功不立即补醒');
    agent.finishTurn({ claim: false }); // 末步竞态：回合收尾未再领取——通知滞留
    await flush();
    assert.equal(agent.followupCalls.length, 1, '空闲观察补醒恰一条');
    assert.equal(agent.followupCalls[0].source.form, 'reminder', '催领条 form:reminder');
    assert.equal(registry.statusPending.length, 0, '补醒后登记出册（一次性终止）');
    // 已补醒过——再次空闲不再重复提醒（恰一次）。
    agent.finishTurn({ claim: false });
    await flush();
    assert.equal(agent.followupCalls.length, 1, '补醒恰一次（不重复提醒）');
  }

  // ── 补充腿二：whenIdle 缺席（异常宿主形态）——登记仍落
  //（watch: unavailable，不冒充已武装），不抛错、无补醒；记录经 state() 的
  // statusPending 面可见（登记同时经 state() 回报，不只留在内存）。
  {
    const agent = fakeAgent('s-nowatch');
    delete agent.whenIdle;
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    assert.equal(registry.statusPending.length, 1, '无 whenIdle 形态仍登记（不炸）');
    assert.equal(registry.statusPending[0].watch, 'unavailable', '观察可用性如实入册（不冒充已武装）');
    const st = registry.stateItems();
    assert.equal(st.statusPending.length, 1, 'A⑤：statusPending 经 state() 暴露（可见性修复）');
    assert.equal(st.statusPending[0].watch, 'unavailable', 'state() 面如实带 watch 档');
    assert.deepEqual(st.statusPending[0].questionIds, ['q1'], 'state() 面带题号');
    agent.finishTurn({ claim: false });
    await flush();
    assert.equal(agent.followupCalls.length, 0, '无观察 → 无补醒（记录经 state() 可见）');
  }

  // whenIdle 自身失败和后续读取失败都不保留 armed，也不重投正文。
  for (const fault of ['idle', 'ledger']) {
    const agent = fakeAgent(`s-watch-${fault}`);
    let rejectIdle;
    if (fault === 'idle') agent.whenIdle = () => new Promise((_, reject) => { rejectIdle = reject; });
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    assert.equal(registry.stateItems().statusPending[0].watch, 'armed');
    if (fault === 'idle') {
      rejectIdle(new Error('watch failed'));
    } else {
      agent.finishTurn({ claim: false });
      Object.defineProperty(agent, 'inbox', { get() { throw new Error('ledger unavailable'); } });
    }
    await flush();
    assert.equal(registry.stateItems().statusPending[0].watch, 'failed');
    assert.equal(agent.injectCalls.length, 1);
    assert.equal(agent.followupCalls.length, 0);
  }

  // ── 补充腿三：补醒投递失败 → 结构化缺口（reminder-failed）——可见，
  // 不静默；一次性终止（出册，不再重试）。
  {
    const agent = fakeAgent('s-rfail');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    assert.equal(registry.statusPending.length, 1, '前置：正常接受登记待领');
    agent.followup = () => { throw new Error('reminder channel down'); };
    agent.finishTurn({ claim: false });
    await flush();
    const st = registry.stateItems();
    assert.equal(st.statusGaps.length, 1, '补醒失败 → 结构化缺口（非静默）');
    assert.equal(st.statusGaps[0].kind, 'reminder-failed', '缺口档＝reminder-failed');
    assert.deepEqual(st.statusGaps[0].questionIds, ['q1'], '缺口带题号');
    assert.equal(registry.statusPending.length, 0, '一次性终止：失败后出册（不再重试）');
  }

  // ── 补充腿四：待领登记 TTL——超期未领取按 unconfirmed 缺口
  // 登记后出册；**终止不依赖 whenIdle**——纯 state() 读取即触发懒清扫（无后续
  // 任务、无空闲观察的形态也能到期终止，不静默滞留）。
  for (const claim of [false, true]) {
    let now = 1_000_000;
    const agent = fakeAgent('s-ttl');
    const { registry, timer } = makeRegistry({ clock: () => now });
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    now += 5001; // 拨表过窗（冻结钟必须先到真期限，#onExpiry 才放行）
    timer.fire(0);
    await pending;
    assert.equal(registry.statusPending.length, 1, '前置：登记待领');
    if (claim) {
      agent.finishTurn({ claim: true });
      await flush();
      assert.equal(registry.stateItems().statusPending[0].watch, 'unknown');
      assert.equal(agent.followupCalls.length, 0, '已离开队列的正文不补醒');
    }
    now += 24 * 60 * 60 * 1000 + 1; // 超 24h TTL
    assert.equal(registry.stateItems().statusPending.length, 1, '状态读取不清扫');
    registry.sweepLifecycle();
    const st = registry.stateItems();
    assert.ok(st.statusGaps.some((gap) => gap.kind === 'unconfirmed'),
      'TTL 超期未领取 → unconfirmed 缺口登记（独立维护触发）');
    assert.equal(st.statusPending.length, 0, 'TTL 到期出册（不静默滞留）');
  }
});

hostTest('J66-SETTLE-NOTICE（§12.2/12.3 结算系统通知）：两级送达断言——①发送调用含 source 定性与正文、②消息进入组稿队列；按批聚合逐题定性（真机判据＝真实模型请求内容含该通知，V-T1 系交验收侧执行）', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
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

  // 必发通知终不可达 → 一级开放缺口（unconfirmed 登记非静默；§12.3 报需求方）。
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

hostTest('J67-BARE-ANSWERS（§12.1 裸答案升级读法腿）：整批未答 ⇒ 空 answers（显式结果非失败）；部分作答 ⇒ 只含真实答案项（真实 custom 保留）；缺席答案项的宿主读法为承载路径（逐版核交验收侧）', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  // 整批未答：两题全 open → 空 answers ＋ 聚合系统通知（timeout 定性）。
  {
    const agent = fakeAgent('s-j67a');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
    timer.fire(0);
    const settled = await pending;
    assert.deepEqual(settled.answers, [], '整批未答 ⇒ 空 answers（§12.1——显式空结果，不是失败）');
    const notice = agent.injectCalls.find((message) => message?.source?.kind === ASK_STATUS_SOURCE);
    assert.ok(notice !== undefined, '空结果集同批必配聚合系统通知（状态事实不因空结果缺席）');
    assert.equal(notice.source.summary, t('en', 'ask.statusSummary', { count: 2 }), '聚合计数 2');
    // 「宿主不得显示为工具错误」是宿主侧读法——本包产出形状钉住；逐版核
    //（ask-question-row.tsx/QuestionComposer.tsx 缺项读法＋空 answers 投影）
    // 升必查、交验收侧执行（§12.1），结果入 facts。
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
      '部分作答 ⇒ 只含真实答案项（custom 原文保留；q2 未答不出项——旧「裸 {id,selected:[]}」与 timeoutCustom/windowSkip 用户字段写法已随 §12.1 移除）');
    const windowSkipText = t('en', 'ask.windowSkip');
    const allInjected = agent.injectCalls.map((message) => message.content[0].text).join('\n');
    assert.ok(!allInjected.includes('The user has not answered within'),
      '用户字段写法零回流（timeoutCustom 旧用法已移除——词典键仅存历史读取）');
    assert.ok(!allInjected.includes(windowSkipText), 'windowSkip 旧用户字段写法零回流');
  }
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
      assert.deepEqual(settled.answers, [], `askUiSeat=${askUiSeat}：超时结清形状一致（§12.1 整批未答＝空答案集）`);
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
    assert.equal(settledFirst.answers.length, 0, '首问按快照 A 的窗口结清（§12.1 整批未答＝空答案集）');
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
  fixtureScopes.clear();
  for (const id of []) fixtureScopes.add(id);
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
const fixtureScopes = new Set();

function adaptAskModelRPC(remote) {
  if (!remote) return remote;
  const adaptState = (result) => {
    if (result?.ok !== true || !result.value || result.value.scopes !== undefined) return result;
    const value = result.value;
    const ids = new Set(fixtureScopes);
    for (const key of ['items', 'lost', 'statusGaps', 'statusPending']) {
      for (const row of value[key] ?? []) if (typeof row.sessionId === 'string') ids.add(row.sessionId);
    }
    const scopes = Array.from(ids, (sessionId) => ({ sessionId, sessionGeneration: 'fixture' }));
    // Some UI-only fixtures predate generation. They never send writes.
    return { ...result, value: { ...value, scopes, generation: Object.hasOwn(value, 'generation') ? value.generation : 1,
      capabilities: value.capabilities ? { ...value.capabilities, sessionLookup: ASK_SESSION_PROTOCOL } :
        (value.generation === undefined ? { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL } : undefined),
      items: (value.items ?? []).map((row) => ({ ...row, sessionGeneration: 'fixture' })) } };
  };
  return new Proxy(remote, { get(target, method) {
    const impl = target[method];
    if (typeof impl !== 'function') return impl;
    if (method === 'state') return (...args) => {
      const reply = impl(...args);
      if (reply?.then) return { then: (yes, no) => reply.then((value) => yes(adaptState(value)), no) };
      return reply;
    };
    if (['answer', 'ignore', 'extend', 'receipts'].includes(method)) return (id, submission) => {
      assert.equal(id, submission.sessionId);
      assert.equal(submission.protocol, ASK_SESSION_PROTOCOL);
      assert.equal(typeof submission.sessionGeneration, 'string');
      return impl(submission);
    };
    return impl;
  } });
}

async function loadClientProduct(reactStub, windowExtras = {}) {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(reactStub);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } }, ...windowExtras });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));
  const actualCreate = product.createAskModel;
  product.createAskModel = (ctx, remote, ...rest) => {
    const model = actualCreate(ctx, adaptAskModelRPC(remote), ...rest);
    if (model.actions) {
      const actions = model.actions;
      for (const method of ['answer', 'ignore']) {
        const original = actions[method];
        actions[method] = (item, ...args) => original(item && item.sessionGeneration === undefined
          ? { ...item, sessionGeneration: 'fixture' } : item, ...args);
      }
    }
    return model;
  };
  product.createActualAskModel = actualCreate;
  return product;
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

test('Session protocol: action refusal, receipt-only denial, state revocation and old responses', async () => {
  const intervals = [];
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: (fn) => intervals.push(fn), clearInterval() {} });
  const scope = { getSnapshot: () => ({ value: { askTakeover: true, uiLang: 'en' }, user: {} }), subscribe: () => () => {} };
  const sid = 'session-safe';
  const scopeRow = { sessionId: sid, sessionGeneration: 'same-session' };
  const item = { ...scopeRow, batchId: 'batch', questionId: 'question', question: 'Private question', options: [] };
  const state = (allowed) => ({ ok: true, value: { generation: 1, serverNow: 100,
    capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL },
    scopes: allowed ? [scopeRow] : [], items: allowed ? [item] : [], lost: [], statusGaps: [], statusPending: [] } });
  const denied = (method) => ({ ok: false, error: { code: 'remote-access/denied', details: { action: 'async-tools-ask/' + method } } });
  const pending = [];
  let extendsSent = 0;
  let receiptsSent = 0;
  let answerResult = denied('answer');
  const model = product.createActualAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, {
    state: () => new Promise((resolve) => pending.push(resolve)),
    extend: async () => { extendsSent += 1; return undefined; },
    receipts: async () => { receiptsSent += 1; return denied('receipts'); },
    answer: async () => answerResult
  });
  const current = () => model.store.getSnapshot();
  try {
    pending.shift()(state(true)); await flush();
    model.actions.answer(item, [0], undefined, () => {}); await flush();
    assert.deepEqual(current().accessFailure, { action: 'answer', missing: false });
    assert.equal(current().items.length, 1, 'action refusal does not imply revocation of state');
    model.actions.dismissAccessFailure();
    model.actions.extendSession(sid); await flush();
    assert.equal(extendsSent, 1);
    assert.ok(receiptsSent > 0);
    model.actions.extendSession(sid); await flush();
    assert.equal(extendsSent, 1, 'receipt-only refusal does not unlock a second extension');
    intervals[0]();
    const early = pending.shift();
    intervals[0]();
    pending.pop()(state(false)); await flush();
    assert.equal(current().items.length, 0);
    assert.equal(current().unconfirmedOps.length, 0, 'not visible without scope');
    early(state(true)); await flush();
    assert.equal(current().items.length, 0, 'old response cannot restore revoked projection');
    const receiptsAtRevoke = receiptsSent;
    intervals[0](); await flush();
    assert.equal(receiptsSent, receiptsAtRevoke, 'no receipts while state confirms there is no grant');
    pending.pop()(state(true)); await flush();
    model.actions.extendSession(sid); await flush();
    assert.equal(extendsSent, 1, 'same Session regrant preserves duplicate-write guard');
    answerResult = { ok: false, error: { code: 'gateway/lookup-not-found', details: {
      endpoint: 'async-tools-ask/answer', field: 'sessionId' } } };
    model.actions.answer(item, [0], undefined, () => {}); await flush();
    assert.deepEqual(current().accessFailure, { action: 'answer', missing: true });
    assert.equal(current().items.length, 0);
    const panel = react.render(() => product.AskList({ ask: model }));
    const copy = JSON.stringify(panel);
    assert.ok(copy.includes(product.DICTIONARIES.en['ask.undeliveredFinal']));
    assert.ok(!copy.includes(item.question));
  } finally { model.dispose(); }
});

test('ASK-EXTEND-RETIRE（M1）：退役／撤权保留加时反馈的会话落组；反馈型未确认收起后不留空面板；重复点击不冒充未确认', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {}
  });
  const scope = { getSnapshot: () => ({ value: { askTakeover: true, uiLang: 'en' }, user: {} }), subscribe: () => () => {} };
  const scopeRow = { sessionId: 's-retire', sessionGeneration: 'gen-1' };
  const item = { ...scopeRow, batchId: 'batch-retire', questionId: 'question', question: 'retire me', options: [] };
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  const noticeNodes = (model) => {
    // ASK-ACTION-FEEDBACK-01：加时结果行是结果行派生渲染的 .ats-ask-note（旧
    // .ats-ask-extend-notice 专行随宽限提示退出）。类别：明确拒绝／零批次／已停止
    // 核对仍未确认（未确认行类别是 stopped）。
    const out = [];
    const walk = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (String(node.props?.className ?? '').split(' ').includes('ats-ask-note')
        && ['extendDenied', 'extendNoWaiting', 'stopped'].includes(String(node.props?.['data-note-kind']))) out.push(node);
      walk(node.children);
    };
    walk(react.render(() => product.AskList({ ask: model })));
    return out;
  };
  const dismissOf = (notice) => notice.children.find((child) => child?.props?.className === 'ats-ask-dismiss');
  const makeRig = async (extendReply) => {
    let visible = true;
    let extendCalls = 0;
    const model = product.createActualAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, {
      state: async () => ({ ok: true, value: {
        generation: 1, serverNow: 100,
        capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL },
        scopes: visible ? [scopeRow] : [],
        items: visible ? [item] : [], lost: [], statusGaps: [], statusPending: []
      } }),
      extend: async (id, submission) => { extendCalls += 1; return extendReply(submission); },
      receipts: async () => ({ ok: true, value: { action: 'receipts', sessionId: scopeRow.sessionId, generation: 1, receipts: {} } }),
      answer: async () => undefined
    });
    await flush();
    const retire = async () => {
      visible = false;
      intervals.at(-1)();
      await flush();
      intervals.at(-1)();
      await flush();
    };
    return { model, retire, calls: () => extendCalls };
  };

  for (const [name, reply, expected] of [
    ['denied', (p) => ({ ok: false, error: { code: 'async-tools/stale-generation', message: 'refresh',
      details: { action: 'extend', operationId: p.operationId, sessionId: p.sessionId,
        generation: p.generation + 1, sentGeneration: p.generation } } }),
      product.DICTIONARIES.en['ask.extendDenied'] + ' ' + product.DICTIONARIES.en['ask.extendDeniedHint']],
    ['noWaiting', (p) => ({ ok: true, value: { action: 'extend', generation: p.generation,
      operationId: p.operationId, sessionId: p.sessionId, extended: 0 } }),
      product.DICTIONARIES.en['ask.noWaiting']],
    ['unconfirmed', () => undefined,
      product.DICTIONARIES.en['ask.extendUnconfirmed']]
  ]) {
    const rig = await makeRig(reply);
    try {
      let done = null;
      rig.model.actions.extendSession(scopeRow.sessionId, (ok) => { done = ok; });
      await flush();
      assert.equal(done, name === 'noWaiting', `${name}：前置动作结果`);
      await rig.retire();
      const state = rig.model.store.getSnapshot();
      assert.equal(state.items.length, 0, `${name}：前置——会话已从投影出列（items=${JSON.stringify(state.items)}）`);
      assert.equal(state.accessFailures.filter((feedback) => feedback.action === 'extend').length, 1,
        `${name}：退役后加时反馈保留一条且带会话身份（修前红：sessionId 被抹掉→无法落组）`);
      assert.ok(product.askHasFace(state), `${name}：有可渲染反馈时面板显形`);
      const notices = noticeNodes(rig.model);
      assert.equal(notices.length, 1, `${name}：显形必须伴随组内恰一条结果行`);
      assert.equal(String(notices[0].children[0]).trim(), expected, `${name}：组内结果文案`);
      dismissOf(notices[0]).props.onClick();
      assert.ok(!product.askHasFace(rig.model.store.getSnapshot()),
        `${name}：收起结果行后不再留下无行空面板`);
    } finally {
      rig.model.dispose();
    }
  }

  // 同会话第二次点击是本地零执行拒绝：不发请求、不写未确认旗标；随后退役
  // 也不得为它补出额外的「无法确认是否已加时」行（否则第二次点击的
  // callFailed 会被 discardSession 当作未确认反馈→第二条提示）。
  const rig = await makeRig(() => undefined);
  try {
    rig.model.actions.extendSession(scopeRow.sessionId, () => {});
    await flush();
    const first = rig.model.store.getSnapshot().unconfirmedOps[0];
    assert.ok(first !== undefined, '前置：第一笔未决加时在账本');
    const flagBefore = rig.model.store.getSnapshot().callFailed;
    const operationBefore = rig.model.store.getSnapshot().callFailedOperationId;
    let blocked = null;
    rig.model.actions.extendSession(scopeRow.sessionId, (ok) => { blocked = ok; });
    await flush();
    assert.equal(blocked, false, '第二次点击：onDone(false)');
    assert.equal(rig.calls(), 1, '第二次点击零请求');
    assert.equal(rig.model.store.getSnapshot().callFailed, flagBefore, '第二次点击不改写未确认旗标');
    assert.equal(rig.model.store.getSnapshot().callFailedOperationId, operationBefore,
      '第二次点击不生成新的未确认操作号');
    await rig.retire();
    const notices = noticeNodes(rig.model);
    assert.equal(notices.length, 1, '退役后只有第一笔未确认的提示（第二次点击不补行）');
    assert.ok(String(notices[0].children[0]).includes(product.DICTIONARIES.en['ask.extendUnconfirmed']),
      '唯一提示属于真实未决的第一笔');
  } finally {
    rig.model.dispose();
  }
});

test('Session protocol preserves other-session rejection and redacts late action outcomes', async () => {
  for (const outcome of ['missing', 'unknown', 'receipt-first']) {
    let tick;
    const product = await loadClientProduct(makeMiniReact(), { setInterval: (fn) => { tick = fn; }, clearInterval() {} });
    const config = { getSnapshot: () => ({ value: { askTakeover: true }, user: {} }), subscribe: () => () => {} };
    const a = { sessionId: 'session-a', sessionGeneration: 'a', batchId: 'ba', questionId: 'qa', question: 'Private A' };
    const b = { sessionId: 'session-b', sessionGeneration: 'b', batchId: 'bb', questionId: 'qb', question: 'Visible B' };
    let visible = [a, b];
    let resolveA;
    let sentA;
    const model = product.createActualAskModel({ configForms: { get: () => config }, uiWorkspace: {} }, {
      state: async () => ({ ok: true, value: { generation: 1, serverNow: 100,
        capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL },
        items: visible, scopes: visible.map(({ sessionId, sessionGeneration }) => ({ sessionId, sessionGeneration })) } }),
      receipts: async () => outcome === 'receipt-first' ? { ok: false, error: {
        code: 'session/not-found', details: { sessionId: a.sessionId } } } : undefined,
      answer: (sid, p) => sid === a.sessionId ? new Promise((resolve) => { resolveA = resolve; sentA = p; }) :
        Promise.resolve({ ok: false, error: { code: 'async-tools/answer-rejected', message: 'B rejection', details: {
          action: p.action, sessionId: p.sessionId, operationId: p.operationId, generation: p.generation,
          batchId: p.batchId, questionId: p.questionId } } })
    });
    try {
      await flush();
      model.actions.answer(b, [0], undefined, () => {});
      model.actions.answer(a, [0], undefined, () => {});
      await flush();
      assert.equal(model.store.getSnapshot().answerRejectReason, 'B rejection');
      visible = [b];
      tick(); await flush();
      assert.deepEqual(model.store.getSnapshot().items.map((item) => item.sessionId), [b.sessionId]);
      assert.equal(model.store.getSnapshot().answerRejectReason, 'B rejection');
      const feedbackForA = () => model.store.getSnapshot().accessFailures.filter((entry) => entry.opId === sentA.operationId);
      if (outcome === 'receipt-first') {
        const before = feedbackForA();
        assert.equal(before.length, 1);
        assert.equal(before[0].unconfirmed, true, 'lookup-only receipt failure says nothing about the in-flight write');
        resolveA({ ok: true, value: { ...sentA, outcome: 'delivered' } });
        await flush();
        assert.equal(feedbackForA().length, 0, 'confirmed success clears only its own unknown');
        assert.equal(model.store.getSnapshot().answerRejectReason, 'B rejection');
        continue;
      }
      if (outcome !== 'receipt-first') resolveA(outcome === 'missing' ? { ok: false, error: {
        code: 'session/not-found', details: { sessionId: a.sessionId } } } : undefined);
      await flush();
      const snap = model.store.getSnapshot();
      assert.equal(snap.answerRejectReason, 'B rejection');
      assert.equal(feedbackForA().length, 1);
      assert.equal(feedbackForA()[0][outcome === 'missing' ? 'missing' : 'unconfirmed'], true);
      assert.ok(!JSON.stringify(snap.accessFailures).includes(a.question));
      assert.ok(!JSON.stringify(snap.unconfirmedOps).includes(a.question));
    } finally { model.dispose(); }
  }
});

test('Session protocol regrant replaces only the same operation feedback', async () => {
  for (const outcome of ['accepted', 'rejected', 'undelivered']) {
    let tick;
    const product = await loadClientProduct(makeMiniReact(), { setInterval: (fn) => { tick = fn; }, clearInterval() {} });
    const scope = { getSnapshot: () => ({ value: { askTakeover: true }, user: {} }), subscribe: () => () => {} };
    const item = { sessionId: 'session-a', sessionGeneration: 's', batchId: 'batch-a', questionId: 'q', question: 'Private' };
    let visible = true;
    let wire;
    let ready = false;
    let finishDirect;
    let generation = 1;
    const model = product.createActualAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, {
      state: async () => ({ ok: true, value: { generation, serverNow: 100, items: visible ? [item] : [],
        scopes: visible ? [{ sessionId: item.sessionId, sessionGeneration: item.sessionGeneration }] : [],
        capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL } } }),
      answer: (_sid, p) => { wire = p; return new Promise((resolve) => { finishDirect = resolve; }); },
      receipts: async () => {
        if (!ready) return undefined;
        const entry = outcome === 'rejected' ? { state: outcome, rejection: { ...wire } } : { state: outcome,
          receipt: { ...wire, ...(outcome === 'undelivered' ? { outcome: 'gone', undelivered: true } : { outcome: 'delivered' }) } };
        return { ok: true, value: { action: 'receipts', generation: 1, sessionId: item.sessionId,
          receipts: { [wire.operationId]: entry } } };
      }
    });
    try {
      await flush();
      model.actions.answer(item, [0], undefined, () => {});
      visible = false; tick(); await flush();
      assert.equal(model.store.getSnapshot().accessFailures[0].unconfirmed, true);
      visible = true; tick(); await flush();
      ready = true; tick(); await flush();
      const feedback = model.store.getSnapshot().accessFailures;
      if (outcome === 'accepted') assert.deepEqual(feedback, []);
      else assert.deepEqual(feedback, [{ opId: wire.operationId, action: 'answer', missing: outcome === 'undelivered' }]);
      visible = false; tick(); await flush();
      visible = true; tick(); await flush();
      visible = false; generation += 1; tick(); await flush();
      finishDirect(undefined); await flush();
      assert.deepEqual(model.store.getSnapshot().accessFailures, feedback,
        'a weaker late direct response cannot demote the terminal verdict after repeated removal or service change');
    } finally { model.dispose(); }
  }
});

test('Session protocol receipt terminal resolves a visible unknown and skip has one own-language result', async () => {
  for (const outcome of ['accepted', 'rejected', 'rejected-unknown', 'undelivered', 'failed']) {
    let tick;
    const react = makeMiniReact();
    const product = await loadClientProduct(react, { setInterval: (fn) => { tick = fn; }, clearInterval() {} });
    const cfg = { getSnapshot: () => ({ value: { askTakeover: true, uiLang: 'en' }, user: {} }), subscribe: () => () => {} };
    // 题卡在结果行核对时会被实例化（行渲染在题卡内）：条目带全题卡所需的字段。
    const item = { sessionId: 's', sessionGeneration: 'session', batchId: 'b', questionId: 'q', question: 'Private q',
      options: [], multiSelect: false, receivedAt: 0, expiresAt: Date.now() + 60_000, phase: 'open' };
    let wire;
    let ready = false;
    let visible = true;
    const model = product.createActualAskModel({ configForms: { get: () => cfg }, uiWorkspace: {} }, {
      state: async () => ({ ok: true, value: { generation: 1, serverNow: 100, items: visible ? [item] : [], scopes: visible ? [item] : [],
        capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL } } }),
      ignore: async (_sid, p) => {
        wire = p;
        return outcome === 'failed' ? { ok: true, value: { ...p, outcome } } : undefined;
      },
      receipts: async () => {
        if (!ready) return undefined;
        const entry = outcome.startsWith('rejected') ? { state: 'rejected', rejection: { ...wire,
           code: 'async-tools/answer-rejected', message: 'Private detail',
           reasonKey: outcome === 'rejected' ? 'ask.rejectNothing' : 'arbitrary-private-key' } } : { state: outcome,
          receipt: { ...wire, ...(outcome === 'undelivered' ? { outcome: 'gone', undelivered: true } : { outcome: 'delivered' }) } };
        return { ok: true, value: { action: 'receipts', generation: 1, sessionId: item.sessionId,
          receipts: { [wire.operationId]: entry } } };
      }
    });
    // 结果行核对会实例化题卡，题卡登记的倒计时 interval 会覆盖 tick——先记下
    // 模型自己的轮询函数。
    const modelTick = tick;
    try {
      await flush();
      model.actions.ignore(item, () => {}); await flush();
      if (outcome !== 'failed') {
        assert.equal(model.store.getSnapshot().callFailedOperationId, wire.operationId);
        ready = true; modelTick(); await flush();
      }
      const snap = model.store.getSnapshot();
      assert.equal(snap.callFailed, null);
      assert.equal(snap.callFailedOperationId, null);
      assert.equal(snap.undelivered.length + snap.lostAnswers.length, 0);
      if (outcome === 'accepted') assert.deepEqual(snap.accessFailures, []);
      else {
        const key = { rejected: 'ask.notSkipped', 'rejected-unknown': 'ask.notSkipped', undelivered: 'ask.undeliveredSkipFinal', failed: 'ask.undeliveredSkip' }[outcome];
        assert.equal(snap.accessFailures.length, 1);
        // ASK-ACTION-FEEDBACK-01：结果行由结果行派生渲染在题目卡片下（题仍在列），
        // 行键＝note-操作号-类别；题卡需实例化后才看得到。
        const row = askNoteWhere(
          react,
          react.render(() => product.AskList({ ask: model })),
          (rowKey) => rowKey.startsWith('note-' + wire.operationId + '-')
        );
        assert.ok(row !== null, `${outcome}：结果行在场`);
        const reason = product.DICTIONARIES.en['ask.rejectNothing'];
        // 投递失败行按 5.7.7 出三句（未送达＋可在面板重试＋原会话无作答）；明确
        // 拒绝且带表内原因键的附原因句（ASK-ACTION-FEEDBACK-01 起整行文案在首子）。
        const expectedText = outcome === 'failed'
          ? [product.DICTIONARIES.en['ask.undeliveredSkip'], product.DICTIONARIES.en['ask.retryInPanel'], product.DICTIONARIES.en['ask.stateNoAnswerOriginal']].join(' ')
          : [product.DICTIONARIES.en[key], ...(outcome === 'rejected' ? [reason] : [])].join(' ');
        assert.equal(String(row.children[0]).trim(), expectedText);
        assert.equal(String(row.children).includes(reason), outcome === 'rejected');
        assert.ok(!String(row.children).includes('Private detail'));
        assert.ok(!String(row.children).includes(product.DICTIONARIES.en['ask.goneHint']));
        if (outcome === 'rejected') {
          visible = false; modelTick(); await flush();
          const cleared = model.store.getSnapshot().accessFailures[0];
          assert.equal(cleared.reasonKey, undefined, 'revocation clears the detailed reason');
          assert.equal(cleared.sessionId, undefined);
        }
      }
    } finally { model.dispose(); }
  }
});

test('Session protocol same-session success and receipts-first refusal remain independent', async () => {
  for (const directFirst of [true, false]) {
    let tick;
    const product = await loadClientProduct(makeMiniReact(), { setInterval: (fn) => { tick = fn; }, clearInterval() {} });
    const cfg = { getSnapshot: () => ({ value: { askTakeover: true }, user: {} }), subscribe: () => () => {} };
    const common = { sessionId: 'same', sessionGeneration: 'g', batchId: 'b' };
    const a = { ...common, questionId: 'a' };
    const b = { ...common, questionId: 'b' };
    let first;
    let finishA;
    let ready;
    const model = product.createActualAskModel({ configForms: { get: () => cfg }, uiWorkspace: {} }, {
      state: async () => ({ ok: true, value: { generation: 1, serverNow: 100, scopes: [common], items: [a, b],
        capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL } } }),
      answer: (_sid, p) => p.questionId === 'a' ? (first = p, new Promise((resolve) => { finishA = resolve; }))
        : Promise.resolve({ ok: true, value: { ...p, outcome: 'delivered' } }),
      receipts: async () => !ready ? undefined : ({ ok: true, value: { action: 'receipts', generation: 1, sessionId: 'same',
        receipts: { [first.operationId]: { state: 'rejected', rejection: { ...first } } } } })
    });
    try {
      await flush();
      model.actions.answer(a, [0], undefined, () => {});
      if (directFirst) { finishA(undefined); await flush(); }
      model.actions.answer(b, [0], undefined, () => {}); await flush();
      if (directFirst) assert.equal(model.store.getSnapshot().accessFailures[0].unconfirmed, true);
      ready = true; tick(); await flush();
      const expected = [{ opId: first.operationId, action: 'answer', missing: false }];
      assert.deepEqual(model.store.getSnapshot().accessFailures, expected);
      if (!directFirst) { finishA(undefined); await flush(); }
      assert.deepEqual(model.store.getSnapshot().accessFailures, expected);
    } finally { model.dispose(); }
  }
});

test('J18：客户端模型行为——准入控制/轮询/裸传/失败路径（经 createAskModel 产品路径）', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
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
    const remoteCalls = { state: [], answer: [], ignore: [], receipts: [] };
    // stateResult 带 G3 能力标记与世代（ASK-SUBMISSION-SCOPE-01：无标记＝旧线，
    // 客户端抑制全部 mutation——本测试测新契约路径）。
    let stateResult = { ok: true, value: { serverNow: 10_000, items: [], generation: 7, capabilities: { operations: 1, receipts: 1 } } };
    // answerResult 档位：'delivered' | 'failed' | 'rpcRefuse'（服务回声身份——
    // 客户端按「动作名＋世代＋operationId＋范围」核对本人回执，伪造回执必判未确认）。
    let answerResult = 'delivered';
    const answerIdentity = (p) => ({ action: 'answer', generation: p.generation, operationId: p.operationId, batchId: p.batchId, questionId: p.questionId, ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}) });
    const remoteNs = {
      state: (...args) => { remoteCalls.state.push(args); return Promise.resolve(stateResult); },
      receipts: (...args) => {
        remoteCalls.receipts.push(args);
        // 回执重查替身：探针（无注册操作）恒 unconfirmed——真实账本语义。
        return Promise.resolve({ ok: true, value: { generation: 7, receipts: { 'probe:v1': { state: 'unconfirmed' } } } });
      },
      answer: (...args) => {
        remoteCalls.answer.push(args);
        const p = args[0] ?? {};
        if (answerResult === 'failed') return Promise.resolve({ ok: true, value: { ...answerIdentity(p), outcome: 'failed' } });
        if (answerResult === 'rpcRefuse') return Promise.resolve({ ok: false, error: { code: 'x' } });
        return Promise.resolve({ ok: true, value: { ...answerIdentity(p), outcome: 'delivered' } });
      },
      ignore: (...args) => {
        remoteCalls.ignore.push(args);
        const p = args[0] ?? {};
        return Promise.resolve({ ok: true, value: { action: 'ignore', generation: p.generation, operationId: p.operationId, ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}), batchId: p.batchId, questionId: p.questionId, outcome: 'delivered' } });
      }
    };
    const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };

    // ① 开关关：零轮询。
    let model = product.createAskModel(ctx, remoteNs);
    assert.equal(intervals.length, 0, '关：间隔零武装（零行为）');
    model.dispose();

    // ② 开：间隔武装 + state() 零参调用（构造期即有一次首询）。
    snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
    model = product.createAskModel(ctx, remoteNs);
    assert.equal(intervals.length, 1, '开：轮询间隔武装');
    assert.equal(intervals[0].ms, product.ASK_STATE_POLL_MS, '间隔 = ASK_STATE_POLL_MS（1000）');
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(remoteCalls.state.length >= 1, 'state() 已被调用（构造期首询或间隔触发）');
    for (const args of remoteCalls.state) {
      assert.deepEqual(args, [], 'state() 每次调用都零参（wire 面）');
    }
    await intervals[0].fn();
    await Promise.resolve();
    await Promise.resolve();

    // ③ answer 裸传。
    stateResult = { ok: true, value: { serverNow: 10_000, generation: 7, capabilities: { operations: 1, receipts: 1 }, items: [{
      batchId: 'ask-1-x', sessionId: 's1', questionId: 'q1', question: '题目',
      options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 20_000, phase: 'open'
    }] } };
    await intervals[0].fn();
    const item = model.store.getSnapshot().items[0];
    assert.equal(item.questionId, 'q1', '轮询结果进快照');
    assert.equal(model.store.getSnapshot().writeCapable, true, '能力标记在场 → 写契约可用');
    let doneFlag = null;
    model.actions.answer(item, [0], '注', (ok) => { doneFlag = ok; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(remoteCalls.answer.length, 1, 'answer 恰一次');
    const sent = remoteCalls.answer[0][0];
    assert.equal(sent.action, 'answer', '载荷带动作名（§4.3 身份核对）');
    assert.ok(typeof sent.operationId === 'string' && sent.operationId.length > 0, 'operationId 每次新生成');
    assert.equal(sent.generation, 7, 'generation 随载荷（envelope 合同）');
    assert.match(sent.operationId, /^op\.7\./, 'operationId 带当前代标签（op.<代>.<时刻>.<随机>）');
    assert.equal(sent.sessionId, 's1', 'sessionId 随载荷（终局对账键）');
    assert.equal(sent.batchId, 'ask-1-x', 'batchId 裸传');
    assert.equal(sent.questionId, 'q1', 'questionId 裸传');
    assert.deepEqual(sent.selected, [0], 'selected 裸传');
    assert.equal(sent.custom, '注', 'custom 裸传（位置参数 = 载荷本身，无 {submission:…} 包裹）');
    assert.equal(doneFlag, true, 'delivered → onDone(true)');

    // ④ 失败路径：outcome:'failed' → onDone(false) + lostAnswers 记名。
    answerResult = 'failed';
    let doneFlag2 = null;
    model.actions.answer(item, [0], undefined, (ok) => { doneFlag2 = ok; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(doneFlag2, false, 'failed → onDone(false)（不冒充成功）');
    assert.deepEqual(model.store.getSnapshot().lostAnswers,
      [{ batchId: 'ask-1-x', questionId: 'q1', question: '题目', action: 'answer', sessionId: 's1' }],
      '没送达的迟到答案记名进 lostAnswers（面板报错名单；携带所属会话 id 与动作，作答行说「回答」）');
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
      [{ batchId: 'ask-2-y', questionId: 'q1', question: '题目', action: 'answer', sessionId: 's1' }], '消除指定条');
    model.actions.dismissLost('ask-2-y', 'q1');
    assert.equal(model.store.getSnapshot().lostAnswers.length, 0, '消除后面板回到消隐口径');
    // RPC ok:false（带 error 对象——gateway 契约形状，明确拒绝）→ onDone(false)，
    // 不进 lostAnswers（明确拒绝可断定未执行，题回滚可重试）。
    answerResult = 'rpcRefuse';
    let doneFlag3 = null;
    model.actions.answer(item, ['a'], undefined, (ok) => { doneFlag3 = ok; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(doneFlag3, false, 'RPC 失败 → onDone(false)');
    assert.equal(model.store.getSnapshot().lostAnswers.length, 0, 'RPC 失败不记 lost（可重试路径）');

    // ⑥ 迟到作答通道（需求 §4.4）：竞态补醒失败名单经 state().lost 随轮询并入——与本地
    // 记名同键去重；「知道了」消除后同名单不回弹。
    stateResult = {
      ok: true, value: { serverNow: 20_000, items: [], lost: [{ batchId: 'ask-9-z', sessionId: 's1', questionId: 'q7', question: '题 7' }] }
    };
    await intervals[0].fn();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(model.store.getSnapshot().lostAnswers,
      [{ batchId: 'ask-9-z', sessionId: 's1', questionId: 'q7', question: '题 7', action: null }],
      '服务端 lost 名单随轮询并入面板报错（无 action 的旧服务端条目不默认成作答）');
    // 旧服务端缺动作：不冒充「回答未送达」（可能本是「不答」），退回中性的
    // 「这道题已无法在面板里处理。」——需求 5.7.7 没有动作中性的未确认句。
    {
      const view = askPanelView(react, product, model);
      const lostRow = view.notes.find((note) => note.kind === 'lost');
      assert.ok(lostRow !== undefined, '缺动作的 lost 行在面板显形');
      const neutral = [product.DICTIONARIES.zh['ask.gone'], product.DICTIONARIES.en['ask.gone']];
      assert.ok(neutral.some((text) => lostRow.text.startsWith(text)),
        '缺动作时只给中性事实句，不说回答未送达');
      const undelivered = [
        product.DICTIONARIES.zh['ask.undeliveredPanel'], product.DICTIONARIES.zh['ask.undeliveredSkip'],
        product.DICTIONARIES.en['ask.undeliveredPanel'], product.DICTIONARIES.en['ask.undeliveredSkip']
      ];
      assert.ok(undelivered.every((text) => !lostRow.text.includes(text)),
        '作答与不答两种未送达措辞都不冒用');
    }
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

test('J18b（ASK-ACTION-FEEDBACK-01）：回执重查 failed 与 state().lost 都携带动作——「不答」丢失不再以作答措辞出现', async () => {
  fixtureScopes.clear();
  fixtureScopes.add('s1');
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval() {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay', uiLang: 'zh' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {} };
  const item = {
    batchId: 'b-ignore', sessionId: 's1', questionId: 'q1', question: '题一',
    options: [{ label: 'a' }], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open'
  };
  let ignorePayload = null;
  let receiptCalls = 0;
  const D = product.DICTIONARIES.zh;
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: { openSession() {} } }, {
    state: async () => ({ ok: true, value: {
      serverNow: 1, generation: 1, items: [item],
      // 服务端补醒失败名单：本会话的一条「不答」丢失（普通轮询即并入）。
      lost: [
        { batchId: 'b-lost', sessionId: 's1', questionId: 'q2', question: '题二', action: 'ignore' },
        // 交还补投无法确认：只说无法确认，不说未送达，不给重试指引。
        { batchId: 'b-unknown', sessionId: 's1', questionId: 'q3', question: '题三', action: 'answer', unknown: true },
        { batchId: 'b-unknown-skip', sessionId: 's1', questionId: 'q4', question: '题四', action: 'ignore', unknown: true }
      ],
      capabilities: { operations: 1, receipts: 1 }
    } }),
    // 直回执丢失：无可读确认 → 客户端按 operationId 重查。
    ignore: (submission) => { ignorePayload = submission; return undefined; },
    receipts: async (submission) => {
      receiptCalls += 1;
      const opId = ignorePayload === null ? undefined : ignorePayload.operationId;
      if (opId === undefined || !submission.operationIds.includes(opId)) {
        return { ok: true, value: { action: 'receipts', generation: 1, sessionId: submission.sessionId, receipts: {} } };
      }
      return { ok: true, value: { action: 'receipts', generation: 1, sessionId: submission.sessionId, receipts: {
        [opId]: { state: 'failed', receipt: {
          action: 'ignore', generation: 1, operationId: opId, sessionId: submission.sessionId,
          batchId: ignorePayload.batchId, questionId: ignorePayload.questionId, outcome: 'failed'
        } }
      } } };
    }
  });
  try {
    await flush();
    const dones = [];
    model.actions.ignore(item, (ok) => { dones.push(ok); });
    await flush();
    assert.equal(dones[0], false, '直回执丢失：onDone(false)，不冒充成功');
    await intervals[0]();
    await flush();
    const lost = model.store.getSnapshot().lostAnswers;
    const byQuestion = (questionId) => lost.find((entry) => entry.questionId === questionId);
    assert.equal(byQuestion('q1')?.action, 'ignore',
      '回执重查 failed 的「不答」保留动作（receipts 调用 ' + receiptCalls + ' 次）');
    assert.equal(byQuestion('q2')?.action, 'ignore', '服务端 lost 名单的动作随轮询并入');
    const view = askPanelView(react, product, model);
    const lostText = view.notes.filter((note) => note.kind === 'lost').map((note) => note.text).join('\n');
    assert.ok(lostText.includes(D['ask.undeliveredSkip']),
      '题仍在列的不答丢失行说「「不答」未送达。」（修前红：按作答说「回答未送达」）');
    assert.ok(lostText.includes(D['ask.undeliveredSkipFinal']),
      '题已离场的不答丢失行说「「不答」未送达，无法在面板里重试。」');
    assert.ok(!lostText.includes(D['ask.undeliveredPanel']) && !lostText.includes(D['ask.undeliveredFinal']),
      '两行都不冒用作答措辞');
    assert.ok(lostText.includes(D['ask.submitUnconfirmed']),
      '交还补投无法确认的作答行说「无法确认回答是否送达。」');
    assert.ok(lostText.includes(D['ask.skipUnconfirmed']),
      '交还补投无法确认的不答行说「无法确认是否已标记为不答。」');
    const unknownNotes = view.notes.filter((note) => note.kind === 'lost'
      && (note.text.includes(D['ask.submitUnconfirmed']) || note.text.includes(D['ask.skipUnconfirmed'])));
    assert.equal(unknownNotes.length, 2, '两行无法确认各自恰一句事实');
    assert.ok(unknownNotes.every((note) => !note.text.includes(D['ask.checking'])),
      '无法确认行不冒充「正在核对结果」（该路径没有在核对的操作）');
    assert.ok(unknownNotes.every((note) => !note.text.includes(D['ask.retryInPanel'])
      && !note.text.includes(D['ask.stateNoAnswerOriginal'])),
      '无法确认行不提供重试或原作答复述指引');
  } finally {
    model.dispose();
  }
});

test('J23（失败三分）：明确拒绝 ≠ 未收到确认；延长失败先复查真期限；读取恢复清错', async () => {
  fixtureScopes.clear();
  for (const id of ["s1","s1r2","s1r3"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  let stateResult = { ok: true, value: { serverNow: 10_000, items: [], generation: 3, capabilities: { operations: 1, receipts: 1 } } };
  let stateCalls = 0;
  let answerMode = 'ok';
  let ignoreMode = 'ok';
  let extendMode = 'ok';
  let extendWrites = 0;
  // 回声身份（§4.3＋ASK-SUBMISSION-SCOPE-01）：服务端按载荷回显动作名＋世代＋
  // operationId＋范围——客户端 identityMatches 只认本人回执（世代随 state 证实=3）。
  const answerIdentity = (p) => ({ action: 'answer', generation: p.generation, operationId: p.operationId, ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}), batchId: p.batchId, questionId: p.questionId });
  const remoteNs = {
    state: () => { stateCalls += 1; return Promise.resolve(stateResult); },
    receipts: () => Promise.resolve({ ok: true, value: { generation: 3, receipts: { 'probe:v1': { state: 'unconfirmed' } } } }),
    answer: (...args) => {
      const p = args[0] ?? {};
      if (answerMode === 'reject') return Promise.reject(new Error('response lost'));
      if (answerMode === 'refuse') return Promise.resolve({ ok: false });
      // 服务端作答拒绝的真实形态：answer-rejected，details 回显本次
      // 发送的身份＋reasonKey。
      if (answerMode === 'refuseReason') return Promise.resolve({
        ok: false, error: { code: 'async-tools/answer-rejected', message: '[async-tools] 作答被拒：未作答',
          details: { reasonKey: 'ask.rejectBlankCustom', ...answerIdentity(p) } }
      });
      // 有 error 对象但不回显本次操作身份（网关层错误）：不可证本次操作的执行与否。
      if (answerMode === 'refuseNoIdentity') return Promise.resolve({
        ok: false, error: { code: 'gateway/internal', message: 'gateway dropped the call', details: { reasonKey: 'ask.rejectBlankCustom' } }
      });
      if (answerMode === 'goneFinal') return Promise.resolve({ ok: true, value: { ...answerIdentity(p), outcome: 'gone', final: 'answered' } });
      if (answerMode === 'gonePlain') return Promise.resolve({ ok: true, value: { ...answerIdentity(p), outcome: 'gone' } });
      if (answerMode === 'goneMissing') return Promise.resolve({ ok: true, value: { ...answerIdentity(p), outcome: 'gone', undelivered: true } });
      return Promise.resolve({ ok: true, value: { ...answerIdentity(p), outcome: 'delivered' } });
    },
    ignore: (...args) => {
      const p = args[0] ?? {};
      const identity = { action: 'ignore', generation: p.generation, operationId: p.operationId, ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}), batchId: p.batchId, questionId: p.questionId };
      return Promise.resolve(ignoreMode === 'goneMissing'
        ? { ok: true, value: { ...identity, outcome: 'gone', undelivered: true } }
        : { ok: true, value: { ...identity, outcome: 'delivered' } });
    },
    extend: (...args) => {
      const p = args[0] ?? {};
      extendWrites += 1;
      if (extendMode === 'reject') return Promise.reject(new Error('response lost'));
      // 账本档拒绝的真实形态：details 回显封套四项＋目标（extend 的
      // 目标是 scope:'session'，客户端不核范围键）。
      if (extendMode === 'refuse') return Promise.resolve({ ok: false, error: {
        code: 'async-tools/operation-capacity',
        message: '[async-tools] operation ledger for this session is at capacity; nothing was executed for extend',
        details: { action: 'extend', generation: p.generation, operationId: p.operationId, sessionId: p.sessionId, scope: 'session' }
      } });
      if (extendMode === 'refuseNoIdentity') return Promise.resolve({ ok: false, error: { code: 'gateway/internal' } });
      return Promise.resolve({ ok: true, value: { action: 'extend', generation: p.generation, operationId: p.operationId, sessionId: p.sessionId, extended: 1 } });
    }
  };
  const ctx = { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  stateResult = { ok: true, value: { serverNow: 10_000, generation: 3, capabilities: { operations: 1, receipts: 1 }, items: [{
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

  // ② 宿主明确拒绝（ok:false 且 error 对象——gateway 契约形状，请求已送达）→
  //    'answerRejected'，与 ① 分开；message 原因串与 details.reasonKey 透传。
  answerMode = 'refuseReason';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(model.store.getSnapshot().callFailed, 'answerRejected', '明确拒绝有专属旗标');
  assert.equal(model.store.getSnapshot().answerRejectReason, '[async-tools] 作答被拒：未作答',
    'error.message 原因串透传（随 agentLang）');
  assert.equal(model.store.getSnapshot().answerRejectReasonKey, 'ask.rejectBlankCustom',
    'details.reasonKey 供 uiLang 翻译自有原因');
  // ②-b 封套先行（§4.3）：ok:false 而无对象 error → 不是合法回执 → 无有效确认
  //     档（不冒充明确拒绝，也不读缺席字段）。
  answerMode = 'refuse';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed',
    'ok:false 无 error 对象 → 无有效确认（不是明确拒绝）');
  // ②-c 有 error 对象但不回显本次操作身份：不断定执行与否——
  //     不冒充明确拒绝（即使带原因键），同归无有效确认档。
  answerMode = 'refuseNoIdentity';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed',
    'error 无身份回显 → 无有效确认（不是明确拒绝）');

  // ③ 读取恢复：成功轮询刷新面板（真实状态收敛不确定态），动作旗标不闪没；
  //    下一次同动作成功才清除。
  answerMode = 'ok';
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', '复查轮询不把动作旗标闪没（报错要能被看到）');
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', '另一笔动作成功不清本笔反馈');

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
  assert.equal(model.store.getSnapshot().callFailed, 'answerRejected', '另一笔动作成功不清本笔反馈');

  // ③c gone 三态（§4.1 限量终局记录／需求 §4.4）：可证「已清扫」（undelivered:true）
  //     → 未送达名单；有证终局（final）→ 题已落定、本次没有投递：名单记一条带
  //     `settled` 标记的条目（行「这道题已无法在面板里处理。」），不说未送达，也
  //     不出成功确认行；两者皆无（plain）→ 不记名单、记录留在账本（不伪称未送达，
  //     也不静默冒充成功）。名单都可消除、轮询不清、成功不清（逐条事实，与
  //     lostAnswers 同款）。
  answerMode = 'goneFinal';
  const confirmationsBefore = model.store.getSnapshot().opConfirmations.length;
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.deepEqual(model.store.getSnapshot().undelivered,
    [{ batchId: 'ask-3-a', questionId: 'q3', question: '题目', sessionId: 's1', action: 'answer', settled: true }],
    '有证终局的 gone：记一条有证终局条目（settled 标记＋动作）——不说未送达');
  assert.equal(model.store.getSnapshot().opConfirmations.length, confirmationsBefore,
    '有证终局的 gone 本次没有投递：不出成功确认行');
  // ASK-ACTION-FEEDBACK-01：有证终局的 gone 也不出未确认行。
  assert.equal(model.store.getSnapshot().stoppedOps.length, 0,
    '有证终局的 gone 也不出未确认行（落定事实已可证）');
  answerMode = 'gonePlain';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  // 无证的普通 gone：送达状态未知——记录留在账本继续核对（不伪称未送达），7 秒
  // 内不出行，满 7 秒出「核对仍不明」。
  const plainOp = model.store.getSnapshot().unconfirmedOps.at(-1).opId;
  assert.equal(model.store.getSnapshot().unconfirmedOps.at(-1).state, 'unconfirmed',
    '普通 gone：记录留在账本继续核对（不落终局）');
  assert.equal(model.store.getSnapshot().undelivered.every((und) => und.settled === true), true,
    '普通 gone 不伪称未送达（名单里只有上一步的有证终局条目）');
  assert.equal(model.store.getSnapshot().stoppedOps.some((r) => r.opId === plainOp), false, '7 秒内不出行');
  void plainOp;
  answerMode = 'goneMissing';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  assert.deepEqual(model.store.getSnapshot().undelivered,
    [{ batchId: 'ask-3-a', questionId: 'q3', question: '题目', sessionId: 's1', action: 'answer' }],
    '记录缺席的 gone：未送达名单逐字记入（复合键＋动作）');
  // 轮询清空 items（记录不在，state() 不再列出）——未送达名单必须保留：
  // 座位渲染条件（askHasFace）计名单，报错不能随条目清空闪没（需求 §4.4 判据）。
  stateResult = { ok: true, value: { serverNow: 12_000, items: [], lost: [], generation: 3, capabilities: { operations: 1, receipts: 1 } } };
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().items.length, 0, '前置：轮询已清空条目');
  assert.equal(model.store.getSnapshot().undelivered.length, 1, '轮询不清未送达名单');
  model.actions.dismissUndelivered('ask-3-a', 'q3');
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '「知道了」消除收走该条');
  // 消除后再提交同题又缺席：重新记入（新尝试、新的未送达事实）；随后同题成功——
  // 这是比未送达更新的可靠结果，名单行随之退场（其他题的成功与读取都不清它）。
  answerMode = 'goneMissing';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().undelivered.length, 1, '新尝试重新记入未送达名单');
  answerMode = 'ok';
  model.actions.answer(item, ['a'], undefined, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '同题提交成功：未送达名单行随之退场');

  // ③d 忽略提交同口径（需求 §4.4）：记录缺席的忽略 → 单独显示「不答」未送达
  //     （不进回答未送达名单）。
  ignoreMode = 'goneMissing';
  model.actions.ignore(item, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, false);
  const skipFailure = () => model.store.getSnapshot().accessFailures.find((entry) => entry.action === 'ignore' && entry.missing);
  assert.ok(skipFailure(), '忽略命中记录缺席：单独显示不答未送达');
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '不重复显示成回答未送达');
  ignoreMode = 'ok';
  model.actions.ignore(item, (ok) => { done = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(done, true);
  // ASK-ACTION-FEEDBACK-01（设计 §3.5）：同一道题新的结果替换旧行——本次不答
  // 成功后，此前「不答未送达」的反馈随之退场，取而代之的是成功确认行。
  assert.equal(skipFailure(), undefined, '同题新成功替换旧行：先前的不答未送达反馈随之退场');
  assert.ok(model.store.getSnapshot().opConfirmations
    .some((confirmation) => confirmation.action === 'ignore' && confirmation.questionId === 'q3'),
    '同题新结果是「已标记为不答。」确认行');
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '未送达名单不因新成功回潮');

  // ③e 拒绝原因清除：② 已验 message/reasonKey 透传，这里钉「成功清除」半边。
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
  assert.equal(model.store.getSnapshot().answerRejectReason, '[async-tools] 作答被拒：未作答', '另一笔成功不清原拒绝原因');
  assert.equal(model.store.getSnapshot().callFailed, 'answerRejected', '另一笔动作成功不清本笔反馈');

  // ④ 延长三分：RPC 拒绝 → 'extend' 且立即 poll() 复查真期限（state 再被调）。
  const stateCallsBefore = stateCalls;
  extendMode = 'reject';
  model.actions.extendSession('s1', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extend');
  assert.ok(stateCalls > stateCallsBefore, '延长失败路径必须补一次轮询（重试前核对真实期限）');
  // ④-b 同会话未确认加时在册 → 拒绝再次加时（设计 §4.3「禁止无
  // 证据新加时」）：前一次可能已生效，新 opId 会再次累加——动作层直接拒绝、
  // 不发请求；前次落终局后恢复。
  {
    const extendWritesBefore = extendWrites;
    let blocked = null;
    model.actions.extendSession('s1', (ok) => { blocked = ok; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(blocked, false, '未确认加时在册 → onDone(false)');
    assert.equal(extendWrites, extendWritesBefore, '不发新请求（零副作用）');
    assert.equal(model.store.getSnapshot().callFailed, 'extend', '按延长未确认档报（等轮询刷新真期限）');
  }

  // ⑤ 宿主明确拒绝延长（ok:false 且 error 对象——gateway 契约形状）→
  //    'extendRejected'，同样补轮询。（换会话 s1r2——s1 的未确认加时仍在册。）
  await intervals[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  const stateCallsBefore2 = stateCalls;
  extendMode = 'refuse';
  model.actions.extendSession('s1r2', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extendRejected', '延长明确拒绝专属旗标');
  assert.ok(stateCalls > stateCallsBefore2, '明确拒绝后同样复查真期限');
  // ⑤-b 有 error 对象但不回显身份（网关层错误）：可能已加时 → 未确认档 'extend'，
  //      不冒充明确拒绝；同样补轮询。（换会话 s1r3。）
  const stateCallsBefore3 = stateCalls;
  extendMode = 'refuseNoIdentity';
  model.actions.extendSession('s1r3', () => {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extend', "无身份 error → callFailed='extend'（不冒充明确拒绝）");
  assert.ok(stateCalls > stateCallsBefore3, '未确认档同样复查真期限');

  // ⑥ 重复操作语义保持：前次加时已落终局后，再次成功延长照常真实请求（累计
  // 行为在服务端，客户端只拦「无证据的新加时」）——回执 {extended:n} 透传。
  extendMode = 'ok';
  let extended = null;
  model.actions.extendSession('s1r2', (ok) => { extended = ok; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(extended, true, '重复点击仍真实请求（累计行为在服务端，客户端不拦截）');

  // ⑦ 中英文提示三分措辞（5.7.7 新键族）：未确认档不得断定"未送达"；明确拒绝档
  //    说"没有生效"；延长未确认档提示防重复加时（重试指引诚实）。旧聚合键
  //    （callFailed/answerRejected/undelivered/extendFailed/extendRejected）已按
  //    设计 §5.6 删除——语义迁移到 submitUnconfirmed/extendDenied/undeliveredPanel
  //    /extendUnconfirmed 等分档键（T18c 负向锚守零残留）。
  const zh = product.DICTIONARIES.zh, en = product.DICTIONARIES.en;
  assert.match(zh['ask.submitUnconfirmed'], /无法确认.*是否送达/, 'zh 提交未确认档：不确定执行与否');
  assert.match(en['ask.submitUnconfirmed'], /Couldn’t confirm whether the answer was delivered/, 'en 提交未确认档同');
  assert.doesNotMatch(zh['ask.submitUnconfirmed'], /未送达/, 'zh 提交未确认档不得断定未送达');
  // ASK-ACTION-FEEDBACK-01：核对中行＝未确认句＋「正在核对结果。」；「请先等面板
  // 刷新，再决定是否重试。」与「正在核对，请勿重复加时。」两键随宽限提示删除。
  assert.match(zh['ask.checking'], /正在核对结果/, 'zh 核对中附句');
  assert.match(en['ask.checking'], /Checking the result/, 'en 核对中附句');
  assert.equal('ask.unconfirmedWaitRefresh' in zh, false, '「等面板刷新」重试句键已删除');
  assert.equal('ask.extendUnconfirmedHint' in zh, false, '「请勿重复加时」宽限句键已删除');
  assert.equal('ask.submitting' in zh, false, '「正在提交…」标签键已删除');
  assert.match(zh['ask.notSubmitted'], /回答未提交/, 'zh 明确拒绝后果档：可断定未执行');
  assert.match(en['ask.notSubmitted'], /wasn’t submitted/, 'en 明确拒绝后果档同');
  assert.doesNotMatch(zh['ask.notSubmitted'], /内容无效|状态已变/, 'zh 拒绝后果档：静态文案不预判原因（原因由 reject.* 键族按回执给）');
  assert.match(zh['ask.undeliveredPanel'], /回答未送达/, 'zh 未送达档：直说未送达');
  assert.match(zh['ask.retryInPanel'], /在面板中重试/, 'zh 未送达档：带可行的下一步');
  assert.match(zh['ask.replyOriginal'], /在原会话直接回复/, 'zh 未送达档：下一步同（需求 §5.7.2）');
  assert.match(en['ask.undeliveredPanel'], /wasn’t delivered/, 'en 未送达档同');
  assert.match(en['ask.replyOriginal'], /reply in the original session/, 'en 未送达档：下一步同');
  assert.match(zh['ask.extendUnconfirmed'], /无法确认是否已加时/, 'zh 延长未确认：不确定执行与否');
  assert.match(zh['ask.extendDenied'], /未能增加等待时间/, 'zh 延长明确拒绝档：可断定未生效');
  assert.match(en['ask.extendDenied'], /No time was added/, 'en 延长明确拒绝档同');
  assert.match(zh['ask.extendDeniedHint'], /刷新后的剩余时间/, 'zh 延长明确拒绝档：带复查剩余时间的出路（三要素齐全）');
  assert.match(en['ask.extendDeniedHint'], /after the panel refreshes/, 'en 延长明确拒绝档：出路同');
  model.dispose();
});

// J23c-STALE：封套档拒绝按封套身份可证。真实服务的 stale-generation
// details 只回显封套四项（action／operationId／sessionId／收到的世代），按判序不含
// 批次/题号——客户端对题级动作不得因此判成无有效确认——否则真实服务端形态的
// 「需刷新」拒绝会落 submitUnconfirmed，终局不落、抑制不解除）。换代用两个服务实例
// 重演：面板读的是旧实例 A 的 state（世代 A），写请求到达时服务已是新实例 B。
// 传输替身遵循宿主 rpcFailure 契约（RemoteError JSON 往返），拒绝由真实写方法产生。
hostTest('J23c-STALE（四轮收尾 ③）：真实服务 stale-generation 回执按封套身份可证——answer/ignore/extend 落 submitStale 终局并解除抑制', async () => {
  fixtureScopes.clear();
  for (const id of []) fixtureScopes.add(id);
  const { RemoteError, remoteErrorOf } = await import('@deepseek-ai/dsh-typert-protocol');
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
  const { registry } = makeRegistry({ agentLang: 'en', clock: () => Date.now() });
  const agent = fakeAgent('s-stale');
  const pending = registry.take(makeRequest(agent, [Q('q-stale'), Q('q-stale-2')]), agent);
  const serviceA = makeAskService({ reflect: { provide() {} } }, registry);
  // 换代后的新实例：世代按构造递增、不同于 A；stale 检查先于其账本与活批的读取。
  const registryB = makeRegistry({ agentLang: 'en', clock: () => Date.now() });
  const serviceB = makeAskService({ reflect: { provide() {} } }, registryB.registry);
  assert.notEqual(serviceB.generation, serviceA.generation, '前置：换代实例世代不同');
  const wire = async (call) => {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      const failure = remoteErrorOf(error);
      assert.ok(failure, '真实写方法必须抛出可携带 details 的 RemoteError');
      const json = JSON.parse(JSON.stringify({ code: failure.code, message: failure.message, details: failure.details }));
      return { ok: false, error: new RemoteError(json.code, json.message, json.details) };
    }
  };
  const writes = [];
  const remote = {
    state: async () => ({ ok: true, value: await serviceA.state() }),
    answer: (submission) => { writes.push(submission); return wire(() => serviceB.answer(submission)); },
    ignore: (submission) => { writes.push(submission); return wire(() => serviceB.ignore(submission)); },
    extend: (submission) => { writes.push(submission); return wire(() => serviceB.extend(submission)); }
  };
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, uiLang: 'en' }, user: {} }),
    subscribe: () => () => {}
  };
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, remote);
  const snap = () => model.store.getSnapshot();
  // ASK-ACTION-FEEDBACK-01：需刷新拒绝的结果行由结果行派生渲染（题级在题目卡下、
  // 加时在会话组内），不再有面板顶的 ats-ask-failed 专行；按操作号取该行文本。
  const rowText = (opId) => askNoteTextWhere(
    react,
    react.render(() => product.AskList({ ask: model })),
    (key) => key.startsWith('note-' + opId + '-')
  );
  const recordOf = (submission) => snap().unconfirmedOps.find((record) => record.opId === submission.operationId);
  try {
    await flush();
    const items = snap().items;
    assert.equal(items.length, 2, '前置：两题在列（旧实例 A 的世代）');
    const [itemA, itemB] = items;
    const en = product.DICTIONARIES.en;

    // ① answer：真实 stale-generation（details 无范围键）→ submitStale 终局＋解除抑制。
    let done = null;
    model.actions.answer(itemA, [0], undefined, (ok) => { done = ok; });
    await flush();
    assert.equal(done, false, 'onDone(false)');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].generation, serviceA.generation, '客户端按最近一次成功读取的世代发送（世代 A）');
    // stale 拒绝 details 回显**服务端世代**（≠发送世代）——客户端据
    // 「世代在场且不等于发送世代」判读 stale 可证。
    await assert.rejects(() => serviceB.answer({ ...writes[0], action: 'answer' }), (error) => {
      assert.equal(error.code, 'async-tools/stale-generation');
      assert.equal(error.details.generation, serviceB.generation, '回显服务端当前世代（generation 字段）');
      assert.notEqual(error.details.generation, writes[0].generation, '按定义 ≠ 发送世代');
      // 同时回显 sentGeneration＝收到的世代——新客户端据此把 stale
      // 直接绑定本次提交（双向混跑：旧服务端形态由兼容腿识别，见 J23d）。
      assert.equal(error.details.sentGeneration, writes[0].generation, 'sentGeneration 回显收到的世代');
      return true;
    }, 'stale 拒绝世代回显形态');
    assert.equal(recordOf(writes[0]).state, 'stale', '终局 stale 落账（修前红＝unconfirmed）');
    assert.equal(snap().callFailed, 'submitStale', '封套档拒绝可证 → submitStale（修前红＝submitUnconfirmed）');
    assert.ok(!snap().suppressedKeys.has(itemA.batchId + '/' + itemA.questionId), 'stale 终局解除本题抑制');
    assert.equal(rowText(writes[0].operationId), en['ask.notSubmitted'],
      '面板只出「回答未提交。」一句（ASK-ACTION-FEEDBACK-01：不再拼接「等刷新」）');

    // ② ignore：同判。
    model.actions.ignore(itemB, (ok) => { done = ok; });
    await flush();
    assert.equal(done, false, 'ignore：onDone(false)');
    assert.equal(writes.length, 2);
    assert.equal(recordOf(writes[1]).state, 'stale', 'ignore 终局 stale');
    assert.equal(snap().callFailed, 'submitStale', 'ignore 同判 submitStale');
    assert.ok(!snap().suppressedKeys.has(itemB.batchId + '/' + itemB.questionId), 'ignore 的 stale 终局解除抑制');

    // ③ extend：封套档拒绝（目标 scope:'session'，客户端不核范围键）→ 零执行
    // 的明确拒绝；显示归入加时拒绝族（会话组内「未能增加等待时间」＋刷新后
    // 核对），不在面板顶沿用作答族起句（需求 §4.3、5.7.7）。
    model.actions.extendSession(itemA.sessionId, () => {});
    await flush();
    assert.equal(writes.length, 3);
    assert.equal(writes[2].action, 'extend', '延长请求已发出');
    assert.equal(recordOf(writes[2]).state, 'stale', 'extend 终局 stale');
    assert.equal(snap().callFailed, 'extendRejected', 'extend 的 stale 拒绝 → 加时明确拒绝档');
    assert.equal(rowText(writes[2].operationId), en['ask.extendDenied'] + ' ' + en['ask.extendDeniedHint'],
      '加时结果两句在会话组内出行，不沿用作答族起句');
  } finally {
    model.dispose();
    registry.disposeAll();
    registryB.registry.disposeAll();
    // disposeAll 按中止形状拒绝未结批的 take() 承诺——本用例不消费它，就地接住。
    await pending.catch(() => {});
  }
});

// J23d-PROVABLE：可证拒绝的判据——
// 语义码白名单＋世代必填（双方都须安全整数；封套档按 sentGeneration 有无分流，
// 字段存在只走新形态——值错误不掉进兼容腿）。未知码（即使身份齐全）与缺世代
// 的回显都不断定执行与否（保持未确认、抑制不解除）。
test('J23d-PROVABLE（七轮收尾 ②）：未知码不落终局；缺世代回显不可证；stale 按 sentGeneration 有无分流（新形态三条件、兼容腿、c9ff1bb 原形保守）、异形/错值世代不可证；无世代不写；旧页替身双向混跑', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
  const item = { batchId: 'b-prov', questionId: 'q1', sessionId: 's1', question: '题目', options: [] };
  let rejectShape;
  let stateGeneration = 3;
  let lastOpId = null;
  const rejectionOf = (p) => {
    lastOpId = p.operationId;
    const base = { action: 'answer', operationId: p.operationId, sessionId: p.sessionId,
      batchId: p.batchId, questionId: p.questionId };
    const withGen = { ...base, generation: p.generation };
    if (rejectShape === 'unknownCode') {
      return { ok: false, error: { code: 'gateway/internal', message: 'gateway internal fault', details: withGen } };
    }
    if (rejectShape === 'noGeneration') {
      return { ok: false, error: { code: 'async-tools/answer-rejected', message: '拒绝', details: base } };
    }
    if (rejectShape === 'staleServerGen') {
      // 五轮服务端形态：只回 generation＝服务端世代（≠发送世代）、无
      // sentGeneration——兼容腿识别（安全整数且 ≠ 发送世代）。
      return { ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新',
        details: { ...base, generation: (p.generation ?? 0) + 1 } } };
    }
    if (rejectShape === 'staleC9ff') {
      // 旧服务端（c9ff1bb）原形：details.generation＝**收到的世代**（回显
      // 发送世代）、无 sentGeneration（c9ff1bb lib readAskEnvelope 拒绝 details
      // 原样）。新页兼容腿要求 generation≠发送世代 → 不可证（保守，如实——
      // 新页对 c9ff1bb 原形不冒称可证）。
      return { ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新（c9ff1bb 原形）',
        details: { ...base, generation: p.generation } } };
    }
    if (rejectShape === 'staleSentWrong') {
      // sentGeneration 在场但**不等于**发送世代（错值/异值）：错值若掉进旧兼容腿会被误判可证；
      // 字段在场只走新形态（三条件均须成立）→
      // 不可证。
      return { ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新（sentGeneration 错值）',
        details: { ...base, generation: (p.generation ?? 0) + 1, sentGeneration: (p.generation ?? 0) + 5 } } };
    }
    if (rejectShape === 'staleSentEqualGen') {
      // 新形态但 generation＝发送世代（违反「stale 按定义失配」）：不可证。
      return { ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新（新形态 generation 相等）',
        details: { ...base, generation: p.generation, sentGeneration: p.generation } } };
    }
    if (rejectShape === 'staleNewServer') {
      // 新（六轮）服务端形态：generation＝服务端世代＋sentGeneration＝收到的
      // 世代——新客户端按 sentGeneration==发送世代直接绑定本次提交。
      return { ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新',
        details: { ...base, generation: (p.generation ?? 0) + 1, sentGeneration: p.generation } } };
    }
    if (rejectShape === 'staleMalformed') {
      // 异形世代（对象——非 null 的不等值）：不得冒作「服务世代不同」。
      return { ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新（异形）',
        details: { ...base, generation: { bad: 1 } } } };
    }
    if (rejectShape === 'staleEchoEqual') {
      return { ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新（世代回显＝发送世代——不成立）',
        details: { ...base, generation: p.generation } } };
    }
    return { ok: false, error: { code: 'async-tools/answer-rejected', message: '拒绝', details: withGen } };
  };
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, uiLang: 'zh' }, user: {} }),
    subscribe: () => () => {}
  };
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, {
    state: async () => ({ ok: true, value: { serverNow: 0, items: [item], generation: stateGeneration,
      capabilities: { operations: 1, receipts: 1 } } }),
    answer: async (p) => rejectionOf(p)
  });
  const submit = () => new Promise((resolve) => model.actions.answer(
    model.store.getSnapshot().items[0] ?? item, [0], undefined, resolve));
  const key = 'b-prov/q1';
  const lastRecord = () => model.store.getSnapshot().unconfirmedOps.find((r) => r.opId === lastOpId);
  try {
    await flush();
    // ① 未知码（gateway/internal）即使身份齐全（含世代）→ 不落终局：内部故障
    //    不证明零执行，误判会错误解除防重投。
    rejectShape = 'unknownCode';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', '未知码 → 无有效确认档');
    assert.equal(lastRecord().state, 'unconfirmed', '未知码不落终局');
    assert.ok(model.store.getSnapshot().suppressedKeys.has(key), '未知码不解除抑制');
    // ② 已知码但 details 缺世代 → 不可证（无法绑定本次操作）。
    rejectShape = 'noGeneration';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', '缺世代回显 → 无有效确认档');
    assert.ok(model.store.getSnapshot().suppressedKeys.has(key), '缺世代不解除抑制');
    // ③ 新（六轮）服务端形态：sentGeneration＝发送世代 → 直接绑定本次提交，
    //    submitStale 终局（本操作抑制随终局解除）。解除抑制的完整流程见 J23c。
    rejectShape = 'staleNewServer';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitStale', 'stale 新形态（sentGeneration 绑定）→ submitStale');
    assert.equal(lastRecord().state, 'stale', 'stale 新形态终局落账');
    // ③-b 五轮服务端形态（无 sentGeneration、generation＝服务端世代）→ 兼容腿
    //     识别，submitStale。
    rejectShape = 'staleServerGen';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitStale', 'stale 五轮形态（兼容腿）→ submitStale');
    assert.equal(lastRecord().state, 'stale', 'stale 五轮形态终局落账');
    // ③-b2 真 c9ff1bb 原形（回显**发送世代**、无 sentGeneration）
    //     → 兼容腿要求 generation≠发送世代 → 不可证（新页对 c9ff1bb 原形保守
    //     判未确认——如实，不冒称双向兼容；旧页对它按相等判读可证，见⑥混跑）。
    rejectShape = 'staleC9ff';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed',
      'c9ff1bb 原形（回显发送世代、无 sentGeneration）→ 兼容腿不成立 → 保守未确认');
    assert.ok(model.store.getSnapshot().suppressedKeys.has(key), 'c9ff1bb 原形不解除抑制');
    // ③-b3 sentGeneration 在场但错值（≠发送世代）：字段在场只走新形态 → 不可证
    //     （错值若掉进旧兼容腿会被误判可证）。
    rejectShape = 'staleSentWrong';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed',
      'sentGeneration 错值 → 只走新形态（三条件不满足）→ 不可证（修前红：兼容腿误判可证）');
    assert.ok(model.store.getSnapshot().suppressedKeys.has(key), 'sentGeneration 错值不解除抑制');
    // ③-b4 新形态但 generation＝发送世代（违反 stale 定义）→ 不可证。
    rejectShape = 'staleSentEqualGen';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed',
      '新形态 generation＝发送世代 → 不可证（stale 按定义失配）');
    assert.ok(model.store.getSnapshot().suppressedKeys.has(key), '抑制不解除');
    // ③-c 异形世代（对象——非 null 不等值）→ 不可证（双方世代
    //     须安全整数，异形不冒作「服务世代不同」），保持未确认。
    rejectShape = 'staleMalformed';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', 'stale 异形世代 → 不可证');
    assert.ok(model.store.getSnapshot().suppressedKeys.has(key), '异形世代不解除抑制');
    // ④ stale 档回显世代＝发送世代（无 sentGeneration）→ 按定义不成立（stale 只
    //    在失配时产生）→ 不可证，保持未确认。（与 ③-b2 的 c9ff1bb 原形同判，
    //    此腿保留为无 sentGeneration 档的独立锚。）
    rejectShape = 'staleEchoEqual';
    assert.equal(await submit(), false);
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', 'stale 回显＝发送世代 → 不可证');
    assert.ok(model.store.getSnapshot().suppressedKeys.has(key), '抑制不解除');
    // ⑥ 双向混跑实证：旧页判读＝c9ff1bb 的 provableRejection
    //    **原文**作替身（其外层常量以同值局部表代入）；新页判读＝本产品。
    //    - 旧页＋新服务回执（generation＝服务端世代、sentGeneration＝发送世代）：
    //      旧页按「generation==发送世代」判读失败 → 保守未确认（如实）；
    //    - 新页＋旧服务回执（c9ff1bb 原形：generation＝发送世代、无
    //      sentGeneration）→ 兼容腿不成立 → 保守未确认（③-b2 已锚，此处直判）。
    //    双向都不误判成功、不解除抑制——不冒称双向兼容（§9.4 登记）。
    {
      const ASK_ENVELOPE_TIER_REJECTIONS = { 'async-tools/stale-generation': true };
      // c9ff1bb client.js provableRejection 原文（旧页替身；其外层常量以同值局部表代入）
      const provableRejectionOldPage = function (error, record, scope) {
        if (error === undefined || error === null || typeof error !== "object") return false;
        if (typeof error.code !== "string" || error.code === "") return false;
        if (typeof error.message !== "string" || error.message === "") return false;
        var details = error.details;
        if (details === undefined || details === null || typeof details !== "object") return false;
        if (details.action !== record.action || details.operationId !== record.opId) return false;
        if (typeof record.sessionId === "string" && details.sessionId !== record.sessionId) return false;
        if (ASK_ENVELOPE_TIER_REJECTIONS[error.code] !== true) {
          for (var k in scope) {
            if (details[k] !== scope[k]) return false;
          }
        }
        if (record.generation !== null && record.generation !== undefined
          && details.generation !== undefined && details.generation !== record.generation) return false;
        return true;
      };
      const record = { action: 'answer', opId: 'op.t.1.abc', sessionId: 's1', generation: 3 };
      const scope6 = { batchId: 'b-prov', questionId: 'q1' };
      const identity = { action: 'answer', operationId: 'op.t.1.abc', sessionId: 's1',
        batchId: 'b-prov', questionId: 'q1' };
      const newServerReceipt = { code: 'async-tools/stale-generation', message: '需刷新',
        details: { ...identity, generation: 4, sentGeneration: 3 } };
      const c9ffReceipt = { code: 'async-tools/stale-generation', message: '需刷新',
        details: { ...identity, generation: 3 } };
      assert.equal(provableRejectionOldPage(newServerReceipt, record, scope6), false,
        '旧页替身＋新服务回执 → 不可证（generation＝服务端世代≠发送世代，旧页相等判读失败——保守未确认，如实）');
      assert.equal(provableRejectionOldPage(c9ffReceipt, record, scope6), true,
        '旧页替身＋c9ff1bb 回执 → 可证（同代组合原判读成立——对照腿）');
      // 新页对两形态的判读已在 ③（新形态可证）与 ③-b2（c9ff1bb 原形保守）锚定。
    }
    // ⑤ 正例（J23d⑤）：**有已证世代才可写**——模型从未证实
    //    世代（state 不带 generation）时写入口直接拒绝（不发送、零请求），
    //    按「等刷新」档报；世代回读后恢复可写。
    {
      let answerCalls = 0;
      const freshModel = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, {
        state: async () => ({ ok: true, value: { serverNow: 0, items: [item], generation: undefined,
          capabilities: { operations: 1, receipts: 1 } } }),
        answer: async (p) => { answerCalls += 1; return { ok: true, value: { ...p, outcome: 'delivered' } }; }
      });
      try {
        await flush();
        let freshDone = null;
        freshModel.actions.answer(freshModel.store.getSnapshot().items[0] ?? item, [0], undefined,
          (ok) => { freshDone = ok; });
        await flush();
        assert.equal(freshDone, false, '无已证世代 → onDone(false)');
        assert.equal(answerCalls, 0, '无已证世代不发送（修前红：携无世代载荷发出）');
        assert.equal(freshModel.store.getSnapshot().legacyServer, true, '缺服务代不得确认新版能力');
        assert.equal(freshModel.store.getSnapshot().unconfirmedOps.length, 0, '未发送不入账');
      } finally {
        freshModel.dispose();
      }
    }
  } finally {
    model.dispose();
  }
});


test('J19：座位渲染条件——关/计数 0/座位不匹配三态渲染 null，匹配态出本体', async () => {
  fixtureScopes.clear();
  for (const id of ["s1","s2","s-lost"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  // 文档缺席（headless 守卫已内建）；window 也缺席——模型在「关」态不碰两者。
  // scope.subscribe 存下监听器：翻快照后手动触发（模拟设置变更通知）。
  let snap = { status: 'ready', value: {}, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const ctx = { configForms: { get: () => scope }, remote: {}, uiWorkspace: { openSession() {} } };
  // （重新）开启即发起首查：remote 按 L1543 同款回 {ok:false}——callFailed
  // 不影响座位准入，也不覆盖手工塞的 items。
  const model = product.createAskModel(ctx, { state: async () => ({ ok: false }) });
  const seatProps = { ask: model, ctx };
  const renderComp = (fn) => react.render(fn);

  // ① 关 → 两座位 null。
  assert.equal(renderComp(() => product.AskOverlaySeat(seatProps)), null, '关 + overlay 座位 → null');
  assert.equal(renderComp(() => product.AskSidebarSeat(seatProps)), null, '关 + sidebar 座位 → null');

  // ② 开 + overlay + 计数 0 → null（消隐语义）。
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  scopeListener();
  assert.equal(renderComp(() => product.AskOverlaySeat(seatProps)), null, '开 + overlay + 计数 0 → null');

  // ③ 开 + overlay + 计数 > 0 → 面板本体（树根 className=ats-ask-panel）。
  model.store.getSnapshot().items = [{ batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q', options: [], multiSelect: false, receivedAt: 0, expiresAt: 1, phase: 'open' }];
  const overlayNode = renderComp(() => product.AskOverlaySeat(seatProps));
  assert.ok(overlayNode !== null && overlayNode.props !== undefined, 'overlay 匹配态渲染本体');
  // AskOverlaySeat 返回 AskList 元素；AskList 是组件——展开一层取面板 div。
  assert.equal(overlayNode.type, product.AskList, 'overlay 座位渲染共享 AskList');
  const panelNode = renderComp(() => product.AskList({ ask: model }));
  assert.equal(panelNode.props.className, 'ats-ask-panel', 'AskList 树根 = 浮框面板');
  // 面板标题：auto 档（默认）按 en 词典回退——缺词典键时不得裸键名直出。
  assert.ok(String(panelNode.children[0].children).includes(product.DICTIONARIES.en['ask.title']),
    '标题走词典（auto 档回退 en，不裸键名）');
  // ④ 座位不匹配：overlay 态下 sidebar 座位 null，反之亦然。
  assert.equal(renderComp(() => product.AskSidebarSeat(seatProps)), null, 'overlay 态下 sidebar 座位 → null');
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  scopeListener();
  assert.equal(renderComp(() => product.AskOverlaySeat(seatProps)), null, 'sidebar 态下 overlay 座位 → null');
  const badgeNode = renderComp(() => product.AskSidebarSeat(seatProps));
  assert.ok(badgeNode !== null, 'sidebar 匹配态渲染本体（徽标）');
  // 徽标＝紧凑图标＋计数（VIS-BADGE-01：底栏窄图标槽不再放文字标签）；完整
  // 名称走 aria-label（无障碍树恒可得，不依赖悬停），可见全名在面板标题行。
  const badgeButton = badgeNode.children.find((child) => child !== null && typeof child === 'object');
  assert.ok(String(badgeButton.props['aria-label']).includes(product.DICTIONARIES.en['ask.title']),
    '徽标 aria-label = 词典标题（auto 档回退 en）');
  const badgeIcon = badgeButton.children.find((child) => child?.type === 'svg');
  assert.ok(badgeIcon !== undefined && badgeIcon.props['aria-hidden'] === 'true',
    '紧凑图标在场且对辅助技术隐藏（名称由 aria-label 承载）');
  const badgeCount = badgeButton.children.find((child) => child?.props?.className === 'ats-ask-count');
  assert.ok(badgeCount !== undefined && String(badgeCount.children).includes('1'),
    '紧凑计数在场（1 条未处理）');
  assert.equal(badgeButton.props['aria-expanded'], 'false', '开合态经 aria-expanded 同步');
  // 徽标 auto 档跟宿主语言：locale 服务在场（宿主 zh）时徽标读 zh 词典——侧栏座位
  // 的翻译器必须传 ask.locale（与面板标题、重渲染取值两处同款；漏传会恒英文）。
  const zhLocale = { getSnapshot: () => ({ active: 'zh', revision: 1 }), getLocale: () => ({ active: 'zh', revision: 1 }), subscribe(fn) { return () => {}; } };
  // 独立 scope：测试 scope 的 subscribe 只存一个监听器，共用会把上面模型的监听顶掉。
  // configForms.get() 返回的是 store（getSnapshot/subscribe/mutable 形状），不是快照本身。
  const zhSnap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  const zhScope = { getSnapshot: () => zhSnap, subscribe(fn) { return () => {}; }, mutate: async () => true };
  const zhCtx = { configForms: { get: () => zhScope }, remote: {}, uiWorkspace: { openSession() {} }, locale: zhLocale };
  // enabled 快照下创建会发首帧 poll——remote（createAskModel 第二参）回 {ok:false}：callFailed 不影响座位准入，也不覆盖手工 items。
  const zhModel = product.createAskModel(zhCtx, { state: async () => ({ ok: false }) });
  zhModel.store.getSnapshot().items = [{ batchId: 'b2', sessionId: 's2', questionId: 'q2', question: 'q', options: [], multiSelect: false, receivedAt: 0, expiresAt: 1, phase: 'open' }];
  const zhBadge = renderComp(() => product.AskSidebarSeat({ ask: zhModel, ctx: zhCtx }));
  const zhBadgeButton = zhBadge.children.find((child) => child !== null && typeof child === 'object');
  assert.ok(String(zhBadgeButton.props['aria-label']).includes(product.DICTIONARIES.zh['ask.title']),
    '徽标 auto + 宿主 zh → zh 词典（侧栏座位翻译器传 ask.locale）');

  // ⑤  渲染条件：条目全部出列、只剩未消除的 lostAnswers → 两座位**仍渲染**
  // （报错必须被人看到；条件只看计数的话单题批次的报错名单永不显示）。
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  scopeListener();
  const live = model.store.getSnapshot();
  live.items = [];
  live.lostAnswers = [{ batchId: 'b', questionId: 'q1', question: 'q', sessionId: 's-lost' }];
  // 本装置绕过读取链手工注入名单：可打开的会话集合在真实链路由读取结果派生
  //（ASK-ACTION-FEEDBACK-01 设计 §4.2：会话当前不可打开时组头不出「打开会话」），
  // 这里同步补上该会话，等价于「读取结果里带该会话」。
  live.openSessionIds.add('s-lost');
  const lostOnly = renderComp(() => product.AskOverlaySeat(seatProps));
  assert.ok(lostOnly !== null, '只剩 lostAnswers 时 overlay 座位不消隐');
  const lostPanel = renderComp(() => product.AskList({ ask: model }));
  // ASK-ACTION-FEEDBACK-01：名单行由结果行派生渲染——带会话 id 的进所属会话组
  //（组不存在时为它建组），「打开会话」只在组头出现一次。
  const findBy = (tree, test) => {
    let hit;
    (function walk(node) {
      if (hit !== undefined || node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (test(node)) { hit = node; return; }
      walk(node.children);
    })(tree);
    return hit;
  };
  const hasClass = (node, cls) => String(node.props?.className ?? '').split(' ').includes(cls);
  const lostLine = findBy(lostPanel, (node) => node.props?.['data-note-kind'] === 'lost');
  assert.ok(lostLine !== undefined, '报错名单渲染（结果行派生）');
  // 恢复入口（需求 §4.4 失败提示的可行下一步）：所属会话 id 在场时该会话组头带
  // 「打开会话」按钮（题已出列，出路＝去所属会话直接回复）；缺席时不带。
  const jumpBtn = findBy(lostPanel, (node) => hasClass(node, 'ats-ask-jump'));
  assert.ok(jumpBtn !== undefined, '会话 id 在场的丢失条目所在组头带「打开会话」恢复按钮');
  assert.ok(typeof jumpBtn.props.onClick === 'function', 'jump 按钮 onClick 是函数');
  const dismissBtn = lostLine.children.find((child) => child?.props?.className === 'ats-ask-dismiss');
  assert.ok(dismissBtn !== undefined, '每条报错带「知道了」消除按钮');
  dismissBtn.props.onClick();
  assert.equal(model.store.getSnapshot().lostAnswers.length, 0, '点击消除收走该条');
  assert.equal(renderComp(() => product.AskOverlaySeat(seatProps)), null, '消除完 → 座位回到消隐口径');
  // sidebar 座位同一条件：
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  scopeListener();
  model.store.getSnapshot().lostAnswers = [{ batchId: 'b', questionId: 'q2', question: 'q' }];
  assert.ok(renderComp(() => product.AskSidebarSeat(seatProps)) !== null, 'sidebar 座位与 overlay 座位同一显形条件（lostAnswers 计入）');
  const noJumpPanel = renderComp(() => product.AskList({ ask: model }));
  const noJumpLine = findBy(noJumpPanel, (node) => node.props?.['data-note-kind'] === 'lost');
  assert.ok(noJumpLine !== undefined, '无会话 id 的丢失条目单独列出（面板末尾）');
  assert.equal(findBy(noJumpPanel, (node) => hasClass(node, 'ats-ask-jump')), undefined,
    '会话 id 缺席的丢失条目不带跳转按钮（无从跳转，不摆空入口）');
  // ⑤b 未送达名单计入同一渲染条件（需求 §4.4 判据）：记录缺席的提交后条目随
  //     轮询清空，只剩 undelivered 名单 → 座位仍渲染、条目在场、可消除、消除完消隐。
  //     （回归锚：纯旗标方案在此形态闪现即逝——变异 askHasFace 不计名单、或
  //     未送达渲染行丢失，此处必红。）
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  scopeListener();
  const liveUnd = model.store.getSnapshot();
  liveUnd.items = [];
  liveUnd.lostAnswers = [];
  liveUnd.undelivered = [{ batchId: 'b', questionId: 'q9', question: 'q' }];
  assert.ok(renderComp(() => product.AskOverlaySeat(seatProps)) !== null,
    '只剩未送达名单时 overlay 座位不消隐（记录缺席后条目已清空的最常见形态）');
  const undPanel = renderComp(() => product.AskList({ ask: model }));
  const undLine = findBy(undPanel, (node) => node.props?.['data-note-kind'] === 'undelivered');
  assert.ok(undLine !== undefined, '未送达条渲染在场（带题目标识）');
  const undDismiss = undLine.children.find((child) => child?.props?.className === 'ats-ask-dismiss');
  assert.ok(undDismiss !== undefined, '未送达条带「知道了」消除按钮（与报错名单同款）');
  undDismiss.props.onClick();
  assert.equal(model.store.getSnapshot().undelivered.length, 0, '点击消除收走该条');
  assert.equal(renderComp(() => product.AskOverlaySeat(seatProps)), null, '消除完 → 座位回到消隐口径');
  model.dispose();
});

test('座位显形计入 callFailed=state（§4.3 失败档）——读取失败与零题可区分：徽标最小在场（图标、无计数泡、aria-label 载失败说明）、面板失败行常驻、成功后回计数形态', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  let scopeListener = () => {};
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const ctx = { configForms: { get: () => scope }, remote: {}, uiWorkspace: { openSession() {} } };
  // 首查失败（{ok:false} ⇒ callFailed='state'）：不覆盖名单（失败路径不动
  // items/lost/undelivered）——此后名单保持空，座位显形只能来自失败档本身。
  const model = product.createAskModel(ctx, { state: async () => ({ ok: false }) });
  await new Promise((resolve) => { setTimeout(resolve, 0); }); // 首查回执落定
  const seatProps = { ask: model, ctx };
  const renderComp = (fn) => react.render(fn);
  const live = model.store.getSnapshot();
  assert.equal(live.callFailed, 'state', '前置：读取失败档立起');
  assert.equal(live.items.length, 0, '前置：零题（名单未被失败回执污染）');

  // ① 失败档显形：读取失败不等于没有待答问题——列表可能已过期，座位必须
  // 在场承载重试与说明；条件若只看题目/名单计数，失败档永不可见（§4.3）。
  assert.ok(renderComp(() => product.AskSidebarSeat(seatProps)) !== null,
    'callFailed=state 且名单全空 ⇒ sidebar 徽标在场（失败档显形，修前消隐＝红）');
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  scopeListener();
  assert.ok(renderComp(() => product.AskOverlaySeat(seatProps)) !== null,
    'overlay 座位与 sidebar 座位同一显形条件（失败档计入 askHasFace）');
  // ② 面板失败行常驻：读取失败与零题可区分（零题时座位本就消隐）。
  const failedPanel = renderComp(() => product.AskList({ ask: model }));
  const failedLine = failedPanel.children.find((child) => child?.props?.className === 'ats-ask-failed');
  assert.ok(failedLine !== undefined && String(failedLine.children).includes(product.DICTIONARIES.en['ask.refreshFailed']),
    '面板失败行在场且走词典 ask.refreshFailed（不冒充空目录成功态；5.7.7 旧 stateFailed 键已删除）');

  // ③ 徽标最小在场：图标在场、计数泡缺席（零题显示 0 会冒充已证实的零题）、
  // aria-label 改载失败说明（不虚构题目数）。
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  scopeListener();
  const badgeNode = renderComp(() => product.AskSidebarSeat(seatProps));
  const badgeButton = badgeNode.children.find((child) => child !== null && typeof child === 'object');
  assert.ok(badgeButton.children.find((child) => child?.type === 'svg') !== undefined,
    '图标本体在场（失败入口的可见面）');
  assert.equal(badgeButton.children.find((child) => child?.props?.className === 'ats-ask-count'), undefined,
    '失败档不呈现计数泡（零题≠已证实的零题）');
  const labelText = String(badgeButton.props['aria-label']);
  assert.ok(labelText.includes(product.DICTIONARIES.en['ask.refreshFailed']),
    'aria-label 载失败说明（无障碍树可知重试语义）');
  assert.ok(!labelText.includes(product.DICTIONARIES.en['ask.count'].replace('{题数}', '0')),
    'aria-label 不虚构题目数');

  // ④ 恢复：读取成功清读取失败档与它自己立的 'state' 档（applyRead 成功分支，
  // RPC-SHAPE／R-02 起两档成对）——名单仍空 ⇒ 座位回到消隐口径；题目到场 ⇒
  // 回到计数形态。快照每次现取：notify() 按浅拷贝换引用（useSyncExternalStore
  // 口径），早先捕获的引用已过期。
  const live4 = model.store.getSnapshot();
  live4.readFailed = false;
  live4.callFailed = null;
  assert.equal(renderComp(() => product.AskSidebarSeat(seatProps)), null,
    '失败档清除且名单空 ⇒ 消隐口径恢复');
  model.store.getSnapshot().items = [{ batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q', options: [], multiSelect: false, receivedAt: 0, expiresAt: 1, phase: 'open' }];
  const countNode = renderComp(() => product.AskSidebarSeat(seatProps));
  const countButton = countNode.children.find((child) => child !== null && typeof child === 'object');
  const countSpan = countButton.children.find((child) => child?.props?.className === 'ats-ask-count');
  assert.ok(countSpan !== undefined && String(countSpan.children).includes('1'),
    '读取成功后回计数形态（计数泡在场、计数＝1）');
  model.dispose();
});

// ── 徽标零计数（§4.3 与 VIS-BADGE-01 的交界）──
// items 空（读取成功）而 lostAnswers 在场 → 座位显形承载报错；徽标计数泡
// 如实显示 0、aria-label 载 ask.nonePending——零题是已证实的零题（与失败档
// 「不呈现计数泡」相区分：失败＝未知，成功＝确证零）。
test('徽标零计数（§4.3）——读取成功且零题、名单在场 ⇒ 计数泡 0＋aria=标题·nonePending（不冒充失败档）', async () => {
  fixtureScopes.clear();
  for (const id of []) fixtureScopes.add(id);
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  let snap = { status: 'ready', value: {}, user: {} };
  let scopeListener = () => {};
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const ctx = { configForms: { get: () => scope }, remote: {}, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, { state: async () => ({ ok: true, value: { serverNow: 1, items: [] } }) });
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  scopeListener();
  model.store.getSnapshot().lostAnswers = [{ batchId: 'b', questionId: 'q1', question: 'q' }];
  const badgeNode = react.render(() => product.AskSidebarSeat({ ask: model, ctx }));
  assert.ok(badgeNode !== null, '前置：名单在场 → 座位显形（报错被人看到）');
  const badgeButton = badgeNode.children.find((child) => child !== null && typeof child === 'object');
  assert.equal(String(badgeButton.props['aria-label']),
    product.DICTIONARIES.en['ask.title'] + ' · ' + product.DICTIONARIES.en['ask.nonePending'],
    '零题（读取成功）aria 载 nonePending——确证零，非失败档的 refreshFailed');
  const badgeCount = badgeButton.children.find((child) => child?.props?.className === 'ats-ask-count');
  assert.ok(badgeCount !== undefined && String(badgeCount.children).includes('0'),
    '计数泡如实显示 0（与失败档不呈现计数泡相区分）');
  model.dispose();
});

// ── 面板标题计数三态（设计 §4.3「面板标题计数的三态」）──
// 与徽标同一「不以 0 冒充确证零题」口径：确证计数（最近成功读取，ask.count）
// ／旧缓存（读取失败但有上次成功计数，ask.countStale——如实标注读取时点）
// ／未知（尚无已证实计数，ask.countUnknown）。aria-label 与可见文本各自独立
// 组装同一构造（计数词后不拼失败说明）。要防的是首读失败时标题渲染
// 「0 pending／0 题待答」（空 items 生成的 0 冒充确证零题）、以及旧缓存态不标注
// 读取时点。
test('面板标题计数三态（§4.3）——未知／旧缓存／确证与 aria 独立组装；首读失败不以 0 冒充确证零题', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const D = product.DICTIONARIES.en;
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar', uiLang: 'en' }, user: {} };
  let scopeListener = () => {};
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; }
  };
  const ctx = { configForms: { get: () => scope }, remote: {}, uiWorkspace: { openSession() {} } };
  const item = (qid) => ({
    batchId: 'b1', sessionId: 's1', questionId: qid, question: 'q', options: [],
    multiSelect: false, receivedAt: 0, expiresAt: 1, phase: 'open'
  });
  // 可控远端：state() 依次交失败／成功（2 题）／失败——同一会话内走完三态。
  let current = { ok: false };
  const model = product.createAskModel(ctx, {
    state: async () => current,
    answer: async () => ({ ok: true, value: { outcome: 'delivered' } }),
    ignore: async () => ({ ok: true, value: { outcome: 'delivered' } })
  });
  const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  await tick(); // applyConfig 的立即首查落定
  const titleOf = () => {
    const panel = react.render(() => product.AskList({ ask: model }));
    return panel.children.find((child) => child?.props?.className === 'ats-ask-title');
  };
  // ① 未知态：首读失败且无任何已证实计数——count unknown，aria 同构造、
  //    不含 0 计数词、不拼失败长句（失败说明由专行承载）。
  let title = titleOf();
  assert.ok(title !== undefined, '前置：面板标题行在场');
  assert.equal(String(title.children), `${D['ask.title']} · ${D['ask.countUnknown']}`,
    '首读失败：计数词＝ask.countUnknown（修前红＝「0 pending」冒充确证零题）');
  assert.equal(String(title.props['aria-label']), `${D['ask.title']} · ${D['ask.countUnknown']}`,
    '标题 aria-label 独立组装同一构造（未知态携带 countUnknown）');
  assert.ok(!String(title.props['aria-label']).includes(D['ask.refreshFailed']),
    '计数词后不拼失败说明（失败说明由 .ats-ask-failed 专行承载）');
  // ② 确证态：成功读取 2 题 →「2 questions pending」；确证零题同构造（0 待答是已证实的 0）。
  current = { ok: true, value: { serverNow: 5, items: [item('q1'), item('q2')], lost: [] } };
  intervals[0].fn();
  await tick();
  title = titleOf();
  assert.equal(String(title.children), `${D['ask.title']} · ${D['ask.count'].replace('{题数}', '2')}`,
    '成功读取：确证计数（最近一次成功读取的 items 数；en 复数形态 5.7.7）');
  // ③ 旧缓存态：再次失败但有上次成功计数 →「Last refresh: 2 questions pending.」，
  //    不冒充当前值（旧 countStale 键已删，语义迁至 lastRefreshCount，5.7.7）。
  current = { ok: false };
  intervals[0].fn();
  await tick();
  title = titleOf();
  assert.equal(String(title.children), `${D['ask.title']} · ${D['ask.lastRefreshCount'].replace('{题数}', '2')}`,
    '读取失败但有上次计数：ask.lastRefreshCount（如实标注读取时点；修前红＝仍渲染当前计数形态）');
  assert.equal(String(title.props['aria-label']), `${D['ask.title']} · ${D['ask.lastRefreshCount'].replace('{题数}', '2')}`,
    '旧缓存态 aria 同构造（携带 lastRefreshCount，不拼失败长句）');
  model.dispose();
});

// ── 空回执＝无有效确认（设计 §4.3「空回执的安全处理」）──
// 回执不可读（undefined／null／非对象）与明确拒绝（ok:false）分开报：不读
// result.error（失败分支若再读空回执字段会抛 TypeError、onDone 不归还、
// busy 永久占用）；onDone(false) 恰一次、题目保持可再操作、提示走
// ask.submitUnconfirmed（不把未知送达说成失败或成功）；成功清本动作族旗标。
test('空回执＝无有效确认（§4.3）——answer／ignore 回执不可读不抛 TypeError、busy 经 onDone 归还、提示在场', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const D = product.DICTIONARIES.en;
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar', uiLang: 'en' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {} };
  const ctx = { configForms: { get: () => scope }, remote: {}, uiWorkspace: { openSession() {} } };
  const item = {
    batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q?', options: [],
    multiSelect: false, receivedAt: 0, expiresAt: 1, phase: 'open'
  };
  const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  // ① answer 回执 undefined——无有效确认档。
  {
    let answerResult; // 'bad' | 'good'：先交不可读回执，再交带身份的成功回执。
    // 回声身份按服务端真实形态（§4.3：identity 含 sessionId——记录携带会话时逐项核对）。
    const model = product.createAskModel(ctx, {
      state: async () => ({ ok: true, value: { serverNow: 1, items: [item], lost: [], generation: 1, capabilities: { operations: 1, receipts: 1 } } }),
      answer: async (args) => (answerResult === 'good'
        ? { ok: true, value: { action: 'answer', generation: args.generation, operationId: args.operationId, sessionId: args.sessionId, batchId: args.batchId, questionId: args.questionId, outcome: 'delivered' } }
        : answerResult)
    });
    await tick();
    answerResult = undefined;
    const dones = [];
    model.actions.answer(item, ['a'], undefined, (ok) => { dones.push(ok); });
    await tick();
    await tick();
    assert.deepEqual(dones, [false],
      'onDone(false) 恰一次（busy 归还、题目可再操作——修前红＝读空回执字段抛 TypeError 后不归还）');
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed',
      '无有效确认档（不伪成功也不伪失败——修前红＝TypeError／无档）');
    // ASK-ACTION-FEEDBACK-01：无有效确认即刻没有任何提示行——题卡两个按钮锁定
    //（aria-disabled），满 7 秒才出「无法确认……＋正在核对结果。」。
    const findBy = (tree, test) => {
      let hit;
      (function walk(node) {
        if (hit !== undefined || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (test(node)) { hit = node; return; }
        walk(node.children);
      })(tree);
      return hit;
    };
    const noteOf = (tree) => askNoteWhere(react, tree, () => true);
    let panel = react.render(() => product.AskList({ ask: model }));
    assert.equal(noteOf(panel), undefined, '7 秒内没有提示行');
    // 等待阶段（满 296 ms、不足 7 秒）：题卡两个按钮锁定、按钮内等待环。
    model.store.getSnapshot().unconfirmedOps[0].at = Date.now() - product.ASK_WAIT_ICON_MS;
    panel = react.render(() => product.AskList({ ask: model }));
    assert.equal(noteOf(panel), undefined, '等待阶段仍没有提示行');
    const itemNode = findBy(panel, (node) => typeof node.type === 'function' && node.props?.item !== undefined);
    const cardTree = react.render(() => itemNode.type(itemNode.props));
    const submitButton = findBy(cardTree, (node) => String(node.props?.className ?? '').split(' ').includes('ats-ask-submit'));
    assert.equal(submitButton.props['aria-disabled'], 'true', '在途锁以 aria-disabled 表达');
    assert.equal(submitButton.props['aria-busy'], 'true', '等待阶段 aria-busy 在场');
    model.store.getSnapshot().unconfirmedOps[0].at = Date.now() - product.ASK_UNCONFIRMED_HINT_MS;
    panel = react.render(() => product.AskList({ ask: model }));
    const line = noteOf(panel);
    assert.ok(line !== undefined && String(line.children).includes(D['ask.submitUnconfirmed'])
      && String(line.children).includes(D['ask.checking']),
    '满 7 秒出无有效确认提示（词典键 ask.submitUnconfirmed＋ask.checking，随面板可见）');
    // 同族成功清档：后续成功回执清 submitUnconfirmed（与 'submit'/'answerRejected'
    // 同族）。成功腿带身份回声（§4.3：身份不符仍判无有效确认）。
    answerResult = 'good';
    const dones2 = [];
    model.actions.answer(item, ['a'], undefined, (ok) => { dones2.push(ok); });
    await tick();
    assert.deepEqual(dones2, [true], '成功回执照常 onDone(true)');
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', '另一笔动作成功不清本笔反馈');
    model.dispose();
  }
  // ② ignore 回执 null——同判。
  {
    const model = product.createAskModel(ctx, {
      state: async () => ({ ok: true, value: { serverNow: 1, items: [item], lost: [], generation: 1, capabilities: { operations: 1, receipts: 1 } } }),
      ignore: async () => null
    });
    await tick();
    const dones = [];
    model.actions.ignore(item, (ok) => { dones.push(ok); });
    await tick();
    await tick();
    assert.deepEqual(dones, [false], 'ignore：onDone(false) 恰一次（修前红＝result.error 上抛 TypeError）');
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', 'ignore 同判无有效确认');
    model.dispose();
  }
  // ③ 非对象回执（字符串）——同判（「回执不可读」含非对象形态）。
  {
    const model = product.createAskModel(ctx, {
      state: async () => ({ ok: true, value: { serverNow: 1, items: [item], lost: [], generation: 1, capabilities: { operations: 1, receipts: 1 } } }),
      answer: async () => 'garbage'
    });
    await tick();
    const dones = [];
    model.actions.answer(item, ['a'], undefined, (ok) => { dones.push(ok); });
    await tick();
    await tick();
    assert.deepEqual(dones, [false], '非对象回执：onDone(false) 恰一次');
    assert.equal(model.store.getSnapshot().callFailed, 'submitUnconfirmed', '非对象回执同判无有效确认');
    model.dispose();
  }
});

// ── 提问回执严格判读（RPC-SHAPE／R-02；设计 §4.3「操作回执先验结构再判事实」）──
// answer／ignore／extend 按固定次序判读：先核 RPC envelope，再核写前拒绝或成功
// 载荷（含本次操作身份），任一步不成立即未确认。未确认出口三动作一致：置旗标 →
// 通知 → 归还忙态 → 立即复查一次；账本记录保持未确认，不自动重发。传输拒绝与
// 回执处理自身的异常同归未确认；已有确定结果后回调抛错不改报未确认。读取失败
// 与动作故障分行：读取失败不改写动作故障旗标，刷新失败另出一行。服务端对照另锚
// 六个写前拒绝码只在答案未投递、期限未延长时抛出。

/** 回显身份（§4.3：动作名＋世代＋操作号＋作用范围；携带会话时逐项相符）。
 *  extra 覆盖或补充字段（outcome、extended 等）。 */
function receiptIdentity(action, p, extra = {}) {
  return {
    action, generation: p.generation, operationId: p.operationId,
    ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}),
    ...(action === 'extend' ? {} : { batchId: p.batchId, questionId: p.questionId }),
    ...extra
  };
}

/** 记录期间到达进程的未处理异常（动作链不把异常外溢给宿主）。 */
function watchUnhandledRejections() {
  const seen = [];
  const listener = (reason) => { seen.push(reason); };
  process.on('unhandledRejection', listener);
  return {
    seen,
    stop: () => { process.off('unhandledRejection', listener); }
  };
}

/** 回执判读装置：一道待答题、可写契约与已证世代（7）。`replies.<动作>` 按发送
 *  载荷返回回执（值或 Promise，用例逐次改写）——宿主 RPC 代理恒返回 Promise，
 *  装置统一以 `Promise.resolve` 包装，非 Promise 的回执值不当作同步抛错；
 *  `calls` 记各方法调用次数，`sent` 记发送载荷。`stateFails` 为真时 state 交
 *  `{ok:false}`；`holdReads`
 *  为真时 state 的回执扣在 `pendingReads`，经 `releaseRead()` 放行。`intervals`
 *  接装载时截获的轮询间隔，供 `poll()` 走一次定时器到点。`prepare(rig)` 在建模
 *  前改装置（建模即发首查，回执在调用时才读装置状态——首查即失败之类的前置
 *  须在这里设）。 */
function mountReceiptRig(product, intervals, prepare) {
  const item = {
    batchId: 'b-shape', sessionId: 's1', questionId: 'q1', question: '题目', options: [{ label: 'a' }],
    multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open'
  };
  const rig = {
    item, intervals,
    calls: { state: 0, answer: 0, ignore: 0, extend: 0, receipts: 0 },
    sent: { answer: [], ignore: [], extend: [] },
    replies: { answer: () => undefined, ignore: () => undefined, extend: () => undefined },
    stateValue: { serverNow: 10_000, items: [item], generation: 7, capabilities: { operations: 1, receipts: 1 } },
    stateFails: false, holdReads: false, pendingReads: []
  };
  if (prepare) prepare(rig);
  const remote = {
    state: () => {
      rig.calls.state += 1;
      if (rig.holdReads) return new Promise((resolve) => { rig.pendingReads.push(resolve); });
      return Promise.resolve(rig.stateFails ? { ok: false } : { ok: true, value: rig.stateValue });
    },
    receipts: () => {
      rig.calls.receipts += 1;
      return Promise.resolve({ ok: true, value: { action: 'receipts', sessionId: 's1', generation: 7, receipts: {} } });
    },
    answer: (p) => { rig.calls.answer += 1; rig.sent.answer.push(p); return Promise.resolve(rig.replies.answer(p)); },
    ignore: (p) => { rig.calls.ignore += 1; rig.sent.ignore.push(p); return Promise.resolve(rig.replies.ignore(p)); },
    extend: (p) => { rig.calls.extend += 1; rig.sent.extend.push(p); return Promise.resolve(rig.replies.extend(p)); }
  };
  let snap = { status: 'ready', value: { askTakeover: true, uiLang: 'zh' }, user: {} };
  let listener = () => {};
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { listener = fn; return () => {}; }
  };
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, remote);
  rig.model = model;
  rig.remote = remote;
  /** 等动作链与立即复查落定（回调、state 与 receipts 各占一至两个微任务）。 */
  rig.settle = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
  /** 再等一个事件循环轮次（未处理异常的通知在这一轮才发出）。 */
  rig.tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  /** 发起一次动作并等收尾；回调实参逐次记入返回数组（恰一次＝长度 1）。 */
  rig.act = async (action) => {
    const dones = [];
    const onDone = (ok) => { dones.push(ok); };
    if (action === 'answer') model.actions.answer(item, [0], undefined, onDone);
    else if (action === 'ignore') model.actions.ignore(item, onDone);
    else model.actions.extendSession('s1', onDone);
    await rig.settle();
    return dones;
  };
  /** 走一次轮询间隔（定时器到点）。题卡实例化后其倒计时 interval（同为 1000 ms）
   *  也会进 intervals——按构造期登记的模型轮询函数认（停用重开重登记的仍是它）。
   *  intervals 条目是 {fn, ms} 或裸函数；没有登记的装置不调用本方法。 */
  const entryFn = (entry) => (typeof entry === 'function' ? entry : entry?.fn);
  // 模型在构造期登记自己的轮询（此时尚未渲染，数组末尾即它）。
  const modelPoll = Array.isArray(intervals) && intervals.length > 0 ? entryFn(intervals.at(-1)) : null;
  rig.poll = async () => {
    let pollFn = null;
    if (Array.isArray(intervals)) {
      for (const entry of intervals) {
        if (entryFn(entry) === modelPoll) pollFn = entryFn(entry);
      }
      pollFn ??= entryFn(intervals.at(-1));
    }
    if (pollFn !== null && pollFn !== undefined) pollFn();
    await rig.settle();
  };
  rig.snap = () => model.store.getSnapshot();
  rig.setEnabled = (enabled) => {
    snap = { status: 'ready', value: enabled ? { askTakeover: true, uiLang: 'zh' } : {}, user: {} };
    listener();
  };
  /** 改设置表（用户层 `user` / 实时解析值层 `value`）并通知：模型经 scope 订阅重读。 */
  rig.setSettings = (layer, fields) => {
    snap = { ...snap, [layer]: { ...(snap[layer] ?? {}), ...fields } };
    listener();
  };
  /** 放行最早扣住的一次读取，回执由 result 决定。 */
  rig.releaseRead = async (result) => { rig.pendingReads.shift()(result); await rig.settle(); };
  rig.dispose = () => model.dispose();
  return rig;
}

test('RPC-SHAPE-MATRIX（R-02）：三动作回执形态逐格判未确认——回调恰一次、旗标、立即复查一次、账本保持未确认、不自动重发', async () => {
  const product = await loadClientProduct(makeMiniReact(), { setInterval: () => 0, clearInterval() {} });
  const scoped = (code) => 'async-tools/' + code;
  const rejected = (code, message, details) => ({ ok: false, error: { code, message, details } });
  // 与本次身份无关的封套形态（三动作通用）：回执为对象、ok 为布尔，ok:true 带
  // 对象 value、ok:false 带对象 error，任一不成立即未确认。
  const envelopeShapes = [
    ['undefined', () => undefined],
    ['null', () => null],
    ['字符串', () => 'garbage'],
    ['数组', () => []],
    ['空对象', () => ({})],
    ["ok:'yes'", () => ({ ok: 'yes' })],
    ['{ok:false}', () => ({ ok: false })],
    ['{ok:true}', () => ({ ok: true })],
    ['{ok:false,error:{}}', () => ({ ok: false, error: {} })],
    ['{ok:true,value:{}}', () => ({ ok: true, value: {} })]
  ];
  // 与本次身份有关的拒绝封套：id 按发送载荷构造完整回显身份。网关码、白名单码
  // 而 message 为空、无身份或缺世代，都证明不了写前拒绝。
  const rejectionShapes = (id) => [
    ['gateway/internal（带本次身份）', (p) => rejected('gateway/internal', 'gateway internal fault', id(p))],
    ['remote-access/denied', () => rejected('remote-access/denied', 'denied', { endpoint: 'answer' })],
    ...['bad-envelope', 'stale-generation', 'operation-conflict', 'operation-expired', 'operation-capacity', 'answer-rejected']
      .flatMap((code) => [
        [`${code} 而 message 为空`, (p) => rejected(scoped(code), '', id(p))],
        [`${code} 而无身份回显`, () => rejected(scoped(code), '拒绝', { reasonKey: 'ask.rejectNothing' })],
        [`${code} 而缺世代`, (p) => { const { generation, ...rest } = id(p); return rejected(scoped(code), '拒绝', rest); }]
      ]),
    // 既有 J23d 锚：stale 档回显世代等于发送世代且无 sentGeneration——按定义不成立。
    ['stale-generation 回显世代等于发送世代且无 sentGeneration', (p) => rejected(scoped('stale-generation'), '需刷新', id(p))]
  ];
  const outcomeShapes = (action) => [
    ['outcome 缺席', (p) => ({ ok: true, value: receiptIdentity(action, p) })],
    ['outcome 未知串', (p) => ({ ok: true, value: receiptIdentity(action, p, { outcome: 'future' }) })],
    ["outcome:'inflight'（服务端重放形态）", (p) => ({ ok: true, value: receiptIdentity(action, p, { outcome: 'inflight' }) })],
    ['身份不符（回显世代不是发送世代）', (p) => ({ ok: true, value: receiptIdentity(action, p, { outcome: 'delivered', generation: p.generation + 1 }) })],
    ['身份不符（回显操作号不是本次操作）', (p) => ({ ok: true, value: receiptIdentity(action, p, { outcome: 'delivered', operationId: 'op.other.1.x' }) })]
  ];
  const extendedShapes = [
    ['extended 缺席', (p) => ({ ok: true, value: receiptIdentity('extend', p) })],
    ...[['字符串', '1'], ['负数', -1], ['1.5', 1.5], ['2**53', 2 ** 53], ['NaN', NaN], ['Infinity', Infinity]]
      .map(([name, value]) => [`extended 为${name}`, (p) => ({ ok: true, value: receiptIdentity('extend', p, { extended: value }) })]),
    ['身份不符（回显世代不是发送世代）', (p) => ({ ok: true, value: receiptIdentity('extend', p, { extended: 1, generation: p.generation + 1 }) })],
    ['身份不符（回显操作号不是本次操作）', (p) => ({ ok: true, value: receiptIdentity('extend', p, { extended: 1, operationId: 'op.other.1.x' }) })]
  ];
  /** 单格断言：新模型上发一次动作——回调恰一次且为 false、旗标、state 多一次、
   *  账本记录仍未确认、动作不再被调用；extend 另点同会话一次，零请求。 */
  const assertUnconfirmed = async (action, reply, expectedFlag) => {
    const rig = mountReceiptRig(product);
    try {
      await rig.settle();
      rig.replies[action] = reply;
      const stateBefore = rig.calls.state;
      assert.deepEqual(await rig.act(action), [false], '回调恰一次且为 false');
      assert.equal(rig.snap().callFailed, expectedFlag, `旗标应为 ${expectedFlag}`);
      assert.equal(rig.calls.state, stateBefore + 1, '立即复查一次');
      const record = rig.snap().unconfirmedOps.find((entry) => entry.opId === rig.sent[action].at(-1).operationId);
      assert.ok(record !== undefined && record.state === 'unconfirmed', '账本记录仍未确认');
      assert.equal(rig.calls[action], 1, '动作调用数不加一（不自动重发）');
      if (action === 'extend') {
        assert.deepEqual(await rig.act('extend'), [false], '同会话再点：回调恰一次');
        assert.equal(rig.calls.extend, 1, '同会话再点零请求');
      }
    } finally {
      rig.dispose();
    }
  };
  // 逐格收集失败后一并断言：失败信息列出全部判错的格，而不是停在第一格。
  const reds = [];
  for (const action of ['answer', 'ignore', 'extend']) {
    const unconfirmedFlag = action === 'extend' ? 'extend' : 'submitUnconfirmed';
    const shapes = [
      ...envelopeShapes.map(([name, reply]) => [name, reply, unconfirmedFlag]),
      ...rejectionShapes((p) => receiptIdentity(action, p)).map(([name, reply]) => [name, reply, unconfirmedFlag]),
      ...(action === 'extend' ? extendedShapes : outcomeShapes(action)).map(([name, reply]) => [name, reply, unconfirmedFlag]),
      // 传输拒绝（RPC 拒绝）同为未确认；作答与不答沿用 'submit' 旗标。
      ['传输拒绝', () => Promise.reject(new Error('response lost')), action === 'extend' ? 'extend' : 'submit']
    ];
    for (const [name, reply, flag] of shapes) {
      try {
        await assertUnconfirmed(action, reply, flag);
      } catch (error) {
        reds.push(`${action}／${name}：${String(error.message).split('\n')[0]}`);
      }
    }
  }
  assert.deepEqual(reds, [], '逐格判读');
});

test('RPC-SHAPE-CONTROL（R-02 对照腿）：合法成功、白名单可证拒绝、gone 三态、failed、extended:0 照常落定，不被收紧误伤', async () => {
  fixtureScopes.add('s9');
  const product = await loadClientProduct(makeMiniReact(), { setInterval: () => 0, clearInterval() {} });
  const key = 'b-shape/q1';
  const reds = [];
  const leg = async (name, run) => {
    const rig = mountReceiptRig(product);
    try {
      await rig.settle();
      await run(rig);
    } catch (error) {
      reds.push(`${name}：${String(error.message).split('\n')[0]}`);
    } finally {
      rig.dispose();
    }
  };
  /** 最近一次发送的操作在账本里的状态。 */
  const ledgerOf = (rig, action) => rig.snap().unconfirmedOps
    .find((entry) => entry.opId === rig.sent[action].at(-1).operationId)?.state;

  // ① 合法成功：delivered／late 落 accepted，防重投约束解除，清本动作族旗标并复位来源。
  for (const action of ['answer', 'ignore']) {
    for (const outcome of ['delivered', 'late']) {
      await leg(`${action} ${outcome}`, async (rig) => {
        rig.replies[action] = (p) => ({ ok: true, value: receiptIdentity(action, p, { outcome }) });
        assert.deepEqual(await rig.act(action), [true], 'onDone(true)');
        assert.equal(rig.snap().callFailed, null, '成功清旗标');
        assert.equal(rig.snap().callFailedAction, null, '清旗标时来源一并复位');
        assert.equal(ledgerOf(rig, action), 'accepted', '账本落 accepted');
        assert.ok(!rig.snap().suppressedKeys.has(key), '防重投约束解除');
      });
    }
  }
  // ② 白名单可证拒绝：details 回显本次身份——明确拒绝档，账本落 rejected、抑制解除。
  for (const action of ['answer', 'ignore']) {
    await leg(`${action} 可证拒绝`, async (rig) => {
      rig.replies[action] = (p) => ({ ok: false, error: { code: 'async-tools/answer-rejected', message: '拒绝原因', details: receiptIdentity(action, p) } });
      assert.deepEqual(await rig.act(action), [false], 'onDone(false)');
      assert.equal(rig.snap().callFailed, 'answerRejected', '明确拒绝档');
      assert.equal(rig.snap().callFailedAction, action, '旗标记录动作来源');
      assert.equal(ledgerOf(rig, action), 'rejected', '账本落 rejected');
      assert.ok(!rig.snap().suppressedKeys.has(key), '抑制解除');
    });
  }
  // ③ stale-generation 可证（新形态：回显服务端世代≠发送世代，sentGeneration＝发送
  //    世代）——answer/ignore 落 submitStale 终局；extend 归入加时明确拒绝档
  //    （零执行，面板在会话组显示「未能增加等待时间」），账本同样落 stale。
  for (const action of ['answer', 'ignore', 'extend']) {
    await leg(`${action} stale 新形态`, async (rig) => {
      rig.replies[action] = (p) => ({ ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新', details: { action, operationId: p.operationId, sessionId: p.sessionId, generation: p.generation + 1, sentGeneration: p.generation } } });
      assert.deepEqual(await rig.act(action), [false], 'onDone(false)');
      assert.equal(rig.snap().callFailed, action === 'extend' ? 'extendRejected' : 'submitStale');
      assert.equal(ledgerOf(rig, action), 'stale', '账本落 stale');
      if (action !== 'extend') assert.ok(!rig.snap().suppressedKeys.has(key), 'stale 终局解除本题抑制');
    });
  }
  // ④ gone 三态与 failed（§4.1）：有证终局落 accepted；可证已清扫落 undelivered 并记
  //    未送达名单；两者皆无记未确认名单、账本保持未确认；failed 落 failed 并记丢失名单。
  for (const action of ['answer', 'ignore']) {
    const legs = [
      ['gone＋final', { outcome: 'gone', final: 'answered' }, 'accepted'],
      ['gone＋undelivered', { outcome: 'gone', undelivered: true }, 'undelivered'],
      ['plain gone', { outcome: 'gone' }, 'unconfirmed'],
      ['failed', { outcome: 'failed' }, 'failed']
    ];
    for (const [name, payload, ledger] of legs) {
      await leg(`${action} ${name}`, async (rig) => {
        rig.replies[action] = (p) => ({ ok: true, value: receiptIdentity(action, p, payload) });
        assert.deepEqual(await rig.act(action), [false], 'onDone(false)');
        assert.equal(rig.snap().callFailed, null, '名单与账本承载事实，不立旗标');
        assert.equal(ledgerOf(rig, action), ledger, `账本 ${ledger}`);
      });
    }
  }
  // ⑤ extend：extended 为非负安全整数即成功（0 也是成功），成功只清延长族旗标；白名单
  //    可证拒绝落 extendRejected 与 rejected 终局，来源置空。
  for (const extended of [0, 3]) {
    await leg(`extend extended:${extended}`, async (rig) => {
      // 另一会话先留一笔未确认加时（旗标 extend），验证成功只清延长族旗标。
      rig.replies.extend = (p) => (p.sessionId === 's9' ? undefined : { ok: true, value: receiptIdentity('extend', p, { extended }) });
      let other = null;
      rig.model.actions.extendSession('s9', (ok) => { other = ok; });
      await rig.settle();
      assert.equal(other, false, '前置：另一会话加时未确认');
      assert.equal(rig.snap().callFailed, 'extend', '前置：延长族旗标在场');
      assert.deepEqual(await rig.act('extend'), [true], 'onDone(true)');
      assert.equal(rig.snap().callFailed, 'extend', '另一会话的成功不清 S9 的加时提示');
      assert.equal(rig.snap().callFailedSessionId, 's9', '未确认提示仍归属 S9');
      assert.equal(ledgerOf(rig, 'extend'), 'accepted', '账本落 accepted');
      assert.equal(rig.snap().accessFailures.some((entry) => entry.noWaiting === true), extended === 0,
        '仅零批加时显示没有适用批次');
    });
  }
  await leg('extend 可证拒绝', async (rig) => {
    rig.replies.extend = (p) => ({ ok: false, error: { code: 'async-tools/operation-capacity', message: '账本已满', details: receiptIdentity('extend', p) } });
    assert.deepEqual(await rig.act('extend'), [false], 'onDone(false)');
    assert.equal(rig.snap().callFailed, 'extendRejected', '明确拒绝档');
    assert.equal(rig.snap().callFailedAction, null, '加时旗标来源置空');
    assert.equal(ledgerOf(rig, 'extend'), 'rejected', '账本落 rejected');
  });
  assert.deepEqual(reds, [], '对照腿');
});

test('RPC-SHAPE-EXIT（R-02）：回调抛错不重复；回执取值抛错一次收尾；终局已落账后回调抛错不改报未确认；复查替身缺方法或同步抛错就地承接', async () => {
  const product = await loadClientProduct(makeMiniReact(), { setInterval: () => 0, clearInterval() {} });
  /** 发起动作；回调每次被调都记账并抛错（验证回调恰一次且异常不外溢）。 */
  const actThrowing = async (rig, action) => {
    const calls = [];
    const onDone = (ok) => { calls.push(ok); throw new Error('回调抛错'); };
    if (action === 'answer') rig.model.actions.answer(rig.item, [0], undefined, onDone);
    else if (action === 'ignore') rig.model.actions.ignore(rig.item, onDone);
    else rig.model.actions.extendSession('s1', onDone);
    await rig.settle();
    await rig.tick();
    return calls;
  };
  const successOf = (action) => (p) => ({ ok: true, value: receiptIdentity(action, p, action === 'extend' ? { extended: 1 } : { outcome: 'delivered' }) });
  const reds = [];
  const leg = async (name, run) => {
    const rig = mountReceiptRig(product);
    const unhandled = watchUnhandledRejections();
    try {
      await rig.settle();
      await run(rig, unhandled);
    } catch (error) {
      reds.push(`${name}：${String(error.message).split('\n')[0]}`);
    } finally {
      unhandled.stop();
      rig.dispose();
    }
  };

  // ① 回调抛错不重复：成功已落账（accepted）后 onDone 抛错——不改报未确认，旗标
  //    与账本终局不变。
  for (const action of ['answer', 'ignore', 'extend']) {
    await leg(`① ${action} 成功后回调抛错`, async (rig, unhandled) => {
      rig.replies[action] = successOf(action);
      assert.deepEqual(await actThrowing(rig, action), [true], '回调恰一次');
      assert.equal(rig.snap().callFailed, null, '不改报未确认');
      assert.equal(rig.snap().unconfirmedOps[0].state, 'accepted', '账本终局不变');
      assert.deepEqual(unhandled.seen, [], '无未处理异常');
    });
  }
  // ② 可证拒绝已落账（rejected）后回调抛错：旗标保持 answerRejected。
  for (const action of ['answer', 'ignore']) {
    await leg(`② ${action} 可证拒绝后回调抛错`, async (rig, unhandled) => {
      rig.replies[action] = (p) => ({ ok: false, error: { code: 'async-tools/answer-rejected', message: '拒绝', details: receiptIdentity(action, p) } });
      assert.deepEqual(await actThrowing(rig, action), [false], '回调恰一次');
      assert.equal(rig.snap().callFailed, 'answerRejected', '不改报未确认');
      assert.equal(rig.snap().unconfirmedOps[0].state, 'rejected', '账本终局不变');
      assert.deepEqual(unhandled.seen, [], '无未处理异常');
    });
  }
  // ③ 回执处理自身异常（名单记录后的通知抛错）：已有确定结果（failed）——经末端
  //    处理归还忙态一次，旗标与账本不变。
  await leg('③ 名单记录后的通知抛错', async (rig, unhandled) => {
    // 订阅方只在「名单已记入」后的那次通知上抛错一次，此后不再抛：异常落在终局
    // 落账与名单记录之后、回调归还之前；后续轮询的通知不抛，未处理异常须为零。
    let throwOnce = true;
    rig.model.store.subscribe(() => {
      if (!throwOnce || rig.snap().lostAnswers.length === 0) return;
      throwOnce = false;
      throw new Error('订阅方抛错');
    });
    rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'failed' }) });
    assert.deepEqual(await rig.act('answer'), [false], '回调恰一次归还忙态');
    await rig.tick();
    assert.equal(rig.snap().callFailed, null, '已有确定结果，不改报未确认');
    assert.equal(rig.snap().unconfirmedOps[0].state, 'failed', '账本终局不变');
    assert.equal(rig.snap().lostAnswers.length, 1, '名单已记入');
    assert.deepEqual(unhandled.seen, [], '无未处理异常');
  });
  // ④ 回执取值抛错一次收尾：value 的读取抛错——未确认出口一次（旗标、账本保持
  //    未确认、回调一次、立即复查一次）。
  for (const action of ['answer', 'ignore', 'extend']) {
    await leg(`④ ${action} 回执取值抛错`, async (rig, unhandled) => {
      rig.replies[action] = () => {
        const receipt = { ok: true };
        Object.defineProperty(receipt, 'value', { get() { throw new Error('value 取值抛错'); } });
        return receipt;
      };
      const stateBefore = rig.calls.state;
      assert.deepEqual(await rig.act(action), [false], '回调恰一次');
      await rig.tick();
      assert.equal(rig.snap().callFailed, action === 'extend' ? 'extend' : 'submitUnconfirmed', '未确认档');
      assert.equal(rig.calls.state, stateBefore + 1, '未确认出口立即复查一次');
      assert.equal(rig.snap().unconfirmedOps[0].state, 'unconfirmed', '账本保持未确认');
      assert.deepEqual(unhandled.seen, [], '无未处理异常');
    });
  }
  // ⑤ 替身没有 state 方法：未确认出口里的 poll() 直接返回——不抛错、旗标不变；
  //    订阅方只收到入账与置旗标两次通知（末端异常处理不重走出口）。
  await leg('⑤ 替身无 state 方法', async (rig, unhandled) => {
    let notified = 0;
    rig.model.store.subscribe(() => { notified += 1; });
    delete rig.remote.state;
    assert.deepEqual(await rig.act('answer'), [false], '回调恰一次');
    await rig.tick();
    assert.equal(rig.snap().callFailed, 'submitUnconfirmed', '旗标不变');
    assert.equal(notified, 2, '入账一次、置旗标一次——末端异常处理不重走出口');
    assert.deepEqual(unhandled.seen, [], '无未处理异常');
  });
  // ⑥ state 替身同步抛错：读取抛错按本次读取失败处理（读取失败档），动作故障旗标
  //    不被改写，忙态归还一次。
  for (const [action, reply, flag] of [
    ['answer', () => Promise.reject(new Error('response lost')), 'submit'],
    ['ignore', () => undefined, 'submitUnconfirmed'],
    ['extend', () => null, 'extend']
  ]) {
    await leg(`⑥ ${action} state 同步抛错`, async (rig, unhandled) => {
      rig.remote.state = () => { throw new Error('state 同步抛错'); };
      rig.replies[action] = reply;
      assert.deepEqual(await rig.act(action), [false], '回调恰一次归还忙态');
      await rig.tick();
      assert.equal(rig.snap().callFailed, flag, '动作故障旗标不被改写');
      assert.equal(rig.snap().readFailed, true, '读取抛错按读取失败处理');
      assert.deepEqual(unhandled.seen, [], '无未处理异常');
    });
  }
  // ⑦ 回执重查替身同步抛错：只放弃这一次重查——旗标与读取失败档都不变，状态读取
  //    照常发出。
  for (const action of ['answer', 'ignore', 'extend']) {
    await leg(`⑦ ${action} 回执重查同步抛错`, async (rig, unhandled) => {
      let attempts = 0;
      rig.remote.receipts = () => { attempts += 1; throw new Error('receipts 同步抛错'); };
      const stateBefore = rig.calls.state;
      assert.deepEqual(await rig.act(action), [false], '回调恰一次');
      await rig.tick();
      assert.equal(rig.snap().callFailed, action === 'extend' ? 'extend' : 'submitUnconfirmed', '旗标不变');
      assert.equal(rig.snap().readFailed, false, '重查抛错不算读取失败');
      assert.equal(rig.calls.state, stateBefore + 1, '状态读取照常发出');
      assert.equal(attempts, 1, '重查尝试了一次');
      assert.deepEqual(unhandled.seen, [], '无未处理异常');
    });
  }
  assert.deepEqual(reds, [], '出口与异常处理');
});

test('RPC-SHAPE-READFAIL（R-02）：读取失败与动作故障分行——未确认后复查失败两行同在；读取失败不覆盖动作故障；旗标为空才另置 state；停用重开不残留', async () => {
  const intervals = [];
  const react = makeMiniReact();
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {}
  });
  const zh = product.DICTIONARIES.zh;
  const refreshLine = zh['ask.refreshFailed'] + ' ' + zh['ask.autoRetry'];
  // ASK-ACTION-FEEDBACK-01：未确认行满 7 秒才出，附句为「正在核对结果。」。
  const answerUnconfirmedLine = zh['ask.submitUnconfirmed'] + ' ' + zh['ask.checking'];
  const panelChildren = (rig) => react.render(() => product.AskList({ ask: rig.model })).children;
  // 面板里全部结果/错误行（读取失败行在面板顶，动作结果行在会话组/题卡下），按
  // 树序；题级行在题卡内，题卡逐张实例化后计入。
  const failedLines = (rig) => {
    const tree = react.render(() => product.AskList({ ask: rig.model }));
    const out = [];
    const cards = [];
    const walk = (node) => {
      if (node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node.props?.['data-note-kind'] !== undefined
        || String(node.props?.className ?? '').split(' ').includes('ats-ask-failed')) {
        out.push(String(node.children[0]).trim());
        return;
      }
      if (typeof node.type === 'function' && node.props?.item !== undefined && node.props?.ask !== undefined) {
        cards.push(node);
        return;
      }
      walk(node.children);
    };
    walk(tree);
    for (const card of cards) walk(react.render(() => card.type(card.props)));
    return out;
  };
  const titleText = (rig) => String(panelChildren(rig).find((node) => node?.props?.className === 'ats-ask-title').children);
  const badge = (rig) => {
    const button = react.render(() => product.AskSidebarSeat({ ask: rig.model })).children
      .find((child) => child !== null && typeof child === 'object');
    return {
      aria: String(button.props['aria-label']),
      count: button.children.find((child) => child?.props?.className === 'ats-ask-count')
    };
  };
  /** 标题计数词与徽标都按读取失败显示：上次刷新计数（或未知）、无计数泡、名称载刷新失败句。 */
  const expectReadFailedChrome = (rig, { unknown = false } = {}) => {
    const countWord = unknown ? zh['ask.countUnknown'] : zh['ask.lastRefreshCountOne'].replace('{题数}', '1');
    assert.equal(titleText(rig), zh['ask.title'] + ' · ' + countWord, '标题计数词按读取失败显示');
    const mark = badge(rig);
    assert.equal(mark.count, undefined, '徽标不出计数泡');
    assert.ok(mark.aria.includes(zh['ask.refreshFailed']), '徽标可访问名称为刷新失败句');
  };
  const expectLiveChrome = (rig) => {
    assert.equal(titleText(rig), zh['ask.title'] + ' · ' + zh['ask.countOne'].replace('{题数}', '1'), '标题恢复实时计数');
    const mark = badge(rig);
    assert.ok(mark.count !== undefined && String(mark.count.children) === '1', '徽标计数泡恢复');
  };

  // ① 未确认后立即复查失败：未确认行与刷新失败行同在；此后动作成功清除未确认
  //    旗标（随后的复查读取失败、旗标为空 ⇒ 另置 'state'——仍只出刷新失败行），
  //    刷新失败行仍在，标题与徽标仍按读取失败；下一次读取成功只清刷新失败行，
  //    读取成功不清未确认故障。
  {
    const rig = mountReceiptRig(product, intervals);
    try {
      await rig.settle();
      rig.stateFails = true;
      rig.replies.answer = () => Promise.reject(new Error('response lost'));
      assert.deepEqual(await rig.act('answer'), [false]);
      assert.equal(rig.snap().callFailed, 'submit', '读取失败不覆盖动作故障旗标');
      assert.equal(rig.snap().readFailed, true, '读取失败档在场');
      assert.deepEqual(failedLines(rig), [refreshLine], '7 秒内只有刷新失败行（未确认尚无提示行）');
      rig.snap().unconfirmedOps[0].at = Date.now() - product.ASK_UNCONFIRMED_HINT_MS;
      assert.deepEqual(failedLines(rig), [refreshLine, answerUnconfirmedLine], '刷新失败行在面板顶、未确认行在题卡下，各一行');
      expectReadFailedChrome(rig);
      rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
      // 第一笔未决期间题卡已锁定（ASK-ACTION-FEEDBACK-01：按钮 aria-disabled、处理
      // 函数复查拒绝，见 AF-06）；这里绕过题卡直接调模型动作：第二笔照发并成功，
      // 同题只留最新一行「回答已提交。」（同一题新的结果替换旧行）；未确认的
      // 旗标与记录不动。
      assert.deepEqual(await rig.act('answer'), [true]);
      assert.equal(rig.snap().callFailed, 'submit', '另一笔成功不清未确认旗标');
      assert.deepEqual(failedLines(rig), [refreshLine, zh['ask.submitted']], '同题只留最新一行「回答已提交。」');
      expectReadFailedChrome(rig);
      rig.replies.answer = () => undefined;
      assert.deepEqual(await rig.act('answer'), [false]);
      assert.equal(failedLines(rig).filter((line) => line === refreshLine).length, 1, '刷新失败只出一次');
      rig.stateFails = false;
      assert.deepEqual(await rig.act('answer'), [false]);
      assert.equal(rig.snap().readFailed, false, '读取成功清读取失败档');
      assert.equal(rig.snap().callFailed, 'submitUnconfirmed', '读取成功不清未确认故障');
      assert.deepEqual(failedLines(rig), [zh['ask.submitted']], '刷新失败行退场；新的在途操作 7 秒内没有行');
      expectLiveChrome(rig);
    } finally {
      rig.dispose();
    }
  }
  // ② 动作故障在册时读取失败：动作故障行与刷新失败行同在，标题显示上次刷新计数、
  //    徽标不出计数泡；下一次读取成功后恢复实时计数，动作故障行仍在。
  {
    const rig = mountReceiptRig(product, intervals);
    try {
      await rig.settle();
      rig.replies.ignore = (p) => ({ ok: false, error: { code: 'async-tools/answer-rejected', message: '拒绝原因', details: receiptIdentity('ignore', p) } });
      assert.deepEqual(await rig.act('ignore'), [false]);
      assert.equal(rig.snap().callFailed, 'answerRejected', '前置：动作故障在册');
      rig.stateFails = true;
      await rig.poll();
      assert.equal(rig.snap().callFailed, 'answerRejected', '读取失败不覆盖动作故障');
      assert.deepEqual(failedLines(rig), [refreshLine, zh['ask.notSkipped'] + ' 拒绝原因'], '刷新失败行在面板顶、动作故障行在题卡下');
      expectReadFailedChrome(rig);
      rig.stateFails = false;
      await rig.poll();
      assert.deepEqual(failedLines(rig), [zh['ask.notSkipped'] + ' 拒绝原因'], '动作故障行仍在，刷新失败行退场');
      expectLiveChrome(rig);
    } finally {
      rig.dispose();
    }
  }
  // ③ 旗标为空时读取失败：另置 state，刷新失败句只出一行；原为 state 时保持；
  //    读取成功后清档。
  {
    const rig = mountReceiptRig(product, intervals, (r) => { r.stateFails = true; });
    try {
      await rig.settle();
      assert.equal(rig.snap().callFailed, 'state', '旗标为空时读取失败另置 state');
      assert.equal(rig.snap().readFailed, true);
      assert.deepEqual(failedLines(rig), [refreshLine], '刷新失败句只出一行');
      expectReadFailedChrome(rig, { unknown: true });
      await rig.poll();
      assert.equal(rig.snap().callFailed, 'state', '原为 state 时保持');
      assert.deepEqual(failedLines(rig), [refreshLine], '仍只出一行');
      rig.stateFails = false;
      await rig.poll();
      assert.equal(rig.snap().callFailed, null, '读取成功清 state');
      assert.equal(rig.snap().readFailed, false);
      assert.deepEqual(failedLines(rig), [], '刷新失败行退场');
      expectLiveChrome(rig);
    } finally {
      rig.dispose();
    }
  }
  // ④ 停用后重开：读取失败档不残留，标题从首查口径重新取值。重开后首查返回前，
  //    旗标仍是 state 而读取失败档为假——标题、徽标与刷新失败行按同一条件判读，
  //    面板恰有一行刷新失败句。
  {
    const rig = mountReceiptRig(product, intervals, (r) => { r.stateFails = true; });
    try {
      await rig.settle();
      assert.equal(rig.snap().callFailed, 'state', '前置：读取失败档立起');
      rig.setEnabled(false);
      assert.equal(rig.snap().readFailed, false, '停用复位读取失败档');
      assert.equal(rig.snap().lastConfirmedCount, null, '停用复位已证实计数');
      assert.equal(rig.snap().callFailed, 'state', '停用不复位 callFailed（既有行为）');
      rig.holdReads = true;
      rig.setEnabled(true);
      assert.equal(rig.pendingReads.length, 1, '重开即首查（在途）');
      assert.equal(rig.snap().readFailed, false, '首查返回前读取失败档为假');
      assert.deepEqual(failedLines(rig), [refreshLine], '窗口内刷新失败句恰一行');
      expectReadFailedChrome(rig, { unknown: true });
      rig.stateFails = false;
      rig.holdReads = false;
      await rig.releaseRead({ ok: true, value: rig.stateValue });
      assert.equal(rig.snap().callFailed, null, '首查成功清 state');
      assert.equal(rig.snap().readFailed, false, '读取失败档不残留');
      assert.deepEqual(failedLines(rig), [], '刷新失败行退场');
      expectLiveChrome(rig);
    } finally {
      rig.dispose();
    }
  }
});

// askHasFace 的读取失败分支（state.readFailed === true）单独隔离：RPC-SHAPE-READFAIL
// 各腿的显形都另有来源——在场题目，或旗标为 'state'——删去该分支仍会通过。本腿把
// 其余来源逐项排空：题目离场（确证零题）、账本记录已落终局、旗标停在动作故障
// （读取失败不改写它，也不另置 'state'），徽标显形只由读取失败档维持。
test('RPC-SHAPE-READFAIL-NOITEMS（R-02）：动作故障在册、题目离场且零题时读取失败——徽标仍显形且无计数泡', async () => {
  // 本用例不依赖前序用例的残留名单：题离场后 items 为空，装置只能按会话
  // 名册产出 scopes（真实服务端 state() 同口径），否则会被当作会话退役而清旗标。
  fixtureScopes.clear();
  fixtureScopes.add('s1');
  const intervals = [];
  const react = makeMiniReact();
  const product = await loadClientProduct(react, {
    setInterval: (fn) => { intervals.push({ fn }); return intervals.length; },
    clearInterval: () => {}
  });
  const zh = product.DICTIONARIES.zh;
  /** 侧栏座位树与徽标按钮（读法同 RPC-SHAPE-READFAIL 的 badge）；座位不显形时
   *  AskSidebarSeat 返回 null，button 为 undefined。 */
  const seatOf = (rig) => {
    const seat = react.render(() => product.AskSidebarSeat({ ask: rig.model }));
    const button = seat === null ? undefined
      : seat.children.find((child) => child !== null && typeof child === 'object');
    return { seat, button };
  };
  const rig = mountReceiptRig(product, intervals);
  try {
    await rig.settle();
    // ① 不答回可证拒绝：动作故障旗标在册，该操作在账本落 rejected 终局（不维持显形）。
    rig.replies.ignore = (p) => ({ ok: false, error: { code: 'async-tools/answer-rejected', message: '拒绝原因', details: receiptIdentity('ignore', p) } });
    assert.deepEqual(await rig.act('ignore'), [false], '回调 [false]');
    assert.equal(rig.snap().callFailed, 'answerRejected', '动作故障旗标在册');
    assert.equal(rig.snap().unconfirmedOps
      .find((entry) => entry.opId === rig.sent.ignore.at(-1).operationId)?.state, 'rejected', '该记录账本落 rejected');
    // ② 题目离场：读取成功，确证零题。
    rig.stateValue.items = [];
    await rig.poll();
    assert.equal(rig.snap().lastConfirmedCount, 0, '确证零题');
    // ③ 读取失败：显形只由读取失败档维持。
    rig.stateFails = true;
    await rig.poll();
    assert.equal(rig.snap().readFailed, true, '读取失败档在场');
    assert.equal(rig.snap().callFailed, 'answerRejected', '读取失败不改写动作故障旗标');
    const failed = seatOf(rig);
    assert.notEqual(failed.seat, null, '徽标仍显形');
    assert.equal(failed.button.children.find((child) => child?.props?.className === 'ats-ask-count'), undefined,
      '按钮内无计数泡');
    assert.equal(String(failed.button.props['aria-label']), zh['ask.title'] + ' · ' + zh['ask.refreshFailed'],
      '可访问名称为标题·刷新失败句');
    // ④ 读取恢复：只清读取失败档。
    rig.stateFails = false;
    await rig.poll();
    assert.equal(rig.snap().readFailed, false, '读取成功清读取失败档');
    assert.equal(rig.snap().callFailed, 'answerRejected', '旗标不变');
  } finally {
    rig.dispose();
  }
});

test('RPC-SHAPE-SOURCE（R-02）：动作来源选键——作答与不答各有未确认句与拒绝句，互不含他类文案；加时写旗标时来源置空', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
  const zh = product.DICTIONARIES.zh;
  /** 面板里第一条结果行的文案（题级行在题卡内，题卡实例化后计入；没有时为
   *  undefined）。ASK-ACTION-FEEDBACK-01：动作结果行由结果行派生，面板顶没有
   *  专行。 */
  const firstLine = (rig) => askFirstNoteText(react, react.render(() => product.AskList({ ask: rig.model })));
  /** 把该装置的首条在途记录回拨到 7 秒前（提示行按 7 秒出）。 */
  const age = (rig) => { rig.snap().unconfirmedOps[0].at = Date.now() - product.ASK_UNCONFIRMED_HINT_MS; };
  const reds = [];
  const leg = async (name, run) => {
    const rig = mountReceiptRig(product);
    try {
      await rig.settle();
      await run(rig);
    } catch (error) {
      reds.push(`${name}：${String(error.message).split('\n')[0]}`);
    } finally {
      rig.dispose();
    }
  };
  const unconfirmedLine = {
    answer: zh['ask.submitUnconfirmed'] + ' ' + zh['ask.checking'],
    ignore: zh['ask.skipUnconfirmed'] + ' ' + zh['ask.checking']
  };
  const rejectedLead = { answer: zh['ask.notSubmitted'], ignore: zh['ask.notSkipped'] };

  // ① 未确认档（'submit' 与 'submitUnconfirmed'）按来源选键，不含他类文案；7 秒内
  //    没有提示行。
  for (const action of ['answer', 'ignore']) {
    const other = action === 'answer' ? 'ignore' : 'answer';
    for (const [name, reply, flag] of [
      ['传输拒绝（submit）', () => Promise.reject(new Error('response lost')), 'submit'],
      ['回执不可读（submitUnconfirmed）', () => undefined, 'submitUnconfirmed']
    ]) {
      await leg(`① ${action} ${name}`, async (rig) => {
        rig.replies[action] = reply;
        assert.deepEqual(await rig.act(action), [false]);
        assert.equal(rig.snap().callFailed, flag);
        assert.equal(rig.snap().callFailedAction, action, '旗标记录动作来源');
        assert.equal(firstLine(rig), undefined, '7 秒内没有提示行');
        age(rig);
        assert.equal(firstLine(rig), unconfirmedLine[action], '本动作的未确认句（附「正在核对结果。」）');
        for (const foreign of [unconfirmedLine[other], rejectedLead.answer, rejectedLead.ignore]) {
          assert.ok(!(firstLine(rig) ?? '').includes(foreign), `不含他类文案：${foreign}`);
        }
      });
    }
  }
  // ② 明确拒绝档按来源选键；原因句仍附于首句之后（未知键保留原串，已知键换客户端键）。
  for (const action of ['answer', 'ignore']) {
    await leg(`② ${action} 明确拒绝（原串）`, async (rig) => {
      rig.replies[action] = (p) => ({ ok: false, error: { code: 'async-tools/answer-rejected', message: '拒绝原因', details: receiptIdentity(action, p) } });
      assert.deepEqual(await rig.act(action), [false]);
      assert.equal(rig.snap().callFailed, 'answerRejected');
      assert.equal(rig.snap().callFailedAction, action, '旗标记录动作来源');
      assert.equal(firstLine(rig), rejectedLead[action] + ' 拒绝原因', '本动作的拒绝句＋原因');
    });
    await leg(`② ${action} 明确拒绝（已知原因键）`, async (rig) => {
      rig.replies[action] = (p) => ({ ok: false, error: { code: 'async-tools/answer-rejected', message: '拒绝原因', details: receiptIdentity(action, p, { reasonKey: 'ask.rejectNothing' }) } });
      assert.deepEqual(await rig.act(action), [false]);
      assert.equal(firstLine(rig), rejectedLead[action] + ' ' + zh['ask.rejectNothing'], '原因句附于本动作的拒绝句之后');
    });
  }
  // ③ 入口拒绝（未发送）：账本满且全未决时的 submitRefused 同样按来源选键。
  for (const action of ['answer', 'ignore']) {
    await leg(`③ ${action} 容量拒新`, async (rig) => {
      const other = action === 'answer' ? 'ignore' : 'answer';
      rig.replies[other] = () => undefined;
      for (let i = 0; i < 64; i += 1) await rig.act(other);
      assert.equal(rig.snap().unconfirmedOps.length, 64, '前置：账本 64 条全未决');
      assert.deepEqual(await rig.act(action), [false]);
      assert.equal(rig.calls[action], 0, '容量满：不发请求');
      assert.equal(rig.snap().callFailed, 'submitRefused');
      assert.equal(rig.snap().callFailedAction, action, '旗标记录动作来源');
      // ASK-ACTION-FEEDBACK-01：容量拒新只出「回答未提交。」族单独一句。
      assert.equal(firstLine(rig), rejectedLead[action], '容量拒新：本动作的未提交句（不拼接说明）');
    });
  }
  // ④ 加时不是作答或不答：加时每次写旗标都把来源置空；加时结果不在面板顶
  //    出现——未确认在宽限内不出行，明确拒绝在所属会话组显示（需求 §4.3）。
  await leg('④ 加时旗标来源置空', async (rig) => {
    // 本腿经 extendSession 对 s9 断言服务端可证 stale 拒绝；名册自带 s9，
    // 不依赖前序用例在 fixtureScopes 里的残留。
    fixtureScopes.add('s9');
    /** 面板级全部结果行文案（会话组内的结果行与顶部行都算；题卡内的行不计）。 */
      const failureTexts = (aRig) => {
        const out = [];
        const walk = (node) => {
          if (node === null || node === undefined || typeof node !== 'object') return;
          if (Array.isArray(node)) { node.forEach(walk); return; }
          if (node.props?.['data-note-kind'] !== undefined
            || String(node.props?.className ?? '').split(' ').includes('ats-ask-failed')) {
            out.push(String(node.children[0]).trim());
            return;
          }
          walk(node.children);
        };
        walk(react.render(() => product.AskList({ ask: aRig.model })));
        return out;
      };
    /** 面板顶的失败行（读取失败／横幅）文案；没有时为 undefined。 */
    const topFailureText = (aRig) => {
      const node = react.render(() => product.AskList({ ask: aRig.model })).children
        .find((child) => child?.props?.className === 'ats-ask-failed');
      return node === undefined ? undefined : String(node.children[0]).trim();
    };
    /** 题卡内的核对中行文案（题级行渲染在题卡内）；没有时为 undefined。 */
    const checkingText = (aRig) => askNoteTextWhere(
      react,
      react.render(() => product.AskList({ ask: aRig.model })),
      (rowKey) => rowKey.endsWith('-checking')
    );
    rig.replies.ignore = () => undefined;
    await rig.act('ignore');
    assert.equal(rig.snap().callFailedAction, 'ignore', '前置：不答未确认在册');
    age(rig);
    const extendUnconfirmedText = zh['ask.extendUnconfirmed'] + ' ' + zh['ask.checking'];
    rig.replies.extend = () => undefined;
    assert.deepEqual(await rig.act('extend'), [false]);
    assert.equal(rig.snap().callFailed, 'extend');
    assert.equal(rig.snap().callFailedAction, null, '加时写旗标来源置空');
    assert.equal(checkingText(rig), unconfirmedLine.ignore, '加时未确认 7 秒内不出行，既有不答提示行保留');
    assert.ok(!failureTexts(rig).some((text) => text.includes(extendUnconfirmedText)),
      '未满 7 秒不出现加时未确认行');
    rig.replies.extend = (p) => ({ ok: false, error: { code: 'async-tools/stale-generation', message: '需刷新', details: { action: 'extend', operationId: p.operationId, sessionId: p.sessionId, generation: p.generation + 1, sentGeneration: p.generation } } });
    let other = null;
    rig.model.actions.extendSession('s9', (ok) => { other = ok; });
    await rig.settle();
    assert.equal(other, false);
    assert.equal(rig.snap().callFailed, 'extendRejected', '加时的可证 stale 拒绝 → 加时明确拒绝档');
    assert.equal(rig.snap().callFailedAction, null, '加时写旗标来源置空');
    assert.equal(checkingText(rig), unconfirmedLine.ignore, '加时拒绝不改既有不答提示行');
    assert.equal(topFailureText(rig), undefined, '加时拒绝不在面板顶出行');
    assert.ok(failureTexts(rig).some((text) =>
      text.includes(zh['ask.extendDenied'] + ' ' + zh['ask.extendDeniedHint'])),
    '加时明确拒绝在所属会话组显示「未能增加等待时间」＋刷新后核对');
  });
  // ⑤ 来源只随旗标成对改写：加时入口未写任何旗标就返回时，在场的作答或不答
  //    故障行保持原文。
  await leg('⑤ 加时入口未写旗标', async (rig) => {
    rig.replies.ignore = () => undefined;
    await rig.act('ignore');
    age(rig);
    assert.equal(firstLine(rig), unconfirmedLine.ignore, '前置：不答未确认行在场');
    rig.setEnabled(false);
    rig.holdReads = true;
    rig.setEnabled(true);
    let blocked = null;
    rig.model.actions.extendSession('s1', (ok) => { blocked = ok; });
    assert.equal(blocked, false, '写契约未就绪：加时未发送');
    assert.equal(rig.snap().callFailed, 'submitUnconfirmed', '加时入口未写旗标');
    assert.equal(rig.snap().callFailedAction, 'ignore', '旗标来源未被加时改写');
    // ASK-ACTION-FEEDBACK-01（设计 §3.3）：停用接管时题级记录、历史集与它们的
    // 反馈一并清账——重开后没有旧行，也没有没有行说明的锁。
    assert.equal(rig.snap().unconfirmedOps.length, 0, '停用接管清题级记录');
    assert.equal(firstLine(rig), undefined, '重开后旧的不答提示行不残留');
  });
  // ⑥ 旗标口径（对照锚，相邻缺口修复时反转）：作答成功不清整个提交族的故障旗标，
  //    旗标仍记不答来源；显示上同一题只留最新一行（ASK-ACTION-FEEDBACK-01 设计
  //    §3.5：新的结果替换旧行）——「回答已提交。」替换此前的不答提示行。
  await leg('⑥ 作答成功替换同题不答提示行、旗标来源不变', async (rig) => {
    rig.replies.ignore = () => undefined;
    await rig.act('ignore');
    assert.equal(rig.snap().callFailedAction, 'ignore', '前置：不答未确认在册');
    age(rig);
    rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    assert.deepEqual(await rig.act('answer'), [true]);
    assert.equal(rig.snap().callFailed, 'submitUnconfirmed');
    assert.equal(rig.snap().callFailedAction, 'ignore');
    assert.equal(firstLine(rig), zh['ask.submitted'], '同题只留最新一行「回答已提交。」');
  });
  assert.deepEqual(reds, [], '动作来源与选键');
});

test('RPC-SHAPE-EXTEND（R-02）：extend 得 undefined／null——旗标 extend、不落终局、同会话「增加等待时间」按钮锁定（aria-disabled）且 7 秒后组内恰一行', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, { setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval() {} });
  const zh = product.DICTIONARIES.zh;
  for (const [name, reply] of [['undefined', () => undefined], ['null', () => null]]) {
    const rig = mountReceiptRig(product, intervals);
    try {
      // 面板另放一道他会话（s2）的题：按钮锁定按会话判，不牵连他会话。
      const other = { ...rig.item, sessionId: 's2', batchId: 'b-other', questionId: 'q2', question: '他会话的题' };
      rig.stateValue.items = [rig.item, other];
      await rig.settle();
      const renderPanel = () => react.render(() => product.AskList({ ask: rig.model }));
      /** 各会话组头的「增加等待时间」按钮（分组按会话在题目列表里首次出现的次序：s1 在前）。 */
      const extendButtons = () => renderPanel().children
        .filter((node) => node?.props?.className === 'ats-ask-group')
        .map((group) => group.children.find((child) => child?.props?.className === 'ats-ask-grouphead'))
        .map((head) => head.children.find((child) => child?.props?.className === 'ats-ask-extend'));
      /** 面板顶的失败行（读取失败/横幅；动作结果行不在面板顶）。 */
      const topFailure = () => renderPanel().children
        .find((child) => child?.props?.className === 'ats-ask-failed');
      /** 会话组内的加时结果行（ASK-ACTION-FEEDBACK-01：结果行派生的 .ats-ask-note；类别为
       *  明确拒绝／零批次，满 7 秒的在途提示行类别为 checking）。 */
      const noticeNodes = () => {
        const out = [];
        const walk = (node) => {
          if (node === null || node === undefined || typeof node !== 'object') return;
          if (Array.isArray(node)) { node.forEach(walk); return; }
          if (String(node.props?.className ?? '').split(' ').includes('ats-ask-note')
            && ['checking', 'extendDenied', 'extendNoWaiting'].includes(String(node.props?.['data-note-kind']))) out.push(node);
          walk(node.children);
        };
        walk(renderPanel());
        return out;
      };
      const locks = () => extendButtons().map((button) => button.props['aria-disabled'] ?? false);
      assert.deepEqual(locks(), [false, false], `${name}：前置——两会话的加时按钮可用`);
      rig.replies.extend = reply;
      assert.deepEqual(await rig.act('extend'), [false], `${name}：回调恰一次且为 false`);
      assert.equal(rig.snap().callFailed, 'extend', `${name}：旗标 extend`);
      assert.equal(rig.snap().unconfirmedOps[0].state, 'unconfirmed', `${name}：不落终局`);
      assert.deepEqual(locks(), ['true', false], `${name}：同会话按钮锁定，他会话不受牵连`);
      assert.ok(extendButtons().every((button) => button.props.disabled === false),
        `${name}：在途锁不用原生 disabled（标签仍是动作名称）`);
      // 正常等待期间：面板顶无加时行、组内也无提示（按钮内有等待环）。
      rig.snap().unconfirmedOps[0].at = Date.now() - product.ASK_WAIT_ICON_MS;
      assert.equal(extendButtons()[0].props['data-waiting'], 'true', `${name}：等待阶段按钮内有等待环`);
      assert.equal(topFailure(), undefined, `${name}：等待期间面板顶不出现加时行`);
      assert.equal(noticeNodes().length, 0, `${name}：等待期间组内不出现提示`);
      // 7 秒提示（需求 §4.2.5）：组内恰一条「无法确认是否已加时。」＋「正在核对结果。」，
      // 没有「知道了」，顶部仍无重复行。
      rig.snap().unconfirmedOps[0].at = Date.now() - product.ASK_UNCONFIRMED_HINT_MS;
      assert.equal(extendButtons()[0].props['data-waiting'], undefined, `${name}：提示阶段撤等待环`);
      const notices = noticeNodes();
      assert.equal(notices.length, 1, `${name}：7 秒后组内恰一条提示（不与顶部重复）`);
      assert.equal(String(notices[0].children[0]).trim(),
        zh['ask.extendUnconfirmed'] + ' ' + zh['ask.checking'], `${name}：组内提示文案`);
      assert.equal(notices[0].children.some((child) => child?.props?.className === 'ats-ask-dismiss'), false,
        `${name}：仍在核对的行没有「知道了」`);
      assert.equal(topFailure(), undefined, `${name}：顶部仍不重复加时行`);
      assert.deepEqual(locks(), ['true', false], `${name}：未确认期间按钮保持锁定`);
      assert.deepEqual(await rig.act('extend'), [false], `${name}：同会话再点——回调恰一次`);
      assert.equal(rig.calls.extend, 1, `${name}：同会话再点零请求`);
      // 后台回执重查拿到可靠终局：提示移除、按钮解除；倒计时随紧随的读取更新
      //（设计 §3.6：加时成功不发成功提示，期限以读取为准，见下）。
      const pendingOp = rig.snap().unconfirmedOps[0].opId;
      rig.remote.receipts = () => Promise.resolve({ ok: true, value: { action: 'receipts', sessionId: 's1', generation: 7,
        receipts: { [pendingOp]: { state: 'accepted', receipt: { action: 'extend', operationId: pendingOp,
          sessionId: 's1', generation: 7, extended: 1 } } } } });
      await rig.poll();
      assert.equal(rig.snap().unconfirmedOps.find((record) => record.opId === pendingOp).state, 'accepted',
        `${name}：回执终局落账`);
      assert.equal(noticeNodes().length, 0, `${name}：结果到达后提示移除`);
      assert.deepEqual(locks(), [false, false], `${name}：结果到达后解除同会话锁定`);
      // 确认成功只刷新真实倒计时、不附成功提示（需求 §4.3）：state 读回新期限后
      // 面板按新到期点显示，组内没有多出来的结果行。
      rig.stateValue.items[0].expiresAt = 150_000;
      await rig.poll();
      assert.equal(rig.snap().items[0].expiresAt, 150_000, `${name}：成功后刷新真实倒计时`);
      assert.equal(noticeNodes().length, 0, `${name}：成功后不附成功弹窗/提示`);
      // 确认没有可加时的待答题：回执 extended:0 → 立即在会话组显示 ask.noWaiting
      //（面板还有该会话的过期题时附第二句，需求 5.7.7）。
      rig.replies.extend = (p) => ({ ok: true, value: receiptIdentity('extend', p, { extended: 0 }) });
      assert.deepEqual(await rig.act('extend'), [true], `${name}：extended:0 是有效成功结果`);
      let noWaitingNotices = noticeNodes();
      assert.equal(noWaitingNotices.length, 1, `${name}：无在窗批 → 会话组内恰一条结果`);
      assert.equal(String(noWaitingNotices[0].children[0]).trim(), zh['ask.noWaiting'],
        `${name}：题仍在窗（phase=open）时不附已超时补答句`);
      // 已阅后收走（「知道了」语义只收行），再验证过期题形态的第二句。
      noWaitingNotices[0].children.find((child) => child?.props?.className === 'ats-ask-dismiss').props.onClick();
      assert.equal(noticeNodes().length, 0, `${name}：知道了只收起已阅结果行`);
      rig.stateValue.items[0].phase = 'expired';
      assert.deepEqual(await rig.act('extend'), [true], `${name}：仅有超时题时同样按 extended:0 落定`);
      noWaitingNotices = noticeNodes();
      assert.equal(noWaitingNotices.length, 1, `${name}：新结果行只一条`);
      assert.equal(String(noWaitingNotices[0].children[0]).trim(),
        zh['ask.noWaiting'] + ' ' + zh['ask.noWaitingHint'],
        `${name}：面板确有可补答题时附第二句（需求 5.7.7）`);
    } finally {
      rig.dispose();
    }
  }
});

test('M3：作答/不答 callFailed 行在题目出列后仍显形（askHasFace 与顶部行同源）', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
  const zh = product.DICTIONARIES.zh;
  const baseState = () => ({
    enabled: true, uiLang: 'zh', generation: 1, writeCapable: true,
    items: [], lostAnswers: [], undelivered: [], unconfirmed: [],
    unconfirmedOps: [], dismissedOpIds: new Set(), suppressedKeys: new Set(),
    absentExtendSessions: new Set(), statusGaps: [], statusPending: [],
    accessFailures: [], accessFailure: null,
    readFailed: false, legacyServer: false,
    callFailed: null, callFailedAction: null, callFailedOperationId: null,
    callFailedSessionId: null, answerRejectReason: null, answerRejectReasonKey: null,
    lastConfirmedCount: 0, serverNow: 100, fetchedAt: Date.now(), goneOpCount: 0
  });
  const cases = [
    ['answerRejected', (state) => {
      state.callFailed = 'answerRejected';
      state.callFailedAction = 'answer';
      state.callFailedOperationId = 'op';
      state.accessFailure = { opId: 'op', action: 'answer', missing: false };
      state.accessFailures = [state.accessFailure];
      state.answerRejectReason = '拒绝原因';
      return zh['ask.notSubmitted'] + ' 拒绝原因';
    }],
    ['submitUnconfirmed', (state) => {
      state.callFailed = 'submitUnconfirmed';
      state.callFailedAction = 'answer';
      state.callFailedOperationId = 'op';
      state.accessFailure = { opId: 'op', action: 'answer', unconfirmed: true };
      state.accessFailures = [state.accessFailure];
      // ASK-ACTION-FEEDBACK-01：已停止核对、仍未确认——只出无法确认句（不附重试句）。
      return zh['ask.submitUnconfirmed'];
    }],
    ['submitRefused', (state) => {
      state.callFailed = 'submitRefused';
      state.callFailedAction = 'answer';
      state.callFailedOperationId = 'op';
      state.accessFailure = { opId: 'op', action: 'answer', missing: false };
      state.accessFailures = [state.accessFailure];
      // ASK-ACTION-FEEDBACK-01：只出「回答未提交。」单独一句。
      return zh['ask.notSubmitted'];
    }]
  ];
  for (const [name, prepare, expected] of cases) {
    const state = baseState();
    const expectedLine = prepare(state);
    assert.equal(product.askHasFace(state), true,
      `${name}：题目出列后 callFailed 行仍须显形（修前红：renderableAccessFailure 过滤反馈→false）`);
    const ask = {
      store: { subscribe: () => () => {}, getSnapshot: () => state },
      actions: { dismissAccessFailure() {}, dismissLost() {}, jump() {}, extendSession() {}, dismissUnconfirmedOp() {} }
    };
    const tree = react.render(() => product.AskList({ ask }));
    // ASK-ACTION-FEEDBACK-01：反馈行由结果行派生渲染（无会话身份的排在面板末尾）。
    let line;
    (function walk(node) {
      if (line !== undefined || node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node.props?.['data-note-kind'] !== undefined) { line = node; return; }
      walk(node.children);
    })(tree);
    assert.ok(line !== undefined, `${name}：动作故障行在场`);
    assert.equal(String(line.children[0]).trim(), expectedLine, `${name}：行文案与 callFailed 档一致`);
  }
});

test('ASK-EXTEND-CAPACITY（M2）：账本满且全未决——加时零发送，组内立即「未能增加等待时间。」两句并补读一次', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, { setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval() {} });
  const rig = mountReceiptRig(product, intervals);
  // ASK-ACTION-FEEDBACK-01：加时结果行是结果行派生渲染的 .ats-ask-note（类别以
  // extend 起头），旧 .ats-ask-extend-notice 专行已退出。
  const noticeNodes = () => {
    const out = [];
    const walk = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (String(node.props?.className ?? '').split(' ').includes('ats-ask-note')
        && String(node.props?.['data-note-kind'] ?? '').startsWith('extend')) out.push(node);
      walk(node.children);
    };
    walk(react.render(() => product.AskList({ ask: rig.model })));
    return out;
  };
  try {
    await rig.settle();
    // 用同会话的「不答」填满 64 条全未决记录：容量满且无可逐出的终局。
    rig.replies.ignore = () => undefined;
    for (let i = 0; i < 64; i += 1) await rig.act('ignore');
    assert.equal(rig.snap().unconfirmedOps.length, 64, '前置：账本 64 条全未决');
    const callsBefore = rig.calls.extend;
    const readsBefore = rig.calls.state;
    assert.deepEqual(await rig.act('extend'), [false], '容量拒新：onDone 恰一次 false');
    assert.equal(rig.calls.extend, callsBefore, '容量拒新：不发加时请求（零执行）');
    assert.equal(rig.snap().callFailed, 'extendRefused', '本地零执行档');
    assert.equal(rig.calls.state, readsBefore + 1, '容量拒新补读一次（设计 §3.6）');
    const notices = noticeNodes();
    assert.equal(notices.length, 1, '组内立即出现一条结果（不等 7 秒）');
    assert.equal(String(notices[0].children[0]).trim(),
      product.DICTIONARIES.zh['ask.extendDenied'] + ' ' + product.DICTIONARIES.zh['ask.extendDeniedHint'],
      '容量拒新用「未能增加等待时间。」＋「请查看刷新后的剩余时间。」两句（5.7.7）');
    // 满账本的 64 条未决记录 7 秒内不出行；回拨后各自的「正在核对结果。」行照出。
    assert.equal(notices.filter((node) => node.props['data-note-kind'] === 'checking').length, 0, '7 秒内没有核对中行');
  } finally {
    rig.dispose();
  }
});

test('ASK-EXTEND-SYNC-THROW（M2）：remote.extend 同步抛错——onDone 恰一次、无未处理拒绝、入账撤销、立即解锁并出两句行', async () => {
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, { setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval() {} });
  const rig = mountReceiptRig(product, intervals);
  const noticeNodes = () => {
    const out = [];
    const walk = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (String(node.props?.className ?? '').split(' ').includes('ats-ask-note')
        && String(node.props?.['data-note-kind'] ?? '').startsWith('extend')) out.push(node);
      walk(node.children);
    };
    walk(react.render(() => product.AskList({ ask: rig.model })));
    return out;
  };
  const unhandled = [];
  const onUnhandled = (error) => { unhandled.push(error); };
  process.on('unhandledRejection', onUnhandled);
  try {
    await rig.settle();
    rig.replies.extend = () => { throw new Error('sync boom'); };
    assert.deepEqual(await rig.act('extend'), [false], '同步抛错：onDone 恰一次 false');
    assert.equal(rig.snap().callFailed, 'extendRefused', '同步抛错按「未发出」档');
    // ASK-ACTION-FEEDBACK-01（设计 §3.1）：调用同步抛错＝请求没有发出——撤销入账
    //（账本无记录、无抑制），立即解锁，行立即出现，不进 7 秒提示。
    assert.equal(rig.snap().unconfirmedOps.length, 0, '入账撤销：账本里没有这次操作');
    assert.equal(rig.snap().absentExtendSessions.size, 0, '同会话加时阻止解除');
    const notices = noticeNodes();
    assert.equal(notices.length, 1, '行立即出现（不经 7 秒提示）');
    assert.equal(String(notices[0].children[0]).trim(),
      product.DICTIONARIES.zh['ask.extendDenied'] + ' ' + product.DICTIONARIES.zh['ask.extendDeniedHint'],
      '行文案：未能增加等待时间＋查看刷新后的剩余时间');
    assert.equal(notices[0].props['data-note-kind'], 'extendDenied');
    await rig.tick();
    assert.deepEqual(unhandled, [], '同步抛错与后续链没有未处理拒绝');
    rig.replies.extend = (p) => ({ ok: true, value: receiptIdentity('extend', p, { extended: 1 }) });
    assert.deepEqual(await rig.act('extend'), [true], '解锁后下一次加时照常发出并成功');
    // 成功本身不出行（需求 §4.3）；此前那次「未能增加等待时间。」是既成事实，
    // 留给「知道了」收走。
    const remaining = noticeNodes();
    assert.equal(remaining.length, 1, '成功不新增行，成功本身也没有提示行');
    assert.equal(remaining[0].props['data-note-kind'], 'extendDenied', '留下的仍是此前那笔拒绝行');
    remaining[0].children.find((child) => child?.props?.className === 'ats-ask-dismiss').props.onClick();
    assert.equal(noticeNodes().length, 0, '「知道了」收走拒绝行');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    rig.dispose();
  }
});

// 服务端对照（R-02 判读规则 2 的前提）：客户端只把本包六个码判为写前拒绝，前提是
// 服务端只在这六个码上不执行业务动作。真实服务逐码逐动作核：待答题（题状态与期限）
// 与投递通道计数在拒绝前后不变，五个写前码不登记操作账；作答拒绝挂账本一条供回执
// 重查对账。两条正对照先行，证明这些观测项有区分度。
hostTest('RPC-SHAPE-SERVER（R-02）：六个写前拒绝码只在答案未投递、期限未延长时抛出——逐码逐动作核零执行，带正对照', async () => {
  const fakeReflectCtx = { reflect: { provide() {} } };
  const agent = fakeAgent('s-shape');
  let now = 1_000_000;
  const { registry, timer } = makeRegistry({ clock: () => now });
  const service = makeAskService(fakeReflectCtx, registry);
  const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
  const batch = Array.from(registry.batches.values()).find((b) => b.sessionId === agent.id);
  const batchId = batch.batchId;
  const sid = agent.id;
  const scoped = (code) => 'async-tools/' + code;
  /** 动作载荷：合法 envelope＋本次新操作号；extend 无题级范围键。 */
  const body = (method, extra = {}) => ({
    action: method, sessionId: sid, operationId: makeAskOperationId('t', now), generation: service.generation,
    ...(method === 'extend' ? {} : { batchId, questionId: 'q1', ...(method === 'answer' ? { selected: [0] } : {}) }),
    ...extra
  });
  /** 零执行观测项：仍开放的题（题状态与期限）、投递三通道计数、操作账条数。 */
  const observe = () => ({
    items: JSON.stringify(registry.stateItems().items),
    deliveries: agent.injectCalls.length + agent.followupCalls.length + agent.steerCalls.length,
    ledger: registry.operations.size
  });
  const reds = [];
  /** 一格：以 submission 调 method，须以 code 拒绝且观测项不变（仅作答拒绝挂账本一条）。 */
  const cell = async (name, method, submission, code, { ledgerGrows = false } = {}) => {
    try {
      const before = observe();
      await assert.rejects(() => service[method](submission),
        (error) => error.code === scoped(code) && typeof error.message === 'string' && error.message !== '',
        `须以 ${scoped(code)} 拒绝`);
      const after = observe();
      assert.equal(after.items, before.items, '答案未投递、期限未延长（待答题与期限逐项不变）');
      assert.equal(after.deliveries, before.deliveries, '投递通道零调用');
      assert.equal(after.ledger, before.ledger + (ledgerGrows ? 1 : 0),
        ledgerGrows ? '作答拒绝挂账本一条' : '操作账零登记');
    } catch (error) {
      reds.push(`${name}：${String(error.message).split('\n')[0]}`);
    }
  };

  // 正对照：合法加时真延长期限（快照缺省 60 s）；合法作答让 q2 离开待答列表。
  const deadline0 = batch.expiresAt;
  assert.equal((await service.extend(body('extend'))).extended, 1, '正对照：合法加时作用在窗批');
  assert.equal(batch.expiresAt, deadline0 + 60_000, '正对照：期限 +60 s（零执行断言据此有区分度）');
  assert.equal((await service.answer(body('answer', { questionId: 'q2' }))).outcome, 'delivered', '正对照：合法作答入本批记录');
  assert.deepEqual(registry.stateItems().items.map((it) => it.questionId), ['q1'], '正对照：q2 已离开待答列表');

  // 封套档与账本档（三动作同判）：身份不成立、世代失配、受理窗外——先于账本与活批的任何读写。
  for (const method of ['answer', 'ignore', 'extend']) {
    await cell(`${method}／bad-envelope（封套身份不成立）`, method,
      { action: method, sessionId: sid, operationId: '' }, 'bad-envelope');
    await cell(`${method}／stale-generation`, method, body(method, { generation: service.generation + 1 }), 'stale-generation');
    await cell(`${method}／operation-expired`, method,
      body(method, { operationId: makeAskOperationId('t', now - 5 * 60 * 1000 - 1) }), 'operation-expired');
  }
  for (const method of ['answer', 'ignore']) {
    await cell(`${method}／bad-envelope（缺题级范围键）`, method, body(method, { batchId: '' }), 'bad-envelope');
  }
  // 作答拒绝（答案校验不过）：不投递；拒绝挂账本一条供回执重查对账。该记录随后充当
  // 冲突格的原操作：同会话同操作号而载荷不同（异选择／异动作／加时）均为冲突。
  const seedOp = makeAskOperationId('t', now);
  await cell('answer／answer-rejected', 'answer', body('answer', { operationId: seedOp, selected: [9] }),
    'answer-rejected', { ledgerGrows: true });
  for (const method of ['answer', 'ignore', 'extend']) {
    await cell(`${method}／operation-conflict`, method, body(method, { operationId: seedOp }), 'operation-conflict');
  }
  // 容量：会话账本灌满 256 条窗内终局（未过受理窗、不可逐出）后拒新。
  for (let i = 0; registry.operationsBySession.get(sid).size < 256; i += 1) {
    const id = makeAskOperationId('t', now - i - 1);
    assert.equal(registry.beginOperation({ action: 'answer', generation: service.generation,
      sessionId: sid, operationId: id, target: { batchId: 'ask-fill', questionId: `f${i}` }, digest: `d${i}` }).kind,
    'started', `填充 ${i} 登记`);
    registry.finishOperation(sid, id, 'rejected', undefined, { code: 'async-tools/answer-rejected' });
  }
  for (const method of ['answer', 'ignore', 'extend']) {
    await cell(`${method}／operation-capacity`, method, body(method), 'operation-capacity');
  }
  assert.deepEqual(reds, [], '逐码逐动作零执行');
  // 收尾：服务钟推到期后触发到期回调，未答的 q1 放行、take() 承诺结清。
  now = batch.expiresAt;
  timer.fire(0);
  await pending;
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
      ignore() {}, jump() {}, dismissLost() {}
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
  assert.equal(reason()?.children[0], 'ask.needSelect.one', '就近说明：需要选择答案（单选档，5.7.7）');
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
  assert.equal(reason()?.children[0], 'ask.customBlankInline', '就近说明换档：自定义空白');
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
  assert.equal(reason()?.children[0], 'ask.customBlankInline', '就近说明指向自定义空白');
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
  fixtureScopes.clear();
  for (const id of []) fixtureScopes.add(id);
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
      { configForms: { get: () => scope }, uiWorkspace: { openSession() {} } },
      remoteNs
    );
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
    'ask.windowLeft': '{时间}',
    'readout.secondsUnit': '{数值} s'
  }[key] ?? key);
  const ask = { actions: { answer() {}, ignore() {}, jump() {}, dismissLost() {} }, store: null };

  // 伪钟：倒计时文本按 Date.now() 现算，用可拨的钟避免真实等待与秒界抖动。
  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  try {
    const item = { batchId: 'b', sessionId: 's', questionId: 'q1', question: 'q', options: [],
      multiSelect: false, receivedAt: 0, expiresAt: fakeNow + 60000, phase: 'open' };
    react.render(() => product.AskItem({ item, t, ask, serverNow: 0, fetchedAt: 0 }));
    const leftSeconds = () => {
      const row = react.__lastTree.children.find((child) => child?.props?.className === 'ats-ask-row');
      const span = row.children.find((child) => child?.props?.className === 'ats-ask-left');
      return String(span.children);
    };
    assert.match(leftSeconds(), /60 s/, '初始读数 60 s');
    // 「轮询挂起」模拟：之后**只有**本地秒级定时器驱动重渲（无任何 store notify / poll 返回）。
    const tick = localTicks.find((entry) => entry.ms === 1000);
    assert.ok(tick !== undefined, 'AskItem 挂本地秒级定时器（1000 ms）');
    fakeNow += 1000; tick.fn();
    assert.match(leftSeconds(), /59 s/, '+1 s：读数走秒（本地定时器驱动倒计时刷新）');
    fakeNow += 4000; tick.fn();
    assert.match(leftSeconds(), /55 s/, '+5 s 累计：继续走');
    // 出窗：读数翻「已超时」同样由本地定时器驱动（键名即 t 的回显）。
    fakeNow += 60000; tick.fn();
    assert.match(leftSeconds(), /ask\.expired/, '越过期限后本地定时器也能翻到超时态');
    // 卸载清理：重渲染同组件不重复挂定时器（run-once effect）；清理函数在位。
    const disposers = react.__lastTree; // 树本身不含 disposer——清理走 effect 槽
    assert.equal(localTicks.filter((entry) => entry.ms === 1000).length, 1, '本地秒级定时器只挂一次');
    void disposers;
  } finally {
    Date.now = realNow;
  }
});

test('sidebar 注册 label 闭包——经 apply 产品路径，随快照语言翻词典', async () => {
  fixtureScopes.clear();
  for (const id of []) fixtureScopes.add(id);
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  // 可变快照：语言翻 zh/en 两档；开关开 + 座位 sidebar。
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const registrations = [];
  const askRemoteNs = { state: () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [] } }) };
  // 预设目录服务的替身（apply 的动态 inject 会取 remote.agentPresets）：
  // 空目录即可——本用例只锚 seats 的 label 闭包。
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
    // 真机同款路径：seats 经**动态** ctx.inject(['remote.async-tools-ask'])
    // 拿命名空间代理（自 mount 的 ns 不能直接读 ctx.remote[ns]）；预设目录
    // 服务（remote.agentPresets）经同一动态 inject 形态注入。
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': askRemoteNs, agentPresets: fakeAgentPresets } }),
    locale: { register: () => () => {} },
    // $on/on 是目录变更通知的宿主接口（settings/document-updated、connection/reset）。
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); },
    uiWorkspace: { openSession() {} }
  };
  product.apply(ctx);
  // seats 在 $mount promise 的微任务之后才装（真机同款顺序）——冲两轮微任务。
  await Promise.resolve();
  await Promise.resolve();
  const sidebarReg = registrations.find((reg) => reg.meta.name === 'sidebar.footer.action' && reg.meta.id === 'async-tools-ask');
  assert.ok(sidebarReg !== undefined, 'sidebar 座位注册经 apply 生效');
  assert.equal(typeof sidebarReg.meta.label, 'function', 'label 是函数（宿主重读接口）');
  // 快照语言缺省（auto，无 uiLang 键）→ 回退 en 词典档。
  assert.equal(sidebarReg.meta.label(), product.DICTIONARIES.en['ask.title'], 'label() 走词典（缺省档）');
  // 翻 zh → 待答问题；翻 en → Pending questions（闭包读的是**活快照**）。
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar', uiLang: 'zh' }, user: {} };
  scopeListener();
  assert.equal(sidebarReg.meta.label(), product.DICTIONARIES.zh['ask.title'], 'label() 随活快照翻 zh');
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar', uiLang: 'en' }, user: {} };
  scopeListener();
  assert.equal(sidebarReg.meta.label(), product.DICTIONARIES.en['ask.title'], 'label() 随活快照翻 en');
  // overlay 座位同批注册（order 900）——顺带锚一下不误删。
  const overlayReg = registrations.find((reg) => reg.meta.name === 'shell.overlay' && reg.meta.id === 'async-tools-ask');
  assert.ok(overlayReg !== undefined && overlayReg.meta.order === 900, 'overlay 座位注册并存');
});

// ── REQ02（SOL-REQ-02）：ask 座位 fiber 生命周期────────────────

/** REQ02 装置：装载产物＋假 ctx，ask 命名空间的动态 inject 返回可计数 fiber
 *（回调延迟激活——真机 inject 返回句柄后可择机重跑回调）；mount promise 可控
 * 解析。seatSlotLog 记录两座位槽（shell.overlay／sidebar.footer.action）接线的
 * 创建与释放——inner 接线的生命周期由此可观察（noHandle＝inject 无句柄形态）。 */
function makeSeatFiberRig(product, { mountDeferred = false, noHandle = false, sidebarThrow = false, overlayThrow = false, injectThrow = false } = {}) {
  const seatSlotLog = [];
  const askInjects = [];
  let resolveMount = () => {};
  const mountPromise = mountDeferred
    ? new Promise((resolve) => { resolveMount = resolve; })
    : Promise.resolve(() => {});
  const askRemoteNs = { state: () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [] } }) };
  const fakeAgentPresets = { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
  const effects = [];
  // 设置快照 scope（sidebar 用例同款形状）：createAskModel 订阅 getSnapshot 推送；
  // 订阅退订计数＝ask 模型 dispose 的可观察面。
  let unsubCount = 0;
  const settingsScope = {
    getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} }),
    subscribe: () => () => { unsubCount += 1; },
    mutate: async () => true
  };
  const ctx = {
    configForms: {
      get: () => settingsScope,
      // 装置内宿主行始终服务该命名空间：whileServed 立即激活，返回值＝块停用出口。
      whileServed: (entries, fn) => {
        const off = fn();
        return () => (typeof off === 'function' ? off() : undefined);
      }
    },
    slots: {
      inject: (slot, factory) => {
        // overlay 槽宿主拒绝形态（REQ02-SEATS-THROW ③）：第一槽注入点抛错。
        if (overlayThrow && slot === 'shell.overlay') throw new Error('overlay slot refused');
        // sidebar 槽宿主拒绝形态（REQ02-SEATS-THROW ①）：注入点本身抛错。
        if (sidebarThrow && slot === 'sidebar.footer.action') throw new Error('sidebar slot refused');
        const rec = { slot, disposed: false };
        seatSlotLog.push(rec);
        const off = factory();
        return () => { rec.disposed = true; if (typeof off === 'function') off(); };
      },
      register: () => () => {}
    },
    // 真机同款动态 inject：ask 命名空间返回 fiber 本体、回调由装置择机激活；
    // 其他命名空间（预设目录）同步激活即可。
    inject: (list, fn) => {
      if (list.join(',') === 'remote.async-tools-ask') {
        // 动态 inject 本身同步抛错形态（REQ02-SEATS-THROW ②）。
        if (injectThrow) throw new Error('ask inject refused');
        if (noHandle) { askInjects.push({ fiber: undefined, callback: fn }); return undefined; }
        const fiber = {
          disposeCount: 0,
          catchCount: 0,
          dispose() { this.disposeCount += 1; },
          catch(handler) { this.catchCount += 1; return handler; }
        };
        askInjects.push({ fiber, callback: fn });
        return fiber;
      }
      return fn({ remote: { agentPresets: fakeAgentPresets } });
    },
    locale: { register: () => () => {} },
    remote: { $mount: () => mountPromise, $on: () => () => {} },
    on: () => () => {},
    effect: (fn, label) => {
      const off = fn();
      effects.push({ label: String(label), off });
      return () => (typeof off === 'function' ? off() : undefined);
    },
    uiWorkspace: { openSession() {} }
  };
  product.apply(ctx);
  return {
    seatSlotLog,
    askInjects,
    resolveMount,
    askRemoteNs,
    modelUnsubs: () => unsubCount,
    seatsOff: () => effects.find((one) => one.label.includes('ask takeover seats'))?.off(),
    flush: () => new Promise((resolve) => { setTimeout(resolve, 0); })
  };
}

const SEAT_SLOTS = ['shell.overlay', 'sidebar.footer.action'];
const seatRecordsOf = (rig, slot) => rig.seatSlotLog.filter((rec) => rec.slot === slot);

test('REQ02-ASK-FIBER：座位 inject 句柄——重入先拆旧 inner、停用即 dispose 并释放 inner、迟到激活立即回收（SOL-REQ-02）', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const rig = makeSeatFiberRig(product, { mountDeferred: true });
  rig.resolveMount(() => {});
  await rig.flush();
  assert.equal(rig.askInjects.length, 1, '前置：ask 命名空间动态 inject 恰一次');
  const { fiber, callback } = rig.askInjects[0];
  assert.ok(fiber.catchCount === 1 && fiber.disposeCount === 0, '前置：句柄已 catch 接线、服务期内未 dispose');
  const askScope = { remote: { 'async-tools-ask': rig.askRemoteNs } };

  // ① 注入回调重入先释放旧 inner：两座位接线各恰一份活（不翻倍滞留）。
  callback(askScope);
  for (const slot of SEAT_SLOTS) {
    assert.equal(seatRecordsOf(rig, slot).length, 1, `①首跑：${slot} 装一份接线`);
  }
  callback(askScope); // 服务实现变化：fiber 重跑回调（旧 episode 仍在册）
  for (const slot of SEAT_SLOTS) {
    const records = seatRecordsOf(rig, slot);
    assert.equal(records.length, 2, `①重入：${slot} 重建新接线`);
    assert.equal(records[0].disposed, true, `①重入：先释放旧 inner（${slot} 首份已拆；修前：覆盖丢弃旧接线＝红）`);
    assert.equal(records[1].disposed, false, `①重入：新 inner 在位（${slot} 恰一份活接线）`);
  }
  assert.equal(fiber.disposeCount, 0, '①服务期内句柄不被 dispose');

  // ② 停用：dispose 保存的句柄并释放 inner（两座位接线无残留）。
  rig.seatsOff();
  assert.equal(fiber.disposeCount, 1, '②停用即 dispose 句柄（修前：句柄丢弃、每次启用多挂一份接线＝红）');
  for (const slot of SEAT_SLOTS) {
    assert.equal(seatRecordsOf(rig, slot).filter((rec) => !rec.disposed).length, 0,
      `②停用：inner 释放（${slot} 无残留接线）`);
  }

  // ③ 迟到激活：停用后回调才跑——新建 wiring 立即回收，不留无人引用的活模型。
  callback(askScope);
  for (const slot of SEAT_SLOTS) {
    const records = seatRecordsOf(rig, slot);
    assert.equal(records.length, 3, `③迟到激活：${slot} 回调照常新建 wiring`);
    assert.equal(records[2].disposed, true, `③迟到激活：新建 wiring 立即回收（${slot}；修前：滞留活接线＝红）`);
  }
});

test('REQ02-ASK-FIBER：mount 迟于停用解析不再接线；inject 无句柄（undefined）停用不炸（SOL-REQ-02）', async () => {
  const react = makeMiniReact();
  // ① 停用先于 mount 解析：cancelled 守卫——不再向宿主命名空间挂注入接线。
  const productA = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const rigA = makeSeatFiberRig(productA, { mountDeferred: true });
  rigA.seatsOff();
  rigA.resolveMount(() => {});
  await rigA.flush();
  assert.equal(rigA.askInjects.length, 0, '①停用后 mount 解析：不再动态 inject（迟到 mount 不接线）');

  // ② inject 无句柄（undefined）：inner 照常释放、停用出口不抛。
  const productB = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const rigB = makeSeatFiberRig(productB, { mountDeferred: true, noHandle: true });
  rigB.resolveMount(() => {});
  await rigB.flush();
  assert.equal(rigB.askInjects.length, 1, '②前置：无句柄形态照样接线一次');
  rigB.askInjects[0].callback({ remote: { 'async-tools-ask': rigB.askRemoteNs } });
  for (const slot of SEAT_SLOTS) {
    assert.equal(seatRecordsOf(rigB, slot).filter((rec) => !rec.disposed).length, 1,
      `②前置：${slot} 接线在位`);
  }
  assert.doesNotThrow(() => rigB.seatsOff(), '②无句柄停用不抛（句柄可能 undefined）');
  for (const slot of SEAT_SLOTS) {
    assert.equal(seatRecordsOf(rigB, slot).filter((rec) => !rec.disposed).length, 0,
      `②停用：inner 照常释放（${slot}）`);
  }
});

test('REQ02-SEATS-THROW：sidebar 槽注入抛错——overlay 先释放＋ask 模型 dispose＋异常上抛（不留半套）（SOL-REQ-02）', async () => {
  // wireAskSeats 的第二槽（sidebar.footer.action）注入被宿主拒绝时，第一槽
  //（overlay）与 ask 模型已装——先释放已装部分再上抛：座位接线要么整套装上、
  // 要么全不占（需求 7.2 生命周期不留半套——否则 overlay 槽与模型滞留）。
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const rig = makeSeatFiberRig(product, { mountDeferred: true, sidebarThrow: true });
  rig.resolveMount(() => {});
  await rig.flush();
  assert.equal(rig.askInjects.length, 1, '前置：ask 命名空间动态 inject 在场');
  // 注入回调首跑：装完 overlay 槽后 sidebar 槽注入被拒。
  assert.throws(() => rig.askInjects[0].callback({ remote: { 'async-tools-ask': rig.askRemoteNs } }),
    /sidebar slot refused/, '异常原样上抛（注入回调不吞宿主拒绝）');
  const overlay = seatRecordsOf(rig, 'shell.overlay');
  assert.equal(overlay.length, 1, 'overlay 槽已装（先装的部分）');
  assert.equal(overlay[0].disposed, true, 'overlay 槽先释放（修前：半套滞留＝红）');
  assert.equal(seatRecordsOf(rig, 'sidebar.footer.action').length, 0, 'sidebar 槽未落任何接线');
  assert.equal(rig.modelUnsubs(), 1,
    'ask 模型已 dispose（设置订阅退订恰一次；修前：半套模型滞留＝红）');
  // 半套不留的净效果：停用出口无事可做也不炸。
  assert.doesNotThrow(() => rig.seatsOff(), '抛错后的停用出口不炸');
});

test('REQ02-SEATS-THROW：overlay 槽注入抛错——ask 模型先 dispose 再上抛，零槽装上（SOL-REQ-02）', async () => {
  // wireAskSeats 第一槽（shell.overlay）注入被宿主拒绝时，ask 模型（设置订阅＋
  // 轮询）刚建、任何座位槽未装——先 dispose 再上抛：「不留半套」对「模型在、
  // 槽全无」的反向形态同样成立（需求 7.2；否则模型滞留）。
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const rig = makeSeatFiberRig(product, { mountDeferred: true, overlayThrow: true });
  rig.resolveMount(() => {});
  await rig.flush();
  assert.equal(rig.askInjects.length, 1, '前置：ask 命名空间动态 inject 在场');
  // 注入回调首跑：模型建毕、第一槽注入即被宿主拒绝。
  assert.throws(() => rig.askInjects[0].callback({ remote: { 'async-tools-ask': rig.askRemoteNs } }),
    /overlay slot refused/, '异常原样上抛（注入回调不吞宿主拒绝）');
  // 座位槽零装上（seatSlotLog 里可能仍有 plugins.bundle.config 设置卡——非座位
  // 接线、先于 wireAskSeats 挂载，不属「半套」判定面）。
  assert.equal(seatRecordsOf(rig, 'shell.overlay').length, 0, 'shell.overlay 零装上（第一槽即拒）');
  assert.equal(seatRecordsOf(rig, 'sidebar.footer.action').length, 0, 'sidebar.footer.action 零装上（第二槽未触）');
  assert.equal(rig.modelUnsubs(), 1,
    'ask 模型已 dispose（设置订阅退订恰一次；修前：模型滞留＝红）');
  assert.doesNotThrow(() => rig.seatsOff(), '抛错后的停用出口不炸');
});

test('REQ02-SEATS-THROW：ctx.inject 同步抛错——单链 catch 打印 wiring failed，零接线，停用不炸（SOL-REQ-02）', async () => {
  // seats 块为单链 .then(...).catch(...)：onFulfilled 内 ctx.inject 同步抛错由
  // .catch 承接并打印「ask seats wiring failed」——双参 .then 的 onRejected 只
  // 承接挂载自身拒绝，fulfillment 内抛错会落入无人处理的派生 Promise 拒绝、
  // 诊断行不打印。假 window 带 console.error＝诊断行观察面。
  const react = makeMiniReact();
  const errorLines = [];
  const product = await loadClientProduct(react, {
    setInterval: () => 0, clearInterval: () => {},
    console: { error: (...parts) => { errorLines.push(parts.map(String).join(' ')); } }
  });
  const rig = makeSeatFiberRig(product, { mountDeferred: true, injectThrow: true });
  rig.resolveMount(() => {});
  await rig.flush();
  assert.equal(errorLines.filter((line) => line.includes('[dsh-async-tools] ask seats wiring failed')).length, 1,
    'wiring failed 诊断行恰一条（修前：fulfillment 内抛错旁路 onRejected＝诊断缺失＝红）');
  assert.equal(errorLines.filter((line) => line.includes('ask seats inject failed')).length, 0,
    'fiber 句柄未取得——inject failed 行不出现');
  assert.equal(rig.askInjects.length, 0, '零 ask 注入接线在册');
  for (const slot of SEAT_SLOTS) {
    assert.equal(seatRecordsOf(rig, slot).length, 0, `${slot} 无任何接线（inner 从未建立）`);
  }
  assert.doesNotThrow(() => rig.seatsOff(), '停用出口不炸（inner/fiber 均空）');
});

// ── J21：待答界面语言三档（读取范围）─────────────────────────

test('J21：语言三档——auto 经 ctx.locale 跟宿主语言，zh/en 钉住本包词典；locale 推送驱动重渲', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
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
  // store notify → AskList 以新语言重渲（useSyncExternalStore 的重渲入口）。
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const locale = makeLocale('zh');
  const askRemote = { state: () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [] } }) };
  const ctx = {
    configForms: { get: () => scope }, remote: askRemote,
    uiWorkspace: { openSession() {} }, locale
  };
  const model = product.createAskModel(ctx, askRemote);
  assert.equal(model.locale, locale, '模型持有 locale 读取侧引用（AskList 的 t 从这里解析 auto 档）');
  model.store.getSnapshot().items = [{
    batchId: 'b', sessionId: 's1', questionId: 'q1', question: 'q', options: [],
    multiSelect: false, receivedAt: 0, expiresAt: 1, phase: 'open'
  }];
  const before = model.store.getSnapshot();
  let panelNode = react.render(() => product.AskList({ ask: model }));
  assert.ok(String(panelNode.children[0].children).includes(zhTitle), '宿主 zh：auto 档面板中文');

  locale.setActive('en');
  assert.notEqual(model.store.getSnapshot(), before, 'locale revision 推送驱动 store notify（重渲入口被点火）');
  panelNode = react.render(() => product.AskList({ ask: model }));
  assert.ok(String(panelNode.children[0].children).includes(enTitle), '宿主切 en：auto 档面板整段跟随');

  // ③ 三档边界：uiLang=zh 钉住——宿主语言再切也不动（设置卡语义，非 auto 档不跟）。
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay', uiLang: 'zh' }, user: {} };
  scopeListener();
  locale.setActive('en');
  panelNode = react.render(() => product.AskList({ ask: model }));
  assert.ok(String(panelNode.children[0].children).includes(zhTitle), 'zh 档不被宿主语言搬动（钉住语义）');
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
    sessionId: 's-sweepfail', action: 'answer'
  }], '补醒失败 → lost 名单（含题目内容与动作供面板按作答/不答分句；携带所属会话 id 供恢复入口）');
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
  assert.equal(agent.followupCalls.length, 1,
    'inbox 破损前超时状态通知已走 followup（settle 时刻可读、空闲、无未领取）');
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
  assert.equal(agent.injectCalls.length, 2, '运行中 → inject 两次（超时状态通知＋迟到作答）+ 武装观察');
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

hostTest('J25（A-F08）：投递次序先于唤醒判定——可证未交给宿主不制造到达事实，等待方按原预算继续；成功投递恰一次事件+账本在册+等待方唤醒', async () => {
  // 反例形态（sol core-probes「late delivery rejection still wakes an active
  // wait」）：合法超时题迟到提交、主体不可接收、outcome=failed——旧次序先发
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

  // ── 反例组：运行中（走 inject）+ 通道不可接收（交给宿主之前即可证未送达）──
  const broken = fakeAgent('s-latefail'); // 默认 running → inject 通道
  const pendingBad = registry.take(makeRequest(broken, [Q('q1')]), broken);
  const badItem = registry.stateItems().items[0];
  clockNow += 5000;
  registry.timer.fire(0);
  await pendingBad;
  broken.inject = null;
  // 等待方先挂（收件箱为空——起始检查不命中），再迟到提交：
  const waiting = watchLateAnswer(ctx, broken);
  assert.equal(
    registry.submitLate({ batchId: badItem.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
    'failed', '可证未交给宿主 → outcome=failed（既有回执路径）'
  );
  assert.equal(emitted.length, 0, '零 LATE_ANSWER_EVENT——宿主没收下，不制造到达事实');
  assert.equal(registry.lateLedger.length, 0, '待领账本零登记');
  // 超时结算的状态通知（inject 路、正常接受）也登记待领观察——
  // 在途 sweeps 1 条来自状态通知，不是迟到作答的到达事实（后者零登记）。
  assert.equal(registry.sweeps.size, 1, '观察＝状态通知待领登记（正常接受也观察）；迟到作答零武装');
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

  // ── followup 通道（空闲）不可用同判：事件同样不发 ──
  const brokenIdle = fakeAgent('s-latefail-idle', { status: 'idle' });
  const pendingIdle = registry.take(makeRequest(brokenIdle, [Q('q2')]), brokenIdle);
  const idleItem = registry.stateItems().items.find((item) => item.questionId === 'q2');
  clockNow += 5000;
  // followup 先坏：超时结算的状态通知（空闲、可读、无未领取 → followup 通道）
  // 与随后的迟到忽略同走该通道、同判不可接收——否则状态通知先把 agent 转运行
  // 中，迟到忽略会改走 inject、测不到 followup 路径。
  brokenIdle.followup = null;
  registry.timer.fire(registry.timer.armed.length - 1);
  await pendingIdle;
  const waitingIdle = watchLateAnswer(ctx, brokenIdle);
  assert.equal(
    registry.submitLate({ batchId: idleItem.batchId, questionId: 'q2', kind: 'ignore' }),
    'failed', 'followup 不可接收 → failed（两通道一个口径）'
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

hostTest('J25b-LATE-RECEIPT（ASK-LATE-DELIVERY-RECEIPT-01）：投递抛错按证据分档——已在箱按已接受不重投；不可读或已领取按无法确认、不提供重试；只有可证未交给宿主才 failed 并允许重试', async () => {
  // ── 档一：接收后报错（宿主 rc.2–rc.5 的 send() 先 inbox.splice 再 wakeDriver，
  // 驱动侧抛错时消息已在收件箱）。替身复刻：先把消息推进收件箱，再抛错。
  {
    const agent = fakeAgent('s-landed-2');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    const item = registry.stateItems().items.find((entry) => entry.questionId === 'q1');
    const calls = [];
    agent.inject = (message) => { calls.push(message); agent.inbox.nextStep.push(message); throw new Error('agent/status listener blew up'); };
    const emitted = [];
    registry.emitEvent = (name, payload) => { emitted.push({ name, payload }); };
    assert.equal(
      registry.submitLate({ batchId: item.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
      'late', '接收后报错＝已接受：返回 late'
    );
    assert.equal(calls.length, 1, '不重投——宿主收件箱里已有同一条消息');
    assert.equal(registry.lateLedger.length, 1, '与正常接受同款登记待领（补醒前按消息身份确仍待领取）');
    assert.equal(registry.stateItems().items.some((entry) => entry.questionId === 'q1'), false,
      '题不回滚为 open——重试只会重复送入同一答案');
    assert.equal(registry.finalOutcomeOf(agent.id, item.batchId, 'q1')?.status, 'late-delivered', '迟到送达终局登记');
    assert.ok(emitted.some((entry) => entry.name === LATE_ANSWER_EVENT), '到达事实成立后照常发唤醒事件');
  }

  // ── 档二：已接收随后被领取——抛错时列表为空，不能按拒收重试。
  {
    const agent = fakeAgent('s-claimed');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    const item = registry.stateItems().items[0];
    const calls = [];
    agent.inject = (message) => {
      calls.push(message);
      agent.inbox.nextStep.push(message); // 宿主已持久入箱
      agent.inbox.nextStep.splice(0, agent.inbox.nextStep.length); // 随后被领取
      throw new Error('wakeDriver blew up after claim');
    };
    const service = makeAskService({}, registry);
    const opId = makeAskOperationId('t', 1_000_000);
    const receipt = await service.answer(envelopeOf(service, 'answer',
      { sessionId: 's-claimed', batchId: item.batchId, questionId: 'q1', selected: [0], operationId: opId }));
    assert.equal(receipt.outcome, 'unconfirmed',
      '已领取后抛错＝无法确认（修前红：按列表中缺席判拒收）');
    assert.equal(registry.stateItems().items.some((entry) => entry.questionId === 'q1'), false,
      '题保持已决，不回滚为可安全重试的 open');
    assert.equal(registry.submitLate({ batchId: item.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
      'gone', '同一题不再接受重试（已决）——不产生第二条通知');
    assert.equal(calls.length, 1, '全程只投出一次');
    const requery = await service.receipts(envelopeOf(service, 'receipts',
      { sessionId: 's-claimed', operationIds: [opId] }));
    assert.equal(requery.receipts[opId].state, 'unconfirmed', '回执重查读到未确认终局，不提供重试');
    assert.equal(requery.receipts[opId].receipt.outcome, 'unconfirmed', '回执带 outcome:unconfirmed');
  }

  // ── 档三：可证未交给宿主（通道不可接收）——回滚 open，RPC 落 failed，可安全重试。
  {
    const agent = fakeAgent('s-refused');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    agent.inject = null; // 交给宿主之前就可知不可接收：可证未送达
    const service = makeAskService({}, registry);
    const opId = makeAskOperationId('t', 1_000_000);
    const receipt = await service.answer(envelopeOf(service, 'answer',
      { sessionId: 's-refused', batchId: registry.stateItems().items[0].batchId, questionId: 'q1', selected: [0], operationId: opId }));
    assert.equal(receipt.outcome, 'failed', '可证未交给宿主＝failed');
    assert.ok(registry.stateItems().items.some((entry) => entry.questionId === 'q1'), '题回滚为 open——可安全重试');
    // 直回执丢失：客户端按同一 operationId 重查——读到 failed 终局，不是 inflight。
    const requery = await service.receipts(envelopeOf(service, 'receipts',
      { sessionId: 's-refused', operationIds: [opId] }));
    assert.equal(requery.receipts[opId].state, 'failed', '回执重查读到 failed 终局');
    assert.equal(requery.receipts[opId].receipt.outcome, 'failed', '回执带 outcome:failed');
    // 重试＝新 operationId 重新投递：通道恢复后真送达、恰一次。
    agent.inject = (message) => { agent.injectCalls.push(message); agent.inbox.nextStep.push(message); };
    const again = await service.answer(envelopeOf(service, 'answer',
      { sessionId: 's-refused', batchId: registry.stateItems().items[0].batchId, questionId: 'q1', selected: [0],
        operationId: makeAskOperationId('t', 1_000_001) }));
    assert.equal(again.outcome, 'late', '通道恢复后重试 → 重新投递成功');
    assert.equal(agent.injectCalls.filter((message) => message.source?.kind === LATE_ANSWER_SOURCE).length, 1,
      '已入箱的答复不重复送入：重试恰一条通知');
  }

  // ── 档四：收件箱不可读——无法证明已接受或拒收，按无法确认（不回滚、不重试）。
  {
    const agent = fakeAgent('s-blind2');
    const { registry, timer } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
    timer.fire(0);
    await pending;
    const item = registry.stateItems().items[0];
    agent.inject = () => { throw new Error('projection registration is not active'); };
    const realInbox = agent.inbox;
    Object.defineProperty(agent, 'inbox', { configurable: true, get() { throw new Error('projection registration is not active'); } });
    assert.equal(
      registry.submitLate({ batchId: item.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
      'unconfirmed', '无法核对收件箱＝无法确认：不回滚、不提供重试'
    );
    Object.defineProperty(agent, 'inbox', { configurable: true, value: realInbox });
    assert.equal(registry.stateItems().items.some((entry) => entry.questionId === 'q1'), false,
      '题保持已决，不再出现在可安全重试的待答列表');
    assert.equal(registry.submitLate({ batchId: item.batchId, questionId: 'q1', kind: 'answer', selected: [0] }),
      'gone', '收件箱恢复后同一题也不接受第二次投递（已决）');
  }
});

hostTest('J25c-LATE-CONSTRUCT（ASK-LATE-DELIVERY-RECEIPT-01）：通知构造抛错不留下「已答但没送达」——回滚 open、failed 回执可重查，恢复后重试恰送一条', async () => {
  const agent = fakeAgent('s-construct');
  let throwNow = true;
  const { registry, timer } = makeRegistry({
    createUserMessage: (input) => {
      if (throwNow) throw new Error('notice source is invalid');
      return { id: 'msg-construct-1', ...input };
    }
  });
  const pending = registry.take(makeRequest(agent, [Q('q1')]), agent);
  timer.fire(0);
  await pending;
  const item = registry.stateItems().items.find((entry) => entry.questionId === 'q1');
  const service = makeAskService({}, registry);
  const failedOp = makeAskOperationId('t', 1_000_000);
  const receipt = await service.answer(envelopeOf(service, 'answer',
    { sessionId: 's-construct', batchId: item.batchId, questionId: 'q1', selected: [0], operationId: failedOp }));
  assert.equal(receipt.outcome, 'failed', '构造失败＝没有送达：failed 回执');
  assert.ok(registry.stateItems().items.some((entry) => entry.questionId === 'q1'),
    '题回滚为 open——不能停在 answered 却零投递');
  assert.equal(agent.injectCalls.filter((message) => message.source?.kind === LATE_ANSWER_SOURCE).length, 0,
    '构造失败时没有任何迟到通知交给宿主通道（到期状态通知另计）');
  const requery = await service.receipts(envelopeOf(service, 'receipts',
    { sessionId: 's-construct', operationIds: [failedOp] }));
  assert.equal(requery.receipts[failedOp].state, 'failed', '直回执丢失后按 operationId 重查读到 failed 终局');
  // 构造恢复后重试：重新投递，恰一条通知。
  throwNow = false;
  const again = await service.answer(envelopeOf(service, 'answer',
    { sessionId: 's-construct', batchId: item.batchId, questionId: 'q1', selected: [0],
      operationId: makeAskOperationId('t', 1_000_001) }));
  assert.equal(again.outcome, 'late', '构造恢复后重试 → 真送达');
  assert.equal(agent.injectCalls.filter((message) => message.source?.kind === LATE_ANSWER_SOURCE).length, 1,
    '重试恰一条迟到通知（到期状态通知另计）');
  assert.equal(registry.stateItems().items.some((entry) => entry.questionId === 'q1'), false, '送达后正常出列');
});

hostTest('J25d-LOST-ACTION（ASK-ACTION-FEEDBACK-01）：lost 名单保留动作——补投失败的「不答」不再以作答措辞出现', async () => {
  for (const action of ['answer', 'ignore']) {
    const agent = fakeAgent('s-lost-' + action);
    const { registry } = makeRegistry();
    const pending = registry.take(makeRequest(agent, [Q('q1'), Q('q2')]), agent);
    pending.catch(() => {});
    const items = registry.stateItems().items;
    const first = items.find((item) => item.questionId === 'q1');
    assert.equal(action === 'answer'
      ? registry.submitAnswer({ batchId: first.batchId, questionId: 'q1', selected: [0], sessionId: agent.id })
      : registry.submitIgnore({ batchId: first.batchId, questionId: 'q1', sessionId: agent.id }),
    'delivered', `${action}：窗口内先落定一题，另一题保持 open（部分已决批）`);
    // 撤权补投走宿主通道：两条通道都不可接收（交给宿主之前即可证未送达）⇒
    // 拒收（通道选择随状态/未领取数变化，不能只堵 followup）。调用抛错而无法
    // 核对收件箱的「无法确认」形态见 J25b／J18b。
    agent.followup = null;
    agent.inject = null;
    registry.relinquish('test');
    const lost = registry.stateItems().lost;
    assert.equal(lost.length, 1, `${action}：补投失败进 lost 名单`);
    assert.notEqual(lost[0].unknown, true, `${action}：可证未送达不冒充无法确认`);
    assert.equal(lost[0].action, action === 'ignore' ? 'ignore' : 'answer',
      `${action}：lost 条目保留动作（界面据此选「回答／「不答」未送达」）`);
  }
});

hostTest('J25e-CLIENT-UNCONFIRMED-TERMINAL（ASK-LATE-DELIVERY-RECEIPT-01）：服务端 outcome:unconfirmed 落终局——从在途表结清、只留可关闭的未确认结果行，7 秒不派生核对行也不再重查', async () => {
  for (const action of ['answer', 'ignore']) {
    const rig = await mountFeedbackRig();
    try {
      rig.replies[action] = (p) => ({ ok: true, value: receiptIdentity(action, p, { outcome: 'unconfirmed' }) });
      const receiptsBefore = rig.calls.receipts;
      assert.deepEqual(await rig.act(action), [false], `${action}：回调恰一次且为 false`);
      const opId = rig.sent[action].at(-1).operationId;
      const snap = rig.snap();
      assert.equal(snap.unconfirmedOps.some((record) => record.opId === opId), false,
        `${action}：服务端终局后从在途表结清（不占容量、不再重查）`);
      assert.equal(snap.suppressedKeys.size, 0, `${action}：防重投抑制解除（题已在服务端落定）`);
      const feedback = snap.accessFailures.find((entry) => entry.opId === opId);
      assert.ok(feedback !== undefined && feedback.unconfirmed === true && feedback.terminal === true,
        `${action}：落一条终局未确认反馈`);
      const expected = action === 'ignore' ? AF_ZH.skipUnconfirmed : AF_ZH.submitUnconfirmed;
      let view = rig.view();
      assert.deepEqual(view.notes.filter((note) => note.op === opId).map((note) => [note.kind, note.text, note.dismiss]),
        [['stopped', expected, true]], `${action}：只显示可关闭的未确认句`);
      assert.equal(view.notes.filter((note) => note.kind === 'checking').length, 0,
        `${action}：立即不出「正在核对结果」行`);
      const card = view.cards.get('b-shape/q1');
      assert.equal(card.submit.props['data-pending'], undefined, `${action}：按钮不再绑定在途操作`);
      // 7 秒后仍只有那一条可关闭行——服务端已终局，不能重新派生 locked 核对行。
      rig.advance(7000);
      view = rig.view();
      assert.deepEqual(view.notes.filter((note) => note.op === opId).map((note) => [note.kind, note.text, note.dismiss]),
        [['stopped', expected, true]], `${action}：7 秒后不派生核对行`);
      assert.equal(rig.calls.receipts, receiptsBefore, `${action}：不再发回执重查`);
      await rig.poll();
      assert.equal(rig.calls.receipts, receiptsBefore, `${action}：下一轮轮询也不重查已终局操作`);
      // 「知道了」只隐藏结果行，不恢复核对行。
      rig.model.actions.dismissAccessFailure(opId);
      await rig.settle();
      assert.equal(rig.view().notes.some((note) => note.op === opId), false,
        `${action}：结果行可关闭，收起后不回来`);
    } finally {
      rig.dispose();
    }
  }
});

hostTest('J25f-CLIENT-RECEIPT-UNCONFIRMED（ASK-LATE-DELIVERY-RECEIPT-01）：直回执丢失后重查读到服务端 unconfirmed——同样落终局、结清并只留可关闭结果行，不再重查', async () => {
  for (const action of ['answer', 'ignore']) {
    const rig = await mountFeedbackRig();
    try {
      rig.replies[action] = () => new Promise(() => {}); // 直回执悬挂：记录留在在途账本
      await rig.act(action);
      const opId = rig.sent[action].at(-1).operationId;
      assert.ok(rig.snap().unconfirmedOps.some((record) => record.opId === opId), `${action}：前置在途`);
      const expected = action === 'ignore' ? AF_ZH.skipUnconfirmed : AF_ZH.submitUnconfirmed;
      const receiptsBefore = rig.calls.receipts;
      const sent = rig.sent[action].at(-1);
      rig.remote.receipts = (_session, p) => {
        rig.calls.receipts += 1;
        return Promise.resolve({
          ok: true,
          value: {
            action: 'receipts', sessionId: 's1', generation: 7,
            receipts: { [opId]: { state: 'unconfirmed', receipt: receiptIdentity(action, sent, { outcome: 'unconfirmed' }) } }
          }
        });
      };
      await rig.poll();
      assert.equal(rig.calls.receipts, receiptsBefore + 1, `${action}：重查一次读到终局`);
      assert.equal(rig.snap().unconfirmedOps.some((record) => record.opId === opId), false,
        `${action}：回执终局同样从在途表结清`);
      const feedback = rig.snap().accessFailures.find((entry) => entry.opId === opId);
      assert.ok(feedback !== undefined && feedback.terminal === true, `${action}：落可关闭的终局未确认行`);
      const view = rig.view();
      assert.deepEqual(view.notes.filter((note) => note.op === opId).map((note) => [note.kind, note.text, note.dismiss]),
        [['stopped', expected, true]], `${action}：只显示可关闭的未确认句`);
      assert.equal(view.notes.filter((note) => note.kind === 'checking').length, 0, `${action}：不派生核对行`);
      await rig.poll();
      assert.equal(rig.calls.receipts, receiptsBefore + 1, `${action}：终局后不再重查`);
    } finally {
      rig.dispose();
    }
  }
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
// | E1 批过滤与到期点（open 且 now<expiresAt 才延） | 已结/expired 批被复活 ⇒ 到期放行被迟到翻案 |
// | E2 重挂定时器（撤旧挂新，ms=新剩余；分段封顶） | 元数据延了定时器没延 ⇒ 加时是假的 |
// | E3 提前触发哑火（真钟未到 → 重挂不结清） | 早触发把在窗批放行 ⇒ 加时无效 |
// | E4 服务接口 extend（单层包裹 {extended:n}） | 载荷/参数名漂移 ⇒ 宿主收双包裹 |
// | E5 跨会话隔离 | 会话 A 的加时平移会话 B 的批次 |
// | E6 出窗批返 0（不复活；新批照常全额计时） | 过窗加时 ⇒ 悬死批或新批继承错窗口 |
// | E7 客户端组头按钮（extend 裸传 + 失败面板顶报错 + 成功立即轮询） | 双动作按钮回潮、失败静默、期限显示滞后 |
// | E8 时钟调度边界（到期前不结、恰一次到期放行、重复投递哑火；extend 后按新剩余） | 武装 delay 与 expiresAt 脱钩 ⇒ 元数据正确行为错误 |

/**  中止形状断言（plain object，非 Error——按 code 判）。 */
const isAskAborted = (error) => error?.name === 'UserQuestionError' && error?.code === 'ASK_ABORTED';

/** 快配注入时钟（剩余与平移判据要有可推进的钟）。 */
function makeClock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms) => { now += ms; return now; } };
}

/**
 * 时钟调度替身：armed 项记 `dueAt = now + ms`，`advance()` 按到期序（同一时刻按
 * 武装序）触发**未撤销**项——「到期前不结、到期恰一次放行」两边界判据靠它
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

hostTest('E1b-EXTEND-TARGET-TIME（ASK-EXTEND-TARGET-TIME-021）：点击时批次快照收窄——点击后新接管的批次不被本次加时带上；旧客户端无快照按全部在窗批兼容', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const agent = fakeAgent('s-target');
  const pendingA = registry_take(rig, agent, 'q1');
  const allBatches = () => [...rig.registry.batches.values()].filter((b) => b.sessionId === 's-target');
  const [batchA] = allBatches();
  const expiresABefore = batchA.expiresAt;
  // 点击之后、请求抵达服务端之前：同会话新增批次 B。点击时的快照只含 A。
  const pendingB = registry_take(rig, agent, 'q2');
  const batches = allBatches();
  assert.equal(batches.length, 2, '前置：同会话两批都在窗');
  const batchB = batches.find((b) => b.batchId !== batchA.batchId);
  const expiresBBefore = batchB.expiresAt;
  const service = makeAskService({}, rig.registry);
  try {
    const opId = makeAskOperationId('t', 1_000_000);
    const first = await service.extend(envelopeOf(service, 'extend',
      { sessionId: 's-target', operationId: opId, targetBatchIds: [batchA.batchId] }));
    assert.equal(first.extended, 1, '只延长点击时已存在的那一批');
    assert.equal(batchA.expiresAt, expiresABefore + 7000, '点击时已在窗的批被延长');
    assert.equal(batchB.expiresAt, expiresBBefore, '点击后新接管的批次不被本次加时带上（修前红：两批都延长）');
    // 同 ID 同快照重放：只读原回执，不二次加时（操作账本摘要一致）。
    const replay = await service.extend(envelopeOf(service, 'extend',
      { sessionId: 's-target', operationId: opId, targetBatchIds: [batchA.batchId] }));
    assert.equal(replay.extended, 1, '同 ID 同快照重放读原回执');
    assert.equal(batchA.expiresAt, expiresABefore + 7000, '重放不二次加时');
    assert.equal(batchB.expiresAt, expiresBBefore, '重放不触及其他批');
    // 同 ID 异快照：享受操作账本身份边界保护，冲突拒绝且两批期限不变。
    await assert.rejects(
      service.extend(envelopeOf(service, 'extend',
        { sessionId: 's-target', operationId: opId, targetBatchIds: [batchB.batchId] })),
      (error) => error?.code === 'async-tools/operation-conflict');
    assert.equal(batchA.expiresAt, expiresABefore + 7000, '同 ID 异快照零执行（A 不变）');
    assert.equal(batchB.expiresAt, expiresBBefore, '同 ID 异快照零执行（B 不变）');
    // 重复 ID：按集合去重后执行一次（不视为异形拒绝——设计 §4.2 口径）。
    const duplicate = await service.extend(envelopeOf(service, 'extend',
      { sessionId: 's-target', targetBatchIds: [batchA.batchId, batchA.batchId] }));
    assert.equal(duplicate.extended, 1, '重复 ID 去重后只延长一次');
    assert.equal(batchA.expiresAt, expiresABefore + 14000, '重复 ID 不叠加');
    // 超限（4097 个非空字符串）：bad-envelope 零执行。
    await assert.rejects(
      service.extend(envelopeOf(service, 'extend',
        { sessionId: 's-target', targetBatchIds: Array.from({ length: 4097 }, (_, i) => 'b-' + i) })),
      (error) => error?.code === 'async-tools/bad-envelope');
    assert.equal(batchA.expiresAt, expiresABefore + 14000, '超限快照零执行（A 不变）');
    assert.equal(batchB.expiresAt, expiresBBefore, '超限快照零执行（B 不变）');
    // 旧客户端（无 targetBatchIds 字段）兼容口径：处理时全部在窗批都延长。
    const legacy = await service.extend(envelopeOf(service, 'extend', { sessionId: 's-target' }));
    assert.equal(legacy.extended, 2, '旧客户端无快照 → 处理时全部在窗批（兼容）');
    assert.equal(batchA.expiresAt, expiresABefore + 21000);
    assert.equal(batchB.expiresAt, expiresBBefore + 7000);
    // 异形快照按 bad-envelope 拒绝本次请求，零执行。
    await assert.rejects(
      service.extend(envelopeOf(service, 'extend',
        { sessionId: 's-target', targetBatchIds: ['ok', 42] })),
      (error) => error?.code === 'async-tools/bad-envelope');
    assert.equal(batchA.expiresAt, expiresABefore + 21000, '异形快照零执行');
  } finally {
    rig.registry.disposeAll();
    await assert.rejects(pendingA, isAskAborted);
    await assert.rejects(pendingB, isAskAborted);
  }
});

hostTest('E1c-EXTEND-CLICK-MS（ASK-EXTEND-TARGET-TIME-021）：点击时刻的加时时长随请求带到——服务端按它加时、点击后改设置不影响本次；旧客户端不带字段按处理时设置兼容；异形拒绝零执行；同 ID 换时长判 conflict', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const agent = fakeAgent('s-click');
  const pending = registry_take(rig, agent, 'q1');
  const [batch] = [...rig.registry.batches.values()].filter((b) => b.sessionId === 's-click');
  const expiresBefore = batch.expiresAt;
  const service = makeAskService({}, rig.registry);
  try {
    // 点击：面板上的设置是 30000 ms；点击后、请求抵达前用户把设置改成 9000。
    const opId = makeAskOperationId('t', 1_000_000);
    const click = service.extend(envelopeOf(service, 'extend',
      { sessionId: 's-click', operationId: opId, targetBatchIds: [batch.batchId], extendMs: 30000 }));
    rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 9000, agentLang: 'en' });
    const first = await click;
    assert.equal(first.extended, 1, '延长一批');
    assert.equal(batch.expiresAt, expiresBefore + 30000, '按点击时刻的时长加时（修前红：按处理时的 9000）');
    // 同 ID 同载荷重放：读原回执、不二次加时。
    const replay = await service.extend(envelopeOf(service, 'extend',
      { sessionId: 's-click', operationId: opId, targetBatchIds: [batch.batchId], extendMs: 30000 }));
    assert.equal(replay.extended, 1, '重放读原回执');
    assert.equal(batch.expiresAt, expiresBefore + 30000, '重放不二次加时');
    // 同 ID 换时长：conflict、零执行。
    await assert.rejects(
      service.extend(envelopeOf(service, 'extend',
        { sessionId: 's-click', operationId: opId, targetBatchIds: [batch.batchId], extendMs: 12000 })),
      (error) => error?.code === 'async-tools/operation-conflict');
    assert.equal(batch.expiresAt, expiresBefore + 30000, '同 ID 异时长零执行');
    // 异形（小数、0、负数、字符串、越界）：bad-envelope 零执行。
    for (const bad of [1.5, 0, -1, '30000', 2147483648, null]) {
      await assert.rejects(
        service.extend(envelopeOf(service, 'extend',
          { sessionId: 's-click', targetBatchIds: [batch.batchId], extendMs: bad })),
        (error) => error?.code === 'async-tools/bad-envelope', `extendMs=${String(bad)} 拒绝`);
    }
    assert.equal(batch.expiresAt, expiresBefore + 30000, '异形零执行');
    // 边界值：1 与 2^31-1 都受理。
    await service.extend(envelopeOf(service, 'extend', { sessionId: 's-click', extendMs: 1 }));
    assert.equal(batch.expiresAt, expiresBefore + 30001, '下界 1 受理');
    await service.extend(envelopeOf(service, 'extend', { sessionId: 's-click', extendMs: 2147483647 }));
    assert.equal(batch.expiresAt, expiresBefore + 30001 + 2147483647, '上界 2^31-1 受理');
    // 旧客户端（不带 extendMs）：处理时读设置（此刻 9000）。
    const legacy = await service.extend(envelopeOf(service, 'extend', { sessionId: 's-click', targetBatchIds: [batch.batchId] }));
    assert.equal(legacy.extended, 1, '旧客户端兼容');
    assert.equal(batch.expiresAt, expiresBefore + 30001 + 2147483647 + 9000, '旧客户端按处理时设置加时');
  } finally {
    rig.registry.disposeAll();
    await assert.rejects(pending, isAskAborted);
  }
});

hostTest('E1d-EXTEND-CLICKED-AT（ASK-EXTEND-TARGET-TIME-021）：点击时刻优先——点击前已接单但未轮询到的批也延长，点击后接单的批保持原期限；异形/过旧/超前拒绝零执行', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const agent = fakeAgent('s-clicked-at');
  const pendingA = registry_take(rig, agent, 'q1'); // 1_000_000 接单
  clock.advance(10);
  const pendingUnread = registry_take(rig, agent, 'q2'); // 1_000_010 接单——点击前已在等待，但面板还没轮询到
  clock.advance(10);
  const clickedAt = clock.now(); // 1_000_020
  clock.advance(10);
  const pendingPost = registry_take(rig, agent, 'q3'); // 点击之后才接单
  const batches = [...rig.registry.batches.values()].filter((batch) => batch.sessionId === 's-clicked-at');
  assert.equal(batches.length, 3, '前置：同会话三批（两批点击前、一批点击后）');
  const batchA = batches[0];
  const batchUnread = batches[1];
  const batchPost = batches[2];
  const beforeA = batchA.expiresAt;
  const beforeUnread = batchUnread.expiresAt;
  const beforePost = batchPost.expiresAt;
  const service = makeAskService({}, rig.registry);
  const opId = makeAskOperationId('t', clickedAt);
  try {
    // 点击时的面板快照只含 A（B 已接单但轮询迟滞未显示）。只靠快照会漏掉 B；
    // clickedAt 按接单时刻选择，B 必须一起延长。
    const first = await service.extend(envelopeOf(service, 'extend', {
      sessionId: 's-clicked-at', operationId: opId, targetBatchIds: [batchA.batchId],
      clickedAt, extendMs: 4000
    }));
    assert.equal(first.extended, 2, '点击前已在等待的两批都延长（修前红：B 不在快照内被漏掉）');
    assert.equal(batchA.expiresAt, beforeA + 4000, '点击时已显示的在窗批延长');
    assert.equal(batchUnread.expiresAt, beforeUnread + 4000, '点击前已接单但未轮询到的批同样延长');
    assert.equal(batchPost.expiresAt, beforePost, '点击后接单的批保持自己的初始期限（不被本次加时带到）');
    // 同 ID 同载荷重放：只读原回执，不二次加时。
    const replay = await service.extend(envelopeOf(service, 'extend', {
      sessionId: 's-clicked-at', operationId: opId, targetBatchIds: [batchA.batchId],
      clickedAt, extendMs: 4000
    }));
    assert.equal(replay.extended, 2, '同 ID 同载荷重放读原回执');
    assert.equal(batchA.expiresAt, beforeA + 4000, '重放不二次加时（A）');
    assert.equal(batchUnread.expiresAt, beforeUnread + 4000, '重放不二次加时（B）');
    // 同 ID 异 clickedAt：操作账本摘要冲突，零执行。
    await assert.rejects(
      service.extend(envelopeOf(service, 'extend', {
        sessionId: 's-clicked-at', operationId: opId, clickedAt: clickedAt + 1, extendMs: 4000
      })),
      (error) => error?.code === 'async-tools/operation-conflict');
    assert.equal(batchA.expiresAt, beforeA + 4000, '异 clickedAt 的同 ID 请求零执行');
    // 异形、过旧、超前：bad-envelope 拒绝且零执行。
    const guards = [
      ['非整数', 'soon'],
      ['小数', clickedAt + 0.5],
      ['非正', 0],
      ['过旧', clickedAt - 5 * 60 * 1000 - 1],
      ['超前超过容忍', clock.now() + 60_000 + 1]
    ];
    for (const [label, bad] of guards) {
      await assert.rejects(
        service.extend(envelopeOf(service, 'extend', {
          sessionId: 's-clicked-at', operationId: makeAskOperationId('t', clock.now()), clickedAt: bad, extendMs: 4000
        })),
        (error) => error?.code === 'async-tools/bad-envelope'
          && error.details?.action === 'extend' && error.details?.sessionId === 's-clicked-at',
        `${label} clickedAt 拒绝零执行`);
      assert.equal(batchA.expiresAt, beforeA + 4000, `${label}：A 不可变`);
      assert.equal(batchUnread.expiresAt, beforeUnread + 4000, `${label}：B 不可变`);
      assert.equal(batchPost.expiresAt, beforePost, `${label}：点击后批次不可变`);
    }
    // 旧客户端（无 clickedAt）：仍按快照收窄——快照内批延长，快照外批不动。
    const legacy = await service.extend(envelopeOf(service, 'extend', {
      sessionId: 's-clicked-at', targetBatchIds: [batchA.batchId], extendMs: 1000
    }));
    assert.equal(legacy.extended, 1, '旧客户端无 clickedAt：按快照兼容口径');
    assert.equal(batchA.expiresAt, beforeA + 5000, '快照内批按旧口径延长');
    assert.equal(batchUnread.expiresAt, beforeUnread + 4000, '旧口径不触达快照外的批');
    assert.equal(batchPost.expiresAt, beforePost, '旧口径也不触达点击后批');
  } finally {
    rig.registry.disposeAll();
    await assert.rejects(pendingA, isAskAborted);
    await assert.rejects(pendingUnread, isAskAborted);
    await assert.rejects(pendingPost, isAskAborted);
  }
});

hostTest('E1e-EXTEND-CLIENT-CLOCK（ASK-EXTEND-TARGET-TIME-021）：点击时刻按服务端钟估算——客户端钟快 30 秒（窗内偏差），点击后新接单的批不被本次加时带上', async () => {
  // 服务端钟比本机慢 30 秒（本机快，仍在 60 秒容忍窗内）：直接用 Date.now()
  // 会把点击时刻报成服务端 30 秒后的未来，点击后新批的 receivedAt 落在这个
  // 未来值之前，被误算进本次加时。客户端已从 state 读数拿到 serverNow/fetchedAt，
  // 点击时刻改用 serverNow + 本地经过时间。
  const serverNowAtFetch = AF_REAL_NOW() - 30_000;
  const clock = makeClock(serverNowAtFetch);
  const rig = makeRegistry({ timeoutMs: 60_000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 60_000, askExtendMs: 7000, agentLang: 'en' });
  const agent = fakeAgent('s1');
  const pendingA = registry_take(rig, agent, 'q1'); // 服务端 now 接单
  clock.advance(10);
  const pendingB = registry_take(rig, agent, 'q2'); // 点击前已接单、面板已见
  const serverNow = clock.now();
  const service = makeAskService({}, rig.registry);
  const items = rig.registry.stateItems().items.map((row) => ({ ...row, sessionGeneration: 'fixture' }));
  const client = await mountFeedbackRig((r) => {
    r.stateValue = {
      serverNow, items, generation: service.generation,
      scopes: [{ sessionId: 's1', sessionGeneration: 'fixture' }],
      capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL }
    };
    r.replies.extend = (p) => ({ ok: true, value: {
      action: 'extend', generation: p.generation, operationId: p.operationId,
      sessionId: p.sessionId, extended: 2
    } });
  });
  try {
    client.advance(30_000); // 本机走过 30 秒；服务端钟同步走 30 秒（见下）
    await client.act('extend');
    const sent = client.sent.extend.at(-1);
    assert.equal(sent.clickedAt, serverNow + 30_000,
      '点击时刻按服务端钟估算（修前红：裸 Date.now() 比服务端快 30 秒）');
    // 服务端走到点击时刻；随后才接单的新批 receivedAt 晚于 clickedAt。
    clock.advance(sent.clickedAt - clock.now());
    const batches = [...rig.registry.batches.values()].filter((batch) => batch.sessionId === 's1');
    const [batchA, batchB] = batches;
    const beforeA = batchA.expiresAt;
    const beforeB = batchB.expiresAt;
    clock.advance(1);
    const pendingC = registry_take(rig, agent, 'q3');
    const batchC = [...rig.registry.batches.values()].find((batch) => batch.sessionId === 's1' && batch !== batchA && batch !== batchB);
    assert.ok(batchC.receivedAt > sent.clickedAt, '前置：点击后新批接单时刻晚于 clickedAt');
    const beforeC = batchC.expiresAt;
    const receipt = await service.extend(envelopeOf(service, 'extend', {
      sessionId: 's1', operationId: makeAskOperationId('t', clock.now()),
      targetBatchIds: sent.targetBatchIds, clickedAt: sent.clickedAt, extendMs: sent.extendMs
    }));
    assert.equal(receipt.extended, 2, '点击前两批延长（修前红：裸本地钟把点击后批也算进来）');
    assert.equal(batchA.expiresAt, beforeA + sent.extendMs, '点击前批 A 延长');
    assert.equal(batchB.expiresAt, beforeB + sent.extendMs, '点击前批 B 延长');
    assert.equal(batchC.expiresAt, beforeC, '点击后接单的新批保持原期限');
    rig.registry.disposeAll();
    await assert.rejects(pendingA, isAskAborted);
    await assert.rejects(pendingB, isAskAborted);
    await assert.rejects(pendingC, isAskAborted);
  } finally {
    client.dispose();
    rig.registry.disposeAll();
  }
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

  // 走到新到期点 → 正常到期放行（延长后的窗口真实生效）。
  clock.advance(5000 - 1000 + 7000);
  rig.timer.fire(rig.timer.armed.length - 1);
  const answers = await pending;
  assert.equal(answers.answers.length, 0, '延长后按新到期点恰一次结清（整批未答＝空答案集）');
  assert.equal(batch.phase, 'expired');
});

hostTest('E4：服务接口 extend——submission.sessionId 裸传、回执 {extended:n} 单层包裹', async () => {
  const clock = makeClock();
  const rig = makeRegistry({ timeoutMs: 5000, clock: clock.now });
  rig.setSnapshot({ askTakeover: true, askTimeoutMs: 5000, askExtendMs: 7000, agentLang: 'en' });
  const fakeReflectCtx = { reflect: { provide() {} } };
  const service = makeAskService(fakeReflectCtx, rig.registry);
  const agent = fakeAgent('session-e4');
  const pending = registry_take(rig, agent, 'q1');

  // extend 是查询形回执（不是 outcome 形）：单层包裹＋身份回显（动作名＋世代＋
  // operationId＋sessionId——envelope 合同全回显；操作 ID 带创建时刻，落在假钟
  // 受理窗内）。
  const opE4 = makeAskOperationId('t', 1_000_000);
  const first0 = await service.extend(envelopeOf(service, 'extend', { sessionId: agent.id, operationId: opE4 }));
  assert.deepEqual(first0,
    { action: 'extend', generation: service.generation, operationId: opE4, sessionId: agent.id, extended: 1 });
  // 无匹配批 → extended:0 仍是成功回执（不是错误——窗口外点击是合法现场）；
  // 跨会话键与会话键同判（extend 的组键即 sessionId）。
  const empty = await service.extend(envelopeOf(service, 'extend', { sessionId: 'no-such-session' }));
  assert.deepEqual(empty,
    { action: 'extend', generation: service.generation, operationId: empty.operationId, sessionId: 'no-such-session', extended: 0 });

  // 同 operationId 去重（设计 §4.2/§4.3：统一操作账本）：重放同一操作按原样返回
  // 首次回执（含原始世代），不二次加时——「验证服务端同 ID 去重后才可重放」由此成立。
  const batch = [...rig.registry.batches.values()].find((b) => b.questions.has('q1'));
  clock.advance(1000);
  const opDedupe = makeAskOperationId('t', clock.now());
  const first = await service.extend(envelopeOf(service, 'extend', { sessionId: agent.id, operationId: opDedupe }));
  assert.equal(first.extended, 1, '去重首击照常真实加时（+7000）');
  assert.equal(batch.expiresAt, 1_000_000 + 5000 + 7000 + 7000, '到期点 += 7000');
  clock.advance(1000);
  const replay = await service.extend(envelopeOf(service, 'extend', { sessionId: agent.id, operationId: opDedupe }));
  assert.deepEqual(replay, first, '同 operationId 重放 = 首次回执逐字（含原始世代，不二次加时）');
  assert.equal(batch.expiresAt, 1_000_000 + 5000 + 7000 + 7000, '重放不移动到期点（未二次加时）');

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

  // B 按原窗口到期放行（A 的加时不推迟 B）。A 的原装 timer 在 B 之前武装且
  // 已被撤销——真钟 1_005_000 时误触发它只会哑火重挂（E3 口径），不影响 B。
  clock.advance(5000);
  rig.timer.fire(1);
  const answersB = await pendingB;
  assert.equal(answersB.answers.length, 0, 'B 按原窗口放行（整批未答＝空答案集）');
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

hostTest('E8：时钟调度边界——到期前不结、恰一次到期放行、重复投递哑火；extend 后按新剩余到期', async () => {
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
  assert.equal(answers1.answers.length, 0, '到期恰一次结清（整批未答＝空答案集）');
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
  assert.equal(answers3.answers.length, 0, '批 3 空答案集（兑现观察）');
});

test('E7：客户端组头延长按钮——extend 裸传 {sessionId}＋批次快照、失败在会话组报错、成功立即轮询', async () => {
  fixtureScopes.clear();
  for (const id of ["s-ext"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {}
  });
  // J19 同款骨架：关闭态构造（跳过构造期首询）→ 注入开启 → 直接渲染 AskList。
  let snap = { status: 'ready', value: {}, user: {} };
  let scopeListener = null;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListener = fn; return () => {}; },
    mutate: async () => true
  };
  const extendCalls = [];
  const stateCalls = [];
  let extendResult = 'identity-ok';
  let generation = 5;
  const remoteNs = {
    state: (...args) => {
      stateCalls.push(args);
      return Promise.resolve({ ok: true, value: {
        serverNow: 10_000, generation, capabilities: { operations: 1, receipts: 1 },
        items: [
          { batchId: 'B1', sessionId: 's-ext', questionId: 'q1', question: '题目', options: [], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open' }
        ]
      } });
    },
    // 'reject' 哨兵模拟 RPC 拒绝（响应丢失——服务端可能已执行）；成功腿回声
    // 身份（§4.3：身份不符判未确认）；'identity-reject' 是账本档拒绝的真实形态
    // （details 回显封套四项＋目标）。
    extend: (...args) => {
      extendCalls.push(args);
      const p = args[0] ?? {};
      return extendResult === 'reject'
        ? Promise.reject(new Error('response lost'))
        : extendResult === 'identity-ok'
          ? Promise.resolve({ ok: true, value: { action: 'extend', generation: p.generation, operationId: p.operationId, sessionId: p.sessionId, extended: 1 } })
          : extendResult === 'identity-reject'
            ? Promise.resolve({ ok: false, error: {
              code: 'async-tools/operation-capacity',
              message: '[async-tools] operation ledger for this session is at capacity; nothing was executed for extend',
              details: { action: 'extend', generation: p.generation, operationId: p.operationId, sessionId: p.sessionId, scope: 'session' }
            } })
            : Promise.resolve(extendResult);
    }
  };
  const ctx = { configForms: { get: () => scope }, remote: {}, uiWorkspace: { openSession() {} } };
  const model = product.createAskModel(ctx, remoteNs);
  snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  scopeListener();
  // 开启后的首询完成（能力标记与 B1 条目进快照）后再交互——写契约能力先于任何
  // mutation（ASK-SUBMISSION-SCOPE-01）。
  await Promise.resolve();
  await Promise.resolve();
  const renderComp = (fn) => react.render(fn);

  // ① 组头恰一个「增加等待时间」按钮（类名 + aria-label；暂停/恢复按钮不回潮）。
  const panel = renderComp(() => product.AskList({ ask: model }));
  const group = panel.children.find((child) => child?.props?.className === 'ats-ask-group');
  assert.ok(group !== undefined, '分组渲染在场');
  const head = group.children.find((child) => child?.props?.className === 'ats-ask-grouphead');
  assert.ok(head !== undefined, '组头在场');
  const toggles = head.children.filter((child) => child?.props?.className === 'ats-ask-extend'
    || child?.props?.className === 'ats-ask-pause' || child?.props?.className === 'ats-ask-resume');
  assert.equal(toggles.length, 1, '组头恰一个动作按钮');
  assert.equal(toggles[0].props.className, 'ats-ask-extend', '动作按钮是延长（暂停/恢复已随需求移除）');
  assert.equal(toggles[0].props['aria-label'], product.DICTIONARIES.en['ask.extend'], 'aria-label 同步延长语义（无障碍侧）');

  // ② 点击 → remote.extend({sessionId}) 裸传（位置参数 = 载荷本身）+ 成功立即轮询。
  const stateCallsBefore = stateCalls.length;
  toggles[0].props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(extendCalls.length, 1, 'extend 恰一次');
  const sentExtend = extendCalls[0][0];
  assert.equal(sentExtend.action, 'extend', '载荷带动作名（§4.3 身份核对）');
  assert.equal(sentExtend.sessionId, 's-ext', '组键 sessionId 裸传');
  assert.ok(typeof sentExtend.operationId === 'string' && sentExtend.operationId.length > 0, 'operationId 每次新生成（位置参数 = 载荷本身）');
  assert.deepEqual(sentExtend.targetBatchIds, ['B1'],
    '点击时在窗批次的身份快照随请求带上（ASK-EXTEND-TARGET-TIME-021：供旧服务端求交）');
  assert.ok(Number.isSafeInteger(sentExtend.clickedAt) && sentExtend.clickedAt > 0
    && sentExtend.clickedAt <= Date.now(),
    '点击时刻随请求带上（同机同钟；新服务端据此选择点击时仍在等待的批）');
  assert.ok(stateCalls.length > stateCallsBefore, '成功 → 立即补一次轮询（新期限经 serverNow 校准显示）');
  assert.equal(model.store.getSnapshot().callFailed, null, '同一操作已对账后无残留提示');

  // ③ 失败路径（失败三分）：回执 ok:false 带 error 对象且回显本次操作身份是宿主
  // **明确拒绝** → callFailed='extendRejected'，结果在所属会话组显示（需求 §4.3：
  // 不放在面板顶、不假报加时成功、不用作答族起句）。
  extendResult = 'identity-reject';
  toggles[0].props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extendRejected', "明确拒绝 → callFailed='extendRejected'（与未确认档分开）");
  const panel2 = renderComp(() => product.AskList({ ask: model }));
  assert.equal(panel2.children.find((child) => child?.props?.className === 'ats-ask-failed'), undefined,
    '加时结果不在面板顶出行');
  const noticeOf = (panel) => {
    const out = [];
    const walk = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (String(node.props?.className ?? '').split(' ').includes('ats-ask-note')
        && String(node.props?.['data-note-kind'] ?? '').startsWith('extend')) out.push(node);
      walk(node.children);
    };
    walk(panel);
    return out;
  };
  const deniedNotices = noticeOf(panel2);
  assert.equal(deniedNotices.length, 1, '明确拒绝在所属会话组恰一行');
  assert.equal(String(deniedNotices[0].children[0]).trim(),
    product.DICTIONARIES.en['ask.extendDenied'] + ' ' + product.DICTIONARIES.en['ask.extendDeniedHint'],
    '明确拒绝用专属文案 ask.extendDenied＋复查出路 hint（会话组内）');
  // ④ 未确认路径：RPC 拒绝（响应丢失，执行与否未知）→ 'extend' 档。
  extendResult = 'reject';
  toggles[0].props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(model.store.getSnapshot().callFailed, 'extend', "RPC 拒绝 → callFailed='extend'（未收到确认档）");

  // ⑤ 同会话未确认加时在册 → 按钮锁定（aria-disabled，标签不变）＋动作层拒绝
  //    （设计 §4.3「禁止无证据新加时」）：前一次可能已生效，新 opId 会再次
  //    累加——不发请求。
  {
    const panelBlocked = renderComp(() => product.AskList({ ask: model }));
    const headBlocked = panelBlocked.children.find((child) => child?.props?.className === 'ats-ask-group')
      .children.find((child) => child?.props?.className === 'ats-ask-grouphead');
    const extendBlocked = headBlocked.children.find((child) => child?.props?.className === 'ats-ask-extend');
    // ASK-ACTION-FEEDBACK-01：在途锁用 aria-disabled 表达，不用原生 disabled。
    assert.equal(extendBlocked.props['aria-disabled'], 'true', '未确认加时在册 → 延长按钮锁定（无证据不新加时）');
    assert.equal(extendBlocked.props.disabled, false, '锁定不用原生 disabled');
    assert.equal(extendBlocked.props['aria-label'], product.DICTIONARIES.en['ask.extend'], '标签仍是动作名称');
    const callsBefore = extendCalls.length;
    let blocked = null;
    model.actions.extendSession('s-ext', (ok) => { blocked = ok; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(blocked, false, '动作层同样拒绝（平台层禁用不是唯一防线）');
    assert.equal(extendCalls.length, callsBefore, '不发新请求（零副作用）');
  }
  // ⑥ 世代更替收尾在册加时（恢复路径）：state 推进世代 → 旧代未决 extend 落
  // stale 终局 → 按钮恢复可用、动作恢复发送。③-b（网关层错误档）随后真实发出。
  generation = 6;
  extendResult = { ok: false, error: { code: 'gateway/internal' } };
  await intervals[0]();
  await Promise.resolve();
  await Promise.resolve();
  const panelFreed = renderComp(() => product.AskList({ ask: model }));
  const headFreed = panelFreed.children.find((child) => child?.props?.className === 'ats-ask-group')
    .children.find((child) => child?.props?.className === 'ats-ask-grouphead');
  const extendFreed = headFreed.children.find((child) => child?.props?.className === 'ats-ask-extend');
  assert.equal(extendFreed.props['aria-disabled'], undefined, '换代收尾后按钮恢复（终局解除在册态）');
  const callsBefore6 = extendCalls.length;
  extendFreed.props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(extendCalls.length, callsBefore6 + 1, '恢复后点击真实发出');
  assert.equal(model.store.getSnapshot().callFailed, 'extend', "无身份 error → callFailed='extend'（不冒充明确拒绝）");

  model.dispose();
});

/** E 族快配：makeRegistry 不返回 take 便捷（与旧 K 族直呼 registry.take 同一形状）。 */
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
  fixtureScopes.clear();
  for (const id of ["s"]) fixtureScopes.add(id);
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
  fixtureScopes.clear();
  for (const id of ["s"]) fixtureScopes.add(id);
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

  // ④ 失败迟到不跨代：开启期再发一读（C 在途），关闭后 C 失败返回——
  // 旧代失败不立 callFailed:'state'。
  await intervals[1].fn();
  await flush();
  assert.equal(pending.length, 3, '开启期第二读在途');
  setSnap(DISABLED);
  await flush();
  pending[2](undefined);
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.callFailed, null, "关闭后的迟到失败不立 callFailed='state'");

  // ⑤ 卸载：重开、首查 D 在途，dispose 后 D 成功返回——零写入。④ 的关闭
  // 已把 serverNow／items 清零，这里是「卸载后不得再被回执改写」的基线。
  setSnap(ENABLED);
  await flush();
  assert.equal(pending.length, 4, '重开即首查（dispose 前）');
  model.dispose();
  pending[3]({ ok: true, value: { serverNow: 500, items: [{ batchId: 'AFTER-DISPOSE', questionId: 'q4', sessionId: 's' }] } });
  await flush();
  s = model.store.getSnapshot();
  assert.equal(s.serverNow, 0, '卸载后的迟到成功回执零写入（保持关闭清零后的基线）');
  assert.equal(s.items.length, 0, '题目不被卸载后的回执改写');
  assert.equal(s.callFailed, null, '卸载后的回执不立失败旗标');
});

// ---------------------------------------------------------------------------
// 新题温和提醒（ASK-ANNOUNCE-01，需求 §4.2 新题温和提醒）：复合键集合差的
// 播报、代际配合、失败恢复、生命周期、两语冻结、AskAnnouncer 树形状与
// wireAskSeats 接线。
// ---------------------------------------------------------------------------

test('J50：新题温和提醒——首查合并计数、增量、乱序/旧代、失败恢复、生命周期、两语冻结', async () => {
  fixtureScopes.clear();
  for (const id of ["s1"]) fixtureScopes.add(id);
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
  const zhText = product.DICTIONARIES.zh['ask.announceNew'];
  const enText = product.DICTIONARIES.en['ask.announceNew'];

  const model = product.createAskModel(ctx, remoteNs);
  await flush();

  // J1 首查合并：3 题合成一条数量播报（zh 档）；同 items 再读 announce 引用不变。
  pending[0]({ ok: true, value: { serverNow: 10_000, items: [it('b1', 'q1'), it('b1', 'q2'), it('b1', 'q3')] } });
  await flush();
  let announce = model.store.getSnapshot().announce;
  assert.ok(announce !== null, '首查生成播报（重载/重开视角：在场待答都是新事实）');
  assert.equal(announce.text, zhText.replace('{题数}', '3'), '3 题合并成一条（zh 词典值）');
  assert.equal(announce.seq, 1, '播报序号从 1 起');
  await intervals[0].fn();
  await flush();
  pending[1]({ ok: true, value: { serverNow: 10_500, items: [it('b1', 'q1'), it('b1', 'q2'), it('b1', 'q3')] } });
  await flush();
  assert.equal(model.store.getSnapshot().announce, announce, '同 items 重复轮询：announce 引用不变（DOM 文本不变，不重播）');

  // J2 增量：新 batchId 两题到达→只播增量 2，旧题不重播。
  await intervals[0].fn();
  await flush();
  pending[2]({ ok: true, value: { serverNow: 11_000, items: [it('b1', 'q1'), it('b2', 'q4'), it('b2', 'q5')] } });
  await flush();
  announce = model.store.getSnapshot().announce;
  assert.equal(announce.text, zhText.replace('{题数}', '2'), '增量只计新键（2），已播旧题不重播');
  assert.equal(announce.seq, 2, '播报序号递增');

  // J3 乱序：同代较旧回执后到→代际检查丢弃，不产生播报、不把旧键漏进已播集合。
  await intervals[0].fn();
  await flush(); // pending[3]（seq 较旧）在途
  await intervals[0].fn();
  await flush(); // pending[4]（seq 较新）发出——后发先回，先兑现较新回执
  pending[4]({ ok: true, value: { serverNow: 12_000, items: [it('b1', 'q1'), it('b2', 'q4'), it('b2', 'q5')] } });
  await flush();
  const beforeStale = model.store.getSnapshot().announce;
  pending[3]({ ok: true, value: { serverNow: 11_500, items: [it('b0', 'q0'), it('b2', 'q4'), it('b2', 'q5')] } });
  await flush();
  assert.equal(model.store.getSnapshot().announce, beforeStale, '较旧回执被代际检查丢弃：无新播报');
  // 旧键 b0/q0 未被旧回执漏进已播集合——下一次合法读取仍会把它当新题播报。
  await intervals[0].fn();
  await flush();
  pending[5]({ ok: true, value: { serverNow: 12_500, items: [it('b0', 'q0'), it('b2', 'q4'), it('b2', 'q5')] } });
  await flush();
  assert.equal(model.store.getSnapshot().announce.text, zhText.replace('{题数}', '1'), '旧键未被乱序回执吞掉（漏进已播集合会这里少播）');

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
  announce = model.store.getSnapshot().announce;
  assert.equal(announce.text, zhText.replace('{题数}', '1'), '恢复后只播断线期间新增（b3/q6），断线前旧题不重播');

  // J6 两语与冻结：切 en 后已冻结 text 不重写；下一次新键才用新语言。
  setSnap({ status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar', uiLang: 'en' }, user: {} });
  const frozen = model.store.getSnapshot().announce;
  assert.equal(frozen.text, zhText.replace('{题数}', '1'), '语言切换不重写已冻结文本（不触发旧消息重播）');
  await intervals[0].fn();
  await flush();
  pending[8]({ ok: true, value: { serverNow: 14_000, items: [it('b0', 'q0'), it('b2', 'q4'), it('b2', 'q5'), it('b3', 'q6'), it('b4', 'q7')] } });
  await flush();
  announce = model.store.getSnapshot().announce;
  assert.equal(announce.text, product.DICTIONARIES.en['ask.announceNewOne'],
    '新键播报用切换后的语言（en 词典值；计数 1 走单数变体键 announceNewOne，5.7.7）');

  // J5 生命周期：关闭→announce 置空、已播集合清空；重开首查重新播报；旧代迟到回执不播。
  const openPending = pending.length;
  await intervals[0].fn();
  await flush(); // 旧代在途回执（关闭后到达）
  setSnap({ status: 'ready', value: { askTakeover: false }, user: {} });
  assert.equal(model.store.getSnapshot().announce, null, '关闭清空播报（区域文本不残留失效消息）');
  pending[openPending]({ ok: true, value: { serverNow: 15_000, items: [it('b9', 'q9')] } });
  await flush();
  assert.equal(model.store.getSnapshot().announce, null, '旧代迟到成功回执不产生播报（代际检查先拒）');
  setSnap({ status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar', uiLang: 'zh' }, user: {} });
  await flush();
  pending[openPending + 1]({ ok: true, value: { serverNow: 16_000, items: [it('b1', 'q1'), it('b2', 'q4')] } });
  await flush();
  announce = model.store.getSnapshot().announce;
  assert.equal(announce.text, zhText.replace('{题数}', '2'), '重开首查按首查口径重新播报（已播集合已清空）');
  assert.ok(announce.seq > 4, '播报序号跨生命周期单调递增');
  model.dispose();
});

test('J51：AskAnnouncer 树形状——两个常驻 role=status 区域（新题计数／操作结果）＋polite＋atomic＋视觉隐藏类、零宽空格交替、无渲染门槛', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
  // 手工快照模型：Announcer 只读 store（subscribe/getSnapshot），不碰 actions。
  const makeModel = (announce, resultAnnounce = null) => ({
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({
        enabled: false, seat: 'sidebar', uiLang: 'auto', serverNow: 0, fetchedAt: 0,
        items: [], callFailed: null, answerRejectReason: null,
        lostAnswers: [], undelivered: [], announce, resultAnnounce
      })
    },
    locale: null
  });
  // ASK-ACTION-FEEDBACK-01（设计 §3.9）：Fragment 里两个常驻区域——新题计数区
  // 与操作结果区（data-ask-live="result"）。
  const regionsOf = (model) => react.render(() => product.AskAnnouncer({ ask: model })).children;
  const assertRegion = (region, label) => {
    assert.equal(region.type, 'span', `${label}：区域在场（不设渲染门槛）`);
    assert.equal(region.props.className, 'ats-ask-sr', `${label}：视觉隐藏类在身`);
    assert.equal(region.props.role, 'status', `${label}：role=status（隐含 polite/atomic）`);
    assert.equal(region.props['aria-live'], 'polite', `${label}：显式 polite（温和提醒：不打断当前朗读）`);
    assert.equal(region.props['aria-atomic'], 'true', `${label}：显式 atomic（整条朗读，不半句拼接）`);
  };

  // 关态（enabled=false、无题目——askHasFace=false）仍渲染本体：区域不设门槛。
  const empty = regionsOf(makeModel(null));
  assert.equal(empty.length, 2, '两个常驻区域');
  const [count, result] = empty;
  assertRegion(count, '新题计数区');
  assertRegion(result, '操作结果区');
  assert.equal(result.props['data-ask-live'], 'result', '操作结果区带 data-ask-live="result"');
  assert.equal(String(count.children), '', 'announce=null 时新题区 children 为空');
  assert.equal(String(result.children), '', 'resultAnnounce=null 时结果区 children 为空');

  const a1 = regionsOf(makeModel({ text: '待答问题新增 1 题', seq: 1 }))[0];
  const a2 = regionsOf(makeModel({ text: '待答问题新增 1 题', seq: 2 }))[0];
  assert.equal(String(a1.children), '待答问题新增 1 题', 'text 进 children');
  assert.equal(String(a2.children), '待答问题新增 1 题\u200B', '连续同文按 seq 奇偶交替追加零宽空格（文本恒有差异）');
  assert.notEqual(String(a1.children), String(a2.children), '两次同文播报的 DOM 文本不同（部分读屏才重播）');
  const r1 = regionsOf(makeModel(null, { text: '回答已提交。', seq: 1 }))[1];
  const r2 = regionsOf(makeModel(null, { text: '回答已提交。', seq: 2 }))[1];
  assert.equal(String(r1.children), '回答已提交。', '结果区文本进 children');
  assert.equal(String(r2.children), '回答已提交。\u200B', '结果区同样按 seq 奇偶交替追加零宽空格');
});

test('J52：wireAskSeats 接线——overlay 槽注册返回 Fragment[AskAnnouncer, AskOverlaySeat]，与座位态解耦', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  let snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} };
  const scopeListeners = [];
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => { scopeListeners.push(fn); return () => {}; },
    mutate: async () => true
  };
  const registrations = [];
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
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': askRemoteNs, agentPresets: fakeAgentPresets } }),
    locale: { register: () => () => {} },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    effect: (fn) => { const off = fn(); return () => off?.(); },
    uiWorkspace: { openSession() {} }
  };
  product.apply(ctx);
  await Promise.resolve();
  await Promise.resolve();
  const overlayReg = registrations.find((reg) => reg.meta.name === 'shell.overlay' && reg.meta.id === 'async-tools-ask');
  assert.ok(overlayReg !== undefined, 'overlay 槽注册经 apply 生效');
  // sidebar 座位态（面板不渲染的收起形态）下取注册渲染函数：Fragment 首子即播报区域。
  const frag = overlayReg.renderFn();
  assert.equal(frag.type, react.Fragment, 'overlay 注册返回 Fragment');
  assert.equal(frag.children[0].type, product.AskAnnouncer, 'Fragment 首子＝AskAnnouncer（不设座位/收起门槛）');
  assert.equal(frag.children[1].type, product.AskOverlaySeat, 'Fragment 次子＝AskOverlaySeat（座位本体照旧）');
  // sidebar.footer.action 注册不受影响（label 闭包 + 座位本体）。
  const sidebarReg = registrations.find((reg) => reg.meta.name === 'sidebar.footer.action' && reg.meta.id === 'async-tools-ask');
  assert.ok(sidebarReg !== undefined && typeof sidebarReg.meta.label === 'function', 'sidebar 座位注册并存且 label 闭包不变');
  assert.equal(sidebarReg.renderFn().type, product.AskSidebarSeat, 'sidebar 注册仍渲染座位本体');
});

// ---------------------------------------------------------------------------
// 组合期提交限制（ASK-IME-SUBMIT-01，需求 §4.2.4 组合期提交限制）：每题组合
// 状态、平台层 disabled、submit 复查、compositionend/onBlur 复位与重校验、
// 不答隔离、多题隔离、多选组合期、blur 单独复位。
// ---------------------------------------------------------------------------

test('J53：组合期提交限制——置位/拦截/复查/复位/重校验/不答隔离/多选组合期/blur 复位', async () => {
  fixtureScopes.clear();
  for (const id of ["s"]) fixtureScopes.add(id);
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
      jump() {}, dismissLost() {}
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
  assert.equal(reason()?.children[0], 'ask.imeBlocked', '就近原因=输入法组合中（优先于有效性档）');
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
  // J11b 无效恢复档：组合结束后空白自定义→disabled＋customBlankInline；无选择→needSelect。
  customInput().props.onChange({ target: { value: ' ' } });
  assert.equal(submitBtn().props.disabled, true, '组合结束后空白自定义：按有效性禁用');
  assert.equal(reason()?.children[0], 'ask.customBlankInline', '就近原因回到有效性档：自定义空白');
  customInput().props.onClick(); // 重新选中后清空
  customInput().props.onChange({ target: { value: '' } });
  react.render(() => product.AskItem({ item: single, t, ask, serverNow: 0, fetchedAt: 0 }));
  assert.equal(submitBtn().props.disabled, true, '新实例无选择：禁用');
  assert.equal(reason()?.children[0], 'ask.needSelect.one', '就近原因：需要选择答案');

  // ── J12 不答隔离 ───────────────────────────────────────────────────────
  const skipCase = { ...base, questionId: 'q2', multiSelect: false, options: [{ label: 'a' }] };
  react.render(() => product.AskItem({ item: skipCase, t, ask, serverNow: 0, fetchedAt: 0 }));
  customInput().props.onChange({ target: { value: '组合中不答' } });
  customInput().props.onCompositionStart();
  assert.notEqual(skipBtn().props.disabled, true, '「不答」不受组合位置 disabled（仅既有 busy 拦截）');
  skipBtn().props.onClick();
  assert.deepEqual(ignored, ['q2'], '组合中可直接不答该题（提交限制不管忽略入口）');

  // ── J15 多选（预设＋自定义）组合期（评审 M2 补）────────────────────────
  const multi = { ...base, questionId: 'q3', multiSelect: true, options: [{ label: 'a' }, { label: 'b' }] };
  react.render(() => product.AskItem({ item: multi, t, ask, serverNow: 0, fetchedAt: 0 }));
  opts()[0].props.onClick(); // 已选预设 a
  customInput().props.onChange({ target: { value: '多选自定义' } });
  assert.equal(submitBtn().props.disabled, false, '前置：预设＋有效自定义可提交');
  customInput().props.onCompositionStart();
  assert.equal(submitBtn().props.disabled, true, '多选组合期：整题禁提交（disabled 是题级判定）');
  assert.equal(reason()?.children[0], 'ask.imeBlocked', '多选组合期就近原因');
  submitBtn().props.onClick();
  assert.equal(submitted.filter((s) => s.custom === '多选自定义').length, 0, '多选组合中被拒动作零调用');
  customInput().props.onCompositionEnd();
  assert.equal(submitBtn().props.disabled, false, '组合结束：「预设＋有效自定义」恢复可提交');
  submitBtn().props.onClick();
  assert.deepEqual(submitted[submitted.length - 1], { selected: [0], custom: '多选自定义' },
    '多选组合结束后提交：预设与自定义并列进载荷');

  // ── J16 blur 单独复位（评审 M3 补：历史引擎失焦不派发 compositionend）──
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
  assert.match(zh['ask.imeBlocked'], /输入法/, 'zh ask.imeBlocked 含输入法组合语义');
  assert.doesNotMatch(zh['ask.imeBlocked'], /compos|ref|state|IME/i, 'zh 不含内部术语');
  assert.match(en['ask.imeBlocked'], /composing/i, 'en ask.imeBlocked 含 composition 语义');
  assert.match(zh['ask.announceNew'], /新增 \{题数\} 个待答问题/, 'zh ask.announceNew 数量句式（5.7.7 原文）');
  assert.match(en['ask.announceNew'], /\{题数\} new questions/, 'en ask.announceNew 数量句式（复数形态；单数另有 announceNewOne）');
  assert.equal(en['ask.announceNewOne'], '1 new question', 'en 单数变体键（zh 侧注册同值键保键集相等）');
});

// ASK-UI-REJECTION-LANG：真实服务拒绝 → gateway 错误字段 → 客户端模型 → 面板。
// 传输替身遵循宿主 rpcFailure / rebuiltFailure 契约；JSON 往返避免误用 Error
// 未序列化的附加属性。原因来自真实 answer()，不由界面替身预设。
for (const [uiLang, agentLang] of [['zh', 'en'], ['en', 'zh']]) {
  hostTest(`ASK-UI-REJECTION-LANG：uiLang=${uiLang} / agentLang=${agentLang} 两条语言通道独立`, async () => {
    const { RemoteError, remoteErrorOf } = await import('@deepseek-ai/dsh-typert-protocol');
    const react = makeMiniReact();
    const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
    const { registry } = makeRegistry({ agentLang, clock: () => Date.now() });
    const agent = fakeAgent();
    const pending = registry.take(makeRequest(agent, [Q('q-lang')]), agent);
    const service = makeAskService({ reflect: { provide() {} } }, registry);
    let receipt;
    const remote = {
      state: async () => ({ ok: true, value: await service.state() }),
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
    const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, remote);
    const banner = () => askFirstNoteText(react, react.render(() => product.AskList({ ask: model })));
    const submit = (item, selected, custom) => new Promise((resolve) => {
      model.actions.answer(item, selected, custom, resolve);
    });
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
        // 界面侧原因键经 ASK_ANSWER_REJECTION_KEYS 映射（设计 §5.6：模型侧旧键
        // rejectBlankCustom/rejectSingleBoth → 界面 customBlankInline/rejectSingleMultiple；
        // 其余恒等）。两通道独立的判据：横幅用界面语言词典的映射键值，另一语言
        // 的原因句不得混入。
        const uiReasonKey = {
          'ask.rejectUnknownOption': 'ask.rejectUnknownOption',
          'ask.rejectSingleMultiple': 'ask.rejectSingleMultiple',
          'ask.rejectBlankCustom': 'ask.customBlankInline',
          'ask.rejectSingleBoth': 'ask.rejectSingleMultiple',
          'ask.rejectNothing': 'ask.rejectNothing'
        }[reasonKey];
        assert.equal(typeof product.DICTIONARIES[uiLang][uiReasonKey], 'string',
          `界面词典在映射后的原因键上必须有值：${uiReasonKey}`);
        assert.equal(banner(), product.DICTIONARIES[uiLang]['ask.notSubmitted'] + ' ' + product.DICTIONARIES[uiLang][uiReasonKey],
          '横幅＝未提交句＋界面语言的原因句（5.7.7 分档拼接）');
        assert.ok(!banner().includes(t(agentLang, reasonKey)), '界面不混入另一语言的原因句');
      }
      assert.equal(registry.stateItems().items.length, 1, '所有拒绝均不记已答');
      assert.equal(await submit(item, [0], undefined), true, '正常作答仍成功');
      assert.deepEqual((await pending).answers[0].selected, ['选项一']);
      assert.ok(model.store.getSnapshot().answerRejectReason, '仍保留先前拒绝原因');
      assert.ok(model.store.getSnapshot().answerRejectReasonKey, '另一笔成功不清原拒绝的原因');
      assert.ok(banner(), '另一笔成功不清原拒绝');
    } finally {
      model.dispose();
      registry.disposeAll();
    }
  });
}

test('ASK-UI-REJECTION-LANG：无键或未知键保留原串，忽略拒绝不沿用旧原因键', async () => {
  fixtureScopes.clear();
  for (const id of ["s"]) fixtureScopes.add(id);
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval() {} });
  const item = { batchId: 'b', questionId: 'q', sessionId: 's', question: 'q', options: [] };
  // 拒绝封套按服务端真实形态构造：code＋message＋details 回显本次
  // 发送的身份；reasonKey 按用例切换（缺席／未知／已知）。
  let reasonKey;
  let message = 'unchanged diagnostic';
  const rejection = (p, action) => ({ ok: false, error: { code: 'async-tools/answer-rejected', message,
    details: { ...(reasonKey === undefined ? {} : { reasonKey }), action, generation: p.generation,
      operationId: p.operationId, sessionId: p.sessionId, batchId: p.batchId, questionId: p.questionId } } });
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, uiLang: 'zh' }, user: {} }),
    subscribe: () => () => {}
  };
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: {} }, {
    state: async () => ({ ok: true, value: { serverNow: 0, items: [item], generation: 2, capabilities: { operations: 1, receipts: 1 } } }),
    answer: async (p) => rejection(p, 'answer'),
    ignore: async (p) => rejection(p, 'ignore')
  });
  const banner = () => askFirstNoteText(react, react.render(() => product.AskList({ ask: model })));
  const submit = () => new Promise((resolve) => model.actions.answer(item, [], undefined, resolve));
  try {
    await flush();
    await submit();
    assert.equal(banner(), product.DICTIONARIES.zh['ask.notSubmitted'] + ' unchanged diagnostic');
    reasonKey = 'ask.futureReason';
    await submit();
    assert.equal(banner(), product.DICTIONARIES.zh['ask.notSubmitted'] + ' unchanged diagnostic');
    reasonKey = 'ask.rejectNothing';
    await submit();
    assert.ok(banner().includes(product.DICTIONARIES.zh['ask.rejectNothing']));
    // 忽略拒绝不带原因键：不沿用上一次作答拒绝的键，原串照传。横幅按动作来源
    // 选键（设计 §4.3「动作来源与故障分行」）：不答被明确拒绝用「没有标记为不答。」。
    reasonKey = undefined;
    message = 'ignore diagnostic';
    await new Promise((resolve) => model.actions.ignore(item, resolve));
    assert.equal(model.store.getSnapshot().answerRejectReasonKey, null);
    assert.equal(banner(), product.DICTIONARIES.zh['ask.notSkipped'] + ' ignore diagnostic');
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
        ignore() {}, jump() {}, dismissLost() {}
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

    // ── 3b. 多指针：组合手势仍按住时，另一指针的抬起不得清位 ──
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

// ── PROBE-GUARD（DOC-06 全退出路径）：reid 探针守卫的源码静态锚 ────────────────

test('PROBE-GUARD：reid 探针守卫与退出路径——pack 判空先于首个 stdout.match、认证首跳 catch→die、进程级异常承接先于建目录、中止收束退出码 2、cleanup 永不抛', () => {
  // verify/probe-recovery-identity.mjs 的收尾纪律（DOC-06：全部退出路径统一清理
  // 运行目录）：守卫任一缺席，装置段裸抛或 spawn 层失败都会绕过 cleanup()
  // 泄漏运行目录；判级中途中止必须以装置故障（退出码 2）收束，不得冒充全过。
  // 运行时行为由探针本体在开发机实例上验证；套件层钉源码形态与顺序
  //（live-probe-teardown 同款源码切片风格，不执行探针顶层语句）。
  const source = readFileSync(resolve(ROOT, 'verify/probe-recovery-identity.mjs'), 'utf8');
  // ① pack spawnSync 判空走 die：spawn 层失败（如受限沙箱 EPERM 击杀）时
  //    stdout 缺失，直接 .stdout.match 会 TypeError 绕过一切收尾。
  assert.match(source, /typeof packRun\.stdout !== 'string'\) \{\s*die\(2,/,
    'pack 判空守卫在场且走 die（error／stdout 类型先行检查）');
  const packGuardAt = source.indexOf('packRun.error !== undefined');
  const firstMatchAt = source.indexOf('packRun.stdout.match');
  assert.ok(packGuardAt >= 0 && firstMatchAt >= 0, '前置：判空与 match 使用点都在场');
  assert.ok(packGuardAt < firstMatchAt, 'pack 判空先于首个 stdout.match（顺序锚）');
  // ② 认证首跳 try/catch→die：本段在主 try 之外，裸抛会绕过收尾。
  assert.match(source, /\} catch \(authError\) \{\s*die\(2, `FAULT：认证首跳失败/,
    '认证首跳异常走 die（收尾不旁路）');
  // ③ 进程级异常承接：先于任何运行目录创建注册——不留「目录已建、承接未挂」窗口。
  assert.match(source, /process\.on\('uncaughtException', \(err\) => \{ die\(/,
    'uncaughtException → die');
  assert.match(source, /process\.on\('unhandledRejection', \(err\) => \{ die\(/,
    'unhandledRejection → die');
  const uncaughtAt = source.indexOf("process.on('uncaughtException'");
  const unhandledAt = source.indexOf("process.on('unhandledRejection'");
  const runDirAt = source.indexOf('mkdirSync(RUN_DIR');
  assert.ok(uncaughtAt >= 0 && unhandledAt >= 0 && runDirAt >= 0, '前置：承接注册与建目录都在场');
  assert.ok(uncaughtAt < runDirAt && unhandledAt < runDirAt,
    '两个进程级异常承接都先于 mkdirSync(RUN_DIR)（顺序锚；修前：承接挂在建目录后＝窗口＝红）');
  // ④ 判级中途中止：主 try 的 catch 置 aborted，finally 以 aborted 优先收束——
  //    装置故障不得冒充退出码 0（README 退出码契约）；核心全过而清理未完整
  //    核实按 DOC-06-RESULT 升 2，核心 FAIL＝1 不被清理失败掩盖。
  assert.match(source, /catch \(probeError\) \{[\s\S]{0,200}?aborted = true;/,
    '主 try 的 catch (probeError) 置 aborted（中止标记在场）');
  assert.match(source, /const cleanupOk = report\.terminate\.verified && report\.ownership\.verified && report\.removal\.verified;/,
    '清理核实＝终止／归属／删除三段齐备（与证据 cleanup 字段同源）');
  assert.match(source, /const exitCode = aborted \? 2 : \(failed > 0 \? 1 : \(cleanupOk \? 0 : 2\)\);/,
    '退出码收束：aborted 优先 2；核心 FAIL 1；核心全过按清理核实 0／未核实升 2');
  // ⑤ cleanup 永不抛：rmSync 包 try/catch，失败只 WARN 留现场（进程级异常承接
  //    路径里再抛会把 Node 打成 fatal，清理反而做不完）。
  assert.match(source, /rmSync\(RUN_DIR, \{ recursive: true, force: true \}\);\s*\} catch \(rmError\) \{\s*console\.error\(`\[launcher\] WARN: 运行目录清理失败/,
    'cleanup 的 rmSync 有 try/catch＋留存现场告警（cleanup 永不抛）');
});

// R30-JUDGMENT：探针目标通知绑定判读的反例覆盖——判读本体在
// 零依赖模块 lib/ask-constants.mjs（askTimeoutNoticeOf；探针 askTimeoutNotice
// 是薄包装）。反例：他批通知＋本调用结果不得通过；外层错误（event.data.error）
// 不得 settled（rc.5 agent-loop :697-702 真 error 层）；多调用不通过；正向腿缺
// 目标不通过；题集不等（子集/超集）不通过；③「未结」＝调用在场且无任何
// tool/result。
test('R30-JUDGMENT（七轮收尾 ③＋八轮收尾 ③＋九轮收尾 ③＋十一轮收尾 ②）：唯一调用＋题集多重集相等锁定；两层 error 缺席才结算；重复调用/重复结果/重复通知/空坏 callId/多重集不等/多批目标各反例不通过；通知结构计数先行＋noticePresent 独立在场布尔', () => {
  const ANCHOR = '[Question status] The pending window ended without an answer to this question.';
  const callOf = (callId, questions) => ({ event: { type: 'tool/call',
    data: { callId, name: 'ask_user_question', arguments: JSON.stringify({ questions }) } } });
  // tool/result 形状（rc.5 agent-loop :691-706）：message（toolCallId/content/
  // isError/message.error）＋可选**外层** error（event.data.error——真 error 层）。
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
  assert.deepEqual(j, { called: true, settled: true, unresolved: false, noticeSeen: true, noticePresent: true },
    '正例：唯一调用＋题集相等＋裸答案＋配对通知全过');
  // 反例①（他批通知＋本调用结果）：通知来自他批（含本题）——不得通过。
  j = askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-2', ['qa', 'qb'])], ANCHOR, target);
  assert.equal(j.settled, true, '裸答案结算本身成立');
  assert.equal(j.noticeSeen, false, '他批通知（含同题集）不配对（修前 every-includes 形态放行）');
  // 反例②（通知题集为子集/超集）：精确比对（题集相等）才认。
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa'])], ANCHOR, target).noticeSeen,
    false, '通知题集为目标的子集 → 不配对');
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb', 'qc'])], ANCHOR, target).noticeSeen,
    false, '通知题集为目标的超集 → 不配对');
  // 反例③（外层错误不得 settled）：rc.5 真 error 在 event.data.error——message
  // 仍可带 settled 形文本，只核 message.error 会误判。
  j = askTimeoutNoticeOf([...base, resultOf('c1', { outerError: { code: 'X' } }), noticeOf('ask-1', ['qa', 'qb'])],
    ANCHOR, target);
  assert.equal(j.settled, false, '外层 error（event.data.error）在场 → 不算结算（修前红：仍 settled=true）');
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
  assert.equal(j.settled, false, '多调用 → 不以「任一调用」放行（修前红：b 裸答案＋a 批通知即通过）');
  assert.equal(j.called, true, 'called 仍真（在场事实）');
  // 反例⑦（题集不等锁定）：唯一调用但题面与目标不等 → 不通过。
  assert.equal(askTimeoutNoticeOf([callOf('c1', [{ id: 'qa' }, { id: 'qz' }]), resultOf('c1'),
    noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target).settled,
    false, '调用题面与目标题集不等 → 不结算（批题也约束 ask 调用）');
  // 反例⑧（正向腿缺目标不通过）：target null → settled 恒 false。
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1')], ANCHOR, null).settled,
    false, '缺目标 → 正向判据不通过（修前红：缺目标仍可通过）');
  assert.equal(askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, null).noticeSeen,
    true, '缺目标时通知只按在场＋锚句判（③ 对照腿口径）');
  // ③「未结」档：调用在场且无任何 tool/result。
  j = askTimeoutNoticeOf([...base, noticeOf('ask-1', ['qa', 'qb'])], ANCHOR, target);
  assert.deepEqual(j, { called: true, settled: false, unresolved: true, noticeSeen: true, noticePresent: true },
    '无任何 tool/result → unresolved（③ 的「未结」档）');
  j = askTimeoutNoticeOf([], ANCHOR, null);
  assert.deepEqual(j, { called: false, settled: false, unresolved: false, noticeSeen: false, noticePresent: false },
    '无 ask 调用 → 全 false（不判产品红，判未验证）');
  // —— 严格性 ——
  // 反例⑨（同 callId 多条调用记录）：转录重复/重放不得当唯一调用——集合比较
  // 不拒重复——callIds.size===1 即取 askCalls[0] 会把重放当唯一调用。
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
  // 反例⑭（同批同题第二条结构通知无锚句）：计数先于锚句过滤——否则无锚句的
  // 第二条会逃过重复判定、noticeSeen=true 正向误证「恰一条」。计数按结构
  // （user/message＋source.kind＋批/题键）计数，无锚句的第二条同样算重复。
  j = askTimeoutNoticeOf([...base, resultOf('c1'), noticeOf('ask-1', ['qa', 'qb']),
    noticeOf('ask-1', ['qa', 'qb'], '[Question status] (resend without anchor)')], ANCHOR, target);
  assert.equal(j.noticeSeen, false, '同批同题第二条无锚句 → 仍判重复（结构计数先行；修前红：noticeSeen=true 误证恰一条）');
  assert.equal(j.reason, 'duplicate-notice', '记 reason:duplicate-notice（无锚句第二条计入结构计数）');
  assert.equal(j.settled, true, '裸答案结算不受通知判读影响');
  assert.equal(askTimeoutNoticeOf([noticeOf('ask-1', ['qa', 'qb']),
    noticeOf('ask-1', ['qa', 'qb'], '(no anchor)')], ANCHOR, null).noticeSeen, false,
    '缺目标时无锚句第二条同样算重复（与 ⑬ 同口径）');
  // 反例⑮（noticePresent＝在场事实，与配对/重复无关）：③ 原生对照腿判「无独
  // 状态通知」不得用 !noticeSeen——重复形态下 noticeSeen=false 是「恰一条不
  // 可证」不是「无通知」（两条同形通知的 !noticeSeen 不能读作无
  // 通知）。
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
  // askTargetOfItems（自探针 askTargetOf 抽出的判读本体——多批
  // 拒绝纳入本反例装置）：多批（模型重问）→ null；无在列/非数组 → null；
  // 单一批次 → 该批全部题号。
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

test('J23i：读取链末端承接——store 监听器抛错不成未处理的拒绝，在链末记录', async () => {
  fixtureScopes.clear();
  for (const id of []) fixtureScopes.add(id);
  const react = makeMiniReact();
  const intervals = [];
  const lines = [];
  // 记录行经 windowExtras 注入：模块闭包里的 window 是装载形参，client.js 的记录
  // 行写法是 `(window.console && window.console.error) && window.console.error(…)`。
  const product = await loadClientProduct(react, {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    console: { error: (...args) => lines.push(args.map(String).join(' ')) }
  });
  const snap = { status: 'ready', value: { askTakeover: true, askUiSeat: 'overlay' }, user: {} };
  const scope = { getSnapshot: () => snap, subscribe: () => () => {}, mutate: async () => true };
  const stateResult = { ok: true, value: { serverNow: 10_000, items: [], generation: 3, capabilities: { operations: 1, receipts: 1 } } };
  const remoteNs = {
    state: () => Promise.resolve(stateResult),
    receipts: () => Promise.resolve({ ok: true, value: { generation: 3, receipts: { 'probe:v1': { state: 'unconfirmed' } } } })
  };
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(String(reason?.message ?? reason));
  process.on('unhandledRejection', onUnhandled);
  const model = product.createAskModel({ configForms: { get: () => scope }, uiWorkspace: { openSession() {} } }, remoteNs);
  try {
    assert.equal(intervals.length, 1, '前置：开关开，轮询间隔武装');
    // 构造期首询的读取在微任务里落定：先等它通知完，再订阅抛错监听器——此后只有
    // 周期轮询的那一次读取会通知到它。
    await new Promise((resolve) => setImmediate(resolve));
    const unsubscribe = model.store.subscribe(() => { throw new Error('listener boom'); });
    try {
      // 一次周期轮询：读取成功后通知到抛错监听器；再等一轮宏任务让未处理拒绝
      // 有机会冒出（Node 在本轮微任务排空后发出 unhandledRejection）。
      await intervals[0].fn();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      unsubscribe();
    }
    assert.deepEqual(unhandled, [], '未处理拒绝 0（修前：监听器抛错沿 then 链外逸，1 个）');
    assert.equal(lines.length, 1, '记录恰一条');
    assert.ok(lines[0].includes('ask state read handling failed'), '记录行沿用 ask 读取失败的既有句式');
    assert.ok(lines[0].includes('listener boom'), '记录行带上监听器抛出的错误');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    model.dispose();
  }
});

// ── 装置二：挂载感知远端替身（NS-MOUNT-021）──────────────────────────────────
//
// 客户端的 `remote.<ns>` 服务只由 `ctx.remote.$mount(贡献)` 创建（api-gateway
// `mountContribution`），typert-registry 又按包名只接受一份贡献。候选对 goal 与 ask
// 各 `$mount` 一次（同包名），真机上后到的 ask 被拒、座位永不接线。既有装置的
// `$mount` 替身是 `Promise.resolve`、不建命名空间，`inject` 替身见列表就回调，这条
// 缺陷在测试里不可见。本装置镜像宿主（0.2.1-rc.5 源码取证：dsh-api-gateway
// `mountContribution`，dsh-typert-registry `RemoteStore.register`／`validateInvocation`）：
// - `$mount(contribution)` 返回 Promise，落定时校验：每个参数有 strict codec、贡献内
//   同命名空间同方法不重复、不与已装命名空间冲突；包名唯一——同包第二次以宿主原文
//   `typert: Remote package "<name>" is already registered` 拒绝；逐条校验描述符；
//   端点与 id 唯一。任一步失败即拒绝、不留半套；
// - 通过后每个命名空间建一个方法对象：调用先核实参个数（与宿主 `client api:
//   <端点> expected N argument(s), got M` 同判），再交 `responders['<ns>/<method>']`
//   取回 `{ok:true,value}`／`{ok:false,error}` 封套并记入 `invocations`。命名空间只在
//   落定**之后**可见；落定在微任务后自动发生，或由用例 `resolveMount()` 触发；
// - `inject(list, cb)`：列表里的 `remote.<ns>` 全部已挂载才同步回调，否则挂起、落定
//   时再跑；返回 `{ dispose() }`，回调跑过后 dispose 执行回调返回的清理。
/**
 * @param {Record<string, Function>} responders - 按端点 `<ns>/<method>` 取应答器；应答器
 *   返回网关封套 `{ok:true,value}` 或 `{ok:false,error}`。
 * @param {{manual?: boolean}} [options] - `manual` 为真时挂载只由 `resolveMount()` 落定。
 * @returns {{remote: object, inject: Function, invocations: Array, mountCalls: Array,
 *   subscribers: Array, namespacesOf: Function, pendingMounts: Function, resolveMount: Function}}
 *   远端替身与观测面。
 */
function makeMountAwareRemote(responders, { manual = false } = {}) {
  const packages = new Set();
  const endpoints = new Set();
  const ids = new Set();
  const namespaces = new Map(); // 命名空间 → 方法对象
  const invocations = [];
  const mountCalls = [];
  const parked = [];       // 等待命名空间的注入回调
  const resolvers = [];    // 手动落定的待决挂载
  const subscribers = [];  // `$on` 监听（用例按事件触发重读）
  const WIRE = /^[A-Za-z0-9_$.-]+$/;
  const endpointOf = (descriptor) => `${descriptor.namespace}/${descriptor.method}`;
  const reject = (message) => { throw new Error(message); };
  const validateSegment = (subject, value) => {
    if (typeof value !== 'string' || value.length === 0 || value.includes('#')) {
      reject(`typert: invalid ${subject} "${String(value)}" — must be nonempty and must not contain "#"`);
    }
  };
  const validateWireName = (subject, value) => {
    if (typeof value !== 'string' || value === '.' || value === '..' || !WIRE.test(value)) {
      reject(`typert: invalid ${subject} "${String(value)}" — must contain only RPC endpoint segment characters`);
    }
  };
  const validateCodec = (codec, subject) => {
    if (codec === null || typeof codec !== 'object') reject(`typert: ${subject} strict codec has no create() factory`);
    if (codec.mode === 'src-json') return;
    if (typeof codec.typeSymbol !== 'string' || codec.typeSymbol.length === 0) {
      reject(`typert: invalid ${subject} type symbol — must be nonempty`);
    }
    if (typeof codec.create !== 'function') reject(`typert: ${subject} strict codec has no create() factory`);
  };
  function validateInvocation(descriptor) {
    if (typeof descriptor.id !== 'string' || descriptor.id.length === 0) {
      reject('typert: invalid invocation id — must be nonempty');
    }
    validateSegment('invocation service key', descriptor.service);
    validateWireName('invocation namespace', descriptor.namespace);
    validateWireName('invocation method', descriptor.method);
    validateCodec(descriptor.result, `${descriptor.id} result`);
    const wires = new Set();
    for (const parameter of descriptor.parameters) {
      validateWireName('parameter name', parameter.name);
      validateWireName('parameter wire field', parameter.wire);
      if (wires.has(parameter.wire)) {
        reject(`typert: invocation "${descriptor.id}" repeats wire field "${parameter.wire}"`);
      }
      wires.add(parameter.wire);
      if (parameter.source !== 'lookup' && parameter.lookup !== undefined) {
        reject(`typert: invocation "${descriptor.id}" JSON parameter "${parameter.name}" declares a lookup key`);
      }
      validateCodec(parameter.codec, `${descriptor.id} parameter ${parameter.name}`);
    }
    if (descriptor.cancellation !== undefined && descriptor.cancellation.parameter !== 'signal') {
      reject(`typert: invocation "${descriptor.id}" cancellation parameter must be "signal"`);
    }
    if (descriptor.mode !== undefined && descriptor.mode !== 'stream') {
      reject(`typert: invocation "${descriptor.id}" mode must be "stream"`);
    }
  }
  function makeMethod(descriptor) {
    const endpoint = endpointOf(descriptor);
    return async (...values) => {
      if (values.length !== descriptor.parameters.length) {
        reject(`client api: ${endpoint} expected ${descriptor.parameters.length} argument(s), got ${values.length}`);
      }
      const responder = responders[endpoint];
      if (typeof responder !== 'function') reject(`装置二：端点 ${endpoint} 没有应答器`);
      invocations.push({ endpoint, args: values });
      return responder(...values);
    };
  }
  const ready = (name) => name === 'remote.agentPresets'
    || (name.startsWith('remote.') && namespaces.has(name.slice('remote.'.length)));
  function settle(contribution) {
    // mountContribution：参数 strict codec、贡献内同命名空间同方法不重复、不与已装方法冲突。
    const seen = new Map();
    for (const descriptor of contribution.descriptors) {
      if (descriptor.invocation?.kind !== 'direct') reject('装置二只镜像 direct 调用');
      for (const parameter of descriptor.parameters) {
        validateCodec(parameter.codec, `${descriptor.id} parameter ${parameter.name}`);
      }
    }
    for (const descriptor of contribution.descriptors) {
      const methods = seen.get(descriptor.namespace) ?? new Set();
      if (methods.has(descriptor.method)) {
        reject(`client api: contribution repeats direct method ${endpointOf(descriptor)}`);
      }
      methods.add(descriptor.method);
      seen.set(descriptor.namespace, methods);
      if (Object.hasOwn(namespaces.get(descriptor.namespace) ?? {}, descriptor.method)) {
        reject(`client api: direct method ${endpointOf(descriptor)} is already mounted`);
      }
    }
    // remotes.register：包名唯一 → 逐条校验 → 端点／id 唯一 → 提交。
    validateSegment('Remote package name', contribution.package);
    if (packages.has(contribution.package)) {
      reject(`typert: Remote package "${contribution.package}" is already registered`);
    }
    const endpointsHere = new Set();
    const idsHere = new Set();
    for (const descriptor of contribution.descriptors) {
      validateInvocation(descriptor);
      const endpoint = endpointOf(descriptor);
      if (endpointsHere.has(endpoint) || endpoints.has(endpoint)) {
        reject(`typert: Remote endpoint "${endpoint}" is already registered`);
      }
      if (idsHere.has(descriptor.id) || ids.has(descriptor.id)) {
        reject(`typert: Remote invocation id "${descriptor.id}" is already registered`);
      }
      endpointsHere.add(endpoint);
      idsHere.add(descriptor.id);
    }
    packages.add(contribution.package);
    const mounted = [...contribution.descriptors];
    for (const descriptor of mounted) {
      endpoints.add(endpointOf(descriptor));
      ids.add(descriptor.id);
      if (!namespaces.has(descriptor.namespace)) namespaces.set(descriptor.namespace, {});
      namespaces.get(descriptor.namespace)[descriptor.method] = makeMethod(descriptor);
    }
    // 落定：整组方法装好后才放行等待这些命名空间的注入回调。
    for (const waiter of [...parked]) {
      if (waiter.list.every(ready)) {
        parked.splice(parked.indexOf(waiter), 1);
        waiter.run();
      }
    }
    return async () => {
      for (const descriptor of mounted) {
        endpoints.delete(endpointOf(descriptor));
        ids.delete(descriptor.id);
      }
      packages.delete(contribution.package);
      for (const namespace of new Set(mounted.map((descriptor) => descriptor.namespace))) {
        namespaces.delete(namespace);
      }
    };
  }
  const remote = {
    $mount(contribution) {
      mountCalls.push(contribution);
      if (manual) {
        return new Promise((resolve, reject_) => { resolvers.push({ contribution, resolve, reject: reject_ }); });
      }
      return Promise.resolve().then(() => settle(contribution));
    },
    $on: (event, listener) => { subscribers.push({ event, listener }); return () => {}; }
  };
  function inject(list, callback) {
    const handle = {
      cleanup: null,
      dispose() {
        if (handle.cleanup !== null) { const run = handle.cleanup; handle.cleanup = null; run(); }
      }
    };
    const run = () => {
      const cleanup = callback({ remote: { agentPresets: { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) },
        ...Object.fromEntries(namespaces) } });
      if (typeof cleanup === 'function') handle.cleanup = cleanup;
    };
    if (list.every(ready)) run(); else parked.push({ list, run });
    return handle;
  }
  return {
    remote,
    inject,
    invocations,
    mountCalls,
    subscribers,
    namespacesOf: () => [...namespaces.keys()],
    pendingMounts: () => resolvers.length,
    resolveMount() {
      const next = resolvers.shift();
      if (next === undefined) throw new Error('装置二：没有待落定的挂载');
      try { next.resolve(settle(next.contribution)); } catch (error) { next.reject(error); }
    }
  };
}

/**
 * NS-MOUNT-021 的 apply 台：装置二作 `ctx.remote`／`ctx.inject`；`whileServed` **同步**
 * 调用装载回调；座位槽替身按 `meta.id` 记登记（`register` 的 options 原样留存）；
 * 设置快照 scope（`askTakeover: true`、`askUiSeat: "sidebar"`，沿用 makeSeatFiberRig
 * 的设置桩）；effect 的退出清理记入 `effects`，用例收尾 `dispose()` 逆序执行。
 */
function makeMountSeatRig(product, responders, { manual = false } = {}) {
  const device = makeMountAwareRemote(responders, { manual });
  const registrations = []; // { slot, meta }：slots.register 的登记（按 meta.name 归槽）
  const injectHandles = [];
  const effects = [];
  const settingsScope = {
    getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, askUiSeat: 'sidebar' }, user: {} }),
    subscribe: () => () => {},
    mutate: async () => true
  };
  const ctx = {
    configForms: {
      get: () => settingsScope,
      whileServed: (entries, fn) => {
        const off = fn();
        return () => (typeof off === 'function' ? off() : undefined);
      }
    },
    slots: {
      inject: (slot, factory) => {
        const off = factory();
        return () => { if (typeof off === 'function') off(); };
      },
      register: (meta) => { registrations.push({ slot: meta.name, meta }); return () => {}; }
    },
    inject: (list, callback) => {
      const handle = device.inject(list, callback);
      injectHandles.push(handle);
      return handle;
    },
    locale: { register: () => () => {} },
    remote: device.remote,
    on: () => () => {},
    effect: (fn, label) => {
      const off = fn();
      effects.push({ label: String(label), off });
      return () => (typeof off === 'function' ? off() : undefined);
    },
    uiWorkspace: { openSession() {} }
  };
  product.apply(ctx);
  return {
    device,
    registrations,
    seatRegistrations: (slot) => registrations.filter((one) => one.slot === slot).map((one) => one.meta),
    dispose() {
      for (const effect of [...effects].reverse()) {
        if (typeof effect.off === 'function') effect.off();
      }
      for (const handle of injectHandles) handle.dispose();
    }
  };
}

/** 冲若干轮微任务（每轮＝一次 Promise.resolve 让步），让挂载落定、注入回调与首读回执都跑完。 */
async function drainMicrotasks(rounds = 12) {
  for (let round = 0; round < rounds; round += 1) await Promise.resolve();
}

test('NS-MOUNT-021-a：贡献含三命名空间，goal／settings 描述符镜像宿主服务（修前红：goal 不在 ASK_REMOTE 里、GOAL_REMOTE 导出仍在）', async () => {
  const react = makeMiniReact();
  const product = await loadClientProduct(react, { setInterval: () => 0, clearInterval: () => {} });
  const descriptors = product.ASK_REMOTE.descriptors;
  assert.deepEqual([...new Set(descriptors.map((descriptor) => descriptor.namespace))],
    ['async-tools-ask', 'async-tools-goal', 'async-tools-settings'], '命名空间集合深等于 [ask, goal, settings]');
  assert.deepEqual(
    descriptors.filter((descriptor) => descriptor.namespace === 'async-tools-ask').map((descriptor) => descriptor.method),
    ['state', 'answer', 'ignore', 'extend', 'receipts'], 'ask 五条不变');
  const goalSource = readFileSync(resolve(ROOT, 'lib/goal.js'), 'utf8');
  const serviceKey = /^const GOAL_SERVICE_KEY = '([^']+)';$/m.exec(goalSource)?.[1];
  const namespace = /^const GOAL_NAMESPACE = '([^']+)';$/m.exec(goalSource)?.[1];
  assert.ok(serviceKey !== undefined && namespace !== undefined, '前置：lib/goal.js 两常量可读');
  const goal = descriptors.find((descriptor) => descriptor.namespace === 'async-tools-goal');
  assert.ok(goal !== undefined, 'goal 描述符在 ASK_REMOTE 里（修前：只在 GOAL_REMOTE 里＝红）');
  assert.equal(goal.service, serviceKey, 'service 与 lib/goal.js:92 同串');
  assert.equal(goal.namespace, namespace, 'namespace 与 lib/goal.js:93 同串');
  assert.equal(goal.method, 'state', 'method＝state（GoalStatusService 唯一标记的远程方法）');
  assert.deepEqual(goal.parameters, [], 'state 零参');
  assert.equal(goal.invocation.kind, 'direct', '直调');
  assert.equal(goal.result.mode, 'strict', '结果 codec 为 strict');
  assert.equal(typeof goal.result.create, 'function', '结果 codec 带函数工厂');
  // 运行时设置状态：服务定义在宿主半边（lib/host.js；设置共享状态仍在
  // lib/settings.js——静态 import typert 会让离线测试的 settings.js 闭包触达宿主链）。
  const hostSource = readFileSync(resolve(ROOT, 'lib/host.js'), 'utf8');
  const settingsServiceKey = /^const SETTINGS_SERVICE_KEY = '([^']+)';$/m.exec(hostSource)?.[1];
  const settingsNamespace = /^const SETTINGS_NAMESPACE = '([^']+)';$/m.exec(hostSource)?.[1];
  assert.ok(settingsServiceKey !== undefined && settingsNamespace !== undefined, '前置：lib/host.js 两常量可读');
  const settings = descriptors.find((descriptor) => descriptor.namespace === 'async-tools-settings');
  assert.ok(settings !== undefined, 'settings 描述符在 ASK_REMOTE 里');
  assert.equal(settings.service, settingsServiceKey, 'service 与 lib/host.js 的 SETTINGS_SERVICE_KEY 同串');
  assert.equal(settings.namespace, settingsNamespace, 'namespace 与 lib/host.js 的 SETTINGS_NAMESPACE 同串');
  assert.equal(settings.method, 'state', 'method＝state（SettingsStateService 唯一标记的远程方法）');
  assert.deepEqual(settings.parameters, [], 'state 零参');
  assert.equal(settings.invocation.kind, 'direct', '直调');
  assert.equal(settings.result.mode, 'strict', '结果 codec 为 strict');
  assert.equal(typeof settings.result.create, 'function', '结果 codec 带函数工厂');
  assert.equal(settings.sourceLocation?.file, 'lib/host.js', 'sourceLocation 指到服务定义文件');
  assert.equal(descriptors.length, 7, '二命名空间六条 + settings 一条 = 七条');
  assert.equal(new Set(descriptors.map((descriptor) => descriptor.id)).size, descriptors.length, 'id 唯一');
  assert.equal(new Set(descriptors.map((descriptor) => `${descriptor.namespace}/${descriptor.method}`)).size,
    descriptors.length, '端点唯一');
  assert.equal(product.GOAL_REMOTE, undefined, 'GOAL_REMOTE 导出已删（修前：导出仍在＝红）');
});

test('NS-MOUNT-021-b：一次 $mount 后 ask／goal／settings 注入都触发，两座位登记，settings/state 读取发出', async () => {
  const errors = []; // window.console.error 捕获（每项为实参数组）
  const react = makeMiniReact();
  const product = await loadClientProduct(react, {
    setInterval: () => 0,
    clearInterval: () => {},
    console: { error: (...args) => { errors.push(args); } }
  });
  const rig = makeMountSeatRig(product, {
    'async-tools-ask/state': () => ({ ok: true, value: { serverNow: 0, items: [] } }),
    'async-tools-goal/state': () => ({ ok: true, value: { status: 'off', generation: 1, revision: 0 } }),
    'async-tools-settings/state': () => ({ ok: true, value: { settings: {}, degraded: 'none' } })
  }, { manual: true });
  try {
    await drainMicrotasks();
    assert.equal(rig.seatRegistrations('shell.overlay').length, 0, '落定前：overlay 座位零登记');
    assert.equal(rig.seatRegistrations('sidebar.footer.action').length, 0, '落定前：sidebar 座位零登记');
    assert.deepEqual(rig.device.invocations, [], '落定前：invocations 为空');
    // 候选若分成两次 $mount，这里要逐个落定才能看到后到那份被拒的全貌。
    while (rig.device.pendingMounts() > 0) rig.device.resolveMount();
    await drainMicrotasks();
    assert.equal(rig.device.mountCalls.length, 1, 'apply 恰一次 $mount（修前：goal 与 ask 各一次＝红）');
    const overlay = rig.seatRegistrations('shell.overlay');
    const sidebar = rig.seatRegistrations('sidebar.footer.action');
    assert.equal(overlay.length, 1, 'overlay 座位恰一条登记');
    assert.equal(overlay[0]?.id, 'async-tools-ask', 'overlay 登记以 id＝async-tools-ask');
    assert.equal(overlay[0]?.order, 900, 'overlay order 900 不变');
    assert.equal(sidebar.length, 1, 'sidebar 座位恰一条登记');
    assert.equal(sidebar[0]?.id, 'async-tools-ask', 'sidebar 登记以 id＝async-tools-ask');
    const endpoints = rig.device.invocations.map((one) => one.endpoint);
    assert.ok(endpoints.includes('async-tools-goal/state'), 'goal 注入触发并发出 state 读取');
    assert.ok(endpoints.includes('async-tools-ask/state'), 'ask 注入触发并发出 state 读取');
    assert.ok(endpoints.includes('async-tools-settings/state'), 'settings 注入触发并发出 state 读取');
    const texts = errors.map((args) => String(args[0]));
    assert.equal(texts.filter((text) => text.includes('mount failed') || text.includes('wiring failed')).length, 0,
      '无 mount failed／wiring failed 诊断行（修前：ask remote mount failed＋ask seats wiring failed＝红）');
  } finally {
    rig.dispose();
  }
});

// ── ASK-ACTION-FEEDBACK-01（需求 §4.2.5「提交、不答与加时的反馈」、§4.3 末条；规则见设计 §4.3，注释里的「设计 §3.x」指该功能
// 设计稿的节号）────────────────
// 三个固定时点写死在断言里（296／7000／5000 ms），不读模块常量——常量本身另有锚
//（AF-16）。296 是实页校准后的取值（设计 §4.3「等待图标的校准」），另两个仍是
// 试用值。时点推进一律「回拨记录的入账时刻」：显示阶段按入账时刻与当前时刻之差
// 判定，不改计时器、不等真实时间。
const AF_ICON_MS = 296;
const AF_HINT_MS = 7000;
const AF_NOTE_MS = 5000;

// 等待反馈装置的时钟：装置存续期间接管 Date.now()。回拨到「时点前一刻」（295、
// 6999 毫秒）后渲染要再取一次当前时刻——用真实时钟时，渲染只要跨过一次毫秒边界，
// 断言就按「已满时点」翻转。接管后时刻只在用例回拨记录或调用 rig.advance() 时
// 变化，「时点前一刻」恒为前一刻。最后一个装置处置时还原。
const AF_REAL_NOW = Date.now;
const AF_CLOCK = { now: 0, mounts: 0 };
function afTakeClock() {
  if (AF_CLOCK.mounts === 0) {
    AF_CLOCK.now = AF_REAL_NOW();
    Date.now = () => AF_CLOCK.now;
  }
  AF_CLOCK.mounts += 1;
}
function afReleaseClock() {
  AF_CLOCK.mounts -= 1;
  if (AF_CLOCK.mounts === 0) Date.now = AF_REAL_NOW;
}

const AF_ZH = {
  submitted: '回答已提交。', skipped: '已标记为不答。', checking: '正在核对结果。',
  submitUnconfirmed: '无法确认回答是否送达。', skipUnconfirmed: '无法确认是否已标记为不答。',
  extendUnconfirmed: '无法确认是否已加时。', notSubmitted: '回答未提交。', notSkipped: '没有标记为不答。',
  extendDenied: '未能增加等待时间。', extendDeniedHint: '请查看刷新后的剩余时间。',
  rejectNothing: '请选择选项，或填写自定义回答。',
  rejectSingleMultiple: '单选题只能选择一项。', dismiss: '知道了',
  undeliveredPanel: '回答未送达。', retryInPanel: '可以在面板中重试。',
  undeliveredFinal: '回答未送达，无法在面板里重试。', undeliveredSkipFinal: '「不答」未送达，无法在面板里重试。',
  gone: '这道题已无法在面板里处理。', goneHint: '如仍需回答，请在原会话回复。'
};

function askItemFixture(sessionId, questionId, extra = {}) {
  return {
    batchId: 'b-' + sessionId, sessionId, questionId, question: '题目 ' + questionId,
    options: [{ label: 'a' }, { label: 'b' }], multiSelect: false, receivedAt: 0, expiresAt: 90_000, phase: 'open',
    ...extra
  };
}

/** 面板视图：渲染共享待答列表并逐层实例化题卡，汇总结果行、三个按钮与结果播报区。 */
function askPanelView(react, product, ask) {
  const tree = react.render(() => product.AskList({ ask }));
  const view = { tree, notes: [], cards: new Map(), extend: null, extends: new Map(), jumps: 0, result: null };
  function textOf(node) {
    if (node === null || node === undefined || typeof node !== 'object') return typeof node === 'string' ? node : '';
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node.type === 'function') return textOf(node.type(node.props));
    return textOf(node.children);
  }
  function buttonOf(node) {
    const label = node.children.find((child) => child?.props?.className === 'ats-ask-label');
    return {
      props: node.props,
      label: label === undefined ? textOf(node) : textOf(label),
      icon: node.children.some((child) => child?.props?.className === 'ats-ask-wait')
    };
  }
  (function walk(node, card) {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((child) => walk(child, card)); return; }
    const props = node.props ?? {};
    const classes = String(props.className ?? '').split(' ');
    // 会话组的 key 即会话 id（迷你 shim 把 key 留在 props 里）：加时按钮按会话归档。
    if (classes.includes('ats-ask-group')) {
      const groupSession = typeof node.key === 'string' ? node.key : node.props.key;
      if (typeof groupSession === 'string') view.session = groupSession;
    }
    if (classes.includes('ats-ask-extend')) {
      const button = buttonOf(node);
      view.extends.set(view.session, button);
      if (view.extend === null) view.extend = button;
    }
    if (props['data-note-kind'] !== undefined) {
      const note = {
        kind: props['data-note-kind'], id: props.id, op: props['data-op'] ?? null,
        tone: classes.includes('ats-ask-failed') ? 'error' : 'neutral',
        toneAttr: props['data-tone'] ?? null,
        text: textOf(node.children.filter((child) => child?.props?.className !== 'ats-ask-dismiss')).trim(),
        dismiss: node.children.some((child) => child?.props?.className === 'ats-ask-dismiss')
      };
      view.notes.push(note);
      if (card !== null) card.notes.push(note);
    }
    if (classes.includes('ats-ask-jump')) view.jumps += 1;
    if (props['data-ask-live'] === 'result') view.result = textOf(node);
    if (typeof node.type === 'function' && props.item !== undefined) {
      const next = { props, notes: [], submit: null, skip: null };
      view.cards.set(props.item.batchId + '/' + props.item.questionId, next);
      walk(node.type(props), next);
      return;
    }
    if (card !== null && classes.includes('ats-ask-submit')) card.submit = buttonOf(node);
    if (card !== null && classes.includes('ats-ask-skip')) card.skip = buttonOf(node);
    walk(node.children, card);
  })(tree, null);
  view.text = textOf(tree);
  return view;
}

/** 面板树里第一条结果行的文案（树序首个结果行节点的首子文本；没有时为
 *  undefined）。动作结果行由结果行派生，面板顶没有
 *  ats-ask-failed 专行——读结果行统一走这里。 */
function askFirstNoteText(react, tree) {
  return askNoteTextWhere(react, tree, () => true);
}

/** 在面板树里找第一条满足 matches(行键, 节点) 的结果行节点。题级结果行渲染在
 *  题目卡片内，而 AskList 树里的 AskItem 只是未实例化的元素——面板树里没找到时
 *  逐张实例化题卡再找。行键在迷你 React 里位于 props.key。 */
function askNoteWhere(react, tree, matches) {
  const isCard = (node) => typeof node.type === 'function' && node.props?.item !== undefined && node.props?.ask !== undefined;
  const keyOf = (node) => node.key ?? node.props?.key;
  const walk = (node, cards) => {
    if (node === null || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = walk(child, cards);
        if (hit !== undefined) return hit;
      }
      return undefined;
    }
    const key = keyOf(node);
    if (typeof key === 'string' && key.startsWith('note-') && matches(key, node)) return node;
    if (isCard(node)) cards.push(node);
    for (const child of [].concat(node.children ?? [])) {
      const hit = walk(child, cards);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  const cards = [];
  const direct = walk(tree, cards);
  if (direct !== undefined) return direct;
  for (const card of cards) {
    const hit = walk(react.render(() => card.type(card.props)), []);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** askNoteWhere 的文本形态：结果行首子文本（去首尾空白）。 */
function askNoteTextWhere(react, tree, matches) {
  const node = askNoteWhere(react, tree, matches);
  return node === undefined ? undefined : String(node.children[0]).trim();
}

/** 指定座位形态下的座位组件渲染结果（座位值由 scope 决定，这里直接给定以隔离
 *  显形判据——两种座位都只以 askHasFace 为内容门槛）。 */
function askSeatView(rig, seat) {
  const snapshot = rig.model.store.getSnapshot();
  const ask = {
    ...rig.model,
    store: { subscribe: rig.model.store.subscribe, getSnapshot: () => ({ ...snapshot, enabled: true, seat }) }
  };
  rig.react.__begin();
  return seat === 'overlay' ? rig.product.AskOverlaySeat({ ask }) : rig.product.AskSidebarSeat({ ask });
}

/** 把一道题的题卡设为迷你 shim 的当前组件：在同一个 hook 会话里选选项、填草稿、
 *  读按钮与结果行。`rerender()` 以同一份 props 重跑题卡（选择与草稿跨重跑保留）；
 *  会话期间不要再调用 `rig.view()`（那会重置 hook 槽）。 */
function askItemDriver(rig, questionId) {
  rig.view();
  const find = (node) => {
    if (node === null || typeof node !== 'object') return null;
    if (Array.isArray(node)) { for (const child of node) { const hit = find(child); if (hit) return hit; } return null; }
    if (typeof node.type === 'function' && node.props?.item?.questionId === questionId) return node;
    return find(node.children);
  };
  const itemNode = find(rig.react.__lastTree);
  assert.ok(itemNode !== null, `题卡 ${questionId} 在树中`);
  const first = rig.react.render(() => itemNode.type(itemNode.props));
  const group = (tree) => tree.children.find((node) => node?.props?.className === 'ats-ask-opts');
  return {
    first,
    rerender: () => { rig.react.__begin(); return itemNode.type(itemNode.props); },
    selectOption: (tree = first, index = 0) => { group(tree).children[index].props.onClick(); },
    typeDraft: (text, tree = first) => {
      group(tree).children.find((node) => node?.props?.className === 'ats-ask-custom').children[1].props.onChange({ target: { value: text } });
    },
    /** 把面板给这道题的在途记录补进题卡 props（AskList 的 pendingByKey 取的就是
     *  账本里的记录对象；同一 hook 会话重跑，题卡自己的忙位得以保留）。 */
    setPending: (record) => { itemNode.props.pendingOp = record; }
  };
}

/** 题卡树里的两个按钮与结果行。 */
function askCardOf(tree) {
  const card = { submit: null, skip: null, notes: [] };
  (function walk(node) {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const classes = String(node.props?.className ?? '').split(' ');
    if (classes.includes('ats-ask-submit')) card.submit = { props: node.props };
    if (classes.includes('ats-ask-skip')) card.skip = { props: node.props };
    if (node.props?.['data-note-kind'] !== undefined) {
      card.notes.push({
        kind: node.props['data-note-kind'], op: node.props['data-op'] ?? null,
        text: node.children.filter((child) => typeof child === 'string').join('').trim()
      });
    }
    walk(node.children);
  })(tree);
  return card;
}

/** 结果播报区的文本（AskAnnouncer 第二个 role="status" 区域）。 */
function askResultAnnouncement(react, product, ask) {
  const tree = react.render(() => product.AskAnnouncer({ ask }));
  const region = tree.children.find((child) => child?.props?.['data-ask-live'] === 'result');
  return region === undefined ? null : region.children.join('');
}

/** 可证拒绝的错误封套（§4.3：回显本次发送的操作身份；answer-rejected 带原因键）。 */
function afAnswerRejection(p, reasonKey = 'ask.rejectNothing') {
  return {
    ok: false,
    error: {
      code: 'async-tools/answer-rejected', message: 'rejected',
      details: {
        action: 'answer', operationId: p.operationId, sessionId: p.sessionId, generation: p.generation,
        batchId: p.batchId, questionId: p.questionId, reasonKey
      }
    }
  };
}

/** 回执重查的应答：按请求编号逐条回执（`shape(opId, payload)` 给出条目）。 */
function afReceiptsReply(submission, entriesOf) {
  const receipts = {};
  for (const opId of submission.operationIds) {
    const entry = entriesOf(opId);
    if (entry !== undefined) receipts[opId] = entry;
  }
  return Promise.resolve({ ok: true, value: { action: 'receipts', sessionId: submission.sessionId, generation: submission.generation, receipts } });
}

/** 等待反馈装置：回执判读装置＋可手动触发的显示定时器＋接管后的时钟＋面板视图。
 *  `rig.advance(ms)` 推进被接管的时钟（模型不收到通知：行派生与阶段按当前时刻
 *  现算，下一次渲染即读到推进后的阶段）。 */
async function mountFeedbackRig(prepare, windowExtras = {}) {
  afTakeClock();
  try {
    fixtureScopes.clear();
    const intervals = [];
    const timers = [];
    const react = makeMiniReact();
    const product = await loadClientProduct(react, {
      setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
      clearInterval() {},
      setTimeout: (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length; },
      clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].live = false; },
      ...windowExtras
    });
    const rig = mountReceiptRig(product, intervals, prepare);
    await rig.settle();
    rig.product = product;
    rig.react = react;
    rig.timers = timers;
    // 题卡实例化后其倒计时 interval 也会进 intervals——轮询只认模型那一个。
    rig.poll = async () => {
      const pollInterval = intervals.find((entry) => entry.ms === product.ASK_STATE_POLL_MS);
      pollInterval.fn();
      await rig.settle();
    };
    rig.liveTimers = () => timers.filter((timer) => timer.live).length;
    rig.fireTimers = async () => {
      const due = timers.filter((timer) => timer.live);
      for (const timer of due) { timer.live = false; timer.fn(); }
      await rig.settle();
    };
    rig.view = () => askPanelView(react, product, rig.model);
    /** 推进被接管的时钟。 */
    rig.advance = (ms) => { AF_CLOCK.now += ms; };
    /** 发起动作；收尾后时钟前进 1 毫秒——同一道题前后两次结果分出先后，与真实
     *  时钟下一致（结果行派生按时刻在旧结果与新结果之间取新的）。 */
    const act = rig.act;
    rig.act = async (action) => {
      const dones = await act(action);
      AF_CLOCK.now += 1;
      return dones;
    };
    /** 把第 index 条在途记录回拨到 elapsed 毫秒之前入账。 */
    rig.backdate = (elapsed, index = 0) => {
      const record = rig.snap().unconfirmedOps[index];
      assert.ok(record !== undefined, '在途记录在场');
      record.at = Date.now() - elapsed;
      return record;
    };
    /** 把指定动作的在途记录回拨（题级优先于加时：账本记录排在池记录之前）。 */
    rig.backdateAction = (action, elapsed) => {
      const record = rig.snap().unconfirmedOps.find((entry) => entry.action === action && entry.state === 'unconfirmed');
      assert.ok(record !== undefined, `${action} 在途记录在场`);
      record.at = Date.now() - elapsed;
      return record;
    };
    const dispose = rig.dispose;
    rig.dispose = () => { dispose(); afReleaseClock(); };
    return rig;
  } catch (error) {
    afReleaseClock();
    throw error;
  }
}

/** 记录到点时刻的假定时器（时序取证用）：`due` 按被接管的时钟计算，经
 *  mountFeedbackRig 的 windowExtras 接给产品。 */
function afDueTimers() {
  const timers = [];
  return {
    timers,
    windowExtras: {
      setTimeout: (fn, ms) => { timers.push({ fn, due: AF_CLOCK.now + ms, live: true }); return timers.length; },
      clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].live = false; }
    }
  };
}

/** 按真实定时器推进装置（时序取证）：面板像真实页面那样只在模型通知时重绘——首次
 *  渲染登记显示定时器，此后 `retainDisplay` 换成不重登记的替身（迷你 shim 的
 *  effect 每次渲染都重跑，真实页面只在挂载时登记一次）；显示定时器按到点时刻
 *  执行，轮询按间隔到点读一次（`pollBase`＝轮询登记时的时钟，即装置挂载时刻）。
 *  推进到 `end`，返回途中每次事件后的读数 `{at, label, hints}`——没有通知时画面
 *  沿用上一帧，hints 也照旧。 */
async function afRunTimers(rig, timers, pollBase, end) {
  rig.view();
  rig.model.retainDisplay = () => () => {};
  let latest = null;
  rig.model.store.subscribe(() => { latest = rig.view(); });
  latest = rig.view();
  const frames = [];
  const record = (label) => frames.push({
    at: AF_CLOCK.now, label,
    hints: latest.notes.filter((note) => note.kind === 'checking').map((note) => note.text)
  });
  let pollDue = pollBase + rig.product.ASK_STATE_POLL_MS;
  record('start');
  for (;;) {
    const due = timers.filter((entry) => entry.live && entry.due <= end).sort((a, b) => a.due - b.due)[0];
    const at = Math.min(due ? due.due : Infinity, pollDue);
    if (!(at <= end)) break;
    AF_CLOCK.now = Math.max(AF_CLOCK.now, at);
    if (due && due.due === at) {
      due.live = false;
      due.fn();
      await rig.settle();
      record('timer');
    } else {
      pollDue += rig.product.ASK_STATE_POLL_MS;
      await rig.poll();
      record('poll');
    }
  }
  return frames;
}

test('AF-01（ASK-ACTION-FEEDBACK-01）：回执 100 ms 内成功——全程标签「提交」、无等待属性、无提示行，随后出现「回答已提交。」', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    await rig.act('answer');
    const view = rig.view();
    const card = view.cards.get('b-shape/q1');
    assert.ok(card !== undefined, '题卡在场（题目到下一轮读取才出列）');
    assert.equal(card.submit.label, '提交', '标签保持动作名称');
    assert.equal(card.submit.props['data-waiting'], undefined, '无等待属性');
    assert.equal(card.submit.props['aria-busy'], undefined, '无 aria-busy');
    // 成功后题卡离场前保持锁定（设计 §3.2）：成功后的补读可能很慢，题卡仍在
    // 列表里时不能再对同一题发出第二次请求。
    assert.equal(card.submit.props['aria-disabled'], 'true', '成功后题卡离场前保持锁定');
    assert.equal(card.skip.props['aria-disabled'], 'true', '不答按钮同样保持锁定');
    assert.equal(card.submit.props['data-pending'], undefined, '结果已到达：不带在途操作编号');
    assert.equal(card.submit.props['data-locked'], undefined, '不发「已停止核对」的 data-locked');
    assert.equal(view.notes.filter((note) => note.kind === 'checking').length, 0, '无未确认提示行');
    assert.deepEqual(card.notes.map((note) => [note.kind, note.text, note.tone]), [['submitted', AF_ZH.submitted, 'neutral']],
      '题内一行成功确认（中性色）');
    // 中性色由行上的 data-tone 命中样式表的次要文字色规则（删掉属性或规则之一即红）。
    assert.deepEqual(card.notes.map((note) => note.toneAttr), ['neutral'], '确认行带 data-tone="neutral"');
    assert.match(rig.product.ASK_CSS,
      /\.ats-ask-note\[data-tone='neutral'\]\{[^}]*var\(--dsw-alias-label-secondary\)/,
      '样式表按 data-tone 取次要文字色');
    assert.equal(rig.snap().unconfirmedOps.length, 1, '记录留在账本（已落终局，下一轮回执重查后清出）');
    assert.equal(rig.snap().unconfirmedOps[0].state, 'accepted', '记录落终局');
    assert.equal(rig.snap().suppressedKeys.size, 0, '抑制解除');
  } finally {
    rig.dispose();
  }
});

test('AF-02（ASK-ACTION-FEEDBACK-01）：回执悬挂——295 ms 无等待属性；296 ms 起带 data-waiting、aria-busy 与图标，标签不变', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => new Promise(() => {});
    await rig.act('answer');
    const quiet = rig.view().cards.get('b-shape/q1');
    assert.equal(quiet.submit.label, '提交', '静默阶段标签不变');
    assert.equal(quiet.submit.props['data-waiting'], undefined, '不足 296 ms：无等待属性');
    assert.equal(quiet.submit.props['aria-busy'], undefined, '不足 296 ms：无 aria-busy');
    assert.equal(quiet.submit.props['aria-disabled'], 'true', '在途即锁定');
    for (const button of [quiet.submit, quiet.skip]) {
      assert.equal(button.props['data-locked'], undefined, '在途锁不发 data-locked（静默阶段外观与可用态相同）');
    }
    assert.equal(quiet.submit.icon, false, '不足 296 ms：无图标');
    rig.backdate(AF_ICON_MS - 1);
    const still = rig.view().cards.get('b-shape/q1');
    assert.equal(still.submit.props['data-waiting'], undefined, '295 ms 仍无等待属性');
    rig.backdate(AF_ICON_MS);
    const waiting = rig.view().cards.get('b-shape/q1');
    assert.equal(waiting.submit.label, '提交', '等待阶段标签不变');
    assert.equal(waiting.submit.props['data-waiting'], 'true', '296 ms 起带 data-waiting');
    assert.equal(waiting.submit.props['aria-busy'], 'true', '296 ms 起带 aria-busy');
    assert.equal(waiting.submit.icon, true, '296 ms 起按钮内出等待图标');
    // 等待状态只带在被点击的那个按钮上（需求 5.7.7「辅助技术能识别当前动作及
    // 等待状态」）：被互斥锁住的不答按钮只带锁定——两个按钮都忙时读屏分不清
    // 哪个动作在执行。
    assert.equal(waiting.skip.props['data-waiting'], undefined, '不答按钮不带 data-waiting');
    assert.equal(waiting.skip.props['aria-busy'], undefined, '不答按钮不带 aria-busy');
    assert.equal(waiting.skip.icon, false, '不答按钮内没有等待图标');
    assert.equal(waiting.skip.props['aria-disabled'], 'true', '不答按钮只是锁定');
    assert.equal(waiting.skip.props['data-pending'], waiting.submit.props['data-pending'], '两按钮带同一操作编号');
  } finally {
    rig.dispose();
  }
});

test('AF-03（ASK-ACTION-FEEDBACK-01）：回执丢失——6999 ms 无「无法确认」；7000 ms 起题内一行「无法确认回答是否送达。正在核对结果。」，等待属性消失', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    rig.backdate(AF_HINT_MS - 1);
    const quiet = rig.view();
    assert.equal(quiet.notes.length, 0, '6999 ms：无任何结果行');
    assert.equal(quiet.notes.some((note) => note.text.includes('无法确认')), false, '6999 ms：无「无法确认」文本');
    const quietCard = quiet.cards.get('b-shape/q1');
    assert.equal(quietCard.submit.props['aria-busy'], 'true', '提示前仍在等待阶段（aria-busy 在场）');
    rig.backdate(AF_HINT_MS);
    const hinted = rig.view();
    const card = hinted.cards.get('b-shape/q1');
    assert.deepEqual(card.notes.map((note) => [note.kind, note.text, note.dismiss]),
      [['checking', AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking, false]],
      '7000 ms 起题内动作行下一行「无法确认……」＋「正在核对结果。」，无「知道了」');
    assert.equal(card.notes[0].tone, 'neutral', '中性色');
    assert.equal(card.submit.props['data-waiting'], undefined, '提示出现后等待属性消失');
    assert.equal(card.submit.props['aria-busy'], undefined, '提示出现后无 aria-busy');
    assert.equal(card.submit.props['aria-disabled'], 'true', '仍锁定');
    assert.equal(card.submit.props['aria-describedby'], card.notes[0].id, '按钮经 aria-describedby 指向该行');
    assert.equal(hinted.notes.length, 1, '一行，不在面板顶部另出');
    assert.equal(rig.snap().unconfirmedOps[0].state, 'unconfirmed', '记录仍待核对');
  } finally {
    rig.dispose();
  }
});

test('AF-04（ASK-ACTION-FEEDBACK-01）：加时未确认——2999–6999 ms 无提示；7000 ms 起会话组出「无法确认是否已加时。正在核对结果。」', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.extend = () => Promise.reject(new Error('response lost'));
    await rig.act('extend');
    for (const elapsed of [AF_ICON_MS, 2999, 6999]) {
      rig.backdate(elapsed);
      const view = rig.view();
      assert.equal(view.notes.length, 0, `${elapsed} ms：无提示行`);
      assert.equal(view.extend.props['aria-disabled'], 'true', `${elapsed} ms：加时锁定`);
      assert.equal(view.extend.label, '增加等待时间', '加时标签不变');
    }
    rig.backdate(AF_HINT_MS);
    const view = rig.view();
    assert.deepEqual(view.notes.map((note) => [note.kind, note.text]), [['checking', AF_ZH.extendUnconfirmed + ' ' + AF_ZH.checking]],
      '7000 ms 起会话组内一行「无法确认是否已加时。」＋「正在核对结果。」');
    assert.ok(view.cards.size === 1 && view.cards.get('b-shape/q1').notes.length === 0, '加时行不落在题内');
    assert.equal(view.extend.props['data-waiting'], undefined, '提示出现后等待属性消失');
    assert.equal(view.extend.props['aria-describedby'], view.notes[0].id, '加时按钮经 aria-describedby 指向该行');
    assert.equal(view.text.includes('正在核对，请勿重复加时。'), false, '旧提示句不再出现');
  } finally {
    rig.dispose();
  }
});

test('AF-05（ASK-ACTION-FEEDBACK-01）：悬挂回执在等待阶段成功——等待属性立即消失、确认行立即出现；加时成功无任何提示行', async () => {
  const rig = await mountFeedbackRig();
  try {
    let releaseAnswer;
    rig.replies.answer = (p) => new Promise((resolve) => { releaseAnswer = () => resolve({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) }); });
    await rig.act('answer');
    rig.backdate(300);
    assert.equal(rig.view().cards.get('b-shape/q1').submit.props['data-waiting'], 'true', '300 ms：处于等待阶段');
    releaseAnswer();
    await rig.settle();
    const view = rig.view();
    const card = view.cards.get('b-shape/q1');
    assert.equal(card.submit.props['data-waiting'], undefined, '成功回执到达：等待属性立即消失');
    assert.equal(card.submit.props['aria-disabled'], 'true', '成功回执到达：题卡仍在列表里，保持锁定');
    assert.equal(card.skip.props['aria-disabled'], 'true', '不答按钮同样保持锁定');
    assert.deepEqual(card.notes.map((note) => [note.kind, note.text]), [['submitted', AF_ZH.submitted]], '确认行立即出现');

    // 加时：同一形态下没有任何提示行（只更新倒计时）。
    let releaseExtend;
    rig.replies.extend = (p) => new Promise((resolve) => { releaseExtend = () => resolve({ ok: true, value: receiptIdentity('extend', p, { extended: 60 }) }); });
    await rig.act('extend');
    rig.backdateAction('extend', 300);
    assert.equal(rig.view().extend.props['data-waiting'], 'true', '加时 300 ms：处于等待阶段');
    releaseExtend();
    await rig.settle();
    const after = rig.view();
    assert.equal(after.extend.props['data-waiting'], undefined, '加时成功：等待属性消失');
    assert.equal(after.extend.props['aria-disabled'], undefined, '加时成功：锁解除');
    assert.equal(after.notes.length, 1, '只剩此前那道题的成功确认行');
    assert.equal(after.notes[0].kind, 'submitted', '加时成功无任何提示行');
    assert.equal(after.text.includes(AF_ZH.extendDenied), false, '不出现加时结果句');
  } finally {
    rig.dispose();
  }
});

test('AF-06（ASK-ACTION-FEEDBACK-01）：在途期间同题提交与不答的程序化点击零请求；同会话加时在途时加时零请求；他题、他会话动作照常发出', async () => {
  const q1 = askItemFixture('s1', 'q1');
  const q2 = askItemFixture('s1', 'q2');
  const q3 = askItemFixture('s2', 'q3');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [q1, q2, q3]; });
  try {
    const { model } = rig;
    rig.replies.answer = (p) => (p.questionId === 'q1' ? new Promise(() => {}) : { ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    const onDone = () => {};
    model.actions.answer(q1, [0], undefined, onDone);
    await rig.settle();
    assert.equal(rig.calls.answer, 1, '首笔发出');
    rig.backdate(300);
    // 在途期间的程序化点击：按钮不用原生禁用、用 aria-disabled，由处理函数复查拒绝。
    const view = rig.view();
    assert.equal(view.cards.get('b-s1/q1').submit.props['aria-disabled'], 'true', '同题提交锁定');
    assert.equal(view.cards.get('b-s1/q1').skip.props['aria-disabled'], 'true', '同题不答锁定');
    view.cards.get('b-s1/q1').submit.props.onClick();
    view.cards.get('b-s1/q1').skip.props.onClick();
    await rig.settle();
    assert.equal(rig.calls.answer, 1, '同题提交零请求');
    assert.equal(rig.calls.ignore, 0, '同题不答零请求');
    model.actions.answer(q2, [0], undefined, onDone);
    model.actions.answer(q3, [0], undefined, onDone);
    await rig.settle();
    assert.equal(rig.calls.answer, 3, '他题、他会话动作照常发出');
    // 加时在途（锁按会话：设计 §3.1「加时按会话」）：同会话加时零请求，他会话加时照常。
    rig.replies.extend = (p) => (p.sessionId === 's1' ? new Promise(() => {}) : { ok: true, value: receiptIdentity('extend', p, { extended: 60 }) });
    const extended = rig.view();
    assert.equal(extended.extend.props['aria-disabled'], undefined, '题级在途不锁加时（设计 §3.4：题级记录不影响同会话加时）');
    extended.extend.props.onClick();
    await rig.settle();
    assert.equal(rig.calls.extend, 1, '同会话加时照常发出（题级在途不阻止）');
    const lockedView = rig.view();
    assert.equal(lockedView.extend.props['aria-disabled'], 'true', '加时在途：同会话加时锁定');
    lockedView.extend.props.onClick();
    model.actions.extendSession('s1', onDone);
    await rig.settle();
    assert.equal(rig.calls.extend, 1, '同会话加时零请求');
    model.actions.extendSession('s2', onDone);
    await rig.settle();
    assert.equal(rig.calls.extend, 2, '他会话加时照常发出');
  } finally {
    rig.dispose();
  }
});

test('AF-07（ASK-ACTION-FEEDBACK-01）：提示在场期间同上仍零请求；仍在核对的行没有「知道了」，调用收起也不出', async () => {
  const rig = await mountFeedbackRig();
  try {
    const { model } = rig;
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    rig.backdate(AF_HINT_MS + 500);
    const view = rig.view();
    const card = view.cards.get('b-shape/q1');
    assert.equal(card.notes[0].dismiss, false, '仍在核对的行没有「知道了」');
    const onDone = () => {};
    rig.view().cards.get('b-shape/q1').submit.props.onClick();
    rig.view().cards.get('b-shape/q1').skip.props.onClick();
    await rig.settle();
    void onDone;
    assert.equal(rig.calls.answer + rig.calls.ignore + rig.calls.extend, 1, '提示在场期间仍零新请求');
    model.actions.dismissUnconfirmedOp(card.submit.props['data-pending']);
    const after = rig.view();
    assert.equal(after.cards.get('b-shape/q1').notes.length, 1, '收起调用不隐藏仍在核对的行');
    assert.equal(after.cards.get('b-shape/q1').submit.props['aria-disabled'], 'true', '锁不因收起解除');
  } finally {
    rig.dispose();
  }
});

test('AF-08（ASK-ACTION-FEEDBACK-01）：回执丢失后每轮回执重查携带本操作编号、动作请求计数不增；身份不符的回执不落终局', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    const opId = rig.snap().unconfirmedOps[0].opId;
    const seen = [];
    rig.remote.receipts = (submission) => {
      seen.push(submission);
      return afReceiptsReply(submission, () => ({
        state: 'accepted',
        receipt: { action: 'answer', operationId: 'someone-else', sessionId: 's1', generation: 7, batchId: 'b-shape', questionId: 'q1', outcome: 'delivered' }
      }));
    };
    await rig.poll();
    await rig.poll();
    assert.equal(seen.length, 2, '每轮读取后重查一次');
    for (const submission of seen) assert.ok(submission.operationIds.includes(opId), '重查携带本操作编号');
    assert.equal(rig.calls.answer, 1, '动作请求计数不增');
    const state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 1, '身份不符的回执不落终局');
    assert.equal(state.unconfirmedOps[0].state, 'unconfirmed', '仍在核对');
    assert.equal(state.opConfirmations.length, 0, '没有成功确认行');
  } finally {
    rig.dispose();
  }
});

test('AF-09（ASK-ACTION-FEEDBACK-01）：等待期间两个按钮的 disabled 缺席、aria-disabled="true"（原生禁用会让已聚焦按钮失焦）；原生禁用原因仍在', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => new Promise(() => {});
    await rig.act('answer');
    rig.backdate(300);
    // 题卡设为当前组件并选一个选项：答案有效、未处于输入法组合期。
    const driver = askItemDriver(rig, 'q1');
    driver.selectOption();
    const card = askCardOf(driver.rerender());
    assert.notEqual(card.submit.props.disabled, true, '提交：在途锁不用原生 disabled');
    assert.equal(card.submit.props['aria-disabled'], 'true', '提交：锁定由 aria-disabled 表达');
    assert.equal(card.submit.props['aria-busy'], 'true', '提交：等待阶段 aria-busy');
    assert.notEqual(card.skip.props.disabled, true, '不答：在途锁不用原生 disabled');
    assert.equal(card.skip.props['aria-disabled'], 'true', '不答：锁定由 aria-disabled 表达');
    assert.equal(typeof card.submit.props.onClick, 'function', '按钮仍可激活（点击由处理函数复查拒绝）');
    // 答案无效仍是原生 disabled：未选择、未填自定义时提交按钮原生禁用；不答不受影响。
    const fresh = await mountFeedbackRig();
    try {
      const freshCard = fresh.view().cards.get('b-shape/q1');
      assert.equal(freshCard.submit.props.disabled, true, '答案无效：原生 disabled');
      assert.notEqual(freshCard.skip.props.disabled, true, '不答不受答案有效性影响');
    } finally {
      fresh.dispose();
    }
  } finally {
    rig.dispose();
  }
});

test('AF-10（ASK-ACTION-FEEDBACK-01）：明确拒绝与 7 秒未确认后选择与自定义草稿原样', async () => {
  const build = async (reply) => {
    // 多选题：预设项与自定义可同时选中，一次覆盖两种作答状态。
    const rig = await mountFeedbackRig((r) => { r.item.multiSelect = true; r.stateValue.items = [r.item]; });
    rig.replies.answer = reply;
    const driver = askItemDriver(rig, 'q1');
    driver.selectOption();
    driver.typeDraft('草稿');
    const onDone = () => {};
    rig.model.actions.answer(rig.item, [0], '草稿', onDone);
    await rig.settle();
    rig.driver = driver;
    return rig;
  };
  const selectionOf = (tree) => {
    const group = tree.children.find((node) => node?.props?.className === 'ats-ask-opts');
    return {
      checked: group.children[0].props['aria-checked'],
      custom: group.children.find((node) => node?.props?.className === 'ats-ask-custom')
    };
  };
  // 明确拒绝（服务端校验未通过）。
  const rejected = await build((p) => afAnswerRejection(p));
  try {
    const state = selectionOf(rejected.driver.rerender());
    assert.equal(state.checked, 'true', '拒绝后已选项保留');
    assert.equal(state.custom.props['data-selected'], 'true', '拒绝后自定义选中保留');
    assert.equal(state.custom.children[1].props.value, '草稿', '拒绝后草稿保留');
    assert.equal(rejected.snap().suppressedKeys.size, 0, '拒绝后可再提交');
  } finally {
    rejected.dispose();
  }
  // 7 秒未确认。
  const unconfirmed = await build(() => Promise.reject(new Error('response lost')));
  try {
    unconfirmed.backdate(AF_HINT_MS + 100);
    const tree = unconfirmed.driver.rerender();
    const state = selectionOf(tree);
    assert.equal(state.checked, 'true', '未确认后已选项保留');
    assert.equal(state.custom.children[1].props.value, '草稿', '未确认后草稿保留');
    assert.equal(unconfirmed.snap().suppressedKeys.size, 1, '未确认期间抑制不解除（仍锁定）');
  } finally {
    unconfirmed.dispose();
  }
});

test('AF-11（ASK-ACTION-FEEDBACK-01）：未确认行不含重试句；只有原操作已证未生效且目标可操作时按钮才恢复可用', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    rig.backdate(AF_HINT_MS);
    const hinted = rig.view();
    const row = hinted.cards.get('b-shape/q1').notes[0];
    assert.equal(row.text.includes('重试'), false, '未确认行不含重试句');
    assert.equal(row.text.includes('原会话'), false, '未确认行不引导他处');
    assert.equal(hinted.cards.get('b-shape/q1').submit.props['aria-disabled'], 'true', '未证未生效前仍锁定');
    // 原操作被证未生效（回执重查：缺席且受理窗已届满）→ 锁解除、行换「回答未提交。」。
    const opId = rig.snap().unconfirmedOps[0].opId;
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceClosed: true }));
    await rig.poll();
    void opId;
    const settled = rig.view();
    const card = settled.cards.get('b-shape/q1');
    assert.equal(card.submit.props['aria-disabled'], undefined, '已证未生效：按钮恢复可用');
    assert.deepEqual(card.notes.map((note) => note.text), [AF_ZH.notSubmitted], '行换「回答未提交。」');
    assert.equal(card.notes[0].text.includes('重试'), false, '仍不含重试句');
  } finally {
    rig.dispose();
  }
});

test('AF-12（ASK-ACTION-FEEDBACK-01）：「打开会话」只在会话组头出现一次；行内不带跳转；会话不可打开时只留事实句', async () => {
  const rig = await mountFeedbackRig();
  try {
    fixtureScopes.add('s1');
    rig.replies.answer = (p) => afAnswerRejection(p);
    await rig.act('answer');
    const open = rig.view();
    assert.equal(open.jumps, 1, '组头恰一个「打开会话」');
    assert.equal(open.notes.length, 1, '一行结果');
    assert.deepEqual(open.notes[0].text.split(' ').slice(-1), [AF_ZH.rejectNothing], '拒绝行＝事实句＋原因句');
    assert.equal(open.notes[0].text.includes('打开会话'), false, '行内不带跳转');
    // 会话不可打开：题目出列、作用域撤走后，行仍在、只留事实句。
    fixtureScopes.clear();
    rig.stateValue.items = [];
    await rig.poll();
    const closed = rig.view();
    assert.equal(closed.jumps, 0, '不可打开的会话没有跳转按钮');
    assert.equal(closed.notes.length, 1, '结果行仍可达');
    assert.equal(closed.notes[0].text.includes(AF_ZH.notSubmitted), true, '事实句在场');
    assert.equal(closed.notes[0].text.includes('打开会话'), false, '只留事实句');
  } finally {
    rig.dispose();
  }
});

test('AF-13（ASK-ACTION-FEEDBACK-01）：题目因他处结清出列而原操作仍未确认——满 7 秒所属会话组保留一行，含动作句与题干', async () => {
  const rig = await mountFeedbackRig();
  try {
    fixtureScopes.add('s1');
    rig.replies.answer = () => new Promise(() => {});
    await rig.act('answer');
    rig.stateValue.items = [];
    await rig.poll();
    const before = rig.view();
    assert.equal(before.cards.size, 0, '题已出列');
    assert.equal(before.notes.length, 0, '不足 7 秒：不出行');
    rig.backdate(AF_HINT_MS);
    const view = rig.view();
    assert.equal(view.notes.length, 1, '所属会话组保留一行');
    assert.equal(view.notes[0].kind, 'checking', '仍核对');
    assert.ok(view.notes[0].text.startsWith(AF_ZH.submitUnconfirmed), '含动作句');
    assert.ok(view.notes[0].text.endsWith('题目'), '题已离场：句末附题干辨认');
    assert.equal(view.notes[0].text.includes(' · 题目'), true, '题干以间隔号接在动作句后');
  } finally {
    rig.dispose();
  }
});

test('AF-14（ASK-ACTION-FEEDBACK-01）：statusGaps 有缺口时面板不出对应行，显形不受影响，快照仍可读', async () => {
  const rig = await mountFeedbackRig((r) => {
    r.stateValue.items = [];
    r.stateValue.statusGaps = [{ batchId: 'b-x', sessionId: 's1', questionIds: ['q9'], kind: 'unconfirmed' }];
  });
  try {
    const state = rig.snap();
    assert.equal(state.statusGaps.length, 1, '快照仍可读');
    const view = rig.view();
    assert.equal(view.notes.length, 0, '不出缺口行');
    assert.equal(view.text.includes('q9'), false, '不显示缺口题号');
    assert.equal(rig.product.askHasFace(state), false, '缺口不计入显形');
    assert.equal(rig.product.AskOverlaySeat({ ask: rig.model }), null, 'overlay 座位不挂载');
  } finally {
    rig.dispose();
  }
});

test('AF-15（ASK-ACTION-FEEDBACK-01）：题干被撤权清空的未确认记录只显示动作句', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => new Promise(() => {});
    await rig.act('answer');
    rig.stateValue.items = [];
    await rig.poll();
    const state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 0, '撤权后记录退出在途派生');
    const view = rig.view();
    assert.equal(view.notes.length, 1, '一行结果');
    assert.equal(view.notes[0].kind, 'stopped', '已停止核对、仍未确认');
    assert.ok(view.notes[0].text.startsWith(AF_ZH.submitUnconfirmed), '动作句在场');
    assert.equal(view.notes[0].text.includes('题目'), false, '题干已清空，不回退显示');
    assert.equal(view.notes[0].text.includes('op.'), false, '不显示操作编号');
    assert.equal(view.notes[0].text.includes(AF_ZH.checking), false, '不附「正在核对结果。」');
    assert.equal(view.notes[0].dismiss, true, '带「知道了」');
  } finally {
    rig.dispose();
  }
});

test('AF-16（ASK-ACTION-FEEDBACK-01）：三个时点是常量；假时钟越过三个时点后账本状态、抑制表、动作请求计数不变', async () => {
  const rig = await mountFeedbackRig();
  try {
    const { product } = rig;
    assert.equal(product.ASK_WAIT_ICON_MS, AF_ICON_MS, '图标时点 296 ms（实页校准：最大 p99 98.7 ms 的 3 倍）');
    assert.equal(product.ASK_UNCONFIRMED_HINT_MS, AF_HINT_MS, '提示时点 7000 ms');
    assert.equal(product.ASK_RESULT_NOTE_MS, AF_NOTE_MS, '确认行停留 5000 ms');
    assert.equal(product.ASK_EXTEND_FEEDBACK_GRACE_MS, undefined, '3000 ms 宽限已撤');
    rig.replies.answer = () => new Promise(() => {});
    await rig.act('answer');
    const before = rig.snap();
    const opId = before.unconfirmedOps[0].opId;
    const suppressBefore = before.suppressedKeys.size;
    rig.view();
    assert.equal(rig.liveTimers(), 1, '挂载后瞄准下一个显示时点');
    const readsBefore = rig.calls.state;
    const receiptsBefore = rig.calls.receipts;
    rig.fireTimers();
    rig.view();
    rig.fireTimers();
    const after = rig.snap();
    assert.equal(rig.calls.state, readsBefore, '显示定时器不触发读取');
    assert.equal(rig.calls.receipts, receiptsBefore, '显示定时器不触发重查');
    assert.equal(rig.calls.answer, 1, '不重发动作');
    assert.equal(after.unconfirmedOps.length, 1, '账本记录数不变');
    assert.equal(after.unconfirmedOps[0].state, 'unconfirmed', '记录仍待核对');
    assert.equal(after.unconfirmedOps[0].opId, opId, '同一操作');
    assert.equal(after.suppressedKeys.size, suppressBefore, '抑制表不变');
    assert.equal(rig.liveTimers(), 1, '越过时点后仍有一个瞄准的显示定时器');
  } finally {
    rig.dispose();
  }
});

test('AF-17（ASK-ACTION-FEEDBACK-01）：题级与加时的调用同步抛错——回调恰一次、无未处理拒绝、无在途记录、立即解锁；行各按文案；不进 7 秒提示', async () => {
  const guard = watchUnhandledRejections();
  const rig = await mountFeedbackRig();
  try {
    rig.remote.answer = () => { throw new Error('boom'); };
    const dones = await rig.act('answer');
    await rig.tick();
    assert.deepEqual(dones, [false], '回调恰一次、结果为未成功');
    assert.deepEqual(guard.seen, [], '无未处理拒绝');
    let state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 0, '入账撤销：账本里没有这次操作的记录');
    assert.equal(state.stoppedOps.length, 0, '不进已停止核对');
    assert.equal(state.suppressedKeys.size, 0, '立即解锁（防重投抑制随之撤销）');
    assert.deepEqual(rig.view().cards.get('b-shape/q1').notes.map((note) => [note.kind, note.text]),
      [['notSent', AF_ZH.notSubmitted]], '行＝「回答未提交。」');
    // 不答的调用同步抛错同样收尾（回调恰一次、无未处理拒绝、无在途记录、立即解锁、
    // 行按不答句、不进 7 秒提示）；同题此前那行「回答未提交。」被新结果替换。
    rig.remote.ignore = () => { throw new Error('boom'); };
    const ignoreDones = await rig.act('ignore');
    await rig.tick();
    assert.deepEqual(ignoreDones, [false], '不答回调恰一次、结果为未成功');
    assert.deepEqual(guard.seen, [], '不答同样无未处理拒绝');
    state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 0, '不答入账同样撤销');
    assert.equal(state.stoppedOps.length, 0, '不答不进已停止核对');
    assert.equal(state.suppressedKeys.size, 0, '不答立即解锁');
    assert.deepEqual(rig.view().cards.get('b-shape/q1').notes.map((note) => [note.kind, note.text]),
      [['notSent', AF_ZH.notSkipped]], '行＝「没有标记为不答。」');
    let extendCalls = 0;
    rig.remote.extend = () => { extendCalls += 1; throw new Error('boom'); };
    const extendDones = await rig.act('extend');
    await rig.tick();
    assert.deepEqual(extendDones, [false], '加时回调恰一次');
    assert.deepEqual(guard.seen, [], '加时同样无未处理拒绝');
    state = rig.snap();
    assert.equal(state.absentExtendSessions.size, 0, '加时无在途记录');
    assert.equal(state.unconfirmedOps.length, 0, '加时入账同样撤销');
    const view = rig.view();
    assert.deepEqual(view.notes.filter((note) => note.kind.startsWith('extend')).map((note) => [note.kind, note.text]),
      [['extendDenied', AF_ZH.extendDenied + ' ' + AF_ZH.extendDeniedHint]], '加时行两句');
    assert.equal(view.extend.props['aria-disabled'], undefined, '加时锁解除');
    rig.remote.extend = (p) => { extendCalls += 1; return { ok: true, value: receiptIdentity('extend', p, { extended: 60 }) }; };
    await rig.act('extend');
    assert.equal(extendCalls, 2, '下一次加时照常发出');
    assert.equal(rig.view().notes.some((note) => note.text.includes(AF_ZH.checking)), false, '不进 7 秒提示');
  } finally {
    rig.dispose();
    guard.stop();
  }
});

test('AF-18（ASK-ACTION-FEEDBACK-01）：词典——六个删除键两语不再出现；三个新增键与表逐字一致；zh/en 键集相等', async () => {
  const product = await loadClientProduct(makeMiniReact(), { setInterval: () => 0, clearInterval() {} });
  const { zh, en } = product.DICTIONARIES;
  for (const key of ['ask.submitting', 'ask.skipInProgress', 'ask.unconfirmedWaitRefresh', 'ask.deliveryUnconfirmed', 'ask.deliveryUnconfirmedHint', 'ask.extendUnconfirmedHint']) {
    assert.equal(Object.hasOwn(zh, key), false, `zh 无 ${key}`);
    assert.equal(Object.hasOwn(en, key), false, `en 无 ${key}`);
  }
  assert.equal(zh['ask.submitted'], '回答已提交。');
  assert.equal(zh['ask.skipped'], '已标记为不答。');
  assert.equal(zh['ask.checking'], '正在核对结果。');
  assert.equal(en['ask.submitted'], 'Answer submitted.');
  assert.equal(en['ask.skipped'], 'Question marked as skipped.');
  assert.equal(en['ask.checking'], 'Checking the result.');
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh/en 键集相等');
  assert.equal(Object.values(zh).some((text) => text.includes('正在核对，请勿重复加时。')), false, '旧加时提示句不再出现');
  assert.equal(Object.values(zh).some((text) => text === '正在提交…'), false, '「正在提交…」不再作按钮标签');
});

test('AF-19（ASK-ACTION-FEEDBACK-01）：题已离场、原操作未决且没有其他内容——0–7 秒两种座位都不挂载；满 7 秒挂载且有一行', async () => {
  const rig = await mountFeedbackRig();
  try {
    fixtureScopes.add('s1');
    rig.replies.answer = () => new Promise(() => {});
    await rig.act('answer');
    rig.stateValue.items = [];
    await rig.poll();
    rig.backdate(300);
    let state = rig.snap();
    assert.equal(state.items.length, 0, '题已出列');
    assert.equal(rig.product.askHasFace(state), false, '不足 7 秒不显形');
    assert.equal(askSeatView(rig, 'overlay'), null, 'overlay 座位不挂载');
    assert.equal(askSeatView(rig, 'sidebar'), null, 'sidebar 座位不挂载');
    rig.backdate(AF_HINT_MS);
    state = rig.snap();
    assert.equal(rig.product.askHasFace(state), true, '满 7 秒显形');
    assert.ok(askSeatView(rig, 'overlay') !== null, 'overlay 座位挂载');
    assert.ok(askSeatView(rig, 'sidebar') !== null, 'sidebar 座位挂载');
    assert.equal(rig.view().notes.length, 1, '挂载即有一行');
  } finally {
    rig.dispose();
  }
});

test('AF-20（ASK-ACTION-FEEDBACK-01）：7 秒提示在场时成功回执到达——提示行立即消失、等待属性不在场、确认行出现且只播报一次', async () => {
  const rig = await mountFeedbackRig();
  try {
    let release;
    rig.replies.answer = (p) => new Promise((resolve) => { release = () => resolve({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) }); });
    await rig.act('answer');
    const pendingOpId = rig.snap().unconfirmedOps[0].opId;
    rig.backdate(AF_HINT_MS + 1000);
    const hinted = rig.view();
    assert.equal(hinted.notes.length, 1, '提示行在场');
    // 探针锚点：被锁定的按钮带本次操作编号，行按同一编号绑定（等待图标校准的
    // 终点判据靠它把「这行」认作「这次点击」的结果）。
    assert.equal(hinted.cards.get('b-shape/q1').submit.props['data-pending'], pendingOpId, '按钮的 data-pending 是本次操作编号');
    assert.equal(hinted.cards.get('b-shape/q1').notes[0].op, pendingOpId, '结果行的 data-op 绑定本次操作编号');
    const seqBefore = rig.snap().resultAnnounce?.seq ?? 0;
    release();
    await rig.settle();
    const view = rig.view();
    const card = view.cards.get('b-shape/q1');
    assert.equal(view.notes.length, 1, '仍只有一行');
    assert.deepEqual(card.notes.map((note) => [note.kind, note.op, note.text]),
      [['submitted', pendingOpId, AF_ZH.submitted]], '提示行换成确认行');
    assert.equal(card.submit.props['data-waiting'], undefined, '无等待属性');
    assert.equal(card.submit.props['aria-busy'], undefined, '无 aria-busy');
    assert.equal(card.submit.props['aria-disabled'], 'true', '成功后题卡离场前保持锁定');
    assert.equal(card.submit.props['data-pending'], undefined, '结果已到达：不再带在途操作编号');
    const announced = askResultAnnouncement(rig.react, rig.product, rig.model);
    assert.ok(announced.startsWith(AF_ZH.submitted), '播报确认行');
    rig.view();
    rig.view();
    assert.equal(rig.snap().resultAnnounce.seq, seqBefore + 1, '同一行不重复播报');
    // 题卡离场后锁解除（题目出列，下一题可正常操作）。
    rig.stateValue.items = [];
    await rig.poll();
    assert.equal(rig.snap().suppressedKeys.size, 0, '题卡离场后无残留抑制');
    assert.equal(rig.snap().acceptedLocks.size, 0, '题卡离场后成功锁清除');
  } finally {
    rig.dispose();
  }
});

test('AF-21（ASK-ACTION-FEEDBACK-01）：7 秒提示在场时明确拒绝到达——提示行立即消失、拒绝行出现且只播报一次，锁解除', async () => {
  const rig = await mountFeedbackRig();
  try {
    let release;
    rig.replies.answer = (p) => new Promise((resolve) => { release = () => resolve(afAnswerRejection(p)); });
    await rig.act('answer');
    rig.backdate(AF_HINT_MS + 1000);
    assert.equal(rig.view().notes.length, 1, '提示行在场');
    const seqBefore = rig.snap().resultAnnounce?.seq ?? 0;
    release();
    await rig.settle();
    const view = rig.view();
    const card = view.cards.get('b-shape/q1');
    assert.equal(view.notes.length, 1, '提示行被拒绝行替换');
    assert.deepEqual(card.notes.map((note) => [note.kind, note.text]), [['rejected', AF_ZH.notSubmitted + ' ' + AF_ZH.rejectNothing]], '拒绝行＝两句');
    assert.deepEqual(card.notes.map((note) => note.toneAttr), ['error'], '拒绝行带 data-tone="error"（错误色）');
    assert.equal(card.notes[0].tone, 'error', '错误色');
    assert.equal(card.submit.props['aria-disabled'], undefined, '锁解除');
    assert.equal(card.submit.props['data-waiting'], undefined, '无等待属性');
    assert.ok(askResultAnnouncement(rig.react, rig.product, rig.model).startsWith(AF_ZH.notSubmitted), '播报拒绝行');
    rig.view();
    assert.equal(rig.snap().resultAnnounce.seq, seqBefore + 1, '同一行不重复播报');
  } finally {
    rig.dispose();
  }
});

test('AF-22（ASK-ACTION-FEEDBACK-01）：题级缺席且受理窗未届满——留在缺席待证实池、行「无法确认……正在核对结果。」、同题锁定、每轮重查携带该编号、加时照常；每次重查至多 32 条', async () => {
  const items = Array.from({ length: 33 }, (_, index) => askItemFixture('s1', 'q' + index));
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = items; });
  try {
    const onDone = () => {};
    for (const item of items) {
      rig.replies.answer = () => Promise.reject(new Error('response lost'));
      rig.model.actions.answer(item, [0], undefined, onDone);
      await rig.settle();
    }
    assert.equal(rig.snap().unconfirmedOps.length, 33, '全部在途');
    const seen = [];
    rig.remote.receipts = (submission) => {
      seen.push(submission);
      return afReceiptsReply(submission, () => ({ state: 'absent', acceptanceOpen: true }));
    };
    await rig.poll();
    await rig.poll();
    assert.equal(rig.snap().unconfirmedOps.length, 33, '仍全部在途（池内待证实）');
    assert.equal(rig.snap().goneOpCount, 0, '不进历史集');
    assert.ok(seen.every((submission) => submission.operationIds.length <= 32), '每次重查至多 32 条');
    assert.equal(new Set(seen.flatMap((submission) => submission.operationIds)).size, 33, '两轮覆盖全部 33 条');
    assert.equal(rig.calls.answer, 33, '动作请求计数不增');
    // 行与锁：回拨第一条在途记录（重查轮转下它是最后入池的 q32）。
    const aged = rig.backdate(AF_HINT_MS);
    const view = rig.view();
    const agedKey = aged.scope.batchId + '/' + aged.scope.questionId;
    const card = view.cards.get(agedKey);
    assert.deepEqual(card.notes.map((note) => note.text), [AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking], '行「无法确认……」＋「正在核对结果。」');
    assert.equal(card.submit.props['aria-disabled'], 'true', '同题提交锁定');
    assert.equal(card.skip.props['aria-disabled'], 'true', '同题不答锁定');
    assert.equal(view.notes.length, 1, '只回拨了一条：一行');
    assert.equal(view.cards.get('b-s1/q0').notes.length, 0, '未回拨的在途记录不出行');
    // 同会话加时照常可点且请求发出。
    rig.replies.extend = (p) => ({ ok: true, value: receiptIdentity('extend', p, { extended: 60 }) });
    await rig.act('extend');
    assert.equal(rig.calls.extend, 1, '加时请求发出');
  } finally {
    rig.dispose();
  }
});

test('AF-23（ASK-ACTION-FEEDBACK-01）：缺席届满——题级行「回答未提交。」立即解锁、无重试句；加时行两句；两次文本变化各播报一次', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceOpen: true }));
    await rig.poll();
    assert.equal(rig.snap().unconfirmedOps.length, 1, '先入缺席待证实池');
    const seqBefore = rig.snap().resultAnnounce?.seq ?? 0;
    rig.backdate(AF_HINT_MS);
    const hinted = rig.view();
    assert.equal(hinted.notes[0].kind, 'checking', '7 秒提示已出');
    // 提示行出现后的下一次通知（定时器到点或轮询）——提示行文本播报一次。
    await rig.poll();
    assert.equal(rig.snap().resultAnnounce.seq, seqBefore + 1, '7 秒提示播报一次');
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceClosed: true }));
    await rig.poll();
    const view = rig.view();
    const card = view.cards.get('b-shape/q1');
    assert.deepEqual(card.notes.map((note) => note.text), [AF_ZH.notSubmitted], '题级行「回答未提交。」');
    assert.equal(card.notes[0].text.includes(AF_ZH.checking), false, '不附「正在核对结果。」');
    assert.equal(card.notes[0].text.includes('重试'), false, '无重试句');
    assert.equal(card.submit.props['aria-disabled'], undefined, '立即解锁');
    assert.equal(rig.snap().suppressedKeys.size, 0, '抑制解除');
    assert.equal(rig.snap().resultAnnounce.seq, seqBefore + 2, '结果行文本变化再播报一次：共两次');
    assert.equal(rig.snap().goneOpCount, 1, '记录入历史集');
    // 加时：缺席届满→两句行、解锁。未确认出口会立即补查一次，缺席未届满的回执先就位。
    rig.replies.extend = () => Promise.reject(new Error('response lost'));
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceOpen: true }));
    await rig.act('extend');
    assert.equal(rig.snap().unconfirmedOps.length, 1, '加时记录入缺席待证实池');
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceClosed: true }));
    await rig.poll();
    const after = rig.view();
    // 加时行落在组头下的状态格里，排在题目之前（需求 §4.3「立即在该会话组显示」）。
    const extendRow = after.notes.find((note) => note.text.includes(AF_ZH.extendDenied));
    assert.equal(extendRow?.text, AF_ZH.extendDenied + ' ' + AF_ZH.extendDeniedHint, '加时行两句');
    assert.equal(after.extend.props['aria-disabled'], undefined, '加时解锁');
    assert.equal(rig.snap().absentExtendSessions.size, 0, '不再阻止加时');
  } finally {
    rig.dispose();
  }
});

test('AF-24（ASK-ACTION-FEEDBACK-01）①：换代收尾——容量池与缺席待证实池里的旧代记录立即出行、锁解除，不出「回答未提交。」', async () => {
  const rig = await mountFeedbackRig();
  try {
    fixtureScopes.add('s1');
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    const inPool = rig.snap().unconfirmedOps[0].opId;
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceOpen: true }));
    await rig.poll();
    assert.equal(rig.snap().unconfirmedOps.length, 1, '题级记录入缺席待证实池');
    rig.replies.extend = () => Promise.reject(new Error('response lost'));
    await rig.act('extend');
    await rig.poll();
    const ops = rig.snap().unconfirmedOps;
    assert.equal(ops.length, 2, '加时记录同样入池');
    assert.equal(ops[0].opId, inPool, '原记录仍在');
    rig.stateValue.generation = 8;
    await rig.poll();
    const state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 0, '旧代记录退出在途派生');
    assert.equal(state.stoppedOps.length, 2, '两条进入已停止核对');
    const view = rig.view();
    const texts = view.notes.map((note) => note.text).sort();
    assert.deepEqual(texts, [AF_ZH.extendUnconfirmed, AF_ZH.submitUnconfirmed].sort(), '各一句「无法确认……」');
    for (const note of view.notes) {
      assert.equal(note.kind, 'stopped', '已停止核对');
      assert.equal(note.dismiss, true, '带「知道了」');
      assert.equal(note.text.includes(AF_ZH.checking), false, '不附「正在核对结果。」');
      assert.equal(note.text.includes('重试'), false, '无重试句');
    }
    assert.equal(view.text.includes(AF_ZH.notSubmitted), false, '不出「回答未提交。」');
    assert.equal(view.cards.get('b-shape/q1').submit.props['aria-disabled'], undefined, '题级锁解除');
    assert.equal(view.extend.props['aria-disabled'], undefined, '加时锁解除');
    assert.equal(state.suppressedKeys.size, 0, '抑制解除');
  } finally {
    rig.dispose();
  }
});

test('AF-24（ASK-ACTION-FEEDBACK-01）②：plain gone——下一次重查回同样的 gone 后记录进历史集，行立即出现、同题抑制不解除、此后不再重查', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'gone' }) });
    await rig.act('answer');
    let state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 1, '直回执无终局：记录仍在途');
    assert.equal(state.unconfirmedOps[0].state, 'unconfirmed', '待核对');
    assert.equal(rig.view().notes.length, 0, '此前不出行');
    const payload = rig.sent.answer[0];
    let requeryCount = 0;
    rig.remote.receipts = (submission) => {
      requeryCount += 1;
      return afReceiptsReply(submission, () => ({ state: 'accepted', receipt: receiptIdentity('answer', payload, { outcome: 'gone' }) }));
    };
    await rig.poll();
    state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 0, '记录离开在途派生');
    assert.equal(state.goneOpCount, 1, '记录进历史集');
    assert.equal(state.suppressedKeys.size, 1, '同题抑制不解除');
    const view = rig.view();
    assert.equal(view.notes.length, 1, '行立即出现（不等 7 秒）');
    assert.deepEqual([view.notes[0].kind, view.notes[0].text, view.notes[0].dismiss], ['stopped', AF_ZH.submitUnconfirmed, true], '一句「无法确认……」＋「知道了」');
    assert.equal(view.cards.get('b-shape/q1').submit.props['aria-disabled'], 'true', '题仍可见：仍锁定');
    assert.equal(view.cards.get('b-shape/q1').submit.props['data-pending'], state.stoppedOps[0].opId, '锁定带原操作编号');
    assert.equal(view.cards.get('b-shape/q1').submit.props['aria-busy'], undefined, '已停止核对：无 aria-busy');
    assert.equal(view.cards.get('b-shape/q1').submit.props['data-locked'], 'stopped',
      '已停止核对的锁单独可辨：data-locked="stopped"');
    assert.equal(view.cards.get('b-shape/q1').skip.props['data-locked'], 'stopped', '不答按钮同样');
    assert.equal(view.cards.get('b-shape/q1').submit.props['aria-describedby'], view.notes[0].id, '按钮经 aria-describedby 指向该行');
    const seenBefore = requeryCount;
    await rig.poll();
    await rig.poll();
    assert.equal(requeryCount, seenBefore, '此后不再重查');
    assert.equal(rig.calls.answer, 1, '不自动重发');
  } finally {
    rig.dispose();
  }
});

test('AF-24（ASK-ACTION-FEEDBACK-01）③：历史集超过 256 条——先淘汰已解除抑制的记录，全是未解除时淘汰最旧的，行随记录消失而抑制保留', async () => {
  const items = Array.from({ length: 257 }, (_, index) => askItemFixture('s1', 'q' + index));
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = items; });
  try {
    const { model } = rig;
    const onDone = () => {};
    const payloads = new Map();
    rig.replies.answer = (p) => { payloads.set(p.operationId, p); return { ok: true, value: receiptIdentity('answer', p, { outcome: 'gone' }) }; };
    rig.remote.receipts = (submission) => afReceiptsReply(submission, (opId) => {
      const payload = payloads.get(opId);
      // 首条（q0）回执带受理窗届满：记录入历史集且抑制解除；其余回 plain gone。
      return payload.questionId === 'q0'
        ? { state: 'absent', acceptanceClosed: true }
        : { state: 'accepted', receipt: receiptIdentity('answer', payload, { outcome: 'gone' }) };
    });
    const fill = async (from, to) => {
      for (let index = from; index < to; index += 1) {
        model.actions.answer(items[index], [0], undefined, onDone);
        await rig.settle();
      }
      await rig.poll();
      await rig.poll();
    };
    await fill(0, 64);
    assert.equal(rig.snap().goneOpCount, 64, '首批 64 条入历史集（q0 抑制已解除）');
    for (let round = 1; round <= 3; round += 1) await fill(round * 64, (round + 1) * 64);
    await fill(256, 257);
    const state = rig.snap();
    assert.equal(state.goneOpCount, 256, '历史集有界 256');
    assert.equal(state.stoppedOps.length, 256, '淘汰的是已解除抑制的 q0：其余 256 条记录各有其行');
    assert.equal(state.stoppedOps.some((record) => record.scope.questionId === 'q0'), false, 'q0 的记录随淘汰消失');
    assert.equal(state.suppressedKeys.size, 256, '抑制表不随淘汰缩小');
    const rows = rig.view().notes.filter((note) => note.kind === 'stopped');
    assert.equal(rows.length, 8, '渲染时每会话最多 8 行');
    assert.equal(rows.some((note) => note.text.includes('题目 q0')), false, 'q0 的行随记录淘汰消失');
  } finally {
    rig.dispose();
  }
});

test('AF-25（ASK-ACTION-FEEDBACK-01）：需刷新拒绝——行只有「回答未提交。」、补读一次、锁解除；补读推进世代后另一条在途记录出「无法确认……」行', async () => {
  const items = [askItemFixture('s1', 'q1'), askItemFixture('s1', 'q2')];
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = items; });
  try {
    const { model } = rig;
    const onDone = () => {};
    rig.replies.answer = (p) => (p.questionId === 'q2' ? new Promise(() => {}) : { ok: true, value: receiptIdentity('answer', p, { outcome: 'gone' }) });
    model.actions.answer(items[1], [0], undefined, onDone);
    await rig.settle();
    rig.replies.answer = (p) => ({
      ok: false,
      error: { code: 'async-tools/stale-generation', message: 'stale', details: { action: 'answer', operationId: p.operationId, sessionId: 's1', generation: 8, sentGeneration: 7 } }
    });
    rig.stateValue.generation = 8;
    const readsBefore = rig.calls.state;
    const dones = [];
    model.actions.answer(items[0], [0], undefined, (ok) => { dones.push(ok); });
    await rig.settle();
    assert.deepEqual(dones, [false], '回调恰一次');
    assert.equal(rig.calls.state - readsBefore, 1, '补读恰一次');
    const view = rig.view();
    const q1 = view.cards.get('b-s1/q1');
    assert.deepEqual(q1.notes.map((note) => note.text), [AF_ZH.notSubmitted], '被拒的这行只有「回答未提交。」');
    assert.equal(q1.notes[0].text.includes('请先等面板刷新'), false, '不拼接补读句');
    assert.equal(q1.notes[0].text.includes(AF_ZH.submitUnconfirmed), false, '被拒的这条不出「无法确认……」');
    assert.equal(q1.submit.props['aria-disabled'], undefined, '锁解除');
    const q2 = view.cards.get('b-s1/q2');
    assert.deepEqual(q2.notes.map((note) => [note.kind, note.text]), [['stopped', AF_ZH.submitUnconfirmed]], '补读推进世代：另一条在途记录出「无法确认……」行');
    assert.equal(q2.notes[0].dismiss, true, '带「知道了」');
    assert.equal(q2.submit.props['aria-disabled'], undefined, '换代后锁解除');
    // 加时的需刷新拒绝：两句行、补读一次、锁解除。
    rig.replies.extend = (p) => ({
      ok: false,
      error: { code: 'async-tools/stale-generation', message: 'stale', details: { action: 'extend', operationId: p.operationId, sessionId: 's1', generation: 9, sentGeneration: 8 } }
    });
    rig.stateValue.generation = 9;
    const readsBeforeExtend = rig.calls.state;
    const extendDones = await rig.act('extend');
    assert.deepEqual(extendDones, [false], '加时回调恰一次');
    assert.equal(rig.calls.state - readsBeforeExtend, 1, '加时补读恰一次');
    const afterExtend = rig.view();
    assert.deepEqual(afterExtend.notes.filter((note) => note.kind === 'extendDenied').map((note) => note.text),
      [AF_ZH.extendDenied + ' ' + AF_ZH.extendDeniedHint], '加时行两句');
    assert.equal(afterExtend.extends.get('s1').props['aria-disabled'], undefined, '加时锁解除');
  } finally {
    rig.dispose();
  }
});

test('AF-26（ASK-ACTION-FEEDBACK-01）：确认行 5 秒后退场；确认行未到期时同一题的新结果替换旧行；每会话最多 8 行；页面恢复可见时定时器重新瞄准', async () => {
  // 可见性监听登记在全局 document 上（模型创建时登记）：用一个最小假文档接住。
  const documentListeners = {};
  const previousDocument = globalThis.document;
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener: (type, fn) => { documentListeners[type] = fn; },
    removeEventListener: (type) => { delete documentListeners[type]; },
    getElementById: () => null,
    createElement: () => ({ textContent: '' }),
    head: { appendChild() {} }
  };
  const rig = await mountFeedbackRig();
  try {
    const { model } = rig;
    const kindsOf = (key) => rig.view().cards.get(key).notes.map((note) => note.kind);
    // 确认行停留：未满 5 秒仍在场，满 5 秒退场。
    rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    await rig.act('answer');
    assert.deepEqual(kindsOf('b-shape/q1'), ['submitted'], '确认行在场');
    rig.snap().opConfirmations[0].at -= AF_NOTE_MS - 1000;
    assert.deepEqual(kindsOf('b-shape/q1'), ['submitted'], '未满 5 秒：确认行仍在');
    rig.snap().opConfirmations[0].at -= 1000;
    assert.deepEqual(kindsOf('b-shape/q1'), [], '5 秒后退场');
    // 同题新结果替换旧行：确认行未到期时本题再次被拒，只剩新的拒绝行。
    await rig.act('answer');
    assert.deepEqual(kindsOf('b-shape/q1'), ['submitted'], '前置：确认行重新在场且未到期');
    rig.replies.answer = (p) => afAnswerRejection(p);
    await rig.act('answer');
    assert.deepEqual(kindsOf('b-shape/q1'), ['rejected'], '旧行（确认）不与新行并存');
    assert.equal(rig.snap().opConfirmations.filter((entry) => Date.now() - entry.at < AF_NOTE_MS).length, 0,
      '未到期的确认行随新结果退场');
    // 每会话最多 8 行：9 道题各一行拒绝。
    const items = Array.from({ length: 9 }, (_, index) => askItemFixture('s1', 'r' + index));
    rig.stateValue.items = [...items, rig.item];
    await rig.poll();
    const onDone = () => {};
    for (const item of items) {
      rig.replies.answer = (p) => afAnswerRejection(p);
      model.actions.answer(item, [0], undefined, onDone);
      await rig.settle();
    }
    const capped = rig.view();
    assert.equal(capped.notes.length, 8, '每会话最多 8 行');
    assert.equal(capped.notes.every((note) => note.kind === 'rejected'), true, '被保留的都是题仍在列表里的行');
    // 页面恢复可见：通知重算并重新瞄准显示定时器。
    rig.stateValue.items = [rig.item];
    await rig.poll();
    rig.replies.answer = () => new Promise(() => {});
    await rig.act('answer');
    rig.view();
    assert.equal(rig.liveTimers(), 1, '挂载后有一个瞄准的显示定时器');
    rig.fireTimers();
    const readsBefore = rig.calls.state;
    assert.equal(typeof documentListeners.visibilitychange, 'function', '模型登记了可见性监听');
    documentListeners.visibilitychange();
    await rig.settle();
    assert.equal(rig.calls.state, readsBefore + 1, '恢复可见即读取一次');
    assert.equal(rig.liveTimers(), 1, '恢复可见后定时器重新瞄准');
  } finally {
    rig.dispose();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('AF-27（ASK-ACTION-FEEDBACK-01）：停用接管清显示定时器；未决加时记录（含缺席待证实池里的加时记录）保留，池内题级记录、历史集与它们的抑制清账', async () => {
  const items = [askItemFixture('s1', 'q1'), askItemFixture('s1', 'q2')];
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = items; });
  try {
    const { model } = rig;
    const onDone = () => {};
    // 一条进历史集（plain gone 重查）、一条入缺席待证实池、一条加时入池。
    rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'gone' }) });
    model.actions.answer(items[0], [0], undefined, onDone);
    await rig.settle();
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    model.actions.answer(items[1], [0], undefined, onDone);
    await rig.settle();
    rig.replies.extend = () => Promise.reject(new Error('response lost'));
    await rig.act('extend');
    const payloads = new Map(rig.sent.answer.map((payload) => [payload.operationId, payload]));
    rig.remote.receipts = (submission) => afReceiptsReply(submission, (opId) => {
      const payload = payloads.get(opId);
      return payload === undefined ? { state: 'absent', acceptanceOpen: true }
        : payload.questionId === 'q1' ? { state: 'accepted', receipt: receiptIdentity('answer', payload, { outcome: 'gone' }) }
          : { state: 'absent', acceptanceOpen: true };
    });
    await rig.poll();
    const before = rig.snap();
    assert.equal(before.goneOpCount, 1, '历史集一条');
    assert.equal(before.stoppedOps.length, 1, '已停止核对一条');
    assert.equal(before.unconfirmedOps.length, 2, '题级与加时各一条在池');
    rig.backdate(300, 1);
    rig.view();
    assert.equal(rig.liveTimers(), 1, '停用前有瞄准的显示定时器');
    rig.setEnabled(false);
    assert.equal(rig.liveTimers(), 0, '停用清显示定时器');
    const state = rig.snap();
    assert.equal(state.goneOpCount, 0, '历史集清账');
    assert.equal(state.stoppedOps.length, 0, '已停止核对行退场');
    assert.equal(state.suppressedKeys.size, 0, '抑制清账');
    assert.deepEqual(state.unconfirmedOps.map((record) => record.action), ['extend'], '只保留未决加时记录');
    assert.equal(state.enabled, false, '已停用');
    assert.equal(rig.view().notes.length, 0, '停用后无行');
  } finally {
    rig.dispose();
  }
});

test('AF-28（ASK-ACTION-FEEDBACK-01）：多会话各有在途——未确认出口后的下一次重查取本次操作的会话，其后恢复轮转，其他会话仍被查到', async () => {
  const items = [askItemFixture('s1', 'q1'), askItemFixture('s2', 'q3')];
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = items; });
  try {
    const { model } = rig;
    const onDone = () => {};
    const seen = [];
    rig.remote.receipts = (submission) => { seen.push(submission.sessionId); return afReceiptsReply(submission, () => undefined); };
    rig.replies.answer = (p) => (p.questionId === 'q1' ? new Promise(() => {}) : Promise.reject(new Error('response lost')));
    // s1 的操作悬挂（无未确认出口）；s2 的操作回执丢失（未确认出口）。
    model.actions.answer(items[0], [0], undefined, onDone);
    await rig.settle();
    const seenBefore = seen.length;
    model.actions.answer(items[1], [0], undefined, onDone);
    await rig.settle();
    assert.ok(seen.length > seenBefore, '未确认出口后立即重查');
    assert.equal(seen.at(-1), 's2', '下一次重查取本次操作的会话');
    const before = seen.length;
    await rig.poll();
    await rig.poll();
    assert.ok(seen.slice(before).includes('s1'), '其后恢复轮转：其他会话仍被查到');
  } finally {
    rig.dispose();
  }
});

test('AF-29（ASK-ACTION-FEEDBACK-01，守卫）：回执不带档位的缺席（旧服务端）——题级记录进历史集、不再重查、抑制不解除、出行并保持锁定（已入池的同样出池）；加时记录留池并继续阻止同会话加时', async () => {
  const rig = await mountFeedbackRig((r) => {
    r.stateValue.items = [r.item, { ...r.item, questionId: 'q2', question: '题目二' }];
  });
  try {
    const onDone = () => {};
    const lost = () => Promise.reject(new Error('response lost'));
    // 容量池里的题级记录：重查回不带档位的缺席 → 进历史集。
    rig.replies.answer = lost;
    const [q1, q2] = rig.snap().items;
    rig.model.actions.answer(q1, [0], undefined, onDone);
    await rig.settle();
    const op1 = rig.sent.answer[0].operationId;
    const seen = [];
    rig.remote.receipts = (submission) => {
      seen.push(submission.operationIds);
      return afReceiptsReply(submission, (opId) => (opId === op1 ? { state: 'absent' } : undefined));
    };
    await rig.poll();
    let state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 0, '题级记录离开在途派生');
    assert.equal(state.goneOpCount, 1, '进历史集');
    assert.ok(state.suppressedKeys.has('b-shape/q1'), '抑制不解除');
    let view = rig.view();
    assert.deepEqual(view.notes.map((note) => [note.kind, note.text, note.dismiss]),
      [['stopped', AF_ZH.submitUnconfirmed, true]], '出「已停止核对、仍未确认」的行，带「知道了」');
    assert.equal(view.cards.get('b-shape/q1').submit.props['aria-disabled'], 'true', '保持锁定');
    assert.equal(view.cards.get('b-shape/q1').submit.props['data-locked'], 'stopped', '已停止核对的锁可辨');
    assert.equal(rig.calls.answer, 1, '不自动重发');
    // 已入池的题级记录（带档位的缺席入池）再遇到不带档位的缺席：进历史集的同时出池。
    rig.model.actions.answer(q2, [0], undefined, onDone);
    await rig.settle();
    const op2 = rig.sent.answer[1].operationId;
    const entries = { [op2]: { state: 'absent', acceptanceOpen: true } };
    rig.remote.receipts = (submission) => {
      seen.push(submission.operationIds);
      return afReceiptsReply(submission, (opId) => entries[opId]);
    };
    await rig.poll();
    state = rig.snap();
    assert.equal(state.unconfirmedOps.length, 1, '前置：q2 的记录入池待证实');
    entries[op2] = { state: 'absent' };
    await rig.poll();
    state = rig.snap();
    assert.equal(state.goneOpCount, 2, '不带档位的缺席：q2 的记录进历史集');
    assert.equal(state.unconfirmedOps.length, 0, '同时离开待证实池（不双重驻留）');
    const seenCount = seen.filter((ids) => ids.includes(op2)).length;
    await rig.poll();
    await rig.poll();
    assert.equal(seen.filter((ids) => ids.includes(op2)).length, seenCount, '此后不再重查该编号');
    assert.equal(rig.calls.answer, 2, '全程不自动重发');
    // 加时记录：不带档位的缺席留池，继续阻止同会话加时。
    rig.replies.extend = lost;
    await rig.act('extend');
    const extendOp = rig.sent.extend[0].operationId;
    rig.remote.receipts = (submission) => {
      seen.push(submission.operationIds);
      return afReceiptsReply(submission, (opId) => (opId === extendOp ? { state: 'absent' } : undefined));
    };
    await rig.poll();
    state = rig.snap();
    assert.equal(state.absentExtendSessions.size, 1, '加时记录留在待证实池');
    assert.ok(state.unconfirmedOps.some((record) => record.opId === extendOp), '仍在未确认显示派生里');
    assert.equal(state.goneOpCount, 2, '加时记录不进历史集');
    assert.equal(rig.view().extend.props['aria-disabled'], 'true', '同会话加时仍被阻止');
    const extendSeen = seen.filter((ids) => ids.includes(extendOp)).length;
    await rig.poll();
    assert.equal(seen.filter((ids) => ids.includes(extendOp)).length, extendSeen + 1, '加时记录继续重查');
  } finally {
    rig.dispose();
  }
});

test('AF-30（ASK-ACTION-FEEDBACK-01）：两道题两种原因先后被直接拒绝——两行各带自己的原因句，后一次拒绝不改写前一行；未知原因键保留服务端原句并同样随条目保存', async () => {
  // 原因若只记在旗标的单槽里，第二道题被拒时第一行会退成「回答未提交。」。
  const rig = await mountFeedbackRig((r) => {
    r.stateValue.items = [r.item, { ...r.item, questionId: 'q2', question: '题目二' }];
  });
  try {
    const [q1, q2] = rig.snap().items;
    const onDone = () => {};
    rig.replies.answer = (p) => afAnswerRejection(p, p.questionId === 'q1' ? 'ask.rejectNothing' : 'ask.rejectSingleMultiple');
    rig.model.actions.answer(q1, [0], undefined, onDone);
    await rig.settle();
    rig.model.actions.answer(q2, [0], undefined, onDone);
    await rig.settle();
    const textsOf = (key) => rig.view().cards.get(key).notes.map((note) => note.text);
    assert.deepEqual(textsOf('b-shape/q1'), [AF_ZH.notSubmitted + ' ' + AF_ZH.rejectNothing], '第一行仍带自己的原因句');
    assert.deepEqual(textsOf('b-shape/q2'), [AF_ZH.notSubmitted + ' ' + AF_ZH.rejectSingleMultiple], '第二行带另一种原因句');
    assert.deepEqual(rig.snap().accessFailures.map((entry) => entry.reasonKey).sort(),
      ['ask.rejectNothing', 'ask.rejectSingleMultiple'], '原因键随各自的反馈条目保存');
    assert.deepEqual(rig.view().cards.get('b-shape/q1').notes.map((note) => note.toneAttr), ['error'], '拒绝行是错误色');
    // 未知原因键：行用回执原句，同样只属于这一道题。
    rig.replies.answer = (p) => ({
      ok: false,
      error: {
        code: 'async-tools/answer-rejected', message: '服务端的新原因',
        details: receiptIdentity('answer', p, { reasonKey: 'ask.someFutureReason' })
      }
    });
    rig.model.actions.answer(q1, [0], undefined, onDone);
    await rig.settle();
    assert.deepEqual(textsOf('b-shape/q1'), [AF_ZH.notSubmitted + ' 服务端的新原因'], '未知原因键：回执原句');
    assert.deepEqual(textsOf('b-shape/q2'), [AF_ZH.notSubmitted + ' ' + AF_ZH.rejectSingleMultiple], '另一道题的行不被改写');
  } finally {
    rig.dispose();
  }
});

test('AF-31（ASK-ACTION-FEEDBACK-01）：成功后、题卡出列前——两个按钮保持锁定，再点提交或不答零请求；锁跟题卡走，题卡出列才清除', async () => {
  const q2 = askItemFixture('s1', 'q2');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, q2]; });
  try {
    rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    const first = askItemDriver(rig, 'q1');
    first.selectOption();
    askCardOf(first.rerender()).submit.props.onClick();
    await rig.settle();
    assert.equal(rig.calls.answer, 1, '首笔发出');
    // 成功回执已到、题卡仍在列表里：以新的 hook 会话重跑题卡——忙位已归还、
    // 答案有效，只有锁拦得住点击。
    const again = askItemDriver(rig, 'q1');
    again.selectOption();
    askCardOf(again.rerender()).submit.props.onClick();
    askCardOf(again.rerender()).skip.props.onClick();
    await rig.settle();
    assert.equal(rig.calls.answer, 1, '成功后、题卡出列前再点提交：零请求');
    assert.equal(rig.calls.ignore, 0, '成功后、题卡出列前再点不答：零请求');
    const settledOpId = rig.snap().unconfirmedOps[0].opId;
    assert.equal(rig.snap().unconfirmedOps[0].state, 'accepted', '已落成功终局');
    assert.deepEqual([...rig.snap().acceptedLocks], [['b-shape/q1', settledOpId]], '成功锁按题键登记本次操作编号');
    const card = askCardOf(again.rerender());
    for (const [name, button] of [['提交', card.submit], ['不答', card.skip]]) {
      assert.equal(button.props['aria-disabled'], 'true', `${name}按钮成功后保持锁定`);
      assert.equal(button.props.disabled, false, `${name}按钮不用原生禁用`);
      assert.equal(button.props['data-waiting'], undefined, `${name}按钮无等待属性`);
      assert.equal(button.props['aria-busy'], undefined, `${name}按钮无 aria-busy`);
      assert.equal(button.props['data-pending'], undefined, `${name}按钮不再带在途操作编号`);
      assert.equal(button.props['data-locked'], undefined, `${name}按钮不是「已停止核对」的锁`);
    }
    card.submit.props.onClick();
    card.skip.props.onClick();
    await rig.settle();
    assert.equal(rig.calls.answer, 1, '成功后、题卡出列前再点提交：零请求');
    assert.equal(rig.calls.ignore, 0, '成功后、题卡出列前再点不答：零请求');
    // 锁跟题卡走：确认行 5 秒退场后锁仍在，退场后的成功读取不解锁；读取失败时
    // 题卡沿用上次读取，锁同样保持。
    rig.advance(AF_NOTE_MS + 1);
    let view = rig.view();
    assert.deepEqual(view.cards.get('b-shape/q1').notes, [], '确认行已退场');
    assert.equal(view.cards.get('b-shape/q1').submit.props['aria-disabled'], 'true', '确认行退场后锁仍在');
    await rig.poll();
    assert.equal(rig.view().cards.get('b-shape/q1').submit.props['aria-disabled'], 'true', '确认行退场后的成功读取不解锁');
    rig.stateFails = true;
    await rig.poll();
    view = rig.view();
    assert.ok(view.cards.get('b-shape/q1') !== undefined, '读取失败：题卡留在面板');
    assert.equal(view.cards.get('b-shape/q1').skip.props['aria-disabled'], 'true', '读取失败期间锁保持');
    // 题卡出列：锁清除；另一道题的加时与作答不受影响。
    rig.stateFails = false;
    rig.stateValue.items = [q2];
    await rig.poll();
    assert.equal(rig.snap().acceptedLocks.size, 0, '题卡出列后成功锁清除');
    assert.equal(rig.view().cards.has('b-shape/q1'), false, '题卡已出列');
    // 不答成功同样锁定。
    rig.replies.ignore = (p) => ({ ok: true, value: receiptIdentity('ignore', p, { outcome: 'delivered' }) });
    const second = askItemDriver(rig, 'q2');
    askCardOf(second.rerender()).skip.props.onClick();
    await rig.settle();
    assert.equal(rig.calls.ignore, 1, '不答首笔发出');
    const third = askItemDriver(rig, 'q2');
    const skipCard = askCardOf(third.rerender());
    assert.deepEqual(skipCard.notes.map((note) => [note.kind, note.text]), [['submitted', AF_ZH.skipped]], '「已标记为不答。」在场');
    assert.equal(skipCard.submit.props['aria-disabled'], 'true', '不答成功后提交保持锁定');
    assert.equal(skipCard.skip.props['aria-disabled'], 'true', '不答成功后不答保持锁定');
    skipCard.submit.props.onClick();
    skipCard.skip.props.onClick();
    await rig.settle();
    assert.equal(rig.calls.answer, 1, '不答成功后再点提交：零请求');
    assert.equal(rig.calls.ignore, 1, '不答成功后再点不答：零请求');
  } finally {
    rig.dispose();
  }
});

test('AF-32（ASK-ACTION-FEEDBACK-01）：同一道题新的非成功结果到达后旧反馈行不再出现，新行被「知道了」收起后旧行也不回来', async () => {
  const guard = watchUnhandledRejections();
  const rig = await mountFeedbackRig();
  try {
    const rows = () => rig.view().cards.get('b-shape/q1').notes.map((note) => [note.kind, note.text]);
    const dismissLatest = () => rig.model.actions.dismissAccessFailure(rig.snap().accessFailures.at(-1).opId);
    // 第一次：明确拒绝（未选原因）。
    rig.replies.answer = (p) => afAnswerRejection(p, 'ask.rejectNothing');
    await rig.act('answer');
    assert.deepEqual(rows(), [['rejected', AF_ZH.notSubmitted + ' ' + AF_ZH.rejectNothing]], '旧行：带原因的拒绝');
    // 第二次：同题另一次操作因另一原因被拒。
    rig.replies.answer = (p) => afAnswerRejection(p, 'ask.rejectSingleMultiple');
    await rig.act('answer');
    assert.deepEqual(rows(), [['rejected', AF_ZH.notSubmitted + ' ' + AF_ZH.rejectSingleMultiple]], '新结果替换旧行');
    assert.equal(rig.snap().accessFailures.length, 1, '状态层只留本题新结果的反馈条目');
    dismissLatest();
    assert.deepEqual(rows(), [], '新行收起后旧行不回来');
    await rig.poll();
    assert.deepEqual(rows(), [], '下一轮读取后旧行仍不出现');
    // 第三次：不答的调用同步抛错——「未发出」行（自带题身份）替换旧行，收起后同样不回来。
    rig.remote.ignore = () => { throw new Error('boom'); };
    await rig.act('ignore');
    await rig.tick();
    assert.deepEqual(guard.seen, [], '无未处理拒绝');
    assert.deepEqual(rows(), [['notSent', AF_ZH.notSkipped]], '未发出行替换旧行');
    dismissLatest();
    assert.deepEqual(rows(), [], '未发出行收起后旧行不回来');
    assert.equal(rig.snap().accessFailures.length, 0, '状态层没有本题的反馈条目残留');
  } finally {
    rig.dispose();
    guard.stop();
  }
});

test('AF-33（ASK-ACTION-FEEDBACK-01）：同一道题更新的可靠结果到达后，该题的丢失与未送达名单行不再出现——新行到期或被收起后不回来，服务端名单里的同键条目不再并入', async () => {
  const q2 = askItemFixture('s1', 'q2');
  const q3 = askItemFixture('s1', 'q3');
  const serverLost = [];
  const rig = await mountFeedbackRig((r) => {
    r.stateValue.items = [r.item, q2, q3];
    r.stateValue.lost = serverLost;
  });
  try {
    const keyOf = (item) => item.batchId + '/' + item.questionId;
    const rowsOf = (item) => rig.view().cards.get(keyOf(item)).notes.map((note) => [note.kind, note.text]);
    const allTexts = () => rig.view().notes.map((note) => note.text);
    const answerFor = async (item, reply) => {
      rig.replies.answer = reply;
      rig.advance(1);
      rig.model.actions.answer(item, [0], undefined, () => {});
      await rig.settle();
    };
    const failed = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'failed' }) });
    const delivered = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    // 题在列且原会话可打开：未送达＋可重试＋原会话回复指引（需求 5.7.7）。
    const lostText = AF_ZH.undeliveredPanel + ' ' + AF_ZH.retryInPanel + ' 也可以在原会话直接回复。';
    const lostRowOf = (item) => ({ batchId: item.batchId, questionId: item.questionId, question: '题目', sessionId: 's1', action: 'answer' });
    const q1 = rig.item;
    // ① 投递失败后重试成功：丢失名单行随成功退场。
    rig.replies.answer = failed;
    await rig.act('answer');
    assert.deepEqual(rowsOf(q1), [['lost', lostText]], '投递失败出行「回答未送达。 可以在面板中重试。 也可以在原会话直接回复。」');
    // 服务端的丢失名单随之带上该题，且只增不删——此后每轮读取都在。
    serverLost.push(lostRowOf(q1));
    await rig.poll();
    assert.equal(rig.snap().lostAnswers.length, 1, '服务端名单并入按复合键去重');
    assert.deepEqual(rowsOf(q1), [['lost', lostText]], '并入后仍只有这一行');
    rig.replies.answer = delivered;
    await rig.act('answer');
    assert.deepEqual(rowsOf(q1), [['submitted', AF_ZH.submitted]], '重试成功后只剩确认行');
    assert.equal(rig.snap().lostAnswers.length, 0, '名单行已清出');
    await rig.poll();
    await rig.poll();
    assert.equal(rig.snap().lostAnswers.length, 0, '后续读取不把服务端名单里的同键条目并回来');
    assert.deepEqual(rowsOf(q1), [['submitted', AF_ZH.submitted]], '并入被挡住后仍只有确认行');
    // 确认行到期、题卡出列：旧行都不回来。
    rig.advance(AF_NOTE_MS + 1);
    assert.deepEqual(rowsOf(q1), [], '确认行到期后没有旧行回来');
    rig.stateValue.items = [q2, q3];
    await rig.poll();
    assert.equal(allTexts().includes(lostText), false, '题卡出列后名单行也不出现');
    // ② 投递失败后重试被明确拒绝：名单行随新结果退场；拒绝行收起后旧行不回来。
    serverLost.push(lostRowOf(q2));
    await answerFor(q2, failed);
    await rig.poll();
    assert.deepEqual(rowsOf(q2), [['lost', lostText]], '第二道题投递失败出行');
    await answerFor(q2, (p) => afAnswerRejection(p));
    assert.deepEqual(rowsOf(q2), [['rejected', AF_ZH.notSubmitted + ' ' + AF_ZH.rejectNothing]], '新结果替换名单行');
    assert.equal(rig.snap().lostAnswers.length, 0, '名单行已清出');
    rig.model.actions.dismissAccessFailure(rig.snap().accessFailures.at(-1).opId);
    assert.deepEqual(rowsOf(q2), [], '拒绝行收起后名单行不回来');
    await rig.poll();
    await rig.poll();
    assert.deepEqual(rowsOf(q2), [], '后续读取后仍不出现');
    // ③ 未送达名单行同样随同题更新的可靠结果退场。
    await answerFor(q3, (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'gone', undelivered: true }) }));
    assert.deepEqual(rowsOf(q3), [['undelivered', AF_ZH.undeliveredFinal + ' ' + AF_ZH.goneHint]], '未送达行');
    assert.equal(rig.snap().undelivered.length, 1, '未送达名单有一条');
    await answerFor(q3, (p) => afAnswerRejection(p, 'ask.rejectSingleMultiple'));
    assert.deepEqual(rowsOf(q3), [['rejected', AF_ZH.notSubmitted + ' ' + AF_ZH.rejectSingleMultiple]], '新结果替换未送达行');
    assert.equal(rig.snap().undelivered.length, 0, '未送达名单行已清出');
    rig.model.actions.dismissAccessFailure(rig.snap().accessFailures.at(-1).opId);
    assert.deepEqual(rowsOf(q3), [], '拒绝行收起后未送达行不回来');
    // ④ 新结果到达时名单里还没有这道题的行：此后服务端才报的丢失是更新的事实，照常并入。
    serverLost.push(lostRowOf(q3));
    await rig.poll();
    assert.deepEqual(rowsOf(q3), [['lost', lostText]], '新结果之后报来的丢失照常显示');
  } finally {
    rig.dispose();
  }
});

// ── 实页复测发现的结构问题 ──────────────────────────────────────────────────
// 迷你 React 没有排版：按钮的 getBoundingClientRect、面板矩形与焦点是否移动只能由
// 实页复测。下面的锚点钉住实页几何依赖的结构不变量——题卡与会话组的直接子元素
// 序列在锁定、等待图标、7 秒提示、结果行到达前后不变；提示行与结果行落在常驻的
// 状态格里，格高由隐藏占位决定的样式规则在场；等待状态只带在被点击的按钮上；
// 组头用宿主给的会话标题。

const AF_NEED_ONE = '请选择一个选项，或填写自定义回答。';

/** 树里类名含 className 的全部节点（先序）。 */
function askNodesByClass(node, className) {
  const out = [];
  (function walk(current) {
    if (current === null || current === undefined || typeof current !== 'object') return;
    if (Array.isArray(current)) { current.forEach(walk); return; }
    if (String(current.props?.className ?? '').split(' ').includes(className)) out.push(current);
    walk(current.children);
  })(node);
  return out;
}

/** 面板树里指定题的题卡元素（AskList 树里未实例化的 AskItem）。 */
function askCardElement(tree, questionId) {
  let hit = undefined;
  (function walk(node) {
    if (hit !== undefined || node === null || node === undefined || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === 'function' && node.props?.item?.questionId === questionId && node.props?.ask !== undefined) hit = node;
    walk(node.children);
  })(tree);
  assert.ok(hit !== undefined, `题卡 ${questionId} 在面板树中`);
  return hit;
}

/** 指定题的题卡渲染树（单独实例化：题卡内部状态从初始值起，props 取面板当前给的）。 */
function askCardTreeOf(react, tree, questionId) {
  const element = askCardElement(tree, questionId);
  return react.render(() => element.type(element.props));
}

/** 直接子元素的类名序列——布局稳定性的判据：等待图标出现、7 秒提示行出现、结果行
 *  到达前后，直接子元素的类名与顺序都不变（未实例化的题卡记作 AskItem）。 */
function askChildShape(node) {
  return node.children
    .filter((child) => child !== null && child !== undefined && typeof child === 'object')
    .map((child) => typeof child.props.className === 'string' ? child.props.className
      : typeof child.type === 'function' ? 'AskItem' : String(child.type));
}

/** 状态格（askHintSlot）：隐藏占位、格内容器与格内的行。题卡里是动作行下的直接
 *  子元素，会话组里紧随组头。 */
function askSlotOf(node) {
  const slot = node.children.find((child) => child?.props?.className === 'ats-ask-hintslot');
  assert.ok(slot !== undefined, '状态格在场');
  const reserves = slot.children.filter((child) => child?.props?.className === 'ats-ask-reserve');
  const body = slot.children.find((child) => child?.props?.className === 'ats-ask-slotbody') ?? null;
  const rows = body === null ? [] : body.children.filter((child) => child?.props?.['data-note-kind'] !== undefined);
  return {
    reserves, body, rows,
    reserveTexts: reserves.map((child) => child.props['data-text']),
    rowsOf: () => rows.map((row) => [row.props['data-note-kind'], String(row.children[0]).trim()])
  };
}

function askTextOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node !== 'object') return String(node);
  if (Array.isArray(node)) return node.map(askTextOf).join('');
  return askTextOf(node.children);
}

test('AF-34（ASK-ACTION-FEEDBACK-01）：未选选项点「不答」——静默、等待图标、7 秒提示三个阶段原因行都留在原位，题卡直接子元素序列不变', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.ignore = () => new Promise(() => {});
    // 题卡设为当前组件：点击走题卡自己的「不答」处理函数（忙位置位），同一 hook
    // 会话重跑时忙位保留——面板给题卡的在途记录随后补上。
    const driver = askItemDriver(rig, 'q1');
    const rowOf = (tree) => tree.children.find((child) => child?.props?.className === 'ats-ask-row');
    const reasonOf = (tree) => tree.children.find((child) => child?.props?.className === 'ats-ask-reason') ?? null;
    const shapeBefore = askChildShape(driver.first);
    assert.equal(shapeBefore.at(-1), 'ats-ask-reason', '前置：未选选项时原因行是题卡最后一个直接子元素');
    assert.equal(askTextOf(reasonOf(driver.first)), AF_NEED_ONE, '前置：原因行文案（单选未选）');
    rowOf(driver.first).children[1].props.onClick();
    await rig.settle();
    assert.equal(rig.calls.ignore, 1, '不答请求已发出');
    const record = rig.snap().unconfirmedOps[0];
    assert.equal(record.action, 'ignore', '在途记录是不答');
    driver.setPending(record);
    // 题卡自己的忙位在请求期间为真：原因行不看它——在途让它退场会让题卡矮一行。
    for (const [stage, elapsed] of [['静默阶段', 1], ['等待图标阶段', AF_ICON_MS], ['提示阶段', AF_HINT_MS]]) {
      rig.backdate(elapsed);
      const tree = driver.rerender();
      const reason = reasonOf(tree);
      assert.ok(reason !== null, `${stage}：原因行仍在场`);
      assert.equal(askTextOf(reason), AF_NEED_ONE, `${stage}：原因行文案不变`);
      assert.deepEqual(askChildShape(tree), shapeBefore, `${stage}：题卡直接子元素序列不变`);
      const [submit, skip] = rowOf(tree).children;
      assert.equal(submit.props['aria-disabled'], 'true', `${stage}：提交被互斥锁定`);
      assert.equal(skip.props['aria-disabled'], 'true', `${stage}：不答锁定`);
    }
    rig.backdate(AF_ICON_MS);
    const [submit, skip] = rowOf(driver.rerender()).children;
    assert.equal(skip.children.some((child) => child?.props?.className === 'ats-ask-wait'), true, '等待图标阶段：图标在「不答」里');
    assert.equal(skip.props['data-waiting'], 'true', '等待图标阶段：「不答」带 data-waiting');
    assert.equal(skip.props['aria-busy'], 'true', '等待图标阶段：「不答」带 aria-busy');
    assert.equal(submit.children.some((child) => child?.props?.className === 'ats-ask-wait'), false, '等待图标阶段：「提交」里没有图标');
    assert.equal(submit.props['data-waiting'], undefined, '等待图标阶段：「提交」不带 data-waiting');
    assert.equal(submit.props['aria-busy'], undefined, '等待图标阶段：「提交」不带 aria-busy');
    assert.equal(submit.props['data-pending'], skip.props['data-pending'], '两按钮带同一操作编号');
  } finally {
    rig.dispose();
  }
});

test('AF-35（ASK-ACTION-FEEDBACK-01）：等待状态只带在被点击的按钮上——慢提交时提交带图标／data-waiting／aria-busy、不答只带互斥锁；慢不答时对调；提示出现后两边都不带', async () => {
  const probe = async (action) => {
    const rig = await mountFeedbackRig();
    try {
      rig.replies[action] = () => new Promise(() => {});
      await rig.act(action);
      rig.backdate(AF_ICON_MS);
      const waiting = rig.view().cards.get('b-shape/q1');
      rig.backdate(AF_HINT_MS);
      const hinted = rig.view().cards.get('b-shape/q1');
      return { waiting, hinted };
    } finally {
      rig.dispose();
    }
  };
  const waitingState = (button) => [button.icon, button.props['data-waiting'], button.props['aria-busy']];
  const lockOnly = (button) => [button.props['aria-disabled'], button.props.disabled !== true];
  const slowAnswer = await probe('answer');
  assert.deepEqual(waitingState(slowAnswer.waiting.submit), [true, 'true', 'true'], '慢提交：提交带等待图标与等待属性');
  assert.deepEqual(waitingState(slowAnswer.waiting.skip), [false, undefined, undefined], '慢提交：不答不带任何等待状态');
  assert.deepEqual(lockOnly(slowAnswer.waiting.skip), ['true', true], '慢提交：不答只带互斥锁，不用原生 disabled');
  assert.equal(slowAnswer.waiting.skip.props['data-pending'], slowAnswer.waiting.submit.props['data-pending'], '慢提交：两按钮带同一操作编号');
  const slowSkip = await probe('ignore');
  assert.deepEqual(waitingState(slowSkip.waiting.skip), [true, 'true', 'true'], '慢不答：不答带等待图标与等待属性');
  assert.deepEqual(waitingState(slowSkip.waiting.submit), [false, undefined, undefined], '慢不答：提交不带任何等待状态');
  // 未选选项时提交按钮本就原生禁用（答案无效），锁定另由 aria-disabled 表达。
  assert.deepEqual([slowSkip.waiting.submit.props['aria-disabled'], slowSkip.waiting.submit.props['data-pending']],
    ['true', slowSkip.waiting.skip.props['data-pending']], '慢不答：提交被互斥锁定，带同一操作编号');
  for (const [label, card] of [['慢提交', slowAnswer], ['慢不答', slowSkip]]) {
    for (const button of [card.hinted.submit, card.hinted.skip]) {
      assert.deepEqual(waitingState(button), [false, undefined, undefined], `${label}：提示出现后两边都没有等待状态`);
      assert.equal(button.props['aria-disabled'], 'true', `${label}：提示出现后仍锁定`);
    }
  }
});

test('AF-36（ASK-ACTION-FEEDBACK-01）：状态格——点击前就带着两份隐藏占位；296 ms 等待图标与 7000 ms 提示行出现时题卡直接子元素序列不变、提示行落在格内；提示退场后格原样', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.ignore = () => new Promise(() => {});
    const look = () => {
      const view = rig.view();
      const tree = askCardTreeOf(rig.react, view.tree, 'q1');
      return { view, tree, shape: askChildShape(tree), slot: askSlotOf(tree) };
    };
    const reserves = [AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking, AF_ZH.skipUnconfirmed + ' ' + AF_ZH.checking];
    const idle = look();
    assert.deepEqual(idle.slot.reserveTexts, reserves, '点击前：两份占位各带一句本动作可能的未确认提示原文');
    for (const reserve of idle.slot.reserves) {
      assert.equal(reserve.props['aria-hidden'], 'true', '占位对辅助技术隐藏');
      assert.equal(reserve.props['data-note-kind'], undefined, '占位不是结果行');
      assert.deepEqual(reserve.children, [], '占位没有子节点——文字由样式表按 data-text 生成');
    }
    assert.equal(idle.slot.body, null, '点击前格内没有行');
    assert.equal(idle.view.notes.length, 0, '点击前没有结果行');
    await rig.act('ignore');
    const silent = look();
    rig.backdate(AF_ICON_MS);
    const waiting = look();
    rig.backdate(AF_HINT_MS);
    const hinted = look();
    for (const [stage, current] of [['静默阶段', silent], ['等待图标阶段', waiting], ['提示阶段', hinted]]) {
      assert.deepEqual(current.shape, idle.shape, `${stage}：题卡直接子元素序列不变`);
      assert.deepEqual(current.slot.reserveTexts, reserves, `${stage}：两份占位原样在场`);
      assert.equal(current.tree.children.some((child) => child?.props?.['data-note-kind'] !== undefined), false,
        `${stage}：题卡直接子元素里没有流内的结果行`);
    }
    assert.equal(silent.slot.rows.length, 0, '静默阶段格内无行');
    assert.equal(waiting.slot.rows.length, 0, '等待图标阶段格内无行');
    assert.deepEqual(hinted.slot.rowsOf(), [['checking', AF_ZH.skipUnconfirmed + ' ' + AF_ZH.checking]], '7 秒提示行落在格内');
    assert.equal(hinted.view.notes.length, 1, '提示行只有这一行，不在面板顶部另出');
    assert.equal(hinted.view.cards.get('b-shape/q1').skip.props['aria-describedby'], hinted.slot.rows[0].props.id, '按钮经 aria-describedby 指向格内的提示行');
    // 提示退场（回到等待图标阶段）：格回到没有行的样子，占位不变。
    rig.backdate(AF_ICON_MS);
    const again = look();
    assert.deepEqual(again.shape, idle.shape, '提示退场后题卡直接子元素序列不变');
    assert.equal(again.slot.rows.length, 0, '提示退场后格内无行');
    assert.deepEqual(again.slot.reserveTexts, reserves, '提示退场后占位原样在场');
  } finally {
    rig.dispose();
  }
});

test('AF-37（ASK-ACTION-FEEDBACK-01）：状态格样式——占位与行叠在同一格，占位不可见并以 data-text 的生成内容按结果行的字号排版，格内行只留上边距且规则排在错误行之后；组头会话名单行省略、按钮不收缩', async () => {
  const product = await loadClientProduct(makeMiniReact(), { setInterval: () => 0, clearInterval() {} });
  const css = product.ASK_CSS;
  const rules = [
    ['格是一层网格', /\.ats-ask-hintslot\{display:grid\}/],
    ['占位与行叠在同一格', /\.ats-ask-hintslot>\*\{grid-area:1\/1;min-width:0\}/],
    ['占位不可见、不收指针、只留上边距', /\.ats-ask-hintslot \.ats-ask-reserve\{visibility:hidden;pointer-events:none;margin:4px 0 0;font-size:12px\}/],
    ['占位文字取 data-text', /\.ats-ask-hintslot \.ats-ask-reserve::before\{content:attr\(data-text\)\}/],
    ['格内行只留上边距', /\.ats-ask-slotbody>\*\{margin:4px 0 0\}/],
    ['格内多行间距', /\.ats-ask-slotbody>\*\+\*\{margin-top:4px\}/],
    ['会话名单行省略', /\.ats-ask-session\{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/],
    ['组头按钮不收缩', /\.ats-ask-grouphead>\.ats-ask-jump\{flex-shrink:0\}/]
  ];
  for (const [label, pattern] of rules) assert.match(css, pattern, label);
  assert.match(css, /\.ats-ask-note\{margin:4px 0;font-size:12px\}/, '结果行的字号 12px（与占位同一档）');
  assert.ok(css.indexOf('.ats-ask-slotbody>*{margin:4px 0 0}') > css.indexOf('.ats-ask-failed{'),
    '格内行的边距规则排在错误行规则之后——同优先级时后者胜');
});

test('AF-38（ASK-ACTION-FEEDBACK-01）：加时行落在组头下的状态格里——7000 ms 提示行出现时会话组直接子元素序列不变、行紧随组头不排到题目之后；新到达的加时结果行滚进可视区，提示行不滚；零题会话不留空位', async () => {
  const q2 = askItemFixture('s1', 'q2');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, q2]; });
  try {
    const look = () => {
      const view = rig.view();
      const group = askNodesByClass(view.tree, 'ats-ask-group')[0];
      return { view, group, shape: askChildShape(group), slot: askSlotOf(group) };
    };
    const extendReserve = [AF_ZH.extendUnconfirmed + ' ' + AF_ZH.checking];
    const idle = look();
    assert.deepEqual(idle.shape, ['ats-ask-grouphead', 'ats-ask-hintslot', 'AskItem', 'AskItem'], '前置：组头、状态格、两张题卡');
    assert.deepEqual(idle.slot.reserveTexts, extendReserve, '组头的状态格带着「无法确认是否已加时。」的占位');
    assert.equal(idle.slot.body, null, '没有加时行时格内无行');
    rig.replies.extend = () => Promise.reject(new Error('response lost'));
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceOpen: true }));
    await rig.act('extend');
    const pending = look();
    assert.deepEqual(pending.shape, idle.shape, '加时在途：会话组直接子元素序列不变');
    assert.equal(pending.slot.rows.length, 0, '加时在途：格内无行');
    rig.backdateAction('extend', AF_HINT_MS);
    const hinted = look();
    assert.deepEqual(hinted.shape, idle.shape, '7000 ms 提示行出现：会话组直接子元素序列不变');
    assert.deepEqual(hinted.slot.rowsOf(), [['checking', AF_ZH.extendUnconfirmed + ' ' + AF_ZH.checking]], '加时提示行落在组头下的状态格里');
    assert.equal(hinted.view.notes.length, 1, '提示行只有这一行');
    assert.equal(hinted.view.extend.props['aria-describedby'], hinted.slot.rows[0].props.id, '加时按钮经 aria-describedby 指向该行');
    assert.equal(typeof hinted.group.children.at(-1).type, 'function', '会话组最后一个直接子元素仍是题卡——行不排到题目之后');
    assert.equal(hinted.slot.body.props.ref, undefined, '提示行不滚动：等待反馈不挪动任何东西');
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceClosed: true }));
    await rig.poll();
    const result = look();
    assert.deepEqual(result.shape, idle.shape, '加时结果行到达：会话组直接子元素序列不变');
    assert.deepEqual(result.slot.rowsOf(), [['extendDenied', AF_ZH.extendDenied + ' ' + AF_ZH.extendDeniedHint]], '加时结果行落在同一格里');
    assert.equal(result.view.cards.get('b-shape/q1').notes.length, 0, '加时行不落在题内');
    // 新到达的结果行带滚动 ref（提交后由宿主调用）；提示行与已滚过的同一行不带。
    assert.equal(typeof result.slot.body.props.ref, 'function', '新到达的加时结果行的容器带滚动 ref');
    const scrolls = [];
    result.slot.body.props.ref({ scrollIntoView: (options) => scrolls.push(options) });
    assert.deepEqual(scrolls, [{ block: 'nearest', inline: 'nearest' }], '结果行滚进可视区——只滚到最近');
    result.slot.body.props.ref(null);
    assert.equal(scrolls.length, 1, '卸载时的空调用不滚动');
    assert.equal(look().slot.body.props.ref, undefined, '同一行再次渲染不再滚动');
    // 零题会话只剩加时行：组头与状态格照常在场（出路不随移池消失）。
    rig.stateValue.items = [];
    await rig.poll();
    const empty = look();
    assert.deepEqual(empty.shape, ['ats-ask-grouphead', 'ats-ask-hintslot'], '零题会话：组头＋状态格');
    assert.equal(empty.slot.rows.length, 1, '零题会话：加时结果行仍在格里');
    assert.equal(empty.view.extend, null, '零题会话不提供加时入口');
  } finally {
    rig.dispose();
  }
});

test('AF-39（ASK-ACTION-FEEDBACK-01）：题级结果行落在状态格里——确认行、拒绝行都在格内，题卡直接子元素序列不变；拒绝行收起后格内无行', async () => {
  const shapeIdleOf = (rig) => askChildShape(askCardTreeOf(rig.react, rig.view().tree, 'q1'));
  const confirmed = await mountFeedbackRig();
  try {
    const idle = shapeIdleOf(confirmed);
    confirmed.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    await confirmed.act('answer');
    const tree = askCardTreeOf(confirmed.react, confirmed.view().tree, 'q1');
    assert.deepEqual(askChildShape(tree), idle, '确认行到达：题卡直接子元素序列不变');
    assert.deepEqual(askSlotOf(tree).rowsOf(), [['submitted', AF_ZH.submitted]], '确认行落在格内');
  } finally {
    confirmed.dispose();
  }
  const rejected = await mountFeedbackRig();
  try {
    const idle = shapeIdleOf(rejected);
    rejected.replies.answer = (p) => afAnswerRejection(p);
    await rejected.act('answer');
    const tree = askCardTreeOf(rejected.react, rejected.view().tree, 'q1');
    assert.deepEqual(askChildShape(tree), idle, '拒绝行到达：题卡直接子元素序列不变');
    const slot = askSlotOf(tree);
    assert.deepEqual(slot.rowsOf(), [['rejected', AF_ZH.notSubmitted + ' ' + AF_ZH.rejectNothing]], '拒绝行落在格内');
    assert.equal(slot.rows[0].props['data-tone'], 'error', '拒绝行仍是错误色');
    rejected.model.actions.dismissAccessFailure(rejected.snap().accessFailures.at(-1).opId);
    const after = askCardTreeOf(rejected.react, rejected.view().tree, 'q1');
    assert.equal(askSlotOf(after).rows.length, 0, '拒绝行收起后格内无行');
    assert.deepEqual(askChildShape(after), idle, '拒绝行收起后题卡直接子元素序列不变');
  } finally {
    rejected.dispose();
  }
});

test('AF-40（ASK-ACTION-FEEDBACK-01）：组头会话名——宿主带回标题用「会话：{会话名}」且原文替换、全文进 title；没有标题、空白标题、异形或旧服务端不带字段都退回「会话 {会话编号}」；英文同理', async () => {
  const q2 = askItemFixture('s2', 'q2');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, q2]; });
  try {
    const headsOf = () => askNodesByClass(rig.view().tree, 'ats-ask-session').map((node) => [askTextOf(node), node.props.title]);
    assert.deepEqual(headsOf(), [['会话 s1', undefined], ['会话 s2', undefined]], '没有标题：能区分各组的会话编号');
    rig.stateValue.sessionTitles = { s1: '单选工具调用说明', s2: '   ', s9: '不在面板上的会话' };
    await rig.poll();
    assert.deepEqual(headsOf(), [['会话：单选工具调用说明', '单选工具调用说明'], ['会话 s2', undefined]],
      '有标题：会话名；空白标题与不在面板上的会话不进表');
    assert.equal(rig.snap().sessionTitles.s9, undefined, '客户端只收可见会话的标题');
    const titled = rig.snap().sessionTitles;
    await rig.poll();
    assert.equal(rig.snap().sessionTitles, titled, '标题没变时保留原对象');
    // 标题原文里的 `$` 不是替换模式；占位符只换一次。
    rig.stateValue.sessionTitles = { s1: '价格 $& 与 $$ 的{会话名}标题' };
    await rig.poll();
    assert.equal(headsOf()[0][0], '会话：价格 $& 与 $$ 的{会话名}标题', '标题原文照录');
    for (const malformed of [undefined, 'garbage', { s1: 42 }, null]) {
      if (malformed === undefined) delete rig.stateValue.sessionTitles;
      else rig.stateValue.sessionTitles = malformed;
      await rig.poll();
      assert.deepEqual(headsOf().map((row) => row[0]), ['会话 s1', '会话 s2'], `sessionTitles=${JSON.stringify(malformed) ?? '缺席'}：退回会话编号`);
    }
    // 英文：同一份标题走「Session: {会话名}」；会话 id 去 "session-" 前缀再截 8 位。
    const enItem = { ...rig.item, sessionId: 'session-abc12345-xyz', batchId: 'b-en' };
    let enTitles = { 'session-abc12345-xyz': 'Single-choice question' };
    const enModel = rig.product.createAskModel(
      { configForms: { get: () => ({ getSnapshot: () => ({ status: 'ready', value: { askTakeover: true, uiLang: 'en' }, user: {} }), subscribe: () => () => {} }) }, uiWorkspace: {} },
      { state: () => Promise.resolve({ ok: true, value: { serverNow: 0, items: [enItem], generation: 1, capabilities: { operations: 1, receipts: 1 }, sessionTitles: enTitles } }) });
    try {
      const enHead = () => askTextOf(askNodesByClass(rig.react.render(() => rig.product.AskList({ ask: enModel })), 'ats-ask-session')[0]);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      assert.equal(enHead(), 'Session: Single-choice question', '英文有标题');
      // 模型构造时登记了自己的轮询（装置的假 setInterval 数组末尾那条）。
      const enPoll = rig.intervals.filter((entry) => entry.ms === rig.product.ASK_STATE_POLL_MS).at(-1).fn;
      enTitles = {};
      enPoll();
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      assert.equal(enHead(), 'Session abc12345', '英文没有标题：退回编号（去 "session-" 前缀取前 8 位）');
    } finally {
      enModel.dispose();
    }
  } finally {
    rig.dispose();
  }
});

hostTest('AF-41（ASK-ACTION-FEEDBACK-01）：待答状态带回可见会话的宿主标题——有标题的会话进 sessionTitles；无标题、空白标题、投影服务缺席或读取抛错都不进；不可见的会话不进', async () => {
  const { registry } = makeRegistry();
  const titled = fakeAgent('session-titled0001');
  const blank = fakeAgent('session-blank00001');
  const failing = fakeAgent('session-fails00001');
  const gone = fakeAgent('session-gone000001');
  for (const [agent, questionId] of [[titled, 'q-a'], [blank, 'q-b'], [failing, 'q-c'], [gone, 'q-d']]) {
    registry.take(makeRequest(agent, [Q(questionId)]), agent);
  }
  const titles = new Map([[titled.id, '单选工具调用说明'], [blank.id, '   ']]);
  let projectionsPresent = true;
  const projections = {
    stateOf(session, key) {
      if (session.id === failing.id) throw new Error('projection unavailable');
      return key === 'title' ? titles.get(session.id) ?? null : undefined;
    }
  };
  const ctx = {
    reflect: { provide() {} },
    get: (key) => {
      if (key === 'sessions') return { get: (id) => (id === gone.id ? undefined : registry.sessionScopes.get(id)?.session) };
      return key === 'sessionProjections' && projectionsPresent ? projections : undefined;
    },
    invocation: { service: 'asyncToolsAsk', peer: { principal: { kind: 'owner' } },
      request: { namespace: 'async-tools-ask', method: 'state', args: {} } }
  };
  const service = new AskTakeoverService(ctx, registry, () => true);
  const first = await service.state();
  assert.deepEqual(first.sessionTitles, { [titled.id]: '单选工具调用说明' }, '只有带非空标题的会话进表，原文照录');
  assert.deepEqual(first.scopes.map((row) => row.sessionId).sort(), [titled.id, blank.id, failing.id].sort(),
    '不可见的会话不在 scopes 里——标题表与题目同一可见集');
  assert.equal(first.items.length, 3, '题目照常返回');
  projectionsPresent = false;
  const second = await service.state();
  assert.deepEqual(second.sessionTitles, {}, '宿主没有会话投影服务：空表，不抛');
  assert.equal(second.items.length, 3, '其余字段不受影响');
});

// ── 题已离场与零题会话：等待反馈的占位 ──────────────────────────────────────
// 面板因别的会话挂载时，题已离场的 7 秒提示行与零题会话的加时提示行同样只能出现在
// 已有的高度里：离场的在途操作从题目出列起在行将出现的位置留一格占位（占位与行
// 同文），之后落到这道题的结果行沿用这一格；会话即使已无题，只要仍有在途操作，
// 组与占位就在场并留在原位（组序按会话首次出现的次序；题出列时仍在途的提交／不答，
// 提示行、结果行出现都不挪动）。迷你 React 没有排版，下面把「高度不变」写成可核的块高
// 估算——组头记 24，状态格按占位份数每份 4+18，流内的结果行 4+18+4，题卡每张
// 100，面板标题行 20；长题干的折行另按字符宽度估算（afTextLines）。绝对值无意义，
// 只比前后。提示行的时点另按真实定时器推进取证（afRunTimers）：面板只在模型通知
// 时重绘，看得出提示行是显示定时器到点画出的、还是等到下一轮轮询。

/** 面板树里指定会话的会话组元素；不在场返回 null。 */
function askGroupOf(tree, sessionId) {
  return askNodesByClass(tree, 'ats-ask-group').find((node) => node.props.key === sessionId) ?? null;
}

/** 会话组里指定键的状态格（{slot, reserves, body, rows, reserveTexts, rowsOf}）；不给键时取
 *  组头下的那一格（加时）。不在场返回 null。 */
function askGroupSlot(group, key) {
  const slot = (group?.children ?? []).find((child) => child?.props?.className === 'ats-ask-hintslot'
    && (key === undefined || child.props.key === key));
  return slot === undefined ? null : askSlotOf({ children: [slot] });
}

/** 块高估算（见本节题注）。 */
function askHeightOf(node) {
  if (node === null || node === undefined || typeof node !== 'object') return 0;
  if (Array.isArray(node)) return node.reduce((sum, child) => sum + askHeightOf(child), 0);
  const className = String(node.props.className ?? '');
  if (className === 'ats-ask-group') return askHeightOf(node.children);
  if (className === 'ats-ask-grouphead') return 24;
  if (className === 'ats-ask-title') return 20;
  if (className === 'ats-ask-hintslot') {
    const slot = askSlotOf({ children: [node] });
    return (4 + 18) * Math.max(slot.reserves.length, slot.rows.length);
  }
  if (node.props['data-note-kind'] !== undefined) return 4 + 18 + 4;
  if (node.props.className === 'ats-ask-failed') return 4 + 18 + 4;
  if (typeof node.type === 'function') return 100;
  return 0;
}

/** 按操作编号把在途记录回拨到 elapsed 毫秒之前入账（会改动它与别的行的先后；
 *  会话里没有别的行时用）。 */
function afBackdateOp(rig, opId, elapsed) {
  const record = rig.snap().unconfirmedOps.find((entry) => entry.opId === opId);
  assert.ok(record !== undefined, `在途记录 ${opId} 在场`);
  record.at = Date.now() - elapsed;
  return record;
}

/** 把时钟推进到某笔在途记录满 elapsed 毫秒的那一刻（记录时刻不变，与别的行的先后
 *  也不变）。 */
function afAdvanceToElapsed(rig, opId, elapsed) {
  const record = rig.snap().unconfirmedOps.find((entry) => entry.opId === opId);
  assert.ok(record !== undefined, `在途记录 ${opId} 在场`);
  assert.equal(typeof record.at, 'number', '记录带入账时刻');
  rig.advance(Math.max(0, record.at + elapsed - Date.now()));
}

/** 会话组里指定键的状态格节点；不在场返回 null。 */
function afSlotNodeOf(group, key) {
  return (group?.children ?? []).find((child) => child?.props?.className === 'ats-ask-hintslot'
    && (key === undefined || child.props.key === key)) ?? null;
}

test('AF-42（ASK-ACTION-FEEDBACK-01）：题已离场而提交仍在途、面板因别的会话挂着——题目出列起，该行将出现的位置已留一格与行同文的占位；等待图标与 7 秒提示出现时会话组与面板的直接子元素序列、块高估算都不变，提示行落在占位格里；别的会话的组头与按钮原样；结果到达后结果行落回同一格，高度不变', async () => {
  const q2 = askItemFixture('s1', 'q2');
  const other = askItemFixture('s2', 'o1');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, q2, other]; });
  try {
    let release;
    rig.replies.answer = (p) => new Promise((resolve) => { release = () => resolve({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) }); });
    const look = () => {
      const view = rig.view();
      const own = askGroupOf(view.tree, 's1');
      return {
        view, own,
        panelShape: askChildShape(view.tree), panelHeight: askHeightOf(view.tree.children),
        shape: askChildShape(own), height: askHeightOf(own),
        // 别的会话：组头全文与加时按钮的锁定、等待属性。
        otherText: askTextOf(askGroupOf(view.tree, 's2').children[0]),
        otherExtend: (({ onClick, ...props }) => props)(view.extends.get('s2').props)
      };
    };
    await rig.act('answer');
    const opId = rig.snap().unconfirmedOps[0].opId;
    const slotKey = 'pending-' + opId;
    const idle = look();
    assert.deepEqual(idle.shape, ['ats-ask-grouphead', 'ats-ask-hintslot', 'AskItem', 'AskItem'], '前置：组头、加时占位、两张题卡');
    assert.equal(askGroupSlot(idle.own, slotKey), null, '题在列：没有离场占位（行在题卡的状态格里）');
    // 题出列（下一次读取），操作仍在途。
    rig.stateValue.items = [q2, other];
    await rig.poll();
    assert.equal(rig.snap().items.length, 2, '题已出列');
    assert.equal(rig.snap().unconfirmedOps.length, 1, '操作仍在途');
    assert.equal(rig.product.askHasFace(rig.snap()), true, '面板因别的会话仍挂载');
    const departed = look();
    assert.deepEqual(departed.shape, ['ats-ask-grouphead', 'ats-ask-hintslot', 'ats-ask-hintslot', 'AskItem'],
      '题出列起：占位格排在下一道在列的题之前');
    const slot = () => askGroupSlot(look().own, slotKey);
    assert.deepEqual(slot().reserveTexts, [AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目'],
      '占位文字是提示行到期时的全文（离场行句末带题干）');
    assert.equal(slot().body, null, '不足 7 秒：格内无行');
    assert.equal(departed.view.notes.length, 0, '不足 7 秒：不出行');
    for (const [stage, elapsed] of [['等待图标阶段', AF_ICON_MS], ['提示阶段', AF_HINT_MS]]) {
      rig.backdate(elapsed);
      const now = look();
      assert.deepEqual(now.shape, departed.shape, `${stage}：会话组直接子元素序列不变`);
      assert.deepEqual(now.panelShape, departed.panelShape, `${stage}：面板直接子元素序列不变`);
      assert.equal(now.height, departed.height, `${stage}：会话组块高估算不变`);
      assert.equal(now.panelHeight, departed.panelHeight, `${stage}：面板块高估算不变`);
      assert.equal(now.otherText, departed.otherText, `${stage}：别的会话的组头原样`);
      assert.deepEqual(now.otherExtend, departed.otherExtend, `${stage}：别的会话的加时按钮原样`);
    }
    const hinted = look();
    assert.deepEqual(askGroupSlot(hinted.own, slotKey).rowsOf(),
      [['checking', AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目']], '7 秒提示行落在占位格里，全文与占位同文');
    assert.equal(hinted.view.notes.length, 1, '提示行只有这一行');
    assert.equal(typeof hinted.own.children.at(-1).type, 'function', '会话组最后一个直接子元素仍是题卡');
    // 结果到达：结果行落回同一格（替换提示行不改高），仍排在下一道题之前。
    release();
    await rig.settle();
    const done = look();
    assert.deepEqual(done.shape, ['ats-ask-grouphead', 'ats-ask-hintslot', 'ats-ask-hintslot', 'AskItem'],
      '结果到达：占位格仍在原位，结果行落在格里');
    assert.deepEqual(askGroupSlot(done.own, slotKey).rowsOf(),
      [['submitted', AF_ZH.submitted + ' · 题目']], '结果行替换提示行，带题干辨认');
    assert.deepEqual(askGroupSlot(done.own, slotKey).reserveTexts, [AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目'],
      '占位文字留在格里');
    assert.equal(done.height, hinted.height, '结果到达：会话组块高估算不变');
    assert.equal(done.panelHeight, hinted.panelHeight, '结果到达：面板块高估算不变');
    assert.deepEqual(done.view.notes.map((note) => [note.kind, note.op]), [['submitted', opId]], '离场的确认行只有这一行');
  } finally {
    rig.dispose();
  }
});

test('AF-43（ASK-ACTION-FEEDBACK-01）：零题会话的加时在途、面板因别的会话挂着——题目出列起组就在场（组头不带加时按钮）并带着占位，不到 7 秒才建组，在途期间组留在原位；等待图标与 7 秒提示出现时会话组与面板的直接子元素序列、块高估算、组序都不变；结果行落在同一格里，此后会话只剩结果行、按既有规则排到末尾（那是结果呈现，不是等待反馈）', async () => {
  const other = askItemFixture('s2', 'o1');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
  try {
    fixtureScopes.add('s1');
    // 直回执丢失 → 未确认 → 每轮重查：受理窗内缺席的记录留在待证实池，仍在途。
    rig.replies.extend = () => Promise.reject(new Error('response lost'));
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceOpen: true }));
    const look = () => {
      const view = rig.view();
      const own = askGroupOf(view.tree, 's1');
      return {
        view, own,
        order: askNodesByClass(view.tree, 'ats-ask-group').map((node) => node.props.key),
        panelShape: askChildShape(view.tree), panelHeight: askHeightOf(view.tree.children),
        shape: own === null ? null : askChildShape(own), height: own === null ? null : askHeightOf(own)
      };
    };
    await rig.act('extend');
    const opId = rig.snap().unconfirmedOps[0].opId;
    assert.deepEqual(look().shape, ['ats-ask-grouphead', 'ats-ask-hintslot', 'AskItem'], '前置：题在列，组头下有加时占位');
    // 该会话的题全部出列，加时仍在途。
    rig.stateValue.items = [other];
    await rig.poll();
    assert.equal(rig.snap().items.length, 1, '该会话已无题');
    assert.equal(rig.snap().unconfirmedOps.length, 1, '加时仍在途');
    assert.equal(rig.product.askHasFace(rig.snap()), true, '面板因别的会话仍挂载');
    const zero = look();
    assert.deepEqual(zero.order, ['s1', 's2'], '加时在途开始：组留在原位，在另一会话之前');
    assert.deepEqual(zero.shape, ['ats-ask-grouphead', 'ats-ask-hintslot'], '题出列起：组在场——组头与加时占位');
    assert.equal(zero.view.extends.get('s1'), undefined, '零题会话不提供加时入口');
    const slot = () => askGroupSlot(look().own);
    assert.deepEqual(slot().reserveTexts, [AF_ZH.extendUnconfirmed + ' ' + AF_ZH.checking], '占位文字是加时的未确认提示');
    assert.equal(slot().body, null, '不足 7 秒：格内无行');
    for (const [stage, elapsed] of [['等待图标阶段', AF_ICON_MS], ['提示阶段', AF_HINT_MS]]) {
      rig.backdate(elapsed);
      const now = look();
      assert.deepEqual(now.order, zero.order, `${stage}：组序不变`);
      assert.deepEqual(now.shape, zero.shape, `${stage}：会话组直接子元素序列不变`);
      assert.deepEqual(now.panelShape, zero.panelShape, `${stage}：面板直接子元素序列不变`);
      assert.equal(now.height, zero.height, `${stage}：会话组块高估算不变`);
      assert.equal(now.panelHeight, zero.panelHeight, `${stage}：面板块高估算不变`);
    }
    const hinted = look();
    assert.deepEqual(slot().rowsOf(), [['checking', AF_ZH.extendUnconfirmed + ' ' + AF_ZH.checking]], '7 秒提示行落在组头下的占位格里');
    assert.equal(hinted.view.notes.length, 1, '提示行只有这一行');
    assert.deepEqual(hinted.order, zero.order, '7 秒提示行出现：组仍在原位');
    // 结果行落在同一格里（受理窗届满＝明确结果）。会话此后只剩结果行：按「只有结果行
    // 的会话排在末尾」的规则挪到末尾——这是结果呈现，不是等待反馈。
    rig.remote.receipts = (submission) => afReceiptsReply(submission, () => ({ state: 'absent', acceptanceClosed: true }));
    await rig.poll();
    assert.deepEqual(slot().rowsOf(), [['extendDenied', AF_ZH.extendDenied + ' ' + AF_ZH.extendDeniedHint]], '加时结果行落在同一格里');
    assert.deepEqual(look().shape, zero.shape, '结果行到达：会话组直接子元素序列不变');
    assert.deepEqual(look().order, ['s2', 's1'], '结果行到达：会话只剩结果行，组排到末尾');
  } finally {
    rig.dispose();
  }
});

test('AF-44（ASK-ACTION-FEEDBACK-01）：多条并存逐条占位——同会话两道离场题各自的在途提交与另一会话的在途加时各占一格；两格都排在下一道在列的题之前、按入账先后；哪条到 7 秒哪条填充，其余格照旧，会话组与面板的直接子元素序列、块高估算不变；全部出列后零题会话同样成立', async () => {
  const q2 = askItemFixture('s1', 'q2');
  const q3 = askItemFixture('s1', 'q3');
  const other = askItemFixture('s2', 'o1');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, q2, q3, other]; });
  try {
    fixtureScopes.add('s1');
    fixtureScopes.add('s2');
    rig.replies.answer = () => new Promise(() => {});
    rig.replies.extend = () => new Promise(() => {});
    const look = () => {
      const view = rig.view();
      const own = askGroupOf(view.tree, 's1');
      return {
        view, own,
        order: askNodesByClass(view.tree, 'ats-ask-group').map((node) => node.props.key),
        panelShape: askChildShape(view.tree), panelHeight: askHeightOf(view.tree.children),
        shape: askChildShape(own), height: askHeightOf(own),
        second: askGroupOf(view.tree, 's2'), secondHeight: askHeightOf(askGroupOf(view.tree, 's2'))
      };
    };
    await rig.act('answer');
    const first = rig.snap().unconfirmedOps[0].opId;
    rig.model.actions.answer(q2, [0], undefined, () => {});
    await rig.settle();
    const second = rig.snap().unconfirmedOps.find((record) => record.opId !== first).opId;
    rig.model.actions.extendSession('s2', () => {});
    await rig.settle();
    const extendOp = rig.snap().unconfirmedOps.find((record) => record.action === 'extend').opId;
    assert.equal(rig.snap().unconfirmedOps.length, 3, '三笔在途：两道题的提交与另一会话的加时');
    // 两道题出列、第三道仍在列：两格都排在第三道题之前，按入账先后。
    rig.stateValue.items = [q3, other];
    await rig.poll();
    const departed = look();
    assert.deepEqual(departed.shape,
      ['ats-ask-grouphead', 'ats-ask-hintslot', 'ats-ask-hintslot', 'ats-ask-hintslot', 'AskItem'],
      '组头、加时占位、两格离场占位、第三道题');
    assert.deepEqual(departed.own.children.filter((child) => child?.props?.className === 'ats-ask-hintslot').map((child) => child.props.key),
      [undefined, 'pending-' + first, 'pending-' + second], '两格按入账先后排在加时占位之后');
    const slotOf = (group, opId) => askGroupSlot(group, 'pending-' + opId);
    assert.deepEqual(slotOf(departed.own, first).reserveTexts, [AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目'], '第一格占位：提交的未确认提示');
    assert.deepEqual(slotOf(departed.own, second).reserveTexts, [AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目 q2'], '第二格占位：另一道题的未确认提示');
    assert.equal(departed.view.notes.length, 0, '都不足 7 秒：不出行');
    // 第一笔到 7 秒：只有它的格被填充。
    afBackdateOp(rig, first, AF_HINT_MS);
    let now = look();
    assert.deepEqual(slotOf(now.own, first).rowsOf(), [['checking', AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目']], '到 7 秒的那一格出现提示行');
    assert.equal(slotOf(now.own, second).body, null, '另一格照旧空着');
    assert.deepEqual(now.shape, departed.shape, '会话组直接子元素序列不变');
    assert.equal(now.panelHeight, departed.panelHeight, '面板块高估算不变');
    // 该会话的题全部出列：两格随组留在组头下；另一会话的加时占位照常。
    rig.stateValue.items = [other];
    await rig.poll();
    const zero = look();
    assert.deepEqual(zero.order, ['s1', 's2'], '零题会话：组仍在另一会话之前');
    assert.deepEqual(zero.shape, ['ats-ask-grouphead', 'ats-ask-hintslot', 'ats-ask-hintslot'], '零题会话：组头与两格离场占位');
    assert.deepEqual(zero.second ? askChildShape(zero.second) : null, ['ats-ask-grouphead', 'ats-ask-hintslot', 'AskItem'], '另一会话：组头、加时占位、题卡');
    // 第二笔与加时各自到 7 秒：逐格填充。
    afBackdateOp(rig, second, AF_HINT_MS);
    now = look();
    assert.equal(slotOf(now.own, second).rows.length, 1, '第二格出现提示行');
    assert.equal(askGroupSlot(now.second).body, null, '加时不足 7 秒：格内无行');
    afBackdateOp(rig, extendOp, AF_HINT_MS);
    now = look();
    assert.deepEqual(askGroupSlot(now.second).rowsOf(), [['checking', AF_ZH.extendUnconfirmed + ' ' + AF_ZH.checking]], '加时提示行落在组头下的占位格里');
    assert.deepEqual(now.order, zero.order, '三格都有行：组序不变');
    assert.deepEqual(now.shape, zero.shape, '三格都有行：会话组直接子元素序列不变');
    assert.deepEqual(now.panelShape, zero.panelShape, '面板直接子元素序列不变');
    assert.equal(now.height, zero.height, '会话组块高估算不变');
    assert.equal(now.secondHeight, zero.secondHeight, '另一会话的组块高估算不变');
    assert.equal(now.panelHeight, zero.panelHeight, '面板块高估算不变');
    assert.equal(now.view.notes.length, 3, '三行提示各在自己的格里');
  } finally {
    rig.dispose();
  }
});

test('AF-45（ASK-ACTION-FEEDBACK-01）：没有会话身份的在途记录——占位格排在面板末尾、其他无会话行之前；7 秒提示行落进格内，面板直接子元素序列与块高估算不变', async () => {
  const q2 = askItemFixture('s1', 'q2');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, q2]; });
  try {
    rig.replies.answer = () => new Promise(() => {});
    await rig.act('answer');
    const opId = rig.snap().unconfirmedOps[0].opId;
    rig.stateValue.items = [q2];
    await rig.poll();
    // 行的会话身份被撤掉（撤权后去掉身份）：行不再归任何会话组。
    rig.snap().opTargets[opId].sessionId = null;
    const shape = () => askChildShape(rig.view().tree);
    /** 面板最后一个直接子元素若是本题在途记录的占位格，取出它；否则 null。 */
    const lastSlot = () => {
      const last = rig.view().tree.children.at(-1);
      return last?.props?.className === 'ats-ask-hintslot' && last.props.key === 'pending-' + opId
        ? askSlotOf({ children: [last] }) : null;
    };
    const reserved = shape();
    assert.deepEqual(reserved, ['ats-ask-title', 'ats-ask-group', 'ats-ask-hintslot'], '题出列起：面板末尾有一格占位');
    assert.deepEqual(lastSlot()?.reserveTexts, [AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目'], '占位文字是提示行到期时的全文');
    const height = askHeightOf(rig.view().tree.children);
    rig.backdate(AF_HINT_MS);
    assert.deepEqual(shape(), reserved, '7 秒提示出现：面板直接子元素序列不变');
    assert.equal(askHeightOf(rig.view().tree.children), height, '面板块高估算不变');
    assert.deepEqual(lastSlot()?.rowsOf(), [['checking', AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目']], '提示行落在面板末尾的占位格里');
    assert.equal(rig.view().notes.length, 1, '提示行只有这一行');
  } finally {
    rig.dispose();
  }
});

test('AF-46（ASK-ACTION-FEEDBACK-01）：会话已满 8 行时，7 秒提示出现不挤掉旧行——提示落题卡的状态格或离场占位格，旧行都照旧 8 行，会话组与面板的直接子元素序列、块高估算不变；新到的结果行照常计入并淘汰最旧一行', async () => {
  const q2 = askItemFixture('s1', 'q2');
  const q3 = askItemFixture('s1', 'q3');
  const q4 = askItemFixture('s1', 'q4');
  const other = askItemFixture('s2', 'o1');
  const lost = Array.from({ length: 8 }, (_, index) => ({ batchId: 'b-s1', questionId: 'g' + index, question: '旧题 ' + index, sessionId: 's1' }));
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, q2, other]; r.stateValue.lost = lost; });
  try {
    fixtureScopes.add('s1');
    rig.replies.answer = () => new Promise(() => {});
    const look = () => {
      const view = rig.view();
      const own = askGroupOf(view.tree, 's1');
      return {
        shape: askChildShape(own), height: askHeightOf(own),
        panelShape: askChildShape(view.tree), panelHeight: askHeightOf(view.tree.children),
        lostRows: view.notes.filter((note) => note.kind === 'lost').length,
        hints: view.notes.filter((note) => note.kind === 'checking').length
      };
    };
    const unchanged = (stage, baseline, now) => {
      assert.deepEqual(now.shape, baseline.shape, `${stage}：会话组直接子元素序列不变`);
      assert.deepEqual(now.panelShape, baseline.panelShape, `${stage}：面板直接子元素序列不变`);
      assert.equal(now.height, baseline.height, `${stage}：会话组块高估算不变`);
      assert.equal(now.panelHeight, baseline.panelHeight, `${stage}：面板块高估算不变`);
      assert.equal(now.lostRows, 8, `${stage}：8 行名单行一行不少`);
    };
    await rig.poll();
    assert.equal(look().lostRows, 8, '前置：服务端丢失名单并入，会话已满 8 行');
    await rig.act('answer');
    const first = rig.snap().unconfirmedOps[0].opId;
    rig.model.actions.answer(q2, [0], undefined, () => {});
    await rig.settle();
    const second = rig.snap().unconfirmedOps.find((record) => record.opId !== first).opId;
    // 两道题出列：两格占位按入账先后排在题目之后（没有仍在列的下一题；名单行入账
    // 更早，排在占位格之前——与它们作为行派生时的次序一致）。
    rig.stateValue.items = [other];
    await rig.poll();
    const zero = look();
    assert.deepEqual(zero.shape, ['ats-ask-grouphead', ...Array(8).fill('ats-ask-failed ats-ask-note'), 'ats-ask-hintslot', 'ats-ask-hintslot'],
      '题出列起：组头、8 行名单、两格占位');
    // 时钟推进到 7 秒（记录时刻不变——回拨记录会改动它与名单行的先后）。两笔入账
    // 相差 1 毫秒：先到的那笔先出提示行。
    afAdvanceToElapsed(rig, first, AF_HINT_MS - 1);
    let now = look();
    assert.equal(now.hints, 0, '差 1 毫秒满 7 秒：两格都还空着');
    unchanged('等待阶段', zero, now);
    afAdvanceToElapsed(rig, first, AF_HINT_MS);
    now = look();
    assert.equal(now.hints, 1, '先入账的那笔到 7 秒：只有它的格出现提示行');
    unchanged('离场占位格的提示出现', zero, now);
    afAdvanceToElapsed(rig, second, AF_HINT_MS);
    now = look();
    assert.equal(now.hints, 2, '另一笔也到 7 秒：两格各有提示行');
    unchanged('第二格的提示出现', zero, now);
    // 该会话又有新题：题卡在列，提示落题卡自己的状态格。
    rig.stateValue.items = [q3, q4, other];
    await rig.poll();
    const cardIdle = look();
    assert.equal(cardIdle.hints, 2, '新题在列：原有两行提示照旧');
    rig.model.actions.answer(q3, [0], undefined, () => {});
    await rig.settle();
    unchanged('新题的操作在途', cardIdle, look());
    afAdvanceToElapsed(rig, rig.snap().unconfirmedOps.find((record) => record.scope.questionId === 'q3').opId, AF_HINT_MS);
    const cardHinted = look();
    assert.equal(cardHinted.hints, 3, '第三行提示出现在题卡的状态格里');
    unchanged('题卡状态格的提示出现', cardIdle, cardHinted);
    // 结果行照常计入这 8 行：新到的确认行把最旧的名单行挤掉。
    rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    rig.model.actions.answer(q4, [0], undefined, () => {});
    await rig.settle();
    const settled = look();
    assert.equal(settled.lostRows, 7, '确认行计入 8 行：最旧的名单行被挤掉');
    assert.equal(settled.hints, 3, '三行提示不受结果行淘汰影响');
  } finally {
    rig.dispose();
  }
});

/** 折行估算（迷你 React 没有排版）：CJK 字符记 12、其余记 6，内容宽 309——长题干下
 *  离场行的折行数随之变化：未确认提示的引导句比确认行长，同一段题干下提示行 3 行、
 *  确认行 2 行。至少 1 行。 */
function afTextLines(text) {
  const width = Array.from(String(text)).reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? 12 : 6), 0);
  return Math.max(1, Math.ceil(width / 309));
}

/** 折行块高估算：状态格 4 + 18 × max(各占位的行数, 各行的行数)（占位与行叠在同一
 *  格，格高取最高的一份），流内的结果行 4 + 18 × 行数 + 4；其余同 askHeightOf。 */
function afWrapHeightOf(node) {
  if (node === null || node === undefined || typeof node !== 'object') return 0;
  if (Array.isArray(node)) return node.reduce((sum, child) => sum + afWrapHeightOf(child), 0);
  const className = String(node.props.className ?? '');
  if (className === 'ats-ask-hintslot') {
    const slot = askSlotOf({ children: [node] });
    const lines = Math.max(0,
      ...slot.reserveTexts.map(afTextLines),
      ...slot.rows.map((row) => afTextLines(String(row.children[0]).trim())));
    return 4 + 18 * lines;
  }
  if (node.props['data-note-kind'] !== undefined) return 4 + 18 * afTextLines(String(node.children[0]).trim()) + 4;
  if (className === 'ats-ask-group') return afWrapHeightOf(node.children);
  if (className === 'ats-ask-grouphead') return 24;
  if (className === 'ats-ask-title') return 20;
  if (typeof node.type === 'function') return 100;
  return 0;
}

test('AF-47（ASK-ACTION-FEEDBACK-01）：离场提示不晚于在列提示——在列的不答与半秒后发起、题随即出列的提交，各自的 7 秒提示行都由显示定时器到点画出，时点恰是各自操作起满 7000 毫秒：离场的提示行不提前、不等下一轮轮询；出列那次读取把记录移入缺席待证实池也一样', async () => {
  const q2 = askItemFixture('s1', 'q2');
  const other = askItemFixture('s2', 'o1');
  for (const [variant, receipts] of [
    ['回执没有该操作的条目', () => undefined],
    ['回执报缺席、受理窗未届满（记录移入待证实池）', () => ({ state: 'absent', acceptanceOpen: true })]
  ]) {
    const clock = afDueTimers();
    const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, q2, other]; }, clock.windowExtras);
    try {
      const pollBase = AF_CLOCK.now;
      rig.replies.answer = () => new Promise(() => {});
      rig.replies.ignore = () => new Promise(() => {});
      rig.remote.receipts = (submission) => afReceiptsReply(submission, receipts);
      // 在列的不答先发起；半秒后发起提交（不经 act：act 收尾会拨动 1 毫秒）——两笔
      // 的 7 秒时点错开，离场那笔的到点方式不会被在列那笔的定时器掩盖。
      rig.model.actions.ignore(q2, () => {});
      await rig.settle();
      rig.advance(500);
      rig.model.actions.answer(rig.item, [0], undefined, () => {});
      await rig.settle();
      const atOf = (action) => rig.snap().unconfirmedOps.find((record) => record.action === action).at;
      const inListAt = atOf('ignore');
      const departedAt = atOf('answer');
      assert.equal(departedAt - inListAt, 500, `${variant}：两笔相隔半秒入账`);
      // 提交的那道题出列（下一次读取），不答的那道仍在列。
      rig.stateValue.items = [q2, other];
      const frames = await afRunTimers(rig, clock.timers, pollBase, departedAt + AF_HINT_MS + 1000);
      const skipHint = AF_ZH.skipUnconfirmed + ' ' + AF_ZH.checking;
      const submitHint = AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目';
      const firstWith = (text) => frames.findIndex((frame) => frame.hints.includes(text));
      /** 某行第一次出现的那一帧：由显示定时器到点画出，时点恰是它的操作起满 7000 毫秒。 */
      const onTime = (name, text, startedAt) => {
        const index = firstWith(text);
        assert.ok(index > 0, `${variant}：${name}的 7 秒提示行出现`);
        const frame = frames[index];
        assert.equal(frame.label, 'timer', `${variant}：${name}的提示行由显示定时器到点画出，不等下一轮轮询`);
        assert.equal(frame.at, startedAt + AF_HINT_MS, `${variant}：${name}的提示行时点是原操作起满 7000 毫秒`);
        assert.equal(frames[index - 1].hints.includes(text), false, `${variant}：${name}的提示行不提前`);
      };
      onTime('在列', skipHint, inListAt);
      onTime('离场', submitHint, departedAt);
      // 在列那笔先到 7 秒：离场那笔的提示行这时还没出。
      assert.equal(frames[firstWith(skipHint)].hints.includes(submitHint), false, `${variant}：离场的提示行不早于自己的 7 秒`);
      if (variant.startsWith('回执报缺席')) {
        assert.equal(rig.snap().unconfirmedOps.filter((record) => record.action === 'answer').length, 1,
          '记录移入待证实池后仍在途');
      }
    } finally {
      rig.dispose();
    }
  }
});

test('AF-48（ASK-ACTION-FEEDBACK-01）：零题会话里唯一的题离场而提交／不答仍在途、面板因别的会话挂着——从题目出列起会话组（组头与一格占位）就在场并留在原位，不到 7 秒才建、在途期间不消失；等待图标与 7 秒提示出现时会话组与面板的直接子元素序列、块高估算都不变；结果到达后结果行落回同一格，确认行退场后会话组才收起', async () => {
  const other = askItemFixture('s2', 'o1');
  for (const [action, lead, doneText] of [
    ['answer', AF_ZH.submitUnconfirmed, AF_ZH.submitted],
    ['ignore', AF_ZH.skipUnconfirmed, AF_ZH.skipped]
  ]) {
    const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
    try {
      fixtureScopes.add('s1');
      let release;
      rig.replies[action] = (p) => new Promise((resolve) => {
        release = () => resolve({ ok: true, value: receiptIdentity(action, p, { outcome: 'delivered' }) });
      });
      await rig.act(action);
      const opId = rig.snap().unconfirmedOps[0].opId;
      const slotKey = 'pending-' + opId;
      const hint = lead + ' ' + AF_ZH.checking + ' · 题目';
      const look = () => {
        const view = rig.view();
        const own = askGroupOf(view.tree, 's1');
        return {
          view, own,
          order: askNodesByClass(view.tree, 'ats-ask-group').map((node) => node.props.key),
          panelShape: askChildShape(view.tree), panelHeight: askHeightOf(view.tree.children),
          shape: own === null ? null : askChildShape(own), height: own === null ? 0 : askHeightOf(own),
          slot: own === null ? null : askGroupSlot(own, slotKey),
          otherHead: askTextOf(askGroupOf(view.tree, 's2').children[0]),
          otherExtend: (({ onClick, ...props }) => props)(view.extends.get('s2').props)
        };
      };
      assert.deepEqual(look().order, ['s1', 's2'], `${action}：前置——本会话的组在前`);
      // 该会话唯一的题出列，操作仍在途。
      rig.stateValue.items = [other];
      await rig.poll();
      assert.equal(rig.snap().unconfirmedOps.length, 1, `${action}：操作仍在途`);
      assert.equal(rig.product.askHasFace(rig.snap()), true, `${action}：面板因别的会话仍挂载`);
      const zero = look();
      assert.deepEqual(zero.order, ['s1', 's2'], `${action}：题出列起会话组仍在场，留在原位`);
      assert.deepEqual(zero.shape, ['ats-ask-grouphead', 'ats-ask-hintslot'], `${action}：组头与一格占位`);
      assert.equal(zero.view.extends.get('s1'), undefined, `${action}：零题会话不提供加时入口`);
      assert.deepEqual(zero.slot.reserveTexts, [hint], `${action}：占位文字是提示行到期时的全文`);
      assert.equal(zero.slot.body, null, `${action}：不足 7 秒：格内无行`);
      assert.equal(zero.view.notes.length, 0, `${action}：不足 7 秒：不出行`);
      for (const [stage, elapsed] of [['等待图标阶段', AF_ICON_MS], ['提示阶段', AF_HINT_MS]]) {
        rig.backdate(elapsed);
        const now = look();
        assert.deepEqual(now.order, zero.order, `${action}·${stage}：组序不变`);
        assert.deepEqual(now.shape, zero.shape, `${action}·${stage}：会话组直接子元素序列不变`);
        assert.deepEqual(now.panelShape, zero.panelShape, `${action}·${stage}：面板直接子元素序列不变`);
        assert.equal(now.height, zero.height, `${action}·${stage}：会话组块高估算不变`);
        assert.equal(now.panelHeight, zero.panelHeight, `${action}·${stage}：面板块高估算不变`);
        assert.equal(now.otherHead, zero.otherHead, `${action}·${stage}：别的会话的组头原样`);
        assert.deepEqual(now.otherExtend, zero.otherExtend, `${action}·${stage}：别的会话的加时按钮原样`);
      }
      const hinted = look();
      assert.deepEqual(hinted.slot.rowsOf(), [['checking', hint]], `${action}：7 秒提示行落在占位格里`);
      // 结果到达：结果行落回同一格，组与面板高度不变。
      release();
      await rig.settle();
      const done = look();
      assert.deepEqual(done.order, zero.order, `${action}：结果到达——组序不变`);
      assert.deepEqual(done.shape, zero.shape, `${action}：结果到达——会话组直接子元素序列不变`);
      assert.deepEqual(done.slot.rowsOf(), [['submitted', doneText + ' · 题目']], `${action}：结果行替换提示行，落在同一格`);
      assert.deepEqual(done.slot.reserveTexts, [hint], `${action}：占位文字留在格里`);
      assert.equal(done.height, zero.height, `${action}：结果到达——会话组块高估算不变`);
      assert.equal(done.panelHeight, zero.panelHeight, `${action}：结果到达——面板块高估算不变`);
      // 确认行退场：会话组随之收起，面板只剩另一会话；下一次读取后占位记录也清掉。
      rig.advance(AF_NOTE_MS + 1);
      const retired = look();
      assert.equal(retired.own, null, `${action}：确认行退场后会话组收起`);
      assert.deepEqual(retired.order, ['s2'], `${action}：面板只剩另一会话`);
      await rig.poll();
      assert.equal(rig.snap().departedWaits.size, 0, `${action}：没有在途操作也没有离场行的题，占位记录清掉`);
    } finally {
      rig.dispose();
    }
  }
});

test('AF-49（ASK-ACTION-FEEDBACK-01）：结果行替换提示行不改高——长题干下离场的提示行折 3 行、之后的确认行折 2 行：结果行落回同一格，占位文字留在格里，格高、会话组、面板与别的会话都不动；无会话身份的名单行同样落回面板末尾的占位格；回执先到、题卡后出列的确认行没有等待反馈，照常排在流里', async () => {
  const STEM = '请比较方案甲与方案乙在隔离环境、可回滚性、长期维护成本和突发故障恢复时间上的差异';
  const hint = AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · ' + STEM;
  const result = AF_ZH.submitted + ' · ' + STEM;
  assert.equal(afTextLines(hint), 3, '前置：长题干下离场的提示行折 3 行');
  assert.equal(afTextLines(result), 2, '前置：确认行折 2 行');
  const other = askItemFixture('s2', 'o1');
  const rig = await mountFeedbackRig((r) => { r.item.question = STEM; r.stateValue.items = [r.item, other]; });
  try {
    fixtureScopes.add('s1');
    let release;
    rig.replies.answer = (p) => new Promise((resolve) => {
      release = () => resolve({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    });
    await rig.act('answer');
    const opId = rig.snap().unconfirmedOps[0].opId;
    const slotKey = 'pending-' + opId;
    const look = () => {
      const view = rig.view();
      const own = askGroupOf(view.tree, 's1');
      const slotNode = afSlotNodeOf(own, slotKey);
      return {
        view, own, slotNode,
        panelShape: askChildShape(view.tree), panelHeight: afWrapHeightOf(view.tree.children),
        shape: own === null ? null : askChildShape(own), height: own === null ? 0 : afWrapHeightOf(own),
        slotHeight: slotNode === null ? 0 : afWrapHeightOf(slotNode),
        slot: slotNode === null ? null : askSlotOf({ children: [slotNode] }),
        otherHead: askTextOf(askGroupOf(view.tree, 's2').children[0])
      };
    };
    rig.stateValue.items = [other];
    await rig.poll();
    const departed = look();
    assert.deepEqual(departed.slot.reserveTexts, [hint], '占位文字是提示行全文');
    assert.equal(departed.slotHeight, 4 + 18 * 3, '占位格高按 3 行计');
    afAdvanceToElapsed(rig, opId, AF_HINT_MS);
    const hinted = look();
    assert.deepEqual(hinted.slot.rowsOf(), [['checking', hint]], '7 秒提示行落在格里');
    assert.equal(hinted.slotHeight, departed.slotHeight, '提示行与占位同文：格高不变');
    // 结果到达：确认行比占位矮两行的一半——落回同一格，格高不变。
    release();
    await rig.settle();
    const done = look();
    assert.deepEqual(done.shape, departed.shape, '结果到达：会话组直接子元素序列不变');
    assert.deepEqual(done.slot.rowsOf(), [['submitted', result]], '结果行替换提示行，落在同一格');
    assert.deepEqual(done.slot.reserveTexts, [hint], '占位文字留在格里');
    assert.equal(done.slotHeight, departed.slotHeight, '结果行比占位矮：格高不变');
    assert.equal(done.height, departed.height, '结果到达：会话组块高估算不变');
    assert.equal(done.panelHeight, departed.panelHeight, '结果到达：面板块高估算不变');
    assert.deepEqual(done.panelShape, departed.panelShape, '结果到达：面板直接子元素序列不变');
    assert.equal(done.otherHead, departed.otherHead, '别的会话的组头原样');
  } finally {
    rig.dispose();
  }
  // 无会话身份的名单行：落回面板末尾的占位格。
  const loose = await mountFeedbackRig((r) => { r.item.question = STEM; r.stateValue.items = [r.item]; });
  try {
    fixtureScopes.add('s1');
    loose.replies.answer = () => new Promise(() => {});
    await loose.act('answer');
    const opId = loose.snap().unconfirmedOps[0].opId;
    loose.stateValue.items = [];
    await loose.poll();
    // 行的会话身份被撤掉（撤权后去掉身份）：行不再归任何会话组。名单里随后并入
    // 这道题的条目（同样没有会话身份）。
    loose.snap().opTargets[opId].sessionId = null;
    loose.snap().lostAnswers = [{ batchId: 'b-shape', questionId: 'q1', question: STEM }];
    const tree = loose.view().tree;
    assert.deepEqual(askChildShape(tree), ['ats-ask-title', 'ats-ask-hintslot'], '名单行落在面板末尾的占位格里，不另起一行');
    const slot = askSlotOf({ children: [tree.children.at(-1)] });
    assert.deepEqual(slot.reserveTexts, [hint], '占位文字留在格里');
    assert.equal(slot.rows[0].props['data-note-kind'], 'lost', '格内是这道题的名单行');
  } finally {
    loose.dispose();
  }
  // 回执先到、题卡后出列：没有等待反馈，确认行照常排在流里。
  const fast = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
  try {
    fixtureScopes.add('s1');
    fast.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'delivered' }) });
    await fast.act('answer');
    fast.stateValue.items = [other];
    await fast.poll();
    assert.deepEqual(askChildShape(askGroupOf(fast.view().tree, 's1')),
      ['ats-ask-grouphead', 'ats-ask-note'], '确认行排在流里，不带占位');
    assert.deepEqual(fast.snap().departedWaits.size, 0, '出列时操作已不在途：不记占位');
  } finally {
    fast.dispose();
  }
});

test('AF-50（ASK-ACTION-FEEDBACK-01）：零题会话的组留在原位——首位、中间、末位各一个会话，唯一的题离场而提交仍在途：从题目出列、经 7 秒提示行、到结果行落格，面板的组序与每个离场会话前后相邻的组都不变；三笔操作按与会话次序相反的先后发起、结果按另一种先后到达，中间那个会话另带一行旧结果行（出列前就按结果行派生出组），位置照样不变；只离场中间一个时同样成立', async () => {
  // 出列前的会话次序：sA、sP、sB、sQ、sC；离场的是 sA（首位）、sB（中间）、sC（末位）。
  const a = askItemFixture('sA', 'a1');
  const p = askItemFixture('sP', 'p1');
  const b = askItemFixture('sB', 'b1');
  const q = askItemFixture('sQ', 'q1');
  const c = askItemFixture('sC', 'c1');
  const before = ['sA', 'sP', 'sB', 'sQ', 'sC'];
  const neighbours = { sA: [null, 'sP'], sB: ['sP', 'sQ'], sC: ['sQ', null] };
  for (const [scenario, leaving, withOldRow] of [
    ['只离场中间一个', [b], false],
    ['首位、中间、末位一起离场', [c, b, a], true]
  ]) {
    const rig = await mountFeedbackRig((r) => {
      r.stateValue.items = [a, p, b, q, c];
      if (withOldRow) r.stateValue.lost = [{ batchId: 'b-sB', questionId: 'old', question: '旧题', sessionId: 'sB' }];
    });
    try {
      // 离场的会话出列后对用户仍可见（题出列不等于会话不可见）：作用域里留着它们。
      for (const session of ['sA', 'sB', 'sC']) fixtureScopes.add(session);
      const gates = new Map();
      rig.replies.answer = (payload) => new Promise((resolve) => {
        gates.set(payload.operationId, () => resolve({ ok: true, value: receiptIdentity('answer', payload, { outcome: 'delivered' }) }));
      });
      const questionOf = (session) => leaving.find((item) => item.sessionId === session).questionId;
      const look = () => {
        const order = askNodesByClass(rig.view().tree, 'ats-ask-group').map((node) => node.props.key);
        return {
          order,
          around: Object.fromEntries(leaving.map((item) => [item.sessionId,
            [order[order.indexOf(item.sessionId) - 1] ?? null, order[order.indexOf(item.sessionId) + 1] ?? null]]))
        };
      };
      const inPlace = (stage) => {
        const now = look();
        assert.deepEqual(now.order, before, `${scenario}·${stage}：组序不变`);
        assert.deepEqual(now.around, Object.fromEntries(leaving.map((item) => [item.sessionId, neighbours[item.sessionId]])),
          `${scenario}·${stage}：每个离场会话前后相邻的组不变`);
      };
      assert.deepEqual(look().order, before, `${scenario}：前置——出列前的组序`);
      // 操作按与会话次序相反的先后发起，每笔相隔 1 秒——按操作入账时刻排会得出另一种次序。
      const ops = new Map();
      for (const item of leaving) {
        rig.model.actions.answer(item, [0], undefined, () => {});
        await rig.settle();
        const record = rig.snap().unconfirmedOps.find((entry) => entry.scope !== null
          && entry.scope.batchId === item.batchId && entry.scope.questionId === item.questionId);
        assert.ok(record !== undefined, `${scenario}：${item.sessionId} 的提交在途`);
        ops.set(item.sessionId, record.opId);
        rig.advance(1000);
      }
      /** 每个离场会话的占位格（按它的在途操作编号取；不在场为 null）。 */
      const slotsOf = () => {
        const tree = rig.view().tree;
        return new Map(leaving.map((item) => {
          const node = afSlotNodeOf(askGroupOf(tree, item.sessionId), 'pending-' + ops.get(item.sessionId));
          return [item.sessionId, node === null ? null : askSlotOf({ children: [node] })];
        }));
      };
      const rowsOf = (session) => slotsOf().get(session)?.rowsOf();
      // 这些会话唯一的题出列，操作仍在途。
      rig.stateValue.items = [a, p, b, q, c].filter((item) => !leaving.includes(item));
      await rig.poll();
      assert.equal(rig.snap().unconfirmedOps.length, leaving.length, `${scenario}：操作都还在途`);
      inPlace('题目出列');
      for (const [session, slot] of slotsOf()) {
        assert.deepEqual(slot?.reserveTexts, [AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目 ' + questionOf(session)],
          `${scenario}：${session} 的组头下有一格占位`);
        assert.equal(slot?.body, null, `${scenario}：${session} 不足 7 秒：格内无行`);
      }
      if (withOldRow) {
        assert.ok(askChildShape(askGroupOf(rig.view().tree, 'sB')).includes('ats-ask-failed ats-ask-note'),
          `${scenario}：中间那个会话的旧结果行仍在组里`);
      }
      // 提示行按各自的 7 秒时点先后到达（发起顺序：末位、中间、首位）。
      for (const item of leaving) {
        afAdvanceToElapsed(rig, ops.get(item.sessionId), AF_HINT_MS);
        inPlace(`提示行到达（${item.sessionId}）`);
        assert.deepEqual(rowsOf(item.sessionId),
          [['checking', AF_ZH.submitUnconfirmed + ' ' + AF_ZH.checking + ' · 题目 ' + item.questionId]],
          `${scenario}：${item.sessionId} 的提示行落在占位格里`);
      }
      // 结果按另一种先后到达（中间、首位、末位）。
      for (const item of [b, a, c].filter((entry) => leaving.includes(entry))) {
        gates.get(ops.get(item.sessionId))();
        await rig.settle();
        inPlace(`结果行到达（${item.sessionId}）`);
        assert.deepEqual(rowsOf(item.sessionId), [['submitted', AF_ZH.submitted + ' · 题目 ' + item.questionId]],
          `${scenario}：${item.sessionId} 的结果行落在同一格`);
      }
      // 确认行退场：没有别的行的离场会话组收起，留下的会话保持原有相对次序。
      rig.advance(AF_NOTE_MS + 1);
      const staying = before.filter((session) => leaving.every((item) => item.sessionId !== session));
      const after = look().order;
      assert.deepEqual(after.filter((session) => staying.includes(session)), staying,
        `${scenario}：确认行退场后留下的会话保持原有相对次序`);
      for (const item of leaving) {
        if (withOldRow && item.sessionId === 'sB') continue;
        assert.equal(after.includes(item.sessionId), false, `${scenario}：${item.sessionId} 没有别的行，确认行退场后组收起`);
      }
    } finally {
      rig.dispose();
    }
  }
});

// ── 题在途期间离场、本页回包 gone 三态 ──────────────────────────────────────────
// 需求 4.4：题目已清扫或主体不可接收时，提交必须显示未送达，不能声称答案已被接受；
// 5.7.7：题目记录确已不可使用时用「这道题已无法在面板里处理。」。题在别处被作答、
// 不答或清扫后，本页那笔在途操作的回包有三种形态：`undelivered:true`（可证已清扫）、
// `final`（题已落定——本次没有投递）、两者皆无（送达状态未知）。三种都要有可辨认
// 的结果行与播报：行落在离场占位格、位置不变，带「知道了」的不自动退场。

test('AF-51（ASK-ACTION-FEEDBACK-01）：题在途期间离场、本页回包 gone 三态——已清扫出「……未送达，无法在面板里重试。」；题已落定出「这道题已无法在面板里处理。」，不出「回答已提交。」；无证则提示行不撤、重查后出「无法确认……」；作答与不答都一样：行留在原位、带「知道了」、各播报一次、不自动退场', async () => {
  const other = askItemFixture('s2', 'o1');
  const lead = (action) => (action === 'answer' ? AF_ZH.submitUnconfirmed : AF_ZH.skipUnconfirmed);
  // 作答的已清扫行走未送达名单（文案附原会话回复指引）；不答的走单条动作反馈。
  const sweepText = (action) => (action === 'answer'
    ? AF_ZH.undeliveredFinal + ' ' + AF_ZH.goneHint : AF_ZH.undeliveredSkipFinal);
  const settledText = () => AF_ZH.gone + ' ' + AF_ZH.goneHint;
  // [名称, 动作, 回包附加字段, 回包后的账本状态（无证时重查后离开账本＝null）, 行类, 行文案]
  const legs = [
    ['作答·已清扫', 'answer', { outcome: 'gone', undelivered: true }, 'undelivered', 'undelivered', sweepText],
    ['不答·已清扫', 'ignore', { outcome: 'gone', undelivered: true }, 'undelivered', 'missing', sweepText],
    ['作答·题已落定', 'answer', { outcome: 'gone', final: 'answered' }, 'accepted', 'settled', settledText],
    ['不答·题已落定', 'ignore', { outcome: 'gone', final: 'ignored' }, 'accepted', 'settled', settledText],
    ['作答·无证', 'answer', { outcome: 'gone' }, null, 'stopped', lead],
    ['不答·无证', 'ignore', { outcome: 'gone' }, null, 'stopped', lead]
  ];
  for (const [label, action, extra, ledgerState, kind, textOf] of legs) {
    const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
    try {
      fixtureScopes.add('s1');
      const gates = new Map();
      const dones = [];
      rig.replies[action] = (p) => new Promise((resolve) => gates.set(p.operationId, resolve));
      if (action === 'answer') rig.model.actions.answer(rig.item, [0], undefined, (ok) => dones.push(ok));
      else rig.model.actions.ignore(rig.item, (ok) => dones.push(ok));
      await rig.settle();
      const opId = rig.sent[action][0].operationId;
      const payload = rig.sent[action][0];
      // 题在别处被作答、不答或清扫：下一次读取出列；面板因另一会话仍挂着。
      rig.stateValue.items = [other];
      await rig.poll();
      // 读数前先渲染一次让播报区比对行文本（播报在提交后经模型回到下一次渲染）。
      const look = () => {
        rig.view();
        const view = rig.view();
        const own = askGroupOf(view.tree, 's1');
        return {
          order: askNodesByClass(view.tree, 'ats-ask-group').map((node) => node.props.key),
          rows: own === null ? [] : askNodesByClass(own, 'ats-ask-note').map((node) => {
            const note = view.notes.find((entry) => entry.id === node.props.id);
            return [note.kind, note.text, note.dismiss];
          }),
          announced: askResultAnnouncement(rig.react, rig.product, rig.model).replace(/\u200B$/, ''),
          seq: rig.snap().resultAnnounce?.seq ?? 0,
          ledger: rig.snap().unconfirmedOps.find((record) => record.opId === opId)?.state ?? null,
          dismiss: own === null ? null : askNodesByClass(own, 'ats-ask-dismiss')[0] ?? null
        };
      };
      // 7 秒：提示行落在离场占位格（题已离场，句末附题干辨认）；提示行出现后的
      // 下一次通知（这里是轮询）播报一次——播报文案不带题干后缀。
      afAdvanceToElapsed(rig, opId, AF_HINT_MS);
      await rig.fireTimers();
      await rig.poll();
      const hint = look();
      assert.deepEqual(hint.rows, [['checking', lead(action) + ' ' + AF_ZH.checking + ' · 题目', false]],
        `${label}：7 秒提示行落在离场占位格`);
      assert.equal(hint.announced, lead(action) + ' ' + AF_ZH.checking, `${label}：提示行播报一次`);
      assert.deepEqual(hint.order, ['s1', 's2'], `${label}：提示行出现，组序不变`);
      // 本页的回包到达。
      gates.get(opId)({ ok: true, value: receiptIdentity(action, payload, extra) });
      await rig.settle();
      assert.deepEqual(dones, [false], `${label}：回调恰一次、结果为否`);
      if (ledgerState === null) {
        // 无证：提示行不撤（不静默清掉），记录留在账本继续核对，不自动重发。
        const kept = look();
        assert.deepEqual(kept.rows, hint.rows, `${label}：回包无终局，提示行不撤`);
        assert.equal(kept.seq, hint.seq, `${label}：行文本没变，不重复播报`);
        assert.equal(kept.ledger, 'unconfirmed', `${label}：记录留在账本`);
        // 下一次轮询的回执重查回同样的 gone：记录进历史集，行改为「无法确认……」并带「知道了」。
        rig.remote.receipts = (submission) => afReceiptsReply(submission,
          () => ({ state: 'accepted', receipt: receiptIdentity(action, payload, extra) }));
        await rig.poll();
      }
      const text = textOf(action);
      const done = look();
      assert.deepEqual(done.rows, [[kind, text + ' · 题目', true]], `${label}：结果行落在同一格，带「知道了」`);
      assert.equal(done.announced, text, `${label}：结果行播报一次`);
      assert.equal(done.seq, hint.seq + 1, `${label}：结果行只播报一次`);
      assert.equal(done.ledger, ledgerState, `${label}：账本${ledgerState === null ? '记录进历史集' : '落 ' + ledgerState}`);
      assert.deepEqual(done.order, ['s1', 's2'], `${label}：结果行落回同一位置，组序不变`);
      assert.equal(rig.snap().opConfirmations.some((confirmation) => confirmation.opId === opId), false,
        `${label}：本次没有投递，不登记成功确认行`);
      assert.equal(rig.calls[action], 1, `${label}：不自动重发`);
      // 结果行不自动退场：确认行的 5 秒过去、再读一次，行还在、播报不重复。
      rig.advance(AF_NOTE_MS + 1);
      await rig.poll();
      const stayed = look();
      assert.deepEqual(stayed.rows, done.rows, `${label}：结果行不自动退场`);
      assert.equal(stayed.seq, done.seq, `${label}：行文本没变，不重复播报`);
      assert.deepEqual(stayed.order, ['s1', 's2'], `${label}：结果行在场期间组序不变`);
      // 「知道了」收走该行：会话没有别的行，组随之收起。
      stayed.dismiss.props.onClick();
      await rig.settle();
      assert.deepEqual(look().order, ['s2'], `${label}：「知道了」收走该行，组收起`);
    } finally {
      rig.dispose();
    }
  }
});

test('AF-52（ASK-ACTION-FEEDBACK-01）：直回执丢失、回执重查回有证终局的 gone——行是「这道题已无法在面板里处理。」并带「知道了」，不出「回答已提交。」；账本落 accepted、同题抑制解除、题级锁解除', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    const opId = rig.sent.answer[0].operationId;
    assert.equal(rig.snap().unconfirmedOps.find((record) => record.opId === opId).state, 'unconfirmed', '前置：直回执丢失，记录留在账本');
    rig.remote.receipts = (submission) => afReceiptsReply(submission,
      () => ({ state: 'accepted', receipt: receiptIdentity('answer', rig.sent.answer[0], { outcome: 'gone', final: 'answered' }) }));
    await rig.poll();
    const view = rig.view();
    assert.deepEqual(view.notes.map((note) => [note.kind, note.text, note.dismiss]),
      [['settled', AF_ZH.gone + ' ' + AF_ZH.goneHint, true]], '题仍在列：行不加题干，带「知道了」');
    assert.equal(askResultAnnouncement(rig.react, rig.product, rig.model).replace(/\u200B$/, ''), AF_ZH.gone + ' ' + AF_ZH.goneHint,
      '播报结果行');
    assert.equal(rig.snap().unconfirmedOps.find((record) => record.opId === opId).state, 'accepted', '账本落 accepted');
    assert.equal(rig.snap().suppressedKeys.size, 0, '题已落定：同题抑制解除');
    assert.equal(rig.snap().opConfirmations.some((confirmation) => confirmation.opId === opId), false, '本次没有投递：不登记成功确认行');
    const card = view.cards.get('b-shape/q1');
    assert.equal(card.submit.props['aria-disabled'], undefined, '题级锁解除');
    assert.equal(card.submit.props['data-locked'], undefined, '不是「已停止核对」的锁');
    assert.equal(rig.calls.answer, 1, '不自动重发');
  } finally {
    rig.dispose();
  }
});

// 会话在回包到达前已不可见（撤权或退役）：记录不再回在途派生，直回执只能经
// reportDetachedResult 落账。有证终局要与可见路径同一套规则——账本 accepted、不出
// 成功确认行、出「这道题已无法在面板里处理。」；原会话已打不开，行不附回复指引、不
// 带题干，落在只有组头（没有「打开会话」）的该会话组里。只有同身份且带 final 的
// gone 才算有证终局：身份不符或无证的回包不落账，行保持「无法确认……」。回执重查
// 不查无权会话（设计 4.3）。加时回执不带 outcome／final，到不了这条分支。

/** 撤权装置：本会话的题发起动作后回包被扣住，随后 s1 的题连同可见范围一起退出
 *  （面板因另一会话仍挂着）。`release(value)` 放行本笔回包。 */
async function afDetachedRig(action) {
  const other = askItemFixture('s2', 'o1');
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
  const gates = new Map();
  const dones = [];
  rig.replies[action] = (p) => new Promise((resolve) => gates.set(p.operationId, resolve));
  if (action === 'answer') rig.model.actions.answer(rig.item, [0], undefined, (ok) => dones.push(ok));
  else rig.model.actions.ignore(rig.item, (ok) => dones.push(ok));
  await rig.settle();
  const payload = rig.sent[action][0];
  rig.stateValue.items = [other];
  await rig.poll();
  return { rig, dones, payload, release: (value) => gates.get(payload.operationId)({ ok: true, value }) };
}

/** 撤权后的读数：面板的行、该会话组的形状与组头按钮、播报区。 */
function afDetachedLook(rig) {
  rig.view();
  const view = rig.view();
  const own = askGroupOf(view.tree, 's1');
  return {
    order: askNodesByClass(view.tree, 'ats-ask-group').map((node) => node.props.key),
    notes: view.notes.map((note) => [note.kind, note.text, note.dismiss]),
    ownShape: own === null ? null : askChildShape(own),
    ownHead: own === null ? null : askTextOf(own.children[0]),
    ownRows: own === null ? [] : askNodesByClass(own, 'ats-ask-note').map((node) => node.props['data-note-kind']),
    ownButtons: own === null ? [] : askNodesByClass(own.children[0], 'ats-ask-jump').concat(askNodesByClass(own.children[0], 'ats-ask-extend')),
    dismiss: own === null ? [] : askNodesByClass(own, 'ats-ask-dismiss'),
    announced: askResultAnnouncement(rig.react, rig.product, rig.model).replace(/\u200B$/, ''),
    seq: rig.snap().resultAnnounce?.seq ?? 0
  };
}

/** 账本：会话恢复可见后记录回到派生里，读它的状态与终局字段（不在场返回 null）。 */
async function afDetachedLedger(rig, opId) {
  fixtureScopes.add('s1');
  await rig.poll();
  const record = rig.snap().unconfirmedOps.find((entry) => entry.opId === opId);
  return record === undefined ? null : { state: record.state, terminal: record.terminalOutcome ?? null };
}

test('AF-53（ASK-ACTION-FEEDBACK-01）：会话在回包到达前已不可见——同身份的直回执带终局（已答、已忽略、超时、迟到送达）时出「这道题已无法在面板里处理。」并带「知道了」，替换撤权时留下的「无法确认……」行；账本终局恰为 accepted、不登记成功确认行、不附回复指引与题干、不自动退场、组头不带「打开会话」；回执身份不符或无证的 gone 不落账，行保持「无法确认……」；响应丢失时不查无权会话的回执，行同样保持「无法确认……」', async () => {
  const other = askItemFixture('s2', 'o1');
  const lead = (action) => (action === 'answer' ? AF_ZH.submitUnconfirmed : AF_ZH.skipUnconfirmed);
  for (const [label, action, final] of [['作答·已答', 'answer', 'answered'], ['不答·已忽略', 'ignore', 'ignored'],
    ['作答·超时', 'answer', 'timeout'], ['作答·迟到送达', 'answer', 'late-delivered']]) {
    const { rig, dones, payload, release } = await afDetachedRig(action);
    try {
      const revoked = afDetachedLook(rig);
      assert.deepEqual(revoked.notes, [['stopped', lead(action), true]], `${label}：撤权口径——「无法确认……」行，不附题干`);
      assert.deepEqual(revoked.order, ['s2', 's1'], `${label}：撤权后该会话的行排在只有结果行的会话组里`);
      assert.equal(revoked.ownHead, '会话 s1', `${label}：组头只有会话名`);
      // 直回执到达：题已在别处落定。
      release(receiptIdentity(action, payload, { outcome: 'gone', final }));
      await rig.settle();
      assert.deepEqual(dones, [false], `${label}：回调恰一次、结果为否`);
      const done = afDetachedLook(rig);
      assert.deepEqual(done.notes, [['gone', AF_ZH.gone, true]], `${label}：结果行只有事实句，带「知道了」`);
      assert.deepEqual(done.ownRows, ['gone'], `${label}：行落在该会话组里，替换「无法确认……」行`);
      assert.deepEqual(done.ownShape, ['ats-ask-grouphead', 'ats-ask-failed ats-ask-note'], `${label}：组里只有组头与这一行（错误色）`);
      assert.deepEqual(done.ownButtons, [], `${label}：会话不可打开——组头不带「打开会话」与「增加等待时间」`);
      assert.deepEqual(done.order, revoked.order, `${label}：组序不变`);
      assert.equal(done.announced, AF_ZH.gone, `${label}：结果行播报一次`);
      assert.equal(done.seq, revoked.seq + 1, `${label}：结果行只播报一次`);
      assert.equal(rig.snap().unconfirmedOps.length, 0, `${label}：会话不可见，记录不回在途派生`);
      assert.equal(rig.snap().suppressedKeys.size, 0, `${label}：题已落定，同题抑制解除`);
      assert.equal(rig.snap().opConfirmations.some((confirmation) => confirmation.opId === payload.operationId), false,
        `${label}：本次没有投递，不登记成功确认行`);
      assert.deepEqual(rig.snap().accessFailures.map((feedback) => [feedback.opId, feedback.settled === true]),
        [[payload.operationId, true]], `${label}：单条动作反馈带 settled 标记，替换撤权时留下的未确认反馈`);
      // 结果行不自动退场：确认行的 5 秒过去、再读一次，行还在。
      rig.advance(AF_NOTE_MS + 1);
      await rig.poll();
      assert.deepEqual(afDetachedLook(rig).notes, done.notes, `${label}：结果行不自动退场`);
      // 账本：会话恢复可见后记录回到派生里——终局恰为 accepted（不是 rejected），行不变。
      assert.deepEqual(await afDetachedLedger(rig, payload.operationId), { state: 'accepted', terminal: 'accepted' }, `${label}：账本落 accepted`);
      assert.deepEqual(afDetachedLook(rig).notes, done.notes, `${label}：会话恢复可见，结果行不变`);
      // 「知道了」收走该行：会话没有别的行，组随之收起。
      done.dismiss[0].props.onClick();
      await rig.settle();
      const closed = afDetachedLook(rig);
      assert.deepEqual(closed.notes, [], `${label}：「知道了」收走该行`);
      assert.deepEqual(closed.order, ['s2'], `${label}：组收起`);
    } finally {
      rig.dispose();
    }
  }
  // 守卫：回执身份不符、无证的 gone 都不算有证终局——不落账、不出事实行、不播报。
  for (const [label, forge] of [
    ['回执身份不符（操作编号不是本笔）', (identity) => ({ ...identity, operationId: identity.operationId + '-other' })],
    ['无证的 gone（没有 final）', ({ final: _final, ...plain }) => plain]
  ]) {
    const { rig, dones, payload, release } = await afDetachedRig('answer');
    try {
      const revoked = afDetachedLook(rig);
      release(forge(receiptIdentity('answer', payload, { outcome: 'gone', final: 'answered' })));
      await rig.settle();
      assert.deepEqual(dones, [false], `${label}：回调恰一次、结果为否`);
      const after = afDetachedLook(rig);
      assert.deepEqual(after.notes, [['stopped', AF_ZH.submitUnconfirmed, true]], `${label}：不落账，行保持「无法确认……」`);
      assert.equal(after.seq, revoked.seq, `${label}：没有新行，不播报`);
      assert.deepEqual(rig.snap().accessFailures.map((feedback) => [feedback.opId, feedback.settled === true, feedback.unconfirmed === true]),
        [[payload.operationId, false, true]], `${label}：反馈仍是未确认，不带 settled`);
      assert.equal(rig.snap().opConfirmations.some((confirmation) => confirmation.opId === payload.operationId), false, `${label}：不登记成功确认行`);
      assert.deepEqual(await afDetachedLedger(rig, payload.operationId), { state: 'unconfirmed', terminal: null }, `${label}：账本不落终局`);
    } finally {
      rig.dispose();
    }
  }
  // 响应丢失后撤权：回执重查不查无权会话（设计 4.3）——别的会话有在途操作、重查
  // 照常进行时也不带上它；行保持「无法确认……」。
  const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
  try {
    // 本会话的题：回执丢失；另一会话的题：回包一直不到（在途）。
    rig.replies.answer = (p) => (p.questionId === 'q1' ? Promise.reject(new Error('response lost')) : new Promise(() => {}));
    const asked = [];
    rig.remote.receipts = (submission) => {
      asked.push({ sessionId: submission.sessionId, operationIds: submission.operationIds });
      return Promise.resolve({ ok: true, value: { action: 'receipts', sessionId: submission.sessionId, generation: submission.generation, receipts: {} } });
    };
    await rig.act('answer');
    const payload = rig.sent.answer[0];
    rig.model.actions.answer(other, [0], undefined, () => {});
    await rig.settle();
    const otherOpId = rig.sent.answer[1].operationId;
    assert.equal(asked.length > 0 && asked.every((entry) => entry.sessionId === 's1'), true, '前置：会话可见时，未确认出口的重查先查本会话');
    rig.stateValue.items = [other];
    await rig.poll();
    const before = asked.length;
    await rig.poll();
    await rig.poll();
    assert.equal(asked.slice(before).length > 0, true, '前置：另一会话的在途操作照常被重查');
    assert.deepEqual(asked.slice(before).map((entry) => [entry.sessionId, entry.operationIds]), [['s2', [otherOpId]], ['s2', [otherOpId]]],
      '不对已知无权的会话发回执重查——别的会话的重查照常进行');
    assert.deepEqual(rig.view().notes.map((note) => [note.kind, note.text, note.dismiss]),
      [['stopped', AF_ZH.submitUnconfirmed, true]], '行保持撤权口径的「无法确认……」');
  } finally {
    rig.dispose();
  }
});

// ── ASK-ACTION-FEEDBACK-01 三种结果与 ASK-LATE-DELIVERY-RECEIPT-01 回执重查 ──
// 明确未送达：题目仍在列表时才说「可以在面板中重试」；题已离场（出列或清扫）
// 换「……未送达，无法在面板里重试。」；原会话可打开才附回复／说明指引。
test('AF-54（ASK-ACTION-FEEDBACK-01）：明确未送达三种去向——题仍在列：未送达＋可重试＋原会话指引；题已离场：未送达、无法重试、不说可重试；会话不可打开：只有事实句。已在别处处理与无法确认各自一句、不混用', async () => {
  const other = askItemFixture('s2', 'o1');
  const AF = { ...AF_ZH,
    undeliveredSkip: '「不答」未送达。', retryInPanel: '可以在面板中重试。',
    replyOriginal: '也可以在原会话直接回复。', stateNoAnswerOriginal: '也可以在原会话说明不作答。' };
  for (const [label, action, kind, lead, hint] of [
    ['作答', 'answer', 'lost', AF.undeliveredPanel, AF.replyOriginal],
    ['不答', 'ignore', 'failed', AF.undeliveredSkip, AF.stateNoAnswerOriginal]
  ]) {
    const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
    try {
      rig.replies[action] = (p) => ({ ok: true, value: receiptIdentity(action, p, { outcome: 'failed' }) });
      await rig.act(action);
      // 题仍在列表（服务端把题回滚为 open，下一次读取仍在）：未送达＋可重试＋原会话指引。
      const inList = rig.view();
      const row = inList.cards.get('b-shape/q1').notes[0];
      assert.equal(row.kind, kind, `${label}：行类别`);
      assert.equal(row.text, `${lead} ${AF.retryInPanel} ${hint}`, `${label}：题仍在列——未送达＋可重试＋原会话指引`);
      assert.equal(row.text.includes('无法在面板里重试'), false, `${label}：题可重试时不说无法重试`);
      // 题已离场（被清扫或会话别处结清后出列）：会话仍可见——作答的 lost 名单行
      // 由服务端 lost 名单保持；不答的 failed 反馈行由 scopes 保持会话。行留在原
      // 会话组，不再说可重试。
      rig.stateValue.items = [other];
      if (action === 'answer') {
        rig.stateValue.lost = [{ batchId: 'b-shape', questionId: 'q1', question: '题目 q1', sessionId: 's1' }];
      } else {
        // 显式 scopes 时适配层不再补 sessionLookup——一并给出，保持可写判定成立。
        rig.stateValue.scopes = [{ sessionId: 's1', sessionGeneration: 'fixture' }, { sessionId: 's2', sessionGeneration: 'fixture' }];
        rig.stateValue.capabilities = { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL };
      }
      await rig.poll();
      const ownRow = () => {
        const view = rig.view();
        // 作答的 lost 名单行带会话身份、落在原会话组；不答的 failed 反馈行不带
        // 会话身份（作答／不答族顶部行不按会话落组的既有口径）、排在面板末尾。
        const notes = action === 'answer'
          ? (() => { const own = askGroupOf(view.tree, 's1');
            return own === null ? [] : askNodesByClass(own, 'ats-ask-note')
              .map((node) => view.notes.find((entry) => entry.id === node.props.id)); })()
          : view.notes;
        return notes.find((note) => note.kind === kind);
      };
      const goneRow = ownRow();
      assert.ok(goneRow !== undefined, `${label}：题离场后行仍在所属会话组`);
      assert.equal(goneRow.text.includes(AF.retryInPanel), false, `${label}：题已离场——不出「可以在面板中重试」（修前红）`);
      assert.equal(goneRow.text.startsWith(lead.replace(/。$/, '') + '，无法在面板里重试。'), true,
        `${label}：改说「未送达，无法在面板里重试」`);
      assert.equal(goneRow.text.includes(hint), true, `${label}：原会话仍可打开——附回复／说明指引`);
      // 会话不可打开（撤权：state() 的 scopes 只含他会话）。不答的 failed 行是动作
      // 反馈行——撤权后去身份保留，只留事实句；作答的 lost 是名单行——随会话一并
      // 撤下（既有口径），两种都不再说可重试、不附原会话指引。
      rig.stateValue = { ...rig.stateValue, lost: [], scopes: [{ sessionId: 's2', sessionGeneration: 'fixture' }],
        capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL } };
      await rig.poll();
      const closedRow = ownRow();
      if (action === 'ignore') {
        assert.ok(closedRow !== undefined, `${label}：撤权后反馈行仍可达`);
        assert.equal(closedRow.text.includes(hint), false, `${label}：会话不可打开——不附原会话指引`);
        assert.equal(closedRow.text.includes(AF.retryInPanel), false, `${label}：仍不说可重试`);
        assert.equal(closedRow.text, AF.undeliveredSkipFinal, `${label}：只留「未送达，无法在面板里重试」`);
      } else {
        assert.equal(closedRow, undefined, `${label}：名单行随会话撤下`);
      }
    } finally {
      rig.dispose();
    }
  }
  // 对照：已在别处处理（settled）与无法确认（stopped）各有自己的句子，不混进未送达句。
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    const payload = rig.sent.answer[0];
    rig.remote.receipts = (submission) => afReceiptsReply(submission,
      () => ({ state: 'accepted', receipt: receiptIdentity('answer', payload, { outcome: 'gone', final: 'answered' }) }));
    await rig.poll();
    const settledRow = rig.view().notes[0];
    assert.equal(settledRow.kind, 'settled', '已在别处处理：行类别 settled');
    assert.equal(settledRow.text, AF_ZH.gone + ' ' + AF_ZH.goneHint, '已在别处处理：事实句＋原会话回复指引');
    for (const word of ['未送达', '重试', '无法确认']) {
      assert.equal(settledRow.text.includes(word), false, `已在别处处理：不含「${word}」`);
    }
  } finally {
    rig.dispose();
  }
});

test('AF-55（ASK-LATE-DELIVERY-RECEIPT-01）：直回执丢失后回执重查读到 failed 终局——按已知失败落账、出未送达行并解除同题抑制（题可安全重试）；身份不符或 outcome 非 failed 的回执不落账', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.answer = () => Promise.reject(new Error('response lost'));
    await rig.act('answer');
    const payload = rig.sent.answer[0];
    const opId = payload.operationId;
    assert.equal(rig.snap().unconfirmedOps.find((record) => record.opId === opId).state, 'unconfirmed', '前置：直回执丢失，记录留在账本');
    assert.equal(rig.snap().lostAnswers.length, 0, '前置：未确认不记未送达');
    rig.remote.receipts = (submission) => afReceiptsReply(submission,
      () => ({ state: 'failed', receipt: receiptIdentity('answer', payload, { outcome: 'failed' }) }));
    await rig.poll();
    const view = rig.view();
    assert.equal(rig.snap().unconfirmedOps.find((record) => record.opId === opId).state, 'failed',
      '账本落 failed 终局（修前红：回执重查不认 failed 档，记录永远 unconfirmed）');
    assert.equal(rig.snap().lostAnswers.length, 1, '记未送达名单行');
    assert.equal(rig.snap().suppressedKeys.size, 0, '已知失败：同题抑制解除——题可安全重试');
    const row = view.cards.get('b-shape/q1').notes[0];
    assert.equal(row.kind, 'lost', '行类别 lost');
    assert.equal(row.text, `${AF_ZH.undeliveredPanel} ${AF_ZH.retryInPanel} 也可以在原会话直接回复。`, '行＝未送达＋可重试＋原会话指引');
    const card = view.cards.get('b-shape/q1');
    assert.equal(card.submit.props['aria-disabled'], undefined, '题级锁解除');
    assert.equal(rig.calls.answer, 1, '不自动重发');
    // 再查一次：终局单调，不重复记名单。
    await rig.poll();
    assert.equal(rig.snap().lostAnswers.length, 1, '终局单调：不重复记名单');
  } finally {
    rig.dispose();
  }
  // 守卫：身份不符、outcome 非 failed、缺 receipt 都不落账。
  for (const [label, forge] of [
    ['回执身份不符（操作编号不是本笔）', (identity) => ({ ...identity, operationId: identity.operationId + '-other' })],
    ['state 标 failed 但 outcome 是 delivered', (identity) => ({ ...identity, outcome: 'delivered' })],
    ['缺 receipt', () => undefined]
  ]) {
    const rig = await mountFeedbackRig();
    try {
      rig.replies.answer = () => Promise.reject(new Error('response lost'));
      await rig.act('answer');
      const payload = rig.sent.answer[0];
      rig.remote.receipts = (submission) => afReceiptsReply(submission,
        () => ({ state: 'failed', receipt: forge(receiptIdentity('answer', payload, { outcome: 'failed' })) }));
      await rig.poll();
      assert.equal(rig.snap().unconfirmedOps.find((record) => record.opId === payload.operationId)?.state, 'unconfirmed',
        `${label}：不落账`);
      assert.equal(rig.snap().lostAnswers.length, 0, `${label}：不记未送达`);
    } finally {
      rig.dispose();
    }
  }
});

test('AF-56（ASK-EXTEND-TARGET-TIME-021）：加时请求带点击时刻的 askExtendMs——默认 60000；设置改了，下一次点击带新值；点击后改设置不影响已发出的请求；用户层优先于解析值；异形值带默认', async () => {
  const rig = await mountFeedbackRig();
  try {
    rig.replies.extend = (p) => ({ ok: true, value: { action: 'extend', generation: p.generation, operationId: p.operationId,
      sessionId: p.sessionId, extended: 1 } });
    const extendOnce = async () => {
      await rig.act('extend');
      return rig.sent.extend.at(-1);
    };
    // ① 没有设置：带字段默认值。
    let sent = await extendOnce();
    assert.equal(sent.extendMs, 60000, '未设置时带默认 60000（修前红：字段缺席）');
    // ② 解析值层设置 45000：下一次点击带 45000。
    rig.setSettings('value', { askTakeover: true, askExtendMs: 45000 });
    sent = await extendOnce();
    assert.equal(sent.extendMs, 45000, '解析值层的设置随请求带上');
    // ③ 点击后（请求已发出、回执未处理）立刻改设置：已发出的载荷不变；再点一次才用新值。
    const okReply = (p) => ({ ok: true, value: { action: 'extend', generation: p.generation, operationId: p.operationId,
      sessionId: p.sessionId, extended: 1 } });
    rig.remote.extend = (p) => {
      rig.calls.extend += 1;
      rig.sent.extend.push(p);
      rig.setSettings('value', { askTakeover: true, askExtendMs: 8000 });
      return Promise.resolve(okReply(p));
    };
    await rig.act('extend');
    const inFlight = rig.sent.extend.at(-1);
    assert.equal(inFlight.extendMs, 45000, '点击后改设置不回写已发出的请求');
    sent = await extendOnce();
    assert.equal(sent.extendMs, 8000, '新设置在下一次点击生效');
    // ④ 用户层优先于解析值层；异形（小数、越界、字符串）带默认。
    rig.setSettings('user', { askExtendMs: 12000 });
    sent = await extendOnce();
    assert.equal(sent.extendMs, 12000, '用户层优先');
    for (const [label, bad] of [['小数', 1.5], ['越界', 2147483648], ['字符串', '9000'], ['零', 0]]) {
      rig.setSettings('user', { askExtendMs: bad });
      sent = await extendOnce();
      assert.equal(sent.extendMs, 60000, `${label}：带默认 60000`);
    }
    // ⑤ 其余载荷不变：批次快照、点击时刻、世代、协议照旧。
    assert.deepEqual(sent.targetBatchIds, ['b-shape'], '批次快照照旧带上');
    assert.ok(Number.isSafeInteger(sent.clickedAt) && sent.clickedAt > 0, '点击时刻照旧带上');
    assert.equal(sent.protocol, ASK_SESSION_PROTOCOL, '协议照旧');
    assert.equal(sent.generation, 7, '世代照旧');
  } finally {
    rig.dispose();
  }
});

test('AF-57（ASK-EXTEND-FEEDBACK-FLASH-021）：加时异常路径就地一致——明确拒绝行两句落组头格、零批与题刚过期不出错误句也不出成功句、另一会话的组头与按钮不受影响、成功路径全程零行', async () => {
  const other = askItemFixture('s2', 'o1');
  const NO_WAITING = '本会话没有还在等待回答的问题。';
  const otherLook = (view) => {
    const group = askGroupOf(view.tree, 's2');
    return { group, slot: group === null ? null : askSlotOf(group) };
  };
  // ① 明确拒绝：行两句落在本会话组头格；另一会话无行。
  {
    const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
    try {
      rig.replies.extend = (p) => ({ ok: false, error: { code: 'async-tools/operation-capacity',
        message: '[async-tools] operation ledger for this session is at capacity; nothing was executed for extend',
        details: { action: 'extend', generation: p.generation, operationId: p.operationId, sessionId: p.sessionId, scope: 'session' } } });
      await rig.act('extend');
      const view = rig.view();
      const group = askGroupOf(view.tree, 's1');
      assert.deepEqual(askSlotOf(group).rowsOf(), [['extendDenied', AF_ZH.extendDenied + ' ' + AF_ZH.extendDeniedHint]],
        '明确拒绝：两句落在本会话组头格');
      assert.equal(view.notes.length, 1, '面板只有这一行——不另出作答族或成功句');
      const that = otherLook(view);
      assert.equal(that.slot === null ? 0 : that.slot.rows.length, 0, '另一会话的组头格无行');
      assert.equal(view.text.includes(AF_ZH.submitted), false, '不出现成功确认句');
    } finally {
      rig.dispose();
    }
  }
  // ② 零批（会话可见但点击时没有在窗批）与 ③ 题刚过期（点击时快照带批、抵达前已到期）：
  // extended:0 → 恰一行中性「本会话没有还在等待回答的问题。」（需求 5.7.7 的事实句，不是
  // 错误句也不是成功句）；落在本会话组头格；另一会话照旧。
  for (const [label, prepare] of [
    ['零批', (r) => {
      r.stateValue.items = [other];
      r.stateValue.scopes = [{ sessionId: 's1', sessionGeneration: 'fixture' }, { sessionId: 's2', sessionGeneration: 'fixture' }];
      r.stateValue.capabilities = { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL };
    }],
    ['题刚过期', (r) => { r.stateValue.items = [r.item, other]; }]
  ]) {
    const rig = await mountFeedbackRig(prepare);
    try {
      rig.replies.extend = (p) => ({ ok: true, value: receiptIdentity('extend', p, { extended: 0 }) });
      await rig.act('extend');
      assert.equal(rig.calls.extend, 1, `${label}：请求已发出`);
      // 成功后立即轮询：题刚过期那一份此时出列（到期是服务端事实，不是报错）。
      if (label === '题刚过期') { rig.stateValue.items = [other]; }
      await rig.poll();
      const view = rig.view();
      const rows = view.notes.map((note) => [note.kind, note.text, note.toneAttr]);
      assert.deepEqual(rows.filter(([kind]) => kind !== 'extendNoWaiting'), [], `${label}：除无在窗题事实句外零行——不出错误句、不出成功句`);
      const noWaiting = rows.filter(([kind]) => kind === 'extendNoWaiting');
      assert.deepEqual(noWaiting, [['extendNoWaiting', NO_WAITING, 'neutral']],
        `${label}：事实句中性色、不附重试（确认 extended:0 ⇒ 恰一行，不允许零行）`);
      assert.equal(view.text.includes(AF_ZH.extendDenied), false, `${label}：不出加时拒绝句`);
      assert.equal(view.text.includes(AF_ZH.submitted), false, `${label}：不出成功确认句`);
      const that = otherLook(view);
      assert.equal(that.slot === null ? 0 : that.slot.rows.length, 0, `${label}：另一会话的组头格无行`);
      assert.equal(rig.snap().callFailed, null, `${label}：无残留旗标`);
    } finally {
      rig.dispose();
    }
  }
  // ④ 成功路径（有在窗批、extended:1）：全程零行，另一会话的加时按钮照旧可用。
  {
    const rig = await mountFeedbackRig((r) => { r.stateValue.items = [r.item, other]; });
    try {
      rig.replies.extend = (p) => ({ ok: true, value: receiptIdentity('extend', p, { extended: 1 }) });
      await rig.act('extend');
      const view = rig.view();
      assert.equal(view.notes.length, 0, '成功：零行');
      assert.equal(rig.snap().callFailed, null, '成功：无旗标');
      assert.equal(view.extends.get('s2').props['aria-disabled'], undefined, '另一会话的加时按钮照旧可用');
      assert.equal(view.extends.get('s1').props['aria-disabled'], undefined, '本会话加时按钮已解锁');
    } finally {
      rig.dispose();
    }
  }
});

// ── ASK-FEEDBACK-ACCESS-01 ──
test('AF-58（ASK-FEEDBACK-ACCESS-01）：样式——错误文字两档主题按令牌混色补足 4.5:1（深色混白、浅色混黑）、等待图标右缘与文字起点间距 ≥ 8 px、data-locked=waiting 有禁用外观且不改尺寸', async () => {
  const product = await loadClientProduct(makeMiniReact(), { setInterval: () => 0, clearInterval() {} });
  const css = product.ASK_CSS;
  // ① 错误文字：浅色档混黑、深色档混白，颜色仍取主题令牌（不写死十六进制）。
  const errorRule = css.match(/\.ats-ask-failed,\.ats-ask-expired,\.ats-ask-reason\{color:color-mix\(in srgb, var\(--dsw-alias-state-error-primary\) (\d+)%, black\)\}/);
  assert.ok(errorRule !== null, '浅色档：错误文字按令牌混黑（修前红：裸令牌 4.31–4.50 临界）');
  assert.ok(Number(errorRule[1]) <= 92, '浅色档混黑不少于 8%（#ec1313 在 #fafafa 上实算 4.98:1）');
  const darkRule = css.match(/body\[data-ds-dark-theme\] \.ats-ask-failed,body\[data-ds-dark-theme\] \.ats-ask-expired,body\[data-ds-dark-theme\] \.ats-ask-reason\{color:color-mix\(in srgb, var\(--dsw-alias-state-error-primary\) (\d+)%, white\)\}/);
  assert.ok(darkRule !== null, '深色档：错误文字按令牌混白（修前红：#f25a5a 在 layer-3 #353638 上 3.68:1）');
  assert.ok(Number(darkRule[1]) <= 70, '深色档混白不少于 30%（实算 5.21:1）');
  assert.equal(/#[0-9a-fA-F]{3,6}\b/.test(errorRule[0]) || /#[0-9a-fA-F]{3,6}\b/.test(darkRule[0]), false, '不写死颜色');
  assert.match(css, /\.ats-ask-failed\{[^}]*font-size:12px/, '错误行仍是 12 px（只改颜色）');
  // 对比度实算锚：出厂令牌值代入混色比例，两档在面板浮层底上 ≥ 4.5:1。
  const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const mix = (a, b, t) => '#'+[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) + (parseInt(b.slice(i, i + 2), 16) - parseInt(a.slice(i, i + 2), 16)) * t).toString(16).padStart(2, '0')).join('');
  const ratio = (fg, bg) => { const x = lum(fg), y = lum(bg); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const lightFg = mix('#ec1313', '#000000', 1 - Number(errorRule[1]) / 100);
  for (const bg of ['#ffffff', '#fafafa']) {
    assert.ok(ratio(lightFg, bg) >= 4.5, `浅色档 red-600 混黑 ${100 - Number(errorRule[1])}% 在 ${bg} 上 ≥ 4.5:1（实算 ${ratio(lightFg, bg).toFixed(2)}）`);
  }
  const darkFg = mix('#f25a5a', '#ffffff', 1 - Number(darkRule[1]) / 100);
  for (const [label, bg] of [['layer-3', '#353638'], ['layer-2', '#2c2c2e']]) {
    assert.ok(ratio(darkFg, bg) >= 4.5, `深色档 red-400 混白 ${100 - Number(darkRule[1])}% 在 ${label} 上 ≥ 4.5:1（实算 ${ratio(darkFg, bg).toFixed(2)}）`);
  }
  // ② 等待图标与文字间距：图标右缘 = left + width，文字起点 = padding-left；差 ≥ 8 px。
  const wait = css.match(/\.ats-ask-wait\{position:absolute;left:(\d+)px;top:50%;width:(\d+)px;height:(\d+)px;/);
  assert.ok(wait !== null, '等待图标规则在场');
  const iconRight = Number(wait[1]) + Number(wait[2]);
  for (const button of ['.ats-ask-submit', '.ats-ask-skip']) {
    const rule = css.split(button + '{')[1].split('}')[0];
    const padding = rule.match(/padding:(\d+)px (\d+)px(?: (\d+)px (\d+)px)?;/);
    assert.ok(padding !== null, `${button} 的 padding 可解析`);
    const textStart = padding[4] !== undefined ? Number(padding[4]) : Number(padding[2]);
    assert.ok(textStart - iconRight >= 8, `${button}：图标右缘 ${iconRight}px 与文字起点 ${textStart}px 间距 ≥ 8px（修前红：1px）`);
    assert.match(rule, /min-height:44px/, `${button}：高度不变`);
  }
  // ③ 互斥锁等待阶段的外观：data-locked=waiting 与 stopped 同款——只改不透明度与光标。
  assert.match(css, /\.ats-ask-submit\[data-locked='waiting'\],\.ats-ask-skip\[data-locked='waiting'\]\{opacity:\.5;cursor:not-allowed\}/,
    '等待阶段被锁按钮有禁用外观');
  // @media 块数不变（two-planes 另有逐字钉死）。
  assert.equal((css.match(/@media/g) ?? []).length, 2, '仍恰两个 @media 块');
});

test('AF-59（ASK-FEEDBACK-ACCESS-01）：互斥锁外观按阶段——静默阶段两按钮都不发 data-locked；等待阶段被锁的另一个按钮带 data-locked=waiting、带图标的按钮不带；「知道了」收起前先把焦点移到面板内行外的下一个可聚焦控件', async () => {
  // ① 阶段与外观。
  {
    const rig = await mountFeedbackRig();
    try {
      rig.replies.answer = () => new Promise(() => {});
      await rig.act('answer');
      const quiet = rig.view().cards.get('b-shape/q1');
      assert.equal(quiet.submit.props['data-locked'], undefined, '静默阶段：提交按钮不发');
      assert.equal(quiet.skip.props['data-locked'], undefined, '静默阶段：不答按钮不发（避免闪现）');
      rig.backdate(AF_ICON_MS);
      const waiting = rig.view().cards.get('b-shape/q1');
      assert.equal(waiting.submit.props['data-waiting'], 'true', '等待阶段：提交带图标');
      assert.equal(waiting.submit.props['data-locked'], undefined, '带图标的按钮是进行中，不着禁用色');
      assert.equal(waiting.skip.props['data-locked'], 'waiting', '被锁的不答按钮可辨认地禁用（修前红：undefined）');
      assert.equal(waiting.skip.props['data-waiting'], undefined, '不答按钮没有等待图标');
      assert.equal(waiting.skip.props['aria-disabled'], 'true', '不答按钮仍带 aria-disabled');
    } finally {
      rig.dispose();
    }
  }
  {
    const rig = await mountFeedbackRig();
    try {
      rig.replies.ignore = () => new Promise(() => {});
      await rig.act('ignore');
      rig.backdate(AF_ICON_MS);
      const waiting = rig.view().cards.get('b-shape/q1');
      assert.equal(waiting.skip.props['data-locked'], undefined, '不答带图标：不着禁用色');
      assert.equal(waiting.submit.props['data-locked'], 'waiting', '提交被锁：可辨认地禁用');
    } finally {
      rig.dispose();
    }
  }
  // ② 焦点回归：真实渲染取「知道了」的 onClick，事件对象带最小 DOM 替身——面板内
  // [提交, 不答, 行(知道了), 锁定按钮, 下一题提交]。
  {
    const rig = await mountFeedbackRig();
    try {
      rig.replies.answer = (p) => ({ ok: true, value: receiptIdentity('answer', p, { outcome: 'failed' }) });
      await rig.act('answer');
      const view = rig.view();
      const dismissNode = askNodesByClass(askCardTreeOf(rig.react, view.tree, 'q1'), 'ats-ask-dismiss')[0];
      assert.ok(dismissNode !== undefined, '前置：未送达行带「知道了」');
      const onClick = dismissNode.props.onClick;
      const order = [];
      const mk = (name, extra = {}) => ({
        name, ...extra,
        getAttribute(attr) { return this.attrs?.[attr] ?? null; },
        focus() { order.push('focus:' + this.name); },
        compareDocumentPosition(other) { return panel.nodes.indexOf(other) > panel.nodes.indexOf(this) ? 4 : 2; }
      });
      const panel = { nodes: [] };
      const row = { contains: (n) => n === dismissBtn, compareDocumentPosition: (other) => (panel.nodes.indexOf(other) > 2 ? 4 : 2) };
      const submit = mk('submit', { closest: () => null });
      const skip = mk('skip', { closest: () => null });
      const dismissBtn = mk('dismiss', { closest: (sel) => (sel.includes('panel') ? panel : sel.includes('note') ? row : null) });
      const lockedBtn = mk('locked', { attrs: { 'aria-disabled': 'true' }, closest: () => null });
      const nextSubmit = mk('next-submit', { closest: () => null });
      panel.nodes = [submit, skip, dismissBtn, lockedBtn, nextSubmit];
      panel.querySelectorAll = () => panel.nodes;
      assert.equal(rig.snap().lostAnswers.length, 1, '前置：未送达名单有一行');
      onClick({ currentTarget: dismissBtn });
      assert.deepEqual(order, ['focus:next-submit'], '先聚焦行后下一个可聚焦控件（跳过 aria-disabled 的）');
      assert.equal(rig.snap().lostAnswers.length, 0, '收起已执行——焦点转移不吞掉收起');
      // 行后没有可聚焦件时取行前最近的一个。
      order.length = 0;
      panel.nodes = [submit, skip, dismissBtn];
      onClick({ currentTarget: dismissBtn });
      assert.deepEqual(order, ['focus:skip'], '行后没有 → 行前最近的可聚焦控件');
      // 没有事件对象（替身直接调用）：不抛错、照常收起。
      order.length = 0;
      onClick();
      assert.deepEqual(order, [], '无 DOM：只收起、不聚焦');
      assert.equal(rig.snap().lostAnswers.length, 0, '收起幂等');
    } finally {
      rig.dispose();
    }
  }
});
