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
 *    到期与齐答结算只返回**真实作答**（未答/不答不出答案项、不写 custom——
 *    ASK-TRANSCRIPT-STATUS-01；状态事实由 `ASK_STATUS_SOURCE` 独立系统通知承
 *    载，设计 §4.1）；signal 中止按 ASK_ABORTED 形状拒绝（`ASK_ABORTED` 不被
 *    结算答案盖过）。到期回调走**统一入口**：先比 `now` 与 `expiresAt`，未到真实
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
 * （state/answer/ignore/extend，以及只回计数的发现读取 discover——ASK-SESSION-DISCOVERY-022：
 * 列出有在等题或未送达名单的会话，经宿主逐会话授权过滤，客户端据此把从未打开的会话
 * 并入观察集）。`@Remote` 是 ES 方法装饰器、plain JS 不可用语法，用导出的
 * `Remote` 函数 + 伪装饰器 context 手工挂标记（`addMarkerInitializer` → 官方
 * `mark()` 路径，原型级、幂等、多实例安全；只用公开 API）。
 *
 * 生命周期：由 `lib/host.js` 的运行时 inject 子作用域持有；卸载时 `disposeAll` 对每个
 * 未结批 `next()` 交还原生链（设计 §4.1 可逆卸载）。
 *
 * @module dsh-async-tools/lib/ask-takeover
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { LOG_PREFIX } from './config.js';
import { FIELD_MAX, FIELD_MIN } from './budget-limits.js';
import { LATE_ANSWER_EVENT, LATE_ANSWER_SOURCE, unclaimedLateSources } from './interrupts.js';
import { isPresetBound } from './descriptions.js';
import { escapeLogValue } from './output.js';
import { t } from './text.js';
import { ASK_STATUS_SOURCE, ASK_EXTEND_BATCH_LIMIT, OPERATION_ACCEPT_WINDOW_MS } from './ask-constants.mjs';

// 跨侧共享常量再导出（lib/ask-constants.mjs 零依赖，探针/测试与宿主半边同源
// 取值；既有从本模块导入 ASK_STATUS_SOURCE 的路径不变）。受理窗与加时批次上限
// **不**在这里转出：当前没有消费方从本模块取它们，多一条转发路径只会多一条
// 没有测试守护的入口；需要时直接从 `lib/ask-constants.mjs` 取。
export { ASK_STATUS_SOURCE };

/**
 * 读主体的会话实际预设（需求 9.4.1：按会话当前预设 ID 匹配绑定名单）。读取路径
 * 与 {@link shouldTakeover} 的预设判定同一条：`sessions.get(subjectId)` →
 * `agentPresets.presetForSession(session)`（0.2.2 起的域读入口，设计 1.3——
 * 取代宿主已弃用的服务级 `sessionProjections.stateOf(session, 'agentPreset')`，
 * 两者状态同源）。三态：preset id／undefined（会话缺席）／undefined（任一跳
 * 抛错——与缺席同形，消费方按「不在名单」处理）。
 * @param {object} services - `{sessions, agentPresets}`（均可缺席）。
 * @param {unknown} subjectId - 主体 id（等待/接管的调用方传 agent id；作业的
 *   后台结算路径传 owner——SessionId 与 agent id 同一 id 空间）。
 * @returns {string|undefined} 会话实际预设 id；读不到为 undefined。
 */
export function readSessionPreset(services, subjectId) {
  try {
    const session = services?.sessions?.get?.(subjectId);
    if (session === undefined || session === null) return undefined;
    const preset = services?.agentPresets?.presetForSession?.(session);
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
 * 到期回调的单段时长上限（设计 §4.2）：2^31-1——宿主 timer 底层的 `setTimeout` 延迟
 * 越过它会被置 1ms 立即触发。延长可把 `expiresAt` 推出该值，武装按剩余分段：
 * 到期回调先比真实期限，未到就重挂下一段（`#armExpiry`）。
 */
const MAX_TIMER_SEGMENT = 2147483647;

/**
 * 操作终局登记的保留边界（ASK-STALE-STATE-01，设计 §4.3）：终局至少保留至该
 * 操作 ID 不可再受理（受理窗口关闭），并最多保留 24 小时；每会话最多 256 条。
 * 到上限只逐出**已过受理窗口**的终局；仍满则明确拒绝新操作（零副作用）。
 */
const OPERATION_FINAL_TTL_MS = 24 * 60 * 60 * 1000;
const OPERATION_FINALS_PER_SESSION = 256;

/**
 * 解析操作 ID 携带的创建时刻（设计 §4.3「操作 ID 带服务代及创建时刻」）。
 * 约定格式：`op.<代标签>.<epochMs 的 base36>.<随机>`。不可解析（段数/数值不
 * 成立）返回 null——调用方按非法 envelope 拒绝，不猜时刻。
 * @param {string} operationId
 * @returns {number|null}
 */
function operationCreatedAt(operationId) {
  if (typeof operationId !== 'string') return null;
  const parts = operationId.split('.');
  if (parts.length !== 4 || parts[0] !== 'op' || parts[1] === '' || parts[3] === '') return null;
  if (!/^[0-9a-z]+$/.test(parts[1]) || !/^[0-9a-z]+$/.test(parts[3])) return null;
  const createdAt = Number.parseInt(parts[2], 36);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return null;
  return createdAt;
}

/**
 * 生成一个符合上述约定的操作 ID（客户端与服务端测试共用；运行时由客户端生成）。
 * @param {string} generationTag - 服务启动代的短标签。
 * @param {number} createdAt - 创建时刻（epoch ms）。
 * @returns {string}
 */
export function makeOperationId(generationTag, createdAt) {
  const tag = String(generationTag ?? 'x').replace(/[^0-9a-z]/gi, '').slice(0, 8) || 'x';
  return `op.${tag}.${Math.max(0, Math.floor(createdAt)).toString(36)}.${Math.random().toString(36).slice(2, 10)}`;
}

/** `ASK_ABORTED` 的 plain-object 形状（`ask()` 的 `restoreUserQuestionError` 还原）。 */
function askAbortedError() {
  return {
    name: 'UserQuestionError',
    message: 'ask_user_question was aborted before the user answered',
    code: 'ASK_ABORTED'
  };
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
 * 接管判定（设计 §4.1 的条件体系，见下方 ①–⑦ 分步）。**全程同步**——`presetForSession` 同步返回，判定期间不 await
 * 任何慢路径，抢先语义无窗口竞态。②a/③a 两步是保守分流（需求 §4.1）：任何带
 * wait 的提问与任何非普通 intent 的批次整批交还原生链——只有无 wait 的普通
 * legacy ask 才接管；分流命中时不登记批次、不产生任何本包内存态。
 *
 * @param {object} request - waterfall 载荷 `{questions, agent?, signal?, wait?}`。
 * @param {object} services - `{sessions, agentPresets, agents}`（均可缺席）。
 * @param {object} snapshot - 当前的生效配置快照（活读，不是构造快照——需求 §5.1）。
 * @returns {{takeover: boolean, agent?: object}} takeover=true 时带 agent。
 */
export function shouldTakeover(request, services, snapshot) {
  // ①总开关：只有字面 true 才算开（与 silentFailureGuard 同款归一，失效安全方向 = 关）。
  if (snapshot?.askTakeover !== true) return { takeover: false };
  // ②agent 在场：无 agent 的编程式请求交还原生链。
  const agent = request?.agent;
  if (agent === undefined || agent === null) return { takeover: false };
  // ②a wait 分流（设计 §4.1）：请求带 wait（限时提问或经 wait.callId 阻断等待的
  // 提问）时整批交还原生链——原生链自己持有该等待的解除权，接走批次会让等待
  // 失去消费者。wait 字段缺席＝普通 legacy ask，继续走接管判定。
  if (request?.wait !== undefined && request?.wait !== null) return { takeover: false };
  const questions = Array.isArray(request?.questions) ? request.questions : [];
  // ③a 非普通 intent 分流（需求 §4.1）：任一题带 intent（approval、计划评审或
  // 其他宿主专用形态）即整批原生。intent 字段本身是非普通题的标记——按「在场
  // 即交还」保守处理，不逐 kind 枚举（宿主后续新增 intent 形态自动落入原生链）。
  if (questions.some((q) => q?.intent !== undefined && q?.intent !== null)) return { takeover: false };
  // ④预设（域读路径，需求 9.4.1）：sessions.get(agent.id) →
  // agentPresets.presetForSession(session) 读会话实际预设，与当场绑定名单（快照
  // 活读）匹配。任一跳 undefined/抛错 → next()（设计 §4.1：会话不存在/服务缺席
  // 都按「不在名单」交还）。
  let preset;
  try {
    const session = services?.sessions?.get?.(agent.id);
    preset = session === undefined || session === null
      ? undefined
      : services?.agentPresets?.presetForSession?.(session);
  } catch (error) {
    audit(`preset check failed for agent ${String(agent.id)}: ${String(error?.message ?? error)}`);
    return { takeover: false };
  }
  if (!isPresetBound(snapshot, preset)) return { takeover: false };
  // ⑤根复验（三态）：不在根表 → next()；在场但读取抛错 → next()（保守）；
  // 服务缺席或 roots 方法缺席（宿主 0.2.2-rc.2+ 改 initiator/lifecycle 机制、
  // 方法下线）→ 跳过本条继续接管——两档同归「防线不可用」（冗余防线缺席不挡
  // 接管：设计已保证服务层拒过非根调用者，这里只是防御性复核）。
  const agents = services?.agents;
  if (agents !== undefined && agents !== null) {
    let isRoot;
    try {
      isRoot = typeof agents.roots === 'function' ? agents.roots().includes(agent) : undefined;
    } catch (error) {
      audit(`root re-check failed for agent ${String(agent.id)}: ${String(error?.message ?? error)}`);
      return { takeover: false };
    }
    if (isRoot === false) return { takeover: false };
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
   * @param {Function} [deps.now] - 时钟（默认 Date.now；测试可注入假钟）。
   */
  constructor(deps) {
    this.timer = deps.timer;
    this.readSnapshot = deps.readSnapshot;
    this.emitEvent = typeof deps.emit === 'function' ? deps.emit : () => {};
    this.now = deps.now ?? Date.now;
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
    /** 结算系统通知的「已接受且未领取」登记（ASK-TRANSCRIPT-STATUS-01，设计
     *  §4.1 状态载体）：statusPending 面经 state() 暴露（验证/对账用——客户端
     *  不据此冒认送达）；watch 记观察可用性（armed/unavailable/failed/unknown），
     *  TTL 到期仍未领取的按未确认缺口出册。 */
    this.statusPending = [];
    /** 结算系统通知的开放缺口（复合键 batchId+kind、上限 20）：接受未知
     *  （unconfirmed）、补醒失败（reminder-failed）。非静默——状态通知送达
     *  不明时按缺口登记，不写成已送达。 */
    this.statusGaps = [];
    /** 服务启动代（设计 §4.3）：每个注册表实例（= 每个宿主行 fiber）一个；代标签
     * 取哈希前 8 位进操作 ID，整串由 state() 回给客户端作协商值。换代 = 实例
     * 重建，旧代回执（内存态）自然消失——读侧一律按未确认处理。 */
    const genRandom = Math.random().toString(36).slice(2, 12);
    this.serviceGeneration = `g${this.now().toString(36)}.${genRandom}`;
    /** 操作终局登记（ASK-STALE-STATE-01）：operationId → 记录。`inflight` 占位在
     * 第一次服务端处理入口同步落位；终局四值 accepted/rejected/undelivered/
     * unconfirmed（加 `inflight`）只描述**本操作**，不外推其他操作。 */
    this.operations = new Map();
    /** 每会话的操作 ID 集合（OPERATION_FINALS_PER_SESSION 上限的逐出序）。 */
    this.operationsBySession = new Map();
    this.disposed = false;
  }

  /** 会话域批次读取（设计 §4.3「不信请求中的裸 sessionId」的动作侧落点）：
   * sessionId 给出时，批次必须归属该会话——跨会话批次与不在册同形（调用方
   * 按缺席口径回执，零读泄露：不暴露批次存在于其他会话的事实）。 */
  #batchOf(batchId, sessionId) {
    const batch = this.batches.get(batchId);
    if (batch === undefined) return undefined;
    if (sessionId !== undefined && batch.sessionId !== sessionId) return undefined;
    return batch;
  }

  /**
   * 操作登记入口（ASK-STALE-STATE-01，设计 §4.3）。同步占位、去重与受理窗校验
   * 都在这里；业务执行在占位之后由调用方进行。
   * @param {object} input
   * @param {string} input.action - 动作名（answer/ignore/extend）。
   * @param {string} input.sessionId - envelope 会话。
   * @param {string} input.operationId - 操作 ID（带代标签与创建时刻）。
   * @param {object} input.target - 目标身份（answer/ignore 为 {batchId, questionId}；
   *   extend 为 {allInWindowBatches:true}——首效固定目标集合的登记形态）。
   * @param {string} [input.digest] - 原始规范载荷摘要（answer 的 selected/custom；
   *   相同 ID 不准替换选择或正文——设计 §4.3）。
   * @returns {{kind:'replay', record:object}|{kind:'started', record:object}|{kind:'conflict'}|{kind:'stale-id'}|{kind:'capacity'}}
   */
  beginOperation({ action, sessionId, operationId, target, digest }) {
    const createdAt = operationCreatedAt(operationId);
    if (createdAt === null) return { kind: 'stale-id' };
    const now = this.now();
    const existing = this.operations.get(operationId);
    if (existing !== undefined) {
      // 同 ID 同身份同载荷 → 只读回执（不执行）；同 ID 异身份/异载荷 → 冲突拒绝，
      // 不泄露既有记录。
      const sameIdentity = existing.action === action
        && existing.sessionId === sessionId
        && existing.target.batchId === target.batchId
        && existing.target.questionId === target.questionId
        && existing.digest === digest;
      return sameIdentity ? { kind: 'replay', record: existing } : { kind: 'conflict' };
    }
    if (now - createdAt > OPERATION_ACCEPT_WINDOW_MS || createdAt - now > OPERATION_ACCEPT_WINDOW_MS) {
      return { kind: 'stale-id' };
    }
    const ids = this.operationsBySession.get(sessionId) ?? new Set();
    // 逐出：过期终局（超 24h）与已过受理窗口的终局；inflight 占位不逐出（它还没
    // 有可判定的窗口边界）。仍满 → 拒新操作（零副作用）。
    if (ids.size >= OPERATION_FINALS_PER_SESSION) {
      for (const id of [...ids]) {
        const record = this.operations.get(id);
        if (record === undefined || record.state === 'inflight') continue;
        const age = now - record.submittedAt;
        const windowClosed = now - record.createdAt > OPERATION_ACCEPT_WINDOW_MS;
        if (age > OPERATION_FINAL_TTL_MS || windowClosed) {
          ids.delete(id);
          this.operations.delete(id);
        }
      }
      if (ids.size >= OPERATION_FINALS_PER_SESSION) return { kind: 'capacity' };
    }
    const record = {
      operationId, action, sessionId, generation: this.serviceGeneration,
      target: { ...target }, digest, createdAt, submittedAt: now,
      state: 'inflight', receipt: undefined
    };
    this.operations.set(operationId, record);
    ids.add(operationId);
    this.operationsBySession.set(sessionId, ids);
    return { kind: 'started', record };
  }

  /** 终局落账（accepted/rejected/undelivered）。inflight 保持（响应丢失 → 未确认）。 */
  finishOperation(operationId, state, receipt) {
    const record = this.operations.get(operationId);
    if (record === undefined || record.state !== 'inflight') return;
    record.state = state;
    record.receipt = receipt;
    record.submittedAt = this.now();
  }

  /**
   * 回执重查（state 携原 ID）：未记录、过期/被逐出或旧服务代 → `unconfirmed`
   *（不猜）；记录在册 → 原终局回执。会话不匹配（跨会话探询）按未记录处理——
   * 不向他会话确认记录存在与否。
   * @returns {{state:string, receipt?:object}}
   */
  receiptOf(operationId, sessionId) {
    const record = this.operations.get(operationId);
    if (record === undefined || record.sessionId !== sessionId) {
      return { state: 'unconfirmed' };
    }
    if (record.generation !== this.serviceGeneration) return { state: 'unconfirmed' };
    if (record.state === 'inflight') return { state: 'inflight' };
    return { state: record.state, receipt: record.receipt };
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
    for (const [id, batch] of this.batches) {
      if (batch.phase === 'expired' && receivedAt - batch.expiresAt > EXPIRED_TTL_MS) {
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
   * 超时路径：answered 保留用户形状；open/ignored 不出答案项（ASK-TRANSCRIPT-
   * STATUS-01——超时与不答的状态事实由 `#deliverStatusNotice` 的独立系统通知
   * 承载，不写 custom）；整批 `{answers:[…]}` resolve（只含真实作答项）。存在
   * open 题 → 批次转 `expired` 留供迟到作答，否则出列。
   */
  expire(batch) {
    if (this.#isSettled(batch)) return;
    this.#teardown(batch);
    batch.settled = true;
    let hadOpen = false;
    const undecided = [];
    for (const [id, entry] of batch.questions) {
      if (entry.state === 'open') hadOpen = true;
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

  /** 齐答提前结清：全部题 answered/ignored → 撤定时器 + 立即按同形状规则 resolve；
   * ignored 题的状态事实同样由结算系统通知承载（不写 custom）。 */
  #settleFull(batch) {
    this.#teardown(batch);
    batch.settled = true;
    const undecided = [];
    for (const [id, entry] of batch.questions) {
      if (entry.state === 'ignored') undecided.push({ questionId: id, entry, kind: 'ignored' });
    }
    if (undecided.length > 0) this.#deliverStatusNotice(batch, undecided);
    this.batches.delete(batch.batchId);
    batch.resolve({ answers: this.#answersOf(batch) });
  }

  /** 按各题当前状态生成 answers（ASK-TRANSCRIPT-STATUS-01，设计 §4.1）：
   * **只有真实作答（answered）出答案项**（保留 selected 表达与 custom 原文）；
   * ignored/timeout 一律**不出答案项**——整批未答 ⇒ 空 answers（显式空结果，
   * 不是失败），部分作答 ⇒ 只含真实答案项。状态事实全部由结算系统通知
   * （#deliverStatusNotice）承载，不写用户 custom（旧 timeoutCustom／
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
   * 任一通道同步抛错（先经 `#lateNoticeEvidence` 只读收件箱：本批本题的通知在册＝
   * 宿主先收下再报错，按已到达处理、题目不回滚——ASK-LATE-DELIVERY-RECEIPT-01）
   * → 不在册或读不到＝**接受未知**：宿主可能已入箱、随后被领取，缺席不能证明没收下。
   * 未知档不制造到达事实（不发唤醒事件、不写待领账本、不武装观察），题目保持已
   * 落定、不回滚、不提供重试，返回 'unconfirmed'（服务端按终局落定；客户端据直接
   * 回执或重查回执立即显示未确认结果并结清在途，不自动重发、不再只读核对）。
   * 只有确定的拒收证据（通道不存在，调用前即失败）
   * 才回滚本题为 open（ASK-LATE-FAILED-RETRY：可再投）并返回 'failed'。inject 路径
   * 投递接受后登记待领账本并武装 `whenIdle` 空闲观察做末步竞态补醒（`#armSweep`）。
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
      // 合串；风险形态→整题「#序号」），对照选项行即可定位实际选择；迟到路径不
      // 落 entry.selected（同一题第二次提交按 gone 返回，无重复表达）。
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
    // 自然落 'failed' 回执（设计 §4.3 契约不旁路），活 agent 只是多一道补醒。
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
    // 通道缺失是调用前就能确定的拒收：没有入口，消息不可能被收下。回滚本题并返回
    // 'failed'（可重试）；通道存在但调用抛错则只能按接受未知处理（见下方）。
    const channel = viaFollowup ? agent?.followup : agent?.inject;
    if (typeof channel !== 'function') {
      entry.state = 'open';
      this.#dropIfEmpty(batch);
      audit(`late ${kind} ${viaFollowup ? 'followup' : 'inject'} delivery failed for batch ${batchId}: delivery channel missing`);
      return 'failed';
    }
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
      // 抛错不等于没收下（ASK-LATE-DELIVERY-RECEIPT-01）：宿主可能已把通知收进
      // 收件箱之后才报错（rc.5 的 followup／inject 都是先入箱、后唤醒），也可能
      // 入箱后已被下一次领取取走。抛错后只读收件箱，只能得到「在册」或「无法
      // 证明」两档；缺席与读不到都不等于拒收（已被领取时列表同样为空）。
      const evidence = this.#lateNoticeEvidence(agent, batchId, questionId);
      audit(`late ${kind} ${viaFollowup ? 'followup' : 'inject'} delivery failed for batch ${batchId}: ${String(error?.message ?? error)} (inbox evidence: ${evidence})`);
      if (evidence !== 'inbox') {
        // 接受未知：不发唤醒、不写账本、不武装观察——先发事件会把等待中的
        // async_wait_* 唤醒成「答案已到」，而收件箱未必有可领取的消息。题目不回
        // 滚（可能已送达；回滚会允许重试并制造重复通知），按已落定出列；调用方
        // 以 unconfirmed 终局收口（回执带 {outcome:'unconfirmed'}，客户端立即显示
        // 未确认结果并结清在途，不再只读核对）。这是需求 §4.4「不得把投递异常
        // 伪装成成功」与「不重复正文」的共同要求。
        this.#dropIfEmpty(batch);
        return 'unconfirmed';
      }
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
    this.#dropIfEmpty(batch);
    return 'late';
  }

  /**
   * 迟到通知抛错后的到达核实（ASK-LATE-DELIVERY-RECEIPT-01）：收件箱的 next-step
   * 与 next-turn 里是否有本批本题的本包通知。只读两个公开列表；同一道题此前没有
   * 成功投递过（submitLate 入口按 open 状态放行），所以在册的通知只能是本次投递。
   *
   * 证据只有「在册」一种：宿主先持久入箱、后唤醒，读取时消息可能已被领取，列表
   * 为空或不可读都不能证明没收下。因此不返回「拒收」，一律记「未知」；调用方据
   * 此不回滚、不重试，把本次操作留给客户端只读核对。
   * @param {object} agent - 目标 agent。
   * @param {string} batchId - 批次标识。
   * @param {string} questionId - 题号。
   * @returns {'inbox'|'unknown'} 通知在收件箱里，或无法证明其不在。
   */
  #lateNoticeEvidence(agent, batchId, questionId) {
    try {
      const inbox = agent?.inbox;
      for (const list of [inbox?.nextStep, inbox?.nextTurn]) {
        if (!Array.isArray(list)) continue;
        for (const message of list) {
          const source = message?.source;
          if (source?.kind !== LATE_ANSWER_SOURCE || source.form !== 'notice') continue;
          if (String(source.batchId ?? '') === String(batchId)
            && String(source.questionId ?? '') === String(questionId)) return 'inbox';
        }
      }
    } catch {
      return 'unknown';
    }
    return 'unknown';
  }

  /**
   * 末步竞态防护（需求 §4.4）：inject 落在回合最后一次领取之后 → 消息滞留
   * next-step，且不再有领取点。空闲观察（`agent.whenIdle()`，dsh-schedule 同款
   * 公共接口）到达 idle 时若待读登记仍非空 → 补发一条**极小** followup 提醒
   * （`form:'reminder'`，不含作答正文、不重复投递）开回合——新回合首个领取点
   * 整批领走滞留件。每 agent 至多一个在途观察；补醒失败 → 滞留条目转
   * `lost` 名单（设计 §4.3），不重试；**观察半途失败 → status 待领登记的
   * watch 降级为 failed（不再假装观察在途）**。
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
        if (typeof agent.whenIdle === 'function') await agent.whenIdle();
      } catch (error) {
        // 观察失败（agent 引用失效等）：放弃本观察；滞留件留待下一批投递重新武装。
        audit(`late-answer idle watch failed for agent ${String(agent.id)}: ${String(error?.message ?? error)}`);
        if (this.sweeps.get(agent.id) === token) this.sweeps.delete(agent.id);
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
      // 补醒文案按实际滞留种类（P2·71e656ec）：有迟到作答在滞留 → 原有
      // ask.lateReminder（本体是迟到作答，回合即开）；**仅状态通知滞留** →
      // 中性 ask.statusReminder（本体是未答/不答的结算状态通知——不点名
      // 「迟到作答」，也不承诺「本回合」进入：通知在收件箱，随下一次领取
      // 进入上下文）。混合滞留同一条按迟到作答档（答案在滞留是主导事实）。
      const statusOnly = pending.length === 0 && pendingStatus.length > 0;
      const reminderKey = statusOnly ? 'ask.statusReminder' : 'ask.lateReminder';
      const summaryKey = statusOnly ? 'ask.statusSummary' : 'ask.lateReminderSummary';
      try {
        agent.followup(createUserMessage({
          content: [{ type: 'text', text: t(lang, reminderKey) }],
          // form:'reminder'：催领条，不是答案——`unclaimedLateSources` 对它不命中，
          // 不会被误读成又一条待读作答（status-only 档的 kind 沿用本包串：
          // 催领路由按 form 区分，不按 summary 文案）。
          source: {
            kind: LATE_ANSWER_SOURCE,
            form: 'reminder',
            summary: statusOnly
              ? t(lang, summaryKey, { count: pendingStatus.length })
              : t(lang, summaryKey)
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
        // status 待领记录补不进来：按补醒失败缺口登记后出册（结构化终止，
        // 不依赖后续 whenIdle；不重试）。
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
      if (item.agent !== agent && item.agentId !== agent.id) continue;
      if (unclaimed.has(`${String(item.batchId)}\u0000${String(item.questionId)}`)) {
        pending.push(item);
      } else {
        this.lateLedger.splice(i, 1);
      }
    }
    return pending;
  }

  /**
   * 组级延长（需求 §4.3）：作用于该会话**点击时在窗、且请求到达时仍未到期**的
   * 批次——原截止时间上加本次时长（**点击时刻**活读快照的 `askExtendMs`），重挂
   * 到期回调（旧回调的排队时长作废）。已到期批不复活（`phase !== 'open'` 或
   * `now ≥ expiresAt` 的都不动——延长只作用于未到期批次）；跨组隔离（组键 =
   * sessionId）。**累加语义**：每次点击都会再延长一段（不是幂等——连点 N 次就
   * 加 N 段）；客户端的失败重试提示因此要求先看刷新后的剩余时间再决定是否再点。
   * 无在窗批 → 0，也是成功。
   * @param {string} sessionId - 会话（agent）id——组键。
   * @param {string[]} [batchIds] - 点击时在窗批次集合（设计 §4.9）：在场时只延长
   *   集合内仍 open／未过期的批次；缺省＝旧行为（该会话全部在窗批次）。空数组
   *   是合法零延长。
   * @param {number} [extendMs] - **点击时刻**的加时时长（ASK-EXTEND-TARGET-TIME-022）：
   *   客户端把点击时观察到的 `askExtendMs` 随请求带到服务端，在场且落在字段界
   *   `[FIELD_MIN.askExtendMs, FIELD_MAX.askExtendMs]` 内即采用——设置在点击后、
   *   处理前被改不会用到新值；缺省（旧客户端）或越界时保持原兼容口径，现读生效
   *   快照（越界值由服务层先按 bad-envelope 拒绝，这里只防御直调）。
   * @returns {number} 本次实际延长的批次数。
   */
  extend(sessionId, batchIds, extendMs) {
    const requested = Number.isSafeInteger(extendMs)
      && extendMs >= FIELD_MIN.askExtendMs && extendMs <= FIELD_MAX.askExtendMs ? extendMs : null;
    const snapshot = requested === null ? (this.readSnapshot() ?? {}) : {};
    const extendMsUsed = requested !== null ? requested
      : typeof snapshot.askExtendMs === 'number' && Number.isFinite(snapshot.askExtendMs)
        && snapshot.askExtendMs > 0 ? snapshot.askExtendMs : 60000;
    const now = this.now();
    const targetIds = Array.isArray(batchIds) ? new Set(batchIds) : null;
    let extended = 0;
    for (const batch of this.batches.values()) {
      if (batch.sessionId !== sessionId || batch.phase !== 'open') continue;
      if (targetIds !== null && !targetIds.has(batch.batchId)) continue;
      if (this.#isSettled(batch) || now >= batch.expiresAt) continue;
      batch.expiresAt += extendMsUsed;
      this.#armExpiry(batch);
      extended += 1;
    }
    return extended;
  }

  /**
   * 结算系统通知载体（设计 §4.1 状态载体；ASK-TRANSCRIPT-STATUS-01）：等待结
   * 束时（全批未答或含未答题／不答题）**必发**——与工具结算同步（先调用发送
   * 接口，再 resolve；模型侧首个实际请求是否含通知需真机验证）。未答
   * （timeout）与不答（skip）题不出答案项（#answersOf），状态事实由本通知承
   * 载：按批聚合一条＝逐题「定性句＋题号＋题干」。source 标系统定性
   * （`form:'system-notice'`＋`system:true`，独立 kind 不与迟到作答混淆）；
   * rc 系宿主无独立系统消息通道（followup/inject 为仅有公开入口）——降级载体
   * 实际为 role:user；source 标记在模型输入能否与用户发言区分待真机证明（设
   * 计 §9.4 登记的载体差距，两线同登）。通知不占用用户答案字段。
   * 选路与迟到作答同款（空闲且无未领取的本包通知 → followup；否则 inject）。
   *
   * 投递确权（证据语义按 rc 宿主实证确定——inbox.mutate 先持久 append 再
   * emit，且领取可移除条目，**可读列表缺席不能证明从未插入**）：
   * - **已接受**（对账确认在收件箱）：登记「已接受且未领取」的 status 记录
   *   （watch 可用性入册）并武装每主体空闲观察（whenIdle 只补醒；补醒前按
   *   同一消息身份确仍待领取）。
   * - **接受未知**（缺席或不可读——插入与否无从证明）：不重投正文（宿主无
   *   投递幂等，重投＝双条风险），登记 unconfirmed 开放缺口。「明确未接受＝
   *   有界重发」分支在无可证信号面（缺席≠未插入）时不触发；边界登记设计
   *   §9.4。两分支都不回写 custom（#answersOf 只含真实作答）。必发通知终不
   *   可达＝一级开放缺口报需求方。
   */
  #deliverStatusNotice(batch, undecided) {
    this.#expireStatusPending();
    const lang = this.#langAtInjection(batch);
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
        // 待领对账按「批次＋题号」复合键（与迟到作答同口径）——结算通知覆盖
        // 批内多题，题号全集进 source，真机探针与状态面按题配对。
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
    /** 抛错后的证据读取（按通道而定）：inject → 对账收件箱（true=已插入；
     * undefined=缺席或不可读，均＝未知——缺席不能证明从未插入）；followup →
     * 恒 undefined（队列不可对账）。**不再有 false 档**——「可证未插入」不可
     * 达（append 先持久、领取可移除），三分支的「明确未接受＝有界重发」随之
     * 不触发（§9.4 边界登记）。 */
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
      // 并主动武装只补醒观察（沿用 #armSweep 形态；补醒恰一次，见
      // #pendingStatus）。正常接受（inject 路）同样登记——末步竞态可滞留任何
      // inject 件，不因「投递没抛错」豁免观察。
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

  /** 按消息身份（kind＝ASK_STATUS_SOURCE＋batchId）对账收件箱（**两态**）：
   * true=仍在（未领取）；undefined=**未知**——可读列表缺席（append 先持久、领
   * 取可移除——缺席不能证明从未插入）或不可读（inbox 缺席/非对象、两列表不
   * 可读、getter 抛错）同归未知，不据此重投。原 false（可证不在）档删除：
   * 宿主 inbox.mutate 先持久 append 再 emit，无「可证未插入」信号面（§9.4 边
   * 界登记）。 */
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

  /** 「已接受且未领取」status 登记的对账读取：返回**仍待领且尚未补醒过**的记
   * 录驱动本轮补醒；对账两态（在场=true / 未知=undefined——缺席不能证明已领
   * 取，append 先持久、移除路径不止领取），未知记录保留（不误剪）但不驱动补
   * 醒；超 `OPERATION_FINAL_TTL_MS` 仍未领取的按未确认缺口登记后剪除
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

  /** status 待领登记的全量懒清扫：TTL 到期即出册＋登记 unconfirmed 缺口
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

  /** 开放缺口登记的结构化入口：**复合键**——同一批可同时有不同类别的缺口（如
   * 「状态送达未知 unconfirmed」与「补醒失败 reminder-failed」）：按
   * （batchId, kind）复合键各自入册、**互不覆盖**；同键重复登记按最后形态原
   * 位更新。上限 20 条（超限丢最旧）。 */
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
    this.#pushStatusGap(
      batch.batchId,
      batch.sessionId,
      undecided.map(({ questionId }) => questionId),
      kind
    );
  }

  /** 观察失败降级：`watch:'armed'` 的观察半途失败（whenIdle 抛错/账本读取抛
   * 错）时，本 agent 的 status 待领登记**不再假装观察在途**——watch 就地降级
   * 为 `'failed'`（state() 的 statusPending 面可见「已接受但观察失败＝送达状
   * 态未知」），TTL 仍是最终终止；不重投正文。 */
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
   * 会话域投影（ASK-STALE-STATE-01）：sessionId 给出时只返回该会话的条目与
   * 失败项——RPC 层的 state 恒带会话；缺省（模块内测试直调）维持全量视图，
   * 不进 wire 契约。 */
  stateItems(sessionId) {
    this.#expireStatusPending();
    const serverNow = this.now();
    const inScope = (value) => sessionId === undefined || value === sessionId;
    const items = [];
    for (const batch of this.batches.values()) {
      if (!inScope(batch.sessionId)) continue;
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
    const lost = [...this.lost].filter((entry) => inScope(entry.sessionId));
    return {
      serverNow,
      items,
      lost,
      // 结算系统通知的开放缺口与「已接受且未领取」登记面（设计 §4.1）：验证/
      // 对账用——statusGaps 按复合键（batchId+kind）登记、statusPending 的 watch
      // 档如实入册（armed/unavailable/failed/unknown），客户端不据此冒认送达；
      // 读取本身触发 TTL 懒清扫（无 whenIdle/无后续任务的形态也能到期终止）。
      statusGaps: this.statusGaps.filter((gap) => inScope(gap.sessionId)).map((gap) => ({ ...gap })),
      statusPending: this.statusPending
        .filter((item) => inScope(item.agentId))
        .map((item) => ({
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
   * 发现读取的聚合（ASK-SESSION-DISCOVERY-022）：按会话列出有在等题或未送达名单的
   * 会话及两个计数。`waiting` 是 `phase === 'open'` 且 `expiresAt > serverNow` 的批次里
   * 仍为 `open` 的题数——与客户端判「在等」同口径，到期批次不计入；`lost` 是竞态补醒
   * 失败名单里该会话的条数。只列 `waiting > 0` 或 `lost > 0` 的会话，按 `sessionId`
   * 字典序排列。
   *
   * `allowed(sessionId)` 逐会话判可见（宿主 `remoteAccess.allows`），无权会话不出现在
   * 结果里；它只对有在等题或名单的会话被调用。条目只有 `sessionId` 与两个计数，不含
   * 题干、选项、题号与批号——授权过滤只决定「这个会话有没有待答」，题目详情仍由
   * 会话域 `state()` 经网关的会话授权取得。
   *
   * 纯读：不改批次、不触发清扫、不武装观察。卸载后 `batches` 已空，`lost` 不随
   * `disposeAll` 清除——服务随行卸载后本方法不可达，没有消费方。
   * @param {Function} allowed - `(sessionId) => boolean`；缺席即抛错，不默认放行。
   * @returns {{sessionId: string, waiting: number, lost: number}[]}
   */
  discoverItems(allowed) {
    if (typeof allowed !== 'function') {
      throw new TypeError('discoverItems requires a per-session access predicate');
    }
    const serverNow = this.now();
    /** @type {Map<string, {waiting: number, lost: number}>} */
    const counts = new Map();
    for (const batch of this.batches.values()) {
      if (batch.phase !== 'open' || !(batch.expiresAt > serverNow)) continue;
      let open = 0;
      for (const entry of batch.questions.values()) {
        if (entry.state === 'open') open += 1;
      }
      if (open === 0) continue;
      const count = counts.get(batch.sessionId);
      if (count === undefined) counts.set(batch.sessionId, { waiting: open, lost: 0 });
      else count.waiting += open;
    }
    for (const lost of this.lost) {
      const count = counts.get(lost.sessionId);
      if (count === undefined) counts.set(lost.sessionId, { waiting: 0, lost: 1 });
      else count.lost += 1;
    }
    const sessions = [];
    for (const sessionId of [...counts.keys()].sort()) {
      if (!allowed(sessionId)) continue;
      const count = counts.get(sessionId);
      sessions.push({ sessionId, waiting: count.waiting, lost: count.lost });
    }
    return sessions;
  }

  /**
   * 可逆卸载（设计 §4.1）：对每个**未结批**调 `next()` 并以 `resolve(next())` 把原生链
   * 接管回来（原生卡片接管继续等人），清空注册表、停定时器、摘监听。已结批（超时
   * 已放行/齐答已回流）与 expired 批**不再交还**——cordis waterfall 的 `next` 是对
   * 可变回调表的无护栏闭包，晚调用会重入原生转发器，让浏览器弹出模型早已收到
   * 合成答案的幻影问题卡；expired 批的迟到作答窗口随卸载一并消失。
   * `next` 缺席的未结批（异常形态）按中止形状拒绝——不悬空。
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
        try {
          batch.resolve(batch.next());
        } catch (error) {
          audit(`dispose hand-back failed for batch ${batch.batchId}: ${String(error?.message ?? error)}`);
          batch.reject(askAbortedError());
        }
      } else {
        batch.reject(askAbortedError());
      }
    }
  }
}

/**
 * 会话资源 reader 表与共享装饰器（模块级一次成型，设计 §4.3）：每方法声明
 * `session` 资源，网关在派发前授权 `submission.sessionId` 命名的会话。装饰器
 * 必须模块级共享——`Remote({...})` 每次调用都会新建冻结 reader 记录，而原型级
 * marker 的幂等去重按 resources 对象身份判（mark 的同形早退）；每实例新建装饰
 * 器会让第二个实例在同名方法上撞「conflicting invocation markers」。同一装饰
 * 器可服务四个方法：marker 按方法名（伪 context 的 name）分别落位。
 */
const ASK_SESSION_READERS = Object.freeze({ session: (submission) => submission?.sessionId });
const ASK_REMOTE_DECORATOR = Remote({ resources: ASK_SESSION_READERS });

/**
 * Remote 方法的辅助链必须停留在模块级，**不能是类私有方法**：宿主网关
 * `prepareInvocation` 以 `receiverContext.extend({ invocation }).get(service)`
 * 取服务的每次调用 Proxy 接收者，再 `Reflect.apply(method, proxy, args)` 进入
 * 方法体；V8 的私有成员品牌检查不认 Proxy——方法体任何 `this.#x` 访问都会抛
 * `Receiver must be an instance of class AskTakeoverService`（gateway/internal，
 * 实例验证 cand-022-20261121 b-3/4；根因 cand-021-20261121 ask-rpc-rootcause.md）。
 * 下列辅助函数带显式 `registry` 参数；`this.registry` 是公共字段，经 Proxy get
 * 正常转发到真实实例。
 */

/**
 * envelope 读取与校验（先于业务载荷）。`requireGeneration` 档（三动作）要求
 * generation 与当前服务代一致——旧代（服务重启前协商的客户端）按
 * `async-tools/stale-generation` 拒绝，客户端刷新 state 重新协商后换新
 * operationId 重发；state 只读，代不匹配也照常返回**当前**代（客户端即此
 * 完成再协商）。
 *
 * `discover` 档（ASK-SESSION-DISCOVERY-022）：载荷只有 `{action:'discover'}`——发现
 * 读取没有会话身份，也不参与服务代协商。自有键必须恰为 `action` 一个：带任何其余
 * 字段（含 `sessionId`、`operationId`、`generation`）或 `action` 只在原型链上，一律按
 * `async-tools/bad-envelope` 拒绝、零副作用，返回空 envelope。
 * @param {AskBatchRegistry} registry - 批次注册表（读 serviceGeneration）。
 * @param {string} method - 期望的 action 值（= RPC 方法名）。
 * @param {object} submission - wire 载荷。
 * @param {boolean} requireGeneration - 是否要求 generation 与当前代一致。
 * @returns {{sessionId: string, operationId?: string}|{}}
 */
function readAskEnvelope(registry, method, submission, requireGeneration) {
  const bad = (detail) => new RemoteError('async-tools/bad-envelope',
    `${LOG_PREFIX} malformed submission for ${method}: ${detail}`);
  if (submission === null || typeof submission !== 'object') throw bad('not an object');
  const { action, sessionId, operationId, generation } = submission;
  if (action !== method) throw bad(`action must be ${method}`);
  if (method === 'discover') {
    const keys = Reflect.ownKeys(submission);
    if (keys.length !== 1 || keys[0] !== 'action') throw bad('discover takes only {action:"discover"}');
    return {};
  }
  if (typeof sessionId !== 'string' || sessionId === '') throw bad('sessionId must be a non-empty string');
  if (operationId !== undefined
    && (typeof operationId !== 'string' || operationId === '')) {
    throw bad('operationId must be a non-empty string when present');
  }
  if (requireGeneration) {
    if (typeof operationId !== 'string' || operationId === '') {
      throw bad('operationId is required for actions');
    }
    if (generation !== registry.serviceGeneration) {
      throw new RemoteError('async-tools/stale-generation',
        `${LOG_PREFIX} service generation mismatch for ${method}: re-read state and retry with a new operationId`);
    }
  } else if (generation !== undefined && typeof generation !== 'string') {
    throw bad('generation must be a string when present');
  }
  return { sessionId, operationId };
}

/** 操作登记的统一入口包装：stale-id/conflict/capacity → 可见拒绝（零副作用），
 * replay → 原回执直读（不执行）。返回 started 记录给业务段执行。
 * @param {AskBatchRegistry} registry - 批次注册表（beginOperation 入口）。
 * @param {{sessionId: string, operationId?: string}} envelope - 已校验 envelope。
 * @param {string} method - 动作名（= RPC 方法名）。
 * @param {object} target - 动作目标（identity 判据之一）。
 * @param {string} [digest] - 载荷摘要（identity 判据之一）。
 * @returns {{replay?: {state: string, receipt?: object}} | {started: object}}
 */
function startAskOperation(registry, envelope, method, target, digest) {
  const op = registry.beginOperation({
    action: method,
    sessionId: envelope.sessionId,
    operationId: envelope.operationId,
    target,
    digest
  });
  if (op.kind === 'replay') {
    const record = op.record;
    if (record.state === 'inflight') return { replay: { state: 'inflight' } };
    if (record.state === 'accepted' || record.state === 'undelivered'
      || record.state === 'unconfirmed') {
      return { replay: { state: record.state, receipt: record.receipt } };
    }
    // rejected 终局按原拒绝复现（同 ID 重放同一拒绝，不再次执行业务校验）。
    throw record.rejection instanceof Error ? record.rejection
      : new RemoteError('async-tools/operation-conflict', `${LOG_PREFIX} operation was rejected`);
  }
  if (op.kind === 'conflict') {
    // 同 ID 异身份：拒绝且不泄露既有记录（不回退既有身份的任何字段）。
    throw new RemoteError('async-tools/operation-conflict',
      `${LOG_PREFIX} operationId already used with a different action, session, or target`);
  }
  if (op.kind === 'stale-id') {
    throw new RemoteError('async-tools/operation-expired',
      `${LOG_PREFIX} operationId is malformed or older than the acceptance window`);
  }
  if (op.kind === 'capacity') {
    throw new RemoteError('async-tools/operation-capacity',
      `${LOG_PREFIX} operation ledger for this session is full`);
  }
  return { started: op.record };
}

/**
 * 同 ID 重放非受理终局时的回执（ASK-LATE-DELIVERY-RECEIPT-01）：undelivered 终局
 * 原样返回登记的回执——记录缺席仍是 gone＋undelivered，投递失败是 failed，与首次
 * 直接回执和只读重查同一结果；其余终局按记录缺席口径。
 * @param {{state: string, receipt?: object}} replay - startAskOperation 的重放读数。
 * @returns {object} 回执。
 */
function replayUndeliveredReceipt(replay) {
  const receipt = replay.receipt;
  return replay.state === 'undelivered' && receipt !== null && typeof receipt === 'object'
    ? receipt
    : { outcome: 'gone', undelivered: true };
}

/**
 * 拒绝终局落账（保留拒绝体供同 ID 重放复现；作答拒绝走这里）。
 * @param {AskBatchRegistry} registry - 批次注册表（finishOperation 入口）。
 * @param {object} record - startAskOperation 返回的 started 记录。
 * @param {Error} error - 业务拒绝体。
 * @returns {never} 恒抛 error（原表达式形态）。
 */
function rejectAskOperation(registry, record, error) {
  registry.finishOperation(record.operationId, 'rejected', undefined);
  record.rejection = error;
  throw error;
}

/**
 * 动作目标字段（batchId/questionId）的 envelope 级校验失败体。
 * @param {string} method - 动作名（= RPC 方法名）。
 * @returns {RemoteError} async-tools/bad-envelope 拒绝体。
 */
function askBadTargetError(method) {
  return new RemoteError('async-tools/bad-envelope',
    `${LOG_PREFIX} ${method} requires batchId and questionId strings`);
}

/**
 * typert remote 服务侧（设计 §4.3）。命名空间 `async-tools-ask`；各方法参数名即 wire 名
 * （`submission`），与客户端手写 descriptor 的 `wire:'submission'` 逐字一致（对账锚点）。
 *
 * wire 契约（ASK-STALE-STATE-01，设计 §4.3）：三动作（answer/ignore/extend）共同
 * 字段 `{action, sessionId, operationId, generation}`——`action` 必须与 RPC 方法名
 * 相符，`generation` 为 state 协商所得服务启动代；answer/ignore 另携 `batchId`/
 * `questionId`，answer 另携 `selected`（选项序号数组）与 `custom`。state 携
 * `{action:'state', sessionId, operationId?, generation?}`——操作 ID 在场时附带该
 * 操作的回执重查。发现读取 discover 只携 `{action:'discover'}`。**envelope 先于业务
 * 载荷校验**：形状不成立按 `async-tools/bad-envelope` 可见拒绝，不进入业务判读（空、
 * 形状不明或断线都不是业务拒绝）。会话授权经 Remote 的 session 资源 reader 声明
 * （宿主网关在方法派发前授权 `submission.sessionId` 命名的会话）；服务端再以
 * envelope 会话核批题归属——跨会话批次与不在册同形（零读泄露、零写）。discover
 * 不声明资源：网关对无资源的调用只要求 `global` 授权，逐会话过滤在方法体内完成。
 */
export class AskTakeoverService extends TypertRemoteService {
  /**
   * @param {object} ctx - 宿主行 Context（服务随 ctx 处置）。
   * @param {AskBatchRegistry} registry - 批次注册表（宿主行内存态）。
   */
  constructor(ctx, registry) {
    super(ctx, 'asyncToolsAsk', { namespace: 'async-tools-ask' });
    this.registry = registry;
    // 四方法都声明 session 资源 reader（设计 §4.3）：网关先按 submission.sessionId
    // 授权会话，方法体只消费已授权的会话身份。reader 记录必须**模块级共享**：
    // 原型级 marker 的幂等去重按 reader 对象身份判（mark 的同形早退），每实例
    // 新建 reader 会让第二个实例在同名方法上撞「conflicting invocation markers」。
    // discover 不声明资源（一个 reader 只服务一个资源种类，表达不了「若干会话」），
    // 走不带 options 的 Remote 标记：授权在它自己的方法体内逐会话完成。
    markRemote(this, {
      state: { resources: ASK_SESSION_READERS },
      answer: { resources: ASK_SESSION_READERS },
      ignore: { resources: ASK_SESSION_READERS },
      extend: { resources: ASK_SESSION_READERS },
      discover: {}
    });
  }

  /**
   * 待答状态（客户端 1000 ms 轮询，按会话投影）。回执重查：envelope 携操作 ID
   * 时附带该操作的当次回执（未记录/旧代/被逐出 → `unconfirmed`，不猜）。
   * 辅助链全部模块级（readAskEnvelope 等）：方法体不得触碰类私有成员——
   * 宿主网关以 Proxy 接收者派发，V8 私有品牌检查不认 Proxy（见类前注释）。
   */
  async state(submission) {
    const envelope = readAskEnvelope(this.registry, 'state', submission, false);
    const projection = this.registry.stateItems(envelope.sessionId);
    // statusGaps/statusPending（P2·71e656ec）：stateItems 已按 inScope（会话
    // 过滤）投影，随 base 进两路回执（有/无 operationId）——设计 §9.4 的
    // 验证/对账通道（state RPC 暴露），客户端面板仍不接。
    const base = {
      serverNow: projection.serverNow,
      generation: this.registry.serviceGeneration,
      items: projection.items,
      lost: projection.lost,
      statusGaps: projection.statusGaps,
      statusPending: projection.statusPending
    };
    if (envelope.operationId === undefined) return base;
    return { ...base, receipt: this.registry.receiptOf(envelope.operationId, envelope.sessionId) };
  }

  /**
   * 发现读取（ASK-SESSION-DISCOVERY-022）：`{action:'discover'}` → `{serverNow,
   * sessions: [{sessionId, waiting, lost}]}`。客户端每个轮询周期发一次，把有在等题
   * 或未送达名单的会话并入观察集——从未在页面上打开过的会话由此得到会话域读取与
   * 「待回答」载体。本回执不发布载体，也不含题干、选项、题号与批号。
   *
   * 授权分两层：能否调用由网关按 `global` 资源判定（本方法不声明资源）；列出哪些
   * 会话在方法体内逐会话判定，做法与宿主会话列表 `list`／`search` 相同。
   *
   * **`remoteAccess` 只能在方法体内经 `this.ctx.get` 现读**（设计 §4.3）：网关以带本次
   * 调用 `invocation` 的上下文派发方法，cordis 的 `ctx.get` 返回绑定到该访问者上下文
   * 的服务代理，`allows()` 因此读得到调用主体。经闭包或模块作用域捕获的代理、以及
   * 原始实例，都读不到调用身份——`allows()` 对受限主体退化为全放行。静态 `inject`
   * 不加这项依赖（`lib/index.js` 的列表同时是工具行的固定依赖），服务缺席只影响
   * 本方法。
   *
   * 服务缺席时明确拒绝 `async-tools/discovery-unavailable`：不返回空列表（成功且为空
   * 是「没有会话待答」的权威结论，客户端会据此把会话移出观察集），也不跳过过滤。
   * 方法体不触碰类私有成员（网关以 Proxy 接收者派发，见类前注释）。
   */
  async discover(submission) {
    readAskEnvelope(this.registry, 'discover', submission, false);
    const remoteAccess = this.ctx.get('remoteAccess');
    if (remoteAccess === undefined || remoteAccess === null
      || typeof remoteAccess.allows !== 'function') {
      throw new RemoteError('async-tools/discovery-unavailable',
        `${LOG_PREFIX} remote access service is unavailable: discover cannot filter sessions`);
    }
    return {
      serverNow: this.registry.now(),
      sessions: this.registry.discoverItems(
        (sessionId) => remoteAccess.allows({ kind: 'session', id: sessionId })
      )
    };
  }

  /**
   * 组级延长（需求 §4.3，新契约 §4.3）：载荷 `{action:'extend', sessionId,
   * operationId, generation, batchIds?}`。**首效固定目标**——第一次有效执行作用于
   * 该会话**点击时在窗**的批次集合（客户端随载荷发 `batchIds`；服务端只延长集合
   * 内仍 open／未过期的批次）并落终局 `{extended:n}`；缺省 `batchIds` 时按旧行为
   * 延长该会话全部在窗批次（回滚兼容）。同 ID 重复请求只读原回执（不再延长、
   * 不重复累加）。无在窗批次返回 `{extended: 0}`，也是成功动作；空数组是合法
   * 零延长。`batchIds` 非法（非数组、含空串、超上限）按 `async-tools/bad-envelope`
   * 明确拒绝、零副作用，不进入操作身份（同 ID 重放仍只读旧回执）。
   *
   * 加时时长取**点击时刻**的值（ASK-EXTEND-TARGET-TIME-022）：客户端把点击时
   * 观察到的 `askExtendMs` 随载荷带上（`submission.askExtendMs`，可选）；在场时
   * 须为字段界 `[1, 2^31-1]` 内的安全整数，越界或类型不合按 `async-tools/bad-envelope`
   * 拒绝、零副作用；合法即采用，不再读处理时刻的生效快照——设置在点击后、处理
   * 前被改不会用到新值。缺省（旧客户端）保持原兼容口径：现读生效快照。它同样
   * 不进入操作身份（同 ID 重放只读原回执、不再延长）。点击后新到的批次不在
   * `batchIds` 集合内，保留原期限。
   * 异常显示失败（不假加时）。不自动重试。
   */
  async extend(submission) {
    const envelope = readAskEnvelope(this.registry, 'extend', submission, true);
    // 点击时目标集合（可选）：在场须为数组、元素非空字串、长度不超上限；缺省＝
    // 旧行为（全部在窗）。空数组合法（零延长）。校验先于操作登记——非法载荷
    // 零副作用，也不占用 operationId 的终局槽。
    const rawBatchIds = submission?.batchIds;
    let batchIds;
    if (rawBatchIds !== undefined) {
      if (!Array.isArray(rawBatchIds)
        || rawBatchIds.length > ASK_EXTEND_BATCH_LIMIT
        || !rawBatchIds.every((id) => typeof id === 'string' && id !== '')) {
        throw new RemoteError('async-tools/bad-envelope',
          `${LOG_PREFIX} extend batchIds must be an array of non-empty strings with at most ${ASK_EXTEND_BATCH_LIMIT} entries`);
      }
      batchIds = [...rawBatchIds];
    }
    // 点击时刻的加时时长（可选）：在场须为字段界内的安全整数。
    const rawExtendMs = submission?.askExtendMs;
    if (rawExtendMs !== undefined
      && (!Number.isSafeInteger(rawExtendMs)
        || rawExtendMs < FIELD_MIN.askExtendMs || rawExtendMs > FIELD_MAX.askExtendMs)) {
      throw new RemoteError('async-tools/bad-envelope',
        `${LOG_PREFIX} extend askExtendMs must be an integer between ${FIELD_MIN.askExtendMs} and ${FIELD_MAX.askExtendMs}`);
    }
    const started = startAskOperation(this.registry, envelope, 'extend', { allInWindowBatches: true });
    if (started.replay !== undefined) {
      return started.replay.state === 'accepted'
        ? started.replay.receipt
        : { extended: 0 };
    }
    const extended = this.registry.extend(envelope.sessionId, batchIds, rawExtendMs);
    this.registry.finishOperation(envelope.operationId, 'accepted', { extended });
    return { extended };
  }

  /**
   * 作答：窗口内 → 进本批记录（可能触发齐答结清）；已超时 → 迟到注入。
   * 载荷**裸传**（客户端按 wire 名组装位置参数）；`submission.selected` 是
   * 选项序号数组（number[]，指向接单时冻结的题内选项数组下标），不是标签
   * 数组——服务端按序号校验并映射为答案表达串（RA-OPTION-IDENTITY）。
   * 先按原题校验选择关系与有效性（需求 §4.2.4）：非法作答**可见拒绝**——抛错
   * 走 RPC 错误回执（客户端 'answerRejected' 横幅，明确拒绝≠未收到确认）。
   * message 保持 agentLang 模型文案；RemoteError.details.reasonKey 供界面按
   * uiLang 翻译自有原因。拒绝时不记已答、不投递。
   * gone 两口径（需求 §4.4）：题已在他处落定 → 普通回执 `{outcome:'gone'}`；
   * 批次/题记录缺席 → 回执附 `undelivered:true`。outcome 枚举不变（四值契约），
   * 只加可选区分字段。客户端对两种都显示「这道题已无法在面板里处理。」——
   * 区分字段供诊断，不改变用户看到的结果。
   */
  async answer(submission) {
    const envelope = readAskEnvelope(this.registry, 'answer', submission, true);
    const { batchId, questionId, selected, custom } = submission ?? {};
    if (typeof batchId !== 'string' || batchId === ''
      || typeof questionId !== 'string' || questionId === '') {
      throw askBadTargetError('answer');
    }
    const started = startAskOperation(this.registry, envelope, 'answer', { batchId, questionId },
      JSON.stringify({ selected: selected ?? null, custom: custom ?? null }));
    if (started.replay !== undefined) {
      // 接受未知也是终局：同 ID 重放原样回 {outcome:'unconfirmed'}，不再投递。
      return started.replay.state === 'accepted' || started.replay.state === 'unconfirmed'
        ? started.replay.receipt
        : replayUndeliveredReceipt(started.replay);
    }
    const record = started.started;
    const check = this.registry.validateAnswer({ batchId, questionId, selected, custom, sessionId: envelope.sessionId });
    if (check !== 'ok' && check !== 'gone' && check !== 'missing') {
      const lang = this.registry.langForAnswerRejection();
      return rejectAskOperation(this.registry, record, new RemoteError('async-tools/answer-rejected',
        t(lang, 'ask.answerRejectedError', { reason: t(lang, check.reasonKey) }),
        { reasonKey: check.reasonKey }));
    }
    if (check === 'missing') {
      // 记录缺席：两路分发对缺席批次同样返回 gone，直接判未送达（不投递、不记名）。
      // 跨会话批次（sessionId 不匹配）与缺席同形——零读泄露。
      this.registry.finishOperation(record.operationId, 'undelivered', { outcome: 'gone', undelivered: true });
      return { outcome: 'gone', undelivered: true };
    }
    const inWindow = this.registry.submitAnswer({ batchId, questionId, selected, custom, sessionId: envelope.sessionId });
    if (inWindow === 'delivered') {
      this.registry.finishOperation(record.operationId, 'accepted', { outcome: 'delivered' });
      return { outcome: 'delivered' };
    }
    const lateOutcome = this.registry.submitLate({ batchId, questionId, kind: 'answer', selected, custom, sessionId: envelope.sessionId });
    // 'unconfirmed'（投递抛错、收件箱既不能证明送达也不能证明拒收）落终局：题目
    // 已按落定处理，服务端不再接受同题重投；回执带 {outcome:'unconfirmed'}，客户端
    // 立即显示未确认结果并结清在途，不再只读核对或派生核对行。同 ID 重放只读原
    // 回执，新 ID 重试得到记录缺席（gone），不会二次投递。
    if (lateOutcome === 'unconfirmed') {
      this.registry.finishOperation(record.operationId, 'unconfirmed', { outcome: 'unconfirmed' });
      return { outcome: 'unconfirmed' };
    }
    // 'failed'（通道不存在＝调用前就能确定的拒收）落 undelivered 终局、回执带
    // {outcome:'failed'}：直接回执丢失后，只读重查同样得到已知失败，面板据此给出
    // 可重试的未送达结果（ASK-LATE-DELIVERY-RECEIPT-01）。题目已回滚 open，重试
    // 用新操作 ID；'late'/'gone' 是明确到达/明确不在窗 → accepted。
    if (lateOutcome === 'failed') {
      this.registry.finishOperation(record.operationId, 'undelivered', { outcome: 'failed' });
      return { outcome: 'failed' };
    }
    this.registry.finishOperation(record.operationId, 'accepted', { outcome: lateOutcome });
    return { outcome: lateOutcome };
  }

  /**
   * 忽略：窗口内 → windowSkip 进 answers；已超时 → 迟到注入「选择不答」。
   * 缺席回执与作答同口径且同为**题级**（需求 §4.4，ASK-IGNORE-MISSING）：
   * 批次不在册（清扫、结清出列或交还）或批次在册而题号不在批内 →
   * `{outcome:'gone', undelivered:true}`，客户端显示未送达——不把不明送达状态
   * 写成成功；题已落定是普通 gone（题目已有答案），不带区分字段，客户端显示
   * 同一句。
   */
  async ignore(submission) {
    const envelope = readAskEnvelope(this.registry, 'ignore', submission, true);
    const { batchId, questionId } = submission ?? {};
    if (typeof batchId !== 'string' || batchId === ''
      || typeof questionId !== 'string' || questionId === '') {
      throw askBadTargetError('ignore');
    }
    const started = startAskOperation(this.registry, envelope, 'ignore', { batchId, questionId });
    if (started.replay !== undefined) {
      return started.replay.state === 'accepted' || started.replay.state === 'unconfirmed'
        ? started.replay.receipt
        : replayUndeliveredReceipt(started.replay);
    }
    const record = started.started;
    if (!this.registry.hasQuestion(batchId, questionId, envelope.sessionId)) {
      this.registry.finishOperation(record.operationId, 'undelivered', { outcome: 'gone', undelivered: true });
      return { outcome: 'gone', undelivered: true };
    }
    const inWindow = this.registry.submitIgnore({ batchId, questionId, sessionId: envelope.sessionId });
    if (inWindow === 'delivered') {
      this.registry.finishOperation(record.operationId, 'accepted', { outcome: 'delivered' });
      return { outcome: 'delivered' };
    }
    const lateOutcome = this.registry.submitLate({ batchId, questionId, kind: 'ignore', sessionId: envelope.sessionId });
    // 与作答同口径：接受未知落终局（回执 {outcome:'unconfirmed'}，客户端立即显示
    // 结果、结清在途）；只有确定的拒收（通道不存在）落 undelivered 终局。
    if (lateOutcome === 'unconfirmed') {
      this.registry.finishOperation(record.operationId, 'unconfirmed', { outcome: 'unconfirmed' });
      return { outcome: 'unconfirmed' };
    }
    if (lateOutcome === 'failed') {
      this.registry.finishOperation(record.operationId, 'undelivered', { outcome: 'failed' });
      return { outcome: 'failed' };
    }
    this.registry.finishOperation(record.operationId, 'accepted', { outcome: lateOutcome });
    return { outcome: lateOutcome };
  }
}

/**
 * 手工挂 Remote 方法标记（plain JS 无 ES 装饰器语法，伪 context 路径）。
 * `mark` 写原型级版本化 descriptor：同名同形幂等早退，多实例安全。
 * 带 `resources` 选项的方法经模块级共享的 `ASK_REMOTE_DECORATOR`（`Remote({resources})`
 * 装饰器工厂）挂**会话资源 reader**（设计 §4.3）：网关在派发前授权
 * `submission.sessionId` 命名的会话——所有读写入口先过宿主网关的实际资源授权，
 * 服务端不消费无授权的裸 sessionId。同一装饰器服务四个方法（marker 按伪
 * context 的方法名分别落位），reader 记录的身份跨实例稳定（幂等去重的前提）。
 * 不带 `resources` 的方法走不带 options 的 `Remote`：只标记端点可见，授权由
 * 方法体自己完成（discover）。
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
