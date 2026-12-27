import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import { installGuidance } from '../lib/guidance.js'
import { defaults, guidanceItems } from '../lib/options.js'
import { hasTool, presetId } from '../lib/presets.js'
import { t } from '../lib/i18n.js'

function register(ctx, name) {
  return ctx.tools.register(defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: () => [] },
    execute: async () => '',
  }))
}

// Use the host's scoped registrations, restrictions, native catalog and prompt assembly.
// A live roster is enough here. No model calls or session persistence are needed.
async function fixture(test) {
  const root = new Context()
  test.after(() => root.fiber.dispose())
  const agents = []
  root.provide('sessionProjections', { register: async () => ({}) })
  root.provide('agents', { list: () => agents })
  root.provide('agentPresets', { composedPreset: ctx => scopeParentOf(scopeOf(ctx)).id })
  await root.plugin(SystemPrompt, {})
  await root.plugin(Tools, {})
  await root.plugin(NativeRegistry, {})
  const own = await root.inject(['tools', 'systemPrompt', 'agents'], () => {})
  const ctx = own.ctx
  const config = { ...defaults }
  const preset = id => {
    const key = { id }
    const { ctx: owner } = createScope(ctx, key)
    for (const name of ['job_kill', 'job_output', 'wait_agent']) register(owner, name)
    owner.systemPrompt.section({ name: 'tool:jobs', order: 1600, text: 'Read with job_output.' })
    return { key, owner }
  }
  const create = async ({ key }) => {
    const agent = { session: { header: { agentPreset: 'initial' } } }
    const scope = createScope(ctx, agent)
    agent.ctx = scope.ctx
    const binding = bindScopeParent(agent, key)
    agents.push(agent)
    await ctx.serial('agent/created', { agent })
    return {
      agent,
      select: preset => {
        binding.rebind(preset.key)
        ctx.emit('tools/change')
      },
      async dispose() {
        await scope.dispose()
        agents.splice(agents.indexOf(agent), 1)
        ctx.emit('agent/disposed', { agent })
      },
      async read() {
        const { tools, sections } = await ctx.systemPrompt.assemble({ scope: agent, agent })
        return {
          tools: tools.map(tool => tool.name).sort(),
          text: Object.fromEntries(sections.map(section => [section.name, section.text])),
        }
      },
    }
  }
  return { preset, create, config, install: () => ctx.plugin(child => installGuidance(child, () => config)) }
}

test('custom preset adopts each tool independently and restores the host on unload', async test => {
  const { preset, create, install } = await fixture(test)
  const custom = preset('my-lab')
  const standard = preset('standard')
  register(custom.owner, 'async_run')
  const existing = await create(custom)
  const guidance = await install()
  assert.equal(presetId(existing.agent), 'my-lab')
  const runOnly = await existing.read()
  assert.match(runOnly.text['async-tools:run'], /async_run/)
  assert.match(runOnly.text['tool:jobs'], /job_output/)
  const unmount = register(custom.owner, 'async_wait')
  assert.equal(hasTool(existing.agent, 'async_wait'), true)
  const both = await existing.read()
  assert.deepEqual(both.tools, ['async_run', 'async_wait', 'job_kill'])
  assert.match(both.text['tool:jobs'], /async_wait/)
  assert.doesNotMatch(both.text['tool:jobs'], /job_output/)
  const blank = await create(standard)
  assert.deepEqual((await blank.read()).tools, ['job_kill', 'job_output', 'wait_agent'])
  blank.select(custom)
  assert.deepEqual(await blank.read(), both)
  blank.select(standard)
  assert.match((await blank.read()).text['tool:jobs'], /job_output/)
  unmount()
  assert.deepEqual(await existing.read(), runOnly)
  register(custom.owner, 'async_wait')
  await guidance.dispose()
  const restored = await existing.read()
  assert.match(restored.text['tool:jobs'], /job_output/)
  assert.ok(restored.tools.includes('wait_agent'))
})

test('wait-only preset overrides the jobs prompt for each new agent', async test => {
  const { preset, create, config, install } = await fixture(test)
  const custom = preset('wait-only')
  register(custom.owner, 'async_wait')
  await install()
  const first = await create(custom)
  const second = await create(custom)
  await first.dispose()
  config.agentLang = 'zh'
  const { tools, text } = await second.read()
  assert.deepEqual(tools, ['async_wait', 'job_kill'])
  assert.equal(text['tool:jobs'], t('zh', 'guide.wait'))
  assert.equal(text['async-tools:run'], '')
})

test('work hints follow live settings and composed preset without changing tools', async test => {
  const { preset, create, config, install } = await fixture(test)
  await install()
  const standard = await create(preset('standard'))
  const review = await create(preset('review'))
  const before = await review.read()
  assert.equal(before.text['async-tools:work'], '')
  config.tokenOptimization = { mode: 'perPreset', presets: {
    standard: { mode: 'all' }, review: { mode: 'custom', items: [] },
  } }
  assert.equal((await review.read()).text['async-tools:work'], '')
  assert.equal((await standard.read()).text['async-tools:work'].split('\n').length, guidanceItems.length)
  const english = (await standard.read()).text['async-tools:work']
  assert.match(english, /When available, prefer search and read tools/)
  assert.match(english, /When delegating to subagents/)
  config.agentLang = 'zh'
  const chinese = (await standard.read()).text['async-tools:work']
  assert.match(chinese, /有搜索和读取工具时/)
  assert.match(chinese, /向子代理委派任务时/)
  config.tokenOptimization.presets.review.items = ['inspectFiles', 'stayInScope']
  const custom = await review.read()
  assert.equal(custom.text['async-tools:work'], [t('zh', 'guide.inspectFiles'), t('zh', 'guide.stayInScope')].join('\n'))
  config.tokenOptimization.presets = { standard: config.tokenOptimization.presets.review }
  assert.equal((await review.read()).text['async-tools:work'], '')
  assert.equal((await standard.read()).text['async-tools:work'], custom.text['async-tools:work'])
  config.tokenOptimization.presets = {}
  assert.equal((await standard.read()).text['async-tools:work'], '')
  config.tokenOptimization = { mode: 'all', presets: {} }
  assert.equal((await review.read()).text['async-tools:work'], (await standard.read()).text['async-tools:work'])
  assert.deepEqual((await review.read()).tools, before.tools)
  config.tokenOptimization = defaults.tokenOptimization
  assert.deepEqual(await review.read(), before)
})
