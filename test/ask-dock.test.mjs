import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import { buildSync } from 'esbuild'
import { createAskStore } from '../client/ask/askStore.js'

const { outputFiles } = buildSync({
  entryPoints: [fileURLToPath(new URL('../client/ask/AskDock.jsx', import.meta.url))],
  bundle: true, write: false, format: 'cjs', packages: 'external',
})
const load = compileFunction(outputFiles[0].text, ['module', 'require'])

// Render a single paused or expired batch. Each mount owns fresh hook state.
function mount(store, batch) {
  const hooks = [], nodes = [], mod = {}
  let cursor
  const react = {
    useState(initial) {
      const i = cursor++
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next }]
    },
    useRef: value => react.useState({ current: value })[0],
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props)
      nodes.push({ type, ...props, children })
    },
  }
  load(mod, () => react)
  function all(type) {
    cursor = nodes.length = 0
    mod.exports.AskDock({ store, state: { batches: [batch] }, t: key => key })
    return nodes.filter(node => node.type === type)
  }
  const button = (name, index = 0) => all('button')
    .filter(node => node.children.includes('ask.' + name) || node['aria-label'] === 'ask.' + name)[index]
  return {
    all, button,
    click(name, index) {
      const node = button(name, index)
      assert.ok(node && !node.disabled, name)
      node.onClick()
      return setImmediate()
    },
    input: (value, index = 0) => all('textarea')[index].onChange({ target: { value } }),
    options: () => all('button').filter(node => 'aria-pressed' in node),
    prompt: () => all('div').find(node => node.className === 'dsat-ask-prompt').children[0],
  }
}

const questions = ['A', 'B', 'C'].map(id => ({ id, question: id }))
function fixture(id, overrides, respond = () => ({ ok: true })) {
  const calls = []
  const remote = {
    async operate(_, op) {
      calls.push(op)
      return respond(op)
    },
  }
  const batch = { id: 'batch', questions, answers: [], paused: true, ...overrides }
  const open = (name = id) => mount(createAskStore(remote, () => {})(name), batch)
  return { ...open(), calls, open }
}

test('paging leaves gaps, both final actions revisit the first gap and preserve the last draft', async () => {
  const ui = fixture('gaps')
  for (const name of ['previousPage', 'nextPage']) assert.equal(ui.button(name).title, 'ask.' + name)
  await ui.click('nextPage')
  ui.input('second')
  await ui.click('nextPage')
  ui.input('last')
  for (const action of ['submit', 'skipSubmit']) {
    await ui.click(action)
    assert.equal(ui.prompt(), 'A')
    assert.ok(ui.all('div').some(node => node.role === 'alert' && node.children.includes('ask.missing')))
    assert.deepEqual(ui.calls, [])
    await ui.click('nextPage')
    await ui.click('nextPage')
    assert.equal(ui.all('textarea')[0].value, 'last')
  }
  await ui.click('previousPage')
  await ui.click('previousPage')
  await ui.click('skip')
  await ui.click('nextPage')
  await ui.click('submit')
  assert.deepEqual(ui.calls, [
    { batchId: 'batch', type: 'skip', questionId: 'A' },
    { batchId: 'batch', type: 'submit', answers: [
      { id: 'A', selected: [] }, { id: 'B', selected: [], custom: 'second' },
      { id: 'C', selected: [], custom: 'last' },
    ] },
  ])
})

test('the only question always labels a skip that submits, even after typing', async () => {
  const ui = fixture('single', { questions: [questions[0]] })
  assert.ok(ui.button('skipSubmit'))
  ui.input('unsent')
  assert.equal(ui.button('skip'), undefined)
  await ui.click('skipSubmit')
  assert.deepEqual(ui.calls, [{ batchId: 'batch', type: 'submit', answers: [{ id: 'A', selected: [] }] }])
})

test('keyboard activation selects one duplicate label for review, a pointer confirms and advances', async () => {
  const options = [{ label: 'Default', description: 'Local', recommended: true },
    { label: 'Default', description: 'Remote' }]
  const ui = fixture('options', { questions: [{ ...questions[0], options }, questions[1]] })
  assert.equal(ui.all('span').filter(node => node.children.includes('ask.recommended')).length, 1)
  ui.options()[1].onClick({ detail: 0 })
  await setImmediate()
  assert.equal(ui.prompt(), 'A')
  assert.deepEqual(ui.options().map(node => node['aria-pressed']), [false, true])
  assert.deepEqual(ui.calls, [])
  ui.options()[0].onClick({ detail: 1 })
  await setImmediate()
  assert.equal(ui.prompt(), 'B')
  assert.deepEqual(ui.calls, [{ batchId: 'batch', type: 'answer', answer: { id: 'A', selected: [0] } }])
})

test('remounting restores unfinished input only in its own session and Enter confirms it', async () => {
  const ui = fixture('draft')
  ui.input('in progress')
  assert.equal(ui.open('other').all('textarea')[0].value, '')
  const back = ui.open()
  const input = back.all('textarea')[0]
  assert.equal(input.value, 'in progress')
  for (const event of [{ shiftKey: true }, { nativeEvent: { isComposing: true } }, { nativeEvent: { keyCode: 229 } }]) {
    input.onKeyDown({ key: 'Enter', ...event })
    assert.deepEqual(ui.calls, [])
  }
  input.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  await setImmediate()
  assert.equal(back.prompt(), 'B')
  assert.equal(ui.calls[0].answer.custom, 'in progress')
})

test('concurrent late replies lock their own controls until each request settles', async () => {
  const pending = [Promise.withResolvers(), Promise.withResolvers()]
  const ui = fixture('late', { expired: true }, op => pending[op.type === 'lateAnswer' ? 0 : 1].promise)
  const disabled = () => ui.all('textarea').map(node => node.disabled)
  ui.input('first')
  await ui.click('lateAnswer')
  assert.deepEqual(disabled(), [true, false, false])
  assert.equal(ui.button('skip').disabled, true)
  await ui.click('skip', 1)
  assert.deepEqual(disabled(), [true, true, false])
  ui.input('third', 2)
  assert.equal(ui.button('lateAnswer', 2).disabled, false)
  pending[1].resolve({ ok: true })
  await setImmediate()
  assert.deepEqual(disabled(), [true, false, false])
  pending[0].resolve({ ok: true })
  await setImmediate()
  assert.deepEqual(disabled(), [false, false, false])
  assert.deepEqual(ui.calls.map(op => op.type), ['lateAnswer', 'lateSkip'])
})
