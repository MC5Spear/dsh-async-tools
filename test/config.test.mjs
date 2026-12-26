import assert from 'node:assert/strict'
import test from 'node:test'
import { Config, readConfig } from '../lib/config.js'
import { defaults, ranges } from '../lib/options.js'
import { t } from '../lib/i18n.js'

test('the host exposes exactly eleven editable options and no tool selector', () => {
  const keys = Object.keys(Config.dict).filter(k => Config.dict[k].meta.volatile)
  assert.deepEqual(keys, Object.keys(defaults))
  assert.deepEqual(readConfig(Config({})), defaults)
  assert.equal(Config({ toolName: 'async_run' }).toolName, 'async_run')
  assert.throws(() => Config({ toolName: 'unknown' }))
  assert.equal(readConfig(Config({ maxWaitSec: 5 })).defaultYieldSec, 5)
})

test('numeric limits, preset policies and custom hints are validated by the host schema', () => {
  for (const [key, [min, max]] of Object.entries(ranges)) {
    for (const value of [min, max]) assert.doesNotThrow(() => Config({ [key]: value }))
    for (const value of [min - 1, max + 1]) assert.throws(() => Config({ [key]: value }))
  }
  assert.throws(() => Config({ maxResultChars: 500.5 }))
  const presets = { lab: { mode: 'custom', items: ['inspectFiles'] } }
  const values = readConfig(Config({
    tokenOptimization: { mode: 'perPreset', presets },
    askTakeover: { mode: 'perPreset', presets: ['lab'] },
  }))
  assert.deepEqual(values.tokenOptimization.presets, presets)
  assert.deepEqual(values.askTakeover.presets, ['lab'])
  assert.throws(() => Config({ askTakeover: { mode: 'other' } }))
  assert.throws(() => Config({ tokenOptimization: { presets: { lab: { items: ['other'] } } } }))
})

test('locale substitutions preserve dollar signs in values', () => {
  assert.match(t('zh', 'run.detached', { id: '$&' }), /\$&/)
  assert.match(t('en', 'run.detached', { id: 'task-5' }), /task-5/)
})
