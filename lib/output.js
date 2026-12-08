/**
 * 输出渲染与句柄文案（设计 §2.4；模型侧文案随 `agentLang` 双语切换，需求 §5.3）。
 *
 * 两条强制约束：
 * - 句柄文案必须携带 job_id、可复制的调用示例，以及**实际生效**的预算数字（需求 §2.2.1/§5.1）。
 * - 输出超限时保留头尾、标注省略量（需求 §2.2.3）。
 *
 * ## 语言口径（需求 §5.3）
 *
 * 本模块的返回值全部是模型侧文本（会被 `render()` 进工具结果）：文案一律取自
 * `lib/text.js` 的双语表，`lang` 由调用方传入（工具里现读 `config.agentLang`）；
 * **数字与调用示例的形状留在构建逻辑里**，控制流不因语言而变。
 * 缺省 `lang` 回 `'en'`（英文是默认档，需求 §5.2）。
 *
 * @module dsh-async-tools/output
 */
import { t, escapeJobId } from './text.js';

/**
 * 操作者日志插值的单行化（需求 §6.2）：把 CR/LF/TAB 转成 `\r` `\n` `\t` 字面。
 *
 * 模型可控字符串（`args.description`、job_id、agent_id）拼进日志行时必须过这一道——
 * 否则一个带换行的参数就能伪造多行日志（把"看起来像系统输出"的内容插进操作者视野）。
 * 只动这三个控制字符：可见 Unicode 原样保留，日志可读性不降。
 *
 * @param {string} text - 待插值的原始字符串。
 * @returns {string} 单行化后的字符串。
 */
export function escapeLogValue(text) {
  if (text === undefined || text === null) return '';
  return String(text)
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

/**
 * 模型可见「编号行」的整行预算（WAIT-ID-BOUND-01）：等待／让出渲染中携带
 * 宿主作业或子代理编号的行（分隔标题 `── <job_id> ──` 与逐目标状态行）都按
 * 本值入界——合法超长 jobKind 或外来作业编号不得使预算外标识随编号长度增长。
 * 数值与 `delivery.js` 的可裁剪说明行预算（MAX_NOTE_CHARS，200）同值：常量
 * 独立声明避免 output↔delivery 循环依赖，数值同步以注释锚定（两处须一起改）。
 */
export const MAX_ID_LINE_CHARS = 200;

/**
 * 行内标识裁短（WAIT-ID-BOUND-01）：编号超预算时保首尾、以 `…(+省略量)` 标记
 * 中段——行内仍可辨识目标（首段＋尾段），省略量如实标注、不静默截断。
 * 完整编号的恢复入口＝结构化字段（`job_id`／`targets[].id`，原样不裁）与
 * `job_list`（宿主任务清单完整显示编号）：文本行只承担可辨识性，不承担完整
 * 编号承载，也不改坏结构化 ID。
 * @param {string} id - 原始编号。
 * @param {number} budget - 编号在行内可占用的字符预算。
 * @returns {string} ≤budget 的可辨识编号。
 */
export function boundId(id, budget) {
  const s = typeof id === 'string' ? id : String(id ?? '');
  const max = Math.max(1, Math.floor(budget));
  if (s.length <= max) return s;
  const omitted = s.length - max;
  const marker = `(+${String(omitted)})`;
  const room = Math.max(1, max - marker.length - 1);
  const head = Math.max(1, Math.floor(room * 0.6));
  const tail = Math.max(0, room - head);
  return `${s.slice(0, head)}…${marker}${tail > 0 ? s.slice(s.length - tail) : ''}`;
}

/**
 * 按整行预算渲染「编号行」（WAIT-ID-BOUND-01）：先用原始编号渲染一次，整行
 * 不超 {@link MAX_ID_LINE_CHARS} 直接采用（短编号零开销、逐字原样）；超限则
 * 按模板开销（整行长−编号长）裁短编号后用同一模板重渲染——两次渲染同一闭
 * 包，不引入第三形态。
 * @param {Function} render - `(id) => string` 行模板（插值编号的渲染闭包）。
 * @param {string} id - 原始编号。
 * @returns {string} 整行 ≤ MAX_ID_LINE_CHARS 的渲染行。
 */
export function boundIdLine(render, id) {
  const line = render(id);
  if (line.length <= MAX_ID_LINE_CHARS) return line;
  const raw = typeof id === 'string' ? id : String(id ?? '');
  const overhead = line.length - raw.length;
  return render(boundId(raw, Math.max(1, MAX_ID_LINE_CHARS - overhead)));
}

/**
 * 裁剪输出：保留头尾并标注省略量。
 *
 * 标注行走 `render.truncated` 双语键（含省略量——需求 §5.3：遗漏翻译不得静默显示
 * 另一语言，数字必须两档都在）。`lang` 缺省 `'en'`（英文是默认档）。
 */
export function truncate(text, maxChars, lang = 'en') {
  const s = typeof text === 'string' ? text : String(text ?? '');
  if (s.length <= maxChars) return { text: s, truncated: false, omitted: 0 };
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  const omitted = s.length - maxChars;
  return {
    text: `${s.slice(0, head)}\n\n${t(lang, 'render.truncated', { omitted })}\n\n${s.slice(s.length - tail)}`,
    truncated: true,
    omitted
  };
}

/**
 * 裁剪保首尾时被省略的中段原文（与 `truncate` 的 6:4 首尾切分同口径）；未超限
 * 返回空串。交付层用它把「已消费但尚未交付」的中段保留在账本缓冲（需求 9.3.2
 * 「不能因裁剪永久丢失」），续段经下一批或零等待领取恢复。
 */
export function omittedMiddle(text, maxChars) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  if (s.length <= maxChars) return '';
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  return s.slice(head, s.length - tail);
}

/**
 * 裁剪事实的当次上限与定位行（COPY-RESULT-LOCATION-01，需求 5.7.10 表原文）：
 * 结果／交付等确因可调结果字符上限裁剪的载体随事实携带——先有该次结果的找回
 * 方式（留存路径、续取注记等既有行），再附这两行。{limit} 取**本次实际生效**
 * 的字符数（直付份额或装配份额，不读当前编辑值）。
 * 两档插值形态不同：en 档占位符是 ASCII 名（`{limit}`，经 `t()` vars），
 * zh 档保留需求表的 `{上限}` 原名（`t()` 只插值 ASCII 占位名，中文占位名在
 * 这里字面替换——词典存储侧逐字保原文）。
 * @param {string} lang - 语言档（缺省 `'en'`）。
 * @param {number} limit - 本次实际生效的裁剪字符数。
 * @returns {string[]} 两行（上限行＋定位行）。
 */
export function charLimitLines(lang, limit) {
  const n = String(limit);
  return [
    // {上限} 以 ASCII 转义书写（源码零 CJK，check-model-text 硬编码层）；
    // en 档 {limit} 已由 t() 内插，replace 对 en 是无匹配空操作。
    t(lang, 'truncation.limit', { limit: n }).replace('{\u4e0a\u9650}', n),
    t(lang, 'truncation.limitLocate')
  ];
}

/**
 * `async_run` 的首次等待到期返回的作业编号文案。必须能被模型直接照抄使用。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.jobId - 已注册的作业 id。
 * @param {number} p.yieldMs - 本次生效的首次等待预算。
 * @param {number} p.maxWaitMs - 生效的等待上限。
 * @param {number} [p.defaultWaitMs] - 生效的**等待默认值**（示例里的 `wait_ms` 取它）。
 * @param {number} p.elapsedMs - 已运行时长。
 * @param {('budget'|'user'|'cancelled')} [p.mode] - 让出原因：预算到期（缺省，开宗明义
 *   「超出了预算」）/ 用户插话提前让出（注明因用户到达提前让出、命令
 *   不受影响）/ 调用被取消（需求 §2.1.2：取消与预算到期分别说明，不冒称超出
 *   预算）。非目标消息与迟到作答不再提前结束首次等待（9.3.1 收紧后无此两档
 *   ——notice/relay 留在收件箱按宿主节奏领取）。
 * @param {boolean} [p.unverified] - 复查快照缺席（查询失败或清单查无）时的未证实档
 *   （设计 §2.5 证据分级）：预算／插话模式的 opening 换未证实变体（不带
 *   「仍在运行」断言——无当次快照支撑），取消模式在消息说明后补一行未证实
 *   提示。句柄与复查出路始终保留。
 * @param {string} [p.kind] - 主体称谓（设计 §2.5 共享模板分档）：`'command'`
 *   （缺省，async_run 路径）或 `'workflow'`（async_workflow 路径——编排不得
 *   误称命令）。经 `subject.command`／`subject.workflow` 两语键注入 {subject}。
 * @returns {string} note 文本。
 */
export function yieldNote({ lang = 'en', jobId, yieldMs, maxWaitMs, defaultWaitMs = 30000, elapsedMs, mode = 'budget', unverified = false, kind = 'command' }) {
  const subject = t(lang, kind === 'workflow' ? 'subject.workflow' : 'subject.command');
  let opening;
  if (unverified && mode === 'budget') {
    opening = t(lang, 'note.yield.budgetUnverified', { yieldMs, elapsedMs, subject });
  } else if (unverified && mode === 'user') {
    opening = t(lang, 'note.yield.userUnverified', { elapsedMs, subject });
  } else {
    opening = mode === 'user'
      ? t(lang, 'note.yield.earlyByUser', { elapsedMs, subject })
      : mode === 'cancelled'
        ? t(lang, 'note.yield.cancelled', { yieldMs, elapsedMs, subject })
        : t(lang, 'note.yield.running', { yieldMs, elapsedMs, subject });
  }
  const lines = [opening];
  if (unverified && mode === 'cancelled') {
    lines.push(t(lang, 'note.yield.unverified', { subject }));
  }
  lines.push(
    t(lang, 'note.yield.keepWorking'),
    // 示例里的 `wait_ms` 必须取**生效配置的默认值**，不能写死：参数可配置时，
    // 示例必须跟着配置走，否则模型照抄示例会拿到与设置打架的等待值（需求 §5.1）。
    // 交付语义（需求 9.3.1）：结算时结果正文直接随等待返回或完成消息到达——
    // 示例是「需要主动等待时」的形态（如要阻塞到终态再继续）。作业 id 经
    // `escapeJobId` 转义（WAIT-NOTE-ESCAPE-01）：宿主 jobKind 只要求非空，
    // 含引号/反斜杠的合法 id 直接内插会产生自伤调用串。
    `  async_wait(targets=[{kind:"job", id:"${escapeJobId(jobId)}"}], wait_ms=${String(defaultWaitMs)})`,
    t(lang, 'note.yield.cap', { maxWaitMs, subject })
  );
  return lines.join('\n');
}

/**
 * `async_wait`（作业目标）超时后的提示。让模型知道"可以先去干别的"。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.jobId - 作业 id。
 * @param {number} p.waitedMs - 本次实际等待时长。
 * @param {number} p.maxWaitMs - 生效的等待上限。
 * @returns {string} note 文本。
 */
export function waitAgainNote({ lang = 'en', jobId, waitedMs, maxWaitMs }) {
  return t(lang, 'note.waitAgain', { jobId, waitedMs, maxWaitMs });
}

/**
 * 首等内已结算、但共同输入条目额度已满的延后句柄提示（WAIT-ITEMS-01 残余）。
 *
 * `async_run`／`async_workflow` 的首次等待内作业结算、而该输入代的 10 条条目
 * 上限已满时，真实返回不携带额外完成／终止条目——返回「真实结局＋延后句柄」：
 * 状态行与正文都不交付（零字符份额不是「状态行照常交付」的字符预算档）、
 * 不置已交付事实，正文按 settled 读取入账本缓冲。本提示说明这一事实并给出
 * 领取出口（WAIT-FIRST-DEFER-COPY-01：只承诺真实可用的续取——显式零等待
 * 点名或下一等待载体批次装配；完成消息重投承诺句已删除）。
 * 「按已收到的结局处理」：`status` 是竞速窗口内已取得的终态视图原词，不重跑
 * 原作业、不复查注册表。
 * 领取示例行以 {@link MAX_ID_LINE_CHARS}（200 字符）为界，且**只承载完整
 * 可照抄的编号**（WAIT-DEFER-ID-022）：转义后整行放得下就逐字原样（短编号
 * 零开销）；放不下不给截短编号的定向示例（照抄截短编号＝无效调用，受控
 * 反例见测试），降级 `note.yield.settledDeferred.noTarget` 分档——不带
 * targets 的零等待一并领取就绪结果，完整编号由 `job_list` 承载、可取回后
 * 再定向点名。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.jobId - 作业 id。
 * @param {string} p.status - 已收到的终态状态词（completed／killed／failed）。
 * @param {('command'|'workflow')} [p.kind] - 主体称谓（与 yieldNote 同档）。
 * @returns {string} note 文本。
 */
export function settledDeferredNote({ lang = 'en', jobId, status, kind = 'command' }) {
  const subject = t(lang, kind === 'workflow' ? 'subject.workflow' : 'subject.command');
  // 定向领取示例：jobId 经 escapeJobId 转义（WAIT-NOTE-ESCAPE-01 同判据）；
  // 超长编号不再经 boundIdLine 截短进示例（WAIT-DEFER-ID-022），改 .noTarget。
  const targeted = `  async_wait(targets=[{kind:"job", id:"${escapeJobId(jobId)}"}], wait_ms=0)`;
  return [
    t(lang, 'note.yield.settledDeferred', { subject, status }),
    targeted.length <= MAX_ID_LINE_CHARS
      ? targeted
      : t(lang, 'note.yield.settledDeferred.noTarget')
  ].join('\n');
}

/**
 * 首次等待内结算、直付结果被份额裁剪时的续取说明（WAIT-S01）：被省略的中段
 * 已交账本缓冲保留（续段可再交付），直付结果本身不带 `job_id`——这里直接附
 * 句柄与简短的继续读取调用，模型不必先去 job_list 找编号。按需求 5.7.10 的
 * 次序，本说明排在「本次结果字符上限」两行之前（先给该次结果的找回方式）。
 * 定向示例按 WAIT-DEFER-ID-022 同款处理：超长编号落 .noTarget 档，不截短进
 * 示例。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.jobId - 作业 id（首等已登记的编号）。
 * @returns {string} note 文本。
 */
export function firstWaitTruncatedNote({ lang = 'en', jobId }) {
  const targeted = `  async_wait(wait_ms=0, targets=[{kind:"job", id:"${escapeJobId(jobId)}"}])`;
  return [
    t(lang, 'note.firstWaitTruncated', { jobId }),
    targeted.length <= MAX_ID_LINE_CHARS
      ? targeted
      : t(lang, 'note.firstWaitTruncated.noTarget')
  ].join('\n');
}

/**
 * 用户插话打断等待时的提示。必须写明"结束等待没有终止目标的工作"（需求 §2.2.1；
 * 设计 §2.5 证据分级——行为陈述，不作"仍在运行"状态断言）。
 *
 * "打断"只可能来自**插话（steer）**——它落 `next-step`，会在步骤边界
 * 被领取，与本工具结果**同批**进入模型的下一条输入。所以这里告诉模型
 * "插话就在你的下一条输入里"。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {number} p.waitedMs - 本次实际等待时长。
 * @param {string} p.resume - 恢复等待的建议调用。
 * @returns {string} note 文本。
 */
export function interruptedNote({ lang = 'en', waitedMs, resume }) {
  return t(lang, 'note.interrupted', { waitedMs, resume });
}

/**
 * 等待入口起始命中的提示：插话在等待开始前已到达，等待未开始。
 *
 * 与 `interruptedNote` 同形（行为陈述 + 重等提示），措辞区分到达
 * 时点（设计 §2.2：首次等待路径的先到消息同样立即交回）。没有 `waitedMs` 参数——这条路径的等待段从未
 * 进入：总截止虽在参数解析处武装过（单一总预算，设计 §2.1），起始命中在屏障/等待
 * 之前立即返回，`waited_ms` 只是解析段的墙钟噪声（毫秒级）。
 *
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.resume - 恢复等待的建议调用。
 * @returns {string} note 文本。
 */
export function interruptedPreexistingNote({ lang = 'en', resume }) {
  return t(lang, 'note.interruptedPreexisting', { resume });
}

/**
 * 等待被**取消**时的提示（设计 §2.5 取消口径——与消息到达口径 `interruptedNote`
 * 分开：取消不是用户插话，没有"下一条输入里有消息"可说）。只作行为陈述
 * （取消没有终止目标的工作），不写"仍在运行"状态断言——取消出口不做状态复查，
 * 没有当次观察支撑。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {number} p.waitedMs - 本次实际等待时长。
 * @param {string} p.resume - 恢复等待的建议调用。
 * @returns {string} note 文本。
 */
export function cancelledNote({ lang = 'en', waitedMs, resume }) {
  return t(lang, 'note.cancelled', { waitedMs, resume });
}

/**
 * 入口已取消的调用直接交回时的提示（等待段从未进入，设计 §2.5 取消口径）。
 * 与 `cancelledNote` 同族，措辞区分到达时点（等待开始前即被取消）。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.resume - 恢复等待的建议调用。
 * @returns {string} note 文本。
 */
export function cancelledPreexistingNote({ lang = 'en', resume }) {
  return t(lang, 'note.cancelledPreexisting', { resume });
}

/**
 * `async_wait`（子代理目标）结算时的提示：最终回答不在返回值里（设计 §3.4）。
 *
 * **措辞不许写"已结束"**：`settled` 的判定可能来自
 * 屏障读到"不再观察到它在运行"，那只表示观察证据，**不保证子代理真的结束了**。
 * 正确的口径是只陈述观察到什么，并告诉模型怎么拿到真正的结果。
 *
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.agentId - 子代理 id。
 * @returns {string} note 文本。
 */
export function settledNote({ lang = 'en', agentId }) {
  return t(lang, 'note.settled', { agentId });
}

/**
 * `async_wait`（子代理目标）超时后的提示。必须与 job 版本分开：文案要指向
 * 子代理目标形态（`targets=[{kind:"agent", id:…}]`），不能复用 job 形态
 * （会把模型引向一个不存在的调用）。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.agentId - 子代理 id。
 * @param {number} p.waitedMs - 本次实际等待时长。
 * @param {number} p.maxWaitMs - 生效的等待上限。
 * @returns {string} note 文本。
 */
export function agentWaitAgainNote({ lang = 'en', agentId, waitedMs, maxWaitMs }) {
  return t(lang, 'note.agentWaitAgain', { agentId, waitedMs, maxWaitMs });
}

/**
 * 等待结束后**状态复查失败**时的提示（与 `waitAgainNote` 分开，需求 §2.2.2）。
 *
 * 这不是「仍在运行」的另一个说法：复查查询抛错时目标状态未证实，文案只陈述
 * 未证实并给重试出路——把未证实写成确定运行，就是在宿主出错时对模型撒谎。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.jobId - 作业 id。
 * @param {number} p.waitedMs - 本次实际等待时长。
 * @param {number} p.maxWaitMs - 生效的等待上限。
 * @returns {string} note 文本。
 */
export function recheckFailedNote({ lang = 'en', jobId, waitedMs, maxWaitMs }) {
  return t(lang, 'note.recheckFailed', { jobId, waitedMs, maxWaitMs });
}

/**
 * `async_wait`（子代理目标）状态复查失败时的提示（与 `agentWaitAgainNote` 分开，需求 §2.2.2）：
 * 只陈述"未能观察到、状态未证实"，不冒称仍在运行，指向子代理目标复查。
 * @param {object} p - 参数。
 * @param {string} [p.lang] - 语言档（缺省 `'en'`）。
 * @param {string} p.agentId - 子代理 id。
 * @param {number} p.waitedMs - 本次实际等待时长。
 * @param {number} p.maxWaitMs - 生效的等待上限。
 * @returns {string} note 文本。
 */
export function agentRecheckFailedNote({ lang = 'en', agentId, waitedMs, maxWaitMs }) {
  return t(lang, 'note.agentRecheckFailed', { agentId, waitedMs, maxWaitMs });
}

/**
 * 首次等待描述片段（`async_run` 的主描述专用，需求 §5.1）。
 *
 * 片段只带首次等待的数字口径（默认值、`yield_ms` 参数与上下限范围）；「超出后转后台、
 * 按作业编号取回」的完整故事由 `tool.run.p2` 表达——同一描述内不重复两遍。
 * `async_workflow` 同样有 `yield_ms` 与转后台行为，但它的描述用编排口径自行表述
 * （`tool.workflow.p2` 与 `param.workflow.yield_ms`）——两处数字同取生效配置，
 * 只是语境分开，不共用这段。
 *
 * @param {object} c - 生效配置（`agentLang` 现读取语言档）。
 * @returns {string} 描述片段。
 */
export function yieldDigest(c) {
  return t(c.agentLang, 'digest.yield', {
    defaultYieldMs: c.defaultYieldMs, minYieldMs: c.minYieldMs, maxYieldMs: c.maxYieldMs
  });
}

/**
 * 单次等待预算描述片段（供带等待语义的工具描述拼接：`async_run` / `async_wait` / `async_agent`）。
 *
 * 数字必须来自生效配置，且不允许通过配置关掉——
 * 数字**总是**来自生效配置。
 *
 * @param {object} c - 生效配置（`agentLang` 现读取语言档）。
 * @returns {string} 描述片段。
 */
export function waitDigest(c) {
  return t(c.agentLang, 'digest.wait', { minWaitMs: c.minWaitMs, maxWaitMs: c.maxWaitMs });
}
