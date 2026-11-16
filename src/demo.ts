/**
 * End-to-end offline demo.
 *
 * It exercises the same core path as a real provider: queue input, assemble a
 * system prompt, stream a tool call, execute the tool, append all boundaries to
 * the session log, derive the next request, and produce a final answer.
 */

import assert from 'node:assert/strict'
import {
  createAgent,
  createLlmRuntime,
  createScope,
  createScriptedLlmAdapter,
  createSessionStore,
  createToolRegistry,
  defineTool,
  getMessageText,
  getToolCalls,
  getToolResults,
} from './index'

async function main(): Promise<void> {
  const scope = createScope('demo', { metadata: { purpose: 'offline-smoke-test' } })

  const tools = createToolRegistry([
    defineTool<{ a: number; b: number }, { sum: number }>({
      name: 'add',
      description: 'Add two numbers and return their sum.',
      parameters: {
        type: 'object',
        properties: {
          a: { type: 'number' },
          b: { type: 'number' },
        },
        required: ['a', 'b'],
        additionalProperties: false,
      },
      async execute(input) {
        return { sum: input.a + input.b }
      },
    }),
  ])

  const llm = createLlmRuntime([
    createScriptedLlmAdapter('demo', [
      {
        text: 'I will calculate that with the add tool.',
        toolCalls: [
          {
            id: 'call_add_1',
            name: 'add',
            arguments: JSON.stringify({ a: 2, b: 3 }),
          },
        ],
        finishReason: 'tool-call',
      },
      {
        text: 'The sum is 5.',
        finishReason: 'stop',
      },
    ]),
  ])

  const store = createSessionStore()
  const session = store.create({ title: 'event-sourced demo', cwd: process.cwd() })
  const agent = createAgent({
    name: 'Calculator Agent',
    instructions: 'Use tools for arithmetic and state the final result plainly.',
    provider: 'demo',
    model: 'scripted-model',
    llm,
    scope,
    tools,
    session,
    maxSteps: 4,
    cwd: process.cwd(),
  })

  const observedEvents: string[] = []
  session.onEvent((event) => observedEvents.push(event.type))

  // `inject` does not wake an idle agent; the following `run()` followup does.
  agent.inject('Runtime hint: prefer the add tool over mental arithmetic.')
  const result = await agent.run('What is 2 + 3?')

  assert.equal(result.status, 'completed')
  assert.equal(result.response, 'The sum is 5.')
  assert.equal(agent.status, 'idle')

  const toolResults = session.events.flatMap((event) =>
    event.type === 'tool/result' ? getToolResults(event.data.message) : [],
  )
  assert.equal(toolResults.length, 1)
  assert.match(toolResults[0]?.content ?? '', /"sum":5/)
  assert.equal(toolResults[0]?.isError, undefined)

  console.log('=== Runtime result ===')
  console.log({
    status: result.status,
    response: result.response,
    steps: session.events.filter((event) => event.type === 'step/start').length,
  })

  console.log('\n=== Session events ===')
  for (const event of session.events) console.log(`${event.seq.toString().padStart(2, '0')} ${event.type}`)

  console.log('\n=== Derived model history ===')
  for (const message of session.deriveMessages()) {
    const toolCalls = getToolCalls(message)
    const toolResults = getToolResults(message)
    const summary =
      message.role === 'assistant' && toolCalls.length > 0
        ? `${getMessageText(message)} [calls: ${toolCalls.map((call) => call.name).join(', ')}]`
        : message.role === 'tool'
          ? toolResults.map((toolResult) => `${toolResult.name} -> ${toolResult.content}`).join('; ')
          : getMessageText(message)
    console.log(`[${message.role}] ${summary}`)
  }

  console.log('\n=== Projections ===')
  console.log('observed events:', [...new Set(observedEvents)].join(', '))
}

void main()
