import test from 'node:test'
import assert from 'node:assert/strict'
import { indexRead, renderSlice } from '../lib/delivery-slices.js'

const read = (text, { result, kind, status = 'completed', exitCode = 0 } = {}) => ({
  job: { id: 'x', owner: 'owner', kind, status, exitCode },
  chunks: text === undefined ? [] : [{ channel: 'stdout', text }],
  ...(result === undefined ? {} : { result }),
})
const page = (slot, current, limit = 12000) => renderSlice(slot, {
  lang: 'en', limit, spillLimit: 0, spillMax: 0, recover: false, canWait: false, current, maxResultChars: 12000,
})

test('a whole result that fits the limit is delivered without a cut or omission note', () => {
  // Multi-line result without a trailing newline: aligning the cut at the end
  // used to drop the last character and add an empty "0 characters omitted."
  const text = 'alpha\nbeta'
  const slot = indexRead(read(text), 'en')
  const rendered = page(slot, read(text).job)
  assert.equal(rendered.body, 'Job x: Finished\nalpha\nbeta')
  assert.equal(rendered.chars, text.length)
  assert.equal(rendered.statusLine, 'Job x: Finished')
  assert.equal(rendered.statusLine, rendered.body.split('\n')[0])
  assert.equal(/omitted|省略/.test(rendered.body), false, rendered.body)
  assert.equal(/This part|以下内容/.test(rendered.body), false, rendered.body)
})

test('a fitting workflow JSON result is delivered whole', () => {
  const json = '{\n  "answer": 42\n}'
  const slot = indexRead(read(undefined, { result: json, kind: 'workflow' }), 'en')
  const rendered = page(slot, read(undefined, { result: json, kind: 'workflow' }).job)
  assert.equal(rendered.body, `Job x: Finished\n${json}`)
  assert.equal(rendered.chars, json.length)
  assert.equal(rendered.body.endsWith('}'), true)
  assert.equal(/outcome|couldn’t be confirmed/.test(rendered.body), false)
})

test('a continuation slice is charged the characters it actually displays', () => {
  const text = 'word\n'.repeat(100)
  const source = read(text)
  const slot = indexRead(source, 'en')
  const opts = {
    lang: 'en', limit: 60, spillLimit: 0, spillMax: 0, recover: false, canWait: false, current: source.job, maxResultChars: 12000,
  }
  const first = renderSlice(slot, opts)
  first.commit()
  const rest = renderSlice(slot, opts)
  assert.ok(rest.chars > 0)
  assert.ok(rest.chars <= opts.limit)
  const shown = /This part: characters (\d+)–(\d+)/.exec(rest.body)
  assert.ok(shown, rest.body)
  assert.equal(rest.chars, Number(shown[2]) - Number(shown[1]) + 1)
  // A continuation of the same job carries no status line; the body itself is
  // unchanged apart from the card-only status line (13.4).
  const same = renderSlice(slot, { ...opts, sameJob: true })
  assert.equal(same.statusLine, undefined)
  assert.equal(same.body.includes('Job x'), false)
})
