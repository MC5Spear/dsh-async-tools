import { randomUUID } from 'node:crypto'
import { questionTitle } from './contract.js'

function answerFor(question, answer = {}) {
  const { id, selected, custom } = answer
  if (!question || question.id !== id || !Array.isArray(selected) ||
      selected.some(index => !Number.isInteger(index) || !question.options?.[index]) ||
      (custom !== undefined && typeof custom !== 'string') ||
      (!question.multiSelect && selected.length + Number(Boolean(custom)) > 1)) {
    throw new TypeError('Invalid answer')
  }
  return { id, selected, ...(custom && { custom }) }
}

function hostAnswer({ options }, answer) {
  const selected = answer.selected.map(index => {
    const { label, description } = options[index]
    const repeated = options.some((item, i) => i !== index && item.label === label)
    return repeated ? `${label} · ${description || '#' + (index + 1)}` : label
  })
  return { ...answer, selected }
}

function remaining(batch) {
  return batch.frozenMs ?? Math.max(0, batch.deadline - Date.now())
}

export class AskRegistry {
  batches = new Map()

  constructor(changed, notify) {
    this.changed = changed
    this.notify = notify
  }

  list(agent) {
    return Array.from(this.batches.values()).filter(b => b.agent === agent).map(b => ({
      id: b.id, questions: b.questions, answers: [...b.answers.values()],
      expired: b.expired, paused: b.frozenMs !== undefined, remainingMs: remaining(b),
      extendSec: b.extendSec, autoExtendSec: b.autoExtendSec,
      autoExtended: b.autoExtended, canAutoExtend: b.canAutoExtend,
    }))
  }

  ask({ agent, questions, signal }, config) {
    signal?.throwIfAborted()
    const { promise, resolve, reject } = Promise.withResolvers()
    const batch = {
      id: randomUUID(), agent, questions, answers: new Map(), expired: false,
      deadline: Date.now() + config.askTimeoutSec * 1000,
      extendSec: config.askExtendSec, autoExtendSec: config.askAutoExtendSec,
      canAutoExtend: config.askAutoExtendSec > 0, autoExtended: false,
      resolve, reject, signal,
    }
    batch.abort = () => this.close(batch, signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
    signal?.addEventListener('abort', batch.abort, { once: true })
    this.batches.set(batch.id, batch)
    this.schedule(batch)
    this.changed(agent.id)
    return promise
  }

  schedule(batch) {
    clearTimeout(batch.timer)
    if (batch.frozenMs === undefined) {
      batch.timer = setTimeout(() => this.close(batch), remaining(batch))
    }
  }

  close(batch, error) {
    clearTimeout(batch.timer)
    batch.signal?.removeEventListener('abort', batch.abort)
    if (error) {
      this.batches.delete(batch.id)
      batch.reject(error)
    } else {
      const answers = batch.questions.filter(q => batch.answers.has(q.id))
        .map(q => hostAnswer(q, batch.answers.get(q.id)))
      batch.resolve({ answers })
      batch.questions = batch.questions.filter(q => !batch.answers.has(q.id))
      if (batch.questions.length) {
        batch.expired = true
        batch.answers.clear()
        batch.canAutoExtend = false
        this.notify(batch.agent, 'expired', { questions: batch.questions.map(questionTitle).join('\n') })
      } else this.batches.delete(batch.id)
    }
    this.changed(batch.agent.id)
  }

  operate(agent, op) {
    const b = this.batches.get(op.batchId)
    if (!b || b.agent !== agent) return
    if (!b.expired && remaining(b) <= 0) {
      this.close(b)
      if (!b.expired) return
    }
    const id = op.answer?.id ?? op.questionId
    const question = b.questions.find(q => q.id === id)
    if (b.expired) {
      if (!question || !['lateAnswer', 'lateSkip'].includes(op.type)) return
      const reply = { question: question.question, ...(question.header && { header: question.header }) }
      if (op.type === 'lateAnswer') {
        const { selected, custom } = hostAnswer(question, answerFor(question, op.answer))
        const answer = [...selected, custom].filter(Boolean).join('\n')
        if (!answer.trim()) throw new TypeError('Empty late answer')
        this.notify(agent, 'late', { ...reply, answer })
      } else this.notify(agent, 'skipped', reply)
      b.questions = b.questions.filter(q => q.id !== id)
      if (!b.questions.length) this.batches.delete(b.id)
    } else if (op.type === 'submit') {
      const answers = new Map(op.answers.map(a => [a.id, a]))
      b.answers = new Map(b.questions.map(q => [q.id, answerFor(q, answers.get(q.id))]))
      return this.close(b)
    } else {
      if (op.type === 'answer') b.answers.set(id, answerFor(question, op.answer))
      if (op.type === 'skip' && question) b.answers.set(id, { id, selected: [] })
      if (op.type === 'clear') b.answers.delete(id)
      if ((op.type === 'autoExtend' || op.type === 'answer') && b.canAutoExtend) {
        b.deadline += b.autoExtendSec * 1000
        b.autoExtended = true
        b.canAutoExtend = false
      } else if (op.type === 'extend' && b.frozenMs === undefined) {
        b.deadline += b.extendSec * 1000
        b.canAutoExtend = false
      } else if (op.type === 'pause' && b.frozenMs === undefined) {
        b.frozenMs = remaining(b)
        b.canAutoExtend = false
      } else if (op.type === 'resume' && b.frozenMs !== undefined) {
        b.deadline = Date.now() + b.frozenMs
        b.frozenMs = undefined
      }
      this.schedule(b)
    }
    this.changed(agent.id)
  }

  dispose(agent) {
    for (const b of this.batches.values()) {
      if (!agent || agent === b.agent) b.abort()
    }
  }
}
