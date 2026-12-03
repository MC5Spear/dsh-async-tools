/**
 * ASK-TRANSCRIPT-STATUS-01 真机探针（设计 round-3 §2.3：V-T1 在场两类真实记录
 * 无伪自定义／V-T2 三类投递失败独立样例；P2⑥ 返修：卡片轮内等、条目绑定到
 * 所建会话与批次、锚句绑定到实际题目、取消腿先证通道确实被切断）。
 *
 * 用法：`node verify/probe-ask-status-carrier.mjs`（验证实例在听；坐标经
 * tools/_local-config.mjs 本机面读取，缺席时 SKIP 退场）。
 *
 * 判据（证据 logs/ask-status-carrier.json）：
 * - V-T1-a（超时）：dsh-async 会话真实提问 → 等待窗口耗尽 → 转录同时含
 *   ① 结算结果**不含未答题答案项**（§12.1：未答题不出项——缺席答案项的宿主
 *   读法是承载路径，不得显示为工具错误）② 结算系统通知（source.kind=
 *   `async-tools-ask-status`、form='system-notice'、精确 batchId 与同一记录的正文）。
 *   本腿只检查转录中记录及结果的形状，不证明第一次实际模型请求收到通知。
 * - V-T1-b（不答）：窗内经服务端 ignore → 该题同样不出答案项、旧用户字段
 *   写法（timeoutCustom/windowSkip）零回流（§12.4 移除）；本腿与 V-T1-a
 *   共用同一批（一题超时一题不答）。
 * - V-T2（三类投递失败，其中两类需受控实例形态）：
 *   (a) 实际投递失败（agent 消失）：提问后**取消会话**并**先核实会话确已从
 *     清单消失**（通道确被切断——取消未生效时本腿结构化 SKIP，不拿活通道
 *     的读数冒充投递失败），再等窗口耗尽 → 开放缺口登记（全局 state 读
 *     `statusGaps`，**绑定到本批 batchId**；kind 如实记录——A③ 后缺席＝
 *     未知恒 'unconfirmed'，rc.5 无「可证未插入」信号面）。
 *   (b) 不可用（抛错）／接受不明（收件箱不可读）的宿主内触发形态：外部探针
 *     不可触发——登记为**需受控实例**的腿（单测锚 J59-STATUS-VERIFY 已覆盖
 *     同等形态；真机腿由验收侧在可注入实例上补）。
 *
 * 前置：验证实例在听；dsh-async 预设可用；askTakeover 开（提问被接管）。
 * 注意：本探针会创建两个短命会话（其一被取消——V-T2-a 的手段）；不复活设置。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { rawCall, structuredCall, rpc, transcriptOf, localConfig } from './_rpc.mjs';
import { newSession, prompt, PRESET } from './_r28-helpers.mjs';
import { ASK_SESSION_PROTOCOL } from '../lib/ask-constants.mjs';

const LOGS = join(localConfig.evidenceDir, 'logs');
mkdirSync(LOGS, { recursive: true });
const results = [];
const log = { at: new Date().toISOString(), legs: {}, channelFaults: [] };

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok === null ? 'SKIP  ' : ok ? 'OK    ' : 'WRONG '} ${name}${detail === '' ? '' : `\n          ${detail}`}`);
}

const ASK_METHOD = (method) => `async-tools-ask/${method}`;
const askCall = (method, submission) => rawCall(ASK_METHOD(method), { sessionId: submission.sessionId, submission });
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const STATUS_KIND = 'async-tools-ask-status';
const opId = () => `op.p.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}`;

/** 读全局 ask state（ok 形状判断内聚）。P2⑥：结构化通道——网络/认证/解析
 * 故障落 channelFaults 证据（探针不崩），返回 null 由调用腿按缺口记录。 */
async function askState() {
  const result = await structuredCall(ASK_METHOD('state'), {});
  if (result?.transport === 'failed') {
    log.channelFaults.push({ method: 'state', ...result, at: new Date().toISOString() });
    return null;
  }
  return result?.ok === true ? result.value : null;
}

const parseJson = (text) => { try { return JSON.parse(text); } catch { return null; } };
const blocksText = (content) => (Array.isArray(content) ? content : [])
  .filter((block) => block?.type === 'text').map((block) => block.text).join('\n');
const seqOf = (record) => record?.event?.seq ?? record?.seq ?? null;

// ── V-T1：一批两题——q1 窗内不答（ignore）、q2 放到超时 ────────────────────────
// P2⑥：卡片**轮内等**（不先等轮末——接管发生在轮中）＋条目**绑定到本会话**
//（全局 state 是 021 全局面板契约，混有他会话的批）。
{
  const session = await newSession(PRESET);
  await prompt(session, '请立即用 ask_user_question 一次提两个二选一问题（都要选项一/选项二），不要做别的。');
  let own = [];
  let generation = null;
  for (let i = 0; i < 20; i += 1) {
    const state = await askState();
    const byBatch = Map.groupBy((state?.items ?? []).filter((it) => it.sessionId === session), (it) => it.batchId);
    own = [...byBatch.values()].find((batch) => batch.length === 2) ?? [...byBatch.values()][0] ?? [];
    generation = state?.generation ?? generation;
    if (own.length === 2) break;
    await sleep(1500);
  }
  if (own.length === 0) {
    check('V-T1（需接管在场的腿）', null, '提问未被接管（能力检查 fail-closed 或实例未开）——由验收侧在已放行实例上执行');
  } else if (own.length !== 2) {
    check('V-T1 一批两题', null, `同批实际列 ${own.length} 题，未触发探针前提`);
  } else {
    const first = own[0];
    const second = own[1];
    // q1：窗内不答（ignore）。
    const ignore = await askCall('ignore',
      { action: 'ignore', protocol: ASK_SESSION_PROTOCOL, sessionId: first.sessionId,
        sessionGeneration: first.sessionGeneration, operationId: opId(), generation,
        batchId: first.batchId, questionId: first.questionId });
    check('V-T1-b 窗内不答 delivered', ignore?.value?.outcome === 'delivered', JSON.stringify(ignore).slice(0, 200));
    // q2：等超时（默认窗 5 s，留裕量 20 s）后读转录。
    await sleep(20_000);
    const transcript = await transcriptOf(session);
    const records = transcript.records ?? [];
    const calls = records.filter(({ event }) => {
      if (event?.type !== 'tool/call' || event.data?.name !== 'ask_user_question') return false;
      const questions = parseJson(event.data.arguments)?.questions;
      return Array.isArray(questions) && questions.length === own.length && own.every((item) =>
        questions.some((q) => q.id === item.questionId && q.question === item.question));
    });
    const callId = calls.length === 1 ? calls[0].event.data.callId : undefined;
    const toolResults = typeof callId === 'string' ? records.filter(({ event }) => event?.type === 'tool/result'
      && event.data?.message?.toolCallId === callId) : [];
    const result = toolResults.length === 1 ? toolResults[0] : null;
    const resultData = result?.event.data;
    const answers = parseJson(blocksText(resultData?.message?.content))?.answers;
    const validResult = result !== null && resultData.error === undefined && resultData.message.isError !== true && Array.isArray(answers);
    check('V-T1 同一调用存在正常工具结果', validResult, `callId=${callId}；resultSeq=${seqOf(result)}`);
    check('V-T1 两类未答题均不出答案项（含 custom）', validResult && answers.length === 0);

    const noticeRecords = records.filter(({ event }) => {
      if (event?.type !== 'user/message' && event?.type !== 'system/message') return false;
      const source = (event.data?.message ?? event.data)?.source;
      return source?.kind === STATUS_KIND && source.batchId === first.batchId;
    });
    const noticeRecord = noticeRecords.length === 1 ? noticeRecords[0] : null;
    const noticeEvent = noticeRecord?.event;
    const notice = noticeEvent?.data?.message ?? noticeEvent?.data;
    const locatedNotice = notice?.source?.form === 'system-notice' && notice.source.system === true;
    check('V-T1 同批恰一条状态通知记录', locatedNotice, `batchId=${first.batchId}；noticeSeq=${seqOf(noticeRecord)}`);
    const text = blocksText(notice?.content);
    const hasQuestion = (item, en, zh) => text.includes(`${en}\nQuestion id: ${item.questionId}\nQuestion: ${item.question}`)
      || text.includes(`${zh}\n问题 id：${item.questionId}\n题干：${item.question}`);
    check('V-T1 同一通知分别标明不答与超时', locatedNotice
      && hasQuestion(first, '[Question status] The user chose to skip this question while the pending window was open.', '［提问状态］用户在等待窗口内选择不答本题。')
      && hasQuestion(second, '[Question status] The pending window ended without an answer to this question.', '［提问状态］等待窗口已结束，本题未获作答。'));
    log.legs['V-T1'] = { ignore, batchId: first.batchId, callId, callSeq: seqOf(calls[0]),
      resultSeq: seqOf(result), noticeSeq: seqOf(noticeRecord), noticeType: noticeEvent?.type };
  }
}

// ── V-T2-a：实际投递失败（agent 消失）→ 开放缺口登记（非静默） ────────────────
{
  const session = await newSession(PRESET);
  await prompt(session, '请立即用 ask_user_question 提一个二选一问题（甲/乙），不要做别的。');
  // P2⑥：轮内等＋绑定本会话。
  let own = [];
  for (let i = 0; i < 20; i += 1) {
    const state = await askState();
    own = (state?.items ?? []).filter((it) => it.sessionId === session);
    if (own.length >= 1) break;
    await sleep(1500);
  }
  if (own.length === 0) {
    check('V-T2-a（需接管在场的腿）', null, '提问未被接管——由验收侧在已放行实例上执行');
  } else {
    const batch = own[0];
    // 取消会话＝载体受控受损形态。P2⑥：先**核实通道确实被切断**——会话从清单
    // 消失才继续（取消未生效/仍在收尾时本腿不可证，结构化 SKIP——不拿活通道
    // 读数冒充投递失败）。
    await rpc('session/cancel', { request: { sessionId: session } }).catch(() => {});
    let cutVerified = false;
    let listingShape = 'unverified';
    for (let i = 0; i < 15; i += 1) {
      try {
        const listing = await rpc('session/list', { _request: {} });
        const stillThere = (listing.items ?? []).some((row) => row.sessionId === session);
        listingShape = stillThere ? 'still-listed' : 'gone';
        if (!stillThere) { cutVerified = true; break; }
      } catch (error) {
        listingShape = `list-read-failed: ${String(error?.message ?? error)}`;
        break;
      }
      await sleep(1000);
    }
    if (!cutVerified) {
      check('V-T2-a 通道切断核实（取消后会话从清单消失）', null,
        `取消后 15 s 内会话仍在清单/读失败（${listingShape}）——通道未证被切断，投递失败读数不成立；重跑或改用可硬删会话的实例形态`);
      log.legs['V-T2-a'] = { cutVerified, listingShape, batch: batch.batchId };
    } else {
      await sleep(20_000);
      const state = await askState();
      const gaps = state?.statusGaps ?? [];
      const gapHere = gaps.find((gap) => gap.batchId === batch.batchId && gap.sessionId === session
        && gap.kind === 'unconfirmed' && gap.questionIds?.includes(batch.questionId));
      check('V-T2-a 同批载体接受未知，登记开放缺口', gapHere !== undefined,
        `batchId=${batch.batchId}；kind=${String(gapHere?.kind)}`);
      log.legs['V-T2-a'] = { cutVerified, listingShape, batch: batch.batchId, gaps };
    }
  }
  // (b)/(c)：不可用（抛错）与接受不明（收件箱不可读）是宿主内触发形态——外部
  // 探针不可触发；同等形态已由单测锚 J59-STATUS-VERIFY 覆盖，真机腿由验收侧在
  // 可注入受控实例上补（登记，不算失败）。
  check('V-T2-b/c 抛错／接受不明（宿主内形态）', null,
    '需可注入受控实例——单测 J59-STATUS-VERIFY 已覆盖同等形态；真机腿交验收侧');
}

writeFileSync(join(LOGS, 'ask-status-carrier.json'), JSON.stringify({ log, results }, null, 2));
console.log(`\n证据：${join(LOGS, 'ask-status-carrier.json')}`);
const wrong = results.filter((r) => r.ok === false).length;
console.log(`probe-ask-status-carrier：${results.length} 条判据，${wrong} 条 WRONG，${results.filter((r) => r.ok === null).length} 条 SKIP`);
process.exitCode = wrong === 0 ? 0 : 1;
