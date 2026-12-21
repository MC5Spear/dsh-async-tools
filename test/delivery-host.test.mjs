import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'
import { DEFAULTS } from '../lib/config.js'

const test = await hostTestFor('../lib/delivery.js', '@deepseek-ai/dsh-jobs-local', '@deepseek-ai/dsh-tool-jobs')

async function host(t, { native = true, adopted = true, maxResultChars = 80, inlineOutputBytes = 0, scoped = false } = {}) {
  const { Context } = await import('@deepseek-ai/cordis')
  const { createDeliveryLedger } = await import('../lib/delivery.js')
  const { hasNativeJobNotices } = await import('../lib/delivery-notice.js')
  const { getSharedBag } = await import('../lib/shared.js')
  const { markAgentLoopRequest } = await import('@deepseek-ai/dsh-llm')
  const toolJobs = await import('@deepseek-ai/dsh-tool-jobs')
  const { LocalJobRegistry } = await import('@deepseek-ai/dsh-jobs-local')
  const ctx = new Context()
  const jobs = new LocalJobRegistry(ctx, { maxConcurrentJobsPerOwner: 10, retainBytes: 262144, settledRetainBytes: 128, pumpPollMs: 25 })
  const queue = []
  const tools = new Map()
  let wakes = 0
  const agent = { id: 'owner', status: 'idle', ctx, session: { append() {} }, inbox: {
    nextStep: queue, nextTurn: [], remove(id) {
      const i = queue.findIndex(m => m.id === id)
      if (i < 0) return false
      queue.splice(i, 1)
      return true
    }, replace(id, message) {
      const i = queue.findIndex(m => m.id === id)
      if (i < 0) return false
      queue[i] = message
      ctx.emit('agent/inbox/inserted', { agent, message })
      return true
    },
  }, inject(message) { queue.push(message); ctx.emit('agent/inbox/inserted', { agent, message }) },
  followup(message) { wakes++; this.inject(message) } }
  ctx.provide('agents', { get: id => id === agent.id ? agent : undefined })
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder() { return 0 } })
  const shared = getSharedBag(ctx)
  let preset, scope, service
  if (scoped) {
    const { ToolsService } = await import('@deepseek-ai/dsh-tools')
    const { createScope } = await import('@deepseek-ai/dsh-scope')
    const parent = {}
    service = await ctx.plugin(ToolsService)
    preset = createScope(ctx, parent)
    scope = createScope(ctx, agent, { parent })
    agent.ctx = scope.ctx
    await preset.ctx.plugin(await import('@deepseek-ai/dsh-tool-registry-native'), {})
  } else {
    ctx.provide('tools', { register(tool) { tools.set(tool.name, tool) } })
    shared.isAdoptedOwner = () => adopted
  }
  const settings = { ...DEFAULTS, maxResultChars, agentLang: 'en' }
  let ledger, child
  const plugin = await ctx.inject(['jobs'], c => {
    child = c
    ledger = shared.delivery = createDeliveryLedger({ ctx: c, settingsState: { get: () => settings }, shared })
    ledger.attach()
    c.jobs.attachController('test')
  })
  const nativePlugin = native && await (preset?.ctx ?? ctx).plugin(toolJobs, { completionDelivery: 'quiet', inlineOutputBytes })
  t.after(async () => {
    shared.guidance?.dispose()
    ledger?.dispose()
    if (native) await nativePlugin.dispose()
    await plugin.dispose()
    await scope?.dispose(); await preset?.dispose(); await service?.dispose()
  })
  assert.equal(hasNativeJobNotices(child, agent), native)
  const step = () => {
    const messages = queue.splice(0)
    for (const message of messages) ctx.emit('agent/inbox/claimed', { agent, message })
    ctx.emit('session/event', agent, { type: 'step/start' })
    for (const data of messages) ctx.emit('session/event', agent, { type: 'user/message', data })
    ctx.emit('llm/stream', markAgentLoopRequest({ sessionId: agent.id, messages }), () => {})
    return messages
  }
  const start = async (body, cap, owned = false) => {
    const id = jobs.start({ owner: agent.id, kind: 'demo', label: 'test', outputLimitBytes: cap, run(handle) {
      const start = () => ({ done: Promise.resolve({ status: 'completed', result: body }), cancel() {} })
      return owned ? ledger.producer(agent, handle, start) : start()
    } })
    if (owned) ledger.firstReturn(agent, id, 'first')
    await new Promise(resolve => setImmediate(resolve))
    return id
  }
  return { queue, agent, ctx, jobs, start, step, wakes: () => wakes, settings, shared, ledger, tools, preset }
}

test('only the plugin workflow switch preserves delivery; independent masks and root changes restore native notices and reads', async t => {
  const { apply } = await import('../lib/index.js')
  const { createGuidanceEngine } = await import('../lib/guidance.js')
  const { ToolStep } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { getDshRuntimeVersion } = await import('@deepseek-ai/dsh-app-boot')
  const h = await host(t, { scoped: true })
  const { agent, preset, shared, ctx, settings } = h
  const tools = agent.ctx.get('tools')
  for (const toolName of ['async_wait', 'async_workflow']) await preset.ctx.plugin(child => apply(child, { toolName }))
  preset.ctx.get('tools').register({ name: 'wait_agent', description: 'wait',
    parameters: { type: 'object', properties: {} }, output: { schema: { type: 'string' }, render: () => [] }, execute: async () => '' })
  const workflow = tools.get('async_workflow', agent)
  const output = tools.get('job_output', agent)
  const wait = tools.get('wait_agent', agent)
  assert.ok(workflow && output && wait)
  settings.boundPresets = ['demo']
  const selection = { asyncWorkflow: false }
  settings.guidanceAndTools = { enabled: true, presets: { demo: { guidance: [], tools: selection } } }
  const guidance = shared.guidance = createGuidanceEngine({ ctx, settingsState: { get: () => settings }, presetOf: () => 'demo' })
  guidance.attach()
  guidance.refreshAgent(agent)
  assert.equal(tools.get('job_output', agent), undefined)
  selection.asyncWorkflow = true
  guidance.refreshAll()
  const check = async (adopted, label, canWait = true) => {
    const step = ToolStep.capture(tools, agent)
    const exposed = tools.getAll(agent)
    assert.equal(!!tools.get('async_wait', agent), canWait, label)
    assert.equal(exposed.some(tool => tool.name === 'async_wait'), canWait, label)
    assert.equal(tools.get('async_workflow', agent), undefined, label)
    assert.ok(!step.declares(workflow), label)
    for (const original of [output, wait]) {
      assert.equal(tools.get(original.name, agent), adopted ? undefined : original, label)
      assert.equal(exposed.includes(original), !adopted, label)
      assert.equal(step.declares(original), !adopted, label)
    }
    const id = await h.start(label)
    assert.equal(h.queue.length, 1, label)
    const [message] = h.step()
    const body = message.content[0].text
    assert.ok(body.includes(id), label)
    assert.equal(h.wakes(), 0)
    if (adopted) {
      assert.equal(body.split(label).length, 2, body)
      assert.doesNotMatch(body, /job_output/)
      assert.deepEqual(message.source.jobIds, [id])
    } else {
      assert.equal(message.source.kind, 'tool-jobs')
      assert.ok(!body.includes(label))
      const read = await tools.execute({ agent, signal: new AbortController().signal, toolStep: step,
        calls: [{ type: 'tool-call', id: `read-${id}`, name: 'job_output', arguments: JSON.stringify({ job_id: id }) }] })
      assert.equal(read.results[0].result.value.text, label)
    }
    assert.equal(h.queue.length, 0)
  }
  await check(true, 'SWITCH_ONLY')
  const lift = tools.restrict({ deny: ['async_workflow'] })
  await check(false, 'AGENT_RESTRICTED')
  await lift()
  await check(true, 'RESTRICTION_REMOVED')
  const restoreWait = tools.restrict({ deny: ['async_wait'] })
  await check(false, 'WAIT_RESTRICTED', false)
  await restoreWait()
  await check(true, 'WAIT_RESTORED')
  if (['0.3.0-rc.3', '0.3.0-rc.4'].includes(getDshRuntimeVersion())) {
    const native = await import('@deepseek-ai/dsh-tool-registry-native')
    const allow = ['job_output', 'wait_agent', 'async_wait']
    const narrower = await agent.ctx.plugin(native, { allow })
    await check(false, 'CLOSER_ROOT')
    await narrower.dispose()
    await agent.ctx.plugin(native, { allow: [...allow, 'async_workflow'] })
    await check(true, 'ROOT_RESTORED')
  }
})

for (const kind of ['command', 'workflow']) test(`standalone ${kind} retains eleven results through real positive inline settlement`, async t => {
  const h = await host(t, { adopted: false, inlineOutputBytes: 2048, maxResultChars: 96 })
  const { createRunTool } = await import('../lib/jobs.js')
  const { createWorkflowTool } = await import('../lib/workflow.js')
  const { getSharedBag } = await import('../lib/shared.js')
  let finish, body
  const streams = { stdout: { readFrom: n => ({ text: body.slice(n), nextOffset: body.length, lossy: false }) },
    stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } }
  const ctx = {
    on: h.ctx.on.bind(h.ctx), jobs: h.jobs, get(name) { return this[name] },
    workingDirectory: { ensure: () => process.cwd() }, shellEnv: { collect: () => ({}) },
    shell: { resolve: arg => arg, execute: () => ({ observed: streams, exitCode: 0, done: new Promise(resolve => { finish = resolve }) }) },
    workflowEngine: { start: ({ meta }) => ({ id: 'w', meta, dispose() {}, result: new Promise(resolve => { finish = resolve }) }) },
  }
  Object.assign(getSharedBag(ctx), h.shared)
  const config = { settings: { ...h.settings, minYieldMs: 5, defaultYieldMs: 5 }, agentLang: 'en' }
  const tool = kind === 'command' ? createRunTool(ctx, config) : createWorkflowTool(ctx, config)
  const ids = new Map()
  for (let i = 0; i < 11; i++) {
    body = ''
    const args = kind === 'command' ? { command: 'sample', description: 'test' } : { script: 'return 42', meta: { name: 'demo', description: 'test' } }
    const out = await tool.execute(args, { agent: h.agent, callId: `c${i}`, signal: new AbortController().signal })
    assert.equal(out.status, 'running')
    assert.equal(h.jobs.get(out.job_id, h.agent.id).outputLimitBytes, undefined)
    ids.set(out.job_id, 0)
    body = 'Ω'.repeat(251)
    finish({ stopReason: 'completed', value: body })
    await new Promise(resolve => setImmediate(resolve))
  }
  for (let i = 0; i < 85 && h.queue.length; i++) {
    for (const message of h.step()) {
      if (message.source.kind === 'tool-jobs') continue
      for (const item of message.source.entries) {
        assert.doesNotMatch(item.text, /async_wait|job_output/)
        ids.set(item.jobId, ids.get(item.jobId) + (item.text.match(/Ω/g) ?? []).length)
      }
    }
  }
  assert.equal(ids.size, 11)
  for (const count of ids.values()) assert.equal(count, 251)
})

test('real Cordis subscriptions preserve quiet native delivery and replace a full ID notice in place', async t => {
  const h = await host(t)
  const id = await h.start('payload')
  assert.equal(h.wakes(), 0)
  assert.equal(h.queue.length, 1)
  assert.ok(h.queue[0].content[0].text.includes(id))
  assert.match(h.queue[0].content[0].text, /payload/)
  assert.doesNotMatch(h.queue[0].content[0].text, /job_output/)
  h.step()
  assert.equal(h.ledger.readyCount(h.agent.id), 0)
})

for (const named of [false, true]) test(`a failed background capture keeps its native ID and supports ${named ? 'named' : 'untargeted'} retry`, async t => {
  const h = await host(t, { maxResultChars: 200 })
  const { createWaitTool } = await import('../lib/wait.js')
  const tool = createWaitTool(h.ctx, { agentLang: 'en', settings: h.settings })
  const read = h.jobs.read.bind(h.jobs)
  let reads = 0
  h.jobs.read = (...args) => {
    if (++reads === 1) throw Error('temporary capture failure')
    return read(...args)
  }
  const id = h.jobs.start({ owner: h.agent.id, kind: 'async-command', label: 'read failure', run() {
    return { cancel() {}, done: Promise.resolve({ status: 'failed', exitCode: 3, detail: 'exit code: 3', result: 'FINAL' }) }
  } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.queue.length, 1)
  const notice = h.step()[0].content[0].text
  assert.equal(notice.split(id).length, 2)
  assert.match(notice, /Failed[\s\S]*exited with code 3[\s\S]*Couldn’t read[\s\S]*async_wait[\s\S]*wait_ms=0/)
  assert.doesNotMatch(notice, /job_output|No output|FINAL/)
  const targets = named ? [{ kind: 'job', id }] : []
  const recovered = await tool.execute({ wait_ms: 0, targets }, { agent: h.agent, callId: 'retry' })
  assert.equal(recovered.text.split('FINAL').length, 2)
  assert.equal(recovered.text.split(id).length, 2)
  assert.equal(reads, 2)
  assert.equal(h.queue.length, 0)
  const again = await tool.execute({ wait_ms: 0, targets }, { agent: h.agent, callId: 'again' })
  assert.doesNotMatch(again.text, /FINAL|Couldn’t read/)
  assert.equal(reads, 2)
})

test('real native short notices are kept; owner gets one separately attributed result without waking', async t => {
  const h = await host(t)
  const id = await h.start('tiny-cap', 1)
  assert.equal(h.wakes(), 0)
  assert.equal(h.queue.length, 2)
  assert.equal(h.queue[0].content[0].text, 'j')
  assert.ok(h.queue[1].content[0].text.includes(id))
  assert.match(h.queue[1].content[0].text, /tiny-cap/)
})

test('without native tool-jobs an idle owner receives one followup', async t => {
  const h = await host(t, { native: false })
  await h.start('standalone')
  assert.equal(h.wakes(), 1)
  assert.equal(h.queue.length, 1)
  assert.match(h.queue[0].content[0].text, /standalone/)
})

test('real positive inline host cannot consume an eleventh standalone final result first', async t => {
  const h = await host(t, { adopted: false, inlineOutputBytes: 2048, maxResultChars: 5 })
  await h.start('external')
  assert.equal(h.queue.length, 1)
  assert.match(h.queue.shift().content[0].text, /external/)
  const ids = []
  for (let i = 0; i < 11; i++) ids.push(await h.start('ABCDEFGHIJK', undefined, true))
  assert.equal(h.wakes(), 0)
  const received = new Map(ids.map(id => [id, []]))
  for (let i = 0; i < 60 && h.queue.length; i++) {
    for (const m of h.step()) {
      if (m.source.kind === 'tool-jobs') continue
      assert.doesNotMatch(m.content[0].text, /async_wait|job_output/)
      for (const entry of m.source.entries) received.get(entry.jobId).push(...entry.text.split('\n').filter(line => /^[A-K]+$/.test(line)))
    }
  }
  for (const fragments of received.values()) {
    const joined = fragments.join('')
    assert.equal(joined.length, 11)
    assert.equal(joined.replace('K', ''), 'ABCDEFGHIJ')
    assert.ok(joined.includes('K'))
  }
})

async function workflowFixture(t, maxResultChars, background = false) {
  const h = await host(t, { maxResultChars })
  const { createWorkflowTool } = await import('../lib/workflow.js')
  const { getSharedBag } = await import('../lib/shared.js')
  let finish
  const ctx = {
    on: h.ctx.on.bind(h.ctx), jobs: h.jobs, get(name) { return this[name] },
    workflowEngine: { start: ({ meta }) => ({ id: 'w', meta, dispose() {}, result: new Promise(resolve => { finish = resolve }) }) },
  }
  Object.assign(getSharedBag(ctx), h.shared)
  const config = { settings: { ...h.settings, minYieldMs: 1, defaultYieldMs: background ? 5 : 2000 }, agentLang: 'en', workflowProgressLog: true }
  const tool = createWorkflowTool(ctx, config)
  const response = tool.execute({ script: 'return 42', meta: { name: 'demo', description: 'test' } }, { agent: h.agent, callId: 'workflow', signal: new AbortController().signal })
  if (background) assert.equal((await response).status, 'running')
  h.ctx.emit('workflow/log', { id: 'w' }, 'PROGRESS')
  return { ...h, response, finish }
}

test('a workflow final value larger than the host ring is delivered once, without first-wait progress', async t => {
  const h = await workflowFixture(t, 1000000)
  h.finish({ stopReason: 'completed', value: '!'.repeat(262160) })
  const out = await h.response
  assert.equal(out.text.match(/!/g).length, 262160)
  assert.doesNotMatch(out.text, /PROGRESS|output was lost/)
})

test('enabled background progress is visible and long workflow errors continue within the batch limit', async t => {
  const h = await workflowFixture(t, 500, true)
  h.finish({ stopReason: 'error', error: 'Ω'.repeat(2200) })
  await new Promise(resolve => setImmediate(resolve))
  const first = h.step()[0].content[0].text
  assert.match(first, /PROGRESS/)
  let total = first.match(/Ω/g).length
  assert.ok(total < 500)
  for (let i = 0; i < 6 && h.ledger.readyCount(h.agent.id); i++) {
    const { deliveries } = h.ledger.collectReady(h.agent, { untargeted: true, callId: `w${i}` })
    const text = deliveries[0].text
    const count = text.match(/Ω/g).length
    assert.ok(count <= 500)
    total += count
    const { createToolResultMessage, markAgentLoopRequest } = await import('@deepseek-ai/dsh-llm')
    const message = createToolResultMessage({ callId: `w${i}`, isError: false, content: [{ type: 'text', text }] })
    h.ctx.emit('session/event', h.agent, { type: 'tool/result', data: { message } })
    h.ctx.emit('session/event', h.agent, { type: 'step/start' })
    h.ctx.emit('llm/stream', markAgentLoopRequest({ sessionId: h.agent.id, messages: [message] }), () => {})
  }
  assert.equal(total, 2200)
})

async function readRemainder(h, id, initial) {
  const { createWaitTool } = await import('../lib/wait.js')
  const { createToolResultMessage, markAgentLoopRequest } = await import('@deepseek-ai/dsh-llm')
  const wait = createWaitTool(h.ctx, { settings: h.settings, agentLang: 'en' })
  const pages = [initial]
  const commit = (callId, text) => {
    const message = createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text }] })
    h.ctx.emit('session/event', h.agent, { type: 'tool/result', data: { message } })
    h.ctx.emit('session/event', h.agent, { type: 'step/start' })
    h.ctx.emit('llm/stream', markAgentLoopRequest({ sessionId: h.agent.id, messages: [message] }), () => {})
  }
  commit('first', initial)
  for (let i = 0; i < 15 && h.ledger.readyCount(h.agent.id); i++) {
    const callId = `retry-${i}`
    const response = await wait.execute({ wait_ms: 0, targets: [{ kind: 'job', id }] }, { agent: h.agent, callId })
    assert.equal(response.deliveries.length, 1, response.text)
    assert.ok(h.ledger.batchOf(h.agent.id).notes <= 2000)
    assert.ok(h.ledger.batchOf(h.agent.id).spills <= 2000)
    pages.push(response.text)
    commit(callId, response.text)
  }
  assert.equal(h.ledger.readyCount(h.agent.id), 0)
  return pages
}

for (const status of ['failed', 'killed', 'completed']) test(`external ${status} detail larger than the note quota remains pageable`, async t => {
  const h = await host(t, { maxResultChars: 300 })
  const id = h.jobs.start({ kind: 'terminal', label: 'session', owner: h.agent.id, run(handle) {
    handle.append('PROOF')
    return { cancel() {}, done: Promise.resolve({ status, detail: 'FAILURE-' + 'Ω'.repeat(2200) }) }
  } })
  await new Promise(resolve => setImmediate(resolve))
  const first = h.step()[0].content[0].text
  assert.match(first, /PROOF\nFAILURE-/)
  assert.doesNotMatch(first, /job_output/)
  const pages = await readRemainder(h, id, first)
  assert.ok(pages.length > 2)
  assert.equal(pages.join('').match(/Ω/g).length, 2200)
})

test('the only completion detail on an external terminal survives replacement once', async t => {
  const h = await host(t)
  h.jobs.start({ kind: 'terminal', label: 'session', owner: h.agent.id, run() {
    return { cancel() {}, done: Promise.resolve({ status: 'completed', detail: 'session exited: 17' }) }
  } })
  await new Promise(resolve => setImmediate(resolve))
  const first = h.step()[0]?.content[0]?.text ?? ''
  // With terminal-status facts the outcome line follows the status line; the
  // external detail is diagnostic and not repeated.
  assert.equal((first.match(/session exited: 17/g) ?? []).length, 1, first)
})

test('long shell startup failure remains readable through first wait and zero waits', async t => {
  const h = await host(t, { maxResultChars: 300 })
  const { createRunTool } = await import('../lib/jobs.js')
  const { getSharedBag } = await import('../lib/shared.js')
  const ctx = { jobs: h.jobs, get(name) { return this[name] }, on: h.ctx.on.bind(h.ctx),
    workingDirectory: { ensure: () => process.cwd() }, shellEnv: { collect: () => ({}) },
    shell: { resolve: req => req, execute: async () => { throw Error('Ω'.repeat(2200)) } } }
  Object.assign(getSharedBag(ctx), h.shared)
  const tool = createRunTool(ctx, { settings: h.settings, agentLang: 'en' })
  const out = await tool.execute({ command: 'test', description: 'fail' }, { agent: h.agent, callId: 'first' })
  assert.equal(out.status, 'failed')
  const pages = await readRemainder(h, out.job_id, out.text)
  const view = h.jobs.get(out.job_id, h.agent.id)
  assert.equal(view?.status, 'failed')
  // A long startup failure stays readable through the first wait and pageable
  // zero waits: the real error is the pageable failed detail, whole.
  assert.equal(view.detail.includes('Ω'), true)
  assert.equal(view.detail.match(/Ω/g)?.length ?? 0, 2200)
  assert.equal(pages.join('').match(/Ω/g)?.length ?? 0, 2200)
})

test('a single oversized spill path is reported in contiguous numbered parts, not a perpetual deferral', async t => {
  const h = await host(t)
  const path = 'root/' + 'Ω'.repeat(4220) + '/tail'
  const id = h.jobs.start({ kind: 'terminal', label: 'session', owner: h.agent.id,
    output: [{ channel: 'stdout', read: () => ({ text: '', nextOffset: 0, lossy: false, spillPath: path }) }],
    run() { return { cancel() {}, done: Promise.resolve({ status: 'completed' }) } } })
  await new Promise(resolve => setImmediate(resolve))
  const pages = await readRemainder(h, id, h.step()[0].content[0].text)
  assert.equal(pages.length, 3)
  const pieces = pages.map(body => {
    assert.match(body, /Reported output location: This part: characters/)
    return body.split('\n').find(line => line.includes('Ω'))
  })
  assert.equal(pieces.join(''), path)
})

for (const timing of ['before untargeted collection', 'during wait', 'during initial query']) {
  test(`registry stopping ${timing} advances a snapshot without waking or re-reading`, async t => {
    const h = await host(t, { maxResultChars: 8 })
    const { createWaitTool } = await import('../lib/wait.js')
    const { createToolResultMessage, markAgentLoopRequest } = await import('@deepseek-ai/dsh-llm')
    const tool = createWaitTool(h.ctx, { agentLang: 'en', settings: { ...h.settings, pollIntervalMs: 500, minWaitMs: 1 } })
    const { promise: done, resolve: finish } = Promise.withResolvers()
    const id = h.jobs.start({ owner: h.agent.id, kind: 'demo', label: 'delayed stop', run(handle) {
      handle.append('ABCmiddleYZ')
      return { done, cancel() {} }
    } })
    const targets = [{ kind: 'job', id }]
    const execute = (args, callId) => tool.execute(args, { agent: h.agent, callId })
    const duringQuery = timing === 'during initial query'
    if (!duringQuery) {
      const first = await execute({ wait_ms: 0, targets }, 'first')
      assert.match(first.text, /ABC\n…\nYZ/)
      const message = createToolResultMessage({ callId: 'first', isError: false, content: [{ type: 'text', text: first.text }] })
      h.ctx.emit('session/event', h.agent, { type: 'tool/result', data: { message } })
      h.ctx.emit('session/event', h.agent, { type: 'step/start' })
      h.ctx.emit('llm/stream', markAgentLoopRequest({ sessionId: h.agent.id, messages: [message] }), () => {})
    }
    const get = h.jobs.get.bind(h.jobs)
    const list = h.jobs.list.bind(h.jobs)
    const read = h.jobs.read.bind(h.jobs)
    let gets = 0, lists = 0, reads = 0
    h.jobs.get = (...args) => {
      gets++
      const old = get(...args)
      if (duringQuery) h.jobs.kill(id, h.agent.id)
      return old
    }
    h.jobs.list = (...args) => { lists++; return list(...args) }
    h.jobs.read = (...args) => { reads++; return read(...args) }
    const early = timing === 'before untargeted collection'
    if (early) h.jobs.kill(id, h.agent.id)
    const timer = timing === 'during wait' && setTimeout(() => h.jobs.kill(id, h.agent.id), 10)
    try {
      const out = await execute({ wait_ms: 70, ...(early ? {} : { targets }) }, 'next')
      assert.equal(get(id, h.agent.id).status, 'stopping')
      assert.equal(out.reason, early ? 'message' : 'budget')
      if (!early) assert.equal(out.targets[0].state, 'stopping')
      if (!duringQuery) {
        assert.equal(out.deliveries[0].status, 'stopping')
        assert.match(out.text, /middle/)
      }
      assert.match(out.text, /Stopping/)
      assert.doesNotMatch(out.text, /Running/)
      assert.deepEqual({ gets, lists, reads }, { gets: early ? 0 : 1, lists: 0, reads: 0 })
    } finally {
      clearTimeout(timer)
      finish({ status: 'killed' })
      await new Promise(resolve => setImmediate(resolve))
    }
  })
}

for (const kind of ['command', 'workflow']) test(`${kind} first wait interrupted after real stopping event is not running`, async t => {
  const h = await host(t)
  const { createRunTool } = await import('../lib/jobs.js')
  const { createWorkflowTool } = await import('../lib/workflow.js')
  const { getSharedBag } = await import('../lib/shared.js')
  const { promise: done, resolve: finish } = Promise.withResolvers()
  const ctx = {
    jobs: h.jobs, on: h.ctx.on.bind(h.ctx), get(name) { return this[name] },
    workingDirectory: { ensure: () => process.cwd() }, shellEnv: { collect: () => ({}) },
    shell: { resolve: arg => arg, execute: () => ({ done, exitCode: 17, status: 'killed', kill() {} }) },
    workflowEngine: { start: ({ meta }) => ({ id: 'wf', meta, dispose() {}, result: done }) },
  }
  Object.assign(getSharedBag(ctx), h.shared)
  const config = { settings: { ...h.settings, defaultYieldMs: 2000 }, agentLang: 'en' }
  const tool = kind === 'command' ? createRunTool(ctx, config) : createWorkflowTool(ctx, config)
  const args = kind === 'command' ? { command: 'sample', description: 'test' } : { script: 'return 42', meta: { name: 'demo', description: 'test' } }
  const pending = tool.execute(args, { agent: h.agent, callId: 'first', signal: new AbortController().signal })
  await new Promise(resolve => setImmediate(resolve))
  const id = h.jobs.list(h.agent.id)[0].id
  try {
    h.jobs.kill(id, h.agent.id)
    h.agent.inject({ id: 'interrupt', source: { kind: 'user' } })
    const out = await pending
    assert.equal(h.jobs.get(id, h.agent.id).status, 'stopping')
    assert.equal(out.reason, 'user-steer')
    assert.equal(out.status, 'stopping')
    assert.match(out.text, /Stopping/)
    assert.doesNotMatch(out.text, /Running/)
  } finally {
    finish({ stopReason: 'cancelled' })
    await new Promise(resolve => setImmediate(resolve))
  }
})

test('real job_list keeps failed status and the exit-code detail for a workflow job', async t => {
  const h = await host(t)
  const list = h.tools.get('job_list')
  assert.ok(list, [...h.tools.keys()].join(','))
  h.jobs.start({
    owner: h.agent.id, kind: 'workflow', label: 'R5', outputLimitBytes: 4096,
    run() {
      return { done: Promise.resolve({ status: 'failed', detail: 'exit code: 3', exitCode: 3 }), cancel() {} }
    },
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  const rows = await list.execute({}, { agent: h.agent })
  const row = rows.find(item => item.label === 'R5')
  assert.ok(row, JSON.stringify(rows))
  assert.equal(row.kind, 'workflow')
  assert.equal(row.status, 'failed')
  assert.equal(row.detail, 'exit code: 3')
  // job_list deliberately omits the exitCode field; the detail carries it.
  assert.equal('exitCode' in row, false)
})
