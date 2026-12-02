#!/usr/bin/env node
/**
 * 实例引导等待助手（probe-goal-inst 系列；零子进程）。
 *
 * 两种来源：
 * - `--run-dir <管理器运行目录>`：轮询 `manifest.json` 直到 phase=running（或
 *   failed/finished——报错退出），再从私有 `artifacts/stdout.private.log` 抽带
 *   token 的入口 URL。
 * - `--host-log <手动宿主的 stdout 重定向文件>`：轮询文件出现 `dsh web:` URL。
 *
 * 结果写 `--out <json>`：`{tokenUrl, origin, ...}`（文件在 .local 私有区；stdout
 * 只打印脱敏投影——origin 与 runDir，不带 token）。
 *
 * @module verify/probe-goal-inst-boot
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? resolve(args[i + 1]) : undefined;
};
const runDir = argOf('run-dir');
const hostLog = argOf('host-log');
const out = argOf('out');
if ((runDir === undefined) === (hostLog === undefined) || out === undefined) {
  console.error('用法：--run-dir <目录> | --host-log <文件>  +  --out <json>');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const deadline = Date.now() + 300_000;

if (runDir !== undefined) {
  for (;;) {
    let manifest = null;
    try { manifest = JSON.parse(readFileSync(`${runDir}\\manifest.json`, 'utf8')); } catch { /* 尚未写出 */ }
    if (manifest !== null) {
      if (manifest.phase === 'running' && manifest.origin !== null) break;
      if (manifest.phase === 'failed' || manifest.phase === 'finished') {
        console.error(`引导失败：phase=${String(manifest.phase)} stopReason=${String(manifest.stopReason)} failureCode=${String(manifest.failureCode ?? '')}`);
        process.exit(1);
      }
    }
    if (Date.now() > deadline) { console.error('等待管理器实例 running 超时'); process.exit(1); }
    await sleep(2000);
  }
  let tokenUrl = null;
  for (;;) {
    try {
      const text = readFileSync(`${runDir}\\artifacts\\stdout.private.log`, 'utf8');
      const m = text.match(/dsh web:\s*(http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/);
      if (m !== null) { tokenUrl = m[1]; break; }
    } catch { /* 日志尚无 URL */ }
    if (Date.now() > deadline) { console.error('等待入口 URL 超时'); process.exit(1); }
    await sleep(2000);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ runDir, tokenUrl, origin: new URL(tokenUrl).origin }, null, 2), 'utf8');
  console.log(JSON.stringify({ ready: true, origin: new URL(tokenUrl).origin, runDir }));
  process.exit(0);
}

// 手动宿主：stdout 重定向文件里等 URL。
for (;;) {
  let text = '';
  try { text = readFileSync(hostLog, 'utf8'); } catch { /* 文件尚未创建 */ }
  const m = text.match(/dsh web:\s*(http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/);
  if (m !== null) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ hostLog, tokenUrl: m[1], origin: new URL(m[1]).origin }, null, 2), 'utf8');
    console.log(JSON.stringify({ ready: true, origin: new URL(m[1]).origin }));
    process.exit(0);
  }
  if (/Error|EPERM|EADDRINUSE|throw/i.test(text) && Date.now() > deadline - 240_000) {
    console.error(`宿主日志疑似失败，尾部：${text.slice(-800)}`);
    process.exit(1);
  }
  if (Date.now() > deadline) { console.error(`等待宿主 URL 超时，尾部：${text.slice(-400)}`); process.exit(1); }
  await sleep(2000);
}
