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
 *   目录核实；归属与目录核实由 `wait.js` 在入口扫描和事件处理中完成。
 * - 本包的迟到作答通知（自声明 kind，需求 §4.4）走**专门唤醒分支**：通用判定对它
 *   不重复命中（同一消息不产生两个竞争说明）。迟到作答只唤醒无目标等待，来源有三：
 *   等待开始时扫 `agent.inbox.nextStep`、`agent/inbox/inserted` 中仍留在 `nextStep`
 *   的同类消息、插件事件 `LATE_ANSWER_EVENT`（ask-takeover 发布）。
 * - 生产等待的作业结算以 `jobs.events` 的 `settled` 与 `jobs.wait` 为准；inbox
 *   消息经 `agent/inbox/inserted` 到达时先按 `nextStep` 回查，排队消息不触发。
 * - 本模块只保留上述来源常量，以及 `wakesWait` 与 `isLateAnswerSource` 两个判定；
 *   订阅封装、信号分类和旧等待辅助函数由 `wait.js` 自身接管，不在此重复实现。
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

