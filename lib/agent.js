import { knownBinding, observePrograms } from './config-view.js'
import { toolView } from './preset-binding.js'
import { outsideWorkflow } from './workflow-identity.js'
/** async_agent tool: start a managed subagent with live model-selection policy. */
import { parameterSchemaSpecToJsonSchema, defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'
import { resolveChildAgentOptions } from '@deepseek-ai/dsh-subagent'
import { LOG_PREFIX } from './config.js'
import { buildToolText, stateFrom } from './descriptions.js'
import {
  namedText, invalidParam, missingParam, contextUnavailableLine, subagentStartedLine, modelSelectedLine,
} from './text.js'

const AGENT_OPTION_KEYS = ['provider', 'model', 'reasoningEffort', 'maxTokens']

function langOf(settings) { return settings.agentLang === 'zh' ? 'zh' : 'en' }
function c(lang, key, vars) {
  const zh = {
    unsupported: '不支持的参数：{key}；支持的参数：{keys}',
    presetDisabled: '这个工具没有配置可选子代理预设。',
    presetNotAllowed: 'agent_preset 必须是以下允许的预设之一：{choices}。',
    noModelInfo: '无法读取所选模型的信息：{provider}/{model}。',
    effortUnsupported: '模型 {provider}/{model} 不支持推理强度 {effort}。子代理没有启动。支持的推理强度：{efforts}。请改用其中之一，或去掉 reasoning_effort 使用该模型的默认值。',
    effortNone: '模型 {provider}/{model} 没有可选的推理强度。子代理没有启动。请去掉 reasoning_effort 再调用。',
    effortUnsupportedUnknown: '模型 {provider}/{model} 不支持推理强度 {effort}。子代理没有启动。请去掉 reasoning_effort 使用该模型的默认值。',
    effortUnsupportedUnknownDiscovery: '模型 {provider}/{model} 不支持推理强度 {effort}。子代理没有启动。请去掉 reasoning_effort 使用该模型的默认值。可用 async_list_subagent_models({"provider":"{provider}","model":"{model}"}) 查看该模型的推理强度。',
    waitHint: '用 `async_wait` 等待这个子代理（在 targets 中指定 kind 为 agent、id 为 {id}），或继续其他独立步骤；它的消息和状态变化会在本会话中到达。',
  }
  const en = {
    unsupported: 'Unsupported parameter: {key}; supported parameters: {keys}',
    presetDisabled: 'Agent preset selection is disabled for this tool.',
    presetNotAllowed: 'agent_preset must be one of: {choices}.',
    noModelInfo: 'Couldn’t read the selected model’s information: {provider}/{model}.',
    effortUnsupported: 'Model {provider}/{model} doesn’t support reasoning effort {effort}. The subagent didn’t start. Supported efforts: {efforts}. Use one of them, or omit reasoning_effort to use the model’s default.',
    effortNone: 'Model {provider}/{model} has no reasoning efforts to choose from. The subagent didn’t start. Omit reasoning_effort and call again.',
    effortUnsupportedUnknown: 'Model {provider}/{model} doesn’t support reasoning effort {effort}. The subagent didn’t start. Omit reasoning_effort to use the model’s default.',
    effortUnsupportedUnknownDiscovery: 'Model {provider}/{model} doesn’t support reasoning effort {effort}. The subagent didn’t start. Omit reasoning_effort to use the model’s default. Use async_list_subagent_models({"provider":"{provider}","model":"{model}"}) to list this model’s efforts.',
    waitHint: 'Use `async_wait` to wait for this subagent (specify kind agent and id {id} in targets), or keep working on independent steps; its messages and status changes arrive in this session.',
  }
  const mapped = {
    routePair: ['agent.routePair'], disabled: ['model.selectionDisabled', 0], empty: ['model.noneAvailable', 1],
    notAllowed: ['model.routeNotAllowed', 2], invalid: ['selection.invalid', 0], unreadable: ['selection.unconfirmed', 1],
    noBackend: ['backend.unavailable', 0], unsupportedBackend: ['backend.unsupported', 1],
    noBackendCheck: ['backend.unconfirmed', 2], presetUnsupported: ['agent.presetUnsupported'],
  }[key]
  const hint = vars?.discovery ? ' async_list_subagent_models({"target_tool":"async_agent"})' : ''
  if (mapped) return namedText(lang, mapped[0], mapped[1], {
    供应商ID: vars?.provider, 模型ID: vars?.model,
  }) + (key === 'notAllowed' ? hint : '')
  if (key === 'effortRoute') return namedText(lang, 'agent.effortRoute')
  return (lang === 'zh' ? zh : en)[key].replace(/\{([^{}]+)\}/g, (whole, name) => (name in (vars ?? {}) ? String(vars[name]) : whole))
    + (key === 'noModelInfo' ? hint : '')
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate the async_agent tool-row config (`agentOptions`, `agentPreset`,
 * `allowedAgentPresets`). Invalid configuration rejects the row before any
 * tool is registered; valid values are detached from the loader object.
 */
export function validateAgentToolConfig(rowConfig) {
  const row = isPlainObject(rowConfig) ? rowConfig : {}
  const errors = []
  let agentOptions
  if (row.agentOptions !== undefined) {
    if (!isPlainObject(row.agentOptions)) {
      errors.push('agentOptions must be an object')
    } else {
      const options = {}
      for (const key of Object.keys(row.agentOptions)) {
        if (!AGENT_OPTION_KEYS.includes(key)) {
          errors.push(`agentOptions.${key} is not supported; supported keys: ${AGENT_OPTION_KEYS.join(', ')}`)
        }
      }
      for (const key of ['provider', 'model', 'reasoningEffort']) {
        const value = row.agentOptions[key]
        if (value === undefined) continue
        if (typeof value !== 'string' || value.trim().length === 0) {
          errors.push(`agentOptions.${key} must be a non-empty string`)
        } else {
          options[key] = value
        }
      }
      if (row.agentOptions.maxTokens !== undefined) {
        const value = row.agentOptions.maxTokens
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER) {
          errors.push('agentOptions.maxTokens must be a positive integer')
        } else {
          options.maxTokens = value
        }
      }
      if (Object.keys(options).length > 0) agentOptions = options
    }
  }
  let agentPreset
  if (row.agentPreset !== undefined) {
    if (typeof row.agentPreset !== 'string' || row.agentPreset.trim().length === 0) {
      errors.push('agentPreset must be a non-empty string')
    } else {
      agentPreset = row.agentPreset
    }
  }
  let allowedAgentPresets
  if (row.allowedAgentPresets !== undefined) {
    const list = row.allowedAgentPresets
    if (!Array.isArray(list) || list.length === 0) {
      errors.push('allowedAgentPresets must be a non-empty array of preset ids')
    } else {
      const seen = new Set()
      const allowed = []
      for (const item of list) {
        if (typeof item !== 'string' || item.trim().length === 0) {
          errors.push('allowedAgentPresets entries must be non-empty strings')
          continue
        }
        if (seen.has(item)) {
          errors.push(`allowedAgentPresets repeats preset id "${item}"`)
          continue
        }
        seen.add(item)
        allowed.push(item)
      }
      allowedAgentPresets = allowed
      if (agentPreset !== undefined && !allowed.includes(agentPreset)) {
        errors.push('agentPreset must be included in allowedAgentPresets')
      }
    }
  }
  if (errors.length > 0) {
    const error = new Error(`${LOG_PREFIX} invalid async_agent row config: ${errors.join('; ')}`)
    error.code = 'ASYNC_AGENT_CONFIG_INVALID'
    throw error
  }
  return { agentOptions, agentPreset, allowedAgentPresets }
}

function readAllowedRoutes(ctx, lang) {
  let service
  try { service = ctx.get('subagentModelSelection') } catch { throw new Error(c(lang, 'unreadable')) }
  if (!service || typeof service.allowedRoutes !== 'function') {
    throw new Error(c(lang, 'unreadable'))
  }
  let routes
  try {
    routes = service.allowedRoutes()
  } catch (error) {
    if (error?.code === 'INVALID_MODEL_SELECTION_SETTINGS') {
      if (error.message === 'enabled subagent model selection requires at least one allowed model') throw new Error(c(lang, 'empty'))
      throw new Error(c(lang, 'invalid'))
    }
    throw new Error(c(lang, 'unreadable'))
  }
  if (routes === undefined) throw new Error(c(lang, 'disabled'))
  if (!Array.isArray(routes)) throw new Error(c(lang, 'invalid'))
  if (routes.length === 0) throw new Error(c(lang, 'empty'))
  const keys = new Set()
  for (const route of routes) {
    const key = JSON.stringify([route?.provider, route?.model])
    if (![route?.provider, route?.model].every(id => typeof id === 'string' && id.length > 0) || keys.has(key)) throw new Error(c(lang, 'invalid'))
    keys.add(key)
  }
  return { routes, owner: service[Symbol.for('cordis.original')] ?? service }
}

function routeAllowed(routes, provider, model) {
  return routes.some(r => r && r.provider === provider && r.model === model)
}

function capabilitiesOf(provider) {
  return provider?.capabilities ?? provider?.descriptor?.capabilities ?? {}
}

function providerIdOf(settings) {
  return (typeof settings.subagentProvider === 'string' && settings.subagentProvider.trim().length > 0)
    ? settings.subagentProvider.trim()
    : 'spawn'
}

function providerOf(ctx, settings) {
  try {
    const subagents = ctx.get('subagents')
    const id = providerIdOf(settings)
    return subagents?.getProvider?.(id)
  } catch {
    return undefined
  }
}

function presetSelectable(provider) {
  const capabilities = capabilitiesOf(provider)
  return provider !== undefined && capabilities.agentPreset === true && provider.inheritsParentContext !== true
}

function available(ctx, exec, name, programBindings) {
  try {
    const tools = ctx.get('tools')
    if (exec.parent) {
      const current = toolView(tools, exec.agent)
      if (!current.ptc) return false
      const pinned = programBindings(exec, current)
      return current.entries.some(def => def.name === name && pinned?.includes(def) && knownBinding(ctx, def))
    }
    const def = tools?.get(name, exec.agent)
    return def !== undefined && (!exec.toolStep || exec.toolStep.declares(def) === true)
  } catch { return false }
}

// The manager awaits its own validation and may publish a local child before
// accepting the prompt. Latch revocation until startActivation settles, even
// if the route is restored while the manager is still waiting.
function watchSelection(ctx, lang, route, discovery, parent, providerId, provider, signal) {
  const childId = randomUUID()
  const controller = new AbortController()
  const off = []
  let owner
  const check = () => {
    controller.signal.throwIfAborted()
    const current = readAllowedRoutes(ctx, lang)
    if (!routeAllowed(current.routes, route.provider, route.model)) {
      throw Object.assign(new Error(c(lang, 'notAllowed', { ...route, discovery })), { code: 'MODEL_ROUTE_NOT_ALLOWED' })
    }
    owner ??= current.owner
    if (owner !== current.owner) throw new Error(c(lang, 'unreadable'))
    if (ctx.get('subagents')?.getProvider(providerId) !== provider) throw new Error(c(lang, 'noBackendCheck'))
  }
  const refresh = () => {
    try { check() } catch (error) { controller.abort(error) }
  }
  const listen = (name, fn) => off.push(ctx.on?.(name, fn, { global: true }))
  let settled = false
  const close = () => {
    settled = true
    for (const dispose of off.splice(0)) dispose?.()
  }
  try {
    off.push(ctx.effect?.(() => () => {
      if (!settled) controller.abort(new Error(c(lang, 'unreadable')))
    }, 'async_agent.selection'))
    listen('loader/volatile-update', refresh)
    listen('internal/service', name => {
      if (name === 'subagentModelSelection' || name === 'subagents') refresh()
    })
    listen('subagent/provider-removed', name => { if (name === providerId) refresh() })
    listen('subagent/start', info => {
      if (info.id === childId && info.parentSessionId === parent.id && info.local) refresh()
    })
    check()
    return { childId, check, close, signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      get failure() { return controller.signal.reason } }
  } catch (error) {
    close()
    throw error
  }
}

function defaultRoute(ctx, lang) {
  try {
    const route = ctx.get('subagentModelSelection')?.defaultRoute?.()
    if (route === undefined) return undefined
    if (![route?.provider, route?.model].every(id => typeof id === 'string' && id.length > 0)) throw new Error()
    return { provider: route.provider, model: route.model }
  } catch {
    throw new Error(c(lang, 'unreadable'))
  }
}

async function resolveEffort(llm, lang, route, signal, discovery) {
  const effortError = (text) => Object.assign(new Error(text), { code: 'UNSUPPORTED_REASONING_EFFORT' })
  // The effort is unsupported: say so and list the model's own efforts when they
  // can be read. A failed re-read must not pass as an unknown model.
  const unsupported = async () => {
    const vars = { ...route, effort: route.reasoningEffort, discovery }
    let efforts
    try {
      const info = await llm.resolveModelInfo(route.provider, route.model, signal)
      if (!info || typeof info !== 'object') throw new Error('model info unavailable')
      const list = Array.isArray(info.reasoning?.efforts) ? info.reasoning.efforts.filter(e => typeof e?.id === 'string' && e.id.length > 0) : []
      efforts = list.length > 0 ? list.map(e => e.id) : null
    } catch {
      return effortError(discovery ? c(lang, 'effortUnsupportedUnknownDiscovery', vars) : c(lang, 'effortUnsupportedUnknown', vars))
    }
    if (efforts === null) return effortError(c(lang, 'effortNone', vars))
    return effortError(c(lang, 'effortUnsupported', { ...vars, efforts: efforts.join(lang === 'zh' ? '、' : ', ') }))
  }
  try {
    if (llm?.resolveCallConfig) {
      const resolved = await llm.resolveCallConfig(route, signal)
      return resolved?.reasoningEffort ?? route.reasoningEffort
    }
    const info = await llm.resolveModelInfo(route.provider, route.model, signal)
    if (!info || (route.reasoningEffort !== undefined && !info.reasoning?.efforts?.some(e => e.id === route.reasoningEffort))) {
      throw Object.assign(new Error(), { code: 'UNSUPPORTED_REASONING_EFFORT' })
    }
    return route.reasoningEffort ?? info.reasoning?.defaultEffort
  } catch (error) {
    if (error?.code === 'UNSUPPORTED_REASONING_EFFORT') throw await unsupported()
    throw new Error(c(lang, 'noModelInfo', { ...route, discovery }) + (error?.code ? ' ' + error.code : ''))
  }
}

export function createAgentTool(ctx, configView, explicitRowConfig) {
  const rowConfig = explicitRowConfig ?? {
    ...(configView?.agentOptionsDefault !== undefined ? { agentOptions: configView.agentOptionsDefault } : {}),
    ...(configView?.agentPresetDefault !== undefined ? { agentPreset: configView.agentPresetDefault } : {}),
    ...(configView?.agentPresetAllowed !== undefined ? { allowedAgentPresets: configView.agentPresetAllowed } : {}),
  }
  const config = validateAgentToolConfig(rowConfig)
  const programBindings = observePrograms(ctx)
  const allowedFromView = config.allowedAgentPresets === undefined
    && !(isPlainObject(explicitRowConfig) && 'allowedAgentPresets' in explicitRowConfig)
    && configView?.agentPresetAllowed === undefined
    && Array.isArray(configView?.presetChoices) && configView.presetChoices.length > 0
    ? [...configView.presetChoices]
    : undefined
  const allowedPresets = config.allowedAgentPresets ?? allowedFromView
  const defaultPreset = config.agentPreset ?? (configView?.agentPresetDefault ?? undefined)
  const buildState = () => {
    const state = stateFrom(configView)
    const provider = providerOf(ctx, configView.settings ?? {})
    const enabled = Array.isArray(allowedPresets) && allowedPresets.length > 0 && presetSelectable(provider)
      && (() => { try { return ctx.get?.('agentPresets') !== undefined } catch { return false } })()
    return { ...state, backendSupportsModel: provider?.continuable === true && capabilitiesOf(provider).agentOptions === true, presetChoices: enabled ? [...allowedPresets] : [] }
  }
  const build = () => buildToolText('async_agent', buildState())
  const built = build()
  const tool = defineTool({
    name: 'async_agent',
    description: built.description,
    parameters: built.parameters,
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          text: { type: 'string', required: true },
          started: { type: 'boolean' },
          agent_id: { type: 'string' },
          address: { type: 'string' },
          route: { type: 'object', additionalProperties: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value?.text ?? '' }],
    },
    async execute(args, exec) {
      const settings = configView.settings
      const lang = langOf(settings)
      const input = { ...args }
      for (const field of ['provider', 'model', 'reasoning_effort']) {
        if (input[field] === '') delete input[field]
      }
      const parent = exec.agent
      if (parent === undefined || parent === null) {
        throw new ToolContextUnavailableError(contextUnavailableLine(lang))
      }
      const subagents = ctx.get('subagents')
      if (!subagents) throw new ToolContextUnavailableError(contextUnavailableLine(lang))
      const providerId = providerIdOf(settings)
      let provider
      try {
        provider = subagents.getProvider?.(providerId)
      } catch {
        throw new Error(c(lang, 'noBackendCheck'))
      }
      if (!provider) throw new Error(c(lang, 'noBackend'))
      const capabilities = capabilitiesOf(provider)
      const presetConfigured = defaultPreset !== undefined || Array.isArray(allowedPresets)
      const selectionEnabled = Array.isArray(allowedPresets) && allowedPresets.length > 0 && presetSelectable(provider)
        && (() => { try { return ctx.get?.('agentPresets') !== undefined } catch { return false } })()
      if (provider.continuable !== true) throw new Error(c(lang, 'unsupportedBackend'))
      const modelSupported = capabilities.agentOptions === true
      const supportedKeys = ['description', 'prompt', 'name',
        ...(modelSupported ? ['provider', 'model', 'reasoning_effort'] : []),
        ...(selectionEnabled ? ['agent_preset'] : []),
      ]
      if (Object.hasOwn(input, 'cwd')) throw new ToolArgsError([namedText(lang, 'agent.unsupportedCwd'), c(lang, 'unsupported', { key: 'cwd', keys: supportedKeys.join(', ') })])
      for (const key of Object.keys(input)) {
        if (!['description', 'prompt', 'name', 'provider', 'model', 'reasoning_effort', 'agent_preset'].includes(key)) {
          throw new ToolArgsError([c(lang, 'unsupported', { key, keys: supportedKeys.join(', ') })])
        }
      }
      if (typeof input.description !== 'string' || input.description.trim().length === 0) {
        throw new ToolArgsError([input.description === undefined ? missingParam(lang, 'description') : invalidParam(lang, 'description')])
      }
      if (typeof input.prompt !== 'string' || input.prompt.trim().length === 0) {
        throw new ToolArgsError([input.prompt === undefined ? missingParam(lang, 'prompt') : invalidParam(lang, 'prompt')])
      }
      for (const field of ['name', 'provider', 'model', 'reasoning_effort', 'agent_preset']) {
        if (input[field] !== undefined && (typeof input[field] !== 'string' || input[field].length === 0)) {
          throw new ToolArgsError([invalidParam(lang, field)])
        }
      }
      if (presetConfigured && (!presetSelectable(provider) || ctx.get?.('agentPresets') === undefined)) {
        throw new Error(c(lang, 'presetUnsupported'))
      }
      let selectedPreset
      if (input.agent_preset !== undefined) {
        if (!Array.isArray(allowedPresets) || allowedPresets.length === 0) {
          throw new Error(c(lang, 'presetDisabled'))
        }
        if (!selectionEnabled) throw new Error(c(lang, 'presetUnsupported'))
        if (!allowedPresets.includes(input.agent_preset)) {
          throw new Error(c(lang, 'presetNotAllowed', { choices: allowedPresets.join(', ') }))
        }
        selectedPreset = input.agent_preset
      } else if (defaultPreset !== undefined) {
        selectedPreset = defaultPreset
      }

      const hasProvider = typeof input.provider === 'string'
      const hasModel = typeof input.model === 'string'
      const hasEffort = typeof input.reasoning_effort === 'string'
      if (hasEffort && !(hasProvider && hasModel)) throw new ToolArgsError([c(lang, 'effortRoute')])
      if (hasProvider !== hasModel) throw new ToolArgsError([c(lang, 'routePair')])

      const discovery = available(ctx, exec, 'async_list_subagent_models', programBindings)
      const row = config.agentOptions
      const backend = provider.agentRouteDefaults
      const useDefault = !hasProvider && backend === undefined && row?.provider === undefined && row?.model === undefined
      const settingsRoute = useDefault ? defaultRoute(ctx, lang) : undefined
      // An own undefined clears inherited effort even on the same route.
      const agentOptions = hasProvider ? { ...row, provider: input.provider, model: input.model, reasoningEffort: input.reasoning_effort }
        : settingsRoute ? { ...row, ...settingsRoute, reasoningEffort: undefined }
        : backend ? { ...backend, ...row } : row && { ...row }
      if (agentOptions && !modelSupported) throw new Error(c(lang, 'unsupportedBackend'))
      const guard = hasProvider ? watchSelection(ctx, lang, input, discovery, parent, providerId, provider, exec.signal) : undefined
      try {
        return await launch()
      } catch (error) {
        throw guard?.failure ?? error
      } finally {
        guard?.close()
      }

      async function launch() {
        const { provider: llmProvider, model, reasoningEffort } = resolveChildAgentOptions(parent, agentOptions, 0)
        const routeInfo = { provider: llmProvider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
        if (!llmProvider || !model) throw new ToolContextUnavailableError(contextUnavailableLine(lang))
        const preflight = agentOptions?.provider !== undefined || agentOptions?.model !== undefined || agentOptions?.reasoningEffort !== undefined
        if (preflight) {
          const effort = await resolveEffort(ctx.get('llm'), lang, routeInfo, guard?.signal ?? exec.signal, discovery)
          if (effort !== undefined) routeInfo.reasoningEffort = effort
          guard?.check()
          if (useDefault) {
            const latest = defaultRoute(ctx, lang)
            if (latest?.provider !== settingsRoute?.provider || latest?.model !== settingsRoute?.model) throw new Error(c(lang, 'unreadable'))
          }
          const current = resolveChildAgentOptions(parent, agentOptions, 0)
          if (current.provider !== llmProvider || current.model !== model || current.reasoningEffort !== reasoningEffort) throw new Error(c(lang, 'unreadable'))
        }

        if (exec.signal?.aborted) {
          const error = new Error(lang === 'zh' ? '未启动：调用已取消。' : 'Nothing started because the call was cancelled.')
          error.code = 'TOOL_ABORTED'
          throw error
        }
        const latestProvider = (() => { try { return subagents.getProvider?.(providerId) } catch { return undefined } })()
        if (!latestProvider) throw new Error(c(lang, 'noBackend'))

        if (latestProvider !== provider || providerIdOf(configView.settings) !== providerId) throw new Error(c(lang, 'noBackendCheck'))
        const maxDepth = subagents.resolveMaxDepth?.(undefined)
        const request = {
          ...(maxDepth === undefined ? {} : { maxDepth }),
          provider: providerId,
          label: input.description,
          prompt: [{ type: 'text', text: input.prompt }],
          parent,
          signal: guard?.signal ?? exec.signal,
          ...(guard ? { childId: guard.childId } : {}),
          delivery: 'parent',
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(selectedPreset !== undefined ? { agentPreset: selectedPreset } : {}),
          ...(agentOptions !== undefined ? { agentOptions } : {}),
        }
        let started
        try {
          guard?.check()
          started = await outsideWorkflow(() => subagents.startActivation(request))
        } catch (error) {
          if (error?.code === 'UNAUTHORIZED') throw new ToolContextUnavailableError(contextUnavailableLine(lang))
          if (error?.code === 'INVALID_AGENT_NAME') throw new Error(namedText(lang, 'agent.invalidName') + ' ' + JSON.stringify(input.name))
          if (error?.code === 'DUPLICATE_AGENT_NAME') throw new Error(namedText(lang, 'agent.duplicateName', undefined, { 名称: input.name }))
          if (error?.code === 'DEPTH_EXCEEDED') throw new Error(namedText(lang, 'agent.depthLimit', maxDepth === undefined ? 1 : 0, { 上限: maxDepth }))
          if (error?.code === 'UNSUPPORTED_CAPABILITY') throw new Error(c(lang, 'unsupportedBackend'))
          if (error?.code === 'MODEL_ROUTE_NOT_ALLOWED') throw new Error(c(lang, 'notAllowed', { ...routeInfo, discovery }))
          if (error?.code === 'INVALID_MODEL_SELECTION_SETTINGS') throw new Error(c(lang, 'invalid'))
          if (error?.code === 'PRESET_NOT_ALLOWED') throw new Error(c(lang, 'presetNotAllowed', { choices: (allowedPresets ?? []).join(', ') }))
          if (error?.code === 'PRESET_SELECTION_DISABLED') throw new Error(c(lang, 'presetDisabled'))
          if (error?.code === 'PRESET_UNAVAILABLE' || error?.code === 'PRESET_NOT_FOUND') throw new Error(c(lang, 'presetUnsupported'))
          if (error?.code === 'NO_PROVIDER') throw new Error(c(lang, 'noBackend'))
          throw new Error(String(error?.message ?? error))
        }
        if (started?.result && typeof started.result.catch === 'function') {
          started.result.catch((error) => {
            try {
              const line = `${LOG_PREFIX} subagent ${started.childId} result rejected: ${String(error?.message ?? error)}`
              process.stderr.write(line.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
                char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n')
            } catch {}
          })
        }
        const agentId = started?.childId
        const address = started?.name ?? agentId
        const lines = [subagentStartedLine(lang, agentId, address && address !== agentId ? address : undefined)]
        if (address === agentId) lines.push(namedText(lang, 'agent.sessionAddress'))
        const source = key => hasProvider ? 0 : row?.[key] !== undefined ? 1 : backend?.[key] !== undefined ? 2 : settingsRoute ? 3 : 4
        const label = key => namedText(lang, 'agent.routeSource', source(key))
        if (source('provider') === source('model')) {
          lines.push(modelSelectedLine(lang, llmProvider, model) + ' (' + label('provider') + ')')
        } else {
          lines.push(namedText(lang, 'agent.providerModelUnknown', 0, { 供应商ID: llmProvider }) + ' (' + label('provider') + ')',
            namedText(lang, 'agent.providerModelUnknown', 1, { 模型ID: model }) + ' (' + label('model') + ')')
        }
        if (routeInfo.reasoningEffort !== undefined) {
          lines.push(namedText(lang, 'agent.effortSelected', 0, { 强度: routeInfo.reasoningEffort }))
          if (reasoningEffort === undefined) lines.push(namedText(lang, 'agent.effortModelDefault', 1))
        }
        if (available(ctx, exec, 'async_wait', programBindings)) lines.push(c(lang, 'waitHint', { id: agentId }))
        return {
          text: lines.join('\n'),
          started: true,
          agent_id: agentId,
          address: address ?? agentId,
          route: routeInfo,
        }
      }
    },
  })
  tool.rebuildText = (state) => {
    const next = buildToolText('async_agent', state ?? buildState())
    tool.description = next.description
    tool.parameters = parameterSchemaSpecToJsonSchema(next.parameters)
  }
  tool.rebuildState = () => buildState()
  return tool
}
