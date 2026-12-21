import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'

// Match the very callbacks Cordis mounted. An optional provider can be absent
// without preventing the host row or the other tools from loading.
const modules = {
  ptc: '@deepseek-ai/dsh-tool-registry-ptc',
  schedule: '@deepseek-ai/dsh-tool-schedule',
  workflow: '@deepseek-ai/dsh-tool-workflow',
  pluginManager: '@deepseek-ai/dsh-plugin-manager/tools',
  pluginMarket: '@deepseek-ai/dsh-plugin-market/tools',
  cordisInspect: '@deepseek-ai/dsh-tool-cordis',
}
const providers = Object.fromEntries(await Promise.all(Object.entries(modules).map(async ([key, id]) => {
  try { return [key, (await import(id)).apply] } catch { return [key, null] }
})))

// In both supported hosts the preset generation is the Agent's direct
// parent. Its registrations cannot share a name; closer Agent registrations
// are exempt from restrict(). A more distant provider could be shadowed.
export function providesTool(ctx, agent, key, shared) {
  try {
    return scopeOf(agent.ctx) === agent && registeredInPreset(ctx, scopeParentOf(agent), key, shared) === true
  } catch { return false }
}

export function registeredInPreset(ctx, parent, key, shared) {
  if (!parent) return undefined
  try {
    if (key === 'asyncWorkflow') return shared.workflowScopes?.has(parent) === true
    const plugin = providers[key]
    if (!plugin) return undefined
    const registry = ctx.registry
    const runtime = registry.get(plugin)
    if (!runtime) return false
    for (const fiber of runtime.fibers) {
      if (scopeOf(fiber.ctx) !== parent || fiber.uid == null) continue
      if (key === 'ptc') {
        if (fiber.getEffects().some(effect => effect.label === 'ptc-tool-registry.root')) return true
        continue
      }
      if (key === 'workflow' && fiber.effectiveConfig?.toolName !== 'workflow') continue
      // Schedule and market register only in their service injection child.
      if (key === 'schedule' || key === 'pluginMarket') {
        for (const childRuntime of registry.values()) {
          for (const child of childRuntime.fibers) {
            if (child.parent.fiber === fiber && scopeOf(child.ctx) === parent && registered(child, key === 'schedule' ? 4 : 1)) return true
          }
        }
      } else if (registered(fiber, 1)) return true
    }
  } catch { return undefined }
  return false
}

function registered(fiber, count) {
  return fiber.uid != null && fiber.getEffects().filter(effect => effect.label === 'tools.register()').length === count
}
