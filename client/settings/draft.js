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
    let value = values[key]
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
    if (JSON.stringify(saved[key]) !== JSON.stringify(value)) {
      changes.push({ op: 'set', path: [key], value })
    }
  }
  return { values, invalid, changes }
}

export function updatePreset(policy, id, patch) {
  const current = policy.presets[id] ?? { mode: 'off', items: [] }
  const presets = { ...policy.presets, [id]: { ...current, ...patch } }
  return { ...policy, presets }
}
