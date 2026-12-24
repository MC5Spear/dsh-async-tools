/** One server generation owns the live waterfalls, their deadlines and operation receipts. */
import { randomUUID } from 'node:crypto'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { t } from './text.js'
import { AskExecutions } from './ask-execution.js'
import { AskNotices } from './ask-notices.js'
import { operate } from './ask-operations.js'
export { AskTakeoverService } from './ask-remote.js'
export { ASK_STATUS_SOURCE } from './ask-constants.mjs'

// rc.3–rc.5 forward two Host-owned requests that this plugin must leave alone.
// A blocking deadline (`request.timeout`, distinct from `wait.timed`) is timed
// by the Host, which alone may let a Client watch or hold it: the plugin keeps
// no batch, record or timer and never calls `holdTimeout`. The Host protocol
// (`dsh-user-questions/src/types.ts:153–168`) sends either `wait` or
// `timeout: { id }`, never both. The Computer Use introduction
// (`dsh-cua/src/first-use.ts`) is a Host-emitted acknowledgement that reaches
// the waterfall with or without that deadline and never with `wait`; its
// identity is the fixed `question`, one of two Host-only `detail` texts and
// the single `Got it` option, all copied here so no CUA import is needed. A
// model or service question that reuses the text but carries `wait` (legacy,
// timed) keeps its ordinary handling, as does one that merely reuses the id.
const CUA_FIRST_USE_ID = 'cua-first-use'
const CUA_FIRST_USE_QUESTION = 'New feature: computer use'
const CUA_FIRST_USE_ACK = 'Got it'
const CUA_FIRST_USE_LEAD = 'DeepSeek Harness can now operate desktop apps for you.'
const CUA_FIRST_USE_REST = 'You will be asked to approve any app before the agent accesses it, actions run in the background whenever possible without taking over your mouse or keyboard unless you allow it, and pressing Stop in the conversation stops all operations. In Plugins → Computer use, you can turn this feature on or off and configure app permissions and preferences.'
const CUA_FIRST_USE_DETAILS = new Set([
  `${CUA_FIRST_USE_LEAD} ${CUA_FIRST_USE_REST}`,
  `${CUA_FIRST_USE_LEAD} Computer use needs the Accessibility and Screen Recording permissions. Open Plugin settings and grant them before you start. ${CUA_FIRST_USE_REST}`,
])

function isHostNotice(request) {
  if (request.timeout !== undefined) {
    // `QuestionTimeoutId` is a branded string at runtime (`dsh-brand`).
    return request.wait === undefined && typeof request.timeout?.id === 'string'
  }
  if (request.wait !== undefined || request.questions.length !== 1) return false
  const [item] = request.questions
  return !!item && item.id === CUA_FIRST_USE_ID && item.question === CUA_FIRST_USE_QUESTION &&
    item.intent === undefined && item.multiSelect !== true && CUA_FIRST_USE_DETAILS.has(item.detail) &&
    Array.isArray(item.options) && item.options.length === 1 && item.options[0]?.label === CUA_FIRST_USE_ACK
}

export function shouldTakeover(request, services, settings) {
  const agent = request?.agent
  if (!agent || !agent.session?.header || agent.session.header.origin === 'subagent' ||
      settings?.askTakeover !== true || services.agents?.get(agent.id) !== agent ||
      !Array.isArray(request.questions) || request.questions.some(q => q?.intent !== undefined) ||
      !Array.isArray(settings.boundPresets)) return { takeover: false }
  if (isHostNotice(request)) return { takeover: false }
  const preset = services.presetOf(agent)
  if (typeof preset !== 'string' || !settings.boundPresets.includes(preset)) return { takeover: false }
  return { takeover: true, agent }
}

function copyQuestions(input, lang) {
  const questions = new Map()
  const invalid = () => new Error(t(lang, 'ask.rejectQuestionsShape'))
  if (!input.length) throw invalid()
  for (const q of input) {
    if (!q || typeof q.id !== 'string' || !q.id || questions.has(q.id) || typeof q.question !== 'string' ||
        (q.options !== undefined && !Array.isArray(q.options))) throw invalid()
    const seen = new Set()
    const options = (q.options ?? []).map(({ label, description }) => {
      if (typeof label !== 'string' || (description !== undefined && typeof description !== 'string')) throw invalid()
      const key = JSON.stringify([label, description ?? ''])
      if (seen.has(key)) throw new Error(t(lang, 'ask.rejectDuplicateOptionLabels', { qid: q.id }))
      seen.add(key)
      return Object.freeze(description === undefined ? { label } : { label, description })
    })
    if ([q.header, q.detail].some(value => value !== undefined && typeof value !== 'string')) throw invalid()
    const context = Object.freeze({ ...(q.header === undefined ? {} : { header: q.header }),
      ...(q.detail === undefined ? {} : { detail: q.detail }) })
    questions.set(q.id, { id: q.id, question: q.question, context, options: Object.freeze(options),
      multiSelect: q.multiSelect === true, state: 'open', selected: [] })
  }
  return questions
}

export class AskBatchRegistry {
  generation = randomUUID()
  sessions = new Map()
  batches = new Map()
  operations = new Map()
  listeners = new Set()
  lifetime = new AbortController()
  configs = []
  gaps = []

  constructor({ timer, now = Date.now, readSnapshot, emit, agentOf, userQuestions, records }) {
    Object.assign(this, { timer, now, readSnapshot, emit, agentOf, userQuestions, records })
    this.executions = new AskExecutions(this)
    this.notices = new AskNotices(this)
    this.refreshConfig()
  }

  gap(kind, batchId) {
    this.gaps.push({ kind, batchId, at: this.now() })
    if (this.gaps.length > 256) this.gaps.shift()
  }

  session(id) {
    if (!this.sessions.has(id)) this.sessions.set(id, { revision: 0, history: new Map() })
    return this.sessions.get(id)
  }

  changed(id) {
    const revision = ++this.session(id).revision
    for (const notify of this.listeners) notify(id)
    return revision
  }

  refreshConfig() {
    const { askExtendMs, askAutoExtendMs } = this.readSnapshot()
    const last = this.configs.at(-1)
    if (last && last.askExtendMs === askExtendMs && last.askAutoExtendMs === askAutoExtendMs) return
    this.configs.push({ at: this.now(), askExtendMs, askAutoExtendMs })
    for (const id of this.sessions.keys()) this.changed(id)
  }

  async take(request, agent, next) {
    if (this.closed) return next()
    const receivedAt = this.now(), settings = this.readSnapshot()
    const questions = copyQuestions(request.questions, settings.agentLang)
    const { signal, wait } = request
    const batchId = randomUUID(), sessionId = agent.id
    const pending = Promise.withResolvers()
    const batch = { batchId, sessionId, agent, questions, receivedAt, signal, phase: 'attaching',
      expiresAt: receivedAt + settings.askTimeoutMs, pending, receipts: new Set() }
    this.executions.bind(request, batch)
    this.batches.set(batchId, batch)
    batch.abort = () => this.cancel(batch, signal?.reason)
    signal?.addEventListener('abort', batch.abort, { once: true })
    if (signal?.aborted) batch.abort()
    else if (wait?.timed === true) void this.hold(batch, wait.callId)
    else this.publish(batch)
    return pending.promise
  }

  async hold(batch, callId) {
    const release = new AbortController()
    const { signal, agent } = batch
    let iterator
    // Only the host may close the native timer. Releasing our claim before
    // askTimed's finally can restart an already elapsed native deadline.
    const close = () => {
      release.abort()
      void Promise.resolve(iterator?.return?.()).catch(() => this.gap('release', batch.batchId))
    }
    signal?.addEventListener('abort', close, { once: true })
    try {
      iterator = this.userQuestions().attachWait(agent, callId, release.signal)[Symbol.asyncIterator]()
      const frame = await iterator.next()
      if (signal?.aborted || batch.phase !== 'attaching') return
      if (frame.done || !Number.isFinite(frame.value?.remainingMs) || frame.value.remainingMs < 0) throw Error('attachWait')
      this.publish(batch)
    } catch {
      this.gap('attachWait', batch.batchId)
      this.cancel(batch, signal?.reason)
    }
  }

  publish(batch) {
    const now = this.now()
    for (const [id, session] of this.sessions) {
      for (const [key, item] of session.history) {
        if (item.ended === undefined || now - item.ended <= 86400000) continue
        const old = this.batches.get(key)
        if (old && old.phase !== 'expired') continue
        session.history.delete(key)
        if (this.batches.delete(key)) this.changed(id)
      }
    }
    // Keep a digest tombstone for this generation. Expiring a receipt must
    // never make its operation ID executable again.
    for (const entry of this.operations.values()) {
      if (entry.receipt && now - entry.at > 86400000 && entry.receipt.outcome !== 'pending' &&
          !entry.receipt.results?.some(item => this.batches.get(item.batchId)?.phase === 'open')) {
        delete entry.receipt
      }
    }
    batch.phase = 'open'
    const revision = this.changed(batch.sessionId)
    // `paused`/`pauseClicked`/`manual` live only here and on the batch object,
    // never in a persistent store (4.4): no batch is paused after a restart.
    batch.history = { batchId: batch.batchId, started: batch.receivedAt, revision, startRevision: revision,
      question: batch.questions.values().next().value.question, expiresAt: batch.expiresAt, deadlines: [batch.expiresAt],
      paused: false, manual: false, pauseClicked: false }
    this.session(batch.sessionId).history.set(batch.batchId, batch.history)
    this.arm(batch)
  }

  arm(batch) {
    batch.stop?.()
    // A paused batch keeps its wait without a timer; the queued callback of
    // the timer cleared by pause() may still fire and must not re-arm.
    if (batch.paused || !this.check(batch)) return
    try {
      batch.stop = this.timer.timeout(() => this.arm(batch), Math.max(0, Math.min(2147483647, batch.expiresAt - this.now())))
    } catch { this.cancel(batch) }
  }

  check(batch) {
    if (batch.phase !== 'open') return false
    // A paused batch has no running deadline: only its cancellation ends it.
    if (batch.signal?.aborted) batch.abort()
    else if (!batch.paused && this.now() >= batch.expiresAt) this.settle(batch, true)
    return batch.phase === 'open'
  }

  // 4.3 explicit pause. The remaining time is kept on the batch and the
  // deadline stays where it was; the wait itself is not interrupted.
  pause(batch) {
    if (!this.check(batch)) return false
    if (batch.paused) return true
    const now = this.now()
    batch.paused = { at: now, remainingMs: Math.max(0, batch.expiresAt - now) }
    batch.stop?.()
    batch.stop = undefined
    batch.history.paused = true
    // One-shot: this batch never auto-extends again, even after a resume.
    batch.history.pauseClicked = true
    batch.history.revision = this.changed(batch.sessionId)
    return true
  }

  resume(batch) {
    if (!this.check(batch)) return false
    if (!batch.paused) return true
    const now = this.now()
    batch.expiresAt = now + batch.paused.remainingMs
    batch.paused = undefined
    batch.history.paused = false
    batch.history.expiresAt = batch.expiresAt
    batch.history.deadlines.push(batch.expiresAt)
    batch.history.revision = this.changed(batch.sessionId)
    this.arm(batch)
    return true
  }

  seal(batch, phase) {
    batch.phase = phase
    batch.stop?.()
    batch.stop = undefined
    batch.signal?.removeEventListener('abort', batch.abort)
    if (batch.history) {
      // A batch cancelled while paused ends now, not at the deadline it outlived.
      batch.history.ended = batch.paused ? this.now() : Math.min(this.now(), batch.expiresAt)
      batch.history.endRevision = this.changed(batch.sessionId)
    }
  }

  cancel(batch, reason) {
    if (!['attaching', 'open'].includes(batch.phase)) return
    if (batch.phase === 'attaching') this.gap('before-first-frame', batch.batchId)
    for (const receipt of batch.receipts) receipt.cancelled = true
    this.seal(batch, 'cancelled')
    this.complete(batch, 'failed')
    batch.pending.reject(reason ?? new UserQuestionError('ASK_CANCELLED', 'ASK_CANCELLED'))
  }

  settle(batch, expired = false) {
    if (batch.phase !== 'open') return
    const qs = [...batch.questions.values()]
    if (!expired && qs.some(q => q.state === 'open')) return
    this.seal(batch, 'settling')
    for (const q of qs) if (q.state === 'open') q.state = 'expired'
    batch.value = { answers: qs.filter(q => q.state === 'answered').map(q => ({ id: q.id,
      selected: q.selected.map(i => q.options[i].label), ...(q.custom === undefined ? {} : { custom: q.custom }) })) }
    batch.pending.resolve(structuredClone(batch.value))
    if (!batch.execution) this.complete(batch, 'returned')
  }

  complete(batch, outcome) {
    if (batch.outcome) return
    batch.outcome = outcome
    for (const receipt of batch.receipts) receipt.outcome = outcome
    batch.receipts.clear()
    if (outcome === 'returned') {
      try { this.notices.initial(batch) } catch { this.gap('notice', batch.batchId) }
    }
    if (outcome === 'returned' && [...batch.questions.values()].some(q => q.state === 'expired')) {
      // The late queue needs only unanswered questions, not the original
      // execution, its parent program, signal or the completed answers.
      const { batchId, sessionId, agent, receivedAt, expiresAt, history, startSeq, timedProgram } = batch
      const questions = new Map([...batch.questions].filter(([, q]) => q.state === 'expired'))
      this.batches.set(batchId, { batchId, sessionId, agent, receivedAt, expiresAt, history, startSeq,
        timedProgram, phase: 'expired', questions })
      batch.phase = 'expired'
    } else this.batches.delete(batch.batchId)
    this.changed(batch.sessionId)
  }

  state(sessionId) {
    this.refreshConfig()
    const items = []
    for (const batch of this.batches.values()) {
      if (batch.sessionId !== sessionId) continue
      // Keep unfinished editors mounted across the tool policy/commit gap.
      // Only complete() promotes these rows to actionable late questions.
      if (!this.check(batch) && batch.phase !== 'settling' && batch.phase !== 'expired') continue
      const { batchId, phase, receivedAt, expiresAt, history, startSeq, timedProgram, paused } = batch
      for (const { id, state, question, context, options, multiSelect } of batch.questions.values()) {
        if (state !== (phase === 'open' ? 'open' : 'expired')) continue
        items.push({ batchId, sessionId, questionId: id, question, ...context, options, multiSelect, receivedAt, expiresAt, phase,
          revision: history.revision, autoExtended: !!history.automatic, timedProgram: !!timedProgram,
          paused: !!paused, ...(paused ? { remainingMs: paused.remainingMs } : {}),
          manualExtended: !!history.manual, pauseClicked: !!history.pauseClicked,
          ...(startSeq === undefined ? {} : { startSeq }) })
      }
    }
    return { sessionId, generation: this.generation, serverNow: this.now(), revision: this.session(sessionId).revision,
      configRevision: this.configs.length, items, lost: [] }
  }

  // Per session, the earliest running deadline. A session whose waiting
  // batches are all paused still needs the reminder but has no deadline to
  // time, so its row says `expiresAt: null` (13.2.5).
  discover(allowed) {
    const serverNow = this.now(), byId = new Map()
    for (const { sessionId, phase, expiresAt, paused } of this.batches.values()) {
      if (phase !== 'open' || !allowed(sessionId)) continue
      if (!paused && expiresAt <= serverNow) continue
      const previous = byId.get(sessionId)
      if (paused) {
        if (!previous) byId.set(sessionId, { sessionId, expiresAt: null, revision: this.session(sessionId).revision })
      } else if (!previous || previous.expiresAt === null || previous.expiresAt > expiresAt) {
        byId.set(sessionId, { sessionId, expiresAt, revision: this.session(sessionId).revision })
      }
    }
    return { generation: this.generation, serverNow, sessions: [...byId.values()] }
  }

  operate(principal, submission) { return operate(this, principal, submission) }

  disposeAll() {
    if (this.closed) return
    this.closed = true
    for (const batch of this.batches.values()) this.cancel(batch, batch.signal?.reason)
    this.lifetime.abort()
    this.listeners.clear()
    this.executions.dispose()
    this.notices.dispose()
    this.batches.clear()
    this.sessions.clear()
    this.operations.clear()
    return this.records?.close()
  }
}
