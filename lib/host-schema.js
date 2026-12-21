/**
 * Loader-facing schema, built with the schemastery of the host that loads
 * this plugin (requirements 7.1.1, 7.3).
 *
 * A bare import from this plugin could reach a copy left in an old profile
 * or hoisted beside it. Instead the main DSH package is located first and
 * its own `package.json` becomes the resolution anchor, so schemastery comes
 * from the module tree the CLI uses. The chosen source is recorded here and
 * `host-compat.js` compares it again on every activation.
 */
import { realpathSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { DEFAULTS, LOG_PREFIX } from './config.js'

const app = '@deepseek-ai/dsh'
export const library = '@deepseek-ai/schemastery'

/** Host versions this package admits, in the order `package.json` lists them. */
export const hostVersions = Object.freeze(manifest.peerDependencies[app].split(' || '))
/** Include plugin versions whose `applyEntryPatches` contract this package consumes. */
export const includeVersions = Object.freeze(['1.2.0', '1.2.1'])

const readPackage = file => JSON.parse(readFileSync(file, 'utf8'))

// `~a.b.c` admits a.b.c and later patches of the same minor line.
function inTildeRange(version, range) {
  if (typeof range !== 'string' || !range.startsWith('~')) return false
  const [major, minor, patch] = version.split('.').map(Number)
  const [a, b, c] = range.slice(1).split('.').map(Number)
  return major === a && minor === b && patch >= c
}

function incompatible(reason) {
  throw new Error(`${LOG_PREFIX} incompatible host package ${library}: ${reason}; check the DSH installation and plugin dependencies`)
}

/**
 * Locate the host's schemastery through the main DSH package and describe
 * the source that will actually be imported.
 */
export function resolveSchemaSource() {
  const anchor = realpathSync(fileURLToPath(import.meta.resolve(`${app}/package.json`)))
  const cli = readPackage(anchor)
  if (cli.name !== app || !hostVersions.includes(cli.version)) incompatible(`anchor ${cli.name}@${cli.version}`)
  const cliRange = cli.dependencies?.[library] ?? cli.optionalDependencies?.[library] ?? cli.peerDependencies?.[library]
  const file = realpathSync(createRequire(anchor).resolve(`${library}/package.json`))
  const pkg = readPackage(file)
  // The version must satisfy both this package's peer range and the range
  // the CLI itself declares, so a profile copy of another line is never used.
  if (pkg.name !== library) incompatible(`resolved ${pkg.name}`)
  if (!inTildeRange(pkg.version, manifest.peerDependencies[library]) || !inTildeRange(pkg.version, cliRange)) {
    incompatible(`version ${pkg.version} outside ${manifest.peerDependencies[library]} and ${cliRange}`)
  }
  const target = pkg.exports?.['.']?.import
  const dir = dirname(file)
  if (target !== './lib/index.mjs') incompatible(`unexpected ESM entry ${JSON.stringify(target)}`)
  const entry = realpathSync(join(dir, target))
  if (!entry.startsWith(`${dir}${sep}`)) incompatible('ESM entry outside the package')
  return Object.freeze({ name: library, version: pkg.version, file, entry, anchor, anchorVersion: cli.version, cliRange })
}

export const schemaSource = resolveSchemaSource()
const z = (await import(pathToFileURL(schemaSource.entry).href)).default

function loose(schema) {
  return z.union([schema, z.any()])
}

function field(type, fallback, description) {
  const base = type === 'boolean' ? z.boolean()
    : type === 'array' ? z.array(z.string())
      : type === 'number' || type === 'integer' ? z.number()
        : z.string()
  return loose(base).default(fallback).description(description)
}

// Only shapes the value and supplies defaults. The runtime value comes from
// this package's layered read (design 2.1); a `mode` the host fills in here
// never reaches the guidance engine, and legacy `enabled`/`tools` keys pass
// through `loose` untouched.
const guidanceAndToolsSchema = loose(z.object({
  mode: z.union(['off', 'all', 'perPreset']).default('off'),
  presets: z.any().default({}),
})).default({ mode: 'off', presets: {} })

export const settingsShape = z.object({
  defaultYieldMs: field('number', DEFAULTS.defaultYieldMs, 'Default first wait (ms)'),
  minYieldMs: field('number', DEFAULTS.minYieldMs, 'Minimum first wait (ms)'),
  maxYieldMs: field('number', DEFAULTS.maxYieldMs, 'Maximum first wait (ms)'),
  defaultWaitMs: field('number', DEFAULTS.defaultWaitMs, 'Duration shown in wait examples (ms)'),
  minWaitMs: field('number', DEFAULTS.minWaitMs, 'Minimum wait per call (ms)'),
  maxWaitMs: field('number', DEFAULTS.maxWaitMs, 'Maximum wait per call (ms)'),
  pollIntervalMs: field('number', DEFAULTS.pollIntervalMs, 'Subagent status check interval (ms)'),
  maxResultChars: field('integer', DEFAULTS.maxResultChars, 'Result character limit'),
  workflowProgressLog: field('boolean', DEFAULTS.workflowProgressLog, 'Send workflow progress to the agent'),
  fullCommandEcho: field('boolean', DEFAULTS.fullCommandEcho, 'Attach the original command or script for the agent'),
  jobKind: field('string', DEFAULTS.jobKind, 'Command job type'),
  subagentProvider: field('string', DEFAULTS.subagentProvider, 'Subagent backend'),
  uiLang: field('string', DEFAULTS.uiLang, 'UI language'),
  agentLang: field('string', DEFAULTS.agentLang, 'Language sent to the agent'),
  boundPresets: field('array', [...DEFAULTS.boundPresets], 'Presets'),
  silentFailureGuard: field('boolean', DEFAULTS.silentFailureGuard, 'Warn when a command may not have run'),
  askTakeover: field('boolean', DEFAULTS.askTakeover, 'Enable async questions'),
  agentManageGoal: field('boolean', DEFAULTS.agentManageGoal, 'Let the agent resume a paused goal'),
  askTimeoutMs: field('number', DEFAULTS.askTimeoutMs, 'Initial wait for answers (ms)'),
  askExtendMs: field('number', DEFAULTS.askExtendMs, 'Time added per manual extension (ms)'),
  askAutoExtendMs: field('number', DEFAULTS.askAutoExtendMs, 'Time added when you start answering (ms)'),
  guidanceAndTools: guidanceAndToolsSchema,
})

const agentOptionsSchema = loose(z.object({
  provider: z.string(),
  model: z.string(),
  reasoningEffort: z.string(),
  maxTokens: z.number(),
}))

export const Config = z.object({
  // Keep the volatile path fixed, including when a damaged value needs replacement.
  settings: loose(settingsShape).default({}).volatile().description('Async tool settings'),
  toolName: loose(z.string()),
  agentOptions: agentOptionsSchema,
  agentPreset: loose(z.string()),
  allowedAgentPresets: loose(z.array(z.string())),
})
