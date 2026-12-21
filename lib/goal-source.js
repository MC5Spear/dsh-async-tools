import { createScope, scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

// Compare the host's own exported callbacks. Missing optional peers disable only this feature.
const toolGoal = await import('@deepseek-ai/dsh-tool-goal').catch(() => undefined)
const goal = await import('@deepseek-ai/dsh-goal').catch(() => undefined)

// Cordis 4.2 exports FiberState only to TypeScript.
const active = fiber => fiber?.uid != null && fiber.state === 2
const sameChain = (a, b) => a.length === b.length && a.every((key, index) => key === b[index])

export function createGoalSources(ctx, invalidate) {
  const sources = new Map()
  const views = new Map()
  const { agents, tools } = ctx
  let refreshing = false
  let again = false
  let disposed = false

  function root(agent) {
    const header = agent.session?.header
    return header && agent.id === agent.session.id && agents.get(agent.id) === agent &&
      header.origin !== 'subagent' && (header.delegationDepth === undefined || header.delegationDepth === 0)
  }

  function matches(provider, owner) {
    const local = ctx.fiber.committed
    return active(provider) && active(owner) && ['goals', 'agents', 'tools'].every(key =>
      local?.[key] && provider.committed?.[key] === local[key]) && owner.provisions.has(local.goals)
  }

  // Never enter ctx.tools while an included registry is being queried.
  function current(agent) {
    const source = sources.get(agent)
    if (!source || disposed) return
    try {
      if (source.session === agent.session && root(agent) && sameChain(source.chain, scopeChainOf(agent)) &&
          matches(source.provider, source.owner)) return source
    } catch {}
  }

  function registeredReader(provider, key) {
    const direct = tools.get('get_goal', key)
    if (direct) return direct
    // A Native Agent may inherit a registration from a PTC layer. Inspect the
    // layer through a separate Native root; never switch the Agent's own root.
    if (!views.has(provider)) {
      const viewer = {}
      const scope = createScope(ctx, viewer, { parent: key })
      views.set(provider, { scope, viewer })
      try { scope.ctx.get('tools').setRoot(new NativeToolRegistry()) }
      catch (error) {
        views.delete(provider)
        void scope.dispose()
        throw error
      }
    }
    return tools.get('get_goal', views.get(provider).viewer)
  }

  function resolve(agent, providers, owners) {
    if (!root(agent)) return
    const reader = tools.get('get_goal', agent)
    if (!reader || reader.host !== 'independent') return
    const chain = scopeChainOf(agent)
    for (const key of [...chain, undefined]) {
      const here = providers.filter(fiber => scopeOf(fiber.ctx) === key)
      if (!here.length) continue
      const provider = here[0]
      const owner = owners.find(fiber => matches(provider, fiber))
      if (here.length !== 1 || !owner || registeredReader(provider, key) !== reader) return
      const old = current(agent)
      if (old?.provider === provider && old.owner === owner && old.reader === reader) return old
      return { provider, owner, reader, chain, session: agent.session }
    }
  }

  function remove(agent) {
    sources.delete(agent)
    invalidate(agent)
  }

  function refresh() {
    if (disposed || !toolGoal?.apply || !goal?.GoalService) return
    if (refreshing) { again = true; return }
    refreshing = true
    try {
      // Creating or releasing a comparison root emits tools/change synchronously.
      for (let pass = 0; pass < 2; pass++) {
        again = false
        const providers = [...ctx.registry.get(toolGoal.apply)?.fibers ?? []].filter(active)
        const owners = [...ctx.registry.get(goal.GoalService)?.fibers ?? []].filter(active)
        for (const [provider, view] of views) {
          if (providers.includes(provider)) continue
          views.delete(provider)
          void view.scope.dispose()
        }
        const live = new Set(agents.list())
        for (const agent of sources.keys()) if (!live.has(agent)) remove(agent)
        for (const agent of live) {
          let source
          try { source = resolve(agent, providers, owners) } catch {}
          if (sources.get(agent) !== source) remove(agent)
          if (source) sources.set(agent, source)
        }
        if (!again) break
      }
    } catch {
      for (const agent of sources.keys()) remove(agent)
    } finally { refreshing = false }
  }

  return {
    current, refresh, remove,
    status(fiber) {
      const callback = fiber?.runtime?.callback
      if (callback && (callback === toolGoal?.apply || callback === goal?.GoalService)) refresh()
    },
    dispose() {
      disposed = true
      for (const agent of sources.keys()) remove(agent)
      for (const view of views.values()) void view.scope.dispose()
      views.clear()
    },
  }
}
