/** Guidance injection, per-Agent tool restriction at step boundaries, and tool status. */
import { trustedCreationTool } from './list-models.js'
import { observeWorkflowChildren } from './workflow-identity.js'
import { LOG_PREFIX } from './config.js'
import { promptTexts, guidanceSentence, GUIDANCE_TOOL_REQS, workflowChildIdentityText } from './text.js'
import { GUIDANCE_IDS } from './config.js'
import { addedDeny, adoptionOf, originalTool, presetBound, restrictionObjects, solelyHiddenBy, toolView } from './preset-binding.js'
import { providesTool, registeredInPreset } from './tool-providers.js'
import { bindScopeParent, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { getSharedBag } from './shared.js'

export const GUIDANCE_SECTION = 'dsh-async-tools:guidance'

const HOST_JOBS_PREFIX = 'Track every background job id you start. You are notified in-session when a job finishes — do not busy-poll or sleep on one; keep working on independent steps and do not duplicate a running job\'s work. '
const HOST_JOBS_RETIREMENT = 'The background-job tools are no longer available. Their guidance no longer applies.'

const TOOL_MAP = {
  schedule: { none: [], queries: ['schedule_create', 'schedule_edit'], all: ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'] },
  asyncWorkflow: { true: ['async_workflow'] },
  workflow: { true: ['workflow'] },
  pluginManager: { true: ['plugin_manager'] },
  pluginMarket: { true: ['plugin_market'] },
  cordisInspect: { true: ['cordis_inspect'] },
}

const SELECTION_TOOLS = ['schedule', 'asyncWorkflow', 'workflow', 'pluginManager', 'pluginMarket', 'cordisInspect']
const TOOL_STATUS_KEYS = ['schedule', 'asyncWorkflow', 'workflow', 'pluginManager', 'pluginMarket', 'cordisInspect']
const TOOL_PROVIDERS = {
  schedule: '@deepseek-ai/dsh-tool-schedule',
  asyncWorkflow: 'dsh-async-tools',
  workflow: '@deepseek-ai/dsh-tool-workflow',
  pluginManager: '@deepseek-ai/dsh-plugin-manager/tools',
  pluginMarket: '@deepseek-ai/dsh-plugin-market/tools',
  cordisInspect: '@deepseek-ai/dsh-tool-cordis',
}
function offersDelegation(ctx, agent, declared, shared) {
  try {
    const tools = agent.ctx.get?.('tools') ?? agent.ctx.tools
    const current = toolView(tools, agent)
    return declared.entriesForStep?.some(entry => {
      if (!current.entries.includes(entry)) return false
      if (entry.name === 'async_workflow') return shared.asyncDefinitions?.has(originalTool(entry)) === true
      if (entry.name === 'workflow' && providesTool(ctx, agent, 'workflow', shared)) {
        return tools.registrations.get(entry.name, scopeParentOf(agent)) === originalTool(entry)
      }
      return trustedCreationTool(ctx, tools, agent, entry, current.ptc)
    }) === true
  } catch { return false }
}

function canonicalGuidanceIds(list) {
  if (!Array.isArray(list)) return []
  const set = new Set(list.filter(id => typeof id === 'string'))
  return GUIDANCE_IDS.filter(id => set.has(id))
}

function declaredTools(agent, step) {
  const names = new Set()
  if (!step || step.agent !== agent) return names
  const tools = agent.ctx.get?.('tools') ?? agent.ctx.tools
  const view = toolView(tools, agent, step)
  for (const definition of view.entries) names.add(definition.name)
  names.ptc = view.ptc
  names.entriesForStep = view.entries
  return names
}

function selectedToolNames(entry, provided = () => true) {
  const out = new Set()
  if (!entry || typeof entry !== 'object') return out
  const tools = entry.tools && typeof entry.tools === 'object' ? entry.tools : {}
  for (const key of SELECTION_TOOLS) {
    const choice = tools[key]
    const map = TOOL_MAP[key]
    let names = []
    if (key === 'schedule') names = map[choice] ?? []
    else if (choice === true) names = map.true
    if (names.length && provided(key)) for (const name of names) out.add(name)
  }
  return out
}

async function inheritedNames(ctx, parent) {
  // The preset's own contributions bypass restrictions. Read them as a
  // fresh descendant, without selecting a preset or inheriting an Agent's denies.
  const viewer = {}
  bindScopeParent(viewer, parent)
  const tools = ctx.get('tools')
  const { entries, ptc } = toolView(tools, viewer)
  if (ptc && !registeredInPreset(ctx, parent, 'ptc')) return null
  // A public-only Native facade still exposes the preset's direct entries;
  // computeToolStatusRows separately requires the matching provider scope.
  if (!ptc && !tools.registrations) return new Set(entries.map(entry => entry.name))
  const visible = new Set()
  for (const entry of entries) {
    const source = tools.registrations?.get(entry.name, viewer)
    if (source !== originalTool(entry)) continue
    if (entry.name === 'async_workflow' && !getSharedBag(ctx).asyncDefinitions?.has(source)) continue
    visible.add(entry.name)
  }
  return visible
}

async function computeToolStatusRows(ctx, presets, shared) {
  const rows = await presets.compositionInventory()
  const statuses = Object.create(null)
  for (const row of rows) {
    const presetRows = Array.isArray(row.rows) ? row.rows : []
    const status = {}
    for (const key of TOOL_STATUS_KEYS) {
      if (row.broken || !Array.isArray(row.rows)) { status[key] = 'failed'; continue }
      const matched = presetRows.filter(r => r.moduleName === TOOL_PROVIDERS[key])
      if (matched.length === 0) status[key] = 'missing'
      else if (matched.some(r => r.enabled === true)) status[key] = 'provided'
      else if (matched.some(r => r.enabled === 'conditional')) status[key] = 'conditional'
      else status[key] = 'missing'
    }
    const candidates = TOOL_STATUS_KEYS.filter(key => status[key] === 'provided' || status[key] === 'conditional')
    if (candidates.length) {
      try {
        await using lease = await presets.acquireScope(row.id)
        const visible = await inheritedNames(ctx, lease.key)
        for (const key of candidates) {
          const registered = registeredInPreset(ctx, lease.key, key, shared)
          if (registered === false) {
            if (status[key] !== 'conditional') status[key] = 'missing'
          } else if (!registered || !visible) status[key] = 'unknown'
          else {
            const names = key === 'schedule' ? TOOL_MAP.schedule.all : TOOL_MAP[key].true
            const count = names.filter(name => visible.has(name)).length
            status[key] = count === names.length ? 'provided' : count ? 'partial' : 'missing'
          }
        }
      } catch { for (const key of candidates) status[key] = 'unknown' }
    }
    statuses[row.id] = status
  }
  return statuses
}

export function createGuidanceEngine({ ctx, settingsState, presetOf }) {
  const shared = getSharedBag(ctx)
  shared.presetOf = presetOf
  const states = new Map()
  let attached = false
  let disposed = false
  let applyingCount = 0
  let needsRecheck = false
  let toolStatusRefreshing = null
  let supplyEpoch = 0
  const listeners = []

  const langOf = (settings) => (settings.agentLang === 'zh' ? 'zh' : 'en')

  const workflow = observeWorkflowChildren(ctx, shared, agent => {
    if (!disposed) refreshState(ensureAgent(agent), false)
  })

  function sectionsFor(agent) {
    const prompt = agent?.ctx?.get?.('systemPrompt') ?? agent?.ctx?.systemPrompt
    if (!prompt || typeof prompt.section !== 'function') return null
    return prompt
  }

  function ensureAgent(agent) {
    if (!agent) return null
    const key = agent.id ?? agent
    let state = states.get(key)
    if (state?.agent === agent) return state
    if (state) removeAgent(state.agent)
    const p = promptTexts(settingsState.get()?.agentLang === 'zh' ? 'zh' : 'en')
    state = {
      key,
      agent,
      applied: null,
      pending: null,
      // A remounted engine cannot assume a running Agent has not captured yet.
      captured: agent.status === 'running' ? {} : null,
      turn: undefined,
      disposers: new Map(),
      // The deny object recorded for the Agent's `async_workflow` restriction;
      // it goes away with that restriction's disposer.
      ownDeny: undefined,
      operations: new Map(),
      releasing: new Map(),
      unconfirmed: new Set(),
      applying: false,
      recheck: false,
      shadow: null,
      identityShadow: null,
      sections: [],
      dirty: false,
    }
    const prompt = sectionsFor(agent)
    if (prompt) {
      try {
        const orders = {
          guidance: (() => { try { return prompt.getSectionOrder('TOOL_PWSH') + 1 } catch { return 1011 } })(),
          discipline: (() => { try { return prompt.getSectionOrder('TOOL_PWSH') + 2 } catch { return 1012 } })(),
        }
        state.sections.push(prompt.section({
          name: GUIDANCE_SECTION,
          order: orders.guidance,
          interpolate: false,
          text: context => {
            const step = context?.toolStep
            if (step?.agent === agent && agent.status === 'running' && state.turn !== undefined
                && (!context.agent || context.agent === agent)) {
              state.captured ??= { step, session: agent.session }
            }
            return guidanceTextFor(state, step)
          },
        }))
        state.sections.push(prompt.section({
          name: p.disciplineSectionName ?? 'dsh-async-tools:discipline',
          order: orders.discipline,
          interpolate: false,
          text: context => disciplineTextFor(state, context?.toolStep),
        }))
      } catch (error) {
        try { process.stderr.write(`${LOG_PREFIX} guidance section registration failed: ${String(error?.message ?? error)}\n`) } catch {}
      }
    }
    states.set(key, state)
    return state
  }

  function snapshotFor(agent) {
    const settings = settingsState.get()
    const lang = langOf(settings)
    const presetId = presetOf(agent)
    const bound = presetBound(settings, presetId)
    const enabled = settings.guidanceAndTools?.enabled === true
    const state = states.get(agent.id ?? agent)
    const parent = scopeParentOf(agent)
    const viewer = {}
    if (parent) bindScopeParent(viewer, parent)
    const inherited = name => {
      if (!parent) return undefined
      try { return ctx.get('tools').registrations.get(name, viewer) } catch { return undefined }
    }
    // Restore only a workflow that this package's own recorded deny hides by
    // itself. The definition is read again from the current parent chain, so
    // a switched preset is judged by the definition it provides now, while
    // the deny object stays the one applied earlier. The sibling viewer keeps
    // the Agent's parent but none of its restrictions; the root is the one the
    // Agent selects, read at the viewer so only the root's name filter applies.
    // Another plugin's deny or allow on the same Agent, a nearer root that
    // filters the name out, or any unreadable fact leaves it unrestored.
    let restored
    const own = state?.disposers.has('async_workflow') ? state.ownDeny : undefined
    const definition = own ? inherited('async_workflow') : undefined
    if (definition && solelyHiddenBy(ctx, ctx.get('tools'), agent, parent, viewer, own,
      'async_workflow', definition, shared.asyncDefinitions)) restored = definition
    const adoption = adoptionOf(agent, restored)
    const sources = new Map()
    const entry = bound && enabled && presetId && settings.guidanceAndTools?.presets
      ? settings.guidanceAndTools.presets[presetId] ?? null
      : null
    const guidanceIds = bound && enabled ? canonicalGuidanceIds(entry?.guidance) : []
    const deny = new Set()
    if (adoption.adopted) { deny.add('job_output'); deny.add('wait_agent') }
    const workflowChild = workflow.has(agent)
    if (workflowChild) {
      // One-shot workflow children return their result to the calling script;
      // they must not message or interrupt other agents (2.4.2). Independent
      // of the setting switch and preset binding, like the adoption denies.
      deny.add('send_message'); deny.add('interrupt_agent')
    }
    if (entry) {
      for (const name of selectedToolNames(entry, key => providesTool(ctx, agent, key, shared))) {
        const source = inherited(name)
        if (!source || (name === 'async_workflow' && !shared.asyncDefinitions?.has(source))) continue
        const visible = adoption.byName.get(name)
        if (visible && visible !== source) continue
        if (!visible && !state?.disposers.has(name) && adoption.readable) continue
        sources.set(name, source)
        deny.add(name)
      }
    }
    return {
      bound,
      enabled,
      presetId,
      lang,
      guidanceIds,
      parent, sources,
      adopted: adoption.adopted,
      ptc: adoption.ptc,
      visible: adoption.set,
      requested: selectedToolNames(entry),
      denyNames: [...deny],
      workflowChild,
    }
  }

  function guidanceTextFor(state, step) {
    try {
      const snap = state.applied ?? ensureApplied(state)
      if (!snap || !snap.bound || !snap.enabled || snap.guidanceIds.length === 0) return ''
      const declared = declaredTools(state.agent, step)
      const hasTool = name => declared.has(name)
      const ptc = declared.ptc === true
      const selected = new Set(snap.guidanceIds)
      const ptcSelected = selected.has('groupPtc') && ptc
      const lines = []
      for (const id of GUIDANCE_IDS) {
        if (!selected.has(id)) continue
        if (id === 'groupPtc') { if (ptc) lines.push(guidanceSentence(snap.lang, id)); continue }
        if (id === 'groupIndependent') {
          if (ptc && ptcSelected) continue
          lines.push(guidanceSentence(snap.lang, id))
          continue
        }
        if (id === 'inspectFiles') {
          const reqs = GUIDANCE_TOOL_REQS.inspectFiles ?? ['glob', 'grep', 'read']
          if (reqs.every(hasTool)) lines.push(guidanceSentence(snap.lang, id))
          continue
        }
        if (id === 'targetedEdits') {
          const reqs = GUIDANCE_TOOL_REQS.targetedEdits ?? ['edit']
          if (reqs.every(hasTool)) lines.push(guidanceSentence(snap.lang, id))
          continue
        }
        if (id === 'delegateClearly') {
          if (!snap.workflowChild && offersDelegation(ctx, state.agent, declared, shared)) lines.push(guidanceSentence(snap.lang, id))
          continue
        }
        lines.push(guidanceSentence(snap.lang, id))
      }
      return lines.filter(Boolean).join('\n')
    } catch {
      return ''
    }
  }

  function disciplineTextFor(state, step) {
    try {
      const live = settingsState.get()
      const snap = step ? state.applied ?? ensureApplied(state) : null
      if (!(snap ? snap.bound : presetBound(live, presetOf(state.agent)))) return ''
      const declared = declaredTools(state.agent, step)
      const lang = snap?.lang ?? langOf(live)
      const child = snap?.workflowChild ?? workflow.has(state.agent)
      const p = promptTexts(lang, declared, child ? { child: 'workflow' } : undefined)
      const lines = [p.discipline]
      if (live.silentFailureGuard === true) lines.push(p.silentFailure)
      const header = state.agent.session?.header
      const program = declared.ptc || declared.has('run_code')
      if (live.askTakeover && header && header.origin !== 'subagent' && (program || declared.has('ask_user_question'))) {
        const zh = lang === 'zh'
        lines.push(zh
          ? '如果调用 ask_user_question 且插件接管了普通提问，等待与加时由插件计时，原生 timeout（含 -1）不适用，外层仍可取消。answers 只含真实回答；另行通知的不答或到期未答不表示许可。尽量使用不同标签；同名项按原调用和题号核对已选序号及说明，不得猜测。'
          : 'If ask_user_question is available and the plugin handles the question, plugin timing replaces native timeout (including -1). The caller can still cancel. answers contains actual answers only. Separate skip and expiry notices are not authorization. Prefer distinct labels. For duplicate labels, match the selected numbers and descriptions to the original call and question; never guess.')
        if (program) {
          const { askTimeoutMs: initial, askAutoExtendMs: auto, askExtendMs: manual } = live
          lines.push(zh
            ? `如程序可提问，宜单独调用。当前初始等待 ${initial} 毫秒，自动加时一次 ${auto} 毫秒，每次手动加时 ${manual} 毫秒。按本步 run_code 的 timeoutMs 和上限为等待、预计加时、其他调用、审批及程序开销留足时间。加时不延长程序期限，预算不足时提问可能提前取消。按运行时要求等待并展示结果，Node 示例：inspect(await tools.ask_user_question(...))。如果程序要根据答案立即执行不同操作，请给这些选项起不同的名称。仅凭名称无法区分时，不要猜测用户选了哪一项，也不要把答案当作执行相应操作的许可。`
            : `If available, ask separately. Current wait: ${initial} ms initially, ${auto} ms for one automatic extension, ${manual} ms per manual extension. Within this step’s run_code timeoutMs limit, budget for the wait, expected extensions, other calls, approvals and overhead. Extensions do not extend the program; an earlier program deadline can cancel the question. Await and display the result as required by the runtime, e.g. inspect(await tools.ask_user_question(...)) in Node. If the program needs to act on the answer immediately, give options that lead to different actions distinct labels. If the labels don’t identify the choice, don’t guess or treat the answer as permission to act.`)
        }
      }
      return lines.filter(Boolean).join('\n')
    } catch {
      return ''
    }
  }

  function shadowTextFor(lang) {
    const p = promptTexts(lang === 'zh' ? 'zh' : 'en')
    return HOST_JOBS_PREFIX + (p.toolJobsThird ?? '')
  }

  // Same source as the host `subagent:identity` context (dsh-tool-subagent-control):
  // names come from `ctx.subagents.namesOf(agent)`; UNAUTHORIZED or an absent
  // service falls back to a name-free text, any other error propagates.
  function identityTextFor(agent) {
    const lang = stateLang(agent)
    let subagents
    try {
      const own = agent?.ctx?.get?.('subagents') ?? agent?.ctx?.subagents
      if (own && typeof own.namesOf === 'function') subagents = own
      else {
        const svc = ctx.get?.('subagents')
        if (svc && typeof svc.namesOf === 'function') subagents = svc
      }
    } catch {}
    if (!subagents) return workflowChildIdentityText(lang, { id: agent?.id })
    try {
      const names = subagents.namesOf(agent)
      return workflowChildIdentityText(lang, { parent: names?.parent, self: names?.self })
    } catch (error) {
      if (error?.name === 'SubagentError' && error?.code === 'UNAUTHORIZED') {
        return workflowChildIdentityText(lang, { id: agent?.id })
      }
      throw error
    }
  }

  function stateLang(agent) {
    const state = states.get(agent?.id ?? agent)
    const snap = state?.applied ?? state?.pending
    if (snap?.lang) return snap.lang
    try { return langOf(settingsState.get()) } catch { return 'en' }
  }

  function ensureApplied(state) {
    if (state.applied) return state.applied
    let snap
    try { snap = snapshotFor(state.agent) } catch { return null }
    state.applied = snap
    return snap
  }

  function withOperations(inventory) {
    const result = Object.assign(Object.create(null), inventory)
    for (const state of states.values()) {
      const id = state.pending?.presetId ?? state.applied?.presetId
      if (!id) continue
      if (state.pending || state.releasing.size) {
        result[id] = { ...result[id], pending: true, operations: result[id]?.operations ?? {} }
      }
      for (const [name, { direction, outcome }] of state.operations) {
        const key = SELECTION_TOOLS.find(k => Object.values(TOOL_MAP[k]).some(list => list.includes(name)))
        if (!key) continue
        if (result[id] === inventory[id]) result[id] = { ...inventory[id], operations: {} }
        const issue = result[id].operations[key] ??= {}
        if (issue[direction] !== 'failed') issue[direction] = outcome
        const entries = issue.entries ??= {}
        const entry = entries[name] ??= {}
        if (entry[direction] !== 'failed') entry[direction] = outcome
      }
    }
    return { ...result }
  }

  function release(state, name) {
    if (state.releasing.has(name)) return
    const dispose = state.disposers.get(name)
    if (name === 'async_workflow') state.ownDeny = undefined
    try {
      const pending = dispose()
      if (typeof pending?.then === 'function') {
        state.operations.set(name, { direction: 'release', outcome: 'unknown' })
        state.releasing.set(name, pending)
        Promise.resolve(pending).then(() => {
          state.releasing.delete(name)
          state.disposers.delete(name)
          state.operations.delete(name)
          if (states.get(state.key) === state) refreshState(state)
        }, () => {
          state.releasing.delete(name)
          state.operations.set(name, { direction: 'release', outcome: 'failed' })
        })
      } else {
        state.disposers.delete(name)
        state.operations.delete(name)
      }
    } catch {
      state.operations.set(name, { direction: 'release', outcome: 'failed' })
    }
  }

  function applySnapshot(state, snap) {
    if (!state || !snap) return
    state.applying = true
    applyingCount += 1
    try {
      const target = new Set(snap.denyNames)
      let tools
      try { tools = state.agent.ctx.get?.('tools') ?? state.agent.ctx.tools } catch {}
      for (const name of state.operations.keys()) {
        if (!state.releasing.has(name)) state.operations.delete(name)
      }
      for (const name of state.unconfirmed) {
        state.operations.set(name, { direction: target.has(name) ? 'disable' : 'release', outcome: 'unknown' })
      }
      for (const name of state.disposers.keys()) {
        if (!target.has(name)) release(state, name)
      }
      for (const name of snap.requested) {
        if (!target.has(name) && (snap.ptc || snap.visible.has(name)) && !state.operations.has(name)) {
          state.operations.set(name, { direction: 'disable', outcome: 'unknown' })
        }
      }
      for (const name of target) {
        if (state.releasing.has(name) || state.unconfirmed.has(name)) continue
        if (!state.disposers.has(name)) {
          try {
            // Copy the Agent's own layer right before and after the call, so
            // the one filter this package adds is known by identity.
            const before = name === 'async_workflow' ? restrictionObjects(tools, state.agent) : undefined
            const disposer = tools.restrict({ deny: [name] })
            if (typeof disposer !== 'function') {
              state.unconfirmed.add(name)
              state.operations.set(name, { direction: 'disable', outcome: 'unknown' })
              continue
            }
            state.disposers.set(name, disposer)
            if (before) state.ownDeny = addedDeny(tools, state.agent, before, name)
          } catch {
            state.operations.set(name, { direction: 'disable', outcome: 'failed' })
            continue
          }
        }
        if (!snap.requested.has(name)) continue
        try {
          const { entries } = toolView(tools, state.agent)
          if (entries.some(entry => originalTool(entry) === snap.sources.get(name))) {
            state.operations.set(name, { direction: 'disable', outcome: 'failed' })
          }
        } catch {
          state.operations.set(name, { direction: 'disable', outcome: 'unknown' })
        }
      }
      if (snap.adopted && !state.shadow) {
        const prompt = sectionsFor(state.agent)
        if (prompt && typeof prompt.section === 'function') {
          try {
            state.shadow = prompt.section({
              name: 'tool:jobs',
              order: prompt.getSectionOrder('TOOL_JOBS'),
              interpolate: false,
              text: context => {
                const declared = declaredTools(state.agent, context?.toolStep)
                return declared.has('async_wait') ? shadowTextFor(state.applied?.lang ?? snap.lang) : HOST_JOBS_PREFIX.trim()
              },
              retirement: HOST_JOBS_RETIREMENT,
            })
          } catch {}
        }
      } else if (!snap.adopted && state.shadow) {
        try { state.shadow?.() } catch {}
        state.shadow = null
      }
      // Shadow the host `subagent:identity` for one-shot workflow children:
      // the host text tells them to report via send_message, which is wrong
      // for a run whose result is the return value of agent() (2.4.2).
      if (snap.workflowChild && !state.identityShadow) {
        const prompt = sectionsFor(state.agent)
        if (prompt && typeof prompt.context === 'function') {
          try {
            state.identityShadow = prompt.context({
              name: 'subagent:identity',
              order: prompt.getContextOrder('SUBAGENT_DELEGATION'),
              required: true,
              interpolate: false,
              text: context => identityTextFor(context?.agent ?? state.agent),
            })
          } catch {}
        }
      } else if (!snap.workflowChild && state.identityShadow) {
        try { state.identityShadow?.() } catch {}
        state.identityShadow = null
      }
      state.applied = snap
    } finally {
      state.applying = false
      applyingCount -= 1
      if (applyingCount === 0 && needsRecheck) {
        needsRecheck = false
        try { recomputeAll() } catch {}
      }
    }
  }

  function refreshState(state, defer = true) {
    if (disposed || !state) return
    if (state.applying || applyingCount > 0) { needsRecheck = true; return }
    let snap
    try { snap = snapshotFor(state.agent) } catch { return }
    let status = 'idle'
    try { status = state.agent.status } catch {}
    if (defer && status === 'running' && (state.captured || state.turn === undefined)) {
      state.pending = snap
      return
    }
    state.pending = null
    applySnapshot(state, snap)
  }

  function recomputeAll() {
    if (disposed) return
    for (const state of [...states.values()]) refreshState(state, true)
  }

  function refreshAgent(agent) {
    if (!agent) return
    const state = ensureAgent(agent)
    refreshState(state, true)
  }

  function applyPending(state) {
    if (!state || state.pending === null) return
    refreshState(state, false)
  }

  function removeAgent(agent) {
    const key = agent?.id ?? agent
    workflow.forget(agent)
    const state = states.get(key)
    if (!state || state.agent !== agent) return
    states.delete(key)
    state.ownDeny = undefined
    for (const [name, disposer] of state.disposers) {
      state.disposers.delete(name)
      try { disposer?.() } catch {}
    }
    if (state.shadow) { try { state.shadow?.() } catch {}; state.shadow = null }
    if (state.identityShadow) { try { state.identityShadow?.() } catch {}; state.identityShadow = null }
    for (const dispose of state.sections) { try { dispose?.() } catch {} }
    state.sections.length = 0
    state.applied = null
    state.pending = null
  }

  function onSessionEvent(session, event) {
    if (!event) return
    if (!['turn/start', 'step/start', 'step/end', 'turn/end'].includes(event.type)) return
    for (const state of states.values()) {
      if (state.agent.session !== session) continue
      const { turn, step } = event.data ?? {}
      if (event.type === 'turn/start') state.turn = turn
      else if (turn !== undefined && state.turn !== undefined && state.turn !== turn) continue
      if (event.type === 'step/start') {
        state.turn ??= turn
        state.captured ??= { session }
        state.captured.number = step
        continue
      }
      if (event.type === 'step/end') {
        if (state.captured?.number !== undefined && state.captured.number !== step) continue
        state.turn ??= turn
      }
      if (event.type === 'turn/end') state.turn = undefined
      state.captured = null
      try { applyPending(state) } catch {}
    }
  }

  function agentFromPayload(payload) {
    if (!payload) return null
    if (payload.agent) return payload.agent
    if (payload.id) {
      try { return ctx.get('agents')?.get?.(payload.id) ?? null } catch { return null }
    }
    return null
  }

  async function toolStatus() {
    if (toolStatusRefreshing) return toolStatusRefreshing.promise
    // A pending host diagnostic must not block unrelated settings indefinitely.
    let timer
    const started = supplyEpoch
    const promise = Promise.race([
      computeToolStatusRows(ctx, ctx.get('agentPresets'), shared),
      new Promise(resolve => { timer = setTimeout(() => resolve({}), 1500) }),
    ]).catch(() => ({})).then(withOperations)
    const slot = toolStatusRefreshing = { promise, started }
    try { return await promise } finally {
      clearTimeout(timer)
      if (toolStatusRefreshing === slot) toolStatusRefreshing = null
    }
  }

  // A status snapshot is only trustworthy for a new restriction when the
  // host produced no related change between the read's start and now. The
  // caller can also compare the returned epoch after awaiting editor work.
  async function toolSupply() {
    const slot = toolStatusRefreshing
    const started = slot ? slot.started : supplyEpoch
    const status = await toolStatus()
    return { status, stable: started === supplyEpoch, epoch: supplyEpoch }
  }

  function attach() {
    if (attached) return
    attached = true
    listeners.push(...workflow.attach())
    try {
      const agents = ctx.get('agents')
      if (agents && typeof agents.list === 'function') {
        for (const agent of agents.list()) refreshAgent(agent)
      }
    } catch {}
    listeners.push(ctx.on('agent/created', (payload) => { refreshAgent(agentFromPayload(payload)) }, { global: true }))
    listeners.push(ctx.on('agent/disposed', (payload) => { removeAgent(agentFromPayload(payload)) }, { global: true }))
    listeners.push(ctx.on('agent/status', (payload) => {
      const agent = agentFromPayload(payload)
      if (!agent) return
      const state = states.get(agent.id ?? agent)
      if (!state) return
      if (state.agent !== agent) return
      if (agent.status !== 'running') {
        state.captured = null
        state.turn = undefined
        if (state.pending !== null) applyPending(state)
        else refreshState(state, true)
      }
    }, { global: true }))
    // Registration emits tools/change before Cordis finishes the provider's
    // effect, and an rc.3/4 `allow` root does the same while its fiber is
    // still LOADING. Recheck once the fiber is active or has unloaded.
    listeners.push(ctx.on('internal/status', fiber => {
      if (fiber?.getEffects?.().some(effect => effect.label === 'tools.register()' || effect.label === 'agent-preset.mount' || effect.label === 'tools.setRoot()')) {
        supplyEpoch += 1
        recomputeAll()
      }
    }, { global: true }))
    listeners.push(ctx.on('tools/change', () => {
      supplyEpoch += 1
      if (applyingCount > 0) { needsRecheck = true; return }
      recomputeAll()
    }, { global: true }))
    // Preset rows can change through a plugin entry's volatile options or an
    // install/uninstall operation even when this plugin's own row is intact.
    listeners.push(ctx.on('loader/volatile-update', () => {
      supplyEpoch += 1
      recomputeAll()
    }))
    listeners.push(ctx.on('plugin-manager/operation', operation => {
      if (operation?.phase !== 'settled') return
      supplyEpoch += 1
      recomputeAll()
    }))
    listeners.push(ctx.on('session/event', onSessionEvent, { global: true }))
    listeners.push(ctx.on('agent-preset/selected', () => { recomputeAll() }, { global: true }))
    listeners.push(ctx.on('goal/changed', () => {
      recomputeAll()
    }, { global: true }))
  }

  function dispose() {
    disposed = true
    for (const off of listeners) {
      try { if (typeof off === 'function') off() } catch {}
    }
    listeners.length = 0
    for (const state of [...states.values()]) removeAgent(state.agent)
    states.clear()
    workflow.dispose()
    attached = false
  }

  function detach() {
    dispose()
  }

  return {
    attach,
    dispose,
    detach,
    refreshAll: recomputeAll,
    refreshAgent,
    applyPendingForSession: onSessionEvent,
    getApplied(agent) { return states.get(agent?.id ?? agent)?.applied ?? null },
    snapshotFor,
    toolStatus,
    toolSupply,
    toolSupplyVersion: () => supplyEpoch,
    states,
  }
}
