/**
 * Offline tests for the Tavily /extract page fallback.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createTavilyPageExtractor,
  parseTavilyExtractPayload,
} from '../../../src/plugins/webfetch'

void test('Tavily extract payload strips markdown images and filters decoration', () => {
  const page = parseTavilyExtractPayload(
    {
      results: [
        {
          url: 'https://m.weibo.cn/detail/5371368045548039',
          title: '微博',
          raw_content:
            '# 微博正文\n\n![Image 3](https://wx1.sinaimg.cn/orj360/content.jpg)\n\n正文内容' +
            'x'.repeat(100) +
            '\n![avatar](https://tvax3.sinaimg.cn/crop.0.0.1023.1023.1024/a.jpg)',
          images: ['https://face.t.sinajs.cn/emoji.png'],
        },
      ],
    },
    'https://m.weibo.cn/detail/5371368045548039',
    500,
    16,
  )
  assert.equal(page.title, '微博')
  assert.match(page.text, /正文内容/)
  assert.equal(page.text.includes('![Image'), false)
  assert.deepEqual(page.images, [
    { url: 'https://wx1.sinaimg.cn/orj360/content.jpg' },
  ])
})

void test('Tavily page extractor calls /extract and reports failed results', async () => {
  let body = ''
  let sawUrl = ''
  const extractor = createTavilyPageExtractor({
    apiKey: 'tvly-test',
    fetchImpl: async (input, init) => {
      sawUrl = String(input)
      body = String(init?.body ?? '')
      return new Response(
        JSON.stringify({
          results: [
            {
              url: 'https://v.douyin.com/eUfHfRV',
              title: '密子君的抖音 - 抖音',
              raw_content: 'IP属地：四川\n',
              images: [],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
  })
  const page = await extractor(
    'https://v.douyin.com/eUfHfRV',
    2000,
    new AbortController().signal,
  )
  assert.equal(sawUrl, 'https://api.tavily.com/extract')
  assert.match(body, /v\.douyin\.com/)
  assert.match(page.text, /四川/)
  assert.equal(page.title, '密子君的抖音 - 抖音')

  const failing = createTavilyPageExtractor({
    apiKey: 'tvly-test',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          results: [],
          failed_results: [{ url: 'https://x.test', error: 'Failed to fetch url' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  })
  await assert.rejects(
    failing('https://x.test', 1000, new AbortController().signal),
    /Failed to fetch url/,
  )
})
