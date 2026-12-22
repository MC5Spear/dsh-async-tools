import assert from 'node:assert/strict'
import path from 'node:path'
import { hostTestFor } from './_host-gate.mjs'
import { DEFAULTS } from '../lib/config.js'
import { namedText } from '../lib/text.js'
const test = await hostTestFor('../lib/jobs.js', '../lib/delivery.js')

async function runFixture() {
  const { createRunTool } = await import('../lib/jobs.js')
  const { createDeliveryLedger } = await import('../lib/delivery.js')
  const { getSharedBag } = await import('../lib/shared.js')
  const { makeConfigView } = await import('../lib/config-view.js')
  const policy = { mode: 'workspace-write' }
  const calls = []
  const agent = { id: 'a', session: {}, inbox: { nextStep: [], nextTurn: [] } }
  const settings = { ...DEFAULTS, agentLang: 'en', silentFailureGuard: false, maxResultChars: 1 }
  const proc = { done: Promise.resolve(), status: 'completed', exitCode: 0 }
  let hooks, job, seq = 0
  const ctx = {
    get(name) { return this[name] }, on() {}, agents: { get: () => agent },
    sandboxPolicy: { resolve: ({ session }) => { assert.equal(session, agent.session); return policy } },
    shell: { sandboxMode: 'read-only', resolve: req => req, execute(spec) { calls.push(['execute', spec.sandboxPolicy.mode]); return proc } },
    workingDirectory: { ensure: () => process.cwd() }, shellEnv: { collect: () => ({}) },
    jobs: {
      start(spec) {
        calls.push(['start', spec.owner]); const id = `j${++seq}`
        job = { id, owner: agent.id, status: 'running' }
        hooks = spec.run({ id })
        return id
      },
      async wait() { calls.push(['wait']); Object.assign(job, await hooks.done); return job },
      read: () => ({ job, chunks: [] }),
    },
    approval: {
      effectivePolicy(session) { assert.equal(session, agent.session); return session.policy ?? 'ask' },
      request: () => { calls.push(['approval']); return 'allowed-once' },
    },
  }
  const shared = getSharedBag(ctx)
  const settingsState = { get: () => settings, read: () => ({ issues: [] }) }
  shared.isAdoptedOwner = () => true
  shared.delivery = createDeliveryLedger({ ctx, settingsState, shared })
  const tool = createRunTool(ctx, makeConfigView(ctx, settingsState))
  const run = (extra = {}, signal) => tool.execute({ command: 'sample', description: 'sample', ...extra }, { agent, callId: `c${seq}`, signal })
  return { ctx, agent, calls, run, policy, proc, shared }
}
const request = mode => ({ sandbox_permissions: mode, justification: 'test fixture' })

test('the current session mode, not the default executor mode, determines strict widening', async () => {
  const { policy, ctx, calls, run } = await runFixture()
  for (const mode of ['workspace-write', 'danger-full-access']) {
    policy.mode = mode
    await assert.rejects(run(request('workspace-write')), /don’t extend/)
  }
  policy.mode = 'workspace-write'
  for (const decision of ['rejected', 'cancelled', 'unavailable']) {
    ctx.approval.request = () => decision
    await assert.rejects(run(request('danger-full-access')), /didn’t start/)
  }
  delete ctx.approval
  await assert.rejects(run(request('danger-full-access')), /No approval method/)
  await assert.rejects(run({}, AbortSignal.abort()), /cancelled/)
  assert.deepEqual(calls, [])
})

test('an approved wider mode affects one launch only and a pending steer ends the first wait', async () => {
  const { agent, calls, run, policy } = await runFixture()
  agent.inbox.nextStep.push({ id: 'prior', source: { kind: 'user' } })
  assert.equal((await run(request('danger-full-access'))).reason, 'user-steer')
  assert.deepEqual(calls, [['approval'], ['start','a'], ['execute','danger-full-access']])
  assert.equal(policy.mode, 'workspace-write')
  agent.inbox.nextTurn.push(agent.inbox.nextStep.pop())
  await run()
  assert.deepEqual(calls.slice(3), [['start','a'], ['execute','workspace-write'], ['wait']])
})

test('a registry rejection after run(handle) still starts no shell', async () => {
  const { ctx, calls, run } = await runFixture()
  ctx.jobs.start = spec => {
    spec.run({ id: 'rejected' })
    throw new Error('registration failed')
  }
  await assert.rejects(run(), /registration failed/)
  await Promise.resolve()
  assert.deepEqual(calls, [])
})

test('environment failure and missing resolved directory both prevent registration', async () => {
  const { ctx, run, calls } = await runFixture()
  await assert.rejects(run({ workdir: 'missing-subdir-for-async-tests' }), e => e.message.includes(path.resolve('missing-subdir-for-async-tests')))
  ctx.shellEnv.collect = () => { throw Error('environment\nfailed') }
  await assert.rejects(run(), /didn’t start\.\nenvironment failed/)
  assert.deepEqual(calls, [])
})

test('admission rejection reports the actual limit and only owned active work', async () => {
  const { ctx, run, calls } = await runFixture()
  ctx.jobs.start = () => { throw Object.assign(Error('background job limit reached for this owner (limit: 2)'), { code: 'JOB_LIMIT_REACHED' }) }
  ctx.jobs.list = () => [{ id: 'live', owner: 'a', status: 'running' }, { id: 'stopping', owner: 'a', status: 'stopping' },
    { id: 'done', owner: 'a', status: 'completed' }, { id: 'foreign', owner: 'b', status: 'running' }]
  await assert.rejects(run(), e => {
    assert.ok(e.message.includes(namedText('en', 'job.waitLimit', undefined, { 上限: 2 })))
    assert.match(e.message, /live[\s\S]*stopping/)
    assert.doesNotMatch(e.message, /foreign|done/)
    return true
  })
  assert.deepEqual(calls, [])
})

test('never policy prevents requests and retry hints without suppressing denial diagnostics', async () => {
  const { agent, calls, proc, run, shared } = await runFixture()
  agent.session.policy = 'never'
  await assert.rejects(run(request('danger-full-access')), /didn’t start.*No approval method/)
  assert.deepEqual(calls, [])
  proc.sandbox = { mode: 'workspace-write', denied: true }
  const out = await run()
  assert.match(out.text, /file access denied/)
  assert.doesNotMatch(out.text, /retry this exact command once/)
  const { silentFailureNotes } = await import('../lib/silent-failure.js')
  const guard = shared.jobGuard.get('j1')
  assert.equal(guard.retryAvailable, false)
  const notes = retryAvailable => silentFailureNotes({ ...guard, guard: true, lang: 'en', retryAvailable,
    proc: { exitCode: 1, sandbox: { denied: false } }, collector: { text: () => 'Failed to run because Access is denied' } })
  assert.equal(notes(guard.retryAvailable).length, 1)
  assert.deepEqual(notes(true), [...notes(false), namedText('en', 'job.retryRequest')])
})

test('host denial and runner failure survive one-character output limits with guard off', async () => {
  for (const mode of ['approved-channel', 'no-approval', 'runner', 'killed']) {
    const { ctx, proc, run } = await runFixture()
    if (mode === 'no-approval') delete ctx.approval
    if (mode === 'killed') Object.assign(proc, { status: 'killed', signal: 'SIGTERM' })
    proc.sandbox = { mode: 'workspace-write', denied: mode !== 'runner', runnerFailed: mode === 'runner' }
    const out = await run()
    assert.match(out.text, mode === 'runner' ? /runner itself failed/ : /file access denied/)
    if (mode === 'killed') assert.match(out.text, /SIGTERM/)
    assert.equal(out.text.includes('retry this exact command once'), ['approved-channel', 'killed'].includes(mode))
  }
})

test('no-ledger first returns keep the exit code and signal outcome lines once', async () => {
  const { renderJobRead } = await import('../lib/jobs-common.js')
  const failed = renderJobRead('en', 'x', {
    job: { id: 'x', status: 'failed', exitCode: 3, detail: 'exit code: 3' },
    chunks: [{ channel: 'stderr', text: 'BOOM\n' }],
  }, { maxResultChars: 12000 }, { includeStatus: false })
  assert.match(failed.text, /BOOM/)
  assert.equal(failed.text.match(/exited with code 3/g)?.length, 1, failed.text)
  const killed = renderJobRead('en', 'y', {
    job: { id: 'y', status: 'killed', detail: 'signal: SIGTERM' }, chunks: [],
  }, { maxResultChars: 12000 }, { includeStatus: false })
  assert.equal(killed.text.match(/SIGTERM/g)?.length, 1, killed.text)
  assert.equal(/^Job /m.test(failed.text), false)
  const failedEmpty = renderJobRead('en', 'z', {
    job: { id: 'z', status: 'failed', exitCode: 2, detail: 'exit code: 2' }, chunks: [],
  }, { maxResultChars: 12000 }, { includeStatus: true })
  assert.equal(failedEmpty.text, 'Job z: Failed\nNo output.\nThe command exited with code 2.')
})

test('host preamble noise is replaced by one note only on a matching signature', async () => {
  const fs = await import('node:fs')
  const { renderJobRead, ringDelta, filterHostPreamble } = await import('../lib/jobs-common.js')
  const { hostPreambleNoiseLine } = await import('../lib/text.js')
  const fixture = name => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8').replace(/^(?:#[^\r\n]*(?:\r?\n|$))+/, '')
  const crlf = text => text.replace(/\n/g, '\r\n')
  const read = (stderr, job = { id: 'x', owner: 'a', status: 'completed', exitCode: 0 }, stdout = '') => ({
    job,
    chunks: [
      ...(stdout ? [{ channel: 'stdout', text: stdout }] : []),
      ...(stderr ? [{ channel: 'stderr', text: stderr }] : []),
    ],
  })
  const note = hostPreambleNoiseLine('en')

  // Real rc.2 read-only sample (5.1 default view, CRLF in the original bytes;
  // the fixture is LF by repository encoding rule and converted back here).
  // The first two records are the host preamble; the third is the command's own
  // error and must survive in both line-ending forms.
  const real51 = fixture('clm-preamble-51.txt')
  const real51Success = real51.slice(0, real51.indexOf('Cannot invoke method'))
  const own51 = real51.slice(real51.indexOf('Cannot invoke method'))
  for (const [label, text, own] of [['LF', real51, own51], ['CRLF', crlf(real51), crlf(own51)]]) {
    assert.equal(filterHostPreamble(text), own, label)
    const failed = renderJobRead('en', 'x', read(text, { id: 'x', owner: 'a', status: 'failed', exitCode: 1, detail: 'exit code: 1' }), { maxResultChars: 12000 }, { includeStatus: true })
    assert.equal(failed.text, `Job x: Failed\n[stderr]\n${own}${note}\nThe command exited with code 1.`, label)
    assert.equal(failed.text.includes('Cannot create type'), false, label)
  }
  for (const [label, text] of [['LF', real51Success], ['CRLF', crlf(real51Success)]]) {
    assert.equal(filterHostPreamble(text), '', label)
    const only = renderJobRead('en', 'x', read(text), { maxResultChars: 12000 }, { includeStatus: true })
    assert.equal(only.text, 'Job x: Finished\nNo output.', label)
    assert.doesNotMatch(only.text, /\[stderr\]|Cannot create type|Two errors at the start of stderr/, label)
    const { indexRead, renderSlice } = await import('../lib/delivery-slices.js')
    const slot = indexRead(read(text), 'en')
    assert.equal(slot.length, 0, label)
    assert.equal(slot.parts.join(''), '', label)
    const page = renderSlice(slot, { lang: 'en', limit: 12000, spillLimit: 0, spillMax: 0, recover: false, canWait: false, current: read(text).job, maxResultChars: 12000 })
    assert.equal(page.body, 'Job x: Finished\nNo output.', label)
  }
  // PowerShell 7 concise fixture is still an inferred shape (no real PS7
  // sample yet); the same filter must work in both line-ending forms.
  const clm7 = fixture('clm-preamble-7c.txt')
  const clm7Success = clm7.replace(/\nWrite-Error: boom\n?$/, '\n')
  for (const [label, text, own] of [['LF', clm7, 'Write-Error: boom\n'], ['CRLF', crlf(clm7), 'Write-Error: boom\r\n']]) {
    assert.equal(filterHostPreamble(text), own, label)
    const concise = renderJobRead('en', 'x', read(text), { maxResultChars: 12000 }, { includeStatus: true })
    assert.equal(concise.text, `Job x: Finished\n[stderr]\n${own}${note}`, label)
    const conciseOnly = renderJobRead('en', 'x', read(label === 'CRLF' ? crlf(clm7Success) : clm7Success), { maxResultChars: 12000 }, { includeStatus: true })
    assert.equal(conciseOnly.text, 'Job x: Finished\nNo output.', label)
  }
  // The silent-failure guard still reads the raw text, noise included.
  const rawDelta = ringDelta([{ channel: 'stderr', text: real51 }])
  assert.match(rawDelta, /Cannot create type/)
  // Normal-mode samples (empty stderr or only the command's own error) are
  // byte-for-byte unchanged.
  const normal = renderJobRead('en', 'x', read('', undefined, 'hello\n'), { maxResultChars: 12000 }, { includeStatus: true })
  assert.equal(normal.text, 'Job x: Finished\nhello\n')
  const ownErr = renderJobRead('en', 'x', read('Write-Error: nope\n', undefined, 'hello\n'), { maxResultChars: 12000 }, { includeStatus: true })
  assert.equal(ownErr.text, 'Job x: Finished\nhello\n[stderr]\nWrite-Error: nope\n')
  const normalTail = renderJobRead('en', 'x', read('', undefined, 'hello'), { maxResultChars: 12000 }, { includeStatus: true })
  assert.equal(normalTail.text, 'Job x: Finished\nhello')
  // Signature mismatch never filters (and therefore never deletes the command's
  // own stderr): a third CLM sentence, a position outside its statement range,
  // only one preamble record, or a preceding command error.
  assert.equal(filterHostPreamble(`${real51}Cannot create type. Only core types are supported in this language mode.\n`), null)
  assert.equal(filterHostPreamble(real51.replace('At line:1 char:70', 'At line:1 char:69')), null)
  assert.equal(filterHostPreamble(crlf(real51).replace('At line:1 char:70', 'At line:1 char:69')), null)
  assert.equal(filterHostPreamble(real51.replace('At line:1 char:1\n', 'At line:1 char:120\n')), null)
  assert.equal(filterHostPreamble(real51.slice(0, real51.indexOf('Cannot create type', 1))), null)
  const preceded = 'Command error first.\n' + real51
  const precededCrlf = 'Command error first.\r\n' + crlf(real51)
  assert.equal(filterHostPreamble(preceded), null)
  assert.equal(filterHostPreamble(precededCrlf), null)
  // Signature mismatch keeps the text unchanged end to end.
  const kept = renderJobRead('en', 'x', read(preceded), { maxResultChars: 12000 }, { includeStatus: true })
  assert.match(kept.text, /Command error first\.\nCannot create type\. Only core types are supported in this language mode\./)
  assert.match(kept.text, /Cannot invoke method/)
  // The zh note is the published line.
  assert.match(hostPreambleNoiseLine('zh'), /^\[stderr 开头的两条报错已略去：/)
  const zhNoisy = renderJobRead('zh', 'x', read(real51, { id: 'x', owner: 'a', status: 'failed', exitCode: 1, detail: 'exit code: 1' }), { maxResultChars: 12000 }, { includeStatus: true })
  assert.ok(zhNoisy.text.includes(hostPreambleNoiseLine('zh')))
  assert.ok(zhNoisy.text.includes('Cannot invoke method'))
  assert.equal(zhNoisy.text.includes('Cannot create type'), false)
})
