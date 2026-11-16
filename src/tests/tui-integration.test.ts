/**
 * Offline TUI integration: scripted runtime -> state reducer -> frame renderer.
 * Asserts the new prefixes, full reply text and balanced ANSI output.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createRuntime } from '../app/runtime'
import {
  applyDelta,
  applySessionEvent,
  createInitialState,
} from '../app/tui/state'
import { createTheme, stripAnsi } from '../app/tui/theme'
import { renderFrame } from '../app/tui/view'

void test('scripted turn renders with TUI prefixes and closed ANSI', async () => {
  const runtime = createRuntime({
    mode: 'interactive',
    provider: 'scripted',
    model: 'scripted-chat',
  })
  const theme = createTheme({ TERM: 'xterm-256color' })

  let state = createInitialState({
    provider: runtime.provider,
    model: runtime.model,
    traceSuffix: 'test',
  })

  const startup = renderFrame(
    state,
    { text: '', cursor: 0 },
    theme,
    { width: 120 },
  )
  const startupPlain = startup.lines.map((line) => stripAnsi(line)).join('\n')
  assert.match(startupPlain, /agent-harness — 命令行智能体/)
  assert.match(startupPlain, /›/)

  let sawDelta = false
  const offSession = runtime.session.onEvent((event) => {
    state = applySessionEvent(state, event)
  })
  const offDelta = runtime.onDelta((delta) => {
    sawDelta = true
    state = applyDelta(state, delta)
  })

  const result = await runtime.agent.run('你好')
  offSession()
  offDelta()

  assert.equal(result.status, 'completed')
  assert.equal(sawDelta, true)
  assert.equal(state.streaming, false)

  const frame = renderFrame(
    state,
    { text: '', cursor: 0 },
    theme,
    { width: 120 },
  )
  const rendered = frame.lines.join('\n')
  const plain = stripAnsi(rendered)

  assert.match(plain, /› 你好/)
  assert.match(plain, /● \[offline #1\]/)
  assert.match(plain, /收到「你好」/)
  assert.equal(plain.includes('you>'), false)
  assert.equal(plain.includes('assistant>'), false)
  assert.equal(plain.includes('\x1b'), false)

  const sgr = rendered.match(/\x1b\[[0-9;]*m/g) ?? []
  const resets = sgr.filter((sequence) => sequence === '\x1b[0m').length
  const starts = sgr.filter(
    (sequence) =>
      sequence !== '\x1b[0m' &&
      sequence !== '\x1b[1m' &&
      sequence !== '\x1b[22m',
  ).length
  assert.equal(starts, resets, 'every color start has a reset')
  assert.equal(sgr.length > 0, true)
})
