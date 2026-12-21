import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'
import { guidanceSentence } from '../lib/text.js'
const test = await hostTestFor('../lib/guidance.js')

async function fixture(t, ptc = false, dynamic = true) {
  const { Context } = await import('@deepseek-ai/cordis')
  const { ToolsService } = await import('@deepseek-ai/dsh-tools')
  const { createScope } = await import('@deepseek-ai/dsh-scope')
  const { NativeToolRegistry, ToolStep } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
  const { createGuidanceEngine } = await import('../lib/guidance.js')
  const ctx = new Context()
  const sections = new Map()
  const contexts = new Map()
  ctx.provide('systemPrompt', {
    tools() {},
    section(s) { sections.set(s.name, s.text); return () => sections.delete(s.name) },
    context(c) {
      assert.ok(Number.isFinite(c.order), 'context order must be finite')
      contexts.set(c.name, c)
      return () => { if (contexts.get(c.name) === c) contexts.delete(c.name) }
    },
    getSectionOrder() { return 1 },
    getContextOrder(name) { return name === 'SUBAGENT_DELEGATION' ? 300 : 0 },
  })
  if (dynamic) {
    ctx.provide('schedule', { deliveryLimits() { return {} } })
    ctx.provide('pluginMarket', {})
  }
  for (const id of ['workflowEngine', 'pluginManager', 'sandboxPolicy', 'cordisInspect']) ctx.provide(id, {})
  const service = ctx.plugin(ToolsService)
  await new Promise(setImmediate)
  const parent = {}
  const preset = createScope(ctx, parent)
  const agent = { id: 'first', status: 'idle', session: {} }
  const scope = createScope(ctx, agent, { parent })
  agent.ctx = scope.ctx
  let root = new NativeToolRegistry()
  if (ptc === 'stock') {
    ctx.provide('ptcRuntime', { language: 'typescript' })
    preset.ctx.plugin(await import('@deepseek-ai/dsh-tool-registry-ptc'), {})
  } else if (ptc) {
    preset.ctx.inject(['tools'], child => { root = new PtcToolRegistry(child, { name: 'run_code' }) })
    await new Promise(setImmediate)
  }
  const tools = preset.ctx.get('tools')
  if (ptc !== 'stock') tools.setRoot(root)
  const plugins = {}
  for (const id of ['tool-schedule', 'tool-cordis', 'plugin-manager/tools', 'plugin-market/tools', 'tool-workflow']) {
    plugins[id] = preset.ctx.plugin(await import(`@deepseek-ai/dsh-${id}`), {})
  }
  await new Promise(setImmediate)
  const entry = { tools: {}, guidance: ['delegateClearly', 'groupIndependent', 'groupPtc'] }
  const settings = { boundPresets: ['demo'], agentLang: 'en', guidanceAndTools: { enabled: true, presets: { demo: entry } } }
  const engine = createGuidanceEngine({ ctx, settingsState: { get: () => settings }, presetOf: a => a.preset ?? 'demo' })
  engine.attach()
  engine.refreshAgent(agent)
  t.after(async () => { engine.dispose(); await scope.dispose(); await preset.dispose(); await service.dispose() })
  const capture = () => ToolStep.capture(tools, agent)
  const entries = () => ptc === true ? root.bindings(agent, capture()) : tools.getAll(agent)
  return { ctx, tools, agent, capture, entries, plugins, engine, settings, entry, sections, contexts, preset, parent, createScope }
}

for (const ptc of [false, true]) test(`real ${ptc ? 'PTC' : 'Native'} registry: restrict only the preset generation's official contributions`, async t => {
  const { tools, entries, capture, agent, engine, entry, sections, plugins } = await fixture(t, ptc)
  const names = () => entries().map(d => d.name).sort()
  const before = names()
  assert.deepEqual(before, ['cordis_inspect', 'plugin_manager', 'plugin_market', 'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view', 'workflow'])
  const initial = capture()
  const render = step => sections.get('dsh-async-tools:guidance')({ toolStep: step })
  assert.ok(render(initial).includes(guidanceSentence('en', ptc ? 'groupPtc' : 'groupIndependent')))
  if (!ptc) assert.ok(render(initial).includes(guidanceSentence('en', 'delegateClearly')))
  agent.status = 'running'
  entry.tools = { schedule: 'queries', workflow: true, pluginManager: true, pluginMarket: true, cordisInspect: true }
  engine.refreshAgent(agent)
  assert.deepEqual(names(), before)
  engine.applyPendingForSession(agent.session, { type: 'step/end' })
  assert.deepEqual(names(), ['schedule_list', 'schedule_view'])
  assert.ok(!render(capture()).includes(guidanceSentence('en', 'delegateClearly')))
  if (ptc) assert.deepEqual(tools.getAll(agent).map(d => d.name), ['run_code'])
  agent.status = 'idle'
  entry.tools = {}
  engine.refreshAgent(agent)
  assert.deepEqual(names(), before)
  const workflow = entries().find(d => d.name === 'workflow')
  entry.tools.workflow = true
  engine.refreshAgent(agent)
  await plugins['tool-workflow'].dispose()
  tools.register({ ...workflow, execute: async () => 'replacement' })
  assert.ok(names().includes('workflow'))
  assert.equal((await engine.toolStatus()).demo.operations.workflow.disable, 'unknown')
})

test('turn/start applies recovered settings before capture; attempts in that step retain the selection', async t => {
  const { ctx, agent, engine, entry, entries, capture, sections } = await fixture(t)
  agent.status = 'running'
  entry.tools.workflow = true
  entry.guidance = ['groupIndependent']
  engine.refreshAll()
  const hasWorkflow = () => entries().some(tool => tool.name === 'workflow')
  assert.equal(hasWorkflow(), true)
  ctx.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 2 } })
  const step = capture()
  assert.equal(hasWorkflow(), false)
  const render = () => sections.get('dsh-async-tools:guidance')({ toolStep: step })
  assert.ok(render().includes(guidanceSentence('en', 'groupIndependent')))
  entry.tools.workflow = false
  entry.guidance = []
  engine.refreshAll()
  for (let attempt = 1; attempt <= 2; attempt++) {
    ctx.emit('session/event', agent.session, { type: 'assistant/attempt', data: { turn: 2, step: 1, attempt } })
    assert.equal(hasWorkflow(), false)
    assert.ok(render().includes(guidanceSentence('en', 'groupIndependent')))
  }
  ctx.emit('session/event', agent.session, { type: 'step/end' })
  assert.equal(hasWorkflow(), true)
  assert.equal(sections.get('dsh-async-tools:guidance')({ toolStep: capture() }), '')
})

function inventory({ ctx, plugins, parent, engine }) {
  const rows = Object.keys(plugins).map(id => ({ moduleName: `@deepseek-ai/dsh-${id}`, enabled: true }))
  ctx.provide('agentPresets', {
    compositionInventory: async () => [{ id: 'demo', rows }],
    acquireScope: async () => ({ key: parent, async [Symbol.asyncDispose]() {} }),
  })
  return async () => (await engine.toolStatus()).demo
}

test('inventory follows injected services and inherited restrictions, not the current Agent denies', async t => {
  const f = await fixture(t, false, false)
  const status = inventory(f)
  const { ctx, tools, engine, entry, entries } = f
  assert.deepEqual(await status(), { schedule: 'missing', pluginMarket: 'missing', workflow: 'provided',
    pluginManager: 'provided', cordisInspect: 'provided', asyncWorkflow: 'missing' })
  const market = ctx.provide('pluginMarket', {})
  ctx.provide('schedule', { deliveryLimits() { return {} } })
  await new Promise(setImmediate)
  assert.equal((await status()).pluginMarket, 'provided')
  assert.equal((await status()).schedule, 'provided')
  const restore = tools.restrict({ deny: ['schedule_view'] })
  assert.equal((await status()).schedule, 'partial')
  entry.tools.schedule = 'all'
  engine.refreshAll()
  assert.ok(!entries().some(d => d.name.startsWith('schedule_')))
  assert.equal((await status()).schedule, 'partial')
  restore()
  assert.equal((await status()).schedule, 'provided')
  await market()
  await new Promise(setImmediate)
  assert.equal((await status()).pluginMarket, 'missing')
})

test('stock PTC offers first-use controls without replacing its root or changing captured bindings', async t => {
  const f = await fixture(t, 'stock')
  const { tools, agent, sections, capture, entry, engine } = f
  const status = inventory(f)
  const sdk = (toolStep = capture()) => sections.get('tools:sdk')({ toolStep })
    .split('\n').filter(line => /^  \w+: /.test(line)).join('\n')
  const root = tools.get('run_code', agent)
  const step = capture()
  const before = sdk(step)
  assert.match(before, /schedule_create/)
  assert.match(before, /plugin_manager/)
  const initial = await status()
  assert.equal(initial.schedule, 'provided')
  assert.equal(initial.pluginManager, 'provided')
  assert.equal(tools.get('run_code', agent), root)
  entry.tools = { schedule: 'queries', pluginManager: true }
  engine.refreshAll()
  assert.doesNotMatch(sdk(), /schedule_create|schedule_edit|plugin_manager/)
  assert.match(sdk(), /schedule_list/)
  assert.match(sdk(), /schedule_view/)
  assert.equal((await status()).schedule, 'provided')
  assert.equal(sdk(step), before)
  entry.tools = {}
  engine.refreshAll()
  assert.equal(sdk(), before)
  const restore = tools.restrict({ deny: ['schedule_view'] })
  assert.equal((await status()).schedule, 'partial')
  restore()
  assert.equal(sdk(), before)
})

test('opaque program bindings cannot establish query availability', async t => {
  const status = inventory(await fixture(t, true))
  assert.equal((await status()).schedule, 'unknown')
})

test('operation reports isolate presets, aggregate failures and clear after recovery', async t => {
  const { engine, entry, agent, ctx, createScope, parent } = await fixture(t)
  const peer = { id: 'second', status: 'idle' }
  const scope = createScope(ctx, peer, { parent })
  peer.ctx = scope.ctx
  t.after(() => scope.dispose())
  let fail = true
  let releaseFailure = false
  let unreadable = true
  const service = scope.ctx.get('tools')
  const delegated = {
    getAll(a) {
      if (unreadable) throw Error('unavailable')
      return service.getAll(a)
    },
    restrict(filter) {
      if (fail) throw Error('failed')
      const dispose = service.restrict(filter)
      return () => {
        if (releaseFailure) throw Error('failed')
        return dispose()
      }
    },
  }
  const original = peer.ctx
  peer.ctx = new Proxy(original, { get(target, key) {
    if (key === 'get') return name => name === 'tools' ? delegated : target.get(name)
    return Reflect.get(target, key)
  } })
  const issue = async () => {
    const operation = (await engine.toolStatus()).demo?.operations?.workflow
    if (!operation) return undefined
    const { entries, ...summary } = operation
    assert.deepEqual(entries, { workflow: summary })
    return summary
  }
  entry.tools.workflow = true
  engine.refreshAgent(agent)
  engine.refreshAgent(peer)
  assert.deepEqual(await issue(), { disable: 'failed' })
  fail = false
  engine.refreshAgent(peer)
  assert.deepEqual(await issue(), { disable: 'unknown' })
  unreadable = false
  engine.refreshAgent(peer)
  assert.equal(await issue(), undefined)
  releaseFailure = true
  entry.tools.workflow = false
  engine.refreshAll()
  assert.deepEqual(await issue(), { release: 'failed' })
  releaseFailure = false
  engine.refreshAll()
  assert.equal(await issue(), undefined)
})

test('question timing guidance distinguishes the enclosing program from native questions', async t => {
  const { sections, settings, engine, agent } = await fixture(t)
  agent.session.header = { origin: 'user' }
  Object.assign(settings, { askTimeoutMs: 61111, askAutoExtendMs: 22222, askExtendMs: 33333 })
  const render = name => {
    const tool = { name }
    engine.refreshAgent(agent)
    return sections.get('dsh-async-tools:discipline')({ toolStep: { agent, declarations: [tool], declares: d => d === tool } })
  }
  assert.doesNotMatch(render('run_code'), /61111/)
  settings.askTakeover = true
  for (const language of ['en', 'zh']) {
    settings.agentLang = language
    const program = render('run_code')
    assert.match(program, /61111.*22222.*33333.*timeoutMs.*inspect\(await tools\.ask_user_question/)
    const advice = language === 'zh'
      ? '如果程序要根据答案立即执行不同操作，请给这些选项起不同的名称。仅凭名称无法区分时，不要猜测用户选了哪一项，也不要把答案当作执行相应操作的许可。'
      : 'If the program needs to act on the answer immediately, give options that lead to different actions distinct labels. If the labels don’t identify the choice, don’t guess or treat the answer as permission to act.'
    assert.equal(program.split(advice).length, 2)
    assert.ok(!render('ask_user_question').includes(advice))
    assert.match(render('ask_user_question'), /-1/)
    assert.doesNotMatch(render('ask_user_question'), /61111/)
    assert.doesNotMatch(render('read'), /61111/)
  }
  agent.session.header.origin = 'subagent'
  assert.doesNotMatch(render('run_code'), /61111/)
})

test('step declarations gate instructions; both languages preserve role and waiting rules without optional tools', async t => {
  const { sections, settings, engine, capture, agent } = await fixture(t)
  const render = step => sections.get('dsh-async-tools:discipline')({ toolStep: step })
  for (const lang of ['en', 'zh']) {
    settings.agentLang = lang
    engine.refreshAgent(agent)
    const step = capture()
    const text = render(step)
    assert.doesNotMatch(text, /async_wait|async_agent/)
    for (const token of lang === 'zh' ? ['角色', '人称代词', '结束回合', '到期', '任务书'] : ['role', 'pronouns', 'end the turn', 'timeout', 'brief']) assert.ok(text.includes(token))
    const wait = { name: 'async_wait' }
    assert.match(render({ agent, declarations: [wait], declares: d => d === wait }), /async_wait/)
    assert.doesNotMatch(render({ agent, declarations: [wait], declares: () => false }), /async_wait/)
  }
})

test('tool supply snapshots become untrusted across a real provider removal during a read', async t => {
  const f = await fixture(t)
  inventory(f)
  const stable = await f.engine.toolSupply()
  assert.equal(stable.stable, true)
  assert.equal(stable.status.demo.workflow, 'provided')
  assert.equal(stable.status.demo.pluginMarket, 'provided')

  const presets = f.ctx.get('agentPresets')
  const original = presets.compositionInventory
  let entered, release
  const waiting = new Promise(resolve => { entered = resolve })
  presets.compositionInventory = async () => {
    entered()
    await new Promise(resolve => { release = resolve })
    return original()
  }
  const before = f.engine.toolSupplyVersion()
  const pending = f.engine.toolSupply()
  const second = f.engine.toolSupply()
  await waiting
  await f.plugins['plugin-market/tools'].dispose()
  const removed = f.engine.toolSupplyVersion()
  assert.ok(removed > before)
  release()
  for (const snapshot of await Promise.all([pending, second])) {
    assert.equal(snapshot.stable, false)
    assert.ok(snapshot.epoch >= removed)
  }

  presets.compositionInventory = original
  const fresh = await f.engine.toolSupply()
  assert.equal(fresh.stable, true)
  assert.equal(fresh.status.demo.pluginMarket, 'missing')
  assert.ok(fresh.epoch >= removed)
})

test('stock PTC snapshots stay stable while reading inherited registrations', async t => {
  const f = await fixture(t, 'stock')
  inventory(f)
  const first = await f.engine.toolSupply()
  const second = await f.engine.toolSupply()
  assert.equal(first.stable, true)
  assert.equal(second.stable, true)
  assert.equal(first.epoch, second.epoch)
  assert.equal(f.engine.toolSupplyVersion(), first.epoch)
  assert.equal(second.status.demo.schedule, 'provided')
  assert.equal(second.status.demo.workflow, 'provided')
})

// --- WORKFLOW-AGENT-RETURN-030: one-shot workflow children ---

async function makeWorkflowChild(f, label, runName = 'demo', parentId = 'root', ordinary = false) {
  const { getSharedBag } = await import('../lib/shared.js')
  const { startWorkflow, outsideWorkflow } = await import('../lib/workflow-identity.js')
  const { ctx, agent } = f
  if (!f.owner) {
    f.owner = { id: 'root' }
    ctx.provide('agents', { get: id => id === 'root' ? f.owner : id === agent.id ? agent : undefined })
  }
  agent.session = { id: agent.id, header: { origin: 'subagent', parentSession: parentId } }
  ctx.emit('session/event', agent.session, { type: 'subagent/descriptor', data: { label } })
  const publish = () => ctx.emit('subagent/start', { id: agent.id, local: true, parentSessionId: 'root', runId: 'residency' })
  const binding = startWorkflow(getSharedBag(ctx), { start() {
    queueMicrotask(() => ordinary ? outsideWorkflow(publish) : publish())
    return { id: 'run-1' }
  } }, { parent: f.owner, meta: { name: runName } }, {})
  await Promise.resolve()
  return binding
}

function bindNames(f, namesOf) {
  if (!f.names) {
    f.names = { fn: namesOf }
    f.ctx.provide('subagents', { namesOf: agent => f.names.fn(agent) })
  } else {
    f.names.fn = namesOf
  }
  return f
}

const WORKFLOW_SENTENCES = {
  en: ['write the complete result as your final reply', 'Do not message other agents with send_message', 'call structured_output', 'cannot replace that submission'],
}

test('workflow child: send_message and interrupt_agent are denied, list_agents stays, identity is shadowed', async t => {
  const f = await fixture(t)
  const { contexts, agent, sections, engine } = f
  bindNames(f, agent => ({ self: 'lead › demo › demo child 1', parent: 'lead › demo' }))
  assert.equal(f.engine.snapshotFor(agent).workflowChild, false)
  // No descriptor event yet: ordinary agent.
  assert.equal(contexts.has('subagent:identity'), false)
  await makeWorkflowChild(f, 'demo child 1')
  const snap = engine.snapshotFor(agent)
  assert.equal(snap.workflowChild, true)
  assert.ok(snap.denyNames.includes('send_message'))
  assert.ok(snap.denyNames.includes('interrupt_agent'))
  assert.ok(!snap.denyNames.includes('list_agents'))
  const shadow = contexts.get('subagent:identity')
  assert.ok(shadow, 'subagent:identity shadow registered in the Agent scope')
  assert.equal(shadow.order, 300)
  assert.equal(shadow.required, true)
  assert.equal(shadow.interpolate, false)
  const text = shadow.text({ agent })
  for (const token of ['lead › demo', 'lead › demo › demo child 1', 'lead', ...WORKFLOW_SENTENCES.en]) {
    assert.ok(text.includes(token), `identity text includes ${token}`)
  }
  assert.ok(!text.includes('send_message({ agent'), 'host send_message guidance is replaced')
  // Workflow discipline replaces delegation/wait sentences, keeps question/pronoun and silent-failure sentences.
  f.settings.silentFailureGuard = true
  engine.refreshAgent(agent)
  const step = f.capture()
  const declared = [{ name: 'async_agent' }, { name: 'async_wait' }]
  const discipline = sections.get('dsh-async-tools:discipline')({ toolStep: { ...step, declarations: declared, declares: d => declared.includes(d) } })
  assert.ok(discipline.includes('One-shot task'))
  assert.ok(!discipline.includes('async_agent'))
  assert.ok(!discipline.includes('async_wait'))
  assert.ok(discipline.includes('pronouns'))
  assert.ok(!discipline.includes('timeout'))
  assert.ok(discipline.includes('Command discipline'))
  assert.ok(!discipline.includes('Delegate in the background'))
  assert.ok(!discipline.includes('Before each bounded wait'))
})

test('workflow child: namesOf UNAUTHORIZED falls back to an id-only identity text; other errors propagate', async t => {
  const f = await fixture(t)
  const { agent } = f
  await makeWorkflowChild(f, 'demo child 1')
  const shadow = () => f.contexts.get('subagent:identity')
  const unauth = Object.assign(new Error('requires the exact live caller'), { name: 'SubagentError', code: 'UNAUTHORIZED' })
  bindNames(f, () => { throw unauth })
  const fallback = shadow().text({ agent })
  assert.ok(fallback.includes(agent.id))
  for (const token of WORKFLOW_SENTENCES.en) assert.ok(fallback.includes(token))
  bindNames(f, () => { throw new Error('unavailable') })
  assert.throws(() => shadow().text({ agent }), /unavailable/)
})

test('same label and parent never identify ordinary delegation; workflow labels need no pattern', async t => {
  const f = await fixture(t, false, false)
  const { engine, agent } = f
  await makeWorkflowChild(f, 'demo child 1', 'demo', 'root', true)
  assert.equal(engine.snapshotFor(agent).workflowChild, false)
  assert.equal(f.contexts.has('subagent:identity'), false)
  assert.ok(!engine.snapshotFor(agent).denyNames.includes('send_message'))
  await makeWorkflowChild(f, 'demo child 1', 'demo', 'someone-else')
  assert.equal(engine.snapshotFor(agent).workflowChild, false)
  await makeWorkflowChild(f, 'no pattern')
  assert.equal(engine.snapshotFor(agent).workflowChild, true)
  assert.ok(f.contexts.has('subagent:identity'))
  f.ctx.emit('subagent/end', { id: agent.id, runId: 'old' })
  assert.equal(engine.snapshotFor(agent).workflowChild, true)
  f.ctx.emit('subagent/end', { id: agent.id, runId: 'residency' })
  assert.equal(engine.snapshotFor(agent).workflowChild, false)
  assert.equal(f.contexts.has('subagent:identity'), false)
})

test('async_agent subagent counter-example keeps send_message and host identity; root stays unrestricted', async t => {
  const f = await fixture(t)
  const { engine, agent, contexts } = f
  agent.session = { id: agent.id, header: { origin: 'subagent', parentSession: 'root' } }
  // async_agent descriptor label has no workflow run behind it.
  f.ctx.emit('session/event', agent.session, { type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'helper' } })
  engine.refreshAgent(agent)
  assert.equal(engine.snapshotFor(agent).workflowChild, false)
  assert.ok(!engine.snapshotFor(agent).denyNames.includes('send_message'))
  assert.equal(contexts.has('subagent:identity'), false)
  const step = f.capture()
  const asyncAgent = { name: 'async_agent' }
  const discipline = f.sections.get('dsh-async-tools:discipline')({ toolStep: { ...step, declarations: [asyncAgent], declares: d => d === asyncAgent } })
  assert.ok(discipline.includes('Use `async_agent` for background delegation.'))
  assert.ok(!discipline.includes('One-shot task'))
  // Root agent
  agent.session = { id: agent.id, header: { origin: 'user' } }
  engine.refreshAgent(agent)
  assert.equal(engine.snapshotFor(agent).workflowChild, false)
  assert.ok(!engine.snapshotFor(agent).denyNames.includes('send_message'))
})

test('workflow child: identity shadow is released on dispose and when the predicate no longer holds', async t => {
  const f = await fixture(t)
  const { engine, agent, contexts } = f
  bindNames(f, () => ({ self: 'lead › demo › demo child 1', parent: 'lead › demo' }))
  const binding = await makeWorkflowChild(f, 'demo child 1')
  assert.ok(contexts.has('subagent:identity'))
  binding.unregister()
  assert.equal(contexts.has('subagent:identity'), false)
  // Re-register, then dispose the Agent.
  await makeWorkflowChild(f, 'demo child 1')
  assert.ok(contexts.has('subagent:identity'))
  f.ctx.emit('agent/disposed', { agent })
  assert.equal(contexts.has('subagent:identity'), false)
})
