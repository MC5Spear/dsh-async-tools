import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'
import { DEFAULTS } from '../lib/config.js'
import { permissionRestrictionLine, promptTexts, namedText } from '../lib/text.js'

const test = await hostTestFor('../lib/index.js')

test('tool rows expose a missing host diagnostic once and drop it after reconnection', async () => {
  const { NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { apply } = await import('../lib/index.js')
  const { getSharedBag } = await import('../lib/shared.js')
  const tools = new NativeToolRegistry()
  const ctx = { tools, get(name) { return this[name] }, inject() {}, effect() {}, on() {} }
  const shared = getSharedBag(ctx)
  const toolNames = ['async_run', 'async_wait', 'async_agent', 'async_workflow', 'async_list_subagent_models']
  for (const toolName of toolNames) apply(ctx, { toolName })
  for (const connected of [false, true, false]) {
    shared.settingsState = connected ? { get: () => DEFAULTS, read: () => ({ issues: [] }) } : undefined
    for (const rebuild of shared.toolRebuilds) rebuild()
    for (const name of toolNames) {
      const description = tools.get(name).description
      assert.equal(description.split('async-tools-host: Settings haven’t synced').length, connected ? 1 : 2, name)
    }
  }
})

test('guard follows live composition and settings across shared run declarations, prompts and deliveries', async () => {
  const { NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { apply } = await import('../lib/index.js')
  const { createGuidanceEngine } = await import('../lib/guidance.js')
  const { composedPresetOf } = await import('../lib/preset-binding.js')
  const { createDeliveryLedger } = await import('../lib/delivery.js')
  const { createWaitTool } = await import('../lib/wait.js')
  const { getSharedBag } = await import('../lib/shared.js')
  const { makeConfigView } = await import('../lib/config-view.js')
  let settings = { ...DEFAULTS, boundPresets: ['custom'], silentFailureGuard: true }
  const settingsState = { get: () => settings, read: () => ({ issues: [] }) }
  const tools = new NativeToolRegistry()
  const sections = new Map()
  const messages = []
  const agent = { id: 'a', status: 'running', inject: m => messages.push(m), ctx: {
    preset: 'custom', tools,
    systemPrompt: { section(s) { sections.set(s.name, s.text) } },
  } }
  const other = { id: 'b', ctx: { preset: 'other' } }
  const job = { id: 'j', status: 'failed', owner: agent.id, kind: 'async-command', label: 'test' }
  const denial = 'Failed to run: Access is denied'
  let settle, inserted
  agent.inbox = { replace(id, message) { assert.equal(id, 'host'); messages.push(message); return true } }
  const ctx = {
    tools, get(name) { return this[name] }, inject() {}, effect() {},
    on(name, handler) {
      if (name !== 'agent/inbox/inserted') return
      const previous = inserted
      inserted = handler
      return () => { inserted = previous }
    },
    agentPresets: { composedPreset(scope) {
      if (scope.preset === 'broken') throw new Error('unavailable')
      return scope.preset
    } },
    agents: { get: id => id === agent.id ? agent : other },
    shell: { sandboxMode: 'workspace-write', resolve: request => request },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    workingDirectory: { ensure: () => process.cwd() },
    shellEnv: { collect: () => ({}) },
    jobs: {
      events: { subscribe(_, fn) { settle = fn } },
      start: () => job.id, get: () => job, wait: () => job, list: () => [job],
      read: () => ({ job, chunks: [{ channel: 'stdout', text: denial }] }),
    },
  }
  const shared = getSharedBag(ctx)
  Object.assign(shared, { settingsState, isAdoptedOwner: () => true })
  apply(ctx, { toolName: 'async_run' })
  const run = tools.get('async_run', agent)
  const peer = tools.get('async_run', other)
  const guidance = createGuidanceEngine({ ctx, settingsState, presetOf: a => composedPresetOf(ctx, a) })
  guidance.refreshAgent(agent)
  const wait = createWaitTool(ctx, makeConfigView(ctx, settingsState))
  const exec = { agent, callId: 'call', signal: new AbortController().signal }
  const args = { targets: [{ kind: 'job', id: job.id }], wait_ms: 0 }
  const check = async (bound, enabled, peerEnabled = false) => {
    const lang = settings.agentLang
    const warning = namedText(lang, 'run.warning')
    const p = promptTexts(lang)
    assert.equal(tools.getAll(agent)[0], run)
    assert.equal(run.description.includes(warning), enabled)
    assert.equal(run.description.endsWith(warning), enabled)
    assert.equal(peer.description.includes(warning), peerEnabled)
    assert.equal(tools.get('async_run').description.includes(warning), false)
    assert.ok(run.parameters.properties.command)
    assert.equal(sections.get(p.disciplineSectionName)(), !bound ? '' : enabled ? `${p.discipline}\n${p.silentFailure}` : p.discipline)
    const verify = (body, path) => {
      assert.ok(body.includes(denial), path)
      assert.equal(body.includes(permissionRestrictionLine(lang).slice(0, 40)), enabled, path)
    }
    verify((await run.execute({ command: 'echo test', description: 'test' }, exec)).text, 'first')
    verify((await wait.execute(args, exec)).text, 'direct wait')
    shared.delivery = createDeliveryLedger({ ctx, settingsState, shared })
    verify((await wait.execute(args, exec)).text, 'ledger wait')
    shared.delivery.dispose()
    assert.equal(shared.jobGuard.has(job.id), false)
    // A fresh background invocation must supply its own diagnostic metadata.
    const previous = job.id
    job.id = 'background'
    job.status = 'running'
    const read = ctx.jobs.read
    ctx.jobs.read = () => ({ job: { ...job }, chunks: [] })
    shared.delivery = createDeliveryLedger({ ctx, settingsState, shared })
    shared.delivery.attach()
    const pending = await run.execute({ command: 'echo test', description: 'test' }, { ...exec, callId: 'background' })
    assert.equal(pending.status, 'running')
    assert.equal(shared.jobGuard.get(job.id).command, 'echo test')
    ctx.jobs.read = read
    job.status = 'failed'
    settle({ type: 'settled', job })
    inserted({ agent, message: { id: 'host', source: { kind: 'tool-jobs', form: 'notice' },
      content: [{ type: 'text', text: `background job ${job.id} (async-command: test) finished [status: failed]. Read its output with job_output.` }] } })
    verify(messages.pop().content[0].text, 'background')
    shared.delivery.dispose()
    assert.equal(shared.jobGuard.has(job.id), false)
    job.id = previous
    delete shared.delivery
  }
  await check(true, true)
  settings = { ...settings, boundPresets: ['other'], agentLang: 'zh' }
  for (const rebuild of shared.toolRebuilds) rebuild()
  await check(false, false, true)
  agent.ctx.preset = 'other'
  await check(true, true, true)
  settings = { ...settings, silentFailureGuard: false }
  await check(true, false)
  settings = { ...settings, silentFailureGuard: true }
  for (const preset of [undefined, 'broken']) {
    agent.ctx.preset = preset
    await check(false, false, true)
  }
  settings = { ...settings, boundPresets: [] }
  await check(false, false)
  guidance.dispose()
})
