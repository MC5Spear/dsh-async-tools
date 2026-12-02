#!/usr/bin/env node
/** 一次性诊断：打开插件页并转储按钮/可访问名/对话框状态＋截图。用法同 probe-goal-visual。 */
import { join, resolve } from 'node:path';
import { launch, openPage, evaluate, waitFor, screenshot } from './cdp.mjs';

const args = process.argv.slice(2);
const urlArg = args.find((a) => a.startsWith('http'));
const shot = args.find((a) => a.startsWith('--shot='))?.slice(7) ?? 'diag-plugins';
const page = null;
const browser = await launch(await (await import('./cdp.mjs')).findBrowser(), ['--lang=zh-CN']);
const p = await openPage(browser.port, urlArg);
await waitFor(p, 'document.querySelectorAll("button,[role=button]").length', (n) => n > 0, 15000);
await new Promise((r) => setTimeout(r, 2000));
const nav = await evaluate(p, `(() => {
  const b = [...document.querySelectorAll('button,[role=button],a')].find((n) => (n.getAttribute('aria-label') || '') === '插件');
  if (b) b.click();
  return b ? 'clicked' : 'no-plugin-nav';
})()`);
console.log('nav:', nav);
await new Promise((r) => setTimeout(r, 3000));
const dump = await evaluate(p, `(() => {
  const labels = [...document.querySelectorAll('button,[role=button],a')]
    .map((n) => (n.getAttribute('aria-label') || n.textContent || '').trim()).filter(Boolean).slice(0, 60);
  const dialogs = [...document.querySelectorAll('[role="dialog"], dialog')].filter((d) => d.getClientRects().length > 0)
    .map((d) => d.textContent.trim().slice(0, 120));
  return { title: document.title, labels, dialogs };
})()`);
console.log(JSON.stringify(dump, null, 2));
await screenshot(p, join(resolve('.'), '.local', 'evidence', 'goal-visual-zh', 'shots', `${shot}.png`));
console.log('shot saved');
try { p.close(); } catch {}
try { browser.close(); } catch {}
