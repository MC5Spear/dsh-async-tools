/** Preset binding and runtime adoption facts shared by guidance, goal, and settings. */
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import { getSharedBag } from './shared.js'

const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc').catch(() => ({}))
const { NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline').catch(() => ({}))
// Only the official `apply` callback is needed, to find the Cordis fiber that
// installed an rc.3/4 `allow` root. Nothing else is read from the module.
const nativeRegistry = await import('@deepseek-ai/dsh-tool-registry-native').catch(() => undefined)

// All four supported ToolsService versions expose this read-only lookup at
// runtime. The rc.3/4 `allow` root is a plain object, so it reads as Native;
// its name filter already applies to `getAll` and to a captured step's
// declarations. Never infer a program registry from its entry name or parse
// the SDK text.
export function toolView(tools, scope, step) {
  const root = tools.selectBaseRoot?.(scope)
  const ptc = !!PtcToolRegistry && root instanceof PtcToolRegistry
  const direct = step ? step.declarations.filter(entry => step.declares(entry)) : tools.getAll(scope)
  if (!Array.isArray(direct)) throw new Error('Tool declarations unavailable')
  if (!ptc) return { entries: direct, ptc }
  if (!root.declaredBy(step ?? { declarations: direct })) return { entries: [], ptc: false }
  return { entries: root.bindings(scope, step), ptc }
}

export function originalTool(entry) {
  const seen = new Set()
  while (entry?.origin && !seen.has(entry)) {
    seen.add(entry)
    entry = entry.origin
  }
  return entry
}

// The Agent's own restriction layer is where this package's deny lives, in
// every supported ToolsService version: `restrict()` appends one compiled
// `{ deny: Set }` object to `layers.peek(agent).restrictions`, and the layer
// goes away once it is empty. These helpers identify that object by comparing
// the layer before and after the call, never by guessing from the outside.

/** The filter objects of the Agent's own layer, copied at once; an empty set
 * when the Agent has no layer yet, `undefined` when the layer is unreadable. */
export function restrictionObjects(tools, agent) {
  try {
    return new Set(tools.layers?.peek?.(agent)?.restrictions?.values?.() ?? [])
  } catch { return undefined }
}

/** The single-name deny this package just added for `name`, recorded only
 * when exactly one filter appeared and it is that deny. `undefined` whenever
 * the identity is in doubt; then the caller simply never restores. */
export function addedDeny(tools, agent, before, name) {
  try {
    if (!before) return undefined
    const layers = tools.layers
    const layer = layers.peek(agent)
    if (!layer) return undefined
    const added = [...layer.restrictions.values()].filter(filter => !before.has(filter))
    const [filter] = added
    if (added.length !== 1 || filter?.allow !== undefined || !(filter.deny instanceof Set)
        || filter.deny.size !== 1 || !filter.deny.has(name)) return undefined
    return { filter, layers, layer, agent }
  } catch { return undefined }
}

const UNAVAILABLE = Symbol('unavailable')

// The rc.3/4 `allow` root is a plain object, so `instanceof` cannot vouch for
// it. It counts as official only when the Cordis fiber of the official
// `native.apply` plugin, in the scope that selected this root, holds a live
// `tools.setRoot()` effect and sees this same ToolsService. The fiber may still
// be LOADING when `tools/change` from its own `setRoot()` reaches listeners.
function officialAllowRoot(ctx, tools, agent, root) {
  const apply = nativeRegistry?.apply
  if (typeof apply !== 'function' || !root || typeof root !== 'object') return false
  if (!['register', 'include', 'get', 'getAll'].every(key => typeof root[key] === 'function')) return false
  const selection = scope => { try { return tools.selectBaseRoot(scope) } catch { return UNAVAILABLE } }
  const chain = scopeChainOf(agent)
  if (selection(agent) !== root) return false
  let site
  for (let i = 0; i < chain.length; i++) {
    const outer = i + 1 < chain.length ? selection(chain[i + 1]) : selection(undefined)
    if (outer !== root) { site = chain[i]; break }
  }
  const fibers = ctx.registry?.get?.(apply)?.fibers ?? []
  for (const fiber of fibers) {
    if (fiber?.uid == null || scopeOf(fiber.ctx) !== site) continue
    if (fiber.state !== 1 && fiber.state !== 2) continue
    if (!fiber.getEffects?.().some(effect => effect?.label === 'tools.setRoot()')) continue
    try { if (fiber.ctx.get?.('tools')?.layers === tools.layers) return true } catch {}
  }
  return false
}

/** Whether the Agent's own layer hides `name` through nothing but this
 * package's recorded deny, every ancestor layer offers no other definition of
 * it, and the root the Agent selects resolves `definition` for a sibling
 * viewer that carries the Agent's parent but none of its restrictions. Read
 * only: it changes no list, lifts no restriction and replays no external
 * decision; any doubt answers false. */
export function solelyHiddenBy(ctx, tools, agent, parent, viewer, own, name, definition, definitions) {
  try {
    if (!parent || !own || own.agent !== agent || !definition || !definitions?.has(definition)) return false
    const { filter, layers, layer } = own
    if (layers !== tools.layers || tools.layers.peek(agent) !== layer) return false
    if (filter.allow !== undefined || !(filter.deny instanceof Set) || filter.deny.size !== 1 || !filter.deny.has(name)) return false
    let blockers = 0
    for (const candidate of layer.restrictions.values()) {
      const hides = (candidate.allow !== undefined && !candidate.allow.has(name))
        || (candidate.deny !== undefined && candidate.deny.has(name))
      if (!hides) continue
      if (candidate !== filter) return false
      blockers += 1
    }
    if (blockers !== 1) return false
    // The Agent's own layer must not offer the name at all: its registrations
    // and includes sit above restrictions, and a conflict there counts too.
    // `candidate()` is the host's own place-level lookup (registration, then
    // each included registry for the viewing scope, same definition merged,
    // different definitions reported as one conflicting candidate).
    if (layer.candidate(name, agent) !== undefined) return false
    // Resolve the inherited places the way `registered()` does: nearest
    // ancestor first, global layer last. The first place that offers the name
    // to the actual Agent must offer exactly this definition; no place
    // offering it is no proof, since the viewer-side answer may come from an
    // inclusion that answers the viewer but not the Agent.
    let provided = false
    for (const key of [...scopeChainOf(agent).slice(1), undefined]) {
      const ancestor = key === undefined ? tools.layers.global : tools.layers.peek(key)
      if (!ancestor) continue
      const offered = ancestor.candidate(name, agent)
      if (offered === undefined) continue
      if (offered !== definition) return false
      provided = true
      break
    }
    if (!provided) return false
    // The same-parent viewer, without the Agent's restrictions, must resolve
    // to the same definition; a conflict there throws and answers false.
    if (tools.registrations.get(name, viewer) !== definition) return false
    const root = tools.selectBaseRoot(agent)
    if (tools.selectRoot?.(agent) !== root) return false
    let entry
    if (NativeToolRegistry && root instanceof NativeToolRegistry) entry = root.get(name, viewer)
    else if (PtcToolRegistry && root instanceof PtcToolRegistry) {
      if (!root.declaredBy({ declarations: tools.getAll(agent) })) return false
      entry = root.bindings(viewer, undefined).find(candidate => candidate.name === name)
    } else if (officialAllowRoot(ctx, tools, agent, root)) entry = root.get(name, viewer)
    else return false
    return originalTool(entry) === definition
  } catch { return false }
}

export function composedPresetOf(ctx, agent) {
  try {
    const presets = ctx.get('agentPresets')
    if (!presets || typeof presets.composedPreset !== 'function') return null
    const scope = agent?.ctx
    return scope ? presets.composedPreset(scope) ?? null : null
  } catch {
    return null
  }
}

export function presetBound(settings, presetId) {
  if (!presetId) return false
  const list = settings?.boundPresets
  return Array.isArray(list) && list.includes(presetId)
}

export function guardEnabled(ctx, settings, agent) {
  return settings?.silentFailureGuard === true && presetBound(settings, composedPresetOf(ctx, agent))
}

/** Read the tools visible at an Agent's root scope. */
export function visibleToolNames(agent) {
  try {
    const tools = agent?.ctx?.get?.('tools') ?? agent?.ctx?.tools
    if (!tools || typeof tools.getAll !== 'function') return []
    const list = tools.getAll(agent)
    return Array.isArray(list) ? list.map(d => d?.name).filter(n => typeof n === 'string') : []
  } catch {
    return []
  }
}

// Only restore a workflow definition hidden by our own restriction, never
// one absent from the original Agent view or supplied by another plugin.
export function adoptionOf(agent, hiddenWorkflow) {
  let entries = [], ptc = false, readable = false
  try {
    const tools = agent.ctx.get?.('tools') ?? agent.ctx.tools
    ;({ entries, ptc } = toolView(tools, agent))
    readable = true
  } catch {}
  const byName = new Map(entries.map(entry => [entry.name, originalTool(entry)]))
  const names = [...byName.keys()]
  const definitions = readable ? getSharedBag(agent.ctx).asyncDefinitions : undefined
  const owns = name => {
    const entry = byName.get(name) ?? (name === 'async_workflow' ? hiddenWorkflow : undefined)
    if (!entry || !definitions) return false
    if (definitions.has(entry)) return true
    return name === 'async_run' && [...definitions].some(tool => tool.registry?.get(name, agent) === entry)
  }
  const adopted = owns('async_wait') && (owns('async_run') || owns('async_workflow'))
  return { names, set: new Set(names), adopted, ptc, byName, readable }
}

export function presetChoicesOf(ctx) {
  try {
    const presets = ctx.get('agentPresets')
    if (!presets || typeof presets.list !== 'function') return []
    const result = presets.list()
    if (Array.isArray(result)) return result
    if (result && typeof result.then === 'function') return result
    return []
  } catch {
    return []
  }
}

export function makePresetBinding(ctx, settingsState) {
  const shared = getSharedBag(ctx)
  const presetOf = (agent) => {
    const direct = composedPresetOf(ctx, agent)
    if (direct) return direct
    return shared.presetOf?.(agent) ?? null
  }
  return {
    presetOf,
    bound(agent) {
      const settings = settingsState.get()
      return presetBound(settings, presetOf(agent))
    },
  }
}
