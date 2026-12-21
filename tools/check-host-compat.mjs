import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { assertHost, assertOffline, hostRoot, packageRoot, root, verifyEntry, versions } from './_host-resolve.mjs';

const app = '@deepseek-ai/dsh';
// Paired peers are supplied by the host installation; only zod is installed.
const paired = {
  '@deepseek-ai/cordis': '~4.2.0',
  '@deepseek-ai/cordis-plugin-timer': '~1.3.0',
  '@deepseek-ai/cordis-plugin-include': '~1.2.0',
  '@deepseek-ai/schemastery': '~3.20.0',
};
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));

// `~a.b.c` admits a.b.c and later patches of the same minor line.
function tilde(version, range) {
  assert.match(range, /^~\d+\.\d+\.\d+$/, `not a tilde range: ${range}`);
  const [major, minor, patch] = version.split('.').map(Number);
  const [a, b, c] = range.slice(1).split('.').map(Number);
  return major === a && minor === b && patch >= c;
}

function checkManifest() {
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  assert.ok((major === 24 && (minor > 22 || minor === 22 && patch >= 3)) || major > 26 ||
    (major === 26 && (minor > 13 || minor === 13 && patch >= 1)), process.version);
  assert.equal(manifest.engines.node, '^24.22.3 || >=26.13.1');
  assert.match(manifest.version, /^\d+\.\d+\.\d+(?:-alpha\.\d+)?\+dsh\.0\.3\.0$/);
  assert.deepEqual(manifest.dependencies, { zod: '4.6.6' });
  const peers = manifest.peerDependencies;
  assert.deepEqual(Object.keys(manifest.peerDependenciesMeta).sort(), Object.keys(peers).sort());
  for (const name of [app, '@deepseek-ai/dsh-agent-default-model', ...Object.keys(paired)]) assert.ok(name in peers, name);
  for (const [name, range] of Object.entries(peers)) {
    assert.ok(name in paired || /^@deepseek-ai\/dsh(?:-|$)/.test(name), name);
    assert.equal(range, paired[name] ?? versions.join(' || '), name);
    assert.equal(manifest.peerDependenciesMeta[name].optional, true, name);
  }
  console.log(process.execPath, process.version, manifest.version, digest(join(root, 'package.json')));
}

function checkRange(name, range, file) {
  const pkg = json(file);
  assert.equal(pkg.name, name);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  if (range.startsWith('~')) assert.ok(tilde(pkg.version, range), `${name}@${pkg.version} outside ${range}`);
  else assert.equal(pkg.version, range, name);
  console.log(name, pkg.version, realpathSync(file));
  return pkg;
}

async function main() {
  checkManifest();
  let expected = process.env.DSAT_HOST_VERSION;
  const args = process.argv.slice(2);
  while (args.length) {
    const key = args.shift(), value = args.shift();
    assert.ok(value, `missing ${key} value`);
    if (key === '--host-version') expected = value;
    else if (key === '--host-root') assert.equal(realpathSync(resolve(value)), hostRoot);
    else throw Error(`unknown argument: ${key}`);
  }
  if (!hostRoot) {
    assertOffline();
    assert.equal(expected, undefined);
    for (const [name, range] of Object.entries(manifest.dependencies)) {
      const dir = realpathSync(join(root, 'node_modules', name));
      checkRange(name, range, join(dir, 'package.json'));
      await import(name);
    }
    console.error('[host-compat] DSH host unavailable offline');
    process.exitCode = 2;
    return;
  }
  assertHost();
  const dsh = join(packageRoot(app), 'package.json');
  const cli = json(dsh);
  const actual = cli.version;
  assert.equal(actual, expected);
  // Paired peers must satisfy this package's peer range. The CLI's own range
  // is compared only when the CLI declares the package directly.
  for (const [name, range] of Object.entries(paired)) {
    const pkg = checkRange(name, range, join(packageRoot(name), 'package.json'));
    const cliRange = cli.dependencies?.[name] ?? cli.optionalDependencies?.[name] ?? cli.peerDependencies?.[name];
    if (cliRange !== undefined) assert.ok(tilde(pkg.version, cliRange), `${name}@${pkg.version} outside CLI range ${cliRange}`);
    console.log('CLI range', name, cliRange ?? '(not a direct dependency)');
  }
  checkRange('zod', manifest.dependencies.zod, join(packageRoot('zod'), 'package.json'));
  // The host's zod is the copy its agent package resolves to.
  const agent = join(packageRoot('@deepseek-ai/dsh-agent'), 'package.json');
  assert.equal(json(agent).dependencies?.zod, manifest.dependencies.zod);
  verifyEntry('zod', createRequire(agent).resolve('zod/package.json'));
  // schemastery is reached through the CLI's own package, not a bare import.
  const schemaFile = realpathSync(createRequire(dsh).resolve('@deepseek-ai/schemastery/package.json'));
  assert.equal(schemaFile, realpathSync(join(packageRoot('@deepseek-ai/schemastery'), 'package.json')));
  assert.equal(json(schemaFile).exports?.['.']?.import, './lib/index.mjs');
  verifyEntry('@deepseek-ai/schemastery', join(dirname(schemaFile), 'lib/index.mjs'));
  for (const [owner, dependency] of [['dsh-config-editor', 'yaml'], ['dsh', 'js-yaml']]) {
    const require = createRequire(join(packageRoot(`@deepseek-ai/${owner}`), 'package.json'));
    const file = require.resolve(dependency);
    verifyEntry(dependency, file);
    require(dependency);
    console.log(dependency, file, digest(file));
  }
  const web = packageRoot('@deepseek-ai/dsh-web-app');
  const lock = join(hostRoot, '.package-lock.json');
  for (const file of [dsh, ...(existsSync(lock) ? [lock] : []), ...['standard', 'cordis'].map(id => join(web, `presets/${id}.patch.yml`)),
    join(packageRoot('@deepseek-ai/dsh-client-ui-primitives'), 'src/client/settings-form/form-model.ts'),
    join(packageRoot('@deepseek-ai/dsh-config-editor'), 'lib/index.js'), join(packageRoot('@deepseek-ai/dsh-official-bundles'), 'lib/index.js')]) console.log(file, digest(file));
  console.log('[host-compat] OK', actual, hostRoot);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
