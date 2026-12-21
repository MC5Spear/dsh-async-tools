import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'
import { fixture } from './_settings-fixture.mjs'

const test = await hostTestFor('../lib/settings-state.js', '@deepseek-ai/dsh-settings')
const set = (key, value) => ({ op: 'set', path: ['settings', key], value })
const clear = { op: 'unset', path: ['settings'] }
const request = (before, ...ops) => ({ ops, expectedRevision: before.revision, expectedLayerVersion: before.layerVersion })

test('absent and null settings resolve defaults through the volatile schema', async t => {
  const { DEFAULTS } = await import('../lib/config.js')
  for (const value of [undefined, null]) {
    const { service, ctx, runtime } = await fixture(t, undefined, value)
    assert.deepEqual(ctx.settings.describe()[0].value.settings, DEFAULTS)
    assert.equal((await service.state()).degraded, 'none')
    assert.equal(runtime.readGoalSetting(), 'off')
  }
})

test('only an explicit clear may repair a damaged section; optional field edits rebuild it sparsely', async t => {
  for (const raw of ['broken', [], [42], false, 0]) {
    const { service, ctx, runtime, stored, files } = await fixture(t, { minWaitMs: 1234, agentManageGoal: true }, raw)
    const row = ctx.settings.describe()[0]
    assert.deepEqual(row.value.settings, raw)
    assert.deepEqual(row.user.settings, raw)
    assert.equal(row.base.settings.minWaitMs, 1234)
    const state = await service.state()
    assert.equal(state.degraded, 'startup')
    assert.equal(runtime.readGoalSetting(), 'unknown')
    assert.equal(state.fixLocations, undefined)
    assert.ok(!JSON.stringify(state).includes(JSON.stringify(files.profile)))
    assert.deepEqual(state.issues, [{ key: null, kind: 'corrupt', raw, rawReadable: true, message: 'settings must be an object' }])
    for (const op of [set('uiLang', 'zh'), { op: 'set', path: ['settings'], value: {} }]) {
      await assert.rejects(service.save(request(state, op)), { code: 'async-tools/settings-invalid' })
      assert.deepEqual(stored('profile'), raw)
    }
    assert.equal((await service.preview(request(state, clear))).settings.agentManageGoal, true)
    const rebuild = raw === 'broken'
    const after = await service.save(request(state, clear, ...rebuild ? [set('agentManageGoal', false)] : []))
    assert.equal(after.degraded, 'none')
    assert.equal(after.settings.minWaitMs, 1234)
    assert.equal(runtime.readGoalSetting(), rebuild ? 'off' : 'on')
    assert.deepEqual(stored('profile'), rebuild ? { agentManageGoal: false } : undefined)
  }
})

test('unknown keys are retained, but unknown edits, expressions and invalid changes are rejected atomically', async t => {
  const { service, stored } = await fixture(t, { minWaitMs: 1234 }, { minWaitMs: 1000, futureField: 'keep' })
  const state = await service.state()
  const edit = set('maxResultChars', 55)
  for (const op of [set('futureField', 'bad'), set('unknown', 2), set('agentManageGoal', null), set('uiLang', { __jsExpr: 'true' }),
    set('boundPresets', ['a', 'a']), set('uiLang', 'bad'), set('minWaitMs', 0), clear]) {
    await assert.rejects(service.save(request(state, edit, op)), { code: 'async-tools/settings-invalid' })
    assert.equal(stored('profile').maxResultChars, undefined)
  }
  const after = await service.save(request(state, edit, { op: 'unset', path: ['settings', 'minWaitMs'] }))
  assert.equal(after.settings.minWaitMs, 1234)
  assert.deepEqual(stored('profile'), { maxResultChars: 55, futureField: 'keep' })
})

test('startup diagnostics distinguish unreadable data, field errors and conflict peers', async t => {
  const { service } = await fixture(t, {}, { maxWaitMs: 10000, pollIntervalMs: 20000, boundPresets: ['a', 'a'], maxResultChars: 0, askTimeoutMs: 'x' })
  const issues = (await service.state()).issues
  const issue = key => issues.find(item => item.key === key)
  assert.equal(issue('boundPresets').kind, 'duplicateId')
  assert.equal(issue('maxResultChars').kind, 'range')
  assert.equal(issue('askTimeoutMs').kind, 'type')
  assert.equal(issue('pollIntervalMs').kind, 'conflict')
  assert.deepEqual(issue('pollIntervalMs').peers, ['maxWaitMs'])
  const { createSettingsState } = await import('../lib/config.js')
  service.host.settingsState = createSettingsState({ get() { throw Error('unreadable') } })
  const [bad] = (await service.state()).issues
  assert.equal(bad.rawReadable, false)
  assert.equal(Object.hasOwn(bad, 'raw'), false)
})
