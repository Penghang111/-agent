/**
 * Offline `fetch_page` tests.
 *
 * A fake `fetch` is injected through plugin options, so these tests never touch
 * the network. They still exercise the real AbortController/timeout plumbing.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createFetchPageTool } from '../../../src/plugins/crawler'
import type { FetchPageOutput } from '../../../src/plugins/crawler'
import { createTestContext, runTool } from './helpers'

const URL_UNDER_TEST = 'https://example.com/catalog?page=1'

void test('fetch_page forwards url/headers and returns text response metadata', async () => {
  let capturedUrl = ''
  let capturedHeaders: unknown
  const fakeFetch: typeof fetch = async (input, init) => {
    capturedUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    capturedHeaders = init?.headers
    return new Response('<html><h1>Hello</h1></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  }

  const tool = createFetchPageTool({ fetchImpl: fakeFetch })
  const output = await runTool<FetchPageOutput>(tool, {
    url: URL_UNDER_TEST,
    headers: { 'User-Agent': 'crawler-test/1.0', Accept: 'text/html' },
  })

  assert.equal(capturedUrl, URL_UNDER_TEST)
  assert.deepEqual(capturedHeaders, {
    'User-Agent': 'crawler-test/1.0',
    Accept: 'text/html',
  })
  assert.equal(output.url, URL_UNDER_TEST)
  assert.equal(output.finalUrl, URL_UNDER_TEST)
  assert.equal(output.status, 200)
  assert.equal(output.ok, true)
  assert.equal(output.contentType, 'text/html; charset=utf-8')
  assert.equal(output.body, '<html><h1>Hello</h1></html>')
  assert.equal(output.bytes, Buffer.byteLength(output.body, 'utf8'))
  assert.equal(output.truncated, false)
  assert.equal(output.timeoutMs, 30_000)
})

void test('fetch_page upgrades HTTPS-to-HTTP redirects back to HTTPS', async () => {
  const calls: string[] = []
  const fakeFetch: typeof fetch = async (input) => {
    const target =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    calls.push(target)
    if (calls.length === 1) {
      return new Response('', {
        status: 301,
        headers: { location: 'http://example.com/final' },
      })
    }
    return new Response('final body', {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    })
  }
  const tool = createFetchPageTool({ fetchImpl: fakeFetch })
  const output = await runTool<FetchPageOutput>(
    tool,
    { url: 'https://example.com/start' },
    createTestContext(),
  )
  assert.deepEqual(calls, [
    'https://example.com/start',
    'https://example.com/final',
  ])
  assert.equal(output.finalUrl, 'https://example.com/final')
  assert.equal(output.body, 'final body')
})

void test('fetch_page caps the body at maxResponseBytes', async () => {
  const fakeFetch: typeof fetch = async () =>
    new Response('abcdefghij', {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    })

  const tool = createFetchPageTool({
    fetchImpl: fakeFetch,
    maxResponseBytes: 5,
  })
  const output = await runTool<FetchPageOutput>(tool, {
    url: 'https://example.com/big',
  })

  assert.equal(output.body, 'abcde')
  assert.equal(output.bytes, 5)
  assert.equal(output.truncated, true)
})

void test('fetch_page timeout aborts the injected fetch', async () => {
  const fakeFetch: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (signal === undefined || signal === null) {
        reject(new Error('fetch_page did not forward a signal'))
        return
      }
      signal.addEventListener(
        'abort',
        () => reject(signal.reason),
        { once: true },
      )
    })

  const tool = createFetchPageTool({
    fetchImpl: fakeFetch,
    defaultTimeoutMs: 20,
  })

  await assert.rejects(
    runTool(tool, { url: 'https://example.com/slow' }),
    /fetch_page timed out after 20ms/,
  )
})

void test('fetch_page forwards ctx.signal so cancel() aborts the request', async () => {
  const fakeFetch: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (signal === undefined || signal === null) {
        reject(new Error('fetch_page did not forward a signal'))
        return
      }
      signal.addEventListener(
        'abort',
        () => reject(signal.reason),
        { once: true },
      )
    })

  const tool = createFetchPageTool({ fetchImpl: fakeFetch })
  const controller = new AbortController()
  const pending = runTool<FetchPageOutput>(
    tool,
    { url: 'https://example.com/slow' },
    createTestContext(controller.signal),
  )

  setTimeout(() => {
    controller.abort(new Error('cancel requested'))
  }, 10)

  await assert.rejects(pending, /cancel requested/)
})

void test('fetch_page rejects invalid input before any I/O', async () => {
  let called = false
  const fakeFetch: typeof fetch = async () => {
    called = true
    return new Response('unexpected')
  }
  const tool = createFetchPageTool({ fetchImpl: fakeFetch })

  await assert.rejects(
    runTool(tool, { url: '' }),
    /non-empty "url"/,
  )
  await assert.rejects(
    runTool(tool, { url: 'ftp://example.com/file' }),
    /only supports http\(s\)/,
  )
  await assert.rejects(
    runTool(tool, { url: 'https://example.com', headers: { 'X-Test': 1 } }),
    /must be a string/,
  )
  await assert.rejects(
    runTool(tool, { url: 'https://example.com', timeout: 0 }),
    /at least 1 millisecond/,
  )

  const preAborted = new AbortController()
  preAborted.abort(new Error('already cancelled'))
  await assert.rejects(
    runTool(
      tool,
      { url: 'https://example.com' },
      createTestContext(preAborted.signal),
    ),
    /already cancelled/,
  )

  assert.equal(called, false)
})
