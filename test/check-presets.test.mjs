import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '..')
const script = join(root, 'scripts/check-presets.mjs')
const { version } = JSON.parse(readFileSync(join(root, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))

function check(host, ...args) {
  const env = { ...process.env }
  if (host) env.DSH_HOST = host
  else delete env.DSH_HOST
  return spawnSync(process.execPath, [script, ...args], { cwd: import.meta.dirname, env, encoding: 'utf8' })
}

test('check:preset reports the linked DSH version and checks both presets from any cwd', () => {
  const result = check()
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes(`DSH ${version}`))
  assert.match(result.stdout, /dsh-async matches standard/)
  assert.match(result.stdout, /dsh-async-create matches cordis/)
})

test('DSH_HOST selects the release, --host takes precedence and missing installs fail', t => {
  const host = mkdtempDisposableSync(join(tmpdir(), 'check-presets-'))
  t.after(() => host.remove())
  const scope = join(host.path, 'node_modules/@deepseek-ai')
  for (const [name, version] of [['dsh', '0.4.0-rc.99'], ['dsh-web-app', '0.4.0-rc.98']]) {
    mkdirSync(join(scope, name), { recursive: true })
    writeFileSync(join(scope, name, 'package.json'), JSON.stringify({ version }))
  }
  const mixed = check(host.path)
  assert.notEqual(mixed.status, 0)
  assert.match(mixed.stdout, /DSH 0\.4\.0-rc\.99/)
  assert.match(mixed.stderr, /versions differ/)
  const override = check(host.path, '--host', root)
  assert.equal(override.status, 0, override.stderr)
  assert.ok(override.stdout.includes(`DSH ${version}`))
  assert.notEqual(check(root, '--host', import.meta.dirname).status, 0)
})
