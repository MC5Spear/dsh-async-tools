import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

const load = url => parseEntryYaml(readFileSync(new URL(url), 'utf8'))

for (const [id, base, name] of [
  ['dsh-async', 'standard', '异步模式'],
  ['dsh-async-create', 'cordis', '异步创造模式'],
]) {
  const expected = load(import.meta.resolve(`@deepseek-ai/dsh-web-app/presets/${base}.patch.yml`))
  const actual = load(new URL(`../presets/${id}.patch.yml`, import.meta.url))
  const preset = expected[0].insert[0]
  preset.id = `preset-${id}`
  preset.inject = ['asyncTools']
  const { description } = actual[0].insert[0].config
  assert.ok(description?.trim())
  Object.assign(preset.config, { id, name, description })
  const { plugins } = preset.config
  const row = key => plugins.find(plugin => plugin.id === key)
  row('tool-bash').disabled = row('tool-pwsh').disabled = true
  row('tool-subagent-control').config.interrupt = true
  const jobs = row('tool-jobs')
  jobs.config = { ...jobs.config, inlineOutputBytes: 0 }
  plugins.splice(plugins.indexOf(jobs) + 1, 0, ...['run', 'wait'].map(action => ({
    id: `tool-async-${action}`,
    name: 'dsh-async-tools',
    inject: ['asyncTools'],
    config: { toolName: `async_${action}` },
  })))
  assert.deepEqual(actual, expected)
  console.log(`${id} matches ${base} with the approved changes.`)
}
