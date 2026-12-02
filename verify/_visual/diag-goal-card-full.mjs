#!/usr/bin/env node
/** 一次性诊断（不入仓）：设置卡全场转储——每组子节点数、全部 role=switch、
 * 全部 #plugin-config-* id、goal 组原始 HTML、页面 console 错误。鉴别
 * 「全部开关缺席」vs「仅目标继续组空」。 */
import { launch, openPage, evaluate, waitFor, findBrowser } from './cdp.mjs';
import { readGoalVisualUrl } from './_diag-goal-url.mjs';

// 实例 URL 经 _diag-goal-url.mjs 参数化读取（DOC-PUBLIC-VERIFY）：仓根按
// DSAT_REPO_ROOT → DSAT_HOST_MODULES → 脚本相对位置解析，不写死本机路径。
const url = readGoalVisualUrl();
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const browser = await launch(await findBrowser(), ['--lang=zh-CN']);
const p = await openPage(browser.port, url);
const errors = [];
p.onConsole?.forEach?.(() => {});
if (typeof p.on === 'function') p.on('Runtime.consoleAPICalled', (e) => {
  if (['error', 'warning'].includes(e.type)) errors.push(String(e.args?.map((a) => a.value ?? a.description ?? '').join(' ')).slice(0, 300));
});
await waitFor(p, 'document.querySelectorAll("button,[role=button]").length', (n) => n > 0, 15000);
await sleep(1500);
const click = (sel) => evaluate(p, `(() => { const t = ${sel}; if (t) { t.click(); return 'clicked'; } return 'missing'; })()`);
console.log('nav1:', await click(`[...document.querySelectorAll('button,[role=button],a')].find((n) => (n.getAttribute('aria-label') || '') === '插件')`));
await sleep(4500);
console.log('nav2:', await click(`[...document.querySelectorAll('*')].find((n) => /^查看 (异步工具|dsh-async-tools)$/.test((n.getAttribute('aria-label') || '').trim()))`));
await sleep(5000);
await waitFor(p, 'document.querySelector("[data-plugin-config]") !== null', (v) => v === true, 15000);
// 展开全部收起组（渐进披露：默认收起组不渲染字段）＋目标开关在场判定
console.log('expand collapsed groups:', await evaluate(p, `(() => {
  const heads = [...document.querySelectorAll('[data-plugin-config] button[aria-expanded]')].filter((b) => b.getAttribute('aria-expanded') === 'false');
  heads.forEach((h) => h.click());
  return heads.length;
})()`));
await sleep(1200);
console.log('goal switch verdict:', await evaluate(p, `(() => {
  const h = [...document.querySelectorAll('[data-plugin-config] button[aria-expanded]')]
    .find((n) => (n.getAttribute('aria-label') || n.textContent || '').trim().startsWith('目标继续'));
  const sw = document.getElementById('plugin-config-agentManageGoal');
  return { expanded: h ? h.getAttribute('aria-expanded') : 'head-missing',
    switchPresent: sw !== null, switchRole: sw ? sw.getAttribute('role') : null,
    switchChecked: sw ? sw.getAttribute('aria-checked') : null };
})()`));
const dump = await evaluate(p, `(() => {
  const root = document.querySelector('[data-plugin-config]');
  const switches = [...document.querySelectorAll('[data-plugin-config] [role=switch]')].map((b) => ({ id: b.id || '(no-id)', label: b.getAttribute('aria-label'), checked: b.getAttribute('aria-checked') }));
  const ids = [...document.querySelectorAll('[data-plugin-config] [id^="plugin-config-"]')].map((n) => ({ id: n.id, tag: n.tagName, role: n.getAttribute('role') || '' }));
  const inputs = [...document.querySelectorAll('[data-plugin-config] input')].map((i) => ({ id: i.id || '(no-id)', type: i.type }));
  const goalHtml = (() => { const g = document.getElementById('ats-group-goalManagement'); return g ? g.outerHTML.slice(0, 1200) : 'REGION MISSING'; })();
  const groupHeads = [...document.querySelectorAll('[data-plugin-config] button[aria-expanded]')].map((b) => ({ label: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 24), expanded: b.getAttribute('aria-expanded'), controls: b.getAttribute('aria-controls') }));
  return { switches, ids, inputs, goalHtml, groupHeads, textSample: (root?.textContent || '').slice(0, 200) };
})()`);
console.log(JSON.stringify({ dump, errors: errors.slice(0, 8) }, null, 2));
try { p.close(); } catch {}
try { browser.close(); } catch {}
