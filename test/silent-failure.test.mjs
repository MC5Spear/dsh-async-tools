/**
 * 静默失败防护三防线单测（需求 §6.3 可选静默失败防护）。
 *
 * ## 这条需求修的是什么
 *
 * 受限沙箱里外部 EXE 被捕获形态（`2>&1` / `$(...)` / 变量赋值 / `>`）包装后死在
 * **进程创建层**——零输出、零 `[exit code]` 标记；单次提权的拒绝标记只覆盖
 * "看得见的拒绝"，这一类**看不见的死亡**没有其他防线。三道防线（a 结果侧
 * 自诊断 / b 描述侧警示段 / c 常驻纪律段）全部由同一个 volatile 布尔
 * `silentFailureGuard` 控制，默认关——关掉后三处都以**行为差异**消失。
 *
 * ## 判据 → 各挡什么（判据 14 = 全量无回归：`npm test` 全量跑）
 *
 * | 判据 | 挡的缺陷形态 |
 * |---|---|
 * | 1 捕获形四模式 + 管道一票否决 | 把管道也当捕获形 ⇒ cmdlet 管道大量误触发（可失败 ①） |
 * | 2 签名 1 条件逐一缺一即无 + 探针对照；退出码 0＝合法空输出 | 半截条件 ⇒ 不产出；出路（独立探针）自己拿到输出不触发提醒 |
 * | 3 空白算空 | `  \n  ` 被当成"有输出" ⇒ 签名 1 失明 |
 * | 4 cmdlet 误发接受 + 条件式措辞 | 文案直陈失败 ⇒ 裁定接受的误发情形变成谎报（可失败 ②） |
 * | 5 提权跑不产出 | 提权重试完还提醒 ⇒ 提示变成噪声 |
 * | 6 签名 2 锚对矩阵 | 单锚/大小写漂移 ⇒ 拒签名该出不出、不该出乱出 |
 * | 7 非空且无锚双断 | 输出正常还提醒 ⇒ 纯噪声 |
 * | 8 开关关三防线同断 | 关不干净 ⇒ "默认关"裁定被架空（可失败 ③） |
 * | 9 前台出口：note 尾部 + 无值不写键 | note 拼错位置/写 `note: ''` ⇒ 模型看不见或被键污染 |
 * | 10 后台出口：detail 尾部 + 结算时刻读开关 | 注册时刻快照开关 ⇒ 后台作业吃不到翻转 |
 * | 11 b 段矩阵 + 就地增删 | 无执行器也拼/关不掉 ⇒ 走不通的指引或噪声（可失败 ⑥） |
 * | 12 c 段注册形状 + 快照缺席失效安全 | 注入常真/快照缺席抛错 ⇒ 默认关裁定被架空（可失败 ⑦） |
 * | 13 设置范围：FIELDS 四组全部字段 + spec/归一矩阵 | 字段漂移/垃圾值不收敛 ⇒ 界面与配置链断档（可失败 ⑤） |
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';
import { BUDGET_FIELD_KEYS, LANG_FIELD_KEYS, FLAG_FIELD_KEYS, DISPLAY_FIELD_KEYS, GOAL_FIELD_KEYS, ASK_FIELD_KEYS, PRESET_FIELD_KEYS, resolveConfig } from '../lib/config.js';
import { DENIAL_ANCHOR_PAIRS, hasCaptureForm, hasDenialAnchors, silentFailureNotes } from '../lib/silent-failure.js';
import { t, TEXT } from '../lib/text.js';
import { seedSnapshot, clearSnapshot } from '../lib/settings.js';
import { checkedTool, fakeAgent, fakeCtx, fakeProc } from './_helpers.mjs';
import { makePrimitivesDouble } from './_primitives-double.mjs';

// 宿主链动态守卫（用例级）：判据 8–12 与 F3 需要 lib/jobs.js（→ dsh-tools/
// ask-takeover）、lib/host.js、lib/index.js——离线形态缺席时这些用例自跳过并
// 打印理由；判据 1–7 与 13 只用纯文本判据与 client.js 装载，离线照常跑。
const jobsModule = await loadOfflineSafe('../lib/jobs.js');
const hostHalf = await loadOfflineSafe('../lib/host.js');
const hostIndex = await loadOfflineSafe('../lib/index.js');
const { createRunTool: buildRunTool } = jobsModule ?? {};
const { applyHostHalf } = hostHalf ?? {};
const { refreshToolDescriptions, installRunDescriptionShadow: mountShadowInstaller } = hostIndex ?? {};
const hostTest = await hostTestFor('../lib/jobs.js', '../lib/host.js', '../lib/index.js');

const createRunTool = (ctx, config) => checkedTool(buildRunTool(ctx, config));
const exec = { agent: fakeAgent(), callId: 'call_R28_1', signal: new AbortController().signal };
/** 纯模块判定用的最小收集器：只承 `text()`。 */
const collector = (text) => ({ text: () => text });

/**
 * 造一个"约束执行器"上下文（照 `escalation.test.mjs` 的 confinedCtx 收窄）：
 * `sandboxMode` 必须在**创建工具之前**设好（参数表在构造期读一次）。
 */
function confinedCtx(presetOf = 'dsh-async') {
  const f = fakeCtx();
  f.installShellExecute(() => Promise.resolve(fakeProc({ text: 'ok' }).proc));
  f.ctx.shell.sandboxMode = 'workspace-write';
  // lib/jobs.js 的 execute 走 ctx.get('sandboxPolicy') 取放行策略（escalation.test.mjs:52
  // 同款桩）：缺了会得到 `TypeError: ctx.get is not a function`，断言本体根本执行不到。
  // F3 范围判定（需求 §6.3（范围）＋9.4（名单））：结果诊断只对「会话实际预设
  // ∈ 绑定名单」的调用主体生效——桩按 guardPresetFor 的读取路径（sessions.get →
  // sessionProjections.stateOf('agentPreset')）把调用主体映射到指定预设
  //（默认 dsh-async，在默认名单内；范围负面对照传别的预设＋收窄名单）。
  f.ctx.get = (key) => {
    if (key === 'sandboxPolicy') {
      return { resolve: () => ({ mode: 'workspace-write' }) };
    }
    if (key === 'sessions') {
      return { get: (id) => ({ id }) };
    }
    return undefined;
  };
  f.ctx.sessionProjections = { stateOf: () => presetOf };
  return f;
}

/**
 * 会话遮蔽装置（PRESET-ISOLATION-02）：对（假）行 ctx 装载
 * `installRunDescriptionShadow`，随后派发一次 `agent/created`，返回该 Agent 的
 * 遮蔽定义（经 `agent.ctx.tools.register` 捕获）、Agent 侧 effect 与行侧撤销器。
 * @param {object} rowFake - `confinedCtx()`/`fakeCtx()` 返回的行装置（须先装
 *   sessions/sessionProjections 桩——遮蔽 getter 经 `guardPresetFor` 读它们）。
 * @param {object} tool - `buildRunTool` 产出的共享定义对象。
 * @param {object} configView - 活配置视图。
 * @param {string} [agentId] - Agent id（桩按会话对象把它映射到预设）。
 * @param {Function} [agentRegister] - 可替换的 `agent.ctx.tools.register` 实现。
 */
function mountShadow(rowFake, tool, configView, agentId = 'session-1', agentRegister) {
  const off = mountShadowInstaller(rowFake.ctx, tool, configView, 'async_run');
  const registered = [];
  const effects = [];
  const register = agentRegister ?? ((def) => {
    registered.push(def);
    return () => {
      const index = registered.indexOf(def);
      if (index >= 0) registered.splice(index, 1);
    };
  });
  const agentCtx = {
    tools: { register },
    effect(fn) { effects.push(fn); }
  };
  rowFake.emit('agent/created', { agent: { id: agentId, ctx: agentCtx } });
  return { off, registered, effects };
}

test('R28 判据1：捕获形四模式任一命中，管道一票否决，多语句整体判', () => {
  // 四模式（启发式，命令文本无管道时的命中范围）。
  assert.equal(hasCaptureForm('node x.mjs 2>&1'), true, '2>&1');
  assert.equal(hasCaptureForm('echo $(git rev-parse HEAD)'), true, '$(...) 子表达式捕获');
  assert.equal(hasCaptureForm('$out = npm ls --depth=0'), true, '语句首变量赋值捕获');
  assert.equal(hasCaptureForm('$x=1'), true, '无空格赋值也是赋值');
  assert.equal(hasCaptureForm('node x.mjs > out.txt'), true, '> 重定向');
  assert.equal(hasCaptureForm('node x.mjs >> log.txt'), true, '>> 重定向（一枚 > 覆盖）');
  // 管道一票否决——管道死法可见，且 cmdlet 管道会大量误触发（可失败 ① 的正面）。
  assert.equal(hasCaptureForm('dir | Select-String foo'), false, '纯管道不命中');
  assert.equal(hasCaptureForm('node x.mjs 2>&1 | Out-String'), false, '有 2>&1 但含管道 ⇒ 否决');
  assert.equal(hasCaptureForm('dir 2>&1 | Measure-Object'), false, 'cmdlet 管道 + 2>&1 ⇒ 否决');
  // 多语句整体判：任一语句命中即算（需求口径）。
  assert.equal(hasCaptureForm('echo hi; node x.mjs > out'), true, '多语句任一命中');
  // 非命中情形：`if ($x -eq 1)` 不是赋值；`--flag=1` 不是赋值。
  assert.equal(hasCaptureForm('Get-ChildItem'), false);
  assert.equal(hasCaptureForm('if ($x -eq 1) { echo hi }'), false, '比较符不误中赋值锚');
  assert.equal(hasCaptureForm('npm run x -- --flag=1'), false, '参数内等号不误中');
});

test('R28 判据2：签名 1 条件逐一缺失即无产出；exitCode=0 同样出条件提示（SF-01 反转，ACCEPT-SILENT-01 第一步机器侧核对）', () => {
  const hit = {
    proc: { sandbox: { mode: 'workspace-write' } },
    collector: collector(''),
    command: 'node x.mjs 2>&1',
    exitCode: 1,
    escalated: false,
    escalationModes: ['workspace-write', 'danger-full-access'],
    guard: true,
    lang: 'en'
  };
  assert.equal(silentFailureNotes(hit).length, 1, '全条件齐（退出码非 0）⇒ 命中');
  // SF-01（需求 §6.3 四条件无退出码例外）：exitCode===0 同样出条件提示——
  // 受限沙箱下捕获形空输出的「合法空输出」与「命令未真正执行」不可凭退出码
  // 区分，原「退出码 0 不出 note」判据按 SF-01 反转；提示保持条件式、不指使重跑。
  const exitZero = silentFailureNotes({ ...hit, exitCode: 0 });
  assert.equal(exitZero.length, 1, '退出码 0 ⇒ 同样出 note（SF-01：四条件无退出码例外）');
  assert.match(exitZero.join('\n'), /not yet clear whether the command ran|暂时不能确定命令是否执行/,
    '提示保持条件式（执行未确认、不指使重跑）');
  // 退出码未知（缺省 undefined/null）保持提示——保守方向。
  assert.equal(silentFailureNotes({ ...hit, exitCode: undefined }).length, 1,
    '退出码未知 ⇒ 仍提示（note 内含 $LASTEXITCODE 核实指引）');
  assert.equal(silentFailureNotes({ ...hit, exitCode: null }).length, 1, 'null 同未知');
  // 逐一缺一（其余保持命中姿态）。
  assert.deepEqual(silentFailureNotes({ ...hit, command: 'node x.mjs' }), [],
    '缺捕获形 ⇒ 不产出');
  assert.deepEqual(silentFailureNotes({ ...hit, collector: collector('real output') }), [],
    '输出非空 ⇒ 不产出');
  assert.deepEqual(silentFailureNotes({ ...hit, proc: {} }), [],
    '未以受限模式跑过（无 sandbox 盖章）⇒ 不产出');
  assert.deepEqual(silentFailureNotes({ ...hit, proc: { sandbox: { mode: 'workspace-write', denied: true } } }), [],
    'denied 结算归 R11 语境 ⇒ 不产出');
  assert.deepEqual(silentFailureNotes({ ...hit, escalated: true }), [],
    '提权跑的死法归提权语境（判据 5 同断）⇒ 不产出');
  assert.deepEqual(silentFailureNotes({ ...hit, escalationModes: [] }), [],
    '无约束执行器的部署 ⇒ 不产出');
  // 核实探针对照：裸探针（非捕获形）拿到输出 ⇒ 不产出。
  assert.deepEqual(silentFailureNotes({ ...hit, command: 'node x.mjs', collector: collector('ok') }), [],
    '独立探针拿到输出 ⇒ 不产出');
});

test('R28 判据2b：输出重定向形态——note 指引先查目标文件（ACCEPT-SILENT-01 反例④）', () => {
  const base = {
    proc: { sandbox: { mode: 'workspace-write' } },
    collector: collector(''),
    command: 'node x.mjs > out.txt',
    escalationModes: ['workspace-write', 'danger-full-access'],
    guard: true
  };
  const en = silentFailureNotes({ ...base, exitCode: 1, lang: 'en' }).join('\n');
  assert.match(en, /If output was redirected to a file, check that file first/,
    'en：重定向形态点名「先查目标文件」（副作用核实的首选落点）');
  const zh = silentFailureNotes({ ...base, exitCode: 1, lang: 'zh' }).join('\n');
  assert.match(zh, /如果重定向到文件，先检查该文件/, 'zh：同锚');
});

test('R28 判据2c：多语句行——note 不按整行未执行处置（ACCEPT-SILENT-01 反例⑤）', () => {
  const base = {
    proc: { sandbox: { mode: 'workspace-write' } },
    collector: collector(''),
    command: 'Set-Location .local; node x.mjs 2>&1',
    escalationModes: ['workspace-write', 'danger-full-access'],
    guard: true
  };
  const en = silentFailureNotes({ ...base, exitCode: 1, lang: 'en' }).join('\n');
  assert.match(en, /some may already have run/,
    'en：两解释并陈点名「前条可能已执行」');
  assert.doesNotMatch(en, /treat the whole line as unexecuted/, 'en：不按整行未执行处置（旧直断形态绝迹）');
  const zh = silentFailureNotes({ ...base, exitCode: 1, lang: 'zh' }).join('\n');
  assert.match(zh, /前面的命令可能已经执行/, 'zh：同锚');
});

test('模型可见文案不含评审编号与需求章节号', () => {
  // 评审编号（SF-01 一类）只在内部材料中有定义，模型无从解析；需求章节号
  // （§6.3 一类）是未展开的引用，模型得不到可核对的清单。两档全表负向锚，
  // 防 note.silentCapture 等模型可见串回潮。
  for (const lang of ['en', 'zh']) {
    for (const [key, value] of Object.entries(TEXT[lang])) {
      assert.doesNotMatch(value, /SF-\d{2}|§\s*\d/,
        `${lang} 档 ${key} 含内部评审编号或需求章节号`);
    }
  }
});

test('R28 判据3：纯空白结算算"空"（设计钉死口径）', () => {
  const base = {
    proc: { sandbox: { mode: 'workspace-write' } },
    command: 'node x.mjs > out.txt',
    escalationModes: ['workspace-write', 'danger-full-access'],
    guard: true,
    lang: 'en'
  };
  assert.equal(silentFailureNotes({ ...base, collector: collector('') }).length, 1, '空串算空');
  assert.equal(silentFailureNotes({ ...base, collector: collector('  \n  ') }).length, 1,
    '纯空白（空格+换行）也算空——只有真实输出正文才算非空');
});

test('R28 判据4：cmdlet 误报范围被接受，且文案必须是条件式（可失败 ②）', () => {
  // 用户裁定：纯 cmdlet（空目录 Get-ChildItem 2>&1）命中条件式提醒**接受**。
  const notes = silentFailureNotes({
    proc: { sandbox: { mode: 'workspace-write' } },
    collector: collector(''),
    command: 'Get-ChildItem 2>&1',
    escalationModes: ['workspace-write'],
    guard: true,
    lang: 'en'
  });
  assert.equal(notes.length, 1, '裁定接受的误发范围要有用例钉住');
  // 两步核实措辞锚（ACCEPT-SILENT-01）：两种解释并陈、不断言「没跑」、不诱导
  // 重跑原命令；核实次序（机器侧退出码已过——note 只剩模型侧指引）与先核实
  // 再考虑重跑的顺序必须在场；旧「按没跑处理／裸调用重试验证」直断形态必须绝迹。
  assert.match(notes[0], /No command output is visible, so it’s not yet clear whether the command ran/, '执行未确认定性（非断言）');
  assert.match(notes[0], /The sandbox may have blocked it before startup, or it may have run/, '两种解释并陈');
  assert.match(notes[0], /some may already have run/, '多语句行：前几条可能已执行');
  assert.match(notes[0], /First check the \[exit code\] marker/, '核实次序在场');
  assert.match(notes[0], /test with a separate short command that changes nothing and prints directly/,
    '独立无害检查（不以重跑原命令作通道检查）');
  assert.match(notes[0], /Only consider rerunning the original command after checking what happened/,
    '先核实、再考虑重跑');
  assert.doesNotMatch(notes[0], /treat it as "did not run"/, '旧直断「按没跑处理」必须绝迹');
  assert.doesNotMatch(notes[0], /Retry it once as a bare call/, '旧「裸调用重试验证」诱导必须绝迹');
  const zh = silentFailureNotes({
    proc: { sandbox: { mode: 'workspace-write' } }, collector: collector(''),
    command: 'Get-ChildItem 2>&1', exitCode: 1, escalationModes: ['workspace-write'], guard: true, lang: 'zh'
  });
  assert.match(zh[0], /暂时不能确定命令是否执行/, 'zh 定性');
  assert.match(zh[0], /沙箱可能在启动前阻止了命令/, 'zh 两解释并陈');
  assert.match(zh[0], /前面的命令可能已经执行/, 'zh 多语句行');
  assert.match(zh[0], /请先检查 \[exit code\] 标记/, 'zh 核实次序');
  assert.match(zh[0], /另用一条不会改动数据、直接显示输出的短命令检查/, 'zh 独立检查');
  assert.match(zh[0], /才考虑重跑原命令/, 'zh 先核实、再考虑重跑');
  assert.doesNotMatch(zh[0], /按「没跑」处理/, 'zh 旧直断绝迹');
});

test('R28 判据5：获批提权跑完的死法归提权语境，签名 1 不产出', () => {
  // 其余三条件全保持命中姿态，只把 escalated 翻 true。
  const notes = silentFailureNotes({
    proc: { sandbox: { mode: 'workspace-write' } },
    collector: collector(''),
    command: 'node x.mjs 2>&1',
    escalated: true,
    escalationModes: ['workspace-write', 'danger-full-access'],
    guard: true,
    lang: 'en'
  });
  assert.deepEqual(notes, [], '提权是本签名给出的出路——提权跑完再提醒等于噪声');
});

test('R28 判据6：签名 2 锚对矩阵——同对两枚都在场才命中，大小写敏感', () => {
  // 锚对常量本身（实测原文 + 一条待核验实测记录的 ZH 镜像）：漂移即红。
  assert.deepEqual(DENIAL_ANCHOR_PAIRS, [['failed to run', 'Access is denied'], ['无法运行', '拒绝访问']],
    '锚对是判定常量，改动必须有意识地过这里');
  assert.equal(hasDenialAnchors('node: failed to run: Access is denied'), true, 'EN 对两枚齐 ⇒ 命中');
  assert.equal(hasDenialAnchors('程序"node.x.exe"无法运行: 拒绝访问'), true, 'ZH 对两枚齐 ⇒ 命中');
  assert.equal(hasDenialAnchors('failed to run'), false, '单锚不触发（EN）');
  assert.equal(hasDenialAnchors('Access is denied'), false, '单锚不触发（EN 第二枚）');
  assert.equal(hasDenialAnchors('无法运行'), false, '单锚不触发（ZH）');
  assert.equal(hasDenialAnchors('Failed To Run — Access is denied'), false, '大小写敏感：改大小写不算命中');
  assert.equal(hasDenialAnchors(''), false, '空输出无锚');
  // 签名 2 只有开关 + 锚对两道关卡：不设捕获形/空白/受限/执行器的关卡（需求"附加提示"口径）。
  // 分档断言（DOC-SILENT-RETRY-CAPABILITY）：有无提权目标的文案必须是两条不同的
  // 出路——NoEscalation 档的 sandbox_permissions 只以否定形态出现（「没有提权入口」），
  // 正向档才给「带 sandbox_permissions 重试」的指引；用整句锚保持区分度，避免
  // /sandbox_permissions/ 单词锚被否定句继续命中（实现盲审 m2）。
  const noEsc = silentFailureNotes({
    proc: {}, collector: collector('failed to run: Access is denied'),
    command: 'anything', escalationModes: [], guard: true, lang: 'en'
  });
  assert.equal(noEsc.length, 1, '无沙箱盖章、无执行器、输出非空——锚对在仍出直陈式');
  assert.match(noEsc[0], /visible denial signature/, '直陈式：说明这是可见拒绝签名');
  assert.match(noEsc[0], /a real refusal, not a capture artifact/, '真实拒绝定性（不是捕获假象）');
  assert.match(noEsc[0], /A bare call to see the underlying error is a verification step/,
    '出路 1（两档共有）：裸调用＝核实动作');
  assert.match(noEsc[0], /offers no sandbox_permissions escalation/,
    '无提权档：明说本组合没有提权入口（否定形态）');
  assert.doesNotMatch(noEsc[0], /may use sandbox_permissions/,
    '无提权档不得给正向提权指引');
  const withEsc = silentFailureNotes({
    proc: {}, collector: collector('failed to run: Access is denied'),
    command: 'anything', escalationModes: ['workspace-write'], guard: true, lang: 'en'
  });
  assert.equal(withEsc.length, 1, '同输入换声明提权目标——仍出直陈式');
  assert.match(withEsc[0], /may use sandbox_permissions when the rerun genuinely needs the wider mode/,
    '有提权档：重跑确需更宽模式时的正向指引（与否定档互斥的整句锚）');
  assert.doesNotMatch(withEsc[0], /offers no sandbox_permissions escalation/,
    '有提权档不得再出现「没有提权入口」的否定句');
});

test('R28 判据7：输出非空且无锚 ⇒ 两条签名都不产出', () => {
  const notes = silentFailureNotes({
    proc: { sandbox: { mode: 'workspace-write' } },
    collector: collector('real output, healthy run'),
    command: 'node x.mjs 2>&1',
    escalated: false,
    escalationModes: ['workspace-write', 'danger-full-access'],
    guard: true,
    lang: 'en'
  });
  assert.deepEqual(notes, [], '健康结算是纯噪声禁区');
});

hostTest('R28 判据8：开关关 ⇒ 三防线同断（行为差异，不是存在性；可失败 ③）', () => {
  // a：纯模块——两条签名的输入全部保持命中姿态，只关开关。
  const armed = {
    proc: { sandbox: { mode: 'workspace-write' } },
    collector: collector('failed to run: Access is denied'),
    command: 'node x.mjs 2>&1',
    escalationModes: ['workspace-write'],
    lang: 'en'
  };
  assert.deepEqual(silentFailureNotes({ ...armed, guard: false }), [], 'guard=false ⇒ 签名 2 不产出');
  assert.deepEqual(silentFailureNotes({ ...armed, guard: undefined, collector: collector('') }), [],
    'guard 缺席 ⇒ 签名 1 不产出（失效安全方向 = 关）');
  // b：描述侧警示段消失——共享对象恒基础文本；会话投影（warnCapture）在开关
  // 关时也不拼（三条件缺一即无，PRESET-ISOLATION-02 后警示段只经投影出现）。
  const conf = confinedCtx();
  const tool = createRunTool(conf.ctx, resolveConfig({ toolName: 'async_run', silentFailureGuard: false, owningPreset: 'dsh-async' }));
  assert.doesNotMatch(tool.description, /die silently at process creation/, '关 ⇒ b 段不拼');
  assert.doesNotMatch(
    tool.rebuildText(resolveConfig({ toolName: 'async_run', silentFailureGuard: false }), true).description,
    /die silently at process creation/, '关 ⇒ 会话投影（warnCapture）也不拼');
  // c：纪律段组稿为空串（快照现读，段本体不注销）。c 段只等 systemPrompt，
  // 预设过滤两服务经 ctx.get 现读（sessions 缺席同样是关，判据 12 已锁）。
  const snapHost = fakeCtx();
  const injectFns = new Map();
  snapHost.ctx.inject = (list, fn) => { injectFns.set(list.join(','), fn); };
  snapHost.ctx.effect = () => {};
  snapHost.ctx.get = (key) => (key === 'sessions' ? { get: () => ({ id: 'session-1' }) }
    : key === 'sessionProjections' ? { stateOf: () => 'dsh-async' } : undefined);
  applyHostHalf(snapHost.ctx, resolveConfig({ silentFailureGuard: false }));
  const captured = {};
  // 执行纪律 section 与 c 段同一回调注册（此处只验 c 段开为空；section 不受
  // 开关控制，其行为矩阵见专条用例）——探测桩必须同时提供 section。
  injectFns.get('systemPrompt')({
    systemPrompt: {
      context: (entry) => { Object.assign(captured, entry); },
      section: () => {}
    }
  });
  assert.equal(captured.text({ agent: { id: 'session-1' } }), '', '关 ⇒ c 段文本为空串（渲染层过滤）');
  clearSnapshot();
});

hostTest('R28 判据9：前台出口——note 拼在标记之后且居尾；无值不写 note 键', async () => {
  const conf = confinedCtx();
  // 专属主体（WAIT-ITEMS-01 后共享 exec 的同主体批会被前序用例占满——首等
  // 满批整条延后时前台诊断不在直付返回里；本判据断言的就是直付 note 形态）。
  const c9Exec = { agent: fakeAgent('sf-c9'), callId: 'call_R28_9', signal: new AbortController().signal };
  // 工具行的归属声明值与 confinedCtx 的会话预设（dsh-async）全等——结果诊断
  // 的运行时归属判定（设计 §6.2）通过。
  const config = resolveConfig({ toolName: 'async_run', silentFailureGuard: true, owningPreset: 'dsh-async' });
  // 拒绝结算（真实形态）：提权拒绝标记 + 签名 2 直陈式同场——静默行必须在标记之后。
  const denied = fakeProc({ text: 'node: failed to run: Access is denied', exitCode: 1, status: 'running', autoResolve: false });
  denied.proc.sandbox = { mode: 'workspace-write', denied: true };
  conf.installShellExecute(() => Promise.resolve(denied.proc));
  const pending = createRunTool(conf.ctx, config)
    .execute({ command: 'node x.mjs 2>&1', description: 'run node' }, c9Exec);
  denied.settle();
  const result = await pending;
  const lines = result.note.split('\n');
  assert.match(result.note, /\[sandbox: file access denied under workspace-write mode\]/, 'R11 标记在场（同位）');
  const markerIdx = lines.findIndex((l) => l.includes('[sandbox:'));
  const silentIdx = lines.findIndex((l) => l.includes('Silent-failure guard'));
  assert.ok(silentIdx > markerIdx, '静默行与 R11 标记同位（notes 数组）且拼在其后');
  assert.equal(silentIdx, lines.length - 1, '静默行居 note 尾部');
  assert.match(lines[silentIdx], /visible denial signature/, '签名 2 直陈式');

  // 签名 1：受限未拒 + 空输出 + 捕获形 → 条件式提醒是唯一 note 行。
  const quiet = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet.proc.sandbox = { mode: 'workspace-write' };
  const conf2 = confinedCtx();
  conf2.installShellExecute(() => Promise.resolve(quiet.proc));
  const pending2 = createRunTool(conf2.ctx, config)
    .execute({ command: 'node x.mjs 2>&1', description: 'run node' }, c9Exec);  quiet.settle();
  const r2 = await pending2;
  assert.match(r2.note, /not yet clear whether the command ran/, '签名 1 提醒（执行未确认形）到达模型可见文本');

  // 开关关：无任何 note ⇒ note 键不得出现（"没有内容时不能写 note: ''"的口径）。
  const conf3 = confinedCtx();
  const quiet2 = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet2.proc.sandbox = { mode: 'workspace-write' };
  conf3.installShellExecute(() => Promise.resolve(quiet2.proc));
  const off = resolveConfig({ toolName: 'async_run', silentFailureGuard: false });
  const pending3 = createRunTool(conf3.ctx, off)
    .execute({ command: 'node x.mjs 2>&1', description: 'run node' }, c9Exec);
  quiet2.settle();
  const r3 = await pending3;
  assert.equal('note' in r3, false, '空 note 数组 ⇒ 键不出现，不是 note: ""');
});

hostTest('R28 判据10：后台出口——detail 尾部拼静默行，开关在结算时刻现读', async () => {
  const conf = confinedCtx();
  conf.ctx.timer.timeout = (callback) => { const h = setTimeout(callback, 0); return () => clearTimeout(h); };
  // 活视图（resolveConfig 的产物是冻结对象，翻转必须走视图——真机上是 loader 原地改写的活 Ref）。
  // owningPreset 与 confinedCtx 会话预设全等（后台结算路径同样过行声明值比对）。
  const current = { ...resolveConfig({ toolName: 'async_run', silentFailureGuard: false, owningPreset: 'dsh-async' }) };
  const view = new Proxy({}, { get: (_target, key) => current[key] });
  const tool = createRunTool(conf.ctx, view);

  const quiet = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet.proc.sandbox = { mode: 'workspace-write' };
  conf.installShellExecute(() => Promise.resolve(quiet.proc));
  const result = await tool.execute({ command: 'node x.mjs 2>&1', description: 'long', yield_ms: 1 }, exec);
  assert.equal(result.status, 'running', '应当让出并返回句柄');

  // 注册时刻关、结算前开：done 钩子在结算时刻现读活视图 ⇒ 必须产出。
  current.silentFailureGuard = true;
  quiet.settle();
  await new Promise((r) => { setTimeout(r, 0); });
  const flippedOn = conf.jobsFake.views().at(-1);
  assert.equal(flippedOn.status, 'completed');
  // 后台 detail 的退出码行是既有键 `exit code: {code}`（text.js 的 detail.exitCode，
  // 无方括号）；带方括号的 `[exit code: N]` 是**前台** render 标记（render.exitCode）。
  // 判据 10 只要求 note 行居尾 + 结算时刻现读，不触碰后台首行既有格式。
  assert.ok(flippedOn.detail.startsWith('exit code: 1\n'), '退出码行在场（detail 首行，后台口径无方括号）');
  const onLines = flippedOn.detail.split('\n');
  assert.equal(onLines.at(-1).includes('No command output is visible'), true, '静默行居 detail 尾部');
  assert.match(flippedOn.detail, /not yet clear whether the command ran/, '结算时刻读到的开关 = 开');

  // 反向：注册时刻开、结算前关 ⇒ 不产出（"下一次生效"对后台作业同样成立）。
  const conf2 = confinedCtx();
  conf2.ctx.timer.timeout = (callback) => { const h = setTimeout(callback, 0); return () => clearTimeout(h); };
  const current2 = { ...resolveConfig({ toolName: 'async_run', silentFailureGuard: true, owningPreset: 'dsh-async' }) };
  const view2 = new Proxy({}, { get: (_target, key) => current2[key] });
  const tool2 = createRunTool(conf2.ctx, view2);
  const quiet2 = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet2.proc.sandbox = { mode: 'workspace-write' };
  conf2.installShellExecute(() => Promise.resolve(quiet2.proc));
  await tool2.execute({ command: 'node x.mjs 2>&1', description: 'long', yield_ms: 1 }, exec);
  current2.silentFailureGuard = false;
  quiet2.settle();
  await new Promise((r) => { setTimeout(r, 0); });
  const flippedOff = conf2.jobsFake.views().at(-1);
  assert.equal(flippedOff.status, 'completed');
  assert.equal(flippedOff.detail.includes('Silent-failure guard:'), false, '结算时刻开关已关 ⇒ 无静默行');
});

hostTest('F3（范围判定·前台）：调用主体不在本包预设 ⇒ 结果诊断不产生（开关开也一样）', async () => {
  // confinedCtx('standard')：sessions.get 命中但 agentPreset 不是本包两预设——
  // guardActiveFor 的实际预设判定不通过，前台 note 不拼静默行（无行声明值时
  // 判定同样关——下一条用例补行声明值比对的三形态）。
  // 专属主体：共享 exec 的同主体批已被前序用例占满（WAIT-ITEMS-01 整条延后
  // 路径带 note＝延后说明，会污染「键都不出现」断言）。
  const conf = confinedCtx('standard');
  const quiet = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet.proc.sandbox = { mode: 'workspace-write' };
  conf.installShellExecute(() => Promise.resolve(quiet.proc));
  const pending = createRunTool(conf.ctx, resolveConfig({ toolName: 'async_run', silentFailureGuard: true }))
    .execute({ command: 'node x.mjs 2>&1', description: 'run node' },
      { agent: fakeAgent('sf-f3front'), callId: 'call_F3f', signal: new AbortController().signal });
  quiet.settle();
  const result = await pending;
  assert.equal('note' in result, false, '非归属主体的前台返回不得拼静默行（键都不出现）');
});

hostTest('F3（范围判定·后台）：结算时刻主体不在本包预设 ⇒ detail 无静默行；服务缺席同样关闭', async () => {
  const conf = confinedCtx('standard');
  conf.ctx.timer.timeout = (callback) => { const h = setTimeout(callback, 0); return () => clearTimeout(h); };
  const quiet = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet.proc.sandbox = { mode: 'workspace-write' };
  conf.installShellExecute(() => Promise.resolve(quiet.proc));
  const result = await createRunTool(conf.ctx, resolveConfig({ toolName: 'async_run', silentFailureGuard: true }))
    .execute({ command: 'node x.mjs 2>&1', description: 'long', yield_ms: 1 }, exec);
  assert.equal(result.status, 'running');
  quiet.settle();
  await new Promise((r) => { setTimeout(r, 0); });
  const view = conf.jobsFake.views().at(-1);
  assert.equal(view.status, 'completed');
  assert.equal(view.detail.includes('Silent-failure guard:'), false, '非归属主体的后台 detail 无静默行');

  // 失效安全方向＝关：sessions 服务整个缺席（无预设可读）——同样不产生诊断。
  const bare = confinedCtx();
  bare.ctx.get = (key) => (key === 'sandboxPolicy' ? { resolve: () => ({ mode: 'workspace-write' }) } : undefined);
  bare.ctx.sessionProjections = undefined;
  bare.ctx.timer.timeout = (callback) => { const h = setTimeout(callback, 0); return () => clearTimeout(h); };
  const quiet3 = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet3.proc.sandbox = { mode: 'workspace-write' };
  bare.installShellExecute(() => Promise.resolve(quiet3.proc));
  await createRunTool(bare.ctx, resolveConfig({ toolName: 'async_run', silentFailureGuard: true }))
    .execute({ command: 'node x.mjs 2>&1', description: 'long', yield_ms: 1 }, exec);
  quiet3.settle();
  await new Promise((r) => { setTimeout(r, 0); });
  const bareView = bare.jobsFake.views().at(-1);
  assert.equal(bareView.status, 'completed');
  assert.equal(bareView.detail.includes('Silent-failure guard:'), false, '服务缺席 ⇒ 范围不可判定 ⇒ 不产生诊断（失效安全＝关）');
});

hostTest('R28 判据11：b 段三条件组合矩阵 + 会话遮蔽投影增删（不复制 c 的纪律文本；PRESET-BIND-01 按名单；PRESET-ISOLATION-02 按会话）', async () => {
  const warnAnchor = /can die silently at process creation/;
  // 归属前提（需求 §6.3＋9.4）：警示段是**三个条件**——执行器在场 × 开关开 ×
  // **读取描述的会话**实际预设 ∈ 当场绑定名单。PRESET-ISOLATION-02 后警示段
  // 不再放共享定义对象（装载期静态文本读不到会话，原行级证据形态是本缺陷）：
  // 共享对象恒基础文本；`warnCapture` 形态由 lib/index.js 的会话遮蔽定义在
  // 每次投影时现算传入（rebuildText 第二参）。
  const owned = { toolName: 'async_run', silentFailureGuard: true };
  // ① 共享描述（构造与执行后都＝基础文本）：三条件即便全成立也不含警示段
  //    ——未绑定会话读共享对象任何时点不见警示（失效安全＝防护关）。
  const on = confinedCtx();
  assert.doesNotMatch(
    createRunTool(on.ctx, resolveConfig({ ...owned })).description,
    warnAnchor, '共享描述＝基础文本（执行器 + 开 + 名单内会话也不拼）');

  // ② 执行不再改写共享描述；会话投影（warnCapture=true）三条件全成立 ⇒ 警示在场。
  const quiet = fakeProc({ text: 'ok', exitCode: 0, status: 'running', autoResolve: false });
  on.installShellExecute(() => Promise.resolve(quiet.proc));
  const live = { ...resolveConfig({ ...owned }) };
  const view = new Proxy({}, { get: (_target, key) => live[key] });
  const tool = buildRunTool(on.ctx, view);
  const pending = tool.execute({ command: 'echo hi', description: 'guard evidence' }, exec);
  quiet.settle();
  const settled = await pending;
  assert.equal(settled.status, 'completed');
  assert.doesNotMatch(tool.description, warnAnchor, '执行后共享描述仍是基础文本（不再就地重建——未绑定会话不泄漏）');
  assert.match(tool.rebuildText(view, true).description, warnAnchor, '会话投影（warnCapture）三条件全成立 ⇒ 警示在场');
  assert.doesNotMatch(tool.rebuildText(view, false).description, warnAnchor, '未绑定会话形态（warnCapture 缺席）⇒ 基础文本');

  // ③ 开关关 / 无执行器 ⇒ 会话投影也不拼（三条件缺一即无——不给走不通的指引）。
  const offCfg = resolveConfig({ ...owned, silentFailureGuard: false });
  const offTool = buildRunTool(confinedCtx().ctx, offCfg);
  assert.doesNotMatch(offTool.rebuildText(offCfg, true).description, warnAnchor, '有执行器 + 关 ⇒ 投影不拼');
  const plainOn = fakeCtx();
  plainOn.installShellExecute(() => Promise.resolve(fakeProc({ text: 'ok' }).proc));
  const plainCfg = resolveConfig({ ...owned });
  const plainTool = buildRunTool(plainOn.ctx, plainCfg);
  assert.doesNotMatch(
    plainTool.rebuildText(plainCfg, true).description,
    warnAnchor, '无执行器 + 开 ⇒ 投影不拼（不给走不通的指引）');
  // b 段不得复制 c 的纪律文本（需求"不复制 c"条款）。
  assert.doesNotMatch(
    tool.rebuildText(view, true).description,
    /Execution discipline for this deployment/, 'b 是紧凑警示段，不是纪律段复制');

  // ④ 活视图翻转（volatile 链的行为差异）：共享对象重刷仍基础文本；投影随
  //    开关与名单翻转增删（遮蔽 getter 每次投影现读——无须重启）。
  const flip = confinedCtx();
  const quietFlip = fakeProc({ text: 'ok', exitCode: 0, status: 'running', autoResolve: false });
  flip.installShellExecute(() => Promise.resolve(quietFlip.proc));
  const current = { ...resolveConfig({ ...owned }) };
  const flipView = new Proxy({}, { get: (_target, key) => current[key] });
  const flipTool = buildRunTool(flip.ctx, flipView);
  assert.match(flipTool.rebuildText(flipView, true).description, warnAnchor, '开 ⇒ 投影在场（翻转基线）');
  current.silentFailureGuard = false;
  refreshToolDescriptions(flipTool, flipView);
  assert.doesNotMatch(flipTool.description, warnAnchor, '翻转关 + refresh ⇒ 共享描述仍基础文本');
  assert.doesNotMatch(flipTool.rebuildText(flipView, true).description, warnAnchor, '翻转关 ⇒ 投影消失（buildToolText 自身的开关条件）');
  current.silentFailureGuard = true;
  refreshToolDescriptions(flipTool, flipView);
  assert.match(flipTool.rebuildText(flipView, true).description, warnAnchor, '翻转开 + refresh ⇒ 投影再现（不重启）');
  // 名单翻转（P11 取消绑定）：会话预设 dsh-async 被移出名单 ⇒ 投影消失。
  //（遮蔽 getter 经 guardPresetFor 活读名单——名单决定 warnCapture 传入值。）
  current.boundPresets = ['dsh-async-create'];
  const { registered: flipShadows } = mountShadow(flip, flipTool, flipView, 'session-1');
  assert.equal(flipShadows.length, 1, '装载后派发 agent/created 注册了一份遮蔽定义');
  assert.doesNotMatch(flipShadows[0].description, warnAnchor, '名单移除会话预设 ⇒ 遮蔽投影消失（名单活读）');
  current.boundPresets = ['dsh-async'];
  assert.match(flipShadows[0].description, warnAnchor, '名单补回 ⇒ 投影再现（下一次现读即生效）');
});

hostTest('F3b（§6.2 归属比对→名单匹配→PRESET-ISOLATION-02 会话遮蔽）：会话预设∉名单 ⇒ 警示与诊断都不产生；∈名单 ⇒ 产生；读取失败 ⇒ 失效安全', async () => {
  const warnAnchor = /can die silently at process creation/;
  // 独立主体（WAIT-ITEMS-01 后首等直付占同主体批条目——与文件头共享 exec 的
  // 既有用例同窗会挤满 10 条配额、首等整条延后，前台诊断不在直付里）：三场景
  // 各取新 agent id（fakeAgent 缺省同名 session-1 会落回同主体批），批从零起，
  // 断言不受前序用例的批占用影响。
  const f3bExec = (id) => ({ agent: fakeAgent(id), callId: 'call_F3b', signal: new AbortController().signal });
  const quiet = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet.proc.sandbox = { mode: 'workspace-write' };
  const owned = { toolName: 'async_run', silentFailureGuard: true, boundPresets: ['dsh-async'] };

  // ① 会话实际预设 dsh-async-create ∉ 名单（名单只收 dsh-async）——结果诊断
  //    不出现；该会话的遮蔽投影也不含警示段（P9 隔离：未选预设的会话不产生
  //    绑定内容）。共享描述恒基础文本。
  const mismatch = confinedCtx('dsh-async-create');
  mismatch.installShellExecute(() => Promise.resolve(quiet.proc));
  const mismatchTool = buildRunTool(mismatch.ctx, resolveConfig({ ...owned }));
  const pending1 = mismatchTool
    .execute({ command: 'node x.mjs 2>&1', description: 'run node' }, f3bExec('f3b-mismatch'));
  quiet.settle();
  const r1 = await pending1;
  assert.equal('note' in r1, false, '会话预设∉名单 ⇒ 前台诊断不拼（键都不出现）');
  assert.doesNotMatch(mismatchTool.description, warnAnchor, '共享描述恒基础文本（不随执行变化）');
  const mismatchView = resolveConfig({ ...owned });
  const mismatchShadow = mountShadow(mismatch, mismatchTool, mismatchView, 'session-1');
  assert.equal(mismatchShadow.registered.length, 1, '遮蔽定义已注册到 Agent 作用域');
  assert.doesNotMatch(mismatchShadow.registered[0].description,
    warnAnchor, '会话预设∉名单 ⇒ 遮蔽投影不含警示（guardPresetFor 判 null）');

  // ② 会话实际预设 dsh-async ∈ 名单 ⇒ 诊断产生；绑定会话的遮蔽投影**首次
  //    投影即在場**（不须先执行——原行级证据形态在装载后首执行前缺席，是
  //    PRESET-ISOLATION-02 修正的缺陷形态）。
  const match = confinedCtx('dsh-async');
  const quiet2 = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet2.proc.sandbox = { mode: 'workspace-write' };
  match.installShellExecute(() => Promise.resolve(quiet2.proc));
  const matchTool = buildRunTool(match.ctx, resolveConfig({ ...owned }));
  const matchView = resolveConfig({ ...owned });
  const matchShadow = mountShadow(match, matchTool, matchView, 'session-1');
  assert.match(matchShadow.registered[0].description,
    warnAnchor, '绑定会话 ⇒ 首次投影警示在场（未执行也在场）');
  const pending2 = matchTool
    .execute({ command: 'node x.mjs 2>&1', description: 'run node' }, f3bExec('f3b-match'));
  quiet2.settle();
  const r2 = await pending2;
  assert.match(r2.note, /No command output is visible/, '会话预设∈名单 ⇒ 前台诊断在场');
  assert.doesNotMatch(matchTool.description, warnAnchor, '执行后共享描述仍基础文本');

  // ③ 读取失败（stateOf 抛错）⇒ 失效安全＝关：诊断不产生；遮蔽 getter 退基础
  //    文本、不外抛（created 监听器失败会被宿主按 reject 处理，任何故障都不得
  //    放大成会话不可用）。
  const broken = confinedCtx('dsh-async');
  broken.ctx.sessionProjections = { stateOf() { throw new Error('projection read failed'); } };
  const quiet3 = fakeProc({ text: '', exitCode: 1, status: 'running', autoResolve: false });
  quiet3.proc.sandbox = { mode: 'workspace-write' };
  broken.installShellExecute(() => Promise.resolve(quiet3.proc));
  const brokenTool = buildRunTool(broken.ctx, resolveConfig({ ...owned }));
  const pending3 = brokenTool
    .execute({ command: 'node x.mjs 2>&1', description: 'run node' }, f3bExec('f3b-broken'));
  quiet3.settle();
  const r3 = await pending3;
  assert.equal('note' in r3, false, '读取失败 ⇒ 不产生诊断（失效安全＝关）');
  const brokenShadow = mountShadow(broken, brokenTool, resolveConfig({ ...owned }), 'session-1');
  let projected = '';
  try {
    projected = brokenShadow.registered[0].description;
  } catch (error) {
    assert.fail(`遮蔽投影不得外抛（读取失败走基础文本）：${String(error?.message ?? error)}`);
  }
  assert.doesNotMatch(projected, warnAnchor, '读取失败 ⇒ 投影退基础文本（失效安全＝关）');
});

hostTest('R28 判据12：c 段经 ctx.inject 注册 systemPrompt（预设过滤经 ctx.get 现读），文本每次组稿现读快照', () => {
  const f = fakeCtx();
  const injectFns = new Map();
  const injectLists = [];
  const effects = [];
  // fakeCtx 没有 inject/effect——宿主侧接线在此补（先例：T12 对 settings.js 的补法）。
  // applyHostHalf 注册**两个**子 scope：c 段纪律与执行纪律 section 共用第一个
  // systemPrompt 子 scope（c 段 context 与执行纪律 section 都只等 systemPrompt，
  // 预设过滤两服务经 ctx.get 现读——依赖范围收窄，sessions 缺席不再拦住注册；
  // section 行为矩阵见下一条用例）；ask 接线另立。
  f.ctx.inject = (list, fn) => { injectLists.push(list); injectFns.set(list.join(','), fn); };
  f.ctx.effect = (dispose) => { effects.push(dispose); };
  // text 内现读（`ctx.get('sessions')` / `ctx.get('sessionProjections')`）的桩：
  // 按用例改写两服务的返回（get 键 = 组稿目标 agent id，真实 dsh-session 语义）。
  let sessionsService = { get: () => ({ id: 'session-1' }) };
  let projectionService = { stateOf: () => 'dsh-async' };
  f.ctx.get = (key) => {
    if (key === 'sessions') return sessionsService;
    if (key === 'sessionProjections') return projectionService;
    return undefined;
  };
  applyHostHalf(f.ctx, resolveConfig({ silentFailureGuard: false }));
  assert.equal(effects.length, 3, '快照源 + 设置状态服务 + R30 ask 接线三个处置器挂到 ctx.effect');
  // remoteAccess 子 scope（round-3 ASK-SUBMISSION-SCOPE-01 能力检查）：运行时
  // 动态读部署侧授权配置标识，与三服务 fiber 相互独立（缺席不拦 ask 接线激活）。
  assert.deepEqual(injectLists, [['systemPrompt'], ['remoteAccess', 'typertGateway', 'typert'], ['sessions', 'sessionProjections', 'agents']],
    '纪律段（context＋section）只等 systemPrompt（预设过滤经 ctx.get 现读，不进等待名单）；ask 能力检查另立 remoteAccess 子 scope；R30 ask 接线另立三服务子 scope');

  const entry = {};
  const sectionEntry = {};
  const assembly = { agent: { id: 'session-1' } };
  injectFns.get('systemPrompt')({
    systemPrompt: {
      context: (e) => { Object.assign(entry, e); },
      section: (e) => { Object.assign(sectionEntry, e); }
    }
  });
  assert.equal(entry.name, 'async-tools:discipline', '段名命名空间化（sandbox:policy 成例）');
  assert.equal(entry.order, 130, '段序 130（内置三名的 110/115/120 之后）');
  assert.equal(typeof entry.text, 'function', 'text 是函数——每次组稿现求');
  // 同一回调注册的执行纪律 section（形状级；行为矩阵在下一条用例）。
  assert.equal(sectionEntry.name, 'async-tools:agent-discipline', 'section 名命名空间化（persona 前缀档之后的紧邻档）');
  assert.equal(sectionEntry.order, 500, 'section 段序 500（宿主段序表 persona 档 0 之后的首个档值）');
  assert.equal(typeof sectionEntry.text, 'function', 'section text 是函数——每次组稿现求');

  // 关：首播快照就是关 ⇒ 空串（段本体不注销，渲染层过滤空串段）。
  assert.equal(entry.text(assembly), '', '快照 guard=false ⇒ 空串');
  // 快照缺席（宿主行卸载后）⇒ 失效安全方向 = 关，不抛错。
  clearSnapshot();
  assert.equal(entry.text(assembly), '', '快照缺席 ⇒ 空串，不抛');
  // 预设过滤（需求 §6.3）：目标会话不在本包两预设之列 ⇒ 空串（标准/评审链不吃纪律段）。
  seedSnapshot(resolveConfig({ silentFailureGuard: true, agentLang: 'en' }));
  projectionService = { stateOf: () => 'standard' };
  assert.equal(entry.text(assembly), '', '预设 standard ⇒ 空串（c 段只对本包两预设生效）');
  // sessions/sessionProjections 缺席 ⇒ 空串（服务缺席不再拦注册，段仍失效安全=关）。
  projectionService = { stateOf: () => 'dsh-async' };
  sessionsService = undefined;
  assert.equal(entry.text(assembly), '', 'sessions 服务缺席 ⇒ 空串（现读路径，失效安全=关）');
  sessionsService = { get: () => ({ id: 'session-1' }) };
  projectionService = undefined;
  assert.equal(entry.text(assembly), '', 'sessionProjections 服务缺席 ⇒ 空串（现读路径，失效安全=关）');
  projectionService = { stateOf: () => 'dsh-async' };
  // 开 + en：E2E 逐字锚句必须与词典键一致。
  seedSnapshot(resolveConfig({ silentFailureGuard: true, agentLang: 'en' }));
  const en = entry.text(assembly);
  assert.equal(en, t('en', 'discipline.block'), 'en 段文本 = 词典键逐字（真机验收锚句同源）');
  assert.match(en, /Empty output alone proves neither reading/);
  assert.match(en, /exit code 0 means a legitimately empty output/, '第一步核实：退出码 0＝合法空输出');
  assert.match(en, /probe the execution channel with a separate, harmless command/, '第二步：独立探针查通道');
  assert.match(en, /killed at process creation/, '击杀形态仍描述（作为可能性之一）');
  assert.match(en, /4294967295/, '杀软击杀隐藏 PowerShell 的判别特征在场（退出码 4294967295）');
  assert.match(en, /-Width/, '杀软纪律：改写法在场（-Width／经变量传值）');
  // 开 + zh：agentLang 现行档决定语言。
  seedSnapshot(resolveConfig({ silentFailureGuard: true, agentLang: 'zh' }));
  const zh = entry.text(assembly);
  assert.equal(zh, t('zh', 'discipline.block'), 'zh 段文本 = 词典键逐字');
  assert.match(zh, /空输出本身不证明任何一种解释/);
  assert.match(zh, /退出码 0＝合法空输出/, 'zh 第一步核实锚');
  assert.match(zh, /不带捕获形的探针命令/, 'zh 第二步探针锚');
  assert.match(zh, /进程创建层被杀/);
  assert.match(zh, /4294967295/);
  // 复位模块级快照（test:inproc 下共享单例，不得泄漏到其它套件）。
  clearSnapshot();
});

hostTest('执行纪律 section：语言档现读 agentLang、变体按目标预设、不受开关控制、失效安全空串（设计 §3.6）', () => {
  const f = fakeCtx();
  const injectFns = new Map();
  f.ctx.inject = (list, fn) => { injectFns.set(list.join(','), fn); };
  f.ctx.effect = () => {};
  let sessionsService = { get: () => ({ id: 'session-1' }) };
  let projectionService = { stateOf: () => 'dsh-async' };
  f.ctx.get = (key) => {
    if (key === 'sessions') return sessionsService;
    if (key === 'sessionProjections') return projectionService;
    return undefined;
  };
  applyHostHalf(f.ctx, resolveConfig({ silentFailureGuard: false }));
  const entry = {};
  injectFns.get('systemPrompt')({
    systemPrompt: { context: () => {}, section: (e) => { Object.assign(entry, e); } }
  });
  const assembly = { agent: { id: 'session-1' } };

  // 快照缺席（宿主行卸载后）⇒ 空串，不抛错（失效安全方向 = 段不出现）。
  // applyHostHalf 装载时已播首份快照——先清掉再验缺席形态。
  clearSnapshot();
  assert.equal(entry.text(assembly), '', '快照缺席 ⇒ 空串');
  // 常驻纪律：不受 silentFailureGuard 控制（该开关只管 c 防线）——开关关仍然注入。
  seedSnapshot(resolveConfig({ silentFailureGuard: false, agentLang: 'en' }));
  const en = entry.text(assembly);
  assert.equal(en, t('en', 'discipline.preset.dsh-async'), 'en 档文本 = 词典键逐字（与验收锚句同源）');
  assert.match(en, /async_agent is the ONLY delegation entry/);
  assert.match(en, /never pass run_in_background: false/, 'dsh-async 变体的前台委托禁句在场');
  // 变体按目标会话的实际预设：create 档换差异句。
  projectionService = { stateOf: () => 'dsh-async-create' };
  const createEn = entry.text(assembly);
  assert.equal(createEn, t('en', 'discipline.preset.dsh-async-create'), 'create 变体 = 对应词典键逐字');
  assert.match(createEn, /do not call them/, 'create 变体的「已禁用、不要调用」句在场');
  assert.doesNotMatch(createEn, /run_in_background: false/, 'create 变体不含 dsh-async 档的前台禁句');
  // zh 档：agentLang 现行档决定语言（需求 §5.3：中文档同样完整）。
  seedSnapshot(resolveConfig({ silentFailureGuard: true, agentLang: 'zh' }));
  const zh = entry.text(assembly);
  assert.equal(zh, t('zh', 'discipline.preset.dsh-async-create'), 'zh 档文本 = 词典键逐字');
  assert.match(zh, /唯一的委托入口/);
  assert.match(zh, /不要调用/);
  // 非名单预设 / 无 agent / 两服务缺席 ⇒ 空串。
  projectionService = { stateOf: () => 'standard' };
  assert.equal(entry.text(assembly), '', '名单外预设会话 ⇒ 空串（段只对名单内预设生效）');
  projectionService = { stateOf: () => 'dsh-async' };
  assert.equal(entry.text({}), '', '无 agent 的组稿 ⇒ 空串');
  sessionsService = undefined;
  assert.equal(entry.text(assembly), '', 'sessions 服务缺席 ⇒ 空串');
  sessionsService = { get: () => ({ id: 'session-1' }) };
  projectionService = undefined;
  assert.equal(entry.text(assembly), '', 'sessionProjections 服务缺席 ⇒ 空串');
  // 复位模块级快照。
  clearSnapshot();
});

hostTest('P14（PRESET-BIND-01）：纪律变体按名单选择——两内置→专用变体；其余→通用变体；通用变体两语无禁句', () => {
  const f = fakeCtx();
  const injectFns = new Map();
  f.ctx.inject = (list, fn) => { injectFns.set(list.join(','), fn); };
  f.ctx.effect = () => {};
  let projectionService = { stateOf: () => 'rwkv' };
  f.ctx.get = (key) => {
    if (key === 'sessions') return { get: () => ({ id: 'session-1' }) };
    if (key === 'sessionProjections') return projectionService;
    return undefined;
  };
  applyHostHalf(f.ctx, resolveConfig({ agentLang: 'en' }));
  const entry = {};
  injectFns.get('systemPrompt')({
    systemPrompt: { context: () => {}, section: (e) => { Object.assign(entry, e); } }
  });
  const assembly = { agent: { id: 'session-1' } };
  try {
    // 名单含自建预设（rwkv）→ 通用变体（P8：组稿纪律对名单内自建预设生效）。
    seedSnapshot(resolveConfig({ agentLang: 'en', boundPresets: ['rwkv'] }));
    const genericEn = entry.text(assembly);
    assert.equal(genericEn, t('en', 'discipline.preset.generic'), '名单内自建预设 → 通用变体（词典键逐字）');
    assert.match(genericEn, /Commands started with async_run run asynchronously/, '首句是条件形（经 async_run 启动）');
    // 名单含两内置 → 专用变体（变体可用集合 DISCIPLINE_PRESET_VARIANTS 决定，
    // t() 缺键即抛——不能靠缺键回退）。
    seedSnapshot(resolveConfig({ agentLang: 'en', boundPresets: ['dsh-async', 'rwkv'] }));
    projectionService = { stateOf: () => 'dsh-async' };
    assert.equal(entry.text(assembly), t('en', 'discipline.preset.dsh-async'), '内置预设（名单内）→ 专用变体');
    projectionService = { stateOf: () => 'rwkv' };
    assert.equal(entry.text(assembly), t('en', 'discipline.preset.generic'), '同一名单内的自建预设 → 仍通用变体');
    // 名单不含会话预设 → 空串（P9 隔离）。
    seedSnapshot(resolveConfig({ agentLang: 'en', boundPresets: ['dsh-async'] }));
    assert.equal(entry.text(assembly), '', '名单不含 rwkv → 该会话无纪律段');
    // 禁句扫描（需求 9.4.1「不真实声明」）：通用变体不得含「已禁用」类组合事实
    // 断言与「本部署异步执行」类部署级总起断言——自建预设可保留同步 shell 或
    // 不挂本包工具，那两类断言在其中不真实（表驱动，两语同扫）。
    const forbidden = [
      /This deployment runs commands/i, /本部署异步执行/,
      /subagent[a-z_/ ]* (tools )?(are|is) disabled/i, /已禁用/,
      /disabled here/i, /do not call them/i, /不要调用/
    ];
    seedSnapshot(resolveConfig({ agentLang: 'en', boundPresets: ['rwkv'] }));
    for (const pattern of forbidden) {
      assert.doesNotMatch(entry.text(assembly), pattern, `通用变体（en）不含禁句 ${pattern}`);
    }
    seedSnapshot(resolveConfig({ agentLang: 'zh', boundPresets: ['rwkv'] }));
    for (const pattern of forbidden) {
      assert.doesNotMatch(entry.text(assembly), pattern, `通用变体（zh）不含禁句 ${pattern}`);
    }
    const genericZh = entry.text(assembly);
    assert.match(genericZh, /经 async_run 启动的命令按异步方式执行/, 'zh 首句同为条件形');
    assert.match(genericZh, /不以前台方式阻塞等待委托结果/, '委托规则是指令式（非事实式声明）');
  } finally {
    clearSnapshot();
  }
});

hostTest('A-F13 回归（PRESET-ISOLATION-02）：警示段按会话隔离——共享对象不被执行改写；绑定会话经遮蔽看到；未绑定会话任何时点看不到', async () => {
  const warnAnchor = /can die silently at process creation/;
  // 组合 P（会话预设 dsh-async ∈ 默认名单）：执行不改写共享描述（原行级证据
  // 形态经执行就地重建——共享对象随执行变化，是本缺陷的载体）。
  const p = confinedCtx('dsh-async');
  const quietP = fakeProc({ text: 'ok', exitCode: 0, status: 'running', autoResolve: false });
  p.installShellExecute(() => Promise.resolve(quietP.proc));
  const pLive = { ...resolveConfig({ toolName: 'async_run', silentFailureGuard: true, owningPreset: 'dsh-async' }) };
  const pView = new Proxy({}, { get: (_t, k) => pLive[k] });
  const pTool = buildRunTool(p.ctx, pView);
  const pRun = pTool.execute({ command: 'echo p', description: 'p' }, exec);
  quietP.settle();
  await pRun;
  assert.doesNotMatch(pTool.description, warnAnchor, 'P 行执行后共享描述仍是基础文本（不再就地重建）');
  // 组合 Q（会话预设 av0408-custom ∉ 名单）：同一工具实现的未选预设会话。
  const q = confinedCtx('av0408-custom');
  const qLive = { ...resolveConfig({ toolName: 'async_run', silentFailureGuard: true, owningPreset: 'dsh-async' }) };
  const qView = new Proxy({}, { get: (_t, k) => qLive[k] });
  const qTool = buildRunTool(q.ctx, qView);
  // volatile 提交触发 refresh-bus 全行刷新：共享描述两侧都仍基础文本（原缺陷：
  // 按预设全局共享证据时，Q 行在全行刷新后吃到 P 行核得的证据 ⇒ 警示泄漏）。
  refreshToolDescriptions(pTool, pView);
  refreshToolDescriptions(qTool, qView);
  assert.doesNotMatch(qTool.description, warnAnchor, '全行刷新后 Q 行共享描述仍基础文本');
  assert.doesNotMatch(pTool.description, warnAnchor, 'P 行共享描述恒基础文本');
  // 会话遮蔽：P 会话（dsh-async）看到警示；Q 会话（av0408-custom）看不到——
  // 包括 P 执行并全行刷新之后的投影（跨会话不泄漏）。
  const pShadow = mountShadow(p, pTool, pView, 'agent-p');
  assert.equal(pShadow.registered.length, 1, 'P 会话遮蔽已注册');
  assert.match(pShadow.registered[0].description, warnAnchor, 'P 会话投影 ⇒ 警示在场');
  const qShadow = mountShadow(q, qTool, qView, 'agent-q');
  assert.equal(qShadow.registered.length, 1, 'Q 会话遮蔽已注册');
  assert.doesNotMatch(qShadow.registered[0].description, warnAnchor, 'Q 会话投影 ⇒ 警示缺席（P 的执行与刷新不泄漏到 Q）');
  // Q 自身执行（会话预设∉名单）⇒ 两侧仍不变。
  const quietQ = fakeProc({ text: 'ok', exitCode: 0, status: 'running', autoResolve: false });
  q.installShellExecute(() => Promise.resolve(quietQ.proc));
  const qRun = qTool.execute({ command: 'echo q', description: 'q' }, exec);
  quietQ.settle();
  await qRun;
  assert.doesNotMatch(qShadow.registered[0].description, warnAnchor, 'Q 自身执行后其投影仍缺席');
  assert.match(pShadow.registered[0].description, warnAnchor, 'P 侧不受影响');
});

hostTest('会话遮蔽机理（PRESET-ISOLATION-02）：注册/撤销双持有、多行同实例去重、注册失败降级、共享引用不复制', () => {
  const warnAnchor = /can die silently at process creation/;
  const row = confinedCtx('dsh-async');
  const live = { ...resolveConfig({ toolName: 'async_run', silentFailureGuard: true }) };
  const view = new Proxy({}, { get: (_t, k) => live[k] });
  const tool = buildRunTool(row.ctx, view);

  // ① 注册 + Agent 侧 effect（世代回收持有）与行侧 off（行卸载撤销）双持有。
  // 注意：同一行上每个安装器的监听都会收到同一 created 事件（祖先路由语义），
  // 逐段验证前先摘掉上一段的监听，避免两份监听叠加注册。
  const mounted = mountShadow(row, tool, view, 'session-1');
  assert.equal(mounted.registered.length, 1, 'agent/created ⇒ 注册一份遮蔽定义');
  assert.equal(mounted.effects.length, 1, 'Agent 侧 effect 挂撤销（随 Agent 世代回收）');
  assert.match(mounted.registered[0].description, warnAnchor, '投影现算 ⇒ 警示在场');
  // Agent 世代结束（effect 撤销）：effect 回调即撤销器返回函数（cordis
  // `ctx.effect(() => dispose)` 形态），先调回调再调其返回的撤销器；撤销幂等。
  const agentEffect = mounted.effects[0];
  const agentDispose = agentEffect();
  agentDispose();
  assert.equal(mounted.registered.length, 0, 'Agent 结束 ⇒ 遮蔽注销');
  agentDispose();
  assert.equal(mounted.registered.length, 0, '撤销幂等（重复调用安全）');
  mounted.off();
  // 行卸载：off 撤销在世 Agent 的遮蔽 + 摘监听（新 Agent 不再挂）。
  const mounted2 = mountShadow(row, tool, view, 'session-2');
  mounted2.off();
  assert.equal(mounted2.registered.length, 0, '行卸载 ⇒ 在世 Agent 的遮蔽撤销');
  row.emit('agent/created', { agent: { id: 'session-3', ctx: { tools: { register(def) { mounted2.registered.push(def); return () => {}; } }, effect() {} } } });
  assert.equal(mounted2.registered.length, 0, '行卸载后监听已摘（新 Agent 不再挂）');

  // ② 多行同模块实例去重（WeakSet 按模块实例）：**同一 Agent 对象**的事件被
  //    两行的监听先后收到（祖先路由的语义形态）——只有先到的一行注册。
  const row2 = confinedCtx('dsh-async');
  const tool2 = buildRunTool(row2.ctx, view);
  const seen = [];
  const collector = (def) => {
    seen.push(def);
    return () => { const index = seen.indexOf(def); if (index >= 0) seen.splice(index, 1); };
  };
  const first = { off: mountShadowInstaller(row.ctx, tool, view, 'async_run') };
  const second = { off: mountShadowInstaller(row2.ctx, tool2, view, 'async_run') };
  const agentDup = { id: 'agent-dup', ctx: { tools: { register: collector }, effect() {} } };
  row.emit('agent/created', { agent: agentDup });
  assert.equal(seen.length, 1, '先到的行注册一份');
  row2.emit('agent/created', { agent: agentDup });
  assert.equal(seen.length, 1, '同一 Agent 对象再到第二行不重复注册（模块级去重）');
  first.off();
  second.off();

  // ③ 注册失败（同层重名等）⇒ warn 降级：不外抛（created 监听器失败会被宿主
  //    按 reject 处理）、WeakSet 回退（同一 Agent 的后续监听可再注册）、共享
  //    定义不受影响。
  const failing = confinedCtx('dsh-async');
  const failingTool = buildRunTool(failing.ctx, view);
  const holder = { registered: [] };
  let failOnce = true;
  const offFailing = mountShadowInstaller(failing.ctx, failingTool, view, 'async_run');
  const agentF = {
    id: 'session-9',
    ctx: {
      tools: {
        register(def) {
          if (failOnce) {
            failOnce = false;
            throw new Error('duplicate name in scope');
          }
          holder.registered.push(def);
          return () => {
            const index = holder.registered.indexOf(def);
            if (index >= 0) holder.registered.splice(index, 1);
          };
        }
      },
      effect() {}
    }
  };
  failing.emit('agent/created', { agent: agentF });
  assert.equal(holder.registered.length, 0, '注册失败 ⇒ 无遮蔽（降级为共享基础文本）');
  assert.ok(failing.logs.some(([level]) => level === 'warn'), '注册失败 ⇒ warn 日志（不外抛）');
  // WeakSet 已回退：同一 Agent 对象再经另一行的监听 ⇒ 可再注册。
  const row3 = confinedCtx('dsh-async');
  const offRow3 = mountShadowInstaller(row3.ctx, failingTool, view, 'async_run');
  row3.emit('agent/created', { agent: agentF });
  assert.equal(holder.registered.length, 1, 'WeakSet 已回退 ⇒ 同一 Agent 的后续监听可再注册');
  offFailing();
  offRow3();

  // ④ 共享引用不复制：遮蔽与共享实现同一 execute/parameters/output 对象，
  //    设置就地刷新对投影同样生效；共享对象任何时点不被投影改写。
  const mounted4 = mountShadow(row, tool, view, 'session-4');
  const shadow = mounted4.registered[0];
  assert.equal(shadow.execute, tool.execute, 'execute 同一引用（行为一致）');
  assert.equal(shadow.parameters, tool.parameters, 'parameters 同一引用（就地刷新对投影生效）');
  assert.equal(shadow.output, tool.output, 'output 同一引用');
  live.silentFailureGuard = false;
  refreshToolDescriptions(tool, view);
  assert.doesNotMatch(shadow.description, warnAnchor, '开关翻关 ⇒ 下一次投影即无警示（getter 现读活视图）');
  assert.doesNotMatch(tool.description, warnAnchor, '共享对象恒基础文本');
  live.silentFailureGuard = true;
  assert.match(shadow.description, warnAnchor, '开关补开 ⇒ 下一次投影恢复');
  // 并发投影（同时多次读 getter）互不干扰。
  const reads = [shadow.description, shadow.description, shadow.description];
  assert.ok(reads.every((text) => warnAnchor.test(text)), '并发投影结果一致');
  mounted4.off();
});

// 真实宿主收集层形态：不用 fakeCtx 假件，直接装载真实 cordis Context 与真实
// SystemPrompt 服务（宿主锚缺席的离线形态整条自跳过，与 hostTest 同一契约）。
const realLayerTest = await hostTestFor('@deepseek-ai/cordis', '@deepseek-ai/dsh-system-prompt');
realLayerTest('A-F12 回归：c 段注册落在宿主组稿会收集的 global 层，assemble 端到端可见', async () => {
  const { Context, Service } = await import('@deepseek-ai/cordis');
  const { SystemPrompt, renderContextSections, joinContextSections, renderPrompt } = await import('@deepseek-ai/dsh-system-prompt');
  const ctx = new Context();
  const fibers = [ctx.plugin(SystemPrompt)];
  await new Promise((r) => { setTimeout(r, 20); });
  // sessions/sessionProjections 完全缺席：c 段注册不被缺席拦住——依赖范围只锁
  // systemPrompt（组稿必需服务），预设过滤两服务经 ctx.get 在 text 内现读。
  applyHostHalf(ctx, resolveConfig({ silentFailureGuard: true, agentLang: 'en' }));
  await new Promise((r) => { setTimeout(r, 20); });
  const layers = ctx.systemPrompt.layers;
  assert.ok(layers.global.contexts.has('async-tools:discipline'),
    '注册发生在 global 层——宿主收集链（assemble 的 layers.merge(scope) 无条件含 global 层）会收到它');
  // 端到端：装载最小真形服务（真实 cordis Service 子类；get 键 = agent id，
  // 真实 dsh-session 的 SessionsService.get(id) 同语义）后 assemble 收集与求值。
  const presetById = new Map([['session-1', 'dsh-async'], ['session-2', 'standard']]);
  class SessionsProbe extends Service {
    constructor(c) { super(c, 'sessions'); }
    get(id) { return presetById.has(id) ? { id } : undefined; }
  }
  class ProjectionProbe extends Service {
    constructor(c) { super(c, 'sessionProjections'); }
    stateOf(session, key) { return key === 'agentPreset' ? presetById.get(session.id) : undefined; }
  }
  fibers.push(ctx.plugin(SessionsProbe), ctx.plugin(ProjectionProbe));
  await new Promise((r) => { setTimeout(r, 20); });
  const ownAgent = { id: 'session-1', session: 'session-1' };
  const otherAgent = { id: 'session-2', session: 'session-2' };
  const own = await ctx.systemPrompt.assemble({ agent: ownAgent, scope: ownAgent });
  const disciplineOwn = own.contexts.find((c) => c.name === 'async-tools:discipline');
  assert.notEqual(disciplineOwn, undefined, 'assemble({agent, scope}) 收集到纪律段 context');
  assert.match(String(disciplineOwn.text), /probe the execution channel with a separate, harmless command/,
    '本包预设会话：text 现求得纪律文本（en 锚在场）');
  const other = await ctx.systemPrompt.assemble({ agent: otherAgent, scope: otherAgent });
  const disciplineOther = other.contexts.find((c) => c.name === 'async-tools:discipline');
  assert.notEqual(disciplineOther, undefined, 'context 收集恒在场（注册不随目标会话变化）');
  assert.equal(String(disciplineOther.text), '', '其他预设会话：text 空串（渲染层过滤空段）');
  // 开关关 ⇒ 空串（失效安全方向 = 关）。
  seedSnapshot(resolveConfig({ silentFailureGuard: false, agentLang: 'en' }));
  const off = await ctx.systemPrompt.assemble({ agent: ownAgent, scope: ownAgent });
  assert.equal(String(off.contexts.find((c) => c.name === 'async-tools:discipline').text), '', '开关关 ⇒ 空串');
  // ── 渲染层双线 ──────────────────────────────────────────────────
  // 0.2.x 组稿是双线：sections 经 `renderPrompt` 进 system prompt（system/message
  // 事件的采样位置）；contexts 经 `renderContextSections`+`joinContextSections` 产出
  // 「Current runtime context.」快照、由 `dsh-agent-loop` 的 preStep 作为**消息**
  // 追加进 step 消息流（`lib/index.js` 的 preStep：`[...claimed, context]`）——
  // **不进 system prompt 文本**。纪律段是 context：模型可见位置在快照线；只采样
  // system 消息的验证装置对它天然失明。这里用真实渲染函数把两条线各锁一遍。
  seedSnapshot(resolveConfig({ silentFailureGuard: true, agentLang: 'en' }));
  const onAgain = await ctx.systemPrompt.assemble({ agent: ownAgent, scope: ownAgent });
  const snapshotText = joinContextSections(renderContextSections(onAgain));
  assert.ok(snapshotText.startsWith('Current runtime context.'),
    'contexts 线的快照头（宿主 joinContextSections 的固定标题）');
  assert.match(snapshotText, /Execution discipline for this deployment/,
    '模型可见位置：快照线含纪律段（开 + 本包预设）');
  assert.match(snapshotText, /probe the execution channel with a separate, harmless command/, '快照线含 en 锚');
  const promptText = renderPrompt(onAgain);
  assert.doesNotMatch(promptText, /Execution discipline for this deployment/,
    'sections 线（system prompt 采样位置）**不含**纪律段——它是 context，双线各归其位');
  // services 后就位的读取路径（真实 provide→notify 唤醒不参与——ctx.get 现读）。
  clearSnapshot();
  for (const fiber of [...fibers].reverse()) await fiber.dispose();
});

realLayerTest('执行纪律 section：注册落在宿主组稿会收集的 global 层，assemble 端到端可见且双线各归其位（设计 §3.6）', async () => {
  const { Context, Service } = await import('@deepseek-ai/cordis');
  const { SystemPrompt, renderPrompt, renderContextSections, joinContextSections } = await import('@deepseek-ai/dsh-system-prompt');
  const ctx = new Context();
  const fibers = [ctx.plugin(SystemPrompt)];
  await new Promise((r) => { setTimeout(r, 20); });
  // 开关关着装——执行纪律是常驻纪律，不受 silentFailureGuard 控制（对照 c 防线）。
  applyHostHalf(ctx, resolveConfig({ silentFailureGuard: false, agentLang: 'en' }));
  await new Promise((r) => { setTimeout(r, 20); });
  assert.ok(ctx.systemPrompt.layers.global.sections.has('async-tools:agent-discipline'),
    'section 注册发生在 global 层——宿主收集链（assemble 的 layers.merge(scope) 无条件含 global 层）会收到它');
  const presetById = new Map([['session-1', 'dsh-async'], ['session-2', 'standard']]);
  class SessionsProbe extends Service {
    constructor(c) { super(c, 'sessions'); }
    get(id) { return presetById.has(id) ? { id } : undefined; }
  }
  class ProjectionProbe extends Service {
    constructor(c) { super(c, 'sessionProjections'); }
    stateOf(session, key) { return key === 'agentPreset' ? presetById.get(session.id) : undefined; }
  }
  fibers.push(ctx.plugin(SessionsProbe), ctx.plugin(ProjectionProbe));
  await new Promise((r) => { setTimeout(r, 20); });
  const ownAgent = { id: 'session-1', session: 'session-1' };
  const otherAgent = { id: 'session-2', session: 'session-2' };
  const own = await ctx.systemPrompt.assemble({ agent: ownAgent, scope: ownAgent });
  const sectionOwn = own.sections.find((s) => s.name === 'async-tools:agent-discipline');
  assert.notEqual(sectionOwn, undefined, 'assemble({agent, scope}) 收集到执行纪律 section');
  assert.equal(String(sectionOwn.text), t('en', 'discipline.preset.dsh-async'),
    '本包预设会话：text 现求得 en 档词典键逐字（开关关仍在——常驻纪律）');
  const other = await ctx.systemPrompt.assemble({ agent: otherAgent, scope: otherAgent });
  const sectionOther = other.sections.find((s) => s.name === 'async-tools:agent-discipline');
  assert.notEqual(sectionOther, undefined, 'section 收集恒在场（注册不随目标会话变化）');
  assert.equal(String(sectionOther.text), '', '其他预设会话：text 空串（渲染层过滤空段）');
  // ── 渲染层双线（与 c 防线对照：section 进 system prompt 正文，不进快照消息）──
  const promptText = renderPrompt(own);
  assert.match(promptText, /This deployment runs commands ASYNCHRONOUSLY/,
    '模型可见位置：system prompt 正文含执行纪律段（开关关 + 本包预设）');
  assert.match(promptText, /never pass run_in_background: false/, '正文含 dsh-async 档前台委托禁句');
  const promptOther = renderPrompt(other);
  assert.doesNotMatch(promptOther, /This deployment runs commands ASYNCHRONOUSLY/,
    '其他预设会话：正文不含执行纪律段（空串段被渲染层过滤）');
  const snapshotText = joinContextSections(renderContextSections(own));
  assert.doesNotMatch(snapshotText, /This deployment runs commands ASYNCHRONOUSLY/,
    'contexts 快照线不含执行纪律段——section 只进 system prompt 正文（双线各归其位）');
  // zh 档现读：换快照语言，同一段换中文（语言档由 agentLang 管理，需求 §5.3）。
  seedSnapshot(resolveConfig({ silentFailureGuard: false, agentLang: 'zh' }));
  const zhOwn = await ctx.systemPrompt.assemble({ agent: ownAgent, scope: ownAgent });
  assert.match(renderPrompt(zhOwn), /唯一的委托入口/, 'zh 档现读：正文含中文锚');
  clearSnapshot();
  for (const fiber of [...fibers].reverse()) await fiber.dispose();
});

test('R28 判据13：设置界面 21 字段逐项在场 + flag spec 矩阵 + resolveConfig 归一', async () => {
  // —— 键集身份核对：21 字段＝预算 10 + 语言 2 + 开关 2 + 展示 3 + 提问 3 + 绑定 1
  //（键集不变）；FIELDS 顺序改按设计 §5.3 七组渐进披露序（presets → ask〔含
  //    askTimes 子组〕→ budget → agentContent → goalContinuation → advanced → lang）
  //    ——设置页字段序、spec 序、组标记「按 FIELDS 序找首个问题」都吃这份顺序。
  const expectedKeys = [...PRESET_FIELD_KEYS, FLAG_FIELD_KEYS[1], ...ASK_FIELD_KEYS.slice(2), ...ASK_FIELD_KEYS.slice(0, 2),
    BUDGET_FIELD_KEYS[0], BUDGET_FIELD_KEYS[1], BUDGET_FIELD_KEYS[2],
    BUDGET_FIELD_KEYS[4], BUDGET_FIELD_KEYS[5], BUDGET_FIELD_KEYS[3], BUDGET_FIELD_KEYS[6],
    'maxResultChars', ...DISPLAY_FIELD_KEYS, GOAL_FIELD_KEYS[0],
    'subagentProvider', 'jobKind', ...FLAG_FIELD_KEYS.slice(0, 1), ...LANG_FIELD_KEYS];
  assert.equal(expectedKeys.length, 21, '21 = 1 绑定 + 1 提问接管开关 + 1 座位 + 2 加时 + 7 命令与等待 + 3 Agent 内容与目标继续 + 3 高级 + 2 语言');
  assert.equal(FLAG_FIELD_KEYS.length, 2);
  assert.equal(FLAG_FIELD_KEYS[0], 'silentFailureGuard');
  assert.equal(FLAG_FIELD_KEYS[1], 'askTakeover');
  assert.deepEqual(DISPLAY_FIELD_KEYS, ['workflowProgressLog', 'fullCommandEcho']);
  assert.deepEqual(GOAL_FIELD_KEYS, ['agentManageGoal']);
  assert.deepEqual(ASK_FIELD_KEYS, ['askTimeoutMs', 'askExtendMs', 'askUiSeat']);
  assert.deepEqual(PRESET_FIELD_KEYS, ['boundPresets']);
  assert.deepEqual(expectedKeys, ['boundPresets', 'askTakeover', 'askUiSeat',
    'askTimeoutMs', 'askExtendMs',
    'defaultYieldMs', 'minYieldMs', 'maxYieldMs', 'minWaitMs', 'maxWaitMs', 'defaultWaitMs', 'pollIntervalMs',
    'maxResultChars', 'workflowProgressLog', 'fullCommandEcho', 'agentManageGoal',
    'subagentProvider', 'jobKind', 'silentFailureGuard',
    'uiLang', 'agentLang'], '七组序显式锚（防常量错位拼出偶然通过）');

  // —— 加载 client.js（CJS 包裹，浏览器侧无转译器——two-planes 的装载成例）。
  const ROOT = resolve(import.meta.dirname, '..');
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const reactStub = {
    createElement: () => null,
    useState: () => [undefined, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null })
  };
  const double = makePrimitivesDouble(reactStub);
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));
  assert.deepEqual(product.FIELDS.map((field) => field.key), expectedKeys,
    '设置卡 21 项逐项在场（缺一项即红，不只数个数）');
  assert.deepEqual(product.makeSpecs().map((spec) => spec.field), expectedKeys,
    'spec 列表与 FIELDS 逐项相等（顺序 = FIELDS 顺序）');

  // —— presetBindingFieldSpec 矩阵（PRESET-BIND-01）：值＝数组、草稿＝JSON 串。
  const bindSpec = product.presetBindingFieldSpec('boundPresets');
  assert.equal(bindSpec.field, 'boundPresets');
  assert.equal(bindSpec.format(['a', 'b']), '["a","b"]');
  assert.equal(bindSpec.format('oops'), '[]', '非数组生效值折回空草稿（损坏值不在草稿层爆开）');
  assert.deepEqual(bindSpec.parse('["a","b"]'), { kind: 'set', value: ['a', 'b'] });
  assert.deepEqual(bindSpec.parse(''), { kind: 'clear' }, '空草稿 = 恢复默认（unset → schema 两默认）');
  assert.deepEqual(bindSpec.parse('[]'), { kind: 'set', value: [] }, '显式空数组合法（解除全部绑定）');
  assert.equal(bindSpec.parse('["a","a"]'), undefined, '重复 ID 阻止保存（UI 不产生，防程序化写入口）');
  assert.equal(bindSpec.parse('[""]'), undefined, '空串元素阻止保存');
  assert.equal(bindSpec.parse('oops'), undefined, '非 JSON 阻止保存');
  assert.deepEqual(product.decodeBoundDraft('["a"]'), ['a'], '草稿解码');
  assert.deepEqual(product.decodeBoundDraft('oops'), [], '损坏草稿解码折回空数组（渲染宽容版）');

  // —— flagFieldSpec 矩阵（偏离 ③：官方 SettingsFieldSpec 形状，两态文本制）。
  const spec = product.flagFieldSpec('silentFailureGuard');
  assert.equal(spec.field, 'silentFailureGuard');
  assert.equal(spec.format(true), 'true');
  assert.equal(spec.format(false), 'false');
  // 非布尔一律空串（设计 §5.5）：坏值不冒充「关」——基线文本为空，点击得到
  // "true"、再点得到 "false"，两次都与基线不同，修复到「关」成为可能。
  assert.equal(spec.format(undefined), '', '缺键按空基线呈现（真实链的值层经 schema 补默认，见不到缺键）');
  assert.equal(spec.format('INVALID_BOOLEAN'), '', '启动落盘的非布尔坏值映射成空基线');
  assert.equal(spec.format(1), '', '数字坏值同样是空基线');
  assert.deepEqual(spec.parse('true'), { kind: 'set', value: true });
  assert.deepEqual(spec.parse(' true '), { kind: 'set', value: true }, '草稿 trim 后判');
  assert.deepEqual(spec.parse('false'), { kind: 'set', value: false }, '显式 false 也是用户覆盖');
  assert.deepEqual(spec.parse(''), { kind: 'clear' }, '空草稿 = 恢复默认（回 false）');
  assert.equal(spec.parse('yes'), undefined, '非法草稿阻止保存');

  // —— resolveConfig 归一（布尔类型检查在 transform 回调与 resolveConfig 自检
  // 同源：非法类型 fail-fast 抛错，schema 字段本身 any 透传不静默收敛）。
  assert.equal(resolveConfig({ silentFailureGuard: true }).silentFailureGuard, true);
  assert.equal(resolveConfig({ silentFailureGuard: false }).silentFailureGuard, false);
  assert.equal(resolveConfig({}).silentFailureGuard, false, '缺省 ⇒ 关（默认关裁定）');
  // 非布尔候选在持久化之前被类型检查拒绝（type violation 文案，判据与 transform
  // 回调逐字同源）——不是"成功但值被收敛"。
  assert.throws(() => resolveConfig({ silentFailureGuard: 'yes' }),
    /type violation: silentFailureGuard must be a boolean, got string "yes"/);
  assert.throws(() => resolveConfig({ silentFailureGuard: 1 }),
    /type violation: silentFailureGuard must be a boolean, got number 1/);
  // null 是"未设置"语义（schemastery 对 null 取 default），仍回默认关。
  assert.equal(resolveConfig({ silentFailureGuard: null }).silentFailureGuard, false, 'null 回默认');
  // volatile 活 Ref 入口（真机链：loader 就地提交原地改写的就是这个形状）——
  // 合法布尔经 Ref 解包后照常通过。
  assert.equal(resolveConfig({ silentFailureGuard: { get: () => true } }).silentFailureGuard, true,
    'Ref 形态解包后归一');
  assert.throws(() => resolveConfig({ silentFailureGuard: { get: () => 'yes' } }),
    /type violation: silentFailureGuard must be a boolean, got string "yes"/,
    'Ref 里的非布尔候选同样被类型检查拒绝');
});

// ── DOC-SHELL-01 断言扩展（设计 §5.2 描述警示平台两态）──
// b 防线警示段（tool.run.warnCapture）与纪律段同款按 process.platform 取形：
// win32 档保留 pwsh 专有的 $LASTEXITCODE 核实指引；非 win32 档只锚定退出码
// 标记与无捕获形探针——非 Windows 执行器的退出状态表达不由本包预设。两态
// 在模块装载时一次定稿。源级断言（不在运行期切平台）：en/zh 两档各一组
// ON_WINDOWS 平台分支、两分支文本按上述判。修前红＝单档字面量（非 win32
// 部署也拿到 $LASTEXITCODE 指引）。
test('DOC-SHELL-01：warnCapture 平台两态——win32 分支含 $LASTEXITCODE，非 win32 分支不含但保留退出码标记与探针指引', () => {
  const source = readFileSync(new URL('../lib/text.js', import.meta.url), 'utf8');
  const branchRe = /'tool\.run\.warnCapture':\s*ON_WINDOWS\s*\?\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'/g;
  const branches = [...source.matchAll(branchRe)];
  assert.equal(branches.length, 2,
    `en/zh 两档各一组 ON_WINDOWS 平台分支（实得 ${String(branches.length)}，修前红＝无分支单档字面量）`);
  for (const [, winBranch, otherBranch] of branches) {
    assert.ok(winBranch.includes('$LASTEXITCODE'), 'win32 分支保留 $LASTEXITCODE（pwsh 退出码变量）');
    assert.ok(!otherBranch.includes('$LASTEXITCODE'), '非 win32 分支不含 $LASTEXITCODE（非 Windows 执行器的退出状态表达不预设）');
    assert.ok(otherBranch.includes('exit-code marker') || otherBranch.includes('[exit code]'),
      '非 win32 分支保留退出码标记锚（退出码 0＝合法空输出）');
    for (const branch of [winBranch, otherBranch]) {
      assert.ok(/probe|探针/.test(branch), '两分支都保留无捕获形独立探针指引（副作用核实通用动作）');
      assert.ok(/can die silently at process creation|可能在进程创建层被杀/.test(branch),
        '两分支都保留捕获形进程创建层击杀事实（受限沙箱部署特有规则，两平台同判）');
    }
  }
});
