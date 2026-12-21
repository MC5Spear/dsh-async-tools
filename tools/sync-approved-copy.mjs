import {readFileSync, writeFileSync} from 'node:fs'
import {COPY} from '../lib/copy-tables.js'
const source = readFileSync(new URL('../docs/requirements.md', import.meta.url), 'utf8')
const rows = line => line.slice(1,-1).split(/(?<!\\)\|/).map(v => v.trim())
for (const [,id,title,section] of source.matchAll(/^#### (5\.[78]\.\d+) ([^\n]+)\n([\s\S]*?)(?=^###|$(?![\s\S]))/gm)) {
  if (!COPY[id]) continue
  const tables=[]
  for (const [block] of section.matchAll(/(?:^\|[^\n]+\|[ \t]*(?:\r?\n|$))+/gm)) {
    const [head,rule,...body]=block.trim().split(/\r?\n/).map(s=>s.trim())
    if (!rule?.includes('---')) continue
    const columns=rows(head)
    const data=body.map(rows)
    if (data.some(row=>row.length!==columns.length)) throw Error(id)
    tables.push({columns,rows:data})
  }
  const expected = id === '5.7.4' ? 3 : COPY[id].tables.length
  if (tables.length !== expected) throw Error(`table count ${id}: expected ${expected}, got ${tables.length}`)
  COPY[id]={title:title.trim(),tables}
}
const file = new URL('../lib/copy-tables.js',import.meta.url)
const content=readFileSync(file,'utf8')
const next=content.slice(0,content.indexOf('export const COPY'))+'export const COPY = '+JSON.stringify(COPY,null,2)+'\n'
if (process.argv.includes('--check')) { if (content!==next) throw Error('Approved copy is out of date') }
else writeFileSync(file,next)
