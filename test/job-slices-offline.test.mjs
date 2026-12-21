import test from 'node:test'
import assert from 'node:assert/strict'
import { indexRead, renderSlice } from '../lib/delivery-slices.js'
import { jobOutcomeLines, renderJobRead } from '../lib/jobs-render.js'

const job = { id: 'unicode', status: 'completed', exitCode: 0 }
const page = (slot, limit, opts = {}) => renderSlice(slot, {
  lang: 'en', limit, maxResultChars: limit, spillLimit: 2000, spillMax: 2000, canWait: true, ...opts,
})

test('UTF-16 ranges partition the original once without cutting a surrogate pair', () => {
  const result = '😀a🚀b\n😀😀cd🚀e\n🧪f🌸'
  for (let limit = 2; limit < result.length; limit++) {
    const slot = indexRead({ job, result })
    const visited = new Set()
    while (slot.pending.length) {
      const part = page(slot, limit)
      assert.ok(part.body.isWellFormed())
      assert.ok(part.chars <= limit && part.chars > 0)
      for (const [a, b] of part.ranges) {
        assert.ok(result.slice(a, b).isWellFormed())
        assert.ok(part.body.includes(result.slice(a, b)))
        for (let i = a; i < b; i++) {
          assert.ok(!visited.has(i))
          visited.add(i)
        }
      }
      part.commit()
    }
    assert.equal(visited.size, result.length)
    const direct = renderJobRead('en', job.id, { job, result }, { maxResultChars: limit })
    assert.ok(direct.text.isWellFormed() && direct.remainder.isWellFormed())
    assert.doesNotMatch(direct.text, /async_wait|end of the result/)
  }
})

test('one remaining unit leaves an oversized character intact; a later allocation resumes it', () => {
  const slot = indexRead({ job, result: '🧪x' })
  for (const maxResultChars of [1, 20]) {
    const part = page(slot, 1, { maxResultChars })
    assert.equal(part.chars, 0)
    assert.deepEqual(part.ranges, [])
    assert.equal(part.body.includes('at least 2'), maxResultChars === 1)
    assert.ok(part.body.isWellFormed())
    part.commit()
    assert.deepEqual(slot.pending, [[0, 3]])
  }
  assert.match(page(slot, 3).body, /🧪x/)
  assert.doesNotMatch(page(slot, 1, { canWait: false }).body, /async_wait|at least 2/)
})

test('a signal, nonzero exit and confirmed runner failure are independent facts', () => {
  const facts = jobOutcomeLines('en', { status: 'killed', exitCode: -9, detail: 'not started; signal: SIGTERM' })
  assert.equal(facts.length, 3)
  assert.match(facts.join('\n'), /-9[\s\S]*SIGTERM[\s\S]*didn’t start/)
  assert.deepEqual(jobOutcomeLines('en', { status: 'completed', kind: 'custom' }, false), [])
  assert.match(jobOutcomeLines('en', { status: 'failed', kind: 'workflow' }, true)[0], /couldn’t be confirmed/)
})
