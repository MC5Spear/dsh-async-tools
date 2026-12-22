/** Owner-local delivery ledger. A consumed read owns ranges; a carrier owns
 * only its allocated ranges until observed in an agent-loop request. */
import { isAgentLoopRequest, projectImagesForTextModel } from '@deepseek-ai/dsh-llm'
import { isDeepStrictEqual } from 'node:util'
import { createProgramReceipts } from './delivery-ptc.js'
import { compactRead, confirmPrefix, recoveryCost, RECOVERY_BYTES } from './delivery-recovery.js'
import { LOG_PREFIX } from './config.js'
import { namedText, jobLine, jobFetchFailedLine, jobContinueLine, jobReadingLine, jobDeferredManyLine, jobUnreadLine, jobUnsentLine, jobRetainedLine,
  recoveryUnavailable, jobAlreadyDeliveredLine } from './text.js'
import { advanceJobView, ringDelta, jobOutcomeLines } from './jobs-common.js'
import { appendEcho } from './jobs-echo.js'
import { guardEnabled } from './preset-binding.js'
import { silentFailureNotes } from './silent-failure.js'
import { PACKAGE_SOURCE } from './interrupts.js'
import { indexRead, renderSlice } from './delivery-slices.js'
import { completionMessage, parseNotice, hasNativeJobNotices } from './delivery-notice.js'

export const RECOVERY_TTL_MS = 30 * 60 * 1000
export const RECOVERY_MAX_ITEMS = 10
export const RECOVERY_LOST_MAX = 20
export const MAX_BATCH_ITEMS = 10
export const MAX_NOTE_CHARS = 200
export const MAX_NOTES_TOTAL = 2000
export const MAX_SPILL_TOTAL = 2000
export const MAX_DEFERRED_NOTE_ITEMS = 3
export const MAX_DEFERRED_NOTE_SUMMARIES = 1
export const READ_DEADLINE_MS = 2000
const terminal = job => ['completed', 'failed', 'killed'].includes(job?.status)
const contentOf = message => message?.content?.filter(b => b.type === 'text').map(b => b.text).join('\n')
const callOf = message => message?.toolCallId ?? message?.source?.callId
const hasPending = slot => slot.pending.length || slot.spill < (slot.read?.job.output?.spillPaths?.length ?? 0)
const inQueue = (agent, id) => [agent.inbox.nextStep, agent.inbox.nextTurn].some(q => q?.some(m => m.id === id))
function logError(where, error) {
  try { process.stderr.write(`${LOG_PREFIX} ${where}: ${String(error?.message ?? error)}\n`) } catch {}
}

export function createDeliveryLedger({ ctx, settingsState, shared }) {
  const owners = new Map()
  const programs = createProgramReceipts()
  const settingsNow = () => settingsState.get()
  const lang = () => settingsNow().agentLang === 'zh' ? 'zh' : 'en'
  const agentById = id => ctx.get('agents')?.get?.(id)
  const snapshot = agent => shared.guidance?.getApplied?.(agent)
  const adopted = agent => snapshot(agent)?.adopted ?? shared.isAdoptedOwner?.(agent.id) === true
  function canWait(agent) {
    const snap = snapshot(agent)
    return adopted(agent) && !snap?.denyNames?.includes('async_wait') && (snap?.visible?.has?.('async_wait') ?? true)
  }
  function noReadTool(agent) {
    const snap = snapshot(agent)
    if (canWait(agent)) return false
    if (snap?.denyNames?.includes('job_output')) return true
    return snap?.visible?.has?.('job_output') === false || hasNativeJobNotices(ctx, agent) === false
  }
  const live = state => !disposed && owners.get(state.agent.id) === state && agentById(state.agent.id) === state.agent
  const max = () => settingsNow().maxResultChars || 12000
  let disposed = false
  let order = 0
  const offs = []

  function freshBatch() {
    return { items: 0, usedChars: 0, notes: 0, spills: 0, echoes: new Set(), deferred: new Set(), summary: false }
  }
  function releaseOwner(state) {
    clearTimeout(state.timer)
    for (const job of state.jobs.values()) {
      shared.commands?.delete(job.id)
      shared.jobGuard?.delete(job.id)
      job.slots.length = 0
      job.outcome = undefined
    }
    state.carriers.clear()
    state.jobs.clear()
    owners.delete(state.agent.id)
  }
  function owner(agent) {
    let state = owners.get(agent.id)
    if (!state || state.agent !== agent) {
      if (state) releaseOwner(state)
      state = { agent, jobs: new Map(), carriers: new Set(), batch: freshBatch(), lost: new Map(), step: 0, lastRequest: -1 }
      owners.set(agent.id, state)
    }
    return state
  }
  function record(state, id) {
    if (!state.jobs.has(id)) state.jobs.set(id, { id, slots: [], native: new Set(), waiters: new Set() })
    return state.jobs.get(id)
  }
  function remaining(state) {
    const b = state.batch
    return b.items >= MAX_BATCH_ITEMS ? 0 : Math.max(0, Math.min(b.limit ?? max(), max()) - b.usedChars)
  }
  function charge(batch, part) {
    if (part.native) return
    batch.limit ??= max()
    batch.usedChars += part.chars
    batch.items++
    batch.notes += part.notes
    batch.spills += part.spillChars
    if (part.echo) batch.echoes.add(part.job.id)
  }
  function rebuild(state) {
    state.batch = freshBatch()
    for (const carrier of state.carriers) {
      for (const part of carrier.parts) charge(state.batch, part)
      state.batch.notes += carrier.noteChars ?? 0
      for (const id of carrier.deferred ?? []) state.batch.deferred.add(id)
      if (carrier.summary) state.batch.summary = true
    }
  }
  function scheduleExpiry(state) {
    let next = Infinity
    for (const job of state.jobs.values()) for (const slot of job.slots) {
      for (const [, , expires] of slot.unconfirmed) next = Math.min(next, expires)
    }
    if (state.expires === next) return
    clearTimeout(state.timer)
    state.expires = next
    if (Number.isFinite(next)) {
      state.timer = setTimeout(() => {
        if (!live(state)) return
        state.expires = undefined
        sweep(state)
        refill(state)
      }, Math.max(1, next - Date.now()))
      state.timer.unref?.()
    }
  }
  function sweep(state) {
    const now = Date.now()
    const eligible = []
    let bytes = 0
    for (const job of state.jobs.values()) {
      for (const slot of job.slots) {
        const before = slot.unconfirmed.length
        if (!before) continue
        slot.unconfirmed = slot.unconfirmed.filter(([, , expires]) => expires > now)
        if (slot.compact) bytes += recoveryCost(slot)
        else if (!slot.carrier && !hasPending(slot) && slot.unconfirmed.length) eligible.push({ job, slot })
        if (slot.unconfirmed.length < before) {
          job.incomplete = true
          state.lost.set(job.id, true)
          if (state.lost.size > RECOVERY_LOST_MAX) state.lost.delete(state.lost.keys().next().value)
        }
      }
      job.slots = job.slots.filter(s => s.carrier || hasPending(s) || s.unconfirmed.length)
      if (job.consumed && !job.reading && !job.slots.some(hasPending)) {
        job.outcome = undefined
        shared.commands?.delete(job.id)
        shared.jobGuard?.delete(job.id)
      }
    }
    eligible.sort((a, b) => (a.job.settlementOrder ?? a.slot.readOrder) - (b.job.settlementOrder ?? b.slot.readOrder) || a.slot.sequence - b.slot.sequence)
    for (const { slot } of eligible) bytes += compactRead(slot, RECOVERY_BYTES - bytes, now)
    state.recoveryBytes = bytes
    scheduleExpiry(state)
  }
  function occupied(state) {
    let count = 0
    for (const job of state.jobs.values()) if (!job.independent) {
      count += Number(!!job.reading)
      for (const slot of job.slots) if (!slot.compact) count++
    }
    return count
  }
  function available(state) { return occupied(state) < RECOVERY_MAX_ITEMS }

  // Register before any producer callback. A standalone producer also keeps
  // the outcome until the registry has supplied the corresponding terminal read.
  function producer(agent, handle, start, workflow = false) {
    const state = owner(agent)
    const job = record(state, handle.id)
    job.ours = true
    job.workflow = workflow
    job.first = true
    job.independent = !adopted(agent)
    try {
      const hooks = start()
      if (!job.independent) return hooks
      return { ...hooks, done: Promise.resolve(hooks.done).then(outcome => {
        if (!job.consumed) job.outcome = outcome
        return outcome
      }) }
    } catch (error) {
      state.jobs.delete(job.id)
      throw error
    }
  }
  function store(state, job, read) {
    if (!live(state) || state.jobs.get(job.id) !== job || job.removed) return
    if (read.job.id !== job.id || (read.job.owner !== undefined && read.job.owner !== state.agent.id)) return
    const slot = indexRead(read, lang())
    slot.sequence = job.reads = (job.reads ?? 0) + 1
    if (slot.lossy) job.lossy = true
    slot.priorOutput = !!job.hadOutput
    if (!job.ours && !job.direct && !job.settled && terminal(read.job) && !slot.length && !job.hadOutput) {
      slot.unknownLocation = job.unknownLocation = true
    }
    if (slot.parts.some(part => part.trim()) || slot.lossy) job.hadOutput = true
    job.view = advanceJobView(job.view, read.job)
    job.error = false
    job.deferred = false
    if (terminal(read.job)) {
      job.settlementOrder ??= ++order
      job.consumed = true
      job.outcome = undefined
    } else if (!slot.length && !slot.lossy) {
      job.reads--
      job.emptyIncrement = true
      return
    }
    job.emptyIncrement = false
    slot.readOrder = ++order
    job.slots.push(slot)
    return slot
  }
  function readFailed(state, job, error) {
    job.error = true
    logError(`read ${job.id}`, error)
    if (!job.independent) {
      // A composed owner's failed read retries the same outcome path on the next
      // check; the fallback read below belongs to standalone records only.
      return
    }
    if (!terminal(job.view) || !live(state)) return
    try {
      const view = ctx.jobs.get(job.id, state.agent.id)
      if (view.owner !== state.agent.id || !terminal(view)) return
      const raw = typeof ctx.jobs.readAt === 'function'
        ? ctx.jobs.readAt(job.id, 0, state.agent.id)
        : ctx.jobs.read(job.id, state.agent.id)
      const result = job.outcome?.status === view.status ? job.outcome.result : undefined
      return store(state, job, { ...raw, job: view, result })
    } catch (fallback) { logError(`readAt ${job.id}`, fallback) }
  }
  function refill(state) {
    if (state.refilling || !available(state)) return
    const pending = ordered(state).filter(j => j.deferred && !j.first && !j.native.size && !j.reading && terminal(j.view))
    if (!pending.length) return
    state.refilling = true
    try {
      const views = ownedViews(state)
      for (const job of pending) {
        if (!available(state)) break
        const view = views.find(v => v.id === job.id && v.startedAt === job.view.startedAt)
        if (view) capture(state, job, view)
      }
    } catch (error) { logError('deferred job lookup', error) }
    finally { state.refilling = false }
  }
  function capture(state, job, view) {
    job.emptyIncrement = false
    if (job.reading) return job.reading
    if (!live(state) || job.removed || job.native.size || job.consumed || job.external) return
    if (view?.owner !== undefined && view.owner !== state.agent.id) return
    if (view) job.view = advanceJobView(job.view, view)
    sweep(state)
    // Only unfinished normal delivery blocks the next consuming stream read.
    // Recovery-only copies retain their own ranges and original deadlines.
    if (!terminal(job.view) && (!remaining(state) || job.slots.some(s => s.carrier || hasPending(s)))) return
    if (!job.independent && !job.deferred) refill(state)
    if (!job.independent && !available(state)) { job.deferred = true; return }
    job.deferred = false
    job.reading = true
    try {
      const read = ctx.jobs.read(job.id, state.agent.id)
      if (read?.then) {
        const pending = Promise.resolve(read).then(value => store(state, job, value))
          .catch(error => readFailed(state, job, error)).finally(() => { job.reading = undefined })
        job.reading = pending
        return pending
      }
      store(state, job, read)
    } catch (error) { readFailed(state, job, error) }
    finally { if (job.reading === true) job.reading = undefined }
  }
  function readForWait(agent, view) {
    const state = owner(agent)
    const job = record(state, view.id)
    if (job.first || job.native.size || job.external) return
    return capture(state, job, view)
  }
  function retryable(agent, id) {
    const state = owners.get(agent.id)
    if (state?.agent !== agent) return false
    const job = state.jobs.get(id)
    return !!job && (job.error || job.deferred) && !job.first && !job.native.size && !job.external
  }
  function diagnosticsFor(agent, job, read) {
    const guard = shared.jobGuard?.get(job.id)
    if (!guard || !terminal(read.job) || (job.hadOutput && !ringDelta(read.chunks ?? []).trim())) return []
    try {
      return silentFailureNotes({
        proc: guard.proc, exitCode: read.job.exitCode, command: guard.command, escalated: guard.escalated, retryAvailable: guard.retryAvailable,
        escalationModes: Array.isArray(guard.escalationModes) ? guard.escalationModes : [],
        guard: guardEnabled(ctx, settingsNow(), agent), lang: lang(),
        collector: { text: () => ringDelta(read.chunks ?? []) },
      })
    } catch (error) { logError(`silent-failure diagnostics failed for ${job.id}`, error); return [] }
  }
  function allocate(state, job, slot, recover, sameJob) {
    const batch = state.batch
    const limit = remaining(state)
    if (!limit || slot.carrier) return
    const current = slot.compact || (!terminal(slot.read?.job) && (terminal(job.view) || job.view?.status === 'stopping')) ? job.view : undefined
    const page = renderSlice(slot, {
      lang: lang(), limit, spillLimit: MAX_SPILL_TOTAL - batch.spills, spillMax: MAX_SPILL_TOTAL,
      recover, sameJob, canWait: canWait(state.agent), current, maxResultChars: max(), command: !!job.ours && !job.workflow,
    })
    if (!page) return
    slot.blocked = page.blocked
    const view = current ?? slot.read.job
    let body = page.body
    const original = batch.echoes.has(job.id) ? undefined : shared.commands?.get(job.id)
    const echoed = appendEcho(body, job.workflow ? 'workflow' : 'command', original, settingsNow(), lang(), limit)
    const echo = echoed !== body
    const chars = Math.min(limit, page.chars + echoed.length - body.length)
    // A requested job's exact ID is a receipt field, not a diagnostic.
    const required = sameJob ? 0 : jobLine(lang(), job.id, view.status).length
    let notes = Math.max(0, body.length - page.chars - page.spillChars - required)
    if (notes + batch.notes > MAX_NOTES_TOTAL) return
    body = echoed
    if (!recover && slot.pending[0]?.[0] === 0) {
      for (const line of diagnosticsFor(state.agent, job, slot.read)) {
        const clipped = line.length > MAX_NOTE_CHARS ? line.slice(0, MAX_NOTE_CHARS - 1) + '…' : line
        if (notes + batch.notes + clipped.length > MAX_NOTES_TOTAL) break
        notes += clipped.length
        body += `\n${clipped}`
      }
    }
    // `label` and `statusLine` let the completion card show the job name and
    // its status in the interface language; `text` stays byte-for-byte the
    // model-facing body (13.4). The two optional fields stay absent when unset:
    // `async_wait` returns these records as tool values, which must be lossless
    // JSON and reject explicit `undefined` properties.
    const delivery = { job_id: job.id, owner: state.agent.id, status: view.status, text: body,
      ...(view.label === undefined ? {} : { label: view.label }),
      ...(page.statusLine === undefined ? {} : { statusLine: page.statusLine }) }
    const part = { job, slot, recover, ranges: page.ranges, spill: page.spill, spillOffset: page.spillOffset, spillChars: page.spillChars, delivery, chars, notes, echo }
    page.commit()
    charge(batch, part)
    job.order = ++order
    return part
  }
  function settleCarrier(state, carrier, outcome) {
    if (!state.carriers.delete(carrier)) return
    for (const part of carrier.parts) {
      const { slot, ranges } = part
      if (part.native) part.job.external = false
      if (!slot) continue
      slot.carrier = undefined
      if (outcome === 'confirmed' || (outcome instanceof Set && outcome.has(part))) {
        if (part.recover && !confirmPrefix(slot, ranges, Date.now())) continue
        slot.spill = part.spill
        slot.spillOffset = part.spillOffset ?? 0
        if (!hasPending(slot) && !slot.unconfirmed.length && !slot.counted) {
          slot.counted = true
          part.job.confirmed = (part.job.confirmed ?? 0) + 1
        }
      } else if (!part.recover) {
        if (outcome === 'rollback') slot.pending.unshift(...ranges)
        else slot.unconfirmed.unshift(...ranges.map(([start, end, expires]) => [start, end, expires ?? part.expires]))
      }
    }
    sweep(state)
  }
  function bind(state, carrier) {
    for (const part of carrier.parts) {
      part.expires ??= Date.now() + RECOVERY_TTL_MS
      if (part.slot) part.slot.carrier = carrier
    }
    if (carrier.callId) programs.bind(state.agent, carrier)
    state.carriers.add(carrier)
  }
  function expectTool(agent, callId, body) {
    const state = owners.get(agent.id)
    if (state?.agent !== agent) return
    for (const c of state.carriers) {
      if (c.callId === callId && !c.messageId && !c.toolObserved && c.expected === undefined) c.expected = body
    }
  }
  function addNote(state, notes, message, status = false) {
    const b = state.batch
    const lines = message.split('\n')
    // A job's fixed status and opaque ID are one receipt. Apply the line
    // limit to each accompanying sentence, never to their concatenation.
    const extra = status ? lines.slice(1) : lines
    const cost = extra.join('\n').length
    if (extra.some(line => line.length > MAX_NOTE_CHARS) || b.notes + cost > MAX_NOTES_TOTAL) return false
    b.notes += cost
    notes.push(message)
    return true
  }
  function transfer(state, carrier, parts) {
    const { agent } = state
    if (carrier.moving || carrier.claimed || !carrier.messageId || !inQueue(agent, carrier.messageId)) return
    carrier.moving = true
    try {
      if (!agent.inbox.remove(carrier.messageId)) return
      state.carriers.delete(carrier)
      parts.push(...carrier.parts)
    } catch (error) { logError('withdraw queued result', error) }
    finally { carrier.moving = false }
  }
  function receipt(state, job) {
    const language = lang()
    if (job.error) return [jobFetchFailedLine(language), ...(canWait(state.agent) ? [jobContinueLine(language)] : [])]
    if (job.reading) return [jobReadingLine(language)]
    if (job.deferred) return [jobUnreadLine(language)]
    if (job.unknownLocation) return [namedText(language, 'job.locationUnknown', 0)]
    if (job.incomplete) return [recoveryUnavailable(language, state.lost.has(job.id) ? 0 : 1)]
    if (job.slots.some(s => s.carrier)) return [namedText(language, 'job.carrierPending', 0)]
    if (job.slots.some(s => hasPending(s) || s.unconfirmed.length)) {
      if (noReadTool(state.agent)) return [jobUnsentLine(language)]
      return [jobRetainedLine(language), ...(canWait(state.agent) ? [jobContinueLine(language)] : [])]
    }
    if (job.consumed && job.confirmed && job.confirmed === job.reads && !job.lossy) return [jobAlreadyDeliveredLine(language)]
    if (job.emptyIncrement && !terminal(job.view)) return [namedText(language, 'job.latest', 1)]
    if (job.consumed || terminal(job.view)) return [namedText(language, 'job.locationUnknown', 0)]
    return []
  }
  function statusLines(job) {
    return [jobLine(lang(), job.id, job.view?.status), ...jobOutcomeLines(lang(), job.view, !!job.ours && !job.workflow)]
  }
  function select(state, jobs, { recover = false, targets = new Set(), transferQueued = false, forWait = false } = {}) {
    const parts = []
    const notes = []
    // Identity of each deferred note that carries a status line, in note order.
    const noteEntries = []
    const receipts = new Map()
    const announced = new Set()
    const b = state.batch
    let deferred = 0
    for (const job of jobs) {
      if (job.native.size || job.first || job.external || job.removed) continue
      const targeted = targets.has(job.id)
      let delayed = job.deferred || !!job.reading || job.error
      const slots = recover && targeted ? [...job.slots].sort((a, b) => Number(!!hasPending(b)) - Number(!!hasPending(a))) : job.slots
      for (const slot of slots) {
        const carrier = slot.carrier
        if (carrier) {
          if (forWait && carrier.messageId && (transferQueued || state.agent.inbox.nextTurn?.some(m => m.id === carrier.messageId))) transfer(state, carrier, parts)
          continue
        }
        const retry = !hasPending(slot) && slot.unconfirmed.length && recover && targeted
        if (!hasPending(slot) && !retry) continue
        const sameJob = parts.at(-1)?.job === job && parts.at(-1).delivery.status === job.view?.status
        const part = allocate(state, job, slot, retry, sameJob)
        if (part) parts.push(part)
        else delayed = true
      }
      const delivered = parts.some(p => p.job === job)
      if (targeted) {
        if (!delivered || delayed || job.incomplete) receipts.set(job.id, receipt(state, job))
      } else if (delayed && !b.deferred.has(job.id)) {
        const status = delivered ? [] : statusLines(job)
        const message = [...status, ...receipt(state, job)].join('\n')
        if (b.deferred.size >= MAX_DEFERRED_NOTE_ITEMS || !addNote(state, notes, message, !delivered)) {
          if (job.slots.some(hasPending) && canWait(state.agent)) deferred++
        } else {
          b.deferred.add(job.id)
          announced.add(job.id)
          if (!delivered) noteEntries.push({ jobId: job.id, label: job.view?.label, status: job.view?.status, statusLine: status[0], text: message })
        }
      }
    }
    if (deferred && !b.summary) b.summary = addNote(state, notes, jobDeferredManyLine(lang(), deferred))
    return { parts, notes, noteEntries, receipts, announced, deliveries: parts.map(p => p.delivery) }
  }
  const ordered = (state, targets) => [...state.jobs.values()].sort((a, b) =>
    Number(targets?.has(b.id)) - Number(targets?.has(a.id)) || (a.order ?? 0) - (b.order ?? 0))
  function collectReady(agent, { untargeted, targetJobs, callId, recover, views, checkedJobs }) {
    const state = owner(agent)
    // A wake can bypass consuming reads. Advance existing entries from the
    // checks already made, without rolling back a concurrent settlement.
    for (const [id, view] of views ?? []) {
      const job = state.jobs.get(id)
      if (!job || terminal(job.view) || view?.id !== id) continue
      if (view.owner !== undefined && view.owner !== agent.id) continue
      job.view = advanceJobView(job.view, view)
    }
    sweep(state)
    const checked = ordered(state, targetJobs).filter(job => {
      if (!targetJobs?.has(job.id)) return true
      const view = recover ? checkedJobs?.get(job.id) : views?.get(job.id)
      return view?.id === job.id && (view.owner === undefined || view.owner === agent.id) &&
        (job.view?.startedAt === undefined || view.startedAt === job.view.startedAt)
    })
    const result = select(state, checked, { recover, targets: targetJobs, transferQueued: untargeted, forWait: true })
    if (result.parts.length) bind(state, { callId, parts: result.parts })
    return { deliveries: result.deliveries, notes: result.notes, receipts: result.receipts }
  }
  function firstReturn(agent, id, callId, view) {
    const state = owner(agent)
    const job = record(state, id)
    const primary = [job]
    job.first = false
    if (view) job.view = advanceJobView(job.view, view)
    if (terminal(job.view)) job.direct = true
    if (!terminal(job.view)) return
    capture(state, job, job.view)
    const { parts, receipts } = select(state, primary, { targets: new Set([id]), transferQueued: true, forWait: true })
    if (parts.length) bind(state, { callId, parts })
    const lines = parts.length ? parts.map(p => p.delivery.text) : statusLines(job)
    lines.push(...(receipts.get(id) ?? []))
    const body = lines.join('\n')
    expectTool(agent, callId, body)
    return { job_id: id, status: job.view.status, waited: true, text: body,
      ...(job.error ? { read_failed: true } : !parts.length && (job.reading || job.deferred || job.confirmed !== job.reads) ? { deferred: true } : {}) }
  }
  function runningReturn(agent, id, callId, lines, includePartial) {
    const state = owner(agent)
    const job = record(state, id)
    const base = lines.join('\n')
    if (!remaining(state)) return base
    if (includePartial && !job.independent) {
      capture(state, job, job.view ?? { id, owner: agent.id, status: 'running' })
      const { parts, deliveries } = select(state, [job])
      if (parts.length) {
        bind(state, { callId, parts })
        const body = [base, ...deliveries.map(d => d.text)].join('\n')
        expectTool(agent, callId, body)
        return body
      }
    }
    if (state.batch.echoes.has(id)) return base
    const echoed = appendEcho(base, job.workflow ? 'workflow' : 'command', shared.commands?.get(id), settingsNow(), lang(), remaining(state))
    if (echoed !== base) {
      const part = { job, chars: Math.min(remaining(state), echoed.length - base.length), notes: 0, spillChars: 0, echo: true,
        delivery: { job_id: id, text: echoed } }
      charge(state.batch, part)
      bind(state, { callId, parts: [part], expected: echoed })
    }
    return echoed
  }
  function readyCount(id) {
    const state = owners.get(id)
    if (!state) return 0
    sweep(state)
    return [...state.jobs.values()].filter(j => !j.first && !j.native.size && !j.external &&
      (j.deferred || j.error || j.slots.some(s => !s.carrier && hasPending(s)))).length
  }
  function publish(state, jobs, original, wake = false) {
    if (!live(state)) return
    const { agent } = state
    const before = new Set(state.batch.deferred)
    const summary = state.batch.summary
    const beforeNotes = state.batch.notes
    const result = select(state, jobs)
    for (const job of jobs) {
      if (result.announced.has(job.id) || result.parts.some(p => p.job === job)) job.needsNotice = false
      else if (!before.has(job.id) && (job.deferred || job.error || job.reading || job.slots.some(s => !s.carrier && hasPending(s)))) job.needsNotice = true
    }
    if (!result.parts.length && !result.notes.length) {
      // Only replace a pointer when a carrier exists or a later batch has
      // explicitly taken responsibility for the outstanding result.
      if (original && jobs.every(j => j.needsNotice || before.has(j.id) || j.consumed)) {
        agent.inbox.remove(original.id)
      }
      return
    }
    const carrier = { parts: result.parts, noteChars: state.batch.notes - beforeNotes - result.parts.reduce((n, part) => n + part.notes, 0),
      deferred: [...state.batch.deferred].filter(id => !before.has(id)), summary: !summary && state.batch.summary }
    try {
      const deferred = !result.parts.length && jobs.every(j => !j.error && !j.reading && j.slots.some(hasPending))
      const message = completionMessage(lang(), result.deliveries, result.notes, deferred, result.noteEntries)
      carrier.messageId = message.id
      carrier.expected = contentOf(message)
      bind(state, carrier)
      if (original) {
        if (!agent.inbox.replace(original.id, message)) throw Error('notice no longer queued')
      } else if (wake && agent.status === 'idle') agent.followup(message)
      else agent.inject(message)
    } catch (error) {
      if (!carrier.messageId || !inQueue(agent, carrier.messageId)) {
        state.carriers.add(carrier)
        settleCarrier(state, carrier, 'rollback')
        rebuild(state)
      }
      logError(original && inQueue(agent, original.id) ? 'original notice retained' : 'notice delivery', error)
    }
  }
  function ownedViews(state) {
    return ctx.jobs.list(state.agent.id).filter(v => v.owner === state.agent.id && terminal(v))
  }
  function nativeNotice({ agent, message }) {
    const state = owners.get(agent?.id)
    if (!state || !live(state) || state.agent !== agent) return
    if (message?.source?.kind === PACKAGE_SOURCE) {
      for (const c of state.carriers) if (c.messageId === message.id) c.claimed = false
      return
    }
    if (message?.source?.kind !== 'tool-jobs') return
    const views = ownedViews(state)
    const notice = parseNotice(message, views)
    if (!notice) return
    if (notice.short) {
      if (!adopted(agent)) return
      const allowed = new Set(views.map(v => v.id))
      const jobs = ordered(state).filter(j => allowed.has(j.id) && j.settled && !j.reading && !j.notified && !j.native.size)
      if (jobs.length) publish(state, jobs)
      for (const j of jobs) j.notified = true
      return
    }
    const job = state.jobs.get(notice.job.id)
    if (!job?.settled || job.removed) return
    if (notice.inline !== undefined) {
      trackNative(state, job, notice.inline, { messageId: message.id, source: 'tool-jobs', expected: contentOf(message) })
      return
    }
    if (job.first && adopted(agent) && job.consumed) { agent.inbox.remove(message.id); return }
    if (job.native.size) { job.delayed = message; return }
    if (!job.consumed && !job.error && !job.deferred) capture(state, job, notice.job)
    if (adopted(agent)) publish(state, [job], message)
    else if (job.ours && !job.notified) publish(state, [job])
    job.notified = true
  }
  function settlement(event) {
    const view = event.job
    if (!view?.owner || event.cause === 'teardown') return
    const agent = agentById(view.owner)
    if (!agent) return
    if (!adopted(agent) && !owners.get(agent.id)?.jobs.get(view.id)?.ours) return
    const state = owner(agent)
    const job = record(state, view.id)
    if (!job.ours && !adopted(agent)) { state.jobs.delete(job.id); return }
    job.view = view
    job.settled = true
    job.order = job.settlementOrder = ++order
    if (job.native.size || event.awaited) return
    // A stop can settle before tools/result. Only hold back the unsolicited
    // notification, never a caller's access to output or recovery ranges.
    if (event.cause === 'kill' && (job.stopRequested || job.stops?.size)) {
      if (!job.stopRequested) job.pendingStop = event
      return
    }
    capture(state, job, view)
    if (job.first) return
    if (hasNativeJobNotices(ctx, agent) === false) {
      job.notified = true
      publish(state, [job], undefined, true)
    }
  }
  function waitStarted(agent, id, callId) {
    const state = owner(agent)
    const job = record(state, id)
    job.waiters.add(callId)
    return () => {
      job.waiters.delete(callId)
      if (!live(state) || job.waiters.size || job.first || job.native.size || !job.settled || job.consumed || job.error) return
      capture(state, job, job.view)
      publish(state, [job])
    }
  }
  // Native bodies remain in their original carriers and are not charged to
  // the plugin. Keep a matching reference until the request includes them.
  function trackNative(state, job, body, identity) {
    if (job.external || !body) return
    job.external = true
    job.consumed = true
    job.outcome = undefined
    let slot = job.slots.find(s => !s.carrier && terminal(s.read.job))
    if (!slot && (job.independent || available(state))) {
      slot = indexRead({ job: job.view, chunks: [{ channel: 'stdout', text: body }] })
      slot.sequence = job.reads = (job.reads ?? 0) + 1
      job.slots.push(slot)
    }
    if (!slot) { job.external = false; job.incomplete = true; return }
    const part = { job, slot, ranges: slot.pending.splice(0), spill: slot.spill, native: true,
      delivery: { text: body }, chars: 0, notes: 0, spillChars: 0 }
    bind(state, { ...identity, native: true, parts: [part] })
  }
  function observeTool(exec, result) {
    const execution = programs.result(exec, result)
    const state = owners.get(exec.agent?.id)
    if (!state || state.agent !== exec.agent) return
    if (execution && execution.root === execution && execution.children.length && !execution.logs) {
      for (const c of state.carriers) if (c.program?.root === execution) settleCarrier(state, c, 'unconfirmed')
      rebuild(state)
    }
    const job = state.jobs.get(exec.arguments?.job_id)
    if (exec.name === 'job_kill' && job) {
      job.stops?.delete(exec.callId)
      if (!result.isError && result.value?.outcome === 'cancellation-requested') job.stopRequested = true
      if (!job.stops?.size && job.pendingStop) {
        const event = job.pendingStop
        job.pendingStop = undefined
        if (!job.stopRequested && !job.notified) settlement(event)
      }
    }
    if (exec.name === 'job_output' && job) {
      job.native.delete(exec.callId)
      if (!result.isError && terminal(result.value?.job)) {
        job.view ??= result.value.job
        trackNative(state, job, result.value.text, { callId: exec.callId, expected: contentOf(result) })
      }
      if (!job.native.size && job.delayed) {
        const message = job.delayed
        job.delayed = undefined
        if (!job.external && inQueue(state.agent, message.id)) nativeNotice({ agent: state.agent, message })
      }
    }
    for (const c of state.carriers) {
      if (c.callId !== exec.callId || c.messageId || c.toolObserved || (c.program && c.program !== execution)) continue
      const body = contentOf(result)
      c.toolObserved = true
      c.expected ??= c.parts.map(p => p.delivery.text).join('\n')
      if (body !== c.expected || (result.isError && !c.parts.every(p => p.job.workflow))) {
        settleCarrier(state, c, 'unconfirmed')
        rebuild(state)
      }
      break
    }
  }
  function sessionEvent(session, event) {
    const receipt = programs.event(session, event)
    const state = owners.get(session.id)
    if (!state || (state.agent.session && state.agent.session !== session && state.agent !== session)) return
    if (receipt) {
      const { root, message, carriers } = receipt
      const parts = []
      for (const c of carriers) if (state.carriers.delete(c)) parts.push(...c.parts)
      if (parts.length) {
        const body = contentOf(message)
        bind(state, { callId: root.exec.callId, parts, logged: true, toolObserved: true, logId: message.id,
          expected: body, logBody: body, programBlocks: message.content })
      }
    }
    if (['step/start', 'turn/end', 'turn/start'].includes(event.type)) {
      let released = false
      for (const c of state.carriers) {
        if (event.type === 'turn/end' && c.messageId && c.claimed) {
          if (inQueue(state.agent, c.messageId)) { c.claimed = false; continue }
          settleCarrier(state, c, 'unconfirmed')
          released = true
        } else if (c.program || (c.programBlocks && event.type === 'turn/end')) {
          settleCarrier(state, c, 'unconfirmed')
          released = true
        }
      }
      if (released) rebuild(state)
      if (event.type === 'step/start') state.step++
      return
    }
    const tool = event.type === 'tool/result'
    if (!tool && event.type !== 'user/message') return
    const m = tool ? event.data.message : event.data
    for (const c of state.carriers) {
      if (tool ? (!c.callId || c.callId !== callOf(m)) : (!c.claimed || c.messageId !== m.id || m.source?.kind !== (c.source ?? PACKAGE_SOURCE))) continue
      if (c.logged || c.program) continue
      if (tool) c.expected ??= c.parts.map(p => p.delivery.text).join('\n')
      const body = contentOf(m)
      c.logged = true
      c.logId = m.id
      c.logBody = body
      break
    }
  }
  function stream(options) {
    if (!isAgentLoopRequest(options)) return
    const state = owners.get(options.sessionId)
    if (!state || !live(state) || state.lastRequest === state.step) return
    state.lastRequest = state.step
    const messages = options.messages
    const boundary = state.boundary
    const continuous = boundary?.id && messages[boundary.length - 1]?.id === boundary.id
    const suffix = continuous ? messages.slice(boundary.length) : messages
    const used = new Set()
    for (const c of [...state.carriers]) {
      if (c.messageId && !c.claimed && !c.discarded) continue
      if (c.callId && !c.logged && !c.toolObserved) continue
      const role = c.messageId ? 'user' : 'tool'
      const candidates = suffix.filter(m => {
        if (used.has(m) || m.role !== role || !c.logged || !c.logBody || c.expected !== c.logBody) return false
        if (c.programBlocks) {
          if (m.isError) return false
          if (!isDeepStrictEqual(m.content, c.programBlocks) &&
              !isDeepStrictEqual(m.content, projectImagesForTextModel([{ ...m, content: c.programBlocks }])[0].content)) return false
        } else if (contentOf(m) !== c.logBody) return false
        if (m.id && c.logId) return m.id === c.logId && (c.messageId ? m.id === c.messageId : callOf(m) === c.callId)
        if (!continuous) return false
        return !m.id && (!callOf(m) || callOf(m) === c.callId)
      })
      const confirmed = candidates.length === 1 && !c.discarded
      if (confirmed) used.add(candidates[0])
      settleCarrier(state, c, confirmed ? 'confirmed' : 'unconfirmed')
    }
    state.boundary = messages.at(-1)?.id ? { length: messages.length, id: messages.at(-1).id } : undefined
    sweep(state)
    rebuild(state)
    refill(state)
    const delayed = ordered(state).filter(j => j.needsNotice && !j.first && !j.native.size && !j.reading && !j.deferred)
    if (delayed.length && remaining(state)) {
      const allowed = new Set(ownedViews(state).map(v => v.id))
      const jobs = delayed.filter(j => allowed.has(j.id))
      if (jobs.length) publish(state, jobs)
    }
    const standalone = ordered(state).filter(j => j.independent && (j.notified || !j.settled || j.direct) && j.slots.some(s => !s.carrier && hasPending(s) && (!s.blocked || max() > 1)))
    if (standalone.length) publish(state, standalone)
  }
  function attach() {
    const on = (name, fn) => offs.push(ctx.on(name, (...args) => {
      if (disposed) return
      try { fn(...args) } catch (error) { logError(name, error) }
    }, { global: true }))
    offs.push(ctx.jobs.events.subscribe({ owners: 'all' }, event => {
      if (disposed) return
      try {
        if (event.type === 'stopping') {
          const job = owners.get(event.job.owner)?.jobs.get(event.job.id)
          if (job) job.view = advanceJobView(job.view, event.job)
        }
        if (event.type === 'settled') settlement(event)
        if (event.type === 'removed') {
          const state = owners.get(event.job.owner)
          const job = state?.jobs.get(event.job.id)
          if (job) {
            job.removed = true
            for (const carrier of state.carriers) for (const part of carrier.parts) {
              if (part.job !== job) continue
              part.slot = undefined
              part.ranges = []
            }
            job.slots.length = 0
            job.outcome = undefined
            state.jobs.delete(job.id)
            sweep(state)
            refill(state)
            state.lost.delete(job.id)
            shared.commands?.delete(job.id)
            shared.jobGuard?.delete(job.id)
          }
        }
      } catch (error) { logError('job event', error) }
    }))
    offs.push(ctx.on('tools/pre-execute', (exec, next) => {
      if (!disposed && exec.agent && typeof exec.arguments?.job_id === 'string' && ['job_output', 'job_kill'].includes(exec.name)) {
        const job = record(owner(exec.agent), exec.arguments.job_id)
        if (exec.name === 'job_output') job.native.add(exec.callId)
        else (job.stops ??= new Set()).add(exec.callId)
      }
      return next()
    }, { global: true }))
    offs.push(ctx.on('tools/execute', (exec, next) => disposed ? next() : programs.execute(exec, next), { global: true }))
    on('tools/result', observeTool)
    on('agent/inbox/inserted', nativeNotice)
    for (const action of ['claimed', 'discarded']) on(`agent/inbox/${action}`, ({ agent, message }) => {
      const state = owners.get(agent.id)
      if (state?.agent !== agent) return
      for (const c of state.carriers) if (c.messageId === message.id && !c.moving) {
        if (action === 'discarded') {
          settleCarrier(state, c, 'unconfirmed')
          rebuild(state)
        } else c.claimed = true
      }
    })
    on('session/event', sessionEvent)
    on('agent/disposed', ({ agent }) => {
      const state = owners.get(agent.id)
      if (state?.agent === agent) releaseOwner(state)
    })
    offs.push(ctx.on('llm/stream', (options, next) => {
      try { if (!disposed) stream(options) } catch (error) { logError('model input', error) }
      return next()
    }, { global: true }))
    return dispose
  }
  function dispose() {
    disposed = true
    for (const off of offs.splice(0)) { try { if (typeof off === 'function') off() } catch {} }
    for (const state of owners.values()) releaseOwner(state)
  }
  return { attach, dispose, producer, expectTool, firstReturn, runningReturn, waitStarted, readForWait, collectReady, readyCount,
    retryable,
    registrationFailed(agent, id) {
      const state = owners.get(agent.id)
      if (state?.agent === agent && state.jobs.get(id)?.first) state.jobs.delete(id)
    },
    isCommand(agent, id) {
      const state = owners.get(agent.id)
      const job = state?.agent === agent && state.jobs.get(id)
      return !!job?.ours && !job.workflow
    },
    currentView(agent, id) {
      const state = owners.get(agent.id)
      if (state?.agent === agent) return state.jobs.get(id)?.view
    },
    retentionOf(agent) {
      const state = owners.get(agent.id)
      if (state?.agent !== agent) return
      return { bytes: state.recoveryBytes ?? 0, reads: occupied(state) }
    },
    batchOf: id => owners.get(id)?.batch, remainingBudget: id => remaining(owner(agentById(id))),
    reserveBudget: id => remaining(owner(agentById(id))),
    consumeItem: id => { owner(agentById(id)).batch.items++ },
    consumeBudget: (id, chars) => { owner(agentById(id)).batch.usedChars += chars },
  }
}
