// Regenerate lib/copy-tables.js from the approved copy tables in docs/requirements.md.
// Stable semantic keys in tools/copy-keys.mjs are resolved by unique anchors;
// a missing or ambiguous anchor fails loudly instead of shifting row indices.
import { readFileSync, writeFileSync } from 'node:fs'
import { COPY_KEYS, SECTION_IDS } from './copy-keys.mjs'

const source = readFileSync(new URL('../docs/requirements.md', import.meta.url), 'utf8')
const cells = line => line.slice(1, -1).split(/(?<!\\)\|/).map(value => value.trim())
const sections = new Map()
const tablesOf = new Map()

for (const match of source.matchAll(/^#### (5\.[78]\.\d+) ([^\n]+)\n([\s\S]*?)(?=^###|$(?![\s\S]))/gm)) {
  const [, id, title, body] = match
  const tables = []
  for (const [block] of body.matchAll(/(?:^\|[^\n]+\|[ \t]*(?:\r?\n|$))+/gm)) {
    const [head, rule, ...rows] = block.trim().split(/\r?\n/).map(line => line.trim())
    if (!rule?.includes('---')) continue
    const columns = cells(head)
    const data = rows.map(cells)
    if (data.some(row => row.length !== columns.length)) throw new Error(`row width mismatch in ${id}`)
    tables.push({ columns, rows: data })
  }
  sections.set(id, { title: title.trim(), tables })
  tablesOf.set(id, tables)
}

const resolved = new Map()
for (const key of Object.keys(COPY_KEYS).sort()) {
  const { section, anchor } = COPY_KEYS[key]
  const tables = tablesOf.get(section)
  if (!tables) throw new Error(`copy key ${key}: unknown section ${section}`)
  const anchors = Array.isArray(anchor) ? anchor : [anchor]
  const matches = []
  for (const table of tables) {
    for (const row of table.rows) {
      const joined = row.join('\n')
      if (anchors.every(fragment => joined.includes(fragment))) matches.push(row)
    }
  }
  if (matches.length !== 1) {
    throw new Error(`copy key ${key} in section ${section}: anchor matched ${matches.length} rows`)
  }
  const [row] = matches
  resolved.set(key, { section, row })
}

const next = {}
for (const id of SECTION_IDS) {
  const section = sections.get(id)
  if (!section) continue
  if (section.tables.length === 0) continue
  const named = {}
  for (const [key, item] of [...resolved.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (item.section !== id) continue
    named[key] = { zh: item.row[1], en: item.row[2], row: item.row }
  }
  next[id] = { ...section, ...(Object.keys(named).length ? { named } : {}) }
}

const file = new URL('../lib/copy-tables.js', import.meta.url)
const content = readFileSync(file, 'utf8')
const header = content.slice(0, content.indexOf('export const COPY'))
const generated = header + 'export const COPY = ' + JSON.stringify(next, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (content !== generated) throw new Error('Approved copy is out of date')
} else {
  writeFileSync(file, generated)
}
