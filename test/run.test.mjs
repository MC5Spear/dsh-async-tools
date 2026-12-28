import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { ESCALATION_SCHEMA_FIELDS } from '@deepseek-ai/dsh-sandbox'
import { registerRun } from '../lib/run-tool.js'

const args = { command: 'echo ready', description: 'Check that the shell responds' }

function fixture(mode = 'workspace-write') {
  const calls = { starts: [], approvals: [], specs: [], waits: [] }
  const config = { defaultYieldSec: 20, maxWaitSec: 600, maxResultChars: 12000, agentLang: 'en' }
  const agent = { id: 'a', session: {}, inbox: { nextStep: [] } }
  const exec = { agent, signal: new AbortController().signal, callId: 'call', parent: { token: Symbol() } }
  const cwd = resolve('.local/tmp/run')
  const ctx = {
    get: name => ctx[name],
    tools: { register(tool) { calls.tool = tool } },
    on: () => () => {},
    workingDirectory: { ensure: () => cwd },
    sandboxPolicy: {
      resolve(request) {
        assert.equal(request.session, agent.session)
        assert.equal(request.parent, exec.parent.token)
        return { mode, workspaceRoot: cwd }
      },
    },
    approval: { request(request) { calls.approvals.push(request); return calls.grant ?? 'rejected' } },
    shellEnv: { collect: () => ({ DSH_TEST: 'yes' }) },
    shell: {
      sandboxMode: mode ?? undefined,
      resolve(request) { calls.specs.push(request); return request },
      async execute(spec) {
        calls.processSignal = spec.signal
        return { status: 'completed', done: Promise.resolve(), exitCode: 7 }
      },
    },
    jobs: {
      start(spec) { calls.starts.push(spec); calls.done = spec.run().done; return 'job' },
      async wait(id, ms) {
        calls.waits.push(ms)
        return { id, owner: agent.id, output: {}, ...await calls.done }
      },
      read: () => ({ chunks: [{ channel: 'stdout', text: 'ready' }] }),
      remove: () => { calls.removed = true },
    },
  }
  registerRun(ctx, () => config)
  return { calls, cwd, config, invoke: extra => calls.tool.execute({ ...args, ...extra }, exec) }
}

test('same, lower and null sandbox requests retain the current policy without approval', async () => {
  for (const mode of ['read-only', 'workspace-write', 'danger-full-access']) {
    const { calls, invoke, cwd } = fixture(mode)
    assert.deepEqual(calls.tool.parameters.properties.sandbox_permissions, ESCALATION_SCHEMA_FIELDS.command.sandbox_permissions)
    for (const requested of new Set([mode, 'read-only', null, ...(mode === 'danger-full-access' ? ['workspace-write'] : [])])) {
      await invoke({ sandbox_permissions: requested, justification: null })
      assert.deepEqual(calls.specs.at(-1).sandboxPolicy, { mode, workspaceRoot: cwd })
    }
    assert.equal(calls.approvals.length, 0)
  }
})

test('strict escalation delegates approval, blocks rejection and applies only to the approved call', async () => {
  const { calls, invoke } = fixture()
  const request = { sandbox_permissions: 'danger-full-access' }
  await assert.rejects(invoke({ ...request, justification: null }), { code: 'SANDBOX_ESCALATION_INVALID_ARGUMENT' })
  assert.equal(calls.approvals.length, 0)
  request.justification = 'Read a file outside the workspace.'
  await assert.rejects(invoke(request), { code: 'SANDBOX_ESCALATION_REJECTED' })
  assert.equal(calls.starts.length, 0)
  calls.grant = 'allowed-once'
  await invoke(request)
  await invoke({})
  assert.deepEqual(calls.specs.map(spec => spec.sandboxPolicy.mode), ['danger-full-access', 'workspace-write'])
  assert.equal(calls.approvals[0].toolName, 'async_run')
})

test('plain executors omit escalation, reject unsupported access and enforce the command contract', async () => {
  const { calls, invoke } = fixture(null)
  assert.equal(calls.tool.parameters.properties.sandbox_permissions, undefined)
  await assert.rejects(invoke({ sandbox_permissions: 'workspace-write' }))
  await assert.rejects(invoke({ description: '  ' }))
  await assert.rejects(invoke({ command: '' }))
  await assert.rejects(calls.tool.execute({ command: args.command }, {}))
  assert.equal(calls.starts.length, 0)
  await invoke({ sandbox_permissions: null, justification: null })
})

test('yield bounds follow live settings and do not arm an executor deadline', async () => {
  const { calls, invoke, config, cwd } = fixture()
  for (const yield_ms of [-1, 5000, 1000000]) await invoke({ yield_ms, workdir: 'subdir' })
  config.defaultYieldSec = 7
  config.maxWaitSec = 13
  await invoke({})
  await invoke({ yield_ms: 90000 })
  assert.deepEqual(calls.waits, [1000, 5000, 600000, 7000, 13000])
  assert.equal(calls.specs[0].workdir, resolve(cwd, 'subdir'))
  assert.equal(calls.specs[0].onExpiry, 'none')
  assert.equal(calls.specs[0].dshEnv.DSH_TEST, 'yes')
  assert.equal(calls.starts[0].label, args.description)
  assert.deepEqual(calls.starts[0].toolCall, { callId: 'call', rootCallId: 'call' })
})

test('launch failure after detaching settles the background job cleanly without throwing', async () => {
  const deferred = Promise.withResolvers()
  const detached = []
  let tool
  let done
  const config = { defaultYieldSec: 20, maxWaitSec: 600, maxResultChars: 12000, agentLang: 'en' }
  const agent = { id: 'a', session: {}, inbox: { nextStep: [] } }
  const exec = { agent, signal: new AbortController().signal, callId: 'call', parent: { token: Symbol() } }
  const ctx = {
    get: name => ctx[name],
    tools: { register(registered) { tool = registered } },
    on: () => () => {},
    workingDirectory: { ensure: () => resolve('.local/tmp/run') },
    shellEnv: { collect: () => ({}) },
    shell: {
      resolve: request => request,
      execute: () => deferred.promise,
    },
    jobs: {
      start(spec) { done = spec.run().done; return 'bg-job' },
      wait: async id => ({ id, owner: agent.id, status: 'running', output: {} }),
      detach: id => detached.push(id),
    },
  }
  registerRun(ctx, () => config)
  const result = await tool.execute(args, exec)
  assert.equal(result.status, 'running')
  assert.equal(result.job_id, 'bg-job')
  assert.deepEqual(detached, ['bg-job'])
  deferred.reject(new Error('late preparation failure'))
  assert.deepEqual(await done, { status: 'failed', detail: 'Error: late preparation failure' })
})
