#!/usr/bin/env node
/** 一次性诊断2：展开目标继续组后转储组容器的完整 innerText。 */
import { launch, openPage, evaluate, waitFor, findBrowser } from './cdp.mjs';
import { readGoalVisualUrl } from './_diag-goal-url.mjs';

// 实例 URL 经 _diag-goal-url.mjs 参数化读取（DOC-PUBLIC-VERIFY）：仓根按
// DSAT_REPO_ROOT → DSAT_HOST_MODULES → 脚本相对位置解析，不写死本机路径。
const url = readGoalVisualUrl();
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const browser = await launch(await findBrowser(), ['--lang=zh-CN']);
const p = await openPage(browser.port, url);
await waitFor(p, 'document.querySelectorAll("button,[role=button]").length', (n) => n > 0, 15000);
await sleep(1500);
const click = (sel) => evaluate(p, `(() => { const t = ${sel}; if (t) { t.click(); return 'clicked'; } return 'missing'; })()`);
console.log('nav1:', await click(`[...document.querySelectorAll('button,[role=button],a')].find((n) => (n.getAttribute('aria-label') || '') === '插件')`));
await sleep(4500);
console.log('nav2:', await click(`[...document.querySelectorAll('*')].find((n) => /^查看 (异步工具|dsh-async-tools)$/.test((n.getAttribute('aria-label') || '').trim()))`));
await sleep(5000);
await waitFor(p, 'document.querySelector("[data-plugin-config]") !== null', (v) => v === true, 15000);
// 展开感知（防折叠假象，同 diag-goal-group.mjs）：目标继续组默认展开——只在
// aria-expanded=false 时点击，并在转储前复核仍处展开态。
console.log('group:', await evaluate(p, `(() => {
  const h = [...document.querySelectorAll('[data-plugin-config] button[aria-expanded]')]
    .find((n) => (n.getAttribute('aria-label') || n.textContent || '').trim().startsWith('目标继续'));
  if (!h) return 'missing';
  if (h.getAttribute('aria-expanded') === 'true') return 'already-open';
  h.click();
  return 'clicked-open';
})()`));
await sleep(1200);
const text = await evaluate(p, `(() => {
  const btn = [...document.querySelectorAll('[data-plugin-config] .ats-group-toggle, [data-plugin-config] button')]
    .find((n) => (n.textContent || '').trim().startsWith('目标继续'));
  if (btn === null) return { found: false };
  const region = document.getElementById('ats-group-goalManagement');
  return { found: true, expanded: btn.getAttribute('aria-expanded'), regionPresent: region !== null,
    text: region ? region.innerText.slice(0, 900) : '(region 不在——组处于折叠态，展开后再读)' };
})()`);
console.log(JSON.stringify(text, null, 2));
try { p.close(); } catch {}
try { browser.close(); } catch {}
