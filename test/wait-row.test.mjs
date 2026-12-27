import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { compileFunction } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { t } from '../lib/i18n.js'

// Run the plugin's actual registrations and JSX with inspectable host controls.
const { outputFiles } = buildSync({
  entryPoints: [fileURLToPath(new URL('../client/index.js', import.meta.url))],
  bundle: true, write: false, format: 'cjs', packages: 'external', jsx: 'automatic', loader: { '.css': 'empty' },
})
const jsx = (type, props) => ({ type, ...props })
const react = { jsx, jsxs: jsx, useRef: () => ({}), useSyncExternalStore: (_, read) => read() }
const controls = { DisclosureRow: 'DisclosureRow', InspectButton: 'InspectButton', IconClockOutlineRegular: 'Clock', Tag: 'Tag' }
const mod = {}
compileFunction(outputFiles[0].text, ['module', 'require'])(mod, name => name.startsWith('react') ? react : controls)

async function chat(value) {
  const slots = {}
  await mod.exports.apply({
    slots: { inject: (_, register) => register(), register: ({ name, key }, view) => { slots[name + '/' + key] = view } },
    locale: { getSnapshot: () => ({ active: 'zh' }), bind: () => t.bind(null, 'zh') },
    configForms: { get: () => ({ getSnapshot: () => ({ value }) }) },
    uiConversation: { events: { register() {} } }, effect() {}, remote: { $mount() {} }, inject() {},
  })
  return slots
}

function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join('')
  return typeof node === 'string' ? node : node?.children ? textOf(node.children) : ''
}

test('the Web wait row follows the UI locale and cap while retaining raw input, output and inspection', async () => {
  const settings = { uiLang: 'auto', agentLang: 'en', maxWaitSec: 5 }
  const row = (await chat(settings))['tool.call.toolview/async_wait']
  let ref = {}
  react.useRef = () => ref
  const inspect = mock.fn()
  const disclosure = { expanded: false, toggle() { disclosure.expanded = !disclosure.expanded } }
  const render = (phase, block) => row({ phase, block, useDisclosure: () => disclosure, inspect, t: key => key })
  const argsRaw = '{"wait_ms":60000,"targets":[{"id":"review","kind":"agent"}]}'
  const args = PartialArguments.fromText(argsRaw)
  assert.equal(render('preparing', { args: PartialArguments.EMPTY }).expandable, false)
  const start = render('start', { args, argsRaw })
  assert.equal(start.title, '等待任务 · review · 5s')
  assert.equal(start.running, true)
  assert.equal(start.open, false)
  start.onToggle()
  assert.ok(textOf(render('start', { args, argsRaw })).includes(argsRaw))
  settings.uiLang = 'en'
  settings.maxWaitSec = 10
  assert.equal(render('start', { args, argsRaw }).title, 'Wait for work · review · 5s')
  ref = {} // Reopen the completed call from history without the original component.
  const result = render('result', { args, call: { argsRaw }, meta: { maxWaitSec: 5 },
    content: [{ type: 'text', text: 'review [idle]' }] })
  assert.equal(result.title, 'Wait for work · review · 5s')
  assert.equal(render('start', { args, argsRaw }).title, 'Wait for work · review · 10s')
  assert.equal(result.running, false)
  assert.ok(textOf(result).includes(argsRaw))
  assert.ok(textOf(result).includes('review [idle]'))
  const button = result.children.children.find(child => child.type === 'InspectButton')
  button.onClick()
  assert.equal(inspect.mock.callCount(), 1)
  settings.uiLang = 'zh'
  assert.equal(render('start', { args: PartialArguments.fromObject({ wait_ms: 0 }) }).title, '等待任务 · 立即检查')
  const failed = { args, call: null, isError: true, content: [{ type: 'text', text: 'invalid' }] }
  assert.equal(textOf(render('result', failed).collapsedContent), 'row.failed')
  const cancelled = render('result', { ...failed, error: { code: 'ABORTED' } })
  assert.equal(textOf(cancelled.collapsedContent), '已结束等待')
})

test('late answer and skip bubbles retain the question header', async () => {
  const card = (await chat({ uiLang: 'en' }))['conversation.chat.node/async-tools-result']
  const bubble = reply => textOf(card({ node: { data: { reply } } }))
  const question = { header: 'Scope', question: 'Where?' }
  assert.equal(bubble(question), 'Skipped · Scope · Where?')
  assert.equal(bubble({ ...question, answer: 'Here' }), 'Late answer · Scope · Where?Here')
  assert.equal(bubble({ question: 'Where?' }), 'Skipped · Where?')
})
