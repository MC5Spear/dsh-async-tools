/**
 * 目标继续实例验证的共享纯函数件（verify/probe-goal-inst-*.mjs 用；需求 §8.5
 * 实例腿）。本模块零子进程、零监听——可直接在受限沙箱下随阶段脚本运行。
 *
 *  1. tar 读取与候选文案提取——从候选 tgz 里抽 `lib/text.js` 并以 data URL 动态
 *     import（该模块零外部依赖），取两语期望文案（`tool.goal.description` 与
 *     `goal.continuation`）；期望值与被测实例同源（候选包本身），不以工作树
 *     漂移版冒充。
 *  2. `writeNogoalPatch`——start 期 --patch 用的 insert-only 预设补丁：插入一个
 *     无工具 persona 预设（照 model-test.patch.yml 的 echo 预设已验证形态），
 *     作「组合无原生目标工具」的不合资格对照会话；不含秘密。
 *
 * mock 模型守护进程另见 `verify/probe-goal-inst-mockd.mjs`（需监听端口，由
 * async_run 托管运行；本模块不监听）。
 *
 * @module verify/probe-goal-inst-mock
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

// ── tar 读取（npm tarball 子集：普通文件＋目录，USTAR 长名兼容前缀）────────

/**
 * 读 tgz 内全部普通文件。
 * @param {string} tgzPath - 包路径。
 * @returns {Map<string, Buffer>} 成员名（`package/...`）到内容。
 */
export function readTar(tgzPath) {
  const tar = gunzipSync(readFileSync(tgzPath));
  const files = new Map();
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const str = (s, n) => header.subarray(s, s + n).toString('utf8').split('\0')[0];
    const name = [str(345, 155), str(0, 100)].filter(Boolean).join('/');
    const type = str(156, 1);
    const size = Number.parseInt(str(124, 12).trim(), 8);
    if (type === '' || type === '0') files.set(name.replace(/^\.\//, ''), tar.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * 从候选包取两语期望文案（描述／指引）与版本号。
 * @param {string} tgzPath - 候选 tgz 路径。
 * @returns {Promise<{version: string, en: {description: string, guidance: string},
 *   zh: {description: string, guidance: string}}>} 期望文案。
 */
export async function candidateTexts(tgzPath) {
  const files = readTar(tgzPath);
  const pkg = JSON.parse(files.get('package/package.json').toString('utf8'));
  const source = files.get('package/lib/text.js').toString('utf8');
  const mod = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);
  return {
    version: String(pkg.version),
    en: {
      description: mod.t('en', 'tool.goal.description'),
      guidance: mod.t('en', 'goal.continuation')
    },
    zh: {
      description: mod.t('zh', 'tool.goal.description'),
      guidance: mod.t('zh', 'goal.continuation')
    }
  };
}

// ── start 期补丁：无目标工具的对照预设（insert-only；无秘密）────────────────

/**
 * 写 insert-only 补丁：`probe-nogoal` 预设（persona complete、零工具、零文件
 * 上下文）——组合里没有官方 tool-goal，用作「不合资格会话」对照（8.5 第 1 行
 * 「无原生目标工具」负例）。
 * @param {string} target - 补丁落盘路径。
 * @returns {string} 落盘路径。
 */
export function writeNogoalPatch(target) {
  const text = `# probe-goal-inst 一次性补丁：插入无目标工具的对照预设（无秘密）。
# 只 insert 新行，不改任何既有行；模型路由由探针在实例内经 settings RPC 配置。
- insert:
    - id: probe-nogoal-preset
      name: "@deepseek-ai/dsh-agent-preset"
      config:
        id: probe-nogoal
        name: probe nogoal
        description: 无工具对照预设，仅供目标继续实例验证；不加载工具/技能/文件上下文。
        plugins:
          - id: persona
            name: "@deepseek-ai/dsh-persona"
            config:
              prefix: "You are the goal-probe no-tool control. Reply with exactly: NOGOAL-OK"
              suffix: ""
              complete: true
              includeRuntimeContext: false
`;
  writeFileSync(target, text, 'utf8');
  return target;
}
