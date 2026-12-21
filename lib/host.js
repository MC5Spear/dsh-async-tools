/** Host row: settings snapshot, remote services, delivery ledger, guidance and ask takeover. */
import { assertHostCompatibility } from './host-compat.js'
export { assertHostCompatibility }
import { LOG_PREFIX, HOST_ROW_ID } from './config.js'
import { createSettingsRuntime } from './settings-runtime.js'
import { SettingsStateService } from './settings-state.js'
import { GoalStateService, installGoal } from './goal.js'
import { AskBatchRegistry, AskTakeoverService, shouldTakeover } from './ask-takeover.js'
import { createAskRecords } from './ask-records.js'
import { createGuidanceEngine } from './guidance.js'
import { createDeliveryLedger } from './delivery.js'
import { composedPresetOf, adoptionOf, presetChoicesOf } from './preset-binding.js'
import { getSharedBag } from './shared.js'

function safeGet(ctx, name) {
  try { return ctx.get(name) } catch { return undefined }
}

function logError(where, error) {
  try { process.stderr.write(`${LOG_PREFIX} ${where}: ${String(error?.message ?? error)}\n`) } catch {}
}

/** Configure settings presentation for one row fiber (auto:false) with cleanup. */
export function configureSettingsRow(ctx) {
  try {
    ctx.inject(['settings'], (child) => {
      let dispose
      try { dispose = child.settings.configure({ auto: false }, ctx.fiber) } catch (error) {
        logError('settings.configure failed', error)
        return
      }
      child.effect(() => () => { try { dispose?.() } catch {} })
    })
  } catch (error) {
    logError('settings inject failed', error)
  }
}

/**
 * Host-row entry. `pluginConfig.settings` is the Volatile<SettingsObject> ref.
 */
export function applyHost(ctx, pluginConfig = {}) {
  assertHostCompatibility(ctx)
  // 预设声明行注入这个服务：宿主行退出时服务随 fiber 撤回，两份预设随之解除注册。放在最前面，后段装配抛错时服务也一起撤回。
  ctx.provide('asyncToolsHost', HOST_ROW_ID)
  configureSettingsRow(ctx)
  const runtime = createSettingsRuntime(ctx, pluginConfig?.settings, refreshAll)
  const { settingsState } = runtime
  const shared = getSharedBag(ctx)
  if (!(shared.commands instanceof Map)) shared.commands = new Map()
  if (!(shared.jobGuard instanceof Map)) shared.jobGuard = new Map()
  if (!(shared.toolRebuilds instanceof Set)) shared.toolRebuilds = new Set()
  shared.settingsState = settingsState
  shared.rebuildTools = () => {
    for (const callback of [...shared.toolRebuilds]) {
      try { callback() } catch {}
    }
  }

  const agentsApi = () => safeGet(ctx, 'agents')
  const presetOf = (agent) => {
    try { return composedPresetOf(ctx, agent) } catch { return undefined }
  }
  shared.presetOf = presetOf
  shared.presetChoices = []
  const refreshPresetChoices = async () => {
    try {
      const list = await presetChoicesOf(ctx)
      if (Array.isArray(list)) shared.presetChoices = list.map(item => item?.id).filter(id => typeof id === 'string' && id.length > 0)
    } catch {}
    try { shared.rebuildTools?.() } catch {}
  }
  shared.isAdoptedOwner = (ownerId) => {
    try {
      const agent = agentsApi()?.get?.(ownerId)
      return agent ? (shared.guidance?.getApplied(agent)?.adopted ?? adoptionOf(agent).adopted) : false
    } catch { return false }
  }

  // Guidance and tool restriction engine.
  const guidance = createGuidanceEngine({ ctx, settingsState, presetOf })
  shared.guidance = guidance

  // The RPC reports the setting independently of any currently open Agent.
  shared.readGoalSetting = runtime.readGoalSetting
  new GoalStateService(ctx, shared)
  ctx.inject(['agents', 'tools', 'goals', 'systemPrompt'], child => {
    installGoal(child, { get: settingsState.peek }, shared)
  })

  // Settings state + save RPC.
  const settingsService = new SettingsStateService(ctx, {
    settingsState,
    runtime,
    toolStatus: guidance.toolStatus,
    toolSupply: guidance.toolSupply,
    toolSupplyVersion: guidance.toolSupplyVersion,
  })

  function refreshAll() {
    try { settingsState.refresh(); shared.askRegistry?.refreshConfig() } catch {}
    try { shared.rebuildTools?.() } catch {}
    try { guidance.refreshAll() } catch {}
    try { refreshPresetChoices() } catch {}
  }
  shared.refreshPresetChoices = refreshPresetChoices

  guidance.attach()
  try { refreshPresetChoices() } catch {}

  // Delivery ledger (needs the jobs service).
  ctx.inject(['jobs'], (child) => {
    let ledger
    try {
      ledger = createDeliveryLedger({ ctx: child, settingsState, shared })
      shared.delivery = ledger
      ledger.attach()
      const offPreset = child.on('agent-preset/selected', () => { try { refreshAll() } catch {} }, { global: true })
      child.effect(() => () => {
        try { offPreset?.() } catch {}
        try { ledger.dispose() } catch {}
        if (shared.delivery === ledger) shared.delivery = undefined
      })
    } catch (error) {
      logError('delivery ledger setup failed', error)
    }
  })

  ctx.inject(['timer', 'sessions'], child => {
    // Cordis property access requires an injected dependency. Keep storage
    // optional: a missing backend must not disable live question handling.
    const records = createAskRecords({
      get sessions() { return child.sessions },
      get sessionData() { return child.get('sessionData') },
      get sessionPersistence() { return child.get('sessionPersistence') },
      get logger() { return child.get('logger') },
    })
    const registry = new AskBatchRegistry({ timer: child.timer, records,
      readSnapshot: () => settingsState.get(), agentOf: id => agentsApi()?.get(id),
      userQuestions: () => safeGet(child, 'userQuestions'),
      emit: (name, payload) => { try { ctx.emit(name, payload) } catch {} },
    })
    const { executions, notices } = registry
    child.effect(() => async () => {
      if (shared.askRegistry === registry) {
        shared.askRegistry = undefined
        shared.askService = undefined
      }
      await registry.disposeAll()
    })
    child.inject(['storageDomain'], storage => {
      const detach = records.attach(storage.storageDomain)
      storage.effect(() => detach)
      for (const id of registry.sessions.keys()) registry.changed(id)
    })
    shared.askService = new AskTakeoverService(child, registry)
    shared.askRegistry = registry
    const observe = (event, fn) => child.on(event, (...args) => {
      try { fn(...args) } catch (error) { logError(`ask ${event}`, error) }
    }, { global: true })
    observe('session/event', (session, event) => {
      notices.event(session, event)
      executions.event(session, event)
    })
    observe('tools/result', (exec, result) => executions.result(exec, result))
    observe('agent/status', ({ agent, status }) => { if (status === 'idle') notices.idle(agent) })
    observe('agent/inbox/claimed', payload => notices.observe(payload, false))
    observe('agent/inbox/discarded', payload => notices.observe(payload, true))
    observe('agent/disposed', ({ agent }) => {
      executions.clear(agent.session)
      notices.dispose(agent)
      for (const batch of registry.batches.values()) if (batch.agent === agent) registry.cancel(batch)
    })
    child.on('llm/stream', (options, next) => {
      try { notices.stream(options) } catch (error) { logError('ask model input', error) }
      return next()
    }, { global: true })
    child.on('tools/execute', (exec, next) => executions.execute(exec, next), { global: true, prepend: true })
    child.on('user-questions/request', (request, next) => {
      let verdict
      try { verdict = shouldTakeover(request, { presetOf, agents: agentsApi() }, settingsState.get()) }
      catch (error) { logError('ask takeover check failed', error); return next() }
      return verdict.takeover ? registry.take(request, verdict.agent, next) : next()
    }, { prepend: true })
  })

  ctx.effect(() => () => {
    if (shared.readGoalSetting === runtime.readGoalSetting) shared.readGoalSetting = undefined
    try { guidance.dispose() } catch {}
    if (shared.guidance === guidance) shared.guidance = undefined
    if (shared.settingsState === settingsState) {
      shared.settingsState = undefined
      shared.rebuildTools?.()
    }
  }, '[async-tools] host cleanup')

  return { settingsState, guidance, settingsService }
}

export { applyHost as applyHostHalf }
