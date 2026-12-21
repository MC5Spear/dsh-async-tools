/** A program dispatch log is not a model message. Bind each nested execution
 * to its declared root and accept only intact, unambiguous inspection blocks. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual as equal } from 'node:util'

// The host joins adjacent log entries into one text block, splitting only
// at images. A trailing sandbox note is a separate block, never a log entry.
function rendersLogs(blocks, logs) {
  let index = 0
  for (const block of blocks ?? []) {
    if (block.type === 'image') continue
    if (block.type !== 'text') return false
    if (index === logs.length) break
    let offset = 0
    while (index < logs.length && offset < block.text.length) {
      const entry = logs[index++]
      if (!block.text.startsWith(entry, offset)) return false
      offset += entry.length
    }
    if (offset !== block.text.length) return false
  }
  return index === logs.length
}

const inspected = body => body.endsWith('\n') ? body : body + '\n'
const oneText = (blocks, body) => blocks?.length === 1 && blocks[0].type === 'text' && blocks[0].text === body
const sameDispatch = (data, start) => ['rootCallId', 'parentCallId', 'subCallId', 'name'].every(k => data[k] === start[k]) && equal(data.arguments, start.arguments)

function matches(event, exec, parent) {
  const d = event.data
  if (d.name !== exec.name) return false
  if (exec.parent) return event.type === 'tool/ptc-dispatch-start' && parent && d.parentCallId === parent.exec.callId &&
    d.rootCallId === exec.rootCallId && d.subCallId === exec.callId && equal(d.arguments, exec.arguments)
  if (event.type !== 'tool/call' || d.callId !== exec.callId || exec.rootCallId !== exec.callId) return false
  try { return equal(JSON.parse(d.arguments), exec.arguments) } catch { return false }
}

export function createProgramReceipts() {
  const local = new AsyncLocalStorage()
  const sessions = new WeakMap()
  function records(session) {
    let rows = sessions.get(session)
    if (!rows) {
      rows = { starts: [], active: new Map(), roots: new Set() }
      sessions.set(session, rows)
    }
    return rows
  }
  function execute(exec, next) {
    const session = exec.agent?.session
    if (!session || !exec.token || !exec.toolStep) return next()
    const rows = records(session)
    const parent = rows.active.get(exec.parent?.token)
    const starts = rows.starts.filter(e => matches(e, exec, parent))
    rows.starts = rows.starts.filter(e => !starts.includes(e))
    const start = starts.length === 1 ? starts[0] : undefined
    const row = { exec, start, parent, session, children: [] }
    if (exec.parent) {
      if (start && parent?.root && parent.exec.agent === exec.agent && parent.exec.toolStep === exec.toolStep &&
        parent.exec.rootCallId === exec.rootCallId && parent.start.seq < start.seq) {
        row.root = parent.root
        parent.children.push(row)
      }
    } else if (start && exec.definition && exec.toolStep.agent === exec.agent && exec.toolStep.declares?.(exec.definition)) {
      row.root = row
      rows.roots.add(row)
    }
    rows.active.set(exec.token, row)
    return local.run(row, next)
  }
  function bind(agent, carrier) {
    const row = local.getStore()
    if (!row?.exec.parent || row.exec.agent !== agent || row.exec.callId !== carrier.callId) return
    carrier.program = row
    row.carrier = carrier
  }
  function result(exec, value) {
    const rows = sessions.get(exec.agent?.session)
    const row = rows?.active.get(exec.token)
    if (!row || row.exec !== exec) return
    rows.active.delete(exec.token)
    if (value.isError || exec.signal?.aborted) return row
    if (row.carrier) {
      row.body = row.carrier.expected
      row.intact = !!row.body && oneText(value.content, row.body)
    } else if (row.children.length) {
      const logs = value.value?.logs
      if (!value.value?.outputTruncated && Array.isArray(logs) && logs.every(x => typeof x === 'string') &&
          logs.length && rendersLogs(value.content, logs)) {
        row.logs = logs
        row.blocks = value.content
        row.body = value.content.filter(b => b.type === 'text').map(b => b.text).join('\n')
      }
    }
    return row
  }
  function event(session, event) {
    const { type, data, seq } = event
    if (type === 'step/start' || type === 'turn/end' || type === 'turn/start') {
      sessions.delete(session)
      return
    }
    if (type === 'tool/call' || type === 'tool/ptc-dispatch-start') {
      records(session).starts.push(event)
      return
    }
    const rows = sessions.get(session)
    if (!rows) return
    if (type === 'tool/ptc-dispatch') {
      const candidates = []
      const visit = parent => {
        for (const child of parent.children) {
          if (child.exec.callId === data.subCallId && seq > child.start.seq && sameDispatch(data, child.start.data)) candidates.push(child)
          visit(child)
        }
      }
      for (const root of rows.roots) visit(root)
      for (const child of candidates) {
        child.logged = candidates.length === 1 && child.logSeq === undefined && !data.isError && !data.error && (child.carrier
          ? child.intact && oneText(data.content, child.body) : !!child.blocks && equal(data.content, child.blocks))
        child.logSeq = seq
      }
      return
    }
    if (type !== 'tool/result') return
    for (const root of rows.roots) {
      const start = root.start
      if (!equal(event.sourceEventSeqs, [start.seq])) continue
      rows.roots.delete(root)
      const m = data.message
      if (!root.logs || event.surfaceOp !== 'append' || seq <= start.seq || data.turn !== start.data.turn ||
        data.step !== start.data.step || m?.toolCallId !== root.exec.callId || !m.id || m.isError || data.error || !equal(m.content, root.blocks)) return
      const carriers = []
      function collect(parent, end) {
        let previous = -1
        for (const child of parent.children) {
          if (!child.logged || child.logSeq >= end || !child.body) continue
          const block = inspected(child.body)
          const index = parent.logs.indexOf(block)
          if (index < 0 || index !== parent.logs.lastIndexOf(block) ||
            parent.children.some(other => other !== child && other.body && inspected(other.body) === block)) continue
          if (index <= previous) return false
          previous = index
          if (child.carrier) carriers.push(child.carrier)
          else if (!collect(child, child.logSeq)) return false
        }
        return true
      }
      if (collect(root, seq) && carriers.length) return { root, message: m, carriers }
    }
  }
  return { execute, bind, result, event }
}
