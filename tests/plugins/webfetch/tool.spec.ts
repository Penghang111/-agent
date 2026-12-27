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
  extractMarkdownLinks,
  extractPageImages,
  extractTextHeadings,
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

void test('webfetch returns bounded absolute image URLs for visual follow-up', async () => {
  const html =
    '<html><body><p>正文</p>' +
    '<img src="../images/chart.png" alt="Accuracy chart">' +
    '<img data-src="https://cdn.example.com/lazy.png">' +
    '<img srcset="https://cdn.example.com/a.png 1x, https://cdn.example.com/b.png 2x">' +
    '<img src="data:image/png;base64,AAAA">' +
    '<img src="javascript:alert(1)">' +
    '<img src="../images/chart.png">' +
    '</body></html>'
  const tool = createWebfetchTool({
    fetchImpl: fakeFetch(html),
  })
  const output = await runTool<WebfetchOutput>(
    tool,
    { url: 'https://example.com/posts/article.html' },
    createTestContext(),
  )
  assert.deepEqual(output.images, [
    {
      url: 'https://example.com/images/chart.png',
      alt: 'Accuracy chart',
    },
    { url: 'https://cdn.example.com/lazy.png' },
    { url: 'https://cdn.example.com/a.png' },
  ])
  assert.deepEqual(
    extractPageImages(html, 'https://example.com/posts/article.html', 1),
    [{ url: 'https://example.com/images/chart.png', alt: 'Accuracy chart' }],
  )
})

void test('webfetch drops class-based navigation boilerplate before content', async () => {
  const html =
    '<html><body>' +
    '<div class="header"><a href="/">首页</a><a href="/a">学院概况</a></div>' +
    '<div class="headerContent"><ul class="menu">' +
    '<li class="menu-item"><a href="/1">导航菜单一</a></li>' +
    '<li class="menu-item"><a href="/2">导航菜单二</a></li>' +
    '</ul></div>' +
    '<div class="content"><div class="news-list"><ul class="news_ul">' +
    '<li class="news_ul_li"><span class="title">正文通知一</span><span class="time">2024-09-30</span></li>' +
    '<li class="news_ul_li"><span class="title">正文通知二</span><span class="time">2024-09-27</span></li>' +
    '</ul></div></div>' +
    '<div class="footer">页脚链接</div>' +
    '</body></html>'
  const tool = createWebfetchTool({ fetchImpl: fakeFetch(html) })
  const output = await runTool<WebfetchOutput>(
    tool,
    { url: 'https://example.com/list.htm', maxChars: 1000 },
    createTestContext(),
  )
  assert.equal(output.text.includes('导航菜单一'), false)
  assert.equal(output.text.includes('页脚链接'), false)
  assert.match(output.text, /正文通知一/)
  assert.match(output.text, /2024-09-30/)
})

void test('webfetch exposes progressive offset chunks, headings and ranked links', async () => {
  const html =
    '<html><head><title>Progressive</title></head><body>' +
    '<h1>Main Heading</h1><p>' +
    'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(6) +
    '</p>' +
    '<a href="list33.htm">下一页</a>' +
    '<a href="UpDaTeS.php?tower=1">See full public log</a>' +
    '<a href="style.css">style</a>' +
    '<a href="https://example.com/detail/1">详情</a>' +
    '</body></html>'
  const tool = createWebfetchTool({
    fetchImpl: fakeFetch(html),
    maxChars: 50,
    maxCharsLimit: 100,
  })
  const first = await runTool<WebfetchOutput>(
    tool,
    { url: 'https://example.com/list/list32.htm', maxChars: 50 },
    createTestContext(),
  )
  assert.equal(first.totalChars !== undefined && first.totalChars > 50, true)
  assert.equal(first.offset, 0)
  assert.equal(first.nextOffset, first.text.length)
  assert.equal(first.truncated, true)
  assert.match(first.text, /Main Heading/)
  assert.equal(first.headings?.some((h) => h.text === 'Main Heading'), true)
  const linkUrls = (first.links ?? []).map((link) => link.url)
  assert.equal(linkUrls.includes('https://example.com/list/list33.htm'), true)
  assert.equal(linkUrls.includes('https://example.com/list/UpDaTeS.php?tower=1'), true)
  assert.equal(linkUrls.some((url) => url.endsWith('style.css')), false)

  const next = await runTool<WebfetchOutput>(
    tool,
    {
      url: 'https://example.com/list/list32.htm',
      maxChars: 50,
      offset: first.nextOffset,
    },
    createTestContext(),
  )
  assert.equal(next.offset, first.nextOffset)
  assert.equal(next.text.startsWith(first.text), false)
})

void test('markdown links and text headings are ranked and carry offsets', async () => {
  const markdown =
    '# Top\n\nText\n\n## Most Viewed\n\n' +
    '[see full log](https://example.com/updates.php?x=1)\n' +
    '[style](https://example.com/a.css)\n' +
    '[detail](https://example.com/detail/1)\n'
  const links = extractMarkdownLinks(markdown, 'https://example.com/page')
  const urls = links.map((link) => link.url)
  assert.equal(urls.some((url) => url.endsWith('updates.php?x=1')), true)
  assert.equal(urls.some((url) => url.endsWith('a.css')), false)
  const headings = extractTextHeadings(markdown)
  assert.deepEqual(
    headings.map((heading) => ({ level: heading.level, text: heading.text })),
    [
      { level: 1, text: 'Top' },
      { level: 2, text: 'Most Viewed' },
    ],
  )
  assert.equal(headings[1]?.offset !== undefined && headings[1].offset > 0, true)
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
  assert.equal(presetRegistry.has('web-fetch'), true)
  assert.equal(presetRegistry.has('web-search'), true)
  assert.equal(presetRegistry.has('fetch_page'), false)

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
