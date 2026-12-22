import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fixture } from './_settings-fixture.mjs';
import { setup, settle, test } from './_settings-save-fixture.mjs';

function elementsOf(node) {
  const found = [];
  (function walk(value) {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (value === null || typeof value !== 'object') return;
    found.push(value);
    walk(value.children);
  })(node);
  return found;
}
function visibleTextOf(node) {
  if (Array.isArray(node)) return node.map(visibleTextOf).join('');
  if (node === null || node === undefined || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node !== 'object') return '';
  if (node.props?.hidden === true) return '';
  if (typeof node.type === 'function') return '';
  return visibleTextOf(node.children);
}

test('undoing a cross-layer clear preserves the draft for explicit review and a separate save to HOME', async t => {
  for (const lang of ['zh', 'en']) {
    const profile = { askTimeoutMs: 60000, askTakeover: true };
    const f = await fixture(t, {}, profile);
    const initial = await f.service.state();
    const writes = [], previews = [];
    const { api, react, card, actions, snapshot, state, runtime, renderCard } = setup(undefined, undefined, ({ snapshot, data, remote }) => {
      Object.assign(data, initial);
      snapshot.revision = initial.revision;
      remote.state = async () => ({ ok: true, value: await f.service.state() });
      remote.preview = req => { previews.push(structuredClone(req)); return f.service.preview(structuredClone(req)); };
      remote.save = async req => {
        writes.push(structuredClone(req));
        const saved = await f.service.save(structuredClone(req));
        snapshot.revision = saved.revision;
        return saved;
      };
    });
    react.useRef = () => ({ current: card });
    const tr = key => api.DICTIONARIES[lang][key];
    const form = () => { react.begin(); return renderCard(lang).children[1]; };
    const review = () => elementsOf(form().children).find(n => n.type === 'button' && visibleTextOf(n) === tr('location.review'));
    const controls = () => api.itemControls(state(), tr, actions, ['settings', 'askTimeoutMs'], tr('askTimeoutMs'));
    const click = key => elementsOf(controls()).find(n => n.type === 'button' && visibleTextOf(n) === tr(key)).props.onClick();
    click('reset');
    actions.edit('maxResultChars', '56123');
    await settle();
    assert.equal(state().shell.invalid, false);
    f.put('home', { uiLang: lang });
    await f.reload();
    const latest = await f.service.state();
    snapshot.revision = latest.revision;
    runtime.accept(latest);
    await settle();
    assert.equal(state().restricted.length, 1);
    assert.ok(review().props.disabled);
    click('split.undo');
    await settle();
    assert.equal(state().fields.maxResultChars.text, '56123');
    assert.ok(form().props.state.invalid);
    assert.ok(visibleTextOf(form().children).includes(tr('location.changed').replace('{位置}', tr('split.home'))));
    assert.ok(visibleTextOf(form().children).includes(tr('split.sharedGroup')));
    await form().props.onSave();
    assert.equal(writes.length, 0);
    assert.equal(review().props.disabled, false);
    await review().props.onClick();
    assert.equal(previews.at(-1).expectedLayerVersion, latest.layerVersion);
    assert.equal(previews.at(-1).expectedRevision, latest.revision);
    assert.equal(writes.length, 0);
    assert.deepEqual(f.stored('home'), { uiLang: lang });
    assert.equal(review(), undefined);
    assert.equal(form().props.state.invalid, false);
    await form().props.onSave();
    assert.equal(state().saveFeedback.outcome, 'saved');
    assert.deepEqual(writes, [previews.at(-1)]);
    assert.deepEqual(writes[0].ops, [{ op: 'set', path: ['settings', 'maxResultChars'], value: 56123 }]);
    assert.deepEqual(f.stored('profile'), profile);
    assert.deepEqual(f.stored('home'), { uiLang: lang, maxResultChars: 56123 });
  }
});

test('a late location preview cannot authorize a newer draft or another change of destination', async () => {
  const pending = Promise.withResolvers();
  const { actions, state, remote, data, sync } = setup(() => assert.fail('no save before review'));
  actions.edit('maxResultChars', '12345');
  data.layerVersion = 'shared';
  data.writeLayer = 'home';
  sync();
  remote.preview = () => pending.promise;
  const review = actions.reviewLocation('home', 'shared');
  assert.equal(state().canReviewLocation, false);
  actions.edit('maxResultChars', '56789');
  pending.resolve(structuredClone(data));
  await review;
  assert.equal(state().fields.maxResultChars.text, '56789');
  assert.equal(state().newLocation, 'home');
  assert.equal(state().shell.invalid, true);
  data.layerVersion = 'shared-new';
  sync();
  remote.preview = () => assert.fail('stale target');
  await actions.reviewLocation('home', 'shared');
  await actions.save();
  assert.equal(state().newLocation, 'home');
  assert.equal(state().shell.invalid, true);
});

test('the form accepts a verified same-file removal exactly once, including an identical earlier value', async t => {
  const { loadOptionalPatches } = await import('@deepseek-ai/dsh-app-boot');
  const { configureSettingsRow } = await import('../lib/host.js');
  for (const layer of ['profile', 'home']) {
    const f = await fixture(t, { boundPresets: ['A'] }, {}, undefined, undefined, { apply: (_, child) => configureSettingsRow(child) });
    for (const nested of [false, true]) {
      const path = nested ? ['settings', 'guidanceAndTools', 'presets', 'A', 'guidance', 'stayInScope'] : ['settings', 'uiLang'];
      const row = value => ({ id: 'async-tools-host', config: { settings: nested
        ? { guidanceAndTools: { presets: { A: { guidance: { stayInScope: value } } } } } : { uiLang: value } } });
      const earlier = row(nested ? true : 'en');
      writeFileSync(f.files[layer], JSON.stringify([earlier, row(nested ? true : 'zh')]));
      await f.reload();
      const initial = await f.service.state();
      assert.equal(initial.writeLayer, layer);
      let writes = 0;
      const { api, state, actions } = setup(undefined, undefined, ({ snapshot, data, remote }) => {
        Object.assign(data, initial);
        snapshot.revision = initial.revision;
        remote.state = () => f.service.state();
        remote.preview = input => f.service.preview(structuredClone(input));
        remote.save = async input => {
          writes++;
          const saved = await f.service.save(structuredClone(input));
          snapshot.revision = saved.revision;
          return saved;
        };
      });
      const translate = key => api.DICTIONARIES.en[key];
      const controls = () => api.itemControls(state(), translate, actions, path, api.pathLabel(path, translate, true));
      const clear = elementsOf(controls()).find(node => node.type === 'button' && visibleTextOf(node) === translate('reset'));
      assert.ok(clear && !clear.props.disabled);
      clear.props.onClick();
      await settle();
      assert.equal(state().shell.invalid, false);
      await actions.save();
      assert.equal(state().saveFeedback.outcome, 'saved');
      assert.equal(state().shell.dirty, false);
      assert.deepEqual(structuredClone(state().saveFeedback.stillCustom), [nested ? path : 'uiLang']);
      assert.ok(!visibleTextOf(controls()).includes(translate('split.undo')));
      assert.equal(nested ? state().effective.guidanceAndTools.presets.A.guidance.includes('stayInScope') : state().fields.uiLang.text,
        nested ? true : 'en');
      await actions.save();
      assert.equal(writes, 1);
      assert.deepEqual(loadOptionalPatches('dsh', f.files[layer]), [earlier]);
      assert.equal(f.ctx.settings.describe().find(row => row.ns === 'async-tools-host').autoGenerate, false);
    }
  }
});

test('a lost receipt or another page clearing an identical last entry never retargets a pending clear', async t => {
  const { loadOptionalPatches } = await import('@deepseek-ai/dsh-app-boot');
  for (const layer of ['profile', 'home']) for (const lost of [true, false]) {
    const f = await fixture(t, { boundPresets: ['A'] }, {});
    const nested = layer === 'home';
    const path = nested ? ['settings', 'guidanceAndTools', 'presets', 'A', 'guidance', 'stayInScope'] : ['settings', 'uiLang'];
    const settings = nested ? { guidanceAndTools: { presets: { A: { guidance: { stayInScope: true } } } } } : { uiLang: 'zh' };
    const row = { id: 'async-tools-host', config: { settings } };
    writeFileSync(f.files[layer], JSON.stringify([row, row]));
    await f.reload();
    const initial = await f.service.state();
    assert.equal(initial.hasEarlierOverride, true);
    const sent = [];
    const { api, state, actions, snapshot } = setup(undefined, undefined, ({ snapshot, data, remote }) => {
      Object.assign(data, initial);
      snapshot.revision = initial.revision;
      remote.state = async () => ({ ok: true, value: await f.service.state() });
      remote.preview = req => f.service.preview(structuredClone(req));
      remote.save = async req => {
        sent.push(structuredClone(req.ops));
        const result = await f.service.save(structuredClone(req));
        snapshot.revision = result.revision;
        if (lost && sent.length === 1) throw Error('response lost');
        return result;
      };
    });
    const tr = key => api.DICTIONARIES.en[key];
    const controls = () => api.itemControls(state(), tr, actions, path, api.pathLabel(path, tr, true));
    const click = key => elementsOf(controls()).find(node => node.type === 'button' && visibleTextOf(node) === tr(key)).props.onClick();
    click('reset');
    await settle();
    if (!lost) {
      const other = await f.service.save({ expectedRevision: initial.revision, expectedLayerVersion: initial.layerVersion,
        ops: [{ op: 'unset', path }] });
      assert.equal(other.revision, snapshot.revision);
    }
    await actions.save();
    await settle();
    assert.equal(state().saveFeedback.outcome, lost ? 'unconfirmed' : 'rejected');
    assert.deepEqual(loadOptionalPatches('dsh', f.files[layer]), [row]);
    actions.edit('maxResultChars', '9876');
    await settle();
    assert.equal(state().shell.invalid, true);
    assert.ok(visibleTextOf(controls()).includes(tr('restriction.changedEntry').split('{名称}')[0]));
    assert.ok(!visibleTextOf(controls()).includes(tr('pendingRemoval')));
    await actions.save();
    assert.equal(sent.length, 1);
    click('split.undo');
    await settle();
    assert.equal(state().shell.invalid, false);
    await actions.save();
    assert.equal(state().saveFeedback.outcome, 'saved');
    assert.deepEqual(sent[1], [{ op: 'set', path: ['settings', 'maxResultChars'], value: 9876 }]);
    assert.deepEqual(f.stored(layer), { ...settings, maxResultChars: 9876 });
  }
});

test('a same-count replacement also needs undo, but an unrelated change to a single override can be reviewed', async t => {
  for (const multiple of [false, true]) {
    const f = await fixture(t, {}, { uiLang: 'zh' });
    const row = settings => ({ id: 'async-tools-host', config: { settings } });
    const current = row({ uiLang: 'zh' });
    const put = async earlier => {
      writeFileSync(f.files.profile, JSON.stringify(multiple ? [row(earlier), current] : [row({ ...earlier, uiLang: 'zh' })]));
      await f.reload();
      return f.service.state();
    };
    const initial = await put({ uiLang: 'en' });
    const { actions, state, runtime, snapshot } = setup(undefined, undefined, ({ data, snapshot, remote }) => {
      Object.assign(data, initial);
      snapshot.revision = initial.revision;
      remote.state = async () => ({ ok: true, value: await f.service.state() });
      remote.preview = req => f.service.preview(structuredClone(req));
      remote.save = req => f.service.save(structuredClone(req));
    });
    actions.resetField('uiLang');
    await settle();
    const latest = await put(multiple ? { uiLang: 'zh' } : { maxResultChars: 12345 });
    snapshot.revision = latest.revision;
    runtime.accept(latest);
    await settle();
    assert.equal(state().shell.invalid, multiple);
    if (multiple) {
      assert.ok(state().restricted[0].uncertainRemoval);
      actions.undoField('uiLang');
      actions.resetField('uiLang');
      await settle();
    }
    await actions.save();
    assert.equal(state().saveFeedback.outcome, 'saved');
    assert.deepEqual(f.stored('profile'), multiple ? { uiLang: 'zh' } : { maxResultChars: 12345 });
  }
});

test('same-file limits explain the affected operation, and undo preserves the other edits', async () => {
  for (const lang of ['zh', 'en']) for (const reason of ['multiple', 'position', 'restore']) {
    const path = ['settings', 'jobKind'];
    const { api, actions, state, react, remote } = setup(() => ({ ok: true }), undefined, ({ data }) => {
      data.fields = [{ path, custom: true, canUnset: true, canSet: true, source: 'profile', writeLayer: 'profile' }];
    });
    const t = key => api.DICTIONARIES[lang][key];
    const render = () => api.itemControls(state(), t, actions, path, t('jobKind'));
    actions.edit('maxResultChars', '9876');
    remote.preview = () => ({ ok: false, error: { code: 'async-tools/settings-' + reason,
      data: { issues: [{ path, kind: reason, key: 'jobKind' }] } } });
    elementsOf(render()).find(n => n.type === 'button' && visibleTextOf(n) === t('reset')).props.onClick();
    await settle();
    const row = render();
    assert.ok(!visibleTextOf(row).includes(t('pendingRemoval')));
    const policy = elementsOf(row).find(n => n.type === api.PolicyDetails);
    const details = () => { react.begin(); return policy.type(policy.props); };
    const expected = t('restriction.' + (reason === 'restore' ? 'restorePending' : reason));
    assert.ok(!visibleTextOf(details()).includes(expected));
    elementsOf(details()).find(n => n.type === 'button').props.onClick();
    assert.ok(visibleTextOf(details()).includes(expected));
    assert.ok(!visibleTextOf(details()).includes(t('split.different')));
    elementsOf(row).find(n => n.type === 'button' && visibleTextOf(n) === t('split.undo')).props.onClick();
    await settle();
    assert.equal(state().planEntries.jobKind, undefined);
    assert.equal(state().planEntries.maxResultChars, 'set');
  }
});

test('only a combined removal is blocked; undo makes the remaining draft eligible again', async () => {
  const paths = ['jobKind', 'maxResultChars'].map(key => ['settings', key]);
  const { api, actions, state, react, remote } = setup(() => ({ ok: true }), undefined, ({ data }) => {
    data.user.maxResultChars = data.settings.maxResultChars;
    data.fields = paths.map(path => ({ path, custom: true, canUnset: true, canSet: true, source: 'profile' }));
  });
  const preview = remote.preview;
  remote.preview = request => request.ops.length < 2 ? preview() : ({ ok: false,
    error: { code: 'async-tools/settings-multiple', data: { issues: paths.map(path => ({ path, kind: 'multiple' })) } } });
  const t = key => api.DICTIONARIES.en[key];
  const row = path => api.itemControls(state(), t, actions, path, t(path[1]));
  for (const path of paths) {
    elementsOf(row(path)).find(n => n.type === 'button' && visibleTextOf(n) === t('reset')).props.onClick();
    await settle();
  }
  assert.equal(state().restricted.length, 2);
  for (const path of paths) {
    react.resetHooks();
    const policy = elementsOf(row(path)).find(n => n.type === api.PolicyDetails);
    const details = () => { react.begin(); return policy.type(policy.props); };
    elementsOf(details()).find(n => n.type === 'button').props.onClick();
    assert.ok(visibleTextOf(details()).includes(t('restriction.combined')));
  }
  elementsOf(row(paths[1])).find(n => n.type === 'button' && visibleTextOf(n) === t('split.undo')).props.onClick();
  await settle();
  assert.equal(state().restricted.length, 0);
  assert.equal(state().shell.invalid, false);
  assert.equal(state().planEntries.jobKind, 'unset');
});

test('conflicting originals block unrelated writes and an explicit right-hand fallback repair is a set', async () => {
  const calls = [];
  const { api, state, actions } = setup(req => { calls.push(req); return { ok: true }; }, undefined, ({ data }) => {
    data.degraded = 'startup';
    data.settings.minWaitMs = 25000;
    data.settings.maxWaitMs = 24000;
    data.issues = [['minWaitMs', 25000, 'maxWaitMs'], ['maxWaitMs', 24000, 'minWaitMs']]
      .map(([key, raw, peer]) => ({ key, raw, peers: [peer], kind: 'conflict', rawReadable: true, message: 'conflict' }));
  });
  actions.edit('uiLang', 'zh');
  await actions.save();
  assert.equal(calls.length, 0);
  assert.ok(state().blockingKeys.includes('maxWaitMs'));
  for (const dict of Object.values(api.DICTIONARIES)) {
    const node = key => api.fieldNodeOf(state(), { actions: () => actions }, k => dict[k], api.FIELD_BY_KEY[key]).props;
    assert.equal(node('maxWaitMs').invalidLabel, node('minWaitMs').invalidLabel);
    assert.ok(node('maxWaitMs').needsFix.includes('24000'));
  }
  actions.edit('maxWaitMs', '30');
  assert.equal(state().shell.invalid, false);
  await actions.save();
  assert.deepEqual(structuredClone(calls[0].ops[1]), { op: 'set', path: ['settings', 'maxWaitMs'], value: 30000 });
});

test('a damaged guidanceAndTools value blocks unrelated saves until its field clear is previewed', async () => {
  const calls = [];
  const { actions, state, snapshot, data, remote, sync } = setup(request => {
    calls.push(request);
    return { ok: true };
  });
  data.degraded = 'startup';
  data.issues = [{ key: 'guidanceAndTools', kind: 'shape', raw: 'bad', rawReadable: true, message: 'object expected' }];
  data.user.guidanceAndTools = 'bad';
  snapshot.user.settings.guidanceAndTools = 'bad';
  data.settings.guidanceAndTools = 'bad';
  data.sources.guidanceAndTools = 'profile';
  data.fields = [{ path: ['settings', 'guidanceAndTools'], source: 'profile', custom: true,
    writeLayer: 'profile', canSet: true, canUnset: true }];
  sync();
  remote.preview = request => {
    const value = remote.state().value;
    if (request.ops.some(op => op.op === 'unset' && op.path.length === 2 && op.path[1] === 'guidanceAndTools')) {
      delete value.user.guidanceAndTools;
      value.settings.guidanceAndTools = { enabled: false, presets: {} };
      value.sources.guidanceAndTools = 'default';
      value.issues = [];
      value.degraded = 'none';
    }
    return { ok: true, value };
  };
  assert.ok(state().blockingKeys.includes('guidanceAndTools'));
  assert.equal(state().nextValue.guidanceAndTools, 'bad');
  assert.equal(state().shell.invalid, true);
  actions.edit('jobKind', 'other');
  await settle();
  await actions.save();
  assert.equal(calls.length, 0);
  assert.notEqual(state().saveFeedback.outcome, 'saved');
  actions.discard();
  actions.resetField('guidanceAndTools');
  await settle();
  assert.deepEqual(structuredClone(state().plan.map(item => item.op)),
    [{ op: 'unset', path: ['guidanceAndTools'] }]);
  assert.equal(state().shell.invalid, false);
  await actions.save();
  assert.equal(calls.length, 1);
  assert.deepEqual(structuredClone(calls[0].ops), [{ op: 'unset', path: ['settings', 'guidanceAndTools'] }]);
});

test('a real-shape degraded top-level guidanceAndTools issue blocks unrelated saves and repairs from the nested issue', async () => {
  const calls = [];
  const { api, state, actions, remote, data, sync } = setup();
  remote.save = async request => {
    calls.push(request);
    const value = remote.state().value;
    value.issues = [];
    value.nestedIssues = [];
    value.degraded = 'none';
    value.sources.guidanceAndTools = 'default';
    return { ok: true, value };
  };
  const issue = { key: 'guidanceAndTools', kind: 'shape', raw: 'bad', rawReadable: true,
    message: 'must be an object', path: ['settings', 'guidanceAndTools'], issueId: 'abc123',
    source: 'profile', canUnset: true };
  remote.preview = request => {
    const value = remote.state().value;
    if (request.ops.some(op => op.op === 'clearInvalid')) {
      value.issues = [];
      value.nestedIssues = [];
      value.degraded = 'none';
      value.sources.guidanceAndTools = 'default';
    }
    return { ok: true, value };
  };
  data.degraded = 'startup';
  data.settings.guidanceAndTools = { enabled: false, presets: {} };
  data.sources.guidanceAndTools = 'profile';
  data.issues = [issue];
  data.nestedIssues = [issue];
  data.fields = [{ path: ['settings', 'guidanceAndTools'], source: 'profile', custom: true,
    writeLayer: 'profile', canSet: true, canUnset: true }];
  sync();
  assert.ok(state().blockingKeys.includes('guidanceAndTools'));
  actions.edit('jobKind', 'other');
  await settle();
  await actions.save();
  assert.equal(calls.length, 0);
  actions.discard();
  const target = api.collectNestedIssues(state().runtime).find(item => item.canUnset === true);
  assert.ok(target);
  actions.clearInvalid(target);
  await settle();
  assert.deepEqual(structuredClone(state().plan.map(item => item.op)), [{ op: 'clearInvalid', issueId: 'abc123' }]);
  await actions.save();
  assert.equal(calls.length, 1);
  assert.deepEqual(structuredClone(calls[0].ops), [{ op: 'clearInvalid', issueId: 'abc123' }]);
  assert.equal(state().saveFeedback.outcome, 'saved');
});

test('live language is shared by the form and conversation even if file layers disagree', () => {
  const { api, state, runtime, data, sync } = setup();
  data.user.uiLang = 'en';
  data.settings.uiLang = 'zh';
  sync();
  assert.equal(api.useUiLang(runtime.store), 'zh');
  assert.equal(api.uiLangOf(runtime.store.getSnapshot()), 'zh');
  assert.equal(state().uiLang, 'zh');
  data.settings.uiLang = 'en';
  data.user.uiLang = 'zh';
  sync();
  assert.equal(api.useUiLang(runtime.store), 'en');
  assert.equal(state().uiLang, 'en');
  const requirements = readFileSync(new URL('../docs/requirements.md', import.meta.url), 'utf8');
  for (const dict of Object.values(api.DICTIONARIES)) {
    for (const key of ['help.askTakeover', 'help.agentManageGoal']) {
      const help = api.fieldNodeOf(state(), { actions: () => ({}) }, k => dict[k], api.FIELD_BY_KEY[key.slice(5)]).props.help;
      assert.equal(help.split('\n\n').length, key === 'help.askTakeover' ? 2 : 1);
      for (const paragraph of help.split('\n\n')) assert.ok(requirements.includes(paragraph));
    }
  }
});

function goalWarning({ api, react, card, renderCard }) {
  react.useRef = () => ({ current: card });
  react.begin();
  return elementsOf(renderCard('en')).some(node => node.props?.role === 'status'
    && visibleTextOf(node) === api.DICTIONARIES.en['goal.authUnknown']);
}

test('read failures leave a draft without asserting a server-side goal state; explicit denial is not ambiguous', async () => {
  const f = setup(() => ({ ok: false, error: { code: 'remote-access/denied' } }));
  const { actions, state, runtime, remote } = f;
  actions.edit('uiLang', 'zh');
  await actions.save();
  assert.equal(state().saveFeedback.outcome, 'rejected');
  remote.state = () => ({ ok: false, error: { code: 'gateway/internal' } });
  await runtime.reload();
  assert.equal(state().runtime.status, 'error');
  assert.equal(state().effective.agentManageGoal, undefined);
  assert.equal(goalWarning(f), false);
  assert.equal(state().shell.writable, false);
  assert.equal(state().fields.uiLang.text, 'zh');
  assert.equal(state().shell.dirty, true);
});

test('numeric blanks stay editable; a refused cross-layer clear can be toggled off independently', async () => {
  const { actions, state, remote, data, sync } = setup();
  actions.edit('minWaitMs', '');
  assert.equal(state().fields.minWaitMs.text, '');
  assert.equal(state().shell.dirty, false);
  data.user.minWaitMs = data.settings.minWaitMs;
  data.sources.minWaitMs = 'profile';
  data.writeLayer = 'home';
  sync();
  actions.discard();
  actions.edit('uiLang', 'zh');
  remote.preview = () => ({ ok: false, error: { code: 'async-tools/settings-cross-layer' } });
  actions.edit('minWaitMs', '');
  await settle();
  assert.equal(state().fields.minWaitMs.text, '');
  assert.equal(state().planEntries.minWaitMs, 'unset');
  assert.equal(state().shell.invalid, true);
  actions.resetField('minWaitMs');
  assert.equal(state().fields.minWaitMs.text, '20');
  assert.equal(state().plan.length, 1);
  assert.equal(state().fields.uiLang.text, 'zh');
  assert.equal(state().shell.invalid, false);
});

test('loopback, writable, service and matching host revision are checked both before editing and before save', async () => {
  for (const disable of [
    ({ ctx }) => { ctx.remote.$host.isLoopback = false; },
    ({ ctx }) => { delete ctx.remote.$host; },
    ({ snapshot }) => { snapshot.writable = false; },
    ({ snapshot }) => { snapshot.status = 'loading'; },
    ({ data }) => { data.writable = false; },
    ({ data }) => { data.layerVersion = null; },
    ({ remote }) => { delete remote.save; },
  ]) {
    let calls = 0;
    const fixture = setup(() => { calls++; }, undefined, disable);
    assert.equal(fixture.state().shell.writable, false);
    fixture.actions.edit('jobKind', 'blocked');
    assert.equal(fixture.state().shell.dirty, false);
    const active = setup(() => { calls++; });
    active.actions.edit('jobKind', 'pending');
    disable(active);
    active.sync();
    await active.actions.save();
    assert.equal(calls, 0);
    assert.equal(active.state().fields.jobKind.text, 'pending');
  }
  const stale = setup(() => assert.fail());
  stale.actions.edit('jobKind', 'pending');
  stale.snapshot.revision++;
  await stale.actions.save();
  assert.equal(stale.state().shell.dirty, true);
});

test('an unavailable goal readout does not discard other published values or block repairs', async () => {
  const calls = [];
  const f = setup(undefined, undefined, ({ data }) => {
    data.confirmed = data.goalConfirmed = false;
    data.ordinaryConfirmed = true;
    data.settings.jobKind = 'published';
    data.settings.agentManageGoal = true;
    data.user.jobKind = 'file';
  });
  const { state, actions, remote, data } = f;
  assert.equal(state().shell.writable, true);
  assert.equal(state().effective.jobKind, 'published');
  assert.equal(state().effective.agentManageGoal, undefined);
  assert.equal(goalWarning(f), true);
  remote.save = req => {
    calls.push(req);
    return { ok: true, value: { ...data, layerVersion: 'v2', confirmed: true, goalConfirmed: true,
      settings: { ...data.settings, jobKind: 'saved' }, user: { jobKind: 'saved' } } };
  };
  actions.edit('jobKind', 'saved');
  await actions.save();
  assert.equal(calls.length, 1);
  assert.equal(state().effective.jobKind, 'saved');
  assert.equal(state().effective.agentManageGoal, true);
  assert.equal(goalWarning(f), false);
});

test('a confirmed save clears the draft without displaying a fallback goal value as effective', async () => {
  const f = setup();
  const { state, actions, remote, data } = f;
  remote.save = () => ({ ok: true, value: { ...data, layerVersion: 'v2', confirmed: true, goalConfirmed: false,
    settings: { ...data.settings, jobKind: 'saved', agentManageGoal: true }, user: { jobKind: 'saved' } } });
  actions.edit('jobKind', 'saved');
  await actions.save();
  assert.equal(state().saveFeedback.outcome, 'saved');
  assert.equal(state().shell.dirty, false);
  assert.equal(state().effective.jobKind, 'saved');
  assert.equal(goalWarning(f), true);
  assert.equal(state().effective.agentManageGoal, undefined);
});

test('actual profile override is visible under HOME; a damaged switch can explicitly save the fallback alone', async () => {
  const calls = [];
  const { state, actions } = setup(request => { calls.push(request); return { ok: true }; }, undefined, ({ data, snapshot }) => {
    snapshot.user = { settings: { uiLang: 'zh' } };
    data.user.agentManageGoal = 'bad';
    data.goalConfirmed = false;
    data.settings.agentManageGoal = false;
    data.base.agentManageGoal = true;
    data.sources.agentManageGoal = 'profile';
    data.writeLayer = 'home';
    data.degraded = 'startup';
    data.issues = [{ key: 'agentManageGoal', kind: 'type', message: 'boolean', raw: 'bad', rawReadable: true }];
  });
  assert.equal(state().userHas.agentManageGoal, true);
  assert.equal(state().shell.dirty, false);
  actions.edit('jobKind', 'unrelated');
  assert.equal(state().shell.invalid, true);
  actions.discard();
  actions.edit('agentManageGoal', 'true');
  actions.edit('agentManageGoal', 'false');
  assert.equal(state().shell.invalid, false);
  assert.equal(state().planEntries.agentManageGoal, 'set');
  await actions.save();
  assert.deepEqual(structuredClone(calls), [{ expectedRevision: 1, expectedLayerVersion: 'v1',
    ops: [{ op: 'set', path: ['settings','agentManageGoal'], value: false }] }]);
  assert.equal(state().shell.dirty, false);
  actions.edit('agentManageGoal', 'true');
  actions.edit('agentManageGoal', 'false');
  assert.equal(state().shell.dirty, false);
});

test('root damage requires explicit reversible clear and an exact preview; no wholesale replacement', async () => {
  for (const rebuild of [false, true]) {
    const calls = [], previews = [];
    const fixture = setup(req => { calls.push(req); return { ok: true }; }, undefined, ({ data, remote }) => {
      data.degraded = 'startup';
      data.issues = [{ key: null, kind: 'corrupt', raw: 'bad', rawReadable: true, message: 'object' }];
      data.sources = { settings: 'profile' };
      data.user = {};
      remote.preview = req => {
        previews.push(req);
        return { ok: true, value: { settings: { ...data.settings, agentManageGoal: true }, user: {}, sources: {}, issues: [] } };
      };
    });
    const { actions, state, api } = fixture;
    actions.edit('jobKind', 'other');
    await actions.save();
    assert.equal(calls.length, 0);
    actions.discard();
    assert.equal(state().canClearRoot, true);
    actions.resetField('settings');
    assert.equal(state().shell.invalid, true);
    actions.resetField('settings');
    assert.equal(state().shell.dirty, false);
    actions.resetField('settings');
    if (rebuild) actions.edit('jobKind', 'new');
    await settle();
    assert.equal(state().fields.agentManageGoal.text, 'true');
    assert.equal(state().effective.agentManageGoal, false);
    const field = api.fieldNodeOf(state(), { actions: () => actions }, key => api.DICTIONARIES.en[key], api.FIELD_BY_KEY.agentManageGoal);
    assert.match(JSON.stringify(field.props.hint), /Unsaved: On/);
    await actions.save();
    assert.deepEqual(calls[0], previews.at(-1));
    assert.deepEqual(structuredClone(calls[0].ops), [{ op: 'unset', path: ['settings'] },
      ...(rebuild ? [{ op: 'set', path: ['settings', 'jobKind'], value: 'new' }] : [])]);
  }
});

test('cross-layer and equal-row refusals preserve the whole draft, never authorize a partial write', async () => {
  for (const code of ['cross-layer', 'equal']) {
    const { state, actions } = setup(() => assert.fail(), undefined, ({ data, remote }) => {
      data.writeLayer = 'home';
      remote.preview = () => ({ ok: false, error: { code: 'async-tools/settings-' + code,
        data: { issues: [{ key: 'jobKind', kind: code, source: 'profile' }] } } });
    });
    actions.edit('uiLang', 'zh');
    actions.resetField('jobKind');
    await settle();
    assert.equal(state().shell.invalid, true);
    assert.equal(state().saveFeedback.errorIssues[0].source, 'profile');
    await actions.save();
    assert.equal(state().plan.length, 2);
    assert.equal(state().savedNoteVisible, false);
  }
});

test('late previews cannot overwrite the newer draft or permit stale saves', async () => {
  const waits = [], calls = [];
  const { state, actions, data } = setup(req => { calls.push(req); return { ok: true }; }, undefined, ({ data, remote }) => {
    data.user.agentManageGoal = false;
    data.sources.agentManageGoal = 'profile';
    remote.preview = request => { const pending = Promise.withResolvers(); waits.push({ pending, request }); return pending.promise; };
  });
  actions.resetField('agentManageGoal');
  actions.edit('jobKind', 'another');
  await actions.save();
  assert.equal(calls.length, 0);
  for (const i of [1, 0]) {
    waits[i].pending.resolve({ ok: true, value: { ...data, settings: { ...data.settings, agentManageGoal: !!i } } });
    await settle();
  }
  assert.equal(state().fields.agentManageGoal.text, 'true');
  await actions.save();
  assert.deepEqual(calls[0], waits[1].request);
});

test('a layer-only conflict refreshes the visible inherited choice before retry', async () => {
  const sent = [];
  const { data, actions, state } = setup(req => {
    sent.push(req);
    if (sent.length === 1) {
      data.layerVersion = 'v2';
      return { ok: false, error: { code: 'async-tools/settings-conflict' } };
    }
    return { ok: true };
  }, undefined, ({ data, remote }) => {
    data.user.agentManageGoal = false;
    data.sources.agentManageGoal = 'profile';
    remote.preview = req => ({ ok: true, value: { ...data, settings: { ...data.settings, agentManageGoal: req.expectedLayerVersion === 'v2' } } });
  });
  actions.resetField('agentManageGoal');
  await settle();
  await actions.save();
  assert.equal(sent.length, 1);
  assert.equal(state().shell.failed, true);
  assert.equal(state().fields.agentManageGoal.text, 'true');
  await actions.save();
  assert.deepEqual(sent.map(req => req.expectedLayerVersion), ['v1', 'v2']);
});

test('pending save blocks edits, resets and discard from previously rendered controls', async () => {
  const pending = Promise.withResolvers();
  const { actions, state } = setup(() => pending.promise);
  actions.edit('jobKind', 'submitted');
  actions.save();
  assert.equal(state().shell.writable, false);
  assert.equal(state().hostWritable, true);
  actions.edit('jobKind', 'lost');
  actions.edit('boundPresets', '[]');
  actions.resetField('jobKind');
  actions.discard();
  assert.equal(state().fields.jobKind.text, 'submitted');
  assert.equal(state().plan.length, 1);
  pending.resolve({ ok: true });
  await settle();
  assert.equal(state().shell.writable, true);
  assert.equal(state().shell.dirty, false);
});

test('a conflict keeps the nested preset draft and retry writes only that leaf', async () => {
  const calls = [];
  const path = ['settings', 'guidanceAndTools', 'presets', 'B', 'mode'];
  const { actions, state, snapshot, sync, remote } = setup(request => {
    calls.push(request);
    if (calls.length === 1) return { ok: false, error: { code: 'async-tools/settings-conflict' } };
    const value = remote.preview().value;
    value.user.guidanceAndTools = { presets: { A: { mode: 'all' }, B: { mode: 'custom' } } };
    value.fields = [
      { path: ['settings', 'guidanceAndTools', 'presets', 'A', 'mode'], source: 'profile', custom: true },
      { path, source: 'profile', custom: true }
    ];
    return { ok: true, value };
  }, undefined, ({ data }) => {
    data.settings.guidanceAndTools = { mode: 'perPreset',
      presets: { A: { mode: 'off', guidance: {} }, B: { mode: 'off', guidance: {} } } };
    data.sources.guidanceAndTools = 'default';
    data.fields = [['A', 'mode'], ['B', 'mode']].map(([id, leaf]) => ({
      path: ['settings', 'guidanceAndTools', 'presets', id, leaf],
      source: 'default', custom: false, canSet: true, canUnset: false, writeLayer: 'profile'
    }));
  });
  sync();
  remote.preview = () => {
    const value = remote.state().value;
    value.settings.guidanceAndTools.presets.B.mode = 'custom';
    return { ok: true, value };
  };
  actions.setLeaf(path, 'custom');
  await settle();
  const latest = structuredClone(snapshot.value.settings.guidanceAndTools);
  latest.presets.A.mode = 'all';
  snapshot.value.settings.guidanceAndTools = latest;
  snapshot.revision = 2;
  sync();
  await settle();
  actions.save();
  await settle();
  assert.equal(state().shell.failed, true);
  assert.equal(calls.length, 1);
  const draft = JSON.parse(state().fields.guidanceAndTools.text);
  assert.equal(draft.presets.A.mode, 'all');
  assert.equal(draft.presets.B.mode, 'custom');
  assert.equal(state().effective.guidanceAndTools.presets.A.mode, 'all');
  actions.save();
  await settle();
  assert.deepEqual(structuredClone(calls[1].ops), [{ path, op: 'set', value: 'custom' }]);
  assert.equal(state().effective.guidanceAndTools.presets.A.mode, 'all');
  assert.equal(state().effective.guidanceAndTools.presets.B.mode, 'custom');
  assert.equal(state().shell.failed, false);
});

test('a binding retry adds and removes only the IDs changed on this page', async () => {
  for (const [base, theirs, ours, expected] of [
    [['A'], ['A', 'B'], ['A', 'C'], ['A', 'B', 'C']],
    [['A', 'B'], ['B', 'C'], ['A', 'D'], ['C', 'D']],
    [['A'], ['A', 'B'], [], ['B']],
    [['A'], ['A', 'B'], null, null],
  ]) {
    const calls = [];
    const { actions, state, snapshot, bindings, sync } = setup(request => {
      calls.push(request);
      return request.expectedRevision === 2 ? { ok: true } : { ok: false, error: { code: 'async-tools/settings-conflict' } };
    });
    snapshot.value.settings.boundPresets = snapshot.user.settings.boundPresets = base;
    sync();
    if (ours) actions.edit('boundPresets', JSON.stringify(ours));
    else { actions.resetField('boundPresets'); await settle(); }
    snapshot.value.settings.boundPresets = snapshot.user.settings.boundPresets = theirs;
    snapshot.revision = 2;
    sync();
    await settle();
    actions.save();
    await settle();
    assert.equal(state().shell.failed, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(state().effective.boundPresets, theirs);
    if (expected) assert.deepEqual(JSON.parse(state().fields.boundPresets.text), expected);
    if (ours?.length === 0) {
      const rows = bindings();
      // 设计 5 C：名单拆成前缀与名单两个相邻文本节点（悬挂对齐）。断言它们同属一个
      // 两列容器且顺序固定，而不是只验证两个片段各自存在。
      const flatten = n => Array.isArray(n) ? n.flatMap(flatten) : n?.children ? [n, ...flatten(n.children)] : [n];
      const nodes = flatten(rows);
      const paragraphOf = name => nodes.find(n => typeof n?.props?.className === 'string'
        && n.props.className.split(' ').includes(name));
      const copyOf = paragraph => flatten(paragraph.children)
        .find(n => n?.props?.className === 'ats-list-copy');
      const checkCopy = (container, prefix, names) => {
        assert.ok(container, 'list copy container exists');
        assert.equal(container.children.length, 2, 'prefix and names are adjacent children');
        assert.equal(container.children[0].props.className, 'ats-list-prefix');
        assert.equal(container.children[1].props.className, 'ats-list-names');
        assert.equal(visibleTextOf(container.children[0]), prefix);
        assert.equal(visibleTextOf(container.children[1]), names);
        assert.equal(visibleTextOf(container), prefix + names);
      };
      const summary = paragraphOf('ats-preset-summary');
      const draft = paragraphOf('ats-preset-draft');
      assert.ok(summary && draft, 'summary and pending-save sentences have their own paragraphs');
      checkCopy(copyOf(draft), 'After saving: ', 'B');
      checkCopy(copyOf(summary), 'Applies to: ', 'A, B');
      assert.equal(visibleTextOf(summary).includes('After saving: '), false);
      assert.ok(!nodes.includes('no presets'));
      assert.ok(rows.find(n => n?.props?.id === 'plugin-config-boundPresets-B').props.checked);
    }
    actions.save();
    await settle();
    if (expected) assert.deepEqual([...calls[1].ops[0].value], expected);
    assert.equal(state().shell.failed, expected === null);
    assert.equal(state().shell.dirty, expected === null);
  }
});

test('reviewed bindings support explicit re-selection and a second conflict without silent rebase', async () => {
  const calls = [];
  const read = Promise.withResolvers();
  const { actions, state, snapshot, bindings, sync } = setup(request => {
    calls.push(request);
    return request.expectedRevision === snapshot.revision ? { ok: true }
      : { ok: false, error: { code: 'async-tools/settings-conflict', details: { revision: snapshot.revision } } };
  }, () => read.promise);
  snapshot.value.settings.boundPresets = ['A'];
  sync();
  actions.edit('boundPresets', '["A","C"]');
  snapshot.value.settings.boundPresets = [];
  snapshot.revision = 2;
  sync();
  actions.save();
  await settle();
  assert.equal(state().shell.writable, false);
  read.resolve();
  await settle();
  assert.equal(state().fields.boundPresets.text, '["C"]');
  assert.equal(state().shell.writable, true);
  const input = bindings().find(n => n?.props?.id === 'plugin-config-boundPresets-A').props;
  assert.equal(input.checked, false);
  input.onChange({ target: { checked: true } });
  snapshot.value.settings.boundPresets = ['B'];
  snapshot.revision = 3;
  sync();
  actions.save();
  await settle();
  assert.equal(calls[1].expectedRevision, 2);
  assert.deepEqual([...calls[1].ops[0].value], ['C', 'A']);
  assert.equal(state().shell.failed, true);
  assert.equal(state().fields.boundPresets.text, '["B","C","A"]');
  actions.save();
  await settle();
  assert.equal(calls[2].expectedRevision, 3);
  assert.deepEqual([...calls[2].ops[0].value], ['B', 'C', 'A']);
});

test('same-file readback alone cannot confirm removal without matching proof, version and preview', async () => {
  for (const failure of ['missing', 'stale', 'unchanged', 'different', 'unconfirmed']) {
    const { actions, state, data, remote } = setup(undefined, undefined, ({ data }) => {
      data.fields = [{ path: ['settings', 'jobKind'], source: 'profile', custom: true, canUnset: true }];
    });
    const predicted = { ...data, user: { jobKind: 'earlier' }, settings: { ...data.settings, jobKind: 'earlier' } };
    remote.preview = () => structuredClone(predicted);
    remote.save = () => ({ ...structuredClone(predicted), confirmed: failure !== 'unconfirmed',
      layerVersion: failure === 'unchanged' ? data.layerVersion : 'v2',
      removedOverrideFrom: failure === 'missing' ? undefined : failure === 'stale' ? 'old' : data.layerVersion,
      user: { jobKind: failure === 'different' ? 'unexpected' : 'earlier' } });
    actions.resetField('jobKind');
    await settle();
    await actions.save();
    assert.equal(state().saveFeedback.outcome, 'unconfirmed', failure);
    assert.equal(state().shell.dirty, true);
  }
});

test('only a fresh user layer confirms a remaining custom value after clear', async () => {
  for (const source of ['default', 'profile', 'home']) {
    const { actions, state, data, remote } = setup(undefined, undefined, ({ data }) => {
      data.writeLayer = data.sources.jobKind = 'home';
    });
    remote.save = () => ({ ok: true, value: { ...data, layerVersion: 'v2', sources: { jobKind: source },
      user: source === 'default' ? {} : { jobKind: 'same' }, settings: { ...data.settings, jobKind: 'same' } } });
    actions.resetField('jobKind');
    await settle();
    await actions.save();
    if (source === 'home') {
      assert.equal(state().saveFeedback.outcome, 'unconfirmed');
      assert.equal(state().shell.dirty, true);
    } else {
      assert.equal(state().saveFeedback.stillCustom.includes('jobKind'), source === 'profile');
      assert.equal(state().shell.dirty, false);
    }
  }
});

test('read-only repair locations, original diagnostics, override and unconfirmed feedback', () => {
  const { api, window } = setup();
  const label = api.saveFailureLabel;
  const state = { saveFeedback: { outcome: 'rejected', errorMessage: 'profile.yaml' }, runtime: { status: 'error' } };
  for (const copy of Object.values(api.DICTIONARIES)) {
    const t = key => copy[key];
    state.saveFeedback = { outcome: 'rejected', errorMessage: 'profile.yaml' };
    assert.equal(label(t, state), copy.saveFailed);
    state.saveFeedback.errorMessage = 'Configuration for "async-tools-host" is overridden by a home patch or command-line overlay';
    assert.ok(label(t, state).includes(copy.overriddenByConfig));
    state.saveFeedback.outcome = 'unconfirmed';
    assert.equal(label(t, state), copy.saveUnconfirmedUnknown);
    window.navigator.onLine = false;
    assert.equal(label(t, state), copy.saveUnconfirmedOffline);
    window.navigator.onLine = true;
    for (const fixLocations of [undefined, { profilePatch: 'profile.yaml' }, { homePatch: 'home.yaml', profilePatch: 'profile.yaml' }]) {
      const runtime = { status: 'ready', degraded: 'startup', settings: {}, fixLocations };
      const note = JSON.stringify(api.makeRuntimeDegradedNoteNode(t, runtime, false, true, []));
      assert.ok(note.includes(copy.degradedReadOnly) && note.includes(copy.repairUnknown));
      assert.doesNotMatch(note, /\.yaml/);
      assert.ok(!JSON.stringify(api.makeRuntimeDegradedNoteNode(t, runtime, true, true, [])).includes(copy.repairUnknown));
    }
  }
});

test('rejected saves keep the technical error out of the red box and explain the next step', async () => {
  for (const [code, message, nextLine] of [
    ['async-tools/settings-save-failed', 'Settings: save-failed', 'saveFailure.notWritten'],
    ['async-tools/settings-conflict', 'Settings were changed elsewhere', 'saveFailure.changed'],
    ['async-tools/settings-overridden', 'Configuration for "async-tools-host" is overridden by a home patch or command-line overlay', 'overriddenByConfig'],
  ]) {
    const { api, state, actions } = setup(async () => ({ ok: false, error: { code, message } }));
    actions.edit('jobKind', 'changed');
    await settle();
    await actions.save();
    const t = key => api.DICTIONARIES.en[key] ?? key;
    const node = api.makeSaveFailureNode(t, state());
    const text = visibleTextOf(node);
    assert.match(text, new RegExp(api.DICTIONARIES.en.saveFailed.slice(0, 20)));
    assert.ok(text.includes(t(nextLine)), code);
    assert.doesNotMatch(text, new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const why = elementsOf(node).find(element => element.type === api.WhyDetails);
    assert.ok(why, code);
    assert.ok(why.props.lines.includes(code));
    assert.ok(why.props.lines.includes(message));
  }
});

test('the save bar appears only for edits or errors and carries no duplicate failure label', () => {
  const { api } = setup();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const clean = api.makeSaveBar({ t, dirty: false, invalid: false, blocking: [],
    saving: false, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  assert.equal(clean, null);
  const dirty = api.makeSaveBar({ t, dirty: true, invalid: false, blocking: [],
    saving: false, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  const dirtyText = visibleTextOf(dirty);
  assert.ok(dirtyText.includes(t('group.unsaved')));
  assert.ok(dirtyText.includes(t('saveArea.leaveDiscards')));
  assert.ok(elementsOf(dirty).some(node => node.type === 'button' && visibleTextOf(node) === t('saveArea.discard')));
  assert.ok(elementsOf(dirty).some(node => node.type === 'button' && visibleTextOf(node) === t('save')));
  assert.equal(dirtyText.includes(t('saveFailed')), false);
  const invalid = api.makeSaveBar({ t, dirty: true, invalid: true,
    blocking: [{ key: 'minWaitMs', label: t('minWaitMs'), reason: t('invalidNumber') }],
    saving: false, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  assert.ok(visibleTextOf(invalid).includes(t('saveArea.fixFirst')));
  const save = elementsOf(invalid).find(node => node.type === 'button' && visibleTextOf(node) === t('save'));
  assert.equal(save.props.disabled, true);
  const saving = api.makeSaveBar({ t, dirty: true, invalid: false, blocking: [],
    saving: true, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  assert.ok(elementsOf(saving).some(node => node.type === 'button' && visibleTextOf(node) === t('saving')));
});

test('SET-02: pending preview disables saving without a validation error and recovers when preview settles', async () => {
  const { api, actions, state, remote } = setup();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const pending = api.makeSaveBar({ t, dirty: true, invalid: false, pendingPreview: true,
    blocking: [], saving: false, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  assert.ok(pending);
  assert.match(visibleTextOf(pending), new RegExp(t('group.unsaved')));
  assert.equal(visibleTextOf(pending).includes(t('saveArea.fixFirst')), false);
  assert.equal(elementsOf(pending).some(node => node.type === 'button' && node.props?.className === 'ats-save-bar-go'), false);
  assert.equal(elementsOf(pending).find(node => node.type === 'button' && visibleTextOf(node) === t('save')).props.disabled, true);
  assert.equal(api.makeSaveBar({ t, dirty: false, invalid: false, pendingPreview: true,
    blocking: [], saving: false, onSave() {}, onDiscard() {}, onGoToFirst() {} }), null,
  'pending preview alone does not render the save bar');

  let release;
  remote.preview = () => new Promise(resolve => { release = resolve; });
  actions.resetField('jobKind');
  assert.equal(state().shell.dirty, true);
  assert.equal(state().previewPending, true);
  assert.equal(state().shell.pendingPreview, true);
  assert.equal(state().shell.validationInvalid, false);
  assert.equal(state().shell.invalid, true);
  const projected = api.makeSaveBar({ t, dirty: true, invalid: state().shell.validationInvalid,
    pendingPreview: state().shell.pendingPreview, blocking: [], saving: false,
    writable: state().hostWritable, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  assert.ok(projected);
  assert.match(visibleTextOf(projected), new RegExp(t('group.unsaved')));
  assert.equal(visibleTextOf(projected).includes(t('saveArea.fixFirst')), false);
  assert.equal(elementsOf(projected).find(node => node.type === 'button' && visibleTextOf(node) === t('save')).props.disabled, true);
  const shell = api.SettingsShell({ available: true, writable: true, labels: {},
    onSave() {}, onDiscard() {}, children: ['content', projected] });
  assert.match(visibleTextOf(shell), new RegExp(t('group.unsaved')));
  assert.equal(visibleTextOf(shell).includes(t('saveArea.fixFirst')), false);
  assert.equal(elementsOf(shell).some(node => node.type === 'button' && node.props?.className === 'ats-save-bar-go'), false);

  release({ ok: true, value: remote.state().value });
  await settle();
  assert.equal(state().shell.pendingPreview, false);
  assert.equal(state().shell.validationInvalid, false);
  assert.equal(state().shell.invalid, false);
  const ready = api.makeSaveBar({ t, dirty: true, invalid: state().shell.validationInvalid,
    pendingPreview: state().shell.pendingPreview, blocking: [], saving: false,
    writable: state().hostWritable, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  const readySave = elementsOf(ready).find(node => node.type === 'button' && visibleTextOf(node) === t('save'));
  assert.equal(readySave.props.disabled, false, 'a successful preview with no validation error re-enables saving');
});

test('an unconfirmed save says whether the page is offline or the result is unknown', async () => {
  const { api, state, actions, window } = setup(async () => ({ ok: false, error: { code: 'gateway/offline', message: 'socket closed' } }));
  window.navigator.onLine = false;
  actions.edit('jobKind', 'changed');
  await settle();
  await actions.save();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const text = visibleTextOf(api.makeSaveFailureNode(t, state()));
  assert.equal(text, api.DICTIONARIES.en.saveUnconfirmedOffline);
  assert.doesNotMatch(text, /socket closed/);
});

test('field-level save errors keep the why entry collapsed and show no repair locations', async () => {
  const { api, state, actions, react } = setup(async () => ({ ok: false, error: {
    code: 'async-tools/settings-invalid',
    message: 'technical detail',
    issues: [{ key: 'jobKind', kind: 'invalid', source: 'profile' }],
  } }));
  actions.edit('jobKind', 'changed');
  await settle();
  await actions.save();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const node = api.makeSaveFailureNode(t, state());
  assert.equal(elementsOf(node).some(element => element.props?.className === 'ats-group-note'
    && element.children?.some?.(child => child?.type === 'code')), false);
  const why = elementsOf(node).find(element => element.type === api.WhyDetails);
  assert.ok(why, 'the why entry holds the error code and original message');
  assert.equal(why.props.lines.join('|'), 'async-tools/settings-invalid|technical detail');
  react.resetHooks();
  react.begin();
  const whyTree = api.WhyDetails(why.props);
  assert.equal(whyTree.children[0].props['aria-expanded'], false);
  assert.equal(whyTree.children[1].props.hidden, true);
  assert.doesNotMatch(visibleTextOf(node), /technical detail/);
  assert.match(visibleTextOf(node), new RegExp(api.DICTIONARIES.en.saveFailed.slice(0, 20)));
});

test('overridden saves show the approved next step and hide raw location keys', async () => {
  const { api, state, actions } = setup(async () => ({ ok: false, error: {
    code: 'async-tools/settings-overridden',
    message: 'Configuration for "async-tools-host" is overridden by a home patch or command-line overlay',
  } }), undefined, ({ data }) => {
    data.fixLocations = { profilePatch: 'profile.yaml', homePatch: 'home.yaml', cliPatches: ['--patch=cli.yaml'] };
  });
  actions.edit('jobKind', 'changed');
  await settle();
  await actions.save();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const node = api.makeSaveFailureNode(t, state());
  const text = visibleTextOf(node);
  assert.ok(text.includes(api.DICTIONARIES.en.overriddenByConfig));
  assert.ok(text.includes(`${api.DICTIONARIES.en['split.file'].replace('{位置}', 'profile.yaml')}`));
  assert.doesNotMatch(text, /profilePatch|homePatch|cliPatches/);
});

test('save failure keeps summary, why entry and repair locations in a fixed order', async () => {
  const { api, state } = setup();
  const snapshot = { ...state(), hostWritable: true,
    shell: { ...state().shell, failed: true },
    fixLocations: { profilePatch: 'profile.yaml' },
    saveFeedback: { outcome: 'rejected', code: 'async-tools/settings-conflict', errorMessage: 'Settings were changed elsewhere' } };
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const node = api.makeSaveFailureNode(t, snapshot);
  const kinds = node.children.flat(Infinity).map(child => child?.type === api.WhyDetails ? 'why'
    : child?.props?.className === 'ats-group-note' ? 'note' : child?.type);
  assert.equal(kinds.join(','), 'note,note,why,note');
  assert.ok(visibleTextOf(node.children).includes(api.DICTIONARIES.en.saveFailed));
  assert.ok(visibleTextOf(node.children).includes(api.DICTIONARIES.en['saveFailure.changed']));
  assert.doesNotMatch(visibleTextOf(node.children), /Settings were changed elsewhere/);
});

test('an empty diagnosis renders no empty why entry', () => {
  const { api } = setup();
  const snapshot = { shell: { failed: true }, saveFeedback: { outcome: 'rejected' }, hostWritable: true, fixLocations: null };
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const node = api.makeSaveFailureNode(t, snapshot);
  assert.ok(node);
  assert.equal(elementsOf(node).some(element => element.type === api.WhyDetails), false);
  assert.equal(elementsOf(node).some(element => element.type === 'button'), false);
  assert.ok(visibleTextOf(node).includes(api.DICTIONARIES.en.saveFailed));
});

test('preset catalog failures and broken presets hide raw diagnostics behind one controlled entry', () => {
  const { api, state, card, react } = setup(undefined, undefined, ({ data }) => {
    data.settings.boundPresets = ['A'];
    data.user.boundPresets = ['A'];
    data.sources.boundPresets = 'profile';
  });
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const failed = api.PresetBindingBlock({
    state: state(), model: card.model,
    catalog: { store: { getSnapshot: () => ({ status: 'error',
      error: 'client api: agentPresets/list failed: Failed to fetch' }) } },
    t,
  });
  const failedText = visibleTextOf(failed);
  assert.ok(failedText.includes(api.DICTIONARIES.en['preset.failed']));
  assert.ok(failedText.includes(api.DICTIONARIES.en['preset.retry']));
  assert.doesNotMatch(failedText, /client api:/);
  const failedWhy = elementsOf(failed).find(element => element.type === api.WhyDetails);
  assert.ok(failedWhy);
  assert.ok(failedWhy.props.lines.some(line => line.includes('client api: agentPresets/list failed: Failed to fetch')));
  react.begin();
  const whyTree = api.WhyDetails(failedWhy.props);
  const failedButton = whyTree.children[0];
  const failedRegion = whyTree.children[1];
  assert.equal(failedButton.props['aria-expanded'], false);
  assert.equal(failedButton.props['aria-controls'], failedRegion.props.id);
  assert.equal(failedRegion.props.role, 'region');
  assert.equal(failedRegion.props.hidden, true);
  assert.equal(failedButton.children[0], api.DICTIONARIES.en['preset.viewDetails']);

  const ready = api.PresetBindingBlock({
    state: state(), model: card.model,
    catalog: { store: { getSnapshot: () => ({ status: 'ready', items: [{ id: 'A', broken: 'load failed' }] }) } },
    t,
  });
  const readyText = visibleTextOf(ready);
  assert.ok(readyText.includes(api.DICTIONARIES.en['preset.broken']));
  const brokenDetails = elementsOf(ready).find(element => typeof element.type === 'function'
    && element.props?.reason === 'load failed');
  assert.ok(brokenDetails);
  react.resetHooks();
  react.begin();
  const brokenTree = brokenDetails.type(brokenDetails.props);
  const brokenWhy = brokenTree.children.find(child => child?.type === api.WhyDetails);
  assert.ok(brokenWhy);
  assert.ok(brokenWhy.props.lines.some(line => line.includes('load failed')));
  react.begin();
  const brokenWhyTree = api.WhyDetails(brokenWhy.props);
  const brokenButton = brokenWhyTree.children[0];
  const brokenRegion = brokenWhyTree.children[1];
  assert.equal(brokenButton.props['aria-expanded'], false);
  assert.ok(brokenButton.props['aria-controls']);
  assert.equal(brokenButton.props['aria-controls'], brokenRegion.props.id);
  assert.equal(brokenRegion.props.role, 'region');
});

test('a pathless guidance issue keeps the technical string out of the block and folds the raw value', () => {
  const raw = { mode: 'all', presets: { example: { mode: 'custom', guidance: { focusLongResults: true } } }, unknown: new Array(12).fill(0) };
  const { api, react, renderCard } = setup(undefined, undefined, ({ data }) => {
    data.issues = [{ key: 'guidanceAndTools', kind: 'shape', raw, rawReadable: true, message: 'must be an object' }];
  });
  const card = renderCard('zh');
  const blockElement = elementsOf(card).find(element => typeof element.type === 'function'
    && element.type.name === 'TokenGuidanceBlock');
  assert.ok(blockElement);
  react.resetHooks();
  react.begin();
  const block = blockElement.type(blockElement.props);
  const blockText = visibleTextOf(block);
  assert.ok(blockText.includes(api.DICTIONARIES.zh.invalidObject), 'the approved reason replaces the technical path');
  assert.doesNotMatch(blockText, /guidanceAndTools\.presets/);
  assert.doesNotMatch(blockText, /must be an object/);
  assert.doesNotMatch(blockText, /"focusLongResults":true/);
  const fact = elementsOf(block).find(element => element.props?.id === 'plugin-config-guidanceAndTools-fact');
  assert.ok(fact);
  assert.equal(fact.props.className, 'ats-repair-lines ats-field-fact');
  assert.ok(block.props['aria-describedby'].includes(fact.props.id));
  const rawParagraph = elementsOf(block).find(element => element.type === 'p' && element.props?.key === 'raw');
  assert.ok(rawParagraph);
  const folded = elementsOf(rawParagraph).find(element => typeof element.type === 'function'
    && element.type.name === 'FoldReadout');
  assert.ok(folded);
  react.resetHooks();
  react.begin();
  const rawValue = elementsOf(folded.type(folded.props)).find(element => element.props?.className === 'ats-repair-value');
  assert.ok(rawValue);
  assert.equal(visibleTextOf(rawValue).endsWith('…'), true);
  const why = elementsOf(block).find(element => element.type === api.WhyDetails);
  assert.ok(why);
  assert.equal(why.props.lines.join('|'), 'must be an object');
});

test('preset notices are one sentence per line and the draft sentence is its own paragraph', () => {
  const saved = { mode: 'perPreset',
    presets: { A: { mode: 'custom', guidance: { focusLongResults: true } }, B: { mode: 'off', guidance: {} } } };
  const { api, state, actions, card } = setup(undefined, undefined, ({ data }) => {
    data.settings.boundPresets = ['A'];
    data.user.boundPresets = ['A'];
    data.sources.boundPresets = 'profile';
    data.settings.guidanceAndTools = saved;
    data.user.guidanceAndTools = saved;
    data.sources.guidanceAndTools = 'profile';
  });
  const guidanceDraft = { mode: 'perPreset',
    presets: { A: { mode: 'custom', guidance: {} }, B: { mode: 'off', guidance: {} } } };
  state().fields.guidanceAndTools.text = JSON.stringify(guidanceDraft);
  actions.edit('boundPresets', '[]');
  const base = state();
  const custom = { ...base,
    planEntries: { ...base.planEntries, guidanceAndTools: 'set' },
    fields: { ...base.fields,
      guidanceAndTools: { ...base.fields.guidanceAndTools, text: JSON.stringify(guidanceDraft) } } };
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const render = (stateInput, dictionary) => {
    const node = api.PresetBindingBlock({ state: stateInput, model: card.model,
      catalog: { store: { getSnapshot: () => ({ status: 'ready', items: [{ id: 'A' }, { id: 'B' }] }) } },
      t: key => dictionary[key] ?? key });
    const flat = n => Array.isArray(n) ? n.flatMap(flat) : n?.children ? [n, ...flat(n.children)] : [n];
    const text = n => typeof n === 'string' ? n
      : Array.isArray(n) ? n.map(text).join('') : n?.children ? n.children.map(text).join('') : '';
    return { nodes: flat(node), text };
  };
  const view = render(custom, api.DICTIONARIES.en);
  const notes = view.nodes.filter(node => node?.type === 'span' && node.props?.className === 'ats-preset-note');
  assert.ok(notes.length >= 2);
  const texts = notes.map(note => view.text(note));
  assert.ok(texts.includes(t('preset.tokenStop')));
  assert.ok(texts.includes(t('preset.retainEdits')));
  for (const node of view.nodes.filter(item => typeof item === 'string'
    || item?.props?.className === 'ats-preset-note')) {
    assert.equal(view.text(node).includes(t('preset.tokenStop'))
      && view.text(node).includes(t('preset.retainEdits')), false, 'no node joins two notices');
  }
  // 草稿改回已保存形态并重新勾选：生效值不变，显示「重新应用」与第二句。
  const restored = { ...custom,
    effective: { ...custom.effective, boundPresets: [] },
    fields: { ...custom.fields,
      boundPresets: { ...custom.fields.boundPresets, text: '["A"]' },
      guidanceAndTools: { ...custom.fields.guidanceAndTools, text: JSON.stringify(saved) } } };
  const again = render(restored, api.DICTIONARIES.en);
  const againTexts = again.nodes.filter(node => node?.type === 'span' && node.props?.className === 'ats-preset-note')
    .map(note => again.text(note));
  assert.ok(againTexts.includes(t('preset.reapply')));
  assert.ok(againTexts.includes(t('preset.reapplyHint')));
  const summary = view.nodes.find(node => node?.type === 'p'
    && String(node.props?.className).includes('ats-preset-summary'));
  const draft = view.nodes.find(node => node?.type === 'p'
    && String(node.props?.className).includes('ats-preset-draft'));
  assert.ok(summary && draft);
  assert.ok(view.text(summary).includes(t('preset.effectiveList').split('{预设列表}')[0]));
  assert.doesNotMatch(view.text(summary), new RegExp(t('presets.appliesToNone')));
  assert.ok(view.text(draft).includes(t('presets.appliesToNone')));
  assert.ok(String(summary.props.id) !== String(draft.props.id));
  const root = view.nodes.find(node => node?.props?.id === 'plugin-config-boundPresets');
  assert.ok(root.props['aria-describedby'].includes(summary.props.id));
  assert.ok(root.props['aria-describedby'].includes(draft.props.id));
});

test('list copy splits the prefix from the names in both languages', () => {
  const { api, state, card, actions } = setup(undefined, undefined, ({ data }) => {
    data.settings.boundPresets = ['A', 'B'];
    data.user.boundPresets = ['A', 'B'];
    data.sources.boundPresets = 'profile';
  });
  actions.edit('boundPresets', '["A","C"]');
  const flat = n => Array.isArray(n) ? n.flatMap(flat) : n?.children ? [n, ...flat(n.children)] : [n];
  const spacing = text => String(text ?? '');
  for (const [language, dictionary] of Object.entries(api.DICTIONARIES)) {
    const node = api.PresetBindingBlock({ state: state(), model: card.model,
      catalog: { store: { getSnapshot: () => ({ status: 'ready', items: [{ id: 'A' }, { id: 'B' }] }) } },
      t: key => dictionary[key] ?? key });
    const nodes = flat(node);
    const summary = nodes.find(item => item?.props?.className === 'ats-enum-message ats-preset-summary');
    const draft = nodes.find(item => item?.props?.className === 'ats-enum-message ats-preset-draft ats-sec-input');
    const prefixes = nodes.filter(item => item?.props?.className === 'ats-list-prefix');
    const names = nodes.filter(item => item?.props?.className === 'ats-list-names');
    assert.equal(prefixes.length, 2, language);
    assert.equal(names.length, 2, language);
    const effectivePrefix = dictionary['preset.effectiveList'].split('{预设列表}')[0];
    const draftPrefix = dictionary['presets.appliesTo'].split('{预设列表}')[0];
    assert.ok(prefixes.some(item => spacing(item.children?.[0]) === effectivePrefix), language);
    assert.ok(prefixes.some(item => spacing(item.children?.[0]) === draftPrefix), language);
    assert.ok(names.some(item => spacing(item.children?.[0]).includes('A') && spacing(item.children?.[0]).includes('B')));
    assert.ok(summary && draft);
  }
});

test('preset layout uses the two-column grid and the defined checkbox column', () => {
  const { api } = setup();
  assert.match(api.ENUM_CSS, /--ats-check-col:13\.33px/);
  assert.match(api.ENUM_CSS, /\.ats-preset-item\{[^}]*display:grid;grid-template-columns: var\(--ats-check-col\) 1fr/);
  assert.match(api.ENUM_CSS, /\.ats-preset-note\{grid-column: 2/);
  assert.doesNotMatch(api.ENUM_CSS, /\.ats-preset-summary,\.ats-preset-draft,\.ats-preset-status,\.ats-preset-reason\{padding-left:calc\(var\(--ats-check-col\) \+ 8px\)\}/);
  assert.match(api.ENUM_CSS, /\.ats-preset-summary-row\{display:flex/);
  assert.match(api.ENUM_CSS, /\.ats-preset-refresh\{flex:none;border:\.5px solid var\(--dsw-alias-border-l4\)/);
  assert.match(api.ENUM_CSS, /\.ats-guidance-check\{display:grid[^}]*font-weight:400/);
  assert.match(api.ENUM_CSS, /\.ats-saved-note\{text-align:right/);
  assert.match(api.ENUM_CSS, /\[data-plugin-detail="dsh-async-tools"\] \[data-detail-document\] > \[role="region"\]\{max-height:min\(320px,40vh\)\}/);
  assert.match(api.ENUM_CSS, /\.ats-save-bar\{position:sticky;bottom:0/);
  assert.doesNotMatch(api.ENUM_CSS, /\.ats-settings-form\{[^}]*padding-bottom:64px/);
  assert.match(api.ENUM_CSS, /\.ats-settings-content\{padding-bottom:12px\}/);
  assert.match(api.ENUM_CSS, /section\[data-plugin-panel\] div\[data-plugin-body\]:has\(\[data-plugin-detail="dsh-async-tools"\]\)\{padding-bottom:0\}/);
  assert.match(api.ENUM_CSS, /\[data-plugin-detail="dsh-async-tools"\]\{padding-bottom:48px\}/);
  assert.doesNotMatch(api.ENUM_CSS, /\.ats-settings-form > div:last-child > div:last-child/);
});

test('the saved note is right aligned while the still-custom lines remain ordinary notes', () => {
  const { api, react, state, card, renderCard } = setup();
  const snapshot = state();
  snapshot.savedNoteVisible = true;
  snapshot.saveFeedback = { ...snapshot.saveFeedback, outcome: 'saved', stillCustom: ['jobKind'] };
  const originalRef = react.useRef;
  react.useRef = () => ({ current: card });
  const rendered = renderCard('en');
  react.useRef = originalRef;
  const flat = n => Array.isArray(n) ? n.flatMap(flat)
    : n?.children?.length ? [n, ...flat(n.children)]
    : n?.props?.children !== undefined ? [n, ...flat(n.props.children)] : [n];
  const nodes = flat(rendered);
  const saved = nodes.find(node => node?.type === 'p' && node.props?.className === 'ats-saved-note');
  const still = nodes.find(node => node?.type === 'p' && node.props?.key === 'still-custom-jobKind');
  assert.ok(saved && still);
  assert.equal(saved.props.role, 'status');
  assert.equal(still.props.className, 'ats-group-note');
  assert.ok(visibleTextOf(saved).includes(api.DICTIONARIES.en.saved));
  assert.ok(visibleTextOf(still).includes(api.DICTIONARIES.en.stillCustom.split('{名称}')[0]));
});

test('one save-block row per conflict, keeping the left value field', () => {
  const { api, renderCard } = setup(undefined, undefined, ({ data }) => {
    data.settings.minWaitMs = 25000;
    data.settings.maxWaitMs = 24000;
    data.issues = [['minWaitMs', 25000, 'maxWaitMs'], ['maxWaitMs', 24000, 'minWaitMs']]
      .map(([key, raw, peer]) => ({ key, raw, peers: [peer], kind: 'conflict', rawReadable: true, message: 'conflict' }));
  });
  const flat = n => Array.isArray(n) ? n.flatMap(flat)
    : n?.children?.length ? [n, ...flat(n.children)]
    : n?.props?.children !== undefined ? [n, ...flat(n.props.children)] : [n];
  const rows = card => {
    const block = flat(card).find(node => node?.props?.className === 'ats-save-block');
    assert.ok(block);
    return flat(block).filter(node => node?.type === 'li');
  };
  let entries = rows(renderCard('en'));
  assert.equal(entries.length, 1);
  assert.ok(visibleTextOf(entries[0]).startsWith(api.DICTIONARIES.en['minWaitMs']));
  assert.equal(visibleTextOf(entries[0]).includes(api.DICTIONARIES.en['maxWaitMs']), true, 'the sentence names its peer');

  const reverse = setup(undefined, undefined, ({ data }) => {
    data.settings.pollIntervalMs = 35000;
    data.settings.maxWaitMs = 30000;
    data.issues = [['pollIntervalMs', 35000, 'maxWaitMs'], ['maxWaitMs', 30000, 'pollIntervalMs']]
      .map(([key, raw, peer]) => ({ key, raw, peers: [peer], kind: 'conflict', rawReadable: true, message: 'conflict' }));
  });
  entries = rows(reverse.renderCard('en'));
  assert.equal(entries.length, 1);
  assert.ok(visibleTextOf(entries[0]).startsWith(reverse.api.DICTIONARIES.en['pollIntervalMs']));
  assert.equal(visibleTextOf(entries[0]).includes(reverse.api.DICTIONARIES.en['maxWaitMs']), true, 'the sentence names its peer');
});

test('a right-hand conflict keeps the right field’s own range row in the save block', () => {
  // 三个字段同时坏：minYieldMs > defaultYieldMs（冲突），defaultYieldMs 又超过毫秒上限
  // （自身区间原因）。按 CHAIN_PAIRS，defaultYieldMs 是右值；修复前首条冲突会让整行
  // 被去重吞掉，保存区看不到「不能大于 2147483647 毫秒」。
  const { api, renderCard } = setup(undefined, undefined, ({ data }) => {
    data.settings.minYieldMs = 3000000000;
    data.settings.defaultYieldMs = 2500000000;
    data.settings.maxYieldMs = 2000000000;
  });
  const flat = n => Array.isArray(n) ? n.flatMap(flat)
    : n?.children?.length ? [n, ...flat(n.children)]
    : n?.props?.children !== undefined ? [n, ...flat(n.props.children)] : [n];
  const rows = card => {
    const block = flat(card).find(node => node?.props?.className === 'ats-save-block');
    assert.ok(block);
    return flat(block).filter(node => node?.type === 'li').map(visibleTextOf);
  };
  const texts = rows(renderCard('en'));
  assert.equal(texts.length, 2);
  const rangeRow = texts.find(text => text.startsWith(api.DICTIONARIES.en.defaultYieldMs));
  assert.ok(rangeRow, 'the right field keeps a row of its own');
  assert.match(rangeRow, /2147483\.65/);
  assert.equal(rangeRow.includes(api.DICTIONARIES.en.minYieldMs), false,
    'the extra row carries the range reason, not a duplicate conflict sentence');
  const conflictRow = texts.find(text => text.startsWith(api.DICTIONARIES.en.minYieldMs));
  assert.ok(conflictRow, 'the left field keeps the one conflict row for the pair');
  assert.equal(conflictRow.includes(api.DICTIONARIES.en.defaultYieldMs), true);
  assert.equal(texts.some(text => text.startsWith(api.DICTIONARIES.en.maxYieldMs)), false,
    'a pure right-hand conflict stays deduplicated');
});

test('seconds inputs round-trip milliseconds and the readout keeps the approved small-value fallback', () => {
  const { api } = setup();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const filled = value => t('readout.seconds').replace('{数值}', value);
  assert.equal(api.formatSeconds(1e300, t), '');
  assert.equal(api.formatSeconds(2147483647, t), filled('2147483.65'));
  assert.equal(api.formatSeconds(1500, t), filled('1.5'));
  assert.equal(api.formatSeconds(1.5, t), t('readout.subSecond'));
  const spec = api.makeSpecs().find(item => item.field === 'defaultYieldMs');
  assert.equal(spec.format(1500), '1.5');
  assert.equal(spec.format(500), '0.5');
  assert.equal(spec.parse('0.5').kind, 'set');
  assert.equal(spec.parse('0.5').value, 500);
  assert.equal(spec.parse('1.5').value, 1500);
  assert.equal(spec.parse('0'), undefined);
  assert.equal(spec.parse('1e3'), undefined);
  assert.equal(spec.parse('0.0015').value, 2);
  const decimal = api.draftReadout(t, '1.5', api.FIELD_BY_KEY.defaultYieldMs);
  assert.equal(decimal.fill, filled('1.5'));
  assert.equal(decimal.invalid, false);
  const tooLarge = api.draftReadout(t, '1e300', api.FIELD_BY_KEY.defaultYieldMs);
  assert.equal(tooLarge.fill, '—');
  assert.equal(tooLarge.invalid, true);
  const hint = api.composeHint(t, api.FIELD_BY_KEY.defaultYieldMs, 1500, '1.5', true, true);
  const flat = n => Array.isArray(n) ? n.flatMap(flat) : n?.children?.length ? [n, ...flat(n.children)] : [n];
  const effective = flat(hint).find(node => node?.props?.className === 'ats-sec-effective');
  assert.equal(visibleTextOf(effective), t('readout.effective').replace('{值}', filled('1.5')));
});

test('an empty text or number field explains that leaving it blank saves no change in its own paragraph', () => {
  const { api, state, card } = setup();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const flat = n => Array.isArray(n) ? n.flatMap(flat) : n?.children?.length ? [n, ...flat(n.children)] : [n];
  const blankable = api.FIELDS.filter(field => field.options === undefined && field.flag !== true
    && (field.ms === true || field.key === 'maxResultChars'
      || (field.ms !== true && field.binding !== true && field.guidance !== true)));
  const render = (key, planEntries) => {
    const base = state();
    const custom = { ...base, planEntries,
      fields: { ...base.fields, [key]: { ...base.fields[key], text: '', emptyInput: true } } };
    const element = api.fieldNodeOf(custom, card.model, t, api.FIELD_BY_KEY[key]);
    return flat(typeof element.type === 'function' ? element.type(element.props) : element);
  };
  for (const key of blankable.map(field => field.key)) {
    const tree = render(key, {});
    const paragraphs = tree.filter(node => node?.props?.className === 'ats-enum-message');
    const note = paragraphs.find(node => visibleTextOf(node) === t('blankNoChange'));
    assert.ok(note, `${key}: blank note is its own paragraph`);
    const index = paragraphs.indexOf(note);
    assert.ok(index > 0, `${key}: blank note follows the readout paragraph`);
    assert.ok(elementsOf(paragraphs[index - 1]).some(node => node.props?.className === 'ats-sec-effective'),
      `${key}: the preceding paragraph carries the effective readout`);
    assert.equal(visibleTextOf(paragraphs[index - 1]).includes(t('blankNoChange')), false,
      `${key}: the readout paragraph does not absorb the blank note`);
    const control = tree.find(node => node?.props?.id === 'plugin-config-' + key);
    assert.ok(control, `${key}: control exists`);
    assert.ok(control.props['aria-describedby'].split(' ').includes(note.props.id),
      `${key}: the blank note is described by the control`);
  }
  assert.equal(visibleTextOf(render('jobKind', { jobKind: 'unset' })).includes(t('blankNoChange')), false);
});

test('the two dictionaries carry the approved token copy and drop the removed guidance and tool keys', () => {
  const { api } = setup();
  const approved = {
    zh: {
      group: '轻量模型 Token 消耗优化',
      retain: '插件会保留这个预设的自定义设置。',
      retainEdits: '插件会一并保存对这个预设的修改，但这些修改暂不生效。',
      reapply: '保存后，插件会重新应用这个预设上次保存的优化设置。',
      reapplyHint: '你可以先在「轻量模型 Token 消耗优化」中查看或修改。',
      tokenStop: '保存后，插件将不再为该预设注入轻量模型优化指引。',
      clear: '保存后，将恢复「轻量模型 Token 消耗优化」为默认关闭，并清除各预设的自定义条目。',
      clearName: '清除 Token 优化的自定义设置',
      clearConfirm: '确认清除全部自定义设置',
      clearUndo: '撤销清除 Token 优化的自定义设置',
      discard: '放弃'
    },
    en: {
      group: 'Token optimization for lightweight models',
      retain: 'The plugin will keep this preset’s custom settings.',
      retainEdits: 'Your edits will be saved with the other changes but won’t take effect yet.',
      reapply: 'Saving will reapply this preset’s previous optimization settings.',
      reapplyHint: 'Review or change them under Token optimization for lightweight models.',
      tokenStop: 'Saving will stop adding lightweight-model optimization guidance for this preset.',
      clear: 'Saving resets token optimization to Off and clears custom selections for all presets.',
      clearName: 'Clear custom token optimization settings',
      clearConfirm: 'Confirm clearing all custom settings',
      clearUndo: 'Undo clearing custom token optimization settings',
      discard: 'Discard'
    }
  };
  for (const [lang, copy] of Object.entries(approved)) {
    const dict = api.DICTIONARIES[lang];
    assert.equal(dict['group.guidanceAndTools'], copy.group);
    assert.equal(dict['preset.retain'], copy.retain);
    assert.equal(dict['preset.retainEdits'], copy.retainEdits);
    assert.equal(dict['preset.reapply'], copy.reapply);
    assert.equal(dict['preset.reapplyHint'], copy.reapplyHint);
    assert.equal(dict['preset.tokenStop'], copy.tokenStop);
    assert.equal(dict['guidance.clearAllWarning'], copy.clear);
    assert.equal(dict['reset.token'], copy.clearName);
    assert.equal(dict['reset.tokenConfirm'], copy.clearConfirm);
    assert.equal(dict['reset.undoToken'], copy.clearUndo);
    assert.equal(dict['saveArea.discard'], copy.discard);
    for (const removed of ['preset.impact.guidance', 'preset.impact.tools', 'preset.impact.both',
      'guidance.enabled', 'guidance.sub.guidance', 'guidance.sub.tools', 'guidance.tools',
      'reset.mainSwitch', 'reset.allPresets', 'reset.allPresetsConfirm', 'reset.undoAllPresets',
      'invalidPair.defaultWaitMs', 'hint.defaultWaitMs', 'help.defaultWaitMs']) {
      assert.equal(dict[removed], undefined, `${lang} keeps removed key ${removed}`);
    }
    assert.doesNotMatch(JSON.stringify(dict), /工作指引和工具设置|guidance and tool settings/);
    assert.match(dict['defaultYieldMs'], /（秒）|\(s\)/);
    assert.match(dict['askTimeoutMs'], /（秒）|\(s\)/);
  }
});

test('an invalid legacy defaultWaitMs is listed for repair and clears with its own key', async () => {
  const calls = [];
  const { api, actions, state, remote, renderCard } = setup(request => {
    calls.push(request);
    return { ok: true };
  }, undefined, ({ data }) => {
    data.degraded = 'startup';
    data.settings.defaultWaitMs = 0;
    data.user.defaultWaitMs = 0;
    data.sources.defaultWaitMs = 'profile';
    data.issues = [{ key: 'defaultWaitMs', kind: 'range', raw: 0, rawReadable: true,
      message: 'must be a positive number' }];
    data.fields = [{ path: ['settings', 'defaultWaitMs'], source: 'profile', custom: true,
      writeLayer: 'profile', canSet: true, canUnset: true }];
  });
  const t = key => api.DICTIONARIES.en[key] ?? key;
  assert.ok(state().issueByKey.defaultWaitMs, 'the legacy issue stays addressable');
  const direct = api.legacyRepairNodes(state(), t, actions);
  assert.equal(direct.length, 1);
  const repair = elementsOf(renderCard('en')).find(node => node.type === 'section'
    && node.props['aria-label'] === t('defaultWaitMsLegacy'));
  assert.ok(repair);
  const clear = elementsOf(direct).find(node => node.type === 'button'
    && node.props['aria-label'] === t('reset') + t('saveArea.labelSep') + t('defaultWaitMsLegacy'));
  assert.ok(clear);
  assert.equal(state().shell.invalid, false, 'the hidden legacy field does not block unrelated saves');
  remote.preview = request => {
    const value = remote.state().value;
    if (request.ops.some(op => op.op === 'unset' && op.path[1] === 'defaultWaitMs')) {
      delete value.user.defaultWaitMs;
      value.settings.defaultWaitMs = 30000;
      value.sources.defaultWaitMs = 'default';
      value.issues = [];
      value.degraded = 'none';
    }
    return { ok: true, value };
  };
  clear.props.onClick();
  await settle();
  assert.equal(state().planEntries.defaultWaitMs, 'unset');
  assert.deepEqual(structuredClone(state().plan.map(item => item.op)),
    [{ op: 'unset', path: ['settings', 'defaultWaitMs'] }]);
  await actions.save();
  assert.deepEqual(structuredClone(calls[0].ops), [{ op: 'unset', path: ['settings', 'defaultWaitMs'] }]);
});

test('whole-settings damage renders the settingsWhole label, folded raw and matching accessible names', async () => {
  const raw = { enabled: true, boundPresets: ['A'], unknown: new Array(20).fill(0) };
  const { api, primitives, react, renderCard } = setup(undefined, undefined, ({ data }) => {
    data.issues = [{ key: null, kind: 'corrupt', raw, rawReadable: true, message: 'settings must be an object' }];
    data.sources.settings = 'profile';
  });
  const t = key => api.DICTIONARIES.en[key] ?? key;
  // 卡片模型由 useRef 在重渲间保留（与真实 React 一致）；夹具默认每次返回新 ref。
  let refSlots = [], refPos = 0;
  react.useRef = value => {
    const pos = refPos;
    refPos += 1;
    if (!(pos in refSlots)) refSlots[pos] = { current: value };
    return refSlots[pos];
  };
  const render = () => { refPos = 0; react.begin(); return renderCard('en'); };
  const card = render();
  const form = elementsOf(card).find(element => element.type === api.SettingsShell);
  const children = form.children.flat(Infinity);
  assert.equal(api.pathLabel(['settings'], t), api.DICTIONARIES.en.settingsWhole);

  const strong = elementsOf(children).find(element => element.type === 'strong'
    && visibleTextOf(element) === api.DICTIONARIES.en.settingsWhole);
  assert.ok(strong, 'card-level label uses settingsWhole');
  const repair = elementsOf(children).find(element => element.props?.className === 'ats-repair-lines');
  assert.ok(repair);
  const repairText = visibleTextOf(repair);
  assert.doesNotMatch(repairText, /settings must be an object/);
  assert.doesNotMatch(repairText, /(^|[\s:：])settings([\s:：]|$)/);
  const why = elementsOf(repair).find(element => element.type === api.WhyDetails);
  assert.ok(why);
  assert.ok(why.props.lines.includes('settings must be an object'));
  const rawLine = elementsOf(repair).find(element => element.props?.key === 'raw');
  assert.ok(rawLine);
  const folded = rawLine.children.find(child => typeof child?.type === 'function');
  assert.ok(folded);
  assert.ok(folded.props.text.length > 60);
  assert.equal(folded.props.label, api.DICTIONARIES.en['repair.showRaw']);

  const label = api.DICTIONARIES.en.reset + api.DICTIONARIES.en['saveArea.labelSep']
    + api.DICTIONARIES.en.settingsWhole;
  const clear = elementsOf(children).find(element => element.type === 'button'
    && element.props['aria-label'] === label);
  assert.ok(clear, 'card-level clear button names the whole settings row');
  assert.equal(clear.props['aria-pressed'], false);
  // 点击卡级「清除自定义值」必须走整份清除：不抛错、重渲后进入已暂存态（设计 3 E）。
  assert.doesNotThrow(() => clear.props.onClick(), 'the whole-settings clear button must not throw');
  await settle();
  const rerendered = render();
  const undo = elementsOf(rerendered).find(element => element.type === 'button'
    && element.props['aria-label'] === api.DICTIONARIES.en['split.undoName'].replace('{名称}', api.DICTIONARIES.en.settingsWhole));
  assert.equal(visibleTextOf(undo), api.DICTIONARIES.en['split.undo']);
  undo.props.onClick();
  await settle();
  assert.ok(elementsOf(render()).some(element => element.type === 'button' && element.props['aria-label'] === label));
  assert.ok(elementsOf(rerendered).some(element => element.type === 'span'
    && visibleTextOf(element) === api.DICTIONARIES.en.pendingRemoval),
  'the staged root clear is announced');
  const saveItem = elementsOf(children).find(element => element.type === 'li'
    && visibleTextOf(element).startsWith(api.DICTIONARIES.en.settingsWhole));
  assert.ok(saveItem, 'save area names the whole settings row');
});

test('settings errors name accepted values and locate nested errors without blaming the parent object', () => {
  const { api } = setup();
  for (const [lang, copy] of Object.entries(api.DICTIONARIES)) {
    const reason = (key, raw, kind = 'type') => api.issueReasonText(k => copy[k], api.FIELD_BY_KEY[key],
      { kind, raw, rawReadable: true, message: 'technical detail' });
    assert.equal(reason('uiLang', 'x'), lang === 'zh' ? '此设置只接受以下值：auto, zh, en。' : 'This setting accepts only these values: auto, zh, en.');
    assert.equal(reason('agentLang', 'auto'), copy.invalidEnum.replace('{可选值}', 'en, zh'));
    assert.equal(reason('agentManageGoal', 'false'), copy.invalidBoolean);
    assert.equal(reason('subagentProvider', 1), copy.invalidText);
    assert.equal(reason('jobKind', false), copy.invalidNonempty);
    assert.equal(reason('jobKind', '', 'jobKindEmpty'), copy.invalidJobKindEmpty);
    const guidance = raw => reason('guidanceAndTools', raw, 'shape');
    assert.equal(guidance([]), 'guidanceAndTools' + copy['saveArea.labelSep'] + copy.invalidObject);
    assert.equal(guidance({ mode: 'other', presets: {} }),
      'guidanceAndTools.mode' + copy['saveArea.labelSep'] + copy.invalidEnum.replace('{可选值}', 'off, all, perPreset'));
    assert.equal(guidance({ presets: { A: { mode: 'other' } } }),
      'guidanceAndTools.presets["A"].mode' + copy['saveArea.labelSep']
      + copy.invalidEnum.replace('{可选值}', 'off, all, custom'));
    assert.equal(guidance({ presets: { A: { mode: 'custom', guidance: { unknown: true } } } }),
      'guidanceAndTools.presets["A"].guidance.unknown' + copy['saveArea.labelSep']
      + copy.invalidEnum.replace('{可选值}', 'reassessEffort, checkKeyFact, deliverableFirst, verifyBeforeDelivery, reuseVerification, inspectFiles, groupIndependent, focusLongResults, groupPtc, reuseMaterial, recordEvidence, targetedEdits, replyLanguage, stayInScope, delegateClearly, tryDifferentApproach'));
    assert.equal(guidance({ presets: { A: { mode: 'custom', guidance: { stayInScope: 'yes' } } } }),
      'guidanceAndTools.presets["A"].guidance.stayInScope' + copy['saveArea.labelSep'] + copy.invalidBoolean);
    // 旧工具子对象不是本包字段：不校验、不产生诊断。
    assert.equal(api.tokenGuidanceProblem({ presets: { A: { guidance: [], tools: { schedule: 'invalid' } } } },
      k => copy[k]), null);
    assert.equal(api.tokenGuidanceProblem({ enabled: 'not-a-boolean', presets: {} }, k => copy[k]), null);
  }
});

test('SET-03: minWaitMs <= maxWaitMs is enforced in config, budget limits and the client settings page', async () => {
  const config = await import('../lib/config.js');
  const budget = await import('../lib/budget-limits.js');
  assert.ok(config.CHAIN_INEQUALITIES.some(item => item.lower === 'minWaitMs' && item.upper === 'maxWaitMs'));
  assert.ok(budget.CHAIN_INEQUALITIES.some(row => row[0] === 'minWaitMs' && row[1] === 'maxWaitMs'));
  const clean = config.validateSettings({ ...config.DEFAULTS });
  assert.deepEqual(clean, []);
  const bad = config.validateSettings({ ...config.DEFAULTS, minWaitMs: 30000, maxWaitMs: 20000 });
  const relation = bad.find(issue => Array.isArray(issue.path)
    && issue.path[0] === 'minWaitMs' && issue.path[1] === 'maxWaitMs');
  assert.ok(relation, JSON.stringify(bad));
  assert.equal(relation.kind, 'conflict');
  assert.equal(relation.reason, 'must not exceed maxWaitMs');
  const { api, actions, state, remote, card } = setup();
  remote.preview = request => {
    const value = remote.state().value;
    for (const op of request.ops) {
      if (op.op !== 'set' || op.path[0] !== 'settings') continue;
      const path = op.path.slice(1);
      let target = value.settings;
      for (let i = 0; i < path.length - 1; i += 1) target = target[path[i]] ??= {};
      target[path.at(-1)] = op.value;
    }
    return { ok: true, value };
  };
  actions.edit('minWaitMs', '30');
  await settle();
  actions.edit('maxWaitMs', '20');
  await settle();
  assert.equal(state().shell.validationInvalid, true);
  assert.equal(state().shell.invalid, true);
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const field = elementsOf(api.fieldNodeOf(state(), card.model, t, api.FIELD_BY_KEY.minWaitMs))
    .find(node => node.props?.hint !== undefined);
  assert.equal(field.props.invalid, true);
  assert.match(field.props.invalidLabel, /Maximum wait per call/);
  actions.edit('maxWaitMs', '31');
  await settle();
  assert.equal(state().shell.validationInvalid, false);
  assert.equal(state().shell.invalid, false);
});

test('SET-01: a newly checked draft preset accepts mode and guidance edits and saves them with the checked list', async () => {
  const calls = [];
  const modePath = ['settings', 'guidanceAndTools', 'presets', 'C', 'mode'];
  const guidancePath = ['settings', 'guidanceAndTools', 'presets', 'C', 'guidance', 'stayInScope'];
  const { actions, state, data, sync, remote } = setup(request => {
    calls.push(request);
    return { ok: false, error: { code: 'async-tools/settings-save-failed', message: 'probe' } };
  }, undefined, ({ data }) => {
    data.newPreset = { canSet: true, canUnset: false, writeLayer: 'profile' };
    data.fields = [];
    data.settings.guidanceAndTools = { mode: 'perPreset',
      presets: { A: { mode: 'off', guidance: {} }, B: { mode: 'off', guidance: {} } } };
  });
  const applyPreview = request => {
    const value = remote.state().value;
    for (const op of request.ops) {
      if (op.op !== 'set' || op.path[0] !== 'settings') continue;
      const path = op.path.slice(1);
      let target = value.settings;
      for (let i = 0; i < path.length - 1; i += 1) target = target[path[i]] ??= {};
      target[path.at(-1)] = op.value;
    }
    return { ok: true, value };
  };
  remote.preview = applyPreview;
  sync();
  actions.edit('boundPresets', '["A","B","C"]');
  await settle();
  actions.setLeaf(modePath, 'custom');
  await settle();
  actions.setLeaf(guidancePath, true);
  await settle();
  assert.equal(state().fields.guidanceAndTools.invalid, false);
  const draft = JSON.parse(state().fields.guidanceAndTools.text);
  assert.equal(draft.presets.C.mode, 'custom');
  assert.equal(draft.presets.C.guidance.stayInScope, true);
  assert.equal(data.settings.guidanceAndTools.presets.C, undefined, 'the edit stays a draft, not a runtime overwrite');
  await actions.save();
  await settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(structuredClone(calls[0].ops), [
    { op: 'set', path: ['settings', 'boundPresets'], value: ['A', 'B', 'C'] },
    { op: 'set', path: ['settings', 'guidanceAndTools', 'presets', 'C', 'mode'], value: 'custom' },
    { op: 'set', path: ['settings', 'guidanceAndTools', 'presets', 'C', 'guidance', 'stayInScope'], value: true },
  ]);
});

test('SET-01: checking a new preset without setting its mode does not write a preset record', async () => {
  const calls = [];
  const { actions, state, sync } = setup(request => {
    calls.push(request);
    return { ok: false, error: { code: 'async-tools/settings-save-failed', message: 'probe' } };
  }, undefined, ({ data }) => {
    data.newPreset = { canSet: true, canUnset: false, writeLayer: 'profile' };
    data.fields = [];
  });
  sync();
  actions.edit('boundPresets', '["A","B","C"]');
  await settle();
  assert.equal(state().plan.some(item => item.nested), false);
  await actions.save();
  await settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(structuredClone(calls[0].ops),
    [{ op: 'set', path: ['settings', 'boundPresets'], value: ['A', 'B', 'C'] }]);
});

test('SET-02: the save bar is hidden for a clean read-only page, appears for a surviving draft and disables saving', async () => {
  const { api, actions, state, data, sync, renderCard } = setup();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  assert.equal(api.makeSaveBar({ t, dirty: false, invalid: false, blocking: [], saving: false,
    writable: false, onSave() {}, onDiscard() {}, onGoToFirst() {} }), null);
  const cleanInvalid = api.makeSaveBar({ t, dirty: false, invalid: true,
    blocking: [{ key: 'minWaitMs', label: t('minWaitMs'), reason: t('invalidNumber') }],
    saving: false, writable: false, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  assert.ok(cleanInvalid);
  assert.equal(elementsOf(cleanInvalid).find(node => node.type === 'button' && visibleTextOf(node) === t('save')).props.disabled, true);
  const cleanForm = elementsOf(renderCard('en')).find(node => node.type === api.SettingsShell);
  assert.equal(cleanForm.children[1], null);
  actions.edit('jobKind', 'read-only draft');
  await settle();
  data.writable = false;
  sync();
  assert.equal(state().hostWritable, false);
  assert.equal(state().shell.writable, false);
  assert.equal(state().shell.validationInvalid, false);
  assert.equal(state().shell.invalid, true);
  const saveBar = api.makeSaveBar({ t, dirty: true, invalid: state().shell.validationInvalid,
    blocking: [], saving: false, writable: state().hostWritable,
    onSave() {}, onDiscard() {}, onGoToFirst() {} });
  assert.ok(saveBar);
  const save = elementsOf(saveBar).find(node => node.type === 'button' && visibleTextOf(node) === t('save'));
  assert.equal(save.props.disabled, true);
  const shell = api.SettingsShell({ ...cleanForm.props, writable: false, children: ['content', saveBar] });
  assert.equal(shell.props.className, 'ats-settings-shell');
  const [content, bar] = shell.children;
  assert.equal(content.props.className, 'ats-settings-content');
  assert.ok(elementsOf(content).some(node => node.type === 'p' && node.props.className === 'ats-settings-readonly'));
  assert.equal(bar, saveBar);
  const readOnlyClean = renderCard('en');
  const readOnlyForm = elementsOf(readOnlyClean).find(node => node.type === api.SettingsShell);
  assert.equal(readOnlyForm.children[1], null, 'a clean read-only page still has no save bar');
  assert.match(api.ENUM_CSS, /\.ats-save-bar\{position:sticky;bottom:0/);
  assert.match(api.ENUM_CSS, /\.ats-save-bar-slot\{[^}]*width:100%;max-width:960px[^}]*position:sticky;bottom:0;z-index:2\}/);
  assert.match(api.ENUM_CSS, /\.ats-save-bar-slot>\.ats-save-bar\{position:static;bottom:auto;z-index:auto;width:100%;margin:0;box-sizing:border-box\}/);
});

test('polish: numeric readouts are omitted only for clean verifiable same-value inputs', async () => {
  const { api, state, card, actions, data, sync } = setup();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const yieldField = api.FIELD_BY_KEY.defaultYieldMs;
  assert.equal(api.composeHint(t, yieldField, 20000, '20', false, false), t('hint.defaultYieldMs'));
  assert.equal(api.composeHint(t, api.FIELD_BY_KEY.maxResultChars, 12000, '12000', false, false), t('hint.maxResultChars'));
  assert.equal(api.composeHint(t, api.FIELD_BY_KEY.minWaitMs, 20000, '20', false, false), undefined);
  const withDraft = api.composeHint(t, yieldField, 20000, '20', true, true);
  assert.ok(Array.isArray(withDraft));
  assert.match(visibleTextOf(withDraft), /20 s/);
  for (const options of [{ fieldError: true }, { hasPlan: true }, { sourceChanged: true }]) {
    const hint = api.composeHint(t, yieldField, 20000, '20', false, false, options);
    assert.ok(Array.isArray(hint), JSON.stringify(options));
    assert.match(visibleTextOf(hint), /20 s/);
  }
  const unknown = api.composeHint(t, yieldField, undefined, '20', false, true);
  assert.ok(Array.isArray(unknown));
  assert.match(visibleTextOf(unknown), /Unknown|未知/);
  const crossUnit = api.composeHint(t, api.FIELD_BY_KEY.pollIntervalMs, 500, '500', false, false);
  assert.ok(Array.isArray(crossUnit), 'pollIntervalMs keeps its ms-to-s conversion line');
  assert.match(visibleTextOf(crossUnit), new RegExp(api.formatSeconds(500, t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const tree = elementsOf(api.fieldNodeOf(state(), card.model, t, yieldField));
  const fieldShell = tree.find(node => node.type === 'FieldShell' || node.props?.hint !== undefined);
  assert.equal(fieldShell.props.hint, t('hint.defaultYieldMs'));
  actions.edit('defaultYieldMs', '15');
  await settle();
  const dirtyTree = elementsOf(api.fieldNodeOf(state(), card.model, t, yieldField));
  assert.ok(Array.isArray(dirtyTree.find(node => node.props?.hint !== undefined).props.hint));
});

test('polish: custom token entries default empty and per-preset select-all / clear-all batch one preview', async () => {
  const { api, card, state, actions, remote, sync, react, data } = setup(undefined, undefined, ({ data }) => {
    data.newPreset = { canSet: true, canUnset: false, writeLayer: 'profile' };
    data.fields = [];
    data.settings.boundPresets = ['A', 'B'];
    data.settings.guidanceAndTools = { mode: 'perPreset',
      presets: { A: { mode: 'custom', guidance: {} }, B: { mode: 'custom', guidance: {} } } };
  });
  sync();
  let previews = 0;
  const originalPreview = remote.preview;
  remote.preview = request => {
    previews += 1;
    const value = originalPreview(request).value;
    for (const op of request.ops) {
      if (op.op !== 'set' || op.path[0] !== 'settings') continue;
      const path = op.path.slice(1);
      let target = value.settings;
      for (let i = 0; i < path.length - 1; i += 1) target = target[path[i]] ??= {};
      target[path.at(-1)] = op.value;
    }
    return { ok: true, value };
  };
  for (const key of ['guidance.selectAll', 'guidance.clearAll']) {
    assert.equal(api.DICTIONARIES.zh[key], key === 'guidance.selectAll' ? '全选' : '清空');
    assert.equal(api.DICTIONARIES.en[key], key === 'guidance.selectAll' ? 'Select all' : 'Clear all');
  }
  react.begin();
  const tree = api.TokenGuidanceBlock({ state: state(), model: card.model,
    t: key => api.DICTIONARIES.en[key] ?? key,
    catalog: { store: { subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', items: ['A', 'B'].map(id => ({ id })) }) } } });
  const buttons = elementsOf(tree).filter(node => node.type === 'button'
    && (node.props.className?.includes('ats-token-selectall') || node.props.className?.includes('ats-token-clearall')));
  assert.equal(buttons.length, 4, 'both custom presets expose select-all and clear-all');
  const selectA = buttons.find(node => node.props.className.includes('ats-token-selectall'));
  assert.ok(selectA);
  assert.equal(selectA.props.disabled, false);
  selectA.props.onClick();
  await settle();
  assert.equal(previews, 1, 'one preview for the whole batch');
  const draft = JSON.parse(state().fields.guidanceAndTools.text);
  assert.equal(Object.values(draft.presets.A.guidance).filter(Boolean).length, 16);
  assert.equal(state().plan.some(item => item.nested), true);
  const tree2 = api.TokenGuidanceBlock({ state: state(), model: card.model,
    t: key => api.DICTIONARIES.en[key] ?? key,
    catalog: { store: { subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', items: ['A', 'B'].map(id => ({ id })) }) } } });
  const clearA = elementsOf(tree2).filter(node => node.type === 'button'
    && node.props.className?.includes('ats-token-clearall'))
    .find(node => node.props.disabled === false);
  assert.ok(clearA, 'clear-all becomes available once entries are selected');
  const before = previews;
  clearA.props.onClick();
  await settle();
  assert.equal(previews, before, 'removing all nested edits needs no preview');
  const cleared = JSON.parse(state().fields.guidanceAndTools.text);
  assert.equal(Object.values(cleared.presets.A.guidance).filter(Boolean).length, 0);
});

function fakeDomElement(tag, doc) {
  const classes = new Set();
  const attrs = {};
  const element = {
    tagName: String(tag).toUpperCase(), nodeType: 1, ownerDocument: doc, parentNode: null,
    children: [], isConnected: true,
    setAttribute(key, value) { attrs[key] = String(value); },
    getAttribute(key) { return Object.prototype.hasOwnProperty.call(attrs, key) ? attrs[key] : null; },
    hasAttribute(key) { return Object.prototype.hasOwnProperty.call(attrs, key); },
    get className() { return [...classes].join(' '); },
    set className(value) { classes.clear(); for (const item of String(value).split(/\s+/)) if (item) classes.add(item); },
    get lastChild() { return element.children.length ? element.children[element.children.length - 1] : null; },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = element;
      element.children.push(child);
      return child;
    },
    removeChild(child) {
      const index = element.children.indexOf(child);
      if (index >= 0) element.children.splice(index, 1);
      if (child.parentNode === element) child.parentNode = null;
      return child;
    },
    closest(selector) {
      let node = element;
      while (node) {
        if (selector.includes('data-plugin-detail')
          && node.getAttribute('data-plugin-detail') === 'dsh-async-tools') return node;
        if (selector.includes('data-plugin-body') && node.hasAttribute('data-plugin-body')) return node;
        node = node.parentNode;
      }
      return null;
    },
  };
  return element;
}

function fakePortalDom() {
  const doc = { documentElement: null, defaultView: null, createElement(tag) { return fakeDomElement(tag, doc); } };
  doc.documentElement = fakeDomElement('html', doc);
  const body = doc.createElement('div');
  body.setAttribute('data-plugin-body', '');
  const detail = doc.createElement('div');
  detail.setAttribute('data-plugin-detail', 'dsh-async-tools');
  const root = doc.createElement('div');
  root.className = 'ats-settings-shell';
  doc.documentElement.appendChild(body);
  body.appendChild(detail);
  detail.appendChild(root);
  return { doc, body, detail, root };
}

function portalHooks(apiRef, root) {
  const slots = [];
  const effects = [];
  let cursor = 0;
  let pending = [];
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b)
    && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    createElement(type, props, ...children) {
      if (type === 'div' && props?.className === 'ats-settings-shell' && props.ref) props.ref.current = root;
      return { type, props, children };
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], next => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next;
      }];
    },
    useLayoutEffect(fn, deps) { pending.push({ index: cursor++, fn, deps }); },
    useEffect(fn, deps) { pending.push({ index: cursor++, fn, deps }); },
  };
  function render(props) {
    cursor = 0;
    pending = [];
    const node = apiRef().SettingsShell(props);
    for (const item of pending) {
      const previous = effects[item.index];
      if (previous && sameDeps(previous.deps, item.deps)) continue;
      if (typeof previous?.cleanup === 'function') previous.cleanup();
      const cleanup = item.fn();
      effects[item.index] = { deps: item.deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
    }
    return node;
  }
  function unmount() {
    for (const entry of effects) if (typeof entry?.cleanup === 'function') entry.cleanup();
    effects.length = 0;
  }
  return { react, render, unmount };
}

test('SET-02 portal: the save bar lives in a last-child sticky slot of the plugin scroll body', () => {
  const dom = fakePortalDom();
  const observers = [];
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.target = null; this.options = null; this.disconnected = false; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.callback([], this); }
  }
  dom.doc.defaultView = { MutationObserver: FakeMutationObserver };
  let api = null;
  const hooks = portalHooks(() => api, dom.root);
  const created = setup(undefined, undefined, () => {}, {
    react: hooks.react,
    reactDom: { createPortal: (children, container) => ({ __portal: true, children, container }) },
    window: { MutationObserver: FakeMutationObserver },
  });
  api = created.api;
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const makeBar = () => api.makeSaveBar({ t, dirty: true, invalid: false, blocking: [], saving: false,
    onSave() {}, onDiscard() {}, onGoToFirst() {} });
  const shellProps = (bar, extra = {}) => ({ available: true, writable: true,
    labels: { unavailable: 'Unavailable', readOnly: 'Read only' }, onSave() {}, onDiscard() {},
    children: [{ type: 'div', props: { className: 'fields' }, children: ['fields'] }, bar], ...extra });
  const bar = makeBar();
  let node = hooks.render(shellProps(bar));
  node = hooks.render(shellProps(bar));
  assert.equal(dom.body.lastChild.hasAttribute('data-ats-save-bar-slot'), true);
  const slot = dom.body.lastChild;
  assert.equal(slot.className, 'ats-save-bar-slot');
  assert.equal(observers.length, 1);
  assert.equal(observers[0].target, dom.body);
  assert.equal(observers[0].options.childList, true);
  assert.equal(observers[0].disconnected, false);
  assert.equal(node.children[1].__portal, true);
  assert.equal(node.children[1].container, slot);
  assert.equal(node.children[1].children, bar);
  assert.equal(node.children.length, 2, 'portal replaces the inline fallback while active');

  const hosted = dom.doc.createElement('section');
  dom.body.appendChild(hosted);
  assert.notEqual(dom.body.lastChild, slot, 'host appends its own content after the slot');
  observers[0].trigger();
  assert.equal(dom.body.lastChild, slot, 'the slot returns to the last direct child');

  dom.body.removeChild(slot);
  observers[0].trigger();
  assert.equal(slot.parentNode, dom.body);
  assert.equal(dom.body.lastChild, slot, 'a host re-render that removes the slot reconnects it');

  dom.body.removeChild(slot);
  dom.body.appendChild(dom.doc.createElement('aside'));
  observers[0].trigger();
  assert.equal(dom.body.lastChild, slot);

  hooks.unmount();
  assert.equal(slot.parentNode, null);
  assert.equal(observers[0].disconnected, true);
  assert.equal(dom.body.children.some(child => child.hasAttribute?.('data-ats-save-bar-slot')), false);
});

test('SET-02 portal: hiding the bar removes the slot and remounting attaches one slot; exceptions fall back inline', () => {
  const dom = fakePortalDom();
  const observers = [];
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.callback([], this); }
  }
  dom.doc.defaultView = { MutationObserver: FakeMutationObserver };
  let api = null;
  const hooks = portalHooks(() => api, dom.root);
  const created = setup(undefined, undefined, () => {}, {
    react: hooks.react,
    reactDom: { createPortal: (children, container) => ({ __portal: true, children, container }) },
    window: { MutationObserver: FakeMutationObserver },
  });
  api = created.api;
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const bar = api.makeSaveBar({ t, dirty: true, invalid: false, blocking: [], saving: false,
    onSave() {}, onDiscard() {}, onGoToFirst() {} });
  const shellProps = saveBar => ({ available: true, writable: true,
    labels: { unavailable: 'Unavailable', readOnly: 'Read only' }, onSave() {}, onDiscard() {},
    children: [{ type: 'div', props: { className: 'fields' }, children: ['fields'] }, saveBar] });
  let node = hooks.render(shellProps(bar));
  node = hooks.render(shellProps(bar));
  const slot = node.children[1].container;
  assert.equal(slot.parentNode, dom.body);
  assert.equal(dom.body.lastChild, slot);

  node = hooks.render(shellProps(null));
  assert.equal(slot.parentNode, null, 'a clean/hidden bar removes its slot');
  assert.equal(observers[0].disconnected, true);
  assert.equal(dom.body.children.some(child => child.hasAttribute?.('data-ats-save-bar-slot')), false);
  assert.equal(node.children[1], null);

  node = hooks.render(shellProps(bar));
  node = hooks.render(shellProps(bar));
  assert.equal(dom.body.lastChild.hasAttribute('data-ats-save-bar-slot'), true);
  assert.notEqual(dom.body.lastChild, slot);
  assert.equal(observers.length, 2);
  assert.equal(node.children[1].__portal, true);

  const second = fakePortalDom();
  second.doc.defaultView = { MutationObserver: FakeMutationObserver };
  let secondApi = null;
  const throwingHooks = portalHooks(() => secondApi, second.root);
  const throwing = setup(undefined, undefined, () => {}, {
    react: throwingHooks.react,
    reactDom: { createPortal() { throw new Error('portal unavailable'); } },
    window: { MutationObserver: FakeMutationObserver },
  });
  secondApi = throwing.api;
  const throwingBar = secondApi.makeSaveBar({ t: key => secondApi.DICTIONARIES.en[key] ?? key,
    dirty: true, invalid: false, blocking: [], saving: false, onSave() {}, onDiscard() {}, onGoToFirst() {} });
  const throwingProps = { available: true, writable: true, labels: {}, onSave() {}, onDiscard() {},
    children: [{ type: 'div', props: {}, children: [] }, throwingBar] };
  let fallback = null;
  assert.doesNotThrow(() => {
    fallback = throwingHooks.render(throwingProps);
    fallback = throwingHooks.render(throwingProps);
  });
  assert.equal(fallback.children[1], throwingBar, 'a throwing createPortal leaves the inline fallback');
  assert.equal(second.body.children.some(child => child.hasAttribute?.('data-ats-save-bar-slot')), false);
});

test('SET-02 portal: a slot is deduplicated per scroll body and missing/no-portal environments fall back inline', () => {
  const dom = fakePortalDom();
  let api = null;
  const created = setup(undefined, undefined, () => {}, {
    reactDom: { createPortal: () => ({ __portal: true }) },
    window: { MutationObserver: class { observe() {} disconnect() {} } },
  });
  api = created.api;
  const root1 = dom.root;
  const root2 = dom.doc.createElement('div');
  root2.className = 'ats-settings-shell';
  dom.detail.appendChild(root2);
  const binding1 = api.attachSaveBarBinding(root1, {}, () => {});
  assert.ok(binding1);
  assert.equal(dom.body.lastChild, binding1.slot);
  const binding2 = api.attachSaveBarBinding(root2, {}, () => {});
  assert.ok(binding2);
  assert.equal(dom.body.children.filter(child => child.hasAttribute?.('data-ats-save-bar-slot')).length, 1);
  assert.equal(binding1.slot.parentNode, null, 'the previous slot is removed when a second instance takes the body');
  assert.equal(binding2.slot.parentNode, dom.body);
  assert.equal(dom.body.lastChild, binding2.slot);
  api.removeSaveBarBinding(binding1);
  assert.equal(binding2.slot.parentNode, dom.body, 'stale cleanup does not remove the current slot');
  api.removeSaveBarBinding(binding2);
  assert.equal(dom.body.children.some(child => child.hasAttribute?.('data-ats-save-bar-slot')), false);

  const plain = setup();
  const t = key => plain.api.DICTIONARIES.en[key] ?? key;
  const bar = plain.api.makeSaveBar({ t, dirty: true, invalid: false, blocking: [], saving: false,
    onSave() {}, onDiscard() {}, onGoToFirst() {} });
  const fallback = plain.api.SettingsShell({ available: true, writable: true, labels: {},
    onSave() {}, onDiscard() {}, children: ['content', bar] });
  assert.equal(fallback.children[0].props.className, 'ats-settings-content');
  assert.equal(fallback.children[1], bar, 'without DOM or createPortal the bar stays inline at the shell end');
});

test('polish: preset refresh and collapsed ask styles use the approved layout', () => {
  const { api, bindings } = setup();
  const t = key => api.DICTIONARIES.en[key] ?? key;
  const tree = bindings();
  const refresh = tree.find(node => node?.props?.className?.includes('ats-preset-refresh'));
  assert.ok(refresh, 'the lightweight refresh button sits in the preset summary row');
  assert.match(JSON.stringify(refresh.children ?? refresh.props), /refresh|Refresh|重新读取|刷新/i);
  assert.equal(tree.some(node => node?.props?.className === 'ats-preset-summary-row'), true);
  assert.match(api.ENUM_CSS, /\.ats-token-modes\{[^}]*display:inline-flex/);
  assert.match(api.ENUM_CSS, /\.ats-token-mode-on\{/);
  const askCss = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(askCss, /\.ats-ask-collapse\{margin-left:auto\}/);
});

