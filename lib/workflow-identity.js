import { AsyncLocalStorage } from 'node:async_hooks'

// The worker binds the host context of each evaluation. Keep only an opaque
// token there: a late callback must not keep the parent or its job alive.
const current = new AsyncLocalStorage()

export function outsideWorkflow(fn) {
  return current.exit(fn)
}

export function startWorkflow(shared, engine, request, job) {
  const token = Symbol()
  const run = current.run(token, () => engine.start(request))
  const active = shared.activeWorkflows ??= new Map()
  const entry = { id: run.id, parent: request.parent, job, children: new Map() }
  active.set(token, entry)
  function unregister() {
    if (!active.delete(token)) return
    for (const release of entry.children.values()) release()
  }
  return { run, unregister }
}

export function observeWorkflowChildren(ctx, shared, refresh) {
  const children = new Map()
  function start(info) {
    const run = shared.activeWorkflows?.get(current.getStore())
    if (!run || info.local !== true) return
    const agents = ctx.get('agents')
    const child = agents?.get(info.id)
    const header = child?.session?.header
    if (!info.runId || !child || child.id !== info.id || child.session?.id !== info.id
      || header?.origin !== 'subagent' || header.parentSession !== info.parentSessionId
      || run.parent.id !== info.parentSessionId || agents.get(info.parentSessionId) !== run.parent
      || children.has(child) || run.children.has(info.runId)) {
      ctx.logger?.warn?.(`async_workflow: cannot verify child identity for run ${run.id}`)
      return
    }
    function release(disposed = false) {
      run.children.delete(info.runId)
      if (children.get(child)?.release !== release) return
      children.delete(child)
      if (!disposed) refresh(child)
    }
    children.set(child, { runId: info.runId, release })
    run.children.set(info.runId, release)
    refresh(child)
  }
  function end(info) {
    for (const [child, entry] of children) {
      if (entry.runId === info.runId && child.id === info.id) entry.release()
    }
  }
  return {
    has: agent => children.has(agent),
    forget: agent => children.get(agent)?.release(true),
    attach() {
      return [ctx.on('subagent/start', start, { global: true }), ctx.on('subagent/end', end, { global: true })]
    },
    dispose() {
      for (const entry of children.values()) entry.release()
      shared.activeWorkflows?.clear()
    },
  }
}
