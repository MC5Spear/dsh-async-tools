import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { hostTestFor } from './_host-gate.mjs'
import { DEFAULTS } from '../lib/config.js'

const test = await hostTestFor('../lib/delivery.js', '../lib/wait.js')
const target = id => ({ kind: 'job', id })
const child = id => ({ kind: 'agent', id })
const running = id => ({ id, owner: 'owner', status: 'running' })
const completed = id => ({ ...running(id), status: 'completed' })
const result = (job, text) => ({ job, chunks: [{ channel: 'stdout', text }] })
const outcomeCount = (value, code) => {
  const s = typeof value === 'string' ? value : ''
  const en = new RegExp(`exited with code ${code}`, 'g').exec(s)?.length
  const zh = new RegExp(`退出码为 ${code}`, 'g').exec(s)?.length
  return (en ?? 0) + (zh ?? 0)
}
const stuck = () => new Promise(() => {})

test('wait_ms diagnostics precede generic host validation and follow the current language', async () => {
  const { createWaitTool } = await import('../lib/wait.js')
  const view = { settings: DEFAULTS, agentLang: 'en' }
  const tool = createWaitTool({}, view)
  for (const [lang, missing, invalid] of [
    ['en', 'Specify `wait_ms`. Use 0 to check immediately.', '`wait_ms` must be a finite number greater than or equal to 0.'],
    ['zh', '请填写 `wait_ms`。填 0 可立即检查。', '`wait_ms` 必须是大于或等于 0 的有限数值。'],
  ]) {
    view.agentLang = lang
    await assert.rejects(tool.execute({}, {}), e => e.message.includes(missing))
    for (const wait_ms of [null, '0', false, -1, Infinity, NaN]) {
      await assert.rejects(tool.execute({ wait_ms }, {}), e => e.message.includes(invalid))
    }
    await assert.rejects(tool.execute({ wait_ms: 0, targets: false }, {}), /targets/)
  }
})

async function setup(maxResultChars = 10) {
  const { createDeliveryLedger } = await import('../lib/delivery.js')
  const { getSharedBag } = await import('../lib/shared.js')
  const { createWaitTool } = await import('../lib/wait.js')
  const { markAgentLoopRequest, createToolResultMessage } = await import('@deepseek-ai/dsh-llm')
  const events = new EventEmitter()
  const on = (key, fn) => { events.on(key, fn); return () => events.off(key, fn) }
  const inbox = { nextStep: [], nextTurn: [], replace(id, message) {
    for (const q of [this.nextStep, this.nextTurn]) {
      const i = q.findIndex(m => m.id === id)
      if (i >= 0) {
        q[i] = message
        events.emit('agent/inbox/inserted', { agent, message })
        return true
      }
    }
    return false
  }, remove(id) {
    const i = this.nextStep.findIndex(m => m.id === id)
    return i >= 0 && !!this.nextStep.splice(i, 1).length
  } }
  const agent = { id: 'owner', status: 'running', inbox, inject(message) {
    inbox.nextStep.push(message)
    events.emit('agent/inbox/inserted', { agent, message })
  }, ctx: {} }
  const jobs = { events: { subscribe: (_, fn) => on('job', fn) }, list: () => [], get: running,
    read: id => result(completed(id), '1234567890'), wait: stuck }
  const ctx = { on, jobs, agents: { get: id => id === agent.id ? agent : undefined },
    subagents: { listDescendants: () => [] }, get(name) { return this[name] } }
  const shared = getSharedBag(ctx)
  shared.isAdoptedOwner = () => true
  const settings = { ...DEFAULTS, agentLang: 'en', maxResultChars, minWaitMs: 1, pollIntervalMs: 50 }
  const ledger = shared.delivery = createDeliveryLedger({ ctx, shared, settingsState: { get: () => settings } })
  ledger.attach()
  const tool = createWaitTool(ctx, { settings, agentLang: 'en' })
  let n = 0
  const messages = []
  const outputs = new Map()
  const wait = async (targets, wait_ms = 0, signal) => {
    const callId = `w${++n}`
    const value = await tool.execute(targets ? { targets, wait_ms } : { wait_ms }, { agent, signal, callId })
    outputs.set(callId, value.text)
    return value
  }
  const confirm = (callId, isError = false, name = 'async_wait', body = outputs.get(callId)) => {
    const content = [{ type: 'text', text: isError ? 'cancelled' : body }]
    events.emit('tools/result', { name, callId, agent }, { isError, content })
    const message = createToolResultMessage({ callId, content, isError })
    events.emit('session/event', agent, { type: 'tool/result', data: { message } })
    messages.push(message)
  }
  const stream = (input = messages) => events.emit('llm/stream', markAgentLoopRequest({ sessionId: agent.id, messages: input }), () => {})
  const step = (claimed = []) => {
    for (const message of claimed) events.emit('agent/inbox/claimed', { agent, message })
    events.emit('session/event', agent, { type: 'step/start' })
    for (const message of claimed) {
      events.emit('session/event', agent, { type: 'user/message', data: message })
      messages.push(message)
    }
    stream()
  }
  const finished = []
  const settle = (id, notify = true, kind = 'task') => {
    const job = { ...completed(id), kind, label: id }
    finished.push(job)
    jobs.list = () => finished
    events.emit('job', { type: 'settled', job })
    if (notify) agent.inject(notice(job))
    return job
  }
  return { agent, events, jobs, ctx, ledger, wait, confirm, step, settle, stream, messages, shared, settings }
}

test('fresh running increments precede old unconfirmed copies for more than ten reads', async () => {
  const { ledger, agent, jobs, wait, confirm, step, settings } = await setup(4)
  let reads = 0
  jobs.read = id => result(running(id), ++reads <= 15 ? `X${String(reads).padStart(3, '0')}` : '')
  for (let i = 1; i <= 15; i++) {
    const out = await wait([target('live')])
    assert.ok(out.text.includes(`X${String(i).padStart(3, '0')}`), out.text)
    assert.doesNotMatch(out.text, /recovery copy/)
    confirm(`w${i}`, true); step()
  }
  const held = { bytes: 15 * (1152 + 8), reads: 0 }
  assert.deepEqual(ledger.retentionOf(agent), held)
  jobs.list = () => [running('live')]
  assert.doesNotMatch((await wait()).text, /X001|recovery copy/)
  assert.deepEqual(ledger.retentionOf(agent), held)
  settings.maxResultChars = 100
  const old = await wait([target('live')])
  assert.match(old.text, /recovery copy[\s\S]*X001/)
  assert.doesNotMatch(old.text, /Latest output/)
  assert.equal(old.deliveries.length, 10)
  confirm('w17'); step()
  assert.deepEqual(ledger.retentionOf(agent), { bytes: 5 * (1152 + 8), reads: 0 })
  const tail = await wait([target('live')])
  assert.match(tail.text, /X011[\s\S]*X015/)
  assert.doesNotMatch(tail.text, /X001/)
  confirm('w18'); step()
  assert.deepEqual(ledger.retentionOf(agent), { bytes: 0, reads: 0 })
  assert.match((await wait([target('live')])).text, /No new output yet/)
  assert.deepEqual(ledger.retentionOf(agent), { bytes: 0, reads: 0 })
})

test('a first-wait increment survives fresh output, terminal failure and an independent recovery deadline', async () => {
  const { ledger, agent, jobs, wait, confirm, step, settings } = await setup(5)
  const chunks = ['FIRST', 'FRESH', 'FINAL']
  jobs.read = id => result(jobs.get(id), chunks.shift())
  const first = ledger.runningReturn(agent, 'live', 'first', ['running'], true)
  assert.match(first, /FIRST/)
  confirm('first', true, 'async_run'); step()
  assert.equal(ledger.retentionOf(agent).reads, 0)
  const fresh = await wait([target('live')])
  assert.match(fresh.text, /FRESH/)
  assert.doesNotMatch(fresh.text, /FIRST|recovery copy/)
  confirm('w1'); step()
  jobs.get = id => ({ ...completed(id), status: 'failed', exitCode: 3 })
  const end = await wait([target('live')])
  assert.match(end.text, /Failed[\s\S]*FINAL[\s\S]*exited with code 3/)
  assert.doesNotMatch(end.text, /FIRST|FRESH/)
  confirm('w2'); step()
  settings.maxResultChars = 100
  const copy = await wait([target('live')])
  assert.match(copy.text, /Failed[\s\S]*recovery copy[\s\S]*FIRST/)
  assert.doesNotMatch(copy.text, /FRESH|FINAL|Latest output/)
  confirm('w3'); step()
  const again = await wait([target('live')])
  assert.match(again.text, /already been delivered/)
  assert.doesNotMatch(again.text, /FIRST|FRESH|FINAL/)
  assert.equal(chunks.length, 0)
})

test('recovery bytes remain charged through partial acknowledgement and cancellation, then release', async () => {
  const { ledger, agent, jobs, settings, wait, confirm, step } = await setup(100)
  jobs.get = completed
  let reads = 0
  jobs.read = id => { reads++; return result(completed(id), 'abc🚀xyz') }
  await wait([target('x')]); confirm('w1', true); step()
  const held = { bytes: 1024 + 128 + 16, reads: 0 }
  assert.deepEqual(ledger.retentionOf(agent), held)
  settings.maxResultChars = 4
  assert.match((await wait([target('x')])).text, /characters 1–3[\s\S]*abc/)
  confirm('w2'); step()
  assert.deepEqual(ledger.retentionOf(agent), held)
  assert.match((await wait([target('x')])).text, /characters 4–7[\s\S]*🚀xy/)
  confirm('w3', true); step()
  assert.deepEqual(ledger.retentionOf(agent), held)
  settings.maxResultChars = 8
  assert.match((await wait([target('x')])).text, /characters 4–8[\s\S]*🚀xyz/)
  confirm('w4'); step()
  assert.deepEqual(ledger.retentionOf(agent), { bytes: 0, reads: 0 })
  assert.equal(reads, 1)
})

test('a full byte pool and ten occupied reads preserve both kinds of copy and unblock in order', async () => {
  const { RECOVERY_BYTES } = await import('../lib/delivery-recovery.js')
  const { ledger, agent, jobs, wait, confirm, step, events, settings } = await setup(RECOVERY_BYTES)
  const length = (RECOVERY_BYTES - 1152) / 2
  const reads = []
  jobs.get = completed
  jobs.list = () => [completed('deferred')]
  jobs.read = id => {
    reads.push(id)
    return { job: completed(id), chunks: [], result: id === 'big' ? 'B'.repeat(length) : `small-${id}` }
  }
  const first = ledger.firstReturn(agent, 'big', 'big-call', completed('big'))
  assert.ok(first.text.length > length)
  confirm('big-call', true); step()
  assert.deepEqual(ledger.retentionOf(agent), { bytes: RECOVERY_BYTES, reads: 0 })
  settings.maxResultChars = 100
  for (let i = 1; i <= 10; i++) {
    await wait([target(`j${i}`)]); confirm(`w${i}`, true); step()
  }
  assert.deepEqual(ledger.retentionOf(agent), { bytes: RECOVERY_BYTES, reads: 10 })
  assert.match((await wait([target('deferred')])).text, /hasn’t been read yet/)
  assert.equal(reads.length, 11)
  assert.match((await wait([target('big')])).text, /recovery copy[\s\S]*B{100}/)
  confirm('w12', true); step()
  assert.match((await wait([target('j1')])).text, /recovery copy[\s\S]*small-j1/)
  confirm('w13'); step()
  assert.equal(reads.at(-1), 'deferred')
  assert.match((await wait([target('deferred')])).text, /small-deferred/)
  confirm('w14'); step()
  events.emit('job', { type: 'removed', job: completed('big') })
  assert.deepEqual(ledger.retentionOf(agent), { bytes: 9 * (1152 + 16) + 2, reads: 0 })
  ledger.dispose()
  assert.equal(ledger.retentionOf(agent), undefined)
})

test('independent agents retain separate quotas and a recreated owner cannot recover its predecessor', async () => {
  const { agent, ctx, ledger, jobs, events } = await setup(100)
  const peer = { ...agent, id: 'peer' }
  const active = new Map([[agent.id, agent], [peer.id, peer]])
  ctx.agents.get = id => active.get(id)
  jobs.read = (id, owner) => result({ ...completed(id), owner }, `private-${owner}`)
  for (const subject of [agent, peer]) {
    const id = subject.id + '-job'
    const view = { ...completed(id), owner: subject.id }
    const response = ledger.firstReturn(subject, id, 'call', view)
    assert.match(response.text, new RegExp(`private-${subject.id}`))
    events.emit('tools/result', { agent: subject, callId: 'call', name: 'async_run' }, { isError: true, content: [] })
    assert.deepEqual(ledger.retentionOf(subject), { bytes: 1152 + 2 * `private-${subject.id}`.length, reads: 0 })
  }
  const replacement = { ...agent }
  active.set(agent.id, replacement)
  const old = completed('owner-job')
  const response = ledger.collectReady(replacement, { targetJobs: new Set([old.id]), recover: true,
    views: new Map([[old.id, old]]), checkedJobs: new Map([[old.id, old]]) })
  assert.deepEqual(response.deliveries, [])
  assert.equal(ledger.retentionOf(agent), undefined)
  assert.deepEqual(ledger.retentionOf(replacement), { bytes: 0, reads: 0 })
  assert.ok(ledger.retentionOf(peer).bytes > 0)
  ledger.dispose()
})

test('same owner label does not authorize a replacement job or a different owner', async () => {
  const { jobs, agent, ledger, wait, confirm, step, events } = await setup(100)
  jobs.get = id => ({ ...completed(id), startedAt: 1 })
  jobs.read = id => result(jobs.get(id), 'unique-old-text')
  await wait([target('x')]); confirm('w1', true); step()
  jobs.get = id => ({ ...completed(id), startedAt: 2 })
  assert.doesNotMatch((await wait([target('x')])).text, /unique-old-text/)
  jobs.get = id => ({ ...completed(id), owner: 'someone-else' })
  await assert.rejects(wait([target('x')]), { code: 'TARGET_NOT_VISIBLE' })
  events.emit('job', { type: 'removed', job: completed('x') })
  assert.deepEqual(ledger.retentionOf(agent), { bytes: 0, reads: 0 })
  jobs.get = completed
  jobs.read = id => result(completed(id), 'new-text')
  assert.match((await wait([target('x')])).text, /new-text/)
  events.emit('agent/disposed', { agent })
  assert.equal(ledger.retentionOf(agent), undefined)
})

for (const returned of [false, true]) test(`claimed notice at turn end without a request, returned=${returned}`, async () => {
  const { ledger, agent, events, jobs, settle, wait, step } = await setup(100)
  jobs.get = completed
  settle('j')
  const message = agent.inbox.nextStep.shift()
  events.emit('agent/inbox/claimed', { agent, message })
  if (returned) agent.inbox.nextTurn.push(message)
  events.emit('session/event', agent, { type: 'turn/end' })
  const usage = ledger.retentionOf(agent)
  assert.equal(usage.reads, Number(returned))
  assert.equal(usage.bytes > 0, !returned)
  const retry = await wait([target('j')])
  if (!returned) assert.match(retry.text, /recovery copy[\s\S]*1234567890/)
  else {
    assert.doesNotMatch(retry.text, /1234567890|recovery copy/)
    step(agent.inbox.nextTurn.splice(0))
    assert.match((await wait([target('j')])).text, /already been delivered/)
  }
})

test('idle expiration while a recovery is in flight cannot be undone by late cancellation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const { ledger, agent, jobs, wait, confirm, step } = await setup(100)
  jobs.get = completed
  await wait([target('x')]); confirm('w1', true); step()
  assert.match((await wait([target('x')])).text, /recovery copy/)
  t.mock.timers.tick(1800000)
  assert.deepEqual(ledger.retentionOf(agent), { bytes: 0, reads: 0 })
  confirm('w2', true); step()
  const retry = await wait([target('x')])
  assert.match(retry.text, /expired/)
  assert.doesNotMatch(retry.text, /1234567890|already been delivered/)
})

function notice(job, body = `background job ${job.id} (${job.kind}: ${job.label}) finished [status: completed]. Read its output with job_output.`) {
  return { id: `notice-${job.id}`, role: 'user', source: { kind: 'tool-jobs', form: 'notice' }, content: [{ type: 'text', text: body }] }
}

test('claims do not refill a batch; real steps do, including steps with no messages', async () => {
  const { ledger, agent, events, step, settle } = await setup()
  ledger.consumeBudget(agent.id, 4)
  for (let i = 0; i < 2; i++) events.emit('agent/inbox/claimed', { agent, message: { id: i } })
  assert.equal(ledger.remainingBudget(agent.id), 6)
  await settle('late')
  step()
  assert.equal(ledger.remainingBudget(agent.id), 4)
  const message = agent.inbox.nextStep.shift()
  step([message])
  assert.equal(ledger.remainingBudget(agent.id), 10)
  for (let i = 0; i < 12; i++) {
    ledger.consumeBudget(agent.id, 10)
    ledger.consumeItem(agent.id)
    step()
    assert.equal(ledger.reserveBudget(agent.id), 10)
    assert.equal(ledger.batchOf(agent.id).items, 0)
  }
})

test('inbox transfer is charged once; cancellation retains the body', async () => {
  const { wait, agent, ledger, settle, confirm, step } = await setup()
  await settle('q')
  const first = await wait()
  assert.match(first.text, /1234567890/)
  assert.equal(agent.inbox.nextStep.length, 0)
  assert.equal(ledger.batchOf(agent.id).items, 1)
  confirm('w1', true)
  step()
  assert.doesNotMatch((await wait()).text, /1234567890/)
  const next = await wait([target('q')])
  assert.match(next.text, /recovery copy.*\n[\s\S]*1234567890/)
  confirm('w3')
  step()
  assert.doesNotMatch((await wait()).text, /1234567890/)
})

test('parallel reads cannot overdraw either the item or character budget', async () => {
  for (const used of [0, 9]) {
    const { jobs, ledger, agent, wait, step, confirm } = await setup(used ? 100 : 10)
    for (let i = 0; i < used; i++) ledger.consumeItem(agent.id)
    jobs.read = async id => result(running(id), id.repeat(10))
    const replies = await Promise.all(['A', 'B'].map(id => wait([target(id)])))
    assert.equal(replies.flatMap(r => r.deliveries).length, 1)
    assert.equal(ledger.batchOf(agent.id).items, used + 1)
    assert.equal(ledger.batchOf(agent.id).usedChars, 10)
    confirm('w1'); confirm('w2'); step()
    assert.match((await wait()).text, /BBBBBBBBBB/)
  }
})

test('continuation slices stay line-aligned: head, tail and blocks end on line boundaries with end notes', async () => {
  const { renderSlice, indexRead } = await import('../lib/delivery-slices.js')
  const { alignCut, alignTailStart } = await import('../lib/jobs-render.js')
  const line = 'A'.repeat(40)
  const body = Array.from({ length: 100 }, (_, i) => `${line}${i % 10}`).join('\n') + '\n'
  const slot = indexRead({ job: completed('x'), chunks: [] })
  slot.read.result = body
  slot.parts = [body]
  slot.length = body.length
  slot.pending = [[0, body.length]]
  // alignCut: cut falls back to the previous newline; no newline keeps the cut.
  assert.equal(alignCut('ab\ncd\nef', 0, 6), 6)
  assert.equal(alignCut('ab\ncd\nef', 0, 7), 6)
  assert.equal(alignCut('abcdef\n', 0, 4), 4)
  assert.equal(alignCut('line1\nline2\nline3\n', 0, 12), 12)
  // alignTailStart: the span [tail, tail + span) is searched for the first newline.
  assert.equal(alignTailStart('ab\ncd\nef', 0, 6), 3)
  assert.equal(alignTailStart('ab\ncd\nef', 0, 5), 0)
  assert.equal(alignTailStart('abcdef', 0, 4), 0)
  // First slice: head and tail end/start on line boundaries, with the range line.
  const first = renderSlice(slot, { lang: 'en', limit: 800, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 800 })
  const firstText = first.body
  assert.match(firstText, /\n…\n/)
  const [, head] = /^Job x: Finished\n([\s\S]*?)\n…\n/.exec(firstText) ?? []
  assert.ok(head && head.length > 0, firstText)
  assert.equal(body.slice(0, head.length).endsWith('\n'), true, head.slice(-30))
  assert.equal(head.length % 42, 0)
  const tailStart = /\n…\n([\s\S]*?)\n\d+ characters omitted/.exec(firstText)?.[1]
  assert.ok(tailStart && tailStart.length > 0)
  const tailIndex = body.length - tailStart.length
  assert.equal(body.slice(tailIndex).startsWith(tailStart), true)
  assert.equal(body.slice(0, tailIndex).endsWith('\n'), true)
  assert.match(firstText, /\d+ characters omitted\./)
  assert.match(firstText, /Characters \d+–\d+ were omitted\./)
  assert.equal(/0 characters omitted/.test(firstText), false)
  // Run all continuations: every block starts/ends on line boundaries, the last
  // marks the end of the omitted section and earlier blocks say how many characters remain.
  first.commit()
  const blocks = [firstText]
  let rest = null
  for (let i = 0; i < 20 && slot.pending.length; i++) {
    const page = renderSlice(slot, { lang: 'en', limit: 700, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 700 })
    blocks.push(page.body)
    assert.equal(page.body.includes('The omitted part'), false)
    assert.equal(/已省略|characters omitted\./.test(page.body) && !/still missing/.test(page.body), false, page.body)
    rest = page
    page.commit()
  }
  assert.equal(slot.pending.length, 0)
  const joined = blocks.slice(1).join('\n')
  assert.match(blocks.at(-1) ?? '', /The omitted section has now been read\./)
  for (const block of blocks.slice(1, -1)) assert.match(block, /characters are still missing from this delivery\./)
  const numbers = blocks.slice(1, -1).flatMap(b => [...b.matchAll(/(\d+) characters are still missing from this delivery/g)].map(m => Number(m[1])))
  assert.ok(numbers.length > 0)
  for (let i = 1; i < numbers.length; i++) assert.ok(numbers[i] < numbers[i - 1], `${numbers[i - 1]} -> ${numbers[i]}`)
  assert.ok(joined.includes('A'), 'continuation content is present')
})

test('budget line names the remaining batch budget when the limit is smaller than maxResultChars', async () => {
  const { renderSlice, indexRead } = await import('../lib/delivery-slices.js')
  const { renderJobRead } = await import('../lib/jobs-render.js')
  const line = 'B'.repeat(99)
  const body = Array.from({ length: 200 }, () => line).join('\n') + '\n'
  const slot = indexRead({ job: completed('x'), chunks: [] })
  slot.read.result = body
  slot.parts = [body]
  slot.length = body.length
  slot.pending = [[0, body.length]]
  const first = renderSlice(slot, { lang: 'en', limit: 5000, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 20000 })
  assert.match(first.body, /This batch has room for 5000 more characters\./)
  assert.doesNotMatch(first.body, /Character limit for this result/)
  first.commit()
  const next = renderSlice(slot, { lang: 'en', limit: 5000, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 20000 })
  assert.match(next.body, /This batch has room for 5000/)
  next.commit()
  // The same limit with no shared batch shows the configured limit line.
  const solo = indexRead({ job: completed('x'), chunks: [] })
  solo.read.result = body
  solo.parts = [body]
  solo.length = body.length
  solo.pending = [[0, body.length]]
  const full = renderSlice(solo, { lang: 'en', limit: 5000, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 5000 })
  assert.match(full.body, /Character limit for this result: 5000/)
  assert.doesNotMatch(full.body, /Remaining character budget/)
  // No-ledger path: renderJobRead with limit < maxResultChars.
  const read = { job: completed('x'), chunks: [], result: body }
  const limited = renderJobRead('en', 'x', read, { maxResultChars: 20000 }, { includeStatus: true, showLimitLine: true, limit: 5000 })
  assert.match(limited.text, /This batch has room for 5000/)
  assert.match(limited.text, /Characters \d+–\d+ were omitted\./)
  const exact = renderJobRead('en', 'x', read, { maxResultChars: 5000 }, { includeStatus: true, showLimitLine: true, limit: 5000 })
  assert.match(exact.text, /Character limit for this result: 5000/)
  assert.doesNotMatch(exact.text, /Remaining character budget|End of this job/)
  // Single complete block with a confirmed-zero outcome: unchanged, no new lines.
  const short = renderJobRead('en', 'x', { job: { ...completed('x'), exitCode: 0 }, chunks: [], result: 'tiny' }, { maxResultChars: 5000 }, { includeStatus: true })
  assert.equal(short.text, 'Job x: Finished\ntiny')
  // No-ledger path keeps head and tail cuts on line boundaries too.
  const lines = Array.from({ length: 100 }, (_, i) => `${'C'.repeat(40)}${i % 10}`).join('\n') + '\n'
  const aligned = renderJobRead('en', 'x', { job: { ...completed('x'), exitCode: 0 }, chunks: [], result: lines }, { maxResultChars: 800 }, { includeStatus: true })
  const [, alignedHead, alignedTail] = /^Job x: Finished\n([\s\S]*?)\n…\n([\s\S]*?)\n\d+ characters omitted\./.exec(aligned.text) ?? []
  assert.ok(alignedHead && alignedHead.endsWith('\n'), aligned.text.slice(0, 200))
  assert.ok(alignedTail, aligned.text)
  assert.equal(lines.slice(0, alignedHead.length).endsWith('\n'), true)
  assert.equal(lines.endsWith(alignedTail), true)
  assert.equal(lines.slice(0, lines.length - alignedTail.length).endsWith('\n'), true)

  // Counterexamples: one line with no newline; CRLF text; a last line without a
  // trailing newline; and a very small limit.
  const make = (value, id = completed('x')) => {
    const s = indexRead({ job: id, chunks: [] })
    s.read.result = value
    s.parts = [value]
    s.length = value.length
    s.pending = [[0, value.length]]
    return s
  }
  // No newline anywhere: cuts fall back to characters, ranges still cover the
  // whole length without gaps or loops.
  const flat = make('Z'.repeat(5000))
  const flatFirst = renderSlice(flat, { lang: 'en', limit: 800, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 800 })
  flatFirst.commit()
  assert.equal(flat.pending.length >= 1, true)
  assert.match(flatFirst.body, /Z/)
  let guard = 0
  while (flat.pending.length && guard++ < 30) {
    const page = renderSlice(flat, { lang: 'en', limit: 800, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 800 })
    page.commit()
  }
  assert.equal(flat.pending.length, 0)
  // CRLF: the cut lands after the \n and never splits \r\n.
  const crlfBody = Array.from({ length: 30 }, () => `L${'c'.repeat(30)}`).join('\r\n') + '\r\n'
  const crlf = make(crlfBody)
  const crlfFirst = renderSlice(crlf, { lang: 'en', limit: 300, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 300 })
  const [, crlfHead] = /^Job x: Finished\n([\s\S]*?)\n…\n/.exec(crlfFirst.body) ?? []
  assert.ok(crlfHead && crlfHead.length > 0)
  assert.equal(crlfBody.slice(0, crlfHead.length).endsWith('\r\n'), true)
  // A last line without a newline still ends at the result end.
  const noFinal = make(Array.from({ length: 30 }, (_, i) => `line${String(i).padStart(2, '0')}${'x'.repeat(40)}`).join('\n'))
  const noFinalFirst = renderSlice(noFinal, { lang: 'en', limit: 400, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 400 })
  noFinalFirst.commit()
  const noFinalSecond = renderSlice(noFinal, { lang: 'en', limit: 400, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 400 })
  assert.match(noFinalSecond.body, /The omitted section has now been read\.|characters are still missing/)
  // Very small limit: the first block still delivers at least half the limit
  // and the pending queue keeps advancing.
  const smallInput = Array.from({ length: 40 }, (_, i) => `line${String(i).padStart(2, '0')}${'q'.repeat(30)}`).join('\n') + '\n'
  const tiny = make(smallInput)
  const tinyFirst = renderSlice(tiny, { lang: 'en', limit: 40, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 200 })
  tinyFirst.commit()
  assert.equal(tinyFirst.chars, 40)
  assert.match(tinyFirst.body, /characters omitted/)
  const tinySecond = renderSlice(tiny, { lang: 'en', limit: 40, spillLimit: 2000, spillMax: 2000, recover: false, canWait: true, maxResultChars: 200 })
  assert.ok(tinySecond.body.length > 0)
  assert.ok(tinySecond.ranges.length > 0)
  tinySecond.commit()
  assert.ok(tiny.pending[0][0] > tinySecond.ranges[0][0] || tiny.pending.length === 0)
})

test('settled reads retain the omitted middle without replaying the ends', async () => {
  const { jobs, wait, confirm, step } = await setup(8)
  jobs.get = completed
  let reads = 0
  jobs.read = id => { reads++; return result(completed(id), 'ABCmiddleYZ') }
  assert.match((await wait([target('j')])).text, /ABC\n…\nYZ[\s\S]*async_wait/)
  confirm('w1'); step()
  const next = await wait([target('j')])
  assert.match(next.text, /middle/)
  assert.doesNotMatch(next.text, /ABC|YZ/)
  confirm('w2'); step()
  assert.match((await wait([target('j')])).text, /already been delivered/)
  assert.equal(reads, 1)
})

test('zero wait checks mixed targets once, including one shared directory lookup', async () => {
  const { ctx, jobs, wait } = await setup(100)
  const calls = []
  ctx.subagents.listDescendants = parentId => {
    calls.push('directory')
    return ['a', 'b'].map(id => ({ id, parentId, depth: 1, activity: 'inactive' }))
  }
  jobs.list = () => { calls.push('list'); return [] }
  jobs.get = id => { calls.push(id); return id === 'j' ? completed(id) : running(id) }
  jobs.read = id => { calls.push(`read:${id}`); return result(id === 'j' ? completed(id) : running(id), id) }
  const reply = await wait([target('j'), target('k'), child('a'), child('b'), target('k')])
  assert.deepEqual(calls.sort(), ['directory','j','k','read:j','read:k'])
  assert.equal(reply.deliveries.length, 2)
})

test('positive wait distinguishes failed checks, no work, and exhausted entry budget', async () => {
  const { jobs, wait } = await setup()
  const fail = () => { throw Error('unavailable') }
  jobs.get = jobs.list = fail
  for (const targets of [undefined, [target('j')]]) {
    const reply = await wait(targets, 1000)
    assert.equal(reply.waited, false)
    assert.equal(reply.reason, 'unconfirmed')
    assert.match(reply.text, /No wait was started[\s\S]*async_wait/)
  }
  jobs.list = () => []
  assert.equal((await wait(undefined, 1000)).reason, 'no-work')
  jobs.get = stuck
  const timed = await wait([target('j')], 40)
  assert.equal(timed.waited, false)
  assert.equal(timed.reason, 'budget')
})

test('steer and cancellation interrupt a stuck entry query and release registrations', async () => {
  for (const reason of ['user-steer','cancelled']) {
    const { jobs, wait, agent, events } = await setup()
    const abort = new AbortController()
    jobs.get = () => {
      queueMicrotask(() => reason === 'cancelled' ? abort.abort() : agent.inject({ id: 'm', source: { kind: 'user' } }))
      return stuck()
    }
    const start = Date.now()
    const reply = await wait([target('j')], 10000, abort.signal)
    assert.equal(reply.reason, reason)
    assert.equal(reply.waited, false)
    assert.ok(Date.now() - start < 500)
    assert.equal(events.listenerCount('job'), 1)
  }
})

test('a cancelled running increment survives settlement; expired copies are not empty output', async () => {
  const { jobs, wait, confirm, step, settle, ledger, agent } = await setup(100)
  jobs.read = id => result(running(id), 'partial-output')
  await wait([target('j')]); confirm('w1', true); step()
  jobs.read = id => result(completed(id), 'finished-output')
  await settle('j')
  const next = await wait()
  assert.doesNotMatch(next.text, /partial-output/)
  assert.match(next.text, /finished-output/)
  confirm('w2'); step()
  jobs.get = completed
  assert.match((await wait([target('j')])).text, /partial-output/)
  confirm('w3'); step()
  jobs.read = id => result(completed(id), 'secret')
  await wait([target('old')]); confirm('w4', true); step()
  const now = Date.now
  let expired
  try {
    Date.now = () => now() + 31 * 60 * 1000
    expired = await wait([target('old')])
  } finally { Date.now = now }
  assert.match(expired.text, /expired/)
  assert.doesNotMatch(expired.text, /secret|finished-output/)
})

test('no second unbounded get before suspension or after settlement', async () => {
  const { jobs, wait, events } = await setup()
  let calls = 0
  jobs.get = id => ++calls === 1 ? running(id) : stuck()
  jobs.wait = id => {
    queueMicrotask(() => events.emit('job', { type: 'settled', job: completed(id), awaited: true }))
    return stuck()
  }
  const reply = await wait([target('j')], 500)
  assert.equal(reply.reason, 'target-settled')
  assert.equal(reply.waited, true)
  assert.match(reply.text, /1234567890/)
  assert.equal(calls, 1)
})

test('a request, not tools/result or step/start, confirms the exact new carrier', async () => {
  const { events, ledger, agent, jobs, wait, confirm, stream, step } = await setup()
  jobs.get = completed
  const first = await wait([target('one')])
  confirm('w1')
  events.emit('session/event', agent, { type: 'step/start' })
  events.emit('llm/stream', { sessionId: agent.id, messages: [] }, () => {})
  assert.equal(ledger.remainingBudget(agent.id), 0)
  stream([{ role: 'tool', id: 'historical', toolCallId: 'old', content: [{ type: 'text', text: first.text }] }])
  assert.equal(ledger.remainingBudget(agent.id), 10)
  assert.doesNotMatch((await wait()).text, /1234567890/)
  assert.match((await wait([target('one')])).text, /recovery copy/)
  stream()
  assert.equal(ledger.remainingBudget(agent.id), 0)
  confirm('w3'); step()
  assert.match((await wait([target('one')])).text, /already been delivered/)
})

test('concurrent waits share the consuming read and never duplicate its payload', async () => {
  const { jobs, wait } = await setup(100)
  let count = 0
  jobs.get = completed
  jobs.read = async id => {
    count++
    await new Promise(resolve => setImmediate(resolve))
    return result(completed(id), 'only-once')
  }
  const replies = await Promise.all([wait([target('a')]), wait([target('a')])])
  assert.equal(count, 1)
  assert.equal(replies.reduce((count, r) => count + r.text.split('only-once').length - 1, 0), 1)
})

test('ten outstanding reads protect unique data; releasing them allows the next read', async () => {
  const { jobs, settle, wait, confirm, step, agent } = await setup(1000)
  const reads = []
  jobs.read = id => { reads.push(id); return result(completed(id), `payload-${id}`) }
  for (let i = 0; i < 11; i++) settle(String(i), false)
  assert.equal(reads.length, 10)
  const first = await wait()
  assert.equal(first.deliveries.length, 10)
  assert.match(first.text, /Job 10: Finished/)
  assert.doesNotMatch(first.text, /already been delivered/)
  confirm('w1'); step()
  assert.equal(reads.length, 11)
  assert.equal(agent.inbox.nextStep.length, 0)
  assert.match((await wait()).text, /payload-10/)
})

test('positive notification delay, cancellation of native read and teardown never cause speculative wakeups', async () => {
  const { events, agent, jobs, settle } = await setup(100)
  let reads = 0
  jobs.read = id => { reads++; return result(completed(id), 'content') }
  const exec = { agent, name: 'job_output', callId: 'native', arguments: { job_id: 'j' } }
  events.emit('tools/pre-execute', exec, () => {})
  const view = settle('j', false)
  events.emit('job', { type: 'settled', cause: 'teardown', job: completed('dead') })
  events.emit('job', { type: 'settled', job: { ...completed('foreign'), owner: 'elsewhere' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 0)
  assert.equal(agent.inbox.nextStep.length, 0)
  events.emit('tools/result', exec, { isError: true })
  assert.equal(reads, 0)
  agent.inject(notice(view))
  assert.equal(reads, 1)
  assert.equal(agent.inbox.nextStep.length, 1)
  assert.match(agent.inbox.nextStep[0].content[0].text, /content/)
  const unrelated = notice(view, 'unrelated background job j. Read its output with job_output.')
  agent.inject(unrelated)
  assert.equal(agent.inbox.nextStep.at(-1), unrelated)
})

test('an earlier running increment rules out an empty-output diagnosis at settlement', async () => {
  const { ctx, agent, jobs, wait, confirm, step, settings, shared, settle } = await setup(100)
  agent.ctx = {}
  ctx.agentPresets = { composedPreset: () => 'custom' }
  settings.boundPresets = ['custom']
  settings.silentFailureGuard = true
  shared.jobGuard = new Map([['j', { command: '$x=echo ok', proc: { sandbox: { denied: false } }, escalationModes: ['workspace-write'] }]])
  jobs.read = id => result(running(id), 'early')
  assert.match((await wait([target('j')])).text, /early/)
  confirm('w1'); step()
  jobs.read = id => result(completed(id), '')
  settle('j')
  const body = agent.inbox.nextStep[0].content[0].text
  assert.match(body, /No new output yet/)
  assert.doesNotMatch(body, /No output\.|early/)
  const { silentFailureLine } = await import('../lib/text.js')
  assert.equal(body.includes(silentFailureLine('en')), false)
  shared.jobGuard.set('empty', shared.jobGuard.get('j'))
  settle('empty')
  assert.ok(agent.inbox.nextStep.at(-1).content[0].text.includes(silentFailureLine('en')))
})

test('a failed capture is replaced with a retry notice; a later read returns the full final value', async () => {
  const { jobs, agent, settle, wait, step } = await setup(100)
  jobs.get = completed
  jobs.read = () => { throw Error('temporary read failure') }
  settle('retry')
  assert.equal(agent.inbox.nextStep[0].source.deferred, false)
  assert.equal(agent.inbox.nextStep[0].source.summary, 'Job result update')
  const body = agent.inbox.nextStep[0].content[0].text
  assert.match(body, /async_wait/)
  assert.doesNotMatch(body, /job_output|No output/)
  step(agent.inbox.nextStep.splice(0))
  jobs.read = id => ({ job: completed(id), chunks: [], result: 'retained' })
  assert.match((await wait([target('retry')])).text, /retained/)
})

test('the first limit is fixed; tool returns, messages and later calls share it until a request', async () => {
  const { agent, settings, jobs, ledger, settle, wait, confirm, step } = await setup(10)
  jobs.read = id => result(completed(id), id === 'a' ? 'first' : '12345')
  const first = ledger.firstReturn(agent, 'a', 'c', completed('a'))
  settings.maxResultChars = 100
  settle('b')
  assert.equal(ledger.remainingBudget(agent.id), 0)
  jobs.get = completed
  assert.doesNotMatch((await wait([target('c')])).text, /12345/)
  confirm('c', false, 'async_run', first.text)
  step(agent.inbox.nextStep.splice(0))
  assert.equal(ledger.remainingBudget(agent.id), 100)
  assert.match((await wait([target('c')])).text, /12345/)
})

test('untargeted waits identify pending question notifications without repeating the answer', async () => {
  for (const [types, expected] of [
    [['ask-status'], 'A question update is waiting to be viewed'],
    [['late-answer'], 'A late answer is waiting to be processed'],
    [['late-skip'], 'A skip notice is waiting to be processed'],
    [['late-answer', 'late-skip'], 'A question update is waiting to be viewed'],
  ]) {
    const { agent, wait } = await setup()
    for (const messageType of types) agent.inbox.nextStep.push({ id: messageType, source: {
      kind: 'dsh-async-tools', form: messageType === 'ask-status' ? 'system-notice' : 'notice', messageType,
    }, content: [{ type: 'text', text: 'private answer' }] })
    const result = await wait(undefined, 5000)
    assert.equal(result.reason, 'message')
    assert.ok(result.text.includes(expected), result.text)
    assert.ok(!result.text.includes('private answer'))
    assert.equal(agent.inbox.nextStep.length, types.length)
  }
})

test('a second named read of a delivered job reports the already-delivered note, not a replay', async () => {
  const { jobs, wait, confirm, step } = await setup(50)
  const failed = id => ({ ...running(id), status: 'failed', exitCode: 2, detail: 'exit code: 2' })
  jobs.get = failed
  jobs.read = id => result(failed(id), 'OUT-0123456789')
  const first = await wait([target('x')])
  assert.match(first.text, /OUT-0123456789/)
  confirm('w1')
  step()
  const again = await wait([target('x')])
  assert.match(again.text, /already been delivered/)
  assert.doesNotMatch(again.text, /OUT-0123456789/)
})

test('pre-existing steer validates jobs and direct children before returning', async () => {
  const { agent, jobs, ctx, wait } = await setup()
  agent.inbox.nextStep.push({ id: 'm', source: { kind: 'user' } })
  for (const ms of [0, 5000]) {
    await assert.rejects(wait([child('no')], ms), { code: 'TARGET_NOT_VISIBLE' })
    const good = await wait([target('present')], ms)
    assert.equal(good.reason, 'user-steer')
    assert.equal(good.targets[0].state, 'running')
  }
  jobs.get = () => { throw Object.assign(Error('foreign'), { code: 'JOB_FOREIGN_SESSION' }) }
  await assert.rejects(wait([target('foreign')]), { code: 'TARGET_NOT_VISIBLE' })
  ctx.subagents.listDescendants = stuck
  const start = Date.now()
  const unknown = await wait([child('slow')], 5000)
  assert.equal(unknown.reason, 'user-steer')
  assert.equal(unknown.targets[0].state, 'unknown')
  assert.ok(Date.now() - start < 600)
})

test('relay and settlement name the triggering child and report its new idle state only once', async () => {
  for (const form of ['relay', 'notice']) {
    const { agent, ctx, wait } = await setup()
    let activity = 'running'
    ctx.subagents.listDescendants = parentId => ['one', 'two'].map(id => ({ id, depth: 1, parentId, activity: id === 'one' ? 'inactive' : activity }))
    const targets = [child('one'), child('two')]
    await wait(targets)
    activity = 'inactive'
    agent.inbox.nextStep.push({ id: 'n', source: { kind: form === 'relay' ? 'message' : 'subagent-settled', form, senderSessionId: 'two' } })
    const next = await wait(targets, 1000)
    assert.equal(next.reason, 'message')
    assert.equal(next.trigger_id, 'two')
    assert.match(next.text, /subagent\. two/)
    agent.inbox.nextStep.length = 0
    assert.equal((await wait(targets, 1000)).reason, 'no-work')
  }
})

test('job_kill only suppresses unsolicited notices; explicit reads and recovery still work', async () => {
  for (const outcome of ['cancellation-requested', 'already-finished']) {
    const { agent, jobs, events, wait, confirm, step } = await setup(100)
    const view = { ...completed('x'), status: outcome === 'already-finished' ? 'completed' : 'killed' }
    const exec = { agent, name: 'job_kill', callId: 'kill', arguments: { job_id: view.id } }
    jobs.get = () => view
    jobs.read = () => result(view, 'retained-output')
    events.emit('tools/pre-execute', exec, () => {})
    events.emit('job', { type: 'settled', cause: view.status === 'killed' ? 'kill' : 'producer', job: view })
    events.emit('tools/result', exec, { isError: false, value: { outcome, job: view } })
    assert.equal(agent.inbox.nextStep.length, 0)
    assert.match((await wait([target('x')])).text, /retained-output/)
    confirm('w1', true); step()
    assert.match((await wait([target('x')])).text, /recovery copy[\s\S]*retained-output/)
  }
})

test('a producer gap is visible even without ring loss, and a matching result suffix is independent', async () => {
  // A gap before the first chunk is a producer gap: the read is reported as
  // lost output; a matching result suffix stays independent of the ring text.
  const { jobs, wait } = await setup(100)
  jobs.get = completed
  const stable = { job: completed('x'), chunks: [{ channel: 'stdout', text: 'total: 42', gapBefore: true }], result: '42', lossy: false }
  jobs.read = () => stable
  const out = await wait([target('x')])
  assert.match(out.text, /total: 42/)
  assert.match(out.text, /output was lost/)
  // A non-lossy read with the same text and result stays contiguous.
  const clean = await setup(100)
  clean.jobs.get = completed
  clean.jobs.read = id => ({ job: completed(id), chunks: [{ channel: 'stdout', text: 'total: 42' }], result: '42', lossy: false })
  const plain = await clean.wait([target('x')])
  assert.match(plain.text, /total: 42/)
  assert.doesNotMatch(plain.text, /output was lost/)
})

test('background delivery preserves host sandbox facts independently of optional heuristics', async () => {
  const { processOutcome } = await import('../lib/jobs-common.js')
  // Host sandbox markers are preserved in the status/outcome lines without relying
  // on the stream text or the silent-failure heuristic: a runner failure says so,
  // and a denied run names the permission mode.
  for (const runnerFailed of [false, true]) {
    const { agent, jobs, settle } = await setup(1000)
    const outcome = processOutcome({ exitCode: 1, sandbox: { mode: 'workspace-write', denied: true, runnerFailed } }, ['danger-full-access'])
    jobs.read = id => result({ ...completed(id), ...outcome }, 'output')
    settle('j')
    const raw = agent.inbox.nextStep[0].content[0].text
    // The heuristic (optional) is driven by the host sandbox mark: a denial
    // carries one retry instruction, a runner failure carries none, and the
    // stream text alone never turns into either.
    assert.match(raw, runnerFailed ? /runner itself failed/ : /file access denied/)
    assert.equal((raw.match(/retry this exact command once/g) ?? []).length, runnerFailed ? 0 : 1, raw)
    assert.match(raw, /^Job j: Failed$/m)
    assert.match(raw, /output/)
  }
})

test('completed and failed workflow jobs carry no unknown-outcome line', async () => {
  const { agent, jobs, ledger, wait, confirm, step, settle } = await setup(1000)
  const workflow = (id, status) => ({ id, owner: 'owner', kind: 'workflow', status })
  jobs.get = id => workflow(id, 'completed')
  jobs.read = id => ({ job: workflow(id, 'completed'), chunks: [], result: '{\n  "answer": 42\n}' })
  settle('wf', false, 'workflow')
  // Ledger background delivery: the result is the workflow outcome, so no
  // command-style unknown-outcome line may follow it.
  const delivered = await wait()
  assert.match(delivered.text, /"answer": 42/)
  assert.doesNotMatch(delivered.text, /outcome couldn’t be confirmed|无法确认执行结果/)
  // A targeted re-query of the delivered workflow shows its status only.
  const requery = await wait([target('wf')])
  assert.match(requery.text, /^Job wf: Finished$/m)
  assert.doesNotMatch(requery.text, /outcome couldn’t be confirmed|无法确认执行结果/)
  // Failed workflows carry their failure text, not an unknown-outcome line.
  jobs.get = id => workflow(id, 'failed')
  jobs.read = id => ({ job: workflow(id, 'failed'), chunks: [], result: 'Workflow failed. boom' })
  const failed = ledger.firstReturn(agent, 'wf-failed', 'w-failed', workflow('wf-failed', 'failed'))
  assert.match(failed.text, /Workflow failed\. boom/)
  assert.doesNotMatch(failed.text, /outcome couldn’t be confirmed|无法确认执行结果/)
  confirm('w1')
  step()
})

test('processJob keeps stage uncertainty and distinguishes proven shell spawn failures', async () => {
  const { processJob, processOutcome } = await import('../lib/jobs-common.js')
  const run = proc => processJob(async () => proc, p => processOutcome(p))
  const prep = await processJob(async () => { throw new Error('prepare failed') }, p => processOutcome(p))
  assert.deepEqual(await prep.done, { status: 'failed', detail: 'outcome unknown; prepare failed' })
  const broken = { status: 'running', done: Promise.reject(new Error('runtime broke')), kill() {} }
  assert.deepEqual(await processJob(async () => broken, p => processOutcome(p)).done, { status: 'failed', detail: 'outcome unknown; runtime broke' })
  let calls = 0
  const rejected = { status: 'killed', signal: 'SIGTERM', done: Promise.resolve(), kill() {},
    result: () => { calls++; return Promise.reject(new Error('spawn pwsh ENOENT')) } }
  assert.deepEqual(await run(rejected).done, { status: 'killed', detail: 'outcome unknown; signal: SIGTERM; spawn pwsh ENOENT' })
  assert.equal(calls, 1)
  calls = 0
  const resolved = { status: 'killed', signal: 'SIGTERM', done: Promise.resolve(), kill() {},
    result: () => { calls++; return Promise.resolve({ status: 'completed', exitCode: 0 }) } }
  assert.deepEqual(await run(resolved).done, { status: 'killed', detail: 'signal: SIGTERM' })
  assert.equal(calls, 1)
  for (const sandbox of [{ mode: 'read-only', denied: true }, { mode: 'read-only', runnerFailed: true }]) {
    calls = 0
    const marked = { status: 'killed', signal: 'SIGTERM', sandbox, done: Promise.resolve(), kill() {},
      result: () => { calls++; return Promise.reject(new Error('should not call')) } }
    const outcome = await run(marked).done
    assert.equal(outcome.status, 'killed')
    assert.equal(calls, 1)
    assert.match(outcome.detail, /\[sandbox:/)
  }
  calls = 0
  const completed = { status: 'completed', exitCode: 0, done: Promise.resolve(), kill() {},
    result: () => { calls++; return Promise.reject(new Error('should not call')) } }
  assert.deepEqual(await run(completed).done, { status: 'completed', detail: 'exit code: 0', exitCode: 0 })
  assert.equal(calls, 0)
  let killed = false
  const deferred = Promise.withResolvers()
  const waiting = { status: 'killed', signal: 'SIGTERM', done: deferred.promise, kill() { killed = true; deferred.resolve() } }
  const job = processJob(async () => waiting, p => processOutcome(p))
  job.cancel('stop')
  const cancelled = await job.done
  assert.equal(killed, true)
  assert.equal(cancelled.status, 'killed')
})

test('a non-zero exit is failed with its code; zero, signals and unknown facts map to their outcomes', async () => {
  const { processOutcome, jobOutcomeLines } = await import('../lib/jobs-common.js')
  assert.deepEqual(processOutcome({ status: 'completed', exitCode: 2 }), { status: 'failed', detail: 'exit code: 2', exitCode: 2 })
  assert.deepEqual(processOutcome({ status: 'completed', exitCode: 0 }), { status: 'completed', detail: 'exit code: 0', exitCode: 0 })
  assert.deepEqual(processOutcome({ status: 'killed', signal: 'SIGTERM', exitCode: 17 }), { status: 'killed', detail: 'signal: SIGTERM', exitCode: 17 })
  assert.equal(processOutcome({ status: 'completed', exitCode: 1, sandbox: { mode: 'workspace-write', denied: true, runnerFailed: false } }).status, 'failed')
  assert.equal(processOutcome({ status: 'completed' }).status, 'failed')
  assert.equal(processOutcome({ status: 'running' }).status, 'failed')
  assert.equal('error' in processOutcome({ status: 'completed', exitCode: 1 }), false)
  const zhExit = jobOutcomeLines('zh', { status: 'failed', exitCode: 3 })
  assert.deepEqual(zhExit, ['命令已结束，退出码为 3。'])
  assert.deepEqual(jobOutcomeLines('en', { status: 'completed', exitCode: 0 }), [])
  assert.deepEqual(jobOutcomeLines('en', { status: 'killed', exitCode: 0, detail: 'signal: SIGKILL' }), ['The command was stopped by signal SIGKILL.'])
  assert.deepEqual(jobOutcomeLines('zh', { status: 'killed', exitCode: 9 }), ['命令已结束，退出码为 9。'])
  assert.deepEqual(jobOutcomeLines('zh', { status: 'killed', detail: 'killed before exit' }), [])
  assert.deepEqual(jobOutcomeLines('zh', { status: 'failed', detail: 'not started; spawn ENOENT' }), ['命令没有启动。'])
  assert.deepEqual(jobOutcomeLines('en', { status: 'failed', detail: 'not started' }), ['The command didn’t start.'])
  assert.deepEqual(jobOutcomeLines('en', { status: 'failed', detail: 'boom' }), [])
  assert.deepEqual(jobOutcomeLines('en', { status: 'failed' }), ['The job ended, but its outcome couldn’t be confirmed.'])
  assert.deepEqual(jobOutcomeLines('zh', { status: 'completed', exitCode: null, detail: '' }), ['作业已结束，但无法确认执行结果。'])
  assert.deepEqual(jobOutcomeLines('zh', { status: 'completed', exitCode: 0 }), [])
  assert.deepEqual(jobOutcomeLines('en', { status: 'failed', exitCode: 0 }), [])
  assert.deepEqual(jobOutcomeLines('zh', { status: 'running' }), [])
  assert.deepEqual(jobOutcomeLines('zh', undefined), [])
  // A sandbox-marked execution that never spawned is a denial, not "not started":
  // the sandbox marker stays; no "not started; " prefix is added.
  const marked = processOutcome({ status: 'killed', exitCode: null, sandbox: { mode: 'read-only', denied: true } })
  assert.equal(marked.status, 'killed')
  assert.equal(marked.detail.startsWith('not started'), false)
  assert.match(marked.detail, /Didn’t start|not started|did not start|denied/i)
  const { spawnRejected, notStarted } = await import('../lib/jobs-common.js')
  const evidence = { code: 'ENOENT', path: 'pwsh', syscall: 'spawn pwsh' }
  const shell = { executable: 'pwsh', workdir: process.cwd() }
  assert.equal(spawnRejected(evidence, shell), true)
  assert.equal(spawnRejected({ ...evidence, path: 'other' }, shell), false)
  assert.equal(spawnRejected(new Error('spawn pwsh ENOENT'), shell), false)
  const rejected = notStarted(new Error('spawn pwsh ENOENT'))
  assert.equal(rejected.status, 'failed')
  assert.equal(rejected.detail, 'not started; spawn pwsh ENOENT')
  assert.deepEqual(jobOutcomeLines('zh', rejected), ['命令没有启动。'])
  // Preparation and spawn failures both record the "not started; " prefix;
  // the real error stays whole in detail and moves to short or payload.
  assert.deepEqual(notStarted(new Error('boom')), { status: 'failed', detail: 'not started; boom' })
  assert.deepEqual(jobOutcomeLines('zh', notStarted(new Error('boom'))), ['命令没有启动。'])
  assert.deepEqual(jobOutcomeLines('zh', notStarted(new Error('Ω'.repeat(2200)))), ['命令没有启动。'])
  // jobDetails: failed with an exit-code prefix plus a sandbox marker keeps the
  // marker once and drops the prefix from the short detail; "not started" detail
  // puts the actual error into short or payload; other failed detail stays whole.
  const { jobDetails } = await import('../lib/jobs-common.js')
  // A failed detail stays whole and pageable: short holds it when it fits the
  // note quota, payload when it does not; the "not started" prefix is the
  // outcome line, not a repeated detail.
  assert.equal(jobDetails({ status: 'failed', detail: 'workflow failed: boom' }).short, 'workflow failed: boom')
  const longFailed = jobDetails({ status: 'failed', detail: 'x'.repeat(250) })
  assert.equal(longFailed.short, '')
  assert.equal(longFailed.payload, 'x'.repeat(250))
  assert.equal(jobDetails({ status: 'failed', detail: 'not started; spawn ENOENT' }).short, 'spawn ENOENT')
  const longNotStarted = jobDetails({ status: 'failed', detail: 'not started; ' + 'y'.repeat(250) })
  assert.equal(longNotStarted.short, '')
  assert.equal(longNotStarted.payload, 'y'.repeat(250))
  assert.equal(jobDetails({ status: 'failed', exitCode: 3, detail: 'final result missing' }).short, 'final result missing')
  const failedMarker = jobDetails({ status: 'failed', exitCode: 3, detail: 'exit code: 3; [sandbox: sandbox denied under workspace-write mode]' })
  assert.equal(failedMarker.short, '')
  assert.deepEqual(failedMarker.markers, ['[sandbox: sandbox denied under workspace-write mode]'])
  assert.equal(jobDetails({ status: 'completed', exitCode: 3, detail: 'exit code: 3; [sandbox: sandbox denied under workspace-write mode]' }).short, '')
  assert.deepEqual(jobDetails({ status: 'completed', exitCode: 3, detail: 'exit code: 3; [sandbox: sandbox denied under workspace-write mode]' }).markers, ['[sandbox: sandbox denied under workspace-write mode]'])
})

test('first returns, background completion and wait deliveries each carry the outcome line once', async () => {
  const failed = id => ({ ...running(id), status: 'failed', exitCode: 3, detail: 'exit code: 3' })
  const readFailed = () => ({ job: failed('j'), chunks: [{ channel: 'stderr', text: 'BOOM\n' }] })
  {
    const { ledger, agent, jobs } = await setup(1000)
    jobs.get = failed
    jobs.read = readFailed
    jobs.list = () => [failed('j')]
    const direct = ledger.firstReturn(agent, 'j', 'c1', failed('j'))
    assert.match(direct.text, /^Job j: Failed$/m)
    assert.match(direct.text, /BOOM/)
    assert.equal(outcomeCount(direct.text, 3), 1, direct.text)
    assert.match(direct.text, /The command exited with code 3\./)
  }
  {
    const { wait, jobs } = await setup(1000)
    jobs.get = failed
    jobs.read = readFailed
    const first = await wait([target('x')], 0)
    assert.equal(outcomeCount(first.text, 3), 1, first.text)
  }
  {
    const { agent, jobs, settle } = await setup(1000)
    jobs.read = readFailed
    settle('j')
    const body = agent.inbox.nextStep[0].content[0].text
    assert.equal(outcomeCount(body, 3), 1, body)
  }
  {
    const { ledger, agent, jobs } = await setup(1000)
    jobs.get = failed
    jobs.read = id => ({ job: failed(id), chunks: [] })
    const direct = ledger.firstReturn(agent, 'n', 'c1', failed('n'))
    assert.equal(direct.text, 'Job n: Failed\nNo output.\nThe command exited with code 3.')
  }
})

test('a named re-query shows the outcome line once on the status remainder; a delivery carries it once', async () => {
  const { jobs, wait, confirm, step, agent, ledger } = await setup(100)
  const failed = id => ({ ...running(id), status: 'failed', exitCode: 2, detail: 'exit code: 2' })
  jobs.get = failed
  jobs.read = id => result(failed(id), 'OUT-\u957f\u6587\u672c-0123456789')
  const first = await wait([target('x')])
  assert.match(first.text, /^Job x: Failed$/m)
  assert.match(first.text, /OUT-\u957f\u6587\u672c-0123456789/)
  assert.equal(ledger.batchOf('owner').usedChars, 18)
  confirm('w1')
  step()
  // The delivery was confirmed, so the status remainder names the outcome once and
  // never replays the body.
  const again = await wait([target('x')])
  assert.equal(outcomeCount(again.text, 2), 1, again.text)
  const lines = again.text.split('\n')
  assert.equal(lines.at(-1), 'The command exited with code 2.')
  assert.doesNotMatch(again.text, /OUT-/)
  // A zero wait with every target idle reports what it checked without a body
  // read when the budget is spent; an expired wait does not charge a status line.
  const exhausted = await setup(10)
  exhausted.ctx.subagents.listDescendants = () => [{ id: 'kid', parentId: 'owner', depth: 1, activity: 'inactive' }]
  exhausted.ctx.agents.get = id => id === 'kid' ? { id: 'kid', status: 'idle' } : id === 'owner' ? exhausted.agent : undefined
  exhausted.ledger.consumeBudget('owner', 1000)
  const idle = await exhausted.wait([child('kid')], 0)
  assert.equal(idle.reason, 'checked')
  assert.equal(idle.deliveries.length, 0)
  assert.equal(idle.notes.length, 0)
  assert.equal(outcomeCount(idle.text, 2), 0, idle.text)
  assert.match(idle.text, /agent kid: idle/)
  // A wait that carries the delivery shows the outcome once, inside the delivery, and
  // the status snapshot lists no second copy.
  const delivered = await setup(100)
  delivered.jobs.get = failed
  delivered.jobs.list = () => [failed('w')]
  delivered.jobs.read = id => result(failed(id), 'short')
  delivered.ctx.agents.get = id => id === 'kid' ? { id: 'kid', status: 'idle' } : id === 'owner' ? delivered.agent : undefined
  delivered.ctx.subagents.listDescendants = () => [{ id: 'kid', parentId: 'owner', depth: 1, activity: 'inactive' }]
  // The job is a target here: only targets get a status remainder; a wait that
  // carries the delivery shows the outcome once inside the delivery.
  const second = await delivered.wait([target('w')], 0)
  assert.match(second.text, /^Job w: Failed$/m)
  assert.match(second.text, /short/)
  assert.equal(outcomeCount(second.text, 2), 1, second.text)
  assert.equal(delivered.agent.inbox.nextStep.length, 0)
  const third = await setup(100)
  third.jobs.get = failed
  third.jobs.list = () => [failed('v')]
  third.jobs.read = id => result(failed(id), 'short')
  const firstLines = await third.wait([target('v')], 0)
  const vLines = firstLines.text.split('\n')
  assert.equal(vLines[0], 'Job v: Failed')
  assert.equal(vLines.at(-1), 'The command exited with code 2.')
  assert.equal(outcomeCount(firstLines.text, 2), 1, firstLines.text)
})

test('a long idle interval after cancellation expires before the next model input; forgotten losses never mean receipt', async () => {
  const { jobs, wait, confirm, step } = await setup(100)
  jobs.get = completed
  const now = Date.now
  let clock = now()
  try {
    Date.now = () => clock
    for (let i = 0; i < 21; i++) {
      await wait([target(`id-${i}`)])
      confirm(`w${i + 1}`, true)
      clock += 31 * 60 * 1000
      step()
    }
    const latest = await wait([target('id-20')])
    assert.match(latest.text, /expired/)
    const oldest = await wait([target('id-0')])
    assert.match(oldest.text, /unavailable/)
    assert.doesNotMatch(oldest.text, /already been delivered|1234567890/)
  } finally { Date.now = now }
})

test('untargeted waits do not treat a child state change as a message while another job runs', async () => {
  const { jobs, wait, ctx, events } = await setup()
  let activity = 'running'
  jobs.list = () => [running('other')]
  ctx.subagents.listDescendants = parentId => [{ id: 'c', parentId, depth: 1, activity }]
  const change = setTimeout(() => {
    activity = 'inactive'
    events.emit('agent/status', { agent: { id: 'c' }, status: 'idle' })
  }, 10)
  try { assert.equal((await wait([], 130)).reason, 'budget') } finally { clearTimeout(change) }
})

test('host denial has one retry instruction and runner failure has none, even if the stream resembles denial', async () => {
  const { processOutcome } = await import('../lib/jobs-common.js')
  const { namedText } = await import('../lib/text.js')
  for (const runnerFailed of [true, false]) {
    const { agent, jobs, settle, shared, settings, ctx } = await setup(100)
    agent.ctx = {}
    ctx.agentPresets = { composedPreset: () => 'custom' }
    settings.boundPresets = ['custom']
    settings.silentFailureGuard = true
    const proc = { exitCode: 1, sandbox: { mode: 'workspace-write', denied: !runnerFailed, runnerFailed } }
    const escalationModes = ['danger-full-access']
    shared.jobGuard = new Map([['j', { command: '$x=echo ok', proc, escalationModes }]])
    jobs.read = id => result({ ...completed(id), ...processOutcome(proc, escalationModes) }, 'Failed to run: Access is denied')
    settle('j')
    const body = agent.inbox.nextStep[0].content[0].text
    assert.equal(body.includes(namedText('en', 'job.retryRequest')), false, body)
    // The denial line is "The command didn't start." only for the zero-launch
    // runner-failed form; the host sandbox marker decides, not the stream text.
    const started = body.includes('The command didn\u2019t start.') || body.includes('The command didn\'t start.')
    assert.equal(started, runnerFailed, body)
    assert.equal((body.match(/retry this exact command once/g) ?? []).length, runnerFailed ? 0 : 1, body)
  }
})

test('an old running increment reports the current termination signal even before the terminal read fits', async () => {
  const { jobs, wait, confirm, step } = await setup(10)
  jobs.read = id => result(running(id), 'abcdefghijklmnopqrstuvwxyz0123456789')
  await wait([target('job')]); confirm('w1'); step()
  jobs.get = id => ({ ...running(id), status: 'killed', detail: 'signal: SIGTERM', exitCode: 17 })
  jobs.read = id => result(jobs.get(id), '')
  const first = await wait([target('job')])
  assert.match(first.text, /Stopped/)
  // The first continuation keeps the status and the outcome line: a stopped
  // job with a recorded exit code names that code even when the whole body
  // does not fit yet; the signal stays in the details.
  assert.equal(first.text.match(/exited with code 17/g)?.length, 1, first.text)
  assert.match(first.text, /This part: characters 5–14/)
  assert.doesNotMatch(first.text, /Running/)
  assert.equal(first.deliveries[0].status, 'killed')
  confirm('w2'); step()
  const rest = await wait([target('job')])
  assert.match(rest.text, /characters 15–24/)
  assert.match(rest.text, /opqrstuvwx/)
  confirm('w3'); step()
  const tail = await wait([target('job')])
  assert.match(tail.text, /T|characters|omitted/)
  // The same remainder status/outcome framing stays on the slice; the outcome
  // line is explained at the point the body is read, not withheld until the end.
  assert.match(tail.text, /exited with code 17/)
  confirm('w4'); step()
  const expanded = await wait([target('job')])
  assert.match(expanded.text, /exited with code 17/)
  assert.equal(expanded.text.match(/exited with code 17/g)?.length, 1, expanded.text)
})

test('a cancelled head and tail remain discoverable after the omitted middle', async () => {
  const { jobs, wait, confirm, step } = await setup(8)
  jobs.get = completed
  jobs.read = id => result(completed(id), 'ABCmiddleYZ')
  await wait([target('j')]); confirm('w1', true); step()
  const middle = await wait([target('j')])
  assert.match(middle.text, /middle[\s\S]*async_wait/)
  confirm('w2'); step()
  assert.match((await wait([target('j')])).text, /recovery copy[\s\S]*ABC[\s\S]*async_wait/)
  confirm('w3'); step()
  assert.match((await wait([target('j')])).text, /recovery copy[\s\S]*YZ/)
})

for (const delay of [29, 60]) test(`cancelled middle at minute ${delay} has its own recovery deadline`, async () => {
  const { jobs, wait, confirm, step } = await setup(8)
  jobs.get = completed
  jobs.read = id => result(completed(id), 'ABCmiddleYZ')
  const now = Date.now
  const start = now()
  let minutes = 0
  try {
    Date.now = () => start + minutes * 60000
    const first = await wait([target('j')])
    assert.match(first.text, /ABC\n…\nYZ/)
    confirm('w1', true); step()
    minutes = delay
    const middle = await wait([target('j')])
    assert.match(middle.text, /middle/)
    assert.doesNotMatch(middle.text, /ABC|YZ/)
    confirm('w2', true); step()
    minutes = Math.max(31, delay)
    const restored = await wait([target('j')])
    assert.match(restored.text, /recovery copy[\s\S]*middle/)
    assert.match(restored.text, /expired/)
    assert.doesNotMatch(restored.text, /ABC|YZ/)
    confirm('w3'); step()
    assert.deepEqual((await wait([target('j')])).deliveries, [])
  } finally { Date.now = now }
})

test('splitting and cancelling a recovery again does not restart the original deadline', async () => {
  const { jobs, wait, confirm, step, settings } = await setup(20)
  jobs.get = completed
  jobs.read = id => result(completed(id), 'ABCDEFGHIJ')
  const now = Date.now
  const start = now()
  let minutes = 0
  try {
    Date.now = () => start + minutes * 60000
    await wait([target('j')]); confirm('w1', true); step()
    minutes = 29
    settings.maxResultChars = 4
    assert.match((await wait([target('j')])).text, /ABCD/)
    confirm('w2', true); step()
    minutes = 30
    const expired = await wait([target('j')])
    assert.match(expired.text, /expired/)
    assert.deepEqual(expired.deliveries, [])
  } finally { Date.now = now }
})

test('continuations of running reads show the current stopping status without consuming new output', async () => {
  const { jobs, wait, confirm, step } = await setup(8)
  let reads = 0
  jobs.read = id => { reads++; return result(running(id), 'ABCmiddleYZ') }
  await wait([target('j')]); confirm('w1'); step()
  jobs.get = id => ({ ...running(id), status: 'stopping' })
  const out = await wait([target('j')])
  assert.equal(out.deliveries[0].status, 'stopping')
  assert.match(out.text, /Stopping[\s\S]*middle/)
  assert.doesNotMatch(out.text, /Running/)
  assert.equal(reads, 1)
})

for (const reason of ['budget', 'user-steer', 'target-settled', 'message', 'agent-change', 'checked-list']) {
  test(`continuation uses the existing stopping view on ${reason} without a second check`, async () => {
    const { jobs, wait, confirm, step, agent, ctx, settings, ledger } = await setup(8)
    settings.pollIntervalMs = 500
    const reads = []
    const checks = []
    const stopping = { ...running('a'), status: 'stopping' }
    jobs.read = id => {
      reads.push(id)
      return id === 'a' ? result(running(id), 'ABCmiddleYZ') : result(completed(id), 'b')
    }
    let activity = 'running'
    ctx.subagents.listDescendants = parentId => [{ id: 'child', depth: 1, parentId, activity }]
    await wait([target('a'), child('child')]); confirm('w1'); step()
    jobs.get = id => { checks.push(id); return id === 'a' ? stopping : running(id) }
    jobs.list = () => { checks.push('list'); return [stopping] }
    const targets = [target('a')]
    if (reason === 'user-steer') agent.inbox.nextStep.push({ id: 'm', source: { kind: 'user' } })
    if (reason === 'target-settled') {
      targets.push(target('b'))
      jobs.wait = id => id === 'b' ? Promise.resolve(completed(id)) : stuck()
    }
    if (reason === 'message' || reason === 'agent-change') {
      targets.push(child('child'))
      if (reason === 'message') agent.inbox.nextStep.push({ id: 'msg', source: { form: 'relay', senderSessionId: 'child' } })
      else activity = 'inactive'
    }
    const out = reason === 'checked-list' ? await wait() : await wait(targets, 60)
    assert.equal(out.reason, reason === 'checked-list' ? 'drained' : reason)
    const item = out.deliveries.find(d => d.job_id === 'a')
    assert.equal(item.status, 'stopping')
    assert.match(item.text, /Stopping[\s\S]*middle/)
    assert.doesNotMatch(item.text, /Running/)
    assert.deepEqual(checks, reason === 'checked-list' ? ['list'] : reason === 'target-settled' ? ['a', 'b'] : ['a'])
    assert.deepEqual(reads, reason === 'target-settled' ? ['a', 'b'] : ['a'])
    assert.equal(ledger.batchOf(agent.id).usedChars, reason === 'target-settled' ? 7 : 6)
  })
}

test('successful printed denial vocabulary does not diagnose a host refusal; killed exit code is retained', async () => {
  const { silentFailureNotes } = await import('../lib/silent-failure.js')
  const { processOutcome } = await import('../lib/jobs-common.js')
  const lines = silentFailureNotes({ guard: true, proc: { exitCode: 0, sandbox: { denied: false } },
    collector: { text: () => 'Failed to run: Access is denied' }, escalationModes: ['danger-full-access'] })
  assert.deepEqual(lines, [])
  assert.equal(processOutcome({ status: 'killed', signal: 'SIGTERM', exitCode: 17 }).exitCode, 17)
})

test('first return preserves failed status, exact ID and code with no remaining content or read slot', async () => {
  for (const full of [false, true]) {
    const { ledger, agent, jobs, settle, step, wait } = await setup(100)
    const id = 'opaque-' + 'x'.repeat(250)
    if (full) for (let i = 0; i < 10; i++) settle(`other-${i}`, false)
    else ledger.consumeBudget(agent.id, 100)
    const failed = { ...completed(id), status: 'failed', exitCode: 3, kind: 'y'.repeat(4000) }
    jobs.get = () => failed
    jobs.read = () => result(failed, 'real output')
    const first = ledger.firstReturn(agent, id, 'first', failed)
    assert.equal(first.status, 'failed')
    assert.equal(first.text.split(id).length, 2)
    assert.match(first.text, /Failed[\s\S]*exited with code 3/)
    assert.match(first.text, full ? /hasn’t been read yet/ : /available to read later/)
    assert.doesNotMatch(first.text, /already been delivered|No output|real output|yyyy/)
    if (!full) {
      step()
      assert.match((await wait([target(id)])).text, /real output/)
    }
  }
})

test('a running remainder does not hide a deferred terminal read or repeat its outcome', async () => {
  const { jobs, wait, confirm, step } = await setup(8)
  jobs.read = id => result(running(id), 'ABCDEFGHIJKLM')
  const first = await wait([target('split')])
  assert.match(first.text, /ABC\n…\nLM/)
  confirm('w1'); step()
  jobs.get = id => ({ ...completed(id), status: 'failed', exitCode: 3 })
  jobs.read = id => result(jobs.get(id), 'FINAL')
  const middle = await wait([target('split')])
  assert.match(middle.text, /DEFGHIJK[\s\S]*available to read later[\s\S]*async_wait[\s\S]*wait_ms=0/)
  assert.equal(middle.text.split('exited with code 3').length, 2)
  assert.doesNotMatch(middle.text, /FINAL|already been delivered/)
  confirm('w2'); step()
  const last = await wait([target('split')])
  assert.match(last.text, /FINAL/)
  assert.doesNotMatch(last.text, /DEFGHIJK|async_wait/)
  confirm('w3'); step()
  assert.match((await wait([target('split')])).text, /already been delivered/)
})

test('an opaque ID larger than the entire note quota is shown once on every page including recovery', async () => {
  const { jobs, wait, confirm, step, ledger, agent } = await setup(8)
  const id = 'k'.repeat(2100) + '-1234567890abcdef'
  jobs.get = completed
  jobs.read = id => result(completed(id), 'ABCmiddleYZ')
  for (const [i, pattern] of [/ABC\n…\nYZ/, /middle/, /recovery copy[\s\S]*ABC/, /recovery copy[\s\S]*YZ/].entries()) {
    const response = await wait([target(id)])
    assert.equal(response.text.split(id).length, 2)
    assert.match(response.text, pattern)
    assert.ok(ledger.batchOf(agent.id).notes <= 2000)
    confirm(`w${i + 1}`, i === 0); step()
  }
  assert.match((await wait([target(id)])).text, /already been delivered/)
})

test('a modified carrier containing the whole original text is not an exact receipt', async () => {
  const { jobs, wait, confirm, step } = await setup(100)
  jobs.get = completed
  const first = await wait([target('receipt')])
  confirm('w1', false, 'async_wait', 'replacement\n' + first.text)
  step()
  assert.doesNotMatch((await wait()).text, /1234567890/)
  assert.match((await wait([target('receipt')])).text, /recovery copy[\s\S]*1234567890/)
})

test('a discarded notice releases its budget and preserves a named recovery before the next request', async () => {
  const { agent, events, ledger, settle, wait, jobs } = await setup(100)
  jobs.get = completed
  settle('discarded')
  const message = agent.inbox.nextStep.shift()
  events.emit('agent/inbox/discarded', { agent, message })
  assert.equal(ledger.remainingBudget(agent.id), 100)
  assert.match((await wait([target('discarded')])).text, /recovery copy[\s\S]*1234567890/)
})
