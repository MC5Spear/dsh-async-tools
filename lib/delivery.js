import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import { t } from './i18n.js'
import { hasTool } from './presets.js'

// The registry retains finished jobs. Only their IDs are needed to exclude old
// completions from the next untargeted wait. Output stays in DSH.
const collected = new WeakMap()

export function alreadyCollected(agent, id) {
  return collected.get(agent)?.has(id) ?? false
}

export function formatJobState(job) {
  if (job.status === 'completed' && job.exitCode !== undefined && job.exitCode !== 0) {
    return `failed, exit code ${job.exitCode}`
  }
  if (job.status === 'completed' && job.exitCode === 0) return 'completed, exit code 0'
  return job.status
}

function characterCount(text) {
  let count = text.length
  const pairs = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g
  while (pairs.test(text)) count--
  return count
}

export function limitOutput(ctx, config, text, {
  owner, id, paths = [], lost = false, mixed = false, status = '', toolName = 'async_wait',
}) {
  const { maxResultChars: limit, agentLang: lang } = config
  if (!lost && text.length + status.length <= limit) return text + status

  function preview(files, retained) {
    const note = files.length
      ? `${t(lang, lost ? 'wait.fragments' : 'wait.full')}\n${files.map(path => `spillPath: ${path}`).join('\n')}`
      : t(lang, 'wait.unavailable')
    const snapshot = retained ? `\n${t(lang, 'wait.retained')}: ${retained}` : ''
    const footer = `\n${lost ? t(lang, 'wait.partial') + ' ' : ''}${note}${snapshot}${status}`
    if (text.length + footer.length <= limit) return text + footer
    const total = characterCount(text)
    const markerOf = omitted => `\n… ${t(lang, 'wait.truncated', { omitted, total })} …\n`
    const available = limit - footer.length
    let marker = markerOf(1)
    let head, tail
    // 按字符串长度限制输出，截取时保留完整的代理对。省略字数增加一位时重新截取。
    do {
      const compact = available - marker.length < 2
      if (compact) marker = '\n…\n'
      const room = Math.max(0, available - marker.length)
      head = text.slice(0, Math.ceil(room / 2)).replace(/[\uD800-\uDBFF]$/, '')
      tail = text.slice(text.length - Math.floor(room / 2)).replace(/^[\uDC00-\uDFFF]/, '')
      if (compact) break
      marker = markerOf(total - characterCount(head) - characterCount(tail))
    } while (head.length + marker.length + tail.length > available)
    return (head + marker + tail).toWellFormed() + footer
  }

  // Shell spill files are per stream. One path may cover stdout but omit
  // stderr entirely. Keep the original paths if the ring already lost bytes.
  if (!mixed && (paths.length || lost)) return preview(paths)
  const store = owner && ctx.get('spillStore')
  if (!store) return preview(paths)
  return store.saveText({
    owner: { sessionId: owner },
    source: { kind: 'tool', toolName, callId: id, label: 'output' },
    suggestedName: `${id}.txt`, content: text,
  }).then(
    ref => lost ? preview(paths, ref.locator) : preview([ref.locator]),
    () => preview(paths),
  )
}

// Consume before the first await. In the same settlement dispatch, scoped
// tool-jobs listeners may otherwise inline and consume the command output.
export function readResult(ctx, job, config) {
  const read = ctx.jobs.read(job.id, job.owner)
  const visible = read.chunks.filter(chunk => chunk.channel !== 'log')
  const stream = stderr => visible.filter(chunk => (chunk.channel === 'stderr') === stderr)
    .map(chunk => chunk.text).join('')
  const out = stream(false)
  const err = stream(true)
  const sections = [out, err && `[stderr]\n${err}`, read.result].filter(Boolean)
  const body = sections.join('\n')
  const lost = read.lossy || visible.some(chunk => chunk.gapBefore)
  const detail = job.detail ?? ''
  const exit = `exit code: ${job.exitCode}`
  const status = job.exitCode !== undefined
    ? `${detail && detail !== exit ? '\n' + detail : ''}\n[${exit}]`
    : `\n[${job.status}${detail ? ': ' + detail : ''}]`
  return limitOutput(ctx, config, body || t(config.agentLang, 'wait.empty'), {
    owner: job.owner, id: job.id, paths: job.output.spillPaths, lost, status,
    mixed: sections.length > 1, toolName: job.kind === 'async-command' ? 'async_run' : 'async_wait',
  })
}

export function collect(ctx, agent, job, config, header) {
  if (!collected.has(agent)) collected.set(agent, new Set())
  collected.get(agent).add(job.id)
  return readResult(ctx, job, { ...config, maxResultChars: config.maxResultChars - header.length })
}

function active(agent) {
  return hasTool(agent, 'async_run') || hasTool(agent, 'async_wait')
}

export function installDelivery(ctx, getConfig) {
  // Even with inlineOutputBytes=0 the native notice asks for job_output.
  // Withdraw it while still queued, only for sessions we deliver results to.
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (message.source.kind === 'tool-jobs' && active(agent)) agent.inbox.remove(message.id)
  })
  ctx.jobs.events.subscribe({ owners: 'scope' }, event => {
    if (event.type !== 'settled' || event.awaited || event.cause === 'teardown') return
    const { job } = event
    if (job.attached || !job.owner) return
    const agent = ctx.agents.get(job.owner)
    if (!agent || !active(agent)) return
    const label = boundContextSummary((job.description || job.label).split(/\r?\n/, 1)[0])
    const header = `${label} [${job.id}] (${formatJobState(job)})\n`
    const source = {
      kind: 'dsh-async-tools', messageType: 'job-result', jobId: job.id, label,
      form: 'notice', summary: label, status: job.status,
      durationMs: job.finishedAt - job.startedAt,
      ...(job.exitCode !== undefined && { exitCode: job.exitCode }),
    }
    function deliver(result) {
      if (ctx.agents.get(job.owner) !== agent) return
      const text = header + result
      const message = createUserMessage({ source, content: [{ type: 'text', text }] })
      if (agent.status === 'idle') agent.followup(message)
      else agent.inject(message)
    }
    const result = collect(ctx, agent, job, getConfig(), header)
    if (typeof result === 'string') deliver(result)
    else void result.then(deliver).catch(error => ctx.logger.warn('async-tools: job delivery failed', error))
  })
}
