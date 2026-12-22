import assert from 'node:assert/strict'
import { hostTestFor } from './_host-gate.mjs'

const test = await hostTestFor('@deepseek-ai/dsh-llm')

test('completionMessage normalizes entry and note labels without trimming and fills note text from notes', async () => {
  const { completionMessage } = await import('../lib/delivery-notice.js')
  const deliveries = [
    { job_id: 'job-a', label: '  build  ', status: 'completed', statusLine: 'Job job-a: Finished', text: 'Job job-a: Finished\nfirst' },
    { job_id: 'job-b', label: '', status: 'failed', text: 'FAIL' },
  ]
  const notes = ['Job job-c: Finished\nkept body', 'extra note']
  const noteEntries = [
    { jobId: 'job-c', label: '  nightly  ', status: 'completed', statusLine: 'Job job-c: Finished' },
    { jobId: 'job-d', label: '', status: 'unknown', statusLine: 'Job job-d: Status unknown', text: 'Job job-d: Status unknown\nd body' },
    { jobId: 'job-e', status: 'failed', statusLine: 'Job job-e: Failed' },
  ]
  const message = completionMessage('en', deliveries, notes, true, noteEntries)
  const body = 'Job job-a: Finished\nfirst\nFAIL\nJob job-c: Finished\nkept body\nextra note'
  assert.equal(message.content[0].text, body)
  assert.equal(message.source.text, body)
  assert.deepEqual(message.source.jobs.map(job => [job.jobId, job.label]), [
    ['job-a', '  build  '],
    ['job-b', 'job-b'],
  ])
  assert.deepEqual(message.source.entries.map(entry => [entry.jobId, entry.label]), [
    ['job-a', '  build  '],
    ['job-b', 'job-b'],
  ])
  assert.deepEqual(message.source.noteEntries, [
    { jobId: 'job-c', label: '  nightly  ', status: 'completed', statusLine: 'Job job-c: Finished', text: 'Job job-c: Finished\nkept body' },
    { jobId: 'job-d', label: 'job-d', status: 'unknown', statusLine: 'Job job-d: Status unknown', text: 'Job job-d: Status unknown\nd body' },
    { jobId: 'job-e', label: 'job-e', status: 'failed', statusLine: 'Job job-e: Failed' },
  ])
})
