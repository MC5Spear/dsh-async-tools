import { test } from 'node:test';
import { getCallSites } from 'node:util';
import { basename } from 'node:path';
import { assertHost, assertOffline, hostRoot } from '../tools/_host-resolve.mjs';
import { HOST_SKIP_REASON } from '../tools/_test-policy.mjs';

if (hostRoot) assertHost();
else assertOffline();

// Decide before import. A broken transitive import is always a failure.
export async function loadOfflineSafe(specifier) {
  if (hostRoot) return import(specifier);
}

export async function hostTestFor(...specifiers) {
  await Promise.all(specifiers.map(loadOfflineSafe));
  return hostTestByProbe(!hostRoot);
}

export function hostTestByProbe(absent) {
  if (absent !== !hostRoot) throw Error('host fixture does not match the selected environment');
  return (name, fn) => {
    const file = basename(getCallSites(2)[1].scriptName);
    return test(`[host:${file}] ${name}`, { skip: absent ? HOST_SKIP_REASON : false }, fn);
  };
}
