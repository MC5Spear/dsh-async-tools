import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { defaults } from '../lib/options.js'

test('a Cordis volatile edit updates the running host without replacing its ask service', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Loader, { baseUrl: import.meta.url }).await()
  ctx.provide('settings', { configure: () => () => {} })
  ctx.provide('agents', { list: () => [], get: () => undefined })
  ctx.provide('jobs', { events: { subscribe() {} } })
  const tools = new Map()
  ctx.provide('tools', {
    include() {},
    register(tool) {
      assert.ok(!tools.has(tool.name))
      tools.set(tool.name, tool)
      return () => tools.delete(tool.name)
    },
  })
  ctx.provide('systemPrompt', { section() {}, getSectionOrder: () => 100 })
  for (const name of ['shell', 'shellEnv', 'workingDirectory']) ctx.provide(name, {})
  const update = async config => {
    const name = new URL('../lib/index.js', import.meta.url).href
    await ctx.loader.root.update([
      { id: 'async-tools-host', name, config },
      { id: 'my-wait', name, config: { toolName: 'async_wait' } },
      { id: 'my-run', name, config: { toolName: 'async_run' } },
    ])
    await ctx.loader.await()
  }
  await update({})
  const service = ctx.get('asyncToolsAsk')
  const host = ctx.get('asyncTools')
  assert.ok(service && host)
  assert.deepEqual(host.getConfig(), defaults)
  assert.match(tools.get('async_run').description, /Run a/)
  assert.match(tools.get('async_wait').description, /Check jobs/)
  const watch = service.watch('session', new AbortController().signal)
  assert.equal((await watch.next()).value.uiLang, 'auto')
  const edits = {
    uiLang: 'en', agentLang: 'zh', maxWaitSec: 8, defaultYieldSec: 2,
    askTakeover: { mode: 'perPreset', presets: ['custom'] },
    tokenOptimization: { mode: 'perPreset', presets: { lab: { mode: 'custom', items: ['checkKeyFact'] } } },
    agentManageGoal: true,
  }
  await update(edits)
  assert.deepEqual(host.getConfig(), { ...defaults, ...edits })
  assert.match(tools.get('async_run').description, /运行/)
  assert.match(tools.get('async_wait').description, /检查作业/)
  const changed = await watch.next()
  assert.equal(changed.done, false, 'the original subscription survived the edit')
  assert.equal(changed.value.uiLang, 'en')
  await watch.return()
  await update({})
  assert.deepEqual(host.getConfig(), defaults)
})
