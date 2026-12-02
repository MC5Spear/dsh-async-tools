/**
 * `tools/check-model-text.mjs` 使用点豁免机制的判据测试。
 *
 * 守住的形态：
 * 1. **真实调用点正例**：仓库现有源码全绿，且每条登记都能在源码里找到
 *    通过核对的候选与使用点；
 * 2. **同文件其它位置复用**：把已登记字面量写进同文件另一处（或复制一份相同的
 *    使用点）必须红——不能退化成 file+literal 全文件通行证；
 * 3. **无批准去向**：同串换了使用点（没有登记的完整源码段）必须红；
 * 4. **嵌套模板后半段修改**：只改外模板的嵌套后半句也必须红，截断前缀不能
 *    独立匹配；
 * 5. **同位置并排的额外模型文本**必须红；
 * 6. **CJK 逐行判据**：旧 needle 命中的多行模板，第二行新增中文仍必须红
 *    （不得被第一行整段带走）；
 * 7. 失效／额外同上下文命中都要带诊断（次数不符、不在批准使用点）。
 *
 * 测试不执行安装或真机：全部在真实 lib 源码与一次性 lib 副本上进程内完成。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  checkSourceLayers, extractLiterals, stripComments
} from '../tools/check-model-text.mjs';
import {
  createUseIndex, exemptionCount, hashOf, listExemptions, normalizeLiteral
} from '../tools/model-text-exemptions.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(ROOT, 'lib');
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/** 在一次性 lib 目录上跑源码层，吞掉检查器自身的 console 输出。 */
function runSource(files) {
  const dir = mkdtempSync(join(tmpdir(), 'modeltext-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const originalError = console.error;
    const originalLog = console.log;
    const errors = [];
    console.error = (...args) => errors.push(args.join(' '));
    console.log = () => {};
    try {
      return { failures: checkSourceLayers(dir), errors };
    } finally {
      console.error = originalError;
      console.log = originalLog;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 读真实 lib 文件的剥注释源码、字面量与使用点索引。 */
function realSource(file) {
  const stripped = stripComments(readFileSync(join(LIB, file), 'utf8'));
  return { stripped, literals: extractLiterals(stripped), index: createUseIndex(file, stripped) };
}

const FILES = [...new Set(listExemptions().map((entry) => entry.file))];

test('登记结构：每条都对应源码里仍存在的候选，且使用点次数与源码一致', () => {
  assert.ok(exemptionCount() > 0, '使用点豁免表为空');
  for (const file of FILES) {
    const { stripped, literals, index } = realSource(file);
    const described = index.describe();
    assert.ok(described.length > 0, `${file} 没有使用点登记`);
    for (const item of described) {
      assert.equal(item.invalid, null, `${file} 使用点失效：${item.invalid ?? ''}`);
      assert.ok(item.spans > 0, `${file} 使用点没有命中源码段`);
    }
    for (const entry of listExemptions().filter((item) => item.file === file)) {
      const found = entry.literal !== undefined
        ? literals.some((literal) => normalizeLiteral(literal.text) === normalizeLiteral(entry.literal))
        : literals.some((literal) => hashOf(literal.text) === entry.literalHash);
      assert.ok(found, `${file} 候选已不在源码：${entry.literal ?? entry.literalHash}`);
      assert.ok(entry.anchors.length > 0, `${file} 缺使用点：${entry.literal ?? entry.literalHash}`);
    }
    // 登记段确实出现在剥注释源码里（不靠运行期自证）。
    for (const entry of listExemptions().filter((item) => item.file === file)) {
      for (const anchor of entry.anchors) {
        if (anchor.hash !== undefined) continue;
        assert.ok(normalizeLiteral(stripped).includes(normalizeLiteral(anchor.text)),
          `${file} 使用点文本不在源码：${anchor.text.slice(0, 80)}`);
      }
    }
    // 同一使用点内不得出现重复锚；effect 锚从实际调用起（不得锁进 imports 串）。
    for (const entry of listExemptions().filter((item) => item.file === file)) {
      const anchorKeys = new Set();
      for (const anchor of entry.anchors) {
        const key = anchor.hash ?? normalizeLiteral(anchor.text);
        assert.equal(anchorKeys.has(key), false, `${file} 使用点内重复锚：${key.slice(0, 80)}`);
        anchorKeys.add(key);
        if (anchor.text !== undefined) {
          assert.equal(/^import\s/.test(normalizeLiteral(anchor.text)), false,
            `${file} 使用点锚锁进了 imports：${anchor.text.slice(0, 80)}`);
        }
      }
    }
    // goal 的 bad receipt 必须绑定到真实 try/catch（含 catch 里的双语词典转换），
    // 不能只写单行 throw。
    if (file === 'goal.js') {
      const goalUse = listExemptions().find((item) => item.literal === 'bad receipt');
      assert.ok(goalUse !== undefined, '缺少 bad receipt 登记');
      const anchor = normalizeLiteral(goalUse.anchors[0].text);
      assert.match(anchor, /^try \{/, 'goal 锚未从 try 开始');
      assert.match(anchor, /goalError\('goal\.error\.unconfirmed'\)/, 'goal 锚未包含 catch 的双语转换');
    }
  }
});

test('登记结构：同文件不得重复登记同一候选', () => {
  const seen = new Set();
  for (const entry of listExemptions()) {
    const key = `${entry.file}|${entry.literal !== undefined ? hashOf(entry.literal) : entry.literalHash}`;
    assert.equal(seen.has(key), false, `重复登记：${key}`);
    seen.add(key);
  }
});

test('真实调用点正例：仓库现有使用点全部通过核对', () => {
  for (const file of FILES) {
    const { stripped, literals, index } = realSource(file);
    for (const entry of listExemptions().filter((item) => item.file === file)) {
      let hit;
      if (entry.literal !== undefined) {
        hit = literals.find((literal) => normalizeLiteral(literal.text) === normalizeLiteral(entry.literal));
      } else {
        const lineHash = entry.anchors.find((anchor) => anchor.hash !== undefined)?.hash;
        const lines = stripped.split('\n');
        const lineIndex = lines.findIndex((line) => hashOf(line) === lineHash);
        assert.notEqual(lineIndex, -1, `${file} 找不到摘要使用点`);
        hit = literals.find((literal) => literal.line === lineIndex + 1 && CJK.test(literal.text));
      }
      assert.notEqual(hit, undefined, `${file} 找不到候选命中：${entry.literal ?? entry.literalHash}`);
      const verdict = index.check(hit.text, hit.start);
      assert.equal(verdict.status, 'exempt', `${file} 真实使用点未放行：${verdict.reason ?? verdict.status}`);
    }
  }
});

test('源码层：现有仓库源码层全绿', () => {
  const originalError = console.error;
  const originalLog = console.log;
  const errors = [];
  console.error = (...args) => errors.push(args.join(' '));
  console.log = () => {};
  try {
    assert.equal(checkSourceLayers(LIB), 0, errors.join('\n'));
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
});

test('反例：同文件其它位置复用、复制使用点、无批准去向都必须红并带诊断', () => {
  // 同文件另一处写同一个已登记串（没有批准使用点）。
  const elsewhere = runSource({ 'goal.js': "export const message = 'bad receipt';\n" });
  assert.ok(elsewhere.failures > 0, '同串别处复用被放行');
  assert.match(elsewhere.errors.join('\n'), /不在批准使用点|批准/);

  // 复制一份相同使用点（整个 try/catch）：出现次数与登记不符，必须红。
  const approvedBlock = [
    'try {',
    '  const snapshot = receiptSnapshot(resumed);',
    '  if (snapshot === null || receiptProblem(snapshot) !== null) {',
    "    throw new Error('bad receipt');",
    '  }',
    '  return goalValue(snapshot);',
    '} catch {',
    "  throw goalError('goal.error.unconfirmed');",
    '}',
    ''
  ].join('\n');
  const duplicated = runSource({ 'goal.js': approvedBlock + approvedBlock });
  assert.ok(duplicated.failures > 0, '复制相同使用点被放行');
  assert.match(duplicated.errors.join('\n'), /批准源码段出现 2 次/);

  // 把整个裸 throw 移出 try/catch、放到模型出口：原锚失配，必须红。
  const moved = runSource({
    'goal.js': [
      'try {',
      '  const snapshot = receiptSnapshot(resumed);',
      '  if (snapshot === null || receiptProblem(snapshot) !== null) {',
      '    // 不再在有 catch 转换的块里抛',
      '  }',
      '  return goalValue(snapshot);',
      '} catch {',
      "  throw goalError('goal.error.unconfirmed');",
      '}',
      'export function leak() {',
      "  throw new Error('bad receipt');",
      '}',
      ''
    ].join('\n')
  });
  assert.ok(moved.failures > 0, '裸 throw 移到模型出口仍被放行');
  assert.match(moved.errors.join('\n'), /批准源码段出现 0 次|不在批准使用点|批准/);

  // 已登记串出现在 host.js 的另一处（登记按文件＋使用点生效）。
  const crossFile = runSource({ 'host.js': "export const value = 'trial credential requires presetId';\n" });
  assert.ok(crossFile.failures > 0, '跨位置复用被放行');
});

test('反例：同位置并排的额外模型文本必须红', () => {
  const extra = runSource({
    'goal.js': "throw new Error('bad receipt');\nconst extra = 'a brand new model sentence';\n"
  });
  assert.ok(extra.failures > 0, '并排新增英文句被放行');
  assert.match(extra.errors.join('\n'), /brand new model sentence/);

  const sameLine = runSource({
    'preset-assembly.js': "writeStatus(attempt, { ...base, status: 'failed', diagnostic: `baseline rejected: ${synth.problem} [baseline-rejected]` }); const extra = 'a brand new model sentence';\n"
  });
  assert.ok(sameLine.failures > 0, '同一行追加未登记英文被放行');
  assert.match(sameLine.errors.join('\n'), /brand new model sentence/, '同一行新增字符串没有被实际抓出');
});

test('嵌套模板：完整表达式通过，截断前缀与修改后半段必须红', () => {
  const full = [
    'const partialProblem = partialItems.length > 0',
    '  ? `candidate has known-unapplied items: ${partialItems',
    '    .map((item) => `${refLabel(item.ref)} (${item.reason})`).join(\'; \')} [skipped-unmatched]`',
    '  : null;'
  ].join('\n');
  const ok = runSource({ 'preset-assembly.js': `${full}\n` });
  assert.equal(ok.failures, 0, ok.errors.join('\n'));

  const truncated = runSource({
    'preset-assembly.js': 'const d = `candidate has known-unapplied items: ${partialItems\n  .map((item) => `;\n'
  });
  assert.ok(truncated.failures > 0, '截断前缀被独立放行');

  const modified = runSource({ 'preset-assembly.js': full.replace('(${item.reason})', '(${item.reason}) CHANGED') });
  assert.ok(modified.failures > 0, '嵌套后半段修改后仍被放行');
});

test('CJK 逐行判据：旧 needle 命中的多行模板不带走第二行新增中文', () => {
  const secondLine = runSource({
    'index.js': 'const text = `设置快照缺席\n新加的中文`;\n'
  });
  assert.ok(secondLine.failures > 0, '多行模板第二行新增中文被第一行 needle 带走');
  const approvedFirstLine = runSource({ 'index.js': 'const text = `设置快照缺席`;\n' });
  assert.equal(approvedFirstLine.failures, 0, '旧的按行 needle 正例被误判');
});

test('CJK 反例：未登记的模型侧中文仍红（新文件与新句子都不放过）', () => {
  const brandNew = runSource({ 'brand-new-file.js': "export const d = '新的未登记诊断';\n" });
  assert.ok(brandNew.failures > 0, '新文件里的中文被放行');
  const inFile = runSource({ 'preset-assembly.js': "export const d = '新的未登记诊断';\n" });
  assert.ok(inFile.failures > 0, '同文件新增中文被放行');
});

test('检查器可被测试导入而不触发全量检查（宿主依赖缺席也不炸）', async () => {
  const logs = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args) => logs.push(args.join(' '));
  console.error = (...args) => logs.push(args.join(' '));
  try {
    const module = await import('../tools/check-model-text.mjs');
    assert.equal(typeof module.checkSourceLayers, 'function');
    assert.equal(typeof module.scanProseLiterals, 'function');
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  assert.deepEqual(logs, []);
});
