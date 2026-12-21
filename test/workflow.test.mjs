import { cleanWorkflowError, wrapScriptWithRootGuard } from '../lib/workflow-pure.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';
import { DEFAULTS } from '../lib/config.js';

const workflowModule = await loadOfflineSafe('../lib/workflow.js');
const hostTest = await hostTestFor('../lib/workflow.js');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createHarness({ result, waitMode = 'settle', resolveEngine = true }) {
  const requests = [];
  const events = new Map();
  const jobs = new Map();
  const sessionEvents = [];
  let jobCounter = 0;
  const engine = {
    start(request) {
      requests.push(request);
      const outcome = deferred();
      if (resolveEngine) {
        if (result instanceof Error) outcome.reject(result);
        else outcome.resolve(result);
      }
      return {
        id: 'run-1',
        meta: request.meta,
        result: outcome.promise,
        cancel() {},
        async dispose() {},
      };
    },
  };
  const ctx = {
    get(name) {
      if (name === 'workflowEngine') return engine;
      return undefined;
    },
    on(type, listener) {
      if (!events.has(type)) events.set(type, []);
      events.get(type).push(listener);
      return () => {
        const list = events.get(type) ?? [];
        const index = list.indexOf(listener);
        if (index >= 0) list.splice(index, 1);
      };
    },
    jobs: {
      start(spec) {
        const id = `job-${++jobCounter}`;
        const job = {
          id,
          chunks: [],
          progress: [],
          append(text, opts = {}) { this.chunks.push({ channel: opts.channel, text }); },
          updateProgress(line) { this.progress.push(line); },
        };
        const entry = { spec, job, outcome: undefined };
        jobs.set(id, entry);
        const hooks = spec.run(job);
        entry.hooks = hooks;
        if (hooks?.done) {
          hooks.done.then(
            (outcome) => { entry.outcome = outcome; },
            (error) => { entry.outcome = { status: 'failed', detail: String(error?.message ?? error) }; },
          );
        }
        return id;
      },
      wait(id) {
        const entry = jobs.get(id);
        if (waitMode === 'budget') return Promise.resolve({ status: 'running' });
        if (waitMode === 'stopping') return new Promise(resolve => setTimeout(() => resolve({ status: 'stopping' }), 15));
        if (waitMode === 'steer') return Promise.resolve({ reason: 'user-steer' });
        return entry.hooks.done.then((outcome) => ({ kind: entry.spec.kind, status: outcome.status, detail: outcome.detail }));
      },
      read(id) {
        const entry = jobs.get(id);
        return {
          chunks: entry.job.chunks.map((chunk) => ({ channel: chunk.channel, text: chunk.text })),
          lossy: false,
          result: entry.outcome?.result,
          job: {
            id,
            kind: entry.spec.kind,
            status: entry.outcome?.status ?? 'running',
            ...(entry.outcome?.detail === undefined ? {} : { detail: entry.outcome.detail }),
          },
        };
      },
    },
    logger: { warn() {} },
  };
  const configView = {
    settings: { ...DEFAULTS, boundPresets: [...DEFAULTS.boundPresets] },
    agentLang: 'en',
    lang: 'en',
  };
  const tool = workflowModule.createWorkflowTool(ctx, configView);
  function emit(type, ...args) {
    for (const listener of events.get(type) ?? []) listener(...args);
  }
  return { tool, requests, jobs, sessionEvents, emit, configView, ctx };
}

function execFor() {
  return {
    agent: {
      id: 'agent-1',
      session: {
        append(type, data) { this.events.push({ type, data }); },
        events: [],
      },
    },
    callId: 'call-1',
    rootCallId: 'call-1',
    signal: new AbortController().signal,
  };
}

test('root guard returns script values and rejects a missing root value', async () => {
  const ok = wrapScriptWithRootGuard('return 21 * 2', 'no root value');
  const okFn = new Function(`return (async () => {\n${ok}\n})()`);
  assert.equal(await okFn(), 42);

  const missing = wrapScriptWithRootGuard('const x = 1;', 'no root value');
  const missingFn = new Function(`return (async () => {\n${missing}\n})()`);
  await assert.rejects(missingFn(), /no root value/);
});

hostTest('settled async_workflow maps the engine result into the tool output', async () => {
  const harness = createHarness({
    result: { stopReason: 'completed', value: { answer: 42 }, agentsStarted: 2 },
  });
  const exec = execFor();
  const pending = harness.tool.execute({
    script: 'return { answer: 42 }',
    meta: { name: 'Demo', description: 'Demo workflow' },
  }, exec);
  for (const seq of [2, 1, 1]) harness.emit('workflow/agent-start', { id: 'run-1' }, { seq, childId: 'child-' + seq });
  const out = await pending;
  assert.equal(out.status, 'completed');
  assert.equal(out.job_id, 'job-1');
  assert.match(out.text, /Workflow: Demo/);
  assert.match(out.text, /Workflow finished\. It started 2 subagents\./);
  assert.match(out.text, /"answer": 42/);
  assert.equal(harness.requests.length, 1);
  assert.match(harness.requests[0].script, /__dshAsyncWorkflowRootValue/);
  assert.equal(harness.requests[0].meta.name, 'Demo');
});

hostTest('a completed workflow result never carries the unknown-outcome line', async () => {
  for (const [value, script, ending] of [
    [{ answer: 42 }, 'return { answer: 42 }', '}'],
    ['OK:42', "return 'OK:42'", '"OK:42"'],
  ]) {
    const harness = createHarness({ result: { stopReason: 'completed', value, agentsStarted: 1 } });
    const out = await harness.tool.execute({
      script,
      meta: { name: 'Demo', description: 'Demo workflow' },
    }, execFor());
    assert.equal(out.status, 'completed');
    // The workflow outcome is in the result text, so the job has no exit code
    // and no detail; that shape must not be read as an unknown command outcome.
    assert.equal(out.text.endsWith(ending), true, out.text);
    assert.doesNotMatch(out.text, /outcome couldn’t be confirmed|无法确认执行结果/);
    assert.doesNotMatch(out.text.split('\n').at(-1), /outcome|couldn’t be confirmed/);
  }
});

hostTest('a large workflow result stays within maxResultChars without a delivery ledger', async () => {
  const harness = createHarness({ result: { stopReason: 'completed', value: 'V'.repeat(5000), agentsStarted: 1 } });
  harness.configView.settings.maxResultChars = 1000;
  const out = await harness.tool.execute({
    script: "return 'V'.repeat(5000)",
    meta: { name: 'Budget', description: 'Budget workflow' },
  }, execFor());
  assert.equal(out.status, 'completed');
  assert.ok(out.text.length < 1500, String(out.text.length));
  assert.match(out.text, /omitted/);
  assert.ok((out.text.match(/V/g) ?? []).length <= 1000);
});

hostTest('failed async_workflow reports the workflow failure and detail', async () => {
  const harness = createHarness({ result: { stopReason: 'error', error: 'boom' } });
  await assert.rejects(
    harness.tool.execute({
      script: 'throw new Error("boom")',
      meta: { name: 'Demo', description: 'Demo workflow' },
    }, execFor()),
    (error) => /Workflow: Demo/.test(error.message)
      && /Workflow failed\./.test(error.message)
      && /boom/.test(error.message)
      && !/outcome couldn’t be confirmed|无法确认执行结果/.test(error.message),
  );
});

hostTest('a first-wait budget returns a running job and keeps the workflow alive', async () => {
  const harness = createHarness({ result: { stopReason: 'completed', value: 1, agentsStarted: 0 }, waitMode: 'budget', resolveEngine: false });
  const out = await harness.tool.execute({
    script: 'return 1',
    meta: { name: 'Long', description: 'Long workflow' },
  }, execFor());
  assert.equal(out.status, 'running');
  assert.equal(out.job_id, 'job-1');
  assert.match(out.text, /job-1/);
  assert.equal(harness.jobs.get('job-1').hooks.cancel instanceof Function, true);
});

hostTest('the first wait preserves stopping status and measured delay', async () => {
  const harness = createHarness({ waitMode: 'stopping', resolveEngine: false });
  const out = await harness.tool.execute({ script: 'return 42', meta: { name: 'test', description: 'test' } }, execFor());
  assert.equal(out.status, 'stopping');
  assert.ok(out.elapsed_ms > 0);
  assert.doesNotMatch(out.text, /Still running/);
});

hostTest('record events carry the plugin marker and agent progress is mirrored', async () => {
  const harness = createHarness({ result: { stopReason: 'completed', value: null, agentsStarted: 1 } });
  const exec = execFor();
  const promise = harness.tool.execute({
    script: 'await agent("hello")',
    meta: { name: 'Mirror', description: 'Mirror workflow' },
  }, exec);
  await Promise.resolve();
  harness.emit('workflow/phase', { id: 'run-1' }, 'Investigate');
  harness.emit('workflow/agent-start', { id: 'run-1' }, { seq: 1, label: 'Scout', childId: 'child-1' });
  harness.emit('workflow/agent-end', { id: 'run-1' }, { seq: 1, outcome: 'completed' });
  const out = await promise;
  assert.equal(out.status, 'completed');
  const types = exec.agent.session.events.map((event) => event.type);
  assert.ok(types.includes('tool-workflow/run-start'));
  assert.ok(types.includes('tool-workflow/agent-start'));
  assert.ok(types.includes('tool-workflow/agent-end'));
  assert.ok(types.includes('tool-workflow/run-end'));
  for (const event of exec.agent.session.events) assert.equal(event.data.asyncTools, true);
  const logChunks = harness.jobs.get('job-1').job.chunks.filter((chunk) => chunk.channel === 'log').map((chunk) => chunk.text).join('');
  assert.match(logChunks, /Subagent 1 \(Scout\) started\./);
  assert.match(logChunks, /Subagent 1: Finished/);
});

// Nested stack as the engine renders it: the outer message embeds an inner
// stack (host path + in-realm stack lines) and PTC adds a position suffix.
const LIMIT_ERROR = [
  'workflow execution failed (exception): WorkflowError: agent() could not start a child: SubagentError: subagent limit reached (active child limit: 8)',
  '    at resolvePool (D:/Program Files/DSH/releases/dsh-0.3.0-rc.2/node_modules/@deepseek-ai/dsh-subagent/lib/index.js:412:15)',
  '    at async PtcWorkflowRun.startChild (D:\\example\\dsh-0.3.0-rc.2\\node_modules\\@deepseek-ai\\dsh-workflow-ptc\\lib\\index.js:377:4)',
  '    at async Object.startAgent (node:internal/process/task_queues:95:5)',
  '  at agent (D:/Program Files/DSH/releases/dsh-0.3.0-rc.2/node_modules/@deepseek-ai/dsh-workflow-ptc/lib/index.js:1004:9) (file:///D:/example/dsh-0.3.0-rc.2/node_modules/@deepseek-ai/dsh-workflow-ptc/lib/index.js:12:1)',
].join('\n');

hostTest('a workflow failure drops stack lines and path positions from the model-facing text', async () => {
  const harness = createHarness({ result: { stopReason: 'error', error: LIMIT_ERROR.replace('subagent limit reached (active child limit: 8)', 'other'), agentsStarted: 0 } });
  const exec = execFor();
  await assert.rejects(
    harness.tool.execute({ script: 'throw', meta: { name: 'Demo', description: 'Demo workflow' } }, exec),
    (error) => !/at async/.test(error.message)
      && !/\s+at /.test(error.message)
      && !/[A-Za-z]:[\\/]/.test(error.message)
      && !error.message.includes('node:internal/')
      && !error.message.includes('file:///')
      && /WorkflowError: agent\(\) could not start a child: SubagentError: other/.test(error.message),
  );
  const runEnd = exec.agent.session.events.find((event) => event.type === 'tool-workflow/run-end');
  assert.equal(runEnd.data.error, LIMIT_ERROR.replace('subagent limit reached (active child limit: 8)', 'other'));
});

test('nested cause headers are removed while the first line and limit count stay', () => {
  const text = cleanWorkflowError([
    'workflow execution failed (exception): WorkflowError: agent() could not start a child: SubagentError: subagent limit reached (active child limit: 8)',
    "cause: 'SubagentError: subagent limit reached (active child limit: 8)'",
    '  [cause]: SubagentError: subagent limit reached (active child limit: 8)',
    '    at resolvePool (D:/host/lib/index.js:412:15)',
    '      at async startChild (file:///D:/host/ptc/index.js:377:4)',
  ].join('\n'));
  assert.equal(text, 'workflow execution failed (exception): WorkflowError: agent() could not start a child: SubagentError: subagent limit reached (active child limit: 8)');
  assert.match(text, /active child limit: 8/);
  assert.equal(text.includes('[cause]'), false);
  assert.equal(/^cause:/m.test(text), false);
});

test('syntax error positions in the message body stay while stack lines go', () => {
  const text = cleanWorkflowError([
    'workflow execution failed (exception): SyntaxError: Unexpected token \'}\' at line 3 column 2',
    '    at new Script (node:vm:106:4)',
    '  at compile (D:\\host\\ptc\\index.js:10:5)',
    'at top-level (file:///D:/host/ptc/index.js:20:2)',
    'plain text line with at inside stays',
    'trailing blank line follows',
    '',
    '',
  ].join('\n'));
  assert.equal(text, [
    'workflow execution failed (exception): SyntaxError: Unexpected token \'}\' at line 3 column 2',
    'plain text line with at inside stays',
    'trailing blank line follows',
  ].join('\n'));
});

for (const lang of ['en', 'zh']) {
  hostTest(`subagent concurrency limit failure (${lang}) does not infer missing counts or child cancellation`, async () => {
    const harness = createHarness({ result: { stopReason: 'error', error: LIMIT_ERROR, errorCode: 'AGENT_START', agentsStarted: 9 } });
    harness.configView.agentLang = lang;
    harness.configView.lang = lang;
    const exec = execFor();
    const promise = harness.tool.execute({ script: 'await agent("x")', meta: { name: 'Demo', description: 'Demo workflow' } }, exec);
    await Promise.resolve();
    for (let seq = 1; seq <= 8; seq += 1) {
      harness.emit('workflow/agent-start', { id: 'run-1' }, { seq, label: `Demo child ${seq}`, childId: `child-${seq}` });
    }
    let message;
    try { await promise; } catch (error) { message = error.message; }
    assert.ok(message);
    assert.doesNotMatch(message, /at async|node_modules|node:internal|file:\/\/\//);
    assert.doesNotMatch(message, /subagent limit reached/);
    assert.match(message, lang === 'zh' ? /请先核对已启动的任务/ : /Check which tasks started/);
    assert.doesNotMatch(message, /已取消|cancelled|未能启动：|Number of agent/);
    const runEnd = exec.agent.session.events.find((event) => event.type === 'tool-workflow/run-end');
    assert.equal(runEnd.data.error, LIMIT_ERROR);
    assert.equal(runEnd.data.agentLimit, true);
    assert.equal(runEnd.data.confirmedStarts, undefined);
  });
}

hostTest('concurrency limit failure omits the count when the engine reported none', async () => {
  const harness = createHarness({ result: { stopReason: 'error', error: LIMIT_ERROR, errorCode: 'AGENT_START', agentsStarted: undefined } });
  const exec = execFor();
  const promise = harness.tool.execute({ script: 'await agent("x")', meta: { name: 'Demo', description: 'Demo workflow' } }, exec);
  await Promise.resolve();
  harness.emit('workflow/agent-start', { id: 'run-1' }, { seq: 1, label: 'Demo child 1', childId: 'child-1' });
  let message;
  try { await promise; } catch (error) { message = error.message; }
  assert.ok(message);
  assert.match(message, /The active subagent limit prevented/);
  assert.doesNotMatch(message, /Number of agent\(\)/);
  assert.doesNotMatch(message, /\b0 agent|有 0 个/);
});

hostTest('the limit is reported without claiming zero missing tasks when every call was observed', async () => {
  const harness = createHarness({ result: { stopReason: 'error', error: LIMIT_ERROR, errorCode: 'AGENT_START', agentsStarted: 8 } });
  const exec = execFor();
  const promise = harness.tool.execute({ script: 'await agent("x")', meta: { name: 'Demo', description: 'Demo workflow' } }, exec);
  await Promise.resolve();
  for (let seq = 1; seq <= 8; seq += 1) {
    harness.emit('workflow/agent-start', { id: 'run-1' }, { seq, label: `Demo child ${seq}`, childId: `child-${seq}` });
  }
  let message;
  try { await promise; } catch (error) { message = error.message; }
  assert.match(message, /Check which tasks started/);
  assert.doesNotMatch(message, /Number of agent/);
});

hostTest('a generic error that merely mentions child start keeps plain wording', async () => {
  const harness = createHarness({ result: { stopReason: 'error', error: 'could not start a child: provider refused (active child limit: 8)', agentsStarted: 9 } });
  const exec = execFor();
  await assert.rejects(
    harness.tool.execute({ script: 'await agent("x")', meta: { name: 'Demo', description: 'Demo workflow' } }, exec),
    (error) => /Workflow failed\./.test(error.message) && /could not start a child: provider refused \(active child limit: 8\)/.test(error.message)
      && !/cancelled this run/.test(error.message),
  );
});

hostTest('workflow run is registered for workflow-child recognition before any await and removed once settled', async () => {
  const { getSharedBag } = await import('../lib/shared.js');
  const harness = createHarness({ result: { stopReason: 'completed', value: 1, agentsStarted: 0 } });
  const exec = execFor();
  const promise = harness.tool.execute({ script: 'return 1', meta: { name: 'Demo', description: 'Demo workflow' } }, exec);
  const bag = getSharedBag(harness.ctx);
  assert.equal(bag.activeWorkflows.size, 1);
  const [entry] = bag.activeWorkflows.values();
  assert.equal(entry.id, 'run-1');
  assert.equal(entry.parent, exec.agent);
  await promise;
  assert.equal(bag.activeWorkflows.size, 0);
});

hostTest('missing, conflicting or incomplete starts retain multiline values without a count', async () => {
  for (const pairs of [[], [[1, 'a'], [1, 'b']], [[2, 'a']], [[1, 'a'], [2, 'a']]]) {
    const value = 'first\n  second\n';
    const harness = createHarness({ result: { stopReason: 'completed', value, agentsStarted: 1 } });
    const exec = execFor();
    const pending = harness.tool.execute({ script: 'return 1', meta: { name: 'Demo', description: 'demo' } }, exec);
    for (const [seq, childId] of pairs) harness.emit('workflow/agent-start', { id: 'run-1' }, { seq, childId });
    const out = await pending;
    assert.match(out.text, /Workflow finished\./);
    assert.doesNotMatch(out.text, /It started/);
    assert.equal(JSON.parse(exec.agent.session.events.at(-1).data.resultText), value);
    assert.equal(exec.agent.session.events.at(-1).data.confirmedStarts, undefined);
  }
});

hostTest('script text cannot impersonate a host concurrency failure', async () => {
  const harness = createHarness({ result: { stopReason: 'error', error: LIMIT_ERROR } });
  await assert.rejects(harness.tool.execute({ script: 'throw 1', meta: { name: 'Demo', description: 'demo' } }, execFor()),
    error => /Workflow failed/.test(error.message) && !/Check which tasks started/.test(error.message));
});

hostTest('host-gated: real workflow-ptc engine labels the first child "<meta name> child 1"', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const Engine = (await import('@deepseek-ai/dsh-workflow-ptc')).default;
  const starts = [];
  const ctx = new Context();
  ctx.provide('subagents', {
    getProvider: name => name === 'spawn' ? { name: 'spawn', inheritsParentContext: false } : undefined,
    startActivation(spec) {
      starts.push({ provider: spec.provider, label: spec.label, delivery: spec.delivery, parentId: spec.parent?.id, prompt: spec.prompt });
      return Promise.resolve({ childId: 'child-1', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'OK' }] }), dispose: async () => {} });
    },
  });
  ctx.provide('ptcRuntime', {
    language: 'typescript',
    programFormat: 'function-body',
    resolve: spec => ({ ...spec, cwd: spec.cwd ?? 'C:/tmp', timeoutMs: null }),
    run: async (spec) => {
      // Drive the real host bindings the way the guest program would:
      // begin, startChild, childResult, progress(agent-start), then complete.
      const host = spec.bindings[0].functions;
      await host.begin();
      const { callId, childId } = await host.startChild({ prompt: 'do it' });
      const child = await host.childResult({ callId });
      await host.progress([{ type: 'agent-start', info: { seq: 1, label: 'Demo child 1', childId } }]);
      return { value: { value: 'OK', stopReason: 'completed', agentsStarted: 1 } };
    },
  });
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) });
  ctx.provide('workingDirectory', { ensure: async () => 'C:/tmp' });
  const engine = new Engine(ctx, {
    provider: 'spawn', maxConcurrentAgents: 8, maxTotalAgents: 1000, maxItemsPerCall: 4096, syncTimeoutMs: 5000,
  });
  const parent = { id: 'agent-1', session: { id: 'agent-1' } };
  const run = engine.start({
    script: 'return await agent("do it")',
    meta: { name: 'Demo', description: 'Demo workflow' },
    parent,
  });
  const result = await run.result;
  assert.equal(starts.length, 1);
  assert.equal(starts[0].label, 'Demo child 1');
  assert.equal(starts[0].delivery, 'caller');
  assert.equal(starts[0].parentId, 'agent-1');
  assert.equal(result.stopReason, 'completed');
  assert.equal(result.value, 'OK');
  await run.dispose();
});

hostTest('agent-start counting still works when workflow progress logging is off', async () => {
  const harness = createHarness({ result: { stopReason: 'error', error: LIMIT_ERROR, errorCode: 'AGENT_START', agentsStarted: 9 } });
  harness.configView.workflowProgressLog = false;
  const exec = execFor();
  const promise = harness.tool.execute({ script: 'await agent("x")', meta: { name: 'Demo', description: 'Demo workflow' } }, exec);
  await Promise.resolve();
  for (let seq = 1; seq <= 8; seq += 1) {
    harness.emit('workflow/agent-start', { id: 'run-1' }, { seq, label: `Demo child ${seq}`, childId: `child-${seq}` });
  }
  let message;
  try { await promise; } catch (error) { message = error.message; }
  assert.match(message, /Check which tasks started/);
  assert.doesNotMatch(message, /Number of agent/);
  assert.doesNotMatch(message, /Subagent \d+ \(Demo child \d+\) started/);
  assert.doesNotMatch(message, /outcome couldn’t be confirmed|无法确认执行结果/);
  const runEnd = exec.agent.session.events.find((event) => event.type === 'tool-workflow/run-end');
  assert.equal(runEnd.data.agentLimit, true);
});
