import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixture } from './_settings-fixture.mjs'
import { hostTestFor } from './_host-gate.mjs'

const test = await hostTestFor('../lib/settings-state.js', '@deepseek-ai/dsh-config-editor')
const id = 'async-tools-host'
const patch = settings => ({ id, config: { settings } })
const tail = { id, disabled: false }
const unset = key => ({ op: 'unset', path: key ? ['settings', key] : ['settings'] })
const set = (key, value) => ({ op: 'set', path: ['settings', key], value })
const request = (state, ...ops) => ({ expectedRevision: state.revision, expectedLayerVersion: state.layerVersion, ops })

async function setup(t, layer, rows) {
  const { loadOptionalPatches } = await import('@deepseek-ai/dsh-app-boot')
  const f = await fixture(t, {}, {})
  const file = f.files[layer]
  writeFileSync(file, JSON.stringify(rows))
  await f.reload()
  const state = await f.service.state()
  assert.equal(state.writeLayer, layer)
  return { ...f, file, state, rows: () => loadOptionalPatches('dsh', file) }
}

for (const layer of ['profile', 'home']) {
  for (const absolute of [false, true]) test(`${layer}: preserve unrelated ${absolute ? 'absolute' : 'relative'} plugin paths through displaced edits`, async t => {
    const { parseEntryYaml } = await import('@deepseek-ai/cordis-plugin-include')
    const { loadOptionalPatches } = await import('@deepseek-ai/dsh-app-boot')
    const f = await fixture(t, {}, {})
    const file = f.files[layer]
    if (layer === 'home') writeFileSync(join(dirname(file), 'package.json'), JSON.stringify({ name: 'local-fixture', version: '1.0.0' }))
    const local = join(dirname(file), 'local.mjs')
    writeFileSync(local, 'export default function apply() {}\n')
    const insert = { insert: [{ id: 'local-plugin', name: absolute ? local : './local.mjs' }] }
    const earlier = patch({ uiLang: 'zh' })
    writeFileSync(file, JSON.stringify([earlier, patch({ uiLang: 'en' }), tail, insert]))
    await f.reload()
    const active = () => [...f.ctx.loader.entries()].find(row => row.options.id === 'local-plugin')
    const initial = active()?.fiber
    assert.equal(initial?.state, 2)
    const state = await f.service.state()
    const sub = request(state, set('uiLang', 'zh'))
    assert.equal((await f.service.preview(sub)).settings.uiLang, 'zh')
    const saved = await f.service.save(sub)
    assert.equal(saved.settings.uiLang, 'zh')
    assert.deepEqual(parseEntryYaml(readFileSync(file, 'utf8')), [earlier, patch({ uiLang: 'zh' }), tail, insert])
    assert.equal(active()?.fiber?.state, 2)
    assert.ok(active().fiber === initial, 'unrelated plugin restarted')
    const cleared = await f.service.save(request(saved, unset('uiLang')))
    assert.equal(cleared.sources.uiLang, layer)
    assert.deepEqual(parseEntryYaml(readFileSync(file, 'utf8')), [earlier, tail, insert])
    assert.equal(loadOptionalPatches('dsh', file).at(-1).insert[0].name, pathToFileURL(local).href)
    assert.equal(active()?.fiber?.state, 2)
    assert.ok(active().fiber === initial, 'unrelated plugin restarted')
  })

  test(`${layer}: displaced config stays in place through set, partial clear and exact removal`, async t => {
    const first = patch({ uiLang: 'zh', minWaitMs: 12000 })
    const f = await setup(t, layer, [first, tail])
    assert.equal(f.state.fields.find(x => x.path[1] === 'uiLang').canSet, true)
    const saved = await f.service.save(request(f.state, set('uiLang', 'en')))
    assert.deepEqual(f.rows(), [patch({ uiLang: 'en', minWaitMs: 12000 }), tail])
    const left = await f.service.save(request(saved, unset('uiLang')))
    assert.deepEqual(f.rows(), [patch({ minWaitMs: 12000 }), tail])
    await f.service.save(request(left, unset('minWaitMs')))
    assert.deepEqual(f.rows(), [tail])
  })

  test(`${layer}: clear reveals earlier override, preserving extension and non-config keys`, async t => {
    const earlier = patch({ uiLang: 'en', extension: ['keep'] })
    const later = { ...patch({ uiLang: 'zh', askTakeover: false }), disabled: false }
    const f = await setup(t, layer, [earlier, later, tail])
    const sub = request(f.state, unset('uiLang'), unset('askTakeover'))
    const preview = await f.service.preview(sub)
    assert.equal(preview.settings.uiLang, 'en')
    assert.equal(preview.sources.uiLang, layer)
    assert.deepEqual(f.rows(), [earlier, later, tail])
    const saved = await f.service.save(sub)
    assert.equal(saved.settings.uiLang, 'en')
    assert.equal(saved.writeLayer, layer)
    assert.deepEqual(f.rows(), [earlier, tail, tail])
  })

  test(`${layer}: remove just the final override and preserve the file header`, async t => {
    const earlier = patch({ uiLang: 'en' })
    const later = patch({ uiLang: 'zh' })
    const f = await setup(t, layer, [earlier, later])
    writeFileSync(f.file, '# preserved header\n' + JSON.stringify([earlier, later]))
    const saved = await f.service.save(request(f.state, unset('uiLang')))
    assert.equal(saved.settings.uiLang, 'en')
    assert.equal(saved.sources.uiLang, layer)
    assert.deepEqual(f.rows(), [earlier])
    assert.match(readFileSync(f.file, 'utf8'), /preserved header/)
  })

  test(`${layer}: refuse only the combination that revives an unrelated hidden setting`, async t => {
    const earlier = patch({ agentManageGoal: true, minWaitMs: 12000 })
    const later = patch({ uiLang: 'zh', askTakeover: false })
    const f = await setup(t, layer, [earlier, later])
    const sub = request(f.state, unset('uiLang'), unset('askTakeover'))
    for (const method of ['preview', 'save']) await assert.rejects(f.service[method](sub), error => {
      assert.equal(error.code, 'async-tools/settings-restore')
      assert.deepEqual(error.details.issues.map(i => i.kind), ['restore', 'restore'])
      assert.deepEqual(error.details.issues.map(i => i.key), ['uiLang', 'askTakeover'])
      return true
    })
    assert.deepEqual(f.rows(), [earlier, later])
    const partial = await f.service.save(request(f.state, unset('askTakeover')))
    const field = partial.fields.find(x => x.path[1] === 'uiLang')
    assert.equal(field.unsetReason, 'restore')
    assert.equal(field.canUnset, false)
    assert.equal(field.canSet, true)
    await assert.rejects(f.service.save(request(partial, unset('uiLang'))), { code: 'async-tools/settings-restore' })
    assert.deepEqual(f.rows(), [earlier, patch({ uiLang: 'zh' })])
    assert.equal(partial.settings.agentManageGoal, false)
  })

  for (const combined of [false, true]) test(`${layer}: clearing all presets cannot revive an earlier selection (combined: ${combined})`, async t => {
    const choice = workflow => ({ guidanceAndTools: { presets: { p: { tools: { workflow } } } } })
    const earlier = patch(choice(true))
    const later = patch({ ...choice(false), ...(combined ? { uiLang: 'zh' } : {}) })
    const f = await setup(t, layer, [earlier, later])
    assert.equal(f.state.canClearPresets, combined)
    const sub = request(f.state, { op: 'clearPresets' }, ...(combined ? [unset('uiLang')] : []))
    for (const method of ['preview', 'save']) await assert.rejects(f.service[method](sub), error => {
      assert.equal(error.code, 'async-tools/settings-restore')
      assert.deepEqual(error.details.issues.map(i => i.key), combined ? ['guidanceAndTools', 'uiLang'] : ['guidanceAndTools'])
      assert.ok(error.details.issues.every(i => i.kind === 'restore' && i.source === layer))
      return true
    })
    assert.deepEqual(f.rows(), [earlier, later])
  })

  test(`${layer}: repair only the malformed elements at the original record`, async t => {
    const nested = guidance => patch({ guidanceAndTools: { presets: { missing: { guidance, tools: { workflow: false } } } } })
    const f = await setup(t, layer, [nested(['stayInScope', 'bad', 'stayInScope']), tail])
    const issue = f.state.issues.find(x => x.issueId)
    assert.deepEqual(issue.invalidIndices, [1, 2])
    const saved = await f.service.save(request(f.state, { op: 'clearInvalid', issueId: issue.issueId }))
    assert.deepEqual(saved.issues, [])
    assert.deepEqual(f.rows(), [nested(['stayInScope']), tail])
  })

  for (const failRestore of [false, true]) test(`${layer}: rejected reload restores bytes; restore rejection ${failRestore}`, async t => {
    const f = await setup(t, layer, [patch({ uiLang: 'zh' }), tail])
    const text = readFileSync(f.file, 'utf8')
    const row = f.runtime.read().entry
    const attempts = []
    f.ctx.on('app-boot/config-reload', () => {
      const lang = row.options.config.settings.uiLang
      if (lang === 'en' || attempts.length) {
        attempts.push(lang)
        if (lang === 'en' || failRestore) throw Error('reject reload')
      }
    })
    await assert.rejects(f.service.save(request(f.state, set('uiLang', 'en'))), { code: 'async-tools/settings-unconfirmed' })
    assert.deepEqual(attempts, ['en', 'zh'])
    assert.equal(readFileSync(f.file, 'utf8'), text)
  })

  test(`${layer}: repair damaged settings, reject stale and invalid batches without writing`, async t => {
    const f = await setup(t, layer, [patch('broken'), tail])
    const saved = await f.service.save(request(f.state, unset(), set('uiLang', 'en')))
    assert.deepEqual(f.rows(), [patch({ uiLang: 'en' }), tail])
    const text = readFileSync(f.file, 'utf8')
    await assert.rejects(f.service.save(request(saved, set('uiLang', 'zh'), set('minWaitMs', -1))))
    assert.equal(readFileSync(f.file, 'utf8'), text)
    const changed = JSON.stringify([tail, patch({ uiLang: 'en' }), tail])
    writeFileSync(f.file, changed)
    await assert.rejects(f.service.save(request(saved, set('uiLang', 'zh'))), { code: 'async-tools/settings-conflict' })
    assert.equal(readFileSync(f.file, 'utf8'), changed)
  })
}
