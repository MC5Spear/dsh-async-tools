import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { Session } from '@deepseek-ai/dsh-session-store'
import { buildSessionHeader } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { validateStoredEvents, SessionFormatUnsupportedError } from '@deepseek-ai/dsh-session-persistence'
import { UserQuestionService } from '@deepseek-ai/dsh-user-questions'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway'
import { contribution } from '../lib/ask/contract.js'
import { installAsk } from '../lib/ask/service.js'

const questions = [
  { id: 'a', question: 'Choose a value', options: [{ label: 'One' }, { label: 'Two' }] },
  { id: 'b', question: 'Name?' },
  { id: 'c', question: 'Continue?' },
]
const first = { id: 'a', selected: [0] }
const hostFirst = { id: 'a', selected: ['One'] }
const choices = [
  { label: 'Default', description: 'Local' },
  { label: 'Default', description: 'Remote' },
  { label: 'Other', description: 'Enter a path' },
]

function fixture(t, { events, origin } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 123456789 })
  const ctx = new Context()
  const id = 'ask-test'
  const config = {
    askTakeover: { mode: 'perPreset', presets: ['mine'] }, uiLang: 'auto', agentLang: 'en',
    askTimeoutSec: 10, askExtendSec: 20, askAutoExtendSec: 15,
  }
  const header = buildSessionHeader(id, { origin })
  const data = new ArraySessionData({ header, events: events ?? [], inheritedEventCount: 0 })
  const session = Session.fromData(data, { mode: events ? 'restore' : 'create' })
  const messages = []
  const agent = {
    id, ctx, session, status: 'running', preset: 'mine',
    inject: message => messages.push(['inject', message.content[0].text]),
    steer: message => messages.push(['steer', message.content[0].text]),
    followup: message => messages.push(['followup', message.content[0].text]),
  }
  ctx.provide('agents', new Map([[id, agent]]))
  ctx.provide('agentPresets', { composedPreset: () => agent.preset })
  new TypertRegistry(ctx)
  const gateway = new TypertGatewayService(ctx, {})
  const host = new UserQuestionService(ctx)
  const fallback = { answers: [{ id: 'native', selected: [] }] }
  ctx.on('user-questions/request', () => fallback)
  const service = installAsk(ctx, () => config)
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const invoke = (method, args = {}) => gateway.invoke({
    namespace: 'asyncToolsAsk', method, peer, args: { sessionId: id, ...args },
  })
  const state = () => invoke('state')
  const toggle = enabled => invoke('setSessionOverride', { enabled })
  const ask = (extra = {}) => host.ask({ agent, questions, ...extra })
  const operate = async (type, extra = {}) => {
    const [batch] = (await state()).batches
    const result = await invoke('operate', { op: { batchId: batch.id, type, ...extra } })
    return result.batches[0]
  }
  const tick = ms => t.mock.timers.tick(ms)
  t.after(() => ctx.fiber.dispose())
  return { agent, ask, config, ctx, fallback, gateway, host, id, messages, operate, peer, service, session, state, tick, toggle }
}

test('Client registry accepts the four remote descriptors independently of the Host', async () => {
  const client = new Context()
  new TypertRegistry(client)
  client.typert.remotes.register(contribution)
  assert.deepEqual(client.typert.remotes.list().map(d => d.method).sort(),
    ['operate', 'setSessionOverride', 'state', 'watch'])
  await client.fiber.dispose()
})

test('host storage rejects unmarked custom events and restores the plugin record', async t => {
  const { toggle, session } = fixture(t)
  const bare = Session.fromData(new ArraySessionData({
    header: session.header, events: [], inheritedEventCount: 0,
  }), { mode: 'create' })
  bare.append('async-tools/ask-takeover', { enabled: true })
  const unsafe = structuredClone(await bare.readEvents())
  assert.throws(() => validateStoredEvents(session.header, unsafe), SessionFormatUnsupportedError)
  await toggle(true)
  await toggle(false)
  const events = validateStoredEvents(session.header, structuredClone(await session.readEvents()))
  assert.equal(events.at(-1).type, 'plugin:async-tools/ask-takeover')
  assert.equal(events.at(-1).ignorable, true)
  assert.deepEqual(events.at(-1).data, { enabled: false })
  const restored = Session.fromData(new ArraySessionData({
    header: session.header, events, inheritedEventCount: 0,
  }), { mode: 'restore' })
  const ctx = new Context()
  ctx.provide('agents', new Map([[session.id, { session: restored, id: session.id, ctx }]]))
  const service = installAsk(ctx, () => ({ askTakeover: { mode: 'all' } }))
  assert.equal((await service.state(session.id)).enabled, false)
  await ctx.fiber.dispose()
})

test('Typert stream follows preset, live config and explicit per-session false', async t => {
  const { agent, config, ctx, gateway, id, peer, service, toggle } = fixture(t)
  const watch = await gateway.stream({ namespace: 'asyncToolsAsk', method: 'watch', args: { sessionId: id }, peer })
  const iterator = watch[Symbol.asyncIterator]()
  assert.equal((await iterator.next()).value.enabled, true)
  agent.preset = 'standard'
  ctx.emit('agent-preset/selected', id, agent.preset)
  assert.equal((await iterator.next()).value.enabled, false)
  config.askTakeover.mode = 'all'
  config.uiLang = 'zh'
  service.refresh()
  const { value } = await iterator.next()
  assert.equal(value.enabled, true)
  assert.equal(value.uiLang, 'zh')
  assert.equal(value.override, null)
  await toggle(false)
  assert.equal((await iterator.next()).value.override, false)
  await iterator.return()
  assert.equal(service.subscribers.size, 0)
})

test('native fallback handles off, disallowed presets, timed notifications and decisions', async t => {
  const { ask, config, agent, fallback, service, state } = fixture(t)
  config.askTakeover.mode = 'off'
  assert.deepEqual(await ask(), fallback)
  config.askTakeover.mode = 'perPreset'
  agent.preset = 'another'
  assert.deepEqual(await ask(), fallback)
  config.askTakeover.mode = 'all'
  assert.deepEqual(await ask({ timeoutMs: 1000 }), fallback)
  assert.deepEqual(await ask({ questions: [{ ...questions[0], detail: 'Plan',
    intent: { kind: 'plan-review', approve: 'One' } }] }), fallback)
  assert.equal(await service.request({ agent, questions, intent: 'approval' }, () => fallback), fallback)
  assert.deepEqual(await service.request({ agent, questions: [...questions, { intent: {} }] }, () => fallback), fallback)
  assert.deepEqual((await state()).batches, [])
})

test('subagents and unrelated sessions cannot operate the switch or access batches', async t => {
  const { ask, agent, service, state, toggle, fallback } = fixture(t, { origin: 'subagent' })
  assert.equal((await state()).topLevel, false)
  assert.equal((await service.state('other')).topLevel, false)
  await assert.rejects(toggle(true), /root session/)
  await assert.rejects(ask(), error => error.code === 'DELEGATED_CALLER')
  assert.equal(await service.request({ agent, questions }, () => fallback), fallback)
})

test('turning off leaves a live batch answerable, with one automatic extension and no extra bubble', async t => {
  const { ask, fallback, messages, operate, state, tick, toggle } = fixture(t)
  const pending = ask()
  await setImmediate()
  tick(1000)
  assert.equal((await operate('answer', { answer: first })).remainingMs, 24000)
  assert.equal((await operate('autoExtend')).remainingMs, 24000)
  await toggle(false)
  assert.deepEqual(await ask(), fallback)
  assert.equal((await state()).batches.length, 1)
  const answers = [first, { id: 'b', selected: [], custom: 'abc' }, { id: 'c', selected: [] }]
  await operate('submit', { answers })
  assert.deepEqual(await pending, { answers: [hostFirst, ...answers.slice(1)] })
  assert.deepEqual(messages, [])
  assert.deepEqual((await state()).batches, [])
})

test('Host owns timed and indefinite waits, pauses only on request and supports independent late replies', async t => {
  const { agent, host, messages, operate, state, tick, toggle } = fixture(t)
  const pending = host.askTimed({ agent, questions }, 'short-foreground', 1000)
  await setImmediate()
  tick(2000)
  assert.equal((await operate('extend')).remainingMs, 28000)
  assert.equal((await operate('pause')).paused, true)
  tick(120000)
  assert.equal((await operate('resume')).remainingMs, 28000)
  assert.equal((await operate('answer', { answer: first })).remainingMs, 28000)
  tick(28000)
  assert.deepEqual(await pending, { answers: [hostFirst] })
  assert.deepEqual(messages.map(x => x[0]), ['inject'])
  assert.match(messages[0][1], /not permission/)
  await toggle(false)
  const [batch] = (await state()).batches
  assert.equal(batch.expired, true)
  assert.deepEqual(batch.questions.map(q => q.id), ['b', 'c'])
  await operate('lateAnswer', { answer: { id: 'b', selected: [], custom: 'abc' } })
  assert.deepEqual(messages[1], ['steer', 'Late reply to “Name?” — abc'])
  agent.status = 'idle'
  await operate('lateSkip', { questionId: 'c' })
  assert.equal(messages[2][0], 'followup')
  assert.match(messages[2][1], /Continue\?/)
  assert.deepEqual((await state()).batches, [])
})

test('the panel keeps option indices and the host receives descriptions only for duplicate labels', async t => {
  const { ask, operate } = fixture(t)
  const pending = ask({ questions: [
    { ...questions[0], multiSelect: true, options: choices },
    { ...questions[1], options: [{ label: 'Same' }, { label: 'Same' }] },
  ] })
  await setImmediate()
  for (const index of ['Default', -1, 0.5, choices.length]) {
    await assert.rejects(operate('answer', { answer: { id: 'a', selected: [index] } }), /Invalid answer/)
  }
  const answer = { id: 'a', selected: [1, 2], custom: 'Also test' }
  assert.deepEqual((await operate('answer', { answer })).answers, [answer])
  await operate('submit', { answers: [answer, { id: 'b', selected: [1] }] })
  assert.deepEqual(await pending, { answers: [
    { ...answer, selected: ['Default · Remote', 'Other'] },
    { id: 'b', selected: ['Same · #2'] },
  ] })
})

test('an incomplete submission cannot turn an omitted question into an explicit skip', async t => {
  const { ask, operate, state, tick } = fixture(t)
  const pending = ask()
  await setImmediate()
  await operate('skip', { questionId: 'c' })
  await assert.rejects(operate('submit', { answers: [first, { id: 'c', selected: [] }] }), /Invalid answer/)
  tick(10000)
  assert.deepEqual(await pending, { answers: [{ id: 'c', selected: [] }] })
  assert.deepEqual((await state()).batches[0].questions.map(q => q.id), ['a', 'b'])
})

test('timeout text, late answers and skips distinguish identical prompts by header', async t => {
  const { agent, ask, messages, operate, tick } = fixture(t)
  const pending = ask({ questions: [
    { id: 'a', question: 'Where?', header: 'Test', options: choices },
    { id: 'b', question: 'Where?', header: 'Build' },
  ] })
  await setImmediate()
  tick(10000)
  assert.deepEqual(await pending, { answers: [] })
  assert.match(messages[0][1], /Test · Where\?\nBuild · Where\?/)
  const replies = []
  agent.steer = message => replies.push(message)
  await operate('lateAnswer', { answer: { id: 'a', selected: [0] } })
  await operate('lateSkip', { questionId: 'b' })
  assert.equal(replies[0].content[0].text, 'Late reply to “Test · Where?” — Default · Local')
  assert.match(replies[1].content[0].text, /skipped “Build · Where\?”/)
  assert.deepEqual(replies.map(message => message.source), [
    { kind: 'dsh-async-tools', messageType: 'ask-late', reply: { header: 'Test', question: 'Where?', answer: 'Default · Local' } },
    { kind: 'dsh-async-tools', messageType: 'ask-skipped', reply: { header: 'Build', question: 'Where?' } },
  ])
})

test('pause disarms auto-extension, skip is explicit and an edited answer returns to the late queue', async t => {
  const { ask, operate, state, tick } = fixture(t)
  const pending = ask({ wait: { callId: 'unlimited' } })
  await setImmediate()
  await operate('pause')
  await operate('resume')
  await operate('autoExtend')
  await operate('answer', { answer: first })
  await operate('clear', { questionId: 'a' })
  await operate('skip', { questionId: 'b' })
  tick(10000)
  assert.deepEqual(await pending, { answers: [{ id: 'b', selected: [] }] })
  assert.deepEqual((await state()).batches[0].questions.map(q => q.id), ['a', 'c'])
})

test('turn cancellation clears even a paused batch without leaving a late reply', async t => {
  const { ask, operate, state, tick, messages } = fixture(t)
  const controller = new AbortController()
  const pending = ask({ signal: controller.signal })
  await setImmediate()
  await operate('pause')
  controller.abort()
  await assert.rejects(pending, error => error.code === 'ASK_ABORTED')
  tick(30000)
  assert.deepEqual((await state()).batches, [])
  assert.deepEqual(messages, [])
})
