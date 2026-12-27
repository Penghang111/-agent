/**
 * Offline CLI smoke test.
 *
 * `createChatAgent()` defaults to `createScriptedLlmAdapter`, wrapped by the
 * app-layer observing adapter. This test drives two turns without readline.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { getMessageText } from '../index'
import type { SessionEvent } from '../index'
import { createChatAgent } from '../app/cli'

function assertClosedBoundaries(events: readonly SessionEvent[]): void {
  const openTurns = new Set<number>()
  const openSteps = new Set<string>()

  for (const event of events) {
    switch (event.type) {
      case 'turn/start':
        assert.equal(openTurns.has(event.data.turn), false, `duplicate turn ${event.data.turn}`)
        openTurns.add(event.data.turn)
        break
      case 'turn/end':
        assert.equal(openTurns.delete(event.data.turn), true, `missing turn ${event.data.turn}`)
        break
      case 'step/start': {
        const key = `${event.data.turn}:${event.data.step}`
        assert.equal(openSteps.has(key), false, `duplicate step ${key}`)
        openSteps.add(key)
        break
      }
      case 'step/end': {
        const key = `${event.data.turn}:${event.data.step}`
        assert.equal(openSteps.delete(key), true, `missing step ${key}`)
        break
      }
    }
  }

  assert.equal(openTurns.size, 0, 'open turns')
  assert.equal(openSteps.size, 0, 'open steps')
}

void test('chat smoke keeps multi-turn context and observes streamed text', async () => {
  const deltas: string[] = []
  const { agent, session } = createChatAgent({
    onDelta: (text) => deltas.push(text),
  })

  const first = await agent.run('first')
  assert.equal(first.status, 'completed')
  assert.equal(
    first.response,
    '[offline #1] 收到「first」。当前上下文包含 1 条用户消息。',
  )
  deltas.length = 0

  const second = await agent.run('second')
  assert.equal(second.status, 'completed')
  assert.equal(
    second.response,
    '[offline #2] 收到「second」。当前上下文包含 2 条用户消息。',
  )
  assert.equal(deltas.join(''), second.response)

  const derived = session.deriveMessages()
  assert.deepEqual(
    derived.map((message) => message.role),
    ['system', 'user', 'assistant', 'user', 'assistant'],
  )
  assert.deepEqual(
    derived.slice(1).map(getMessageText),
    ['first', first.response, 'second', second.response],
  )
  assert.equal(
    session.events.filter((event) => event.type === 'turn/start').length,
    2,
  )
  assert.equal(
    session.events.filter((event) => event.type === 'turn/end').length,
    2,
  )
  assertClosedBoundaries(session.events)
})
