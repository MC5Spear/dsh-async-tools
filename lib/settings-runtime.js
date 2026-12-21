import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { symbols } from '@deepseek-ai/cordis'
import { createSettingsState, DEFAULTS, SETTINGS_NS, LOG_PREFIX } from './config.js'
import { hostVersions } from './host-schema.js'
import { loadLayers } from './settings-layers.js'
import { editPosition } from './settings-transaction.js'

const ACTIVE = 2 // Cordis FiberState.ACTIVE (const enum)

// rc.2 and later may rewrite a legacy manifest inside loadProfileDirectory,
// even via settings.describe or editor.configuration. Leave migration to
// startup. rc.1 still ships the old CUA bundle and performs no such rewrite.
const oldCua = '@deepseek-ai/dsh-cua-bundle'
let bootVersion, retired
try {
  const json = { with: { type: 'json' } }
  bootVersion = (await import('@deepseek-ai/dsh-app-boot/package.json', json)).default.version
  const official = await import('@deepseek-ai/dsh-official-bundles/package.json', json)
  if (hostVersions.includes(bootVersion) && official.default.version === bootVersion) {
    retired = (await import('@deepseek-ai/dsh-official-bundles')).RETIRED_BUNDLES
  }
} catch {}
function readOnlyProfile(ctx) {
  if (!retired) throw Error('Profile checks unavailable')
  const profile = ctx.get('profileContext')
  const manifest = JSON.parse(readFileSync(join(profile.dir, 'package.json'), 'utf8'))
  const bundles = manifest.dsh?.profile?.bundles ?? []
  // Selected or merely installed: either way a read would migrate the profile.
  const migrateCua = bootVersion !== '0.3.0-rc.1' &&
    (bundles.includes(oldCua) || Object.hasOwn(manifest.dependencies ?? {}, oldCua))
  if (bundles.some(name => retired.has(name)) || migrateCua) {
    throw Error('Profile migration required')
  }
  return profile
}

function capture(owner, ref) {
  try {
    const raw = owner.rawConfig
    return { raw, copy: structuredClone(raw), value: structuredClone(ref.get()) }
  } catch { return null }
}

// The Loader retains the new raw input before resolving it. Editor preflight
// resolves a separate candidate and must not replace the running input.
function observe(ctx, owner, retained, resolved, preflight) {
  let frame
  ctx.on('internal/config', (fiber, next) => {
    if (fiber !== owner) return next()
    const parent = frame
    const call = frame = {}
    try {
      const result = next()
      if (call.retained && call.raw === owner.rawConfig) resolved(capture(owner, result?.settings))
      else if (!call.retained && call.raw) preflight(call.raw)
      return result
    } finally { frame = parent }
  }, { prepend: true })
  ctx.on('internal/config', (fiber, next) => {
    const raw = next()
    if (fiber === owner && frame) {
      frame.raw = raw
      if (raw === owner.rawConfig) frame.retained = retained(raw)
    }
    return raw
  })
}

export function createSettingsRuntime(ctx, ref, changed) {
  const owner = ctx.fiber, entry = owner.entry
  let parsed = capture(owner, ref), accepted, baseline, trial
  let input = !entry && !ref?.get ? ref : parsed?.value ?? DEFAULTS
  let snapshot = createSettingsState(input).read()
  let ready = false, disposed = false, checking = false, announced = false, warned = false
  let cache, last, pending, missedView = false
  const dependencies = ['profileContext', 'configEditor', 'settings', 'appReady']
  // All readers, including registry enumeration, use the adopted snapshot.
  const get = () => structuredClone(snapshot.settings)
  const readState = () => structuredClone(snapshot)
  const settingsState = {
    read: readState, get, peek: get, peekState: readState,
    raw: () => structuredClone(input),
    refresh: () => structuredClone({ value: snapshot.settings, issues: snapshot.issues }),
    get startupIssues() { return structuredClone(snapshot.startupIssues) },
  }
  function active() {
    return !disposed && entry && owner.entry === entry && entry.fiber?.ctx.fiber === owner && owner.state === ACTIVE
  }
  function matches(facts) {
    return parsed && owner.rawConfig === parsed.raw && equal(owner.rawConfig, parsed.copy) &&
      equal(parsed.copy ?? {}, facts.current) && equal(entry.options.config ?? {}, facts.current) &&
      owner.effectiveConfig?.settings === ref && equal(ref.get(), parsed.value)
  }
  function ordinaryConfirmed() {
    try { return Boolean(accepted && active() && accepted.parsed === parsed && matches(accepted.facts)) }
    catch { return false }
  }
  function readGoalSetting() {
    // Ordinary fields can fall back individually. A damaged container or a
    // rejected switch cannot authorize a request from that fallback.
    if (!ordinaryConfirmed() || snapshot.issues.some(issue => !issue.path.length || issue.path[0] === 'agentManageGoal')) return 'unknown'
    const value = snapshot.settings.agentManageGoal
    return value === true ? 'on' : value === false ? 'off' : 'unknown'
  }
  function confirmed() {
    try { return Boolean(!pending && cache && ordinaryConfirmed() && ctx.get('settings') && ctx.get('configEditor')) }
    catch { return false }
  }
  function notify(revision) {
    try { ctx.emit('settings/document-updated', SETTINGS_NS, revision) } catch {}
  }
  function warn() {
    if (warned) return
    warned = true
    try { process.stderr.write(`${LOG_PREFIX} layered settings not confirmed; goal permission unavailable\n`) } catch {}
  }

  // File positions and the form revision protect edits, not runtime reads.
  // A preview or a save conflict check never publishes its disk view.
  function load() {
    const editor = ctx.get('configEditor')
    return { ...loadLayers(readOnlyProfile(ctx), entry, editor), editor, entry }
  }
  function document(current) {
    readOnlyProfile(ctx)
    const settings = ctx.get('settings')
    const revision = settings.describe().find(row => row.ns === SETTINGS_NS)?.revision
    if (!Number.isInteger(revision)) throw Error('Missing settings revision')
    current ??= load()
    const { facts } = current
    if (!last || !equal(last.facts, facts)) last = { facts, layerVersion: randomUUID() }
    last.revision = revision
    return { ...current, revision, layerVersion: last.layerVersion, writable: settings.writable === true && ready }
  }
  function read() {
    if (!active()) throw Error('Inactive settings row')
    return document()
  }
  function view() {
    if (!confirmed()) { missedView = true; return undefined }
    try { return { ...cache, writable: cache.writable && ctx.get('settings').writable === true } }
    catch { return undefined }
  }

  // Volatile publication may still roll back. Keep the last settled fallback
  // separate so a transient value cannot become a later invalid field's default.
  function adopt(facts, settled) {
    const previous = snapshot
    if (!accepted || !equal(input, facts.settings)) {
      input = facts.settings
      let raw = baseline?.settings ?? input
      const state = createSettingsState({ get: () => raw })
      raw = input
      snapshot = state.read()
      if (baseline) snapshot.startupIssues = baseline.startupIssues.filter(old => snapshot.issues.some(issue => equal(old, issue)))
      if (snapshot.degraded) state.refresh()
    }
    if (settled) baseline = snapshot
    accepted = { facts, parsed }
    warned = false
    if (active() && (!announced || !equal(previous, snapshot))) {
      announced = true
      try { changed() } catch {}
    }
  }
  function synchronize(phase) {
    if (checking || disposed || !entry || pending?.after) return
    checking = true
    const previous = cache
    try {
      if (phase !== 'apply' && !active()) return
      const current = load()
      const { facts } = current
      if (!matches(facts)) throw Error('Unpublished configuration')
      // The native editor may still restore an invalid document after a
      // preflighted repair. Preserve the fallback it used until then.
      const tentative = baseline?.degraded && trial !== undefined && equal(trial, facts.current)
      if (phase === 'reload') trial = undefined
      adopt(facts, phase !== 'volatile' && !tentative)
      if (!ready || !active()) return
      // A failed form description does not undo a successful runtime update.
      try { cache = document(current) } catch { cache = undefined }
      if (last && (missedView || previous?.layerVersion !== cache?.layerVersion)) notify(last.revision)
      missedView = false
    } catch {
      accepted = cache = undefined
      if (phase !== 'apply') {
        warn()
        if (previous) notify(previous.revision)
      }
    } finally { checking = false }
  }
  observe(ctx, owner, raw => {
    if (parsed && parsed.raw === raw && equal(parsed.copy, raw)) return false
    parsed = null
    return true
  }, value => {
    parsed = value
    // Equal resolved values do not emit volatile-update. After the synchronous
    // Loader commit the raw source can still have changed (e.g. an unset).
    queueMicrotask(() => {
      if (value && parsed === value && accepted?.parsed !== value && !pending) synchronize('volatile')
    })
  }, raw => {
    if (pending) return
    try { trial = equal(raw, parsed?.copy) ? undefined : structuredClone(raw) } catch { trial = undefined }
  })
  ctx.on('internal/status', fiber => {
    if (fiber !== owner) return
    if (active()) synchronize('active')
    else accepted = cache = undefined
  })
  ctx.on('internal/service', (name, value) => {
    if (!dependencies.includes(name) || disposed) return
    if (pending) pending.interrupted = true
    cache = undefined
    if (value) synchronize('service')
  })
  ctx.on('loader/volatile-update', () => synchronize('volatile'), { prepend: true })
  ctx.on('app-boot/config-reload', () => {
    // HOME may replace the whole row with a language-only override. A profile
    // change below it then produces no volatile update for this row.
    if (!pending?.after) return synchronize('reload')
    const tx = pending
    if (tx.notice) tx.interrupted = true
    tx.notice = parsed
    try {
      const { facts } = load()
      if (!active() || !matches(facts) || !equal(facts, tx.after)) tx.interrupted = true
    } catch { tx.interrupted = true }
  })
  synchronize('apply')
  const off = ctx.get('appReady')?.onReady(() => {
    if (ready || disposed) return
    ready = true
    synchronize('ready')
  })
  ctx.effect(() => () => { disposed = true; off?.() })

  function services() {
    return dependencies.map(name => {
      const service = ctx.get(name)
      return service?.[symbols.original] ?? service
    })
  }
  async function commit(start, plan, recheck, reject) {
    if (pending) reject('conflict')
    trial = undefined
    const tx = pending = { providers: services() }
    const interrupted = () => tx.interrupted || services().some((service, i) => !service || service !== tx.providers[i])
    let result
    try {
      const check = (current, inherited, preflight = false) => {
        const locked = read()
        const checked = recheck(locked)
        if (interrupted() || !matches(locked.facts) || !equal(current, locked.facts.current) ||
          !equal(inherited, locked.facts.inherited) || !equal(checked.position, plan.position) ||
          !equal(checked.after.facts, plan.after.facts) || !equal(checked.config, plan.config) ||
          (plan.position && !equal(locked.files, start.files))) reject('conflict')
        // The position adapter checks again just before rewriting the document.
        if (!preflight) {
          tx.after = checked.after.facts
          tx.before = parsed
        }
        return structuredClone(checked.config)
      }
      const verify = () => {
        result = read()
        if (interrupted() || !tx.notice || tx.notice !== parsed || !equal(result.facts, tx.after) ||
          !matches(result.facts) || !equal(result.files[start.facts.writeLayer], plan.after.files[start.facts.writeLayer])) reject('unconfirmed')
      }
      if (plan.position) await editPosition(start, plan, check, verify, reject)
      else await start.editor.edit(entry, check)
      verify()
      adopt(result.facts, true)
      cache = result
    } catch (error) {
      // A failed preflight has no publication to recover. After an actual
      // update, reconcile the current row (possibly restored), never replay the edit.
      if (!tx.after) throw error
      tx.recover = Boolean(tx.notice || tx.before !== parsed)
      if (!tx.recover && !tx.interrupted) {
        let unchanged = false
        try {
          const current = read()
          unchanged = matches(current.facts) && equal(current.facts, start.facts)
        } catch {}
        if (unchanged) throw error
      }
      reject('unconfirmed')
    } finally {
      pending = undefined
      if (tx.recover) synchronize('recovery')
      if (last) notify(last.revision)
    }
    if (!confirmed() || !equal(snapshot.settings, result.facts.settings)) reject('unconfirmed')
    return result
  }
  return { settingsState, readGoalSetting, confirmed, ordinaryConfirmed, view, read, commit }
}
