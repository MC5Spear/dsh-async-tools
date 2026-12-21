import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'
const test = await hostTestFor('../lib/index.js')
const route = { provider: 'a', model: 'm' }
const query = 'async_list_subagent_models'

async function setup(t, program = 'custom_program') {
  const { Context } = await import('@deepseek-ai/cordis')
  const { ToolsService } = await import('@deepseek-ai/dsh-tools')
  const { NativeToolRegistry, ToolStep } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
  const { createScope } = await import('@deepseek-ai/dsh-scope')
  const { apply } = await import('../lib/index.js')
  const ctx = new Context()
  const provider = { name: 'spawn', continuable: true, capabilities: { agentOptions: true, depthLimit: true } }
  const requests = [], sections = new Map()
  const result = Promise.withResolvers()
  ctx.provide('subagents', { getProvider: () => provider, resolveMaxDepth: () => 3,
    startActivation(spec) { requests.push(spec); return { childId: 'child', name: 'worker', result: result.promise } } })
  ctx.provide('systemPrompt', { tools() {}, section(s) { sections.set(s.name, s.text) }, context() {}, getSectionOrder: () => 1, getContextOrder: () => 1 })
  ctx.provide('workingDirectory', { ensure: () => process.cwd() })
  ctx.provide('llm', { listProviders: () => [{ id: 'a' }], listModels: () => [{ id: 'm' }], resolveCallConfig: r => r })
  ctx.provide('subagentModelSelection', { allowedRoutes: () => [route] })
  const service = await ctx.plugin(ToolsService)
  const parent = {}, preset = createScope(ctx, parent)
  const agent = { id: 'caller', options: {}, model: { current: () => route }, session: { id: 'caller', header: {}, append() {} } }
  const scope = createScope(ctx, agent, { parent })
  agent.ctx = scope.ctx
  const tools = preset.ctx.get('tools')
  let task, value, failure, root
  const runtime = { language: 'typescript', resolve: spec => ({ ...spec, timeoutMs: null }), async run(spec) {
    try { value = await task(spec.bindings[0].functions) } catch (error) { failure = error }
    return { output: [] }
  } }
  if (program) {
    preset.ctx.inject(['tools'], child => { root = new PtcToolRegistry(child, { name: program, runtime }) })
    await new Promise(setImmediate)
  } else root = new NativeToolRegistry()
  tools.setRoot(program === 'opaque' ? {
    include: source => root.include(source), get: name => root.get(name), getAll: () => root.getAll(),
  } : root)
  t.after(async () => { await scope.dispose(); await preset.dispose(); await service.dispose() })
  const mount = name => preset.ctx.plugin(child => apply(child, { toolName: name }))
  await mount(query)
  const native = async () => preset.ctx.plugin(await import('@deepseek-ai/dsh-tool-subagent'), { provider: 'spawn', modelSelection: true, toolName: 'delegate' })
  const capture = () => ToolStep.capture(tools, agent)
  const run = async (fn, toolStep = capture()) => {
    task = fn; failure = value = undefined
    const args = program ? { description: 'Test', code: 'test()' } : {}
    const batch = await tools.execute({ agent, toolStep, signal: new AbortController().signal,
      calls: [{ id: 'call', name: program || query, arguments: JSON.stringify(args) }] })
    const result = batch.results[0].result
    assert.ok(!result.isError, JSON.stringify(result.content))
    if (failure) throw failure
    return program ? value : result.value
  }
  return { ctx, sections, result, agent, mount, root, run, tools, native, requests, capture }
}

test('renamed PTC: query and launch use actual step bindings, not root declarations', async t => {
  const f = await setup(t)
  const ask = tools => tools[query]({}).then(r => r.value)
  assert.equal((await f.run(ask)).verdict, 'unconfirmed')
  await f.mount('async_agent'); await f.mount('async_wait')
  const agent = f.root.bindings(f.agent).find(d => d.name === 'async_agent')
  assert.match(agent.description, /async_wait/)
  assert.match(agent.description, /async_list_subagent_models/)
  const result = await f.run(ask)
  assert.equal(result.target, 'async_agent')
  assert.equal(result.verdict, 'allowed', result.explanation)
  const receipt = await f.run(tools => tools.async_agent({ ...route, description: 'Test', prompt: 'Work' }))
  assert.match(receipt.text, /async_wait/)
  assert.equal(f.requests.length, 1)
  await assert.rejects(f.run(tools => tools.async_agent({ ...route, model: 'other', description: 'Test', prompt: 'Work' })), /async_list_subagent_models/)
  const silence = f.agent.ctx.get('tools').restrict({ deny: ['async_wait', query] })
  const quiet = await f.run(tools => tools.async_agent({ ...route, description: 'Test', prompt: 'Work' }))
  assert.doesNotMatch(quiet.text, /async_wait/)
  silence()
  const release = f.agent.ctx.get('tools').restrict({ deny: ['async_agent'] })
  assert.equal((await f.run(ask)).verdict, 'unconfirmed')
  release()
  const replace = f.agent.ctx.get('tools').register({ ...agent, execute: async () => ({ text: 'replacement' }) })
  assert.equal((await f.run(ask)).verdict, 'unconfirmed')
  replace()
  assert.equal((await f.run(ask)).verdict, 'allowed')
})

test('opaque program registry does not prove route eligibility or recovery hints', async t => {
  const f = await setup(t, 'opaque')
  await f.mount('async_agent'); await f.mount('async_wait')
  const result = await f.run(tools => tools[query]({ target_tool: 'async_agent' }).then(r => r.value))
  assert.equal(result.verdict, 'unconfirmed')
  assert.equal(result.entries[0].countKind, 'catalog')
  const agent = f.root.bindings(f.agent).find(d => d.name === 'async_agent')
  assert.doesNotMatch(agent.description, /async_wait|async_list_subagent_models/)
})

test('program target must be pinned, current, and reached from the declared parent', async t => {
  const f = await setup(t)
  const before = f.capture()
  const list = f.root.bindings(f.agent, before).find(d => d.name === query)
  await f.mount('async_agent')
  const ask = tools => tools[query]({ target_tool: 'async_agent' }).then(r => r.value)
  assert.equal((await f.run(ask, before)).verdict, 'notAllowed')
  assert.equal((await f.run(ask)).verdict, 'allowed')
  const step = f.capture()
  const unknown = await list.execute({ target_tool: 'async_agent' }, { agent: f.agent, toolStep: step, parent: { token: Symbol() } })
  assert.equal(unknown.verdict, 'unconfirmed')
  const hidden = await f.run(async tools => {
    const restore = f.agent.ctx.get('tools').restrict({ deny: ['async_agent'] })
    try { return await ask(tools) } finally { restore() }
  })
  assert.equal(hidden.verdict, 'notAllowed')
  await f.native()
  assert.equal((await f.run(tools => tools[query]({}).then(r => r.value))).verdict, 'unconfirmed')
  assert.equal((await f.run(ask)).verdict, 'allowed')
  assert.equal((await f.run(tools => tools[query]({ target_tool: 'delegate' }).then(r => r.value))).verdict, 'allowed')
})

for (const program of ['run_code', false]) test(`native alias in ${program || 'direct'} registry requires exact provider`, async t => {
  const f = await setup(t, program)
  await f.native()
  const ask = tools => tools[query]({}).then(r => r.value)
  const result = await f.run(ask)
  assert.equal(result.target, 'delegate', result.explanation)
  assert.equal(result.verdict, 'allowed', result.explanation)
  const { createGuidanceEngine, GUIDANCE_SECTION } = await import('../lib/guidance.js')
  const { guidanceSentence } = await import('../lib/text.js')
  const settings = { boundPresets: ['custom'], agentLang: 'en', guidanceAndTools: {
    mode: 'perPreset', presets: { custom: { mode: 'custom', guidance: ['delegateClearly'] } },
  } }
  const engine = createGuidanceEngine({ ctx: f.ctx, settingsState: { get: () => settings }, presetOf: () => 'custom' })
  engine.refreshAgent(f.agent)
  t.after(() => engine.dispose())
  const render = () => f.sections.get(GUIDANCE_SECTION)({ agent: f.agent, toolStep: f.capture() })
  assert.equal(render(), guidanceSentence('en', 'delegateClearly'))
  const original = program ? f.root.bindings(f.agent).find(d => d.name === 'delegate') : f.tools.get('delegate', f.agent)
  f.agent.ctx.get('tools').register({ ...original, execute: async () => ({ kind: 'activation' }) })
  assert.equal((await f.run(ask)).verdict, 'unconfirmed')
  assert.equal(render(), '')
})

test('asynchronous child rejection preserves diagnostic text on one log line', async t => {
  const f = await setup(t)
  await f.mount('async_agent')
  await f.run(tools => tools.async_agent({ ...route, description: 'Test', prompt: 'Work' }))
  const writes = []
  const write = t.mock.method(process.stderr, 'write', text => { writes.push(text); return true })
  f.result.reject(new Error('first\r\nsecond\u2028third\u0085end\x1b[31m'))
  await Promise.resolve()
  write.mock.restore()
  assert.equal(writes.length, 1)
  assert.match(writes[0], /child result rejected: first\\u000d\\u000asecond\\u2028third\\u0085end\\u001b\[31m\n$/)
})
