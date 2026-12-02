#!/usr/bin/env node
/**
 * 目标继续实例验证的 mock 模型守护进程（verify/probe-goal-inst-2-writepath.mjs
 * 的模型面；零真实凭据）。
 *
 * 由 async_run 托管长期运行（本沙箱下 node→node 派生被拒，守护进程须由宿主侧
 * 直接启动）；固定端口。两类端点：
 *
 * - `POST /v1/chat/completions`——OpenAI 兼容模型面（stream 两形都收）。脚本
 *   驱动：用户提示里嵌 `PROBE {json}` 标记（`script` 选脚本，其余字段入上下文
 *   供参数构造）；同名脚本出现在**新的**用户消息时从头步进；步骤耗尽或无标记
 *   时回纯文本（无 tools 的请求按标题生成回 `t`）。步骤可 `waitFor` 信号——
 *   探针经控制端点触发（构造「组稿在途撤权」「回合内暂停」竞态窗口），信号可
 *   携带上下文补丁（如暂停后的新修订号）。系统提示包含性检查结果逐请求记录。
 * - 控制面（仅 127.0.0.1）：
 *   `POST /__control {"action":"signal","name":..,"ctx":{..}}` 触发等待信号；
 *   `POST /__control {"action":"setChecks","list":[{name,text,exact?}]}` 设置
 *   系统提示包含性检查；`GET /__log` 取请求日志（含名册/脚本/载荷/检查结果）。
 *
 * 用法：node verify/probe-goal-inst-mockd.mjs --port <固定端口>
 *
 * @module verify/probe-goal-inst-mockd
 */
import { createServer } from 'node:http';

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const PORT = portArg >= 0 ? Number(args[portArg + 1]) : 0;
// 下面的两个端口字面量是**拒绝绑定**的禁例判据（防止守卫进程占用本机常驻实例
// 端口），不是连接坐标——本脚本从不连接它们，只监听调用方指定的固定端口。
// 该判据数据已按公开面检查器的**行级**豁免名册登记（tools/check-public-surface.mjs
// 的 PUBLIC_SURFACE_LINE_ALLOWLIST，精确匹配本守卫的两种行形态）；本文件其它
// 行的任何指纹（含同端口的连接形态）照报。
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535 || [38114, 38200].includes(PORT)) {
  console.error('mockd: 需要有效 --port（1024–65535，且不是 38114/38200）');
  process.exit(2);
}

/** resume 参数（标记上下文取 id/rev；rev2 优先——信号可补暂停后修订）。 */
const goalArgs = (ctx) => ({ action: 'resume', goal_id: String(ctx.id ?? ''), revision: Number(ctx.rev2 ?? ctx.rev ?? 1) });

/** 脚本表：每个脚本一串步骤（tool 调用或收尾文本；waitFor 先等信号再响应）。 */
const SCRIPTS = {
  // 撤权链：回合开启后模型请求挂起，等探针关开关→发 async_goal 调用；再等
  // 重开→同一回合内再发一次（旧组稿请求，授权代不得复活）→收尾。
  REVOKE: [
    { tool: 'async_goal', args: goalArgs, waitFor: 'switch-off' },
    { tool: 'async_goal', args: goalArgs, waitFor: 'switch-on' },
    { text: 'REVOKE-DONE' }
  ],
  // 回合内自暂停：同一回合先 update_goal(pause)（模型侧、用户回合权限；修订
  // 1→2 确定），再 async_goal（携带暂停后的修订）——回合起点早于停止锚，应得
  // noNewTurn。面板/命令暂停会中止进行中回合，构造不了此场景。
  MIDPAUSE: [
    { tool: 'update_goal', args: (ctx) => ({ action: 'pause', goal_id: String(ctx.id ?? ''), revision: Number(ctx.rev ?? 1) }) },
    { tool: 'async_goal', args: goalArgs },
    { text: 'MIDPAUSE-DONE' }
  ],
  // 通用单发 async_goal（负例/正例共用；期望由调用方断言）。
  RESUME: [
    { tool: 'async_goal', args: goalArgs },
    { text: 'RESUME-DONE' }
  ],
  // 报告阻塞（原生 update_goal；用户回合内＝direct-human 权限）。
  BLOCK: [
    { tool: 'update_goal', args: (ctx) => ({ action: 'blocked', goal_id: String(ctx.id ?? ''), revision: Number(ctx.rev ?? 1), blocked_reason: 'probe: blocking condition persisted for verification' }) },
    { text: 'BLOCK-DONE' }
  ],
  // 过期修订（staleRevision）与错误目标 ID。
  STALE: [
    { tool: 'async_goal', args: (ctx) => ({ action: 'resume', goal_id: String(ctx.id ?? ''), revision: Number(ctx.rev ?? 1) + 50 }) },
    { text: 'STALE-DONE' }
  ],
  WRONGID: [
    { tool: 'async_goal', args: (ctx) => ({ action: 'resume', goal_id: `${String(ctx.id ?? '')}-wrong`, revision: Number(ctx.rev ?? 1) }) },
    { text: 'WRONGID-DONE' }
  ]
};

const log = [];
const signalWaiters = new Map();
const pendingSignals = new Map(); // 闩锁：信号先于等待者注册到达时保留，供后到等待者立即放行。
let systemChecks = [];
let systemCheckResults = [];
const current = { script: null, userIndex: -1, nonce: null, step: 0, ctx: {} };

function control(req, res, bodyBytes) {
  const url = req.url ?? '';
  const send = (code, value) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET' && url === '/__log') {
    send(200, { log, systemChecks: systemCheckResults });
    return;
  }
  if (req.method === 'POST' && url === '/__control') {
    let body = {};
    try { body = JSON.parse(bodyBytes.toString('utf8') || '{}'); } catch { send(400, { ok: false, error: 'bad json' }); return; }
    if (body.action === 'signal') {
      Object.assign(current.ctx, body.ctx ?? {});
      const waiter = signalWaiters.get(String(body.name));
      if (waiter !== undefined) {
        signalWaiters.delete(String(body.name));
        waiter();
        send(200, { ok: true, delivered: true });
      } else {
        pendingSignals.set(String(body.name), body.ctx ?? {});
        send(200, { ok: true, delivered: false, latched: true });
      }
      return;
    }
    if (body.action === 'setChecks') {
      systemChecks = (body.list ?? []).map((e) => ({ name: String(e.name ?? '?'), text: String(e.text ?? ''), exact: e.exact === true, hit: null }));
      send(200, { ok: true, count: systemChecks.length });
      return;
    }
    if (body.action === 'resetScript') {
      current.script = null; current.step = 0; current.ctx = {};
      send(200, { ok: true });
      return;
    }
    send(400, { ok: false, error: `unknown action ${String(body.action)}` });
    return;
  }
  send(404, { ok: false, error: `no route ${url}` });
}

function chunk(id, delta, finishReason) {
  return `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-1', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

async function modelRespond(req, res, bodyBytes) {
  let body = {};
  try { body = JSON.parse(bodyBytes.toString('utf8') || '{}'); } catch { body = {}; }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const toolNames = (body.tools ?? []).map((t) => String(t?.function?.name ?? t?.name ?? '?'));
  const systemText = messages.filter((m) => m.role === 'system')
    .map((m) => (Array.isArray(m.content) ? m.content.map((c) => String(c.text ?? '')).join('\n') : String(m.content ?? ''))).join('\n');
  systemCheckResults = systemChecks.map((entry) => ({ ...entry, hit: entry.exact === true ? systemText === entry.text : systemText.includes(entry.text) }));
  const checksSnapshot = systemCheckResults.map((c) => ({ name: c.name, hit: c.hit }));
  // 标记解析：从末尾向前找**最近的含 `PROBE {json}` 的 user 消息**。宿主会在
  // 回合内追加注入消息（技能目录提醒、时间采样），只看最后一条会漏掉标记。
  let marker = null;
  let userIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role !== 'user') continue;
    const text = Array.isArray(messages[i].content)
      ? messages[i].content.map((c) => String(c.text ?? '')).join(' ')
      : String(messages[i].content ?? '');
    const at = text.lastIndexOf('PROBE ');
    if (at < 0) continue; // 注入消息：跳过，继续向前找标记
    userIndex = i;
    const rest = text.slice(at + 6);
    const end = rest.indexOf('}');
    try { marker = JSON.parse(end >= 0 ? rest.slice(0, end + 1) : rest); } catch { marker = null; }
    break;
  }
  const entry = { i: log.length, stream: body.stream === true, toolNames, script: marker?.script ?? null, ctx: marker === null ? null : { ...marker } };
  // 带工具的请求（脚本回合）逐条记录系统提示包含性检查结果——自动标题等
  // 无工具请求会覆盖全局最新值，探针按条目读取以免被污染。
  if (toolNames.length > 0) entry.checks = checksSnapshot;
  log.push(entry);
  let payload;
  if (marker === null || marker.script === undefined) {
    payload = toolNames.length === 0 ? { kind: 'text', text: 't' } : { kind: 'text', text: 'OK' };
  } else {
    // 按 nonce 重置：每条探针提示带一次性 n；同一 n 的重放（自动续轮等）继续
    // 步进，新 n（新提示/新会话）从头开始——脚本名与消息下标都不能区分会话。
    if (marker.n !== undefined && marker.n !== current.nonce) {
      current.script = String(marker.script);
      current.nonce = marker.n;
      current.step = 0;
      current.ctx = { ...marker };
    } else if (current.script !== String(marker.script)) {
      current.script = String(marker.script);
      current.step = 0;
      current.ctx = { ...marker };
    } else {
      Object.assign(current.ctx, marker);
    }
    const steps = SCRIPTS[current.script] ?? [];
    const step = steps[current.step] ?? null;
    current.step += 1;
    if (step === null) {
      payload = { kind: 'text', text: 'OK' };
    } else {
      if (step.waitFor !== undefined) {
        await new Promise((resolve) => {
          const latched = pendingSignals.get(step.waitFor);
          if (latched !== undefined) { pendingSignals.delete(step.waitFor); resolve(); return; }
          signalWaiters.set(step.waitFor, resolve);
          setTimeout(() => { signalWaiters.delete(step.waitFor); resolve(); }, 180_000); // 防挂死上界；探针侧场景均会显式触发。
        });
      }
      payload = step.tool !== undefined
        ? { kind: 'tool', name: step.tool, args: step.args === undefined ? {} : step.args(current.ctx) }
        : { kind: 'text', text: step.text ?? 'OK' };
    }
  }
  entry.payload = payload;
  const id = `chatcmpl-mock-${String(log.length)}`;
  if (payload.kind === 'tool') {
    const call = { index: 0, id: `call-${String(log.length)}`, type: 'function', function: { name: payload.name, arguments: JSON.stringify(payload.args) } };
    if (body.stream === true) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(chunk(id, { role: 'assistant', tool_calls: [call] }, null));
      res.write(chunk(id, {}, 'tool_calls'));
      res.end('data: [DONE]\n\n');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'mock-1', choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    }
    return;
  }
  if (body.stream === true) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(chunk(id, { role: 'assistant', content: payload.text }, null));
    res.write(chunk(id, {}, 'stop'));
    res.end('data: [DONE]\n\n');
  } else {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'mock-1', choices: [{ index: 0, message: { role: 'assistant', content: payload.text }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }));
  }
}

const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const url = req.url ?? '';
    if (url.endsWith('/chat/completions')) {
      modelRespond(req, res, Buffer.concat(chunks)).catch((error) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `mockd: ${String(error?.message ?? error)}` } }));
      });
      return;
    }
    control(req, res, Buffer.concat(chunks));
  });
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(JSON.stringify({ event: 'listening', port: PORT }));
});
