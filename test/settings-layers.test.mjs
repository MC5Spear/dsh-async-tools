import assert from 'node:assert/strict'
import { fixture } from './_settings-fixture.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { hostTestFor } from './_host-gate.mjs'

const test = await hostTestFor('../lib/settings-runtime.js', '@deepseek-ai/dsh-config-editor')
test('browser descriptor argument names reach preview and save through the host gateway', async t => {
  const { TypertGatewayService } = await import('@deepseek-ai/dsh-api-gateway')
  const { RemoteAccessService } = await import('@deepseek-ai/dsh-api-remote-access')
  const { ctx } = await fixture(t, {}, { uiLang: 'zh' })
  ctx.provide('typert', { local: { get() {}, hasSeen: () => false }, lookups: { definitions: () => [] }, resources: { entries: () => [] } })
  const gateway = new TypertGatewayService(ctx, {})
  new RemoteAccessService(ctx)
  let descriptors
  const load = ({factory}) => { descriptors = factory(() => ({})) }
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  runInNewContext(source.replace('return module.exports; } });','return ASK_REMOTE.descriptors; } });'), { window: { __ModuleLoader__: { load } } })
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const invoke = (method, input) => {
    const descriptor = descriptors.find(d => d.namespace === 'async-tools-settings' && d.method === method)
    const args = Object.fromEntries(descriptor.parameters.map(p => [p.wire, input]))
    return gateway.invoke({ namespace: descriptor.namespace, method, peer, args })
  }
  const before = await invoke('state')
  assert.equal(before.settings.uiLang, 'zh')
  const edit = request(before, set('uiLang', 'en'))
  assert.equal((await invoke('preview', edit)).settings.uiLang, 'en')
  assert.equal((await invoke('state')).settings.uiLang, 'zh')
  await invoke('save', edit)
  assert.equal((await invoke('state')).settings.uiLang, 'en')
})

test('a fresh mount uses the current switch, including an explicit off or no override', async t => {
  const f = await fixture(t, {}, { [goal]: true })
  for (const value of [false, true, undefined]) {
    await f.unmount()
    f.put('profile', value === undefined ? undefined : { [goal]: value })
    await f.reload()
    assert.equal(f.runtime.readGoalSetting(), value ? 'on' : 'off')
    assert.equal((await f.service.state()).goalConfirmed, true)
  }
})

test('hot activation uses its published ordinary settings and not another activation’s history', async t => {
  const fields = {
    boundPresets: ['custom'], askTakeover: true, uiLang: 'zh', agentLang: 'zh', maxResultChars: 5678,
    guidanceAndTools: { enabled: true, presets: { custom: { guidance: [], tools: {
      schedule: 'all', asyncWorkflow: true, workflow: false, pluginManager: true, pluginMarket: false, cordisInspect: false,
    } } } },
  }
  const f = await fixture(t, {}, fields)
  await f.unmount()
  await f.reload()
  const state = await f.service.state()
  assert.equal(state.ordinaryConfirmed, true)
  assert.equal(state.goalConfirmed, true)
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(state.settings[key], value)
  await f.unmount()
  f.put('profile', { ...fields, boundPresets: [], askTakeover: false })
  await f.reload()
  assert.deepEqual(f.runtime.settingsState.get().boundPresets, [])
  assert.equal(f.runtime.settingsState.get().askTakeover, false)
})

test('an invalid language does not disable a valid switch or discard inherited settings', async t => {
  const f = await fixture(t, { boundPresets: [], askTakeover: true }, { [goal]: false, uiLang: 'zh' })
  const before = await f.service.state()
  assert.equal(f.runtime.readGoalSetting(), 'off')
  assert.deepEqual(before.settings.boundPresets, [])
  assert.equal(before.settings.askTakeover, true)
  f.put('profile', { [goal]: true, uiLang: 'bad' })
  await f.reload()
  assert.equal(f.runtime.readGoalSetting(), 'on')
  assert.equal((await f.service.state()).goalConfirmed, true)
  assert.equal(f.runtime.settingsState.get().uiLang, 'zh')
  assert.deepEqual(f.runtime.settingsState.get().boundPresets, [])
  await f.unmount()
  f.put('profile', { [goal]: true, uiLang: 'en' })
  await f.reload()
  const hot = await f.service.state()
  assert.equal(hot.confirmed, true)
  assert.equal(hot.ordinaryConfirmed, true)
  assert.equal(hot.settings.askTakeover, true)
  assert.equal(hot.settings.uiLang, 'en')
  assert.equal(hot.goalConfirmed, true)
  assert.equal(f.runtime.readGoalSetting(), 'on')
})

test('editor rejects during preflight without changing the existing permission', async t => {
  const f = await fixture(t, {}, { [goal]: true })
  const owner = f.runtime.read().entry.fiber.ctx.fiber
  f.ctx.on('internal/config', (fiber, next) => {
    const parsed = next()
    if (fiber === owner && parsed.settings.get().uiLang === 'zh') throw Error('preflight refused')
    return parsed
  }, { prepend: true })
  await assert.rejects(f.service.save(request(await f.service.state(), set('uiLang', 'zh'))), { code: 'async-tools/settings-save-failed' })
  assert.equal(f.runtime.readGoalSetting(), 'on')
  assert.deepEqual(f.stored('profile'), { [goal]: true })
})

test('a failed save and failed restore before adoption leave the running switch unchanged', async t => {
  const { ConfigEditor } = await import('@deepseek-ai/dsh-config-editor')
  const f = await fixture(t, {}, { [goal]: false })
  const start = await f.service.state()
  const bytes = readFileSync(f.files.profile)
  const seen = []
  const reconcile = ConfigEditor.prototype.reconcile
  t.mock.method(ConfigEditor.prototype, 'reconcile', async function (...args) {
    seen.push([f.stored('profile')[goal], f.runtime.readGoalSetting()])
    if (seen.length > 1) throw Error('reject before publication')
    return reconcile.apply(this, args)
  })
  await assert.rejects(f.service.save(request(start, set(goal, true))), { code: 'async-tools/settings-save-failed' })
  assert.deepEqual(seen, [[false, 'off'], [true, 'off'], [false, 'off']])
  assert.deepEqual(readFileSync(f.files.profile), bytes)
  assert.equal(f.runtime.readGoalSetting(), 'off')
  assert.equal((await f.service.state()).settings[goal], false)
})

test('conflicting wait fields expose both originals and accept an explicit repair equal to fallback', async t => {
  const f = await fixture(t, {}, { minWaitMs: 25000, defaultWaitMs: 24000 })
  const before = await f.service.state()
  assert.deepEqual(before.issues.map(i => [i.key, i.raw]), [['minWaitMs', 25000], ['defaultWaitMs', 24000]])
  assert.equal(before.settings.defaultWaitMs, 30000)
  await assert.rejects(f.service.save(request(before, set('uiLang', 'zh'))), { code: 'async-tools/settings-invalid' })
  const after = await f.service.save(request(before, set('defaultWaitMs', 30000)))
  assert.deepEqual(after.issues, [])
  assert.equal(after.settings.minWaitMs, 25000)
  assert.deepEqual(f.stored('profile'), { minWaitMs: 25000, defaultWaitMs: 30000 })
})

const goal = 'agentManageGoal'
const set = (key, value) => ({ op: 'set', path: ['settings', key], value })
const unset = (...keys) => ({ op: 'unset', path: ['settings', ...keys] })
const request = (state, ...ops) => ({ expectedRevision: state.revision, expectedLayerVersion: state.layerVersion, ops })

test('normal Loader and ConfigEditor: sparse HOME clear inherits through profile, then profile edit', async t => {
  const f = await fixture(t, { [goal]: true }, { uiLang: 'zh' }, { [goal]: false })
  const { service, runtime } = f
  const before = await service.state()
  assert.equal(runtime.readGoalSetting(), 'off')
  assert.equal(before.goalConfirmed, true)
  assert.equal(before.settings.uiLang, 'zh')
  const clear = request(before, unset(goal))
  assert.equal((await service.preview(clear)).settings[goal], true)
  const invalid = await service.preview(request(before, unset(goal), set('maxResultChars', -1)))
  assert.equal(invalid.settings[goal], true)
  assert.equal(invalid.issues[0].key, 'maxResultChars')
  assert.equal(runtime.readGoalSetting(), 'off')
  const after = await service.save(clear)
  assert.equal(runtime.readGoalSetting(), 'on')
  assert.equal(after.goalConfirmed, true)
  assert.equal(after.writeLayer, 'profile')
  assert.equal(f.stored('home'), undefined)
  assert.deepEqual(f.stored('profile'), { uiLang: 'zh' })
  await assert.rejects(service.save(clear), { code: 'async-tools/settings-conflict' })
  await service.save(request(after, set(goal, false)))
  assert.equal(runtime.readGoalSetting(), 'off')
  assert.deepEqual(f.stored('profile'), { uiLang: 'zh', [goal]: false })
})

test('first edit and final clear with no config in the bundle', async t => {
  const f = await fixture(t)
  const state = await f.service.state()
  const saved = await f.service.save(request(state, set(goal, true)))
  assert.equal(f.runtime.readGoalSetting(), 'on')
  const after = await f.service.save(request(saved, unset(goal)))
  assert.equal(after.sources[goal], 'default')
  assert.equal(f.runtime.readGoalSetting(), 'off')
  assert.equal(f.stored('profile'), undefined)
})

test('HOME keeps unrelated keys; one clear reveals but does not delete the lower user value', async t => {
  const f = await fixture(t, { [goal]: true }, { [goal]: false }, { uiLang: 'zh', [goal]: true })
  const start = await f.service.state()
  const saved = await f.service.save(request(start, unset(goal)))
  assert.equal(saved.sources[goal], 'profile')
  assert.equal(saved.user[goal], false)
  assert.equal(f.runtime.readGoalSetting(), 'off')
  for (const method of ['save', 'preview']) {
    await assert.rejects(f.service[method](request(saved, unset(goal), set('uiLang', 'en'))),
      e => e.code === 'async-tools/settings-cross-layer' && e.details.issues[0].source === 'profile')
  }
  assert.deepEqual(f.stored('profile'), { [goal]: false })
  assert.deepEqual(f.stored('home'), { uiLang: 'zh' })
})

test('explicit off survives identical inheritance and clearing another custom field', async t => {
  const f = await fixture(t, { [goal]: false }, { [goal]: true })
  const edit = request(await f.service.state(), set(goal, false))
  assert.equal((await f.service.preview(edit)).user[goal], false)
  assert.equal(f.stored('profile')[goal], true)
  const off = await f.service.save(edit)
  assert.equal(off.user[goal], false)
  const saved = await f.service.save(request(off, set('boundPresets', [])))
  assert.deepEqual(saved.settings.boundPresets, [])
  const remaining = await f.service.save(request(saved, unset('boundPresets')))
  assert.deepEqual(remaining.user, { [goal]: false })
  assert.deepEqual(f.stored('profile'), { [goal]: false, _asyncToolsOverride: 'v1:profile' })
  f.put('bundle', { [goal]: true })
  await f.reload()
  assert.equal(f.runtime.readGoalSetting(), 'off')
  const cleared = await f.service.save(request(await f.service.state(), unset(goal)))
  assert.equal(Object.hasOwn(cleared.user, goal), false)
  assert.equal(cleared.settings[goal], true)
  assert.equal(f.stored('profile')?._asyncToolsOverride, undefined)
})

test('a read-only CLI overlay uses its actual switch, not the shadowed user value', async t => {
  const f = await fixture(t, { [goal]: true }, { [goal]: true }, undefined, { uiLang: 'zh' })
  const original = readFileSync(f.files.profile)
  for (const [cli, expected] of [[{ uiLang: 'zh' }, 'off'], [{ [goal]: true }, 'on'], [{ [goal]: false }, 'off']]) {
    f.put('cli', cli)
    await f.reload()
    const state = await f.service.state()
    assert.equal(state.writable, false)
    assert.equal(f.runtime.readGoalSetting(), expected)
    await assert.rejects(f.service.save(request(state, set(goal, false))), { code: 'async-tools/settings-overridden' })
    assert.deepEqual(readFileSync(f.files.profile), original)
  }
})

test('the last profile config selects the switch, not an earlier value for the same row', async t => {
  const f = await fixture(t, {}, { [goal]: false })
  const row = settings => ({ id: 'async-tools-host', config: { settings } })
  for (const [first, last, expected] of [[false, { [goal]: true }, 'on'], [true, { [goal]: false }, 'off'], [true, { uiLang: 'zh' }, 'off']]) {
    writeFileSync(f.files.profile, JSON.stringify([row({ [goal]: first }), row(last)]))
    await f.reload()
    assert.equal(f.runtime.readGoalSetting(), expected)
    assert.equal((await f.service.state()).sources[goal], Object.hasOwn(last, goal) ? 'profile' : 'default')
  }
})

test('a lower-only reload adopts the new switch and rejects an older draft', async t => {
  const f = await fixture(t, { defaultWaitMs: 90000 }, { defaultWaitMs: 60000 })
  const start = await f.service.state()
  const draft = request(start, unset('defaultWaitMs'), set('maxWaitMs', 80000))
  const preview = await f.service.preview(draft)
  assert.equal(preview.settings.defaultWaitMs, 90000)
  assert.equal(preview.issues[0].kind, 'conflict')
  await assert.rejects(f.service.save(draft), { code: 'async-tools/settings-invalid' })
  const events = []
  f.ctx.on('settings/document-updated', (...args) => events.push(args))
  f.put('bundle', { [goal]: true, defaultWaitMs: 50000 })
  await f.reload()
  assert.equal(f.runtime.readGoalSetting(), 'on')
  const next = await f.service.state()
  assert.equal(next.revision, start.revision)
  assert.notEqual(next.layerVersion, start.layerVersion)
  assert.ok(events.some(([ns, rev]) => ns === 'async-tools-host' && rev === next.revision))
  await assert.rejects(f.service.save(draft), e => e.code === 'async-tools/settings-conflict' && e.details.revision === next.revision)
  assert.deepEqual(f.stored('profile'), { defaultWaitMs: 60000 })
  const saved = await f.service.save(request(next, unset('defaultWaitMs'), set('minWaitMs', 40000)))
  assert.equal(saved.settings.defaultWaitMs, 50000)
  assert.equal(saved.goalConfirmed, true)
  assert.equal(f.runtime.readGoalSetting(), 'on')
})

test('a rejected save restores the old switch and language together', async t => {
  const f = await fixture(t, {}, { [goal]: false, uiLang: 'zh' })
  const start = await f.service.state()
  const row = f.runtime.read().entry
  let rejected = false
  f.ctx.on('app-boot/config-reload', () => {
    if (!rejected && row.options.config.settings[goal]) {
      rejected = true
      throw Error('later listener rejected reload')
    }
  })
  await assert.rejects(f.service.save(request(start, set(goal, true), set('uiLang', 'en'))),
    { code: 'async-tools/settings-unconfirmed' })
  assert.equal(rejected, true)
  assert.deepEqual(f.stored('profile'), { [goal]: false, uiLang: 'zh' })
  assert.equal(f.runtime.settingsState.get().uiLang, 'zh')
  assert.equal(f.runtime.readGoalSetting(), 'off')
})
