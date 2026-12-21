import { join, resolve } from 'node:path'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { registerHooks } from 'node:module'
const id = 'async-tools-host'

// Use the profile's package exports for both the host and its dependent row.
export function mountPackage(t, dir) {
  const pkg = 'dsh-async-tools'
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  symlinkSync(resolve(import.meta.dirname, '..'), join(dir, 'node_modules', pkg), 'junction')
  // Self-resolution checks the package exports and avoids duplicate Cordis
  // modules through the profile junction when the Loader preserves links.
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, name === pkg || name.startsWith(`${pkg}/`) ? { ...context, parentURL: import.meta.url } : context)
  } })
  t.after(() => hook.deregister())
  return pkg
}

// Like the CLI, distinguish callbacks registered before startup commits from
// the synchronous notification given to a later replacement of the plugin.
export function startup() {
  const listeners = new Set()
  let ready = false
  return {
    service: { onReady(fn) {
      if (ready) fn()
      else listeners.add(fn)
      return () => listeners.delete(fn)
    } },
    commit() {
      ready = true
      for (const fn of [...listeners]) fn()
      listeners.clear()
    },
  }
}

export async function fixture(t, bundle, profile, home, cli, hooks = {}) {
  const { Config } = await import('../lib/host-schema.js')
  const { SettingsStateService } = await import('../lib/settings-state.js')
  const { createSettingsRuntime } = await import('../lib/settings-runtime.js')
  const { ConfigEditor } = await import('@deepseek-ai/dsh-config-editor')
  const { SettingsForms } = await import('@deepseek-ai/dsh-settings')
  const { boot, readProfilePatches, reconcileProfilePatches, loadOptionalPatches } = await import('@deepseek-ai/dsh-app-boot')
  const root = resolve(process.env.DSAT_TEST_ROOT ?? '.local/runtime/dev-roles')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'settings-'))
  const web = join(dir, 'profiles/web')
  const pkg = join(web, 'node_modules/fixture')
  mkdirSync(pkg, { recursive: true })
  const write = (path, value) => writeFileSync(path, JSON.stringify(value))
  const patch = 'cordis.patch.yml'
  const files = { manifest: join(web, 'package.json'), profile: join(web, patch), home: join(dir, patch), bundle: join(pkg, patch), cli: join(dir, 'overlay.yml') }
  const profileContext = { dir: web, home: dir, patchPath: files.profile, installAnchor: join(process.env.DSAT_HOST_MODULES, '@deepseek-ai/dsh/package.json'), overlayPaths: cli ? [files.cli] : [] }
  write(files.manifest, { name: 'web', dsh: { profile: { bundles: ['fixture'] } } })
  write(join(pkg, 'package.json'), { name: 'fixture', version: '1.0.0', dsh: { bundle: { patch: ['./cordis.patch.yml'] } } })
  write(join(web, 'cordis.yml'), [])
  const put = (layer, settings) => {
    const config = settings === undefined ? {} : { config: { settings } }
    write(files[layer], layer === 'bundle' ? [{ insert: [{ id, name: 'cordis:fixture', ...config }] }] : settings === undefined ? [] : [{ id, ...config }])
  }
  for (const [layer, settings] of Object.entries({ bundle, profile, home, cli })) put(layer, settings)
  const patches = () => readProfilePatches('dsh', profileContext)
  const ready = startup()
  let service, runtime
  let ctx
  t.after(async () => { await ctx?.fiber.dispose(); rmSync(dir, { recursive: true, force: true }) })
  ctx = await boot('dsh', join(web, 'cordis.yml'), patches(), async root => {
    root.provide('profileContext', profileContext)
    root.provide('appReady', ready.service)
    await root.plugin(ConfigEditor)
    await root.plugin(SettingsForms)
    root.loader.builtins.fixture = { Config, apply(child, config) {
      runtime = createSettingsRuntime(child, config.settings, () => hooks.changed?.(runtime))
      hooks.apply?.(runtime, child)
      service = new SettingsStateService(child, { runtime, settingsState: runtime.settingsState, ...hooks.host })
    } }
  })
  ready.commit()
  return { get service() { return service }, get runtime() { return runtime }, ctx, put, files,
    unmount: () => reconcileProfilePatches(ctx, [], 'dsh'),
    reload: () => reconcileProfilePatches(ctx, patches(), 'dsh'),
    stored: layer => loadOptionalPatches('dsh', files[layer]).findLast(row => row.id === id)?.config?.settings }
}
