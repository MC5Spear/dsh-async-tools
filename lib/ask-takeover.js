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
 *    到期结算只含真实作答（需求 §4.1：未答题不出答案项，整批未答＝空
 *    answers；状态事实走结算系统通知）；signal 中止按 ASK_ABORTED 形状拒绝
 *    （`ASK_ABORTED` 不被退回的答案集盖过）。到期回调走**统一入口**：先比 `now` 与 `expiresAt`，未到真实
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
 * **证据分工（DOC-C01／M07）。** 操作回执与题目列表回答不同问题，不能互相替代：
 * - `receipts` 证明某次提交在服务端操作账本上的处理结果：accepted／rejected／
 *   failed（迟到投递被拒收）／undelivered（可证未送达）／inflight（未落定）／
 *   absent（读时未入账——受理窗届满前仍按未确认）／unconfirmed（无法判定）；
 * - `state` 证明当前仍在等待的题与过期批的可补答窗口；题不在列表只说明它此刻
 *   不可操作，不说明原提交是否执行；
 * - 终局登记与结算通知补充题目去向：answered／ignored／timeout／late-delivered
 *   ／swept。timeout 是等待窗口结束，不是用户作答或授权；ignored 才是用户在
 *   窗口内选择不答。
 * 处理顺序：直回执优先；回执丢失或不可读 → 按 operationId 重查；仍未知 → 保持
 * 未确认并只读核对，不重投；只有回执证明确实未生效且题目仍可操作用，或题目仍
 * 在列表中可安全重试，才恢复操作按钮。已入箱、已接受的答案不重复送入。
 *
 * `AskTakeoverService`（设计 §4.3）：typert remote 命名空间 `async-tools-ask` 的五方法
 * （state/answer/ignore/extend/receipts；写方法与 receipts 使用官方 Session lookup，
 * 设计 §4.3 授权分层）。`@Remote` 是 ES 方法装饰器、plain JS 不可用语法，用导出的
 * `Remote` 函数 + 伪装饰器 context 手工挂标记（`addMarkerInitializer` → 官方
 * `mark()` 路径，原型级、幂等、多实例安全；只用公开 API）。
 *
 * 生命周期：由 `lib/host.js` 的运行时 inject 子作用域持有；卸载时 `disposeAll` 对每个
 * 未结批 `next()` 交还原生链（设计 §4.1 可逆卸载）。
 *
 * @module dsh-async-tools/lib/ask-takeover
 */
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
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
import { ASK_SESSION_PROTOCOL, ASK_STATUS_SOURCE } from './ask-constants.mjs';

/** 跨侧共享常量的再导出：宿主无关定义在 `./ask-constants.mjs`，裸 node 运行的
 * 探针只 import 那一侧，不拉宿主包；本模块的调用方从这里取同一常量。 */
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
 * 未送达）。保留期 24 小时（由独立生命周期按登记时刻清扫）、每会话至多 256 条
 * （FIFO 淘汰最旧）；记录在内存——重启/卸载后按未知处理，不伪失败。
 */
const FINAL_OUTCOME_TTL_MS = 24 * 60 * 60 * 1000;
const FINAL_OUTCOME_MAX_PER_SESSION = 256;

/** 加时操作去重登记（设计 §4.2/§4.3）由统一操作账本承担（见下），不单列。 */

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
/** 逐出标记集上限：标记本身有界——超限淘汰最旧标记后，被遗忘会话的
 * 「无记录＝从未入账」不再可证，缺席档全局降为 unconfirmed（保守）。 */
const OPERATION_EVICTION_MARKS_LIMIT = 256;
/** 操作 ID 的受理窗（设计 §4.3「操作 ID 带创建时刻」）：首次提交距 ID 携带的
 * 创建时刻超过 5 分钟不再受理——重连只读回执，无回执不得自动执行。 */
const OPERATION_ACCEPT_WINDOW_MS = 5 * 60 * 1000;
/** 加时批次身份快照的载荷上限（ASK-EXTEND-TARGET-TIME-021）：客户端按面板可见
 * 条目生成，正常远小于该值；超限按 bad-envelope 拒绝本次请求（零执行）。 */
const EXTEND_TARGET_BATCH_LIMIT = 4096;
/** 客户端随加时请求带上的加时时长上下界（ASK-EXTEND-TARGET-TIME-021）：与设置表
 * `askExtendMs` 的 FIELD_MIN／ASK_EXTEND_LIMIT 同值——服务端到期分段以单段上限
 * 为界，超出即越界。 */
const ASK_EXTEND_MIN_MS = 1;
const ASK_EXTEND_MAX_MS = 2147483647;
/** 加时点击时刻与服务端钟的未来偏差容忍（ASK-EXTEND-TARGET-TIME-021）：同机同钟，
 * 正常远小于该值；超前超过即拒绝——否则「未来时刻」会把点击后接单的批冒作点击前
 * 已在等待。过去方向沿用操作受理窗（5 分钟）：过旧点击不补加时。 */
const ASK_CLICKED_AT_FUTURE_SKEW_MS = 60 * 1000;
/**
 * 解析操作 ID 携带的创建时刻（设计 §4.3「操作 ID 带创建时刻」）。约定格式：
 * `op.<代标签>.<epochMs 的 base36>.<随机>`。不可解析（段数/前缀/数值不成立）
 * 返回 null——调用方按 expired 拒绝，不猜时刻。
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

/** 操作账本的会话级键：`sessionId\0operationId`——错会话同 ID
 * 不命中既有记录（跨会话探询＝查无，与真缺席同形零泄露）。 */
function opKeyOf(sessionId, operationId) {
  return `${String(sessionId ?? '')}\u0000${String(operationId ?? '')}`;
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

const ASK_SERVICE = 'asyncToolsAsk';
const ASK_NAMESPACE = 'async-tools-ask';

/** 从运行入口取得官方服务类型，不依赖插件解析出的同名服务或文件指纹。 */
export async function loadAskHostAuthority(entry = process.mainModule?.filename ?? process.argv[1]) {
  if (!/^0\.2\.1-rc\.[2-5]$/.test(askHostVersionFromEntry(entry) ?? '')) return null;
  try {
    const resolve = createRequire(realpathSync(entry)).resolve;
    const [gateway, access] = await Promise.all([
      import(pathToFileURL(resolve('@deepseek-ai/dsh-api-gateway')).href),
      import(pathToFileURL(resolve('@deepseek-ai/dsh-api-remote-access')).href)
    ]);
    return { Gateway: gateway.TypertGatewayService, Access: access.RemoteAccessService };
  } catch {
    return null;
  }
}

/** 只检查当前桥接能力，不替任何主体预先判授权。 */
export function askHostCapability(ctx, authority) {
  try {
    if (typeof authority?.Gateway !== 'function' || typeof authority?.Access !== 'function') return false;
    const gateway = ctx.get('typertGateway');
    const access = ctx.get('remoteAccess');
    const lookup = ctx.get('typert')?.lookups.get('session');
    return gateway instanceof authority.Gateway && typeof gateway.invoke === 'function'
      && access instanceof authority.Access && typeof access.decide === 'function' && typeof access.allows === 'function'
      && lookup?.parameter === 'session' && lookup.wire === 'sessionId' && lookup.resource === 'session'
      && lookup.hostTypeSymbol === '@deepseek-ai/dsh-session#Session'
      && lookup.wireTypeSymbol === '@deepseek-ai/dsh-session/types#SessionId'
      && typeof lookup.resolve === 'function';
  } catch {
    return false;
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
 * 把原生链的结果接回原调用（交还与卸载共用）：
 * `next()` 的返回值可以是 Promise，其**异步拒绝**不进调用处的同步 catch——直接
 * `resolve(promise)` 会把原生链的错误原样泄给调用方，且不留缺口记录。处置：
 * - 正常落定（普通值或 Promise 兑现）→ 原样 resolve；
 * - 原生链自身的取消（见 {@link isNativeAskAbort}）→ 原样 reject（原生取消
 *   语义，不是交还失败）；
 * - 其余拒绝（含 thenable 探测失败）→ 审计一行、按取消形状拒绝（模型侧仍是
 *   ASK_ABORTED 语义），并调 `onFailed` 让调用方登记（relinquish 登记
 *   `relinquish-undelivered` 缺口；disposeAll 内存态随 fiber 消失，无账可记）。
 *
 * thenable 探测经 `Promise.resolve(handed)` 的 assimilation 完成：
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
 *   正常路径不受影响。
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
 * 规则；indexes 应已规范化——函数不去重，保持「存储归一、表达投影」分工）。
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
   *   读数经实例级单调化（见构造器内说明）——注入的假钟回拨同样被夹住，
   *   不重开已关闭的受理窗。
   * @param {Function} [deps.createUserMessage] - 通知消息构造器（默认宿主
   *   `createUserMessage`）。可注入用于构造抛错的回滚路径测试；构造失败与
   *   投递失败同属「没有送达」，不留下已标 decided 的题。
   */
  constructor(deps) {
    this.timer = deps.timer;
    this.readSnapshot = deps.readSnapshot;
    this.createUserMessage = typeof deps.createUserMessage === 'function'
      ? deps.createUserMessage : createUserMessage;
    this.emitEvent = typeof deps.emit === 'function' ? deps.emit : () => {};
    // 判窗用不可回退的钟。原始钟（Date.now 或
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
    /** 操作账本曾发生逐出的会话集合：任一会话的操作记录一旦被
     * 容量逐出删除，「该操作从未入账」不再可证——该会话的无记录回执保持
     * `unconfirmed`（不伪称缺席）。从未逐出的会话，无记录＝请求从未抵达
     * 账本，回执重查可明确回 `absent`（客户端按题级动作与 plain-gone 同处置
     * 移入历史集；extend 按受理窗分档，见 receiptOf）。集合有界
     * （OPERATION_EVICTION_MARKS_LIMIT）：超限淘汰最旧标记并置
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
    this.sessionScopes = new Map();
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
  take(request, agent, next, session = agent.session) {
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
    if (session?.id === agent.id) {
      const previous = this.sessionScopes.get(session.id);
      if (previous !== undefined && previous.session !== session) this.detachSession(previous.session);
      if (!this.sessionScopes.has(session.id)) {
        this.sessionScopes.set(session.id, { session, sessionGeneration: randomUUID() });
      }
    }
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

  /** 仅清除被退役对象这一代；同 ID 的新对象不继承题目或账本。 */
  detachSession(session) {
    const sessionId = session?.id;
    if (this.sessionScopes.get(sessionId)?.session !== session || session === undefined) return;
    this.sessionScopes.delete(sessionId);
    for (const [key, batch] of this.batches) {
      if (batch.sessionId !== sessionId) continue;
      this.#teardown(batch);
      this.batches.delete(key);
      if (!this.#isSettled(batch)) {
        batch.settled = true;
        batch.reject(askAbortedError());
      }
    }
    for (const [key, record] of this.finalOutcomes) {
      if (record.sessionId === sessionId) this.finalOutcomes.delete(key);
    }
    for (const id of this.operationsBySession.get(sessionId) ?? []) this.operations.delete(opKeyOf(sessionId, id));
    this.operationsBySession.delete(sessionId);
    this.finalOutcomeEvictions.delete(sessionId);
    this.operationEvictions.delete(sessionId);
    this.lateLedger = this.lateLedger.filter((row) => row.agentId !== sessionId);
    this.statusPending = this.statusPending.filter((row) => row.agentId !== sessionId);
    this.statusGaps = this.statusGaps.filter((row) => row.sessionId !== sessionId);
    this.lost = this.lost.filter((row) => row.sessionId !== sessionId);
    this.sweeps.delete(sessionId);
  }

  /** 维护与 RPC 独立；过期查询仍以各记录的确切期限为准。 */
  sweepLifecycle() {
    const now = this.now();
    this.#expireStatusPending();
    this.#sweepFinalOutcomes(now);
    for (const [key, record] of this.operations) {
      if (now - record.submittedAt <= OPERATION_FINAL_TTL_MS) continue;
      this.operations.delete(key);
      this.operationsBySession.get(record.sessionId)?.delete(record.operationId);
      this.#noteOperationEviction(record.sessionId);
    }
  }

  #noteOperationEviction(sessionId) {
    this.operationEvictions.add(sessionId);
    if (this.operationEvictions.size > OPERATION_EVICTION_MARKS_LIMIT) {
      this.operationEvictions.clear();
      this.operationEvictionsDropped = true;
    }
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

  /** 中止路径：ASK_ABORTED 形状拒绝 + 出列（`ASK_ABORTED` 不得被退回的答案集盖过——需求 §4.1）。 */
  finishAbort(batch) {
    this.#teardown(batch);
    batch.settled = true;
    this.batches.delete(batch.batchId);
    batch.reject(askAbortedError());
  }

  /**
   * 超时路径：open 题按未答放行（不代答，只出空答案集与状态通知），
   * answered/ignored 保留用户形状；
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

  /** 按各题当前状态生成 answers（需求 §4.1）：
   * **只有真实作答（answered）出答案项**（保留 selected 表达与 custom 原文）；
   * ignored/timeout 一律**不出答案项**——整批未答 ⇒ 空 answers（显式空结果，
   * 不是失败），部分作答 ⇒ 只含真实答案项。状态事实全部由结算系统通知
   * （#deliverStatusNotice）承载，不写用户 custom（`ask.timeoutCustom`／
   * `ask.windowSkip` 两个词典键只为读取历史记录保留）。 */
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
   * 任一通道同步抛错 → 按刚投出的消息身份核对收件箱（ASK-LATE-DELIVERY-
   * RECEIPT-01，三档见 `#deliverLateNotice`）：消息已在收件箱＝宿主接收后
   * 报错，按已接受处置（不回滚、不重投）；缺席＝拒收，不制造到达事实（不发
   * 唤醒事件、不写待领账本、不武装观察），本题状态回滚为 open
   * （ASK-LATE-FAILED-RETRY：未送达的题保持可再投，重试＝重新投递；批内仍有
   * open 题则批次留驻），审计 + 返回 'failed'（设计 §4.3；RPC 层把 failed 落
   * 账本终局——直回执丢失时回执重查能读到已知失败，而不是永远未确认）；
   * 等待中的 `async_wait_*` 不被迟到分支打断，按原预算继续；inject 路径投递
   * 接受后登记待领账本并武装 `whenIdle` 空闲观察做末步竞态补醒
   * （`#armSweep`）。
   *
   * kind ≠ `'user'`：插话判定对它不命中——迟到作答不是用户插话（需求 §2.1.2）；
   * `async_wait_*` 对它有专属唤醒分支（需求 §4.4）。
   * @returns {'late'|'gone'|'failed'|'unconfirmed'}
   */
  submitLate({ batchId, questionId, kind, selected, custom, sessionId }) {
    const batch = this.#batchOf(batchId, sessionId);
    if (batch === undefined || batch.phase !== 'expired') return 'gone';
    const entry = batch.questions.get(questionId);
    if (entry === undefined || entry.state !== 'open') return 'gone';
    entry.state = kind === 'ignore' ? 'ignored' : 'answered';
    const delivered = this.#deliverLateNotice(batch, questionId, entry, kind, selected, custom);
    if (delivered === 'refused') {
      // 可证未交给宿主（构造失败、通道不可用）：回滚本题状态，题目保持 open
      // （回轮询列表、可再投）。ASK-LATE-FAILED-RETRY：不回滚会把「从未投出」
      // 伪装成「已有答案」的 gone。
      entry.state = 'open';
      this.#dropIfEmpty(batch);
      return 'failed';
    }
    if (delivered === 'unknown') {
      // 调用已发生但无法证明是否已接受（收件箱不可读、按身份缺席或已被领取）。
      // 不回滚：题目若回 open 会给用户「可安全重试」的假出口，而宿主可能已收
      // 下甚至已领取——重试会重复通知。题目保持已决、不再出现在待答列表；RPC
      // 落 unconfirmed 终局；客户端把该终局结清在途记录并解除防重复抑制，
      // 只留可关闭的未确认结果行，不另给可能重复的重试入口。
      audit(`late ${kind} delivery for batch ${batchId} could not be confirmed; question ${questionId} kept decided (no retry)`);
      return 'unconfirmed';
    }
    return 'late';
  }

  /**
   * 迟到作答通知的构造与投递（submitLate 与撤权交还的补投共用）：
   * 通知形构造（题面/选项/答案行，语言活读）、按状态选通道（followup/inject）、
   * 投递接受后登记待领账本＋武装空闲观察＋广播 LATE_ANSWER_EVENT＋记
   * `late-delivered` 终局。**不触碰 entry.state**——标记与回滚由调用方按各自
   * 语义处置（submitLate：先标 decided，refused 回滚 open、unknown 保持已决；
   * 撤权补投：条目本就已落定、未确认投递不进 lost 名单）。投递抛错不直接判
   * 失败：先按消息身份核对收件箱（见投递 catch 的三档）。收件箱不可读、按身份
   * 缺席（可能已被领取）都只能判「无法确认」，不能当拒收放行重试。消息构造
   * 失败与通道不可用发生在交给宿主之前，可证未送达。
   * @param {object} batch - 批次记录（expired 或撤权中的批）。
   * @param {string} questionId - 题号。
   * @param {object} entry - 题记录（含冻结题面）。
   * @param {'answer'|'ignore'} kind - 通知族。
   * @param {number[]} [selected] - 已选序号（answer 族）。
   * @param {string} [custom] - 自定义正文（answer 族）。
   * @returns {'landed'|'refused'|'unknown'} landed＝宿主已接受；refused＝
   *   可证没有交给宿主（构造失败、通道不可用，安全重试）；unknown＝调用抛错后
   *   无法证明是否已接受（收件箱不可读、按身份缺席或已被领取——不得当拒收）。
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
    let needsLedger = false;
    let message;
    try {
      message = this.createUserMessage({
        content: [{ type: 'text', text }],
        // 通知形：自声明 kind + form/summary 配对，与子代理结算通知
        // 同形；kind 与 lib/interrupts.js 的判定字面同源（导入而非复写）。
        // questionId 与 batchId 进 source：待领账本按「批次＋题号」对账
        // （#pendingLedger——同摘要的不同批次要能逐条区分），questionId 同时
        // 供唤醒 note 报题号；summary 只进模型可见文案，不参与身份判定。
        source: { kind: LATE_ANSWER_SOURCE, form: 'notice', summary, questionId, batchId }
      });
    } catch (error) {
      // 构造失败发生在任何投递之前：没有交给宿主，可证未送达，调用方回滚并
      // 给出 failed 回执（不能停在「已答但没送达」）。
      audit(`late ${kind} notice creation failed for batch ${batchId}: ${String(error?.message ?? error)}`);
      return 'refused';
    }
    // 通道先取值、再在 try 之外核对可调用性：取值抛错或不是函数都发生在交给
    // 宿主**之前**——这是唯一可证的拒收面；一旦调用发生，抛错后的缺席/不可读
    // 都不能区分「没入箱」与「入箱后已被领取」。
    let deliver;
    try {
      deliver = viaFollowup ? agent?.followup : agent?.inject;
    } catch (error) {
      audit(`late ${kind} notice not sent for batch ${batchId}: delivery channel unavailable (${String(error?.message ?? error)})`);
      return 'refused';
    }
    if (typeof deliver !== 'function') {
      audit(`late ${kind} notice not sent for batch ${batchId}: agent cannot receive (${viaFollowup ? 'followup' : 'inject'} unavailable)`);
      return 'refused';
    }
    try {
      // 投递次序先于唤醒判定（设计 §4.4）：通知先交给宿主通道（followup 或
      // inject，按上面的状态规则选）。正常返回＝宿主已接受；抛错不能直接判
      // 拒收——宿主 rc.2–rc.5 的 send() 先入箱再唤醒，抛错常发生在入箱之后，
      // 直接按失败回滚会丢掉已经送达的答案（ASK-LATE-DELIVERY-RECEIPT-01）。
      // 是否送达只由下面 catch 的身份核对回答；核对不出「已在箱」就只能按
      // 无法确认处置，不重试。
      deliver.call(agent, message);
    } catch (error) {
      // 投递抛错的判读（ASK-LATE-DELIVERY-RECEIPT-01）：宿主 rc.2–rc.5 的
      // `send()` 先 `inbox.splice`（持久入箱并发出 inserted 事件），再
      // `wakeDriver`（setPhase 的 agent/status 监听器或 withInitiator 可能抛
      // 错）。抛错不等于没收下——按刚构造的消息身份核对收件箱：
      // - **已在箱**（同 id 消息仍在 next-step／next-turn）：宿主已接受，本
      //   通知与正常接受同一处置（不回滚题目、登记待领、发事件、记终局），
      //   重试只会重复送入同一答案；
      // - **无法确认**（收件箱不可读，或可读但同 id 缺席）：入箱发生在抛错
      //   之前还是之后无从证明；领取会把消息移出列表，缺席同样可能是「已
      //   接受并已被领取」。不得按拒收回滚——重试可能重复送入。
      const landed = this.#noticeLanded(agent, message);
      audit(`late ${kind} ${viaFollowup ? 'followup' : 'inject'} threw for batch ${batchId} (${landed ? 'accepted by host before the error' : 'delivery state unknown'})`);
      if (landed !== true) return 'unknown';
      // 接收后报错：followup 通道的唤醒可能没有开起来（wakeDriver 抛错在入箱
      // 之后），消息滞留 next-turn——与 inject 件同款登记待领并武装观察，空闲
      // 后补醒恰一条（补醒前按消息身份确仍待领取）。
      needsLedger = true;
    }
    // 投递已被宿主接受，到达事实自此成立：先登记（待领账本 + 空闲观察，仅
    // inject 件与接收后报错的 followup 件需要——正常 followup 自开回合即领取，
    // 无滞留可观察），后发唤醒事件——事件的等待方读宿主收件箱，登记先于广播
    // 保持事实与信号同序。
    if (!viaFollowup || needsLedger) {
      this.lateLedger.push({
        agentId: batch.sessionId,
        agent,
        batchId,
        questionId,
        question: face.question,
        // 待领条目转 lost 时保留动作（#recordLost 与 state().lost 按此分句）。
        action: kind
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
    return 'landed';
  }

  /** 终局登记的复合键（会话＋批次＋题号；会话缺席按空串——记录仍在，跨会话不顶替）。 */
  #finalKey(sessionId, batchId, questionId) {
    return `${String(sessionId ?? '')}\u0000${String(batchId)}\u0000${String(questionId)}`;
  }

  /** 终局登记的生命周期清扫（24 小时）。删除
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
    const record = this.finalOutcomes.get(this.#finalKey(sessionId, batchId, questionId));
    if (record === undefined) return null;
    if (this.now() - record.at > FINAL_OUTCOME_TTL_MS) {
      this.finalOutcomeEvictions.add(sessionId);
      return null;
    }
    return { status: record.status };
  }

  /**
   * 操作登记入口（ASK-SUBMISSION-SCOPE-01，设计 §4.3 操作账本）：
   * 账本按**会话级键**（`sessionId\0operationId`）——错会话携同 ID 不命中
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
    if (existing !== undefined && now - existing.submittedAt <= OPERATION_FINAL_TTL_MS) {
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
    // 读数经实例级单调化——原始钟回拨不重开已届满的窗：迟到的原写在回拨后
    // 到达仍 expired，替代操作不与之叠加。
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
          // 逐出即「无记录＝从未入账」的可证性终点——该会话此后的无记录回执
          // 保持 unconfirmed（receiptOf 按 operationEvictions 分档）。标记集有界
          // ——超限淘汰最旧并整体降档（见字段说明）。只记「曾逐出」、不登记
          // 首次逐出时刻：被逐出的**已执行**操作同样满足「创建早于逐出且已过
          // 受理窗」，按该时刻推断缺席会把已生效操作判成可证缺席（accepted
          // extend 被逐出后重查误回 acceptanceClosed，客户端解锁放出第二笔
          // 加时）；无逐操作证据时缺席一律 unconfirmed，不引入无界的逐出时刻表。
          this.#noteOperationEviction(sessionId);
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
   * 回执重查原样复现）。inflight 保持（响应丢失 → 未确认）。按会话级键定位：
   * 跨会话同 ID 的在册操作不受他会被落账。 */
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
   * 原终局回执；**无记录分三档**，全部以服务端时刻为准（客户端本地时钟不
   * 参与判窗），服务端时刻取实例级**单调读数**——钟回拨不把已届满的窗改回
   * acceptanceOpen，迟到原写不因此重新可入账。该会话的操作账本从未
   * 逐出时：受理窗内（服务端时刻距创建时刻不超窗且不超前超窗）＝「读时未入
   * 账」（原写请求可能仍在途——网关受理有异步步骤，重查可先于原写到达），回
   * `{state:'absent', acceptanceOpen:true}`；受理窗届满（服务端时刻距创建时刻
   * 超窗）＝同 ID 首次提交不再被受理、原写再不能入账，回
   * `{state:'absent', acceptanceClosed:true}`；创建时刻超前服务端时刻超窗
   * （future——ID 不可信，时钟追上后同 ID 仍可能首次入账），回
   * `{state:'absent', future:true}`（客户端按 unconfirmed 处置）。发生过逐出
   * （或逐出标记集曾超限降档）→ 一律 `unconfirmed`：被逐出的已执行操作同样
   * 满足「创建早于逐出且过窗」，缺逐操作证据时缺席不可证——该会话的缺席＝
   * 永久未知，用户出路＝既有未确认显示行指明原会话对账。跨会话探询＝与真
   * 缺席同形（同档 `absent`），零读泄露；世代失配（记录属旧服务代）→
   * `unconfirmed`。
   * @param {string} operationId
   * @param {string} sessionId
   * @param {number} serviceGeneration - 当前服务世代（失配按未确认读）。
   * @returns {{state:string, acceptanceOpen?:boolean, acceptanceClosed?:boolean,
   *   future?:boolean, receipt?:object,
   *   rejection?:{code:string, reasonKey?:string}}}
   */
  receiptOf(operationId, sessionId, serviceGeneration) {
    const record = this.operations.get(opKeyOf(sessionId, operationId));
    if (record !== undefined && this.now() - record.submittedAt > OPERATION_FINAL_TTL_MS) {
      return { state: 'unconfirmed' };
    }
    if (record === undefined || record.sessionId !== sessionId) {
      const now = this.now();
      const createdAt = operationCreatedAt(operationId);
      // 「创建时刻早于首次逐出时刻且受理窗已届满」不能证明缺席——被逐出的
      // **已执行**操作（如 accepted 后被容量逐出、直回执丢失的加时）同样满足
      // 这两个条件，按 acceptanceClosed 回执会让客户端解锁并放出第二笔同会话
      // 加时。所以不登记首次逐出时刻：有逐出可能（该会话 operationEvictions
      // 非空，或标记集曾超限降档）且缺逐操作证据时，缺席一律 `unconfirmed`
      // （可能已执行、回执不可核——永不解锁，用户出路＝既有未确认显示行指明
      // 原会话对账，§4.3 如实登记）。
      if (this.operationEvictionsDropped || this.operationEvictions.has(sessionId)) {
        return { state: 'unconfirmed' };
      }
      // 无记录分三档，全部以服务端时刻为准（客户端本地时钟不参与）；该时刻
      // 为实例级单调读数——钟回拨不把已届满的窗改回 acceptanceOpen
      // （acceptanceClosed 已回后回拨，迟到原写经 beginOperation 同样仍
      // expired，两笔不叠加）。创建时刻不可解析（含异形 ID）——首次提交会被
      // expired 拒绝，受理窗对它恒已届满，按 acceptanceClosed。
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
      // 拒绝档**回显完整身份**（action/operationId/sessionId/generation）——
      // 客户端逐项核对后才能把该拒绝落为本操作的终局；只回 {code,reasonKey}
      // 时客户端无从核身份。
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
   * 结算系统通知载体（需求 §4.1）：等待结束时（全批未答或含未答题）**必发**
   * ——与工具结算同步（先调用发送接口，再 resolve；模型侧首个实际请求是否含
   * 通知需真机验证）。未答（timeout）与不答（skip）题不出答案项（#answersOf），
   * 状态事实由本通知承载：按批聚合一条＝聚合头句（**待批新句**：`ask.statusHeader`
   * 未入词典，头句行省略；两句定性句暂用 022 线已核准原文，需求原话批准后
   * 一并启用，见 lib/text.js 待批位与设计 §9.4）＋逐题「定性句＋题号＋题干」。
   * source 标系统定性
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
   * 一级开放缺口报需求方（需求 §4.1）。
   */
  #deliverStatusNotice(batch, undecided) {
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
        // 待领对账按「批次＋题号」复合键（与迟到作答同口径）——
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
     * 恒 undefined（队列不可对账）。没有 false 档——「可证未插入」在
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
      // 「投递没抛错」豁免观察（状态通知与补醒不重叠：一条补醒覆盖全部滞留，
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

  /** 按消息身份（kind＝ASK_STATUS_SOURCE＋batchId）对账收件箱，结果是**两态**：
   * true=仍在（未领取）；undefined=**未知**——可读列表缺席（append先持久、
   * 领取可移除——缺席不能证明从未插入）或不可读（inbox 缺席/非对象、两列表
   * 不可读、getter 抛错）同归未知，不据此重投。不设 false（可证不在）档：
   * rc.5 inbox.mutate 先持久 append 再 emit（dsh-agent-loop :203-207），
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

  /** 「已接受且未领取」status 登记的对账读取：返回**仍待领且尚未补醒过**的
   * 记录驱动本次补醒；对账两态（在场=true / 未知=undefined——缺席不能证明已
   * 领取，rc.5 append 先持久、移除路径不止领取），未知记录保留（不误剪）但不
   * 驱动补醒；超 `OPERATION_FINAL_TTL_MS` 仍未领取的按未确认缺口登记后剪除
   * （**结构化终止不依赖 whenIdle**——#expireStatusPending 的懒清扫在 state()
   * 读取与每次投递时同样执行，无后续任务/无 whenIdle 的形态也能到期出册）。 */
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

  /** 待领登记超期后转为送达未知，由生命周期回调清扫。 */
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

  /** 开放缺口登记的结构化入口，按**复合键**入册：同一批可同时有不同类别的
   * 缺口（如「状态送达未知 unconfirmed」与「撤权未送达 relinquish-undelivered」）
   * ——按（batchId, kind）复合键各自入册、**互不覆盖**（只按 batchId 单键
   * 「最后形态胜」会把先登的类别抹去）；同键重复登记按最后形态原位更新。
   * 上限 20 条（超限丢最旧）。 */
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

  /** 观察失败降级：`watch:'armed'` 的观察半途失败（whenIdle 抛错/账本读取
   * 抛错）时，本 agent 的 status 待领登记**不假装观察在途**——watch 就地降级
   * 为 `'failed'`（state() 的 statusPending 面可见「已接受但观察失败＝送达状态
   * 未知」），TTL 仍是最终终止；不重投正文。 */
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
   * watch 降级为 failed（不假装观察在途）**。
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
        // 账本读取抛错＝观察续段半途失败——armed 登记同款降级 failed。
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
        // 一次性终止：status 待领记录补醒恰一次——已补醒即出册（通知本体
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
        // status 待领的补醒失败 → 结构化缺口（可见，不静默）——通知本体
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
   * 投递抛错后按消息身份核对收件箱（ASK-LATE-DELIVERY-RECEIPT-01）：宿主
   * `send()` 先持久入箱再唤醒驱动，驱动侧抛错时消息已在收件箱。按刚构造的
   * 消息 `id` 在 next-step／next-turn 两个待处理列表里定位——在场即「宿主已
   * 接受后报错」。**false 只表示「未在列表中找到」，不表示拒收**：收件箱不可
   * 读、同 id 缺席（可能已被领取）都在内；调用方据此按无法确认处置，不得回滚
   * 重试。
   * @param {object} agent - 目标 agent。
   * @param {object} message - 本次投递的消息（按 `id` 定位）。
   * @returns {boolean} 同 id 消息是否仍在收件箱；false＝不能证明已接受。
   */
  #noticeLanded(agent, message) {
    const id = message?.id;
    if (typeof id !== 'string') return false;
    try {
      const inbox = agent?.inbox;
      for (const list of [inbox?.nextStep, inbox?.nextTurn]) {
        if (!Array.isArray(list)) continue;
        if (list.some((pending) => pending?.id === id)) return true;
      }
    } catch {
      // 收件箱不可读＝无法核对（调用方按无法确认处置）。
    }
    return false;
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
   * 组级延长（需求 §4.3）：作用于该会话**点击时已在等待**的批次。判定优先用
   * 点击时刻 `clickedAt`（同机同钟：早于/等于该时刻接单、当下仍未结算且未到期
   * 的批）——面板快照因轮询迟滞漏掉的在窗批也能被这一次点击带到；点击后接单的
   * 批保持自己的初始期限。`clickedAt` 缺席时沿用批次身份快照
   * （`targetBatchIds`，旧客户端）或「处理时全部在窗批次」兼容口径
   * （ASK-EXTEND-TARGET-TIME-021：旧客户端或旧服务端的混跑形态仍可能带到新批，
   * 如实登记限制）。原截止时间加本次时长——优先用客户端**点击时刻**随请求带来
   * 的 `extendMs`（ASK-EXTEND-TARGET-TIME-021：点击后、请求抵达前改设置不影响
   * 这一次加时），缺席（旧客户端）才在处理时活读快照的 `askExtendMs`；重挂到期
   * 回调（旧回调的排队时长作废）。已到期批不复活（`phase !== 'open'` 或
   * `now ≥ expiresAt` 的都不动——延长只作用于未到期批次）；跨组隔离（组键 =
   * sessionId）。**累加语义**：每次点击都会再延长一段（不是幂等——连点 N 次就加
   * N 段）；客户端的失败重试提示因此要求先看刷新后的剩余时间再决定是否再点。
   * 无在窗批 → 0，也是成功。
   * @param {string} sessionId - 会话（agent）id——组键。
   * @param {string[]} [targetBatchIds] - 点击时刻面板可见的在窗批次身份快照；
   *   缺席＝旧客户端兼容口径（处理时全部在窗批次）。
   * @param {number} [extendMs] - 点击时刻的加时时长（服务层已校验为
   *   [1, 2^31-1] 的整数）；缺席＝旧客户端兼容口径（处理时读设置）。
   * @param {number} [clickedAt] - 点击时刻（与服务端同钟；服务层已校验为安全整数
   *   且在受理窗内）。在场时按接单时刻选择点击时仍在等待的批，不再与面板快照
   *   求交（快照可能因轮询迟滞缺少批次）。
   * @returns {number} 本次实际延长的批次数。
   */
  extend(sessionId, targetBatchIds, extendMs, clickedAt) {
    const snapshot = this.readSnapshot() ?? {};
    const ms = typeof extendMs === 'number' && Number.isInteger(extendMs) && extendMs > 0
      ? extendMs
      : typeof snapshot.askExtendMs === 'number' && Number.isFinite(snapshot.askExtendMs)
        && snapshot.askExtendMs > 0 ? snapshot.askExtendMs : 60000;
    const byClick = typeof clickedAt === 'number' && Number.isSafeInteger(clickedAt)
      ? clickedAt : null;
    const target = Array.isArray(targetBatchIds) ? new Set(targetBatchIds) : null;
    const now = this.now();
    let extended = 0;
    for (const batch of this.batches.values()) {
      if (batch.sessionId !== sessionId || batch.phase !== 'open') continue;
      if (byClick !== null) {
        // 点击时已在等待＝接单不晚于点击。点击后接单的批即便面板/请求顺序反了也
        // 不在本次范围，保留自己的初始期限（需求 §4.3）。
        if (!(batch.receivedAt <= byClick)) continue;
      } else if (target !== null && !target.has(batch.batchId)) {
        continue;
      }
      if (this.#isSettled(batch) || now >= batch.expiresAt) continue;
      batch.expiresAt += ms;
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
      sessionId: item.agentId,
      // 丢失的是作答还是「不答」：界面按动作选「回答未送达／「不答」未送达」，
      // 不能把明确的忽略回执再冒充成一条答案（需求 5.7.7 未送达行按动作分句）。
      action: item.action === 'ignore' ? 'ignore' : 'answer',
      // 投递状态无法确认（不是可证未送达）：只出现在交还补投路径（无重试可
      // 言），界面按动作显示「无法确认……」，不说未送达。
      ...(item.unknown === true ? { unknown: true } : {})
    }];
  }

  /** 该题出列后整批题全落定则删记录（需求 §4.4）。 */
  #dropIfEmpty(batch) {
    if (this.#allDecided(batch)) this.batches.delete(batch.batchId);
  }

  /** 展平可见会话的题目、丢失项、送达缺口与待领通知；不执行清扫。
   * 题目列表只含**当前仍可操作**的题（open；过期批保留可补答窗口），因此题不在
   * 列表只证明它此刻不可再提交，不证明原提交是否执行——后者只看 `receiptOf` 的
   * 操作回执与终局登记（DOC-C01／M07 的证据面分工）。 */
  stateItems(visible = () => true) {
    const serverNow = this.now();
    const items = [];
    for (const batch of this.batches.values()) {
      if (!visible(batch.sessionId)) continue;
      for (const [questionId, entry] of batch.questions) {
        if (entry.state !== 'open') continue;
        // 读接单冻结的题记录（RA-OPTION-IDENTITY）：客户端序号来源（state 轮询
        // 的 options 顺序）与服务端校验/表达来源同源，宿主侧改原载荷不漂移。
        items.push({
          batchId: batch.batchId,
          sessionId: batch.sessionId,
          sessionGeneration: this.sessionScopes.get(batch.sessionId)?.sessionGeneration,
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
      lost: this.lost.filter((row) => visible(row.sessionId)),
      statusGaps: this.statusGaps.filter((row) => visible(row.sessionId)).map((gap) => ({ ...gap })),
      statusPending: this.statusPending.filter((row) => visible(row.agentId)).map((item) => ({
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
   * 撤权交还时已收集答案的补投：**未结但已有
   * 作答/不答**的批不能整批 `next()` 交还——原生链会把已答题重新问一遍（丢已
   * 答又重问）。处置：原调用按取消形状**显式拒绝**（askAbortedError——可读、
   * 不悬空）；已答/已不答内容经迟到作答通道投出（通知形——模型仍能看到用户
   * 已给的事实，已答不丢）；投递失败的题进 lost 名单（可见，不静默）。open 题
   * 记 swept 终局（后续提交按可证清扫事实回未送达）**并按批登记
   * `relinquish-undelivered` 缺口**（未送达题在账本可见——取消通知只覆盖
   * 已决题，剩余未送达题经 statusGaps 面可查，不静默）；补投武装的滞留观察
   * **保持 armed**（见 relinquish）。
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
      if (delivered === 'refused') {
        this.#recordLost({
          batchId: batch.batchId,
          questionId: qid,
          question: entry.question,
          agentId: batch.sessionId,
          action: kind
        });
      } else if (delivered === 'unknown') {
        // 交还路径同样不把「无法证明未送达」写成未送达（题已随交还离场，无重试
        // 可言）：名单只保留可证拒绝；未确认按 unknown 行如实呈现。
        this.#recordLost({
          batchId: batch.batchId,
          questionId: qid,
          question: entry.question,
          agentId: batch.sessionId,
          action: kind,
          unknown: true
        });
      }
    }
    // 未送达题按批入账（statusGaps 面可见——取消通知只覆盖已决题，剩余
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
   * 处置：**未落定任何题**的未结批可逆交还原生
   * （`resolve(next())`——用户在原生卡作答、无重复题、零丢失）；交还后原生链
   * 同步抛错或**异步拒绝**（见 `handBackToNative`）都按取消形状
   * 拒绝并登记 `relinquish-undelivered` 缺口——原生链自身的取消（ASK_ABORTED）
   * 原样透传、不登记；**已有落定
   * 题**的未结批不整批交还——已答内容经 `#flushDecidedOnRelinquish` 补投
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
        // relinquish-undelivered 缺口（未送达题账本可见）。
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
        // 部分已答的未结批——补投已收集答案（投递失败的题进 lost）后按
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
          // 同步取消与异步取消共用 isNativeAskAbort——原生链自己
          // 的取消原样透传（不是交还失败，不登记缺口）。
          if (isNativeAskAbort(error)) {
            batch.reject(error);
            continue;
          }
          audit(`relinquish hand-back failed for batch ${batch.batchId}: ${String(error?.message ?? error)}`);
          batch.reject(askAbortedError());
          // 交还抛错＝原生链接管失败——本题不可能再送达，按批登记
          // relinquish-undelivered 缺口（只拒绝不登记会让未送达事实静默）。
          recordGap();
          continue;
        }
        // next() 返回的 Promise 异步拒绝不进上面的 catch——交还后
        // 原生链失败同判未送达（登记缺口＋取消形状）；原生链自己的取消
        // （ASK_ABORTED）原样透传。
        handBackToNative(batch, handed, 'relinquish', recordGap);
      } else {
        batch.reject(askAbortedError());
        // next 缺席（异常形态）同判——未送达入账，不静默。
        this.#pushStatusGap(batch.batchId, batch.sessionId,
          [...batch.questions.keys()], 'relinquish-undelivered');
      }
    }
    // 撤权不清观察——补投/状态通知武装的滞留观察保持
    // armed（末步竞态防护不因撤权消失；观察对账读账本，已领取/缺席不驱动
    // 补醒，TTL 是最终终止）。只有 disposeAll（真正卸载）整体清观察。
    audit(`ask takeover relinquished (${String(reason)}): open batches handed back to native`
      + ' (partially answered batches cancelled with collected answers re-delivered; unanswered questions recorded as relinquish-undelivered gaps)');
  }

  /**
   * 可逆卸载（设计 §4.1）：对每个**未结批**调 `next()` 并以 `resolve(next())` 把原生链
   * 接管回来（原生卡片接管继续等人），清空注册表、停定时器、摘监听。已结批（超时
   * 已放行/齐答已回流）与 expired 批**不再交还**——cordis waterfall 的 `next` 是对
   * 可变回调表的无护栏闭包，晚调用会重入原生转发器，让浏览器弹出模型早已收到
   * 空答案集与状态通知的幻影问题卡；expired 批的迟到作答窗口随卸载一并消失。
   * `next` 缺席的未结批（异常形态）按中止形状拒绝——不悬空；`next()` 抛错或
   * 其 Promise 异步拒绝（`handBackToNative`）同按中止形状（卸载后无账可记）；
    * 原生链自己的取消（同步/异步）原样透传。
   */
  disposeAll() {
    // 先撤观察/登记（需求 §4.4）：卸载后不再补醒、不再报 lost——内存态随 fiber 消失
    // （设计 §4.1 取舍与批次一致；agent 引用本就失效）。
    this.disposed = true;
    this.sessionScopes.clear();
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
          // 同步原生取消原样透传（与 relinquish/异步路径同判读）。
          if (isNativeAskAbort(error)) {
            batch.reject(error);
            continue;
          }
          audit(`dispose hand-back failed for batch ${batch.batchId}: ${String(error?.message ?? error)}`);
          batch.reject(askAbortedError());
          continue;
        }
        // 异步拒绝同按取消形状（卸载后无账可记，不登记缺口）。
        handBackToNative(batch, handed, 'dispose', () => {});
      } else {
        batch.reject(askAbortedError());
      }
    }
  }
}

/** 从调用派生的 Context 读取官方 invocation；普通本地调用没有该授权。 */
function askPrincipal(service, method) {
  const invocation = service.ctx.invocation;
  const principal = invocation?.peer?.principal;
  if (invocation?.service !== ASK_SERVICE || invocation.request?.namespace !== ASK_NAMESPACE
    || invocation.request.method !== method || typeof principal?.kind !== 'string' || principal.kind === '') {
    throw new RemoteError('async-tools/invocation-required', 'A matching Remote invocation is required.');
  }
  if (!service.available()) throw new RemoteError('async-tools/ask-unavailable', 'Question control is unavailable.');
  return principal;
}

function askSession(service, method, session, submission) {
  const principal = askPrincipal(service, method);
  const sessionId = session?.id;
  const args = service.ctx.invocation.request.args;
  if (typeof session !== 'object' || session === null || typeof sessionId !== 'string' || sessionId === ''
    || args?.sessionId !== sessionId || args.submission !== submission
    || submission?.sessionId !== sessionId || submission.protocol !== ASK_SESSION_PROTOCOL) {
    throw new RemoteError('async-tools/bad-envelope', 'Question submission requires a matching Session identity and protocol.');
  }
  if (principal.kind !== 'owner') {
    // Gateway waits for lookup after its first decision. Recheck the live policy
    // synchronously with the official peer and the actual argument values.
    const action = `${ASK_NAMESPACE}/${method}`;
    const resources = [];
    let includesSession = false;
    for (const { kind, field } of service.ctx.get('typert').resources.entries()) {
      if (kind === 'session') {
        resources.push({ kind, id: sessionId });
        includesSession = true;
        continue;
      }
      // Match Gateway default fields for this fixed two-argument signature;
      // the official session lookup supersedes the default session field.
      const id = field === 'sessionId' || field === 'submission' ? args[field]
        : Object.hasOwn(submission, field) ? submission[field] : undefined;
      if (id === undefined) continue;
      if (typeof id !== 'string' || id === '') {
        throw new RemoteError('remote-access/denied', 'Question action access denied.', { action, reason: 'resource-invalid' });
      }
      resources.push({ kind, id });
    }
    if (!includesSession) resources.push({ kind: 'session', id: sessionId });
    const decision = service.ctx.remoteAccess.decide({ principal, action, resources, args: { sessionId, submission } });
    if (decision?.kind !== 'allow') {
      throw new RemoteError('remote-access/denied', 'Question action access denied.', { action, reason: decision?.reason ?? 'no-allow' });
    }
  }
  const current = service.registry.sessionScopes.get(sessionId);
  if (current?.session !== session || service.ctx.get('sessions')?.get(sessionId) !== session
    || current.sessionGeneration !== submission.sessionGeneration) {
    throw new RemoteError('async-tools/session-stale', 'The original question Session is no longer attached to this panel.', { sessionId });
  }
  return sessionId;
}

/**
 * Remote 方法的辅助链必须停留在模块级，**不能是类私有方法**：宿主网关
 * `prepareInvocation` 以 `receiverContext.extend({ invocation }).get(service)`
 * 取服务的每次调用 Proxy 接收者，再 `Reflect.apply(method, proxy, args)` 进入
 * 方法体；V8 的私有成员品牌检查不认 Proxy——方法体任何 `this.#x` 访问都会抛
 * `Receiver must be an instance of class AskTakeoverService`（gateway/internal；
 * 回归锚在 test 的网关同形 Proxy 用例）。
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
 * 发送的操作身份（action／operationId／sessionId／服务端当前世代——与收到的
 * 世代按定义失配）——客户端据此把直回执判为**本次操作**的可证拒绝；不带身份
 * 的错误封套不落终局。bad-envelope（身份本身不成立）无从回显，客户端按无有效
 * 确认处理。
 * @param {AskTakeoverService} service - 服务实例（读 generation）。
 * @param {string} method - 期望的 action 值（= RPC 方法名）。
 * @param {object} submission - wire 载荷。
 * @returns {{sessionId: string, operationId: string}}
 */
function readAskEnvelope(service, method, sessionId, submission) {
  const bad = (detail) => new RemoteError('async-tools/bad-envelope',
    `${LOG_PREFIX} malformed submission for ${method}: ${detail}`);
  if (submission === null || typeof submission !== 'object') throw bad('not an object');
  const { action, operationId, generation } = submission;
  if (action !== method) throw bad(`action must be ${method}`);
  if (typeof sessionId !== 'string' || sessionId === '') throw bad('sessionId must be a non-empty string');
  if (typeof operationId !== 'string' || operationId === '') {
    throw bad('operationId must be a non-empty string');
  }
  if (generation !== service.generation) {
    // 拒绝 details 同时回显两个字段——`generation`
    // ＝服务端当前世代（按定义 ≠ 收到的世代才会走到这里），`sentGeneration`
    // ＝本次**收到的**世代。客户端按 `sentGeneration` 与记录发送世代逐一
    // 相等把 stale 判读为本次操作的可证拒绝（直接绑定本次提交）；只回
    // `generation` 的旧服务端由客户端兼容腿识别。要求 `generation` 等于发送
    // 世代的旧客户端对本形态会保守判未确认（可接受，§9.4 登记）。stale 与
    // 其他封套档的区分由 `sentGeneration` 承担。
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
 * 核对会话和服务代。
 * operationIds 上限 32——重查是逐操作对账，不是枚举扫描。
 * @param {AskTakeoverService} service
 * @param {object} submission
 * @returns {{sessionId: string, operationIds: string[]}}
 */
function readReceiptsEnvelope(service, sessionId, submission) {
  const bad = (detail) => new RemoteError('async-tools/bad-envelope',
    `${LOG_PREFIX} malformed submission for receipts: ${detail}`);
  if (submission === null || typeof submission !== 'object') throw bad('not an object');
  const { action, operationIds, generation } = submission;
  if (action !== 'receipts' || generation !== service.generation) throw bad('action or generation mismatch');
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
 * 拒绝详情带**完整身份**（不只 operationId——action/sessionId 逐项回显；
 * conflict 另关联原操作身份，同会话操作者可对账自己的原操作）：封套四项＋动作
 * 目标（题级动作的批次/题号），与 answer-rejected 的回显同口径——客户端据此
 * 把直回执判为本次操作的可证拒绝，并对题级动作逐项核对范围键。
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
  // 拒绝 details 回显本次发送的完整身份（客户端把直回执判为本次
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
    // details 与直回执同形回显完整身份：重放到的拒绝同样可证。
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
 * 会话的宿主可见标题（需求 5.7.7「{会话名} 取宿主提供的可信可见标题」）：读宿主
 * 会话投影 `title`——宿主会话列表行显示的就是这一份（最新一条标题事件的原文，
 * 尚无标题时为 null）。投影键未注册（宿主没有会话标题服务）、标题为空白或读取
 * 抛错都返回 null，面板退回能区分各组的会话编号；不另猜标题。
 * @param {object} ctx - 宿主行 Context（`sessions`／`sessionProjections` 经 get 现读）。
 * @param {object} session - 宿主在册的 Session 对象。
 * @returns {string | null}
 */
function askSessionTitle(ctx, session) {
  try {
    const title = ctx.get('sessionProjections')?.stateOf?.(session, 'title');
    return typeof title === 'string' && title.trim() !== '' ? title : null;
  } catch {
    return null;
  }
}

/**
 * typert remote 服务侧（设计 §4.3）。命名空间 `async-tools-ask`；四方法参数名即 wire 名
 * （`submission`），与客户端手写 descriptor 的 `wire:'submission'` 逐字一致（对账锚点）。
 * 方法体不触碰类私有成员（见上方网关 Proxy 接收者约束）。
 */
export class AskTakeoverService extends TypertRemoteService {
  /**
   * @param {object} ctx - 宿主行 Context（服务随 ctx 处置）。
   * @param {AskBatchRegistry} registry - 批次注册表（宿主行内存态）。
   */
  constructor(ctx, registry, available) {
    super(ctx, ASK_SERVICE, { namespace: ASK_NAMESPACE });
    this.registry = registry;
    this.available = available;
    // 服务世代（设计 §4.3）：每实例自增。写方法回执逐份携带，客户端核对同一
    // 世代——服务重建后的旧回执世代失配，按「结果未确认」处理。
    serviceGenerationCounter += 1;
    this.generation = serviceGenerationCounter;
    markRemote(this, ['state', 'answer', 'ignore', 'extend', 'receipts']);
  }

  /** 待答状态（客户端 1000 ms 轮询；021 无参全局读——全局面板契约）。generation
   * 与 capabilities 标记随值返回：客户端在 mutation 前据标记确认写接口可用
   * （能力矩阵），世代核对写方法回执；旧页签忽略未知字段照常轮询；空队列时
   * 标记恒在场（只读不降级）。 */
  async state() {
    const owner = askPrincipal(this, 'state').kind === 'owner';
    if (!owner && this.ctx.remoteAccess.allows({ kind: 'global' }) !== true) {
      throw new RemoteError('remote-access/denied', 'Question state access denied.', { action: ASK_NAMESPACE + '/state' });
    }
    const scopes = [];
    const visible = new Set();
    // `sessionTitles`（需求 5.7.7「{会话名} 取宿主提供的可信可见标题」）：可见
    // 会话里宿主已有标题的那些——会话 id → 标题原文；没有标题的会话不出现在
    // 表里，面板退回会话编号。旧客户端忽略这个字段。
    const sessionTitles = {};
    for (const [sessionId, scope] of this.registry.sessionScopes) {
      if (this.ctx.get('sessions')?.get(sessionId) !== scope.session) continue;
      if (!owner && this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId }) !== true) continue;
      visible.add(sessionId);
      scopes.push({ sessionId, sessionGeneration: scope.sessionGeneration });
      const title = askSessionTitle(this.ctx, scope.session);
      if (title !== null) sessionTitles[sessionId] = title;
    }
    const value = this.registry.stateItems((sessionId) => visible.has(sessionId));
    return { generation: this.generation, capabilities: { operations: 1, receipts: 1, sessionLookup: ASK_SESSION_PROTOCOL },
      scopes, sessionTitles, count: value.items.length, ...value };
  }

  /** 同一会话代内逐操作重查回执，不走全局状态。 */
  async receipts(session, submission) {
    const envelope = readReceiptsEnvelope(this, askSession(this, 'receipts', session, submission), submission);
    const receipts = Object.create(null);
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
   * generation, targetBatchIds?, extendMs?, clickedAt?}`。`clickedAt`
   * （ASK-EXTEND-TARGET-TIME-021）是客户端点击时刻（同机同钟）：在场时服务端按
   * 接单时刻选择点击时仍在等待的批，不再受面板快照轮询迟滞影响；须为安全整数
   * 且在受理窗内（超前不超过 60 s），异形/过旧/超前按 bad-envelope 零执行拒绝。
   * `targetBatchIds` 是点击时刻面板可见的在窗批次身份快照——`clickedAt` 缺席时
   *（旧客户端）与自身在窗集求交；两者都缺席按处理时全部在窗批兼容。`extendMs`
   * 是点击时刻的加时时长：在场时须为 [1, 2^31-1] 的整数（设置表同一上下界），
   * 异形按 bad-envelope 零执行拒绝；缺席＝旧客户端兼容口径（处理时读设置）。
   * 三个字段都纳入操作账本摘要——同 operationId 重放同载荷只读原回执、异载荷判
   * conflict（不二次加时）。无在窗批返回 `{extended: 0}`，也是成功动作。 */
  async extend(session, submission) {
    const envelope = readAskEnvelope(this, 'extend', askSession(this, 'extend', session, submission), submission);
    // 批次身份快照（可选字段；异形只拒绝本次请求，零执行）。上限防无界载荷；
    // 客户端按面板条目生成，正常远小于该值。
    const rawTargetBatchIds = submission?.targetBatchIds;
    let targetBatchIds;
    if (rawTargetBatchIds !== undefined) {
      if (!Array.isArray(rawTargetBatchIds) || rawTargetBatchIds.length > EXTEND_TARGET_BATCH_LIMIT
        || !rawTargetBatchIds.every((id) => typeof id === 'string' && id !== '')) {
        throw new RemoteError('async-tools/bad-envelope',
          `${LOG_PREFIX} malformed submission for extend: targetBatchIds must be an array of at most ${EXTEND_TARGET_BATCH_LIMIT} non-empty strings`);
      }
      targetBatchIds = [...new Set(rawTargetBatchIds)];
    }
    const rawExtendMs = submission?.extendMs;
    if (rawExtendMs !== undefined && (typeof rawExtendMs !== 'number' || !Number.isInteger(rawExtendMs)
      || rawExtendMs < ASK_EXTEND_MIN_MS || rawExtendMs > ASK_EXTEND_MAX_MS)) {
      throw new RemoteError('async-tools/bad-envelope',
        `${LOG_PREFIX} malformed submission for extend: extendMs must be an integer between ${ASK_EXTEND_MIN_MS} and ${ASK_EXTEND_MAX_MS}`);
    }
    // 点击时刻（ASK-EXTEND-TARGET-TIME-021）：同机同钟，受理窗内才按它选择点击时
    // 仍在等待的批。异形/过旧/超前不做「尽力而为」——拒绝本次请求零执行，避免用
    // 伪造的时刻把点击后接单的批冒作点击前已在等待。
    const rawClickedAt = submission?.clickedAt;
    if (rawClickedAt !== undefined) {
      const now = this.registry.now();
      if (typeof rawClickedAt !== 'number' || !Number.isSafeInteger(rawClickedAt) || rawClickedAt <= 0
        || rawClickedAt - now > ASK_CLICKED_AT_FUTURE_SKEW_MS
        || now - rawClickedAt > OPERATION_ACCEPT_WINDOW_MS) {
        throw new RemoteError('async-tools/bad-envelope',
          `${LOG_PREFIX} malformed submission for extend: clickedAt must be a safe integer within the acceptance window and no more than ${ASK_CLICKED_AT_FUTURE_SKEW_MS} ms ahead of the server clock`,
          { action: 'extend', operationId: envelope.operationId, sessionId: envelope.sessionId, generation: this.generation });
      }
    }
    const digest = JSON.stringify({
      ...(targetBatchIds === undefined ? {} : { targetBatchIds: [...targetBatchIds].sort() }),
      ...(rawExtendMs === undefined ? {} : { extendMs: rawExtendMs }),
      ...(rawClickedAt === undefined ? {} : { clickedAt: rawClickedAt })
    });
    const started = beginAskOperation(this, envelope, 'extend', { scope: 'session' }, digest);
    if (started.kind === 'replay') return replayAskReceipt(started.record);
    const extended = this.registry.extend(envelope.sessionId, targetBatchIds, rawExtendMs, rawClickedAt);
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
   * 作答（判序：官方网关授权和查找 → 在册对象、会话代及封套 → 同会话账本查重放 → 普通
   * 新操作查活批/题）：窗口内 → 进本批记录（可能齐答结清）；已超时 → 迟到注入。
   * `submission.selected` 是选项序号数组（number[]，指向接单冻结的题内选项下标，
   * RA-OPTION-IDENTITY）。合法在册提交仍须答案校验（需求 §4.2.4）：非法作答
   * 可见拒绝（reasonKey 供界面按 uiLang 翻译），拒绝也挂账本（重查可对账）。
   * 跨会话/批缺席同形（零读泄露）：「不进 validateAnswer」仅限这两类。
   * gone 两口径（需求 §4.4）：题已落定 → 普通 gone（可能带 final）；批次/题记
   * 录缺席 → 按 askMissingReceipt 分诊（未送达/终局/未知）。迟到投递分两档：
   * 'failed'（可证未交给宿主——构造失败或通道不可用）落 failed 终局，题回滚
   * open 可安全重试；'unconfirmed'（调用已发生，收件箱不可读、按身份缺席或已
   * 被领取）落 unconfirmed 终局，题保持已决，不假送达也不提供可能重复的重试。
   */
  async answer(session, submission) {
    const envelope = readAskEnvelope(this, 'answer', askSession(this, 'answer', session, submission), submission);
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
      // details 回显完整操作身份（直回执按发送时身份判读可证拒绝）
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
    if (late === 'failed') {
      // ASK-LATE-DELIVERY-RECEIPT-01：可证未交给宿主才落 failed 终局——直回执
      // 丢失时回执重查读到 known failure，题保持 open 可安全重试。
      const failed = { ...identity, outcome: 'failed' };
      this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'failed', failed);
      return failed;
    }
    if (late === 'unconfirmed') {
      // 调用已发生但无法证明宿主是否已接受（不可读、缺席或已被领取）：落
      // unconfirmed 终局，题保持已决不再可重试；客户端把该终局结清在途记录
      // 并解除防重复抑制，只留可关闭的未确认结果行（服务端对同题再次投递只回 gone）。
      const unknown = { ...identity, outcome: 'unconfirmed' };
      this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'unconfirmed', unknown);
      return unknown;
    }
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
  async ignore(session, submission) {
    const envelope = readAskEnvelope(this, 'ignore', askSession(this, 'ignore', session, submission), submission);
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
    if (late === 'failed') {
      // 与 answer 同口径（ASK-LATE-DELIVERY-RECEIPT-01）：可证未交给宿主才落
      // failed 终局，题保持 open 可安全重试。
      const failed = { ...identity, outcome: 'failed' };
      this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'failed', failed);
      return failed;
    }
    if (late === 'unconfirmed') {
      // 无法确认是否已被宿主接受：落 unconfirmed 终局，不提供重试。
      const unknown = { ...identity, outcome: 'unconfirmed' };
      this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'unconfirmed', unknown);
      return unknown;
    }
    const receipt = late === 'gone'
      ? askMissingReceipt(this.registry, identity, envelope.sessionId, batchId, questionId)
      : { ...identity, outcome: late };
    this.registry.finishOperation(envelope.sessionId, envelope.operationId, 'accepted', receipt);
    return receipt;
  }
}

/** 手工挂官方 Remote 标记。Gateway 从参数名 session 绑定官方 lookup。 */
function markRemote(instance, methods) {
  for (const name of methods) {
    Remote(function () {}, {
      name,
      private: false,
      static: false,
      addInitializer(fn) {
        fn.call(instance);
      }
    });
  }
}
