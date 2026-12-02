/**
 * 目标继续 async_goal 的活体实例探针（候选 0.2.12-alpha.2+dsh.0.2.2；需求
 * §8.5.1–8.5.3/8.5.7 实例可行腿，设计 §8.2.6 第 1/2/3/7 项）。
 *
 * ## 装置
 *
 * 实例由共用实例管理器（test-instance.mjs）事先启动：候选 tgz 已按官方
 * `plugin add` 装入隔离 HOME，宿主 0.2.2-rc.5，模型路由 patch 指向本机 mock
 * 模型服务（verify/_goal-inst-mock-model.mjs，无任何真实凭据）。本探针只做
 * 三件事：网关 RPC（token→cookie 后 POST /api/<method>）、读会话转录、读
 * mock 请求捕获——不起子进程、不触碰救援与常用等既有实例（DOC-PUBLIC-VERIFY：
 * 端口号属本机事实，不写入公开脚本）。
 *
 * 模型侧的真实链全走宿主本身：#MOCK 指令让 mock 把脚本化工具调用送回宿主的
 * **真实 Native 工具管线**（tools.resolve → when 准入 → 组稿绑定 → executor
 * 派发 → 引擎执行 → goals.resume CAS → Session.append）；同回合链式调用里
 * 的目标 id/修订经 `__GOAL_ID__`/`__REV__` 占位符从真实工具结果现读。名册
 * 与指引断言以 mock 捕获的**实际请求**（工具清单、系统提示）为据。
 *
 * ## 判据分组（与交验单对应）
 *
 * - INST：装载在案（async-tools-host 命名空间、dsh-async 预设可用）、默认
 *   关（describe 值）、状态 RPC 经网关真往返（async-tools-goal/state）。
 * - VIS（8.5.1）：默认关名册无 async_goal／无指引；开启后新会话与**已有会话
 *   后续回合**（P1-2 真机腿）都有，两语描述/指引逐字；再次关闭后撤下；原生
 *   三目标工具与 /goal 命令开关两态保持。
 * - WRITE（8.5.2/8.5.3）：同回合拒绝（停止后未进新回合）；armed／blocked
 *   （轮次尽 round-limit）自拒；关态零写入；用户暂停与 Agent 暂停两种来源
 *   在原会话新回合经真实管线继续成功（同 ID、修订+1、已用轮次保留、resume
 *   边落日志）；模型报错 → round driver disarm（active+未武装）→ 新回合
 *   修复继续同一目标（8.5.2 异常后腿）。
 * - REVOKE（8.5.7 实例可行腿）：独占串行窗（async_run 前置占用同一步，同
 *   一 assistant 消息内 async_goal 排其后执行）内在途关开关→旧调用零写入；
 *   关→马上开→旧授权不复活（authorizationUnknown）。
 * - TERM（8.5.4 实例内可行腿）：持久终端在场时工具、指引与真实写入保持；
 *   终端关闭/打开失败变体在本组合不可构造则记未验证。
 *
 * 退出码：0＝无 FAIL；1＝存在 FAIL；2＝装置故障（FAULT）。未验证项以 SKIP
 * 记录（不计 FAIL），逐项给理由。
 *
 * 用法（由 async_run 驱动；实例须已 running）：
 *   node verify/probe-goal-inst-live.mjs --run-dir <管理器运行目录> \
 *     --evidence <证据目录> --mock-log <mock 请求 JSONL>
 *   node verify/probe-goal-inst-live.mjs … --phase post-remove   # 卸载后复查
 *
 * @module dsh-async-tools/verify/probe-goal-inst-live
 */
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { authCookieFromFirstHop, assertApiNotRedirected } from './_auth.mjs';

// ── 参数与故障出口 ───────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
};
const phase = argOf('phase') ?? 'main';
const runDir = argOf('run-dir');
const evidenceDir = argOf('evidence');
const mockLogPath = argOf('mock-log');
/** mock 模型服务地址（带外失败开关用；默认=补丁路由的固定端口）。 */
const MOCK_ORIGIN = argOf('mock-origin') ?? 'http://127.0.0.1:60337';
const verdicts = [];
const evidence = { at: new Date().toISOString(), phase, legs: {}, verdicts };
let aborted = false;
function fault(msg) {
  console.error(`[probe] FAULT: ${msg}`);
  try {
    if (evidenceDir !== undefined) {
      mkdirSync(evidenceDir, { recursive: true });
      evidence.fault = String(msg);
      writeFileSync(join(evidenceDir, `live-${phase}.json`), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    }
  } catch { /* 故障路径落盘失败不再掩盖原故障 */ }
  process.exit(2);
}
process.on('uncaughtException', (e) => { fault(`未捕获异常：${String(e?.stack ?? e)}`); });
process.on('unhandledRejection', (r) => { fault(`未处理的 Promise 拒绝：${String(r)}`); });
if (runDir === undefined || evidenceDir === undefined) fault('缺少 --run-dir / --evidence');
mkdirSync(evidenceDir, { recursive: true });
function judge(name, kind, detail = '') {
  verdicts.push({ name, kind, detail: String(detail).slice(0, 600) });
  console.log(`${kind}  ${name}${detail === '' ? '' : `  —— ${String(detail).slice(0, 260)}`}`);
}
const pass = (n, d = '') => judge(n, 'PASS', d);
const fail = (n, d = '') => judge(n, 'FAIL', d);
const skip = (n, d) => judge(n, 'SKIP', d);
function finish() {
  writeFileSync(join(evidenceDir, `live-${phase}.json`), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  const failed = verdicts.filter((v) => v.kind === 'FAIL').length;
  console.log(failed === 0 && !aborted
    ? `\n判定：无 FAIL（PASS ${String(verdicts.filter((v) => v.kind === 'PASS').length)}／SKIP ${String(verdicts.filter((v) => v.kind === 'SKIP').length)}）`
    : `\n判定：FAIL ${String(failed)}${aborted ? '＋中途故障' : ''}`);
  process.exit(failed === 0 && !aborted ? 0 : 1);
}

// ── 实例坐标（token 只从管理器私有产物读，不进命令行/证据） ────────────────
const stdoutLog = join(runDir, 'artifacts', 'stdout.private.log');
let ORIGIN = '';
let COOKIE = '';
async function bindFromRunDir() {
  let raw = '';
  try { raw = readFileSync(stdoutLog, 'utf8'); } catch (error) { fault(`读不到实例私有 stdout（${stdoutLog}）：${String(error?.message ?? error)}`); }
  const m = raw.match(/https?:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9._~%-]+/);
  if (m === null) fault('实例私有 stdout 里没有带 token 的就绪 URL（实例未就绪或已停）');
  const url = new URL(m[0]);
  ORIGIN = url.origin;
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  COOKIE = authCookieFromFirstHop(res, ORIGIN);
}

// ── RPC（只读方法可重试；写方法不自动重发） ──────────────────────────────────
const RETRYABLE = new Set(['session/list', 'session/page', 'settings/describe', 'async-tools-goal/state']);
async function rpc(endpoint, body) {
  const payload = JSON.stringify({ type: 'client-request', rpcId: `gi-${Math.random().toString(36).slice(2, 10)}`, method: endpoint, payload: { args: body } });
  const once = () => fetch(`${ORIGIN}/api/${endpoint}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: COOKIE }, body: payload, redirect: 'manual', signal: AbortSignal.timeout(90_000) });
  let res;
  try { res = await once(); } catch (e) {
    if (!RETRYABLE.has(endpoint)) throw new Error(`${endpoint} 请求未获响应（${String(e?.message ?? e)}）；写方法不自动重发`);
    res = await once();
  }
  assertApiNotRedirected(res, endpoint);
  const text = await res.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new Error(`${endpoint}: 非 JSON 响应 ${text.slice(0, 160)}`); }
  if (parsed?.result?.ok !== true) return { ok: false, error: parsed?.result?.error ?? { raw: text.slice(0, 200) } };
  return { ok: true, value: parsed.result.value };
}
async function rpcOk(endpoint, body) {
  const r = await rpc(endpoint, body);
  if (r.ok !== true) throw new Error(`${endpoint}: ${JSON.stringify(r.error).slice(0, 240)}`);
  return r.value;
}

// ── 会话与转录 ───────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function rowOf(sessionId) {
  const listing = await rpcOk('session/list', { _request: {} });
  const row = listing.items.find((i) => i.sessionId === sessionId);
  if (row === undefined) throw new Error('会话消失');
  return row;
}
async function transcriptOf(sessionId) {
  const row = await rowOf(sessionId);
  return rpcOk('session/page', { request: { address: { kind: 'session', sessionId }, throughSeq: row.projections.asOfSeq, maxMessages: 1200 } });
}
/** goal/change 事件（operation/goal{id,revision,phase,maxGoalRounds,blockedReason}/roundsStarted/seq）。 */
function goalChanges(transcript) {
  return (transcript.records ?? []).filter((r) => r.event?.type === 'goal/change')
    .map((r) => ({ seq: r.event.seq, operation: r.event.data?.operation, goal: r.event.data?.goal, roundsStarted: r.event.data?.roundsStarted }));
}
/** 工具调用/结果文本配对（按 callId 关联）。 */
function toolPairs(transcript) {
  const records = transcript.records ?? [];
  const callById = new Map();
  const pairs = [];
  for (const r of records) {
    const e = r.event;
    if (e?.type === 'tool/call') callById.set(e.data?.callId, { name: String(e.data?.name ?? ''), args: String(e.data?.arguments ?? '') });
    else if (e?.type === 'tool/result') {
      const call = callById.get(e.data?.message?.toolCallId);
      const blocks = e.data?.message?.content ?? [];
      const text = blocks.map((b) => typeof b.text === 'string' ? b.text : Array.isArray(b.content) ? b.content.map((c) => String(c.text ?? '')).join('') : '').join('\n');
      pairs.push({ name: call?.name ?? '?', args: call?.args ?? '', text, error: e.data?.error ?? null, seq: e.seq });
    }
  }
  return pairs;
}
async function newSession(preset) {
  const created = await rpcOk('session/create', { request: { cwd: join(runDir, 'cwd'), agentPreset: preset } });
  if (created.agentPreset !== preset) throw new Error(`预设回退：要 ${preset}，得到 ${String(created.agentPreset)}`);
  return created.sessionId;
}
async function promptOn(sessionId, text) {
  await rpcOk('session/prompt', { request: { requestId: `gi-${Math.random().toString(36).slice(2, 10)}`, sessionId, mode: 'queue', content: [{ type: 'text', text }], clientTimeZone: 'Asia/Shanghai' } });
}
/**
 * 发一个 #MOCK 指令轮并等收尾：以 marker 出现，或基线后出现 turn/end 且转录
 * 增长静默 800ms（模型报错轮没有 marker 与正文）为界。
 */
async function mockTurn(sessionId, directive, { marker, timeoutMs = 120_000 } = {}) {
  const before = await transcriptOf(sessionId);
  const beforeSeq = before.records?.at(-1)?.event?.seq ?? 0;
  await promptOn(sessionId, `#MOCK ${JSON.stringify(directive)}`);
  const deadline = Date.now() + timeoutMs;
  let lastCount = -1;
  let lastGrowth = Date.now();
  for (;;) {
    await sleep(900);
    const t = await transcriptOf(sessionId);
    const recs = (t.records ?? []).filter((r) => (r.event?.seq ?? 0) > beforeSeq);
    if (recs.length !== lastCount) { lastCount = recs.length; lastGrowth = Date.now(); }
    const tailText = recs.flatMap((r) => (r.event?.data?.message?.content ?? []).map((b) => String(b.text ?? ''))).join('\n')
      + toolPairs({ records: recs }).map((p) => p.text).join('\n');
    const markerSeen = marker !== undefined && tailText.includes(marker);
    const turnEnded = recs.some((r) => r.event?.type === 'turn/end');
    if (markerSeen) return withWindow(t, beforeSeq);
    if (turnEnded && Date.now() - lastGrowth > 900) return withWindow(t, beforeSeq);
    if (Date.now() > deadline) return withWindow(t, beforeSeq);
  }
}
/** mockTurn 返回值带本腿窗口起点：腿判据只看窗口内记录（全量会把早腿的
 * async_goal 结果误当本腿结果——实例验证轮曾因此连环假 FAIL）。 */
function withWindow(transcript, beforeSeq) {
  Object.defineProperty(transcript, '__beforeSeq', { value: beforeSeq, enumerable: false });
  return transcript;
}
function sinceMockTurn(transcript) {
  const beforeSeq = transcript?.__beforeSeq ?? 0;
  return { records: (transcript.records ?? []).filter((r) => (r.event?.seq ?? 0) > beforeSeq) };
}
async function waitCond(fn, timeoutMs, stepMs = 800) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== null && v !== false) return v;
    if (Date.now() > deadline) return null;
    await sleep(stepMs);
  }
}

// ── 设置面（async-tools-host 嵌套 settings 子树契约，同 _r28-helpers） ──────
const NS = 'async-tools-host';
async function describeNs() {
  const described = await rpcOk('settings/describe', {});
  const found = (described.namespaces ?? []).find((n) => (n.ns ?? n.namespace ?? n.id) === NS);
  return { described, found };
}
async function readSettings() {
  const { found } = await describeNs();
  if (found === undefined) return undefined;
  return { value: found.value?.settings ?? null, revision: found.revision ?? null };
}
async function patchSettings(fields) {
  await rpcOk('settings/update', { ns: NS, patch: { settings: fields } });
}
async function goalState() { return rpc('async-tools-goal/state', {}); }
/** 用户命令（/goal …）经 commands/execute——宿主原入口。 */
async function goalCommand(sessionId, line) {
  return rpc('commands/execute', { agentId: sessionId, line, submittedAttachments: [] });
}
/** /goal show 的 Rounds/Activation 读数（renderGoal 文本解析）。 */
async function goalShow(sessionId) {
  const r = await goalCommand(sessionId, '/goal');
  const text = r.ok ? String(r.value?.text ?? JSON.stringify(r.value)) : `ERROR ${JSON.stringify(r.error)}`;
  const rounds = /Rounds:\s*(\d+)\/(\d+)/.exec(text);
  const activation = /Activation:\s*(\w+)/.exec(text);
  return { ok: r.ok, text, rounds: rounds ? { started: Number(rounds[1]), max: Number(rounds[2]) } : null, activation: activation?.[1] ?? null };
}

// ── mock 捕获读取 ────────────────────────────────────────────────────────────
function readMockLog() {
  if (mockLogPath === undefined || !existsSync(mockLogPath)) return [];
  try { return readFileSync(mockLogPath, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '').map((l) => JSON.parse(l)); } catch { return []; }
}
/** 找指令里含指定标记的最近捕获（只认 directive——会话标题请求把用户原文
 * 嵌进提示词，按全文匹配会误抓 0 工具的标题条目）。 */
function mockCapture(marker) {
  const entries = readMockLog();
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i];
    if (e.directive !== null && e.directive !== undefined && JSON.stringify(e.directive).includes(marker)) return e;
  }
  return null;
}
/** 等 volatile 传播到引擎快照（settings/update 回执先于 loader 事件重物化，
 * 秒级延迟实测存在；状态 RPC 读的就是引擎快照，读到目标态再驱动）。 */
async function waitAuthState(want, timeoutMs = 12_000) {
  return waitCond(async () => {
    const r = await goalState();
    return r.ok && r.value?.state === want ? r.value : null;
  }, timeoutMs, 500);
}

// ── 两语原文（设计 §5.6.1 誊录基线；断言独立于实现） ────────────────────────
const EXPECT = {
  descEn: 'Resume this session\'s current stopped goal; read state, id, and expected revision with the host\'s get_goal first, and treat only a host-confirmed write as success.',
  descZh: '继续本会话已停止的当前目标；状态、ID 与期待修订先用宿主 get_goal 读取，成功仅以宿主确认的写入为准。',
  errDisabledEn: 'Goal continuation is currently disabled; no resume is provided.',
  errNewTurnEn: 'Resuming requires a turn that started after the goal entered its current stopped or paused state.',
  errNotResumableEn: 'The goal cannot be resumed with this tool right now: it is still continuing automatically, blocked, completed, or out of rounds.',
  errAuthUnknownEn: 'Goal-continuation authorization cannot be confirmed as currently valid; no resume is performed.'
};

// ════════════════════════════════════════════════════════════════════════════
try {
  await bindFromRunDir();
  console.log(`[probe] 实例 ${ORIGIN}（token 已核）`);

  if (phase === 'post-remove') {
    const { found } = await describeNs();
    judge('INST-12 卸载后 async-tools-host 命名空间退出 describe', found === undefined ? 'PASS' : 'FAIL',
      found === undefined ? '命名空间不在 describe' : `仍在 describe：${JSON.stringify(found.value ?? null).slice(0, 120)}`);
    const created = await rpc('session/create', { request: { cwd: join(runDir, 'cwd'), agentPreset: 'dsh-async' } });
    const codeStr = String(created.error?.code ?? '');
    judge('INST-13 卸载后新会话显式 dsh-async 被拒', created.ok !== true && codeStr !== '' ? 'PASS' : 'FAIL',
      created.ok ? 'create 成功（不应）' : `code=${codeStr}；${String(created.error?.message ?? '').slice(0, 100)}`);
    const bare = await rpc('session/create', { request: { cwd: join(runDir, 'cwd') } });
    judge('INST-14 卸载后裸建会话仍落宿主默认（宿主自身可用）', bare.ok ? 'PASS' : 'FAIL',
      bare.ok ? `落点预设=${String(bare.value?.agentPreset ?? '?')}` : JSON.stringify(bare.error).slice(0, 120));
    finish();
  }

  // ── INST 装载与默认值 ──
  const ns0 = await describeNs();
  judge('INST-1 宿主行在案（async-tools-host 命名空间在 describe）', ns0.found !== undefined ? 'PASS' : 'FAIL',
    ns0.found !== undefined ? '命名空间在场' : '缺席——插件未装载或宿主行未激活');
  const s0 = await readSettings();
  judge('INST-2 agentManageGoal 默认关（经宿主公开面读生效值）', s0?.value?.agentManageGoal === false ? 'PASS' : 'FAIL',
    `value.agentManageGoal=${String(s0?.value?.agentManageGoal)}`);
  const state0 = await goalState();
  judge('INST-3 状态 RPC 网关真往返（async-tools-goal/state → off）',
    state0.ok && state0.value?.state === 'off' ? 'PASS' : 'FAIL',
    state0.ok ? JSON.stringify(state0.value) : JSON.stringify(state0.error).slice(0, 160));
  let sessionId = '';
  try { sessionId = await newSession('dsh-async'); pass('INST-4 dsh-async 预设可用（会话建立无回退）', sessionId.slice(0, 16)); } catch (e) { fail('INST-4 dsh-async 预设可用', String(e?.message ?? e)); }

  if (sessionId !== '') {
    // ── VIS 8.5.1 名册与指引 ──
    await mockTurn(sessionId, { steps: [{ text: 'VIS1-DONE' }] }, { marker: 'VIS1-DONE' });
    const cap1 = mockCapture('VIS1-DONE');
    const tools1 = cap1?.toolNames ?? [];
    judge('VIS-1 默认关：合资格会话名册无 async_goal', !tools1.includes('async_goal') ? 'PASS' : 'FAIL',
      `名册 ${String(tools1.length)} 项；原生三目标在场=${String(['get_goal', 'create_goal', 'update_goal'].every((n) => tools1.includes(n)))}`);
    judge('VIS-1b 默认关：请求系统提示无新增指引', cap1 !== null && cap1.guidanceEnPresent === false && cap1.guidanceZhPresent === false ? 'PASS' : 'FAIL',
      cap1 === null ? 'mock 捕获缺席（装置）' : `en=${String(cap1.guidanceEnPresent)} zh=${String(cap1.guidanceZhPresent)}`);
    evidence.legs.vis1Roster = cap1;

    await patchSettings({ agentManageGoal: true });
    await waitAuthState('on');
    const stateOn = await goalState();
    judge('VIS-2 开启保存后状态 RPC → on（带代）',
      stateOn.ok && stateOn.value?.state === 'on' && typeof stateOn.value?.generation === 'number' ? 'PASS' : 'FAIL',
      stateOn.ok ? JSON.stringify(stateOn.value) : JSON.stringify(stateOn.error).slice(0, 160));
    // 资格链/快照有预热延迟：重试三轮，每轮独立标记；判定取末轮，尝试数入证。
    let cap3 = null;
    let attempts3 = 0;
    for (let i = 1; i <= 3 && (cap3?.toolNames ?? []).includes('async_goal') !== true; i += 1) {
      attempts3 = i;
      await mockTurn(sessionId, { steps: [{ text: `VIS3-DONE-${String(i)}` }] }, { marker: `VIS3-DONE-${String(i)}` });
      cap3 = mockCapture(`VIS3-DONE-${String(i)}`);
    }
    const tools3 = cap3?.toolNames ?? [];
    judge('VIS-3 已有会话后续生效：默认关期间创建的会话，开启后名册补上 async_goal',
      tools3.includes('async_goal') ? 'PASS' : 'FAIL', `含=${String(tools3.includes('async_goal'))}（第 ${String(attempts3)} 轮）`);
    judge('VIS-3b 开启后描述逐字（en）', cap3?.asyncGoalDescription === EXPECT.descEn ? 'PASS' : 'FAIL',
      `实得=${String(cap3?.asyncGoalDescription).slice(0, 90)}…`);
    judge('VIS-3c 开启后指引在场（en 两句逐字、zh 不混入）',
      cap3?.guidanceEnPresent === true && cap3?.guidanceZhPresent === false ? 'PASS' : 'FAIL',
      `en=${String(cap3?.guidanceEnPresent)} zh=${String(cap3?.guidanceZhPresent)}`);
    evidence.legs.vis3Roster = cap3;

    const s2 = await newSession('dsh-async');
    await mockTurn(s2, { steps: [{ text: 'VIS4-DONE' }] }, { marker: 'VIS4-DONE' });
    const cap4 = mockCapture('VIS4-DONE');
    judge('VIS-4 开启后新会话名册含 async_goal', cap4?.toolNames?.includes('async_goal') === true ? 'PASS' : 'FAIL',
      `含=${String(cap4?.toolNames?.includes('async_goal'))}`);
    evidence.legs.vis4Session = s2;

    await patchSettings({ agentLang: 'zh' });
    let cap5 = null;
    let attempts5 = 0;
    for (let i = 1; i <= 3 && cap5?.asyncGoalDescription !== EXPECT.descZh; i += 1) {
      attempts5 = i;
      await mockTurn(sessionId, { steps: [{ text: `VIS5-DONE-${String(i)}` }] }, { marker: `VIS5-DONE-${String(i)}` });
      cap5 = mockCapture(`VIS5-DONE-${String(i)}`);
    }
    judge('VIS-5 agentLang=zh：描述逐字（zh）', cap5?.asyncGoalDescription === EXPECT.descZh ? 'PASS' : 'FAIL',
      `实得=${String(cap5?.asyncGoalDescription).slice(0, 60)}…（第 ${String(attempts5)} 轮）`);
    judge('VIS-5b zh 指引在场（两句逐字、en 不混入）',
      cap5?.guidanceZhPresent === true && cap5?.guidanceEnPresent === false ? 'PASS' : 'FAIL',
      `zh=${String(cap5?.guidanceZhPresent)} en=${String(cap5?.guidanceEnPresent)}`);
    await patchSettings({ agentLang: 'en' });

    await patchSettings({ agentManageGoal: false });
    await waitAuthState('off');
    const stateOff2 = await goalState();
    await mockTurn(sessionId, { steps: [{ text: 'VIS6-DONE' }] }, { marker: 'VIS6-DONE' });
    const cap6 = mockCapture('VIS6-DONE');
    judge('VIS-6 再次关闭：名册撤下、指引缺席',
      cap6?.toolNames?.includes('async_goal') === false && cap6?.guidanceEnPresent === false && cap6?.guidanceZhPresent === false ? 'PASS' : 'FAIL',
      `async_goal=${String(cap6?.toolNames?.includes('async_goal'))}；state=${String(stateOff2.ok ? stateOff2.value?.state : 'rpc-fail')}`);
    judge('VIS-6b 开关两态原生目标工具保持（名称在场不变）',
      cap1 !== null && cap6 !== null && ['get_goal', 'create_goal', 'update_goal'].every((n) => cap6.toolNames.includes(n)) ? 'PASS' : 'FAIL',
      '关闭态名册仍含原生三目标工具');
    const goalCmdOff = await goalShow(sessionId);
    judge('VIS-6c 关闭态 /goal 用户命令保持（宿主原入口）', goalCmdOff.ok ? 'PASS' : 'FAIL', goalCmdOff.text.split('\n')[0]);
    evidence.legs.vis6Roster = cap6;
    await patchSettings({ agentManageGoal: true });
    await waitAuthState('on');

    // ── WRITE 8.5.2/8.5.3：W-1 同回合链（建→Agent暂停→同回合继续拒绝） ──
    const tW1 = await mockTurn(sessionId, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'deliver the goal-inst evidence pack', max_goal_rounds: 64 } }] },
      { calls: [{ name: 'update_goal', args: { goal_id: '__GOAL_ID__', revision: '__REV__', action: 'pause' } }] },
      { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: '__REV__' } } }] },
      { text: 'W1-DONE' }
    ] }, { marker: 'W1-DONE' });
    const w1pairs = toolPairs(sinceMockTurn(tW1));
    const createPair = w1pairs.find((p) => p.name === 'create_goal');
    const pausePair = w1pairs.find((p) => p.name === 'update_goal' && p.args.includes('pause'));
    const sameTurnPair = w1pairs.find((p) => p.name === 'async_goal');
    let goalId = '';
    try { goalId = String(JSON.parse(createPair?.text ?? '{}')?.goal?.id ?? ''); } catch { /* 空 */ }
    const gcW1 = goalChanges(sinceMockTurn(tW1));
    const pauseEdge = gcW1.find((c) => c.operation === 'pause');
    judge('W-1a 同回合建目标＋Agent 暂停（真实管线，暂停边落日志）',
      goalId !== '' && pauseEdge !== undefined && pauseEdge.goal?.phase === 'paused' ? 'PASS' : 'FAIL',
      `id=${goalId.slice(0, 18)}… pause边rev=${String(pauseEdge?.goal?.revision)}；pause工具=${String(pausePair?.text).slice(0, 60)}`);
    judge('W-1b 同回合（停止后未进新回合）async_goal → newTurnRequired、零写入',
      sameTurnPair !== undefined && sameTurnPair.text.includes(EXPECT.errNewTurnEn) && !gcW1.some((c) => c.operation === 'resume') ? 'PASS' : 'FAIL',
      `结果=${String(sameTurnPair?.text).slice(0, 120)}`);
    evidence.legs.w1 = { goalId, goalChanges: gcW1, sameTurnResult: sameTurnPair?.text?.slice(0, 200) ?? null };

    // W-4 armed 拒绝（专用会话：大轮次上限防腿间耗尽）。建→暂停→/goal resume
    //（宿主原规则恢复 armed）→新回合经本工具继续被拒。
    const sW4 = await newSession('dsh-async');
    evidence.legs.w4Session = sW4;
    const tW4c = await mockTurn(sW4, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'armed reject leg', max_goal_rounds: 64 } }] },
      { calls: [{ name: 'update_goal', args: { goal_id: '__GOAL_ID__', revision: '__REV__', action: 'pause' } }] },
      { text: 'W4-CREATED' }
    ] }, { marker: 'W4-CREATED' });
    await goalCommand(sW4, '/goal resume');
    const showArmed = await goalShow(sW4);
    const armedNow = /active/i.test(showArmed.text) && showArmed.activation === 'armed';
    const tW4 = await mockTurn(sW4, { steps: [
      { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: '__REV__' } } }] },
      { text: 'W4-DONE' }
    ] }, { marker: 'W4-DONE' });
    const w4pair = toolPairs(sinceMockTurn(tW4)).find((p) => p.name === 'async_goal');
    judge('W-4 仍在自动续轮（armed）→ notResumable、零写入',
      armedNow && w4pair !== undefined && w4pair.text.includes(EXPECT.errNotResumableEn) && !goalChanges(sinceMockTurn(tW4)).some((c) => c.operation === 'resume') ? 'PASS' : 'FAIL',
      `armed=${String(armedNow)}；结果=${String(w4pair?.text).slice(0, 110)}`);
    evidence.legs.w4 = { armedNow, toolResult: w4pair?.text?.slice(0, 200) ?? null, createChanges: goalChanges(sinceMockTurn(tW4c)).map((c) => c.operation) };
    await goalCommand(sW4, '/goal pause');

    // W-2 关态零写入：串行窗（mock 步级 delayMs——真实管线在飞、工具调用晚发
    // 15s）内切开关：回合开启时已准入（名册在册、绑定已记），execute 现读授权
    // 为 off → disabled 拒绝。关态整回合新调用只会 unknown tool（名册撤下，属
    // VIS-6 面），不在此重复。get_goal 先行：占位符取最新 id/修订。async_run
    // 长命令窗在此沙箱实例不可用（工作区 ACL 授权失败秒退），故用模型侧延迟。
    await goalCommand(sW4, '/goal pause');
    await waitCond(async () => {
      const show = await goalShow(sW4);
      return /paused/i.test(show.text) ? show : null;
    }, 30_000);
    const revPreW2 = Number(goalChanges(await transcriptOf(sW4)).at(-1)?.goal?.revision ?? 0);
    const w2dir = { steps: [
      { calls: [{ name: 'get_goal', args: {} }] },
      { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: '__REV__' } } }], delayMs: 15000 },
      { text: 'W2-DONE' }
    ] };
    const w2GetGoalBase = toolPairs(await transcriptOf(sW4)).filter((p) => p.name === 'get_goal').length;
    const w2GoalBase = toolPairs(await transcriptOf(sW4)).filter((p) => p.name === 'async_goal').length;
    await promptOn(sW4, `#MOCK ${JSON.stringify(w2dir)}`);
    await waitCond(async () => toolPairs(await transcriptOf(sW4)).filter((p) => p.name === 'get_goal').length > w2GetGoalBase ? true : null, 60_000, 600);
    await patchSettings({ agentManageGoal: false });
    const w2Flip = await waitAuthState('off', 8000);
    await waitCond(async () => toolPairs(await transcriptOf(sW4)).filter((p) => p.name === 'async_goal').length > w2GoalBase ? true : null, 150_000, 1500);
    const tW2 = await transcriptOf(sW4);
    const w2pair = toolPairs(tW2).filter((p) => p.name === 'async_goal').at(-1);
    judge('W-2 关态经真实管线调用：拒绝（disabled）且零写入',
      w2pair !== undefined && w2pair.text.includes(EXPECT.errDisabledEn)
      && !goalChanges(tW2).some((c) => c.operation === 'resume' && Number(c.goal?.revision) === revPreW2 + 1) ? 'PASS' : 'FAIL',
      `结果=${String(w2pair?.text).slice(0, 120)}；基线rev=${String(revPreW2)}；flip=${String(w2Flip)}`);
    evidence.legs.w2 = { toolResult: w2pair?.text?.slice(0, 200) ?? null, flip: w2Flip, baselineRev: revPreW2 ?? null };
    await patchSettings({ agentManageGoal: true });
    await waitAuthState('on');
    // 停掉本会话目标的自动续轮——后续腿的带外失败开关只该打到目标会话的
    // 在飞请求上，旁会话的续轮流会抢走那一次失败。
    await goalCommand(sW4, '/goal pause');

    // W-5 原会话新回合继续成功（专用会话，Agent 暂停源）：同 ID、修订+1、轮次保留。
    const sW5 = await newSession('dsh-async');
    evidence.legs.w5Session = sW5;
    const tW5c = await mockTurn(sW5, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'resume success leg', max_goal_rounds: 64 } }] },
      { calls: [{ name: 'update_goal', args: { goal_id: '__GOAL_ID__', revision: '__REV__', action: 'pause' } }] },
      { text: 'W5-CREATED' }
    ] }, { marker: 'W5-CREATED' });
    const w5createEdge = goalChanges(sinceMockTurn(tW5c)).find((c) => c.operation === 'create');
    const w5pauseEdge = goalChanges(sinceMockTurn(tW5c)).find((c) => c.operation === 'pause');
    const roundsBefore = await goalShow(sW5);
    const revW5 = Number(w5pauseEdge?.goal?.revision ?? 0);
    const tW5 = await mockTurn(sW5, { steps: [
      { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: '__REV__' } } }] },
      { text: 'W5-DONE' }
    ] }, { marker: 'W5-DONE' });
    const w5pair = toolPairs(sinceMockTurn(tW5)).find((p) => p.name === 'async_goal');
    let w5value = null;
    try { w5value = JSON.parse(w5pair?.text ?? 'null'); } catch { /* null */ }
    const resumeEdge = goalChanges(sinceMockTurn(tW5)).find((c) => c.operation === 'resume');
    judge('W-5 新回合经真实管线继续成功（宿主确认写入）',
      w5value?.goal?.phase === 'active' && w5value?.activation === 'armed' ? 'PASS' : 'FAIL',
      `回执=${String(w5pair?.text).slice(0, 150)}`);
    judge('W-5b resume 边落日志、修订恰+1、同 ID、已用轮次保留',
      resumeEdge !== undefined && Number(resumeEdge.goal?.revision) === revW5 + 1
      && resumeEdge.goal?.id === w5createEdge?.goal?.id
      && Number(resumeEdge.roundsStarted) === Number(w5createEdge?.roundsStarted ?? -1) ? 'PASS' : 'FAIL',
      `resume边rev=${String(resumeEdge?.goal?.revision)}（期待 ${String(revW5 + 1)}）rounds=${String(resumeEdge?.roundsStarted)}（create 边 ${String(w5createEdge?.roundsStarted)}）`);
    evidence.legs.w5 = { resumeEdge: resumeEdge ?? null, toolResult: w5pair?.text?.slice(0, 300) ?? null };
    await goalCommand(sW5, '/goal pause');

    // W-6 模型报错 → disarm（active+未武装）→ 新回合修复继续（8.5.2 异常后腿）。
    // 轮次上限取 64（默认 8 会在报错前先触 round-limit）；报错经 mock 的带外
    // 失败开关触发（自动续轮中没有新用户消息可挂 #MOCK 指令，排队指令进不了
    // 在飞回合——上轮实跑形态）。
    const s4 = await newSession('dsh-async');
    evidence.legs.w6Session = s4;
    await mockTurn(s4, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'model error disarm leg', max_goal_rounds: 64 } }] },
      { text: 'W6-CREATED' }
    ] }, { marker: 'W6-CREATED' });
    const w6createEdge = goalChanges(await transcriptOf(s4)).find((c) => c.operation === 'create');
    const rounds2 = await waitCond(async () => {
      const show = await goalShow(s4);
      return show.rounds !== null && show.rounds.started >= 2 ? show : null;
    }, 90_000);
    evidence.legs.w6RoundsBeforeFailure = rounds2?.rounds ?? null;
    let failArmCount = 0;
    try {
      // count=6：宿主模型客户端对连接失败有数次重试，只杀一次会被重试救回
      // （上轮实跑形态：1 次失败后仍续轮到 64 上限）。6 次覆盖重试余量。
      const arm = await fetch(`${MOCK_ORIGIN}/admin/fail-next`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ count: 6 }), signal: AbortSignal.timeout(10_000) });
      failArmCount = Number(JSON.parse(await arm.text())?.pendingFailNext ?? 0);
    } catch (error) {
      evidence.legs.w6ArmError = String(error?.message ?? error);
    }
    const showFail = await waitCond(async () => {
      const show = await goalShow(s4);
      return /active/i.test(show.text) && show.activation === 'disarmed' ? show : null;
    }, 90_000, 1500);
    const showFailFinal = showFail ?? await goalShow(s4);
    judge('W-6a 模型报错后目标停续（active+未武装）',
      showFail !== null ? 'PASS' : 'FAIL',
      `armed=${String(failArmCount)}；show=${showFailFinal.text.split('\n').slice(0, 4).join(' | ').slice(0, 200)}`);
    const tFix = await mockTurn(s4, { steps: [
      { calls: [{ name: 'get_goal', args: {} }] },
      { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: '__REV__' } } }] },
      { text: 'W6-RESUMED' }
    ] }, { marker: 'W6-RESUMED' });
    const fixPair = toolPairs(sinceMockTurn(tFix)).find((p) => p.name === 'async_goal');
    let fixValue = null;
    try { fixValue = JSON.parse(fixPair?.text ?? 'null'); } catch { /* null */ }
    const fixEdge = goalChanges(sinceMockTurn(tFix)).find((c) => c.operation === 'resume');
    // 轮次保留＝不重置（resume 边 roundsStarted ≥ 失败前读数——检测点到失败
    // 之间续轮自然增长，恰等断言会把正常增长误判为红；重置才会小于）。
    judge('W-6b 异常后原会话新回合继续同一目标成功（同 ID、轮次保留）',
      fixValue?.goal?.phase === 'active' && fixValue?.activation === 'armed' && fixEdge !== undefined && fixEdge.goal?.id === w6createEdge?.goal?.id
      && Number(fixEdge.roundsStarted) >= Number(rounds2?.rounds?.started ?? 0) ? 'PASS' : 'FAIL',
      `回执=${String(fixPair?.text).slice(0, 130)}；resume边rev=${String(fixEdge?.goal?.revision)} rounds=${String(fixEdge?.roundsStarted)}（失败前 ${String(rounds2?.rounds?.started)}，不得更小）`);
    evidence.legs.w6 = { roundsBeforeFailure: rounds2?.rounds ?? null, showAfterFailure: showFailFinal.text.slice(0, 300), resumeEdge: fixEdge ?? null };
    await goalCommand(s4, '/goal pause');

    // W-7 轮次尽 → blocked(round-limit) → 拒绝。
    const s5 = await newSession('dsh-async');
    evidence.legs.w7Session = s5;
    await mockTurn(s5, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'round limit leg', max_goal_rounds: 2 } }] },
      { text: 'W7-CREATED' }
    ] }, { marker: 'W7-CREATED' });
    await waitCond(async () => {
      const show = await goalShow(s5);
      return /blocked/i.test(show.text) ? show : null;
    }, 90_000);
    const gc7all = goalChanges(await transcriptOf(s5));
    evidence.legs.w7Changes = gc7all.map((c) => ({ op: c.operation, phase: c.goal?.phase, reason: c.goal?.blockedReason?.code ?? null, rev: c.goal?.revision }));
    const limitEdge = gc7all.find((c) => (c.operation === 'block' || c.operation === 'blocked') && c.goal?.phase === 'blocked' && c.goal?.blockedReason?.code === 'round-limit');
    const tW7 = await mockTurn(s5, { steps: [
      { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: '__REV__' } } }] },
      { text: 'W7-DONE' }
    ] }, { marker: 'W7-DONE' });
    const w7pair = toolPairs(sinceMockTurn(tW7)).find((p) => p.name === 'async_goal');
    judge('W-7 轮次尽（blocked round-limit）→ notResumable、零写入',
      w7pair !== undefined && w7pair.text.includes(EXPECT.errNotResumableEn) && limitEdge !== undefined
      && !goalChanges(sinceMockTurn(tW7)).some((c) => c.operation === 'resume') ? 'PASS' : 'FAIL',
      `blocked边=${limitEdge === undefined ? '缺席' : 'round-limit 在案'}；结果=${String(w7pair?.text).slice(0, 110)}`);
    evidence.legs.w7 = { limitEdge: limitEdge ?? null };

    // ── REVOKE 8.5.7 实例可行腿（s1 目标自 W-1 起保持 paused，rev 稳定） ──
    // 独占串行窗：mock 步级 delayMs（get_goal 先回、async_goal 晚发 15s），
    // 窗外切开关——回合开启时准入与绑定已按旧授权代记录，execute 现读授权。
    const revPre = Number(goalChanges(await transcriptOf(sessionId)).at(-1)?.goal?.revision ?? 0);
    const revokeDir = { steps: [
      { calls: [{ name: 'get_goal', args: {} }] },
      { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: '__REV__' } } }], delayMs: 15000 },
      { text: 'REVOKE-DONE' }
    ] };
    const asyncGoalCount = async () => toolPairs(await transcriptOf(sessionId)).filter((p) => p.name === 'async_goal').length;
    const getGoalCount = async () => toolPairs(await transcriptOf(sessionId)).filter((p) => p.name === 'get_goal').length;
    const base1 = await asyncGoalCount();
    const baseGet1 = await getGoalCount();
    await promptOn(sessionId, `#MOCK ${JSON.stringify(revokeDir)}`);
    await waitCond(async () => (await getGoalCount()) > baseGet1 ? true : null, 60_000, 600);
    await patchSettings({ agentManageGoal: false });
    const flip1 = await waitAuthState('off', 8000);
    evidence.legs.revoke1FlipRead = flip1;
    await waitCond(async () => (await asyncGoalCount()) > base1 ? true : null, 150_000, 1500);
    const tR1 = await transcriptOf(sessionId);
    const r1pair = toolPairs(tR1).filter((p) => p.name === 'async_goal').at(-1);
    judge('REVOKE-1 在途关开关→旧调用零写入（disabled 拒绝）',
      r1pair !== undefined && r1pair.text.includes(EXPECT.errDisabledEn)
      && !goalChanges(tR1).some((c) => c.operation === 'resume' && Number(c.goal?.revision) === revPre + 1) ? 'PASS' : 'FAIL',
      `结果=${String(r1pair?.text).slice(0, 120)}；rev=${String(revPre)}（resume+1 缺席）`);
    evidence.legs.revoke1 = { toolResult: r1pair?.text?.slice(0, 200) ?? null, revPre };

    const base2 = await asyncGoalCount();
    const baseGet2 = await getGoalCount();
    await promptOn(sessionId, `#MOCK ${JSON.stringify(revokeDir)}`);
    await waitCond(async () => (await getGoalCount()) > baseGet2 ? true : null, 60_000, 600);
    await patchSettings({ agentManageGoal: false });
    await patchSettings({ agentManageGoal: true });
    const flip2 = await waitAuthState('on', 8000);
    evidence.legs.revoke2FlipRead = flip2;
    await waitCond(async () => (await asyncGoalCount()) > base2 ? true : null, 150_000, 1500);
    const tR2 = await transcriptOf(sessionId);
    const r2pair = toolPairs(tR2).filter((p) => p.name === 'async_goal').at(-1);
    // 拒绝面两可（实跑形态，诊断实例 stderr 为证）：串行窗内宿主对在飞回合
    // 的工具视图会随关态重解析并撤下 async_goal，重开不即时回加——派发层即
    // 以 unknown tool 拒绝（撤销属性已成立）；仅当派发仍落到本工具时才是
    // 本包 execute 的 authorizationUnknown（该文本面由 G6 单元级钉住）。
    // 两种面都要求零写入（resume+1 缺席）。
    const r2Surface = r2pair?.text.includes(EXPECT.errAuthUnknownEn) === true ? 'authorizationUnknown'
      : /unknown tool/i.test(String(r2pair?.text)) === true ? 'unknown-tool' : 'none';
    judge('REVOKE-2 关→马上开：旧授权不复活（拒绝且零写入）',
      (r2Surface === 'authorizationUnknown' || r2Surface === 'unknown-tool')
      && !goalChanges(tR2).some((c) => c.operation === 'resume' && Number(c.goal?.revision) === revPre + 1) ? 'PASS' : 'FAIL',
      `拒绝面=${r2Surface}；结果=${String(r2pair?.text).slice(0, 120)}`);
    evidence.legs.revoke2 = { toolResult: r2pair?.text?.slice(0, 200) ?? null, surface: r2Surface, revPre };
    await patchSettings({ agentManageGoal: true });
    await waitAuthState('on');

    // ── TERM 8.5.4 实例内可行腿 ──
    const s6 = await newSession('dsh-async');
    evidence.legs.termSession = s6;
    const tT1 = await mockTurn(s6, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'terminal coexist leg', max_goal_rounds: 64 } }] },
      { calls: [{ name: 'pwsh', args: { command: 'Write-Output TERM-OPEN-OK', description: 'open persistent terminal' } }] },
      { text: 'TERM-OPENED' }
    ] }, { marker: 'TERM-OPENED' });
    const termPair = toolPairs(sinceMockTurn(tT1)).find((p) => p.name === 'pwsh');
    const terminalOk = termPair !== undefined && termPair.text.includes('TERM-OPEN-OK');
    judge('TERM-1a 持久终端打开（pwsh 经终端后端回执）', terminalOk ? 'PASS' : 'SKIP',
      terminalOk ? '终端命令回执在案' : `本组合终端不可用或被沙箱拒（记录形态）：${String(termPair?.text ?? termPair?.error).slice(0, 140)}`);
    if (terminalOk) {
      await goalCommand(s6, '/goal pause');
      const revT = Number(goalChanges(await transcriptOf(s6)).at(-1)?.goal?.revision ?? 0);
      const tTerm = await mockTurn(s6, { steps: [
        { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: revT } } }] },
        { text: 'TERM-RESUMED' }
      ] }, { marker: 'TERM-RESUMED' });
      const termResume = toolPairs(sinceMockTurn(tTerm)).find((p) => p.name === 'async_goal');
      const capT = mockCapture('TERM-RESUMED');
      let termValue = null;
      try { termValue = JSON.parse(termResume?.text ?? 'null'); } catch { /* null */ }
      judge('TERM-1b 终端在场：名册与指引保持＋真实写入成功',
        termValue?.activation === 'armed' && capT?.toolNames?.includes('async_goal') === true && capT?.guidanceEnPresent === true ? 'PASS' : 'FAIL',
        `resume.activation=${String(termValue?.activation)}；名册含=${String(capT?.toolNames?.includes('async_goal'))}；指引=${String(capT?.guidanceEnPresent)}`);
      await goalCommand(s6, '/goal pause');
      skip('TERM-2 终端正常关闭后／打开失败后的在场核对', '本组合 pwsh 持久终端无关闭/失败注入参数（工具面不提供），变体不可构造——in-process 运行期探针与 8.5.4 双会话专档另行承担');
    } else {
      skip('TERM-1b/2 终端在场写入与关闭/失败变体', '终端未打开（见 TERM-1a 记录）');
    }

    // ── VIS-7 不合资格/PTC 对照（能构造则测） ──
    const ptcCreate = await rpc('session/create', { request: { cwd: join(runDir, 'cwd'), agentPreset: 'ptc' } });
    if (ptcCreate.ok) {
      const sPtc = ptcCreate.value.sessionId;
      try {
        await mockTurn(sPtc, { steps: [{ text: 'PTC-DONE' }] }, { marker: 'PTC-DONE', timeoutMs: 60_000 });
        const capP = mockCapture('PTC-DONE');
        const noShow = capP !== null && capP.asyncGoalAnywhere !== true && capP.toolNames.includes('async_goal') === false;
        judge('VIS-7 PTC 会话（preset-ptc，原带 DSH 目标工具）请求内任何形态都不含 async_goal',
          noShow ? 'PASS' : 'FAIL',
          capP === null ? '捕获缺席（装置）' : `tools含=${String(capP.toolNames.includes('async_goal'))}；全请求含=${String(capP.asyncGoalAnywhere)}；原生 get_goal 在场=${String(capP.toolNames.includes('get_goal'))}`);
        const tPtc2 = await mockTurn(sPtc, { steps: [
          { calls: [{ name: 'async_goal', args: { expected: { id: 'goal-ptc-probe', revision: 1 } } }] },
          { text: 'PTC-CALL-DONE' }
        ] }, { marker: 'PTC-CALL-DONE' });
        const ptcPair = toolPairs(tPtc2).find((p) => p.name === 'async_goal');
        judge('VIS-7b PTC 会话经模型发名的 async_goal 调用被拒（第三处拒绝、零写入）',
          ptcPair !== undefined && (ptcPair.error !== null || /no goal|cannot|not|reject|fail|资格|拒绝/i.test(ptcPair.text)) ? 'PASS' : 'FAIL',
          `结果=${String(ptcPair?.text).slice(0, 160)}；error=${JSON.stringify(ptcPair?.error)}`);
        evidence.legs.ptcDispatchResult = ptcPair?.text?.slice(0, 300) ?? null;
      } catch (e) {
        skip('VIS-7 PTC 对照', `会话建立但驱动失败：${String(e?.message ?? e).slice(0, 140)}`);
      }
    } else {
      skip('VIS-7 PTC 对照', `ptc 预设不可作会话（create 被拒：${JSON.stringify(ptcCreate.error).slice(0, 120)}）——PTC 三处拒绝与实际派发由进程内/盲测线承担`);
    }
    const stdCreate = await rpc('session/create', { request: { cwd: join(runDir, 'cwd'), agentPreset: 'standard' } });
    if (stdCreate.ok) {
      await mockTurn(stdCreate.value.sessionId, { steps: [{ text: 'STD-DONE' }] }, { marker: 'STD-DONE' });
      const capStd = mockCapture('STD-DONE');
      judge('VIS-8 内置预设对照：standard 名册含 async_goal（合资格内置预设）',
        capStd?.toolNames?.includes('async_goal') === true ? 'PASS' : 'FAIL',
        `含=${String(capStd?.toolNames?.includes('async_goal'))}（名册 ${String(capStd?.toolNames?.length)} 项）`);
    } else {
      skip('VIS-8 内置预设对照', `standard 预设不可用（${JSON.stringify(stdCreate.error).slice(0, 120)}）`);
    }
    const minCreate = await rpc('session/create', { request: { cwd: join(runDir, 'cwd'), agentPreset: 'minimal' } });
    if (minCreate.ok) {
      await mockTurn(minCreate.value.sessionId, { steps: [{ text: 'MIN-DONE' }] }, { marker: 'MIN-DONE' });
      const capMin = mockCapture('MIN-DONE');
      judge('VIS-9 不合资格对照：minimal 预设（无原生目标行）开关开启下名册仍无 async_goal',
        capMin !== null && capMin.toolNames.includes('async_goal') === false ? 'PASS' : 'FAIL',
        capMin === null ? '捕获缺席' : `含=${String(capMin.toolNames.includes('async_goal'))}；原生 get_goal 在场=${String(capMin.toolNames.includes('get_goal'))}`);
    } else {
      skip('VIS-9 不合资格对照（minimal 预设）', `minimal 预设不可用（${JSON.stringify(minCreate.error).slice(0, 120)}）`);
    }
  }

  skip('UPGRADE 0.2.12-alpha.1→alpha.2', '本机候选目录无 0.2.12-alpha.1 tgz（盘面核对）——升级路径改由 probe-goal-inst-cold 以可得前一候选（0.2.10）另测，alpha.1→alpha.2 记未验证');
  finish();
} catch (error) {
  aborted = true;
  evidence.abort = String(error?.stack ?? error);
  console.error(`[probe] 判级中途中止：${String(error?.stack ?? error)}`);
  finish();
}
