import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, guidanceItems } from '../lib/options.js'
import { prepareDraft, updatePreset } from '../client/settings/draft.js'

test('settings save only changed fields and use numbers on the host wire', () => {
  const draft = prepareDraft(defaults, {
    defaultYieldSec: '20', maxWaitSec: '22.5', uiLang: 'en', agentManageGoal: true,
  })
  assert.deepEqual(draft.invalid, {})
  assert.deepEqual(draft.changes, [
    { op: 'set', path: ['maxWaitSec'], value: 22.5 },
    { op: 'set', path: ['agentManageGoal'], value: true },
    { op: 'set', path: ['uiLang'], value: 'en' },
  ])
  assert.deepEqual(prepareDraft(defaults, {}).changes, [])
})

test('wait values share a cap and only result length requires an integer', () => {
  const { invalid } = prepareDraft(defaults, { maxWaitSec: '5', maxResultChars: '650.4' })
  assert.deepEqual(invalid.defaultYieldSec, { min: 1, max: 5 })
  assert.deepEqual(invalid.maxResultChars, { min: 500, max: 200000 })
  assert.deepEqual(prepareDraft(defaults, {
    defaultYieldSec: '5', maxWaitSec: '5', maxResultChars: '500',
  }).invalid, {})
})

test('hidden invalid ask fields revert without dropping valid edits or the per-preset list', () => {
  const saved = { ...defaults, askTakeover: { mode: 'perPreset', presets: ['custom'] } }
  const edits = { askTimeoutSec: '601', askExtendSec: '', askAutoExtendSec: '0' }
  assert.deepEqual(Object.keys(prepareDraft(saved, edits).invalid), ['askTimeoutSec', 'askExtendSec'])
  const hidden = prepareDraft(saved, { ...edits, askTakeover: { ...saved.askTakeover, mode: 'off' } })
  assert.deepEqual(hidden.invalid, {})
  assert.equal(hidden.values.askTimeoutSec, saved.askTimeoutSec)
  assert.deepEqual(hidden.changes, [
    { op: 'set', path: ['askTakeover'], value: { mode: 'off', presets: ['custom'] } },
    { op: 'set', path: ['askAutoExtendSec'], value: 0 },
  ])
})

test('custom instructions start empty and can be selected or cleared independently per preset', () => {
  const initial = { mode: 'perPreset', presets: { standard: { mode: 'all', items: [] } } }
  const custom = updatePreset(initial, 'my-tools', { mode: 'custom' })
  assert.deepEqual(custom.presets['my-tools'].items, [])
  const all = updatePreset(custom, 'my-tools', { items: guidanceItems })
  const cleared = updatePreset(all, 'my-tools', { items: [] })
  assert.deepEqual(cleared, custom)
  assert.equal(all.presets['my-tools'].items.length, 12)
  assert.equal(cleared.presets.standard.mode, 'all')
  assert.equal(initial.presets['my-tools'], undefined)
})
