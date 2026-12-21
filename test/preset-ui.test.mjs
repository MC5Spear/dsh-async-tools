import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: initial => [initial, () => {}],
  useSyncExternalStore: (_, read) => read(),
};
let ui;
function load({ factory }) { ui = factory(id => id === 'react' ? react : {}); }
runInNewContext(source.replace('return module.exports; } });', `return {
  DICTIONARIES, FIELD_GROUPS, GroupShell, PresetBindingBlock, presetSummaryNames, createPresetCatalog,
  compactEffectiveText, subscribePresetChanges, refreshSettingsStatus, ENUM_CSS
}; } });`), { window: { __ModuleLoader__: { load } } });
function flatten(node) {
  if (Array.isArray(node)) return node.flatMap(flatten);
  return node?.children ? [node, ...flatten(node.children)] : [node];
}

test('plugin, registry and connection changes refresh catalog and settings until disposal', () => {
  const events = new Map();
  function on(name, fn) { events.set(name, fn); return () => events.delete(name); }
  const calls = [];
  const stores = ['catalog', 'runtime'].map(key => ({ load: () => calls.push(key) }));
  const dispose = ui.subscribePresetChanges({ on, remote: { $on: on } }, () => ui.refreshSettingsStatus(...stores));
  events.get('settings/document-updated')('unrelated');
  assert.equal(calls.length, 0);
  for (const event of ['plugin-manager/changed', 'settings/document-updated', 'connection/reset']) {
    events.get(event)('agent-preset-registry');
    assert.deepEqual(calls.splice(0), ['catalog', 'runtime']);
  }
  dispose();
  assert.equal(events.size, 0);
});

test('malformed rows are not an empty catalog; a later read can recover', async () => {
  const catalog = ui.createPresetCatalog();
  let presets = [null];
  catalog.attach({ list: async () => ({ ok: true, value: { presets } }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(catalog.store.getSnapshot().malformed, true);
  presets = [{ id: 'chat' }];
  catalog.load();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(catalog.store.getSnapshot().items[0].id, 'chat');
});

for (const [lang, standard, chat, on, off, token] of [
  ['zh', '标准模式', '聊天模式', '开', '关', '不是按 Token 计数'],
  ['en', 'Standard mode', 'Chat mode', 'On', 'Off', 'not a token limit'],
]) test(`${lang}: preset titles, names, draft, help and switch readouts`, () => {
  const t = key => ui.DICTIONARIES[lang][key];
  const group = ui.FIELD_GROUPS.find(g => g.binding);
  assert.equal(group.open, true);
  const snapshot = { status: 'ready', items: [{ id: 'standard' }, { id: 'chat' },
    { id: 'ptc', name: 'Custom' }, { id: 'a', name: 'Same' }, { id: 'b', name: 'Same' }] };
  const names = ui.presetSummaryNames(snapshot, ['standard', 'chat', 'ptc', 'a', 'b'], t);
  assert.deepEqual(Array.from(names.slice(0, 3)), [standard, chat, 'Custom']);
  assert.notEqual(names[3], names[4]);
  let refreshed = 0;
  const props = { t, catalog: { store: { getSnapshot: () => snapshot } }, refresh: () => refreshed++,
    model: { actions: () => ({}) }, state: { shell: { writable: true }, userHas: {},
      effective: { boundPresets: ['standard'] }, fields: { boundPresets: { text: '["chat"]' } } } };
  const children = ui.PresetBindingBlock(props);
  for (const open of [false, true]) {
    const nodes = flatten(ui.GroupShell({ t, group, open, status: { unsaved: true }, children }));
    assert.equal(nodes.filter(n => n === t('group.presets')).length, 1);
    assert.equal(nodes.filter(n => n?.props?.className === 'ats-help-button').length, 1);
    assert.equal(nodes.filter(n => n === t('group.unsaved')).length, 1);
    assert.equal(nodes.filter(n => n?.type === 'ul').length, Number(open));
  }
  const nodes = flatten(children);
  assert.ok(nodes.includes(standard) && nodes.includes('standard'));
  assert.deepEqual(nodes.filter(n => n?.props?.checked).map(n => n.props.id), ['plugin-config-boundPresets-chat']);
  nodes.find(n => n?.type === 'button' && n.children.includes(t('preset.refresh'))).props.onClick();
  snapshot.status = 'error';
  const failed = flatten(ui.PresetBindingBlock(props));
  failed.find(n => n?.type === 'button' && n.children.includes(t('preset.retry'))).props.onClick();
  assert.equal(refreshed, 2);
  assert.ok(!failed.includes(t('preset.empty')));
  assert.ok(failed.some(n => n?.props?.checked && n.props.id.endsWith('-chat')));
  assert.match(ui.ENUM_CSS, /\.ats-preset-list\{[^}]*max-height:[^}]*overflow-y:auto/);
  assert.ok(t('help.agentContent').includes(token));
  assert.equal(ui.compactEffectiveText(t, { flag: true }, true), on);
  assert.equal(ui.compactEffectiveText(t, { flag: true }, false), off);
});
