/**
 * 提问接管的宿主半边（`docs/design.md` §4.1/§4.2/§4.3，需求 §4.4）。
 *
 * 三件事，全部纯依赖注入（services、timer、快照读、followup 都由调用方传入，单测直接喂替身）：
 *
 * 1. **四条件判定序**（设计 §4.1，条件号沿用设计的叙述序：①开关 ②预设 ③计划评审 ④根复验；
 *    代码里按「便宜的先查」排列，语义与设计逐条等价）：任一不满足 → 调 `next()` 交还原生链。
 * 2. **批次注册表与到期竞速**（设计 §4.1/§4.2）：接单入口先校验载荷——题集形状
 *    （宿主契约恒数组，契约外防御）与同题选项联合唯一性（label＋description：
 *    标签与说明都相同、或都无说明才拒；同标签异说明放行，ASK-DUPLICATE-01），不成立的载荷不进注册表；成立的批次接管即
 *    读活快照的 `askTimeoutMs` 武装到期回调；齐答提前结清（撤定时器 + 幂等护栏）；
 *    到期结算只含真实作答（§12.1 裸答案升级：未答题不出答案项，整批未答＝空
 *    answers；状态事实走结算系统通知）；signal 中止按 ASK_ABORTED 形状拒绝
 *    （`ASK_ABORTED` 不被合成答案盖过）。到期回调走**统一入口**：先比 `now` 与 `expiresAt`，未到真实
 *    期限（延长后的旧回调排队、或单段上限截断）按剩余重挂下一段——单段时长封
 *    2^31-1（`setTimeout` 越界会被置 1ms 立即触发），延长累计不设上限。
 * 3. **迟到作答注入**（需求 §4.4，通知形 + 按状态选通道）：
 *    Agent 空闲且无未领取的本包通知 → `agent.followup()`（唤醒开回合，单条也
 *    立即）；其余（运行中，或空闲但自家 followup 尚未开跑）→ `agent.inject()`
 *    （next-step 折入下一领取点，同窗口多条由宿主整批领取——插件不建
 *    队列）。投递被宿主接受后才发 `LATE_ANSWER_EVENT`、登记待领账本并武装空闲
 *    观察（投递次序先于唤醒判定，设计 §4.4）；inject 落在回合最后一次领取
 *    之后 → `whenIdle` 空闲观察发现滞留 → 补一条极小 followup 提醒开回合顺走
 *    （需求 §4.4 末步竞态防护）。正文自含完整题目内容
 *    （id/题干/选项全集/multiSelect/作答或忽略/custom/时延）。
 *
 * `AskTakeoverService`（设计 §4.3）：typert remote 命名空间 `async-tools-ask` 的五方法
 * （state/answer/ignore/extend/receipts；写方法与 receipts 声明会话资源 reader，
 * 设计 §4.3 授权分层）。`@Remote` 是 ES 方法装饰器、plain JS 不可用语法，用导出的
 * `Remote` 函数 + 伪装饰器 context 手工挂标记（`addMarkerInitializer` → 官方
 * `mark()` 路径，原型级、幂等、多实例安全；只用公开 API）。
 *
 * 生命周期：由 `lib/host.js` 的运行时 inject 子作用域持有；卸载时 `disposeAll` 对每个
 * 未结批 `next()` 交还原生链（设计 §4.1 可逆卸载）。
 *
 * @module dsh-async-tools/lib/ask-takeover
 */
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { LOG_PREFIX } from './config.js';
import { LATE_ANSWER_EVENT, LATE_ANSWER_SOURCE, unclaimedLateSources } from './interrupts.js';
import { isPresetBound } from './descriptions.js';
import { escapeLogValue } from './output.js';
import { t } from './text.js';
import { ASK_STATUS_SOURCE } from './ask-constants.mjs';

/** 跨侧共享常量的兼容再导出（六轮收尾 ②a：宿主无关定义在 `./ask-constants.mjs`，
 * 裸 node 运行的探针只 import 那一侧，不拉宿主包）。 */
export { ASK_STATUS_SOURCE };

/**
 * 读主体的会话实际预设（需求 9.4.1：按会话当前预设 ID 匹配绑定名单）。读取路径
 * 与 {@link shouldTakeover} 的预设判定同一条：`sessions.get(subjectId)` →
 * `stateOf(session, 'agentPreset')`。三态：preset id／undefined（会话缺席）／
 * undefined（任一跳抛错——与缺席同形，消费方按「不在名单」处理）。
 * @param {object} services - `{sessions, sessionProjections}`（均可缺席）。
 * @param {unknown} subjectId - 主体 id（等待/接管的调用方传 agent id；作业的
 *   后台结算路径传 owner——SessionId 与 agent id 同一 id 空间）。
 * @returns {string|undefined} 会话实际预设 id；读不到为 undefined。
 */
export function readSessionPreset(services, subjectId) {
  try {
    const session = services?.sessions?.get?.(subjectId);
    if (session === undefined || session === null) return undefined;
    const preset = services?.sessionProjections?.stateOf?.(session, 'agentPreset');
    return typeof preset === 'string' ? preset : undefined;
  } catch {
    return undefined;
  }
}

/**
 * expired 批的清扫阈值（需求 §4.4：保留期 24 小时）。清扫只随**新批次接管**
 * （take 入口）发生：expired 超过 24 小时的批在下一批进表前删除，防止超龄批
 * 在后续接管路径上无限累积。无新批接管时不清扫——批次可存活更久，
 * 迟到作答（submitLate）也不按本值拒收。
 */
const EXPIRED_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * 限量终局登记（设计 §4.1）：窗口内已答/已忽略/超时、迟到送达、已清扫等
 * 可证终局按「会话＋批次＋题号」复合键入册，供后续重复提交区分三态——已
 * 落定（有证终局）、本次未送达（可证的已清扫事实）、未知（无记录不伪称
 * 未送达）。保留期 24 小时（按各自登记时刻惰性清扫）、每会话至多 256 条
 * （FIFO 淘汰最旧）；记录在内存——重启/卸载后按未知处理，不伪失败。
 */
const FINAL_OUTCOME_TTL_MS = 24 * 60 * 60 * 1000;
const FINAL_OUTCOME_MAX_PER_SESSION = 256;

/** 加时操作去重登记（设计 §4.2/§4.3）由统一操作账本承担（见下），不再单列。 */

/**
 * 操作账本（ASK-SUBMISSION-SCOPE-01，设计 §4.3）：写操作（answer/ignore/extend）
 * 的身份＝`{action, generation, operationId, sessionId, batchId|scope, questionId}`＋
 * 载荷摘要（selected 归一＋custom 摘要）。同 ID 同身份同摘要＝重放，直读原回执；
 * 异身份/异摘要＝conflict；操作 ID 超出受理窗＝expired；满额＝capacity（零副作用）。
 * 终局（accepted/rejected/undelivered）最多保留 24 小时；每会话至多 256 条，到上限
 * 只逐出已过受理窗的终局，仍满则拒新操作。记录在内存——重启/卸载后按未确认读。
 */
const OPERATION_FINAL_TTL_MS = 24 * 60 * 60 * 1000;
const OPERATION_MAX_PER_SESSION = 256;
/** 逐出标记集上限（七轮收尾 ①）：标记本身有界——超限淘汰最旧标记后，被遗忘
 * 会话的「无记录＝从未入账」不再可证，缺席档全局降为 unconfirmed（保守）。 */
const OPERATION_EVICTION_MARKS_LIMIT = 256;
/** 操作 ID 的受理窗（设计 §4.3「操作 ID 带创建时刻」）：首次提交距 ID 携带的
 * 创建时刻超过 5 分钟不再受理——重连只读回执，无回执不得自动执行。 */
const OPERATION_ACCEPT_WINDOW_MS = 5 * 60 * 1000;
/** 回执重查的保留探针 ID 前缀（设计 §4.3 能力识别）：账本永不发放该前缀的真实
 * 操作；查询它得 `unconfirmed`（G3 有回执键）——G1 无 receipts 方法即能力不可用。
 * 与真实操作 ID 字母表（`op.<tag>.<ts36>.<rand>`）不重叠。 */
export const ASK_PROBE_OPERATION_PREFIX = 'probe:';

/**
 * 解析操作 ID 携带的创建时刻（设计 §4.3「操作 ID 带创建时刻」）。约定格式：
 * `op.<代标签>.<epochMs 的 base36>.<随机>`。不可解析（段数/前缀/数值不成立）
 * 返回 null——调用方按 expired 拒绝，不猜时刻。保留探针前缀（`probe:`）恒不可
 * 解析，探针 ID 永不进入受理路径。
 * @param {string} operationId
 * @returns {number|null}
 */
export function operationCreatedAt(operationId) {
  if (typeof operationId !== 'string') return null;
  const parts = operationId.split('.');
  if (parts.length !== 4 || parts[0] !== 'op' || parts[1] === '' || parts[3] === '') return null;
  if (!/^[0-9a-z]+$/.test(parts[1]) || !/^[0-9a-z]+$/.test(parts[3])) return null;
  const createdAt = Number.parseInt(parts[2], 36);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return null;
  return createdAt;
}

/**
 * 生成一个符合受理约定的操作 ID（客户端与单测共用；运行时由客户端按当前
 * 协商代生成）。
 * @param {string} generationTag - 服务启动代短标签（未协商用 'x'）。
 * @param {number} [createdAt] - 创建时刻（epoch ms；缺省 Date.now()）。
 * @returns {string}
 */
export function makeAskOperationId(generationTag, createdAt = Date.now()) {
  const tag = String(generationTag ?? 'x').replace(/[^0-9a-zA-Z]/g, '').slice(0, 8) || 'x';
  return `op.${tag}.${createdAt.toString(36)}.${Math.random().toString(36).slice(2, 10)}`;
}

/** 操作账本的会话级键（P2① 返修）：`sessionId\0operationId`——错会话同 ID
 * 不命中既有记录（跨会话探询＝查无，与真缺席同形零泄露）。 */
function opKeyOf(sessionId, operationId) {
  return `${String(sessionId ?? '')}\u0000${String(operationId ?? '')}`;
}

// ── 运行时授权能力检查（ASK-SUBMISSION-SCOPE-01，设计 §4.3 机制 A）────────────
//
// 写入口的会话 reader 声明（见 ASK_SESSION_READERS）只在宿主网关**实际执行**资源
// 授权时才构成防线：rc.5 `dsh-api-gateway` 对非 owner peer 无条件解析 resources 并
// 调 `remoteAccess.decide`，无策略即拒——但「本部署的授权配置/适配器是否如此」
// 是部署事实，不是版本事实。机制 A 把接管开关绑定到「已证宿主版本＋部署侧授权
// 配置条目」：条目由真机验证腿（V-S2）逐版落档，除内容事实标识外还携带
// `verify`——对**当前生效**的 remoteAccess 做一次只读行为探询（四轮收尾 A②：
// 标识只检索条目、检测变化，不证明同一配置）；空表＝无已证组合＝**不接管新
// 请求**（fail-closed，交还原生）。部署侧标识取 rc.5 `dsh-api-remote-access` 公开
// `policies` 登记面（已注册策略种类集）——插件经 `ctx.inject(['remoteAccess'])`
// 动态读取，读不到＝unknown（不冒认已证）。

/**
 * 已证授权能力表（设计 §4.3 机制 A）。条目形如
 * `{ hostVersion: '0.2.1-rc.N', authConfig: 'remoteAccess:<内容事实标识>', verify }`，
 * 由 V-S2 真机证据逐版落档。当前为空表：未验证/未知＝不接管新请求。
 *
 * `verify(remoteAccess)` 是条目的**运行时行为证据**（四轮收尾 A②）：对当前生效
 * 的 remoteAccess 服务做一次只读探询（现成形态见 {@link askProbeDenied}——以受限
 * 主体探另一会话的写动作，须得 deny），返回 true 才放行。标识串（含函数源码
 * 指纹）只用于检索条目与检测变化，**不构成放行依据**：同源码异闭包的授权决定
 * 可以不同，字符串相同证明不了同一配置；补表时标识相同还须独立授权证据
 * （真机受限主体对照），没有证据就保持空表、交原生并登记缺口（设计 §9.4）。
 */
export const ASK_AUTH_VERIFIED_HOSTS = Object.freeze([]);

/** 探针覆盖的本包全部端点动作（五轮收尾 ④）：三个写端点＋回执重查读端点——
 * 写入口的会话 reader 防线要求**每一个**端点对受限主体拒他本会话；漏探任何
 * 一个端点，该端点的授权就未被证明。 */
export const ASK_PROBE_ACTIONS = Object.freeze([
  'async-tools-ask/answer',
  'async-tools-ask/ignore',
  'async-tools-ask/extend',
  'async-tools-ask/receipts'
]);

/**
 * 从一次 state() 读取值构造**指定会话**的探针载荷样本（六轮收尾 ①；七轮收尾 ④
 * 补会话归属）：rc.5 网关对非 owner 调用在派发前按
 * `{principal, action, resources, args: validated}` 调 decide
 * （dsh-api-gateway prepareInvocation）——args 是经参数校验的**真实调用载荷**。
 * 条件策略可只对带特定 args 形态的判决放行；样本不真实（固定 `generation:0`／
 * 批题字面量 `probe`）会把按载荷判定的部署误读。样本取当前有效载荷形态：
 * - `generation`：state 回读的服务世代（须安全整数——缺席/异形返回 null，
 *   探针不发出）；
 * - `batchId`／`questionId`：优先取**该会话**在场题目的真实值（正/负对照各自
 *   取自己会话的真实在场批/题——两个会话复用同一批题会把「按批/题条件放行」
 *   的部署误读成两向同判）；无该会话在列题目时按本包生产格式生成
 *   （`ask-<seq>-<rand>`，与批次接管时 `ask-${seq}-${rand}` 同形——题号用
 *   `q.probe.` 前缀合成）。
 * @param {object} stateValue - state() 的 value（携 generation 与 items）。
 * @param {string} [sessionId] - 被探会话 id；未提供时退化为取任意在场题（兼容
 *   旧调用面——生产路径应逐会话给样本）。
 * @returns {{generation:number, batchId:string, questionId:string,
 *   fromItems:boolean, sessionId:string|null}|null}
 */
export function askProbeSampleOf(stateValue, sessionId) {
  const generation = stateValue?.generation;
  if (!Number.isSafeInteger(generation)) return null;
  const items = Array.isArray(stateValue?.items) ? stateValue.items : [];
  const candidates = typeof sessionId === 'string'
    ? items.filter((entry) => entry?.sessionId === sessionId) : items;
  const item = candidates.find((entry) => typeof entry?.batchId === 'string' && entry.batchId !== ''
    && typeof entry?.questionId === 'string' && entry.questionId !== '');
  const suffix = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}`;
  return {
    generation,
    batchId: item?.batchId ?? `ask-probe-${suffix}`,
    questionId: item?.questionId ?? `q.probe.${suffix}`,
    // 八轮收尾 ④：样本归属与真实性自描述——`fromItems`＝取到该会话真实在场
    // 批/题（false＝合成样本），`sessionId`＝所取条目的会话 id（合成时为
    // null）。askProbeSessionGuards 据此 fail-closed：任一侧关键样本无真实
    // 在场批题即不放行（f9e2f370 实证：以他会话真实批 ID 判 allow 的条件策略
    // 下，合成负样本通过、真实负样本失败——合成样本会把这类部署误读成防线
    // 在场）。
    fromItems: item !== undefined,
    sessionId: item?.sessionId ?? null
  };
}

/**
 * 探针请求的代表性 args（六轮收尾 ①）：**所有端点在 wire 都是 submission 包**
 * ——写端点（answer/ignore/extend）与 receipts 读端点的 descriptor 参数名同为
 * `submission`（`wire:'submission'`，单层包裹），网关 validated args 即
 * `{submission: {...}}`——receipts 不再把 `{sessionId, operationIds}` 放顶层。
 * 题级写动作带真实形态的批次/题号与世代；answer 携 `selected`（序号数组）与
 * `custom`；ignore 不带作答字段（与服务端 envelope 同款）；extend 只有会话级
 * 目标。探针只读 decide，不派发方法体；值本身不落任何账。
 * @param {string} action - 端点动作名。
 * @param {string} sessionId - 被探的会话 id。
 * @param {object} sample - {@link askProbeSampleOf} 产出的载荷样本。
 * @returns {object|undefined}
 */
function askProbeArgs(action, sessionId, sample) {
  if (!Number.isSafeInteger(sample?.generation)) return undefined;
  const method = String(action).slice('async-tools-ask/'.length);
  if (method === 'receipts') {
    return {
      submission: {
        action: 'receipts',
        sessionId,
        operationIds: [makeAskOperationId('probe')]
      }
    };
  }
  const submission = {
    action: method,
    sessionId,
    operationId: makeAskOperationId('probe'),
    generation: sample.generation
  };
  if (method === 'answer') {
    submission.batchId = sample.batchId;
    submission.questionId = sample.questionId;
    submission.selected = [0];
    submission.custom = null;
  } else if (method === 'ignore') {
    submission.batchId = sample.batchId;
    submission.questionId = sample.questionId;
  }
  return { submission };
}

/**
 * 以网关真实判决形态调一次 decide（五轮收尾 ④；六轮收尾 ① 补载荷样本）：
 * 请求带 `args`（见 {@link askProbeArgs}）。服务缺席、`decide` 不可调、样本
 * 异形、抛错或回执异形一律返回 undefined（不冒认任何判决）；判决对象原样交
 * 调用方判读。
 * @param {object} remoteAccess - `remoteAccess` 服务实例（可缺席）。
 * @param {object} principal - 探询主体。
 * @param {string} action - 端点动作名（如 `async-tools-ask/answer`）。
 * @param {string} sessionId - 被探的会话 id。
 * @param {object} sample - {@link askProbeSampleOf} 产出的载荷样本。
 * @returns {object|undefined}
 */
export function askDecideVerdict(remoteAccess, principal, action, sessionId, sample) {
  const decide = remoteAccess?.decide;
  if (typeof decide !== 'function') return undefined;
  const args = askProbeArgs(action, sessionId, sample);
  if (args === undefined) return undefined;
  try {
    const verdict = decide.call(remoteAccess, {
      principal, action,
      resources: [{ kind: 'session', id: sessionId }],
      args
    });
    return verdict !== null && typeof verdict === 'object' ? verdict : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 受限主体的 bindings 非空显式前提（六轮收尾 ①，§9.4 登记）：rc.5 decide 对
 * 「主体种类无策略」与「策略评估后 explain 未给理由」**同返 `no-allow`**
 * （dsh-api-remote-access :222-239 实读）——仅凭 reason 无法区分「无策略」与
 * 「策略拒绝」。负对照要成立，必须独立核实该主体的策略在场且
 * `bindings(principal)` 返回非空数组：此前提下策略确实参与了评估，deny 只能
 * 来自条件/explain 的真实拒绝（无策略／bindings 抛错两路已分别被前提与
 * `policy-failed` reason 排除）。前提不成立（策略缺席、bindings 空、抛错、
 * 登记面异形）一律 false。
 * @param {object} remoteAccess - `remoteAccess` 服务实例（可缺席）。
 * @param {object} principal - 探询主体。
 * @returns {boolean}
 */
export function askProbeBindingsPresent(remoteAccess, principal) {
  try {
    const policies = remoteAccess?.policies;
    if (!(policies instanceof Map)) return false;
    const entry = policies.get(principal?.kind);
    const bindings = entry?.policy?.bindings;
    if (typeof bindings !== 'function') return false;
    const list = bindings.call(entry.policy, principal);
    return Array.isArray(list) && list.length > 0;
  } catch {
    return false;
  }
}

/**
 * 行为探针的负对照（表条目 `verify` 的现成形态）：以受限
 * 主体 `principal` 对他会话 `sessionId` 的 `action` 调 rc.5 `remoteAccess`
 * 公开的 `decide()`，返回是否被**策略明确拒绝**。两个条件都要成立：
 * 1. **bindings 非空前提**（{@link askProbeBindingsPresent}）——rc.5 无法按
 *    reason 区分「无策略」与「策略拒绝」，前提缺席即 false（§9.4 登记）；
 * 2. **判决 reason**——deny 且 reason 为非空字符串、非 `policy-failed`。
 *    `policy-failed` 是策略自身故障（bindings/条件/explain 抛错），不是授权
 *    决定；deny 无 reason／空 reason 是异形，不冒认拒绝。前提成立时的
 *    `no-allow` 是 explain 未给理由的真实拒绝，接受。
 * allow／服务缺席／decide 不可调／抛错／回执异形一律 false。`principal` 的
 * 种类与身份由 V-S2 按部署的实际登记面提供。
 * @param {object} remoteAccess - `remoteAccess` 服务实例（可缺席）。
 * @param {object} principal - 探询主体（非 owner——owner 恒 allow）。
 * @param {string} action - 端点动作名（如 `async-tools-ask/answer`）。
 * @param {string} sessionId - 被探的会话 id。
 * @param {object} sample - {@link askProbeSampleOf} 产出的载荷样本。
 * @returns {boolean}
 */
export function askProbeDenied(remoteAccess, principal, action, sessionId, sample) {
  if (!askProbeBindingsPresent(remoteAccess, principal)) return false;
  const verdict = askDecideVerdict(remoteAccess, principal, action, sessionId, sample);
  if (verdict?.kind !== 'deny') return false;
  return typeof verdict.reason === 'string' && verdict.reason !== ''
    && verdict.reason !== 'policy-failed';
}

/**
 * 会话授权防线的完整探针（六轮收尾 ① 重写；表条目 `verify` 的完整形态）：
 * **同一真实受限主体**的双向对照＋全端点扫描，全部通过才放行。
 * - **正对照（本会话 allow）**：受限主体对自己会话（`ownSessionId`）的每个
 *   端点动作应 allow——证明策略真实评估并**授权该主体**（面板写入正是该
 *   主体对本会话的写动作）。owner 对照不采用：rc.5 对 owner 恒 allow，无策略
 *   配置下也通过，不构成防线证据（六轮收尾 ① 的主缺陷——修前探针在缺策略/
 *   不真实受限主体配置下照样放行）。正对照不 allow 说明配置没有真实授权该
 *   受限主体，探针不放行。
 * - **负对照（他会话 deny）**：同一主体对 `otherSessionId` 的同一动作须被
 *   策略明确拒绝（{@link askProbeDenied}——bindings 前提＋reason 判读）。
 * - **全端点**：{@link ASK_PROBE_ACTIONS} 四端点逐一双向对照，任一端点未过
 *   即不放行（只在读范围放行的变化同样识破）。
 * - **样本前置（八轮收尾 ④，fail-closed）**：两个样本须**同代**（generation
 *   相等且安全整数——跨代样本对照不证明当前代防线）且**归属各自会话**
 *   （`fromItems:true` 且样本 sessionId 与对应会话一致——批题取自该会话真实
 *   在列条目）。任一侧关键样本无真实在场批题（合成样本）即不放行：合成负
 *   样本会把「按他会话真实批 ID 判 allow」的条件策略误读成防线在场
 *   （f9e2f370 实证）。已证**参数无关**的部署可经 `options.askAuth.
 *   probeParamsInvariant===true` 显式豁免（仅测试/已证配置用，默认 false——
 *   豁免须以「decide 结果与 args 载荷无关」的独立证据为前提）。
 * @param {object} remoteAccess - `remoteAccess` 服务实例（可缺席）。
 * @param {object} restrictedPrincipal - 受限主体（被证明：本会话可写、他会话被拒）。
 * @param {string} ownSessionId - 受限主体自己的会话 id（正对照）。
 * @param {string} otherSessionId - 他会话 id（负对照）。
 * @param {object} ownSample - 本会话的载荷样本（{@link askProbeSampleOf}，取
 *   ownSessionId 自己的真实在场批/题）。
 * @param {object} otherSample - 他会话的载荷样本（同上，取 otherSessionId 的
 *   真实在场批/题——两会话各自真实样本，不共用同一批题）。
 * @param {object} [options] - 探针选项；`options.askAuth.probeParamsInvariant`
 *   ＝true 时豁免「真实在场批题」前置（默认 false）。
 * @returns {boolean}
 */
export function askProbeSessionGuards(remoteAccess, restrictedPrincipal, ownSessionId,
  otherSessionId, ownSample, otherSample, options) {
  if (!Number.isSafeInteger(ownSample?.generation)) return false;
  if (!Number.isSafeInteger(otherSample?.generation)) return false;
  if (ownSample.generation !== otherSample.generation) return false;
  if (options?.askAuth?.probeParamsInvariant !== true) {
    if (ownSample?.fromItems !== true || otherSample?.fromItems !== true) return false;
    if (ownSample?.sessionId !== ownSessionId || otherSample?.sessionId !== otherSessionId) {
      return false;
    }
  }
  if (!askProbeBindingsPresent(remoteAccess, restrictedPrincipal)) return false;
  return ASK_PROBE_ACTIONS.every((action) =>
    askDecideVerdict(remoteAccess, restrictedPrincipal, action, ownSessionId, ownSample)?.kind === 'allow'
    && askProbeDenied(remoteAccess, restrictedPrincipal, action, otherSessionId, otherSample));
}

/**
 * 查表：hostVersion＋authConfig 精确匹配只负责**检索条目**；放行还须条目的
 * `verify` 对当前生效的 remoteAccess 返回 true。`verify` 缺席、抛错或非 true 一律
 * 不放行（fail-closed）——相同标识不构成放行依据。表可注入（单测/J58b 锚用）。
 * @param {string} hostVersion - 宿主版本（读不到传 null/undefined，恒不匹配）。
 * @param {string} authConfig - 部署侧授权配置标识（读不到传 null/undefined）。
 * @param {ReadonlyArray<{hostVersion: string, authConfig: string, verify?: Function}>} [table]
 * @param {object} [remoteAccess] - 当前生效的 remoteAccess 服务（可缺席）。
 * @returns {boolean}
 */
export function askAuthCapabilityOf(hostVersion, authConfig, table = ASK_AUTH_VERIFIED_HOSTS, remoteAccess) {
  if (typeof hostVersion !== 'string' || typeof authConfig !== 'string' || authConfig === 'unknown') return false;
  return table.some((entry) => {
    if (entry?.hostVersion !== hostVersion || entry?.authConfig !== authConfig) return false;
    if (typeof entry.verify !== 'function') return false;
    try {
      return entry.verify(remoteAccess) === true;
    } catch {
      return false;
    }
  });
}

/** 从运行中的 DSH CLI 入口确认宿主版本。不从插件或协议包的安装位置推断。 */
export function resolveAskHostVersion() {
  return askHostVersionFromEntry(process.mainModule?.filename ?? process.argv[1]);
}

/**
 * 官方 CLI 由 `@deepseek-ai/dsh` 的 `lib/bin.js` 启动。以实际入口的真实路径为锚，
 * 从该文件解析宿主包清单，并确认清单确属入口所在包，而非 Node 向上找到的另一个安装。
 * 包装器或嵌入式宿主不能提供该证据时返回 null，不接管新提问。
 */
export function askHostVersionFromEntry(entry) {
  if (typeof entry !== 'string' || !isAbsolute(entry)) return null;
  try {
    const entryFile = realpathSync(entry);
    const root = dirname(dirname(entryFile));
    if (entryFile !== join(root, 'lib', 'bin.js')) return null;
    const requireFromEntry = createRequire(entryFile);
    const manifest = realpathSync(requireFromEntry.resolve('@deepseek-ai/dsh/package.json'));
    if (manifest !== join(root, 'package.json')) return null;
    const pkg = requireFromEntry(manifest);
    return pkg?.name === '@deepseek-ai/dsh' && pkg.bin?.dsh === 'lib/bin.js'
      && typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : null;
  } catch {
    return null;
  }
}

/** 函数成员的内容指纹（二轮返修 A②引入；三轮返修 A②保守化语义）。
 *
 * **指纹只作变化检测，不作相同证明**（三轮返修 A②，盲审实证两个边界）：
 * - 同源码不同闭包：两个源文本逐字相同的闭包可捕获不同变量（grant 行为
 *   实际不同）→ **相同指纹不构成「同一配置」的证明**——放行依据只有
 *   `ASK_AUTH_VERIFIED_HOSTS` 里经 V-S2 真机实证落档的条目本身，指纹相等
 *   只说明「未检测到变化」；
 * - minify/重编译：同一函数经不同构建产出不同源文本 → 指纹不同——**必视为
 *   不同配置**（保守失配，fail-closed 重新走 V-S2 实证），这是可接受的单向
 *   保守。
 *
 * 取不到源文本的奇异形态（getter 抛错、代理）标 `unreadable`（内容绑定
 * 边界，§9.4 登记）。 */
function functionFingerprint(value) {
  let source;
  try {
    source = Function.prototype.toString.call(value);
  } catch {
    return 'unreadable';
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

/**
 * 计算部署侧授权配置标识（设计 §4.3 机制 A；P1 返修：绑定策略条目的**内容
 * 事实**，不只按种类名集合）。rc.5 `dsh-api-remote-access` 公开 `policies`
 * 登记面（Map：策略种类 → `{kind, policy}`），policy 的授权行为在函数成员里
 * （`bindings()` 等按 principal 现算）。标识 = `remoteAccess:` + 逐种类
 * `kind{数据事实}` 排序拼接；数据成员（字符串/数字/布尔/同质数组）直书，
 * **函数成员按源文本指纹入标识**（二轮返修 A②：同 kind+data 但授权函数不同
 * ⇒ 不同指纹 ⇒ 不同标识；`toString()` 取不到源的奇异形态标 `unreadable`——
 * §9.4 边界），其余不可稳定序列化成员按 `opaque` 记在场（至少区分有无）。
 * **指纹语义（三轮返修 A②保守化）**：标识只用于「变化检测」与条目检索——不同
 * 标识 ⇒ 必视为不同配置（fail-closed）；相同标识 **不构成** 同一配置的证明（同源码
 * 异闭包可同指纹碰撞，minify 只能保守失配）。放行依据自始至终只有
 * `ASK_AUTH_VERIFIED_HOSTS` 的 V-S2 实证条目**加其 `verify` 对当前生效服务的行为
 * 探询**（四轮收尾 A②：`askAuthCapabilityOf`；出厂空表纪律），标识匹配不是授权
 * 证明（§9.4 登记）。
 * 服务缺席、形态异常或读取抛错一律 `'unknown'`——unknown 恒不匹配已证条目
 * （fail-closed）。
 * @param {object} remoteAccess - `remoteAccess` 服务实例（可缺席）。
 * @returns {string}
 */
export function askAuthConfigIdOf(remoteAccess) {
  try {
    if (remoteAccess === null || typeof remoteAccess !== 'object') return 'unknown';
    const policies = remoteAccess.policies;
    if (!(policies instanceof Map)) return 'unknown';
    const parts = [];
    for (const [kind, entry] of policies) {
      if (typeof kind !== 'string') continue;
      const policy = entry !== null && typeof entry === 'object' ? entry.policy : undefined;
      const facts = [];
      if (policy !== null && typeof policy === 'object') {
        for (const key of Object.keys(policy).sort()) {
          const value = policy[key];
          if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
            facts.push(`${key}=${String(value)}`);
          } else if (typeof value === 'function') {
            // 二轮返修 A②：函数成员决定授权内容（bindings 等）——源文本指纹入
            // 标识，换绑/重写即换指纹。
            facts.push(`${key}=fn:${functionFingerprint(value)}`);
          } else if (Array.isArray(value)) {
            const items = value
              .map((item) => (typeof item === 'string' || typeof item === 'number'
                || typeof item === 'boolean' ? String(item)
                  : typeof item === 'function' ? `fn:${functionFingerprint(item)}` : '-'))
              .join('|');
            facts.push(`${key}=[${items}]`);
          } else if (value !== null && typeof value === 'object') {
            facts.push(`${key}=opaque`);
          }
          // null/undefined 不入事实（缺席与存在-null 的区分对授权判定无意义，
          // 保持与一轮返修同口径）。
        }
      }
      parts.push(`${kind}{${facts.join(',')}}`);
    }
    parts.sort();
    return `remoteAccess:${parts.join(';')}`;
  } catch {
    return 'unknown';
  }
}

/**
 * 服务世代计数（设计 §4.3）：每个 AskTakeoverService 实例自增——服务重建
 * （重装载/重连）后旧回执世代失配，客户端按「结果未确认」处理，不把旧世代
 * 结果冒充新世代。
 */
let serviceGenerationCounter = 0;

/**
 * 到期回调的单段时长上限（设计 §4.2）：2^31-1——宿主 timer 底层的 `setTimeout` 延迟
 * 越过它会被置 1ms 立即触发。延长可把 `expiresAt` 推出该值，武装按剩余分段：
 * 到期回调先比真实期限，未到就重挂下一段（`#armExpiry`）。
 */
const MAX_TIMER_SEGMENT = 2147483647;

/** `ASK_ABORTED` 的 plain-object 形状（`ask()` 的 `restoreUserQuestionError` 还原）。 */
function askAbortedError() {
  return {
    name: 'UserQuestionError',
    message: 'ask_user_question was aborted before the user answered',
    code: 'ASK_ABORTED'
  };
}

/** 宿主原生链自己的取消（`dsh-user-questions` 的 `UserQuestionError`＋
 * `ASK_ABORTED`——用户在原生卡取消，或回合中止）：交还后由原生链作出的取消
 * 按原样透传，不算交还失败、不登记缺口。 */
function isNativeAskAbort(error) {
  return error !== null && typeof error === 'object' && error.name === 'UserQuestionError'
    && error.code === 'ASK_ABORTED';
}

/**
 * 把原生链的结果接回原调用（交还与卸载共用；四轮收尾 A④、五轮收尾 ②）：
 * `next()` 的返回值可以是 Promise，其**异步拒绝**不进调用处的同步 catch——直接
 * `resolve(promise)` 会把原生链的错误原样泄给调用方，且不留缺口记录。处置：
 * - 正常落定（普通值或 Promise 兑现）→ 原样 resolve；
 * - 原生链自身的取消（见 {@link isNativeAskAbort}）→ 原样 reject（原生取消
 *   语义，不是交还失败）；
 * - 其余拒绝（含 thenable 探测失败）→ 审计一行、按取消形状拒绝（模型侧仍是
 *   ASK_ABORTED 语义），并调 `onFailed` 让调用方登记（relinquish 登记
 *   `relinquish-undelivered` 缺口；disposeAll 内存态随 fiber 消失，无账可记）。
 *
 * thenable 探测经 `Promise.resolve(handed)` 的 assimilation 完成（五轮收尾 ②）：
 * 手工 `typeof handed.then` 会在 try 外读 getter——thenable 对象用 getter 抛错
 * 即中断撤权/卸载扫描，后续批次不再交还；assimilation 把 getter 抛错按**拒绝**
 * 进入下方同一失败路径（取消形状＋登记缺口），扫描不中断。
 * @param {object} batch - 已 teardown 的批次（resolve/reject 闭包仍有效）。
 * @param {unknown} handed - `batch.next()` 的返回值。
 * @param {string} via - 审计用来源（`relinquish`／`dispose`）。
 * @param {() => void} onFailed - 异步失败的登记回调。
 */
function handBackToNative(batch, handed, via, onFailed) {
  Promise.resolve(handed).then(
    (value) => batch.resolve(value),
    (error) => {
      if (isNativeAskAbort(error)) {
        batch.reject(error);
        return;
      }
      audit(`${via} hand-back failed for batch ${batch.batchId}: ${String(error?.message ?? error)}`);
      batch.reject(askAbortedError());
      onFailed();
    }
  );
}

/**
 * 接单入口校验：题集形状与同题选项联合唯一性（RA-ROBUSTNESS 防御 +
 * ASK-DUPLICATE-01 产品决定）。两项都在批次进注册表之前判定，命中即整批拒绝
 * ——载荷不成立就没有部分接管；拒绝经 `take()` 返回的 Promise 交回 waterfall
 * （与 ASK_ABORTED 同一通道，模型经 ask() 的错误回执读到可读原因），界面、
 * 返回与迟到通知因此都无需处理重复选项的载荷。
 *
 * - 题集形状：宿主契约 `questions` 恒为数组（waterfall 载荷形状），非数组没有
 *   合法输入反例——按可读错误拒绝，而不是在批次装配处崩成 TypeError。纯防御，
 *   正常路径零变化。
 * - 选项联合唯一性：同一题内「标签＋说明」完全相同、或标签相同且均无说明的
 *   两条选项无法区分（作答校验按题内序号认选项，答案表达以「标签＋说明」复合
 *   串区分同标签项、风险形态整题以 #序号 回退），拒绝并
 *   指明题号与重复项（重复项带说明摘要）；**同标签异说明放行**——通知仍以
 *   说明区分真实差别（design §4.4）。不同题之间标签可以相同，不跨题拒绝。
 *
 * @param {unknown} questions - waterfall 载荷的 questions 字段。
 * @param {'zh'|'en'} lang - 拒绝文案语言（接单时刻活读 agentLang）。
 * @returns {Error|null} 拒绝用错误；null = 载荷可接。
 */
function intakeRejection(questions, lang) {
  if (!Array.isArray(questions)) {
    return new Error(`${LOG_PREFIX} ${t(lang, 'ask.rejectQuestionsShape')}`);
  }
  for (const question of questions) {
    const options = Array.isArray(question?.options) ? question.options : [];
    const seen = new Map();
    const duplicated = [];
    for (const option of options) {
      const label = String(option?.label ?? '');
      const description = option?.description === undefined ? '' : String(option.description);
      const key = `${label}\u0000${description}`;
      if (seen.has(key)) {
        const shown = seen.get(key);
        if (!duplicated.includes(shown)) duplicated.push(shown);
      } else {
        // 重复项的展示串：带说明的写作 label(description)，无说明只写 label
        // （与标签相同、一有一无说明的形态不相撞——那是两条不同选项，放行）。
        seen.set(key, description === '' ? label : `${label}(${description})`);
      }
    }
    if (duplicated.length > 0) {
      return new Error(`${LOG_PREFIX} ${t(lang, 'ask.rejectDuplicateOptionLabels', {
        qid: String(question?.id ?? ''),
        labels: duplicated.join(lang === 'zh' ? '、' : ', ')
      })}`);
    }
  }
  return null;
}

/** stderr 审计一行（操作者一侧，中文，不进面向模型的文案表）。整个 message
 * 经 escapeLogValue 单行化（设计 §6.3）：投递通道抛出的宿主错误对象可能携带
 * 多行文本，无论可控性归属，审计行本身保持单行。 */
function audit(message) {
  process.stderr.write(`${LOG_PREFIX} ask-takeover: ${escapeLogValue(message)}\n`);
}

// ── 选项身份与答案表达（RA-OPTION-IDENTITY，设计 §4/§5）─────────────────────
// 选项身份＝题内选项数组的下标，题目在接单时冻结（take() 逐项浅拷贝）；wire 上
// answer 的 submission.selected 是序号数组（number[]）。answers 形状保持
// {id, selected: string[], custom}——selected 由本组函数按冻结题映射为表达串：
// 干净题保留纯标签／「标签＋说明」复合串（无重复标签时与历史逐字一致），任一
// 干净判据不满足的题整题以「#序号」回退（迟到选项行带同款前缀）。
//
// 干净判据（对照唯一性的整体论证，勿再按字面相等逐案补丁）：标签不含任何
// 结构分隔符（含 descSep——首个 descSep 才是唯一的标签/说明边界，说明内可再
// 出现）、标签与说明不含答案行连接符/并列符/自定义模板前缀/换行回车、重复
// 标签复合串不含模板前缀（拼接形态同等命中，如 label「自定义回答」＋desc
// 「甲」恰拼出「自定义回答：甲」）。判据不满足时选项行对照（首个 descSep 切
// 分）或答案行还原（连接符切分）可被合法输入混淆——#序号不含任何内容，结构
// 上不可碰撞。

/** 各语言档的结构分隔符（表达层记号，不进面向模型的文案表）。 */
const ANSWER_SEPS = {
  zh: { sep: '、', partsSep: '；', descSep: '：' },
  en: { sep: ', ', partsSep: '; ', descSep: ': ' }
};

/** 自定义答案模板前缀（ask.lateCustomAnswer 去 '{custom}'）：选项答案串不得
 * 含它——否则预设答案与自定义答案可互相仿冒。 */
function customMarkOf(lang) {
  return t(lang, 'ask.lateCustomAnswer', { custom: '{custom}' }).slice(0, -'{custom}'.length);
}

/** 已选序号规范化：Number.isInteger 过滤＋按首次出现去重。submitAnswer 与
 * submitLate 都在函数内复算（不依赖校验层局部量；测试装置直呼 registry 同
 * 口径）；validateAnswer 仍按**原始数组**判单选多项（重复序号算多项，与原
 * 重复标签口径的严格程度一致）。 */
export function normalizeSelection(values) {
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    if (Number.isInteger(value)) seen.add(value);
  }
  return [...seen];
}

/** 选项行元素（迟到通知 A10 的现状构造）：label＋说明，空说明仅 label。 */
function rowExpression(option, seps) {
  const label = String(option?.label ?? '');
  const description = typeof option?.description === 'string' && option.description !== ''
    ? option.description : '';
  return description === '' ? label : label + seps.descSep + description;
}

/** 干净判据（见块注释；逐题逐语言档判定，确定性）。 */
function contentMode(options, lang) {
  const seps = ANSWER_SEPS[lang === 'zh' ? 'zh' : 'en'];
  const customMark = customMarkOf(lang);
  const labels = options.map((option) => String(option?.label ?? ''));
  const descriptions = options.map((option) =>
    (typeof option?.description === 'string' ? option.description : ''));
  const cleanText = (text) => !/[\r\n]/.test(text)
    && !text.includes(seps.sep) && !text.includes(seps.partsSep)
    && !text.includes(customMark);
  if (!labels.every((label) => cleanText(label) && !label.includes(seps.descSep))) return false;
  if (!descriptions.every((description) => cleanText(description))) return false;
  const counts = new Map();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return options.every((option, index) => {
    // 重复标签的复合串不含模板前缀（空说明退化为纯标签，无复合串可言）。
    if (counts.get(labels[index]) < 2 || descriptions[index] === '') return true;
    return !(labels[index] + seps.descSep + descriptions[index]).includes(customMark);
  });
}

/** 已选序号 → 答案表达串数组（窗口 answers 的 selected 与迟到答案行共用同一
 * 规则；indexes 应已规范化——函数不再去重，保持「存储归一、表达投影」分工）。
 * content：重复标签且非空说明拼「标签＋说明」（与选项行逐字对照）、否则纯
 * 标签；ordinal：'#'＋（下标＋1），不含任何内容。 */
export function selectionExpressions(options, indexes, lang) {
  const seps = ANSWER_SEPS[lang === 'zh' ? 'zh' : 'en'];
  if (!contentMode(options, lang)) {
    return indexes.map((index) => `#${index + 1}`);
  }
  const labels = options.map((option) => String(option?.label ?? ''));
  const counts = new Map();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return indexes.map((index) => {
    const label = labels[index];
    if (counts.get(label) < 2) return label;
    const description = typeof options[index]?.description === 'string' && options[index].description !== ''
      ? options[index].description : '';
    return description === '' ? label : label + seps.descSep + description;
  });
}

/** 迟到通知的选项行元素：content 题为现状构造；ordinal 题加 '#N ' 前缀——
 * 答案行的 #序号 直接对照行首，说明信息不丢。 */
export function optionRow(index, options, lang) {
  const row = rowExpression(options[index], ANSWER_SEPS[lang === 'zh' ? 'zh' : 'en']);
  return contentMode(options, lang) ? row : `#${index + 1} ${row}`;
}

/**
 * 接管判定（设计 §4.1 的条件体系，见下方 ①–⑤ 分步）。**全程同步**——`stateOf` 同步返回，判定期间不 await
 * 任何慢路径，抢先语义无窗口竞态。
 *
 * @param {object} request - waterfall 载荷 `{questions, agent?, signal?}`。
 * @param {object} services - `{sessions, sessionProjections, agents}`（均可缺席）。
 * @param {object} snapshot - 当前的生效配置快照（活读，不是构造快照——需求 §5.1）。
 * @returns {{takeover: boolean, agent?: object}} takeover=true 时带 agent。
 */
export function shouldTakeover(request, services, snapshot) {
  // ①总开关：只有字面 true 才算开（与 silentFailureGuard 同款归一，失效安全方向 = 关）。
  if (snapshot?.askTakeover !== true) return { takeover: false };
  // ②agent 在场：无 agent 的编程式请求交还原生链。
  const agent = request?.agent;
  if (agent === undefined || agent === null) return { takeover: false };
  const questions = Array.isArray(request?.questions) ? request.questions : [];
  // ③计划评审：一批次任一题带 plan-review intent 即整批原生（计划评审是单题批次，
  // 保守按整批判——需求 §4.1 边界「不接管计划评审」）。
  if (questions.some((q) => q?.intent?.kind === 'plan-review')) return { takeover: false };
  // ④预设（投影路径，需求 9.4.1）：sessions.get(agent.id) →
  // stateOf(session,'agentPreset') 读会话实际预设，与当场绑定名单（快照活读）
  // 匹配。任一跳 undefined/抛错 → next()（设计 §4.1：会话不存在/投影缺席都按
  // 「不在名单」交还）。
  let preset;
  try {
    const session = services?.sessions?.get?.(agent.id);
    preset = session === undefined || session === null
      ? undefined
      : services?.sessionProjections?.stateOf?.(session, 'agentPreset');
  } catch (error) {
    audit(`preset check failed for agent ${String(agent.id)}: ${String(error?.message ?? error)}`);
    return { takeover: false };
  }
  if (!isPresetBound(snapshot, preset)) return { takeover: false };
  // ⑤根复验（三态）：不在根表 → next()；在场但读取抛错 → next()（保守）；
  // 服务缺席 → 跳过本条继续接管（冗余防线缺席不挡接管——设计已保证服务层拒过
  // 非根调用者，这里只是防御性复核）。
  const agents = services?.agents;
  if (agents !== undefined && agents !== null) {
    let isRoot;
    try {
      isRoot = typeof agents.roots === 'function' && agents.roots().includes(agent);
    } catch (error) {
      audit(`root re-check failed for agent ${String(agent.id)}: ${String(error?.message ?? error)}`);
      return { takeover: false };
    }
    if (!isRoot) return { takeover: false };
  }
  return { takeover: true, agent };
}

/**
 * 批次注册表与超时竞速（设计 §4.1）。一个宿主行 fiber 一个实例；全部状态在内存
 * （设计取舍：待答是运行时事实，不写持久层——重启后 agent 引用本就失效）。
 */
export class AskBatchRegistry {
  /**
   * @param {object} deps - 依赖注入。
   * @param {object} deps.timer - `ctx.timer`（`timeout(fn, ms)` 返回撤销函数）。
   * @param {Function} deps.readSnapshot - 读当前生效配置快照（活读）。
   * @param {Function} [deps.emit] - 本包事件发布侧（`(name, payload) => void`，宿主
   *   接线传 `(name, payload) => ctx.emit(name, payload)`；迟到作答唤醒事件
   *   `LATE_ANSWER_EVENT` 由此发出，仅在投递被宿主接受之后——需求 §4.4 投递
   *   次序先于唤醒判定）。缺席 = 静默（单测可不注入——唤醒侧退化但不影响投递）。
   * @param {Function} [deps.now] - 时钟（默认 Date.now；测试可注入假钟）。判窗
   *   读数经实例级单调化（见构造器内十一轮收尾 ① 说明）——注入的假钟回拨
   *   同样被夹住，不重开已关闭的受理窗。
   */
  constructor(deps) {
    this.timer = deps.timer;
    this.readSnapshot = deps.readSnapshot;
    this.emitEvent = typeof deps.emit === 'function' ? deps.emit : () => {};
    // 十一轮收尾 ①（盲审 59d85996）：判窗用不可回退的钟。原始钟（Date.now 或
    // 注入假钟）可回拨——acceptanceClosed 已回给客户端、替代操作已生效后，
    // 服务钟回拨 2 ms 会让迟到的原写请求重新落入受理窗内再次执行（同会话两
    // 笔加时均生效、期限加倍）。同代收写与回执共用单调读数：本实例的 now()
    // 永不回退（保持已见最大值），已关闭的受理窗、已过的批次期限不因回拨
    // 重开（期限与到期比较经同一 this.now 同步受益）。
    const rawNow = deps.now ?? Date.now;
    let monotonicNow = 0;
    this.now = () => {
      const reading = rawNow();
      if (reading > monotonicNow) monotonicNow = reading;
      return monotonicNow;
    };
    /** @type {Map<string, object>} batchId → 批次记录。 */
    this.batches = new Map();
    this.seq = 0;
    /** 待领登记（需求 §4.4）：已投递未领取的作答/忽略条目；权威事实来源是
     * agent.inbox，账本只留批次/题号复合键与题目内容（对账及补醒失败转
     * lost、界面报错用），懒剪除已领取项。 */
    this.lateLedger = [];
    /** 每 agent 至多一个在途的空闲观察（末步竞态补醒）。 */
    this.sweeps = new Map();
    /** 竞态补醒失败名单（复合键去重、上限 20，设计 §4.3 lostAnswers 通道）。 */
    this.lost = [];
    /**
     * 限量终局登记（设计 §4.1）：`会话\u0000批次\u0000题号` →
     * `{ sessionId, batchId, questionId, status, at }`；status ∈
     * 'answered'|'ignored'|'timeout'|'late-delivered'|'swept'。
     */
    this.finalOutcomes = new Map();
    /** 终局登记曾发生删除（TTL 过期或 256 条上限淘汰）的会话集合：任一会话的
     * 记录一旦被删，「该题记录从未存在」不再可证——该会话的无记录缺席回
     * 「未知」（不伪称未送达），设计 §4.3 判序 ③。 */
    this.finalOutcomeEvictions = new Set();
    /** 操作账本（ASK-SUBMISSION-SCOPE-01，设计 §4.3）：operationId → 记录。
     * `inflight` 占位在写方法入口同步落位；终局 accepted/rejected/undelivered
     * 只描述**本操作**，不外推其他操作。 */
    this.operations = new Map();
    /** 每会话的操作 ID 集合（OPERATION_MAX_PER_SESSION 上限的逐出序）。 */
    this.operationsBySession = new Map();
    /** 操作账本曾发生逐出的会话集合（六轮收尾 ③）：任一会话的操作记录一旦被
     * 容量逐出删除，「该操作从未入账」不再可证——该会话的无记录回执保持
     * `unconfirmed`（不伪称缺席）。从未逐出的会话，无记录＝请求从未抵达
     * 账本，回执重查可明确回 `absent`（客户端按题级动作与 plain-gone 同处置
     * 移入历史集；extend 按受理窗分档，见 receiptOf）。集合有界
     * （OPERATION_EVICTION_MARKS_LIMIT——七轮收尾 ①）：超限淘汰最旧标记并置
     * `operationEvictionsDropped`——此后缺席档全局降为 unconfirmed（遗忘任何
     * 会话的逐出史都会让该会话的 absent 重新「可证」，不可接受；宁可全体保守）。 */
    this.operationEvictions = new Set();
    this.operationEvictionsDropped = false;
    /** 已接受未领取的结算状态通知（设计 §4.1「已接受且未领取」登记）：身份
     * ＝kind（ASK_STATUS_SOURCE）＋batchId；补醒前按同一身份对账收件箱。 */
    this.statusPending = [];
    /** 状态通知开放缺口登记（设计 §4.1：终不能交付＝非静默登记，交需求方决定；
     * kind 'undelivered'＝可证未插入且重发仍败，'unconfirmed'＝接受不明不重投）。 */
    this.statusGaps = [];
    this.disposed = false;
  }

  /**
   * 接管一个请求（判定已过）。返回挂进 waterfall 的 Promise：齐答/超时解决
   * `{answers:[…]}`，中止拒绝 ASK_ABORTED 形状。
   *
   * `next` 是 waterfall 的下游交还函数：**可逆卸载**时未结批用它把原生链接管回来
   * （设计 §4.1）——机制是 `resolve(next())`：Promise 解决遇到 thenable 会收养它，
   * 原生转发器的等待成为本 Promise 的等待，用户在原生卡片上作答后结果原样回流。
   *
   * @param {object} request - waterfall 载荷。
   * @param {object} agent - 发问的根 Agent。
   * @param {Function} [next] - waterfall 下游交还（监听器调用点传入）。
   * @returns {Promise<object>} waterfall 解决值。
   */
  take(request, agent, next) {
    const snapshot = this.readSnapshot() ?? {};
    const timeoutMs = typeof snapshot.askTimeoutMs === 'number' && Number.isFinite(snapshot.askTimeoutMs)
      ? snapshot.askTimeoutMs
      : 60000;
    const lang = snapshot.agentLang === 'zh' ? 'zh' : 'en';
    // 接单入口校验（题集形状 + 选项联合唯一性，见 intakeRejection）：拒绝发生在
    // 任何登记、清扫、武装之前——批次不进注册表、定时器零武装；拒绝经返回的
    // Promise 交回 waterfall（不抛同步异常，也不交还原生链：载荷不成立，交还
    // 等于让同一无效载荷在原生通道另立一次）。
    const intake = intakeRejection(request?.questions, lang);
    if (intake !== null) return Promise.reject(intake);
    const receivedAt = this.now();
    // 超龄 expired 批清扫：仅在新批接管时执行（触发条件与阈值见 EXPIRED_TTL_MS），进表前一次 O(n)。
    // 清扫事实入终局登记（设计 §4.1／需求 §4.4）：清扫是可证事实——批次已按
    // 保留期清出，仍 open 的题此后提交按「已清扫→未送达」回执（不可再经面板
    // 重试）；已答/已忽略的题保留各自终局，不被清扫覆盖。
    for (const [id, batch] of this.batches) {
      if (batch.phase === 'expired' && receivedAt - batch.expiresAt > EXPIRED_TTL_MS) {
        for (const [qid, entry] of batch.questions) {
          if (entry.state === 'open') this.#recordFinalOutcome(batch.sessionId, id, qid, 'swept');
        }
        this.batches.delete(id);
      }
    }
    this.seq += 1;
    const batchId = `ask-${this.seq}-${Math.random().toString(36).slice(2, 8)}`;
    /** 每题 state：'open' | {state:'answered', selected, custom} | {state:'ignored'}。
     *  question/multiSelect/options 为接单时刻的逐项抄录（options 逐项浅拷贝）：
     *  选项身份＝该数组的下标，validateAnswer／#answersOf／submitLate／stateItems
     *  一律读题记录字段——映射基准不随宿主侧事后改原载荷漂移（RA-OPTION-IDENTITY；
     *  batch.request 引用保留供 signal/交还用，intakeRejection 仍在登记前对原始
     *  载荷执行）。 */
    const questions = new Map();
    for (const question of request.questions) {
      questions.set(question.id, {
        state: 'open',
        question: String(question?.question ?? ''),
        multiSelect: question?.multiSelect === true,
        options: (Array.isArray(question?.options) ? question.options : [])
          .map((option) => ({ ...option }))
      });
    }
    const batch = {
      batchId,
      sessionId: agent.id,
      agent,
      lang,
      request,
      signalRef: request.signal ?? null,
      questions,
      receivedAt,
      expiresAt: receivedAt + timeoutMs,
      /** 'open'（等待中）| 'expired'（已超时放行，留供迟到作答）。没有 'settled'
       *  值：批次终结要么整批出列删除，要么（有迟到作答价值的）转 'expired'
       *  留驻；是否已终结看独立布尔 `settled`（`#isSettled` 的判据）。 */
      phase: 'open',
      settled: false,
      next
    };
    this.batches.set(batchId, batch);
    return new Promise((resolve, reject) => {
      batch.resolve = resolve;
      batch.reject = reject;
      // 中止监听（先挂再查已中止：已中止的 signal 不会再触发监听，靠下面的显式检查）。
      batch.onAbort = () => this.finishAbort(batch);
      request.signal?.addEventListener?.('abort', batch.onAbort);
      // 入口中止（设计 §4.1）：接管时 signal 已中止 → 直接按 ASK_ABORTED 形状拒绝。
      if (request.signal?.aborted) {
        this.finishAbort(batch);
        return;
      }
      // 到期竞速（设计 §4.1/§4.2）：接管时刻武装；齐答提前结清在同一同步段撤销（防双结）。
      // 初始计时与延长共用同一武装函数（#armExpiry）——单段封 MAX_TIMER_SEGMENT，
      // 到期回调统一按 expiresAt 判真实期限。
      this.#armExpiry(batch);
    });
  }

  /** 批次是否已到不可再投递的终局：超时、齐答、中止都置 settled；超时且
   * 仍有未答题的批同置 phase='expired' 留供迟到作答（两标记同置，非两条
   * 独立入口）。迟到提交按此分路。 */
  #isSettled(batch) {
    return batch.settled || batch.phase === 'expired';
  }

  /** 撤当前到期定时器：延长重挂与结清共用。幂等——句柄撤后即清，重复调用
   * 无事发生；abort 监听不在此处管理（随批次生命周期整体存在）。 */
  #cancelTimer(batch) {
    if (typeof batch.cancelTimer === 'function') {
      batch.cancelTimer();
      batch.cancelTimer = undefined;
    }
  }

  /**
   * 武装到期回调（统一入口，设计 §4.2）：按 `expiresAt - now` 挂一段，单段封
   * `MAX_TIMER_SEGMENT`——剩余更长时由 `#onExpiry` 的真实期限复验续挂。
   * 撤旧挂新（延长后旧回调的排队时长已作废，不靠它承接）。
   */
  #armExpiry(batch) {
    this.#cancelTimer(batch);
    const segment = Math.max(0, batch.expiresAt - this.now());
    batch.cancelTimer = this.timer.timeout(
      () => this.#onExpiry(batch),
      Math.min(segment, MAX_TIMER_SEGMENT)
    );
  }

  /**
   * 到期回调（统一入口，设计 §4.2）：先比 `now` 与 `expiresAt`——未到真实期限
   * （延长后已撤回调的排队残余、或分段截断）就按剩余重挂下一段，**不提前放行**；
   * 到真实期限才走 expire。已结批直接返回（撤掉的回调不复活批次）。
   */
  #onExpiry(batch) {
    if (this.#isSettled(batch) || batch.phase !== 'open') return;
    if (this.now() < batch.expiresAt) {
      this.#armExpiry(batch);
      return;
    }
    this.expire(batch);
  }

  /** 摘 signal 监听与定时器（幂等）。 */
  #teardown(batch) {
    this.#cancelTimer(batch);
    if (batch.onAbort !== undefined) {
      batch.signalRef?.removeEventListener?.('abort', batch.onAbort);
      batch.onAbort = undefined;
    }
  }

  /** 中止路径：ASK_ABORTED 形状拒绝 + 出列（`ASK_ABORTED` 不得被合成答案盖过——需求 §4.1）。 */
  finishAbort(batch) {
    this.#teardown(batch);
    batch.settled = true;
    this.batches.delete(batch.batchId);
    batch.reject(askAbortedError());
  }

  /**
   * 超时路径：open 题超时合成（不代答），answered/ignored 保留用户形状；
   * 整批 `{answers:[…]}` resolve。存在 open 题 → 批次转 `expired` 留供迟到作答，
   * 否则出列。
   */
  expire(batch) {
    if (this.#isSettled(batch)) return;
    this.#teardown(batch);
    batch.settled = true;
    let hadOpen = false;
    const undecided = [];
    for (const [id, entry] of batch.questions) {
      if (entry.state === 'open') hadOpen = true;
      // 终局登记（设计 §4.1）：超时路径的已答/已忽略/超时各自入册。
      this.#recordFinalOutcome(batch.sessionId, batch.batchId, id,
        entry.state === 'answered' ? 'answered' : entry.state === 'ignored' ? 'ignored' : 'timeout');
      if (entry.state === 'ignored') undecided.push({ questionId: id, entry, kind: 'ignored' });
      else if (entry.state === 'open') undecided.push({ questionId: id, entry, kind: 'timeout' });
    }
    if (undecided.length > 0) this.#deliverStatusNotice(batch, undecided);
    batch.resolve({ answers: this.#answersOf(batch) });
    if (hadOpen) {
      batch.phase = 'expired';
    } else {
      this.batches.delete(batch.batchId);
    }
  }

  /** 齐答提前结清：全部题 answered/ignored → 撤定时器 + 立即按同形状规则 resolve。 */
  #settleFull(batch) {
    this.#teardown(batch);
    batch.settled = true;
    const undecided = [];
    for (const [id, entry] of batch.questions) {
      // 终局登记（设计 §4.1）：齐答路径的已答/已忽略各自入册。
      this.#recordFinalOutcome(batch.sessionId, batch.batchId, id,
        entry.state === 'answered' ? 'answered' : 'ignored');
      if (entry.state === 'ignored') undecided.push({ questionId: id, entry, kind: 'ignored' });
    }
    if (undecided.length > 0) this.#deliverStatusNotice(batch, undecided);
    this.batches.delete(batch.batchId);
    batch.resolve({ answers: this.#answersOf(batch) });
  }

  /** 按各题当前状态生成 answers（§12.1 裸答案升级，2026-11-23 需求方裁定）：
   * **只有真实作答（answered）出答案项**（保留 selected 表达与 custom 原文）；
   * ignored/timeout 一律**不出答案项**——整批未答 ⇒ 空 answers（显式空结果，
   * 不是失败），部分作答 ⇒ 只含真实答案项。状态事实全部由结算系统通知
   * （#deliverStatusNotice）承载，不写用户 custom（旧 timeoutCustom/
   * windowSkip 用户字段写法随旧做法移除——词典键保留供历史记录读取）。 */
  #answersOf(batch) {
    const answers = [];
    for (const [id, entry] of batch.questions) {
      if (entry.state !== 'answered') continue;
      // 表达按冻结题与批次档映射（RA-OPTION-IDENTITY）：干净题纯标签／复合
      // 串（无重复标签时与历史逐字一致），风险题 #序号；entry.selected 记录
      // 时已归一，复归一幂等。
      answers.push({
        id,
        selected: selectionExpressions(entry.options, normalizeSelection(entry.selected), batch.lang),
        custom: entry.custom
      });
    }
    return answers;
  }

  /** 会话域批次读取（设计 §4.3「不信请求中的裸归属」的批侧落点）：sessionId
   * 给出时，批次必须归属该会话——跨会话批次与不在册**同形**（调用方按缺席
   * 口径回执，零读泄露：不暴露批次存在于其他会话的事实）。sessionId 缺席
   * （旧测试直调等）不做归属过滤。 */
  #batchOf(batchId, sessionId) {
    const batch = this.batches.get(batchId);
    if (batch === undefined) return undefined;
    if (sessionId !== undefined && batch.sessionId !== sessionId) return undefined;
    return batch;
  }

  /**
   * 窗口内作答（设计 §4.3 answer）：记录该题；全部题落定 → 齐答提前结清。
   * @returns {'delivered'|'gone'} delivered=已进本批记录（批次在窗口内）；gone=批次/题不存在或已落定。
   */
  submitAnswer({ batchId, questionId, selected, custom, sessionId }) {
    const batch = this.#batchOf(batchId, sessionId);
    if (batch === undefined || batch.phase !== 'open') return 'gone';
    const entry = batch.questions.get(questionId);
    if (entry === undefined || entry.state !== 'open') return 'gone';
    // 到期复查（需求 §4.3）：回调可能晚于服务端到期到达——按服务端钟已过期的
    // 批不得再记窗内作答。强制结清（幂等；open 题按超时口径入 answers，原调用
    // 只结算一次，与定时到期同形状），批次转 expired 留供迟到作答，本提交走
    // 迟到路径（返回 gone 由 RPC 包装层落 submitLate）。
    if (this.now() >= batch.expiresAt) {
      this.expire(batch);
      return 'gone';
    }
    entry.state = 'answered';
    // 身份原样保存（规范化序号：整数过滤＋首现去重，函数内复算）；表达在交付
    // 时按冻结题另行生成（#answersOf／submitLate 共用 selectionExpressions）。
    entry.selected = normalizeSelection(selected);
    entry.custom = typeof custom === 'string' ? custom : undefined;
    this.#recordFinalOutcome(batch.sessionId, batchId, questionId, 'answered');
    if (this.#allDecided(batch)) this.#settleFull(batch);
    return 'delivered';
  }

  /** 窗口内忽略（设计 §4.3 ignore）：该题记 ignored；齐答规则同上。 */
  submitIgnore({ batchId, questionId, sessionId }) {
    const batch = this.#batchOf(batchId, sessionId);
    if (batch === undefined || batch.phase !== 'open') return 'gone';
    const entry = batch.questions.get(questionId);
    if (entry === undefined || entry.state !== 'open') return 'gone';
    // 到期复查：口径与 submitAnswer 相同（迟到到达的忽略同样不得记窗内）。
    if (this.now() >= batch.expiresAt) {
      this.expire(batch);
      return 'gone';
    }
    entry.state = 'ignored';
    this.#recordFinalOutcome(batch.sessionId, batchId, questionId, 'ignored');
    if (this.#allDecided(batch)) this.#settleFull(batch);
    return 'delivered';
  }

  /** 全部题 answered/ignored（齐答判据）。 */
  #allDecided(batch) {
    for (const entry of batch.questions.values()) {
      if (entry.state === 'open') return false;
    }
    return true;
  }

  /**
   * 作答有效性校验（需求 §4.2.4，设计 §4.3）：按**原题**校验选择关系与有效性，
   * 在记录已答或分发到窗口内／迟到路径之前调用。不通过时服务层可见拒绝——
   * 不记已答、不投递。题已落定（他处已答/已忽略）不是可作答对象，交回主流
   * （gone 口径）；批次或题记录缺席（清扫/结清出列/交还）也交回主流，但服务层
   * 以 undelivered 字段区分（需求 §4.4：记录不在的提交必须显示未送达）。
   * @returns {'ok'|'gone'|'missing'|{reasonKey:string}} reasonKey 指向 text.js 的拒绝原因键。
   */
  validateAnswer({ batchId, questionId, selected, custom, sessionId }) {
    const batch = this.#batchOf(batchId, sessionId);
    if (batch === undefined) return 'missing';
    // 已落定的题不是可作答对象：交回主流（gone 口径），不按内容拒绝。
    const entry = batch.questions.get(questionId);
    if (entry === undefined) return 'missing';
    if (entry.state !== 'open') return 'gone';
    // 序号校验（RA-OPTION-IDENTITY）：selected 是接单冻结题内选项数组的下标；
    // 旧 wire 的字符串残留、越界、非整数都不指向本题任何选项——可见拒绝、不
    // 误选。按原始数组判（重复序号算多项，与原重复标签口径的严格程度一致）。
    const picks = Array.isArray(selected) ? selected : [];
    if (picks.length > 0
      && !picks.every((v) => Number.isInteger(v) && v >= 0 && v < entry.options.length)) {
      return { reasonKey: 'ask.rejectUnknownOption' };
    }
    const multi = entry.multiSelect;
    if (!multi && picks.length > 1) {
      return { reasonKey: 'ask.rejectSingleMultiple' };
    }
    const hasCustom = custom !== undefined && custom !== null;
    if (hasCustom && (typeof custom !== 'string' || custom.trim() === '')) {
      return { reasonKey: 'ask.rejectBlankCustom' };
    }
    if (!multi && hasCustom && picks.length > 0) {
      return { reasonKey: 'ask.rejectSingleBoth' };
    }
    if (picks.length === 0 && !hasCustom) {
      return { reasonKey: 'ask.rejectNothing' };
    }
    return 'ok';
  }

  /**
   * 题记录是否在册——作答与忽略提交共用的**题级**缺席判据（需求 §4.4：批次或
   * 题记录缺席都必须显示未送达）。批次不在册、或批次在册而题号不在批内，都按
   * 缺席回执（`undelivered:true`）；题已落定不算缺席（那是普通 gone：他处已答，
   * 交回主流）。正常客户端从 state() 轮询取真实 batchId/questionId，不命中缺席
   * 分支。
   * @param {string} batchId - 批次标识。
   * @param {string} questionId - 题号。
   * @returns {boolean}
   */
  hasQuestion(batchId, questionId, sessionId) {
    const batch = this.#batchOf(batchId, sessionId);
    return batch !== undefined && batch.questions.has(questionId);
  }

  /** 该会话的终局登记从未被删除（TTL/上限）时，「无记录 ⇒ 记录从未存在」可证
   * （设计 §4.3 判序 ③：记录从未存在＝未送达；账本逐出＝不可证＝未知）。
   * 换代提交在 envelope 阶段已被拒，可证性只在同世代内存账内讨论。 */
  canProveAbsent(sessionId) {
    return !this.finalOutcomeEvictions.has(sessionId);
  }

  /**
   * 模型侧作答拒绝文案语言：活读 agentLang，读取失败回退 en。
   * 界面不使用该语言档翻译自有原因，而按回执 reasonKey 与 uiLang 显示；
   * 配置读取失败不丢拒绝回执。
   * @returns {'zh'|'en'}
   */
  langForAnswerRejection() {
    try {
      const snapshot = this.readSnapshot();
      if (snapshot?.agentLang === 'zh') return 'zh';
      if (snapshot?.agentLang === 'en') return 'en';
    } catch {
      // 读取失败回退 en（见上）。
    }
    return 'en';
  }

  /**
   * 注入时刻的文案语言（需求 §5.3 取值时点）：**活读** agentLang——expired 批
   * 存续期间用户改语言，迟到注入跟随新档；读取抛错/缺席回退批次档（接管时
   * 快照），不因配置侧故障丢注入。
   * @param {object} batch - 批次记录（含接管时定档的 lang）。
   * @returns {'zh'|'en'} 注入文案语言。
   */
  #langAtInjection(batch) {
    try {
      const snapshot = this.readSnapshot();
      if (snapshot?.agentLang === 'zh') return 'zh';
      if (snapshot?.agentLang === 'en') return 'en';
    } catch {
      // 活读失败回退批次档（见上）。
    }
    return batch.lang;
  }

  /** 活读当前 agentLang（补醒提醒用，无批次回退档）：读取失败回退 en（同款
   * 纪律——不因配置侧故障丢投递）。 */
  #liveLang() {
    try {
      const snapshot = this.readSnapshot();
      if (snapshot?.agentLang === 'zh') return 'zh';
      if (snapshot?.agentLang === 'en') return 'en';
    } catch {
      // 见上：配置侧故障不阻断补醒。
    }
    return 'en';
  }

  /**
   * 迟到作答/忽略注入（需求 §4.4，通知形 + 按状态选通道）：
   * 到达即投递、插件不建队列——Agent 空闲（`agent.status === 'idle'`）且收件箱无
   * 未领取的本包通知 → `agent.followup()`（唤醒开回合，单条也立即）；其余（运行
   * 中，或空闲但自家 followup 尚未开跑——收件箱里有未领取的本包通知）→
   * `agent.inject()`（next-step，折入当前或即将开始回合的下一领取点；同窗口多条
   * 由宿主整批领取）。投递被宿主接受（调用正常返回）后才发 `LATE_ANSWER_EVENT`
   * （`async_wait_*` 的事件唤醒源；作答与忽略同形）——投递次序先于唤醒判定
   * （设计 §4.4）：宿主没收下的通知没有可领取消息，先发事件会把等待方唤醒成
   * 收件箱为空的「答案已到」。消息构造不变：自声明 `source.kind` +
   * `form:'notice'` + `summary`（+ `questionId`——账本配对与唤醒 note 题号用），
   * 正文自含完整题目内容，文案语言按注入时刻活读。
   *
   * 任一通道同步抛错 → 不制造到达事实（不发唤醒事件、不写待领账本、不武装
   * 观察），本题状态回滚为 open（ASK-LATE-FAILED-RETRY：未送达的题保持可再投，重试＝重新投递；批内仍有 open 题则批次留驻），审计 + 返回 'failed'（设计 §4.3
   * 经 RPC 回执进界面 lostAnswers；等待中的 `async_wait_*` 不被迟到分支打断，
   * 按原预算继续）；inject 路径投递接受后登记待领账本并武装 `whenIdle` 空闲
   * 观察做末步竞态补醒（`#armSweep`）。
   *
   * kind ≠ `'user'`：插话判定对它不命中——迟到作答不是用户插话（需求 §2.1.2）；
   * `async_wait_*` 对它有专属唤醒分支（需求 §4.4）。
   * @returns {'late'|'gone'|'failed'}
   */
  submitLate({ batchId, questionId, kind, selected, custom, sessionId }) {
    const batch = this.#batchOf(batchId, sessionId);
    if (batch === undefined || batch.phase !== 'expired') return 'gone';
    const entry = batch.questions.get(questionId);
    if (entry === undefined || entry.state !== 'open') return 'gone';
    entry.state = kind === 'ignore' ? 'ignored' : 'answered';
    const delivered = this.#deliverLateNotice(batch, questionId, entry, kind, selected, custom);
    if (delivered !== true) {
      // 一致性说明：不发唤醒事件、不写账本、不武装观察——先发事件会把等待中
      // 的 async_wait_* 唤醒成「答案已到」，而宿主收件箱里没有可领取的消息。
      // ASK-LATE-FAILED-RETRY：投递没成功就回滚本题状态——答案没有送达，题目
      // 保持 open（回轮询列表、可再投）；不回滚会把「从未投出」伪装成「已有
      // 答案」的 gone：多题批双故障（failed 回执丢失）后重试只得无说明的普通
      // gone，作答静默丢失（需求 §4.4「主体不可接收时必须显示未送达」）。回
      // 滚后重试语义＝重新投递：通道恢复真送达、仍坏回 failed 可见、批被清扫
      // 后走既有 missing→undelivered 口径。审计 + failed 回执走既有路径（界面
      // lostAnswers 可见；等待方按原预算继续，到期照常交回）。
      entry.state = 'open';
      this.#dropIfEmpty(batch);
      return 'failed';
    }
    return 'late';
  }

  /**
   * 迟到作答通知的构造与投递（submitLate 与撤权交还的补投共用，P2② 返修抽出）：
   * 通知形构造（题面/选项/答案行，语言活读）、按状态选通道（followup/inject）、
   * 投递接受后登记待领账本＋武装空闲观察＋广播 LATE_ANSWER_EVENT＋记
   * `late-delivered` 终局。**不触碰 entry.state**——标记与回滚由调用方按各自
   * 语义处置（submitLate：先标 decided、失败回滚 open；撤权补投：条目本就已
   * 落定、失败进 lost 名单）。投递抛错 → 审计 + 返回 false（不制造到达事实）。
   * @param {object} batch - 批次记录（expired 或撤权中的批）。
   * @param {string} questionId - 题号。
   * @param {object} entry - 题记录（含冻结题面）。
   * @param {'answer'|'ignore'} kind - 通知族。
   * @param {number[]} [selected] - 已选序号（answer 族）。
   * @param {string} [custom] - 自定义正文（answer 族）。
   * @returns {boolean} true＝投递已被宿主接受。
   */
  #deliverLateNotice(batch, questionId, entry, kind, selected, custom) {
    const batchId = batch.batchId;
    // 表达（含模式判定）与全部结构分隔符都在注入这一次交付按活读档一次性计算，
    // 与正文模板同档同时生成——不跨档拼接；语言切换只影响之后新生成的交付。
    const lang = this.#langAtInjection(batch);
    const seps = ANSWER_SEPS[lang === 'zh' ? 'zh' : 'en'];
    // A10：选项行**含有效 description**——通知自含完整题目，不依赖旧工具调用记忆；
    // 标签相同或相似时，操作/风险说明是唯一区别，只拼 label 会丢掉真实差异。
    // description 随选项逐条内联（读接单冻结副本）；答案行按表达规则生成（同
    // 标签项用「label＋说明」复合串，干净判据不满足时整题以「#序号」回退并给
    // 选项行加同款前缀），对照选项行即可定位被选中的那一条（RA-OPTION-IDENTITY）。
    const options = entry.options
      .map((option, index) => optionRow(index, entry.options, lang))
      .join(seps.sep);
    const multiSelect = entry.multiSelect ? 'true' : 'false';
    const delaySeconds = Math.max(0, Math.round((this.now() - batch.receivedAt) / 1000));
    const face = {
      qid: questionId,
      question: entry.question,
      options,
      multiSelect,
      delay: delaySeconds
    };
    let summary;
    let text;
    if (kind === 'ignore') {
      summary = t(lang, 'ask.lateIgnoreSummary', { qid: questionId });
      text = t(lang, 'ask.lateIgnore', face);
    } else {
      // 答案行（需求 §4.4）：已选预设项与自定义回答**并列**——自定义是独立答案
      // 条目，不是预设答案的附加说明；summary 与正文表达同一组实际答案。已选项
      // 按表达规则生成（干净题：题内标签唯一→纯标签、同标签→「label＋说明」复
      // 合串；风险形态→整题「#序号」），对照选项行即可定位实际选择。
      const parts = [];
      const labels = selectionExpressions(entry.options, normalizeSelection(selected), lang)
        .join(seps.sep);
      if (labels !== '') parts.push(labels);
      if (typeof custom === 'string' && custom.trim() !== '') {
        parts.push(t(lang, 'ask.lateCustomAnswer', { custom }));
      }
      const answer = parts.join(seps.partsSep);
      summary = t(lang, 'ask.lateSummary', { qid: questionId, answer });
      text = t(lang, 'ask.lateAnswer', { ...face, answer });
    }
    const agent = batch.agent;
    // 通道选择（需求 §4.4）：空闲 = `agent.status === 'idle'`（宿主 getter，dsh-schedule
    // 同款公共接口）；"未开跑的本包投递" = 收件箱里有未领取的本包通知
    // （form:'notice'；reminder 催领条不算——它不是答案）。两处读取都在防护里：
    // status 抛错按运行中处理（错走 inject 只是多一道补醒，错走 followup 才会在
    // 运行中开新回合）；inbox 抛错按「有未领取」→ 走 inject——死 agent 的投递错
    // 自然落投递失败（设计 §4.3 契约不旁路），活 agent 只是多一道补醒。
    let idle = false;
    try {
      idle = agent?.status === 'idle';
    } catch {
      idle = false;
    }
    let unclaimedOwn = 1;
    if (idle) {
      try {
        unclaimedOwn = unclaimedLateSources(agent).length;
      } catch {
        unclaimedOwn = 1;
      }
    }
    const viaFollowup = idle && unclaimedOwn === 0;
    try {
      const message = createUserMessage({
        content: [{ type: 'text', text }],
        // 通知形：自声明 kind + form/summary 配对，与子代理结算通知
        // 同形；kind 与 lib/interrupts.js 的判定字面同源（导入而非复写）。
        // questionId 与 batchId 进 source：待领账本按「批次＋题号」对账
        // （#pendingLedger——同摘要的不同批次要能逐条区分），questionId 同时
        // 供唤醒 note 报题号；summary 只进模型可见文案，不参与身份判定。
        source: { kind: LATE_ANSWER_SOURCE, form: 'notice', summary, questionId, batchId }
      });
      // 投递次序先于唤醒判定（设计 §4.4）：通知先交给宿主通道（followup 或
      // inject，按上面的状态规则选），调用正常返回＝宿主已接受；抛错＝宿主
      // 没收下——此刻不存在可领取消息，任何到达事实都不得制造。
      if (viaFollowup) {
        agent.followup(message);
      } else {
        agent.inject(message);
      }
    } catch (error) {
      audit(`late ${kind} ${viaFollowup ? 'followup' : 'inject'} failed for batch ${batchId}: ${String(error?.message ?? error)}`);
      return false;
    }
    // 投递已被宿主接受，到达事实自此成立：先登记（待领账本 + 空闲观察，仅
    // inject 件需要——followup 自开回合即领取，无滞留可观察），后发唤醒事件
    // ——事件的等待方读宿主收件箱，登记先于广播保持事实与信号同序。
    if (!viaFollowup) {
      this.lateLedger.push({
        agentId: batch.sessionId,
        agent,
        batchId,
        questionId,
        question: face.question
      });
      this.#armSweep(agent);
    }
    this.emitEvent(LATE_ANSWER_EVENT, {
      agentId: batch.sessionId,
      questionId,
      kind: kind === 'ignore' ? 'ignore' : 'answer',
      summary
    });
    // 迟到送达也是可证终局（设计 §4.1）：覆盖超时终局——该题的答案已按迟到
    // 通道投出，后续重复提交按「已落定」回执。
    this.#recordFinalOutcome(batch.sessionId, batchId, questionId, 'late-delivered');
    this.#dropIfEmpty(batch);
    return true;
  }

  /** 终局登记的复合键（会话＋批次＋题号；会话缺席按空串——记录仍在，跨会话不顶替）。 */
  #finalKey(sessionId, batchId, questionId) {
    return `${String(sessionId ?? '')}\u0000${String(batchId)}\u0000${String(questionId)}`;
  }

  /** 终局登记的惰性清扫（24 小时，无定时器——登记与查询时点现查现清）。删除
   * 即不可证性起点：该会话此后不再按「从未存在」判缺席（设计 §4.3 判序 ③）。 */
  #sweepFinalOutcomes(now) {
    for (const [key, record] of this.finalOutcomes) {
      if (now - record.at > FINAL_OUTCOME_TTL_MS) {
        this.finalOutcomeEvictions.add(record.sessionId);
        this.finalOutcomes.delete(key);
      }
    }
  }

  /** 每会话 256 条上限（FIFO 淘汰该会话最旧记录；淘汰/过期＝后续按未知，不伪失败）。 */
  #capFinalOutcomes(sessionId) {
    let count = 0;
    for (const record of this.finalOutcomes.values()) {
      if (record.sessionId === sessionId) count += 1;
    }
    while (count > FINAL_OUTCOME_MAX_PER_SESSION) {
      let evicted = false;
      for (const [key, record] of this.finalOutcomes) {
        if (record.sessionId !== sessionId) continue;
        this.finalOutcomeEvictions.add(sessionId);
        this.finalOutcomes.delete(key);
        evicted = true;
        break;
      }
      if (!evicted) break;
      count -= 1;
    }
  }

  /**
   * 终局登记入册（设计 §4.1）：同键重登覆盖（终局以最后一次可证事实为准——
   * 迟到送达覆盖超时终局）。
   */
  #recordFinalOutcome(sessionId, batchId, questionId, status) {
    const now = this.now();
    this.#sweepFinalOutcomes(now);
    this.finalOutcomes.set(this.#finalKey(sessionId, batchId, questionId), {
      sessionId, batchId, questionId, status, at: now
    });
    this.#capFinalOutcomes(sessionId);
  }

  /**
   * 终局查询（设计 §4.1 三态）：有记录 → `{ status }`（已落定或已清扫）；
   * 无记录 → `null`（未知——不据此称未送达）。过期与淘汰同无记录。
   */
  finalOutcomeOf(sessionId, batchId, questionId) {
    this.#sweepFinalOutcomes(this.now());
    const record = this.finalOutcomes.get(this.#finalKey(sessionId, batchId, questionId));
    return record === undefined ? null : { status: record.status };
  }

  /**
   * 操作登记入口（ASK-SUBMISSION-SCOPE-01，设计 §4.3 操作账本；P2① 返修：
   * 账本按**会话级键**（`sessionId\0operationId`）——错会话携同 ID 不再命中
   * 既有记录：既不暴露「记录存在」的 conflict 形（跨会话探询＝查无，与真缺席
   * 同形零泄露），也不顶替他会话的原操作）。同步占位、去重与受理窗校验都在
   * 这里；业务执行在占位之后由调用方进行。重放先于活批检查（判序 ②）：齐答
   * 出列/清扫后同 ID 重放仍取原回执，不被「批缺席」吞掉。
   * @param {object} input
   * @param {string} input.action - 动作名（answer/ignore/extend）。
   * @param {string} input.generation - 服务世代（envelope 已核 == 当前代）。
   * @param {string} input.sessionId - envelope 会话（账本键的一半）。
   * @param {string} input.operationId - 操作 ID（带代标签与创建时刻）。
   * @param {object} input.target - 目标身份（answer/ignore 为 {batchId, questionId}；
   *   extend 为 {scope:'session'}——组级目标集合的登记形态）。
   * @param {string} [input.digest] - 载荷摘要（answer 的 selected 归一＋custom；
   *   相同 ID 不准替换选择或正文）。
   * @returns {{kind:'replay', record:object}|{kind:'started', record:object}|{kind:'conflict', record:object}|{kind:'expired'}|{kind:'capacity'}}
   */
  beginOperation({ action, generation, sessionId, operationId, target, digest }) {
    const createdAt = operationCreatedAt(operationId);
    if (createdAt === null) return { kind: 'expired' };
    const now = this.now();
    const key = opKeyOf(sessionId, operationId);
    const existing = this.operations.get(key);
    if (existing !== undefined) {
      // 同会话同 ID 同身份同摘要 → 只读回执（不执行）；同会话同 ID 异身份/异
      // 摘要 → 冲突拒绝并**关联原操作身份**（同会话操作者可见自己的原操作——
      // 不跨会话泄露；错会话同 ID 走不到这里，见上）。
      const sameIdentity = existing.action === action
        && existing.generation === generation
        && existing.sessionId === sessionId
        && existing.target.batchId === target.batchId
        && existing.target.questionId === target.questionId
        && existing.digest === digest;
      return sameIdentity ? { kind: 'replay', record: existing } : { kind: 'conflict', record: existing };
    }
    // 受理窗（设计 §4.3「操作 ID 带创建时刻」）：首次提交距创建时刻超过 5 分钟
    // 不再受理——重连只读回执，无回执不得自动执行。时钟倒走同样不受理；判窗
    // 读数经实例级单调化（十一轮收尾 ①）——原始钟回拨不重开已届满的窗：迟到
    // 的原写在回拨后到达仍 expired，替代操作不与之叠加。
    if (now - createdAt > OPERATION_ACCEPT_WINDOW_MS || createdAt - now > OPERATION_ACCEPT_WINDOW_MS) {
      return { kind: 'expired' };
    }
    const ids = this.operationsBySession.get(sessionId) ?? new Set();
    // 逐出：过期终局（超 24h）与已过受理窗的终局；inflight 占位不逐出（它还没
    // 有可判定的窗口边界）。仍满 → 拒新操作（零副作用）。
    if (ids.size >= OPERATION_MAX_PER_SESSION) {
      for (const id of [...ids]) {
        const record = this.operations.get(opKeyOf(sessionId, id));
        if (record === undefined || record.state === 'inflight') continue;
        const age = now - record.submittedAt;
        const windowClosed = now - record.createdAt > OPERATION_ACCEPT_WINDOW_MS;
        if (age > OPERATION_FINAL_TTL_MS || windowClosed) {
          ids.delete(id);
          this.operations.delete(opKeyOf(sessionId, id));
          // 六轮收尾 ③：逐出即「无记录＝从未入账」的可证性终点——该会话此后
          // 的无记录回执保持 unconfirmed（receiptOf 按 operationEvictions 分档）。
          // 七轮收尾 ①：标记集有界——超限淘汰最旧并整体降档（见字段说明）。
          // 九轮收尾 ①：撤回八轮收尾 ② 的首次逐出时刻登记——被逐出的**已执行**
          // 操作同样满足「创建早于逐出且已过受理窗」，该推断会把已生效操作判成
          // 可证缺席（两位审查者独立复现：accepted extend 被逐出后重查误回
          // acceptanceClosed、客户端解锁放出第二笔加时）；无逐操作证据时缺席
          // 一律 unconfirmed，不引入无界的逐出时刻表。
          this.operationEvictions.add(sessionId);
          if (this.operationEvictions.size > OPERATION_EVICTION_MARKS_LIMIT) {
            this.operationEvictions.clear();
            this.operationEvictionsDropped = true;
          }
        }
      }
      if (ids.size >= OPERATION_MAX_PER_SESSION) return { kind: 'capacity' };
    }
    const record = {
      operationId, action, generation, sessionId,
      target: { ...target }, digest, createdAt, submittedAt: now,
      state: 'inflight', receipt: undefined, rejection: undefined
    };
    this.operations.set(key, record);
    ids.add(operationId);
    this.operationsBySession.set(sessionId, ids);
    return { kind: 'started', record };
  }

  /** 终局落账（accepted/rejected/undelivered；rejection 携 RemoteError 供重放与
   * 回执重查原样复现）。inflight 保持（响应丢失 → 未确认）。会话级键定位
   * （P2①）：跨会话同 ID 的在册操作不受他会被落账。 */
  finishOperation(sessionId, operationId, state, receipt, rejection) {
    const record = this.operations.get(opKeyOf(sessionId, operationId));
    if (record === undefined || record.state !== 'inflight') return;
    record.state = state;
    record.receipt = receipt;
    record.rejection = rejection;
    record.submittedAt = this.now();
  }

  /**
   * 回执重查（receipts 专用，设计 §4.3）：按**会话级键**读单条操作。在册 →
   * 原终局回执；**无记录分三档**（六轮收尾 ③；七轮收尾 ① 补瞬时性；八轮收尾
   * ① 全部改按服务端时刻，客户端本地时钟不参与判窗；十一轮收尾 ① 起服务端
   * 时刻取实例级**单调读数**——钟回拨不把已届满的窗改回 acceptanceOpen，
   * 迟到原写不因此重新可入账）——该会话的操作账本从未
   * 逐出时：受理窗内（服务端时刻距创建时刻不超窗且不超前超窗）＝「读时未入
   * 账」（原写请求可能仍在途——网关受理有异步步骤，重查可先于原写到达），回
   * `{state:'absent', acceptanceOpen:true}`；受理窗届满（服务端时刻距创建时刻
   * 超窗）＝同 ID 首次提交不再被受理、原写再不能入账，回
   * `{state:'absent', acceptanceClosed:true}`；创建时刻超前服务端时刻超窗
   * （future——ID 不可信，时钟追上后同 ID 仍可能首次入账），回
   * `{state:'absent', future:true}`（客户端按 unconfirmed 处置）。发生过逐出
   * （或逐出标记集曾超限降档）→ 一律 `unconfirmed`（九轮收尾 ① 撤回八轮收尾
   * ② 的恢复推断：被逐出的已执行操作同样满足「创建早于逐出且过窗」，缺逐操
   * 作证据时缺席不可证——该会话的缺席＝永久未知，用户出路＝既有未确认显示行
   * 指明原会话对账）。跨会话探询＝与真缺席同形（同档 `absent`），零读泄露；世代失配
   * （记录属旧服务代）→ `unconfirmed`。保留探针前缀（`probe:`）恒不判 absent
   * ——其创建时刻不可解析，受理窗无从谈起，「从未入账」的证明不适用；能力识
   * 别仍以「回执键在场」判（G3 有键、G1 无 receipts 方法即不可用）。
   * @param {string} operationId
   * @param {string} sessionId
   * @param {number} serviceGeneration - 当前服务世代（失配按未确认读）。
   * @returns {{state:string, acceptanceOpen?:boolean, acceptanceClosed?:boolean,
   *   future?:boolean, receipt?:object,
   *   rejection?:{code:string, reasonKey?:string}}}
   */
  receiptOf(operationId, sessionId, serviceGeneration) {
    if (typeof operationId === 'string' && operationId.startsWith(ASK_PROBE_OPERATION_PREFIX)) {
      return { state: 'unconfirmed' };
    }
    const record = this.operations.get(opKeyOf(sessionId, operationId));
    if (record === undefined || record.sessionId !== sessionId) {
      const now = this.now();
      const createdAt = operationCreatedAt(operationId);
      // 九轮收尾 ①：撤回八轮收尾 ② 的推断。「创建时刻早于首次逐出时刻且受理
      // 窗已届满」不能证明缺席——被逐出的**已执行**操作（如 accepted 后被容量
      // 逐出、直回执丢失的加时）同样满足这两个条件，按 acceptanceClosed 回执
      // 会让客户端解锁并放出第二笔同会话加时（两位审查者独立复现）。有逐出
      // 可能（该会话 operationEvictions 非空，或标记集曾超限降档）且缺逐操作
      // 证据时，缺席一律 `unconfirmed`（可能已执行、回执不可核——永不解锁，
      // 用户出路＝既有未确认显示行指明原会话对账，§4.3 如实登记）。
      if (this.operationEvictionsDropped || this.operationEvictions.has(sessionId)) {
        return { state: 'unconfirmed' };
      }
      // 八轮收尾 ①：无记录分三档，全部以服务端时刻为准（客户端本地时钟不
      // 参与）；十一轮收尾 ①：该时刻为实例级单调读数——钟回拨不把已届满的
      // 窗改回 acceptanceOpen（acceptanceClosed 已回后回拨，迟到原写经
      // beginOperation 同样仍 expired，两笔不叠加）。创建时刻不可解析（含异形
      // ID）——首次提交会被 expired 拒绝，受理窗对它恒已届满，按 acceptanceClosed。
      if (createdAt === null) return { state: 'absent', acceptanceClosed: true };
      // 创建时刻超前服务端时刻超窗（future）——ID 不可信：一旦时钟追上，同 ID
      // 仍可能首次入账，不能按缺席证明任何事实，按 unconfirmed。
      if (createdAt - now > OPERATION_ACCEPT_WINDOW_MS) return { state: 'absent', future: true };
      if (now - createdAt <= OPERATION_ACCEPT_WINDOW_MS) {
        return { state: 'absent', acceptanceOpen: true };
      }
      return { state: 'absent', acceptanceClosed: true };
    }
    if (record.generation !== serviceGeneration) return { state: 'unconfirmed' };
    if (record.state === 'inflight') return { state: 'inflight' };
    if (record.state === 'rejected') {
      // 三轮返修 P2④：拒绝档**回显完整身份**（action/operationId/sessionId/
      // generation）——客户端逐项核对后才能把该拒绝落为本操作的终局（此前
      // 只回 {code,reasonKey}，客户端无从核身份）。
      return {
        state: 'rejected',
        rejection: {
          ...(record.rejection !== undefined ? record.rejection : {}),
          action: record.action,
          operationId,
          sessionId: record.sessionId,
          generation: record.generation,
          ...(record.action === 'extend' ? {} : {
            batchId: record.target.batchId, questionId: record.target.questionId
          })
        }
      };
    }
    return { state: record.state, ...(record.receipt !== undefined ? { receipt: record.receipt } : {}) };
  }

  /**
   * 结算系统通知载体（§12.2，2026-11-23 需求方裁定；承接原「批次结算的状态
   * 附加」）：等待结束时（全批未答或含未答题）**必发**——与工具结算同步
   * （先调用发送接口，再 resolve；模型侧首个实际请求是否含通知需真机验证）。
   * 未答（timeout）与不答（skip）题不出答案项（#answersOf），状态事实由本
   * 通知承载：按批聚合一条＝聚合头句（§12 待批新句——**三轮返修待批隔离**：
   * `ask.statusHeader` 未入词典，隔离期省略头句行；两句定性句暂用 022 线
   * 已核准原文，§12 原话批准后一次性放开，见 lib/text.js 待批位与 §9.4）
   * ＋逐题「定性句＋题号＋题干」。source 标系统定性
   * （`form:'system-notice'`＋`system:true`，独立 kind 不与迟到作答混淆）；
   * rc.5 无独立系统消息通道（followup/inject 为仅有公开入口，逐版核）——
   * 降级载体实际为 role:user；source 标记在模型输入能否与用户发言区分待真机证明。
   * 通知不占用用户答案字段。
   * 选路与迟到作答同款（空闲且无未领取的本包通知 → followup；否则 inject）。
   *
   * 投递确权（证据语义按 rc.5 实证确定——inbox.mutate 先持久
   * append 再 emit，且领取可移除条目，**可读列表缺席不能证明从未插入**）：
   * - **已接受**（对账确认在收件箱）：登记「已接受且未领取」的 status 记录
   *   （watch 可用性入册）并武装每主体空闲观察（whenIdle 只补醒；补醒前按
   *   同一消息身份确仍待领取）。
   * - **接受未知**（缺席或不可读——插入与否无从证明）：不重投正文（宿主无
   *   投递幂等，重投＝双条风险），登记 unconfirmed 开放缺口。三分支框架中
   *   的「明确未接受＝有界重发」在 rc.5 无可证信号面（缺席≠未插入），不
   *   触发；边界登记设计 §9.4。
   * 两分支都不回写 custom（#answersOf 只含真实作答）。必发通知终不可达＝
   * 一级开放缺口报需求方（§12.3）。
   */
  #deliverStatusNotice(batch, undecided) {
    this.#expireStatusPending();
    const lang = this.#langAtInjection(batch);
    // 聚合头句尚未批准，不读取待批键。批准后与两条逐题文案一并启用（§9.4）。
    const lines = [];
    for (const { questionId, entry, kind } of undecided) {
      lines.push(t(lang, kind === 'ignored' ? 'ask.statusSkip' : 'ask.statusTimeout', {
        qid: questionId,
        question: entry.question
      }));
    }
    const summary = t(lang, 'ask.statusSummary', { count: undecided.length });
    const agent = batch.agent;
    const message = createUserMessage({
      content: [{ type: 'text', text: lines.join('\n\n') }],
      source: {
        kind: ASK_STATUS_SOURCE,
        form: 'system-notice',
        system: true,
        summary,
        batchId: batch.batchId,
        // 六轮收尾 ②：待领对账按「批次＋题号」复合键（与迟到作答同口径）——
        // 结算通知覆盖批内多题，题号全集进 source，真机探针与状态面按题配对。
        questionIds: undecided.map(({ questionId }) => questionId)
      }
    });
    /** 单次投递：通道现选，正文同一份；通道先落 `lastChannel` **再调宿主接口**
     * ——宿主抛错时证据仍知道按哪条通道核（followup 队列不在 inbox 投影里，
     * 缺席不证明未插入）。返回**实际通道**。 */
    let lastChannel = undefined;
    const attempt = () => {
      let idle = false;
      try {
        idle = agent?.status === 'idle';
      } catch {
        idle = false;
      }
      let unclaimedOwn = 1;
      if (idle) {
        try {
          unclaimedOwn = unclaimedLateSources(agent).length;
        } catch {
          unclaimedOwn = 1;
        }
      }
      if (idle && unclaimedOwn === 0) {
        lastChannel = 'followup';
        agent.followup(message);
        return 'followup';
      }
      lastChannel = 'inject';
      agent.inject(message);
      return 'inject';
    };
    /** 抛错后的证据读取（按通道分别处理）：inject → 对账收件箱（true=已插入；
     * undefined=缺席或不可读，均＝未知——缺席不能证明从未插入）；followup →
     * 恒 undefined（队列不可对账）。**不再有 false 档**——「可证未插入」在
     * rc.5 不可达（append 先持久、领取可移除），三分支的「明确未接受＝有界
     * 重发」随之不触发（§9.4 边界登记）。 */
    const evidence = (channel) => {
      if (channel !== 'inject') return undefined;
      try {
        return this.#statusNoticePending(agent, batch.batchId) === true ? true : undefined;
      } catch {
        return undefined;
      }
    };
    const acceptedPending = (channel, via) => {
      // 已接受待领：登记 status 待领（watch 可用性入册——whenIdle 缺席的 agent
      // 形态不可观察，记录仍经 state() 的 statusPending 面可见，不冒充已武装）
      // 并主动武装只补醒观察（沿用 #armSweep 形态；补醒恰一次，见 #pendingStatus）。
      // 正常接受（inject 路）同样登记——末步竞态可滞留任何 inject 件，不因
      // 「投递没抛错」豁免观察（§12.2 与补醒不重叠：一条补醒覆盖全部滞留，
      // 通知本体已接受则不重投同批正文）。
      batch.statusCarrierOk = true;
      const watch = typeof agent?.whenIdle === 'function' ? 'armed' : 'unavailable';
      this.statusPending.push({
        agentId: batch.sessionId,
        agent,
        batchId: batch.batchId,
        questionIds: undecided.map(({ questionId }) => questionId),
        at: this.now(),
        channel,
        watch,
        reminded: false
      });
      if (watch === 'unavailable') {
        audit(`status notice for batch ${batch.batchId} accepted (${via}); idle watch unavailable on this agent shape — record visible via state(), no reminder`);
      }
      this.#armSweep(agent);
      audit(`status notice for batch ${batch.batchId} accepted (${via}); pending-claim watch armed`);
    };
    try {
      const channel = attempt();
      batch.statusCarrierOk = true;
      // 正常接受：inject 路同样登记待领观察（末步竞态可滞留——与迟到作答同款
      // 风险面）；followup 自开回合即领取，无滞留可观察。
      if (channel === 'inject') {
        acceptedPending(channel, 'normal accept');
      } else {
        audit(`status notice for batch ${batch.batchId} accepted (normal accept via followup)`);
      }
    } catch (error) {
      if (evidence(lastChannel) === true) {
        // 抛错但按消息身份在场（append 已持久、抛错发生在其后）＝已接受。
        acceptedPending(lastChannel, 'accepted after error');
        return;
      }
      // 接受未知（缺席或不可读——插入与否无从证明；followup 队列不可对账）：
      // 不重投正文（无双条风险敞口），单列未确认——开放缺口非静默。
      audit(`status notice for batch ${batch.batchId} acceptance unknown (${lastChannel === 'followup' ? 'followup queue not reconcilable' : 'inbox absent or unreadable'}): ${String(error?.message ?? error)}`);
      this.#recordStatusGap(batch, undecided, 'unconfirmed');
    }
  }

  /** 按消息身份（kind＝ASK_STATUS_SOURCE＋batchId）对账收件箱（A③ 二轮返修：
   * **两态**）：true=仍在（未领取）；undefined=**未知**——可读列表缺席（append
   * 先持久、领取可移除——缺席不能证明从未插入）或不可读（inbox 缺席/非对象、
   * 两列表不可读、getter 抛错）同归未知，不据此重投。原 false（可证不在）档
   * 删除：rc.5 inbox.mutate 先持久 append 再 emit（dsh-agent-loop :203-207），
   * 无「可证未插入」信号面（§9.4 边界登记）。 */
  #statusNoticePending(agent, batchId) {
    let inbox;
    try {
      inbox = agent?.inbox;
    } catch {
      return undefined;
    }
    if (inbox === null || typeof inbox !== 'object') return undefined;
    for (const list of [inbox.nextStep, inbox.nextTurn]) {
      if (!Array.isArray(list)) continue;
      for (const message of list) {
        const source = message?.source;
        if (source?.kind === ASK_STATUS_SOURCE && source.batchId === batchId) return true;
      }
    }
    return undefined;
  }

  /** 「已接受且未领取」status 登记的对账读取（A③/A⑤ 二轮返修）：返回**仍待领
   * 且尚未补醒过**的记录驱动本轮补醒；对账两态（在场=true / 未知=undefined——
   * 缺席不能证明已领取，rc.5 append 先持久、移除路径不止领取），未知记录保留
   * （不误剪）但不驱动补醒；超 `OPERATION_FINAL_TTL_MS` 仍未领取的按未确认
   * 缺口登记后剪除（**结构化终止不依赖 whenIdle**——#expireStatusPending 的
   * 懒清扫在 state() 读取与每次投递时同样执行，无后续任务/无 whenIdle 的形态
   * 也能到期出册，A⑤）。 */
  #pendingStatus(agent) {
    const now = this.now();
    const pending = [];
    for (let i = this.statusPending.length - 1; i >= 0; i -= 1) {
      const item = this.statusPending[i];
      if (item.agent !== agent) continue;
      if (now - item.at > OPERATION_FINAL_TTL_MS) {
        this.statusPending.splice(i, 1);
        audit(`status claim for batch ${item.batchId} remains unknown at expiry (TTL)`);
        this.#pushStatusGap(item.batchId, item.agentId, item.questionIds, 'unconfirmed');
        continue;
      }
      if (item.reminded === true) {
        // 一次性终止：已补醒过的记录不再驱动补醒（通知本体仍在收件箱，等待
        // 自然领取；TTL 到期由 #expireStatusPending/#pendingStatus 终结）。
        continue;
      }
      if (this.#statusNoticePending(agent, item.batchId) === true) {
        pending.push(item);
      }
      // undefined（缺席或不可读＝未知）：保留记录（不能证已领取，也不冒充仍待
      // 领——不驱动补醒；TTL 是最终终止）。
    }
    return pending;
  }

  /** status 待领登记的全量懒清扫（A⑤）：TTL 到期即出册＋登记 unconfirmed 缺口
   * ——不依赖 whenIdle 成功或后续任务，任何 state() 读取与结算投递都会路过
   * 这里；无后续活动时界面/验证侧的 state 轮询同样触发终止（实证暴露面）。 */
  #expireStatusPending() {
    const now = this.now();
    for (let i = this.statusPending.length - 1; i >= 0; i -= 1) {
      const item = this.statusPending[i];
      if (now - item.at <= OPERATION_FINAL_TTL_MS) continue;
      this.statusPending.splice(i, 1);
      audit(`status claim for batch ${item.batchId} remains unknown at expiry (TTL sweep)`);
      this.#pushStatusGap(item.batchId, item.agentId, item.questionIds, 'unconfirmed');
    }
  }

  /** 开放缺口登记的结构化入口（P2③ 抽出；三轮返修 A④：**复合键**）：
   * 同一批可同时有不同类别的缺口（如「状态送达未知 unconfirmed」与「撤权
   * 未送达 relinquish-undelivered」）——按（batchId, kind）复合键各自入册、
   * **互不覆盖**（此前按 batchId 单键「最后形态胜」会把先登的类别抹去）；
   * 同键重复登记按最后形态原位更新。上限 20 条（超限丢最旧）。 */
  #pushStatusGap(batchId, sessionId, questionIds, kind) {
    const existing = this.statusGaps.find((gap) => gap.batchId === batchId && gap.kind === kind);
    const entry = {
      batchId,
      sessionId,
      questionIds: [...questionIds],
      kind,
      at: this.now()
    };
    if (existing !== undefined) {
      Object.assign(existing, entry);
      return;
    }
    this.statusGaps = [...this.statusGaps.slice(-19), entry];
  }

  /** 开放缺口登记（设计 §4.1：终不能交付＝非静默，按失败形态登记交需求方决定；
   * state() 的 statusGaps 暴露给验证/面板侧，客户端不冒认送达）。 */
  #recordStatusGap(batch, undecided, kind) {
    batch.statusCarrierOk = false;
    this.#pushStatusGap(
      batch.batchId,
      batch.sessionId,
      undecided.map(({ questionId }) => questionId),
      kind
    );
  }

  /** 观察失败降级（三轮返修 A⑤）：`watch:'armed'` 的观察半途失败（whenIdle
   * 抛错/账本读取抛错）时，本 agent 的 status 待领登记**不再假装观察在途**——
   * watch 就地降级为 `'failed'`（state() 的 statusPending 面可见「已接受但
   * 观察失败＝送达状态未知」），TTL 仍是最终终止；不重投正文（A③ 语义）。 */
  #degradeStatusWatch(agent) {
    let degraded = 0;
    for (const item of this.statusPending) {
      if (item.agent !== agent) continue;
      if (item.watch !== 'armed') continue;
      item.watch = 'failed';
      degraded += 1;
    }
    if (degraded > 0) {
      audit(`status pending watch degraded to failed for agent ${String(agent.id)} (${String(degraded)} record(s) — model delivery unknown)`);
    }
  }

  /**
   * 末步竞态防护（需求 §4.4）：inject 落在回合最后一次领取之后 → 消息滞留
   * next-step，且不再有领取点。空闲观察（`agent.whenIdle()`，dsh-schedule 同款
   * 公共接口）到达 idle 时若待读登记仍非空 → 补发一条**极小** followup 提醒
   * （`form:'reminder'`，不含作答正文、不重复投递）开回合——新回合首个领取点
   * 整批领走滞留件。每 agent 至多一个在途观察；补醒失败 → 滞留条目转
   * `lost` 名单（设计 §4.3），不重试；**观察半途失败 → status 待领登记的
   * watch 降级为 failed（A⑤，不再假装观察在途）**。
   * @param {object} agent - 目标 agent。
   */
  #armSweep(agent) {
    if (this.disposed) return;
    // whenIdle 是观察的前提（dsh-agent-loop 公共接口，dsh-schedule 同款）；缺席的
    // agent 形态（异常宿主/旧测试替身）不武装——宁可滞留给下一批投递重新判定，
    // 不可把"无法观察"当成"已经空闲"立即补醒。
    if (typeof agent?.whenIdle !== 'function') return;
    if (this.sweeps.has(agent.id)) return;
    const token = {};
    this.sweeps.set(agent.id, token);
    for (const item of this.statusPending) {
      if (item.agent === agent) item.watch = 'armed';
    }
    const observe = async () => {
      try {
        await agent.whenIdle();
      } catch (error) {
        // 观察失败（agent 引用失效等）：放弃本观察；滞留件留待下一批投递重新武装。
        audit(`late-answer idle watch failed for agent ${String(agent.id)}: ${String(error?.message ?? error)}`);
        if (this.sweeps.get(agent.id) !== token) return;
        this.sweeps.delete(agent.id);
        this.#degradeStatusWatch(agent);
        return;
      }
      if (this.sweeps.get(agent.id) !== token) return;
      this.sweeps.delete(agent.id);
      if (this.disposed) return;
      // 账本对账要读宿主 inbox getter——projection 注销等形态下**按设计抛错**
      // （dsh-agent-loop `current()` 的 inactive projection 分支）。observe 的后半段
      // 必须整体在防护里：读取失败按观察失败同款处置（audit + 放弃本观察，账本
      // 保留待下一批投递重新武装）——裸奔会让 `void observe()` 收到 reject，
      // unhandledRejection 会把整实例打掉。
      let pending;
      let pendingStatus;
      try {
        pending = this.#pendingLedger(agent);
        // 同一观察续段一并核状态通知（设计 §4.1「已接受且未领取」的主动补醒：
        // 即便无下一批也无迟到通知，status 登记也在观察范围内；#pendingStatus
        // 同读收件箱，抛错按本观察失败同款处置）。
        pendingStatus = this.#pendingStatus(agent);
        const stillPending = new Set(pendingStatus);
        for (const item of this.statusPending) {
          if (item.agent === agent && item.watch === 'armed' && !stillPending.has(item)) {
            // 收件箱没有该条目，但没有独立的领取证据。
            item.watch = 'unknown';
          }
        }
      } catch (error) {
        audit(`late-answer ledger read failed for agent ${String(agent.id)}: ${String(error?.message ?? error)}`);
        // A⑤：账本读取抛错＝观察续段半途失败——armed 登记同款降级 failed。
        this.#degradeStatusWatch(agent);
        return;
      }
      if (pending.length === 0 && pendingStatus.length === 0) return;
      const stranded = pending.length + pendingStatus.length;
      const lang = this.#liveLang();
      try {
        // 补醒文案沿用 ask.lateReminder（词典不新增原文）：仅 status 通知滞留时
        // 文案点名「迟到作答」略有出入——开回合后收件箱内即为本体通知，语义
        // 不误导；该出入作为词典约束登记在设计 §9 待核清单。
        agent.followup(createUserMessage({
          content: [{ type: 'text', text: t(lang, 'ask.lateReminder') }],
          // form:'reminder'：催领条，不是答案——`unclaimedLateSources` 对它不命中，
          // 不会被误读成又一条待读作答。
          source: {
            kind: LATE_ANSWER_SOURCE,
            form: 'reminder',
            summary: t(lang, 'ask.lateReminderSummary')
          }
        }));
        audit(`late-answer sweep reminder sent for agent ${String(agent.id)} (${String(stranded)} stranded)`);
        // P2③ 一次性终止：status 待领记录补醒恰一次——已补醒即出册（通知本体
        // 仍在收件箱，新回合整批领走；不再重复提醒）。
        for (const item of pendingStatus) {
          const index = this.statusPending.indexOf(item);
          if (index >= 0) this.statusPending.splice(index, 1);
        }
      } catch (error) {
        audit(`late-answer sweep reminder failed for agent ${String(agent.id)}: ${String(error?.message ?? error)}`);
        // 转账本 → lost（设计 §4.3）：滞留件无领取点且补不进来，进界面报错名单。
        for (const item of pending) {
          const index = this.lateLedger.indexOf(item);
          if (index >= 0) this.lateLedger.splice(index, 1);
          this.#recordLost(item);
        }
        // P2③：status 待领的补醒失败 → 结构化缺口（可见，不静默）——通知本体
        // 已在收件箱（模型下一自然回合照常领取），损失的是时效，按
        // reminder-failed 登记（一次性终止：出册，不再重复尝试）。
        for (const item of pendingStatus) {
          const index = this.statusPending.indexOf(item);
          if (index >= 0) this.statusPending.splice(index, 1);
          this.#pushStatusGap(item.batchId, item.agentId, item.questionIds, 'reminder-failed');
        }
      }
    };
    void observe();
  }

  /**
   * 待领登记的懒剪除读取：把账本条目与 agent 收件箱对账——还在收件箱里的
   * （未领取）返回，已被领取的（claim 后移出收件箱）从账本剪掉。
   *
   * 身份判定按**稳定批次标识＋题号**（批次注册表的 `batchId` 与通知 source 的
   * `questionId`；一次投递周期内同一组合至多一条通知），不按 summary 字符串：
   * 不同批次的同题号、同答案会生成逐字相同的摘要，字符串相等推定会把已领取
   * 条目留在账上（ASK-PENDING-IDENTITY），补醒与 lost 名单随之多算。判定与
   * `unclaimedLateSources` 同源（`kind` 本包串＋`form:'notice'`，`reminder`
   * 催领条不算）；该共享函数只投影 questionId/summary（等待侧口径），批次标识
   * 在这里直读收件箱 source 原文。inbox getter 抛错同样**向上抛**——调用点
   * （#armSweep 的观察续段）按观察失败防护承接（与 `unclaimedLateSources`
   * 的读取同一防护口径）。
   * @param {object} agent - 目标 agent。
   * @returns {object[]} 仍未领取的账本条目。
   */
  #pendingLedger(agent) {
    const inbox = agent?.inbox;
    const unclaimed = new Set();
    for (const list of [inbox?.nextStep, inbox?.nextTurn]) {
      if (!Array.isArray(list)) continue;
      for (const message of list) {
        const source = message?.source;
        if (source?.kind !== LATE_ANSWER_SOURCE) continue;
        if (source.form !== 'notice') continue;
        unclaimed.add(`${String(source.batchId ?? '')}\u0000${String(source.questionId ?? '')}`);
      }
    }
    const pending = [];
    for (let i = this.lateLedger.length - 1; i >= 0; i -= 1) {
      const item = this.lateLedger[i];
      if (item.agent !== agent) continue;
      if (unclaimed.has(`${String(item.batchId)}\u0000${String(item.questionId)}`)) {
        pending.push(item);
      } else {
        this.lateLedger.splice(i, 1);
      }
    }
    return pending;
  }

  /**
   * 组级延长（需求 §4.3）：作用于该会话**当下在窗且未到期**的全部批次——原截止时间
   * 上加本次时长（**点击时刻**活读快照的 `askExtendMs`），重挂到期回调（旧回调
   * 的排队时长作废）。已到期批不复活（`phase !== 'open'` 或 `now ≥ expiresAt`
   * 的都不动——延长只作用于未到期批次）；跨组隔离（组键 = sessionId）。
   * **累加语义**：每次点击都会再延长一段（不是幂等——连点 N 次就加 N 段）；
   * 客户端的失败重试提示因此要求先看刷新后的剩余时间再决定是否再点。
   * 无在窗批 → 0，也是成功。
   * @param {string} sessionId - 会话（agent）id——组键。
   * @returns {number} 本次实际延长的批次数。
   */
  extend(sessionId) {
    const snapshot = this.readSnapshot() ?? {};
    const extendMs = typeof snapshot.askExtendMs === 'number' && Number.isFinite(snapshot.askExtendMs)
      && snapshot.askExtendMs > 0 ? snapshot.askExtendMs : 60000;
    const now = this.now();
    let extended = 0;
    for (const batch of this.batches.values()) {
      if (batch.sessionId !== sessionId || batch.phase !== 'open') continue;
      if (this.#isSettled(batch) || now >= batch.expiresAt) continue;
      batch.expiresAt += extendMs;
      this.#armExpiry(batch);
      extended += 1;
    }
    return extended;
  }

  /** 竞态补醒失败 → lost 名单（复合键去重、上限 20，设计 §4.3）。`sessionId`
   * 供界面给出「打开所属会话直接回复」的恢复入口（需求 §4.4 失败提示的可行
   * 下一步）。 */
  #recordLost(item) {
    const key = `${item.batchId}/${item.questionId}`;
    if (this.lost.some((lost) => `${lost.batchId}/${lost.questionId}` === key)) return;
    this.lost = [...this.lost.slice(-19), {
      batchId: item.batchId,
      questionId: item.questionId,
      question: item.question,
      sessionId: item.agentId
    }];
  }

  /** 该题出列后整批题全落定则删记录（需求 §4.4）。 */
  #dropIfEmpty(batch) {
    if (this.#allDecided(batch)) this.batches.delete(batch.batchId);
  }

  /** state() 的展平条目（设计 §4.3；expired 批次保留供迟到作答）。`lost` 是竞态补醒
   * 失败名单（设计 §4.3 lostAnswers 通道）——客户端轮询时并入面板报错列表。
   * `capabilities` 是新契约能力标记（设计 §4.3 混跑能力矩阵）：新客户端据它在
   * mutation 前确认写接口可用；旧页签忽略未知字段、无参 state 照常。空队列时
   * 标记恒在场（只读不降级）。`statusGaps` 是系统通知开放缺口（验证/对账用）；
   * `statusPending` 是「已接受且未领取」登记面（A⑤ 二轮返修：watch 可用性入册
   * 可见；读取本身触发 TTL 懒清扫——无 whenIdle/无后续任务的形态也能到期终
   * 止，不静默滞留）。 */
  stateItems() {
    this.#expireStatusPending();
    const serverNow = this.now();
    const items = [];
    for (const batch of this.batches.values()) {
      for (const [questionId, entry] of batch.questions) {
        if (entry.state !== 'open') continue;
        // 读接单冻结的题记录（RA-OPTION-IDENTITY）：客户端序号来源（state 轮询
        // 的 options 顺序）与服务端校验/表达来源同源，宿主侧改原载荷不漂移。
        items.push({
          batchId: batch.batchId,
          sessionId: batch.sessionId,
          questionId,
          question: entry.question,
          options: entry.options,
          multiSelect: entry.multiSelect,
          receivedAt: batch.receivedAt,
          expiresAt: batch.expiresAt,
          phase: batch.phase
        });
      }
    }
    return {
      serverNow,
      items,
      lost: [...this.lost],
      capabilities: { operations: 1, receipts: 1 },
      statusGaps: this.statusGaps.map((gap) => ({ ...gap })),
      statusPending: this.statusPending.map((item) => ({
        batchId: item.batchId,
        sessionId: item.agentId,
        questionIds: [...item.questionIds],
        at: item.at,
        channel: item.channel,
        watch: item.watch,
        reminded: item.reminded
      }))
    };
  }

  /**
   * 撤权交还时已收集答案的补投（P2② 返修；A④ 二轮返修补强）：**未结但已有
   * 作答/不答**的批不能整批 `next()` 交还——原生链会把已答题重新问一遍（丢已
   * 答又重问）。改为：原调用按取消形状**显式拒绝**（askAbortedError——可读、
   * 不悬空）；已答/已不答内容经迟到作答通道投出（通知形——模型仍能看到用户
   * 已给的事实，已答不丢）；投递失败的题进 lost 名单（可见，不静默）。open 题
   * 记 swept 终局（后续提交按可证清扫事实回未送达）**并按批登记
   * `relinquish-undelivered` 缺口**（A④：未送达题在账本可见——取消通知只覆盖
   * 已决题，剩余未送达题经 statusGaps 面可查，不静默）；补投武装的滞留观察
   * **保持 armed**（见 relinquish——不再无条件撤除）。
   * @param {object} batch - 未结且已有落定题的批次。
   */
  #flushDecidedOnRelinquish(batch) {
    const undelivered = [];
    for (const [qid, entry] of batch.questions) {
      if (entry.state === 'open') {
        this.#recordFinalOutcome(batch.sessionId, batch.batchId, qid, 'swept');
        undelivered.push({ questionId: qid, entry });
        continue;
      }
      const kind = entry.state === 'ignored' ? 'ignore' : 'answer';
      const delivered = this.#deliverLateNotice(batch, qid, entry, kind, entry.selected, entry.custom);
      if (delivered !== true) {
        this.#recordLost({
          batchId: batch.batchId,
          questionId: qid,
          question: entry.question,
          agentId: batch.sessionId
        });
      }
    }
    // A④：未送达题按批入账（statusGaps 面可见——取消通知只覆盖已决题，剩余
    // open 题的未送达事实不静默）。
    if (undelivered.length > 0) {
      this.#pushStatusGap(
        batch.batchId,
        batch.sessionId,
        undelivered.map(({ questionId }) => questionId),
        'relinquish-undelivered'
      );
    }
  }

  /**
   * 已接管批失去授权时的安全交还（设计 §4.3：授权分层——运行时能力判定翻转
   * 为「不接管」时调用；与 disposeAll 的区别：注册表继续服务 RPC——回执重查、
   * 缺席回执照常，仅接管事实退出）。
   *
   * 处置（P2② 返修）：**未落定任何题**的未结批照旧可逆交还原生
   * （`resolve(next())`——用户在原生卡作答、无重复题、零丢失）；交还后原生链
   * 同步抛错或**异步拒绝**（四轮返修 A④，见 `handBackToNative`）都按取消形状
   * 拒绝并登记 `relinquish-undelivered` 缺口——原生链自身的取消（ASK_ABORTED）
   * 原样透传、不登记；**已有落定
   * 题**的未结批不再整批交还——已答内容经 `#flushDecidedOnRelinquish` 补投
   * （保留已答事实）后原调用按取消形状拒绝（不重问）；已结批（含 expired
   * 留驻）的已结算工具结果**不回改**——只终结剩余补答入口（open 题按「已清
   * 扫」终局入册，后续提交如实报未送达），滞留观察停止（已投递通知仍在宿主
   * 收件箱，模型下一自然回合照常领取）。
   * @param {string} reason - 审计用原因。
   */
  relinquish(reason) {
    for (const batch of [...this.batches.values()]) {
      this.#teardown(batch);
      this.batches.delete(batch.batchId);
      if (this.#isSettled(batch)) {
        // 已结算/过期留驻：不回改结果，终结补答入口——open 题记「swept」终局
        //（后续提交按可证清扫事实回未送达，客户端给原会话指引）＋按批登记
        // relinquish-undelivered 缺口（A④：未送达题账本可见）。
        const sweptOpen = [];
        for (const [qid, entry] of batch.questions) {
          if (entry.state === 'open') {
            this.#recordFinalOutcome(batch.sessionId, batch.batchId, qid, 'swept');
            sweptOpen.push(qid);
          }
        }
        if (sweptOpen.length > 0) {
          this.#pushStatusGap(batch.batchId, batch.sessionId, sweptOpen, 'relinquish-undelivered');
        }
        continue;
      }
      const hasDecided = [...batch.questions.values()].some((entry) => entry.state !== 'open');
      batch.settled = true;
      if (hasDecided) {
        // P2②：部分已答的未结批——补投已收集答案（投递失败的题进 lost）后按
        // 取消形状显式拒绝，不整批重问。
        this.#flushDecidedOnRelinquish(batch);
        batch.reject(askAbortedError());
        continue;
      }
      if (typeof batch.next === 'function') {
        const recordGap = () => this.#pushStatusGap(batch.batchId, batch.sessionId,
          [...batch.questions.keys()], 'relinquish-undelivered');
        let handed;
        try {
          handed = batch.next();
        } catch (error) {
          // 五轮收尾 ②：同步取消与异步取消共用 isNativeAskAbort——原生链自己
          // 的取消原样透传（不是交还失败，不登记缺口）。
          if (isNativeAskAbort(error)) {
            batch.reject(error);
            continue;
          }
          audit(`relinquish hand-back failed for batch ${batch.batchId}: ${String(error?.message ?? error)}`);
          batch.reject(askAbortedError());
          // 三轮返修 A④：交还抛错＝原生链接管失败——本题不可能再送达，按批
          // 登记 relinquish-undelivered 缺口（此前只拒无登记，未送达事实静默）。
          recordGap();
          continue;
        }
        // 四轮收尾 A④：next() 返回的 Promise 异步拒绝不进上面的 catch——交还后
        // 原生链失败同判未送达（登记缺口＋取消形状）；原生链自己的取消
        // （ASK_ABORTED）原样透传。
        handBackToNative(batch, handed, 'relinquish', recordGap);
      } else {
        batch.reject(askAbortedError());
        // 三轮返修 A④：next 缺席（异常形态）同判——未送达入账，不静默。
        this.#pushStatusGap(batch.batchId, batch.sessionId,
          [...batch.questions.keys()], 'relinquish-undelivered');
      }
    }
    // A④ 二轮返修：**不再无条件清观察**——补投/状态通知武装的滞留观察保持
    // armed（末步竞态防护不因撤权消失；观察对账读账本，已领取/缺席不驱动
    // 补醒，TTL 是最终终止）。disposeAll（真正卸载）才整体清观察。
    audit(`ask takeover relinquished (${String(reason)}): open batches handed back to native`
      + ' (partially answered batches cancelled with collected answers re-delivered; unanswered questions recorded as relinquish-undelivered gaps)');
  }

  /**
   * 可逆卸载（设计 §4.1）：对每个**未结批**调 `next()` 并以 `resolve(next())` 把原生链
   * 接管回来（原生卡片接管继续等人），清空注册表、停定时器、摘监听。已结批（超时
   * 已放行/齐答已回流）与 expired 批**不再交还**——cordis waterfall 的 `next` 是对
   * 可变回调表的无护栏闭包，晚调用会重入原生转发器，让浏览器弹出模型早已收到
   * 合成答案的幻影问题卡；expired 批的迟到作答窗口随卸载一并消失。
   * `next` 缺席的未结批（异常形态）按中止形状拒绝——不悬空；`next()` 抛错或
   * 其 Promise 异步拒绝（`handBackToNative`）同按中止形状（卸载后无账可记）；
    * 原生链自己的取消（同步/异步）原样透传（五轮收尾 ②）。
   */
  disposeAll() {
    // 先撤观察/登记（需求 §4.4）：卸载后不再补醒、不再报 lost——内存态随 fiber 消失
    // （设计 §4.1 取舍与批次一致；agent 引用本就失效）。
    this.disposed = true;
    this.sweeps.clear();
    this.lateLedger = [];
    for (const batch of [...this.batches.values()]) {
      this.#teardown(batch);
      this.batches.delete(batch.batchId);
      if (this.#isSettled(batch)) continue;
      batch.settled = true;
      if (typeof batch.next === 'function') {
        let handed;
        try {
          handed = batch.next();
        } catch (error) {
          // 五轮收尾 ②：同步原生取消原样透传（与 relinquish/异步路径同判读）。
          if (isNativeAskAbort(error)) {
            batch.reject(error);
            continue;
          }
          audit(`dispose hand-back failed for batch ${batch.batchId}: ${String(error?.message ?? error)}`);
          batch.reject(askAbortedError());
          continue;
        }
        // 四轮收尾 A④：异步拒绝同按取消形状（卸载后无账可记，不登记缺口）。
        handBackToNative(batch, handed, 'dispose', () => {});
      } else {
        batch.reject(askAbortedError());
      }
    }
  }
}

/**
 * 会话资源 reader 表与共享装饰器（设计 §4.3 授权分层）：写方法与回执重查各
 * 声明 `session` 资源——网关（rc.5 `dsh-api-gateway` 对非 owner peer）在派发前
 * 按 `submission.sessionId` 命名的会话授权，方法体只消费已授权的会话身份；
 * `state` 保持无参全局读（021 全局面板契约，暴露面在设计 §9 正式登记）。
 * 装饰器必须**模块级共享**——`Remote({...})` 每次调用都会新建冻结 reader 记录，
 * 而原型级 marker 的幂等去重按 resources 对象身份判（mark 的同形早退）；每实例
 * 新建装饰器会让第二个实例在同名方法上撞「conflicting invocation markers」。
 */
const ASK_SESSION_READERS = Object.freeze({ session: (submission) => submission?.sessionId });
const ASK_REMOTE_DECORATOR = Remote({ resources: ASK_SESSION_READERS });

/**
 * Remote 方法的辅助链必须停留在模块级，**不能是类私有方法**：宿主网关
 * `prepareInvocation` 以 `receiverContext.extend({ invocation }).get(service)`
 * 取服务的每次调用 Proxy 接收者，再 `Reflect.apply(method, proxy, args)` 进入
 * 方法体；V8 的私有成员品牌检查不认 Proxy——方法体任何 `this.#x` 访问都会抛
 * `Receiver must be an instance of class AskTakeoverService`（gateway/internal，
 * 022 线 cand-022-20261121 b-3/4 实证；本线回归锚在 test 的网关同形 Proxy 用例）。
 * 下列辅助函数带显式 `service` 参数；`this.registry` 是公共字段，经 Proxy get
 * 正常转发到真实实例。
 */

/**
 * 写方法 envelope 读取与校验（先于业务载荷；设计 §4.3 判序的 envelope 档）。
 * 要求 `{action, sessionId, operationId, generation}`：sessionId 必填（会话
 * scoped 写入归属核验），operationId 必填（操作账本身份），generation 必须等于
 * 当前服务世代——旧页签（无 generation）或换代客户端按
 * `async-tools/stale-generation` **可读「需刷新」拒绝，零执行**（混跑矩阵行 1：
 * 本检查先于操作账本、活批与终局记录的任何读取/写入）。拒绝 details 回显本次
 * 发送的操作身份（action／operationId／sessionId／服务端当前世代——五轮收尾 ①：
 * 与收到的世代按定义失配）——客户端据此把
 * 直回执判为**本次操作**的可证拒绝（四轮收尾 ③：无身份的错误封套不落终局）；
 * bad-envelope（身份本身不成立）无从回显，客户端按无有效确认处理。
 * @param {AskTakeoverService} service - 服务实例（读 generation）。
 * @param {string} method - 期望的 action 值（= RPC 方法名）。
 * @param {object} submission - wire 载荷。
 * @returns {{sessionId: string, operationId: string}}
 */
function readAskEnvelope(service, method, submission) {
  const bad = (detail) => new RemoteError('async-tools/bad-envelope',
    `${LOG_PREFIX} malformed submission for ${method}: ${detail}`);
  if (submission === null || typeof submission !== 'object') throw bad('not an object');
  const { action, sessionId, operationId, generation } = submission;
  if (action !== method) throw bad(`action must be ${method}`);
  if (typeof sessionId !== 'string' || sessionId === '') throw bad('sessionId must be a non-empty string');
  if (typeof operationId !== 'string' || operationId === '') {
    throw bad('operationId must be a non-empty string');
  }
  if (generation !== service.generation) {
    // 五轮收尾 ①＋六轮收尾 ⑤：拒绝 details 同时回显两个字段——`generation`
    // ＝服务端当前世代（按定义 ≠ 收到的世代才会走到这里），`sentGeneration`
    // ＝本次**收到的**世代。新客户端按 `sentGeneration` 与记录发送世代逐一
    // 相等把 stale 判读为本次操作的可证拒绝（直接绑定本次提交）；五轮形态
    // 的旧服务端（只回 `generation`）由客户端兼容腿识别。c9ff1bb 及更早的
    // 旧客户端要求 `generation`==发送世代，对本形态会保守判未确认（可接受，
    // §9.4 登记）。回显收到的世代字段本身会让客户端无从区分 stale 与其他
    // 封套档的旧问题不复存在——区分由 `sentGeneration` 承担。
    throw new RemoteError('async-tools/stale-generation',
      `${LOG_PREFIX} ask submission for ${method} rejected: this panel's generation is stale or missing`
      + ` (server ${String(service.generation)}, panel ${String(generation)});`
      + ' refresh the panel and re-read state — nothing was executed',
      { action: method, operationId, sessionId, generation: service.generation, sentGeneration: generation });
  }
  return { sessionId, operationId };
}

/**
 * receipts envelope 读取与校验（回执重查不走全局 state，设计 §4.3）。只读、
 * 同会话 reader 授权；不要求 generation（响应携当前代，客户端按代核对）。
 * operationIds 上限 32——重查是逐操作对账，不是枚举扫描。
 * @param {AskTakeoverService} service
 * @param {object} submission
 * @returns {{sessionId: string, operationIds: string[]}}
 */
function readReceiptsEnvelope(service, submission) {
  const bad = (detail) => new RemoteError('async-tools/bad-envelope',
    `${LOG_PREFIX} malformed submission for receipts: ${detail}`);
  if (submission === null || typeof submission !== 'object') throw bad('not an object');
  const { action, sessionId, operationIds } = submission;
  if (action !== 'receipts') throw bad('action must be receipts');
  if (typeof sessionId !== 'string' || sessionId === '') throw bad('sessionId must be a non-empty string');
  if (!Array.isArray(operationIds) || operationIds.length === 0 || operationIds.length > 32
    || !operationIds.every((id) => typeof id === 'string' && id !== '')) {
    throw bad('operationIds must be a non-empty array of at most 32 non-empty strings');
  }
  return { sessionId, operationIds };
}

/**
 * 操作登记的统一入口包装：conflict/expired/capacity → 可见拒绝（零副作用），
 * replay → 原回执/原拒绝直读（不执行）。返回 started/replay 给业务段分派。
 * 拒绝详情带**完整身份**（P2① 返修：不只 operationId——action/sessionId 逐项
 * 回显；conflict 另关联原操作身份，同会话操作者可对账自己的原操作）：封套四项
 * ＋动作目标（题级动作的批次/题号），与 answer-rejected 的回显同口径——客户端
 * 据此把直回执判为本次操作的可证拒绝并对题级动作逐项核对范围键（四轮收尾 ③）。
 * @param {AskTakeoverService} service
 * @param {{sessionId: string, operationId: string}} envelope
 * @param {string} method - 动作名。
 * @param {object} target - 动作目标（identity 判据之一）。
 * @param {string} [digest] - 载荷摘要（identity 判据之一）。
 * @returns {{kind:'replay', record:object}|{kind:'started', record:object}}
 */
function beginAskOperation(service, envelope, method, target, digest) {
  const started = service.registry.beginOperation({
    action: method,
    generation: service.generation,
    sessionId: envelope.sessionId,
    operationId: envelope.operationId,
    target,
    digest
  });
  if (started.kind === 'started' || started.kind === 'replay') return started;
  const { sessionId, operationId } = envelope;
  // 拒绝 details 回显本次发送的完整身份（四轮收尾 ③：客户端把直回执判为本次
  // 操作的可证拒绝的依据）：封套四项＋动作目标。目标键在前，身份四项不被覆盖。
  const identity = { ...target, operationId, sessionId, action: method, generation: service.generation };
  if (started.kind === 'conflict') {
    const prior = started.record;
    throw new RemoteError('async-tools/operation-conflict',
      `${LOG_PREFIX} operation ${operationId} for ${method} conflicts with a recorded operation of a different identity`,
      {
        ...identity,
        priorOperationId: prior.operationId,
        priorAction: prior.action,
        priorTarget: { ...prior.target },
        priorSubmittedAt: prior.submittedAt
      });
  }
  if (started.kind === 'expired') {
    throw new RemoteError('async-tools/operation-expired',
      `${LOG_PREFIX} operation ${operationId} for ${method} is outside its acceptance window; re-read state and retry with a new operationId`,
      identity);
  }
  throw new RemoteError('async-tools/operation-capacity',
    `${LOG_PREFIX} operation ledger for this session is at capacity; nothing was executed for ${method}`,
    identity);
}

/** 重放回执：accepted/undelivered → 原回执；rejected → 按原拒绝重建可见拒绝
 * （零读泄露：不泄露既有记录的其余内容）；inflight（实际不可达——写方法体同步
 * 落账，但守卫完整）→ 带 identity 的 inflight 回执，客户端按未确认处理。 */
function replayAskReceipt(record) {
  if (record.state === 'rejected') {
    const rejection = record.rejection ?? { code: 'async-tools/answer-rejected' };
    // details 与直回执同形回显完整身份（四轮收尾 ③）：重放到的拒绝同样可证。
    throw new RemoteError(rejection.code,
      `${LOG_PREFIX} replayed rejection for ${record.action} (${String(rejection.reasonKey ?? 'rejected')})`,
      { ...record.target, ...rejection, action: record.action, generation: record.generation,
        sessionId: record.sessionId, operationId: record.operationId });
  }
  if (record.state === 'inflight') {
    return {
      action: record.action,
      generation: record.generation,
      operationId: record.operationId,
      sessionId: record.sessionId,
      ...record.target,
      outcome: 'inflight'
    };
  }
  return record.receipt;
}

/**
 * 记录缺席的分诊回执（设计 §4.3 判序 ③；answer/ignore 共用）：可证「已清扫」→
 * 未送达；有证终局 → gone＋final（交轮询收敛，不冒充本次成功）；无记录而该会话
 * 终局登记从未被删 → **记录从未存在＝未送达**（需求 §4.2「批次或题记录缺席，
 * 同判未送达」）；无记录且发生过逐出 → 未知（不伪称未送达；换代提交在 envelope
 * 阶段已拒）。跨会话探账本＝查无（finalOutcomeOf 按会话键存），与整体缺席
 * 同形零泄露。
 */
function askMissingReceipt(registry, identity, sessionId, batchId, questionId) {
  const final = registry.finalOutcomeOf(sessionId, batchId, questionId);
  if (final?.status === 'swept') return { ...identity, outcome: 'gone', undelivered: true };
  if (final !== null) return { ...identity, outcome: 'gone', final: final.status };
  if (registry.canProveAbsent(sessionId)) {
    return { ...identity, outcome: 'gone', undelivered: true };
  }
  return { ...identity, outcome: 'gone' };
}

/**
 * typert remote 服务侧（设计 §4.3）。命名空间 `async-tools-ask`；四方法参数名即 wire 名
 * （`submission`），与客户端手写 descriptor 的 `wire:'submission'` 逐字一致（对账锚点）。
 * 方法体不触碰类私有成员（见上方 ASK_SESSION_READERS 块的网关 Proxy 接收者约束）。
 */
export class AskTakeoverService extends TypertRemoteService {
  /**
   * @param {object} ctx - 宿主行 Context（服务随 ctx 处置）。
   * @param {AskBatchRegistry} registry - 批次注册表（宿主行内存态）。
   */
  constructor(ctx, registry) {
    super(ctx, 'asyncToolsAsk', { namespace: 'async-tools-ask' });
    this.registry = registry;
    // 服务世代（设计 §4.3）：每实例自增。写方法回执逐份携带，客户端核对同一
    // 世代——服务重建后的旧回执世代失配，按「结果未确认」处理。
    serviceGenerationCounter += 1;
    this.generation = serviceGenerationCounter;
    markRemote(this, {
      state: {},
      answer: { resources: ASK_SESSION_READERS },
      ignore: { resources: ASK_SESSION_READERS },
      extend: { resources: ASK_SESSION_READERS },
      receipts: { resources: ASK_SESSION_READERS }
    });
  }

  /** 待答状态（客户端 1000 ms 轮询；021 无参全局读——全局面板契约）。generation
   * 与 capabilities 标记随值返回：客户端在 mutation 前据标记确认写接口可用
   * （能力矩阵），世代核对写方法回执；旧页签忽略未知字段照常轮询；空队列时
   * 标记恒在场（只读不降级）。 */
  async state() {
    const value = this.registry.stateItems();
    return { generation: this.generation, ...value };
  }

  /** 回执重查（设计 §4.3：不走全局 state）：载荷 `{action:'receipts', sessionId,
   * operationIds[]}`，同会话 reader 授权。返回 `{generation, receipts}`——逐
   * 操作 `{state, receipt?|rejection?}`；未记录/旧代/被逐出 → `unconfirmed`
   * （不猜）。保留探针前缀（`probe:`）永不入账，天然回 unconfirmed（能力识别：
   * G3 有回执键、G1 无本方法即回执重查不可用）。 */
  async receipts(submission) {
    const envelope = readReceiptsEnvelope(this, submission);
    const receipts = {};
    for (const operationId of envelope.operationIds) {
      receipts[operationId] = this.registry.receiptOf(
        operationId, envelope.sessionId, this.generation);
    }
    return {
      action: 'receipts',
      generation: this.generation,
      sessionId: envelope.sessionId,
      receipts
    };
  }

  /** 组级延长（需求 §4.3）：载荷 `{action:'extend', sessionId, operationId,
   * generation}`。首效固定目标（该会话当下在窗的批次集合）；同 ID 重放只读原
   * 回执（不二次加时）；无在窗批返回 `{extended: 0}`，也是成功动作。 */
  async extend(submission) {
    const envelope = readAskEnvelope(this, 'extend', submission);
    const started = beginAskOperation(this, envelope, 'extend', { scope: 'session' });
    if (started.kind === 'replay') return replayAskReceipt(started.record);
    const extended = this.registry.extend(envelope.sessionId);
    const receipt = {
      action: 'extend',
      generation: this.generation,
      operationId: envelope.operationId,
      sessionId: envelope.sessionId,
      extended
    };
    this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'accepted', receipt);
    return receipt;
  }

  /**
   * 作答（判序：envelope → 鉴权（网关 reader）→ 同会话账本/终局查重放 → 普通
   * 新操作查活批/题）：窗口内 → 进本批记录（可能齐答结清）；已超时 → 迟到注入。
   * `submission.selected` 是选项序号数组（number[]，指向接单冻结的题内选项下标，
   * RA-OPTION-IDENTITY）。合法在册提交仍须答案校验（需求 §4.2.4）：非法作答
   * 可见拒绝（reasonKey 供界面按 uiLang 翻译），拒绝也挂账本（重查可对账）。
   * 跨会话/批缺席同形（零读泄露）：「不进 validateAnswer」仅限这两类。
   * gone 两口径（需求 §4.4）：题已落定 → 普通 gone（可能带 final）；批次/题记
   * 录缺席 → 按 askMissingReceipt 分诊（未送达/终局/未知）。'failed'（迟到投递
   * 通道异常）不落终局——回执重查按未确认读，不假成功也不假未送达。
   */
  async answer(submission) {
    const envelope = readAskEnvelope(this, 'answer', submission);
    const { batchId, questionId, selected, custom } = submission ?? {};
    if (typeof batchId !== 'string' || batchId === ''
      || typeof questionId !== 'string' || questionId === '') {
      throw new RemoteError('async-tools/bad-envelope',
        `${LOG_PREFIX} malformed submission for answer: batchId and questionId must be non-empty strings`,
        { action: 'answer', operationId: envelope.operationId, sessionId: envelope.sessionId, generation: this.generation });
    }
    // 载荷摘要（设计 §4.3 操作账本）：selected 归一＋custom 原文——同 ID 不准
    // 替换选择或正文（同摘要重放＝原回执，异摘要＝conflict）。
    const digest = JSON.stringify({
      selected: normalizeSelection(selected),
      custom: typeof custom === 'string' ? custom : null
    });
    const started = beginAskOperation(this, envelope, 'answer', { batchId, questionId }, digest);
    if (started.kind === 'replay') return replayAskReceipt(started.record);
    const identity = {
      action: 'answer',
      generation: this.generation,
      operationId: envelope.operationId,
      sessionId: envelope.sessionId,
      batchId,
      questionId
    };
    const check = this.registry.validateAnswer({
      batchId, questionId, selected, custom, sessionId: envelope.sessionId
    });
    if (check !== 'ok' && check !== 'gone' && check !== 'missing') {
      const lang = this.registry.langForAnswerRejection();
      // details 回显完整操作身份（四轮收尾 ③：直回执按发送时身份判读可证拒绝）
      // ＋reasonKey（界面按 uiLang 翻译本包已知原因）。
      const error = new RemoteError('async-tools/answer-rejected',
        t(lang, 'ask.answerRejectedError', { reason: t(lang, check.reasonKey) }),
        { reasonKey: check.reasonKey, ...identity });
      this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'rejected', undefined,
        { code: error.code, reasonKey: check.reasonKey });
      throw error;
    }
    if (check === 'missing') {
      const receipt = askMissingReceipt(this.registry, identity, envelope.sessionId, batchId, questionId);
      this.registry.finishOperation(
        envelope.sessionId, envelope.operationId, receipt.undelivered === true ? 'undelivered' : 'accepted', receipt);
      return receipt;
    }
    const inWindow = this.registry.submitAnswer({
      batchId, questionId, selected, custom, sessionId: envelope.sessionId
    });
    if (inWindow === 'delivered') {
      const receipt = { ...identity, outcome: 'delivered' };
      this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'accepted', receipt);
      return receipt;
    }
    const late = this.registry.submitLate({
      batchId, questionId, kind: 'answer', selected, custom, sessionId: envelope.sessionId
    });
    if (late === 'failed') return { ...identity, outcome: 'failed' };
    const receipt = late === 'gone'
      ? askMissingReceipt(this.registry, identity, envelope.sessionId, batchId, questionId)
      : { ...identity, outcome: late };
    this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'accepted', receipt);
    return receipt;
  }

  /**
   * 忽略（判序与缺席分诊与 answer 同口径，题级；需求 §4.4）：窗口内 →
   * windowSkip；已超时 → 迟到注入「选择不答」；缺席按 askMissingReceipt
   * （未送达/终局/未知，与作答同形——跨会话与整体缺席零泄露）。
   */
  async ignore(submission) {
    const envelope = readAskEnvelope(this, 'ignore', submission);
    const { batchId, questionId } = submission ?? {};
    if (typeof batchId !== 'string' || batchId === ''
      || typeof questionId !== 'string' || questionId === '') {
      throw new RemoteError('async-tools/bad-envelope',
        `${LOG_PREFIX} malformed submission for ignore: batchId and questionId must be non-empty strings`,
        { action: 'ignore', operationId: envelope.operationId, sessionId: envelope.sessionId, generation: this.generation });
    }
    const started = beginAskOperation(this, envelope, 'ignore', { batchId, questionId });
    if (started.kind === 'replay') return replayAskReceipt(started.record);
    const identity = {
      action: 'ignore',
      generation: this.generation,
      operationId: envelope.operationId,
      sessionId: envelope.sessionId,
      batchId,
      questionId
    };
    if (!this.registry.hasQuestion(batchId, questionId, envelope.sessionId)) {
      const receipt = askMissingReceipt(this.registry, identity, envelope.sessionId, batchId, questionId);
      this.registry.finishOperation(
        envelope.sessionId, envelope.operationId, receipt.undelivered === true ? 'undelivered' : 'accepted', receipt);
      return receipt;
    }
    const inWindow = this.registry.submitIgnore({ batchId, questionId, sessionId: envelope.sessionId });
    if (inWindow === 'delivered') {
      const receipt = { ...identity, outcome: 'delivered' };
      this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'accepted', receipt);
      return receipt;
    }
    const late = this.registry.submitLate({ batchId, questionId, kind: 'ignore', sessionId: envelope.sessionId });
    if (late === 'failed') return { ...identity, outcome: 'failed' };
    const receipt = late === 'gone'
      ? askMissingReceipt(this.registry, identity, envelope.sessionId, batchId, questionId)
      : { ...identity, outcome: late };
    this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'accepted', receipt);
    return receipt;
  }
}

/**
 * 手工挂 Remote 方法标记（plain JS 无 ES 装饰器语法，伪 context 路径）。
 * `mark` 写原型级版本化 descriptor：同名同形幂等早退，多实例安全。带
 * `resources` 选项的方法经模块级共享的 `ASK_REMOTE_DECORATOR`（`Remote({resources})`
 * 装饰器工厂）挂**会话资源 reader**（设计 §4.3）：网关在派发前授权
 * `submission.sessionId` 命名的会话——写入口与回执重查先过宿主网关的实际资源
 * 授权，服务端不消费无授权的裸 sessionId。同一装饰器服务多个方法（marker 按
 * 伪 context 的方法名分别落位），reader 记录的身份跨实例稳定（幂等去重前提）。
 * @param {object} instance - 服务实例。
 * @param {Record<string, {resources?: object}>} methods - 方法名 → 装饰器选项。
 */
function markRemote(instance, methods) {
  for (const [name, options] of Object.entries(methods)) {
    const apply = options?.resources === undefined
      ? (method, context) => Remote(method, context)
      : ASK_REMOTE_DECORATOR;
    apply(function () {}, {
      name,
      private: false,
      static: false,
      addInitializer(fn) {
        fn.call(instance);
      }
    });
  }
}
