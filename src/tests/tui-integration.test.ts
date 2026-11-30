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
  createScrollState,
  scrollPage,
  syncScroll,
} from '../app/tui/state'
import { createTheme, stripAnsi } from '../app/tui/theme'
import { displayWidth, renderFrame } from '../app/tui/view'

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

  // Welcome mascot is visible in color mode (body blocks + blue eyes).
  assert.match(startupPlain, /█/)
  assert.match(startupPlain, /◉/)
  assert.match(startup.lines.join('\n'), /\x1b\[38;2;255;217;59m/)

  // NO_COLOR keeps the mascot outline but emits no ESC at all.
  const noColorStartup = renderFrame(
    state,
    { text: '', cursor: 0 },
    createTheme({ NO_COLOR: '1' }),
    { width: 120 },
  )
  const noColorPlain = noColorStartup.lines
    .map((line) => stripAnsi(line))
    .join('\n')
  assert.match(noColorPlain, /◉/)
  assert.match(noColorPlain, /▓/)
  assert.match(noColorPlain, /▒/)
  assert.equal(noColorStartup.lines.join('\n').includes('\x1b'), false)

  // Narrow width drops the art rather than breaking the frame.
  const narrow = renderFrame(
    state,
    { text: '', cursor: 0 },
    theme,
    { width: 30 },
  )
  const narrowPlain = narrow.lines.map((line) => stripAnsi(line)).join('\n')
  assert.equal(narrowPlain.includes('◉'), false)
  for (const line of narrow.lines) {
    assert.ok(displayWidth(line) <= 30, 'narrow frame must not exceed width')
  }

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
  assert.equal(plain.includes('◉'), true, 'assistant reply keeps the mascot')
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

void test('every assistant reply gets its own stable mascot', () => {
  const theme = createTheme({ TERM: 'xterm-256color' })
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
      message: createLlmMessage('assistant', '第一条回复'),
      finishReason: 'stop',
    }),
  )
  state = applySessionEvent(
    state,
    event('assistant/message', 1, {
      turn: 1,
      step: 1,
      message: createLlmMessage('assistant', '第二条回复'),
      finishReason: 'stop',
    }),
  )

  const rendered = renderFrame(
    state,
    { text: '', cursor: 0 },
    theme,
    { width: 120 },
  ).lines.join('\n')
  const plain = stripAnsi(rendered)

  const stems = [...plain.matchAll(/▲▲/g)].map((match) => match.index ?? -1)
  assert.equal(stems.length, 2, 'one mascot per assistant reply')
  const firstReply = plain.indexOf('第一条回复')
  const secondReply = plain.indexOf('第二条回复')
  assert.ok(stems[0] < firstReply, 'first mascot precedes first reply')
  assert.ok(stems[1] > firstReply && stems[1] < secondReply, 'second mascot precedes second reply')

  const noColor = stripAnsi(
    renderFrame(
      state,
      { text: '', cursor: 0 },
      createTheme({ NO_COLOR: '1' }),
      { width: 120 },
    ).lines.join('\n'),
  )
  assert.equal(noColor.includes('\x1b'), false)
  assert.equal((noColor.match(/▲▲/g) ?? []).length, 2)
})

void test('scrollback keeps the full buffer, follows at bottom and preserves history', () => {
  const theme = createTheme({ TERM: 'xterm-256color' })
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
      message: createLlmMessage('assistant', '第一条回复'),
      finishReason: 'stop',
    }),
  )
  state = applySessionEvent(
    state,
    event('assistant/message', 1, {
      turn: 1,
      step: 1,
      message: createLlmMessage('assistant', '第二条回复'),
      finishReason: 'stop',
    }),
  )

  const top = renderFrame(
    state,
    { text: '', cursor: 0 },
    theme,
    { width: 120, maxTranscriptLines: 10, follow: false, scrollOffset: 0 },
  )
  const topPlain = stripAnsi(top.lines.join('\n'))
  assert.ok(top.totalTranscriptLines > 10)
  assert.equal(top.scrollOffset, 0)
  assert.equal(top.viewportHeight, 8)
  assert.match(topPlain, /▲▲/, 'earliest mascot is still in the buffer')
  assert.match(topPlain, /↓ 还有 \d+ 行/)
  assert.equal(topPlain.includes('第二条回复'), false)

  const bottom = renderFrame(
    state,
    { text: '', cursor: 0 },
    theme,
    { width: 120, maxTranscriptLines: 10, follow: true },
  )
  const bottomPlain = stripAnsi(bottom.lines.join('\n'))
  assert.equal(bottom.scrollOffset, bottom.maxScrollOffset)
  assert.equal(bottom.totalTranscriptLines, top.totalTranscriptLines)
  assert.match(bottomPlain, /第二条回复/)
  assert.match(bottomPlain, /↑ 还有 \d+ 行/)

  // At-bottom follows new content; a user browsing history keeps the position.
  let following = syncScroll(createScrollState(), bottom.maxScrollOffset)
  assert.equal(following.follow, true)
  assert.equal(following.offset, bottom.maxScrollOffset)

  // Wheel/line keys move exactly one line, and clamp at both ends.
  const lineUp = scrollPage(
    { offset: bottom.maxScrollOffset, follow: true },
    -1,
    bottom.maxScrollOffset,
  )
  assert.equal(bottom.maxScrollOffset - lineUp.offset, 1)
  assert.equal(lineUp.follow, false)
  const lineDown = scrollPage(lineUp, 1, bottom.maxScrollOffset)
  assert.equal(lineDown.offset, bottom.maxScrollOffset)
  assert.equal(lineDown.follow, true)
  assert.equal(
    scrollPage({ offset: 0, follow: false }, -1, bottom.maxScrollOffset).offset,
    0,
  )
  assert.equal(
    scrollPage(
      { offset: bottom.maxScrollOffset, follow: true },
      1,
      bottom.maxScrollOffset,
    ).offset,
    bottom.maxScrollOffset,
  )

  following = scrollPage(following, -8, bottom.maxScrollOffset)
  assert.equal(following.follow, false)
  const browsingOffset = following.offset

  const third = applySessionEvent(
    state,
    event('assistant/message', 2, {
      turn: 1,
      step: 1,
      message: createLlmMessage('assistant', '第三条回复'),
      finishReason: 'stop',
    }),
  )
  const preserved = renderFrame(
    third,
    { text: '', cursor: 0 },
    theme,
    {
      width: 120,
      maxTranscriptLines: 10,
      follow: false,
      scrollOffset: browsingOffset,
    },
  )
  assert.equal(preserved.scrollOffset, browsingOffset)

  const followed = renderFrame(
    third,
    { text: '', cursor: 0 },
    theme,
    { width: 120, maxTranscriptLines: 10, follow: true },
  )
  assert.equal(followed.scrollOffset, followed.maxScrollOffset)
  assert.match(stripAnsi(followed.lines.join('\n')), /第三条回复/)

  const noColor = renderFrame(
    state,
    { text: '', cursor: 0 },
    createTheme({ NO_COLOR: '1' }),
    { width: 120, maxTranscriptLines: 10, follow: true },
  ).lines.join('\n')
  assert.equal(noColor.includes('\x1b'), false)
  assert.match(stripAnsi(noColor), /↑ 还有 \d+ 行/)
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
