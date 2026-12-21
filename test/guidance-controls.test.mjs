import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { hostTestFor } from './_host-gate.mjs';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

// 轻量模型 Token 消耗优化与适用预设的设置块用同一套 React 桩：`useState(false)`
// 的槽位跨渲染保留，供折叠按钮与「原文 ▾」展开；夹具不实现 React 调度，测试用
// 直接调用组件后展平树的方式核对结构与操作。
function fixture() {
  let slots = {};
  let cursor = 0;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (_, read) => read(),
    useState(initial) {
      const pos = cursor++;
      if (initial === false && !(pos in slots)) slots[pos] = false;
      if (initial === null && !(pos in slots)) slots[pos] = null;
      if (!(pos in slots)) slots[pos] = initial;
      return [slots[pos], next => { slots[pos] = typeof next === 'function' ? next(slots[pos]) : next; }];
    },
    useRef: value => ({ current: value }),
    useEffect: () => {},
    begin() { cursor = 0; },
    reset() { slots = {}; cursor = 0; }
  };
  let api;
  const load = ({ factory }) => { api = factory(id => id === 'react' ? react : {}); };
  runInNewContext(source.replace(/return module\.exports; \} \}\);\s*$/,
    'return {TokenGuidanceBlock, TokenModeControl, PresetBindingBlock, FieldShell, GroupShell, WhyDetails, groupChevron, helpToggle, FoldReadout, DICTIONARIES, MODE_PATH, PRESETS_PATH, GUIDANCE_IDS, policyOf}; } });'),
    { window: { __ModuleLoader__: { load } } });
  return { api, react };
}

function flatten(node) {
  if (Array.isArray(node)) return node.flatMap(flatten);
  return node?.children ? [node, ...flatten(node.children)] : [node];
}
function expand(nodes) {
  return flatten(nodes).flatMap(node => {
    if (typeof node?.type !== 'function') return [node];
    const children = node.children?.length > 1 ? node.children : node.children?.[0];
    return expand(node.type({ ...node.props, children }));
  });
}
function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node !== 'object' || node.props?.hidden === true) return '';
  if (typeof node.type === 'function') return '';
  return textOf(node.children);
}

// 测试用运行时快照：两种设置块需要的字段、来源、权限与目录都显式给出，避免
// 依赖服务端分层实现（该实现由服务端测试覆盖）。
function makeState(api, options = {}) {
  const savedGuidance = options.savedGuidance ?? { mode: 'off', presets: {} };
  const draftGuidance = options.draftGuidance ?? savedGuidance;
  const savedBound = options.savedBound ?? [];
  const draftBound = options.draftBound ?? savedBound;
  const fields = [];
  const add = (path, extra = {}) => fields.push({
    path, source: 'profile', custom: true, writeLayer: 'profile', canSet: true, canUnset: true, ...extra
  });
  add(['settings', 'guidanceAndTools']);
  add(['settings', 'guidanceAndTools', 'mode']);
  for (const [presetId, entry] of Object.entries(draftGuidance.presets ?? {})) {
    add(['settings', 'guidanceAndTools', 'presets', presetId, 'mode']);
    for (const guidanceId of api.GUIDANCE_IDS) {
      add(['settings', 'guidanceAndTools', 'presets', presetId, 'guidance', guidanceId]);
    }
  }
  const itemsByPath = new Map();
  if (options.pendingClear) {
    itemsByPath.set(JSON.stringify(api.PRESETS_PATH), {
      nested: true, path: api.PRESETS_PATH, field: 'guidanceAndTools', op: { op: 'clearPresets' }
    });
  }
  const state = {
    shell: { writable: options.writable !== false, saving: false, available: true, dirty: true },
    runtime: { writeLayer: 'profile', canClearPresets: options.canClearPresets === true,
      sources: { guidanceAndTools: 'profile' }, fields, issues: [], user: {}, plan: [] },
    effective: { guidanceAndTools: savedGuidance, boundPresets: savedBound, agentLang: 'en' },
    fields: {
      guidanceAndTools: { text: JSON.stringify(draftGuidance) },
      boundPresets: { text: JSON.stringify(draftBound) },
      agentLang: { text: options.agentLangText ?? 'en' }
    },
    fieldDirty: { guidanceAndTools: true, agentLang: options.agentLangDirty === true },
    planEntries: { guidanceAndTools: 'set' },
    itemsByPath, fragment: {}, nestedIssues: [], issueByKey: {}, plan: [],
    nextValue: { guidanceAndTools: draftGuidance, boundPresets: draftBound, agentLang: 'en' },
    clientIssues: [], restricted: [], saveFeedback: {}
  };
  if (options.issue) state.issueByKey.guidanceAndTools = options.issue;
  return state;
}

function makeCalls() {
  const calls = [];
  const actions = {
    setLeaf(path, value) { calls.push({ op: 'setLeaf', path, value }); },
    unsetLeaf(path) { calls.push({ op: 'unsetLeaf', path }); },
    undoField(key) { calls.push({ op: 'undoField', key }); },
    resetField(key) { calls.push({ op: 'resetField', key }); },
    edit(key, text) { calls.push({ op: 'edit', key, text }); },
    clearPresets() { calls.push({ op: 'clearPresets' }); },
    save() { calls.push({ op: 'save' }); },
    discard() { calls.push({ op: 'discard' }); }
  };
  return { calls, actions };
}

const catalog = (ids = []) => ({
  store: { subscribe: () => () => {}, getSnapshot: () => ({ status: 'ready', items: ids.map(id => ({ id })) }) }
});

function renderBlock(api, react, state, actions, t) {
  react.begin();
  const element = api.TokenGuidanceBlock({ state, model: { actions: () => actions }, t, catalog: catalog(['A', 'B']) });
  return expand(element);
}
function renderBindings(api, react, state, actions, t) {
  react.begin();
  const element = api.PresetBindingBlock({ state, model: { actions: () => actions }, t,
    catalog: catalog(['A', 'B']), jump: null });
  return expand(element);
}
function findButton(nodes, label) {
  return nodes.find(node => node?.type === 'button' && node.props?.['aria-label'] === label);
}

test('Escape closes field and group help and keeps the question toggle focused', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const field = () => api.FieldShell({ id: 'jobKind', help: t('help.jobKind'), label: 'Job kind',
    render: () => null, children: () => null });
  const group = () => api.GroupShell({ t, group: { key: 'presets', groupHelp: 'help.boundPresets' },
    open: false, onToggle() {}, status: {}, children: null });
  for (const make of [field, group]) {
    react.reset();
    react.begin();
    const button = flatten(make()).find(node => node?.type === 'button' && node.props?.className === 'ats-help-button');
    assert.ok(button);
    const control = button.props['aria-controls'];
    button.props.onClick();
    react.begin();
    const tree = flatten(make());
    const toggle = tree.find(node => node?.type === 'button' && node.props?.['aria-controls'] === control);
    assert.equal(toggle.props['aria-expanded'], true);
    assert.ok(tree.some(node => node?.props?.id === control && node.props.role === 'region'));
    let prevented = 0;
    toggle.props.onKeyDown({ key: 'Escape', preventDefault() { prevented += 1; } });
    assert.equal(prevented, 1);
    react.begin();
    const closed = flatten(make());
    assert.equal(closed.find(node => node?.type === 'button' && node.props?.['aria-controls'] === control)
      .props['aria-expanded'], false);
    assert.equal(closed.some(node => node?.props?.id === control && node.props.role === 'region'), false);
  }
});

test('the three-way mode is a radiogroup and writes exactly one top-level mode operation', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { calls, actions } = makeCalls();
  const state = makeState(api, { savedGuidance: { mode: 'off', presets: {} }, draftGuidance: { mode: 'off', presets: {} } });
  let nodes = renderBlock(api, react, state, actions, t);
  const group = nodes.find(node => node?.props?.role === 'radiogroup');
  assert.ok(group);
  assert.equal(group.props['aria-label'], t('group.guidanceAndTools'));
  const radios = nodes.filter(node => node?.props?.role === 'radio');
  assert.equal(radios.length, 3);
  assert.deepEqual(radios.map(radio => radio.props['aria-checked']), [true, false, false]);
  const allRadio = radios[1];
  allRadio.props.onClick();
  assert.deepEqual(calls, [{ op: 'setLeaf', path: api.MODE_PATH, value: 'all' }]);
  calls.length = 0;
  radios[0].props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  assert.deepEqual(calls, [{ op: 'setLeaf', path: api.MODE_PATH, value: 'all' }], 'the arrow key selects once');
  calls.length = 0;
  const perPresetRadio = radios[2];
  perPresetRadio.props.onKeyDown({ key: ' ', preventDefault() {} });
  assert.deepEqual(calls, [{ op: 'setLeaf', path: api.MODE_PATH, value: 'perPreset' }], 'Space selects the focused option once');
});

test('all mode lists the 16 preview texts behind one collapsed chevron and labels unsaved language', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { actions } = makeCalls();
  const state = makeState(api, { savedGuidance: { mode: 'all', presets: {} },
    draftGuidance: { mode: 'all', presets: {} }, agentLangText: 'zh', agentLangDirty: true });
  let nodes = renderBlock(api, react, state, actions, t);
  assert.ok(textOf(nodes).includes(t('guidance.allSummary')));
  assert.ok(!textOf(nodes).includes(api.DICTIONARIES.en['guidance.reassessEffort.text']),
    'the 16 texts start collapsed');
  const toggle = nodes.find(node => node?.type === 'button' && node.props?.['aria-controls'] === 'plugin-config-guidanceAndTools-all');
  assert.ok(toggle);
  assert.equal(toggle.props['aria-expanded'], false);
  toggle.props.onClick();
  nodes = renderBlock(api, react, state, actions, t);
  assert.equal(nodes.find(node => node?.type === 'button' && node.props?.['aria-controls'] === 'plugin-config-guidanceAndTools-all').props['aria-expanded'], true);
  const body = textOf(nodes.find(node => node?.props?.id === 'plugin-config-guidanceAndTools-all'));
  assert.ok(body.includes(api.DICTIONARIES.zh['guidance.reassessEffort.text']), 'preview uses the draft agent language');
  assert.ok(body.includes(t('guidance.preview.unsavedLanguage')));
  assert.equal(nodes.filter(node => node?.props?.className === 'ats-guidance-text-item').length, 16);
});

test('per preset rows follow the draft preset list and only the mode leaf changes', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { calls, actions } = makeCalls();
  const savedGuidance = { mode: 'perPreset', presets: {
    A: { mode: 'off', guidance: {} }, B: { mode: 'custom', guidance: { stayInScope: true } }
  } };
  const state = makeState(api, { savedGuidance, draftGuidance: savedGuidance,
    savedBound: ['A'], draftBound: ['A', 'B'], canClearPresets: true });
  let nodes = renderBlock(api, react, state, actions, t);
  const groups = nodes.filter(node => node?.props?.role === 'radiogroup');
  assert.deepEqual(groups.map(group => group.props['aria-label']), [t('group.guidanceAndTools'), 'A', 'B']);
  const bRadios = nodes.filter(node => node?.props?.role === 'radio'
    && String(node.props?.id).startsWith('ats-token-preset-B'));
  assert.deepEqual(bRadios.map(radio => radio.props['aria-checked']), [false, false, true]);
  bRadios[0].props.onClick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'setLeaf');
  assert.equal(JSON.stringify(calls[0].path), JSON.stringify(['settings', 'guidanceAndTools', 'presets', 'B', 'mode']));
  assert.equal(calls[0].value, 'off');
  assert.ok(!calls.some(call => call.op === 'unsetLeaf' || call.op === 'unset'), 'a mode edit is not an unset');

  state.fields.boundPresets.text = '[]';
  nodes = renderBlock(api, react, state, actions, t);
  assert.ok(textOf(nodes).includes(t('guidance.needPreset')));
  assert.equal(nodes.filter(node => node?.props?.role === 'radiogroup').length, 1, 'only the top mode group remains');
});

test('custom shows 16 checkbox rows and each row writes or clears only its own guidance leaf', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { calls, actions } = makeCalls();
  const savedGuidance = { mode: 'perPreset', presets: {
    A: { mode: 'custom', guidance: { stayInScope: true } }
  } };
  const state = makeState(api, { savedGuidance, draftGuidance: savedGuidance,
    savedBound: ['A'], draftBound: ['A'] });
  const nodes = renderBlock(api, react, state, actions, t);
  const checks = nodes.filter(node => node?.type === 'input' && node.props?.type === 'checkbox');
  assert.equal(checks.length, 16);
  const unchecked = checks.find(node => node.props?.checked === false);
  assert.ok(unchecked);
  unchecked.props.onChange({ target: { checked: true } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'setLeaf');
  assert.equal(calls[0].path[4], 'guidance');
  const checked = checks.find(node => node.props?.checked === true);
  checked.props.onChange({ target: { checked: false } });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].value, false);
  const clear = nodes.find(node => node?.type === 'button' && node.props?.['aria-label']
    && node.props['aria-label'].includes(t('reset')) && node.props['aria-label'].includes('A · ' + t('guidance.stayInScope.label')));
  assert.ok(clear, 'the per-item clear name includes the preset and the guidance label');
});

test('原文 shows the preview text and its unsaved-language note', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { actions } = makeCalls();
  const savedGuidance = { mode: 'perPreset', presets: {
    A: { mode: 'custom', guidance: {} }
  } };
  const state = makeState(api, { savedGuidance, draftGuidance: savedGuidance,
    savedBound: ['A'], draftBound: ['A'], agentLangText: 'zh', agentLangDirty: true });
  let nodes = renderBlock(api, react, state, actions, t);
  const toggle = nodes.find(node => node?.type === 'button'
    && node.props?.['aria-controls'] === 'ats-token-A-stayInScope-text');
  assert.ok(toggle);
  assert.equal(toggle.props['aria-expanded'], false);
  assert.equal(textOf(toggle), t('guidance.text'));
  toggle.props.onClick();
  nodes = renderBlock(api, react, state, actions, t);
  const region = nodes.find(node => node?.props?.id === 'ats-token-A-stayInScope-text');
  assert.ok(region);
  assert.equal(textOf(region).includes(api.DICTIONARIES.zh['guidance.stayInScope.text']), true);
  assert.equal(textOf(region).includes(t('guidance.preview.unsavedLanguage')), true);
});

test('clearing the token group confirms first and undo restores the whole staged clear', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { calls, actions } = makeCalls();
  const savedGuidance = { mode: 'perPreset', presets: {
    A: { mode: 'custom', guidance: { stayInScope: true } }
  } };
  const state = makeState(api, { savedGuidance, draftGuidance: savedGuidance,
    savedBound: ['A'], draftBound: ['A'], canClearPresets: true });
  let nodes = renderBlock(api, react, state, actions, t);
  const clear = findButton(nodes, t('reset.token'));
  assert.ok(clear);
  assert.equal(clear.props['aria-expanded'], false);
  clear.props.onClick();
  nodes = renderBlock(api, react, state, actions, t);
  const warning = nodes.find(node => node?.props?.id === 'plugin-config-guidanceAndTools-scope');
  assert.ok(warning);
  assert.ok(textOf(warning).includes(t('guidance.clearAllWarning')));
  const confirm = findButton(nodes, t('reset.tokenConfirm'));
  assert.ok(confirm);
  confirm.props.onClick();
  assert.deepEqual(calls, [{ op: 'clearPresets' }]);

  state.itemsByPath.set(JSON.stringify(api.PRESETS_PATH), {
    nested: true, path: api.PRESETS_PATH, field: 'guidanceAndTools', op: { op: 'clearPresets' }
  });
  nodes = renderBlock(api, react, state, actions, t);
  const undo = findButton(nodes, t('reset.undoToken'));
  assert.ok(undo);
  assert.equal(textOf(undo), t('split.undo'));
  undo.props.onClick();
  assert.deepEqual(calls.at(-1), { op: 'undoField', key: JSON.stringify(api.PRESETS_PATH) });
});

test('read-only views disable every mode control and omit clear and undo actions', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { actions } = makeCalls();
  const savedGuidance = { mode: 'perPreset', presets: { A: { mode: 'custom', guidance: {} } } };
  const state = makeState(api, { savedGuidance, draftGuidance: savedGuidance,
    savedBound: ['A'], draftBound: ['A'], canClearPresets: true, writable: false });
  const nodes = renderBlock(api, react, state, actions, t);
  const radios = nodes.filter(node => node?.props?.role === 'radio');
  assert.ok(radios.every(radio => radio.props.disabled === true));
  const clear = findButton(nodes, t('reset.token'));
  assert.ok(clear, 'the group clear control stays visible but disabled');
  assert.equal(clear.props.disabled, true);
  assert.equal(findButton(nodes, t('reset.undoToken')), undefined);
  const checks = nodes.filter(node => node?.type === 'input' && node.props?.type === 'checkbox');
  assert.ok(checks.every(check => check.props.disabled === true));
});

test('a damaged top-level guidance value keeps a scoped clear control in the block', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { calls, actions } = makeCalls();
  const state = makeState(api, { issue: { key: 'guidanceAndTools', kind: 'shape', raw: 'bad',
    rawReadable: true, message: 'object expected' } });
  const nodes = renderBlock(api, react, state, actions, t);
  const clear = findButton(nodes, t('reset') + t('saveArea.labelSep') + t('group.guidanceAndTools'));
  assert.ok(clear, 'the damaged container has its own accessible clear name');
  clear.props.onClick();
  assert.deepEqual(calls, [{ op: 'resetField', key: 'guidanceAndTools' }]);
});

test('unchecking an active preset keeps its token settings and the 5.7.6 notices use effective values', () => {
  const { api, react } = fixture();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const { calls, actions } = makeCalls();
  const savedGuidance = { mode: 'perPreset', presets: {
    A: { mode: 'custom', guidance: { stayInScope: true } }
  } };
  const state = makeState(api, { savedGuidance, draftGuidance: savedGuidance,
    savedBound: ['A'], draftBound: ['A'] });
  let nodes = renderBindings(api, react, state, actions, t);
  const checkbox = nodes.find(node => node?.type === 'input' && node.props?.id === 'plugin-config-boundPresets-A');
  assert.ok(checkbox);
  assert.equal(checkbox.props.checked, true);
  checkbox.props.onChange({ target: { checked: false } });
  assert.equal(calls.length, 1, 'unchecking edits only the draft preset list');
  assert.equal(calls[0].op, 'edit');
  assert.equal(calls[0].key, 'boundPresets');
  assert.equal(calls[0].text, '[]');
  state.fields.boundPresets.text = '[]';
  nodes = renderBindings(api, react, state, actions, t);
  let notes = nodes.filter(node => node?.props?.className === 'ats-preset-note').map(textOf);
  assert.ok(notes.includes(t('preset.tokenStop')));
  assert.ok(notes.includes(t('preset.retain')));
  assert.ok(!calls.some(call => call.op === 'unsetLeaf' || call.op === 'unset'),
    'unchecking the draft binding does not unset the saved token records');

  const edited = makeState(api, { savedGuidance,
    draftGuidance: { mode: 'perPreset', presets: {
      A: { mode: 'custom', guidance: {} }
    } }, savedBound: ['A'], draftBound: [] });
  nodes = renderBindings(api, react, edited, actions, t);
  notes = nodes.filter(node => node?.props?.className === 'ats-preset-note').map(textOf);
  assert.ok(notes.includes(t('preset.retainEdits')));

  const rechecked = makeState(api, { savedGuidance, draftGuidance: savedGuidance,
    savedBound: [], draftBound: ['A'] });
  nodes = renderBindings(api, react, rechecked, actions, t);
  notes = nodes.filter(node => node?.props?.className === 'ats-preset-note').map(textOf);
  assert.ok(notes.includes(t('preset.reapply')));
  assert.ok(notes.includes(t('preset.reapplyHint')));
});

const hostTest = await hostTestFor('../lib/index.js');

hostTest('a subagent descriptor alone never identifies a workflow child', async () => {
  const { createGuidanceEngine } = await import('../lib/guidance.js');
  const { getSharedBag } = await import('../lib/shared.js');
  const { Context } = await import('@deepseek-ai/cordis');
  const ctx = new Context()
  const engine = createGuidanceEngine({
    ctx,
    settingsState: { get: () => ({ boundPresets: ['demo'], agentLang: 'en', guidanceAndTools: { enabled: true, presets: {} } }) },
    presetOf: () => 'demo',
  })
  engine.attach()
  const agent = {
    id: 'child-a',
    status: 'running',
    session: { id: 'child-a', header: { origin: 'subagent', parentSession: 'root' } },
    ctx: {},
  }
  const { startWorkflow } = await import('../lib/workflow-identity.js')
  const parent = { id: 'root' }
  const binding = startWorkflow(getSharedBag(ctx), { start() { return { id: 'run-1' } } }, { parent }, {})
  for (const label of ['demo child x', 'demo child 1x', 'Demo child 1', 'demo child', 'demo child 1 2', 'demo  child 1']) {
    ctx.emit('session/event', agent.session, { type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'spawn', label } })
    assert.equal(engine.snapshotFor(agent).workflowChild, false, label)
    assert.ok(!engine.snapshotFor(agent).denyNames.includes('send_message'), label)
  }
  ctx.emit('session/event', agent.session, { type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'demo child 12' } })
  assert.equal(engine.snapshotFor(agent).workflowChild, false)
  binding.unregister()
  engine.dispose()
})

hostTest('workflow-child recognition requires the child parent session to be the run owner', async () => {
  const { createGuidanceEngine } = await import('../lib/guidance.js');
  const { getSharedBag } = await import('../lib/shared.js');
  const { Context } = await import('@deepseek-ai/cordis');
  const ctx = new Context()
  const engine = createGuidanceEngine({
    ctx,
    settingsState: { get: () => ({ boundPresets: ['demo'], agentLang: 'en', guidanceAndTools: { enabled: true, presets: {} } }) },
    presetOf: () => 'demo',
  })
  engine.attach()
  const { startWorkflow } = await import('../lib/workflow-identity.js')
  const parent = { id: 'root' }
  const binding = startWorkflow(getSharedBag(ctx), { start() { return { id: 'run-1' } } }, { parent }, {})
  const session = { id: 'child-b', header: { origin: 'subagent', parentSession: 'other-root' } }
  ctx.emit('session/event', session, { type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'demo child 1' } })
  const agent = { id: 'child-b', status: 'running', session, ctx: {} }
  assert.equal(engine.snapshotFor(agent).workflowChild, false)
  assert.ok(!engine.snapshotFor(agent).denyNames.includes('send_message'))
  const rooted = { ...session, header: { origin: 'subagent', parentSession: 'root' } }
  ctx.emit('session/event', rooted, { type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'demo child 1' } })
  const child = { ...agent, session: rooted }
  ctx.provide('agents', { get: id => id === parent.id ? parent : child })
  const started = startWorkflow(getSharedBag(ctx), { start() {
    queueMicrotask(() => ctx.emit('subagent/start', { id: child.id, local: true, parentSessionId: 'root', runId: 'epoch' }))
    return { id: 'run-2' }
  } }, { parent }, {})
  await Promise.resolve()
  assert.equal(engine.snapshotFor(child).workflowChild, true)
  assert.equal(engine.snapshotFor({ ...child }).workflowChild, false)
  binding.unregister()
  assert.equal(engine.snapshotFor(child).workflowChild, true)
  started.unregister()
  engine.dispose()
  // A user-origin session never counts as a workflow child even with matching label and parent.
  const userSession = { id: 'child-b', header: { origin: 'user', parentSession: 'root' } }
  ctx.emit('session/event', userSession, { type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'demo child 1' } })
  assert.equal(engine.snapshotFor({ ...agent, session: userSession }).workflowChild, false)
})
