import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import { buildToolText } from './descriptions.js'
import { bindGoalRequests } from './goal-request.js'

export const GOAL_TOOL_NAME = 'async_goal'

const MESSAGES = {
  unavailable: {
    zh: '无法确认本次调用有权继续目标，目标未更改。',
    en: 'Permission to resume the goal could not be verified for this call. The goal was not changed.',
  },
  off: {
    zh: '准备这次重试时，目标继续已关闭。本次请求未获许可，目标未更改。',
    en: 'Goal continuation was off when this retry was prepared. This request was not authorized. The goal was not changed.',
  },
  unknown: {
    zh: '准备这次重试时，无法确认目标继续设置。本次请求未获许可，目标未更改。',
    en: 'The goal continuation setting could not be verified when this retry was prepared. This request was not authorized. The goal was not changed.',
  },
  changed: {
    zh: '目标已被替换或修订；请先用 `get_goal` 查看当前目标，不要重试旧调用。',
    en: 'The goal was replaced or revised; check `get_goal` for the current goal and don’t retry the old call.',
  },
  notPaused: {
    zh: '当前目标不是已暂停状态，不能继续；请先用 `get_goal` 查看状态。',
    en: 'The current goal isn’t paused and can’t be resumed; check `get_goal` first.',
  },
  badArgs: {
    zh: '`expected` 须为包含字符串 `id` 和整数 `revision` 的对象。',
    en: '`expected` must be an object with a string `id` and an integer `revision`.',
  },
  resumed: {
    zh: '已继续同一目标 {id}（修订 {revision}）。',
    en: 'Resumed the same goal {id} (revision {revision}).',
  },
  uncertain: {
    zh: '无法确认目标是否已继续。请先用 `get_goal` 查看原目标的状态，不要重试。',
    en: 'Could not confirm the resume. Check the original goal with `get_goal`; do not retry.',
  },
  exhausted: {
    zh: '目标轮次已用尽，不能继续。',
    en: 'The goal has no rounds left and cannot be resumed.',
  },
  failed: {
    zh: '目标未能继续：{reason}',
    en: 'The goal couldn’t be resumed: {reason}',
  },
}

function message(lang, key, vars = {}) {
  const text = MESSAGES[key][lang === 'zh' ? 'zh' : 'en']
  return text.replace(/\{([^{}]+)\}/g, (whole, name) => (name in vars ? String(vars[name]) : whole))
}

/** Goal-state RPC (`async-tools-goal`). */
export class GoalStateService extends TypertRemoteService {
  constructor(ctx, shared) {
    super(ctx, 'asyncToolsGoal', { namespace: 'async-tools-goal' })
    this.shared = shared
    const instance = this
    try {
      Remote(function () {}, {
        name: 'state',
        private: false,
        static: false,
        addInitializer(fn) { fn.call(instance) },
      })
    } catch {}
  }

  async state() {
    return { state: goalSetting(this.shared) }
  }
}

export function goalSetting(shared) {
  try {
    const value = shared.readGoalSetting()
    if (value === 'on' || value === 'off') return value
  } catch {}
  return 'unknown'
}

export function installGoal(ctx, settingsState, shared) {
  function language() {
    try { return settingsState.get().agentLang === 'zh' ? 'zh' : 'en' } catch { return 'en' }
  }
  const definitions = { en: createGoalTool('en', execute), zh: createGoalTool('zh', execute) }
  const consume = bindGoalRequests(ctx, definitions, () => goalSetting(shared), language)

  function parseExpected(args, lang) {
    const rawExpected = args?.expected
    if (typeof rawExpected !== 'object' || rawExpected === null || Array.isArray(rawExpected)) {
      throw new ToolArgsError([message(lang, 'badArgs')])
    }
    const { id, revision } = rawExpected
    if (Object.keys(rawExpected).length !== 2 || typeof id !== 'string' || id.trim() !== id || id.length === 0 || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
      throw new ToolArgsError([message(lang, 'badArgs')])
    }
    return { id, revision }
  }

  /** Execute the async_goal tool body. */
  async function execute(args, exec) {
    const lang = language()
    let permission
    try { permission = consume(args, exec) } catch {}
    if (!permission?.signal) throw new Error(message(lang, permission?.denial ?? 'unavailable'))
    const { signal } = permission
    const expected = parseExpected(args, lang)
    const agent = exec.agent
    const goals = ctx.goals
    let current
    try { current = goals.get(agent) } catch (error) {
      throw new Error(message(lang, 'failed', { reason: String(error?.message ?? error) }))
    }
    if (current === undefined || current === null || current.id !== expected.id || current.revision !== expected.revision) {
      throw new Error(message(lang, 'changed'))
    }
    if (current.phase !== 'paused') throw new Error(message(lang, 'notPaused'))
    const { roundsStarted, maxGoalRounds } = current
    if (!(roundsStarted < maxGoalRounds)) throw new Error(message(lang, 'exhausted'))
    if (signal.aborted || exec.signal.aborted) throw new Error(message(lang, 'unavailable'))
    let goal
    try {
      goal = goals.resume(agent, expected)
    } catch (error) {
      if (error?.code === 'GOAL_STALE_REVISION' || error?.code === 'GOAL_NOT_FOUND') throw new Error(message(lang, 'changed'))
      throw new Error(message(lang, 'uncertain'), { cause: error })
    }
    if (goal?.id !== expected.id || goal.revision !== expected.revision + 1 ||
        goal.phase !== 'active' || goal.activation !== 'armed' ||
        goal.roundsStarted !== roundsStarted || goal.maxGoalRounds !== maxGoalRounds) throw new Error(message(lang, 'uncertain'))
    return {
      text: message(lang, 'resumed', { id: goal.id, revision: goal.revision }),
      goal: {
        id: goal.id,
        revision: goal.revision,
        phase: goal.phase,
        roundsStarted: goal.roundsStarted,
        maxGoalRounds: goal.maxGoalRounds,
      },
      lang,
    }
  }
}

function createGoalTool(lang, execute) {
  const built = buildToolText('async_goal', { lang })
  return defineTool({
    host: 'independent',
    name: GOAL_TOOL_NAME,
    description: built.description,
    parameters: built.parameters,
    isConcurrencySafe: () => false,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          text: { type: 'string', required: true },
          goal: { type: 'object', additionalProperties: true },
          lang: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value?.text ?? '' }],
    },
    execute,
  })
}
