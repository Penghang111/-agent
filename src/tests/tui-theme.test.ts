/**
 * TUI theme tests: fixed hex values, ANSI output, stripAnsi and degradation.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TOKEN_HEX,
  createTheme,
  colorsEnabled,
  stripAnsi,
} from '../app/tui/theme'
import type { ColorToken } from '../app/tui/theme'

const TOKENS: readonly ColorToken[] = [
  'text',
  'muted',
  'accent',
  'border',
  'success',
  'warning',
  'error',
  'code',
]

void test('theme tokens match docs/tui-style.md exactly', () => {
  assert.deepEqual(TOKEN_HEX, {
    text: '#E6E6E6',
    muted: '#8B8B8B',
    accent: '#5E9EFF',
    border: '#3A3A3A',
    success: '#3FB950',
    warning: '#D29922',
    error: '#F85149',
    code: '#A5D6FF',
  })
})

void test('NO_COLOR and non-color TERM emit no ESC sequences', () => {
  const noColor = createTheme({ NO_COLOR: '1', TERM: 'xterm-256color' })
  assert.equal(noColor.enabled, false)
  for (const token of TOKENS) {
    const value = noColor.tokens[token]('sample')
    assert.equal(value, 'sample')
    assert.equal(value.includes('\x1b'), false)
  }
  assert.equal(stripAnsi('sample'), 'sample')
  assert.equal(colorsEnabled({ TERM: 'xterm' }), false)
})

void test('color-capable terminals wrap tokens and strip cleanly', () => {
  const theme = createTheme({ TERM: 'xterm-256color' })
  assert.equal(theme.enabled, true)

  for (const token of TOKENS) {
    const value = theme.tokens[token]('sample')
    assert.match(value, /\x1b\[38;2;\d+;\d+;\d+m/)
    assert.equal(value.endsWith('\x1b[0m'), true)
    assert.equal(stripAnsi(value), 'sample')
  }

  assert.equal(theme.tokens.accent('x'), '\x1b[38;2;94;158;255mx\x1b[0m')
})
