/**
 * 探针证据纪律自检（VERIFY-LABEL-EVIDENCE-01，设计 §8.3「复跑对照」）。
 *
 * 由 verify/probe-recovery-identity.mjs 的 `--self-check` 分支调用，也可被套件
 * 层（test/ask-takeover.test.mjs J65）**进程内**直接驱动：受限沙箱禁止
 * node→node 子进程 spawn（EPERM）时，跨进程形态不可用——自检改为驱动与探针
 * 三个写出口**同一实现**的核心模块（verify/probe-evidence.mjs），探针自身的
 * 接线（锁先于写出口、三处出口全走原子写、fault 不读旧记录）由 J58 静态锚
 * 钉住；非受限环境的 CLI 形态（`--self-check --repo …`）另走子进程对照。
 *
 * 自证三件事（设计 §8.3：复跑先种入带旧判据和 skipped 的报告，再以同标签
 * 运行一般故障和并发写入对照，最终只保有取得锁的本次证据）：
 *  ① 同标签一般故障只保留本次记录——旧判据（verdicts）与旧 skipped 不随
 *     fault 收条复活；本进程 SKIP 标记（时刻戳归属核对通过）照常并入。
 *  ② 并发写入对照——锁被他人持有时抢锁失败（返回在用身份）、在用报告字节
 *    不变；释放后复跑可取得锁。
 *  ③ 原子写——写出口后证据目录无 `.tmp-` 残留、报告是完整 JSON。
 *
 * 返回 `{code, results}`：code 0＝全过；1＝有 FAIL；2＝自检装置故障。
 * 全部写入限于给定 repo 的 `.local` 下；自检工作目录收尾整删。
 */
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  acquireLabelLock, releaseLabelLock, writeEvidenceAtomic, buildFaultRecord,
  readEvidenceJson, tmpResidueOf
} from './probe-evidence.mjs';

function makeJudge() {
  const results = [];
  const judge = (name, ok, detail = '') => {
    results.push({ name, ok });
    console.log(`${ok ? 'PASS' : 'FAIL'}  [self-check] ${name}${detail === '' ? '' : `  —— ${detail}`}`);
  };
  return { judge, results };
}

/**
 * @param {object} options - `{repo, label}`：repo＝临时树（自检只写其 .local 下），
 *   label＝自检标签。
 * @returns {object} `{code, results}`。
 */
export function selfCheck({ repo, label }) {
  const { results } = selfCheckCore({ repo, label });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`[self-check] verdicts: ${String(results.length - failed)} PASS / ${String(failed)} FAIL`);
  return { code: failed > 0 ? 1 : 0, results };
}

/** 判据主体：自建 judge（打印口径内聚），返回 {results} 供退出码与断言。 */
function selfCheckCore({ repo, label }) {
  const { judge, results } = makeJudge();
  let work = null;
  try {
    const stamp = `${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}-${process.pid}`;
    work = join(repo, '.local', 'tmp', `reid-selfcheck-${label}-${stamp}`);
    mkdirSync(work, { recursive: true });
    const evidenceDir = join(repo, '.local', 'evidence');
    mkdirSync(evidenceDir, { recursive: true });
    const evidencePath = join(evidenceDir, `probe-recovery-identity-${label}.json`);
    const lockDir = join(evidenceDir, `probe-recovery-identity-${label}.lock`);
    const identity = () => ({
      probe: 'probe-recovery-identity', label, pid: process.pid, at: new Date().toISOString()
    });

    // ① 旧记录不随一般故障复活：种入带旧判据＋skipped 的同标签报告，再按
    //    fault 写出口的同一构造路径落本次记录（探针 finalizeExit 的 fault 分支
    //    即 buildFaultRecord＋writeEvidenceAtomic，见 J58 静态锚⑧）。
    writeFileSync(evidencePath, JSON.stringify({
      label, host: 'old-host', candidate: 'dsh-async-tools-old.tgz',
      verdicts: [{ name: 'RI-1 忙碌窗逐条注入', kind: 'PASS', core: true }],
      skipped: true, reason: 'stale skipped from an old run', at: '2000-01-01T00:00:00.000Z'
    }, null, 2));
    const faultLock = acquireLabelLock(lockDir, identity());
    judge('① fault 写出口先取得标签锁', faultLock.ok, faultLock.ok ? 'ok' : String(faultLock.holder));
    const cleanupSample = { ok: true, stage: 'removal', terminate: { verified: true }, ownership: { matched: true }, removal: { deleted: true } };
    writeEvidenceAtomic(evidencePath, buildFaultRecord({
      label, host: 'self-check-host', faultCode: 2, cleanup: cleanupSample
    }));
    releaseLabelLock(lockDir, { probe: 'probe-recovery-identity', pid: process.pid });
    const afterFault = readEvidenceJson(evidencePath);
    judge('① fault 证据不含旧判据（verdicts 不复活）', afterFault?.verdicts === undefined,
      afterFault?.verdicts !== undefined ? `仍带 ${String(afterFault.verdicts.length)} 条旧判据` : 'ok');
    judge('① fault 证据不含旧 skipped 标记', afterFault?.skipped !== true,
      afterFault?.skipped === true ? '旧 skipped 随 fault 收条复活' : 'ok');
    judge('① fault 收条与清理结果在场', afterFault?.fault?.exitCode === 2
      && afterFault?.cleanup?.ok === true, 'ok');
    judge('① 标签锁已随证据落盘释放', !existsSync(lockDir), 'ok');
    const residue = tmpResidueOf(evidenceDir);
    judge('③ 原子写无 .tmp 残留', residue.length === 0,
      residue.length === 0 ? 'ok' : `残留：${residue.join(', ')}`);

    // ①b SKIP 标记按归属并入：本进程时刻戳核对通过的 skipped 并入 fault 记录；
    //     旧运行残留的 skipped（时刻戳不符）不并入。
    const markedAt = new Date().toISOString();
    const thisRunSkipped = { label, skipped: true, reason: 'no ZAI_API_KEY', at: markedAt };
    const merged = buildFaultRecord({ label, host: 'h', faultCode: 3, cleanup: cleanupSample, skippedThisRun: thisRunSkipped });
    judge('①b 本进程 SKIP 标记并入 fault 记录', merged.skipped === true && merged.reason === 'no ZAI_API_KEY', 'ok');
    const notMerged = buildFaultRecord({ label, host: 'h', faultCode: 2, cleanup: cleanupSample, skippedThisRun: null });
    judge('①b 无本进程 SKIP 时不并入任何 skipped', notMerged.skipped === undefined, 'ok');

    // ② 并发写入对照：他人持锁 → 抢锁失败（返回在用身份）、在用报告不变；
    //    释放后复跑可取得锁。
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, 'PROBE-OWNED'), JSON.stringify(
      { probe: 'probe-recovery-identity', label, pid: process.pid + 1, at: new Date().toISOString() }, null, 2));
    const heldBytes = readFileSync(evidencePath, 'utf8');
    const concurrent = acquireLabelLock(lockDir, identity());
    judge('② 锁被占用时抢锁失败', concurrent.ok === false && /在用：pid=/.test(String(concurrent.holder)),
      String(concurrent.holder));
    judge('② 在用报告字节不变', readFileSync(evidencePath, 'utf8') === heldBytes, 'ok');
    // 他人锁不可被本进程释放（归属不符只留不删）。
    releaseLabelLock(lockDir, { probe: 'probe-recovery-identity', pid: process.pid });
    judge('② 归属不符的锁不被误删', existsSync(lockDir), 'ok');
    rmSync(lockDir, { recursive: true, force: true });
    const retry = acquireLabelLock(lockDir, identity());
    judge('② 释放锁后同标签复跑可取得锁', retry.ok, retry.ok ? 'ok' : String(retry.holder));
    releaseLabelLock(lockDir, { probe: 'probe-recovery-identity', pid: process.pid });
  } catch (harnessError) {
    console.error(`FAULT：[self-check] 自检装置故障（${String(harnessError instanceof Error ? harnessError.stack : harnessError)}）`);
    results.push({ name: '自检装置自身', ok: false });
  } finally {
    if (work !== null) {
      try { rmSync(work, { recursive: true, force: true }); } catch { /* 临时树由调用方管理 */ }
    }
  }
  return { results };
}
