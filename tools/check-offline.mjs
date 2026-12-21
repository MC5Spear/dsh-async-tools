import './_offline.mjs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
for (const [file, diagnostic] of [
  ['check-host-compat.mjs', '[host-compat] DSH host unavailable offline'],
  ['validate-preset.mjs', '[preset-check] FAIL: DSH preset baseline unavailable offline'],
]) {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, file)], { encoding: 'utf8' });
  if (result.error) throw result.error;
  console.log(file, result.status, result.stdout, result.stderr);
  if (result.status !== 2 || result.stderr.trim() !== diagnostic) process.exitCode = 1;
}
