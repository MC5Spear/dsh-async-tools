/**
 * 实页帮助判据的**纯函数自测**（`verify/r24-judgements.mjs`）。
 *
 * 这些判据只在真实页面上运行；本测试不启动浏览器，只锁定判据本身的分类边界：
 * 组级帮助按钮不得混入字段帮助、字段/组帮助的默认开合与可访问名模板、组帮助
 * 收起后无第二份说明与无副作用（需求 5.5／5.6）。判据写错时先在这里红，
 * 免得实页探针给出假红或假绿。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  judgeGroupHelp,
  judgeGroupHelpInteraction,
  judgeHelpButtons
} from '../verify/r24-judgements.mjs';

const FIELD_KEYS = ['defaultYieldMs', 'maxResultChars', 'boundPresets'];
const fieldButton = (key, extra = {}) => ({
  controls: `plugin-config-${key}-help`,
  type: 'button',
  expanded: false,
  label: `${key}的说明`,
  ...extra
});
const groupButton = (key, expanded, extra = {}) => ({
  controls: `ats-group-${key}-help`,
  type: 'button',
  expanded,
  label: `${key}的说明`,
  ...extra
});

test('judgeHelpButtons：组级帮助按钮不混入字段帮助（默认展开也不判形态不全）', () => {
  const dom = {
    helpButtons: [
      ...FIELD_KEYS.map((key) => fieldButton(key)),
      groupButton('commands', true),
      groupButton('agentContent', false)
    ]
  };
  const verdict = judgeHelpButtons(dom, FIELD_KEYS);
  assert.equal(verdict.ok, true, verdict.detail);
  assert.match(verdict.detail, /组级 2 个另判/);
});

test('judgeHelpButtons：英文可访问名按 help.a11yName 原文（无引号）通过', () => {
  const dom = {
    helpButtons: [fieldButton('defaultYieldMs', { label: 'Help for Default first wait (ms)' })]
  };
  assert.equal(judgeHelpButtons(dom, ['defaultYieldMs']).ok, true);
});

test('judgeHelpButtons：字段缺一个、多一个或初始展开都判失败', () => {
  assert.equal(judgeHelpButtons({ helpButtons: [fieldButton('defaultYieldMs')] }, FIELD_KEYS).ok, false);
  const extraDom = {
    helpButtons: [...FIELD_KEYS.map((key) => fieldButton(key)), fieldButton('unknownField')]
  };
  assert.equal(judgeHelpButtons(extraDom, FIELD_KEYS).ok, false);
  const expandedDom = {
    helpButtons: [fieldButton('defaultYieldMs', { expanded: true })]
  };
  assert.equal(judgeHelpButtons(expandedDom, ['defaultYieldMs']).ok, false);
});

test('judgeGroupHelp：命令与等待组默认展开、内容组默认收起通过', () => {
  const dom = {
    helpButtons: [
      ...FIELD_KEYS.map((key) => fieldButton(key)),
      groupButton('commands', true),
      groupButton('agentContent', false)
    ]
  };
  const expected = [{ key: 'commands', expanded: true }, { key: 'agentContent', expanded: false }];
  assert.equal(judgeGroupHelp(dom, expected).ok, true);
  assert.equal(judgeGroupHelp(dom, [{ key: 'commands', expanded: false }]).ok, false,
    '默认开合与期望不符必须判失败');
  assert.equal(judgeGroupHelp(dom, [
    { key: 'commands', expanded: true }, { key: 'agentContent', expanded: false },
    { key: 'advanced', expanded: false }
  ]).ok, false, '缺少期望的组帮助必须判失败');
  assert.equal(judgeGroupHelp({
    helpButtons: [groupButton('commands', true), groupButton('advanced', false)]
  }, [{ key: 'commands', expanded: true }]).ok, false, '多出组帮助必须判失败');
});

test('judgeGroupHelp：组可访问名同样走模板（不接受裸键名）', () => {
  assert.equal(judgeGroupHelp({
    helpButtons: [groupButton('commands', true, { label: 'commands' })]
  }, [{ key: 'commands', expanded: true }]).ok, false);
});

const goodInteraction = () => ({
  open: { present: true, expanded: true, paragraphs: 3, firstParagraph: '启动命令或工作流时，Agent 会先等一段时间。' },
  closed: { present: false, expanded: false },
  reopened: { present: true },
  groupExpandedBefore: false,
  groupExpandedAfter: false,
  notesAfterClose: 0,
  duplicateTextAfterClose: false,
  saveDisabledBefore: true,
  saveDisabledAfter: true,
  draftBefore: '20000',
  draftAfter: '20000'
});

test('judgeGroupHelpInteraction：默认展开＋独立收起＋无重复＋无副作用通过', () => {
  assert.equal(judgeGroupHelpInteraction(goodInteraction()).ok, true);
});

test('judgeGroupHelpInteraction：开合读数按帮助区映射（收起后按钮仍在也通过）', () => {
  // 实页读数形态：默认展开时 region 在；收起后 region 不在但问号按钮仍在。
  // 探针的 closed.present 必须由 regionPresent 映射而来，不能被按钮存在性污染。
  const reading = goodInteraction();
  reading.open.present = true;
  reading.closed = { present: false, expanded: false, buttonPresent: true };
  assert.equal(judgeGroupHelpInteraction(reading).ok, true);
  // 若把按钮存在性当收起读数（present=true），判据必须红——这正是复审指出的接线错误。
  const misWired = goodInteraction();
  misWired.closed = { present: true, expanded: false, buttonPresent: true };
  assert.equal(judgeGroupHelpInteraction(misWired).ok, false);
});

test('judgeGroupHelpInteraction：收起后帮助区仍显示或残留同组说明都判失败', () => {
  const openAfterClose = goodInteraction();
  openAfterClose.closed = { present: true, expanded: true };
  assert.equal(judgeGroupHelpInteraction(openAfterClose).ok, false);
  const notes = goodInteraction();
  notes.notesAfterClose = 1;
  assert.equal(judgeGroupHelpInteraction(notes).ok, false);
  const sameText = goodInteraction();
  sameText.duplicateTextAfterClose = true;
  assert.equal(judgeGroupHelpInteraction(sameText).ok, false, '收起前帮助正文仍出现在组卡片里必须判失败（同文残留）');
});

test('judgeGroupHelpInteraction：保存/草稿读数缺失（哨兵）时判失败，不当作一致', () => {
  const missingSave = goodInteraction();
  missingSave.saveDisabledBefore = 'missing';
  missingSave.saveDisabledAfter = 'missing';
  assert.equal(judgeGroupHelpInteraction(missingSave).ok, false);
  const missingDraft = goodInteraction();
  missingDraft.draftBefore = null;
  missingDraft.draftAfter = null;
  assert.equal(judgeGroupHelpInteraction(missingDraft).ok, false);
});

test('judgeGroupHelpInteraction：组标题开合、草稿或保存状态被带动都判失败', () => {
  const groupToggled = goodInteraction();
  groupToggled.groupExpandedAfter = true;
  assert.equal(judgeGroupHelpInteraction(groupToggled).ok, false);
  const draftChanged = goodInteraction();
  draftChanged.draftAfter = '21000';
  assert.equal(judgeGroupHelpInteraction(draftChanged).ok, false);
  const saveChanged = goodInteraction();
  saveChanged.saveDisabledAfter = false;
  assert.equal(judgeGroupHelpInteraction(saveChanged).ok, false);
});

test('judgeGroupHelpInteraction：未默认展开、首段是配置键行或不再展开都判失败', () => {
  const notDefault = goodInteraction();
  notDefault.open.expanded = false;
  assert.equal(judgeGroupHelpInteraction(notDefault).ok, false);
  const configKeyFirst = goodInteraction();
  configKeyFirst.open.firstParagraph = '配置键：defaultYieldMs';
  assert.equal(judgeGroupHelpInteraction(configKeyFirst).ok, false);
  const noReopen = goodInteraction();
  noReopen.reopened = { present: false };
  assert.equal(judgeGroupHelpInteraction(noReopen).ok, false);
});
