/**
 * 提问接管的跨侧共享常量（ASK-TRANSCRIPT-STATUS-01 返修）。
 *
 * 本模块**零依赖**（不引入任何 `@deepseek-ai/*` 宿主包）：真机探针
 * （`verify/probe-r30-ask-takeover.mjs` 等）以裸 `node` 运行、没有宿主模块解析
 * 环境，从 `lib/ask-takeover.js` 取常量会在 import 图上连带宿主包而
 * `ERR_MODULE_NOT_FOUND`。需要共享字面量的两侧（宿主半边与本仓探针/测试）都从
 * 这里取；`lib/ask-takeover.js` 对 `ASK_STATUS_SOURCE` 做再导出，既有导入路径
 * 不变。
 *
 * @module dsh-async-tools/lib/ask-constants
 */

/** 结算状态通知的来源种类（设计 §4.1 状态载体）：与迟到作答的
 * `LATE_ANSWER_SOURCE` 身份独立——同走 notice 形，待领对账各按自家键
 * （kind＋batchId），互不顶替。宿主半边把 batchId／questionIds 一并放进
 * source，探针按「事件类型 user/message＋source.kind＋批/题」结构化配对。 */
export const ASK_STATUS_SOURCE = 'async-tools-ask-status';

/** R30 真机探针断言的 ask 工具名（rc 宿主 `ask_user_question`）。 */
export const ASK_TOOL_NAME = 'ask_user_question';

/**
 * 操作 ID 的受理窗口（设计 §4.3，5 分钟）：首次提交距 ID 携带的创建时刻超过该值
 * 即不再受理——重连只读回执，无回执不得自动执行。`lib/ask-takeover.js` 从本
 * 模块导入；客户端不能导入本模块（client.js 只投递平名包），保留同值内联副本
 * `ASK_RECEIPT_TIMEOUT_MS`，由 two-planes 的 T23c 对账两端相等。
 */
export const OPERATION_ACCEPT_WINDOW_MS = 5 * 60 * 1000;

/**
 * 单次加时最多携带的批次身份数（设计 §4.9）：客户端按点击时在窗批次集合切片，
 * 服务端校验 `batchIds` 长度上界。两端同值由 two-planes 的 T23c 对账。
 */
export const ASK_EXTEND_BATCH_LIMIT = 64;

/**
 * R30 探针的目标通知绑定判读（纯函数、零依赖——单测可直接反例覆盖，探针
 * `askTimeoutNotice` 是它的一层薄包装）。判据四步：
 * 1. **唯一调用锁定**：专用新会话严格要求唯一 `ask_user_question` 的
 *    tool/call；多个调用（模型重问）**或同 callId 多条调用记录**（转录重复/
 *    重放）都不通过。目标在场时按**题面多重集精确比对**（调用 arguments 的
 *    questions id 多重集与目标题集相等——含重复计数：`[qa,qa]`
 *    与 `[qa,qb]` 长度相等且互相包含，集合语义会误判相等）锁唯一
 *    callId——批/题不只约束通知、也约束 ask 调用（修前缺陷：a/b 两调用时
 *    b 的裸答案＋a 的批通知即通过）。
 * 2. **配对裸答案结算**：按 callId 与 tool/result 的
 *    `event.data.message.toolCallId` 配对；同 callId **多条 result 记录不配对**
 *    （任一成功不得遮蔽另一条错误/重复——settled=false 且记
 *    `reason:'multiple-results'`）；「正常结果」须两层 error 均缺席
 *    ——真 error 在 `event.data.error`（agent-loop；只核
 *    `message.error` 时外层错误仍判结算）——且 `isError !== true`、content
 *    首 text 块解析为 `{answers: [...]}`（整批未答＝空 answers——answers 只含
 *    真实作答项，超时/不答不出答案项；settled 只证**形状**，非空的合成载荷
 *    （含任选 custom）同样 settled=true，全超时腿须另核 `emptyAnswers`）。
 * 3. **独立状态通知**：`user/message` 事件、`source.kind ===
 *    ASK_STATUS_SOURCE`、`source.batchId` 与目标一致且 `source.questionIds`
 *    与目标**题集相等**（多重集精确比对非子集）；目标缺席时只按在场＋锚句判。
 *    **同批同题（多重集完全相同）的通知两条及以上不配对**
 *    （`reason:'duplicate-notice'`——重发/转录重复与真实重复同形，「恰一条」
 *    不可证）；空/坏 callId 的调用记录不参与唯一调用锁定（无法与 result
 *    配对，不冒充可证）。重复计数按**结构**先行——同批同题的通知先按
 *    user/message＋source.kind＋批/题键计数（锚句缺席的第二条结构通知同样
 *    计入：锚句过滤先于计数会让它逃过重复判定、正向误证「恰一条」），锚句
 *    核验独立进行；另返回 `noticePresent`（任何结构化状态通知在场——与锚
 *    句/目标配对无关），对照腿判「无独立状态通知」用它，不把
 *    `noticeSeen=false`（含重复不可证恰一条）误当无通知。
 * 4. 转录命中只作取证，不记为模型送达证明。
 * @param {Array<{event?:{type?:string, data?:object}}>} records - 转录 records。
 * @param {string} anchor - 核准超时锚句（按实例 agentLang 选档后的字面量）。
 * @param {{batchId:string, questionIds:string[]}|null} target - 目标批/题
 *   （askTargetOfItems 产出的单批全题集；null＝无配对——③ 对照腿）。
 * @returns {{called:boolean, settled:boolean, unresolved:boolean, noticeSeen:boolean,
 *   noticePresent:boolean, emptyAnswers:boolean,
 *   reason?:'duplicate-call'|'multiple-calls'|'multiple-results'|'duplicate-notice'}}
 *   settled＝唯一调用（题集锁定）有配对裸答案且目标在场——**正向腿缺目标
 *   不通过**；unresolved＝唯一调用无任何 tool/result（③ 的「未结」）；错误/
 *   其他终局形态同样不算结算；emptyAnswers＝配对命中的 answers 恰为空数组
 *   （①/⑤ 全超时腿的「无任何提交」证据——非空含 custom 的合成载荷
 *   settled=true 但 emptyAnswers=false，正向腿必须另核它）；noticePresent＝
 *   任何结构化状态通知在场（与锚句、目标配对、重复与否都无关的在场事实）；
 *   reason 只在判据被重复形态否决时在场。
 */
export function askTimeoutNoticeOf(records, anchor, target) {
  const list = Array.isArray(records) ? records : [];
  // callId 守卫——空/坏 callId（非字符串或空串）的调用记录不能当
  // 唯一调用锁定（无法与 tool/result 的 toolCallId 可靠配对，转录异形不冒充可证）。
  const validCallId = (record) => typeof record.event.data.callId === 'string'
    && record.event.data.callId.length > 0;
  const askCalls = list.filter((r) => r.event?.type === 'tool/call'
    && r.event.data?.name === ASK_TOOL_NAME);
  const badCallId = askCalls.length > 0 && !askCalls.every(validCallId);
  const countedCalls = badCallId ? [] : askCalls;
  const callCountById = new Map();
  for (const record of countedCalls) {
    const id = record.event.data.callId;
    callCountById.set(id, (callCountById.get(id) ?? 0) + 1);
  }
  const callIds = new Set(countedCalls.map((r) => r.event.data.callId));
  // 同 callId 多条调用记录当不唯一处理（集合比较不拒重复）。
  const duplicateCall = [...callCountById.values()].some((n) => n > 1);
  const uniqueCall = !duplicateCall && callIds.size === 1
    ? countedCalls.find((r) => callCountById.get(r.event.data.callId) === 1) : null;
  const targetOk = target !== null && typeof target === 'object'
    && typeof target.batchId === 'string' && Array.isArray(target.questionIds);
  const questionIdsOfCall = (record) => {
    let args = record?.event?.data?.arguments;
    if (typeof args !== 'string') return null;
    try { args = JSON.parse(args); } catch { return null; }
    const questions = args?.questions;
    if (!Array.isArray(questions) || questions.length === 0) return null;
    const ids = questions.map((question) => question?.id);
    return ids.every((id) => typeof id === 'string') ? ids : null;
  };
  // 题集按多重集精确相等（含重复计数）——互相包含＋等长不是
  // 多重集相等（[qa,qa] 对 [qa,qb] 须拒绝）。
  const sameSet = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const remaining = new Map();
    for (const id of a) remaining.set(id, (remaining.get(id) ?? 0) + 1);
    for (const id of b) {
      const left = remaining.get(id);
      if (left === undefined || left < 1) return false;
      remaining.set(id, left - 1);
    }
    return true;
  };
  const callMatchesTarget = uniqueCall !== null && targetOk
    && sameSet(questionIdsOfCall(uniqueCall), target.questionIds);
  const isBareAnswers = (data, message) => {
    if (data?.error !== undefined && data?.error !== null) return false;
    if (message?.error !== undefined && message?.error !== null) return false;
    if (message?.isError === true) return false;
    const content = message?.content;
    if (!Array.isArray(content)) return false;
    const text = content.find((b) => b?.type === 'text')?.text;
    if (typeof text !== 'string') return false;
    try {
      const parsed = JSON.parse(text);
      return parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.answers);
    } catch {
      return false;
    }
  };
  const resultsOf = (callId) => list.filter((r) => r.event?.type === 'tool/result'
    && r.event.data?.message?.toolCallId === callId);
  const results = uniqueCall !== null ? resultsOf(uniqueCall.event.data.callId) : [];
  // 同 callId 多 result 不配对——任一成功不遮蔽另一错误/重复。
  const multipleResults = uniqueCall !== null && results.length > 1;
  // 配对命中记录的 answers 原文（P2·71e656ec 复验第二项）：settled 只证
  // 「解析为 {answers:[…]} 形」；①/⑤ 是**无任何提交**的全超时腿——必须另证
  // answers 恰为空数组（answers 只含真实作答项：超时/不答不出答案项）。修前
  // 非空合成载荷（含任选 custom，如 {answers:[{id,selected:[],custom}]}）同样
  // settled=true——探针只扫两枚旧字符串拦不住，假阳性。
  const bareAnswersOf = (r) => {
    const text = r.event.data?.message?.content?.find((b) => b?.type === 'text')?.text;
    if (typeof text !== 'string') return null;
    try {
      const parsed = JSON.parse(text);
      return parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.answers)
        ? parsed.answers : null;
    } catch {
      return null;
    }
  };
  const matchedResult = (uniqueCall !== null && callMatchesTarget && !multipleResults)
    ? results.find((r) => isBareAnswers(r.event.data, r.event.data?.message)) ?? null : null;
  const settled = matchedResult !== null;
  const emptyAnswers = settled && bareAnswersOf(matchedResult).length === 0;
  const unresolved = uniqueCall !== null && results.length === 0;
  const called = askCalls.length > 0;
  // 重复通知不配对——同批同题（questionIds 多重集完全相同）的
  // 通知出现两条及以上时，无法证明「恰一条」（重发/转录重复与真实重复同形），
  // noticeSeen=false 且记 reason:'duplicate-notice'。计数按**结构**先行
  // （user/message＋source.kind＋批/题键），锚句核验独立——锚句缺席的第二条
  // 结构通知同样算重复（重发/转录副本可能失去锚句形态，先按锚句过滤会让它
  // 逃过计数、正向误证「恰一条」，修前红）。
  const structuralNotices = list.filter((r) => {
    if (r.event?.type !== 'user/message') return false;
    const source = r.event.data?.source;
    return source !== null && typeof source === 'object'
      && source.kind === ASK_STATUS_SOURCE;
  });
  const anchorIn = (r) => {
    const content = r.event.data?.content;
    const text = Array.isArray(content)
      ? String(content.find((b) => b?.type === 'text')?.text ?? '') : '';
    return text.includes(anchor);
  };
  const noticeKeyOf = (r) => {
    const source = r.event.data.source;
    const ids = Array.isArray(source.questionIds)
      ? [...source.questionIds].sort().join('\u0001') : '';
    return `${source.batchId ?? ''}\u0000${ids}`;
  };
  const noticeKeys = new Set();
  let duplicateNotice = false;
  for (const r of structuralNotices) {
    const key = noticeKeyOf(r);
    if (noticeKeys.has(key)) { duplicateNotice = true; break; }
    noticeKeys.add(key);
  }
  // 锚句核验独立：配对目标的通知须带锚句——锚句缺席的结构记录不配对，
  // 但已按结构计入重复（上段）。
  const noticeSeen = !duplicateNotice && structuralNotices.some((r) => {
    if (!anchorIn(r)) return false;
    if (!targetOk) return true;
    if (r.event.data.source.batchId !== target.batchId) return false;
    return sameSet(r.event.data.source.questionIds, target.questionIds);
  });
  // ③ 对照腿（原生预设不接管）的独立在场布尔：任何结构化状态通知在场即真，
  // 与锚句、目标配对、重复与否都无关——noticeSeen=false 可能是「重复不可证
  // 恰一条」而非「无通知」，判「无独立状态通知」须用本字段。
  const noticePresent = structuralNotices.length > 0;
  const result = { called, settled, unresolved, noticeSeen, noticePresent, emptyAnswers };
  if (duplicateCall) result.reason = 'duplicate-call';
  else if (uniqueCall === null && callIds.size > 1) result.reason = 'multiple-calls';
  else if (multipleResults) result.reason = 'multiple-results';
  else if (duplicateNotice) result.reason = 'duplicate-notice';
  return result;
}

/**
 * 从 state() 的在列条目构造**指定会话**的目标批/题配对（自探针
 * `askTargetOf` 抽出的零依赖判读本体，单测直接反例覆盖）。expired 批按设计
 * 留列（24 h TTL），超时后仍可读到。**专用新会话严格要求唯一批次**——该会话
 * 在列条目跨多个 batchId（模型重问）＝判据不通过，返回 null（不把首批 ID 与
 * 所有题合并冒充配对）。单一批次时取该批全部题号（专用会话一批＝全部题）。
 * @param {Array<object>} items - state() 的在列条目（可非数组 → null）。
 * @param {string} sessionId - 被探会话 id。
 * @returns {{batchId:string, questionIds:string[]}|null}
 */
export function askTargetOfItems(items, sessionId) {
  if (!Array.isArray(items)) return null;
  const mine = items.filter((i) => i?.sessionId === sessionId);
  if (mine.length === 0) return null;
  const batchIds = new Set(mine.map((i) => i.batchId));
  if (batchIds.size !== 1) return null;
  return { batchId: mine[0].batchId, questionIds: mine.map((i) => i.questionId) };
}
