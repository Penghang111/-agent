/**
 * Offline Firecrawl tests: scrape markdown/images, truncation, API errors,
 * optional auth header and search result parsing. No network key required.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createFirecrawlClient,
  createFirecrawlSearchBackend,
  createFirecrawlTool,
  createFirecrawlWebfetchTool,
  parseFirecrawlScrapeResponse,
} from '../../../src/plugins/firecrawl'
import type { FirecrawlWebfetchOutput } from '../../../src/plugins/firecrawl'
import { createTestContext, runTool } from '../crawler/helpers'

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const SCRAPE_PAYLOAD = {
  success: true,
  data: {
    markdown: '# Page title\n\n第一段正文。\n\n第二段正文。',
    images: [
      'https://example.com/chart.png',
      'data:image/png;base64,AAAA',
      'https://example.com/chart.png',
    ],
    metadata: {
      title: '抓取页面',
      url: 'https://www.example.com/final',
      sourceURL: 'https://example.com/start',
      statusCode: 200,
    },
  },
}

void test('firecrawl webfetch returns full markdown, title, final URL and images', async () => {
  let capturedUrl = ''
  let capturedBody = ''
  const fakeFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input)
    capturedBody = String(init?.body ?? '')
    return jsonResponse(SCRAPE_PAYLOAD)
  }
  const tool = createFirecrawlWebfetchTool({ fetchImpl: fakeFetch })
  const output = await runTool<FirecrawlWebfetchOutput>(
    tool,
    { url: 'https://example.com/start' },
    createTestContext(),
  )
  assert.equal(capturedUrl, 'https://api.firecrawl.dev/v2/scrape')
  const body = JSON.parse(capturedBody) as Record<string, unknown>
  assert.equal(body['url'], 'https://example.com/start')
  assert.deepEqual(body['formats'], ['markdown', 'images'])
  assert.equal(output.url, 'https://www.example.com/final')
  assert.equal(output.title, '抓取页面')
  assert.match(output.text, /第一段正文/)
  assert.match(output.text, /第二段正文/)
  assert.equal(output.truncated, false)
  assert.deepEqual(output.images, [
    { url: 'https://example.com/chart.png' },
  ])
})

void test('firecrawl webfetch truncates markdown at maxChars', async () => {
  const tool = createFirecrawlWebfetchTool({
    fetchImpl: async () => jsonResponse(SCRAPE_PAYLOAD),
    maxChars: 5,
    maxCharsLimit: 10,
  })
  const output = await runTool<FirecrawlWebfetchOutput>(
    tool,
    { url: 'https://example.com/start', maxChars: 999 },
    createTestContext(),
  )
  assert.equal(output.text.length, 10)
  assert.equal(output.truncated, true)
})

void test('firecrawl scrape reports API errors and missing auth header stays keyless', async () => {
  let sawAuth = ''
  const failing: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers)
    sawAuth = headers.get('authorization') ?? ''
    return jsonResponse({ success: false, error: 'rate limited' }, 200)
  }
  const client = createFirecrawlClient({ fetchImpl: failing })
  await assert.rejects(
    client.scrape('https://example.com', new AbortController().signal),
    /rate limited/,
  )
  assert.equal(sawAuth, '')

  const keyed: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers)
    sawAuth = headers.get('authorization') ?? ''
    return jsonResponse(SCRAPE_PAYLOAD)
  }
  const keyedClient = createFirecrawlClient({
    apiKey: 'fc-test-key',
    fetchImpl: keyed,
  })
  await keyedClient.scrape('https://example.com', new AbortController().signal)
  assert.equal(sawAuth, 'Bearer fc-test-key')
})

void test('firecrawl search backend maps markdown results and caps snippets', async () => {
  const fakeFetch: typeof fetch = async () =>
    jsonResponse({
      success: true,
      data: {
        web: [
          {
            url: 'https://example.com/a',
            title: 'Result A',
            markdown: 'A'.repeat(100),
            description: 'desc A',
          },
          {
            url: 'https://example.com/b',
            title: 'Result B',
            markdown: '',
            description: 'desc B',
          },
        ],
      },
    })
  const backend = createFirecrawlSearchBackend({
    fetchImpl: fakeFetch,
    maxContentChars: 20,
  })
  const results = await backend.search(
    { query: 'test', limit: 2 },
    { signal: new AbortController().signal },
  )
  assert.equal(backend.name, 'firecrawl')
  assert.equal(results.length, 2)
  assert.equal(results[0]?.url, 'https://example.com/a')
  assert.equal(results[0]?.snippet, 'A'.repeat(20))
  assert.equal(results[0]?.source, 'firecrawl')
  assert.equal(results[1]?.snippet, 'desc B')
})

void test('firecrawl webfetch strips inline images and keeps page tail when truncated', async () => {
  const longMarkdown =
    'HEAD-MARKER\n\n![noise](https://example.com/noise.png)\n' +
    'x'.repeat(3000) +
    '\nTAIL-MARKER'
  const tool = createFirecrawlWebfetchTool({
    fetchImpl: async () =>
      jsonResponse({
        success: true,
        data: {
          markdown: longMarkdown,
          images: ['https://example.com/real.png'],
          metadata: { title: 'Long', url: 'https://example.com/long' },
        },
      }),
    maxChars: 1200,
    maxCharsLimit: 2000,
  })
  const output = await runTool<FirecrawlWebfetchOutput>(
    tool,
    { url: 'https://example.com/long', maxChars: 1200 },
    createTestContext(),
  )
  assert.equal(output.text.includes('![noise]'), false)
  assert.match(output.text, /HEAD-MARKER/)
  assert.match(output.text, /TAIL-MARKER/)
  assert.match(output.text, /中间内容已省略/)
  assert.equal(output.text.length <= 1200, true)
  assert.equal(output.truncated, true)
})

void test('firecrawl webfetch enriches YouTube channel pages with Popular videos', async () => {
  const requested: string[] = []
  const client = {
    async scrape(url: string) {
      requested.push(url)
      if (url === 'https://www.youtube.com/@demo') {
        return {
          url,
          title: 'Demo Channel',
          markdown:
            '## [Popular videos](https://www.youtube.com/@demo/videos?sort=p)\n\n' +
            '### [Most Viewed Video](https://youtu.be/top)\n\n9.9M3y ago\n\n' +
            '## About\n\ntext',
          images: [],
        }
      }
      return {
        url,
        title: 'Demo Channel',
        markdown: '### [Latest video](https://youtu.be/latest)\n\n1K1h ago',
        images: [],
      }
    },
    async search() {
      return []
    },
  }
  const tool = createFirecrawlWebfetchTool({ client, maxChars: 2000 })
  const output = await runTool<FirecrawlWebfetchOutput>(
    tool,
    { url: 'https://www.youtube.com/@demo/videos', maxChars: 2000 },
    createTestContext(),
  )
  assert.deepEqual(requested.slice(0, 2), [
    'https://www.youtube.com/@demo/videos',
    'https://www.youtube.com/@demo',
  ])
  assert.equal(output.url, 'https://www.youtube.com/@demo')
  assert.match(output.text, /Popular videos/)
  assert.match(output.text, /Most Viewed Video/)
  assert.match(output.text, /9\.9M/)
})

void test('firecrawl webfetch filters decorative avatar/emoji images', async () => {
  const tool = createFirecrawlWebfetchTool({
    fetchImpl: async () =>
      jsonResponse({
        success: true,
        data: {
          markdown: 'post text',
          images: [
            'https://face.t.sinajs.cn/t4/emoji.png',
            'https://tvax3.sinaimg.cn/crop.0.0.1023.1023.1024/avatar.jpg',
            'https://wx4.sinaimg.cn/large/content.jpg',
            'https://n.sinaimg.cn/default/icon.png',
          ],
          metadata: { title: 'Post', url: 'https://example.com/post' },
        },
      }),
  })
  const output = await runTool<FirecrawlWebfetchOutput>(
    tool,
    { url: 'https://example.com/post' },
    createTestContext(),
  )
  assert.deepEqual(output.images, [
    { url: 'https://wx4.sinaimg.cn/large/content.jpg' },
  ])
})

void test('firecrawl client retries a 429 response after retry-after', async () => {
  let calls = 0
  const fakeFetch: typeof fetch = async () => {
    calls += 1
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'rate limited',
          retry_after_seconds: 0,
        }),
        {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '0' },
        },
      )
    }
    return jsonResponse(SCRAPE_PAYLOAD)
  }
  const client = createFirecrawlClient({ fetchImpl: fakeFetch })
  const page = await client.scrape(
    'https://example.com/start',
    new AbortController().signal,
  )
  assert.equal(calls, 2)
  assert.match(page.markdown, /第一段正文/)
})

void test('parseFirecrawlScrapeResponse rejects unexpected payloads', () => {
  assert.throws(
    () => parseFirecrawlScrapeResponse({ success: true, data: {} }, 'https://example.com'),
    /unexpected response shape/,
  )
  assert.throws(
    () => parseFirecrawlScrapeResponse({ success: false, error: 'nope' }, 'https://example.com'),
    /nope/,
  )
})

void test('explicit firecrawl tool searches with full markdown results', async () => {
  let capturedUrl = ''
  let capturedBody = ''
  const fakeFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input)
    capturedBody = String(init?.body ?? '')
    return jsonResponse({
      success: true,
      data: {
        web: [
          {
            url: 'https://example.com/a',
            title: 'Result A',
            markdown: 'FULL-MARKDOWN'.repeat(30),
            description: 'desc A',
          },
        ],
      },
    })
  }
  const tool = createFirecrawlTool({ fetchImpl: fakeFetch })
  const output = await runTool<Record<string, unknown>>(
    tool,
    { action: 'search', query: 'alpha beta', limit: 1, maxChars: 80 },
    createTestContext(),
  )
  assert.equal(tool.name, 'firecrawl')
  assert.equal(capturedUrl, 'https://api.firecrawl.dev/v2/search')
  const body = JSON.parse(capturedBody) as Record<string, unknown>
  assert.equal(body['query'], 'alpha beta')
  assert.equal(body['limit'], 1)
  assert.equal(output['provider'], 'firecrawl')
  assert.equal(output['action'], 'search')
  const results = output['results'] as { text: string; truncated: boolean }[]
  assert.equal(results.length, 1)
  assert.equal(results[0]?.text.length, 80)
  assert.equal(results[0]?.truncated, true)
})

void test('explicit firecrawl tool scrapes with progressive offset chunks', async () => {
  const markdown = '# Title\n\n' + Array.from({ length: 40 }, (_, i) => `line${i + 1}`).join('\n')
  const fakeFetch: typeof fetch = async () =>
    jsonResponse({
      success: true,
      data: {
        markdown,
        images: ['https://example.com/chart.png'],
        metadata: { title: 'Long page', url: 'https://example.com/long' },
      },
    })
  const tool = createFirecrawlTool({ fetchImpl: fakeFetch })
  const first = await runTool<Record<string, unknown>>(
    tool,
    { action: 'scrape', url: 'https://example.com/long', maxChars: 30 },
    createTestContext(),
  )
  assert.equal(first['provider'], 'firecrawl')
  assert.equal(first['action'], 'scrape')
  assert.equal(typeof first['totalChars'], 'number')
  assert.equal(first['offset'], 0)
  assert.equal((first['text'] as string).length, 30)
  assert.equal(typeof first['nextOffset'], 'number')
  assert.equal(Array.isArray(first['links']), true)
  assert.equal(Array.isArray(first['headings']), true)
  assert.equal(first['truncated'], true)

  const second = await runTool<Record<string, unknown>>(
    tool,
    {
      action: 'scrape',
      url: 'https://example.com/long',
      maxChars: 30,
      offset: first['nextOffset'],
    },
    createTestContext(),
  )
  assert.equal(second['offset'], first['nextOffset'])
  assert.notEqual(second['text'], first['text'])
})

void test('explicit firecrawl tool validates missing query/url', async () => {
  const tool = createFirecrawlTool({
    fetchImpl: async () => jsonResponse({ success: false, error: 'should not call' }),
  })
  await assert.rejects(
    runTool(tool, { action: 'search' }, createTestContext()),
    /requires a non-empty query/,
  )
  await assert.rejects(
    runTool(tool, { action: 'scrape' }, createTestContext()),
    /requires a non-empty url/,
  )
})

void test('firecrawl webfetch rejects HTTP 4xx metadata as an error', async () => {
  const tool = createFirecrawlWebfetchTool({
    fetchImpl: async () =>
      jsonResponse({
        success: true,
        data: {
          markdown: '# 404 Not Found\n\nnginx',
          images: [],
          metadata: { statusCode: 404, url: 'https://example.com/missing' },
        },
      }),
  })
  await assert.rejects(
    runTool(tool, { url: 'https://example.com/missing' }, createTestContext()),
    /HTTP 404/,
  )
})

void test('firecrawl webfetch strips leading navigation chrome before content', async () => {
  const markdown =
    '![](https://example.com/logo.png)\n\n' +
    '- [首页](https://example.com/)\n- [新闻](https://example.com/news/)\n- [公开](https://example.com/gk/)\n\n' +
    '# 第七次全国人口普查公报\n\n' +
    '根据普查结果，全国人口为 1411778724 人。' +
    '这是一段足够长的正文内容，用来确认导航前缀被清理而正文保留。'
  const tool = createFirecrawlWebfetchTool({
    fetchImpl: async () =>
      jsonResponse({
        success: true,
        data: {
          markdown,
          images: [],
          metadata: { statusCode: 200, url: 'https://example.com/stats' },
        },
      }),
  })
  const output = await runTool<FirecrawlWebfetchOutput>(
    tool,
    { url: 'https://example.com/stats' },
    createTestContext(),
  )
  assert.equal(output.text.startsWith('# 第七次全国人口普查公报'), true)
  assert.equal(output.text.includes('[首页]'), false)
  assert.equal(output.text.includes('根据普查结果'), true)
})
