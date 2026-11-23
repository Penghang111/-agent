/**
 * Offline TUI integration: scripted runtime -> state reducer -> frame renderer.
 * Asserts the new prefixes, full reply text and balanced ANSI output.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createLlmMessage, createToolResultMessage } from '../index'
import type {
  SessionEvent,
  SessionEventMap,
  SessionEventType,
} from '../core/session/types'
import { createRuntime } from '../app/runtime'
import {
  applyDelta,
  applySessionEvent,
  createInitialState,
} from '../app/tui/state'
import { createTheme, stripAnsi } from '../app/tui/theme'
import { renderFrame } from '../app/tui/view'

function event<T extends SessionEventType>(
  type: T,
  seq: number,
  data: SessionEventMap[T],
): SessionEvent {
  return { type, seq, time: seq, data } as SessionEvent
}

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

void test('tool call line survives alongside the result line', () => {
  const theme = createTheme({ TERM: 'xterm-256color' })
  let state = createInitialState({
    provider: 'scripted',
    model: 'scripted-chat',
    traceSuffix: 'test',
  })

  state = applySessionEvent(
    state,
    event('tool/call', 0, {
      turn: 1,
      step: 1,
      callId: 'call_1',
      name: 'websearch',
      arguments: '{"query":"TypeScript"}',
    }),
  )

  const pendingPlain = stripAnsi(
    renderFrame(state, { text: '', cursor: 0 }, theme, { width: 120 }).lines.join('\n'),
  )
  assert.match(pendingPlain, /• websearch\(\{"query":"TypeScript"\}\)/)
  assert.equal(pendingPlain.includes('✓ tool/result'), false)

  state = applySessionEvent(
    state,
    event('tool/result', 1, {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        toolCallId: 'call_1',
        name: 'websearch',
        content: '{"provider":"fixture","results":[]}',
      }),
    }),
  )

  const frame = renderFrame(
    state,
    { text: '', cursor: 0 },
    theme,
    { width: 120 },
  )
  const rendered = frame.lines.join('\n')
  const plain = stripAnsi(rendered)

  assert.match(plain, /• websearch\(\{"query":"TypeScript"\}\)/)
  assert.match(plain, /✓ tool\/result · /)
  assert.ok(
    plain.indexOf('• websearch') < plain.indexOf('✓ tool/result'),
    'call line must render before the result line',
  )

  const noColorPlain = stripAnsi(
    renderFrame(
      state,
      { text: '', cursor: 0 },
      createTheme({ NO_COLOR: '1' }),
      { width: 120 },
    ).lines.join('\n'),
  )
  assert.match(noColorPlain, /• websearch/)
  assert.match(noColorPlain, /✓ tool\/result/)
  assert.equal(noColorPlain.includes('\x1b'), false)

  const sgr = rendered.match(/\x1b\[[0-9;]*m/g) ?? []
  const resets = sgr.filter((sequence) => sequence === '\x1b[0m').length
  const starts = sgr.filter(
    (sequence) =>
      sequence !== '\x1b[0m' &&
      sequence !== '\x1b[1m' &&
      sequence !== '\x1b[22m',
  ).length
  assert.equal(starts, resets, 'every color start has a reset')
})

void test('bold CJK keeps normal weight and wrapping never drops characters', () => {
  const theme = createTheme({ TERM: 'xterm-256color' })

  const renderAssistant = (text: string, width: number): string => {
    let state = createInitialState({
      provider: 'scripted',
      model: 'scripted-chat',
      traceSuffix: 'test',
    })
    state = applySessionEvent(
      state,
      event('assistant/message', 0, {
        turn: 1,
        step: 1,
        message: createLlmMessage('assistant', text),
        finishReason: 'stop',
      }),
    )
    return renderFrame(
      state,
      { text: '', cursor: 0 },
      theme,
      { width },
    ).lines.join('\n')
  }

  // Narrow width forces bold spans across wrap boundaries.
  const cjk =
    '**斗灵**、**斗王**、**斗皇**、**斗宗**、**斗尊**、**斗圣**、**斗帝**'
  const cjkRendered = renderAssistant(cjk, 30)
  const cjkPlain = stripAnsi(cjkRendered)
  // Wrapping may split a term across two lines; remove frame chrome first.
  const cjkCompact = cjkPlain.replace(/[│─┌┐└┘├┤\s]/g, '')

  for (const term of ['斗灵', '斗王', '斗皇', '斗宗', '斗尊', '斗圣', '斗帝']) {
    assert.ok(cjkCompact.includes(term), `${term} must be preserved`)
  }
  assert.equal(cjkPlain.includes('**'), false, 'orphan bold markers must be stripped')
  assert.equal(
    cjkRendered.includes('\x1b[1m'),
    false,
    'bold CJK must not switch to the bold font face',
  )

  const asciiRendered = renderAssistant('**bold** runs', 40)
  assert.equal(asciiRendered.includes('\x1b[1m'), true)
  assert.match(stripAnsi(asciiRendered), /bold runs/)
})
