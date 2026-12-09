/**
 * `.github/workflows/ci.yml` 的**失败传播**形状判据。
 *
 * ## 挡什么
 *
 * 一段里连跑多条检查命令时，后面命令的成功可能盖掉前面的失败，作业照常通过。本用例
 * 钉住段的形状——检查清单、逐项执行、每项查 `$LASTEXITCODE`、任一项非零后整段失败
 * ——缺一条即红。
 *
 * 显式 dsh 包名单是包清单之外的手工副本，写在安装、清单未改写断言、版本全等断言
 * 三处。少写一个 peer 时安装照样成功：该 peer 经别的宿主包的非可选 peer 被 npm
 * 间接带入，版本恰好正确就全程不红——`dsh-scope` 曾这样漏在跑套件之前的核对之外。
 * 本用例把三处名单与包清单 dsh peer 全集逐名比对，并钉住两处前置断言的失败路径。
 *
 * 边界：这是**源码层**判据，段在真实 pwsh 下的行为仍要靠实跑核验（用坏锚跑一段，
 * 看整段是否非零）；文本判据不代替那次实跑。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const CI = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

/**
 * 抽出所有 `run: |` 段（缩进比 `run:` 更深的连续行）；行内形态（`run: 单条命令`）
 * 不在此列——只有一条命令时不存在"后续成功覆盖前面失败"这回事。
 * @param {string} text - 工作流全文。
 * @returns {string[]} 每段的脚本正文。
 */
function runBlocks(text) {
  const lines = text.split('\n');
  const blocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const head = /^(\s*)run:\s*\|-?\s*$/.exec(lines[i]);
    if (head === null) continue;
    const indent = head[1].length;
    const body = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      const lineIndent = line.length - line.trimStart().length;
      if (line.trim().length > 0 && lineIndent <= indent) break;
      body.push(line);
    }
    blocks.push(body.join('\n'));
  }
  return blocks;
}

/** 段里实际执行的 npm 命令数：显式命令行数；循环形态按清单项数计。 */
function npmCommandCount(block) {
  const lines = (block.match(/^[ \t]*npm\s+run\b/gm) ?? []).length;
  if (!/foreach\s*\(\s*\$name\s+in\s+\$checks\s*\)/.test(block)) return lines;
  return (block.match(/^[ \t]*'[^']+',?[ \t]*$/gm) ?? []).length;
}

/**
 * 抽出显式 dsh 包名单：`$names = @('dsh', …)` 数组与 `foreach ($name in @('dsh', …))`
 * 的内联名单，按出现顺序各成一项（名字已去掉 `@deepseek-ai/` 与引号）。
 * @param {string} text - 工作流全文。
 * @returns {string[][]} 每处名单。
 */
function explicitNameLists(text) {
  return [...text.matchAll(/(?:\$names\s*=\s*|foreach\s*\(\s*\$name\s+in\s*)@(\([^()]*\))/g)]
    .map((match) => [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]));
}

/** 包清单声明的 dsh peer（与 `tools/check-host-compat.mjs` 的 `dshPeerName` 同口径），去掉 scope。 */
const dshPeersOf = (manifest) => Object.keys(manifest.peerDependencies ?? {})
  .filter((name) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
  .map((name) => name.replace('@deepseek-ai/', ''));

/** 名单相对权威全集的差：漏写（全集有、名单无）与多写（名单有、全集无）。 */
const nameDrift = (list, peers) => ({
  missing: peers.filter((name) => !list.includes(name)),
  extra: list.filter((name) => !peers.includes(name))
});

/**
 * 两处前置断言的失败路径：各恰一段，名单在场、逐项比对后让整段失败。
 * 少任何一条，前置核对就退化成「打印而不拦」。
 */
const EARLY_CHECKS = [
  {
    label: '版本全等断言',
    mark: "$anchor = 'node_modules/@deepseek-ai/dsh-tools/package.json'",
    legs: ['$names = @(', 'foreach ($name in $names)', 'if ($version -ne $dsh)', 'throw "宿主树混代']
  },
  {
    label: '清单未改写断言',
    mark: "$declared = $manifest.peerDependencies.'@deepseek-ai/dsh'",
    legs: ['foreach ($name in @(', 'if ($range -ne $declared)', 'throw "作业改写了包清单或矩阵越界']
  }
];

/** 返回前置断言被削弱之处；空数组表示两段的失败路径都在场。 */
function earlyCheckProblems(text) {
  const problems = [];
  const blocks = runBlocks(text);
  for (const { label, mark, legs } of EARLY_CHECKS) {
    const hits = blocks.filter((block) => block.includes(mark));
    if (hits.length !== 1) {
      problems.push(`${label}应恰一段，实际 ${String(hits.length)} 段`);
      continue;
    }
    for (const leg of legs) {
      if (!hits[0].includes(leg)) problems.push(`${label}缺「${leg}」`);
    }
  }
  return problems;
}

const BLOCKS = runBlocks(CI);

test('CI：一段里跑多条 npm 命令时必须逐项检查退出码，防止后续成功覆盖失败', () => {
  const multi = BLOCKS.filter((block) => npmCommandCount(block) >= 2);
  assert.ok(
    multi.length >= 2,
    `一段里跑多条命令的段只找到 ${String(multi.length)} 个——提取规则或 ci.yml 形态变了，先确认没漏扫`
  );
  for (const block of multi) {
    assert.match(
      block,
      /\$LASTEXITCODE\s+-ne\s+0/,
      '多条命令共用一段时，后面命令的成功会盖掉前面的失败：必须逐项检查退出码'
    );
    assert.match(block, /throw|exit 1/, '任一项非零后必须让整段失败，而不是只按收尾那条命令的退出码结算');
  }
});

test('CI：模型策略看守必须在检查段里被逐项执行（失败不能被后续成功盖掉）', () => {
  const policy = BLOCKS.filter((block) => block.includes('check:agent-policy'));
  assert.equal(policy.length, 1, 'CI 必须有一段跑 check:agent-policy');
  const block = policy[0];
  for (const id of ['check', 'check:agent-policy', 'check:model-text']) {
    assert.ok(block.includes(`'${id}'`), `检查清单缺 ${id}（清单缩水等于少验一项）`);
  }
  assert.match(block, /foreach\s*\(\s*\$name\s+in\s+\$checks\s*\)/, '清单必须逐项执行，不能写成固定几行');
  assert.match(block, /npm run \$name/, '循环体里跑的就是清单里的命令');
  assert.match(block, /\$LASTEXITCODE\s+-ne\s+0/, '每条命令后必须检查自己的退出码');
  assert.match(block, /throw/, '任一项非零后整段必须失败');
});

test('CI：两个作业的公开层检查都逐项传播失败', () => {
  const publicSurface = BLOCKS.filter((block) => block.includes('check:public-surface'));
  assert.equal(publicSurface.length, 2, '有宿主与离线两个作业各跑一次公开层边界检查');
  for (const block of publicSurface) {
    assert.match(block, /\$LASTEXITCODE\s+-ne\s+0/);
    assert.match(block, /throw/);
  }
});

test('CI：预期非零的段必须自己归一化退出码（否则作业红在已验证的正常读数上）', () => {
  // 离线形态的兼容检查以 2 退出属正常读数。pwsh 步骤的收尾退出码取自最后一条原生命令，
  // 只核对不归一化的话，作业仍按 2 结算——实测就是「打印跳过 ✔ 后 exit code 1」。
  const expectNonZero = BLOCKS.filter((block) => /-ne\s+2\b/.test(block));
  assert.equal(expectNonZero.length, 1, `预期以 2 退出的段应恰好一段（离线兼容检查），实际 ${String(expectNonZero.length)} 段`);
  const block = expectNonZero[0];
  assert.match(block, /check-host-compat/, '这段跑的是兼容检查');
  assert.match(block, /throw/, '实际退出码不是 2 时必须让整段失败');
  assert.match(block, /^\s*exit 0\s*$/m, '核对完预期非零后必须在段内显式 exit 0');
});

test('CI：with-host 矩阵 dsh 档恰为 0.2.2 五成员，断言步骤按 OR 原文核对成员（HC-7 CI 腿）', () => {
  // 设计 §7.4.6：集合内一个宿主绿不等于集合绿——矩阵按成员逐个展开。矩阵数组
  // 恰五成员：少一项＝该宿主没有 CI 作业；多一项＝矩阵越出 peer 集合（断言步骤
  // 会拒，但作业本身就是白跑）。
  const matrix = /dsh:\s*\[([^\]]+)\]/.exec(CI);
  assert.ok(matrix !== null, 'ci.yml 未找到 dsh 矩阵档——提取规则或 ci.yml 形态变了，先确认没漏扫');
  const members = matrix[1].split(',').map((item) => item.trim().replace(/^'|'$/g, ''));
  assert.deepEqual(members, ['0.2.2-rc.1', '0.2.2-rc.2', '0.2.2-rc.3', '0.2.2-rc.4', '0.2.2-rc.5'], '矩阵 dsh 档恰为支持集合五成员');
  // 断言步骤的 OR 判据文本在场：按 || 切分 peer 原文（单值比较会把合法 OR 原文
  // 误判为被安装改写）＋矩阵版本必须属于成员集合（-notcontains 反例必红）。
  assert.ok(
    CI.includes("-split '\\s*\\|\\|\\s*'"),
    'OR 成员切分判据在场（断言步骤按 OR 形态核对，不退回单值比较）'
  );
  assert.ok(
    CI.includes('$members -notcontains $dsh'),
    '矩阵版本 ∈ peer 集合成员的断言在场（矩阵越界时该步骤必红）'
  );
  // 矩阵成员与包清单 peer OR 原文一致（准入本体判据在 host-compat 测试——
  // 「支持集合：dsh peer 同串」等已覆盖，此处只锁 CI 文本腿与清单的交集）。
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const declared = pkg.peerDependencies['@deepseek-ai/dsh'];
  const declaredMembers = declared.split('||').map((item) => item.trim());
  for (const member of members) {
    assert.ok(declaredMembers.includes(member), `矩阵成员 ${member} 必须在 peer OR 原文 ${declared} 内`);
  }
});

test('CI：显式 dsh 包名单三处同列，每处逐名等于包清单 dsh peer 全集', () => {
  const lists = explicitNameLists(CI);
  assert.equal(
    lists.length,
    3,
    `显式名单应恰三处（安装、清单未改写断言、版本全等断言），实际 ${String(lists.length)} 处——提取规则或 ci.yml 形态变了，先确认没漏扫`
  );
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const peers = dshPeersOf(pkg);
  assert.ok(peers.includes('dsh-scope'), '包清单应有 dsh-scope——本线运行期直接导入的 peer，全集少一项，名单核对就跟着漏');
  // 安装段消费显式名单并写成精确版本安装；两处前置断言各自消费一份名单后再比对。
  const installBlock = BLOCKS.find((block) => block.includes('npm install --no-save --ignore-scripts @packages'));
  assert.ok(installBlock !== undefined, '安装段必须带 --no-save 显式安装名单（否则 npm 会把作业版本写回包清单）');
  assert.ok(installBlock.includes('$names = @('), '安装段必须用显式名单');
  assert.ok(
    installBlock.includes('$packages = $names | ForEach-Object { "@deepseek-ai/$_@$dsh" }'),
    '安装段必须把名单逐个写成 @deepseek-ai/<名字>@<矩阵版本>'
  );
  assert.deepEqual(earlyCheckProblems(CI), []);
  const labels = ['安装', '清单未改写断言', '版本全等断言'];
  lists.forEach((list, at) => {
    assert.equal(new Set(list).size, list.length, `${labels[at]}名单有重复名字`);
    const drift = nameDrift(list, peers);
    assert.deepEqual(
      drift,
      { missing: [], extra: [] },
      `${labels[at]}名单与包清单 dsh peer 全集不一致（漏写＝该 peer 不被精确安装或核对；多写＝安装包清单未声明的包）：${JSON.stringify(drift)}`
    );
  });
});

test('CI：名单漏写、清单增 peer 或前置断言被削弱时，上述核对必须报出（反例）', () => {
  const peers = dshPeersOf(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')));
  // 三处名单各漏一次 dsh-scope（本次修正前的形态）：核对指出漏写的是哪一处，另两处不受牵连。
  ['安装', '清单未改写断言', '版本全等断言'].forEach((label, index) => {
    let seen = -1;
    const mutated = CI.replace(/'dsh-scope',/g, (token) => {
      seen += 1;
      return seen === index ? '' : token;
    });
    assert.notEqual(mutated, CI, `${label}名单的 dsh-scope 未被实际改动`);
    explicitNameLists(mutated).forEach((list, at) => {
      const drift = nameDrift(list, peers);
      assert.deepEqual(drift.missing, at === index ? ['dsh-scope'] : [], `${label}名单漏写时应只在该处报漏`);
      assert.deepEqual(drift.extra, []);
    });
  });
  // 包清单新增 dsh peer 而名单未同步；或名单多写一个包清单没有的包。
  assert.deepEqual(nameDrift(explicitNameLists(CI)[0], [...peers, 'dsh-new']).missing, ['dsh-new']);
  assert.deepEqual(nameDrift([...explicitNameLists(CI)[0], 'dsh-ghost'], peers).extra, ['dsh-ghost']);
  // 前置断言被削弱：抛错改成只打印、比对恒假、只核对一个包——失败路径判据必须逐项报出。
  for (const [from, to] of [
    ['throw "宿主树混代：', 'Write-Host "宿主树混代：'],
    ['if ($version -ne $dsh)', 'if ($false)'],
    ['foreach ($name in $names)', "foreach ($name in @('dsh'))"],
    ['throw "作业改写了包清单或矩阵越界：', 'Write-Host "作业改写了包清单或矩阵越界：'],
    ['if ($range -ne $declared)', 'if ($false)']
  ]) {
    const mutated = CI.replace(from, to);
    assert.notEqual(mutated, CI, `反例未实际改动 ci.yml：${from}`);
    const problems = earlyCheckProblems(mutated);
    assert.ok(problems.length > 0, `把「${from}」换成「${to}」后前置核对不再让作业失败，判据必须报出`);
  }
});
