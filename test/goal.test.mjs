/**
 * 目标继续 async_goal（需求 §3.5/§8.5，设计 §3.7/§8.2.6）。
 *
 * ## 判据 → 各挡什么（受控面；实机面见文件尾「未覆盖」）
 *
 * | 判据 | 挡的缺陷形态 |
 * |---|---|
 * | G1 词典逐字锁（19×2，设计 5.6.1 独立誊录基线） | 改一字、漏一键、多一键 ⇒ 模型文案与拒绝原因失真 |
 * | G2 客户端键与需求原文互锚（label/hint/group/authUnknown 8 串＋字段/组结构） | 设置页文案漂移或组结构缺失 ⇒ 授权入口不可用 |
 * | G3 配置面（默认关、键序、两段式降级、布尔归一） | 开关进不了 schema 或降级链断 ⇒ 授权事实不可靠 |
 * | G4 严格参数（唯一 expected；action/目标文本/未知字段即拒） | 可判别性丢失 ⇒ 继续之外的语义混入 |
 * | G5 资格链（锚身份/Entry 收集/fiber 活性/组合键/服务/执行器/原生可见） | 证据链放水 ⇒ 未证实组合获得写入 |
 * | G6 授权代（unknown/off/换代；旧请求不复活） | 撤权后写入 ⇒ 违反独立授权保证 |
 * | G7 停止双锚（暂停/停止两形态、3e 换算锁、3f/3g 冷回退首触锚＋日志合证——真实时序 created→turn/start→when→execute：无锚旧回合拒／行激活扫描锚旧回合拒新回合放行／冷恢复首个新回合放行／同回合停用观察失败就地作废拒／无锚不新增／读取抛错断锚拒／**漏投递**（早序监听抛错截断派发、同回合停用已生效、本包监听未被调用）拒且下一回合仍拒、送达对照放行／记锚实读 armed 不记锚／**未解析不记锚**（较早 created 监听经公开服务武装、resume 入日志在 floor 前＋同回合停用通知截断→零 resume；变异恢复「未解析也记锚」必红）／**资格失败不记锚→缺证拒**（qualifyAgent 不通过/内部吞掉的异常；补扫后仍不放行旧回合）；状态面、CAS 面） | 回合判据差一或放水 ⇒ 旧回合/旧状态继续（含以更旧 goal/change 或「本包没观察到停用」为旧回合补位、锚晚于回合起点误拒可信新回合、观察失败沿用旧锚或新增条目绕上限、锚后武装仍放行、**未核实锚放行被截断通知的同回合停用**） |
 * | G21 暂停锚与截至点全称约束（⑫-⑯ 分列：等号接受/首 edit 计入链/resume@W 拒/枚举边界/三保守；含回合内编辑放行＝GOAL-PAUSED-EDIT-022） | 锚被后续 edit 移动 ⇒ 新回合误报；窗口混入非 edit/断链 ⇒ 旧前提放行 |
 * | G22 写入结果分类（写前自有码确定拒绝；**写前独立比较**——原始 expected 与实读视图 ID/修订不符即拒、resume 零次，匹配值原样交宿主 CAS；宿主抛错/坏回执（含 {}、数组、字段类型错、带状态 getter 初读即坏）/组装失败一律 resultUnknown＋不重试；回执快照每字段只读一次、判读与组装同值；append-后-emit 注入；进入 resume 与实际提交分列；rc.5 ToolExecutionPipeline 真实派发核对模型侧结果，含 getter 变值对照不出界） | 宿主已提交的写入被报成确定拒绝、或坏回执（含判读与组装之间 getter 变值）流入宿主后置校验变成无 get_goal 指引的通用错误 ⇒ 模型误判 |
 * | G23 测试隔离三件套（capture/restore 往返、直接调用实际包装器的异常路径恢复与顺序反证、负/正对照） | 上游套件遗留 armed/降级 ⇒ 首播容忍用例合跑红；包装器丢 finally ⇒ 隔离失效而测试照绿 |
 * | G24 参数违例文案两语（六类违例逐字、多重违例只报首条、技术标识与回显键名原样、执行入口与真实派发回执随 `agentLang`） | 违例句固定英文，或参数名被译、回显键名被再解释 ⇒ 中文档下模型收到英文拒绝原因或键名失真 |
 * | G25 定义文本的初值语言（构造取当前快照、刷新就地改写且不换对象、广播接线与隔离、真实宿主组稿、换语窗口内指引段与定义同语） | 冷启动 zh 会话的工具说明为英文，刷新时换掉宿主借用的定义对象，或广播未到达的窗口内指引段先行换语 ⇒ 工具说明与指引段语言不一、已登记的定义不再更新 |
 * | G8 写前自检次序（PTC 嵌套/绑定/身份/回合边界） | 自检缺项 ⇒ 传输层或陈旧调用绕过 |
 * | G9 组稿 waterfall（绑定＋指引段；失效安全） | 组稿与执行两套逻辑 ⇒ 指引在无授权处在场 |
 *
 * 实机项（8.2.6 第 1/2/4/6/7/9/10 项的真实请求、目标栏、冷重启实例、PTC 实际派发、
 * internal/dispatch 运行期复核 a–d、模型实际收到的两语违例回执、冷启动与切换语言后
 * 的实际请求）不在本文件；受控替身不冒充实机证据。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';
import { fakeCtx } from './_helpers.mjs';
import { listenerCount, notifySettingsChanged, onSettingsChanged } from '../lib/refresh-bus.js';
import {
  GOAL_FIELD_KEYS, SETTING_FIELD_KEYS, Config, resolveConfig, resolveSettingsValue,
  captureConfigValidationState, restoreConfigValidationState,
  isConfigValidationArmed, setConfigValidationArmed, setConfigValidationDegraded
} from '../lib/config.js';
import {
  attachSnapshotSource, clearDegraded, clearSnapshot, seedDegraded, seedSnapshot,
  captureSettingsSharedState, restoreSettingsSharedState, readDegraded, readSnapshot
} from '../lib/settings.js';
import { TEXT, t } from '../lib/text.js';

// lib/goal.js 顶层静态 import 宿主链包（dsh-tools/dsh-typert-protocol）：离线
// 形态经守卫装载，缺席时宿主面用例自跳过（词典/客户端/配置面不涉宿主锚，
// 照常真跑）。
const goalModule = await loadOfflineSafe('../lib/goal.js');
const hostTest = await hostTestFor('../lib/goal.js');
const { GOAL_TOOL_NAME, GoalStateService, createGoalEngine, strictArgsProblem,
  setGoalCandidateSupplyForTests } = goalModule ?? {};
// 候选供给判定（G-SUPPLY）：生产面恒 false（022 五版宿主 S11/S12/S13 均未
// 提供——设计 §3.7.4 逐组合表「不启用」）。本套件默认翻转为「供给世界」
// 验证 when／execute／注册／组稿的完整逻辑链（受控验证，不构成供给证据）；
// G-SUPPLY 腿单独翻回 false 验证供给未决行为并复原。
if (typeof setGoalCandidateSupplyForTests === 'function') setGoalCandidateSupplyForTests(true);

const ROOT = resolve(import.meta.dirname, '..');

// ─── G1 词典逐字锁（设计 §5.6.1 独立誊录；改动任一侧都红）─────────────────
const DESIGN_GOAL_KEYS = [
  ['goal.tool.description',
    '继续本会话已停止的当前目标；状态、ID 与期待修订先用宿主 get_goal 读取，成功仅以宿主确认的写入为准。',
    'Resume this session\'s current stopped goal; read state, id, and expected revision with the host\'s get_goal first, and treat only a host-confirmed write as success.'],
  ['goal.tool.expected',
    '目标期待值 {id,revision}，按最近一次 get_goal 读取结果填写。',
    'The expected goal ref {id,revision} as read from the most recent get_goal.'],
  ['goal.guidance.scope',
    '本会话开启目标继续后，宿主交付的定时提醒、后台结果等事件开启的新回合即可继续已停止的当前目标；消息来源保持真实。',
    'With goal continuation enabled for this session, resume the current stopped goal in new turns opened by host-delivered events such as scheduled reminders or background results; keep message sources truthful.'],
  ['goal.guidance.conditions',
    '可继续的目标：仍为活动状态但已停止自动续轮，或已暂停（不分暂停来源）。继续须在目标进入该状态之后实际开始的新回合内执行；目标仍在自动续轮、已阻塞、已完成或轮次用尽时不能继续。写入未确认时不自动重试，也不改调原生工具。',
    'Resumable goals: still active but automatic continuation has stopped, or paused (regardless of who paused it). Resume only in a turn that actually started after the goal entered that stopped or paused state; a goal that is still continuing automatically, blocked, completed, or out of rounds cannot be resumed. Never auto-retry an unconfirmed write or fall back to native tools.'],
  ['goal.error.authorizationUnknown',
    '无法确认目标继续授权当前有效；本次不执行继续。',
    'Goal-continuation authorization cannot be confirmed as currently valid; no resume is performed.'],
  ['goal.error.disabled',
    '目标继续开关当前为关闭；不提供继续操作。',
    'Goal continuation is currently disabled; no resume is provided.'],
  ['goal.error.ineligible',
    '本会话未证实具备宿主目标功能资格；不提供继续操作。',
    'This session has no confirmed host goal capability; no resume is provided.'],
  ['goal.error.stale',
    '目标期待值已过期（目标或修订已变化）；重新读取后再试，不自动换用新修订。',
    'The expected goal ref is stale (goal or revision changed); read again and retry without silently adopting a newer revision.'],
  ['goal.error.notResumable',
    '目标当前不可经本工具继续：仍在自动续轮、已阻塞、已完成或轮次已用尽。',
    'The goal cannot be resumed with this tool right now: it is still continuing automatically, blocked, completed, or out of rounds.'],
  ['goal.error.newTurnRequired',
    '继续须在目标进入当前停止或暂停状态之后开始的新回合内执行。',
    'Resuming requires a turn that started after the goal entered its current stopped or paused state.'],
  ['goal.error.combinationUnsupported',
    '当前宿主版本或组合未证实满足安全写入条件，本工具在该范围不可用。',
    'This host version or combination has not been shown to meet the safe-write conditions; the tool is unavailable in that scope.'],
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

test('G1：lib 词典与设计 §5.6.1 逐字互锚（19 键 × 两语；键集无孤儿）', () => {
  for (const [key, zh, en] of DESIGN_GOAL_KEYS) {
    assert.equal(TEXT.zh[key], zh, `${key} 中文逐字（含标点）`);
    assert.equal(TEXT.en[key], en, `${key} English 逐字（含撇号）`);
  }
  const dictKeys = Object.keys(TEXT.zh).filter((key) => key.startsWith('goal.'));
  assert.equal(dictKeys.length, DESIGN_GOAL_KEYS.length, 'goal.* 键集恰为 19，无孤儿键');
});

// ─── G2 客户端键与需求原文互锚（5.7.5 label/hint、5.7.4 group/authUnknown）──
test('G2：client.js 目标继续组结构与 8 串原文逐字在场', () => {
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  const mustContain = [
    'agentManageGoal: "允许 Agent 继续已停止的目标"',
    'agentManageGoal: "Let the agent resume a stopped goal"',
    '"hint.agentManageGoal": "本版不提供插件的目标继续工具。打开此开关也不会启用它。要继续目标，请使用 DSH 的目标栏。"',
    '"hint.agentManageGoal": "This version doesn’t offer the plugin’s goal continuation tool. Turning this setting on won’t make it available. To resume a goal, use DSH’s goal bar."',
    '"group.goalManagement": "目标继续"',
    '"group.goalManagement": "Goal continuation"',
    '"goal.authUnknown": "暂时无法确认目标继续设置。请使用 DSH 的目标栏继续目标。"',
    '"goal.authUnknown": "Couldn’t check the goal continuation setting. Use DSH’s goal bar to resume the goal."'
  ];
  for (const text of mustContain) {
    assert.ok(source.includes(text), `client.js 缺少逐字串：${text.slice(0, 40)}…`);
  }
  // 结构：FIELDS 行 + goal 组（token 之后、advanced 之前，goal: true）。
  assert.ok(/\{ key: "agentManageGoal", label: "agentManageGoal", ms: false, flag: true \}/.test(source),
    'FIELDS 必须有 agentManageGoal 布尔行');
  const goalGroupAt = source.indexOf('{ key: "goalManagement", open: true, fields: ["agentManageGoal"], goal: true }');
  const tokenGroupAt = source.indexOf('{ key: "tokenOptimization", open: true, fields: ["tokenOptimization"], token: true }');
  const advancedGroupAt = source.indexOf('{ key: "advanced",');
  assert.ok(goalGroupAt > tokenGroupAt && goalGroupAt < advancedGroupAt,
    'goalManagement 组必须在 Token 优化组之后、高级设置组之前（需求 5.5 顺序）');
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

/** 复位三件套到模块初始形态（依赖用例前置动作）。 */
function resetSharedConfigState() {
  clearSnapshot();
  clearDegraded();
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

  /** 建一个顶层 Agent（含会话、作用域、可选子代理身份与边界）。 */
  function makeAgent({ id = 'agent-1', subagent = false, turnStart = 5, stepKind = 'start' } = {}) {
    const session = new OfficialSession(id);
    sessionsById.set(id, session);
    if (subagent) session.header.origin = 'subagent';
    const agentScope = { __parent: compositionKey };
    const registrations = [];
    const agent = {
      id,
      status: 'running',
      session,
      ctx: {
        __scope: agentScope,
        tools: {
          register: (definition, options) => {
            registrations.push({ definition, options });
            return () => { registrations.pop(); };
          }
        }
      }
    };
    return { agent, session, registrations, agentScope };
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
  const { agent, session, registrations, agentScope } = host.makeAgent(overrides.agent ?? {});
  // 驱动窗口：currentInitiator 可编程——默认本 Agent，测试可改写。
  host.currentInitiator = agent;
  host.setAgentsService({
    get: (id) => (id === agent.id ? agent : undefined),
    currentInitiator: () => host.currentInitiator,
    turnBoundaryOf: (target) => host.boundary ?? { openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } }
  });
  host.setSessionsService({ get: (id) => host.sessionsById.get(id) });
  async function ready({ manage = true, degraded = false } = {}) {
    if (degraded) { seedDegraded('controlled'); } else { clearDegraded(); }
    if (manage) { seedSnapshot({ agentManageGoal: true, agentLang: 'en' }); } else { clearSnapshot(); }
    await engine.internals.resolveAnchorHub();
  }
  /** 模拟一次步骤 resolve + 真实组稿：登记准入并绑定 toolSet。innerSections
   * 供落位断言注入内层既有段。 */
  async function admit(toolSet, innerSections = []) {
    const admittedFlag = engine.when({ agent, signal, modelSelection: {} });
    const waterfall = (host.listeners.get('system-prompt/assemble') ?? []).at(-1);
    const result = await waterfall({ sections: [] }, {
      agent, scope: agent, toolSet, signal, modelSelection: {}
    }, async () => ({ sections: innerSections }));
    return { admittedFlag, result };
  }
  return { host, engine, dispose, agent, session, signal, registrations, agentScope, ready, admit };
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
  let error;
  try {
    bench.engine.execute({ expected }, exec);
  } catch (thrown) {
    error = thrown;
  }
  assert.ok(error instanceof Error, '必须以错误拒绝');
  assert.equal(error.goalReason, reasonKey, `拒绝理由键 = ${reasonKey}（实际消息：${error.message}）`);
  if (!allowWriteAttempt) {
    assert.equal(bench.host.goals.resumeCalls.length, 0, '拒绝时零写入');
  }
  return error;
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

// ─── G6 授权代 ────────────────────────────────────────────────────────────
hostTest('G6：授权代——unknown/off/换代；旧 toolSet 不复活', async () => {
  const bench = makeBench();
  await bench.ready();
  const toolSet = { admitted: [bench.engine.definition] };
  const { result } = await bench.admit(toolSet);
  assert.ok(result.sections.some((s) => s.name === 'async-tools:goal-continuation'), '组稿注入指引段');

  // 关闭 → state off，执行拒绝 disabled。
  seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
  assert.equal(bench.engine.state().state, 'off', 'state RPC 读 off');
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.disabled');

  // 关→马上开：旧 toolSet 代不符 → authorizationUnknown（不复活）。
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  assert.equal(bench.engine.state().state, 'on');
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.authorizationUnknown');

  // 快照清空 → unknown。
  clearSnapshot();
  assert.equal(bench.engine.state().state, 'unknown');
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.authorizationUnknown');

  // 重新组稿的新 toolSet 可正常执行（换代后新请求按规则继续）。
  await bench.ready();
  const toolSet2 = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet2);
  bench.host.dispatch('agent/created', { agent: bench.agent }); // 首触锚 0（回退分支的证据链起点）
  armStoppedGoal(bench, { revision: 2 });
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet: toolSet2 });
  assert.equal(value.goal.phase, 'active', '写入回执为活动视图');
  assert.equal(bench.host.goals.resumeCalls.length, 1, '恰好一次写入');

  // 代单调：state 的 generation 随迁移递增、同态不增。
  const before = bench.engine.state();
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  assert.equal(bench.engine.state().generation, before.generation, '同态不换代');
});

// ─── G7 停止双锚（3e/f/g 受控）────────────────────────────────────────────
hostTest('G7：停止双锚——暂停/停止两形态、3e 换算锁与边界、3f/3g 冷回退首触锚＋日志合证（真实时序：无锚旧回合拒／行激活扫描旧回合拒新回合放行／冷恢复首个新回合放行／观察失败就地作废拒／无锚不新增／读取抛错断锚拒／漏投递同回合与下一回合拒、送达对照放行／实读 armed 不记锚／**未解析不记锚**（较早 created 监听经公开服务武装＋同回合停用通知截断→补扫锚晚于旧回合→拒、零 resume）／**资格失败不记锚→缺证拒**）', async () => {
  // —— 3e 换算锁：事件序 0 基（seq = 日志长度 = 下一事件序）。暂停形态的
  // 权威载体 = goal/change：锚 = 事件序；回合起点须严格更大。
  {
    const bench = makeBench();
    await bench.ready();
    bench.session.append('goal/change', { operation: 'pause', phase: 'paused' }); // seq=0
    armStoppedGoal(bench, { phase: 'paused' });
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    bench.host.boundary = { openTurnStartSeq: 0, lastStepBoundary: { kind: 'start', seq: 0 } };
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.newTurnRequired');
    bench.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    const value = bench.engine.execute(
      { expected: { id: 'goal-1', revision: 1 } }, { agent: bench.agent, toolSet });
    assert.equal(value.goal.phase, 'active', '暂停形态严格大于锚 → 继续成功');
  }

  // —— 停止形态：goal/activation-changed → disarmed 记录截至点（按 sessionId
  // 过滤；tuple {seq, goalId, revision}——goalId/revision 取自载荷实读）。替身
  // resume 为宿主 commit 同形（提交追加 goal/change 事件、修订+1）——后续腿
  // 的序号因此随已提交次数推进。
  {
    const bench = makeBench();
    await bench.ready();
    armStoppedGoal(bench);
    bench.host.dispatch('agent/created', { agent: bench.agent }); // 首触锚 0（日志空）
    bench.host.dispatch('goal/activation-changed', {
      sessionId: 'other-session', goal: { id: 'goal-1', revision: 1, activation: 'disarmed' }
    });
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    // 他会话的截至点不记入：无截至点记录 → 首触锚回退（created 时日志空 → 锚 0，
    // 锚后无武装提交 → 回合起点 0 >= 锚 → 通过）。
    bench.host.boundary = { openTurnStartSeq: 0, lastStepBoundary: { kind: 'start', seq: 0 } };
    bench.engine.execute({ expected: { id: 'goal-1', revision: 1 } }, { agent: bench.agent, toolSet });
    assert.equal(bench.host.goals.resumeCalls.length, 1, '无本会话截至点 → 首触锚回退通过');

    // 本会话截至点（此前一次已提交 resume 占 seq0 → 观察时日志长度 1）：
    // 截至点 seq=1、零 edit 窗、修订=实读。尚未进入回合（null）→ 拒；
    // 观察后紧跟的首事件即回合起始（openTurnStartSeq = 1 = 截至点）→ 允许
    //（G21-⑫ 等号接受）。
    armStoppedGoal(bench, { revision: 2 });
    bench.host.goals.resumeCalls.length = 0;
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-1', revision: 2, activation: 'disarmed' }
    });
    assert.deepEqual(bench.engine.internals.watermarkFor(bench.session.id),
      { seq: 1, goalId: 'goal-1', revision: 2 }, '截至点为 tuple（id+revision 实读入账）');
    bench.host.boundary = { openTurnStartSeq: null, lastStepBoundary: { kind: 'end', seq: 1 } };
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.newTurnRequired');
    bench.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    bench.engine.execute({ expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
    assert.equal(bench.host.goals.resumeCalls.length, 1, '边界值 openTurn == watermark → 允许（无差一错误）');

    // 截至点更晚（两次已提交 resume＋一条消息后 → 观察时日志长度 3 → 截至点
    // seq=3）：早于截至点的回合 → 拒。
    armStoppedGoal(bench, { revision: 3 });
    bench.host.goals.resumeCalls.length = 0;
    bench.session.append('session/message', {}); // seq=2
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-1', revision: 3, activation: 'disarmed' }
    }); // 截至点 = {seq:3, goalId, revision:3}
    bench.host.boundary = { openTurnStartSeq: 0, lastStepBoundary: { kind: 'start', seq: 0 } };
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.newTurnRequired');
    // 截至点 tuple 的 goalId 与实读目标不一致（载荷是另一目标）→ 保守拒。
    armStoppedGoal(bench, { revision: 4 });
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-other', revision: 4, activation: 'disarmed' }
    }); // 同 seq 覆盖为异目标截至点（同位后观覆盖）
    assert.equal(bench.engine.internals.watermarkFor(bench.session.id).goalId, 'goal-other',
      '同位后观覆盖（更 fresh 的目标状态）');
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.newTurnRequired');
  }

  // —— 3f/3g 冷回退＝首触锚＋日志合证（含时序复核与漏投递反例）。无截至点时不以「本包没观察到停用」作证：disarm 不写会话
  // 日志（rc.5 dsh-goal:627-632 只改进程内激活并 emit），宿主先改运行时再
  // emit（:792-807），派发对早于本监听的抛错不围堵（cordis:829-835/:863-866）
  // ——停用可已生效而本包监听根本未被调用。放行靠日志正向证据：武装只经入
  // 日志的 create/resume 提交（:653/:703、:860-879），未武装时 disarm 是同值
  // 空操作（:795）；故「记锚时运行时实读为 disarmed ＋ 锚后日志无武装提交」
  // ⟹ 运行时自锚起一直 disarmed ⟹ 任何停用先于锚后的回合。真实时序（rc.5
  // 实读）：工厂 initializeAgent 在日志就位后 agents.announce → agent/created
  // （dsh-agent-loop:1586-1596，新建与恢复同径）→ 调用方拿到 Agent 后才驱动
  // turn append turn/start（:744）→ preStep 内求值 when（:686）。when/activation
  // 观察不再记锚（都在回合开始后到达，派发还可被截断）。腿按真实顺序构造
  // （created → turn/start → 首次 when → execute），同形日志、唯一变量＝锚与
  // 武装提交的相对位置、锚是否可信、停用派发是否送达。
  {
    /** 日志同形·前缀：恢复前的旧 edit@0。 */
    const oldEdit = (bench) => {
      bench.session.append('goal/change',
        { operation: 'edit', goal: { id: 'goal-1', revision: 1 } }); // seq=0
    };
    /** 日志同形·回合：turn/start@1（回合起点在数组内、边界取其序）→ message@2。 */
    const sameLogTurn = (bench) => {
      const turn = openTurnAt(bench); // turn/start@1
      bench.session.append('session/message', {}); // seq=2
      assert.equal(turn.seq, 1, '日志同形：turn/start 落 seq 1（各腿同形）');
    };
    /** 行激活时该 Agent 已在册（行晚于 Agent 装载、换行重载）：agents.list
     * 列出它——须在锚模块解析前设置，扫描在解析后补做（sweepLiveAgents）。 */
    const listAsLive = (bench) => {
      const agentsService = bench.host.ctx.get('agents');
      bench.host.setAgentsService({ ...agentsService, list: () => [bench.agent] });
    };

    // 腿一（旧回合，不可信）：本引擎未观察该会话的 created、也未在行激活扫描
    // 中见到它 → 无锚（when 不再记锚）→ 拒、零 resume。旧判据（最近
    // goal/change=0 < 回合起点=1）在此误放行。
    const leg1 = makeBench();
    await leg1.ready();
    armStoppedGoal(leg1);
    oldEdit(leg1);
    sameLogTurn(leg1);
    const toolSet1 = { admitted: [leg1.engine.definition] };
    await leg1.admit(toolSet1);
    assert.equal(leg1.engine.internals.listenFloorFor(leg1.session.id), undefined,
      '腿一：when/activation 观察不记锚 → 无锚');
    assertRejected(leg1, { agent: leg1.agent, toolSet: toolSet1 }, 'goal.error.newTurnRequired');
    assert.equal(leg1.host.goals.resumeCalls.length, 0, '腿一：旧回合零 resume');

    // 腿一之二（行激活扫描·旧回合拒／新回合放行）：该 Agent 在本行激活前已
    // 存在、旧回合已开始（日志 edit@0、turn/start@1、message@2），行激活（锚
    // 模块解析）时扫描在册 → 锚=3 > 回合起点 1 → 旧回合拒；此后进入新回合
    // （turn/start@3）→ 锚 3 <= 3 且锚后无武装提交 → 放行恰一次。
    const leg1b = makeBench();
    armStoppedGoal(leg1b);
    listAsLive(leg1b);
    oldEdit(leg1b);
    sameLogTurn(leg1b);
    await leg1b.ready(); // 锚模块解析 → 补扫在册会话 → 锚 3
    assert.equal(leg1b.engine.internals.listenFloorFor(leg1b.session.id), 3,
      '腿一之二：扫描锚＝行激活时的日志长度（旧回合起点之后）');
    const toolSet1b = { admitted: [leg1b.engine.definition] };
    await leg1b.admit(toolSet1b);
    assertRejected(leg1b, { agent: leg1b.agent, toolSet: toolSet1b }, 'goal.error.newTurnRequired');
    openTurnAt(leg1b); // turn/start@3：行激活之后的新回合
    leg1b.engine.execute({ expected: { id: 'goal-1', revision: 1 } }, { agent: leg1b.agent, toolSet: toolSet1b });
    assert.equal(leg1b.host.goals.resumeCalls.length, 1, '腿一之二：行激活后的新回合照常放行');

    // 腿二（冷恢复后首个新回合，可信正例）：重启前最后一次提交是 resume（武装，
    // 日志 resume@0），重启后会话对象新建 → 运行时回落 disarmed（dsh-goal
    //:781-791）；agent/created 时实读核对 disarmed → 锚=1（早于任何
    // turn/start）→ turn/start@1、message@2 → execute：锚 1 <= 回合起点 1、
    // 锚后无武装提交（resume@0 在锚前）→ 运行时自锚起一直 disarmed → 停用先于
    // 回合 → 放行恰一次。
    const leg2 = makeBench();
    await leg2.ready();
    armStoppedGoal(leg2, { revision: 2 });
    leg2.session.append('goal/change', { operation: 'resume',
      goal: { id: 'goal-1', revision: 2, phase: 'active' } }); // seq=0（重启前）
    leg2.host.dispatch('agent/created', { agent: leg2.agent, source: 'resume' });
    assert.equal(leg2.engine.internals.listenFloorFor(leg2.session.id), 1,
      '腿二：created 即写锚＝当时日志长度（先于任何 turn/start）');
    sameLogTurn(leg2);
    const toolSet2 = { admitted: [leg2.engine.definition] };
    await leg2.admit(toolSet2);
    assert.equal(leg2.engine.internals.listenFloorFor(leg2.session.id), 1,
      '腿二：回合内 when 不动 created 锚');
    assert.equal(leg2.engine.internals.watermarkFor(leg2.session.id), undefined,
      '腿二：确无截至点（走的是回退分支）');
    leg2.engine.execute({ expected: { id: 'goal-1', revision: 2 } }, { agent: leg2.agent, toolSet: toolSet2 });
    assert.equal(leg2.host.goals.resumeCalls.length, 1, '腿二：冷恢复后首个新回合 → 继续成功');
    assert.equal(leg2.host.goals.commitCount, 1, '腿二：恰一次提交');

    // 腿三（同开放回合内一次停用观察**失败**）：created（锚 0）→
    // turn/start@0（开放回合）→ when → 停用观察到达但载荷缺 goal.id（宿主无
    // 目标时不发 goal 键、合成载荷不完整）→ 未入账截至点。载荷本身证明此刻已
    // 停用，旧锚不得沿用——否则「回合起点 0 >= 锚 0」把本回合内的停用错作没
    // 发生而放行。作废＝就地改锚到当前序 1 > 回合起点 0 → 拒、零 resume；此后
    // 进入新回合（turn/start@1）→ 锚 1 <= 1 且锚后无武装提交 → 放行（作废只拒
    // 当前回合，不永久封死）。
    const leg3 = makeBench();
    await leg3.ready();
    armStoppedGoal(leg3);
    leg3.host.dispatch('agent/created', { agent: leg3.agent });
    const turn3 = openTurnAt(leg3); // turn/start@0：开放回合
    assert.equal(turn3.seq, 0, '腿三：回合起点 0');
    const toolSet3 = { admitted: [leg3.engine.definition] };
    await leg3.admit(toolSet3);
    leg3.host.dispatch('goal/activation-changed', { sessionId: leg3.session.id, goal: { activation: 'disarmed' } });
    assert.equal(leg3.engine.internals.watermarkFor(leg3.session.id), undefined,
      '腿三：载荷缺 id/修订 → 未入账截至点');
    assert.equal(leg3.engine.internals.listenFloorFor(leg3.session.id), 1,
      '腿三：观察失败即作废旧锚（改锚到当前序），不沿用 created 锚 0');
    assertRejected(leg3, { agent: leg3.agent, toolSet: toolSet3 }, 'goal.error.newTurnRequired');
    assert.equal(leg3.host.goals.resumeCalls.length, 0, '腿三：观察失败后的同回合零 resume');
    openTurnAt(leg3); // turn/start@1：停用之后的新回合
    leg3.engine.execute({ expected: { id: 'goal-1', revision: 1 } }, { agent: leg3.agent, toolSet: toolSet3 });
    assert.equal(leg3.host.goals.resumeCalls.length, 1, '腿三：作废后进入的新回合照常放行');

    // 腿三之二（失败路径同守上限）：无锚会话的停用观察失败**不得**
    // 新增条目（distrustListenFloor 只改写在册锚）——否则失败路径绕过 1024
    // 上限；无锚会话保持缺证拒。
    const leg3b = makeBench();
    await leg3b.ready();
    armStoppedGoal(leg3b);
    leg3b.host.dispatch('goal/activation-changed', { sessionId: leg3b.session.id, goal: { activation: 'disarmed' } });
    assert.equal(leg3b.engine.internals.listenFloorFor(leg3b.session.id), undefined,
      '腿三之二：无锚会话观察失败不新增锚');
    const toolSet3b = { admitted: [leg3b.engine.definition] };
    await leg3b.admit(toolSet3b);
    assertRejected(leg3b, { agent: leg3b.agent, toolSet: toolSet3b }, 'goal.error.newTurnRequired');

    // 腿四（观察时会话查无／读取抛错 → 断锚）：created（锚 0）→ turn/start@0 →
    // when → 会话注册表读取抛错期间到达完整停用载荷 → 未入账且读不到序号 →
    // 删锚。注册表恢复后同回合仍拒（无锚＝缺证）。
    const leg4 = makeBench();
    await leg4.ready();
    armStoppedGoal(leg4);
    leg4.host.dispatch('agent/created', { agent: leg4.agent });
    openTurnAt(leg4); // turn/start@0
    const toolSet4 = { admitted: [leg4.engine.definition] };
    await leg4.admit(toolSet4);
    const sessionsService = leg4.host.ctx.get('sessions');
    leg4.host.setSessionsService({ get() { throw new Error('registry down'); } });
    leg4.host.dispatch('goal/activation-changed', {
      sessionId: leg4.session.id, goal: { id: 'goal-1', revision: 1, activation: 'disarmed' }
    });
    leg4.host.setSessionsService(sessionsService);
    assert.equal(leg4.engine.internals.watermarkFor(leg4.session.id), undefined, '腿四：读取抛错 → 未入账');
    assert.equal(leg4.engine.internals.listenFloorFor(leg4.session.id), undefined, '腿四：读不到序号 → 断锚');
    assertRejected(leg4, { agent: leg4.agent, toolSet: toolSet4 }, 'goal.error.newTurnRequired');
    assert.equal(leg4.host.goals.resumeCalls.length, 0, '腿四：断锚后同回合零 resume');

    // 腿五（漏投递负例）：created 记锚 0 → 本进程内
    // 武装（resume 提交入日志 seq 0、宿主 armed）→ 当前回合 turn/start@1 >=
    // 锚 → when → **同回合真实 disarm**：宿主先置 disarmed（dsh-goal:793-796）
    // 再 emit（:800），更早注册的监听器同步抛错、派发不围堵（rc.5 cordis
    //:829-835/:863-866）→ 本包监听未被调用：状态已停用、无 goal/change、无
    // 截至点亦无作废。旧判据「锚 0 <= 回合起点 1」在此误放行；新判据：锚后有
    // 武装提交（resume@0）→ 此后的停用何时发生不在日志里 → 同回合拒、零
    // resume；下一回合仍不可证 → 拒。对照：停用派发正常送达 → 截至点 → 新回合
    // 放行（送达的观察是正证，缺席不是）。
    const leg5 = makeBench();
    await leg5.ready();
    leg5.host.dispatch('agent/created', { agent: leg5.agent }); // 锚 0（此时无目标）
    assert.equal(leg5.engine.internals.listenFloorFor(leg5.session.id), 0, '腿五：created 锚 0');
    leg5.session.append('goal/change', { operation: 'resume',
      goal: { id: 'goal-1', revision: 2, phase: 'active' } }); // seq=0：本进程内武装
    armStoppedGoal(leg5, { activation: 'armed', revision: 2 });
    const turn5 = openTurnAt(leg5); // turn/start@1
    leg5.session.append('session/message', {}); // seq=2
    const toolSet5 = { admitted: [leg5.engine.definition] };
    await leg5.admit(toolSet5);
    assert.equal(turn5.seq, 1, '腿五：当前回合起点 1 >= 锚 0（旧判据的放行条件成立）');
    // 宿主 setActivation：先改运行时，再 emit（dsh-goal:793-807）。
    armStoppedGoal(leg5, { activation: 'disarmed', revision: 2 });
    const chain = leg5.host.listeners.get('goal/activation-changed');
    const earlyObserver = () => { throw new Error('early observer exploded'); };
    chain.unshift(earlyObserver); // 早序监听抛错：派发不围堵，后续监听不被调用
    assert.throws(() => leg5.host.dispatch('goal/activation-changed', {
      sessionId: leg5.session.id, goal: { id: 'goal-1', revision: 2, activation: 'disarmed' }
    }), /early observer exploded/, '腿五：宿主 emit 把早序监听的抛错原样外抛（状态已改）');
    chain.splice(chain.indexOf(earlyObserver), 1);
    assert.equal(leg5.engine.internals.watermarkFor(leg5.session.id), undefined, '腿五：本包监听未被调用 → 无截至点');
    assert.equal(leg5.engine.internals.listenFloorFor(leg5.session.id), 0, '腿五：亦无作废，created 锚仍在');
    assertRejected(leg5, { agent: leg5.agent, toolSet: toolSet5 }, 'goal.error.newTurnRequired',
      { expected: { id: 'goal-1', revision: 2 } });
    assert.equal(leg5.host.goals.resumeCalls.length, 0, '腿五：漏投递的同回合零 resume');
    openTurnAt(leg5); // turn/start@3：下一回合——停用何时发生仍不在日志里
    assertRejected(leg5, { agent: leg5.agent, toolSet: toolSet5 }, 'goal.error.newTurnRequired',
      { expected: { id: 'goal-1', revision: 2 } });
    // 对照：重新武装（resume 提交入日志 seq 4）→ 停用派发**送达** → 截至点 → 新回合放行。
    leg5.session.append('goal/change', { operation: 'resume',
      goal: { id: 'goal-1', revision: 3, phase: 'active' } }); // seq=4
    armStoppedGoal(leg5, { activation: 'disarmed', revision: 3 });
    leg5.host.dispatch('goal/activation-changed', {
      sessionId: leg5.session.id, goal: { id: 'goal-1', revision: 3, activation: 'disarmed' }
    });
    assert.deepEqual(leg5.engine.internals.watermarkFor(leg5.session.id), { seq: 5, goalId: 'goal-1', revision: 3 },
      '腿五对照：送达的停用观察入账截至点');
    openTurnAt(leg5); // turn/start@5
    leg5.engine.execute({ expected: { id: 'goal-1', revision: 3 } }, { agent: leg5.agent, toolSet: toolSet5 });
    assert.equal(leg5.host.goals.resumeCalls.length, 1, '腿五对照：送达的停用观察 → 新回合放行');

    // 腿六（记锚前提实读核对）：created 时宿主运行时为 armed（本包监听之前已
    // 有武装——契约外形态，但实读可辨）→ 不记锚；其后停用且派发漏送达 → 无
    // 锚 → 拒。行激活扫描同受核对：在册会话实读 armed → 不记锚。
    const leg6 = makeBench();
    await leg6.ready();
    armStoppedGoal(leg6, { activation: 'armed' });
    leg6.host.dispatch('agent/created', { agent: leg6.agent });
    assert.equal(leg6.engine.internals.listenFloorFor(leg6.session.id), undefined,
      '腿六：created 时实读 armed → 不记锚');
    armStoppedGoal(leg6); // 停用已生效、派发漏送达
    openTurnAt(leg6);
    const toolSet6 = { admitted: [leg6.engine.definition] };
    await leg6.admit(toolSet6);
    assertRejected(leg6, { agent: leg6.agent, toolSet: toolSet6 }, 'goal.error.newTurnRequired');
    const leg6b = makeBench();
    armStoppedGoal(leg6b, { activation: 'armed' });
    listAsLive(leg6b);
    await leg6b.ready();
    assert.equal(leg6b.engine.internals.listenFloorFor(leg6b.session.id), undefined,
      '腿六：扫描时实读 armed → 不记锚');

    // 腿七（未解析不记锚）：宿主先把 Agent 入册
    // （dsh-agent-loop:1586-1596）再派发 agent/created；更早注册的 created
    // 监听经公开服务 resume 武装（dsh-goal:759-774 不限制 announce 完成，
    // resume 入日志 seq 0、运行时 armed rev 2）→ 本包 created 监听运行时锚
    // 模块未解析 → 不记锚（旧实现「按宿主构造记锚」＝未核实锚）→ 同回合
    // 停用（宿主先置 disarmed）且通知被早序监听抛错截断 → hub 解析后补扫：
    // 实读 disarmed → 锚＝补扫时日志长度 3 > 旧回合起点 1 → 旧回合拒、零
    // resume；此后新回合（锚后、无武装提交）照常放行。变异核查：恢复
    // 「未解析也记锚」→ created 锚 1（resume@0 在锚前不入武装判据）→
    // 「回合起点 1 >= 锚 1 ＋ 锚后无武装提交」成立 → 旧回合误放行 → 红。
    const leg7 = makeBench(); // 首个 await 前：锚模块未解析
    armStoppedGoal(leg7); // disarmed rev 1：较早监听经公开服务武装的对象
    listAsLive(leg7); // 宿主已入册：hub 解析后的补扫能见到该会话
    const createdChain = leg7.host.listeners.get('agent/created');
    const earlyArmer = () => {
      // 较早 created 监听经公开 goals 服务武装（真实攻击面：create/resume
      // 只要求精确活 Agent，不限制 announce 完成）。
      leg7.host.goals.resume(leg7.agent, { id: 'goal-1', revision: 1 }); // resume@0
    };
    createdChain.unshift(earlyArmer); // 早序监听先于本包运行（宿主先入册再派发）
    leg7.host.dispatch('agent/created', { agent: leg7.agent });
    createdChain.splice(createdChain.indexOf(earlyArmer), 1);
    assert.equal(leg7.engine.internals.listenFloorFor(leg7.session.id), undefined,
      '腿七：锚模块未解析 → created 不记未核实锚');
    assert.equal(leg7.session.events[0]?.data?.operation, 'resume',
      '腿七：武装提交已入日志（早于本包 created 监听＝在变异形态的锚前）');
    leg7.host.goals.resumeCalls.length = 0; // 早序公开武装不计入本工具写入
    const turn7 = openTurnAt(leg7); // turn/start@1
    leg7.session.append('session/message', {}); // seq=2
    armStoppedGoal(leg7, { activation: 'disarmed', revision: 2 }); // 宿主先置 disarmed
    const chain7 = leg7.host.listeners.get('goal/activation-changed');
    const earlyObserver7 = () => { throw new Error('early observer exploded'); };
    chain7.unshift(earlyObserver7); // 早序监听抛错截断派发（cordis 不围堵）
    assert.throws(() => leg7.host.dispatch('goal/activation-changed', {
      sessionId: leg7.session.id, goal: { id: 'goal-1', revision: 2, activation: 'disarmed' }
    }), /early observer exploded/, '腿七：停用通知被早序监听截断（状态已改）');
    chain7.splice(chain7.indexOf(earlyObserver7), 1);
    assert.equal(leg7.engine.internals.watermarkFor(leg7.session.id), undefined,
      '腿七：本包监听未被调用 → 无截至点');
    await leg7.ready(); // hub 解析 → 补扫：实读 disarmed → 锚 3
    assert.equal(leg7.engine.internals.listenFloorFor(leg7.session.id), 3,
      '腿七：hub 解析后补扫记锚＝当时日志长度（晚于旧回合起点）');
    const toolSet7 = { admitted: [leg7.engine.definition] };
    await leg7.admit(toolSet7);
    assert.equal(turn7.seq, 1, '腿七：旧回合起点 1（变异形态下 >= 未核实锚 1，旧判据会放行）');
    assertRejected(leg7, { agent: leg7.agent, toolSet: toolSet7 }, 'goal.error.newTurnRequired',
      { expected: { id: 'goal-1', revision: 2 } });
    assert.equal(leg7.host.goals.resumeCalls.length, 0, '腿七：未解析期的旧回合零 resume');
    openTurnAt(leg7); // turn/start@3：补扫锚之后的新回合
    leg7.engine.execute({ expected: { id: 'goal-1', revision: 2 } }, { agent: leg7.agent, toolSet: toolSet7 });
    assert.equal(leg7.host.goals.resumeCalls.length, 1, '腿七：补扫锚后的新回合照常放行（不永久封死）');

    // 腿八（资格失败不记锚→缺证拒）：hub 已解析但资格链不通过（qualifyAgent
    // ok:false——其内部吞掉的异常同样落为此形态）→ created 不记锚；资格
    // 恢复后旧回合仍无锚 → 缺证拒、零 resume；hub 解析后的补扫对资格失败
    // 的会话同样不记锚（recordListenFloor 同一核对），其后新回合仍不放行
    // （无锚＝缺证，直到可信锚或截至点出现）。
    const leg8 = makeBench();
    await leg8.ready();
    armStoppedGoal(leg8);
    leg8.host.fiber.state = 0; // 资格失败（fiber 未激活 → ok:false）
    leg8.host.dispatch('agent/created', { agent: leg8.agent });
    assert.equal(leg8.engine.internals.listenFloorFor(leg8.session.id), undefined,
      '腿八：资格失败 → 不记锚');
    leg8.host.fiber.state = 2; // 资格恢复
    openTurnAt(leg8); // turn/start@0（旧回合）
    const toolSet8 = { admitted: [leg8.engine.definition] };
    await leg8.admit(toolSet8);
    assertRejected(leg8, { agent: leg8.agent, toolSet: toolSet8 }, 'goal.error.newTurnRequired');
    assert.equal(leg8.host.goals.resumeCalls.length, 0, '腿八：缺证拒零 resume');
    openTurnAt(leg8); // 新回合——仍无锚（补扫早已跑过、资格失败期无锚可记）
    assertRejected(leg8, { agent: leg8.agent, toolSet: toolSet8 }, 'goal.error.newTurnRequired');
    assert.equal(leg8.host.goals.resumeCalls.length, 0, '腿八：无锚新回合仍缺证拒');
  }
});

hostTest('G7b：状态面与 CAS 面——四种不可继续、宿主抛错默认结果未知、无目标', async () => {
  const bench = makeBench();
  await bench.ready();
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);
  bench.host.boundary = { openTurnStartSeq: 9, lastStepBoundary: { kind: 'start', seq: 9 } };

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
  for (const [shape, reasonKey] of cases) {
    armStoppedGoal(bench, {
      phase: shape.phase,
      activation: shape.activation,
      rounds: shape.rounds,
      max: shape.max
    });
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
    assertRejected(bench, { agent: bench.agent, toolSet }, reasonKey,
      { allowWriteAttempt: reasonKey === 'goal.error.unconfirmed' });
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

// ─── G21 暂停锚与截至点全称约束（GOAL-PAUSED-EDIT-022）──────────────────────
// 基线锚（①-⑪）由 G7（3e 换算锁/等号边界、3f/3g 冷回退首触锚＋日志合证——真实时序
// 九腿，含漏投递负例与送达对照）、
// G7b（状态面）、G14（截至点容量、会话过滤与在册淘汰断锚）承担；此处为增补的
// 互斥分列用例（⑫-⑯）。⑰（冷启动可信新回合对照——放行须同 HOME 真实新回合
// 证据）是真机腿，本文件不执行、交验收。
hostTest('G21：暂停锚不随 edit 移动＋锚一全称约束——⑫-⑯ 分列（GOAL-PAUSED-EDIT-022）', async () => {
  // —— 主场景·暂停形态：pause@0 → 回合@1 → 回合内 edit@2 → 旧判据（任意
  // goal/change 为锚）误报「尚未进入新回合」；暂停锚只认 pause → 放行。
  {
    const bench = makeBench();
    await bench.ready();
    bench.session.append('goal/change',
      { operation: 'pause', goal: { id: 'goal-1', revision: 2 } }); // seq=0（pause 使修订+1）
    armStoppedGoal(bench, { phase: 'paused', revision: 2 });
    bench.session.append('session/message', {}); // seq=1（回合起点）
    bench.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 3 } }); // seq=2（回合内编辑）
    armStoppedGoal(bench, { phase: 'paused', revision: 3 });
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    bench.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    const value = bench.engine.execute(
      { expected: { id: 'goal-1', revision: 3 } }, { agent: bench.agent, toolSet });
    assert.equal(value.goal.phase, 'active', '暂停形态：回合起点>暂停锚 → 放行（edit 不移动锚）');
    assert.deepEqual(bench.host.goals.resumeCalls.at(-1).ref, { id: 'goal-1', revision: 3 },
      'expected 原样 CAS（不自动采用新修订重试）');
  }

  // —— 主场景·停止形态：截至点@0 → 回合@1 → 回合内 edit@2（修订+1）→ 旧锚一
  //（任意 goal/change 严格大于）误拒；截至点四合一按窗口全 edit＋链连续放行。
  {
    const bench = makeBench();
    await bench.ready();
    armStoppedGoal(bench); // active+disarmed, revision 1
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-1', revision: 1, activation: 'disarmed' }
    }); // W={seq:0, goalId, revision:1}
    bench.session.append('session/message', {}); // seq=1（回合起点）
    bench.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 2 } }); // seq=2（回合内编辑）
    armStoppedGoal(bench, { revision: 2 });
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    bench.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    const value = bench.engine.execute(
      { expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
    assert.equal(value.goal.phase, 'active', '停止形态：回合起点≥截至点＋窗口全 edit → 放行（误报修复）');
  }

  // —— ⑫ turn.start=W 接受（不含 edit@W）：G7 已锁（等号边界＝无差一错误）；
  // 此处补链式变体——W 后零 edit，截至点修订＝实读修订（链闭合的空窗形态）。
  {
    const bench = makeBench();
    await bench.ready();
    bench.session.append('session/message', {}); // seq=0
    armStoppedGoal(bench, { revision: 7 });
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-1', revision: 7, activation: 'disarmed' }
    }); // W={seq:1, revision:7}；窗口 [1..) 空 → 7=实读 7
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    bench.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    bench.engine.execute({ expected: { id: 'goal-1', revision: 7 } }, { agent: bench.agent, toolSet });
    assert.equal(bench.host.goals.resumeCalls.length, 1, '⑫ turn.start=W（空窗、链闭合）→ 接受');
  }

  // —— ⑬ 首 edit@W 计入链（该用例 turn.start>W）：edit 恰落截至点位（含端）
  // → 计入修订链（首修订=锚+1）；窗口若按开区间实现则空窗链不闭合必红。
  {
    const bench = makeBench();
    await bench.ready();
    bench.session.append('session/message', {}); // seq=0
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-1', revision: 7, activation: 'disarmed' }
    }); // W={seq:1, revision:7}
    bench.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 8 } }); // seq=1（恰在截至点位）
    armStoppedGoal(bench, { revision: 8 });
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    bench.host.boundary = { openTurnStartSeq: 2, lastStepBoundary: { kind: 'start', seq: 2 } };
    bench.engine.execute({ expected: { id: 'goal-1', revision: 8 } }, { agent: bench.agent, toolSet });
    assert.equal(bench.host.goals.resumeCalls.length, 1, '⑬ 首 edit@W 计入链（窗口含端）→ 接受');
  }

  // —— ⑭ resume@W 拒（维持 ⑧ 口径）：resume 恰落截至点位＝窗口内非 edit →
  // 保守拒（回合起点晚于该事件也不放行——同序边界拒）。
  {
    const bench = makeBench();
    await bench.ready();
    bench.session.append('session/message', {}); // seq=0
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-1', revision: 7, activation: 'disarmed' }
    }); // W={seq:1, revision:7}
    bench.session.append('goal/change',
      { operation: 'resume', goal: { id: 'goal-1', revision: 8 } }); // seq=1（非 edit）
    armStoppedGoal(bench, { revision: 8 });
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    bench.host.boundary = { openTurnStartSeq: 2, lastStepBoundary: { kind: 'start', seq: 2 } };
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.newTurnRequired');
  }

  // —— ⑮ 枚举边界：W 前后混合 pause/edit 各排列。
  {
    // 排列一：pause 在 W 前（seq<W，不入窗口）、edit 在 W 后成链 → 放行。
    const bench = makeBench();
    await bench.ready();
    bench.session.append('goal/change',
      { operation: 'pause', goal: { id: 'goal-1', revision: 2 } }); // seq=0
    bench.session.append('session/message', {}); // seq=1
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-1', revision: 2, activation: 'disarmed' }
    }); // W={seq:2, revision:2}
    bench.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 3 } }); // seq=2（W 位）
    bench.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 4 } }); // seq=3
    armStoppedGoal(bench, { revision: 4 });
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    bench.host.boundary = { openTurnStartSeq: 4, lastStepBoundary: { kind: 'start', seq: 4 } };
    bench.engine.execute({ expected: { id: 'goal-1', revision: 4 } }, { agent: bench.agent, toolSet });
    assert.equal(bench.host.goals.resumeCalls.length, 1, '⑮-一：W 前 pause 不入窗口、W 后 edit 成链 → 放行');

    // 排列二：pause 在 W 后（seq≥W＝窗口内非 edit）→ 保守拒。
    const bench2 = makeBench();
    await bench2.ready();
    bench2.host.dispatch('goal/activation-changed', {
      sessionId: bench2.session.id, goal: { id: 'goal-1', revision: 2, activation: 'disarmed' }
    }); // W={seq:0, revision:2}
    bench2.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 3 } }); // seq=0
    bench2.session.append('goal/change',
      { operation: 'pause', goal: { id: 'goal-1', revision: 4 } }); // seq=1（窗口内非 edit）
    armStoppedGoal(bench2, { revision: 4 });
    const toolSet2 = { admitted: [bench2.engine.definition] };
    await bench2.admit(toolSet2);
    bench2.host.boundary = { openTurnStartSeq: 2, lastStepBoundary: { kind: 'start', seq: 2 } };
    assertRejected(bench2, { agent: bench2.agent, toolSet: toolSet2 }, 'goal.error.newTurnRequired');

    // 排列三：edit 在 W 前（修订与链无涉——链自 W 起）→ 放行（链首=W.revision+1）。
    const bench3 = makeBench();
    await bench3.ready();
    bench3.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 5 } }); // seq=0（W 前）
    bench3.host.dispatch('goal/activation-changed', {
      sessionId: bench3.session.id, goal: { id: 'goal-1', revision: 5, activation: 'disarmed' }
    }); // W={seq:1, revision:5}
    armStoppedGoal(bench3, { revision: 5 });
    const toolSet3 = { admitted: [bench3.engine.definition] };
    await bench3.admit(toolSet3);
    bench3.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    bench3.engine.execute(
      { expected: { id: 'goal-1', revision: 5 } }, { agent: bench3.agent, toolSet: toolSet3 });
    assert.equal(bench3.host.goals.resumeCalls.length, 1, '⑮-三：W 前 edit 不入链（链自 W 起）→ 放行');
  }

  // —— ⑯ 断链/异目标/缺证三保守。
  {
    // 断链：edit 修订跳号（W.revision+2）→ 拒。
    const bench = makeBench();
    await bench.ready();
    bench.host.dispatch('goal/activation-changed', {
      sessionId: bench.session.id, goal: { id: 'goal-1', revision: 1, activation: 'disarmed' }
    }); // W={seq:0, revision:1}
    bench.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 3 } }); // seq=0（跳号：应=2）
    armStoppedGoal(bench, { revision: 3 });
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    bench.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.newTurnRequired');

    // 异目标：窗口内 edit 属另一目标 → 拒。
    const bench2 = makeBench();
    await bench2.ready();
    bench2.host.dispatch('goal/activation-changed', {
      sessionId: bench2.session.id, goal: { id: 'goal-1', revision: 1, activation: 'disarmed' }
    }); // W={seq:0, goalId=goal-1}
    bench2.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-2', revision: 2 } }); // seq=0（异目标）
    armStoppedGoal(bench2, { revision: 2 });
    const toolSet2 = { admitted: [bench2.engine.definition] };
    await bench2.admit(toolSet2);
    bench2.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    assertRejected(bench2, { agent: bench2.agent, toolSet: toolSet2 }, 'goal.error.newTurnRequired');

    // 缺证①：日志读取失败（snapshotEvents 抛错）——停止形态（有截至点）与
    // 暂停形态（有 pause 事件）都拒，不放回旧开放回合。
    const bench3 = makeBench();
    await bench3.ready();
    bench3.host.dispatch('goal/activation-changed', {
      sessionId: bench3.session.id, goal: { id: 'goal-1', revision: 1, activation: 'disarmed' }
    });
    armStoppedGoal(bench3);
    bench3.session.snapshotEvents = () => { throw new Error('log unreadable'); };
    const toolSet3 = { admitted: [bench3.engine.definition] };
    await bench3.admit(toolSet3);
    bench3.host.boundary = { openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } };
    assertRejected(bench3, { agent: bench3.agent, toolSet: toolSet3 }, 'goal.error.newTurnRequired');

    const bench4 = makeBench();
    await bench4.ready();
    bench4.session.append('goal/change',
      { operation: 'pause', goal: { id: 'goal-1', revision: 2 } }); // seq=0
    armStoppedGoal(bench4, { phase: 'paused', revision: 2 });
    bench4.session.snapshotEvents = () => { throw new Error('log unreadable'); };
    const toolSet4 = { admitted: [bench4.engine.definition] };
    await bench4.admit(toolSet4);
    bench4.host.boundary = { openTurnStartSeq: 5, lastStepBoundary: { kind: 'start', seq: 5 } };
    assertRejected(bench4, { agent: bench4.agent, toolSet: toolSet4 }, 'goal.error.newTurnRequired');

    // 缺证②：暂停形态日志可读但无 pause 事件（paused 相无权威载体）→ 拒。
    const bench5 = makeBench();
    await bench5.ready();
    bench5.session.append('goal/change',
      { operation: 'edit', goal: { id: 'goal-1', revision: 2 } }); // seq=0（非 pause）
    armStoppedGoal(bench5, { phase: 'paused', revision: 2 });
    const toolSet5 = { admitted: [bench5.engine.definition] };
    await bench5.admit(toolSet5);
    bench5.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
    assertRejected(bench5, { agent: bench5.agent, toolSet: toolSet5 }, 'goal.error.newTurnRequired');
  }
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
  // 由 G4/G8。
  {
    const { bench, toolSet } = await makePausedBench();
    seedSnapshot({ agentManageGoal: false, agentLang: 'en' });
    assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.disabled');
    await bench.ready();
    // 重播快照换了授权代——须按新代重新组稿准入（G6 换代口径）。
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
    // 读值、过宿主校验、零通用输出错误。修前（先校验源回执再重读组装）判读吃
    // 初读、组装吃再读 → `{objective:{}, phase:'weird'}` 出界 → ToolOutputError。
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

  // 会话类身份不符 → combinationUnsupported（同一 Agent、同一绑定，只换会话类）。
  class ForeignSession {}
  const realSession = bench.agent.session;
  bench.agent.session = new ForeignSession();
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.combinationUnsupported');
  bench.agent.session = realSession;

  // goals 服务非官方类 → combinationUnsupported（隐藏判据运行期复核：经真实
  // 行上下文解析到的服务不是官方 GoalService 实例）。
  const realRowGet = bench.host.rowCtx.get;
  bench.host.rowCtx.get = (name) => (name === 'goals'
    ? { get: () => undefined, resume: () => ({}) }
    : realRowGet(name));
  assertRejected(bench, { agent: bench.agent, toolSet }, 'goal.error.combinationUnsupported');
  bench.host.rowCtx.get = realRowGet;

  // 回合边界：无开放回合 / 步骤已结束 → newTurnRequired。
  await bench.ready();
  const toolSet2 = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet2);
  bench.host.dispatch('agent/created', { agent: bench.agent }); // 首触锚 0（成功腿走回退分支）
  armStoppedGoal(bench);
  bench.host.boundary = { openTurnStartSeq: null, lastStepBoundary: { kind: 'end', seq: 8 } };
  assertRejected(bench, { agent: bench.agent, toolSet: toolSet2 }, 'goal.error.newTurnRequired');
  bench.host.boundary = { openTurnStartSeq: 9, lastStepBoundary: { kind: 'end', seq: 9 } };
  assertRejected(bench, { agent: bench.agent, toolSet: toolSet2 }, 'goal.error.newTurnRequired');

  // 严格参数在执行链内同样拒绝（action 形态）。
  bench.host.boundary = { openTurnStartSeq: 9, lastStepBoundary: { kind: 'start', seq: 9 } };
  let argError;
  try {
    bench.engine.execute(
      { expected: { id: 'goal-1', revision: 1 }, action: 'resume' },
      { agent: bench.agent, toolSet: toolSet2 });
  } catch (error) {
    argError = error;
  }
  assert.ok(argError?.name === 'ToolArgsError', '未知字段 → ToolArgsError');
  assert.equal(bench.host.goals.resumeCalls.length, 0, '参数拒绝零写入');

  // 调用证据捕获：成功执行把 exec.token/callId 记入绑定。
  const value = bench.engine.execute(
    { expected: { id: 'goal-1', revision: 1 } },
    { agent: bench.agent, toolSet: toolSet2, token: 'tok-1', callId: 'call-9' });
  assert.ok(value.goal.phase === 'active', '成功执行（证据捕获用例）');
  assert.deepEqual(bench.engine.internals.bindingFor(toolSet2).lastCall,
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

hostTest('G-SUPPLY（GOAL-ADMISSION-022／GOAL-WRITE-AUTH-01）：候选供给未决 ⇒ agent/created 零登记＋组稿不接线＋when 恒 false＋已登记调用一律拒写（双保险覆盖旧代登记残留）', async () => {
  setGoalCandidateSupplyForTests(false);
  try {
    const bench = makeBench();
    await bench.ready({ manage: true });
    // 装配前排除公开定义贡献：agent/created 不登记（锚照记——证据链独立）。
    bench.host.dispatch('agent/created', { agent: bench.agent });
    assert.equal(bench.registrations.length, 0,
      '供给未决 ⇒ agent/created 不登记 async_goal（公开定义贡献装配前排除——开关开启、资格链齐备也不供给）');
    // 装配前排除指引段贡献：组稿 waterfall 未接线。
    assert.equal((bench.host.listeners.get('system-prompt/assemble') ?? []).length, 0,
      '供给未决 ⇒ system-prompt/assemble 未接线（指引段贡献装配前排除）');
    assert.equal(bench.engine.when({ agent: bench.agent, signal: {} }), false,
      'when 恒 false（双保险：旧代登记残留在册时也不进入模型声明）');
    // 双保险：已登记调用一律拒写、零写入（模拟旧代登记残留/他源影子注册到达执行体）。
    assertRejected(bench, { agent: bench.agent, toolSet: {}, signal: bench.signal },
      'goal.error.combinationUnsupported');
    bench.dispose();
  } finally {
    setGoalCandidateSupplyForTests(true);
  }
  // 对照（受控翻转——验证供给侧逻辑本身，不构成供给证据）：供给为真时照常
  // 登记与接线（G10/G9 等腿即此世界的完整行为链）。
  const bench2 = makeBench();
  await bench2.ready();
  bench2.host.dispatch('agent/created', { agent: bench2.agent });
  assert.equal(bench2.registrations.length, 1, '供给判定为真（测试翻转）⇒ 照常按代理注册');
  assert.ok((bench2.host.listeners.get('system-prompt/assemble') ?? []).length > 0,
    '供给判定为真 ⇒ 组稿 waterfall 接线（指引段贡献在场）');
  bench2.dispose();
});

hostTest('G-SUPPLY-2：原 HOME 升级/行重载——旧代登记随卸载撤净、新代零登记；历史实际发送（旧 toolSet 绑定复用另发）不获旧资格、一律拒写零写入；原生三目标工具不受供给检查影响', async () => {
  // 历史形态（升级前）：供给判定为真（测试翻转模拟已验收世界）——登记＋准入＋
  // toolSet 绑定（真实组稿 waterfall 落 binding）。
  const bench = makeBench();
  await bench.ready();
  bench.host.dispatch('agent/created', { agent: bench.agent });
  assert.equal(bench.registrations.length, 1, '历史形态：旧代按代理登记在场');
  const historicalToolSet = {};
  const { admittedFlag } = await bench.admit(historicalToolSet);
  assert.equal(admittedFlag, true, '历史形态：when 通过并登记准入证据');
  // 升级/行重载：供给判定转 false（022 生产形态）。
  setGoalCandidateSupplyForTests(false);
  try {
    // 行卸载先撤旧代登记（升级链：旧定义不残留——disposers 全撤）。
    bench.dispose();
    assert.equal(bench.registrations.length, 0, '行卸载撤净旧代登记（升级不留残留定义）');
    // 历史实际发送：旧 toolSet 绑定复用另发（模型拿旧工具清单再发请求）——
    // 不获旧资格：when 恒 false、执行入口按供给检查拒写零写入。
    assert.equal(bench.engine.when({ agent: bench.agent, signal: bench.signal }), false,
      '复用旧工具清单另发不获旧资格（when 恒 false）');
    assertRejected(bench, { agent: bench.agent, toolSet: historicalToolSet, signal: bench.signal },
      'goal.error.combinationUnsupported');
    // 行重载新代（新引擎实例、供给检查生效）：零登记、组稿不接线。
    const reloaded = makeBench();
    await reloaded.ready();
    reloaded.host.dispatch('agent/created', { agent: reloaded.agent });
    assert.equal(reloaded.registrations.length, 0, '行重载新代零登记（供给检查跨代有效）');
    assert.equal((reloaded.host.listeners.get('system-prompt/assemble') ?? []).length, 0,
      '行重载新代组稿不接线（指引段贡献装配前排除）');
    // 原生对照：宿主三目标原生工具不受供给检查影响（检查只撤本包 async_goal——
    // 原生目标操作保持，停供语义不扩大）。
    assert.deepEqual([...reloaded.host.nativeDefs.keys()].sort(),
      ['create_goal', 'get_goal', 'update_goal'],
      '原生三目标工具照常在场（供给检查不触碰宿主原生行）');
    await reloaded.dispose();
  } finally {
    setGoalCandidateSupplyForTests(true);
  }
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
  const toolSet = { admitted: [bench.engine.definition] };
  await bench.admit(toolSet);
  bench.host.boundary = { openTurnStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 } };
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

hostTest('G14：截至点表容量淘汰保活性＋会话终结清键＋在册截至点被淘汰断锚', async () => {
  const dispatchDisarm = (host, id) => host.dispatch('goal/activation-changed', {
    sessionId: id, goal: { id: 'goal-1', revision: 1, activation: 'disarmed' }
  });
  const fillSession = (host, id) => host.sessionsById.set(id, { id, header: {}, events: [], seq: 0 });
  const bench = makeBench();
  await bench.ready();
  // 1023 个「当时在册」的填充会话 + 本会话 → 恰好到容量（1024）。
  for (let i = 0; i < 1023; i += 1) {
    fillSession(bench.host, `fill-${i}`);
    dispatchDisarm(bench.host, `fill-${i}`);
  }
  dispatchDisarm(bench.host, bench.session.id);
  assert.notEqual(bench.engine.internals.watermarkFor(bench.session.id), undefined,
    '本会话截至点已记录');
  // 填充会话全部终结；再记录一个新活会话 → 触发淘汰，死者让位。
  for (let i = 0; i < 1023; i += 1) bench.host.sessionsById.delete(`fill-${i}`);
  fillSession(bench.host, 'new-live');
  dispatchDisarm(bench.host, 'new-live');
  assert.notEqual(bench.engine.internals.watermarkFor(bench.session.id), undefined,
    '容量淘汰后**活跃**会话的截至点仍在（不被最旧优先误逐）');
  assert.notEqual(bench.engine.internals.watermarkFor('new-live'), undefined, '新活会话截至点在册');
  assert.equal(bench.engine.internals.watermarkFor('fill-0'), undefined, '被逐的是已终结会话');
  // agent/disposed → 该会话截至点清键。
  bench.host.dispatch('agent/disposed', { agent: bench.agent });
  assert.equal(bench.engine.internals.watermarkFor(bench.session.id), undefined,
    '会话终结即清其截至点观察');

  // —— 在册截至点被淘汰：表满且全部在册 → 最旧优先淘汰**活跃**
  // 会话的截至点，并同步断其首触锚。该会话此后落入「无截至点」回退分支时按缺证
  // 拒——旧回合零 resume，不以淘汰后的「无截至点」放行（旧判据在此会以更旧
  // goal/change 补位而误放行）。时序按真实顺序：created → turn/start → when。
  const evict = makeBench();
  await evict.ready();
  evict.host.dispatch('agent/created', { agent: evict.agent }); // created 锚 0
  const toolSet = { admitted: [evict.engine.definition] };
  openTurnAt(evict); // turn/start@0：旧回合起点（边界取其序）
  await evict.admit(toolSet); // when 在回合开始后（首触取最早，锚仍 0）
  armStoppedGoal(evict);
  dispatchDisarm(evict.host, evict.session.id); // 旧回合内停用 → 截至点 {seq:1}（表内最旧）
  assert.deepEqual(evict.engine.internals.watermarkFor(evict.session.id),
    { seq: 1, goalId: 'goal-1', revision: 1 }, '淘汰前：旧回合内的停用截至点在册');
  assert.equal(evict.engine.internals.listenFloorFor(evict.session.id), 0, '淘汰前：created 锚在册');
  for (let i = 0; i < 1023; i += 1) { // 1023 个在册填充 → 满员 1024
    fillSession(evict.host, `live-${i}`);
    dispatchDisarm(evict.host, `live-${i}`);
  }
  fillSession(evict.host, 'new-live');
  dispatchDisarm(evict.host, 'new-live'); // 触发最旧优先淘汰
  assert.equal(evict.engine.internals.watermarkFor(evict.session.id), undefined,
    '全部在册时最旧优先淘汰的是活会话截至点');
  assert.equal(evict.engine.internals.listenFloorFor(evict.session.id), undefined,
    '淘汰截至点同步断首触锚（证据链破）');
  assert.notEqual(evict.engine.internals.watermarkFor('new-live'), undefined, '新截至点入册');
  // 行为面：旧回合（起点 0 早于已淘汰的停用截至点 1）→ 回退分支按缺证拒。
  assertRejected(evict, { agent: evict.agent, toolSet }, 'goal.error.newTurnRequired');
  assert.equal(evict.host.goals.resumeCalls.length, 0, '淘汰后旧回合零 resume');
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

// ─── G18 写时刻授权现读（021 同型缺陷核查锚）────────────────────────────────
// 021 线盲测发现：写前末读授权读的是本包缓存快照，开关关闭后快照异步刷新
// 延迟>9 秒，窗内旧调用仍写入。022 的换入点是 `loader/volatile-update`
// 监听体的同步 seedSnapshot（lib/settings.js）——本用例用**真实接线**
// （attachSnapshotSource）钉两件事：①「提交事件派发 → 快照换入」没有
// 异步空窗（监听体返回前 state 已见新值，全程零 await）；②串行窗内
// 关开关后，已按旧代准入的在途调用按**写时刻**读数拒绝且零写入（含
// 异步窗口后的复核——不存在补偿性回放写入）。
hostTest('G18：volatile 换入同步生效——在途旧调用按写时刻拒绝且零写入', async () => withIsolatedConfigState(async () => {
  const bench = makeBench();
  await bench.ready();

  // 真实接线：出厂默认（agentManageGoal=false）首播。
  clearSnapshot();
  const liveConfig = {};
  const listeners = new Map();
  const wiringCtx = {
    on: (name, fn) => { listeners.set(name, fn); return () => { listeners.delete(name); }; },
    logger: undefined
  };
  const wiring = attachSnapshotSource(wiringCtx, liveConfig);
  try {
    assert.equal(wiring.seeded, true, '首播快照播报成功');
    assert.equal(bench.engine.state().state, 'off', '首播快照＝出厂默认关');

    // 用户开开关：loader 对同一份活配置对象**原地**改写后同步派发事件
    // 监听体返回前快照必须已是新值（021 缺陷形态＝此刻仍是旧值）。
    liveConfig.agentManageGoal = true;
    listeners.get('loader/volatile-update')();
    assert.equal(bench.engine.state().state, 'on', '监听体同步换入，无异步空窗');

    // 按新代组稿准入（串行窗的「旧调用」形态：toolSet 与绑定取旧代）。
    const toolSet = { admitted: [bench.engine.definition] };
    await bench.admit(toolSet);
    armStoppedGoal(bench, { revision: 2 });

    // 串行窗内关开关：同样同步换入；在途旧调用此刻执行。
    liveConfig.agentManageGoal = false;
    listeners.get('loader/volatile-update')();
    assert.equal(bench.engine.state().state, 'off', '关态同步可见');
    const before = bench.host.goals.resumeCalls.length;
    let rejected = null;
    try {
      bench.engine.execute(
        { expected: { id: 'goal-1', revision: 2 } }, { agent: bench.agent, toolSet });
    } catch (error) { rejected = error; }
    assert.equal(rejected?.goalReason, 'goal.error.disabled', '在途旧调用按写时刻读数拒绝');
    assert.equal(bench.host.goals.resumeCalls.length, before, '零写入');
    // 异步窗口复核：不存在补偿性回放写入。
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(bench.host.goals.resumeCalls.length, before, '异步窗口后仍零写入');
  } finally {
    wiring.dispose();
    assert.equal(listeners.size, 0, '处置撤销 volatile 监听');
    clearSnapshot();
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
  setConfigValidationDegraded(baseline);
  seedDegraded('controlled-degraded');
  seedSnapshot({ agentManageGoal: true, agentLang: 'en' });
  const degradedCallback = captureConfigValidationState().callback;

  const captured = captureSharedConfigState();
  assert.equal(captured.validation.armed, false, '捕获：降级＝未武装（基线在 callback 里）');
  assert.equal(captured.validation.callback, degradedCallback, '捕获：callback 原引用（基线载体）');
  assert.equal(captured.settings.degradedDetail, 'controlled-degraded', '捕获：降级详情');
  assert.equal(captured.settings.snapshot?.agentManageGoal, true, '捕获：快照');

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

  // 基线仍在工作：等值重放放行（降级基线语义未因捕获/恢复破坏）。
  assert.equal(degradedCallback(baseline), baseline, '降级基线等值放行仍成立');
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
  f.ctx.effect = (setup) => {
    const dispose = setup();
    if (typeof dispose === 'function') disposers.push(dispose);
    return dispose;
  };
  f.ctx.inject = () => {};
  applyHostHalf(f.ctx, resolveConfig(config));
  return { ctx: f.ctx, disposers };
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
  // 修前红：指引段语言在 await next() 之后现读快照，换语窗口内（快照已切、广播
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
  setConfigValidationArmed(false);
});
