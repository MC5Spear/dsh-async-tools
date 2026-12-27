import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { host: { type: 'string' } } })
const host = values.host ?? process.env.DSH_HOST ?? resolve(import.meta.dirname, '..')
assert.ok(host.trim(), 'Expected --host <DSH release directory>')
// Absolute paths keep an incomplete host from falling back to an ancestor's node_modules.
const scope = resolve(host, 'node_modules/@deepseek-ai')
const require = createRequire(import.meta.url)
const { version } = require(join(scope, 'dsh/package.json'))
assert.ok(version, 'Missing DSH version')
console.log(`Checking presets against DSH ${version}`)
assert.equal(require(join(scope, 'dsh-web-app/package.json')).version, version, 'DSH and dsh-web-app versions differ')
const { parseEntryYaml } = require(join(scope, 'cordis-plugin-include'))
const load = file => parseEntryYaml(readFileSync(file, 'utf8'))

for (const [id, base, name] of [
  ['dsh-async', 'standard', '异步模式'],
  ['dsh-async-create', 'cordis', '异步创造模式'],
]) {
  const expected = load(join(scope, 'dsh-web-app/presets', `${base}.patch.yml`))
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
