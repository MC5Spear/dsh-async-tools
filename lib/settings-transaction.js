import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual as equal } from 'node:util'
import { hostVersions } from './host-schema.js'

// This adapter is only for edits the public editor cannot express. Keep the
// optional dependency and the private ABI check separate from public edits.
const original = Symbol.for('cordis.original')
// lib/index.js of @deepseek-ai/dsh-config-editor; identical across rc.1–rc.5.
const digest = '344dc25df017178e8ee6be56d0b96ef93deefc9531ea87da5dd3b044e37b0d3c'
let prototype, descriptors, yaml, parseEntryYaml
try {
  const url = new URL(import.meta.resolve('@deepseek-ai/dsh-config-editor'))
  const source = readFileSync(url)
  const pkg = JSON.parse(readFileSync(new URL('../package.json', url), 'utf8'))
  const boot = await import('@deepseek-ai/dsh-app-boot/package.json', { with: { type: 'json' } })
  if (pkg.name === '@deepseek-ai/dsh-config-editor' && pkg.version === boot.default.version &&
    hostVersions.includes(pkg.version) && createHash('sha256').update(source).digest('hex') === digest) {
    const { ConfigEditor } = await import('@deepseek-ai/dsh-config-editor')
    yaml = createRequire(url)('yaml')
    ;({ parseEntryYaml } = await import('@deepseek-ai/cordis-plugin-include'))
    const methods = Object.getOwnPropertyDescriptors(ConfigEditor.prototype)
    if (Object.values(methods).every(d => source.includes(Function.prototype.toString.call(d.value ?? d.get)))) {
      descriptors = methods
      prototype = ConfigEditor.prototype
    }
  }
} catch {}

// Cordis creates a new tracing proxy per lookup. Compare its original, but
// retain the caller's scoped proxy for every actual service operation.
export function supportsPosition(editor, entry) {
  try {
    const raw = editor[original], ctx = editor.ctx
    return Boolean(prototype && raw && Object.getPrototypeOf(raw) === prototype && raw.ctx === raw.ownerContext &&
      raw.ctx.fiber.state === 2 && ctx.fiber === entry.fiber.ctx.fiber && ctx.fiber.entry === entry &&
      raw.ctx.get('configEditor')?.[original] === raw && ctx.get('configEditor')?.[original] === raw &&
      raw.ctx.profileContext === ctx.get('profileContext') && raw.ctx.loader[original] && raw.ctx.loader[original] === ctx.get('loader')[original] &&
      Object.keys(descriptors).every(k => !Object.hasOwn(raw, k) && equal(Object.getOwnPropertyDescriptor(prototype, k), descriptors[k])))
  } catch { return false }
}

function removeRecord(document, items, index) {
  const [row] = items.items.splice(index, 1)
  const comment = row.commentBefore
  if (!comment) return
  const next = items.items[index]
  if (next) next.commentBefore = [comment, next.commentBefore].filter(Boolean).join('\n')
  else if (!items.items.length) items.commentBefore = comment
  else document.comment = [comment, document.comment].filter(Boolean).join('\n')
}

// All supported versions resolve filesystem names only in inserted entries,
// not in patch assertions. Compare the Loader view and also retain the
// literal insertions so a spelling change cannot pass merely because it
// resolves to the same URL.
function rewriteAt(document, items, before, after, plan, file, reject) {
  const { index, remove } = plan.position
  const row = items.items[index]
  const raw = parseEntryYaml(readFileSync(file, 'utf8'))
  if (!yaml.isMap(row) || !row.has('config') || !equal(parseEntryYaml(String(document)), raw)) reject('conflict')
  const base = dirname(resolve(file))
  function anchor(entry) {
    const name = entry.name
    if (typeof name === 'string' && (isAbsolute(name) || name.startsWith('./') || name.startsWith('../'))) {
      entry.name = pathToFileURL(resolve(base, name)).href
    }
    if (entry.group && Array.isArray(entry.config)) entry.config.forEach(anchor)
  }
  const inserts = new Map()
  for (const [i, patch] of raw.entries()) {
    if (patch.insert === undefined) continue
    inserts.set(items.items[i], structuredClone(patch.insert))
    patch.insert.forEach(anchor)
  }
  if (!equal(raw, before)) reject('conflict')
  yaml.visit(document, { Alias() { reject('conflict') }, Node(_, node) { if (node.anchor) reject('conflict') } })
  if (remove) {
    row.delete('config')
    if (row.items.length === Number(row.has('id')) + Number(row.has('name'))) removeRecord(document, items, index)
  } else document.setIn([index, 'config'], document.createNode(plan.config))
  // The editor converts expression maps after the callback. Do the same on
  // a clone so even unrelated rows must survive the exact serialization.
  const copy = document.clone()
  yaml.visit(copy, { Map(_, node) {
    if (node.items.length !== 1 || typeof node.get('__jsExpr') !== 'string') return
    const expression = new yaml.Scalar(node.get('__jsExpr'))
    expression.tag = 'tag:yaml.org,2002:js'
    return expression
  } })
  const edited = parseEntryYaml(String(copy))
  for (const [i, patch] of edited.entries()) {
    if (!equal(patch.insert, inserts.get(items.items[i]))) reject('conflict')
    patch.insert?.forEach(anchor)
  }
  if (!equal(edited, after)) reject('conflict')
}

export async function editPosition(start, plan, check, verify, reject) {
  const { editor, entry, files, facts: { writeLayer }, locations } = start
  const valid = () => {
    if (!supportsPosition(editor, entry) || editor.documentPath !== locations.profilePatch ||
      editor.homePatchPath !== locations.homePatch || editor.ctx.get('settings')?.writable !== true) reject('conflict')
  }
  valid()
  await editor.exclusive(async () => {
    valid()
    const before = await editor.synchronize(entry)
    valid()
    const loaded = editor.load()
    const target = editor.target(entry, loaded)
    const home = writeLayer === 'home' ? { prefix: loaded.prefix, patches: loaded.home } : undefined
    if (target.layer !== (home ? loaded.home : loaded.profile.patches) ||
      !equal(loaded.prefix, [...files.bundle, ...files.profile]) || !equal(loaded.home, files.home) ||
      !equal(before, [...loaded.prefix, ...loaded.home, ...files.cli])) reject('conflict')
    const next = check(entry.options.config ?? {}, start.facts.inherited, true)
    if (entry.fiber?.state !== 2) reject('conflict')
    entry.fiber.resolveConfig(next)
    await editor.commit(before, new Map([[entry.options.id, next]]), (document, items) => {
      valid()
      check(entry.options.config ?? {}, start.facts.inherited)
      rewriteAt(document, items, files[writeLayer], plan.after.files[writeLayer], plan, locations[`${writeLayer}Patch`], reject)
    }, home)
    verify()
  })
}
