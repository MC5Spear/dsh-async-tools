import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { hostTestByProbe } from './_host-gate.mjs';
import { hostRoot, packageRoot } from '../tools/_host-resolve.mjs';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const host = hostRoot && join(packageRoot('@deepseek-ai/dsh-client-ui-primitives'), 'src/client/settings-form/form-model.ts');
export const test = await hostTestByProbe(!host);

export function setup(save, refresh, configure = () => {}, options = {}) {
  const ts = readFileSync(host, 'utf8').replace(/^import .*$/m, '').replaceAll('export ', '');
  const primitives = runInNewContext(stripTypeScriptTypes(ts, { mode: 'transform' }) + '\n;({ SettingsFormModel, settingsTextField, settingsNumberField })', {
    createSnapshotStore: value => ({ set(next) { value = next; }, getSnapshot: () => value }),
  });
  primitives.SettingsForm = props => ({ type: 'SettingsForm', props, children: [] });
  primitives.Tag = props => ({ type: 'Tag', props, children: [] });
  primitives.IconQuestionOutlineRegular = props => ({ type: 'IconQuestion', props, children: [] });
  primitives.IconInfoOutlineRegular = props => ({ type: 'IconInfo', props, children: [] });
  let hookSlots = [];
  let hookPos = 0;
  const react = { createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (_, read) => read(),
    useState(initial) {
      const pos = hookPos;
      hookPos += 1;
      if (!(pos in hookSlots)) hookSlots[pos] = initial;
      return [hookSlots[pos], next => {
        hookSlots[pos] = typeof next === 'function' ? next(hookSlots[pos]) : next;
      }];
    },
    useRef: value => ({ current: value }), useEffect: () => {},
    begin() { hookPos = 0; },
    resetHooks() { hookSlots = []; hookPos = 0; },
    ...(options.react ?? {}) };
  let api;
  const window = { navigator: { onLine: true }, ...(options.window ?? {}), __ModuleLoader__: { load({ factory }) {
    api = factory(id => id === 'react' ? react : id === 'react-dom' ? (options.reactDom ?? {}) : primitives);
  } } };
  runInNewContext(source.replace('return module.exports; } });', 'return {helpRequest, CopyRequest, SplitNotice, itemControls, repairNodes, PolicyDetails, hasSplitRestriction, createCardModel, createSettingsRuntime, fieldNodeOf, useUiLang, uiLangOf, PresetBindingBlock, TokenGuidanceBlock, TokenModeControl, legacyRepairNodes, SettingsShell, makeSaveBar, saveBarBodyOf, attachSaveBarBinding, removeSaveBarBinding, makeSaveBlock, normalizeTokenGuidance, normalizeGuidanceTools, tokenGuidanceProblem, saveFailureLabel, makeRuntimeDegradedNoteNode, issueReasonText, makeSaveFailureNode, makeBundleCard, repairLocationNodes, WhyDetails, nestedReasonKey, repairLines, readoutText, splitListCopy, formatSeconds, secondsTextOf, parseSecondsToMs, draftReadout, composeHint, pathLabel, GroupShell, ENUM_CSS, FIELD_BY_KEY, DICTIONARIES, FIELDS, TOKEN_MODES, PRESET_MODES, MODE_PATH, makeSpecs, fieldDefaultOf, collectNestedIssues}; } });'), { window });
  const settings = Object.fromEntries(api.FIELDS.map(({ key }) => [key, api.fieldDefaultOf(key)]));
  settings.guidanceAndTools = api.normalizeGuidanceTools({ enabled: true, presets: { A: {}, B: {} } });
  const snapshot = { revision: 1, writable: true, status: 'ready', value: { settings }, user: { settings: { jobKind: 'custom' } } };
  const scope = { getSnapshot: () => snapshot, subscribe: () => () => {} };
  const ctx = { configForms: { get: () => scope }, remote: { $host: { isLoopback: true } } };
  const runtime = api.createSettingsRuntime();
  const data = { settings, user: snapshot.user.settings, base: {}, sources: { jobKind: 'profile' },
    confirmed: true, writable: true, writeLayer: 'profile', layerVersion: 'v1', revision: 1,
    degraded: 'none', issues: [], goalConfirmed: true, toolStatus: {} };
  const read = () => ({ ...structuredClone(data), revision: snapshot.revision });
  const remote = {
    state: () => ({ ok: true, value: read() }),
    preview: () => ({ ok: true, value: read() }),
    save: async request => {
      const response = await save(request);
      if (response?.ok !== true || response.value) return response;
      const value = read();
      for (const { op, path: [, key], value: input } of request.ops) {
        if (op === 'set') { value.settings[key] = value.user[key] = input; value.sources[key] = value.writeLayer; }
        else if (key) { delete value.user[key]; value.sources[key] = 'default'; }
        if (key === 'agentManageGoal') value.goalConfirmed = true;
      }
      return { ok: true, value: { ...value, layerVersion: 'saved', issues: [], degraded: 'none' } };
    },
  };
  configure({ data, ctx, snapshot, remote });
  runtime.attach(remote);
  runtime.accept(read());
  const sync = () => runtime.accept(read());
  const card = api.createCardModel(ctx, runtime, () => remote, refresh);
  const catalog = { store: { subscribe: () => () => {},
    getSnapshot: () => ({ status: 'ready', items: [] }) }, refresh: () => {} };
  function renderCard(language = 'en') {
    const component = api.makeBundleCard(ctx, catalog, runtime, () => remote, undefined);
    return component({ view: 'page', t: key => api.DICTIONARIES[language][key] ?? key });
  }
  function bindings() {
    const node = api.PresetBindingBlock({ state: card.store.getSnapshot(), model: card.model,
      catalog: { store: { getSnapshot: () => ({ status: 'ready', items: ['A', 'B', 'C'].map(id => ({ id })) }) } },
      t: key => api.DICTIONARIES.en[key] ?? key });
    function flatten(n) {
      if (Array.isArray(n)) return n.flatMap(flatten);
      return n?.children ? [n, ...flatten(n.children)] : [n];
    }
    return flatten(node);
  }
  return { api, react, primitives, window, snapshot, ctx, data, remote, runtime, sync, card,
    actions: card.model.actions(), state: card.store.getSnapshot, bindings, renderCard };
}

export const settle = () => new Promise(resolve => setImmediate(resolve));
