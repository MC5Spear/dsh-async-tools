import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { fixture } from './_settings-fixture.mjs'
import { hostTestFor } from './_host-gate.mjs'

const test = await hostTestFor('../lib/settings-runtime.js', '@deepseek-ai/dsh-config-editor')
test('an unreadable switch stays unavailable until a successful refresh, not a tool listing', async t => {
  const { ConfigEditor } = await import('@deepseek-ai/dsh-config-editor')
  let unavailable = false, reads = 0, changed = 0
  const configuration = ConfigEditor.prototype.configuration
  t.mock.method(ConfigEditor.prototype, 'configuration', function () {
    reads++
    if (unavailable) throw Error('profile busy')
    return configuration.call(this)
  })
  const f = await fixture(t, { maxResultChars: 4321, agentManageGoal: true }, { uiLang: 'zh' }, undefined, undefined, {
    changed() { if (++changed === 1) throw Error('observer failed') },
  })
  assert.equal(f.runtime.settingsState.get().maxResultChars, 4321)
  assert.equal(f.runtime.readGoalSetting(), 'on')
  f.put('bundle', { maxResultChars: 6789, agentManageGoal: true })
  unavailable = true
  f.ctx.emit('internal/service', 'configEditor', f.ctx.configEditor)
  const atFailure = reads
  const { makeConfigView } = await import('../lib/config-view.js')
  const { createRunTool } = await import('../lib/jobs.js')
  const ctx = { get() {} }
  const config = makeConfigView(ctx, f.runtime.settingsState)
  const tool = createRunTool(ctx, config)
  assert.equal(f.runtime.readGoalSetting(), 'unknown')
  assert.equal((await f.service.state()).goalConfirmed, false)
  unavailable = false
  const agent = { id: 'existing' }
  assert.ok(tool.registry.getAll(agent)[0].description)
  assert.ok(tool.registry.get('async_run', agent).description)
  f.ctx.emit('session/event', {}, { type: 'turn/start' })
  assert.equal(f.runtime.readGoalSetting(), 'unknown')
  assert.equal(f.runtime.settingsState.peek().maxResultChars, 4321)
  assert.equal(reads, atFailure)
  await f.reload()
  assert.equal(f.runtime.settingsState.peek().maxResultChars, 6789)
  assert.equal(f.runtime.readGoalSetting(), 'on')
  assert.equal((await f.service.state()).goalConfirmed, true)
  assert.equal(changed, 2)
})

test('a failed native edit restoring invalid input does not make the transient value a fallback', async t => {
  const f = await fixture(t, {}, { maxResultChars: 3210 })
  f.put('profile', { maxResultChars: -1 })
  await f.reload()
  assert.equal(f.runtime.settingsState.get().maxResultChars, 3210)
  const row = f.runtime.read().entry
  let attempt = false
  f.ctx.on('app-boot/config-reload', () => {
    if (row.options.config.settings.maxResultChars === 6789) {
      attempt = true
      throw Error('late rejection')
    }
  })
  await assert.rejects(f.ctx.configEditor.edit(row, () => ({ settings: { maxResultChars: 6789 } })))
  assert.equal(attempt, true)
  assert.equal(f.stored('profile').maxResultChars, -1)
  const restored = f.runtime.settingsState.read()
  assert.equal(restored.settings.maxResultChars, 3210)
  assert.equal(restored.degraded, true)
  assert.equal(restored.startupIssues.length, 0)
  f.put('profile', { maxResultChars: 5555 })
  await f.reload()
  assert.equal(f.runtime.settingsState.get().maxResultChars, 5555)
})

test('equal invalid values in separate reloads use the latest valid ordinary setting', async t => {
  for (const home of [undefined, { uiLang: 'zh' }]) {
    const f = await fixture(t, {}, { maxResultChars: 3210 }, home)
    for (const [next, expected] of [[-1, 3210], [6789, 6789], [-1, 6789]]) {
      f.put('profile', { maxResultChars: next })
      await f.reload()
      assert.equal(f.runtime.settingsState.peek().maxResultChars, expected)
    }
  }
})

test('a form read or preview ahead of a lower-only reload cannot consume its notification', async t => {
  const f = await fixture(t, {}, { maxResultChars: 3210 }, { uiLang: 'zh' })
  const before = await f.service.state()
  const notices = []
  f.ctx.on('settings/document-updated', (id, revision) => {
    notices.push([id, revision, f.runtime.settingsState.peek().maxResultChars])
  })
  for (const [index, next] of [6789, 4321].entries()) {
    f.put('profile', { maxResultChars: next })
    const cached = f.runtime.view()
    assert.equal(cached.revision, before.revision)
    assert.notEqual(cached.facts.settings.maxResultChars, next)
    // Emulate an eager disk read (e.g. a save precheck), independently of
    // whether the current form implementation uses the cache or reads first.
    const ahead = f.runtime.read()
    assert.equal(ahead.facts.settings.maxResultChars, next)
    const previous = cached.facts.settings.maxResultChars
    assert.equal((await f.service.state()).settings.maxResultChars, previous)
    assert.equal(f.runtime.settingsState.peekState().settings.maxResultChars, previous)
    assert.equal(notices.length, index)
    await f.reload()
    await f.reload()
    assert.equal(notices.length, index + 1)
    assert.deepEqual(notices[index], ['async-tools-host', before.revision, next])
    assert.equal((await f.service.state()).settings.maxResultChars, next)
  }
})

test('a failed preflight has no effect; a later successful load adopts the same settings', async t => {
  const f = await fixture(t, {}, { maxResultChars: 3210 })
  const row = f.runtime.read().entry
  const candidate = { settings: { maxResultChars: 6789, agentManageGoal: true } }
  const off = f.ctx.on('internal/config', (fiber, next) => {
    const result = next()
    if (fiber === row.fiber.ctx.fiber && result.settings.get().maxResultChars === 6789) throw Error('reject trial')
    return result
  }, { prepend: true })
  await assert.rejects(f.ctx.configEditor.edit(row, () => candidate))
  off()
  assert.equal(f.stored('profile').maxResultChars, 3210)
  assert.equal(f.runtime.readGoalSetting(), 'off')
  f.put('profile', candidate.settings)
  await f.reload()
  assert.equal(f.runtime.settingsState.peek().maxResultChars, 6789)
  assert.equal(f.runtime.readGoalSetting(), 'on')
  await f.reload()
  f.put('profile', { maxResultChars: -1 })
  await f.reload()
  assert.equal(f.runtime.settingsState.get().maxResultChars, 6789)
})

test('cache reads have no editor effects and a failed read recovers from the next service notification', async t => {
  const f = await fixture(t, {}, { maxResultChars: 3210 })
  const { ConfigEditor } = await import('@deepseek-ai/dsh-config-editor')
  const lookup = t.mock.method(ConfigEditor.prototype, 'configuration', () => { throw Error('no reader') })
  const cached = f.runtime.view()
  assert.ok(cached.writable && cached.files && cached.layerVersion)
  assert.equal(f.runtime.settingsState.peekState().settings.maxResultChars, 3210)
  assert.equal(lookup.mock.callCount(), 0)
  f.ctx.emit('internal/service', 'configEditor', f.ctx.configEditor)
  assert.equal(f.runtime.view(), undefined)
  assert.equal(f.runtime.ordinaryConfirmed(), false)
  lookup.mock.restore()
  const notices = []
  f.ctx.on('settings/document-updated', () => notices.push(f.runtime.view()?.revision))
  f.ctx.emit('internal/service', 'configEditor', f.ctx.configEditor)
  assert.deepEqual(notices, [cached.revision])
  assert.equal(f.runtime.view().layerVersion, cached.layerVersion)
})

test('an edit from valid input supplies the fallback for a subsequent invalid update', async t => {
  const f = await fixture(t, {}, { maxResultChars: 3210 })
  const row = f.runtime.read().entry
  await f.ctx.configEditor.edit(row, () => ({ settings: { maxResultChars: 6789 } }))
  assert.equal(f.stored('profile').maxResultChars, 6789)
  assert.equal(f.runtime.settingsState.get().maxResultChars, 6789)
  f.put('profile', { maxResultChars: -1 })
  await f.reload()
  const result = f.runtime.settingsState.read()
  assert.equal(result.degraded, true)
  assert.equal(result.settings.maxResultChars, 6789)
  assert.equal(f.runtime.readGoalSetting(), 'off')
})

const goal = 'agentManageGoal'
const clear = { op: 'unset', path: ['settings', goal] }
async function save(f, ...ops) {
  const state = await f.service.state()
  return f.service.save({ expectedRevision: state.revision, expectedLayerVersion: state.layerVersion, ops })
}

test('apply and ACTIVE both see inherited settings before a first task; unchanged reloads do not rebuild', async t => {
  const seen = [], changes = []
  const f = await fixture(t, { minWaitMs: 333 }, { defaultYieldMs: 26543, askTimeoutMs: 43210 }, { uiLang: 'zh' }, undefined, {
    apply(runtime, child) { seen.push([child.fiber.state, runtime.settingsState.peek().minWaitMs]) },
    changed(runtime) { changes.push(runtime.settingsState.get().defaultYieldMs) },
  })
  await f.unmount()
  f.put('profile', { defaultYieldMs: 34567, askTimeoutMs: 54321, agentLang: 'zh' })
  await f.reload()
  assert.deepEqual(seen, [[1, 333], [1, 333]])
  assert.deepEqual(changes, [26543, 34567])
  const { makeConfigView } = await import('../lib/config-view.js')
  const { createRunTool } = await import('../lib/jobs.js')
  const { AskBatchRegistry } = await import('../lib/ask-takeover.js')
  const agent = { id: 'existing', session: { id: 'existing' } }
  const waits = []
  const ctx = { get() {}, workingDirectory: { ensure: () => process.cwd() }, shellEnv: { collect() {} },
    shell: { resolve() {} }, jobs: { start: () => 'work', wait(id, ms) { waits.push(ms); return { id, status: 'running' } } } }
  const run = createRunTool(ctx, makeConfigView(ctx, f.runtime.settingsState))
  const tool = run.registry.getAll(agent)[0]
  assert.match(JSON.stringify([tool.description, tool.parameters]), /34567/)
  await tool.execute({ command: 'echo test', description: 'test' }, { agent, callId: 'first', signal: new AbortController().signal })
  assert.deepEqual(waits, [34567])
  const controller = new AbortController()
  const ask = new AskBatchRegistry({ readSnapshot: f.runtime.settingsState.get, now: () => 1000,
    timer: { timeout: () => () => {} }, emit() {}, agentOf: () => agent })
  const answer = ask.take({ questions: [{ id: 'q', question: 'Question?' }], signal: controller.signal }, agent)
  const rejection = assert.rejects(answer)
  assert.equal([...ask.batches.values()][0].expiresAt, 55321)
  controller.abort()
  await rejection
  const notices = []
  f.ctx.on('settings/document-updated', (id, revision) => notices.push([id, revision]))
  f.put('profile', { defaultYieldMs: 45454, agentLang: 'en' })
  await f.reload()
  await f.reload()
  assert.deepEqual(changes, [26543, 34567, 45454])
  assert.equal(notices.length, 1)
  assert.equal(f.runtime.settingsState.get().defaultYieldMs, 45454)
})

test('startup and successful clear confirm the adopted source, not just the visible row', async t => {
  const f = await fixture(t, {}, { [goal]: true }, { [goal]: false, uiLang: 'zh' })
  const after = await save(f, clear)
  assert.deepEqual(f.stored('home'), { uiLang: 'zh' })
  assert.equal(after.goalConfirmed, true)
  assert.equal(f.runtime.readGoalSetting(), 'on')
  await f.reload()
  assert.equal(f.runtime.readGoalSetting(), 'on')
  const hidden = await fixture(t, { [goal]: true }, { uiLang: 'zh' })
  assert.equal(hidden.runtime.settingsState.get()[goal], true)
  assert.equal(hidden.runtime.readGoalSetting(), 'on')
  const direct = await fixture(t, { [goal]: true }, { [goal]: false })
  assert.equal((await save(direct, clear)).goalConfirmed, true)
  assert.equal(direct.runtime.readGoalSetting(), 'on')
  direct.put('bundle', { [goal]: false, uiLang: 'en' })
  await direct.reload()
  assert.equal(direct.runtime.readGoalSetting(), 'off')
  direct.put('bundle', { [goal]: true, uiLang: 'zh' })
  await direct.reload()
  assert.equal(direct.runtime.readGoalSetting(), 'on')
  assert.equal(direct.runtime.settingsState.get().uiLang, 'zh')
})

test('saving just the HOME language does not copy or overwrite the profile switch', async t => {
  const f = await fixture(t, {}, { [goal]: true }, { uiLang: 'zh' })
  const profile = readFileSync(f.files.profile)
  const after = await save(f, { op: 'set', path: ['settings', 'uiLang'], value: 'en' })
  assert.equal(after.goalConfirmed, true)
  assert.equal(after.sources[goal], 'profile')
  assert.equal(f.runtime.readGoalSetting(), 'on')
  assert.deepEqual(f.stored('home'), { uiLang: 'en' })
  assert.deepEqual(readFileSync(f.files.profile), profile)
})

test('settings reads do not migrate a legacy manifest; unrelated dependencies do not block normal use', async t => {
  const f = await fixture(t, { [goal]: true, maxResultChars: 1250 })
  const path = f.files.manifest
  const original = JSON.parse(readFileSync(path, 'utf8'))
  const { default: { version } } = await import('@deepseek-ai/dsh-app-boot/package.json', { with: { type: 'json' } })
  const oldCua = '@deepseek-ai/dsh-cua-bundle'
  const migrates = version !== '0.3.0-rc.1'
  const initial = await f.service.state()
  assert.equal(initial.writable, true)
  const patch = readFileSync(f.files.profile, 'utf8')
  for (const [manifest, blocked] of [
    [{ ...original, dsh: { profile: { bundles: ['fixture', '@deepseek-ai/dsh-experimental-schedule-bundle'] } } }, true],
    [{ ...original, dependencies: { [oldCua]: '*' } }, migrates],
    [{ ...original, dsh: { profile: { bundles: ['fixture', oldCua] } } }, migrates],
    [{ ...original, dependencies: { '@deepseek-ai/dsh-experimental-schedule-bundle': '*' } }, false],
  ]) {
    const text = JSON.stringify(manifest)
    writeFileSync(path, text)
    if (blocked) {
      // A form left open before the manifest changed must not trigger migration on save.
      const draft = { expectedRevision: initial.revision, expectedLayerVersion: initial.layerVersion,
        ops: [{ op: 'set', path: ['settings', 'maxResultChars'], value: 1300 }] }
      await assert.rejects(f.service.save(draft), { code: 'async-tools/settings-save-failed' })
    }
    // Refresh through the settings service, not the launcher's migrating profile loader.
    f.ctx.emit('internal/service', 'configEditor', f.ctx.configEditor)
    assert.equal((await f.service.state()).writable, !blocked, text)
    assert.equal(f.runtime.settingsState.get().maxResultChars, 1250)
    assert.equal(readFileSync(path, 'utf8'), text)
    assert.equal(readFileSync(f.files.profile, 'utf8'), patch)
  }
})
