import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createAskStore, countdown, hasAnswer, selectOption, toAnswer } from '../client/ask/askStore.js'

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
  const draft = { selected: ['A'], custom: '  Details  ' }
  const single = selectOption({}, draft, 'B')
  assert.deepEqual(toAnswer('q', single), { id: 'q', selected: ['B'] })
  const multi = selectOption({ multiSelect: true }, draft, 'B')
  assert.deepEqual(toAnswer('q', multi), { id: 'q', selected: ['A', 'B'], custom: 'Details' })
  assert.deepEqual(selectOption({ multiSelect: true }, multi, 'B'), draft)
  assert.equal(hasAnswer({ selected: [], custom: '  ' }), false)
  assert.equal(hasAnswer({ selected: [], custom: 'two\nlines' }), true)
  assert.equal(hasAnswer(draft), true)
})

test('the countdown reflects elapsed wall time and cannot go negative', () => {
  assert.equal(countdown(180_000, 400), '3:00')
  assert.equal(countdown(180_000, 178_001), '0:02')
  assert.equal(countdown(180_000, 190_000), '0:00')
})
