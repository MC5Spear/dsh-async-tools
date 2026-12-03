import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadOfflineSafe } from './_host-gate.mjs';
import { ASK_SESSION_PROTOCOL } from '../lib/ask-constants.mjs';

const ask = await loadOfflineSafe('../lib/ask-takeover.js');
const root = process.env.DSAT_HOST_MODULES;
const entry = root && join(root, '@deepseek-ai/dsh/lib/bin.js');

// Real Host gateway, Session Store / lookup, RemoteAccess and Peer; no server or model.
test('official ask authorization: safe role, all four collections, revocation, and session detach', {
  skip: !ask || !entry ? 'requires exact official host modules' : false
}, async () => {
  const req = createRequire(entry);
  const load = (name) => import(pathToFileURL(req.resolve(`@deepseek-ai/${name}`)).href);
  const [{ Context }, { TypertRegistry }, { SessionStore, SessionId }, { Peer }] = await Promise.all([
    load('cordis'), load('dsh-typert-registry'), load('dsh-session'), load('dsh-client-connection')
  ]);
  const authority = await ask.loadAskHostAuthority(entry);
  assert.ok(authority, `supported official host: ${ask.askHostVersionFromEntry(entry)}`);
  const { Gateway, Access } = authority;
  const ctx = new Context();
  ctx.plugin(TypertRegistry);
  ctx.plugin(SessionStore);
  ctx.plugin(Access);
  ctx.plugin(Gateway);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  const registry = new ask.AskBatchRegistry({
    timer: { timeout: () => () => {} },
    readSnapshot: () => ({ askTimeoutMs: 60_000, askExtendMs: 1_000 })
  });
  const service = new ask.AskTakeoverService(ctx, registry, () => ask.askHostCapability(ctx, authority));
  ctx.on('session/disposed', (session) => registry.detachSession(session), { global: true });
  const peers = [new Peer(ctx, { principal: { kind: 'owner' } }), new Peer(ctx, {
    principal: { kind: 'ask-test-reviewer', id: 'limited' }, interactions: 'none'
  })];
  let leaveA;
  let leaveB;
  let leaveReplacement;
  try {
    assert.equal(ask.askHostCapability(ctx, authority), true);
    assert.equal(ask.askHostCapability(ctx, null), false);
    const first = ctx.sessions.prepare(SessionId('session-auth-a'));
    const second = ctx.sessions.prepare(SessionId('session-auth-b'));
    leaveA = ctx.sessions.enter(first);
    leaveB = ctx.sessions.enter(second);
    ctx.sessions.announce(first);
    ctx.sessions.announce(second);
    function add(session) {
      const agent = { id: session.id, session, status: 'running', inbox: { nextStep: [], nextTurn: [] } };
      agent.inject = (message) => { agent.inbox.nextStep.push(message); };
      const wait = registry.take({ questions: ['one', 'two'].map((id) => ({ id, question: id,
        options: [{ label: 'yes' }] })) }, agent);
      wait.catch(() => {});
      registry.lost.push({ sessionId: session.id });
      registry.statusGaps.push({ sessionId: session.id });
      registry.statusPending.push({ agentId: session.id, questionIds: [], at: registry.now() });
      return wait;
    }
    const firstWait = add(first);
    add(second);
    const namespace = 'async-tools-ask';
    const actions = ['state', 'answer', 'ignore', 'extend', 'receipts'].map((method) => `${namespace}/${method}`);
    const global = { resource: { kind: 'global' }, role: { name: 'ask-list', resource: 'global', actions: [actions[0]] } };
    const bound = { resource: { kind: 'session', id: first.id }, role: { name: 'ask-review', resource: 'session', actions } };
    let grants = [global, bound];
    ctx.remoteAccess.registerPolicy('ask-test-reviewer', { bindings: () => grants, explain: () => 'fixture-role-denied' });
    const invoke = (method, args = {}, peer = peers[1]) => ctx.typertGateway.invoke({ namespace, method, args, peer });
    const restricted = await invoke('state');
    assert.deepEqual(restricted.items.map((row) => row.sessionId), [first.id, first.id]);
    assert.equal(restricted.count, 2);
    assert.deepEqual(restricted.scopes.map((row) => row.sessionId), [first.id]);
    for (const key of ['lost', 'statusGaps', 'statusPending']) {
      assert.deepEqual(restricted[key].map((row) => row.sessionId), [first.id], key);
    }
    const all = await invoke('state', {}, peers[0]);
    assert.equal(all.count, 4);
    assert.deepEqual(all.scopes.map((row) => row.sessionId), [first.id, second.id]);
    await assert.rejects(service.state(), { code: 'async-tools/invocation-required' });
    const wire = (method, session, fields = {}) => ({ sessionId: session.id, submission: {
      action: method, protocol: ASK_SESSION_PROTOCOL, generation: all.generation, sessionId: session.id,
      sessionGeneration: all.scopes.find((row) => row.sessionId === session.id).sessionGeneration,
      operationId: ask.makeAskOperationId('fixture'), ...fields
    } });
    const [one, two] = restricted.items;
    for (const method of ['answer', 'ignore', 'extend', 'receipts']) {
      const input = wire(method, first, { batchId: one.batchId, questionId: one.questionId,
        selected: [0], operationIds: [ask.makeAskOperationId('fixture')] });
      await assert.rejects(service[method](first, input.submission), { code: 'async-tools/invocation-required' });
      await assert.rejects(invoke(method, { submission: input.submission }, peers[0]), { code: 'gateway/arguments-invalid' });
      const { protocol, sessionGeneration, ...legacy } = input.submission;
      await assert.rejects(invoke(method, { sessionId: first.id, submission: legacy }, peers[0]), { code: 'async-tools/bad-envelope' });
    }
    assert.equal(registry.operations.size, 0);
    assert.equal((await invoke('state')).count, 2);
    // An ordinary conditional grant sees the real request at both decisions.
    const conditionCalls = [];
    grants = [global, { ...bound, condition: ({ action, args }) => {
      if (action !== actions[3]) return { kind: 'allow' };
      conditionCalls.push(args);
      return args?.submission?.operationId ? { kind: 'allow' } : { kind: 'deny', reason: 'need-operation' };
    } }];
    const extend = wire('extend', first);
    assert.equal((await invoke('extend', extend)).extended, 1);
    assert.deepEqual(conditionCalls, [extend, extend]);
    assert.deepEqual(await invoke('extend', extend), await invoke('extend', extend));
    grants = [global, bound];
    const answer = wire('answer', first, { batchId: one.batchId, questionId: one.questionId, selected: [0] });
    assert.equal((await invoke('answer', answer)).outcome, 'delivered');
    const ignore = wire('ignore', first, { batchId: two.batchId, questionId: two.questionId });
    assert.equal((await invoke('ignore', ignore)).outcome, 'delivered');
    assert.deepEqual((await firstWait).answers, [{ id: one.questionId, selected: ['yes'], custom: undefined }]);
    const receipts = wire('receipts', first, { operationIds: [answer.submission.operationId] });
    assert.equal((await invoke('receipts', receipts)).receipts[answer.submission.operationId].state, 'accepted');
    const other = all.items.find((row) => row.sessionId === second.id);
    for (const [method, fields] of [['extend', {}], ['answer', { batchId: other.batchId, questionId: other.questionId, selected: [0] }],
      ['ignore', { batchId: other.batchId, questionId: other.questionId }], ['receipts', { operationIds: [answer.submission.operationId] }]]) {
      await assert.rejects(invoke(method, wire(method, second, fields)), { code: 'remote-access/denied' });
    }
    grants = [global];
    assert.equal((await invoke('state')).count, 0);
    await assert.rejects(invoke('receipts', receipts), { code: 'remote-access/denied' });
    grants = [bound];
    await assert.rejects(invoke('state'), { code: 'remote-access/denied' });
    grants = [global, bound];
    const missing = wire('answer', first, { batchId: 'absent', questionId: 'absent', selected: [0] });
    assert.equal((await invoke('answer', missing)).outcome, 'gone');
    await leaveA();
    leaveA = undefined;
    await assert.rejects(invoke('answer', missing), { code: 'gateway/lookup-not-found' });
    const replacement = ctx.sessions.prepare(SessionId(first.id));
    leaveReplacement = ctx.sessions.enter(replacement);
    ctx.sessions.announce(replacement);
    add(replacement);
    await assert.rejects(invoke('extend', extend), { code: 'async-tools/session-stale' });
  } finally {
    registry.disposeAll();
    await leaveA?.();
    await leaveB?.();
    await leaveReplacement?.();
    await Promise.all(peers.map((peer) => peer.dispose()));
  }
});
