/** Tool descriptions and parameter schemas built from the approved 5.8 copy. */
import { clampedWait } from './config.js'
import { text } from './text.js'

function degradeNote(state) {
  if (!state.degradedDetail) return undefined
  return text(state.lang, '5.8.1', 0, 4, undefined, { detail: state.degradedDetail })
}

function firstWaitLines(state, withJobControls) {
  const lines = [text(state.lang, '5.8.1', 0, 0)]
  if (withJobControls) {
    if (state.hasJobList) lines.push(text(state.lang, '5.8.1', 0, 1))
    if (state.hasJobKill) lines.push(text(state.lang, '5.8.1', 0, 2))
  }
  const note = degradeNote(state)
  if (note) lines.push(note)
  return lines
}

function yieldDescription(state) {
  return text(state.lang, '5.8.1', 0, 3, undefined, {
    defaultYieldMs: state.settings.defaultYieldMs,
    minYieldMs: state.settings.minYieldMs,
    maxYieldMs: state.settings.maxYieldMs,
  })
}

function runText(state) {
  const lang = state.lang
  const lines = [text(lang, '5.8.2', 0, 0, undefined, { shell: state.shell })]
  const warn = state.silentFailureGuard && state.escalationModes.length > 0
    ? text(lang, '5.8.2', 0, 6)
    : undefined
  lines.push(...firstWaitLines(state, true))
  if (warn) lines.push(warn)
  const parameters = {
    command: { type: 'string', required: true, description: text(lang, '5.8.2', 0, 1) },
    description: { type: 'string', required: true, description: text(lang, '5.8.2', 0, 2) },
    workdir: { type: 'string', description: text(lang, '5.8.2', 0, 3) },
    yield_ms: { type: 'number', description: yieldDescription(state) },
  }
  if (state.escalationModes.length > 0) {
    parameters.sandbox_permissions = {
      type: 'string',
      enum: [...state.escalationModes],
      description: text(lang, '5.8.2', 0, 4),
    }
    parameters.justification = { type: 'string', description: text(lang, '5.8.2', 0, 5) }
  }
  return { description: lines.join(' '), parameters }
}

function waitText(state) {
  const lang = state.lang
  const lines = [text(lang, '5.8.3', 0, 0), text(lang, '5.8.3', 0, 1)]
  const note = degradeNote(state)
  if (note) lines.push(note)
  const parameters = {
    wait_ms: {
      type: 'number',
      required: true,
      // The example waits as long as a call with `defaultWaitMs` would: the
      // value is clamped to the wait bounds, which the settings page still
      // edits while `defaultWaitMs` itself is no longer shown.
      description: text(lang, '5.8.3', 0, 2, undefined, {
        defaultWaitMs: clampedWait(state.settings, state.settings.defaultWaitMs),
        minWaitMs: state.settings.minWaitMs,
        maxWaitMs: state.settings.maxWaitMs,
      }),
    },
    targets: {
      type: 'array',
      description: text(lang, '5.8.3', 0, 3),
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: {
            type: 'string',
            required: true,
            enum: ['job', 'agent'],
            description: text(lang, '5.8.3', 0, 4),
          },
          id: { type: 'string', required: true, description: text(lang, '5.8.3', 0, 5) },
        },
      },
    },
  }
  return { description: lines.join(' '), parameters }
}

function agentText(state) {
  const lang = state.lang
  const supportsModel = state.backendSupportsModel !== false
  const lines = [text(lang, '5.8.4', 0, 0, undefined, { backend: state.backendName })]
  if (state.hasAsyncWait) lines.push(text(lang, '5.8.4', 0, 1))
  if (supportsModel) {
    lines.push(text(lang, '5.8.4', 0, 2))
    if (state.hasModelDiscovery) lines.push(text(lang, '5.8.4', 0, 3))
  } else {
    lines.push(text(lang, '5.8.4', 0, 4))
  }
  const parameters = {
    description: { type: 'string', required: true, description: text(lang, '5.8.4', 0, 5) },
    prompt: {
      type: 'string',
      required: true,
      description: text(lang, '5.8.4', 0, state.inheritsParentContext ? 7 : 6),
    },
    name: { type: 'string', description: text(lang, '5.8.4', 0, 8) },
  }
  if (supportsModel) {
    parameters.provider = { type: 'string', description: text(lang, '5.8.4', 0, 9) }
    parameters.model = { type: 'string', description: text(lang, '5.8.4', 0, 10) }
    parameters.reasoning_effort = { type: 'string', description: text(lang, '5.8.4', 0, 11) }
  }
  if (Array.isArray(state.presetChoices) && state.presetChoices.length > 0) {
    parameters.agent_preset = {
      type: 'string',
      enum: [...state.presetChoices],
      description: text(lang, '5.8.4', 0, 12, undefined, { choices: state.presetChoices.join(', ') }),
    }
  }
  const note = degradeNote(state)
  if (note) lines.push(note)
  return { description: lines.join(' '), parameters }
}

const listModelParams = ['provider', 'model', 'query', 'target_tool', 'page', 'page_size', 'version']

function listModelsText(state) {
  const lang = state.lang
  const lines = [text(lang, '5.8.5', 0, 0)]
  const note = degradeNote(state)
  if (note) lines.push(note)
  const parameters = {}
  for (let i = 0; i < listModelParams.length; i++) {
    const name = listModelParams[i]
    const type = name === 'page' || name === 'page_size' ? 'number' : 'string'
    parameters[name] = { type, description: text(lang, '5.8.5', 0, i + 1) }
  }
  return { description: lines.join(' '), parameters }
}

function workflowText(state) {
  const lang = state.lang
  const lines = [text(lang, '5.8.6', 0, 0)]
  lines.push(text(lang, '5.8.6', 0, state.hasAsyncAgent ? 1 : 2))
  for (let i = 3; i <= 6; i++) lines.push(text(lang, '5.8.6', 0, i))
  lines.push(...firstWaitLines(state, true))
  const parameters = {
    script: { type: 'string', required: true, description: text(lang, '5.8.6', 0, 7) },
    meta: {
      type: 'object',
      additionalProperties: true,
      required: true,
      description: text(lang, '5.8.6', 0, 8),
      properties: {
        name: { type: 'string', required: true, description: text(lang, '5.8.6', 0, 9) },
        description: { type: 'string', required: true, description: text(lang, '5.8.6', 0, 10) },
        whenToUse: { type: 'string', description: text(lang, '5.8.6', 0, 11) },
        phases: {
          type: 'array',
          description: text(lang, '5.8.6', 0, 12),
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string', required: true, description: text(lang, '5.8.6', 0, 13) },
              detail: { type: 'string', description: text(lang, '5.8.6', 0, 14) },
              provider: { type: 'string', description: text(lang, '5.8.6', 0, 15) },
              model: { type: 'string', description: text(lang, '5.8.6', 0, 16) },
            },
          },
        },
      },
    },
    args: { type: 'object', additionalProperties: true, description: text(lang, '5.8.6', 0, 17) },
    yield_ms: { type: 'number', description: yieldDescription(state) },
  }
  return { description: lines.join(' '), parameters }
}

function goalText(state) {
  const lang = state.lang
  const lines = [text(lang, '5.8.7', 0, state.goalDisabled ? 2 : 0)]
  const parameters = {
    expected: {
      type: 'object',
      additionalProperties: false,
      required: true,
      description: text(lang, '5.8.7', 0, 1),
      properties: {
        id: { type: 'string', required: true, description: text(lang, '5.8.7', 0, 1) },
        revision: { type: 'number', required: true, description: text(lang, '5.8.7', 0, 1) },
      },
    },
  }
  if (state.goalDisabled) return { description: lines.join(' '), parameters }
  const note = degradeNote(state)
  if (note) lines.push(note)
  return { description: lines.join(' '), parameters }
}

/** Build the description state from a read-only config view. */
export function stateFrom(configView) {
  const v = configView ?? {}
  return {
    lang: v.agentLang ?? v.lang ?? 'en',
    settings: v.settings,
    degradedDetail: v.degradedDetail ?? null,
    shell: v.shell ?? 'PowerShell',
    hasJobList: v.hasJobList === true,
    hasJobKill: v.hasJobKill === true,
    escalationModes: Array.isArray(v.escalationModes) ? v.escalationModes : [],
    backendName: v.backendName ?? 'subagent',
    backendSupportsModel: v.backendSupportsModel,
    hasAsyncWait: v.hasAsyncWait === true,
    hasModelDiscovery: v.hasModelDiscovery === true,
    presetChoices: Array.isArray(v.presetChoices) ? v.presetChoices : [],
    inheritsParentContext: v.inheritsParentContext === true,
    silentFailureGuard: v.silentFailureGuard === true,
    hasAsyncAgent: v.hasAsyncAgent === true,
    goalDisabled: v.goalDisabled === true,
  }
}

export function buildToolText(name, state) {
  switch (name) {
    case 'async_run': return runText(state)
    case 'async_wait': return waitText(state)
    case 'async_agent': return agentText(state)
    case 'async_list_subagent_models': return listModelsText(state)
    case 'async_workflow': return workflowText(state)
    case 'async_goal': return goalText(state)
    default: throw new Error(`unknown async tool: ${name}`)
  }
}
