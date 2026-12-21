import assert from 'node:assert/strict';
import { hostTestFor } from './_host-gate.mjs';

const test = await hostTestFor('../lib/agent.js', '../lib/list-models.js');
const task = { description: 'Check selected model', prompt: 'Check.' };
const parentRoute = { provider: 'a', model: 'current' };
const other = { provider: 'b', model: 'other' };

async function setup(agentOptions, agentLang = 'en') {
  const { createAgentTool } = await import('../lib/agent.js');
  const { createListModelsTool } = await import('../lib/list-models.js');
  const { resolveChildAgentOptions } = await import('@deepseek-ai/dsh-subagent');
  const definitions = new Map();
  const requests = [];
  const agent = { options: { provider: 'old', model: 'stale' }, model: { current: () => ({ ...parentRoute, reasoningEffort: 'high' }) } };
  const exec = { agent, signal: new AbortController().signal, toolStep: { declares: def => definitions.get(def.name) === def } };
  const backend = { name: 'spawn', continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true, depthLimit: true } };
  const tools = {
    register(def) { definitions.set(def.name, def); },
    get: name => definitions.get(name), getAll: () => [...definitions.values()],
  };
  const subagents = {
    getProvider: () => backend, resolveMaxDepth: () => 4,
    startActivation(spec) {
      requests.push({ spec, child: resolveChildAgentOptions(spec.parent, spec.agentOptions, 1) });
      return { childId: 'stable-id', name: 'worker/check', result: new Promise(() => {}) };
    },
  };
  const llm = {
    listProviders: () => [{ id: 'a' }, { id: 'b' }],
    listModels: id => id === 'a' ? [{ id: 'current' }, { id: 'extra' }] : [{ id: 'other' }],
    resolveModelInfo: (provider, id) => ({ provider, id, name: id }),
    resolveCallConfig: route => ({ reasoningEffort: 'medium', ...route }),
  };
  const policy = { allowedRoutes: () => [parentRoute], defaultRoute: () => undefined };
  const ctx = {
    subagents, tools, get: key => ({ tools, subagents, llm, subagentModelSelection: policy })[key],
    effect: f => f(), on() {}, systemPrompt: { getContextOrder() {}, context() {} },
  };
  const view = { settings: { agentLang, subagentProvider: 'spawn' }, agentLang };
  const tool = createAgentTool(ctx, view, { agentOptions });
  tools.register(tool);
  const list = createListModelsTool(ctx, view);
  tools.register(list);
  const query = args => list.execute(args, exec);
  const render = value => list.output.render({}, value)[0].text;
  return { task: args => tool.execute({ ...task, ...args }, exec), query, render, backend, policy, llm, requests, tool, ctx, exec };
}

test('a provider-scoped query reads only that provider directory', async () => {
  const f = await setup();
  const calls = [];
  f.llm.listModels = id => { calls.push(id); return [{ id: `${id}-model` }]; };
  await f.query({ provider: 'b' });
  assert.deepEqual(calls, ['b']);
  calls.length = 0;
  await f.query({ provider: 'b', model: 'b-model' });
  assert.deepEqual(calls, ['b']);
  calls.length = 0;
  await f.query({ provider: 'ghost' });
  assert.deepEqual(calls, []);
  calls.length = 0;
  await f.query({});
  assert.deepEqual(calls.sort(), ['a', 'b']);
});

test('a provider-scoped page ignores the unread provider and follows the provider list or its own models', async () => {
  const f = await setup();
  let providers = [{ id: 'a' }, { id: 'b' }];
  let models = { a: ['a1', 'a2'], b: ['b1'] };
  const calls = [];
  f.llm.listProviders = () => providers;
  f.llm.listModels = id => {
    calls.push(id);
    if (id === 'b') throw new Error('b directory unavailable');
    return (models[id] ?? []).map(model => ({ id: model }));
  };
  const first = await f.query({ provider: 'a', page_size: 1 });
  // Only the named provider is read, and the failing sibling is not reported.
  assert.deepEqual(calls, ['a']);
  assert.deepEqual(first.failedProviders, []);
  assert.equal(first.partial, false);
  assert.deepEqual(first.entries.map(entry => entry.model), ['a1']);
  const token = first.version;
  // The sibling's models changed; the scoped page's token stays valid.
  models.b = ['b2'];
  const second = await f.query({ provider: 'a', page: 2, version: token, page_size: 1 });
  assert.equal(second.version, token);
  assert.deepEqual(second.entries.map(entry => entry.model), ['a2']);
  // Asking for the failing provider marks only it as incomplete.
  const failed = await f.query({ provider: 'b' });
  assert.deepEqual(failed.failedProviders, ['b']);
  assert.equal(failed.partial, true);
  // This provider's own models invalidate the token ...
  models.a = ['a1'];
  const own = await f.query({ provider: 'a', page_size: 1 });
  assert.notEqual(own.version, token);
  await assert.rejects(f.query({ provider: 'a', page: 2, version: token, page_size: 1 }));
  // ... and so does a changed provider list.
  providers = [{ id: 'a' }, { id: 'c' }];
  const renamed = await f.query({ provider: 'a', page_size: 1 });
  assert.notEqual(renamed.version, own.version);
  await assert.rejects(f.query({ provider: 'a', page: 2, version: own.version, page_size: 1 }));
});

test('live preset scope controls declarations and step-specific recovery hints', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { createScope, bindScopeParent } = await import('@deepseek-ai/dsh-scope');
  const { ToolsService } = await import('@deepseek-ai/dsh-tools');
  const { NativeToolRegistry, ToolStep } = await import('@deepseek-ai/dsh-tools/pipeline');
  const { makeConfigView } = await import('../lib/config-view.js');
  const { createAgentTool } = await import('../lib/agent.js');
  const { createWaitTool } = await import('../lib/wait.js');
  const { createListModelsTool } = await import('../lib/list-models.js');
  const f = await setup();
  const root = new Context();
  root.provide('systemPrompt', { tools() {} });
  root.provide('subagents', f.ctx.subagents);
  root.provide('subagentModelSelection', f.policy);
  new ToolsService(root);
  root.tools.setRoot(new NativeToolRegistry());
  const key = {};
  const scope = createScope(root, key);
  try {
    const { ctx } = scope;
    bindScopeParent(f.exec.agent, key);
    const view = makeConfigView(ctx, { get: () => ({ agentLang: 'en' }), read: () => ({ issues: [] }) });
    const agent = createAgentTool(ctx, view);
    ctx.tools.register(agent);
    const before = ToolStep.capture(root.tools, f.exec.agent);
    assert.doesNotMatch(agent.description, /async_wait|async_list_subagent_models/);
    ctx.tools.register(createWaitTool(ctx, view));
    ctx.tools.register(createListModelsTool(ctx, view));
    assert.equal(root.tools.get('async_wait'), undefined);
    agent.rebuildText();
    assert.match(agent.description, /async_wait/);
    assert.match(agent.description, /async_list_subagent_models/);
    const current = ToolStep.capture(root.tools, f.exec.agent);
    const call = (toolStep, args) => agent.execute({ ...task, ...args }, { ...f.exec, toolStep });
    assert.match((await call(current)).text, /async_wait.*stable-id/);
    assert.doesNotMatch((await call(before)).text, /async_wait/);
    await assert.rejects(call(current, other), /async_list_subagent_models/);
    await assert.rejects(call(before, other), e => !e.message.includes('async_list_subagent_models'));
  } finally { await scope.dispose(); }
});

async function batchRunner({ ctx, exec }) {
  const { executeToolBatch, ToolExecutionPipeline, ToolStep } = await import('@deepseek-ai/dsh-tools/pipeline');
  ctx.tools.checkGuards = () => undefined;
  ctx.waterfall = (...args) => args.at(-1)();
  ctx.events = { dispatch: () => [] };
  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  return async (args, name = 'async_list_subagent_models') => {
    const calls = [{ id: 'call', name, arguments: JSON.stringify(args) }];
    const toolStep = ToolStep.capture(ctx.tools, exec.agent);
    const { results } = await executeToolBatch({ ...exec, toolStep, calls }, pipeline);
    const { result } = results[0];
    assert.ok(!result.isError, JSON.stringify({ args, result }));
    return result.content[0].text;
  };
}

test('host batch accepts lossless outputs across list, search, page, detail, partial and launch paths', async () => {
  const f = await setup();
  const run = await batchRunner(f);
  f.policy.allowedRoutes = () => [parentRoute, { provider: 'missing', model: 'only' }];
  f.llm.resolveModelInfo = (provider, id) => {
    if (provider === 'missing') throw Object.assign(new Error(), { code: 'NO_ADAPTER' });
    if (id === 'no') throw Object.assign(new Error(), { code: 'UNKNOWN_MODEL' });
    return { provider, id, name: id };
  };
  assert.match(await run({}), /Subagent model providers/);
  assert.match(await run({ query: 'current' }), /a\/current/);
  assert.match(await run({ provider: 'a' }), /a\/extra/);
  assert.match(await run(parentRoute), /a\/current/);
  assert.match(await run({ provider: 'a', model: 'no' }), /Not listed/);
  assert.match(await run({ provider: 'missing', model: 'only' }), /missing\/only.*From the allowlist/);
  assert.match(await run({ provider: 'missing', model: 'no' }), /Not listed/);
  const page = await f.query({ page_size: 1 });
  assert.match(await run(page.next), /Page 2/);
  f.llm.listModels = () => { throw new Error('offline'); };
  assert.match(await run({ query: 'absent' }), /incomplete/);
  assert.match(await run({ ...task, provider: '', model: '', reasoning_effort: '' }, 'async_agent'), /Inherited/);
  assert.match(await run({ ...task, ...parentRoute, reasoning_effort: '' }, 'async_agent'), /medium/);
  assert.equal(f.requests.length, 2);
});

test('omitted selection uses current parent or independent DSH default; never consults the allowlist', async () => {
  const f = await setup({ maxTokens: 300 });
  f.policy.allowedRoutes = () => assert.fail('not an explicit choice');
  const inherited = await f.task();
  assert.deepEqual(inherited.route, { ...parentRoute, reasoningEffort: 'high' });
  assert.match(inherited.text, /a\/current.*Inherited/);
  assert.doesNotMatch(inherited.text, /async_wait/);
  assert.match(inherited.text, /stable-id\nSubagent address: worker\/check/);
  assert.equal(inherited.address, 'worker/check');
  f.policy.defaultRoute = () => other;
  const changed = await f.task();
  assert.deepEqual(changed.route, { ...other, reasoningEffort: 'medium' });
  assert.match(changed.text, /DSH default/);
  assert.equal(f.requests[1].child.maxTokens, 300);
  assert.equal(f.requests[1].child.model, 'other');
  assert.equal(f.requests[1].spec.maxDepth, 4);
  const effort = await setup({ reasoningEffort: 'low' });
  assert.equal((await effort.task()).route.reasoningEffort, 'low');
  effort.policy.defaultRoute = () => parentRoute;
  assert.equal((await effort.task()).route.reasoningEffort, 'medium');
  assert.equal(effort.requests[1].child.reasoningEffort, undefined);
});

test('row and backend defaults precede DSH; explicit same-route effort resets and policy is rechecked', async () => {
  const f = await setup({ model: 'current', maxTokens: 200 });
  f.policy.defaultRoute = () => assert.fail('row model has priority');
  assert.equal((await f.task()).route.reasoningEffort, 'high');
  f.backend.agentRouteDefaults = other;
  const mixed = await f.task();
  assert.deepEqual(mixed.route, { provider: 'b', model: 'current', reasoningEffort: 'medium' });
  assert.match(mixed.text, /Provider: b.*Backend default/);
  assert.match(mixed.text, /Model: current.*Tool default/);
  const explicit = await f.task(parentRoute);
  assert.equal(explicit.route.reasoningEffort, 'medium');
  assert.equal(f.requests[2].child.reasoningEffort, undefined);
  assert.equal((await f.task({ ...parentRoute, reasoning_effort: 'low' })).route.reasoningEffort, 'low');
  f.llm.resolveCallConfig = route => { f.policy.allowedRoutes = () => [other]; return route; };
  await assert.rejects(f.task(parentRoute), /target_tool.*async_agent/);
  assert.equal(f.requests.length, 4);
});

test('unsupported reasoning effort names the effort and lists available efforts in both languages', async () => {
  for (const lang of ['zh', 'en']) {
    for (const discovery of [true, false]) {
      const f = await setup(undefined, lang);
      f.policy.allowedRoutes = () => [other];
      f.llm.resolveCallConfig = async () => { throw Object.assign(new Error('provider "b" model "other" does not support reasoning effort "ultra"'), { code: 'UNSUPPORTED_REASONING_EFFORT' }); };
      f.llm.resolveModelInfo = (provider, id) => ({ provider, id, name: id, reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }] } });
      const call = { ...other, reasoning_effort: 'ultra' };
      const opts = discovery ? {} : { toolStep: { declares: def => def.name !== 'async_list_subagent_models' } };
      const expected = lang === 'zh'
        ? '模型 b/other 不支持推理强度 ultra。子代理没有启动。支持的推理强度：low、medium、high。请改用其中之一，或去掉 reasoning_effort 使用该模型的默认值。'
        : 'Model b/other doesn’t support reasoning effort ultra. The subagent didn’t start. Supported efforts: low, medium, high. Use one of them, or omit reasoning_effort to use the model’s default.';
      await assert.rejects(f.tool.execute({ ...task, ...call }, { ...f.exec, ...opts }), e => {
        assert.equal(e.message, expected);
        assert.equal(e.code, 'UNSUPPORTED_REASONING_EFFORT');
        assert.doesNotMatch(e.message, lang === 'zh' ? /无法读取所选模型/ : /Couldn’t read/);
        return true;
      });
      assert.equal(f.requests.length, 0);
    }
  }
});

test('a model without reasoning efforts is told to omit the effort; a failed re-read suggests omitting it', async () => {
  for (const lang of ['zh', 'en']) {
    const run = async (info, opts = {}) => {
      const f = await setup(undefined, lang);
      f.policy.allowedRoutes = () => [other];
      f.llm.resolveCallConfig = async () => { throw Object.assign(new Error('no reasoning'), { code: 'UNSUPPORTED_REASONING_EFFORT' }); };
      f.llm.resolveModelInfo = info;
      return { f, call: (extra = {}) => f.tool.execute({ ...task, ...other, reasoning_effort: 'ultra' }, { ...f.exec, ...extra }) };
    };
    const none = await run((provider, id) => ({ provider, id, name: id }));
    await assert.rejects(none.call(), e => {
      assert.equal(e.message, lang === 'zh'
        ? '模型 b/other 没有可选的推理强度。子代理没有启动。请去掉 reasoning_effort 再调用。'
        : 'Model b/other has no reasoning efforts to choose from. The subagent didn’t start. Omit reasoning_effort and call again.');
      assert.equal(e.code, 'UNSUPPORTED_REASONING_EFFORT');
      assert.doesNotMatch(e.message, /请改用|Use one of them|支持的推理强度/);
      return true;
    });
    assert.equal(none.f.requests.length, 0);
    const failed = await run(() => { throw new Error('offline'); });
    await assert.rejects(failed.call(), e => {
      assert.equal(e.message, lang === 'zh'
        ? '模型 b/other 不支持推理强度 ultra。子代理没有启动。请去掉 reasoning_effort 使用该模型的默认值。可用 async_list_subagent_models({"provider":"b","model":"other"}) 查看该模型的推理强度。'
        : 'Model b/other doesn’t support reasoning effort ultra. The subagent didn’t start. Omit reasoning_effort to use the model’s default. Use async_list_subagent_models({"provider":"b","model":"other"}) to list this model’s efforts.');
      assert.equal(e.code, 'UNSUPPORTED_REASONING_EFFORT');
      assert.doesNotMatch(e.message, /支持的推理强度|Supported efforts/);
      return true;
    });
    // R-1: no pointer to a query tool the session cannot call.
    await assert.rejects(failed.call({ toolStep: { declares: def => def.name !== 'async_list_subagent_models' } }), e => {
      assert.equal(e.message, lang === 'zh'
        ? '模型 b/other 不支持推理强度 ultra。子代理没有启动。请去掉 reasoning_effort 使用该模型的默认值。'
        : 'Model b/other doesn’t support reasoning effort ultra. The subagent didn’t start. Omit reasoning_effort to use the model’s default.');
      assert.doesNotMatch(e.message, /async_list_subagent_models/);
      return true;
    });
    assert.equal(failed.f.requests.length, 0);
  }
});

test('without resolveCallConfig an unsupported effort uses the same message; other errors keep the model-info copy', async () => {
  const f = await setup(undefined, 'zh');
  f.policy.allowedRoutes = () => [other];
  delete f.llm.resolveCallConfig;
  f.llm.resolveModelInfo = (provider, id) => ({ provider, id, name: id, reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } });
  await assert.rejects(f.tool.execute({ ...task, ...other, reasoning_effort: 'ultra' }, f.exec), e => {
    assert.equal(e.code, 'UNSUPPORTED_REASONING_EFFORT');
    assert.equal(e.message, '模型 b/other 不支持推理强度 ultra。子代理没有启动。支持的推理强度：low、high。请改用其中之一，或去掉 reasoning_effort 使用该模型的默认值。');
    return true;
  });
  assert.equal(f.requests.length, 0);
  f.llm.resolveCallConfig = async () => { throw Object.assign(new Error('provider "b" model "other" unknown'), { code: 'UNKNOWN_MODEL' }); };
  await assert.rejects(f.tool.execute({ ...task, ...other, reasoning_effort: 'ultra' }, f.exec), e => {
    assert.match(e.message, /^无法读取所选模型的信息：b\/other。/);
    assert.equal(e.code, undefined);
    return true;
  });
  assert.equal(f.requests.length, 0);
});

test('legacy cwd, invalid pairs and non-continuable backends reject before activation with localized guidance', async () => {
  for (const lang of ['en', 'zh']) {
    const f = await setup(undefined, lang);
    assert.ok(!('cwd' in f.tool.parameters.properties));
    await assert.rejects(f.task({ cwd: '.' }), lang === 'zh' ? /请移除.*cwd.*workdir/ : /Remove.*cwd.*workdir/);
    await assert.rejects(f.task({ provider: 'a', reasoning_effort: 'low' }), lang === 'zh' ? /指定推理强度/ : /reasoning effort/);
    f.policy.allowedRoutes = () => undefined;
    await assert.rejects(f.task(parentRoute), /DSH/);
    f.backend.continuable = false;
    await assert.rejects(f.task(), lang === 'zh' ? /不支持这项请求/ : /doesn’t support/);
    assert.equal((await f.query(parentRoute)).verdict, 'notAllowed');
    assert.equal(f.requests.length, 0);
  }
});

test('real native and async definitions distinguish explicit authorization, aliases, restrictions and step identity', async () => {
  const { apply } = await import('@deepseek-ai/dsh-tool-subagent');
  const f = await setup();
  apply(f.ctx, { provider: 'spawn', toolName: 'delegate', modelSelection: true });
  apply(f.ctx, { provider: 'spawn', toolName: 'fixed', modelSelection: false });
  assert.equal((await f.query({})).verdict, 'unconfirmed');
  const inspect = (target_tool, route = parentRoute) => f.query({ target_tool, ...route });
  assert.equal((await inspect('fixed')).verdict, 'notAllowed');
  assert.equal((await inspect('delegate', other)).verdict, 'notAllowed');
  assert.equal((await inspect('async_agent', other)).verdict, 'notAllowed');
  f.policy.allowedRoutes = () => undefined;
  assert.equal((await inspect('async_agent')).verdict, 'notAllowed');
  assert.equal((await inspect('delegate')).verdict, 'allowed');
  assert.equal((await inspect('delegate', other)).verdict, 'notAllowed');
  const entries = await inspect('delegate', { provider: 'a' });
  assert.equal(entries.entries.find(e => e.model === 'extra').verdict, 'notAllowed');
  assert.match(f.render(entries), /a\/extra.*Not allowed/);
  f.exec.toolStep.declares = () => false;
  assert.equal((await inspect('delegate')).verdict, 'notAllowed');
  f.exec.toolStep.declares = () => { throw new Error('private'); };
  const unknown = await inspect('delegate', {});
  assert.equal(unknown.verdict, 'unconfirmed');
  assert.equal(unknown.entries[0].countKind, 'catalog');
  assert.doesNotMatch(f.render(unknown), /private/);
});

test('steps, opaque PTC roots, provider display names and partial totals are reported in both languages', async () => {
  for (const lang of ['en', 'zh']) {
    const f = await setup(undefined, lang);
    const zh = lang === 'zh';
    f.llm.listProviders = () => [{ id: 'a', name: 'Display Name' }, { id: 'b' }];
    assert.equal((await f.query({ provider: 'a', query: ' dISPlay ' })).entries.length, 2);
    f.llm.listModels = () => { throw new Error('offline'); };
    const first = await f.query({ page_size: 1 });
    assert.match(f.render(first), zh ? /已取得 2 条/ : /2 results retrieved/);
    f.exec.toolStep.declares = () => false;
    assert.match(f.render(await f.query({})), zh ? /此工具在当前步骤不可用/ : /can’t be used in the current step/);
    f.exec.toolStep.declares = () => { throw new Error('private'); };
    assert.match(f.render(await f.query({})), zh ? /无法确认此工具/ : /Couldn’t confirm whether this tool/);
    f.ctx.tools.get = () => undefined;
    f.ctx.tools.getAll = () => [{ name: 'run_code' }];
    const opaque = await f.query({ target_tool: 'async_agent' });
    assert.equal(opaque.verdict, 'unconfirmed');
    assert.match(f.render(opaque), zh ? /适用性未确认/ : /Not confirmed/);
  }
});

test('catalog failures are incomplete, not a zero count or no matches', async () => {
  const f = await setup();
  f.llm.listModels = id => { if (id === 'b') throw new Error('private'); return [{ id: 'current' }]; };
  const result = await f.query({});
  assert.equal(result.partial, true);
  assert.deepEqual(result.failedProviders, ['b']);
  assert.equal(result.entries.find(e => e.id === 'b').countKind, 'unknown');
  const empty = f.render(await f.query({ provider: 'b' }));
  assert.match(empty, /couldn’t be listed: b/);
  assert.match(empty, /incomplete/);
  assert.doesNotMatch(empty, /private|no models listed|No matching/);
});
