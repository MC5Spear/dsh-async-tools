import assert from 'node:assert/strict'
import test from 'node:test'
import { completion } from '../client/chat/completion.js'
import { commandView } from '../client/chat/terminal.js'
import { t } from '../lib/i18n.js'

const source = {
  kind: 'dsh-async-tools', messageType: 'job-result', label: 'Build assets',
  jobId: 'async-command-870163', status: 'completed', durationMs: 5210,
}
const event = {
  type: 'user/message', surfaceOp: 'append', seq: 44,
  data: {
    id: 'msg-1', source,
    content: [{ type: 'text', text: 'Build assets (async-command-870163)\ncompiled\nexit 0' }],
  },
}

test('only plugin results and replies replace host notifications', () => {
  assert.deepEqual(completion.match(event), { id: 'msg-1', role: 'start', exclusive: true })
  for (const other of [{ kind: 'user' }, { kind: 'tool-jobs' }, { ...source, messageType: 'answer' }]) {
    assert.equal(completion.match({ ...event, data: { ...event.data, source: other } }), null)
  }
  assert.equal(completion.match({ ...event, surfaceOp: 'replace' }), null)
  assert.equal(completion.match({ type: 'assistant/message' }), null)
})

test('late replies and skips show the question without hiding it behind a generic trigger', () => {
  for (const reply of [{ question: 'Color?', answer: 'Red' }, { question: 'Size?' }]) {
    const source = { kind: 'dsh-async-tools', messageType: reply.answer ? 'ask-late' : 'ask-skipped', reply }
    const data = { ...event.data, source }
    const input = { ...event, data }
    assert.equal(completion.match(input).exclusive, true)
    assert.deepEqual(completion.start(null, { event: input }), { seq: event.seq, reply })
    assert.equal(completion.match({ ...input, data: { ...data, source: { ...source, kind: 'user' } } }), null)
  }
})

test('the card keeps output and position without repeating the job name or ID', () => {
  const state = completion.start(null, { event })
  const location = { kind: 'turn', turn: { turn: 4 } }
  const node = completion.buildViewNode({ key: 'result:1', id: 'msg-1', state, start: { location } })
  assert.equal(node.anchorSeq, 44)
  assert.equal(node.location, location)
  assert.deepEqual(node.data, {
    seq: 44, label: 'Build assets', status: 'completed', durationMs: 5210, output: 'compiled\nexit 0',
  })
  assert.equal(completion.buildViewNode({}), null)
})

test('nonzero exit codes mark unsuccessful commands, preserving explicit stops', () => {
  for (const [status, expected] of [['completed', 'failed'], ['killed', 'killed']]) {
    const data = { ...event.data, source: { ...source, status, exitCode: 1 } }
    const state = completion.start(null, { event: { ...event, data } })
    assert.equal(state.status, expected)
    assert.equal(state.exitCode, 1)
  }
})

test('async_run keeps an expandable command through streaming, launch and settlement', () => {
  const args = { text: key => ({ description: 'Build assets', command: 'npm run build' })[key] }
  for (const phase of ['preparing', 'start']) {
    const view = commandView(phase, { args })
    assert.equal(view.card.running, true)
    assert.equal(view.description, 'Build assets')
  }
  const content = [{ type: 'text', text: 'warning\n[exit code: 2]' }]
  const result = commandView('result', { args, content, meta: { status: 'completed' } })
  assert.equal(result.card.exitCode, 2)
  assert.equal(result.card.output, 'warning')
  assert.equal(result.card.command, 'npm run build')
  const detached = commandView('result', { args, content, meta: { status: 'running' } })
  assert.equal(detached.badge, 'background')
  assert.equal(detached.card.background, true)
  assert.equal(detached.card.exitCode, undefined)
  const error = commandView('result', { args, content, isError: true })
  assert.equal(error.badge, 'failed')
  assert.equal(error.card.output, content[0].text)
})

test('async_run shows a background handoff when DSH replaces the result with ABORTED', () => {
  const args = { text: key => key === 'command' ? 'npm run build' : undefined }
  const abort = { type: 'text', text: 'Error: tool call aborted' }
  const result = { args, isError: true, error: { name: 'AbortError', code: 'ABORTED' }, content: [abort] }
  for (const lang of ['zh', 'en']) {
    const handoff = { type: 'text', text: t(lang, 'run.detached', { id: source.jobId }) }
    const view = commandView('result', { ...result, content: [abort, handoff] })
    assert.equal(view.badge, 'background')
    assert.equal(view.card.background, true)
    assert.equal(view.card.exitCode, undefined)
  }
  for (const code of ['ABORTED', 'interrupted']) {
    const view = commandView('result', { ...result, error: { code } })
    assert.equal(view.badge, 'waitEnded')
    assert.equal(view.card.command, 'npm run build')
    assert.equal(view.card.exitCode, undefined)
    assert.equal(view.card.background, undefined)
  }
})

test('async_run keeps process failures and explicit kills distinct from cancelling a wait', () => {
  const args = { text: () => 'build' }
  const content = [{ type: 'text', text: 'invalid job_id: example' }]
  for (const status of ['failed', 'killed']) {
    const view = commandView('result', { args, content, isError: true, meta: { status } })
    assert.equal(view.badge, status)
    assert.equal(view.card.exitCode, null)
    assert.equal(view.card.output, content[0].text)
  }
  assert.equal(commandView('result', { args, content, isError: true }).badge, 'failed')
})
