import assert from 'node:assert/strict'
import test from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import { GoalService } from '@deepseek-ai/dsh-goal'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { installGoal } from '../lib/goal-tool.js'

const expected = { id: 'training', revision: 2 }

function fixture() {
  const config = { agentLang: 'en', agentManageGoal: false }
  const root = { id: 'root', status: 'running', session: { header: { origin: 'user' } } }
  const child = { id: 'child', status: 'running', session: { header: { origin: 'subagent' } } }
  const live = new Map([[root.id, root], [child.id, child]])
  const tools = new NativeToolRegistry()
  const resumed = []
  const goals = {
    current: { ...expected, phase: 'paused', maxGoalRounds: 3, roundsStarted: 2 },
    get: agent => agent === root ? goals.current : undefined,
    resume(agent, ref) {
      resumed.push({ agent, ref })
      return Object.assign(goals.current, { phase: 'active', revision: ref.revision + 1 })
    },
  }
  installGoal({ tools, agents: live, goals }, () => config)
  return { config, root, child, tools, goals, live, resumed }
}

test('host registry exposes async_goal only to live roots while enabled', async () => {
  const { config, root, child, tools, resumed } = fixture()
  assert.equal(tools.get('async_goal', root), undefined)
  config.agentManageGoal = true
  const tool = tools.get('async_goal', root)
  assert.equal(tools.getAll(root)[0], tool)
  assert.equal(tools.getAll(child).length, 0)
  assert.equal(tools.getAll().length, 0)
  assert.equal(tools.get('async_goal', { ...root }), undefined)
  config.agentLang = 'zh'
  assert.match(tools.get('async_goal', root).description, /已暂停/)
  config.agentManageGoal = false
  assert.deepEqual(tools.getAll(root), [])
  await assert.rejects(tool.execute({ expected }, { agent: root }), /未允许/)
  assert.deepEqual(resumed, [])
})

test('DSH goal service resumes the exact paused revision without editing the goal', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const events = []
  const session = {
    id: 'root', header: { origin: 'user' },
    get seq() { return events.length },
    append(type, data) {
      const event = { type, data, seq: this.seq }
      events.push(event)
      ctx.emit('session/event', session, event)
      return event
    },
  }
  const agent = { id: session.id, session, status: 'running' }
  ctx.provide('agents', new Map([[agent.id, agent]]))
  ctx.provide('tools', new NativeToolRegistry())
  ctx.provide('sessionProjections', {
    register: def => ({ stateOf: () => events.reduce(def.apply, def.init()) }),
  })
  const goals = new GoalService(ctx)
  await goals[Service.init]()
  const created = goals.create(agent, { objective: 'build', maxGoalRounds: 4 })
  const paused = goals.pause(agent, created)
  installGoal(ctx, () => ({ agentManageGoal: true, agentLang: 'en' }))
  const tool = ctx.tools.get('async_goal', agent)
  const args = { expected: { id: paused.id, revision: paused.revision } }
  assert.match(await tool.execute(args, { agent }), /revision 3/)
  const active = goals.get(agent)
  assert.equal(active.phase, 'active')
  assert.equal(active.activation, 'armed')
  assert.equal(active.objective, paused.objective)
  assert.equal(active.maxGoalRounds, paused.maxGoalRounds)
  assert.equal(active.roundsStarted, paused.roundsStarted)
  await assert.rejects(tool.execute(args, { agent }), /changed/)
  assert.deepEqual(events.map(event => event.data.operation), ['create', 'pause', 'resume'])
})

test('execution rechecks the live caller, goal state, revision and remaining rounds', async () => {
  const { config, root, child, tools, goals, live, resumed } = fixture()
  config.agentManageGoal = true
  const tool = tools.get('async_goal', root)
  const call = agent => tool.execute({ expected }, { agent })
  for (const agent of [undefined, child, { ...root }]) await assert.rejects(call(agent), /top-level/)
  root.status = 'idle'
  await assert.rejects(call(root), /top-level/)
  root.status = 'running'
  await assert.rejects(tool.execute({ expected: { ...expected, objective: 'edit' } }, { agent: root }))
  await assert.rejects(tool.execute({ expected: { id: 'training' } }, { agent: root }))
  const paused = goals.current
  for (const change of [{ id: 'other' }, { revision: 1 }, { phase: 'blocked' }, { phase: 'active' },
    { phase: 'complete' }, { roundsStarted: 3 }, { roundsStarted: 4 }]) {
    goals.current = { ...paused, ...change }
    await assert.rejects(call(root), { code: 'ASYNC_GOAL_UNAVAILABLE' })
  }
  goals.current = undefined
  await assert.rejects(call(root), /missing/)
  goals.current = paused
  live.delete(root.id)
  await assert.rejects(call(root), /top-level/)
  assert.deepEqual(resumed, [])
})
