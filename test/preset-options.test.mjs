import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import { buildSync } from 'esbuild'
import { t } from '../lib/i18n.js'
import { guidanceItems } from '../lib/options.js'

// Run the JSX and its handlers, leaving the host controls as inspectable elements.
const { outputFiles } = buildSync({
  stdin: {
    contents: "export * from './PresetOptions.jsx'; export * from './SettingsPage.jsx'",
    resolveDir: fileURLToPath(new URL('../client/settings/', import.meta.url)),
  },
  loader: { '.css': 'empty' },
  bundle: true, write: false, format: 'cjs', packages: 'external',
})
const controls = { Button: 'Button', Checkbox: 'Checkbox', SegmentedControl: 'SegmentedControl' }
const react = {
  Fragment: 'fragment',
  useEffect() {},
  useState: initial => [initial, () => {}],
  useSyncExternalStore: (_, snapshot) => snapshot(),
  createElement(type, props, ...children) {
    if (typeof type === 'function') return type({ ...props, children: children.length === 1 ? children[0] : children })
    return { type, ...props, children: children.flat(Infinity) }
  },
}
const mod = {}
compileFunction(outputFiles[0].text, ['module', 'require'])(mod, name => name === 'react' ? react : controls)

function find(node, type) {
  if (!node?.children) return []
  return [...(node.type === type ? [node] : []), ...node.children.flatMap(child => find(child, type))]
}

test('settings link to the full presets and preview each instruction in the Agent language', () => {
  let render, value
  mod.exports.installSettings({
    configForms: { get: () => ({ getSnapshot: () => ({ status: 'ready', writable: true, value }) }) },
    locale: { getSnapshot: () => ({ active: 'en' }) },
    slots: { inject: (_, install) => install(), register: (_, component) => { render = component } },
  })
  const tokenOptimization = { mode: 'perPreset', presets: { lab: { mode: 'custom', items: [] } } }
  for (const [uiLang, agentLang] of [['zh', 'en'], ['en', 'zh'], ['zh', 'zh']]) {
    value = { uiLang, agentLang, tokenOptimization }
    const page = render()
    const [link] = find(page, 'a')
    assert.equal(link.href, 'https://github.com/LarryE135/dsh-flash-presets')
    const note = find(page, 'p').find(node => find(node, 'a').includes(link))
    const text = node => typeof node === 'string' ? node : node.children.map(text).join('')
    assert.match(text(note), uiLang === 'zh' ? /参考了 dsh-flash-presets。.*提前压缩上下文/ : / dsh-flash-presets\..*context/i)
    const boxes = find(page, 'Checkbox')
    assert.equal(boxes.length, guidanceItems.length)
    guidanceItems.forEach((id, i) => {
      const label = t(uiLang, 'guide.' + id)
      const original = t(agentLang, 'guide.' + id)
      assert.equal(boxes[i].label, label)
      assert.equal(boxes[i].title, uiLang === agentLang ? label : label + '\n' + original)
    })
  }
})

function editor(ids, presets) {
  const roster = { rows: ids.map(id => ({ id })), status: ids.length ? null : 'empty', refresh: mock.fn() }
  let policy = { mode: 'perPreset', presets }
  const all = type => find(mod.exports.PresetOptions({
    ask: Array.isArray(presets), roster, policy, t: key => key, onChange: next => { policy = next },
  }), type)
  const action = key => all('Button').find(button => button.children.includes('settings.' + key))
  function click(key) {
    const button = action(key)
    assert.ok(button && !button.disabled, key)
    button.onClick()
  }
  return { all, action, click, roster, get presets() { return policy.presets } }
}

test('ask pills toggle independently and keep removed presets accessible until deselected', () => {
  const ui = editor(['lab', 'build', 'review'], ['old'])
  const pill = id => ui.all('button').find(button => button.title === id)
  assert.equal(pill('old')['aria-pressed'], true)
  pill('lab').onClick()
  pill('review').onClick()
  assert.deepEqual(ui.presets, ['old', 'lab', 'review'])
  pill('lab').onClick()
  assert.equal(pill('lab')['aria-pressed'], false)
  assert.equal(pill('review')['aria-pressed'], true)
  ui.click('selectAll')
  assert.deepEqual([...ui.presets].sort(), ['build', 'lab', 'old', 'review'])
  pill('old').onClick()
  assert.equal(pill('old'), undefined)
  ui.click('clear')
  assert.deepEqual(ui.presets, [])
})

test('an empty roster still allows refresh and removal of a saved preset', () => {
  const ui = editor([], ['retired'])
  ui.click('refresh')
  assert.equal(ui.roster.refresh.mock.callCount(), 1)
  ui.all('button')[0].onClick()
  assert.deepEqual(ui.presets, [])
  const rules = editor([], { retired: { mode: 'all', items: [] } })
  assert.equal(rules.action('addPreset').disabled, true)
  assert.equal(rules.all('option')[0].value, 'retired')
  rules.click('removePreset')
  assert.deepEqual(rules.presets, {})
})

test('only added rules appear, with an empty custom selection and no duplicate targets', () => {
  const ui = editor(['lab', 'build', 'review'], { lab: { mode: 'off', items: [] } })
  assert.equal(ui.all('select').length, 0)
  ui.click('addPreset')
  const [mode] = ui.all('SegmentedControl')
  assert.equal(mode.value, 'all')
  assert.deepEqual(mode.options.map(o => o.value), ['all', 'custom'])
  mode.onChange('custom')
  const boxes = ui.all('Checkbox')
  assert.equal(boxes.length, guidanceItems.length)
  assert.ok(boxes.every(box => !box.checked))
  ui.click('selectAll')
  assert.deepEqual(ui.presets.lab.items, guidanceItems)
  ui.click('clear')
  ui.all('Checkbox')[1].onChange(true)
  ui.click('addPreset')
  const [first, second] = ui.all('select')
  assert.equal(find(first, 'option').find(o => o.value === second.value).disabled, true)
  first.onChange({ target: { value: second.value } })
  assert.deepEqual(Object.keys(ui.presets), ['lab', 'build'])
  first.onChange({ target: { value: 'review' } })
  assert.deepEqual(ui.presets.review, { mode: 'custom', items: [guidanceItems[1]] })
  assert.equal(ui.presets.lab, undefined)
  ui.click('addPreset')
  assert.equal(ui.action('addPreset').disabled, true)
  ui.click('removePreset')
  assert.equal(ui.presets.review, undefined)
  assert.equal(ui.action('addPreset').disabled, false)
})
