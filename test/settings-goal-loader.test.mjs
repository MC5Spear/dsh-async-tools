import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { hostTestFor } from './_host-gate.mjs'
import { mountPackage, startup } from './_settings-fixture.mjs'

const test = await hostTestFor('../lib/index.js', '@deepseek-ai/dsh-agent-default-model')
const host = 'async-tools-host', model = 'agent-default-model', goal = 'agentManageGoal'
const primary = { provider: 'offline', model: 'primary' }
const secondary = { provider: 'offline', model: 'secondary', reasoningEffort: 'high' }
const write = (path, value) => writeFileSync(path, JSON.stringify(value))
const override = settings => ({ id: host, config: { settings } })
const edit = (state, key, value) => ({ expectedRevision: state.revision, expectedLayerVersion: state.layerVersion,
  ops: [{ op: 'set', path: ['settings', key], value }] })
const split = { lower: true, upper: { uiLang: 'zh' } }

async function profile(t, { lower, upper, manager = false, beforeBoot } = {}) {
  const app = await import('@deepseek-ai/dsh-app-boot')
  const { SessionDataService, ArraySessionData } = await import('@deepseek-ai/dsh-session-data')
  const { checkSessionLog } = await import('@deepseek-ai/dsh-session')
  class Memory extends SessionDataService {
    async createData(header, options) {
      return new ArraySessionData(checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'restore'), this)
    }
  }
  const root = resolve(process.env.DSAT_TEST_ROOT ?? '.local/runtime/dev-roles')
  mkdirSync(root, { recursive: true })
  const home = mkdtempSync(join(root, 'goal-loader-'))
  const dir = join(home, 'profiles/web'), pkg = mountPackage(t, dir)
  let ctx
  t.after(async () => { await ctx?.fiber.dispose(); rmSync(home, { recursive: true, force: true }) })
  const bundles = ['kernel', pkg], kernel = join(dir, 'node_modules/kernel')
  const path = join(dir, 'cordis.patch.yml'), shared = join(home, 'cordis.patch.yml')
  const info = { dir, home, cwd: home, patchPath: path, startedBundles: bundles, overlayPaths: [],
    installAnchor: join(process.env.DSAT_HOST_MODULES, '@deepseek-ai/dsh/package.json') }
  mkdirSync(kernel)
  const rows = ['session-store', 'session-projection', 'system-prompt', 'llm', 'tools', 'tool-registry-native',
    'agent', 'llm-retry', 'agent-loop', 'goal', 'agent-preset-registry', 'config-editor', 'settings', model]
  if (manager) rows.push('working-directory', 'token-meter', 'subagent', 'skill', 'commands', 'user-questions', 'jobs-local', 'shell-env')
  const insert = rows.map(id => ({ id, name: `@deepseek-ai/dsh-${id}`, ...(id === model ? { config: primary } : {}) }))
  // A custom preset gets its native goal tools from its own scope, never from this package.
  const reader = { id: 'tool-goal', name: '@deepseek-ai/dsh-tool-goal' }
  if (manager) insert.push({ id: 'preset-direct', name: '@deepseek-ai/dsh-agent-preset', config: { id: 'direct', plugins: [reader] } })
  else insert.push(reader)
  write(join(kernel, 'package.json'), { name: 'kernel', version: '1.0.0', dsh: { bundle: { patch: './rows.yml' } } })
  write(join(kernel, 'rows.yml'), [{ insert }])
  write(join(dir, 'package.json'), { name: 'web', dsh: { profile: { bundles } } })
  write(join(dir, 'cordis.yml'), [])
  write(path, lower === undefined ? [] : [override({ [goal]: lower })])
  if (upper) write(shared, [override(upper)])
  beforeBoot?.(info)
  const ready = startup()
  const patches = () => app.readProfilePatches('dsh', info)
  ctx = await app.boot('dsh', join(dir, 'cordis.yml'), patches(), async root => {
    // Register HMR before profileContext to keep automatic file watches out of these tests.
    if (manager) {
      await setupPresets(t, root, info)
      const { default: Timer } = await import('@deepseek-ai/cordis-plugin-timer')
      const { default: Hmr } = await import('@deepseek-ai/dsh-hmr')
      await root.plugin(Timer)
      await root.plugin(Hmr, { base: '.', root: [] })
      assert.ok(root.get('hmr'))
    }
    root.provide('profileContext', info)
    root.provide('appReady', ready.service)
    if (manager) {
      const { PluginManager } = await import('@deepseek-ai/dsh-plugin-manager')
      await root.plugin(PluginManager, {})
    }
    await root.plugin(Memory)
  })
  ready.commit()
  const row = id => ctx.configEditor.entries().find(entry => entry.options.id === id)
  const state = async () => (await ctx.asyncToolsGoal.state()).state
  const save = async (key, value) => ctx.asyncToolsSettings.save(edit(await ctx.asyncToolsSettings.state(), key, value))
  const toggle = async enabled => {
    const result = await ctx.pluginManager.setBundleEnabled(pkg, enabled)
    assert.equal(result.application, 'applied', JSON.stringify(result))
    assert.equal(result.changed, true)
  }
  return { ctx, row, path, shared, get service() { return ctx.asyncToolsSettings }, save, state, toggle,
    reload: () => app.reconcileProfilePatches(ctx, patches(), 'dsh'), records: (file = path) => app.loadOptionalPatches('dsh', file) }
}

// Only the model transport is scripted. The Agent loop obtains the current
// revision from get_goal and dispatches async_goal against that same session.
// No round driver: an authorized call must leave the actual goal active and armed.
async function originalSession({ ctx }, preset) {
  const { LlmAdapter, createUserMessage } = await import('@deepseek-ai/dsh-llm')
  let sent, ref, duringResume, serial = 0
  class Offline extends LlmAdapter {
    async resolveModel(provider, model) {
      const info = await super.resolveModel(provider, model)
      if (model === secondary.model) info.reasoning = { efforts: [{ id: 'high', name: 'High' }] }
      return info
    }
    async *stream({ tools, messages, sessionId, model, reasoningEffort }) {
      const context = messages.findLast(m => m.source?.kind === 'runtime-context')
      sent.push({ sessionId, model, reasoningEffort, wait: tools.some(t => t.name === 'async_wait'),
        reader: tools.some(t => t.name === 'get_goal'), resume: tools.some(t => t.name === 'async_goal'),
        guidance: context?.content.some(c => c.text?.includes('`async_goal`')) ?? false })
      const name = [null, 'get_goal', 'async_goal'][sent.length]
      if (name === 'async_goal') {
        const { id, revision } = JSON.parse(messages.findLast(m => m.role === 'tool').content[0].text).goal
        ref = { id, revision }
        await duringResume?.()
      }
      const block = name ? { type: 'tool-call', id: `call-${++serial}`, name,
        arguments: JSON.stringify(name === 'async_goal' ? { expected: ref } : {}) } : { type: 'text', text: 'done' }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield name ? { type: 'tool-call-delta', index: 0, name, id: block.id, argumentsDelta: block.arguments }
        : { type: 'text-delta', index: 0, text: block.text }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'finish', reason: { kind: name ? 'tool-calls' : 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['offline'], new Offline())
  // Sessions share the transport, not the goal. Send one turn at a time.
  async function open(sessionId, selected = preset) {
    const handle = await ctx.agents.create({ sessionId, meta: { cwd: ctx.profileContext.home },
      agentOptions: ctx.agentDefaultModel.currentSelection() })
    const { agent } = handle
    if (selected) assert.equal(await ctx.agentPresets.select(agent, selected), selected)
    const goals = ctx.goals
    let paused = goals.pause(agent, goals.create(agent, { objective: 'original goal', maxGoalRounds: 4 }))
    async function request(enabled, selection = primary, during) {
      duringResume = during
      assert.deepEqual(goals.get(agent), paused)
      sent = []
      ref = undefined
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'check paused goal' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      assert.deepEqual(ref, { id: paused.id, revision: paused.revision })
      assert.deepEqual(sent.slice(0, 2), Array(2).fill({ sessionId, model: selection.model, reasoningEffort: selection.reasoningEffort,
        wait: selected === 'dsh-async' || selected === 'dsh-async-create', reader: true, resume: enabled, guidance: enabled }))
      const next = goals.get(agent)
      if (!enabled) return assert.deepEqual(next, paused)
      assert.equal(next.id, paused.id)
      assert.equal(next.revision, paused.revision + 1)
      assert.equal(next.phase, 'active')
      assert.equal(next.activation, 'armed')
      assert.equal(next.roundsStarted, paused.roundsStarted)
      assert.equal(next.maxGoalRounds, paused.maxGoalRounds)
      paused = goals.pause(agent, next)
    }
    return { agent, request, open, dispose: () => handle.dispose() }
  }
  return open('original')
}

async function setupPresets(t, root, info) {
  const { registerHooks, createRequire } = await import('node:module')
  const { pathToFileURL } = await import('node:url')
  // The skill directory expression uses createRequire(profile).resolve(). Resolve
  // that one manifest through the checked installation, not a profile copy.
  const name = '@deepseek-ai/dsh-agent-preset/package.json'
  const manifest = createRequire(info.installAnchor).resolve(name)
  const profile = pathToFileURL(info.dir + '/').href
  const hook = registerHooks({ resolve(id, context, next) {
    return next(id === name && context.parentURL === profile ? manifest : id, context)
  } })
  t.after(() => hook.deregister())
  const denied = () => { throw Error('unexpected execution') }
  // Keep instruction and skill discovery inside the synthetic workspace.
  mkdirSync(join(info.home, '.git'))
  for (const key of ['DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_BUNDLED_SKILL_DIR']) {
    const prior = process.env[key]
    process.env[key] = key === 'DSH_HOME' ? info.home : join(info.home, key)
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  const inactive = {
    fs: { sandboxMode: 'read-only', resolve: path => path, processPath: path => path, listDir: () => [],
      stat: path => path === info.home || path === join(info.home, '.git') ? { type: 'directory' } : undefined },
    subprocess: { spawn: denied }, shell: { program: { dialect: 'pwsh' }, sandboxMode: 'read-only', run: denied },
    sandboxPolicy: { resolve: denied }, ptcRuntime: { language: 'typescript', run: denied },
    web: { searchReady: async () => false, fetchReady: async () => false, search: denied, fetch: denied },
    cordisInspect: { query: denied },
  }
  for (const [key, service] of Object.entries(inactive)) root.provide(key, service)
}

test('select another model, enable goal continuation and return to the inherited model', async t => {
  const f = await profile(t)
  const { agent, request } = await originalSession(f)
  const select = async choice => {
    agent.model.select(choice)
    await f.ctx.agentDefaultModel.saveSelection(choice)
    assert.deepEqual(f.ctx.agentDefaultModel.currentSelection(), choice)
  }
  await request(false)
  await select(secondary)
  const before = await f.save(goal, true)
  await request(true, secondary)
  assert.deepEqual(f.records().map(r => r.id), [model, host])
  const original = f.records()[1]
  await select(primary)
  await request(true)
  const page = await f.service.state()
  assert.equal(page.goalConfirmed, true)
  assert.equal(page.sources[goal], 'profile')
  assert.notEqual(page.layerVersion, before.layerVersion)
  await assert.rejects(f.service.save(edit(before, goal, false)), { code: 'async-tools/settings-conflict' })
  assert.deepEqual(f.records(), [original])
  await request(true, primary, () => f.save(goal, false))
  await request(false)
  await f.save(goal, true)
  await request(true)
})

test('HOME language and lower profile goal settings take effect independently on startup and reload', async t => {
  const f = await profile(t, split)
  const { request } = await originalSession(f)
  await request(true)
  const page = await f.service.state()
  assert.equal(page.sources[goal], 'profile')
  assert.equal(page.sources.uiLang, 'home')
  assert.equal(page.settings.uiLang, 'zh')
  assert.equal(page.goalConfirmed, true)
  assert.deepEqual(f.records(), [override({ [goal]: true })])
  const home = readFileSync(f.shared)
  for (const on of [false, true]) {
    write(f.path, [override({ [goal]: on })])
    await request(!on)
    await f.reload()
    await request(on)
    assert.equal(await f.state(), on ? 'on' : 'off')
    assert.deepEqual(readFileSync(f.shared), home)
  }
  write(f.shared, [override({ uiLang: 'en' })])
  await f.reload()
  await request(true)
  assert.equal((await f.service.state()).settings.uiLang, 'en')
})

test('preview, schema validation and a pending file write cannot turn on the current request', async t => {
  const f = await profile(t, { lower: false })
  const { request } = await originalSession(f)
  const draft = edit(await f.service.state(), goal, true)
  assert.equal((await f.service.preview(draft)).settings[goal], true)
  f.row(host).fiber.resolveConfig({ settings: { [goal]: true } })
  await request(false)
  // Inspect after the native editor writes the file but before the Loader adopts it.
  const { ConfigEditor } = await import('@deepseek-ai/dsh-config-editor')
  const reconcile = ConfigEditor.prototype.reconcile
  let observed = false
  const hook = t.mock.method(ConfigEditor.prototype, 'reconcile', async function (patches, required) {
    if (required?.includes(host)) {
      assert.equal(f.records()[0].config.settings[goal], true)
      await request(false)
      observed = true
    }
    return reconcile.call(this, patches, required)
  })
  try { await f.service.save(draft) } finally { hook.mock.restore() }
  assert.ok(observed)
  await request(true)
})

test('invalid settings cannot continue a goal from the last valid value; repair restores normal use', async t => {
  const f = await profile(t, { lower: true })
  const { request } = await originalSession(f)
  await request(true)
  for (const damaged of [{ [goal]: 'true' }, 'broken']) {
    write(f.path, [override(damaged)])
    await f.reload()
    await request(false)
    assert.equal(await f.state(), 'unknown')
    assert.equal((await f.service.state()).goalConfirmed, false)
    write(f.path, [override({ [goal]: true })])
    await f.reload()
    await request(true)
  }
})

test('a later reload error does not undo a setting already adopted by this plugin', async t => {
  const f = await profile(t, { lower: false })
  const { request } = await originalSession(f)
  await request(false)
  write(f.path, [override({ [goal]: true })])
  const failure = Error('another listener failed')
  const off = f.ctx.on('app-boot/config-reload', () => { throw failure })
  try {
    await assert.rejects(f.reload(), error => error instanceof AggregateError && error.errors.includes(failure))
  } finally { off() }
  assert.equal(f.row(host).fiber.effectiveConfig.settings.get()[goal], true)
  await request(true)
  assert.equal(await f.state(), 'on')
})

test('whole bundle: a custom preset without async tools follows the active settings after each remount', async t => {
  const f = await profile(t, { ...split, manager: true })
  const { request } = await originalSession(f, 'direct')
  await request(true)
  const files = () => [f.path, f.shared].map(file => readFileSync(file))
  const before = files()
  await f.toggle(false)
  await request(false)
  await f.toggle(true)
  await request(true)
  assert.deepEqual(files(), before)
  assert.equal((await f.service.state()).sources[goal], 'profile')
  const entry = f.row(host).id
  for (const enabled of [false, true]) {
    const result = await f.ctx.pluginManager.setPluginEnabled(entry, enabled)
    assert.equal(result.application, 'applied', JSON.stringify(result))
    assert.equal(result.changed, true)
    await request(enabled)
  }
  await f.toggle(false)
  write(f.path, [override({ [goal]: false })])
  await f.toggle(true)
  await request(false)
  assert.equal(await f.state(), 'off')
})

test('whole bundle: an unrelated compatibility record cannot disable the original goal', async t => {
  const { PROFILE_COMPATIBILITY_FILENAME } = await import('@deepseek-ai/dsh-app-boot')
  const history = { 'uninstalled-fixture@1.0.0': ['0.2.2-rc.5'] }
  const f = await profile(t, { lower: true, manager: true, beforeBoot({ dir }) {
    write(join(dir, PROFILE_COMPATIBILITY_FILENAME), history)
  } })
  const { request } = await originalSession(f, 'dsh-async')
  assert.deepEqual(f.ctx.pluginManager.listVersionExemptions(), { exemptions: history, warnings: [] })
  await request(true)
  await f.toggle(false)
  await f.toggle(true)
  await request(true)
  assert.deepEqual(f.ctx.pluginManager.listVersionExemptions(), { exemptions: history, warnings: [] })
})

for (const first of ['dsh-async-create', 'dsh-async']) test(`whole bundle: both sessions live, ${first} used first`, async t => {
  const f = await profile(t, { lower: true, manager: true })
  const original = await originalSession(f, first)
  await original.request(true)
  const second = await original.open('second', first === 'dsh-async' ? 'dsh-async-create' : 'dsh-async')
  await second.request(true)
  const [active, retired] = first === 'dsh-async' ? [original, second] : [second, original]
  const id = 'preset-dsh-async-create'
  const result = await f.ctx.pluginManager.setPluginEnabled(f.row(id).id, false)
  assert.equal(result.application, 'applied', JSON.stringify(result))
  assert.equal(result.changed, true)
  await active.request(true)
  const patch = readFileSync(f.path)
  await f.toggle(false)
  await active.request(false)
  await f.toggle(true)
  assert.equal(f.ctx.agentPresets.composedPreset(retired.agent.ctx), 'dsh-async-create')
  assert.equal(f.row(id).disabled, true)
  assert.deepEqual(readFileSync(f.path), patch)
  await active.request(true)
  await retired.dispose()
  await active.dispose()
  for (const preset of ['dsh-async', 'dsh-async-create']) {
    const versions = f.ctx.agentPresets.inspectCompositions().filter(row => row.id === preset)
    assert.equal(versions.length, preset === 'dsh-async' ? 1 : 0)
  }
})
