import { readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
process.chdir(root)
const files = ['lib', 'client', 'test', 'scripts'].flatMap(directory =>
  readdirSync(directory, { recursive: true }).map(name => directory + '/' + name))
const modules = files.filter(name => /\.m?jsx?$/.test(name))
// Parse JSX and every source module, including ones outside the client entry graph.
await build({ entryPoints: modules, outdir: '.local/check', write: false, logLevel: 'warning' })
const syntax = spawnSync(process.execPath, ['--check', 'client.js'], { stdio: 'inherit' })
assert.equal(syntax.status, 0, 'Build client.js before running checks')
const locale = lang => JSON.parse(readFileSync('locale/' + lang + '.json', 'utf8'))
const zh = locale('zh')
const en = locale('en')
assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
const slots = text => text.match(/\{\w+\}/g)?.sort() ?? []
for (const key of Object.keys(zh)) {
  if (key === 'meta') continue
  assert.ok(zh[key].trim() && en[key].trim(), key)
  assert.deepEqual(slots(zh[key]), slots(en[key]), key)
}
await import('../lib/index.js')
console.log(`Checked ${modules.length} modules, the browser bundle and ${Object.keys(zh).length - 1} translation pairs.`)
