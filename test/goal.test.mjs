import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { hostTestFor } from './_host-gate.mjs'
const test = await hostTestFor('../lib/goal.js')
const name = 'async_goal'
const log = { turn: 4, step: 1 }

// The loop ships its attempt implementation but does not re-export it. Run the
// installed RC's source in tests only, with its own actual stream dependencies.
async function loopAttempt() {
  const path = new URL('./src/assistant-stream.ts', import.meta.resolve('@deepseek-ai/dsh-agent-loop/package.json'))
  const js = stripTypeScriptTypes(await readFile(path, 'utf8'), { mode: 'transform' })
    .replace(/(['"])(@deepseek-ai\/[^'"]+)\1/g, (_, quote, id) => JSON.stringify(import.meta.resolve(id)))
  return (await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))).AssistantStreamAttempt
}
let AssistantStreamAttempt

async function fixture(t, mode = 'native', order) {
  AssistantStreamAttempt ??= await loopAttempt()
  const { Context } = await import('@deepseek-ai/cordis')
  const { ToolsService } = await import('@deepseek-ai/dsh-tools')
  const { agentEvents } = await import('@deepseek-ai/dsh-agent')
  const { SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt')
  const { GoalService } = await import('@deepseek-ai/dsh-goal')
  const toolGoal = await import('@deepseek-ai/dsh-tool-goal')
  const { createScope } = await import('@deepseek-ai/dsh-scope')
  const { ToolStep, NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { markAgentLoopRequest, createAssistantMessage } = await import('@deepseek-ai/dsh-llm')
  const { canonicalHeader } = await import('@deepseek-ai/dsh-session-store')
  const { installGoal } = await import('../lib/goal.js')
  const ctx = new Context()
  const events = []
  const boundary = { lastTurn: log.turn }
  const projections = []
  const session = {
    id: 'test', header: { parentSession: 'ordinary-fork' }, get seq() { return events.length },
    append(type, data) {
      const event = { type, data, seq: events.length, time: Date.now() }
      events.push(event)
      if (type === 'turn/start') boundary.openTurnStartSeq = event.seq
      if (type === 'step/start') boundary.lastStepBoundary = { kind: 'start', seq: event.seq }
      for (const apply of projections) apply(event)
      ctx.emit('session/event', session, event)
      return event
    },
  }
  const agent = { session, id: session.id, status: 'running' }
  const live = { agent, initiator: agent }
  ctx.provide('agents', { list: () => [live.agent], get: id => id === agent.id ? live.agent : undefined,
    currentInitiator: () => live.initiator, turnBoundaryOf: () => boundary })
  ctx.provide('sessionProjections', { register(definition) {
    let state = definition.init()
    projections.push(event => { state = definition.apply(state, event) })
    return { stateOf: () => state }
  } })
  const prompt = ctx.plugin(SystemPrompt, { includeRuntimeContext: false })
  const service = ctx.plugin(ToolsService)
  const owner = ctx.plugin(GoalService, {})
  await new Promise(setImmediate)
  ctx.get('tools').setRoot(new NativeToolRegistry())
  const parent = {}
  const preset = createScope(ctx, parent)
  const scope = createScope(ctx, agent, { parent })
  agent.ctx = scope.ctx
  let ptc
  if (mode !== 'native') {
    ctx.provide('ptcRuntime', { language: 'typescript' })
    const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
    preset.ctx.inject(['tools'], child => { ptc = new PtcToolRegistry(child, { name: 'custom_code' }) })
    await new Promise(setImmediate)
  }
  const tools = preset.ctx.get('tools')
  tools.setRoot(ptc ?? new NativeToolRegistry())
  if (mode === 'mixed') scope.ctx.get('tools').setRoot(new NativeToolRegistry())
  const setting = { state: 'on', agentLang: 'en' }
  let policy
  const checkpoints = []
  const orderSeen = []
  if (order) {
    ctx.provide('llm', {})
    ctx.provide('sessionPersistence', {})
    ctx.provide('sessions', { get: () => session, flush: async s => { assert.equal(s, session); checkpoints.push(s.seq) } })
    policy = await import('@deepseek-ai/dsh-session-checkpoint-policy')
    if (order === 'start-first') ctx.plugin(policy)
  }
  const feature = ctx.inject(['agents', 'tools', 'goals', 'systemPrompt'], child => {
    child.on('llm/stream', (_, next) => { orderSeen.push('stream'); return next() })
    installGoal(child, { get: () => setting }, { readGoalSetting: () => setting.state })
  })
  if (order === 'stream-first') ctx.plugin(policy)
  const provider = preset.ctx.plugin(toolGoal, {})
  await new Promise(setImmediate)
  t.after(async () => {
    await feature.dispose(); await scope.dispose(); await preset.dispose()
    await owner.dispose(); await service.dispose(); await prompt.dispose()
  })
  const goals = ctx.get('goals')
  const systemPrompt = ctx.get('systemPrompt')
  const capture = () => ToolStep.capture(tools, agent)
  const offered = () => tools.get(name, agent)
  const controller = new AbortController()
  const signal = controller.signal
  const context = { agent, session, scope: agent, signal }
  const dispatch = agentEvents(ctx, agent)
  const position = { ...log }
  const created = goals.create(agent, { objective: 'test', maxGoalRounds: 6 })
  const paused = goals.pause(agent, created)
  const expected = { id: paused.id, revision: paused.revision }
  session.append('turn/start', { turn: log.turn })
  const block = { type: 'tool-call', name, id: 'call', arguments: JSON.stringify({ expected }) }
  let assembly, toolStep, revision = 0, count = 0, current
  const source = { provider: 'test', model: 'test' }
  const assemble = async () => {
    toolStep = capture()
    assembly = await systemPrompt.assemble({ ...context, toolStep })
    return assembly
  }
  const pre = async () => {
    await dispatch.waterfall('agent/pre-step', { ...position, signal }, async () => ({ kind: 'enter', messages: [] }))
    session.append('step/start', { ...position })
  }
  const refresh = () => systemPrompt.refreshContext(assembly, context).contexts.find(c => c.name === 'dsh-async-tools:goal')?.text
  const request = (extra = {}) => {
    const header = canonicalHeader({ config: source, tools: assembly.tools })
    return markAgentLoopRequest(Object.freeze({ ...header.config, sessionId: session.id, tools: header.tools, signal, ...extra }))
  }
  const stream = (options = request()) => ctx.waterfall('llm/stream', options, () => [])
  const makeAttempt = (startOverride, endOverride) => new AssistantStreamAttempt(
    session.id, ++count, () => ++revision, position.turn, position.step, frame => {
      if (frame.type === 'start') {
        orderSeen.push('start')
        if (startOverride) Object.assign(frame, startOverride)
      }
      if (frame.type === 'end' && endOverride) Object.assign(frame, endOverride)
      dispatch.emit('agent/assistant-stream', { frame })
    })
  const start = (extra, endOverride) => { current = makeAttempt(extra, endOverride); current.start() }
  const end = (type = 'assistant/message', extra = {}, outcome = {}, calls = [block]) => {
    current ??= makeAttempt() // missing-start negative case
    const data = { ...position }
    if (type === 'assistant/message') {
      calls.forEach((call, index) => current.push({ type: 'tool-call-delta', index, id: call.id, name, argumentsDelta: call.arguments }))
      data.message = createAssistantMessage({ content: current.blocks(), source })
    }
    current.settle(type, () => {
      const event = session.append(type, { ...data, stream: current.stream, ...extra })
      return outcome.seq ?? event.seq
    })
  }
  const batch = (extra = {}) => tools.execute({ agent, signal, log: { ...position }, calls: [block], toolStep, ...extra })
  const finishStep = () => { session.append('step/end', { ...position }); position.step++ }
  const writes = () => events.filter(e => e.type === 'goal/change' && e.data.operation === 'resume')
  const prepare = async () => { await assemble(); await pre(); refresh() }
  const attempt = () => { stream(); start(); end() }
  return { ctx, goals, agent, session, provider, scope, live, controller, boundary, tools, offered, capture, assemble, pre, checkpoints,
    refresh, prepare, request, stream, start, end, attempt, batch, writes, expected, block, setting, ptc, signal, orderSeen, finishStep }
}

for (const order of ['stream-first', 'start-first']) test(`native host dispatch with ${order}, no plugin preset row`, async t => {
  const f = await fixture(t, 'native', order)
  const original = f.offered()
  assert.equal(original?.host, 'independent')
  assert.equal(f.tools.get(name), undefined)
  const step = f.assemble()
  f.setting.state = 'off'
  f.setting.agentLang = 'zh'
  await step
  await f.pre()
  assert.match(f.refresh(), /async_goal/)
  assert.equal(f.offered(), original)
  const stream = f.stream()
  f.start()
  for await (const _ of stream) assert.fail('empty model transport')
  assert.equal(f.checkpoints.length, 2)
  assert.deepEqual(f.orderSeen, order === 'stream-first' ? ['stream', 'start'] : ['start', 'stream'])
  f.end()
  const result = await f.batch()
  assert.equal(result.results[0].result.isError, false, JSON.stringify(result))
  assert.equal(f.writes().length, 1)
  const goal = f.goals.get(f.agent)
  assert.equal(goal.activation, 'armed')
  assert.equal(goal.phase, 'active')
  assert.equal(goal.revision, f.expected.revision + 1)
  assert.equal(goal.maxGoalRounds, 6)
  f.session.append('step/end', log)
  assert.equal(f.offered(), undefined)
  f.setting.state = 'on'
  assert.notEqual(f.offered(), original)
  f.setting.agentLang = 'en'
  assert.equal(f.offered(), original)
})

test('the selected native root and Agent restrictions must both admit the real reader and continuation', async t => {
  const native = await import('@deepseek-ai/dsh-tool-registry-native')
  const { getDshRuntimeVersion, loadOverlayPatches } = await import('@deepseek-ai/dsh-app-boot')
  const { join } = await import('node:path')
  const reader = 'get_goal'
  const both = [reader, name]
  const cases = [
    ['omitted', {}, [], true, true],
    ['reader restricted', {}, [reader], false, false],
    ['continuation restricted', {}, [name], true, false],
  ]
  if (['0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5'].includes(getDshRuntimeVersion())) {
    const file = join(process.env.DSAT_HOST_MODULES, '@deepseek-ai/dsh-web-app/presets/chat.patch.yml')
    const chat = loadOverlayPatches('dsh', file).flatMap(p => p.insert ?? []).find(row => row.config?.id === 'chat')
    const config = chat.config.plugins.find(row => row.name === '@deepseek-ai/dsh-tool-registry-native').config
    assert.deepEqual(config.allow, ['web_search', 'web_fetch'])
    cases.push(['allowed', { allow: both }, [], true, true],
      ['reader only', { allow: [reader] }, [], true, false],
      ['continuation only', { allow: [name] }, [], false, false],
      ['empty', { allow: [] }, [], false, false],
      ['chat', config, [], false, false],
      ['both but reader restricted', { allow: both }, [reader], false, false],
      ['both but continuation restricted', { allow: both }, [name], true, false])
  }
  for (const [label, config, deny, readable, permitted] of cases) {
    const f = await fixture(t)
    const original = f.tools.get(reader, f.agent)
    assert.ok(original)
    assert.ok(f.offered(), label)
    // A registered control distinguishes chat's narrow list from an empty root.
    f.tools.register({ name: 'web_fetch', description: 'control', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: () => [] }, execute: async () => '' })
    const unfiltered = f.tools.getAll(f.agent)
    // Keep the preset's unrestricted root live. Only this Agent selects the closer root.
    await f.scope.ctx.plugin(native, config)
    if (deny.length) f.scope.ctx.get('tools').restrict({ deny })
    if (!deny.includes(reader)) assert.equal(f.tools.registrations.get(reader, f.agent), original, label)
    const exposed = f.tools.getAll(f.agent)
    if (config.allow) assert.ok(exposed.every(tool => config.allow.includes(tool.name)), label)
    else if (!deny.length) assert.deepEqual(exposed, unfiltered, label)
    for (const [key, allowed] of [[reader, readable], [name, permitted], ['web_fetch', config.allow?.includes('web_fetch') ?? true]]) {
      const definition = f.tools.get(key, f.agent)
      assert.equal(!!definition, allowed, `${label}: ${key}`)
      assert.equal(exposed.find(tool => tool.name === key), definition, label)
    }
    if (readable) {
      const read = await f.batch({ log: undefined, toolStep: f.capture(), calls: [{ ...f.block, name: reader, id: 'read', arguments: '{}' }] })
      const goal = read.results[0].result.value.goal
      assert.equal(goal.phase, 'paused', label)
      assert.deepEqual({ id: goal.id, revision: goal.revision }, f.expected, label)
    }
    await f.prepare()
    const names = (f.request().tools ?? []).map(tool => tool.name)
    assert.equal(names.includes(reader), readable, label)
    assert.equal(names.includes(name), permitted, label)
    assert.equal(!!f.refresh(), permitted, label)
    f.attempt()
    const batch = await f.batch()
    assert.equal(batch.results[0].result.isError, !permitted, label)
    assert.equal(f.writes().length, permitted ? 1 : 0, label)
    const goal = f.goals.get(f.agent)
    assert.equal(goal.phase, permitted ? 'active' : 'paused', label)
    assert.equal(goal.id, f.expected.id, label)
    assert.equal(goal.revision, f.expected.revision + Number(permitted), label)
  }
})

test('a missing optional tool-goal peer does not disable unrelated tools', async () => {
  const { registerHooks } = await import('node:module')
  let absent = false
  const hook = registerHooks({ resolve(id, context, next) {
    if (id === '@deepseek-ai/dsh-tool-goal') { absent = true; throw Error('peer absent') }
    return next(id, context)
  } })
  try {
    const { createGoalSources } = await import('../lib/goal-source.js?without-tool-goal')
    assert.equal(absent, true)
    const sources = createGoalSources({}, () => {})
    sources.refresh()
    assert.equal(sources.current({}), undefined)
    const { createWaitTool } = await import('../lib/wait.js')
    assert.equal(createWaitTool({}, { agentLang: 'en', settings: {} }, {}).name, 'async_wait')
  } finally { hook.deregister() }
})

test('setting RPC is independent of live Agents and fails closed on an unreadable setting', async () => {
  const { GoalStateService } = await import('../lib/goal.js')
  for (const state of ['off', 'on', 'unknown', undefined]) {
    const shared = { readGoalSetting() { if (!state) throw Error('missing'); return state } }
    assert.deepEqual(await GoalStateService.prototype.state.call({ shared }), { state: state ?? 'unknown' })
  }
})

test('PTC never binds the continuation; a Native Agent under that same registration layer can use it', async t => {
  const f = await fixture(t, 'ptc')
  const names = () => f.ptc.bindings(f.agent, f.capture()).map(d => d.name)
  assert.ok(names().includes('get_goal'))
  assert.ok(!names().includes(name))
  assert.equal(f.offered(), undefined)
  await f.prepare()
  assert.ok(!f.request().tools.some(tool => tool.name === name))
  assert.ok(!f.refresh())
  f.attempt()
  assert.equal((await f.batch()).results[0].result.isError, true)
  assert.equal(f.writes().length, 0)
  assert.equal(f.goals.get(f.agent).phase, 'paused')
  f.finishStep()
  const { NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')
  const remove = f.scope.ctx.get('tools').setRoot(new NativeToolRegistry())
  await f.prepare()
  assert.match(f.refresh(), /async_goal/)
  f.attempt()
  await f.batch()
  assert.equal(f.writes().length, 1)
  remove()
})

for (const retry of [false, true]) test(`withdraw the original definition on switching Native to PTC (retry=${retry})`, async t => {
  const f = await fixture(t)
  await f.prepare()
  if (retry) {
    f.stream(); f.start(); f.end('assistant/attempt')
    f.setting.state = 'unknown'
    assert.equal(f.refresh(), '')
    assert.ok(f.offered())
  }
  const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
  let root
  f.scope.ctx.inject(['tools'], child => { root = new PtcToolRegistry(child, { name: 'other' }) })
  await new Promise(setImmediate)
  f.scope.ctx.get('tools').setRoot(root)
  assert.ok(!root.bindings(f.agent, f.capture()).some(d => d.name === name))
  assert.equal(f.refresh(), '')
})

test('a closer same-name reader, provider exit and a delegated session do not inherit authority', async t => {
  const f = await fixture(t)
  const original = f.offered()
  const reader = f.tools.get('get_goal', f.agent)
  const remove = f.scope.ctx.get('tools').register({ ...reader })
  assert.equal(f.offered(), undefined)
  remove()
  assert.equal(f.offered(), original)
  f.session.header.delegationDepth = 1
  assert.equal(f.offered(), undefined)
  delete f.session.header.delegationDepth
  f.session.header.origin = 'subagent'
  assert.equal(f.offered(), undefined)
  delete f.session.header.origin
  assert.equal(f.offered(), original)
  await f.provider.dispose()
  f.tools.register({ ...reader })
  assert.equal(f.offered(), undefined)
})

test('independent attempts: deny an off retry, preserve the next enabled retry across a later setting failure', async t => {
  const f = await fixture(t)
  await f.prepare()
  f.start(); f.stream(); f.end('assistant/attempt')
  const declared = f.offered()
  f.setting.state = 'off'
  assert.equal(f.refresh(), '')
  assert.equal(f.offered(), declared)
  f.setting.state = 'on'
  assert.equal(f.refresh(), '')
  f.stream(); f.start(); f.end('assistant/attempt')
  assert.match(f.refresh(), /async_goal/)
  f.start(); f.setting.state = 'unknown'; f.stream(); f.end()
  await f.batch()
  assert.equal(f.writes().length, 1)
})

for (const [state, lang, reason] of [
  ['off', 'zh', /准备这次重试时，目标继续已关闭/],
  ['unknown', 'zh', /准备这次重试时，无法确认目标继续设置/],
  ['off', 'en', /was off when this retry was prepared/],
  ['unknown', 'en', /could not be verified when this retry was prepared/],
]) test(`denied ${state} retry: dispatch both calls to the original definition and explain in ${lang}`, async t => {
  const f = await fixture(t)
  f.setting.agentLang = lang === 'en' ? 'zh' : 'en'
  const original = f.offered()
  const before = f.goals.get(f.agent)
  await f.prepare()
  const first = f.request()
  f.stream(first); f.start(); f.end('assistant/attempt')
  f.setting.state = state
  f.setting.agentLang = lang
  assert.equal(f.refresh(), '')
  assert.equal(f.offered(), original)
  assert.ok(f.tools.getAll(f.agent).includes(original))
  const retry = f.request()
  assert.deepEqual(retry.tools, first.tools)
  f.start(); f.stream(retry)
  const calls = [f.block, { ...f.block, id: 'second' }]
  f.end('assistant/message', {}, {}, calls)
  if (lang === 'zh') f.setting.state = 'on' // the prepared retry remains denied
  const reads = t.mock.method(f.goals, 'get')
  const resumes = t.mock.method(f.goals, 'resume')
  const { results } = await f.batch({ calls })
  assert.equal(results.length, 2)
  for (const { result } of results) {
    assert.equal(result.isError, true)
    assert.notEqual(result.error.info?.code, 'UNKNOWN_TOOL')
    assert.match(result.error.message, reason)
  }
  assert.equal(reads.mock.callCount(), 0)
  assert.equal(resumes.mock.callCount(), 0)
  assert.deepEqual(f.goals.get(f.agent), before)
  assert.equal(f.writes().length, 0)
  f.finishStep()
  if (lang === 'en') {
    assert.equal(f.offered(), undefined)
    assert.ok(!f.capture().declarations.some(tool => tool.name === name))
  }
  f.setting.state = 'on'
  await f.prepare()
  assert.match(f.refresh(), /async_goal/)
  f.attempt(); await f.batch()
  assert.equal(f.writes().length, 1)
})

test('reopening cannot authorize an undeclared tool or a denied retry', async t => {
  for (const initial of ['off', 'on']) {
    const f = await fixture(t)
    f.setting.state = initial
    await f.prepare()
    f.start(); f.stream(); f.end('assistant/attempt')
    f.setting.state = initial === 'off' ? 'on' : 'unknown'
    assert.equal(f.refresh(), '')
    f.setting.state = 'on'
    f.attempt(); await f.batch()
    assert.equal(f.writes().length, 0)
  }
})

test('only execution checks paused state; a current ref from the same response is accepted', async t => {
  const f = await fixture(t)
  const active = f.goals.resume(f.agent, f.expected)
  await f.prepare()
  assert.match(f.refresh(), /async_goal/)
  const paused = f.goals.pause(f.agent, active)
  f.block.arguments = JSON.stringify({ expected: { id: paused.id, revision: paused.revision } })
  f.attempt(); await f.batch()
  assert.equal(f.writes().length, 2)
})

test('reject missing, conflicting, stale and replayed request evidence', async t => {
  for (const invoke of [
    f => { f.start(); f.end() }, f => { f.stream(); f.end() },
    f => { f.start(); f.stream(); f.stream(); f.end() },
    f => { f.stream(); f.start(); f.start(); f.end() },
    f => { f.stream(); f.start({ turn: 9 }); f.end() },
    f => { f.stream(); f.start({ step: 9 }); f.end() },
    f => { f.stream(); f.start(undefined, { attemptId: 'other' }); f.end() },
    f => { f.stream(); f.start(undefined, { outcome: { kind: 'abandoned' } }); f.end() },
    f => { f.stream(); f.start(); f.end('assistant/message', { step: 9 }) },
    f => { f.start(); f.stream({ ...f.request() }); f.end() },
    f => { f.stream(f.request({ tools: [] })); f.start(); f.end() },
    f => { f.start(); f.stream(f.request({ signal: new AbortController().signal })); f.end() },
    f => { f.start(); f.stream(); f.end('assistant/message', { interrupted: true }) },
    f => { f.start(); f.stream(); f.end('assistant/message', {}, { seq: 0 }) },
    f => { f.start(); f.stream(); f.end('assistant/message', { message: { content: [f.block, f.block] } }) },
    f => { f.start(); f.stream(); f.end('assistant/attempt'); f.refresh(); f.start({ revision: 1 }); f.stream(); f.end() },
    f => { const r = f.request(); f.start(); f.stream(r); f.end('assistant/attempt'); f.refresh(); f.start(); f.stream(r); f.end() },
  ]) {
    const f = await fixture(t)
    await f.prepare(); invoke(f); await f.batch()
    assert.equal(f.writes().length, 0, String(invoke))
  }
})

test('recheck the exact driver, step, dispatch identity, arguments, cancellation and revision', async t => {
  for (const change of [
    f => { f.agent.status = 'idle' }, f => { f.live.initiator = undefined },
    f => { f.live.agent = { ...f.agent } }, f => { f.agent.session = { ...f.session } },
    f => { f.boundary.openTurnStartSeq++ }, f => { f.boundary.lastStepBoundary.seq++ },
    f => { f.boundary.lastStepBoundary.kind = 'end' }, f => { f.boundary.lastTurn++ },
    f => { f.session.append('turn/end', log) }, f => { f.session.append('step/end', log) },
    f => { f.controller.abort() }, f => { f.goals.edit(f.agent, f.expected, { objective: 'edited' }) },
    f => { f.ctx.on('tools/execute', (exec, next) => { exec.token = Symbol(); return next() }, { global: true }) },
    f => { f.ctx.on('tools/execute', (exec, next) => { exec.parent = {}; return next() }, { global: true }) },
    f => { f.ctx.on('tools/execute', (exec, next) => { exec.signal = AbortSignal.abort(); return next() }, { global: true }) },
    f => ({ toolStep: f.capture() }), f => ({ log: { ...log, turn: 7 } }),
    f => ({ calls: [{ ...f.block, arguments: f.block.arguments + ' ' }] }),
  ]) {
    const f = await fixture(t)
    await f.prepare(); f.attempt()
    await f.batch(change(f))
    assert.equal(f.writes().length, 0, String(change))
  }
})

test('a tool body called by hand or replayed after settlement has no permission', async t => {
  const f = await fixture(t)
  await f.prepare(); f.attempt()
  await assert.rejects(f.offered().execute({ expected: f.expected }, { agent: f.agent }))
  await f.batch(); await f.batch()
  assert.equal(f.writes().length, 1)
})

test('invalid expected fields and unconfirmed writes fail without an automatic retry', async t => {
  for (const change of [{ extra: 1 }, { id: ' goal' }, { revision: 1.5 }, { revision: 0 }]) {
    const f = await fixture(t)
    f.block.arguments = JSON.stringify({ expected: { ...f.expected, ...change } })
    await f.prepare(); f.attempt(); await f.batch()
    assert.equal(f.writes().length, 0)
  }
  const f = await fixture(t)
  await f.prepare(); f.attempt()
  const resume = f.goals.resume.bind(f.goals)
  f.goals.resume = (...args) => { resume(...args); return undefined }
  const result = await f.batch()
  assert.match(result.results[0].result.error.message, /get_goal/)
  assert.equal(f.writes().length, 1)
})
