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
  // The Token optimization group: top mode plus each preset's own mode and
  // short-sentence selection (design 2.1).
  const entry = { mode: 'custom', guidance: [] }
  const settings = { boundPresets: ['demo'], agentLang: 'en', guidanceAndTools: { mode: 'perPreset', presets: { demo: entry } } }
  const engine = createGuidanceEngine({ ctx, settingsState: { get: () => settings }, presetOf: () => 'demo' })
  engine.attach(); engine.refreshAgent(agent)
  t.after(async () => { engine.dispose(); await scope.dispose(); await preset.dispose(); await service.dispose() })
  const capture = () => ToolStep.capture(tools, agent)
  const render = toolStep => sections.get(GUIDANCE_SECTION)({ agent, toolStep })
  const bindings = step => ptc ? root.bindings(agent, step) : step?.declarations ?? tools.getAll(agent)
  const has = (name, step) => bindings(step).some(tool => tool.name === name)
  const event = (type, step = 1) => ctx.emit('session/event', agent.session, { type, data: { turn: 1, step } })
  const save = guidance => {
    entry.guidance = guidance
    engine.refreshAll()
  }
  return { agent, capture, render, event, save, has, engine, workflow, register, mount, bindings }
}

for (const ptc of [false, true]) {
  test(`${ptc ? 'PTC' : 'Native'}: capture, retry and between-step changes preserve guidance and the adopted deny`, async t => {
    const { agent, capture, render, event, save, has, engine } = await fixture(t, ptc)
    // Adoption hides the two entry points even before the first step.
    assert.equal(has('job_output'), false)
    assert.equal(has('wait_agent'), false)
    agent.status = 'running'
    event('turn/start')
    // No step has captured yet: the confirmed selection applies immediately.
    save(['delegateClearly'])
    assert.deepEqual(engine.getApplied(agent).guidanceIds, ['delegateClearly'])
    const step = capture()
    const text = render(step)
    assert.ok(text.includes(guidanceSentence('en', 'delegateClearly')))
    // From capture to step end the snapshot stays; retries keep it.
    save(['targetedEdits', 'inspectFiles', 'replyLanguage'])
    event('step/start'); event('assistant/attempt')
    assert.equal(render(step), text)
    event('step/end')
    const next = render(capture())
    for (const id of ['targetedEdits', 'inspectFiles', 'replyLanguage']) assert.ok(next.includes(guidanceSentence('en', id)), id)
    assert.ok(!next.includes(guidanceSentence('en', 'delegateClearly')))
    // The adopted group is independent of the guidance selection.
    assert.equal(has('job_output'), false)
    assert.equal(has('wait_agent'), false)
    event('turn/end')
  })

  test(`${ptc ? 'PTC' : 'Native'}: a replacement is neither restricted nor a delivery provider`, async t => {
    const { save, workflow, has, engine, agent, register, mount } = await fixture(t, ptc)
    save([])
    // Without the package's own async_workflow definition the Agent no longer
    // adopts the combination, so nothing is hidden and nothing is restored.
    await workflow.dispose()
    await new Promise(setImmediate)
    assert.equal(engine.getApplied(agent).adopted, false)
    assert.equal(has('job_output'), true)
    register('async_workflow')
    assert.equal(has('async_workflow'), true)
    assert.equal(engine.getApplied(agent).adopted, false)
    assert.equal(has('job_output'), true)
    // The package's own delivery entry (async_run) completes the combination.
    await mount('async_run')
    await new Promise(setImmediate)
    assert.equal(engine.getApplied(agent).adopted, true)
    assert.equal(has('job_output'), false)
  })
}
