/**
 * dsh-async-tools plugin entry: row dispatch between host role (no toolName)
 * and single-tool rows (toolName present).
 */
import { LOG_PREFIX } from './config.js'
import { createAgentTool } from './agent.js'
import { createListModelsTool } from './list-models.js'
import { makeConfigView } from './config-view.js'
import { applyHost, assertHostCompatibility, configureSettingsRow } from './host.js'
import { createRunTool } from './jobs.js'
import { createWaitTool } from './wait.js'
import { createWorkflowTool } from './workflow.js'
import { createSettingsState } from './config.js'
import { getSharedBag } from './shared.js'
import { scopeOf } from '@deepseek-ai/dsh-scope'

export const name = 'dsh-async-tools'

function safeService(ctx, serviceName) {
  try {
    const value = ctx[serviceName]
    if (value !== undefined) return value
  } catch {}
  try { return ctx.get(serviceName) } catch { return undefined }
}

function usableSettings(settings) {
  if (settings && typeof settings.get === 'function') return settings
  return { get: () => ({}), raw: () => undefined }
}

function createLiveSettingsState(shared, rawConfig) {
  let local
  const current = () => {
    if (shared.settingsState && typeof shared.settingsState.get === 'function') return shared.settingsState
    if (!local) local = createSettingsState(rawConfig?.settings)
    return local
  }
  return {
    get() { return current().get() },
    peek() { return current().peek?.() ?? current().initial },
    raw() { return current().raw() },
    read() {
      const state = current()
      const result = state.read()
      if (state !== local) return result
      const reason = result.settings.agentLang === 'zh' ? '设置尚未同步' : 'Settings haven’t synced'
      return { ...result, degraded: true, issues: [{ field: 'async-tools-host', reason }, ...result.issues] }
    },
    refresh() { return current().refresh() },
    get startupIssues() { return current().startupIssues },
  }
}

function applyToolRow(ctx, rawConfig, toolName) {
  configureSettingsRow(ctx)
  const shared = getSharedBag(ctx)
  const settingsState = createLiveSettingsState(shared, rawConfig)
  const configView = makeConfigView(ctx, settingsState, rawConfig)
  let tool
  let extraCleanup = null

  // Old preset revisions can still mount this row; only the host provides the tool.
  if (toolName === 'async_goal') return
  const factory = {
    async_run: createRunTool,
    async_wait: createWaitTool,
    async_agent: createAgentTool,
    async_workflow: createWorkflowTool,
    async_list_subagent_models: createListModelsTool,
  }[toolName]
  if (factory === undefined) {
    throw new Error(`${LOG_PREFIX} unknown toolName ${JSON.stringify(toolName)}`)
  }
  tool = factory(ctx, configView, rawConfig)
  const tools = safeService(ctx, 'tools')
  if (typeof tools?.[toolName === 'async_run' ? 'include' : 'register'] !== 'function') {
    throw new Error(`${LOG_PREFIX} tools service is unavailable for row ${toolName}`)
  }
  // Registration emits tools/change synchronously. Make ownership visible first.
  const definitions = shared.asyncDefinitions ??= new Set()
  definitions.add(tool)
  let disposeTool
  try {
    disposeTool = toolName === 'async_run' ? tools.include(tool.registry) : tools.register(tool)
  } catch (error) {
    definitions.delete(tool)
    throw error
  }
  const workflowScope = toolName === 'async_workflow' ? scopeOf(ctx) : undefined
  if (workflowScope !== undefined) {
    shared.workflowScopes ??= new Set()
    shared.workflowScopes.add(workflowScope)
  }
  let disposeController = null
  if (toolName === 'async_run' || toolName === 'async_workflow') {
    const jobs = safeService(ctx, 'jobs')
    if (jobs && typeof jobs.attachController === 'function') {
      try { disposeController = jobs.attachController(`async-tools:${toolName}`) } catch (error) {
        try { process.stderr.write(`${LOG_PREFIX} attachController failed for ${toolName}: ${String(error?.message ?? error)}\n`) } catch {}
      }
    }
  }
  extraCleanup = () => {
    definitions.delete(tool)
    if (workflowScope !== undefined) shared.workflowScopes.delete(workflowScope)
    try { disposeController?.() } catch {}
    try { disposeTool?.() } catch {}
  }

  const refreshDescription = () => {
    try {
      tool.rebuildText?.(tool.rebuildState?.())
    } catch (error) {
      try { process.stderr.write(`${LOG_PREFIX} description refresh failed for ${toolName}: ${String(error?.message ?? error)}\n`) } catch {}
    }
  }
  if (!(shared.toolRebuilds instanceof Set)) shared.toolRebuilds = new Set()
  shared.toolRebuilds.add(refreshDescription)

  const offVolatile = ctx.on('loader/volatile-update', (paths) => {
    try {
      const touched = !Array.isArray(paths) || paths.some(p => Array.isArray(p) && p[0] === 'settings')
      if (!touched) return
      if (!shared.settingsState) {
        try { settingsState.refresh() } catch {}
      }
      refreshDescription()
    } catch {}
  })
  const offProvider = typeof ctx.on === 'function'
    ? ctx.on('subagent/provider-added', () => refreshDescription(), { global: true })
    : undefined
  const offProviderRemoved = typeof ctx.on === 'function'
    ? ctx.on('subagent/provider-removed', () => refreshDescription(), { global: true })
    : undefined
  const offToolsChange = typeof ctx.on === 'function'
    ? ctx.on('tools/change', () => refreshDescription(), { global: true })
    : undefined

  ctx.effect(() => () => {
    try { offVolatile?.() } catch {}
    try { offProvider?.() } catch {}
    try { offProviderRemoved?.() } catch {}
    try { offToolsChange?.() } catch {}
    shared.toolRebuilds.delete(refreshDescription)
    try { extraCleanup?.() } catch {}
  }, `${LOG_PREFIX} unregister ${String(toolName ?? '(unknown)')}`)
}

/**
 * Cordis plugin entry point.
 * @param {object} ctx - Cordis context.
 * @param {object} pluginConfig - Row config (host row has no toolName).
 */
export function apply(ctx, pluginConfig) {
  const rawConfig = (pluginConfig !== null && typeof pluginConfig === 'object') ? pluginConfig : {}
  const toolName = rawConfig.toolName
  if (toolName === undefined || toolName === null) {
    applyHost(ctx, rawConfig)
    return
  }
  assertHostCompatibility(ctx)
  applyToolRow(ctx, rawConfig, String(toolName))
}

export { Config } from './host-schema.js'
