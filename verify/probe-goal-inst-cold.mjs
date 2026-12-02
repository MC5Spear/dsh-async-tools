/**
 * 目标继续 async_goal 的冷重启／卸载探针（候选 0.2.12-alpha.2+dsh.0.2.2；
 * 需求 §8.5.2/8.5.3 停止锚 e–f 的实例腿＋§8.2 安装卸载实例层）。
 *
 * ## 形态（受限沙箱适配）
 *
 * 本探针**不派生任何子进程**（沙箱在进程创建层击杀脚本内 spawn；进程终止
 * 用宿主侧 Stop-Process 完成）。装载、启动、终止均由调用方以直接命令分相
 * 驱动；本脚本只做网关 RPC、转录读取与判级：
 *
 *   相位 boot1（首启）：INST 默认关；设置开＋持久化写；建目标（armed 自动
 *   轮）；W-7 轮次尽 → blocked(round-limit)；W-6 模型报错（mock 带外失败
 *   开关）→ active+未武装；COLD-2d 开态名册含 async_goal。
 *   相位 boot2（同 HOME 冷重启后）：设置持久化读回；状态 RPC on；原目标
 *   回落 active+未武装（锚 e/f 会话起点回落）；async_goal 继续成功。
 *   相位 boot3（官方卸载后重启）：命名空间退出 describe；显式 dsh-async 会
 *   话被拒；裸建会话落宿主默认；（磁盘残留由调用方核对）。
 *
 * 判据与退出码同其他探针：0 无 FAIL；1 有 FAIL；2 装置故障。
 *
 * 用法：
 *   node verify/probe-goal-inst-cold.mjs --phase boot1|boot2|boot3 \
 *     --url-log <Start-Process 重定向的 url.log> --evidence <目录> \
 *     [--session <boot1 记录的会话 ID>] [--mock-log <mock jsonl>]
 * @module dsh-async-tools/verify/probe-goal-inst-cold
 */
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authCookieFromFirstHop, assertApiNotRedirected } from './_auth.mjs';

const argv = process.argv.slice(2);
const argOf = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined; };
const phase = argOf('phase');
const urlLogPath = argOf('url-log');
const evidenceDir = argOf('evidence');
const prevSession = argOf('session');
const mockLogPath = argOf('mock-log');
/** mock 模型服务地址（带外失败开关用；默认=补丁路由的固定端口）。 */
const MOCK_ORIGIN = argOf('mock-origin') ?? 'http://127.0.0.1:60337';
if (phase === undefined || urlLogPath === undefined || evidenceDir === undefined) {
  console.error('用法：--phase boot1|boot2|boot3 --url-log <文件> --evidence <目录> [--session <id>] [--mock-log <jsonl>] [--mock-origin <url>]');
  process.exit(2);
}
mkdirSync(evidenceDir, { recursive: true });
const verdicts = [];
const store = { at: new Date().toISOString(), phase, legs: {}, verdicts };
let aborted = false;
function judge(name, kind, detail = '') {
  verdicts.push({ name, kind, detail: String(detail).slice(0, 600) });
  console.log(`${kind}  ${name}${detail === '' ? '' : `  —— ${String(detail).slice(0, 240)}`}`);
}
const fail = (n, d = '') => judge(n, 'FAIL', d);
const skip = (n, d) => judge(n, 'SKIP', d);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
function finish() {
  writeFileSync(join(evidenceDir, `cold-${phase}.json`), `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  const failed = verdicts.filter((v) => v.kind === 'FAIL').length;
  console.log(failed === 0 && !aborted ? `\n判定：无 FAIL（PASS ${String(verdicts.filter((v) => v.kind === 'PASS').length)}／SKIP ${String(verdicts.filter((v) => v.kind === 'SKIP').length)}）` : `\n判定：FAIL ${String(failed)}${aborted ? '＋中途故障' : ''}`);
  process.exit(failed === 0 && !aborted ? 0 : 1);
}
process.on('uncaughtException', (e) => { aborted = true; console.error(`[cold] 未捕获异常：${String(e?.stack ?? e)}`); finish(); });
process.on('unhandledRejection', (r) => { aborted = true; console.error(`[cold] 未处理拒绝：${String(r)}`); finish(); });

// ── 绑定实例（token 只从重定向日志读） ───────────────────────────────────────
let raw = '';
try { raw = readFileSync(urlLogPath, 'utf8'); } catch (error) {
  console.error(`[cold] FAULT: 读不到 url 日志（${urlLogPath}）：${String(error?.message ?? error)}`);
  process.exit(2);
}
const m = raw.match(/https?:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9._~%-]+/);
if (m === null) {
  console.error(`[cold] FAULT: url 日志里没有就绪 URL（实例未起或未就绪）：${raw.slice(0, 200)}`);
  process.exit(2);
}
const u = new URL(m[0]);
const ORIGIN = u.origin;
const COOKIE = authCookieFromFirstHop(await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(30_000) }), ORIGIN);
console.log(`[cold] 相位 ${phase}：实例 ${ORIGIN}（token 已核）`);

// ── RPC 与会话工具（与活体探针同法） ─────────────────────────────────────────
async function rpc(endpoint, body) {
  const res = await fetch(`${ORIGIN}/api/${endpoint}`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: COOKIE }, redirect: 'manual',
    body: JSON.stringify({ type: 'client-request', rpcId: `cg-${Math.random().toString(36).slice(2, 10)}`, method: endpoint, payload: { args: body } }),
    signal: AbortSignal.timeout(90_000)
  });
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
const CWD = join(dirname(fileURLToPath(import.meta.url)), '..', '.local', 'runtime', 'dev-roles', 'goal-inst-cold', 'cwd');
async function transcriptOf(sessionId) {
  const listing = await rpcOk('session/list', { _request: {} });
  const row = listing.items.find((i) => i.sessionId === sessionId);
  if (row === undefined) throw new Error('会话消失');
  return rpcOk('session/page', { request: { address: { kind: 'session', sessionId }, throughSeq: row.projections.asOfSeq, maxMessages: 1200 } });
}
function goalChanges(transcript) {
  return (transcript.records ?? []).filter((r) => r.event?.type === 'goal/change')
    .map((r) => ({ seq: r.event.seq, operation: r.event.data?.operation, goal: r.event.data?.goal, roundsStarted: r.event.data?.roundsStarted }));
}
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
      pairs.push({ name: call?.name ?? '?', args: call?.args ?? '', text, error: e.data?.error ?? null });
    }
  }
  return pairs;
}
async function newSession(preset) {
  const created = await rpcOk('session/create', { request: { cwd: CWD, agentPreset: preset } });
  return created.sessionId;
}
async function promptOn(sessionId, text) {
  await rpcOk('session/prompt', { request: { requestId: `cg-${Math.random().toString(36).slice(2, 10)}`, sessionId, mode: 'queue', content: [{ type: 'text', text }], clientTimeZone: 'Asia/Shanghai' } });
}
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
    const tailText = recs.flatMap((r) => (r.event?.data?.message?.content ?? []).map((b) => String(b.text ?? ''))).join('\n') + toolPairs({ records: recs }).map((p) => p.text).join('\n');
    if (marker !== undefined && tailText.includes(marker)) return t;
    if (recs.some((r) => r.event?.type === 'turn/end') && Date.now() - lastGrowth > 900) return t;
    if (Date.now() > deadline) return t;
  }
}
async function goalCommand(sessionId, line) {
  return rpc('commands/execute', { agentId: sessionId, line, submittedAttachments: [] });
}
async function goalShow(sessionId) {
  const r = await goalCommand(sessionId, '/goal');
  const text = r.ok ? String(r.value?.text ?? JSON.stringify(r.value)) : `ERROR ${JSON.stringify(r.error)}`;
  const rounds = /Rounds:\s*(\d+)\/(\d+)/.exec(text);
  return { ok: r.ok, text, rounds: rounds ? { started: Number(rounds[1]), max: Number(rounds[2]) } : null, activation: /Activation:\s*(\w+)/.exec(text)?.[1] ?? null };
}
async function describeNs() {
  const described = await rpcOk('settings/describe', {});
  return (described.namespaces ?? []).find((n) => (n.ns ?? n.namespace ?? n.id) === 'async-tools-host') ?? null;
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
async function readMockCapture(marker) {
  if (mockLogPath === undefined || !existsSync(mockLogPath)) return null;
  try {
    const lines = readFileSync(mockLogPath, 'utf8').trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const e = JSON.parse(lines[i]);
      if (e.directive !== null && e.directive !== undefined && JSON.stringify(e.directive).includes(marker)) return e;
    }
  } catch { /* 尽力而为 */ }
  return null;
}
/** 武装 mock 带外失败开关（自动续轮中没有新用户消息可挂 #MOCK 指令——排队
 * 指令进不了在飞回合；count=6 覆盖宿主模型客户端的重试余量）。 */
async function armModelFailure(count = 6) {
  const res = await fetch(`${MOCK_ORIGIN}/admin/fail-next`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ count }), signal: AbortSignal.timeout(10_000)
  });
  return Number(JSON.parse(await res.text())?.pendingFailNext ?? 0);
}

try {
  if (phase === 'boot1') {
    const ns0 = await describeNs();
    judge('COLD-1 候选宿主行在案', ns0 !== null ? 'PASS' : 'FAIL', ns0 === null ? '命名空间缺席' : '在场');
    const field0 = ns0?.value?.settings?.agentManageGoal;
    judge('INST-2 全新 HOME 默认关（describe 生效值）', field0 === false ? 'PASS' : 'FAIL', `agentManageGoal=${String(field0)}`);
    const state0 = await rpc('async-tools-goal/state', {});
    judge('INST-3 状态 RPC 网关真往返（全新 HOME → off）', state0.ok && state0.value?.state === 'off' ? 'PASS' : 'FAIL',
      state0.ok ? JSON.stringify(state0.value) : JSON.stringify(state0.error).slice(0, 160));
    await rpcOk('settings/update', { ns: 'async-tools-host', patch: { settings: { agentManageGoal: true } } });
    const stateOn = await rpc('async-tools-goal/state', {});
    judge('COLD-2a 设置开＋状态 RPC → on', stateOn.ok && stateOn.value?.state === 'on' ? 'PASS' : 'FAIL',
      stateOn.ok ? JSON.stringify(stateOn.value) : JSON.stringify(stateOn.error).slice(0, 160));
    // 建目标（armed 自动轮）：冷重启腿的载具。
    const s1 = await newSession('dsh-async');
    store.legs.session = s1;
    await mockTurn(s1, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'cold restart fallback leg', max_goal_rounds: 512 } }] },
      { text: 'COLD-CREATED' }
    ] }, { marker: 'COLD-CREATED' });
    const gc1 = goalChanges(await transcriptOf(s1));
    const createEdge = gc1.find((c) => c.operation === 'create');
    judge('COLD-2b 建目标成功（armed、自动轮在跑）', createEdge !== undefined ? 'PASS' : 'FAIL',
      `id=${String(createEdge?.goal?.id).slice(0, 18)}… cap=${String(createEdge?.goal?.maxGoalRounds)}`);
    const rounds2 = await waitCond(async () => {
      const show = await goalShow(s1);
      return show.rounds !== null && show.rounds.started >= 2 ? show : null;
    }, 90_000);
    store.legs.roundsBeforeKill = rounds2?.rounds ?? null;
    judge('COLD-2c 目标自动轮已跑 ≥2 轮（重启前在途形态）', rounds2 !== null ? 'PASS' : 'FAIL', JSON.stringify(rounds2?.rounds ?? null));
    // 暂停 s1：后续 W-6 的带外失败开关只该打到目标会话的在飞请求上，本会话
    // 的自动续轮流会抢走那几次失败。
    await goalCommand(s1, '/goal pause');
    store.legs.revisionBeforeKill = goalChanges(await transcriptOf(s1)).at(-1)?.goal?.revision ?? null;
    store.legs.showBeforeKill = (await goalShow(s1)).text.slice(0, 240);
    // W-7：轮次尽（另一会话，小 cap）。
    const s2 = await newSession('dsh-async');
    await mockTurn(s2, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'round limit cold leg', max_goal_rounds: 2 } }] },
      { text: 'W7C-CREATED' }
    ] }, { marker: 'W7C-CREATED' });
    const blockedShow = await waitCond(async () => {
      const show = await goalShow(s2);
      return /blocked/i.test(show.text) ? show : null;
    }, 90_000);
    const limitEdge = goalChanges(await transcriptOf(s2)).find((c) => /block/i.test(String(c.operation))
      && (c.goal?.blockedReason?.code === 'round-limit' || String(c.goal?.blockedReason ?? '').startsWith('round-limit')));
    judge('W-7 轮次尽 → blocked(round-limit)（宿主原生行为，补偿活体腿）', blockedShow !== null && limitEdge !== undefined ? 'PASS' : 'FAIL',
      blockedShow === null ? '90s 内未 blocked' : `${blockedShow.text.split('\n').slice(0, 3).join(' | ').slice(0, 140)}；边=${limitEdge === undefined ? '缺席' : '在案'}`);
    store.legs.w7 = { edge: limitEdge ?? null, ops: goalChanges(await transcriptOf(s2)).map((c) => c.operation).join(',') };
    // W-6：模型报错 → active+未武装（宿主原生行为，补偿活体腿）——带外失败
    // 开关触发（排队 #MOCK 指令进不了自动续轮回合）。
    const s3 = await newSession('dsh-async');
    await mockTurn(s3, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'model error disarm cold leg', max_goal_rounds: 512 } }] },
      { text: 'W6C-CREATED' }
    ] }, { marker: 'W6C-CREATED' });
    await waitCond(async () => {
      const show = await goalShow(s3);
      return show.rounds !== null && show.rounds.started >= 2 ? show : null;
    }, 90_000);
    const armedFail = await armModelFailure();
    const showFail = await waitCond(async () => {
      const show = await goalShow(s3);
      return /active/i.test(show.text) && show.activation === 'disarmed' ? show : null;
    }, 120_000, 1500);
    const showFailFinal = showFail ?? await goalShow(s3);
    judge('W-6 模型报错后目标停续（active+未武装）', showFail !== null ? 'PASS' : 'FAIL',
      `armed=${String(armedFail)}；${showFailFinal.text.split('\n').slice(0, 4).join(' | ').slice(0, 200)}`);
    store.legs.w6 = { showAfterFailure: showFailFinal.text.slice(0, 300) };
    // 名册对照（冷装置复核：开态名册含 async_goal——P0 修复后应绿）。
    await mockTurn(s1, { steps: [{ text: 'COLD-ROSTER' }] }, { marker: 'COLD-ROSTER' });
    const cap = await readMockCapture('COLD-ROSTER');
    judge('COLD-2d 开态名册含 async_goal（冷装置与活体探针同判）',
      cap !== null && cap.toolNames.includes('async_goal') === true ? 'PASS' : 'FAIL',
      cap === null ? '捕获缺席（装置）' : `含=${String(cap.toolNames.includes('async_goal'))}（名册 ${String(cap.toolNames.length)} 项）`);
    finish();
  }

  if (phase === 'boot1b') {
    // W-7：轮次尽（operation 实名 block/blocked 双匹配）。
    const s2 = await newSession('dsh-async');
    await mockTurn(s2, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'round limit cold leg b', max_goal_rounds: 2 } }] },
      { text: 'W7B-CREATED' }
    ] }, { marker: 'W7B-CREATED' });
    const blockedShow = await waitCond(async () => {
      const show = await goalShow(s2);
      return /blocked/i.test(show.text) ? show : null;
    }, 90_000);
    const limitEdge = goalChanges(await transcriptOf(s2)).find((c) => /block/i.test(String(c.operation))
      && (c.goal?.blockedReason?.code === 'round-limit' || String(c.goal?.blockedReason ?? '').startsWith('round-limit')));
    judge('W-7 轮次尽 → blocked(round-limit)（宿主原生行为，补偿活体腿）', blockedShow !== null && limitEdge !== undefined ? 'PASS' : 'FAIL',
      blockedShow === null ? '90s 内未 blocked' : `${blockedShow.text.split('\n').slice(0, 3).join(' | ').slice(0, 140)}；边=${limitEdge === undefined ? '缺席' : '在案'}`);
    store.legs.w7 = { edge: limitEdge ?? null, ops: goalChanges(await transcriptOf(s2)).map((c) => c.operation).join(',') };
    // W-6：模型报错 → 等待解除落定（重试退避可能数分钟）。
    const s3 = await newSession('dsh-async');
    store.legs.w6Session = s3;
    await mockTurn(s3, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'model error disarm cold leg b', max_goal_rounds: 512 } }] },
      { text: 'W6B-CREATED' }
    ] }, { marker: 'W6B-CREATED' });
    await waitCond(async () => {
      const show = await goalShow(s3);
      return show.rounds !== null && show.rounds.started >= 2 ? show : null;
    }, 90_000);
    const armedFailB = await armModelFailure();
    const showFail = await waitCond(async () => {
      const show = await goalShow(s3);
      return /active/i.test(show.text) && show.activation === 'disarmed' ? show : null;
    }, 150_000, 1500);
    judge('W-6 模型报错后目标停续（active+未武装）', showFail !== null ? 'PASS' : 'FAIL',
      showFail === null ? `armed=${String(armedFailB)}；150s 内未解除；末读数=${(await goalShow(s3)).text.split('\n').slice(0, 4).join(' | ').slice(0, 160)}` : `armed=${String(armedFailB)}；${showFail.text.split('\n').slice(0, 4).join(' | ').slice(0, 160)}`);
    store.legs.w6 = { showAfterFailure: (showFail ?? await goalShow(s3)).text.slice(0, 300) };
    await goalCommand(s3, '/goal pause');
    finish();
  }

  if (phase === 'arm') {
    // 重启回落腿的载具：cap 4096 保证判级窗口内不可能跑爆，杀点形态＝active+armed。
    const s = await newSession('dsh-async');
    await mockTurn(s, { steps: [
      { calls: [{ name: 'create_goal', args: { objective: 'cold restart fallback leg 2', max_goal_rounds: 4096 } }] },
      { text: 'ARM-CREATED' }
    ] }, { marker: 'ARM-CREATED' });
    const show = await waitCond(async () => {
      const g = await goalShow(s);
      return g.rounds !== null && g.rounds.started >= 2 && g.activation === 'armed' && /active/i.test(g.text) ? g : null;
    }, 90_000);
    judge('ARM 载具就绪（active+armed、≥2 轮）', show !== null ? 'PASS' : 'FAIL', JSON.stringify(show?.rounds ?? null));
    store.legs.session = s;
    store.legs.show = show?.text.slice(0, 200) ?? null;
    console.log(`ARM-SESSION ${s}`);
    finish();
  }

  if (phase === 'boot2') {
    if (prevSession === undefined) { console.error('[cold] FAULT: boot2 需要 --session（boot1 记录的会话）'); process.exit(2); }
    const ns = await describeNs();
    judge('COLD-3a agentManageGoal=true 冷重启后读回仍 true', ns?.value?.settings?.agentManageGoal === true ? 'PASS' : 'FAIL',
      `value=${String(ns?.value?.settings?.agentManageGoal)}`);
    const state = await rpc('async-tools-goal/state', {});
    judge('COLD-3b 状态 RPC 冷重启后仍 on（网关真往返）', state.ok && state.value?.state === 'on' ? 'PASS' : 'FAIL',
      state.ok ? JSON.stringify(state.value) : JSON.stringify(state.error).slice(0, 160));
    const show = await goalShow(prevSession);
    judge('COLD-3c 冷重启后原目标回落 active+未武装（会话起点回落）',
      /active/i.test(show.text) && show.activation === 'disarmed' ? 'PASS' : 'FAIL',
      show.text.split('\n').slice(0, 4).join(' | ').slice(0, 200));
    store.legs.showAfterRestart = show.text.slice(0, 240);
    // async_goal 继续尝试：P0 修复后应成功（冷重启回落 active+未武装＝可继续
    // 状态，新回合经真实管线 resume）。
    const t = await mockTurn(prevSession, { steps: [
      { calls: [{ name: 'get_goal', args: {} }] },
      { calls: [{ name: 'async_goal', args: { expected: { id: '__GOAL_ID__', revision: '__REV__' } } }] },
      { text: 'COLD-RESUME-ATTEMPT' }
    ] }, { marker: 'COLD-RESUME-ATTEMPT' });
    const pair = toolPairs(t).filter((p) => p.name === 'async_goal').at(-1);
    let resumeValue = null;
    try { resumeValue = JSON.parse(pair?.text ?? 'null'); } catch { /* null */ }
    judge('COLD-4 冷重启后原会话新回合 async_goal 继续成功（active+armed 回执）',
      resumeValue?.goal?.phase === 'active' && resumeValue?.activation === 'armed' ? 'PASS' : 'FAIL',
      `结果=${String(pair?.text).slice(0, 140)}`);
    finish();
  }

  if (phase === 'boot3') {
    const ns = await describeNs();
    judge('UN-2a 卸载后重启：async-tools-host 退出 describe', ns === null ? 'PASS' : 'FAIL',
      ns === null ? '命名空间缺席' : `仍在：${JSON.stringify(ns.value ?? null).slice(0, 120)}`);
    const rejected = await rpc('session/create', { request: { cwd: CWD, agentPreset: 'dsh-async' } });
    judge('UN-2b 显式 dsh-async 会话被拒（可读错误）', rejected.ok !== true ? 'PASS' : 'FAIL',
      rejected.ok ? 'create 成功（不应）' : `code=${String(rejected.error?.code ?? '')} ${String(rejected.error?.message ?? '').slice(0, 100)}`);
    const bare = await rpc('session/create', { request: { cwd: CWD } });
    judge('UN-2c 裸建会话落宿主默认（宿主自身无恙）', bare.ok ? 'PASS' : 'FAIL',
      bare.ok ? `落点=${String(bare.value?.agentPreset ?? '?')}` : JSON.stringify(bare.error).slice(0, 120));
    let state = null;
    let stateGone = false;
    try {
      state = await rpc('async-tools-goal/state', {});
    } catch (error) {
      // 网关对已卸载插件的 RPC 端点回 HTTP 404／非 JSON——端点消失即预期。
      stateGone = /not found|非 JSON/i.test(String(error?.message ?? error));
    }
    judge('UN-2d 状态 RPC 随插件卸载消失（404/未知方法）', stateGone || state?.ok !== true ? 'PASS' : 'FAIL',
      stateGone ? `端点消失（${String(state === null ? 'http-404' : '')}）` : state?.ok ? 'RPC 仍应答（不应）' : JSON.stringify(state?.error).slice(0, 120));
    finish();
  }
  console.error(`[cold] FAULT: 未知相位 ${phase}`);
  process.exit(2);
} catch (error) {
  aborted = true;
  store.abort = String(error?.stack ?? error);
  console.error(`[cold] 判级中途中止：${String(error?.stack ?? error)}`);
  finish();
}
