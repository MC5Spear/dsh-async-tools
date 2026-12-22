import test from 'node:test';
import assert from 'node:assert/strict';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';

const textMod = await import('../lib/text.js');
const { askPatchFromText, t } = textMod;

test('late answer and skipped notices carry number, question, options, choice mode and time', () => {
  const zhAnswer = askPatchFromText('zh', 'ask.lateAnswer', {
    qid: 'q7',
    question: '选择颜色',
    options: '红色：暖色、蓝色：冷色',
    multi: true,
    answer: '已选答案：红色：暖色',
    delay: 63,
  });
  assert.match(zhAnswer, /收到补答 · 问题 q7/);
  assert.match(zhAnswer, /问题：选择颜色/);
  assert.match(zhAnswer, /可选项：\n红色：暖色、蓝色：冷色/);
  assert.match(zhAnswer, /多选/);
  assert.match(zhAnswer, /已选答案：红色：暖色/);
  assert.match(zhAnswer, /提问后 63 秒/);

  const zhSkip = askPatchFromText('zh', 'ask.lateIgnore', {
    qid: 'q8',
    question: '继续吗',
    options: '是：继续、否：停止',
    multi: false,
    delay: 70,
  });
  assert.match(zhSkip, /用户选择不答 · 问题 q8/);
  assert.match(zhSkip, /问题：继续吗/);
  assert.match(zhSkip, /可选项：\n是：继续、否：停止/);
  assert.match(zhSkip, /单选/);
  assert.match(zhSkip, /用户选择不答/);
  assert.doesNotMatch(zhSkip, /已选答案：/);
  assert.match(zhSkip, /提问后 70 秒/);

  const enSkip = askPatchFromText('en', 'ask.lateIgnore', {
    qid: 'q9',
    question: 'Pick one',
    options: 'A: first, B: second',
    multiSelect: 'true',
    delay: 5,
  });
  assert.match(enSkip, /Skipped after time ran out · Question q9/);
  assert.match(enSkip, /Question: Pick one/);
  assert.match(enSkip, /Options:\nA: first, B: second/);
  assert.match(enSkip, /Choose one or more/);
  assert.match(enSkip, /^Skipped$/m);
  assert.doesNotMatch(enSkip, /Skipped by the user/);
  assert.match(enSkip, /5 s after the question was asked/);

  const zhCustom = askPatchFromText('zh', 'ask.lateAnswer', {
    qid: 'q10',
    question: '请说明原因',
    options: '',
    multi: true,
    answer: '自定义回答：临时维护',
    delay: 12,
  });
  assert.match(zhCustom, /问题：请说明原因/);
  assert.doesNotMatch(zhCustom, /可选项：/);
  assert.match(zhCustom, /^多选$/m);
  assert.match(zhCustom, /自定义回答：临时维护/);
  const enCustom = askPatchFromText('en', 'ask.lateAnswer', {
    qid: 'q11',
    question: 'Explain',
    options: '',
    multi: false,
    answer: 'Custom answer: maintenance',
    delay: 3,
  });
  assert.match(enCustom, /^Choose one$/m);
  assert.doesNotMatch(enCustom, /Options:/);
});

test('appendEcho only echoes when enabled and keeps the result within maxResultChars', async () => {
  const { appendEcho } = await import('../lib/jobs-echo.js');
  const { originalEchoTitle, originalOmittedLine, originalNoRoomLine } = await import('../lib/text.js');
  const base = 'result body';
  assert.equal(appendEcho(base, 'command', 'echo hi', { fullCommandEcho: false, maxResultChars: 50 }, 'en'), base);
  const echoed = appendEcho(base, 'command', 'echo hi', { fullCommandEcho: true, maxResultChars: 80 }, 'en');
  assert.equal(echoed, `${base}\n${originalEchoTitle('en', 'command')}\necho hi`);
  const long = 'x'.repeat(100);
  const clipped = appendEcho(base, 'workflow', long, { fullCommandEcho: true, maxResultChars: 60 }, 'zh', 60);
  const title = originalEchoTitle('zh', 'workflow');
  const room = 60 - (base.length + 1) - (title.length + 1);
  const keep = Math.max(0, room - 1);
  const omitted = long.length - keep;
  assert.equal(clipped, `${base}\n${title}\n${long.slice(0, keep)}${originalOmittedLine('zh', omitted)}`);
  assert.ok(clipped.slice(0, clipped.length - originalOmittedLine('zh', omitted).length).length <= 60);
  const noRoom = appendEcho('x'.repeat(60), 'command', 'echo', { fullCommandEcho: true, maxResultChars: 60 }, 'en', 60);
  assert.ok(noRoom.endsWith(`${originalEchoTitle('en', 'command')}\n${originalNoRoomLine('en')}`));
});

test('ask intake rejection uses approved tool-failure copy instead of pending/question labels', () => {
  assert.equal(t('zh', 'ask.rejectQuestionsShape'), '这批问题无法显示。');
  assert.equal(t('en', 'ask.rejectQuestionsShape'), 'These questions couldn’t be shown.');
  assert.equal(t('zh', 'ask.rejectDuplicateOptionLabels', { qid: 'q3' }), '问题 q3 有重复的选项。');
  assert.equal(t('en', 'ask.rejectDuplicateOptionLabels', { qid: 'q3' }), 'Question q3 has duplicate options.');
  assert.equal(t('zh', 'ask.rejectUnknownOption'), '所选项不在题目中，请重新选择。');
  assert.equal(t('en', 'ask.rejectSingleMultiple'), 'Choose only one answer for this question.');
});

test('only unanswered timeout notices explain late answers; reminders identify pending updates', () => {
  for (const lang of ['zh', 'en']) {
    const vars = { qid: 'q5', question: 'Q?' };
    const timeout = t(lang, 'ask.statusTimeout', vars);
    assert.match(timeout, /q5 Q\?/);
    assert.match(timeout, /24 小时|24 hours/);
    const skip = t(lang, 'ask.statusSkip', vars);
    assert.match(skip, /q5 Q\?/);
    assert.doesNotMatch(skip, /24 小时|24 hours/);
  }
  for (const key of ['ask.lateReminder', 'ask.skipReminder', 'ask.statusReminder']) {
    assert.doesNotMatch(t('zh', key), /24 小时/);
    assert.doesNotMatch(t('en', key), /24 hours/);
    assert.doesNotMatch(t('zh', key), /作业结果/);
    assert.doesNotMatch(t('en', key), /Job result/);
  }
  assert.equal(t('zh', 'ask.lateReminderSummary'), '补答正在等待处理');
  assert.equal(t('en', 'ask.lateReminderSummary'), 'A late answer is waiting to be processed');
  assert.equal(t('zh', 'ask.skipSummary'), '用户选择了不答，相关通知正在等待处理');
  assert.equal(t('en', 'ask.skipSummary'), 'A skip notice is waiting to be processed');
  assert.equal(t('zh', 'ask.statusSummary'), '有新的提问通知待查看');
  assert.equal(t('en', 'ask.statusSummary'), 'A question update is waiting to be viewed');
  for (const lang of ['zh', 'en']) {
    for (const [bodyKey, summaryKey] of [
      ['ask.lateReminder', 'ask.lateReminderSummary'],
      ['ask.skipReminder', 'ask.skipSummary'],
      ['ask.statusReminder', 'ask.statusSummary'],
    ]) {
      assert.equal(t(lang, bodyKey), t(lang, summaryKey));
    }
  }
});

const agentMod = await loadOfflineSafe('../lib/agent.js');
const agentHost = await hostTestFor('../lib/agent.js');

agentHost('async_agent row config validates presets/options and rejects malformed values', () => {
  const validate = agentMod.validateAgentToolConfig;
  assert.equal(typeof validate, 'function');
  const source = {
    agentOptions: { provider: 'p', model: 'm', reasoningEffort: 'high', maxTokens: 4096 },
    agentPreset: 'writer',
    allowedAgentPresets: ['writer', 'reviewer'],
  };
  const valid = validate(source);
  assert.deepEqual(valid, {
    agentOptions: { provider: 'p', model: 'm', reasoningEffort: 'high', maxTokens: 4096 },
    agentPreset: 'writer',
    allowedAgentPresets: ['writer', 'reviewer'],
  });
  source.agentOptions.provider = 'changed';
  assert.equal(valid.agentOptions.provider, 'p', 'validated row config must be detached from loader input');
  assert.deepEqual(validate({}), { agentOptions: undefined, agentPreset: undefined, allowedAgentPresets: undefined });

  for (const bad of [
    { agentOptions: { provider: 'p', bogus: true } },
    { agentOptions: { provider: '' } },
    { agentOptions: { maxTokens: 0 } },
    { agentOptions: { maxTokens: 1.5 } },
    { agentOptions: [] },
    { agentPreset: '' },
    { allowedAgentPresets: [] },
    { allowedAgentPresets: ['a', 'a'] },
    { allowedAgentPresets: ['a', 1] },
    { allowedAgentPresets: ['a'], agentPreset: 'b' },
  ]) {
    assert.throws(() => validate(bad), error => error?.code === 'ASYNC_AGENT_CONFIG_INVALID', JSON.stringify(bad));
  }
  assert.deepEqual(validate({ agentOptions: { maxTokens: 8 } }), {
    agentOptions: { maxTokens: 8 },
    agentPreset: undefined,
    allowedAgentPresets: undefined,
  });
});

test('COPY-01 source uses named copy keys and the generated approved tables keep the revised wording', async () => {
  assert.equal(textMod.text, undefined);
  assert.equal(typeof textMod.namedText, 'function');
  const { readFileSync, readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const rootDir = fileURLToPath(new URL('../', import.meta.url));
  const files = (dir, ext) => readdirSync(join(rootDir, dir), { recursive: true })
    .filter(name => String(name).endsWith(ext)).map(name => [dir + '/' + String(name).replaceAll('\\', '/'),
      readFileSync(join(rootDir, dir, String(name)), 'utf8')]);
  for (const [file, source] of [...files('lib', '.js'), ...files('test', '.mjs')]) {
    assert.doesNotMatch(source, /\btext\s*\(\s*[^,]+,\s*['"]5\.[78]\.\d+['"]/, `${file} indexes a numeric copy row`);
    assert.doesNotMatch(source, /\.rows\s*\[/, `${file} indexes table rows numerically`);
    assert.doesNotMatch(source, /\b(copyRow|textRow|rowText)\s*\(/, `${file} uses a numeric copy helper`);
  }
  const { COPY } = await import('../lib/copy-tables.js');
  const named = (section, key) => COPY[section]?.named?.[key];
  assert.match(named('5.7.8', 'record.title').zh, /提问结果：共 \{总题数\} 题，已答 \{已答题数\} 题/);
  assert.match(named('5.7.8', 'record.title').en, /^Question results: \{已答题数\} of \{总题数\} answered$/);
  assert.match(named('5.7.8', 'record.summary').zh, /每道题的实际结果如下（已回答、已跳过或已超时）。/);
  assert.equal(named('5.7.8', 'record.skipped').zh, '已跳过');
  assert.equal(named('5.7.8', 'record.skipped').en, 'Skipped');
  assert.equal(named('5.7.8', 'record.expired').zh, '已超时（未作答）');
  assert.equal(named('5.7.8', 'record.expired').en, 'Timed out (no answer)');
  assert.equal(named('5.7.8', 'record.skipTitle').zh, '用户选择不答 · 问题 {题号}');
  assert.equal(named('5.7.10', 'job.line').en.includes('{作业编号}'), true);
  assert.equal(named('5.7.10', 'job.resultTitle').en.includes('Job result'), true);
  assert.match(textMod.guidanceSentence('en', 'reuseMaterial'), /the current decision/);
});

const settingsMod = await loadOfflineSafe('../lib/settings-state.js');
const settingsHost = await hostTestFor('../lib/settings-state.js');

settingsHost('live diagnostics track repairs and retain the last valid yield chain', async () => {
  const { DEFAULTS, createSettingsState, validateSettings } = await import('../lib/config.js');
  const raw = { ...DEFAULTS, minYieldMs: 40000, defaultYieldMs: 50000, maxYieldMs: 70000, maxResultChars: -1 };
  const settingsState = createSettingsState({ get: () => raw });
  const service = Object.create(settingsMod.SettingsStateService.prototype);
  Object.defineProperty(service, 'ctx', { value: {} });
  service.host = { settingsState };
  assert.equal((await service.state()).degraded, 'startup');
  raw.maxResultChars = 9000;
  assert.equal((await service.state()).degraded, 'none');
  assert.equal(settingsState.read().degraded, false);
  raw.maxResultChars = -2;
  const invalid = await service.state();
  assert.equal(invalid.degraded, 'runtime');
  assert.equal(invalid.issues[0].raw, -2);
  assert.equal(invalid.settings.maxResultChars, 9000);
  Object.assign(raw, { minYieldMs: 90000, defaultYieldMs: 45000, maxYieldMs: 47000, maxResultChars: 8000 });
  const { settings, issues } = await service.state();
  assert.deepEqual([settings.minYieldMs, settings.defaultYieldMs, settings.maxYieldMs], [40000, 50000, 70000]);
  assert.equal(settings.maxResultChars, 8000);
  assert.deepEqual(validateSettings(settings), []);
  assert.equal(issues[0].raw, 90000);
});

const jobsMod = await loadOfflineSafe('../lib/jobs-common.js');
const jobsHost = await hostTestFor('../lib/jobs-common.js');

jobsHost('renderJobRead merges read.result once and enforces maxResultChars', () => {
  const settings = { maxResultChars: 12000 };
  const merged = jobsMod.renderJobRead('en', 'job-1', {
    job: { id: 'job-1', status: 'completed', exitCode: 0 },
    chunks: [{ channel: 'stdout', text: 'partial ' }],
    result: 'FINAL',
  }, settings, { includeStatus: true });
  assert.match(merged.text, /partial/);
  assert.equal(merged.text.split('FINAL').length - 1, 1);

  const independent = jobsMod.renderJobRead('en', 'job-1', {
    job: { id: 'job-1', status: 'completed', exitCode: 0 },
    chunks: [{ channel: 'stdout', text: 'FINAL\n' }],
    result: 'FINAL',
  }, settings, { includeStatus: true });
  assert.equal((independent.text.match(/FINAL/g) ?? []).length, 2, 'independent stream and result may have identical text');

  const capped = jobsMod.renderJobRead('zh', 'job-2', {
    job: { id: 'job-2', status: 'completed', exitCode: 0 },
    chunks: [{ channel: 'stdout', text: 'A'.repeat(80) }],
    result: 'B'.repeat(40),
  }, { maxResultChars: 30 }, { includeStatus: true });
  assert.ok(capped.bodyChars <= 30, 'rendered body must stay inside maxResultChars');
  assert.match(capped.text, /…/);
});
