import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { hostTestFor } from './_host-gate.mjs'
const test = await hostTestFor('../lib/ask-takeover.js', '@deepseek-ai/dsh-api-gateway')
const question = { id: 'q', question: 'Which?', options: [{ label: 'A' }, { label: 'A', description: 'second' }] }
const second = { id: 'q2', question: 'Why?' }
const third = { id: 'q3', question: 'Other?' }

async function fixture(t) {
  const { AskBatchRegistry, shouldTakeover, AskTakeoverService } = await import('../lib/ask-takeover.js')
  const { createAskRecords } = await import('../lib/ask-records.js')
  const { Context } = await import('@deepseek-ai/cordis')
  const { UserQuestionService } = await import('@deepseek-ai/dsh-user-questions')
  const ctx = new Context(), events = [], emitted = [], timers = [], channels = []
  const session = { id: 's', header: { id: 's', createdAt: 10 }, inheritedEventCount: 0, firstLiveSeq: 0,
    readEvents: async (a, b) => events.slice(a, b) }
  function append(type, data, fields) {
    const event = { seq: events.length, type, data, ...fields }
    events.push(event)
    r.notices.event(session, event)
    r.executions.event(session, event)
    return event
  }
  const idle = Promise.withResolvers()
  const agent = { id: 's', session, status: 'running', inbox: { nextStep: [], nextTurn: [] }, whenIdle: () => idle.promise }
  for (const channel of ['steer', 'inject', 'followup']) agent[channel] = m => {
    channels.push(channel)
    agent.inbox.nextStep.push(m)
    append('agent/inbox/spliced', { inserted: [m], target: 'next-step' })
  }
  const agents = { get: id => id === 's' ? agent : undefined }
  ctx.provide('agents', agents)
  const host = new UserQuestionService(ctx)
  const settings = { askTakeover: true, boundPresets: ['bound'], agentLang: 'en', askTimeoutMs: 100, askExtendMs: 70, askAutoExtendMs: 110 }
  let clock = 1000, native = 0
  const timer = { timeout(callback, delay) { const item = { callback, delay }; timers.push(item); return () => { item.stopped = true } } }
  const records = createAskRecords({ sessions: { get: () => session } })
  const r = new AskBatchRegistry({ timer, records, userQuestions: () => host, readSnapshot: () => settings, agentOf: agents.get,
    emit: (...args) => emitted.push(args), now: () => clock })
  new AskTakeoverService(ctx, r)
  ctx.on('user-questions/request', () => { native++; return { answers: [] } })
  const eligible = request => shouldTakeover(request, { agents, presetOf: () => 'bound' }, settings).takeover
  ctx.on('user-questions/request', (request, next) => eligible(request) ? r.take(request, request.agent, next) : next(), { prepend: true })
  const state = () => r.state('s')
  const ask = (questions = [question], options = {}) => host.ask({ agent, questions, ...options })
  const input = (action, fields = {}) => ({ generation: r.generation, sessionId: 's', operationId: randomUUID(), action, ...fields })
  const write = (action, fields) => r.operate('owner', input(action, fields))
  const receipt = ({ action, generation, sessionId, operationId, batchId, questionId }, who = 'owner') =>
    r.operate(who, { action: 'receipt', operation: action, generation, sessionId, operationId, batchId, questionId })
  const click = () => ({ revision: state().revision, configRevision: state().configRevision, earliest: clock, latest: clock })
  t.after(async () => { await r.disposeAll(); idle.resolve() })
  return { ctx, host, native: () => native, state, ask, eligible, agent, settings, r, timers, events, emitted, append, channels,
    input, write, receipt, click, idle, set: n => { clock = n } }
}

test('sibling Cordis plugins: domain drains and reopens, cold session reads and cleanup use their providers', async t => {
  const { applyHost } = await import('../lib/host.js')
  const { Context } = await import('@deepseek-ai/cordis')
  const { TimerService } = await import('@deepseek-ai/cordis-plugin-timer')
  const { Storage, storageBackendServiceKey } = await import('@deepseek-ai/dsh-storage')
  const domain = await import('@deepseek-ai/dsh-storage-domain')
  const { createToolResultMessage } = await import('@deepseek-ai/dsh-llm')
  const ctx = new Context(), calls = [], owners = {}, plugins = []
  t.after(async () => { for (const plugin of plugins.reverse()) await plugin.dispose() })
  const header = { id: 's', createdAt: 1 }
  const args = { questions: [{ ...second, header: 'CSV', detail: ' x\n' }] }
  const start = { type: 'tool/call', seq: 0, data: { turn: 1, step: 1, name: 'ask_user_question', callId: 'c', arguments: JSON.stringify(args) } }
  const content = [{ type: 'text', text: JSON.stringify({ answers: [{ id: second.id, selected: [], custom: 'answer' }] }) }]
  const result = { type: 'tool/result', seq: 1, surfaceOp: 'append', sourceEventSeqs: [0],
    data: { turn: 1, step: 1, message: createToolResultMessage({ callId: 'c', content, isError: false }) } }
  const session = { id: 's', header, inheritedEventCount: 0, firstLiveSeq: 0,
    readEvents: async (a, b) => [start, result].slice(a, b) }
  plugins.push(await ctx.plugin(Storage))
  plugins.push(await ctx.inject(['storage'], child => {
    child.effect(() => child.storage.backend.register('memory', { kv: { async open() {
      calls.push('open')
      return { loadAll: async () => ({ tables: { owners: structuredClone(owners) }, global: null }),
        async putRecord(table, key, item) { calls.push(`put:${table}`); owners[key] = structuredClone(item) },
        async close() { calls.push('closed') } }
    } } }))
    child.provide(storageBackendServiceKey('memory'), {})
  }))
  plugins.push(await ctx.plugin(child => {
    new TimerService(child)
    child.provide('sessions', { get: () => undefined })
    child.provide('sessionData', { async open(id, options) { calls.push(`${options.mode}:${id}`); return session } })
    child.provide('sessionPersistence', { async stat(id) { calls.push(`stat:${id}`); return { header } } })
  }))
  const load = () => ctx.plugin(child => { applyHost(child, { settings: {} }) })
  const first = await load()
  plugins.push(first)
  const registry = ctx.get('asyncToolsAsk').registry
  assert.ok(registry.records.save({ session, root: start, start, result }))
  assert.deepEqual(calls, [])
  const provider = await ctx.plugin(domain, { backend: 'memory' })
  plugins.push(provider)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(ctx.get('asyncToolsAsk').registry, registry)
  await first.dispose()
  assert.deepEqual(calls, ['open', 'put:owners', 'closed'])
  plugins.push(await load())
  const rows = await ctx.get('asyncToolsAsk').registry.records.read('s', [1])
  assert.equal(rows[0]?.questions[0].custom, 'answer')
  assert.equal(rows[0].questions[0].header, 'CSV')
  assert.equal(Object.hasOwn(rows[0].questions[0], 'detail'), false)
  assert.deepEqual(calls.slice(3), ['open', 'stat:s', 'read:s'])
  const secondRegistry = ctx.get('asyncToolsAsk').registry
  await provider.dispose()
  assert.equal(calls.at(-1), 'closed')
  assert.equal(ctx.get('asyncToolsAsk').registry.generation, secondRegistry.generation)
  plugins.push(await ctx.plugin(domain, { backend: 'memory' }))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(await secondRegistry.records.read('s', [1]), rows)
  assert.deepEqual(calls.slice(6), ['closed', 'open', 'stat:s', 'read:s'])
})

async function installedTakeover(t, answer) {
  const { applyHost } = await import('../lib/host.js')
  const { Context } = await import('@deepseek-ai/cordis')
  const { TimerService } = await import('@deepseek-ai/cordis-plugin-timer')
  const { UserQuestionService } = await import('@deepseek-ai/dsh-user-questions')
  const ctx = new Context()
  const agent = { ctx, session: { id: 's', header: { id: 's' } }, id: 's' }
  ctx.provide('agents', { get: () => agent, list: () => [] })
  ctx.provide('agentPresets', { composedPreset: () => 'bound', list: () => [] })
  ctx.provide('sessions', { get: () => agent.session })
  new TimerService(ctx)
  new UserQuestionService(ctx)
  const requests = []
  ctx.on('user-questions/request', request => { requests.push(request); return answer?.(request) ?? { answers: [] } })
  const plugin = await ctx.plugin(child => { applyHost(child, { settings: { askTakeover: true, boundPresets: ['bound'] } }) })
  t.after(() => plugin.dispose())
  return { ctx, agent, requests, plugin, registry: ctx.get('asyncToolsAsk').registry }
}

test('host row installs takeover ahead of the native listener and unload rejects open questions', async t => {
  const { ctx, agent, requests, plugin, registry } = await installedTakeover(t)
  const result = ctx.userQuestions.ask({ agent, questions: [question] })
  assert.equal(registry.state('s').items.length, 1)
  assert.equal(requests.length, 0)
  const rejected = assert.rejects(result, { code: 'ASK_CANCELLED' })
  await plugin.dispose()
  await rejected
  assert.equal(ctx.get('asyncToolsAsk'), undefined)
  await ctx.userQuestions.ask({ agent, questions: [question] })
  assert.equal(requests.length, 1)
})

// The notice is not a public export. Use the installed Host's discriminator and
// payloads, not a second copy of the English text or a match on the question ID.
async function firstUse() {
  const { readFile } = await import('node:fs/promises')
  const { stripTypeScriptTypes } = await import('node:module')
  const source = await readFile(new URL('./src/first-use.ts', import.meta.resolve('@deepseek-ai/dsh-cua/package.json')), 'utf8')
  const js = stripTypeScriptTypes(source, { mode: 'transform' })
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
}

const blockingDeadlines = () => ['0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5'].includes(process.env.DSAT_HOST_VERSION)

test('native answerer keeps approvals, plan review, blocking deadlines and both first-use notices', async t => {
  const answer = { answers: [{ id: 'q', selected: ['No'] }] }
  const { ctx, agent, requests, registry } = await installedTakeover(t, request => {
    if (request.timeout) return new Promise(() => {}) // Let the real Host deadline settle the request.
    return request.questions[0].intent ? answer : { answers: [] }
  })
  const ask = (item, extra) => ctx.userQuestions.ask({ agent, questions: [item], ...extra })
  const native = async (item, response) => {
    const before = requests.length
    const pending = ask(item)
    pending.catch(() => {}) // Unloading cancels a mistakenly captured request on assertion failure.
    assert.equal(requests.length, before + 1)
    assert.deepEqual(requests.at(-1).questions, [item])
    assert.deepEqual(registry.state('s').items, [])
    assert.deepEqual(await pending, response)
  }
  for (const intent of [{ kind: 'approval', approve: 'Yes', reject: 'No' }, { kind: 'plan-review', approve: 'Yes' }]) {
    await native({ ...question, intent, detail: 'Scope', options: [{ label: 'Yes' }, { label: 'No' }] }, answer)
  }
  if (blockingDeadlines()) {
    const { CUA_FIRST_USE_QUESTION: notice, CUA_FIRST_USE_MACOS_DETAIL: mac } = await firstUse()
    for (const item of [notice, { ...notice, detail: mac }]) await native(item, { answers: [] })
    for (const item of [question, notice]) {
      const before = requests.length
      const controller = new AbortController()
      const watchdog = setTimeout(() => controller.abort(), 2000)
      try {
        const pending = ask(item, { timeoutMs: 40, signal: controller.signal })
        const expired = assert.rejects(pending, { code: 'ASK_TIMED_OUT' })
        const open = registry.state('s').items
        await expired
        assert.deepEqual(open, [])
        assert.equal(requests.length, before + 1)
        const forwarded = requests.at(-1)
        assert.ok(forwarded.timeout.id)
        assert.deepEqual(forwarded.questions, [item])
        assert.equal(forwarded.signal.aborted, true)
        assert.equal(forwarded.signal.reason.code, 'ASK_TIMED_OUT')
        assert.equal(controller.signal.aborted, false)
      } finally { clearTimeout(watchdog) }
    }
  }
  assert.equal(registry.batches.size, 0)
})

test('ordinary unbounded service questions, including near matches to a first-use notice, still accept answers', async t => {
  const { ctx, agent, registry, requests } = await installedTakeover(t)
  const ordinary = [{ id: 'cua-first-use', question: 'Which?', detail: 'Ordinary service question', options: [{ label: 'A' }] }]
  if (blockingDeadlines()) {
    const { CUA_FIRST_USE_QUESTION: notice, isCuaFirstUseQuestion } = await firstUse()
    for (const change of [{ detail: undefined }, { detail: notice.detail + '!' }, { question: 'Other?' },
      { id: 'other' }, { multiSelect: true }, { options: [{ label: 'Other' }] }, { options: [...notice.options, { label: 'Other' }] }]) {
      const item = { ...notice, ...change }
      assert.equal(isCuaFirstUseQuestion(item), false)
      ordinary.push(item)
    }
  }
  for (const item of ordinary) {
    const pending = ctx.userQuestions.ask({ agent, questions: [item] })
    const [open] = registry.state('s').items
    assert.ok(open)
    registry.operate('owner', { action: 'answer', generation: registry.generation, sessionId: 's', operationId: randomUUID(),
      batchId: open.batchId, questionId: item.id, selected: [1] })
    assert.deepEqual(await pending, { answers: [{ id: item.id, selected: [item.options[0].label] }] })
  }
  assert.equal(requests.length, 0)
})

test('host scoped waterfall: eligibility, native delegation, timed claim across native expiry, release and cancellation', async t => {
  const f = await fixture(t), { agent, host, eligible, settings, state, write, r } = f
  for (const kind of ['approval', 'plan-review', 'unknown']) assert.equal(eligible({ agent, questions: [question, { ...second, intent: { kind } }] }), false)
  assert.equal(eligible({ agent: { ...agent }, questions: [question] }), false)
  agent.session.header.origin = 'subagent'
  assert.equal(eligible({ agent, questions: [question] }), false)
  delete agent.session.header.origin
  settings.askTakeover = false
  await f.ask()
  settings.askTakeover = true
  assert.equal(f.native(), 1)
  const task = host.askTimed({ agent, questions: [question] }, 'c', 30)
  await new Promise(resolve => setTimeout(resolve, 50))
  const [{ batchId, expiresAt }] = state().items
  assert.equal(expiresAt, 1100)
  write('answer', { batchId, questionId: 'q', selected: [2] })
  assert.deepEqual(await task, { answers: [{ id: 'q', selected: ['A'] }] })
  assert.equal(f.native(), 1)
  const stop = new AbortController()
  const result = host.askTimed({ agent, questions: [question], signal: stop.signal }, 'c', 1000)
  stop.abort()
  await assert.rejects(result, { code: 'ASK_ABORTED' })
  assert.equal(state().items.length, 0)
  const unloading = host.askTimed({ agent, questions: [question] }, 'c', 1000)
  const rejected = assert.rejects(unloading, { code: 'ASK_CANCELLED' })
  await r.disposeAll()
  await rejected
})

test('state and follow frames carry a stable principal tag for the caller', async t => {
  const { ctx } = await fixture(t)
  const { RemoteAccessService } = await import('@deepseek-ai/dsh-api-remote-access')
  new RemoteAccessService(ctx)
  const signal = new AbortController().signal
  const receiver = method => ctx.extend({ invocation: { request: { namespace: 'async-tools-ask', method },
    peer: { principal: { kind: 'owner' } }, signal } }).get('asyncToolsAsk')
  const tag = createHash('sha256').update('owner').digest('hex').slice(0, 16)
  const state = await receiver('state').state({ action: 'state', sessionId: 's' })
  assert.equal(state.principal, tag)
  const frames = receiver('follow').follow({ action: 'follow', sessionId: 's' }, signal)
  const first = (await frames.next()).value
  assert.equal(first.principal, tag)
  await frames.return()
})

test('question validation, one-based selected order, preserved custom text, idempotency and partial cancellation', async t => {
  const { ask, state, input, write, r, receipt, agent } = await fixture(t)
  await assert.rejects(ask([question, question]), /couldn’t be shown/)
  await assert.rejects(ask([{ ...question, options: [{ label: 'A' }, { label: 'A' }] }]), /duplicate options/)
  const stop = new AbortController()
  const result = ask([question, second], { signal: stop.signal })
  const [{ batchId }] = state().items, target = { batchId, questionId: 'q' }
  for (const bad of [{ selected: [0] }, { selected: [1, 2] }, { selected: [1], custom: 'x' }, { custom: '\t' }, {}]) {
    assert.match(write('answer', { ...target, ...bad }).reasonKey, /^ask.reject/)
  }
  const sent = input('answer', { ...target, selected: [2] })
  const accepted = r.operate('owner', sent)
  assert.equal(accepted.outcome, 'pending')
  assert.deepEqual(r.operate('owner', sent), accepted)
  assert.equal(r.operate('owner', { ...sent, selected: [1] }).status, 'unknown')
  assert.equal(receipt(sent, 'other').status, 'unknown')
  assert.equal(receipt({ ...sent, sessionId: 'other' }).status, 'absent')
  assert.equal(write('ignore', target).reasonKey, 'gone')
  stop.abort()
  await assert.rejects(result, { code: 'ASK_ABORTED' })
  assert.equal(receipt(sent).outcome, 'failed')
  assert.equal(receipt(sent).cancelled, true)
  assert.equal(agent.inbox.nextStep.length, 0)
  assert.equal(state().items.length, 0)
  const multi = ask([{ ...question, multiSelect: true }])
  write('answer', { batchId: state().items[0].batchId, questionId: 'q', selected: [2, 1], custom: ' A\n' })
  assert.deepEqual(await multi, { answers: [{ id: 'q', selected: ['A', 'A'], custom: ' A\n' }] })
  assert.match(agent.inbox.nextStep[0].content[0].text, /Selected options.*number":1.*number":2.*second/)
})

test('late answer with unknown notice outcome is accepted with outcome unknown', async t => {
  const { ask, state, set, input, r, receipt, agent } = await fixture(t)
  const task = ask([question, second])
  set(1100)
  const [{ batchId }] = state().items
  await task
  const target = { batchId, questionId: 'q' }
  r.notices.late = () => 'unknown'
  const sent = input('answer', { ...target, selected: [1] })
  const late = r.operate('owner', sent)
  assert.equal(late.status, 'accepted')
  assert.equal(late.outcome, 'unknown')
  assert.equal(late.late, true)
  assert.equal(r.batches.get(batchId).questions.get('q').state, 'answered')
  assert.deepEqual(receipt(sent), late)
  assert.equal(state().items.some(item => item.questionId === 'q'), false)
  const queued = agent.inbox.nextStep.length
  assert.deepEqual(receipt(sent), late)
  assert.equal(agent.inbox.nextStep.length, queued)
})

test('another principal looking up the same operation id still gets unknown', async t => {
  const { ask, state, input, r, receipt } = await fixture(t)
  ask()
  const [{ batchId }] = state().items
  const sent = input('answer', { batchId, questionId: 'q', selected: [1] })
  assert.equal(r.operate('owner', sent).status, 'accepted')
  assert.equal(receipt(sent, 'other').status, 'unknown')
})

test('receipt lookup for a never received operation id returns absent with identity', async t => {
  const { state, input, r } = await fixture(t)
  const sent = input('extend', {})
  const result = r.operate('owner', { action: 'receipt', operation: 'extend', generation: sent.generation,
    sessionId: sent.sessionId, operationId: sent.operationId })
  assert.equal(result.status, 'absent')
  assert.equal(result.action, 'extend')
  assert.equal(result.operationId, sent.operationId)
  assert.equal(result.generation, sent.generation)
})

test('a cleaned receipt keeps its operation id from reading absent', async t => {
  const { ask, state, input, r, receipt, set } = await fixture(t)
  ask().catch(() => {})
  const [{ batchId }] = state().items
  const sent = input('answer', { batchId, questionId: 'q', selected: [0] })
  assert.equal(r.operate('owner', sent).status, 'rejected')
  set(1000 + 86400000 + 1)
  // 新批接管时清扫超过一天的旧回执；摘要保留，编号不得再被当成从未收到。
  ask([second]).catch(() => {})
  await new Promise(resolve => setImmediate(resolve))
  const entry = [...r.operations.values()].find(e => e.operationId === sent.operationId)
  assert.equal(entry?.receipt, undefined, 'the cleanup dropped the receipt and kept the tombstone')
  assert.equal(receipt(sent).status, 'unknown')
})

test('session click membership, setting revisions, stale timer, and multi-principal automatic coalescing', async t => {
  const { ask, state, input, write, set, r, receipt, settings, timers, click } = await fixture(t)
  const a = ask(), [{ batchId: aId }] = state().items
  a.catch(() => {})
  set(1010)
  const old = click()
  set(1020)
  const b = ask()
  b.catch(() => {})
  set(1030)
  settings.askExtendMs = 30
  r.refreshConfig()
  // The click's confirmed revision, not the later saved 30 ms, supplies the
  // amount: both batches of the session are listed, the newer one excluded.
  const manual = write('extend', old)
  assert.deepEqual(manual.results.map(x => x.status), ['extended', 'excluded'])
  assert.equal(manual.results[0].expiresAt, 1170)
  assert.equal(manual.results[0].amount, 70)
  // A manual extension spends the batch's one automatic chance (4.3).
  const autoA = input('autoExtend', { batchId: aId, ...click() })
  const excluded = r.operate('owner', autoA)
  assert.equal(excluded.results[0].status, 'excluded')
  assert.equal(excluded.results[0].expiresAt, 1170)
  assert.deepEqual(state().items.map(q => q.expiresAt), [1170, 1120])
  set(1100)
  // The batch's original (now stale) timer re-checks the moved deadline.
  timers[0].callback()
  assert.equal(state().items[0].phase, 'open')
  assert.deepEqual(write('extend', click()).results.map(x => x.expiresAt), [1200, 1150])
  set(1150)
  // A click whose revision predates the newer batch cannot revive a batch that
  // has already expired: the older one moves, the newer one is rejected.
  const partial = write('extend', { ...old, earliest: 1110, latest: 1115 })
  assert.deepEqual(partial.results.map(x => x.status), ['extended', 'rejected'])
  assert.deepEqual(await b, { answers: [] })
  set(1340)
  timers.at(-1).callback()
  assert.deepEqual(await a, { answers: [] })
  assert.equal(write('extend', click()).status, 'empty')

  // Another page sees the same per-batch automatic result; its own operation
  // id has a receipt, but it cannot read the owner's.
  const d = ask([second])
  d.catch(() => {})
  const openItem = () => state().items.find(item => item.phase === 'open')
  const auto = input('autoExtend', { batchId: openItem().batchId, ...click() })
  const first = r.operate('owner', auto)
  const other = r.operate('other', { ...auto, operationId: 'different' })
  assert.equal(first.status, 'accepted')
  assert.equal(first.results[0].expiresAt, 1550)
  assert.equal(other.operationId, 'different')
  assert.equal(other.status, 'accepted')
  assert.equal(other.results[0].expiresAt, 1550)
  assert.equal(receipt(auto, 'other').status, 'unknown')
  assert.equal(receipt({ ...auto, operationId: 'different' }, 'other').status, 'accepted')
})

test('pause and resume a waiting batch; paused time is frozen, and excluded automatic actions keep it', async t => {
  const { ask, state, input, receipt, settings, timers, click, set, r } = await fixture(t)
  const a = ask()
  a.catch(() => {})
  const [{ batchId }] = state().items
  set(1010)
  // Resuming a running batch is idempotent and keeps its deadline.
  const running = r.operate('owner', input('resume', { batchId }))
  assert.equal(running.status, 'accepted')
  assert.equal(running.results[0].status, 'resumed')
  assert.equal(running.results[0].expiresAt, 1100)
  set(1050)
  const pauseInput = input('pause', { batchId })
  const pause = r.operate('owner', pauseInput)
  assert.equal(pause.status, 'accepted')
  assert.equal(pause.results[0].status, 'paused')
  assert.equal(pause.results[0].expiresAt, 1100)
  assert.equal(pause.results[0].remainingMs, 50)
  assert.equal(receipt(pauseInput).status, 'accepted')
  assert.equal(state().items[0].paused, true)
  assert.equal(state().items[0].remainingMs, 50)
  // A second pause of a paused batch is idempotent.
  const again = r.operate('owner', { ...pauseInput, operationId: 'pause-2' })
  assert.equal(again.status, 'accepted')
  assert.equal(again.results[0].status, 'paused')
  set(1400)
  // The stale original timer cannot expire a paused batch.
  timers[0].callback()
  assert.equal(state().items[0].phase, 'open')
  assert.equal(state().items[0].paused, true)
  const allowed = () => true
  assert.equal(r.discover(allowed).sessions.find(row => row.sessionId === 's').expiresAt, null)
  set(1500)
  const resume = r.operate('owner', input('resume', { batchId }))
  assert.equal(resume.status, 'accepted')
  assert.equal(resume.results[0].status, 'resumed')
  assert.equal(resume.results[0].expiresAt, 1550)
  assert.equal(r.discover(allowed).sessions.find(row => row.sessionId === 's').expiresAt, 1550)
  // A manual pause click spends the automatic chance even after a resume.
  set(1520)
  const auto = r.operate('owner', input('autoExtend', { batchId, ...click() }))
  assert.equal(auto.results[0].status, 'excluded')
  assert.equal(auto.results[0].expiresAt, 1550)
  const pause2 = r.operate('owner', input('pause', { batchId }))
  assert.equal(pause2.status, 'accepted')
  assert.equal(pause2.results[0].status, 'paused')
  assert.equal(pause2.results[0].remainingMs, 30)
  set(1600)
  timers.at(-1).callback()
  assert.equal(state().items[0].phase, 'open')
  assert.equal(state().items[0].paused, true)
})

test('mixed direct and nested settlements use native result, initial notice and actual append sequence', async t => {
  const { createToolResultMessage, markAgentLoopRequest } = await import('@deepseek-ai/dsh-llm')
  const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
  const { ctx, r, agent, ask, append, state, write, receipt, set } = await fixture(t)
  const x = r.executions, questions = [question, second, third], args = { questions }, name = 'ask_user_question'
  for (const step of [1, 2, 3]) {
    const ptc = step !== 1, root = { agent, name: ptc ? 'run_code' : name, rootCallId: 'r', callId: 'r', token: {}, arguments: ptc ? {} : args }
    if (ptc) {
      const runtime = { language: 'typescript', timeout: step === 2 ? { defaultMs: 120000, maxMs: 600000 } : undefined }
      root.definition = new PtcToolRegistry(ctx, { name: 'run_code', runtime }).get('run_code')
    }
    append('step/start', { turn: 1, step })
    const start = append('tool/call', { turn: 1, step, name: root.name, callId: 'r', arguments: JSON.stringify(root.arguments) })
    const child = { rootCallId: 'r', parentCallId: 'r', subCallId: 'c', name, arguments: args }
    const exec = ptc ? { ...child, agent, parent: { token: root.token }, token: {}, callId: 'c' } : root
    const promise = x.execute(root, () => {
      if (!ptc) return ask(questions)
      append('tool/ptc-dispatch-start', child)
      return x.execute(exec, () => ask(questions, { wait: { callId: 'c' } }))
    })
    const live = state().items.find(q => q.phase === 'open')
    assert.equal(live.timedProgram, step === 2)
    assert.equal(live.startSeq, start.seq + Number(ptc))
    const { batchId } = live
    const a = write('answer', { batchId, questionId: 'q', selected: [2] })
    write('ignore', { batchId, questionId: 'q2' })
    set(1000 + step * 100)
    state()
    const value = await promise
    assert.equal(value.answers.length, 1)
    assert.deepEqual(state().items.filter(q => q.batchId === batchId).map(q => [q.questionId, q.phase]), [['q3', 'settling']])
    assert.equal(write('ignore', { batchId, questionId: 'q3' }).status, 'rejected')
    assert.equal(r.discover(() => true).sessions.length, 0)
    assert.equal(receipt(a).outcome, 'pending')
    x.result(exec, { isError: false, value })
    assert.equal(receipt(a).outcome, 'returned')
    const message = agent.inbox.nextStep.shift()
    assert.deepEqual(message.source.questions.map(q => q.state), ['answered', 'skipped', 'expired'])
    assert.match(message.content[0].text, /Selected options.*second[\s\S]*^Skipped$[\s\S]*Timed out \(no answer\)/m)
    assert.equal(message.source.records.length, 3)
    assert.deepEqual(message.source.records.map(r => r.state), ['answered', 'skipped', 'expired'])
    assert.deepEqual(message.source.records.map(r => r.question), ['Which?', 'Why?', 'Other?'])
    assert.deepEqual(message.source.records[0].selectedOptions.map(o => [o.number, o.label, o.description]), [[2, 'A', 'second']])
    const content = [{ type: 'text', text: JSON.stringify(value) }]
    const event = ptc ? append('tool/ptc-dispatch', { ...child, content, isError: false }) : append('tool/result', { turn: 1, step,
      message: createToolResultMessage({ callId: 'r', isError: false, content }) }, { sourceEventSeqs: [start.seq], surfaceOp: 'append' })
    if (ptc) x.result(root, { isError: true })
    const [record] = await r.records.read('s', [event.seq])
    assert.deepEqual(record.questions[0].selected, [1])
    assert.equal(record.questions[2].state, 'expired')
    r.notices.observe({ agent, message }, false)
    r.notices.stream(markAgentLoopRequest({ sessionId: 's', messages: [message] }))
    assert.deepEqual(r.gaps, [])
  }
})

test('ASK-02 cross-session pause/resume receipts never reveal the foreign batch or change it', async t => {
  const { r, ask, state, write } = await fixture(t)
  const pending = ask()
  const batchId = state().items[0].batchId
  const foreign = r.operate('owner', { generation: r.generation, sessionId: 'other', operationId: 'foreign-1',
    action: 'pause', batchId })
  assert.equal(foreign.status, 'rejected')
  assert.deepEqual(foreign.results, [{ batchId, status: 'rejected' }])
  for (const key of ['question', 'expiresAt', 'revision', 'remainingMs']) assert.equal(Object.hasOwn(foreign, key), false)
  assert.equal(Object.hasOwn(foreign.results[0], 'question'), false)
  assert.equal(Object.hasOwn(foreign.results[0], 'expiresAt'), false)
  assert.equal(state().items[0].paused, false)
  assert.equal(state().items[0].phase, 'open')
  const own = write('pause', { batchId })
  assert.equal(own.status, 'accepted')
  assert.equal(own.results[0].question, 'Which?')
  assert.equal(state().items[0].paused, true)
  write('answer', { batchId, questionId: 'q', selected: [1] })
  await pending
})

test('direct and PTC spill previews require a matching canonical result and never republish the original', async t => {
  const { createToolResultMessage } = await import('@deepseek-ai/dsh-llm')
  const policy = await import('@deepseek-ai/dsh-spill-policy')
  const { r, agent, ask, append, state, write } = await fixture(t)
  const handlers = new Map(), name = 'ask_user_question', x = r.executions
  const store = { async saveText() { return { locator: 'opaque-location', retrievalHint: 'untrusted hint' } } }
  policy.apply({ on: (key, fn) => handlers.set(key, fn), get: key => key === 'spillStore' ? store : undefined,
    logger: { warn() { assert.fail('spill policy could not bound the test content') } } }, { maxInlineTokens: 512 })
  for (const step of [1, 2, 3, 4]) {
    const ptc = step % 2 === 0, args = { questions: [second] }
    const root = { agent, name: ptc ? 'run_code' : name, rootCallId: 'r', callId: 'r', token: {}, arguments: ptc ? {} : args }
    append('step/start', { turn: 1, step })
    const start = append('tool/call', { turn: 1, step, name: root.name, callId: 'r', arguments: JSON.stringify(root.arguments) })
    const child = { rootCallId: 'r', parentCallId: 'r', subCallId: 'c', name, arguments: args }
    const exec = ptc ? { ...child, agent, parent: { token: root.token }, token: {}, callId: 'c' } : root
    const pending = x.execute(root, () => {
      if (!ptc) return ask(args.questions)
      append('tool/ptc-dispatch-start', child)
      return x.execute(exec, () => ask(args.questions))
    })
    write('answer', { batchId: state().items[0].batchId, questionId: 'q2', selected: [], custom: 'private-answer'.repeat(1500) })
    const value = await pending, original = [{ type: 'text', text: JSON.stringify(value) }]
    const content = ptc ? await handlers.get('tools/ptc-dispatch-log')({ exec, subCallId: 'c', name }, async () => original)
      : (await handlers.get('tools/post-execute')(exec, { content: original, value, isError: false }, async () => ({ kind: 'accept' }))).content
    assert.match(content[0].text, /opaque-location/)
    x.result(exec, { isError: false, value: step <= 2 ? value : { answers: [] } })
    const event = ptc ? append('tool/ptc-dispatch', { ...child, content, isError: false }) : append('tool/result', { turn: 1, step,
      message: createToolResultMessage({ callId: 'r', isError: false, content }) }, { sourceEventSeqs: [start.seq], surfaceOp: 'append' })
    if (ptc) x.result(root, { isError: true })
    const rows = await r.records.read('s', [event.seq])
    if (step > 2) { assert.deepEqual(rows, []); continue }
    assert.equal(rows[0].incomplete, true); assert.equal(rows[0].questions[0].state, 'answered')
    assert.doesNotMatch(JSON.stringify(rows), /private-answer|opaque-location|untrusted hint/)
  }
})

test('preserve headings and details from intake through waiting, expiry, and late notification', async t => {
  const { agent, ask, state, set, write } = await fixture(t)
  const original = [{ ...second, header: 'CSV', detail: ' x\n' }, { ...third, question: second.question, header: 'XML', detail: 'y' }]
  const task = ask(structuredClone(original))
  const { batchId } = state().items[0]
  const context = list => list.map(({ header, detail }) => [header, detail])
  assert.deepEqual(context(state().items), context(original))
  set(1100)
  assert.deepEqual(context(state().items), context(original))
  await task
  const initial = agent.inbox.nextStep[0]
  assert.deepEqual(context(initial.source.entries), context(original))
  assert.match(initial.content[0].text, /CSV\nWhy\?\n x\n[\s\S]*XML\nWhy\?\ny/)
  write('answer', { batchId, questionId: second.id, custom: 'x' })
  const late = agent.inbox.nextStep[1]
  assert.deepEqual(context([late.source]), context(original.slice(0, 1)))
  assert.match(late.content[0].text, /CSV\nWhy\?\n x\n/)
})

test('restore the same initial message only after an observed lost claim before model dispatch', async t => {
  const { markAgentLoopRequest } = await import('@deepseek-ai/dsh-llm')
  for (const mode of ['error', 'aborted', 'appended', 'queued', 'sent', 'gap', 'pre-step-cleared']) {
    const { r, ask, state, write, agent, append, channels } = await fixture(t)
    const task = ask()
    write('ignore', { batchId: state().items[0].batchId, questionId: 'q' })
    await task
    const message = agent.inbox.nextStep.shift()
    const claim = () => r.notices.observe({ agent, message, turn: 1 }, false)
    claim()
    const attempt = { turn: 1, step: 2 }
    if (mode !== 'pre-step-cleared') {
      append('step/start', attempt)
      if (mode === 'appended') append('user/message', message, { surfaceOp: 'append' })
      if (mode === 'queued') agent.inbox.nextStep.push(message)
      if (mode === 'sent') r.notices.stream(markAgentLoopRequest({ sessionId: 's', messages: [message] }))
      append('step/end', attempt, mode === 'gap' ? { seq: 100 } : {})
    }
    append('turn/end', { turn: 1, reason: { kind: mode === 'aborted' ? 'aborted' : 'error' } })
    assert.equal(channels.length, 1)
    agent.status = 'idle'
    r.notices.idle(agent)
    r.notices.idle(agent)
    const recovered = ['error', 'aborted'].includes(mode)
    assert.equal(channels.length, recovered ? 2 : 1, mode)
    assert.deepEqual(agent.inbox.nextStep, recovered || mode === 'queued' ? [message] : [], mode)
    if (recovered) {
      claim()
      r.notices.stream(markAgentLoopRequest({ sessionId: 's', messages: agent.inbox.nextStep }))
      assert.equal(r.notices.tracking.size, 0)
      assert.deepEqual(r.gaps, [])
    }
  }
})

test('pre-step failure: move only the original returned notices from next-turn in queue order', async t => {
  const { r, ask, state, write, agent, append } = await fixture(t)
  for (let i = 0; i < 2; i++) {
    const task = ask()
    write('ignore', { batchId: state().items[0].batchId, questionId: 'q' })
    await task
  }
  const messages = agent.inbox.nextStep.splice(0).reverse()
  for (const message of messages) r.notices.observe({ agent, message, turn: 1 }, false)
  const user = [{ id: 'a' }, { id: 'b' }]
  agent.inbox.nextTurn.push(user[0], ...messages, user[1])
  agent.inbox.remove = id => {
    const i = agent.inbox.nextTurn.findIndex(m => m.id === id)
    if (i === -1) return false
    const [message] = agent.inbox.nextTurn.splice(i, 1)
    r.notices.observe({ agent, message }, true)
    return true
  }
  append('turn/end', { turn: 1, reason: { kind: 'error' } })
  agent.status = 'idle'
  r.notices.idle(agent)
  assert.deepEqual(agent.inbox.nextTurn, user)
  assert.deepEqual(agent.inbox.nextStep, messages)
  assert.deepEqual(r.gaps, [])
})

test('late choices carry original descriptions, wake once without repeating text, and sweep only on new intake', async t => {
  const { ask, state, set, agent, idle, write, emitted, channels, r } = await fixture(t)
  const task = ask([question, second, third])
  set(1100)
  const [{ batchId }] = state().items
  assert.deepEqual(await task, { answers: [] })
  set(1100 + 86400001)
  const late = write('answer', { batchId, questionId: 'q', selected: [2] })
  assert.equal(late.late, true)
  assert.equal(emitted[0][1].kind, 'answer')
  assert.match(agent.inbox.nextStep[1].content[0].text, /Which\?[\s\S]*second[\s\S]*Selected answers:.*number":2/)
  write('ignore', { batchId, questionId: 'q2' })
  assert.equal(emitted[1][1].kind, 'ignore')
  agent.status = 'idle'
  idle.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(channels, ['inject', 'steer', 'steer', 'followup'])
  assert.doesNotMatch(agent.inbox.nextStep.at(-1).content[0].text, /Which|second/)
  assert.equal(state().items.length, 1)
  const next = ask()
  assert.equal(write('ignore', { batchId, questionId: 'q3' }).undelivered, true)
  const reject = assert.rejects(next, { code: 'ASK_CANCELLED' })
  await r.disposeAll()
  await reject
})

test('two batches with identical text list two expired items, then one after a late answer', async t => {
  const { ask, state, set, write } = await fixture(t)
  const firstTask = ask([question])
  const secondTask = ask([question])
  set(1100)
  const items = state().items
  assert.equal(items.length, 2)
  assert.notEqual(items[0].batchId, items[1].batchId)
  assert.deepEqual(items.map(item => item.questionId), ['q', 'q'])
  assert.deepEqual(items.map(item => item.question), ['Which?', 'Which?'])
  await firstTask
  await secondTask
  const late = write('answer', { batchId: items[0].batchId, questionId: 'q', selected: [1] })
  assert.equal(late.late, true)
  assert.equal(state().items.length, 1)
  assert.equal(state().items[0].batchId, items[1].batchId)
})

test('late claim is provisional: reject a blocked turn, preserve a returned claim and confirm only the original appended notice', async t => {
  const { ask, state, set, agent, write, channels, r, receipt, append } = await fixture(t)
  const task = ask([question, second, third])
  set(1100)
  const [{ batchId }] = state().items
  await task
  agent.inbox.nextStep.length = 0
  const first = write('answer', { batchId, questionId: 'q', selected: [1] })
  const rejected = agent.inbox.nextStep.shift()
  r.notices.observe({ agent, message: rejected, turn: 1 }, false)
  assert.equal(receipt(first).outcome, 'pending')
  append('turn/end', { turn: 1, reason: { kind: 'blocked' } })
  assert.equal(receipt(first).outcome, 'failed')
  assert.equal(r.notices.tracking.has(rejected.id), false)
  const secondReceipt = write('ignore', { batchId, questionId: 'q2' })
  const returned = agent.inbox.nextStep.shift()
  r.notices.observe({ agent, message: returned, turn: 2 }, false)
  agent.inbox.nextTurn.push(returned)
  append('turn/end', { turn: 2, reason: { kind: 'aborted' } })
  assert.equal(receipt(secondReceipt).outcome, 'pending')
  r.notices.observe({ agent, message: agent.inbox.nextTurn.shift(), turn: 3 }, false)
  append('user/message', { ...returned, id: 'unrelated' }, { surfaceOp: 'append' })
  assert.equal(receipt(secondReceipt).outcome, 'pending')
  append('user/message', returned, { surfaceOp: 'append' })
  assert.equal(receipt(secondReceipt).outcome, 'returned')
  assert.deepEqual(channels, ['inject', 'steer', 'steer'])
})

test('parent termination cancels the still-open child; final policy rejection never publishes late answers', async t => {
  const { r, agent, ask, state, write, receipt, set, channels } = await fixture(t)
  const root = { agent, token: {}, name: 'run_code', callId: 'r', rootCallId: 'r' }
  const args = { questions: [question, second] }
  const child = { agent, token: {}, parent: { token: root.token }, callId: 'child', rootCallId: 'r',
    name: 'ask_user_question', arguments: args }
  const first = r.executions.execute(root, () => r.executions.execute(child, () => ask(args.questions)))
  const partial = write('ignore', { batchId: state().items[0].batchId, questionId: 'q' })
  r.executions.result(root, { isError: true })
  await assert.rejects(first, { code: 'ASK_CANCELLED' })
  assert.equal(receipt(partial).cancelled, true)
  const direct = { ...child, token: {}, parent: undefined }
  const next = r.executions.execute(direct, () => ask(args.questions))
  const accepted = write('ignore', { batchId: state().items[0].batchId, questionId: 'q' })
  set(1100)
  state()
  await next
  r.executions.result(direct, { isError: true, error: { info: { code: 'POLICY' } } })
  assert.equal(receipt(accepted).outcome, 'failed')
  assert.equal(receipt(accepted).cancelled, undefined)
  assert.equal(state().items.length, 0)
  assert.deepEqual(channels, [])
})

test('unknown click ordering does not apply new settings or count later arrivals', async t => {
  const { ask, settings, click, write, set, r, state, receipt } = await fixture(t)
  const first = ask()
  const base = click()
  set(1010)
  const unseen = ask()
  set(1020)
  const ambiguous = ask()
  settings.askExtendMs = 40
  r.refreshConfig()
  set(1040)
  const after = ask()
  const result = write('extend', { ...base, earliest: 1015, latest: 1025 })
  assert.deepEqual(result.results.map(x => x.status), ['uncertain', 'uncertain', 'uncertain', 'excluded'])
  assert.equal(result.status, 'rejected')
  assert.deepEqual(state().items.map(x => x.expiresAt), [1100, 1110, 1120, 1140])
  const ordered = write('extend', { ...base, earliest: 1012, latest: 1014 })
  assert.deepEqual(ordered.results.map(x => x.status), ['extended', 'extended', 'excluded', 'excluded'])
  assert.deepEqual(receipt(result), result)
  set(1200)
  state()
  await Promise.all([first, unseen, ambiguous, after])
})

test('follow keeps the same unfinished question across deadline and final tool result without accepting early late submissions', async t => {
  const { ctx, r, agent, ask, state, set, timers, write, channels } = await fixture(t)
  const { RemoteAccessService } = await import('@deepseek-ai/dsh-api-remote-access')
  new RemoteAccessService(ctx)
  const signal = new AbortController().signal
  const receiver = ctx.extend({ invocation: { request: { namespace: 'async-tools-ask', method: 'follow' },
    peer: { principal: { kind: 'owner' } }, signal } }).get('asyncToolsAsk')
  const exec = { agent, token: {}, name: 'ask_user_question', callId: 'ask', rootCallId: 'ask', arguments: { questions: [second] } }
  const pending = r.executions.execute(exec, () => ask([second]))
  const frames = receiver.follow({ action: 'follow', sessionId: 's' }, signal)
  const [before] = (await frames.next()).value.items
  assert.equal(before.phase, 'open')
  const next = frames.next()
  set(1100)
  timers[0].callback()
  const [during] = (await next).value.items
  assert.deepEqual(during, { ...before, phase: 'settling' })
  const target = { batchId: before.batchId, questionId: before.questionId }
  assert.equal(write('answer', { ...target, custom: 'draft' }).status, 'rejected')
  assert.equal(write('ignore', target).status, 'rejected')
  assert.deepEqual(channels, [])
  assert.equal(r.discover(() => true).sessions.length, 0)
  assert.equal(state().items.length, 1)
  r.executions.result(exec, { isError: false, value: await pending })
  assert.deepEqual((await frames.next()).value.items, [{ ...before, phase: 'expired' }])
  assert.equal(write('answer', { ...target, custom: 'submitted' }).late, true)
  await frames.return()
})

for (const mode of ['legacy', 'timed']) test(`native ${mode} tool projects header, not extra detail, into the request and record`, async t => {
  const { ToolsService } = await import('@deepseek-ai/dsh-tools')
  const { ToolStep, NativeToolRegistry, executeToolBatch, ToolExecutionPipeline } = await import('@deepseek-ai/dsh-tools/pipeline')
  const askTool = await import('@deepseek-ai/dsh-tool-ask-user')
  const { ctx, agent, r, append, write, state, receipt } = await fixture(t)
  ctx.provide('systemPrompt', { tools() {} })
  new ToolsService(ctx)
  ctx.tools.setRoot(new NativeToolRegistry())
  askTool.apply(ctx, { mode, timeout: 1 })
  agent.ctx = ctx
  agent.session.append = append
  ctx.on('tools/execute', (exec, next) => r.executions.execute(exec, next), { global: true, prepend: true })
  ctx.on('tools/result', (exec, result) => r.executions.result(exec, result), { global: true })
  // Even the full first-use payload supplied through the model tool loses its
  // Host-only detail. It must remain an ordinary, answerable question.
  const mimic = blockingDeadlines() ? (await firstUse()).CUA_FIRST_USE_QUESTION : { ...question, id: 'cua-first-use' }
  const questions = [{ ...question, header: 'CSV', detail: 'not forwarded' }, mimic]
  const calls = [{ name: 'ask_user_question', id: 'tool', arguments: JSON.stringify({ questions }) }]
  const pending = executeToolBatch({ calls, log: { turn: 2, step: 3 }, agent, signal: new AbortController().signal,
    toolStep: ToolStep.capture(ctx.tools, agent) }, new ToolExecutionPipeline(ctx, ctx.tools))
  await new Promise(resolve => setImmediate(resolve))
  const [item] = state().items
  if (!item) assert.fail(JSON.stringify(await pending))
  assert.equal(item.header, 'CSV')
  assert.equal(Object.hasOwn(item, 'detail'), false)
  const copy = state().items[1]
  assert.equal(copy.questionId, mimic.id)
  assert.equal(Object.hasOwn(copy, 'detail'), false)
  const decision = write('ignore', { batchId: item.batchId, questionId: 'q' })
  assert.equal(decision.outcome, 'pending')
  write('ignore', { batchId: item.batchId, questionId: mimic.id })
  const { results } = await pending
  assert.deepEqual(results[0].result.value, { answers: [] })
  assert.equal(receipt(decision).outcome, 'returned')
  const [row] = await r.records.read('s', [2])
  assert.equal(row.questions[0].state, 'skipped')
  assert.equal(row.questions[1].state, 'skipped')
  assert.equal(Object.hasOwn(row.questions[1], 'detail'), false)
  assert.equal(row.questions[0].header, 'CSV')
  assert.equal(Object.hasOwn(row.questions[0], 'detail'), false)
  assert.match(agent.inbox.nextStep[0].content[0].text, /CSV/)
  assert.doesNotMatch(JSON.stringify(agent.inbox.nextStep), /not forwarded/)
})

test('actual Gateway dispatch filters discovery, scopes write and receipt, ends revoked streams and rechecks async reads', async t => {
  const { TypertGatewayService } = await import('@deepseek-ai/dsh-api-gateway')
  const { RemoteAccessService } = await import('@deepseek-ai/dsh-api-remote-access')
  const { ctx, r, agent, ask, input, click } = await fixture(t)
  ctx.provide('typert', { local: { get() {}, hasSeen: () => false }, lookups: { definitions: () => [] }, resources: { entries: () => [] } })
  const gateway = new TypertGatewayService(ctx, {}), access = new RemoteAccessService(ctx)
  const namespace = 'async-tools-ask', grant = method => `${namespace}/${method}`
  const actions = ['session/state', 'session/list', 'session/events', ...['state', 'record', 'receipt', 'autoExtend', 'discover', 'follow', 'pause', 'resume'].map(grant)]
  access.registerPolicy('share-viewer', { bindings: () => [
    { resource: { kind: 'global' }, role: { actions: [grant('discover')] } },
    { resource: { kind: 'session', id: 's' }, role: { actions } },
  ] })
  const viewer = { kind: 'share-viewer', shareId: 'share', actor: { providerId: 'p', tenantId: 't', subjectId: 'reader' } }
  const signal = new AbortController().signal
  const request = (submission, principal = viewer) => ({ namespace, method: submission.action, peer: { signal, principal }, args: { submission } })
  const invoke = (...args) => gateway.invoke(request(...args))
  const opened = ask()
  const privateAgent = { ...agent, id: 'private' }, secret = r.take({ questions: [second] }, privateAgent)
  const stream = await gateway.stream(request({ action: 'discover' }))
  const iter = stream[Symbol.asyncIterator]()
  const frame = (await iter.next()).value
  assert.deepEqual(frame.sessions.map(x => x.sessionId), ['s'])
  assert.doesNotMatch(JSON.stringify(frame), /Which|Why|private|batchId/)
  const state = await invoke({ action: 'state', sessionId: 's' })
  const following = await gateway.stream(request({ action: 'follow', sessionId: 's' }))
  const details = following[Symbol.asyncIterator]()
  assert.deepEqual((await details.next()).value, state)
  await assert.rejects(invoke({ action: 'state', sessionId: 'private' }))
  const batchId = state.items[0].batchId
  const automatic = input('autoExtend', { batchId, ...click() })
  await assert.rejects(invoke(automatic))
  actions.push(grant('answer'))
  const extended = await invoke(automatic)
  assert.equal(extended.status, 'accepted')
  assert.equal((await details.next()).value.items[0].expiresAt, 1210)
  // Pause and resume are declared to remote access, while the service-level
  // authorization also requires the manual extension grant.
  const pause = input('pause', { batchId })
  await assert.rejects(invoke(pause))
  actions.push(grant('extend'))
  const paused = await invoke(pause)
  assert.equal(paused.status, 'accepted')
  assert.equal(paused.results[0].status, 'paused')
  const resumed = await invoke(input('resume', { batchId }))
  assert.equal(resumed.status, 'accepted')
  assert.equal(resumed.results[0].status, 'resumed')
  await details.return()
  const read = { ...automatic, action: 'receipt', operation: 'autoExtend' }
  assert.equal((await invoke(read, { kind: 'owner' })).status, 'unknown')
  assert.equal((await invoke(read, { ...viewer, actor: { ...viewer.actor, displayName: 'new' } })).status, 'accepted')
  const gate = Promise.withResolvers(), started = Promise.withResolvers()
  r.records.read = async () => { started.resolve(); return gate.promise }
  const reading = invoke({ action: 'record', sessionId: 's', seqs: [1] })
  await started.promise
  actions.splice(actions.indexOf('session/events'), 1)
  gate.resolve(['private'])
  await assert.rejects(reading)
  actions.splice(actions.indexOf(grant('discover')), 1)
  access.invalidate()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await iter.next()).done, true)
  assert.equal(r.listeners.size, 0)
  await invoke(input('answer', { batchId, questionId: 'q', selected: [1] }))
  assert.equal((await opened).answers.length, 1)
  const rejected = assert.rejects(secret, { code: 'ASK_CANCELLED' })
  await r.disposeAll()
  await rejected
})
