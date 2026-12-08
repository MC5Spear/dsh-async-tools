#!/usr/bin/env node
/**
 * 022 目标继续的变异核查（设计 8.2.6「受控锚」末段的六处必红）。
 *
 * 对 `lib/goal.js` 逐条注入一处变异，跑对应的受控锚（`test/goal.test.mjs`，
 * `--test-name-pattern` 限定到目标锚），断言该锚确实变红；每条变异结束都在
 * finally 中原样恢复文件。任何一条没有变红即退出非零。
 *
 * 用法（在仓库根、宿主模块树在场时）：
 *   DSAT_HOST_MODULES=<rc.5>/node_modules node tools/goal-mutations.mjs
 *
 * 这不是产品运行路径：只用于证明「删掉对应防线，锚会抓住」。
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const FILE = 'lib/goal.js';
const TEST = 'test/goal.test.mjs';
const lines = [];
const report = (line) => {
  lines.push(line);
  console.log(line);
};
const original = readFileSync(FILE, 'utf8');

/** @type {Array<{name: string, expect: string, edits: Array<[string, string]>}>} */
const mutations = [
  {
    name: '恢复候选供给阻断（when 恒 false）',
    expect: 'G-SUPPLY-ON',
    edits: [[
      "      if (unavailableDefinition) return false;\n      const agent = context?.agent;",
      "      return false;\n      if (unavailableDefinition) return false;\n      const agent = context?.agent;"
    ]]
  },
  {
    name: '恢复写时授权复读（execute 重读开关）',
    expect: 'G-PERMIT-5',
    edits: [[
      '    // 4. 本次调用的许可：toolSet 绑定存在、同一 Agent、未消费、同一开放回合与',
      "    if (readAuthorization().state !== 'on') throw goalError('goal.error.disabled');\n    // 4. 本次调用的许可：toolSet 绑定存在、同一 Agent、未消费、同一开放回合与"
    ]]
  },
  {
    name: '比较 exec.signal（在途请求被错误拒绝）',
    expect: 'G-STATE',
    edits: [[
      "    const boundary = agents.turnBoundaryOf?.(agent.session);\n    const openTurnStartSeq = boundary?.openTurnStartSeq;",
      "    if (binding.admission.signal !== exec.signal) throw goalError('goal.error.newTurnRequired');\n    const boundary = agents.turnBoundaryOf?.(agent.session);\n    const openTurnStartSeq = boundary?.openTurnStartSeq;"
    ]]
  },
  {
    name: '去掉许可消费位（同一 toolSet 可写两次）',
    expect: 'G6',
    edits: [[
      '    binding.admission.consumed = true;\n    if (binding.sourceAdmission !== undefined) binding.sourceAdmission.consumed = true;',
      '    // mutation: 不消费许可'
    ]]
  },
  {
    name: '不可用状态位不拦许可（when／组稿／执行三处门禁全撤）',
    expect: 'G-DEF-4b',
    edits: [
      ['      if (unavailableDefinition) return false;', '      if (false) return false;'],
      ['        if (unavailableDefinition) return inner;', '        if (false) return inner;'],
      ["    if (unavailableDefinition) throw goalError('goal.error.ineligible');",
        "    if (false) throw goalError('goal.error.ineligible');"]
    ]
  },
  {
    name: '组稿钩子重读开关（关闭前许可被撤销）',
    expect: 'G-PERMIT-5',
    edits: [[
      '        if (unavailableDefinition) return inner;\n        // 按该步骤的许可记录绑定：',
      "        if (unavailableDefinition) return inner;\n        if (readAuthorization().state !== 'on') return inner;\n        // 按该步骤的许可记录绑定："
    ]]
  },
  {
    name: '探针失败回退正常路径（fail-open）',
    expect: 'G-DEF-4d',
    edits: [[
      '      if (ignored !== false) {',
      '      if (ignored === true) {'
    ]]
  }
];

function apply(mutation) {
  let text = original;
  for (const [find, replace] of mutation.edits) {
    if (!text.includes(find)) throw new Error(`${mutation.name}：找不到注入点`);
    text = text.replace(find, replace);
  }
  return text;
}

const BACKUP = '.goal-mutations-orig.js';
const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv[at + 1];
};

// 受限沙箱可能禁止本进程再派生 node（spawn EPERM，与 T7/T8 同环境类）：
// 此时用 `--apply <n>` / `--restore` 两段式，由外层 shell 在两步之间跑测试。
if (argv.includes('--apply')) {
  const index = Number(flag('--apply'));
  const mutation = mutations[index];
  if (!Number.isInteger(index) || mutation === undefined) throw new Error(`--apply 需要 0..${mutations.length - 1}`);
  if (!existsSync(BACKUP)) writeFileSync(BACKUP, original);
  writeFileSync(FILE, apply(mutation));
  console.log(`APPLIED ${index} ${mutation.name}（预期锚 ${mutation.expect}）`);
  process.exit(0);
}
if (argv.includes('--restore')) {
  if (!existsSync(BACKUP)) throw new Error('没有待恢复的备份');
  writeFileSync(FILE, readFileSync(BACKUP, 'utf8'));
  rmSync(BACKUP);
  console.log('RESTORED lib/goal.js');
  process.exit(0);
}
if (argv.includes('--list')) {
  for (const [index, mutation] of mutations.entries()) console.log(`${index} ${mutation.expect} ${mutation.name}`);
  process.exit(0);
}

let failedMutations = 0;
for (const mutation of mutations) {
  writeFileSync(FILE, apply(mutation));
  try {
    const run = spawnSync(process.execPath, [
      '--import', './tools/_host-hooks.mjs', '--test', '--test-isolation=none',
      `--test-name-pattern=${mutation.expect}`, '--test-reporter=tap', TEST
    ], { encoding: 'utf8', env: process.env, timeout: 120000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    const red = output.split('\n')
      .filter((line) => line.startsWith('not ok'))
      .map((line) => line.trim());
    const caught = red.some((line) => line.includes(mutation.expect));
    if (!caught) {
      failedMutations += 1;
      report(`MISS ${mutation.name}：${mutation.expect} 未变红（exit=${run.status}；${run.error?.code ?? 'no-spawn-error'}）`);
      report(red.slice(0, 5).join('\n') || '（无 not ok 行）');
    } else {
      report(`RED  ${mutation.name}：${mutation.expect} 变红`);
    }
  } finally {
    writeFileSync(FILE, original);
  }
}

const restored = readFileSync(FILE, 'utf8');
if (restored !== original) throw new Error('lib/goal.js 未恢复原样');
report(`变异核查：${mutations.length - failedMutations}/${mutations.length} 必红`);
const logPath = flag('--log');
if (logPath !== undefined) writeFileSync(logPath, `${lines.join('\n')}\n`);
if (failedMutations > 0) process.exitCode = 1;
