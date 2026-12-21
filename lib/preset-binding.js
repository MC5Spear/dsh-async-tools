/** Preset binding and runtime adoption facts shared by guidance, goal, and settings. */
import { getSharedBag } from './shared.js'

const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc').catch(() => ({}))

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

// Adoption only asks whether the Agent's visible set carries this package's
// own definitions (design 1.5). Nothing is restored: a definition the preset
// does not show stays hidden, whoever hid it.
export function adoptionOf(agent) {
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
    const entry = byName.get(name)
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
