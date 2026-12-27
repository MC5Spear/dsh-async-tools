import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import {
  createAskStore, countdown, firstMissing, hasAnswer, optionDisplay, selectOption, toAnswer,
} from '../client/ask/askStore.js'

test('the chip and dock share a stream, preserving active questions when switched off', async () => {
  const frames = []
  const sessions = new Map()
  let reset, lastOperation
  const connect = createAskStore({
    async *watch(id, signal) {
      const channel = new TransformStream()
      frames.push({ id, signal })
      sessions.set(id, channel.writable.getWriter())
      signal.addEventListener('abort', () => sessions.get(id).close(), { once: true })
      yield { topLevel: true, enabled: true, batches: [{ id: 'batch' }] }
      yield *channel.readable
    },
    async setSessionOverride(id, enabled) {
      await sessions.get(id).write({ topLevel: true, enabled, override: enabled, batches: [{ id: 'batch' }] })
      return { ok: true }
    },
    async operate(id, op) {
      lastOperation = { id, op }
      return { ok: true }
    },
  }, cb => { reset = cb })
  const store = connect('root')
  const stopChip = store.subscribe(() => {})
  const stopDock = connect('root').subscribe(() => {})
  await setImmediate()
  assert.equal(frames.length, 1)
  assert.equal(store.snapshot().enabled, true)
  await store.toggle()
  await setImmediate()
  assert.equal(store.snapshot().override, false)
  assert.deepEqual(store.snapshot().batches, [{ id: 'batch' }])
  await store.operate('batch', { type: 'pause' })
  assert.deepEqual(lastOperation, { id: 'root', op: { batchId: 'batch', type: 'pause' } })
  reset()
  await setImmediate()
  assert.equal(frames.length, 2)
  assert.equal(frames[0].signal.aborted, true)
  stopChip()
  assert.equal(frames[1].signal.aborted, false)
  stopDock()
  assert.equal(frames[1].signal.aborted, true)
  assert.notEqual(connect('root'), store)
})

test('single choices replace free text and multi-select keeps a free-text supplement', () => {
  const draft = { selected: [0], custom: '  Details  ' }
  const options = [{ label: 'A', description: 'local' }, { label: 'A', description: 'remote' }]
  const single = selectOption({ options }, draft, 1)
  assert.deepEqual(toAnswer('q', single), { id: 'q', selected: [1] })
  const multi = selectOption({ options, multiSelect: true }, draft, 1)
  assert.deepEqual(toAnswer('q', multi), { id: 'q', selected: [0, 1], custom: 'Details' })
  assert.deepEqual(selectOption({ options, multiSelect: true }, multi, 1), draft)
  assert.equal(hasAnswer({ selected: [], custom: '  ' }), false)
  assert.equal(hasAnswer({ selected: [], custom: 'two\nlines' }), true)
  assert.equal(hasAnswer(draft), true)
})

test('only explicit skips and nonblank answers count toward batch submission', () => {
  const questions = ['a', 'b', 'c', 'd'].map(id => ({ id }))
  const drafts = new Map([
    ['a', { selected: [], skipped: true }],
    ['b', { selected: [], custom: ' ' }],
    ['d', { selected: [0] }],
  ])
  assert.equal(firstMissing(questions, drafts), 1)
  drafts.set('b', { selected: [], custom: 'details' })
  assert.equal(firstMissing(questions, drafts), 2)
  drafts.set('c', { selected: [1] })
  assert.equal(firstMissing(questions, drafts), -1)
  assert.deepEqual(toAnswer('a', drafts.get('a')), { id: 'a', selected: [] })
  const multi = { multiSelect: true }
  const picked = selectOption(multi, drafts.get('a'), 0)
  drafts.set('a', selectOption(multi, picked, 0))
  assert.equal(firstMissing(questions, drafts), 0)
})

test('recommended options accept the host suffix or flag without altering the original option', () => {
  for (const label of ['Local (Recommended)', 'Local（推荐）', 'Local (recommended) ']) {
    const option = { label }
    assert.deepEqual(optionDisplay(option), { text: 'Local', recommended: true })
    assert.equal(option.label, label)
  }
  assert.deepEqual(optionDisplay({ label: 'Local', recommended: true }), { text: 'Local', recommended: true })
  assert.deepEqual(optionDisplay({ label: 'Recommended reading' }), { text: 'Recommended reading', recommended: false })
})

test('a session switch preserves drafts until each batch leaves its watch snapshot', async () => {
  const first = { id: 'first', answers: [{ id: 'skip', selected: [] }] }
  const second = { id: 'second', answers: [] }
  let batches = [first, second]
  const connect = createAskStore({
    async *watch(id, signal) {
      yield { batches }
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    },
  }, () => {})
  async function visit(id) {
    const store = connect(id)
    const leave = store.subscribe(() => {})
    await setImmediate()
    leave()
    return store
  }
  const original = await visit('draft-session')
  const drafts = original.drafts(first)
  assert.equal(drafts.get('skip').skipped, true)
  drafts.set('a', { selected: [1], custom: 'half finished' })
  original.saveDrafts(first.id, drafts)
  original.saveDrafts(second.id, new Map([['b', { selected: [0] }]]))
  const other = await visit('other-session')
  assert.equal(other.drafts(first).has('a'), false)
  const restored = await visit('draft-session')
  assert.notEqual(restored, original)
  assert.deepEqual(restored.drafts(first), drafts)
  batches = [second]
  const partial = await visit('draft-session')
  assert.equal(partial.drafts(first).has('a'), false)
  assert.deepEqual(partial.drafts(second).get('b'), { selected: [0] })
  batches = []
  assert.equal((await visit('draft-session')).drafts(second).size, 0)
})

test('the countdown reflects elapsed wall time and cannot go negative', () => {
  assert.equal(countdown(180_000, 400), '3:00')
  assert.equal(countdown(180_000, 178_001), '0:02')
  assert.equal(countdown(180_000, 190_000), '0:00')
})
