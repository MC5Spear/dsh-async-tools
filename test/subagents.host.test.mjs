import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import { apply as spawn } from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { apply as fork } from '@deepseek-ai/dsh-subagent-fork-in-process'
import { apply as delegate } from '@deepseek-ai/dsh-tool-subagent'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { registerWait } from '../lib/wait-tool.js'
import { defaults } from '../lib/options.js'

// Use DSH's real providers, activation manager and catalog folds. Only the
// Agent loop and storage stay in memory so no model or profile is needed.
async function host(t) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const sessions = new Map()
  const agents = new Map()
  function session(id, meta) {
    const events = []
    const value = {
      id, header: { id, createdAt: Date.now(), ...meta }, events,
      get seq() { return events.length },
      append(type, data) { events.push({ type, data, seq: events.length }) },
      readonlyView: () => ({ fork: (sessionId, { at, meta }) => ({ sessionId, meta, at }) }),
    }
    sessions.set(id, value)
    return value
  }
  const root = {
    id: 'parent', ctx, status: 'running', options: {}, session: session('parent', { origin: 'user' }),
    model: { current: () => ({ provider: 'local', model: 'fixture' }) },
    inbox: { nextStep: [] },
    steer(message) {
      this.inbox.nextStep.push(message)
      ctx.emit('agent/inbox/inserted', { agent: this, message })
    },
  }
  agents.set(root.id, root)
  agents.turnBoundaryOf = () => ({ openTurnStartSeq: null })
  agents.createFromData = (data, options) => agents.create({ ...data, ...options })
  agents.create = async ({ sessionId: id, meta, setup, at }) => {
    const idle = Promise.withResolvers()
    const agent = {
      id, ctx, session: session(id, meta), status: 'idle', at,
      inbox: { nextStep: [], nextTurn: [], clear() {} },
      followup() { this.status = 'running' },
      whenIdle: () => idle.promise, cancel: idle.resolve, runMaintenance: fn => fn(),
      finish() {
        this.status = 'idle'
        ctx.emit('agent/status', { agent: this, status: 'idle' })
        idle.resolve()
      },
    }
    await setup(ctx, agent)
    agents.set(id, agent)
    return { agent, dispose: async () => { agents.delete(id) } }
  }
  const projections = new Map()
  ctx.provide('sessionProjections', {
    register(def) {
      const stateOf = s => s.events.reduce(def.apply, def.init(s.header, 0))
      projections.set(def.key, s => def.wire.view(stateOf(s)))
      return { stateOf }
    },
    getProjections: s => ({ values: { subagentCatalog: projections.get('subagentCatalog')(s) } }),
  })
  ctx.provide('workingDirectory', { ensure: () => process.cwd(), set() {} })
  ctx.provide('sessionPersistence', {})
  ctx.provide('sessions', { get: id => sessions.get(id), flush() {} })
  ctx.provide('agents', agents)
  ctx.provide('jobs', { list: () => [] })
  ctx.provide('systemPrompt', { context() {}, getContextOrder: () => 0 })
  ctx.provide('tools', new NativeToolRegistry())
  await ctx.plugin(SubagentRuntime, {}).await()
  spawn(ctx, { providerName: 'spawn' })
  fork(ctx, { providerName: 'fork' })
  delegate(ctx, { provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true })
  delegate(ctx, { provider: 'fork', toolName: 'subagent_fork' })
  registerWait(ctx, () => defaults)
  const exec = { agent: root, signal: AbortSignal.timeout(3000) }
  const run = (name, args) => ctx.tools.get(name, root).execute(args, exec)
  return { ctx, root, run }
}

test('async_wait accepts official spawn and fork names and their catalog session IDs', async t => {
  const { ctx, root, run } = await host(t)
  const wait = (id, wait_ms) => run('async_wait', { wait_ms, targets: [{ kind: 'agent', id }] })
  for (const [tool, name] of [['subagent', 'reader'], ['subagent_fork', 'reviewer']]) {
    const started = await run(tool, { name, prompt: 'Review the result.', description: 'Review the result' })
    assert.deepEqual(started, { kind: 'activation', name })
    const children = await ctx.subagents.listDescendants(root.id)
    const { id } = children.find(child => child.path === started.name)
    const child = ctx.agents.get(id)
    assert.equal(child.at !== undefined, tool === 'subagent_fork')
    for (const target of [started.name, id]) assert.equal(await wait(target, 0), name + ' [running]')
    const pending = wait(tool === 'subagent' ? started.name : id, 10000)
    await setImmediate()
    child.finish()
    assert.match(await pending, new RegExp(name + ' \\[inactive\\]'))
    await setImmediate()
    assert.equal(root.inbox.nextStep.shift().source.kind, 'subagent-settled')
  }
})
