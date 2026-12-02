/**
 * `tools/check-public-surface.mjs` 的变异证明：三类判据都必须能被"改坏"打成红。
 *
 * ## 为什么在合成树上变异，而不是改真仓
 *
 * 检查器的判据是"这棵树里有没有本机事实"。要证明它能红，最直白的做法是往真仓里种一条
 * `D:\P\…`——但那正是**判据禁止的事**，而且真仓此刻可能正被别的会话用着。
 * 所以这里铺一棵**合成树**（`.gitignore` + 几个源文件 + 一份文档 + 豁免名单
 * 对应的占位文件 + 行级豁免名册对应文件的真件），在它上面逐条变异。
 *
 * 合成树还带来一个好处：每条判据的"红"都能精确归因到它自己——真仓里一红往往是七八条
 * 判据同时命中，看不出是哪一条在起作用。
 *
 * ## 为什么进程内调用
 *
 * 固定风险：默认沙箱下**子进程管道捕获一律 EPERM**，靠 `spawnSync` 读检查器 stdout
 * 的变异脚本会稳定报出假红。
 * `checkPublicSurface(root, {quiet})` 是可导入函数，直接吃返回值里的 `findings`。
 *
 * 用法：`node verify/mutate-public-surface.mjs`
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { checkPublicSurface, PUBLIC_SURFACE_ALLOWLIST, PUBLIC_SURFACE_LINE_ALLOWLIST } from '../tools/check-public-surface.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 与检查器的豁免名单保持一致：合成树里必须有这些文件，否则"名单该清"会让基线变红。
 *
 * **从检查器 import 而不是抄一份**——抄的那份迟早与它漂开，而漂开的后果是
 * 变异证明在一棵"永远差一个文件"的树上跑，基线恒红、谁也不再信它。
 */
const ALLOWLISTED_FILES = [...PUBLIC_SURFACE_ALLOWLIST.keys()];

/**
 * 行级豁免条目对应文件铺**真件**（从本仓抄全文，不编占位）：行级豁免的影子
 * 命中依赖真守卫行形态与名册登记精确匹配——铺空占位吃「零命中／盘上不存在」
 * 守卫红，编假守卫行则会与名册漂开（漂开即守卫红）。抄真件让「守卫被改动」
 * 在每棵合成树上当场红，与文件级名单同一个防漂移口径。
 */
const LINE_ALLOWLISTED_FILES = [...PUBLIC_SURFACE_LINE_ALLOWLIST.keys()];

/** 抄仓内真件全文（名册条目对应文件的合成树落盘内容）。 */
const realFile = (file) => readFileSync(join(REPO_ROOT, file), 'utf8');

/** 合成树里那份"干净"的 `.gitignore`。 */
const CLEAN_IGNORE = [
  '# 本机侧的唯一例外目录',
  '.local/',
  '',
  'node_modules/',
  '.vscode/',
  'Thumbs.db',
  'Desktop.ini',
  ''
].join('\n');

/** 一份干净的源码与一份干净的公开文档。 */
const CLEAN_SOURCE = 'export const answer = 42;\n';
const CLEAN_DOC = '# 合成文档\n\n这份文档不该引用任何未公开内容。\n';

/**
 * 铺一棵合成树。
 *
 * @param {{ ignore?: string, source?: string, doc?: string, extra?: Record<string, string>,
 *   skipAllowlisted?: string }} [patch]
 *   各文件的覆盖内容；`extra` 是额外落盘的文件（相对路径 → 内容）；
 *   `skipAllowlisted` 指定一个**不落盘**的豁免名单文件（用来制造"名单该清"）。
 * @returns {{ root: string, cleanup: () => void }} 根目录与清理函数。
 */
function sandbox(patch = {}) {
  const root = mkdtempSync(join(tmpdir(), 'surface-'));
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text, 'utf8');
  };
  // 文件级名册条目同样铺**真件**（原为空占位）：空占位让零命中守卫在每棵
  // 合成树上红（「豁免没被用上」）——占位红淹没负向判据（DOC-PUBLIC-
  // MUTATION-021）。真件自带影子命中（判据字面量长在豁免文件自己身上），
  // 负向用例重新只看「本变异是否新增命中」。`.gitignore` 随后仍被
  // CLEAN_IGNORE／patch.ignore 覆盖（真件内容与干净形同义）。
  for (const file of ALLOWLISTED_FILES) {
    if (file === patch.skipAllowlisted) continue;
    put(file, readFileSync(join(REPO_ROOT, file), 'utf8'));
  }
  for (const file of LINE_ALLOWLISTED_FILES) {
    if (file === patch.skipAllowlisted) continue;
    put(file, readFileSync(join(REPO_ROOT, file), 'utf8'));
  }
  put('.gitignore', patch.ignore ?? CLEAN_IGNORE);
  put('lib/index.js', patch.source ?? CLEAN_SOURCE);
  put('docs/design.md', patch.doc ?? CLEAN_DOC);
  for (const [rel, text] of Object.entries(patch.extra ?? {})) put(rel, text);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** 跑一次合成树上的检查器。 */
const run = (root) => checkPublicSurface(root, { quiet: true });

let uncaught = 0;

/**
 * exact 判据本体（单一精确命中）——`mutation()` 与 M9-SELF 自检**共用同一
 * 谓词**：删去总数条件（反证）时两处同步失效，自检才可红。
 */
const exactOk = (result, hit, exact) => hit.length === 1 && result.findings.length === 1
  && hit[0].file === exact.file && hit[0].line === exact.line;

/**
 * 一条变异：改坏 → 必须出现指定家族、指定理由的命中。
 *
 * @param {{ name: string, family: string, why: RegExp, patch: object,
 *   exact?: { file: string, line: number } }} spec - 变异规格；`exact`
 *   要求**单一精确命中**（exactOk：过滤前 `result.findings` 总数恰 1、家族
 *   过滤后恰 1、且指定文件与行号——用于豁免不扩大类变异：守卫行必须全数
 *   计影子，实报恰为注入的那一行。只查过滤后 hit.length===1 不够：附带命中
 *   会被 why 正则筛掉，旧构造在保留行号时仍假绿——判据活性由 M9-SELF
 *   自检腿单独证明）。
 */
function mutation({ name, family, why, patch, exact }) {
  const box = sandbox(patch);
  try {
    const result = run(box.root);
    const hit = result.findings.filter((f) => f.family === family && why.test(f.why));
    let ok = hit.length > 0;
    if (exact !== undefined) {
      ok = ok && exactOk(result, hit, exact);
    }
    if (!ok) uncaught += 1;
    console.log(`${ok ? 'CAUGHT  ' : 'UNCAUGHT'} ${name}`);
    console.log(`          命中 ${String(result.findings.length)} 处，其中「${family}」家族匹配期望理由 ${String(hit.length)} 处`
      + (exact !== undefined ? `（要求过滤前恰 1 处＝${exact.file}:${String(exact.line)}）` : ''));
    if (!ok) {
      console.log('          实际命中：');
      for (const f of result.findings.slice(0, 6)) {
        console.log(`            ${f.family} ${f.file}:${String(f.line)} ${f.why}`);
      }
    }
  } finally {
    box.cleanup();
  }
}

/**
 * 一条**负向**用例：这个形态**不该**被报出来。
 *
 * 假阳性与漏报一样致命——一个动不动就红的检查器会被绕过或被塞满豁免；
 * `dsh-web` 按子串匹配会把上游公开包名 `dsh-web-app` / `dsh-webhook`
 * 误当成对它的引用，负向用例防的正是这一类。
 *
 * @param {{ name: string, patch: object }} spec - 用例规格。
 */
function negative({ name, patch }) {
  const box = sandbox(patch);
  try {
    const result = run(box.root);
    const ok = result.findings.length === 0;
    if (!ok) uncaught += 1;
    console.log(`${ok ? 'CLEAN   ' : 'FALSE-POSITIVE'} ${name}`);
    for (const f of result.findings.slice(0, 4)) {
      console.log(`            ${f.family} ${f.file}:${String(f.line)} ${f.why}`);
    }
  } finally {
    box.cleanup();
  }
}

// ── 基线：干净合成树必须零命中 ────────────────────────────────────────────────
{
  const box = sandbox();
  try {
    const result = run(box.root);
    const ok = result.findings.length === 0;
    if (!ok) uncaught += 1;
    console.log(`${ok ? 'BASELINE-GREEN' : 'BASELINE-RED  '} 干净合成树必须零命中（防恒真）`);
    for (const f of result.findings.slice(0, 6)) {
      console.log(`            ${f.family} ${f.file}:${String(f.line)} ${f.why}`);
    }
  } finally {
    box.cleanup();
  }
}

// ── M1–M2：本机指纹 ──────────────────────────────────────────────────────────
mutation({
  name: 'M1 源码里种下本机开发盘路径 → 必须报「指纹」',
  family: '指纹',
  why: /开发盘路径/,
  // 用**双反斜杠**写：JS 源码里的 Windows 路径是转义的，判据必须认这一个形态。
  // 只认单反斜杠会让"可执行代码里的本机绝对路径"整类漏检——转义形态必须一并认。
  patch: { source: "export const P = 'D:\\\\P\\\\somewhere\\\\repo';\n" }
});

mutation({
  name: 'M1-b 源码里种下裸盘根（转义形态、引号紧随）→ 必须报「指纹」',
  family: '指纹',
  why: /开发盘路径/,
  // 盘根后可以不跟分隔符（`'D:\\P'` 引号收尾形态）——判据若尾部强要求 `P[\\/]`，
  // 这类形态会整类漏检，必须单独认。
  patch: { source: "export const P = 'D:\\\\P';\n" }
});

mutation({
  name: 'M1-c 注释里种下裸盘根（行尾收尾）→ 必须报「指纹」',
  family: '指纹',
  why: /开发盘路径/,
  patch: { source: '// 服务就装在 D:\\P\n' }
});

mutation({
  name: 'M2 文档里种下验证实例端口 → 必须报「指纹」',
  family: '指纹',
  why: /验证实例端口/,
  patch: { doc: '# 合成文档\n\n探针连的是 127.0.0.1:38114 那台。\n' }
});

negative({
  name: 'N1 上游公开包名 `dsh-web-app` / `dsh-webhook` 不得被误判成本机服务名',
  patch: { source: "export const a = '@deepseek-ai/dsh-web-app';\nexport const b = '@deepseek-ai/dsh-webhook';\n" }
});

negative({
  name: 'N2 `https://…` 不得被误判成本机盘符路径',
  patch: { source: "export const u = 'https://registry.npmjs.org/x';\n" }
});

negative({
  name: 'N4 兄弟仓公开仓的 URL 不得被误判成指纹（两仓互挂地址，名字指纹已除名）',
  patch: { doc: '# 合成文档\n\n样式照兄弟仓 approve-for-me（https://github.com/MC5Spear/dsh-approve-for-me）的做法。\n' }
});

// ── M3–M4：内部引用（只扫文档） ──────────────────────────────────────────────
mutation({
  name: 'M3 公开文档引用下沉语料 → 必须报「引用」',
  family: '引用',
  why: /事实登记簿/,
  patch: { doc: '# 合成文档\n\n依据见 `docs/facts.md`。\n' }
});

mutation({
  name: 'M4 公开文档引用事实编号 → 必须报「引用」',
  family: '引用',
  why: /事实编号/,
  patch: { doc: '# 合成文档\n\n这条结论来自 F65。\n' }
});

negative({
  name: 'N3 同一串引用形态出现在**源码**里不报「引用」（那一族只扫文档）',
  patch: { source: "export const note = '见 docs/facts.md 的 F65';\n" }
});

// ── M5–M8：结构 ──────────────────────────────────────────────────────────────
mutation({
  name: 'M5 `.gitignore` 缺 `.local/` → 必须报「结构」',
  family: '结构',
  why: /缺 .*条目/,
  patch: { ignore: 'node_modules/\n' }
});

mutation({
  name: 'M6 `.gitignore` 多出一条零散条目 → 必须报「结构」',
  family: '结构',
  // 期望理由与检查器实际文案保持一致（原 /零散 ignore 条目/ 与实际「未登记的
  // ignore 条目」失配——DOC-PUBLIC-MUTATION-021 断言不一致项）。
  why: /未登记的 ignore 条目/,
  patch: { ignore: `${CLEAN_IGNORE}some/scratch-dir/\n` }
});

mutation({
  name: 'M7 非豁免源码里写 `.local/` 字面量 → 必须报「结构」',
  family: '结构',
  why: /只许出现在配置加载器/,
  patch: { extra: { 'lib/paths.js': "export const dir = '.local/evidence';\n" } }
});

mutation({
  name: 'M8 豁免名单登记了盘上不存在的文件 → 必须报「结构」',
  family: '结构',
  why: /名单该清/,
  patch: { skipAllowlisted: 'tools/_local-config.mjs' }
});

// ── M9：行级豁免不扩大（DOC-PUBLIC-MUTATION-021 负向腿）─────────────────────
// mockd 的守卫行形态在名册里精确登记（影子命中），但**同文件**守卫行外的
// 本机事实必须照报——行级豁免不是整文件放行（d8fc2f63 四类反例的变异面；
// 其余两类「同端口连接形态／守卫失配零命中」在 test/public-surface.test.mjs
// P-LINE-4/P-LINE-5 钉住）。
// 构造口径（返修五 P3）：在**真实件**上追加单一反例行，断言**单一精确命中**
// ——命中恰一处、恰在注入行。先前自编守卫行省略了 `PORT < 1024 || PORT >
// 65535` 中段，未实际命中名册登记形态，端口指纹反而落在守卫行上（每腿 3
// 命中）；改铺真实件后守卫两种行形态全数计影子，实报只剩注入行。
const MOCKD = 'verify/probe-goal-inst-mockd.mjs';
const mockdLines = () => realFile(MOCKD).split('\n').length;
mutation({
  name: 'M9 行级豁免不扩大：真实 mockd 上追加的本机盘路径 → 恰一处、恰在注入行',
  family: '指纹',
  why: /开发盘路径/,
  // 真件（守卫行全数影子）＋尾部追加单一本机盘路径——注入行号＝真件行数＋1。
  patch: { extra: { [MOCKD]: `${realFile(MOCKD)}export const P = 'D:\\\\P\\\\leak';\n` } },
  exact: { file: MOCKD, line: mockdLines() }
});

mutation({
  name: 'M9-b 行级豁免不扩大：真实 mockd 上追加的 `.local/` 字面量 → 恰一处、恰在注入行',
  family: '结构',
  why: /只许出现在配置加载器/,
  patch: { extra: { [MOCKD]: `${realFile(MOCKD)}export const L = '.local/x';\n` } },
  exact: { file: MOCKD, line: mockdLines() }
});

// M9-SELF（返修七重写为显式自检）：故意复活**旧假守卫构造**——真实件尾部
// 追加缺中段的自编守卫行（端口指纹落在守卫行上）＋注入行。预期注入行＝
// mockdLines()+1（243；追加守卫在 242）。自检显式断言三项：
//   ① 过滤后（why=/开发盘路径/）恰 1 且恰在注入行——保证腿红不是因构造失败；
//   ② 过滤前 result.findings 总数恰 3（守卫行两端口命中＋注入行）——附带命
//      中确实在场；
//   ③ 重演 exact 判据 ⇒ 拒收（总数 ≠1）——UNCAUGHT/拒收只可能因总数条件。
// 独立反证：删去 mutation() exact 的总数条件后，exact 会放行该构造（③ 假），
// 本腿必红、干跑退出 1——证明「过滤前恰 1」不是摆设。
{
  const SELF_PATCH = { extra: { [MOCKD]: `${realFile(MOCKD)}if (!Number.isInteger(PORT) || [38114, 38200].includes(PORT)) {\nexport const P = 'D:\\\\P\\\\leak';\n` } };
  const box = sandbox(SELF_PATCH);
  try {
    const result = run(box.root);
    const hit = result.findings.filter((f) => f.family === '指纹' && /开发盘路径/.test(f.why));
    const injectedLine = mockdLines() + 1;
    const exactVerdict = exactOk(result, hit, { file: MOCKD, line: injectedLine });
    const checks = {
      [`① 过滤后恰 1 且恰在注入行（${MOCKD}:${String(injectedLine)}）`]:
        hit.length === 1 && hit[0].file === MOCKD && hit[0].line === injectedLine,
      [`② 过滤前总数恰 3（旧假守卫两端口命中＋注入行；实际 ${String(result.findings.length)}）`]:
        result.findings.length === 3,
      ['③ exact 判据拒收该构造（只可能因过滤前总数 ≠1）']: !exactVerdict
    };
    const ok = Object.values(checks).every(Boolean);
    if (!ok) uncaught += 1;
    console.log(`${ok ? 'CAUGHT  ' : 'UNCAUGHT'} M9-SELF 判据活性：旧假守卫构造（两条附带端口命中＋注入行）必须被 exact 拒收`);
    for (const [label, pass] of Object.entries(checks)) console.log(`          ${pass ? '✔' : '✖'} ${label}`);
    if (!ok) {
      console.log('          实际命中：');
      for (const f of result.findings.slice(0, 6)) {
        console.log(`            ${f.family} ${f.file}:${String(f.line)} ${f.why}`);
      }
    }
  } finally {
    box.cleanup();
  }
}

console.log(`\n${uncaught === 0 ? '全部变异都被抓住（13 条 + 基线 + 4 条假阳性）' : `${String(uncaught)} 处没被抓住`}`);
process.exitCode = uncaught === 0 ? 0 : 1;
