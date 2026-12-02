#!/usr/bin/env node
/** 一次性诊断：进入插件设置卡→展开「目标继续」组→转储全部 input id/类型与组内文本。 */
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
// 展开感知（防折叠假象）：目标继续组默认展开（FIELD_GROUPS open:true）——只在
// aria-expanded=false 时点击；点前已展开却再点一次＝把组折起来，region 真卸载
// （GroupShell 只在 open 时渲染 children），转储就成了「组内容为空」的假红。
console.log('group:', await evaluate(p, `(() => {
  const h = [...document.querySelectorAll('[data-plugin-config] button[aria-expanded]')]
    .find((n) => (n.getAttribute('aria-label') || n.textContent || '').trim().startsWith('目标继续'));
  if (!h) return 'missing';
  if (h.getAttribute('aria-expanded') === 'true') return 'already-open';
  h.click();
  return 'clicked-open';
})()`));
await sleep(1200);
console.log('expanded-after:', await evaluate(p, `(() => {
  const h = [...document.querySelectorAll('[data-plugin-config] button[aria-expanded]')]
    .find((n) => (n.getAttribute('aria-label') || n.textContent || '').trim().startsWith('目标继续'));
  return h ? h.getAttribute('aria-expanded') : 'missing';
})()`));
const dump = await evaluate(p, `(() => {
  const inputs = [...document.querySelectorAll('[data-plugin-config] input')].map((i) => ({ id: i.id || '(no-id)', type: i.type, name: i.name || '' }));
  const switches = [...document.querySelectorAll('[data-plugin-config] [role=switch]')].map((b) => ({ id: b.id || '(no-id)', label: b.getAttribute('aria-label'), checked: b.getAttribute('aria-checked') }));
  const goalish = [...document.querySelectorAll('[data-plugin-config] *')].filter((n) => /目标继续|agentManageGoal|继续已停止/.test(n.textContent || '') && n.children.length === 0).slice(0, 12).map((n) => ({ tag: n.tagName, cls: String(n.className).slice(0, 60), text: (n.textContent || '').trim().slice(0, 120) }));
  const groups = [...document.querySelectorAll('[data-plugin-config] [class*=group],[data-plugin-config] details,[data-plugin-config] section')].map((n) => (n.getAttribute('aria-label') || n.textContent || '').trim().slice(0, 40)).filter(Boolean).slice(0, 25);
  return { inputCount: inputs.length, inputs: inputs.slice(0, 45), switches, goalish, groups };
})()`);
console.log(JSON.stringify(dump, null, 2));
try { p.close(); } catch {}
try { browser.close(); } catch {}
