/**
 * 宿主兼容声明与解析来源检查（设计 7.3、8.2“版本与客户端”）。
 *
 * 判据分两部分，都在**离线**形态下完成，可放进 CI 的宿主矩阵（0.2.2 适配线
 * 当前支持集合＝rc.1／rc.2／rc.3／rc.4／rc.5 五成员 OR 原文；集合成员的唯一
 * 权威仍是包清单的 dsh peer 原文，条数以清单实际为准，本脚本不另存版本表）：
 *
 * 1. **官方准入判定**：用宿主自带的 `evaluatePluginCompatibility`（`@deepseek-ai/dsh-app-boot`）
 *    读本包清单——支持集合内版本全部放行（返回 `undefined`），集合外边界全部拒载，
 *    且拒载来自全部 dsh peer 而不是 `engines.dsh`。支持集合只有一个权威来源：包清单的
 *    dsh peer 原文；本脚本不另存一份版本表。
 * 2. **宿主树解析来源**：从显式给定的宿主安装树解析全部 dsh peer 与 peer 形态的配套依赖
 *    （`cordis`、`cordis-plugin-timer`），要求落在该树顶层、版本与声明相符；dsh peer
 *    的版本必须全部等于本次宿主版本（同树同 rc）。一个宿主通过不等于集合通过，所以 CI
 *    按矩阵逐宿主运行本脚本。
 *
 * ## 它不证明什么
 *
 * 本脚本解析的是**给定的宿主安装树**：它回答“这棵树上的全部 dsh peer 与配套 peer 是不是同代、
 * 同树、符合声明”。它**不**证明已安装插件在真实 runtime 里实际取得的 peer 路径——插件经
 * profile 装载时，解析基点是 profile 自己的 node_modules，与这里显式给的宿主树可能不是同一处。
 * 真实 runtime 的解析路径由运行期观测（observer）核对，不用本脚本的通过代替。
 *
 * ## 叶子依赖的两种安装形态
 *
 * `dependencies` 里的 `@deepseek-ai/schemastery`、`zod` 有两种真实落法，判据分开：
 *
 * - `--leaf-layout host`（缺省，CI 与开发树）：也必须解析自宿主树顶层。
 * - `--leaf-layout profile`（宿主 CLI 装进 profile 的形态）：允许插件在 profile 本地
 *   带一份同名副本——此时不按物理路径判失败，改为要求副本版本与宿主树同名包版本相同，
 *   并满足本包声明范围。路径不同本身不构成失败，版本不同才失败。
 *
 * ## 为什么宿主根与版本要显式传
 *
 * `--host-root` 是本次要核对的安装树，`--host-version` 是 CI 作业显式安装的精确宿主版本。
 * 两者都由调用方给出，脚本不去猜“机器上装的是哪个版本”，也不把宿主链静态 import 到
 * 测试文件顶层（离线形态下那些包本来就不存在）。缺少宿主根按环境不足退出（退出码 2），
 * 与判据失败（退出码 1）分开记录。
 *
 * 用法：
 *   node tools/check-host-compat.mjs --host-root <宿主安装树根或其 node_modules> \
 *     [--host-version <精确宿主版本>] [--leaf-layout <host|profile>] [--plugin-root <插件安装目录>]
 *
 * 也可作为模块导入：`checkHostCompat({ root, hostRoot, hostVersion, leafLayout, pluginRoot })`
 * 返回 `{ ok, code, out, lines }`，`test/host-compat.test.mjs` 用它跑进程内断言。
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MODULE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** dsh peer 的判定口径：`@deepseek-ai/dsh` 自身与 `@deepseek-ai/dsh-*` 后代。 */
const dshPeerName = (name) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-');

/**
 * 支持集合成员必须是**精确版本串**：本线的 rc（`0.2.2-rc.N`）与已纳入的正式
 * 版（`0.2.2`）都算精确项（当前集合＝rc.1／rc.2／rc.3／rc.4／rc.5 五成员，随
 * 支持集合扩充逐项追加——正式 `0.2.2` 纳入后属合法成员，不得误报；未列入的
 * 同线 rc（如 rc.6）是集合外成员，由 REJECTED_BOUNDARIES 举证拒载）。
 * 范围写法（`*`、`^0.2.2`、`>=0.2.2-rc.1`）都不是精确项：有它们就没有“支持集合”可言，
 * 而且 `*` 会让宿主兼容判定放行集合外版本。预发布旧形态（`0.2.2-alpha.N`）同
 * 为集合外。
 */
const EXACT_MEMBER = /^0\.2\.2(?:-rc\.\d+)?$/;

/** 本包必须放行的宿主版本来自 peer 原文；集合外边界用来证明拒载真的发生
 * （0.2.2 适配线：上一版本线正式版与旧线 rc、本线预发布旧形态、尚未纳入的
 * 正式版与同线更晚 rc、下一版本线）。EXACT_MEMBER 正则会放过 0.2.2-rc.6，
 * rc.6 必须以显式拒载正例在场（需求 7.3.2「未列入的 0.2.2 预发布按声明拒载」）。 */
const REJECTED_BOUNDARIES = [
  ['0.2.1', '正式版（上一版本线）'],
  ['0.2.1-rc.5', '旧线 rc'],
  ['0.2.2-alpha.2', '本线预发布旧形态'],
  ['0.2.2-alpha.3', '本线预发布旧形态'],
  ['0.2.2-rc.6', '同线更晚 rc（未列入支持集合）'],
  ['0.2.2', '尚未纳入的正式版'],
  ['0.2.3', '下一版本线']
];

/**
 * 解析一次宿主根输入：既接受“含 node_modules 的安装树根”，也接受 node_modules 目录本身。
 * @param {string} input - `--host-root` 原值。
 * @returns {{ treeRoot: string, modules: string } | undefined} 两种形态归一后的根；不可用时 `undefined`。
 */
function normalizeHostRoot(input) {
  const abs = resolve(input);
  const isModules = existsSync(join(abs, '@deepseek-ai', 'dsh', 'package.json'));
  const treeRoot = isModules ? dirname(abs) : abs;
  const modules = isModules ? abs : join(abs, 'node_modules');
  if (!existsSync(join(modules, '@deepseek-ai', 'dsh', 'package.json'))) return undefined;
  return { treeRoot, modules };
}

/**
 * 读包清单并取出支持集合。
 *
 * 支持集合的唯一权威是全部 dsh peer 的原文：本函数只核对“逐字符相同”，
 * 再把原文拆成精确版本列表。缺一条、多一条、写成范围或重复列同一版本都按失败返回。
 * 另守卫 peerDependenciesMeta：每条 peer 必须恰为 {"optional":true}——防止
 * autoInstallPeers:true 的 profile 补装宿主依赖树（安装纪律，需求 7.1.1）；
 * 宿主准入不读该键，此判据与准入无关。
 *
 * @param {object} manifest - 已解析的 `package.json`。
 * @returns {{ range?: string, members?: string[], dshPeers: string[], problems: string[] }} 支持集合或失败原因。
 */
export function readSupportSet(manifest) {
  const problems = [];
  const peers = manifest.peerDependencies ?? {};
  const dshPeers = Object.keys(peers).filter(dshPeerName);
  // 条数以清单实际为准：脚本不另存条数锚——增减 peer 的基线
  // 锚在 test/host-compat.test.mjs；这里只守「至少一条、全部同串」的清单内部
  // 自洽。
  if (dshPeers.length === 0) {
    problems.push('包清单没有 dsh peer 声明——支持集合无从谈起');
  }
  const ranges = new Set(dshPeers.map((name) => peers[name]));
  if (ranges.size !== 1) {
    problems.push(`dsh peer 声明不一致（${String(dshPeers.length)} 条未逐字符相同）：${[...ranges].map((range) => JSON.stringify(range)).join('、')}`);
  }
  if (Object.hasOwn(manifest.engines ?? {}, 'dsh')) {
    problems.push('包清单声明了 engines.dsh——宿主的兼容决定会改由它单独作出并忽略 peer，支持集合因此失效');
  }
  // optional peer 标记（安装纪律守卫）：每条 peer 都必须恰为 {"optional":true}——
  // pnpm 的 autoInstallPeers 只补装 non-optional peer，缺标记即恢复「安装本包带入
  // 整套宿主依赖树并要求五项脚本授权」的旧缺陷（需求 7.1.1）。宿主准入（本文件
  // 下文的官方判定）只读 peerDependencies 原文、不读该键，此判据与准入无关。
  const meta = manifest.peerDependenciesMeta;
  if (meta === undefined) {
    problems.push('包清单缺少 peerDependenciesMeta——每条 peer 都须恰为 {"optional":true}，否则开启自动补齐的 profile 安装会补装宿主依赖树');
  } else if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
    problems.push(`peerDependenciesMeta 必须是对象（实际：${Array.isArray(meta) ? '数组' : typeof meta}）`);
  } else {
    const metaNames = Object.keys(meta);
    const missing = Object.keys(peers).filter((name) => !metaNames.includes(name));
    const extra = metaNames.filter((name) => !Object.hasOwn(peers, name));
    if (missing.length > 0) problems.push(`peerDependenciesMeta 缺少 peer 条目：${missing.join('、')}`);
    if (extra.length > 0) problems.push(`peerDependenciesMeta 含非 peer 条目：${extra.join('、')}`);
    for (const name of metaNames.filter((entry) => Object.hasOwn(peers, entry))) {
      const value = meta[name];
      const exact = typeof value === 'object' && value !== null && !Array.isArray(value)
        && Object.keys(value).length === 1 && value.optional === true;
      if (!exact) {
        problems.push(`peerDependenciesMeta[${JSON.stringify(name)}] 必须恰为 {"optional":true}`
          + `（实际：${JSON.stringify(value) ?? String(value)}）`);
      }
    }
  }
  const range = dshPeers.length > 0 ? peers[dshPeers[0]] : undefined;
  const members = typeof range === 'string'
    ? range.split('||').map((item) => item.trim()).filter((item) => item.length > 0)
    : [];
  if (typeof range === 'string') {
    if (members.length === 0) {
      problems.push(`peer 支持集合为空：${JSON.stringify(range)}`);
    } else {
      const inexact = members.filter((item) => !EXACT_MEMBER.test(item));
      if (inexact.length > 0) {
        problems.push(`peer 支持集合含非精确项 ${inexact.map((item) => JSON.stringify(item)).join('、')}`
          + '——集合成员必须逐项为 0.2.2-rc.N 或已纳入的正式 0.2.2，范围写法（如 * / ^0.2.2）不算支持集合');
      }
      if (new Set(members).size !== members.length) problems.push('peer 支持集合重复列同一版本');
    }
  }
  return { range, members, problems, dshPeers };
}

/**
 * 跑一遍兼容声明与解析来源检查。
 *
 * @param {object} options - 输入。
 * @param {string} [options.root] - 本包仓根（读 `package.json`）。
 * @param {string | undefined} options.hostRoot - 宿主安装树根或其 `node_modules`。
 * @param {string | undefined} options.hostVersion - CI 显式安装的精确宿主版本；省略时读树内版本并注明来源。
 * @param {'host' | 'profile'} [options.leafLayout] - `dependencies` 的安装形态：`host` 要求宿主树顶层副本；`profile` 允许插件安装位置的同版本地副本。
 * @param {string | undefined} [options.pluginRoot] - `profile` 形态下插件安装目录（解析本地副本的基准）。
 * @param {boolean} [options.quiet] - 不打印。
 * @returns {Promise<{ ok: boolean, code: number, out: string, lines: string[] }>} 结果；`code` 2 表示环境不足。
 */
export async function checkHostCompat({ root = MODULE_ROOT, hostRoot, hostVersion, leafLayout = 'host', pluginRoot, quiet = false } = {}) {
  const lines = [];
  const say = (line) => {
    lines.push(line);
    if (!quiet) console.log(line);
  };
  const done = (ok, code) => ({ ok, code, out: lines.join('\n'), lines });
  if (leafLayout !== 'host' && leafLayout !== 'profile') {
    say(`SKIP 未知的叶子依赖形态「${String(leafLayout)}」——只接受 host 或 profile`);
    return done(false, 2);
  }

  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const { range, members, problems, dshPeers } = readSupportSet(manifest);
  if (problems.length > 0) {
    for (const item of problems) say(`FAIL 包清单 ${item}`);
    return done(false, 1);
  }
  say(`OK   支持集合 ${members.join(' / ')}（${String(dshPeers.length)} 条 dsh peer 逐字符相同——清单实际条数）`);
  say(`OK   ${String(Object.keys(manifest.peerDependencies ?? {}).length)} 条 peer 全部标记 optional（开启自动补齐的 profile 不补装宿主依赖树）`);

  if (hostRoot === undefined) {
    say('SKIP 宿主根未指定（--host-root）——官方准入判定与解析来源检查都只对给定安装树成立');
    return done(false, 2);
  }
  const normalized = normalizeHostRoot(hostRoot);
  if (normalized === undefined) {
    say(`SKIP 宿主根不可用（${hostRoot} 下没有 @deepseek-ai/dsh）——环境不足，不是判据失败`);
    return done(false, 2);
  }
  const { treeRoot, modules } = normalized;
  const modulesReal = realpathSync(modules);
  const isUnderHostTree = (real) => real === modulesReal || real.startsWith(`${modulesReal}${sep}`);

  /** 以某个安装位置为解析基准，返回“解析一次裸包名”的函数。 */
  const resolverFor = (base) => {
    const requireBase = createRequire(join(base, 'package.json'));
    return (name) => {
      const tryResolve = (specifier) => {
        try {
          return requireBase.resolve(specifier);
        } catch {
          return undefined;
        }
      };
      // 先走包清单（`@deepseek-ai/dsh` 只导出子路径、没有根入口），入口文件失败时退回包目录。
      let manifestPath = tryResolve(`${name}/package.json`);
      const entry = tryResolve(name);
      if (manifestPath === undefined && entry !== undefined) {
        let dir = dirname(entry);
        while (!existsSync(join(dir, 'package.json'))) {
          const parent = dirname(dir);
          if (parent === dir) break;
          dir = parent;
        }
        if (existsSync(join(dir, 'package.json'))) manifestPath = join(dir, 'package.json');
      }
      if (manifestPath === undefined) return { error: '不可解析（无包清单且无根入口）' };
      const real = realpathSync(dirname(manifestPath));
      let version;
      try {
        version = JSON.parse(readFileSync(join(real, 'package.json'), 'utf8')).version;
      } catch (error) {
        return { error: `包清单不可读（${error instanceof Error ? error.message : String(error)}）` };
      }
      return { real, entry, version };
    };
  };
  const resolvePackage = resolverFor(treeRoot);

  let bad = 0;
  const fail = (line) => {
    bad += 1;
    say(`FAIL ${line}`);
  };

  // ── 官方准入判定 ──────────────────────────────────────────────────────────
  // 只取宿主树里的官方实现，不复制它的判定逻辑；宿主版本以显式传入值为准。
  const appBoot = resolvePackage('@deepseek-ai/dsh-app-boot');
  if (appBoot.error !== undefined || appBoot.entry === undefined) {
    fail(`宿主树里的 @deepseek-ai/dsh-app-boot ${appBoot.error ?? '没有可加载的入口'}——官方准入判定无从执行`);
    return done(false, 1);
  }
  if (!members.includes(appBoot.version)) {
    say(`NOTE 宿主树 @deepseek-ai/dsh-app-boot@${appBoot.version} 与支持集合不同代，仅用于判定口径`);
  }
  const { evaluatePluginCompatibility } = await import(pathToFileURL(appBoot.entry).href);

  // 官方判定的未满足项字段按宿主代际而异：0.2.1 线支持集叫 `requirements`
  //（含 engines.dsh 决定），0.2.0-rc.2 树叫 `peers`，0.2.2 线树以实测形态为准
  //（rc.1 实测仍为 `requirements`）。检查器取宿主树自己的判定实现，归一各
  // 形态——否则把它指向集合外树时会在「宿主版本不在支持集合内」这条**正确
  // 失败**出现之前先 TypeError 崩溃，可读失败变崩溃。已知形态全部
  // 缺席＝形态再变，同样按可读失败暴露。
  const unmetOf = (issue) => issue.requirements ?? issue.peers ?? null;

  for (const version of members) {
    const issue = evaluatePluginCompatibility(manifest, {}, version);
    if (issue === undefined) say(`OK   放行 dsh ${version}（官方判定无未满足要求）`);
    else fail(`放行 dsh ${version}：官方判定仍要求 ${JSON.stringify(unmetOf(issue))}`);
  }
  for (const [version, label] of REJECTED_BOUNDARIES) {
    if (members.includes(version)) {
      fail(`拒载反例 ${version}（${label}）不该出现在支持集合里`);
      continue;
    }
    const issue = evaluatePluginCompatibility(manifest, {}, version);
    if (issue === undefined) {
      fail(`拒载 dsh ${version}（${label}）：官方判定放行，集合外宿主因此可以装载本包`);
      continue;
    }
    const unmetMap = unmetOf(issue);
    if (unmetMap === null) {
      fail(`拒载 dsh ${version}（${label}）：官方判定的未满足项形态不可读（requirements／peers 均缺席）`);
      continue;
    }
    const unmet = Object.keys(unmetMap);
    const offPeer = unmet.filter((name) => !dshPeers.includes(name) || unmetMap[name] !== range);
    if (offPeer.length > 0) fail(`拒载 dsh ${version}（${label}）：未满足项不是 ${String(dshPeers.length)} 条 dsh peer 原文（${offPeer.join('、')}）`);
    else if (Object.hasOwn(unmetMap, 'engines.dsh')) fail(`拒载 dsh ${version}（${label}）：拒载来自 engines.dsh`);
    else if (issue.exempted) fail(`拒载 dsh ${version}（${label}）：判定带版本豁免，不能作为集合外拒载证据`);
    else if (unmet.length !== dshPeers.length) fail(`拒载 dsh ${version}（${label}）：未满足项 ${String(unmet.length)} 条，应覆盖全部 ${String(dshPeers.length)} 条 peer`);
    else say(`OK   拒载 dsh ${version}（${label}）：${String(dshPeers.length)} 条 dsh peer 未满足，无 engines.dsh、无豁免`);
  }

  // ── 实际解析来源 ──────────────────────────────────────────────────────────
  const dshPkg = resolvePackage('@deepseek-ai/dsh');
  if (dshPkg.error !== undefined) {
    fail(`宿主树里的 @deepseek-ai/dsh ${dshPkg.error}`);
    return done(false, 1);
  }
  const expectedVersion = hostVersion ?? dshPkg.version;
  if (hostVersion !== undefined && dshPkg.version !== hostVersion) {
    fail(`宿主树 dsh 版本 ${dshPkg.version} 与显式要求的 ${hostVersion} 不一致——这次作业装的不是目标宿主`);
  }
  if (!members.includes(expectedVersion)) {
    fail(`宿主版本 ${expectedVersion} 不在支持集合内：本次宿主不是受支持宿主，先核对作业安装的精确版本`);
    return done(false, 1);
  }
  say(`OK   宿主版本 ${expectedVersion}（${hostVersion === undefined ? '取自树内清单' : '显式指定'}），位于支持集合内`);

  /** 解析并核对一个包：必须落在宿主树顶层，版本满足给定判据。 */
  const checkResolved = (name, expected, kind) => {
    const found = resolvePackage(name);
    if (found.error !== undefined) {
      fail(`${kind} ${name} ${found.error}`);
      return;
    }
    const hoisted = realpathSync(join(modulesReal, ...name.split('/')));
    if (found.real !== hoisted) {
      fail(`${kind} ${name} 解析到 ${found.real}，不在宿主树顶层 ${hoisted}——混树或重复副本`);
      return;
    }
    const verdict = expected(found.version);
    if (verdict !== undefined) {
      fail(`${kind} ${name}@${found.version} ${verdict}`);
      return;
    }
    say(`OK   ${kind} ${name}@${found.version} 来自宿主树顶层`);
  };

  for (const name of dshPeers) {
    checkResolved(name, (version) => (version === expectedVersion ? undefined : `不是宿主版本 ${expectedVersion}`), 'dsh peer');
  }

  // 配套依赖分两类：peer 形态（cordis / timer）必须来自宿主树；`dependencies` 按形态判。
  const semver = createRequire(join(appBoot.real, 'package.json'))('semver');
  const inRange = (declared) => (version) => (semver.satisfies(version, declared, { includePrerelease: true })
    ? undefined
    : `不满足声明范围 ${declared}`);
  const peerLeaf = Object.entries(manifest.peerDependencies ?? {}).filter(([name]) => !dshPeerName(name));
  for (const [name, declared] of peerLeaf) {
    checkResolved(name, inRange(declared), '配套 peer');
  }

  // `dependencies`：host 形态按宿主树顶层判；profile 形态允许同版本地副本。
  const dependencies = Object.entries(manifest.dependencies ?? {});
  const resolveFromPlugin = leafLayout === 'profile' && pluginRoot !== undefined ? resolverFor(pluginRoot) : undefined;
  if (leafLayout === 'profile') {
    say(`NOTE 叶子依赖形态 profile${resolveFromPlugin === undefined ? '（未给 --plugin-root，仍按宿主树判）' : `，插件安装位置 ${pluginRoot}`}`);
  }
  for (const [name, declared] of dependencies) {
    const local = resolveFromPlugin?.(name);
    if (local === undefined || local.error !== undefined || isUnderHostTree(local.real)) {
      // 无法从插件位置解析、或插件位置解析回宿主树本身：仍按宿主树顶层判（最严的一档）。
      checkResolved(name, inRange(declared), '叶子依赖');
      continue;
    }
    // 插件安装位置的本地副本：路径不同不算失败，版本必须与宿主同名包相同并满足范围。
    const hostCopy = join(modulesReal, ...name.split('/'), 'package.json');
    let hostVersionOfLeaf;
    try {
      hostVersionOfLeaf = JSON.parse(readFileSync(hostCopy, 'utf8')).version;
    } catch {
      hostVersionOfLeaf = undefined;
    }
    if (hostVersionOfLeaf === undefined) {
      fail(`叶子依赖 ${name} 解析到插件安装位置 ${local.real}，但宿主树没有同名包 ${hostCopy}，无法证明同版`);
      continue;
    }
    if (local.version !== hostVersionOfLeaf) {
      fail(`叶子依赖 ${name}@${local.version}（插件安装位置）与宿主同名包 ${hostVersionOfLeaf} 不同版`);
      continue;
    }
    const verdict = inRange(declared)(local.version);
    if (verdict !== undefined) {
      fail(`叶子依赖 ${name}@${local.version} ${verdict}`);
      continue;
    }
    say(`OK   叶子依赖 ${name}@${local.version} 来自插件安装位置，与宿主同名包同版（按 profile 形态接受）`);
  }

  say('');
  say(bad === 0
    ? `兼容检查通过：支持集合 ${String(members.length)} 项放行、集合外 ${String(REJECTED_BOUNDARIES.length)} 项拒载、`
      + `${String(dshPeers.length)} 个 dsh peer 与 ${String(peerLeaf.length)} 项配套 peer 在宿主树 ${expectedVersion} 上同代同树、`
      + `${String(dependencies.length)} 项 dependencies 按 ${leafLayout} 形态核对。`
      + '（本检查只覆盖给定宿主树的解析；已安装插件在真实 runtime 实际取得的路径另由运行期观测核对。）'
    : `兼容检查不通过：${String(bad)} 项。`);
  return done(bad === 0, bad === 0 ? 0 : 1);
}

/** CLI 参数解析：只认四个显式输入，未知参数按用法错误退出。 */
function parseArgs(argv) {
  const value = (flag) => {
    const index = argv.indexOf(flag);
    if (index < 0) return undefined;
    const next = argv[index + 1];
    return next === undefined || next.startsWith('--') ? '' : next;
  };
  return {
    hostRoot: value('--host-root'),
    hostVersion: value('--host-version'),
    leafLayout: value('--leaf-layout'),
    pluginRoot: value('--plugin-root')
  };
}

// CLI 入口：只在直接执行时生效（测试以函数导入，不触发）。
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { hostRoot, hostVersion, leafLayout, pluginRoot } = parseArgs(process.argv.slice(2));
  const usage = '用法：node tools/check-host-compat.mjs --host-root <宿主安装树根或其 node_modules>'
    + ' [--host-version <精确宿主版本>] [--leaf-layout <host|profile>] [--plugin-root <插件安装目录>]';
  if (hostRoot === undefined || hostRoot === '' || hostVersion === '' || leafLayout === '' || pluginRoot === '') {
    console.error(usage);
    process.exit(2);
  }
  const result = await checkHostCompat({
    hostRoot,
    hostVersion: hostVersion === undefined ? undefined : hostVersion,
    leafLayout: leafLayout === undefined ? 'host' : leafLayout,
    pluginRoot: pluginRoot === undefined ? undefined : pluginRoot
  });
  process.exit(result.code);
}
