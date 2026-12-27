import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, guidanceItems } from '../lib/options.js'
import { activePresets, prepareDraft, removePreset, renamePreset, updatePreset } from '../client/settings/draft.js'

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

test('changing a preset keeps its position and selections without overwriting another rule', () => {
  const initial = { mode: 'perPreset', presets: {} }
  const added = updatePreset(initial, 'review', { mode: 'all', items: [] })
  const both = updatePreset(added, 'standard', { mode: 'all' })
  const custom = updatePreset(both, 'review', { mode: 'custom', items: ['inspectFiles'] })
  assert.equal(renamePreset(custom, 'review', 'standard'), custom)
  assert.equal(renamePreset(custom, 'missing', 'other'), custom)
  assert.equal(renamePreset(custom, 'review', ''), custom)
  const renamed = renamePreset(custom, 'review', 'other')
  assert.deepEqual(Object.keys(renamed.presets), ['other', 'standard'])
  assert.deepEqual(renamed.presets.other, { mode: 'custom', items: ['inspectFiles'] })
  assert.deepEqual(renamed.presets.standard, { mode: 'all', items: [] })
  assert.deepEqual(added.presets, { review: { mode: 'all', items: [] } })
  assert.deepEqual(removePreset(renamed, 'other').presets, { standard: renamed.presets.standard })
  assert.deepEqual(removePreset(added, 'review'), initial)
})

test('inactive rules stay out of edits without making a saved form dirty', () => {
  const empty = { mode: 'custom', items: [] }
  const presets = { old: empty, inactive: { mode: 'off', items: ['inspectFiles'] } }
  const policy = { mode: 'perPreset', presets }
  const saved = { ...defaults, tokenOptimization: policy }
  assert.deepEqual(activePresets({ ...presets, unknown: {}, missing: null }), { old: empty })
  assert.deepEqual(updatePreset(policy, 'inactive', { mode: 'custom' }).presets.inactive, empty)
  assert.deepEqual(prepareDraft(saved, {}).changes, [])
  assert.deepEqual(prepareDraft(saved, { tokenOptimization: removePreset(policy, 'inactive') }).changes, [])
  assert.deepEqual(prepareDraft(saved, { uiLang: 'en' }).changes, [
    { op: 'set', path: ['uiLang'], value: 'en' },
  ])
  assert.deepEqual(prepareDraft(saved, { tokenOptimization: { ...policy, mode: 'all' } }).changes, [
    { op: 'set', path: ['tokenOptimization'], value: { mode: 'all', presets: { old: empty } } },
  ])
  const moved = renamePreset(policy, 'old', 'inactive')
  assert.deepEqual(moved.presets, { inactive: empty })
  assert.deepEqual(prepareDraft(saved, { tokenOptimization: moved }).changes, [
    { op: 'set', path: ['tokenOptimization'], value: moved },
  ])
  const removed = removePreset(policy, 'old')
  assert.deepEqual(prepareDraft(saved, { tokenOptimization: removed }).changes, [
    { op: 'set', path: ['tokenOptimization'], value: { mode: 'perPreset', presets: {} } },
  ])
  assert.deepEqual(presets.inactive.items, ['inspectFiles'])
})
