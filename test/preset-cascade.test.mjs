// 级联停用回归（DESIGN 第 1 节）：宿主行关闭后两份随包预设是否一起解除注册。
// （a）用替身上下文直接调用 applyHost，核对 ctx.provide 的参数与先后顺序；
// （b）走真实 boot 与 reconcileProfilePatches：两条预设行取自本包真实补丁文件，用真实的
//     @deepseek-ai/dsh-agent-preset；注册表用记录 register/unregister 的替身；宿主行用测试类
//     代替（只发布 asyncToolsHost；真实宿主行在 applyHost 最前面发布，由 (a) 覆盖）。
import assert from 'node:assert/strict'
import { dirname, join, relative, resolve } from 'node:path'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { loadOfflineSafe, hostTestByProbe } from './_host-gate.mjs'
import { HOST_ROW_ID } from '../lib/config.js'

const probes = await Promise.all(['../lib/host.js', '@deepseek-ai/dsh-app-boot', '@deepseek-ai/dsh-agent-preset'].map(loadOfflineSafe))
const test = await hostTestByProbe(probes.some(module => module === undefined))

const hostRow = HOST_ROW_ID
const hostService = 'asyncToolsHost'
const hostRowName = 'async-tools-host-stand-in'
const presets = [
  { row: 'preset-dsh-async', id: 'dsh-async', file: 'presets/dsh-async.patch.yml' },
  { row: 'preset-dsh-async-create', id: 'dsh-async-create', file: 'presets/dsh-async-create.patch.yml' },
]
const presetIds = presets.map(p => p.id)
const presetRows = presets.map(p => p.row)
const realRoot = resolve(import.meta.dirname, '..')
const states = ['PENDING', 'LOADING', 'ACTIVE', 'FAILED', 'DISPOSED', 'UNLOADING']

const schema = '@deepseek-ai/schemastery'
const app = '@deepseek-ai/dsh'
async function installation(t) {
  const { createRuntimeResolution, getDshRuntimeVersion } = await import('@deepseek-ai/dsh-app-boot')
  const root = resolve(process.env.DSAT_TEST_ROOT ?? '.local/runtime/dev-roles')
  mkdirSync(root, { recursive: true })
  const copy = mkdtempSync(join(root, 'direct-'))
  t.after(() => rmSync(copy, { recursive: true, force: true }))
  const installAnchor = join(process.env.DSAT_HOST_MODULES, app, 'package.json')
  const { entries } = await createRuntimeResolution({ installAnchor, home: copy })
  const services = { profileContext: { installAnchor }, pluginPackages: { resolution: { entries } } }
  const current = { get: name => services[name] }
  const row = name => {
    const found = entries.find(entry => entry.name === name && entry.scope === 'installation')
    assert.ok(found, name)
    return found
  }
  return { current, services, entries, row, installAnchor, copy, version: getDshRuntimeVersion() }
}

test('the CLI installation supplies the actual ESM schema and tested editor, with or without a resolution table', async t => {
  const { assertHostCompatibility } = await import('../lib/host.js')
  const { Config } = await import('../lib/index.js')
  const { schemaSource } = await import('../lib/host-schema.js')
  const { current, services, row, version, installAnchor } = await installation(t)
  const installed = row(schema)
  const file = realpathSync(join(installed.packageDir, 'package.json'))
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  const entry = realpathSync(join(installed.packageDir, pkg.exports['.'].import))
  const esm = await import(pathToFileURL(entry))
  assert.equal(Object.getPrototypeOf(Config), esm.default.prototype)
  assert.equal(installed.version, pkg.version)
  assert.equal(schemaSource.name, schema)
  assert.equal(schemaSource.version, pkg.version)
  assert.equal(schemaSource.file, file)
  assert.equal(schemaSource.entry, entry)
  assert.equal(schemaSource.anchor, realpathSync(installAnchor))
  assert.equal(schemaSource.anchorVersion, version)
  assert.equal(schemaSource.cliRange, JSON.parse(readFileSync(installAnchor, 'utf8')).dependencies[schema])
  const editor = '@deepseek-ai/dsh-config-editor'
  const source = readFileSync(new URL(import.meta.resolve(editor)))
  assert.equal(createHash('sha256').update(source).digest('hex'), '344dc25df017178e8ee6be56d0b96ef93deefc9531ea87da5dd3b044e37b0d3c')
  for (const context of [current, { get: key => key === 'profileContext' ? services.profileContext : undefined }, undefined]) {
    const { versions, direct } = assertHostCompatibility(context)
    assert.equal(versions[app], version)
    assert.equal(versions[editor], version)
    assert.equal(versions[schema], pkg.version)
    assert.deepEqual(Object.keys(direct), ['zod'])
    assert.equal(direct.zod.version, row('zod').version)
    assert.equal(direct.zod.version, direct.zod.installationVersion)
    assert.equal(direct.zod.scope, context === current ? 'installation' : 'declarer')
    assert.equal(direct.zod.file, realpathSync(join(row('zod').packageDir, 'package.json')))
  }
})

test('profile zod must match the installation and come from this profile; unused stale copies do not count', async t => {
  const { assertHostCompatibility } = await import('../lib/host.js')
  const { current, services, entries, copy } = await installation(t)
  const { direct } = assertHostCompatibility(current)
  const unused = join(copy, 'node_modules', schema)
  mkdirSync(unused, { recursive: true })
  writeFileSync(join(unused, 'package.json'), JSON.stringify({ name: schema, version: '3.19.0', type: 'module' }))
  const stale = join(unused, 'index.js')
  writeFileSync(stale, `throw Error('stale profile schema was loaded'); export default null`)
  const schemaProbe = new URL('../lib/host-schema.js?profile-copy', import.meta.url)
  const probe = new URL('../lib/host-compat.js?profile-copy', import.meta.url)
  const local = new Map()
  for (const [name, dependency] of Object.entries(direct)) {
    const dir = join(copy, 'node_modules', name)
    cpSync(dirname(dependency.file), dir, { recursive: true })
    local.set(name, pathToFileURL(join(dir, relative(dirname(dependency.file), dependency.entry))).href)
  }
  const hook = registerHooks({ resolve(name, context, next) {
    if (context.parentURL === schemaProbe.href && name === schema) return { shortCircuit: true, url: pathToFileURL(stale).href }
    if (context.parentURL === probe.href && local.has(name)) return { shortCircuit: true, url: local.get(name) }
    return next(name, context)
  } })
  try {
    const { Config } = await import(schemaProbe)
    assert.equal(Object.getPrototypeOf(Config), (await import(schema)).default.prototype)
    const { assertHostCompatibility: check } = await import(probe)
    services.pluginPackages.resolution = { entries, profileDir: copy }
    for (const name of local.keys()) {
      const file = join(copy, 'node_modules', name, 'package.json')
      const report = check(current).direct[name]
      assert.equal(report.scope, 'profile')
      assert.equal(report.file, realpathSync(file))
      assert.equal(report.version, direct[name].version)
      const original = readFileSync(file)
      writeFileSync(file, JSON.stringify({ ...JSON.parse(original), version: '4.6.5' }))
      assert.throws(() => check(current), new RegExp(name))
      assert.throws(() => check({ get: key => key === 'profileContext' ? { ...services.profileContext, dir: copy } : undefined }), new RegExp(name))
      assert.equal(assertHostCompatibility(current).direct[name].scope, 'installation')
      writeFileSync(file, original)
    }
    services.pluginPackages.resolution = { entries, profileDir: join(copy, 'other') }
    assert.throws(() => check(current), /incompatible host package/)
  } finally { hook.deregister() }
})

test('missing sources, mixed RCs, and same-version peers from another tree fail before host registration', async t => {
  const { applyHost, assertHostCompatibility } = await import('../lib/host.js')
  const { current, services, entries, row, installAnchor, copy, version } = await installation(t)
  const other = version.endsWith('.2') ? '0.3.0-rc.1' : '0.3.0-rc.2'
  for (const name of [app, schema, 'zod', '@deepseek-ai/dsh-tools']) {
    services.pluginPackages.resolution = { entries: entries.filter(entry => entry !== row(name)) }
    assert.throws(() => assertHostCompatibility(current), /incompatible host package/, name)
  }
  for (const [name, change] of [
    [schema, { version: row(schema).version === '3.20.0' ? '3.20.1' : '3.20.0' }],
    ['zod', { version: '4.6.5' }],
    ['@deepseek-ai/dsh-jobs', { version: other }],
    ['@deepseek-ai/dsh-config-editor', { version: other }],
    ['@deepseek-ai/dsh-tools', { packageDir: join(process.env.DSAT_HOST_MODULES, '@deepseek-ai/dsh') }],
  ]) {
    services.pluginPackages.resolution = { entries: entries.map(row => row.name === name ? { ...row, ...change } : row) }
    assert.throws(() => applyHost(current), new RegExp(name))
  }
  for (const name of [schema, '@deepseek-ai/dsh-config-editor']) {
    const source = row(name)
    const packageDir = join(copy, 'node_modules', name)
    cpSync(source.packageDir, packageDir, { recursive: true })
    services.pluginPackages.resolution = { entries: entries.map(entry => entry === source ? { ...entry, packageDir } : entry) }
    assert.throws(() => assertHostCompatibility(current), /incompatible host package/, name)
  }
  services.pluginPackages.resolution = { entries }
  services.profileContext.installAnchor = join(process.env.DSAT_HOST_MODULES, '@deepseek-ai/dsh-app-boot/package.json')
  assert.throws(() => assertHostCompatibility(current), /incompatible host package/)
  services.profileContext.installAnchor = installAnchor
  assert.equal(assertHostCompatibility(current).versions['@deepseek-ai/dsh'], version)
  // Start a fresh module with a same-version foreign peer, not just a table
  // row that disagrees with the cached original. The CLI remains unchanged.
  const name = '@deepseek-ai/dsh-config-editor'
  const path = relative(row(name).packageDir, fileURLToPath(import.meta.resolve(name)))
  const alternate = pathToFileURL(join(copy, 'node_modules', name, path)).href
  const probe = new URL('../lib/host-compat.js?foreign-editor', import.meta.url)
  let redirected = false
  const hook = registerHooks({ resolve(id, context, next) {
    if (context.parentURL !== probe.href || id !== name) return next(id, context)
    redirected = true
    return { shortCircuit: true, url: alternate }
  } })
  try {
    await assert.rejects(async () => (await import(probe)).assertHostCompatibility(), /incompatible host package/)
    assert.ok(redirected)
  } finally { hook.deregister() }
})

test('applyHost publishes asyncToolsHost with the host row id before any service is constructed', async () => {
  const { applyHost } = await import('../lib/host.js')
  const calls = []
  const ctx = {
    provide(...args) { calls.push(['provide', ...args]); return () => {} },
    get() { return undefined },
    on() { return () => {} },
    effect() {},
    inject() { throw new Error('unexpected inject') },
    get fiber() { return undefined },
    get settings() { return {} },
  }
  // 宿主服务在这份替身上不存在，后段装配抛错；服务必须在抛错前已经登记。
  assert.throws(() => applyHost(ctx, {}))
  assert.deepEqual(calls, [['provide', hostService, hostRow]])
})

// 自建预设（N1）：按约定整份复制随包预设会带上 inject 行，跟随组件开关；删掉该行的不带依赖，独立注册。
const customRow = (id, inject) => ({ insert: [{ id: `preset-${id}`, name: '@deepseek-ai/dsh-agent-preset',
  ...(inject ? { inject: [hostService] } : {}), config: { id, order: 5, name: id, plugins: [] } }] })

async function start(t, { hostOff = false, custom = [] } = {}) {
  const { boot, readProfilePatches, reconcileProfilePatches } = await import('@deepseek-ai/dsh-app-boot')
  const root = resolve(process.env.DSAT_TEST_ROOT ?? '.local/runtime/dev-roles')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'cascade-'))
  const web = join(dir, 'profiles/web')
  mkdirSync(web, { recursive: true })
  const write = (path, value) => writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  const profileContext = { dir: web, home: dir, patchPath: join(web, 'cordis.patch.yml'), installAnchor: join(web, 'package.json'), overlayPaths: [] }
  write(profileContext.installAnchor, { name: 'web', dsh: { profile: { bundles: ['dsh-async-tools'] } } })
  write(join(web, 'cordis.yml'), [])
  write(profileContext.patchPath, hostOff ? [{ id: hostRow, disabled: true }] : [])
  write(join(dir, 'cordis.patch.yml'), [])
  const packageDir = join(web, 'node_modules', 'dsh-async-tools')
  mkdirSync(join(packageDir, 'presets'), { recursive: true })
  const patchFiles = ['cordis.patch.yml', ...presets.map(p => p.file)]
  write(join(packageDir, 'package.json'), { name: 'dsh-async-tools', version: '1.0.0', dsh: { bundle: { patch: patchFiles.map(f => `./${f}`) } } })
  // 宿主行用测试类，inject 与本包 cordis.patch.yml 相同；用 cordis: 内建行，避免 Profile 兼容性预检读不到外部包清单时禁用整行。
  writeFileSync(join(packageDir, 'cordis.patch.yml'),
    `- overrides: []\n- override: true\n- override: true\n- insert:\n    - id: ${hostRow}\n      name: cordis:host-stand-in\n      inject: [agentPresets, settings]\n`)
  for (const file of presets.map(p => p.file)) writeFileSync(join(packageDir, file), readFileSync(join(realRoot, file), 'utf8'))
  const registered = new Set()
  const log = []
  const agentPresets = {
    async register(definition) {
      registered.add(definition.id)
      log.push(`register ${definition.id}`)
      return async () => { registered.delete(definition.id); log.push(`unregister ${definition.id}`) }
    },
    async list() { return [] },
    composedPreset() { return undefined },
  }
  const settings = { configure: () => () => {}, describe: () => [], writable: false }
  const patchesFor = () => [...readProfilePatches('dsh', profileContext), ...custom]
  const ctx = await boot('dsh', join(web, 'cordis.yml'), patchesFor(), async rootCtx => {
    rootCtx.provide('profileContext', profileContext)
    rootCtx.provide('agentPresets', agentPresets)
    rootCtx.provide('settings', settings)
    rootCtx.loader.builtins['host-stand-in'] = class HostStandIn {
      static inject = ['profileContext', 'agentPresets']
      constructor(child) { child.provide('asyncToolsHost', 'async-tools-host') }
    }
  })
  t.after(async () => { await ctx.fiber.dispose(); rmSync(dir, { recursive: true, force: true }) })
  const rows = () => [...ctx.loader.entries()].filter(entry => entry.options.id !== 'include').map(entry => ({
    id: entry.options.id, disabled: entry.disabled,
    fiber: entry.fiber === undefined ? 'none' : states[entry.fiber.state],
  }))
  const byId = () => Object.fromEntries(rows().map(r => [r.id, r]))
  const registeredNow = () => [...registered].sort()
  const recompose = async (variant = []) => {
    try { return { warnings: await reconcileProfilePatches(ctx, [...readProfilePatches('dsh', profileContext), ...custom, ...variant], 'dsh', []) } } catch (error) { return { error } }
  }
  return { ctx, registered, log, rows, byId, registeredNow, recompose }
}

test('with the host row switched off in the profile patch, both bundled presets wait and unregister, then recover', async t => {
  const h = await start(t)
  assert.deepEqual(h.rows().map(r => [r.id, r.fiber]).sort(), [[hostRow, 'ACTIVE'], ...presets.map(p => [p.row, 'ACTIVE'])].sort(), JSON.stringify(h.rows()))
  assert.deepEqual(h.registeredNow(), [...presetIds].sort())
  assert.deepEqual(h.log, presetIds.map(id => `register ${id}`))

  const off = await h.recompose([{ id: hostRow, disabled: true }])
  assert.equal(off.error, undefined, String(off.error))
  const offRows = h.byId()
  assert.notEqual(offRows[hostRow].fiber, 'ACTIVE')
  for (const id of presetRows) {
    assert.equal(offRows[id].fiber, 'PENDING', JSON.stringify(offRows[id]))
    assert.equal(offRows[id].disabled, false, JSON.stringify(offRows[id]))
  }
  assert.deepEqual(h.registeredNow(), [])
  assert.deepEqual([...h.log].sort(), [...presetIds.map(id => `register ${id}`), ...presetIds.map(id => `unregister ${id}`)].sort())
  const pendingLine = `pending (waiting for service: ${hostService})`
  assert.ok(off.warnings.some(w => String(w).includes(pendingLine)), JSON.stringify(off.warnings))

  const on = await h.recompose()
  assert.equal(on.error, undefined, String(on.error))
  for (const row of h.rows()) assert.equal(row.fiber, 'ACTIVE', JSON.stringify(h.rows()))
  assert.deepEqual(h.registeredNow(), [...presetIds].sort())
})

test('a cold start with the host row already switched off boots with no bundled preset registered, and recovers', async t => {
  const h = await start(t, { hostOff: true })
  assert.deepEqual(h.registeredNow(), [], h.log.join(','))
  const bootRows = h.byId()
  for (const id of presetRows) assert.equal(bootRows[id].fiber, 'PENDING', JSON.stringify(bootRows[id]))
  // 宿主的冷启动停用来自 profile 补丁；恢复对应重新组合成不含停用项的列表。
  const on = await h.recompose([{ id: hostRow, disabled: false }])
  assert.equal(on.error, undefined, String(on.error))
  const onRows = h.byId()
  assert.equal(onRows[hostRow].fiber, 'ACTIVE', JSON.stringify(onRows[hostRow]) + ' ' + JSON.stringify(on))
  assert.equal(onRows[hostRow].disabled, false, JSON.stringify(onRows[hostRow]))
  for (const id of presetRows) assert.equal(onRows[id].fiber, 'ACTIVE', JSON.stringify(onRows[id]))
  assert.deepEqual(h.registeredNow(), [...presetIds].sort())
})

test('self-made presets: a copy that carries the inject line follows the switch, one without it stays registered', async t => {
  const carries = 'dsh-async-copy-carries', plain = 'dsh-async-copy-plain'
  const h = await start(t, { custom: [customRow(carries, true), customRow(plain, false)] })
  assert.deepEqual(h.registeredNow(), [...presetIds, carries, plain].sort())
  const off = await h.recompose([{ id: hostRow, disabled: true }])
  assert.equal(off.error, undefined, String(off.error))
  const state = h.byId()
  assert.equal(state['preset-dsh-async'].fiber, 'PENDING')
  assert.equal(state['preset-dsh-async-create'].fiber, 'PENDING')
  assert.equal(state[`preset-${carries}`].fiber, 'PENDING')
  assert.equal(state[`preset-${plain}`].fiber, 'ACTIVE')
  assert.deepEqual(h.registeredNow(), [plain])
  const on = await h.recompose()
  assert.equal(on.error, undefined, String(on.error))
  assert.deepEqual(h.registeredNow(), [carries, plain, ...presetIds].sort())
})
