/** Tool tokens identify executions; session sequence numbers identify durable records. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual as equal } from 'node:util'
import { ASK_TOOL_NAME } from './ask-constants.mjs'

function parsed(value) {
  try { return JSON.parse(value) } catch { return undefined }
}

function questionsOf(exec) {
  // Both legacy and timed forward header but not extra tool arguments such
  // as detail. A direct service request already carries its own presentation.
  return exec.arguments?.questions?.map(({ id, question, header, options, multi_select }) => ({ id, question,
    ...(header === undefined ? {} : { header }), ...(options === undefined ? {} : { options }),
    ...(multi_select === undefined ? {} : { multiSelect: multi_select }) }))
}

// The PTC entry projects timeoutMs from its own runtime, including a fixed
// provider different from the ambient ptcRuntime. Snapshot it on entry.
function timedEntry(exec) {
  try {
    const definition = exec.definition
    if (!definition || definition.name !== exec.name || (exec.toolStep && !exec.toolStep.declares(definition))) return false
    return definition.parameters?.properties?.timeoutMs?.type === 'number'
  } catch { return false }
}

function matchesStart(event, exec, parent) {
  const d = event.data
  if (d.name !== exec.name) return false
  if (!exec.parent) return event.type === 'tool/call' && d.callId === exec.callId && equal(parsed(d.arguments), exec.arguments)
  return event.type === 'tool/ptc-dispatch-start' && parent?.root && d.rootCallId === exec.rootCallId &&
    d.parentCallId === parent.exec.callId && d.subCallId === exec.callId && equal(d.arguments, exec.arguments)
}

function matchesResult(row, result) {
  const { start, exec } = row, d = result.data
  if (!start || result.seq <= start.seq) return false
  if (exec.parent) return result.type === 'tool/ptc-dispatch' && d.subCallId === exec.callId &&
    d.rootCallId === exec.rootCallId && d.parentCallId === start.data.parentCallId && d.name === exec.name &&
    equal(d.arguments, start.data.arguments)
  return result.type === 'tool/result' && result.surfaceOp === 'append' && equal(result.sourceEventSeqs, [start.seq]) &&
    d.turn === start.data.turn && d.step === start.data.step && d.message?.toolCallId === exec.callId
}

export class AskExecutions {
  local = new AsyncLocalStorage()
  active = new Map()
  starts = new WeakMap()
  pending = new Set()
  constructor(registry) { this.registry = registry }

  execute(exec, next) {
    if (!exec.agent || !exec.token) return this.local.run(undefined, next)
    const session = exec.agent.session
    const candidate = this.active.get(exec.parent?.token)
    const parent = candidate?.exec.agent === exec.agent && candidate.exec.rootCallId === exec.rootCallId ? candidate : undefined
    const starts = this.starts.get(session) ?? []
    const candidates = starts.filter(event => matchesStart(event, exec, parent))
    this.starts.set(session, starts.filter(event => !candidates.includes(event)))
    const start = candidates.length === 1 ? candidates[0] : undefined
    const row = { exec, session, start, parent, root: exec.parent ? parent?.root : start,
      timed: !!start && exec.name !== ASK_TOOL_NAME && timedEntry(exec) }
    this.active.set(exec.token, row)
    return this.local.run(row, next)
  }

  bind(request, batch) {
    const row = this.local.getStore(), exec = row?.exec
    if (exec?.name !== ASK_TOOL_NAME) return
    if (this.active.get(exec.token) !== row || row.batch || exec.agent !== batch.agent ||
        (request.wait && request.wait.callId !== exec.callId) || !equal(questionsOf(exec), request.questions)) {
      this.registry.gap('execution', batch.batchId)
      throw Error('ASK_EXECUTION_MISMATCH')
    }
    row.batch = batch
    batch.execution = row
    batch.timedProgram = row.start?.type === 'tool/ptc-dispatch-start' && row.parent?.timed === true
    if (!row.start || !row.root) this.registry.gap('start', batch.batchId)
    else batch.startSeq = row.start.seq
  }

  result(exec, result) {
    const row = this.active.get(exec.token)
    if (!row || exec !== row.exec) return
    this.active.delete(exec.token)
    for (const child of [...this.active.values()]) {
      if (child.parent === row) this.end(child)
    }
    for (const item of this.pending) if (item.parent === row) this.end(item)
    const batch = row.batch
    if (!batch) return
    if (batch.phase !== 'settling') { this.registry.cancel(batch, exec.signal?.reason); return }
    if (result.isError !== false || !equal(result.value, batch.value)) {
      if (result.isError && ['ASK_ABORTED', 'ASK_CANCELLED', 'ABORTED'].includes(result.error?.info?.code)) {
        for (const receipt of batch.receipts) receipt.cancelled = true
      }
      this.registry.complete(batch, result.isError ? 'failed' : 'unknown')
      return
    }
    if (batch.startSeq !== undefined) this.pending.add(row)
    this.registry.complete(batch, 'returned')
  }

  event(session, event) {
    const { type, data } = event
    if (type === 'turn/end' || type === 'step/start' || type === 'turn/start') {
      this.clear(session)
      return
    }
    if (type === 'tool/call' || type === 'tool/ptc-dispatch-start') {
      const starts = this.starts.get(session) ?? []
      starts.push(event)
      this.starts.set(session, starts)
      return
    }
    if (type === 'agent/inbox/spliced') {
      if (data.target !== 'next-step' || data.inserted?.length !== 1) return
      const message = data.inserted[0]
      for (const row of this.pending) {
        if (row.session === session && !row.notice && row.messageId === message.id &&
            message.source?.batchId === row.batch.batchId && message.source.initial === true) row.notice = event
      }
      return
    }
    if (type !== 'tool/result' && type !== 'tool/ptc-dispatch') return
    const rows = [...this.pending].filter(row => row.session === session && matchesResult(row, event))
    if (rows.length !== 1) { for (const row of rows) this.end(row); return }
    const row = rows[0], { root, start, notice, batch } = row
    this.pending.delete(row)
    const message = type === 'tool/result' ? data.message : data
    const blocks = message.content
    if (data.error || message.isError === true || blocks?.length !== 1 || blocks[0].type !== 'text' ||
        (row.messageId && !notice) ||
        !this.registry.records?.save({ session, root, start, notice, result: event, canonical: batch.value })) {
      this.registry.gap('record', batch.batchId)
    } else this.registry.changed(batch.sessionId)
  }

  end(row) {
    this.active.delete(row.exec.token)
    if (this.pending.delete(row)) this.registry.gap('record', row.batch.batchId)
    if (!row.batch || row.batch.outcome) return
    if (row.batch.phase === 'settling') this.registry.complete(row.batch, 'unknown')
    else this.registry.cancel(row.batch, row.exec.signal?.reason)
  }

  clear(session) {
    this.starts.delete(session)
    for (const row of this.active.values()) if (row.session === session) this.end(row)
    for (const row of this.pending) if (row.session === session) this.end(row)
  }

  dispose() {
    this.local.disable()
    this.pending.clear()
    this.active.clear()
  }
}
