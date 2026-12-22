/** async_wait tool: unified waiting over jobs, subagents, and inbox messages. */
import { parameterSchemaSpecToJsonSchema, defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { clampedWait } from './config.js'
import { buildToolText, stateFrom } from './descriptions.js'
import {
  invalidParam, waitReturnReasonLine, noWorkLine, contextUnavailableLine,
  jobLine, jobFetchFailedLine, jobReadRetryLine, pendingNoticeLine, namedText,
} from './text.js'
import { advanceJobView, renderJobRead, ringDelta, jobOutcomeLines } from './jobs-common.js'
import { appendEcho } from './jobs-echo.js'
import { guardEnabled } from './preset-binding.js'
import { silentFailureNotes } from './silent-failure.js'
import { getSharedBag } from './shared.js'
import { LATE_ANSWER_EVENT, LATE_SKIP_MESSAGE_TYPE, ASK_STATUS_MESSAGE_TYPE, PACKAGE_SOURCE, wakesWait, isLateAnswerSource } from './interrupts.js'

const WAIT_KEYS = ['wait_ms', 'targets']
const MAX_TARGETS = 10
export const ZERO_WAIT_CHECK_MS = 1000
export const ZERO_WAIT_TOLERANCE_MS = 250
export const READ_DEADLINE_MS = 2000

function isTerminal(status) {
  return status === 'completed' || status === 'killed' || status === 'failed'
}

function jobState(view) {
  if (!view) return 'unknown'
  if (isTerminal(view.status)) return view.status
  if (view.status === 'running' || view.status === 'stopping') return view.status
  return 'unknown'
}

function agentState(row, live) {
  if (live && (live.status === 'running' || live.status === 'idle')) return live.status
  if (row?.activity === 'running') return 'running'
  if (row?.activity === 'inactive') return 'idle'
  return 'unknown'
}

function targetNotVisible(lang, id) {
  const error = new Error(namedText(lang, 'wait.notVisible', undefined, { 编号: id ?? '' }))
  error.code = 'TARGET_NOT_VISIBLE'
  return error
}

function queryFailure(lang, cause) {
  const error = new Error(namedText(lang, 'wait.queryUnconfirmed'))
  error.code = 'WAIT_QUERY_FAILED'
  if (cause !== undefined) error.cause = cause
  return error
}

function abortedError(lang) {
  const error = new Error(namedText(lang, 'wait.returnReason', 2))
  error.code = 'WAIT_ABORTED'
  return error
}

function isJobNotVisibleError(error) {
  const code = error?.code
  if (code === 'JOB_NOT_FOUND' || code === 'JOB_FOREIGN_SESSION' || code === 'JOB_OWNER_NOT_LIVE') return true
  const message = String(error?.message ?? error ?? '')
  return /unknown job|belongs to another session|no such job/i.test(message)
}

async function withinDeadline(promise, deadline, signal, lang) {
  // A caller can be interrupted just before the deadline check.
  Promise.resolve(promise).catch(() => {})
  if (signal?.aborted) throw abortedError(lang)
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw queryFailure(lang, new Error('check deadline exceeded'))
  return await new Promise((resolve, reject) => {
    let settled = false
    let timer
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      fn(value)
    }
    const onAbort = () => finish(reject, abortedError(lang))
    timer = setTimeout(() => finish(reject, queryFailure(lang, new Error('check deadline exceeded'))), remaining)
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      value => finish(resolve, value),
      error => finish(reject, error),
    )
  })
}

function delayWithin(ms, signal, lang) {
  if (signal?.aborted) return Promise.reject(abortedError(lang))
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    let timer
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortedError(lang))
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
  })
}

function isSteerInsert(agent, message) {
  try {
    const nextStep = agent?.inbox?.nextStep
    if (Array.isArray(nextStep)) return nextStep.some(item => item?.id === message?.id)
    const nextTurn = agent?.inbox?.nextTurn
    if (Array.isArray(nextTurn) && nextTurn.some(item => item?.id === message?.id)) return false
  } catch {}
  return false
}

function parseTargets(input, lang) {
  if (input.targets === undefined || input.targets === null) return []
  if (!Array.isArray(input.targets)) throw new ToolArgsError([invalidParam(lang, 'targets')])
  const out = []
  const seen = new Set()
  for (const raw of input.targets) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new ToolArgsError([invalidParam(lang, 'targets')])
    }
    for (const key of Object.keys(raw)) {
      if (key !== 'kind' && key !== 'id') {
        throw new ToolArgsError([lang === 'zh'
          ? `targets 项不支持的字段：${key}；仅支持 kind、id`
          : `Unsupported target field: ${key}; only kind and id are supported`])
      }
    }
    if (raw.kind !== 'job' && raw.kind !== 'agent') {
      throw new ToolArgsError([invalidParam(lang, 'targets.kind')])
    }
    if (typeof raw.id !== 'string' || raw.id.length === 0) {
      throw new ToolArgsError([invalidParam(lang, 'targets.id')])
    }
    const k = `${raw.kind}:${raw.id}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ kind: raw.kind, id: raw.id })
  }
  if (out.length > MAX_TARGETS) {
    throw new ToolArgsError([lang === 'zh'
      ? `一次最多等待 ${MAX_TARGETS} 个目标`
      : `At most ${MAX_TARGETS} targets can be waited on at once`])
  }
  return out
}

export function createWaitTool(ctx, configView) {
  const build = () => buildToolText('async_wait', stateFrom(configView))
  let built = build()
  const observations = new WeakMap()

  const service = (name) => {
    try { return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name] } catch { return undefined }
  }
  const liveSettings = () => configView.settings ?? configView
  const liveLang = () => ((configView.agentLang ?? configView.lang) === 'zh' ? 'zh' : 'en')
  const shared = getSharedBag(ctx)
  const jobGuardOf = (jobId) => {
    try { return shared?.jobGuard instanceof Map ? shared.jobGuard.get(jobId) : undefined } catch { return undefined }
  }
  const originalOf = (jobId) => {
    try { return shared?.commands instanceof Map ? shared.commands.get(jobId) : undefined } catch { return undefined }
  }
  const echoKindOf = (jobId, fallbackKind) => {
    const guard = jobGuardOf(jobId)
    if (guard?.kind === 'workflow') return 'workflow'
    if (guard?.kind === 'command') return 'command'
    return fallbackKind === 'workflow' ? 'workflow' : 'command'
  }

  const tool = defineTool({
    name: 'async_wait',
    description: built.description,
    parameters: built.parameters,
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          text: { type: 'string', required: true },
          waited: { type: 'boolean' },
          reason: { type: 'string' },
          targets: { type: 'array' },
          deliveries: { type: 'array' },
          notes: { type: 'array' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value?.text ?? '' }],
    },
    async execute(args, exec) {
      const startedAt = Date.now()
      const initialSettings = liveSettings()
      const initialLang = liveLang()
      const input = (typeof args === 'object' && args !== null) ? args : {}
      for (const key of Object.keys(input)) {
        if (!WAIT_KEYS.includes(key)) {
          throw new ToolArgsError([initialLang === 'zh'
            ? `不支持的参数：${key}；支持的参数：${WAIT_KEYS.join(', ')}`
            : `Unsupported parameter: ${key}; supported parameters: ${WAIT_KEYS.join(', ')}`])
        }
      }
      const agent = exec.agent
      if (agent === undefined || agent === null) {
        throw new ToolContextUnavailableError(contextUnavailableLine(initialLang))
      }
      const targets = parseTargets(input, initialLang)
      const untargeted = targets.length === 0
      const zeroWait = input.wait_ms === 0
      const budgetMs = zeroWait ? 0 : clampedWait(initialSettings, input.wait_ms)
      const budgetEnd = startedAt + budgetMs
      const zeroDeadline = startedAt + ZERO_WAIT_CHECK_MS
      const entryDeadline = zeroWait ? zeroDeadline : Math.min(budgetEnd, startedAt + READ_DEADLINE_MS)
      const ledger = shared?.delivery
      const targetJobIds = new Set(targets.filter(t => t.kind === 'job').map(t => t.id))
      const targetAgentIds = new Set(targets.filter(t => t.kind === 'agent').map(t => t.id))
      let fallbackUsed = 0
      const fallbackRemaining = () => {
        const max = Number(liveSettings().maxResultChars) || 12000
        return Math.max(0, max - fallbackUsed)
      }
      const fallbackConsume = (chars) => { fallbackUsed += Math.max(0, chars) }

      const diagnosticNotes = (jobId, read) => {
        const guard = jobGuardOf(jobId)
        if (!guard) return []
        const settings = liveSettings()
        const lang = liveLang()
        try {
          return silentFailureNotes({
            proc: guard.proc,
            command: guard.command,
            escalated: guard.escalated,
            retryAvailable: guard.retryAvailable,
            escalationModes: Array.isArray(guard.escalationModes) ? guard.escalationModes : [],
            guard: guardEnabled(ctx, settings, agent),
            lang,
            collector: { text: () => ringDelta(read?.chunks ?? []) },
          })
        } catch { return [] }
      }

      const lang = initialLang
      const deadline = zeroWait ? zeroDeadline : budgetEnd
      const pollMs = Math.max(50, Number(initialSettings.pollIntervalMs) || 500)
      const controller = new AbortController()
      const { signal } = controller
      const offs = []
      const views = new Map()
      const checkedJobs = new Map()
      // Only a successful owner-scoped check admits a job here. Merge live
      // events into checked views, never treating stopping as a wake reason.
      const stopping = new Map()
      const updateView = (id, view) => {
        const latest = advanceJobView(views.get(id) ?? stopping.get(id), ledger?.currentView?.(agent, id))
        views.set(id, advanceJobView(latest, view))
      }
      const children = new Map()
      const pendingChanges = new Map()
      const signals = new Set()
      const previous = observations.get(agent) ?? new Map()
      observations.set(agent, previous)
      const states = () => targets.map(({ kind, id }) => ({
        kind, id, state: kind === 'job' ? jobState(views.get(id)) : children.get(id) ?? 'unknown',
      }))
      let receipts
      const deliveries = []
      const notes = []
      let waited = false
      let uncertain = false
      let wake
      let timer
      let triggerId
      const trigger = (reason, id) => {
        if (wake) return
        triggerId = id
        wake = reason
        controller.abort()
      }
      const onAbort = () => trigger('cancelled')
      const lateKinds = new Set()
      const onMessage = message => {
        const source = message?.source
        if (!source || source.kind === 'tool-jobs') return
        if (source.kind === 'user') return trigger('user-steer')
        if (untargeted && source.kind === PACKAGE_SOURCE && source.messageType === ASK_STATUS_MESSAGE_TYPE && source.form === 'system-notice') {
          lateKinds.add('update')
          return trigger('message')
        }
        if (untargeted && isLateAnswerSource(source)) {
          lateKinds.add(source.messageType === LATE_SKIP_MESSAGE_TYPE ? 'skip' : 'answer')
          return trigger('message')
        }
        if (!wakesWait(message)) return
        const sender = source.senderSessionId
        if (children.has(sender)) {
          let current
          try { current = service('agents')?.get?.(sender)?.status } catch {}
          if (current === 'running' || current === 'idle') children.set(sender, current)
        }
        if (untargeted) return trigger('message', sender)
        if (targetAgentIds.has(sender)) {
          signals.add(sender)
          if (children.has(sender)) trigger('message', sender)
        }
      }
      const onStatus = ({ agent: child, status }) => {
        if (!child || (!untargeted && !targetAgentIds.has(child.id))) return
        if (status !== 'running' && status !== 'idle') return
        pendingChanges.set(child.id, status)
        if (children.has(child.id) && children.get(child.id) !== status) {
          children.set(child.id, status)
          if (!untargeted) trigger('agent-change', child.id)
          else if (waited && !uncertain && !waitable()) trigger('no-work')
        }
      }
      const settled = job => {
        if (!isTerminal(job?.status) || (job.owner !== undefined && job.owner !== agent.id)) return
        if (targetJobIds.has(job.id)) {
          views.set(job.id, job)
          trigger('target-settled', job.id)
        } else if (untargeted && job.owner === agent.id) trigger('message')
      }
      const report = reason => {
        const snapshot = states()
        const lines = [...deliveries.flatMap((d, i) => {
          const last = deliveries.findLastIndex(item => item.job_id === d.job_id) === i
          return last ? [d.text, ...(receipts?.get(d.job_id) ?? [])] : [d.text]
        }), ...notes]
        if (reason === 'no-work') lines.push(noWorkLine(lang, waited ? 2 : 0))
        if (reason === 'message' && triggerId) lines.push(`${namedText(lang, 'wait.trigger', 0)} ${triggerId}`)
        else if (reason === 'message' && !deliveries.length && !lateKinds.size) lines.push(namedText(lang, 'wait.trigger', 2))
        if (reason === 'message' && lateKinds.size) lines.push(pendingNoticeLine(lang, lateKinds.size === 1 ? [...lateKinds][0] : 'update'))
        if (reason === 'agent-change') lines.push(`${namedText(lang, 'wait.trigger', 1)} ${triggerId}`)
        if (reason === 'checked' && !notes.length && !uncertain) lines.push(namedText(lang, 'wait.checked'))
        const reasonLine = waitReturnReasonLine(lang, reason)
        if (reasonLine) lines.push(reasonLine)
        if (uncertain || reason === 'unconfirmed') {
          if (!waited) lines.push(lang === 'zh' ? '本次未进入等待。' : 'No wait was started.')
          if (reason === 'unconfirmed') lines.push(noWorkLine(lang, 1))
          lines.push(lang === 'zh'
            ? '状态查询失败或未及时完成。可用 async_wait（wait_ms=0）重查，无需重跑任务。'
            : 'A status check failed or did not finish in time. Recheck with async_wait (wait_ms=0); do not rerun the task.')
        }
        for (const row of snapshot) {
          if (row.kind === 'job' && deliveries.some(d => d.job_id === row.id)) continue
          lines.push(row.kind === 'job' ? jobLine(lang, row.id, row.state) : `${row.kind} ${row.id}: ${row.state}`)
          if (row.kind === 'job') {
            lines.push(...(receipts?.get(row.id) ?? []))
            lines.push(...jobOutcomeLines(lang, views.get(row.id), ledger?.isCommand?.(agent, row.id)))
          }
        }
        if (reason !== 'cancelled') {
          for (const [id, state] of children) {
            if (state !== 'unknown' && (!untargeted || id === triggerId || !previous.has(id))) previous.set(id, state)
          }
        }
        const body = lines.join('\n')
        ledger?.expectTool?.(agent, exec.callId, body)
        return { text: body, waited, reason, ...(triggerId ? { trigger_id: triggerId } : {}), targets: snapshot, deliveries, notes }
      }

      // Query each requested object once per snapshot. A slow directory must
      // not serialize all job checks or keep a cancelled wait alive.
      const query = (fn, end) => withinDeadline(Promise.resolve().then(() => {
        if (signal.aborted || Date.now() >= end) throw queryFailure(lang)
        return fn()
      }), end, signal, lang)
      const checkJobs = async end => {
        if (untargeted) {
          const list = await query(() => ctx.jobs.list(agent.id), end)
          if (!Array.isArray(list)) throw queryFailure(lang)
          const visible = new Set(list.map(view => view.id))
          for (const id of views.keys()) if (!visible.has(id)) views.delete(id)
          for (const view of list) updateView(view.id, view)
          return
        }
        await Promise.all([...targetJobIds].map(async id => {
          try {
            const view = await query(() => ctx.jobs.get(id, agent.id), end)
            if (view?.id !== id || (view.owner !== undefined && view.owner !== agent.id)) throw targetNotVisible(lang, id)
            checkedJobs.set(id, view)
            updateView(id, view)
            if (jobState(view) === 'unknown') uncertain = true
          } catch (error) {
            checkedJobs.delete(id)
            if (error?.code === 'TARGET_NOT_VISIBLE' || isJobNotVisibleError(error)) throw targetNotVisible(lang, id)
            uncertain = true
          }
        }))
      }
      const checkChildren = async (end, retry) => {
        if (!untargeted && !targetAgentIds.size) return
        const serviceApi = service('subagents')
        if (!serviceApi?.listDescendants) {
          if (targetAgentIds.size) throw queryFailure(lang)
          return
        }
        const until = Math.min(end, Date.now() + Math.max(100, Math.min(1000, pollMs)))
        let rows
        while (true) {
          rows = await query(() => serviceApi.listDescendants(agent.id, signal), end)
          if (!Array.isArray(rows)) throw queryFailure(lang)
          const missing = [...targetAgentIds].find(id => !rows.some(row => row.id === id))
          if (!missing) break
          if (Date.now() >= end) throw queryFailure(lang)
          if (!retry || Date.now() >= until) throw targetNotVisible(lang, missing)
          await delayWithin(Math.min(50, until - Date.now()), signal, lang)
        }
        const direct = rows.filter(row => row.depth === 1 && row.parentId === agent.id)
        for (const id of targetAgentIds) {
          if (!direct.some(row => row.id === id)) throw targetNotVisible(lang, id)
        }
        children.clear()
        for (const row of direct) {
          if (!untargeted && !targetAgentIds.has(row.id)) continue
          const state = pendingChanges.get(row.id) ?? agentState(row, service('agents')?.get?.(row.id))
          pendingChanges.delete(row.id)
          children.set(row.id, state)
          if (state === 'unknown') uncertain = true
        }
      }
      const snapshot = async (end, retry) => {
        uncertain = false
        const guard = async task => {
          try { await task } catch (error) {
            if (error?.code === 'TARGET_NOT_VISIBLE') throw error
            uncertain = true
          }
        }
        await Promise.all([guard(checkJobs(end)), guard(checkChildren(end, retry))])
        for (const [id, state] of children) {
          if (signals.has(id)) trigger('message', id)
          if (!untargeted && state !== 'unknown' && previous.has(id) && previous.get(id) !== state) trigger('agent-change', id)
          if (state !== 'unknown' && !previous.has(id)) previous.set(id, state)
        }
      }
      const waitable = () => [...views.values()].some(v => ['running', 'stopping'].includes(v?.status)) ||
        [...children.values()].includes('running')
      const collect = () => {
        if (!ledger) return
        const ready = ledger.collectReady(agent, { untargeted, targetJobs: targetJobIds, callId: exec.callId, recover: zeroWait, views, checkedJobs })
        receipts = ready.receipts
        deliveries.push(...ready.deliveries)
        notes.push(...ready.notes)
      }
      const deliver = async () => {
        const end = Math.min(deadline, Date.now() + READ_DEADLINE_MS)
        ledger?.readyCount(agent.id)
        const candidates = [...views.values()].filter(v => v && (isTerminal(v.status)
          ? targetJobIds.has(v.id) || (zeroWait && untargeted && ledger?.retryable?.(agent, v.id))
          : zeroWait && ['running', 'stopping'].includes(v.status)))
        candidates.sort((a, b) => Number(isTerminal(b.status)) - Number(isTerminal(a.status)))
        for (const view of candidates) {
          const id = view.id
          const terminal = isTerminal(view.status)
          if (Date.now() >= end || exec.signal?.aborted) { uncertain = true; break }
          try {
            if (ledger) {
              const pending = ledger.readForWait(agent, view)
              if (pending?.then) await withinDeadline(pending, end, exec.signal, lang)
              continue
            }
            if (fallbackRemaining() <= 0) break
            let read = ctx.jobs.read(id, agent.id)
            if (read?.then) read = await withinDeadline(read, end, exec.signal, lang)
            const live = liveSettings()
            const limit = fallbackRemaining()
            const rendered = renderJobRead(lang, id, read, live, {
              includeStatus: terminal, includeSpill: true, showLimitLine: true, limit,
            })
            let body = appendEcho(rendered.text, echoKindOf(id, view.kind), originalOf(id), live, lang, limit)
            if (!body) continue
            const chars = Math.min(limit, rendered.bodyChars + body.length - rendered.text.length)
            fallbackConsume(chars)
            if (terminal) {
              const diag = diagnosticNotes(id, read)
              if (diag.length) body += `\n${diag.join('\n')}`
            }
            deliveries.push({ job_id: id, status: view.status, text: terminal ? body : `${jobLine(lang, id, view.status)}\n${body}` })
          } catch {
            notes.push(`${id}: ${jobFetchFailedLine(lang)} ${jobReadRetryLine(lang, id)}`)
          }
        }
        collect()
      }
      try {
        const off = ctx.jobs.events?.subscribe?.({ owners: 'all' }, event => {
          if (event.type === 'stopping' && event.job.owner === agent.id) {
            if (views.has(event.job.id)) updateView(event.job.id, event.job)
            else if (untargeted || targetJobIds.has(event.job.id)) stopping.set(event.job.id, event.job)
          }
          if (event.type === 'settled') settled(event.job)
        })
        offs.push(typeof off === 'function' ? off : () => off?.dispose?.())
        offs.push(ctx.on('agent/inbox/inserted', ({ agent: subject, message }) => {
          if (subject?.id === agent.id && isSteerInsert(agent, message)) onMessage(message)
        }, { global: true }))
        offs.push(ctx.on('agent/status', onStatus, { global: true }))
        offs.push(ctx.on('agent/disposed', ({ agent }) => onStatus({ agent, status: 'idle' }), { global: true }))
        offs.push(ctx.on(LATE_ANSWER_EVENT, payload => {
          if (!untargeted || payload?.agentId !== agent.id) return
          lateKinds.add(payload.kind === 'ignore' ? 'skip' : payload.kind === 'answer' ? 'answer' : 'update')
          trigger('message')
        }))
        if (exec.signal?.aborted) onAbort()
        else exec.signal?.addEventListener('abort', onAbort, { once: true })
        let priorSteer = false
        try {
          for (const message of agent.inbox?.nextStep ?? []) {
            if (!untargeted && message?.source?.kind === 'user') priorSteer = true
            else onMessage(message)
          }
        } catch {}
        if (!zeroWait && untargeted && ledger?.readyCount(agent.id)) trigger('message')
        // An existing steer precludes suspension, not access checks. Give all
        // targets one bounded lookup, without retrying a missing relationship.
        if (!wake) await snapshot(priorSteer ? Math.min(entryDeadline, Date.now() + ZERO_WAIT_TOLERANCE_MS) : entryDeadline, !zeroWait && !priorSteer)
        if (priorSteer && !exec.signal?.aborted) trigger('user-steer')
        if (!wake && !zeroWait && Date.now() >= deadline) trigger('budget')
        if (!wake && !untargeted && [...views.values()].some(v => isTerminal(v?.status))) trigger('target-settled')
        if (!zeroWait && !wake && waitable()) {
          waited = true
          timer = setTimeout(() => trigger('budget'), Math.max(0, deadline - Date.now()))
          for (const id of targetJobIds) {
            if (wake || !views.has(id)) continue
            try {
              if (ledger) offs.push(ledger.waitStarted(agent, id, exec.callId))
              Promise.resolve(ctx.jobs.wait(id, Math.max(0, deadline - Date.now()), agent.id, signal)).then(settled, () => {})
            } catch {}
          }
          while (!wake) {
            await delayWithin(pollMs, signal, lang).catch(() => {})
            if (wake) break
            await snapshot(Math.min(deadline, Date.now() + READ_DEADLINE_MS), false)
            if (!untargeted && [...views.values()].some(v => isTerminal(v?.status))) trigger('target-settled')
            if (untargeted && ledger?.readyCount(agent.id)) trigger('message')
            if (!wake && !waitable() && !uncertain) trigger('no-work')
          }
        }
        if (wake === 'cancelled') return report(wake)
        if (wake === 'target-settled' || (!wake && zeroWait)) await deliver()
        else collect()
        return report(wake ?? (uncertain && !waitable() ? 'unconfirmed'
          : zeroWait ? (deliveries.length ? 'drained' : 'checked') : 'no-work'))
      } finally {
        clearTimeout(timer)
        controller.abort()
        exec.signal?.removeEventListener('abort', onAbort)
        for (const off of offs) {
          try { if (typeof off === 'function') off() } catch {}
        }
      }
    },
  })

  // defineTool rejects missing and mistyped values before the handler runs.
  // Keep its schema validation for every call that passes this field check.
  const execute = tool.execute
  tool.execute = async (args, exec) => {
    const ms = args?.wait_ms
    if (!Number.isFinite(ms) || ms < 0) {
      throw new ToolArgsError([namedText(liveLang(), 'wait.waitMs', ms === undefined ? 0 : 1)])
    }
    return execute(args, exec)
  }

  tool.rebuildText = (state) => {
    const next = buildToolText('async_wait', state ?? stateFrom(configView))
    tool.description = next.description
    tool.parameters = parameterSchemaSpecToJsonSchema(next.parameters)
  }
  tool.rebuildState = () => stateFrom(configView)
  return tool
}
