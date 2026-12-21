import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { hostTestFor } from './_host-gate.mjs'
const test = await hostTestFor('@deepseek-ai/dsh-llm')
const react = { createElement: (_, props, ...children) => children.flat(Infinity).filter(Boolean).join('\n'), useCallback: fn => fn, useSyncExternalStore: (_, read) => read() }
let view
const load = ({factory}) => { view = factory(id => id === 'react' ? react : {}) }
runInNewContext(readFileSync(new URL('../client.js',import.meta.url),'utf8').replace('return module.exports; } });','return data => AsyncToolsMessageNodeView({ ...data, t: key => DICTIONARIES.en[key] }); } });'), {window:{__ModuleLoader__:{load}}})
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
