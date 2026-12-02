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
 * 结果字符上限的裁剪说明行（COPY-RESULT-LOCATION-01，需求 5.7.10 锁定原文）。
 *
 * 只在结果确因 maxResultChars 预算**裁剪**时由调用方附上：`limit` 必须是开批
 * 时保存的配置值（整份预算的计算基数）——不取尾部扣减后的余额、单条条目
 * 获得的份额或当前编辑值（旧批在册时仍报旧批保存值，设置改动从下一批生效）。
 * 省略量由 `render.truncated` 标注另行承担（先显示找回方式，本组行殿后）。
 * 定位行是锁定原文的路径形态——未证宿主支持从工具卡跨页导航时不造链接。
 *
 * @param {string} lang - 语言档（缺省 'en'）。
 * @param {number} limit - 开批时保存的 maxResultChars 配置值。
 * @returns {string[]} 两行：事实行（含当次上限）＋定位行（路径原文）。
 */
export function resultLimitNotes(lang, limit) {
  return [
    t(lang, 'delivery.resultLimit', { limit }),
    t(lang, 'delivery.resultLimitLocate')
  ];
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
 * 模型可见编号行的整行预算（WAIT-ID-BOUND-01，设计 §2.4）：批次条目的分隔标题、
 * 逐目标状态行与交付状态行中**携带编号的文本行**整体不得超过该字符数。与
 * `delivery.js` 的 `MAX_NOTE_CHARS`（可裁剪说明行预算）同值 200——两常量各自
 * 独立声明（output↔delivery 互不导入，避免循环依赖），数值同步以本注释锚定。
 */
export const MAX_ID_LINE_CHARS = 200;

/**
 * 把编号裁短到给定字符预算内：保首尾、以 `…(+省略量)` 标记中段（省略量＝原始
 * 编号中被省略的字符数，如实标注、不静默截断）。首尾按 6:4 分配剩余空间；
 * 标记长度随省略量位数增长，用迭代适配到恰好入界。
 * @param {string} raw - 原始编号。
 * @param {number} budget - 编号可用预算（≥1）。
 * @returns {string} 裁短后的编号（含省略量标记，总长 ≤ budget）。
 */
function shortenId(raw, budget) {
  // 标记长度假设从小位数起迭代：位数增加导致超界时加一再算，必然收敛
  // （省略量 < raw.length，位数有限）。
  for (let digits = 1; ; digits += 1) {
    const marker = `…(+${'x'.repeat(digits)})`;
    const room = budget - marker.length;
    if (room < 1) {
      // 预算连「首字符＋最短标记」都放不下：保留首字符＋按预算强制截断的标记。
      // 现实模板开销（几十字符）不会走到这档，纯防御。
      return raw.slice(0, 1) + `…(+${raw.length - 1})`.slice(0, Math.max(0, budget - 1));
    }
    const head = Math.max(1, Math.floor(room * 0.6));
    const tail = Math.min(room - head, raw.length - 1 - head);
    const omitted = raw.length - head - tail;
    if (String(omitted).length === digits) {
      return `${raw.slice(0, head)}…(+${omitted})${raw.slice(raw.length - tail)}`;
    }
  }
}

/**
 * 编号行的两遍渲染（WAIT-ID-BOUND-01）：先用**原始编号**按行模板渲染一次，
 * 整行不超 `MAX_ID_LINE_CHARS` 直接采用（短编号零开销、逐字原样）；超限则按
 * 模板开销（整行长−编号长）裁短编号后用**同一模板闭包**重渲染——不引入第三
 * 形态。行内仍可辨识目标；完整编号的恢复入口是结构化字段（`job_id`、
 * `targets[].id` 原样不裁）与宿主 `job_list`，文本行只承担可辨识性。
 * @param {string} id - 原始编号（job_id／agent id）。
 * @param {(id: string) => string} renderLine - 行模板闭包：接收编号、返回整行。
 * @returns {string} 整行 ≤ `MAX_ID_LINE_CHARS` 的渲染结果。
 */
export function boundId(id, renderLine) {
  const raw = typeof id === 'string' ? id : String(id ?? '');
  const line = renderLine(raw);
  if (line.length <= MAX_ID_LINE_CHARS) return line;
  const overhead = line.length - raw.length;
  const idBudget = MAX_ID_LINE_CHARS - overhead;
  if (idBudget < 1) {
    // 模板开销吃满预算：回退为整行强制截断（现实词典模板不会走到这档）。
    return line.slice(0, MAX_ID_LINE_CHARS);
  }
  return renderLine(shortenId(raw, idBudget));
}

/**
 * `boundId` 的定界符便捷形态：`── <编号> ──` 一类分隔标题的统一入口。
 * @param {string} id - 原始编号。
 * @param {string} prefix - 编号前缀（如 `'── '`）。
 * @param {string} suffix - 编号后缀（如 `' ──'`）。
 * @returns {string} 整行 ≤ `MAX_ID_LINE_CHARS` 的分隔标题。
 */
export function boundIdLine(id, prefix, suffix) {
  return boundId(id, (v) => `${prefix}${v}${suffix}`);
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
