import { HarnessError } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { t } from './i18n.js'

export function installGoal(ctx, getConfig) {
  const liveRoot = agent => agent?.session && agent.session.header.origin !== 'subagent'
    && ctx.agents.get(agent.id) === agent

  function definition(lang) {
    return defineTool({
      name: 'async_goal',
      host: 'independent',
      description: t(lang, 'goal.description'),
      parameters: {
        expected: {
          type: 'object',
          required: true,
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            revision: { type: 'integer', required: true },
          },
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_, text) => [{ type: 'text', text }],
      },
      async execute({ expected }, { agent }) {
        const config = getConfig()
        const reject = key => { throw new HarnessError(t(config.agentLang, key), 'ASYNC_GOAL_UNAVAILABLE') }
        if (!config.agentManageGoal) reject('goal.disabled')
        if (!liveRoot(agent) || agent.status !== 'running') reject('goal.caller')
        const goal = ctx.goals.get(agent)
        if (!goal || goal.id !== expected.id || goal.revision !== expected.revision) reject('goal.changed')
        if (goal.phase !== 'paused') reject('goal.phase')
        if (goal.roundsStarted >= goal.maxGoalRounds) reject('goal.limit')
        const resumed = ctx.goals.resume(agent, expected)
        return t(config.agentLang, 'goal.resumed', { revision: resumed.revision })
      },
    })
  }

  // DSH checks definition identity between declaration and execution.
  const definitions = { en: definition('en'), zh: definition('zh') }
  function visible(scope) {
    const config = getConfig()
    if (config.agentManageGoal && liveRoot(scope)) return definitions[config.agentLang]
  }
  ctx.tools.include({
    get: (name, scope) => name === 'async_goal' ? visible(scope) : undefined,
    getAll(scope) {
      const tool = visible(scope)
      return tool ? [tool] : []
    },
  })
}
