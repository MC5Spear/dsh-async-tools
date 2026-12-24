/** Guidance injection and the two per-Agent tool restriction groups at step boundaries. */
import { trustedCreationTool } from './list-models.js'
import { observeWorkflowChildren } from './workflow-identity.js'
import { LOG_PREFIX, GUIDANCE_IDS } from './config.js'
import { promptTexts, guidanceSentence, GUIDANCE_TOOL_REQS, workflowChildIdentityText } from './text.js'
import { adoptionOf, originalTool, presetBound, toolView } from './preset-binding.js'
import { bindScopeParent, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { getSharedBag } from './shared.js'

export const GUIDANCE_SECTION = 'dsh-async-tools:guidance'

const HOST_JOBS_PREFIX = 'Track every background job id you start. You are notified in-session when a job finishes — do not busy-poll or sleep on one; keep working on independent steps and do not duplicate a running job\'s work. '
const HOST_JOBS_RETIREMENT = 'The background-job tools are no longer available. Their guidance no longer applies.'

// The two restriction groups of 3.2, each with its own disposer so they can
// be lifted separately. Keys are group names, never tool names.
const DENY_GROUPS = Object.freeze({
  adopted: Object.freeze(['job_output', 'wait_agent']),
  workflowChild: Object.freeze(['send_message', 'interrupt_agent']),
})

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

// Whether this step offers a real delegation entry: this package's own
// `async_agent`/`async_workflow`, or a `subagent`/`workflow` name registered
// on the Agent's parent chain (read through a sibling viewer, never by
// guessing the provider; design 3.2).
function offersDelegation(ctx, agent, declared, shared) {
  try {
    const tools = agent.ctx.get?.('tools') ?? agent.ctx.tools
    const current = toolView(tools, agent)
    const parent = scopeParentOf(agent)
    const viewer = {}
    if (parent) bindScopeParent(viewer, parent)
    const inherited = name => {
      if (!parent || typeof tools.registrations?.get !== 'function') return false
      try { return tools.registrations.get(name, viewer) !== undefined } catch { return false }
    }
    return declared.entriesForStep?.some(entry => {
      if (!current.entries.includes(entry)) return false
      if (entry.name === 'async_workflow') return shared.asyncDefinitions?.has(originalTool(entry)) === true
      if (entry.name === 'subagent' || entry.name === 'workflow') return inherited(entry.name)
      return trustedCreationTool(ctx, tools, agent, entry, current.ptc)
    }) === true
  } catch { return false }
}

export function createGuidanceEngine({ ctx, settingsState, presetOf }) {
  const shared = getSharedBag(ctx)
  shared.presetOf = presetOf
  const states = new Map()
  let attached = false
  let disposed = false
  let applyingCount = 0
  let needsRecheck = false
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
      // Applied restriction groups (3.2): the key set is the actual restriction set.
      disposers: new Map(),
      applying: false,
      recheck: false,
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
    const group = settings.guidanceAndTools
    const mode = group?.mode ?? 'off'
    const state = states.get(agent.id ?? agent)
    const entry = bound && presetId && group?.presets && Object.hasOwn(group.presets, presetId) ? group.presets[presetId] : null
    // Guidance IDs for this step: the top mode decides whether the group is
    // on at all; under `perPreset` the preset's own mode decides (3.6.1).
    let guidanceIds = []
    if (bound && mode !== 'off') {
      const own = mode === 'all' ? 'all' : entry?.mode ?? 'off'
      if (own === 'all') guidanceIds = [...GUIDANCE_IDS]
      else if (own === 'custom') guidanceIds = canonicalGuidanceIds(entry?.guidance)
    }
    const adoption = adoptionOf(agent)
    const workflowChild = workflow.has(agent)
    return {
      bound,
      mode,
      presetId,
      lang,
      guidanceIds,
      adopted: adoption.adopted,
      ptc: adoption.ptc,
      workflowChild,
      groups: [...(adoption.adopted ? ['adopted'] : []), ...(workflowChild ? ['workflowChild'] : [])],
      denyNames: [...(adoption.adopted ? DENY_GROUPS.adopted : []), ...(workflowChild ? DENY_GROUPS.workflowChild : [])],
    }
  }

  function guidanceTextFor(state, step) {
    try {
      const snap = state.applied ?? ensureApplied(state)
      if (!snap || !snap.bound || snap.mode === 'off' || snap.guidanceIds.length === 0) return ''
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

  function releaseQuietly(disposer) {
    try {
      const pending = disposer?.()
      if (typeof pending?.then === 'function') Promise.resolve(pending).catch(() => {})
    } catch {}
  }

  function shadowSectionsFor(state, group, snap) {
    const prompt = sectionsFor(state.agent)
    const disposers = []
    if (!prompt) return disposers
    try {
      if (group === 'adopted') {
        // Adopted Agents get this package's job-tracking text in place of the
        // host `tool:jobs` section; both go with the same disposer as the deny.
        disposers.push(prompt.section({
          name: 'tool:jobs',
          order: prompt.getSectionOrder('TOOL_JOBS'),
          interpolate: false,
          text: context => {
            const declared = declaredTools(state.agent, context?.toolStep)
            return declared.has('async_wait') ? shadowTextFor(state.applied?.lang ?? snap.lang) : HOST_JOBS_PREFIX.trim()
          },
          retirement: HOST_JOBS_RETIREMENT,
        }))
      } else if (typeof prompt.context === 'function') {
        // Shadow the host `subagent:identity` for one-shot workflow children:
        // the host text tells them to report via send_message, which is wrong
        // for a run whose result is the return value of agent() (2.4.2).
        disposers.push(prompt.context({
          name: 'subagent:identity',
          order: prompt.getContextOrder('SUBAGENT_DELEGATION'),
          required: true,
          interpolate: false,
          text: context => identityTextFor(context?.agent ?? state.agent),
        }))
      }
    } catch {}
    return disposers
  }

  // Apply the two restriction groups of 3.2. The key set of `disposers` is the
  // actual restriction set: diff it against the target, lift what is no longer
  // wanted, then add what is missing. `restrict()` and the disposers both emit
  // `tools/change` synchronously; the listener only marks a recheck while a
  // snapshot is being applied.
  function applySnapshot(state, snap) {
    if (!state || !snap) return
    state.applying = true
    applyingCount += 1
    try {
      const target = new Set(snap.groups)
      let tools
      try { tools = state.agent.ctx.get?.('tools') ?? state.agent.ctx.tools } catch {}
      for (const [group, disposer] of state.disposers) {
        if (target.has(group)) continue
        state.disposers.delete(group)
        releaseQuietly(disposer)
      }
      for (const group of target) {
        if (state.disposers.has(group) || !tools) continue
        let disposer
        try {
          disposer = tools.restrict({ deny: [...DENY_GROUPS[group]] })
          if (typeof disposer !== 'function') throw new Error('restrict() returned no disposer')
        } catch (error) {
          try { process.stderr.write(`${LOG_PREFIX} tool restriction for ${group} not applied: ${String(error?.message ?? error)}\n`) } catch {}
          continue
        }
        const disposers = [disposer, ...shadowSectionsFor(state, group, snap)]
        state.disposers.set(group, () => { for (const dispose of disposers) releaseQuietly(dispose) })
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
    for (const [group, disposer] of state.disposers) {
      state.disposers.delete(group)
      releaseQuietly(disposer)
    }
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
    // effect, and an rc.3–rc.5 `allow` root does the same while its fiber is
    // still LOADING. Recheck once the fiber is active or has unloaded.
    listeners.push(ctx.on('internal/status', fiber => {
      if (fiber?.getEffects?.().some(effect => effect.label === 'tools.register()' || effect.label === 'agent-preset.mount' || effect.label === 'tools.setRoot()')) {
        recomputeAll()
      }
    }, { global: true }))
    listeners.push(ctx.on('tools/change', () => {
      if (applyingCount > 0) { needsRecheck = true; return }
      recomputeAll()
    }, { global: true }))
    // Preset rows can change through a plugin entry's volatile options or an
    // install/uninstall operation even when this plugin's own row is intact.
    listeners.push(ctx.on('loader/volatile-update', () => {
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
    states,
  }
}
