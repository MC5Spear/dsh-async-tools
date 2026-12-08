/**
 * 配置、夹紧与边界的单测（对应 `docs/design.md` §2/§5.1，需求 §2 的"有界"约定
 * 与 §5.1 的跨字段拦截）。
 *
 * 分两段：
 * - 单元段（离线可跑）：根形态、双向解包、嵌套禁令、自续序列化、回调三形
 *   （武装／降级基线／初始容忍）、两侧判据对账与既有夹紧/枚举/身份透传判据；
 *   布尔开关的候选透传、类型检查判据组与三侧（武装／降级／apply 自检）
 *   同值对账；启动坏值的判据源、解析报告与降级回调（R1–R8：越界／类型／
 *   枚举／整体损坏／非有限数／组序／内联常量三方对账）；
 * - 进程内段（宿主锚在场才跑）：真实 loader／config-editor／settings 链上的
 *   describe 投影、写入拒绝、行身份保护、三形启动、降级基线与运行中非法重载
 *   （替身插件 `test/_host-row-standin.mjs` 挂真实 `Config` 与真实接线）；
 *   启动坏值整份回退与自愈；布尔开关的三路径写入拒绝与启动损坏值降级（A-F10）。
 *
 * 回调形态是模块级状态（宿主行与工具行共用同一模块实例，设计 §5.1）：依赖
 * 初始态的用例入口先复位，武装用例收尾复位——进程内整链测试同进程串行，
 * 不互相污染。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  Config, TOOL_NAMES, clamp, resolveConfig, resolveWait, resolveYield,
  assertCrossFieldOrder, assertPositive, setConfigValidationArmed, setConfigValidationDegraded,
  isConfigValidationArmed, degradedSettingsCallback, resolveSettingsReport, resolveSettingsValue,
  isOwnConfigCandidate, DEFAULT_BOUND_PRESETS, BOOL_KEYS, ENUM_SPECS, SETTINGS_CHECK_SOURCE, readSettingsCallback
} from '../lib/config.js';
import { HOST_SKIP_REASON, loadOfflineSafe } from './_host-gate.mjs';
import { t } from '../lib/text.js';
import { attachSnapshotSource } from '../lib/settings.js';

// ───────────────────────────── 单元段（离线可跑） ─────────────────────────────

test('clamp：缺省取默认值，越界被夹紧', () => {
  assert.equal(clamp(undefined, 20000, 1000, 600000), 20000);
  assert.equal(clamp(null, 20000, 1000, 600000), 20000);
  assert.equal(clamp(5, 20000, 1000, 600000), 1000, '低于下界应抬到下界');
  assert.equal(clamp(9e9, 20000, 1000, 600000), 600000, '高于上界应压到上界');
  assert.equal(clamp(30000, 20000, 1000, 600000), 30000);
});

test('isOwnConfigCandidate：waterfall 候选归属甄别（外来行不得进本包自检）', () => {
  // 甄别标记三形态：带 toolName 的候选须是本包六名之一（命令、两等待、
  // 派生、编排与路由查询）；不带 toolName 的候选（宿主行全量 / volatile
  // 部分补丁 / simplify 最小写回）须整体落在 settings 字段键集内。外来行
  // （subagent / subagent_fork 等）流经本包监听时，甄别缺失会制造假降级
  // 登记——按候选实际键集判归属，不按来源猜测。
  for (const toolName of TOOL_NAMES) {
    assert.equal(isOwnConfigCandidate({ toolName }), true, `本包工具行候选：${toolName}`);
  }
  assert.equal(isOwnConfigCandidate({ toolName: 'subagent' }), false, '外来工具行（宿主 subagent）');
  assert.equal(isOwnConfigCandidate({ toolName: 'subagent', models: ['m'] }), false, '外来工具行带扩展键');
  assert.equal(isOwnConfigCandidate({ settings: { defaultWaitMs: 30000 } }), true, '宿主行全量（settings 子树全为本包键）');
  assert.equal(isOwnConfigCandidate({ settings: { defaultWaitMs: 1 } }), true, 'volatile 部分补丁（嵌套）');
  assert.equal(isOwnConfigCandidate({ defaultWaitMs: 1 }), true, 'volatile 部分补丁（平铺）');
  assert.equal(isOwnConfigCandidate({ settings: { defaultWaitMs: 1, foreignKey: true } }), false, 'settings 混入外来键');
  assert.equal(isOwnConfigCandidate({ defaultWaitMs: 1, host: '127.0.0.1' }), false, '平铺混入外来键（如 webserver 行）');
  assert.equal(isOwnConfigCandidate({ models: ['a'] }), false, '纯外来键行');
  assert.equal(isOwnConfigCandidate({}), false, '空候选不认领（无标记不猜测）');
  assert.equal(isOwnConfigCandidate(undefined), false, '缺席候选');
  assert.equal(isOwnConfigCandidate('not-an-object'), false, '非对象候选');
  // settings 整体不是对象（启动时的整体损坏值）：默认不认领；启动降级期的自检
  // 监听以 allowCorruptSettings 认领它，才能对同一份坏值的再解析走等值跳过。
  // settings:null 等价未设置，任何选项下都不认领。
  for (const raw of ['foo', [1], 42, false]) {
    assert.equal(isOwnConfigCandidate({ settings: raw }), false, `默认不认领整体损坏候选：${JSON.stringify(raw)}`);
    assert.equal(isOwnConfigCandidate({ settings: raw }, { allowCorruptSettings: true }), true,
      `allowCorruptSettings 认领整体损坏候选：${JSON.stringify(raw)}`);
    assert.equal(isOwnConfigCandidate({ settings: raw }, { allowCorruptSettings: false }), false,
      `显式 false 不认领：${JSON.stringify(raw)}`);
  }
  assert.equal(isOwnConfigCandidate({ settings: null }), false, 'settings:null 等价未设置');
  assert.equal(isOwnConfigCandidate({ settings: null }, { allowCorruptSettings: true }), false,
    'settings:null 在 allowCorruptSettings 下仍不认领');
});

test('resolveConfig：默认值符合需求 §5 的约定', () => {
  setConfigValidationArmed(false);
  const c = resolveConfig({ toolName: 'async_run' });
  assert.equal(c.defaultYieldMs, 20000);
  assert.equal(c.defaultWaitMs, 30000);
  assert.equal(c.minWaitMs, 20000);
  assert.equal(c.maxWaitMs, 600000);
  assert.equal(c.jobKind, 'async-command');
  assert.ok(Object.isFrozen(c), '生效配置应被冻结');
});

test('根形态：settings 子树是唯一的 volatile 节点，21 字段默认齐（设计 §5.1）', () => {
  setConfigValidationArmed(false);
  const empty = Config({});
  assert.equal(typeof empty?.settings?.get, 'function',
    'settings 固定路径产生一个 Ref（快照解包取该 Ref 再逐字段）');
  const settings = empty.settings.get();
  const expected = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000, pollIntervalMs: 500,
    maxResultChars: 12000, jobKind: 'async-command', subagentProvider: 'spawn',
    uiLang: 'auto', agentLang: 'en', silentFailureGuard: false,
    workflowProgressLog: false, fullCommandEcho: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    agentManageGoal: false,
    boundPresets: ['dsh-async', 'dsh-async-create']
  };
  assert.deepEqual({ ...settings }, expected, '21 字段默认值一项不差');
});

test('双向输入形态：活根（settings 为 Ref）与平铺输入等价（设计 §5.1）', () => {
  setConfigValidationArmed(false);
  // 嵌套 Ref = loader 给 apply 第二参的活根形态；平铺 = 测试/直调便利形态
  // （等价于 settings 子树内容，normalize 抬身份、搬子树）。
  const viaRef = resolveConfig({ settings: { get: () => ({ minWaitMs: 700 }) } });
  assert.equal(viaRef.minWaitMs, 700);
  const viaNested = resolveConfig({ toolName: 'async_run', settings: { minWaitMs: 700 } });
  assert.equal(viaNested.minWaitMs, 700);
  assert.equal(viaNested.toolName, 'async_run');
  const viaFlat = resolveConfig({ toolName: 'async_run', minWaitMs: 700 });
  assert.equal(viaFlat.minWaitMs, 700, '平铺输入经 normalize 与嵌套输入同判');
  assert.equal(viaFlat.toolName, 'async_run', '平铺输入的身份字段抬回根');
  assert.equal('settings' in viaFlat, false, '输出保持平铺形状（消费者不变）');
  // 字段级假 Ref（旧直调形态）仍然可拆。
  assert.equal(resolveConfig({ silentFailureGuard: { get: () => true } }).silentFailureGuard, true);
});

test('resolveConfig：askUiSeat 默认 sidebar（需求 §5.2），显式两档原样保留', () => {
  setConfigValidationArmed(false);
  // 默认值翻成 sidebar 是需求 §5.2 的验收点：出厂徽标走侧边栏底栏、不占右下角。
  // 显式 overlay/sidebar 都必须原样通过——resolve 不是清洗器，用户显式选的值轮不到它改。
  assert.equal(resolveConfig({ toolName: 'async_agent' }).askUiSeat, 'sidebar',
    '缺省 = sidebar（默认座位的需求锚）');
  assert.equal(resolveConfig({ toolName: 'async_agent', askUiSeat: 'overlay' }).askUiSeat, 'overlay',
    '显式 overlay 保留');
  assert.equal(resolveConfig({ toolName: 'async_agent', askUiSeat: 'sidebar' }).askUiSeat, 'sidebar',
    '显式 sidebar 保留');
  assert.throws(() => resolveConfig({ toolName: 'async_agent', askUiSeat: 'corner' }),
    /\[async-tools\] type violation: askUiSeat must be one of "sidebar" \| "overlay", got "corner"/,
    '枚举外取值被 resolveConfig 拒绝（不静默回默认；启动落进的坏值另走降级，见 resolveSettingsReport 锚）');
});

test('Config 枚举字段：容忍态不抛（启动坏值活着走到自检）；武装态回调与 resolveConfig 拒绝枚举外值并给原因（需求 §5.1/§5.2）', () => {
  setConfigValidationArmed(false);
  // 字段 schema 是 any 透传：启动时落进的枚举外值不能让 `Config()` 在字段层
  // 失败（行不激活、设置卡片消失）。拒绝发生在两处，判据同出于判据源：武装态
  // 的 settings 子树回调（设置网关按 schema 校验合并后的整份配置——枚举外的值
  // 在**写入那一刻**被拒）与 `resolveConfig`（运行侧，任何回调形态下都拒）。
  for (const [override, key] of [[{ uiLang: 'fr' }, 'uiLang'], [{ agentLang: 'jp' }, 'agentLang'], [{ askUiSeat: 'corner' }, 'askUiSeat']]) {
    assert.equal(Config({ settings: override }).settings.get()[key], Object.values(override)[0],
      `容忍态原样放行枚举外值：${key}`);
    assert.throws(() => resolveConfig(override), new RegExp(`${key} must be one of`),
      `resolveConfig 拒绝枚举外值：${key}`);
  }
  setConfigValidationArmed(true);
  try {
    assert.throws(() => Config({ settings: { uiLang: 'fr' } }), /uiLang must be one of "auto" \| "zh" \| "en", got "fr"/);
    assert.throws(() => Config({ settings: { agentLang: 'jp' } }), /agentLang must be one of "en" \| "zh", got "jp"/);
    assert.throws(() => Config({ settings: { askUiSeat: 'corner' } }), /askUiSeat must be one of "sidebar" \| "overlay", got "corner"/);
  } finally {
    setConfigValidationArmed(false);
  }
  // 合法值逐档原样通过（resolve 不是清洗器；volatile Ref 经 resolveConfig 拆包后读值）。
  for (const v of ['auto', 'zh', 'en']) assert.equal(resolveConfig({ uiLang: v }).uiLang, v);
  for (const v of ['en', 'zh']) assert.equal(resolveConfig({ agentLang: v }).agentLang, v);
  for (const v of ['sidebar', 'overlay']) assert.equal(resolveConfig({ askUiSeat: v }).askUiSeat, v);
});

test('resolveConfig：owningPreset 透传——无默认、非 volatile 的行身份字段（设计 §6.2）', () => {
  setConfigValidationArmed(false);
  // 行身份只在两份预设补丁的工具行上声明；resolve 不赋默认值（缺省 = 自定义行、
  // 无归属），有则原样透传（不校验枚举：归属判定交给 TAKEOVER_PRESETS 的 has）。
  assert.equal('owningPreset' in resolveConfig({ toolName: 'async_run' }), false,
    '缺省不带键（自定义行语义，不是字符串 undefined）');
  assert.equal(resolveConfig({ toolName: 'async_run', owningPreset: 'dsh-async' }).owningPreset, 'dsh-async');
  assert.equal(resolveConfig({ toolName: 'async_run', owningPreset: 'dsh-async-create' }).owningPreset, 'dsh-async-create');
  assert.equal(resolveConfig({ toolName: 'async_run', owningPreset: 'someone-elses' }).owningPreset, 'someone-elses',
    '枚举外字符串原样透传（has 判定在后）');
  assert.equal(resolveConfig({ owningPreset: 'dsh-async', settings: {} }).owningPreset, 'dsh-async',
    '嵌套输入的身份字段同样透传');
});

test('resolveConfig：非法配置 fail-fast（只走判据源，文案含键名）', () => {
  setConfigValidationArmed(false);
  // 字段 schema 不拦值（any 透传），单值下界、整数性与 jobKind 非空都由判据源
  // 拒绝；`resolveConfig` 不依赖回调形态，容忍态下同样抛错。设置页保存经武装
  // 态回调走同一段源码，所以非法值在**保存那一刻**就被拒，而不是等到某次工具调用。
  assert.throws(() => resolveConfig({ toolName: 'async_run', minYieldMs: 0 }),
    /\[async-tools\] type violation: minYieldMs=0 is outside the allowed range \[1, 2147483647\]/);
  // 单值下界取不参与跨字段不等式的字段（askExtendMs）：maxWaitMs 越下界会同时
  // 违反三条不等式，冲突组先抛（组序见 B3）。
  assert.throws(() => resolveConfig({ toolName: 'async_run', askExtendMs: 0 }),
    /\[async-tools\] type violation: askExtendMs=0 is outside the allowed range \[1, 2147483647\]/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', maxWaitMs: -1 }),
    /\[async-tools\] cross-field violation: minWaitMs=20000 > maxWaitMs=-1; defaultWaitMs=30000 outside \[minWaitMs=20000, maxWaitMs=-1\]; pollIntervalMs=500 > maxWaitMs=-1/,
    '越下界同时违反三条不等式时只抛冲突组（单值越界留在 error.issues）');
  assert.throws(() => resolveConfig({ toolName: 'async_run', jobKind: '' }),
    /\[async-tools\] jobKind must be a non-empty string/);
  // 跨字段约束：消息沿用既有文案（双侧字段名带值）。
  assert.throws(() => resolveConfig({ toolName: 'async_run', minYieldMs: 5000, maxYieldMs: 1000 }),
    /\[async-tools\] cross-field violation: minYieldMs=5000 > maxYieldMs=1000/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', minWaitMs: 900, maxWaitMs: 800 }),
    /cross-field violation: minWaitMs=900 > maxWaitMs=800/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', defaultYieldMs: 1 }),
    /cross-field violation: defaultYieldMs=1 outside \[minYieldMs=20000, maxYieldMs=600000\]/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', defaultWaitMs: 1 }),
    /cross-field violation: defaultWaitMs=1 outside \[minWaitMs=20000, maxWaitMs=600000\]/);
  // 嵌套输入与平铺输入同一套判据。
  assert.throws(() => resolveConfig({ settings: { minWaitMs: 900, maxWaitMs: 800 } }),
    /cross-field violation: minWaitMs=900 > maxWaitMs=800/);
});

test('schemastery 嵌套禁令：volatile 子树内的字段再挂 volatile 在 resolve 期抛错（设计 §5.1 静态依据）', async () => {
  const { default: z } = await import('@deepseek-ai/schemastery');
  // 反面形态：字段逐个 volatile 且整体包 volatile——schemastery 校验
  // "volatile 字段要求无包围 volatile 的固定对象路径"，resolve 整棵根时即抛
  // （与输入数据无关）。这是全部可编辑字段搬进 settings 子树、字段级摘掉
  // volatile 标记的直接原因。
  const nested = z.object({
    settings: z.transform(
      z.object({ minWaitMs: z.number().default(250).volatile() }),
      (v) => v,
      true
    ).volatile().default({})
  });
  assert.throws(() => nested({}), /volatile fields require a fixed object path/);
});

test('自续序列化：transform callback 经两跳 schema 投影仍可校验（设计 §5.1）', async () => {
  const { default: z } = await import('@deepseek-ai/schemastery');
  setConfigValidationArmed(true);
  try {
    // 服务端近似客户端 decode：z(JSON.parse(JSON.stringify(Config))) 是第一跳，
    // 再序列化一次是第二跳（表单重建一跳、describe 输出一跳）。
    const hop1 = z(JSON.parse(JSON.stringify(Config)));
    assert.throws(() => hop1({ settings: { defaultWaitMs: 1 } }), /cross-field violation/,
      '第一跳后武装拒绝仍在');
    const hop2 = z(JSON.parse(JSON.stringify(hop1)));
    assert.throws(() => hop2({ settings: { defaultWaitMs: 1 } }), /cross-field violation/,
      '第二跳后 callback 仍存活（自续 toJSON 重建自己）');
    assert.equal(hop2({ settings: { defaultWaitMs: 30000 } }).settings.get().defaultWaitMs, 30000,
      '两跳后合法值照常通过');
    // 反例：不带自续 toJSON 的 callback——第一跳仍可校验（toString 缺省即源码文本），
    // 第二跳复活副本丢 callback，transform 抛 "callback is not a function"。
    // 这正是 callback 必须自续的原因。
    const plainNode = z.transform(
      z.object({ minWaitMs: z.number().default(250), maxWaitMs: z.number().default(600000) }),
      (v) => {
        if (v.minWaitMs > v.maxWaitMs) throw new Error('plain violation');
        return v;
      },
      true
    ).volatile().default({});
    const plainRoot = z.object({ settings: plainNode });
    const plain1 = z(JSON.parse(JSON.stringify(plainRoot)));
    assert.throws(() => plain1({ settings: { minWaitMs: 9, maxWaitMs: 1 } }), /plain violation/,
      '反例：无自续一跳仍可校验');
    const plain2 = z(JSON.parse(JSON.stringify(plain1)));
    assert.throws(() => plain2({ settings: { minWaitMs: 9, maxWaitMs: 1 } }), /callback is not a function/,
      '反例：无自续两跳后 callback 丢失');
  } finally {
    setConfigValidationArmed(false);
  }
});

test('武装态：五条链式不等式在 schema 层拒绝，消息双侧字段名齐备（设计 §5.1/§5.4）', () => {
  setConfigValidationArmed(true);
  try {
    assert.equal(isConfigValidationArmed(), true, '武装状态位可读');
    const cases = [
      [{ minYieldMs: 5000, maxYieldMs: 1000 }, /minYieldMs=5000 > maxYieldMs=1000/],
      [{ defaultYieldMs: 1, minYieldMs: 1000 }, /defaultYieldMs=1 outside \[minYieldMs=1000, maxYieldMs=600000\]/],
      [{ minWaitMs: 500, maxWaitMs: 100 }, /minWaitMs=500 > maxWaitMs=100/],
      [{ defaultWaitMs: 1 }, /defaultWaitMs=1 outside \[minWaitMs=20000, maxWaitMs=600000\]/],
      [{ pollIntervalMs: 900, maxWaitMs: 100 }, /pollIntervalMs=900 > maxWaitMs=100/]
    ];
    for (const [value, pattern] of cases) {
      assert.throws(() => Config({ settings: { ...value } }), (error) => {
        assert.match(error.message, /^\[async-tools\] cross-field violation: /);
        assert.match(error.message, pattern);
        return true;
      }, `武装态必须拒绝 ${JSON.stringify(value)}`);
    }
    // 多条违例合并为一条消息（'; ' 连接；默认值自身会带出区间违例，中间项不逐字断言）。
    assert.throws(
      () => Config({ settings: { minYieldMs: 5000, maxYieldMs: 1000, minWaitMs: 500, maxWaitMs: 100 } }),
      /minYieldMs=5000 > maxYieldMs=1000[^\n]*;[^\n]*minWaitMs=500 > maxWaitMs=100/
    );
    // 初始态对照：同款非法值放行（启动容错），运行侧第二道防线仍拒。
    setConfigValidationArmed(false);
    const tolerated = Config({ settings: { defaultWaitMs: 1 } });
    assert.equal(tolerated.settings.get().defaultWaitMs, 1, '初始态原样放行非法值');
    assert.throws(() => resolveConfig({ settings: { defaultWaitMs: 1 } }),
      /\[async-tools\] cross-field violation: defaultWaitMs=1 outside/,
      '初始态的运行侧判据（判据源）仍拒绝，且文案与武装态逐字一致');
  } finally {
    setConfigValidationArmed(false);
  }
});

test('降级态（回调三形＋降级基线）：基线等值放行、不同非法拒绝、不同合法放行（设计 §5.1）', () => {
  // 基线＝降级时刻自检失败的已解析 settings 值：与它深度相等的输入放行
  // （回调无法区分 loader 再解析与用户原样重存），其余照常五条校验。
  const baseline = resolveSettingsValue({ settings: { defaultWaitMs: 1 } });
  assert.equal(baseline.defaultWaitMs, 1, '基线取当次已解析值（不因跨字段违例抛错）');
  const callback = degradedSettingsCallback(baseline);

  // ① 基线等值（含逐字段相等的对象副本）→ 原样放行。
  const again = { ...baseline };
  assert.equal(callback(again), again, '基线等值输入放行（原样重存同一非法值＝放行）');

  // ② 与基线不同的非法值 → 拒绝，消息与武装态同形（带值、双侧字段名）。
  assert.throws(() => callback({ ...baseline, defaultWaitMs: 2 }), /cross-field violation: defaultWaitMs=2 outside/);
  assert.throws(() => callback({ ...baseline, minWaitMs: 999999 }), /cross-field violation: minWaitMs=999999 > maxWaitMs/);

  // ②b 只改其他合法字段、不修复非法字段（设计 §8.2 验收形态）：合并结果与
  // 基线不等（pollIntervalMs 变了）但非法字段仍在（defaultWaitMs=1）——照拒。
  //    「先把非法字段修好再改别的」是唯一出路，不能靠改无关字段绕过降级。
  assert.throws(() => callback({ ...baseline, pollIntervalMs: 700 }), /cross-field violation: defaultWaitMs=1 outside/,
    '只改其他合法字段（非法字段原样）的提交照常拒绝');

  // ③ 与基线不同的合法值 → 放行（降级不拦合法修复）。
  const legal = callback({ ...baseline, defaultWaitMs: 30000 });
  assert.equal(legal.defaultWaitMs, 30000, '不同合法值照常放行');

  // ④ 键集不同（多键/少键）不算基线等值——深度相等按 20 键全集判。
  assert.throws(() => callback({ ...baseline, extra: 1 }), /cross-field violation/,
    '多出未知键不按基线等值放行');

  // ⑤ 自续序列化往返后基线语义不变（两跳 schema 投影的硬性约束；复活方式与
  //    schemastery 对端一致：new Function 求值 toJSON 的自重建表达式）。
  const serialized = JSON.parse(JSON.stringify({ cb: callback })).cb;
  assert.equal(typeof serialized, 'string', 'toJSON 产出自重建表达式字符串');
  const revived = new Function(`return ${serialized}`)();
  assert.equal(typeof revived, 'function', '经 toJSON 自续表达式复活为函数');
  assert.equal(revived({ ...baseline }).defaultWaitMs, 1, '复活副本对基线等值输入放行且携带原值');
  assert.throws(() => revived({ ...baseline, defaultWaitMs: 2 }), /cross-field violation: defaultWaitMs=2/,
    '复活副本对与基线不同的非法值照常拒绝');
  assert.ok(!/BASELINE\s*=\s*\[native/.test(String(callback)), '基线以 JSON 字面量嵌入源码（不引用闭包）');

  // ⑥ 最小形状 raw（simplify 写回剥除与默认值相等的键）再解析给同一份已解析
  //    值——基线比较落在已解析值上，剥键不产生假差异（loader 写回形态）。
  const defaults = resolveSettingsValue({});
  const fromStripped = resolveSettingsValue({ settings: { defaultWaitMs: 1 } });
  const fromFullKeys = resolveSettingsValue({ settings: { ...defaults, defaultWaitMs: 1 } });
  assert.deepEqual(fromStripped, fromFullKeys, '剥键 raw 与全量 raw 解析出同一份基线值（无假差异）');
  assert.equal(callback({ ...fromStripped }).defaultWaitMs, callback({ ...fromFullKeys }).defaultWaitMs,
    '两形状解析值对降级回调同等放行（基线等值）');
});

test('降级态切换：setConfigValidationDegraded 置未武装；setConfigValidationArmed(true) 清基线再武装（设计 §5.1）', () => {
  try {
    const baseline = resolveSettingsValue({ settings: { defaultWaitMs: 1 } });
    setConfigValidationDegraded(baseline);
    assert.equal(isConfigValidationArmed(), false, '降级记作未武装');
    const again = Config({ settings: { defaultWaitMs: 1 } });
    assert.equal(again.settings.get().defaultWaitMs, 1, '活 schema 节点挂降级回调：基线等值 resolve 放行（行不死）');
    assert.throws(() => Config({ settings: { defaultWaitMs: 2 } }), /cross-field violation: defaultWaitMs=2/,
      '活 schema 节点挂降级回调：与基线不同的非法值拒绝');

    // 合法修复 → 换回无基线武装回调：同一份基线等值输入现在照常拒绝
    // （原样重存只在降级期间放行）。
    setConfigValidationArmed(true);
    assert.equal(isConfigValidationArmed(), true, '合法修复后重新武装');
    assert.throws(() => Config({ settings: { defaultWaitMs: 1 } }), /cross-field violation: defaultWaitMs=1/,
      '清基线后原样重存不再放行（武装态对一切非法输入拒绝）');
  } finally {
    setConfigValidationArmed(false);
  }
});

// ────── UI-SETTINGS-STARTUP-RECOVERY-01：启动坏值的判据源、报告与降级回调（设计 §4）──────

/** 取抛错信息；不抛则返回 `'pass'`。 */
function thrownMessage(fn) {
  try {
    fn();
    return 'pass';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** 取抛出的错误对象本身；不抛则返回 `undefined`。 */
function thrownError(fn) {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}

test('R1 启动坏值——越界／上界／整数／固定区间／类型：容忍态 Config 不抛，resolveConfig 拒绝，报告条目带 kind／raw／rawReadable', () => {
  setConfigValidationArmed(false);
  const cases = [
    [{ pollIntervalMs: -5 }, 'range', 'pollIntervalMs=-5 is outside the allowed range [1, 2147483647]'],
    [{ maxWaitMs: 2147483648 }, 'range', 'maxWaitMs=2147483648 is outside the allowed range [1, 2147483647]'],
    [{ maxResultChars: 1.5 }, 'type', 'maxResultChars must be an integer, got 1.5'],
    [{ maxResultChars: 2000000 }, 'range', 'maxResultChars=2000000 is outside the allowed range [1, 1000000]'],
    [{ askTimeoutMs: 5 }, 'range', 'askTimeoutMs=5 is outside the allowed range [10000, 600000]'],
    [{ subagentProvider: 5 }, 'type', 'subagentProvider must be a string, got 5']
  ];
  for (const [override, kind, segment] of cases) {
    const key = Object.keys(override)[0];
    const raw = override[key];
    let tolerated = null;
    assert.doesNotThrow(() => { tolerated = Config({ settings: override }); }, `容忍态 Config 不抛：${key}`);
    assert.equal(tolerated.settings.get()[key], raw, `容忍态原值透传：${key}`);
    const message = thrownMessage(() => resolveConfig({ settings: override }));
    assert.equal(message, `[async-tools] type violation: ${segment}`, `resolveConfig 的文案含键名与类别词：${key}`);
    const report = resolveSettingsReport({ settings: override });
    assert.deepEqual(report.issues.map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable]),
      [[key, kind, raw, true]], `报告恰一条、kind 为 ${kind}：${key}`);
    assert.equal(report.issues[0].message, segment, `条目正文与抛错段逐字一致：${key}`);
    assert.equal(report.issues[0].peers, undefined, `单字段条目不带 peers：${key}`);
    assert.equal(report.value[key], raw, `基线取当次已解析值：${key}`);
    assert.equal(report.settingsRaw[key], raw, `原值层保留：${key}`);
  }
});

test('R2 启动坏值——枚举外值、jobKind 两档、askUiSeat 值域：报告条目的 kind 与文案；空白 jobKind 合法；降级后生效出厂默认', () => {
  setConfigValidationArmed(false);
  const cases = [
    [{ uiLang: 'fr' }, 'type', 'uiLang must be one of "auto" | "zh" | "en", got "fr"'],
    [{ agentLang: 'jp' }, 'type', 'agentLang must be one of "en" | "zh", got "jp"'],
    [{ askUiSeat: 'corner' }, 'type', 'askUiSeat must be one of "sidebar" | "overlay", got "corner"'],
    [{ jobKind: 5 }, 'type', 'jobKind must be a string, got 5'],
    [{ jobKind: '' }, 'jobKindEmpty', 'jobKind must be a non-empty string']
  ];
  for (const [override, kind, segment] of cases) {
    const key = Object.keys(override)[0];
    const report = resolveSettingsReport({ settings: override });
    assert.deepEqual(report.issues.map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable]),
      [[key, kind, override[key], true]], `报告恰一条、kind 为 ${kind}：${key}`);
    assert.equal(report.issues[0].message, segment);
    assert.equal(thrownMessage(() => resolveConfig(override)), `[async-tools] ${kind === 'type' ? 'type violation: ' : ''}${segment}`,
      `resolveConfig 文案：${key}`);
  }
  // 只含空白的 jobKind 合法（不被当成空串）。
  assert.deepEqual(resolveSettingsReport({ settings: { jobKind: ' ' } }).issues, [], '空白 jobKind 合法');
  assert.equal(resolveConfig({ jobKind: ' ' }).jobKind, ' ', '空白 jobKind 原样生效');
  // askUiSeat 值域外：进 issues，降级后的生效值是出厂默认 sidebar。
  assert.equal(resolveConfig({}).askUiSeat, 'sidebar', '降级快照取出厂默认');
  // 多条坏值的收集顺序＝判据源组序：冲突 → 数值 → 枚举 → jobKind → provider → 布尔。
  const multi = resolveSettingsReport({ settings: { uiLang: 'fr', jobKind: '', askTakeover: 'x', pollIntervalMs: -5 } });
  assert.deepEqual(multi.issues.map((issue) => issue.key), ['pollIntervalMs', 'uiLang', 'jobKind', 'askTakeover']);
  assert.deepEqual(multi.issues.map((issue) => issue.kind), ['range', 'type', 'jobKindEmpty', 'type']);
});

test('R3 三侧同值同文案：武装／降级（非基线）／resolveConfig 对同一组非法值同判；判据源内联常量与 budget-limits 三方相等', async () => {
  const defaults = resolveSettingsValue({});
  const cases = [
    { pollIntervalMs: -5 }, { maxResultChars: 1.5 }, { askTimeoutMs: 5 }, { subagentProvider: 5 }, { askExtendMs: 0 },
    { uiLang: 'fr' }, { agentLang: 'jp' }, { askUiSeat: 'corner' }, { jobKind: 5 }, { jobKind: '' },
    { silentFailureGuard: 'not-a-boolean' }, { askTakeover: 'INVALID_BOOLEAN' },
    { silentFailureGuard: 'A', askTakeover: 'B' },
    { boundPresets: 'oops' }, { boundPresets: ['a', ''] }, { boundPresets: ['a', 'a'] },
    { minYieldMs: 5000, maxYieldMs: 1000 }, { defaultYieldMs: 1, minYieldMs: 1000 },
    { minWaitMs: 500, maxWaitMs: 100 }, { defaultWaitMs: 1 }, { pollIntervalMs: 900, maxWaitMs: 100 }
  ];
  const degraded = degradedSettingsCallback(resolveSettingsValue({ settings: { pollIntervalMs: 700 } }));
  setConfigValidationArmed(true);
  try {
    for (const override of cases) {
      const value = { ...defaults, ...override };
      const armed = thrownMessage(() => Config({ settings: value }));
      const viaDegraded = thrownMessage(() => degraded({ ...value }));
      const runtime = thrownMessage(() => resolveConfig(override));
      assert.notEqual(armed, 'pass', `武装态必须拒绝：${JSON.stringify(override)}`);
      assert.equal(viaDegraded, armed, `降级态（非基线）与武装态同文案：${JSON.stringify(override)}`);
      assert.equal(runtime, armed, `resolveConfig 与武装态同文案：${JSON.stringify(override)}`);
    }
    // 判据源不恒拒：出厂默认与逐档合法值经武装回调全部通过。
    assert.doesNotThrow(() => Config({ settings: { ...defaults } }), '出厂默认通过');
    const legal = [
      { pollIntervalMs: 1 }, { maxWaitMs: 2147483647 }, { maxResultChars: 1000000 }, { askTimeoutMs: 10000 },
      { askExtendMs: 2147483647 }, { subagentProvider: '  ' }, { jobKind: 'custom-kind' },
      { boundPresets: [] }, { uiLang: 'en' }, { agentLang: 'zh' }, { askUiSeat: 'overlay' },
      { silentFailureGuard: true }, { askTakeover: true }, { workflowProgressLog: true },
      { fullCommandEcho: true }, { agentManageGoal: true }
    ];
    for (const override of legal) {
      assert.doesNotThrow(() => Config({ settings: { ...defaults, ...override } }), `合法值通过：${JSON.stringify(override)}`);
      assert.doesNotThrow(() => resolveConfig(override), `resolveConfig 合法值通过：${JSON.stringify(override)}`);
    }
  } finally {
    setConfigValidationArmed(false);
  }
  // 判据源只含内联值：复活后的函数没有模块作用域，出现模块标识符即 ReferenceError。
  assert.doesNotMatch(SETTINGS_CHECK_SOURCE, /\bFIELD_MIN\b|\bFIELD_MAX\b|SETTING_FIELD_KEYS|LOG_PREFIX|ORDERED_PAIRS/,
    '判据源不得引用模块标识符');
  const inlineNumeric = JSON.parse(/\nvar NUMERIC_SPECS = (\[[^\n]+\]);/.exec(SETTINGS_CHECK_SOURCE)[1]);
  const limits = await import('../lib/budget-limits.js');
  assert.deepEqual(inlineNumeric,
    Object.keys(limits.FIELD_MIN).map((key) => [key, limits.FIELD_MIN[key], limits.FIELD_MAX[key], key === 'maxResultChars']),
    '判据源数值表的内联值＝lib/budget-limits.js 的 FIELD_MIN／FIELD_MAX（整数字段只有 maxResultChars）');
  const inlineEnums = JSON.parse(/\nvar ENUM_SPECS = (\[[^\n]+\]);/.exec(SETTINGS_CHECK_SOURCE)[1]);
  assert.deepEqual(inlineEnums, ENUM_SPECS, '判据源枚举表的内联值＝模块导出的 ENUM_SPECS');
  const inlineBools = JSON.parse(/\nvar BOOL_KEYS = (\[[^\n]+\]);/.exec(SETTINGS_CHECK_SOURCE)[1]);
  assert.deepEqual(inlineBools, [...BOOL_KEYS], '判据源布尔表的内联值＝模块导出的 BOOL_KEYS');
  assert.deepEqual([...BOOL_KEYS],
    ['silentFailureGuard', 'askTakeover', 'workflowProgressLog', 'fullCommandEcho', 'agentManageGoal'],
    '布尔键恰五键（按字段声明顺序）');
  assert.deepEqual(ENUM_SPECS.map(([key]) => key), ['uiLang', 'agentLang', 'askUiSeat'], '枚举表含 askUiSeat（021 在用枚举）');
  const allKeys = [...inlineNumeric, ...inlineEnums].map(([key]) => key).concat(inlineBools, ['jobKind', 'subagentProvider', 'boundPresets']);
  assert.equal(new Set(allKeys).size, 21, '判据源覆盖 21 个设置键、不重复');
  assert.equal(allKeys.some((key) => /token/i.test(key)), false, '无 Token 键（021 没有 Token 字段段）');
  // 对照实现：assertCrossFieldOrder 与判据源对冲突同判（不参与 resolveConfig）。
  const conflicts = cases.filter((override) => resolveSettingsReport({ settings: override }).issues.some((issue) => issue.kind === 'conflict'));
  assert.equal(conflicts.length, 5, '五条不等式各有一条冲突样本');
  for (const override of conflicts) {
    assert.throws(() => assertCrossFieldOrder({ ...defaults, ...override }), /cross-field|must lie within|\[async-tools\] (min|max|poll)/,
      `对照实现对冲突同判：${JSON.stringify(override)}`);
  }
  assert.doesNotThrow(() => assertCrossFieldOrder(resolveConfig({})), '对照实现对合法配置通过');
});

test('R4（C1）resolveConfig 对越界值只走判据源：消息不含旧文案；assertPositive 仍可直测', () => {
  setConfigValidationArmed(false);
  const message = thrownMessage(() => resolveConfig({ settings: { pollIntervalMs: -5 } }));
  assert.equal(message, '[async-tools] type violation: pollIntervalMs=-5 is outside the allowed range [1, 2147483647]');
  assert.doesNotMatch(message, /positive finite|expected number/, '不再出现旧的断言文案或 schemastery 文案');
  assert.throws(() => assertPositive(0, 'demo'), /must be a positive finite number/, 'assertPositive 导出且可直测');
  assert.doesNotThrow(() => assertPositive(1, 'demo'));
});

test('R5（B3）冲突优先于 type：{defaultWaitMs: 1, askTakeover: "X"} 三侧只抛 cross-field，error.issues 两条且冲突在前', () => {
  const defaults = resolveSettingsValue({});
  const value = { ...defaults, defaultWaitMs: 1, askTakeover: 'X' };
  const sides = {
    resolve: () => resolveConfig({ settings: { defaultWaitMs: 1, askTakeover: 'X' } })
  };
  setConfigValidationArmed(true);
  sides.armed = () => Config({ settings: value });
  try {
    for (const [name, run] of Object.entries(sides)) {
      const error = thrownError(run);
      assert.ok(error instanceof Error, `${name} 侧必须拒绝`);
      assert.equal(error.message, '[async-tools] cross-field violation: defaultWaitMs=1 outside [minWaitMs=20000, maxWaitMs=600000]',
        `${name} 侧只抛冲突组`);
      assert.doesNotMatch(error.message, /type violation/, `${name} 侧消息不含 type violation`);
      assert.deepEqual(error.issues.map((issue) => [issue.key, issue.kind]),
        [['defaultWaitMs', 'conflict'], ['askTakeover', 'type']], `${name} 侧 error.issues 带全部条目、冲突在前`);
      assert.deepEqual(error.issues[0].peers, ['minWaitMs'], '冲突条目的 peers＝参与该不等式的其余字段');
    }
  } finally {
    setConfigValidationArmed(false);
  }
  const degraded = degradedSettingsCallback(resolveSettingsValue({ settings: { pollIntervalMs: 700 } }));
  const viaDegraded = thrownError(() => degraded(value));
  assert.equal(viaDegraded.message, '[async-tools] cross-field violation: defaultWaitMs=1 outside [minWaitMs=20000, maxWaitMs=600000]',
    '降级态（非基线）同文案');
});

test('R6 settings 整体非对象：容忍态 Config 不抛、resolveConfig 抛 corrupt 文案、报告恰一条 key:null；settings:null 等价缺席', () => {
  setConfigValidationArmed(false);
  for (const raw of ['foo', [1, 2], 42, false]) {
    let tolerated = null;
    assert.doesNotThrow(() => { tolerated = Config({ settings: raw }); }, `容忍态 Config 不抛：${JSON.stringify(raw)}`);
    if (Array.isArray(raw)) assert.deepEqual(tolerated.settings.get(), raw, '数组原样透传');
    else assert.equal(tolerated.settings.get(), raw, `原值原样透传：${JSON.stringify(raw)}`);
    assert.equal(thrownMessage(() => resolveConfig({ settings: raw })),
      `[async-tools] type violation: settings must be an object, got ${JSON.stringify(raw)}`,
      `resolveConfig 抛 corrupt 文案：${JSON.stringify(raw)}`);
    const error = thrownError(() => resolveConfig({ settings: raw }));
    assert.deepEqual(error.issues.map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable]),
      [[null, 'corrupt', raw, true]], `恰一条 corrupt：${JSON.stringify(raw)}`);
    const report = resolveSettingsReport({ settings: raw });
    assert.deepEqual(report.issues.map((issue) => issue.key), [null]);
    assert.equal(Object.keys(report.value).length, 21, '基线仍是 21 键对象');
    assert.ok(Object.values(report.value).every((entry) => entry === undefined), '整体损坏时基线各键都是 undefined');
  }
  // null 与缺席等价：不视为损坏、不登记问题、解析成出厂默认。
  for (const input of [{}, { settings: null }]) {
    const report = resolveSettingsReport(input);
    assert.deepEqual(report.issues, [], `不登记问题：${JSON.stringify(input)}`);
    assert.equal(report.value.pollIntervalMs, 500, '解析成出厂默认');
    assert.doesNotThrow(() => resolveConfig(input), `resolveConfig 通过：${JSON.stringify(input)}`);
  }
});

test('R7 非有限数（YAML .inf／.nan）：判据源记 type 且 rawReadable 为假，不牵出冲突；降级回调对同值再解析放行（NONFINITE 映射）', () => {
  setConfigValidationArmed(false);
  for (const [raw, text] of [[Infinity, 'Infinity'], [-Infinity, '-Infinity'], [NaN, 'NaN']]) {
    const report = resolveSettingsReport({ settings: { pollIntervalMs: raw } });
    assert.deepEqual(report.issues.map((issue) => [issue.key, issue.kind, issue.rawReadable]),
      [['pollIntervalMs', 'type', false]], `非有限数记 type、原值不可读：${text}`);
    assert.equal(report.issues[0].message, `pollIntervalMs must be a finite number, got ${text}`);
    assert.equal(thrownMessage(() => resolveConfig({ settings: { pollIntervalMs: raw } })),
      `[async-tools] type violation: pollIntervalMs must be a finite number, got ${text}`);
    assert.equal(report.value.pollIntervalMs, raw, '基线保留非有限数原值（不折叠成 null）');
    // 降级态：同一份坏值再解析放行；与基线不同的非法值照拒；合法修复放行。
    setConfigValidationDegraded(report.value);
    const again = Config({ settings: { ...resolveSettingsValue({}), pollIntervalMs: raw } }).settings.get().pollIntervalMs;
    assert.ok((Number.isNaN(raw) && Number.isNaN(again)) || again === raw, `同值再解析放行：${text}`);
    assert.equal(thrownMessage(() => Config({ settings: { ...resolveSettingsValue({}), askExtendMs: 0 } })),
      '[async-tools] type violation: askExtendMs=0 is outside the allowed range [1, 2147483647]', '与基线不同的非法值照拒');
    assert.equal(Config({ settings: resolveSettingsValue({}) }).settings.get().pollIntervalMs, 500, '合法修复放行');
    // 两跳复活后 NONFINITE 映射仍在。
    const revived = new Function(`return ${JSON.parse(JSON.stringify({ cb: readSettingsCallback() })).cb}`)();
    const revivedAgain = revived({ ...resolveSettingsValue({}), pollIntervalMs: raw });
    assert.ok((Number.isNaN(raw) && Number.isNaN(revivedAgain.pollIntervalMs)) || revivedAgain.pollIntervalMs === raw,
      `复活副本对同值放行：${text}`);
  }
  setConfigValidationArmed(false);
});

test('R8 降级态携带整体损坏原值：同值再解析放行、别的坏值拒绝、合法修复放行；两跳复活后语义不变；不可表示或超长的原值不嵌子句', () => {
  setConfigValidationArmed(false);
  const report = resolveSettingsReport({ settings: 'foo' });
  const callback = degradedSettingsCallback(report.value, report.settingsRaw);
  assert.equal(callback('foo'), 'foo', '同值放行');
  assert.equal(thrownMessage(() => callback('bar')),
    '[async-tools] type violation: settings must be an object, got "bar"', '别的坏值照拒');
  assert.equal(callback(resolveSettingsValue({})).pollIntervalMs, 500, '合法修复放行');
  assert.match(String(callback), /const CORRUPT_RAW = "\\"foo\\"";/, '原值以 JSON 文本嵌入源码');
  const revived = new Function(`return ${JSON.parse(JSON.stringify({ cb: callback })).cb}`)();
  assert.equal(revived('foo'), 'foo', '复活副本对同值放行');
  assert.throws(() => revived('bar'), /settings must be an object, got "bar"/, '复活副本对别的坏值照拒');
  // 超长（> 4096）与含非有限数的原值不嵌子句：等值输入按判据源拒绝，行不死。
  const longText = 'x'.repeat(5000);
  assert.throws(() => degradedSettingsCallback(report.value, longText)(longText), /settings must be an object/,
    '超长原值不嵌 CORRUPT_RAW');
  assert.throws(() => degradedSettingsCallback(report.value, [Infinity])([Infinity]), /settings must be an object/,
    '含非有限数的数组不嵌 CORRUPT_RAW');
  assert.doesNotMatch(String(degradedSettingsCallback(report.value, { a: 1 })), /CORRUPT_RAW = \{/,
    '对象原值不嵌 CORRUPT_RAW（走基线逐键比较）');
  // 活 schema 节点：setConfigValidationDegraded 带第二参；重新武装后同值照拒。
  setConfigValidationDegraded(report.value, report.settingsRaw);
  assert.equal(Config({ settings: 'foo' }).settings.get(), 'foo', '活节点挂降级回调：同值放行（行不死）');
  setConfigValidationArmed(true);
  assert.throws(() => Config({ settings: 'foo' }), /settings must be an object, got "foo"/, '清基线重新武装后照拒');
  setConfigValidationArmed(false);
});

test('P1 boundPresets 缺席＝两默认；输出侧防御性复制＋冻结（PRESET-BIND-01，需求 9.4.3）', () => {
  setConfigValidationArmed(false);
  const c = resolveConfig({ toolName: 'async_run' });
  assert.deepEqual(c.boundPresets, ['dsh-async', 'dsh-async-create'], '缺席键解析为两默认（需求默认）');
  assert.deepEqual(c.boundPresets, DEFAULT_BOUND_PRESETS, '与 DEFAULT_BOUND_PRESETS 同值（单一来源）');
  assert.notEqual(c.boundPresets, DEFAULT_BOUND_PRESETS,
    '输出侧是防御性副本——不共享 schema 默认常量的引用（.default(数组) 的引用语义未核，复制后任何引用语义下行为一致）');
  assert.ok(Object.isFrozen(c.boundPresets), '名单随生效配置整体冻结（消费者不可经引用改写生效值）');
  assert.ok(Object.isFrozen(DEFAULT_BOUND_PRESETS), '默认常量自身冻结（不被共享改写）');
});

test('P2 boundPresets 显式空数组合法保留——与 allowedAgentPresets 空数组被拒形成对照（需求 9.4.3）', () => {
  setConfigValidationArmed(false);
  const c = resolveConfig({ settings: { boundPresets: [] } });
  assert.deepEqual(c.boundPresets, [], '显式 [] 是在场值、原样保留（空数组合法＝解除全部绑定）');
  // 对照：根层的 allowedAgentPresets 声明 .min(1)——显式空数组在 schema 层即拒。
  assert.throws(() => Config({ allowedAgentPresets: [] }), /array/i,
    '同名字段的对照锚：allowedAgentPresets 显式空数组被 schema 拒（两者方向相反、并存不冲突）');
});

test('P3 boundPresets 重复 ID：武装回调与 resolveConfig 同文拒绝（PRESET-BIND-01）', () => {
  setConfigValidationArmed(true);
  try {
    assert.throws(
      () => Config({ settings: { boundPresets: ['rwkv', 'rwkv'] } }),
      (error) => /type violation: boundPresets must be an array of unique non-empty preset ids/.test(error.message)
        && JSON.stringify(['rwkv', 'rwkv']).length > 0 && error.message.includes(JSON.stringify(['rwkv', 'rwkv'])),
      '武装回调拒绝重复 ID 且原因含 unique non-empty preset ids 与原值'
    );
    assert.throws(
      () => resolveConfig({ settings: { boundPresets: ['rwkv', 'rwkv'] } }),
      /type violation: boundPresets must be an array of unique non-empty preset ids, got \["rwkv","rwkv"\]/,
      'resolveConfig 运行侧第二道防线同文拒绝'
    );
  } finally {
    setConfigValidationArmed(false);
  }
});

test('P4 boundPresets 损坏持久值：双层拒绝；降级基线内等值重放放行（数组深比较，修复入口不死）', () => {
  // 非数组／含空串／含非串：武装回调与 resolveConfig 双层拒绝。
  setConfigValidationArmed(true);
  try {
    for (const bad of ['oops', ['a', ''], ['a', 3], { 0: 'a' }]) {
      assert.throws(() => Config({ settings: { boundPresets: bad } }),
        /type violation: boundPresets must be an array of unique non-empty preset ids/,
        `武装回调拒绝损坏形态 ${JSON.stringify(bad)}`);
      assert.throws(() => resolveConfig({ settings: { boundPresets: bad } }),
        /type violation: boundPresets must be an array of unique non-empty preset ids/,
        `resolveConfig 拒绝损坏形态 ${JSON.stringify(bad)}`);
    }
  } finally {
    setConfigValidationArmed(false);
  }
  // 降级路径：损坏持久值活着走到降级基线（resolveSettingsValue 不自检）；
  // loader 等值重放给回调**内容相等的新数组实例**——模板的数组深比较放行
  //（若模板仍是严格 ===，此断言红：修复入口死）。
  const baseline = resolveSettingsValue({ settings: { boundPresets: ['a', 'a'] } });
  assert.deepEqual(baseline.boundPresets, ['a', 'a'], '降级基线携带损坏原值（any 透传，不改写）');
  const callback = degradedSettingsCallback(baseline);
  const replay = { ...baseline, boundPresets: ['a', 'a'] };
  assert.notEqual(replay.boundPresets, baseline.boundPresets, '前置：重放是新数组实例（引用不等、内容相等）');
  assert.equal(callback(replay), replay, '内容相等的数组重放按基线放行（深比较命中）');
  // 原始值键分流：非数组键仍走 ===（对内容相等的原始值重放照常放行）。
  const primBaseline = resolveSettingsValue({ settings: { defaultWaitMs: 1 } });
  const primCallback = degradedSettingsCallback(primBaseline);
  assert.equal(primCallback({ ...primBaseline }).defaultWaitMs, 1, '原始值键的等值重放不受数组分支影响');
  assert.throws(() => callback({ ...baseline, boundPresets: ['b', 'b'] }),
    /type violation: boundPresets must be an array of unique non-empty preset ids/,
    '基线外的新非法名单照常拒绝（降级期间不放行新非法值落盘）');
});

test('P5 boundPresets 升级保留：旧配置无键→两默认；合法显式值原样保留（PRESET-BIND-01 迁移语义）', () => {
  setConfigValidationArmed(false);
  // 引入 boundPresets 前的旧配置缺少该键，解析时采用默认两预设。
  const upgraded = resolveConfig({ settings: { defaultWaitMs: 40000 } });
  assert.deepEqual(upgraded.boundPresets, ['dsh-async', 'dsh-async-create'], '无键旧配置→默认两预设');
  assert.equal(upgraded.defaultWaitMs, 40000, '其余字段不受影响');
  // 带合法显式值的配置原样保留（不因升级改写用户名单）。
  const kept = resolveConfig({ settings: { boundPresets: ['rwkv'] } });
  assert.deepEqual(kept.boundPresets, ['rwkv'], '合法显式名单原样保留');
  assert.ok(Object.isFrozen(kept.boundPresets), '显式名单同样防御性复制＋冻结');
});

test('P6 三侧同值对账：武装／降级（非基线）／resolveConfig 对 boundPresets 非法值同判同文案（PRESET-BIND-01）', () => {
  // 判据三处源码无共享路径（自包含约束），单侧漂移只能靠同值对账红出来。
  // 基线用全默认合法值：只让 boundPresets 变化，跨字段判据不抢跑。
  const cases = [
    { boundPresets: 'oops' },
    { boundPresets: ['a', ''] },
    { boundPresets: ['a', 'a'] },
    { boundPresets: 42 },
    { boundPresets: [] } // 合法对照：三侧都放行（resolveConfig 保留 []）
  ];
  const baseline = resolveSettingsValue({});
  const degraded = degradedSettingsCallback(baseline);
  setConfigValidationArmed(true);
  try {
    for (const value of cases) {
      const full = { ...baseline, ...value };
      const expected = Array.isArray(value.boundPresets) && value.boundPresets.length === 0;
      let armedRejected = false;
      let degradedRejected = false;
      let runtimeRejected = false;
      try { Config({ settings: full }); } catch { armedRejected = true; }
      try { degraded(full); } catch { degradedRejected = true; }
      try { resolveConfig({ settings: full }); } catch { runtimeRejected = true; }
      assert.equal(armedRejected, !expected, `武装侧判定：${JSON.stringify(value.boundPresets)}`);
      assert.equal(degradedRejected, !expected, `降级侧判定：${JSON.stringify(value.boundPresets)}`);
      assert.equal(runtimeRejected, !expected, `resolveConfig 侧判定：${JSON.stringify(value.boundPresets)}`);
      if (!expected) {
        // 拒绝文案逐字同（对账用例含数组键——覆盖深比较与原始值 === 的分流）。
        const capture = (invoke) => {
          try { invoke(); } catch (error) { return String(error.message); }
          return '(not thrown)';
        };
        const armedMessage = capture(() => Config({ settings: full }));
        const degradedMessage = capture(() => degraded(full));
        const runtimeMessage = capture(() => resolveConfig({ settings: full }));
        assert.ok(armedMessage.includes('unique non-empty preset ids'), `武装文案含判据短语：${armedMessage}`);
        assert.ok(degradedMessage.includes('unique non-empty preset ids'), `降级文案含判据短语：${degradedMessage}`);
        assert.ok(runtimeMessage.includes('unique non-empty preset ids'), `运行侧文案含判据短语：${runtimeMessage}`);
        assert.equal(armedMessage, degradedMessage, '武装与降级文案逐字一致');
        assert.equal(armedMessage, runtimeMessage, '武装与运行侧文案逐字一致');
      }
    }
  } finally {
    setConfigValidationArmed(false);
  }
});

test('两侧判据对账：武装 callback 与 assertCrossFieldOrder 对同一组值同判（设计 §5.1）', () => {
  // callback 必须自包含（序列化链硬性约束），无法直接引用 ORDERED_PAIRS——
  // 一致性只能靠对账测试锁住：schema 层与运行侧对同一组值给出同一判定。
  const cases = [
    { minYieldMs: 5000, maxYieldMs: 1000 },
    { defaultYieldMs: 99, minYieldMs: 1, maxYieldMs: 10 },
    { minWaitMs: 500, maxWaitMs: 100 },
    { defaultWaitMs: 99, minWaitMs: 1, maxWaitMs: 10 },
    { pollIntervalMs: 900, maxWaitMs: 100 },
    { minWaitMs: 250, maxWaitMs: 600000 },
    { defaultWaitMs: 30000, minWaitMs: 250, maxWaitMs: 600000 },
    { pollIntervalMs: 500, maxWaitMs: 600000 }
  ];
  setConfigValidationArmed(true);
  try {
    for (const value of cases) {
      let schemaRejected = false;
      let runtimeRejected = false;
      try { Config({ settings: { ...value } }); } catch { schemaRejected = true; }
      try { assertCrossFieldOrder(value); } catch { runtimeRejected = true; }
      assert.equal(schemaRejected, runtimeRejected,
        `两侧判定必须一致：${JSON.stringify(value)}（schema=${schemaRejected}; runtime=${runtimeRejected}）`);
    }
  } finally {
    setConfigValidationArmed(false);
  }
});

test('两形同值对账：武装与降级基线（非基线值）对同一组值同判同文案（设计 §5.1）', () => {
  // 降级回调的五查是源码复制（自包含约束，见 degradedSettingsCallback）——
  // 与武装形没有共享代码路径，单侧漂移没有任何判据会红。这里用同一组值
  // 对两形对账：判定必须一致，拒绝文案里的 cross-field violation 段必须
  // 逐字一致（单侧改消息或改判据都红）。基线本身除外——两形在那儿有意
  // 分叉（降级放行基线等值、武装拒绝一切非法）。
  const cases = [
    { minYieldMs: 5000, maxYieldMs: 1000 },
    { defaultYieldMs: 99, minYieldMs: 1, maxYieldMs: 10 },
    { minWaitMs: 500, maxWaitMs: 100 },
    { defaultWaitMs: 99, minWaitMs: 1, maxWaitMs: 10 },
    { pollIntervalMs: 900, maxWaitMs: 100 },
    { minWaitMs: 250, maxWaitMs: 600000 },
    { defaultWaitMs: 30000, minWaitMs: 250, maxWaitMs: 600000 },
    { pollIntervalMs: 500, maxWaitMs: 600000 }
  ];
  const violationOf = (message) => /(\[async-tools\] cross-field violation: [^\n]*)/.exec(String(message))?.[1];
  const attempt = (fn) => {
    try {
      fn();
      return { rejected: false, violation: undefined };
    } catch (error) {
      return { rejected: true, violation: violationOf(error.message) };
    }
  };
  const baseline = resolveSettingsValue({ settings: { defaultWaitMs: 1 } });
  const degraded = degradedSettingsCallback(baseline);
  setConfigValidationArmed(true);
  try {
    for (const value of cases) {
      // 两形必须吃同一份输入：先在容忍形下把用例解析成完整 19 键值（与武装
      // 形经 Config 的确定性解析给回调的输入逐键相同），再分别投给两形——
      // 否则默认值补齐差异会混进消息聚合，对账就不是同值对账。
      const resolved = resolveSettingsValue({ settings: { ...value } });
      const armedResult = attempt(() => Config({ settings: { ...resolved } }));
      const degradedResult = attempt(() => degraded({ ...resolved }));
      assert.equal(degradedResult.rejected, armedResult.rejected,
        `两形判定必须一致：${JSON.stringify(value)}（armed=${armedResult.rejected}; degraded=${degradedResult.rejected}）`);
      if (armedResult.rejected) {
        assert.ok(armedResult.violation !== undefined && degradedResult.violation !== undefined,
          `两形拒绝都必须带 cross-field violation 段：${JSON.stringify(value)}`);
        assert.equal(degradedResult.violation, armedResult.violation,
          `两形拒绝文案必须逐字一致：${JSON.stringify(value)}\n  armed:   ${String(armedResult.violation)}\n  degraded:${String(degradedResult.violation)}`);
      }
    }
    // 基线本身：降级放行（等值重存语义）、武装拒绝——两形唯一的有意分叉。
    const baselineAttempt = attempt(() => degraded({ ...baseline }));
    assert.equal(baselineAttempt.rejected, false, '降级形对基线等值输入放行');
    const armedFormAttempt = attempt(() => Config({ settings: { ...baseline } }));
    assert.equal(armedFormAttempt.rejected, true, '武装形对同一份基线值照常拒绝');
  } finally {
    setConfigValidationArmed(false);
  }
});

test('布尔开关：schema 透传候选原值，类型检查在写入判据组与自检（设计 §5.1，A-F10）', () => {
  setConfigValidationArmed(false);
  // 初始（容忍）态：非布尔候选原样通过 schema resolve——启动损坏值靠它活着
  // 走完装配（字段层拦截会直接杀死行、卡片消失），到 apply 自检才降级。
  const tolerated = Config({ settings: { askTakeover: 'INVALID_BOOLEAN', silentFailureGuard: 'not-a-boolean' } });
  assert.equal(tolerated.settings.get().askTakeover, 'INVALID_BOOLEAN', '候选原值保留到回调判据（不静默收敛）');
  assert.equal(tolerated.settings.get().silentFailureGuard, 'not-a-boolean', '两字段同款透传');
  // null 与缺省走 schema 默认（isNullable 分支）：null＝未设置语义，不是非法布尔。
  assert.equal(Config({ settings: { askTakeover: null } }).settings.get().askTakeover, false, 'null 回默认（未设置语义）');
  assert.equal(Config({}).settings.get().askTakeover, false, '缺省回默认');
  // apply 自检通道（snapshotFromConfig→resolveConfig）对非布尔抛错：启动损坏值
  // 在此降级为合法默认运行，而不是静默收敛成 false。
  assert.throws(() => resolveConfig({ settings: { askTakeover: 'INVALID_BOOLEAN' } }),
    (error) => error.message === '[async-tools] type violation: askTakeover must be a boolean, got string "INVALID_BOOLEAN"',
    '自检拒绝非布尔，原因带字段名与实际类型/值');
  assert.throws(() => resolveConfig({ silentFailureGuard: 1 }),
    /\[async-tools\] type violation: silentFailureGuard must be a boolean, got number 1/,
    '平铺输入同判（数字形态）');
  assert.throws(() => resolveConfig({ silentFailureGuard: { get: () => 'yes' } }),
    /\[async-tools\] type violation: silentFailureGuard must be a boolean, got string "yes"/,
    '字段级假 Ref 解包后同判（loader 就地提交的原地改写形状）');
  assert.equal(resolveConfig({ settings: { silentFailureGuard: null } }).silentFailureGuard, false, '自检对 null 放行（未设置）');
  for (const v of [true, false]) {
    assert.equal(resolveConfig({ settings: { askTakeover: v } }).askTakeover, v, `合法 ${v} 放行`);
  }
});

test('武装态：布尔开关类型检查拒绝非布尔并给字段名与实际类型/值（需求 §5.1，A-F10）', () => {
  setConfigValidationArmed(true);
  try {
    const cases = [
      ['askTakeover', 'INVALID_BOOLEAN'],
      ['silentFailureGuard', 'not-a-boolean'],
      ['askTakeover', 1],
      ['silentFailureGuard', { x: 1 }],
      ['askTakeover', ['yes']]
    ];
    for (const [key, value] of cases) {
      assert.throws(() => Config({ settings: { [key]: value } }), (error) => {
        assert.match(error.message, /^\[async-tools\] type violation: /);
        assert.equal(error.message,
          `[async-tools] type violation: ${key} must be a boolean, got ${typeof value} ${JSON.stringify(value)}`,
          '拒绝文案必须带字段名与实际类型/值');
        return true;
      }, `武装态必须拒绝 ${key}=${JSON.stringify(value)}`);
    }
    // 两字段同时非法：合并为一条消息（'; ' 连接，silentFailureGuard 在前＝判据组声明序）。
    assert.throws(
      () => Config({ settings: { askTakeover: 'B', silentFailureGuard: 'A' } }),
      (error) => error.message === '[async-tools] type violation: silentFailureGuard must be a boolean, got string "A"; askTakeover must be a boolean, got string "B"',
      '双字段违例合并一条消息'
    );
    // 判据组内序：跨字段与布尔类型同时违例时，跨字段消息先出（既有消息形态不变）。
    assert.throws(
      () => Config({ settings: { defaultWaitMs: 1, askTakeover: 'X' } }),
      (error) => /^(\[async-tools\] cross-field violation:)/.test(error.message) && !/type violation/.test(error.message),
      '跨字段违例优先报出（类型检查不抢既有文案）'
    );
    // 合法 true/false 照常通过（resolve 不是清洗器）。
    const legal = Config({ settings: { silentFailureGuard: true, askTakeover: false } });
    assert.equal(legal.settings.get().silentFailureGuard, true, '合法 true 放行');
    assert.equal(legal.settings.get().askTakeover, false, '合法 false 放行');
  } finally {
    setConfigValidationArmed(false);
  }
});

test('降级态（布尔基线）：等值重放放行、基线外非法拒绝、合法修复放行、往返携带基线（设计 §5.1，A-F10）', () => {
  const baseline = resolveSettingsValue({ settings: { askTakeover: 'INVALID_BOOLEAN' } });
  assert.equal(baseline.askTakeover, 'INVALID_BOOLEAN', '基线携带布尔候选原值（any 透传，非法值原样进基线）');
  const callback = degradedSettingsCallback(baseline);
  const again = { ...baseline };
  assert.equal(callback(again), again, '基线等值重放放行（loader 再解析与原样重存在回调上不可区分）');
  assert.throws(() => callback({ ...baseline, askTakeover: 'OTHER' }),
    (error) => error.message === '[async-tools] type violation: askTakeover must be a boolean, got string "OTHER"',
    '与基线不同的非法布尔照常拒绝');
  assert.throws(() => callback({ ...baseline, silentFailureGuard: 'junk' }),
    /\[async-tools\] type violation: silentFailureGuard must be a boolean, got string "junk"/,
    '基线外的另一字段非法同样拒绝');
  const legal = callback({ ...baseline, askTakeover: true });
  assert.equal(legal.askTakeover, true, '合法修复放行（降级不拦修复通道）');
  // 序列化往返（客户端复活副本）：同一基线、同一判据（共享序列化链的既定后果）。
  const serialized = JSON.parse(JSON.stringify({ cb: callback })).cb;
  const revived = new Function(`return ${serialized}`)();
  assert.equal(revived({ ...baseline }).askTakeover, 'INVALID_BOOLEAN', '复活副本对基线等值放行且携带原值');
  assert.throws(() => revived({ ...baseline, askTakeover: 'OTHER' }),
    /\[async-tools\] type violation: askTakeover must be a boolean, got string "OTHER"/,
    '复活副本对基线外非法照常拒绝');
});

test('三侧同值对账：武装／降级（非基线）／apply 自检对布尔非法同判同文案（设计 §5.1，A-F10）', () => {
  // 回调两形因自包含约束是源码复制、apply 自检（resolveConfig）是第三份实现
  // ——没有共享代码路径，单侧漂移没有任何判据会红。同一组值三侧对账：
  // 判定一致，type violation 段逐字一致（单侧改消息或改判据都红）。
  const cases = [
    { askTakeover: 'INVALID_BOOLEAN' },
    { askTakeover: 'OTHER' },
    { silentFailureGuard: 'not-a-boolean' },
    { askTakeover: 1 },
    { silentFailureGuard: { x: 1 } },
    { askTakeover: true },
    { silentFailureGuard: false }
  ];
  const violationOf = (message) => /(\[async-tools\] type violation: [^\n]*)/.exec(String(message))?.[1];
  const attempt = (fn) => {
    try {
      fn();
      return { rejected: false, violation: undefined };
    } catch (error) {
      return { rejected: true, violation: violationOf(error.message) };
    }
  };
  // 数值基线：布尔用例必在基线之外（降级形走判据组而不是基线放行）。
  const baseline = resolveSettingsValue({ settings: { defaultWaitMs: 1 } });
  const degraded = degradedSettingsCallback(baseline);
  let armedResults;
  setConfigValidationArmed(true);
  try {
    armedResults = cases.map((value) => attempt(() => Config({ settings: { ...resolveSettingsValue({ settings: { ...value } }) } })));
  } finally {
    setConfigValidationArmed(false);
  }
  // apply 自检侧在容忍回调下跑：这正是启动链的形态（装配放行、自检拒绝）。
  const selfCheckResults = cases.map((value) => attempt(() => resolveConfig({ settings: { ...value } })));
  const degradedResults = cases.map((value) => attempt(() => degraded({ ...resolveSettingsValue({ settings: { ...value } }) })));
  for (let index = 0; index < cases.length; index += 1) {
    const value = cases[index];
    assert.equal(degradedResults[index].rejected, armedResults[index].rejected,
      `降级形与武装形判定必须一致：${JSON.stringify(value)}`);
    assert.equal(selfCheckResults[index].rejected, armedResults[index].rejected,
      `apply 自检与武装形判定必须一致：${JSON.stringify(value)}`);
    if (armedResults[index].rejected) {
      assert.equal(degradedResults[index].violation, armedResults[index].violation,
        `降级形与武装形拒绝文案必须逐字一致：${JSON.stringify(value)}`);
      assert.equal(selfCheckResults[index].violation, armedResults[index].violation,
        `apply 自检与武装形拒绝文案必须逐字一致：${JSON.stringify(value)}`);
    }
  }
});

test('resolveConfig：subagentProvider 空串/空白/缺省回默认（与 jobKind 有意不同）', () => {
  setConfigValidationArmed(false);
  // 决定：jobKind 空串**抛错**（作业身份不许含糊），subagentProvider 空白**回默认**——
  // 后端名是"下次调用才消费"的间接值，回退到 'spawn' 比把用户锁死在报错里更合适。
  // 这条用例守的正是这个决定：谁按"字符串字段一致性"把它改成抛错，这里必红。
  assert.equal(resolveConfig({ toolName: 'async_agent', subagentProvider: '' }).subagentProvider, 'spawn');
  assert.equal(resolveConfig({ toolName: 'async_agent', subagentProvider: '   ' }).subagentProvider, 'spawn',
    '纯空白 trim 后视为未设置');
  assert.equal(resolveConfig({ toolName: 'async_agent', subagentProvider: undefined }).subagentProvider, 'spawn');
  assert.equal(resolveConfig({ toolName: 'async_agent' }).subagentProvider, 'spawn', '缺省即默认后端');
  // 有效值只 trim，不改写。
  assert.equal(resolveConfig({ toolName: 'async_agent', subagentProvider: ' fork ' }).subagentProvider, 'fork',
    '首尾空白剥掉、名字本身原样保留（含空格的怪名也放行——执行期有可读错误承接）');
});

test('resolveWait：wait_ms 必填，缺失必须报错而不是静默取默认值', () => {
  setConfigValidationArmed(false);
  const c = resolveConfig({ toolName: 'async_run' });
  assert.throws(() => resolveWait(undefined, c), /required and bounded/);
  assert.throws(() => resolveWait(null, c), /required and bounded/);
  assert.equal(resolveWait(1000, c), c.minWaitMs, '低于下界抬起（出厂下限 20000，WAIT-DEFAULT-01）');
  assert.equal(resolveWait(1, c), c.minWaitMs, '低于下界抬起');
  assert.equal(resolveWait(9e9, c), c.maxWaitMs, '高于上界压下 —— 调用者不能超过我们的上限');
});

test('resolveWait（需求 §5.3）：错误文案随 agentLang 双语——中文档不得静默漏出英文', () => {
  setConfigValidationArmed(false);
  const c = resolveConfig({ toolName: 'async_run', agentLang: 'zh' });
  let message = '';
  try { resolveWait(undefined, c); } catch (error) { message = error.message; }
  assert.match(message, /[一-鿿]/, 'agentLang=zh 时模型可见错误必须含中文');
  assert.match(message, /wait_ms 必填且有界/, '按双语键 error.waitRequired 取中文档文案');
  const en = resolveConfig({ toolName: 'async_run' });
  let enMessage = '';
  try { resolveWait(undefined, en); } catch (error) { enMessage = error.message; }
  assert.match(enMessage, /wait_ms is required and bounded/, '英文档保持既有口径');
});

test('resolveYield：缺省取默认值，超出范围被夹紧', () => {
  setConfigValidationArmed(false);
  const c = resolveConfig({ toolName: 'async_run' });
  assert.equal(resolveYield(undefined, c), c.defaultYieldMs);
  assert.equal(resolveYield(999999999, c), c.maxYieldMs);
  assert.equal(resolveYield(1, c), c.minYieldMs);
});

test('Config schema 暴露 toolName 且只接受登记的全部工具名（五个）', () => {
  setConfigValidationArmed(false);
  // 遍历 `TOOL_NAMES` 而**不是手抄五个名字**：手抄清单在新增工具名时跟不上，
  // "从登记表里删掉一个工具名"这类变异就**抓不住**（手抄清单里那个名字照样能过 `Config()`）。
  // 名单漏一项就是假绿，所以清单只能有一个来源。个数断言是第二道锁：
  // 加工具时它逼你回来确认一次。
  for (const toolName of TOOL_NAMES) {
    assert.equal(Config({ toolName }).toolName, toolName);
  }
  assert.equal(TOOL_NAMES.length, 5,
    '工具名清单变了：同步这条断言、README 的取值列表与预设补丁的行数');
  assert.throws(() => Config({ toolName: 'nope' }), /async_run.*async_wait.*async_agent/s, '错误文案必须列出可选值，便于排查');
});

test('Config 根接受委托行级键：agentOptions／agentPreset／allowedAgentPresets（§2.3.1，非 volatile）', () => {
  setConfigValidationArmed(false);
  // 行级委托键与宿主原生工具行同名同形：resolveConfig 输出为平铺形态
  // （17 个设置字段平铺＋行身份键同层）——三个键落在根层即「不在 settings
  // volatile 子树里」（表单投影不显示它们，进程内用例另有专测），
  // 并实施原生同款约束（重复预设、默认预设 ∈ 允许集合）。
  const c = resolveConfig({
    toolName: 'async_agent',
    agentOptions: { provider: 'zai', model: 'glm-5.3', reasoningEffort: 'low' },
    agentPreset: 'reviewer',
    allowedAgentPresets: ['reviewer', 'writer']
  });
  assert.deepEqual(c.agentOptions, { provider: 'zai', model: 'glm-5.3', reasoningEffort: 'low' });
  assert.equal(c.agentPreset, 'reviewer');
  assert.deepEqual(c.allowedAgentPresets, ['reviewer', 'writer']);
  assert.equal(c.settings, undefined, '输出是平铺形态：不得出现嵌套 settings 键');

  // 原生同款约束：允许集合不得重复；默认预设必须含于允许集合。
  assert.throws(
    () => resolveConfig({ toolName: 'async_agent', allowedAgentPresets: ['a', 'a'] }),
    /duplicate preset ids/
  );
  assert.throws(
    () => resolveConfig({ toolName: 'async_agent', agentPreset: 'x', allowedAgentPresets: ['a'] }),
    /agentPreset must be included in allowedAgentPresets/
  );
  // 声明带 `.default(void 0)`（原生同形）：缺席解析为 undefined（不物化成
  // `[]`）；显式空数组与空串元素在 schema 层即被原生同形拒绝（原料层的
  // 词典文案拒绝在 internal/config waterfall，见下一条用例）。
  const plain = resolveConfig({ toolName: 'async_agent' });
  assert.equal('agentOptions' in plain, false, '缺席 agentOptions 不得携带（父继承交宿主侧）');
  assert.equal('allowedAgentPresets' in plain, false, '缺席允许集合＝未配置（agent_preset 不暴露）');
  assert.throws(
    () => resolveConfig({ toolName: 'async_agent', allowedAgentPresets: [], agentOptions: {} }),
    /expected array length >= 1/,
    '显式空数组在 schema 层拒绝（原生同形：z.array(...).min(1).default(void 0)）'
  );
  assert.throws(
    () => resolveConfig({ toolName: 'async_agent', allowedAgentPresets: [''] }),
    /string length >= 1/,
    '空串预设 id 同拒（元素级 min(1)，原生同形）'
  );
  const noPresetKeys = resolveConfig({ toolName: 'async_agent', agentOptions: {} });
  assert.equal('agentOptions' in noPresetKeys, false, '无键对象折回未配置');
  // 词典键两档在场（原料层抛错的线上形态取英文档，设计 §5.1）。
  assert.match(t('en', 'error.config.allowedPresetsEmpty'), /at least one preset id/);
  assert.match(t('zh', 'error.config.allowedPresetsEmpty'), /至少含一个预设/);
  // 整树输入（settings 子树形态）的透传归一到同一平铺结果。
  const treeForm = resolveConfig({
    toolName: 'async_agent',
    settings: { subagentProvider: 'fork' },
    allowedAgentPresets: ['reviewer']
  });
  assert.deepEqual(treeForm.allowedAgentPresets, ['reviewer']);
  assert.equal(treeForm.subagentProvider, 'fork');
});

test('internal/config 原料层：本包候选的显式空允许集合抛错拒绝；缺席与外来候选照常续链（S01＋N-CFG-01，设计 §5.1）', () => {
  setConfigValidationArmed(false);
  // 原料层＝cordis `Fiber._resolveConfig` 每次 resolve（装载、重挂、volatile
  // 就地提交）先流经的 internal/config waterfall——原始候选在 schema 解析
  // 之前经过本监听，本包词典文案在这里**先行**拒绝；schema 层（原生同形
  // `.min(1).default(void 0)`，见上一条用例）兜住不经 fiber 咽喉的解析
  // （config-editor 落盘前 resolve、客户端草稿校验）。抛错 → resolve 中断：
  // 装载／重挂 fiber 置 inactive，volatile 提交 loader 捕获记 warn、refs
  // 不动（提交被拒）；这与 resolve 侧的降级登记（只告警不拒绝）不同通道。
  //
  // 归属甄别（N-CFG-01，设计 §5.1 双判据）：cordis waterfall 以 `this` 传行
  // fiber（监听器经 `callback.bind(thisArg)` 绑定）——本包行的自检须同时满足
  // 「`isOwnRowFiber(this)`＝runtime.name 是 dsh-async-tools」与「候选形状
  // `isOwnConfigCandidate`」。监听器是非箭头函数、this 由调用方提供；下列
  // 断言全部经 `.call(fiber, …)` 直呼（进程内真实链的对应覆盖在同文件
  // 「进程内（真实链）」组——真实链上 cordis 本身绑对 this）。
  const listeners = new Map();
  const ctx = {
    on(event, fn) { listeners.set(event, fn); return () => {}; },
    logger: { warn() {} }
  };
  const wiring = attachSnapshotSource(ctx, resolveConfig({}));
  const listener = listeners.get('internal/config');
  assert.ok(typeof listener === 'function', '接线注册 internal/config 监听');
  const SENTINEL = Symbol('next');
  const next = () => SENTINEL;
  // 本包行 fiber（runtime.name = 'dsh-async-tools'）与外来行 fiber（同名形状
  // 之别的行——外来模块行的 runtime.name 是它自己的模块名）。
  const ownFiber = { runtime: { name: 'dsh-async-tools' } };
  const foreignFiber = { runtime: { name: 'someone-elses-module' } };

  // 本包候选＋本包行 → 抛错（可读文案＝词典英文档）。
  assert.throws(
    () => listener.call(ownFiber, { toolName: 'async_agent', settings: {}, allowedAgentPresets: [] }, next),
    /allowedAgentPresets must contain at least one preset id when present/
  );
  // 「空数组＋默认预设并存」同拒——不存在折叠后单独接受默认预设的形态。
  assert.throws(
    () => listener.call(ownFiber, { toolName: 'async_agent', settings: {}, allowedAgentPresets: [], agentPreset: 'reviewer' }, next),
    /at least one preset id when present/
  );
  // 缺席键（未配置）与合法非空集合照常放行续链。
  assert.equal(listener.call(ownFiber, { toolName: 'async_agent', settings: {} }, next), SENTINEL, '缺席＝未配置，放行续链');
  assert.equal(
    listener.call(ownFiber, { toolName: 'async_agent', settings: {}, allowedAgentPresets: ['reviewer'] }, next),
    SENTINEL, '非空集合放行续链'
  );
  // 外来候选不进本包判据（候选形状判据先行）。
  assert.equal(
    listener.call(ownFiber, { toolName: 'subagent', allowedAgentPresets: [] }, next),
    SENTINEL, '外来候选直接续链（不是我们的形状）'
  );
  // N-CFG-01 双判据第一支：外来**行**（fiber 归属不是本包）即使携带与本包
  // 同名的 settings 形状候选也零写入直接续链——单凭候选形状不得把他行候选
  // 折进本包自检（否则误登记他行的降级状态）。
  assert.equal(
    listener.call(foreignFiber, { toolName: 'async_agent', settings: {}, allowedAgentPresets: [] }, next),
    SENTINEL, '外来行携带同名形状候选：零写入直接续链（N-CFG-01）'
  );
  // 根 fiber／合成调用（this 缺席或无 runtime）不自检——同判据的自然边界。
  assert.equal(
    listener.call(undefined, { toolName: 'async_agent', settings: {}, allowedAgentPresets: [] }, next),
    SENTINEL, 'this 缺席（合成直呼）：不自检（N-CFG-01 边界）'
  );
  assert.equal(
    listener.call({}, { toolName: 'async_agent', settings: {}, allowedAgentPresets: [] }, next),
    SENTINEL, '无 runtime 的 fiber 形态：不自检（N-CFG-01 边界）'
  );

  wiring.dispose();
  setConfigValidationArmed(false);
});

test('toolName 缺省 = 宿主角色：不得抛错，也不得回填默认值（单包化）', () => {
  setConfigValidationArmed(false);
  // `Config({})` 必须放行：宿主行（本包 `cordis.patch.yml` 插进宿主侧的那一行）
  // 合法地没有 `toolName`，入口按缺省分派宿主半边（不注册工具）。
  //
  // 防漏写的法子：
  // - **不得回填默认值**——`.default(x)` 会让宿主行静默变成"注册工具 x 的行"，
  //   工具泄漏进全局工具层（需求 §3.2），比漏写更糟；
  // - 缺省时入口分派到宿主半边，**一个工具都不注册**（`test/two-planes.test.mjs` 的
  //   T12 行为断言），"少写字段"仍然不等于"装上某个工具"。
  //
  // 这条判据要能**失败**：若有人把 default 加回去，`Config({}).toolName` 变成
  // `'async_run'` ⇒ 本用例红；若把 `.required()` 加回去，`Config({})` 抛错 ⇒ 同样红。
  const empty = Config({});
  assert.equal(empty.toolName, undefined, '缺省 toolName 必须保持缺省，不得回填默认值');
  assert.equal('toolName' in empty, false, '结果里干脆不该有这个键（宿主角色的行没有工具身份）');
  // 反向：显式给了就必须原样保留（证明上面那条不是"什么都吞"）。
  assert.equal(Config({ toolName: 'async_wait' }).toolName, 'async_wait');
});

test('resolveConfig：未知配置键不得进入生效配置——embedBudgetsInDescription 不被读取', () => {
  setConfigValidationArmed(false);
  const c = resolveConfig({ toolName: 'async_run' });
  assert.equal(
    'embedBudgetsInDescription' in c,
    false,
    '描述必须使用真实生效的预算数字（需求 §2.1.3），不允许通过配置去掉'
  );
});

// ───────────────────── 进程内段（真实 loader／settings 链） ─────────────────────

/**
 * 工作目录：`repo/.local/tmp/f04-chain-<进程>-<时间>`（gitignored；组合目录、
 * profile、迷你 bundle 的落点）——**每次运行唯一**，自建自删，不固定路径重建：
 * 固定路径会把归属不明的既有目录整树删掉。组合里替身插件按相对路径指回
 * `test/`——loader 的 ModuleLoader 解析走本进程的 resolve 钩子与标准相对解析，
 * 插件内的 `../lib/*` 导入按插件自身位置解析回仓库。
 */
const HERE = fileURLToPath(new URL('.', import.meta.url));
const WORK = join(HERE, '..', '.local', 'tmp',
  `f04-chain-${process.pid.toString(36)}-${Date.now().toString(36)}`);

after(() => {
  rmSync(WORK, { recursive: true, force: true });
});

const BASE_SETTINGS = {
  defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
  defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000, pollIntervalMs: 500,
  maxResultChars: 12000, jobKind: 'async-command', subagentProvider: 'spawn',
  uiLang: 'auto', agentLang: 'en', silentFailureGuard: false, askTakeover: false,
  askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar'
};

/** 复刻真实 profile 布局：迷你 bundle 用 insert 补丁引入宿主行，否则 edit() 的组合校验会拒写。 */
function prepareProfile(dir, bundleTag, rowId, pluginSpec) {
  rmSync(dir, { recursive: true, force: true });
  const bundleDir = join(dir, 'node_modules', `f04-bundle-${bundleTag}`);
  mkdirSync(bundleDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'f04-profile', dsh: { profile: { bundles: [`f04-bundle-${bundleTag}`] } } }, null, 2) + '\n');
  writeFileSync(join(bundleDir, 'package.json'), JSON.stringify({ name: `f04-bundle-${bundleTag}`, dsh: { bundle: { patch: ['./cordis.patch.yml'] } } }, null, 2) + '\n');
  writeFileSync(join(bundleDir, 'cordis.patch.yml'), `- insert:\n  - id: ${rowId}\n    name: "${pluginSpec}"\n`);
}

function prepareDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}\n');
}

async function bootComposition(profileDir, homeDir, compositionDir, compositionFile) {
  const { Context } = await import('@deepseek-ai/cordis');
  const Loader = (await import('@deepseek-ai/cordis-plugin-loader')).default;
  const ConfigEditor = (await import('@deepseek-ai/dsh-config-editor')).default;
  const SettingsForms = (await import('@deepseek-ai/dsh-settings')).default;
  const { mountRootInclude } = await import('@deepseek-ai/dsh-app-boot');
  const ctx = new Context();
  ctx.baseUrl = pathToFileURL(compositionDir).href + '/';
  ctx.provide('profileContext', {
    name: 'f04',
    home: homeDir,
    dir: profileDir,
    patchPath: join(profileDir, 'cordis.patch.yml'),
    installAnchor: join(profileDir, 'package.json'),
    overlays: [],
    telemetryDisabledEnv: ''
  });
  await ctx.plugin(Loader);
  await ctx.plugin(ConfigEditor);
  await ctx.plugin(SettingsForms);
  await mountRootInclude(ctx, join(compositionDir, compositionFile), [], undefined, 'f04');
  await ctx.get('loader')?.await();
  return ctx;
}

/** 客户端 decode 的服务端近似：用宿主 schemastery 重建 form JSON 并校验值。 */
async function clientValidate(formJson, value) {
  const { default: z } = await import('@deepseek-ai/schemastery');
  try {
    const rehydrated = z(formJson);
    rehydrated(value);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** 进程内调用链句柄（懒装配：两条用例共用一次 boot）。 */
let chainPromise;

async function getChain() {
  if (chainPromise === undefined) {
    chainPromise = (async () => {
      const standin = await import('./_host-row-standin.mjs');
      const { readSnapshot, readDegraded, clearSnapshot, clearDegraded } = await import('../lib/settings.js');
      rmSync(WORK, { recursive: true, force: true });
      mkdirSync(WORK, { recursive: true });
      const compDir = join(WORK, 'comp');
      const pluginSpec = relative(compDir, join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
      prepareProfile(join(WORK, 'profile'), 'host', 'f04-host', pluginSpec);
      prepareDir(compDir);
      writeFileSync(join(compDir, 'cordis.yml'), [
        '- id: f04-host',
        `  name: ${pluginSpec}`,
        '  config:',
        '    settings:',
        ...Object.entries(BASE_SETTINGS).map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`)
      ].join('\n') + '\n');
      const ctx = await bootComposition(join(WORK, 'profile'), join(WORK, 'home'), compDir, 'cordis.yml');
      const loader = ctx.get('loader');
      const settings = ctx.get('settings');
      return {
        standin, ctx, loader, settings, readSnapshot, readDegraded, clearSnapshot, clearDegraded,
        entry: loader.resolve('include:f04-host'),
        ns: 'f04-host',
        liveSettings: () => loader.resolve('include:f04-host')?.fiber?.config?.settings?.get?.()
      };
    })();
  }
  return chainPromise;
}

test('进程内（真实链）：投影形态、写入拒绝与行身份字段保护（设计 §5.1/§8.2 配置页行）', async (t) => {
  const anchors = await Promise.all([
    loadOfflineSafe('@deepseek-ai/cordis'),
    loadOfflineSafe('@deepseek-ai/cordis-plugin-loader'),
    loadOfflineSafe('@deepseek-ai/dsh-config-editor'),
    loadOfflineSafe('@deepseek-ai/dsh-settings'),
    loadOfflineSafe('@deepseek-ai/dsh-app-boot')
  ]);
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const chain = await getChain();
  const { standin, settings, entry, ns, liveSettings } = chain;
  try {
    // ① 合法启动：apply 自检通过即武装。
    assert.equal(entry.fiber?.state, 2, '合法配置必须激活');
    assert.equal(isConfigValidationArmed(), true, '装配侧自检成功后模块处于武装态');
    const view = settings.describe().find((row) => row.ns === ns);
    assert.ok(view !== undefined, 'describe 必须含本 ns（宿主行卡片在场）');

    // ② form 投影：根 object 只有 settings 键；settings 为 transform、内层是
    //    union（对象分支 21 键＋any 分支——整体损坏的非对象值走 any 分支原样
    //    交给回调）、字段全是 any 透传＋默认（值域在判据源，不在字段 schema）。
    const { default: z } = await import('@deepseek-ai/schemastery');
    const rehydrated = z(view.schema);
    const settingsNode = rehydrated.dict?.settings;
    const branches = settingsNode?.inner?.list ?? [];
    const innerDict = branches[0]?.dict ?? {};
    const innerKeys = Object.keys(innerDict).sort();
    assert.equal(rehydrated.type, 'object', 'form 根为普通对象');
    assert.equal(settingsNode?.type, 'transform', 'settings 子树是 transform 节点');
    assert.equal(settingsNode?.inner?.type, 'union', 'settings 内层是 union（对象分支＋any 分支）');
    assert.equal(branches[1]?.type, 'any', 'any 分支在场（承接字符串／数组等整体损坏值）');
    assert.equal(innerKeys.length, 21, '对象分支 21 字段键齐');
    assert.ok(innerKeys.includes('agentManageGoal'), '目标继续授权开关在场（需求 §3.5）');
    for (const [key, fieldNode] of Object.entries(innerDict)) {
      assert.equal(fieldNode?.type, 'any', `字段 ${key} 是 any 透传（类型判据不在字段 schema）`);
      assert.ok(fieldNode?.meta?.default !== undefined, `字段 ${key} 带出厂默认`);
    }
    assert.equal(Object.keys(rehydrated.dict ?? {}).join(','), 'settings', '根只挂 settings（身份字段不进表单）');
    const volatileResidue = [];
    const walkNode = (node, path) => {
      if (node?.meta?.volatile !== undefined) volatileResidue.push(path);
      for (const [k, child] of Object.entries(node?.dict ?? {})) walkNode(child, `${path}.${k}`);
      if (node?.inner) walkNode(node.inner, `${path}()`);
      for (const child of node?.list ?? []) walkNode(child, path);
    };
    walkNode(rehydrated, '$');
    assert.deepEqual(volatileResidue, [], 'form 无 volatile 残留');

    // ③ 值投影：settings 键下 21 字段、无身份键；客户端 decode 近似可校验。
    const valueKeys = Object.keys(view.value ?? {});
    assert.deepEqual(valueKeys, ['settings'], '值投影只有 settings 一键');
    assert.equal(Object.keys(view.value?.settings ?? {}).length, 21, 'settings 下 21 字段齐');
    assert.equal('toolName' in (view.value ?? {}), false, '值投影不带身份键');
    const decode = await clientValidate(view.schema, view.value);
    assert.equal(decode.ok, true, `客户端 decode 近似必须通过：${decode.message ?? ''}`);

    // ④ 武装态跨字段非法保存拒于落盘前（patch 文件不动）。
    const before = existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null;
    await assert.rejects(
      () => settings.update(ns, { settings: { defaultWaitMs: 1 } }),
      (error) => /cross-field violation/.test(error.message) && /defaultWaitMs=1/.test(error.message) && /minWaitMs=20000/.test(error.message),
      '武装态非法保存必须被拒且原因双侧字段名齐备'
    );
    const after = existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null;
    assert.equal(after, before, '拒绝时 patch 文件不动');

    // ⑤ 平铺形状写入被拒（嵌套形状契约：根平铺键不是 volatile 路径）。
    await assert.rejects(
      () => settings.update(ns, { defaultWaitMs: 40000 }),
      /not volatile/,
      '平铺形状写入必须被路径检查拒绝'
    );

    // ⑥ 行身份字段保护：update 携带身份字段 / mutate 路径写身份 → write 层拒绝、不重挂。
    const uidBefore = entry.fiber?.uid;
    const appliesBefore = standin.STATE.applies;
    await assert.rejects(
      () => settings.update(ns, { toolName: 'async_run', owningPreset: 'dsh-async' }),
      (error) => /toolName/.test(error.message) && /not volatile/.test(error.message),
      'RPC update 携带身份字段必须被拒'
    );
    await assert.rejects(
      () => settings.mutate(ns, [{ op: 'set', path: ['toolName'], value: 'async_run' }]),
      (error) => /toolName/.test(error.message) && /not volatile/.test(error.message),
      'mutate 路径写 toolName 必须被拒'
    );
    assert.equal(entry.fiber?.uid, uidBefore, '身份写入被拒不触发重挂（uid 不变）');
    assert.equal(entry.fiber?.state, 2, '身份写入被拒后行仍激活');
    assert.equal(standin.STATE.applies, appliesBefore, 'apply 未重跑');
    const afterIdentity = existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null;
    assert.equal(afterIdentity, before, '身份写入被拒未动 patch 文件');

    // ⑦ 文件层身份变更走普通重挂（行身份只能经 profile/补丁文件层变更）。
    await entry.update({ ...entry.options, config: { ...entry.options.config, toolName: 'async_run', owningPreset: 'dsh-async' } });
    await chain.loader.await();
    assert.equal(standin.STATE.applies, appliesBefore + 1, '文件层加 toolName 走重挂（apply 重新装配）');
    assert.equal(entry.fiber?.state, 2, '重挂后行激活（transform 不误拒身份变更）');
    assert.equal(entry.fiber?.config?.toolName, 'async_run', '新装配以新身份物化');
    const viewAfter = settings.describe().find((row) => row.ns === ns);
    assert.deepEqual(Object.keys(viewAfter?.value ?? {}), ['settings'], '重挂后值投影仍无身份键');
    // 摘掉身份，回到宿主角色（后续阶段沿用本行）。
    const restored = { ...entry.options.config };
    delete restored.toolName;
    delete restored.owningPreset;
    await entry.update({ ...entry.options, config: restored });
    await chain.loader.await();
    assert.equal(entry.fiber?.config?.toolName, undefined, '移除身份同样走重挂');

    // ⑧ 合法路径（嵌套形状）：单字段 update、mutate 增删、replace 整组。
    await settings.update(ns, { settings: { defaultWaitMs: 40000 } });
    assert.equal(liveSettings()?.defaultWaitMs, 40000, '合法单字段保存后活 Ref 更新');
    assert.equal(chain.readSnapshot().defaultWaitMs, 40000, '快照重播同步');
    await settings.mutate(ns, [
      { op: 'set', path: ['settings', 'defaultWaitMs'], value: 50000 }
    ]);
    assert.equal(liveSettings()?.defaultWaitMs, 50000, 'mutate set 嵌套路径生效');
    await settings.mutate(ns, [
      { op: 'unset', path: ['settings', 'defaultWaitMs'] }
    ]);
    assert.equal(liveSettings()?.defaultWaitMs, 30000, 'mutate unset 回退继承默认');
    await settings.replace(ns, { settings: { ...BASE_SETTINGS, defaultWaitMs: 35000 } });
    assert.equal(liveSettings()?.defaultWaitMs, 35000, 'replace 整组生效');
    const userView = settings.describe().find((row) => row.ns === ns);
    assert.equal(userView?.user?.settings?.defaultWaitMs, 35000, '用户层嵌套携带新值');
  } finally {
    // 只复位武装位：快照/降级登记留给下一条进程内用例（行还挂着，模块快照
    // 是活状态；末条用例收尾统一清）。
    setConfigValidationArmed(false);
  }
});

test('进程内（真实链）：三形启动、降级基线与运行中非法重载（设计 §5.1）', async (t) => {
  const anchors = await Promise.all([
    loadOfflineSafe('@deepseek-ai/cordis'),
    loadOfflineSafe('@deepseek-ai/cordis-plugin-loader'),
    loadOfflineSafe('@deepseek-ai/dsh-config-editor'),
    loadOfflineSafe('@deepseek-ai/dsh-settings'),
    loadOfflineSafe('@deepseek-ai/dsh-app-boot')
  ]);
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const chain = await getChain();
  const { standin, settings, ns, liveSettings, loader, readSnapshot, readDegraded } = chain;
  const settingsModule = await import('../lib/settings.js');
  const pluginSpec = relative(join(WORK, 'comp'), join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
  try {
    // ① 运行中非法重载（武装态）：loader 的 resolve 拒绝——refs 不变、不派发
    //    volatile-update、raw 保留；internal/config waterfall 登记降级明细。
    setConfigValidationArmed(true);
    const entry = loader.resolve(`include:${ns}`);
    const appliesBefore = standin.STATE.applies;
    const updatesBefore = standin.STATE.volatileUpdates;
    const refBefore = entry.fiber?.config?.settings;
    const snapshotBefore = readSnapshot()?.defaultWaitMs;
    assert.notEqual(snapshotBefore, undefined, '前置：快照在场（上一条用例的合法路径已播种）');
    await entry.update({
      ...entry.options,
      config: { ...entry.options.config, settings: { ...entry.options.config.settings, defaultWaitMs: 1 } }
    });
    assert.equal(liveSettings()?.defaultWaitMs, snapshotBefore, '活 Ref 保留旧值（refs 不变）');
    assert.equal(entry.fiber?.config?.settings, refBefore, 'fiber.config 的 settings 引用对象未被更换（loader 没有重建 Ref）');
    assert.equal(standin.STATE.volatileUpdates, updatesBefore,
      'loader/volatile-update 未派发（拒绝发生在 _commitVolatile 的 resolve，就地提交没有完成）');
    assert.equal(entry.fiber?.state, 2, 'fiber 存活且未重挂');
    assert.equal(standin.STATE.applies, appliesBefore, 'apply 未重跑');
    assert.equal(entry.options.config?.settings?.defaultWaitMs, 1, 'loader 保留非法 raw');
    assert.ok(/recent commit failed self-check/.test(String(readDegraded() ?? '')),
      `internal/config waterfall 必须登记「最近提交原始值自检失败」：${readDegraded()}`);

    // ② 下次合法提交自愈（降级明细清空、快照跟进）。自愈断言走 settings RPC
    //    而不是再 entry.update：settings/update 经 edit() 的 reconcile 重挂＋
    //    提交链——① 的拒绝提交不改 refs、不派发 volatile-update（上面已断言），
    //    reconcile 把任何重挂时序吸收进同一次提交，断言顺序无关。
    await settings.update(ns, { settings: { defaultWaitMs: 30000 } });
    assert.equal(liveSettings()?.defaultWaitMs, 30000, '合法重载后活 Ref 更新');
    assert.equal(readDegraded(), undefined, '合法提交自愈（降级明细清空）');

    // ③ 降级基线（设计 §5.1 回调三形）：降级期间与基线深度相等的提交（含用户
    //    原样重存同一非法值）放行——回调无法区分 loader 再解析与重存，放行不
    //    改变持久状态；与基线不同的非法值在 edit 落盘前 resolve 被拒（文件
    //    不动）；首次合法保存清基线并重新武装、自愈。
    //    顺序事实（宿主行为）：entry.update 之后的第一次 edit() 会经 reconcile
    //    重挂主行，apply 重新武装——先做一次合法保存消耗掉挂起重挂，再切换
    //    降级态演示基线语义。
    await settings.update(ns, { settings: { defaultWaitMs: 30000 } });
    const baseline = resolveSettingsValue({ settings: { ...BASE_SETTINGS, defaultWaitMs: 1 } });
    setConfigValidationDegraded(baseline);
    // ③a 与基线不同的非法值：拒绝于落盘前（refs 与 raw 都不动）。
    const rawBefore = { ...entry.options.config?.settings };
    await assert.rejects(
      () => settings.update(ns, { settings: { defaultWaitMs: 2 } }),
      /cross-field violation: defaultWaitMs=2/
    );
    assert.equal(liveSettings()?.defaultWaitMs, 30000, '活 Ref 保留旧值（edit 落盘前被拒）');
    assert.deepEqual(entry.options.config?.settings, rawBefore, 'patch 文件不动（拒绝不落盘）');
    // ③b 基线等值重存：放行（edit 成功、refs 吃进），快照保旧＋告警双登记，
    //     页面维持降级警示。事件计数证明走完的是就地提交（volatile-update 派发
    //     过），旧快照是监听 catch 分支保住的，不是事件没来。
    const updatesBefore3b = standin.STATE.volatileUpdates;
    await settings.update(ns, { settings: baseline });
    assert.equal(entry.fiber?.state, 2, '基线等值重存不杀伤行');
    assert.equal(liveSettings()?.defaultWaitMs, 1, 'loader 就地提交放行：活 Ref 吃进基线值');
    assert.ok(standin.STATE.volatileUpdates > updatesBefore3b, '基线等值重存完成就地提交：loader/volatile-update 已派发');
    assert.equal(entry.fiber?.config?.settings, refBefore, '就地提交原地改写同一个 Ref（引用不变、内容更新）');
    assert.notEqual(readSnapshot()?.defaultWaitMs, 1, '快照保旧（volatile-update 监听 catch）');
    assert.ok(/must lie within|cross-field violation/.test(String(readDegraded() ?? '')),
      '保旧＋告警（降级登记在场）');
    // ③c 合法修复：清基线再武装，自愈。
    await settings.update(ns, { settings: { defaultWaitMs: 30000 } });
    assert.equal(isConfigValidationArmed(), true, '首次合法保存清基线并重新武装');
    assert.equal(readDegraded(), undefined, '合法提交自愈（降级明细清空）');

    // ④ 启动遇非法持久值——降级基线（模拟新进程初态：回调复位初始态；装配
    //    自检失败自动切降级，并把当次已解析值写成基线）。
    setConfigValidationArmed(false);
    await loader.create({ id: 'f04-host-t1', name: pluginSpec, config: { settings: { ...BASE_SETTINGS, defaultWaitMs: 1 } } }, 'include');
    await loader.await();
    const entryT1 = loader.resolve('include:f04-host-t1');
    assert.equal(entryT1.fiber?.state, 2, '降级态下非法配置仍激活（修复入口不死）');
    assert.equal(standin.STATE.wirings.at(-1)?.degraded, true, '该行装配侧自检失败（降级接线）');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '降级模式＝startup');
    assert.deepEqual(settingsModule.readDegradedIssues().map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable, issue.peers]),
      [['defaultWaitMs', 'conflict', 1, true, ['minWaitMs']]], '问题条目随降级登记给出（页面据此标出坏字段）');
    const viewT1 = settings.describe().find((row) => row.ns === 'f04-host-t1');
    assert.ok(viewT1 !== undefined, 'describe 仍含该 ns（设置卡片在场）');
    assert.equal(viewT1?.value?.settings?.defaultWaitMs, 1, '值投影显示原始非法值');
    const decodeT1 = await clientValidate(viewT1.schema, viewT1.value);
    assert.equal(decodeT1.ok, true, `降级态表单可渲染（客户端复活副本携带同一基线，等值草稿放行）：${decodeT1.message ?? ''}`);

    // ④b 启动降级后的降级期守护：与基线不同的非法 RPC 保存必须被拒——
    //     若 ④ 的装配自检失败路径退化成「停留初始容忍」（忘了挂基线），这里
    //     会放行落盘、本断言必红（那正是本版要移除的容忍窗形态）。
    await assert.rejects(
      () => settings.update(ns, { settings: { defaultWaitMs: 2 } }),
      /cross-field violation: defaultWaitMs=2/
    );
    assert.equal(liveSettings()?.defaultWaitMs, 30000, '主行活 Ref 不动（基线来自 t1，主行值原样保留）');

    // ⑤ 武装态对照：启动遇非法持久值 → 装配失败（FiberState.FAILED = 3），
    //    卡片消失——这是「写入拒绝是健康态保证」的另一面，登记在案的取舍。
    setConfigValidationArmed(true);
    await loader.create({ id: 'f04-host-t2', name: pluginSpec, config: { settings: { ...BASE_SETTINGS, defaultWaitMs: 1 } } }, 'include');
    await loader.await();
    const entryT2 = loader.resolve('include:f04-host-t2');
    assert.equal(entryT2.fiber?.state, 3,
      `武装态非法配置装配失败（state=${entryT2.fiber?.state}；宿主 FiberState 枚举 FAILED=3）`);
    assert.equal(settings.describe().find((row) => row.ns === 'f04-host-t2'), undefined,
      '武装态下卡片消失（describe 不含该 ns）');
    // 首次合法保存重新武装的通道由 ①↔② 对（解除→恢复）与本组 ③↔⑤ 对照共同覆盖。

    // ⑥ 归属甄别（真实实例形态回归）：waterfall 是全树级的——宿主自己的
    //    `subagent` 行同样流经本包监听。外来行携带的 `toolName` 过本包
    //    schema 必然失败，但那不是本包的降级事实：不得登记（否则启动即
    //    污染模型可见的描述警示段）。对照：①里本包候选的非法提交仍登记。
    const foreignSpec = relative(join(WORK, 'comp'), join(HERE, '_foreign-row-standin.mjs')).split(sep).join('/');
    setConfigValidationArmed(true);
    const degradeBeforeForeign = readDegraded();
    await loader.create({ id: 'f04-foreign', name: foreignSpec, config: { toolName: 'subagent', models: ['m1'] } }, 'include');
    await loader.await();
    const foreignEntry = loader.resolve('include:f04-foreign');
    assert.equal(foreignEntry?.fiber?.state, 2, '外来行照常激活（甄别不改写别家候选）');
    assert.equal(readDegraded(), degradeBeforeForeign,
      '外来行流经 waterfall 不得触发本包降级登记（否则启动即污染模型可见的描述警示段——真实实例启动日志实证过该污染形态）');
  } finally {
    setConfigValidationArmed(false);
    chain.clearSnapshot();
    chain.clearDegraded();
  }
});

test('进程内（真实链）：启动坏值整份回退——上界／下界／枚举／整体损坏四行各自降级、按出厂默认运行、问题条目随登记给出；等值再提交不改降级，合法修复自愈（UI-SETTINGS-STARTUP-RECOVERY-01）', async (t) => {
  const anchors = await Promise.all([
    loadOfflineSafe('@deepseek-ai/cordis'),
    loadOfflineSafe('@deepseek-ai/cordis-plugin-loader'),
    loadOfflineSafe('@deepseek-ai/dsh-config-editor'),
    loadOfflineSafe('@deepseek-ai/dsh-settings'),
    loadOfflineSafe('@deepseek-ai/dsh-app-boot')
  ]);
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const chain = await getChain();
  const { standin, settings, loader } = chain;
  const settingsModule = await import('../lib/settings.js');
  const pluginSpec = relative(join(WORK, 'comp'), join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
  const created = [];
  const liveOf = (id) => {
    const ref = loader.resolve(`include:${id}`)?.fiber?.config?.settings;
    return typeof ref?.get === 'function' ? ref.get() : ref;
  };
  try {
    const rows = [
      ['f04-bad-range', { settings: { maxResultChars: 2000000 } }, [['maxResultChars', 'range', 2000000, true]]],
      // UI-SETTINGS-STARTUP-RECOVERY-01 的实际复现值：pollIntervalMs 下界为负值时，
      // 设置行仍须装载、设置目录仍有该行、工具按出厂默认运行（修前形态：宿主启动
      // 正常但插件设置行缺席，用户找不到修复入口）。
      ['f04-bad-negative', { settings: { pollIntervalMs: -5 } }, [['pollIntervalMs', 'range', -5, true]]],
      ['f04-bad-enum', { settings: { askUiSeat: 'corner' } }, [['askUiSeat', 'type', 'corner', true]]],
      ['f04-corrupt', { settings: 'foo' }, [[null, 'corrupt', 'foo', true]]]
    ];
    for (const [id, config, expectedIssues] of rows) {
      // 每行装载前复位容忍：回调是模块级状态，上一行留下的降级回调会把本行
      // 拦在装载 resolve（同进程里「武装态下启动遇坏值 → 装配失败」的对照见上一
      // 条用例 ⑤）；复位后才是新进程初态。
      setConfigValidationArmed(false);
      await loader.create({ id, name: pluginSpec, config }, 'include');
      created.push(id);
      await loader.await();
      const row = loader.resolve(`include:${id}`);
      assert.equal(row.fiber?.state, 2, `${id}：坏值行仍激活（修复入口不死）`);
      assert.equal(settingsModule.readDegradedMode(), 'startup', `${id}：降级模式＝startup`);
      assert.deepEqual(settingsModule.readDegradedIssues().map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable]),
        expectedIssues, `${id}：问题条目随降级登记给出`);
      assert.equal(settingsModule.readSnapshot()?.defaultWaitMs, 30000, `${id}：工具按出厂默认运行`);
      const view = settings.describe().find((item) => item.ns === id);
      assert.ok(view !== undefined, `${id}：describe 仍含该 ns（设置卡片在场）`);
    }
    assert.equal(settings.describe().find((item) => item.ns === 'f04-corrupt')?.value?.settings, 'foo',
      '整体损坏：值投影保留字符串原值（页面据此给出「原值／生效：未知」事实行）');
    assert.equal(liveOf('f04-corrupt'), 'foo', '整体损坏：活 Ref 里是原值，不是被改写成对象');

    // 降级期等值再提交（loader 对未变化持久值的再解析）：降级回调放行、就地提交
    // 完成；自检监听走等值跳过，不改降级模式、不动问题条目、不另记失败。
    const corruptRow = loader.resolve('include:f04-corrupt');
    const updatesBefore = standin.STATE.volatileUpdates;
    const appliesBefore = standin.STATE.applies;
    await corruptRow.update({ ...corruptRow.options, config: { settings: 'foo' } });
    assert.equal(corruptRow.fiber?.state, 2, '等值再提交不杀伤行');
    assert.equal(standin.STATE.applies, appliesBefore, '等值再提交是就地提交（apply 不重跑）');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '等值再提交后仍是启动降级（不被改成 runtime）');
    assert.deepEqual(settingsModule.readDegradedIssues().map((issue) => [issue.key, issue.kind]), [[null, 'corrupt']],
      '等值再提交后问题条目原样保留');
    assert.equal(standin.STATE.volatileUpdates - updatesBefore <= 1, true, '等值再提交至多派发一次 volatile-update');

    // 合法修复（整份 settings 写回对象）：降级回调放行 → 就地提交 → 自愈。
    await corruptRow.update({ ...corruptRow.options, config: { settings: { pollIntervalMs: 600 } } });
    assert.equal(settingsModule.readDegradedMode(), undefined, '合法修复自愈（降级模式清空）');
    assert.deepEqual(settingsModule.readDegradedIssues(), [], '自愈后问题条目清空');
    assert.equal(isConfigValidationArmed(), true, '自愈后重新武装');
    assert.equal(liveOf('f04-corrupt')?.pollIntervalMs, 600, '活 Ref 吃进修复值');
    assert.equal(settingsModule.readSnapshot()?.pollIntervalMs, 600, '快照跟进修复值');
  } finally {
    // 本用例的运行时行显式移除：留给下一次成功落盘的 reconcile 去拆，会连带
    // 处置各行的接线、清掉模块快照，污染后续用例的快照断言。
    for (const id of created) {
      const row = loader.resolve(`include:${id}`);
      if (row !== undefined) row.parent.remove(id);
    }
    setConfigValidationArmed(false);
    chain.clearSnapshot();
    chain.clearDegraded();
  }
});

test('进程内（真实链）：坏值与合法值同行——整份回退只报坏值，合法同行值在修复后才生效；整体损坏等值再提交零副作用（不换 Ref、不派发、不重登记、零告警）；范围基线的客户端复活副本放行等值草稿（UI-SETTINGS-STARTUP-RECOVERY-01）', async (t) => {
  const anchors = await Promise.all([
    loadOfflineSafe('@deepseek-ai/cordis'),
    loadOfflineSafe('@deepseek-ai/cordis-plugin-loader'),
    loadOfflineSafe('@deepseek-ai/dsh-config-editor'),
    loadOfflineSafe('@deepseek-ai/dsh-settings'),
    loadOfflineSafe('@deepseek-ai/dsh-app-boot')
  ]);
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const chain = await getChain();
  const { standin, settings, loader } = chain;
  const settingsModule = await import('../lib/settings.js');
  const pluginSpec = relative(join(WORK, 'comp'), join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
  const created = [];
  const liveOf = (id) => {
    const ref = loader.resolve(`include:${id}`)?.fiber?.config?.settings;
    return typeof ref?.get === 'function' ? ref.get() : ref;
  };
  const issuesOf = () => settingsModule.readDegradedIssues()
    .map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable]);
  // 宿主告警收集：整棵上下文树共用根上的日志服务，替身只换 `warn`。
  const logger = chain.ctx.logger;
  const originalWarn = logger.warn;
  let warnings = [];
  logger.warn = (...args) => { warnings.push(args.map((part) => String(part)).join(' ')); };
  try {
    // ① 同行一坏一合法：条目只报坏值；回退是整份快照，合法的非默认同行值不单独生效。
    setConfigValidationArmed(false);
    await loader.create({
      id: 'f04-mixed',
      name: pluginSpec,
      config: { settings: { ...BASE_SETTINGS, pollIntervalMs: -5, maxResultChars: 50000, askExtendMs: null } }
    }, 'include');
    created.push('f04-mixed');
    await loader.await();
    const mixed = loader.resolve('include:f04-mixed');
    assert.equal(mixed.fiber?.state, 2, '一坏一合法的行仍激活（修复入口不死）');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '降级模式＝startup');
    assert.deepEqual(issuesOf(), [['pollIntervalMs', 'range', -5, true]], '条目只报坏值——同行的合法值不是问题');
    assert.equal(settingsModule.readSnapshot()?.pollIntervalMs, 500, '坏值按出厂默认运行');
    assert.equal(settingsModule.readSnapshot()?.maxResultChars, 12000, '回退是整份快照：同行的合法非默认值不单独生效');
    assert.equal(liveOf('f04-mixed')?.pollIntervalMs, -5, '活 Ref 保留原始坏值（修复依据）');
    assert.equal(liveOf('f04-mixed')?.maxResultChars, 50000, '活 Ref 保留同行的合法值');
    const viewMixed = settings.describe().find((item) => item.ns === 'f04-mixed');
    assert.equal(viewMixed?.value?.settings?.pollIntervalMs, -5, '值投影显示原始坏值');
    assert.equal(viewMixed?.value?.settings?.maxResultChars, 50000, '值投影保留同行的合法值');
    // 显式 null 不是坏值：schema 把它物化成出厂默认——值层与继承层都是 schema 之后的
    // 值，页面的两层层里见不到 null（页面侧对 null 的判据因此不参与真实链）。
    assert.equal(viewMixed?.value?.settings?.askExtendMs, 60000, '值层的 null 已取出厂默认');
    assert.equal(viewMixed?.base?.settings?.askExtendMs, 60000, '继承层同样经 schema 物化');
    assert.equal(settingsModule.readSnapshot()?.askExtendMs, 60000, '显式 null 按出厂默认运行、不进条目');
    const decodeMixed = await clientValidate(viewMixed.schema, viewMixed.value);
    assert.equal(decodeMixed.ok, true,
      `降级态表单可渲染（客户端复活副本携带同一范围基线，等值草稿放行）：${decodeMixed.message ?? ''}`);
    // 对照：与基线不同的坏值再提交——loader 就地提交失败并告警，refs 不动、原值保留。
    warnings = [];
    await mixed.update({ ...mixed.options, config: { settings: { ...BASE_SETTINGS, pollIntervalMs: -7, maxResultChars: 50000 } } });
    assert.equal(mixed.fiber?.state, 2, '不同的坏值再提交不杀伤行');
    assert.equal(liveOf('f04-mixed')?.pollIntervalMs, -5, '活 Ref 不吃进新的坏值');
    assert.equal(mixed.options.config?.settings?.pollIntervalMs, -7, 'loader 保留新的非法 raw');
    assert.ok(warnings.some((line) => line.includes('volatile config update failed')),
      `告警收集生效（loader 的就地提交失败告警在场）：${JSON.stringify(warnings)}`);
    assert.ok(warnings.some((line) => line.includes('最近提交的原始值自检失败')),
      `本包的自检失败告警在场：${JSON.stringify(warnings)}`);
    assert.deepEqual(issuesOf(), [['pollIntervalMs', 'range', -5, true]],
      '候选与基线不等：保留既有登记（条目仍指向磁盘上的启动坏值）');
    assert.ok(/recent commit failed self-check/.test(String(settingsModule.readDegraded() ?? '')),
      '降级明细记下这次失败');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '仍是启动降级');
    // 修复坏值：自愈，同行的合法非默认值随之生效。
    await mixed.update({
      ...mixed.options,
      config: { settings: { ...BASE_SETTINGS, pollIntervalMs: 600, maxResultChars: 50000 } }
    });
    assert.equal(settingsModule.readDegradedMode(), undefined, '修复自愈（降级模式清空）');
    assert.deepEqual(issuesOf(), [], '自愈后问题条目清空');
    assert.equal(isConfigValidationArmed(), true, '自愈后重新武装');
    assert.equal(settingsModule.readSnapshot()?.pollIntervalMs, 600, '快照跟进修复值');
    assert.equal(settingsModule.readSnapshot()?.maxResultChars, 50000, '自愈后同行的合法非默认值生效');
    assert.equal(liveOf('f04-mixed')?.maxResultChars, 50000, '活 Ref 的同行合法值原样');

    // ② 整体损坏：等值再提交（loader 对未变化持久值的再解析）零副作用。
    setConfigValidationArmed(false);
    await loader.create({ id: 'f04-corrupt-2', name: pluginSpec, config: { settings: 'foo' } }, 'include');
    created.push('f04-corrupt-2');
    await loader.await();
    const corruptRow = loader.resolve('include:f04-corrupt-2');
    assert.equal(corruptRow.fiber?.state, 2, '整体损坏行仍激活');
    assert.deepEqual(issuesOf(), [[null, 'corrupt', 'foo', true]], '恰一条 key:null');
    const refBefore = corruptRow.fiber?.config?.settings;
    const updatesBefore = standin.STATE.volatileUpdates;
    const appliesBefore = standin.STATE.applies;
    const detailBefore = settingsModule.readDegraded();
    warnings = [];
    await corruptRow.update({ ...corruptRow.options, config: { settings: 'foo' } });
    assert.equal(standin.STATE.volatileUpdates, updatesBefore, '等值再提交不派发 loader/volatile-update（refs 未变）');
    assert.equal(corruptRow.fiber?.config?.settings, refBefore, 'Ref 对象未更换');
    assert.equal(standin.STATE.applies, appliesBefore, 'apply 不重跑');
    assert.equal(corruptRow.fiber?.state, 2, '行存活');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '仍是启动降级（不被改成 runtime）');
    assert.deepEqual(issuesOf(), [[null, 'corrupt', 'foo', true]], '问题条目原样保留');
    assert.equal(settingsModule.readDegraded(), detailBefore, '降级明细原文不变（自检监听走等值跳过，不重登记）');
    assert.deepEqual(warnings, [], `两处告警都是零条：${JSON.stringify(warnings)}`);
    // 合法修复（整份 settings 写回对象）：自愈。
    await corruptRow.update({ ...corruptRow.options, config: { settings: { ...BASE_SETTINGS, pollIntervalMs: 700 } } });
    assert.equal(settingsModule.readDegradedMode(), undefined, '合法修复自愈（降级模式清空）');
    assert.equal(isConfigValidationArmed(), true, '自愈后重新武装');
    assert.equal(liveOf('f04-corrupt-2')?.pollIntervalMs, 700, '活 Ref 吃进修复值');
    assert.equal(settingsModule.readSnapshot()?.pollIntervalMs, 700, '快照跟进修复值');
  } finally {
    logger.warn = originalWarn;
    for (const id of created) {
      const row = loader.resolve(`include:${id}`);
      if (row !== undefined) row.parent.remove(id);
    }
    setConfigValidationArmed(false);
    chain.clearSnapshot();
    chain.clearDegraded();
  }
});

test('进程内（真实链）：启动降级期间的等值再解析确实流经 internal/config 监听——登记原文、条目、派发与装配计数、两处告警全部不变；与基线不同的坏值经同一入口照常登记（设计 §4.7／§5.1.5）', async (t) => {
  const anchors = await Promise.all([
    loadOfflineSafe('@deepseek-ai/cordis'),
    loadOfflineSafe('@deepseek-ai/cordis-plugin-loader'),
    loadOfflineSafe('@deepseek-ai/dsh-config-editor'),
    loadOfflineSafe('@deepseek-ai/dsh-settings'),
    loadOfflineSafe('@deepseek-ai/dsh-app-boot')
  ]);
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const chain = await getChain();
  const { standin, loader } = chain;
  const settingsModule = await import('../lib/settings.js');
  const pluginSpec = relative(join(WORK, 'comp'), join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
  const created = [];
  const issuesOf = () => settingsModule.readDegradedIssues()
    .map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable]);
  // 两处告警共用根上的日志服务，替身只换 `warn`。
  const logger = chain.ctx.logger;
  const originalWarn = logger.warn;
  let warnings = [];
  logger.warn = (...args) => { warnings.push(args.map((part) => String(part)).join(' ')); };
  // 流经证明：在行自己的 ctx 上、本包监听之后挂一条尾随监听。waterfall 是线性链，
  // 尾随监听只在它前面的监听全部续链之后才被调用——记录到候选即证明本包监见过它。
  // 不能用 Entry.update 传深度相等的配置取证：loader 在解析之前早退，监听不会被调用。
  const flowOf = (row) => {
    const seen = [];
    const off = row.fiber.ctx.on('internal/config', (config, next) => {
      seen.push(config);
      return typeof next === 'function' ? next() : config;
    });
    return { seen, off };
  };
  const counters = () => ({ updates: standin.STATE.volatileUpdates, applies: standin.STATE.applies });
  try {
    // ① 越界行：raw 只在 settings 内变形（显式 null 换成数值），解析后与基线等值。
    //    入口是真实的 Entry.update → _commitVolatile。按 loader 源码，文件重写后本行
    //    raw 形状变化而取值不变时走的是同一句；传深度相等的配置则在解析前早退。
    setConfigValidationArmed(false);
    await loader.create({
      id: 'f04-eq-range',
      name: pluginSpec,
      config: { settings: { ...BASE_SETTINGS, pollIntervalMs: -5, askExtendMs: null } }
    }, 'include');
    created.push('f04-eq-range');
    await loader.await();
    const rangeRow = loader.resolve('include:f04-eq-range');
    assert.equal(rangeRow.fiber?.state, 2, '越界行激活');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '启动降级');
    const rangeFlow = flowOf(rangeRow);
    const rangeBefore = {
      detail: settingsModule.readDegraded(), issues: issuesOf(), ...counters(),
      ref: rangeRow.fiber.config.settings
    };
    assert.match(String(rangeBefore.detail), /pollIntervalMs=-5 is outside the allowed range/,
      '登记原文是启动自检诊断');
    warnings = [];
    await rangeRow.update({
      ...rangeRow.options,
      config: { settings: { ...BASE_SETTINGS, pollIntervalMs: -5, askExtendMs: 60000 } }
    });
    assert.equal(rangeFlow.seen.length, 1, '变形后的候选确实流经 internal/config 监听（尾随监听恰被调用一次）');
    assert.equal(rangeFlow.seen[0]?.settings?.askExtendMs, 60000, '流经监听的是变形后的 raw');
    assert.equal(rangeRow.options.config?.settings?.askExtendMs, 60000, 'loader 保留了新的 raw 形状');
    assert.equal(settingsModule.readDegraded(), rangeBefore.detail,
      '登记原文不变（一次无害的再解析没有被记成「最近提交自检失败」）');
    assert.deepEqual(issuesOf(), rangeBefore.issues, '条目不变');
    assert.equal(standin.STATE.volatileUpdates, rangeBefore.updates, '不派发 loader/volatile-update');
    assert.equal(standin.STATE.applies, rangeBefore.applies, 'apply 不重跑');
    assert.equal(rangeRow.fiber?.config?.settings, rangeBefore.ref, 'Ref 对象未更换');
    assert.equal(rangeRow.fiber?.state, 2, '行存活');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '仍是启动降级');
    assert.deepEqual(warnings, [], `两处告警零条：${JSON.stringify(warnings)}`);

    // ② 同一入口、与基线不同的坏值：回调拒绝，登记与告警照常在场——上一腿的零副作用
    //    来自监听放行，不是「监听没跑」。
    warnings = [];
    await rangeRow.update({
      ...rangeRow.options,
      config: { settings: { ...BASE_SETTINGS, pollIntervalMs: -7, askExtendMs: 60000 } }
    });
    assert.equal(rangeFlow.seen.length, 2, '坏值候选同样流经监听');
    assert.ok(/recent commit failed self-check/.test(String(settingsModule.readDegraded())),
      '降级明细记下这次失败');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '仍是启动降级');
    assert.deepEqual(issuesOf(), rangeBefore.issues, '条目仍指向盘上的启动坏值');
    assert.ok(warnings.some((line) => line.includes('volatile config update failed')),
      `loader 的就地提交失败告警在场：${JSON.stringify(warnings)}`);
    assert.ok(warnings.some((line) => line.includes('最近提交的原始值自检失败')),
      `本包的自检失败告警在场：${JSON.stringify(warnings)}`);
    assert.equal(standin.STATE.volatileUpdates, rangeBefore.updates, '被拒的提交不派发');
    assert.equal(standin.STATE.applies, rangeBefore.applies, '被拒的提交不重跑 apply');
    assert.equal(rangeRow.fiber?.state, 2, '行存活');
    assert.equal(rangeRow.fiber?.config?.settings, rangeBefore.ref, 'Refs 不吃进坏值');
    assert.equal(rangeRow.options.config?.settings?.pollIntervalMs, -7, 'loader 保留新的非法 raw');

    // ③ 整体损坏行：raw 无处变形（就是那份原文），按 cordis 的同一调用形态直接向本行的
    //    internal/config 派发等值原文——_resolveConfig 与 _commitVolatile 发起的都是这一句。
    setConfigValidationArmed(false);
    await loader.create({ id: 'f04-eq-corrupt', name: pluginSpec, config: { settings: 'foo' } }, 'include');
    created.push('f04-eq-corrupt');
    await loader.await();
    const corruptRow = loader.resolve('include:f04-eq-corrupt');
    assert.equal(corruptRow.fiber?.state, 2, '整体损坏行激活');
    const corruptFlow = flowOf(corruptRow);
    const corruptBefore = {
      detail: settingsModule.readDegraded(), issues: issuesOf(), ...counters(),
      ref: corruptRow.fiber.config.settings
    };
    assert.deepEqual(corruptBefore.issues, [[null, 'corrupt', 'foo', true]], '恰一条整体损坏条目');
    warnings = [];
    const raw = { ...corruptRow.options.config };
    const returned = corruptRow.fiber.ctx.waterfall(corruptRow.fiber, 'internal/config', raw, () => raw);
    assert.equal(corruptFlow.seen.length, 1, '等值原文确实流经 internal/config 监听');
    assert.deepEqual(returned, { settings: 'foo' }, '监听续链后交回的仍是那份原文（本包监听不改写候选）');
    assert.equal(settingsModule.readDegraded(), corruptBefore.detail, '登记原文不变');
    assert.deepEqual(issuesOf(), corruptBefore.issues, '条目不变');
    assert.equal(standin.STATE.volatileUpdates, corruptBefore.updates, '不派发');
    assert.equal(standin.STATE.applies, corruptBefore.applies, 'apply 不重跑');
    assert.equal(corruptRow.fiber?.config?.settings, corruptBefore.ref, 'Ref 对象未更换');
    assert.equal(corruptRow.fiber?.state, 2, '行存活');
    assert.equal(settingsModule.readDegradedMode(), 'startup', '仍是启动降级');
    assert.deepEqual(warnings, [], `两处告警零条：${JSON.stringify(warnings)}`);
  } finally {
    logger.warn = originalWarn;
    for (const id of created) {
      const row = loader.resolve(`include:${id}`);
      if (row !== undefined) row.parent.remove(id);
    }
    setConfigValidationArmed(false);
    chain.clearSnapshot();
    chain.clearDegraded();
  }
});

test('进程内（真实链）：布尔开关新输入三路径拒绝、三处保持原值；合法 true/false 放行（A-F10）', async (t) => {
  const anchors = await Promise.all([
    loadOfflineSafe('@deepseek-ai/cordis'),
    loadOfflineSafe('@deepseek-ai/cordis-plugin-loader'),
    loadOfflineSafe('@deepseek-ai/dsh-config-editor'),
    loadOfflineSafe('@deepseek-ai/dsh-settings'),
    loadOfflineSafe('@deepseek-ai/dsh-app-boot')
  ]);
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const chain = await getChain();
  const { loader, settings, ns, liveSettings } = chain;
  try {
    setConfigValidationArmed(true);
    // 前置清场：前序用例经 loader.create 留下的运行时行（t1/t2/foreign）不在
    // profile 组合层——任何一次成功落盘的 edit 都会在 reconcile 时把它们拆掉，
    // 其 wiring 处置器清空模块快照，污染本用例的快照断言。先用宿主 API 显式
    // 移除（EntryGroup.remove），让本用例的每次成功写入都不触发拆除。
    for (const row of loader.entries()) {
      if (['f04-host-t1', 'f04-host-t2', 'f04-foreign'].includes(row.options.id)) {
        row.parent.remove(row.options.id);
      }
    }
    // 主行布尔两字段未被覆盖（此前用例只动过数值字段），并播种一份具名快照
    // （拒绝断言要核对「有效值保持原值」，快照缺席形态没有对拍基准）。
    assert.equal(liveSettings()?.askTakeover, false, '前置：askTakeover 未被覆盖');
    assert.equal(liveSettings()?.silentFailureGuard, false, '前置：silentFailureGuard 未被覆盖');
    await settings.update(ns, { settings: { defaultWaitMs: 31000 } });
    assert.equal(liveSettings()?.defaultWaitMs, 31000, '种子写入生效（活 Ref）');
    assert.equal(chain.readSnapshot()?.askTakeover, false, '快照在场且布尔为默认关');

    // ① update 路径（A-F10 反例形态）：非布尔字符串提交 → 拒于落盘前，
    //    原因带字段名与实际类型/值；用户层、patch 文件与有效值三处保持原值。
    const patchBefore = existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null;
    const userBefore = settings.describe().find((row) => row.ns === ns)?.user;
    await assert.rejects(
      () => settings.update(ns, { settings: { askTakeover: 'INVALID_BOOLEAN' } }),
      (error) => /type violation/.test(error.message) && /askTakeover/.test(error.message)
        && /string/.test(error.message) && /INVALID_BOOLEAN/.test(error.message),
      'update 提交非布尔字符串必须被拒且原因带字段名与实际类型/值'
    );
    assert.equal(existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null, patchBefore,
      '拒绝时 patch 文件不动（持久文件保持原值）');
    assert.deepEqual(settings.describe().find((row) => row.ns === ns)?.user, userBefore, '用户层保持原值');
    assert.equal(liveSettings()?.askTakeover, false, '活 Ref 保持原值（不吃进字符串）');
    assert.equal(chain.readSnapshot()?.askTakeover, false, '有效快照保持原值');

    // ② mutate 路径：另一字段、字符串形态。
    await assert.rejects(
      () => settings.mutate(ns, [{ op: 'set', path: ['settings', 'silentFailureGuard'], value: 'not-a-boolean' }]),
      (error) => /type violation/.test(error.message) && /silentFailureGuard/.test(error.message),
      'mutate 路径同样拒绝'
    );
    // ③ replace 路径：整组携带非法布尔（数字形态）同样拒绝。
    await assert.rejects(
      () => settings.replace(ns, { settings: { ...BASE_SETTINGS, askTakeover: 1 } }),
      (error) => /type violation/.test(error.message) && /askTakeover/.test(error.message) && /number 1/.test(error.message),
      'replace 路径同样拒绝'
    );
    assert.equal(existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null, patchBefore,
      '三路径拒绝后 patch 文件仍不动');
    assert.deepEqual(settings.describe().find((row) => row.ns === ns)?.user, userBefore,
      '三路径拒绝后用户层仍原值');
    assert.equal(liveSettings()?.silentFailureGuard, false, '三路径拒绝后活 Ref 仍原值');

    // ④ 合法 true/false 放行：两字段分别、活 Ref／快照／用户层三处同步。
    await settings.update(ns, { settings: { askTakeover: true } });
    assert.equal(liveSettings()?.askTakeover, true, '合法 true 生效（活 Ref）');
    assert.equal(chain.readSnapshot()?.askTakeover, true, '合法 true 生效（快照）');
    assert.equal(settings.describe().find((row) => row.ns === ns)?.user?.settings?.askTakeover, true,
      '用户层携带 true');
    await settings.update(ns, { settings: { askTakeover: false, silentFailureGuard: true } });
    assert.equal(liveSettings()?.askTakeover, false, '合法 false 生效');
    assert.equal(liveSettings()?.silentFailureGuard, true, '另一字段合法 true 生效');
    assert.equal(chain.readSnapshot()?.silentFailureGuard, true, '快照同步另一字段');
    // 收尾复位（后续进程内用例沿用主行默认关假设）。
    await settings.update(ns, { settings: { silentFailureGuard: false } });
    assert.equal(liveSettings()?.silentFailureGuard, false, '收尾复位 false');
  } finally {
    setConfigValidationArmed(false);
  }
});

test('进程内（真实链）：启动损坏布尔→降级运行、原值显示、基线放行、修复自愈（A-F10）', async (t) => {
  const anchors = await Promise.all([
    loadOfflineSafe('@deepseek-ai/cordis'),
    loadOfflineSafe('@deepseek-ai/cordis-plugin-loader'),
    loadOfflineSafe('@deepseek-ai/dsh-config-editor'),
    loadOfflineSafe('@deepseek-ai/dsh-settings'),
    loadOfflineSafe('@deepseek-ai/dsh-app-boot')
  ]);
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const chain = await getChain();
  const { standin, settings, loader, ns, liveSettings } = chain;
  const pluginSpec = relative(join(WORK, 'comp'), join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
  try {
    // ── 启动段：模拟新进程初态（回调复位容忍），启动损坏布尔必须活着走完
    // 装配，apply 自检（判据与回调同源，含类型检查）失败走既有降级。
    // 本段只做拒绝类写入——放行类写入会触发落盘 reconcile 拆除运行时行
    // （loader.create 的行不在 profile 组合层），其处置器清空快照污染断言。
    setConfigValidationArmed(false);
    await loader.create({
      id: 'f04-host-tb',
      name: pluginSpec,
      config: { settings: { ...BASE_SETTINGS, askTakeover: 'INVALID_BOOLEAN', silentFailureGuard: 'not-a-boolean' } }
    }, 'include');
    await loader.await();
    const entryTB = loader.resolve('include:f04-host-tb');
    assert.equal(entryTB.fiber?.state, 2, '启动损坏布尔：行激活（容忍态放行装配，修复入口不死）');
    assert.equal(standin.STATE.wirings.at(-1)?.degraded, true, '该行装配侧自检失败（布尔类型检查进 apply 自检）');
    const viewTB = settings.describe().find((row) => row.ns === 'f04-host-tb');
    assert.ok(viewTB !== undefined, '设置卡片在场（describe 含该 ns）');
    assert.equal(viewTB?.value?.settings?.askTakeover, 'INVALID_BOOLEAN', '值投影显示原始非法值（修复依据）');
    assert.equal(viewTB?.value?.settings?.silentFailureGuard, 'not-a-boolean', '另一字段原始非法值同样显示');
    assert.ok(/type violation/.test(String(chain.readDegraded() ?? '')),
      `降级明细登记布尔类型违例：${chain.readDegraded()}`);
    // 有效快照按合法默认运行（两开关默认关）。
    assert.equal(chain.readSnapshot()?.askTakeover, false, '有效值按合法默认运行（askTakeover）');
    assert.equal(chain.readSnapshot()?.silentFailureGuard, false, '有效值按合法默认运行（silentFailureGuard）');
    const decodeTB = await clientValidate(viewTB.schema, viewTB.value);
    assert.equal(decodeTB.ok, true,
      `降级态表单可渲染（客户端复活副本携带同一布尔基线，等值草稿放行）：${decodeTB.message ?? ''}`);

    // 降级期守护：与基线不同的非法提交照常拒于落盘前（运行中拒绝与启动降级分离）。
    const patchBefore = existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null;
    await assert.rejects(
      () => settings.update('f04-host-tb', { settings: { askTakeover: 'DIFFERENT_INVALID' } }),
      (error) => /type violation/.test(error.message) && /askTakeover/.test(error.message)
        && /DIFFERENT_INVALID/.test(error.message),
      '降级期间与基线不同的非法提交照常拒绝'
    );
    assert.equal(existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null, patchBefore,
      '拒绝不落盘');
    // 主行（合法行）在降级态下的运行中拒绝同样有效：非法新输入与启动保守处理分离。
    const mainGuardBefore = liveSettings()?.silentFailureGuard;
    await assert.rejects(
      () => settings.update(ns, { settings: { silentFailureGuard: 'junk' } }),
      /\[async-tools\] type violation: silentFailureGuard must be a boolean, got string "junk"/,
      '降级期间其他行的非法新输入同样拒绝'
    );
    assert.equal(liveSettings()?.silentFailureGuard, mainGuardBefore, '主行活 Ref 不动');

    // ── 基线段：放行类写入迁到主行（运行时行不可组合持久化）。先移除 tb，
    // 避免成功落盘的 reconcile 拆行时其处置器清空快照；再用与启动段同形的
    // 布尔损坏值构造降级基线（结构与 apply 侧 setConfigValidationDegraded
    // 写入的基线一致：已解析值、非法候选原样在内）。
    entryTB.parent.remove('f04-host-tb');
    await settings.update(ns, { settings: { defaultWaitMs: 32000 } });
    assert.equal(chain.readSnapshot()?.defaultWaitMs, 32000, '基线段种子写入生效');
    const boolBaseline = resolveSettingsValue({
      settings: { ...BASE_SETTINGS, defaultWaitMs: 32000, askTakeover: 'INVALID_BOOLEAN', silentFailureGuard: 'not-a-boolean' }
    });
    setConfigValidationDegraded(boolBaseline);
    // 基线等值重放（原样重存同一非法值）放行：行不死、有效快照保旧＋告警维持
    // ——放行不扩大运行范围（有效值仍按合法默认关运行）。
    await settings.update(ns, { settings: { askTakeover: 'INVALID_BOOLEAN', silentFailureGuard: 'not-a-boolean' } });
    assert.equal(loader.resolve(`include:${ns}`)?.fiber?.state, 2, '基线等值重放不杀伤行');
    assert.equal(liveSettings()?.askTakeover, 'INVALID_BOOLEAN', '重放后活 Ref 吃进基线值（loader 就地提交放行）');
    assert.equal(chain.readSnapshot()?.askTakeover, false, '快照保旧（继续按合法默认运行）');
    assert.equal(chain.readSnapshot()?.silentFailureGuard, false, '快照保旧（另一字段同判）');
    assert.ok(/type violation|must be a boolean/.test(String(chain.readDegraded() ?? '')),
      '降级登记维持（volatile 监听 catch：保旧＋告警）');

    // 合法布尔修复：清基线再武装、自愈（降级明细清空、快照跟进修复值）。
    await settings.update(ns, { settings: { askTakeover: true, silentFailureGuard: false } });
    assert.equal(isConfigValidationArmed(), true, '合法修复后重新武装（清基线）');
    assert.equal(chain.readDegraded(), undefined, '降级明细清空（自愈）');
    assert.equal(chain.readSnapshot()?.askTakeover, true, '快照跟进修复值');
    assert.equal(liveSettings()?.askTakeover, true, '活 Ref 吃进修复值');
    // 自愈后的武装态：原样重存同一非法值不再放行（基线已清）。
    const patchAfterRepair = existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null;
    await assert.rejects(
      () => settings.update(ns, { settings: { askTakeover: 'INVALID_BOOLEAN' } }),
      /\[async-tools\] type violation: askTakeover must be a boolean, got string "INVALID_BOOLEAN"/,
      '武装恢复后原样重存非法值照常拒绝'
    );
    assert.equal(existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null, patchAfterRepair,
      '自愈后的拒绝同样不落盘');
  } finally {
    setConfigValidationArmed(false);
    chain.clearSnapshot();
    chain.clearDegraded();
  }
});
