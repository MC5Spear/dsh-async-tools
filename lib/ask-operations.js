/** Writes and receipt publication have no await boundary. Never persist a replayable answer. */
import { createHash } from 'node:crypto'

const validId = value => typeof value === 'string' && value.length > 0
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function validate(q, { selected = [], custom }) {
  if (!Array.isArray(selected) || selected.some(i => !Number.isInteger(i) || i < 1 || i > q.options.length)
      || new Set(selected).size !== selected.length) return 'ask.rejectUnknownOption'
  if (!q.multiSelect && selected.length > 1) return 'ask.rejectSingleMultiple'
  if (custom !== undefined && (typeof custom !== 'string' || !custom.trim())) return 'ask.rejectBlankCustom'
  if (!q.multiSelect && selected.length && custom !== undefined) return 'ask.rejectSingleBoth'
  if (!selected.length && custom === undefined) return 'ask.rejectNothing'
}

function decide(registry, input, receipt) {
  const { sessionId, batchId, questionId, selected = [], custom, action } = input
  const current = registry.batches.get(batchId)
  if (current?.sessionId !== sessionId) { receipt.undelivered = true; return }
  const open = registry.check(current)
  const batch = registry.batches.get(batchId)
  const q = batch?.questions.get(questionId)
  if (!q) { receipt.undelivered = true; return }
  receipt.question = q.question
  if (!open && batch.phase !== 'expired') { receipt.undelivered = true; return }
  if (q.state !== (open ? 'open' : 'expired')) { receipt.reasonKey = 'gone'; return }
  if (action === 'answer') {
    const reason = validate(q, input)
    if (reason) { receipt.reasonKey = reason; return }
    q.selected = selected.map(i => i - 1).sort((a, b) => a - b)
    q.custom = custom
  }
  q.state = action === 'ignore' ? 'skipped' : 'answered'
  receipt.status = 'accepted'
  receipt.outcome = 'pending'
  if (open) {
    batch.receipts.add(receipt)
    registry.settle(batch)
  } else {
    receipt.late = true
    try { receipt.outcome = registry.notices.late(batch, q, receipt) } catch { receipt.outcome = 'unknown' }
    if (receipt.outcome === 'failed') { receipt.status = 'rejected'; receipt.undelivered = true }
    if (![...batch.questions.values()].some(entry => entry.state === 'expired')) registry.batches.delete(batchId)
  }
  registry.changed(sessionId)
}

// A confirmed revision proves inclusion even when the clock interval overlaps
// the start. Earlier, unobserved config changes are ordered by server time.
function amountAt(registry, input, field, upper) {
  const { configRevision, earliest } = input
  if (!Number.isSafeInteger(configRevision) || configRevision < 1 || configRevision > registry.configs.length) return
  let amount = registry.configs[configRevision - 1][field]
  for (const change of registry.configs.slice(configRevision)) {
    if (change.at > upper) break
    if (change.at >= earliest && amount !== change[field]) return
    amount = change[field]
  }
  return amount
}

function extend(registry, principal, input, receipt, evidence) {
  const { sessionId, action, revision, earliest, latest } = input
  const automatic = action === 'autoExtend'
  registry.refreshConfig()
  const session = registry.session(sessionId)
  const target = automatic && session.history.get(input.batchId)
  if (automatic && !target) return
  if (target?.automatic) {
    // Another page may see the same public deadline, never another caller's
    // receipt, operation id, click evidence, or private failure details.
    const saved = target.automatic
    if (saved.principal === principal) Object.assign(receipt, structuredClone(saved.result))
    else if (saved.result.status === 'accepted') {
      receipt.status = 'accepted'
      receipt.results = [{ batchId: target.batchId, question: target.question, status: 'extended',
        expiresAt: target.expiresAt, revision: target.revision }]
    }
    return
  }
  // One automatic extension per batch. A manual extension, a pause click or a
  // current pause on the same batch each spend that one chance (4.3).
  if (target && (target.manual || target.pauseClicked || registry.batches.get(target.batchId)?.paused)) {
    receipt.results = [{ batchId: target.batchId, question: target.question, status: 'excluded',
      expiresAt: target.expiresAt, revision: target.revision }]
    return
  }
  const now = registry.now(), upper = Math.min(latest, now)
  const timed = Number.isFinite(earliest) && Number.isFinite(latest) && earliest <= upper &&
    Number.isSafeInteger(revision) && revision >= 0 && revision <= session.revision
  const amount = timed && amountAt(registry, input, automatic ? 'askAutoExtendMs' : 'askExtendMs', upper)
  const results = receipt.results = []
  evidence.click = { revision, configRevision: input.configRevision, earliest, latest, receivedAt: now, amount }
  for (const h of automatic ? [target] : session.history.values()) {
    const batch = registry.batches.get(h.batchId)
    const open = batch && registry.check(batch)
    if (h.endRevision <= revision && !automatic) continue
    const item = { batchId: h.batchId, question: h.question, expiresAt: h.expiresAt, revision: h.revision }
    results.push(item)
    if (!timed) item.status = 'uncertain'
    else if (h.started > upper && h.startRevision > revision || h.ended < earliest) item.status = 'excluded'
    else if (h.startRevision > revision && h.started >= earliest || h.ended <= upper || !amount) item.status = 'uncertain'
    else if (!open) item.status = 'rejected'
    // A manual extension only moves running deadlines (4.3); a paused batch
    // keeps its remaining time and is reported as excluded, not failed.
    else if (batch.paused) item.status = 'excluded'
    else {
      batch.expiresAt += amount
      h.expiresAt = batch.expiresAt
      h.deadlines.push(h.expiresAt)
      h.manual = true
      h.revision = registry.changed(sessionId)
      registry.arm(batch)
      Object.assign(item, { status: batch.phase === 'open' ? 'extended' : 'rejected', expiresAt: h.expiresAt, revision: h.revision, amount })
    }
    if (item.status === 'uncertain') registry.gap('click-order', h.batchId)
  }
  if (results.some(r => r.status === 'extended')) receipt.status = 'accepted'
  else if (timed && results.every(r => r.status === 'excluded') &&
    ![...session.history.values()].some(h => h.ended === undefined)) receipt.status = 'empty'
  if (automatic) {
    target.automatic = { principal, result: structuredClone({ results, status: receipt.status }) }
    registry.changed(sessionId)
  }
}

// Pause or resume one batch (4.3). `check()` runs first, so an open batch
// whose deadline has passed settles as expired and is rejected instead of
// being paused with no time left. A second pause of a paused batch, or a
// resume of a running one, returns its current state without touching it.
function toggle(registry, input, receipt) {
  const { sessionId, action, batchId } = input
  const batch = registry.batches.get(batchId)
  // Cross-session receipts must not reveal the other batch's question,
  // deadline, revision or remaining time.
  if (batch?.sessionId !== sessionId) {
    receipt.results = [{ batchId, status: 'rejected' }]
    return
  }
  const open = registry.check(batch)
  const h = batch?.history
  const done = open && (action === 'pause' ? registry.pause(batch) : registry.resume(batch))
  receipt.results = [{ batchId, question: h?.question, status: done ? (action === 'pause' ? 'paused' : 'resumed') : 'rejected',
    ...(h ? { expiresAt: h.expiresAt, revision: h.revision } : {}), ...(batch?.paused ? { remainingMs: batch.paused.remainingMs } : {}) }]
  if (done) receipt.status = 'accepted'
}

const ACTIONS = new Set(['answer', 'ignore', 'extend', 'autoExtend', 'pause', 'resume'])

export function operate(registry, principal, input) {
  const { generation, sessionId, operationId, batchId, questionId } = input
  const lookup = input.action === 'receipt', action = lookup ? input.operation : input.action
  const single = action === 'answer' || action === 'ignore'
  const identity = { generation, sessionId, operationId, action,
    ...(batchId === undefined ? {} : { batchId }), ...(questionId === undefined ? {} : { questionId }) }
  const unknown = { ...identity, status: 'unknown' }
  if (registry.closed || generation !== registry.generation || !validId(operationId) || !validId(sessionId) || !principal ||
      (!single && !ACTIONS.has(action)) ||
      (action === 'extend' ? batchId !== undefined : !validId(batchId)) ||
      (single ? !validId(questionId) : questionId !== undefined)) return unknown
  const key = digest([principal, sessionId, operationId]), target = digest(identity)
  const payload = digest(Object.keys(input).sort().map(k => [k, input[k]]))
  const old = registry.operations.get(key)
  if (old) return old.receipt && old.target === target && (lookup || old.payload === payload) ? structuredClone(old.receipt) : unknown
  if (lookup) {
    // An operation id received under another principal must not reveal its
    // existence through the absent status.
    for (const entry of registry.operations.values()) {
      if (entry.principal !== principal && entry.sessionId === sessionId && entry.operationId === operationId) return unknown
    }
    return { ...identity, status: 'absent' }
  }
  const receipt = { ...identity, status: 'rejected' }
  const evidence = { payload, target, receipt, at: registry.now(), principal, sessionId, operationId }
  registry.operations.set(key, evidence)
  try {
    if (single) decide(registry, input, receipt)
    else if (action === 'extend' || action === 'autoExtend') extend(registry, principal, input, receipt, evidence)
    else toggle(registry, input, receipt)
  } catch {
    receipt.status = 'unknown'
    registry.gap('operation', batchId)
  }
  return structuredClone(receipt)
}
