/**
 * Offline webfetch tests: HTML extraction, truncation, protocol validation and
 * a websearch → webfetch chain through the real agent loop. No network/key.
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
} from '../../../src/index'
import type { LlmRequest, ScriptedTurn } from '../../../src/index'
import {
  createWebfetchPlugin,
  createWebfetchTool,
} from '../../../src/plugins/webfetch'
import type { WebfetchOutput } from '../../../src/plugins/webfetch'
import { createWebsearchPlugin } from '../../../src/plugins/websearch'
import type { SearchBackend } from '../../../src/plugins/websearch'
import { getPreset } from '../../../src/app/presets'
import {
  assertClosedBoundaries,
  createTestContext,
  isRecord,
  latestToolPayload,
  runTool,
} from '../crawler/helpers'

const FIXTURE_PATH = join(__dirname, '../../../fixtures/webfetch/sample.html')
const SAMPLE_HTML = readFileSync(FIXTURE_PATH, 'utf8')

function fakeFetch(
  body: string = SAMPLE_HTML,
  contentType = 'text/html; charset=utf-8',
): typeof fetch {
  return async () =>
    new Response(body, {
      status: 200,
      headers: { 'content-type': contentType },
    })
}

void test('webfetch extracts readable text and removes non-content blocks', async () => {
  const tool = createWebfetchTool({ fetchImpl: fakeFetch() })
  const output = await runTool<WebfetchOutput>(
    tool,
    { url: 'https://example.com/article' },
    createTestContext(),
  )

  assert.equal(output.title, '噜噜测试页 & 正文提取')
  assert.equal(output.url, 'https://example.com/article')
  assert.match(output.text, /噜噜的文章标题/)
  assert.match(output.text, /第一段正文/)
  assert.match(output.text, /第二段正文/)
  assert.match(output.text, /嵌套 div 里的正文/)
  assert.match(output.text, /行内 span 文本/)
  assert.equal(output.text.includes('站点头部'), false)
  assert.equal(output.text.includes('导航菜单'), false)
  assert.equal(output.text.includes('侧栏'), false)
  assert.equal(output.text.includes('页脚'), false)
  assert.equal(output.text.includes('script-should-not-appear'), false)
  assert.equal(output.text.includes('after-body-script'), false)
  assert.equal(output.text.includes('<'), false)
  assert.equal(output.truncated, false)
})

void test('webfetch truncates at maxChars and clamps to the configured limit', async () => {
  const tool = createWebfetchTool({
    fetchImpl: fakeFetch(),
    maxChars: 40,
    maxCharsLimit: 100,
  })
  const output = await runTool<WebfetchOutput>(
    tool,
    { url: 'https://example.com/article', maxChars: 9999 },
    createTestContext(),
  )
  assert.equal(output.text.length, 100)
  assert.equal(output.truncated, true)

  const tiny = createWebfetchTool({
    fetchImpl: fakeFetch(),
    maxChars: 10,
    maxCharsLimit: 20,
  })
  const tinyOutput = await runTool<WebfetchOutput>(
    tiny,
    { url: 'https://example.com/article' },
    createTestContext(),
  )
  assert.equal(tinyOutput.text.length, 10)
  assert.equal(tinyOutput.truncated, true)
})

void test('webfetch rejects non-http(s) protocols without crashing', async () => {
  const tool = createWebfetchTool({ fetchImpl: fakeFetch() })
  await assert.rejects(
    tool.execute({ url: 'file:///etc/passwd' }, createTestContext()),
    /http/i,
  )
})

void test('websearch URL feeds webfetch through the real agent loop', async () => {
  const backend: SearchBackend = {
    name: 'fixture',
    async search() {
      return [
        {
          title: '噜噜的文章',
          url: 'https://example.com/article',
          snippet: '示例摘要',
        },
      ]
    },
  }

  const presetRegistry = createToolRegistry()
  for (const factory of getPreset('default').tools) {
    factory().register(presetRegistry)
  }
  assert.equal(presetRegistry.has('webfetch'), true)

  const registry = createToolRegistry()
  createWebsearchPlugin({ backend }).register(registry)
  createWebfetchPlugin({
    fetchImpl: fakeFetch(),
    maxChars: 500,
  }).register(registry)

  const llm = createLlmRuntime([
    createScriptedLlmAdapter(
      'webfetch-e2e',
      (request: LlmRequest, index: number): ScriptedTurn => {
        if (index === 0) {
          return {
            text: '先搜索。',
            toolCalls: [
              {
                id: 'call_search',
                name: 'websearch',
                arguments: JSON.stringify({ query: 'TypeScript' }),
              },
            ],
            finishReason: 'tool-call',
          }
        }

        if (index === 1) {
          const search = latestToolPayload(request)
          const results = search['results']
          assert.ok(Array.isArray(results))
          const first = results[0]
          assert.ok(isRecord(first) && typeof first['url'] === 'string')
          return {
            text: '打开搜索结果。',
            toolCalls: [
              {
                id: 'call_fetch',
                name: 'webfetch',
                arguments: JSON.stringify({
                  url: first['url'],
                  maxChars: 500,
                }),
              },
            ],
            finishReason: 'tool-call',
          }
        }

        const page = latestToolPayload(request)
        const title = page['title']
        const text = page['text']
        assert.equal(typeof title, 'string')
        assert.equal(typeof text, 'string')
        return {
          text: `已读取 ${String(title)}：${String(text).slice(0, 40)}`,
          finishReason: 'stop',
        }
      },
    ),
  ])

  const session = createSessionStore().create({
    title: 'webfetch e2e',
    cwd: process.cwd(),
  })
  const agent = createAgent({
    name: 'Webfetch E2E Agent',
    instructions: 'Search first, then fetch the result URL when body text is needed.',
    provider: 'webfetch-e2e',
    model: 'scripted',
    llm,
    scope: createScope('webfetch-e2e'),
    tools: registry,
    session,
    maxSteps: 6,
    cwd: process.cwd(),
  })

  const result = await agent.run('搜索 TypeScript，然后打开第一篇正文')
  assert.equal(result.status, 'completed')
  assert.match(result.response, /噜噜测试页 & 正文提取/)
  assert.match(result.response, /第一段正文/)

  const calls = session.events.filter((event) => event.type === 'tool/call')
  const results = session.events.filter((event) => event.type === 'tool/result')
  assert.deepEqual(
    calls.map((event) => (event.type === 'tool/call' ? event.data.name : '')),
    ['websearch', 'webfetch'],
  )
  assert.equal(results.length, 2)
  assertClosedBoundaries(session.events)
})
