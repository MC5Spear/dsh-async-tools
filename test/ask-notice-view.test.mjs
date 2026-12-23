import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { hostTestFor } from './_host-gate.mjs'
const test = await hostTestFor('@deepseek-ai/dsh-llm')
const react = { createElement: (_, props, ...children) => children.flat(Infinity).filter(Boolean).join('\n'), useCallback: fn => fn, useSyncExternalStore: (_, read) => read() }
let view
const load = ({factory}) => { view = factory(id => id === 'react' ? react : {}) }
runInNewContext(readFileSync(new URL('../client.js',import.meta.url),'utf8').replace('return module.exports; } });','return (data, settings) => AsyncToolsMessageNodeView({ ...data, atsSettings: settings, t: key => DICTIONARIES.en[key] }); } });'), {window:{__ModuleLoader__:{load}}})
test('question notices render structured uiLang status cards while late notices keep their body facts', async () => {
  const {AskNotices} = await import('../lib/ask-notices.js')
  const queue = []
  const agent = {status:'running',inject:m=>queue.push(m),steer:m=>queue.push(m),whenIdle:()=>new Promise(()=>{})}
  const notices = new AskNotices({readSnapshot:()=>({agentLang:'en'}),agentOf:()=>agent,now:()=>12000,emit(){}})
  const questions = new Map(['expired','skipped','answered'].map((state,i)=>[i,{id:`q${i}`,question:`item${i}`,context: i === 0 ? { header: 'CSV', detail: 'Encoding' } : {},state,selected:i===2?[1]:[],options:[{label:'A',description:'first'},{label:'A',description:'second'}]}]))
  const batch={agent,sessionId:'s',batchId:'b',questions,receivedAt:0}
  notices.initial(batch)
  notices.late(batch,{...questions.get(0),state:'answered',custom:'actual answer',multiSelect:false},{})
  const [initial,late]=queue.map(data=>view({node:{data},t:key=>key}))
  assert.match(initial, /Question results: 1 of 3 answered/)
  assert.match(initial, /Here is the outcome for each question \(answered, skipped, or timed out\)\./)
  assert.match(initial, /CSV · Question: item0[\s\S]*Encoding[\s\S]*Timed out \(no answer\)/)
  assert.match(initial, /Question: item1[\s\S]*Skipped/)
  assert.match(initial, /Question: item2[\s\S]*Answered[\s\S]*2\. A — second/)
  assert.match(initial, /same label/)
  assert.doesNotMatch(initial, /Skipped by the user|DSH summary|"system":true/)
  assert.match(late, /Late answer · Question 1/)
  assert.match(late, /Question: item0/)
  assert.match(late, /Options: A: first, A: second/)
  assert.match(late, /Custom answer: actual answer/)
  assert.match(late, /12 s after the question was asked/)
  assert.doesNotMatch(initial+late, /job results|作业结果|"system":true|\{"number"/i)
  assert.equal(late.match(/Late answer · Question 1/g)?.length, 1, late)
  assert.match(late,/actual answer/)
  assert.equal(queue.at(-1).source.questionNumber, 1, 'the card gets a display question number')
  notices.late(batch, {...questions.get(0), id:'q$&', state:'skipped', context:{header:'q$&'}}, {})
  const literal = view({node:{data:queue.at(-1)}})
  assert.equal(literal.split('Skipped after time ran out · Question q$&').length, 2, literal)
  assert.match(queue[0].content[0].text,/"system":true/)
  assert.match(queue.at(-1).content[0].text, /q\$&/, 'the model-facing body keeps its original question identity')
  const multiData = { content: [{ type: 'text', text: '模型正文保持原样' }], source: {
    kind: 'async-tools', messageType: 'ask-status', text: 'raw',
    records: [{ question: '多选颜色', state: 'answered', multiSelect: true, options: [
      { label: '红色', description: '醒目。' }, { label: '绿色', description: '自然。' }],
      selectedOptions: [
        { number: 1, label: '红色', description: '醒目。' },
        { number: 2, label: '绿色', description: '自然。' }] }] } }
  const multi = view({node:{data:multiData}})
  assert.match(multi, /1\. 红色 — 醒目。2\. 绿色 — 自然。/)
  assert.doesNotMatch(multi, /。、/)
  assert.doesNotMatch(multi, /模型正文保持原样/, 'question cards render structured records, not model text')
})

test('late cards keep $$ and $& literal and show each header/detail without changing model content', async () => {
  const {AskNotices} = await import('../lib/ask-notices.js')
  const queue = []
  const agent = {status:'running',inject:m=>queue.push(m),steer:m=>queue.push(m),whenIdle:()=>new Promise(()=>{})}
  const notices = new AskNotices({readSnapshot:()=>({agentLang:'en'}),agentOf:()=>agent,now:()=>12000,emit(){}})
  const q1 = {id:'q1',question:'价格 $$ 与 $& 题目',context:{header:'Header A',detail:'Detail A'},state:'expired',selected:[],options:[]}
  const q2 = {id:'q2',question:'价格 $$ 与 $& 题目',context:{header:'Header B',detail:'Detail B'},state:'expired',selected:[],options:[]}
  const batch = {agent,sessionId:'s',batchId:'b',questions:new Map([['q1',q1],['q2',q2]]),receivedAt:0}
  notices.initial(batch)
  const initial = view({node:{data:queue[0]}})
  assert.ok(initial.includes('Header A · Question: 价格 $$ 与 $& 题目'))
  assert.ok(initial.includes('Detail A'))
  assert.ok(initial.includes('Header B · Question: 价格 $$ 与 $& 题目'))
  assert.ok(initial.includes('Detail B'))
  assert.equal(initial.match(/Header A/g)?.length, 1, initial)
  assert.equal(initial.match(/Header B/g)?.length, 1, initial)
  notices.late(batch, {...q1,state:'answered',custom:'回答 $$ 和 $&'}, {})
  notices.late(batch, {...q2,state:'answered',custom:'另一个 $&'}, {})
  const [late1, late2] = [queue[1], queue[2]]
  const raw1 = late1.content[0].text, raw2 = late2.content[0].text
  const card1 = view({node:{data:late1}})
  const card2 = view({node:{data:late2}})
  assert.ok(card1.includes('Header A · Question: 价格 $$ 与 $& 题目'))
  assert.ok(card1.includes('Detail A'))
  assert.ok(card1.includes('Custom answer: 回答 $$ 和 $&'))
  assert.ok(card2.includes('Header B · Question: 价格 $$ 与 $& 题目'))
  assert.ok(card2.includes('Detail B'))
  assert.ok(card2.includes('Custom answer: 另一个 $&'))
  assert.ok(!card1.includes('Header B') && !card1.includes('Detail B'))
  assert.ok(!card2.includes('Header A') && !card2.includes('Detail A'))
  for (const card of [card1, card2]) {
    assert.ok(!card.includes('{题目}') && !card.includes('{回答}'))
    assert.ok(!card.includes('"system":true'))
  }
  assert.equal(late1.content[0].text, raw1, 'rendering the card does not mutate model-facing content')
  assert.equal(late2.content[0].text, raw2, 'rendering the card does not mutate model-facing content')
  assert.ok(raw1.includes('价格 $$ 与 $& 题目') && raw1.includes('回答 $$ 和 $&'))
  assert.ok(raw2.includes('价格 $$ 与 $& 题目') && raw2.includes('另一个 $&'))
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
    entries: [{ jobId: 'abc', label: 'build', status: 'completed', statusLine: '作业 abc：已完成', text: '作业 abc：已完成\n第一行结果\n第二行结果' }],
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

test('completion cards remove note status lines and add one uiLang line per unique job', async () => {
  const data = completion({
    content: '作业 abc：已完成\n正文\n作业 def：状态未知\n结尾',
    jobs: [{ jobId: 'abc', label: 'build', status: 'completed' }],
    entries: [{ jobId: 'abc', label: 'build', status: 'completed', statusLine: '作业 abc：已完成', text: '作业 abc：已完成\n正文' }],
    noteEntries: [{ jobId: 'def', label: 'sync', status: 'unknown', statusLine: '作业 def：状态未知', text: '作业 def：状态未知\n结尾' }],
  })
  const body = textOf(view(data, settingsStore('en')))
  assert.match(body, /Job result: build/)
  assert.match(body, /Job abc: Finished/)
  assert.match(body, /sync\nJob def: Status unknown[\s\S]*结尾/)
  assert.equal(body.match(/Job abc: Finished/g)?.length, 1)
  assert.equal(body.match(/Job def: Status unknown/g)?.length, 1)
  assert.match(body, /正文/)
  assert.match(body, /结尾/)
  assert.doesNotMatch(body, /作业 abc：已完成|作业 def：状态未知/)
})

test('completion groups pair each job name, id and status directly above its own body', async () => {
  const entries = [
    { jobId: 'a', label: 'build', status: 'completed', statusLine: 'Job a: Finished', text: 'Job a: Finished\nfirst part' },
    { jobId: 'a', label: 'build', status: 'completed', text: 'second part' },
    { jobId: 'b', label: '', status: 'failed', statusLine: 'Job b: Failed', text: 'Job b: Failed\nerror output' },
  ]
  const noteEntries = [{ jobId: 'c', label: 'nightly', status: 'unknown', statusLine: 'Job c: Status unknown', text: 'Job c: Status unknown\nlater body' }]
  const notes = ['Job c: Status unknown\nlater body', '2 job results can be read later']
  const content = entries.map(e => e.text).join('\n') + '\n' + notes.join('\n')
  const data = completion({
    content,
    jobs: [{ jobId: 'a', label: 'build', status: 'completed' }, { jobId: 'b', label: 'b', status: 'failed' }],
    entries,
    noteEntries,
  })
  const body = textOf(view(data, settingsStore('zh')))
  assert.equal(body.match(/作业 a：已结束/g)?.length, 1)
  assert.match(body, /build[\s\S]*作业 a：已结束[\s\S]*first part[\s\S]*second part/)
  assert.equal(body.match(/作业 b：/g)?.length, 1, 'a missing label uses the job id once')
  assert.match(body, /error output/)
  assert.match(body, /nightly[\s\S]*作业 c：状态未确认[\s\S]*later body/)
  assert.equal(body.match(/作业 c：状态未确认/g)?.length, 1, 'a named deferred note keeps one status line')
  assert.equal(body.match(/Job c: Status unknown/g), null)
  assert.ok(body.indexOf('later body') < body.indexOf('2 job results can be read later'), 'extra notes follow every job group')
  assert.doesNotMatch(body, /Job a: Finished\nfirst part\nJob b|second part\nJob b/)
  assert.ok(body.indexOf('first part') < body.indexOf('second part'))
  assert.ok(body.indexOf('error output') < body.indexOf('later body'))
})

test('deferred completion cards fall back to the job id for missing or empty labels and keep bodies paired', async () => {
  const content = 'Job d: Status unknown\nfallback body\nJob e: Finished\ne body'
  const data = completion({
    content,
    noteEntries: [
      { jobId: 'd', label: '', status: 'unknown', statusLine: 'Job d: Status unknown', text: 'Job d: Status unknown\nfallback body' },
      { jobId: 'e', label: '  named  ', status: 'completed', statusLine: 'Job e: Finished', text: 'Job e: Finished\ne body' },
    ],
  })
  const body = textOf(view(data, settingsStore('en')))
  assert.match(body, /Job d: Status unknown\nfallback body/)
  assert.match(body, /  named  \nJob e: Finished\ne body/)
  assert.equal(body.match(/Job d: Status unknown/g)?.length, 1)
  assert.equal(body.match(/undefined/g), null)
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
    entries: [{ jobId: 'abc', label: 'build', status: 'completed', statusLine: '作业 abc：已完成', text: '作业 abc：已完成\r\n正文' }],
  })
  const body = textOf(view(data, settingsStore('en')))
  assert.match(body, /Job abc: Finished/)
  assert.match(body, /作业 abc：已完成\r\n正文/, 'the CRLF line did not equal the LF-free status line and is preserved')
})
