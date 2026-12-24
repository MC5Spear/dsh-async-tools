// Development only. Never search a profile, global installation or another RC.
import { existsSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve as absolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import manifest from '../package.json' with { type: 'json' };

export const versions = ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.3.0-rc.1'];
const local = createRequire(import.meta.url);
const hostNames = new Set([...Object.keys(manifest.peerDependencies), ...manifest.dsh.client.inject,
  '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-config-editor']);
export const root = absolute(import.meta.dirname, '..');
export const hostRoot = process.env.DSAT_HOST_MODULES === undefined ? undefined : realpathSync(process.env.DSAT_HOST_MODULES);
const anchor = hostRoot && pathToFileURL(join(hostRoot, '__dsat__.js')).href;
const json = file => JSON.parse(readFileSync(file, 'utf8'));

export function assertOffline() {
  if (hostRoot || process.env.DSAT_HOST_VERSION || process.env.NODE_PATH || process.env.NODE_OPTIONS) {
    throw Error('offline requires no host anchor, NODE_PATH or NODE_OPTIONS');
  }
  for (const dir of local.resolve.paths('@deepseek-ai/dsh')) {
    const scope = join(dir, '@deepseek-ai');
    if (existsSync(scope) && readdirSync(scope).some(n => /^(dsh|cordis)(-|$)/.test(n))) {
      throw Error(`unexpected host package in ${scope}`);
    }
  }
  for (const name of hostNames) {
    try { import.meta.resolve(name); }
    catch (err) { if (err.code === 'ERR_MODULE_NOT_FOUND') continue; throw err; }
    throw Error(`unexpected host resolution: ${name}`);
  }
}

// Resolve the package directory through the chosen installation, including symlinks.
export function packageRoot(name) {
  const dir = realpathSync(join(hostRoot, name));
  const pkg = json(join(dir, 'package.json'));
  if (pkg.name !== name || (name.startsWith('@deepseek-ai/dsh') && pkg.version !== process.env.DSAT_HOST_VERSION)) {
    throw Error(`unexpected ${name} at ${dir}: ${pkg.name}@${pkg.version}, expected ${process.env.DSAT_HOST_VERSION}`);
  }
  return dir;
}

export function assertHost() {
  if (!hostRoot || !versions.includes(process.env.DSAT_HOST_VERSION)) throw Error('set DSAT_HOST_MODULES and DSAT_HOST_VERSION for this RC');
  for (const name of hostNames) packageRoot(name);
}

export function verifyEntry(name, file) {
  const expected = packageRoot(name);
  let dir = dirname(realpathSync(file));
  while (dir !== dirname(dir)) {
    const path = join(dir, 'package.json');
    if (existsSync(path) && json(path).name) break;
    dir = dirname(dir);
  }
  if (dir !== expected) throw Error(`mixed host: ${name} resolved from ${dir}, expected ${expected}`);
}

// registerHooks covers both import() and createRequire. Internal host dependencies
// use their own parent; compare the actual result rather than hiding a nested copy.
export function resolve(specifier, context, next) {
  const name = specifier.match(/^(@deepseek-ai\/[^/]+|zod|yaml|js-yaml)(?:\/|$)/)?.[1];
  if (!name || !anchor) return next(specifier, context);
  const parent = context.parentURL ?? '';
  const fromProject = !parent.includes('/node_modules/') || (name.startsWith('@deepseek-ai/dsh') && !parent.startsWith(pathToFileURL(hostRoot + '/').href));
  const entry = next(specifier, fromProject ? { ...context, parentURL: anchor } : context);
  if (fromProject || name.startsWith('@deepseek-ai/dsh') || hostNames.has(name) || name === 'zod' || name === '@deepseek-ai/schemastery') {
    verifyEntry(name, fileURLToPath(entry.url));
  }
  return entry;
}
