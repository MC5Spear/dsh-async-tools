import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { fixture } from './_settings-fixture.mjs'
import { hostTestFor } from './_host-gate.mjs'

const test = await hostTestFor('../lib/settings-state.js', '@deepseek-ai/dsh-config-editor')
const key = 'guidanceAndTools'
const request = (state, ...ops) => ({ expectedRevision: state.revision, expectedLayerVersion: state.layerVersion, ops })
const set = (value, ...keys) => ({ op: 'set', value, path: ['settings', ...keys] })
const unset = (...keys) => ({ op: 'unset', path: ['settings', ...keys] })
const clear = ({ issueId }) => ({ op: 'clearInvalid', issueId })
const batch = { op: 'clearPresets' }
const item = (group, name, id = 'p.q') => [key, 'presets', id, group, name]
const entry = (record, id = 'p.q') => ({ [key]: { presets: { [id]: record } } })
const field = (state, ...keys) => state.fields.find(f => JSON.stringify(f.path) === JSON.stringify(['settings', ...keys]))
const id = 'async-tools-host'
const patch = settings => ({ id, config: { settings } })
const code = kind => ({ code: `async-tools/settings-${kind}` })

async function owner(ctx) {
  const { TypertGatewayService } = await import('@deepseek-ai/dsh-api-gateway')
  const { RemoteAccessService } = await import('@deepseek-ai/dsh-api-remote-access')
  ctx.provide('typert', { local: { get() {}, hasSeen: () => false }, lookups: { definitions: () => [] }, resources: { entries: () => [] } })
  const gateway = new TypertGatewayService(ctx, {})
  new RemoteAccessService(ctx)
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  return (method, submission) => gateway.invoke({ namespace: 'async-tools-settings', method, peer, args: submission ? { submission } : {} })
}

test('owner gateway: explicit equal values stay custom, markers disappear after the final clear', async t => {
  const f = await fixture(t, { agentManageGoal: false }, { agentManageGoal: true })
  const invoke = await owner(f.ctx)
  const state = await invoke('state')
  assert.equal(state.fixLocations.profilePatch, f.files.profile)
  const edit = request(state, set(false, 'agentManageGoal'))
  assert.equal((await invoke('preview', edit)).user.agentManageGoal, false)
  const saved = await invoke('save', edit)
  assert.deepEqual(saved.user, { agentManageGoal: false })
  assert.deepEqual(f.stored('profile'), { agentManageGoal: false, _asyncToolsOverride: 'v1:profile' })
  f.put('bundle', { agentManageGoal: true })
  await f.reload()
  const next = await invoke('state')
  assert.equal(next.settings.agentManageGoal, false)
  await invoke('save', request(next, unset('agentManageGoal')))
  assert.equal(f.stored('profile'), undefined)
})

test('sparse HOME preserves profile choices, distinguishes cross-layer from shared scope and reports all refused paths', async t => {
  const profile = { ...entry({ guidance: ['stayInScope'], tools: { schedule: 'all', workflow: true } }), askTakeover: true }
  const f = await fixture(t, {}, profile, { uiLang: 'zh' })
  const invoke = await owner(f.ctx)
  const state = await invoke('state')
  const schedule = item('tools', 'schedule'), bit = item('guidance', 'stayInScope')
  assert.equal(state.split, true)
  assert.equal(field(state, ...schedule).canSet, true)
  assert.equal(field(state, ...schedule).unsetReason, 'cross-layer')
  assert.equal(state.fixLocations.homePatch, f.files.home)
  await assert.rejects(f.service.save(request(state, unset(...schedule), unset('askTakeover'), unset('uiLang'))),
    e => e.code === code('cross-layer').code && e.details.issues.length === 2)
  const saved = await invoke('save', request(state, set(true, key, 'enabled'), set('none', ...schedule), set(false, ...bit)))
  assert.deepEqual(f.stored('home'), { uiLang: 'zh', [key]: { enabled: true, presets: {
    'p.q': { tools: { schedule: 'none' }, guidance: { stayInScope: false } },
  } } })
  assert.equal(saved.settings[key].presets['p.q'].tools.workflow, true)
  assert.deepEqual(saved.settings[key].presets['p.q'].guidance, [])
  assert.equal(saved.canClearPresets, false)
  const cleared = await invoke('save', request(saved, unset(...bit)))
  assert.equal(field(cleared, ...bit).source, 'profile')
  assert.deepEqual(cleared.settings[key].presets['p.q'].guidance, ['stayInScope'])
  assert.deepEqual(f.stored('profile'), profile)
})

test('legacy complete arrays retain negative choices; clearing all choices preserves the switch and extensions', async t => {
  const f = await fixture(t, entry({ guidance: ['inspectFiles', 'checkKeyFact'] }), {
    [key]: { enabled: true, presets: { 'p.q': { guidance: [], tools: { future: true } }, hidden: { tools: { workflow: true } } } },
  })
  const state = await f.service.state()
  f.service.host.toolStatus = async () => ({ 'p.q': { workflow: 'provided' } })
  const first = await f.service.save(request(state, set(true, ...item('tools', 'workflow'))))
  assert.deepEqual(f.stored('profile')[key].presets['p.q'].guidance, [])
  const saved = await f.service.save(request(first, unset(...item('guidance', 'inspectFiles'))))
  assert.equal(Object.keys(f.stored('profile')[key].presets['p.q'].guidance).length, 15)
  assert.deepEqual(saved.settings[key].presets['p.q'].guidance, ['inspectFiles'])
  assert.equal(saved.canClearPresets, true)
  await f.service.save(request(saved, batch))
  assert.deepEqual(f.stored('profile'), { [key]: { enabled: true, presets: { 'p.q': { tools: { future: true } } } } })
})

test('invalid nested records: grouped indices, minimal repair, preview, no arbitrary operations or stale replay', async t => {
  const good = ['stayInScope', 'inspectFiles']
  const raw = { [key]: { enabled: true, presets: {
    a: { guidance: [good[0], 0, good[1], 'bad', good[0]], tools: { workflow: true, schedule: false } },
    b: { guidance: 'bad', tools: { cordisInspect: true } }, c: { guidance: ['bad'] },
    d: { guidance: { inspectFiles: true, invalid: true, stayInScope: 'bad' } }, e: { tools: 7 },
  } } }
  const f = await fixture(t, entry({ guidance: ['inspectFiles'] }, 'c'), raw)
  const invoke = await owner(f.ctx)
  const state = await invoke('state')
  assert.equal(state.issues.length, 7)
  assert.deepEqual(state.issues[0].invalidIndices, [1, 3, 4])
  assert.equal(state.settings[key].presets.a.tools.workflow, true)
  assert.deepEqual(state.settings[key].presets.a.guidance, [...good].reverse())
  const ops = state.issues.map(clear)
  assert.ok(ops.every(op => op.issueId))
  for (const bad of [batch, ops[0], { ...ops[0], value: [] }, set({}, key), set(false, ...item('guidance', 'inspectFiles', 'a'))]) {
    await assert.rejects(f.service.save(request(state, ...ops, bad)), code('invalid'))
  }
  assert.deepEqual(f.stored('profile'), raw)
  const edit = request(state, ...ops)
  const pending = await invoke('preview', edit)
  assert.deepEqual(pending.settings[key].presets.c.guidance, ['inspectFiles'])
  assert.equal((await invoke('state')).issues.length, 7)
  const after = await invoke('save', edit)
  assert.deepEqual(after.issues, [])
  assert.deepEqual(f.stored('profile'), { [key]: { enabled: true, presets: {
    a: { guidance: good, tools: { workflow: true } }, b: { tools: { cordisInspect: true } }, d: { guidance: { inspectFiles: true } },
  } } })
  await assert.rejects(f.service.save(edit), code('conflict'))
})

test('public editor alone refuses collateral deletion and displaced writes but permits exact removal', async t => {
  const { loadOptionalPatches } = await import('@deepseek-ai/dsh-app-boot')
  const f = await fixture(t, {}, { uiLang: 'en' })
  const editor = f.ctx.configEditor
  editor.edit = editor.edit.bind(editor) // An overridden method disables the private adapter.
  const file = f.files.profile
  const rows = () => loadOptionalPatches('dsh', file)
  const earlier = patch({ minWaitMs: 12000 }), later = patch({ uiLang: 'en' }), tail = { id, disabled: false }
  const put = async patches => { writeFileSync(file, JSON.stringify(patches)); await f.reload(); return f.service.state() }
  const state = await put([earlier, later])
  assert.equal(state.split, false)
  assert.equal(field(state, 'uiLang').unsetReason, 'multiple')
  await assert.rejects(f.service.preview(request(state, unset('uiLang'))), code('multiple'))
  await f.service.save(request(state, set('zh', 'uiLang')))
  assert.deepEqual(rows(), [earlier, patch({ uiLang: 'zh' })])
  const moved = await put([patch({ uiLang: 'zh', minWaitMs: 12000 }), tail])
  assert.equal(field(moved, 'uiLang').unsetReason, 'position')
  assert.equal(moved.split, false)
  await assert.rejects(f.service.save(request(moved, set('en', 'uiLang'))), code('position'))
  await f.service.save(request(moved, unset('uiLang'), unset('minWaitMs')))
  assert.deepEqual(rows(), [tail])
})

test('the lock discovers all newly cross-file clears instead of a generic conflict', async t => {
  const profile = { agentManageGoal: false, askTakeover: true }
  const f = await fixture(t, {}, profile)
  const before = await f.service.state()
  const editor = f.ctx.configEditor, edit = editor.edit.bind(editor)
  editor.edit = (entry, change) => {
    f.put('home', { uiLang: 'zh' })
    return edit(entry, change)
  }
  await assert.rejects(f.service.save(request(before, unset('agentManageGoal'), unset('askTakeover'))),
    error => error.code === code('cross-layer').code && error.details.issues.length === 2)
  assert.deepEqual(f.stored('home'), { uiLang: 'zh' })
  assert.deepEqual(f.stored('profile'), profile)
})

test('a same-file alias cannot be mistaken for an independent mapping', async t => {
  const f = await fixture(t, {}, { uiLang: 'en' })
  const text = `- &row\n  id: ${id}\n  config: {settings: {uiLang: zh}}\n- *row\n`
  writeFileSync(f.files.profile, text)
  await f.reload()
  const state = await f.service.state()
  assert.equal(field(state, 'uiLang').unsetReason, 'unknown')
  assert.equal(state.split, false)
  await assert.rejects(f.service.save(request(state, unset('uiLang'))), code('unknown'))
  assert.equal(readFileSync(f.files.profile, 'utf8'), text)
})

test('a damaged leaf uses its own fallback, without rolling back siblings; clearing exposes the actual lower value', async t => {
  const f = await fixture(t, entry({ tools: { workflow: true } }), entry({ tools: { workflow: 'bad', pluginMarket: true } }))
  const state = await f.service.state()
  assert.equal(state.settings[key].presets['p.q'].tools.workflow, false)
  assert.equal(state.settings[key].presets['p.q'].tools.pluginMarket, true)
  const saved = await f.service.save(request(state, clear(state.issues[0])))
  assert.equal(saved.settings[key].presets['p.q'].tools.workflow, true)
  f.put('profile', entry({ tools: { workflow: 'bad', pluginMarket: false } }))
  await f.reload()
  const live = await f.service.state()
  assert.equal(live.settings[key].presets['p.q'].tools.workflow, true)
  assert.equal(live.settings[key].presets['p.q'].tools.pluginMarket, false)
  assert.equal(live.degraded, 'runtime')
})

test('dynamic preset keys remain own data, never inherited paths', async t => {
  const f = await fixture(t, {}, { uiLang: 'en' })
  const state = await f.service.state()
  assert.equal(state.fixLocations, undefined)
  assert.equal(JSON.stringify(state).includes(JSON.stringify(f.files.profile).slice(1, -1)), false)
  assert.equal(JSON.stringify(state).includes(JSON.stringify(f.files.home).slice(1, -1)), false)
  const keys = ['__proto__', 'constructor', 'toString', 'a.b']
  f.service.host.toolStatus = async () => Object.fromEntries(keys.map(id => [id, { workflow: 'provided' }]))
  const saved = await f.service.save(request(state, ...keys.map(id => set(true, ...item('tools', 'workflow', id)))))
  for (const k of keys) {
    assert.equal(Object.hasOwn(f.stored('profile')[key].presets, k), true)
    assert.equal(saved.settings[key].presets[k].tools.workflow, true)
  }
  assert.equal(Object.hasOwn(Object.prototype, 'tools'), false)
})

test('only genuine split restrictions count; a lower choice hidden by HOME does not qualify', async t => {
  const f = await fixture(t, {}, { uiLang: 'en' }, { uiLang: 'zh' })
  const state = await f.service.state()
  assert.equal(state.split, false)
  assert.equal(state.writeLayer, 'home')
  const saved = await f.service.save(request(state, set('en', 'uiLang')))
  assert.deepEqual(f.stored('home'), { uiLang: 'en', _asyncToolsOverride: 'v1:home' })
  assert.equal(field(saved, 'uiLang').canUnset, true)
  const after = await f.service.save(request(saved, unset('uiLang')))
  assert.equal(after.writeLayer, 'profile')
  assert.equal(field(after, 'uiLang').custom, true)
})

test('changing only a shadowed patch under lock invalidates the original transaction', async t => {
  const f = await fixture(t, {}, { uiLang: 'en' })
  const before = await f.service.state()
  const editor = f.ctx.configEditor, edit = editor.edit.bind(editor)
  const text = JSON.stringify([patch({ minWaitMs: 12000 }), patch({ uiLang: 'en' })])
  editor.edit = (entry, change) => {
    writeFileSync(f.files.profile, text)
    return edit(entry, change)
  }
  await assert.rejects(f.service.save(request(before, set('zh', 'uiLang'))), code('conflict'))
  assert.equal(readFileSync(f.files.profile, 'utf8'), text)
})

test('lower damaged layers keep valid HOME values, higher choices and unrelated siblings', async t => {
  const f = await fixture(t, {}, 'bad', { askTimeoutMs: 60000, uiLang: 'zh', [key]: {
    enabled: true, presets: { 'p.q': { guidance: { checkKeyFact: true }, tools: { workflow: true } } },
  } })
  const state = await f.service.state()
  assert.equal(state.settings.askTimeoutMs, 60000)
  assert.equal(state.settings.uiLang, 'zh')
  assert.equal(state.settings.maxResultChars, 12000)
  assert.equal(state.settings[key].enabled, true)
  assert.deepEqual(state.settings[key].presets['p.q'].guidance, ['checkKeyFact'])
  assert.equal(state.settings[key].presets['p.q'].tools.workflow, true)
  assert.ok(state.issues.some(issue => issue.kind === 'corrupt' && issue.raw === 'bad'))
  assert.equal(state.degraded, 'startup')

  for (const [low, group] of [
    [entry({ guidance: 'bad' }), 'guidance'],
    [entry({ tools: 'bad' }), 'tools'],
  ]) {
    const high = entry({ guidance: { checkKeyFact: true }, tools: { workflow: true } })
    const damaged = await fixture(t, {}, low, high)
    const result = await damaged.service.state()
    assert.deepEqual(result.settings[key].presets['p.q'].guidance, ['checkKeyFact'])
    assert.equal(result.settings[key].presets['p.q'].tools.workflow, true)
    assert.ok(result.issues.some(issue => issue.kind === 'shape'))
  }

  const siblings = await fixture(t, {}, entry({ guidance: 'bad', tools: { pluginMarket: true } }),
    entry({ guidance: { checkKeyFact: true }, tools: { workflow: true } }))
  const result = await siblings.service.state()
  assert.deepEqual(result.settings[key].presets['p.q'].guidance, ['checkKeyFact'])
  assert.equal(result.settings[key].presets['p.q'].tools.workflow, true)
  assert.equal(result.settings[key].presets['p.q'].tools.pluginMarket, true)
})

test('runtime invalid guidance arrays keep the last valid input and distinguish explicit, mixed and all-bad arrays', async () => {
  const { DEFAULTS, createSettingsState } = await import('../lib/config.js')
  let raw = { ...DEFAULTS, boundPresets: [...DEFAULTS.boundPresets], guidanceAndTools: {
    enabled: true, presets: { 'p.q': { guidance: ['stayInScope'] } },
  } }
  const state = createSettingsState({ get: () => raw })
  assert.deepEqual(state.read().settings.guidanceAndTools.presets['p.q'].guidance, ['stayInScope'])

  raw = { ...raw, guidanceAndTools: { enabled: true, presets: { 'p.q': { guidance: ['bad'] } } } }
  let live = state.read()
  assert.deepEqual(live.settings.guidanceAndTools.presets['p.q'].guidance, ['stayInScope'])
  assert.equal(live.degraded, true)
  assert.deepEqual(live.issues.find(issue => issue.original?.length === 1).original, ['bad'])

  raw = { ...raw, guidanceAndTools: { enabled: true, presets: { 'p.q': { guidance: [] } } } }
  live = state.read()
  assert.deepEqual(live.settings.guidanceAndTools.presets['p.q'].guidance, [])
  assert.equal(live.degraded, false)

  raw = { ...raw, guidanceAndTools: { enabled: true, presets: { 'p.q': { guidance: ['checkKeyFact', 'bad'] } } } }
  live = state.read()
  assert.deepEqual(live.settings.guidanceAndTools.presets['p.q'].guidance, ['checkKeyFact'])
  assert.equal(live.issues.find(issue => Array.isArray(issue.original)).original.length, 2)

  raw = { ...raw, guidanceAndTools: { enabled: true, presets: { 'p.q': { guidance: ['bad', 'worse'] } } } }
  live = state.read()
  assert.deepEqual(live.settings.guidanceAndTools.presets['p.q'].guidance, ['checkKeyFact'])

  raw = { ...raw, guidanceAndTools: { enabled: true, presets: {
    'p.q': { guidance: { checkKeyFact: true, stayInScope: 'bad' } },
  } } }
  live = state.read()
  assert.equal(live.settings.guidanceAndTools.presets['p.q'].guidance.includes('checkKeyFact'), true)
  assert.equal(live.issues.some(issue => issue.original === 'bad'), true)
})

test('unavailable tools reject new restrictions in preview and save while existing choices stay usable', async t => {
  const f = await fixture(t, {}, undefined)
  let inventory = { 'p.q': { workflow: 'missing', asyncWorkflow: 'provided', schedule: 'partial' } }
  f.service.host.toolStatus = async () => inventory
  let state = await f.service.state()
  const setTool = (value, tool, id = 'p.q') => set(value, ...item('tools', tool, id))
  const workflowOn = request(state, setTool(true, 'workflow'))
  const readWorkflow = () => f.stored('profile')?.[key]?.presets['p.q']?.tools?.workflow

  await assert.rejects(f.service.preview(workflowOn),
    error => error.code === code('invalid').code && error.details.issues.some(issue =>
      issue.path?.[5] === 'workflow' && issue.toolStatus === 'missing'))
  await assert.rejects(f.service.save(workflowOn),
    error => error.code === code('invalid').code && error.details.issues.some(issue => issue.toolStatus === 'missing'))
  assert.equal(readWorkflow(), undefined)
  assert.deepEqual(f.stored('profile'), undefined)

  await assert.rejects(f.service.preview(request(state, setTool('queries', 'schedule'))), code('invalid'))
  await assert.rejects(f.service.save(request(state, setTool('queries', 'schedule'))), code('invalid'))
  assert.equal(f.stored('profile'), undefined)

  inventory = { 'p.q': { workflow: 'provided', asyncWorkflow: 'conditional', schedule: 'partial' } }
  const previewed = await f.service.preview(workflowOn)
  assert.equal(previewed.settings[key].presets['p.q'].tools.workflow, true)
  const first = await f.service.save(workflowOn)
  assert.equal(first.settings[key].presets['p.q'].tools.workflow, true)
  assert.deepEqual(f.stored('profile'), { [key]: { presets: { 'p.q': { tools: { workflow: true } } } } })

  await assert.rejects(f.service.save(request(first, setTool(true, 'asyncWorkflow'))), code('invalid'))
  assert.equal(f.stored('profile')[key].presets['p.q'].tools.asyncWorkflow, undefined)

  inventory = { 'p.q': { workflow: 'missing', asyncWorkflow: 'missing', schedule: 'partial' } }
  const savedState = await f.service.state()
  const unrelated = await f.service.save(request(savedState, set('zh', 'uiLang')))
  assert.equal(unrelated.settings.uiLang, 'zh')
  assert.equal(f.stored('profile')[key].presets['p.q'].tools.workflow, true)
  const retained = await f.service.preview(request(unrelated, setTool(true, 'workflow')))
  assert.equal(retained.settings[key].presets['p.q'].tools.workflow, true)
  const retainedSaved = await f.service.save(request(unrelated, setTool(true, 'workflow')))
  assert.equal(f.stored('profile')[key].presets['p.q'].tools.workflow, true)

  const off = await f.service.save(request(retainedSaved, setTool(false, 'workflow')))
  assert.equal(off.settings[key].presets['p.q'].tools.workflow, false)
  assert.equal(f.stored('profile')[key].presets['p.q'].tools.workflow, false)
  await assert.rejects(f.service.preview(request(off, setTool(true, 'workflow'))), code('invalid'))
  await assert.rejects(f.service.save(request(off, setTool(true, 'workflow'))), code('invalid'))
  assert.equal(f.stored('profile')[key].presets['p.q'].tools.workflow, false)

  const scheduleAll = await f.service.save(request(await f.service.state(), setTool('all', 'schedule')))
  assert.equal(scheduleAll.settings[key].presets['p.q'].tools.schedule, 'all')
  const scheduleState = await f.service.state()
  await assert.rejects(f.service.save(request(scheduleState, setTool('queries', 'schedule'))), code('invalid'))
  const cleared = await f.service.save(request(scheduleState, setTool('none', 'schedule')))
  assert.equal(cleared.settings[key].presets['p.q'].tools.schedule, 'none')
  assert.equal(f.stored('profile')[key].presets['p.q'].tools.schedule, 'none')

  const removed = await f.service.save(request(await f.service.state(), unset(...item('tools', 'workflow'))))
  assert.equal(removed.settings[key].presets['p.q'].tools.workflow, false)
  assert.equal(f.stored('profile')[key].presets['p.q'].tools.workflow, undefined)
  assert.equal(f.stored('profile')[key].presets['p.q'].tools.schedule, 'none')
  assert.equal(f.stored('profile').uiLang, 'zh')
})

test('known empty settings containers are removed in preview and save without deleting explicit or extension data', async t => {
  const raw = {
    uiLang: 'zh',
    futureField: 'keep',
    [key]: {
      enabled: true,
      futureGroup: 'keep',
      presets: {
        empty: {},
        emptyMaps: { guidance: {}, tools: {} },
        onlyTools: { tools: {} },
        explicitNone: { guidance: [] },
        negative: { guidance: { stayInScope: false }, tools: { workflow: false } },
        extension: { tools: { future: true }, futureEntry: 'keep' },
      },
    },
  }
  const f = await fixture(t, {}, raw)
  const other = { id: 'another-plugin', config: { settings: { uiLang: 'keep' } } }
  writeFileSync(f.files.profile, JSON.stringify([patch(raw), other]))
  await f.reload()
  const state = await f.service.state()
  const edit = request(state, set('en', 'uiLang'))
  const pending = await f.service.preview(edit)
  assert.equal(pending.settings.uiLang, 'en')
  assert.equal(f.stored('profile').uiLang, 'zh')
  const saved = await f.service.save(edit)
  assert.equal(saved.settings.uiLang, 'en')
  assert.deepEqual(f.stored('profile'), {
    uiLang: 'en',
    futureField: 'keep',
    [key]: {
      enabled: true,
      futureGroup: 'keep',
      presets: {
        explicitNone: { guidance: [] },
        negative: { guidance: { stayInScope: false }, tools: { workflow: false } },
        extension: { tools: { future: true }, futureEntry: 'keep' },
      },
    },
  })
  const { loadOptionalPatches } = await import('@deepseek-ai/dsh-app-boot')
  const storedRows = loadOptionalPatches('dsh', f.files.profile)
  assert.deepEqual(storedRows.find(row => row.id === 'another-plugin'), other)

  const keepExtensions = await fixture(t, {}, { [key]: { presets: {
    'p.q': { guidance: { stayInScope: false }, futureEntry: 'keep' },
  } } })
  const extState = await keepExtensions.service.state()
  const extSaved = await keepExtensions.service.save(request(extState, unset(...item('guidance', 'stayInScope'))))
  assert.equal(extSaved.settings[key].presets['p.q'].guidance.includes('stayInScope'), false)
  assert.deepEqual(keepExtensions.stored('profile'), { [key]: { presets: {
    'p.q': { futureEntry: 'keep' },
  } } })
})

test('clearing the last sparse item removes known containers, marker and rows with existing boundary rules', async t => {
  const profile = {
    [key]: { enabled: true, presets: { 'p.q': { guidance: { stayInScope: false }, tools: {} } } },
    _asyncToolsOverride: 'v1:profile',
  }
  const f = await fixture(t, {}, profile)
  const state = await f.service.state()
  assert.equal(field(state, ...item('guidance', 'stayInScope')).unsetReason, undefined)
  const pending = await f.service.preview(request(state, unset(...item('guidance', 'stayInScope'))))
  assert.equal(pending.settings[key].enabled, true)
  assert.equal(pending.settings[key].presets['p.q'], undefined)
  assert.equal(f.stored('profile')._asyncToolsOverride, 'v1:profile')
  const cleared = await f.service.save(request(state, unset(...item('guidance', 'stayInScope'))))
  assert.equal(cleared.settings[key].enabled, true)
  assert.deepEqual(f.stored('profile'), { [key]: { enabled: true } })
  assert.equal(Object.hasOwn(f.stored('profile'), '_asyncToolsOverride'), false)
  const saved = await f.service.save(request(cleared, unset(key, 'enabled')))
  assert.equal(saved.user[key], undefined)
  assert.equal(f.stored('profile'), undefined)

  const home = await fixture(t, {}, { uiLang: 'en' }, { uiLang: 'zh', [key]: { presets: {} } })
  const homeState = await home.service.state()
  assert.equal(homeState.writeLayer, 'home')
  assert.equal(field(homeState, key, 'enabled').custom, false)
  assert.equal(homeState.user[key], undefined)
  const clearHome = request(homeState, unset('uiLang'))
  const homePreview = await home.service.preview(clearHome)
  assert.equal(homePreview.writeLayer, 'profile')
  assert.equal(homePreview.settings.uiLang, 'en')
  assert.deepEqual(home.stored('home'), { uiLang: 'zh', [key]: { presets: {} } })
  const homeSaved = await home.service.save(clearHome)
  assert.equal(homeSaved.writeLayer, 'profile')
  assert.equal(home.stored('home'), undefined)
  const next = await home.service.save(request(homeSaved, set('zh', 'uiLang')))
  assert.equal(next.writeLayer, 'profile')
  assert.deepEqual(home.stored('profile'), { uiLang: 'zh' })
  assert.equal(home.stored('home'), undefined)

  const tail = { id, disabled: false }
  const leaf = { [key]: { presets: { 'p.q': { guidance: { stayInScope: false } } } } }
  const earlier = patch({ askTakeover: true })
  const multiple = await fixture(t, {}, leaf)
  const editor = multiple.ctx.configEditor
  editor.edit = editor.edit.bind(editor) // Keep the public-only refusal regression.
  writeFileSync(multiple.files.profile, JSON.stringify([earlier, patch(leaf)]))
  await multiple.reload()
  const multiState = await multiple.service.state()
  const multiText = readFileSync(multiple.files.profile, 'utf8')
  await assert.rejects(multiple.service.save(request(multiState, unset(...item('guidance', 'stayInScope')))), code('multiple'))
  assert.equal(readFileSync(multiple.files.profile, 'utf8'), multiText)
  assert.equal(multiple.stored('profile')[key].presets['p.q'].guidance.stayInScope, false)

  const { loadOptionalPatches } = await import('@deepseek-ai/dsh-app-boot')
  const moved = await fixture(t, {}, leaf)
  writeFileSync(moved.files.profile, JSON.stringify([patch(leaf), tail]))
  await moved.reload()
  const movedState = await moved.service.state()
  const movedSaved = await moved.service.save(request(movedState, unset(...item('guidance', 'stayInScope'))))
  assert.equal(movedSaved.writeLayer, 'profile')
  assert.deepEqual(loadOptionalPatches('dsh', moved.files.profile), [tail])
})

test('stale clearInvalid matches the same raw issue across layer-version changes and reports current constraints', async t => {
  const damaged = { [key]: { presets: { 'p.q': { guidance: ['bad'] } }, uiLang: 'zh' } }
  const damagedOnly = { [key]: { presets: { 'p.q': { guidance: ['bad'] } } } }
  const issueOf = state => state.issues.find(issue => issue.issueId && issue.key === key)

  const cross = await fixture(t, {}, damaged)
  const crossState = await cross.service.state()
  const crossIssue = issueOf(crossState)
  assert.ok(crossIssue)
  assert.equal(crossState.writeLayer, 'profile')
  cross.put('home', { uiLang: 'zh' })
  await cross.reload()
  const crossRequest = request(crossState, clear(crossIssue))
  await assert.rejects(cross.service.preview(crossRequest), error =>
    error.code === code('cross-layer').code && error.details.issues.length === 1)
  await assert.rejects(cross.service.save(crossRequest), error =>
    error.code === code('cross-layer').code && error.details.issues.length === 1)
  assert.deepEqual(cross.stored('home'), { uiLang: 'zh' })
  assert.deepEqual(cross.stored('profile'), damaged)

  const position = await fixture(t, {}, damaged)
  const positionState = await position.service.state()
  const positionIssue = issueOf(positionState)
  const positionEditor = position.ctx.configEditor, positionEdit = positionEditor.edit.bind(positionEditor)
  const positionText = JSON.stringify([patch(damaged), { id, disabled: false }])
  positionEditor.edit = (entry, change) => {
    writeFileSync(position.files.profile, positionText)
    return positionEdit(entry, change)
  }
  await assert.rejects(position.service.save(request(positionState, clear(positionIssue))), code('position'))
  assert.equal(readFileSync(position.files.profile, 'utf8'), positionText)

  const multiple = await fixture(t, {}, damagedOnly)
  const multipleState = await multiple.service.state()
  const multipleIssue = issueOf(multipleState)
  const multipleEditor = multiple.ctx.configEditor, multipleEdit = multipleEditor.edit.bind(multipleEditor)
  const multipleText = JSON.stringify([patch({ askTakeover: true }), patch(damagedOnly)])
  multipleEditor.edit = (entry, change) => {
    writeFileSync(multiple.files.profile, multipleText)
    return multipleEdit(entry, change)
  }
  await assert.rejects(multiple.service.save(request(multipleState, clear(multipleIssue))), code('multiple'))
  assert.equal(readFileSync(multiple.files.profile, 'utf8'), multipleText)

  const stale = await fixture(t, {}, damaged)
  const staleState = await stale.service.state()
  const staleIssue = issueOf(staleState)
  const staleEditor = stale.ctx.configEditor, staleEdit = staleEditor.edit.bind(staleEditor)
  const staleText = JSON.stringify([patch({ minWaitMs: 12000 }), patch(damaged)])
  staleEditor.edit = (entry, change) => {
    writeFileSync(stale.files.profile, staleText)
    return staleEdit(entry, change)
  }
  await assert.rejects(stale.service.save(request(staleState, clear(staleIssue))), code('conflict'))
  assert.equal(readFileSync(stale.files.profile, 'utf8'), staleText)

  for (const replacement of [
    { [key]: { presets: { 'p.q': { guidance: ['other'] } } }, uiLang: 'zh' },
    { [key]: { presets: { other: { guidance: ['bad'] } } }, uiLang: 'zh' },
  ]) {
    const rebind = await fixture(t, {}, damaged)
    const state = await rebind.service.state()
    const oldIssue = issueOf(state)
    const editor = rebind.ctx.configEditor, edit = editor.edit.bind(editor)
    const text = JSON.stringify([patch(replacement)])
    editor.edit = (entry, change) => {
      writeFileSync(rebind.files.profile, text)
      return edit(entry, change)
    }
    await assert.rejects(rebind.service.save(request(state, clear(oldIssue))), code('conflict'))
    assert.equal(readFileSync(rebind.files.profile, 'utf8'), text)
    assert.deepEqual(rebind.stored('profile'), replacement)
  }
})

test('an inherited equal value cannot authorize a new HOME restriction when the tool is missing', async t => {
  const profile = { ...entry({ tools: { workflow: true } }), askTakeover: true }
  const f = await fixture(t, {}, profile, { uiLang: 'zh' })
  let inventory = { 'p.q': { workflow: 'missing' } }
  f.service.host.toolStatus = async () => inventory
  const state = await f.service.state()
  assert.equal(state.writeLayer, 'home')
  const edit = request(state, set(true, ...item('tools', 'workflow')))
  await assert.rejects(f.service.preview(edit), error =>
    error.code === code('invalid').code && error.details.issues.some(issue =>
      issue.path?.[5] === 'workflow' && issue.toolStatus === 'missing'))
  await assert.rejects(f.service.save(edit), code('invalid'))
  assert.deepEqual(f.stored('profile'), profile)
  assert.deepEqual(f.stored('home'), { uiLang: 'zh' })
})

test('illegal empty preset identifiers stay visible instead of being silently pruned', async t => {
  const raw = { [key]: { enabled: true, presets: { '': {} }, askTakeover: true } }
  const f = await fixture(t, {}, raw)
  const state = await f.service.state()
  const empty = state.issues.find(issue => issue.key === key && issue.path?.[3] === '')
  assert.ok(empty, 'the empty preset identifier must remain a reported issue')
  assert.match(empty.message ?? '', /preset ID must be a non-empty string/)
  const pending = await f.service.preview(request(state, set('zh', 'uiLang')))
  assert.ok(pending.issues.some(issue => issue.path?.[3] === ''))
  await assert.rejects(f.service.save(request(state, set('zh', 'uiLang'))), code('invalid'))
  assert.deepEqual(f.stored('profile'), raw)
  // The reported issue, not an unrelated edit, is what can remove the bad entry.
  assert.ok(empty.issueId)
  const cleared = await f.service.save(request(state, clear(empty)))
  assert.equal(f.stored('profile')?.[key]?.presets?.[''], undefined)
  assert.equal(cleared.settings[key].presets[''], undefined)
})

test('multiple stale repairs report the still-verifiable cross-layer entry without writing', async t => {
  const raw = { [key]: { presets: {
    'p.q': { guidance: ['bad'] },
    'p.r': { guidance: ['bad'] },
  } } }
  const f = await fixture(t, {}, raw)
  const state = await f.service.state()
  const issueOfId = idString => state.issues.find(issue => issue.key === key && issue.path?.[3] === idString && issue.issueId)
  const q = issueOfId('p.q'), r = issueOfId('p.r')
  assert.ok(q && r)
  const changed = { ...raw, [key]: { presets: {
    'p.q': { guidance: ['other'] },
    'p.r': { guidance: ['bad'] },
  } } }
  f.put('profile', changed)
  f.put('home', { uiLang: 'zh' })
  await f.reload()
  await assert.rejects(f.service.save(request(state, clear(q), clear(r))), error =>
    error.code === code('cross-layer').code && error.details.issues.length === 1 &&
    error.details.issues[0].path?.[3] === 'p.r')
  assert.deepEqual(f.stored('profile'), changed)
  assert.deepEqual(f.stored('home'), { uiLang: 'zh' })
})

test('new restrictions are refused while tool supply changes during the editor wait', async t => {
  let inventory = { 'p.q': { workflow: 'provided' } }
  let epoch = 0
  const f = await fixture(t, {}, undefined, undefined, undefined, { host: {
    toolSupply: async () => ({ status: inventory, stable: true, epoch }),
    toolSupplyVersion: () => epoch,
  } })
  const state = await f.service.state()
  const editor = f.ctx.configEditor, edit = editor.edit.bind(editor)
  let entered = false
  editor.edit = (entry, change) => edit(entry, (current, inherited) => {
    entered = true
    epoch += 1
    inventory = { 'p.q': { workflow: 'missing' } }
    return change(current, inherited)
  })
  await assert.rejects(f.service.save(request(state, set(true, ...item('tools', 'workflow')))), error =>
    error.code === code('invalid').code && error.details.issues.some(issue =>
      issue.path?.[5] === 'workflow' && issue.toolStatus === 'unknown'))
  assert.equal(entered, true)
  assert.deepEqual(f.stored('profile'), undefined)

  // Stable supply and unrelated edits still work.
  editor.edit = edit
  f.service.host.toolSupply = async () => ({ status: inventory, stable: true, epoch })
  const fresh = await f.service.state()
  await assert.rejects(f.service.save(request(fresh, set(true, ...item('tools', 'workflow')))), code('invalid'))
  const saved = await f.service.save(request(fresh, set('zh', 'uiLang')))
  assert.equal(saved.settings.uiLang, 'zh')
  assert.equal(f.stored('profile').uiLang, 'zh')
})
