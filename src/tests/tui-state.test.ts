/**
 * Pure TUI state reducer tests: durable events + live deltas, including the
 * tool/call -> tool/result middle state and turn-level errors.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createLlmMessage, createToolResultMessage } from '../index'
import type {
  SessionEvent,
  SessionEventMap,
  SessionEventType,
} from '../core/session/types'
import {
  applyDelta,
  applySessionEvent,
  createInitialState,
} from '../app/tui/state'

function event<T extends SessionEventType>(
  type: T,
  seq: number,
  data: SessionEventMap[T],
): SessionEvent {
  return { type, seq, time: seq, data } as SessionEvent
}

void test('TUI state tracks streaming, tool lifecycle and turn boundaries', () => {
  let state = createInitialState({
    provider: 'scripted',
    model: 'scripted-chat',
    traceSuffix: '08-00-00',
  })

  state = applySessionEvent(state, event('turn/start', 0, { turn: 1 }))
  state = applySessionEvent(state, event('step/start', 1, { turn: 1, step: 1 }))
  state = applySessionEvent(
    state,
    event('user/message', 2, {
      turn: 1,
      step: 1,
      message: createLlmMessage('user', '帮我搜一下 TypeScript'),
    }),
  )

  assert.equal(state.turn, 1)
  assert.equal(state.step, 1)
  assert.equal(state.steps, 1)
  assert.equal(state.busy, true)
  assert.equal(state.items.find((item) => item.kind === 'user')?.text, '帮我搜一下 TypeScript')

  state = applyDelta(state, '我先搜索一下。')
  assert.equal(state.streamingText, '我先搜索一下。')
  assert.equal(state.streaming, true)

  state = applySessionEvent(
    state,
    event('assistant/message', 3, {
      turn: 1,
      step: 1,
      message: createLlmMessage('assistant', '我先搜索一下。'),
      finishReason: 'tool-call',
    }),
  )
  assert.equal(state.streaming, false)
  assert.equal(state.streamingText, '')
  assert.equal(state.items.at(-1)?.kind, 'assistant')

  state = applySessionEvent(
    state,
    event('tool/call', 4, {
      turn: 1,
      step: 1,
      callId: 'call_1',
      name: 'websearch',
      arguments: '{"query":"TypeScript"}',
    }),
  )
  const pending = state.items.find((item) => item.kind === 'tool')
  assert.ok(pending !== undefined && pending.kind === 'tool')
  assert.equal(pending.status, 'pending')
  assert.equal(pending.callId, 'call_1')

  state = applySessionEvent(
    state,
    event('tool/result', 5, {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        toolCallId: 'call_1',
        name: 'websearch',
        content: '{"provider":"fixture","results":[{"title":"TypeScript"}]}',
      }),
    }),
  )
  const success = state.items.find((item) => item.kind === 'tool')
  assert.ok(success !== undefined && success.kind === 'tool')
  assert.equal(success.status, 'success')
  assert.match(success.summary ?? '', /fixture/)

  state = applySessionEvent(
    state,
    event('turn/end', 6, { turn: 1, reason: { kind: 'completed' } }),
  )
  assert.equal(state.busy, false)
  assert.equal(state.error, undefined)
})

void test('TUI state records non-streamed replies and turn errors', () => {
  let state = createInitialState({
    provider: 'scripted',
    model: 'scripted-chat',
    traceSuffix: '08-00-00',
  })

  state = applySessionEvent(state, event('turn/start', 0, { turn: 1 }))
  state = applySessionEvent(
    state,
    event('assistant/message', 1, {
      turn: 1,
      step: 1,
      message: createLlmMessage('assistant', 'full non-streamed reply'),
      finishReason: 'stop',
    }),
  )
  const assistant = state.items.find((item) => item.kind === 'assistant')
  assert.ok(assistant !== undefined && assistant.kind === 'assistant')
  assert.equal(assistant.text, 'full non-streamed reply')
  assert.equal(assistant.streaming, false)

  state = applySessionEvent(
    state,
    event('turn/end', 2, {
      turn: 1,
      reason: { kind: 'error', message: 'boom' },
    }),
  )
  assert.equal(state.error, 'boom')
  assert.equal(state.busy, false)

  let failedTool = createInitialState({
    provider: 'scripted',
    model: 'scripted-chat',
    traceSuffix: '08-00-00',
  })
  failedTool = applySessionEvent(failedTool, event('turn/start', 0, { turn: 1 }))
  failedTool = applySessionEvent(
    failedTool,
    event('tool/call', 1, {
      turn: 1,
      step: 1,
      callId: 'call_2',
      name: 'websearch',
      arguments: '{}',
    }),
  )
  failedTool = applySessionEvent(
    failedTool,
    event('tool/result', 2, {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        toolCallId: 'call_2',
        name: 'websearch',
        content: 'failed',
        isError: true,
      }),
    }),
  )
  const failed = failedTool.items.find((item) => item.kind === 'tool')
  assert.ok(failed !== undefined && failed.kind === 'tool')
  assert.equal(failed.status, 'error')
})
