import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { HOST_SKIP_REASON } from './_test-policy.mjs';
import { root, hostRoot } from './_host-resolve.mjs';

// A reviewed fingerprint per file keeps parameterized cases in the comparison
// without maintaining a second copy of the test names. Never record on failure.
export default async function* report(source, record = false) {
  const files = readdirSync(join(root, 'test')).filter(f => f.endsWith('.test.mjs')).sort();
  const groups = new Map(files.map(file => [file, new Set()]));
  const parents = [];
  let failed = false, passed = 0, skipped = 0, finished = false;
  for await (const { type, data } of source) {
    if (type === 'test:summary' && !data.file) finished = data.success;
    if (type === 'test:start') parents[data.nesting] = data.name;
    if (type === 'test:fail' || data.todo) {
      yield `${type}: ${data.name}: ${inspect(data.details?.error, { depth: 4 })}\n`;
      failed = true;
    }
    if (type !== 'test:pass' || data.details?.type === 'suite') continue;
    const tag = /^\[host:([^\]]+)\] /.exec(data.name);
    const file = tag?.[1] ?? basename(data.file ?? '');
    const cases = groups.get(file);
    const id = JSON.stringify([...parents.slice(0, data.nesting), data.name.replace(/^\[host:[^\]]+\] /, '')]);
    const reason = tag && !hostRoot ? HOST_SKIP_REASON : undefined;
    if (!cases || cases.has(id) || data.skip !== reason) {
      failed = true;
      yield `unexpected, duplicate or incorrectly skipped: ${file} ${id} (${data.skip})\n`;
    }
    cases?.add(id);
    if (data.skip) { skipped++; yield `SKIP ${file} ${id}: ${data.skip}\n`; }
    else passed++;
    if (tag) cases?.add(`host:${id}`);
  }
  const baseline = join(root, 'test', 'cases.json');
  const result = {};
  for (const [file, cases] of groups) {
    if (!cases.size) { failed = true; yield `no cases: ${file}\n`; }
    result[file] = createHash('sha256').update(JSON.stringify([...cases].sort())).digest('hex');
  }
  if (record === true && hostRoot && finished && !failed && passed && !skipped) {
    // A successful summary alone cannot override a nonzero native exit code.
    process.once('exit', code => {
      if (code === 0) writeFileSync(baseline, JSON.stringify(result, null, 2) + '\n');
    });
  } else {
    const expected = JSON.parse(readFileSync(baseline, 'utf8'));
    for (const file of new Set([...files, ...Object.keys(expected)])) {
      if (result[file] !== expected[file]) { failed = true; yield `case inventory mismatch: ${file}\n`; }
    }
  }
  yield `pass ${passed}, skip ${skipped}, successful completion ${finished}\n`;
  if (!finished || failed || !passed) {
    process.exitCode ||= 1;
    yield 'test inventory or run failed\n';
  }
}
