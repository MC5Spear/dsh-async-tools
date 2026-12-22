import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'
import { DEFAULTS } from '../lib/config.js'

const test = await hostTestFor('../lib/delivery.js', '@deepseek-ai/dsh-tool-registry-ptc', '@deepseek-ai/dsh-jobs-local')

async function fixture(t) {
  const { Context } = await import('@deepseek-ai/cordis')
  const { LocalJobRegistry } = await import('@deepseek-ai/dsh-jobs-local')
  const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
  const { ToolsService } = await import('@deepseek-ai/dsh-tools')
  const { ToolStep, executeToolBatch, ToolExecutionPipeline } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { markAgentLoopRequest, projectImagesForTextModel } = await import('@deepseek-ai/dsh-llm')
  const { createDeliveryLedger } = await import('../lib/delivery.js')
  const { createRunTool } = await import('../lib/jobs.js')
  const { createWaitTool } = await import('../lib/wait.js')
  const { createWorkflowTool } = await import('../lib/workflow.js')
  const { getSharedBag } = await import('../lib/shared.js')
  const ctx = new Context()
  const events = [], messages = []
  const session = { id: 'owner', append(type, data, meta) {
    const event = { seq: events.length, type, data, ...meta }
    events.push(event)
    ctx.emit('session/event', session, event)
    return event
  } }
  const agent = { id: session.id, ctx, session, status: 'running', inbox: { nextStep: [], nextTurn: [] } }
  ctx.provide('agents', { get: id => id === agent.id ? agent : undefined })
  ctx.provide('workingDirectory', { ensure: () => process.cwd() })
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder() { return 0 } })
  new ToolsService(ctx)
  new LocalJobRegistry(ctx, { maxConcurrentJobsPerOwner: 10, retainBytes: 262144, settledRetainBytes: 128, pumpPollMs: 25 })
  let mode, step = 0, child, second, abort, liveId, append
  const done = Promise.withResolvers()
  const runtime = { language: 'typescript', resolve: spec => ({ ...spec, timeoutMs: null }), release() {}, async run(spec) {
    const api = spec.bindings[0].functions
    if (mode.startsWith('live')) {
      if (!liveId) {
        liveId = ctx.jobs.start({ owner: agent.id, kind: 'stream', label: 'sample', run(handle) {
          append = text => handle.append(text)
          return { done: done.promise, cancel() {} }
        } })
      }
      if (mode !== 'live-empty') append(`PAYLOAD-${step}`)
      child = await api.async_wait({ wait_ms: 0, targets: [{ kind: 'job', id: liveId }] })
      if (mode === 'live-field') return { output: [{ type: 'text', text: child.value.targets[0].state + '\n' }] }
    } else if (mode === 'workflow') child = await api.async_workflow({ script: 'return 1', meta: { name: 'test', description: 'sample' } })
    else if (mode === 'wait') child = await api.async_wait({ wait_ms: 0, targets: [{ kind: 'job', id: child.value.job_id }] })
    else child = await api.async_run({ command: `PAYLOAD-${step}`, description: 'sample' })
    if (mode === 'cancel') abort.abort()
    const text = child.text + '\n'
    if (mode === 'duplicate') return { output: [text, text].map(text => ({ type: 'text', text })) }
    if (mode === 'pair' || mode === 'reverse' || mode === 'partial') {
      second = await api.async_run({ command: 'SECOND', description: 'second' })
      const logs = [text, second.text + '\n']
      if (mode === 'reverse') logs.reverse()
      if (mode === 'partial') logs.pop()
      return { output: logs.map(text => ({ type: 'text', text })) }
    }
    if (mode === 'field') return { output: [{ type: 'text', text: child.value.status + '\n' }] }
    if (mode.startsWith('image')) return { output: [
      { type: 'text', text: 'intro\n' },
      { type: 'image', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', width: 1, height: 1, byteLength: 32 } },
      { type: 'text', text },
    ] }
    if (mode === 'silent') return { output: [] }
    if (mode === 'truncated') return { output: [{ type: 'text', text: text.slice(0, 8) }], outputTruncated: true }
    return { output: [{ type: 'text', text: mode === 'rewrite' ? 'other ' + text : text }] }
  } }
  const root = new PtcToolRegistry(ctx, { name: 'run_code', runtime })
  ctx.tools.setRoot(root)
  const settings = { ...DEFAULTS, agentLang: 'en', maxResultChars: 500 }
  const shared = getSharedBag(ctx)
  shared.isAdoptedOwner = () => true
  const ledger = shared.delivery = createDeliveryLedger({ ctx, shared, settingsState: { get: () => settings } })
  ledger.attach()
  ctx.jobs.attachController('test')
  const native = await ctx.plugin(await import('@deepseek-ai/dsh-tool-jobs'), { completionDelivery: 'quiet', inlineOutputBytes: 0 })
  t.after(async () => { ledger.dispose(); await native.dispose() })
  ctx.provide('shellEnv', { collect: () => ({}) })
  ctx.provide('shell', { resolve: req => req, execute({ command }) {
    const stream = text => ({ readFrom: n => ({ text: text.slice(n), nextOffset: text.length, lossy: false }) })
    return { status: 'completed', exitCode: 0, done: Promise.resolve(), observed: { stdout: stream(command), stderr: stream('') } }
  } })
  const config = { settings, agentLang: 'en' }
  ctx.provide('workflowEngine', { start: ({ meta }) => ({ id: `wf-${step}`, meta, dispose() {},
    result: Promise.resolve({ stopReason: 'completed', value: `PAYLOAD-${step}` }) }) })
  ctx.tools.register(createWorkflowTool(ctx, config))
  ctx.tools.register(createRunTool(ctx, config))
  const wait = createWaitTool(ctx, config)
  ctx.tools.register(wait)
  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools)
  const run = async how => {
    mode = how
    abort = new AbortController()
    const calls = [{ name: 'run_code', id: 'reused-root', arguments: JSON.stringify({ code: 'inspect(await tools.async_run(...))', description: 'test' }) }]
    const batch = await executeToolBatch({ calls, log: { turn: 1, step: ++step }, agent, signal: abort.signal,
      toolStep: ToolStep.capture(ctx.tools, agent) }, pipeline)
    const outer = batch.results[0].result
    if (how !== 'cancel') assert.equal(outer.isError, false, JSON.stringify(outer.error))
    const message = events.findLast(e => e.type === 'tool/result').data.message
    if (how !== 'live-empty') assert.ok(events.some(e => e.type === 'tool/ptc-dispatch' && e.data.content[0].text.includes(`PAYLOAD-${how === 'wait' ? step - 1 : step}`)))
    if (how === 'image-text') messages.push(projectImagesForTextModel([message])[0])
    else if (how === 'image-cut') messages.push({ ...message, content: message.content.slice(0, -1) })
    else if (how !== 'omit') messages.push(how === 'projection' ? { ...message, content: [{ type: 'text', text: 'replacement' }] } : message)
    if (how === 'end') session.append('turn/end', { turn: 1 })
    else {
      session.append('step/start', { turn: 1, step: step + 1 })
      ctx.emit('llm/stream', markAgentLoopRequest({ sessionId: agent.id, messages }), () => {})
    }
    return { message, id: child.value.job_id, second: second?.value.job_id }
  }
  const recover = id => wait.execute({ wait_ms: 0, targets: [{ kind: 'job', id }] }, { agent, callId: 'recover' })
  return { run, recover, usage: () => ledger.retentionOf(agent), settings, finish: () => done.resolve({ status: 'completed' }) }
}

test('PTC: one active producer keeps delivering new chunks after status-only inspection', async t => {
  const { run, settings, usage, finish } = await fixture(t)
  try {
    settings.maxResultChars = 10
    for (let i = 1; i <= 12; i++) {
      const out = await run('live-field')
      assert.equal(out.message.content[0].text, 'running\n')
      assert.equal(usage().reads, 0)
    }
    const fresh = await run('live')
    assert.match(fresh.message.content[0].text, /Latest output[\s\S]*PAYLOAD-13/)
    assert.doesNotMatch(fresh.message.content[0].text, /recovery copy/)
    settings.maxResultChars = 500
    const old = await run('live-empty')
    assert.match(old.message.content[0].text, /recovery copy[\s\S]*PAYLOAD-1\b/)
    assert.doesNotMatch(old.message.content[0].text, /Latest output|PAYLOAD-13/)
  } finally { finish(); await new Promise(resolve => setImmediate(resolve)) }
})

test('PTC: status-only programs do not occupy shared reads or confirm unseen output', async t => {
  const { run, recover, usage } = await fixture(t)
  let first, bytes = 0
  for (let i = 1; i <= 15; i++) {
    const out = await run('field')
    first ??= out.id
    assert.equal(out.message.content[0].text, 'completed\n')
    bytes += 1024 + 128 + 2 * `PAYLOAD-${i}`.length
    assert.deepEqual(usage(), { reads: 0, bytes })
  }
  const fresh = await run('inspect')
  assert.match(fresh.message.content[0].text, /PAYLOAD-16/)
  assert.deepEqual(usage(), { reads: 0, bytes })
  assert.match((await recover(first)).text, /recovery copy[\s\S]*PAYLOAD-1\b/)
  assert.deepEqual(usage(), { reads: 0, bytes })
})

for (const mode of ['image', 'image-text', 'image-cut']) test(`PTC: ${mode} checks text separately from the inspected image`, async t => {
  const { run, recover, usage } = await fixture(t)
  const { id, message } = await run(mode)
  assert.deepEqual(message.content.map(block => block.type), ['text', 'image', 'text'])
  assert.match(message.content[2].text, /PAYLOAD-1/)
  assert.equal(usage().bytes > 0, mode === 'image-cut')
  assert.match((await recover(id)).text, mode === 'image-cut' ? /recovery copy[\s\S]*PAYLOAD-1/ : /already been delivered/)
})

test('PTC: eleven fully inspected jobs release ten shared read slots, even with reused call IDs', async t => {
  const { run, recover } = await fixture(t)
  let id
  for (let i = 1; i <= 11; i++) {
    const out = await run('inspect')
    id = out.id
    assert.match(out.message.content[0].text, new RegExp(`PAYLOAD-${i}\\b`))
  }
  assert.match((await recover(id)).text, /already been delivered/)
})

test('PTC: a workflow and a named wait recovery are confirmed through their own outer programs', async t => {
  const { run, recover } = await fixture(t)
  const workflow = await run('workflow')
  assert.match(workflow.message.content[0].text, /PAYLOAD-1/)
  assert.match((await recover(workflow.id)).text, /already been delivered/)
  const missing = await run('silent')
  const wait = await run('wait')
  assert.match(wait.message.content[0].text, /recovery copy[\s\S]*PAYLOAD-2/)
  assert.match((await recover(missing.id)).text, /already been delivered/)
})

for (const how of ['pair', 'partial', 'reverse']) test(`PTC: ${how} verifies each inspection boundary`, async t => {
  const { run, recover } = await fixture(t)
  const { id, second } = await run(how)
  assert.match((await recover(id)).text, how === 'reverse' ? /recovery copy[\s\S]*PAYLOAD-1/ : /already been delivered/)
  assert.match((await recover(second)).text, how === 'pair' ? /already been delivered/ : /recovery copy[\s\S]*SECOND/)
})

for (const how of ['silent', 'truncated', 'cancel', 'rewrite', 'projection', 'omit', 'duplicate', 'end']) test(`PTC: ${how} does not confirm the dispatch log`, async t => {
  const { run, recover } = await fixture(t)
  const { id } = await run(how)
  assert.match((await recover(id)).text, /recovery copy[\s\S]*PAYLOAD-1/)
})

test('completionMessage lists one card line per job, passes note status lines, and keeps the model text', async () => {
  const { completionMessage } = await import('../lib/delivery-notice.js')
  const deliveries = [
    { job_id: 'job-1', label: 'build', status: 'completed', statusLine: 'Job job-1: Finished', text: 'FIRST\nJob job-1: Finished' },
    { job_id: 'job-1', label: 'build', status: 'completed', text: 'SECOND\ncontinues' },
    { job_id: 'job-2', label: '', status: 'failed', statusLine: 'Job job-2: Failed', text: 'THIRD' },
  ]
  const notes = ['NOTE']
  const noteEntries = [{ jobId: 'job-3', status: 'completed', statusLine: 'Job job-3: Finished' }]
  const message = completionMessage('en', deliveries, notes, false, noteEntries)
  const body = 'FIRST\nJob job-1: Finished\nSECOND\ncontinues\nTHIRD\nNOTE'
  // The model input is unchanged; the card metadata is separate from it.
  assert.equal(message.content[0].type, 'text')
  assert.equal(message.content[0].text, body)
  assert.equal(message.source.text, body)
  // A job delivered in several parts is one card line and one ID.
  assert.deepEqual(message.source.jobs.map(job => job.jobId), ['job-1', 'job-2'])
  assert.equal(message.source.jobs[1].label, 'job-2')
  assert.deepEqual(message.source.jobIds, ['job-1', 'job-2'])
  assert.deepEqual(message.source.entries.map(entry => [entry.jobId, entry.label, entry.status]), [
    ['job-1', 'build', 'completed'], ['job-1', 'build', 'completed'], ['job-2', 'job-2', 'failed'],
  ])
  assert.equal(message.source.entries[0].statusLine, 'Job job-1: Finished')
  assert.equal(message.source.entries[1].statusLine, undefined)
  assert.equal(message.source.entries[2].statusLine, 'Job job-2: Failed')
  assert.deepEqual(message.source.noteEntries, [{ jobId: 'job-3', label: 'job-3', status: 'completed', statusLine: 'Job job-3: Finished' }])
})
