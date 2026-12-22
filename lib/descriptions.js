/** Tool descriptions and parameter schemas built from the approved 5.8 copy. */
import { clampedWait } from './config.js'
import { namedText } from './text.js'

function degradeNote(state) {
  if (!state.degradedDetail) return undefined
  return namedText(state.lang, 'wait.degraded', undefined, { detail: state.degradedDetail })
}

function firstWaitLines(state, withJobControls) {
  const lines = [namedText(state.lang, 'wait.first')]
  if (withJobControls) {
    if (state.hasJobList) lines.push(namedText(state.lang, 'wait.jobList'))
    if (state.hasJobKill) lines.push(namedText(state.lang, 'wait.jobKill'))
  }
  const note = degradeNote(state)
  if (note) lines.push(note)
  return lines
}

function yieldDescription(state) {
  return namedText(state.lang, 'wait.yieldMs', undefined, {
    defaultYieldMs: state.settings.defaultYieldMs,
    minYieldMs: state.settings.minYieldMs,
    maxYieldMs: state.settings.maxYieldMs,
  })
}

function runText(state) {
  const lang = state.lang
  const lines = [namedText(lang, 'run.description', undefined, { shell: state.shell })]
  const warn = state.silentFailureGuard && state.escalationModes.length > 0
    ? namedText(lang, 'run.warning')
    : undefined
  lines.push(...firstWaitLines(state, true))
  if (warn) lines.push(warn)
  const parameters = {
    command: { type: 'string', required: true, description: namedText(lang, 'run.command') },
    description: { type: 'string', required: true, description: namedText(lang, 'run.descriptionParam') },
    workdir: { type: 'string', description: namedText(lang, 'run.workdir') },
    yield_ms: { type: 'number', description: yieldDescription(state) },
  }
  if (state.escalationModes.length > 0) {
    parameters.sandbox_permissions = {
      type: 'string',
      enum: [...state.escalationModes],
      description: namedText(lang, 'run.sandboxPermissions'),
    }
    parameters.justification = { type: 'string', description: namedText(lang, 'run.justification') }
  }
  return { description: lines.join(' '), parameters }
}

function waitText(state) {
  const lang = state.lang
  const lines = [namedText(lang, 'waitTool.description'), namedText(lang, 'waitTool.recovery')]
  const note = degradeNote(state)
  if (note) lines.push(note)
  const parameters = {
    wait_ms: {
      type: 'number',
      required: true,
      // The example waits as long as a call with `defaultWaitMs` would: the
      // value is clamped to the wait bounds, which the settings page still
      // edits while `defaultWaitMs` itself is no longer shown.
      description: namedText(lang, 'waitTool.waitMs', undefined, {
        defaultWaitMs: clampedWait(state.settings, state.settings.defaultWaitMs),
        minWaitMs: state.settings.minWaitMs,
        maxWaitMs: state.settings.maxWaitMs,
      }),
    },
    targets: {
      type: 'array',
      description: namedText(lang, 'waitTool.targets'),
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: {
            type: 'string',
            required: true,
            enum: ['job', 'agent'],
            description: namedText(lang, 'waitTool.kind'),
          },
          id: { type: 'string', required: true, description: namedText(lang, 'waitTool.id') },
        },
      },
    },
  }
  return { description: lines.join(' '), parameters }
}

function agentText(state) {
  const lang = state.lang
  const supportsModel = state.backendSupportsModel !== false
  const lines = [namedText(lang, 'agentTool.description', undefined, { backend: state.backendName })]
  if (state.hasAsyncWait) lines.push(namedText(lang, 'agentTool.wait'))
  if (supportsModel) {
    lines.push(namedText(lang, 'agentTool.model'))
    if (state.hasModelDiscovery) lines.push(namedText(lang, 'agentTool.discovery'))
  } else {
    lines.push(namedText(lang, 'agentTool.noModel'))
  }
  const parameters = {
    description: { type: 'string', required: true, description: namedText(lang, 'agentTool.descriptionParam') },
    prompt: {
      type: 'string',
      required: true,
      description: namedText(lang, state.inheritsParentContext ? 'agentTool.promptInherit' : 'agentTool.promptNew'),
    },
    name: { type: 'string', description: namedText(lang, 'agentTool.name') },
  }
  if (supportsModel) {
    parameters.provider = { type: 'string', description: namedText(lang, 'agentTool.provider') }
    parameters.model = { type: 'string', description: namedText(lang, 'agentTool.modelParam') }
    parameters.reasoning_effort = { type: 'string', description: namedText(lang, 'agentTool.effort') }
  }
  if (Array.isArray(state.presetChoices) && state.presetChoices.length > 0) {
    parameters.agent_preset = {
      type: 'string',
      enum: [...state.presetChoices],
      description: namedText(lang, 'agentTool.preset', undefined, { choices: state.presetChoices.join(', ') }),
    }
  }
  const note = degradeNote(state)
  if (note) lines.push(note)
  return { description: lines.join(' '), parameters }
}

const listModelParamKeys = {
  provider: 'listModels.provider',
  model: 'listModels.model',
  query: 'listModels.query',
  target_tool: 'listModels.targetTool',
  page: 'listModels.page',
  page_size: 'listModels.pageSize',
  version: 'listModels.version',
}

function listModelsText(state) {
  const lang = state.lang
  const lines = [namedText(lang, 'listModels.description')]
  const note = degradeNote(state)
  if (note) lines.push(note)
  const parameters = {}
  for (const name of Object.keys(listModelParamKeys)) {
    const type = name === 'page' || name === 'page_size' ? 'number' : 'string'
    parameters[name] = { type, description: namedText(lang, listModelParamKeys[name]) }
  }
  return { description: lines.join(' '), parameters }
}

function workflowText(state) {
  const lang = state.lang
  const lines = [namedText(lang, 'workflowTool.description')]
  lines.push(namedText(lang, state.hasAsyncAgent ? 'workflowTool.useAgent' : 'workflowTool.noAgent'))
  for (const key of ['workflowTool.scriptApi', 'workflowTool.schema', 'workflowTool.scheduling', 'workflowTool.progress']) {
    lines.push(namedText(lang, key))
  }
  lines.push(...firstWaitLines(state, true))
  const parameters = {
    script: { type: 'string', required: true, description: namedText(lang, 'workflowTool.script') },
    meta: {
      type: 'object',
      additionalProperties: true,
      required: true,
      description: namedText(lang, 'workflowTool.meta'),
      properties: {
        name: { type: 'string', required: true, description: namedText(lang, 'workflowTool.metaName') },
        description: { type: 'string', required: true, description: namedText(lang, 'workflowTool.metaDescription') },
        whenToUse: { type: 'string', description: namedText(lang, 'workflowTool.metaWhenToUse') },
        phases: {
          type: 'array',
          description: namedText(lang, 'workflowTool.metaPhases'),
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string', required: true, description: namedText(lang, 'workflowTool.phaseTitle') },
              detail: { type: 'string', description: namedText(lang, 'workflowTool.phaseDetail') },
              provider: { type: 'string', description: namedText(lang, 'workflowTool.phaseProvider') },
              model: { type: 'string', description: namedText(lang, 'workflowTool.phaseModel') },
            },
          },
        },
      },
    },
    args: { type: 'object', additionalProperties: true, description: namedText(lang, 'workflowTool.args') },
    yield_ms: { type: 'number', description: yieldDescription(state) },
  }
  return { description: lines.join(' '), parameters }
}

function goalText(state) {
  const lang = state.lang
  const lines = [namedText(lang, state.goalDisabled ? 'goalTool.unavailable' : 'goalTool.description')]
  const parameters = {
    expected: {
      type: 'object',
      additionalProperties: false,
      required: true,
      description: namedText(lang, 'goalTool.expected'),
      properties: {
        id: { type: 'string', required: true, description: namedText(lang, 'goalTool.expected') },
        revision: { type: 'number', required: true, description: namedText(lang, 'goalTool.expected') },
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
