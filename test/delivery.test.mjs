import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import LocalJobs from '@deepseek-ai/dsh-jobs-local'
import { apply as registerNativeJobs } from '@deepseek-ai/dsh-tool-jobs'
import LocalSpillStore from '@deepseek-ai/dsh-spill-local'
import { parseExitStatus } from '@deepseek-ai/dsh-shell'
import { installDelivery, limitOutput, readResult } from '../lib/delivery.js'
import { t as translate } from '../lib/i18n.js'

const config = { maxResultChars: 500, agentLang: 'en' }

async function setup(t, { status = 'running', tool = 'async_run', inlineOutputBytes = 0 } = {}) {
  const ctx = new Context()
  const nextStep = []
  const nextTurn = []
  const agent = {
    ctx, status, id: 'parent', session: { append() {} },
    inbox: {
      nextStep, nextTurn,
      remove(id) {
        for (const queue of [nextTurn, nextStep]) {
          const index = queue.findIndex(message => message.id === id)
          if (index < 0) continue
          queue.splice(index, 1)
          return true
        }
        return false
      },
    },
    inject(message) { insert(nextStep, message) },
    followup(message) { insert(nextTurn, message) },
  }
  function insert(queue, message) {
    queue.push(message)
    ctx.emit('agent/inbox/inserted', { agent, message })
  }
  const agents = new Map([[agent.id, agent]])
  ctx.provide('agents', agents)
  ctx.provide('tools', {
    getRegistration: name => name === tool ? { name } : undefined,
    register() {},
  })
  ctx.provide('systemPrompt', { section() {}, getSectionOrder: () => 1 })
  const registry = ctx.plugin(LocalJobs, {})
  await registry.ready
  t.after(() => registry.dispose())
  installDelivery(ctx, () => config)
  registerNativeJobs(ctx, { inlineOutputBytes })
  function start(attached = false) {
    const { promise: done, resolve } = Promise.withResolvers()
    const id = ctx.jobs.start({
      owner: agent.id, kind: 'async-command', label: 'Run the tests', attached,
      run(handle) {
        handle.append('output')
        handle.append('failure', { channel: 'stderr' })
        handle.append('hidden', { channel: 'log' })
        return { done, cancel: () => resolve({ status: 'killed' }) }
      },
    })
    return { id, finish: () => resolve({ status: 'completed', exitCode: 2, result: 'done' }) }
  }
  return { ctx, agent, start, nextStep, nextTurn }
}

test('native job notices yield to one busy-session result, including custom presets with default inlining', async t => {
  for (const inlineOutputBytes of [0, 2048]) {
    const { start, nextStep, nextTurn } = await setup(t, { inlineOutputBytes })
    const job = start()
    job.finish()
    await tick()
    assert.equal(nextStep.length, 1)
    assert.equal(nextTurn.length, 0)
    const { source, content } = nextStep[0]
    assert.equal(source.jobId, job.id)
    assert.equal(source.messageType, 'job-result')
    assert.equal(source.label, 'Run the tests')
    assert.equal(source.exitCode, 2)
    assert.ok(source.durationMs >= 0)
    const { body, exitCode } = parseExitStatus(content[0].text)
    assert.equal(exitCode, 2)
    assert.match(body, /^Run the tests \[[^\]]+\] \(failed, exit code 2\)\n/)
    assert.match(body, /output\n\[stderr\]\nfailure\ndone/)
    assert.equal(body.match(/Run the tests/g).length, 1)
    assert.doesNotMatch(body, /hidden|job_output/)
  }
})

test('idle delivery follows up only for opted-in sessions', async t => {
  for (const tool of ['async_wait', 'bash']) {
    const { start, nextStep, nextTurn } = await setup(t, { status: 'idle', tool })
    start().finish()
    await tick()
    assert.equal(nextTurn.length, 1)
    assert.equal(nextStep.length, 0)
    assert.equal(nextTurn[0].source.kind, tool === 'bash' ? 'tool-jobs' : 'dsh-async-tools')
  }
})

test('the active foreground waiter receives output and no background notification', async t => {
  const { ctx, agent, start, nextStep } = await setup(t)
  const job = start(true)
  const pending = ctx.jobs.wait(job.id, 1000, agent.id)
  job.finish()
  assert.match(await readResult(ctx, await pending, config), /output/)
  await tick()
  assert.deepEqual(nextStep, [])
})

async function withSpillStore(t) {
  const base = resolve('.local/tmp/wait')
  await mkdir(base, { recursive: true })
  const root = await mkdtemp(resolve(base, 'spill-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { ctx, agent } = await setup(t)
  const store = ctx.plugin(LocalSpillStore, { root, cleanupPeriodDays: 0 })
  await store.ready
  t.after(() => store.dispose())
  return { ctx, agent }
}

test('head and tail fit the limit, with complete output in the real host spill store', async t => {
  const { ctx, agent } = await withSpillStore(t)
  const text = 'first-line' + '文字'.repeat(1000) + 'last-line'
  const id = ctx.jobs.start({
    kind: 'async-command', label: 'Long output', attached: true, owner: agent.id,
    run(job) {
      job.append(text)
      return { done: Promise.resolve({ status: 'completed', exitCode: 0 }), cancel() {} }
    },
  })
  const job = await ctx.jobs.wait(id, 1000, agent.id)
  const summary = await readResult(ctx, job, config)
  assert.ok(summary.length <= config.maxResultChars)
  assert.match(summary, /^first-line[\s\S]*\n… \[truncated \d+ of \d+ chars\] …\n[\s\S]*last-line\n/)
  assert.match(summary, /\[exit code: 0\]$/)
  const path = summary.match(/spillPath: (.+)\n/)[1]
  assert.equal(await readFile(path, 'utf8'), text)
})

test('truncation counts the actual omitted text when the marker grows from three digits to four', () => {
  const settings = { ...config, maxResultChars: 12000 }
  for (const total of [12857, 12858, 12859]) {
    const summary = limitOutput({}, settings, 'X'.repeat(total), {
      paths: ['stdout.txt'], status: '\n[exit code: 0]',
    })
    const [, head, omitted, tail] = /^(X+)\n… \[truncated (\d+) of \d+ chars\] …\n(X+)\n/.exec(summary)
    assert.equal(Number(omitted), total - head.length - tail.length)
    assert.equal(summary.length, settings.maxResultChars)
  }
})

test('truncation keeps complete Unicode characters and counts omitted code points', () => {
  for (const maxResultChars of [500, 501, 502, 503]) {
    const summary = limitOutput({}, { ...config, maxResultChars }, '😀'.repeat(600), {})
    const [head, marker, tail] = summary.split('\n')
    assert.match(head, /^😀+$/u)
    assert.match(tail, /^😀+$/u)
    const omitted = 600 - [...head].length - [...tail].length
    assert.equal(marker, `… [truncated ${omitted} of 600 chars] …`)
    assert.ok(summary.length <= maxResultChars)
  }
})

test('an unavailable spill store leaves the retained preview and loss notice intact', async () => {
  const ctx = { get: () => ({ saveText: async () => { throw new Error('Disk full') } }) }
  const summary = await limitOutput(ctx, config, 'start' + 'x'.repeat(1000) + 'end', {
    owner: 'parent', id: 'job', mixed: true, lost: true,
  })
  assert.match(summary, /^start[\s\S]*end\nSome output was dropped\. The full output file is unavailable\.$/)
  assert.ok(summary.length <= config.maxResultChars)
})

for (const lost of [false, true]) {
  test(`a stdout spill does not hide stderr when the registry read is ${lost ? 'lossy' : 'complete'}`, async t => {
    const { ctx, agent } = await withSpillStore(t)
    const stdout = 'A'.repeat(80 * 1024)
    const stderr = 'B'.repeat(20 * 1024)
    const id = ctx.jobs.start({
      kind: 'async-command', label: 'Mixed streams', attached: true, owner: agent.id,
      output: [
        { channel: 'stdout', read: offset => ({
          text: stdout.slice(offset || (lost ? 16000 : 0)), lossy: !offset && lost,
          spillPath: 'stdout.txt', nextOffset: stdout.length,
        }) },
        { channel: 'stderr', read: offset => ({
          text: stderr.slice(offset), lossy: false, nextOffset: stderr.length,
        }) },
      ],
      run: () => ({ done: Promise.resolve({ status: 'completed', exitCode: 0 }), cancel() {} }),
    })
    const job = await ctx.jobs.wait(id, 1000, agent.id)
    const result = await readResult(ctx, job, config)
    assert.ok(result.length <= config.maxResultChars)
    assert.equal(result.includes('spillPath: stdout.txt'), lost)
    assert.equal(result.includes(translate('en', 'wait.full')), !lost)
    assert.equal(result.includes(translate('en', 'wait.fragments')), lost)
    const path = result.split('\n').at(-2).split(': ').at(-1)
    assert.equal(await readFile(path, 'utf8'), stdout.slice(lost ? 16000 : 0) + '\n[stderr]\n' + stderr)
  })
}

test('an incomplete stream references the producer file without writing a partial copy', async () => {
  const ctx = { jobs: { read: () => ({ chunks: [{ text: 'retained tail', gapBefore: true }] }) } }
  const job = { id: 'test', owner: 'parent', output: { spillPaths: ['stdout.txt'] }, exitCode: 0 }
  const summary = await readResult(ctx, job, { ...config, agentLang: 'zh' })
  assert.match(summary, /retained tail\n部分输出已丢失。.*部分输出。\nspillPath: stdout.txt/)
  assert.doesNotMatch(summary, /完整输出文件/)
})
