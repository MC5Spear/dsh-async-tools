import { t } from './i18n.js'
import { guidanceItems } from './options.js'
import { hasTool, presetId } from './presets.js'

function workHints(agent, { agentLang, tokenOptimization }) {
  const policy = tokenOptimization.mode === 'perPreset'
    ? tokenOptimization.presets[presetId(agent)]
    : tokenOptimization
  const items = policy?.mode === 'all' ? guidanceItems
    : policy?.mode === 'custom' ? guidanceItems.filter(id => policy.items.includes(id)) : []
  return items.map(id => t(agentLang, `guide.${id}`)).join('\n')
}

export function installGuidance(ctx, getConfig) {
  const order = ctx.systemPrompt.getSectionOrder('TOOL_JOBS')
  ctx.systemPrompt.section({
    name: 'async-tools:work',
    order: ctx.systemPrompt.getSectionOrder('BEHAVIOR_PROGRESS_UPDATES') + 1,
    text: ({ agent }) => agent ? workHints(agent, getConfig()) : '',
  })
  ctx.systemPrompt.section({
    name: 'async-tools:run',
    order: order - 1,
    text: ({ agent }) => agent && hasTool(agent, 'async_run') ? t(getConfig().agentLang, 'guide.run') : '',
  })

  // 预设中的工具由会话继承。只在该会话内限制工具并覆盖同名提示段。
  const overrides = new Map()
  let updating = false
  function refresh() {
    if (updating) return
    updating = true // restrict 和解除限制都会触发 tools/change。
    try {
      for (const agent of ctx.agents.list()) {
        const release = overrides.get(agent)
        if (!hasTool(agent, 'async_wait')) {
          release?.()
          overrides.delete(agent)
        } else if (!release) {
          const lift = agent.ctx.tools.restrict({ deny: ['job_output', 'wait_agent'] })
          const restore = agent.ctx.systemPrompt.section({
            name: 'tool:jobs',
            order,
            text: () => t(getConfig().agentLang, 'guide.wait'),
          })
          overrides.set(agent, () => {
            restore()
            lift()
          })
        }
      }
    } finally {
      updating = false
    }
  }
  ctx.on('agent/created', refresh)
  ctx.on('tools/change', refresh)
  ctx.on('agent/disposed', ({ agent }) => { overrides.delete(agent) })
  ctx.effect(() => () => {
    updating = true
    for (const release of overrides.values()) release()
    overrides.clear()
  })
  refresh()
}
