/**
 * Settings defaults, validation and live reads.
 *
 * This module stays free of host imports so defaults and self-checks load
 * offline. The loader-facing schema is built next to the host's schemastery
 * in `host-schema.js`. That schema is deliberately loose: it only shapes
 * values and supplies defaults. Range, relation and nested-shape checks
 * happen in `validateSettings` (save RPC) and `createSettingsState`
 * (startup / runtime).
 */
export const LOG_PREFIX = '[dsh-async-tools]'
export const HOST_ROW_ID = 'async-tools-host'
export const SETTINGS_NS = 'async-tools-host'

export const LIMITS = Object.freeze({
  askTimeoutMs: Object.freeze({ min: 10000, max: 600000 }),
  duration: Object.freeze({ min: 1, max: 2147483647 }),
  maxResultChars: Object.freeze({ min: 1, max: 1000000 }),
})

export const DEFAULTS = Object.freeze({
  defaultYieldMs: 20000,
  minYieldMs: 20000,
  maxYieldMs: 600000,
  defaultWaitMs: 30000,
  minWaitMs: 20000,
  maxWaitMs: 600000,
  pollIntervalMs: 500,
  maxResultChars: 12000,
  workflowProgressLog: false,
  fullCommandEcho: false,
  jobKind: 'async-command',
  subagentProvider: 'spawn',
  uiLang: 'auto',
  agentLang: 'en',
  boundPresets: Object.freeze(['dsh-async', 'dsh-async-create']),
  silentFailureGuard: false,
  askTakeover: false,
  agentManageGoal: false,
  askTimeoutMs: 180000,
  askExtendMs: 180000,
  askAutoExtendMs: 180000,
  guidanceAndTools: Object.freeze({ mode: 'off', presets: Object.freeze({}) }),
})

export const DURATION_FIELDS = Object.freeze([
  'defaultYieldMs', 'minYieldMs', 'maxYieldMs', 'defaultWaitMs', 'minWaitMs',
  'maxWaitMs', 'pollIntervalMs', 'askExtendMs', 'askAutoExtendMs',
])

export const BOOLEAN_FIELDS = Object.freeze([
  'workflowProgressLog', 'fullCommandEcho', 'silentFailureGuard', 'askTakeover', 'agentManageGoal',
])

export const GUIDANCE_IDS = Object.freeze([
  'reassessEffort', 'checkKeyFact', 'deliverableFirst', 'verifyBeforeDelivery',
  'reuseVerification', 'inspectFiles', 'groupIndependent', 'focusLongResults',
  'groupPtc', 'reuseMaterial', 'recordEvidence', 'targetedEdits',
  'replyLanguage', 'stayInScope', 'delegateClearly', 'tryDifferentApproach',
])

/** Top-level modes of the Token optimization group (requirement 3.6.1). */
export const TOKEN_MODES = Object.freeze(['off', 'all', 'perPreset'])
/** Modes of one preset record; `custom` reads its own guidance selection. */
export const PRESET_MODES = Object.freeze(['off', 'all', 'custom'])

export const CHAIN_INEQUALITIES = Object.freeze([
  Object.freeze({ lower: 'minYieldMs', middle: 'defaultYieldMs', upper: 'maxYieldMs' }),
  Object.freeze({ lower: 'minWaitMs', upper: 'maxWaitMs' }),
  Object.freeze({ lower: 'pollIntervalMs', upper: 'maxWaitMs' }),
])

const LOOSE_KEYS = Object.keys(DEFAULTS)

function isDuration(value) {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= LIMITS.duration.min && value <= LIMITS.duration.max
}

function validateField(key, value, issues) {
  const push = (reason, kind = 'type') => issues.push({ field: `settings.${key}`, path: [key], reason, kind })
  const numericKind = Number.isFinite(value) ? 'range' : 'type'
  switch (key) {
    case 'maxResultChars':
      if (typeof value !== 'number' || !Number.isInteger(value)
        || value < LIMITS.maxResultChars.min || value > LIMITS.maxResultChars.max) {
        push('must be a positive whole number in [1, 1000000]', Number.isInteger(value) ? 'range' : 'type')
      }
      return
    case 'askTimeoutMs':
      if (typeof value !== 'number' || !Number.isFinite(value)
        || value < LIMITS.askTimeoutMs.min || value > LIMITS.askTimeoutMs.max) {
        push('must be a number in [10000, 600000]', numericKind)
      }
      return
    case 'defaultYieldMs': case 'minYieldMs': case 'maxYieldMs':
    case 'defaultWaitMs': case 'minWaitMs': case 'maxWaitMs':
    case 'pollIntervalMs': case 'askExtendMs': case 'askAutoExtendMs':
      if (!isDuration(value)) push('must be a number in [1, 2147483647]', numericKind)
      return
    case 'workflowProgressLog': case 'fullCommandEcho': case 'silentFailureGuard':
    case 'askTakeover': case 'agentManageGoal':
      if (typeof value !== 'boolean') push('must be a boolean')
      return
    case 'uiLang':
      if (value !== 'auto' && value !== 'zh' && value !== 'en') push('must be auto, zh or en')
      return
    case 'agentLang':
      if (value !== 'zh' && value !== 'en') push('must be zh or en')
      return
    case 'jobKind':
      if (typeof value !== 'string') push('must be a non-empty string')
      else if (!value.trim()) push('must be a non-empty string', 'jobKindEmpty')
      return
    case 'subagentProvider':
      if (typeof value !== 'string') push('must be a string')
      return
    case 'boundPresets': {
      if (!Array.isArray(value)) push('must be a list of preset IDs', 'list')
      else if (value.some(id => typeof id !== 'string' || !id)) push('preset IDs must be non-empty strings', 'emptyId')
      else if (new Set(value).size !== value.length) push('preset IDs must be unique', 'duplicateId')
      return
    }
    case 'guidanceAndTools':
      validateGuidanceAndTools(value, issues)
      return
    default:
  }
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
// A legacy array, even [], owns every bit; a sparse object only its own keys.
export const guidanceMap = ids => Object.fromEntries(GUIDANCE_IDS.map(key => [key, ids.includes(key)]))

// Read the layered raw `guidanceAndTools` values (highest layer first) into
// the runtime shape { mode, presets: { [id]: { mode, guidance: string[] } } }
// (design 2.1). Only the three leaf kinds form leaves: the top `mode`, a
// preset's `mode`, and one guidance ID under a preset. A legacy `enabled`
// boolean only converts when the layer has no `mode`; a legacy `tools`
// object is not a package field: it is neither validated nor a leaf.
export function guidanceLayers(layers) {
  const issues = [], choices = new Map(), leaves = new Map()
  let mode
  // Layers arrive highest priority first. A leaf and an issue both remember
  // their layer order so a lower problem stays hidden only when a higher
  // explicit choice owns that same path (design 2.2).
  for (const [order, [source, value]] of layers.entries()) {
    const root = ['guidanceAndTools']
    function problem(path, original, reason, extra) {
      issues.push({ field: `settings.${path.join('.')}`, path, source, original, kind: 'shape', reason, order, ...extra })
    }
    function leaf(path, raw, apply) {
      leaves.set(JSON.stringify(['settings', ...path]), { source, raw, order })
      apply(raw)
    }
    if (!object(value)) { problem(root, value, 'must be an object'); continue }
    if (Object.hasOwn(value, 'mode')) {
      const path = [...root, 'mode']
      if (!TOKEN_MODES.includes(value.mode)) problem(path, value.mode, 'must be off, all or perPreset')
      else if (mode === undefined) leaf(path, value.mode, v => { mode = v })
    } else if (mode === undefined && typeof value.enabled === 'boolean') mode = value.enabled ? 'perPreset' : 'off'
    if (!Object.hasOwn(value, 'presets')) continue
    if (!object(value.presets)) { problem([...root, 'presets'], value.presets, 'must be an object'); continue }
    for (const [id, entry] of Object.entries(value.presets)) {
      const base = [...root, 'presets', id]
      if (!id || !object(entry)) { problem(base, entry, id ? 'must be an object' : 'preset ID must be a non-empty string'); continue }
      if (!choices.has(id)) choices.set(id, { mode: undefined, guidance: {} })
      const choice = choices.get(id)
      if (Object.hasOwn(entry, 'mode')) {
        const path = [...base, 'mode']
        if (!PRESET_MODES.includes(entry.mode)) problem(path, entry.mode, 'must be off, all or custom')
        else if (choice.mode === undefined) leaf(path, entry.mode, v => { choice.mode = v })
      }
      if (!Object.hasOwn(entry, 'guidance')) continue
      const path = [...base, 'guidance']
      let items = entry.guidance
      if (Array.isArray(items)) {
        const good = new Set(), invalidIndices = []
        items.forEach((key, i) => {
          if (!GUIDANCE_IDS.includes(key) || good.has(key)) invalidIndices.push(i)
          else good.add(key)
        })
        if (invalidIndices.length) problem(path, items, 'invalid or duplicate guidance IDs', { invalidIndices })
        items = guidanceMap([...good])
      }
      if (!object(items)) { problem(path, items, 'invalid guidance'); continue }
      for (const [key, raw] of Object.entries(items)) {
        if (!GUIDANCE_IDS.includes(key)) problem([...path, key], raw, 'unknown guidance ID')
        // The highest layer that supplies this bit owns it; a lower layer only
        // fills the bits the higher layers left open (design 2.1). Invalid raw
        // values stay diagnostics and never become leaves, so they neither
        // mask a lower choice nor hide themselves.
        else if (typeof raw === 'boolean') {
          if (!Object.hasOwn(choice.guidance, key)) leaf([...path, key], raw, v => { choice.guidance[key] = v })
        } else problem([...path, key], raw, 'must be a boolean')
      }
    }
  }
  // A preset without any explicit mode derives it from the merged selection.
  for (const choice of choices.values()) {
    choice.mode ??= Object.values(choice.guidance).some(Boolean) ? 'custom' : 'off'
    choice.guidance = GUIDANCE_IDS.filter(id => choice.guidance[id])
  }
  // A higher explicit leaf masks the same lower leaf. It is checked again
  // when a clear exposes the original lower value. An issue at a higher layer
  // than the winning valid leaf stays visible.
  const visible = issues.filter(issue => {
    const leaf = leaves.get(JSON.stringify(['settings', ...issue.path]))
    return !leaf || leaf.order > issue.order
  })
  return { value: { mode: mode ?? 'off', presets: Object.fromEntries(choices) }, issues: visible, leaves }
}

// The fault can be a whole container. Restore only its affected leaves, not
// valid siblings, and do not turn a missing prior choice into an inherited one.
function restoreChoice(value, old, issue) {
  const [, second, id, part, item] = issue.path
  if (second === 'mode') { value.mode = old.mode; return }
  if (id === undefined) { value.presets = plainClone(old.presets); return }
  if (id === '') return
  if (part === undefined) {
    const prior = Object.hasOwn(old.presets, id) ? old.presets[id] : undefined
    if (prior) Object.defineProperty(value.presets, id, { value: plainClone(prior), enumerable: true, configurable: true, writable: true })
    else delete value.presets[id]
    return
  }
  if (!Object.hasOwn(value.presets, id)) return
  const choice = value.presets[id]
  const prior = Object.hasOwn(old.presets, id) ? old.presets[id] : undefined
  if (part === 'mode') choice.mode = prior?.mode ?? (choice.guidance.length ? 'custom' : 'off')
  else if (item === undefined) {
    // A partially valid legacy array keeps its valid elements.
    if (issue.invalidIndices && issue.invalidIndices.length < issue.original.length) return
    choice.guidance = [...prior?.guidance ?? []]
  } else if (GUIDANCE_IDS.includes(item)) {
    const bits = guidanceMap(choice.guidance)
    bits[item] = prior?.guidance.includes(item) ?? false
    choice.guidance = GUIDANCE_IDS.filter(k => bits[k])
  }
}

function validateGuidanceAndTools(value, issues) {
  issues.push(...guidanceLayers([[undefined, value]]).issues)
}

/** Validate a complete settings object. Returns per-field issues (empty when valid). */
export function validateSettings(input) {
  const issues = []
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return [{ field: 'settings', path: [], reason: 'must be an object' }]
  }
  for (const key of LOOSE_KEYS) {
    if (!(key in input)) {
      issues.push({ field: `settings.${key}`, path: [key], reason: 'missing value' })
    } else {
      validateField(key, input[key], issues)
    }
  }
  for (const issue of validateSettingsRelations(input)) {
    if (!issuesOverlap(issues, issue.path)) issues.push(issue)
  }
  return dedupeIssues(issues)
}

function dedupeIssues(issues) {
  const seen = new Set()
  return issues.filter((issue) => {
    const key = `${issue.field}|${issue.reason}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function plainClone(value) {
  if (Array.isArray(value)) return value.map(plainClone)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainClone(v)]))
  }
  return value
}

function defaultsView() {
  const out = {}
  for (const key of LOOSE_KEYS) out[key] = plainClone(DEFAULTS[key])
  return out
}

function validateSettingsRelations(input) {
  const issues = []
  for (const { lower, middle, upper } of CHAIN_INEQUALITIES) {
    const values = [lower, middle, upper].filter(k => k !== undefined)
    if (values.some(k => !Number.isFinite(input[k]))) continue
    for (let i = 1; i < values.length; i++) {
      const left = values[i - 1], right = values[i]
      if (input[left] > input[right]) issues.push({
        field: `settings.${left}`, path: [left, right], reason: `must not exceed ${right}`,
        kind: 'conflict', peers: [right],
      })
    }
  }
  return issues
}

function issuesOverlap(issues, path) {
  if (!Array.isArray(path)) return false
  return issues.some(issue => issue.path.some(key => path.includes(key)))
}

/**
 * Build the live settings reader for one row.
 * Invalid startup values degrade per field to defaults; after startup, a
 * rejected update keeps the last valid value for the invalid fields.
 */
export function createSettingsState(settingsRef) {
  const rawNow = () => {
    if (settingsRef && typeof settingsRef.get === 'function') {
      try { return settingsRef.get() } catch { return undefined }
    }
    return settingsRef
  }
  let lastValid = defaultsView()
  let activeStartup = []

  const compute = () => {
    const raw = rawNow()
    const readable = typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    const next = plainClone(lastValid)
    const issues = []
    const damage = readable && raw.sectionDamage
    if (!readable || damage) {
      issues.push({ field: 'settings', path: [], kind: 'corrupt', reason: 'settings must be an object',
        original: plainClone(damage ? damage.original : raw), effective: plainClone(lastValid) })
    }
    for (const key of readable ? LOOSE_KEYS : []) {
      if (key === 'guidanceAndTools' && Object.hasOwn(raw, key)) {
        const layers = raw.guidanceLayers ?? [[undefined, raw[key]]]
        const merged = guidanceLayers(layers)
        issues.push(...plainClone(merged.issues))
        if (!damage && !merged.issues.length) next[key] = merged.value
        else {
          // Restore at the fault's own layer, before applying higher explicit
          // choices. A broken lower container cannot mask a valid HOME leaf.
          // Layers arrive highest first; replay them lowest first with the
          // accumulated lower value as the fallback layer.
          let value = damage ? lastValid[key] : DEFAULTS[key]
          for (const layer of [...layers].reverse()) {
            const current = guidanceLayers([layer, [undefined, value]])
            value = current.value
            for (const issue of current.issues) restoreChoice(value, lastValid[key], issue)
          }
          next[key] = value
        }
        continue
      }
      if (damage && !damage.keys.includes(key)) continue
      const one = []
      if (!(key in raw)) {
        one.push({ field: `settings.${key}`, path: [key], reason: 'missing value' })
      } else validateField(key, raw[key], one)
      if (!one.length) next[key] = plainClone(raw[key])
      for (const issue of one) {
        issues.push({ ...issue, original: plainClone(raw[key]), effective: plainClone(lastValid[key]) })
      }
    }
    // Restoring a pair can expose another conflict in the same chain.
    for (let conflicts = validateSettingsRelations(next); conflicts.length; conflicts = validateSettingsRelations(next)) {
      for (const issue of conflicts) {
        const [left, right] = issue.path
        issues.push({ ...issue, original: raw[left], effective: lastValid[left] })
        issues.push({ field: `settings.${right}`, path: [right, left], peers: [left], kind: 'conflict',
          reason: `must not be less than ${left}`, original: raw[right], effective: lastValid[right] })
        for (const field of issue.path) next[field] = lastValid[field]
      }
    }
    lastValid = next
    activeStartup = activeStartup.filter(old => issues.some(issue => issue.field === old.field && issue.reason === old.reason &&
      JSON.stringify(issue.original) === JSON.stringify(old.original)))
    return { value: plainClone(next), issues }
  }
  const { value: initial, issues: startupIssues } = compute()
  activeStartup = startupIssues

  return {
    initial,
    startupIssues: startupIssues.slice(),
    raw: rawNow,
    /** Current effective settings and diagnostics. */
    read() {
      const { value, issues: currentIssues } = compute()
      return {
        settings: value,
        degraded: currentIssues.length > 0,
        issues: currentIssues,
        startupIssues: activeStartup.slice(),
      }
    },
    get() { return compute().value },
    /** Called when the loader reports a volatile update; fixes the last valid value. */
    refresh() {
      const result = compute()
      if (result.issues.length > 0) {
        try {
          process.stderr.write(`${LOG_PREFIX} invalid settings update; keeping last valid values (${result.issues.map(i => i.field).join(', ')})\n`)
        } catch {}
      }
      return result
    },
  }
}

export function langOf(settings) {
  return settings.agentLang === 'zh' ? 'zh' : 'en'
}

export function clampedYield(settings, yieldMs) {
  if (yieldMs === undefined) return settings.defaultYieldMs
  return Math.min(settings.maxYieldMs, Math.max(settings.minYieldMs, yieldMs))
}

export function clampedWait(settings, waitMs) {
  return Math.min(settings.maxWaitMs, Math.max(settings.minWaitMs, waitMs))
}

export { plainClone }
