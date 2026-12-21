import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { hostTestFor } from './_host-gate.mjs';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
function controls(status, tools = {}, configure = () => {}, copy = null) {
  let prompt = null;
  const slots = {};
  const cursor = { index: 0 };
  let render;
  // 夹具（设计 6.1/6.2 的测试）：小标题（初值 false）与帮助开关（初值 false）可更新；
  // 两个小标题由 openPreset() 预置展开（夹具让工具/指引条目呈展开态供原有断言检查），
  // 帮助槽位保持收起、由按键触发打开；null（清空确认）走 prompt 槽；其余初值固定。
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (_, read) => read(),
    useState: initial => {
      if (initial === null) return [prompt, next => { prompt = next; }];
      if (initial === false) {
        const key = cursor.index++;
        return [slots[key] ?? false, next => { slots[key] = typeof next === 'function' ? next(slots[key]) : next; }];
      }
      return [initial, () => {}];
    },
  };
  const load = ({ factory }) => { render = factory(id => id === 'react' ? react : {}); };
  // 设计 6.2：小标题改为 ats-subgroup-head，默认收起；夹具预置两个小标题槽为展开态，
  // 其余 false 初值槽（帮助等）保持收起，由触发打开。
  const openPreset = () => { cursor.index = 0; for (let k = 0; k < 2; k++) if (!(k in slots)) slots[k] = true; };
  runInNewContext(source.replace(/return module\.exports; \} \}\);\s*$/, 'return {GuidanceToolsBlock, PresetBindingBlock, WhyDetails, groupChevron, helpToggle, FoldReadout, FieldShell, GroupShell, SubgroupShell, DICTIONARIES};\n} });'),
    { window: { __ModuleLoader__: { load } } });
  const saved = { enabled: true, presets: { example: { tools, guidance: [] } } };
  const field = { text: JSON.stringify(saved) };
  const props = {
    state: { shell: { writable: true }, effective: { guidanceAndTools: saved }, toolStatus: { example: status },
      fields: { guidanceAndTools: field, boundPresets: { text: '["example"]' } } },
    model: { actions: () => ({ setLeaf(path, value) {
      assert.deepEqual([...path.slice(0, 4)], ['settings', 'guidanceAndTools', 'presets', 'example']);
      const next = JSON.parse(field.text);
      next.presets.example[path[4]][path[5]] = value;
      field.text = JSON.stringify(next);
    } }) },
    catalog: { store: { getSnapshot: () => ({ status: 'ready', items: [] }) } },
    t: copy === null ? (key => key === 'guidance.tool.affected' ? 'Affected tools: {工具列表}' : key)
      : (key => copy[key] ?? key),
  };
  function flatten(node) {
    if (Array.isArray(node)) return node.flatMap(flatten);
    return node?.children ? [node, ...flatten(node.children)] : [node];
  }
  function expand(nodes, top) {
    // 渲染树里的函数组件（WhyDetails、groupChevron 等）以渲染结果替换；顶层组件不展开。
    return flatten(nodes).flatMap(n => {
      if (typeof n?.type !== 'function') return [n];
      if (top !== undefined && n.type === top) return [n];
      return expand(n.type({ ...n.props, children: n.children.length > 2 ? n.children : n.children[0] }), top);
    });
  }
  function expandAll(nodes, top) {
    return flatten(nodes).flatMap(n => {
      if (typeof n?.type !== 'function') return [n];
      if (top !== undefined && n.type === top) return expandAll(n.children, top);
      return expandAll(n.type({ ...n.props, children: n.children.length > 2 ? n.children : n.children[0] }), top);
    });
  }
  configure(props);
  openPreset();
  const view = () => {
    const all = view.guidanceAll();
    const group = all.find(n => n?.props?.className === 'ats-guidance-tools');
    if (!group) {
      const list = all.map(n => typeof n === 'string' ? JSON.stringify(n) : `${typeof n?.type === 'function' ? n.type.name : n?.type}:${n?.props?.className ?? ''}`);
      throw new Error('guidance group missing in ' + JSON.stringify(list.slice(0, 80)));
    }
    return { list: all, radios: all.filter(n => n?.props?.type === 'radio').map(n => n.props),
      checks: Object.fromEntries(all.filter(n => n?.type === 'label' && n.props.className === 'ats-guidance-check')
        .filter(n => (n.children[1].children[0] || '').startsWith('guidance.tool.'))
        .map(n => [n.children[1].children[0], n.children[0].props])) };
  };
  view.begin = () => { cursor.index = 0; };
  view.resetHooks = () => { for (const key of Object.keys(slots)) delete slots[key]; };
  view.render = render;
  view.dictionaries = render.DICTIONARIES;
  view.guidance = () => { cursor.index = 0; return expand(render.GuidanceToolsBlock(props), render.GuidanceToolsBlock); };
  view.bindings = () => { cursor.index = 0; return expand(render.PresetBindingBlock(props), render.PresetBindingBlock); };
  view.guidanceAll = () => { cursor.index = 0; return expandAll(render.GuidanceToolsBlock(props), render.GuidanceToolsBlock); };
  view.bindingsAll = () => { cursor.index = 0; return expandAll(render.PresetBindingBlock(props), render.PresetBindingBlock); };
  return view;
}
test('Escape closes field, group and guidance help while keeping the toggle focused', () => {
  const react = controls({});
  const api = react.render;
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const flatten = n => Array.isArray(n) ? n.flatMap(flatten) : n?.children?.length ? [n, ...flatten(n.children)] : [n];
  const field = () => api.FieldShell({ id: 'jobKind', help: t('help.jobKind'), label: 'Job kind',
    render: () => null, children: () => null });
  const group = () => api.GroupShell({ t, group: { key: 'presets', groupHelp: 'help.boundPresets' },
    open: false, onToggle: () => {}, status: {}, children: null });
  for (const [kind, make] of [['field', field], ['group', group]]) {
    react.resetHooks();
    react.begin();
    const button = flatten(make()).find(node => node?.type === 'button' && node.props?.className === 'ats-help-button');
    assert.ok(button, kind);
    const control = button.props['aria-controls'];
    button.props.onClick();
    react.begin();
    const tree = flatten(make());
    const toggle = tree.find(node => node?.type === 'button' && node.props?.['aria-controls'] === control);
    assert.equal(toggle.props['aria-expanded'], true, kind);
    assert.ok(tree.some(node => node?.props?.id === control && node.props.role === 'region'), kind);
    let prevented = 0;
    toggle.props.onKeyDown({ key: 'Escape', preventDefault() { prevented += 1; } });
    assert.equal(prevented, 1, kind);
    react.begin();
    const closed = flatten(make());
    assert.equal(closed.find(node => node?.type === 'button' && node.props?.['aria-controls'] === control)
      .props['aria-expanded'], false, kind);
    assert.equal(closed.some(node => node?.props?.id === control && node.props.role === 'region'), false, kind);
  }
});

test('guidance help also closes on Escape and its small titles match the group chevron shape', () => {
  const dictionary = controls({}, {}, () => {}).dictionaries.en;
  const view = controls({}, {}, () => {}, dictionary);
  const help = view.guidanceAll().find(node => node?.type === 'button'
    && node.props?.className === 'ats-help-button' && String(node.props['aria-controls']).includes('guidanceAndTools'));
  assert.ok(help);
  help.props.onClick();
  assert.ok(view.guidanceAll().some(node => node?.props?.id === help.props['aria-controls'] && node.props.role === 'region'));
  let prevented = 0;
  const opened = view.guidanceAll().find(node => node?.type === 'button'
    && node.props?.['aria-controls'] === help.props['aria-controls']);
  opened.props.onKeyDown({ key: 'Escape', preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1);
  assert.equal(view.guidanceAll().some(node => node?.props?.id === help.props['aria-controls']), false);
  const titles = view.guidanceAll().filter(node => node?.type === 'button'
    && node.props?.className === 'ats-subgroup-head');
  assert.ok(titles.length >= 2);
  for (const title of titles) {
    assert.equal(title.children[0]?.props?.className, 'ats-group-chevron');
    assert.equal(title.children[1]?.props?.className, 'ats-subgroup-title');
  }
});

test('the three clear operations expose distinct scoped accessible names in both languages', () => {
  const dictionaries = controls({}, {}, () => {}).dictionaries;
  for (const copy of Object.values(dictionaries)) {
    let cleared = 0;
    const view = controls({}, {}, ({ state, model }) => {
      state.userHas = { guidanceAndTools: true };
      state.runtime = { canClearPresets: true, writeLayer: 'profile', fields: [
        { path: ['settings', 'guidanceAndTools'], source: 'profile', custom: true, writeLayer: 'profile', canSet: true, canUnset: true },
        { path: ['settings', 'guidanceAndTools', 'enabled'], source: 'profile', custom: true, writeLayer: 'profile', canSet: true, canUnset: true }] };
      state.itemsByPath = new Map();
      state.planEntries = {};
      state.plan = [];
      state.clientIssues = [];
      state.fields.guidanceAndTools = { text: '{"enabled":true,"presets":{}}' };
      model.actions = () => ({ clearPresets() { cleared += 1; }, undoField() {} });
    }, copy);
    const header = view.guidance().filter(node => node?.type === 'button'
      && Array.isArray(node.children));
    const enabled = header.find(node => node.props['aria-label']
      === copy['reset.mainSwitch']);
    const block = header.find(node => node.props['aria-label'] === copy['reset.allPresets']);
    assert.equal(enabled.children[0], copy['reset.mainSwitch']);
    assert.equal(block.children[0], copy['reset.allPresets']);
    assert.ok(block, 'block clear has a scoped name');
    assert.notEqual(enabled.props['aria-label'], block.props['aria-label']);
    block.props.onClick();
    const confirm = view.guidance().find(node => node?.type === 'button'
      && node.props['aria-label'] === copy['reset.allPresetsConfirm']);
    assert.equal(confirm.children[0], copy['reset.allPresetsConfirm']);
    assert.notEqual(confirm.props['aria-label'], block.props['aria-label']);
    assert.equal(confirm.props['aria-describedby'], 'plugin-config-guidanceAndTools-scope');
    confirm.props.onClick();
    assert.equal(cleared, 1);
  }
});

test('undoing the main switch or all presets leaves the other staged clear intact', () => {
  for (const copy of Object.values(controls({}).dictionaries)) {
    const root = ['settings', 'guidanceAndTools'];
    const main = [...root, 'enabled'];
    const all = [...root, 'presets'];
    const items = new Map();
    const view = controls({}, {}, ({ state, model }) => {
      state.runtime = { canClearPresets: true, fields: [{ path: main, canUnset: true, custom: true }] };
      state.itemsByPath = items;
      state.plan = [];
      state.clientIssues = [];
      model.actions = () => ({
        unsetLeaf(path) { items.set(JSON.stringify(path), { nested: true, op: { op: 'unset' } }); },
        clearPresets() { items.set(JSON.stringify(all), { nested: true, op: { op: 'clearPresets' } }); },
        undoField(key) { assert.ok(items.delete(key)); },
      });
    }, copy);
    function click(name) {
      const button = view.guidance().find(n => n?.type === 'button' && n.props['aria-label'] === name);
      assert.ok(button && !button.props.disabled, name);
      button.props.onClick();
    }
    click(copy['reset.mainSwitch']);
    click(copy['reset.allPresets']);
    assert.deepEqual([...items.keys()], [JSON.stringify(main)]);
    click(copy['reset.allPresetsConfirm']);
    assert.equal(items.size, 2);
    click(copy['split.undoName'].replace('{名称}', copy['guidance.enabled']));
    assert.deepEqual([...items.keys()], [JSON.stringify(all)]);
    click(copy['reset.undoAllPresets']);
    assert.equal(items.size, 0);
  }
});

test('the restricted block clear name stays the undo name', () => {
  const dictionaries = controls({}, {}, () => {}).dictionaries;
  for (const copy of Object.values(dictionaries)) {
    const view = controls({}, {}, ({ state, model }) => {
      state.userHas = { guidanceAndTools: true };
      state.runtime = { canClearPresets: true, writeLayer: 'profile', fields: [
        { path: ['settings', 'guidanceAndTools'], source: 'profile', custom: true, writeLayer: 'profile', canSet: true, canUnset: true },
        { path: ['settings', 'guidanceAndTools', 'enabled'], source: 'profile', custom: true, writeLayer: 'profile', canSet: true, canUnset: true }] };
      state.restricted = [{ path: ['settings', 'guidanceAndTools', 'presets'], field: 'presets' }];
      state.itemsByPath = new Map([[JSON.stringify(['settings', 'guidanceAndTools', 'presets']), { op: { op: 'clearPresets' } }]]);
      state.planEntries = { guidanceAndTools: 'unset' };
      state.plan = [];
      state.clientIssues = [];
      state.fields.guidanceAndTools = { text: '{"enabled":true,"presets":{}}' };
      model.actions = () => ({ clearPresets() {}, undoField() {} });
    }, copy);
    const buttons = view.guidance().filter(node => node?.type === 'button');
    const name = copy['reset.undoAllPresets'];
    assert.ok(buttons.some(node => node.props['aria-label'] === name));
  }
});

test('the staged block clear name describes the undo action and the visible text both describe undo', () => {
  const dictionaries = controls({}, {}, () => {}).dictionaries;
  for (const copy of Object.values(dictionaries)) {
    const view = controls({}, {}, ({ state, model }) => {
      state.userHas = { guidanceAndTools: true };
      state.runtime = { canClearPresets: true, writeLayer: 'profile', fields: [
        { path: ['settings', 'guidanceAndTools'], source: 'profile', custom: true, writeLayer: 'profile', canSet: true, canUnset: true },
        { path: ['settings', 'guidanceAndTools', 'enabled'], source: 'profile', custom: true, writeLayer: 'profile', canSet: true, canUnset: true }] };
      state.itemsByPath = new Map([[JSON.stringify(['settings', 'guidanceAndTools', 'presets']), { op: { op: 'clearPresets' } }]]);
      state.planEntries = { guidanceAndTools: 'unset' };
      state.plan = [];
      state.clientIssues = [];
      state.fields.guidanceAndTools = { text: '{"enabled":true,"presets":{}}' };
      model.actions = () => ({ clearPresets() {}, undoField() {} });
    }, copy);
    const buttons = view.guidance().filter(node => node?.type === 'button');
    const block = buttons.find(node => node.props['aria-pressed'] === true
      && Array.isArray(node.children) && node.children.includes(copy['split.undo']));
    assert.ok(block, 'the staged clear button is rendered');
    assert.equal(block.props['aria-label'],
      copy['reset.undoAllPresets'],
      'the accessible name describes the undo action');
    assert.equal(buttons.some(node => node.props['aria-label'] === copy['reset.allPresets']), false,
      'no button still announces the staged clear as a clear action');
  }
});

test('clear scope precedes staging and never promises to retain choices being removed', () => {
  let count = 0;
  const view = controls({}, { workflow: true }, ({ state, model }) => {
    state.userHas = { guidanceAndTools: true };
    state.effective.boundPresets = ['example'];
    state.fields.boundPresets.text = '[]';
    state.planEntries = { boundPresets: 'set' };
    state.clientIssues = [];
    state.runtime = { canClearPresets: true };
    model.actions = () => ({ clearPresets() {
      count++;
      state.planEntries.guidanceAndTools = 'unset';
      state.itemsByPath = new Map([[JSON.stringify(['settings', 'guidanceAndTools', 'presets']), { op: { op: 'clearPresets' } }]]);
      state.fields.guidanceAndTools.text = '{"enabled":true,"presets":{}}';
    } });
  });
  const buttons = () => view.guidance().filter(n => n?.type === 'button' && n.children.some(value => typeof value === 'string' && value.startsWith('reset.allPresets')));
  buttons()[0].props.onClick();
  assert.equal(count, 0);
  assert.ok(view.guidance().includes('guidance.clearAllWarning'));
  buttons()[1].props.onClick();
  assert.equal(count, 1);
  assert.ok(view.guidance().includes('pendingRemoval'));
  assert.ok(!view.guidance().includes('guidance.turnOffWarning'));
  assert.ok(!view.bindings().some(text => typeof text === 'string' && text.includes('preset.retainEdits')));
});

test('a damaged guidanceAndTools issue exposes its own clear control without changing normal blocks', () => {
  let reset = 0;
  const view = controls({}, {}, ({ state, model }) => {
    state.issueByKey = { guidanceAndTools: { key: 'guidanceAndTools', kind: 'shape',
      message: 'object expected', raw: 'bad', rawReadable: true } };
    state.runtime = { writeLayer: 'profile', fields: [{ path: ['settings', 'guidanceAndTools'],
      source: 'profile', custom: true, writeLayer: 'profile', canSet: true, canUnset: true }] };
    state.userHas = { guidanceAndTools: true };
    state.itemsByPath = new Map();
    state.planEntries = {};
    state.clientIssues = [{ key: 'guidanceAndTools', kind: 'shape', raw: 'bad', rawReadable: true }];
    state.fields.guidanceAndTools = { text: '{"enabled":false,"presets":{}}', invalid: true };
    model.actions = () => ({ resetField(key) { if (key === 'guidanceAndTools') reset += 1; } });
  });
  const clear = view.guidance().find(node => node?.type === 'button'
    && (node.props['aria-label'] || '').includes('group.guidanceAndTools'));
  assert.ok(clear);
  clear.props.onClick();
  assert.equal(reset, 1);
  const normal = controls({}, {}, () => {});
  assert.ok(!normal.guidance().some(node => node?.type === 'button'
    && (node.props['aria-label'] || '').includes('group.guidanceAndTools')));
});

test('a selection made before catalog reload stays checked and removable through loading and failure', () => {
  let snapshot = { status: 'ready', items: [{ id: 'new-id', name: 'New' }] };
  const view = controls({}, {}, ({ state, model, catalog }) => {
    state.effective.boundPresets = ['example'];
    state.planEntries = {};
    state.clientIssues = [];
    catalog.store.getSnapshot = () => snapshot;
    model.actions = () => ({ edit(key, value) {
      state.fields[key].text = value;
      state.planEntries[key] = 'set';
    } });
  });
  const find = id => view.bindings().find(n => n?.type === 'input' && n.props.id === 'plugin-config-boundPresets-' + id);
  find('new-id').props.onChange({ target: { checked: true } });
  for (const status of ['loading', 'error']) {
    snapshot = { status, items: [], unavailable: true };
    assert.equal(find('new-id').props.checked, true);
    assert.equal(find('new-id').props.disabled, false);
    assert.equal(find('example').props.checked, true);
    assert.ok(view.bindings().includes('preset.partial'));
  }
  find('new-id').props.onChange({ target: { checked: false } });
  assert.equal(find('new-id'), undefined);
  assert.equal(find('example').props.checked, true);
});

test('an unbound preset exposes only undo for its draft, without restoring the binding', () => {
  const path = ['settings', 'guidanceAndTools', 'presets', 'other', 'tools', 'workflow'];
  const item = { path, nested: true, op: { op: 'set', value: true } };
  const view = controls({}, {}, ({ state, model }) => {
    state.plan = [item];
    state.itemsByPath = new Map([[JSON.stringify(path), item]]);
    state.clientIssues = [];
    state.runtime = { fields: [{ path, custom: true, canUnset: true }] };
    model.actions = () => ({ undoField(key) {
      assert.ok(state.itemsByPath.delete(key));
      state.plan = [];
      assert.equal(state.fields.boundPresets.text, '["example"]');
    } });
  }, controls({}).dictionaries.en);
  const button = () => view.guidance().find(n => n?.type === 'button' && n.props['aria-label']?.includes('other'));
  assert.equal(button().children[0], 'Undo change');
  button().props.onClick();
  assert.equal(button(), undefined);
});

test('unbinding after undoing the last choice still reports a staged change', () => {
  const view = controls({}, { workflow: true }, ({ state }) => {
    state.userHas = {};
    state.effective.boundPresets = ['example'];
    state.fields.boundPresets.text = '[]';
    state.fields.guidanceAndTools.text = '{"enabled":true,"presets":{}}';
    state.planEntries = { boundPresets: 'set', guidanceAndTools: 'set' };
    state.clientIssues = [];
  });
  // 设计 5 A：每条注记独立成一个 span.ats-preset-note（不再用列表分隔符拼成一句）。
  const notes = view.bindings().filter(n => n?.type === 'span' && n.props?.className === 'ats-preset-note');
  assert.equal(notes.filter(n => n.children.includes('preset.retainEdits')).length, 1);
  assert.ok(!view.bindings().some(n => typeof n === 'string' && n.includes('、')));
});

test('read-only views omit undo instructions; new selection follows bindings, not choice history', () => {
  const readOnly = controls({ workflow: 'missing', schedule: 'missing' }, { workflow: true, schedule: 'all' }, ({ state }) => {
    state.shell.writable = false;
  });
  assert.doesNotMatch(JSON.stringify(readOnly().list), /guidance\.tool\.undo|guidance\.tools\.checkNote/);
  const existing = controls({}, {}, ({ state }) => {
    state.effective.boundPresets = ['example'];
    state.effective.guidanceAndTools.presets = {};
  });
  assert.ok(!existing.guidance().includes('guidance.newPresetNote'));
  const added = controls({}, {}, ({ state }) => {
    state.effective.boundPresets = [];
    state.planEntries = { boundPresets: 'set' };
  });
  assert.ok(added.guidance().includes('guidance.newPresetNote'));
});

test('both workflows have independent controls and share one explanation before selection', () => {
  const view = controls({ asyncWorkflow: 'provided', workflow: 'provided' });
  const a = 'guidance.tool.asyncWorkflow', b = 'guidance.tool.workflow';
  assert.deepEqual(Object.keys(view().checks), [a, b]);
  assert.equal(view().list.filter(n => n === 'guidance.tool.workflowNote').length, 1);
  for (const [name, checked] of [[b, true], [a, true], [b, false]]) {
    const input = view().checks[name];
    assert.equal(input.disabled, false);
    input.onChange({ target: { checked } });
    assert.equal(view().checks[name].checked, checked);
  }
  assert.equal(view().checks[a].checked, true);
  for (const key of ['workflow', 'asyncWorkflow']) {
    const single = controls({ workflow: 'missing', asyncWorkflow: 'missing', [key]: 'provided' })();
    assert.deepEqual(Object.keys(single.checks), ['guidance.tool.' + key]);
    assert.equal(single.radios.length, 0);
  }
});

test('operation feedback identifies each affected entry and clears on recovery', () => {
  const status = { schedule: 'provided', operations: { schedule: { entries: {
    schedule_create: { disable: 'failed' }, schedule_update: { release: 'unknown' },
  } } } };
  const view = controls(status);
  assert.ok(view().list.includes('guidance.tool.schedule.title · Affected tools: schedule_create · guidance.tool.saveFailedOff'));
  assert.ok(view().list.includes('guidance.tool.schedule.title · Affected tools: schedule_update · guidance.tool.saveUnknownOn'));
  delete status.operations;
  assert.ok(!view().list.some(n => typeof n === 'string' && n.includes('schedule_create')));
});

test('unavailable tools allow only undo, and never promise a new scheduling mode', () => {
  for (const status of ['missing', 'unknown', 'conditional', 'failed']) {
    for (const schedule of ['all', 'queries']) {
      const view = controls({ schedule: status, workflow: status }, { schedule, workflow: true });
      const { radios, checks, list } = view();
      if (status === 'conditional' || status === 'unknown') {
        assert.ok(list.includes('guidance.tool.' + status));
        assert.ok(!list.includes('guidance.tool.' + (status === 'conditional' ? 'unknown' : 'conditional')));
      }
      assert.deepEqual(radios.filter(r => !r.disabled).map(r => r.value), ['none']);
      assert.equal(radios.find(r => r.checked).value, schedule);
      assert.ok(!list.includes('guidance.tool.schedule.' + schedule + 'Note'));
      assert.ok(list.some(n => typeof n === 'string' && n.includes('guidance.tool.undo.radio')));
      radios.find(r => !r.disabled).onChange();
      assert.equal(view().radios.length, 0);
      assert.equal(checks['guidance.tool.workflow'].checked, true);
      view().checks['guidance.tool.workflow'].onChange({ target: { checked: false } });
      assert.deepEqual(view().checks, {});
    }
  }
  for (const saved of ['none', 'all', 'queries']) {
    const partial = controls({ schedule: 'partial' }, { schedule: saved })();
    assert.deepEqual(partial.radios.filter(r => !r.disabled).map(r => r.value), ['none', 'all']);
    assert.equal(partial.radios.find(r => r.checked).value, saved);
    assert.ok(!partial.list.includes('guidance.tool.schedule.queriesNote'));
  }
  const provided = controls({ schedule: 'provided' });
  assert.deepEqual(provided().radios.filter(r => !r.disabled).map(r => r.value), ['none', 'queries', 'all']);
  provided().radios[1].onChange();
  assert.ok(provided().list.includes('guidance.tool.schedule.queriesNote'));
});

const hostTest = await hostTestFor('../lib/index.js');
hostTest('inventory distinguishes actual scoped workflow registration from other rows and releases leases', async () => {
  const { createGuidanceEngine } = await import('../lib/guidance.js');
  const { apply } = await import('../lib/index.js');
  const { Context } = await import('@deepseek-ai/cordis');
  const { createScope } = await import('@deepseek-ai/dsh-scope');
  const ctx = new Context();
  const key = {};
  const scope = createScope(ctx, key);
  const presets = {
    compositionInventory: async () => [{ id: 'example', rows: ['dsh-async-tools', '@deepseek-ai/dsh-tool-workflow',
      '@deepseek-ai/dsh-plugin-manager/tools', '@deepseek-ai/dsh-plugin-market/tools', '@other/dsh-tool-schedule']
      .map(moduleName => ({ moduleName, enabled: true })) }],
    acquireScope: async () => ({ key, [Symbol.asyncDispose]: async () => { released++; } }),
  };
  let released = 0;
  ctx.provide('agentPresets');
  ctx.provide('tools');
  ctx.set('agentPresets', presets);
  ctx.set('tools', { register: () => () => {}, getAll: () => ['async_workflow', 'workflow', 'plugin_manager', 'plugin_market'].map(name => ({ name })) });
  const engine = createGuidanceEngine({ ctx });
  try {
    apply(scope.ctx, { toolName: 'async_list_subagent_models' });
    const { example } = await engine.toolStatus();
    assert.equal(example.asyncWorkflow, 'missing');
    assert.equal(example.workflow, 'missing');
    assert.equal(example.pluginManager, 'missing');
    assert.equal(example.pluginMarket, 'missing');
    assert.equal(example.schedule, 'missing');
    apply(scope.ctx, { toolName: 'async_workflow' });
    assert.equal((await engine.toolStatus()).example.asyncWorkflow, 'provided');
  } finally { await scope.dispose(); }
  assert.equal((await engine.toolStatus()).example.asyncWorkflow, 'missing');
  assert.equal(released, 3);
  presets.compositionInventory = async () => { throw Error('offline'); };
  assert.deepEqual(await engine.toolStatus(), {});
});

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
