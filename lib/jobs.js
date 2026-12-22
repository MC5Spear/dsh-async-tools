/** async_run tool and shared job launch/wait helpers. */
import path from 'node:path'
import { statSync } from 'node:fs'
import { guardEnabled } from './preset-binding.js'
import { parameterSchemaSpecToJsonSchema, defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { ESCALATION_TARGETS, WIDER_MODES, validateEscalationArgs, approveEscalation } from '@deepseek-ai/dsh-sandbox'
import { namedText } from './text.js'
import { LOG_PREFIX, clampedYield } from './config.js'
import { buildToolText, stateFrom } from './descriptions.js'
import {
  invalidParam, missingParam, workdirMissing, workdirNotDir, workdirUnverified,
  runningJobLines, contextUnavailableLine,
} from './text.js'
import { advanceJobView, jobOutcomeLines, renderJobRead, processJob, processSources, processOutcome, ringDelta, launchFailure } from './jobs-common.js'
import { silentFailureNotes } from './silent-failure.js'
import { getSharedBag } from './shared.js'
import { appendEcho } from './jobs-echo.js'
import {
  jobLine, jobFetchFailedLine,
} from './text.js'

const RUN_KEYS = ['command', 'description', 'workdir', 'yield_ms', 'sandbox_permissions', 'justification']

/**
 * Wait for the first result of a started job. Resolves on settlement, the
 * budget expiring, a user steer arriving, or cancellation; does not kill the job.
 */
export function isSteerMessage(agent, message) {
  try {
    const nextStep = agent?.inbox?.nextStep
    if (Array.isArray(nextStep)) {
      return nextStep.some(item => item?.id === message?.id)
    }
  } catch {}
  return false
}

export async function waitForFirstJob({ ctx, agent, jobId, timeoutMs, signal, lang }) {
  const ledger = getSharedBag(ctx).delivery
  const current = view => advanceJobView(ledger?.currentView?.(agent, jobId), view)
  let steer = false
  const controller = new AbortController()
  const offInserted = typeof ctx.on === 'function'
    ? ctx.on('agent/inbox/inserted', ({ agent: target, message }) => {
        if (target !== agent) return
        if (message?.source?.kind === 'user' && isSteerMessage(agent, message)) {
          steer = true
          controller.abort()
        }
      })
    : undefined
  const onAbort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  try {
    if (signal?.aborted) return { reason: 'cancelled', jobId, view: current() }
    try {
      if (agent.inbox?.nextStep?.some(m => m?.source?.kind === 'user')) return { reason: 'user-steer', jobId, view: current() }
    } catch {}
    const view = current(await ctx.jobs.wait(jobId, timeoutMs, agent.id, controller.signal))
    const terminal = view?.status === 'completed' || view?.status === 'killed' || view?.status === 'failed'
    if (terminal) return { reason: 'settled', jobId, view }
    if (steer) return { reason: 'user-steer', jobId, view }
    if (signal?.aborted) return { reason: 'cancelled', jobId, view }
    return { reason: 'budget', jobId, view }
  } catch (error) {
    if (steer) return { reason: 'user-steer', jobId, view: current() }
    if (signal?.aborted) return { reason: 'cancelled', jobId, view: current() }
    throw error
  } finally {
    if (typeof offInserted === 'function') offInserted()
    else if (offInserted && typeof offInserted.dispose === 'function') offInserted.dispose()
    signal?.removeEventListener('abort', onAbort)
  }
}

export function createRunTool(ctx, configView) {
  const build = (state, silentFailureGuard) => buildToolText('async_run', { ...state, silentFailureGuard })
  const initial = stateFrom(configView)
  const built = build(initial, false)
  let warning = build(initial, true).description
  const tool = defineTool({
    name: 'async_run',
    description: built.description,
    parameters: built.parameters,
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          text: { type: 'string', required: true },
          job_id: { type: 'string' },
          status: { type: 'string' },
          waited: { type: 'boolean' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value?.text ?? '' }],
    },
    async execute(args, exec) {
      const settings = configView.settings
      const lang = configView.agentLang === 'zh' ? 'zh' : 'en'
      const input = (typeof args === 'object' && args !== null) ? args : {}
      for (const key of Object.keys(input)) {
        if (!RUN_KEYS.includes(key)) {
          const list = lang === 'zh'
            ? `不支持的参数：${key}；支持的参数：${RUN_KEYS.join(', ')}`
            : `Unsupported parameter: ${key}; supported parameters: ${RUN_KEYS.join(', ')}`
          throw new ToolArgsError([list])
        }
      }
      if (typeof input.command !== 'string' || input.command.length === 0) {
        throw new ToolArgsError([typeof input.command === 'string' ? invalidParam(lang, 'command') : missingParam(lang, 'command')])
      }
      if (typeof input.description !== 'string' || input.description.trim().length === 0) {
        throw new ToolArgsError([typeof input.description === 'string' ? invalidParam(lang, 'description') : missingParam(lang, 'description')])
      }
      if (input.workdir !== undefined && (typeof input.workdir !== 'string' || input.workdir.length === 0)) {
        throw new ToolArgsError([invalidParam(lang, 'workdir')])
      }
      let yieldMs = settings.defaultYieldMs
      if (input.yield_ms !== undefined) {
        if (typeof input.yield_ms !== 'number' || !Number.isFinite(input.yield_ms)) {
          throw new ToolArgsError([invalidParam(lang, 'yield_ms')])
        }
        yieldMs = clampedYield(settings, input.yield_ms)
      }
      const agent = exec.agent
      if (agent === undefined || agent === null) {
        throw new ToolContextUnavailableError(contextUnavailableLine(lang))
      }
      const shellMode = ctx.shell?.sandboxMode
      const escalationModes = shellMode === undefined ? [] : [...ESCALATION_TARGETS]
      const sandboxPolicy = ctx.get('sandboxPolicy')
      if (shellMode !== undefined && !sandboxPolicy) {
        throw new Error(`${LOG_PREFIX} ctx.sandboxPolicy is required when the shell executor confines commands`)
      }
      const hasEscalation = input.sandbox_permissions !== undefined || input.justification !== undefined
      if (hasEscalation && escalationModes.length === 0) {
        throw new ToolArgsError([lang === 'zh'
          ? '当前组合不接受 sandbox_permissions 或 justification 参数'
          : 'This composition does not accept sandbox_permissions or justification'])
      }
      if (hasEscalation) {
        try {
          validateEscalationArgs(input.sandbox_permissions, input.justification)
        } catch (error) {
          throw new ToolArgsError([String(error?.message ?? error)])
        }
      }
      const standingPolicy = sandboxPolicy?.resolve({ session: agent.session })
      const wider = WIDER_MODES[standingPolicy?.mode] ?? []
      const approver = shellMode === undefined ? undefined : ctx.get('approval')
      const notStarted = namedText(lang, 'job.notStarted', 0)
      const checkCancelled = () => {
        if (exec.signal?.aborted) throw new Error(namedText(lang, 'job.waiterCancelled'))
      }
      checkCancelled()
      const canAsk = typeof approver?.request === 'function' && approver.effectivePolicy?.(agent.session) === 'ask'
      let approvedMode
      if (hasEscalation) {
        // The host helper accepts a non-widening request at the standing mode.
        // This tool must instead refuse before registration or process launch.
        if (!wider.includes(input.sandbox_permissions)) throw new Error(`${notStarted} ${namedText(lang, 'job.sandboxNotWider')}`)
        if (!canAsk) throw new Error(`${notStarted} ${namedText(lang, 'job.sandboxEscalation', 2)}`)
        try {
          approvedMode = await approveEscalation(
            { requestedMode: input.sandbox_permissions, justification: input.justification, effectiveMode: standingPolicy.mode, subject: 'command' },
            { approver, agent, callId: exec.callId, toolName: 'async_run', signal: exec.signal },
          )
        } catch (error) {
          const variants = { SANDBOX_ESCALATION_REJECTED: 0, SANDBOX_ESCALATION_CANCELLED: 1, SANDBOX_ESCALATION_UNAVAILABLE: 2 }
          const variant = exec.signal?.aborted ? 1 : variants[error?.code]
          if (variant === undefined) throw error
          throw new Error(`${notStarted} ${namedText(lang, 'job.sandboxEscalation', variant)}`, { cause: error })
        }
        checkCancelled()
      }
      const retryModes = canAsk && !hasEscalation ? wider : []
      const policy = approvedMode === undefined || standingPolicy === undefined
        ? standingPolicy
        : { ...standingPolicy, mode: approvedMode }
      let cwd
      try { cwd = await ctx.workingDirectory.ensure(agent, exec.signal) } catch (error) { throw launchFailure(ctx, agent, lang, error) }
      let workdir = cwd
      if (input.workdir !== undefined) {
        workdir = path.resolve(cwd, input.workdir)
        try {
          const stat = statSync(workdir)
          if (!stat.isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' })
        } catch (error) {
          if (error?.code === 'ENOENT') throw new Error(workdirMissing(lang, workdir))
          if (error?.code === 'ENOTDIR') throw new Error(workdirNotDir(lang, workdir))
          throw new Error(workdirUnverified(lang, workdir))
        }
      }
      let dshEnv
      try { dshEnv = ctx.shellEnv.collect(exec) } catch (error) { throw launchFailure(ctx, agent, lang, error) }
      const request = {
        command: input.command,
        workdir,
        dshEnv,
        onExpiry: 'none',
        ...(policy !== undefined ? { sandboxPolicy: policy } : {}),
      }
      checkCancelled()
      let spec
      try { spec = ctx.shell.resolve(request) } catch (error) { throw launchFailure(ctx, agent, lang, error) }
      let procRef
      let jobId
      let handleId
      const shared = getSharedBag(ctx)
      try {
        jobId = ctx.jobs.start({
          kind: settings.jobKind || 'async-command',
          label: input.description,
          owner: agent.id,
          toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId },
          output: processSources(() => procRef),
          run: handle => {
            handleId = handle.id
            const start = () => processJob(async (signal) => {
              // The registry calls run before it commits the job. Never start
              // the shell if start() subsequently rejects registration.
              await Promise.resolve()
              if (jobId !== handle.id || signal.aborted) throw Object.assign(new Error('not started'), { code: 'CANCELLED_BEFORE_EXECUTE' })
              procRef = await ctx.shell.execute({ ...spec, signal })
              return procRef
            }, (proc) => processOutcome(proc, retryModes), { executable: ctx.shell.program?.executable, workdir })
            return shared.delivery ? shared.delivery.producer(agent, handle, start) : start()
          },
        })
      } catch (error) {
        if (handleId !== undefined) shared.delivery?.registrationFailed?.(agent, handleId)
        throw launchFailure(ctx, agent, lang, error)
      }
      if (!(shared.commands instanceof Map)) shared.commands = new Map()
      shared.commands.set(jobId, input.command)
      if (!(shared.jobGuard instanceof Map)) shared.jobGuard = new Map()
      shared.jobGuard.set(jobId, {
        kind: 'command',
        command: input.command,
        escalated: approvedMode !== undefined,
        escalationModes,
        retryAvailable: retryModes.length > 0,
        get proc() { return procRef },
      })
      const ledger = shared.delivery
      await Promise.resolve()
      const first = await waitForFirstJob({ ctx, agent, jobId, timeoutMs: yieldMs, signal: exec.signal, lang })
      if (ledger) {
        const direct = ledger.firstReturn(agent, jobId, exec.callId, first.view)
        if (direct) return direct
      }
      if (first.reason === 'settled') {
        let read
        try {
          read = ctx.jobs.read(jobId, agent.id)
        } catch (error) {
          let view = first.view
          let status = view?.status ?? 'unknown'
          try {
            view = advanceJobView(view, await Promise.resolve(ctx.jobs.get(jobId, agent.id)))
            if (view?.status) status = view.status
          } catch {}
          return {
            text: [
              jobLine(lang, jobId, status),
              ...jobOutcomeLines(lang, view, true),
              jobFetchFailedLine(lang),
            ].join('\n'),
            job_id: jobId,
            status,
            waited: false,
            read_failed: true,
            read_error: String(error?.message ?? error),
          }
        }
        const live = configView.settings
        const limit = live.maxResultChars
        const rendered = renderJobRead(lang, jobId, read, live, {
          includeStatus: true, command: true,
          includeSpill: true,
          showLimitLine: true,
          limit,
        })
        let text = rendered.text
        text = appendEcho(text, 'command', input.command, live, lang, limit)
        const notes = silentFailureNotes({
          proc: procRef,
          collector: { text: () => ringDelta(read?.chunks ?? []) },
          command: input.command,
          escalated: approvedMode !== undefined,
          escalationModes,
          retryAvailable: retryModes.length > 0,
          guard: guardEnabled(ctx, live, agent),
          lang,
        })
        if (notes.length > 0) text = text.length > 0 ? `${text}\n${notes.join('\n')}` : notes.join('\n')
        return { text, job_id: jobId, status: rendered.job.status, waited: true }
      }
      const interrupted = first.reason === 'user-steer' || first.reason === 'cancelled'
      const live = configView.settings
      const status = first.view?.status === 'stopping' ? 'stopping' : 'running'
      const lines = status === 'stopping' ? [jobLine(lang, jobId, status)] : runningJobLines(lang, jobId, interrupted)
      const text = ledger ? ledger.runningReturn(agent, jobId, exec.callId, lines, true)
        : appendEcho(lines.join('\n'), 'command', input.command, live, lang)
      return { text, job_id: jobId, status, waited: true, reason: first.reason }
    },
  })
  tool.rebuildText = (state) => {
    const current = state ?? stateFrom(configView)
    const next = build(current, false)
    tool.description = next.description
    warning = build(current, true).description
    tool.parameters = parameterSchemaSpecToJsonSchema(next.parameters)
  }
  tool.rebuildState = () => stateFrom(configView)
  // The host checks definition identity between declaration and dispatch. Keep
  // each viewer stable and never query ctx.tools from an included registry.
  const views = new WeakMap()
  const viewFor = agent => {
    if (!agent || typeof agent !== 'object') return tool
    if (!views.has(agent)) views.set(agent, {
      ...tool,
      get description() { return guardEnabled(ctx, configView.cachedSettings ?? configView.settings, agent) ? warning : tool.description },
      get parameters() { return tool.parameters },
    })
    return views.get(agent)
  }
  Object.defineProperty(tool, 'registry', { value: {
    get(name, agent) { return name === tool.name ? viewFor(agent) : undefined },
    getAll(agent) { return [viewFor(agent)] },
  } })
  return tool
}
