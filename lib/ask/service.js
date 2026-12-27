import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { t } from '../i18n.js'
import { presetId } from '../presets.js'
import { checkInput, contribution, questionTitle } from './contract.js'
import { AskRegistry } from './registry.js'

// 宿主恢复会话时会拒绝未知的必需事件。插件记录允许未安装本插件的宿主跳过它。
const overrideType = 'plugin:async-tools/ask-takeover'
const overrides = new WeakMap()

async function policy(agent, config) {
  const session = agent.session
  // 长会话只在首次访问时读取历史，后续操作直接使用本次会话的最新选择。
  if (!overrides.has(session)) {
    const events = await session.readEvents(session.inheritedEventCount)
    if (!overrides.has(session)) overrides.set(session, events.findLast(e => e.type === overrideType)?.data.enabled ?? null)
  }
  const override = overrides.get(session)
  const { mode, presets } = config.askTakeover
  const enabled = override ?? (mode === 'all' || (mode === 'perPreset' && presets.includes(presetId(agent))))
  return { enabled, override }
}

class AskService extends TypertRemoteService {
  subscribers = new Set()
  closed = false

  constructor(ctx, getConfig) {
    super(ctx, 'asyncToolsAsk')
    this.getConfig = getConfig
    this.registry = new AskRegistry(id => this.refresh(id), (agent, action, values) => {
      const text = t(getConfig().agentLang, `askServer.${action}`,
        action === 'expired' ? values : { ...values, question: questionTitle(values) })
      const message = createUserMessage({
        source: {
          kind: 'dsh-async-tools', messageType: `ask-${action}`,
          ...(action !== 'expired' && { reply: values }),
        },
        content: [{ type: 'text', text }],
      })
      if (action === 'expired') agent.inject(message)
      else if (agent.status === 'idle') agent.followup(message)
      else agent.steer(message)
    })
    for (const { method: name, mode } of contribution.descriptors) {
      const mark = mode ? Remote({ mode }) : Remote
      mark(this[name], { name, addInitializer: init => init.call(this) })
    }
  }

  root(sessionId) {
    const agent = this.ctx.agents.get(checkInput('sessionId', sessionId))
    return agent?.session.header.origin === 'subagent' ? undefined : agent
  }

  async state(sessionId) {
    const agent = this.root(sessionId)
    const config = this.getConfig()
    return {
      uiLang: config.uiLang, topLevel: Boolean(agent),
      ...(agent ? await policy(agent, config) : { enabled: false, override: null }),
      batches: agent ? this.registry.list(agent) : [],
    }
  }

  setSessionOverride(sessionId, enabled) {
    const agent = this.root(sessionId)
    if (!agent) throw new Error('No active root session')
    appendPluginRecord(agent.session, overrideType, { enabled: checkInput('enabled', enabled) })
    overrides.set(agent.session, enabled)
    this.refresh(sessionId)
    return this.state(sessionId)
  }

  operate(sessionId, op) {
    const agent = this.root(sessionId)
    if (!agent) throw new Error('No active root session')
    this.registry.operate(agent, checkInput('op', op))
    return this.state(sessionId)
  }

  async *watch(sessionId, signal) {
    let changed = Promise.withResolvers()
    const wake = id => { if (id === undefined || id === sessionId) changed.resolve() }
    const stop = () => changed.resolve()
    this.subscribers.add(wake)
    signal.addEventListener('abort', stop, { once: true })
    try {
      while (!this.closed && !signal.aborted) {
        yield await this.state(sessionId)
        await changed.promise
        changed = Promise.withResolvers()
      }
    } finally {
      signal.removeEventListener('abort', stop)
      this.subscribers.delete(wake)
    }
  }

  refresh(sessionId) {
    for (const wake of this.subscribers) wake(sessionId)
  }

  async request(request, next) {
    const { agent, questions, wait, signal } = request
    if (!agent || request.timeout !== undefined || request.intent !== undefined ||
        questions.some(q => q.intent !== undefined) ||
        this.root(agent.id) !== agent) return next()
    const config = this.getConfig()
    if (!(await policy(agent, config)).enabled) return next()

    // timed 模式下由宿主挂起原生倒计时，整批问题只按插件设置计时。
    const claim = wait?.timed && this.ctx.userQuestions.attachWait(agent, wait.callId, signal)
    try {
      if (claim) await claim.next()
      return await this.registry.ask(request, config)
    } finally {
      if (claim) await claim.return()
    }
  }
}

export function installAsk(ctx, getConfig) {
  const service = new AskService(ctx, getConfig)
  ctx.on('user-questions/request', (request, next) => service.request(request, next),
    { global: true, prepend: true })
  ctx.on('agent-preset/selected', id => service.refresh(id))
  ctx.on('agent/created', ({ agent }) => service.refresh(agent.id), { global: true })
  ctx.on('agent/disposed', ({ agent }) => {
    service.registry.dispose(agent)
    service.refresh(agent.id)
  }, { global: true })
  ctx.effect(() => () => {
    service.closed = true
    service.registry.dispose()
    service.refresh()
  })
  return service
}
