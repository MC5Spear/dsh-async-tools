import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import { validate } from '../tools/validate-preset.mjs';

import { hostTestFor } from './_host-gate.mjs';
const check = await hostTestFor();
check('compare both presets with the selected Web host, including approved changes', () => {
  const report = validate();
  for (const base of ['standard', 'cordis']) {
    assert.ok(report.includes(join('@deepseek-ai', 'dsh-web-app', 'presets', `${base}.patch.yml`)));
  }
  for (const change of ['inlineOutputBytes', 'interrupt = true', 'maxConcurrentAgents":8}', '+ async_run', '+ async_wait',
    '+ async_agent', '+ async_list_subagent_models', '+ delegation.async_workflow']) {
    assert.equal(report.split(change).length - 1, 2, change);
  }
  for (const change of ['preset-dsh-async.inject = ["asyncToolsHost"]', 'preset-dsh-async-create.inject = ["asyncToolsHost"]']) {
    assert.equal(report.split(change).length - 1, 1, change);
  }
});

check('reject drift in workflow-ptc concurrency slot of either preset', () => {
  for (const file of ['dsh-async.patch.yml', 'dsh-async-create.patch.yml']) {
    const read = (path, encoding) => {
      const text = readFileSync(path, encoding);
      return basename(path) === file ? text.replace('maxConcurrentAgents: 8', 'maxConcurrentAgents: 4') : text;
    };
    assert.throws(() => validate(undefined, read), /workflow-ptc.*config/);
  }
});

test('both presets pin the workflow engine concurrency slot to the default subagent limit', () => {
  for (const file of [standard, creator]) {
    const text = readFileSync(new URL(`../presets/${file}`, import.meta.url), 'utf8');
    const rows = text.split(/\n\s+- id: /);
    const row = rows.find(block => block.startsWith('workflow-ptc\n'));
    assert.ok(row, file);
    assert.match(row, /\n\s+config:\s*\n\s+provider:\s*spawn\s*\n\s+maxConcurrentAgents:\s*8\s*(?:\n|$)/, file);
  }
});

for (const file of ['dsh-async.patch.yml', 'dsh-async-create.patch.yml']) {
  for (const [label, drift, diagnostic] of [
    ['missing inject', '      inject: [asyncToolsHost]\n', /inject/],
    ['extra inject entry', 'inject: [asyncToolsHost]', /inject\[1\]/],
  ]) {
    check(`reject ${label} on the preset declaration row of ${file}`, () => {
      const read = (path, encoding) => {
        const text = readFileSync(path, encoding);
        return path.endsWith(join('presets', file)) ? text.replace(drift, label === 'missing inject' ? '' : 'inject: [asyncToolsHost, agentPresets]') : text;
      };
      assert.throws(() => validate(undefined, read), diagnostic);
    });
  }
}

const standard = 'dsh-async.patch.yml';
const creator = 'dsh-async-create.patch.yml';
for (const [file, before, after, diagnostic] of [
  ['host', '      inject:', '      config: {toolName: async_run}\n      inject:', /async-tools-host.*config.*toolName/],
  ['standard.patch.yml', 'maxBytes: 65536', 'maxBytes: 100', /agent-instructions.*maxBytes/],
  ['cordis.patch.yml', 'interrupt: false', 'interrupt: true', /cordis.tool-subagent-control.config.interrupt/],
  [standard, 'inlineOutputBytes: 0', 'inlineOutputBytes: 1', /tool-jobs.*inlineOutputBytes/],
  [creator, '!!js "!ctx', '"!ctx', /tool-plugin-manager.*disabled/],
  [standard, 'order: 5', 'order: 5\n        agents: []', /agents/],
  [creator, 'workflowEngine: true', 'workflowEngine: false', /delegation.*workflowEngine/],
  [standard, 'tools, jobs, shell', 'tools, shell', /async_run.*inject/],
  [creator, '- id: tool-ask-user', '- id: async_goal\n          - id: tool-ask-user', /async_goal/],
  [standard, 'Stay in plan mode', 'Leave plan mode', /plan-mode.*section/],
]) {
  check(`reject drift in ${file}: ${before}`, () => {
    const read = (path, encoding) => {
      const text = readFileSync(path, encoding);
      const key = path.endsWith(join('presets', basename(path))) ? basename(path) : 'host';
      if (file !== key) return text;
      return text.replace(before, after);
    };
    assert.throws(() => validate(undefined, read), diagnostic);
  });
}
