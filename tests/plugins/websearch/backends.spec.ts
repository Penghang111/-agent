/**
 * Offline backend/tool integration test.
 *
 * Flow: scripted model emits a `websearch` tool call (query/limit only), a
 * fixture-backed backend returns recorded HN results, and the second scripted
 * step reads the tool result to compose the final answer. No network/key.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  createAgent,
  createLlmRuntime,
  createScope,
  createScriptedLlmAdapter,
  createSessionStore,
  createToolRegistry,
  getToolResults,
} from '../../../src/index'
import type {
  LlmRequest,
  ScriptedTurn,
  SessionEvent,
} from '../../../src/index'
import {
  createWebsearchPlugin,
  parseHackerNewsSearchResponse,
} from '../../../src/plugins/websearch'
import type {
  SearchBackend,
  SearchResult,
} from '../../../src/plugins/websearch'

const FIXTURE_PATH = join(__dirname, '../../../fixtures/websearch/sample.json')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Extract the first result title from the serialized websearch tool result. */
function firstTitleFromRequest(request: LlmRequest): string | undefined {
  const toolMessage = [...request.messages]
    .reverse()
    .find((message) => message.role === 'tool')
  if (toolMessage === undefined) return undefined

  const result = getToolResults(toolMessage)[0]
  if (result === undefined) return undefined

  const parsed: unknown = JSON.parse(result.content)
  if (!isRecord(parsed) || !Array.isArray(parsed.results)) return undefined
  const first = parsed.results[0]
  if (!isRecord(first) || typeof first.title !== 'string') return undefined
  return first.title
}

function assertClosedBoundaries(events: readonly SessionEvent[]): void {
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
  assert.deepEqual([...openCalls].sort(), [...closedCalls].sort(), 'one result per call')
}

void test('fixture backend drives the websearch tool end-to-end', async () => {
  const fixtureResults: readonly SearchResult[] = parseHackerNewsSearchResponse(
    readFileSync(FIXTURE_PATH, 'utf8'),
  )
  const firstResult = fixtureResults[0]
  assert.ok(firstResult !== undefined)

  const fixtureBackend: SearchBackend = {
    name: 'fixture',
    async search(request) {
      return fixtureResults.slice(0, request.limit)
    },
  }
  const plugin = createWebsearchPlugin({ backend: fixtureBackend })
  const registry = createToolRegistry()
  plugin.register(registry)

  const llm = createLlmRuntime([
    createScriptedLlmAdapter(
      'e2e',
      (request, index): ScriptedTurn => {
        if (index === 0) {
          return {
            text: '我先搜索一下。',
            toolCalls: [
              {
                id: 'call_websearch_1',
                name: 'websearch',
                // No provider: backend is host configuration.
                arguments: JSON.stringify({ query: 'TypeScript', limit: 2 }),
              },
            ],
            finishReason: 'tool-call',
          }
        }

        const title = firstTitleFromRequest(request)
        return {
          text:
            title === undefined
              ? '没有找到搜索结果。'
              : `根据 websearch 结果，最相关的是《${title}》。`,
          finishReason: 'stop',
        }
      },
    ),
  ])

  const session = createSessionStore().create({
    title: 'websearch backend spec',
    cwd: process.cwd(),
  })
  const agent = createAgent({
    name: 'Websearch Backend Agent',
    instructions: 'Use websearch when current external information is needed.',
    provider: 'e2e',
    model: 'scripted',
    llm,
    scope: createScope('websearch-backend'),
    tools: registry,
    session,
    maxSteps: 4,
    cwd: process.cwd(),
  })

  const result = await agent.run('帮我搜一下 TypeScript')

  assert.equal(result.status, 'completed')
  assert.match(
    result.response,
    new RegExp(firstResult.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  )

  const calls = session.events.filter((event) => event.type === 'tool/call')
  const results = session.events.filter((event) => event.type === 'tool/result')
  assert.equal(calls.length, 1)
  assert.equal(results.length, 1)

  const call = calls[0]
  assert.ok(call !== undefined && call.type === 'tool/call')
  assert.equal(call.data.name, 'websearch')
  assert.equal(call.data.arguments.includes('provider'), false)

  const toolResult = results[0]
  assert.ok(toolResult !== undefined && toolResult.type === 'tool/result')
  const block = getToolResults(toolResult.data.message)[0]
  assert.ok(block !== undefined)

  const payload: unknown = JSON.parse(block.content)
  assert.ok(isRecord(payload))
  assert.equal(payload['provider'], 'fixture')
  const rawResults: unknown = payload['results']
  assert.ok(Array.isArray(rawResults))
  const serializedResults: readonly unknown[] = rawResults
  assert.equal(serializedResults.length, 2)
  const serializedFirst = serializedResults[0]
  assert.ok(isRecord(serializedFirst))
  assert.equal(serializedFirst['title'], firstResult.title)

  assertClosedBoundaries(session.events)
})
