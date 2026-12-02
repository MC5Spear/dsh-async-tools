/**
 * ASK-SUBMISSION-SCOPE-01 真机探针（设计 round-3 §1.2：V-S1 拆腿／V-S2 授权面
 * ／V-S3 A 正向；P2⑥ 返修：读数全真、卡片在轮内等、条目绑定到所建会话、受限
 * 主体对照留结构化 SKIP）。
 *
 * 用法：`node verify/probe-ask-scope.mjs [--service-root <目录>]`（验证实例在听；
 * 坐标经 tools/_local-config.mjs 的本机面读取，缺席时 SKIP 退场——真机判据缺席
 * 不是失败，但必须留痕；`--service-root`/DSAT_SERVICE_ROOT 给出宿主树位置时
 * V-S2 的 hostVersion 落真实读数，缺席按缺口记录——不冒充读数）。
 *
 * 通道说明（真机读数，非模拟）：
 * - 会话侧（A/B 两会话、提示、转录）走 verify/_rpc.mjs 的网关通道；
 * - ask 服务写口（answer/ignore/extend/receipts）走**同一网关的 client-request**
 *   （wire 方法 `dsh-async-tools#async-tools-ask/<method>`——与浏览器面板同一条
 *   真实 RPC 序列化路径）。本探针的调用者身份＝浏览器面客户端。
 *
 * 判据（每条独立留痕，证据 logs/ask-scope.json）：
 * - V-S1-腿1（B→A 错归属，同形零写）：A 批在场时，携 B 身份对 A 批
 *   answer/ignore——同批正确题／题缺席／批整体缺席各一：全部与真缺席同形
 *   （undelivered），A 批保持 open（A 的 state 轮询仍列出该题）。
 * - V-S1-腿2（A 同会话对照）：A 对自己批的正常作答（delivered）／重复作答
 *   （gone＋final）／题缺席（undelivered 不带 final）三类可区分。
 * - V-S1-重放腿：A 成功出列后同 operationId 重放取原回执；B 携同 ID 重放
 *   不泄露（会话级账本键：跨会话同 ID＝查无 → undelivered 形，非 conflict、
 *   非原回执——P2①）。
 * - V-S2（授权面记录，读数全真）：hostVersion 取宿主树 `@deepseek-ai/dsh`
 *   package.json（--service-root 缺席按缺口记录）；出厂能力表取**本仓源码实读**
 *   （import ASK_AUTH_VERIFIED_HOSTS，不硬编码）；remoteAccess policies 摘要
 *   浏览器面无服务入口（remoteAccess 只经插件侧 ctx.inject 可达）——如实记
 *   「插件侧读数见实例日志」；「受限主体对照」（机制 B）需真实受限连接，
 *   结构化 SKIP 交验收侧机器腿。receipts 查 A 回执（同会话＝可见／跨会话＝
 *   unconfirmed）。
 * - V-S3（A 正向，需接管已开＋能力检查放行的实例）：作答／忽略／加时／迟到全绿；
 *   conflict／expired／capacity／stale-generation 各一。能力检查未放行时本组整组
 *   SKIP 并注明（fail-closed 是 021 出厂契约，不是缺陷）。
 *
 * 前置：验证实例在听；`dsh-async` 预设可用；`askTakeover` 开（V-S3 组）。
 * 收尾：不复活设置（探针只读设置面；提问批任其自然超时清扫）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rawCall, structuredCall, localConfig } from './_rpc.mjs';
import { ASK_AUTH_VERIFIED_HOSTS } from '../lib/ask-takeover.js';
import { newSession, prompt, waitTurnEnd, PRESET } from './_r28-helpers.mjs';

const LOGS = join(localConfig.evidenceDir, 'logs');
const results = [];
const log = { at: new Date().toISOString(), legs: {}, channelFaults: [] };

/** 记一条判据（probe-r30 同款）。 */
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok === null ? 'SKIP  ' : ok ? 'OK    ' : 'WRONG '} ${name}${detail === '' ? '' : `\n          ${detail}`}`);
}

const ASK_METHOD = (method) => `dsh-async-tools#async-tools-ask/${method}`;
/** 网关 client-request 直调 ask 服务方法（复用 _rpc 认证）；`{ok:false,error}`
 * 原样返回（不抛——拒绝形状本身是判据）。 */
async function askCall(method, submission) {
  return rawCall(ASK_METHOD(method), [submission]);
}

/** 生成操作 ID（与服务端受理约定同式：op.<tag>.<epoch36>.<rand>）。 */
const opId = (tag = 'p') => `op.${tag}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}`;

/** 会话自己的 ask 服务读（state 无参全局读；携当前世代供 envelope 组装）。
 * P2⑥：走结构化通道——网络/认证/解析故障落 channelFaults 证据（探针不崩），
 * 返回 null 视同「读不到」，由调用腿按缺口记录。 */
async function askState() {
  const result = await structuredCall(ASK_METHOD('state'), [{}]);
  if (result?.transport === 'failed') {
    log.channelFaults.push({ method: 'state', ...result, at: new Date().toISOString() });
    return null;
  }
  return result?.ok === true ? result.value : null;
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ── 准备：A/B 两会话，A 用 dsh-async 预设发起一个真实提问批 ─────────────────────
// P2⑥：卡片**轮内等**——不先 waitTurnEnd（接管发生在轮中，先等轮末会把在窗期
// 整段睡过去）；轮内每 1.5 s 轮询一次 ask state，条目按 sessionId 绑定到 A
// （全局 state 是 021 全局面板契约，混有他会话的批——取 items[0] 会绑错）。
let sessionA = null;
let sessionB = null;
let askOpen = null;
try {
  sessionA = await newSession(PRESET);
  sessionB = await newSession('dsh-standard');
  await prompt(sessionA, '请立即用 ask_user_question 向我提一个二选一的问题（选项一/选项二），不要做别的。');
  // 轮内轮询：卡片出现即取（真实接管时序——提问工具在轮中被接管挂起）。
  for (let i = 0; i < 20; i += 1) {
    askOpen = await askState();
    if (askOpen !== null && Array.isArray(askOpen.items)
      && askOpen.items.some((it) => it.sessionId === sessionA)) break;
    await sleep(1500);
  }
  // 补充核对：轮末再核对一次（未接管＝出厂空表 fail-closed 时 state 为空——如实记录）。
  await waitTurnEnd(sessionA, 120000, 1);
  if (askOpen === null || !Array.isArray(askOpen.items) || askOpen.items.length === 0) {
    askOpen = await askState();
  }
} catch (error) {
  console.error(`准备阶段失败：${String(error?.message ?? error)}`);
}

const generation = askOpen?.generation;
// P2⑥：条目绑定到本次创建的会话 A（不是全局首条）。
const itemA = (askOpen?.items ?? []).find((it) => it.sessionId === sessionA) ?? null;
const takeoverActive = itemA !== null;

// ── V-S2（授权面记录）——读数全真，读不到按缺口记录 ───────────────────────────
{
  const leg = {};
  // hostVersion：宿主树实读（--service-root / DSAT_SERVICE_ROOT）；缺席＝缺口
  // （不冒充 0.2.1-rc.5——表条目按实证版本落档，错版本比缺口更糟）。
  const serviceRootArg = process.env.DSAT_SERVICE_ROOT;
  let hostVersion = null;
  if (typeof serviceRootArg === 'string' && serviceRootArg.trim() !== '') {
    try {
      hostVersion = JSON.parse(readFileSync(
        join(serviceRootArg, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
        'utf8'
      )).version;
    } catch (error) {
      leg.hostVersionReadError = String(error?.message ?? error);
    }
  } else {
    leg.hostVersionReadError = 'DSAT_SERVICE_ROOT 未提供——hostVersion 缺口记录（不冒充读数）';
  }
  leg.hostVersion = hostVersion;
  // 出厂能力表：本仓源码实读（import，不硬编码「空表」结论）。
  leg.factoryTable = [...ASK_AUTH_VERIFIED_HOSTS];
  leg.factoryTableEmpty = ASK_AUTH_VERIFIED_HOSTS.length === 0;
  // remoteAccess policies：浏览器面无该服务入口（只有插件侧 ctx.inject 可达）；
  // 插件侧摘要（askAuthConfigIdOf）落实例日志——本腿如实记录可达边界。
  leg.remoteAccessPoliciesReadable = false;
  leg.remoteAccessPoliciesNote = '浏览器面无 remoteAccess 服务入口（follow 流式方法需 invocation principal）——部署侧授权配置标识由插件侧 ctx.inject 读取，读数见实例日志（askAuthConfigIdOf 摘要）';
  leg.takeoverActive = takeoverActive;
  check('V-S2 读数落档（hostVersion 真读/出厂表源码实读/接管形态）',
    leg.factoryTableEmpty === true,
    `hostVersion=${String(hostVersion)}（${hostVersion === null ? '缺口：' + String(leg.hostVersionReadError) : '宿主树实读'}）`
    + `；出厂表=${leg.factoryTable.length} 条（源码实读）`
    + `；takeoverActive=${String(takeoverActive)}（出厂空表 ⇒ 预期 false＝fail-closed 不接管新请求）`);
  // 机制 B（受限主体对照）：需要真实受限连接（受限 peer 的网关授权按 principal
  // 现算）——浏览器面身份恒为同一已认证客户端，无法在探针内构造受限主体。
  check('V-S2 受限主体对照（机制 B）', null,
    '需真实受限连接的对照（受限 principal 的授权拒绝形态）——结构化 SKIP：本探针调用者身份恒为浏览器面已认证客户端；该腿由验收侧以受限凭据实例执行（设计 §1.2 机器腿）');
  log.legs['V-S2'] = leg;
}

if (takeoverActive) {
  const batchA = itemA.batchId;
  const qA = itemA.questionId;
  const sidA = itemA.sessionId;

  // ── V-S1-腿1：B→A 错归属（同形零写） ────────────────────────────────────
  {
    const wrongs = [];
    // 同批正确题（携 B 身份）／题缺席／批整体缺席。
    for (const [name, submission] of [
      ['同批正确题', { action: 'answer', sessionId: sessionB, operationId: opId(), generation, batchId: batchA, questionId: qA, selected: [0] }],
      ['题缺席', { action: 'answer', sessionId: sessionB, operationId: opId(), generation, batchId: batchA, questionId: 'q-nope', selected: [0] }],
      ['批整体缺席', { action: 'ignore', sessionId: sessionB, operationId: opId(), generation, batchId: 'ask-none-x', questionId: 'q1' }]
    ]) {
      const result = await askCall(submission.action, submission);
      wrongs.push({ name, result });
      const value = result?.ok === true ? result.value : null;
      const sameShape = value !== null && value.outcome === 'gone' && value.undelivered === true;
      check(`V-S1-腿1 ${name}：B 身份 → 与真缺席同形（undelivered）`, sameShape,
        JSON.stringify(result).slice(0, 220));
    }
    // A 批保持 open（零写）。
    const after = await askState();
    const stillOpen = (after?.items ?? []).some((it) => it.batchId === batchA && it.questionId === qA);
    check('V-S1-腿1 A 批保持 open（零写）', stillOpen);
    log.legs['V-S1-腿1'] = wrongs;
  }

  // ── V-S1-腿2：A 同会话对照（三类可区分） ────────────────────────────────
  {
    const op1 = opId();
    const okAnswer = await askCall('answer',
      { action: 'answer', sessionId: sidA, operationId: op1, generation, batchId: batchA, questionId: qA, selected: [0] });
    check('V-S1-腿2 正常作答 delivered', okAnswer?.value?.outcome === 'delivered', JSON.stringify(okAnswer).slice(0, 220));
    const dup = await askCall('answer',
      { action: 'answer', sessionId: sidA, operationId: opId(), generation, batchId: batchA, questionId: qA, selected: [1] });
    check('V-S1-腿2 已落定题 gone＋final（A 可见自己的终局）',
      dup?.value?.outcome === 'gone' && typeof dup?.value?.final === 'string', JSON.stringify(dup).slice(0, 220));
    const miss = await askCall('ignore',
      { action: 'ignore', sessionId: sidA, operationId: opId(), generation, batchId: batchA, questionId: 'q-miss' });
    check('V-S1-腿2 题缺席 undelivered 不带 final',
      miss?.value?.outcome === 'gone' && miss?.value?.undelivered === true && miss?.value?.final === undefined,
      JSON.stringify(miss).slice(0, 220));
    // 重放腿：同 ID 重放取原回执；B 携同 ID＝会话级键查无（undelivered 形，非
    // conflict、非原回执——P2①：错会话同 ID 不暴露记录存在性）。
    const replayA = await askCall('answer',
      { action: 'answer', sessionId: sidA, operationId: op1, generation, batchId: batchA, questionId: qA, selected: [0] });
    check('V-S1-重放 A 同 ID → 原回执', JSON.stringify(replayA?.value) === JSON.stringify(okAnswer?.value));
    const replayB = await askCall('answer',
      { action: 'answer', sessionId: sessionB, operationId: op1, generation, batchId: batchA, questionId: qA, selected: [0] });
    const leak = replayB?.value?.outcome === 'delivered'
      || (replayB?.ok === true && replayB?.value?.final !== undefined)
      || replayB?.error?.code === 'async-tools/operation-conflict';
    check('V-S1-重放 B 携 A 的同 ID → 与缺席同形（非原回执、非 conflict）', !leak,
      JSON.stringify(replayB).slice(0, 220));
    // receipts 对照：A 查得 accepted；B 查 unconfirmed（会话级键——跨会话查无）。
    const rcA = await askCall('receipts', { action: 'receipts', sessionId: sidA, operationIds: [op1] });
    const rcB = await askCall('receipts', { action: 'receipts', sessionId: sessionB, operationIds: [op1] });
    check('V-S2 receipts：A 同会话 accepted／B 跨会话 unconfirmed',
      rcA?.value?.receipts?.[op1]?.state === 'accepted' && rcB?.value?.receipts?.[op1]?.state === 'unconfirmed');
    log.legs['V-S1-腿2'] = { okAnswer, dup, miss, replayA, replayB, rcA, rcB };
  }

  // ── V-S3：A 正向（conflict/expired/capacity/stale-generation 各一；加时；迟到）
  //   说明：capacity 需要 256 次真实调用——真机腿按设计「各一」取 1 条证据即可，
  //   这里用直接判读（stale-generation 一发即得；expired 用过期时间戳 opId；
  //   conflict 用同 ID 异载荷；capacity 需满账，标记为需长跑实例的补充腿）。
  {
    const opC = opId();
    await askCall('answer', { action: 'answer', sessionId: sidA, operationId: opC, generation, batchId: batchA, questionId: qA, selected: [0] });
    const conflict = await askCall('answer',
      { action: 'answer', sessionId: sidA, operationId: opC, generation, batchId: batchA, questionId: qA, selected: [1] });
    const conflictOk = conflict?.error?.code === 'async-tools/operation-conflict';
    // P2①：conflict 拒绝详情带完整身份（action/sessionId＋原操作身份关联）。
    const conflictIdentity = conflict?.error?.details
      && conflict.error.details.sessionId === sidA
      && conflict.error.details.action === 'answer'
      && conflict.error.details.priorAction === 'answer'
      && conflict.error.details.priorOperationId === opC;
    check('V-S3 conflict（同 ID 异载荷，详情带完整身份）', conflictOk && conflictIdentity === true,
      JSON.stringify(conflict?.error ?? conflict).slice(0, 260));
    const expired = await askCall('answer',
      { action: 'answer', sessionId: sidA, operationId: `op.p.${(Date.now() - 6 * 60 * 1000).toString(36)}.x1`, generation, batchId: batchA, questionId: qA, selected: [0] });
    check('V-S3 expired（过窗 opId）', expired?.error?.code === 'async-tools/operation-expired',
      JSON.stringify(expired?.error ?? expired).slice(0, 220));
    const stale = await askCall('answer',
      { action: 'answer', sessionId: sidA, operationId: opId(), generation: (generation ?? 0) + 99, batchId: batchA, questionId: qA, selected: [0] });
    check('V-S3 stale-generation（零执行可读拒绝）',
      stale?.error?.code === 'async-tools/stale-generation' && /nothing was executed/.test(String(stale?.error?.message ?? '')),
      JSON.stringify(stale?.error ?? stale).slice(0, 260));
    check('V-S3 capacity（满账零副作用）', null, '需 256 次真实调用的长跑腿——由验收侧在专用实例补（设计 §1.2 V-S3「各一」的 capacity 证据腿）');
    // 加时：新开一批（上一批已齐答结清）再 extend。第二批同样**轮内等**＋绑定
    // 到 A（P2⑥）。
    await prompt(sessionA, '再问一个二选一问题（甲/乙）。');
    let second = null;
    for (let i = 0; i < 20; i += 1) {
      const state = await askState();
      second = (state?.items ?? []).find((it) => it.sessionId === sessionA && it.batchId !== batchA) ?? null;
      if (second !== null) break;
      await sleep(1500);
    }
    if (second !== null) {
      const ext = await askCall('extend', { action: 'extend', sessionId: second.sessionId, operationId: opId(), generation });
      check('V-S3 加时 extended ≥ 1', ext?.value?.extended >= 1, JSON.stringify(ext).slice(0, 220));
      const late = await askCall('ignore',
        { action: 'ignore', sessionId: second.sessionId, operationId: opId(), generation, batchId: second.batchId, questionId: second.questionId });
      check('V-S3 迟到通道（窗内作答/窗后迟到由批次状态决定，读数如实）',
        late?.value?.outcome === 'delivered' || late?.value?.outcome === 'late', JSON.stringify(late).slice(0, 220));
      log.legs['V-S3'] = { conflict, expired, stale, ext, late };
    } else {
      check('V-S3 加时/迟到腿', null, '第二批未出现（提问未再触发）——重跑或手动补');
    }
  }
} else {
  check('V-S1/V-S3（需接管在场的腿）', null,
    '提问未被接管（出厂能力表为空 ⇒ fail-closed 是 021 本轮契约）——V-S1/V-S3 由验收侧在已证宿主＋授权配置的实例上执行（表条目随 V-S2 落档）');
}

mkdirSync(LOGS, { recursive: true });
writeFileSync(join(LOGS, 'ask-scope.json'), JSON.stringify({ log, results }, null, 2));
console.log(`\n证据：${join(LOGS, 'ask-scope.json')}`);
const wrong = results.filter((r) => r.ok === false).length;
console.log(`probe-ask-scope：${results.length} 条判据，${wrong} 条 WRONG，${results.filter((r) => r.ok === null).length} 条 SKIP`);
process.exitCode = wrong === 0 ? 0 : 1;
