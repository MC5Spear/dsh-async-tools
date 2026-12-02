/**
 * 装卸与升级生命周期检查（0.2.1 线候选 `async_goal` 实例验证第 1 腿；需求 §8.5
 * 前置——安装生命周期）。
 *
 * 受限沙箱下 node→node 派生被拒（EPERM），实例进程（共用实例管理器、官方
 * plugin CLI、手动重启的宿主）一律由调用方经 async_run 在宿主侧托管；本脚本只
 * 做零子进程检查，按 `--step` 分段：
 *
 * - `boot`：全新实例装候选后——插件设置命名空间在场（宿主行装载）、
 *   `agentManageGoal` 默认关、网关健康；
 * - `upgraded`：官方 CLI 对同一 HOME 升装候选并手动重启后——安装树 `lib/goal.js`
 *   摘要与候选包逐字一致（两候选版本号字符串相同，不能靠版本号判定升级）、
 *   命名空间在场、原生 goals 直驱（create/get/clear）可用；
 * - `removed`：`plugin remove` 并手动重启后——宿主公告正常、本包命名空间
 *   （async-tools-host／async-tools-goal）全部缺席、原生 goals 直驱照常。
 *
 * 用法：node verify/probe-goal-inst-1-lifecycle.mjs --step boot|upgraded|removed
 *   --credentials <boot 助手写的 json> [--home <实例 HOME>] [--candidate <tgz>]
 *   [--old <旧 tgz>] [--cwd <会话目录>] [--evidence <目录>]
 * 候选包／旧包／证据目录的缺省按仓根解析（优先 `DSAT_REPO_ROOT` 环境变量，缺省
 * 按脚本位置）——不落维护者机器的绝对路径；复跑时按需显式传参。
 * 每步证据落 `<evidence>/lifecycle-<step>.json`；退出码 0＝通过，1＝FAIL。
 *
 * @module verify/probe-goal-inst-1-lifecycle
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { LOCAL_DIR } from '../tools/_local-config.mjs';
import { InstanceClient } from './probe-goal-inst-rpc.mjs';
import { readTar } from './probe-goal-inst-mock.mjs';

// 仓根解析（与 DOC-PUBLIC-VERIFY 同一处理方式）：优先 `DSAT_REPO_ROOT`（绝对路径；
// 相对值按脚本位置解析），缺省按脚本位置（verify/ 上一级）解析。
const SCRIPT_DIR = fileURLToPath(new URL('./', import.meta.url));
const envRoot = process.env.DSAT_REPO_ROOT;
const REPO_ROOT = envRoot !== undefined && envRoot.trim() !== ''
  ? (isAbsolute(envRoot) ? resolve(envRoot) : resolve(SCRIPT_DIR, envRoot))
  : resolve(SCRIPT_DIR, '..');

const args = process.argv.slice(2);
const rawArg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const argOf = (name, fallback) => {
  const v = rawArg(name, undefined);
  return v === undefined ? fallback : resolve(v);
};
const STEP = rawArg('step', undefined);
const CREDENTIALS = argOf('credentials', undefined);
const HOME = argOf('home', undefined);
const CANDIDATE = argOf('candidate', join(REPO_ROOT, LOCAL_DIR, 'tmp', 'candidates-20261121', 'dsh-async-tools-0.2.9-alpha.7+dsh.0.2.1-rc.tgz'));
const OLD_TGZ = argOf('old', join(REPO_ROOT, LOCAL_DIR, 'tmp', 'fix-021', 'dsh-async-tools-0.2.9-alpha.7+dsh.0.2.1-rc.tgz'));
const CWD = argOf('cwd', join(tmpdir(), 'probe-goal-inst'));
const EVIDENCE = argOf('evidence', join(REPO_ROOT, LOCAL_DIR, 'evidence', 'cand-021-20261121', 'goal-inst'));
if (STEP === undefined || CREDENTIALS === undefined) {
  console.error('需要 --step 与 --credentials');
  process.exit(2);
}
mkdirSync(CWD, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const verdicts = [];
function judge(name, ok, detail = '') {
  verdicts.push({ name, ok: ok === true, detail: String(detail).slice(0, 600) });
  console.log(`${ok === true ? 'PASS ' : 'FAIL '} ${name}${detail === '' ? '' : `  —— ${String(detail).slice(0, 300)}`}`);
}
const credentials = JSON.parse(readFileSync(CREDENTIALS, 'utf8'));
const client = await InstanceClient.create(credentials.tokenUrl);
const evidence = { at: new Date().toISOString(), step: STEP, origin: credentials.origin };

if (STEP === 'boot') {
  const ns = await client.ns('async-tools-host');
  evidence.ns = ns === null ? null : { agentManageGoal: ns.value?.settings?.agentManageGoal };
  judge('1-boot-a 插件设置命名空间在场（宿主行装载）', ns !== null);
  judge('1-boot-b agentManageGoal 默认关', ns?.value?.settings?.agentManageGoal === false,
    `agentManageGoal=${JSON.stringify(ns?.value?.settings?.agentManageGoal)}`);
  const listing = await client.rpc('session/list', { _request: {} });
  judge('1-boot-c 网关健康（session/list ok）', Array.isArray(listing.items));
} else if (STEP === 'upgraded') {
  if (HOME === undefined) { console.error('upgraded 需要 --home'); process.exit(2); }
  // 判据背景：两候选版本号字符串相同（同版本早/晚 builds），不能靠版本号判定
  // 升级；旧 builds 无 lib/goal.js（41 成员），新候选有——升级真实发生以
  // 「goal.js 缺席→在场且与候选逐字一致」＋「text.js 摘要换代」共同证明。
  const installedDir = join(HOME, 'profiles', 'web', 'node_modules', 'dsh-async-tools');
  const oldFiles = readTar(OLD_TGZ);
  const newFiles = readTar(CANDIDATE);
  const sha = (bytes) => sha256(bytes);
  let digestGoalInstalled = 'absent';
  try { digestGoalInstalled = sha(readFileSync(join(installedDir, 'lib', 'goal.js'))); } catch { /* 保留 absent */ }
  const digestGoalNew = sha(newFiles.get('package/lib/goal.js'));
  const digestTextInstalled = sha(readFileSync(join(installedDir, 'lib', 'text.js')));
  const digestTextNew = sha(newFiles.get('package/lib/text.js'));
  const digestTextOld = sha(oldFiles.get('package/lib/text.js'));
  evidence.digests = {
    goalInstalled: digestGoalInstalled, goalCandidate: digestGoalNew,
    textInstalled: digestTextInstalled, textCandidate: digestTextNew, textPrevious: digestTextOld
  };
  judge('1-upg-a 安装树已换成候选（goal.js 缺席→在场且逐字一致；text.js 摘要换代）',
    digestGoalInstalled === digestGoalNew && digestTextInstalled === digestTextNew && digestTextOld !== digestTextNew,
    `goalInstalled=${digestGoalInstalled.slice(0, 12)} goalCandidate=${digestGoalNew.slice(0, 12)}；text 三方=${digestTextOld.slice(0, 6)}/${digestTextInstalled.slice(0, 6)}/${digestTextNew.slice(0, 6)}`);
  const ns = await client.ns('async-tools-host');
  evidence.ns = ns === null ? null : { agentManageGoal: ns.value?.settings?.agentManageGoal };
  judge('1-upg-b 升级后命名空间在场且 agentManageGoal 默认关（键自缺席→在场）',
    ns !== null && ns.value?.settings?.agentManageGoal === false,
    `ns=${String(ns !== null)} agentManageGoal=${JSON.stringify(ns?.value?.settings?.agentManageGoal)}`);
  const session = await client.newSession(undefined, CWD);
  const goal = await client.goalCreate(session, { objective: 'probe upgrade lifecycle goal', maxGoalRounds: 2 });
  const got = await client.goalGet(session);
  const cleared = await client.goalClear(session, { id: goal.ref.id, revision: got.value?.revision ?? goal.ref.revision });
  evidence.nativeGoals = { create: goal, get: got, clear: cleared };
  judge('1-upg-c 升级后原生 goals 直驱可用（create/get/clear）',
    goal?.ref?.id !== undefined && got?.ok === true && cleared?.ok !== false,
    `create=${JSON.stringify(goal).slice(0, 140)} get.ok=${String(got?.ok)}`);
} else if (STEP === 'removed') {
  const nsHost = await client.ns('async-tools-host');
  const nsGoal = await client.ns('async-tools-goal');
  evidence.ns = { host: nsHost === null ? 'absent' : 'present', goal: nsGoal === null ? 'absent' : 'present' };
  judge('1-rem-a 卸载后本包命名空间全部缺席（无设置残留）', nsHost === null && nsGoal === null,
    `host=${String(nsHost !== null)} goal=${String(nsGoal !== null)}`);
  const session = await client.newSession(undefined, CWD);
  const goal = await client.goalCreate(session, { objective: 'probe uninstall residue goal', maxGoalRounds: 2 });
  const got = await client.goalGet(session);
  const cleared = await client.goalClear(session, { id: goal.ref.id, revision: got.value?.revision ?? goal.ref.revision });
  evidence.nativeGoals = { create: goal, get: got, clear: cleared };
  judge('1-rem-b 卸载后原生 goals 直驱照常（宿主目标面无残留影响）',
    goal?.ref?.id !== undefined && got?.ok === true && cleared?.ok !== false);
} else {
  console.error(`未知 step：${STEP}`);
  process.exit(2);
}

writeFileSync(join(EVIDENCE, `lifecycle-${STEP}.json`), `${JSON.stringify({ ...evidence, verdicts }, null, 2)}\n`, 'utf8');
const failures = verdicts.filter((v) => v.ok !== true).length;
console.log(failures === 0 ? `step ${STEP}：全部通过` : `step ${STEP}：${String(failures)} 项 FAIL`);
process.exit(failures === 0 ? 0 : 1);
