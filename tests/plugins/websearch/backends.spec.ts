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
  createAggregateBackend,
  createTavilyBackend,
  createWebsearchPlugin,
  parseDuckDuckGoSearchResponse,
  parseHackerNewsSearchResponse,
  parseSo360SearchResponse,
  parseTavilySearchResponse,
  TAVILY_MAX_CONTENT_CHARS,
} from '../../../src/plugins/websearch'
import type {
  SearchBackend,
  SearchResult,
} from '../../../src/plugins/websearch'

const FIXTURE_PATH = join(__dirname, '../../../fixtures/websearch/sample.json')
const DDG_FIXTURE_PATH = join(
  __dirname,
  '../../../fixtures/websearch/duckduckgo-sample.html',
)
const SO360_FIXTURE_PATH = join(
  __dirname,
  '../../../fixtures/websearch/so360-sample.html',
)
const TAVILY_FIXTURE_PATH = join(
  __dirname,
  '../../../fixtures/websearch/tavily-sample.json',
)

function result(url: string, title = url): SearchResult {
  return { title, url, snippet: `snippet ${title}` }
}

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

void test('DuckDuckGo parser resolves uddg redirects and extracts title/snippet', () => {
  const results = parseDuckDuckGoSearchResponse(
    readFileSync(DDG_FIXTURE_PATH, 'utf8'),
  )

  assert.equal(results.length, 3)
  assert.deepEqual(
    results.map((entry) => entry.url),
    [
      'https://www.typescriptlang.org/',
      'https://en.wikipedia.org/wiki/TypeScript',
      'https://github.com/microsoft/TypeScript',
    ],
  )
  assert.equal(results[0]?.title, 'TypeScript: JavaScript With Syntax For Types.')
  assert.match(results[0]?.snippet ?? '', /JavaScript/)
  assert.match(results[0]?.snippet ?? '', /strongly typed/)
  assert.match(results[1]?.snippet ?? '', /static typing/)
  assert.equal(
    results.some((entry) => entry.url.includes('duckduckgo.com/l/')),
    false,
    'redirect wrapper must not leak into result URLs',
  )
})

void test('aggregate backend de-duplicates URLs, labels sources and caps total', async () => {
  const alpha: SearchBackend = {
    name: 'alpha',
    async search() {
      return [
        result('https://example.com/a', 'alpha a'),
        result('https://example.com/shared', 'alpha shared'),
      ]
    },
  }
  const beta: SearchBackend = {
    name: 'beta',
    async search() {
      return [
        result('https://example.com/shared', 'beta shared'),
        result('https://example.com/b', 'beta b'),
      ]
    },
  }
  const aggregate = createAggregateBackend([alpha, beta])

  const results = await aggregate.search(
    { query: 'x', limit: 5 },
    { signal: new AbortController().signal },
  )
  assert.deepEqual(
    results.map((entry) => entry.url),
    [
      'https://example.com/a',
      'https://example.com/shared',
      'https://example.com/b',
    ],
  )
  assert.deepEqual(
    results.map((entry) => entry.source),
    ['alpha', 'alpha', 'beta'],
  )
  assert.equal(results[1]?.title, 'alpha shared')
  assert.deepEqual(aggregate.lastErrors(), [])

  const capped = await aggregate.search(
    { query: 'x', limit: 2 },
    { signal: new AbortController().signal },
  )
  assert.equal(capped.length, 2)
})

void test('aggregate backend keeps working when one backend throws', async () => {
  const failing: SearchBackend = {
    name: 'bad',
    async search() {
      throw new Error('source down')
    },
  }
  const good: SearchBackend = {
    name: 'good',
    async search() {
      return [result('https://example.com/ok', 'good result')]
    },
  }
  const aggregate = createAggregateBackend([failing, good])

  const results = await aggregate.search(
    { query: 'x', limit: 5 },
    { signal: new AbortController().signal },
  )
  assert.equal(results.length, 1)
  assert.equal(results[0]?.source, 'good')
  assert.deepEqual(aggregate.lastErrors(), [
    { backend: 'bad', message: 'source down' },
  ])
})

void test('360 Search parser extracts real URLs and target snippets', () => {
  const results = parseSo360SearchResponse(
    readFileSync(SO360_FIXTURE_PATH, 'utf8'),
  )

  assert.equal(results.length, 5)
  assert.equal(
    results[0]?.url,
    'https://d.lingnan.edu.cn/jwc/info/3055/10616.htm',
  )
  assert.match(results[0]?.title ?? '', /专业负责人/)
  assert.match(results[0]?.snippet ?? '', /周生彬/)
  assert.match(results[1]?.title ?? '', /岭南师范学院/)
  assert.equal(
    results.some((entry) => entry.url.includes('so.com/link')),
    false,
    'redirect wrapper must not leak into result URLs',
  )
})

void test('aggregate stops a timed-out backend and keeps the fast one', async () => {
  const slow: SearchBackend = {
    name: 'slow',
    async search() {
      return new Promise<readonly SearchResult[]>((resolve) => {
        setTimeout(() => resolve([result('https://slow.example/x')]), 500)
      })
    },
  }
  const fast: SearchBackend = {
    name: 'fast',
    async search() {
      return [result('https://fast.example/y')]
    },
  }
  const aggregate = createAggregateBackend([slow, fast], {
    backendTimeoutMs: 10,
  })
  const started = Date.now()
  const results = await aggregate.search(
    { query: 'x', limit: 5 },
    { signal: new AbortController().signal },
  )
  const elapsed = Date.now() - started

  assert.equal(results.length, 1)
  assert.equal(results[0]?.source, 'fast')
  assert.match(aggregate.lastErrors()[0]?.message ?? '', /timed out after 10ms/)
  assert.ok(elapsed < 250, `timed-out backend should not block: ${elapsed}ms`)
})

void test('Tavily parser maps content/answer/raw_content, truncates and de-duplicates', () => {
  const results = parseTavilySearchResponse(
    readFileSync(TAVILY_FIXTURE_PATH, 'utf8'),
  )

  assert.equal(results.length, 3)
  const answer = results[0]
  assert.equal(answer?.source, 'tavily-answer')
  assert.equal(answer?.url, 'tavily://answer')
  assert.match(answer?.title ?? '', /仅供参考/)
  assert.match(answer?.snippet ?? '', /仅供参考，以原文为准/)
  assert.match(answer?.snippet ?? '', /No relevant information was found/)

  assert.equal(
    results[1]?.url,
    'https://d.lingnan.edu.cn/jwc/info/3055/10616.htm',
  )
  assert.equal(results[1]?.source, 'tavily')
  assert.match(results[1]?.snippet ?? '', /周生彬/)

  assert.equal(
    results[2]?.url,
    'http://newsnew.lingnan.edu.cn/info/1082/1181506.htm',
  )
  assert.equal(results[2]?.snippet.length, TAVILY_MAX_CONTENT_CHARS)
  assert.equal(
    results.some((entry) => entry.title.includes('重复 URL')),
    false,
  )

  const compact = parseTavilySearchResponse(
    readFileSync(TAVILY_FIXTURE_PATH, 'utf8'),
    { maxContentChars: 10, includeAnswer: false },
  )
  assert.equal(
    compact.some((entry) => entry.source === 'tavily-answer'),
    false,
  )
  assert.equal(compact[0]?.snippet.length, 10)
})

void test('missing Tavily key is recorded and the aggregate falls back', async () => {
  let fetched = false
  const missing = createTavilyBackend({
    apiKey: '',
    fetchImpl: async () => {
      fetched = true
      return new Response('{}')
    },
  })
  const fast: SearchBackend = {
    name: 'fast',
    async search() {
      return [result('https://fast.example/ok')]
    },
  }
  const aggregate = createAggregateBackend([missing, fast], {
    backendTimeoutMs: 100,
  })
  const results = await aggregate.search(
    { query: '周生彬 岭南师范学院', limit: 5 },
    { signal: new AbortController().signal },
  )

  assert.equal(fetched, false)
  assert.equal(results.length, 1)
  assert.equal(results[0]?.source, 'fast')
  assert.match(aggregate.lastErrors()[0]?.message ?? '', /API key is missing/)
})
