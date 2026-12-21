import test from 'node:test'
import assert from 'node:assert/strict'
import { compactRead, confirmPrefix, recoveryCost, RECOVERY_BYTES } from '../lib/delivery-recovery.js'
import { indexRead, renderSlice } from '../lib/delivery-slices.js'

const job = { id: 'x', status: 'completed', exitCode: 0 }
function record(text, ranges = [[0, text.length, 100]]) {
  const slot = indexRead({ job, result: text })
  slot.pending = []
  slot.unconfirmed = ranges
  return slot
}

test('recovery-only storage charges exact buffers, including a record one UTF-16 unit over quota', () => {
  const length = (RECOVERY_BYTES - 1024 - 128) / 2
  const tooLarge = record('A'.repeat(length + 1))
  assert.equal(compactRead(tooLarge, RECOVERY_BYTES, 0), 0)
  assert.equal(tooLarge.parts.at(-1).length, length + 1)
  const exact = record('🚀'.repeat(length / 2))
  assert.equal(compactRead(exact, RECOVERY_BYTES, 0), RECOVERY_BYTES)
  assert.equal(exact.parts, undefined)
  assert.equal(exact.read, undefined)
  assert.equal(recoveryCost(exact), RECOVERY_BYTES)
  const first = renderSlice(exact, { current: job, lang: 'en', limit: 5, recover: true, canWait: true })
  assert.match(first.body, /characters 1–4[\s\S]*🚀🚀/)
  first.commit()
  assert.equal(exact.unconfirmed[0][0], 0)
  assert.equal(confirmPrefix(exact, first.ranges, 20), true)
  assert.equal(exact.unconfirmed[0][0], 4)
  assert.equal(recoveryCost(exact), RECOVERY_BYTES)
  assert.equal(confirmPrefix(exact, first.ranges, 30), false)
})

test('disjoint recovery blocks retain separate deadlines, offsets, order and whole-block costs', () => {
  const slot = record('0123456789', [[7, 10, 90], [0, 2, 120]])
  assert.equal(compactRead(slot, RECOVERY_BYTES, 10), 1024 + 256 + 10)
  assert.equal(slot.unconfirmed[0][3].buffer.byteLength, 6)
  assert.equal(slot.unconfirmed[1][3].buffer.byteLength, 4)
  assert.equal(confirmPrefix(slot, [[7, 10, 90]], 80), true)
  assert.equal(recoveryCost(slot), 1024 + 128 + 4)
  assert.equal(confirmPrefix(slot, [[0, 2, 120]], 120), false)
  assert.equal(confirmPrefix(slot, [[0, 2, 120]], 100), true)
  assert.equal(recoveryCost(slot), 0)
})

test('an overlapping, incomplete, expired or in-flight read never loses its source', () => {
  for (const overrides of [{ unconfirmed: [[0, 3, 50], [2, 4, 80]] }, { pending: [[2, 4]] },
    { unconfirmed: [[0, 5, 30]] }, { unconfirmed: [[0, 3, 5]] }, { carrier: {} },
    { read: { job: { ...job, output: { spillPaths: ['path'] } } } }]) {
    const slot = Object.assign(record('abcd'), overrides)
    assert.equal(compactRead(slot, RECOVERY_BYTES, 10), 0)
    assert.equal(slot.parts.at(-1), 'abcd')
  }
})
