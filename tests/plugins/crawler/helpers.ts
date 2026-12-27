/**
 * Shared helpers for offline crawler tests. This file is not picked up by the
 * test glob (only `*.test.ts` / `*.spec.ts` run).
 */

import assert from 'node:assert/strict'
import {
  createScope,
  getToolResults,
} from '../../../src/index'
import type {
  LlmRequest,
  SessionEvent,
  ToolContext,
  ToolDefinition,
} from '../../../src/index'

export function createTestContext(
  signal: AbortSignal = new AbortController().signal,
): ToolContext {
  return {
    scope: createScope('crawler-test'),
    sessionId: 'session_test',
    callId: 'call_test',
    signal,
  }
}

export async function runTool<T>(
  tool: ToolDefinition,
  input: unknown,
  context: ToolContext = createTestContext(),
): Promise<T> {
  return (await tool.execute(input, context)) as T
}

export function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parse the serialized payload of the most recent tool result message. */
export function latestToolPayload(
  request: LlmRequest,
): Record<string, unknown> {
  const toolMessage = [...request.messages]
    .reverse()
    .find((message) => message.role === 'tool')
  assert.ok(toolMessage !== undefined, 'expected a tool message')

  const block = getToolResults(toolMessage)[0]
  assert.ok(block !== undefined, 'expected a tool result block')

  const parsed: unknown = JSON.parse(block.content)
  assert.ok(isRecord(parsed), 'expected a JSON object tool payload')
  return parsed
}

/** Assert every turn/step/tool-call boundary in a session log is closed. */
export function assertClosedBoundaries(
  events: readonly SessionEvent[],
): void {
  const openTurns = new Set<number>()
  const openSteps = new Set<string>()
  const openCalls = new Set<string>()
  const closedCalls = new Set<string>()

  for (const event of events) {
    switch (event.type) {
      case 'turn/start':
        assert.equal(openTurns.has(event.data.turn), false)
        openTurns.add(event.data.turn)
        break
      case 'turn/end':
        assert.equal(openTurns.delete(event.data.turn), true)
        break
      case 'step/start': {
        const key = `${event.data.turn}:${event.data.step}`
        assert.equal(openSteps.has(key), false)
        openSteps.add(key)
        break
      }
      case 'step/end': {
        const key = `${event.data.turn}:${event.data.step}`
        assert.equal(openSteps.delete(key), true)
        break
      }
      case 'tool/call':
        assert.equal(openCalls.has(event.data.callId), false)
        openCalls.add(event.data.callId)
        break
      case 'tool/result': {
        const result = getToolResults(event.data.message)[0]
        assert.ok(result !== undefined)
        assert.equal(closedCalls.has(result.toolCallId), false)
        closedCalls.add(result.toolCallId)
        break
      }
    }
  }

  assert.equal(openTurns.size, 0, 'all turns closed')
  assert.equal(openSteps.size, 0, 'all steps closed')
  assert.deepEqual(
    [...openCalls].sort(),
    [...closedCalls].sort(),
    'one result per call',
  )
}
