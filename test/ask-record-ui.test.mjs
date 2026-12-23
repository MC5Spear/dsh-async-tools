import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { hostTestFor } from './_host-gate.mjs';

const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const react = {
  useCallback: fn => fn,
  useSyncExternalStore: (subscribe, read) => {
    if (typeof subscribe === 'function') subscribe(() => {});
    return read();
  },
  createElement: (type, props, ...children) => ({ type, props, children }),
};
let ui;
runInNewContext(src.replace('return module.exports; } });',
  'return { installAskRecords, AskRecordView, DICTIONARIES, askTranslator }; } });'), {
  window: { __ModuleLoader__: { load({ factory }) { ui = factory(id => id === 'react' ? react : {}); } } },
});
function source(value) {
  const listeners = new Set();
  return { listeners, getSnapshot: () => value, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(next) { value = next; for (const fn of [...listeners]) fn(); } };
}
function result(seq, ptc = false) {
  const body = { isError: false, content: [{ type: 'text', text: '{"answers":[]}' }] };
  return ptc ? { type: 'tool/ptc-dispatch', seq, data: { ...body, name: 'ask_user_question', subCallId: 'same' } }
    : { type: 'tool/result', seq, surfaceOp: 'append', data: { message: { ...body, toolCallId: 'same' } } };
}
function record(seq, kind = 'direct') {
  return { seq, kind, questions: [
    { id: 'one', question: '$&?', state: 'answered', options: [{ label: 'A' }, { label: 'A', description: 'second' }, { label: 'B' }],
      selected: [1, 2], custom: '$&\nA', multi_select: true },
    { id: 'two', header: 'CSV', question: 'Encoding?', detail: 'Data file', state: 'skipped', selected: [], options: [] },
    { id: 'three', header: 'XML', question: 'Encoding?', detail: 'Index file', state: 'expired', selected: [], options: [] },
  ] };
}
function harness(events) {
  const calls = [], grants = new Map(), definitions = new Map(), sessions = new Map();
  const grant = (id, action) => {
    const key = id + ':' + action;
    if (!grants.has(key)) grants.set(key, source(true));
    return grants.get(key);
  };
  const remote = { record(request) {
    const pending = Promise.withResolvers();
    calls.push({ request, reply: (...value) => pending.resolve({ ok: true, value }) });
    return pending.promise;
  } };
  const h = { calls, remote, grant, definitions, sessions };
  function add(id, events) {
    const feed = source({ revision: 1, entries: events.map(event => ({ event })) });
    const retain = source({ retainedFacets: { conversation: 1 } });
    const binding = { sessionId: id, eventSource: feed, retain, ctx: { effect: fn => fn() } };
    sessions.set(id, binding);
    h.resolve?.(binding);
    return binding;
  }
  const ctx = {
    on(name, fn) { assert.equal(name, 'connection/reset'); h.reset = fn; return () => { delete h.reset; }; },
    sessions: { binding: id => sessions.get(id), retainInfo: id => sessions.get(id).retain },
    remoteAccess: { source: (_, id, action) => grant(id, action) },
    uiSession: { provide({ resolve }) {
      h.resolve = resolve;
      for (const b of sessions.values()) resolve(b);
      return () => { delete h.resolve; };
    } },
    uiConversation: { events: { register(def) {
      assert.ok(!definitions.has(def.kind));
      definitions.set(def.kind, def);
      for (const b of sessions.values()) h.resolve(b);
      return () => definitions.delete(def.kind);
    } } },
  };
  h.ctx = ctx; h.add = add; h.first = add('a', events);
  h.node = event => {
    const def = definitions.get('async-tools-ask-record');
    const matched = def?.match(event);
    if (!matched) return null;
    assert.equal(matched.exclusive, undefined);
    assert.equal(matched.role, 'start');
    const start = { event, location: { kind: 'step', step: 3 } };
    const node = def.buildViewNode({ start, state: def.start({}, start), id: matched.id, key: matched.id });
    if (!node) return null;
    assert.equal(node.location, start.location);
    assert.equal(node.anchorSeq, event.seq);
    assert.equal(node.groupTree, 'turn');
    return node;
  };
  return h;
}

test('already loaded history, incremental prepends and live results use event identities; native results never contribute nodes', async t => {
  const first = result(40), native = result(55), failed = result(56), replacement = result(57);
  failed.data.message.isError = true; replacement.surfaceOp = { op: 'replace' };
  const h = harness([first, native, failed, replacement]);
  t.after(ui.installAskRecords(h.ctx, h.remote));
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0].request)), { action: 'record', sessionId: 'a', seqs: [40, 55] });
  assert.equal(h.node(first), null);
  h.calls[0].reply(record(40), record(55, 'ptc'), record(999)); await flush();
  assert.equal(h.node(first).id, 'direct:40');
  assert.equal(h.node(native), null);
  assert.equal(h.node(structuredClone(first)), null);
  const older = result(11, true), now = result(63, true);
  const feed = h.first.eventSource;
  feed.set({ revision: 2, change: { kind: 'prepend', entries: [{ event: older }] } });
  feed.set({ revision: 3, change: { kind: 'append', entries: [{ event: now }] } });
  h.calls[2].reply(record(63, 'ptc')); h.calls[1].reply(record(11, 'ptc')); await flush();
  assert.equal(h.node(older).id, 'ptc:11');
  assert.equal(h.node(now).id, 'ptc:63');
  assert.equal(h.node(first).id, 'direct:40');
  assert.equal(h.calls.length, 3);
  assert.equal(feed.listeners.size, 1);
});

test('text previews are queried in bounded pages but only verified event objects change grouping', async t => {
  const events = Array.from({ length: 130 }, (_, seq) => result(seq));
  for (const event of events) event.data.message.content[0].text = 'unrelated or incomplete preview';
  const h = harness(events);
  t.after(ui.installAskRecords(h.ctx, h.remote));
  assert.equal(h.calls.length, 1);
  assert.ok(events.every(event => !h.node(event)));
  h.calls[0].reply(record(0), record(129)); await flush();
  assert.ok(h.node(events[0])); assert.equal(h.node(events[129]), null);
  h.calls[1].reply(); await flush(); h.calls[2].reply(record(129)); await flush();
  assert.deepEqual(h.calls.flatMap(call => [...call.request.seqs]), events.map(event => event.seq));
  assert.ok(events.slice(1, -1).every(event => !h.node(event)));
  assert.ok(h.node(events[129]));
});

test('all read grants required, access loss clears rows; stale replies after reset, switch, replacement or disposal cannot restore them', async () => {
  const first = result(2), h = harness([first]);
  const paths = ['session/state', 'session/events', 'async-tools-ask/state', 'async-tools-ask/record'];
  for (const path of paths) h.grant('a', path).set(false);
  const dispose = ui.installAskRecords(h.ctx, h.remote);
  for (const path of paths) { assert.equal(h.calls.length, 0); h.grant('a', path).set(true); }
  h.calls[0].reply(record(2)); await flush();
  const original = h.node(first);
  h.grant('a', 'session/events').set(false);
  assert.equal(original.data.row, undefined);
  assert.equal(h.node(first), null);
  h.grant('a', 'session/events').set(true);
  h.reset();
  h.calls[1].reply(record(2)); await flush();
  assert.equal(h.node(first), null);
  h.first.retain.set({});
  const other = result(2);
  h.add('b', [other]);
  h.calls[2].reply(record(2)); h.calls[3].reply(record(2)); await flush();
  assert.equal(h.node(first), null);
  assert.equal(h.node(other).data.sessionId, 'b');
  const next = result(2);
  h.sessions.get('b').eventSource.set({ revision: 2, change: { kind: 'replace' }, entries: [{ event: next }] });
  assert.equal(h.node(other), null);
  dispose();
  h.calls[4].reply(record(2)); await flush();
  assert.equal(h.definitions.size, 0);
  assert.equal(h.first.eventSource.listeners.size, 0);
});

function flatten(tree) {
  if (Array.isArray(tree)) return tree.flatMap(flatten);
  return tree?.children ? [tree, ...flatten(tree.children)] : [tree];
}
function render(row, lang, props) {
  return ui.AskRecordView({ sessionId: 'a', useAccess: () => true, t: k => ui.DICTIONARIES[lang][k],
    node: { data: { sessionId: 'a', row }, anchorSeq: row.seq }, ...props });
}
test('read-only bilingual summary counts questions, not picks; preserves original custom text, status and numbered choices', () => {
  const row = record(555);
  const view = flatten(render(row, 'zh'));
  const summary = flatten(view.find(n => n?.type === 'summary')).join('');
  assert.match(summary, /提问结果：共 3 题，已答 1 题/);
  assert.match(summary, /每道题的实际结果如下（已回答、已跳过或已超时）。/);
  const text = view.filter(v => typeof v === 'string').join('');
  assert.match(text, /one · 问题：\$&\?/);
  assert.match(text, /已选答案：2\. A — second3\. B/);
  assert.match(text, /DSH 可能把同名选项都标为已选/);
  assert.match(text, /自定义回答：\$&\nA/);
  assert.match(text, /CSV · 问题：Encoding\?Data file.*已跳过.*XML · 问题：Encoding\?Index file.*已超时（未作答）/);
  assert.ok(!view.some(n => ['button', 'input', 'textarea'].includes(n?.type)));
  assert.equal(render(row, 'en', { sessionId: 'b' }), null);
  assert.equal(render(row, 'en', { useAccess: path => path !== 'async-tools-ask/record' }), null);
  row.questions[0] = { ...row.questions[2], id: 'one' };
  const en = flatten(render(row, 'en')).join('');
  assert.match(en, /Question results: 0 of 3 answered/);
  assert.match(en, /Here is the outcome for each question \(answered, skipped, or timed out\)\./);
  assert.match(en, /Skipped/);
  assert.match(en, /Timed out \(no answer\)/);
  assert.doesNotMatch(en, /Skipped by the user|DSH summary|Custom answer|Selected answers|same label/);
});

test('incomplete records still show verified counts, choices and states without exposing custom text', () => {
  const row = { ...record(9), incomplete: true };
  for (const lang of ['zh', 'en']) {
    const nodes = flatten(render(row, lang));
    const summary = flatten(nodes.find(n => n?.type === 'summary'));
    assert.ok(summary.includes(ui.DICTIONARIES[lang]['ask.record.incomplete']));
    assert.ok(summary.includes(lang === 'zh' ? '提问结果：共 3 题，已答 1 题' : 'Question results: 1 of 3 answered'));
    assert.ok(nodes.includes(ui.DICTIONARIES[lang]['ask.record.skipped']));
    assert.ok(nodes.includes(ui.DICTIONARIES[lang]['ask.record.expired']));
    assert.ok(nodes.includes(ui.DICTIONARIES[lang]['ask.record.selected']));
    assert.ok(!nodes.some(n => typeof n === 'string' && n.includes('$&\nA')));
  }
});

test('record title uses the same translator as the panel for every uiLang and host locale', () => {
  const row = record(42);
  for (const uiLang of ['auto', 'zh', 'en']) {
    for (const host of ['zh', 'en', 'fr']) {
      const locale = { getSnapshot: () => ({ active: host }) };
      const expected = ui.askTranslator(uiLang, locale)('ask.record.title')
        .replace('{总题数}', '3').replace('{已答题数}', '1');
      const settings = source({ confirmed: true, settings: { uiLang } });
      const view = flatten(ui.AskRecordView({ sessionId: 'a', useAccess: () => true,
        node: { data: { sessionId: 'a', row }, anchorSeq: row.seq }, atsSettings: settings, atsLocale: locale }));
      assert.ok(flatten(view.find(n => n?.type === 'summary')).includes(expected));
    }
  }
});

test('record title redraws after the settings store uiLang changes', () => {
  const row = record(43);
  const settings = source({ confirmed: true, settings: { uiLang: 'zh' } });
  const view = () => flatten(ui.AskRecordView({ sessionId: 'a', useAccess: () => true,
    node: { data: { sessionId: 'a', row }, anchorSeq: row.seq }, atsSettings: settings }));
  const summary = nodes => flatten(nodes.find(n => n?.type === 'summary')).join('');
  assert.match(summary(view()), /提问结果：共 3 题，已答 1 题/);
  assert.equal(settings.listeners.size, 1, 'the record view subscribes to the settings store instead of reading it once');
  settings.set({ confirmed: true, settings: { uiLang: 'en' } });
  assert.match(summary(view()), /Question results: 1 of 3 answered/);
});

test('clean all-answered records render no node; skipped, expired, incomplete or ambiguous records keep one', async t => {
  const answered = (extra = {}) => ({ id: 'one', question: 'Pick one', state: 'answered',
    options: [{ label: 'A' }, { label: 'B' }], selected: [0], ...extra });
  async function nodeOf(row) {
    const event = result(70);
    const h = harness([event]);
    t.after(ui.installAskRecords(h.ctx, h.remote));
    h.calls[0].reply({ seq: 70, kind: 'direct', ...row }); await flush();
    return h.node(event);
  }
  assert.equal(await nodeOf({ questions: [answered(), { ...answered(), id: 'two' }] }), null,
    'all answered without ambiguity relies on the native reply bubble');
  const cases = [
    [{ questions: [answered({ state: 'skipped', selected: [] })] }, true, 'a skipped question keeps the record'],
    [{ questions: [answered({ state: 'expired', selected: [] })] }, true, 'an expired question keeps the record'],
    [{ questions: [] }, false, 'an empty verified row is rejected before the record card'],
    [{ incomplete: true, questions: [answered()] }, true, 'an incomplete row keeps the record'],
    [{ questions: [answered({ selected: [0], options: [{ label: 'A', description: 'first' }, { label: 'A', description: 'second' }] })] },
      true, 'same labels with different descriptions keep the record'],
    [{ questions: [answered({ selected: [0], options: [{ label: 'A', description: 'same' }, { label: 'A', description: 'same' }] })] },
      false, 'same labels with the same description need no disambiguation card'],
  ];
  for (const [row, kept, message] of cases) assert.equal(!!(await nodeOf(row)), kept, message);
});

test('a matching ask-status message card suppresses the duplicate record card', async t => {
  async function nodeWithStatus(questionIds) {
    const row = record(70), event = result(70);
    const status = { type: 'user/message', seq: 71, data: { source: {
      kind: 'dsh-async-tools', messageType: 'ask-status',
      questions: questionIds.map(id => ({ id, state: 'skipped', selected: [] })) } } };
    const h = harness([event, status]);
    t.after(ui.installAskRecords(h.ctx, h.remote));
    h.calls[0].reply(row); await flush();
    return h.node(event);
  }
  assert.equal(await nodeWithStatus(['one', 'two', 'three']), null,
    'the expanded ask-status card is the single result card for this mixed batch');
  assert.ok(await nodeWithStatus(['one']), 'a record card stays when no matching status message covers the batch');

  const row = record(80), event = result(80);
  const h = harness([event]);
  t.after(ui.installAskRecords(h.ctx, h.remote));
  h.calls[0].reply(row); await flush();
  assert.ok(h.node(event), 'the record card exists before the status message is available');
  const status = { type: 'user/message', seq: 81, data: { source: {
    kind: 'dsh-async-tools', messageType: 'ask-status',
    questions: row.questions.map(q => ({ id: q.id, state: q.state, selected: q.selected })) } } };
  h.first.eventSource.set({ revision: 2, change: { kind: 'append', entries: [{ event: status }] },
    entries: [{ event }, { event: status }] });
  await flush();
  assert.equal(h.node(event), null, 'a later status message removes the duplicate record card');
});

const hostTest = await hostTestFor('@deepseek-ai/cordis');
hostTest('Cordis re-entry starts from the existing page and releases all subscriptions on withdrawal', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const root = new Context(), event = result(8), h = harness([event]);
  h.first.ctx = root;
  for (const name of ['sessions', 'uiSession', 'uiConversation', 'remoteAccess']) root.provide(name, h.ctx[name]);
  const parent = await root.inject(['sessions', 'uiSession', 'uiConversation', 'remoteAccess'], ctx => {
    ctx.inject(['askTest'], scope => ui.installAskRecords(scope, scope.askTest));
  });
  const withdraw = root.provide('askTest', h.remote); await flush();
  h.calls[0].reply(record(8)); await flush();
  assert.ok(h.node(event));
  await withdraw(); await flush();
  assert.equal(h.node(event), null);
  assert.equal(h.first.eventSource.listeners.size, 0);
  root.provide('askTest', h.remote); await flush();
  assert.equal(h.calls.length, 2);
  h.calls[1].reply(record(8)); await flush();
  assert.ok(h.node(event));
  await parent.dispose();
  assert.equal(h.first.eventSource.listeners.size, 0);
  assert.equal(h.node(event), null);
});
