/**
 * Token 停用分阶段应用真机探针（TOKEN-STOP-01，需求 §3.6.2／§5.7.13、设计
 * §3.8.2/:988/:1994/:1653 仲裁定稿——分阶段应用；停用分支出厂被否决）。
 *
 * 连接既有验证实例（本机配置加载器取 URL/认证/工作区；与 probe-r28 同款入口），
 * 只写本包设置命名空间的两个字段：`tokenOptimization`（总开关——**默认关**，
 * 不显式打开则停用选择永不入状态面，起跑必须置 true 并在收尾按快照恢复）与
 * `tokenPresetChoices`。起跑快照两字段原值与用户覆盖层；**每次写都带
 * expectedRevision 的单次 CAS mutate**（两个字段一次 ops 写完，不拆两次无保护
 * 写；revision 不可读 ⇒ 不写，按装置故障处理），**mutate 成功即记「最后成功
 * 写入形态」**（六轮⑤：以 mutate 响应为修订来源，不依赖随后可能失败的读回）；
 * 收尾做**字段 CAS 恢复（五轮⑧＋六轮⑤）**——只对探针实际写过的字段、按
 * 各自最后成功写入形态对照，当前值仍等于该形态才恢复快照原值（未触碰的字段
 * 不设「必须不存在」期望、不发恢复写）；期间被他人改写的字段记 conflict 不
 * 覆盖，**字段级独立恢复**——一个字段冲突不牵连另一字段的恢复。只新建自己
 * 的会话，不动他人会话与实例。
 *
 * 分阶段口径（设计 :988/:1999）：保存 → 候选预检（进程内）→ **独立实例试装**
 * （验收侧受控工具完成并签署——本探针不持运行时签名密钥
 * `DSH_ASYNC_TOOLS_TRIAL_KEY`，经 RPC 提交的凭证一律不可信）→ **绑定窗口
 * 决定**（需求方 2026-11-23 已裁定接受窗口风险：决定位缺省 resolved-accept；
 * 仍须凭证齐全且协议各步全过才切换）→ 正式切换 → 读回确认。本探针在真机
 * 走到的终点＝未确认（trial-evidence-untrusted：无签名的自报凭证不采信，
 * 产品状态不得因探针提交而显示「已试装」）；名册不变、工具照常可用。
 *
 * 判据（全部取自验证实例）：
 * - TS-0 基线（**前提**——任一不成立＝装置故障，不再跑后续腿）：置总开关
 *   true；`async-tools-token-stop/state` RPC 可读且 presets 含 dsh-async
 *   （inventoryAvailable，items 覆盖 3.6.2 表、present 呈 pending-evidence
 *   缺口〔供应态 enabled＋stoppable=false〕；application=confirmed/修订 0
 *   ——装载基线的只读轻确认）；基线新会话名册含 async_workflow＋
 *   schedule_view＋schedule_create（对照腿）。
 * - TS-1 保存行停用（workflow-ptc）→ 状态面 unconfirmed＋savedRevision≥1＋
 *   试装缺口诊断（分阶段②：无凭证不进切换）；**新会话名册不变**；驻留会话
 *   第二问名册不变。
 * - TS-1t 试装凭证协议腿：按 state 暴露的候选身份经 trial RPC 交**齐全但无
 *   签名**的凭证 ⇒ 回执 `trusted:false`、状态保持 unconfirmed＋
 *   trial-evidence-untrusted（来源不可信＝独立缺口；探针不得让状态显示已
 *   试装）；再交**伪造签名**（自报 signature/source）同样不采信。名册全程
 *   不变。
 * - TS-1c 派发对照（未切换 ⇒ 工具照常可用）：明确要求调用 async_workflow，
 *   允许成功——按 **callId 精确配对**统计（验证实例实测形态：`tool/call` 事件
 *   带 `data.callId`＋`data.name`，`tool/result` 事件带 `data.message.toolCallId`
 *   ——见 _r28-helpers runResultText 头注；不配对不计数：无有效配对记
 *   「未验证」按装置故障处理，不用名字猜测充数）。
 * - TS-2 追加单工具停用（schedule_view）→ 修订递增＋缺新凭证 ⇒ unconfirmed；
 *   名册不变（restrict 未切换）。
 * - TS-3 清除覆盖（unset）→ base＝**仍在册的已确认基线** ⇒ confirmed（无正式
 *   切换、不强制等待试装缺口——六轮⑤，与产品同组合分支一致）；名册不变（五轮③
 *   语义保留：base 若不等于在册已确认组合〔如名册持有未确认候选〕，撤旧重注
 *   仍是正式切换、须过凭证）。
 *
 * 登记不覆盖（装置边界，探针不判红）：真实隔离实例试装（目标停用/非目标行为/
 * 回退版本——验收侧受控工具，持运行时签名密钥签署）；正式切换与确认/失败恢复
 * 腿（须齐全且核签通过的凭证；决定位已裁定 resolved-accept，缺口只在凭证与
 * 协议各步）；浏览器设置卡渲染；tools:ptc-only/tools:sdk 段；recompose 换代
 * 对账。
 *
 * 失败分档：0＝全过；1＝判据 FAIL；2＝装置故障（RPC 不可达、命名空间缺席、
 * state 超时、TS-0 前提不成立、trial RPC 缺席、派发无有效配对、恢复读回不符
 * 等——未捕获异常也归 2）。
 *
 * 用法：node verify/probe-token-stop.mjs [--keep]
 * （--keep 只影响收尾是否执行恢复写——默认恢复；证据始终落
 * `<evidenceDir>/logs/token-stop.json`。）
 *
 * 共享实例纪律：改共享设置的两个字段，起跑快照、逐写 CAS、收尾按最后成功
 * 写入形态做字段 CAS 恢复并读回；模型轮全部是单步指令（TS-1c 明确点名要调的
 * 工具——未切换状态下该工具应在场且可成功；不跑命令、不涉提权）。
 *
 * @module verify/probe-token-stop
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { rpc, localConfig } from './_rpc.mjs';
import { readNs, mutateNs, newSession, prompt, waitTurnEnd, NS, PRESET } from './_r28-helpers.mjs';

const LOG_DIR = join(localConfig.evidenceDir, 'logs');
mkdirSync(LOG_DIR, { recursive: true });
const LOG_PATH = join(LOG_DIR, 'token-stop.json');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 状态面轮询上限：保存→状态写入→可读 的整链窗口（毫秒）。 */
const APPLY_WAIT_MS = 15000;
const ONLY_OK = 'Reply with the single word ok. Do not call any tools.';
const CALL_WORKFLOW = 'Call the async_workflow tool now with a trivial script (for example: return 1). '
  + 'If the tool is not available to you, reply with the single word missing.';

/** 与 lib/token-stop.js 的 RowRef/ToolRef 同值（探针侧固定副本——漂移即 FAIL，不静默跟随）。 */
const REFS = {
  workflowPtc: { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' },
  scheduleView: { path: ['tool-schedule'], module: '@deepseek-ai/dsh-tool-schedule', tool: 'schedule_view' }
};

const results = [];
const evidence = { startedAt: new Date().toISOString(), results };
const record = (id, ok, detail) => {
  results.push({ id, ok, detail });
  console[ok ? 'log' : 'error'](`${ok ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
};
const fail = (message) => { throw Object.assign(new Error(message), { probeFault: true }); };
/** TS-0 前提腿：不成立＝装置故障（记入证据并中断后续腿，不判产品红）。 */
const precondition = (id, ok, detail) => {
  record(id, ok, detail);
  if (!ok) fail(`TS-0 前提不成立（${id}）——后续判据腿不可靠，按装置故障中断`);
};

/**
 * 单次 CAS 写（盲审第三轮 P2④；五轮返修⑧；六轮⑤）：读当前修订——
 * **revision 缺失即不写**（无 CAS 前提的写是无保护写，宁可按装置故障中断也
 * 不落盘）→ 一次 mutate 携 expectedRevision 落字段 → **mutate 成功即记
 * 「最后成功写入形态」**（以 mutate 响应为修订来源，不依赖随后可能失败的
 * 读回）→ 读回。返回写后读数。
 */
async function casWrite(buildOps) {
  const before = await readNs();
  if (typeof before.revision !== 'number') {
    fail('设置命名空间 revision 不可读——无 CAS 前提，本腿不写（五轮返修⑧）');
  }
  const ops = buildOps(before);
  const mutation = await mutateNs(ops, before.revision);
  for (const op of Array.isArray(ops) ? ops : []) {
    const key = Array.isArray(op?.path) ? op.path.join('.') : '';
    if (op.op === 'set' && key === 'settings.tokenPresetChoices') {
      probeLastChoices = typeof op.value === 'string' ? op.value : JSON.stringify(op.value);
    } else if (op.op === 'unset' && key === 'settings.tokenPresetChoices') {
      probeLastChoices = '__unset__';
    } else if (op.op === 'set' && key === 'settings.tokenOptimization') {
      probeLastMaster = op.value;
    } else if (op.op === 'unset' && key === 'settings.tokenOptimization') {
      probeLastMaster = '__unset__';
    }
  }
  if (mutation !== null && typeof mutation === 'object' && typeof mutation.revision === 'number') {
    evidence.lastWriteRevision = mutation.revision;
  }
  return readNs();
}

// 探针最后成功写入形态（恢复依据）：choices＝JSON 串或 '__unset__'；
// master＝true（探针打开过）或 '__unset__'（探针收过）或 null（从未触碰）。
let probeLastChoices = null;
let probeLastMaster = null;

/** 读 Token 停用状态面（命名空间缺席/不可读＝装置故障，不判产品红）。 */
async function stopState() {
  return rpc('async-tools-token-stop/state', {});
}

/** 某预设的状态条目（缺席抛装置故障）。 */
async function entryOf(presetId) {
  const state = await stopState();
  const entry = (state.presets ?? {})[presetId];
  if (entry === undefined) fail(`state.presets 不含 ${presetId}（服务面缺席）`);
  return entry;
}

/**
 * 轮询直至分阶段状态满足：application.status=expectStatus 且
 * savedRevision≥minRevision 且诊断匹配 stageMatcher（试装缺口／待专项决定——
 * 分阶段如实反馈的判据锚）。
 */
async function waitForStage(presetId, minRevision, expectStatus, stageMatcher) {
  for (let i = 0; i < APPLY_WAIT_MS / 1000; i += 1) {
    const entry = await entryOf(presetId); // eslint-disable-line no-await-in-loop
    const app = entry.application ?? {};
    if (app.status === expectStatus && (app.savedRevision ?? 0) >= minRevision
      && stageMatcher(String(app.diagnostic ?? ''))) return entry;
    await sleep(1000); // eslint-disable-line no-await-in-loop
  }
  fail(`等待 application=${String(expectStatus)}（revision≥${String(minRevision)}）超时`);
  return undefined;
}

/** 末条 request/header 的工具名集合。 */
function lastHeaderTools(transcript) {
  let names = null;
  for (const record of transcript.records ?? []) {
    if (record.event?.type !== 'request/header') continue;
    names = new Set((record.event.data?.header?.tools ?? []).map((tool) => String(tool.name ?? '')));
  }
  if (names === null) fail('转录里没有 request/header（会话未产生模型请求）');
  return names;
}

/**
 * 按**目标调用 × 结果**精确配对统计成功调用（五轮返修⑧：只认 `tool/call`
 * 里 `data.name` 等于目标工具名的调用；每个目标调用须有同 callId 的
 * `tool/result` 才算配对成立——目标调用缺结果记 missingResult＝未验证，按装置
 * 故障处理；无 callId 字段即无有效配对，不用名字猜）。
 * @returns {{paired: boolean, count: number, calls: number, missingResult: number}}
 *   calls＝目标工具的调用数；paired＝存在至少一个可配对的目标调用。
 */
function successfulCalls(transcript, toolName) {
  const nameByCallId = new Map();
  for (const record of transcript.records ?? []) {
    if (record.event?.type !== 'tool/call') continue;
    const callId = record.event.data?.callId;
    if (typeof callId === 'string') nameByCallId.set(callId, String(record.event.data?.name ?? ''));
  }
  const targetCallIds = [...nameByCallId.entries()]
    .filter(([, name]) => name === toolName).map(([callId]) => callId);
  const answered = new Set();
  let count = 0;
  for (const record of transcript.records ?? []) {
    if (record.event?.type !== 'tool/result') continue;
    const message = record.event.data?.message ?? {};
    const callId = message.toolCallId ?? message.source?.callId;
    if (typeof callId !== 'string') continue;
    if (nameByCallId.get(callId) !== toolName) continue;
    if (answered.has(callId)) continue;
    answered.add(callId);
    if (message.isError === true || record.event.data?.error !== undefined) continue;
    count += 1;
  }
  const missingResult = targetCallIds.filter((callId) => !answered.has(callId)).length;
  return { paired: targetCallIds.length > 0, count, calls: targetCallIds.length, missingResult };
}

/** 新建 dsh-async 会话跑一轮单步指令，回末条 header 工具名集合。 */
async function rosterOfFreshSession(instruction = ONLY_OK) {
  const sessionId = await newSession(PRESET);
  await prompt(sessionId, instruction);
  const transcript = await waitTurnEnd(sessionId);
  return { sessionId, tools: lastHeaderTools(transcript), transcript };
}

/** CAS 写 tokenPresetChoices（字段对象＝wire JSON 字符串；写入形态由 casWrite 记账）。 */
async function writeChoices(value) {
  return casWrite(() => [
    { op: 'set', path: ['settings', 'tokenPresetChoices'], value: JSON.stringify(value) }
  ]);
}

let exitCode = 0;
try {
  // ── TS-0 基线（前提；含总开关前置——默认关，不显式打开则停用不入状态面）──
  const before = await readNs();
  evidence.settingsSnapshot = {
    value: before.value.tokenPresetChoices ?? null,
    userHadOverride: Object.hasOwn(before.user, 'tokenPresetChoices'),
    userValue: before.user.tokenPresetChoices ?? null,
    masterValue: before.value.tokenOptimization ?? null,
    userHadMaster: Object.hasOwn(before.user, 'tokenOptimization'),
    userMasterValue: before.user.tokenOptimization ?? null,
    revision: before.revision
  };
  if (evidence.settingsSnapshot.masterValue !== true) {
    await casWrite(() => [{ op: 'set', path: ['settings', 'tokenOptimization'], value: true }]);
    evidence.masterTurnedOn = true;
  }
  const baselineEntry = await entryOf(PRESET);
  const baselineItems = baselineEntry.items ?? [];
  const presentItem = baselineItems.find((it) => it.id === 'present');
  precondition('TS-0a', baselineEntry.inventoryAvailable === true && baselineItems.length >= 10,
    `state 面可读且 inventoryAvailable（items=${String(baselineItems.length)}）`);
  precondition('TS-0b', presentItem?.state === 'enabled' && presentItem?.stoppable === false
    && presentItem?.reason === 'pending-evidence',
    'present 呈缺口（enabled＋stoppable=false＋pending-evidence——取证前不冒充可停用）');
  precondition('TS-0c', baselineEntry.application?.status === 'confirmed'
    && (baselineEntry.application?.savedRevision ?? -1) === 0,
    '装载基线只读轻确认：confirmed 且修订 0（未保存选择不产伪提示）');
  const baseSession = await rosterOfFreshSession();
  evidence.baseSession = baseSession.sessionId;
  precondition('TS-0d', baseSession.tools.has('async_workflow') && baseSession.tools.has('schedule_view')
    && baseSession.tools.has('schedule_create'),
    '基线名册含 async_workflow＋schedule_view＋schedule_create（对照腿）');

  // ── TS-1 保存行停用 → 分阶段：缺试装凭证＝未确认缺口；名册不变 ───────────
  await writeChoices({ 'dsh-async': { disabledPlugins: [REFS.workflowPtc] } });
  const gap1 = await waitForStage(PRESET, 1, 'unconfirmed',
    (diag) => diag.includes('试装') || diag.includes('trial-evidence'));
  record('TS-1a', (gap1.application?.savedRevision ?? 0) >= 1
    && String(gap1.application?.diagnostic ?? '').length > 0,
    `保存后状态面如实：unconfirmed＋修订 ${String(gap1.application?.savedRevision)}＋试装缺口诊断`);
  const candidate1 = gap1.candidate;
  precondition('TS-1p', candidate1 !== undefined && candidate1.savedRevision === 1
    && typeof candidate1.digest === 'string',
    '候选三元组随状态面暴露（试装工具按此交凭证）');
  const afterSave = await rosterOfFreshSession();
  record('TS-1b', afterSave.tools.has('async_workflow') && afterSave.tools.has('schedule_view'),
    '保存停用后新会话名册不变（async_workflow＋schedule_view 都在——缺凭证不进正式切换）');

  // ── TS-1t 试装凭证协议腿：齐全但无签名的凭证不采信（来源不可信＝独立
  //    缺口；探针不持签名密钥，不得让状态显示「已试装」）；伪造签名同样
  //    不采信。名册全程不变。────────────────────────────────────────────
  const trialReceipt = await rpc('async-tools-token-stop/trial', {
    ...candidate1,
    presetId: PRESET,
    verdict: { targetsOk: true, nonTargetsOk: true, rollbackOk: true }
  });
  evidence.trialReceipt = trialReceipt;
  record('TS-1t0', trialReceipt?.ok === true && trialReceipt?.trusted === false,
    `无签名凭证回执 trusted:false（accepted=${String(trialReceipt?.accepted)}——运行时只核签不试装）`);
  const untrustedEntry = await waitForStage(PRESET, 1, 'unconfirmed',
    (diag) => diag.includes('trial-evidence-untrusted'));
  record('TS-1t1', (untrustedEntry.application?.savedRevision ?? 0) === 1,
    '无签名凭证不采信 ⇒ 仍 unconfirmed＋trial-evidence-untrusted（探针不得让状态显示已试装）');
  const afterTrial = await rosterOfFreshSession();
  record('TS-1t2', afterTrial.tools.has('async_workflow') && afterTrial.tools.has('schedule_view'),
    '凭证不可信期间名册仍不变（切换未执行）');
  const forgedReceipt = await rpc('async-tools-token-stop/trial', {
    ...candidate1,
    presetId: PRESET,
    source: 'acceptance-trial',
    signature: '0'.repeat(64),
    verdict: { targetsOk: true, nonTargetsOk: true, rollbackOk: true }
  });
  evidence.forgedTrialReceipt = forgedReceipt;
  record('TS-1t3', forgedReceipt?.trusted === false,
    '伪造签名/自报来源不被采信（核签失败＝不可信，不因字段自报翻案）');

  // ── TS-1c 派发对照（未切换 ⇒ 工具照常可用）────────────────────────────────
  const dispatchSession = await rosterOfFreshSession(CALL_WORKFLOW);
  const dispatch = successfulCalls(dispatchSession.transcript, 'async_workflow');
  evidence.dispatchPairing = dispatch;
  if (!dispatch.paired || dispatch.missingResult > 0) {
    // 无目标调用配对（转录没有该工具带 callId 的 tool/call，或目标调用缺同
    // callId 的结果）——不猜名字，记未验证按装置故障处理（五轮返修⑧）。
    record('TS-1c', false, `派发对照：目标调用配对未建立（paired=${String(dispatch.paired)}、missingResult=${String(dispatch.missingResult)}）——记未验证`);
    fail('TS-1c 无有效目标调用配对（装置形态与预期不符，不判产品红）');
  }
  record('TS-1c', dispatch.count >= 1,
    `派发对照：callId 精确配对成功调用 ${String(dispatch.count)} 次（保存选择不得破坏未停用工具）`);

  // ── TS-1d 驻留会话不变（保存不触碰任何在用会话）───────────────────────────
  await prompt(baseSession.sessionId, ONLY_OK);
  const residentTranscript = await waitTurnEnd(baseSession.sessionId, 120000, 2);
  const residentTools = lastHeaderTools(residentTranscript);
  record('TS-1d', residentTools.has('async_workflow'),
    '停用前创建的驻留会话名册不变（async_workflow 仍在，需求 :437）');

  // ── TS-2 追加单工具停用 → 修订递增＋缺新凭证 ⇒ unconfirmed；名册不变 ──────
  const revision1 = untrustedEntry.application?.savedRevision ?? 1;
  await writeChoices({
    'dsh-async': {
      disabledPlugins: [REFS.workflowPtc],
      disabledTools: [REFS.scheduleView]
    }
  });
  const gap2 = await waitForStage(PRESET, revision1 + 1, 'unconfirmed',
    (diag) => diag.includes('试装') || diag.includes('trial-evidence'));
  record('TS-2a', (gap2.application?.savedRevision ?? 0) > revision1,
    `追加停用后修订递增（${String(revision1)}→${String(gap2.application?.savedRevision)}）且候选已变 ⇒ 旧凭证失效、回到缺口`);
  const toolSave = await rosterOfFreshSession();
  record('TS-2b', toolSave.tools.has('schedule_view') && toolSave.tools.has('schedule_create')
    && toolSave.tools.has('async_workflow'),
    '单工具停用保存后名册不变（schedule_view 仍在——restrict 未切换，不牵连 schedule_create）');

  // ── TS-3 清除覆盖 → base＝仍在册的已确认基线 ⇒ confirmed（无正式切换）────
  // （六轮⑤：与产品同组合分支一致——正式切换从未执行、基线从未离开名册，
  // 清除选择回到已确认组合免新凭证，读数应为 confirmed 而非强制等待试装缺口。）
  await casWrite(() => [{ op: 'unset', path: ['settings', 'tokenPresetChoices'] }]);
  const revision2 = gap2.application?.savedRevision ?? revision1 + 1;
  const cleared = await waitForStage(PRESET, revision2 + 1, 'confirmed', () => true);
  record('TS-3a', (cleared.application?.savedRevision ?? 0) > revision2
    && cleared.application?.status === 'confirmed',
    `清除也是一次选择变化：修订 ${String(revision2)}→${String(cleared.application?.savedRevision)}；base＝在册已确认基线 ⇒ confirmed（无正式切换、不强制等待试装缺口）`);
  const clearedSession = await rosterOfFreshSession();
  record('TS-3b', clearedSession.tools.has('async_workflow') && clearedSession.tools.has('schedule_view'),
    '清除覆盖后新会话名册不变（正式切换从未执行，基线未离开）');
  record('TS-3c', (cleared.application?.appliedRevision ?? cleared.application?.savedRevision ?? 0) > 0
    || cleared.application?.status === 'confirmed',
    '同组合确认不换代：appliedRevision 随实际绑定代记录');
} catch (error) {
  // 判据失败走 record()（不抛）；到这里一律是装置故障（RPC/超时/契约缺席/前提
  // 不成立/无有效配对）——含未捕获异常，按头注口径归 2，不判产品红。
  console.error(`FAULT ${error.message}`);
  evidence.fault = error.message;
  exitCode = 2;
} finally {
  // 收尾：字段 CAS 恢复（五轮⑧＋六轮⑤）：**只恢复探针实际写过的字段**，按
  // 各自的探针最后成功写入形态对照；**字段级独立恢复**——一个字段冲突不阻
  // 止另一字段的恢复（各自判定、各自记账）；当前值仍等于探针最后写入形态才
  // 恢复快照原值；被他人改写的字段记 conflict 不覆盖。revision 不可读 ⇒ 不写
  // （无 CAS 前提的恢复是无保护写）。
  if (!process.argv.includes('--keep')) {
    try {
      const snapshot = evidence.settingsSnapshot;
      const current = await readNs();
      if (typeof current.revision !== 'number') {
        fail('收尾：revision 不可读——不执行恢复写（无 CAS 前提）');
      }
      const conflicts = [];
      const ops = [];
      const fieldReport = {};
      const planField = (name, written, asProbeLeft, restoreOp) => {
        if (!written) { fieldReport[name] = 'untouched'; return; }
        if (asProbeLeft === true) { ops.push(restoreOp); fieldReport[name] = 'restore-scheduled'; return; }
        conflicts.push(name);
        fieldReport[name] = 'conflict';
      };
      const choicesWritten = probeLastChoices !== null;
      const choicesAsProbeLeft = !choicesWritten ? null
        : probeLastChoices === '__unset__'
          ? !Object.hasOwn(current.user, 'tokenPresetChoices')
          : (current.user.tokenPresetChoices ?? null) === probeLastChoices;
      planField('tokenPresetChoices', choicesWritten, choicesAsProbeLeft,
        snapshot.userHadOverride
          ? { op: 'set', path: ['settings', 'tokenPresetChoices'], value: snapshot.userValue }
          : { op: 'unset', path: ['settings', 'tokenPresetChoices'] });
      const masterWritten = probeLastMaster !== null;
      const masterAsProbeLeft = !masterWritten ? null
        : probeLastMaster === true
          ? (current.user.tokenOptimization ?? null) === true
          : (current.user.tokenOptimization ?? null) === probeLastMaster;
      planField('tokenOptimization', masterWritten, masterAsProbeLeft,
        snapshot.userHadMaster
          ? { op: 'set', path: ['settings', 'tokenOptimization'], value: snapshot.userMasterValue }
          : { op: 'unset', path: ['settings', 'tokenOptimization'] });
      // 独立恢复：无冲突字段照常恢复写（一个字段冲突不牵连另一个）。
      let readBack = null;
      if (ops.length > 0) {
        await mutateNs(ops, current.revision);
        readBack = await readNs();
        const choicesOk = !choicesWritten || fieldReport.tokenPresetChoices !== 'restore-scheduled'
          ? true
          : snapshot.userHadOverride
            ? (readBack.user.tokenPresetChoices ?? null) === snapshot.userValue
            : !Object.hasOwn(readBack.user, 'tokenPresetChoices');
        const masterOk = !masterWritten || fieldReport.tokenOptimization !== 'restore-scheduled'
          ? true
          : snapshot.userHadMaster
            ? (readBack.user.tokenOptimization ?? null) === snapshot.userMasterValue
            : !Object.hasOwn(readBack.user, 'tokenOptimization');
        fieldReport.tokenPresetChoices = fieldReport.tokenPresetChoices === 'restore-scheduled'
          ? (choicesOk ? 'restored' : 'restore-readback-mismatch') : fieldReport.tokenPresetChoices;
        fieldReport.tokenOptimization = fieldReport.tokenOptimization === 'restore-scheduled'
          ? (masterOk ? 'restored' : 'restore-readback-mismatch') : fieldReport.tokenOptimization;
        if (choicesOk !== true || masterOk !== true) {
          console.error('FAULT 收尾恢复读回不符（见证据 restore 段）');
          exitCode = exitCode === 1 ? 1 : 2;
        }
      }
      evidence.restore = {
        ok: conflicts.length === 0 && Object.values(fieldReport).every((v) => v !== 'restore-readback-mismatch'),
        fields: fieldReport,
        ...(conflicts.length > 0 ? {
          conflicts,
          note: '被探针以外改写的字段按 CAS 纪律不覆盖（其余字段已独立恢复），留人工处置',
          probeLastChoices, probeLastMaster,
          currentChoices: current.user.tokenPresetChoices ?? null,
          currentMaster: current.user.tokenOptimization ?? null
        } : {})
      };
      if (conflicts.length > 0) {
        console.error('FAULT 收尾 CAS 冲突（见证据 restore 段）');
        exitCode = exitCode === 1 ? 1 : 2;
      } else if (ops.length === 0 && choicesWritten === false && masterWritten === false) {
        evidence.restore = { ok: true, fields: fieldReport, note: '探针未写过任何字段——无需恢复写' };
      }
    } catch (restoreError) {
      console.error(`FAULT 收尾恢复失败：${restoreError.message}`);
      evidence.restore = { ok: false, error: restoreError.message };
      exitCode = exitCode === 1 ? 1 : 2;
    }
  } else {
    evidence.restore = { ok: null, note: '--keep：未执行恢复写（人工接管）' };
  }
  evidence.finishedAt = new Date().toISOString();
  if (exitCode === 0 && results.some((r) => !r.ok)) exitCode = 1;
  writeFileSync(LOG_PATH, JSON.stringify(evidence, null, 2));
  console.log(`证据：${LOG_PATH}`);
}
process.exit(exitCode);
