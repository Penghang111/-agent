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
