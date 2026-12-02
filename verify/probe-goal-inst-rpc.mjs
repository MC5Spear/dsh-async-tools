/**
 * 目标继续实例验证的 RPC 客户端与转录投影（verify/probe-goal-inst-*.mjs 用）。
 *
 * 本模块零子进程——受限沙箱下 node→node 派生被拒（EPERM），实例进程一律由
 * async_run 在宿主侧托管；阶段脚本只经 fetch 与实例/mock 交互。
 *
 * 认证与信封同 verify/_rpc.mjs：token→cookie，POST `/api/<method>`，body
 * `{type:"client-request",rpcId,method,payload:{args}}`；只读方法失联重试一次，
 * 写方法不自动重发。goals 直驱（`goals/create|get|pause|resume|complete|clear`）
 * 即目标栏形态（无 source 的 goal/change）；命令形态走 `commands/execute`。
 *
 * @module verify/probe-goal-inst-rpc
 */
import { authCookieFromFirstHop, assertApiNotRedirected } from './_auth.mjs';

export const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const RETRYABLE = new Set(['session/list', 'session/page', 'settings/describe']);

/** 一个已认证的实例客户端。 */
export class InstanceClient {
  /**
   * @param {string} tokenUrl - 带 token 的入口 URL（完整；不入证据正文）。
   * @returns {Promise<InstanceClient>} 已完成认证首跳的客户端。
   */
  static async create(tokenUrl) {
    const parsed = new URL(tokenUrl);
    const response = await fetch(parsed.href, { redirect: 'manual' });
    const client = new InstanceClient();
    client.base = parsed.origin;
    client.cookie = authCookieFromFirstHop(response, client.base, 'probe-goal-inst 认证首跳');
    return client;
  }

  /** 调一个网关方法；`{ok:false, error}` 形态原样返回（不抛）。 */
  async rpcRaw(endpoint, args) {
    const rpcId = `gi-${Math.random().toString(36).slice(2, 10)}`;
    const body = JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } });
    const once = () => fetch(`${this.base}/api/${endpoint}`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: this.cookie }, body, redirect: 'manual'
    });
    let response;
    try { response = await once(); } catch (error) {
      if (!RETRYABLE.has(endpoint)) {
        throw new Error(`${endpoint} 写方法未获响应（不自动重发；按方法语义核对实例侧状态）：${String(error?.message ?? error)}`);
      }
      response = await once();
    }
    assertApiNotRedirected(response, endpoint);
    return JSON.parse(await response.text()).result ?? { noResult: true };
  }

  /** 调一个网关方法，失败抛错。 */
  async rpc(endpoint, args) {
    const result = await this.rpcRaw(endpoint, args);
    if (result?.ok !== true) {
      throw new Error(`${endpoint}: ${JSON.stringify(result?.error ?? 'no-ok').slice(0, 400)}`);
    }
    return result.value;
  }

  async transcriptRow(sessionId) {
    const listing = await this.rpc('session/list', { _request: {} });
    const row = listing.items.find((i) => i.sessionId === sessionId);
    if (row === undefined) throw new Error(`session ${sessionId} not found`);
    return row;
  }

  async transcriptOf(sessionId) {
    const row = await this.transcriptRow(sessionId);
    return this.rpc('session/page', {
      request: { address: { kind: 'session', sessionId }, throughSeq: row.projections.asOfSeq, maxMessages: 800 }
    });
  }

  /** 新建会话；显式预设时核对未回落。 */
  async newSession(preset, cwd) {
    const created = await this.rpc('session/create', {
      request: { cwd, ...(preset === undefined ? {} : { agentPreset: preset }) }
    });
    if (preset !== undefined && created.agentPreset !== preset) {
      throw new Error(`预设回退：要 ${preset} 得到 ${String(created.agentPreset)}`);
    }
    return created.sessionId;
  }

  /** 发用户提示；mode 'queue'（排队下一回合）或 'steer'（注入进行中回合——
   *  与自动续轮竞争的会话必须 steer：排队提示会被目标轮驱动器的收件箱整理吞掉）。 */
  prompt(sessionId, text, mode = 'queue') {
    return this.rpc('session/prompt', {
      request: {
        requestId: `gi-${Math.random().toString(36).slice(2, 10)}`, sessionId, mode,
        content: [{ type: 'text', text }], clientTimeZone: 'Asia/Shanghai'
      }
    });
  }

  /** 设置：读命名空间行（value/user/revision）。 */
  async ns(ns) {
    const described = await this.rpc('settings/describe', {});
    const found = described.namespaces.find((n) => (n.ns ?? n.namespace ?? n.id) === ns);
    return found === undefined ? null : { value: found.value ?? null, user: found.user ?? {}, revision: found.revision ?? null };
  }

  patchNs(ns, patch) { return this.rpc('settings/update', { ns, patch }); }

  // ── goals 直驱（目标栏形态）与命令形态 ──────────────────────────────────
  goalCreate(agentId, request) { return this.rpc('goals/create', { agentId, request }); }
  goalGet(agentId) { return this.rpcRaw('goals/get', { agentId }); }
  goalPause(agentId, ref) { return this.rpc('goals/pause', { agentId, ref }); }
  goalResume(agentId, ref) { return this.rpc('goals/resume', { agentId, ref }); }
  goalComplete(agentId, ref) { return this.rpc('goals/complete', { agentId, ref }); }
  goalClear(agentId, ref) { return this.rpc('goals/clear', { agentId, ref }); }
  command(agentId, line) { return this.rpc('commands/execute', { agentId, line, submittedAttachments: [] }); }

  /** 等基线之后的 `turn/end` ≥ min（默认 1）。 */
  async waitTurnEnd(sessionId, { afterSeq = -1, min = 1, maxMs = 120000 } = {}) {
    const deadline = Date.now() + maxMs;
    for (;;) {
      const transcript = await this.transcriptOf(sessionId);
      const ended = (transcript.records ?? []).filter((r) => seqOf(r) > afterSeq && r.event?.type === 'turn/end').length;
      if (ended >= min) return transcript;
      if (Date.now() > deadline) throw new Error(`等待 turn/end ≥ ${String(min)} 超时（${sessionId}）`);
      await sleep(1000);
    }
  }

  /** 等转录中出现满足谓词的记录；超时返回 null。 */
  async waitTranscript(sessionId, predicate, { maxMs = 60000, afterSeq = -1 } = {}) {
    const deadline = Date.now() + maxMs;
    for (;;) {
      const transcript = await this.transcriptOf(sessionId);
      const hit = (transcript.records ?? []).find((r) => seqOf(r) > afterSeq && predicate(r));
      if (hit !== undefined) return { transcript, hit };
      if (Date.now() > deadline) return null;
      await sleep(1000);
    }
  }

  /** 等 goals/get 满足谓词；超时返回 {timeout:true,last}。 */
  async waitGoal(agentId, predicate, { maxMs = 60000 } = {}) {
    const deadline = Date.now() + maxMs;
    let last = null;
    for (;;) {
      const result = await this.goalGet(agentId);
      last = result;
      if (result?.ok === true && predicate(result.value)) return result.value;
      if (Date.now() > deadline) return { timeout: true, last };
      await sleep(1000);
    }
  }
}

// ── 转录投影（窗口按事件 seq 锚定：分页保留最近消息，页首 cut 随增长移动，
//    下标锚会错位；seq 是会话日志的稳定序）───────────────────────────────────

/** 记录的事件 seq（无 seq 记录回 -1，永不入窗）。 */
export function seqOf(record) {
  return Number(record?.event?.seq ?? record?.seq ?? -1);
}

/** 基线之后的请求头（roster）列表。 */
export function headersFrom(transcript, afterSeq = -1) {
  return (transcript.records ?? []).filter((r) => seqOf(r) > afterSeq && r.event?.type === 'request/header')
    .map((r) => r.event.data?.header ?? null);
}

/** 基线之后的 tool/call（name+arguments）。 */
export function callsFrom(transcript, afterSeq = -1) {
  return (transcript.records ?? []).filter((r) => seqOf(r) > afterSeq && r.event?.type === 'tool/call')
    .map((r) => ({ name: String(r.event.data?.name ?? ''), args: String(r.event.data?.arguments ?? ''), callId: r.event.data?.callId, seq: seqOf(r) }));
}

/** 基线之后的 tool/result 文本（按工具名配对）。 */
export function resultsFrom(transcript, afterSeq = -1) {
  const nameByCallId = new Map();
  for (const r of transcript.records ?? []) {
    if (r.event?.type === 'tool/call') nameByCallId.set(r.event.data?.callId, r.event.data?.name);
  }
  return (transcript.records ?? []).filter((r) => seqOf(r) > afterSeq && r.event?.type === 'tool/result')
    .map((r) => ({
      name: String(nameByCallId.get(r.event.data?.message?.toolCallId) ?? '?'),
      text: (r.event.data?.message?.content ?? [])
        .map((c) => String(c.text ?? (Array.isArray(c.content) ? c.content.map((p) => String(p.text ?? '')).join('') : ''))).join('\n'),
      seq: seqOf(r)
    }));
}

/** 基线之后的 goal/change 事件。 */
export function goalChangesFrom(transcript, afterSeq = -1) {
  return (transcript.records ?? []).filter((r) => seqOf(r) > afterSeq && r.event?.type === 'goal/change')
    .map((r) => ({ operation: String(r.event.data?.operation ?? ''), goal: r.event.data?.goal ?? null, seq: seqOf(r) }));
}
