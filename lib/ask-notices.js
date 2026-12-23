import { createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { ASK_STATUS_SOURCE, ASK_STATUS_MESSAGE_TYPE, ASK_REMINDER_MESSAGE_TYPE,
  LATE_ANSWER_SOURCE, LATE_ANSWER_MESSAGE_TYPE, LATE_SKIP_MESSAGE_TYPE, LATE_ANSWER_EVENT } from './interrupts.js'
import { t } from './text.js'

function messageOf(source, body) {
  const { kind, messageType, callId } = source
  const origin = JSON.stringify({ kind, messageType, system: true, callId })
  return createUserMessage({ source, content: [{ type: 'text', text: `${origin}\n${body}` }] })
}
const numbered = q => q.options.map(({ label, description }, i) => ({ number: i + 1, label,
  ...(description ? { description } : {}) }))
const ambiguous = q => q.selected.some(i => q.options.filter(o => o.label === q.options[i].label).length > 1)
const inbox = agent => [...agent.inbox.nextStep, ...agent.inbox.nextTurn]

const prompt = q => [q.context.header, q.question, q.context.detail].filter(value => value !== undefined).join('\n')

function recordOf(q) {
  const options = numbered(q)
  const selectedOptions = (q.selected ?? []).map(i => options[i]).filter(Boolean)
  const state = q.state === 'answered' ? 'answered' : q.state === 'skipped' ? 'skipped' : 'expired'
  return {
    id: q.id,
    question: q.question,
    ...(q.context?.header === undefined ? {} : { header: q.context.header }),
    ...(q.context?.detail === undefined ? {} : { detail: q.context.detail }),
    options: q.options.map(o => ({ label: o.label, ...(o.description === undefined || o.description === '' ? {} : { description: o.description }) })),
    multiSelect: q.multiSelect === true,
    state,
    selected: selectedOptions.map(o => o.number),
    selectedOptions,
    ...(typeof q.custom === 'string' ? { custom: q.custom } : {}),
    ambiguous: ambiguous(q),
  }
}

function distinct(lang, q) {
  const options = numbered(q)
  return [`${JSON.stringify(q.id)} ${prompt(q)}`,
    `${t(lang, 'ask.optionsLabel')} ${JSON.stringify(options)}`,
    t(lang, 'ask.distinctSelected', { qid: q.id, selected: JSON.stringify(q.selected.map(i => options[i])) }),
    ...(q.custom === undefined ? [] : [t(lang, 'ask.lateCustomAnswer', { custom: JSON.stringify(q.custom) })])].join('\n')
}

export class AskNotices {
  tracking = new Map()
  watching = new WeakSet()
  constructor(registry) { this.registry = registry }

  initial(batch) {
    const lang = this.registry.readSnapshot().agentLang
    const { agent, batchId, execution: row, startSeq } = batch
    const questions = [...batch.questions.values()]
    const entries = []
    for (const q of questions) {
      if (q.state === 'answered' && !ambiguous(q)) continue
      const text = q.state === 'answered' ? distinct(lang, q)
        : t(lang, q.state === 'skipped' ? 'ask.statusSkip' : 'ask.statusTimeout', { qid: q.id, question: prompt(q) })
      entries.push({ questionId: q.id, question: q.question, ...q.context, state: q.state, skipped: q.state === 'skipped', text })
    }
    if (!entries.length) return
    const exec = row?.exec
    const text = entries.map(e => e.text).join('\n\n')
    const source = { kind: ASK_STATUS_SOURCE, messageType: ASK_STATUS_MESSAGE_TYPE, form: 'system-notice', system: true,
      summary: t(lang, 'ask.statusSummary'), version: 1, initial: true, batchId, text, entries,
      questionIds: entries.map(e => e.questionId), questions: questions.map(({ id, state, selected }) => ({ id, state, selected })),
      records: questions.map(recordOf),
      ...(exec ? { callKind: exec.parent ? 'ptc' : 'direct', rootCallId: exec.rootCallId, callId: exec.callId } : {}),
      ...(startSeq === undefined ? {} : { startSeq }) }
    const message = messageOf(source, text)
    if (row) row.messageId = message.id
    this.tracking.set(message.id, { agent, batchId, message, text: message.content[0].text, initial: true })
    agent.inject(message)
  }

  late(batch, q, receipt) {
    const { agent, sessionId, batchId } = batch
    if (this.registry.agentOf(sessionId) !== agent) return 'failed'
    const lang = this.registry.readSnapshot().agentLang
    const skipped = q.state === 'skipped', options = numbered(q), selected = q.selected.map(i => options[i])
    const elapsedMs = Math.max(0, this.registry.now() - batch.receivedAt)
    const answer = [ ...(selected.length ? [t(lang, 'ask.lateSelected', { answer: JSON.stringify(selected) })] : []),
      ...(q.custom === undefined ? [] : [t(lang, 'ask.lateCustomAnswer', { custom: JSON.stringify(q.custom) })]) ].join('\n')
    const summary = t(lang, skipped ? 'ask.lateIgnoreSummary' : 'ask.lateSummary', { qid: q.id })
    const questionNumber = [...batch.questions.values()].findIndex(entry => entry.id === q.id) + 1
    const text = t(lang, skipped ? 'ask.lateIgnore' : 'ask.lateAnswer', { qid: q.id, question: prompt(q),
      options: options.length ? JSON.stringify(options) : '', multi: q.multiSelect, delay: Math.round(elapsedMs / 1000), answer })
    const source = { kind: LATE_ANSWER_SOURCE, form: 'notice', messageType: skipped ? LATE_SKIP_MESSAGE_TYPE : LATE_ANSWER_MESSAGE_TYPE,
      batchId, skipped, ignored: skipped, questionId: q.id, question: q.question, ...q.context, options, multi: q.multiSelect,
      ...(questionNumber > 0 ? { questionNumber } : {}),
      selected, ...(q.custom === undefined ? {} : { custom: q.custom }), elapsedMs, text, summary }
    const message = messageOf(source, text)
    const pending = [...this.tracking.values()].some(item => item.agent === agent && !item.initial && !item.claimed)
    const channel = agent.status !== 'idle' ? 'steer' : pending ? 'inject' : 'followup'
    if (typeof agent[channel] !== 'function') return 'failed'
    const item = { agent, batchId, skipped, receipt, text: message.content[0].text }
    this.tracking.set(message.id, item)
    try { agent[channel](message) } catch {
      this.registry.gap('late-send', batchId)
      if (!item.claimed && !inbox(agent).some(m => m.id === message.id)) {
        this.tracking.delete(message.id)
        return 'unknown'
      }
    }
    if (item.discarded) return 'failed'
    this.registry.emit(LATE_ANSWER_EVENT, { agentId: sessionId, questionId: q.id,
      kind: skipped ? 'ignore' : 'answer', summary, messageId: message.id })
    this.watch(agent)
    return receipt.outcome
  }

  watch(agent) {
    if (this.watching.has(agent)) return
    this.watching.add(agent)
    void Promise.resolve().then(() => agent.whenIdle()).then(() => {
      this.watching.delete(agent)
      if (this.registry.closed || this.registry.agentOf(agent.id) !== agent) return
      if (agent.status !== 'idle') return this.watch(agent)
      const remaining = inbox(agent).map(m => this.tracking.get(m.id)).filter(item => item && !item.initial && !item.reminded)
      if (!remaining.length) return
      const key = remaining.every(i => i.skipped) ? 'ask.skipReminder' : remaining.some(i => i.skipped) ? 'ask.statusReminder' : 'ask.lateReminder'
      const summary = t(this.registry.readSnapshot().agentLang, key)
      for (const item of remaining) item.reminded = true
      agent.followup(messageOf({ kind: LATE_ANSWER_SOURCE, form: 'reminder', messageType: ASK_REMINDER_MESSAGE_TYPE, summary }, summary))
    }).catch(() => {
      this.watching.delete(agent)
      for (const item of this.tracking.values()) if (item.agent === agent && !item.initial && !item.claimed) {
        this.registry.gap('late-wake', item.batchId)
        item.receipt.outcome = 'unknown'
        this.registry.changed(agent.id)
      }
    })
  }

  observe({ agent, message, turn }, discarded) {
    const item = this.tracking.get(message.id)
    if (!item || item.agent !== agent || (discarded && item.moving)) return
    if (!discarded) {
      item.claimed = true
      item.turn = turn
      item.attempt = undefined
      item.restore = false
      return
    }
    this.registry.gap('notice-discarded', item.batchId)
    this.tracking.delete(message.id)
    item.discarded = true
    if (item.receipt) {
      item.receipt.outcome = 'failed'
      this.registry.changed(agent.id)
    }
  }

  // Both supported loops clear a claim at step/start, before prepareRequest.
  // Only a continuous failed step with no append or model attempt is eligible.
  // The host returns pre-step claims itself. Never write during session/event.
  initialEvent(session, { type, data, seq }) {
    for (const item of this.tracking.values()) {
      if (!item.initial || item.agent.session !== session || item.appended) continue
      if (type === 'user/message' && (data.id === item.message.id || data.source?.batchId === item.batchId && data.source.initial)) {
        item.appended = true
        continue
      }
      if (!item.claimed) continue
      if (type === 'step/start' && data.turn === item.turn && !item.attempt && Number.isSafeInteger(seq)) {
        item.attempt = { step: data.step, seq }
        continue
      }
      const attempt = item.attempt
      if (!attempt) {
        if (type === 'turn/end' && data.turn === item.turn && ['error', 'aborted'].includes(data.reason?.kind)) {
          item.restore = 'returned-only'
        }
        continue
      }
      if (seq !== attempt.seq + 1 || type === 'step/start' || type === 'assistant/message' || type === 'assistant/attempt') {
        attempt.uncertain = true
      }
      attempt.seq = seq
      if (data.turn !== item.turn) continue
      if (type === 'step/end' && data.step === attempt.step) attempt.ended = true
      if (type === 'turn/end' && attempt.ended && !attempt.uncertain && ['error', 'aborted'].includes(data.reason?.kind)) {
        item.restore = true
      }
    }
  }

  idle(agent) {
    const restoring = [...this.tracking.values()].filter(item => item.restore && item.agent === agent &&
      !item.appended && !item.attempt?.uncertain)
    if (!restoring.length) return
    const order = new Map(agent.inbox.nextTurn.map((m, i) => [m.id, i]))
    restoring.sort((a, b) => (order.get(a.message.id) ?? Infinity) - (order.get(b.message.id) ?? Infinity))
    for (const item of restoring) {
      const returnedOnly = item.restore === 'returned-only'
      item.restore = false
      try {
        if (this.registry.closed || this.registry.agentOf(agent.id) !== agent || agent.status !== 'idle') continue
        const same = m => m.id === item.message.id || (m.source?.batchId === item.batchId && m.source.initial)
        const queued = inbox(agent).filter(same)
        item.claimed = false
        if (!queued.length) {
          if (!returnedOnly) agent.inject(item.message)
          else this.registry.gap('notice-not-returned', item.batchId)
          continue
        }
        // returnClaims prepends every claimed message to next-turn, but a new
        // turn only takes one. Move only our unchanged original back to its
        // next-step queue; do not remove, wake or reorder any other sender.
        const [original] = queued
        if (queued.length !== 1 || original.id !== item.message.id || original.source?.batchId !== item.batchId ||
            original.content?.[0]?.text !== item.text || !agent.inbox.nextTurn.some(same)) continue
        item.moving = true
        if (agent.inbox.remove(original.id) && !inbox(agent).some(same)) agent.inject(original)
      } catch { this.registry.gap('notice-restore', item.batchId) }
      finally { item.moving = false }
    }
  }

  // A claim precedes pre-step policy. A blocked turn can consume it without
  // writing the message; an interrupted turn may instead put the original back.
  event(session, event) {
    this.initialEvent(session, event)
    const { type, data, surfaceOp } = event
    if (type === 'user/message' && surfaceOp === 'append') {
      const item = this.tracking.get(data.id)
      if (!item?.receipt || item.agent.session !== session || !item.claimed) return
      const accepted = data.source?.batchId === item.batchId && data.source.kind === LATE_ANSWER_SOURCE &&
        data.source.questionId === item.receipt.questionId && data.source.messageType ===
          (item.skipped ? LATE_SKIP_MESSAGE_TYPE : LATE_ANSWER_MESSAGE_TYPE) &&
        data.content?.some(block => block.type === 'text' && block.text === item.text)
      item.receipt.outcome = accepted ? 'returned' : 'unknown'
      if (!accepted) this.registry.gap('late-content', item.batchId)
      this.tracking.delete(data.id)
      this.registry.changed(item.agent.id)
    } else if (type === 'turn/end') {
      for (const [id, item] of this.tracking) {
        if (!item.receipt || item.agent.session !== session || !item.claimed || item.turn !== data.turn) continue
        let queued
        try { queued = inbox(item.agent).some(m => m.id === id) } catch { /* Unconfirmed, not a rejection. */ }
        if (queued) {
          item.claimed = false
          this.watch(item.agent)
          continue
        }
        item.receipt.outcome = queued === false ? 'failed' : 'unknown'
        this.registry.gap('late-not-admitted', item.batchId)
        this.tracking.delete(id)
        this.registry.changed(item.agent.id)
      }
    }
  }

  stream(options) {
    if (!isAgentLoopRequest(options)) return
    for (const [id, item] of this.tracking) {
      if (!item.initial || item.agent.id !== options.sessionId) continue
      const matches = options.messages.filter(m => m.role === 'user' && m.id === id &&
        m.content?.some(block => block.type === 'text' && block.text.includes(item.text)))
      if (!item.claimed || matches.length !== 1) this.registry.gap('first-model-input', item.batchId)
      this.tracking.delete(id)
    }
  }

  dispose(agent) {
    for (const [id, item] of this.tracking) if (!agent || item.agent === agent) {
      this.registry.gap('notice-unconfirmed', item.batchId)
      if (item.receipt) item.receipt.outcome = 'unknown'
      this.tracking.delete(id)
    }
  }
}
