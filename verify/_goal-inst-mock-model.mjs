/**
 * 目标继续实例探针的本机 mock 模型服务（verify/probe-goal-inst-*.mjs 的共用件）。
 *
 * ## 在装置里的角色
 *
 * 实例侧验证不打真实模型：宿主的 LLM 路由经 model patch 指到本服务
 * （openai-completions 协议、SSE 流），由它把**脚本化的工具调用**送回宿主的
 * 真实 Native 工具管线——async_goal 的执行、名册（请求内工具清单）与系统提
 * 问指引的取证都走这条真实链（需求 §8.5.1–8.5.3、设计 §8.2.6 第 1–3 项的
 * 实例可行腿）。不使用任何真实供应商凭据：provider 面经静态
 * `Authorization` 头满足客户端自检（pi-ai openai-completions 的
 * `getClientApiKey`：有 authorization 头即以占位 key 构造客户端）。
 *
 * ## 指令协议（#MOCK）
 *
 * 探针把指令嵌进发给会话的用户消息：`#MOCK <json>`。json 形如
 * `{"steps":[{"calls":[{"name":"async_goal","args":{...}}]},{"text":"DONE"}]}`：
 * 该用户消息之后第 n 次模型调用（以其中带 tool_calls 的 assistant 消息计数）
 * 发出 steps[n]；steps 耗尽或无指令时回退纯文本 `OK`（会话标题生成、目标轮
 * 提示等默认流量也落在这里）。`{"fail":"reset"}` 直接掐断连接，用于构造模型
 * 报错路径（agent/error → round driver disarm）。
 *
 * ## 取证
 *
 * 每个请求记一行 JSONL：时间、模型、请求内工具名与 async_goal 描述首段、
 * 系统提示是否含两语指引原文、末消息角色、指令原文——名册与指引断言以这些
 * 捕获为据（这是宿主实际发出的请求，不是宿主侧投影）。
 *
 * CLI：`node verify/_goal-inst-mock-model.mjs --port 0 --log <jsonl>`，就绪后
 * 打印 `MOCK-MODEL-PORT <port>`；由 async_run 作业托管，探针内嵌用法经
 * `startMockModelServer()`。
 *
 * @module dsh-async-tools/verify/_goal-inst-mock-model
 */
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';

/** 指令标记（用户消息内）。 */
export const MOCK_DIRECTIVE_MARK = '#MOCK ';

/** 两语指引原文（设计 §5.6.1 独立誊录基线；与 test/goal.test.mjs 的
 * DESIGN_GOAL_KEYS 同源）。捕获请求的系统提示是否逐字含这两句——指引在
 * 场断言的证据来源（请求侧实际发送的系统段，不是宿主侧投影）。 */
export const GUIDANCE_MARKERS = {
  en: [
    'With goal continuation enabled for this session, resume the current stopped goal in new turns opened by host-delivered events such as scheduled reminders or background results; keep message sources truthful.',
    'Resumable goals: still active but automatic continuation has stopped, or paused (regardless of who paused it). Resume only in a turn that actually started after the goal entered that stopped or paused state; a goal that is still continuing automatically, blocked, completed, or out of rounds cannot be resumed. Never auto-retry an unconfirmed write or fall back to native tools.'
  ],
  zh: [
    '本会话开启目标继续后，宿主交付的定时提醒、后台结果等事件开启的新回合即可继续已停止的当前目标；消息来源保持真实。',
    '可继续的目标：仍为活动状态但已停止自动续轮，或已暂停（不分暂停来源）。继续须在目标进入该状态之后实际开始的新回合内执行；目标仍在自动续轮、已阻塞、已完成或轮次用尽时不能继续。写入未确认时不自动重试，也不改调原生工具。'
  ]
};

/** 从一条用户消息文本里取最后一个 #MOCK 指令；无则 null。 */
export function parseDirective(text) {
  if (typeof text !== 'string') return null;
  const at = text.lastIndexOf(MOCK_DIRECTIVE_MARK);
  if (at === -1) return null;
  const rest = text.slice(at + MOCK_DIRECTIVE_MARK.length);
  // 指令 JSON 到行尾（会话里指令独占一行）。
  const line = rest.split(/\r?\n/, 1)[0].trim();
  try {
    const parsed = JSON.parse(line);
    if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.steps)) return parsed;
    return null;
  } catch {
    return null;
  }
}

/** 请求消息数组 → {directive, progress, lastRole}：指令从**最后一个可解析**
 * #MOCK 的 user 消息取（宿主给会话首轮注入时间序言 user 消息，指令不一定
 * 在最后一条）；进度＝该消息之后带 tool_calls 的 assistant 消息数（步骤耗
 * 尽即回退默认，目标轮等后续请求不会复燃旧指令）。 */
export function requestState(messages) {
  const lastRole = messages.length > 0 ? String(messages.at(-1)?.role ?? '') : '';
  let directiveIndex = -1;
  let directive = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role !== 'user') continue;
    const content = messages[i].content;
    const text = typeof content === 'string' ? content
      : Array.isArray(content) ? content.map((c) => String(c.text ?? '')).join('\n') : '';
    const candidate = parseDirective(text);
    if (candidate !== null) { directive = candidate; directiveIndex = i; break; }
  }
  let progress = 0;
  if (directiveIndex >= 0) {
    for (let i = directiveIndex + 1; i < messages.length; i += 1) {
      if (messages[i]?.role === 'assistant' && Array.isArray(messages[i].tool_calls) && messages[i].tool_calls.length > 0) {
        progress += 1;
      }
    }
  }
  const userText = directiveIndex === -1 ? '' : (() => {
    const content = messages[directiveIndex].content;
    return typeof content === 'string' ? content
      : Array.isArray(content) ? content.map((c) => String(c.text ?? '')).join('\n') : '';
  })();
  return { directive, progress, lastRole, userText };
}

/**
 * 会话内最近一次目标工具结果（create/update/get_goal 的回执 JSON 含
 * `goal.id`/`goal.revision`）——`__GOAL_ID__`／`__REV__` 占位符的取值源。
 * 指令无法预知宿主生成的目标 uuid 与修订，同回合链式调用（建→暂停→继续）
 * 经这两个占位符从真实工具结果现读。
 */
export function latestGoalRef(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role !== 'tool') continue;
    const content = messages[i].content;
    const text = typeof content === 'string' ? content
      : Array.isArray(content) ? content.map((c) => String(c.text ?? '')).join('') : '';
    try {
      const v = JSON.parse(text);
      if (v?.goal?.id !== undefined && Number.isFinite(Number(v.goal.revision))) {
        return { id: String(v.goal.id), revision: Number(v.goal.revision) };
      }
    } catch { /* 继续向前找 */ }
  }
  return null;
}

/** 深替换占位符：**整值占位返回原类型**（`__REV__` → number，schema 层按
 * 类型校验）；无引用时原样保留（宿主侧以陈旧/无效值拒绝——本身是有效判据）。 */
export function resolveTokens(value, ref) {
  if (typeof value === 'string') {
    if (ref !== null) {
      if (value === '__REV__') return ref.revision;
      if (value === '__REV_PLUS_1__') return ref.revision + 1;
      if (value === '__GOAL_ID__') return ref.id;
    }
    let out = value;
    if (ref !== null) {
      out = out.replaceAll('__REV_PLUS_1__', String(ref.revision + 1));
      out = out.replaceAll('__REV__', String(ref.revision));
      out = out.replaceAll('__GOAL_ID__', ref.id);
    }
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => resolveTokens(v, ref));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveTokens(v, ref)]));
  }
  return value;
}

/** 按 steps 与进度选出本次回应：{calls}|{text}|{fail}；耗尽回退文本。 */
export function pickStep(state) {
  const fallback = { text: 'OK' };
  if (state.directive === null) return fallback;
  const step = state.directive.steps[state.progress];
  if (step === undefined) return fallback;
  if (Array.isArray(step.calls)) return { calls: step.calls, delayMs: step.delayMs };
  if (typeof step.text === 'string') return { text: step.text };
  if (step.fail !== undefined) return { fail: String(step.fail) };
  return fallback;
}

/**
 * 起服务。
 * @param {object} parts
 * @param {number} [parts.port] - 监听端口（0＝随机，仅绑定 127.0.0.1）。
 * @param {string} [parts.logPath] - 请求 JSONL 落盘路径（缺省不落盘）。
 * @returns {Promise<{server: object, port: number, close: () => Promise<void>}>}
 */
export function startMockModelServer({ port = 0, logPath } = {}) {
  return new Promise((resolve, reject) => {
    /** 带外失败开关（POST /admin/fail-next {"count":N}）：接下来 N 个补全请求
     * 直接断开连接（模拟模型服务故障）——自动续轮中的会话没有新用户消息可
     * 挂指令，排队 #MOCK 指令永远到不了在飞回合，模型报错腿必须经此触发。 */
    let pendingFailNext = 0;
    const server = createServer((req, res) => {
      const url = String(req.url);
      if (req.method === 'POST' && url.includes('/admin/fail-next')) {
        let adminBody = '';
        req.on('data', (c) => { adminBody += c; });
        req.on('end', () => {
          try {
            const parsedAdmin = JSON.parse(adminBody);
            pendingFailNext = Math.max(0, Number(parsedAdmin?.count ?? 0));
          } catch {
            pendingFailNext = 0;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, pendingFailNext }));
        });
        return;
      }
      if (req.method !== 'POST' || !url.includes('/chat/completions')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock: not found' } }));
        return;
      }
      if (pendingFailNext > 0) {
        pendingFailNext -= 1;
        if (logPath !== undefined) {
          try { appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), failed: true, model: 'mock' })}\n`, 'utf-8'); } catch { /* 取证尽力而为 */ }
        }
        res.socket.destroy();
        return;
      }
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        let parsed = {};
        try { parsed = JSON.parse(body); } catch { /* 保持空对象，走默认回应 */ }
        const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
        const state = requestState(messages);
        const step = pickStep(state);
        const goalRef = latestGoalRef(messages);
        const resolvedCalls = step.calls === undefined ? null
          : step.calls.map((c) => ({ name: String(c.name ?? ''), args: resolveTokens(c.args ?? {}, goalRef) }));
        const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
        const goalTool = tools.find((t) => t?.function?.name === 'async_goal');
        const systemText = String(messages.find((m) => m?.role === 'system')?.content ?? '');
        const record = {
          at: new Date().toISOString(),
          model: String(parsed.model ?? ''),
          toolNames: tools.map((t) => String(t?.function?.name ?? '')),
          asyncGoalDescription: goalTool === undefined ? null : String(goalTool.function.description ?? ''),
          asyncGoalAnywhere: JSON.stringify(parsed).includes('async_goal'),
          guidanceEnPresent: GUIDANCE_MARKERS.en.every((line) => systemText.includes(line)),
          guidanceZhPresent: GUIDANCE_MARKERS.zh.every((line) => systemText.includes(line)),
          lastRole: state.lastRole,
          progress: state.progress,
          directive: state.directive,
          resolvedCalls,
          goalRef,
          userTextHead: state.userText.slice(0, 80)
        };
        if (logPath !== undefined) {
          try { appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8'); } catch { /* 取证尽力而为 */ }
        }
        if (step.fail !== undefined) {
          // 模拟连接层失败：直接掐断 socket（不回 HTTP 状态），走 ECONNRESET。
          res.socket?.destroy();
          return;
        }
        if (Number(step.delayMs ?? 0) > 0) {
          // 步级延迟窗：真实管线已在飞（roster/绑定已按本步解析），让本步的
          // 工具调用晚发——外层在窗外切授权态，即得「在途调用」的串行窗。
          // 沙箱实例里 async_run 长命令会因 ACL 授权失败秒退，此窗不依赖它。
          await new Promise((done) => { setTimeout(done, Math.min(120_000, Number(step.delayMs))); });
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive'
        });
        const chunkBase = { id: 'mock-chatcmpl', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: record.model };
        const send = (payload) => { res.write(`data: ${JSON.stringify(payload)}\n\n`); };
        if (step.calls !== undefined) {
          resolvedCalls.forEach((call, index) => {
            send({
              ...chunkBase,
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index,
                    id: `mock-call-${state.progress}-${index}`,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.args) }
                  }]
                },
                finish_reason: null
              }]
            });
          });
          send({ ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } });
        } else {
          send({ ...chunkBase, choices: [{ index: 0, delta: { content: step.text }, finish_reason: null }] });
          send({ ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const { port: bound } = /** @type {any} */ (server.address());
      resolve({
        server,
        port: bound,
        close: () => new Promise((done) => { server.close(() => { done(); }); })
      });
    });
  });
}

// ── CLI 形态（async_run 托管的前台服务）──────────────────────────────────────
if (process.argv[1] !== undefined && process.argv[1].replace(/\\/g, '/').endsWith('_goal-inst-mock-model.mjs')) {
  const args = process.argv.slice(2);
  const portAt = args.indexOf('--port');
  const logAt = args.indexOf('--log');
  const portFileAt = args.indexOf('--port-file');
  const port = portAt >= 0 ? Number(args[portAt + 1]) : 0;
  const logPath = logAt >= 0 ? args[logAt + 1] : undefined;
  const handle = await startMockModelServer({ port, logPath });
  console.log(`MOCK-MODEL-PORT ${String(handle.port)}`);
  if (portFileAt >= 0) {
    try { (await import('node:fs')).writeFileSync(args[portFileAt + 1], `${JSON.stringify({ port: handle.port, pid: process.pid, at: new Date().toISOString() })}\n`, 'utf8'); } catch { /* 端口文件尽力而为 */ }
  }
  // 前台驻留；宿主作业管理负责停止。
  await new Promise(() => {});
}
