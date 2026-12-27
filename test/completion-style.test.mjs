import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../client/chat/completion.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

test('late replies follow the host bubble width and stay within 82% of the chat column', () => {
  const reply = css.match(/\.dsat-reply\s*\{([^}]*)\}/)?.[1]
  assert.match(reply, /max-width:\s*min\(var\(--dsh-chat-bubble-max-width,\s*calc\(748px\s*\*\s*0\.702\)\),\s*82%\);/)
})

test('command output uses the host code font with a monospace fallback', () => {
  const output = css.match(/\.dsat-result\s+pre\s*\{([^}]*)\}/)?.[1]
  assert.match(output, /font:\s*12px\/18px\s+var\(--ds-font-family-code,\s*monospace\);/)
})
