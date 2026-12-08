#!/usr/bin/env node
/**
 * CFG-STARTUP-RECOVERY-022 的变异核查（设计 8.1：每条锚至少一次对基线或变异的
 * 修前红证据）。
 *
 * 对产品文件逐条注入一处变异，跑对应的受控锚（`--test-name-pattern` 限定到目标
 * 锚），断言该锚确实变红；每条变异结束都原样恢复文件。任何一条没有变红即
 * 退出非零。变异覆盖独立盲审（impl-review-022）第 7 项列出的六处「改坏核心
 * 行为全量不红」与本次新增锚各自守住的防线。
 *
 * 用法（在仓库根、宿主模块树在场时）：
 *   DSAT_HOST_MODULES=<rc.5>/node_modules node tools/cfg-mutations.mjs --log <日志>
 *
 * 受限沙箱可能禁止本进程再派生 node（spawn EPERM，与 T7/T8 同环境类）。此时用
 * 两段式，由外层 shell 在两步之间跑测试：
 *   node tools/cfg-mutations.mjs --count                 # 变异条数
 *   node tools/cfg-mutations.mjs --command <n>           # 该条的测试命令参数（JSON）
 *   node tools/cfg-mutations.mjs --apply <n>             # 写入第 n 条变异（先备份）
 *   <按 --command 的参数跑测试，TAP 写入文件>
 *   node tools/cfg-mutations.mjs --judge <n> --tap <文件> # 判定并追加进日志
 *   node tools/cfg-mutations.mjs --restore                # 原样恢复产品文件
 *   node tools/cfg-mutations.mjs --summary                # 汇总日志里已判定的条目
 *
 * `--check` 只核对每条变异的注入点都能找到，不写任何文件。
 *
 * 这不是产品运行路径：只用于证明「删掉对应防线，锚会抓住」。
 */
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const CLIENT = 'client.js';
const SETTINGS = 'lib/settings.js';
const CONFIG = 'lib/config.js';
const PLANES = 'test/two-planes.test.mjs';
const INDEX = 'test/index.test.mjs';
const CONFIG_TEST = 'test/config.test.mjs';

/**
 * @type {Array<{name: string, file: string, edits: Array<[string, string]>,
 *   tests: string[], pattern: string, expect: string[]}>}
 * `expect` 里每个子串都必须出现在某条 `not ok` 行里（全部变红才算抓住）。
 */
const mutations = [
  {
    name: '启动回退改成逐字段回退、保留合法自定义值',
    file: SETTINGS,
    edits: [[
      '    seedSnapshot(resolveConfig({}));',
      [
        '    const factoryNow = resolveConfig({});',
        '    const keptNow = {};',
        '    for (const keyNow of Object.keys(factoryNow)) {',
        '      const candidateNow = report.settingsRaw !== null && typeof report.settingsRaw === \'object\'',
        '        ? report.settingsRaw[keyNow] : undefined;',
        '      try { keptNow[keyNow] = resolveConfig({ ...factoryNow, [keyNow]: candidateNow })[keyNow]; }',
        '      catch { keptNow[keyNow] = factoryNow[keyNow]; }',
        '    }',
        '    seedSnapshot(keptNow);'
      ].join('\n')
    ]],
    tests: [INDEX, CONFIG_TEST],
    pattern: 'RT-7|整份回退、确有差异的 volatile',
    expect: ['RT-7', '整份回退、确有差异的 volatile']
  },
  {
    name: '删除监听器「启动降级且与基线等值跳过」分支',
    file: SETTINGS,
    edits: [[
      '          if (settingsAtDegradedBaseline(report.settingsRaw)) return raw;\n',
      ''
    ]],
    tests: [CONFIG_TEST],
    pattern: '整份回退、确有差异的 volatile',
    expect: ['整份回退、确有差异的 volatile']
  },
  {
    name: 'homePatch 依赖 patchPath 在场',
    file: SETTINGS,
    edits: [[
      "    if (typeof profileContext.home === 'string' && profileContext.home !== '') {",
      "    if (typeof profileContext.home === 'string' && profileContext.home !== ''\n      && typeof profileContext.patchPath === 'string') {"
    ]],
    tests: [INDEX],
    pattern: 'RT-6b',
    expect: ['RT-6b']
  },
  {
    name: '--patch 后随另一选项时把选项当路径',
    file: SETTINGS,
    edits: [[
      "      if (typeof next !== 'string' || next.startsWith('-')) continue;\n",
      "      if (typeof next !== 'string') continue;\n"
    ]],
    tests: [INDEX],
    pattern: 'RT-6b',
    expect: ['RT-6b']
  },
  {
    name: 'CORRUPT_RAW 超长原值仍嵌入',
    file: CONFIG,
    edits: [[
      "    if (typeof text !== 'string' || text.length > 4096) return null;",
      "    if (typeof text !== 'string') return null;"
    ]],
    tests: [CONFIG_TEST],
    pattern: 'CORRUPT_RAW',
    expect: ['CORRUPT_RAW']
  },
  {
    name: '服务端布尔坏值的 kind 改回 bool',
    file: CONFIG,
    edits: [[
      "      issues.push({ key: boolKey, kind: 'type', raw: v[boolKey], rawReadable: readableOf(v[boolKey]),",
      "      issues.push({ key: boolKey, kind: 'bool', raw: v[boolKey], rawReadable: readableOf(v[boolKey]),"
    ]],
    tests: [CONFIG_TEST],
    pattern: 'resolveSettingsReport',
    expect: ['resolveSettingsReport']
  },
  {
    name: '客户端去掉持久坏值的 aria-invalid',
    file: CLIENT,
    edits: [[
      '      || persistentBlockedOf(state, field.key) || corruptMark,',
      '      || corruptMark,'
    ]],
    tests: [PLANES],
    pattern: 'T22-R1',
    expect: ['T22-R1']
  },
  {
    name: '客户端按 issue 在场而不是下一值合法性标记（不让位草稿）',
    file: CLIENT,
    edits: [[
      '      || persistentBlockedOf(state, field.key) || corruptMark,',
      '      || issue !== undefined || corruptMark,'
    ]],
    tests: [PLANES],
    pattern: 'T22-R1',
    expect: ['T22-R1']
  },
  {
    name: '客户端去掉原值行',
    file: CLIENT,
    edits: [['    needsFix: needsFix,\n', '    needsFix: undefined,\n']],
    tests: [PLANES],
    pattern: 'T22-R1',
    expect: ['T22-R1']
  },
  {
    name: '客户端组标记不看持久坏值',
    file: CLIENT,
    edits: [[
      '    if (persistentBlockedOf(state, key)) invalid = true;',
      '    if (false) invalid = true;'
    ]],
    tests: [PLANES],
    pattern: 'T22-R1',
    expect: ['T22-R1']
  },
  {
    name: '卡片投影不随运行时状态重算（回执到达后原值行滞留）',
    file: CLIENT,
    edits: [[
      '      var offRuntime = runtimeStore.subscribe(invalidate);',
      '      var offRuntime = function () {};'
    ]],
    tests: [PLANES],
    pattern: 'T22-R1',
    expect: ['T22-R1']
  },
  {
    name: '整体损坏不标字段',
    file: CLIENT,
    edits: [[
      '  var corruptMark = corruptFieldMark(state, field.key);',
      '  var corruptMark = false;'
    ]],
    tests: [PLANES],
    pattern: 'T22-R2',
    expect: ['T22-R2']
  },
  {
    name: '开关坏值态滑块位移规则删除',
    file: CLIENT,
    edits: [[
      "  + \".ats-switch[aria-invalid='true'] .ats-switch-thumb{transform:translate(8px)}\"\n",
      ''
    ]],
    tests: [PLANES],
    pattern: 'T22-R3',
    expect: ['T22-R3']
  },
  {
    name: 'clientIssues 去掉 jobKindEmpty',
    file: CLIENT,
    edits: [[
      '  if (value.jobKind === "") {\n    issues.push({ key: "jobKind", kind: "jobKindEmpty", raw: "", rawReadable: true });\n  }\n',
      ''
    ]],
    tests: [PLANES],
    pattern: 'T22-G',
    expect: ['T22-G']
  },
  {
    name: 'clientIssues 布尔坏值的 kind 改回 bool',
    file: CLIENT,
    edits: [[
      '      issues.push({ key: field.key, kind: "type", raw: value[field.key], rawReadable: readable(value[field.key]) });',
      '      issues.push({ key: field.key, kind: "bool", raw: value[field.key], rawReadable: readable(value[field.key]) });'
    ]],
    tests: [PLANES],
    pattern: 'T22-G',
    expect: ['T22-G']
  },
  {
    name: 'makeSaveFailureNode 恒不渲染',
    file: CLIENT,
    edits: [[
      'function makeSaveFailureNode(t, state) {\n',
      'function makeSaveFailureNode(t, state) {\n  return null;\n'
    ]],
    tests: [PLANES],
    pattern: 'T22-R6',
    expect: ['T22-R6']
  },
  {
    name: 'validFixLocations 整体坏形状归入就绪',
    file: CLIENT,
    edits: [[
      '    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;',
      '    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;'
    ]],
    tests: [PLANES],
    pattern: 'T22-S1',
    expect: ['T22-S1']
  },
  {
    name: 'validFixLocations 项内坏形状放行',
    file: CLIENT,
    edits: [[
      '      if (typeof path !== "string" || path === "") return false;',
      '      if (typeof path !== "string" || path === "") continue;'
    ]],
    tests: [PLANES],
    pattern: 'T22-S1',
    expect: ['T22-S1']
  },
  {
    name: 'noteOutcome 在后续不带错误的结局保留旧错误',
    file: CLIENT,
    edits: [[
      '      } else {\n        feedback.errorMessage = undefined;\n        feedback.errorIssues = undefined;\n      }\n',
      '      } else {\n        /* mutation: 保留旧错误 */\n      }\n'
    ]],
    tests: [PLANES],
    pattern: 'T22-S2',
    expect: ['T22-S2']
  },
  {
    name: '页面侧检测把 null 字段值判成坏值',
    file: CLIENT,
    edits: [['    if (valueLayer[vk] === null) continue;\n', '']],
    tests: [PLANES],
    pattern: 'T22-S4',
    expect: ['T22-S4']
  },
  {
    name: '去掉两侧判据的控制台取证行',
    file: CLIENT,
    edits: [[
      '      noteIssueSourceMismatch(runtime.issues, pageIssuesOf(rawValueLayer, valueLayer));\n',
      ''
    ]],
    tests: [PLANES],
    pattern: 'T22-S4',
    expect: ['T22-S4']
  }
];

const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv[at + 1];
};
const backupOf = (file) => `${file}.cfg-mutations-orig`;

function apply(mutation) {
  let text = readFileSync(mutation.file, 'utf8');
  for (const [find, replace] of mutation.edits) {
    const count = text.split(find).length - 1;
    if (count !== 1) throw new Error(`${mutation.name}：注入点应恰有一处，实际 ${count}（${mutation.file}）`);
    text = text.replace(find, () => replace);
  }
  return text;
}

function testArgs(mutation) {
  return [
    '--import', './tools/_host-hooks.mjs', '--test', '--test-isolation=none',
    `--test-name-pattern=${mutation.pattern}`, ...mutation.tests
  ];
}

function judge(mutation, tapText) {
  const red = tapText.split(/\r?\n/)
    .filter((line) => /^not ok /.test(line))
    .map((line) => line.trim());
  const missing = mutation.expect.filter((needle) => !red.some((line) => line.includes(needle)));
  return { red, missing, caught: missing.length === 0 };
}

if (argv.includes('--check')) {
  for (const mutation of mutations) apply(mutation);
  console.log(`注入点核对：${mutations.length}/${mutations.length} 各恰一处`);
  process.exit(0);
}
if (argv.includes('--count')) {
  console.log(String(mutations.length));
  process.exit(0);
}
if (argv.includes('--list')) {
  for (const [index, mutation] of mutations.entries()) {
    console.log(`${index} [${mutation.file}] ${mutation.expect.join('∧')} ← ${mutation.name}`);
  }
  process.exit(0);
}
if (argv.includes('--command')) {
  const mutation = mutations[Number(flag('--command'))];
  if (mutation === undefined) throw new Error('--command 序号越界');
  console.log(JSON.stringify(testArgs(mutation)));
  process.exit(0);
}
if (argv.includes('--apply')) {
  const index = Number(flag('--apply'));
  const mutation = mutations[index];
  if (!Number.isInteger(index) || mutation === undefined) {
    throw new Error(`--apply 需要 0..${mutations.length - 1}`);
  }
  const backup = backupOf(mutation.file);
  if (!existsSync(backup)) writeFileSync(backup, readFileSync(mutation.file, 'utf8'));
  writeFileSync(mutation.file, apply(mutation));
  console.log(`APPLIED ${index} ${mutation.name}（预期锚 ${mutation.expect.join('∧')}）`);
  process.exit(0);
}
if (argv.includes('--judge')) {
  const index = Number(flag('--judge'));
  const mutation = mutations[index];
  if (mutation === undefined) throw new Error('--judge 序号越界');
  const tapPath = flag('--tap');
  if (tapPath === undefined) throw new Error('--judge 需要 --tap <文件>');
  const { red, missing, caught } = judge(mutation, readFileSync(tapPath, 'utf8'));
  const line = caught
    ? `RED  ${index} ${mutation.name}：${mutation.expect.join('∧')} 变红`
    : `MISS ${index} ${mutation.name}：${missing.join('∧')} 未变红（not ok 行：${red.slice(0, 4).join(' | ') || '无'}）`;
  console.log(line);
  const logPath = flag('--log');
  if (logPath !== undefined) appendFileSync(logPath, `${line}\n`);
  process.exit(caught ? 0 : 1);
}
if (argv.includes('--restore')) {
  for (const file of new Set(mutations.map((mutation) => mutation.file))) {
    const backup = backupOf(file);
    if (!existsSync(backup)) continue;
    writeFileSync(file, readFileSync(backup, 'utf8'));
    rmSync(backup);
    console.log(`RESTORED ${file}`);
  }
  process.exit(0);
}
if (argv.includes('--summary')) {
  const logPath = flag('--log');
  const lines = logPath === undefined ? [] : readFileSync(logPath, 'utf8').split(/\r?\n/).filter((line) => line !== '');
  const misses = lines.filter((line) => line.startsWith('MISS'));
  const reds = lines.filter((line) => line.startsWith('RED'));
  const verdict = `变异核查：${reds.length}/${mutations.length} 必红（MISS ${misses.length}）`;
  console.log(verdict);
  if (logPath !== undefined) appendFileSync(logPath, `${verdict}\n`);
  process.exit(misses.length === 0 && reds.length === mutations.length ? 0 : 1);
}

// 直接模式：本进程派生 node 逐条跑（受限沙箱下 spawn EPERM，改用两段式）。
const lines = [];
const report = (line) => {
  lines.push(line);
  console.log(line);
};
const originals = new Map(mutations.map((mutation) => [mutation.file, readFileSync(mutation.file, 'utf8')]));
let failedMutations = 0;
for (const [index, mutation] of mutations.entries()) {
  writeFileSync(mutation.file, apply(mutation));
  try {
    const run = spawnSync(process.execPath, [
      ...testArgs(mutation).slice(0, 5), '--test-reporter=tap', ...mutation.tests
    ], { encoding: 'utf8', env: process.env, timeout: 300000 });
    const { red, missing, caught } = judge(mutation, `${run.stdout ?? ''}\n${run.stderr ?? ''}`);
    if (!caught) {
      failedMutations += 1;
      report(`MISS ${index} ${mutation.name}：${missing.join('∧')} 未变红（exit=${run.status}；${run.error?.code ?? 'no-spawn-error'}）`);
      report(red.slice(0, 5).join('\n') || '（无 not ok 行）');
    } else {
      report(`RED  ${index} ${mutation.name}：${mutation.expect.join('∧')} 变红`);
    }
  } finally {
    writeFileSync(mutation.file, originals.get(mutation.file));
  }
}
for (const [file, text] of originals) {
  if (readFileSync(file, 'utf8') !== text) throw new Error(`${file} 未恢复原样`);
}
report(`变异核查：${mutations.length - failedMutations}/${mutations.length} 必红`);
const logPath = flag('--log');
if (logPath !== undefined) writeFileSync(logPath, `${lines.join('\n')}\n`);
if (failedMutations > 0) process.exitCode = 1;
