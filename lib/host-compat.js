import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import manifest from '../package.json' with { type: 'json' }
import { LOG_PREFIX } from './config.js'
import { library, hostVersions as supported, resolveSchemaSource, schemaSource } from './host-schema.js'

const app = '@deepseek-ai/dsh'
// The host package that declares the direct dependency for the agent. Its
// resolved copy is the host's zod; this package must use the same version.
const agent = '@deepseek-ai/dsh-agent'
// Resolve the entry points used by the backend, including the pipeline subpath.
// A service-only peer need not export a bare module.
const imports = [
  '@deepseek-ai/cordis', '@deepseek-ai/cordis-plugin-include',
  ...['app-boot', 'config-editor', 'goal', 'llm',
    'official-bundles', 'sandbox', 'scope', 'storage-domain', 'subagent', 'tool-goal',
    'tool-jobs', 'tool-registry-native', 'tool-registry-ptc', 'tool-subagent', 'tools', 'tools/pipeline',
    'typert-protocol', 'user-questions'].map(id => `${app}-${id}`),
]
const peers = manifest.peerDependencies

function mismatch(name) {
  throw new Error(`${LOG_PREFIX} incompatible host package: ${name}; check the DSH installation and plugin dependencies`)
}

function readPackage(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

const real = file => realpathSync(fileURLToPath(file))
// The spec a manifest declares for a name, in any of the three dependency fields.
const declaredSpec = (pkg, name) => pkg.dependencies?.[name] ?? pkg.peerDependencies?.[name] ?? pkg.optionalDependencies?.[name]
// Whether a declared spec admits a version: exact, caret, tilde or any.
function admits(version, spec) {
  if (typeof spec !== 'string') return false
  if (spec === '*' || spec === version) return true
  const match = /^([~^])(\d+)\.(\d+)\.(\d+)$/.exec(spec)
  if (!match) return false
  const [major, minor, patch] = version.split('.').map(Number)
  const [, kind, a, b, c] = match
  if (major !== Number(a)) return false
  return kind === '~' ? minor === Number(b) && patch >= Number(c)
    : minor > Number(b) || (minor === Number(b) && patch >= Number(c))
}

function owner(specifier, entry = real(import.meta.resolve(specifier))) {
  let dir = dirname(entry)
  while (dir !== dirname(dir)) {
    const file = join(dir, 'package.json')
    if (existsSync(file) && readPackage(file).name) return realpathSync(file)
    dir = dirname(dir)
  }
  mismatch(specifier)
}

// Keep the original entry locations, not a successful compatibility verdict.
// Re-resolving alone after a profile update could describe a different module.
const initial = new Map(imports.map(specifier => [specifier, owner(specifier)]))

function directSource(name) {
  const entry = real(import.meta.resolve(name))
  const file = owner(name, entry)
  const pkg = readPackage(file)
  return { entry, file, name: pkg.name, version: pkg.version }
}
const initialDirect = new Map(Object.keys(manifest.dependencies).map(name => [name, directSource(name)]))

// Where this package may legitimately find its direct dependency: nested in
// its own node_modules, beside it in the node_modules that holds it (npm or
// pnpm layout), or promoted into the profile by the official channel. Other
// ancestors and arbitrary locations are not accepted.
function ownCopies(name, profileDir) {
  const here = join(import.meta.dirname, '..')
  const roots = [join(here, 'node_modules', name)]
  const realRoot = realpathSync(here)
  if (basename(realRoot) === manifest.name && basename(dirname(realRoot)) === 'node_modules') roots.push(join(dirname(realRoot), name))
  if (profileDir) roots.push(join(profileDir, 'node_modules', name))
  return roots.map(root => join(root, 'package.json')).filter(file => existsSync(file)).map(file => realpathSync(file))
}

// The host's zod: declared by the agent package, resolved from its position,
// and the declared spec must admit the resolved version.
function hostCopy(name) {
  const file = real(import.meta.resolve(`${agent}/package.json`))
  const pkg = readPackage(file)
  const spec = declaredSpec(pkg, name)
  if (pkg.name !== agent || spec === undefined) mismatch(name)
  const copy = realpathSync(createRequire(file).resolve(`${name}/package.json`))
  const host = readPackage(copy)
  if (host.name !== name || !admits(host.version, spec) || host.version !== manifest.dependencies[name]) mismatch(name)
  return { copy, version: host.version }
}

function checkDirect(name, source, table, installed, profileDir) {
  const host = hostCopy(name)
  const original = initialDirect.get(name)
  if (source.name !== name || original.name !== name || source.version !== host.version ||
      original.version !== host.version || original.entry !== source.entry) mismatch(name)
  const own = ownCopies(name, profileDir).includes(source.file)
  // Only the host's copy or a same-version copy formally installed into this
  // package or the profile is accepted; other trees fail with or without a table.
  if (!own && source.file !== host.copy) mismatch(name)
  // Without a table the host's declarer is the only evidence. Say so.
  if (!table) return { scope: 'declarer', hostVersion: host.version }
  const entry = installed.get(name)
  if (!entry || typeof entry.declarer !== 'string') mismatch(name)
  const tableFile = realpathSync(join(entry.packageDir, 'package.json'))
  const tablePkg = readPackage(tableFile)
  const declarer = readPackage(realpathSync(entry.declarer))
  // The table's declarer is whichever host package first declared the name
  // (breadth-first), so it need not be the agent package. Its declared spec
  // must still admit the copy the table describes.
  const spec = declaredSpec(declarer, name)
  if (tablePkg.name !== name || entry.version !== source.version || tablePkg.version !== source.version ||
      !['installation', 'profile'].includes(entry.scope) || spec === undefined || !admits(entry.version, spec)) mismatch(name)
  if (source.file === tableFile) return { scope: entry.scope, hostVersion: host.version }
  // A profile copy the table does not list: same version, profile-owned.
  if (own) return { scope: 'profile', hostVersion: host.version }
  mismatch(name)
}

export function assertHostCompatibility(ctx) {
  const runtime = getDshRuntimeVersion()
  if (!supported.includes(runtime)) throw new Error(`${LOG_PREFIX} unsupported host ${runtime}; expected ${supported.join(' or ')}`)
  const profile = ctx?.get?.('profileContext')
  const anchor = profile?.installAnchor
  const resolution = ctx?.get?.('pluginPackages')?.resolution
  if (resolution != null && !Array.isArray(resolution.entries)) mismatch(app)
  const table = resolution == null ? undefined : resolution
  const installed = new Map()
  for (const entry of table?.entries ?? []) {
    if (entry.scope === 'installation' || entry.scope === 'profile') installed.set(entry.name, entry)
  }
  const main = real(import.meta.resolve(`${app}/package.json`))
  const cliRequire = createRequire(main)
  // What the CLI's own package would load for a name, when nothing else says.
  function cliFile(name) {
    try { return realpathSync(cliRequire.resolve(`${name}/package.json`)) } catch { mismatch(name) }
  }
  const tableFile = entry => realpathSync(join(entry.packageDir, 'package.json'))
  const versions = {}
  function check(name, file) {
    const pkg = readPackage(file)
    const entry = installed.get(name)
    if (pkg.name !== name || (name.startsWith(app) && pkg.version !== runtime)) mismatch(name)
    if (Object.hasOwn(peers, name)) {
      // A consumed peer comes from the running installation: with a table it
      // must be the installation entry; without one it must be what the CLI
      // package itself resolves. A same-version copy from another tree fails.
      if (table) {
        if (!entry || entry.scope !== 'installation' || entry.version !== pkg.version || tableFile(entry) !== file) mismatch(name)
      } else if (cliFile(name) !== file) mismatch(name)
    } else if (entry && (entry.version !== pkg.version || tableFile(entry) !== file)) mismatch(name)
    versions[name] = pkg.version
  }
  // A table that lacks the main package describes some other installation.
  if ((anchor && realpathSync(anchor) !== main) || (table && !installed.has(app))) mismatch(app)
  check(app, main)
  for (const [specifier, original] of initial) {
    const current = owner(specifier)
    if (original !== current) mismatch(specifier)
    check(specifier.split('/').slice(0, 2).join('/'), current)
  }
  // schemastery comes through the main package anchor (host-schema.js); a
  // bare import from here could reach a stale profile copy. Re-resolve now.
  const schema = resolveSchemaSource()
  if (schema.anchor !== main || schema.file !== schemaSource.file || schema.entry !== schemaSource.entry ||
      schema.version !== schemaSource.version || schema.anchorVersion !== schemaSource.anchorVersion ||
      schema.cliRange !== schemaSource.cliRange) mismatch(library)
  check(library, schema.file)
  // Every remaining peer must match the table, when there is one.
  for (const name of Object.keys(peers)) {
    if (versions[name]) continue
    check(name, real(import.meta.resolve(`${name}/package.json`)))
  }
  const direct = {}
  for (const name of Object.keys(manifest.dependencies)) {
    const source = directSource(name)
    const entry = installed.get(name)
    const { scope, hostVersion } = checkDirect(name, source, table, installed, table?.profileDir ?? profile?.dir)
    // The host's version is known from its declarer even without a table.
    direct[name] = { ...source, scope, installationVersion: entry?.version ?? hostVersion }
  }
  return { versions, direct }
}
