/**
 * goal-visual 诊断组共用的实例 URL 读取（DOC-PUBLIC-VERIFY）：诊断脚本不写死
 * 维护者机器上的仓库位置。仓根解析次序：
 * 1. 环境变量 `DSAT_REPO_ROOT`（仓根本体，显式优先）；
 * 2. 环境变量 `DSAT_HOST_MODULES`——宿主模块树按标准安装形态位于
 *    `<仓根>` 的 `.local/installs/<树>/node_modules`；路径末端完整匹配
 *    该四段形态时 `.local` 的父目录即仓根，形态不符（其他 `.local` 祖先、
 *    缺树名、非模块尾段、树与模块根之间多层嵌套）时本腿不命中；
 * 3. 缺省按脚本相对位置（本文件在 `<仓根>/verify/_visual/`，上两级即仓根）。
 * 文件约定不变：实例完整登录 URL（首尾空白去除）写在
 * `<仓根>/.local/tmp/goal-visual-022-url.txt`（由共用实例管理器或操作者写入）。
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_DIR } from '../../tools/_local-config.mjs';

const MODULES_DIR = 'node_modules';
const INSTALLS_DIR = 'installs';

/**
 * 从宿主模块树位置推导仓根——只认标准安装形态
 * `<仓根>/.local/installs/<树>/node_modules`（头注次序 2 的承诺），从规范化
 * 路径的**末端**逐段校验：尾段必须是 `node_modules`，向上依次为非退化树名、
 * `installs`、`.local`，四段之外不再上溯。
 * @param {string} hostModules - 宿主模块树路径。
 * @returns {string | undefined} 仓根；形态不符（其他 `.local` 祖先、缺树名、
 *   非模块尾段、树与模块根之间多层嵌套等）时 undefined——本腿不命中、由
 *   调用方回退脚本相对位置。
 */
function rootFromHostModules(hostModules) {
  const abs = resolve(hostModules);
  const tree = basename(dirname(abs));
  const underLocal = basename(dirname(dirname(abs)));
  const localSeg = basename(dirname(dirname(dirname(abs))));
  if (basename(abs) !== MODULES_DIR
    || underLocal !== INSTALLS_DIR
    || localSeg !== LOCAL_DIR
    || tree === '' || tree === INSTALLS_DIR) {
    return undefined;
  }
  return dirname(dirname(dirname(dirname(abs))));
}

/**
 * 解析仓根（头注次序：DSAT_REPO_ROOT → DSAT_HOST_MODULES → 脚本相对位置）。
 * @param {Record<string, string | undefined>} [env] - 环境变量（缺省 `process.env`）。
 * @returns {string} 仓根绝对路径。
 */
export function diagRepoRoot(env = process.env) {
  const explicit = env.DSAT_REPO_ROOT;
  if (typeof explicit === 'string' && explicit.trim() !== '') return resolve(explicit.trim());
  const hostModules = env.DSAT_HOST_MODULES;
  if (typeof hostModules === 'string' && hostModules.trim() !== '') {
    const derived = rootFromHostModules(hostModules.trim());
    if (derived !== undefined) return derived;
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/**
 * 读 goal-visual 诊断组的实例登录 URL。
 * @param {Record<string, string | undefined>} [env] - 环境变量（缺省 `process.env`）。
 * @returns {string} 完整登录 URL（首尾空白去除）。
 * @throws {Error} URL 文件缺席或不可读——错误点名解析出的仓根与解析次序，便于
 *   把 URL 写进约定文件或改设 `DSAT_REPO_ROOT`。
 */
export function readGoalVisualUrl(env = process.env) {
  const root = diagRepoRoot(env);
  const file = join(root, LOCAL_DIR, 'tmp', 'goal-visual-022-url.txt');
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    const code = error instanceof Error ? error.code : String(error);
    throw new Error(`goal-visual 诊断读不到实例 URL 文件：${file}（${String(code)}）。`
      + '仓根解析次序＝DSAT_REPO_ROOT → DSAT_HOST_MODULES（'
      + LOCAL_DIR + '/installs 标准形态的仓根）→ 脚本相对位置（本次解析为 ' + root + '）。'
      + '把实例完整登录 URL 写进该约定文件，或设 DSAT_REPO_ROOT 指向仓根。');
  }
  return raw.trim();
}
