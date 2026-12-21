import { join } from 'node:path'
import { supportsPosition } from './settings-transaction.js'
import { isDeepStrictEqual as equal } from 'node:util'
import { resolveConfig } from '@deepseek-ai/cordis'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { DEFAULTS, SETTINGS_NS as id, validateSettings, guidanceLayers, guidanceMap, GUIDANCE_IDS } from './config.js'
import { Config, hostVersions, includeVersions } from './host-schema.js'

// These two peers are only needed for layered settings. Missing support must
// not prevent the other host services from starting.
let boot, include
try {
  const json = { with: { type: 'json' } }
  const app = await import('@deepseek-ai/dsh-app-boot/package.json', json)
  const patches = await import('@deepseek-ai/cordis-plugin-include/package.json', json)
  if (hostVersions.includes(app.default.version) && includeVersions.includes(patches.default.version)) {
    boot = await import('@deepseek-ai/dsh-app-boot')
    include = await import('@deepseek-ai/cordis-plugin-include')
  }
} catch {}

export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function plain(value) {
  if (!value || typeof value !== 'object') return value == null || ['string', 'boolean', 'number'].includes(typeof value)
  return !Object.hasOwn(value, '__jsExpr') && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype) && Object.values(value).every(plain)
}

function find(rows) {
  for (const row of rows) {
    if (row.id === id) return row
    if (row.group && Array.isArray(row.config)) {
      const nested = find(row.config)
      if (nested) return nested
    }
  }
}

function compose(rows) {
  const { data, index } = include.applyEntryPatches([], structuredClone(rows))
  const row = find(data)
  if (!row || !record(row.config ?? {})) throw Error('Missing configuration row')
  return { declaration: index.entry(id), origin: index.key(id, 'config'), config: row.config ?? {} }
}

function matches(patch, name) {
  return patch.id === id && patch.insert === undefined && (!patch.name || patch.name === name)
}

function without(rows, name) {
  return rows.map(row => {
    if (!matches(row, name)) return row
    const { config, ...rest } = row
    return rest
  })
}

// config replaces an entire row. Peel off a whole file at a time, never
// treating earlier matching patches in the same file as another layer.
const group = 'guidanceAndTools'
const marker = '_asyncToolsOverride'
const custom = source => source === 'profile' || source === 'home'
const keyOf = path => JSON.stringify(path)
const own = (object, key) => Object.hasOwn(object, key) ? object[key] : undefined
const prefixOf = (a, b) => a.every((k, i) => b[i] === k)
const presetsPath = ['settings', group, 'presets']

// Include the actual order, including matches that supply no config. A later
// disabled-only patch changes where the editor would write, not what we read.
function positions(patches, name) {
  return patches.flatMap((patch, index) => matches(patch, name) ? [{ index, patch }] : [])
}

function project(files, name) {
  const { bundle, profile, home, cli } = files
  const prefix = [...bundle, ...profile]
  const local = [...prefix, ...home]
  const full = compose([...local, ...cli])
  const { declaration, origin } = compose(local)
  const blocked = declaration.type !== 'embedded' || declaration.index >= prefix.length ||
    full.declaration.index >= local.length || (full.origin.type === 'patch' && full.origin.index >= local.length)
  const homeOverride = origin.type === 'patch' && origin.index >= prefix.length && declaration.index < prefix.length
  const writeLayer = homeOverride ? 'home' : 'profile'
  const lower = compose(prefix)
  const profileOverride = lower.origin.type === 'patch' && lower.origin.index >= bundle.length
  const bundleRow = profileOverride ? compose([...bundle, ...without(profile, name)]).config : lower.config
  const rows = { bundle: bundleRow }
  if (profileOverride) rows.profile = lower.config
  if (homeOverride) rows.home = compose(local).config
  if (blocked) rows.cli = full.config
  const inherited = homeOverride ? lower.config : bundleRow
  const raw = {}, sources = {}, user = {}, base = {}, layers = []
  let damage
  for (const [source, row] of Object.entries(rows).reverse()) {
    if (blocked && source !== 'cli') continue
    if (!plain(row.settings)) throw Error('Cannot verify settings expression')
    if (row.settings == null) continue
    if (!record(row.settings)) {
      damage = row.settings
      sources.settings = source
      break
    }
    for (const key of Object.keys(DEFAULTS)) {
      if (!Object.hasOwn(row.settings, key)) continue
      if (key === group) { layers.push([source, row.settings[key]]); continue }
      if (source === 'bundle') base[key] = row.settings[key]
      if (Object.hasOwn(raw, key)) continue
      sources[key] = source
      raw[key] = row.settings[key]
      if (source === 'profile' || source === 'home') user[key] = raw[key]
    }
  }
  for (const key of Object.keys(DEFAULTS)) sources[key] ??= 'default'
  const settings = structuredClone(resolveConfig({ Config }, { settings: raw }).settings.get())
  // Schema defaults erase an explicit null. Keep the invalid switch for diagnosis and repair.
  if (raw.agentManageGoal === null) settings.agentManageGoal = null
  const nested = guidanceLayers(layers)
  if (damage !== undefined) settings.sectionDamage = { original: damage, keys: Object.keys(raw) }
  if (layers.length || damage !== undefined) {
    settings[group] = nested.value
    if (nested.issues.length || damage !== undefined) settings.guidanceLayers = layers
    base[group] = guidanceLayers(layers.filter(([layer]) => layer === 'bundle')).value
    for (const [key, { source, raw }] of nested.leaves) {
      if (custom(source)) mutate(user, JSON.parse(key).slice(1), raw)
    }
  }
  const records = { profile: positions(profile, name), home: positions(home, name) }
  for (const layer of ['home', 'profile']) {
    const position = records[layer].findLast(({ patch }) => Object.hasOwn(patch, 'config'))
    const offset = layer === 'home' ? prefix.length : bundle.length
    const actual = layer === 'home' ? origin : lower.origin
    if (rows[layer] && (!position || position.index + offset !== actual.index)) throw Error('Unverified patch position')
  }
  const facts = { rows, records, writeLayer, blocked, sources, settings, current: full.config, inherited }
  return { files, name, facts, nested, user, base: { ...DEFAULTS, ...base } }
}

function profileFiles(context) {
  const loaded = boot.loadProfileDirectory('dsh', context.dir, context.installAnchor)
  const bundle = loaded.layers.flatMap(layer => layer.patches)
  const profile = loaded.patches
  const home = boot.loadOptionalPatches('dsh', join(context.home, boot.PROFILE_PATCH_FILENAME)) ?? []
  const all = boot.readProfilePatches('dsh', context, loaded)
  const local = [...bundle, ...profile, ...home]
  if (!equal(all.slice(0, local.length), local)) throw Error('Settings changed during read')
  return { bundle, profile, home, cli: all.slice(local.length) }
}

export function loadLayers(context, entry, editor) {
  const descriptor = editor.configuration().find(row => row.entry === entry)
  if (!descriptor || entry.options.id !== id) throw Error('Settings entry unavailable')
  const files = profileFiles(context)
  const { profile, home } = files
  const result = project(files, entry.options.name)
  const { inherited, rows, writeLayer, blocked } = result.facts
  if (!blocked && (!equal(inherited, descriptor.inherited) || !equal(rows[writeLayer] ?? {}, descriptor.override))) {
    throw Error('Settings layers do not match editor')
  }
  result.locations = { profilePatch: context.patchPath, homePatch: join(context.home, boot.PROFILE_PATCH_FILENAME) }
  result.facts.uncertain = {
    profile: uncertainPosition(result.locations.profilePatch, profile),
    home: uncertainPosition(result.locations.homePatch, home),
  }
  return result
}

// The Loader resolves aliases, but the editor only edits actual YAML maps.
function uncertainPosition(file, patches) {
  if (!patches.length) return false
  try {
    const text = readFileSync(file, 'utf8')
    if (!/[&*]/.test(text)) return false
    const { parseDocument, visit } = createRequire(import.meta.resolve('@deepseek-ai/dsh-config-editor'))('yaml')
    const document = parseDocument(text)
    let alias = false
    visit(document, { Alias() { alias = true } })
    return alias || !!document.errors.length
  } catch { return true }
}

// Every dynamic segment is one own key, including dots and prototype names.
function mutate(parent, path, value) {
  const [key, ...rest] = path
  if (!rest.length) {
    if (value === undefined) delete parent[key]
    else Object.defineProperty(parent, key, { value, enumerable: true, configurable: true, writable: true })
    return
  }
  let child = own(parent, key)
  if (key === 'guidance' && rest.length === 1 && Array.isArray(child)) child = guidanceMap(child)
  if (child === undefined || key === 'settings' && child === null) child = {}
  if (!record(child)) throw Error('Damaged parent')
  mutate(child, rest, value)
  mutate(parent, [key], Object.keys(child).length ? child : undefined)
}

export function allowedPath(path) {
  if (!Array.isArray(path) || path[0] !== 'settings' || !path.every(k => typeof k === 'string' && k)) return false
  if (path.length === 1) return true
  if (path[1] !== group) return path.length === 2 && Object.hasOwn(DEFAULTS, path[1])
  if (path.length === 3) return path[2] === 'mode'
  if (path[2] !== 'presets') return false
  // `presets.<id>.mode` closes at five segments; one guidance bit needs six.
  if (path.length === 5) return path[4] === 'mode'
  return path.length === 6 && path[4] === 'guidance' && GUIDANCE_IDS.includes(path[5])
}

function sourceOf(view, path) {
  return path[1] === group ? view.nested.leaves.get(keyOf(path))?.source ?? 'default' :
    view.facts.sources[path[1] ?? 'settings'] ?? 'default'
}

function repairs(view, version = view.layerVersion) {
  return view.nested.issues.map(issue => {
    const path = ['settings', ...issue.path]
    const issueId = createHash('sha256').update(JSON.stringify([version, issue.source, path, issue.original])).digest('hex')
    const change = { op: 'clearInvalid', issueId, path, source: issue.source }
    if (issue.invalidIndices) {
      const invalid = new Set(issue.invalidIndices)
      const keep = issue.original.filter((_, i) => !invalid.has(i))
      if (keep.length) change.value = keep
    }
    return { issue, change }
  })
}

// Everything a batch clear must remove from one layer's raw record so the
// group returns to its default: the preset leaves the layered read found,
// each preset's legacy `tools` object, the top `mode` and the legacy
// `enabled` switch (design 2.2).
function clearTargets(source, value) {
  const paths = []
  if (!record(value)) return paths
  for (const key of guidanceLayers([[source, value]]).leaves.keys()) {
    const path = JSON.parse(key)
    if (prefixOf(presetsPath, path)) paths.push(path)
  }
  for (const key of ['mode', 'enabled']) {
    if (Object.hasOwn(value, key)) paths.push(['settings', group, key])
  }
  for (const [id, entry] of Object.entries(record(value.presets) ? value.presets : {})) {
    if (id && record(entry) && Object.hasOwn(entry, 'tools')) paths.push([...presetsPath, id, 'tools'])
  }
  return paths
}

function presetChanges(view) {
  const { writeLayer, rows } = view.facts
  return clearTargets(writeLayer, rows[writeLayer]?.settings?.[group])
    .map(path => ({ op: 'unset', source: writeLayer, path }))
}

function editTarget(view) {
  const { records, rows, writeLayer, blocked, uncertain } = view.facts
  const matches = records[writeLayer]
  const configs = matches.filter(({ patch }) => Object.hasOwn(patch, 'config'))
  const row = rows[writeLayer] ?? {}
  const tag = row.settings?.[marker]
  const reason = blocked ? 'overridden' : !view.writable ? 'readonly' : uncertain[writeLayer] ? 'unknown' :
    tag !== undefined && tag !== `v1:${writeLayer}` ? 'unknown' : undefined
  const displaced = configs.length > 0 && matches.at(-1) !== configs.at(-1)
  const precise = !reason && (configs.length > 1 || displaced) && supportsPosition(view.editor, view.entry)
  return { matches, configs, row, reason, displaced, precise }
}

function restriction(view, target, change) {
  if (target.reason) return target.reason
  if (change.op !== 'set' && change.path.length > 1 && view.facts.sources.settings) return 'invalid'
  if (change.op !== 'set' && change.source !== view.facts.writeLayer) {
    return change.source === 'profile' ? 'cross-layer' : 'invalid'
  }
  if (change.op === 'set' && target.displaced && !target.precise) return 'position'
  if (change.op !== 'clearInvalid' && view.nested.issues.some(issue =>
    issue.source === view.facts.writeLayer && issue.path.length + 1 < change.path.length &&
    prefixOf(['settings', ...issue.path], change.path))) return 'invalid'
}

function hasSettings(fields) {
  if (!record(fields)) return false
  if (Object.keys(DEFAULTS).some(key => key !== group && Object.hasOwn(fields, key))) return true
  if (!Object.hasOwn(fields, group)) return false
  const nested = guidanceLayers([['local', fields[group]]])
  return nested.leaves.size > 0 || nested.issues.length > 0
}

// Empty known containers carry no choice; explicit negative arrays and maps
// with keys (even all false) are real selections and stay.
function pruneKnownEmpty(settings) {
  if (!record(settings)) return
  const nested = own(settings, group)
  if (!record(nested)) return
  const presets = own(nested, 'presets')
  if (record(presets)) {
    for (const key of Object.keys(presets)) {
      if (!key) continue
      const entry = presets[key]
      if (!record(entry)) continue
      for (const part of ['guidance', 'tools']) {
        const map = own(entry, part)
        if (record(map) && !Object.keys(map).length) delete entry[part]
      }
      if (!Object.keys(entry).length) delete presets[key]
    }
    if (!Object.keys(presets).length) delete nested.presets
  }
  if (!Object.keys(nested).length) delete settings[group]
}

// Prefer public replacement at the source and public deletion of a sole
// override. Otherwise bind the edit to the last effective config record.
function candidate(view, target, changes) {
  const { inherited, writeLayer } = view.facts
  const next = structuredClone(target.row)
  if (record(next.settings)) delete next.settings[marker]
  try {
    for (const change of changes) mutate(next, change.path, structuredClone(change.value))
  } catch { return { reason: 'invalid' } }
  pruneKnownEmpty(next.settings)
  if (record(next.settings) && !Object.keys(next.settings).length) delete next.settings
  const remove = !Object.keys(next).length
  if (remove) {
    if (target.configs.length === 1) return { remove, config: inherited }
    if (!target.precise) return { reason: 'multiple' }
    const config = target.configs.at(-2).patch.config ?? {}
    if (!record(config) || Object.keys(config).some(k => k !== 'settings') || !plain(config.settings)) return { reason: 'unknown' }
    if (collateral(view, changes, target.configs.at(-1).index)) return { reason: 'restore' }
    return { remove, config, position: { index: target.configs.at(-1).index, remove } }
  }
  if (target.displaced && !target.precise) return { reason: 'position' }
  if (equal(next, inherited)) {
    if (hasSettings(next.settings)) next.settings[marker] = `v1:${writeLayer}`
    else if (!Object.hasOwn(next, 'settings')) next.settings = {}
    if (equal(next, inherited)) return { reason: 'position' }
  }
  const position = target.displaced ? { index: target.configs.at(-1).index, remove } : undefined
  return { remove, config: next, position }
}

// Removing a record can uncover a whole older row. Only the requested
// paths may change; an unrelated setting must not silently become active.
function collateral(view, changes, index) {
  const { writeLayer } = view.facts
  const files = { ...view.files, [writeLayer]: structuredClone(view.files[writeLayer]) }
  delete files[writeLayer][index].config
  const after = project(files, view.name)
  const requested = path => changes.some(change => change.path.length > 1 && prefixOf(change.path, path))
  for (const key of Object.keys(DEFAULTS)) {
    if (key === group || requested(['settings', key])) continue
    if (!equal(view.facts.settings[key], after.facts.settings[key])) return true
  }
  for (const key of new Set([...view.nested.leaves.keys(), ...after.nested.leaves.keys()])) {
    const path = JSON.parse(key)
    if (requested(path)) continue
    const value = ({ nested: { value } }) => {
      if (path[2] === 'mode') return value.mode
      const preset = own(value.presets, path[3])
      return path[4] === 'guidance' ? preset?.guidance.includes(path[5]) ?? false : preset?.mode
    }
    if (value(view) !== value(after)) return true
  }
  return false
}

function unavailable(view, target, changes) {
  for (const change of changes) {
    const reason = restriction(view, target, change)
    if (reason) return reason
  }
  // A surviving sibling business key guarantees a non-deleting edit at
  // the final matching position. Avoid cloning a large preset list per bit.
  if (!target.displaced && changes.length === 1 && changes[0].path.length > 1 &&
    Object.keys(DEFAULTS).some(k => k !== group && k !== changes[0].path[1] && Object.hasOwn(target.row.settings ?? {}, k))) return
  return candidate(view, target, changes).reason
}

function batchReason(view, target, changes) {
  if (!changes.length || view.nested.issues.some(i => i.path[1] === 'presets')) return 'invalid'
  // A lower layer with any custom item keeps its choice after a HOME clear,
  // so the group would not return to its default there.
  if (view.facts.writeLayer === 'home' && clearTargets('profile', view.facts.rows.profile?.settings?.[group]).length) return 'cross-layer'
  const reason = changes.map(change => restriction(view, target, change)).find(Boolean)
  if (reason) return reason
  if (target.configs.length > 1 && target.precise) {
    const trial = candidate(view, target, changes)
    if (trial.remove && trial.config.settings?.[group]?.presets &&
      Object.keys(trial.config.settings[group].presets).length) return 'restore'
  }
}

export function fieldInfo(view) {
  const { writeLayer, rows, sources } = view.facts
  const target = editTarget(view)
  function describe(path, change) {
    const source = change?.source ?? sourceOf(view, path)
    const setReason = change || path.length === 1 ? 'invalid' : restriction(view, target, { op: 'set', path, source })
    const unsetReason = custom(source) ? unavailable(view, target, [change ?? { op: 'unset', path, source }]) : undefined
    return { path, source, custom: custom(source), writeLayer, canSet: !setReason, canUnset: custom(source) && !unsetReason,
      ...(setReason ? { setReason } : {}), ...(unsetReason ? { unsetReason } : {}) }
  }
  const fields = Object.keys(DEFAULTS).filter(k => k !== group).map(k => describe(['settings', k]))
  if (sources.settings) fields.push(describe(['settings']))
  fields.push(describe(['settings', group, 'mode']))
  const bound = view.facts.settings?.boundPresets
  const ids = new Set(Object.keys(view.nested.value.presets))
  if (Array.isArray(bound)) for (const id of bound) if (typeof id === 'string' && id) ids.add(id)
  for (const id of ids) {
    fields.push(describe([...presetsPath, id, 'mode']))
    for (const key of GUIDANCE_IDS) fields.push(describe([...presetsPath, id, 'guidance', key]))
  }
  const nestedIssues = repairs(view).map(({ issue, change }) => ({ ...issue, ...describe(change.path, change), issueId: change.issueId }))
  const all = presetChanges(view)
  const canClearPresets = !batchReason(view, target, all) && !unavailable(view, target, all)
  const split = Boolean((hasSettings(rows.home?.settings) || sources.settings === 'home') &&
    [...fields, ...nestedIssues].some(f => f.unsetReason === 'cross-layer'))
  const setReason = target.reason ?? (target.displaced && !target.precise ? 'position' : undefined)
  return { fields, nestedIssues, split, canClearPresets, hasEarlierOverride: target.configs.length > 1,
    newPreset: { canSet: !setReason, setReason, writeLayer } }
}

export function planEdit(before, ops, reject, stale = false, expectedLayerVersion = before.layerVersion) {
  const { name, facts: { sources, writeLayer } } = before
  const target = editTarget(before), changes = [], failures = []
  const invalid = repairs(before, expectedLayerVersion)
  const batch = ops.some(op => op.op === 'clearPresets')
  const repair = ops.some(op => op.path?.length === 1)
  let matchedRepair = false
  function problem(change, kind) {
    failures.push({ kind, path: change.path, key: change.path[1] ?? 'settings', source: change.source,
      message: kind, rawReadable: false, issueId: change.issueId })
  }
  for (const op of ops) {
    if (op.op === 'clearInvalid') {
      const found = invalid.find(item => item.change.issueId === op.issueId)
      if (!found) {
        if (stale) continue
        reject('invalid')
      }
      matchedRepair = true
      changes.push(found.change)
    } else if (op.op === 'clearPresets') {
      const all = presetChanges(before)
      const reason = batchReason(before, target, all)
      if (reason) problem({ path: presetsPath, source: reason === 'cross-layer' ? 'profile' : writeLayer }, reason)
      else changes.push(...all)
    } else changes.push({ ...op, source: sourceOf(before, op.path) })
  }
  for (const change of changes) {
    const reason = restriction(before, target, change)
    if (reason) problem(change, reason)
  }
  if (stale && !matchedRepair && !failures.some(f => f.kind === 'cross-layer')) reject('conflict')
  if (failures.length) reject(failures[0].kind, null, null, failures)
  if (Boolean(sources.settings) !== repair || repair && changes.some(c => c.path.length > 1 && c.op !== 'set')) reject('invalid')
  // A batch clear owns the whole group: no other operation may touch its
  // mode, legacy switch or any preset in the same submission.
  if (batch && ops.some(op => op.path && op.path.length > 2 && prefixOf(['settings', group], op.path) || op.op === 'clearInvalid' &&
    invalid.some(({ change }) => change.issueId === op.issueId && prefixOf(['settings', group], change.path)))) reject('invalid')
  const seen = new Set()
  for (const { path } of changes) {
    if (seen.has(keyOf(path))) reject('invalid')
    seen.add(keyOf(path))
  }
  for (const { path } of changes) {
    for (let i = 2; i < path.length; i++) if (seen.has(keyOf(path.slice(0, i)))) reject('invalid')
  }
  changes.sort((a, b) => Number(a.op === 'set') - Number(b.op === 'set'))
  const { reason, remove, config, position } = candidate(before, target, changes)
  if (reason) {
    for (const change of changes) problem(change, reason)
    reject(reason, null, null, failures)
  }
  if (stale) reject('conflict')
  const files = { ...before.files }
  const patches = files[writeLayer] = structuredClone(files[writeLayer])
  if (remove) {
    const index = target.configs.at(-1).index
    delete patches[index].config
    if (Object.keys(patches[index]).every(k => k === 'id' || k === 'name')) patches.splice(index, 1)
  } else if (target.matches.length) patches[position?.index ?? target.matches.at(-1).index].config = config
  else patches.push({ id, name, config })
  const after = project(files, name)
  after.facts.uncertain = before.facts.uncertain
  after.layerVersion = before.layerVersion
  after.writable = before.writable
  after.editor = before.editor
  after.entry = before.entry
  if (!equal(after.facts.current, config)) reject('overridden')
  if (batch && presetChanges(after).length) {
    if (position?.remove) {
      for (const change of changes) problem(change, 'restore')
      reject('restore', null, null, failures)
    }
    reject('cross-layer')
  }
  const issues = validateSettings(after.facts.settings).concat(after.nested.issues)
  if (after.facts.settings.sectionDamage) issues.push({ path: [], kind: 'corrupt', reason: 'settings must be an object',
    original: after.facts.settings.sectionDamage.original })
  return { config, after, issues, position }
}
