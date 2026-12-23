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
function item(batchId, questionId = 'q', extra = {}) {
  return { sessionId: 'a', batchId, questionId, question: 'Which?', options: [{ label: 'A' }, { label: 'A', description: 'second' }],
    phase: 'waiting', expiresAt: 25000, revision: 1, startSeq: 4, paused: false, manualExtended: false, pauseClicked: false, ...extra };
}
function pausedItem(batchId, questionId = 'q', extra = {}) {
  return item(batchId, questionId, { paused: true, remainingMs: 12000, ...extra });
}
function frame(items, revision = 1) {
  return { principal: 'owner', generation: 'instance', sessionId: 'a', revision, serverNow: 1000, configRevision: 3, items };
}
function key(item) { return JSON.stringify([item.batchId, item.questionId, item.generation]); }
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
    useEffect: noop, useRef: current => ({ current }), useState: state => [state, noop], useReducer: (_, state) => [state, noop],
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
      return h.discovery = stream(options.discovery ?? { generation: 'instance', serverNow: 1000,
        sessions: ['b','hidden'].map(sessionId => ({ sessionId, revision: 1, expiresAt: 14000 })) }, signal);
    },
    follow(payload, signal) { return h.follow = stream(h.state, signal); },
    state: async () => h.slowState ?? ({ ok: true, value: h.state }),
  };
  for (const method of ['extend','autoExtend','pause','resume','answer','ignore','receipt']) remote[method] = async req => {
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
  const scope = options.scope ?? { subscribe: () => noop, getSnapshot: () => options.settings ? { confirmed: true, settings: options.settings } : undefined };
  const model = h.model = ui.createAskModel(ctx, remote, {}, scope);
  t.after(() => model.dispose());
  h.mount = (busy = false) => {
    h.busy = busy;
    const off = model.mount('a', true, access('async-tools-ask/receipt'), { busy: () => h.busy, visible: () => !h.hidden });
    h.s = model.sessions.get('a');
    return off;
  };
  h.render = () => ui.AskPanel({ ask: model, inputActions: { focus() { h.focusedInput = true; } }, sessionId: 'a', useAccess: access, useInput: select => select(h.input),
    useSessionRetainInfo: () => ({ mainView: 1 }), useSession: select => select(h.session), useSessionStatus: () => notices.get('a') });
  h.cloneRender = () => h.render;
  return h;
}
function flatten(node) {
  if (Array.isArray(node)) return node.flatMap(flatten);
  return node?.children ? [node, ...flatten(node.children)] : [node];
}
function byClass(h, name) { return flatten(h.render()).filter(n => n?.props?.className === name); }
function oneClass(h, name) { return byClass(h, name)[0]; }
function currentCard(h) { return flatten(h.render()).find(n => n?.type === h.ui.AskItem); }
function cardNodes(h) { const card = currentCard(h); return card ? flatten(h.ui.AskItem(card.props)) : []; }
function openPanel(h) { if (!h.s.open) h.model.actions.toggle(h.s); return flush(); }
function textOf(node) { return flatten(node).filter(v => typeof v === 'string').join(' '); }
/** 让面板内 useState 在多次 render 之间保持（测试组合期、尝试位与提示状态）。 */
function stateful(h) {
  const states = new Map();
  let cursor = 0;
  const original = h.render;
  h.react.useState = init => {
    const index = cursor++;
    if (!states.has(index)) states.set(index, init);
    return [states.get(index), next => { states.set(index, typeof next === 'function' ? next(states.get(index)) : next); }];
  };
  h.render = () => { cursor = 0; return original(); };
}

test('a mounted session without a first frame renders no panel instead of crashing', async t => {
  const h = setup(t);
  h.mount();
  await flush();
  h.s.frame = undefined;
  assert.ok(h.s.mounted);
  assert.equal(h.s.frame, undefined);
  assert.doesNotThrow(() => h.render());
  assert.equal(flatten(h.render()).some(n => n?.props?.className === 'ats-ask-panel'), false);
});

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
  const collapse = flatten(h.render()).find(n => n?.props?.className?.includes('ats-ask-collapse'));
  assert.equal(collapse.props['aria-controls'], 'test-id');
  flatten(h.render()).find(n => n?.type === h.ui.AskItem).props.onEditing(true);
  h.follow.push(frame([{ ...item('idle'), phase: 'expired' }], 6)); await flush();
  assert.equal(h.s.open, true); assert.equal(h.s.lateOpen.has('idle'), true);
  assert.equal(h.notices.has('a'), false);
});

test('collapsed manual action reports each affected batch separately and dismisses only one row', async t => {
  const h = setup(t, { respond: req => req.action === 'extend' ? ({ ...req, status: 'rejected', results: [
    { batchId: 'one', question: 'First?', status: 'rejected' }, { batchId: 'two', question: 'Second?', status: 'uncertain' },
  ] }) : undefined });
  h.mount(); await flush();
  const action = oneClass(h, 'ats-ask-extend');
  action.props.onClick(); await flush();
  assert.equal(h.s.open, false);
  const rows = byClass(h, 'ats-ask-note').filter(n => n.props.id?.includes('-result-'));
  assert.equal(rows.length, 2);
  assert.match(textOf(rows[0]), /First\?.*No time was added/);
  flatten(rows[0]).find(n => n?.type === 'button').props.onClick();
  assert.equal(byClass(h, 'ats-ask-note').filter(n => n.props.id?.includes('-result-')).length, 1);
  assert.match(textOf(byClass(h, 'ats-ask-note')[0]), /Second\?/);
  for (const [options, expected] of [
    [{ noSpace: true }, /wasn’t sent/], [{ respond: req => ({ ...req, status: 'empty' }) }, /no questions still waiting/],
    [{ respond: () => undefined }, /Couldn’t confirm the extension/],
  ]) {
    const next = setup(t, options); next.mount(); await flush(); next.model.actions.extend(next.s); await flush();
    for (const op of next.s.ops.values()) op.at -= 6000;
    assert.equal(next.s.open, false); assert.match(textOf(next.render()), expected);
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
  const text = () => textOf(h.render());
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
    h.mount(); await flush(); openPanel(h);
    const [question] = h.s.frame.items;
    h.model.actions.noteDraft(question, { selected: [0], draft: 'same text', custom: false });
    h.model.actions.answer(question, [0], undefined, noop);
    h.model.actions.noteDraft(question, { selected: [1], draft: 'same text', custom: false });
    h.state = frame([], 2); h.follow.push(h.state); await flush();
    write.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', outcome, cancelled: outcome === 'failed' }) });
    await flush();
    const nodes = flatten(h.render());
    const receipt = nodes.find(n => n?.props?.id?.includes('-result-'));
    assert.doesNotMatch(textOf(receipt), /Selected options: 2|Unsubmitted answer draft/);
    if (outcome !== 'returned') assert.match(textOf(receipt), /Selected options: 1/);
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

test('trusted focus in the answer area extends once; programmatic focus and restored drafts do not', async t => {
  const h = setup(t, { state: frame([{ ...item('touch'), options: [] }]) });
  h.mount(); await flush(); openPanel(h);
  const card = currentCard(h);
  let nodes = flatten(h.ui.AskItem(card.props));
  const textarea = nodes.find(n => n?.type === 'textarea');
  textarea.props.onFocus({ isTrusted: false });
  assert.equal(h.calls.length, 0, 'programmatic focus is inert');
  textarea.props.onFocus({ isTrusted: true });
  assert.deepEqual(h.calls.map(r => r.action), ['autoExtend']);
  const request = h.calls[0];
  assert.equal(request.action, 'autoExtend');
  assert.ok(Number.isFinite(request.earliest) && Number.isFinite(request.latest));
  // 同一批不重复：再次聚焦／继续输入都不再发。
  textarea.props.onFocus({ isTrusted: true });
  textarea.props.onChange({ target: { value: 'typed' }, isTrusted: true });
  assert.equal(h.calls.filter(r => r.action === 'autoExtend').length, 1);
});

test('two identical expired batches keep one current card and move across batches without losing drafts', async t => {
  const h = setup(t, { state: frame([]) }); h.mount(); await flush();
  const expired = batchId => ({ ...item(batchId), phase: 'expired', canAnswer: true });
  h.follow.push(frame([expired('one'), expired('two')], 2)); await flush();
  h.model.actions.toggle(h.s); h.s.lateOpen.add('one'); h.s.lateOpen.add('two'); await flush();
  assert.ok(currentCard(h), 'the body shows only the current question');
  assert.equal(textOf(oneClass(h, 'ats-ask-progress')), '1 / 2');
  const nextButton = byClass(h, 'ats-ask-pagebtn')[1];
  nextButton.props.onClick(); await flush();
  assert.equal(currentCard(h).props.item.batchId, 'two');
  assert.equal(h.s.cursor, key(currentCard(h).props.item));
  assert.equal(h.calls.filter(r => ['answer','ignore'].includes(r.action)).length, 0);
  // 当前题离开集合时游标移到下一题（这里是上一题）。
  h.follow.push(frame([expired('two')], 3)); await flush();
  assert.ok(currentCard(h));
  assert.equal(currentCard(h).props.item.batchId, 'two');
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
  assert.equal([...h.s.ops.values()].find(o => o.action === 'answer').outcome, 'pending');
  assert.equal(h.model.actions.draftOf(first).draft, 'waiting text');
  h.follow.push(frame([], 3)); await flush();
  assert.equal(h.model.actions.draftOf(first).draft, 'waiting text');
  outcome = 'returned'; tick(); await flush();
  assert.equal(h.model.actions.draftOf(first), undefined);
});

test('settling preserves the editor and draft but the panel neither submits nor counts it as waiting', async t => {
  const q = { ...item('expiry'), options: [] };
  const h = setup(t, { state: frame([]) }); h.mount(); await flush();
  h.follow.push(frame([q], 2)); await flush(); openPanel(h);
  const card = currentCard(h);
  card.props.onEditing(true);
  h.model.actions.noteDraft(card.props.item, { draft: 'line 1\nline 2', custom: true });
  const before = card.props.key;
  h.follow.push(frame([{ ...q, phase: 'settling' }], 3)); await flush();
  const pending = currentCard(h); assert.equal(pending.props.key, before);
  assert.equal(cardNodes(h).find(n => n?.type === 'textarea').props.value, 'line 1\nline 2');
  const submit = oneClass(h, 'ats-ask-submit'), skip = oneClass(h, 'ats-ask-skip');
  assert.equal(submit.props.disabled, true); assert.equal(skip.props.disabled, true);
  assert.doesNotMatch(textOf(cardNodes(h)), /Can still answer|remaining/);
  assert.equal(h.notices.has('a'), false);
  h.model.actions.answer(pending.props.item, [], 'draft', noop); h.model.actions.ignore(pending.props.item, noop);
  h.model.actions.extend(h.s); pending.props.onAutoExtend(); assert.equal(h.calls.length, 0);
  h.follow.push(frame([{ ...q, phase: 'expired' }], 4)); await flush();
  assert.match(textOf(cardNodes(h)), /Can still answer/);
  h.follow.push(frame([], 5)); await flush(); assert.equal(currentCard(h), undefined);
  assert.match(textOf(h.render()), /Unsubmitted answer draft/);
});

test('programmatic focus, pointer clicks and keyboard activation follow the single-question rhythm', async t => {
  const h = setup(t, { state: frame([]) }); h.mount(); await flush();
  h.follow.push(frame([item('batch','q1'), item('batch','q2')], 2)); await flush();
  openPanel(h);
  const card = () => currentCard(h).props;
  let nodes = flatten(h.ui.AskItem(card()));
  nodes.find(n => n?.props?.className === 'ats-ask-opts').props.onFocusCapture({ isTrusted: false });
  assert.equal(h.calls.length, 0);
  h.model.page.tab = true;
  nodes.find(n => n?.props?.className === 'ats-ask-opts').props.onFocusCapture({ isTrusted: true });
  assert.equal(h.calls.filter(r => r.action === 'autoExtend').length, 1);
  // 键盘激活（detail 0）不切题。
  let option = nodes.find(n => n?.props?.className === 'ats-ask-opt');
  option.props.onClick({ isTrusted: true, detail: 0 }); await flush();
  assert.equal(currentCard(h).props.item.questionId, 'q1');
  // 单选指针点选后自动切到本批下一题，且不发写请求。
  option = nodes.find(n => n?.props?.className === 'ats-ask-opt');
  option.props.onClick({ isTrusted: true, detail: 1 }); await flush();
  assert.equal(currentCard(h).props.item.questionId, 'q2');
  assert.equal(h.calls.filter(r => ['answer','ignore'].includes(r.action)).length, 0);
  // 末题不切；多选不切；自定义输入不切。
  nodes = flatten(h.ui.AskItem(currentCard(h).props));
  option = nodes.find(n => n?.props?.className === 'ats-ask-opt');
  option.props.onClick({ isTrusted: true, detail: 1 }); await flush();
  assert.equal(currentCard(h).props.item.questionId, 'q2', 'the batch is already at its last question');
});

test('pager moves the cursor across batches and renders only for more than one question', async t => {
  const single = setup(t, { state: frame([item('one')]) }); single.mount(); await flush(); openPanel(single);
  assert.equal(oneClass(single, 'ats-ask-pager'), undefined, 'a single question has no pager');
  assert.equal(oneClass(single, 'ats-ask-submit').props.disabled, true, 'an unanswered question cannot be submitted');
  assert.ok(flatten(oneClass(single, 'ats-ask-submit')).includes('Submit'));
  const h = setup(t); h.mount(); await flush(); openPanel(h);
  assert.equal(textOf(oneClass(h, 'ats-ask-progress')), '1 / 2');
  const [prev, next] = byClass(h, 'ats-ask-pagebtn');
  assert.match(prev.props['aria-label'], /Previous, question 1/);
  assert.match(next.props['aria-label'], /Next, question 2/);
  next.props.onClick(); await flush();
  assert.equal(textOf(oneClass(h, 'ats-ask-progress')), '2 / 2');
  byClass(h, 'ats-ask-pagebtn')[0].props.onClick(); await flush();
  assert.equal(textOf(oneClass(h, 'ats-ask-progress')), '1 / 2');
  assert.deepEqual(h.calls, []);
});

test('drafts, selections and skip state survive switching and reload; any answer edit clears skip', async t => {
  const h = setup(t); h.mount(); await flush(); openPanel(h);
  const [first, second] = h.s.frame.items;
  h.model.actions.noteDraft(first, { selected: [1], custom: false, draft: '', skipped: true });
  h.model.actions.moveCursor(h.s, key(second)); await flush();
  let nodes = flatten(h.ui.AskItem(currentCard(h).props));
  assert.equal(nodes.find(n => n?.type === 'textarea').props.value, '');
  h.model.actions.moveCursor(h.s, key(first)); await flush();
  nodes = flatten(h.ui.AskItem(currentCard(h).props));
  assert.equal(nodes.filter(n => n?.props?.className === 'ats-ask-opt')[1].props['data-selected'], 'true');
  assert.match(textOf(cardNodes(h)), /Skipped; it will be sent when you submit/);
  const option = nodes.filter(n => n?.props?.className === 'ats-ask-opt')[0];
  option.props.onClick({ isTrusted: true, detail: 0 }); await flush();
  assert.equal(h.model.actions.draftOf(first).skipped, false);
  assert.doesNotMatch(textOf(cardNodes(h)), /Skipped; it will be sent/);
  // 刷新后恢复 cursor 与 skipped。
  const restored = setup(t, { storage: h.storage, state: h.state }); restored.mount(); await flush();
  assert.equal(restored.s.cursor, h.s.cursor);
  assert.deepEqual([...(restored.model.actions.draftOf(restored.s.frame.items[0]).selected)], [0]);
});

test('skip keeps a draft, advances, and a later edit makes the submitted operation an answer', async t => {
  const h = setup(t, { state: frame([item('batch','q1'), item('batch','q2')], 2) }); h.mount(); await flush(); openPanel(h);
  const [first, second] = h.s.frame.items;
  assert.equal(currentCard(h).props.item.questionId, first.questionId);
  oneClass(h, 'ats-ask-skip').props.onClick(); await flush();
  assert.equal(currentCard(h).props.item.questionId, second.questionId);
  assert.equal(h.model.actions.draftOf(first).skipped, true);
  // 返回改答：再次点「跳过」仍按 ignore；这次先改选再提交，应发 answer。
  h.model.actions.moveCursor(h.s, key(first)); await flush();
  const option = flatten(h.ui.AskItem(currentCard(h).props)).find(n => n?.props?.className === 'ats-ask-opt');
  option.props.onClick({ isTrusted: true, detail: 0 }); await flush();
  const currentFirst = h.s.frame.items.find(item => item.questionId === first.questionId);
  const currentSecond = h.s.frame.items.find(item => item.questionId === second.questionId);
  h.model.actions.noteDraft(currentSecond, { selected: [0], custom: false, skipped: false });
  h.model.actions.moveCursor(h.s, key(currentSecond)); await flush();
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  assert.deepEqual(h.calls.filter(r => ['answer','ignore'].includes(r.action)).map(r => r.action).sort(), ['answer','answer']);
  assert.equal(h.calls.filter(r => r.action === 'ignore').length, 0);
  // 已跳过的题再次点跳过，提交按 ignore。
  const s2 = setup(t, { state: frame([item('batch','q1'), item('batch','q2')], 2) }); s2.mount(); await flush(); openPanel(s2); await flush();
  const items = s2.s.frame.items;
  s2.model.actions.noteDraft(items[1], { selected: [0], custom: false, skipped: false });
  s2.model.actions.moveCursor(s2.s, key(items[0])); await flush();
  s2.model.actions.skip(s2.s, items[0]);
  s2.model.actions.moveCursor(s2.s, key(s2.s.frame.items[1])); await flush();
  oneClass(s2, 'ats-ask-submit').props.onClick(); await flush();
  assert.deepEqual(s2.calls.filter(r => ['answer','ignore'].includes(r.action)).map(r => r.action).sort(), ['answer','ignore']);
});

test('submit validates the current question, locates the first unprocessed one, and sends operations in parallel', async t => {
  const h = setup(t, { state: frame([item('batch','q1'), item('batch','q2')], 2),
    respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); openPanel(h); await flush();
  assert.equal(oneClass(h, 'ats-ask-submit').props.disabled, true, 'the current question has no answer yet');
  let [first, second] = h.s.frame.items;
  // 当前题有效、本批另一题未处理：点提交不发请求并定位。
  h.model.actions.noteDraft(second, { selected: [0], custom: false, skipped: false });
  h.model.actions.moveCursor(h.s, key(second)); await flush();
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  assert.equal(currentCard(h).props.item.questionId, first.questionId);
  assert.deepEqual(h.calls.filter(r => ['answer','ignore'].includes(r.action)), []);
  // 两题都有草稿：并行发送，operationId 不同。
  first = h.s.frame.items.find(item => item.questionId === first.questionId);
  second = h.s.frame.items.find(item => item.questionId === second.questionId);
  h.model.actions.noteDraft(first, { selected: [1], custom: false, skipped: false });
  h.model.actions.moveCursor(h.s, key(second)); await flush();
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  const writes = h.calls.filter(r => ['answer','ignore'].includes(r.action));
  assert.equal(writes.length, 2);
  assert.notEqual(writes[0].operationId, writes[1].operationId);
  await flush();
  assert.equal(h.s.open, false, 'the completed batch collapses cleanly without a success row');
  assert.equal(h.s.ops.size, 0, 'confirmed success operations are cleared on clean collapse');
  assert.equal(textOf(h.render()).includes('Answer submitted.'), false);
});

test('one rejected question can be submitted again without touching its accepted sibling', async t => {
  let rejected = false;
  const h = setup(t, { state: frame([item('batch','q1'), item('batch','q2')], 2), respond: req => {
    if (req.action === 'answer' && !rejected) { rejected = true; return receiptValue(req, { status: 'rejected', reasonKey: 'rejectNothing' }); }
    return receiptValue(req, { status: 'accepted', outcome: 'returned' });
  } });
  h.mount(); await flush(); openPanel(h);
  const [first, second] = h.s.frame.items;
  h.model.actions.noteDraft(first, { selected: [0], custom: false, skipped: false });
  h.model.actions.noteDraft(second, { selected: [0], custom: false, skipped: false });
  h.model.actions.moveCursor(h.s, key(second)); await flush();
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  assert.equal(h.calls.filter(r => r.action === 'answer').length, 2, 'the first batch was sent in parallel');
  h.follow.push(frame([first], 3)); await flush();
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  assert.equal(h.calls.filter(r => r.action === 'answer').length, 3, 'only the rejected question is sent again');
  assert.match(textOf(h.render()), /Answer wasn’t submitted/);
});

test('a draft is written on change and survives a reload without new writes or receipt', async t => {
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
  assert.equal(next.calls.filter(r => ['answer','ignore','extend','autoExtend','pause','resume'].includes(r.action)).length, 0);
});

test('pagehide writes pending drafts, including before the first frame', async t => {
  let pagehide;
  const document = { addEventListener(type, fn, options) { assert.ok(options.passive && options.capture); if (type === 'pagehide') pagehide = fn; }, removeEventListener() {} };
  const storage = new Map();
  storage.set('dsh-async-tools:ask:v4:a', JSON.stringify({ operations: [], seen: [], automatic: [], principal: 'aaaa0000bbbb1111',
    open: true, collapsed: false, lateOpen: [], cursor: JSON.stringify(['one','q','instance']),
    drafts: [{ askKey: ['one','q'], selected: [1], custom: true, draft: 'pending before first frame', skipped: true }] }));
  const h = setup(t, { document, storage, state: { sessionId: 'a', generation: 'instance', revision: 1, serverNow: 1000, configRevision: 3, items: null } });
  h.mount(); await flush();
  assert.equal(h.s.frame, undefined, 'no first frame was accepted');
  assert.equal(h.s.pendingDrafts.size, 1);
  h.storage.clear();
  pagehide();
  const record = JSON.parse(h.storage.get('dsh-async-tools:ask:v4:a'));
  assert.equal(record.drafts.length, 1, 'the draft waiting to be adopted is written, not erased');
  assert.deepEqual(record.drafts[0].askKey, ['one','q']);
  assert.equal(record.drafts[0].skipped, true);
  assert.equal(record.drafts[0].draft, 'pending before first frame');
  assert.equal(record.cursor, JSON.stringify(['one','q','instance']));
 });

test('draft, selection, cursor and collapse survive a same-tab reload', async t => {
  const h = setup(t); h.mount(); await flush(); openPanel(h);
  const [a, b] = h.s.frame.items;
  h.model.actions.noteDraft(a, { selected: [1], custom: true, draft: 'line one\nline two' });
  h.model.actions.noteDraft(b, { selected: [0], custom: false, draft: '' });
  h.model.actions.moveCursor(h.s, key(b));
  h.model.actions.toggle(h.s); await flush();
  assert.equal(h.s.open, false);
  const next = setup(t, { storage: h.storage, state: h.state }); next.mount(); await flush();
  assert.equal(next.s.open, false);
  openPanel(next);
  assert.equal(currentCard(next).props.item.questionId, b.questionId, 'the cursor is restored');
  const first = flatten(next.ui.AskItem(currentCard(next).props));
  assert.equal(first.find(n => n?.type === 'textarea').props.value, '');
  assert.equal(first.filter(n => n?.props?.className === 'ats-ask-opt')[0].props['data-selected'], 'true');
  assert.equal(next.calls.filter(r => ['answer','ignore','extend','autoExtend'].includes(r.action)).length, 0);
});

test('drafts follow per-question identity', async t => {
  const h = setup(t, { state: frame([item('same'), item('same', 'q2')]) }); h.mount(); await flush();
  const [first, second] = h.s.frame.items;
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

test('a missing question is not proof of successful delivery; unsent drafts can be deleted one at a time', async t => {
  const h = setup(t); h.mount(); await flush();
  h.model.actions.noteDraft(h.s.frame.items[0], { custom: true, draft: 'one draft' });
  h.model.actions.noteDraft(h.s.frame.items[1], { custom: true, draft: 'two draft' });
  const missing = h.s.frame.items[1]; h.follow.push(frame([item('one')], 2)); await flush();
  assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).draft, 'one draft');
  assert.equal(h.model.actions.draftOf(missing).draft, 'two draft');
  const next = setup(t, { storage: h.storage, state: frame([], 3) }); next.mount(); await flush();
  openPanel(next);
  let deleting;
  next.react.useState = initial => [deleting ?? initial, value => { deleting = value; }];
  const button = label => flatten(next.render()).find(n => n?.type === 'button' && flatten(n).includes(label));
  assert.match(textOf(next.render()), /Unsubmitted answer draft/);
  button('Delete draft').props.onClick(); button('Cancel').props.onClick();
  assert.equal(next.s.drafts.size, 2);
  button('Delete draft').props.onClick(); button('Confirm deletion').props.onClick();
  assert.equal(next.s.drafts.size, 1); assert.equal(next.model.actions.draftOf(missing).draft, 'two draft');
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
  d.model.dispose();
  assert.doesNotMatch([...d.storage.values()].join(''), /dispose note/);
});

test('restored drafts are adopted only when the first frame carries the same principal', async t => {
  const base = { ...frame([item('one'), item('two')], 1), principal: 'aaaa0000bbbb1111' };
  const h = setup(t, { state: base }); h.mount(); await flush();
  h.model.actions.noteDraft(h.s.frame.items[0], { selected: [1], custom: true, draft: 'owner draft' });
  const mismatch = setup(t, { storage: new Map(h.storage), state: { ...base, principal: 'ffff0000eeee1111' } });
  mismatch.mount(); await flush();
  assert.equal(mismatch.model.actions.draftOf(mismatch.s.frame.items[0]), undefined);
  const match = setup(t, { storage: new Map(h.storage), state: base });
  match.mount(); await flush();
  assert.equal(match.model.actions.draftOf(match.s.frame.items[0]).draft, 'owner draft');
});

test('a full sessionStorage drops drafts from the record but still allows submit', async t => {
  const storage = new Map(), writes = [];
  const quota = { getItem: key => storage.get(key), removeItem: key => storage.delete(key),
    setItem(key, value) { writes.push(value); if (value.includes('"drafts"')) throw Error('full'); storage.set(key, value); } };
  const h = setup(t, { storage, sessionStorage: quota }); h.mount(); await flush(); openPanel(h);
  const target = h.s.frame.items[0];
  writes.length = 0;
  h.model.actions.noteDraft(target, { selected: [1], custom: true, draft: 'quota draft' });
  assert.equal(h.model.actions.draftOf(target).draft, 'quota draft');
  const record = JSON.parse(storage.get('dsh-async-tools:ask:v4:a'));
  assert.equal(Object.hasOwn(record, 'drafts'), false);
  assert.doesNotMatch(textOf(h.render()), /wasn’t sent/);
  h.model.actions.answer(target, [1], undefined, noop); await flush();
  assert.equal(h.calls.filter(r => r.action === 'answer').length, 1);
  assert.match(textOf(h.render()), /Your draft or pending actions may be lost/);
});

test('a draft write failure never produces a not-sent line', async t => {
  const h = setup(t, { noSpace: true }); h.mount(); await flush(); openPanel(h);
  h.model.actions.noteDraft(h.s.frame.items[0], { custom: true, draft: 'unwritable' });
  assert.doesNotMatch(textOf(h.render()), /wasn’t sent/);
});

test('connection loss shows the offline header, keeps the last deadline, and soft-locks submit, skip, extend and pause', async t => {
  const document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  const connection = connectionStub('connected');
  const h = setup(t, { connection, document }); h.mount(); await flush(); openPanel(h);
  connection.set('disconnected'); await flush();
  assert.equal(h.s.offline, true); assert.equal(h.s.stale, false);
  assert.match(textOf(h.render()), /Connection to DSH is lost\./);
  assert.match(textOf(h.render()), /Last confirmed deadline:/);
  const submit = oneClass(h, 'ats-ask-submit'), skip = oneClass(h, 'ats-ask-skip');
  const extend = oneClass(h, 'ats-ask-extend'), pause = oneClass(h, 'ats-ask-pause');
  for (const button of [submit, skip, extend, pause]) {
    assert.equal(button.props['data-locked'], 'offline');
    assert.match(button.props['aria-describedby'] ?? '', /test-id-offline/);
  }
  assert.notEqual(skip.props.disabled, true);
  assert.notEqual(extend.props.disabled, true);
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop);
  h.model.actions.ignore(h.s.frame.items[0], noop);
  await flush();
  assert.equal(h.calls.filter(r => ['answer','ignore'].includes(r.action)).length, 0);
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
  h.mount(); await flush(); openPanel(h);
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'answer').operationId);
  assert.equal(op.checking, true);
  connection.set('disconnected'); await flush();
  const epoch = h.s.checkEpoch, read = Promise.withResolvers();
  h.slowState = read.promise;
  connection.set('connected'); await flush();
  assert.equal(h.s.checkEpoch, epoch + 1);
  assert.equal(op.checking, false);
  assert.equal(checks, 1, 'recheck waits for a fresh authorized frame');
  held.resolve({ ok: true, value: receiptValue({ ...op, operation: op.action }, { status: 'absent' }) }); await flush();
  assert.equal(op.complete, undefined);
  read.resolve({ ok: true, value: h.state }); await flush();
  assert.equal(checks, 2, 'only the authorized principal can query again');
});

test('the restored note outlives the first accepted frame for the minimum time while controls stay usable', async t => {
  const connection = connectionStub('connected');
  const timers = timerStub();
  const h = setup(t, { connection, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  h.mount(); await flush(); openPanel(h);
  const min = h.ui.ASK_RECONNECTED_MIN_MS;
  connection.set('disconnected'); await flush();
  const first = Promise.withResolvers(); h.slowState = first.promise;
  connection.set('connected'); await flush();
  assert.equal(h.s.reconnected, true);
  assert.match(textOf(h.render()), /Connection restored\.\s+Checking questions and pending actions\./);
  assert.equal(timers.pending(min).length, 1);
  first.resolve({ ok: true, value: h.state }); await flush();
  assert.equal(h.s.reconnected, false);
  assert.equal(restoredNote(h), true, 'the note outlives the first frame');
  const extend = oneClass(h, 'ats-ask-extend');
  assert.notStrictEqual(extend.props.disabled, true);
  assert.equal(extend.props['data-locked'], undefined);
  assert.equal(extend.props['aria-describedby'], 'test-id-reconnected');
  const skip = oneClass(h, 'ats-ask-skip');
  assert.equal(skip.props.disabled, false);
  timers.fire(min); await flush();
  assert.equal(restoredNote(h), false);
});

test('the restored note clears at once on the next disconnect and after the first answer, skip or extend', async t => {
  const connection = connectionStub('connected');
  const timers = timerStub();
  const h = setup(t, { connection, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  h.mount(); await flush(); openPanel(h);
  const restore = async () => {
    connection.set('disconnected'); await flush();
    connection.set('connected'); await flush();
    assert.equal(restoredNote(h), true);
  };
  await restore();
  connection.set('disconnected'); await flush();
  assert.equal(restoredNote(h), false);
  await restore();
  h.model.actions.extend(h.s); await flush();
  assert.equal(restoredNote(h), false);
  await restore();
  h.model.actions.ignore(h.s.frame.items[0], noop); await flush();
  assert.equal(restoredNote(h), false);
  await restore();
  h.model.actions.answer(h.s.frame.items[1], [0], undefined, noop); await flush();
  assert.equal(restoredNote(h), false);
});

test('without a connection service repeated read failures do not prove a disconnect', async t => {
  let tick;
  const quiet = setup(t, { ticker(fn) { tick = fn; } }); quiet.mount(); await flush();
  quiet.s.sample.end -= 16000; tick(); await flush();
  assert.equal(quiet.s.offline, false);
  const down = setup(t, { ticker(fn) { tick = fn; } });
  down.remote.state = async () => ({ ok: false, error: { code: 'gateway/internal' } });
  down.remote.follow = (_, signal) => ({ async *[Symbol.asyncIterator]() { await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); } });
  down.mount(); await flush();
  tick(); await flush(); assert.equal(down.s.offline, false);
  tick(); await flush(); assert.equal(down.s.offline, false); assert.equal(down.s.failed, true);
});

test('a session mounted while disconnected starts offline', async t => {
  const connection = connectionStub('disconnected');
  const h = setup(t, { connection }); h.mount();
  assert.equal(h.s.offline, true);
  await flush();
  const read = Promise.withResolvers(); h.slowState = read.promise;
  connection.set('connected'); await flush();
  assert.equal(h.s.offline, false); assert.equal(h.s.reconnected, true);
  read.resolve({ ok: true, value: h.state }); await flush();
});

test('countdown and duration readings use integer seconds or m ss, and the collapsed title shows the remaining time', async t => {
  const h = setup(t, { settings: { askExtendMs: 180000 } });
  const en = key => h.ui.DICTIONARIES.en[key], zh = key => h.ui.DICTIONARIES.zh[key];
  const tr = en;
  assert.equal(h.ui.formatCountdown(59900, tr), '1m 00s');
  assert.equal(h.ui.formatCountdown(60000, tr), '1m 00s');
  assert.equal(h.ui.formatCountdown(61000, tr), '1m 01s');
  assert.equal(h.ui.formatCountdown(125000, tr), '2m 05s');
  assert.equal(h.ui.formatCountdown(45000, tr), '45s');
  assert.equal(h.ui.formatCountdown(Infinity, tr), '');
  assert.equal(h.ui.formatCountdown(0, tr), '');
  assert.equal(h.ui.formatDuration(180000, tr), '3 min');
  assert.equal(h.ui.formatDuration(45000, tr), '45s');
  assert.equal(h.ui.formatCountdown(125000, zh), '2 分 05 秒');
  assert.equal(h.ui.formatDuration(180000, zh), '3 分钟');
  h.mount(); await flush();
  assert.equal(oneClass(h, 'ats-ask-extend').props['aria-label'], 'Extend wait');
  assert.ok(flatten(oneClass(h, 'ats-ask-extend')).includes('+3 min'));
  assert.match(textOf(h.render()), /Next deadline in|remaining/);
});

test('pause target follows the current batch when expanded and the earliest running batch when collapsed; all-paused shows the paused state', async t => {
  const h = setup(t, { state: frame([item('one'), pausedItem('two')], 2) }); h.mount(); await flush();
  h.s.open = true;
  assert.equal(h.s.cursor, key(h.s.frame.items[0]));
  assert.ok(flatten(oneClass(h, 'ats-ask-pause')).includes('Pause'));
  h.model.actions.moveCursor(h.s, key(h.s.frame.items[1])); await flush();
  assert.ok(flatten(oneClass(h, 'ats-ask-pause')).includes('Resume'));
  assert.match(textOf(h.render()), /Paused · waiting for answer/);
  assert.doesNotMatch(textOf(h.render()), /1m|2m|remaining/);
  h.model.actions.toggle(h.s); await flush();
  assert.ok(flatten(oneClass(h, 'ats-ask-pause')).includes('Pause'), 'collapsed picks the earliest running batch');
  const all = setup(t, { state: frame([pausedItem('one'), pausedItem('two')], 2) }); all.mount(); await flush();
  assert.match(textOf(all.render()), /Paused · waiting for answer/);
  assert.equal(oneClass(all, 'ats-ask-extend').props['data-locked'], 'paused');
  assert.equal(oneClass(all, 'ats-ask-pause').props['data-locked'], undefined);
});

test('a paused frame shows no countdown; pause is a batch receipt and old frames cannot flip the state', async t => {
  const h = setup(t); h.mount(); await flush(); openPanel(h);
  h.follow.push(frame([{ ...item('one'), paused: true, remainingMs: 9000, revision: 2 }], 2)); await flush();
  assert.equal(h.s.frame.items[0].paused, true);
  assert.match(textOf(h.render()), /Paused · waiting for answer/);
  assert.doesNotMatch(textOf(h.render()), /\d+m \d+s/);
  // resume 回执先按行内 expiresAt 恢复读数，随后同修订旧帧不得翻回暂停。
  const target = h.s.frame.items[0];
  h.remote.resume = async req => { h.calls.push(req); return { ok: true, value: receiptValue(req, { status: 'accepted', results: [
    { batchId: target.batchId, status: 'resumed', expiresAt: 45000, revision: 3 }] }) }; };
  h.model.actions.toggleTimer(h.s, target); await flush();
  assert.equal(h.s.frame.items[0].paused, false);
  assert.equal(h.s.frame.items[0].expiresAt, 45000);
  h.follow.push({ ...frame([{ ...target, paused: true, remainingMs: 9000, revision: 2 }], 2) }); await flush();
  assert.equal(h.s.frame.items[0].paused, false, 'the newer receipt revision protects the state');
});

test('pause in flight locks both manual timer actions, and offline uses data-locked instead of native disabled', async t => {
  const held = Promise.withResolvers();
  const h = setup(t); h.mount(); await flush(); openPanel(h);
  h.remote.pause = req => { h.calls.push(req); return held.promise; };
  oneClass(h, 'ats-ask-pause').props.onClick(); await flush();
  const pause = oneClass(h, 'ats-ask-pause'), extend = oneClass(h, 'ats-ask-extend');
  assert.equal(pause.props['data-locked'], 'waiting');
  assert.equal(extend.props['data-locked'], 'waiting');
  assert.equal(pause.props['aria-disabled'], true);
  assert.notEqual(pause.props.disabled, true);
  held.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', results: [
    { batchId: 'one', status: 'paused', remainingMs: 12000, revision: 2 }] }) });
  await flush();
  assert.equal(h.s.frame.items[0].paused, true);
});

test('pause rejection, uncertainty and not-sent render in the head rows and keep the retry sentence', async t => {
  for (const [options, expected] of [
    [{ respond: req => ({ ...req, status: 'rejected', results: [{ batchId: 'one', status: 'rejected' }] }) }, /Couldn’t pause the timer\./],
    [{ respond: () => undefined }, /Couldn’t confirm whether the timer was paused\. Checking the result\./],
    [{ noSpace: true }, /The request to pause wasn’t sent\./],
  ]) {
    const h = setup(t, options); h.mount(); await flush(); openPanel(h);
    h.model.actions.toggleTimer(h.s, h.s.frame.items[0]); await flush();
    for (const op of h.s.ops.values()) op.at -= 6000;
    const rows = byClass(h, 'ats-ask-note').filter(n => n?.props?.id?.includes('-result-'));
    assert.ok(rows.length >= 1);
    assert.match(textOf(rows[0]), expected);
  }
});

test('resume rejection and uncertainty report the resume action, including while collapsed', async t => {
  const h = setup(t, { state: frame([pausedItem('one')], 2), respond: req => ({ ...req, status: 'rejected', results: [{ batchId: 'one', status: 'rejected' }] }) });
  h.mount(); await flush();
  assert.equal(h.s.open, false);
  const pause = oneClass(h, 'ats-ask-pause');
  assert.ok(flatten(pause).includes('Resume'));
  pause.props.onClick(); await flush();
  const rows = byClass(h, 'ats-ask-note').filter(n => n?.props?.id?.includes('-result-'));
  assert.match(textOf(rows[0]), /Couldn’t resume the timer\./);
});

test('a paused batch keeps the reminder without a deadline timer; a mixed batch only times the running one', async t => {
  const timers = timerStub();
  const h = setup(t, { state: frame([pausedItem('one'), item('two', 'q2', { expiresAt: 25000 })], 2),
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  h.mount(); await flush();
  assert.ok(h.notices.has('a'), 'a paused batch still counts as waiting');
  const oneMs = timers.pending(1).length;
  assert.equal(oneMs, 0, 'the paused batch past deadline must not schedule a 1 ms redraw');
  h.state = frame([pausedItem('one'), item('two', 'q2', { expiresAt: 25000 })], 3);
  h.follow.push(h.state); await flush();
  const allTimers = timerStub();
  const allPaused = setup(t, { state: frame([pausedItem('one')], 2), discovery: { generation: 'instance', serverNow: 1000, sessions: [] },
    setTimeout: allTimers.setTimeout, clearTimeout: allTimers.clearTimeout });
  allPaused.mount(); await flush();
  assert.ok(allPaused.notices.has('a'));
  assert.equal([...allTimers.timers.values()].filter(t => t.ms < 1000).length, 0, 'all paused has no deadline timer');
  allPaused.discovery.push({ generation: 'instance', serverNow: 1000, sessions: [{ sessionId: 'b', revision: 1, expiresAt: null }] });
  await flush();
  assert.ok(allPaused.notices.has('b'), 'null expiry discovery rows still publish a reminder');
  assert.equal([...allTimers.timers.values()].filter(t => t.ms < 1000).length, 0);
});

test('auto-extend runs once on the first trusted answer interaction and suppresses expected outcomes', async t => {
  const h = setup(t, { respond: req => req.action === 'autoExtend'
    ? ({ ...req, status: 'accepted', results: [{ batchId: 'one', status: 'extended', expiresAt: 35000, revision: 2, amount: 180000 }] })
    : undefined });
  h.mount(); await flush(); openPanel(h);
  h.model.actions.autoExtend(h.s, h.s.frame.items[0]);
  h.model.actions.autoExtend(h.s, h.s.frame.items[0]);
  await flush();
  assert.equal(h.calls.filter(r => r.action === 'autoExtend').length, 1);
  assert.ok(h.s.toast && h.s.toast.until > Date.now());
  assert.match(textOf(h.render()), /Wait extended by 3 min/);
  assert.equal(byClass(h, 'ats-ask-note').filter(n => n?.props?.id?.includes('-result-')).length, 0);
  h.s.toast.until = Date.now() - 1;
  assert.doesNotMatch(textOf(h.render()), /Wait extended by/);
  // 已手动加时、已暂停或已点过暂停的批次不再自动加时。
  for (const extra of [{ manualExtended: true }, { paused: true, remainingMs: 9000 }, { pauseClicked: true }]) {
    const next = setup(t, { state: frame([{ ...item('one'), ...extra }], 2) }); next.mount(); await flush();
    next.model.actions.autoExtend(next.s, next.s.frame.items[0]);
    assert.equal(next.calls.filter(r => r.action === 'autoExtend').length, 0);
  }
});

test('expected auto-extend outcomes leave no row and no toast', async t => {
  for (const value of [{ status: 'empty', results: [] },
    { status: 'accepted', results: [{ batchId: 'one', status: 'excluded', revision: 2, expiresAt: 25000 }] }]) {
    const h = setup(t, { respond: req => ({ ...req, ...value }) });
    h.mount(); await flush(); openPanel(h);
    h.model.actions.autoExtend(h.s, h.s.frame.items[0]); await flush();
    assert.equal(h.s.toast, undefined);
    assert.equal(byClass(h, 'ats-ask-note').filter(n => n?.props?.id?.includes('-result-')).length, 0);
  }
});

test('the egg appears only for the exact phrase and does not affect validity', async t => {
  const h = setup(t, { state: frame([{ ...item('one'), options: [] }]) }); h.mount(); await flush(); openPanel(h);
  const card = currentCard(h);
  const nodes = flatten(h.ui.AskItem(card.props));
  nodes.find(n => n?.type === 'textarea').props.onChange({ target: { value: 'Skipped by the user' }, isTrusted: true });
  await flush();
  let views = cardNodes(h);
  assert.match(textOf(views), /You typed “Skipped by the user” verbatim/);
  views.find(n => n?.type === 'textarea').props.onChange({ target: { value: 'Skipped by the use' }, isTrusted: true });
  await flush();
  assert.doesNotMatch(textOf(cardNodes(h)), /You typed/);
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  assert.equal(h.calls.filter(r => r.action === 'answer').length, 1);
});

test('IME composition disables submit but leaves skip independent; inputs start with three rows', async t => {
  const h = setup(t); h.mount(); await flush(); openPanel(h); stateful(h);
  const card = currentCard(h);
  card.props.onComposing(true); h.render();
  assert.equal(oneClass(h, 'ats-ask-submit').props.disabled, true, 'submit is disabled during composition');
  assert.equal(oneClass(h, 'ats-ask-skip').props.disabled, false, 'skip stays usable during composition');
  card.props.onComposing(false); h.render();
  const nodes = cardNodes(h);
  assert.ok(nodes.some(n => n?.type === 'textarea' && n.props.rows >= 3));
  assert.match(h.ui.ASK_CSS, /min-height:72px/);
});

test('the panel dictionary uses the approved skip wording and keeps the four 5.7.8 skip keys', async t => {
  const h = setup(t);
  const banned = ['不答', '增加等待时间', '您', '待核准'];
  for (const lang of ['zh','en']) {
    const dict = h.ui.DICTIONARIES[lang];
    for (const key of Object.keys(dict).filter(key => key.startsWith('ask.')
      && !['ask.late.skipTitle','ask.notice.pendingSkip'].includes(key))) {
      for (const word of banned) assert.equal(dict[key].includes(word), false, key + ' contains ' + word);
    }
  }
  for (const [lang, expected] of [['zh', '已跳过这道题，提交后发送。'], ['en', 'Skipped; it will be sent when you submit.']]) {
    assert.equal(h.ui.DICTIONARIES[lang]['ask.skipDraft'], expected);
  }
  assert.equal(h.ui.DICTIONARIES.zh['ask.late.skipTitle'], '用户选择不答 · 问题 {题号}');
  assert.equal(h.ui.DICTIONARIES.zh['ask.notice.pendingSkip'], '用户选择了不答，相关通知正在等待处理');
  assert.equal(h.ui.DICTIONARIES.zh['ask.record.skipped'], '已跳过');
  assert.equal(h.ui.DICTIONARIES.en['ask.record.skipped'], 'Skipped');
  assert.equal(h.ui.DICTIONARIES.zh['ask.record.expired'], '已超时（未作答）');
  assert.equal(h.ui.DICTIONARIES.en['ask.record.expired'], 'Timed out (no answer)');
  assert.equal(h.ui.DICTIONARIES.zh['ask.transcriptSkipped'], '已跳过');
  assert.equal(h.ui.DICTIONARIES.en['ask.transcriptSkipped'], 'Skipped');
  assert.equal(h.ui.DICTIONARIES.zh['ask.transcriptExpired'], '已超时（未作答）');
  assert.equal(h.ui.DICTIONARIES.en['ask.transcriptExpired'], 'Timed out (no answer)');
  assert.equal(h.ui.DICTIONARIES.zh['ask.record.title'], '提问结果：共 {总题数} 题，已答 {已答题数} 题');
  assert.equal(h.ui.DICTIONARIES.en['ask.record.title'], 'Question results: {已答题数} of {总题数} answered');
  assert.equal(h.ui.DICTIONARIES.zh['ask.record.summary'], '每道题的实际结果如下（已回答、已跳过或已超时）。');
  assert.equal(h.ui.DICTIONARIES.en['ask.record.summary'], 'Here is the outcome for each question (answered, skipped, or timed out).');
  for (const lang of ['zh','en']) {
    const dict = h.ui.DICTIONARIES[lang];
    assert.equal(Object.values(dict).some(value => typeof value === 'string' && value.includes('DSH 摘要只统计收到的答案')), false);
    assert.equal(Object.entries(dict).some(([key, value]) => key !== 'ask.egg' && typeof value === 'string' && value.includes('Skipped by the user')), false);
  }
  for (const [key, zh, en] of [
    ['ask.next','下一题','Next'], ['ask.prev','上一题','Previous'],
    ['ask.skipAndSubmit','跳过并提交','Skip & submit'], ['ask.skipThis','跳过此题','Skip this'], ['ask.answerThis','补答此题','Answer this'],
    ['ask.pause','暂停','Pause'], ['ask.resume','恢复计时','Resume'],
    ['ask.paused','已暂停 · 等待回答','Paused · waiting for answer'],
    ['ask.countdown.seconds','{秒} 秒','{s}s'], ['ask.countdown.minutes','{分} 分 {两位秒} 秒','{m}m {ss}s'],
    ['ask.customEntry','输入你的答案','Type your answer'],
    ['ask.egg','你真的一字不差敲了「Skipped by the user」——想跳过直接点「跳过」就好；如果确实想发这句话给 Agent，也可以直接提交。',
      'You typed “Skipped by the user” verbatim—use Skip if you meant to skip, or submit if you really want to send that phrase to the agent.'],
    ['ask.pauseRejected','未能暂停计时。','Couldn’t pause the timer.'],
    ['ask.resumeFailed','暂时无法确认是否已恢复计时。','Couldn’t confirm whether the timer resumed.'],
  ]) { assert.equal(h.ui.DICTIONARIES.zh[key], zh, key); assert.equal(h.ui.DICTIONARIES.en[key], en, key); }
  assert.equal(h.ui.DICTIONARIES.zh['split.keep'].includes('您'), false);
  assert.equal(h.ui.DICTIONARIES.zh['split.timeout'].includes('您'), false);
  assert.match(h.ui.DICTIONARIES.en['guidance.reuseMaterial.text'], /the current decision/);
});

test('a question without pause permission renders no pause button', async t => {
  const h = setup(t, { denied: ['async-tools-ask/pause'] }); h.mount(); await flush(); openPanel(h);
  assert.equal(oneClass(h, 'ats-ask-pause'), undefined);
});

test('Typert descriptors declare exactly two cancellable streams and include pause/resume', t => {
  const { ui } = setup(t);
  const methods = ui.ASK_REMOTE.descriptors.filter(d => d.namespace === 'async-tools-ask');
  assert.equal(methods.length, 11);
  assert.equal(methods.filter(d => d.method === 'record').length, 1);
  for (const d of methods) {
    assert.equal(d.parameters.length, 1);
    assert.equal(d.parameters[0].wire, 'submission');
    assert.equal(d.mode === 'stream', ['discover','follow'].includes(d.method));
    assert.equal(d.cancellation?.parameter, d.mode ? 'signal' : undefined);
  }
  assert.ok(methods.some(d => d.method === 'pause' && d.mode !== 'stream'));
  assert.ok(methods.some(d => d.method === 'resume' && d.mode !== 'stream'));
});

test('discovery does not create other session views; only waiting visible sessions publish a CUA-safe reminder', async t => {
  const h = setup(t);
  await flush();
  assert.deepEqual([...h.notices.keys()], ['b']);
  assert.equal(h.model.sessions.size, 0);
  h.mount(); await flush();
  assert.ok(h.notices.has('a')); assert.deepEqual([...h.notices.keys()].sort(), ['a','b']);
});

test('draft activity suppresses initial reveal; an explicit collapse survives new batches, remount and refresh', async t => {
  const h = setup(t);
  const off = h.mount(true); await flush();
  assert.equal(h.s.open, false);
  h.model.actions.toggle(h.s); await flush();
  const itemNode = currentCard(h); assert.ok(itemNode);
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
  const next = setup(t, { storage: h.storage, state: h.state }); next.mount(); await flush();
  assert.equal(next.s.open, false);
  assert.equal(next.s.announcement, null);
});

test('auto and manual extensions have independent locks, no client duration or batch list, and partial feedback', async t => {
  const h = setup(t, { respond: req => req.action === 'extend' ? { ...req, status: 'accepted', results: [
    { batchId: 'one', revision: 2, expiresAt: 35000, status: 'extended' },
    { batchId: 'two', question: 'Which?', status: 'rejected' },
  ] } : undefined });
  h.mount(); await flush(); openPanel(h);
  const actions = h.model.actions;
  actions.autoExtend(h.s, h.s.frame.items[0]); actions.autoExtend(h.s, h.s.frame.items[0]);
  actions.extend(h.s); actions.extend(h.s);
  await flush();
  const writes = h.calls.filter(r => ['autoExtend','extend'].includes(r.action));
  assert.deepEqual(writes.map(r => r.action), ['autoExtend','extend']);
  const [auto,manual] = writes;
  assert.equal(auto.batchId, 'one'); assert.equal(auto.questionId, undefined);
  assert.ok(manual.earliest <= manual.latest && manual.earliest >= 1000);
  assert.equal(manual.batchIds, undefined); assert.equal(manual.askExtendMs, undefined);
  assert.equal(h.s.frame.items[0].expiresAt, 35000);
  actions.moveCursor(h.s, key(h.s.frame.items[1])); await flush();
  assert.match(textOf(h.render()), /No time was added/);
});

test('same-tab recovery only checks a receipt; a later cancellation replaces partial success', async t => {
  let sent;
  const h = setup(t, { respond(req) { sent = req; return { ...req, status: 'accepted', outcome: 'pending' }; } });
  h.mount(); await flush(); openPanel(h);
  const [i] = h.s.frame.items;
  h.model.actions.noteDraft(i, { selected: [1], custom: true, draft: ' exact\n' });
  h.model.actions.answer(i, [1], ' exact\n', noop); await flush();
  assert.equal(h.calls.filter(r => r.action === 'answer').length, 1);
  assert.equal(sent.selected[0], 2); assert.equal(sent.custom, ' exact\n');
  const next = setup(t, { storage: h.storage, state: frame([], 2), respond(req) {
    return { ...req, action: req.operation, status: 'accepted', outcome: 'failed', cancelled: true, question: 'Which?' };
  } });
  next.mount(); await flush();
  assert.deepEqual(next.calls.map(r => r.action), ['receipt']);
  assert.equal(next.calls[0].operationId, sent.operationId);
  assert.match(textOf(next.render()), /was cancelled/);
});

for (const action of ['answer', 'ignore', 'extend']) {
  test(action + ': repeated absence never unlocks, even after timeout, dismissal and refresh; a late receipt still wins', async t => {
    let tick;
    const write = Promise.withResolvers();
    const h = setup(t, { ticker(fn) { tick = fn; }, respond: req => receiptValue(req, { status: 'absent' }) });
    h.remote[action] = req => { h.calls.push(req); return write.promise; };
    h.mount(); await flush(); openPanel(h);
    const send = view => action === 'answer' ? view.model.actions.answer(view.s.frame.items[0], [0], undefined, noop)
      : action === 'ignore' ? view.model.actions.ignore(view.s.frame.items[0], noop) : view.model.actions.extend(view.s);
    send(h);
    const [op] = h.s.ops.values(); op.at -= 20000;
    for (let i = 0; i < 3; i++) { tick(); await flush(); }
    const panelText = () => textOf(h.render()) + ' ' + textOf(cardNodes(h));
    assert.match(panelText(), /Couldn’t confirm/); assert.doesNotMatch(panelText(), /wasn’t sent|again./);
    h.model.actions.dismiss(h.s, op); send(h);
    const restored = setup(t, { storage: new Map(h.storage), respond: req => receiptValue(req, { status: 'absent' }) });
    restored.mount(); await flush(); send(restored);
    assert.deepEqual(restored.calls.map(req => req.action), ['receipt']);
    assert.equal(h.calls.filter(req => req.action !== 'receipt').length, 1);
    const results = ['one', 'two'].map(batchId => ({ batchId, status: 'extended', expiresAt: 45000, revision: 2 }));
    write.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', ...(action === 'extend' ? { results } : { outcome: 'returned' }) }) });
    await flush();
    if (action === 'extend') assert.equal(h.s.frame.items[0].expiresAt, 45000);
    else assert.match(textOf(h.render()), action === 'answer' ? /Answer submitted/ : /Question skipped/);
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
  h.mount(); await flush(); openPanel(h);
  const original = h.s.frame.items[0];
  h.model.actions.noteDraft(original, { selected: [1], custom: false, draft: 'unselected draft' });
  h.model.actions.answer(original, [1], undefined, noop);
  h.state = { ...frame([item('one')]), generation: 'replacement' }; h.follow.push(h.state); await flush();
  const replacement = h.s.frame.items[0];
  assert.equal(h.model.actions.draftOf(replacement), undefined);
  assert.match(textOf(h.render()), /Couldn’t confirm whether the answer was delivered/);
  const next = setup(t, { storage: new Map(h.storage), state: h.state }); next.mount(); await flush();
  const nodes = flatten(next.render());
  assert.ok(nodes.some(n => n?.type === 'textarea' && n.props.readOnly && n.props.value === 'unselected draft'));
  assert.match(nodes.join(' '), /Selected options: 2.*Custom answer \(not selected\)/);
  assert.equal(next.calls.length, 0);
  held.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', outcome: 'returned' }) }); await flush();
  assert.equal(h.model.actions.draftOf(original), undefined);
});

test('unknown delivery survives service reattachment and a same-tab refresh without a question card or a replay', async t => {
  const h = setup(t, { respond: req => receiptValue(req, { status: 'accepted', outcome: 'unknown' }) });
  h.mount(); await flush(); openPanel(h);
  const question = h.s.frame.items[0];
  h.model.actions.noteDraft(question, { selected: [1], draft: 'kept', custom: false });
  h.model.actions.ignore(question, noop); await flush();
  h.model.dispose(false);
  const next = setup(t, { storage: h.storage, state: frame([], 2) }); next.mount(); await flush();
  assert.deepEqual(next.calls.map(req => req.action), ['receipt']);
  assert.match(textOf(next.render()), /Skip.*We can’t confirm whether the agent received/);
  assert.ok(flatten(next.render()).some(n => n?.type === 'textarea' && n.props.readOnly && n.props.value === 'kept'));
  next.model.actions.dismiss(next.s, [...next.s.ops.values()][0]);
  const again = setup(t, { storage: h.storage, state: frame([], 3) }); again.mount(); await flush();
  assert.doesNotMatch(textOf(again.render()), /We can’t confirm/);
});

test('partial extension with a missing target keeps only that result unknown and accepts its later confirmation', async t => {
  let tick, done = false;
  const h = setup(t, { ticker(fn) { tick = fn; }, respond: req => receiptValue(req, { status: 'accepted', results: [
    { batchId: done ? 'two' : 'one', status: 'extended', expiresAt: 42000, revision: 2 }] }) });
  h.mount(); await flush(); openPanel(h);
  h.model.actions.extend(h.s); await flush();
  assert.match(textOf(h.render()), /Couldn’t confirm the extension/);
  h.model.actions.extend(h.s); assert.equal(h.calls.filter(r => r.action === 'extend').length, 1);
  done = true; tick(); await flush();
  assert.ok(h.s.frame.items.every(i => i.expiresAt === 42000));
  assert.doesNotMatch(textOf(h.render()), /Couldn’t confirm the extension/);
});

test('waiting stage shows the checking line on the panel submit button', async t => {
  const held = Promise.withResolvers();
  const h = setup(t);
  h.remote.answer = req => { h.calls.push(req); return held.promise; };
  h.mount(); await flush(); openPanel(h);
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls[0].operationId);
  op.at -= 1000;
  let nodes = flatten(h.render());
  assert.match(textOf(h.render()) + ' ' + textOf(cardNodes(h)), /Checking the result\./);
  const submit = oneClass(h, 'ats-ask-submit');
  const row = [...nodes, ...cardNodes(h)].find(n => n?.props?.id?.includes('-result-'));
  assert.ok(row);
  assert.ok(submit.props['aria-describedby'].split(' ').includes(row.props.id));
  op.at -= 5000; h.render();
  nodes = flatten(h.render());
  assert.match(textOf(h.render()) + ' ' + textOf(cardNodes(h)), /Couldn’t confirm whether the answer was delivered\. Checking the result\./);
  held.resolve({ ok: false, error: { code: 'gateway/internal' } }); await flush();
});

test('checking a detached action cannot hide its later result, including after a same-tab refresh', async t => {
  const write = Promise.withResolvers();
  const h = setup(t, { state: frame([item('one')]) });
  h.remote.ignore = req => { h.calls.push(req); return write.promise; };
  h.mount(); await flush(); openPanel(h);
  h.model.actions.ignore(h.s.frame.items[0], noop);
  const [op] = h.s.ops.values(); op.at -= 1000;
  h.state = frame([], 2); h.follow.push(h.state); await flush();
  const result = view => flatten(view.render()).find(n => n?.props?.id?.includes('-result-'));
  const checking = result(h);
  assert.ok(flatten(checking).includes('Checking the result.'));
  checking.props.onKeyDown({ key: 'Escape' });
  const storage = new Map(h.storage);
  const [key] = storage.keys(), saved = JSON.parse(storage.get(key));
  saved.operations[0].dismissed = true;
  saved.operations[0].at -= 5000; storage.set(key, JSON.stringify(saved));
  const next = setup(t, { state: h.state, storage }); next.mount(); await flush();
  assert.deepEqual(next.calls.map(req => req.action), ['receipt']);
  assert.match(textOf(result(next)), /Couldn’t confirm whether the question was skipped/);
  write.resolve({ ok: true, value: receiptValue(h.calls[0], { status: 'accepted', outcome: 'returned' }) }); await flush();
});

test('success receipt rows offer Close, pause their timer on focus and move focus before dismissal', async t => {
  const focused = [];
  const title = { focus() { focused.push('title'); } };
  const submit = { focus() { focused.push('submit'); } };
  const document = { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => title };
  const h = setup(t, { document, respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); openPanel(h);
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls[0].operationId);
  const row = () => flatten(h.render()).find(n => n?.props?.role === 'status' && n.props.id?.includes('-result-'));
  const current = row();
  const close = flatten(current).find(n => n?.props?.className === 'ats-ask-dismiss');
  assert.ok(flatten(close).includes('Close'));
  current.props.onFocus(); assert.equal(op.focused, true);
  op.until = Date.now() - 1;
  assert.ok(row(), 'a focused success row does not auto-disappear');
  current.props.onBlur({ currentTarget: { contains: () => false }, relatedTarget: null });
  const rowEl = { closest: selector => selector === '.ats-ask-note' ? rowElement : null };
  const panel = { getClientRects: () => [{}], querySelectorAll: () => [submit], querySelector: () => title };
  const rowElement = { closest: () => panel, contains: target => target === rowEl, ownerDocument: { activeElement: rowEl } };
  current.props.onKeyDown({ key: 'Escape', currentTarget: rowEl, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(focused, ['submit']);
  assert.equal(op.dismissed, true);
});

test('a frame that collapses the panel releases a focused receipt row and parks focus on its own title', async t => {
  const focused = [];
  const title = { focus() { focused.push('title'); } };
  const panel = { querySelector: selector => selector === '.ats-ask-title' ? title : null };
  const rowElement = { closest: selector => selector === '.ats-ask-panel' ? panel : null };
  const active = { closest: selector => selector === '.ats-ask-note' ? rowElement : null };
  const document = { activeElement: active, addEventListener() {}, removeEventListener() {} };
  const h = setup(t, { document, respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); openPanel(h);
  h.model.actions.answer(h.s.frame.items[0], [0], undefined, noop); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'answer').operationId);
  const row = flatten(h.render()).find(n => n?.props?.role === 'status' && n?.props?.id?.includes('-result-'));
  row.props.onFocus(); assert.equal(op.focused, true);
  op.until = Date.now() - 1;
  h.follow.push(frame([{ ...item('one'), phase: 'expired' }, { ...item('two'), phase: 'expired' }], 2)); await flush();
  assert.equal(h.s.open, false);
  assert.equal(op.focused, false);
  assert.deepEqual(focused, ['title']);
});

test('detached receipt rows label the timestamp in the panel language', async t => {
  const h = setup(t);
  h.remote.extend = async req => { h.calls.push(req); return { ok: false, error: { code: 'gateway/internal' } }; };
  h.mount(); await flush(); openPanel(h);
  h.model.actions.extend(h.s); await flush();
  const op = h.s.ops.get(h.calls.find(r => r.action === 'extend').operationId);
  op.at -= 6000;
  h.model.actions.toggle(h.s); await flush();
  const notes = byClass(h, 'ats-ask-note').filter(n => n.props.id?.includes('-result-'));
  assert.ok(notes.some(note => textOf(note).startsWith('Action time: ')));
});

test('read-only access and storage failure never leak writes', async t => {
  const h = setup(t, { denied: ['async-tools-ask/answer'] }); h.mount(); await flush();
  const i = h.s.frame.items[0]; h.model.actions.autoExtend(h.s, i); h.model.actions.answer(i, [1], undefined, noop);
  assert.equal(h.calls.length, 0);
  const full = setup(t, { noSpace: true }); full.mount(); await flush(); openPanel(full);
  full.model.actions.extend(full.s);
  assert.match(textOf(full.render()), /wasn’t sent/);
});

test('a clean final receipt collapses without a row while a remaining question keeps its row', async t => {
  const h = setup(t, { state: frame([item('one')]), respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); openPanel(h);
  const finalQuestion = h.s.frame.items[0];
  h.state = frame([], 2);
  h.model.actions.ignore(finalQuestion, noop); await flush();
  assert.equal(h.s.open, false);
  assert.equal(flatten(h.render()).some(n => n?.props?.id?.includes('-result-')), false);
  assert.equal(flatten(h.render()).some(n => n?.props?.className === 'ats-ask-panel'), false);
  assert.equal(h.s.ops.size, 0);
  assert.equal(h.calls.filter(req => req.action === 'ignore').length, 1);
  const multi = setup(t, { respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  multi.mount(); await flush(); openPanel(multi);
  multi.model.actions.answer(multi.s.frame.items[0], [0], undefined, noop); await flush();
  const row = flatten(multi.render()).find(n => n?.props?.id?.includes('-result-'));
  assert.ok(row, 'a non-final completion keeps its confirmation row while another question remains');
  assert.match(textOf(row), /Answer submitted/);
});

test('ASK-01A waiting window: Skip & submit only on the last open question after valid earlier answers', async t => {
  const h = setup(t, { state: frame([item('same', 'q1', { phase: 'open' }), item('same', 'q2', { phase: 'open' })]),
    respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); openPanel(h);
  const label = node => textOf(node).trim();
  assert.equal(label(oneClass(h, 'ats-ask-skip')), 'Skip');
  assert.equal(label(oneClass(h, 'ats-ask-submit')), 'Next');
  const firstOption = () => flatten(h.ui.AskItem(currentCard(h).props))
    .find(n => n?.props?.className === 'ats-ask-opt');
  firstOption().props.onClick({ isTrusted: false }); await flush();
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  assert.equal(h.s.cursor, key(h.s.frame.items[1]));
  assert.equal(label(oneClass(h, 'ats-ask-skip')), 'Skip & submit');
  const q2 = h.s.frame.items[1];
  firstOption().props.onClick({ isTrusted: false }); await flush();
  const q1 = h.s.frame.items[0];
  h.model.actions.noteDraft(q1, { selected: [], draft: '', custom: false }); await flush();
  assert.equal(label(oneClass(h, 'ats-ask-skip')), 'Skip', 'invalid earlier answers restore the plain skip label');
  h.model.actions.noteDraft(q1, { selected: [0], draft: '', custom: false }); await flush();
  assert.equal(label(oneClass(h, 'ats-ask-skip')), 'Skip & submit');
  // Complete the batch with the final skip: sends the earlier answer and only the current ignore.
  h.state = frame([], 2);
  oneClass(h, 'ats-ask-skip').props.onClick(); await flush();
  const writes = h.calls.filter(req => req.action === 'answer' || req.action === 'ignore');
  assert.deepEqual(writes.map(req => [req.questionId, req.action]), [['q1', 'answer'], ['q2', 'ignore']]);
  assert.equal(h.s.open, false);
});

test('ASK-01A late answers offer per-question Answer this / Skip this and act only on the current question', async t => {
  for (const mode of ['skip', 'answer']) {
    const h = setup(t, { state: frame([]),
      respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned', late: true }) });
    h.mount(); await flush();
    const expired = (questionId) => ({ ...item('b', questionId, { phase: 'expired', canAnswer: true }) });
    h.follow.push(frame([expired('q1'), expired('q2')], 2)); await flush();
    h.model.actions.toggle(h.s); h.s.lateOpen.add('b'); await flush();
    assert.equal(textOf(oneClass(h, 'ats-ask-skip')).trim(), 'Skip this');
    assert.equal(textOf(oneClass(h, 'ats-ask-submit')).trim(), 'Answer this');
    const [q1, q2] = h.s.frame.items;
    assert.equal(oneClass(h, 'ats-ask-submit').props.disabled, true);
    h.model.actions.noteDraft(q1, { selected: [0], draft: '', custom: false });
    h.model.actions.noteDraft(q2, { selected: [1], draft: 'kept for q2', custom: true });
    await flush();
    assert.equal(oneClass(h, 'ats-ask-submit').props.disabled, false);
    if (mode === 'skip') oneClass(h, 'ats-ask-skip').props.onClick();
    else oneClass(h, 'ats-ask-submit').props.onClick();
    await flush();
    if (mode === 'skip') {
      assert.deepEqual(h.calls.filter(r => r.action === 'ignore').map(r => r.questionId), ['q1']);
      assert.equal(h.calls.some(r => r.action === 'answer'), false, 'skipping a late question sent no answer');
      assert.equal(h.model.actions.draftOf(q1)?.skipped, undefined, 'the late skip button did not write a skipped draft');
    } else {
      const answers = h.calls.filter(r => r.action === 'answer');
      assert.deepEqual(answers.map(r => r.questionId), ['q1']);
      assert.deepEqual([...answers[0].selected], [1]);
      assert.equal(h.calls.some(r => r.action === 'ignore'), false);
    }
    assert.equal(h.model.actions.draftOf(q2).draft, 'kept for q2', 'the operation did not read or alter another draft');
  }
});

test('ASK-LATE-TEXT-01: an immediate late submit reads the live draft instead of the render closure', async t => {
  const h = setup(t, { state: frame([]),
    respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned', late: true }) });
  h.mount(); await flush();
  const expired = { ...item('b', 'q1', { phase: 'expired', canAnswer: true }) };
  h.follow.push(frame([expired], 2)); await flush();
  h.model.actions.toggle(h.s); h.s.lateOpen.add('b'); await flush();
  const q = h.s.frame.items[0];
  h.model.actions.noteDraft(q, { selected: [0], draft: '1', custom: true });
  await flush();
  const submit = oneClass(h, 'ats-ask-submit');
  // 继续改字但不改签名（非空→非空），父组件不重绘；点击必须读取现场草稿。
  h.model.actions.noteDraft(q, { draft: '120' });
  await flush();
  submit.props.onClick(); await flush();
  const writes = h.calls.filter(r => r.action === 'answer');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].custom, '120');
  assert.deepEqual([...writes[0].selected], [1]);
});

test('ASK-01A: a pending late answer locks only that question and leaves paging usable', async t => {
  const pending = Promise.withResolvers();
  const h = setup(t, { state: frame([]),
    respond: req => req.action === 'answer' ? pending.promise
      : receiptValue(req, { status: 'accepted', outcome: 'returned', late: true }) });
  h.mount(); await flush();
  const expired = id => ({ ...item('b', id, { phase: 'expired', canAnswer: true }) });
  h.follow.push(frame([expired('q1'), expired('q2')], 2)); await flush();
  h.model.actions.toggle(h.s); h.s.lateOpen.add('b'); await flush();
  const [q1, q2] = h.s.frame.items;
  h.model.actions.noteDraft(q1, { selected: [0], draft: '', custom: false });
  h.model.actions.noteDraft(q2, { selected: [1], draft: '', custom: false });
  await flush();
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  assert.equal(h.calls.filter(r => r.action === 'answer').length, 1);
  const pager = byClass(h, 'ats-ask-pagebtn');
  assert.equal(pager[1].props['aria-disabled'], undefined, 'paging is not locked by another question\'s pending answer');
  pager[1].props.onClick(); await flush();
  assert.equal(textOf(oneClass(h, 'ats-ask-progress')), '2 / 2');
  assert.equal(oneClass(h, 'ats-ask-submit').props.disabled, false, 'the other late question stays answerable');
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  const writes = h.calls.filter(r => r.action === 'answer');
  assert.deepEqual(writes.map(r => r.questionId), ['q1', 'q2']);
  pending.resolve(receiptValue({ action: 'answer', sessionId: 'a', generation: 'instance',
    operationId: 'op-1', batchId: 'b', questionId: 'q1' }, { status: 'accepted', outcome: 'returned', late: true }));
  await flush();
});

test('ASK-04: selecting a single-choice option during late answers does not advance', async t => {
  const h = setup(t, { state: frame([]) });
  h.mount(); await flush();
  const expired = id => ({ ...item('b', id, { phase: 'expired', canAnswer: true }) });
  h.follow.push(frame([expired('q1'), expired('q2')], 2)); await flush();
  h.model.actions.toggle(h.s); h.s.lateOpen.add('b'); await flush();
  const option = flatten(h.ui.AskItem(currentCard(h).props))
    .find(n => n?.props?.className === 'ats-ask-opt');
  option.props.onClick({ isTrusted: true, detail: 1 }); await flush();
  assert.equal(textOf(oneClass(h, 'ats-ask-progress')), '1 / 2', 'late answers stay on the current question');
  assert.equal(currentCard(h).props.item.questionId, 'q1');
  assert.equal(h.calls.some(r => r.action === 'answer'), false, 'selection alone sends nothing');
});

test('ASK-IME-SUBMIT-01: a gesture begun during composition never submits on the same click', async t => {
  for (const phase of ['waiting', 'expired']) {
    const question = phase === 'expired'
      ? { ...item('ime', 'q1', { phase: 'expired', canAnswer: true }) }
      : item('ime', 'q1');
    const h = setup(t, { state: frame([question]),
      respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned', late: phase === 'expired' }) });
    h.mount(); await flush(); openPanel(h);
    if (phase === 'expired') h.s.lateOpen.add('ime');
    h.model.actions.noteDraft(h.s.frame.items[0], { selected: [0], draft: '', custom: false });
    await flush();
    const tree = h.render();
    const card = flatten(tree).find(n => n?.type === h.ui.AskItem);
    const submit = flatten(tree).find(n => n?.props?.className === 'ats-ask-submit');
    card.props.onComposing(true);
    submit.props.onPointerDown({ isTrusted: true, pointerId: 7 });
    card.props.onComposing(false);
    submit.props.onClick(); await flush();
    assert.equal(h.calls.filter(r => r.action === 'answer').length, 0, 'the same gesture must not submit');
    assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).selected[0], 0, 'the draft and selection stay');
    submit.props.onClick(); await flush();
    assert.equal(h.calls.filter(r => r.action === 'answer').length, 1, 'a new explicit click submits');
  }
});

test('ASK-01B: blank selected custom answer is invalid even with presets; toggle cancels without losing text', async t => {
  const h = setup(t, { state: frame([item('multi', 'q', { multiSelect: true })]),
    respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); openPanel(h);
  const nodes = () => cardNodes(h);
  const submit = () => oneClass(h, 'ats-ask-submit');
  assert.equal(submit().props.disabled, true);
  flatten(h.ui.AskItem(currentCard(h).props)).filter(n => n?.props?.className === 'ats-ask-opt')[0].props.onClick({ isTrusted: false });
  await flush();
  assert.equal(submit().props.disabled, false, 'a preset selection makes the question valid');
  let toggle = nodes().find(n => n?.props?.className === 'ats-ask-customtoggle');
  assert.ok(toggle, 'the custom toggle is present for multi-select too');
  assert.equal(String(toggle.props['aria-pressed']), 'false');
  toggle.props.onClick({ isTrusted: false }); await flush();
  assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).custom, true);
  assert.equal(submit().props.disabled, true, 'blank custom invalidates even with a selected preset');
  assert.match(textOf(nodes()), /Enter a custom answer or deselect it/);
  toggle = nodes().find(n => n?.props?.className === 'ats-ask-customtoggle');
  assert.equal(String(toggle.props['aria-pressed']), 'true');
  toggle.props.onClick({ isTrusted: false }); await flush();
  assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).custom, false);
  assert.equal(submit().props.disabled, false);
  toggle = nodes().find(n => n?.props?.className === 'ats-ask-customtoggle');
  let textarea = nodes().find(n => n?.type === 'textarea');
  textarea.props.onChange({ isTrusted: false, target: { value: 'keep me' } }); await flush();
  const kept = h.model.actions.draftOf(h.s.frame.items[0]);
  assert.equal(kept.draft, 'keep me');
  assert.equal(kept.custom, true);
  toggle = nodes().find(n => n?.props?.className === 'ats-ask-customtoggle');
  toggle.props.onClick({ isTrusted: false }); await flush();
  assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).draft, 'keep me');
  assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).custom, false);
  toggle = nodes().find(n => n?.props?.className === 'ats-ask-customtoggle');
  toggle.props.onClick({ isTrusted: false }); await flush();
  assert.equal(h.model.actions.draftOf(h.s.frame.items[0]).custom, true);
  textarea = nodes().find(n => n?.type === 'textarea');
  textarea.props.onChange({ isTrusted: false, target: { value: '' } }); await flush();
  const erased = h.model.actions.draftOf(h.s.frame.items[0]);
  assert.equal(erased.custom, false, 'erasing the custom text unselects custom');
  assert.equal(String(nodes().find(n => n?.props?.className === 'ats-ask-customtoggle').props['aria-pressed']), 'false');
});

test('ASK-01B: draft changes notify immediately on the visible projection signature and not per non-empty keystroke', async t => {
  const question = item('multi', 'q', { multiSelect: true });
  const h = setup(t, { state: frame([question]) });
  h.mount(); await flush(); openPanel(h);
  let notifications = 0;
  let latest = null;
  h.model.store.subscribe(() => {
    notifications += 1;
    latest = h.render();
  });
  const toggle = () => cardNodes(h).find(node => node?.props?.className === 'ats-ask-customtoggle');
  const latestSubmit = () => flatten(latest).find(node => node?.props?.className === 'ats-ask-submit');
  let expected = 0;
  flatten(h.ui.AskItem(currentCard(h).props))
    .filter(node => node?.props?.className === 'ats-ask-opt')[0].props.onClick({ isTrusted: false });
  expected += 1;
  assert.equal(notifications, expected);
  assert.equal(latestSubmit().props.disabled, false);
  toggle().props.onClick({ isTrusted: false });
  expected += 1;
  assert.equal(notifications, expected);
  assert.equal(latestSubmit().props.disabled, true, 'blank custom disables the parent submit immediately on the same snapshot');
  toggle().props.onClick({ isTrusted: false });
  expected += 1;
  assert.equal(notifications, expected);
  assert.equal(latestSubmit().props.disabled, false);
  toggle().props.onClick({ isTrusted: false });
  expected += 1;
  assert.equal(notifications, expected);
  assert.equal(latestSubmit().props.disabled, true);

  let textarea = cardNodes(h).find(node => node?.type === 'textarea');
  textarea.props.onChange({ isTrusted: false, target: { value: 'a' } });
  expected += 1;
  assert.equal(notifications, expected);
  assert.equal(latestSubmit().props.disabled, false, 'non-empty custom text makes the parent submit available immediately');
  textarea = cardNodes(h).find(node => node?.type === 'textarea');
  textarea.props.onChange({ isTrusted: false, target: { value: 'ab' } });
  textarea = cardNodes(h).find(node => node?.type === 'textarea');
  textarea.props.onChange({ isTrusted: false, target: { value: 'ab ' } });
  assert.equal(notifications, expected, 'continuing non-empty text and trailing whitespace do not notify per keystroke');

  textarea = cardNodes(h).find(node => node?.type === 'textarea');
  textarea.props.onChange({ isTrusted: false, target: { value: '' } });
  expected += 2;
  assert.equal(notifications, expected, 'clearing notifies for non-empty and custom-off signature changes');
  assert.equal(latestSubmit().props.disabled, false, 'presets remain selected after clearing custom text');
});

test('pure-text questions have no extra custom toggle; non-blank text alone is a valid answer', async t => {
  const h = setup(t, { state: frame([{ ...item('custom-only'), options: [] }]),
    respond: req => receiptValue(req, { status: 'accepted', outcome: 'returned' }) });
  h.mount(); await flush(); openPanel(h);
  assert.equal(cardNodes(h).some(n => n?.props?.className === 'ats-ask-customtoggle'), false,
    'a question without preset options shows no ✎/✓ switch');
  assert.equal(oneClass(h, 'ats-ask-submit').props.disabled, true);
  assert.match(textOf(cardNodes(h)), /Enter an answer before submitting\./);
  let textarea = cardNodes(h).find(n => n?.type === 'textarea');
  textarea.props.onChange({ isTrusted: false, target: { value: '  ' } }); await flush();
  assert.equal(oneClass(h, 'ats-ask-submit').props.disabled, true, 'whitespace-only text stays invalid');
  textarea = cardNodes(h).find(n => n?.type === 'textarea');
  textarea.props.onChange({ isTrusted: false, target: { value: 'actual text' } }); await flush();
  assert.equal(oneClass(h, 'ats-ask-submit').props.disabled, false);
  oneClass(h, 'ats-ask-submit').props.onClick(); await flush();
  const writes = h.calls.filter(r => r.action === 'answer');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].custom, 'actual text', 'non-blank text is sent even without an explicit custom selection');
  assert.deepEqual([...writes[0].selected], []);
  assert.doesNotMatch(h.ui.ASK_CSS, /\.ats-ask-customblock:focus-within/,
    'the pure-text container does not add a second focus ring');
  assert.match(h.ui.ASK_CSS, /\.ats-ask-customblock \.ats-ask-input:focus\{outline:2px solid var\(--dsw-alias-state-business-primary\)/);
  assert.match(h.ui.ASK_CSS, /\.ats-ask-customrow \.ats-ask-input:focus\{outline:none\}/,
    'preset custom rows keep only the row focus outline, not the browser input ring');
  assert.doesNotMatch(h.ui.ASK_CSS, /(?:^|[},])\.ats-ask-input:focus\{/,
    'no global preset input focus rule');
});

test('Token select-all/clear-all render as right-aligned secondary buttons', async t => {
  const h = setup(t);
  assert.match(h.ui.ENUM_CSS, /\.ats-token-preset-actions\{[^}]*margin-left:auto/);
  assert.match(h.ui.ENUM_CSS, /\.ats-token-selectall,\.ats-token-clearall\{[^}]*border:/);
});
