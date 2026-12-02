/**
 * 探针证据纪律核心（VERIFY-LABEL-EVIDENCE-01，设计 §8.3）——无顶层副作用，
 * 供 verify/probe-recovery-identity.mjs（三个证据写出口）与其 --self-check
 * 自检（进程内驱动同一实现）共用。
 *
 * 纪律内容（设计 §8.3「证据按本次运行构造」条）：
 *  - 标签独占锁：无 recursive 的单次 mkdir 原子抢锁；未取得者不得覆盖在用
 *    报告（返回在用身份供装置故障说明）；释放前再核 pid＋探针名双身份。
 *  - 原子写：先写同目录临时文件、成功后 rename 顶替——读者不见截断中间态。
 *  - 按本次构造：fault 记录只并入**本进程**先行落盘的 skipped 标记（调用方
 *    以落盘时刻戳核对归属后传入），旧运行残留一律不读不并。
 */
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, renameSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 原子抢标签锁。
 * @param {string} lockDir - 锁目录路径（证据目录下 `probe-recovery-identity-<label>.lock`）。
 * @param {object} identity - `{probe, label, pid, at}`——写入锁内 PROBE-OWNED。
 * @returns {object} `{ok: true}` 或 `{ok: false, holder}`——holder 为在用身份
 *   描述串（pid＋时间；身份不可读时说明疑似残留），供「不得覆盖在用报告」的
 *   装置故障说明。
 */
export function acquireLabelLock(lockDir, identity) {
  try {
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, 'PROBE-OWNED'), JSON.stringify(identity, null, 2));
    return { ok: true };
  } catch {
    let holder;
    try {
      const owned = JSON.parse(readFileSync(join(lockDir, 'PROBE-OWNED'), 'utf8'));
      holder = `（在用：pid=${String(owned.pid)} at=${String(owned.at ?? '?')}）`;
    } catch {
      holder = '（锁目录存在但身份不可读——疑似上次运行异常退出残留）';
    }
    return { ok: false, holder };
  }
}

/**
 * 释放标签锁：删除前再核 pid＋探针名双身份——归属不符只留不删（防误删他人
 * 锁）；释放失败不改变已落盘证据的有效性（残留锁会让下一次同名运行按装置
 * 故障暴露，不静默接管）。
 * @param {string} lockDir - 锁目录路径。
 * @param {object} identity - `{probe, pid}`。
 */
export function releaseLabelLock(lockDir, identity) {
  try {
    const owned = JSON.parse(readFileSync(join(lockDir, 'PROBE-OWNED'), 'utf8'));
    if (owned.pid !== identity.pid || owned.probe !== identity.probe) return;
    rmSync(lockDir, { recursive: true, force: true });
  } catch {
    /* 残留锁交由下一次同名运行的装置故障档暴露 */
  }
}

/**
 * 证据原子写：先写同目录临时文件（进程 pid 后缀）、成功后 renameSync 顶替。
 * rename 前的失败只留 .tmp 残留（不顶替旧报告），下一次成功写出口自然清位。
 * @param {string} evidencePath - 证据 JSON 路径。
 * @param {object} record - 可 JSON 序列化的本次记录。
 */
export function writeEvidenceAtomic(evidencePath, record) {
  const tmp = `${evidencePath}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(record, null, 2));
  renameSync(tmp, evidencePath);
}

/**
 * 构造 fault 位点的本次记录（不读取旧文件）：同标签旧 JSON 只被随后的原子写
 * **替换**、不读取合并——旧判据／skipped 不随 fault 收条复活。唯一并入项是
 * 调用方核验过归属的**本进程** skipped 标记（SKIP 位点先行落盘、随后进入
 * fault 收尾的形态）。
 * @param {object} input - `{label, host, faultCode, cleanup, skippedThisRun?}`。
 * @returns {object} 本次 fault 记录。
 */
export function buildFaultRecord({ label, host, faultCode, cleanup, skippedThisRun = null }) {
  return {
    ...(skippedThisRun ?? {}),
    label,
    host,
    fault: { exitCode: faultCode, at: new Date().toISOString() },
    cleanup
  };
}

/** 读取证据 JSON（自检/核对用）；缺席或不可解析返回 null。 */
export function readEvidenceJson(evidencePath) {
  try {
    return JSON.parse(readFileSync(evidencePath, 'utf8'));
  } catch {
    return null;
  }
}

/** 证据目录内 `.tmp-` 残留清单（原子写自检判据）。 */
export function tmpResidueOf(evidenceDir) {
  try {
    return readdirSync(evidenceDir).filter((name) => name.includes('.tmp-'));
  } catch {
    return [];
  }
}
