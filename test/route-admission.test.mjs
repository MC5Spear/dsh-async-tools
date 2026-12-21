import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'

const test = await hostTestFor('../lib/agent.js')
const route = { provider: 'p', model: 'selected' }

async function fixture(t) {
  const { Context } = await import('@deepseek-ai/cordis')
  const { SubagentRuntime } = await import('@deepseek-ai/dsh-subagent')
  const { createAgentTool } = await import('../lib/agent.js')
  const ctx = new Context()
  const calls = [], children = [], messages = [], catalog = [], disposed = []
  const hooks = {}
  const parent = { id: 'root', ctx, options: {}, model: { current: () => ({ provider: 'p', model: 'parent' }) },
    session: { id: 'root', header: { id: 'root', meta: {} }, append: (...args) => catalog.push(args) } }
  ctx.provide('agents', {
    get: id => id === parent.id ? parent : undefined,
    async create({ sessionId: id, agentOptions }) {
      children.push({ id, agentOptions })
      await hooks.create?.()
      const agent = { id, ctx, session: { id, header: { id, createdAt: 1 } }, inbox: { nextStep: [], nextTurn: [] },
        followup(message) { messages.push(message); hooks.accepted?.() },
        whenIdle: async () => {}, cancel() {}, status: 'idle' }
      return { agent, dispose: async () => { disposed.push(id) } }
    },
  })
  ctx.provide('sessionPersistence', { stat: async () => undefined })
  ctx.provide('sessionProjections', { register: async () => ({ stateOf: () => ({ identity: undefined, children: [] }) }) })
  ctx.provide('workingDirectory', { ensure: async () => { await hooks.directory?.(); return process.cwd() } })
  ctx.provide('llm', { resolveCallConfig: async value => { calls.push(value); await hooks.validate?.(calls.length); return value } })
  let allowed = true
  ctx.provide('subagentModelSelection', { allowedRoutes: () => allowed ? [route] : undefined, defaultRoute: () => route })
  const toggle = value => {
    allowed = value
    ctx.emit({ [Symbol.for('cordis.filter')]: () => false }, 'loader/volatile-update', [['enabled']])
  }
  const plugin = await ctx.plugin(SubagentRuntime, {})
  t.after(() => plugin.dispose())
  ctx.subagents.registerProvider({ name: 'spawn', continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true, depthLimit: true } })
  ctx.on('subagent/start', info => hooks.start?.(info), { global: true })
  const tool = createAgentTool(ctx, { settings: { agentLang: 'en' } })
  const run = (args = route) => tool.execute({ description: 'Test', prompt: 'Work', ...args }, { agent: parent, signal: new AbortController().signal })
  return { hooks, run, toggle, calls, children, messages, catalog, disposed }
}

for (const phase of ['preflight', 'host', 'directory', 'create', 'start']) {
  test(`explicit route withdrawal during ${phase} prevents admission; a new call can recover`, async t => {
    const f = await fixture(t)
    const entered = Promise.withResolvers(), resume = Promise.withResolvers()
    const pause = () => { entered.resolve(); return resume.promise }
    if (phase === 'host' || phase === 'preflight') f.hooks.validate = n => n === (phase === 'host' ? 2 : 1) ? pause() : undefined
    else f.hooks[phase] = pause
    const pending = f.run()
    await Promise.race([entered.promise, pending.then(() => assert.fail('missing validation window'))])
    f.toggle(false); f.toggle(true); resume.resolve()
    await assert.rejects(pending, /allow explicit model selection/i)
    assert.equal(f.messages.length, 0)
    assert.equal(f.catalog.length, 0)
    assert.equal(f.children.length, ['start', 'create'].includes(phase) ? 1 : 0)
    assert.deepEqual(f.disposed, f.children.map(child => child.id))
    const result = await f.run()
    assert.equal(result.agent_id, f.children.at(-1).id)
    assert.equal(f.children.at(-1).agentOptions.model, route.model)
    assert.equal(f.messages.length, 1)
    assert.equal(f.catalog.length, 1)
  })
}

test('accepted prompts and independent default routing survive selection changes', async t => {
  const f = await fixture(t)
  f.hooks.accepted = () => f.toggle(false)
  assert.equal((await f.run()).started, true)
  assert.equal((await f.run({})).started, true)
  assert.equal(f.messages.length, 2)
  assert.deepEqual(f.children.map(child => child.agentOptions.model), [route.model, route.model])
})
