import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../client/settings/settings.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

function declarations(source, selector) {
  return Array.from(source.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    .filter(([, selectors]) => selectors.split(',').some(s => s.trim() === selector))
    .map(([, , body]) => body).join('\n')
}

test('number and language fields keep their columns until the settings container reaches 360px', () => {
  const narrow = css.match(/@container aat \(max-width: 360px\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/)
  assert.ok(narrow)
  const wider = css.replace(narrow[0], '')
  for (const [selector, count] of [['.aat-numbers', 3], ['.aat-languages', 2]]) {
    const rules = declarations(wider, selector)
    assert.ok(rules.includes(`grid-template-columns: repeat(${count}, minmax(0, 1fr))`))
    assert.doesNotMatch(rules, /grid-template-columns:\s*minmax\(0, 1fr\);/)
    assert.match(declarations(narrow[1], selector), /grid-template-columns:\s*minmax\(0, 1fr\);/)
  }
})

test('preset pills wrap and both selection lists scroll within a fixed maximum height', () => {
  assert.match(declarations(css, '.aat-pills'), /flex-wrap:\s*wrap;/)
  assert.match(declarations(css, '.aat-choices'), /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/)
  assert.doesNotMatch(declarations(css, '.aat-choices'), /grid-template-columns:\s*minmax\(0, 1fr\);/)
  for (const selector of ['.aat-pills', '.aat-choices']) {
    const rules = declarations(css, selector)
    assert.match(rules, /max-height:\s*144px;/)
    assert.match(rules, /overflow-y:\s*auto;/)
  }
})

test('settings selects stay single-line with ellipsis and wrap rule rows before crowding', () => {
  const selectRules = declarations(css, '.aat-settings select')
  assert.match(selectRules, /white-space:\s*nowrap;/)
  assert.match(selectRules, /overflow:\s*hidden;/)
  assert.match(selectRules, /text-overflow:\s*ellipsis;/)
  assert.match(selectRules, /overflow-wrap:\s*normal;/)
  const ruleNarrow = css.match(/@container aat \(max-width: 440px\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/)
  assert.ok(ruleNarrow)
  assert.match(declarations(ruleNarrow[1], '.aat-rule select'), /grid-column:\s*1 \/ -1;/)
})
