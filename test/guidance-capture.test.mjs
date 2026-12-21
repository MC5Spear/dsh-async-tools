import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'
import { guidanceSentence } from '../lib/text.js'

const test = await hostTestFor('../lib/index.js')

async function fixture(t, ptc) {
  const { Context } = await import('@deepseek-ai/cordis')
  const { ToolsService } = await import('@deepseek-ai/dsh-tools')
  const { NativeToolRegistry, ToolStep } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
  const { createScope } = await import('@deepseek-ai/dsh-scope')
  const { createGuidanceEngine, GUIDANCE_SECTION } = await import('../lib/guidance.js')
  const { apply } = await import('../lib/index.js')
  const ctx = new Context(), sections = new Map()
  ctx.provide('systemPrompt', { tools() {}, getSectionOrder: () => 1,
    section(s) { sections.set(s.name, s.text); return () => sections.delete(s.name) } })
  const service = await ctx.plugin(ToolsService)
  const parent = {}, preset = createScope(ctx, parent)
  const agent = { id: 'a', status: 'idle', session: {} }
  const scope = createScope(ctx, agent, { parent })
  agent.ctx = scope.ctx
  const tools = preset.ctx.get('tools')
  let root = new NativeToolRegistry()
  if (ptc) {
    preset.ctx.inject(['tools'], child => { root = new PtcToolRegistry(child, { name: 'program' }) })
    await new Promise(setImmediate)
  }
  tools.setRoot(root)
  const register = name => tools.register({ name, description: name, parameters: { type: 'object', properties: {} }, output: { schema: { type: 'string' }, render: () => [] }, execute: async () => name })
  for (const name of ['job_output', 'wait_agent', 'glob', 'grep', 'read', 'edit']) register(name)
  const mount = toolName => preset.ctx.plugin(child => apply(child, { toolName }))
  await mount('async_wait')
  const workflow = await mount('async_workflow')
  const entry = { tools: {}, guidance: [] }
  const settings = { boundPresets: ['demo'], agentLang: 'en', guidanceAndTools: { enabled: true, presets: { demo: entry } } }
  const engine = createGuidanceEngine({ ctx, settingsState: { get: () => settings }, presetOf: () => 'demo' })
  engine.attach(); engine.refreshAgent(agent)
  t.after(async () => { engine.dispose(); await scope.dispose(); await preset.dispose(); await service.dispose() })
  const capture = () => ToolStep.capture(tools, agent)
  const render = toolStep => sections.get(GUIDANCE_SECTION)({ agent, toolStep })
  const bindings = step => ptc ? root.bindings(agent, step) : step?.declarations ?? tools.getAll(agent)
  const has = (name, step) => bindings(step).some(tool => tool.name === name)
  const event = (type, step = 1) => ctx.emit('session/event', agent.session, { type, data: { turn: 1, step } })
  const save = (closed, guidance = []) => {
    entry.tools.asyncWorkflow = closed
    entry.guidance = guidance
    engine.refreshAll()
  }
  return { agent, capture, render, event, save, has, engine, workflow, register, mount, bindings }
}

for (const ptc of [false, true]) {
  test(`${ptc ? 'PTC' : 'Native'}: capture, retry and between-step changes preserve the original delivery combination`, async t => {
    const { agent, capture, render, event, save, has, engine, bindings } = await fixture(t, ptc)
    assert.equal(has('job_output'), false)
    agent.status = 'running'
    event('turn/start')
    save(true)
    assert.equal(has('async_workflow'), false)
    assert.equal(engine.getApplied(agent).adopted, true)
    const initial = capture()
    assert.equal(render(initial), '')
    save(false, ['delegateClearly'])
    assert.equal(has('async_workflow'), false)
    event('step/start'); event('assistant/attempt')
    assert.equal(render(initial), '')
    event('step/end')
    assert.equal(has('async_workflow'), true)
    save(true); save(false, ['delegateClearly', 'targetedEdits', 'inspectFiles'])
    const next = capture()
    const text = render(next)
    for (const id of ['delegateClearly', 'targetedEdits', 'inspectFiles']) assert.ok(text.includes(guidanceSentence('en', id)), id)
    event('step/start', 2); save(true); event('assistant/attempt', 2)
    assert.equal(render(next), text)
    const current = bindings().find(d => d.name === 'async_workflow')
    assert.ok(current)
    assert.ok(bindings(next).includes(current))
    event('step/end', 2)
    assert.equal(has('async_workflow'), false)
    assert.equal(has('job_output'), false)
    save(false)
    assert.equal(has('async_workflow'), true)
    event('turn/end')
  })

  test(`${ptc ? 'PTC' : 'Native'}: a replacement is neither restricted nor a delivery provider`, async t => {
    const { save, workflow, has, engine, agent, register, mount } = await fixture(t, ptc)
    save(true)
    await workflow.dispose()
    register('async_workflow')
    save(true)
    assert.equal(has('async_workflow'), true)
    assert.equal(has('job_output'), true)
    assert.equal(engine.getApplied(agent).adopted, false)
    await mount('async_run')
    assert.equal(engine.getApplied(agent).adopted, true)
    assert.equal(has('job_output'), false)
  })
}
