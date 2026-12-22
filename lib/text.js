/** Copy-table access and model-facing text builders. */
import { COPY } from './copy-tables.js'

export const STATUSES = Object.freeze(['running', 'stopping', 'completed', 'killed', 'failed', 'unknown'])

const NAMED = {}
for (const section of Object.values(COPY)) Object.assign(NAMED, section.named ?? {})

export function namedEntry(key) {
  const entry = NAMED[key]
  if (entry === undefined) throw new Error(`missing approved copy key ${key}`)
  return entry
}

export function fmt(template, vars = {}) {
  return String(template).replace(/\{([^{}]+)\}/g, (whole, name) => {
    if (!(name in vars)) return whole
    const value = vars[name]
    return value === undefined || value === null ? '' : String(value)
  })
}

function variantsOf(template, lang) {
  if (lang === 'zh') return String(template).split('；')
  // English rows use "; " and, in a few rows, " / " between variants.
  const parts = []
  for (const part of String(template).split(/;\s+/)) parts.push(...part.split(/\s+\/\s+/))
  return parts
}

/**
 * Pick one of the semicolon-separated variants in a named approved copy row.
 * @param {string} lang
 * @param {string} key - stable semantic key from tools/copy-keys.mjs
 * @param {number} [variant]
 * @param {object} [vars]
 */
export function namedText(lang, key, variant, vars) {
  const entry = namedEntry(key)
  const template = lang === 'zh' ? entry.zh : entry.en
  let out = template
  if (variant !== undefined && variant !== null) {
    const parts = variantsOf(template, lang)
    out = parts[Math.max(0, Math.min(parts.length - 1, variant))]
  }
  return fmt(out, vars)
}

export function statusLabel(lang, status) {
  const index = STATUSES.indexOf(status)
  return namedText(lang, 'job.status', index < 0 ? 5 : index)
}

export function jobLine(lang, id, status) {
  return namedText(lang, 'job.line', undefined, { 作业编号: id, 状态: statusLabel(lang, status) })
}

/** First-wait result lines for a job that is still running. */
export function runningJobLines(lang, jobId, interrupted) {
  const lines = []
  if (jobId) lines.push(namedText(lang, 'wait.running', undefined, { 作业编号: jobId }))
  if (interrupted) lines.push(namedText(lang, 'wait.interrupted'))
  return lines
}

export function noWorkLine(lang, variant) {
  return namedText(lang, 'wait.noWork', variant)
}

export function waitReturnReasonLine(lang, reason) {
  if (reason === 'budget') return namedText(lang, 'wait.returnReason', 0)
  if (reason === 'user-steer') return namedText(lang, 'wait.returnReason', 1)
  if (reason === 'cancelled') return namedText(lang, 'wait.returnReason', 2)
  return undefined
}

export function missingParam(lang, name) {
  return namedText(lang, 'param.error', 1, { 参数: name })
}

export function invalidParam(lang, name) {
  return namedText(lang, 'param.error', 0, { 参数: name })
}

export function conflictingParams(lang, names) {
  return namedText(lang, 'param.error', 2, { 参数: names })
}

export function paramNotAllowed(lang, name) {
  return namedText(lang, 'param.error', 3, { 参数: name })
}

export function workdirMissing(lang, dir) {
  return namedText(lang, 'workdir.error', 0, { 目录: dir })
}

export function workdirNotDir(lang, dir) {
  return namedText(lang, 'workdir.error', 1, { 目录: dir })
}

export function workdirUnverified(lang, dir) {
  return namedText(lang, 'workdir.error', 2, { 目录: dir })
}

export function contextUnavailableLine(lang) {
  return namedText(lang, 'tool.noContext')
}

export function workflowUnavailableLine(lang) {
  return namedText(lang, 'workflow.unavailable')
}

export function workflowScriptFailedLine(lang) {
  return namedText(lang, 'workflow.scriptFailed')
}

export function jobFetchFailedLine(lang) {
  return namedText(lang, 'job.fetchFailed')
}

export function jobNoOutputLine(lang) {
  return namedText(lang, 'job.noOutput')
}

export function jobReadingLine(lang) {
  return namedText(lang, 'job.reading')
}

export function jobOmittedLine(lang, count) {
  return namedText(lang, 'job.omitted', undefined, { 数量: count })
}

export function jobDeferredLine(lang, jobId) {
  return namedText(lang, 'job.deferred', undefined, { 作业编号: jobId })
}

export function jobUnreadLine(lang) {
  return lang === 'zh' ? '待处理的结果较多，暂时还没读取这项作业的输出。' : 'Other results are pending. This job’s output hasn’t been read yet.'
}

export function jobRetainedLine(lang) {
  return lang === 'zh' ? '结果已保留，可稍后读取。' : 'The result is available to read later.'
}

export function jobUnsentLine(lang) {
  return lang === 'zh' ? '这项作业的输出尚未发送，当前预设没有可用的读取入口。' : 'This job’s output hasn’t been sent. The current preset has no tool to read it.'
}

export function jobDeferredManyLine(lang, count) {
  return namedText(lang, 'job.deferredMany', undefined, { 数量: count })
}

export function jobAlreadyDeliveredLine(lang) {
  return namedText(lang, 'job.alreadyDelivered', 0)
}

export function recoveryBanner(lang) {
  return lang === 'zh' ? '以下是这项作业的恢复副本，内容可能与之前的结果重复。' : 'This is a recovery copy of this job’s output. Some content may be repeated.'
}

export function jobContinueLine(lang) {
  return lang === 'zh'
    ? '用 async_wait 指定这个作业编号，并传入 wait_ms=0 继续读取。不要重跑作业。'
    : 'Use async_wait with this job ID and wait_ms=0 to continue reading. Don’t rerun the job.'
}

export function recoveryRangeLine(lang, start, end) {
  return namedText(lang, 'job.recoveryRange', 0, { 起始字符: start, 末尾字符: end })
}

export function recoveryMoreLine(lang) {
  return namedText(lang, 'job.recoveryRange', 1)
}

export function recoveryUnavailable(lang, variant) {
  return namedText(lang, 'job.recoveryUnavailable', variant)
}

export function originalEchoTitle(lang, kind) {
  return namedText(lang, 'job.echoTitle', kind === 'workflow' ? 1 : 0)
}

export function originalOmittedLine(lang, count) {
  return namedText(lang, 'job.echoTitle', 2, { 数量: count })
}

export function originalNoRoomLine(lang) {
  return namedText(lang, 'job.echoTitle', 3)
}

export function charLimitLine(lang, limit) {
  return namedText(lang, 'job.charLimit', undefined, { 上限: limit })
}

export function remainingBudgetLine(lang, limit) {
  return lang === 'zh' ? `本批还可发送 ${limit} 个字符。` : `This batch has room for ${limit} more characters.`
}

export function sliceOmittedRangeLine(lang, start, end) {
  if (end < start) return ''
  return lang === 'zh' ? `已省略第 ${start} 至第 ${end} 个字符。` : `Characters ${start}–${end} were omitted.`
}

export function characterTooLargeLine(lang) {
  return lang === 'zh'
    ? '下一个字符超出了当前上限。可以把『结果字符上限』调到至少 2，再按原作业编号继续读取。'
    : 'The next character exceeds the current limit. You can raise the result character limit to at least 2 and continue reading with the same job ID.'
}

export function sliceRemainingLine(lang, count) {
  return namedText(lang, 'job.sliceRemaining', 1, { 数量: count })
}

export function sliceEndLine(lang) {
  return lang === 'zh' ? '此前省略的这一段已读完。' : 'The omitted section has now been read.'
}

export function hostPreambleNoiseLine(lang) {
  return lang === 'zh'
    ? '[stderr 开头的两条报错已略去：它们来自宿主加在命令前的编码语句，在受限语言模式下无法创建该类型，不是本条命令的错误。]'
    : '[Two errors at the start of stderr were omitted: they come from the encoding statements the host adds before the command, which cannot create a type in Constrained Language Mode. They are not errors of this command.]'
}
export function workflowTitle(lang, name) {
  return namedText(lang, 'workflow.title', undefined, { 名称: name })
}

export function renderWorkflowTitle(lang, name) {
  return namedText(lang, 'workflow.title', undefined, { 名称: name })
}

export function workflowFinished(lang, count) {
  return namedText(lang, 'workflow.finished', count === 1 ? 0 : 1, { 数量: count })
}

export function workflowFailed(lang) {
  return namedText(lang, 'workflow.failed')
}

export function workflowNoValue(lang, variant) {
  return namedText(lang, 'workflow.rootValue', variant)
}

export function workflowAbnormal(lang, code) {
  return namedText(lang, 'workflow.unexpected', undefined, { 状态码: code })
}

export function workflowStopRequested(lang, stopped) {
  return namedText(lang, 'workflow.stop', stopped ? 1 : 0)
}

export function exitCodeLine(lang, code) {
  return namedText(lang, 'job.exitCode', undefined, { 退出码: code })
}

export function jobNotStartedLine(lang) {
  return namedText(lang, 'job.notStarted', 0)
}

export function jobOutcomeUnknownLine(lang) {
  return namedText(lang, 'job.outcomeUnknown')
}

export function signalLine(lang, signal) {
  return namedText(lang, 'job.signal', undefined, { 信号: signal })
}

export function sandboxDeniedLine(lang, zeroStart) {
  return namedText(lang, 'job.sandboxDenied', zeroStart ? 1 : 0)
}

export function silentFailureLine(lang) {
  return namedText(lang, 'job.silentFailure')
}

export function permissionRestrictionLine(lang) {
  return namedText(lang, 'job.permissionRestriction')
}

export function outputLostLine(lang, hasSpill) {
  return hasSpill ? undefined : namedText(lang, 'job.outputLost')
}

export function spillPathLine(lang, path) {
  return namedText(lang, 'job.spillPath', undefined, { 路径: path })
}

export function spillOverflowLine(lang, total, shown) {
  return namedText(lang, 'job.spillOverflow', undefined, { 总数: total, 已显示数: shown })
}

export function subagentStartedLine(lang, id, address) {
  let line = namedText(lang, 'agent.started', 0, { 代理编号: id })
  if (address) line += '\n' + namedText(lang, 'agent.started', 1, { 地址: address })
  return line
}

export function modelSelectedLine(lang, provider, model) {
  return namedText(lang, 'agent.modelSelected', undefined, { 供应商ID: provider, 模型ID: model })
}

export function partialOutputTitle(lang, hasNew) {
  return namedText(lang, 'job.latest', hasNew ? 0 : 1)
}

export function deliveredNoticeLine(lang) {
  return namedText(lang, 'job.alreadyDelivered', 0)
}

export function questionLabelLine(lang) {
  return namedText(lang, 'record.labels')
}

export function questionElapsed(lang, seconds) {
  return namedText(lang, 'record.elapsed', undefined, { 秒数: seconds })
}

export function questionStateLabel(lang, state) {
  return namedText(lang, state === 'skipped' ? 'record.skipped' : 'record.expired')
}

export function pendingNoticeLine(lang, kind) {
  const index = kind === 'answer' ? 0 : kind === 'skip' ? 1 : 2
  return namedText(lang, 'record.pending', index)
}

/** Question panel/server feedback lines (5.7.7) and question notifications (5.7.8). */
export function askReasonText(lang, reasonKey) {
  const variant = {
    'ask.rejectNothing': 3,
    'ask.rejectUnknownOption': 0,
    'ask.rejectSingleMultiple': 1,
    'ask.rejectBlankCustom': 2,
    'ask.rejectSingleBoth': 2,
  }[reasonKey]
  if (variant !== undefined) return namedText(lang, 'ask.rejectReason', variant)
  return namedText(lang, 'ask.answerRejected', 0)
}

function recordLabel(lang, index, vars) {
  return namedText(lang, 'record.labels', index, vars).replace(/[;；]+\s*$/, '')
}

function askChoiceText(lang, multi) {
  return namedText(lang, 'ask.choice', multi ? 1 : 0) ?? ''
}

export function askPatchFromText(lang, key, vars = {}) {
  switch (key) {
    case 'ask.rejectQuestionsShape':
      return namedText(lang, 'ask.rejectQuestionsShape', 0)
    case 'ask.rejectDuplicateOptionLabels':
      return namedText(lang, 'ask.rejectDuplicateOptionLabels', 1, { 题号: vars.qid ?? vars.questionId ?? '' })
    case 'ask.rejectNothing': case 'ask.rejectUnknownOption':
    case 'ask.rejectSingleMultiple': case 'ask.rejectBlankCustom':
    case 'ask.rejectSingleBoth':
      return askReasonText(lang, key)
    case 'ask.answerRejectedError':
      return fmt(namedText(lang, 'ask.answerRejected', 0) + ' ' + (vars.reason ?? ''), {})
    case 'ask.distinctSelected':
      return namedText(lang, 'record.distinct', undefined, { 题号: vars.qid, 选中项: vars.selected })
    case 'ask.optionsLabel':
      return recordLabel(lang, 1, {})
    case 'ask.lateSelected': {
      const label = recordLabel(lang, 2, { 回答: vars.answer ?? '' })
      const answer = vars.answer ?? ''
      if (answer === '') return label
      return `${label}${lang === 'zh' ? '' : ' '}${answer}`
    }
    case 'ask.lateCustomAnswer':
      return recordLabel(lang, 3, { 回答: vars.custom ?? '' })
    case 'ask.lateSummary': {
      const title = namedText(lang, 'record.lateTitle', undefined, { 题号: vars.qid ?? '' })
      return vars.answer ? `${title} — ${vars.answer}` : title
    }
    case 'ask.lateIgnoreSummary':
      return namedText(lang, 'record.skipTitle', undefined, { 题号: vars.qid ?? '' })
    case 'ask.lateAnswer':
      return lateRecord(lang, vars, false)
    case 'ask.lateIgnore':
      return lateRecord(lang, vars, true)
    case 'ask.statusTimeout':
      return questionStateText(lang, vars, 'timeout')
    case 'ask.statusSkip':
      return questionStateText(lang, vars, 'skipped')
    case 'ask.statusReminder':
    case 'ask.statusSummary':
      return pendingNoticeLine(lang, 'update')
    case 'ask.skipReminder':
    case 'ask.skipSummary':
      return pendingNoticeLine(lang, 'skip')
    case 'ask.lateReminder':
    case 'ask.lateReminderSummary':
      return pendingNoticeLine(lang, 'answer')
    default:
      return key
  }
}

function questionStateText(lang, { qid, question }, state) {
  const title = [qid, question].filter(Boolean).join(' ')
  const lines = [recordLabel(lang, 0, { 题目: title }), questionStateLabel(lang, state)]
  if (state === 'timeout' && qid && question) lines.push(namedText(lang, 'record.timeoutNote'))
  return lines.join('\n')
}

function lateRecord(lang, face, ignored) {
  const lines = []
  const qid = face.qid ?? face.questionId ?? face.questionNumber ?? ''
  if (qid !== '') {
    lines.push(namedText(lang, ignored ? 'record.skipTitle' : 'record.lateTitle', undefined, { 题号: qid }))
  }
  const question = face.question === undefined || face.question === null ? '' : String(face.question)
  if (question !== '') lines.push(recordLabel(lang, 0, { 题目: question }))
  const options = face.options === undefined || face.options === null ? '' : String(face.options)
  const multi = face.multi === true || face.multiSelect === true || face.multiSelect === 'true'
  if (options !== '') {
    lines.push(recordLabel(lang, 1))
    lines.push(options)
  }
  lines.push(askChoiceText(lang, multi))
  if (ignored) {
    lines.push(namedText(lang, 'record.skipped'))
  } else if (face.answer) {
    lines.push(face.answer)
  }
  lines.push(namedText(lang, 'record.elapsed', undefined, { 秒数: face.delay ?? 0 }))
  return lines.join('\n')
}

const GUIDANCE_TEXTS = {
  reassessEffort: {
    zh: '优先完成决定交付结果的步骤；投入明显超出预估时，根据已有结果重新安排下一步。',
    en: 'Prioritize the steps that determine the outcome. When the work takes substantially more effort than expected, use what you’ve learned to decide what to do next.',
  },
  checkKeyFact: {
    zh: '下一步取决于尚未确认的事实时，先做一个低成本检查，确认最影响判断的事实。',
    en: 'If the next step depends on an unconfirmed fact, start with a low-cost check of the fact that matters most to the decision.',
  },
  deliverableFirst: {
    zh: '先做出满足交付条件的最小可用版本，再按实际收益完善。',
    en: 'Start with the smallest usable version that meets the delivery requirements, then refine it where that adds value.',
  },
  verifyBeforeDelivery: {
    zh: '交付前围绕验收条件集中检查，并说明验证结果。',
    en: 'Before delivery, check the result against the acceptance criteria and report what the checks showed.',
  },
  reuseVerification: {
    zh: '复用仍适用于当前成果的验证结果，把复测集中在受改动影响的部分。',
    en: 'Reuse verification results that still apply, and focus retesting on what changed or was affected.',
  },
  inspectFiles: {
    zh: '用 `glob` 找文件、`grep` 定位内容、`read` 查看相关段落。',
    en: 'Use `glob` to find files, `grep` to locate content, and `read` to inspect the relevant sections.',
  },
  groupIndependent: {
    zh: '把同一工作步骤中彼此独立的调用合在一起。',
    en: 'Group independent calls that belong to the same step.',
  },
  focusLongResults: {
    zh: '结果很长时，筛出当前判断所需的内容，保留关键结果和诊断。',
    en: 'For long results, keep what the current decision needs, including key findings and diagnostics.',
  },
  groupPtc: {
    zh: '在 PTC 模式下，把同一步骤中适合合批的调用放进同一个 `run_code` 程序。',
    en: 'In PTC mode, put calls from the same step that can be grouped into one `run_code` program.',
  },
  reuseMaterial: {
    zh: '已有材料足以支持当前判断时，直接复用；需要补充时，只读取相关的新内容。',
    en: 'Use material you’ve already read when it’s enough for the current decision. If you need more, read only the relevant new material.',
  },
  recordEvidence: {
    zh: '记录后续步骤会用到的事实和证据位置。',
    en: 'Record the facts and evidence locations that later steps will need.',
  },
  targetedEdits: {
    zh: '修改已有文件时，用 `edit` 更新需要变动的部分。',
    en: 'Use `edit` to update the parts of an existing file that need to change.',
  },
  replyLanguage: {
    zh: '用用户要求的语言回复。',
    en: 'Reply in the language the user requests.',
  },
  stayInScope: {
    zh: '围绕用户指定的目标和范围取材、推进。',
    en: 'Use sources and take steps that serve the user’s stated objective and scope.',
  },
  delegateClearly: {
    zh: '委派时，明确子代理的任务和交付物。',
    en: 'When delegating, give subagents a clear task and deliverable.',
  },
  tryDifferentApproach: {
    zh: '当前方法反复失败时，换一种方法尝试。',
    en: 'If the current approach keeps failing, try a different one.',
  },
}

export const GUIDANCE_TOOL_REQS = Object.freeze({
  inspectFiles: Object.freeze(['glob', 'grep', 'read']),
  targetedEdits: Object.freeze(['edit']),
})

export function guidanceSentence(lang, id) {
  const row = GUIDANCE_TEXTS[id]
  if (!row) return ''
  return lang === 'zh' ? row.zh : row.en
}

export function guidanceTexts(lang) {
  const out = {}
  for (const id of Object.keys(GUIDANCE_TEXTS)) out[id] = guidanceSentence(lang, id)
  return out
}

/** Compatibility names used by setup pages, tests, and older callers. */
export const TOKEN_GUIDANCE_IDS = Object.freeze([
  'reassessEffort', 'checkKeyFact', 'deliverableFirst', 'verifyBeforeDelivery',
  'reuseVerification', 'inspectFiles', 'groupIndependent', 'focusLongResults',
  'groupPtc', 'reuseMaterial', 'recordEvidence', 'targetedEdits',
  'replyLanguage', 'stayInScope', 'delegateClearly', 'tryDifferentApproach',
])
export const TOKEN_GUIDANCE_TOOL_REQS = GUIDANCE_TOOL_REQS

export function selectTokenGuidance(selection, facts) {
  const selected = new Set(selection ?? [])
  const hasTool = typeof facts?.hasTool === 'function' ? (name) => facts.hasTool(name) === true : () => false
  const ptc = facts?.ptcConfirmed === true
  const delegation = facts?.delegationEntry === true
  const out = []
  for (const id of TOKEN_GUIDANCE_IDS) {
    if (!selected.has(id)) continue
    if (id === 'groupPtc') {
      if (!ptc) continue
      out.push(id)
      continue
    }
    if (id === 'groupIndependent') {
      if (ptc && selected.has('groupPtc')) continue
      out.push(id)
      continue
    }
    const reqs = TOKEN_GUIDANCE_TOOL_REQS[id]
    if (reqs !== undefined) {
      if (!reqs.every((name) => hasTool(name))) continue
      out.push(id)
      continue
    }
    if (id === 'delegateClearly') {
      if (!delegation) continue
      out.push(id)
      continue
    }
    out.push(id)
  }
  return out
}

export function canonicalTokenGuidanceIds(ids) {
  const set = new Set(ids ?? [])
  const known = TOKEN_GUIDANCE_IDS.filter((id) => set.has(id))
  const unknown = [...set].filter((id) => !TOKEN_GUIDANCE_IDS.includes(id)).sort()
  return [...known, ...unknown]
}

export function renderTokenGuidance(lang, ids) {
  return (ids ?? []).map((id) => guidanceSentence(lang, id)).filter(Boolean).join('\n')
}

/** Retry ray for a job whose result couldn't be read. */
export function jobReadRetryLine(lang, jobId) {
  return lang === 'zh'
    ? `请用 \`async_wait\` 重试读取：targets 指定 \`{"kind":"job","id":${JSON.stringify(jobId)}}\`，\`wait_ms\` 传 0；无需重跑作业。`
    : `Retry with \`async_wait\`: target \`{"kind":"job","id":${JSON.stringify(jobId)}}\` and pass \`wait_ms\` 0; no need to rerun the job.`
}

export function t(lang, key, vars = {}) {
  if (key === 'wake.noSummaryFrom') {
    return lang === 'zh' ? `来自 ${vars.sender} 的消息没有摘要。` : `Message from ${vars.sender} has no summary.`
  }
  if (key === 'wake.noSummaryFallback') {
    return lang === 'zh' ? '收到一条没有摘要的消息。' : 'A message without a summary arrived.'
  }
  return askPatchFromText(lang, key, vars)
}

/** Agent-facing instructions written for this package (bilingual by agentLang). */
export function promptTexts(lang, declared = new Set(), opts = {}) {
  const zh = lang === 'zh'
  const oneShot = opts?.child === 'workflow'
  const discipline = [
    !oneShot && (zh ? '在授权范围内后台委派。按后端是否继承上下文编写任务书，给独立子代理完整的任务说明。记下后台作业和子代理标识，先推进独立工作，不轮询、不重复启动或重新派生来查进度。'
      : 'Delegate in the background within the granted scope. Match the brief to context inheritance; give independent subagents self-contained instructions. Track job and subagent IDs, do independent work first, and never poll, duplicate or redelegate work to check progress.'),
    !oneShot && declared.has('async_agent') && (zh ? '用 `async_agent` 创建后台子代理。' : 'Use `async_agent` for background delegation.'),
    !oneShot && (zh ? '每次等待前明确正在运行的工作及其进展或结果会如何影响下一步，确有需要才有界等待。到期后检查状态，再决定续等、排查异常、调整安排或结束回合。不为保持在线自动续等或增加预算，不因长期无输出或多次等待就终止任务。'
      : 'Before each bounded wait, identify the running work and how its progress or result affects the next step. Wait only when necessary. On timeout check status and decide whether to wait, investigate, change plans or end the turn. Never renew or extend a wait to stay online, or stop work just because it is quiet or has taken many waits.'),
    !oneShot && declared.has('async_wait') && (zh ? '用 `async_wait` 等运行中的作业或直接子代理。不指定目标时先检查就绪结果和运行中的工作，无工作就返回。作业正文随等待结果或完成消息直接送达，不重复领取；子代理答复另行送达。仅检查或补取遗漏内容时用 wait_ms=0。'
      : 'Use `async_wait` for running jobs or direct subagents. Without targets it checks ready results and active work first and returns if none is active. Job output arrives with the wait result or completion message; do not fetch it again. Subagent replies arrive separately. Use wait_ms=0 for an immediate check or missing output.'),
    !oneShot && (zh ? '没有可等的工作就继续可做的事。阶段已完成或只等后续派工、转交材料时，报告结果和所需输入并结束回合。后续消息仍可继续协作。外部事件不会自动唤醒会话；确需延时或监控时安排调度或执行实际检查，不为取得等待资格创建空睡眠作业。'
      : 'With no active dependency, continue available work. When this stage is done or only a future assignment or handoff remains, report results and needed input and end the turn. Later messages can resume collaboration. Do not assume external events wake the session. For real delays or monitoring, schedule or run the actual check; never create a dummy sleep job to qualify for waiting.'),
    oneShot && workflowChildDisciplineLine(lang),
    zh ? '提问和选项不用人称代词。用明确、可区分的角色名称指明执行者、授权者或归属对象，选项写清角色与动作，收到选择后按相同角色理解。未答或选择不答均不构成授权。'
      : 'Use no personal pronouns in questions or options. Give distinct role names for the actor, authorizer or owner. State each role and action in the options and keep the same meaning after selection. A missing or skipped answer grants no permission.',
  ].filter(Boolean).join('\n')
  return {
    discipline,
    toolJobsThird: zh
      ? '作业正文随 `async_wait` 的返回或完成消息送达。确需等待运行中的作业时才有界等待；只补取遗漏内容时指定作业编号并传 wait_ms=0。'
      : 'Job output arrives with an `async_wait` result or completion message. Wait only as needed for active jobs, with a bounded budget. For missing output, specify the job ID and wait_ms=0.',
    goalGuidance: zh
      ? '本会话允许继续已暂停的目标。只有当宿主工具 `get_goal` 显示当前目标处于“已暂停”状态时，才用 `async_goal` 传入原样的 `id` 和 `revision` 继续同一目标；写入结果不明时先查状态，不要重试。'
      : 'This session allows resuming a paused goal. Only when the host tool `get_goal` shows the current goal is paused, call `async_goal` with the exact `id` and `revision` to resume that same goal. If the write result is uncertain, check the state instead of retrying.',
    silentFailure: zh
      ? '命令纪律：在受限沙箱中运行命令时，捕获输出或重定向后没有可见输出并不能证明命令没有执行；先核对退出码和预期变化，必要时另用无副作用、直接显示结果的命令检查。确认能安全重复且已获授权再重试。'
      : 'Command discipline: in a confined sandbox, empty output after capturing or redirecting output doesn’t show whether the command ran. Check the exit code and expected effects; if needed, run a separate harmless check that displays its output directly. Retry only if safe and authorized.',
    disciplineSectionName: 'dsh-async-tools:discipline',
    goalSectionName: 'dsh-async-tools:goal',
    toolSectionName: 'dsh-async-tools:tools',
  }
}

/** Agent-facing text written for this package beyond the generated copy tables. */
function handText(lang, zh, en) {
  return lang === 'zh' ? zh : en
}

export function workflowAgentLimitLine(lang) {
  return handText(lang,
    '同时运行的子代理数已达上限，工作流没能启动所有子任务。请先核对已启动的任务及其结果，再决定是否重试。',
    'The active subagent limit prevented the workflow from starting all its tasks. Check which tasks started and what they did before retrying.')
}

/**
 * Identity context shadowing the host `subagent:identity` for workflow children.
 * @param {string} lang
 * @param {{ self?: string, parent?: string, id?: string }} [vars] - names when both are known, else only the agent id.
 */
export function workflowChildIdentityText(lang, { self, parent, id } = {}) {
  const named = typeof parent === 'string' && typeof self === 'string'
  if (lang === 'zh') {
    const first = named
      ? `你是被工作流脚本调用的一次性子代理。创建方是「${parent}」，你的名称是「${self}」，协作树的根代理是「lead」。`
      : `你的代理 ID 是「${id}」，暂时读不到所属的协作树。`
    return `${first}\n${workflowChildDisciplineLine(lang)} 不要用 send_message 给其他代理发消息。`
  }
  const first = named
    ? `You are a one-shot subagent started by a workflow script. Your creator is "${parent}", your name is "${self}", and the root agent of your collaboration tree is "lead".`
    : `Your agent id is "${id}". Your collaboration tree is unavailable right now.`
  return `${first}\n${workflowChildDisciplineLine(lang)} Do not message other agents with send_message.`
}

/** One-shot task discipline for workflow children, replacing the delegation and waiting sentences. */
export function workflowChildDisciplineLine(lang) {
  return handText(lang,
    '一次性任务：只把结果交给工作流脚本。若任务要求结构化结果，按 schema 调用 structured_output 提交，不能用文字回复代替提交。否则把完整结果直接写成最后一条回复，脚本将收到这段原文。',
    'One-shot task: return the result only to the workflow script. If a structured result is required, call structured_output with arguments matching its schema. A text reply cannot replace that submission. Otherwise, write the complete result as your final reply; the script receives that text verbatim.')
}
