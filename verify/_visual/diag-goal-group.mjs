#!/usr/bin/env node
/** 一次性诊断：进入插件设置卡→展开「目标继续」组→转储全部 input id/类型与组内文本。 */
import { launch, openPage, evaluate, waitFor, findBrowser } from './cdp.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, resolve } from 'node:path';

/** 仓根解析（DOC-PUBLIC-VERIFY）：优先 `DSAT_REPO_ROOT` 环境变量（绝对路径；
 * 相对值按脚本位置解析），缺省按脚本位置（verify/_visual/ 上两级）解析——
 * 不落维护者机器的绝对路径。URL 文件（.local/tmp/goal-visual-021-url.txt）
 * 内容为已在运行的隔离实例页面地址，由启动实例的一方写入。cdp.mjs 零依赖
 * （无宿主包），本脚本不需要 DSAT_HOST_MODULES。 */
const envRoot = process.env.DSAT_REPO_ROOT;
const scriptDir = fileURLToPath(new URL('./', import.meta.url));
const repoRoot = envRoot !== undefined && envRoot.trim() !== ''
  ? (isAbsolute(envRoot) ? resolve(envRoot) : resolve(scriptDir, envRoot))
  : resolve(scriptDir, '..', '..');
const url = readFileSync(join(repoRoot, '.local', 'tmp', 'goal-visual-021-url.txt'), 'utf8').trim();
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const browser = await launch(await findBrowser(), ['--lang=zh-CN']);
const p = await openPage(browser.port, url);
await waitFor(p, 'document.querySelectorAll("button,[role=button]").length', (n) => n > 0, 15000);
await sleep(1500);
const click = (sel) => evaluate(p, `(() => { const t = ${sel}; if (t) { t.click(); return 'clicked'; } return 'missing'; })()`);
console.log('nav1:', await click(`[...document.querySelectorAll('button,[role=button],a')].find((n) => (n.getAttribute('aria-label') || '') === '插件')`));
await sleep(2500);
console.log('nav2:', await click(`[...document.querySelectorAll('*')].find((n) => /^查看 (异步工具|dsh-async-tools)$/.test((n.getAttribute('aria-label') || '').trim()))`));
await sleep(3000);
await waitFor(p, 'document.querySelector("[data-plugin-config]") !== null', (v) => v === true, 15000);
console.log('group:', await click(`[...document.querySelectorAll('[data-plugin-config] button,[role=button]')].find((n) => (n.getAttribute('aria-label') || n.textContent || '').trim().startsWith('目标继续'))`));
await sleep(1200);
const dump = await evaluate(p, `(() => {
  const inputs = [...document.querySelectorAll('[data-plugin-config] input')].map((i) => ({ id: i.id || '(no-id)', type: i.type, name: i.name || '' }));
  const goalish = [...document.querySelectorAll('[data-plugin-config] *')].filter((n) => /目标继续|agentManageGoal|继续已停止/.test(n.textContent || '') && n.children.length === 0).slice(0, 12).map((n) => ({ tag: n.tagName, cls: String(n.className).slice(0, 60), text: (n.textContent || '').trim().slice(0, 120) }));
  const groups = [...document.querySelectorAll('[data-plugin-config] [class*=group],[data-plugin-config] details,[data-plugin-config] section')].map((n) => (n.getAttribute('aria-label') || n.textContent || '').trim().slice(0, 40)).filter(Boolean).slice(0, 25);
  return { inputCount: inputs.length, inputs: inputs.slice(0, 45), goalish, groups };
})()`);
console.log(JSON.stringify(dump, null, 2));
try { p.close(); } catch {}
try { browser.close(); } catch {}
