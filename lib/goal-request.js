import { isDeepStrictEqual } from 'node:util'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { promptTexts } from './text.js'
import { createGoalSources } from './goal-source.js'

const name = 'async_goal'
const same = (a, b) => isDeepStrictEqual(a, b, true)

function declared(options, definition) {
  const items = options.tools?.filter(tool => tool.name === definition.name)
  return items?.length === 1 && items[0].description === definition.description &&
    same(items[0].parameters, definition.parameters)
}

export function bindGoalRequests(ctx, definitions, readSetting, language) {
  const { agents, tools } = ctx
  const steps = new Map()
  const requests = new WeakSet()
  const revisions = new WeakMap()
  const dispatches = new WeakMap()
  const sources = createGoalSources(ctx, clear)
  const on = (event, handler) => ctx.on(event, handler, { global: true })

  function clear(agent) {
    const record = steps.get(agent)
    if (record) record.signal.removeEventListener('abort', record.abort)
    steps.delete(agent)
  }

  function offered(agent) {
    const source = sources.current(agent)
    if (!source) return
    const record = steps.get(agent)
    // Both RCs re-resolve this exact entry at dispatch, even for a denied retry.
    // Keep the declaration, not the previous attempt's permission.
    if (record?.source === source) return record.definition
    return readSetting() === 'on' ? definitions[language()] : undefined
  }

  function boundary(agent, session) {
    if (agent.status !== 'running' || agents.currentInitiator() !== agent || agent.session !== session) return
    const position = agents.turnBoundaryOf(session)
    if (Number.isSafeInteger(position.openTurnStartSeq)) return position
  }

  function live(record) {
    if (!record || steps.get(record.agent) !== record || record.signal.aborted ||
        sources.current(record.agent) !== record.source) return false
    const position = boundary(record.agent, record.session)
    return position?.openTurnStartSeq === record.turnSeq && position.lastTurn === record.turn &&
      (record.stepSeq === undefined || (position.lastStepBoundary?.kind === 'start' &&
        position.lastStepBoundary.seq === record.stepSeq))
  }

  function contextText({ agent, scope, session, toolStep, signal }) {
    if (!agent || agent !== scope || !signal || signal.aborted) return ''
    if (toolStep) {
      const source = sources.current(agent)
      const position = source && boundary(agent, session)
      if (!position || toolStep.agent !== agent || !toolStep.declares(source.reader)) return ''
      const definition = Object.values(definitions).find(tool => toolStep.declares(tool))
      if (!definition) return ''
      const previous = steps.get(agent)
      if (previous) {
        if (previous.toolStep === toolStep && previous.signal === signal && live(previous)) {
          return previous.guidance
        }
        // A second proposed assembly before pre-step is ambiguous. A preview
        // during an already admitted step cannot replace its capture.
        if (previous.step === undefined) clear(agent)
        return ''
      }
      const guidance = promptTexts(language()).goalGuidance
      const abort = () => clear(agent)
      steps.set(agent, { agent, session, signal, toolStep, source, definition, guidance, abort,
        turn: position.lastTurn, turnSeq: position.openTurnStartSeq })
      signal.addEventListener('abort', abort, { once: true })
      return guidance
    }
    const record = steps.get(agent)
    if (!record || record.signal !== signal || record.session !== session || record.stepSeq === undefined || !live(record)) return ''
    if (!record.attempt || record.attempt.retry) {
      let decision = 'on' // first request: the captured definition was offered only while enabled
      if (record.attempt) {
        decision = readSetting()
        if (tools.get('get_goal', agent) !== record.source.reader || tools.get(name, agent) !== record.definition) {
          decision = 'unavailable'
        }
        record.guidance = decision === 'on' ? promptTexts(language()).goalGuidance : ''
      }
      record.attempt = { decision, valid: true, calls: new Map(), started: new Map() }
    }
    return record.attempt.valid ? record.guidance : ''
  }

  function observeRequest(options) {
    if (!isAgentLoopRequest(options)) return
    const replay = requests.has(options)
    requests.add(options)
    const agent = agents.get(options.sessionId)
    const record = steps.get(agent)
    const attempt = record?.attempt
    if (!attempt || attempt.ended) return
    if (replay || attempt.request || !live(record) || record.signal !== options.signal ||
        !declared(options, record.definition) || !declared(options, record.source.reader)) {
      attempt.valid = false
      return
    }
    attempt.request = options
  }

  function frameOf({ agent, frame }) {
    if (frame.type === 'chunk') return
    const record = steps.get(agent)
    const attempt = record?.attempt
    const last = revisions.get(agent) ?? 0
    if (frame.type === 'start' && frame.revision > last) revisions.set(agent, frame.revision)
    if (!attempt || attempt.ended) return
    if (!live(record)) {
      attempt.valid = false
      return
    }
    // Only start carries a position. End identifies that same attempt by ID
    // and cites the committed session event, which carries the position again.
    if (frame.type === 'start') {
      if (frame.turn !== record.turn || frame.step !== record.step || attempt.id || !frame.attemptId ||
          !Number.isSafeInteger(frame.revision) || frame.revision <= last) {
        attempt.valid = false
      } else attempt.id = frame.attemptId
      return
    }
    if (frame.type !== 'end') return
    attempt.ended = true
    const event = attempt.event
    if (!attempt.id || frame.attemptId !== attempt.id || frame.outcome?.kind !== 'committed' ||
        !event || event.type !== frame.outcome.eventType || event.seq !== frame.outcome.seq) return
    if (event.type === 'assistant/attempt') {
      record.guidance = ''
      attempt.valid = false
      attempt.retry = true
      return
    }
    if (!attempt.valid || !attempt.request || event.data.interrupted) return
    const ids = new Set()
    for (const block of event.data.message.content) {
      if (block.type !== 'tool-call') continue
      if (ids.has(block.id)) { attempt.calls.clear(); return }
      ids.add(block.id)
      if (block.name === name && block.id) attempt.calls.set(block.id, block.arguments)
    }
  }

  function eventOf(session, event) {
    const agent = agents.get(session.id)
    if (!agent || agent.session !== session) return
    const { type, data, seq } = event
    if (type === 'turn/start' || type === 'step/end' || type === 'turn/end') {
      clear(agent)
      if (type !== 'turn/end') sources.refresh()
      return
    }
    const record = steps.get(agent)
    if (!record || record.turn !== data?.turn || record.step !== data.step) return
    if (type === 'step/start') {
      if (record.stepSeq !== undefined || !Number.isSafeInteger(seq) || seq <= record.turnSeq) clear(agent)
      else record.stepSeq = seq
      return
    }
    const attempt = record.attempt
    if (!attempt || seq <= record.stepSeq) return
    if (type === 'assistant/message' || type === 'assistant/attempt') {
      if (attempt.event || attempt.ended) { clear(agent); return }
      attempt.event = event
    } else if (type === 'tool/call' && attempt.ended && data.name === name) {
      const raw = attempt.calls.get(data.callId)
      attempt.calls.delete(data.callId)
      attempt.started.delete(data.callId)
      if (typeof raw !== 'string' || raw !== data.arguments || !(seq > attempt.event?.seq)) return
      try { attempt.started.set(data.callId, JSON.parse(raw)) } catch {}
    } else if (type === 'tool/result') attempt.started.delete(data.message?.callId)
  }

  function matches(exec, record) {
    return record && exec.agent === record.agent && exec.name === name && exec.parent === undefined &&
      exec.callId === exec.rootCallId && exec.toolStep === record.toolStep && exec.definition === record.definition &&
      typeof exec.token === 'symbol' && exec.signal?.aborted === false && live(record)
  }

  async function dispatch(exec, next) {
    if (exec.name !== name) return next()
    const record = steps.get(exec.agent)
    const attempt = record?.attempt
    const args = attempt?.started.get(exec.callId)
    if (!attempt?.started.delete(exec.callId) || !matches(exec, record) || !same(args, exec.arguments)) return next()
    dispatches.set(exec, { record, attempt, token: exec.token, id: exec.callId, args })
    try { return await next() } finally { dispatches.delete(exec) }
  }

  function consume(args, exec) {
    const ticket = dispatches.get(exec)
    dispatches.delete(exec)
    if (!ticket || ticket.token !== exec.token || ticket.id !== exec.callId ||
        !same(ticket.args, args) || !same(ticket.args, exec.arguments)) return false
    const { record, attempt } = ticket
    if (record.attempt !== attempt || !attempt.valid || !matches(exec, record)) return false
    if (tools.get('get_goal', exec.agent) !== record.source.reader || tools.get(name, exec.agent) !== record.definition ||
        record.signal.aborted || exec.signal.aborted) return false
    return attempt.decision === 'on' ? { signal: record.signal } : { denial: attempt.decision }
  }

  ctx.effect(() => () => sources.dispose(), 'async_goal sources')
  tools.include({
    get: (key, agent) => key === name ? offered(agent) : undefined,
    getAll(agent) { const tool = offered(agent); return tool ? [tool] : [] },
  })
  ctx.systemPrompt.context({
    name: 'dsh-async-tools:goal', order: 2401, required: true, interpolate: false,
    text(context) {
      try { return contextText(context) } catch { clear(context.agent); return '' }
    },
  })
  on('tools/change', sources.refresh)
  on('agent-preset/selected', sources.refresh)
  on('internal/status', sources.status)
  on('agent/created', sources.refresh)
  on('agent/disposed', ({ agent }) => sources.remove(agent))
  on('session/disposed', session => {
    const agent = agents.get(session.id)
    if (agent?.session === session) sources.remove(agent)
  })
  on('agent/pre-step', async ({ agent, turn, step, signal }, next) => {
    const record = steps.get(agent)
    if (!record) return next()
    if (record.step !== undefined || record.signal !== signal || record.turn !== turn || !live(record)) {
      clear(agent)
      return next()
    }
    record.step = step
    try {
      const decision = await next()
      if (decision.kind !== 'enter') clear(agent)
      return decision
    } catch (error) { clear(agent); throw error }
  })
  on('session/event', eventOf)
  on('llm/stream', (options, next) => {
    try { observeRequest(options) } catch { /* incomplete attempts cannot dispatch */ }
    return next()
  })
  on('agent/assistant-stream', frameOf)
  on('tools/execute', dispatch)
  sources.refresh()
  return consume
}
