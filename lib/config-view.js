/** Read-only live config view handed to tool rows. */
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { ESCALATION_TARGETS } from '@deepseek-ai/dsh-sandbox'
import { toolView } from './preset-binding.js'
import { getSharedBag } from './shared.js'

// A nested execution carries only the enclosing token, not the root definition.
// Keep that association for the duration of the actual program dispatch.
export function observePrograms(ctx) {
  const active = new Map()
  ctx.on?.('tools/execute', (exec, next) => {
    if (exec.parent || !exec.toolStep || !exec.definition || !exec.token) return next()
    let program = false
    try {
      const root = ctx.get('tools')?.selectBaseRoot?.(exec.agent)
      program = root?.declaredBy?.({ declarations: [exec.definition] }) === true
    } catch {}
    return program ? track(exec, next) : next()
  }, { global: true })
  async function track(exec, next) {
    active.set(exec.token, exec)
    try { return await next() } finally { active.delete(exec.token) }
  }
  return (exec, current) => {
    const parent = active.get(exec.parent?.token)
    const step = exec.toolStep
    if (!parent || !step || parent.toolStep !== step || parent.agent !== exec.agent || step.agent !== exec.agent
      || parent.rootCallId !== exec.rootCallId || parent.signal.aborted || exec.signal.aborted) return undefined
    const tools = ctx.get('tools')
    const root = tools.selectBaseRoot(exec.agent)
    if (!root.declaredBy({ declarations: [parent.definition] }) || !step.declares(parent.definition)
        || tools.get(parent.name, exec.agent) !== parent.definition) return undefined
    const pinned = toolView(tools, exec.agent, step)
    if (!pinned.ptc || !pinned.entries.includes(exec.definition) || !current.entries.includes(exec.definition)) return undefined
    return pinned.entries
  }
}

export function knownBinding(ctx, entry) {
  return getSharedBag(ctx).asyncDefinitions?.has(entry) === true
}

export function makeConfigView(ctx, settingsState, rowConfig = {}) {
  const row = (rowConfig !== null && typeof rowConfig === 'object') ? rowConfig : {}
  const tools = () => { try { return ctx.get('tools') ?? ctx.tools } catch { return undefined } }
  const settingGet = () => settingsState.get()
  const providerId = () => {
    const raw = settingGet().subagentProvider
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : 'spawn'
  }
  const providerInfo = () => {
    try {
      const subagents = ctx.get('subagents')
      if (!subagents) return undefined
      return typeof subagents.getProvider === 'function' ? subagents.getProvider(providerId()) : undefined
    } catch { return undefined }
  }
  const toolRegistered = (name) => {
    try {
      const service = tools(), scope = scopeOf(ctx)
      const direct = service?.get(name, scope)
      if (direct) return true
      if (!service?.selectBaseRoot) return false
      const view = toolView(service, scope)
      return view.ptc && view.entries.some(entry => entry.name === name && (!name.startsWith('async_') || knownBinding(ctx, entry)))
    } catch { return false }
  }
  const view = {
    get settings() { return settingGet() },
    get cachedSettings() { return settingsState.peek?.() ?? settingGet() },
    get rawSettings() { return settingsState.raw() },
    get degradedDetail() {
      const { issues } = settingsState.read()
      if (!issues || issues.length === 0) return null
      return issues.slice(0, 2).map(issue => `${issue.field}: ${issue.reason}`).join('; ')
    },
    get agentLang() { return settingGet().agentLang === 'zh' ? 'zh' : 'en' },
    get lang() { return this.agentLang },
    get uiLang() { return settingGet().uiLang },
    get maxResultChars() { return settingGet().maxResultChars },
    get defaultYieldMs() { return settingGet().defaultYieldMs },
    get minYieldMs() { return settingGet().minYieldMs },
    get maxYieldMs() { return settingGet().maxYieldMs },
    get defaultWaitMs() { return settingGet().defaultWaitMs },
    get minWaitMs() { return settingGet().minWaitMs },
    get maxWaitMs() { return settingGet().maxWaitMs },
    get pollIntervalMs() { return settingGet().pollIntervalMs },
    get workflowProgressLog() { return settingGet().workflowProgressLog },
    get fullCommandEcho() { return settingGet().fullCommandEcho },
    get jobKind() { return settingGet().jobKind },
    get subagentProvider() { return providerId() },
    get silentFailureGuard() { return settingGet().silentFailureGuard },
    get askTakeover() { return settingGet().askTakeover },
    get agentManageGoal() { return settingGet().agentManageGoal },
    get askTimeoutMs() { return settingGet().askTimeoutMs },
    get askExtendMs() { return settingGet().askExtendMs },
    get askAutoExtendMs() { return settingGet().askAutoExtendMs },
    get boundPresets() { return settingGet().boundPresets },
    get guidanceAndTools() { return settingGet().guidanceAndTools },
    get shell() {
      let sh
      try { sh = ctx.get('shell') ?? ctx.shell } catch { sh = undefined }
      const dialect = sh?.program?.dialect
      if (dialect === 'bash' || dialect === 'sh') return 'bash'
      return 'PowerShell'
    },
    get escalationModes() {
      let sh
      try { sh = ctx.get('shell') ?? ctx.shell } catch { sh = undefined }
      return sh?.sandboxMode === undefined ? [] : [...ESCALATION_TARGETS]
    },
    get hasJobList() { return toolRegistered('job_list') },
    get hasJobKill() { return toolRegistered('job_kill') },
    get hasAsyncWait() { return toolRegistered('async_wait') },
    get hasAsyncAgent() { return toolRegistered('async_agent') },
    get hasModelDiscovery() { return toolRegistered('async_list_subagent_models') },
    get backendName() {
      const info = providerInfo()
      return info?.id ?? info?.name ?? providerId()
    },
    get backendSupportsModel() {
      const info = providerInfo()
      if (!info) return true
      const capabilities = info.capabilities ?? info.descriptor?.capabilities ?? {}
      if (capabilities.agentOptions === false) return false
      return true
    },
    get backendAgentOptions() {
      const info = providerInfo()
      if (!info) return undefined
      return (info.capabilities ?? info.descriptor?.capabilities ?? {}).agentOptions === true
    },
    get backendSupportsAgentPreset() {
      const info = providerInfo()
      if (!info) return false
      const capabilities = info.capabilities ?? info.descriptor?.capabilities ?? {}
      return capabilities.agentPreset === true && info.inheritsParentContext !== true
    },
    get backendAgentRouteDefaults() {
      const info = providerInfo()
      return info?.agentRouteDefaults
    },
    get agentOptionsDefault() {
      return (row.agentOptions !== null && typeof row.agentOptions === 'object') ? row.agentOptions : undefined
    },
    get agentPresetDefault() {
      return typeof row.agentPreset === 'string' ? row.agentPreset : undefined
    },
    get agentPresetAllowed() {
      return Array.isArray(row.allowedAgentPresets) ? [...row.allowedAgentPresets] : undefined
    },
    get inheritsParentContext() {
      const info = providerInfo()
      const capabilities = info?.capabilities ?? info?.descriptor?.capabilities ?? {}
      const value = info?.inheritsParentContext ?? capabilities.inheritsParentContext
      return value === true
    },
    get presetChoices() {
      const allowed = this.agentPresetAllowed
      if (!Array.isArray(allowed) || allowed.length === 0) return []
      return this.backendSupportsAgentPreset ? [...allowed] : []
    },
    get goalDisabled() { return settingGet().agentManageGoal !== true },
  }
  return view
}
