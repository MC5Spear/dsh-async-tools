import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { alreadyCollected, collect, formatJobState, limitOutput } from './delivery.js'
import { t } from './i18n.js'

const live = job => job.status === 'running' || job.status === 'stopping'
const inputKinds = new Set(['user', 'agent-message', 'subagent-settled'])
const hasInput = agent => agent.inbox.nextStep.some(message => inputKinds.has(message.source.kind))
const PEEK_CHARS = 300
const PEEK_BYTES = 2048

function runningSummary(ctx, agent, job, lang) {
  const parts = [job.status]
  if (Number.isFinite(job.startedAt)) parts.push(`${Math.max(0, Math.round((Date.now() - job.startedAt) / 1000))}s`)
  const total = job.output?.total
  if (total === 0) parts.push(t(lang, 'wait.noOutput'))
  else if (typeof total === 'number' && total > 0) parts.push(t(lang, 'wait.outputBytes', { bytes: total }))
  const header = `${job.id} [${parts.join(', ')}]`
  if (!total || typeof ctx.jobs.readAt !== 'function') return header
  try {
    const from = Math.max(job.output?.earliest ?? 0, total - PEEK_BYTES)
    const snap = ctx.jobs.readAt(job.id, from, agent.id)
    const text = (snap?.chunks ?? [])
      .filter(chunk => chunk.channel !== 'log')
      .map(chunk => chunk.text)
      .join('')
      .trim()
    if (!text) return header
    const tail = text.length > PEEK_CHARS ? '…' + text.slice(-PEEK_CHARS).toWellFormed() : text.toWellFormed()
    return `${header}\n${t(lang, 'wait.tail')}: ${tail}`
  } catch {
    return header
  }
}

function waitTitle(args, config) {
  const lang = config.uiLang === 'zh' || config.uiLang === 'en' ? config.uiLang : config.agentLang
  const base = t(lang, 'wait.title')
  const ids = Array.isArray(args?.targets) ? args.targets.map(item => item?.id).filter(Boolean) : []
  const targetText = ids.length > 2 ? `${ids.slice(0, 2).join(', ')} +${ids.length - 2}` : ids.join(', ')
  const ms = Number.isFinite(args?.wait_ms) ? args.wait_ms : undefined
  const budget = ms === 0 ? t(lang, 'wait.checkNow')
    : ms > 0 ? `${Math.max(1, Math.round(ms / 1000))}s` : ''
  return [base, targetText, budget].filter(Boolean).join(' · ')
}

function queuedResult(agent, id) {
  return agent.inbox.nextStep.find(({ source }) =>
    source.kind === 'dsh-async-tools' && source.messageType === 'job-result' && source.jobId === id)
}

async function resolveTargets(ctx, agent, targets, signal) {
  const all = !targets.length
  const subagents = ctx.get('subagents')
  const descendants = subagents && (all || targets.some(target => target.kind === 'agent'))
    ? await subagents.listDescendants(subagents.rootOf(agent).id, signal)
    : []
  const children = descendants.filter(child => child.id !== agent.id)
  const jobs = ctx.jobs.list(agent.id).filter(job => !job.attached)
  if (all) {
    return {
      jobs: jobs.filter(job => live(job) || !alreadyCollected(agent, job.id) || queuedResult(agent, job.id)),
      children: children.filter(child => ctx.agents.get(child.id)?.status === 'running'),
      unknown: [],
    }
  }
  const result = { jobs: [], children: [], unknown: [] }
  for (const { kind, id } of targets) {
    const bucket = kind === 'job' ? result.jobs : result.children
    const found = kind === 'job' ? jobs.find(job => job.id === id)
      : children.find(child => child.path === id || child.id === id)
    if (!found) result.unknown.push(id)
    else if (!bucket.includes(found)) bucket.push(found)
  }
  return result
}

// Each live jobs.wait makes DSH mark its settlement as awaited. Abort only
// the remaining waits when the first job, child or incoming message wakes us.
async function waitForWork(ctx, agent, jobs, children, ms, signal) {
  const stop = new AbortController()
  const waiting = AbortSignal.any([stop.signal, signal])
  const { promise, resolve, reject } = Promise.withResolvers()
  const onAbort = () => reject(signal.reason)
  const timer = setTimeout(resolve, ms)
  const off = []
  try {
    signal.addEventListener('abort', onAbort, { once: true })
    signal.throwIfAborted()
    off.push(ctx.on('agent/inbox/inserted', ({ agent: recipient }) => {
      if (recipient === agent && hasInput(agent)) resolve()
    }))
    for (const child of children) {
      const worker = ctx.agents.get(child.id)
      if (worker?.status !== 'running') return
      // The caller's scoped listeners cannot see status changes in a child scope.
      off.push(worker.ctx.on('agent/status', event => {
        if (event.agent === worker && event.status === 'idle') resolve()
      }))
    }
    if (hasInput(agent)) return
    await Promise.race([promise, ...jobs.map(job => ctx.jobs.wait(job.id, ms, agent.id, waiting))])
  } finally {
    stop.abort()
    clearTimeout(timer)
    for (const dispose of off) dispose()
    signal.removeEventListener('abort', onAbort)
  }
}

async function check(ctx, config, { wait_ms, targets = [] }, { agent, signal, callId }) {
  const lang = config.agentLang
  if (!agent) throw new ToolContextUnavailableError('async_wait requires a session')
  if (!Number.isFinite(wait_ms) || wait_ms < 0 || targets.length > 10 || targets.some(item => !item.id.trim())) {
    throw new ToolArgsError([t(lang, 'wait.invalid')])
  }
  const { jobs, children, unknown } = await resolveTargets(ctx, agent, targets, signal)
  const childRunning = child => ctx.agents.get(child.id)?.status === 'running'
  if (wait_ms && !unknown.length && (jobs.length || children.length) && jobs.every(live) && children.every(childRunning)) {
    const ms = Math.min(config.maxWaitSec * 1000, Math.max(1000, wait_ms))
    await waitForWork(ctx, agent, jobs, children, ms, signal)
  }
  signal.throwIfAborted()
  const lines = unknown.map(id => `${t(lang, 'wait.unknown')}: ${id}`)
  if (hasInput(agent)) lines.push(t(lang, 'wait.input'))
  for (const child of children) {
    lines.push(`${child.path ?? child.id} [${childRunning(child) ? 'running' : child.reason ?? t(lang, 'wait.inactive')}]`)
  }
  const results = jobs.map(async ({ id }) => {
    const job = ctx.jobs.get(id, agent.id)
    const queued = queuedResult(agent, id)
    if (queued && agent.inbox.remove(queued.id)) return queued.content[0].text
    if (live(job)) return runningSummary(ctx, agent, job, lang)
    const line = `${id} [${formatJobState(job)}]`
    if (alreadyCollected(agent, id)) return line
    const header = line + '\n'
    return header + await collect(ctx, agent, job, config, header)
  })
  lines.push(...await Promise.all(results))
  return lines.length ? limitOutput(ctx, config, lines.join('\n'), { owner: agent.id, id: callId })
    : t(lang, 'wait.none')
}

export function registerWait(ctx, getConfig) {
  const lang = getConfig().agentLang
  return ctx.tools.register(defineTool({
    name: 'async_wait',
    host: 'independent',
    description: t(lang, 'wait.description'),
    parameters: {
      wait_ms: { type: 'number', required: true },
      targets: {
        type: 'array', description: t(lang, 'wait.targets'),
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            kind: { type: 'string', required: true, enum: ['job', 'agent'] },
            id: { type: 'string', required: true },
          },
        },
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_, text) => [{ type: 'text', text }],
    },
    execute: (args, exec) => check(ctx, getConfig(), args, exec),
    presentCall: args => ({ card: 'generic', title: waitTitle(args, getConfig()), kind: 'read' }),
  }))
}
