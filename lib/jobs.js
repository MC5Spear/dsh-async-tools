/**
 * `async_run` 工具：执行即注册 + 可打断的首次等待（需求 §2.2.1，设计 §3.1）。
 *
 * 执行形态（设计 §3.1）：提权审批 → 注册表准入（触顶时**进程未启动**，按需求
 * §2.2.1 给可读文案与出路）→ `run(job)` 内才启动进程（pwsh starter 先例）→ 首次等待＝
 * 三成员竞速（结算/预算到期/调用取消；任何信号只结束等待不终止命令。提前结束
 * 首次等待的只有作业终态、user 插话、调用取消与预算到期——非目标消息与迟到
 * 作答不提前结束，9.3.1 收紧）。
 * 呈现（需求 §2.2.4/§9.3.4，ECHO-WORKFLOW-01）：注册名称 `label` 恒为调用方
 * 传入的 description、与 `fullCommandEcho` 取值无关——注册名称是界面任务面板与
 * 宿主 `job_list` 共用的紧凑标识，承载原文即随任务列表无界复制、无法计量裁剪
 * 去重；完整命令原文改经批次类交付载体（等待返回／让出返回批次条目、完成
 * 消息条目，lib/delivery.js）附上，服从批次预算与同一领取窗口一次性附上；
 * `progress` 行＝描述，注册时点即任务面板可见。
 *
 * 宿主 API 要点：
 * - workingDirectory：审批之后、准入之前 `await ensure(exec.agent, exec.signal)`
 *   取会话**当前**有效目录（存在性检查与目录失效恢复由宿主侧承担，设计 §3.1），
 *   再按缺省→该目录、相对→以该目录为基、绝对→原样三分解析；ensure 失败或
 *   其后被取消都发生在零注册零启动之时，抛错即诚实拒绝；
 * - shell：`resolve` 保留、`await execute(spec)`，`onExpiry: 'none'` 显式声明
 *   （缺省是 `'kill'`，会让内置到期逻辑杀进程——与需求 §2.2.1「不设置后台命令的
 *   绝对寿命时限」冲突）；execute 另收
 *   **作业私有** signal（prep 窗口 kill）——不是 `exec.signal`
 *   （工具 abort 不得终止命令，需求 §2.2.1）；
 * - jobs：`JobSpec` 形状（`owner` 是 SessionId 且必有；输出经 `output` 拉式源
 *   进环形缓冲，`readOutput` 钩子不在该路径上）；
 * - 通知语义（设计 §2.3）：预算内结算的等待是活 waiter（awaited）→ 不补发；
 *   等待被撤销（uncount）→ 结算时完成通知照发——这是宿主 waiter 的局部行为，
 *   不是本包交付的唯一通道（让出后保活链、等待返回与恢复副本另见设计
 *   §2.3/§2.6）。
 *
 * @module dsh-async-tools/jobs
 */
import { isAbsolute, resolve } from 'node:path';
import { stat } from 'node:fs/promises';
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  ESCALATION_TARGETS, approveEscalation, escalationHintMarker,
  sandboxDenialMarker, validateEscalationArgs
} from '@deepseek-ai/dsh-sandbox';
import { LOG_PREFIX, resolveYield } from './config.js';
import { buildToolText, isPresetBound } from './descriptions.js';
import { ledger, clampNote, terminalFacts, projectBatchEntry, firstWaitDeferredNote } from './delivery.js';
import { classifyWake, preexistingWakeMessage, watchWakeSignal } from './interrupts.js';
import { escapeLogValue, truncate, omittedMiddle, yieldNote, boundIdLine, resultLimitNotes } from './output.js';
import { emitLifecycleNotice } from './notice.js';
import { silentFailureNotes } from './silent-failure.js';
import { t } from './text.js';

/** startRefused 详情进模型侧的单行截断上限（需求 §6.2；完整原文进操作者日志）。 */
const REGISTER_DETAIL_LIMIT = 500;

/**
 * 严格加宽梯（宿主 `dsh-sandbox/lib/index.js:30-33` 的 `WIDER_MODES` 同表；
 * 除锚定宿主源码行号外，这里保留符号名以承接对它的引用）。需求 §6.1 要求非严格加宽
 * 一律在进程启动前可读拒绝；宿主助手对**同级**免审批直接放行（`:101` 早退），
 * 与本包口径不同——因此同级判定在本包委托宿主之前先做，不依赖宿主助手的差异行为。
 */
const WIDER_MODES = {
  'read-only': ['workspace-write', 'danger-full-access'],
  'workspace-write': ['danger-full-access']
};

/**
 * 防护归属的现值判定（需求 §6.3 作用域＋9.4 绑定名单，设计 §6.2 归属判定）：
 * 开关开（config 视图现读）且**会话实际预设 ∈ 当场绑定名单**才产生防护内容。
 * 实际预设经 `sessions.get(主体 id)` → `sessionProjections.stateOf(session,
 * 'agentPreset')` 现读（与纪律组稿/接管判定同一条同步读取路径）；任一跳缺席、
 * 抛错、会话预设不在名单，一律 null（失效安全方向＝防护关）。**不读
 * `owningPreset`**（需求 9.4.1：自建预设无须补改行声明即生效；同一工具实现被
 * 多预设复用时，未选预设的会话因按会话预设匹配而天然隔离）——`owningPreset`
 * 保留为行身份字段（组合文件用），不参与行为判定。
 *
 * @param {object} ctx - cordis 上下文。
 * @param {object} config - 生效配置（活视图）。
 * @param {string} subjectId - 调用主体（agent id；后台结算路径传作业 owner）。
 * @returns {string|null} 匹配的会话实际预设 id；防护关闭或未命中名单为 null。
 */
export function guardPresetFor(ctx, config, subjectId) {
  if (config.silentFailureGuard !== true) return null;
  let preset;
  try {
    const session = ctx.get('sessions')?.get?.(subjectId);
    if (session === undefined || session === null) return null;
    preset = ctx.sessionProjections?.stateOf?.(session, 'agentPreset');
  } catch {
    return null;
  }
  return typeof preset === 'string' && isPresetBound(config, preset) ? preset : null;
}

/**
 * 用宿主给出的会话当前有效目录解析本次 workdir（与内置 pwsh 同一规则：
 * 缺省→会话目录、相对→按其解析、绝对→原样）。
 *
 * `cwd` 来自 `workingDirectory.ensure`（设计 §3.1），不是会话头里的初始目录：
 * 会话内切目录后 ensure 返回新目录，投影直读做不到这一点，也不是有效性检查。
 *
 * @param {string | undefined} modelWorkdir - 模型传入的 workdir（可缺省）。
 * @param {string | undefined} cwd - 宿主 ensure 返回的会话当前有效目录。
 * @returns {string | undefined} 本次传给 shell.resolve 的 workdir。
 */
function resolveWorkdir(modelWorkdir, cwd) {
  if (modelWorkdir === undefined) return cwd;
  if (cwd !== undefined && !isAbsolute(modelWorkdir)) return resolve(cwd, modelWorkdir);
  return modelWorkdir;
}

/**
 * 增量累加器：`proc.readOutput()` 返回的是 `{ delta, lossy, stdoutSpillPath, stderrSpillPath }`
 * 形状的**增量**读（`ShellProcessRead` 形状，`types.d.ts:161-170`），
 * 不是字符串。累加得到的全量用于**完成分支**的输出与沙箱/落盘标记。
 *
 * 作业侧的输出不走这个累加器——`JobSpec.output` 挂的是
 * `proc.observed` 的非消费偏移读（互不抢字节，`dsh-shell/lib/types/types.d.ts:197-203`），
 * 注册表按自己的节奏泵进环形缓冲。累加器只服务"本次调用内完成"的路径。
 *
 * `lossy` 必须显式呈现：dsh 会在内存里丢弃超限输出并给出 spill 路径，
 * 静默丢弃字节比丢失全部输出更具误导性。**spill 路径也必须留住**——
 * 只说"输出被丢了"而不给出磁盘落点，模型没有任何办法把它找回来。
 */
function createCollector(proc) {
  let text = '';
  let lossy = false;
  // drain 自身的两类静默截断也置丢失旗标——读异常（`readOutput` 抛）与
  // 守卫触顶（`guard` 上界，极端输出量下循环让位）。它们与宿主的 `read.lossy`
  // 同性质（"更早/更多的字节没能进结果"），结算时必须给模型可见的丢失标记，
  // 出口走既有的 `isLossy()`（`jobOutcome` / `completedResult` 的 lossy 拼接自动吃到）。
  let drainLossy = false;
  let stdoutSpillPath;
  let stderrSpillPath;
  return {
    /**
     * 抽干当前可读的增量：反复读直到某次不再产出新内容。
     * 单次读只拿一个分块，只读一次会丢输出。
     */
    drain() {
      for (let guard = 0; guard < 10000; guard++) {
        let read;
        try {
          read = proc.readOutput?.();
        } catch {
          drainLossy = true;
          return;
        }
        if (read === undefined || read === null) return;
        if (typeof read === 'object') {
          if (typeof read.stdoutSpillPath === 'string' && read.stdoutSpillPath.length > 0) {
            stdoutSpillPath = read.stdoutSpillPath;
          }
          if (typeof read.stderrSpillPath === 'string' && read.stderrSpillPath.length > 0) {
            stderrSpillPath = read.stderrSpillPath;
          }
        }
        const delta = typeof read.delta === 'string' ? read.delta : typeof read === 'string' ? read : '';
        if (read.lossy === true) lossy = true;
        if (delta.length === 0) return;
        text += delta;
      }
      // 守卫触顶：还有可读字节但本轮让位（防止单次调用吞掉整个事件循环）。
      drainLossy = true;
    },
    /** 当前已累加的全量文本。 */
    text: () => text,
    /** 是否发生过内存丢弃（宿主环形丢弃或本侧 drain 截断）。 */
    isLossy: () => lossy || drainLossy,
    /** 已见过的输出落盘路径（没有则为空对象）。 */
    spill: () => ({
      ...(stdoutSpillPath === undefined ? {} : { stdoutSpillPath }),
      ...(stderrSpillPath === undefined ? {} : { stderrSpillPath })
    })
  };
}

/**
 * spill 提示句：区分"丢了但有落点"和"丢了且没有落点"。
 * 没有落点时**必须**说清楚，不能让模型以为磁盘上一定还有一份。
 * 文案取自双语表（`config.agentLang`）。
 */
function spillNote(collector, lang) {
  const paths = spillPaths(collector);
  if (paths.length === 0) {
    return t(lang, 'render.spillNone');
  }
  return t(lang, 'render.spillDisk', { paths: paths.join('; ') });
}

/**
 * 每个 UTF-16 代码单元按 UTF-8 计的换算上界（字节）。
 *
 * 把"字符预算"换算成 `JobSpec.outputLimitBytes` 期望的"字节预算"（该字段名与用法
 * 都是字节，`dsh-jobs/lib/types/types.d.ts:130-134`）。预算 `maxResultChars` 的
 * 计量口径是 `String.length`——UTF-16 代码单元数（`truncate` 的比较与切片同用
 * 该口径）；任何 JS 字符串的 UTF-8 字节数都不超过「码元数 × 3」：BMP 字符一个
 * 码元至多 3 字节（3 字节区覆盖全部常用汉字），增广平面字符（emoji 等）在 JS 里
 * 占 2 个码元、UTF-8 至多 4 字节，摊到每码元至多 2 字节。取 3 即安全上界；
 * 方向上也安全：给宽只是少截一点通知文本，给窄会把通知腰斩。
 */
const BYTES_PER_WORST_CHAR = 3;

/** 落点列表（`stdout: <路径>` / `stderr: <路径>`），没有则为空数组。 */
function spillPaths(collector) {
  const spill = collector.spill();
  return [
    spill.stdoutSpillPath === undefined ? undefined : `stdout: ${spill.stdoutSpillPath}`,
    spill.stderrSpillPath === undefined ? undefined : `stderr: ${spill.stderrSpillPath}`
  ].filter((line) => line !== undefined);
}

/**
 * 沙箱事实的标记行：拒绝时产出**拒绝标记**，并在组合声明了提权字段时
 * 追加**同轮提示**。
 *
 * ## 为什么必须有这个（需求 §6.1）
 *
 * 缺少时，`async_run` 的结果里**既没有沙箱标记、也没有提权提示**，而内置 `pwsh` 同等
 * 情形下两者都有。后果不是"少一行字"：模型看不到任何可自纠的线索，于是会
 * 换着法子瞎试（重跑、加管道、改 `2>&1`），而真正该做的是**原样重试一次并带上提权参数**。
 *
 * 提示只在 `escalationModes` 非空时给出——没有沙箱执行器时没有可提权的目标，
 * 提示会把人引向一条走不通的路（与 `pwsh` 同口径，`dsh-tool-pwsh:72`）。
 *
 * @param {object} proc - shell 句柄（`sandbox` 是"受约束进程结算后才盖章"的事实）。
 * @param {string[]} escalationModes - 本组合声明的提权目标。
 * @returns {string[]} 标记行（可能为空）。
 */
function sandboxMarkers(proc, escalationModes) {
  const sandbox = proc?.sandbox;
  if (sandbox?.denied !== true) return [];
  const markers = [sandboxDenialMarker(sandbox.mode)];
  if (escalationModes.length > 0) markers.push(escalationHintMarker('command'));
  return markers;
}

/**
 * 把 shell 句柄投影成完成结果。
 *
 * @param {object} silent - 静默失败防线（需求 §6.3）的判定输入：`command`（命令文本）、`escalated`
 *   （本次是否走获批提权）、`guard`（开关现值）。缺省 = 防线不存在（关）。
 * @param {number} [batchLimit] - 开批时保存的 maxResultChars 原值
 *   （COPY-RESULT-LOCATION-01，需求 5.7.10）：首等直付被份额裁剪时说明行报
 *   本值（预算计算基数）——不取份额或当前编辑值；缺席（非首等路径）时按
 *   `maxResultChars` 现值等同处理（同一计算基数）。
 * @param {string} [jobId] - 作业编号（WAIT-S01）：在场且真被裁剪时随结果附
 *   `job_id` 与一行续取说明——省略的中段已交账本缓冲，按编号零等待即可领取；
 *   缺席时不造句柄（非首等路径没有编号可给）。
 */
function completedResult(proc, collector, maxResultChars, escalationModes = [], lang = 'en', silent = {}, batchLimit = maxResultChars, jobId = undefined) {
  const cut = truncate(collector.text(), maxResultChars, lang);
  // 沙箱标记与落盘提示都写进 `note`——模型只看得见 `render` 的输出，
  // 结构化 `value` 不进模型上下文。
  //
  // **没有内容时不能写 `note: ''`**：本文件对可空字段的口径是"没值就不写这个键"
  // （`exit_code` / `signal` 同上）。静默失败 note 同守此口径（需求 §6.3）：拼在
  // spill 标记与沙箱标记**之后**（与沙箱标记同位），空数组拼入 = 键不出现。
  const notes = [
    spillNoteIfLossy(collector, lang),
    ...sandboxMarkers(proc, escalationModes),
    ...silentFailureNotes({
      proc, collector,
      command: silent.command,
      exitCode: proc.exitCode,
      escalated: silent.escalated,
      escalationModes,
      guard: silent.guard,
      lang
    })
  ]
    .filter((line) => line !== '');
  // 结果字符上限说明两行（COPY-RESULT-LOCATION-01）：仅在真被裁剪时附上，
  // 值取开批保存的基数（batchLimit）——置于找回线索（spill 行）之后；锁定
  // 原文不裁剪、原样两行。
  if (cut.truncated && Number.isFinite(Number(batchLimit))) {
    notes.push(...resultLimitNotes(lang, Number(batchLimit)));
  }
  // WAIT-S01：真被裁剪且有编号时随结果附句柄与续取说明——省略的中段已交账本
  // 缓冲（pendingTail），按编号零等待即可领取；没有编号（防御形态）不造句柄。
  const truncatedWithJob = cut.truncated && typeof jobId === 'string' && jobId !== '';
  if (truncatedWithJob) notes.push(t(lang, 'render.truncatedFollowup', { jobId }));
  return {
    status: 'completed',
    ...(truncatedWithJob ? { job_id: jobId } : {}),
    // `exit_code` 与 `signal` 只在**真的是该类型**时才出现。
    //
    // `output.schema` 的 DSL 里 `type` 只接受**单个**类型串，写不出"可空"：
    // 若无条件写 `exit_code: proc.exitCode ?? null` 与 `signal: proc.signal ?? null`，
    // 而两者声明成 `{type:'number'}` / `{type:'string'}`，完成分支会**永远匹配 0 支**，
    // 宿主抛
    //   tool "async_run" returned invalid output: "value" must match exactly one oneOf branch (matched 0)
    // 也就是**任何没让出的 `async_run` 调用都会直接失败**。
    // 做法是"没值就不写这个键"——该 DSL 里属性
    // 默认可选，只有 `required: true` 的必须出现（设计 §3.1：返回结构保持可校验）。
    ...(typeof proc.exitCode === 'number' ? { exit_code: proc.exitCode } : {}),
    ...(typeof proc.signal === 'string' ? { signal: proc.signal } : {}),
    output: cut.text,
    truncated: cut.truncated,
    ...(notes.length === 0 ? {} : { note: notes.join('\n') })
  };
}

/** 内存丢弃或宿主报告落盘时的提示行；既没丢、宿主也没报路径就没有这一行。 */
function spillNoteIfLossy(collector, lang) {
  return collector.isLossy() || spillPaths(collector).length > 0 ? spillNote(collector, lang) : '';
}

/**
 * 完成分支要追加的**退出状态标记**，与内置 `pwsh` / `bash` 同一口径。
 *
 * | 情形 | 标记 |
 * |---|---|
 * | 干净退出（0、无信号） | **不产生标记**（与内置一致：成功不该有噪声） |
 * | 非零退出 | `[exit code: N]` |
 * | 信号杀死 | `[killed by signal: X]` |
 *
 * ## 为什么必须在这里产出（而不是只放在结构化 `value` 里）
 *
 * **模型只看得见 `output.render` 的输出**：`dsh-tools` 的 `createSuccessResult`
 * 用它的结果构造模型消息（`dsh-tools/lib/index.js:3637-3648`，render 调用 :3644，
 * `value` 与 `content` 分离），结构化 `value` 不进模型上下文。
 * 完成分支若只发 `output`，模型拿到一段文本、**无从判断命令是成功还是失败**——
 * 而内置 `pwsh` 同等情形下会给出 `[exit code: 1]`。真实结局必须产在 render 文本里
 * （需求 §2.2.3：非零退出和信号终止在模型可见文本中给出真实标记）。
 *
 * @param {object} value - 完成分支的结构化返回值。
 * @returns {string} 标记行（没有则空串）。
 */
function exitStatusMarker(value, lang) {
  if (typeof value.signal === 'string') return t(lang, 'render.killedBySignal', { signal: value.signal });
  if (typeof value.exit_code === 'number' && value.exit_code !== 0) {
    return t(lang, 'render.exitCode', { code: value.exit_code });
  }
  return '';
}

/**
 * 把 shell 句柄投影成作业结局（`JobHooks.done` 的解析值，宿主 `JobOutcome` 形状）。
 *
 * @param {object} silent - 静默失败防线判定输入（`command` / `escalated` / `guard`）。
 *   `guard` 由调用方（`startForegroundJob` 的 done 钩子）在**结算时刻**现读——
 *   开关语义是"下一次生效"，结算读 = 与下一次调用同批；`lang` 则冻结于注册时刻
 *   （两者的时点差是有意选择，设计 §6.2）。
 * @param {number} [maxResultChars] - killed 分支携带部分输出时的截断上限
 *   （缺省 12000 与配置默认一致，正式调用两处都显式传活配置）。
 */
function jobOutcome(proc, collector, escalationModes = [], lang = 'en', silent = {}, maxResultChars = 12000) {
  if (proc.status === 'killed') {
    // killed 分支与 completed 同款的两件事——丢失标记（drain 读失败/守卫
    // 触顶/宿主环形丢弃，旗标出口在这）与**部分输出**（让出窗口
    // 内已收到的字节进 `output`，与前台 completed 路径的信息量等齐；已注册路径
    // 完整输出仍走 `async_wait` 的 `jobs.read` 路径）。output schema 的 killed
    // 支因此可选携带 output/truncated。
    const paths = spillPaths(collector);
    const lossy = collector.isLossy()
      ? ` (${t(lang, 'detail.lossy')}${paths.length === 0 ? t(lang, 'detail.lossyNone') : t(lang, 'detail.lossyAt', { paths: paths.join('; ') })})`
      : '';
    const spillHint = spillHintLine(collector, paths, lang);
    // WAIT-FAILED-OUTPUT-01：既无信号也无退出码＝进程没有启动（宿主 spawn 被拒
    // 时把 status 置 killed、stderr 换成它自己的注记）。结局首行给可读原因——
    // 只靠 output 里的宿主注记原文，模型与用户都看不出"命令根本没有跑起来"。
    const notStarted = !proc.signal && !Number.isInteger(proc.exitCode);
    const detail = [
      ...(notStarted ? [t(lang, 'detail.notStarted') + '\n'] : []),
      ...(proc.signal ? [t(lang, 'detail.signal', { signal: proc.signal })] : []),
      ...(lossy === '' ? [] : [lossy.trim()])
    ].join('');
    const raw = collector.text();
    // 有文才带 output/truncated——"没值就不写这个键"是本文件对可空字段的口径。
    const cut = raw.length === 0 ? undefined : truncate(raw, maxResultChars, lang);
    return {
      status: 'killed',
      ...(detail === '' && spillHint === '' ? {} : { detail: detail === '' ? spillHint : `${detail}\n${spillHint}` }),
      ...(cut === undefined ? {} : { output: cut.text, truncated: cut.truncated })
    };
  }
  // 作业结局里也要给落点：`async_wait` 的终态分支把 `detail` 原样交给模型，
  // 只说"输出被丢了"而不给路径，等于让模型丢掉找回输出的唯一线索。
  const paths = spillPaths(collector);
  const lossy = collector.isLossy()
    ? ` (${t(lang, 'detail.lossy')}${paths.length === 0 ? t(lang, 'detail.lossyNone') : t(lang, 'detail.lossyAt', { paths: paths.join('; ') })})`
    : '';
  // 未丢但宿主报了落盘路径 → 独立一行转述（spillHintLine，RA-SPILL-PATH）。
  const spillHint = spillHintLine(collector, paths, lang);
  // 沙箱标记也要跟着作业结局走：让出之后的命令**同样**可能被沙箱拒绝，
  // 而那时模型是通过 `async_wait` 读到结果的（需求 §6.1）。
  const markers = sandboxMarkers(proc, escalationModes);
  // 静默失败 note 行拼在 detail 尾部（与前台出口同位语义，需求 §6.3）。
  const silentLines = silentFailureNotes({
    proc, collector,
    command: silent.command,
    exitCode: proc.exitCode,
    escalated: silent.escalated,
    escalationModes,
    guard: silent.guard,
    lang
  });
  // 退出码标记与前台同一条规则（`exitStatusMarker`，需求 §2.2.3「首次返回和后台
  // 取回两条路径一致」）：正常退出不加标记（成功由"无失败标记"表达，与内置
  // pwsh 同口径）；非零退出才给真实标记。lossy 括注拼在退出码行尾（无退出码
  // 行时单独成行——它以 " (" 开头，本就是行尾追加形）。
  const exitMarker = typeof proc.exitCode === 'number' && proc.exitCode !== 0
    ? t(lang, 'detail.exitCode', { code: proc.exitCode })
    : '';
  const exitLine = `${exitMarker}${lossy}`;
  return {
    status: 'completed',
    detail: [
      ...(exitLine === '' ? [] : [exitLine]),
      ...markers,
      ...(spillHint === '' ? [] : [spillHint]),
      ...silentLines
    ].join('\n')
  };
}

/**
 * 未丢但宿主报告了落盘路径时的独立转述行（RA-SPILL-PATH，与首次直付的口径保持一致）：
 * 宿主 shell 收集器（dsh-subprocess-local `OutputCollector.readFrom`）的
 * `spillPath` 与 `lossy` 是两个独立条件——首个溢出块就开落盘文件（此后每次
 * 读都带 `spillPath`），`lossy` 只说明「本次读的偏移已滑出内存尾窗」。消费式
 * 读取（本包 drain）跟得紧时本侧从未 lossy、全量都在手，落盘文件却仍在场：
 * 结果被 `maxResultChars` 截断时它就是完整输出的找回线索。与三载体
 * （统一等待出口／批次投影／完成消息，delivery.js `entryNoteLines`）的口径
 * 保持一致——留存线索不按 lossy 筛选，行内只转述宿主报告的位置（`render.spillPaths`）。
 * 丢过（isLossy）时路径已进 lossy 括注（`detail.lossyAt`），不重复出这行。
 */
function spillHintLine(collector, paths, lang) {
  return collector.isLossy() || paths.length === 0
    ? ''
    : t(lang, 'render.spillPaths', { paths: paths.join('; ') });
}

/** 失败时刻核实解析目录的四分结论键（设计 §3.1）：ENOENT／ENOTDIR → 不存在；
 * stat 成功且是目录 → 存在（失败另有原因）；stat 成功但不是目录 → 路径已存在
 * 但不是目录；其余核实失败 → 不确定。结论一律以 stat 核实为准，不解析错误
 * 文本猜原因（spawn ENOENT 也来自可执行体缺席或权限）。 */
async function workdirVerdictKey(resolved) {
  return stat(resolved).then(
    (stats) => (stats.isDirectory() ? 'error.workdirPrepExists' : 'error.workdirPrepNotDirectory'),
    (statError) => {
      const code = statError?.code;
      return code === 'ENOENT' || code === 'ENOTDIR'
        ? 'error.workdirPrepMissing'
        : 'error.workdirPrepUnverified';
    }
  );
}

/** 五要素诊断文本（请求原值／解析绝对路径／会话当前目录／核实结论／出路）——
 * 两个触发形态共用；原错由调用方按形态另行处理：拒绝形态独立拼接在尾行，
 * killed 形态已在输出中、不重复拼接。 */
function workdirDiagnosisText(lang, workdirInfo, verdictKey) {
  return t(lang, 'error.workdirPrep', {
    requested: workdirInfo.requested,
    resolved: workdirInfo.resolved,
    cwd: workdirInfo.cwd,
    verdict: t(lang, verdictKey),
    action: t(lang, 'error.workdirPrepAction')
  });
}

/**
 * 显式 workdir 的 shell 准备失败诊断（设计 §3.1，拒绝形态）：失败时刻按四分
 * 结论核实解析目录——ENOENT／ENOTDIR 才断言「目录不存在」，stat 成功且是目录
 * 则明示原因在别处，stat 成功但不是目录则明示「路径已存在但不是目录」，
 * 核实不了保持不确定（不把一切 ENOENT 断言为目录缺失：Node 的 spawn ENOENT
 * 也来自可执行体缺席或权限）。真实原错以原文独立拼接在诊断之后，不进占位
 * 模板；诊断不改终态、不切换目录执行。killed 触发形态经
 * `attachWorkdirKilledDiagnosis` 共用同一套核实结论与要素。
 * @param {string} lang - 语言档。
 * @param {{requested: string, resolved: string, cwd: string}} workdirInfo -
 *   请求的 workdir 原值、按会话当前目录解析后的绝对路径、会话当前目录。
 * @param {unknown} error - shell 准备抛出的原始错误。
 * @returns {Promise<Error>} 带诊断文本的错误（原错 message 独立拼接在尾行）。
 */
async function workdirPrepError(lang, workdirInfo, error) {
  const verdictKey = await workdirVerdictKey(workdirInfo.resolved);
  const raw = error instanceof Error ? error.message : String(error);
  return new Error(`${workdirDiagnosisText(lang, workdirInfo, verdictKey)}\n${raw}`);
}

/** 宿主本地 shell 执行器的「进程未上报结局」注记前缀（`@deepseek-ai/dsh-pwsh-local`
 * 与 `@deepseek-ai/dsh-bash-local` 同款契约）：spawn 失败（如 cwd 缺失导致 spawn
 * ENOENT）时 execute 照常 resolve 出进程句柄、句柄以 killed 结算（退出码与信号
 * 皆 null），整条观测 stderr 流被替换为该前缀打头的宿主注记。检测信号只认
 * 「宿主注记前缀在输出中＋无退出码无信号」的组合——真实 kill 与 spawn 窗口显式取消
 * 都不带注记，不命中。 */
const PROVIDER_FAILURE_NOTE = 'subprocess failed before reporting an outcome';

/**
 * killed 结局的显式 workdir 诊断后处理（设计 §3.1 的 killed 触发形态）：命中
 * 「未上报结局」契约形态时附加与拒绝形态同一套 stat 核实诊断；保留 killed
 * 真实状态与宿主原错原文（注记已在输出中，诊断不重复拼接原错；渲染时 detail
 * 在前、输出在后）。不命中（真实 kill、显式取消、缺省 workdir、非 killed）
 * 原样返回。异步来自 stat 核实；两条出口（注册表 done 钩子／首次等待的
 * settleNow）都经它后处理，async execute 展平返回的 Promise。
 * @param {object} outcome - `jobOutcome` 的结算产物。
 * @param {object} proc - 进程句柄（终态 exitCode／signal 已定）。
 * @param {object} collector - 输出累加器（已 drain）。
 * @param {string} lang - 语言档。
 * @param {{requested: string, resolved: string, cwd: string}} workdirInfo - 诊断要素输入。
 * @returns {Promise<object>} 原样或附诊断的结算产物。
 */
async function attachWorkdirKilledDiagnosis(outcome, proc, collector, lang, workdirInfo) {
  if (workdirInfo === undefined || outcome?.status !== 'killed') return outcome;
  if (proc.exitCode != null || proc.signal != null) return outcome;
  if (!collector.text().includes(PROVIDER_FAILURE_NOTE)) return outcome;
  const verdictKey = await workdirVerdictKey(workdirInfo.resolved);
  const text = workdirDiagnosisText(lang, workdirInfo, verdictKey);
  return {
    ...outcome,
    detail: outcome.detail === undefined ? text : `${outcome.detail}\n${text}`
  };
}

/**
 * **执行即注册**（设计 §3.1）：准入通过后才启动进程的注册（宿主
 * `JobSpec` 形态）。宿主先做准入（`dsh-jobs-local/lib/index.js:419` 触顶 throw
 * 在 `:439` `spec.run(handle)` 之前），再同步回调 `run(job)`；进程在
 * `run` 内、准入之后才发起——与内置 `pwsh` 的 starter 先例一致。
 *
 * ## 形态要点
 *
 * 1. **`label` 恒为 `description`**（需求 §2.2.4，ECHO-WORKFLOW-01 与
 *    `fullCommandEcho` 解耦）：注册名称是界面任务面板与宿主 `job_list` 共用的
 *    紧凑标识，开关两态取同一值——原文经批次类交付载体附上（lib/delivery.js，
 *    批次预算与一次性附上在装配层生效），不经任务列表复制。**`progress` 行恒写
 *    `description`**（`run(job)` 内一次写入，结算由宿主清除）——注册时点即
 *    任务面板可见（需求 §2.2.1）。
 * 2. **`owner` 是 SessionId**且**必有**——无 agent 语境在工具入口就被
 *    拒绝（无主作业不发完成通知，恢复通道断裂——需求 §2.2.1）。
 * 3. **输出走 `output` 拉式源，惰性取 `proc`**：注册先于进程启动，注册表泵
 *    可能先于 `execute` resolve——`proc` 未到位时读返回空增量
 *    （`nextOffset = from`，游标不动），注册表按自身节奏再泵。
 *    `proc` 到位后直读 `proc.observed`。
 * 4. **作业私有的 prep 窗口 cancel**：`execute` 收
 *    `controller.signal`（**不是** `exec.signal`——工具 abort 不得终止命令，
 *    需求 §2.2.1）；`cancel` 先 `controller.abort` 再 `proc?.kill()`，execute 未
 *    resolve 时 spawn 前中止（pwsh `processJob` 先例，
 *    `dsh-tool-pwsh/lib/index.js:100-126`）；done 链把「aborted 且 proc 未
 *    到位」归类为 `killed`——job_kill / owner teardown 在 prep 窗口不丢请求。
 * 5. **结算通知语义**（设计 §2.3）：`done` 由注册表耦合结算；预算内结算的
 *    等待是活 waiter（awaited）→ 不补发；等待被撤销（uncount）→ 结算时照发。
 *
 * @param {object} ctx - cordis 上下文。
 * @param {object} p - 参数。
 * @param {object} p.config - 生效配置（jobKind / maxResultChars / agentLang / silentFailureGuard）。
 * @param {string} p.owner - 调用会话的 SessionId（必有）。
 * @param {string} p.command - 命令文本（注册时点存入账本供批次回显 + 静默失败防线判定输入；不进 label）。
 * @param {string} p.description - 命令描述（progress 行）。
 * @param {object} p.spec - `ctx.shell.resolve` 的产物（本函数在其上并入私有 signal）。
 * @param {string[]} [p.escalationModes] - 本组合声明的提权目标（沙箱拒绝时给不给同轮提示）。
 * @param {boolean} [p.escalated] - 本次是否走获批提权（提权跑的死法归提权语境）。
 * @param {{requested: string, resolved: string, cwd: string}} [p.workdirInfo] -
 *   显式 workdir 的诊断输入（请求原值／解析绝对路径／会话当前目录）；缺省
 *   workdir 不传，准备失败原样上抛（设计 §3.1）。
 * @returns {{ jobId: string, state: () => { proc?: object, procError?: unknown, collector?: object } }}
 *   作业 id 与进程槽位的惰性读取口（首次等待各分支要用）。
 * @throws {Error} 准入拒绝（触顶等）→ 可读可行动的 `error.startRefused`
 *   （此时**进程未启动**——没有可取消的东西，文案不得再说"命令在跑"）。
 */
export function startForegroundJob(ctx, {
  config, owner, command, description, spec, escalationModes = [], escalated,
  workdirInfo
}) {
  const lang = config.agentLang;
  let proc;
  let procError;
  let collector;
  /** 首个准备失败诊断（同一次失败只构造一份）：首次等待的重抛出口与注册表
   * 的 failed detail 出口（done 拒绝）共用同一文本——两条路径一致（设计 §3.1）。
   * 诊断 Promise 就绪时同步换入槽位；注册表结算晚于 done 链的 throw，settleNow
   * 读到的已是同一文本。仅显式提供 workdir 时启用，缺省目录无新信息。 */
  let prepDiagPromise;
  const prepFailureError = (error) => {
    if (workdirInfo === undefined) return Promise.resolve(error);
    if (prepDiagPromise === undefined) {
      prepDiagPromise = workdirPrepError(lang, workdirInfo, error);
      prepDiagPromise.then((wrapped) => { procError = wrapped; }, () => {});
    }
    return prepDiagPromise;
  };
  const controller = new AbortController();
  /** `proc` 未到位时的空增量读（游标不动，注册表下轮再泵）。 */
  const lazyRead = (channel, from) => {
    const observed = proc?.observed?.[channel];
    return observed === undefined
      ? { text: '', nextOffset: from, lossy: false }
      : observed.readFrom(from);
  };
  let jobId;
  try {
    // ownStart 守卫（§2.3 事件登记防串账，SOL-REQ-01）：`registered` 事件在
    // start() 内同步发出、先于 noteJobStarted——主体 ctx 上的外来作业订阅会
    // 把它当外来作业入账。计数让订阅处理跳过本包自己的 start（登记由下方
    // 工具路径接管）；finally 保证异常出口同样归零。
    ledger.beginOwnJobStart();
    try {
      jobId = ctx.jobs.start({
      kind: config.jobKind,
      // label 恒为 description（ECHO-WORKFLOW-01，需求 2.2.4/9.3.4）：注册
      // 名称与回显开关解耦——label 是界面任务面板与宿主 `job_list` 共用的
      // 紧凑标识，承载命令原文即随任务列表无界进入模型、无法计量裁剪去重；
      // 原文经批次类交付载体附上（noteJobStarted 存入账本，装配层定值）。
      // 界面原始命令记录（含调用卡片）不受开关控制。
      label: description,
      owner,
      // 字段名里的量纲是**字节**，而配置预算按 `String.length` 计量
      // （UTF-16 代码单元数，`maxResultChars`）。换算取 `× 3`——每码元
      // UTF-8 字节数的安全上界（理由见 `BYTES_PER_WORST_CHAR` 的说明）。
      // 这个字段只影响**通知文本**的截断，给窄会让模型拿到被腰斩的通知。
      // 宿主要求该值为正安全整数——`maxResultChars` 的 schema 层
      // `.step(1)`＋`.min(1)` 已保证正整数（需求 §5.2），此处不再重复校验。
      outputLimitBytes: config.maxResultChars * BYTES_PER_WORST_CHAR,
      // 输出拉式源（惰性取 proc，理由见函数头第 3 条）。
      output: [
        { channel: 'stdout', read: (from) => lazyRead('stdout', from) },
        { channel: 'stderr', read: (from) => lazyRead('stderr', from) }
      ],
      run: (job) => {
        // 描述进 progress 行（活动期可见，结算由宿主清除）。
        job.updateProgress(description);
        // 进程在这里（准入之后）才发起；作业私有 signal 承载 prep 窗口的 kill。
        const procPromise = ctx.shell.execute({ ...spec, signal: controller.signal });
        // 槽位赋值走独立链（done 链不能承担"槽位尚未赋值"的竞态）。显式
        // workdir 时同步启动失败诊断的构造，让槽位在诊断就绪时换入包装。
        procPromise.then(
          (p) => { proc = p; collector = createCollector(p); },
          (error) => { procError = error; prepFailureError(error); }
        );
        return {
          cancel: (reason) => {
            // 幂等（pwsh `processJob` 同款）：二次 cancel 直接返回。
            if (controller.signal.aborted) return;
            controller.abort(reason);
            try { proc?.kill(); } catch { /* 已退出 */ }
          },
          // `done` 不搬运输出（注册表自己 drain 拉式源）；这里 drain 一次累加器
          // 只为让 `jobOutcome` 的 lossy/spill 标记吃到进程咽气前的最后一批增量。
          // `proc.done` 宿主侧**从不 reject**；execute 的拒绝按 prep 窗口规则分类。
          // guard 在**结算时刻**现读 `config.silentFailureGuard`（config 是活视图）。
          done: procPromise.then(
            (p) => Promise.resolve(p.done).then(async () => {
              collector.drain();
              const outcome = jobOutcome(p, collector, escalationModes, lang, {
                command,
                escalated,
                // 后台结算路径的防护作用域（需求 §6.3＋9.4）：主体＝作业 owner。
                guard: guardPresetFor(ctx, config, owner) !== null
              }, config.maxResultChars);
              // killed 触发形态的 workdir 诊断后处理（设计 §3.1）：done 钩子本就
              // 返回 Promise，异步核实并入其链。
              return attachWorkdirKilledDiagnosis(outcome, p, collector, lang, workdirInfo);
            }),
            (error) => {
              // prep 窗口被 kill：spawn 前中止 → killed（pwsh `:118-122` 同款），
              // 不套 workdir 诊断（设计 §3.1）；其余预备失败 → 抛给注册表转
              // failed——显式 workdir 时换成带诊断的同一文本，后台读取的
              // detail 与首次等待的重抛（procError 槽位）一致。
              if (controller.signal.aborted && proc === undefined) {
                return {
                  status: 'killed',
                  detail: error instanceof Error ? error.message : String(error)
                };
              }
              if (workdirInfo !== undefined) {
                return prepFailureError(error).then((diag) => { throw diag; });
              }
              throw error;
            }
          )
        };
      }
      });
    } finally {
      ledger.endOwnJobStart();
    }
  } catch (error) {
    // 准入失败必须**可读、可行动**（需求 §2.2.1：说明生效上限、存活作业和出路），
    // 而不是甩宿主原文。
    // 此刻**进程未启动**——没有可取消的命令，文案按"启动前被拒"口径。
    throw admissionRefusalError(ctx, owner, lang, error);
  }
  return { jobId, state: () => ({ proc, procError, collector }) };
}

/**
 * 准入拒绝的可读错误：宿主原文单行化 + 500 截断进模型侧（需求 §6.2），
 * 完整原文进操作者日志的**双出口**：stderr（进程外唯一可靠出口——cordis
 * logger 只进内存环形缓冲、dsh-base/dsh-web-app 不挂 exporter，见
 * `lib/notice.js` 的论证）＋ logger（宿主侧将来挂了 exporter 也能吃到）。
 * **按实际原因区分**（设计 §3.1）：触顶（宿主容量
 * 报错带 `limit: N` 注记）才给触顶文案——上限、存活作业清单与 kill/等待
 * 出路；其余注册错误（预算换算、宿主校验拒绝等）原样可读上抛，不套触顶
 * 模板——否则模型会按"腾位"指引去 kill 无关作业，而真正的原因并没有
 * 那种出路。
 * @param {object} ctx - cordis 上下文。
 * @param {unknown} owner - 作业 owner（SessionId）。
 * @param {string} lang - 语言档。
 * @param {unknown} error - `ctx.jobs.start` 抛出的错误。
 * @returns {Error} 模型侧错误。
 */
export function admissionRefusalError(ctx, owner, lang, error) {
  const rawDetail = error instanceof Error ? error.message : String(error);
  // 宿主原文可能带换行与超长堆栈——单行化 + 截断后再进模型侧（需求 §6.2）。
  const flat = rawDetail.replace(/[\r\n\t]+/g, ' ');
  const detail = flat.length > REGISTER_DETAIL_LIMIT
    ? `${flat.slice(0, REGISTER_DETAIL_LIMIT)} (+${flat.length - REGISTER_DETAIL_LIMIT})`
    : flat;
  // 完整原文的 stderr 行同样单行化（§6.3：CR/LF/TAB 转义），不因原文多行
  // 产生伪造日志行；logger 出口同款转义（WAIT-F04：宿主原文虽非模型可控字符串，
  // 但 cordis logger 的消费面同样按行呈现——两出口同一纪律，不留半个转义口）。
  emitLifecycleNotice(`${LOG_PREFIX} async_run 注册拒绝（进程启动前）完整原文：${escapeLogValue(rawDetail)}`);
  ctx.logger?.warn?.(`${LOG_PREFIX} start refused before launch (full detail): ${escapeLogValue(rawDetail)}`);
  const limitMatch = /limit:\s*(\d+)/.exec(rawDetail);
  if (limitMatch === null) {
    return new Error(t(lang, 'error.startRefusedPlain', { detail }));
  }
  const alive = listAliveJobs(ctx, owner);
  const limitNote = t(lang, 'error.currentLimit', { limit: limitMatch[1] });
  const aliveNote = alive.length === 0
    ? t(lang, 'error.noLiveJobs')
    : t(lang, 'error.liveJobs', { jobs: alive.join('; ') });
  return new Error(t(lang, 'error.startRefused', { limitNote, detail, aliveNote }));
}

/** 作业是否已经处于终态（`stopping` 是中间态，不算终态——设计 §2.4）。 */
export function isTerminalStatus(status) {
  return status === 'completed' || status === 'killed' || status === 'failed';
}

/**
 * 首次等待（让出窗口）＝三信号竞速（设计 §2.1/§2.2；与 `async_workflow` 共用本实现）。
 *
 * `ctx.jobs.wait` 一个调用承载三个成员：结算（终态 view resolve）、预算到期
 * （running view resolve）、工具 abort（reject "wait aborted"）；user 插话唤醒
 * 经消息订阅并入竞速。
 *
 * **唤醒集合按 9.3.1 收紧**（需求 L682：首次等待以刚创建的作业为目标，采用相同
 * 唤醒条件；非目标通知不提前结束首次等待）：消息订阅传**空目标数组**——只有
 * user 插话命中（interrupted）；notice、转达消息与迟到作答都**不是**本竞速的
 * 成员（迟到作答的专门唤醒分支只作用于统一等待 async_wait，不作用于本让出
 * 窗口——正文留收件箱，随作业结算的完成交付路径交回）。提前结束首次等待的
 * 只有：作业终态（wait 成员）、user 插话（interrupted）、调用取消
 * （waitRejected）、预算到期（wait 成员 running）。
 *
 * 任何信号只结束等待，不终止命令/编排。`yield_ms` 从等待段开始即武装（§2.1）。
 * 先订阅、后扫描（§2.2）：订阅与先到扫描之间没有空窗；先到消息命中时不创建
 * `jobs.wait` waiter（不吞完成通知）。
 *
 * 竞速定局后的两个动作（顺序即语义）：
 * 1. **撤销在先**：raceAbort 一次显式 abort——只摘 waiter，不碰作业。
 *    settle 胜出时这一发是无副作用的冗余 abort；撤销前 settle → 复查见终态走结算路径
 *    （awaited=true，与模型实收结果一致，不补发通知，设计 §2.3）；撤销后
 *    settle → waiter 已摘 → 宿主通知照发（与句柄路径一致）。这是宿主 waiter
 *    的局部行为；本包交付不以它为唯一通道——让出后保活链在册抑制宿主通知、
 *    由完成消息交付正文（设计 §2.3），后续等待返回与恢复副本另承接未确认
 *    内容（§2.6）。
 * 2. **完成优先复查**：撤销后读一次快照（jobs.list 三分），
 *    终态即走结算路径——防模型重复等待，与 wait 工具同一口径。
 *
 * @param {object} ctx - cordis 上下文。
 * @param {object} exec - 工具执行上下文（signal / agent）。
 * @param {string} jobId - 作业 id。
 * @param {number} yieldMs - 首次等待预算（毫秒）。
 * @param {string} owner - 作业 owner（SessionId）。
 * @param {string} lang - 模型侧语言（唤醒摘要空档的回退文案取词用）。
 * @returns {Promise<{winner: object, snapshot: object|null}>} 竞速胜者
 *   （`wait` / `waitRejected` / `interrupted`）与复查快照
 *   （查询失败按不可证处理：null，走句柄路径，通知不丢）。
 */
export async function raceFirstWait(ctx, exec, jobId, yieldMs, owner, lang) {
  const raceAbort = new AbortController();
  const onExecAbort = () => raceAbort.abort(exec.signal?.reason);
  let interrupt = null;
  let execWired = false;
  try {
    // 空目标数组＝纯作业目标（9.3.1）：订阅只放行 user 插话；notice/relay 到达
    // 不产生唤醒（不提前结束首次等待，正文按宿主节奏投递）。
    interrupt = watchWakeSignal(ctx, exec.agent, lang, []);
    const wakeSignal = interrupt.promise.then(() => ({ name: 'interrupted' }));
    if (exec.signal !== undefined) {
      exec.signal.addEventListener('abort', onExecAbort, { once: true });
      execWired = true;
      // 已中止的信号挂监听永不触发。入口关卡到这里的窗口压成零：
      // 挂上监听后立即补一次显式触发（审批未决期间到达的 abort 不能只靠审批服务
      // 尊重 signal）。
      if (exec.signal.aborted) onExecAbort();
    }
    // 先到检查（设计 §2.2，订阅之后）：等待开始前已到达的 user 插话立即交回
    // ——不创建 waiter（不吞完成通知）。先到的非目标消息不命中（空目标过滤）。
    const earlyWake = classifyWake(preexistingWakeMessage(exec.agent, lang, []), lang);
    let winner;
    if (earlyWake !== null && earlyWake.via === 'user') {
      winner = { name: 'interrupted' };
    } else {
      // wait 的第四参是 raceAbort（exec.abort 已转发进它）——竞速定局后
      // 撤销它即可摘掉 waiter（只传 exec.signal 的话插话胜出时无从
      // uncount，完成通知会被吞）。
      const waitMember = Promise.resolve(
        ctx.jobs.wait(jobId, yieldMs, owner, raceAbort.signal)
      ).then(
        (view) => ({ name: 'wait', view }),
        (error) => ({ name: 'waitRejected', error })
      );
      winner = await Promise.race([waitMember, wakeSignal]);
    }

    // 撤销在先——竞速定局后的第一个动作（见函数头 1）。
    raceAbort.abort(new Error('async-tools: yield race concluded'));

    // 完成优先复查（见函数头 2）。
    let snapshot = null;
    try {
      snapshot = ctx.jobs.list(owner).find((job) => job?.id === jobId) ?? null;
    } catch { /* 查询失败按不可证处理：走句柄路径，通知不丢 */ }
    return { winner, snapshot };
  } finally {
    interrupt?.dispose();
    if (execWired) exec.signal.removeEventListener('abort', onExecAbort);
  }
}

/**
 * 列出该 owner 当前**存活**（非终态）的作业，供准入拒绝的错误文案使用。
 *
 * 只读、失败即返回空数组：`ctx.jobs.list()` 抛错时**不能**让"生成错误文案"再抛一个错，
 * 那会把真正的原因（注册失败）盖掉，模型看到的就成了另一个不相干的故障。
 *
 * @param {object} ctx - cordis 上下文。
 * @param {unknown} owner - 作业 owner（SessionId）。
 * @returns {string[]} 形如 `async-command-3 (running, "Sleep 60s")` 的描述。
 */
function listAliveJobs(ctx, owner) {
  try {
    const snapshots = ctx.jobs.list(owner);
    if (!Array.isArray(snapshots)) return [];
    return snapshots
      .filter((snapshot) => !isTerminalStatus(snapshot?.status))
      .map((snapshot) => {
        const label = typeof snapshot.label === 'string' && snapshot.label !== '' ? `, "${snapshot.label}"` : '';
        return `${String(snapshot?.id)} (${String(snapshot?.status)}${label})`;
      });
  } catch {
    return [];
  }
}

/**
 * 构造 `async_run` 工具定义。
 * @param {object} ctx - cordis 上下文。
 * @param {object} config - 生效配置。
 * @returns {object} ToolDefinition。
 */
export function createRunTool(ctx, config) {
  // 提权目标：**只有挂载的执行器确实约束时**才非空。
  //
  // `ctx.shell.sandboxMode === undefined` 表示执行器不沙箱化，此时没有任何东西可提权，
  // 声明 `sandbox_permissions` 只会给模型一个永远失败的杠杆。与内置 `pwsh` 同口径。
  //
  // 对 `ctx.shell` 缺失要**容忍**：`shell` 在 `inject` 里，真实宿主上 apply 时必然
  // 已经就位；但测试替身可能先建工具、再补 `sandboxMode`。描述构建与执行期
  // 都走**现读**这一份，所以"某一刻读不到"只影响声明的保守程度，不影响提权能否走通。
  /** 现读的提权目标：参数表（含描述重建）与审批守卫都用它。 */
  const liveEscalationModes = () => (ctx.shell?.sandboxMode === undefined ? [] : ESCALATION_TARGETS);

  /**
   * 经 `ctx.approval` 解析一次提权请求——**在任何东西执行之前**。
   *
   * 本工具只提供两样东西：组合守卫（没有沙箱执行器时不声明这两个键，但 schema 校验
   * 只查声明过的键，所以**未声明的 `sandbox_permissions` 仍能到达 execute**——
   * 这里必须再挡一次）与审批配料。严格加宽、审批通道解析、结局映射这三步
   * 全部委托给共用的 {@link approveEscalation}，与内置 `pwsh` 逐字一致
   * （`EscalationApproval` 收 `agent: A | undefined`，agent 缺席
   * fail-closed，`dsh-sandbox/lib/types/escalation.d.ts:97-108`）。
   *
   * @param {string} mode - 请求的沙箱模式。
   * @param {string} justification - 一句话说明。
   * @param {object} exec - 工具执行上下文。
   * @param {object} standingPolicy - 本次调用当前的策略。
   * @returns {Promise<string>} 获批的模式。
   */
  const approveRunEscalation = (mode, justification, exec, standingPolicy) => {
    if (liveEscalationModes().length === 0) {
      throw new Error(t(config.agentLang, 'error.escalationUnavailable'));
    }
    // 非严格加宽：启动前可读拒绝（需求 §6.1）——同级不是加宽请求；更窄或
    // 不在加宽梯上的目标同样拒绝（宿主对这类目标也在启动前抛，本包先挡
    // 是为给出本包口径的双语可读文案；两类都零注册、零启动）。
    if (mode === standingPolicy.mode) {
      throw new Error(t(config.agentLang, 'error.escalationSameLevel', { mode }));
    }
    if (!(WIDER_MODES[standingPolicy.mode] ?? []).includes(mode)) {
      throw new Error(t(config.agentLang, 'error.escalationNotWider', {
        requested: mode, effective: standingPolicy.mode
      }));
    }
    return approveEscalation({
      requestedMode: mode,
      justification,
      effectiveMode: standingPolicy.mode,
      subject: 'command'
    }, {
      approver: ctx.get('approval'),
      agent: exec.agent,
      callId: exec.callId,
      toolName: 'async_run',
      signal: exec.signal
    });
  };

  // 描述经 `buildToolText` 整段构建（构造处与刷新处同一份）；`rebuildText` 供
  // `lib/index.js` 的 `refreshToolDescriptions` 在设置变更时重建——提权声明的
  // 条件分支在这里现读执行器状态。警示段按会话隔离（PRESET-ISOLATION-02）：
  // 本行注册进工具表的共享定义对象只承载**不含警示段**的基础文本；第二参
  // `sessionWarn` 仅供 `lib/index.js` 为各 Agent 注册的会话遮蔽定义调用——
  // 由遮蔽定义的 description getter 按**读取描述的会话**现算（guardPresetFor）
  // 传入，构造处与全行刷新处不传、恒为基础文本。
  const rebuildText = (cfg, sessionWarn = false) => buildToolText('async_run', cfg, {
    escalationModes: liveEscalationModes(),
    warnCapture: sessionWarn === true
  });
  const text = rebuildText(config);

  const tool = defineTool({
    name: 'async_run',
    description: text.description,
    parameters: text.parameters,
    // 并发安全声明（批次调度语义）：未声明的工具是 exclusive 独占屏障——同批
    // 其他调用会被本工具的整个让出窗口（默认 20 s）串行挡住，恰好废掉「让
    // Agent 继续其他工作」的存在意义。本工具每次调用只注册独立作业、无跨调用
    // 共享可变状态，显式声明 true 进并行池（与 async_wait／async_agent／
    // async_workflow 同一口径）。
    isConcurrencySafe: () => true,
    output: {
      schema: {
        oneOf: [{
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, const: 'completed' },
            exit_code: { type: 'number' },
            signal: { type: 'string' },
            output: { type: 'string', required: true },
            truncated: { type: 'boolean', required: true },
            // WAIT-S01：首等内完成的输出被截断时附作业编号（续取省略段的句柄）；
            // 未截断不写键。
            job_id: { type: 'string' },
            note: { type: 'string' }
          }
        }, {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, const: 'killed' },
            detail: { type: 'string' },
            output: { type: 'string' },
            truncated: { type: 'boolean' }
          }
        }, {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, const: 'running' },
            job_id: { type: 'string', required: true },
            elapsed_ms: { type: 'number', required: true },
            note: { type: 'string', required: true },
            // 交付批次附注（设计 §2.6；让出出口携带同一领取窗口就绪内容）。
            // 条目字段与 async_wait 出口保持一致（RA-YIELD-FACTS）：终态
            // 结构化字段 exit_code（仅非零）/signal/detail（诊断首行＋省略
            // 计数）已知才有；outputs 的 status_line 含标记行与诊断首行，
            // note 为读取失败/lossy/原文未附三态说明。spill_paths＝留存路径
            // 全量结构化交付（RA-SPILL-LOCATOR）。echo/echo_truncated/
            // echo_kind＝完整命令回显附上的原文（ECHO-WORKFLOW-01，附上才有
            // 键；echo_kind 供 render 取标签行）。
            delivered: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  job_id: { type: 'string' },
                  status: { type: 'string' },
                  chars: { type: 'number' },
                  truncated: { type: 'boolean' },
                  exit_code: { type: 'number' },
                  signal: { type: 'string' },
                  detail: { type: 'string' }
                }
              }
            },
            outputs: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  job_id: { type: 'string' },
                  status_line: { type: 'string' },
                  exit_code: { type: 'number' },
                  signal: { type: 'string' },
                  detail: { type: 'string' },
                  // 读取失败/lossy/原文未附条目的说明（9.3.2 与 ECHO-WORKFLOW-01），
                  // 与等待出口同款。
                  note: { type: 'string' },
                  // 留存路径全量（RA-SPILL-LOCATOR，宿主报告即携带——说明行
                  // 预算装不下的路径也在此字段全量在场）。
                  spill_paths: { type: 'array', items: { type: 'string' } },
                  // 完整命令回显原文（ECHO-WORKFLOW-01，附上才有键）。
                  echo: { type: 'string' },
                  echo_kind: { type: 'string' },
                  echo_truncated: { type: 'boolean' },
                  text: { type: 'string' }
                }
              }
            },
            deferred: { type: 'array', items: { type: 'string' } },
            note_deferred: { type: 'string' }
          }
        }, {
          // 首等直付整条延后（RA-FIRSTWAIT-ITEMS）：本批条目名额已满时首等内
          // 结算的真实结局＋延后句柄——不携带直付正文（正文经显式零等待或后续
          // 输入的完成消息路径完整交付）；status 是真实终态（completed＝完成
          // 含非零退出；killed＝终止），failed 支不经此（照旧抛错）。
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, enum: ['completed', 'killed'] },
            job_id: { type: 'string', required: true },
            elapsed_ms: { type: 'number', required: true },
            note: { type: 'string', required: true },
            deferred: { type: 'array', items: { type: 'string' }, required: true }
          }
        }]
      },
      // 模型只看得见 `render` 的输出（结构化 `value` 不进模型上下文）：
      // 退出状态标记与 `note` 都必须拼进可见文本。截断标注由 `truncate` 直接
      // 嵌在 `output` 正文里（双语带省略量），这里不再重复追加。
      // 语言档现读 `config.agentLang`（活视图，设置变更后下一次调用即换语言）。
      // killed 第三支（让出窗口内信号致死）——可见文本 =
      // detail（signal 细节 + 丢失标记）+ 有文时的部分输出，
      // 拼装次序与 completed 支同款。detail 缺席（无信号、无丢失标记）时补
      // 两语 killed 终态状态行（设计 §3.1：无信号、无丢失标记、无输出的形态
      // 可见文本同样非空，不得渲染成空串——需求 §2.2.2 终态可分辨）。
      render: (_args, value) => [{
        type: 'text',
        text: value.status === 'running'
          ? value.note + (Array.isArray(value.outputs) && value.outputs.length > 0
            ? `\n${value.outputs.map((item) => `${boundIdLine(item.job_id, '── ', ' ──')}\n${item.status_line}${item.echo === undefined ? '' : `\n${t(config.agentLang, item.echo_kind === 'script' ? 'delivery.echoLabel.script' : 'delivery.echoLabel.command')}\n${item.echo}`}${item.text === '' ? '' : `\n${item.text}`}${item.note === undefined ? '' : `\n${item.note}`}`).join('\n\n')}`
            : '')
          : value.status === 'killed'
            ? `${value.detail ?? t(config.agentLang, 'render.jobStatus.killed')}${value.output === undefined ? '' : `\n${value.output}`}${value.note === undefined ? '' : `\n\n${value.note}`}`
            : `${value.output ?? ''}`
              + (() => { const m = exitStatusMarker(value, config.agentLang); return m === '' ? '' : `\n${m}`; })()
              + (value.note === undefined ? '' : `\n\n${value.note}`)
      }]
    },
    presentCall: (args) => ({
      card: 'terminal',
      title: args.command,
      description: args.description,
      ...(args.workdir === undefined ? {} : { cwd: args.workdir })
    }),
    async execute(args, exec) {
      const lang = config.agentLang;
      // 无 agent 语境 → 拒绝（不降级注册无主作业——
      // 无主不发完成通知，恢复通道恰在 abort 情形断裂；
      // 诚实拒绝 + 指明内置 pwsh 可用，需求 §2.2.1）。
      if (exec.agent?.id === undefined) {
        throw new Error(t(lang, 'error.noAgentRun'));
      }
      const owner = exec.agent.id;
      // 入口中止：作业未注册、进程未启动——什么都没发生，
      // 抛错即诚实；宿主把结果整体改写为 "Error: tool call aborted"。
      // 已中止的信号挂监听永不触发，不短路会空跑一次等待。
      if (exec.signal?.aborted) {
        throw new Error('tool call aborted');
      }
      const yieldMs = resolveYield(args.yield_ms, config);
      // ── 创建认领（ACCEPT-BATCH-01／设计 §2.6 批次窗口的入口锚）────────────
      //
      // 在一切异步准备（审批／ensure／准入／首次等待登记）之前登记：并发创建调用
      // 的 claimWait 尚未发生时，先结算方的关批与让位不会提前关窗开新批取全额
      // 预算（同窗判定＝活等待∪在途创建，见 lib/delivery.js「创建认领」）。
      // 认领随本调用任意出口（直付、让出、准备失败、入口后取消）注销并触发
      // 让位终局复查——try/finally 全覆盖；async_wait 不认领（活等待登记参与
      // 共享预算）；async_agent 不携带作业内容，不入批。
      const creationToken = ledger.claimCreation(owner, 'run', exec.signal);
      try {

        // 沙箱策略：只要执行器声明了约束，就必须随请求一起给出策略。
        // 取不到策略服务时与内置 pwsh 一致地 fail-fast，而不是静默地无约束执行。
        // `ctx.shell?.`——与 liveEscalationModes 的同款护栏（服务缺席时不应在这里 TypeError）。
        const sandboxMode = ctx.shell?.sandboxMode;
        let sandboxPolicy;
        if (sandboxMode !== undefined) {
          const policy = ctx.get('sandboxPolicy');
          if (policy === undefined) {
            throw new Error(t(lang, 'error.sandboxPolicyMissing'));
          }
          sandboxPolicy = policy.resolve(exec.agent === undefined ? {} : { session: exec.agent.session });
        }

        // ── 单次提权（需求 §6.1）：**先问审批，再启动进程** ────────────────────
        //
        // 顺序是本条的全部要点。只做"读策略、服从策略"时，拿到的永远是会话当前
        // 模式（受限会话里就是 workspace-write）。在限制进程创建的部署里（本仓库
        // 受控验证沙箱即如此：受限模式下 node 子进程 spawn 被 EPERM 拒），需要起
        // 子进程的命令会在**进程创建层**被拒且结果无可自纠线索；不限进程创建的
        // 部署不受此影响，提权路径仍按同一顺序先问审批再启动。
        //
        // `validateEscalationArgs` 在这里**无条件**调用（与 `pwsh` 一致）：它管的是
        // "两个键必须成对、justification 必须非空"这类 schema 表达不了的约束，
        // 未声明的键同样要挡。成对且非空时才真的去问审批。
        validateEscalationArgs(args.sandbox_permissions, args.justification);
        const approvedMode = args.sandbox_permissions !== undefined && args.justification !== undefined
          ? await approveRunEscalation(args.sandbox_permissions, args.justification, exec, sandboxPolicy)
          : undefined;
        // 审批返回后复查取消（需求 §6.1）：审批服务可能不尊重 signal——停止之后
        // 才返回 allowed-once 时，注册与启动必须仍为零，按取消原因拒绝（入口
        // 关卡的同一口径；此刻进程未启动，抛错即诚实）。
        if (exec.signal?.aborted) {
          throw new Error('tool call aborted');
        }
        // ── 会话当前有效目录（需求 §2.2.1、设计 §3.1）────────────────────────
        //
        // 先 `ensure` 再解析：宿主 working-directory 服务做存在性检查与目录失效
        // 恢复，返回会话**当前**有效目录——会话内切目录后这里是新目录，不是会话
        // 头里的初始目录；投影直读不是等价替代。位置在审批之后（与内置 pwsh 同
        // 次序）：ensure 自身的取消与失败都发生在零作业注册、零进程启动之时，
        // 抛错即诚实拒绝，绝不静默改在其他目录执行。
        const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
        if (exec.signal?.aborted) {
          throw new Error('tool call aborted');
        }
        const workdir = resolveWorkdir(args.workdir, cwd);
        // 获批的模式只作用于**这一次调用**（`approveEscalation` 返回 `allowed-once`）。
        const policy = approvedMode === undefined ? sandboxPolicy : { ...sandboxPolicy, mode: approvedMode };

        // 已运行计时的原点＝注册（审批评审期间进程尚不存在——从入口计时会把
        // 评审时长冒充命令运行时长灌进「已运行约」注记；
        // 设计 §3.1：运行计时从批准后的启动阶段取得，不将审批计成命令已运行时长）。
        const t0 = Date.now();

        const spec = ctx.shell.resolve({
          command: args.command,
          ...(workdir === undefined ? {} : { workdir }),
          // 宿主托管的 `DSH_*` 变量必须显式随请求下发：执行器会先剔除环境里的全部
          // `DSH_*` 再合并这份快照，不传就等于把 DSH_HOME / DSH_SESSION_ID /
          // DSH_WEB_URL 从子进程里抹掉，与内置 pwsh 的语义不一致。
          dshEnv: ctx.shellEnv.collect(exec),
          ...(policy === undefined ? {} : { sandboxPolicy: policy }),
          // **显式 `onExpiry: 'none'`**（设计 §3.1）。缺省是 `'kill'`——内置到期
          // 逻辑会在 deadline 杀进程，与"首次等待到期不杀命令"（需求 §2.2.1）正面冲突。`'none'`
          // 下"the resolved timeoutMs arms no timer"（`dsh-shell/lib/types/types.d.ts:100-103`），
          // 等待结束与超时完全由本插件的竞速与显式 job_kill 承担。
          onExpiry: 'none'
          // 注意：不传 timeoutMs（`'none'` 下它不装 timer，只是回显）；也不传 `signal` ——
          // 工具调用的 abort **不得**杀死命令：让出后命令要活在后台
          // （"the handle stays valid after the caller stops waiting"，index.d.ts:28-30）。
        });

        // ── 执行即注册（准入先于进程启动，设计 §3.1）────────────────────────
        //
        // 注册在 execute 之前：宿主先准入（触顶时进程**尚未启动**，按需求 §2.2.1
        // 的可读文案处理），`run(job)` 回调里才发起进程（pwsh starter 先例）。owner 必有——
        // 入口已拒无 agent 语境（恢复通道=有主完成通知）。
        // 显式 workdir 的准备失败诊断输入（设计 §3.1）：请求原值＋解析绝对
        // 路径＋会话当前目录；缺省 workdir 不传（无新信息，原样上抛）。同一份
        // 输入供两条链使用：startForegroundJob 的 prep 诊断（拒绝形态）与
        // settleNow 的 killed 形态后处理。
        const workdirInfo = args.workdir === undefined ? undefined : {
          requested: args.workdir, resolved: workdir, cwd
        };
        const started = startForegroundJob(ctx, {
          config,
          owner,
          command: args.command,
          description: args.description,
          spec,
          escalationModes: liveEscalationModes(),
          escalated: approvedMode !== undefined,
          workdirInfo
        });
        const { jobId } = started;

        // ── 交付账本接线（设计 §2.3/§2.6）──────────────────────────────
        // 注册成功即建账（外来作业首次成为等待目标时同款入账）；首次等待是本包
        // 活等待（批次锚点之一）——claimWait 与 async_wait 的等待窗口同批汇入。
        // echoText＝命令原文（ECHO-WORKFLOW-01：注册时点无条件入账，展示由批次
        // echoOn 在装配时定值——首次等待直付不附：同一次模型输入已含调用参数
        // 原文）。
        ledger.noteJobStarted(ctx, config, jobId, owner, { echoText: args.command, echoKind: 'command' });
        const waitToken = ledger.claimWait(owner);

        // ── 首次等待（让出窗口）＝三成员竞速（9.3.1 收紧）
        // （与 `async_workflow` 同一份实现——行为由既有用例回归锚定：结算/预算到期/
        // 调用取消三成员；提前结束只有终态、user 插话、取消、到期——非目标消息
        // 与迟到作答不提前结束）。
        // 武装零号窗口（设计 §2.3）：首次等待自身的 waiter 即保活链零号窗口，首个
        // 保活窗口在零号窗口过半时预注册。
        ledger.noteFirstWaitArmed(jobId, yieldMs);
        let winner;
        let snapshot;
        try {
          ({ winner, snapshot } = await raceFirstWait(ctx, exec, jobId, yieldMs, owner, lang));
        } catch (error) {
          // 竞速自身异常（接线失败等）：按让出口径交接保活链（作业继续运行，
          // 结算时完成消息仍是恢复通道），再原样上抛。注销链自身的异常只记
          // 日志——不得覆盖原始错误上抛（与 settleFirstWaitGuarded 同纪律）。
          ledger.takeOverChain(jobId);
          try {
            await ledger.releaseWait(waitToken, owner);
            ledger.closeBatchIfIdle(owner);
          } catch (releaseError) {
            ctx.logger?.warn?.(`${LOG_PREFIX} wait release failed after first-wait race error (registration may linger): ${String(releaseError?.message ?? releaseError)}`);
          }
          throw error;
        }

        const { proc, procError, collector } = started.state();
        const settleNow = (snap, limit) => {
            // prep 失败（execute 拒绝且非 kill）：原样重抛原始错误
            // （设计 §3.1：shell 准备错误与并发拒绝区分）。
            if (proc === undefined) {
              if (snap.status === 'failed') throw (procError ?? new Error(snap.detail ?? 'preparation failed'));
              // prep 窗口被 kill（prep 窗口规则归类为 killed）：无进程无输出，killed 无文形态。
              if (snap.status === 'killed') {
                return { status: 'killed', ...(snap.detail === undefined ? {} : { detail: snap.detail }) };
              }
              // 防御闭合：done 只在 procPromise 链内结算，终态
              // completed 到达这里时 proc 必已赋值——若未来形态破坏该不变量，宁可
              // 炸出诊断也不静默返回没有输出的 completed。
              if (snap.status === 'completed') {
                throw new Error('registry settled completed before the process handle arrived');
              }
            }
            collector.drain();
            // 先判 killed——让出窗口内信号致死时 `proc.status` 是
            // `'killed'` 而 `done` 照常 resolve。killed 触发形态的 workdir 诊断
            // 后处理（设计 §3.1）：settleNow 返回 Promise，async execute 展平。
            // `limit` 是本批剩余份额（设计 §2.6「分配发生在构造返回内容之前」）。
            if (proc.status === 'killed') {
              const outcome = jobOutcome(proc, collector, liveEscalationModes(), lang, {
                command: args.command,
                escalated: approvedMode !== undefined,
                guard: guardPresetFor(ctx, config, owner) !== null
              }, limit);
              return attachWorkdirKilledDiagnosis(outcome, proc, collector, lang, workdirInfo);
            }
            // 静默失败防线（需求 §6.3＋9.4）：`command` / `escalated` 传判定输入；`guard`
            // 现读活视图＋调用主体预设（作用域判定见 guardPresetFor）。末参＝开批
            // 保存的 maxResultChars 原值（COPY-RESULT-LOCATION-01，需求 5.7.10）：
            // 裁剪说明行报批保存值，不取份额现值；openFirstWaitShare 已保证批对象
            // 在场（无批时 undefined → completedResult 按份额现值回退）。
            return completedResult(proc, collector, limit, liveEscalationModes(), lang, {
              command: args.command,
              escalated: approvedMode !== undefined,
              guard: guardPresetFor(ctx, config, owner) !== null
            }, ledger.batchLimitOf(owner), jobId);
          };

          // 完成优先于打断：wait 已带终态 view，或复查见终态 → 结算结果。
          // 次序（设计 §2.6）：先取本批剩余份额（openFirstWaitShare——并行直付
          // 合计不超单份预算），再按份额构造直付结果，再按实际交付字符数计费并
          // 让位复查与关批——构造被批次预算裁剪时，省略中段原文经 pendingTail
          // 交账本缓冲保留（续段可再交付，9.3.2 裁剪恢复）；settleNow 抛错时账本
          // 未登记，#beat 照常投完成消息（未交付不阻断）。
          const directWithTail = async (snap) => {
            const share = ledger.openFirstWaitShare(owner, config);
            try {
              const direct = await settleNow(snap, share);
              const tailText = direct.truncated === true
                ? omittedMiddle(collector.text(), share)
                : '';
              return { direct, tailText, share };
            } catch (error) {
              // 构造抛错（如 prep 失败原样重抛）也要结账：预留不退会吞掉整份批
              // 预算，饿死同主体后续交付（RESULT-02 预留-结账模型的异常出口）。
              ledger.settleFirstWaitShare(owner, config, share, 0);
              throw error;
            }
          };
          // 结算构造失败时同步注销本次等待登记（RA-FIRSTWAIT-LEAK）：残留的活
          // 等待会让 #deliverIfNoWait 永远视为主体仍有等待，同主体后续作业的完成
          // 消息全部被压住（四宿主受控反例：失败调用已结束，正文在缓冲的成功
          // 作业不投递）。后台作业不误杀——照常运行，结算通知仍是恢复通道；
          // 注销自身失败只记日志，原始错误优先上抛（不吞调用自身的故障）。
          const settleFirstWaitGuarded = async (snap) => {
            try {
              return await directWithTail(snap);
            } catch (error) {
              try {
                await ledger.releaseWait(waitToken, owner);
                ledger.closeBatchIfIdle(owner);
              } catch (releaseError) {
                ctx.logger?.warn?.(
                  `${LOG_PREFIX} first-wait release after settle failure also failed: ${String(releaseError?.message ?? releaseError)}`
                );
              }
              throw error;
            }
          };
          // 首等直付整条延后（RA-FIRSTWAIT-ITEMS，WAIT-ITEMS-01 残余修复）：本批
          // 条目名额已满时不构造直付条目——零字符份额不是「状态行照常交付」的
          // 预算档（状态行、结局线索与诊断同受条目上限约束）、不置已交付事实；
          // 账面按 settled 入缓冲（解除保活预注册、observedSettlement 置位），释放
          // 等待登记并关批，返回「真实结局＋延后句柄」——正文经显式零等待或后续
          // 输入的完成消息路径完整交付，不重跑原作业。覆盖空正文、非零退出、
          // 终止与非空正文四档（failed 不是完成条目，settleNow 照旧抛错——
          // WAIT-WORKFLOW-DEFER-01：满批也抛原始错误，不落本分支）。
          const deferredFirstWaitSettle = async (snap) => {
            await ledger.noteFirstWaitEnded(jobId, 'settled', snap, 0, {});
            await ledger.releaseWait(waitToken, owner);
            ledger.closeBatchIfIdle(owner);
            // job_list 可核性现读（WAIT-WORKFLOW-DEFER-01）：清单可读且作业仍在
            // 册 → 指路取完整编号；读不出或已不在册 → 如实说明领取受限。
            let jobListed = null;
            try {
              const rows = ctx.jobs.list(owner);
              jobListed = Array.isArray(rows) && rows.some((row) => row?.id === jobId);
            } catch { jobListed = null; }
            return {
              status: snap.status,
              job_id: jobId,
              elapsed_ms: Math.max(0, Date.now() - t0),
              note: firstWaitDeferredNote(lang, jobId, jobListed),
              deferred: [jobId]
            };
          };
          if (winner.name === 'wait' && isTerminalStatus(winner.view?.status)) {
            if (winner.view.status !== 'failed' && ledger.firstWaitItemsFull(owner)) {
              return await deferredFirstWaitSettle(winner.view);
            }
            const { direct, tailText, share } = await settleFirstWaitGuarded(winner.view);
            await ledger.noteFirstWaitEnded(jobId, 'delivered', winner.view, direct.output?.length ?? 0,
              { ...(tailText === '' ? {} : { pendingTail: tailText }), reservedShare: share,
                paidText: direct.output ?? '', signal: exec.signal });
            await ledger.releaseWait(waitToken, owner);
            ledger.closeBatchIfIdle(owner);
            return direct;
          }
          if (winner.name !== 'wait' && snapshot !== null && isTerminalStatus(snapshot.status)) {
            if (snapshot.status !== 'failed' && ledger.firstWaitItemsFull(owner)) {
              return await deferredFirstWaitSettle(snapshot);
            }
            const { direct, tailText, share } = await settleFirstWaitGuarded(snapshot);
            await ledger.noteFirstWaitEnded(jobId, 'delivered', snapshot, direct.output?.length ?? 0,
              { ...(tailText === '' ? {} : { pendingTail: tailText }), reservedShare: share,
                paidText: direct.output ?? '', signal: exec.signal });
            await ledger.releaseWait(waitToken, owner);
            ledger.closeBatchIfIdle(owner);
            return direct;
          }
          // 让出（插话/取消/预算到期）：同步交接保活链（设计 §2.3——
          // 零号窗口提前结束时若首个保活窗口尚未预注册则立即注册，不让出事件循环）。
          ledger.takeOverChain(jobId);

          // ── 句柄路径（插话 / abort / 预算到期）──────────────────────────
          // 计时从 t0 起——t0 在准入**批准后、注册前**取值（见上方 `t0` 赋值处
          // 的说明：已运行计时的原点＝注册，从工具入口计时会把审批时长冒充
          // 命令运行时长），shell 解析与等待段都在其后；读数基是单一总预算
          // （设计 §2.1）。
          const elapsedMs = Math.max(0, Date.now() - t0);
          // abort 分支：宿主会把工具结果整体改写为 "Error: tool call
          // aborted"——模型看不到这个返回值；但必须返回合法形状，且
          // **作业必须存活**（不 kill、不 remove）：撤销后的 waiter 不算 awaited，
          // 宿主结算通知照发；同时让出处理已把保活链接管在册（设计 §2.3），
          // 正文经本包完成消息或后续等待返回交付，未确认内容另有恢复副本
          //（§2.6）——abort 后模型不缺恢复通道。
          // mode 只有 user/cancelled/budget 三档（9.3.1 收紧后非目标消息与迟到
          // 作答都不再提前结束首次等待——message/late 档已随唤醒集合一并移除）。
          const mode = winner.name === 'interrupted'
            ? 'user'
            // 取消与预算到期分别说明（需求 §2.1.2）：wait 的 reject 支是工具调用
            // 被取消，不是超出预算——内部结果按取消口径给原因。
            : winner.name === 'waitRejected' ? 'cancelled'
            : 'budget';
          ctx.logger?.info?.(
            `${LOG_PREFIX} async_run yielded: job=${jobId} yieldMs=${yieldMs} reason=${winner.name} command=${escapeLogValue(args.command)}`
          );
          // 让出出口附交付批次（设计 §2.6：同一领取窗口并行多等待汇入同一次模型输入）——
          // 本主体其他作业的就绪内容随本次返回一并携带；`delivered` 为空数组时
          // 字段缺省（无批次内容不打扰）。`carrierSignal`＝本次调用的 exec.signal
          //（RA-YIELD-CARRIER-SIGNAL）：捎带正文随本载体装配，回合收尾据它复检
          // 「宿主是否把这次调用改写为取消」——缺信号会把未进模型上下文的捎带
          // 正文误确认并删除恢复副本。返回对象的构造与后续步骤都在同一段 try 内：
          // 抛错时按真实装配回滚（与 async_wait 出口同款防线——装配记录必须真实）。
          const batch = ledger.collectBatch(owner, { triggerJobIds: [], lang, carrierSignal: exec.signal });
          let lastCollected = batch.delivered;
          try {
            await ledger.releaseWait(waitToken, owner);
            ledger.closeBatchIfIdle(owner);
            const deferredNote = batch.deferredNote === '' ? '' : `\n${batch.deferredNote}`;
            return {
              status: 'running',
              job_id: jobId,
              elapsed_ms: elapsedMs,
              // `defaultWaitMs` 必须一起传：示例里的 `wait_ms` 取它，
              // 否则示例会与实际设置打架（见 `lib/output.js` `yieldNote` 的注释）。
              // `unverified`（设计 §2.5 证据分级）：复查快照缺席（查询失败或清单
              // 查无）时换未证实档文案——无当次快照支撑就不写「仍在运行」断言。
              note: `${yieldNote({
                lang, jobId, yieldMs, maxWaitMs: config.maxWaitMs, defaultWaitMs: config.defaultWaitMs,
                elapsedMs, mode, unverified: snapshot === null
              })}${deferredNote}`,
              // 延后条目结构化随行（设计 3.2.6：等待类出口统一附 delivered/deferred，
              // 不只拼进 note 文本）。
              ...(batch.deferred.length > 0 ? {
                deferred: batch.deferred,
                note_deferred: batch.deferredNote
              } : {}),
              ...(batch.delivered.length > 0 ? {
                delivered: batch.delivered.map((item) => ({
                  job_id: item.jobId,
                  status: item.terminal.status,
                  chars: item.chars,
                  truncated: item.truncated,
                  ...terminalFacts(item.terminal, lang)
                })),
                // 条目投影＝delivery.projectBatchEntry（RA-YIELD-FACTS：让出返回携带
                // 其他作业结果时，与统一等待、完成消息同一套必要结局线索——结局
                // 标记行、诊断首行、结构化终态字段、读取失败/lossy 注记；不增加
                // 批次内容预算，全部行经 clampNote 入界）。
                outputs: batch.delivered.map((item) => projectBatchEntry(item, lang))
              } : {})
            };
          } catch (error) {
            ledger.undoClaim(owner, lastCollected);
            lastCollected = [];
            throw error;
          }
      } finally {
        // 创建认领注销（任意出口）：与活等待清空一并构成窗口空闲——先于本注销
        // 发生的 closeBatchIfIdle 因认领在场不关批；此刻若窗口空闲且仍有就绪
        // 未认领条目，releaseCreation 让位终局复查补投完成消息。注销失败只记
        // 日志，不吞调用原始结果／错误。
        try {
          await ledger.releaseCreation(creationToken, owner);
        } catch (releaseError) {
          ctx.logger?.warn?.(
            `${LOG_PREFIX} creation claim release failed: ${String(releaseError?.message ?? releaseError)}`
          );
        }
      }
    }
  });
  tool.rebuildText = rebuildText;
  return tool;
}
