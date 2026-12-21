import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hostTestByProbe, loadOfflineSafe } from './_host-gate.mjs';

const llm = await loadOfflineSafe('@deepseek-ai/dsh-llm');
const domain = await loadOfflineSafe('@deepseek-ai/dsh-storage-domain');
const test = await hostTestByProbe(!llm || !domain);
const { createToolResultMessage } = llm ?? {};
const { createAskRecords } = llm && domain ? await import('../lib/ask-records.js') : {};

function fixture() {
  const events = [], saved = new Map(), actions = [];
  const session = {
    header: { id: 's', createdAt: 10 }, id: 's', inheritedEventCount: 0, firstLiveSeq: 0,
    async readEvents(a, b) { assert.equal(a + 1, b); return events.slice(a, b); },
  };
  const table = {
    get: k => saved.get(k), entries: () => saved.entries(),
    async put(k, v) { saved.set(k, JSON.parse(JSON.stringify(v))); },
    async deleteMany(keys) { for (const key of keys) saved.delete(key); },
  };
  const ctx = {
    sessions: { get: id => id === session.id ? session : undefined },
    sessionPersistence: { stat: async () => ({ header: session.header }) },
    sessionData: { async open(id, { mode, signal }) {
      actions.push([id, mode, signal.aborted]);
      return { ...session, persistedEventCount: events.length };
    } },
    storageDomain: { async open(spec) {
      actions.push([spec.name, spec.layout, spec.version]);
      for (const v of saved.values()) spec.tables.owners.valueSchema.parse(v);
      return { table: name => name === 'owners' && table, close: async () => actions.push('closed') };
    } },
  };
  function call(ptc = false, mixed = false) {
    const add = (type, data, fields) => {
      const e = { seq: events.length, type, data, ...fields };
      events.push(e);
      return e;
    };
    const args = { questions: [{ id: 'q', question: 'Private?', options: [{ label: 'A' }] }] };
    if (mixed) {
      args.questions[0].options.push({ label: 'A', description: 'second' });
      args.questions.push({ id: 'q2', question: 'Skip?' }, { id: 'q3', question: 'Wait?' });
    }
    const name = 'ask_user_question', step = events.length + 1;
    const root = add('tool/call', { turn: 1, step, name: ptc ? 'run_code' : name, callId: 'r', arguments: ptc ? '{}' : JSON.stringify(args) });
    const child = { rootCallId: 'r', parentCallId: 'p', subCallId: 'c', name, arguments: args };
    const start = ptc ? add('tool/ptc-dispatch-start', child) : root;
    const notice = mixed ? add('agent/inbox/spliced', { inserted: [{ id: 'message', source: {
      kind: 'dsh-async-tools', messageType: 'ask-status', version: 1, initial: true, batchId: 'batch',
      callKind: ptc ? 'ptc' : 'direct', rootCallId: 'r', callId: ptc ? 'c' : 'r', startSeq: start.seq,
      questions: [{ id: 'q', state: 'answered', selected: [1] }, { id: 'q2', state: 'skipped', selected: [] },
        { id: 'q3', state: 'expired', selected: [] }],
    } }] }) : undefined;
    const content = [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'q', selected: ['A'], custom: 'A' }] }) }];
    const result = ptc ? add('tool/ptc-dispatch', { ...structuredClone(child), content, isError: false }) :
      add('tool/result', { turn: 1, step, message: structuredClone(createToolResultMessage({ callId: 'r', content, isError: false })) },
        { surfaceOp: 'append', sourceEventSeqs: [start.seq] });
    return { session, root, start, notice, result };
  }
  return { session, events, ctx, call, saved, actions, table };
}

test('only indexed executions survive reload; one read snapshot per page, no body or token stored', async () => {
  const { ctx, call, actions, saved, events } = fixture();
  const a = call(), native = call(), b = call(true, true), c = call(true, true);
  const seqs = [a, native, b, c].map(x => x.result.seq);
  const records = createAskRecords(ctx);
  for (const item of [a, b, c]) assert.equal(records.save(item), true);
  await records.close();
  assert.deepEqual(actions, [['dsh_async_tools_ask', 'per-record', 1], 'closed']);
  assert.equal(saved.size, 3);
  assert.ok(saved.has(createHash('sha256').update(JSON.stringify([1, 's', 10, 'direct', 1])).digest('hex')));
  assert.doesNotMatch(JSON.stringify([...saved]), /Private|second|message|batch|token|selected|expired/);
  ctx.sessions.get = () => undefined;
  const again = createAskRecords(ctx);
  a.result.data = Object.fromEntries(Object.entries(a.result.data).reverse());
  const rows = await again.read('s', [...seqs, 1]);
  assert.deepEqual(actions.at(-1), ['s', 'read', false]);
  assert.equal(actions.length, 4);
  assert.deepEqual(rows.map(r => r.seq), [1, b.result.seq, c.result.seq]);
  assert.deepEqual(rows[0].questions[0].selected, [0]);
  assert.equal(rows[0].questions[0].custom, 'A');
  assert.deepEqual(rows[1].questions.map(q => [q.state, q.selected]), [['answered', [1]], ['skipped', []], ['expired', []]]);
  assert.equal(rows[1].questions[0].options[1].description, 'second');
  b.notice.data.inserted[0].source.questions[0].selected = [0];
  assert.deepEqual(await again.read('s', [b.result.seq]), []);
  assert.deepEqual(await again.read('other', seqs), []);
  events.length = 0;
  await again.read('s', [1]);
  await again.close();
  assert.equal(saved.size, 2);
});

test('refuse mismatched execution, unrelated notices, missing states, ambiguous answers, errors and spills', async () => {
  const { ctx, call, saved } = fixture();
  const records = createAskRecords(ctx);
  for (const mutate of [
    x => x.result.sourceEventSeqs[0]++, x => x.result.data.step++, x => x.result.surfaceOp = 'replace',
    x => x.result.data.message.isError = true, x => x.result.data.message.toolCallId = 'another',
    x => x.notice = undefined, x => x.notice.data.inserted[0].source.startSeq++,
    x => x.notice.data.inserted[0].source.initial = false, x => x.notice.data.inserted[0].source.questions[1].state = 'answered',
    x => x.notice.data.inserted[0].source.questions[0].selected = [8],
  ]) {
    const item = call(false, true); mutate(item); assert.equal(records.save(item), false);
  }
  for (const mutate of [
    x => x.root.data.callId = 'old', x => x.result.data.parentCallId = 'other',
    x => x.result.data.arguments.questions[0].question = 'different', x => x.result.data.isError = true,
    x => x.result.data.content[0].text = '{"answers":[', x => x.result.data.content[0].text = 'preview /spill',
    x => x.result.data.content[0].text = '{"answers":[]}',
    x => x.result.data.content[0].text = '{"answers":[{"id":"q","selected":["B"]}]}',
    x => { x.result.data.arguments.questions[0].options.push({ label: 'A' }); x.start.data.arguments = x.result.data.arguments; },
    x => { x.result.data.arguments.questions.push(x.start.data.arguments.questions[0]); x.start.data.arguments = x.result.data.arguments; },
  ]) {
    const item = call(true); mutate(item); assert.equal(records.save(item), false);
  }
  await records.close();
  assert.equal(saved.size, 0);
});

test('verified partial records survive reopening without storing or disclosing a filtered answer', async () => {
  const { ctx, call, saved } = fixture();
  const records = createAskRecords(ctx);
  const direct = call(), nested = call(true, true);
  const canonical = { answers: [{ id: 'q', selected: [], custom: 'private original answer' }] };
  direct.result.data.message.content[0].text = '{"answers":[{"id":"q","selected":[],"custom":"redacted"}]}';
  nested.result.data.content[0].text = 'untrusted preview and locator';
  assert.equal(records.save({ ...direct, canonical }), true);
  assert.equal(records.save({ ...nested, canonical }), false, 'the notice and canonical choices must agree');
  assert.equal(records.save({ ...nested, canonical: { answers: [{ id: 'q', selected: ['A'] }] } }), true);
  await records.close();
  assert.doesNotMatch(JSON.stringify([...saved]), /private original|redacted|locator|second|selected|Private/);
  ctx.sessions.get = () => undefined;
  const reopened = createAskRecords(ctx);
  const seqs = [direct.result.seq, nested.result.seq];
  const rows = await reopened.read('s', seqs);
  assert.deepEqual(rows.map(row => [row.kind, row.incomplete]), [['direct', true], ['ptc', true]]);
  assert.deepEqual(rows[0].questions.map(q => [q.state, q.selected]), [['answered', []]]);
  assert.deepEqual(rows[1].questions.map(q => [q.state, q.selected]), [['answered', [1]], ['skipped', []], ['expired', []]]);
  assert.doesNotMatch(JSON.stringify(rows), /private original|redacted|locator|custom/);
  direct.result.data.message.content[0].text = JSON.stringify(canonical);
  nested.notice.data.inserted[0].source.questions[0].selected = [0];
  assert.deepEqual(await reopened.read('s', seqs), []);
  await reopened.close();
});

test('memory survives missing domain and failed writes only within this generation; reject forks, replacement and stale responses', async () => {
  for (const missing of [true, false]) {
    const { ctx, call, session, table } = fixture();
    if (missing) delete ctx.storageDomain;
    else table.put = async () => { throw Error('disk'); };
    const records = createAskRecords(ctx);
    assert.equal(records.save(call()), true);
    assert.equal((await records.read('s', [1])).length, 1);
    session.inheritedEventCount = 2;
    assert.deepEqual(await records.read('s', [1]), []);
    session.inheritedEventCount = 0;
    session.header.createdAt++;
    assert.deepEqual(await records.read('s', [1]), []);
    session.header.createdAt--;
    const abort = new AbortController();
    const pending = records.read('s', [1], abort.signal);
    abort.abort();
    assert.deepEqual(await pending, []);
    const stale = records.read('s', [1]);
    await records.close();
    assert.deepEqual(await stale, []);
    assert.equal(records.save(call()), false);
    const next = createAskRecords(ctx);
    assert.deepEqual(await next.read('s', [1]), []);
    await next.close();
  }
});

test('pending write visible immediately; close drains and closes once', async () => {
  const { ctx, call, actions, table } = fixture();
  const gate = Promise.withResolvers();
  table.put = async () => { await gate.promise; actions.push('written'); };
  const records = createAskRecords(ctx);
  records.save(call());
  assert.equal((await records.read('s', [1])).length, 1);
  const closing = records.close();
  assert.equal(closing, records.close());
  gate.resolve();
  await closing;
  assert.deepEqual(actions.slice(1), ['written', 'closed']);
});

test('replacing a domain drains the previous writer and excludes stale reads and disposers', async () => {
  const { ctx, call, table, actions, session } = fixture();
  const gate = Promise.withResolvers(), reading = Promise.withResolvers(), releaseRead = Promise.withResolvers();
  const put = table.put;
  table.put = async (key, item) => { await gate.promise; await put(key, item); };
  const read = session.readEvents;
  session.readEvents = async (...args) => { reading.resolve(); await releaseRead.promise; return read(...args); };
  const records = createAskRecords(ctx);
  records.save(call());
  const stale = records.read('s', [1]);
  await reading.promise;
  const detach = records.attach(ctx.storageDomain);
  const current = records.read('s', [1]);
  releaseRead.resolve();
  assert.deepEqual(await stale, []);
  assert.equal(actions.length, 1);
  gate.resolve();
  assert.equal((await current).length, 1);
  assert.equal(actions[1], 'closed');
  const newer = records.attach(ctx.storageDomain);
  await detach();
  assert.equal((await records.read('s', [1])).length, 1);
  await newer();
  assert.equal(actions.filter(a => a === 'closed').length, 3);
  await records.close();
});

test('sweep requires positive evidence of missing or replaced history and no live instance', async () => {
  const { ctx, call, saved } = fixture();
  const records = createAskRecords(ctx);
  records.save(call());
  await records.close();
  async function scan() {
    const next = createAskRecords(ctx);
    await next.read('s', [1]);
    await next.close();
    return saved.size;
  }
  ctx.sessionPersistence.stat = async () => undefined;
  assert.equal(await scan(), 1);
  ctx.sessions.get = () => undefined;
  ctx.sessionPersistence.stat = async () => { throw Error('unavailable'); };
  assert.equal(await scan(), 1);
  ctx.sessionPersistence.stat = async () => ({ header: { id: 's', createdAt: 999 } });
  assert.equal(await scan(), 0);
});
