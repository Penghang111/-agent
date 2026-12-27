/**
 * Offline deep_search tests. Both child tools are fakes; no network or files.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool } from '../../../src/core/tools'
import {
  createDeepSearchTool,
  MAX_DEEP_SEARCH_LIMIT,
} from '../../../src/plugins/deepsearch'
import type { DeepSearchOutput } from '../../../src/plugins/deepsearch'
import { createTestContext, runTool } from '../crawler/helpers'

interface Hit {
  readonly title: string
  readonly url: string
  readonly source?: string
}

function fakeWebsearch(hits: readonly Hit[], onCall?: (limit: number) => void) {
  return defineTool<{ query: string; limit?: number }, unknown>({
    name: 'websearch',
    description: 'fake websearch',
    async execute(input) {
      onCall?.(input.limit ?? 0)
      return {
        provider: 'fixture',
        results: hits.map((hit) => ({
          ...hit,
          snippet: `snippet ${hit.title}`,
        })),
      }
    },
  })
}

function fakeWebfetch(
  handler: (url: string, maxChars: number) => string,
  onCall?: (url: string, maxChars: number) => void,
) {
  return defineTool<{ url: string; maxChars?: number }, unknown>({
    name: 'webfetch',
    description: 'fake webfetch',
    async execute(input) {
      const maxChars = input.maxChars ?? 3000
      onCall?.(input.url, maxChars)
      return {
        url: input.url,
        title: `page ${input.url}`,
        text: handler(input.url, maxChars),
        truncated: false,
      }
    },
  })
}

void test('deep_search combines search hits and fetched body text', async () => {
  const hits: Hit[] = [
    {
      title: 'First',
      url: 'https://example.com/a',
      source: 'alpha',
    },
    { title: 'Second', url: 'https://example.com/b' },
  ]
  const tool = createDeepSearchTool({
    websearch: fakeWebsearch(hits),
    webfetch: fakeWebfetch((url) => `body:${url}`),
  })

  const output = await runTool<DeepSearchOutput>(
    tool,
    { query: 'TypeScript' },
    createTestContext(),
  )
  assert.equal(output.query, 'TypeScript')
  assert.equal(output.warnings.length, 0)
  assert.deepEqual(
    output.results.map((result) => result.url),
    ['https://example.com/a', 'https://example.com/b'],
  )
  assert.equal(output.results[0]?.title, 'First')
  assert.equal(output.results[0]?.text, 'body:https://example.com/a')
  assert.equal(output.results[0]?.source, 'alpha')
  assert.equal(output.results[0]?.truncated, false)
})

void test('deep_search can refetch Tavily hits through full-page webfetch', async () => {
  const hits: Hit[] = [
    {
      title: 'Tavily page',
      url: 'https://example.com/tavily',
      source: 'tavily',
    },
    {
      title: 'Tavily answer',
      url: 'tavily://answer',
      source: 'tavily-answer',
    },
  ]
  const fetched: string[] = []
  const tool = createDeepSearchTool({
    websearch: fakeWebsearch(hits),
    webfetch: fakeWebfetch(
      (url) => `full page:${url}`,
      (url) => fetched.push(url),
    ),
    allowPageFetch: true,
    fetchSearchResults: true,
    defaultLimit: 2,
  })
  const output = await runTool<DeepSearchOutput>(
    tool,
    { query: 'x' },
    createTestContext(),
  )
  assert.deepEqual(fetched, ['https://example.com/tavily'])
  assert.equal(output.results[0]?.text, 'full page:https://example.com/tavily')
  assert.equal(output.results[1]?.text, 'snippet Tavily answer')
})

void test('deep_search records a failed fetch and continues', async () => {
  const hits: Hit[] = [
    { title: 'Bad', url: 'https://bad.example/1' },
    { title: 'Good', url: 'https://good.example/2' },
  ]
  const tool = createDeepSearchTool({
    websearch: fakeWebsearch(hits),
    webfetch: fakeWebfetch((url) => {
      if (url.includes('bad.example')) throw new Error('boom')
      return 'good body'
    }),
  })

  const output = await runTool<DeepSearchOutput>(
    tool,
    { query: 'x' },
    createTestContext(),
  )
  assert.equal(output.results.length, 1)
  assert.equal(output.results[0]?.url, 'https://good.example/2')
  assert.equal(output.warnings.length, 1)
  assert.match(output.warnings[0] ?? '', /https:\/\/bad\.example\/1: boom/)
})

void test('deep_search enforces per-result and total character caps', async () => {
  const hits: Hit[] = [
    { title: 'A', url: 'https://example.com/a' },
    { title: 'B', url: 'https://example.com/b' },
    { title: 'C', url: 'https://example.com/c' },
  ]
  const calls: string[] = []
  const tool = createDeepSearchTool({
    websearch: fakeWebsearch(hits),
    webfetch: fakeWebfetch(
      (_url, maxChars) => 'x'.repeat(maxChars),
      (url) => calls.push(url),
    ),
    defaultLimit: 3,
    defaultPerResultChars: 10,
    defaultMaxTotalChars: 15,
  })

  const output = await runTool<DeepSearchOutput>(
    tool,
    { query: 'x' },
    createTestContext(),
  )
  assert.equal(output.results.length, 2)
  assert.equal(output.results[0]?.text.length, 10)
  assert.equal(output.results[1]?.text.length, 5)
  assert.equal(output.results[1]?.truncated, true)
  assert.equal(
    output.results.reduce((sum, result) => sum + result.text.length, 0),
    15,
  )
  assert.deepEqual(calls, ['https://example.com/a', 'https://example.com/b'])
})

void test('deep_search clamps limit to the hard maximum', async () => {
  let requested = -1
  const tool = createDeepSearchTool({
    websearch: fakeWebsearch([], (limit) => {
      requested = limit
    }),
    webfetch: fakeWebfetch(() => ''),
  })

  const output = await runTool<DeepSearchOutput>(
    tool,
    { query: 'x', limit: 99 },
    createTestContext(),
  )
  assert.equal(output.results.length, 0)
  assert.equal(requested, MAX_DEEP_SEARCH_LIMIT)
})

void test('deep_search stops when ctx.signal is already aborted', async () => {
  let called = false
  const tool = createDeepSearchTool({
    websearch: fakeWebsearch([], () => {
      called = true
    }),
    webfetch: fakeWebfetch(() => ''),
  })
  const controller = new AbortController()
  controller.abort(new Error('stop before search'))

  await assert.rejects(
    tool.execute({ query: 'x' }, createTestContext(controller.signal)),
    /stop before search/,
  )
  assert.equal(called, false)
})

void test('deep_search fetches concurrently, preserves order and caps concurrency', async () => {
  const hits: Hit[] = Array.from({ length: 5 }, (_, index) => ({
    title: `hit ${index}`,
    url: `https://example.com/${index}`,
  }))
  let active = 0
  let maxActive = 0
  const calls: string[] = []
  const webfetch = defineTool<
    { url: string; maxChars?: number },
    unknown
  >({
    name: 'webfetch',
    description: 'slow fake webfetch',
    async execute(input) {
      active += 1
      maxActive = Math.max(maxActive, active)
      calls.push(input.url)
      await new Promise((resolve) => setTimeout(resolve, 30))
      active -= 1
      return {
        url: input.url,
        title: 't',
        text: 'x'.repeat(50),
        truncated: false,
      }
    },
  })
  const tool = createDeepSearchTool({
    websearch: fakeWebsearch(hits),
    webfetch,
    defaultLimit: 5,
    defaultPerResultChars: 100,
    defaultMaxTotalChars: 10000,
  })

  const started = Date.now()
  const output = await runTool<DeepSearchOutput>(
    tool,
    { query: 'x' },
    createTestContext(),
  )
  const elapsed = Date.now() - started

  assert.deepEqual(
    output.results.map((result) => result.url),
    hits.map((hit) => hit.url),
  )
  assert.deepEqual(calls, hits.map((hit) => hit.url))
  assert.ok(maxActive >= 2, `expected concurrency, saw ${maxActive}`)
  assert.ok(maxActive <= 3, `concurrency exceeded 3: ${maxActive}`)
  assert.ok(elapsed < 140, `expected faster than serial 5x30ms, got ${elapsed}ms`)
})

void test('Tavily content is used directly; non-Tavily results still fetch', async () => {
  const hits = [
    {
      title: 'Tavily result',
      url: 'https://tavily.example/page',
      source: 'tavily',
      snippet: 'pre-extracted Tavily body',
    },
    {
      title: '360 result',
      url: 'https://so.example/page',
      source: 'so360',
      snippet: 'search snippet only',
    },
  ]
  const websearch = defineTool<
    { query: string; limit?: number },
    unknown
  >({
    name: 'websearch',
    description: 'fake websearch with sources',
    async execute() {
      return { provider: 'fixture', results: hits }
    },
  })
  const calls: string[] = []
  const webfetch = defineTool<
    { url: string; maxChars?: number },
    unknown
  >({
    name: 'webfetch',
    description: 'fake webfetch',
    async execute(input) {
      calls.push(input.url)
      return {
        url: input.url,
        title: 'fetched',
        text: 'fetched body',
        truncated: false,
      }
    },
  })
  const tool = createDeepSearchTool({ websearch, webfetch })

  const output = await runTool<DeepSearchOutput>(
    tool,
    { query: 'x', limit: 2 },
    createTestContext(),
  )

  assert.deepEqual(calls, ['https://so.example/page'])
  assert.equal(output.results[0]?.source, 'tavily')
  assert.equal(output.results[0]?.text, 'pre-extracted Tavily body')
  assert.equal(output.results[1]?.source, 'so360')
  assert.equal(output.results[1]?.text, 'fetched body')
})
