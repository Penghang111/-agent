/**
 * Runtime contract tests.
 *
 * Run with `npm test`. They cover the queue distinctions, event-sourced tool
 * loop, cancellation and repair.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createAgent,
  createFunctionLlmAdapter,
  createLlmMessage,
  createLlmRuntime,
  createScope,
  createScriptedLlmAdapter,
  createSession,
  createToolRegistry,
  defineTool,
  getToolResults,
} from '../index'
import type { ScriptedTurn, SessionEvent } from '../index'

const scope = createScope('test')

function addTool() {
  return defineTool<{ a: number; b: number }, { sum: number }>({
    name: 'add',
    description: 'Add two numbers.',
    execute: async (input) => ({ sum: input.a + input.b }),
  })
}

function demoLlm() {
  return createLlmRuntime([
    createScriptedLlmAdapter('scripted', [
      {
        text: 'Calling add.',
        toolCalls: [
          { id: 'call-1', name: 'add', arguments: JSON.stringify({ a: 2, b: 3 }) },
        ],
        finishReason: 'tool-call',
      },
      { text: 'The result is 5.', finishReason: 'stop' },
    ]),
  ])
}

function agentWith(
  llm: ReturnType<typeof createLlmRuntime>,
  tools = createToolRegistry([addTool()]),
) {
  return createAgent({
    name: 'Test Agent',
    provider: 'scripted',
    model: 'test-model',
    llm,
    scope,
    tools,
  })
}

function assertClosedBoundaries(events: readonly SessionEvent[]): void {
  const openTurns = new Set<number>()
  const openSteps = new Set<string>()
  const callCounts = new Map<string, number>()
  const resultCounts = new Map<string, number>()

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
      case 'tool/call':
        callCounts.set(event.data.callId, (callCounts.get(event.data.callId) ?? 0) + 1)
        break
      case 'tool/result':
        for (const result of getToolResults(event.data.message)) {
          resultCounts.set(
            result.toolCallId,
            (resultCounts.get(result.toolCallId) ?? 0) + 1,
          )
        }
        break
    }
  }

  assert.equal(openTurns.size, 0, 'open turns')
  assert.equal(openSteps.size, 0, 'open steps')
  assert.deepEqual([...callCounts.keys()].sort(), [...resultCounts.keys()].sort())
  for (const [callId, count] of callCounts) {
    assert.equal(count, 1, `tool call ${callId} count`)
  }
  for (const [callId, count] of resultCounts) {
    assert.equal(count, 1, `tool result ${callId} count`)
  }
}

void test('tool loop appends boundaries and derives the next request', async () => {
  const agent = agentWith(demoLlm())
  const result = await agent.run('What is 2 + 3?')

  assert.equal(result.status, 'completed')
  assert.equal(result.response, 'The result is 5.')
  assert.equal(agent.status, 'idle')
  assert.equal(
    agent.session.events.filter((event) => event.type === 'step/start').length,
    2,
  )

  const types = agent.session.events.map((event) => event.type)
  assert.deepEqual(types, [
    'turn/start',
    'step/start',
    'system/message',
    'user/message',
    'assistant/message',
    'tool/call',
    'tool/result',
    'step/end',
    'step/start',
    'assistant/message',
    'step/end',
    'turn/end',
  ])

  const toolResult = agent.session.events
    .flatMap((event) =>
      event.type === 'tool/result' ? getToolResults(event.data.message) : [],
    )
    .at(0)
  assert.equal(toolResult?.name, 'add')
  assert.match(toolResult?.content ?? '', /"sum":5/)

  const messages = agent.session.deriveMessages()
  assert.equal(messages.filter((message) => message.role === 'system').length, 1)
  assert.equal(messages.at(-1)?.role, 'assistant')
})

void test('inject waits when idle; followup and steer wake it', async () => {
  const llm = createLlmRuntime([
    createScriptedLlmAdapter('scripted', [
      { text: 'first' },
      { text: 'second' },
      { text: 'third' },
    ]),
  ])
  const agent = agentWith(llm)

  agent.inject('idle hint')
  assert.equal(agent.status, 'idle')
  assert.equal(agent.session.events.length, 0)

  const first = await agent.run('question')
  assert.equal(first.response, 'first')
  assert.equal(agent.status, 'idle')

  const userTexts = agent.session.deriveMessages()
    .filter((message) => message.role === 'user')
    .map((message) => message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''))
  assert.deepEqual(userTexts, ['question', 'idle hint'])

  agent.steer('steered while idle')
  await agent.whenIdle()
  assert.equal(agent.session.events.filter((event) => event.type === 'turn/start').length, 2)
})

void test('cancel aborts the active turn and drops pending input', async () => {
  const slow = createFunctionLlmAdapter('scripted', async function* (_request, signal) {
    await new Promise((resolve) => setTimeout(resolve, 30))
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    yield { type: 'text-delta', delta: 'too late' }
    yield { type: 'done', finishReason: 'stop' }
  })
  const agent = agentWith(createLlmRuntime([slow]))

  agent.followup('wait')
  await new Promise((resolve) => setTimeout(resolve, 5))
  agent.followup('never')
  agent.cancel('user')

  await agent.whenIdle()
  assert.equal(agent.status, 'idle')

  const userTexts = agent.session.deriveMessages()
    .filter((message) => message.role === 'user')
    .map((message) =>
      message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
    )
  assert.deepEqual(userTexts, ['wait'])

  const end = agent.session.events.filter((event) => event.type === 'turn/end').at(-1)
  if (end?.type !== 'turn/end') assert.fail('missing turn/end')
  assert.equal(end.data.reason.kind, 'aborted')
  assert.equal(
    agent.session.deriveMessages().some((message) => message.role === 'assistant'),
    false,
  )
})

void test('repair closes an open turn and its dangling tool call', () => {
  const session = createSession()
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    turn: 1,
    step: 1,
    finishReason: 'tool-call',
    message: createLlmMessage('assistant', [
      {
        type: 'tool-call',
        id: 'dangling-1',
        name: 'add',
        arguments: '{"a":1,"b":2}',
      },
    ]),
  })

  const repaired = session.repair({ kind: 'interrupted' })
  assert.deepEqual(
    repaired.map((event) => event.type),
    ['tool/result', 'step/end', 'turn/end'],
  )
  assert.equal(session.openFrame(), undefined)
  const toolResult = session.events
    .flatMap((event) =>
      event.type === 'tool/result' ? getToolResults(event.data.message) : [],
    )
    .at(0)
  assert.equal(toolResult?.isError, true)
  assert.equal(toolResult?.toolCallId, 'dangling-1')
})

void test('turn/step boundaries close and every tool call has one result', async () => {
  const llm = createLlmRuntime([
    createScriptedLlmAdapter('scripted', [
      {
        text: 'Calling add twice.',
        toolCalls: [
          { id: 'call-1', name: 'add', arguments: JSON.stringify({ a: 1, b: 2 }) },
          { id: 'call-2', name: 'add', arguments: JSON.stringify({ a: 3, b: 4 }) },
        ],
        finishReason: 'tool-call',
      },
      { text: 'Both additions are done.', finishReason: 'stop' },
    ]),
  ])
  const agent = agentWith(llm)

  const result = await agent.run('Add two pairs of numbers.')

  assert.equal(result.status, 'completed')
  assertClosedBoundaries(agent.session.events)
  assert.equal(
    agent.session.events.filter((event) => event.type === 'tool/call').length,
    2,
  )
  assert.equal(
    agent.session.events.filter((event) => event.type === 'tool/result').length,
    2,
  )
})

void test('repair and replay preserve derived messages', () => {
  const session = createSession()
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('user/message', {
    turn: 1,
    step: 1,
    message: createLlmMessage('user', [{ type: 'text', text: 'Dangling call' }]),
  })
  session.append('assistant/message', {
    turn: 1,
    step: 1,
    finishReason: 'tool-call',
    message: createLlmMessage('assistant', [
      {
        type: 'tool-call',
        id: 'replay-call-1',
        name: 'add',
        arguments: '{"a":1,"b":2}',
      },
    ]),
  })

  const beforeRepair = session.deriveMessages()
  const appended = session.repair({ kind: 'interrupted' })
  assert.ok(appended.length > 0)
  const afterRepair = session.deriveMessages()
  assert.deepEqual(afterRepair.slice(0, beforeRepair.length), beforeRepair)

  const replayed = createSession({ seed: session.events })
  assert.deepEqual(replayed.events, session.events)
  assert.deepEqual(replayed.deriveMessages(), afterRepair)
  assert.equal(replayed.openFrame(), undefined)
})

void test('new tool runs without changing agent-loop', async () => {
  const multiply = defineTool<{ a: number; b: number }, { product: number }>({
    name: 'multiply',
    description: 'Multiply two numbers.',
    execute: async (input) => ({ product: input.a * input.b }),
  })
  const llm = createLlmRuntime([
    createScriptedLlmAdapter('scripted', [
      {
        text: 'Calling multiply.',
        toolCalls: [
          {
            id: 'multiply-1',
            name: 'multiply',
            arguments: JSON.stringify({ a: 6, b: 7 }),
          },
        ],
        finishReason: 'tool-call',
      },
      { text: 'The product is 42.', finishReason: 'stop' },
    ]),
  ])
  const agent = agentWith(llm, createToolRegistry([multiply]))

  const result = await agent.run('What is 6 times 7?')

  assert.equal(result.status, 'completed')
  assert.equal(result.response, 'The product is 42.')
  assertClosedBoundaries(agent.session.events)
  const toolResult = agent.session.events
    .flatMap((event) =>
      event.type === 'tool/result' ? getToolResults(event.data.message) : [],
    )
    .at(0)
  assert.equal(toolResult?.name, 'multiply')
  assert.match(toolResult?.content ?? '', /"product":42/)
})

void test('consecutive tool failures stop before maxSteps', async () => {
  let calls = 0
  const llm = createLlmRuntime([
    createScriptedLlmAdapter('scripted', (_request, index): ScriptedTurn => {
      calls += 1
      return {
        text: `Attempt ${index + 1}.`,
        toolCalls: [
          { id: `fail-${index + 1}`, name: 'fail', arguments: '{}' },
        ],
        finishReason: 'tool-call',
      }
    }),
  ])
  const fail = defineTool<Record<string, never>, { ok: boolean }>({
    name: 'fail',
    description: 'Always fails.',
    execute: async () => {
      throw new Error('boom')
    },
  })
  const agent = createAgent({
    name: 'Failure Agent',
    provider: 'scripted',
    model: 'test-model',
    llm,
    scope,
    tools: createToolRegistry([fail]),
    maxSteps: 6,
  })

  const result = await agent.run('Keep calling the failing tool.')

  assert.equal(result.status, 'tool-failures')
  assert.equal(calls, 3)
  assert.ok(calls < 6)
  assert.equal(
    agent.session.events.filter((event) => event.type === 'step/start').length,
    3,
  )
  assertClosedBoundaries(agent.session.events)

  const end = agent.session.events.filter((event) => event.type === 'turn/end').at(-1)
  if (end?.type !== 'turn/end') assert.fail('missing turn/end')
  assert.equal(end.data.reason.kind, 'tool-failure-limit')
})
