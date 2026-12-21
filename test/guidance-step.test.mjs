import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'
import { guidanceSentence, TOKEN_GUIDANCE_IDS } from '../lib/text.js'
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
  const entry = { mode: 'custom', guidance: ['delegateClearly', 'groupIndependent', 'groupPtc'] }
  const settings = { boundPresets: ['demo'], agentLang: 'en', guidanceAndTools: { mode: 'perPreset', presets: { demo: entry } } }
  const engine = createGuidanceEngine({ ctx, settingsState: { get: () => settings }, presetOf: a => a.preset ?? 'demo' })
  engine.attach()
  engine.refreshAgent(agent)
  t.after(async () => { engine.dispose(); await scope.dispose(); await preset.dispose(); await service.dispose() })
  const capture = () => ToolStep.capture(tools, agent)
  const entries = () => ptc === true ? root.bindings(agent, capture()) : tools.getAll(agent)
  const render = step => sections.get('dsh-async-tools:guidance')({ toolStep: step ?? capture() })
  return { ctx, tools, agent, capture, entries, render, plugins, engine, settings, entry, sections, contexts, preset, parent, createScope }
}

const definition = name => ({ name, description: name, parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object', properties: {} }, render: () => [] }, execute: async () => ({}) })

for (const ptc of [false, true]) test(`real ${ptc ? 'PTC' : 'Native'} registry: three modes select the guidance; legacy enabled/tools records add no deny`, async t => {
  const f = await fixture(t, ptc)
  const { tools, entries, agent, engine, entry, settings, render } = f
  const names = () => entries().map(d => d.name).sort()
  const before = names()
  assert.deepEqual(before, ['cordis_inspect', 'plugin_manager', 'plugin_market', 'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view', 'workflow'])
  const all = [...TOKEN_GUIDANCE_IDS]
  const sentence = id => guidanceSentence('en', id)
  // perPreset + custom: only the selected entries, each gated by this step's tools.
  assert.equal(engine.getApplied(agent).mode, 'perPreset')
  assert.deepEqual(engine.getApplied(agent).guidanceIds, ['groupIndependent', 'groupPtc', 'delegateClearly'])
  assert.ok(render().includes(sentence(ptc ? 'groupPtc' : 'groupIndependent')))
  if (!ptc) assert.ok(render().includes(sentence('delegateClearly')))
  // all: every entry for every checked preset, regardless of the record.
  // The text still keeps only the entries this step's tools can carry.
  settings.guidanceAndTools.mode = 'all'
  engine.refreshAgent(agent)
  assert.deepEqual(engine.getApplied(agent).guidanceIds, all)
  const full = render()
  assert.ok(full.includes(sentence(ptc ? 'groupPtc' : 'groupIndependent')) && full.includes(sentence('replyLanguage')))
  assert.ok(!full.includes(sentence('inspectFiles')), 'no glob/grep/read in this step, so that entry is withheld')
  // off: nothing, and the record's selection is kept for later.
  settings.guidanceAndTools.mode = 'off'
  engine.refreshAgent(agent)
  assert.deepEqual(engine.getApplied(agent).guidanceIds, [])
  assert.equal(render(), '')
  // perPreset again, now by the preset's own mode.
  settings.guidanceAndTools.mode = 'perPreset'
  for (const [mode, expected] of [['off', []], ['all', all], ['custom', ['groupIndependent', 'groupPtc', 'delegateClearly']]]) {
    entry.mode = mode
    engine.refreshAgent(agent)
    assert.deepEqual(engine.getApplied(agent).guidanceIds, expected, mode)
  }
  // An unchecked preset never gets optional guidance, whatever the modes say.
  settings.boundPresets = []
  entry.mode = 'all'
  settings.guidanceAndTools.mode = 'all'
  engine.refreshAgent(agent)
  assert.deepEqual(engine.getApplied(agent).guidanceIds, [])
  settings.boundPresets = ['demo']
  // Legacy files: `enabled: true` reads as perPreset; a `tools` object is not a
  // field, so it neither validates nor restricts anything.
  const { guidanceLayers } = await import('../lib/config.js')
  settings.guidanceAndTools = guidanceLayers([['profile', { enabled: true, presets: { demo: { mode: 'all',
    guidance: ['groupIndependent'], tools: { schedule: 'all', workflow: true, pluginManager: true, pluginMarket: true, cordisInspect: true } } } }]]).value
  engine.refreshAgent(agent)
  assert.equal(engine.getApplied(agent).mode, 'perPreset')
  assert.deepEqual(engine.getApplied(agent).guidanceIds, all)
  assert.deepEqual(engine.getApplied(agent).denyNames, [])
  assert.deepEqual(names(), before)
  agent.status = 'running'
  engine.applyPendingForSession(agent.session, { type: 'step/end' })
  assert.deepEqual(names(), before)
  agent.status = 'idle'
  // A preset outside the record list has no selection even when the top mode is on.
  settings.guidanceAndTools = { mode: 'perPreset', presets: {} }
  engine.refreshAgent(agent)
  assert.deepEqual(engine.getApplied(agent).guidanceIds, [])
})

test('legacy arrays: [] owns every bit and masks a lower true; a sparse object only its own keys', async t => {
  const { guidanceLayers, GUIDANCE_IDS } = await import('../lib/config.js')
  const masked = guidanceLayers([['home', { presets: { demo: { guidance: [] } } }],
    ['profile', { mode: 'perPreset', presets: { demo: { guidance: ['groupIndependent', 'stayInScope'] } } }]])
  assert.equal(masked.value.mode, 'perPreset')
  assert.deepEqual(masked.value.presets.demo, { mode: 'off', guidance: [] })
  const sparse = guidanceLayers([['home', { presets: { demo: { guidance: { stayInScope: false } } } }],
    ['profile', { presets: { demo: { guidance: ['groupIndependent', 'stayInScope'] } } }]])
  assert.deepEqual(sparse.value.presets.demo, { mode: 'custom', guidance: ['groupIndependent'] })
  // A top `mode` beats a legacy `enabled` on the same layer; a non-boolean one is absent.
  assert.equal(guidanceLayers([['home', { mode: 'all', enabled: false }]]).value.mode, 'all')
  assert.equal(guidanceLayers([['home', { enabled: 'yes' }], ['profile', { mode: 'off' }]]).value.mode, 'off')
  assert.equal(guidanceLayers([['home', { enabled: true }]]).value.mode, 'perPreset')
  assert.equal(guidanceLayers([]).value.mode, 'off')
  assert.deepEqual(guidanceLayers([['home', null]]).issues.map(i => i.path), [['guidanceAndTools']])
  for (const [bad, path, count] of [[{ mode: 'yes' }, ['guidanceAndTools', 'mode'], 0],
    [{ presets: { demo: { mode: 'all', guidance: 'text' } } }, ['guidanceAndTools', 'presets', 'demo', 'guidance'], 1],
    [{ presets: { demo: { mode: 'custom', guidance: { nope: true } } } }, ['guidanceAndTools', 'presets', 'demo', 'guidance', 'nope'], 1]]) {
    const { issues, leaves } = guidanceLayers([['home', bad]])
    assert.deepEqual(issues.map(i => i.path), [path])
    // Invalid raw values stay diagnostics and never become leaves; a valid
    // sibling mode still does (design 2.1, 2.2).
    assert.equal(leaves.size, count)
  }
})

test('turn/start applies the recovered selection before capture; a captured step keeps it until step/end', async t => {
  const { agent, engine, entry, capture, render } = await fixture(t)
  agent.status = 'running'
  // A running Agent whose step has not captured yet applies the latest
  // selection synchronously (design 3.2 rule 1).
  ctx_emit(agent, 'turn/start', { turn: 2 })
  entry.guidance = ['groupIndependent']
  engine.refreshAll()
  assert.deepEqual(engine.getApplied(agent).guidanceIds, ['groupIndependent'])
  const step = capture()
  // The synchronous section entry marks the step captured.
  assert.ok(render(step).includes(guidanceSentence('en', 'groupIndependent')))
  // Later settings changes wait for the step boundary; retries in that step
  // keep the captured selection.
  entry.guidance = ['replyLanguage']
  engine.refreshAll()
  for (let attempt = 1; attempt <= 2; attempt++) {
    ctx_emit(agent, 'assistant/attempt', { turn: 2, step: 1, attempt })
    assert.ok(render(step).includes(guidanceSentence('en', 'groupIndependent')), 'captured step keeps its selection')
    assert.ok(!render(step).includes(guidanceSentence('en', 'replyLanguage')))
  }
  ctx_emit(agent, 'step/end', { turn: 2, step: 1 })
  assert.deepEqual(engine.getApplied(agent).guidanceIds, ['replyLanguage'])
  assert.ok(render(capture()).includes(guidanceSentence('en', 'replyLanguage')))

  function ctx_emit(a, type, data) { agent.ctx.emit('session/event', a.session, { type, data }) }
})

test('restriction set carries only the two groups of 3.2; each is lifted on its own', async t => {
  const f = await fixture(t)
  const { tools, agent, engine, entries, preset, ctx } = f
  const { getSharedBag } = await import('../lib/shared.js')
  const names = () => entries().map(d => d.name)
  const disposers = ['job_output', 'wait_agent', 'list_agents'].map(name => tools.register(definition(name)))
  t.after(() => disposers.forEach(d => d?.()))
  const wait = definition('async_wait'), run = definition('async_run')
  disposers.push(tools.register(wait), tools.register(run))
  const definitions = getSharedBag(ctx).asyncDefinitions ??= new Set()
  assert.ok(names().includes('job_output') && names().includes('wait_agent') && names().includes('list_agents'))
  assert.deepEqual(engine.getApplied(agent).denyNames, [])
  definitions.add(wait)
  definitions.add(run)
  engine.refreshAgent(agent)
  const adopted = engine.getApplied(agent)
  assert.equal(adopted.adopted, true)
  assert.deepEqual(adopted.denyNames, ['job_output', 'wait_agent'])
  assert.deepEqual(adopted.groups, ['adopted'])
  assert.ok(!names().includes('job_output') && !names().includes('wait_agent'))
  assert.ok(names().includes('list_agents'))
  assert.ok(f.sections.has('tool:jobs'), 'adopted Agents get this package\'s job-tracking section')
  // The adopted group goes with its definitions; nothing else is touched.
  definitions.clear()
  engine.refreshAgent(agent)
  assert.deepEqual(engine.getApplied(agent).denyNames, [])
  assert.ok(names().includes('job_output') && names().includes('wait_agent'))
  assert.equal(f.sections.has('tool:jobs'), false)
  assert.ok(names().includes('workflow'))
})

test('delegateClearly needs a real delegation entry: own async_agent/async_workflow, or subagent/workflow registered on the parent chain', async t => {
  const f = await fixture(t)
  const { tools, agent, engine, entry, render, plugins } = f
  entry.guidance = ['delegateClearly']
  engine.refreshAgent(agent)
  const sentence = guidanceSentence('en', 'delegateClearly')
  // The fixture's parent chain registers `workflow` through the host plugin.
  assert.ok(render().includes(sentence), 'workflow on the parent chain offers delegation')
  // Without any entry on the chain the sentence is withheld.
  await plugins['tool-workflow'].dispose()
  await new Promise(setImmediate)
  assert.equal(render().includes(sentence), false, 'no delegation entry, no sentence')
  // A `subagent` name on the parent chain counts even when its definition is
  // not the host's own; the lookup is by name, never by provider identity.
  const dispose = tools.register(definition('subagent'))
  assert.ok(render().includes(sentence), 'subagent on the parent chain offers delegation')
  dispose()
  assert.equal(render().includes(sentence), false)
  // This package's own creation tool counts once its definition is recorded.
  // Its output schema must identify a real creation result, and the parent
  // chain must resolve this exact registration (list-models.js).
  const asyncAgent = { name: 'async_agent', description: 'async agent',
    parameters: { type: 'object', properties: { description: { type: 'string' }, prompt: { type: 'string' } } },
    output: { schema: { type: 'object', properties: { agent_id: { type: 'string' } } }, render: () => [] },
    execute: async () => ({}) }
  const disposeAgent = tools.register(asyncAgent)
  assert.equal(render().includes(sentence), false, 'visible but not yet this package\'s definition')
  const { getSharedBag } = await import('../lib/shared.js')
  getSharedBag(f.ctx).asyncDefinitions ??= new Set()
  getSharedBag(f.ctx).asyncDefinitions.add(asyncAgent)
  engine.refreshAgent(agent)
  assert.ok(render().includes(sentence))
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
