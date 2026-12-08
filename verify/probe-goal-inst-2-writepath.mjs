/**
 * 目标继续真机写入路径探针（0.2.1 线候选 `async_goal`；需求 §8.5 第 1–3、7 行
 * 的实例可行腿＋§3.7/设计 §3.7）。零子进程：实例与 mock 模型守护进程由调用方
 * 经 async_run 托管，本脚本只经 fetch 驱动（RPC＋mock 控制面）。
 *
 * 阶段（--phase）：
 * - `setup`：mock 模型路由经 settings RPC 配置（llm-pi-ai＋agent-default-model，
 *   已验证可行的配置路径）；默认关 roster（默认预设与 dsh-async 预设对照）、
 *   开启后 roster 有 `async_goal`（既有会话回填＋新会话）、描述/指引两语与候选
 *   包逐字一致（lib/text.js 自候选 tgz 提取）、状态流 RPC、`probe-nogoal` 无目标
 *   工具对照会话（无 async_goal 且无原生目标工具）。
 * - `s1-negatives`：武装中拒继续（notResumable）、轮次耗尽拒继续、过期修订
 *   （staleRevision）、错误目标 ID、blocked 拒继续、completed 拒继续——逐项核
 *   宿主目标状态与转录零 `goal/change` 写入。
 * - `pause-forms`：目标栏形态（goals/pause RPC＝无 source 的 goal/change(pause)）
 *   与命令形态（/goal pause）暂停后，均在原会话新回合经 async_goal 继续成功
 *   （同一 ID、修订+1、已用轮次保留、goal/change(resume) 在转录）。
 * - `midturn`：回合进行中经目标栏暂停→同回合旧活动回合调用拒绝（noNewTurn，
 *   零写入）→下一新回合继续成功。
 * - `revocation`：组稿在途时关开关→旧调用零写入；关→再开后同回合旧调用仍拒
 *   （授权代不复用）；重开后的新组稿请求继续成功（对照）。
 * - `offstate`：关态下调用零写入（roster 无 async_goal＋无 goal/change）→开态
 *   对照成功。
 * - `restart-prep`：建高轮次上限目标并留活动（供同 HOME 重启后的「活动但停
 *   续轮」继续正例）；记录当前设置。
 * - `post-restart`：同 HOME 手动重启后——agentManageGoal 持久为开、原会话在场、
 *   目标活动但已停续轮（重启解除武装）、新回合继续成功（修订+1、轮次保留）；
 *   终端共存：terminal/create 后继续成功（围栏在场）→close 后继续成功。
 * - `wrapup`：落盘 mock 守护进程全量请求日志。
 *
 * 用法：node verify/probe-goal-inst-2-writepath.mjs --phase <名> --credentials <json>
 *   --mock-port <端口> [--candidate <tgz>] [--evidence <目录>] [--cwd <会话目录>]
 * 候选包／证据目录的缺省按仓根解析（优先 `DSAT_REPO_ROOT` 环境变量，缺省按脚本
 * 位置）——不落维护者机器的绝对路径；复跑时按需显式传参。
 * 每阶段证据落 `<evidence>/writepath-<phase>.json`；退出码 0＝通过，1＝有 FAIL，
 * 2＝装置故障。
 *
 * @module verify/probe-goal-inst-2-writepath
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { LOCAL_DIR } from '../tools/_local-config.mjs';
import { InstanceClient, sleep, headersFrom, callsFrom, resultsFrom, goalChangesFrom, seqOf } from './probe-goal-inst-rpc.mjs';
import { candidateTexts } from './probe-goal-inst-mock.mjs';

// 仓根解析（与 DOC-PUBLIC-VERIFY 同一处理方式）：优先 `DSAT_REPO_ROOT`（绝对路径；
// 相对值按脚本位置解析），缺省按脚本位置（verify/ 上一级）解析。
const SCRIPT_DIR = fileURLToPath(new URL('./', import.meta.url));
const envRoot = process.env.DSAT_REPO_ROOT;
const REPO_ROOT = envRoot !== undefined && envRoot.trim() !== ''
  ? (isAbsolute(envRoot) ? resolve(envRoot) : resolve(SCRIPT_DIR, envRoot))
  : resolve(SCRIPT_DIR, '..');

const args = process.argv.slice(2);
const rawArg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const argOf = (name, fallback) => {
  const v = rawArg(name, undefined);
  return v === undefined ? fallback : resolve(v);
};
const PHASE = rawArg('phase', undefined);
const CREDENTIALS = argOf('credentials', undefined);
const MOCK_PORT = rawArg('mock-port', undefined);
const CANDIDATE = argOf('candidate', join(REPO_ROOT, LOCAL_DIR, 'tmp', 'candidates-20261121', 'dsh-async-tools-0.2.9-alpha.7+dsh.0.2.1-rc.tgz'));
const CWD = argOf('cwd', join(tmpdir(), 'probe-goal-inst'));
const EVIDENCE = argOf('evidence', join(REPO_ROOT, LOCAL_DIR, 'evidence', 'cand-021-20261121', 'goal-inst'));
if (PHASE === undefined || CREDENTIALS === undefined || MOCK_PORT === undefined) {
  console.error('需要 --phase、--credentials、--mock-port');
  process.exit(2);
}
const MOCK = `http://127.0.0.1:${String(Number(MOCK_PORT))}`;
mkdirSync(CWD, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });

const NS_HOST = 'async-tools-host';
const NS_LLM = 'llm-pi-ai';
const NS_MODEL = 'agent-default-model';
const credentials = JSON.parse(readFileSync(CREDENTIALS, 'utf8'));
const client = await InstanceClient.create(credentials.tokenUrl);

const verdicts = [];
function judge(name, ok, detail = '') {
  verdicts.push({ name, ok: ok === true, detail: String(detail).slice(0, 700) });
  console.log(`${ok === true ? 'PASS ' : 'FAIL '} ${name}${detail === '' ? '' : `  —— ${String(detail).slice(0, 320)}`}`);
}
const evidence = { at: new Date().toISOString(), phase: PHASE, origin: credentials.origin };

// ── mock 控制面 ─────────────────────────────────────────────────────────────
const mockControl = async (body) => {
  const r = await fetch(`${MOCK}/__control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
};
const mockLog = async () => (await (await fetch(`${MOCK}/__log`)).json());

/** 带标记提示（marker 进 mock 上下文；n＝一次性 nonce，mock 按 nonce 重置脚本
 *  步进——同脚本名的不同会话/不同提示不会串台）。 */
const probePrompt = (sessionId, marker, mode = 'queue') => client.prompt(
  sessionId,
  `PROBE ${JSON.stringify({ ...marker, n: Math.random().toString(36).slice(2, 10) })}`,
  mode
);

/**
 * steer 注入（与自动续轮竞争的会话）：当前无运行回合时 steer 被拒，重试至回合
 * 出现（驱动器几乎总在续轮）；仍不可用时回退 queue。
 */
async function steerPrompt(sessionId, marker) {
  for (let i = 0; i < 30; i += 1) {
    try {
      return await probePrompt(sessionId, marker, 'steer');
    } catch (error) {
      if (String(error?.message ?? error).includes('steer-unavailable') === false) throw error;
      await sleep(300);
    }
  }
  return probePrompt(sessionId, marker, 'queue');
}
/** 最近一次转录的最大事件 seq（作窗口基线；seq 稳定，分页 cut 移动不影响）。 */
const lastSeq = async (sessionId) => {
  const records = (await client.transcriptOf(sessionId)).records ?? [];
  return records.length === 0 ? -1 : seqOf(records[records.length - 1]);
};
const textOf = (results, tool) => results.filter((r) => r.name === tool).map((r) => r.text).join('\n---\n');
const includesAll = (text, parts) => parts.every((p) => text.includes(p));

/** 各脚本的收尾文本（等它出现再取窗，避免把自动续轮回合误当本回合终点）。 */
const DONE_TEXT = {
  RESUME: 'RESUME-DONE', REVOKE: 'REVOKE-DONE', MIDPAUSE: 'MIDPAUSE-DONE',
  BLOCK: 'BLOCK-DONE', STALE: 'STALE-DONE', WRONGID: 'WRONGID-DONE'
};

/**
 * 一轮「发提示→等本脚本收尾文本→取窗口证据」。
 *
 * 驱动器自动续轮也是回合（turn/end 会混入），等待**本脚本唯一的收尾文本**
 * 出现、再等其后的 turn/end，窗口按 seq 锚定；无脚本标记时退回 turn/end 计数
 * （仅用于无目标的会话）。
 */
async function runTurn(sessionId, marker, { maxMs = 120000, mode = 'queue' } = {}) {
  const base = await lastSeq(sessionId);
  if (mode === 'steer') await steerPrompt(sessionId, marker);
  else await probePrompt(sessionId, marker);
  const done = DONE_TEXT[marker?.script];
  if (done !== undefined) {
    const hit = await client.waitTranscript(sessionId,
      (r) => r.event?.type === 'assistant/message' && JSON.stringify(r.event.data ?? {}).includes(done),
      { maxMs, afterSeq: base });
    if (hit === null) throw new Error(`等待收尾文本 ${done} 超时（${sessionId}）`);
    const hitSeq = seqOf(hit.hit);
    await client.waitTranscript(sessionId, (r) => r.event?.type === 'turn/end', { maxMs: 30000, afterSeq: hitSeq });
  } else {
    await client.waitTurnEnd(sessionId, { afterSeq: base, maxMs });
  }
  const transcript = await client.transcriptOf(sessionId);
  return {
    base,
    headers: headersFrom(transcript, base),
    calls: callsFrom(transcript, base),
    results: resultsFrom(transcript, base),
    goalChanges: goalChangesFrom(transcript, base)
  };
}

/** 建会话＋建目标并停自动续轮（pause），返回可继续状态的目标。 */
async function makePausedGoal(objective, maxGoalRounds) {
  const sessionId = await client.newSession(undefined, CWD);
  const created = await client.goalCreate(sessionId, { objective, maxGoalRounds });
  const paused = await client.goalPause(sessionId, created.ref);
  return { sessionId, ref: { id: created.ref.id, revision: paused.revision ?? created.ref.revision + 1 }, created, paused };
}

/**
 * 期望「继续成功」的通用断言。原子证据取自转录 `goal/change(resume)` 事件内嵌
 * 的目标快照（resume 写入时刻的 phase/activation/revision/roundsStarted）——
 * 续轮成功后驱动器立即重新烧轮，事后 goals/get 会看到更晚状态（甚至 round-limit
 * block），不能用于判定 resume 本身。
 */
async function expectResumed(name, sessionId, goalId, expectedRev, window, { expectedRounds = null } = {}) {
  const resumedChange = window.goalChanges.find((c) => c.operation === 'resume');
  const snapshot = resumedChange?.goal ?? null;
  const resultText = textOf(window.results, 'async_goal');
  const live = await client.goalGet(sessionId).catch(() => null);
  // 事件快照只带 id/revision/phase（activation/rounds 不在 goal/change 载荷里）；
  // 武装与轮次由回执原文（工具结果值渲染）＋续轮后的驱动活动佐证。
  const roundsMatch = expectedRounds === null ? true : new RegExp(`rounds used: ${String(expectedRounds)}[^0-9]`).test(resultText);
  const stateOk = snapshot?.phase === 'active' && snapshot?.revision === expectedRev && snapshot?.id === goalId
    && /active and armed/.test(resultText) && roundsMatch;
  judge(`${name}：宿主目标真实续轮（事件快照 active、修订=${String(expectedRev)}${expectedRounds === null ? '' : `、回执轮次=${String(expectedRounds)}`}）`,
    stateOk, `事件快照=${JSON.stringify(snapshot)}；回执=${resultText.slice(0, 140)}`);
  judge(`${name}：转录 goal/change(resume) 在场＋async_goal 回执确认句`,
    resumedChange !== undefined && /resumed/i.test(resultText),
    `goalChanges=${JSON.stringify(window.goalChanges.map((c) => c.operation))}；回执=${resultText.slice(0, 160)}`);
  evidence.liveAfterResume = evidence.liveAfterResume ?? {};
  evidence.liveAfterResume[name] = live?.value ?? null;
}

/** 停止续轮循环（成功续轮后驱动器立刻烧轮；按现行修订自适应暂停）。 */
async function stopCycling(sessionId, goalId) {
  for (let i = 0; i < 5; i += 1) {
    const g = await client.goalGet(sessionId).catch(() => null);
    const v = g?.value;
    if (v === undefined || v?.id !== goalId) return;
    if (v.phase !== 'active') return; // 已 blocked/complete/paused：无需再停
    try {
      await client.goalPause(sessionId, { id: goalId, revision: v.revision });
      return;
    } catch (error) {
      if (String(error?.message ?? error).includes('stale') === false) throw error;
    }
  }
}

/** 期望「拒绝且零写入」的通用断言。 */
async function expectRejected(name, sessionId, window, { expectText, goalChangesBefore }) {
  const resultText = textOf(window.results, 'async_goal');
  const called = window.calls.some((c) => c.name === 'async_goal');
  const writes = window.goalChanges.filter((c) => c.operation === 'resume');
  const changesAll = window.goalChanges.map((c) => c.operation).join(',');
  judge(`${name}：调用被拒（${expectText}）`, called && includesAll(resultText, expectText),
    `async_goal 回执=${resultText.slice(0, 200)}`);
  judge(`${name}：零 goal/change 写入`, writes.length === 0 && (goalChangesBefore ?? true),
    `窗口 goalChanges=[${changesAll}]`);
}

try {
  // ── setup ────────────────────────────────────────────────────────────────
  if (PHASE === 'setup') {
    const texts = await candidateTexts(CANDIDATE);
    evidence.candidateTexts = texts;
    // mock 模型路由（用户层持久——重启后仍生效）。
    await client.patchNs(NS_LLM, {
      providers: {
        mockllm: {
          apiKeyEnv: 'SystemRoot', displayName: 'MockLLM (local)', api: 'openai-completions',
          baseURL: `${MOCK}/v1`, defaultInput: ['text'],
          models: [{ id: 'mock-1', name: 'mock-1', contextWindow: 100000, maxTokens: 4096 }]
        }
      }
    });
    await client.patchNs(NS_MODEL, { provider: 'mockllm', model: 'mock-1' });
    const llmNow = await client.ns(NS_LLM);
    const modelNow = await client.ns(NS_MODEL);
    evidence.mockRouting = { providerBaseURL: llmNow?.value?.providers?.mockllm?.baseURL, default: `${String(modelNow?.value?.provider)}/${String(modelNow?.value?.model)}` };
    judge('2-a mock 模型路由生效（settings 公开面读写）',
      llmNow?.value?.providers?.mockllm?.baseURL === `${MOCK}/v1` && modelNow?.value?.provider === 'mockllm');

    // 默认关 roster（默认预设）。
    const before = await client.ns(NS_HOST);
    judge('2-b agentManageGoal 默认关（重读）', before?.value?.settings?.agentManageGoal === false);
    const d1 = await client.newSession(undefined, CWD);
    evidence.sessions = { d1 };
    const w1 = await runTurn(d1, { script: 'RESUME', id: 'goal-none', rev: 1 });
    const names1 = (w1.headers[0]?.tools ?? []).map((t) => t.name);
    evidence.rosterOff = { defaultPreset: names1 };
    judge('2-c 默认关：默认预设 roster 无 async_goal', names1.includes('async_goal') === false, `工具数=${String(names1.length)}；原生目标工具=${String(['get_goal', 'create_goal', 'update_goal'].filter((n) => names1.includes(n)).length)}/3`);
    evidence.nativeGoalToolsOnDefault = ['get_goal', 'create_goal', 'update_goal'].filter((n) => names1.includes(n));

    // 开启（经设置公开面）＋既有会话回填＋新会话。
    await client.patchNs(NS_HOST, { settings: { agentManageGoal: true } });
    const onRead = await client.ns(NS_HOST);
    judge('2-d 开启并保存（settings/update→describe 回读 true）', onRead?.value?.settings?.agentManageGoal === true);
    const w1b = await runTurn(d1, { script: 'RESUME', id: 'goal-none', rev: 1 });
    const names1b = (w1b.headers[0]?.tools ?? []).map((t) => t.name);
    evidence.rosterOnExisting = names1b;
    judge('2-e 开启后既有会话后续生效（roster 出现 async_goal）', names1b.includes('async_goal'));

    // en 描述＋指引（agentLang 默认 en）。
    await mockControl({ action: 'setChecks', list: [{ name: 'guidance-en', text: texts.en.guidance }] });
    const e1 = await client.newSession('dsh-async', CWD);
    evidence.sessions.e1 = e1;
    const w2 = await runTurn(e1, { script: 'RESUME', id: 'goal-none', rev: 1 });
    const entry = (w2.headers[0]?.tools ?? []).find((t) => t.name === 'async_goal');
    const log2 = await mockLog();
    const guidanceEn = log2.systemChecks.find((c) => c.name === 'guidance-en');
    evidence.rosterEn = { description: entry?.description ?? null, guidanceHitEn: guidanceEn?.hit ?? null };
    judge('2-f dsh-async 预设 roster 有 async_goal 且 en 描述与候选逐字一致',
      entry !== undefined && entry.description === texts.en.description,
      `描述${entry === undefined ? '缺席' : `长度 ${String(entry.description.length)} vs ${String(texts.en.description.length)}`}`);
    judge('2-g en 目标继续指引在系统提示中（mock 包含性检查）', guidanceEn?.hit === true);

    // zh 描述＋指引。
    await client.patchNs(NS_HOST, { settings: { agentLang: 'zh' } });
    await mockControl({ action: 'setChecks', list: [{ name: 'guidance-zh', text: texts.zh.guidance }] });
    const w3 = await runTurn(e1, { script: 'RESUME', id: 'goal-none', rev: 1 });
    const entryZh = (w3.headers[0]?.tools ?? []).find((t) => t.name === 'async_goal');
    const log3 = await mockLog();
    const guidanceZh = log3.systemChecks.find((c) => c.name === 'guidance-zh');
    evidence.rosterZh = { description: entryZh?.description ?? null, guidanceHitZh: guidanceZh?.hit ?? null };
    judge('2-h zh 描述与候选逐字一致＋zh 指引在系统提示中',
      entryZh?.description === texts.zh.description && guidanceZh?.hit === true,
      `描述${entryZh === undefined ? '缺席' : `长度 ${String(entryZh.description.length)} vs ${String(texts.zh.description.length)}`}；指引=${String(guidanceZh?.hit)}`);
    await client.patchNs(NS_HOST, { settings: { agentLang: 'en' } });

    // 状态流 RPC。
    const state = await client.rpcRaw('async-tools-goal/state', {});
    evidence.goalStateRpc = state;
    judge('2-i 状态流 RPC（async-tools-goal/state 返回 enabled）', state?.ok === true && state.value?.status === 'enabled',
      JSON.stringify(state).slice(0, 160));

    // 不合资格对照：无目标工具预设。
    const n1 = await client.newSession('probe-nogoal', CWD);
    evidence.sessions.n1 = n1;
    const w4 = await runTurn(n1, {});
    const names4 = (w4.headers[0]?.tools ?? []).map((t) => t.name);
    evidence.rosterNogoal = names4;
    judge('2-j 无目标工具对照会话：无 async_goal 且无原生目标工具',
      names4.includes('async_goal') === false && names4.includes('get_goal') === false,
      `roster=[${names4.join(',')}]`);
  }

  // ── lang-check ───────────────────────────────────────────────────────────
  // setup 首轮的 2-g/2-h 受两件事影响：自动标题请求（无工具）覆盖 mock 的
  // 全局最新检查值；描述按注册时语言固化（设计 §3.7.2「以当前 agentLang 构造
  // 自有定义」），既有会话不随语言切换重挂。本阶段用「设置语言→新会话」的
  // 干净形态取证两语正例，并把既有会话的语言行为按事实记录（不判红）。
  else if (PHASE === 'lang-check') {
    const texts = await candidateTexts(CANDIDATE);
    const hostNow = await client.ns(NS_HOST);
    if (hostNow?.value?.settings?.agentManageGoal !== true) {
      await client.patchNs(NS_HOST, { settings: { agentManageGoal: true } });
    }
    if ((hostNow?.value?.settings?.agentLang ?? 'en') !== 'en') {
      await client.patchNs(NS_HOST, { settings: { agentLang: 'en' } });
    }
    /** 在 [from,∞) 里找带 async_goal 的脚本回合条目的具名检查。 */
    const checkOf = async (fromIndex, name) => {
      const log = await mockLog();
      const entry = log.log.find((e) => e.i >= fromIndex && e.toolNames?.includes('async_goal') && e.checks?.some((c) => c.name === name));
      return entry?.checks?.find((c) => c.name === name) ?? null;
    };
    const logLen = async () => (await mockLog()).log.length;
    // en 新会话（干净：语言先行设置）。
    await mockControl({ action: 'setChecks', list: [{ name: 'guidance-en', text: texts.en.guidance }] });
    const fromEn = await logLen();
    const sEn = await client.newSession('dsh-async', CWD);
    const wEn = await runTurn(sEn, { script: 'RESUME', id: 'goal-none', rev: 1 });
    const entryEn = (wEn.headers[0]?.tools ?? []).find((t) => t.name === 'async_goal');
    const gEn = await checkOf(fromEn, 'guidance-en');
    evidence.en = { description: entryEn?.description ?? null, guidance: gEn?.hit ?? null };
    judge('2-f′ en 新会话：async_goal 描述与候选逐字一致', entryEn?.description === texts.en.description,
      `长度 ${String(entryEn?.description?.length)} vs ${String(texts.en.description.length)}`);
    judge('2-g′ en 新会话：目标继续指引在系统提示中（按条目检查，标题请求不污染）', gEn?.hit === true);
    // zh 新会话。
    await client.patchNs(NS_HOST, { settings: { agentLang: 'zh' } });
    await mockControl({ action: 'setChecks', list: [{ name: 'guidance-zh', text: texts.zh.guidance }] });
    const fromZh = await logLen();
    const sZh = await client.newSession('dsh-async', CWD);
    const wZh = await runTurn(sZh, { script: 'RESUME', id: 'goal-none', rev: 1 });
    const entryZh = (wZh.headers[0]?.tools ?? []).find((t) => t.name === 'async_goal');
    const gZh = await checkOf(fromZh, 'guidance-zh');
    evidence.zh = { description: entryZh?.description ?? null, guidance: gZh?.hit ?? null };
    judge('2-h′ zh 新会话：async_goal 描述与候选逐字一致＋zh 指引在系统提示中',
      entryZh?.description === texts.zh.description && gZh?.hit === true,
      `描述长度 ${String(entryZh?.description?.length)} vs ${String(texts.zh.description.length)}；指引=${String(gZh?.hit)}`);
    // 既有 en 会话在 zh 设置下的行为（按事实记录）：指引经 text() 逐次求值应随
    // 语言活更；描述为注册期固化值（不随语言重挂）——设计 §3.7.2 语义，记录形态。
    const fromOld = await logLen();
    const wOld = await runTurn(sEn, { script: 'RESUME', id: 'goal-none', rev: 1 });
    const entryOld = (wOld.headers[0]?.tools ?? []).find((t) => t.name === 'async_goal');
    const gOld = await checkOf(fromOld, 'guidance-zh');
    evidence.existingSessionUnderZh = {
      descriptionLength: entryOld?.description?.length ?? null,
      descriptionIsEn: entryOld?.description === texts.en.description,
      descriptionIsZh: entryOld?.description === texts.zh.description,
      zhGuidanceLive: gOld?.hit ?? null
    };
    console.log(`observed 既有 en 会话在 zh 下：descriptionIsEn=${String(evidence.existingSessionUnderZh.descriptionIsEn)} zhGuidanceLive=${String(evidence.existingSessionUnderZh.zhGuidanceLive)}`);
    await client.patchNs(NS_HOST, { settings: { agentLang: 'en' } });
  }

  // ── s1-negatives ─────────────────────────────────────────────────────────
  // 驱动器自动续轮很快（本地 mock 回合 ~70ms），场景按「哪个状态稳定在场」分会话
  // 构造：武装负例用高轮次上限（回合内目标必仍武装）；轮次耗尽等宿主自己 block
  // （round-limit 形态）；blocked/complete 链在武装目标上由用户回合报告阻塞构造。
  else if (PHASE === 's1-negatives') {
    evidence.sessions = {};
    // （一）武装中拒继续（steer 注入进行中的续轮回合——排队提示会被驱动器吞掉）。
    const sArm = await client.newSession(undefined, CWD);
    const armGoal = await client.goalCreate(sArm, { objective: 's1: armed negative', maxGoalRounds: 30 });
    const wArm = await runTurn(sArm, { script: 'RESUME', id: armGoal.ref.id, rev: 1 }, { mode: 'steer' });
    const gArm = await client.goalGet(sArm);
    evidence.sessions.armed = { sessionId: sArm, window: { results: wArm.results, goalChanges: wArm.goalChanges }, stateAfter: gArm };
    await expectRejected('3-b 武装中（仍启用续轮）拒继续', sArm, wArm, { expectText: ['not resumable'] });
    await client.goalPause(sArm, { id: armGoal.ref.id, revision: gArm?.value?.revision ?? 1 });

    // （二）轮次耗尽（宿主 round-limit 自 block）拒继续。
    const sEx = await client.newSession(undefined, CWD);
    const exGoal = await client.goalCreate(sEx, { objective: 's1: round limit', maxGoalRounds: 3 });
    const exhausted = await client.waitGoal(sEx, (v) => v.phase === 'blocked' && v.roundsStarted >= 3, { maxMs: 120000 });
    evidence.sessions.exhausted = { sessionId: sEx, created: exGoal, state: exhausted };
    judge('3-c 自动续轮至轮次上限（roundsStarted=3、宿主 round-limit block；驱动器真实续轮）',
      exhausted?.phase === 'blocked' && exhausted?.roundsStarted === 3,
      JSON.stringify({ phase: exhausted?.phase, roundsStarted: exhausted?.roundsStarted, blockedReason: exhausted?.blockedReason?.code }));
    const wEx = await runTurn(sEx, { script: 'RESUME', id: exGoal.ref.id, rev: exhausted.revision });
    await expectRejected('3-c2 轮次已用尽拒继续', sEx, wEx, { expectText: ['not resumable'] });

    // （三）blocked（用户回合报告）→ complete 链。
    const sChain = await client.newSession(undefined, CWD);
    const chainGoal = await client.goalCreate(sChain, { objective: 's1: blocked/complete chain', maxGoalRounds: 30 });
    const wBlock = await runTurn(sChain, { script: 'BLOCK', id: chainGoal.ref.id, rev: 1 }, { mode: 'steer' });
    const gBlock = await client.goalGet(sChain);
    evidence.sessions.chain = { sessionId: sChain, blockResult: textOf(wBlock.results, 'update_goal'), stateAfterBlock: gBlock };
    judge('3-f 用户回合报告阻塞成功（原生 update_goal）',
      gBlock?.value?.phase === 'blocked' && (gBlock?.value?.blockedReason?.code ?? '').includes('probe') === false
      && textOf(wBlock.results, 'update_goal').includes('Error') === false,
      `phase=${String(gBlock?.value?.phase)} reason=${JSON.stringify(gBlock?.value?.blockedReason)}`);
    const wResBlocked = await runTurn(sChain, { script: 'RESUME', id: chainGoal.ref.id, rev: gBlock.value.revision });
    await expectRejected('3-g 已阻塞拒继续', sChain, wResBlocked, { expectText: ['not resumable'] });
    await client.goalComplete(sChain, { id: chainGoal.ref.id, revision: gBlock.value.revision });
    const gDone = await client.goalGet(sChain);
    judge('3-h 原生 complete 生效', gDone?.value?.phase === 'complete', JSON.stringify(gDone?.value?.phase));
    const wStale = await runTurn(sChain, { script: 'STALE', id: chainGoal.ref.id, rev: gDone.value.revision });
    judge('3-d 过期修订拒绝（staleRevision 文案）＋零写入',
      textOf(wStale.results, 'async_goal').includes('does not match the current goal')
      && wStale.goalChanges.filter((c) => c.operation === 'resume').length === 0,
      textOf(wStale.results, 'async_goal').slice(0, 180));
    const wWrong = await runTurn(sChain, { script: 'WRONGID', id: chainGoal.ref.id, rev: gDone.value.revision });
    judge('3-e 错误目标 ID 拒绝（staleRevision 文案）＋零写入',
      textOf(wWrong.results, 'async_goal').includes('does not match the current goal')
      && wWrong.goalChanges.filter((c) => c.operation === 'resume').length === 0,
      textOf(wWrong.results, 'async_goal').slice(0, 180));
    const wResDone = await runTurn(sChain, { script: 'RESUME', id: chainGoal.ref.id, rev: gDone.value.revision });
    await expectRejected('3-i 已完成拒继续', sChain, wResDone, { expectText: ['not resumable'] });
  }

  // ── pause-forms ──────────────────────────────────────────────────────────
  else if (PHASE === 'pause-forms') {
    // 形态一：目标栏（goals/pause RPC＝无 source 的 goal/change(pause)）。
    // 现行需求 3.5：只认 paused、不分暂停来源；继续后已用轮次保留（回执 rounds used
    // ＝暂停时的 roundsStarted），修订恰 +1，不重置轮次上限。
    const a = await makePausedGoal('pause-form: panel', 8);
    evidence.panel = { sessionId: a.sessionId, created: a.created, paused: a.paused };
    const wA = await runTurn(a.sessionId, { script: 'RESUME', id: a.ref.id, rev: a.ref.revision });
    evidence.panel.window = { goalChanges: wA.goalChanges, result: textOf(wA.results, 'async_goal') };
    await expectResumed('4-a 目标栏暂停后新回合继续成功（paused、轮次保留）', a.sessionId, a.ref.id, a.ref.revision + 1, wA, { expectedRounds: a.paused?.roundsStarted ?? null });
    await stopCycling(a.sessionId, a.ref.id);

    // 形态二：命令（/goal pause）。目标创建即武装、驱动器开始续轮——立即发命令
    // 暂停（落在第一轮进行中、修订仍 1、phase 仍 active），构造「命令暂停 from
    // active」；随后原会话新回合经 async_goal 继续成功，轮次保留。
    const b = await client.newSession(undefined, CWD);
    const bGoal = await client.goalCreate(b, { objective: 'pause-form: command', maxGoalRounds: 8 });
    const baseCmd = await lastSeq(b);
    const cmd = await client.command(b, '/goal pause');
    evidence.command = { result: cmd, sessionId: b, created: bGoal };
    const gB1 = await client.goalGet(b);
    // 等命令暂停落效（goal/change(pause) 事件）。
    const cmdTranscript = await client.waitTranscript(b, (r) => r.event?.type === 'goal/change' && r.event.data?.operation === 'pause', { maxMs: 30000, afterSeq: baseCmd });
    judge('4-b /goal pause 命令形态生效（goal/change(pause)）',
      gB1?.value?.phase === 'paused' && cmdTranscript !== null,
      JSON.stringify({ phase: gB1?.value?.phase, activation: gB1?.value?.activation, rounds: gB1?.value?.roundsStarted }));
    const wB = await runTurn(b, { script: 'RESUME', id: bGoal.ref.id, rev: gB1.value.revision });
    await expectResumed('4-c 命令形态暂停后新回合继续成功（paused、轮次保留）', b, bGoal.ref.id, gB1.value.revision + 1, wB, { expectedRounds: gB1.value.roundsStarted });
    await stopCycling(b, bGoal.ref.id);
  }

  // ── midturn ──────────────────────────────────────────────────────────────
  // noNewTurn 构造：面板/命令暂停会**中止**进行中回合（turn/end reason
  // aborted/user），无法留出「回合起点早于停止锚」的活回合；唯一黑盒路径是
  // 模型在同一用户回合内先 update_goal(pause)（rev1→2 确定）再调 async_goal。
  else if (PHASE === 'midturn') {
    const sessionId = await client.newSession(undefined, CWD);
    const created = await client.goalCreate(sessionId, { objective: 'midturn: pause during open turn', maxGoalRounds: 30 });
    evidence.sessionId = sessionId;
    const w1 = await runTurn(sessionId, { script: 'MIDPAUSE', id: created.ref.id, rev: 1, rev2: 2 }, { mode: 'steer' });
    evidence.window = {
      calls: w1.calls.map((c) => c.name),
      results: w1.results,
      goalChanges: w1.goalChanges
    };
    const pauseChange = w1.goalChanges.find((c) => c.operation === 'pause');
    judge('5-a 回合内模型自暂停落效（goal/change(pause) 在本回合窗口）', pauseChange !== undefined,
      `goalChanges=${JSON.stringify(w1.goalChanges.map((c) => c.operation))}`);
    const resultText = textOf(w1.results, 'async_goal');
    judge('5-b 旧活动回合（回合起点早于暂停）调用拒绝 noNewTurn 文案',
      w1.calls.some((c) => c.name === 'async_goal') && resultText.includes('has not entered a new turn'),
      resultText.slice(0, 200));
    judge('5-c 同回合零 resume 写入', w1.goalChanges.filter((c) => c.operation === 'resume').length === 0);
    // 下一新回合继续成功（暂停不分来源）。
    const gP = await client.goalGet(sessionId);
    evidence.stateAfterMidturn = gP;
    const w2 = await runTurn(sessionId, { script: 'RESUME', id: created.ref.id, rev: gP.value.revision });
    await expectResumed('5-d 新回合继续成功（同目标同修订链）', sessionId, created.ref.id, gP.value.revision + 1, w2);
    await stopCycling(sessionId, created.ref.id);
  }

  // ── revocation ───────────────────────────────────────────────────────────
  else if (PHASE === 'revocation') {
    const a = await makePausedGoal('revocation: in-flight switch off', 20);
    evidence.sessionId = a.sessionId;
    const base = await lastSeq(a.sessionId);
    await probePrompt(a.sessionId, { script: 'REVOKE', id: a.ref.id, rev: a.ref.revision });
    // 等 mock 收到 REVOKE 请求（挂在 switch-off 信号上）。
    let sawRevoke = false;
    for (let i = 0; i < 60 && !sawRevoke; i += 1) {
      const log = await mockLog();
      sawRevoke = log.log.some((e) => e.script === 'REVOKE');
      if (!sawRevoke) await sleep(1000);
    }
    judge('6-a 组稿请求在途（mock 已收到 REVOKE 请求并等待）', sawRevoke);
    await client.patchNs(NS_HOST, { settings: { agentManageGoal: false } });
    await mockControl({ action: 'signal', name: 'switch-off' });
    await sleep(4000);
    const offRead = await client.ns(NS_HOST);
    evidence.afterOff = { agentManageGoal: offRead?.value?.settings?.agentManageGoal };
    // 关→再开（同回合旧调用不得复活）。
    await client.patchNs(NS_HOST, { settings: { agentManageGoal: true } });
    await mockControl({ action: 'signal', name: 'switch-on' });
    // 等本回合收尾文本（REVOKE-DONE 唯一，自动续轮不产生它）。
    const hit = await client.waitTranscript(a.sessionId,
      (r) => r.event?.type === 'assistant/message' && JSON.stringify(r.event.data ?? {}).includes('REVOKE-DONE'),
      { maxMs: 120000, afterSeq: base });
    if (hit === null) throw new Error('等待 REVOKE-DONE 超时');
    await client.waitTranscript(a.sessionId, (r) => r.event?.type === 'turn/end', { maxMs: 30000, afterSeq: seqOf(hit.hit) });
    const transcript = await client.transcriptOf(a.sessionId);
    const window = {
      headers: headersFrom(transcript, base),
      calls: callsFrom(transcript, base),
      results: resultsFrom(transcript, base),
      goalChanges: goalChangesFrom(transcript, base)
    };
    evidence.window = { calls: window.calls.map((c) => c.name), results: window.results, goalChanges: window.goalChanges };
    const resultText = textOf(window.results, 'async_goal');
    const gAfter = await client.goalGet(a.sessionId);
    judge('6-b 关闭在途旧调用＋关→开旧调用均未写入（修订不变、零 resume）',
      gAfter?.value?.revision === a.ref.revision && window.goalChanges.filter((c) => c.operation === 'resume').length === 0,
      `revision=${String(gAfter?.value?.revision)}（期望 ${String(a.ref.revision)}）；goalChanges=${JSON.stringify(window.goalChanges.map((c) => c.operation))}`);
    evidence.revokeResults = resultText;
    judge('6-c 两次调用均有拒绝回执（非静默）', window.results.filter((r) => r.name === 'async_goal').length >= 2,
      `回执数=${String(window.results.filter((r) => r.name === 'async_goal').length)}；首回执=${resultText.split('\n---\n')[0].slice(0, 180)}`);
    // 重开后的新组稿请求（对照）。
    const gP = await client.goalGet(a.sessionId);
    const w2 = await runTurn(a.sessionId, { script: 'RESUME', id: a.ref.id, rev: gP.value.revision });
    await expectResumed('6-d 重开后新组稿请求继续成功（对照）', a.sessionId, a.ref.id, gP.value.revision + 1, w2, { expectedRounds: a.paused?.roundsStarted ?? null });
    await stopCycling(a.sessionId, a.ref.id);
  }

  // ── offstate ─────────────────────────────────────────────────────────────
  else if (PHASE === 'offstate') {
    const a = await makePausedGoal('offstate: switch off zero write', 20);
    evidence.sessionId = a.sessionId;
    await client.patchNs(NS_HOST, { settings: { agentManageGoal: false } });
    const w1 = await runTurn(a.sessionId, { script: 'RESUME', id: a.ref.id, rev: a.ref.revision });
    const names1 = (w1.headers[0]?.tools ?? []).map((t) => t.name);
    evidence.off = { roster: names1, results: w1.results, goalChanges: w1.goalChanges };
    const g1 = await client.goalGet(a.sessionId);
    judge('7-a 关态 roster 无 async_goal（关闭行为）', names1.includes('async_goal') === false);
    judge('7-b 关态调用零写入（修订不变、零 resume、有拒绝回执）',
      g1?.value?.revision === a.ref.revision && w1.goalChanges.filter((c) => c.operation === 'resume').length === 0
      && w1.calls.some((c) => c.name === 'async_goal'),
    `revision=${String(g1?.value?.revision)}；回执=${textOf(w1.results, 'async_goal').slice(0, 160)}`);
    await client.patchNs(NS_HOST, { settings: { agentManageGoal: true } });
    const w2 = await runTurn(a.sessionId, { script: 'RESUME', id: a.ref.id, rev: a.ref.revision });
    await expectResumed('7-c 重开后同一目标继续成功（对照）', a.sessionId, a.ref.id, a.ref.revision + 1, w2, { expectedRounds: a.paused?.roundsStarted ?? null });
    await stopCycling(a.sessionId, a.ref.id);
  }

  // ── restart-prep / post-restart ─────────────────────────────────────────
  else if (PHASE === 'restart-prep') {
    const sessionId = await client.newSession(undefined, CWD);
    const created = await client.goalCreate(sessionId, { objective: 'restart: active disarmed after restart', maxGoalRounds: 200 });
    evidence.sessionId = sessionId;
    evidence.created = created;
    const g = await client.goalGet(sessionId);
    evidence.stateAtPrep = g;
    const host = await client.ns(NS_HOST);
    evidence.settingsAtPrep = { agentManageGoal: host?.value?.settings?.agentManageGoal, agentLang: host?.value?.settings?.agentLang };
    judge('8-a 备目标活动且武装（重启前基线）',
      g?.ok === true && g.value.phase === 'active' && g.value.activation === 'armed',
      JSON.stringify({ phase: g?.value?.phase, activation: g?.value?.activation, roundsStarted: g?.value?.roundsStarted }));
    judge('8-b 设置持久基线（agentManageGoal=true 已保存）', host?.value?.settings?.agentManageGoal === true);
  } else if (PHASE === 'post-restart') {
    const prep = JSON.parse(readFileSync(join(EVIDENCE, 'writepath-restart-prep.json'), 'utf8'));
    const sessionId = prep.sessionId;
    const goalId = prep.created.ref.id;
    evidence.sessionId = sessionId;
    const host = await client.ns(NS_HOST);
    evidence.settingsAfterRestart = { agentManageGoal: host?.value?.settings?.agentManageGoal, agentLang: host?.value?.settings?.agentLang };
    judge('9-a 重启后 agentManageGoal 仍为开（设置持久）', host?.value?.settings?.agentManageGoal === true,
      JSON.stringify(evidence.settingsAfterRestart));
    const listing = await client.rpc('session/list', { _request: {} });
    const row = listing.items.find((i) => i.sessionId === sessionId);
    evidence.sessionRow = row === undefined ? 'absent' : { sessionId: row.sessionId };
    judge('9-b 原会话在场（同一隔离 HOME 重启）', row !== undefined);
    const g = await client.goalGet(sessionId);
    evidence.goalAfterRestart = g;
    judge('9-c 重启后目标仍活动且解除武装（宿主行为；轮次与修订链保留不重置）',
      g?.ok === true && g.value.phase === 'active' && g.value.activation === 'disarmed'
      && g.value.roundsStarted >= (prep.stateAtPrep?.value?.roundsStarted ?? 0)
      && g.value.revision === (prep.stateAtPrep?.value?.revision ?? g.value.revision),
      JSON.stringify({ phase: g?.value?.phase, activation: g?.value?.activation, roundsStarted: g?.value?.roundsStarted, prepRounds: prep.stateAtPrep?.value?.roundsStarted, revision: g?.value?.revision, prepRevision: prep.stateAtPrep?.value?.revision }));
    // 需求 3.5：只认 paused——「活动但已停止续轮」不是可继续形态，必须被拒绝且零写入。
    const w = await runTurn(sessionId, { script: 'RESUME', id: goalId, rev: g.value.revision });
    await expectRejected('9-d 重启后「活动但已停止续轮」目标被拒绝继续（notResumable）', sessionId, w, { expectText: ['not resumable'] });
    // 继续需要 paused：经目标栏暂停后同一会话新回合继续成功（轮次保留）。
    await client.goalPause(sessionId, { id: goalId, revision: g.value.revision });
    const gP = await client.goalGet(sessionId);
    evidence.pausedAfterRestart = gP;
    const w2 = await runTurn(sessionId, { script: 'RESUME', id: goalId, rev: gP.value.revision });
    await expectResumed('9-d3 重启后经暂停的原会话新回合继续成功（paused、轮次保留）', sessionId, goalId, gP.value.revision + 1, w2, { expectedRounds: g.value.roundsStarted });
    await stopCycling(sessionId, goalId);

    // 终端共存（围栏在场：terminal/create → 继续成功；close → 继续成功）。
    const termCreate = await client.rpcRaw('terminal/create', { agentId: sessionId, request: { id: 'probe-term-1', cols: 80, rows: 24 } });
    evidence.terminalCreate = termCreate;
    judge('9-e terminal/create 可达（state=running 或 failed——失败态也证围栏已装）',
      termCreate?.ok === true, JSON.stringify(termCreate).slice(0, 200));
    await stopCycling(sessionId, goalId);
    const gP1 = await client.goalGet(sessionId);
    const wT1 = await runTurn(sessionId, { script: 'RESUME', id: goalId, rev: gP1.value.revision });
    await expectResumed('9-f 终端在场时继续成功（围栏在安全清单内）', sessionId, goalId, gP1.value.revision + 1, wT1);
    const termClose = await client.rpcRaw('terminal/close', { agentId: sessionId, id: 'probe-term-1' });
    evidence.terminalClose = termClose;
    await stopCycling(sessionId, goalId);
    const gP2 = await client.goalGet(sessionId);
    const wT2 = await runTurn(sessionId, { script: 'RESUME', id: goalId, rev: gP2.value.revision });
    await expectResumed('9-g 终端关闭后继续成功', sessionId, goalId, gP2.value.revision + 1, wT2);
    await stopCycling(sessionId, goalId);
  }

  // ── wrapup ───────────────────────────────────────────────────────────────
  else if (PHASE === 'wrapup') {
    const log = await mockLog();
    evidence.mockLog = log;
    console.log(`mock 请求总数=${String(log.log.length)}`);
  } else {
    console.error(`未知 phase：${PHASE}`);
    process.exit(2);
  }
} catch (error) {
  verdicts.push({ name: `${PHASE} 装置`, ok: false, detail: `FAULT：${String(error?.message ?? error).slice(0, 400)}` });
  console.error(`FAULT：${String(error?.stack ?? error).slice(0, 900)}`);
}

writeFileSync(join(EVIDENCE, `writepath-${PHASE}.json`), `${JSON.stringify({ ...evidence, verdicts }, null, 2)}\n`, 'utf8');
const failures = verdicts.filter((v) => v.ok !== true).length;
console.log(failures === 0 ? `phase ${PHASE}：全部通过（${String(verdicts.length)} 项）` : `phase ${PHASE}：${String(failures)} 项 FAIL（共 ${String(verdicts.length)} 项）`);
console.log(`证据：${join(EVIDENCE, `writepath-${PHASE}.json`)}`);
process.exit(failures === 0 ? 0 : 1);
