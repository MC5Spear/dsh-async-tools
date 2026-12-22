/** Match the RC tool-jobs wire format, including producer-limited notices.
 * Labels and details are data, never sources of job identity. */
import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import { PACKAGE_SOURCE, JOB_RESULT_MESSAGE_TYPE } from './interrupts.js'
import { namedText } from './text.js'
import { Context } from '@deepseek-ai/cordis'

const toolJobs = await import('@deepseek-ai/dsh-tool-jobs').catch(() => undefined)
const scopes = await import('@deepseek-ai/dsh-scope').catch(() => undefined)

// Management tools may be hidden without removing the scoped subscriber.
export function hasNativeJobNotices(ctx, agent) {
  if (!toolJobs?.apply || !scopes || !ctx.registry || !agent.ctx) return undefined
  try {
    const jobs = ctx.fiber?.committed?.jobs
    if (!jobs) return undefined
    const runtime = ctx.registry.get(toolJobs.apply)
    if (runtime && runtime.callback !== toolJobs.apply) return undefined
    const chain = scopes.scopeChainOf(scopes.scopeOf(agent.ctx))
    if (ctx[Context.root] !== agent.ctx[Context.root] || ctx[Context.isolate].jobs !== agent.ctx[Context.isolate].jobs) return undefined
    let changing = false
    for (const fiber of runtime?.fibers ?? []) {
      const scope = scopes.scopeOf(fiber.ctx)
      if (scope !== undefined && !chain.includes(scope)) continue
      if (fiber.state !== 2 || !fiber.committed?.jobs) changing = true
      else if (fiber.committed.jobs === jobs) return true
    }
    return changing ? undefined : false
  } catch { return undefined }
}

export function parseNotice(message, jobs) {
  if (message.source?.kind !== 'tool-jobs' || message.source.form !== 'notice') return
  if (message.content?.length !== 1 || message.content[0].type !== 'text') return
  const body = message.content[0].text
  if (!body) return
  if (body === 'background job ended; use job_list for id.' || 'job_list'.startsWith(body)) return { short: true }
  for (const job of jobs) {
    const prefix = `background job ${job.id}`
    if (!body.startsWith(prefix)) continue
    const raw = (job.label ?? '').trimStart()
    const line = raw.indexOf('\n')
    const label = boundContextSummary(line < 0 ? raw : `${raw.slice(0, line)}…`)
    const detail = job.progress ?? job.detail
    const status = `[status: ${job.status}${detail === undefined ? '' : `, ${detail}`}]`
    const head = `${prefix} (${job.kind}: ${label}) finished ${status}`
    if (body.startsWith(`${head}. Output:\n`)) return { job, inline: body.slice(head.length + 10) }
    if (body === `${head}. Read its output with job_output.` || body === `${head}. No new output.`) return { job }
    const action = '\nDone; job_output.'
    const suffix = `\n[notice truncated]${action}`
    if (body === prefix + action || (body.endsWith(suffix) && head.startsWith(body.slice(0, -suffix.length)))) return { job }
  }
}

const labelOrId = (label, jobId) => label || jobId

export function completionMessage(lang, deliveries, notes, deferred = false, noteEntries = []) {
  const body = [...deliveries.map(d => d.text), ...notes].join('\n')
  // One identity per job: a job delivered in several parts is listed once.
  // The card title uses the job name, falling back to the ID when absent or
  // empty; `statusLine` is the body's own status line for the card (13.4).
  const jobs = []
  for (const d of deliveries) {
    if (!jobs.some(j => j.jobId === d.job_id)) jobs.push({ jobId: d.job_id, label: labelOrId(d.label, d.job_id), status: d.status })
  }
  const summary = jobs.length === 1 ? namedText(lang, 'job.resultTitle', undefined, { 作业: jobs[0].label.slice(0, 120) })
    : jobs.length ? namedText(lang, 'job.resultsTitle', undefined, { 数量: jobs.length }) : namedText(lang, 'job.pendingTitle', deferred ? 0 : 1)
  // Each deferred note entry carries its complete note text it came from,
  // matched by its unique status line; notes that match no entry stay extras.
  // Labels are normalized like delivered entries: non-empty value or jobId,
  // without trimming, so old/minimal callers still get a renderable name.
  const noteEntriesOut = noteEntries.map(entry => {
    if (entry === null || typeof entry !== 'object') return entry
    const label = labelOrId(entry.label, entry.jobId)
    const normalized = entry.label === label ? entry : { ...entry, label }
    if (typeof normalized.text === 'string') return normalized
    const statusLine = typeof normalized.statusLine === 'string' ? normalized.statusLine : ''
    const match = statusLine === '' ? undefined : notes.find(note => typeof note === 'string'
      && (note === statusLine || note.startsWith(statusLine + '\n')))
    return match === undefined ? normalized : { ...normalized, text: match }
  })
  return createUserMessage({
    content: [{ type: 'text', text: body }],
    source: {
      kind: PACKAGE_SOURCE, plugin: PACKAGE_SOURCE, owner: PACKAGE_SOURCE, form: 'notice',
      messageType: JOB_RESULT_MESSAGE_TYPE, resultType: JOB_RESULT_MESSAGE_TYPE,
      summary, jobs, jobIds: jobs.map(j => j.jobId), deferred,
      entries: deliveries.map(d => ({ jobId: d.job_id, label: labelOrId(d.label, d.job_id), status: d.status, statusLine: d.statusLine, text: d.text })),
      noteEntries: noteEntriesOut, text: body,
    },
  })
}
