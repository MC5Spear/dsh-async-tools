import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const supported = ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.3.0-rc.1'];

test('package manifest declares the exact 0.3.0 RC admission set', () => {
  assert.equal(manifest.name, 'dsh-async-tools');
  assert.match(manifest.version, /\+dsh\.0\.3\.0$/);
  const dshPeers = Object.keys(manifest.peerDependencies).filter(n => n === '@deepseek-ai/dsh' || n.startsWith('@deepseek-ai/dsh-'));
  assert.ok(dshPeers.includes('@deepseek-ai/dsh'));
  assert.equal(Object.hasOwn(manifest.engines, 'dsh'), false);
  assert.equal(manifest.engines.node, '^24.22.3 || >=26.13.1');
  for (const name of dshPeers) assert.equal(manifest.peerDependencies[name], supported.join(' || '), name);
  for (const name of Object.keys(manifest.peerDependencies)) assert.equal(manifest.peerDependenciesMeta[name]?.optional, true, name);
  assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], '~4.2.0');
  assert.equal(manifest.peerDependencies['@deepseek-ai/cordis-plugin-timer'], '~1.3.0');
  assert.equal(manifest.peerDependencies['@deepseek-ai/cordis-plugin-include'], '~1.2.0');
  assert.equal(manifest.peerDependencies['@deepseek-ai/schemastery'], '~3.20.0');
  assert.deepEqual(manifest.dependencies, { zod: '4.6.6' });
  assert.deepEqual(manifest.exports['./locale/en.json'], './locale/en.json');
  assert.deepEqual(manifest.exports['./locale/zh.json'], './locale/zh.json');
  assert.equal(manifest.dsh.bundle.patch.length, 3);
  assert.equal(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-session'), true);
});

test('settings defaults, limits and relation checks match the approved contract', async () => {
  const { DEFAULTS, LIMITS, GUIDANCE_IDS, validateSettings, clampedYield, clampedWait } = await import('../lib/config.js');
  assert.equal(DEFAULTS.defaultYieldMs, 20000);
  assert.equal(DEFAULTS.minYieldMs, 20000);
  assert.equal(DEFAULTS.maxYieldMs, 600000);
  assert.equal(DEFAULTS.defaultWaitMs, 30000);
  assert.equal(DEFAULTS.minWaitMs, 20000);
  assert.equal(DEFAULTS.maxWaitMs, 600000);
  assert.equal(DEFAULTS.pollIntervalMs, 500);
  assert.equal(DEFAULTS.maxResultChars, 12000);
  assert.equal(DEFAULTS.workflowProgressLog, false);
  assert.equal(DEFAULTS.fullCommandEcho, false);
  assert.equal(DEFAULTS.jobKind, 'async-command');
  assert.equal(DEFAULTS.subagentProvider, 'spawn');
  assert.equal(DEFAULTS.uiLang, 'auto');
  assert.equal(DEFAULTS.agentLang, 'en');
  assert.deepEqual([...DEFAULTS.boundPresets], ['dsh-async', 'dsh-async-create']);
  assert.equal(DEFAULTS.askTimeoutMs, 180000);
  assert.equal(DEFAULTS.askExtendMs, 180000);
  assert.equal(DEFAULTS.askAutoExtendMs, 180000);
  assert.equal(GUIDANCE_IDS.length, 16);
  assert.deepEqual(LIMITS.askTimeoutMs, { min: 10000, max: 600000 });
  assert.deepEqual(LIMITS.duration, { min: 1, max: 2147483647 });
  assert.deepEqual(LIMITS.maxResultChars, { min: 1, max: 1000000 });
  const valid = { ...DEFAULTS, boundPresets: [...DEFAULTS.boundPresets] };
  assert.deepEqual(validateSettings(valid), []);
  assert.ok(validateSettings({ ...valid, minYieldMs: 700000 }).length > 0);
  assert.ok(validateSettings({ ...valid, defaultYieldMs: 10000 }).length > 0);
  assert.ok(validateSettings({ ...valid, pollIntervalMs: 700000 }).length > 0);
  assert.ok(validateSettings({ ...valid, maxResultChars: 0 }).length > 0);
  assert.ok(validateSettings({ ...valid, askTimeoutMs: 9999 }).length > 0);
  assert.equal(clampedYield(valid, undefined), 20000);
  assert.equal(clampedYield(valid, 1000), 20000);
  assert.equal(clampedYield(valid, 1000000), 600000);
  assert.equal(clampedWait(valid, 1000), 20000);
  assert.equal(clampedWait(valid, 1000000), 600000);
});

test('tool descriptions are built from the approved 5.8 copy templates', async () => {
  const { buildToolText, stateFrom } = await import('../lib/descriptions.js');
  const { DEFAULTS } = await import('../lib/config.js');
  const state = stateFrom({
    settings: { ...DEFAULTS, boundPresets: [...DEFAULTS.boundPresets] },
    agentLang: 'zh',
    shell: 'PowerShell',
    escalationModes: ['workspace-write', 'danger-full-access'],
    silentFailureGuard: true,
    hasAsyncAgent: true,
    hasJobList: true,
    hasJobKill: true,
    backendName: 'spawn',
    backendSupportsModel: true,
    hasAsyncWait: true,
    hasModelDiscovery: true,
    inheritsParentContext: true,
    presetChoices: undefined,
    goalDisabled: false,
  });
  const run = buildToolText('async_run', state);
  assert.match(run.description, /运行一条 PowerShell 命令/);
  const workflow = buildToolText('async_workflow', state);
  assert.match(workflow.description, /工作流/);
  const goal = buildToolText('async_goal', state);
  assert.ok(goal.description.length > 0);
  const list = buildToolText('async_list_subagent_models', state);
  assert.ok(list.description.length > 0);
  const agent = buildToolText('async_agent', state);
  assert.ok(agent.parameters.provider !== undefined);
  const wait = buildToolText('async_wait', state);
  assert.ok(wait.description.length > 0);
});

test('silent-failure detection uses host denial anchors and only warns after confined execution', async () => {
  const sf = await import('../lib/silent-failure.js');
  assert.equal(sf.hasDenialAnchors('Failed to run: Access is denied'), true);
  assert.equal(sf.hasDenialAnchors('unable to run'), false);
  assert.equal(sf.hasCaptureForm('Get-ChildItem 2>&1'), true);
  assert.equal(sf.hasCaptureForm('$x = Get-ChildItem'), true);
  assert.equal(sf.hasCaptureForm('Get-ChildItem | Where-Object Length -gt 0'), false);
  assert.equal(sf.hasCaptureForm('Get-ChildItem | Out-Null'), true);
  const lang = 'en';
  const enabled = {
    settings: {},
    silentFailureGuard: true,
    escalationModes: ['workspace-write', 'danger-full-access'],
  };
  const proc = {
    sandbox: { mode: 'workspace-write', denied: false, enforcement: 'windows-acl' },
  };
  const emptyCollector = { text: () => '' };
  const notes = sf.silentFailureNotes({
    guard: true, lang, proc, collector: emptyCollector, escalated: false,
    escalationModes: enabled.escalationModes,
    command: 'Get-ChildItem 2>&1',
  });
  assert.ok(notes.length > 0);
  const denied = {
    sandbox: { mode: 'workspace-write', denied: true, enforcement: 'windows-acl' },
  };
  const deniedCollector = { text: () => 'Failed to run because Access is denied' };
  const deniedNotes = sf.silentFailureNotes({
    guard: true, lang, proc: denied, collector: deniedCollector, escalated: false,
    escalationModes: enabled.escalationModes,
    command: 'Get-ChildItem 2>&1',
  });
  assert.ok(deniedNotes.length > 0);
  const off = sf.silentFailureNotes({
    guard: false, lang, proc, collector: emptyCollector, escalated: false,
    escalationModes: enabled.escalationModes,
    command: 'Get-ChildItem 2>&1',
  });
  assert.deepEqual(off, []);
});

const hostTest = await hostTestFor('../lib/list-models.js');

hostTest('host preflight admits the selected CLI and exactly the five declared RCs without exemptions', async () => {
  const { evaluatePluginCompatibility, getDshRuntimeVersion } = await import('@deepseek-ai/dsh-app-boot');
  const cli = JSON.parse(readFileSync(join(process.env.DSAT_HOST_MODULES, '@deepseek-ai/dsh/package.json'), 'utf8'));
  assert.equal(cli.name, '@deepseek-ai/dsh');
  assert.equal(cli.version, process.env.DSAT_HOST_VERSION);
  assert.equal(getDshRuntimeVersion(), cli.version);
  assert.ok(supported.includes(cli.version));
  assert.equal(evaluatePluginCompatibility(manifest), undefined);
  for (const version of supported) assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version);
  for (const version of ['0.2.2-rc.5', '0.3.0-rc.0', '0.3.0-rc.6', '0.3.0', '0.3.1']) {
    const rejection = evaluatePluginCompatibility(manifest, {}, version);
    assert.equal(rejection?.exempted, false, version);
    assert.equal(rejection.requirements[cli.name], supported.join(' || '));
  }
});

hostTest('async_list_subagent_models lists providers, searches, paginates and reports target applicability', async () => {
  const { createListModelsTool } = await loadOfflineSafe('../lib/list-models.js');
  const { DEFAULTS } = await import('../lib/config.js');
  const configView = {
    settings: { ...DEFAULTS, boundPresets: [...DEFAULTS.boundPresets] },
    agentLang: 'en',
    degradedDetail: null,
  };
  const backend = { continuable: true, capabilities: { agentOptions: true } };
  let agentDef;
  const listDef = { name: 'async_list_subagent_models', parameters: {} };
  const toolsService = {
    get(name) {
      if (name === 'async_agent') return agentDef;
      return undefined;
    },
    getAll() { return [agentDef, listDef]; },
  };
  const llm = {
    listProviders() { return [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }]; },
    async listModels(id) {
      if (id === 'alpha') return [{ provider: 'alpha', id: 'm1', name: 'Model One', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' } }];
      if (id === 'beta') return [{ provider: 'beta', id: 'm2', name: 'Model Two' }];
      throw new Error('unknown provider');
    },
    async resolveModelInfo(provider, model) {
      if (provider === 'alpha' && model === 'm1') {
        return { provider, id: model, name: 'Model One', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' } };
      }
      if (provider === 'beta' && model === 'm2') return { provider, id: model, name: 'Model Two' };
      const error = new Error('model not listed');
      error.code = 'UNKNOWN_MODEL';
      throw error;
    },
  };
  const policy = {
    state: 'enabled',
    routes: [
      { provider: 'alpha', model: 'm1' },
      { provider: 'gamma', model: 'g1' },
    ],
  };
  const ctx = {
    get(name) {
      if (name === 'subagents') return { getProvider: () => backend };
      if (name === 'llm') return llm;
      if (name === 'tools') return toolsService;
      if (name === 'subagentModelSelection') return { allowedRoutes: () => [{ provider: 'alpha', model: 'm1' }, { provider: 'gamma', model: 'g1' }] };
      return undefined;
    },
  };
  agentDef = (await import('../lib/agent.js')).createAgentTool(ctx, configView);
  const tool = createListModelsTool(ctx, configView);
  let declared = true;
  const exec = { agent: {}, toolStep: { declares: () => declared } };

  const providers = await tool.execute({}, exec);
  assert.equal(providers.mode, 'providers');
  assert.equal(providers.verdict, 'allowed');
  assert.equal(providers.target, 'async_agent');
  assert.equal(providers.entries.length, 3);
  const byId = Object.fromEntries(providers.entries.map(e => [e.id, e]));
  assert.equal(byId.alpha.countKind, 'allowed');
  assert.equal(byId.alpha.count, 1);
  assert.equal(byId.beta.countKind, 'catalog');
  assert.equal(byId.gamma.source, 'allow-list');
  for (const provider of providers.entries) {
    const matches = await tool.execute({ query: provider.id }, exec);
    const row = matches.entries.find(entry => entry.kind === 'provider' && entry.id === provider.id);
    assert.equal(row.countKind, provider.countKind);
    assert.equal(row.count, provider.count);
  }
  assert.match(providers.version, /^[0-9a-f]+$/);
  const renderedProviders = tool.output.render({}, providers)[0].text;
  assert.match(renderedProviders, /Subagent model providers/);
  assert.match(renderedProviders, /async_agent/);

  const search = await tool.execute({ query: 'm1' }, exec);
  assert.equal(search.mode, 'search');
  assert.ok(search.entries.some(e => e.provider === 'alpha' && e.id === 'm1'));
  assert.ok(search.entries.every(e => /m1/i.test(`${e.provider}/${e.id}/${e.name}`)));

  const detail = await tool.execute({ provider: 'alpha', model: 'm1' }, exec);
  assert.equal(detail.mode, 'detail');
  assert.equal(detail.modelInfo.reasoning.defaultEffort, 'high');
  const renderedDetail = tool.output.render({}, detail)[0].text;
  assert.match(renderedDetail, /alpha\/m1/);
  assert.match(renderedDetail, /high/);

  const unlistedAllowed = await tool.execute({ provider: 'gamma', model: 'g1' }, exec);
  assert.equal(unlistedAllowed.modelInfo.id, 'g1');
  assert.match(tool.output.render({}, unlistedAllowed)[0].text, /gamma\/g1/);

  const unlistedDenied = await tool.execute({ provider: 'beta', model: 'zzz' }, exec);
  assert.equal(unlistedDenied.modelInfo, undefined);
  assert.equal(unlistedDenied.entries.length, 0);

  await assert.rejects(() => tool.execute({ model: 'm1' }, exec), /provider/i);
  await assert.rejects(() => tool.execute({ provider: 'alpha', model: 'm1', query: 'm1' }, exec), /model/);

  const paged = await tool.execute({ page_size: 1, page: 1 }, exec);
  assert.equal(paged.entries.length, 1);
  assert.equal(paged.has_next, true);
  assert.ok(paged.next);
  await assert.rejects(() => tool.execute({ page_size: 1, page: 2 }, exec), /version/);
  const page2 = await tool.execute({ page_size: 1, page: 2, version: paged.version }, exec);
  assert.equal(page2.entries.length, 1);
  assert.notEqual(page2.entries[0].id, paged.entries[0].id);
  await assert.rejects(() => tool.execute({ page_size: 1, page: 2, version: 'stale' }, exec), /changed|version|new/i);

  declared = false;
  const restricted = await tool.execute({}, exec);
  assert.equal(restricted.verdict, 'notAllowed');
  assert.match(tool.output.render({}, restricted)[0].text, /async_agent/);
});

hostTest('async_list_subagent_models reports unconfirmed when settings or step cannot be read', async () => {
  const { createListModelsTool } = await loadOfflineSafe('../lib/list-models.js');
  const { DEFAULTS } = await import('../lib/config.js');
  const configView = { settings: { ...DEFAULTS, boundPresets: [...DEFAULTS.boundPresets] }, agentLang: 'en' };
  const backend = { continuable: true, capabilities: { agentOptions: true } };
  let agentDef;
  const llm = { listProviders: () => [{ id: 'alpha', name: 'A' }], listModels: async () => [{ provider: 'alpha', id: 'm1', name: 'M1' }], resolveModelInfo: async (p, m) => ({ provider: p, id: m, name: m }) };
  let service = undefined;
  const ctx = {
    get(name) {
      if (name === 'subagents') return { getProvider: () => backend };
      if (name === 'llm') return llm;
      if (name === 'tools') return { get: () => agentDef, getAll: () => [agentDef] };
      if (name === 'subagentModelSelection') return service;
      return undefined;
    },
  };
  agentDef = (await import('../lib/agent.js')).createAgentTool(ctx, configView);
  const tool = createListModelsTool(ctx, configView);
  const outside = await tool.execute({}, { agent: {} });
  assert.equal(outside.verdict, 'unconfirmed');
  service = { allowedRoutes: () => { throw new Error('boom'); } };
  const broken = await tool.execute({}, { agent: {}, toolStep: { declares: () => true } });
  assert.equal(broken.verdict, 'unconfirmed');
  service = { allowedRoutes: () => undefined };
  const off = await tool.execute({}, { agent: {}, toolStep: { declares: () => true } });
  assert.equal(off.verdict, 'notAllowed');
  service = { allowedRoutes: () => { const e = new Error('bad'); e.code = 'INVALID_MODEL_SELECTION_SETTINGS'; throw e; } };
  const invalid = await tool.execute({}, { agent: {}, toolStep: { declares: () => true } });
  assert.equal(invalid.verdict, 'notAllowed');
});
