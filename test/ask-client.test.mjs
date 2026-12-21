import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { hostTestFor } from './_host-gate.mjs';
const hostTest = await hostTestFor('@deepseek-ai/cordis');

hostTest('client apply wires the dock on first Cordis injection and releases it on dependency withdrawal or unload', async t => {
  const { Context } = await import('@deepseek-ai/cordis');
  const root = new Context();
  const handlers = new Map();
  const document = {
    addEventListener(type, fn, options) { assert.ok(options.passive && options.capture); handlers.set(type, fn); },
    removeEventListener(type) { handlers.delete(type); },
  };
  let model;
  const { ui, ctx, remote, notices } = setup(t, { wiring: true, document });
  const events = [];
  const mount = Promise.withResolvers();
  const namespace = 'remote.async-tools-ask';
  const entry = 'conversation.input.dock';
  const provide = () => root.provide(namespace, remote);
  ctx.remote = { $mount() { events.push('mount'); return mount.promise; }, $on: () => noop,
    'async-tools-ask': remote };
  ctx.configForms.whileServed = (_, fn) => fn();
  ctx.uiConversation = {};
  ctx.locale = { register: () => noop };
  ctx.slots = { inject: (name, fn) => name === entry ? fn() : noop, register(options, component) {
    assert.equal(options.name, entry); assert.equal(component, ui.AskPanel);
    assert.equal(options.id, 'dsh-async-tools'); model = options.inject().ask; assert.ok(model);
    events.push('dock'); return () => events.push('release');
  } };
  for (const [name, service] of Object.entries(ctx)) root.provide(name, service);
  const plugin = await root.inject(Object.keys(ctx), scope => ui.apply(scope));
  t.after(() => plugin.dispose());
  await flush(); assert.deepEqual(events, ['mount']);
  mount.resolve(() => events.push('unmount')); await flush();
  assert.deepEqual(events, ['mount']);
  const withdraw = provide(); await flush();
  assert.deepEqual(events, ['mount','dock']); assert.ok(notices.has('b'));
  handlers.get('compositionstart')({ type: 'compositionstart', isTrusted: true });
  handlers.get('compositionend')({ type: 'compositionend', isTrusted: true });
  assert.equal(model.page.composing, true, 'composition ending still suppresses reveal in the current input task');
  handlers.get('keydown')({ key: 'Tab', isTrusted: true });
  assert.equal(model.page.tab, true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(model.page.tab, false); assert.equal(model.page.composing, false);
  await withdraw(); await flush();
  assert.deepEqual(events, ['mount','dock','release']); assert.equal(notices.size, 0);
  provide(); await flush();
  assert.deepEqual(events, ['mount','dock','release','dock']);
  await plugin.dispose(); await flush();
  assert.equal(notices.size, 0);
  assert.deepEqual(events, ['mount','dock','release','dock','release','unmount']);
  assert.equal(handlers.size, 0);
});

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const noop = () => {};
function item(batchId, questionId = 'q') {
  return { sessionId: 'a', batchId, questionId, question: 'Which?', options: [{ label: 'A' }, { label: 'A', description: 'second' }],
    phase: 'waiting', expiresAt: 25000, revision: 1, startSeq: 4 };
}
function frame(items, revision = 1) {
  return { principal: 'owner', generation: 'instance', sessionId: 'a', revision, serverNow: 1000, configRevision: 3, items };
}
function receiptValue(req, extra = {}) {
  return { action: req.operation ?? req.action, sessionId: req.sessionId, generation: req.generation, operationId: req.operationId,
    ...(req.batchId !== undefined ? { batchId: req.batchId } : {}),
    ...(req.questionId !== undefined ? { questionId: req.questionId } : {}), ...extra };
}
function stream(first, signal) {
  const queue = [first];
  let resume, failure;
  signal.addEventListener('abort', () => resume?.(), { once: true });
  return { push(value) { queue.push(value); resume?.(); },
    fail(error = new Error('stream failed')) { failure = error; resume?.(); },
    async *[Symbol.asyncIterator]() {
    while (!signal.aborted) {
      if (failure) throw failure;
      if (queue.length) yield queue.shift();
      else await new Promise(resolve => { resume = resolve; });
    }
  } };
}
function connectionStub(initial = 'connected') {
  const listeners = new Set();
  let value = initial;
  return { state: { getSnapshot: () => value, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } },
    set(next) { value = next; for (const fn of listeners) fn(); } };
}
// 可控定时器：只登记不触发，测试按延时毫秒数点名触发（恢复说明的保留期是 ASK_RECONNECTED_MIN_MS）。
function timerStub() {
  const timers = new Map();
  let seq = 0;
  return { timers,
    setTimeout(fn, ms) { timers.set(++seq, { fn, ms }); return seq; },
    clearTimeout(id) { timers.delete(id); },
    pending(ms) { return [...timers.values()].filter(timer => timer.ms === ms); },
    fire(ms) { for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.fn(); } } };
}
function restoredNote(h) { return flatten(h.render()).some(n => n?.props?.id === 'test-id-reconnected'); }
function setup(t, options = {}) {
  const calls = [], notices = new Map(), storage = options.storage ?? new Map();
  const denied = new Set(options.denied);
  const releases = new Map();
  let ui;
  const react = { createElement: (type, props, ...children) => ({ type, props, children }), useLayoutEffect: noop,
    useEffect: noop, useRef: current => ({ current }), useState: state => [state, noop], useReducer: (_,state) => [state, noop],
    useId: () => 'test-id', useSyncExternalStore: (_, read) => read() };
  const sessionStorage = options.sessionStorage ?? { getItem: key => storage.get(key), removeItem: key => storage.delete(key),
    setItem(key, value) { if (options.noSpace) throw Error(); storage.set(key, value); } };
  const context = { crypto, performance, Date, AbortController, setInterval, clearInterval, setTimeout, clearTimeout, sessionStorage, queueMicrotask };
  if (options.ticker) context.setInterval = options.ticker;
  if (options.setTimeout) { context.setTimeout = options.setTimeout; context.clearTimeout = options.clearTimeout ?? noop; }
  runInNewContext(source, Object.assign(context, {
    window: { __ModuleLoader__: { load({ factory }) { ui = factory(id => id === 'react' ? react : {}); } } } }));
  if (options.document) context.document = options.document;
  function when(path, fn) {
    if (denied.has(path)) return noop;
    const release = fn();
    releases.set(path, release);
    return release;
  }
  const access = path => !denied.has(path);
  const ctx = {
    remoteAccess: { source: (_,id,path) => ({ getSnapshot: () => access(path) }), whenAccess: when },
    sessions: { list: { getSnapshot: () => ({ phase: 'ready', byId: { a: {}, b: {} } }), subscribe: () => noop } },
    configForms: { get: () => ({ subscribe: () => noop, getSnapshot: () => ({}) }) },
    uiSession: { whenAccess: (id,path,fn) => when(path,fn), registerPendingInteraction(rank) {
      return carrier => {
        assert.equal(rank(carrier), -1);
        assert.ok(Object.isFrozen(carrier) && Object.isFrozen(carrier.questions));
        assert.equal(carrier.questions.length, 0);
        notices.set(carrier.sessionId,carrier);
        return () => notices.delete(carrier.sessionId);
      };
    } },
  };
  const h = { storage, notices, calls, ui, state: options.state || frame([item('one'),item('two')]),
    revoke(path) { denied.add(path); releases.get(path)?.(); } };
  const remote = {
    discover(payload, signal) {
      return h.discovery = stream({ generation: 'instance', serverNow: 1000,
        sessions: ['b','hidden'].map(sessionId => ({ sessionId, revision: 1, expiresAt: 14000 })) }, signal);
    },
    follow(payload, signal) { return h.follow = stream(h.state, signal); },
    state: async () => h.slowState ?? ({ ok: true, value: h.state }),
  };
  for (const method of ['extend','autoExtend','answer','ignore','receipt']) remote[method] = async req => {
    calls.push(req);
    return { ok: true, value: await options.respond?.(req) };
  };
  h.input = { draft: '', attachmentIds: [], phase: 'plain', queue: ['queued'] };
  h.remote = remote;
  h.session = { running: true, removed: false, sessionId: 'a', subagent: null, openState: 'open' };
  h.binding = { session: { getSnapshot: () => h.session }, ctx: {} };
  h.turn = 8;
  h.react = react;
  ctx.sessions.binding = () => h.binding;
  ctx.sessions.scope = id => ({ conversation: { cancel() { calls.push({ action: 'cancel', id }); } } });
  ctx.uiSession.pendingInteractions = { getSnapshot: () => notices };
  ctx.uiConversation = { binding: () => ({ openTurn: { getSnapshot: () => h.turn } }) };
  ctx.conversation = { blocks: { storeFor: () => ({ getSnapshot: () => h.block }) },
    input: { for: () => ({ state: { getSnapshot: () => h.input } }) } };
  if (options.wiring) return { ...h, ctx, remote };
  if (options.connection) ctx.inject = (names, fn) => {
    assert.equal(names.length, 1); assert.equal(names[0], 'connection');
    const cleanup = fn({ connection: options.connection });
    return { dispose() { cleanup?.(); } };
  };
  h.connection = options.connection;
  const model = h.model = ui.createAskModel(ctx, remote);
  t.after(() => model.dispose());
  h.mount = (busy = false) => {
    h.busy = busy;
    const off = model.mount('a', true, access('async-tools-ask/receipt'), { busy: () => h.busy, visible: () => !h.hidden });
    h.s = model.sessions.get('a');
    return off;
  };
  h.render = () => ui.AskPanel({ ask: model, inputActions: { focus() { h.focusedInput = true; } }, sessionId: 'a', useAccess: access, useInput: select => select(h.input),
    useSessionRetainInfo: () => ({ mainView: 1 }), useSession: select => select(h.session), useSessionStatus: () => notices.get('a') });
  return h;
}
function flatten(node) {
  if (Array.isArray(node)) return node.flatMap(flatten);
  return node?.children ? [node, ...flatten(node.children)] : [node];
}

test('one reveal decision per arrival: discovery remembers editing, detail remembers IME, hidden views never replay', async t => {
  const h = setup(t, { state: frame([]) }); h.mount(); await flush();
  assert.equal(flatten(h.render()).some(n => n?.props?.className === 'ats-ask-panel'), false);
  assert.equal(flatten(h.render()).some(n => n?.props?.['aria-live'] === 'polite'), true);
  h.busy = true;
  h.discovery.push({ generation: 'instance', serverNow: 1000, sessions: [{ sessionId: 'a', revision: 2, expiresAt: 25000 }] });
  await flush(); h.busy = false;
  h.follow.push(frame([item('new')], 2)); await flush();
  assert.equal(h.s.open, false); assert.equal(h.s.announcement.n, 1);
  h.model.page.composing = true;
  h.follow.push(frame([item('new'),item('ime')], 3)); await flush();
  h.model.page.composing = false;
  h.follow.push(frame([item('new'),item('ime')], 3)); await flush();
  assert.equal(h.s.open, false);
  h.hidden = true;
  h.follow.push(frame([item('hidden')], 4)); await flush(); h.hidden = false;
  assert.equal(h.s.open, false); assert.equal(h.s.announcement.seq, 2);
  h.follow.push(frame([item('idle'),item('idle','q2')], 5)); await flush();
  assert.equal(h.s.open, true); assert.equal(h.s.announcement.n, 2);
  const title = flatten(h.render()).find(n => n?.props?.className === 'ats-ask-title');
  assert.equal(title.props['aria-controls'], 'test-id');
  flatten(h.render()).find(n => n?.type === h.ui.AskItem).props.onEditing(true);
  h.follow.push(frame([{ ...item('idle'), phase: 'expired' }], 6)); await flush();
  assert.equal(h.s.open, true); assert.equal(h.s.lateOpen.has('idle'), true);
  assert.equal(h.notices.has('a'), false);
});

test('collapsed manual action reports each affected batch separately and dismisses only one row', async t => {
  const h = setup(t, { respond: req => ({ ...req, status: 'rejected', results: [
    { batchId: 'one', question: 'First?', status: 'rejected' }, { batchId: 'two', question: 'Second?', status: 'uncertain' },
  ] }) });
  h.mount(); await flush();
  const rows = () => flatten(h.render()).filter(n => n?.props?.className === 'ats-ask-note');
  const action = flatten(h.render()).find(n => n?.props?.className === 'ats-ask-extend');
  action.props.onClick(); await flush();
  assert.equal(h.s.open, false); assert.equal(rows().length, 2);
  assert.match(flatten(rows()[0]).join(' '), /First\?.*No time was added/);
  flatten(rows()[0]).find(n => n?.type === 'button').props.onClick();
  assert.equal(rows().length, 1); assert.match(flatten(rows()).join(' '), /Second\?/);
  for (const [options, expected] of [
    [{ noSpace: true }, /wasn’t sent/], [{ respond: req => ({ ...req, status: 'empty' }) }, /no questions still waiting/],
    [{ respond: () => undefined }, /Couldn’t confirm the extension/],
  ]) {
    const next = setup(t, options); next.mount(); await flush(); next.model.actions.extend(next.s); await flush();
    for (const op of next.s.ops.values()) op.at -= 6000;
    assert.equal(next.s.open, false); assert.match(flatten(next.render()).join(' '), expected);
  }
});

test('submission feedback uses the original selection, not an unselected or subsequently edited draft', async t => {
  const signal = Promise.withResolvers();
  const h = setup(t, { state: frame([]), respond: async req => { await signal.promise; return { ...req, status: 'accepted', outcome: 'returned' }; } });
  h.mount(); await flush(); h.state = frame([item('old','question-id')], 2); h.follow.push(h.state); await flush();
  const question = h.s.frame.items[0];
  h.model.actions.noteDraft(question, { custom: false, draft: 'opposite decision', selected: [0] });
  h.model.actions.answer(question, [0], undefined, noop);
  h.model.actions.noteDraft(question, { custom: true, draft: 'changed decision', selected: [] });
  h.state = frame([], 3); h.follow.push(h.state); await flush();
  const [op] = h.s.ops.values(); op.at -= 6000;
  const text = () => flatten(h.render()).join(' ');
  assert.match(text(), /question-id.*Couldn’t confirm.*Selected answers:.*A/);
  assert.doesNotMatch(text(), /opposite decision|changed decision/);
  signal.resolve(); await flush(); assert.match(text(), /Answer submitted.*A/);
  assert.doesNotMatch(text(), /opposite decision|changed decision/);
  assert.doesNotMatch([...h.storage.values()].join(' '), /opposite decision|submitted/);
  op.until = Date.now() - 1;
  assert.match(text(), /Unsubmitted answer draft/);
  assert.ok(flatten(h.render()).some(n => n?.type === 'textarea' && n.props.readOnly && n.props.value === 'changed decision'));
  const restored = setup(t, { storage: new Map(h.storage), state: h.state }); restored.mount(); await flush();
  assert.ok(flatten(restored.render()).some(n => n?.type === 'textarea' && n.props.value === 'changed decision'));
  assert.deepEqual(restored.calls, []);
  h.model.actions.toggle(h.s);
  h.busy = true; h.follow.push(frame([item('new')], 4)); await flush();
  assert.equal(h.s.open, false, 'the dismissed entry cannot cause a new batch to open during message editing');
});

for (const outcome of ['unknown', 'failed', 'returned']) {
  test('in-flight selection edits remain separate after ' + outcome + ', dismissal and reload', async t => {
    const write = Promise.withResolvers();
    const h = setup(t, { state: frame([item('one')]) });
    h.remote.answer = req => { h.calls.push(req); return write.promise; };
    h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
    const [question] = h.s.frame.items;
    h.model.actions.noteDraft(question, { selected: [0], draft: 'same text', custom: false });
    h.model.actions.answer(question, [0], undefined, noop);
    h.model.actions.noteDraft(question, { selected: [1], draft: 'same text', custom: false });
    h.state = frame([], 2); h.follow.push(h.state); await flush();
    write.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', outcome, cancelled: outcome === 'failed' }) });
    await flush();
    const nodes = flatten(h.render());
    const receipt = nodes.find(n => n?.props?.id?.includes('-result-'));
    assert.doesNotMatch(flatten(receipt).join(' '), /Selected options: 2|Unsubmitted answer draft/);
    if (outcome !== 'returned') assert.ok(flatten(receipt).includes('Selected options: 1'));
    assert.ok(nodes.includes('Unsubmitted answer draft') && nodes.includes('Selected options: 2'));
    flatten(receipt).find(n => n?.type === 'button').props.onClick();
    const next = setup(t, { storage: h.storage, state: h.state }); next.mount(); await flush();
    assert.ok(flatten(next.render()).includes('Selected options: 2'));
    assert.ok(flatten(next.render()).some(n => n?.type === 'textarea' && n.props.readOnly && n.props.value === 'same text'));
    assert.ok(next.calls.every(req => req.action === 'receipt'));
  });
}

test('unknown manual extension protects its possible targets, not a later batch or a replacement service', async t => {
  const old = { ...item('old'), receivedAt: 100 };
  const h = setup(t, { state: frame([old]) }); h.mount(); await flush();
  h.model.actions.extend(h.s); await flush();
  const manual = () => h.calls.filter(r => r.action === 'extend');
  const later = { ...item('later'), receivedAt: manual()[0].latest + 1 };
  h.follow.push(frame([old, later], 2)); await flush();
  assert.equal(h.s.open, true, 'receipt checks do not prevent an idle reveal');
  h.model.actions.extend(h.s); assert.equal(manual().length, 1, 'the original batch would be affected again');
  h.state = frame([{ ...old, phase: 'expired' }, later], 3);
  h.follow.push(h.state); await flush();
  const next = setup(t, { state: h.state, storage: h.storage }); next.mount(); await flush();
  next.model.actions.extend(next.s);
  assert.equal(next.calls.filter(r => r.action === 'extend').length, 1, 'restored lock excludes the newer batch');
  h.model.actions.extend(h.s); await flush(); assert.equal(manual().length, 2);
  h.state = { ...frame([{ ...item('replacement'), receivedAt: 200 }]), generation: 'new-service' };
  h.follow.push(h.state); await flush();
  h.model.actions.extend(h.s); assert.equal(manual().length, 3);
  assert.equal(manual()[2].generation, 'new-service');
  assert.equal(h.s.ops.has(manual()[0].operationId), true, 'unknown original result remains available');
});

test('failed or timed-out independent state cannot erase a healthy follow baseline or replay an old frame', async t => {
  for (const timeout of [false,true]) {
    let tick;
    const h = setup(t, { state: frame([]), ticker(fn) { tick = fn; } });
    const read = Promise.withResolvers(); h.slowState = read.promise; h.mount(); await flush();
    if (timeout) { h.s.read.start -= 5100; tick(); }
    else read.reject(Error('unavailable'));
    await flush();
    h.follow.push(frame([item('current')], 3)); await flush();
    assert.equal(h.s.stale, false);
    h.model.actions.autoExtend(h.s, h.s.frame.items[0]);
    assert.equal(h.calls[0].action, 'autoExtend');
    assert.ok(Number.isFinite(h.calls[0].earliest) && Number.isFinite(h.calls[0].latest));
    read.resolve({ ok: true, value: frame([item('obsolete')], 2) }); await flush();
    assert.equal(h.s.frame.items[0].batchId, 'current');
    assert.equal(h.calls.filter(r => r.action === 'autoExtend').length, 1);
  }
});

test('first focus without a current clock waits for calibration; expiry or generation change cancels the unsent action', async t => {
  for (const outcome of ['calibrated','expired','replaced']) {
    const h = setup(t, { state: frame([]) }); h.mount(); await flush();
    const delayed = Promise.withResolvers(); h.slowState = delayed.promise;
    const arrival = { ...frame([item('new')], 2), generation: 'second' };
    h.follow.push(arrival); await flush();
    const target = h.s.frame.items[0];
    h.model.actions.autoExtend(h.s, target); h.model.actions.autoExtend(h.s, target);
    assert.equal(h.calls.length, 0);
    if (outcome === 'expired') h.follow.push({ ...arrival, revision: 3, items: [{ ...target, phase: 'expired' }] });
    if (outcome === 'replaced') h.follow.push({ ...arrival, generation: 'third', revision: 4 });
    await flush(); delayed.resolve({ ok: true, value: arrival }); await flush();
    const writes = h.calls.filter(r => r.action === 'autoExtend');
    assert.equal(writes.length, outcome === 'calibrated' ? 1 : 0);
    if (writes.length) {
      assert.equal(writes[0].generation, 'second'); assert.equal(writes[0].revision, 2);
      assert.ok(Number.isFinite(writes[0].earliest) && Number.isFinite(writes[0].latest));
    }
    if (outcome === 'replaced') assert.equal(h.s.frame.generation, 'third');
  }
});

test('follow baseline after remount supplies timing before state; touch release then focus extends once', async t => {
  const h = setup(t, { state: frame([{ ...item('touch'), options: [] }]) });
  const off = h.mount(); await flush(); h.model.actions.toggle(h.s); await flush(); off();
  const delayed = Promise.withResolvers(); h.slowState = delayed.promise;
  h.state = { ...h.state, serverNow: 5000 };
  h.mount(); await flush();
  const card = flatten(h.render()).find(n => n?.type === h.ui.AskItem);
  const nodes = flatten(h.ui.AskItem(card.props));
  const group = nodes.find(n => n?.props?.className === 'ats-ask-opts').props;
  const touch = { pointerId: 4, pointerType: 'touch', isTrusted: true };
  group.onPointerDownCapture(touch); group.onPointerUpCapture(touch);
  group.onFocusCapture(touch);
  assert.equal(h.calls.length, 1);
  const request = h.calls[0];
  assert.equal(request.action, 'autoExtend');
  assert.ok(Number.isFinite(request.earliest) && request.earliest >= 5000 && request.latest >= request.earliest);
  nodes.find(n => n?.type === 'textarea').props.onClick(touch);
  h.model.actions.extend(h.s);
  assert.deepEqual(h.calls.map(r => r.action), ['autoExtend','extend']);
  assert.ok(h.calls[1].earliest >= 5000);
  delayed.resolve({ ok: true, value: h.state }); await flush();
});

test('two identical expired batches keep two cards and collapse to one after a late answer', async t => {
  const h = setup(t, { state: frame([]) }); h.mount(); await flush();
  const expired = batchId => ({ ...item(batchId), phase: 'expired', canAnswer: true });
  h.follow.push(frame([expired('one'), expired('two')], 2)); await flush();
  h.model.actions.toggle(h.s); h.s.lateOpen.add('one'); h.s.lateOpen.add('two'); await flush();
  const cards = () => flatten(h.render()).filter(n => n?.type === h.ui.AskItem);
  assert.equal(cards().length, 2);
  assert.notEqual(cards()[0].props.item.batchId, cards()[1].props.item.batchId);
  const title = h.ui.DICTIONARIES.en['ask.summary.late'].replace('{题数}', '2');
  assert.match(flatten(h.render()).join(' '), new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  h.follow.push(frame([expired('two')], 3)); await flush();
  assert.equal(cards().length, 1);
  assert.equal(cards()[0].props.item.batchId, 'two');
  assert.match(flatten(h.render()).join(' '), new RegExp(h.ui.DICTIONARIES.en['ask.summary.lateOne'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  h.follow.push(frame([expired('two')], 3)); await flush();
  assert.equal(cards().length, 1);
});

test('late drafts stay with their own question identity', async t => {
  const h = setup(t, { state: frame([]) }); h.mount(); await flush();
  const expired = batchId => ({ ...item(batchId), phase: 'expired', canAnswer: true });
  h.follow.push(frame([expired('one'), expired('two')], 2)); await flush();
  h.model.actions.toggle(h.s); h.s.lateOpen.add('one'); h.s.lateOpen.add('two'); await flush();
  const [first, second] = h.s.frame.items;
  h.model.actions.noteDraft(first, { draft: 'first only', custom: true });
  h.model.actions.answer(second, [0], undefined, noop); await flush();
  assert.equal(h.model.actions.draftOf(first).draft, 'first only');
  assert.equal(h.model.actions.draftOf(second), undefined);
  assert.notEqual(JSON.stringify([first.batchId, first.questionId]), JSON.stringify([second.batchId, second.questionId]));
});

test('a late answer with outcome pending keeps its draft while the batch has not returned', async t => {
  let tick, outcome = 'pending';
  const h = setup(t, { state: frame([]), ticker(fn) { tick = fn; }, respond: req => receiptValue(req, { status: 'accepted', outcome, late: true }) });
  h.mount(); await flush();
  const expired = { ...item('one'), phase: 'expired', canAnswer: true };
  h.follow.push(frame([expired], 2)); await flush();
  h.model.actions.toggle(h.s); h.s.lateOpen.add('one'); await flush();
  const first = h.s.frame.items[0];
  h.model.actions.noteDraft(first, { draft: 'waiting text', custom: true });
  h.model.actions.answer(first, [0], undefined, noop); await flush();
  const op = [...h.s.ops.values()].find(o => o.action === 'answer');
  assert.equal(op.outcome, 'pending');
  assert.equal(h.model.actions.draftOf(first).draft, 'waiting text');
  h.follow.push(frame([], 3)); await flush();
  assert.equal(h.model.actions.draftOf(first).draft, 'waiting text');
  outcome = 'returned'; tick(); await flush();
  assert.equal(h.model.actions.draftOf(first), undefined);
});

test('settling preserves the editor and draft but is neither waiting nor answerable until confirmed expired', async t => {
  const q = { ...item('expiry'), options: [] };
  const h = setup(t, { state: frame([]) }); h.mount(); await flush();
  h.follow.push(frame([q], 2)); await flush();
  const card = () => flatten(h.render()).find(n => n?.type === h.ui.AskItem);
  const initial = card(); initial.props.onEditing(true);
  h.model.actions.noteDraft(initial.props.item, { draft: 'line 1\nline 2', custom: true });
  h.follow.push(frame([{ ...q, phase: 'settling' }], 3)); await flush();
  const pending = card(); assert.equal(pending.props.key, initial.props.key);
  const nodes = flatten(h.ui.AskItem(pending.props));
  assert.equal(nodes.find(n => n?.type === 'textarea').props.value, 'line 1\nline 2');
  for (const name of ['ats-ask-submit','ats-ask-skip']) assert.equal(nodes.find(n => n?.props?.className === name).props.disabled, true);
  assert.doesNotMatch(nodes.join(' '), /Can still answer|remaining/);
  assert.equal(h.notices.has('a'), false);
  h.model.actions.answer(pending.props.item, [], 'draft', noop); h.model.actions.ignore(pending.props.item, noop);
  h.model.actions.extend(h.s); pending.props.onAutoExtend(); assert.equal(h.calls.length, 0);
  h.follow.push(frame([{ ...q, phase: 'expired' }], 4)); await flush();
  assert.equal(card().props.key, initial.props.key); assert.equal(card().props.canAnswer, true);
  assert.match(flatten(h.ui.AskItem(card().props)).join(' '), /Can still answer/);
  h.follow.push(frame([], 5)); await flush(); assert.equal(card(), undefined);
  assert.match(flatten(h.render()).join(' '), /Unsubmitted answer draft/);
  assert.equal(flatten(h.render()).some(n => n?.props?.['aria-live'] === 'polite'), true);
});

test('program focus is inert; trusted Tab or first edit extends the active batch only once', async t => {
  const h = setup(t, { state: frame([]) }); h.mount(); await flush();
  h.follow.push(frame([item('first'),item('second')], 2)); await flush();
  const cards = flatten(h.render()).filter(n => n?.type === h.ui.AskItem);
  const groups = cards.map(card => flatten(h.ui.AskItem(card.props)).find(n => n?.props?.className === 'ats-ask-opts'));
  groups[0].props.onFocusCapture({ isTrusted: true }); assert.equal(h.calls.length, 0);
  h.model.page.tab = true;
  groups[0].props.onFocusCapture({ isTrusted: true });
  groups[0].props.onFocusCapture({ isTrusted: true });
  flatten(groups[1]).find(n => n?.type === 'button').props.onClick({ isTrusted: true });
  assert.deepEqual(h.calls.map(r => [r.action, r.batchId]), [['autoExtend','first'],['autoExtend','second']]);
});

test('stopping requires a matching binding, turn, permission, reminder and unchanged waiting set after confirmation', async t => {
  const h = setup(t); h.mount(); await flush();
  const button = () => flatten(h.render()).find(n => n?.type?.name === 'AskStop');
  assert.equal(button(), undefined);
  h.input.draft = ' unsent '; h.input.phase = 'sending'; assert.equal(button(), undefined);
  h.input.phase = 'plain'; h.block = {}; assert.equal(button(), undefined); h.block = undefined;
  const states = []; let cursor;
  h.react.useState = init => { const key = cursor++; return [states[key] ?? init, value => { states[key] = value; }]; };
  function render() { cursor = 0; const node = button(); return flatten(node.type(node.props)); }
  async function confirm() {
    await render().find(n => n?.type === 'button').props.onClick();
    assert.equal(h.calls.length, 0);
    const nodes = render(); assert.match(nodes.join(' '), /Stopping cancels/);
    const second = nodes.find(n => n?.type === 'button');
    assert.equal(second.props['aria-describedby'], 'test-id');
    return second.props.onClick;
  }
  for (const change of [() => { h.turn++; }, () => { h.binding = { ...h.binding }; },
    () => { h.s.frame.items.pop(); }, () => { h.session.running = false; }]) {
    const stop = await confirm(); change(); await stop(); assert.equal(h.calls.length, 0); h.session.running = true;
  }
  const stop = await confirm(); await stop();
  assert.deepEqual(h.calls, [{ action: 'cancel', id: 'a' }]);
  assert.equal(h.input.draft, ' unsent '); assert.deepEqual(h.input.queue, ['queued']);
  h.revoke('session/cancel'); assert.equal(button(), undefined);
});

test('Typert descriptors declare exactly two cancellable streams and an independent record method', t => {
  const { ui } = setup(t);
  const methods = ui.ASK_REMOTE.descriptors.filter(d => d.namespace === 'async-tools-ask');
  assert.equal(methods.length, 9);
  assert.equal(methods.filter(d => d.method === 'record').length, 1);
  for (const d of methods) {
    assert.equal(d.parameters.length, 1);
    assert.equal(d.parameters[0].wire, 'submission');
    assert.equal(d.mode === 'stream', ['discover','follow'].includes(d.method));
    assert.equal(d.cancellation?.parameter, d.mode ? 'signal' : undefined);
  }
});

test('discovery does not create other session views; only waiting visible sessions publish a CUA-safe reminder', async t => {
  const h = setup(t);
  await flush();
  assert.deepEqual([...h.notices.keys()], ['b']);
  assert.equal(h.model.sessions.size, 0);
  h.mount(); await flush();
  assert.ok(h.notices.has('a'));
  h.revoke('async-tools-ask/discover');
  assert.deepEqual([...h.notices.keys()], ['a']);
  h.follow.push(frame([{ ...item('one'), phase: 'expired' }], 2)); await flush();
  assert.equal(h.notices.size, 0);
  assert.equal(h.s.open, false);
  assert.match(flatten(h.render()).join(' '), /can still be answered/);
});

test('draft activity suppresses initial reveal; an explicit collapse survives new batches, remount and refresh', async t => {
  const h = setup(t);
  const off = h.mount(true); await flush();
  assert.equal(h.s.open, false);
  assert.match(flatten(h.render()).join(' '), /Next deadline in/);
  h.model.actions.toggle(h.s); await flush();
  const itemNode = flatten(h.render()).find(n => n?.type === h.ui.AskItem);
  assert.ok(itemNode);
  assert.match(flatten(h.ui.AskItem(itemNode.props)).join(' '), /second/);
  h.model.actions.noteDraft(h.s.frame.items[0], { draft: 'private', custom: true });
  h.model.actions.toggle(h.s);
  h.state = frame([...h.state.items, item('three')], 2); h.follow.push(h.state); await flush();
  assert.equal(h.s.open, false);
  off(); h.mount(); await flush();
  assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).draft, 'private');
  const stored = [...h.storage.values()].join('');
  assert.match(stored, /private/);
  const record = JSON.parse([...h.storage.values()].at(-1));
  assert.ok(Array.isArray(record.drafts));
  assert.equal(record.drafts.some(entry => entry.draft === 'private' && Array.isArray(entry.askKey)), true);
  assert.doesNotMatch(stored, /Which\?/);
  for (const op of record.operations) assert.equal(Object.hasOwn(op, 'custom') || Object.hasOwn(op, 'selected'), false);
  const next = setup(t, { storage: h.storage, state: h.state }); next.mount(); await flush();
  assert.equal(next.s.open, false);
  assert.equal(next.s.announcement, null);
});

test('auto and manual extensions have independent locks, no client duration or batch list, and partial feedback', async t => {
  const h = setup(t, { respond: req => req.action === 'extend' ? { ...req, status: 'accepted', results: [
    { batchId: 'one', revision: 2, expiresAt: 35000, status: 'extended' },
    { batchId: 'two', question: 'Which?', status: 'rejected' },
  ] } : undefined });
  h.mount(); await flush();
  h.model.actions.toggle(h.s); await flush();
  const [i] = h.s.frame.items;
  const actions = h.model.actions;
  actions.autoExtend(h.s, i); actions.autoExtend(h.s, i);
  actions.extend(h.s); actions.extend(h.s);
  await flush();
  assert.deepEqual(h.calls.map(r => r.action), ['autoExtend','extend','receipt']);
  const [auto,manual] = h.calls;
  assert.equal(auto.batchId, 'one'); assert.equal(auto.questionId, undefined);
  assert.ok(manual.earliest <= manual.latest && manual.earliest >= 1000);
  assert.equal(manual.batchIds, undefined); assert.equal(manual.askExtendMs, undefined);
  assert.equal(manual.configRevision, 3);
  assert.equal(h.s.frame.items[0].expiresAt, 35000);
  assert.equal(h.s.frame.items[1].expiresAt, 25000);
  const items = flatten(h.render()).filter(n => n?.type === h.ui.AskItem);
  assert.match(flatten(items[1].props.faultNodes).join(' '), /No time was added/);
});

test('same-tab recovery only checks a receipt, a later cancellation replaces partial success without resending answers', async t => {
  let sent;
  const h = setup(t, { respond(req) { sent = req; return { ...req, status: 'accepted', outcome: 'pending' }; } });
  h.mount(); await flush();
  h.model.actions.toggle(h.s); await flush();
  const [i] = h.s.frame.items;
  h.model.actions.noteDraft(i, { selected: [1], custom: true, draft: ' exact\n' });
  h.model.actions.answer(i, [1], ' exact\n', noop); h.model.actions.ignore(i, noop);
  await flush();
  assert.equal(h.calls.length, 1); assert.equal(sent.selected[0], 2); assert.equal(sent.custom, ' exact\n');
  assert.match([...h.storage.values()].join(''), /exact/);
  assert.ok([...h.storage.keys()].every(key => key.startsWith('dsh-async-tools:ask:v4:')));
  assert.match(flatten(h.render()).join(' '), /Answer submitted for this question/);
  const next = setup(t, { storage: h.storage, state: frame([], 2), respond(req) {
    return { ...req, action: req.operation, status: 'accepted', outcome: 'failed', cancelled: true, question: 'Which?' };
  } });
  next.mount(); await flush();
  assert.deepEqual(next.calls.map(r => r.action), ['receipt']);
  assert.equal(next.calls[0].operationId, sent.operationId);
  const text = flatten(next.render()).join(' ');
  assert.match(text, /was cancelled/); assert.doesNotMatch(text, /Answer submitted/);
});

for (const action of ['answer', 'ignore', 'extend']) {
  test(action + ': repeated absence never unlocks, even after timeout, dismissal and refresh; a late receipt still wins', async t => {
    let tick;
    const write = Promise.withResolvers();
    const h = setup(t, { ticker(fn) { tick = fn; }, respond: req => receiptValue(req, { status: 'absent' }) });
    h.remote[action] = req => { h.calls.push(req); return write.promise; };
    h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
    const send = view => action === 'answer' ? view.model.actions.answer(view.s.frame.items[0], [0], undefined, noop)
      : action === 'ignore' ? view.model.actions.ignore(view.s.frame.items[0], noop) : view.model.actions.extend(view.s);
    send(h);
    const [op] = h.s.ops.values(); op.at -= 20000;
    for (let i = 0; i < 3; i++) { tick(); await flush(); }
    const text = h => flatten(h.render()).flatMap(n => n?.type === h.ui.AskItem ? flatten(h.ui.AskItem(n.props)) : n).join(' ');
    assert.match(text(h), /Couldn’t confirm/); assert.doesNotMatch(text(h), /wasn’t sent|again./);
    h.model.actions.dismiss(h.s, op); send(h);
    const restored = setup(t, { storage: new Map(h.storage), respond: req => receiptValue(req, { status: 'absent' }) });
    restored.mount(); await flush(); send(restored);
    assert.deepEqual(restored.calls.map(req => req.action), ['receipt']);
    assert.equal(h.calls.filter(req => req.action !== 'receipt').length, 1);
    const results = ['one', 'two'].map(batchId => ({ batchId, status: 'extended', expiresAt: 45000, revision: 2 }));
    write.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', ...(action === 'extend' ? { results } : { outcome: 'returned' }) }) });
    await flush();
    if (action === 'extend') assert.equal(h.s.frame.items[0].expiresAt, 45000);
    else assert.match(text(h), action === 'answer' ? /Answer submitted/ : /marked as skipped/);
  });
}

test('transport throwing after invocation is not evidence of non-delivery', async t => {
  const h = setup(t); h.mount(); await flush();
  h.remote.ignore = req => { h.calls.push(req); throw Error('disconnected'); };
  h.model.actions.ignore(h.s.frame.items[0], noop); await flush();
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop);
  assert.deepEqual(h.calls.map(req => req.action), ['ignore', 'receipt']);
  assert.equal([...h.s.ops.values()][0].note, undefined);
});

test('a new service with matching IDs never inherits the old locks or selections; late results affect the old operation only', async t => {
  const held = Promise.withResolvers();
  const h = setup(t, { state: frame([item('one')]) });
  h.remote.answer = req => { h.calls.push(req); return held.promise; };
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  const original = h.s.frame.items[0];
  h.model.actions.noteDraft(original, { selected: [1], custom: false, draft: 'unselected draft' });
  h.model.actions.answer(original, [1], undefined, noop);
  h.state = { ...frame([item('one')]), generation: 'replacement' }; h.follow.push(h.state); await flush();
  const replacement = h.s.frame.items[0];
  assert.equal(h.model.actions.draftOf(replacement), undefined);
  assert.match(flatten(h.render()).join(' '), /Couldn’t confirm whether the answer was delivered/);
  const next = setup(t, { storage: new Map(h.storage), state: h.state }); next.mount(); await flush();
  const nodes = flatten(next.render());
  assert.ok(nodes.some(n => n?.type === 'textarea' && n.props.readOnly && n.props.value === 'unselected draft'));
  assert.match(nodes.join(' '), /Selected options: 2.*Custom answer \(not selected\)/);
  assert.equal(next.calls.length, 0);
  h.model.actions.noteDraft(replacement, { draft: 'new draft', custom: true });
  held.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', outcome: 'returned' }) }); await flush();
  assert.equal(h.model.actions.draftOf(original), undefined);
  assert.equal(h.model.actions.draftOf(replacement).draft, 'new draft');
  assert.ok(flatten(h.render()).some(n => n?.type === h.ui.AskItem));
  h.model.actions.ignore(replacement, noop); assert.equal(h.calls[1].action, 'ignore');
});

test('unknown delivery survives service reattachment and a same-tab refresh without a question card or a replay', async t => {
  const h = setup(t, { respond: req => receiptValue(req, { status: 'accepted', outcome: 'unknown' }) });
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  const question = h.s.frame.items[0];
  h.model.actions.noteDraft(question, { selected: [1], draft: 'kept', custom: false });
  h.model.actions.ignore(question, noop); await flush();
  h.model.dispose(false);
  const next = setup(t, { storage: h.storage, state: frame([], 2) }); next.mount(); await flush();
  assert.deepEqual(next.calls.map(req => req.action), ['receipt']);
  assert.match(flatten(next.render()).join(' '), /Skip.*We can’t confirm whether the agent received/);
  assert.ok(flatten(next.render()).some(n => n?.type === 'textarea' && n.props.readOnly && n.props.value === 'kept'));
  next.model.actions.dismiss(next.s, [...next.s.ops.values()][0]);
  const again = setup(t, { storage: h.storage, state: frame([], 3) }); again.mount(); await flush();
  assert.doesNotMatch(flatten(again.render()).join(' '), /We can’t confirm/);
  const other = setup(t, { storage: h.storage, state: { ...frame([], 4), principal: 'viewer' } }); other.mount(); await flush();
  assert.equal(other.calls.length, 0); assert.doesNotMatch([...h.storage.values()].join(''), /kept/);
});

test('partial extension with a missing target keeps only that result unknown and accepts its later confirmation', async t => {
  let tick, done = false;
  const h = setup(t, { ticker(fn) { tick = fn; }, respond: req => receiptValue(req, { status: 'accepted', results: [
    { batchId: done ? 'two' : 'one', status: 'extended', expiresAt: 42000, revision: 2 }] }) });
  h.mount(); await flush(); h.model.actions.extend(h.s); await flush();
  assert.match(flatten(h.render()).join(' '), /Couldn’t confirm the extension/);
  h.model.actions.extend(h.s); assert.equal(h.calls.length, 1);
  done = true; tick(); await flush();
  assert.ok(h.s.frame.items.every(i => i.expiresAt === 42000));
  assert.doesNotMatch(flatten(h.render()).join(' '), /Couldn’t confirm the extension/);
});

test('waiting stage shows the checking line', async t => {
  const held = Promise.withResolvers();
  const h = setup(t);
  h.remote.answer = req => { h.calls.push(req); return held.promise; };
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls[0].operationId);
  const cardNodes = () => flatten(h.ui.AskItem(flatten(h.render()).find(n => n?.type === h.ui.AskItem).props));
  op.at -= 1000;
  let nodes = cardNodes();
  assert.match(nodes.join(' '), /Checking the result\./);
  const submit = nodes.find(n => n?.props?.className === 'ats-ask-submit');
  const row = nodes.find(n => n?.props?.id?.includes('-result-'));
  assert.ok(row);
  assert.ok(submit.props['aria-describedby'].split(' ').includes(row.props.id));
  assert.ok(!flatten(row).some(n => n?.type === 'button'));
  row.props.onKeyDown({ key: 'Escape' });
  h.model.actions.dismiss(h.s, op);
  assert.ok(!op.dismissed);
  op.at -= 5000;
  nodes = cardNodes();
  assert.match(nodes.join(' '), /Couldn’t confirm whether the answer was delivered\. Checking the result\./);
  held.resolve({ ok: false, error: { code: 'gateway/internal' } }); await flush();
});

test('checking a detached action cannot hide its later result, including after a same-tab refresh', async t => {
  const write = Promise.withResolvers();
  const h = setup(t, { state: frame([item('one')]) });
  h.remote.ignore = req => { h.calls.push(req); return write.promise; };
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.ignore(h.s.frame.items[0], noop);
  const [op] = h.s.ops.values(); op.at -= 1000;
  h.state = frame([], 2); h.follow.push(h.state); await flush();
  const result = view => flatten(view.render()).find(n => n?.props?.id?.includes('-result-'));
  const checking = result(h);
  assert.ok(flatten(checking).includes('Checking the result.'));
  assert.ok(!flatten(checking).some(n => n?.type === 'button'));
  checking.props.onKeyDown({ key: 'Escape' });
  const storage = new Map(h.storage);
  const [key] = storage.keys(), saved = JSON.parse(storage.get(key));
  saved.operations[0].dismissed = true; // Older builds allowed dismissing the progress line.
  saved.operations[0].at -= 5000; storage.set(key, JSON.stringify(saved));
  const next = setup(t, { state: h.state, storage }); next.mount(); await flush();
  assert.deepEqual(next.calls.map(req => req.action), ['receipt']);
  assert.match(flatten(result(next)).join(' '), /Couldn’t confirm whether the question was skipped/);
  assert.ok(flatten(result(next)).includes('Dismiss'));
  op.at -= 5000;
  const dismiss = flatten(result(h)).find(n => n?.type === 'button');
  dismiss.props.onClick(); assert.equal(result(h), undefined);
  write.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', outcome: 'returned' }) });
  await flush();
  dismiss.props.onClick(); // A stale click cannot acknowledge a different result.
  const title = flatten(h.render()).find(n => n?.props?.className === 'ats-ask-title');
  assert.equal(title.props['aria-expanded'], false); title.props.onClick();
  assert.ok(flatten(result(h)).includes('Question marked as skipped.'));
  assert.deepEqual(h.calls.map(req => req.action), ['ignore']);
});

test('a draft is written on change and survives a reload without collapse, new frame or receipt', async t => {
  const h = setup(t);
  h.mount(); await flush();
  const [first, second] = h.s.frame.items;
  h.model.actions.noteDraft(first, { selected: [1], custom: true, draft: 'first line\nsecond line' });
  h.model.actions.noteDraft(second, { selected: [], custom: true, draft: 'another line' });
  assert.match([...h.storage.values()].join(''), /first line/);
  const next = setup(t, { storage: h.storage, state: h.state }); next.mount(); await flush();
  const [a, b] = next.s.frame.items;
  const firstDraft = next.model.actions.draftOf(a);
  assert.equal(firstDraft.draft, 'first line\nsecond line'); assert.equal(firstDraft.custom, true);
  assert.deepEqual([...firstDraft.selected], [1]);
  const secondDraft = next.model.actions.draftOf(b);
  assert.equal(secondDraft.draft, 'another line'); assert.equal(secondDraft.custom, true);
  assert.deepEqual([...secondDraft.selected], []);
  assert.equal(next.calls.filter(r => ['answer','ignore','extend','autoExtend'].includes(r.action)).length, 0);
});

test('pagehide writes pending drafts', async t => {
  let pagehide;
  const document = {
    addEventListener(type, fn, options) { assert.ok(options.passive && options.capture); if (type === 'pagehide') pagehide = fn; },
    removeEventListener() {},
  };
  const h = setup(t, { document }); h.mount(); await flush();
  h.model.actions.noteDraft(h.s.frame.items[0], { custom: true, draft: 'typed text' });
  h.storage.clear();
  pagehide();
  assert.match(h.storage.get('dsh-async-tools:ask:v4:a'), /typed text/);
});

test('pagehide keeps the pending draft when the first frame has not arrived', async t => {
  let pagehide;
  const document = {
    addEventListener(type, fn, options) { assert.ok(options.passive && options.capture); if (type === 'pagehide') pagehide = fn; },
    removeEventListener() {},
  };
  const storage = new Map();
  storage.set('dsh-async-tools:ask:v4:a', JSON.stringify({
    operations: [], seen: [], automatic: [], principal: 'aaaa0000bbbb1111', open: true, collapsed: false, lateOpen: [],
    drafts: [{ askKey: ['one', 'q'], selected: [1], custom: true, draft: 'pending before first frame' }],
  }));
  const h = setup(t, { document, storage, state: {
    sessionId: 'a', generation: 'instance', revision: 1, serverNow: 1000, configRevision: 3, items: null,
  } });
  h.mount(); await flush();
  assert.equal(h.s.frame, undefined, 'no first frame was accepted');
  assert.equal(h.s.pendingDrafts.size, 1);
  h.storage.clear();
  pagehide();
  const record = JSON.parse(h.storage.get('dsh-async-tools:ask:v4:a'));
  assert.equal(record.drafts.length, 1, 'the draft waiting to be adopted is written, not erased');
  assert.deepEqual(record.drafts[0].askKey, ['one', 'q']);
  assert.equal(record.drafts[0].draft, 'pending before first frame');
  assert.deepEqual(record.drafts[0].selected, [1]);
});

test('draft, selection and collapse survive a same-tab reload', async t => {
  const h = setup(t); h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  const [a, b] = h.s.frame.items;
  h.model.actions.noteDraft(a, { selected: [1], custom: true, draft: 'line one\nline two' });
  h.model.actions.noteDraft(b, { selected: [0], custom: false, draft: '' });
  h.model.actions.toggle(h.s); await flush();
  assert.equal(h.s.open, false);
  const next = setup(t, { storage: h.storage, state: h.state }); next.mount(); await flush();
  assert.equal(next.s.open, false);
  next.model.actions.toggle(next.s); await flush();
  const cards = flatten(next.render()).filter(n => n?.type === next.ui.AskItem);
  assert.equal(cards.length, 2);
  const first = flatten(next.ui.AskItem(cards[0].props));
  assert.equal(first.find(n => n?.type === 'textarea').props.value, 'line one\nline two');
  assert.equal(first.filter(n => n?.props?.className === 'ats-ask-opt')[1].props['data-selected'], 'true');
  const second = flatten(next.ui.AskItem(cards[1].props));
  assert.equal(second.filter(n => n?.props?.className === 'ats-ask-opt')[0].props['data-selected'], 'true');
  assert.equal(next.calls.filter(r => ['answer','ignore','extend','autoExtend'].includes(r.action)).length, 0);
});

test('drafts follow per-question identity', async t => {
  const h = setup(t, { state: frame([item('same'), item('same', 'q2')]) }); h.mount(); await flush();
  const [first, second] = h.s.frame.items;
  assert.equal(first.question, second.question);
  h.model.actions.noteDraft(first, { custom: true, draft: 'first answer' });
  h.model.actions.noteDraft(second, { custom: true, draft: 'second answer' });
  const next = setup(t, { storage: h.storage, state: frame([item('same'), item('same', 'q2')]) }); next.mount(); await flush();
  assert.equal(next.model.actions.draftOf(next.s.frame.items[0]).draft, 'first answer');
  assert.equal(next.model.actions.draftOf(next.s.frame.items[1]).draft, 'second answer');
});

test('an answer or skip whose batch returned clears that question’s draft; rejected or unconfirmed keeps it', async t => {
  const h = setup(t, { respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush();
  const target = h.s.frame.items[0];
  h.model.actions.noteDraft(target, { custom: true, draft: 'kept until returned' });
  h.model.actions.answer(target, [0], undefined, noop); await flush();
  assert.equal(h.model.actions.draftOf(target), undefined);
  const r = setup(t, { respond: req => receiptValue(req, { status: 'accepted', outcome: 'pending' }) });
  r.mount(); await flush();
  const pending = r.s.frame.items[0];
  r.model.actions.noteDraft(pending, { custom: true, draft: 'kept' });
  r.model.actions.answer(pending, [0], undefined, noop); await flush();
  assert.equal(r.model.actions.draftOf(pending).draft, 'kept');
});

test('a missing question is not proof of successful delivery', async t => {
  const h = setup(t); h.mount(); await flush();
  h.model.actions.noteDraft(h.s.frame.items[0], { custom: true, draft: 'one draft' });
  h.model.actions.noteDraft(h.s.frame.items[1], { custom: true, draft: 'two draft' });
  const missing = h.s.frame.items[1]; h.follow.push(frame([item('one')], 2)); await flush();
  assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).draft, 'one draft');
  assert.equal(h.model.actions.draftOf(missing).draft, 'two draft');
  const next = setup(t, { storage: h.storage, state: frame([], 3) }); next.mount(); await flush();
  next.model.actions.toggle(next.s); await flush();
  let deleting;
  next.react.useState = initial => [deleting ?? initial, value => { deleting = value; }];
  const button = label => flatten(next.render()).find(n => n?.type === 'button' && flatten(n).includes(label));
  assert.match(flatten(next.render()).join(' '), /Unsubmitted answer draft/);
  assert.ok(flatten(next.render()).some(n => n?.type === 'textarea' && n.props.readOnly && n.props.value === 'two draft'));
  button('Delete draft').props.onClick(); button('Cancel').props.onClick();
  assert.equal(next.s.drafts.size, 2);
  button('Delete draft').props.onClick(); button('Confirm deletion').props.onClick();
  assert.equal(next.s.drafts.size, 1); assert.equal(next.model.actions.draftOf(missing).draft, 'two draft');
  assert.deepEqual(next.calls, []);
});

test('drafts are removed on revoke and dispose', async t => {
  const h = setup(t); h.mount(); await flush();
  h.model.actions.noteDraft(h.s.frame.items[0], { custom: true, draft: 'private note' });
  assert.match([...h.storage.values()].join(''), /private note/);
  h.revoke('session/state');
  assert.equal(h.storage.size, 0);
  assert.doesNotMatch([...h.storage.values()].join(''), /private note|Which/);
  const d = setup(t); d.mount(); await flush();
  d.model.actions.noteDraft(d.s.frame.items[0], { custom: true, draft: 'dispose note' });
  assert.match([...d.storage.values()].join(''), /dispose note/);
  d.model.dispose();
  assert.doesNotMatch([...d.storage.values()].join(''), /dispose note/);
});

test('restored drafts are adopted only when the first frame carries the same principal', async t => {
  const base = { ...frame([item('one'), item('two')], 1), principal: 'aaaa0000bbbb1111' };
  const h = setup(t, { state: base }); h.mount(); await flush();
  h.model.actions.noteDraft(h.s.frame.items[0], { selected: [1], custom: true, draft: 'owner draft' });
  assert.equal(h.s.principal, 'aaaa0000bbbb1111');
  const mismatch = setup(t, { storage: new Map(h.storage), state: { ...base, principal: 'ffff0000eeee1111' } });
  mismatch.mount(); await flush();
  assert.equal(mismatch.model.actions.draftOf(mismatch.s.frame.items[0]), undefined);
  const match = setup(t, { storage: new Map(h.storage), state: base });
  match.mount(); await flush();
  assert.equal(match.model.actions.draftOf(match.s.frame.items[0]).draft, 'owner draft');
});

test('a full sessionStorage drops drafts from the record but still allows submit', async t => {
  const storage = new Map(), writes = [];
  const quota = {
    getItem: key => storage.get(key),
    removeItem: key => storage.delete(key),
    setItem(key, value) { writes.push(value); if (value.includes('"drafts"')) throw Error('full'); storage.set(key, value); },
  };
  const h = setup(t, { storage, sessionStorage: quota }); h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  const target = h.s.frame.items[0];
  writes.length = 0;
  h.model.actions.noteDraft(target, { selected: [1], custom: true, draft: 'quota draft' });
  assert.equal(h.model.actions.draftOf(target).draft, 'quota draft');
  const record = JSON.parse(storage.get('dsh-async-tools:ask:v4:a'));
  assert.equal(Object.hasOwn(record, 'drafts'), false);
  assert.ok(Array.isArray(record.operations) && Array.isArray(record.seen));
  assert.equal(typeof record.open, 'boolean'); assert.equal(typeof record.collapsed, 'boolean');
  assert.doesNotMatch(flatten(h.render()).join(' '), /wasn’t sent/);
  h.model.actions.answer(target, [1], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'answer').operationId);
  assert.equal(h.calls.filter(r => r.action === 'answer').length, 1);
  assert.notEqual(op.note, 'ask.notSent.answer');
  const draftAttempts = () => writes.filter(value => value.includes('"drafts"')).length;
  const attempts = draftAttempts();
  h.model.actions.noteDraft(target, { draft: 'second change' });
  assert.ok(draftAttempts() > attempts);
  assert.match(flatten(h.render()).join(' '), /Your draft or pending actions may be lost/);
});

test('a draft write failure never produces a not-sent line', async t => {
  const h = setup(t, { noSpace: true }); h.mount(); await flush();
  h.model.actions.noteDraft(h.s.frame.items[0], { custom: true, draft: 'unwritable' });
  assert.doesNotMatch(flatten(h.render()).join(' '), /wasn’t sent/);
});

test('connection loss shows the offline status in the title and body and locks submit, skip and extend without touching the follow baseline', async t => {
  const document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  const connection = connectionStub('connected');
  const h = setup(t, { connection, document }); h.mount(); await flush();
  const target = h.s.frame.items[0];
  const notice = h.notices.get('a'); h.input.draft = 'queued'; await flush();
  connection.set('disconnected'); await flush();
  assert.equal(h.s.offline, true); assert.equal(h.s.stale, false); assert.equal(h.s.sample, undefined);
  assert.equal(h.notices.get('a'), notice, 'the session reminder keeps its confirmed deadline');
  let nodes = flatten(h.render());
  assert.match(nodes.join(' '), /Connection to DSH is lost\./);
  assert.match(nodes.join(' '), /Last confirmed deadline:/);
  assert.doesNotMatch(nodes.join(' '), /questions waiting|seconds remaining|Can still answer/);
  const collapsedExtend = nodes.find(n => n?.props?.className === 'ats-ask-extend');
  const described = collapsedExtend.props['aria-describedby'];
  assert.ok(described, 'the collapsed extend button still has a description');
  assert.ok(nodes.some(n => n?.props?.id === described), 'its aria-describedby points to a node that exists while collapsed');
  h.model.actions.toggle(h.s); await flush();
  nodes = flatten(h.render());
  assert.match(nodes.join(' '), /Connection to DSH is lost\./);
  const card = nodes.find(n => n?.type === h.ui.AskItem);
  assert.equal(card.props.stateUnverified, false);
  const cardNodes = flatten(h.ui.AskItem(card.props));
  assert.match(cardNodes.join(' '), /Last confirmed deadline:/);
  const submit = cardNodes.find(n => n?.props?.className === 'ats-ask-submit');
  const skip = cardNodes.find(n => n?.props?.className === 'ats-ask-skip');
  const extend = nodes.find(n => n?.props?.className === 'ats-ask-extend');
  for (const button of [submit, skip, extend]) {
    assert.ok(button.props['aria-disabled'] === true || button.props['aria-disabled'] === 'true');
    assert.equal(button.props['data-locked'], 'offline');
    assert.match(button.props['aria-describedby'] ?? '', new RegExp('test-id-offline'));
  }
  assert.notEqual(skip.props.disabled, true);
  assert.notEqual(extend.props.disabled, true);
  h.model.actions.answer(target, [0], undefined, noop);
  h.model.actions.ignore(target, noop);
  await flush();
  assert.equal(h.calls.filter(r => r.action === 'answer' || r.action === 'ignore').length, 0);
  assert.equal(h.s.ops.size, 0);
  h.model.actions.autoExtend(h.s, target);
  assert.equal(h.calls.filter(r => r.action === 'autoExtend').length, 0);
  assert.equal(h.s.automatic.has(target.batchId), false);
  assert.equal(nodes.filter(n => n?.props?.className === 'ats-ask-extend').length, 1, 'no stop button while offline');
});

test('reconnect invalidates hung checks, refreshes and rechecks in-flight operations', async t => {
  let tick;
  const connection = connectionStub('connected');
  const h = setup(t, { connection, ticker(fn) { tick = fn; } });
  const held = Promise.withResolvers();
  let checks = 0;
  h.remote.answer = async req => { h.calls.push(req); return { ok: false, error: { code: 'gateway/internal' } }; };
  h.remote.receipt = req => {
    h.calls.push(req); checks++;
    return checks === 1 ? held.promise : Promise.resolve({ ok: true, value: receiptValue(req, { status: 'absent' }) });
  };
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'answer').operationId);
  assert.equal(op.checking, true);
  connection.set('disconnected'); await flush();
  assert.equal(h.s.offline, true);
  const epoch = h.s.checkEpoch, read = Promise.withResolvers();
  h.slowState = read.promise;
  connection.set('connected'); await flush();
  assert.equal(h.s.checkEpoch, epoch + 1);
  assert.equal(h.s.reconnected, true);
  assert.equal(op.checking, false);
  assert.equal(checks, 1, 'recheck waits for a fresh authorized frame');
  held.resolve({ ok: true, value: receiptValue({ ...op, operation: op.action }, { status: 'absent' }) });
  await flush();
  assert.equal(op.complete, undefined);
  read.resolve({ ok: true, value: h.state }); await flush();
  assert.equal(h.s.offline, false); assert.equal(h.s.reconnected, false);
  assert.equal(checks, 2, 'only the authorized principal can query again');
  tick(); await flush();
  assert.ok(!op.complete); assert.equal(op.note, undefined);
  h.model.actions.ignore(h.s.frame.items[0], noop); assert.equal(h.calls.filter(r => r.action !== 'receipt').length, 1);
});

test('the restored note outlives the first accepted frame for the minimum time while the controls stay usable', async t => {
  const connection = connectionStub('connected');
  const timers = timerStub();
  const h = setup(t, { connection, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  const min = 6000;
  connection.set('disconnected'); await flush();
  assert.doesNotMatch(flatten(h.render()).join(' '), /Connection restored\./);
  const first = Promise.withResolvers();
  h.slowState = first.promise;
  connection.set('connected'); await flush();
  assert.equal(h.s.reconnected, true);
  assert.match(flatten(h.render()).join(' '), /Connection restored\.\s+Checking questions and pending actions\./);
  assert.equal(timers.pending(min).length, 1, 'the minimum display time is armed at recovery');
  first.resolve({ ok: true, value: h.state }); await flush();
  assert.equal(h.s.reconnected, false, 'the accepted first frame ends the unverified state');
  assert.equal(h.s.stale, false);
  assert.doesNotMatch(flatten(h.render()).join(' '), /Checking questions and pending actions/);
  assert.equal(restoredNote(h), true, 'the note outlives the first frame');
  const extend = flatten(h.render()).find(n => n?.props?.className === 'ats-ask-extend');
  assert.notStrictEqual(extend.props.disabled, true, 'the verified extend button is not locked by the note');
  assert.equal(extend.props['aria-disabled'], false);
  assert.equal(extend.props['data-locked'], undefined);
  assert.equal(extend.props['aria-describedby'], 'test-id-reconnected', 'the note stays the extend description while shown');
  const card = flatten(h.render()).find(n => n?.type === h.ui.AskItem);
  const skip = flatten(h.ui.AskItem(card.props)).find(n => n?.props?.className === 'ats-ask-skip');
  assert.equal(skip.props.disabled, false, 'the per-question skip is usable while the note shows');
  assert.equal(skip.props['data-locked'], undefined);
  // 后续帧（含换代帧）不再撤说明，也不重新起算。
  h.follow.push(frame([item('one'), item('two')], 2)); await flush();
  h.follow.push({ ...frame([item('one')], 3), generation: 'next-service' }); await flush();
  assert.equal(h.s.reconnected, false);
  assert.equal(restoredNote(h), true, 'later frames keep the note');
  assert.equal(timers.pending(min).length, 1, 'later frames do not re-arm the timer');
  timers.fire(min); await flush();
  assert.equal(restoredNote(h), false, 'the note clears once the minimum time expires');
  assert.equal(h.s.reconnectedUntil, 0);
  assert.equal(timers.pending(min).length, 0);
  assert.equal(h.ui.ASK_RECONNECTED_MIN_MS, min, 'the design constant (附录 A)');
});

test('the restored note clears at once on the next disconnect and after the first answer, skip or extend', async t => {
  const connection = connectionStub('connected');
  const timers = timerStub();
  const h = setup(t, { connection, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  const min = h.ui.ASK_RECONNECTED_MIN_MS;
  const restore = async () => {
    connection.set('disconnected'); await flush();
    connection.set('connected'); await flush();
    assert.equal(restoredNote(h), true, 'each recovery shows the note');
    assert.equal(timers.pending(min).length, 1);
  };
  await restore();
  connection.set('disconnected'); await flush();
  assert.equal(restoredNote(h), false, 'the next disconnect withdraws the note at once');
  assert.equal(h.s.reconnectedUntil, 0);
  assert.equal(timers.pending(min).length, 0, 'the pending timer is dropped');
  await restore();
  h.model.actions.extend(h.s); await flush();
  assert.equal(restoredNote(h), false, 'a manual extend clears the note');
  await restore();
  h.model.actions.ignore(h.s.frame.items[0], noop); await flush();
  assert.equal(restoredNote(h), false, 'a skip clears the note');
  await restore();
  h.model.actions.answer(h.s.frame.items[1], [0], undefined, noop); await flush();
  assert.equal(restoredNote(h), false, 'an answer clears the note');
  assert.equal(h.calls.filter(r => ['extend', 'ignore', 'answer'].includes(r.action)).length, 3, 'each action was issued');
});

test('without a connection service, repeated read failures do not prove a disconnect; a successful read or a new frame clears it', async t => {
  let tick;
  const quiet = setup(t, { ticker(fn) { tick = fn; } }); quiet.mount(); await flush();
  quiet.s.sample.end -= 16000; tick(); await flush();
  assert.equal(quiet.s.offline, false, 'a successful quiet read is not a connection failure');
  let fails = 0;
  const down = setup(t, { ticker(fn) { tick = fn; } });
  down.remote.state = async () => { fails++; return { ok: false, error: { code: 'gateway/internal' } }; };
  down.remote.follow = (_, signal) => ({ async *[Symbol.asyncIterator]() {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  } });
  down.mount(); await flush();
  assert.equal(down.s.offline, false);
  tick(); await flush();
  assert.equal(down.s.offline, false, 'one failure is not offline');
  tick(); await flush();
  assert.equal(down.s.offline, false); assert.equal(down.s.failed, true);
  assert.ok(fails >= 3);
  down.remote.state = async () => ({ ok: true, value: down.state });
  tick(); await flush();
  assert.equal(down.s.offline, false);
});


test('a real disconnect keeps submit and skip focusable: data-locked, not native disabled', async t => {
  const active = { name: 'submit' };
  const document = { activeElement: active, addEventListener() {}, removeEventListener() {} };
  const connection = connectionStub('connected');
  const h = setup(t, { connection, document }); h.mount(); await flush();
  h.model.actions.toggle(h.s); await flush();
  h.model.actions.noteDraft(h.s.frame.items[0], { selected: [0], custom: false, draft: '' });
  connection.set('disconnected'); await flush();
  h.follow.fail(); await flush();
  assert.equal(h.s.offline, true);
  assert.equal(h.s.stale, true, 'the follow stream failure also marks the snapshot stale');
  const card = flatten(h.render()).find(n => n?.type === h.ui.AskItem);
  const nodes = flatten(h.ui.AskItem(card.props));
  const submit = nodes.find(n => n?.props?.className === 'ats-ask-submit');
  const skip = nodes.find(n => n?.props?.className === 'ats-ask-skip');
  const extend = flatten(h.render()).find(n => n?.props?.className === 'ats-ask-extend');
  assert.ok(extend, 'the extend button stays in the panel while questions wait');
  for (const button of [submit, skip]) {
    assert.notStrictEqual(button.props.disabled, true, 'offline locks with aria-disabled; native disabled would drop focus');
    assert.equal(button.props['aria-disabled'], 'true');
    assert.equal(button.props['data-locked'], 'offline');
  }
  assert.notStrictEqual(extend.props.disabled, true, 'the offline extend lock is a soft lock too');
  assert.equal(extend.props['aria-disabled'], true);
  assert.equal(extend.props['data-locked'], 'offline');
  // 替身没有平台焦点规则；按浏览器行为模拟：原生 disabled 的控件会让焦点落到页面主体。
  if (extend.props.disabled === true) document.activeElement = null;
  assert.equal(document.activeElement, active);
  // 恢复后首帧到达前仍是未核实状态，加时保持软锁并把原因指向恢复说明。
  const read = Promise.withResolvers();
  h.slowState = read.promise;
  connection.set('connected'); await flush();
  assert.equal(h.s.offline, false);
  assert.equal(h.s.reconnected, true);
  assert.equal(h.s.stale, true, 'the restored snapshot is still unverified before the first frame');
  const restoredExtend = flatten(h.render()).find(n => n?.props?.className === 'ats-ask-extend');
  assert.notStrictEqual(restoredExtend.props.disabled, true, 'the restore window keeps focus on the extend button');
  assert.equal(restoredExtend.props['aria-disabled'], true);
  assert.equal(restoredExtend.props['data-locked'], 'waiting');
  assert.equal(restoredExtend.props['aria-describedby'], 'test-id-reconnected');
  assert.ok(flatten(h.render()).some(n => n?.props?.id === 'test-id-reconnected'));
  read.resolve({ ok: true, value: h.state }); await flush();
  assert.equal(h.s.stale, false); assert.equal(h.s.reconnected, false);
  const readyExtend = flatten(h.render()).find(n => n?.props?.className === 'ats-ask-extend');
  assert.notStrictEqual(readyExtend.props.disabled, true);
  assert.equal(readyExtend.props['aria-disabled'], false);
  assert.equal(readyExtend.props['data-locked'], undefined);
});

test('a session mounted while disconnected starts offline', async t => {
  const connection = connectionStub('disconnected');
  const h = setup(t, { connection }); h.mount();
  assert.equal(h.s.offline, true);
  assert.equal(h.s.frame, undefined);
  await flush();
  assert.equal(h.s.offline, true);
  const read = Promise.withResolvers();
  h.slowState = read.promise;
  connection.set('connected'); await flush();
  assert.equal(h.s.offline, false); assert.equal(h.s.reconnected, true);
  read.resolve({ ok: true, value: h.state }); await flush();
});

test('auto-extend help covers starting an answer once and skipping manual extensions or pauses', async t => {
  const h = setup(t);
  assert.match(h.ui.DICTIONARIES.zh['hint.askAutoExtendMs'], /首次进入作答区.*点选选项.*已手动加时或已暂停/);
  assert.match(h.ui.DICTIONARIES.en['hint.askAutoExtendMs'], /first start answering.*already extended manually or paused/);
});

test('the question list scrolls independently of the title and below-list hint', async t => {
  const h = setup(t); h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  const nodes = flatten(h.render());
  const body = nodes.find(n => n?.props?.id === 'test-id');
  assert.ok(body.props.ref);
  assert.equal(flatten(body).filter(n => n?.type === h.ui.AskItem).length, 2);
  assert.ok(!flatten(body).some(n => n?.props?.className === 'ats-ask-title'));
  const panelLike = { scrollTop: 0, clientHeight: 100, querySelectorAll: () => [
    { offsetTop: 0, offsetHeight: 60 }, { offsetTop: 120, offsetHeight: 60 }] };
  assert.equal(h.ui.askMoreBelow(panelLike), 1);
  panelLike.scrollTop = 200;
  assert.equal(h.ui.askMoreBelow(panelLike), null, 'scrolling the measured container changes the count');
  assert.equal(h.ui.askMoreBelow({ ...panelLike, scrollTop: 0,
    querySelectorAll: () => [{ offsetTop: undefined, offsetHeight: 60 }] }), null);

});

test('more-below hint counts only cards whose top is still below the visible bottom', async t => {
  const h = setup(t);
  const panel = (cards, scrollTop = 0) => ({ scrollTop, clientHeight: 100, querySelectorAll: () => cards });
  // 单题：顶部已在可视范围内，只是下半段被裁掉——这题已经出现，不算下方还有题。
  assert.equal(h.ui.askMoreBelow(panel([{ offsetTop: 20, offsetHeight: 200 }])), null,
    'a single card whose top is visible is not counted even when its lower half is cut off');
  // 多题：首题已露出、第二题顶部仍在可视底边之下——只计完全在下的那张。
  assert.equal(h.ui.askMoreBelow(panel([{ offsetTop: 20, offsetHeight: 200 }, { offsetTop: 130, offsetHeight: 60 }])), 1,
    'only cards whose top is below the visible bottom are counted');
  assert.equal(h.ui.askMoreBelow(panel([{ offsetTop: 100 }])), 1);
  assert.equal(h.ui.askMoreBelow(panel([{ offsetTop: 100 }], 1)), null);
});

test('success receipt rows offer Close, pause their timer on focus and move focus before dismissal', async t => {
  const focused = [];
  const title = { focus() { focused.push('title'); } };
  const submit = { focus() { focused.push('submit'); } };
  const document = { activeElement: null, addEventListener() {}, removeEventListener() {},
    querySelector: () => title };
  const h = setup(t, { document, respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls[0].operationId);
  const row = () => flatten(h.render()).find(n => n?.props?.role === 'status' && n.props.id?.includes('-result-'));
  let current = row();
  const close = flatten(current).find(n => n?.props?.className === 'ats-ask-dismiss');
  assert.ok(flatten(close).includes('Close'));
  current.props.onFocus();
  assert.equal(op.focused, true);
  op.until = Date.now() - 1;
  assert.ok(row(), 'a focused success row does not auto-disappear');
  current.props.onBlur({ currentTarget: { contains: () => false }, relatedTarget: null });
  assert.ok(op.until > Date.now());
  const rowEl = { closest: selector => selector === '.ats-ask-note' ? rowElement : null };
  const panel = { getClientRects: () => [{}], querySelectorAll: () => [submit] };
  const rowElement = { closest: () => panel, contains: target => target === rowEl, ownerDocument: { activeElement: rowEl } };
  current.props.onKeyDown({ key: 'Escape', currentTarget: rowEl, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(focused, ['submit']);
  assert.equal(op.dismissed, true);
});

test('dismissing a receipt row falls back to its own panel title, not another panel', async t => {
  const focused = [];
  const other = { focus() { focused.push('other'); } };
  const title = { focus() { focused.push('own'); } };
  const panel = { getClientRects: () => [{}], querySelector: selector => selector === '.ats-ask-title' ? title : null };
  const card = { querySelectorAll: () => [] };
  const rowElement = { contains: () => true, closest: selector => selector === '.ats-ask-q' ? card : (selector === '.ats-ask-panel' ? panel : null) };
  const document = { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => other };
  const h = setup(t, { document, respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const row = flatten(h.render()).find(n => n?.props?.role === 'status' && n.props.id?.includes('-result-'));
  const rowEl = { closest: selector => selector === '.ats-ask-note' ? rowElement : null };
  row.props.onKeyDown({ key: 'Escape', currentTarget: rowEl, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(focused, ['own'], 'the title lookup stays inside the row\'s own panel');
});

test('a frame that collapses the panel releases a focused receipt row and resumes its timer', async t => {
  const h = setup(t, { respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'answer').operationId);
  const row = flatten(h.render()).find(n => n?.props?.role === 'status' && n.props.id?.includes('-result-'));
  assert.ok(row);
  row.props.onFocus();
  assert.equal(op.focused, true);
  op.until = Date.now() - 1;
  assert.ok(flatten(h.render()).some(n => n?.props?.id?.includes('-result-')), 'a focused row stays past its timer');
  h.follow.push(frame([{ ...item('one'), phase: 'expired' }, { ...item('two'), phase: 'expired' }], 2));
  await flush();
  assert.equal(h.s.open, false);
  assert.equal(op.focused, false, 'the unmounted row must not keep the pause flag');
  assert.ok(op.until > Date.now(), 'the auto-dismiss countdown resumes from the collapse');
});

test('a view unmount releases a focused receipt row so it can auto-dismiss after remount', async t => {
  const h = setup(t, { respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  const off = h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'answer').operationId);
  const row = flatten(h.render()).find(n => n?.props?.role === 'status' && n.props.id?.includes('-result-'));
  row.props.onFocus();
  assert.equal(op.focused, true);
  off(); await flush();
  assert.equal(op.focused, false, 'an unmounted view must not keep the pause flag');
  assert.ok(op.until > Date.now(), 'the auto-dismiss countdown resumes from the unmount');
  h.mount(); await flush();
  assert.ok(flatten(h.render()).find(n => n?.props?.id?.includes('-result-')), 'the row is present while its timer runs');
  op.until = Date.now() - 1;
  assert.equal(flatten(h.render()).some(n => n?.props?.id?.includes('-result-')), false,
    'after the timer the row no longer stays because of a stale focus flag');
});

test('a frame that collapses the panel parks focus on its own title before the row unmounts', async t => {
  const focused = [];
  const title = { focus() { focused.push('title'); } };
  const panel = { querySelector: selector => selector === '.ats-ask-title' ? title : null };
  const rowElement = { closest: selector => selector === '.ats-ask-panel' ? panel : null };
  const active = { closest: selector => selector === '.ats-ask-note' ? rowElement : null };
  const document = { activeElement: active, addEventListener() {}, removeEventListener() {} };
  const h = setup(t, { document, respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'answer').operationId);
  const row = flatten(h.render()).find(n => n?.props?.role === 'status' && n.props.id?.includes('-result-'));
  row.props.onFocus();
  assert.equal(op.focused, true);
  op.until = Date.now() - 1;
  h.follow.push(frame([{ ...item('one'), phase: 'expired' }, { ...item('two'), phase: 'expired' }], 2));
  await flush();
  assert.equal(h.s.open, false);
  assert.equal(op.focused, false);
  assert.deepEqual(focused, ['title'], 'focus moves to this panel\'s title before its row is unmounted');
});

test('detached receipt rows label the timestamp in the panel language', async t => {
  const h = setup(t);
  h.remote.extend = async req => { h.calls.push(req); return { ok: false, error: { code: 'gateway/internal' } }; };
  h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
  h.model.actions.extend(h.s); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'extend').operationId);
  op.at -= 6000;
  h.model.actions.toggle(h.s); await flush();
  const notes = flatten(h.render()).filter(n => n?.props?.className === 'ats-ask-note' && n.props.id?.includes('-result-'));
  assert.ok(notes.some(note => flatten(note).filter(v => typeof v === 'string').join(' ').startsWith('Action time: ')));
});

test('read-only access, storage failure, and revoked read access never leak writes or rehydrate stale state', async t => {
  const h = setup(t, { denied: ['async-tools-ask/answer'] }); h.mount(); await flush();
  const i = h.s.frame.items[0]; h.model.actions.autoExtend(h.s, i); h.model.actions.answer(i, [1], undefined, noop);
  assert.equal(h.calls.length, 0);
  h.revoke('session/state'); h.follow.push(frame([item('other')], 10)); await flush();
  assert.equal(h.model.sessions.size, 0); assert.equal(h.storage.size, 0);
  const full = setup(t, { noSpace: true }); full.mount(); await flush();
  full.model.actions.toggle(full.s); await flush();
  full.model.actions.extend(full.s);
  assert.equal(full.calls.length, 0);
  assert.match(flatten(full.render()).join(' '), /wasn’t sent/);
});

test('Escape on the final receipt restores the same editor, never a replaced binding', async t => {
  for (const replace of [false, true]) {
    const h = setup(t, { state: frame([item('one')]), respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
    h.mount(); await flush(); h.model.actions.toggle(h.s); await flush();
    h.model.actions.ignore(h.s.frame.items[0], noop); await flush();
    const row = flatten(h.render()).find(n => n?.props?.id?.includes('-result-'));
    const panel = { getClientRects: () => [{}] };
    const target = { contains: () => true, closest: selector => selector === '.ats-ask-panel' ? panel : target };
    if (replace) h.binding = { ...h.binding };
    let stopped = false;
    row.props.onKeyDown({ key: 'Escape', currentTarget: target, stopPropagation() { stopped = true; } });
    assert.ok(stopped); assert.equal(!!h.focusedInput, !replace);
    assert.ok(!flatten(h.render()).some(n => n?.props?.className === 'ats-ask-panel'));
    assert.deepEqual(h.calls.map(req => req.action), ['ignore']);
  }
});