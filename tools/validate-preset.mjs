import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const root = resolve(import.meta.dirname, '..');
import { assertHost, assertOffline, hostRoot, packageRoot, verifyEntry } from './_host-resolve.mjs';
const shipped = hostRoot && join(packageRoot('@deepseek-ai/dsh-web-app'), 'presets');
const presets = [
  ['standard', 1, 'dsh-async', '异步模式', '适合日常编程。命令和子代理可在后台运行。'],
  ['cordis', 5, 'dsh-async-create', '异步创造模式', '适合开发 DSH 插件和预设，支持在后台运行任务。'],
];

// Keep expressions distinct from both strings and ordinary YAML mappings. Never evaluate them.
class Expression {
  constructor(source) { this.source = source; }
}

function loadYaml() {
  if (!hostRoot) {
    assertOffline();
    throw new Error('DSH preset baseline unavailable offline', { cause: 'offline' });
  }
  assertHost();
  const require = createRequire(join(packageRoot('@deepseek-ai/dsh'), 'package.json'));
  verifyEntry('js-yaml', require.resolve('js-yaml'));
  return require('js-yaml');
}

function compare(actual, expected, path, errors) {
  if (isDeepStrictEqual(actual, expected)) return;
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object'
      && Object.getPrototypeOf(actual) === Object.getPrototypeOf(expected)
      && (Array.isArray(expected) || expected.constructor === Object)) {
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if (Array.isArray(expected) && expected[key]?.id !== actual[key]?.id) {
        errors.push(`${path}[${key}]: expected row ${expected[key]?.id}, got ${actual[key]?.id}`);
        return; // One insertion shifts every subsequent row.
      }
      const label = Array.isArray(expected) ? `[${expected[key]?.id ?? key}]` : `.${key}`;
      compare(actual[key], expected[key], path + label, errors);
    }
  } else {
    errors.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function tool(id, inject) {
  return { id, name: 'dsh-async-tools', inject, config: { toolName: id } };
}

function expectedPatch(doc, [base, order, id, name, description], errors) {
  const preset = doc[0].insert[0];
  const plugins = preset.config.plugins;
  compare(doc, [{ insert: [{ id: `preset-${base}`, name: '@deepseek-ai/dsh-agent-preset',
    config: { id: base, order, plugins } }] }], base, errors);
  const changes = [];
  function change(object, key, from, to, label) {
    compare(object[key], from, `${base}.${label}.${key}`, errors);
    object[key] = to;
    changes.push(`${label}.${key} = ${JSON.stringify(to)}`);
  }
  function row(rows, key) {
    const matches = rows.filter(r => r.id === key);
    if (matches.length !== 1) throw new Error(`${base}: expected one ${key} row, found ${matches.length}`);
    return matches[0];
  }
  preset.id = `preset-${id}`;
  Object.assign(preset.config, { id, order: 5, name, description });
  changes.push(`${preset.id}: ${id}, order 5, ${name}, ${description}`);
  for (const [key, op] of [['tool-bash', '==='], ['tool-pwsh', '!==']]) {
    change(row(plugins, key), 'disabled', new Expression(`process.platform ${op} 'win32'`), true, key);
  }
  change(row(plugins, 'tool-jobs'), 'config', undefined, { inlineOutputBytes: 0 }, 'tool-jobs');
  const group = row(plugins, 'delegation').config;
  change(row(group, 'tool-subagent-control').config, 'interrupt', false, true, 'tool-subagent-control.config');
  change(row(group, 'workflow-ptc'), 'config', { provider: 'spawn' }, { provider: 'spawn', maxConcurrentAgents: 8 }, 'workflow-ptc.config');
  for (const key of ['tool-subagent', 'tool-subagent-fork', 'tool-workflow']) {
    change(row(group, key), 'disabled', undefined, true, key);
  }
  group.splice(group.indexOf(row(group, 'tool-workflow')) + 1, 0,
    tool('async_workflow', ['tools', 'jobs', 'workflowEngine', 'agentPresets']));
  changes.push('+ delegation.async_workflow after tool-workflow');
  const additions = [
    tool('async_run', ['tools', 'jobs', 'shell', 'shellEnv', 'workingDirectory']),
    tool('async_wait', ['tools', 'jobs', 'agents', 'subagents', 'agentPresets']),
    tool('async_agent', ['tools', 'subagents', 'agents', 'agentPresets']),
    tool('async_list_subagent_models', ['tools', 'agentPresets']),
  ];
  plugins.splice(plugins.indexOf(row(plugins, 'delegation')) + 1, 0, ...additions);
  changes.push(...additions.map(r => `+ ${r.id}`));
  preset.inject = ['asyncToolsHost'];
  changes.push(`${preset.id}.inject = ${JSON.stringify(['asyncToolsHost'])}`);
  return changes;
}

export function validate(directory = root, read = readFileSync) {
  const yaml = loadYaml();
  const schema = yaml.DEFAULT_SCHEMA.extend([new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar', construct: source => new Expression(source),
  })]);
  const parse = filename => yaml.load(read(filename, 'utf8'), { schema, filename });
  const errors = [];
  const report = [];
  compare(parse(join(directory, 'cordis.patch.yml')), [{ insert: [
    { id: 'async-tools-host', name: 'dsh-async-tools', inject: ['agentPresets', 'settings'] },
  ] }], 'cordis.patch.yml', errors);
  for (const spec of presets) {
    const [base, , id] = spec;
    const file = join(shipped, `${base}.patch.yml`);
    const expected = parse(file);
    const changes = expectedPatch(expected, spec, errors);
    const rel = `presets/${id}.patch.yml`;
    compare(parse(join(directory, rel)), expected, rel, errors);
    report.push(`${file} -> ${rel}`, ...changes.map(s => `  ${s}`));
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return report.join('\n');
}

if (import.meta.main) {
  try {
    const index = process.argv.indexOf('--root');
    console.log(validate(index === -1 ? root : resolve(process.argv[index + 1])));
    console.log('[preset-check] OK (host row + two 0.3.0 presets)');
  } catch (error) {
    console.error(`[preset-check] FAIL: ${error.message}`);
    process.exitCode = error.cause === 'offline' ? 2 : 1;
  }
}
