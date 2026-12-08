/**
 * 目标继续 async_goal（需求 §3.5/§8.5，设计 §3.7/§8.3）。
 *
 * ## 判据 → 各挡什么（受控面；实机面见文件尾「未覆盖」）
 *
 * | 判据 | 挡的缺陷形态 |
 * |---|---|
 * | G1 词典逐字锁（19×2，设计 §8.3 语义锁定） | 改一字、漏一键、多一键 ⇒ 模型文案与拒绝原因失真 |
 * | G2 客户端键与需求原文互锚（label/两段说明/已知限制/group/authUnknown 逐字＋结构） | 设置页文案漂移或组结构缺失 ⇒ 授权入口不可用 |
 * | G3 配置面（默认关、键序、两段式降级、布尔归一） | 开关进不了 schema 或降级链断 ⇒ 授权事实不可靠 |
 * | G-SUPPLY-ON 开启＋合资格即登记、`when` 可见并注入指引；关闭后新步骤不可见、不注入 | 供给位或旧拒绝路径造成假绿；关闭后仍可见 |
 * | G-PERMIT-1/2/3 默认关／未知／在途候选不授予；关闭后新步骤 `when` 否；重开不补发旧请求 | 未知或关闭时授予许可 ⇒ 违反逐请求许可 |
 * | G-PERMIT-5 关闭前已获许可的旧 `toolSet` 仍写一次；关闭后新组稿零写 | 写时刻复读拒绝在途请求，或关闭后沿用旧许可 |
 * | G-PERMIT-6 无绑定的旧集合复用执行入口 → 零写；重开不向旧集合补发 | 旧工具清单复用取得许可 |
 * | G5 资格链（锚身份/Entry 收集/fiber 活性/组合键/服务/执行器/原生可见/顶层） | 证据链放水 ⇒ 未证实组合获得写入 |
 * | G-STATE `paused` 放行；`active`（两态）、`blocked`、`complete`、轮次用尽拒绝；迟到步骤用 `lastStepBoundary` 拒；`exec.signal` 不同仍放行 | 目标判定差一或比较派发信号 ⇒ 错误拒绝/放行 |
 * | G-STEP 步骤结束后、下一 `step/start` 前的迟到调用 → 拒绝、零写 | 步骤已结束的迟到调用绕过边界 |
 * | G-DEF-3 disposer 可用：关闭即撤下，零定义、零指引、零许可 | 关闭后定义残留 |
 * | G-DEF-4a `when` 有效＋无 disposer：正常路径，关闭后 `when` 为否、定义不在清单、说明为正常文案 | 误入不可用形态 |
 * | G-DEF-4b `when` 不生效＋无 disposer：仅顶层合资格 native 登记共享不可用定义；说明不可用；广播保持；宿主忽略 when 返回值也无准入/绑定/指引/写入；恢复后正常 | 不可用定义暴露给 PTC/子代理或仍可写入 |
 * | G-REG 行晚于 Agent 装载：attach 补扫登记；子代理／非根名册不登记；重复扫描幂等；换对象先撤旧 | 晚装载永不登记或重名失败 |
 * | G-PERMIT-7 在途候选存在 → 新请求无工具、无指引、零许可；提交生效后按新值 | 在途翻转期间按旧活值授予 |
 * | G-RECONCILE 文档已写、reconcile 未到 → 无工具、无许可；reconcile 后清链 | 跨进程写盘窗口按旧值放行 |
 * | G22 写入结果分类（写前自有码确定拒绝；宿主抛错/坏回执/组装失败一律未确认＋不重试） | 宿主已提交的写入被报成确定拒绝、坏回执外流 |
 * | G8 写前自检次序（PTC 嵌套/许可/身份/回合边界） | 自检缺项 ⇒ 传输层或陈旧调用绕过 |
 * | G9 组稿 waterfall（绑定＋指引段；失效安全） | 组稿与执行两套逻辑 ⇒ 指引在无许可处在场 |
 * | G24 参数违例文案两语；G25 定义文本语言；G10 注册生命周期；G23 测试隔离 | 文案/语言/隔离回归 |
 *
 * 实机项（8.5 的真实请求、目标栏、各宿主、PTC 实际派发、终端共存、
 * 跨进程 reconcile、真实续轮）不在本文件；受控替身不冒充实机证据。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync as writeFile } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';
import { fakeCtx } from './_helpers.mjs';
import { listenerCount, notifySettingsChanged, onSettingsChanged } from '../lib/refresh-bus.js';
import {
  GOAL_FIELD_KEYS, SETTING_FIELD_KEYS, Config, resolveConfig, resolveSettingsValue,
  captureConfigValidationState, restoreConfigValidationState,
  isConfigValidationArmed, setConfigValidationArmed, setConfigValidationDegraded
} from '../lib/config.js';
import {
  attachSnapshotSource, clearDegraded, clearPendingAgentManageGoal, clearSnapshot, seedDegraded,
  seedSnapshot, captureSettingsSharedState, restoreSettingsSharedState, readDegraded, readSnapshot,
  registerLiveConfigSource, readPendingAgentManageGoal, agePendingAgentManageGoalForTests,
  readLiveSettings
} from '../lib/settings.js';
import { TEXT, t } from '../lib/text.js';

// lib/goal.js 顶层静态 import 宿主链包（dsh-tools/dsh-typert-protocol）：离线
// 形态经守卫装载，缺席时宿主面用例自跳过（词典/客户端/配置面不涉宿主锚，
// 照常真跑）。
const goalModule = await loadOfflineSafe('../lib/goal.js');
const hostTest = await hostTestFor('../lib/goal.js');
const { GOAL_TOOL_NAME, GoalStateService, createGoalEngine, strictArgsProblem } = goalModule ?? {};

const ROOT = resolve(import.meta.dirname, '..');

// ─── G1 词典逐字锁（设计 §8.3 语义锁定；改动任一侧都红）─────────────────
const DESIGN_GOAL_KEYS = [
  ['goal.tool.description',
    '继续本会话当前已暂停的目标；状态、ID 与修订先用宿主 get_goal 读取，成功仅以宿主确认的写入为准。',
    'Resume this session\'s current paused goal; read the state, id, and revision with the host\'s get_goal first, and treat only a host-confirmed write as success.'],
  ['goal.tool.expected',
    '目标期待值 {id,revision}，按最近一次 get_goal 读取结果填写。',
    'The expected goal ref {id,revision} as read from the most recent get_goal.'],
  ['goal.tool.unavailable',
    '目标继续已关闭；本定义仅为宿主无法撤下时保留的占位，不提供继续操作。',
    'Goal continuation is off. This definition is kept only because the host cannot remove it; no resume is provided.'],
  ['goal.guidance.scope',
    '本会话开启目标继续后，可在原会话当前的活动回合内继续已暂停的目标，包括定时提醒或后台结果开启的回合；消息来源保持真实。',
    'With goal continuation enabled for this session, resume the current paused goal in the original session\'s current active turn, including a turn opened by a scheduled reminder or a background result; keep message sources truthful.'],
  ['goal.guidance.conditions',
    '只有当前状态为已暂停的目标可以继续，不分暂停来源与原因；继续时保留同一目标与已用轮次。仍为活动状态、已受阻、已完成或轮次已用尽的目标不能继续。写入未确认时不自动重试，也不改调原生工具。',
    'Only a goal whose current phase is paused can be resumed, regardless of who paused it or why; the same goal and its used rounds are kept. A goal that is still active, blocked, completed, or out of rounds cannot be resumed. Never auto-retry an unconfirmed write or fall back to native tools.'],
  ['goal.error.authorizationUnknown',
    '无法确认目标继续授权当前有效；本次不执行继续。',
    'Goal-continuation authorization cannot be confirmed as currently valid; no resume is performed.'],
  ['goal.error.disabled',
    '目标继续开关当前为关闭；不提供继续操作。',
    'Goal continuation is currently disabled; no resume is provided.'],
  ['goal.error.ineligible',
    '无法继续目标：本会话未证实具备宿主目标功能资格，或本次调用不是直接工具调用；不提供继续操作。',
    'The goal cannot be resumed: this session has no confirmed host goal capability, or this call is not a direct tool invocation; no resume is performed.'],
  ['goal.error.stale',
    '目标期待值已过期（目标或修订已变化）；重新读取后再试，不自动换用新修订。',
    'The expected goal ref is stale (goal or revision changed); read again and retry without silently adopting a newer revision.'],
  ['goal.error.notResumable',
    '目标当前不可经本工具继续：仍为活动状态（即使已停止自动续轮）、已受阻、已完成或轮次已用尽。',
    'The goal cannot be resumed with this tool right now: it is active (even if automatic continuation has stopped), blocked, completed, or out of rounds.'],
  ['goal.error.newTurnRequired',
    '本次调用不属于原会话同一个活动回合；未继续目标。',
    'This call is not part of the same active turn in the original session; no resume is performed.'],
  ['goal.error.unavailable',
    '宿主目标服务当前不可用；目标未变更。',
    'The host goal service is unavailable; the goal was not changed.'],
  ['goal.error.unconfirmed',
    '目标写入结果未确认；以 get_goal 核实当前状态，不自动重试。',
    'The goal write is unconfirmed; verify the current state with get_goal and do not auto-retry.'],
  ['goal.error.argsNotObject',
    '参数必须是一个对象',
    'parameters must be an object'],
  ['goal.error.argsKeysInvalid',
    '参数只能包含 expected，实际为 [{keys}]',
    'parameters must contain only "expected", got [{keys}]'],
  ['goal.error.expectedNotObject',
    'expected 必须是一个对象',
    'expected must be an object'],
  ['goal.error.expectedKeysInvalid',
    'expected 只能包含 id 和 revision，实际为 [{keys}]',
    'expected must contain only id and revision, got [{keys}]'],
  ['goal.error.expectedIdInvalid',
    'expected.id 必须是非空字符串，且首尾不含空白字符',
    'expected.id must be a non-empty string without surrounding whitespace'],
  ['goal.error.expectedRevisionInvalid',
    'expected.revision 必须是正的安全整数',
    'expected.revision must be a positive safe integer']
];

test('G1：lib 词典与设计 §8.3 逐字互锚（19 键 × 两语；键集无孤儿）', () => {
  // 19 的来历：删 `goal.error.combinationUnsupported`、新增 `goal.tool.unavailable`
  // 后净仍 19（设计增量里的「18」是旧计数；实现与事实按 19 登记）。
  for (const [key, zh, en] of DESIGN_GOAL_KEYS) {
    assert.equal(TEXT.zh[key], zh, `${key} 中文逐字（含标点）`);
    assert.equal(TEXT.en[key], en, `${key} English 逐字（含撇号）`);
  }
  const dictKeys = Object.keys(TEXT.zh).filter((key) => key.startsWith('goal.'));
  assert.equal(dictKeys.length, DESIGN_GOAL_KEYS.length, 'goal.* 键集恰为 19，无孤儿键');
  assert.equal(TEXT.en['goal.error.combinationUnsupported'], undefined,
    'goal.error.combinationUnsupported 已删除（M7：四处改抛 ineligible）');
});


// ─── G2 客户端键与需求原文互锚（5.7.5 label/两段说明、5.7.4 group/authUnknown）──
test('G2：client.js 目标继续组结构与需求原文逐字在场', () => {
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  const mustContain = [
    'agentManageGoal: "允许 Agent 继续已暂停的目标"',
    'agentManageGoal: "Let the agent resume a paused goal"',
    '"hint.agentManageGoal": "这个功能默认关闭。打开后，Agent 可以在原来的会话里接着做已经暂停的目标，不用再请用户确认。打开开关不会自动启动任务，已经用掉的轮次也不会清零。Agent 不能用这个功能继续被 DSH 标为「受阻」的目标。"',
    '"hint.agentManageGoal": "This feature is off by default. When enabled, the agent can resume a paused goal in the original session without asking for confirmation again. Turning it on doesn’t start work or reset the rounds already used. The agent can’t use this feature to resume a goal that DSH marks as blocked."',
    '"hint.agentManageGoal.limit": "已知限制：即使是用户手动暂停的，开启这个功能后 Agent 也能继续。"',
    '"hint.agentManageGoal.limit": "Known limitation: With this feature on, the agent can resume a goal even if you paused it yourself."',
    '"group.goalManagement": "目标继续"',
    '"group.goalManagement": "Goal continuation"',
    '"goal.authUnknown": "暂时无法确认目标继续设置。现在准备的模型请求不能使用本插件继续目标。DSH 原有权限不变。"',
    '"goal.authUnknown": "The goal continuation setting couldn’t be verified. Model requests prepared now can’t use this plugin to resume a goal. Existing DSH permissions are unchanged."'
  ];
  for (const text of mustContain) {
    assert.ok(source.includes(text), `client.js 缺少逐字串：${text.slice(0, 40)}…`);
  }
  // 旧变体必须删除：已停止的目标 / 本版不提供… / 请使用 DSH 目标栏。
  for (const retired of [
    '允许 Agent 继续已停止的目标',
    'Let the agent resume a stopped goal',
    '本版不提供插件的目标继续工具',
    'This version doesn’t offer the plugin’s goal continuation tool',
    '请使用 DSH 的目标栏继续目标',
    'Use DSH’s goal bar to resume the goal'
  ]) {
    assert.equal(source.includes(retired), false, `旧目标继续文案必须删除：${retired}`);
  }
  // 结构：FIELDS 行 + goal 组（token 之后、advanced 之前，goal: true）。
  assert.ok(/\{ key: "agentManageGoal", label: "agentManageGoal", ms: false, flag: true \}/.test(source),
    'FIELDS 必须有 agentManageGoal 布尔行');
  const goalGroupAt = source.indexOf('{ key: "goalManagement", open: true, fields: ["agentManageGoal"], goal: true }');
  const tokenGroupAt = source.indexOf('{ key: "tokenOptimization", open: true, fields: ["tokenOptimization"], token: true }');
  const advancedGroupAt = source.indexOf('{ key: "advanced",');
  assert.ok(goalGroupAt > tokenGroupAt && goalGroupAt < advancedGroupAt,
    'goalManagement 组必须在 Token 优化组之后、高级设置组之前（需求 5.5 顺序）');
  // 两段常驻说明在开关旁渲染（无需点问号）：composeHint 拼接已知限制，FieldShell
  // 按空行分段渲染。锚定分段表达式本身（`hintText.split("\n\n")`：字符串说明与
  // 数组说明的说明文本都经它分段），不绑定某一种说明形态的字面量。
  assert.ok(source.includes('hint.agentManageGoal.limit'), 'composeHint 引用已知限制段');
  assert.ok(source.includes('hintText.split("\\n\\n")'), 'FieldShell 按段渲染常驻说明');
  // 分段后各段 id `-message`、`-message-1`…都进 aria-describedby（T18t-e 行为锚的源码侧对照）。
  assert.ok(source.includes('messageId + "-" + hintIndex'), 'FieldShell 为每一段说明生成 id');
  // 分段渲染只针对目标继续两段：composeHint 只在 agentManageGoal 上拼 `\n\n`，
  // 其他字段的 hint 不得含空行（否则会被意外拆段）。
  assert.ok(source.includes("key === 'agentManageGoal'") || source.includes('key === "agentManageGoal"'),
    'composeHint 只对 agentManageGoal 追加已知限制段');
  const hintKeys = [...source.matchAll(/"hint\.([A-Za-z0-9_.]+)"/g)];
  for (const key of hintKeys) {
    const name = key[1];
    const zhLine = source.slice(key.index, source.indexOf('\n', key.index));
    assert.equal(zhLine.includes('\\n\\n'), false,
      `hint.${name} 不得含空行分段（只有 composeHint 拼接的目标继续说明是两段）`);
  }
});

// ─── 共享校验状态隔离装置（G23；TEST-CONFIG-ISOLATION-022）─────────────────
// 三件套分列：①settings 快照（settings.js 模块态）；②降级详情（同）；
// ③config 校验 armed＋SETTINGS_NODE.callback 原引用（config.js 模块态
// callback 对象是降级基线的唯一载体，只回布尔会丢基线）。合跑（单进程
// --test-isolation=none）时上游套件会遗留污染（实证：ask-takeover 经
// applyHostHalf→attachSnapshotSource 武装回调后，本文件 G3 的容忍态断言红）；
// 依赖用例前先复位三件套到模块初始形态（无快照、无降级、容忍回调），结束时
// finally 恢复捕获值（含异常路径）。
function captureSharedConfigState() {
  return { settings: captureSettingsSharedState(), validation: captureConfigValidationState() };
}

function restoreSharedConfigState(captured) {
  restoreSettingsSharedState(captured?.settings);
  restoreConfigValidationState(captured?.validation);
}

/** 复位共享状态到模块初始形态（依赖用例前置动作）。 */
function resetSharedConfigState() {
  clearSnapshot();
  clearDegraded();
  registerLiveConfigSource(undefined);
  clearPendingAgentManageGoal();
  setConfigValidationArmed(false);
}

/** 依赖块隔离：reset 在前、finally 原样恢复（同步/异步体都正确收尾）。 */
async function withIsolatedConfigState(run) {
  const captured = captureSharedConfigState();
  resetSharedConfigState();
  try {
    return await run();
  } finally {
    restoreSharedConfigState(captured);
  }
}

// ─── G3 配置面 ────────────────────────────────────────────────────────────
test('G3：agentManageGoal 默认关、键序在册、两段式降级、布尔归一', () => withIsolatedConfigState(() => {
  assert.deepEqual(GOAL_FIELD_KEYS, ['agentManageGoal']);
  assert.equal(SETTING_FIELD_KEYS.length, 23, 'settings 子树 23 键（八组）');
  assert.ok(SETTING_FIELD_KEYS.includes('agentManageGoal'), '键序拼接包含目标继续组');

  const resolved = resolveConfig({ settings: {} });
  assert.equal(resolved.agentManageGoal, false, '缺省 = 默认关');
  assert.equal(resolveConfig({ settings: { agentManageGoal: true } }).agentManageGoal, true, '开启归一为 true');
  assert.equal(resolveConfig({ settings: { agentManageGoal: false } }).agentManageGoal, false, '关闭保持 false');
  assert.throws(() => resolveConfig({ settings: { agentManageGoal: 'yes' } }),
    /agentManageGoal must be a boolean/, '运行侧第二道防线拒非布尔');

  // 两段式降级：schema（容忍回调）放行损坏值到 apply 自检，resolveConfig 再拒
  //（config.test 同款调用形态：`Config({settings})` 可调用，活 Ref 经 .get 读）。
  const tolerated = Config({ settings: { agentManageGoal: 'x' } });
  assert.equal(tolerated.settings.get().agentManageGoal, 'x', '容忍态活着走到自检（修复入口不死）');
  assert.throws(() => resolveConfig({ settings: { agentManageGoal: 'x' } }),
    /agentManageGoal must be a boolean/);
}));

// ─── G4 严格参数 ──────────────────────────────────────────────────────────
hostTest('G4：唯一 expected——action、目标文本与其他未知字段即拒', () => {
  const ok = { expected: { id: 'goal-1', revision: 3 } };
  assert.equal(strictArgsProblem(ok), null, '合法形态');
  const rejects = [
    {},
    { expected: { id: 'goal-1', revision: 3 }, action: 'resume' },
    { action: 'resume', goal_id: 'goal-1', revision: 3 },
    { expected: { id: 'goal-1', revision: 3, objective: 'text' } },
    { expected: { id: 'goal-1' } },
    { expected: null },
    { expected: 'x' },
    { expected: [] },
    { expected: { id: '', revision: 3 } },
    { expected: { id: ' goal-1', revision: 3 } },
    { expected: { id: 'goal-1', revision: 0 } },
    { expected: { id: 'goal-1', revision: 1.5 } },
    { expected: { id: 'goal-1', revision: '3' } },
    null,
    'x',
    [{ expected: { id: 'goal-1', revision: 3 } }]
  ];
  for (const args of rejects) {
    assert.ok(strictArgsProblem(args) !== null, `须拒：${JSON.stringify(args)}`);
  }
});

// ─── 受控宿主装置（G5–G9 共用）────────────────────────────────────────────

/**
 * 受控宿主双件：锚模块枢纽、Entry/fiber/组合键、服务、执行器、事件总线与
 * agents/sessions 服务全部可编程。engine 的全部宿主读取都落在本装置上。
 */
function makeControlledHost() {
  const listeners = new Map();
  const services = new Map();
  const officialGoalTools = { apply() { /* 官方 apply 占位 */ } };
  /** 官方 GoalError 形状（dsh-goal 导出；B2 分类不 keyed on 错误类身份）。 */
  class OfficialGoalError extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }
  class OfficialGoalService {
    constructor() {
      this.views = new Map();
      this.resumeCalls = [];   // 进入 resume 的调用（含写前拒）
      this.commitCount = 0;    // 实际提交次数（与进入数分列统计）
      this.nextError = undefined;
    }
    get(agent) { return this.views.get(agent.id); }
    resume(agent, ref) {
      // 进入即计数（含注入异常的腿——异常也是真实进入过 resume 的调用），
      // 再按需注入；宿主 expectCurrent（写前）：CAS 不符先抛、零提交记录
      // 之外无任何写入。
      this.resumeCalls.push({ agentId: agent.id, ref });
      if (this.nextError !== undefined) { const error = this.nextError; this.nextError = undefined; throw error; }
      const view = this.views.get(agent.id);
      if (view === undefined || view.id !== ref.id || view.revision !== ref.revision) {
        throw new OfficialGoalError('goal ref is stale', 'GOAL_STALE_REF');
      }
      // 宿主 commit 同形（dsh-goal:860-879）：修订+1、追加 goal/change 事件
      //（append:867）、提交后视图激活（armed）——emit:879 可由用例后置注入。
      const next = { ...view, revision: view.revision + 1, phase: 'active', activation: 'armed' };
      agent.session?.append?.('goal/change',
        { operation: 'resume', goal: { id: next.id, revision: next.revision, phase: next.phase } });
      this.views.set(agent.id, next);
      this.commitCount += 1;
      return { ...next };
    }
  }
  class OfficialSession {
    constructor(id) {
      this.id = id;
      this.header = {};
      this.events = [];
    }
    get seq() { return this.events.length; }
    append(type, data) { const event = { type, data, seq: this.events.length }; this.events.push(event); return event; }
    snapshotEvents() { return [...this.events]; }
  }
  const nativeExecutor = { NativeToolExecutor: class NativeToolExecutor {} };
  const PtcExecutorDouble = class PtcExecutor {};
  const compositionKey = { tag: 'composition' };
  const otherCompositionKey = { tag: 'other' };
  const scope = {
    scopeOf: (ctx) => ctx?.__scope,
    scopeParentOf: (key) => key?.__parent
  };
  const hub = {
    goalTools: officialGoalTools,
    goalService: { GoalService: OfficialGoalService, GoalError: OfficialGoalError },
    session: { Session: OfficialSession },
    scope,
    nativeExecutor
  };
  const goals = new OfficialGoalService();
  const nativeDefs = new Map([
    ['get_goal', { name: 'get_goal' }],
    ['create_goal', { name: 'create_goal' }],
    ['update_goal', { name: 'update_goal' }]
  ]);
  let executorFor = () => new nativeExecutor.NativeToolExecutor();
  const rowCtx = {
    __scope: compositionKey,
    get: (name) => (name === 'tools' ? toolsRuntime : name === 'goals' ? goals : undefined)
  };
  const toolsRuntime = {
    get: (name, scopeKey) => nativeDefs.get(name),
    selectExecutor: (scopeKey) => executorFor(scopeKey)
  };
  const fiber = {
    uid: 1, state: 2, inertia: undefined, ctx: rowCtx
  };
  const entry = { fiber, moduleNamespace: officialGoalTools, disabled: false };
  // fiber.entry 反向引用：装载器 internal/plugin 钩子在真实宿主里维护的行证据
  //（装置镜像之；资格链按 fiber.entry 取行）。
  fiber.entry = entry;
  /** fibers 容器镜像真实 cordis DisposableList：可迭代、有 length、**非数组**
   * （Array.isArray 判据曾在此形态上恒 false）。 */
  const fiberList = (list) => ({
    length: list.length,
    *[Symbol.iterator]() { yield* list; }
  });
  const registry = { get: (apply) => (apply === officialGoalTools.apply ? { fibers: fiberList([fiber]) } : undefined) };
  /** 会话注册表（截至点观察与活性核验共用；可编程增删）。 */
  const sessionsById = new Map();
  const ctx = {
    on: (name, listener) => {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
      return () => {
        const current = listeners.get(name) ?? [];
        const at = current.indexOf(listener);
        if (at !== -1) current.splice(at, 1);
      };
    },
    emit: (name, payload) => { for (const listener of [...(listeners.get(name) ?? [])]) listener(payload); },
    get: (name) => services.get(name),
    registry,
    logger: { warn() {} },
    // definitions(scope, toolSet)：受控装置里「真实步骤的准入视图」＝原生三目标
    // 工具（宿主恒在场）＋ toolSet.admitted（本包定义经 when 后在场）。
    tools: {
      definitions: (scopeKey, toolSet) => [
        ...nativeDefs.values(), ...(toolSet?.admitted ?? [])
      ]
    }
  };
  function dispatch(name, payload) { ctx.emit(name, payload); }

  /** 建一个顶层 Agent（含会话、作用域、可选子代理身份与边界）。
   * `interfaceFacts`：'normal'＝宿主有逐步骤准入且 register 返回 disposer；
   * 'no-disposer'＝有 when、无 disposer（G-DEF-4a）；'no-when'＝两者皆无
   * （G-DEF-4b）；'disposer-only'＝有 disposer、无 when（正常撤下路径）；
   * 'ignores-when'＝有准入接口、register 无 disposer，且 resolve 调用 `when`
   * 但**忽略返回值**把定义放进 toolSet（M2 的「调用却忽略」形态）；
   * 'ignores-when-error'／'ignores-when-odd'／'ignores-when-hang'＝同上，但
   * 第一次 resolve（探针）分别抛错／返回不可解析值／永不结算（fail-closed 锚）。 */
  function makeAgent({ id = 'agent-1', subagent = false, turnStart = 5, stepKind = 'start',
    interfaceFacts = 'normal' } = {}) {
    const session = new OfficialSession(id);
    sessionsById.set(id, session);
    if (subagent) session.header.origin = 'subagent';
    const agentScope = { __parent: compositionKey };
    const registrations = [];
    const probe = { resolveCalls: 0, whenCalls: 0 };
    const ignoring = interfaceFacts === 'ignores-when'
      || interfaceFacts === 'ignores-when-error'
      || interfaceFacts === 'ignores-when-odd'
      || interfaceFacts === 'ignores-when-hang';
    const tools = {
      // 宿主 resolve 的受控镜像：尊重 when 时只把求值为真的定义放进准入视图；
      // ignores-when 形态调用 when 却把全部登记定义放进去（M2 的反例）。
      resolve: async (context) => {
        probe.resolveCalls += 1;
        if (probe.resolveCalls === 1 && interfaceFacts === 'ignores-when-error') {
          throw new Error('probe resolve exploded');
        }
        if (probe.resolveCalls === 1 && interfaceFacts === 'ignores-when-odd') {
          return 'not-a-toolset';
        }
        if (probe.resolveCalls === 1 && interfaceFacts === 'ignores-when-hang') {
          return new Promise(() => { /* 永不结算：等探针超时 */ });
        }
        const admitted = [];
        for (const entry of registrations) {
          if (ignoring) {
            let ignored;
            try {
              ignored = entry.options?.when === undefined
                ? true : await entry.options.when(context);
            } catch {
              ignored = false;
            }
            probe.whenCalls += 1;
            void ignored;
            admitted.push(entry.definition);
            continue;
          }
          let enabled;
          try {
            enabled = entry.options?.when === undefined
              ? true : await entry.options.when(context);
          } catch {
            enabled = false;
          }
          if (entry.options?.when !== undefined) probe.whenCalls += 1;
          if (enabled) admitted.push(entry.definition);
        }
        return {
          admitted,
          dispose() { /* 受控 toolSet 无资源 */ }
        };
      },
      definitions: (scopeKey, toolSet) => [...(toolSet?.admitted ?? [])],
      executable: () => undefined,
      register: (definition, options) => {
        const entry = { definition, options };
        registrations.push(entry);
        if (interfaceFacts === 'no-disposer' || interfaceFacts === 'no-when'
          || ignoring) return undefined;
        return () => {
          const at = registrations.indexOf(entry);
          if (at !== -1) registrations.splice(at, 1);
        };
      }
    };
    if (interfaceFacts === 'no-when' || interfaceFacts === 'disposer-only') {
      delete tools.resolve;
      delete tools.definitions;
      delete tools.executable;
    }
    const agent = {
      id,
      status: 'running',
      session,
      ctx: { __scope: agentScope, tools }
    };
    return { agent, session, registrations, agentScope, tools, probe };
  }
  return {
    hub, ctx, dispatch, goals, fiber, entry, compositionKey, otherCompositionKey,
    rowCtx, toolsRuntime, nativeDefs, registry, makeAgent, listeners, sessionsById,
    setExecutor: (fn) => { executorFor = fn; },
    PtcExecutorDouble, OfficialGoalError,
    setAgentsService: (value) => services.set('agents', value),
    setSessionsService: (value) => services.set('sessions', value),
    setService: (name, value) => services.set(name, value)
  };
}

/** 装置 + 引擎 + 开关快照的常规组合；返回带接缝的测试台。 */
function makeBench(overrides = {}) {
  const host = makeControlledHost();
  const engine = createGoalEngine({
    ctx: host.ctx,
    loadAnchorHub: async () => host.hub
  });
  const dispose = engine.attach();
  const signal = {};
  const { agent, session, registrations, agentScope, probe } = host.makeAgent(overrides.agent ?? {});
  // 驱动窗口：currentInitiator 可编程——默认本 Agent，测试可改写。
  host.currentInitiator = agent;
  host.setAgentsService({
    get: (id) => (id === agent.id ? agent : undefined),
    list: () => [agent],
    roots: () => [agent],
    currentInitiator: () => host.currentInitiator,
    turnBoundaryOf: (target) => host.boundary ?? { openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } }
  });
  host.setSessionsService({ get: (id) => host.sessionsById.get(id) });
  async function ready({ manage = true, degraded = false } = {}) {
    // 本套件用快照播种控制授权读数：清掉上游套件可能遗留的活配置源与在途候选
    // （模块级共享状态；G18／G-PERMIT-7 在自己用例内另行接线）。
    registerLiveConfigSource(undefined);
    clearPendingAgentManageGoal();
    if (degraded) { seedDegraded('controlled'); } else { clearDegraded(); }
    if (manage) { seedSnapshot({ agentManageGoal: true, agentLang: 'en' }); } else { clearSnapshot(); }
    await engine.internals.resolveAnchorHub();
  }
  /** 模拟一次步骤 resolve + 真实组稿：登记许可并绑定 toolSet。默认每次调用用
   * 新的阶段信号（宿主每步新建 AbortSignal）；`beforeAssembly` 供「when 之后、
   * 组稿之前」注入状态迁移（G-PERMIT-5）。innerSections 供落位断言注入内层段。 */
  async function admit(toolSet, innerSections = [], { signal: stepSignal = {}, beforeAssembly } = {}) {
    // 登记后的一次性 when 探针可能还在途：探针窗口内本 Agent 的 when 恒否，
    // 先结算再求值，避免把探针干扰误读成开关判定。
    await engine.internals.settleDefinitionProbe();
    const admittedFlag = engine.when({ agent, signal: stepSignal, modelSelection: {} });
    if (typeof beforeAssembly === 'function') beforeAssembly();
    const waterfall = (host.listeners.get('system-prompt/assemble') ?? []).at(-1);
    const result = await waterfall({ sections: [] }, {
      agent, scope: agent, toolSet, signal: stepSignal, modelSelection: {}
    }, async () => ({ sections: innerSections }));
    return { admittedFlag, result, signal: stepSignal };
  }
  return { host, engine, dispose, agent, session, signal, registrations, agentScope, probe, ready, admit };
}

/** 断言执行以指定理由键拒绝。`expected` 是交宿主 CAS 的期待值：缺省
 * {goal-1, revision 1}——多数写前自有码族不看期待值；stale 族自写前独立比
 * 较起先经
 * 写前独立比较（与实读视图不符即拒、resume 零次），替身 resume 已执行 CAS
 * 的写后形态须显式给与视图修订一致的值才会真正提交（固定传修订 1
 * 会让「提交后抛错」腿静默退化成写前拒）。默认要求零写入；
 * `allowWriteAttempt` 用于「宿主确已收到调用」的 unconfirmed 形态。 */
function assertRejected(bench, exec, reasonKey, { allowWriteAttempt = false,
  expected = { id: 'goal-1', revision: 1 } } = {}) {
  const before = bench.host.goals.resumeCalls.length;
  let error;
  try {
    bench.engine.execute({ expected }, exec);
  } catch (thrown) {
    error = thrown;
  }
  assert.ok(error instanceof Error, '必须以错误拒绝');
  assert.equal(error.goalReason, reasonKey, `拒绝理由键 = ${reasonKey}（实际消息：${error.message}）`);
  if (!allowWriteAttempt) {
    assert.equal(bench.host.goals.resumeCalls.length, before, '拒绝时零写入');
  }
  return error;
}

/** 不可用定义形态的统一断言（G-DEF-4d/4e/4f）：状态位真、不可用文案、开/关
 * 两态零许可、无绑定/无指引、普通与注入绑定两种执行入口都拒绝且零写。 */
async function assertUnavailableShape(bench, note) {
  assert.equal(bench.engine.internals.unavailableDefinition(), true, `${note}：状态位真`);
  assert.equal(bench.engine.definition.description, TEXT.en['goal.tool.unavailable'],
    `${note}：说明为不可用文案`);
  for (const manage of [true, false]) {
    seedSnapshot({ agentManageGoal: manage, agentLang: 'en' });
    const stepSignal = {};
    assert.equal(bench.engine.when({ agent: bench.agent, signal: stepSignal, modelSelection: {} }), false,
      `${note}：开关=${String(manage)} 时 when 恒否`);
    assert.equal(bench.engine.internals.admissionFor(bench.agent, stepSignal), undefined,
      `${note}：不记许可`);
    const toolSet = { admitted: [bench.engine.definition] };
    const waterfall = (bench.host.listeners.get('system-prompt/assemble') ?? []).at(-1);
    const presentation = await waterfall({ sections: [] }, {
      agent: bench.agent, scope: bench.agent, toolSet, signal: stepSignal, modelSelection: {}
    }, async () => ({ sections: [] }));
    assert.equal(presentation.sections.length, 0, `${note}：无指引`);
    assert.equal(bench.engine.internals.bindingFor(toolSet), undefined, `${note}：无绑定`);
    armStoppedGoal(bench, { phase: 'paused' });
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.ineligible');
  }
  const injected = { admitted: [bench.engine.definition] };
  bench.engine.internals.bindToolSet(injected, {
    admission: { agent: bench.agent, signal: {}, authGeneration: 1,
      qualification: {}, turnStartSeq: 5, consumed: false },
    sourceAdmission: { agent: bench.agent, consumed: false }
  });
  assertRejected(bench, { agent: bench.agent, toolSet: injected }, 'goal.error.ineligible');
  assert.equal(bench.host.goals.resumeCalls.length, 0, `${note}：零写`);
}

/** 回合起点落入替身事件数组：追加 `turn/start`（宿主真实回合事件类型，
 * dsh-session:138）并以该事件的序号设边界——回合起点不悬空手设。 */
function openTurnAt(bench) {
  const event = bench.session.append('turn/start', {});
  bench.host.boundary = { openTurnStartSeq: event.seq, lastStepBoundary: { kind: 'start', seq: event.seq } };
  return event;
}

/** 装配一个目标视图（**扁平**——dsh-goal:882-890 服务面真实形状）。 */
function armStoppedGoal(bench, { phase = 'active', activation = 'disarmed', revision = 1,
  rounds = 3, max = 10 } = {}) {
  bench.host.goals.views.set(bench.agent.id, {
    id: 'goal-1',
    revision,
    objective: 'ship the thing',
    phase,
    roundsStarted: rounds,
    maxGoalRounds: max,
    createdAt: 1699999999999,
    updatedAt: 1699999999999,
    activation
  });
}

/**
 * 真实派发（G22、G24-e 共用）：经 rc.5 dsh-tools 的 ToolExecutionPipeline 分
 * 阶段跑本包定义——createExecution→prepare（pre-execute 回退放行、空守卫）
 * →dispatch（dispatchToolBody→createSuccessResult 后置校验→toolErrorResult）
 * →complete（post-execute 回退 accept→finish）。最小 ctx 只提供 waterfall
 * 回退与空观察者；source.get 镜像装置的准入视图语义。核对模型侧结果。
 *
 * 宿主包按需动态 import：本文件离线形态不静态依赖宿主链包，只有 hostTest
 * 用例会调用本函数。
 *
 * @param {object} 测试台 - makeBench 的返回值（取 agent）。
 * @param {{ admitted: Array<object> }} toolSet - 准入视图；派发的定义取自
 *   toolSet.admitted。
 * @param {unknown} args - 模型实参。
 * @returns {Promise<object>} 模型侧最终结果（三阶段跑完）。
 */
async function realDispatch(bench, toolSet, args) {
  const { ToolExecutionPipeline } = await import('@deepseek-ai/dsh-tools/pipeline');
  const pipeline = new ToolExecutionPipeline({
    tools: { checkGuards: () => undefined },
    waterfall: (...args) => args.at(-1)(),
    get: () => undefined,
    events: { dispatch: () => [] },
    logger: { warn() {} }
  }, { get: (name, _scope, set) => set?.admitted?.find((d) => d?.name === name) });
  const definition = toolSet.admitted.find((d) => d.name === 'async_goal');
  const input = { name: definition.name, callId: 'call-real', agent: bench.agent, toolSet,
    signal: new AbortController().signal, arguments: args };
  const prepared = await pipeline.prepare(input);
  assert.equal(prepared.kind, 'dispatch', 'pre-execute 放行到派发阶段');
  const dispatched = await pipeline.dispatch(prepared.exec);
  return pipeline.complete(prepared.exec, dispatched);
}

// ─── G5 资格链 ────────────────────────────────────────────────────────────
hostTest('G5：资格链逐项——锚身份、Entry 收集、fiber 活性、组合键、服务、执行器、原生可见', async () => {
  // 基线：全链绿 → when true 且登记准入。
  const bench = makeBench();
  await bench.ready();
  const signal = {};
  assert.equal(bench.engine.when({ agent: bench.agent, signal }), true, '全链绿 → 准入');
  assert.ok(bench.engine.internals.admissionFor(bench.agent, signal) !== undefined, '准入证据已登记');

  // 锚枢纽身份不符（moduleNamespace 换对象）→ false。
  const hub2 = makeBench();
  await hub2.ready();
  const original = hub2.host.entry.moduleNamespace;
  hub2.host.entry.moduleNamespace = { fake: true };
  assert.equal(hub2.engine.when({ agent: hub2.agent, signal: {} }), false, '模块对象不同一 → 拒');
  hub2.host.entry.moduleNamespace = original;

  // fiber 未激活（state≠2 / 在途 inertia）→ false。
  hub2.host.fiber.state = 0;
  assert.equal(hub2.engine.when({ agent: hub2.agent, signal: {} }), false, 'fiber 未激活 → 拒');
  hub2.host.fiber.state = 2;
  hub2.host.fiber.inertia = {};
  assert.equal(hub2.engine.when({ agent: hub2.agent, signal: {} }), false, '激活在途 → 拒');
  hub2.host.fiber.inertia = undefined;

  // fiber.entry 缺席（非装载行，如裸 ctx.plugin 挂载）→ false；挂上反向引用后恢复。
  const hub3 = makeBench();
  await hub3.ready();
  const savedEntry = hub3.host.fiber.entry;
  delete hub3.host.fiber.entry;
  assert.equal(hub3.engine.when({ agent: hub3.agent, signal: {} }), false, 'fiber 无行证据 → 拒');
  hub3.host.fiber.entry = savedEntry;
  assert.equal(hub3.engine.when({ agent: hub3.agent, signal: {} }), true, '挂回 fiber.entry → 准入');

  // 组合键不匹配 → false。
  const hub4 = makeBench();
  await hub4.ready();
  hub4.host.rowCtx.__scope = hub4.host.otherCompositionKey;
  assert.equal(hub4.engine.when({ agent: hub4.agent, signal: {} }), false, '行不在 Agent 的组合 → 拒');

  // 同层两个官方行 → false（证据自相矛盾）。
  const hub5 = makeBench();
  await hub5.ready();
  const fiber2 = { uid: 2, state: 2, inertia: undefined, ctx: hub5.host.rowCtx };
  const entry2 = { fiber: fiber2, moduleNamespace: hub5.host.hub.goalTools, disabled: false };
  fiber2.entry = entry2;
  hub5.host.registry.get = () => ({ fibers: {
    length: 2,
    *[Symbol.iterator]() { yield hub5.host.fiber; yield fiber2; }
  } });
  assert.equal(hub5.engine.when({ agent: hub5.agent, signal: {} }), false, '同层两行 → 拒');

  // entry.disabled → false。
  const hub6 = makeBench();
  await hub6.ready();
  hub6.host.entry.disabled = true;
  assert.equal(hub6.engine.when({ agent: hub6.agent, signal: {} }), false, '行被停用 → 拒');
  hub6.host.entry.disabled = false;

  // PTC 执行器 → false。
  const hub7 = makeBench();
  await hub7.ready();
  hub7.host.setExecutor(() => new hub7.host.PtcExecutorDouble());
  assert.equal(hub7.engine.when({ agent: hub7.agent, signal: {} }), false, '非 Native 执行器 → 拒');
  hub7.host.setExecutor(() => new hub7.host.hub.nativeExecutor.NativeToolExecutor());

  // 原生目标工具不可见 → false。
  const hub8 = makeBench();
  await hub8.ready();
  hub8.host.nativeDefs.delete('get_goal');
  assert.equal(hub8.engine.when({ agent: hub8.agent, signal: {} }), false, '原生工具缺席 → 拒');

  // 子代理与未登记 Agent → false；损坏上下文不抛。
  const hub9 = makeBench();
  await hub9.ready();
  const sub = hub9.host.makeAgent({ id: 'sub-1', subagent: true });
  assert.equal(hub9.engine.when({ agent: sub.agent, signal: {} }), false, '子代理 → 拒');
  const stranger = { id: 'nobody', session: { header: {} }, ctx: {} };
  assert.equal(hub9.engine.when({ agent: stranger, signal: {} }), false, 'registry 外 Agent → 拒');
  for (const broken of [undefined, null, {}, { agent: null }, { agent: hub9.agent }]) {
    assert.doesNotThrow(() => hub9.engine.when(broken), 'when 对损坏上下文不抛');
  }

  // 快照缺席（unknown）与降级 → false。
  const hub10 = makeBench();
  await hub10.ready({ manage: false });
  assert.equal(hub10.engine.when({ agent: hub10.agent, signal: {} }), false, '快照缺席 = unknown → 拒');
  await hub10.ready({ degraded: true });
  assert.equal(hub10.engine.when({ agent: hub10.agent, signal: {} }), false, '降级 = unknown → 拒');
  await hub10.ready();
  assert.equal(hub10.engine.when({ agent: hub10.agent, signal: {} }), true, '恢复后 → 准入');
});

// ─── G6／G-PERMIT 逐请求许可────────────────────────────────────────────
hostTest('G6：关闭前已获许可的请求仍写一次；关闭后新组稿零许可；许可消费一次', async () => {
  const bench = makeBench();
  await bench.ready();
  const toolSet = { admitted: [bench.engine.definition] };
  const first = await bench.admit(toolSet);
  assert.equal(first.admittedFlag, true, '开启＋合资格 → 许可');
  assert.ok(first.result.sections.some((s) => s.name === 'async-tools:goal-continuation'), '组稿注入指引段');

  // 关闭发生在许可授予之后：本次请求不失格，仍写一次。
  armStoppedGoal(bench, { phase: 'paused', revision: 2 });
  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  assert.equal(bench.engine.state().state, 'off', 'state RPC 读 off');
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
  assert.equal(value.goal.phase, 'active', '关闭前许可保留：写入成功');
  assert.equal(bench.host.goals.resumeCalls.length, 1, '恰一次写入');

  // 同一请求内第二次写入：许可已消费，不再放行（不重复写入、不自动重试）。
  armStoppedGoal(bench, { phase: 'paused', revision: 3 });
  let consumedError;
  try {
    bench.engine.execute({ expected: { id: 'goal-1', revision: 3 } }, { agent: bench.agent, toolSet });
  } catch (thrown) { consumedError = thrown; }
  assert.ok(consumedError instanceof Error, '第二次写入被拒（许可已消费）');
  assert.equal(bench.host.goals.resumeCalls.length, 1, '第二次写入零进入 resume');

  // 关闭后的新组稿：when 为否、无指引、无许可；复用执行入口零写。
  const closedSet = { admitted: [bench.engine.definition] };
  const closedAdmit = await bench.admit(closedSet);
  assert.equal(closedAdmit.admittedFlag, false, '关闭后新步骤 when 为否');
  assert.equal(closedAdmit.result.sections.length, 0, '关闭后新步骤零注入');
  assertRejected(bench, { agent: bench.agent, toolSet: closedSet }, 'goal.error.disabled');
  assert.equal(bench.host.goals.resumeCalls.length, 1, '关闭后新请求零写');

  // 重新开启：新步骤取得新许可；旧集合不补发。
  await bench.ready();
  assert.equal(bench.engine.state().state, 'on');
  assertRejected(bench, { agent: bench.agent, toolSet: closedSet }, 'goal.error.ineligible');
  const reopened = { admitted: [bench.engine.definition] };
  await bench.admit(reopened);
  armStoppedGoal(bench, { phase: 'paused', revision: 4 });
  bench.engine.execute({ expected: { id: 'goal-1', revision: 4 } }, { agent: bench.agent, toolSet: reopened });
  assert.equal(bench.host.goals.resumeCalls.length, 2, '重开后新请求写一次');

  // 授权未知：新步骤无许可，诊断 authorizationUnknown。
  clearSnapshot();
  clearPendingAgentManageGoal();
  assert.equal(bench.engine.state().state, 'unknown');
  const unknownSet = { admitted: [bench.engine.definition] };
  const unknownAdmit = await bench.admit(unknownSet);
  assert.equal(unknownAdmit.admittedFlag, false, '未知读数不授予');
  assertRejected(bench, { agent: bench.agent, toolSet: unknownSet }, 'goal.error.authorizationUnknown');
  assert.equal(bench.host.goals.resumeCalls.length, 2, '未知读数零写');

  // 授权代只供状态卡读数：同态不换代，迁移递增。
  const before = bench.engine.state();
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  await bench.admit({ admitted: [bench.engine.definition] });
  const sameState = bench.engine.state();
  assert.equal(sameState.state, 'on', '恢复开启');
  assert.equal(sameState.revision, before.revision + 1, '迁移换代（unknown→on）');
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  assert.equal(bench.engine.state().generation, sameState.generation, '同态不换代');
});

hostTest('G-SUPPLY-ON：开启＋合资格即登记；when 可见并注入指引；关闭后新步骤不可见；重开新步骤再可见', async () => {
  const bench = makeBench();
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  assert.equal(bench.registrations.length, 1, '开启前/后均按顶层登记（登记不以开关为前提）');
  const first = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(first.admittedFlag, true, '开启＋合资格 → when 可见');
  assert.ok(first.result.sections.some((s) => s.name === 'async-tools:goal-continuation'), '指引段注入');

  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  const closed = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(closed.admittedFlag, false, '关闭后新步骤 when 为否（定义不在清单）');
  assert.equal(closed.result.sections.length, 0, '关闭后新步骤不注入指引');

  await bench.ready();
  const reopened = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(reopened.admittedFlag, true, '重开后新步骤再可见');
  assert.ok(reopened.result.sections.some((s) => s.name === 'async-tools:goal-continuation'), '重开后新步骤再注入');
  bench.dispose();
});

hostTest('G-PERMIT-5（M2）：when 之后、组稿之前关闭——已获许可的旧 toolSet 仍绑定、注入并写一次；下一步骤 when 否', async () => {
  const bench = makeBench();
  await bench.ready();
  const toolSet = { admitted: [bench.engine.definition] };
  const admitted = await bench.admit(toolSet, [], {
    beforeAssembly: () => seedSnapshot({ agentManageGoal: false, agentLang: 'en' })
  });
  // 注意：beforeAssembly 在 when 之后、组稿 waterfall 之前运行。
  assert.equal(admitted.admittedFlag, true, 'when 在关闭前求值 → 许可');
  assert.ok(admitted.result.sections.some((s) => s.name === 'async-tools:goal-continuation'),
    '关闭后本次请求仍注入指引（组稿钩子不读当前开关、不比较授权代）');
  assert.notEqual(bench.engine.internals.bindingFor(toolSet), undefined, 'toolSet 仍绑定许可');
  armStoppedGoal(bench, { phase: 'paused', revision: 2 });
  bench.engine.execute({ expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
  assert.equal(bench.host.goals.resumeCalls.length, 1, '关闭前许可保留：恰写一次');

  const next = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(next.admittedFlag, false, '下一个步骤 when 为否');
  assert.equal(next.result.sections.length, 0, '下一个步骤不注入');
});

hostTest('G-PERMIT-6：关闭后才组稿的旧集合无绑定、零写；重开不补发旧请求；新步骤取得新许可', async () => {
  const bench = makeBench();
  await bench.ready();
  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  const unbound = { admitted: [bench.engine.definition] };
  const closed = await bench.admit(unbound);
  assert.equal(closed.admittedFlag, false, '关闭后组稿 when 为否');
  assert.equal(bench.engine.internals.bindingFor(unbound), undefined, '旧集合无绑定');
  armStoppedGoal(bench, { phase: 'paused', revision: 2 });
  assertRejected(bench, { agent: bench.agent, toolSet: unbound }, 'goal.error.disabled');
  assert.equal(bench.host.goals.resumeCalls.length, 0, '旧集合零写');

  await bench.ready();
  assert.equal(bench.engine.internals.bindingFor(unbound), undefined, '重开不向旧集合补发');
  assertRejected(bench, { agent: bench.agent, toolSet: unbound }, 'goal.error.ineligible');
  const fresh = { admitted: [bench.engine.definition] };
  const admitted = await bench.admit(fresh);
  assert.equal(admitted.admittedFlag, true, '重开后的新步骤取得新许可');
  bench.engine.execute({ expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet: fresh });
  assert.equal(bench.host.goals.resumeCalls.length, 1, '新请求写一次');
});

hostTest('G-PERMIT-1/2（默认关、未知、降级）：一律不授予新许可、无工具、无指引、零写', async () => {
  const bench = makeBench();
  await bench.engine.internals.resolveAnchorHub();
  // 默认关（显式 false 快照）。
  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  const offAdmit = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(offAdmit.admittedFlag, false, '默认关 → when 否');
  assert.equal(offAdmit.result.sections.length, 0, '默认关 → 无指引');
  armStoppedGoal(bench, { phase: 'paused' });
  assertRejected(bench, { agent: bench.agent, toolSet: { admitted: [bench.engine.definition] } },
    'goal.error.disabled');
  // 快照缺席＝unknown。
  clearSnapshot();
  const unknownAdmit = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(unknownAdmit.admittedFlag, false, '未知 → when 否');
  assertRejected(bench, { agent: bench.agent, toolSet: { admitted: [bench.engine.definition] } },
    'goal.error.authorizationUnknown');
  // 降级＝unknown，即使快照值为 true。
  seedDegraded('controlled-degraded');
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  const degradedAdmit = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(degradedAdmit.admittedFlag, false, '降级 → when 否');
  assertRejected(bench, { agent: bench.agent, toolSet: { admitted: [bench.engine.definition] } },
    'goal.error.authorizationUnknown');
  clearDegraded();
  assert.equal(bench.host.goals.resumeCalls.length, 0, '三态合计零写');
});

hostTest('G-PERMIT-7（R4）：在途候选存在 → 新请求无工具、无指引、零许可；提交生效后按新值', async () => withIsolatedConfigState(async () => {
  const bench = makeBench();
  clearSnapshot();
  const liveConfig = { agentManageGoal: true };
  const wiringListeners = new Map();
  const wiringCtx = {
    on: (name, fn) => {
      wiringListeners.set(name, fn);
      return () => { wiringListeners.delete(name); };
    },
    get: () => undefined,
    logger: undefined
  };
  const wiring = attachSnapshotSource(wiringCtx, liveConfig);
  try {
    await bench.engine.internals.resolveAnchorHub();
    assert.equal(bench.engine.internals.readAuthorization().state, 'on', '活值优先于陈旧快照');
    // 在途候选（false，与生效值不同）→ 开链 → unknown。
    wiringListeners.get('internal/config')({ runtime: { name: 'dsh-async-tools' } },
      () => ({ agentManageGoal: false }));
    assert.equal(bench.engine.internals.readAuthorization().state, 'unknown', '在途候选 → unknown');
    const toolSet = { admitted: [bench.engine.definition] };
    const admitted = await bench.admit(toolSet);
    assert.equal(admitted.admittedFlag, false, '在途候选不授予');
    assert.equal(admitted.result.sections.length, 0, '在途候选无指引');
    armStoppedGoal(bench, { phase: 'paused' });
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.authorizationUnknown');
    assert.equal(bench.host.goals.resumeCalls.length, 0, '在途候选零写');
    // 连续翻转只保留最新候选；提交生效（reconcile）清链 → 按新值。
    wiringListeners.get('internal/config')({ runtime: { name: 'dsh-async-tools' } },
      () => ({ agentManageGoal: true }));
    wiringListeners.get('internal/config')({ runtime: { name: 'dsh-async-tools' } },
      () => ({ agentManageGoal: false }));
    assert.equal(bench.engine.internals.readAuthorization().state, 'unknown', '链中期仍 unknown');
    liveConfig.agentManageGoal = false;
    seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
    assert.equal(bench.engine.internals.readAuthorization().state, 'off', '提交生效后按新值（off）');
    // 被拒/回滚不产生提交生效事件：链由 TTL 终止；这里只验证「提交生效清链」与
    // 读数恢复，TTL 由 settings 单测（60 秒常数）与本锚的结构断言覆盖。
  } finally {
    wiring.dispose();
    clearSnapshot();
    clearPendingAgentManageGoal();
  }
}));

hostTest('G-TTL（设计 4.4／M5）：在途候选 60 秒无提交生效 → 清链并回退活值/快照；提交生效立即清链', async () => withIsolatedConfigState(async () => {
  const bench = makeBench();
  await bench.engine.internals.resolveAnchorHub();
  const liveConfig = { agentManageGoal: true };
  const wiringListeners = new Map();
  const wiringCtx = {
    on: (name, fn) => {
      wiringListeners.set(name, fn);
      return () => { wiringListeners.delete(name); };
    },
    get: () => undefined
  };
  registerLiveConfigSource(undefined);
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  const wiring = attachSnapshotSource(wiringCtx, liveConfig);
  const note = (value) => wiringListeners.get('internal/config')(
    { runtime: { name: 'dsh-async-tools' } }, () => ({ agentManageGoal: value }));
  try {
    assert.equal(readPendingAgentManageGoal(), undefined, '无在途候选');
    // 被宿主拒绝/回滚的候选不会产生提交生效事件：链只能由 TTL 终止。
    note(false);
    assert.equal(readPendingAgentManageGoal(), false, '候选在途');
    assert.equal(bench.engine.internals.readAuthorization().state, 'unknown', '在途 → unknown');
    agePendingAgentManageGoalForTests(30000);
    assert.equal(readPendingAgentManageGoal(), false, '未满 60 秒：仍在途');
    assert.equal(bench.engine.internals.readAuthorization().state, 'unknown', '未满 60 秒仍 unknown');
    agePendingAgentManageGoalForTests(60001);
    assert.equal(readPendingAgentManageGoal(), undefined, '超 60 秒：清链');
    assert.equal(bench.engine.internals.readAuthorization().state, 'on',
      '清链后回退活配置现值（on），不永久停在 unknown');
    // 快照回退：活源缺席时清链后按快照口径（快照 off、未降级）。
    registerLiveConfigSource(undefined);
    seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
    note(true);
    assert.equal(readPendingAgentManageGoal(), true, '第二轮候选在途');
    assert.equal(bench.engine.internals.readAuthorization().state, 'unknown', '第二轮在途 unknown');
    agePendingAgentManageGoalForTests(60001);
    assert.equal(bench.engine.internals.readAuthorization().state, 'off',
      '活源缺席：清链后回退快照 off');
    // 提交生效立即清链（不等 TTL）。
    registerLiveConfigSource(liveConfig);
    liveConfig.agentManageGoal = true;
    seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
    note(false);
    assert.equal(readPendingAgentManageGoal(), false, '提交前候选在途');
    seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
    assert.equal(readPendingAgentManageGoal(), undefined, '提交生效立即清链');
    assert.equal(bench.engine.internals.readAuthorization().state, 'on', '按新生效值 on');
  } finally {
    wiring.dispose();
    registerLiveConfigSource(undefined);
    clearSnapshot();
    clearPendingAgentManageGoal();
  }
}));

hostTest('G-STATE（M1）：只认 paused；active 两态/受阻/完成/轮次用尽拒绝；exec.signal 不同仍放行', async () => {
  const bench = makeBench();
  await bench.ready();
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);
  // paused 正例：exec.signal 是宿主派发前新建的另一个 AbortSignal（不与阶段信号
  // 同一），执行期不比较 signal。
  armStoppedGoal(bench, { phase: 'paused', revision: 2 });
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 2 } },
    { agent: bench.agent, toolSet, signal: new AbortController().signal });
  assert.equal(value.goal.phase, 'active', 'paused 放行（exec.signal 与阶段信号不同）');
  assert.equal(bench.host.goals.resumeCalls.length, 1, '恰一次写入');

  const cases = [
    ['active+armed', { phase: 'active', activation: 'armed' }],
    ['active+disarmed', { phase: 'active', activation: 'disarmed' }],
    ['blocked', { phase: 'blocked' }],
    ['complete', { phase: 'complete' }],
    ['轮次用尽', { phase: 'paused', rounds: 10, max: 10 }]
  ];
  for (const [label, shape] of cases) {
    const set = { admitted: [bench.engine.definition] };
    await bench.admit(set);
    armStoppedGoal(bench, { phase: shape.phase, activation: shape.activation,
      rounds: shape.rounds ?? 3, max: shape.max ?? 10 });
    assertRejected(bench, { agent: bench.agent, toolSet: set }, 'goal.error.notResumable');
    assert.equal(bench.host.goals.resumeCalls.length, 1, `${label}：零写`);
  }

  // 迟到调用：当前步骤已结束（lastStepBoundary=end）→ 拒绝、零写。
  const lateSet = { admitted: [bench.engine.definition] };
  await bench.admit(lateSet);
  bench.host.boundary = { openTurnStartSeq: 5, lastStepBoundary: { kind: 'end', seq: 5 } };
  assertRejected(bench, { agent: bench.agent, toolSet: lateSet }, 'goal.error.newTurnRequired');
  assert.equal(bench.host.goals.resumeCalls.length, 1, '迟到步骤零写');
  // 新回合/新步骤后的旧 toolSet：回合起点不符 → 拒绝。
  bench.host.boundary = { openTurnStartSeq: 6, lastStepBoundary: { kind: 'start', seq: 6 } };
  assertRejected(bench, { agent: bench.agent, toolSet: lateSet }, 'goal.error.newTurnRequired');
});

hostTest('G-STEP：步骤结束后、下一 step/start 前的迟到调用 → 拒绝、零写；步骤内调用 → 放行', async () => {
  const bench = makeBench();
  await bench.ready();
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);
  armStoppedGoal(bench, { phase: 'paused', revision: 2 });
  bench.host.boundary = { openTurnStartSeq: 5, lastStepBoundary: { kind: 'end', seq: 8 } };
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.newTurnRequired');
  assert.equal(bench.host.goals.resumeCalls.length, 0, '步骤结束后零写');
  bench.host.boundary = { openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 9 } };
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
  assert.equal(value.goal.phase, 'active', '同回合的新步骤内调用放行');
  assert.equal(bench.host.goals.resumeCalls.length, 1, '恰一次写入');
});

hostTest('G-REG（M5）：attach 补扫登记；子代理／非根名册不登记；重复扫描幂等；换对象先撤旧', async () => {
  const host = makeControlledHost();
  const { agent, registrations } = host.makeAgent({ id: 'late-1' });
  const sub = host.makeAgent({ id: 'sub-late', subagent: true });
  const names = { list: () => [agent, sub.agent], roots: () => [agent] };
  host.setAgentsService({
    get: (id) => (id === agent.id ? agent : undefined),
    list: names.list,
    roots: names.roots,
    currentInitiator: () => agent,
    turnBoundaryOf: () => ({ openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } })
  });
  const engine = createGoalEngine({ ctx: host.ctx, loadAnchorHub: async () => host.hub });
  const dispose = engine.attach();
  await engine.internals.resolveAnchorHub();
  await new Promise((done) => { setTimeout(done, 0); });
  assert.equal(registrations.length, 1, '行晚于 Agent 装载：attach/解析后补扫登记一次');
  assert.equal(sub.registrations.length, 0, '子代理不登记');
  engine.internals.sweepRegistrations();
  engine.internals.sweepRegistrations();
  assert.equal(registrations.length, 1, '同一 Agent 对象重复扫描幂等');

  // 行重载换对象：同 id 新对象 → 先撤旧条目再登记。
  const replacement = host.makeAgent({ id: 'late-1' });
  names.list = () => [replacement.agent];
  host.setAgentsService({
    get: (id) => (id === replacement.agent.id ? replacement.agent : undefined),
    list: names.list,
    roots: () => [replacement.agent],
    currentInitiator: () => replacement.agent,
    turnBoundaryOf: () => ({ openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } })
  });
  engine.internals.sweepRegistrations();
  assert.equal(registrations.length, 0, '换对象时先撤旧条目');
  assert.equal(replacement.registrations.length, 1, '新对象重新登记');

  // 非根名册（roots 不含该对象）不登记。
  const outsider = host.makeAgent({ id: 'outsider' });
  names.list = () => [outsider.agent];
  host.setAgentsService({
    get: (id) => (id === outsider.agent.id ? outsider.agent : undefined),
    list: names.list,
    roots: () => [],
    currentInitiator: () => outsider.agent,
    turnBoundaryOf: () => ({ openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } })
  });
  engine.internals.sweepRegistrations();
  assert.equal(outsider.registrations.length, 0, '非根名册不登记（顶层按 roots 核对）');
  dispose();
});

hostTest('G-REG-2（M3）：agents 服务缺席＝无法确认顶层 → 零登记；when 恒 false', async () => {
  const host = makeControlledHost();
  const { agent, registrations } = host.makeAgent({ id: 'no-roster' });
  // 不安装 agents 服务：ctx.get('agents') 为 undefined。
  const engine = createGoalEngine({ ctx: host.ctx, loadAnchorHub: async () => host.hub });
  const dispose = engine.attach();
  await engine.internals.resolveAnchorHub();
  await new Promise((done) => { setTimeout(done, 0); });
  host.dispatch('agent/created', { agent });
  engine.internals.sweepRegistrations();
  assert.equal(registrations.length, 0, '名册缺席：无法确认顶层，保守方向不登记');
  assert.equal(engine.when({ agent, signal: {}, modelSelection: {} }), false, '无登记亦无许可');
  dispose();
});

// ─── G-DEF 不可用定义形态（M9／R2）────────────────────────────────────────
hostTest('G-DEF-3（disposer 可用）：关闭即撤下，零定义、零指引、零许可；重开重新登记', async () => {
  const bench = makeBench({ agent: { interfaceFacts: 'disposer-only' } });
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  assert.equal(bench.registrations.length, 1, '有 disposer、无 when 的正常撤下路径：登记');
  const admitted = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(admitted.admittedFlag, true, 'when（引擎侧判定）通过；该宿主登记接口没有 when 探针');

  // 设置广播 + 关闭 → disposer 路径撤下定义。
  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  bench.engine.refreshDescriptions();
  assert.equal(bench.registrations.length, 0, '关闭即撤下：零定义');
  assert.equal(bench.engine.internals.registeredEntry(bench.agent.id), undefined, '引擎登记条目移除');
  assert.equal(bench.engine.when({ agent: bench.agent, signal: {}, modelSelection: {} }), false,
    '关闭后零许可');
  const closed = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(closed.result.sections.length, 0, '关闭后零指引');
  assertRejected(bench, { agent: bench.agent, toolSet: { admitted: [bench.engine.definition] } },
    'goal.error.disabled');

  // 重开：广播后按正常路径重新登记。
  await bench.ready();
  bench.engine.refreshDescriptions();
  assert.equal(bench.registrations.length, 1, '重开后重新登记');
  const reopened = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(reopened.admittedFlag, true, '重开后的新请求可见');
  bench.dispose();
});

hostTest('G-DEF-4a（`when` 有效＋无 disposer）：正常路径——关闭后 when 为否、定义不在清单、说明为正常文案', async () => {
  const bench = makeBench({ agent: { interfaceFacts: 'no-disposer' } });
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  await bench.engine.internals.settleDefinitionProbe();
  assert.equal(bench.registrations.length, 1, '无 disposer 但 when 可排除：仍登记（正常路径）');
  assert.equal(bench.probe.resolveCalls >= 1, true, '无 disposer 时执行一次性 when 行为探针');
  assert.equal(bench.probe.whenCalls >= 1, true, '探针实际调用 when（不是只看方法存在）');
  assert.equal(bench.engine.internals.unavailableDefinition(), false,
    '不进入不可用形态（不得出现不可用文案）');
  assert.equal(bench.engine.definition.description, TEXT.en['goal.tool.description'],
    '说明保持正常文案');
  const admitted = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(admitted.admittedFlag, true, '开启时可见');
  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  bench.engine.refreshDescriptions();
  assert.equal(bench.engine.definition.description, TEXT.en['goal.tool.description'],
    '关闭后说明仍是正常文案（when 负责可见性）');
  const closed = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(closed.admittedFlag, false, '关闭后 when 为否、定义不在清单');
  assert.equal(closed.result.sections.length, 0, '关闭后不注入');
  assertRejected(bench, { agent: bench.agent, toolSet: { admitted: [bench.engine.definition] } },
    'goal.error.disabled');
  bench.dispose();
});

hostTest('G-DEF-4b（`when` 不生效＋无 disposer）：仅顶层合资格 native 登记共享不可用定义；忽略 when 返回值也无准入/绑定/指引/写入；恢复后正常', async () => {
  const bench = makeBench({ agent: { interfaceFacts: 'no-when' } });
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  assert.equal(bench.registrations.length, 1, '顶层合资格 native 会话登记共享不可用定义');
  assert.equal(bench.engine.internals.unavailableDefinition(), true, '状态位为真');
  assert.equal(bench.engine.definition.description, TEXT.en['goal.tool.unavailable'],
    '说明为不可用文案');

  // 开/关两态：宿主调用 when 但忽略返回值 → 无准入、无绑定、无指引、零写。
  for (const manage of [true, false]) {
    seedSnapshot({ agentManageGoal: manage, agentLang: 'en' });
    const stepSignal = {};
    assert.equal(bench.engine.when({ agent: bench.agent, signal: stepSignal, modelSelection: {} }), false,
      `开关=${String(manage)}：when 一律返回 false`);
    assert.equal(bench.engine.internals.admissionFor(bench.agent, stepSignal), undefined,
      '不记许可');
    const toolSet = { admitted: [bench.engine.definition] };
    const waterfall = (bench.host.listeners.get('system-prompt/assemble') ?? []).at(-1);
    const presentation = await waterfall({ sections: [] }, {
      agent: bench.agent, scope: bench.agent, toolSet, signal: stepSignal, modelSelection: {}
    }, async () => ({ sections: [] }));
    assert.equal(presentation.sections.length, 0, '无绑定、不注入指引');
    assert.equal(bench.engine.internals.bindingFor(toolSet), undefined, '不绑定 toolSet');
    armStoppedGoal(bench, { phase: 'paused' });
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.ineligible');
    assert.equal(bench.host.goals.resumeCalls.length, 0, '零写');
    // M1：状态位真时即使旧 toolSet 绑定仍在（行重载、接口恢复竞态或注入），
    // 执行入口也拒绝——不可用定义不得取得任何写入。
    const injected = { admitted: [bench.engine.definition] };
    bench.engine.internals.bindToolSet(injected, {
      admission: { agent: bench.agent, signal: {}, authGeneration: 1,
        qualification: {}, turnStartSeq: 5, consumed: false },
      sourceAdmission: { agent: bench.agent, consumed: false }
    });
    assertRejected(bench, { agent: bench.agent, toolSet: injected }, 'goal.error.ineligible');
    assert.equal(bench.host.goals.resumeCalls.length, 0, '状态位真＋绑定仍在：零写');
  }

  // 设置广播不覆盖不可用文案。
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  bench.engine.refreshDescriptions();
  assert.equal(bench.engine.definition.description, TEXT.en['goal.tool.unavailable'],
    '跨一次设置广播仍保持不可用文案');
  assert.equal(bench.engine.internals.unavailableDefinition(), true, '状态位保持');

  // PTC 会话与子代理不登记：PTC 执行器使资格不成立。
  bench.host.setExecutor(() => new bench.host.PtcExecutorDouble());
  const ptc = bench.host.makeAgent({ id: 'ptc-1', interfaceFacts: 'no-when' });
  bench.host.setAgentsService({
    get: (id) => (id === ptc.agent.id ? ptc.agent : bench.agent),
    currentInitiator: () => bench.host.currentInitiator,
    turnBoundaryOf: () => bench.host.boundary
  });
  bench.host.dispatch('agent/created', { agent: ptc.agent });
  assert.equal(ptc.registrations.length, 0, 'PTC 会话不登记（PTC 两份清单不可见）');
  bench.host.setExecutor(() => new bench.host.hub.nativeExecutor.NativeToolExecutor());

  // 接口恢复：when 恢复 → 状态位置假、恢复说明与指引。
  bench.agent.ctx.tools.resolve = async () => ({});
  bench.agent.ctx.tools.definitions = () => [];
  bench.agent.ctx.tools.executable = () => undefined;
  bench.engine.refreshDescriptions();
  await bench.engine.internals.settleDefinitionProbe();
  assert.equal(bench.engine.internals.unavailableDefinition(), false, '接口恢复 → 状态位假');
  assert.equal(bench.engine.definition.description, TEXT.en['goal.tool.description'],
    '恢复正常说明');
  bench.host.setAgentsService({
    get: (id) => (id === bench.agent.id ? bench.agent : undefined),
    currentInitiator: () => bench.host.currentInitiator,
    turnBoundaryOf: () => bench.host.boundary
  });
  const recovered = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(recovered.admittedFlag, true, '恢复后新请求取得许可');
  assert.ok(recovered.result.sections.some((s) => s.name === 'async-tools:goal-continuation'),
    '恢复后重新注入指引');
  bench.dispose();
});

hostTest('G-DEF-4c（`when` 被调用但返回值被忽略＋无 disposer）：行为探针判为不可用形态；与不调用 when 同为零许可/零绑定/零指引/零写', async () => {
  const bench = makeBench({ agent: { interfaceFacts: 'ignores-when' } });
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  await bench.engine.internals.settleDefinitionProbe();
  // 探针用宿主 resolve 实际求值 when：宿主调用它却仍把定义放进准入视图。
  assert.equal(bench.probe.resolveCalls >= 1, true, '探针经宿主 resolve 取 toolSet');
  assert.equal(bench.probe.whenCalls >= 1, true, '宿主确实调用了 when（不是完全不调用）');
  assert.equal(bench.engine.internals.unavailableDefinition(), true,
    '调用却忽略 when → 不可排除，进入不可用形态');
  assert.equal(bench.engine.definition.description, TEXT.en['goal.tool.unavailable'],
    '说明写不可用文案');
  assert.equal(bench.registrations.length, 1, '共享不可用定义保留（无撤下句柄）');

  for (const manage of [true, false]) {
    seedSnapshot({ agentManageGoal: manage, agentLang: 'en' });
    const stepSignal = {};
    assert.equal(bench.engine.when({ agent: bench.agent, signal: stepSignal, modelSelection: {} }), false,
      `开关=${String(manage)}：状态位门禁一律返回 false`);
    assert.equal(bench.engine.internals.admissionFor(bench.agent, stepSignal), undefined, '不记许可');
    const toolSet = { admitted: [bench.engine.definition] };
    const waterfall = (bench.host.listeners.get('system-prompt/assemble') ?? []).at(-1);
    const presentation = await waterfall({ sections: [] }, {
      agent: bench.agent, scope: bench.agent, toolSet, signal: stepSignal, modelSelection: {}
    }, async () => ({ sections: [] }));
    assert.equal(presentation.sections.length, 0, '无绑定、不注入指引');
    assert.equal(bench.engine.internals.bindingFor(toolSet), undefined, '不绑定 toolSet');
    armStoppedGoal(bench, { phase: 'paused' });
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.ineligible');
    assert.equal(bench.host.goals.resumeCalls.length, 0, '零写');
  }

  // M1：状态位真＋注入绑定仍在 → 执行入口门禁拒绝零写。
  const injected = { admitted: [bench.engine.definition] };
  bench.engine.internals.bindToolSet(injected, {
    admission: { agent: bench.agent, signal: {}, authGeneration: 1,
      qualification: {}, turnStartSeq: 5, consumed: false },
    sourceAdmission: { agent: bench.agent, consumed: false }
  });
  assertRejected(bench, { agent: bench.agent, toolSet: injected }, 'goal.error.ineligible');
  assert.equal(bench.host.goals.resumeCalls.length, 0, '注入绑定也不得写入');

  // PTC：忽略 when 的宿主同样不向 PTC 会话登记（资格链排除）。
  bench.host.setExecutor(() => new bench.host.PtcExecutorDouble());
  const ptc = bench.host.makeAgent({ id: 'ptc-ignore', interfaceFacts: 'ignores-when' });
  bench.host.setAgentsService({
    get: (id) => (id === ptc.agent.id ? ptc.agent : bench.agent),
    currentInitiator: () => bench.host.currentInitiator,
    turnBoundaryOf: () => bench.host.boundary
  });
  bench.host.dispatch('agent/created', { agent: ptc.agent });
  await bench.engine.internals.settleDefinitionProbe();
  assert.equal(ptc.registrations.length, 0, 'PTC 会话不登记（不可用定义也不得暴露给 PTC）');
  bench.dispose();
});

hostTest('G-DEF-4d（无 disposer＋忽略 when＋探针抛错/超时）：fail-closed 进入不可用形态，零许可/零绑定/零指引/零写', async () => {
  for (const [facts, label] of [
    ['ignores-when-error', '探针抛错'],
    ['ignores-when-hang', '探针超时']
  ]) {
    const bench = makeBench({ agent: { interfaceFacts: facts } });
    if (facts === 'ignores-when-hang') {
      bench.engine.internals.setDefinitionProbeTimeoutForTests(10);
    }
    await bench.ready();
    bench.host.dispatch('agent/created', { agent: bench.agent });
    await bench.engine.internals.settleDefinitionProbe();
    assert.equal(bench.probe.resolveCalls >= 1, true, `${label}：探针确实运行`);
    await assertUnavailableShape(bench, label);
    bench.dispose();
  }
});

hostTest('G-DEF-4e（无 disposer＋忽略 when＋探针返回不可解析）：fail-closed 进入不可用形态，零写', async () => {
  const bench = makeBench({ agent: { interfaceFacts: 'ignores-when-odd' } });
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  await bench.engine.internals.settleDefinitionProbe();
  assert.equal(bench.probe.resolveCalls >= 1, true, '探针确实运行');
  await assertUnavailableShape(bench, '探针返回不可解析');
  bench.dispose();
});

hostTest('G-DEF-4f（恢复探测失败）：维持不可用；恢复探测成功返回 false 才恢复正常路径', async () => {
  // 初始探针失败 → fail-closed 进入不可用；之后的恢复探测失败/不可解析必须继续
  // 维持不可用（旧实现 fail-open 时初始就可用，本锚在旧实现上红）。
  const bench = makeBench({ agent: { interfaceFacts: 'ignores-when-error' } });
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  await bench.engine.internals.settleDefinitionProbe();
  assert.equal(bench.probe.resolveCalls >= 1, true, '初始探针已运行并抛错');
  await assertUnavailableShape(bench, '初始探针抛错');

  // 恢复探测失败（宿主 resolve 抛错）：不得回退为可用。
  bench.agent.ctx.tools.resolve = async () => { throw new Error('recovery probe exploded'); };
  bench.engine.refreshDescriptions();
  await bench.engine.internals.settleDefinitionProbe();
  await assertUnavailableShape(bench, '恢复探测抛错');

  // 恢复探测返回不可解析：同样维持不可用。
  bench.agent.ctx.tools.resolve = async () => 'not-a-toolset';
  bench.engine.refreshDescriptions();
  await bench.engine.internals.settleDefinitionProbe();
  await assertUnavailableShape(bench, '恢复探测返回不可解析');

  // 恢复探测成功且明确返回 false（when 生效）→ 恢复正常说明与许可。
  bench.agent.ctx.tools.resolve = async () => ({ admitted: [], dispose() {} });
  bench.engine.refreshDescriptions();
  await bench.engine.internals.settleDefinitionProbe();
  assert.equal(bench.engine.internals.unavailableDefinition(), false, '恢复成功：状态位假');
  assert.equal(bench.engine.definition.description, TEXT.en['goal.tool.description'],
    '恢复正常说明');
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  const recovered = await bench.admit({ admitted: [bench.engine.definition] });
  assert.equal(recovered.admittedFlag, true, '恢复后取得许可');
  assert.ok(recovered.result.sections.some((s) => s.name === 'async-tools:goal-continuation'),
    '恢复后重新注入指引');
  bench.dispose();
});

hostTest('G-RECONCILE（R5）：文档已写、reconcile 未到 → 无工具、无许可；reconcile 后清链；哨兵不可读不影响装载', async () => withIsolatedConfigState(async () => {
  const bench = makeBench();
  const dir = mkdtempSync(join(tmpdir(), 'dsh-goal-doc-'));
  const docPath = join(dir, 'dsh.yml');
  writeFile(docPath, '- id: async-tools-host\n  agentManageGoal: false\n');
  const liveConfig = { agentManageGoal: false };
  const wiringListeners = new Map();
  const wiringCtx = {
    on: (name, fn) => {
      wiringListeners.set(name, fn);
      return () => { wiringListeners.delete(name); };
    },
    get: (name) => (name === 'configEditor' ? { documentPath: docPath } : undefined),
    logger: undefined
  };
  wiringCtx[Symbol.for('cordis.entry')] = { options: { id: 'async-tools-host' } };
  const wiring = attachSnapshotSource(wiringCtx, liveConfig);
  try {
    await bench.engine.internals.resolveAnchorHub();
    assert.equal(bench.engine.internals.readAuthorization().state, 'off', '首播按活值 off');
    // 用户已在设置侧写盘 true，reconcile 未到：哨兵观察到新值 → 开链 → unknown。
    writeFile(docPath, '- id: async-tools-host\n  agentManageGoal: true\n');
    let raced = false;
    for (let i = 0; i < 40 && !raced; i += 1) {
      await new Promise((done) => { setTimeout(done, 25); });
      raced = bench.engine.internals.readAuthorization().state === 'unknown';
    }
    assert.equal(raced, true, '文档已写、reconcile 未到 → 在途链 → unknown');
    const toolSet = { admitted: [bench.engine.definition] };
    const admitted = await bench.admit(toolSet);
    assert.equal(admitted.admittedFlag, false, '窗口内新请求无工具');
    assert.equal(admitted.result.sections.length, 0, '窗口内无指引');
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.authorizationUnknown');
    // reconcile 落地（宿主提交生效）→ 清链 → 按新值。
    liveConfig.agentManageGoal = true;
    seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
    assert.equal(bench.engine.internals.readAuthorization().state, 'on', 'reconcile 后清链按新值');
    assert.equal(bench.host.goals.resumeCalls.length, 0, '窗口内零写');
  } finally {
    wiring.dispose();
    clearSnapshot();
    clearPendingAgentManageGoal();
  }
  // 哨兵不可读（无 configEditor）不影响装载，只把该窗口登记为未覆盖。
  const noSentinel = attachSnapshotSource({ on: () => () => {}, get: () => undefined, logger: undefined },
    { agentManageGoal: false });
  try {
    assert.equal(noSentinel.seeded, true, '哨兵不可读不影响装载');
  } finally {
    noSentinel.dispose();
    clearSnapshot();
    clearPendingAgentManageGoal();
  }
}));

hostTest('G7b：状态面与 CAS 面——四种不可继续、宿主抛错默认结果未知、无目标', async () => {
  const bench = makeBench();
  await bench.ready();
  bench.host.boundary = { openTurnStartSeq: 9, lastStepBoundary: { kind: 'start', seq: 9 } };
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);

  // 无目标 → stale（期待值无从匹配）。会话先落一次 goal/change（暂停相的
  // 权威载体在场），回合起点晚于它。
  bench.session.append('goal/change',
    { operation: 'pause', goal: { id: 'goal-1', revision: 1 } }); // seq=0
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.stale');

  // view 级判据是本包写前自有码 → 确定拒绝；宿主 resume 抛错（GoalError
  // INVALID_TRANSITION/STALE 与普通异常 alike）无可信分段错误来源
  //（dsh-goal:860-879 append→emit 可抛；同类同码不证出处）→ 默认一律
  // resultUnknown（G22 详测）；坏回执同（allowWriteAttempt：调用已发生）。
  const cases = [
    [{ phase: 'complete' }, 'goal.error.notResumable'],
    [{ phase: 'blocked' }, 'goal.error.notResumable'],
    [{ phase: 'active', activation: 'armed' }, 'goal.error.notResumable'],
    [{ phase: 'active', activation: 'disarmed', rounds: 10, max: 10 }, 'goal.error.notResumable'],
    [{ phase: 'paused', staleRef: true }, 'goal.error.unconfirmed'],
    [{ phase: 'paused', transition: true }, 'goal.error.unconfirmed'],
    [{ phase: 'paused', serviceBoom: true }, 'goal.error.unconfirmed'],
    [{ phase: 'paused', noReceipt: true }, 'goal.error.unconfirmed']
  ];
  for (const [index, [shape, reasonKey]] of cases.entries()) {
    armStoppedGoal(bench, {
      phase: shape.phase,
      activation: shape.activation,
      rounds: shape.rounds,
      max: shape.max
    });
    // 许可在同一请求内消费一次：每个宿主写入尝试用新的步骤 toolSet（同一工具
    // 清单内的模型重试在宿主层是新的请求，重新组稿即重新取得许可）。
    const set = { admitted: [bench.engine.definition] };
    await bench.admit(set);
    bench.host.goals.nextError = shape.transition === true
      ? new bench.host.OfficialGoalError('goal resume has an invalid transition', 'GOAL_INVALID_TRANSITION')
      : shape.staleRef === true
        ? new bench.host.OfficialGoalError('goal ref is stale', 'GOAL_STALE_REF')
        : shape.serviceBoom === true
          // 非 GoalError 的意外异常（如投影失败）＝服务面故障，不冒充期待值过期。
          ? new Error('projection pipeline exploded')
          : undefined;
    if (shape.noReceipt === true) {
      bench.host.goals.resume = () => null;
    }
    // 宿主抛错三腿（staleRef/transition/serviceBoom）真实进入过 resume（替身
    // 入口先计数再注入），与 noReceipt 同属「宿主确已收到调用」的 unconfirmed
    // 形态——不再按零写入断言（计数偏低源于注入先于计数）。
    try {
      assertRejected(bench, { agent: bench.agent, toolSet: set }, reasonKey,
        { allowWriteAttempt: reasonKey === 'goal.error.unconfirmed' });
    } catch (failure) {
      failure.message = `case#${String(index)} ${JSON.stringify(shape)}: ${failure.message}`;
      throw failure;
    }
    delete bench.host.goals.resume;
  }

  // 成功路径保留已用轮次（同 ID 同修订）。
  armStoppedGoal(bench, { phase: 'paused', revision: 4 });
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 4 } }, { agent: bench.agent, toolSet });
  assert.deepEqual(
    bench.host.goals.resumeCalls.at(-1).ref, { id: 'goal-1', revision: 4 }, 'CAS 用模型期待值');
  assert.equal(value.goal.roundsStarted, 3, '已用轮次保留');
  assert.equal(value.activation, 'armed', '继续后武装');
});

// ─── G22 写入结果分类（GOAL-RESULT-UNKNOWN）───────────────────────────────
// 替身形制记录（G22⑫ 实现注）：本组采用**纯替身**形制——受控
// OfficialGoalService 升级为宿主 commit 同形（expectCurrent CAS 写前拒；
// 提交＝修订+1＋追加 goal/change 事件＋commitCount 计数，与 dsh-goal
//:860-879 一致：append:867 已提交 →:879 goal/changed emit 可由用例**后置**注入
// 抛错）；另经 hostTest 准入检查装载的**真实 dsh-goal GoalError 类**做同形对照
//（同类同码不证出处）。未构造真实 GoalService 实例（需完整 cordis 基座）；
// 原生 get_goal 派发核对与真实服务腿随实机验证。回合事件落在
// 替身事件数组内（pause@0＝暂停锚、turn/start@1＝回合起点，边界取其序），
// 不手设悬空边界。进入 resume 与实际提交分列统计（resumeCalls／commitCount）。
// 「真实派发」腿用 rc.5 dsh-tools 的 ToolExecutionPipeline 分阶段
//（prepare→dispatch→complete，最小 ctx 只提供 waterfall 回退、空守卫与空
// 观察者）跑本包定义，核对模型侧结果（宿主派发后置校验 pipeline:707-728）。
hostTest('G22：写前自有码确定拒绝；宿主抛错/坏回执/组装失败一律结果未知＋不重试＋真实派发', async () => {
  /** 暂停形公共台：pause@0（锚）＋turn/start@1（回合起点，在数组内）。 */
  const makePausedBench = async (revision = 2) => {
    const bench = makeBench();
    await bench.ready();
    bench.session.append('goal/change',
      { operation: 'pause', goal: { id: 'goal-1', revision } }); // seq=0（暂停锚）
    armStoppedGoal(bench, { phase: 'paused', revision });
    openTurnAt(bench); // turn/start@1（回合起点，边界取其序）
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    return { bench, toolSet };
  };
  /** 坏回执包装：记录进入调用（与提交分列）后返回指定坏值。 */
  const receiptOverride = (bench, receipt) => {
    bench.host.goals.resume = (agent, ref) => {
      bench.host.goals.resumeCalls.push({ agentId: agent.id, ref });
      return receipt;
    };
  };

  // ① 写前自有码（调用宿主之前自抛）：disabled／unavailable（goals.get 失败）
  // 两键零进入 resume；notResumable/stale 族由 G7b 锁定，ToolArgsError/资格族
  // 由 G4/G8。关闭后旧请求的许可保留（G6／G-PERMIT-5），因此 disabled 腿必须用
  // 关闭后的新组稿（无许可），不能拿关闭前的旧 toolSet。
  {
    const { bench } = await makePausedBench();
    seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
    const offToolSet = { admitted: [bench.engine.definition] };
    await bench.admit(offToolSet);
    assertRejected(bench, { agent: bench.agent, toolSet: offToolSet }, 'goal.error.disabled');
    await bench.ready();
    // 重播快照后重新组稿取得新许可（许可按请求，不是按授权代比较）。
    const toolSet2 = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet2);
    const originalGet = bench.host.goals.get;
    bench.host.goals.get = () => { throw new Error('goals.get exploded'); };
    assertRejected(bench, { agent: bench.agent, toolSet: toolSet2 }, 'goal.error.unavailable');
    assert.equal(bench.host.goals.resumeCalls.length, 0, '① 写前自有码零进入 resume');
    bench.host.goals.get = originalGet;
  }

  // ⑨ append-后-emit 注入抛错：提交面完成（事件已追加、修订已递增）后抛 →
  // resultUnknown；核对指引（goal.error.unconfirmed 文案含 get_goal）随错误
  // 到达模型；服务面实读证目标实际已续。实读走替身 goals.get（服务面），不是
  // 原生 get_goal 工具派发——后者＝真机腿。期待值须与视图修订一致，替身
  // CAS 才真正走到提交（缺省修订 1 会被写前拒、整腿退化）。
  {
    const { bench, toolSet } = await makePausedBench(2);
    const originalResume = bench.host.goals.resume.bind(bench.host.goals);
    bench.host.goals.resume = (agent, ref) => {
      originalResume(agent, ref); // 宿主 commit：事件追加＋修订递增（append 已提交）
      throw new Error('goal/changed listener exploded'); // 对应 :879 的 emit 抛错
    };
    const error = assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.unconfirmed',
      { allowWriteAttempt: true, expected: { id: 'goal-1', revision: 2 } });
    assert.ok(error.message.includes('get_goal'), '⑨ 模型收到 get_goal 核对指引');
    const events = bench.session.snapshotEvents();
    assert.equal(events[2]?.data?.operation, 'resume',
      '⑨ 后置注入前已追加 goal/change 事件（提交先于 emit 抛）');
    const after = bench.host.goals.get(bench.agent);
    assert.equal(after.revision, 3, '⑨ 修订已递增（2→3）');
    assert.equal(after.phase, 'active', '⑨ 服务面实读：目标实际已续（不被报成确定拒绝）');
    assert.equal(after.activation, 'armed', '⑨ 实际状态：已武装');
    // ⑪ 不重试：结果未知后零补偿写入（同步与异步窗口后各核一次）。
    assert.equal(bench.host.goals.resumeCalls.length, 1, '⑪ 恰一次进入 resume（不自动重试）');
    assert.equal(bench.host.goals.commitCount, 1, '⑪ 恰一次实际提交');
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(bench.host.goals.resumeCalls.length, 1, '⑪ 异步窗口后仍零重试');
  }

  // ⑩ resultUnknown 腿：普通异常／坏回执（含 {}、数组、字段类型错——插件内
  // 先拦，不流入宿主派发后置校验 pipeline:707-728 的通用 ToolOutputError）／
  // 组装失败；对照：合法回执仍成功。宿主独有后置故障（合法输出之后）不在
  // 本插件分类面，另行由宿主语义承接。
  {
    // 普通异常：即便「看似写前」（替身 nextError 先抛、零提交），宿主无可信
    // 分段错误来源 → 一律结果未知（分类不看错误形状）。
    {
      const { bench, toolSet } = await makePausedBench();
      bench.host.goals.nextError = new Error('ordinary host failure');
      assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.unconfirmed',
        { allowWriteAttempt: true, expected: { id: 'goal-1', revision: 2 } });
      assert.equal(bench.host.goals.resumeCalls.length, 1, '⑩ 普通异常腿：恰一次进入 resume');
      assert.equal(bench.host.goals.commitCount, 0, '⑩ 普通异常腿：零提交');
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      assert.equal(bench.host.goals.resumeCalls.length, 1, '⑩ 普通异常腿：异步窗口后零自动重试');
    }
    // 坏回执诸形（判据与输出 schema 同约束）：非对象／空对象／数组／字段类型错
    //（revision 字符串、roundsStarted 字符串、objective 对象）／枚举外（phase、
    // activation）／blockedReason 形状错（含 null）／读属性即抛／带状态 getter
    // 初读即坏。全部插件内拦下，零提交。
    const validReceipt = { id: 'goal-1', revision: 3, objective: 'ship the thing', phase: 'active',
      roundsStarted: 3, maxGoalRounds: 10, activation: 'armed' };
    let mutatingReads = 0;
    const badReceipts = [
      ['非对象', 'not-a-receipt'], ['空对象', {}], ['数组', []],
      ['revision 字符串', { id: 'goal-1', revision: '2', phase: 'active' }],
      ['objective 对象', { ...validReceipt, objective: {} }],
      ['phase 枚举外', { ...validReceipt, phase: 'weird' }],
      ['activation 枚举外', { ...validReceipt, activation: 'unknown' }],
      ['roundsStarted 字符串', { ...validReceipt, roundsStarted: '3' }],
      ['blockedReason 形状错', { ...validReceipt, blockedReason: { code: 7 } }],
      ['blockedReason null', { ...validReceipt, blockedReason: null }],
      ['读属性即抛', new Proxy({}, { get() { throw new Error('poisoned receipt'); } })],
      ['带状态 getter 初读即坏', { ...validReceipt,
        get objective() { mutatingReads += 1; return mutatingReads === 1 ? {} : 'ship the thing'; } }]
    ];
    for (const [label, receipt] of badReceipts) {
      const { bench, toolSet } = await makePausedBench();
      receiptOverride(bench, receipt);
      assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.unconfirmed',
        { allowWriteAttempt: true, expected: { id: 'goal-1', revision: 2 } });
      assert.equal(bench.host.goals.resumeCalls.length, 1, `⑩ 坏回执恰一次进入（${label}）`);
      assert.equal(bench.host.goals.commitCount, 0, `⑩ 坏回执零提交（${label}）`);
    }
    assert.equal(mutatingReads, 1, '⑩ 带状态 getter：初读即坏即拦，不读第二次去凑合法值');
    // 对照：合法回执仍成功（修订+1、提交恰一次）。
    {
      const { bench, toolSet } = await makePausedBench(2);
      const value = bench.engine.execute(
        { expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
      assert.equal(value.goal.phase, 'active', '⑩-对照 合法回执仍成功');
      assert.equal(value.goal.revision, 3, '⑩-对照 提交后修订+1');
      assert.equal(bench.host.goals.commitCount, 1, '⑩-对照 恰一次提交');
    }
  }

  // 写前独立比较（022 前缺项）：原始 expected 与实读视图
  // ID／修订不符＝本包写前确定拒绝（resume 零次、零写）；相符仍把原始
  // expected 原样交宿主 CAS——宿主 CAS 仍生效正例（提交成功、ref 原样）。
  // 只传错误 ID／只传陈旧修订分腿；期待值 {goal-1, revision 1} 对视图
  // {goal-1, revision 2}。
  {
    // 只传陈旧修订（id 相符、revision 过期）→ goal.error.stale 写前拒。
    {
      const { bench, toolSet } = await makePausedBench(2);
      assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.stale',
        { expected: { id: 'goal-1', revision: 1 } });
      assert.equal(bench.host.goals.resumeCalls.length, 0, '陈旧修订：resume 零次（写前拒）');
      assert.equal(bench.host.goals.commitCount, 0, '陈旧修订：零写');
    }
    // 只传错误 ID（revision 相符、id 指向别的目标）→ goal.error.stale 写前拒。
    {
      const { bench, toolSet } = await makePausedBench(2);
      assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.stale',
        { expected: { id: 'goal-other', revision: 2 } });
      assert.equal(bench.host.goals.resumeCalls.length, 0, '错误 ID：resume 零次（写前拒）');
      assert.equal(bench.host.goals.commitCount, 0, '错误 ID：零写');
    }
    // 宿主 CAS 仍生效正例：匹配值按原始参数交宿主——提交成功且 ref 原样
    //（写前比较通过后不换修订、不替模型改值）。
    {
      const { bench, toolSet } = await makePausedBench(2);
      bench.engine.execute(
        { expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
      assert.deepEqual(bench.host.goals.resumeCalls[0].ref,
        { id: 'goal-1', revision: 2 }, '匹配值按原始参数交宿主 CAS（原样）');
      assert.equal(bench.host.goals.commitCount, 1, '宿主 CAS 正例：恰一次提交');
    }
  }

  // ⑫ 真 GoalError 同形对照（同类同码不证出处）：提交完成后抛真实 dsh-goal
  // GoalError（宿主类身份）→ 仍结果未知——分类不 keyed on 错误类。
  {
    const { GoalError: RealGoalError } = await import('@deepseek-ai/dsh-goal');
    const { bench, toolSet } = await makePausedBench(2);
    const originalResume = bench.host.goals.resume.bind(bench.host.goals);
    bench.host.goals.resume = (agent, ref) => {
      originalResume(agent, ref);
      throw new RealGoalError('goal ref is stale', 'GOAL_STALE_REF');
    };
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.unconfirmed',
      { allowWriteAttempt: true, expected: { id: 'goal-1', revision: 2 } });
    assert.equal(bench.host.goals.commitCount, 1, '⑫ 提交已完成（真类抛错不改分类）');
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(bench.host.goals.resumeCalls.length, 1, '⑫ 不自动重试');
  }

  // —— 真实派发：装置为模块级 realDispatch（G24-e 复用同一装置）。——
  {
    const args = { expected: { id: 'goal-1', revision: 2 } };
    const unconfirmed = TEXT.en['goal.error.unconfirmed'];
    // 坏回执（{}）：模型侧 isError、文案＝词典原文（含 get_goal 核对指引）、无
    // 宿主 ToolOutputError 身份——插件内先拦，残缺值未流入后置校验；恰一次进入。
    {
      const { bench, toolSet } = await makePausedBench(2);
      receiptOverride(bench, {});
      const result = await realDispatch(bench, toolSet, args);
      assert.equal(result.isError, true, '真实派发：坏回执以错误结果到达模型');
      assert.equal(result.error.message, unconfirmed, '真实派发：模型收到 goal.error.unconfirmed 原文（含 get_goal）');
      assert.deepEqual(result.content, [{ type: 'text', text: `Error: ${unconfirmed}` }],
        '真实派发：内容块即错误文案');
      assert.equal(result.error.info, undefined, '真实派发：无 ToolOutputError 身份（未流入后置校验）');
      assert.equal(bench.host.goals.resumeCalls.length, 1, '真实派发：恰一次调用');
      assert.equal(bench.host.goals.commitCount, 0, '真实派发：坏回执零提交');
    }
    // 对照：合法回执仍成功——宿主输出校验通过、值与渲染在场、恰一次提交。
    {
      const { bench, toolSet } = await makePausedBench(2);
      const result = await realDispatch(bench, toolSet, args);
      assert.equal(result.isError, false, '真实派发：合法回执成功');
      assert.equal(result.value.goal.revision, 3, '真实派发：值＝提交后视图（修订+1）');
      assert.equal(result.value.activation, 'armed', '真实派发：已武装');
      assert.deepEqual(JSON.parse(result.content[0].text), result.value, '真实派发：渲染＝值');
      assert.equal(bench.host.goals.commitCount, 1, '真实派发：恰一次提交');
    }
    // 判别力对照（宿主事实锚）：坏回执若未被拦下、以 goalValue({}) 的残缺值
    // 返回，宿主后置校验给的是通用 ToolOutputError（无 get_goal 指引）——这
    // 正是插件内先拦的理由。宿主在工具返回之后独有的故障（输出快照／渲染／
    // 呈现投影失败，pipeline:709-728）即属此类，发生在本包分类面之外。
    {
      const { bench } = await makePausedBench(2);
      const leaky = { ...bench.engine.definition,
        execute: () => ({ goal: { id: undefined, revision: undefined, objective: undefined,
          phase: undefined, roundsStarted: undefined, maxGoalRounds: undefined }, activation: undefined }) };
      const result = await realDispatch(bench, { admitted: [leaky] }, args);
      assert.equal(result.isError, true, '残缺值到达宿主后置校验 → 错误结果');
      assert.equal(result.error.info?.name, 'ToolOutputError', '宿主给的是 ToolOutputError（INVALID_TOOL_OUTPUT）');
      assert.equal(result.error.info?.code, 'INVALID_TOOL_OUTPUT', '宿主错误码');
      assert.equal(result.error.message.includes('get_goal'), false, '宿主通用错误不带 get_goal 指引');
      assert.equal(result.error.message.includes('unconfirmed'), false, '也不是本包的 unconfirmed 文案');
    }
    // 带状态 getter 对照：objective 初读字符串、再读对象；phase
    // 初读 active、再读枚举外。快照每字段只读一次 → 判读与组装同值：输出＝初
    // 读值、过宿主校验、零通用输出错误。反例：先校验源回执、再重读组装——判读
    // 吃初读、组装吃再读，`{objective:{}, phase:'weird'}` 出界，抛 ToolOutputError。
    {
      const { bench, toolSet } = await makePausedBench(2);
      const baseReceipt = { id: 'goal-1', revision: 3, objective: 'ship the thing', phase: 'active',
        roundsStarted: 3, maxGoalRounds: 10, activation: 'armed' };
      let objectiveReads = 0;
      let phaseReads = 0;
      receiptOverride(bench, {
        ...baseReceipt,
        get objective() { objectiveReads += 1; return objectiveReads === 1 ? 'ship the thing' : { poisoned: true }; },
        get phase() { phaseReads += 1; return phaseReads === 1 ? 'active' : 'weird'; }
      });
      const result = await realDispatch(bench, toolSet, args);
      assert.equal(result.isError, false, '真实派发：带状态 getter 的回执按初读快照成功，不出界');
      assert.equal(result.error, undefined, '真实派发：无宿主 ToolOutputError');
      assert.equal(result.value.goal.objective, 'ship the thing', '输出 objective＝初读值');
      assert.equal(result.value.goal.phase, 'active', '输出 phase＝初读值');
      assert.equal(objectiveReads, 1, 'objective 只读一次（判读与组装同一快照）');
      assert.equal(phaseReads, 1, 'phase 只读一次');
      assert.deepEqual(JSON.parse(result.content[0].text), result.value, '真实派发：渲染＝值');
    }
    // 初读即坏的 getter：不读第二次去凑合法值——按结果未确认拦下，宿主侧无
    // 通用输出错误（与上例同一条宿主管线）。
    {
      const { bench, toolSet } = await makePausedBench(2);
      let reads = 0;
      receiptOverride(bench, { id: 'goal-1', revision: 3, objective: 'ship the thing', phase: 'active',
        roundsStarted: 3, maxGoalRounds: 10, activation: 'armed',
        get objective() { reads += 1; return reads === 1 ? {} : 'ship the thing'; } });
      const result = await realDispatch(bench, toolSet, args);
      assert.equal(result.isError, true, '真实派发：初读即坏 → 错误结果');
      assert.equal(result.error.message, unconfirmed, '真实派发：本包 unconfirmed 原文（非宿主通用错误）');
      assert.equal(result.error.info, undefined, '真实派发：无 ToolOutputError 身份');
      assert.equal(reads, 1, '初读即坏不再读第二次');
    }
  }
});

// ─── G8 写前自检次序 ──────────────────────────────────────────────────────
hostTest('G8：写前自检——PTC 嵌套、无绑定、异 Agent、身份类、回合边界', async () => {
  const bench = makeBench();
  await bench.ready();
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);
  armStoppedGoal(bench);

  // PTC 嵌套（exec.parent 在场）→ ineligible（第三拒绝点）。
  assertRejected(bench,
    { agent: bench.agent, toolSet, parent: { callId: 'outer' } }, 'goal.error.ineligible');
  // 无 toolSet / 未绑定的 toolSet → ineligible。
  assertRejected(bench, { agent: bench.agent }, 'goal.error.ineligible');
  assertRejected(bench, { agent: bench.agent, toolSet: { admitted: [] } }, 'goal.error.ineligible');
  // 异 Agent 的绑定 → ineligible。
  const other = bench.host.makeAgent({ id: 'agent-2' });
  assertRejected(bench, { agent: other.agent, toolSet }, 'goal.error.ineligible');
  // 子代理执行 → ineligible。
  const sub = bench.host.makeAgent({ id: 'sub-2', subagent: true });
  bench.host.setAgentsService({
    get: (id) => (id === sub.agent.id ? sub.agent : bench.agent),
    currentInitiator: () => bench.host.currentInitiator,
    turnBoundaryOf: () => bench.host.boundary
      ?? { openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } }
  });
  assertRejected(bench, { agent: sub.agent, toolSet }, 'goal.error.ineligible');

  // 驱动窗口：非当前发起者 / 状态非 running → ineligible，零写入。
  bench.host.currentInitiator = sub.agent;
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.ineligible');
  bench.host.currentInitiator = bench.agent;
  const realStatus = bench.agent.status;
  bench.agent.status = 'disposed';
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.ineligible');
  bench.agent.status = realStatus;

  // 会话类身份不符 → ineligible（M7：原 combinationUnsupported 键删除，四处
  // 改抛 ineligible）。
  class ForeignSession {}
  const realSession = bench.agent.session;
  bench.agent.session = new ForeignSession();
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.ineligible');
  bench.agent.session = realSession;

  // goals 服务非官方类 → ineligible（隐藏判据运行期复核：经真实行上下文解析到
  // 的服务不是官方 GoalService 实例）。
  const realRowGet = bench.host.rowCtx.get;
  bench.host.rowCtx.get = (name) => (name === 'goals'
    ? { get: () => undefined, resume: () => ({}) }
    : realRowGet(name));
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.ineligible');
  bench.host.rowCtx.get = realRowGet;

  // 回合边界：无开放回合 / 步骤已结束 → newTurnRequired。
  await bench.ready();
  const toolSet2 = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet2);
  bench.host.dispatch('agent/created', { agent: bench.agent }); // 先登记（执行证据捕获腿）
  armStoppedGoal(bench, { phase: 'paused' });
  bench.host.boundary = { openTurnStartSeq: null, lastStepBoundary: { kind: 'end', seq: 8 } };
  assertRejected(bench, { agent: bench.agent, toolSet: toolSet2 }, 'goal.error.newTurnRequired');
  bench.host.boundary = { openTurnStartSeq: 9, lastStepBoundary: { kind: 'end', seq: 9 } };
  assertRejected(bench, { agent: bench.agent, toolSet: toolSet2 }, 'goal.error.newTurnRequired');

  // 严格参数在执行链内同样拒绝（action 形态）。
  bench.host.boundary = { openTurnStartSeq: 9, lastStepBoundary: { kind: 'start', seq: 9 } };
  const successSet = { admitted: [bench.engine.definition] };
  await bench.admit(successSet);
  let argError;
  try {
    bench.engine.execute(
      { expected: { id: 'goal-1', revision: 1 }, action: 'resume' },
      { agent: bench.agent, toolSet: successSet });
  } catch (error) {
    argError = error;
  }
  assert.ok(argError?.name === 'ToolArgsError', '未知字段 → ToolArgsError');
  assert.equal(bench.host.goals.resumeCalls.length, 0, '参数拒绝零写入');

  // 调用证据捕获：成功执行把 exec.token/callId 记入绑定。
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 1 } },
    { agent: bench.agent, toolSet: successSet, token: 'tok-1', callId: 'call-9' });
  assert.ok(value.goal.phase === 'active', '成功执行（证据捕获用例）');
  assert.deepEqual(bench.engine.internals.bindingFor(successSet).lastCall,
    { token: 'tok-1', callId: 'call-9' }, '绑定记录捕获本次调用的 token/callId');
});

// ─── G9 组稿 waterfall ────────────────────────────────────────────────────
hostTest('G9：组稿绑定与指引段——准入同一性、失效安全、落位', async () => {
  const bench = makeBench();
  await bench.ready();

  // 定义不在准入视图 → 无段、无绑定。
  const empty = { admitted: [] };
  const emptyResult = await bench.admit(empty);
  assert.equal(emptyResult.admittedFlag, true, 'when 通过（资格成立）');
  assert.equal(emptyResult.result.sections.length, 0, '准入视图无本定义 → 不注入');
  assertRejected(bench, { agent: bench.agent, toolSet: empty }, 'goal.error.ineligible');

  // 正常组稿：段名与两行文本；落位用**真实内层段**断言——三形态：
  // ① token-guidance 在前、agent-discipline 在后 → 目标段在两者之后（末位）；
  // ② agent-discipline 在前、token-guidance 在后 → 目标段仍在 token 之后；
  // ③ 两锚段都不在场 → 追加末位。
  const toolSet = { admitted: [bench.engine.definition] };
  const mkSection = (name) => ({ name, text: `body of ${name}` });
  const ordered = await bench.admit(toolSet, [
    mkSection('async-tools:token-guidance'), mkSection('async-tools:agent-discipline')
  ]);
  let names = ordered.result.sections.map((s) => s.name);
  assert.deepEqual(names, ['async-tools:token-guidance', 'async-tools:agent-discipline',
    'async-tools:goal-continuation'], '形态①：目标段在两锚段之后');
  const swapped = await bench.admit(toolSet, [
    mkSection('async-tools:agent-discipline'), mkSection('async-tools:token-guidance')
  ]);
  names = swapped.result.sections.map((s) => s.name);
  assert.deepEqual(names, ['async-tools:agent-discipline', 'async-tools:token-guidance',
    'async-tools:goal-continuation'], '形态②：token-guidance 在后时目标段不越过它');
  const lone = await bench.admit(toolSet, [mkSection('some-other-section')]);
  names = lone.result.sections.map((s) => s.name);
  assert.deepEqual(names, ['some-other-section', 'async-tools:goal-continuation'],
    '形态③：无锚段 → 追加末位');
  const at = ordered.result.sections.findIndex((s) => s.name === 'async-tools:goal-continuation');
  assert.equal(ordered.result.sections[at].text,
    `${TEXT.en['goal.guidance.scope']}\n${TEXT.en['goal.guidance.conditions']}`,
    '两行原文（scope＋conditions）');

  // 开关关闭 → 无段（新组稿零注入）。
  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  const offToolSet = { admitted: [bench.engine.definition] };
  const offResult = await bench.admit(offToolSet);
  assert.equal(offResult.result.sections.length, 0, '关闭 → 组稿零注入');

  // 失效安全：waterfall 内部异常不改变呈现（返回 next 的内层呈现）。
  await bench.ready();
  const boom = makeBench();
  await boom.ready();
  const waterfall = (boom.host.listeners.get('system-prompt/assemble') ?? []).at(-1);
  boom.host.ctx.tools = {
    definitions: () => { throw new Error('boom'); }
  };
  const outer = { sections: [{ name: 'x', text: 'y' }] };
  const innerPresentation = { sections: [] };
  const safe = await waterfall(outer, {
    agent: boom.agent, scope: boom.agent, toolSet: {}, signal: {}, modelSelection: {}
  }, async () => innerPresentation);
  assert.equal(safe, innerPresentation, '读取失败 → 内层呈现原样透传');
  assert.deepEqual(outer, { sections: [{ name: 'x', text: 'y' }] }, '外层呈现未被改动');
});

// ─── 注册与生命周期 ────────────────────────────────────────────────────────
hostTest('G10：agent/created 注册——一律注册（不以授权为前提）、子代理除外、dispose 撤注册', async () => {
  const bench = makeBench();
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  assert.equal(bench.registrations.length, 1, '顶层 Agent 获按代理注册');
  assert.equal(bench.registrations[0].definition.name, GOAL_TOOL_NAME);
  assert.equal(bench.registrations[0].options.when, bench.engine.when, 'when 条件接线');

  const sub = bench.host.makeAgent({ id: 'sub-9', subagent: true });
  bench.host.dispatch('agent/created', { agent: sub.agent });
  assert.equal(bench.registrations.length, 1, '子代理不注册');

  // 8.5.1 已有会话后续生效：**关闭态**创建的 Agent 也注册——开启开关
  // 后 when 转为可用；关闭期间 when 恒 false（不可见比条件拒绝更强）。
  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  const later = bench.host.makeAgent({ id: 'agent-later' });
  bench.host.setAgentsService({
    get: (id) => (id === later.agent.id ? later.agent : bench.agent),
    currentInitiator: () => bench.host.currentInitiator,
    turnBoundaryOf: () => bench.host.boundary
  });
  bench.host.dispatch('agent/created', { agent: later.agent });
  assert.equal(later.registrations.length, 1, '关闭态创建的 Agent 照常注册');
  assert.equal(bench.engine.when({ agent: later.agent, signal: {} }), false, '关闭期间 when 不可用');
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  assert.equal(bench.engine.when({ agent: later.agent, signal: {} }), true,
    '开启后既有 Agent 的注册立即生效（when 每步现判）');
  // 子代理即便在开启后也恒不可用。
  assert.equal(bench.engine.when({ agent: sub.agent, signal: {} }), false, '子代理恒不可用');

  // dispose 撤全部效应（重复 dispose 安全）。
  bench.dispose();
  assert.equal(bench.registrations.length, 0, 'dispose 撤注册');
});

hostTest('G-TERM（设计 3.7.3）：外挂非本包 internal/dispatch 监听后，登记/when/指引/写入照常；本包自己不注册该监听', async () => {
  const bench = makeBench();
  await bench.ready();
  // 本包不注册 internal/dispatch：引擎 attach 只挂 agent 生命周期与组稿监听。
  assert.equal(bench.host.listeners.has('internal/dispatch'), false, '引擎未注册 internal/dispatch');
  // 模拟持久终端等宿主插件：另挂一个 internal/dispatch 监听（栅栏型：同步执行、
  // 不吞后续监听）。它存在与否不得改变本包的任何结论。
  const dispatched = [];
  bench.host.ctx.on('internal/dispatch', (event) => { dispatched.push(event); });
  bench.host.dispatch('internal/dispatch', { name: 'goal/change' });
  assert.equal(dispatched.length, 1, '装置自检：外挂监听在场并收到事件');
  assert.equal(bench.host.listeners.get('internal/dispatch').length, 1,
    '引擎没有额外注册 internal/dispatch（只有外挂那个）');

  bench.host.dispatch('agent/created', { agent: bench.agent });
  assert.equal(bench.registrations.length, 1, '登记照常');
  const toolSet = { admitted: [bench.engine.definition] };
  const admitted = await bench.admit(toolSet);
  assert.equal(admitted.admittedFlag, true, 'when 照常授予许可');
  assert.ok(admitted.result.sections.some((s) => s.name === 'async-tools:goal-continuation'),
    '指引段照常注入');
  armStoppedGoal(bench, { phase: 'paused' });
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 1 } }, { agent: bench.agent, toolSet });
  assert.equal(value.goal.phase, 'active', '真实写入照常');
  assert.equal(bench.host.goals.resumeCalls.length, 1, '恰一次进入宿主 resume');
  bench.dispose();
});

hostTest('G11：GoalStateService state() 经网关值供数', async () => {
  const bench = makeBench();
  await bench.ready();
  // 受控装置无 cordis Service 基座：以原型构造（方法契约＝转交引擎 state），
  // 真实注册面由宿主行接线与实机验证覆盖。
  const service = Object.create(GoalStateService.prototype);
  service.engine = bench.engine;
  const value = await service.state();
  assert.equal(value.state, 'on');
  assert.ok(Number.isSafeInteger(value.generation) && value.generation >= 1, 'generation 为正安全整数');
  assert.ok(Number.isSafeInteger(value.revision), 'revision 在场');
});

hostTest('G12：宿主真实形状锁——扁平视图进、官方 goalValue 包装出', async () => {
  const bench = makeBench();
  await bench.ready();
  // 装置的 OfficialGoalService 返回扁平视图（dsh-goal:882-890）；本用例直接
  // 以该形状断言端到端回执＝dsh-tool-goal goalValue（:220-236）的模型包装。
  armStoppedGoal(bench, { phase: 'paused', revision: 5, rounds: 2, max: 7 });
  bench.session.append('goal/change', { operation: 'pause' }); // seq=0
  bench.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 5 } }, { agent: bench.agent, toolSet });
  assert.deepEqual(value, {
    goal: {
      id: 'goal-1',
      revision: 6,
      objective: 'ship the thing',
      phase: 'active',
      roundsStarted: 2,
      maxGoalRounds: 7
    },
    activation: 'armed'
  }, '扁平视图→{goal:{…},activation} 包装逐字段一致（无 .goal 键的服务面形状；修订＝提交后 +1，dsh-goal :813）');
  // 服务面读到的就是扁平记录（不是嵌套包装）。
  assert.ok(!('goal' in bench.host.goals.views.get(bench.agent.id)),
    '装置视图保持扁平——一旦回退嵌套形状本断言先红');
});

hostTest('G13：GoalStateService 的 state 方法带 Remote 标记（网关端点可见）', async () => {
  const bench = makeBench();
  await bench.ready();
  const { fakeCtx } = await import('./_helpers.mjs');
  const { remoteMethods } = await import('@deepseek-ai/dsh-typert-protocol');
  // helpers 的 fakeCtx 返回 {ctx, …} 包装（ctx.reflect 为空实现——cordis
  // Service 基座可构造）。
  const service = new GoalStateService(fakeCtx().ctx, bench.engine);
  const markers = remoteMethods(service);
  assert.ok(Array.isArray(markers) && markers.some((marker) => marker.method === 'state'),
    `remoteMethods 枚举到 state 标记（实际：${JSON.stringify(markers)}）——缺标记＝网关端点不可见`);
});

hostTest('G16：预设组合行的行证据——fiber.entry 反向引用', async () => {
  // 真实实例里官方目标工具行住在预设组合的独立 PresetTree：根装载器枚举
  // （loader.entries）与 loader/entry-init 事件都拿不到它们——经收集通道
  // 的资格链恒拒。装载器在 internal/plugin 钩子为每个条目 fiber 挂
  // fiber.entry 反向引用（dsh-agent-preset-registry 同款读法），资格链必须
  // 只凭它成立：不发事件、不装 loader 服务。
  const host = makeControlledHost();
  const engine = createGoalEngine({ ctx: host.ctx, loadAnchorHub: async () => host.hub });
  engine.attach();
  const { agent } = host.makeAgent();
  host.setAgentsService({
    get: (id) => (id === agent.id ? agent : undefined),
    currentInitiator: () => agent,
    turnBoundaryOf: () => ({ openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } })
  });
  host.setSessionsService({ get: (id) => host.sessionsById.get(id) });
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  await engine.internals.resolveAnchorHub();
  assert.equal(engine.when({ agent, signal: {} }), true,
    '行证据只来自 fiber.entry（无事件、无 loader）→ 资格链成立');
  // 反例：摘掉 fiber.entry（预设树外不可达的行）→ 拒（判别力对照）。
  const saved = host.fiber.entry;
  delete host.fiber.entry;
  assert.equal(engine.when({ agent, signal: {} }), false,
    'fiber.entry 缺席 → 拒（判别力对照）');
  host.fiber.entry = saved;
});

hostTest('G15：缺省锚链（不注入 loadAnchorHub）——真实 installAnchor 路径可解析', async () => {
  // 生产路径不注入 loadAnchorHub：引擎必须把缺省 loader 当**函数**调用。曾以
  // IIFE 立即求值成 Promise，`await loader` 抛 "loader is not a function"
  // 被吞 → anchorHubFailed 永久置位 → when 恒 false——单测注入函数型 loader
  // 恰好绕开，本用例专钉该机制面。
  const modulesRoot = process.env.DSAT_HOST_MODULES;
  assert.ok(typeof modulesRoot === 'string' && modulesRoot.length > 0,
    'DSAT_HOST_MODULES 在场（hostTest 准入检查内保证宿主链可用）');
  const anchor = join(modulesRoot, '@deepseek-ai', 'dsh-tools', 'lib', 'index.js');
  const host = makeControlledHost();
  host.setService('profileContext', { installAnchor: anchor });
  const engine = createGoalEngine({ ctx: host.ctx });
  const hub = await engine.internals.resolveAnchorHub();
  assert.notEqual(hub, null, '缺省 loader 为函数：真实锚路径解析出枢纽（IIFE 形态下此处恒 null）');
  assert.equal(typeof hub.goalTools.apply, 'function', 'dsh-tool-goal.apply 在场');
  assert.equal(typeof hub.goalService.GoalService, 'function', 'dsh-goal.GoalService 在场');
  assert.equal(typeof hub.goalService.GoalError, 'function', 'dsh-goal.GoalError 在场');
  assert.equal(typeof hub.session.Session, 'function', 'dsh-session.Session 在场');
  assert.equal(typeof hub.nativeExecutor.NativeToolExecutor, 'function', 'dsh-tool-executor-native 在场');
  assert.equal(await engine.internals.resolveAnchorHub(), hub, '枢纽记忆化（同对象）');
  // 无 installAnchor（profileContext 缺席）→ 缺省 loader 优雅返回 null，不抛。
  const bare = makeControlledHost();
  const bareEngine = createGoalEngine({ ctx: bare.ctx });
  assert.equal(await bareEngine.internals.resolveAnchorHub(), null,
    '无 installAnchor → null（缺省 loader 不抛）');
});

hostTest('G17：注册面 schema 防线——输出/参数过 dsh-tools 强制子集校验器', async () => {
  // 真实实例根因之三：定义的 output.schema 曾用属性级 required:true（官方
  // schemastery 输入侧写法），tools.register 在注册当场以 UNSUPPORTED_SCHEMA
  // 拒绝——注册静默失败（warn）→ 名册永无 async_goal。本锚直接用宿主同款
  // 校验器断言定义可注册。
  const { assertSupportedJsonSchema, validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');
  const bench = makeBench();
  await bench.ready();
  let schemaError = null;
  try {
    assertSupportedJsonSchema(bench.engine.definition.output.schema);
    assertSupportedJsonSchema(bench.engine.definition.parameters);
  } catch (error) {
    schemaError = error;
  }
  assert.equal(schemaError, null, `定义 schema 须过强制子集校验器（实际：${String(schemaError?.message).slice(0, 200)}）`);
  // 输出 schema 与 goalValue 实际产出同形（值可校验通过）。
  const value = {
    goal: {
      id: 'goal-1', revision: 5, objective: 'o', phase: 'active',
      roundsStarted: 2, maxGoalRounds: 7,
      blockedReason: { code: 'round-limit', message: 'out' }
    },
    activation: 'armed'
  };
  let valueError = null;
  try { validateJsonSchemaValue(bench.engine.definition.output.schema, value); } catch (error) { valueError = error; }
  assert.equal(valueError, null, `goalValue 产出须被输出 schema 接受（实际：${String(valueError?.message).slice(0, 160)}）`);
  // 对照：旧形态（属性级 required:true）必须被拒——判别力锚。
  const legacyShape = { type: 'object', properties: { goal: { type: 'null', required: true } } };
  assert.throws(() => assertSupportedJsonSchema(legacyShape), /unsupported JSON schema/,
    '属性级 required:true 仍被拒（防回退到注册即失败的形态）');
});

// ─── G18 写时刻授权现读─────────────────────────────────────
// 若写前末读授权读的是本包缓存快照，开关关闭后要等快照异步刷新（可滞后 9 秒
// 以上）才生效，窗内旧调用仍会写入。022 的换入点是 `loader/volatile-update`
// 监听体的同步 seedSnapshot（lib/settings.js）——本用例用**真实接线**
// （attachSnapshotSource）钉两件事：①「提交事件派发 → 快照换入」没有
// 异步空窗（监听体返回前 state 已见新值，全程零 await）；②串行窗内
// 关开关后，已按旧代准入的在途调用按**写时刻**读数拒绝且零写入（含
// 异步窗口后的复核——不存在补偿性回放写入）。
hostTest('G18：volatile 换入同步生效——关闭前许可保留；关闭后新组稿零许可、零写入', async () => withIsolatedConfigState(async () => {
  const bench = makeBench();
  clearSnapshot();
  await bench.engine.internals.resolveAnchorHub();

  // 真实接线：出厂默认（agentManageGoal=false）首播；活源登记后读数优先取活值。
  const liveConfig = { agentManageGoal: false };
  const listeners = new Map();
  const wiringCtx = {
    on: (name, fn) => { listeners.set(name, fn); return () => { listeners.delete(name); }; },
    get: () => undefined,
    logger: undefined
  };
  const wiring = attachSnapshotSource(wiringCtx, liveConfig);
  try {
    assert.equal(wiring.seeded, true, '首播快照播报成功');
    assert.equal(bench.engine.state().state, 'off', '首播快照＝出厂默认关');

    // 用户开开关：loader 对同一份活配置对象**原地**改写后同步派发事件；
    // 监听体返回前活值已是新值（021 缺陷形态＝此刻仍是旧值）。
    liveConfig.agentManageGoal = true;
    listeners.get('loader/volatile-update')();
    assert.equal(bench.engine.state().state, 'on', '活值同步可见，无异步空窗');

    // 开启后组稿取得许可。
    const toolSet = { admitted: [bench.engine.definition] };
    const admitted = await bench.admit(toolSet);
    assert.equal(admitted.admittedFlag, true, '开启后组稿取得许可');
    armStoppedGoal(bench, { phase: 'paused', revision: 2 });

    // 关闭：同步换入；关闭前已获许可的旧请求不因关闭失去资格。
    liveConfig.agentManageGoal = false;
    listeners.get('loader/volatile-update')();
    assert.equal(bench.engine.state().state, 'off', '关态同步可见');
    const value = bench.engine.execute(
      { expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
    assert.equal(value.goal.phase, 'active', '关闭前许可保留：旧请求仍写一次');
    assert.equal(bench.host.goals.resumeCalls.length, 1, '恰一次写入');

    // 关闭后新组稿：when 否、无指引、无许可；复用执行入口零写。
    const nextSet = { admitted: [bench.engine.definition] };
    const next = await bench.admit(nextSet);
    assert.equal(next.admittedFlag, false, '关闭后新组稿 when 为否');
    assert.equal(next.result.sections.length, 0, '关闭后新组稿零注入');
    assertRejected(bench, { agent: bench.agent, toolSet: nextSet }, 'goal.error.disabled');
    // 异步窗口复核：不存在补偿性回放写入。
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(bench.host.goals.resumeCalls.length, 1, '关闭后新请求与异步窗口均零写入');
  } finally {
    wiring.dispose();
    assert.equal(listeners.size, 0, '处置撤销 volatile 监听');
    clearSnapshot();
    clearPendingAgentManageGoal();
  }
  // attachSnapshotSource 成功即武装校验回调（setConfigValidationArmed(true)）
  // 由外层隔离装置 finally 原样恢复，不再遗留 armed 污染下游套件。
}));

// ─── G23 测试隔离三件套（TEST-CONFIG-ISOLATION-022）───────────────────────
// 真机分证（本文件不执行、交验收）：①冷启动容忍——启动时持久值非法 →
// 降级不装配失败（首播自检失败走 setConfigValidationDegraded＋出厂默认运行）；
// ②运行中拒绝——运行中收到非法 volatile → 保留上一合法值＋告警（不降级装配）。
// 受控面在此已由 config.test（首播降级/volatile 拒绝两族）覆盖；真机腿在
// 实例上按隔离实例流程分别取证。⑥⑦⑧b **直接调用实际隔离包装器**
// withIsolatedConfigState（不手写 reset/finally——手写版在包装器丢 finally 时
// 照样绿）；各用例外层再套一次同一包装器只为收尾清理自设污染。
test('G23-⑤：三件套全量往返——snapshot＋degradedDetail＋validationArmed＋原 callback 引用', () => withIsolatedConfigState(() => {
  // 前提：构造「依赖块之前的真实污染」——降级 callback（携带基线）＋降级详情
  // ＋快照。装置必须能完整捕获并在恢复时原样放回（callback 是降级基线的唯一
  // 载体，只回布尔＝丢基线）。
  const baseline = resolveSettingsValue({ settings: {} });

  // 活配置源与在途候选链也在捕获范围内（目标继续读数输入，R4）：捕获后原样
  // 放回，复位把它们清掉。先装配（装配会把校验武装），再进入降级态，使捕获
  // 同时覆盖降级基线、活源与在途链。
  const liveConfig = { agentManageGoal: false };
  const wiringListeners = new Map();
  const wiring = attachSnapshotSource({
    on: (name, fn) => {
      wiringListeners.set(name, fn);
      return () => { wiringListeners.delete(name); };
    },
    get: () => undefined
  }, liveConfig);
  wiringListeners.get('internal/config')({ runtime: { name: 'dsh-async-tools' } },
    () => ({ agentManageGoal: true }));
  setConfigValidationDegraded(baseline);
  seedDegraded('controlled-degraded');
  const degradedCallback = captureConfigValidationState().callback;

  const captured = captureSharedConfigState();
  assert.equal(captured.validation.armed, false, '捕获：降级＝未武装（基线在 callback 里）');
  assert.equal(captured.validation.callback, degradedCallback, '捕获：callback 原引用（基线载体）');
  assert.equal(captured.settings.degradedDetail, 'controlled-degraded', '捕获：降级详情');
  assert.equal(captured.settings.snapshot?.agentManageGoal, false, '捕获：快照');
  assert.equal(captured.settings.liveConfigSource, liveConfig, '捕获：活配置源');
  assert.equal(captured.settings.pendingFlipChain, true, '捕获：在途候选链');
  assert.equal(captured.settings.pendingSwitchFlip, true, '捕获：在途候选值');

  resetSharedConfigState();
  assert.equal(readSnapshot(), undefined, '复位：快照清');
  assert.equal(readDegraded(), undefined, '复位：降级详情清');
  assert.equal(isConfigValidationArmed(), false, '复位：容忍（未武装）');
  const tolerated = Config({ settings: { agentManageGoal: 'x' } });
  assert.equal(tolerated.settings.get().agentManageGoal, 'x',
    '复位后容忍回调放行损坏值到自检（依赖面健康，同 G3 形态）');

  restoreSharedConfigState(captured);
  assert.equal(readSnapshot(), captured.settings.snapshot, '恢复：快照原值（同引用）');
  assert.equal(readDegraded(), 'controlled-degraded', '恢复：降级详情原值');
  assert.equal(isConfigValidationArmed(), false, '恢复：armed 原值');
  assert.equal(captureConfigValidationState().callback, degradedCallback,
    '恢复：原 callback 引用逐字放回（基线不丢——与 tolerant 引用不同）');
  assert.equal(readPendingAgentManageGoal(), true, '恢复：在途候选链与候选值原样放回');
  assert.equal(readLiveSettings().ok, true, '恢复：活配置源原样放回');

  // 基线仍在工作：等值重放放行（降级基线语义未因捕获/恢复破坏）。
  assert.equal(degradedCallback(baseline), baseline, '降级基线等值放行仍成立');
  wiring.dispose();
}));

test('G23-⑥：异常路径恢复——直接调用实际包装器，异常传播＋四字段回到捕获值', async () => withIsolatedConfigState(async () => {
  // 污染态＝被测包装器的捕获值：armed＋武装 callback（与容忍形不同对象）＋降级
  // 详情＋快照。依赖块在复位态上抛错：finally 必须把捕获值四字段原样放回
  // 异常不能吞，也不能跳过恢复。
  seedDegraded('outer-degraded');
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  setConfigValidationArmed(true);
  const captured = captureSharedConfigState();
  const armedCallback = captureConfigValidationState().callback;
  assert.equal(captured.validation.armed, true, '前提：污染态已武装');
  let thrown;
  try {
    await withIsolatedConfigState(async () => {
      // 块内：四字段均已复位（依赖面不见污染）。
      assert.equal(readSnapshot(), undefined, '块内：快照已复位');
      assert.equal(readDegraded(), undefined, '块内：降级详情已复位');
      assert.equal(isConfigValidationArmed(), false, '块内：未武装');
      assert.notEqual(captureConfigValidationState().callback, armedCallback, '块内：callback 已换容忍形');
      throw new Error('dependent case exploded');
    });
  } catch (error) {
    thrown = error;
  }
  assert.match(String(thrown?.message), /dependent case exploded/, '异常原样传播（包装器不吞）');
  assert.equal(readSnapshot(), captured.settings.snapshot, '异常后：快照回到捕获值（同引用）');
  assert.equal(readDegraded(), 'outer-degraded', '异常后：降级详情回到捕获值');
  assert.equal(isConfigValidationArmed(), true, '异常后：armed 回到捕获值');
  assert.equal(captureConfigValidationState().callback, armedCallback,
    '异常后：原 callback 引用放回（不是只回布尔）');
}));

test('G23-⑦：顺序反证——污染以不同次序/组合到达，经实际隔离包装器后依赖面仍干净', async () => withIsolatedConfigState(async () => {
  const probe = () => {
    // 依赖面探针＝G3 的容忍态断言（合跑红的原句）。
    const tolerated = Config({ settings: { agentManageGoal: 'x' } });
    assert.equal(tolerated.settings.get().agentManageGoal, 'x', '容忍态活着走到自检');
  };
  // 四种污染组合，各自在污染态上经**实际包装器**复位后探针仍绿（打乱套件序
  // 等价类）；块后污染按捕获值放回（包装器是恢复器，不是清洁器）。
  const combos = [
    () => { setConfigValidationArmed(true); },
    () => { setConfigValidationDegraded(resolveSettingsValue({ settings: {} })); },
    () => { seedDegraded('x'); },
    () => { seedSnapshot({ agentManageGoal: true, agentLang: 'en' }); setConfigValidationArmed(true); }
  ];
  for (const pollute of combos) {
    resetSharedConfigState();
    pollute();
    const polluted = captureSharedConfigState();
    await withIsolatedConfigState(() => { probe(); });
    assert.equal(readDegraded(), polluted.settings.degradedDetail, '块后降级详情＝捕获值');
    assert.equal(readSnapshot(), polluted.settings.snapshot, '块后快照＝捕获值');
    assert.equal(isConfigValidationArmed(), polluted.validation.armed, '块后 armed＝捕获值');
    assert.equal(captureConfigValidationState().callback, polluted.validation.callback, '块后 callback＝捕获值');
  }
}));

test('G23-⑧a：负对照——隔离关闭时上游污染必红（TEST-CONFIG-ISOLATION-022 原故障形态）', () => withIsolatedConfigState(() => {
  // 污染前提＝ask-takeover 经 applyHostHalf→attachSnapshotSource 遗留的 armed
  // 回调（复现实证：三套件合跑时 G3 首播容忍断言红）。隔离关闭（不 reset）：
  // 同一探针必红——证明污染是真实故障，不是装置假设。
  setConfigValidationArmed(true);
  assert.equal(isConfigValidationArmed(), true, '污染前提：armed 回调在场');
  assert.throws(() => Config({ settings: { agentManageGoal: 'x' } }),
    /type violation: agentManageGoal must be a boolean/,
    '隔离关闭 → 容忍态用例必红（schema 层拒绝，两段式降级被短路）');
}));

test('G23-⑧b：正对照——同一污染场景经实际隔离包装器后通过', async () => withIsolatedConfigState(async () => {
  // 与 ⑧a 同一污染前提，依赖块经**实际包装器**（不手写 reset/finally）→ 探针
  // 通过。包装器若丢 finally，本用例与 ⑥ 同红。
  setConfigValidationArmed(true);
  assert.equal(isConfigValidationArmed(), true, '污染前提：armed 回调在场');
  let inside;
  await withIsolatedConfigState(() => {
    const tolerated = Config({ settings: { agentManageGoal: 'x' } });
    inside = tolerated.settings.get().agentManageGoal;
  });
  assert.equal(inside, 'x', '隔离启用 → 同场景通过（经实际包装器）');
  assert.equal(isConfigValidationArmed(), true, '块后污染按捕获值放回');
}));

// ─── G24 参数违例文案两语（GOAL-LANG-022；设计 §3.7.2/§3.7.3/§5.6.1/§8.2.6
// 第 9 项）──────────────────────────────────────────────────────────────────
// 六类违例经 ToolArgsError 到达模型（宿主派发前不按 tool.parameters 校验输入，
// 设计 §3.7.4），违例句随 agentLang。a、b、c 直接调用 strictArgsProblem，不碰
// 共享状态；d、e 经 seedSnapshot 改 agentLang，包 withIsolatedConfigState。

/** 六类参数违例样例（判据次序，设计 §3.7.2）：[词典键, 实参, `{keys}` 插值]；
 * 无占位的键插值为 undefined。 */
const GOAL_ARG_VIOLATIONS = [
  ['goal.error.argsNotObject', [], undefined],
  ['goal.error.argsKeysInvalid', { action: 1, expected: { id: 'goal-1', revision: 3 } },
    { keys: 'action, expected' }],
  ['goal.error.expectedNotObject', { expected: null }, undefined],
  ['goal.error.expectedKeysInvalid', { expected: { id: 'goal-1', revision: 3, objective: 'x' } },
    { keys: 'id, objective, revision' }],
  ['goal.error.expectedIdInvalid', { expected: { id: ' goal-1', revision: 3 } }, undefined],
  ['goal.error.expectedRevisionInvalid', { expected: { id: 'goal-1', revision: 0 } }, undefined]
];

hostTest('G24-a：六类违例 × en/zh 逐字等于词典键原文；合法形态两档均 null；多重违例只报首条', () => {
  for (const lang of ['en', 'zh']) {
    for (const [key, sample, vars] of GOAL_ARG_VIOLATIONS) {
      assert.equal(strictArgsProblem(sample, lang), t(lang, key, vars),
        `${lang} 档 ${key}：违例句逐字等于词典键原文`);
    }
  }
  const valid = { expected: { id: 'goal-1', revision: 3 } };
  assert.equal(strictArgsProblem(valid, 'en'), null, '合法形态 en 档返回 null');
  assert.equal(strictArgsProblem(valid, 'zh'), null, '合法形态 zh 档返回 null');

  // 短路次序：每个样例同时命中两条及以上判据，两档都只返回次序在先的一条（末条
  // 是对照：键集合法，只命中第 5 条）。
  const firstHit = [
    // 第 1 条先于第 2 条
    [[], 'goal.error.argsNotObject', undefined],
    // 第 2 条先于第 5、6 条
    [{ action: 1, expected: { id: '', revision: 0 } }, 'goal.error.argsKeysInvalid',
      { keys: 'action, expected' }],
    // 第 2 条先于第 3 条
    [{ action: 1, expected: null }, 'goal.error.argsKeysInvalid', { keys: 'action, expected' }],
    // 第 3 条先于第 4 条
    [{ expected: [] }, 'goal.error.expectedNotObject', undefined],
    // 第 4 条先于第 5 条
    [{ expected: { id: '', revision: 1, objective: 'x' } }, 'goal.error.expectedKeysInvalid',
      { keys: 'id, objective, revision' }],
    // 第 5 条先于第 6 条
    [{ expected: { id: '', revision: 0 } }, 'goal.error.expectedIdInvalid', undefined],
    // 对照：键集恰为 id、revision（第 4 条不命中）且 id 为空，只报第 5 条
    [{ expected: { id: '', revision: 1 } }, 'goal.error.expectedIdInvalid', undefined]
  ];
  for (const [sample, key, vars] of firstHit) {
    for (const lang of ['en', 'zh']) {
      assert.equal(strictArgsProblem(sample, lang), t(lang, key, vars),
        `${lang} 档多重违例只报首条（${key}）：${JSON.stringify(sample)}`);
    }
  }
});

hostTest('G24-b：同一违例 en→zh→en 返回值随之切换；不传或传入未知语言档取英文', () => {
  const sample = { expected: [] };
  const en = TEXT.en['goal.error.expectedNotObject'];
  const zh = TEXT.zh['goal.error.expectedNotObject'];
  assert.equal(strictArgsProblem(sample, 'en'), en, 'en 档');
  assert.equal(strictArgsProblem(sample, 'zh'), zh, '切到 zh 档即中文');
  assert.equal(strictArgsProblem(sample, 'en'), en, '切回 en 档即英文');
  assert.equal(strictArgsProblem(sample), en, '不传语言档取英文（G4 既有调用形态）');
  for (const lang of ['fr', 'auto', '', null, undefined, 1]) {
    assert.equal(strictArgsProblem(sample, lang), en,
      `未知语言档 ${JSON.stringify(lang) ?? String(lang)} 取英文`);
  }
});

hostTest('G24-c：技术标识原样——参数名与 JSON 路径不译、回显键名两档相同、插入值不再解释', () => {
  const zh = GOAL_ARG_VIOLATIONS.map(([, sample]) => strictArgsProblem(sample, 'zh'));
  assert.deepEqual(zh, [
    '参数必须是一个对象',
    '参数只能包含 expected，实际为 [action, expected]',
    'expected 必须是一个对象',
    'expected 只能包含 id 和 revision，实际为 [id, objective, revision]',
    'expected.id 必须是非空字符串，且首尾不含空白字符',
    'expected.revision 必须是正的安全整数'
  ], 'zh 档六条原文逐字');
  // 参数名与 JSON 路径逐字在场：expected、id、revision 是独立词，不与相邻字符
  // 合成别的标识符。
  for (const text of [zh[1], zh[2], zh[3]]) {
    assert.equal(/(?<![A-Za-z])expected(?![A-Za-z])/.test(text), true,
      `expected 原样在场：${text}`);
  }
  for (const name of ['id', 'revision']) {
    assert.equal(new RegExp(`(?<![A-Za-z_.])${name}(?![A-Za-z_])`).test(zh[3]), true,
      `${name} 原样在场：${zh[3]}`);
  }
  assert.equal(zh[4].includes('expected.id'), true, 'JSON 路径 expected.id 原样在场');
  assert.equal(zh[5].includes('expected.revision'), true, 'JSON 路径 expected.revision 原样在场');
  // 不借 goal.tool.expected 的「目标期待值」把参数名译成中文名称。
  for (const text of zh) {
    assert.equal(/期待值|修订号/.test(text), false, `参数名不译成中文名称：${text}`);
  }

  // 回显的键名＝实参键名（按键名排序、以 `, ` 连接、置于方括号内），两档逐字
  // 相同。键名含 `$&`、`{keys}` 字样：t() 以函数替换插值，键名原样进入文案。
  const echoCases = [
    // [实参, 回显取键的对象, 词典键, 回显段]
    [{ action: 1, expected: { id: 'g', revision: 1 }, goal_id: 'g' }, 'args',
      'goal.error.argsKeysInvalid', '[action, expected, goal_id]'],
    [{ '$&': 1, expected: { id: 'g', revision: 1 } }, 'args',
      'goal.error.argsKeysInvalid', '[$&, expected]'],
    [{ expected: { '{keys}': 1, id: 'g', revision: 1 } }, 'expected',
      'goal.error.expectedKeysInvalid', '[id, revision, {keys}]'],
    // 顶层书写次序不是排序结果（expected 在前、action 在后）：回显仍按键名排序，
    // 不随实参的书写次序。
    [{ expected: { id: 'g', revision: 1 }, goal_id: 'g', action: 1 }, 'args',
      'goal.error.argsKeysInvalid', '[action, expected, goal_id]']
  ];
  for (const [sample, level, key, echo] of echoCases) {
    assert.equal(
      `[${Object.keys(level === 'args' ? sample : sample.expected).sort().join(', ')}]`,
      echo, '回显段＝实参键名排序');
    for (const lang of ['en', 'zh']) {
      const text = strictArgsProblem(sample, lang);
      assert.equal(text, t(lang, key, { keys: echo.slice(1, -1) }), `${lang} 档回显：${echo}`);
      assert.equal(text.slice(text.lastIndexOf('[')), echo, `${lang} 档回显段逐字：${echo}`);
    }
  }
  assert.equal(strictArgsProblem(echoCases[0][0], 'en'),
    'parameters must contain only "expected", got [action, expected, goal_id]');
  assert.equal(strictArgsProblem(echoCases[0][0], 'zh'),
    '参数只能包含 expected，实际为 [action, expected, goal_id]');
});

hostTest('G24-d：执行入口——zh 档抛出的 ToolArgsError 恰携对应中文违例句、零进入 resume；切回 en 的下一次调用即英文', async () => withIsolatedConfigState(async () => {
  // 装置同 G8：写前自检全部通过，走到参数检查（回合边界检查之后、目标状态读取
  // 之前）。
  const bench = makeBench();
  await bench.ready();
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);
  openTurnAt(bench);
  const exec = { agent: bench.agent, toolSet };
  /** 经执行入口调用，返回抛出的错误。 */
  const executeRejected = (args) => {
    let error;
    try {
      bench.engine.execute(args, exec);
    } catch (thrown) {
      error = thrown;
    }
    assert.ok(error instanceof Error, `必须以错误拒绝：${JSON.stringify(args)}`);
    return error;
  };

  seedSnapshot({ agentManageGoal: true, agentLang: 'zh' });
  for (const [key, sample, vars] of GOAL_ARG_VIOLATIONS) {
    const error = executeRejected(sample);
    assert.equal(error.name, 'ToolArgsError', `${key}：错误类别 ToolArgsError`);
    assert.equal(error.code, 'INVALID_ARGS', `${key}：错误码 INVALID_ARGS`);
    assert.deepEqual(error.violations, [t('zh', key, vars)],
      `${key}：violations 恰一条，等于 zh 档词典原文`);
    assert.equal(error.goalReason, undefined,
      '参数违例错误不带 goalReason（该属性只属 goalError 的拒绝）');
  }
  assert.equal(bench.host.goals.resumeCalls.length, 0, 'zh 档参数拒绝零进入 resume');

  // 切回 en：同一引擎、同一 toolSet，不重新组稿，下一次调用即英文。
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  for (const [key, sample, vars] of GOAL_ARG_VIOLATIONS) {
    const error = executeRejected(sample);
    assert.equal(error.name, 'ToolArgsError', `${key}：错误类别 ToolArgsError`);
    assert.equal(error.code, 'INVALID_ARGS', `${key}：错误码 INVALID_ARGS`);
    assert.deepEqual(error.violations, [t('en', key, vars)],
      `${key}：violations 恰一条，等于 en 档词典原文`);
  }
  assert.equal(bench.host.goals.resumeCalls.length, 0, '两档合计零进入 resume');
}));

hostTest('G24-e：真实派发回执——Error: invalid arguments: <违例句>，身份 ToolArgsError/INVALID_ARGS；前缀两档相同，只有违例句随 agentLang', async () => withIsolatedConfigState(async () => {
  const bench = makeBench();
  await bench.ready();
  openTurnAt(bench);
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);
  const bad = { action: 1, expected: { id: 'goal-1', revision: 1 } };
  const enText = 'parameters must contain only "expected", got [action, expected]';
  const zhText = '参数只能包含 expected，实际为 [action, expected]';
  const identity = { name: 'ToolArgsError', code: 'INVALID_ARGS' };

  // en：bench.ready() 首播快照即 en 档。
  const enResult = await realDispatch(bench, toolSet, bad);
  assert.equal(enResult.isError, true, '参数违例以错误结果到达模型');
  assert.deepEqual(enResult.content, [{ type: 'text', text: `Error: invalid arguments: ${enText}` }],
    'en 档：内容块＝宿主前缀＋英文违例句');
  assert.deepEqual(enResult.error.info, identity, 'en 档：错误身份');

  // zh：只换语言档，不重建引擎、不重新组稿。
  seedSnapshot({ agentManageGoal: true, agentLang: 'zh' });
  const zhResult = await realDispatch(bench, toolSet, bad);
  assert.equal(zhResult.isError, true, 'zh 档同样以错误结果到达模型');
  assert.deepEqual(zhResult.content, [{ type: 'text', text: `Error: invalid arguments: ${zhText}` }],
    'zh 档：内容块＝宿主前缀＋中文违例句');
  assert.deepEqual(zhResult.error.info, identity, 'zh 档：错误身份');

  // 回执三部分来源不同：宿主前缀两档逐字相同，只有违例句随语言档变化。
  const prefix = 'Error: invalid arguments: ';
  assert.equal(enResult.content[0].text.startsWith(prefix), true, 'en 档：宿主前缀在场');
  assert.equal(zhResult.content[0].text.startsWith(prefix), true, 'zh 档：宿主前缀在场');
  assert.equal(enResult.content[0].text.slice(prefix.length), enText, 'en 档：前缀之后即违例句');
  assert.equal(zhResult.content[0].text.slice(prefix.length), zhText, 'zh 档：前缀之后即违例句');
  assert.equal(enResult.error.message, `invalid arguments: ${enText}`, 'en 档：错误消息');
  assert.equal(zhResult.error.message, `invalid arguments: ${zhText}`, 'zh 档：错误消息');
  assert.equal(bench.host.goals.resumeCalls.length, 0, '参数违例零进入 resume');
}));

// ─── G25 工具定义的初值语言（GOAL-LANG-022；设计 §3.7.3、§8.2.6 第 10 项）─────
// async_goal 的工具定义是引擎内唯一的共享对象，按 Agent 登记时交给宿主同一对象。
// 说明与 expected 参数说明在引擎创建时按当前设置快照的 agentLang 构造（快照缺席
// 为英文）；此后设置变更经 refresh-bus 广播就地改写，不注销再登记。a、b 直接建
// 引擎；c 经真实 applyHostHalf 装配；d 经真实宿主组稿取工具说明；e 验换语窗口内
// 指引段与定义同语（直接驱动组稿 waterfall，next 受控释放）。五组都读写共享
// 快照，包 withIsolatedConfigState。
//
// 经 applyHostHalf 装配会把配置校验置为武装态，并在刷新总线上留下监听；这样装配
// 的用例在 finally 里逆序调用收集到的处置器，不留给同一进程后面的用例。

/** lib/host.js 的 applyHostHalf（宿主链包缺席时为 undefined）。 */
const { applyHostHalf } = (await loadOfflineSafe('../lib/host.js')) ?? {};
/** 经 applyHostHalf 装配的用例：lib/host.js 的宿主链包缺席时整条自跳过。 */
const hostHalfTest = await hostTestFor('../lib/host.js');
/** G25-d：cordis、cosmokit、dsh-tools、dsh-system-prompt、原生执行器、dsh-scope
 * 任一不可解析时整条自跳过。 */
const hostSeamTest = await hostTestFor('@deepseek-ai/cordis', '@deepseek-ai/cosmokit',
  '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-tool-executor-native', '@deepseek-ai/dsh-scope', '../lib/index.js');

/** 假 ctx 经真实 applyHostHalf 装配。effect 立即执行回调、把处置器收进
 * disposers；inject 只记下回调、不执行。ask-takeover、silent-failure 现有替身的
 * effect 不执行回调，照抄则 lib/host.js 的刷新总线登记不会发生。 */
function mountHostHalf(config) {
  const f = fakeCtx();
  const disposers = [];
  // 引擎登记要求 agents 名册在场（M3：无法确认顶层时不登记）。受控挂载提供
  // 一个可编程名册；用例在 emit agent/created 前设置 `agents.current`。
  const agents = {
    current: undefined,
    get: (id) => (agents.current?.id === id ? agents.current : undefined),
    list: () => (agents.current === undefined ? [] : [agents.current]),
    roots: () => (agents.current === undefined ? [] : [agents.current]),
    currentInitiator: () => agents.current,
    turnBoundaryOf: () => ({ openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } })
  };
  f.ctx.get = (name) => (name === 'agents' ? agents : undefined);
  f.ctx.effect = (setup) => {
    const dispose = setup();
    if (typeof dispose === 'function') disposers.push(dispose);
    return dispose;
  };
  f.ctx.inject = () => {};
  applyHostHalf(f.ctx, resolveConfig(config));
  return { ctx: f.ctx, disposers, agents };
}

/** 逆序调用 mountHostHalf 收集到的处置器（同 cordis effect 的收尾次序）。 */
function disposeAll(disposers) {
  for (const dispose of disposers.reverse()) dispose();
}

/** 定义两处随 agentLang 的文本：说明与 expected 参数说明。 */
function definitionTexts(definition) {
  return [definition.description, definition.parameters.properties.expected.description];
}

/** `lang` 档词典原文两键，与 definitionTexts 同序。 */
function textsOf(lang) {
  return [t(lang, 'goal.tool.description'), t(lang, 'goal.tool.expected')];
}

hostHalfTest('G25-a：构造初值——快照缺席时定义两处为英文且构造不抛错；zh 首播快照下经 applyHostHalf 装配，agent/created 登记的定义两处为中文', () => withIsolatedConfigState(() => {
  // 1. 快照缺席（回归）：构造不依赖快照在场。
  clearSnapshot();
  const bare = createGoalEngine({ ctx: makeControlledHost().ctx });
  assert.deepEqual(definitionTexts(bare.definition), textsOf('en'),
    '快照缺席：构造不抛错，两处文本为英文');

  // 2. 冷启动 zh：宿主行装载先写入首份快照、后创建引擎，登记的定义即中文。
  const mounted = mountHostHalf({ agentManageGoal: true, agentLang: 'zh' });
  try {
    assert.equal(readSnapshot()?.agentLang, 'zh', '装置自检：装配已写入 zh 首播快照');
    const { agent, registrations } = makeControlledHost().makeAgent();
    mounted.agents.current = agent;
    mounted.ctx.emit('agent/created', { agent });
    assert.equal(registrations.length, 1, '登记恰一次');
    assert.deepEqual(definitionTexts(registrations[0].definition), textsOf('zh'),
      'zh 首播快照：登记的定义两处文本逐字等于 zh 档词典原文');
  } finally {
    disposeAll(mounted.disposers);
  }
}));

hostTest('G25-b：刷新不换对象——英文快照下登记后改播 zh 并 refreshDescriptions，两处文本换语而定义、parameters、expected 三个对象与登记记录不变；zh→en 反向相同', async () => withIsolatedConfigState(async () => {
  const bench = makeBench();
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  assert.equal(bench.registrations.length, 1, '登记恰一次');
  const registered = bench.registrations[0].definition;
  assert.equal(registered, bench.engine.definition, '登记的定义即 engine.definition');
  const identity = { definition: registered, parameters: registered.parameters, expected: registered.parameters.properties.expected };
  const settled = (lang, note) => {
    assert.deepEqual(definitionTexts(registered), textsOf(lang), `${note}：两处文本为 ${lang} 档`);
    // 身份用逐项 assert.equal（node:assert/strict 下即 Object.is）：deepEqual 只比结构，
    // 刷新若换成一个内容相同的新对象也能通过，分不出「不换对象」。
    assert.equal(registered, identity.definition, `${note}：定义对象身份不变`);
    assert.equal(registered.parameters, identity.parameters, `${note}：parameters 对象身份不变`);
    assert.equal(registered.parameters.properties.expected, identity.expected, `${note}：expected 对象身份不变`);
    assert.equal(bench.registrations.length, 1, `${note}：登记次数不变`);
    assert.equal(bench.registrations[0].definition, bench.engine.definition,
      `${note}：登记的定义仍是 engine.definition`);
  };
  settled('en', '英文快照登记时');
  seedSnapshot({ agentManageGoal: true, agentLang: 'zh' });
  bench.engine.refreshDescriptions();
  settled('zh', 'en→zh 刷新后');
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  bench.engine.refreshDescriptions();
  settled('en', 'zh→en 反向刷新后');
  bench.dispose();
}));

hostHalfTest('G25-c：广播接线与隔离——改播快照后经 refresh-bus 通知，登记的定义换语；定义对象不可写时通知不抛错，排在后面的监听器照常被调用；处置后刷新总线上不留监听', () => withIsolatedConfigState(() => {
  const listenersBefore = listenerCount();
  const mounted = mountHostHalf({ agentManageGoal: true, agentLang: 'en' });
  let offProbe = () => {};
  try {
    const { agent, registrations } = makeControlledHost().makeAgent();
    mounted.agents.current = agent;
    mounted.ctx.emit('agent/created', { agent });
    assert.equal(registrations.length, 1, '登记恰一次');
    const registered = registrations[0].definition;
    assert.deepEqual(definitionTexts(registered), textsOf('en'), '英文装配：登记时两处为英文');
    assert.equal(listenerCount(), listenersBefore + 1, '装配在刷新总线上登记一个监听');

    // 4. 广播到达引擎：applyHostHalf 把引擎的刷新登记在 refresh-bus 上。
    seedSnapshot({ agentManageGoal: true, agentLang: 'zh' });
    notifySettingsChanged();
    assert.deepEqual(definitionTexts(registered), textsOf('zh'), '通知后登记的定义两处为中文');

    // 5. 定义不可写：引擎的刷新回调抛错，总线对每个监听器单独隔离。
    Object.freeze(registered);
    seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
    let laterCalls = 0;
    offProbe = onSettingsChanged(() => { laterCalls += 1; });
    assert.doesNotThrow(() => notifySettingsChanged(), '定义不可写时通知不抛错');
    assert.equal(laterCalls, 1, '登记在引擎监听器之后的监听器照常被调用');
  } finally {
    offProbe();
    disposeAll(mounted.disposers);
  }
  assert.equal(listenerCount(), listenersBefore,
    '处置器撤掉 applyHostHalf 留在刷新总线上的监听，不外泄给同一进程后面的用例');
}));

hostSeamTest('G25-d：宿主接缝——真实 cordis Context 装载本包行，经 dsh-tools、dsh-system-prompt 与原生执行器组稿：冷启动后第一次组稿 async_goal 两处说明即中文；volatile 提交换成英文后的下一次组稿为英文；两次之间登记的是同一对象、不重新登记', async () => withIsolatedConfigState(async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { updateVolatile, volatileEntries } = await import('@deepseek-ai/cosmokit');
  const { SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt');
  const { ToolRuntime } = await import('@deepseek-ai/dsh-tools');
  const nativeExecutor = await import('@deepseek-ai/dsh-tool-executor-native');
  const { createScope } = await import('@deepseek-ai/dsh-scope');
  const preset = await import('../lib/index.js');
  const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  /** 等到 fiber 激活（状态 2）。 */
  const activated = async (fork) => {
    for (let turn = 0; turn < 64 && fork.state !== 2; turn += 1) await Promise.resolve();
    return fork;
  };
  // 真实 ToolRuntime 之外的服务用挂载级假件：宿主行只要求它们在场。
  const services = {
    jobs: { list: () => [], get: () => undefined, start: () => 'j', wait: async () => ({}), read: () => ({ chunks: [] }) },
    shell: { resolve: (resource) => resource, async execute() { throw new Error('unused'); } },
    shellEnv: { collect: () => Object.freeze({}) },
    subagents: { listChildren: async () => [], listDescendants: async () => [] },
    timer: { timeout: () => () => {}, interval: () => () => {} },
    sessionProjections: { stateOf: () => null },
    agentPresets: { presetForSession: () => null },
    agents: { get: () => undefined },
    workingDirectory: { ensure: async () => '/work' },
    logger: { info() {}, warn() {}, debug() {} }
  };
  const listenersBefore = listenerCount();
  const root = new Context();
  for (const [name, value] of Object.entries(services)) root.provide(name, value);
  await root.plugin(SystemPrompt);
  await root.plugin(ToolRuntime);
  await root.plugin(nativeExecutor);
  try {
    // 本包行作为宿主行装载（行配置没有 toolName）：真实 applyHostHalf 先写入首份
    // 快照、后创建引擎；settings 子树是活 Ref，后面的 volatile 提交才能换语言。
    const fork = await activated(root.plugin(
      { name: preset.name, inject: preset.inject, Config: preset.Config, apply: preset.apply },
      { settings: { agentManageGoal: true, agentLang: 'zh' } }));
    assert.equal(readSnapshot()?.agentLang, 'zh', '装置自检：行装载写入 zh 首播快照');

    // Agent 作用域：真实 Agent 由 agent-loop 行在它自己的 ctx 下铸造，作用域继承该行
    // 声明的依赖（dsh-agent-loop `createScope(loopCtx, this)`）；从根 ctx 直接铸造的
    // 作用域读不到 tools。Agent 对象即作用域键，agent.ctx 即作用域 ctx。
    const scopeHost = await root.plugin({ name: 'goal-scope-host', inject: ['tools'], apply() {} });
    const agent = { id: 'agent-g25d', status: 'running' };
    agent.ctx = createScope(scopeHost.ctx, agent).ctx;
    for (let turn = 0; turn < 64 && agent.ctx.fiber.state !== 2; turn += 1) await Promise.resolve();
    // 事件在行自己的 ctx 上派发（从根 ctx 派发到不了行内的监听）。
    fork.ctx.emit('agent/created', { agent });
    /** 一次真实组稿里的 async_goal：assemble 每次从登记对象现读说明并克隆
     * parameters；不带 toolSet 时取全部可见定义，when 不求值。 */
    const assembled = async (note) => {
      const assembly = await root.systemPrompt.assemble({ agent, scope: agent });
      const found = assembly.tools.filter((entry) => entry.name === 'async_goal');
      assert.equal(found.length, 1, `${note}：组稿工具清单里 async_goal 恰一条`);
      return found[0];
    };

    // 1. 冷启动：第一次组稿即中文。
    const first = await assembled('冷启动');
    assert.deepEqual(
      [first.description, first.parameters.properties.expected.description], textsOf('zh'),
      '冷启动后第一次组稿：说明与 expected 参数说明逐字等于 zh 档词典原文');
    const viewBefore = root.tools.view(agent);
    const definitionBefore = viewBefore.visible.get('async_goal');
    const registrationBefore = viewBefore.registrations.get('async_goal');
    assert.ok(definitionBefore !== undefined && registrationBefore !== undefined,
      '装置自检：async_goal 在该 Agent 的可见视图里');

    // 2. 切换语言：volatile 提交把 agentLang: 'en' 写进活 Ref，事件在行 ctx 上派发。
    const settingsEntry = volatileEntries(fork.effectiveConfig)
      .find(({ path }) => path.join('.') === 'settings');
    assert.ok(settingsEntry !== undefined,
      '装置自检：fiber.effectiveConfig 的 settings 子树是活 Ref');
    fork.rawConfig = { settings: { ...settingsEntry.ref.get(), agentLang: 'en' } };
    const candidate = fork.resolveConfig(fork.rawConfig);
    updateVolatile(settingsEntry.ref, candidate.settings);
    fork.ctx.emit('loader/volatile-update', [['settings']]);
    assert.equal(readSnapshot().agentLang, 'en', '事件派发后快照同步重播');
    await tick();
    await tick();
    const second = await assembled('切换语言后');
    assert.deepEqual(
      [second.description, second.parameters.properties.expected.description], textsOf('en'),
      '换成英文后的下一次组稿：两处为英文');

    // 3. 不换对象、不重登记。
    const viewAfter = root.tools.view(agent);
    assert.equal(viewAfter.visible.get('async_goal'), definitionBefore, '登记的定义前后是同一对象');
    assert.equal(viewAfter.registrations.get('async_goal'), registrationBefore, '登记记录前后是同一条');
    assert.equal(viewAfter.registrations.size, viewBefore.registrations.size, '该作用域的登记数不变');
    assert.deepEqual(definitionTexts(definitionBefore), textsOf('en'), '登记对象的两处文本已就地改写');
  } finally {
    await root.fiber.dispose();
  }
  assert.equal(listenerCount(), listenersBefore,
    '处置装载的行：applyHostHalf 留在刷新总线上的监听随之撤销，不外泄给同一进程后面的用例');
}));

hostTest('G25-e：换语窗口内同语——快照已切 zh、广播未到达时组稿，指引段与仍是英文的定义同为英文；组稿挂起在 next() 期间广播到达（定义换成中文），放行后本次指引段仍是入口取到的英文，下一次组稿才同为中文；定义对象身份不变', async () => withIsolatedConfigState(async () => {
  // 反例：指引段语言在 await next() 之后现读快照——换语窗口内（快照已切、广播
  // 未到、定义未刷）同一次请求里指引段已是中文而工具声明仍是英文。宿主在进入
  // 组稿 waterfall 的同一同步段已经快照工具声明，所以指引段语言在入口取定义
  // 当前记录的值，刷新落在 next() 期间只影响下一次组稿。
  const bench = makeBench();
  const registered = bench.engine.definition;
  const toolSet = { admitted: [registered] };
  const step = { agent: bench.agent, scope: bench.agent, toolSet, signal: bench.signal, modelSelection: {} };
  /** `lang` 档指引段两行词典原文，与定义两处文本同序对照。 */
  const guidanceOf = (lang) => [t(lang, 'goal.guidance.scope'), t(lang, 'goal.guidance.conditions')];
  /** 逐字等于 en 或 zh 档词典原文（`of` 给该处的两行）才是该档，否则 undefined。 */
  const langOf = (texts, of) => ['en', 'zh'].find((lang) => texts.every((text, at) => text === of(lang)[at]));
  const guidanceLines = (result) =>
    (result.sections.find((entry) => entry?.name === 'async-tools:goal-continuation')?.text ?? '').split('\n');
  const view = (result) => ({
    def: langOf(definitionTexts(bench.engine.definition), textsOf),
    guide: langOf(guidanceLines(result), guidanceOf)
  });
  try {
    await bench.ready();
    assert.deepEqual(view((await bench.admit(toolSet)).result), { def: 'en', guide: 'en' }, '稳态：定义与指引段同为英文');

    // 1. 换语窗口：快照已切 zh、广播未到达（定义未刷）。
    seedSnapshot({ agentManageGoal: true, agentLang: 'zh' });
    assert.deepEqual(view((await bench.admit(toolSet)).result), { def: 'en', guide: 'en' },
      '窗口内：定义仍英文，指引段同为英文');

    // 2. 入口取值：本次组稿挂起在 next() 里，期间广播到达、定义换成中文。
    const waterfall = (bench.host.listeners.get('system-prompt/assemble') ?? []).at(-1);
    let release = () => {};
    const gate = new Promise((resolveGate) => { release = resolveGate; });
    assert.equal(bench.engine.when(step), true, '装置自检：when 仍准入');
    const hung = waterfall({ sections: [] }, step, () => gate);
    try {
      bench.engine.refreshDescriptions();
      assert.deepEqual(definitionTexts(bench.engine.definition), textsOf('zh'), '装置自检：挂起期间定义已换成中文');
    } finally {
      release({ sections: [] });
    }
    assert.deepEqual(view(await hung), { def: 'zh', guide: 'en' }, '放行后：本次指引段仍是入口取到的英文');
    assert.deepEqual(view((await bench.admit(toolSet)).result), { def: 'zh', guide: 'zh' },
      '广播到达后的下一次组稿同为中文');
    assert.equal(bench.engine.definition, registered, '定义对象身份不变');
  } finally {
    bench.dispose();
  }
}));

// G99 复位共享快照与校验三件套：本文件的用例大量 seedSnapshot/seedDegraded、
// G18 真实接线会武装校验回调（test:inproc 单进程共享模块状态），收尾必须全量
// 清干净——后续套件（index.test T20 的语言档判据、silent-failure 的失效安全
// 判据、config.test 的容忍态判据）读同一批模块状态，遗留的 agentLang/降级标
// 记/armed 回调会把它们染红（TEST-CONFIG-ISOLATION-022：原实现只清两件，本
// 轮补全 armed/callback）。用真实测试（而非 after 钩子——后者在
// isolation=none 下不保证按文件收尾）在文件末尾按序复位。
test('G99：复位共享快照与校验三件套（套件卫生）', () => {
  clearSnapshot();
  clearDegraded();
  registerLiveConfigSource(undefined);
  clearPendingAgentManageGoal();
  setConfigValidationArmed(false);
});
