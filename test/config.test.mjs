/**
 * 配置、夹紧与边界的单测（对应 `docs/design.md` §2/§5.1，需求 §2 的"有界"约定
 * 与 §5.1 的跨字段拦截）。
 *
 * 分两段：
 * - 单元段（离线可跑）：根形态、双向解包、嵌套禁令、自续序列化、回调三形
 *   （武装／降级基线／初始容忍）、两侧判据对账与既有夹紧/枚举/身份透传判据；
 *   布尔开关的候选透传、类型检查判据组与三侧（武装／降级／apply 自检）
 *   同值对账；
 * - 进程内段（宿主锚在场才跑）：真实 loader／config-editor／settings 链上的
 *   describe 投影、写入拒绝、行身份保护、三形启动、降级基线与运行中非法重载
 *   （替身插件 `test/_host-row-standin.mjs` 挂真实 `Config` 与真实接线）；
 *   布尔开关的三路径写入拒绝与启动损坏值降级（A-F10）。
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
  assertCrossFieldOrder, setConfigValidationArmed, setConfigValidationDegraded,
  isConfigValidationArmed, degradedSettingsCallback, resolveSettingsValue,
  resolveSettingsReport, isOwnConfigCandidate, DEFAULT_BOUND_PRESETS,
  captureConfigValidationState, restoreConfigValidationState, NUMERIC_SPECS, ENUM_SPECS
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

test('根形态：settings 子树是唯一的 volatile 节点，22 字段默认齐（设计 §5.1）', () => {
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
    boundPresets: ['dsh-async', 'dsh-async-create'],
    tokenOptimization: false, tokenPresetChoices: {},
    agentManageGoal: false
  };
  assert.deepEqual({ ...settings }, expected, '23 字段默认值一项不差（21 可编辑 + 退役 askUiSeat + Token 优化两键 + 目标继续一键）');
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

test('resolveConfig：askUiSeat 默认 sidebar（需求 §5.2），退役后任意值不判定（需求 5.1 行 563）', () => {
  setConfigValidationArmed(false);
  // 022 线已退役该字段：任何值都不阻止装载或保存、不进判据与明细、设置页不显示。
  // 默认值仍是 sidebar（schema 兼容读取），显式值原样保留。
  assert.equal(resolveConfig({ toolName: 'async_agent' }).askUiSeat, 'sidebar',
    '缺省 = sidebar（schema 兼容默认）');
  assert.equal(resolveConfig({ toolName: 'async_agent', askUiSeat: 'overlay' }).askUiSeat, 'overlay',
    '显式 overlay 保留');
  assert.equal(resolveConfig({ toolName: 'async_agent', askUiSeat: 'sidebar' }).askUiSeat, 'sidebar',
    '显式 sidebar 保留');
  assert.equal(resolveConfig({ toolName: 'async_agent', askUiSeat: 'corner' }).askUiSeat, 'corner',
    '枚举外取值不判定、原样保留（不得因该值阻止装载或保存）');
});

test('枚举字段在武装回调拒绝枚举外值并给原因；schema 透传（需求 §5.1/§5.2）', () => {
  // 022 字段层放宽（CFG-STARTUP-RECOVERY-022）：枚举判据在武装/降级回调与
  // resolveConfig 共享的判据源，字段 schema 不再先抛错——启动坏值才能降级。
  try {
    setConfigValidationArmed(true);
    assert.throws(() => Config({ settings: { uiLang: 'fr' } }), /uiLang.*(auto|zh|en)/is);
    assert.throws(() => Config({ settings: { agentLang: 'jp' } }), /agentLang.*(en|zh)/is);
    // 退役的 askUiSeat 不判（022）：任意值都不阻止解析。
    assert.doesNotThrow(() => Config({ settings: { askUiSeat: 'corner' } }),
      'askUiSeat 退役后不参与判据');
  } finally {
    setConfigValidationArmed(false);
  }
  // 容忍态 schema 放行枚举外值（启动时活着走到 apply 自检降级）。
  assert.doesNotThrow(() => Config({ settings: { uiLang: 'fr', agentLang: 'jp' } }),
    '容忍态字段 schema 透传坏值');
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

test('resolveConfig：非法配置 fail-fast（判据源文案，字段层不再先抛）', () => {
  setConfigValidationArmed(false);
  // 设置字段路径只调用判据源（CFG-STARTUP-RECOVERY-022）：单值下界、上界、整数性
  // 与跨字段约束都由同一段源码判定，错误文案与武装/降级回调逐字一致。
  assert.throws(() => resolveConfig({ toolName: 'async_run', minYieldMs: 0 }),
    /type violation: minYieldMs=0 is outside the allowed range \[1, 2147483647\]/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', maxWaitMs: -1 }), (error) => {
    // 负的 maxWaitMs 必然先与默认 defaultWait/poll 形成冲突（冲突组先于类型组），
    // range 明细仍须在 issues 里。
    assert.match(error.message, /cross-field violation/);
    assert.ok(error.issues.some((issue) => issue.key === 'maxWaitMs' && issue.kind === 'range'));
    return true;
  });
  assert.throws(() => resolveConfig({ toolName: 'async_run', maxWaitMs: 2147483648 }),
    /maxWaitMs=2147483648 is outside the allowed range/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', maxResultChars: 1.5 }),
    /maxResultChars must be an integer/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', askTimeoutMs: 5 }),
    /askTimeoutMs=5 is outside the allowed range \[10000, 600000\]/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', jobKind: '' }),
    /jobKind must be a non-empty string/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', jobKind: 5 }),
    /jobKind must be a string/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', subagentProvider: 5 }),
    /subagentProvider must be a string/);
  // 跨字段约束：判据源的冲突组先于类型组（每例只制造一个链式违例）。
  assert.throws(() => resolveConfig({ toolName: 'async_run', minYieldMs: 40000, defaultYieldMs: 30000 }),
    /cross-field violation: minYieldMs=40000 > defaultYieldMs=30000/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', maxYieldMs: 1000 }),
    /defaultYieldMs=20000 > maxYieldMs=1000/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', minWaitMs: 40000, defaultWaitMs: 30000 }),
    /minWaitMs=40000 > defaultWaitMs=30000/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', defaultYieldMs: 1 }),
    /minYieldMs=20000 > defaultYieldMs=1/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', defaultWaitMs: 1 }),
    /minWaitMs=20000 > defaultWaitMs=1/);
  // 嵌套输入与平铺输入同一套判据。
  assert.throws(() => resolveConfig({ settings: { defaultWaitMs: 700000, maxWaitMs: 600000 } }),
    /defaultWaitMs=700000 > maxWaitMs=600000/);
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

test('武装态：五条链式不等式在判据源拒绝，消息双侧字段名齐备（设计 §5.1/§5.4）', () => {
  setConfigValidationArmed(true);
  try {
    assert.equal(isConfigValidationArmed(), true, '武装状态位可读');
    const cases = [
      // 每例只制造一个链式违例，避免默认值带出别的冲突。
      [{ minYieldMs: 40000, defaultYieldMs: 30000 }, /minYieldMs=40000 > defaultYieldMs=30000/],
      [{ defaultYieldMs: 700000, maxYieldMs: 600000 }, /defaultYieldMs=700000 > maxYieldMs=600000/],
      [{ minWaitMs: 40000, defaultWaitMs: 30000 }, /minWaitMs=40000 > defaultWaitMs=30000/],
      [{ defaultWaitMs: 700000, maxWaitMs: 600000 }, /defaultWaitMs=700000 > maxWaitMs=600000/],
      [{ minWaitMs: 1, defaultWaitMs: 100, maxWaitMs: 100, pollIntervalMs: 900 }, /pollIntervalMs=900 > maxWaitMs=100/]
    ];
    for (const [value, pattern] of cases) {
      assert.throws(() => Config({ settings: { ...value } }), (error) => {
        assert.match(error.message, /^\[async-tools\] cross-field violation: /);
        assert.match(error.message, pattern);
        assert.ok(Array.isArray(error.issues) && error.issues.length > 0, 'issues 随错误附带');
        return true;
      }, `武装态必须拒绝 ${JSON.stringify(value)}`);
    }
    // 多条违例合并为一条消息（'; ' 连接；默认值自身会带出区间违例，中间项不逐字断言）。
    assert.throws(
      () => Config({ settings: { minYieldMs: 40000, defaultYieldMs: 30000, minWaitMs: 40000, defaultWaitMs: 30000 } }),
      /minYieldMs=40000 > defaultYieldMs=30000[^\n]*;[^\n]*minWaitMs=40000 > defaultWaitMs=30000/
    );
    // 初始态对照：同款非法值放行（启动容错），运行侧判据源仍拒。
    setConfigValidationArmed(false);
    const tolerated = Config({ settings: { defaultWaitMs: 1 } });
    assert.equal(tolerated.settings.get().defaultWaitMs, 1, '初始态原样放行非法值');
    assert.throws(() => resolveConfig({ settings: { defaultWaitMs: 1 } }),
      /cross-field violation: minWaitMs=20000 > defaultWaitMs=1/,
      '初始态的运行侧判据源仍拒绝');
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
  assert.throws(() => callback({ ...baseline, defaultWaitMs: 2 }), /cross-field violation: minWaitMs=20000 > defaultWaitMs=2/);
  assert.throws(() => callback({ ...baseline, minWaitMs: 999999 }), /cross-field violation: minWaitMs=999999 >/);

  // ②b 只改其他合法字段、不修复非法字段（设计 §8.2 验收形态）：合并结果与
  // 基线不等（pollIntervalMs 变了）但非法字段仍在（defaultWaitMs=1）——照拒。
  //    「先把非法字段修好再改别的」是唯一出路，不能靠改无关字段绕过降级。
  assert.throws(() => callback({ ...baseline, pollIntervalMs: 700 }), /cross-field violation: minWaitMs=20000 > defaultWaitMs=1/,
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
  assert.throws(() => revived({ ...baseline, defaultWaitMs: 2 }), /cross-field violation: minWaitMs=20000 > defaultWaitMs=2/,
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

test('CFG-STARTUP-RECOVERY-022 §8.1：resolveSettingsReport——合法投影／逐字段明细／整体损坏恰一条', () => {
  setConfigValidationArmed(false);
  // 合法：settingsRaw 是补齐默认值的对象，value 是 23 键扁平投影，issues 空。
  const ok = resolveSettingsReport({});
  assert.equal(Object.keys(ok.value).length, 23, 'value 覆盖 23 个设置键');
  assert.deepEqual(ok.issues, [], '合法 settings 无明细');
  assert.equal(typeof ok.settingsRaw, 'object', 'settingsRaw 是对象');
  assert.equal(ok.value.pollIntervalMs, 500, '投影值与 schema 默认一致');

  // 逐字段：range／conflict／type（数值、枚举与布尔同取值）／list 各自成条，
  // 冲突组先于类型组。
  const mixed = resolveSettingsReport({ settings: {
    pollIntervalMs: -5, minWaitMs: 999999, defaultWaitMs: 1,
    jobKind: 7, uiLang: 'fr', silentFailureGuard: 'x', boundPresets: 'nope'
  } });
  const kinds = mixed.issues.map((issue) => issue.kind);
  assert.ok(kinds.includes('conflict'), '跨字段冲突成条');
  assert.ok(kinds.includes('range'), '越界成条');
  assert.ok(kinds.includes('type'), '类型／枚举成条');
  const boolIssue = mixed.issues.find((issue) => issue.key === 'silentFailureGuard');
  assert.equal(boolIssue?.kind, 'type', '布尔类型错的 kind 是 type（设计 §4.6：与页面侧、回执同取值）');
  assert.ok(kinds.includes('list'), '名单形状成条');
  assert.ok(kinds.indexOf('conflict') < kinds.indexOf('type'), '冲突组先于类型组（设计 §4.6）');
  // 类型组先于布尔组、布尔组先于名单组：kind 同为 type，按条目位置判组序。
  const numericTypeAt = mixed.issues.findIndex((issue) => issue.kind === 'type' && issue.key !== 'silentFailureGuard');
  const boolAt = mixed.issues.indexOf(boolIssue);
  assert.ok(numericTypeAt !== -1 && numericTypeAt < boolAt, '类型组先于布尔组');
  assert.ok(boolAt < kinds.indexOf('list'), '布尔组先于名单组');
  const conflict = mixed.issues.find((issue) => issue.kind === 'conflict');
  assert.equal(conflict.key, 'minWaitMs', '冲突条目的 key 是左侧字段');
  assert.deepEqual(conflict.peers, ['defaultWaitMs'], '冲突条目带对侧字段');

  // 整体损坏：settings 非普通对象时恰好一条 key:null 的 corrupt，不逐字段判。
  for (const raw of ['foo', [], 5]) {
    const report = resolveSettingsReport({ settings: raw });
    assert.equal(report.issues.length, 1, `${JSON.stringify(raw)} 恰一条明细`);
    assert.equal(report.issues[0].key, null, '整体损坏没有字段键');
    assert.equal(report.issues[0].kind, 'corrupt');
    assert.equal(report.issues[0].rawReadable, true, `${JSON.stringify(raw)} 可序列化`);
    assert.deepEqual(report.settingsRaw, raw, 'settingsRaw 保留原始值（不投影成逐字段坏值）');
    assert.equal(Object.keys(report.value).length, 23, '基线载体仍是全键投影');
    assert.equal(report.value.pollIntervalMs, undefined, '非对象时投影全 undefined');
  }
  // settings: null 等价缺席（物化为默认对象），不视为损坏。
  const nullReport = resolveSettingsReport({ settings: null });
  assert.deepEqual(nullReport.issues, [], 'settings:null 不登记损坏');
  assert.equal(nullReport.value.pollIntervalMs, 500, 'settings:null 走默认');

  // rawReadable=false：JSON.stringify 抛错的值（BigInt）仍原样进 raw。
  const badRaw = resolveSettingsReport({ settings: 10n });
  assert.equal(badRaw.issues.length, 1, 'BigInt settings 恰一条整体损坏');
  assert.equal(badRaw.issues[0].rawReadable, false, '不可序列化的原值标 rawReadable=false');
  assert.equal(badRaw.issues[0].raw, 10n, '原值仍是同一值（不猜替代表示）');
});

test('CFG-STARTUP-RECOVERY-022 §8.1：启动自检七样本逐档 kind／raw／文案（含上界两样本）；数值表与枚举表对账', async () => {
  const limits = await import('../lib/budget-limits.js');
  const saved = captureConfigValidationState();
  try {
    setConfigValidationArmed(false);
    // 七样本各自单键覆盖出厂值（不制造旁的违例），逐档核对明细与判据源文案；
    // 第五列是同字段的边界合法值（闭区间端点或同型合法值），必须不成条。
    // 设计 §1.2 点名的上界样本 `maxYieldMs:3000000000000`、`maxResultChars:2000000`
    // 都在 `range` 档——旧 `assertPositive` 只验正有限数，这两个样本会漏判。
    const cases = [
      ['pollIntervalMs', -5, 'range', 'pollIntervalMs=-5 is outside the allowed range [1, 2147483647]', 1],
      ['maxWaitMs', 2147483648, 'range', 'maxWaitMs=2147483648 is outside the allowed range [1, 2147483647]', 2147483647],
      ['maxYieldMs', 3000000000000, 'range', 'maxYieldMs=3000000000000 is outside the allowed range [1, 2147483647]', 2147483647],
      ['askTimeoutMs', 5, 'range', 'askTimeoutMs=5 is outside the allowed range [10000, 600000]', 10000],
      ['maxResultChars', 1.5, 'type', 'maxResultChars must be an integer, got 1.5', 1000000],
      ['maxResultChars', 2000000, 'range', 'maxResultChars=2000000 is outside the allowed range [1, 1000000]', 1000000],
      ['subagentProvider', 5, 'type', 'subagentProvider must be a string, got number 5', 'spawn']
    ];
    for (const [key, value, kind, message, legal] of cases) {
      const report = resolveSettingsReport({ settings: { [key]: value } });
      assert.deepEqual(report.issues.map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable, issue.message]),
        [[key, kind, value, true, message]], `${key}=${JSON.stringify(value)} 恰一条明细`);
      // 启动自检抛同一句（resolveConfig 与判据源同文案），issues 带同一条目。
      assert.throws(() => resolveConfig({ toolName: 'async_run', settings: { [key]: value } }),
        (error) => error.message.includes(message)
          && error.issues.some((issue) => issue.key === key && issue.kind === kind),
        `${key} 启动自检的拒绝消息带判据源原文`);
      // 容忍态 schema 放行该值（活着走到 apply 自检才会降级，修复入口不死）。
      assert.doesNotThrow(() => Config({ toolName: 'async_run', settings: { [key]: value } }),
        `${key} 容忍态 schema 放行`);
      // 边界合法值不成条（闭区间端点）。
      assert.deepEqual(resolveSettingsReport({ settings: { [key]: legal } }).issues, [],
        `${key}=${JSON.stringify(legal)}（边界合法值）不成条`);
    }

    // 数值表对账：判据源内联的 `NUMERIC_SPECS` ↔ `lib/budget-limits.js` 的
    // `FIELD_MIN`／`FIELD_MAX`（键序、下界、上界逐项相等；整数档只有
    // `maxResultChars`）。页面内联表的一侧在 two-planes T23c 对账。
    assert.deepEqual(NUMERIC_SPECS.map(([key]) => key), Object.keys(limits.FIELD_MAX),
      '数值字段键集与顺序同 budget-limits');
    assert.deepEqual(Object.keys(limits.FIELD_MAX), Object.keys(limits.FIELD_MIN),
      'budget-limits 的上下界键集相同');
    for (const [key, min, max, integer] of NUMERIC_SPECS) {
      assert.equal(max, limits.FIELD_MAX[key], `${key} 判据源上界 = budget-limits 上界`);
      assert.equal(min, limits.FIELD_MIN[key], `${key} 判据源下界 = budget-limits 下界`);
    }
    assert.deepEqual(NUMERIC_SPECS.filter(([, , , integer]) => integer).map(([key]) => key), ['maxResultChars'],
      '整数档字段只有 maxResultChars');
    assert.ok(NUMERIC_SPECS.every(([, , , integer]) => integer === true || integer === false), '整数标记是布尔');

    // 枚举表：键集、值域与判据源实际判定一致（值域内不成条、值域外 type 条目）。
    assert.deepEqual(ENUM_SPECS.map(([key]) => key), ['uiLang', 'agentLang'], '022 线枚举字段只有两个语言字段（askUiSeat 退役不判）');
    for (const [key, values] of ENUM_SPECS) {
      assert.ok(values.length > 0, `${key} 值域非空`);
      for (const value of values) {
        assert.deepEqual(resolveSettingsReport({ settings: { [key]: value } }).issues, [], `${key}=${value} 合法`);
      }
      const outside = resolveSettingsReport({ settings: { [key]: 'not-an-option' } });
      assert.deepEqual(outside.issues.map((issue) => [issue.key, issue.kind, issue.raw]),
        [[key, 'type', 'not-an-option']], `${key} 值域外成 type 条目`);
    }
    assert.deepEqual(resolveSettingsReport({ settings: { askUiSeat: 'corner' } }).issues, [],
      '退役的 askUiSeat 任意值不判（不进枚举表）');
  } finally {
    restoreConfigValidationState(saved);
  }
});

test('CFG-STARTUP-RECOVERY-022 §8.1：整体损坏降级基线＋CORRUPT_RAW 放行子句（两跳自续）', () => {
  setConfigValidationArmed(false);
  const corruptBaseline = resolveSettingsValue({ settings: 'foo' });
  assert.ok(Object.values(corruptBaseline).every((value) => value === undefined),
    '整体损坏的基线是全部 undefined（只作载体）');
  const corruptCallback = degradedSettingsCallback(corruptBaseline, 'foo');
  assert.equal(corruptCallback('foo'), 'foo', '与损坏原值相同 → 放行（loader 未变值再解析）');
  assert.throws(() => corruptCallback('bar'), /type violation: settings must be an object, got "bar"/,
    '与损坏原值不同 → 判据源拒绝');
  // 回调接收 schema 已解析的 settings 值（全键对象），不是稀疏 raw。
  const repair = corruptCallback(resolveSettingsValue({ settings: { pollIntervalMs: 500 } }));
  assert.equal(repair.pollIntervalMs, 500, '不同但合法的对象放行（降级不拦合法修复）');
  assert.throws(() => corruptCallback(resolveSettingsValue({ settings: { pollIntervalMs: -5 } })),
    /type violation: .*pollIntervalMs/, '不同且非法的对象仍拒绝');

  // 两跳自续：toJSON 表达式复活后 CORRUPT_RAW 子句仍在。
  const serialized = JSON.parse(JSON.stringify({ cb: corruptCallback })).cb;
  const revived = new Function(`return ${serialized}`)();
  assert.equal(typeof revived, 'function', '整体损坏回调可自续序列化');
  assert.equal(revived('foo'), 'foo', '复活副本仍放行相同损坏原值');
  assert.throws(() => revived('bar'), /settings must be an object/, '复活副本仍拒绝不同值');

  // 字段级降级基线（合法对象但含冲突）不适用 CORRUPT_RAW 子句。
  const fieldBaseline = resolveSettingsValue({ settings: { defaultWaitMs: 1 } });
  const fieldCallback = degradedSettingsCallback(fieldBaseline);
  assert.equal(fieldCallback({ ...fieldBaseline }).defaultWaitMs, 1, '对象基线等值放行');
  assert.throws(() => fieldCallback('foo'), /settings must be an object/, '对象基线对非对象输入走判据源');

  // 超长原值（> 4096 字符）不嵌放行子句：回调源码里没有这段文本，同一原值
  // 照常被拒（自包含源码不被无界原文撑大；等值重存由 loader 原值未变这一路
  // 兜住——真实链见进程内用例）。
  const longRaw = `x${'y'.repeat(4200)}`;
  const longCallback = degradedSettingsCallback(resolveSettingsValue({ settings: longRaw }), longRaw);
  assert.equal(String(longCallback).includes(longRaw), false, '超长原值不嵌进回调源码');
  assert.equal(String(longCallback).includes('CORRUPT_RAW = null'), true, '超长原值的 CORRUPT_RAW 是 null');
  assert.throws(() => longCallback(longRaw), /type violation: settings must be an object, got "xy/,
    '超长原值等值重存照常被拒');
  // 对照：JSON 文本恰好 4096 字符（含两个引号，即 4094 字符的字符串）仍嵌子句
  // 并放行；再多一字符就不嵌。
  const edgeRaw = 'z'.repeat(4094);
  assert.equal(JSON.stringify(edgeRaw).length, 4096, '前置：边界样本的 JSON 文本恰好 4096 字符');
  const edgeCallback = degradedSettingsCallback(resolveSettingsValue({ settings: edgeRaw }), edgeRaw);
  assert.equal(edgeCallback(edgeRaw), edgeRaw, 'JSON 文本恰好 4096 字符的原值仍嵌子句放行');
  assert.equal(String(degradedSettingsCallback(resolveSettingsValue({ settings: 'z'.repeat(4095) }), 'z'.repeat(4095)))
    .includes('CORRUPT_RAW = null'), true, 'JSON 文本 4097 字符即不嵌');
});

test('CFG-STARTUP-RECOVERY-022 §8.1：settings 非对象的 resolveConfig 守卫与判据源同文案', () => {
  setConfigValidationArmed(false);
  assert.throws(() => resolveConfig({ toolName: 'async_run', settings: 'foo' }),
    /\[async-tools\] type violation: settings must be an object, got "foo"/);
  assert.throws(() => resolveConfig({ toolName: 'async_run', settings: [] }),
    /type violation: settings must be an object, got \[\]/);
  assert.doesNotThrow(() => resolveConfig({ toolName: 'async_run', settings: null }),
    'settings:null 等价缺席（不拒绝）');
  // 武装回调与 resolveConfig 同文案（同一判据源）。
  try {
    setConfigValidationArmed(true);
    assert.throws(() => Config({ settings: 'foo' }),
      /\[async-tools\] type violation: settings must be an object, got "foo"/);
  } finally {
    setConfigValidationArmed(false);
  }
});

test('降级态切换：setConfigValidationDegraded 置未武装；setConfigValidationArmed(true) 清基线再武装（设计 §5.1）', () => {
  try {
    const baseline = resolveSettingsValue({ settings: { defaultWaitMs: 1 } });
    setConfigValidationDegraded(baseline);
    assert.equal(isConfigValidationArmed(), false, '降级记作未武装');
    const again = Config({ settings: { defaultWaitMs: 1 } });
    assert.equal(again.settings.get().defaultWaitMs, 1, '活 schema 节点挂降级回调：基线等值 resolve 放行（行不死）');
    assert.throws(() => Config({ settings: { defaultWaitMs: 2 } }), /cross-field violation: minWaitMs=20000 > defaultWaitMs=2/,
      '活 schema 节点挂降级回调：与基线不同的非法值拒绝');

    // 合法修复 → 换回无基线武装回调：同一份基线等值输入现在照常拒绝
    // （原样重存只在降级期间放行）。
    setConfigValidationArmed(true);
    assert.equal(isConfigValidationArmed(), true, '合法修复后重新武装');
    assert.throws(() => Config({ settings: { defaultWaitMs: 1 } }), /cross-field violation: minWaitMs=20000 > defaultWaitMs=1/,
      '清基线后原样重存不再放行（武装态对一切非法输入拒绝）');
  } finally {
    setConfigValidationArmed(false);
  }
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
    // 同一次拒绝的结构化明细两桶都在：冲突条目在前并带 peers，布尔类型条目
    // （kind＝type）在后——消息只报第一桶，明细不丢第二桶（设置卡两处标记得
    // 同源）。resolveConfig 同形。
    for (const reject of [
      () => Config({ settings: { defaultWaitMs: 1, askTakeover: 'X' } }),
      () => resolveConfig({ toolName: 'async_run', settings: { defaultWaitMs: 1, askTakeover: 'X' } })
    ]) {
      assert.throws(reject, (error) => {
        assert.deepEqual(error.issues.map((issue) => [issue.key, issue.kind, issue.raw]), [
          ['minWaitMs', 'conflict', 20000], ['askTakeover', 'type', 'X']
        ], 'issues：冲突条目在前、布尔类型条目在后');
        assert.deepEqual(error.issues[0].peers, ['defaultWaitMs'], '冲突条目带 peers');
        return true;
      }, '消息只报冲突桶，issues 两桶俱全');
    }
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

test('internal/config 原料层：本包候选的显式空允许集合抛错拒绝；缺席与外来候选照常续链（S01，设计 §5.1）', () => {
  setConfigValidationArmed(false);
  // 原料层＝cordis `Fiber.resolveConfig` 每次 resolve（装载、重挂、volatile
  // 就地提交）先流经的 internal/config waterfall——原始候选在 schema 解析
  // 之前经过本监听（rc.1 起候选经 next() 内层返回值流转，监听首参是 fiber），
  // 本包词典文案在这里**先行**拒绝；schema 层（原生同形
  // `.min(1).default(void 0)`，见上一条用例）兜住不经 fiber 咽喉的解析
  // （config-editor 落盘前 resolve、客户端草稿校验）。抛错 → resolve 中断：
  // 装载／重挂 fiber 置 inactive，volatile 提交 loader 捕获记 warn、refs
  // 不动（提交被拒）；这与 resolve 侧的降级登记（只告警不拒绝）不同通道。
  const listeners = new Map();
  const ctx = {
    on(event, fn) { listeners.set(event, fn); return () => {}; },
    logger: { warn() {} }
  };
  const wiring = attachSnapshotSource(ctx, resolveConfig({}));
  const listener = listeners.get('internal/config');
  assert.ok(typeof listener === 'function', '接线注册 internal/config 监听');
  // rc.1 监听形态：监听器收到 `(fiber, next)`，原料候选经 next() 的内层返回值
  // 流转（链尾 fallback 携带 resolveConfig 的入参）；装置以 next 返回值模拟
  // fallback raw，透传断言用对象身份锚定。fiber 首参按本包行形态传
  // （runtime.name＝本包名——N-CFG-01 行归属甄别后，本包判据只对本包 Fiber
  // 自检；外来行腿见 N-CFG-01 用例）。
  const ownFiber = { runtime: { name: 'dsh-async-tools' } };
  const call = (candidate) => listener(ownFiber, () => candidate);

  // 本包候选＋显式空数组 → 抛错（可读文案＝词典英文档）。
  assert.throws(
    () => call({ toolName: 'async_agent', settings: {}, allowedAgentPresets: [] }),
    /allowedAgentPresets must contain at least one preset id when present/
  );
  // 「空数组＋默认预设并存」同拒——不存在折叠后单独接受默认预设的形态。
  assert.throws(
    () => call({ toolName: 'async_agent', settings: {}, allowedAgentPresets: [], agentPreset: 'reviewer' }),
    /at least one preset id when present/
  );
  // 缺席键（未配置）与合法非空集合照常放行续链（透传＝同一对象身份）。
  const absent = { toolName: 'async_agent', settings: {} };
  assert.equal(call(absent), absent, '缺席＝未配置，放行续链');
  const nonEmpty = { toolName: 'async_agent', settings: {}, allowedAgentPresets: ['reviewer'] };
  assert.equal(call(nonEmpty), nonEmpty, '非空集合放行续链');
  // 外来候选不进本包判据（归属甄别先于空数组判据）。
  const foreign = { toolName: 'subagent', allowedAgentPresets: [] };
  assert.equal(call(foreign), foreign, '外来候选直接续链（不是我们的行）');

  wiring.dispose();
  setConfigValidationArmed(false);
});

test('internal/config 行归属甄别（N-CFG-01）：设置子树判据只对本包 Fiber 自检，外来行带 settings 形状不登记降级（修前红＝仅凭形状甄别）', async () => {
  setConfigValidationArmed(false);
  const { readDegraded, clearDegraded } = await import('../lib/settings.js');
  // 修前形态锚定必红：归属甄别只有 `isOwnConfigCandidate`（形状判据——候选带
  // settings 子树即认作本包）。真实实例上外来插件（如 dsh-config-editor 的
  // 嵌套行）同样会携带 `{ settings: {...} }` 形状的候选流经全树级 waterfall：
  // 修前这类行的跨字段违例会被登记成本包降级事实，污染模型可见的描述警示段。
  // 修复＝形状判据之外加**行归属判据**（fiber.runtime.name＝本包名），两个条件
  // 都成立才自检——本锚在未修复代码上必红（外来 fiber 腿登记了降级）。
  const listeners = new Map();
  const ctx = {
    on(event, fn) { listeners.set(event, fn); return () => {}; },
    logger: { warn() {} }
  };
  const wiring = attachSnapshotSource(ctx, resolveConfig({}));
  const listener = listeners.get('internal/config');
  assert.ok(typeof listener === 'function', '接线注册 internal/config 监听');
  // 跨字段违例候选（defaultWaitMs=1 < 下限）：本包 Schema 必拒的形状——自检
  // 判据在 resolve 侧（snapshotFromConfig）。
  const violating = { settings: { defaultWaitMs: 1 } };
  const ownFiber = { runtime: { name: 'dsh-async-tools' } };
  const foreignFiber = { runtime: { name: 'dsh-config-editor' } };

  clearDegraded();
  // 外来行（运行别家模块的 Fiber）携带 settings 子树形状：不属于本包的降级
  // 事实——放行续链且不登记（修前：isOwnConfigCandidate 命中 ⇒ 登记 ⇒ 红）。
  const passedThrough = listener(foreignFiber, () => violating);
  assert.equal(passedThrough, violating, '外来行候选原样续链（不改写别家候选）');
  assert.equal(readDegraded(), undefined,
    '外来行的跨字段违例不登记本包降级（行归属甄别先于形状判据）');

  // 对照腿：本包 Fiber 携带同形状候选——仍照旧自检登记（修复不得误伤自检）。
  listener(ownFiber, () => violating);
  assert.match(String(readDegraded() ?? ''), /cross-field violation|must lie within/,
    '本包行的非法提交照旧登记降级');

  wiring.dispose();
  clearDegraded();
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
        // rc.1 起 apply 第二参＝fiber.effectiveConfig（volatile Ref 活在此处）；
        // fiber.config 只存原始输入（loader `_commitVolatile` 原地改 effectiveConfig
        // 里的 Ref——活值读点必须取 effectiveConfig）。
        liveSettings: () => loader.resolve('include:f04-host')?.fiber?.effectiveConfig?.settings?.get?.()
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

    // ② form 投影：根 object 只有 settings 键；settings 为 transform、内层 23 键、无 volatile 残留。
    const { default: z } = await import('@deepseek-ai/schemastery');
    const rehydrated = z(view.schema);
    const settingsNode = rehydrated.dict?.settings;
    const unionBranch = settingsNode?.inner?.list?.find((node) => node?.dict !== undefined);
    const innerKeys = Object.keys(unionBranch?.dict ?? {}).sort();
    assert.equal(rehydrated.type, 'object', 'form 根为普通对象');
    assert.equal(settingsNode?.type, 'transform', 'settings 子树是 transform 节点');
    assert.equal(innerKeys.length, 23, '内层 23 字段键齐（21 可编辑 + 退役 askUiSeat + Token 优化两键 + 目标继续一键）');
    assert.ok(innerKeys.includes('agentManageGoal'), '目标继续一键进 form 投影');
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

    // ③ 值投影：settings 键下 23 字段、无身份键；客户端 decode 近似可校验。
    const valueKeys = Object.keys(view.value ?? {});
    assert.deepEqual(valueKeys, ['settings'], '值投影只有 settings 一键');
    assert.equal(Object.keys(view.value?.settings ?? {}).length, 23, 'settings 下 23 字段齐');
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
  const pluginSpec = relative(join(WORK, 'comp'), join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
  try {
    // ① 运行中非法重载（武装态）：loader 的 resolve 拒绝——refs 不变、不派发
    //    volatile-update、raw 保留；internal/config waterfall 登记降级明细。
    setConfigValidationArmed(true);
    const entry = loader.resolve(`include:${ns}`);
    const appliesBefore = standin.STATE.applies;
    const snapshotBefore = readSnapshot()?.defaultWaitMs;
    assert.notEqual(snapshotBefore, undefined, '前置：快照在场（上一条用例的合法路径已播种）');
    await entry.update({
      ...entry.options,
      config: { ...entry.options.config, settings: { ...entry.options.config.settings, defaultWaitMs: 1 } }
    });
    assert.equal(liveSettings()?.defaultWaitMs, snapshotBefore, '活 Ref 保留旧值（refs 不变）');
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
      /cross-field violation: minWaitMs=20000 > defaultWaitMs=2/
    );
    assert.equal(liveSettings()?.defaultWaitMs, 30000, '活 Ref 保留旧值（edit 落盘前被拒）');
    assert.deepEqual(entry.options.config?.settings, rawBefore, 'patch 文件不动（拒绝不落盘）');
    // ③b 基线等值重存：放行（edit 成功、refs 吃进），快照保旧＋告警双登记，
    //     页面维持降级警示。
    await settings.update(ns, { settings: baseline });
    assert.equal(entry.fiber?.state, 2, '基线等值重存不杀伤行');
    assert.equal(liveSettings()?.defaultWaitMs, 1, 'loader 就地提交放行：活 Ref 吃进基线值');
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
      /cross-field violation: minWaitMs=20000 > defaultWaitMs=2/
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

    // ⑦ 行归属甄别（N-CFG-01，真实装载链）：外来行的候选**整体落在本包设置
    //    键集内**（`{settings: {...}}` 形状、值还带跨字段违例）——形状判据
    //    （isOwnConfigCandidate）对这类行失明（键集碰撞），必须由 fiber 首参的
    //    模块身份（runtime.name）挡住：不得登记本包降级、行照常激活。修前红＝
    //    仅凭形状甄别 ⇒ 该行被登记假降级。
    const degradeBeforeSettings = readDegraded();
    await loader.create({
      id: 'f04-foreign-settings', name: foreignSpec,
      config: { toolName: 'subagent', models: ['m1'], settings: { ...BASE_SETTINGS, defaultWaitMs: 1 } }
    }, 'include');
    await loader.await();
    const foreignSettingsEntry = loader.resolve('include:f04-foreign-settings');
    assert.equal(foreignSettingsEntry?.fiber?.state, 2, '携带 settings 形状的外来行照常激活（别家候选不自检也不改写）');
    assert.equal(readDegraded(), degradeBeforeSettings,
      '外来行的 settings 形状候选（键集碰撞＋跨字段违例）不登记本包降级（行归属甄别先于形状判据）');
  } finally {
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
      if (['f04-host-t1', 'f04-host-t2', 'f04-foreign', 'f04-foreign-settings'].includes(row.options.id)) {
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

    // ── rc.1 装置事实：settings.update 每次落盘都经 app-boot reconcile 全树
    // 重挂——运行时行（loader.create 的行不在 profile 组合层）携带非法 raw 时，
    // 重挂 resolve 在降级基线之外再判一次（rc.5 无此环节），行被打死且 remove
    // 摘不净、后续任何主行写入都报 "entry did not activate"。因此 tb 行的使命
    // 到启动段断言为止：**在任何主行写入之前**拆除（state=2 时 dispose 正常），
    // 降级期守护与基线等值重放的演示全部迁到主行（文件层行，重挂与就地提交
    // 同一持久 raw，降级基线两侧等值放行）。
    entryTB.parent.remove('f04-host-tb');
    // 合法种子写入：主行落到 defaultWaitMs=32000（合法提交经武装/容忍态放行）。
    await settings.update(ns, { settings: { defaultWaitMs: 32000 } });
    assert.equal(chain.readSnapshot()?.defaultWaitMs, 32000, '基线段种子写入生效');

    // 降级期守护：与基线不同的非法提交照常拒于落盘前（运行中拒绝与启动降级分离）。
    const patchBefore = existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null;
    await assert.rejects(
      () => settings.update(ns, { settings: { askTakeover: 'DIFFERENT_INVALID' } }),
      (error) => /type violation/.test(error.message) && /askTakeover/.test(error.message)
        && /DIFFERENT_INVALID/.test(error.message),
      '降级期间与基线不同的非法提交照常拒绝'
    );
    assert.equal(existsSync(settings.documentPath) ? readFileSync(settings.documentPath, 'utf8') : null, patchBefore,
      '拒绝不落盘');
    // 主行在降级态下的运行中拒绝同样有效：非法新输入与启动保守处理分离。
    const mainGuardBefore = liveSettings()?.silentFailureGuard;
    await assert.rejects(
      () => settings.update(ns, { settings: { silentFailureGuard: 'junk' } }),
      /\[async-tools\] type violation: silentFailureGuard must be a boolean, got string "junk"/,
      '降级期间主行的非法新输入同样拒绝'
    );
    assert.equal(liveSettings()?.silentFailureGuard, mainGuardBefore, '主行活 Ref 不动');

    // ── 基线段：用与启动段同形的布尔损坏值构造降级基线（结构与 apply 侧
    // setConfigValidationDegraded 写入的基线一致：已解析值、非法候选原样在内）。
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

/** 真实链上的告警读数：宿主日志缓冲里每条消息的「来源名：正文」（跨本包与 loader 两处告警）。 */
function loggerTextsOf(ctx) {
  return (ctx.logger?.buffer ?? []).map((message) => {
    const body = (message.args ?? []).map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' ');
    return `${message.name}: ${body}`;
  });
}

const RECOVERY_CHAIN_ANCHORS = () => Promise.all([
  loadOfflineSafe('@deepseek-ai/cordis'),
  loadOfflineSafe('@deepseek-ai/cordis-plugin-loader'),
  loadOfflineSafe('@deepseek-ai/dsh-config-editor'),
  loadOfflineSafe('@deepseek-ai/dsh-settings'),
  loadOfflineSafe('@deepseek-ai/dsh-app-boot')
]);

test('进程内（真实链·CFG-STARTUP-RECOVERY-022 §8.1 B1／B2／R5）：整份回退、确有差异的 volatile 提交零告警、四样本逐档降级、超长原值等值重存被拒且行不死', async (t) => {
  const anchors = await RECOVERY_CHAIN_ANCHORS();
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const chain = await getChain();
  const { standin, settings, loader, ctx } = chain;
  const { readDegradedMode, readDegradedIssues, readFixLocations, readSnapshot } = await import('../lib/settings.js');
  const pluginSpec = relative(join(WORK, 'comp'), join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
  /** 用例内创建的运行时行 → 收尾修复值（对象＝就地覆盖到现值；`'whole-object'`＝整份换成合法对象）。 */
  const settlePatches = new Map();
  /**
   * 模拟新进程初态（回调复位容忍）后装载一行持久值给定的宿主行。运行时行只做
   * 拒绝类与就地提交类写入（落盘类写入会触发 reconcile 拆运行时行，见 A-F10）。
   */
  const bootRow = async (id, persisted) => {
    setConfigValidationArmed(false);
    await loader.create({ id, name: pluginSpec, config: { settings: persisted } }, 'include');
    await loader.await();
    settlePatches.set(id, {});
    return loader.resolve(`include:${id}`);
  };
  /**
   * 收尾：把用例内创建的运行时行修成合法值后拆除。带着非法原文被拆的行会在
   * 后续任何一次落盘 reconcile 时被重解析（装置事实）——合法原文让那次重解析
   * 无害，不污染后续用例的模块级状态。
   */
  const settleRows = async () => {
    for (const [id, repair] of [...settlePatches]) {
      let entry;
      try {
        entry = loader.resolve(`include:${id}`);
      } catch {
        settlePatches.delete(id);
        continue;
      }
      settlePatches.delete(id);
      if (entry === undefined || entry.fiber?.state !== 2) continue;
      const current = entry.options.config?.settings;
      const next = repair === 'whole-object' || current === null || typeof current !== 'object' || Array.isArray(current)
        ? { ...BASE_SETTINGS }
        : { ...current, ...repair };
      await entry.update({ ...entry.options, config: { settings: next } });
      await loader.await();
      entry.parent.remove(id);
    }
    await loader.await();
  };
  const liveOf = (entry) => entry.fiber?.effectiveConfig?.settings?.get?.();
  const updateSettingsOf = (entry, patch) => entry.update({
    ...entry.options,
    config: { ...entry.options.config, settings: { ...entry.options.config.settings, ...patch } }
  });
  const stderrChunks = [];
  const realStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => { stderrChunks.push(String(chunk)); return true; };
  try {
    const factory = resolveSettingsValue({});
    // ── B1 整份回退：两坏一好——pollIntervalMs 越界、maxResultChars 是合法自定义值。
    const whole = await bootRow('f04-cfg-whole', { ...BASE_SETTINGS, pollIntervalMs: -5, maxResultChars: 50000 });
    assert.equal(whole.fiber?.state, 2, '整份回退下行激活（修复入口不死）');
    assert.equal(standin.STATE.wirings.at(-1)?.degraded, true, '该行装配侧自检失败（降级接线）');
    assert.equal(readDegradedMode(), 'startup', '模式＝startup');
    assert.deepEqual(readSnapshot(), factory,
      '回退是整份出厂值——合法的自定义值不保留（逐字段回退会让 maxResultChars 留下 50000）');
    assert.equal(readSnapshot().maxResultChars, 12000, '合法自定义的 maxResultChars 在降级期也按出厂值运行');
    assert.deepEqual(readDegradedIssues().map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable, issue.message]),
      [['pollIntervalMs', 'range', -5, true, 'pollIntervalMs=-5 is outside the allowed range [1, 2147483647]']],
      '明细恰一条 pollIntervalMs——合法自定义值不成条');
    assert.match(String(chain.readDegraded()), /type violation: pollIntervalMs=-5 is outside the allowed range/,
      '降级详情是判据源原文');
    const viewWhole = settings.describe().find((row) => row.ns === 'f04-cfg-whole');
    assert.equal(viewWhole?.value?.settings?.pollIntervalMs, -5, '值投影保留坏原值（修复依据）');
    assert.equal(viewWhole?.value?.settings?.maxResultChars, 50000, '值投影保留合法自定义值（原样可改）');
    const decodeWhole = await clientValidate(viewWhole.schema, viewWhole.value);
    assert.equal(decodeWhole.ok, true, `降级态表单可渲染：${decodeWhole.message ?? ''}`);
    assert.equal(readFixLocations()?.profilePatch, join(WORK, 'profile', 'cordis.patch.yml'), '修复位置：profile 补丁的实际路径');
    assert.equal(readFixLocations()?.homePatch, join(WORK, 'home', 'cordis.patch.yml'), '修复位置：HOME 补丁的拼接口径');
    assert.equal(readFixLocations()?.cliPatches, undefined, '测试进程没有 --patch：cliPatches 缺席');

    // ── B2／R5：确有差异的 volatile 提交（补一个与出厂值相等的键——物化后的值
    //    不变、原文不同，loader 走 `_commitVolatile`）。与降级基线等值：跳过自检，
    //    本包与 loader 两处告警各零条、明细与快照不动、行不重挂。
    const appliesBefore = standin.STATE.applies;
    let internalConfigCalls = 0;
    const offCounter = whole.fiber.ctx.on('internal/config', (fiber, next) => {
      internalConfigCalls += 1;
      return next();
    });
    let warnsBefore = loggerTextsOf(ctx).length;
    let stderrBefore = stderrChunks.length;
    await updateSettingsOf(whole, { agentManageGoal: false });
    await loader.await();
    offCounter();
    assert.equal(internalConfigCalls, 1, '这次提交确实走到 volatile 就地提交（internal/config waterfall 被调用一次）');
    assert.equal(whole.options.config.settings.agentManageGoal, false, '原文已补上该键（确有差异）');
    assert.equal(standin.STATE.applies, appliesBefore, '未重挂（就地提交路径）');
    assert.equal(whole.fiber?.state, 2, '行保持激活');
    let newWarns = loggerTextsOf(ctx).slice(warnsBefore);
    assert.equal(newWarns.filter((line) => /volatile config update failed/.test(line)).length, 0,
      `loader 的「volatile config update failed」零条：${JSON.stringify(newWarns)}`);
    assert.equal(newWarns.filter((line) => /最近提交的原始值自检失败/.test(line)).length, 0,
      `本包的「最近提交的原始值自检失败」零条：${JSON.stringify(newWarns)}`);
    assert.deepEqual(stderrChunks.slice(stderrBefore), [], '模型可见告警零条（stderr）');
    assert.match(String(chain.readDegraded()), /type violation: pollIntervalMs=-5/, '降级详情未被改写');
    assert.deepEqual(readDegradedIssues().map((issue) => issue.key), ['pollIntervalMs'], '明细不变');
    assert.equal(readSnapshot().maxResultChars, 12000, '快照仍是出厂值');
    assert.equal(readDegradedMode(), 'startup', '模式不变');

    // 对照腿（证明告警捕获通道有效）：与基线不同的非法值——照常拒绝并两处告警，
    // 活 Ref 不动、行不死、明细保留启动时的坏值。
    warnsBefore = loggerTextsOf(ctx).length;
    stderrBefore = stderrChunks.length;
    await updateSettingsOf(whole, { pollIntervalMs: -7 });
    await loader.await();
    newWarns = loggerTextsOf(ctx).slice(warnsBefore);
    assert.ok(newWarns.some((line) => /最近提交的原始值自检失败.*pollIntervalMs=-7/.test(line)),
      `对照腿：本包登记「最近提交的原始值自检失败」：${JSON.stringify(newWarns)}`);
    assert.ok(newWarns.some((line) => /volatile config update failed/.test(line)),
      `对照腿：loader 记「volatile config update failed」：${JSON.stringify(newWarns)}`);
    assert.ok(stderrChunks.slice(stderrBefore).some((chunk) => chunk.includes('最近提交的设置未生效')),
      '对照腿：模型可见告警在场');
    assert.equal(whole.fiber?.state, 2, '对照腿：被拒的提交不打死行');
    assert.equal(liveOf(whole)?.pollIntervalMs, -5, '对照腿：活 Ref 保持原值（不吃进 -7）');
    assert.deepEqual(readDegradedIssues().map((issue) => [issue.key, issue.raw]), [['pollIntervalMs', -5]],
      '对照腿：明细仍是启动时的持久坏值（未落盘的坏值不替换明细）');
    assert.equal(readDegradedMode(), 'startup', '对照腿：启动降级期间模式不改写成 runtime');

    // 修复：pollIntervalMs 改回合法值——就地提交生效，降级清空、重新武装，
    // 快照按用户的完整合法值运行（合法自定义 maxResultChars=50000 回来）。
    await updateSettingsOf(whole, { pollIntervalMs: 500 });
    await loader.await();
    assert.equal(whole.fiber?.state, 2, '修复提交后行激活');
    assert.equal(isConfigValidationArmed(), true, '合法提交后重新武装');
    assert.equal(readDegradedMode(), undefined, '修复后模式清空');
    assert.equal(chain.readDegraded(), undefined, '修复后降级详情清空');
    assert.deepEqual(readDegradedIssues(), [], '修复后明细清空');
    assert.equal(readFixLocations(), undefined, '修复后修复位置清空');
    assert.equal(readSnapshot().pollIntervalMs, 500, '快照按修复值运行');
    assert.equal(readSnapshot().maxResultChars, 50000, '快照按用户的合法自定义值运行（整份恢复，不是只恢复被修的键）');
    assert.equal(liveOf(whole)?.maxResultChars, 50000, '活 Ref 同步');
    const viewFixed = settings.describe().find((row) => row.ns === 'f04-cfg-whole');
    assert.equal(viewFixed?.value?.settings?.pollIntervalMs, 500, '值投影显示修复值');

    // ── 四样本逐档降级：上界、整数性、ask 下界、provider 类型——各自只成自己的一条。
    //    每行记下修复值：收尾前先修成合法值再拆（带上非法原文被拆的运行时行会在
    //    后续任何一次落盘 reconcile 时被重解析——合法原文让这次重解析无害）。
    /** @type {[string, object, string, string, string, unknown][]} */
    const samples = [
      ['f04-cfg-upper', { maxWaitMs: 2147483648 }, 'maxWaitMs', 'range', 'maxWaitMs=2147483648 is outside the allowed range [1, 2147483647]', 600000],
      ['f04-cfg-int', { maxResultChars: 1.5 }, 'maxResultChars', 'type', 'maxResultChars must be an integer, got 1.5', 12000],
      ['f04-cfg-ask', { askTimeoutMs: 5 }, 'askTimeoutMs', 'range', 'askTimeoutMs=5 is outside the allowed range [10000, 600000]', 60000],
      ['f04-cfg-provider', { subagentProvider: 5 }, 'subagentProvider', 'type', 'subagentProvider must be a string, got number 5', 'spawn']
    ];
    for (const [id, patch, key, kind, message, repair] of samples) {
      const row = await bootRow(id, { ...BASE_SETTINGS, ...patch });
      settlePatches.set(id, { [key]: repair });
      assert.equal(row.fiber?.state, 2, `${key}：行激活`);
      assert.equal(readDegradedMode(), 'startup', `${key}：模式＝startup`);
      assert.deepEqual(readDegradedIssues().map((issue) => [issue.key, issue.kind, issue.raw, issue.message]),
        [[key, kind, patch[key], message]], `${key}：明细恰一条`);
      assert.ok(String(chain.readDegraded()).includes(message), `${key}：降级详情带判据源原文`);
      assert.deepEqual(readSnapshot(), factory, `${key}：整份回退`);
      const view = settings.describe().find((entry) => entry.ns === id);
      assert.equal(view?.value?.settings?.[key], patch[key], `${key}：值投影保留原值`);
      const decode = await clientValidate(view.schema, view.value);
      assert.equal(decode.ok, true, `${key}：降级态表单可渲染：${decode.message ?? ''}`);
    }

    // ── B5 超长原值（JSON 文本 > 4096 字符）：不嵌放行子句。
    //    真实链事实：标量形态的「等值重存」在 loader 眼里是无差异提交——
    //    `Entry.update` 不进 `_commitVolatile`（没有告警、行不死、明细与活 Ref
    //    不动）。「同一超长值到了回调手里会被拒」由单元锚覆盖（本文件
    //    CORRUPT_RAW 用例的 `longCallback`）；与超长原值不同的候选在这里照常
    //    自检登记并被拒。
    const longRaw = `x${'y'.repeat(4200)}`;
    const overlong = await bootRow('f04-cfg-long', longRaw);
    settlePatches.set('f04-cfg-long', 'whole-object');
    assert.equal(overlong.fiber?.state, 2, '超长原值：行激活');
    assert.deepEqual(readDegradedIssues().map((issue) => [issue.key, issue.kind, issue.rawReadable]),
      [[null, 'corrupt', true]], '超长原值：仍恰一条 corrupt 明细（rawReadable 为真）');
    assert.equal(readDegradedIssues()[0].raw, longRaw, '明细的 raw 是完整原值');
    let longCalls = 0;
    const offLong = overlong.fiber.ctx.on('internal/config', (fiber, next) => {
      longCalls += 1;
      return next();
    });
    warnsBefore = loggerTextsOf(ctx).length;
    stderrBefore = stderrChunks.length;
    await overlong.update({ ...overlong.options, config: { settings: longRaw } });
    await loader.await();
    offLong();
    assert.equal(longCalls, 0, '等值重存无差异：loader 不提交（不进 volatile 就地提交）');
    assert.deepEqual(loggerTextsOf(ctx).slice(warnsBefore), [], '等值重存：两处告警零条');
    assert.deepEqual(stderrChunks.slice(stderrBefore), [], '等值重存：模型可见告警零条');
    assert.equal(overlong.fiber?.state, 2, '等值重存：行不死');
    assert.equal(liveOf(overlong), longRaw, '等值重存：活 Ref 保持原值');
    assert.deepEqual(readDegradedIssues().map((issue) => issue.key), [null], '明细保留启动时的损坏条目');
    assert.equal(readDegradedMode(), 'startup', '模式仍是 startup');
    // 形态相同、值不同的另一份长串：确有差异的提交——没有放行子句，照常自检
    // 登记并被拒（两处告警），活 Ref 与明细不动、行不死。
    const otherLong = `x${'z'.repeat(4200)}`;
    warnsBefore = loggerTextsOf(ctx).length;
    stderrBefore = stderrChunks.length;
    await overlong.update({ ...overlong.options, config: { settings: otherLong } });
    await loader.await();
    newWarns = loggerTextsOf(ctx).slice(warnsBefore);
    assert.ok(newWarns.some((line) => /最近提交的原始值自检失败/.test(line)),
      `另一份长串：本包登记自检失败：${JSON.stringify(newWarns)}`);
    assert.ok(newWarns.some((line) => /volatile config update failed/.test(line)), '另一份长串：loader 记拒绝');
    assert.ok(stderrChunks.slice(stderrBefore).some((chunk) => chunk.includes('最近提交的设置未生效')),
      '另一份长串：模型可见告警在场');
    assert.equal(overlong.fiber?.state, 2, '另一份长串被拒：行不死');
    assert.equal(liveOf(overlong), longRaw, '另一份长串被拒：活 Ref 保持原值');
    assert.deepEqual(readDegradedIssues().map((issue) => [issue.key, issue.raw]), [[null, longRaw]],
      '明细仍是启动时的原值');

    // ── 收尾：逐行修成合法值（降级清空、重新武装）后拆除。
    await settleRows();
    assert.equal(isConfigValidationArmed(), true, '最后一次合法修复后重新武装');
    assert.equal(readDegradedMode(), undefined, '收尾后模式清空');
    assert.deepEqual(readDegradedIssues(), [], '收尾后明细清空');
  } finally {
    process.stderr.write = realStderrWrite;
    try {
      await settleRows();
    } catch { /* 收尾失败不掩盖用例本体结论；下一用例各自复位 */ }
    setConfigValidationArmed(false);
    chain.clearSnapshot();
    chain.clearDegraded();
  }
});

test('进程内（真实链·CFG-STARTUP-RECOVERY-022 §8.1 B3／B4）：整体损坏的字符串与数组形态——降级、原值在场、一次整份 set 往返自愈', async (t) => {
  const anchors = await RECOVERY_CHAIN_ANCHORS();
  if (anchors.some((m) => m === undefined)) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const { readDegradedMode, readDegradedIssues, readFixLocations, readSnapshot, clearSnapshot, clearDegraded } = await import('../lib/settings.js');
  const pluginSpec = relative(join(WORK, 'comp'), join(HERE, '_host-row-standin.mjs')).split(sep).join('/');
  const factory = resolveSettingsValue({});
  const booted = [];
  /**
   * 独立组合：宿主行在文件层（bundle 的 insert 补丁引入），组合文件里的持久值
   * 就是整体损坏——这样 settings RPC 的整份 set 能落到文件层并往返。
   */
  const bootCorrupt = async (tag, settingsYaml) => {
    const profileDir = join(WORK, `profile-${tag}`);
    const homeDir = join(WORK, `home-${tag}`);
    const compDir = join(WORK, `comp-${tag}`);
    prepareProfile(profileDir, 'host', 'f04-cfg-host', pluginSpec);
    prepareDir(compDir);
    writeFileSync(join(compDir, 'cordis.yml'), `- id: f04-cfg-host\n  name: ${pluginSpec}\n  config:\n    settings: ${settingsYaml}\n`);
    setConfigValidationArmed(false);
    const ctx = await bootComposition(profileDir, homeDir, compDir, 'cordis.yml');
    booted.push(ctx);
    return { ctx, profileDir, homeDir };
  };
  try {
    for (const [tag, settingsYaml, rawValue, shown] of [
      ['str', '"foo"', 'foo', '"foo"'],
      ['arr', '[1, 2]', [1, 2], '[1,2]']
    ]) {
      const { ctx, profileDir, homeDir } = await bootCorrupt(tag, settingsYaml);
      const loader = ctx.get('loader');
      const settingsService = ctx.get('settings');
      const rowOf = () => loader.resolve('include:f04-cfg-host');
      assert.equal(rowOf()?.fiber?.state, 2, `${tag}：整体损坏的宿主行激活（loader 接受该形态并走到 apply）`);
      assert.equal(readDegradedMode(), 'startup', `${tag}：模式＝startup`);
      assert.deepEqual(readDegradedIssues().map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable, issue.message]),
        [[null, 'corrupt', rawValue, true, `settings must be an object, got ${shown}`]], `${tag}：恰一条 corrupt 明细`);
      assert.deepEqual(readSnapshot(), factory, `${tag}：整份回退`);
      assert.equal(readFixLocations()?.profilePatch, join(profileDir, 'cordis.patch.yml'), `${tag}：profile 补丁路径`);
      assert.equal(readFixLocations()?.homePatch, join(homeDir, 'cordis.patch.yml'), `${tag}：HOME 补丁路径`);
      const view = settingsService.describe().find((row) => row.ns === 'f04-cfg-host');
      assert.deepEqual(view?.value?.settings, rawValue, `${tag}：值投影保留整份原值`);
      const decode = await clientValidate(view.schema, view.value);
      assert.equal(decode.ok, true, `${tag}：降级态表单可渲染：${decode.message ?? ''}`);

      // 往返：一次 `set ['settings']` 落成合法对象——降级清空、重新武装、快照与
      // 活 Ref 按新值运行。
      await settingsService.mutate('f04-cfg-host', [{ op: 'set', path: ['settings'], value: { ...BASE_SETTINGS, pollIntervalMs: 700 } }]);
      await loader.await();
      assert.equal(rowOf()?.fiber?.state, 2, `${tag}：整份 set 后行激活`);
      assert.equal(readDegradedMode(), undefined, `${tag}：往返后模式清空`);
      assert.deepEqual(readDegradedIssues(), [], `${tag}：往返后明细清空`);
      assert.equal(readFixLocations(), undefined, `${tag}：往返后修复位置清空`);
      assert.equal(isConfigValidationArmed(), true, `${tag}：往返后重新武装`);
      assert.equal(readSnapshot().pollIntervalMs, 700, `${tag}：快照按新值运行`);
      assert.equal(rowOf()?.fiber?.effectiveConfig?.settings?.get?.()?.pollIntervalMs, 700, `${tag}：活 Ref 吃进新值`);
      const viewAfter = settingsService.describe().find((row) => row.ns === 'f04-cfg-host');
      assert.equal(viewAfter?.value?.settings?.pollIntervalMs, 700, `${tag}：值投影显示新值`);
      // 自愈后的武装态：把整体损坏再存回去照常拒绝、不落盘。
      await assert.rejects(
        () => settingsService.mutate('f04-cfg-host', [{ op: 'set', path: ['settings'], value: rawValue }]),
        (error) => /settings must be an object/.test(error.message),
        `${tag}：自愈后整体损坏值不再放行`
      );
      assert.equal(rowOf()?.fiber?.effectiveConfig?.settings?.get?.()?.pollIntervalMs, 700, `${tag}：被拒的回退不动活 Ref`);
    }

    // 数组形态的另一条修复路（宿主事实）：文件层主行上逐字段 set 也能自愈——
    // settings 服务把用户补丁层写成 `settings: {pollIntervalMs: 700}`，整键替换
    // 组合层里的损坏标量，生效值是补齐默认值的合法对象。运行时行（不在组合层）
    // 没有这条路：宿主路径操作对数组下标报错——整份损坏只能整份修（见下）。
    {
      const { ctx } = await bootCorrupt('arr2', '[1, 2]');
      const loader = ctx.get('loader');
      const settingsService = ctx.get('settings');
      await settingsService.mutate('f04-cfg-host', [{ op: 'set', path: ['settings', 'pollIntervalMs'], value: 700 }]);
      await loader.await();
      assert.equal(loader.resolve('include:f04-cfg-host')?.fiber?.state, 2, '文件层主行逐字段 set 后行激活');
      assert.equal(readDegradedMode(), undefined, '文件层主行逐字段 set 后模式清空');
      assert.deepEqual(readDegradedIssues(), [], '文件层主行逐字段 set 后明细清空');
      assert.equal(isConfigValidationArmed(), true, '文件层主行逐字段 set 后重新武装');
      assert.equal(readSnapshot().pollIntervalMs, 700, '文件层主行逐字段 set 后快照按新值运行');
      const patchText = readFileSync(settingsService.documentPath, 'utf8');
      assert.match(patchText, /settings:\s*\n\s*pollIntervalMs: 700/, '用户补丁层整键替换了损坏标量');
      // 等值重存（loader 原值未变的再解析同一路）：CORRUPT_RAW 子句放行——
      // 就地提交等值数组，两处告警零条、行不死、明细保留。
      setConfigValidationArmed(false);
      await loader.create({ id: 'f04-cfg-arr', name: pluginSpec, config: { settings: [1, 2] } }, 'include');
      await loader.await();
      const row = loader.resolve('include:f04-cfg-arr');
      assert.equal(row.fiber?.state, 2, '数组形态运行时行激活');
      assert.deepEqual(readDegradedIssues().map((issue) => [issue.key, issue.kind]), [[null, 'corrupt']], '数组形态恰一条 corrupt');
      // 运行时行的逐字段 set：宿主把该行视作被覆盖层，直接拒写。
      await assert.rejects(
        () => settingsService.mutate('f04-cfg-arr', [{ op: 'set', path: ['settings', 'pollIntervalMs'], value: 700 }]),
        /out of range|overridden/,
        '运行时行的逐字段 set 被拒（整份损坏只能整份修）'
      );
      const warnsBefore = loggerTextsOf(ctx).length;
      await row.update({ ...row.options, config: { settings: [1, 2] } });
      await loader.await();
      assert.deepEqual(loggerTextsOf(ctx).slice(warnsBefore), [], '等值数组重存：两处告警零条（CORRUPT_RAW 子句放行）');
      assert.equal(row.fiber?.state, 2, '等值数组重存：行不死');
      assert.deepEqual(readDegradedIssues().map((issue) => issue.key), [null], '等值重存后明细保留启动时的损坏条目');
      // 整份替换成合法对象：就地提交生效，降级清空。
      await row.update({ ...row.options, config: { settings: { ...BASE_SETTINGS } } });
      await loader.await();
      assert.equal(row.fiber?.state, 2, '整份替换后行激活');
      assert.equal(readDegradedMode(), undefined, '整份替换后模式清空');
      assert.deepEqual(readDegradedIssues(), [], '整份替换后明细清空');
      assert.equal(isConfigValidationArmed(), true, '整份替换后重新武装');
      row.parent.remove('f04-cfg-arr');
    }
  } finally {
    setConfigValidationArmed(false);
    clearSnapshot();
    clearDegraded();
    for (const ctx of booted) await ctx.dispose?.();
  }
});
