import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Jobs from '@deepseek-ai/dsh-jobs-local'
import { SandboxPreparationError } from '@deepseek-ai/dsh-sandbox'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Tools from '@deepseek-ai/dsh-tools'
import * as Native from '@deepseek-ai/dsh-tool-registry-native'
import { commandView } from '../client/chat/terminal.js'
import { registerRun } from '../lib/run-tool.js'
import { registerWait } from '../lib/wait-tool.js'

const windows = process.platform === 'win32'
const { default: Shell } = windows
  ? await import('@deepseek-ai/dsh-pwsh-local')
  : await import('@deepseek-ai/dsh-bash-local')
const cwd = resolve('.local/tmp/run')
await mkdir(cwd, { recursive: true })
Object.assign(process.env, { TEMP: cwd, TMP: cwd, TMPDIR: cwd, DSH_HOME: cwd })
const description = 'Check the asynchronous command lifecycle'
const delayed = seconds => windows
  ? `Start-Sleep -Seconds ${seconds}; Write-Output DONE`
  : `sleep ${seconds}; echo DONE`

async function runtime(t) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const agent = { id: 'owner', session: { append() {} }, ctx, inbox: { nextStep: [] } }
  ctx.provide('agents', { get: id => id === agent.id ? agent : undefined })
  ctx.provide('workingDirectory', { ensure: () => cwd })
  ctx.provide('shellEnv', { collect: () => ({}) })
  ctx.provide('systemPrompt', { tools() {} })
  for (const plugin of [Tools, Native, Jobs, Subprocess, Shell]) await ctx.plugin(plugin)
  ctx.jobs.attachController('test')
  const events = []
  ctx.jobs.events.subscribe({ owners: 'scope' }, event => events.push(event))
  registerRun(ctx, () => ({ defaultYieldSec: 20, maxWaitSec: 600, maxResultChars: 12000, agentLang: 'en' }))
  const controller = new AbortController()
  async function invoke(args) {
    const batch = await ctx.tools.execute({
      agent, signal: controller.signal,
      calls: [{ id: 'call', type: 'tool-call', name: 'async_run', arguments: JSON.stringify({ description, ...args }) }],
    })
    return batch.results[0].result
  }
  return { ctx, agent, controller, events, invoke }
}

test('a wait keeps its original cap in DSH presentation metadata across a settings change', async t => {
  const { ctx, agent, controller } = await runtime(t)
  const pending = Promise.withResolvers()
  const id = ctx.jobs.start({
    owner: agent.id, kind: 'async-command', label: 'Wait test',
    run: () => ({ done: pending.promise, cancel() {} }),
  })
  let maxWaitSec = 5
  registerWait(ctx, () => ({ agentLang: 'en', maxWaitSec, maxResultChars: 12000 }))
  const args = { wait_ms: 60000, targets: [{ kind: 'job', id }] }
  const batch = ctx.tools.execute({
    agent, signal: controller.signal,
    calls: [{ id: 'wait', type: 'tool-call', name: 'async_wait', arguments: JSON.stringify(args) }],
  })
  await new Promise(resolve => setImmediate(resolve))
  maxWaitSec = 10
  pending.resolve({ status: 'completed', exitCode: 0 })
  const { result } = (await batch).results[0]
  assert.equal(result.isError, false, result.content[0].text)
  assert.equal(result.value, result.content[0].text)
  assert.deepEqual(result.meta, { maxWaitSec: 5 })
})

test('native shell returns a terminal card and removes the completed attached job', async t => {
  const { ctx, agent, events, invoke } = await runtime(t)
  const args = { description, command: windows ? 'Write-Output READY; exit 7' : 'echo READY; exit 7' }
  const tool = ctx.tools.get('async_run', agent)
  const result = await invoke(args)
  assert.equal(result.isError, false, result.content[0].text)
  assert.equal(result.value.exitCode, 7)
  assert.deepEqual(result.meta, { status: 'completed', exitCode: 7 })
  assert.deepEqual(tool.presentCall(args), { card: 'terminal', title: args.command, description })
  const card = tool.presentResult(args, result)
  assert.equal(card.card, 'terminal')
  assert.equal(card.output.trim(), 'READY')
  assert.equal(card.exitCode, 7)
  assert.equal(events[0].job.attached, true)
  assert.equal(events.find(e => e.type === 'settled').awaited, true)
  assert.equal(events.at(-1).type, 'removed')
  assert.deepEqual(ctx.jobs.list(agent.id), [])
})

test('sandbox preparation failure surfaces as isError with error code and cleans up the job', async t => {
  const { ctx, agent, events, invoke } = await runtime(t)
  let attempts = 0
  ctx.shell.execute = async () => {
    attempts += 1
    throw new SandboxPreparationError('sandbox-local: windows-acl workspace grant failed (Win32 5)', 'SANDBOX_PREPARATION_FAILED')
  }
  const result = await invoke({ command: 'echo NEVER_RUNS' })
  assert.equal(attempts, 1)
  assert.equal(result.isError, true)
  assert.deepEqual(result.error?.info, { name: 'SandboxPreparationError', code: 'SANDBOX_PREPARATION_FAILED' })
  assert.match(result.content[0].text, /windows-acl workspace grant failed/)
  assert.deepEqual(events.filter(e => e.type !== 'output').map(e => e.type), ['registered', 'settled', 'removed'])
  const settled = events.find(e => e.type === 'settled')
  assert.equal(settled.job.status, 'failed')
  assert.equal(settled.awaited, true)
  assert.deepEqual(ctx.jobs.list(agent.id), [])
  const block = { ...result, args: { text: () => '' }, error: result.error?.info }
  assert.equal(commandView('result', block).badge, 'failed')
})

test('sandbox runner failure surfaces as isError while retaining stderr diagnostics', async t => {
  const { ctx, agent, events, invoke } = await runtime(t)
  const stream = text => ({
    readFrom: offset => ({ text: offset ? '' : text, nextOffset: text.length, lossy: false }),
  })
  ctx.shell.execute = async () => ({
    status: 'completed',
    exitCode: 1,
    sandbox: { mode: 'workspace-write', denied: false, runnerFailed: true },
    observed: { stdout: stream(''), stderr: stream('sandbox runner crashed') },
    done: Promise.resolve(),
    kill() {},
  })
  const result = await invoke({ command: 'echo NEVER_RUNS' })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /sandbox runner crashed/)
  assert.match(result.content[0].text, /The sandbox failed to start the command/)
  assert.deepEqual(events.filter(e => e.type !== 'output').map(e => e.type), ['registered', 'settled', 'removed'])
  assert.equal(events.find(e => e.type === 'settled').job.status, 'failed')
  assert.deepEqual(ctx.jobs.list(agent.id), [])
})

test('large unsigned Windows exit code preserves completed status and exitCode metadata', async t => {
  const { ctx, agent, invoke } = await runtime(t)
  const stream = text => ({
    readFrom: offset => ({ text: offset ? '' : text, nextOffset: text.length, lossy: false }),
  })
  ctx.shell.execute = async () => ({
    status: 'completed',
    exitCode: 4294967295,
    observed: { stdout: stream('partial output'), stderr: stream('') },
    done: Promise.resolve(),
    kill() {},
  })
  const result = await invoke({ command: 'exit -1' })
  assert.equal(result.isError, false)
  assert.equal(result.value.status, 'completed')
  assert.equal(result.value.exitCode, 4294967295)
  assert.deepEqual(result.meta, { status: 'completed', exitCode: 4294967295 })
  assert.match(result.content[0].text, /\[exit code: 4294967295\]$/)
  assert.deepEqual(ctx.jobs.list(agent.id), [])
})

test('yield_ms=5000 promotes a running process which completes after the initial wait', async t => {
  const { ctx, agent, events, invoke } = await runtime(t)
  const start = performance.now()
  const result = await invoke({ command: delayed(6), yield_ms: 5000 })
  assert.equal(result.isError, false, result.content[0].text)
  assert.ok(performance.now() - start >= 4900)
  const id = result.value.job_id
  assert.equal(ctx.jobs.get(id, agent.id).attached, undefined)
  assert.equal(events.filter(e => e.type === 'detached').length, 1)
  assert.equal((await ctx.jobs.wait(id, 12000, agent.id)).exitCode, 0)
  assert.match(ctx.jobs.read(id, agent.id).chunks.map(c => c.text).join(''), /DONE/)
})

for (const action of ['steer', 'ask-late', 'ask-skipped', 'cancel']) {
  test(`${action} releases the wait and retains the job id in the DSH tool result`, async t => {
    const { ctx, agent, controller, invoke } = await runtime(t)
    ctx.jobs.events.subscribe({ owners: 'scope' }, event => {
      if (event.type !== 'registered') return
      queueMicrotask(() => {
        if (action === 'cancel') return controller.abort()
        const source = action === 'steer' ? { kind: 'user' } : { kind: 'dsh-async-tools', messageType: action }
        const message = { source }
        agent.inbox.nextStep.push(message)
        ctx.emit('agent/inbox/inserted', { agent, message })
      })
    })
    const result = await invoke({ command: delayed(1) })
    assert.equal(result.isError, action === 'cancel')
    const block = { ...result, args: { text: () => '' }, error: result.error?.info }
    assert.equal(commandView('result', block).badge, 'background')
    if (action.startsWith('ask-')) assert.equal(agent.inbox.nextStep[0].source.messageType, action)
    const [job] = ctx.jobs.list(agent.id)
    assert.equal(job.status, 'running')
    assert.equal(job.attached, undefined)
    assert.ok(result.content.some(block => block.text.includes(job.id)))
    assert.equal((await ctx.jobs.wait(job.id, 10000, agent.id)).exitCode, 0)
    assert.match(ctx.jobs.read(job.id, agent.id).chunks.map(c => c.text).join(''), /DONE/)
  })
}

test('expiry notices and unrelated messages do not detach the command', async t => {
  const { agent, events, invoke } = await runtime(t)
  agent.inbox.nextStep.push(
    { source: { kind: 'dsh-async-tools', messageType: 'ask-expired' } },
    { source: { kind: 'other', messageType: 'ask-late' } },
    { source: { kind: 'agent-message' } },
  )
  const result = await invoke({ command: delayed(0) })
  assert.equal(result.value.status, 'completed')
  assert.match(result.value.text, /DONE/)
  assert.ok(!events.some(e => e.type === 'detached'))
})

test('an explicit jobs.kill reaches the running command', async t => {
  const { ctx, agent, invoke } = await runtime(t)
  const result = await invoke({ command: delayed(30), yield_ms: 1000 })
  const id = result.value.job_id
  assert.equal(ctx.jobs.kill(id, agent.id, 'stop requested'), 'requested')
  const job = await ctx.jobs.wait(id, 10000, agent.id)
  assert.equal(job.status, 'killed')
  assert.match(job.detail, /stop requested/)
})
