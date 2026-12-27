import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { readPluginMeta } from '@deepseek-ai/dsh-app-boot'
import manifest from '../package.json' with { type: 'json' }

test('DSH can load the bundled plugin icon without evaluating the plugin', () => {
  const icon = readFileSync(new URL('../icon.svg', import.meta.url))
  assert.ok(icon.length > 0 && icon.length <= 4096)
  assert.ok(manifest.files.includes('icon.svg'))
  const meta = readPluginMeta(manifest.name, import.meta.url)
  assert.equal(meta.icon, 'data:image/svg+xml;base64,' + icon.toString('base64'))
})

test('Cordis registers and withdraws both presets with the host service', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Loader, { baseUrl: import.meta.url }).await()
  const loader = ctx.loader
  const active = new Set()
  ctx.provide('agentPresets', {
    async register({ id }) {
      active.add(id)
      return async () => { active.delete(id) }
    },
  })
  const ids = ['dsh-async', 'dsh-async-create']
  const rows = ids.map(id => {
    const url = new URL(`../presets/${id}.patch.yml`, import.meta.url)
    return parseEntryYaml(readFileSync(url, 'utf8'))[0].insert[0]
  })
  await loader.root.update(rows)
  await loader.await()
  assert.equal(active.size, 0)
  for (let i = 0; i < 2; i++) {
    const withdraw = ctx.provide('asyncTools', {})
    await loader.await()
    assert.deepEqual(active, new Set(ids))
    await withdraw()
    await loader.await()
    assert.equal(active.size, 0)
  }
})
