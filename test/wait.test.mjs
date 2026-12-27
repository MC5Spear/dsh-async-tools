import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import LocalJobs from '@deepseek-ai/dsh-jobs-local'
import { registerWait } from '../lib/wait-tool.js'
import { installDelivery } from '../lib/delivery.js'

async function setup(t) {
  const ctx = new Context()
  const agent = {
    ctx, id: 'parent', session: { append() {} }, status: 'running',
    inbox: {
      nextStep: [],
      remove(id) {
        const index = this.nextStep.findIndex(message => message.id === id)
        return index >= 0 && !!this.nextStep.splice(index, 1).length
      },
    },
    inject(message) {
      this.inbox.nextStep.push(message)
      ctx.emit('agent/inbox/inserted', { agent, message })
    },
  }
  const agents = new Map([[agent.id, agent]])
  const children = []
  const config = { maxWaitSec: 5, maxResultChars: 12000, agentLang: 'en' }
  let tool
  ctx.provide('tools', {
    register(definition) { tool = definition },
    getRegistration(name) { return name === tool.name ? tool : undefined },
  })
  ctx.provide('agents', agents)
  ctx.provide('subagents', {
    rootOf: caller => caller,
    listDescendants: async () => children,
  })
  const registry = ctx.plugin(LocalJobs, {})
  await registry.ready
  t.after(() => registry.dispose())
  ctx.jobs.attachController('test')
  registerWait(ctx, () => config)
  installDelivery(ctx, () => config)
  function child(path) {
    const worker = { ctx: new Context(), id: 'session-' + path, status: 'running' }
    children.push({ kind: 'child', path, id: worker.id })
    agents.set(worker.id, worker)
    return {
      id: worker.id,
      finish() {
        worker.status = 'idle'
        worker.ctx.emit('agent/status', { agent: worker, status: 'idle' })
      },
    }
  }
  function job(result, attached = false) {
    const { promise: done, resolve } = Promise.withResolvers()
    const id = ctx.jobs.start({
      owner: agent.id, kind: 'async-command', label: 'Sample command', attached,
      run(handle) {
        if (result) handle.append(result)
        return { done, cancel: () => resolve({ status: 'killed' }) }
      },
    })
    return { id, finish: (exitCode = 0) => resolve({ status: 'completed', exitCode }) }
  }
  const wait = (wait_ms, targets, signal = new AbortController().signal) =>
    tool.execute({ wait_ms, ...targets && { targets } }, { agent, callId: 'wait', signal })
  return { ctx, agent, config, tool, wait, child, job }
}

const byJob = id => ({ kind: 'job', id })
const byAgent = id => ({ kind: 'agent', id })

test('positive wait budgets are clamped to one second and the current maximum', async () => {
  const job = { id: 'running', status: 'running' }
  const budgets = []
  const config = { maxWaitSec: 45, maxResultChars: 12000, agentLang: 'en' }
  let tool
  const ctx = {
    get: () => undefined, on: () => () => {},
    tools: { register(definition) { tool = definition } },
    jobs: {
      list: () => [job], get: () => job,
      wait: async (_, ms) => { budgets.push(ms); return job },
    },
  }
  registerWait(ctx, () => config)
  const exec = { agent: { id: 'a', inbox: { nextStep: [] } }, signal: new AbortController().signal }
  for (const wait_ms of [0, 1, 1500, 5000, 1e6]) await tool.execute({ wait_ms }, exec)
  assert.equal(tool.presentCall({ wait_ms: 1 }).title, 'Wait for work · 1s')
  assert.equal(tool.presentCall({ wait_ms: 1500 }).title, 'Wait for work · 1.5s')
  assert.equal(tool.presentCall({ wait_ms: 1e6 }).title, 'Wait for work · 45s')
  config.maxWaitSec = 10
  await tool.execute({ wait_ms: 15000 }, exec)
  assert.equal(tool.presentCall({ wait_ms: 15000 }).title, 'Wait for work · 10s')
  assert.deepEqual(budgets, [1000, 1500, 5000, 45000, 10000])
})

test('empty waits return immediately, omit attached jobs and enforce target bounds', { timeout: 2000 }, async t => {
  const { job, wait } = await setup(t)
  const foreground = job('private', true)
  assert.match(await wait(5000), /No jobs/)
  assert.match(await wait(5000, [byJob(foreground.id)]), /Unknown target/)
  await assert.rejects(wait(-1))
  await assert.rejects(wait(1, [byJob(' ')]))
  await assert.rejects(wait(1, Array(11).fill(byJob('missing'))))
  await assert.rejects(wait(1, [{ kind: 'other', id: 'job' }]))
})

test('real registry delivers a ready result once and peeks running jobs without consuming them', async t => {
  const { agent, wait, job } = await setup(t)
  const running = job('still-running')
  const silent = job('')
  const ready = job('first-result')
  ready.finish()
  await tick()
  assert.equal(agent.inbox.nextStep.length, 1)
  const result = await wait(0)
  assert.match(result, /first-result/)
  assert.match(result, new RegExp(`${running.id} \\[running, \\d+s, \\d+ B output\\]\\nlatest output: still-running`))
  assert.match(result, new RegExp(`${silent.id} \\[running, \\d+s, no output yet\\]`))
  assert.equal(agent.inbox.nextStep.length, 0)
  assert.doesNotMatch(await wait(0), /first-result/)
  assert.match(await wait(0, [byJob(ready.id)]), /completed, exit code 0/)
  running.finish()
  await tick()
  assert.equal(agent.inbox.nextStep.length, 1)
  assert.match(agent.inbox.nextStep[0].content[0].text, /still-running/)
})

test('nonzero exit codes report failure on line one and wait titles show targets and budget', async t => {
  const { config, tool, wait, job } = await setup(t)
  const failing = job('boom')
  const pending = wait(5000, [byJob(failing.id)])
  await tick()
  failing.finish(1)
  const text = await pending
  assert.match(text, new RegExp(`^${failing.id} \\[failed, exit code 1\\]\\nboom\\n\\[exit code: 1\\]$`))
  assert.equal(tool.presentCall({ wait_ms: 60000, targets: [byAgent('previs-reviewer')] }).title,
    'Wait for work · previs-reviewer · 5s')
  config.uiLang = 'zh'
  assert.equal(tool.presentCall({ wait_ms: 0, targets: [byAgent('a'), byAgent('b'), byAgent('c')] }).title,
    '等待任务 · a, b +1 · 立即检查')
})

test('first completion releases a mixed wait and only that job is claimed', { timeout: 2000 }, async t => {
  const { agent, wait, job, child } = await setup(t)
  const first = job('first-job')
  const second = job('second-job')
  child('review')
  const result = wait(5000, [byJob(first.id), byJob(second.id), byAgent('review')])
  await tick()
  first.finish()
  assert.match(await result, /first-job/)
  assert.deepEqual(agent.inbox.nextStep, [])
  second.finish()
  await tick()
  assert.equal(agent.inbox.nextStep.length, 1)
  assert.match(agent.inbox.nextStep[0].content[0].text, /second-job/)
})

test('child name, nested path and session ID resolve within the tree and wake on idle', { timeout: 2000 }, async t => {
  const { wait, child } = await setup(t)
  for (const path of ['reviewer', 'reviewer/checker', 'fork']) {
    const worker = child(path)
    const pending = wait(5000, [byAgent(path === 'fork' ? worker.id : path)])
    await tick()
    worker.finish()
    assert.equal(await pending, path + ' [inactive]')
  }
  assert.match(await wait(5000), /No jobs/)
  assert.match(await wait(5000, [byAgent('other-session')]), /Unknown target/)
})

test('user steering and agent messages end waits without consuming the input', { timeout: 2000 }, async t => {
  const { agent, wait, job } = await setup(t)
  job('running')
  for (const kind of ['user', 'agent-message', 'subagent-settled']) {
    const pending = wait(5000)
    await tick()
    agent.inject({ source: { kind } })
    assert.match(await pending, /New input/)
    assert.match(await wait(5000), /New input/)
    assert.equal(agent.inbox.nextStep.pop().source.kind, kind)
  }
})

test('only explicit late replies and skips wake both targeted and open waits', { timeout: 2000 }, async t => {
  const { agent, wait, job, ctx } = await setup(t)
  const running = job('still here')
  for (const messageType of ['ask-late', 'ask-skipped']) {
    const pending = wait(5000, [byJob(running.id)])
    await tick()
    agent.inject({ source: { kind: 'dsh-async-tools', messageType: 'ask-expired' } })
    agent.inject({ source: { kind: 'other', messageType } })
    await tick()
    const reply = { source: { kind: 'dsh-async-tools', messageType } }
    agent.inject(reply)
    assert.match(await pending, /New input/)
    assert.match(await wait(5000), /New input/)
    assert.equal(agent.inbox.nextStep.pop(), reply)
    assert.equal(ctx.jobs.get(running.id, agent.id).status, 'running')
    assert.doesNotMatch(await wait(0), /New input/)
  }
  running.finish()
  await tick()
  assert.match(agent.inbox.nextStep.at(-1).content[0].text, /still here/)
})

test('aborting the wait releases the registry waiter, not the job', async t => {
  const { wait, job, agent } = await setup(t)
  const running = job('finished-after-abort')
  const abort = new AbortController()
  const pending = wait(5000, undefined, abort.signal)
  await tick()
  abort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  running.finish()
  await tick()
  assert.match(agent.inbox.nextStep[0].content[0].text, /finished-after-abort/)
})
