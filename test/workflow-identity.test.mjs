import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { AsyncLocalStorage } from 'node:async_hooks'
import { hostTestFor } from './_host-gate.mjs'
import { startWorkflow, outsideWorkflow } from '../lib/workflow-identity.js'

const hostTest = await hostTestFor('../lib/guidance.js', '@deepseek-ai/dsh-workflow-ptc')

hostTest('host workflow guest: parallel text, schema and ordinary same-label activation have distinct first steps', async t => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { default: Engine } = await import('@deepseek-ai/dsh-workflow-ptc')
  const { getSharedBag } = await import('../lib/shared.js')
  const { createGuidanceEngine } = await import('../lib/guidance.js')
  const ctx = new Context()
  const parent = { id: 'root', session: { id: 'root' } }
  const agents = new Map([[parent.id, parent]])
  ctx.provide('agents', agents)
  const settings = { boundPresets: ['demo'], agentLang: 'en' }
  const guidance = createGuidanceEngine({ ctx, settingsState: { get: () => settings }, presetOf: () => 'demo' })
  guidance.attach()
  t.after(() => guidance.dispose())
  const firstSteps = []
  const raw = 'line one\n  line two\n'
  function publish(id, label) {
    const denies = new Set()
    const prompts = new Map()
    const agent = { id, status: 'idle', session: { id, header: { origin: 'subagent', parentSession: parent.id } }, ctx: {
      tools: { restrict({ deny }) { for (const key of deny) denies.add(key); return () => { for (const key of deny) denies.delete(key) } } },
      systemPrompt: {
        getSectionOrder: () => 1, getContextOrder: () => 2,
        section: () => () => {}, context(c) { prompts.set(c.name, c); return () => prompts.delete(c.name) },
      },
    } }
    agents.set(id, agent)
    ctx.emit('session/event', agent.session, { type: 'subagent/descriptor', data: { label } })
    ctx.emit('agent/created', { agent })
    ctx.emit('subagent/start', { id, runId: 'activation-' + id, local: true, parentSessionId: parent.id })
    firstSteps.push({ id, denied: [...denies], text: prompts.get('subagent:identity')?.text({ agent }) })
    return agent
  }
  ctx.provide('subagents', {
    getProvider: () => ({ name: 'spawn', inheritsParentContext: false }),
    startActivation(spec) {
      const id = spec.prompt[0].text
      if (id === 'limit') throw Object.assign(new Error('subagent limit reached (active child limit: 8)'), { name: 'SubagentError' })
      if (id === 'text') outsideWorkflow(() => publish('ordinary', spec.label))
      publish(id, spec.label)
      return { childId: id, result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: raw }],
        ...(spec.outputSchema && id === 'schema' ? { structured: { ok: true } } : {}) }), dispose() {} }
    },
  })
  ctx.provide('ptcRuntime', {
    language: 'typescript', programFormat: 'function-body', resolve: spec => spec,
    async run(spec) {
      // Use the installed guest with fixed test scripts, without spawning a worker.
      const guestUrl = spec.program.match(/import\("(data:text\/javascript,[^"]+)"\)/)[1]
      const { runWorkflowGuest } = await import(guestUrl)
      const bindings = Object.fromEntries(Object.entries(spec.bindings[0].functions).map(([key, fn]) => [key, AsyncLocalStorage.bind(fn)]))
      return { value: await outsideWorkflow(() => runWorkflowGuest(bindings)) }
    },
  })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) })
  ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  const engine = new Engine(ctx, { provider: 'spawn', maxConcurrentAgents: 8, maxTotalAgents: 100, maxItemsPerCall: 100, syncTimeoutMs: 5000 })
  const start = script => startWorkflow(getSharedBag(ctx), engine, { script, parent, meta: { name: 'demo', description: 'test' } }, {})
  const { run, unregister } = start(`const schema = {type:'object', properties:{ok:{type:'boolean'}}, required:['ok']};
    return await parallel([() => agent('text'), () => agent('schema', {schema}), () => agent('missing', {schema})])`)
  const result = await run.result
  assert.equal(result.stopReason, 'completed', result.error)
  assert.deepEqual(result.value, [raw, { ok: true }, null])
  assert.equal(firstSteps.length, 4)
  for (const step of firstSteps) {
    for (const key of ['send_message', 'interrupt_agent']) assert.equal(step.denied.includes(key), step.id !== 'ordinary', `${step.id} ${JSON.stringify(step)}`)
    if (step.id === 'ordinary') assert.equal(step.text, undefined)
    else assert.match(step.text, /structured_output.*final reply/)
  }
  unregister()
  for (const agent of agents.values()) assert.equal(guidance.snapshotFor(agent).workflowChild, false)
  await run.dispose()
  const limit = start(`return await agent('limit')`)
  const failed = await limit.run.result
  assert.equal(failed.errorCode, 'AGENT_START', failed.error)
  assert.match(failed.error, /subagent limit reached/)
  limit.unregister()
  await limit.run.dispose()
})

test('replay counts only verified starts and keeps original errors out of default lines', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let api
  runInNewContext(source.replace(/return module\.exports; \} \}\);\s*$/, 'return {asyncWorkflowRunNoteOf, DICTIONARIES}; } });'),
    { window: { __ModuleLoader__: { load({ factory }) { api = factory(() => ({})) } } } })
  const note = data => api.asyncWorkflowRunNoteOf(key => api.DICTIONARIES.en[key], data)
  const activity = [{ type: 'agent-start', seq: 1, childId: 'a' }]
  const completed = extras => note({ activity, extras, stopReason: 'completed' }).lines.at(-1)
  assert.equal(completed({ agentsStarted: 1 }), 'Workflow finished.')
  assert.equal(completed({ confirmedStarts: 1 }), 'Workflow finished. It started 1 subagent.')
  activity.push({ type: 'agent-start', seq: 1, childId: 'b' })
  assert.equal(completed({ confirmedStarts: 1 }), 'Workflow finished.')
  const error = 'boom\n  at host (file:///example/path:1:1)'
  const failed = note({ stopReason: 'error', extras: { error, errorCode: 'AGENT_START', agentLimit: true } })
  assert.doesNotMatch(failed.lines.join('\n'), /file:|AGENT_START/)
  assert.match(failed.lines.join('\n'), /Check which tasks started/)
  assert.equal(failed.rawError, error + '\nAGENT_START')
})
