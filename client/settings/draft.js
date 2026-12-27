import { defaults, ranges } from '../../lib/options.js'

export const askFields = ['askTimeoutSec', 'askExtendSec', 'askAutoExtendSec']
export const runFields = ['defaultYieldSec', 'maxWaitSec', 'maxResultChars']

export function bounds(key, values) {
  const [min, max] = ranges[key]
  return [min, key === 'defaultYieldSec' ? Number(values.maxWaitSec) || max : max]
}

export function prepareDraft(saved, edits) {
  const values = { ...saved, ...edits }
  const invalid = {}
  const changes = []
  for (const key of Object.keys(defaults)) {
    let previous = saved[key]
    let value = values[key]
    if (key === 'tokenOptimization') {
      previous = { ...previous, presets: activePresets(previous.presets) }
      value = { ...value, presets: activePresets(value.presets) }
      values[key] = value
    }
    if (Object.hasOwn(ranges, key)) {
      const [min, max] = bounds(key, values)
      value = value === '' ? NaN : Number(value)
      if (!Number.isFinite(value) || value < min || value > max
        || (key === 'maxResultChars' && !Number.isInteger(value))) {
        if (values.askTakeover.mode === 'off' && askFields.includes(key)) {
          values[key] = saved[key]
          continue
        }
        invalid[key] = { min, max }
        continue
      }
    }
    if (JSON.stringify(previous) !== JSON.stringify(value)) {
      changes.push({ op: 'set', path: [key], value })
    }
  }
  return { values, invalid, changes }
}

function isActive(rule) {
  return rule?.mode === 'all' || rule?.mode === 'custom'
}

export function activePresets(presets = {}) {
  return Object.fromEntries(Object.entries(presets).filter(([id, rule]) => id && isActive(rule)))
}

export function updatePreset(policy, id, patch) {
  const current = policy.presets?.[id]
  const rule = isActive(current) ? current : { mode: 'all', items: [] }
  const presets = activePresets({ ...policy.presets, [id]: { ...rule, ...patch } })
  return { ...policy, presets }
}

export function renamePreset(policy, oldId, newId) {
  const presets = activePresets(policy.presets)
  if (!newId || !Object.hasOwn(presets, oldId) || Object.hasOwn(presets, newId)) return policy
  const renamed = Object.entries(presets).map(([id, rule]) => [id === oldId ? newId : id, rule])
  return { ...policy, presets: Object.fromEntries(renamed) }
}

export function removePreset(policy, id) {
  const presets = activePresets(policy.presets)
  delete presets[id]
  return { ...policy, presets }
}
