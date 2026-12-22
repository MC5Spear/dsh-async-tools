/** Shared job/process helpers and job-result rendering. */
import { accessSync, constants, statSync } from 'node:fs'
import { jobLine, namedText } from './text.js'
export * from './jobs-render.js'
import { escalationHintMarker, sandboxDenialMarker } from '@deepseek-ai/dsh-sandbox'

export const READ_DEADLINE_MS = 2000

/** A read or query begun before a synchronous registry event can finish
 * afterwards. A job cannot return from stopping or from a terminal status. */
export function advanceJobView(previous, next) {
  if (!previous) return next
  if (['completed', 'failed', 'killed'].includes(previous.status)) return previous
  if (previous.status === 'stopping' && !['completed', 'failed', 'killed'].includes(next?.status)) return previous
  return next ?? previous
}

export function sandboxNotes(sandbox, escalationModes = []) {
  if (sandbox?.runnerFailed) return [`[sandbox: the sandbox runner itself failed under ${sandbox.mode} mode — the command did not run; this is a sandbox problem, not a command failure]`]
  if (sandbox?.denied) {
    const notes = [sandboxDenialMarker(sandbox.mode)]
    if (escalationModes.length > 0) notes.push(escalationHintMarker('command'))
    return notes
  }
  return []
}

export function processOutcome(proc, escalationModes = []) {
  // The host ShellProcess has no detail field, so the outcome comes only from
  // status and exit code; there is no provider detail to preserve.
  // Providers without exit code: the outcome is unknown, never a made-up success.
  const base = proc.status === 'killed' || proc.signal != null
    ? { status: 'killed', detail: proc.signal != null ? `signal: ${proc.signal}` : 'killed before exit',
        ...(Number.isInteger(proc.exitCode) ? { exitCode: proc.exitCode } : {}) }
    : ['completed', 'failed'].includes(proc.status) && Number.isInteger(proc.exitCode)
      ? { status: proc.status === 'completed' && proc.exitCode === 0 ? 'completed' : 'failed', detail: `exit code: ${proc.exitCode}`, exitCode: proc.exitCode }
      : { status: 'failed' }
  if (proc.sandbox?.runnerFailed) {
    if (base.status === 'completed') base.status = 'failed'
    base.detail = ['not started', base.detail].filter(Boolean).join('; ')
  }
  const notes = sandboxNotes(proc.sandbox, escalationModes)
  if (notes.length === 0) return base
  return { ...base, detail: base.detail ? `${base.detail}; ${notes.join(' ')}` : notes.join(' ') }
}

// A rejection may follow real side effects. Only attribute a spawn error to
// the resolved shell itself, not a helper or a later communication failure.
export function spawnRejected(error, { executable, workdir } = {}) {
  if (!executable || !['ENOENT', 'EACCES'].includes(error?.code)) return false
  if (error.path !== undefined && error.path !== executable) return false
  if (error.syscall !== `spawn ${executable}` && !(error.path === executable && error.syscall === 'spawn')) return false
  try {
    if (!statSync(workdir).isDirectory()) return false
    accessSync(workdir, constants.X_OK)
    return true
  } catch { return false }
}

/** Record that a command never started, keeping the spawn error as detail. */
export function notStarted(error) {
  const message = error instanceof Error ? error.message : String(error)
  return { status: 'failed', detail: message.trim() ? `not started; ${message}` : 'not started' }
}

export function processSources(proc) {
  const source = (channel) => ({
    channel,
    read: (fromByte) => {
      const live = proc()
      return live === undefined ? { text: '', nextOffset: fromByte, lossy: false } : live.observed[channel].readFrom(fromByte)
    },
  })
  return [source('stdout'), source('stderr')]
}

export function processJob(start, outcome, shell) {
  const controller = new AbortController()
  let process
  const done = (async () => {
    try {
      process = await start(controller.signal)
      if (controller.signal.aborted) process.kill()
      await process.done
      if (process.status === 'killed' && typeof process.result === 'function') await process.result()
      return outcome(process)
    } catch (error) {
      if (!process && controller.signal.aborted && error?.code === 'CANCELLED_BEFORE_EXECUTE') return { status: 'killed', detail: 'not started' }
      const failure = process ? outcome(process) : { status: 'failed' }
      if (process?.sandbox?.runnerFailed) return { ...failure, detail: failure.detail + '; ' + String(error?.message ?? error) }
      if (spawnRejected(error, shell)) return notStarted(error)
      const detail = ['outcome unknown', failure.detail, String(error?.message ?? error)].filter(Boolean).join('; ')
      return { ...failure, status: failure.status === 'killed' ? 'killed' : 'failed', detail }
    }
  })()
  return {
    cancel: (reason) => {
      if (controller.signal.aborted) return
      controller.abort(reason)
      process?.kill()
    },
    done,
  }
}

export function launchFailure(ctx, agent, lang, error, kind = 'command') {
  const raw = String(error?.message ?? error).replace(/[\r\n\u2028\u2029]+/g, ' ')
  try { process.stderr.write(`[dsh-async-tools] ${kind}: ${raw}\n`) } catch {}
  const lines = [namedText(lang, 'job.notStarted', kind === 'command' ? 0 : 1)]
  const limit = error?.code === 'JOB_LIMIT_REACHED' ? parseJobLimit(error) : undefined
  if (limit !== undefined) {
    lines.push(namedText(lang, 'job.waitLimit', undefined, { 上限: limit }))
    try {
      for (const job of ctx.jobs.list(agent.id)) {
        if (job.owner === agent.id && ['running', 'stopping'].includes(job.status)) lines.push(jobLine(lang, job.id, job.status))
      }
    } catch {}
  } else lines.push(raw.slice(0, 500))
  return new Error(lines.join('\n'), { cause: error })
}

export function parseJobLimit(error) {
  const message = String(error?.message ?? error)
  const match = /limit:\s*(\d+)/i.exec(message)
  return match ? Number(match[1]) : undefined
}
