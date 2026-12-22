import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { hostTestFor } from './_host-gate.mjs'
const test = await hostTestFor('@deepseek-ai/dsh-llm')
const react = { createElement: (_, props, ...children) => children.flat(Infinity).filter(Boolean).join('\n'), useCallback: fn => fn, useSyncExternalStore: (_, read) => read() }
let view
const load = ({factory}) => { view = factory(id => id === 'react' ? react : {}) }
runInNewContext(readFileSync(new URL('../client.js',import.meta.url),'utf8').replace('return module.exports; } });','return (data, settings) => AsyncToolsMessageNodeView({ ...data, atsSettings: settings, t: key => DICTIONARIES.en[key] }); } });'), {window:{__ModuleLoader__:{load}}})
test('question notices render actual service facts without machine origins or job headings', async () => {
  const {AskNotices} = await import('../lib/ask-notices.js')
  const queue = []
  const agent = {status:'running',inject:m=>queue.push(m),steer:m=>queue.push(m),whenIdle:()=>new Promise(()=>{})}
  const notices = new AskNotices({readSnapshot:()=>({agentLang:'en'}),agentOf:()=>agent,now:()=>12000,emit(){}})
  const questions = new Map(['expired','skipped','answered'].map((state,i)=>[i,{id:`q${i}`,question:`item${i}`,context: i === 0 ? { header: 'CSV', detail: 'Encoding' } : {},state,selected:i===2?[1]:[],options:[{label:'A',description:'first'},{label:'A',description:'second'}]}]))
  const batch={agent,sessionId:'s',batchId:'b',questions,receivedAt:0}
  notices.initial(batch)
  notices.late(batch,{...questions.get(0),state:'answered',custom:'actual answer',multiSelect:false},{})
  const [initial,late]=queue.map(data=>view({node:{data},t:key=>key}))
  assert.match(initial,/second/)
  for (const body of [initial, late]) assert.match(body, /CSV\nitem0\nEncoding/)
  assert.doesNotMatch(initial, /waiting to be viewed/)
  notices.late(batch, {...questions.get(0), id:'q$&', state:'skipped'}, {})
  const literal = view({node:{data:queue.at(-1)}})
  assert.equal(literal.split('Skipped after time ran out · Question q$&').length, 2, literal)
  assert.doesNotMatch(initial+late,/job results|作业结果|"system":true/i)
  assert.equal(late.match(/Late answer · Question q0/g)?.length,1,late)
  assert.match(late,/actual answer/)
  assert.match(queue[0].content[0].text,/"system":true/)
})

function settingsStore(uiLang) {
  return { getSnapshot: () => ({ confirmed: true, settings: { uiLang } }), subscribe: () => () => {} }
}
function completion({ content, jobs = [], entries = [], noteEntries = [] }) {
  return { node: { data: {
    content: [{ type: 'text', text: content }],
    source: {
      kind: 'async-tools', plugin: 'async-tools', owner: 'async-tools', form: 'notice',
      messageType: 'job-result', jobs, jobIds: jobs.map(job => job.jobId), entries, noteEntries, text: content,
    },
  } } }
}
function textOf(tree) { return String(tree) }

test('completion cards redraw the status line in uiLang and delete the agentLang line before the rest of the body', async () => {
  const data = completion({
    content: '作业 abc：已完成\n第一行结果\n第二行结果',
    jobs: [{ jobId: 'abc', label: 'build', status: 'completed' }],
    entries: [{ jobId: 'abc', label: 'build', status: 'completed', statusLine: '作业 abc：已完成', text: '第一行结果\n第二行结果' }],
  })
  const body = textOf(view(data, settingsStore('en')))
  assert.match(body, /Job result: build/)
  assert.equal(body.match(/Job abc: Finished/g)?.length, 1)
  assert.match(body, /第一行结果\n第二行结果/)
  assert.doesNotMatch(body, /作业 abc：已完成/)
  const zh = textOf(view(data, settingsStore('zh')))
  assert.match(zh, /作业结果：build/)
  assert.equal(zh.match(/作业 abc：已结束/g)?.length, 1)
  assert.match(zh, /第一行结果\n第二行结果/)
})

test('completion cards remove note status lines and add one uiLang line per unique job, keeping entry indexes', async () => {
  const data = completion({
    content: '作业 abc：已完成\n正文\n作业 def：状态未知\n结尾',
    jobs: [{ jobId: 'abc', label: 'build', status: 'completed' }],
    entries: [{ jobId: 'abc', label: 'build', status: 'completed', statusLine: '作业 abc：已完成', text: '正文\n结尾' }],
    noteEntries: [{ jobId: 'def', label: 'later', status: 'unknown', statusLine: '作业 def：状态未知', text: '结尾' }],
  })
  const body = textOf(view(data, settingsStore('en')))
  assert.match(body, /Job result: build/)
  assert.match(body, /Job abc: Finished/)
  assert.match(body, /Job def: Status unknown/)
  assert.equal(body.match(/Job abc: Finished/g)?.length, 1)
  assert.equal(body.match(/Job def: Status unknown/g)?.length, 1)
  assert.match(body, /正文\n结尾/)
  assert.doesNotMatch(body, /作业 abc：已完成|作业 def：状态未知/)
})

test('old messages without statusLine keep their body unchanged and draw no uiLang job lines', async () => {
  const data = completion({ content: 'previous output\nsecond', jobs: [{ jobId: 'abc', label: 'build', status: 'completed' }] })
  const body = textOf(view(data, settingsStore('zh')))
  assert.match(body, /previous output\nsecond/)
  assert.doesNotMatch(body, /作业 abc：已完成/)
})

test('statusLine removal is exact by newline and never rewrites CRLF', async () => {
  const data = completion({
    content: '作业 abc：已完成\r\n正文',
    jobs: [{ jobId: 'abc', label: 'build', status: 'completed' }],
    entries: [{ jobId: 'abc', label: 'build', status: 'completed', statusLine: '作业 abc：已完成', text: '正文' }],
  })
  const body = textOf(view(data, settingsStore('en')))
  assert.match(body, /Job abc: Finished/)
  assert.match(body, /作业 abc：已完成\r\n正文/, 'the CRLF line did not equal the LF-free status line and is preserved')
})

