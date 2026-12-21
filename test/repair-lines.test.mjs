import assert from 'node:assert/strict';
import { setup, test } from './_settings-save-fixture.mjs';
import { GUIDANCE_IDS, guidanceLayers } from '../lib/config.js';

function clientIssue(problem) {
  return {
    path: ['settings', ...problem.path],
    message: problem.reason,
    raw: problem.original,
    rawReadable: true,
    invalidIndices: problem.invalidIndices,
    kind: 'shape',
  };
}

function problemOf(input) {
  const { issues } = guidanceLayers([[undefined, input]]);
  assert.equal(issues.length, 1, JSON.stringify(input));
  return issues[0];
}

function newSetup() {
  const { api, react, state, actions } = setup(() => ({ ok: true }));
  return { api, react, state, actions, t: key => api.DICTIONARIES.en[key] ?? key };
}

function walk(node, visit) {
  if (Array.isArray(node)) { node.forEach(item => walk(item, visit)); return; }
  if (node === null || typeof node !== 'object') return;
  visit(node);
  walk(node.children, visit);
}

// 展开函数组件（含折叠按钮、展开区域）；每次渲染前把 hook 游标归零，
// 点击后的重渲染仍复用同一组 hook 槽——足以模拟一个独立组件的开合。
function mount(node, api, react) {
  react.begin();
  return evaluate(node, api);
}
function evaluate(node, api) {
  if (Array.isArray(node)) return node.map(item => evaluate(item, api));
  if (node === null || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return evaluate(node.type(node.props), api);
  return { ...node, children: evaluate(node.children ?? [], api) };
}
function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node === null || node === undefined || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node !== 'object') return '';
  if (node.props?.hidden === true) return '';
  return textOf(node.children);
}
function findAll(node, predicate) {
  const found = [];
  walk(node, item => { if (predicate(item)) found.push(item); });
  return found;
}

const longGuidance = [...GUIDANCE_IDS, 'bogus', GUIDANCE_IDS[0]];
const guidancePath = ['settings', 'guidanceAndTools', 'presets', 'A', 'guidance'];
const issueAt = (path, original, reason = 'shape') => ({
  path: ['settings', ...path], message: reason, raw: original, rawReadable: true, kind: 'shape'
});

test('nestedReasonKey maps each damaged shape to the approved reason key', () => {
  const cases = [
    [issueAt(['guidanceAndTools', 'mode'], 'other'), 'invalidEnum'],
    [issueAt(['guidanceAndTools', 'presets', 'A', 'mode'], 'other'), 'invalidEnum'],
    [clientIssue(problemOf({ presets: { A: { guidance: 'x' } } })), 'invalidGuidanceShape'],
    [clientIssue(problemOf({ presets: [] })), 'invalidObject'],
    [clientIssue(problemOf({ presets: { A: null } })), 'invalidObject'],
    [clientIssue(problemOf({ presets: { '': { guidance: {} } } })), 'invalidPresetId'],
    [clientIssue(problemOf({ presets: { A: { guidance: longGuidance } } })), 'invalidEnum'],
    [clientIssue(problemOf({ presets: { A: { guidance: [GUIDANCE_IDS[0], GUIDANCE_IDS[0]] } } })), 'invalidGuidanceDuplicate'],
    [clientIssue(problemOf({ presets: { A: { guidance: { bogus: true } } } })), 'invalidEnum'],
  ];
  const { api } = newSetup();
  for (const [issue, expected] of cases) {
    assert.equal(api.nestedReasonKey(issue), expected, JSON.stringify(issue.path));
  }
});

test('nestedReasonKey keeps approved object reasons but returns null for unmatched shapes', () => {
  const { api } = newSetup();
  const foreign = { path: ['settings', 'brandNew', 'leaf'], message: 'totally new reason', raw: 1, rawReadable: true };
  assert.equal(api.nestedReasonKey(foreign), null);
  assert.equal(api.nestedReasonKey({ ...foreign, path: ['settings', 'brandNew'] }), null);
  for (const path of [
    ['settings', 'guidanceAndTools'],
    ['settings', 'guidanceAndTools', 'presets'],
    ['settings', 'guidanceAndTools', 'presets', 'A'],
  ]) {
    assert.equal(api.nestedReasonKey({ ...foreign, path }), 'invalidObject', path.join('.'));
  }
  assert.equal(api.nestedReasonKey({ ...foreign,
    path: ['settings', 'guidanceAndTools', 'presets', 'A', 'mode'] }), 'invalidEnum');
});

test('repairLines shows the real raw diagnostic when no approved reason fits the shape', () => {
  const { api, state, actions, t } = newSetup();
  const foreign = { path: ['settings', 'brandNew', 'leaf'], message: 'totally new reason', raw: 1,
    rawReadable: true, kind: 'shape' };
  const lines = api.repairLines(state(), foreign, foreign.path, 'New setting', t, actions);
  assert.equal(lines[0].props?.key, 'reason');
  assert.equal(lines[0].children[0].type, 'code');
  assert.equal(textOf(lines[0]), 'totally new reason');
  assert.equal(lines.some(line => line.type === api.WhyDetails), false);
});

test('an empty preset ID heading drops the dangling separator and empty parentheses', () => {
  const { api, react, state, actions, t } = newSetup();
  // 该损坏项同时带原始消息与跨层受限策略（source=home、canUnset=false）：修复卡里
  // 既渲染修复行「查看原因」面板，也渲染受限项「为什么」面板（R3-1 的触发形状）。
  const issue = { ...clientIssue(problemOf({ presets: { '': { guidance: {} } } })), source: 'home', canUnset: false };
  assert.equal(api.nestedReasonKey(issue), 'invalidPresetId');
  assert.equal(api.pathLabel(issue.path, t, true), t('group.guidanceAndTools'));
  assert.equal(api.pathLabel(issue.path, t, false), t('group.guidanceAndTools'));
  const nodes = api.repairNodes({ ...state(), nestedIssues: [issue], clientIssues: [] }, t, actions, { items: [] });
  assert.equal(nodes.length, 1);
  const section = nodes[0];
  assert.ok(section);
  assert.equal(section.props['aria-label'], t('group.guidanceAndTools'));
  assert.equal(textOf(section.children[0]), t('group.guidanceAndTools'));
  assert.doesNotMatch(section.props['aria-label'], /·|\(\)/);
  assert.equal(typeof section.props.id, 'string', 'the repair section keeps its jump id');
  // 修复区 section 与其内层控件容器曾共用 pathId(path)（R1）：同一修复区内 id 必须唯一。
  // 同一断言同时覆盖两个「查看原因」面板：修复行与受限项不得共用 id（R3-1）。
  const mounted = mount(section, api, react);
  const ids = [];
  walk(mounted, node => { if (typeof node.props?.id === 'string') ids.push(node.props.id); });
  assert.equal(new Set(ids).size, ids.length, `duplicate ids inside one repair section: ${ids.join(', ')}`);
  assert.equal(ids.includes(section.props.id), true);
  // 两个面板都出现时，各自的按钮必须指向自己的面板（不是只靠 id 去重碰巧成立）。
  const name = t('group.guidanceAndTools');
  const panelButtons = findAll(mounted, node => node.type === 'button'
    && typeof node.props?.['aria-controls'] === 'string');
  assert.equal(panelButtons.length, 2, 'repair and restricted why buttons are both present');
  const repairButton = panelButtons.find(button => button.props['aria-label']
    === t('repair.whyName').replace('{名称}', name));
  const policyButton = panelButtons.find(button => button.props['aria-label']
    === t('split.whyName').replace('{名称}', name));
  assert.ok(repairButton, 'the repair line keeps its own why button');
  assert.ok(policyButton, 'the restricted item keeps its own why button');
  assert.notEqual(repairButton.props['aria-controls'], policyButton.props['aria-controls']);
  const panelOf = button => findAll(mounted, node => node.props?.id === button.props['aria-controls']);
  assert.equal(panelOf(repairButton).length, 1);
  assert.equal(panelOf(policyButton).length, 1);
  assert.equal(panelOf(repairButton)[0].props.role, 'region');
  assert.equal(panelOf(repairButton)[0].props['aria-label'], repairButton.props['aria-label']);
  assert.equal(panelOf(policyButton)[0].props.role, undefined);
});

test('repairLines puts reason, why-details, raw, effective and index facts in order', () => {
  const { api, react, state, actions, t } = newSetup();
  const issue = clientIssue(problemOf({ presets: { A: { guidance: longGuidance } } }));
  const lines = api.repairLines(state(), issue, issue.path, 'Guidance', t, actions);
  const shape = lines.map(line => line.type === api.WhyDetails ? 'why' : line.props?.key);
  assert.equal(shape.join(','), 'reason,why,raw,effective,index-16,index-17');
  assert.equal(lines[0].type, 'p');
  assert.equal(lines[1].type, api.WhyDetails);
  assert.equal(lines[1].props.lines.join('|'), issue.message);
  assert.equal(lines[2].type, 'p');
  assert.equal(lines[3].type, 'p');
  assert.match(textOf(lines[0]), /accepts only these values/);
  assert.doesNotMatch(textOf(lines), new RegExp(issue.message));
});

test('repairLines keeps the raw diagnostic inside a collapsed controlled region', () => {
  const { api, react, state, actions, t } = newSetup();
  const issue = clientIssue(problemOf({ presets: { A: { guidance: { bogus: true } } } }));
  const lines = api.repairLines(state(), issue, issue.path, 'Guidance', t, actions);
  const whyElement = lines.find(line => line.type === api.WhyDetails);
  const mounted = mount(whyElement, api, react);
  const button = findAll(mounted, node => node.type === 'button')[0];
  const region = findAll(mounted, node => node.props?.role === 'region')[0];
  assert.equal(button.props['aria-expanded'], false);
  assert.equal(button.props['aria-controls'], region.props.id);
  assert.equal(region.props.hidden, true);
  assert.equal(textOf(mounted), 'See why');
  assert.ok(whyElement.props.lines.includes(issue.message));

  button.props.onClick();
  const opened = mount(whyElement, api, react);
  const openedButton = findAll(opened, node => node.type === 'button')[0];
  const openedRegion = findAll(opened, node => node.props?.role === 'region')[0];
  assert.equal(openedButton.props['aria-expanded'], true);
  assert.equal(openedRegion.props.hidden, false);
  assert.match(textOf(openedRegion), new RegExp(issue.message));
});

test('long raw and effective values fold at 60 characters and expand to the full text', () => {
  const { api, react, state, actions, t } = newSetup();
  const issue = clientIssue(problemOf({ presets: { A: { guidance: longGuidance } } }));
  const effective = { guidanceAndTools: api.normalizeTokenGuidance({
    mode: 'perPreset', presets: { A: { mode: 'custom', guidance: Object.fromEntries(GUIDANCE_IDS.map(id => [id, true])) } } }) };
  const lines = api.repairLines({ ...state(), effective }, issue, issue.path, 'Guidance', t, actions);
  const rawP = lines.find(line => line.props?.key === 'raw');
  const effectiveP = lines.find(line => line.props?.key === 'effective');
  assert.equal(rawP.type, 'p');
  assert.equal(effectiveP.type, 'p');

  const rawMounted = mount(rawP, api, react);
  const rawValue = findAll(rawMounted, node => node.props?.className === 'ats-repair-value')[0];
  assert.equal(textOf(rawValue).endsWith('…'), true);
  assert.equal(textOf(rawValue).length, 61);
  const rawButton = findAll(rawMounted, node => node.type === 'button'
    && node.props.className === 'ats-enum-reset')[0];
  assert.equal(rawButton.props['aria-expanded'], false);
  assert.equal(rawButton.props['aria-label'], t('repair.showRaw'));
  rawButton.props.onClick();
  const rawOpened = mount(rawP, api, react);
  assert.match(textOf(rawOpened), /"bogus"/);
  assert.doesNotMatch(textOf(rawOpened), /…/);

  const effectiveMounted = (react.resetHooks(), mount(effectiveP, api, react));
  const effectiveValue = findAll(effectiveMounted, node => node.props?.className === 'ats-repair-value')[0];
  assert.equal(textOf(effectiveValue).endsWith('…'), true);
  const effectiveButton = findAll(effectiveMounted, node => node.type === 'button'
    && node.props.className === 'ats-enum-reset')[0];
  assert.equal(effectiveButton.props['aria-label'], t('repair.showEffective'));
  effectiveButton.props.onClick();
  assert.doesNotMatch(textOf(mount(effectiveP, api, react)), /…/);
});

test('whole-settings damage shows invalidObject, folded raw value and no effective line', () => {
  const { api, react, state, actions, t } = newSetup();
  const raw = { enabled: true, guidanceAndTools: { enabled: true, presets: { A: { guidance: {} } } }, unknown: new Array(20).fill(0) };
  const issue = { key: null, kind: 'corrupt', raw, rawReadable: true, message: 'settings must be an object' };
  const lines = api.repairLines(state(), issue, ['settings'], 'All settings', t, actions);
  assert.equal(lines.map(line => line.type === api.WhyDetails ? 'why' : line.props?.key).join(','), 'reason,why,raw');
  assert.equal(lines[0].type, 'p');
  assert.match(textOf(lines[0]), /configuration object/);
  const why = lines.find(line => line.type === api.WhyDetails);
  assert.equal(why.props.lines.join('|'), 'settings must be an object');
  const rawP = lines.find(line => line.props?.key === 'raw');
  const rawMounted = mount(rawP, api, react);
  const rawValue = findAll(rawMounted, node => node.props?.className === 'ats-repair-value')[0];
  assert.equal(textOf(rawValue).endsWith('…'), true);
  assert.equal(textOf(rawValue).length, 61);
  const button = findAll(rawMounted, node => node.type === 'button'
    && node.props.className === 'ats-enum-reset')[0];
  button.props.onClick();
  assert.match(textOf(mount(rawP, api, react)), /"unknown"/);
});
