/**
 * 共用部件：等待期间的可打断信号（设计 §5.2、§6）。
 *
 * 强制约束（需求 §2.1.2 与设计 §5.2）：
 * - 唤醒判定的来源命中集：`source.kind === 'user'`（用户插话）、`source.form ===
 *   'notice'`（一次性通知，含其他子代理的结算通知）、`source.form === 'relay'`
 *   （代理转达，如 agent-message）。结算通知与转达消息的 `role` 也是 `user`，
 *   用 role 判定会被自己的通知反复打断；`form` 为 instructions、catalog、snapshot、
 *   recall 或无 form 的上下文消息不命中，进度事件、目录与配置快照不因角色为
 *   user 就命中。
 * - **只有插话（steer，落 `next-step`、步骤边界投递）与同列表的可处理消息才唤醒**。
 *   排队（queue，落 `next-turn`、轮次边界投递）的消息**不唤醒**——它在本轮内到不了
 *   模型手里，唤醒只会产生一个"看得见通知、看不见内容"的悬空回合（需求 §2.1.2）；goal
 *   轮次驱动经 followup 投递也落 `next-turn`，同样不唤醒。
 * - 结算通知（`source.kind === 'subagent-settled'`）与转达（`agent-message`）都是目标
 *   发给本主体的可处理消息（设计 §6「变化通知」），不是单独的结束信号。归属只认
 *   `source.senderSessionId`，缺席时正文含目标编号也不算；sender 须命中等待目标并出现
 *   在公开目录快照中（设计 §6「关系核实」）才作为目标变化唤醒，结算通知也不免除
 *   目录核实。`watch*` 订阅封装对结算通知的处理见各自注释，生产等待不用。
 * - 本包的迟到作答通知（自声明 kind，需求 §4.4）走**专门唤醒分支**：通用判定对它
 *   不重复命中（同一消息不产生两个竞争说明）。生产等待（wait.js）内联同一判定，
 *   不调用本模块的 `watch*` 订阅封装；迟到作答只唤醒无目标等待，来源有三：等待
 *   开始时扫 `agent.inbox.nextStep`、`agent/inbox/inserted` 中仍留在 `nextStep`
 *   的同类消息、插件事件 `LATE_ANSWER_EVENT`（ask-takeover 发布）。
 *   `watchLateAnswer` 只用插件事件加起始检查（`unclaimedLateSources`）。
 * - 生产等待的作业结算以 `jobs.events` 的 `settled` 与 `jobs.wait` 为准；inbox
 *   消息经 `agent/inbox/inserted` 到达时先按 `nextStep` 回查，排队消息不触发。
 * - 每个订阅都必须返回 disposer，并由调用方在 `finally` 中处置（需求 §2.2.2 资源释放）。
 *
 * @module dsh-async-tools/interrupts
 */

/** 用户消息的来源种类（唯一字面；全部插话判定共用）。 */
export const USER_MESSAGE_SOURCE = 'user';

/** 迟到作答通知的来源种类（本包自声明，需求 §4.4 通知形）。与 `'user'` 互斥：插话
 * 判定对它**不命中**（迟到作答不是用户插话，需求 §2.1.2）；统一等待里它只可唤醒
 * **无目标**活等待（9.3.1）——有目标等待不以它结束，消息留在收件箱按宿主领取节奏
 * 处理。命名与宿主 kebab 先例一致（subagent-settled / cordis-host-runner：
 * 属主前缀 + 语义段）。 */
/** Package message source kind shared by completion, ask-status and late-answer notices. */
export const PACKAGE_SOURCE = 'dsh-async-tools';
/** Late-answer notices keep the package source kind; their messageType separates them. */
export const LATE_ANSWER_SOURCE = PACKAGE_SOURCE;
export const LATE_ANSWER_MESSAGE_TYPE = 'late-answer';
export const LATE_SKIP_MESSAGE_TYPE = 'late-skip';
export const JOB_RESULT_MESSAGE_TYPE = 'job-result';
export const ASK_STATUS_MESSAGE_TYPE = 'ask-status';
export const ASK_REMINDER_MESSAGE_TYPE = 'ask-reminder';
export const ASK_STATUS_SOURCE = PACKAGE_SOURCE;
export function isLateAnswerSource(source) {
  if (source?.kind !== PACKAGE_SOURCE) return false;
  if (source.form !== 'notice') return false;
  return source.messageType === LATE_ANSWER_MESSAGE_TYPE || source.messageType === LATE_SKIP_MESSAGE_TYPE;
}

/** 迟到作答到达的本包事件名（需求 §4.4 唤醒载体：与投递解耦）。
 * 由 `LATE_ANSWER_SOURCE` **机械派生**（`<source>/arrived`，斜杠风格与宿主事件
 * `agent/inbox/inserted`），ask-takeover 发布侧与 wait-* 订阅侧同源导入本常量。
 * 载荷：`{agentId, questionId, kind: 'answer'|'ignore', summary}`（作答与忽略同形）。
 * 注意本事件不在 dsh-scope 的 scoped-event 清单里——普通 cordis 频道事件，
 * `ctx.emit` 对全部 `ctx.on` 监听器可达，无需 scope carrier。 */
export const LATE_ANSWER_EVENT = 'dsh-async-tools/late-answer-arrived';

/** 子代理结算通知的来源种类。 */
const SETTLED = 'subagent-settled';

/** 子代理运行中转达消息的来源种类。 */
const RELAY = 'agent-message';

import { t } from './text.js';

/** 唤醒命中的 `source.form` 值（设计 §2.2 规则 3）：一次性通知与代理转达。 */
const WAKE_FORMS = new Set(['notice', 'relay']);

/** 不参与唤醒的上下文 `source.form` 值（设计 §2.2 规则 3 排除项）——即便 kind 是
 *  user 也不命中（目录与配置快照不因角色为 user 就唤醒）。 */
const CONTEXT_FORMS = new Set(['instructions', 'catalog', 'snapshot', 'recall']);

/**
 * 单条消息是否命中唤醒判定（设计 §2.2 规则 3 的单一事实源）：
 * - 本包迟到作答通知先排除（专门分支供应，通用判定不重复命中）；
 * - 上下文 form（instructions/catalog/snapshot/recall）不命中；
 * - `source.kind === 'user'` 命中（用户插话）；
 * - `source.form === 'notice' | 'relay'` 命中。
 * 事件判定、入口扫描与先到扫描三方共用本函数，不走各自的复写。
 * @param {object} message - inbox 消息。
 * @returns {boolean} 是否唤醒。
 */
export function wakesWait(message) {
  const source = message?.source;
  if (isLateAnswerSource(source)) return false;
  const form = source?.form;
  if (form !== undefined && CONTEXT_FORMS.has(form)) return false;
  if (source?.kind === USER_MESSAGE_SOURCE) return true;
  return form === 'notice' || form === 'relay';
}

/**
 * 把命中唤醒的消息归类成信号载荷（`watchWakeSignal` 的 resolve 形状）。
 *
 * `summary` 的空档回退：转达（relay）／通知（notice）类消息可能不带
 * `summary`——空串会让等待文案长成 "A processable message arrived ()"
 * （括号空置）。回退优先点名来源：宿主契约里这两类 source 恒带
 * `senderSessionId`（服务侧推导的归属，非权限），有它就用带身份的文案
 * （en/zh 随 `lang`，需求 §2.1.3 结束原因清楚可见）；老形状缺席时退到
 * 无名占位。**user 插话不回退**——它的 summary 不进任何渲染模板，
 * 维持空串（既有契约）。
 *
 * `sender` 字段（需求 9.3.3 的按来源过滤）：非 user 消息带
 * `source.senderSessionId` 原值（缺席为 `undefined`）——有目标等待据此
 * 判定该消息是否构成目标变化（`senderSessionId` 命中目标列表中的子代理）。
 *
 * @param {object} message - 命中 `wakesWait` 的 inbox 消息。
 * @param {string} [lang='en'] - 模型侧语言（回退文案取词用）。
 * @returns {{kind: string, via: string, messageId: unknown, summary: string, sender: string|undefined}|null}
 *   未命中返回 null；命中时 `via` 为 `'user' | 'notice' | 'relay'`。
 */
export function classifyWake(message, lang = 'en') {
  if (!wakesWait(message)) return null;
  const source = message.source;
  const via = source.kind === USER_MESSAGE_SOURCE ? 'user' : source.form;
  const raw = typeof source.summary === 'string' ? source.summary.trim() : '';
  const sender = typeof source.senderSessionId === 'string' ? source.senderSessionId.trim() : undefined;
  return {
    kind: 'wake',
    via,
    messageId: message.id,
    summary: raw.length > 0 || via === 'user'
      ? raw
      : (sender !== undefined && sender.length > 0 ? t(lang, 'wake.noSummaryFrom', { sender }) : t(lang, 'wake.noSummaryFallback')),
    sender: via === 'user' ? undefined : sender
  };
}

/** 从消息内容里取出纯文本。 */
function textOf(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content
    .map((block) => (block?.type === 'text' ? String(block.text ?? '') : ''))
    .join(' ');
}

/**
 * 该插入是否属于指定 agent。
 * @param {object} payload - `agent/inbox/inserted` 的 payload。
 * @param {object} agent - 等待方 agent。
 * @returns {boolean} 是否相关。
 */
function forAgent(payload, agent) {
  if (agent?.id === undefined) return true;
  return payload?.agent?.id === agent.id;
}

/**
 * 判定一条已插入的用户消息是否是**插话**（此刻在 `next-step` 列表里）。
 *
 * `agent/inbox/inserted` 的 payload 不带目标列表，queue 与 steer 两种落点
 * 都会触发它；唯一可靠的区分法是按 `message.id` 回查 `agent.inbox.nextStep`
 * （`Inbox` 公共接口）。回查无竞态：插入事件在投影折叠**之后**同步发出，而领取
 * （claim）只发生在步骤边界的 `preStep`，等待工具执行又在 step 内部、单 agent
 * 驱动串行——事件到达监听器时，消息必然还在它被插入的那个列表里。
 *
 * inbox 不可读时按"不是插话"处理：**宁可多等（预算仍有界），不可错打断**
 * （错打断会把一条模型看不见的排队消息报告成"已送达"）。
 *
 * 本函数在**事件监听器内**同步执行（`ctx.emit` 同步分发且不捕获监听异常，
 * cordis `emit` 的分发循环把监听器异常直接抛回派发方）：`inbox` getter 或
 * `nextStep` 列表 getter 抛错若不就地接住，会穿透进宿主的事件投递路径
 * （需求 §2.1.2 读失败按未命中处理；§6.2 监听器异常不出插件边界）——
 * 读与判整体包在保守 try 里，抛错一律按"不是插话"（需求 §2.1.2 的读失败口径）。
 *
 * @param {object} agent - 等待方 agent（`exec.agent`，完整 Agent 句柄）。
 * @param {string} messageId - 被插入消息的 id。
 * @returns {boolean} 是否插话。
 */
function isSteering(agent, messageId) {
  try {
    const nextStep = agent?.inbox?.nextStep;
    if (!Array.isArray(nextStep)) return false;
    return nextStep.some((message) => message?.id === messageId);
  } catch {
    // inbox getter / nextStep 列表 getter 抛错按"不是插话"——宁可多等，
    // 不可错打断；异常不得穿透监听器边界（需求 §2.1.2/§6.2）。
    return false;
  }
}

/**
 * 有目标等待下非 user 消息的 sender 命中判定（WAIT-REL-MIX-01，设计 §2.2
 * 证据两级）——订阅侧与先到扫描共用同一判定。
 *
 * 两级证据：
 * 1. **宿主权威结算通知**（`source.kind === 'subagent-settled'`）：宿主把它
 *    投给本主体这一事实本身就是关系证据——sender 命中目标即构成该目标的关系
 *    与停止证据，**不受未证实集合影响**（未证实目标也可凭通知交回——那是
 *    设计内的升格通道）。
 * 2. **普通转达**（relay 等）：sender 命中只指示消息来源，不证明目标与本地
 *    主体存在父子关系。目标关系已经目录屏障证实时照常唤醒（合法的目标变化
 *    候选）；仍在未证实集合（`unconfirmedAgentIds`）时**滤除**——不唤醒、
 *    不触发读取该目标注册表，消息留在收件箱按宿主节奏领取，等待继续。
 *    取值器是活引用（`() => Set`），屏障逐个证实目标后同代订阅立即放宽。
 *
 * @param {object} source - 消息的 `source` 投影。
 * @param {string|undefined} sender - `senderSessionId`（已 trim）。
 * @param {Set<string>} targetSet - 目标子代理 id 集合。
 * @param {Function|undefined} unconfirmedOf - 未证实目标集合的活取值器；缺省
 *   （旧调用方）不滤除，维持既有 sender 命中即通过的口径。
 * @returns {boolean} 是否通过。
 */
function senderHitsConfirmedTarget(source, sender, targetSet, unconfirmedOf) {
  if (typeof sender !== 'string' || sender.length === 0 || !targetSet.has(sender)) return false;
  // 宿主权威结算通知：命中目标即关系＋停止证据，不查未证实集合。
  if (source?.kind === SETTLED) return true;
  if (unconfirmedOf === undefined) return true;
  const unconfirmed = unconfirmedOf();
  return !(unconfirmed instanceof Set && unconfirmed.has(sender));
}

/**
 * 订阅"可处理消息到达"（设计 §2.2 唤醒判定的信号侧；用户插话是其中 via='user' 的一类）。
 * resolve 携带 `{kind:'wake', via, messageId, summary, sender}`——调用方按 `via` 分流：
 * user 走 interrupted 口径，notice/relay 走目标变化或运行句柄＋唤醒原因口径
 * （不替宿主消费通知正文）。
 *
 * **目标过滤**（需求 9.3.3、设计 §2.2）：`targetAgentIds` 为**数组**时（含空数组）
 * notice/relay 类消息仅当 `senderSessionId` 命中其中之一才唤醒——非目标通知不提前
 * 结束有目标等待（先到的非目标通知留在收件箱按宿主节奏领取）；**空数组＝纯作业
 * 目标的等待**，一切非 user 消息都被滤除（作业内容唤醒由作业事件通道承担，不走
 * 消息订阅）。user 插话不受过滤。传 `undefined`/非数组表示无目标等待，不过滤。
 *
 * **未证实滤除**（WAIT-REL-MIX-01，设计 §2.2 证据两级）：`options.unconfirmedAgentIds`
 * 是未证实关系目标集合的**活取值器**——sender 命中目标但仍在该集合的普通转达
 * 被滤除（不升格、不唤醒）；宿主权威结算通知不受此滤。缺省不滤除。
 *
 * 订阅在 Promise 构造器**外**建立（设计 §2.1 初始化失败＝可控错误）：`ctx.on`
 * 同步抛错时本函数同步抛出，由调用方接线段撤销前序资源后上抛；signal promise
 * 只 resolve、永不 reject——不存在"构造器内抛错变成无人承接的拒绝"的路径，
 * 提前返回后也无需再挂承接 catch。
 *
 * @param {object} ctx - cordis 上下文。
 * @param {object} agent - 等待方 agent。
 * @param {string} [lang='en'] - 模型侧语言（唤醒摘要空档的回退文案取词用）。
 * @param {string[]} [targetAgentIds] - 目标子代理 id 列表。**数组（含空数组）即
 *   过滤**：非 user 消息仅当 sender 命中数组元素才唤醒；**空数组＝纯作业目标的
 *   等待**（一切非 user 消息被滤除——作业内容唤醒由作业事件通道承担）。
 *   `undefined`/非数组＝无目标等待，不过滤。
 * @param {object} [options] - `{unconfirmedAgentIds?: () => Set<string>}`——未证实
 *   目标集合的活取值器（sender 命中未证目标的非权威消息滤除）。
 * @returns {{ promise: Promise<object>, dispose: () => void }} 信号与处置器。
 */
export function watchWakeSignal(ctx, agent, lang = 'en', targetAgentIds = undefined, options = {}) {
  // 数组即过滤（空数组＝纯作业目标：一切非 user 消息不唤醒）；undefined＝无目标
  // 不过滤。唤醒 promise 因此只在 user 插话或 sender 命中时 resolve——消费侧
  // 不会出现「非目标消息胜出后继续等」的自旋形态。
  const targetSet = Array.isArray(targetAgentIds)
    ? new Set(targetAgentIds)
    : null;
  const unconfirmedOf = typeof options?.unconfirmedAgentIds === 'function'
    ? options.unconfirmedAgentIds
    : undefined;
  let notify = () => {};
  const promise = new Promise((resolve) => { notify = resolve; });
  let done = false;
  const dispose = ctx.on('agent/inbox/inserted', (payload) => {
    if (done) return;
    if (!forAgent(payload, agent)) return;
    const wake = classifyWake(payload?.message, lang);
    if (wake === null) return;
    // 目标过滤（设计 §2.2）：user 插话不过滤；notice/relay 要求 sender 命中目标
    // 且（非权威消息时）目标关系已经证实（WAIT-REL-MIX-01）。
    if (targetSet !== null && wake.via !== 'user'
      && !senderHitsConfirmedTarget(payload?.message?.source, wake.sender, targetSet, unconfirmedOf)) return;
    if (!isSteering(agent, wake.messageId)) return;
    done = true;
    notify(wake);
  });
  return { promise, dispose: () => dispose() };
}

/**
 * 扫描等待入口的**先到可处理消息**（设计 §2.2 入口扫描；与 `watchWakeSignal` 的
 * 事件判定同源——同函数（`wakesWait`）、同列表（`nextStep`）、同保守方向）。
 *
 * 事件侧按 `message.id` 回查一条消息，本函数按列表扫任何一条——同一判定的
 * 两个读法；调用方**先订阅、后扫描**（设计 §2.2：避免订阅空窗）。user 插话优先于
 * notice/relay：同列并存时按插话口径交回（先到消息同样有效，需求 §4.4）。
 * `targetAgentIds` 为**数组**时先到扫描同受目标过滤（user 除外；notice/relay 要求
 * sender 命中目标——与事件侧同一判定；空数组＝纯作业目标，一切非 user 消息不
 * 命中）。`options.unconfirmedAgentIds` 与事件侧同源（WAIT-REL-MIX-01）：
 * sender 命中**未证实关系**目标的普通转达不命中（不升格为返回条件）；宿主权威
 * 结算通知不受此滤。`options.excludeIds` 跳过指定消息 id——唤醒重挂的补扫用它
 * 排除已消费的消息（防同一消息反复立即命中；WAIT-STEER-PREP-01）。inbox 缺席、
 * inbox getter 或
 * `nextStep` 列表 getter 抛错都按"无先到消息"（宁可多等，不可错唤醒，与
 * `isSteering` 同向；读与扫整体在保守 `try` 里）。无订阅、无定时器、无副作用；
 * 每个等待入口在订阅之后调用一次。
 *
 * @param {object} agent - 等待方 agent（`agent.inbox.nextStep`，宿主公共接口）。
 * @param {string} [lang='en'] - 回退文案语言。
 * @param {string[]|undefined} [targetAgentIds] - 目标子代理 id 列表（数组＝过滤，空数组滤除非 user；undefined＝不过滤）。
 * @param {object} [options] - `{unconfirmedAgentIds?: () => Set<string>, excludeIds?: Set<string>}`。
 * @returns {object|null} 第一条命中的消息（user 类优先）；无则 `null`。
 */
export function preexistingWakeMessage(agent, lang = 'en', targetAgentIds = undefined, options = {}) {
  const targetSet = Array.isArray(targetAgentIds)
    ? new Set(targetAgentIds)
    : null;
  const unconfirmedOf = typeof options?.unconfirmedAgentIds === 'function'
    ? options.unconfirmedAgentIds
    : undefined;
  const excludeIds = options?.excludeIds instanceof Set ? options.excludeIds : null;
  const passesFilter = (message) => {
    if (excludeIds !== null && excludeIds.has(message?.id)) return false;
    if (targetSet === null) return true;
    const source = message?.source;
    if (source?.kind === USER_MESSAGE_SOURCE) return true;
    const sender = typeof source?.senderSessionId === 'string'
      ? source.senderSessionId.trim()
      : undefined;
    return senderHitsConfirmedTarget(source, sender, targetSet, unconfirmedOf);
  };
  try {
    const nextStep = agent?.inbox?.nextStep;
    if (!Array.isArray(nextStep)) return null;
    const isUser = (message) => wakesWait(message) && message?.source?.kind === USER_MESSAGE_SOURCE;
    return nextStep.find((message) => isUser(message) && passesFilter(message))
      ?? nextStep.find((message) => wakesWait(message) && passesFilter(message))
      ?? null;
  } catch {
    // inbox getter 与 nextStep 列表 getter 任一抛错都按"无先到消息"——
    // 宁可多等，不可错唤醒（读与扫整体在保守 try 里）。
    return null;
  }
}

/**
 * 扫描收件箱里**未领取**的权威结算通知（「完成优先于打断」的入口证据，
 * 设计 §2.2）。
 *
 * 只认强证据形态：`source.kind === 'subagent-settled'` 且
 * `source.senderSessionId` 精确等于 agentId（证据分级：senderSessionId
 * 命中是权威信号；正文回退是弱证据，只在等待收敛后的复查里用，不在入口/预检
 * 做——无该字段一律不命中）。
 * `nextStep` 与 `nextTurn` 两个列表都扫（与 `unclaimedLateSources` 同口径：
 * 宿主两个待处理列表就是"已投递未领取"的权威账本）。inbox 缺席、inbox
 * getter 或任一列表 getter 抛错都按"无结算通知"（不升格，按插话打断返回；
 * 读与扫整体在保守 `try` 里，读失败按未命中，需求 §2.1.2）。
 *
 * 调用点（`lib/wait.js` 的子代理目标入口，**都排在插话判定之前**——"结束优先于
 * 打断"的顺序就是调用顺序）：① 入口检查（订阅之后、先到消息判定之前）。
 * 无订阅、无定时器、无副作用。
 *
 * @param {object} agent - 等待方 agent。
 * @param {string} agentId - 被等待的子代理 id。
 * @returns {object|null} 第一条命中的消息；无则 `null`。
 */
export function unclaimedSettlement(agent, agentId) {
  try {
    const inbox = agent?.inbox;
    const lists = [inbox?.nextStep, inbox?.nextTurn];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const message of list) {
        const source = message?.source;
        if (source?.kind !== SETTLED) continue;
        if (source.senderSessionId !== agentId) continue;
        return message;
      }
    }
    return null;
  } catch {
    // inbox getter 与任一列表 getter（nextStep/nextTurn）抛错都按
    // "无结算通知"（不升格，按插话打断返回）。
    return null;
  }
}

/**
 * 扫描 agent 收件箱里**已投递未领取**的本包迟到作答通知（需求 §4.4「待读登记」的
 * 权威事实来源读取侧——宿主 next-step/next-turn 两个待处理列表就是"已投递未领取"
 * 的权威账本：领取（claim）会把消息从列表里移走，`agent/inbox/claimed` 之后
 * 扫描自然不再命中，无需自建清理信号）。
 *
 * 只认 `source.kind === LATE_ANSWER_SOURCE && source.form === 'notice'`（作答与
 * 忽略同形）；`form:'reminder'` 的竞态补醒提醒**不算**——它是催领条，不是答案。
 * inbox 完全缺席按空；getter 读取抛错**向上抛**（保守方向见函数内注释）。
 *
 * @param {object} agent - 等待方 agent（`agent.inbox.nextStep/nextTurn`，宿主公共接口）。
 * @returns {{questionId: string|undefined, summary: string}[]} 未领取的通知 source 投影。
 */
export function unclaimedLateSources(agent) {
  const found = [];
  // inbox 完全缺席（形态异常的宿主/旧替身）按空；getter **读取抛错向上抛**——
  // 两类调用方的保守方向不同，各自在调用点处置：投递侧
  // （ask-takeover 通道选择/账本对账）按「有未领取」→ 走 inject（死 agent 的
  // 投递错落 'failed' 回执）；等待侧（watchLateAnswer 起始检查）按空（宁可多等
  // 一轮，不可把信号 promise 变 reject）。
  const inbox = agent?.inbox;
  const lists = [inbox?.nextStep, inbox?.nextTurn];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const message of list) {
      const source = message?.source;
      if (!isLateAnswerSource(source)) continue;
      found.push({
        questionId: typeof source.questionId === 'string' ? source.questionId : undefined,
        summary: typeof source.summary === 'string' ? source.summary : ''
      });
    }
  }
  return found;
}

/**
 * 订阅"迟到作答到达"（需求 §4.4 唤醒分支的信号源；
 * **插件事件 + 起始检查，与投递解耦**）。
 *
 * 两个命中途径：
 * 1. **插件事件**：ask-takeover 宿主半边在作答/忽略到达即刻发 `LATE_ANSWER_EVENT`
 *    （作答与忽略同形）——本订阅过滤 `agentId` 与等待方一致的载荷。
 * 2. **起始检查**：等待开始时先查一次待读登记（`unclaimedLateSources` 扫
 *    `agent.inbox`）——命中任一即**同步**提前返回，堵住"作答先到、等待后开"
 *    的空窗（已排队的作答必须能唤醒后开的等待，否则干等至预算耗尽）。
 *
 * resolve 携带 `summary`（含题号——唤醒 note 据此指明"哪题已答"）与 `qid`。
 * 与插话订阅完全不同源（事件名不同），四类信号互斥由构造保证（专门单测钉住）。
 *
 * @param {object} ctx - cordis 上下文。
 * @param {object} agent - 等待方 agent（作答通知发给谁，谁就是等待方）。
 * @returns {{ promise: Promise<{kind: string, summary: string, qid: string|undefined}>, dispose: () => void }} 信号与处置器。
 */
export function watchLateAnswer(ctx, agent) {
  let notify = () => {};
  const promise = new Promise((resolve) => { notify = resolve; });
  let done = false;
  const hit = (payload) => {
    if (done) return;
    done = true;
    notify({
      kind: 'late-answer',
      summary: typeof payload?.summary === 'string' ? payload.summary : '',
      qid: typeof payload?.questionId === 'string' ? payload.questionId : undefined
    });
  };
  // 订阅在 Promise 构造器外建立（与 `watchWakeSignal` 同款纪律，设计 §2.1）：
  // `ctx.on` 同步抛错时本函数同步抛出，signal promise 永不 reject。
  const dispose = ctx.on(LATE_ANSWER_EVENT, (payload) => {
    if (agent?.id !== undefined && payload?.agentId !== agent.id) return;
    hit(payload);
  });
  // 起始检查（需求 §4.4）：等待开始时登记已非空 → 同步命中（作答先到、等待后开）。
  // inbox getter 抛错（projection 注销等设计内错误）按空——抛错穿透会把本函数
  // 同步打断；宁可多等一轮（事件侧仍然在听），不可错唤醒。
  let unclaimed = [];
  try {
    unclaimed = unclaimedLateSources(agent);
  } catch {
    unclaimed = [];
  }
  if (unclaimed.length > 0) hit({ summary: unclaimed[0].summary, questionId: unclaimed[0].questionId });
  return { promise, dispose: () => dispose() };
}

/**
 * 订阅子代理活动。三个独立通道（按可靠性排序）：
 *
 * 1. **结算通知**（权威）：`source.kind === "subagent-settled"`，用
 *    `source.senderSessionId` 精确关联到目标子代理——宿主把它投给本主体这一
 *    事实本身就是关系证据（设计 §3.4），可独立结算。字段缺席不回退正文匹配
 *    （WAIT-NOTICE-ID-01：正文回退是弱证据，已删除；缺席＝不归属任何目标）。
 * 2. **状态转换**：`agent/status` 的 `idle`。它是停止证据，**不带关系证据**：
 *    该事件按作用域定向发布，同一组合下兄弟作用域的同 id 事件可被本包监听器
 *    收到（目标宿主作用域装置证实）——同 id 可见不证明与本主体的父子关系。
 *    关系未证时到达的 idle 只登记不生效；调用方在目录行确认后调
 *    `proveRelation()`，已登记的事件立即按停止证据结算（不要求事件重发）。
 *    它比列表快照可靠得多（直接子列举的目录条目没有 `activity` 字段；
 *    列举形态经分派层 §7.4.2），
 *    但语义是"这一轮驱动结束"，不是"已结算"。
 * 3. **转达消息**（唤醒）：`source.kind === "agent-message"`，只用来提前重查状态，
 *    不是结束信号。
 *
 * @param {object} ctx - cordis 上下文。
 * @param {object} agent - 等待方 agent（父代理）。
 * @param {string} agentId - 被等待的子代理 id。
 * @returns {{ settled: Promise<object>, activity: Promise<object>, proveRelation: () => void, dispose: () => void }}
 *   两个信号、关系证据入口与处置器。
 */
export function watchSubagentActivity(ctx, agent, agentId) {
  let settleSignal;
  let activitySignal;
  const settled = new Promise((resolve) => { settleSignal = resolve; });
  const activity = new Promise((resolve) => { activitySignal = resolve; });

  let settledDone = false;
  let activityDone = false;

  // 证据分级（设计 §3.4）：停止证据与关系证据分开。结算通知两者兼有，直接
  // 结算；idle 事件只有停止证据——关系未证时登记（registeredIdle）不结算，
  // 目录行确认后由 proveRelation 立即兑现。登记态是当次订阅的内部状态，
  // 随 dispose 弃置，不跨调用缓存。
  let relationProven = false;
  let registeredIdle = null;
  const proveRelation = () => {
    relationProven = true;
    if (registeredIdle === null || settledDone) return;
    settledDone = true;
    settleSignal(registeredIdle);
  };

  const disposeInbox = ctx.on('agent/inbox/inserted', (payload) => {
    if (!forAgent(payload, agent)) return;
    const source = payload?.message?.source;
    const kind = source?.kind;

    if (kind === SETTLED && !settledDone) {
      // 归属只认可靠字段（WAIT-NOTICE-ID-01，设计 §3.2.4）：结算通知的目标归属
      // 仅由 `source.senderSessionId` 判定——senderSessionId 缺席的通知不从正文
      // 匹配目标编号（正文匹配回退档已删除，via 只剩 `settlement-notice` 一档）。
      // 缺席时该通知不构成任何目标的结算证据（保持未确认、不交付 settled、
      // 不写登记），按普通通知留在收件箱。命中后的停止交付仍经结算交付前的
      // 注册表复核（WAIT-SETTLE-GATE-01）：胜出后现读注册表，非运行才交付
      // settled 并写登记；读到运行或未证实时不交付、不写登记、记「结算通知已见」
      // 待确认标记并重建观察器续等，由备用轮询或状态事件观察到静止时按翻转
      // 出口交付。
      const sender = source.senderSessionId;
      if (typeof sender !== 'string' || sender !== agentId) return;
      settledDone = true;
      settleSignal({
        kind: 'settled',
        via: 'settlement-notice',
        text: textOf(payload.message)
      });
      return;
    }

    if (kind === RELAY && !activityDone) {
      activityDone = true;
      activitySignal({ kind: 'activity', via: 'relay', text: textOf(payload.message) });
    }
  });

  let disposeStatus;
  try {
    disposeStatus = ctx.on('agent/status', (payload) => {
      if (settledDone) return;
      if (payload?.agent?.id !== agentId) return;
      if (payload.status !== 'idle') return;
      // 关系证据前置（设计 §3.4）：同 id 的兄弟作用域事件可被本监听器收到，
      // 事件可见不等于有权等待——关系未证时只登记，不产生停止信号；取消、
      // 消息与截止不受登记影响，由等待侧照常处理。
      if (!relationProven) {
        registeredIdle = { kind: 'settled', via: 'agent-status-idle' };
        return;
      }
      settledDone = true;
      settleSignal({ kind: 'settled', via: 'agent-status-idle' });
    });
  } catch (error) {
    // 初始化撤销（需求 §6.2）：第二路订阅建立失败时，先撤销第一路再原样上抛
    // ——调用方的回退只看返回值，管不到本函数内部的半建立状态。
    disposeInbox();
    throw error;
  }

  return {
    settled,
    activity,
    proveRelation,
    dispose: () => {
      disposeInbox();
      disposeStatus();
    }
  };
}

// 关于"落败 promise 的 reject 去哪了"：
// `Promise.race` 会给**每个**成员同时挂 resolve 与 reject 两个 handler，
// 因此落败成员随后 reject 时由 race 自己的 reject 功能接住，不会成为
// `unhandledRejection`。竞速成员统一映射为 `{ name }` 标签（取消拒绝归一，
// 设计 §2.5 取消出口返回取消口径），没有只-reject 成员。
// 本模块的三个信号 promise（wake／late／subagent 活动）**只 resolve**——订阅
// 建立在 Promise 构造器外，`ctx.on` 同步抛错直接同步上抛（调用方接线段承接，
// 设计 §2.1 初始化失败＝可控错误），promise 自身没有可拒绝路径。
