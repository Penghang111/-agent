/**
 * `fetch_page` tool — one HTTP GET, body returned as text.
 *
 * Network I/O lives in the tool but stays injectable (`fetchImpl`) so tests run
 * offline. The turn cancellation signal and the tool timeout are combined into
 * one `AbortController`, so `cancel()` aborts an in-flight request.
 */

import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { errorMessage, throwIfAborted } from '../../utils'

export const FETCH_PAGE_TOOL_NAME = 'fetch_page'
export const DEFAULT_FETCH_TIMEOUT_MS = 30_000
export const MAX_FETCH_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_RESPONSE_BYTES = 2_000_000

export const FETCH_PAGE_DESCRIPTION =
  'Fetch one absolute http(s) URL with GET and return the response body as ' +
  'text. Use it only for public pages; it does not execute JavaScript, keep ' +
  'cookies, send credentials, or bypass authentication/anti-bot measures. ' +
  '`headers` is a flat string-to-string map of extra request headers. ' +
  '`timeout` is milliseconds (default 30000, capped at 120000); the timeout ' +
  'and the turn cancellation signal are forwarded to the request, so ' +
  'cancel() aborts it. Redirects are followed. The body is capped by the ' +
  'host-configured byte limit; `truncated` reports whether it was cut. ' +
  'Returns { url, finalUrl, status, ok, contentType, body, bytes, truncated, ' +
  'timeoutMs }. It does not parse HTML — pass `body` to parse_html.'

const MAX_HEADER_COUNT = 64
const MAX_HEADER_VALUE_LENGTH = 8_192

export interface FetchPageInput {
  readonly url: string
  readonly headers?: Readonly<Record<string, string>>
  readonly timeout?: number
}

export interface FetchPageOutput {
  /** Requested URL. */
  readonly url: string
  /** URL after redirects (falls back to the requested URL). */
  readonly finalUrl: string
  readonly status: number
  readonly ok: boolean
  readonly contentType: string | null
  /** Response body decoded as UTF-8 text, capped by `maxResponseBytes`. */
  readonly body: string
  /** Bytes kept in `body`. */
  readonly bytes: number
  readonly truncated: boolean
  readonly timeoutMs: number
}

export interface FetchPageOptions {
  /** Defaults to the global `fetch`; injectable for offline tests. */
  readonly fetchImpl?: typeof fetch
  readonly defaultTimeoutMs?: number
  readonly maxTimeoutMs?: number
  readonly maxResponseBytes?: number
}

/** Create the `fetch_page` tool. */
export function createFetchPageTool(
  options: FetchPageOptions = {},
): ToolDefinition {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch_page requires a fetch implementation')
  }
  const maxTimeoutMs = positiveInteger(
    options.maxTimeoutMs ?? MAX_FETCH_TIMEOUT_MS,
    'maxTimeoutMs',
  )
  const defaultTimeoutMs = clampTimeout(
    options.defaultTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
    maxTimeoutMs,
  )
  const maxResponseBytes = positiveInteger(
    options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
    'maxResponseBytes',
  )

  return defineTool<FetchPageInput, FetchPageOutput>({
    name: FETCH_PAGE_TOOL_NAME,
    description: FETCH_PAGE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Absolute http(s) URL to fetch.',
        },
        headers: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Extra request headers as a flat string map.',
        },
        timeout: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_FETCH_TIMEOUT_MS,
          description: `Timeout in milliseconds (default ${defaultTimeoutMs}).`,
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const url = requireHttpUrl(input.url)
      const headers = normalizeHeaders(input.headers)
      const timeoutMs = clampTimeout(input.timeout ?? defaultTimeoutMs, maxTimeoutMs)

      throwIfAborted(ctx.signal)
      const controller = new AbortController()
      let timedOut = false
      const onAbort = (): void => {
        controller.abort(ctx.signal.reason)
      }
      ctx.signal.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort(
          new Error(`fetch_page timed out after ${timeoutMs}ms`),
        )
      }, timeoutMs)

      try {
        const fetched = await fetchWithSafeRedirects(
          fetchImpl,
          url,
          headers,
          controller.signal,
        )
        const response = fetched.response
        throwIfAborted(controller.signal)

        const body = await readBody(response, maxResponseBytes, controller.signal)
        throwIfAborted(controller.signal)
        if (ctx.signal.aborted) throwIfAborted(ctx.signal)

        return {
          url,
          finalUrl: response.url.length === 0 ? fetched.url : response.url,
          status: response.status,
          ok: response.ok,
          contentType: response.headers.get('content-type'),
          body: body.text,
          bytes: body.bytes,
          truncated: body.truncated,
          timeoutMs,
        }
      } catch (error) {
        if (timedOut) {
          throw new Error(`fetch_page timed out after ${timeoutMs}ms`)
        }
        throw error
      } finally {
        clearTimeout(timer)
        ctx.signal.removeEventListener('abort', onAbort)
      }
    },
  })
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_FETCH_REDIRECTS = 5

/**
 * Follow redirects manually so an HTTPS page that redirects to plain HTTP can
 * be retried over HTTPS. Auto-follow can otherwise trip the Runner proxy's
 * HTTPS verification when a site (e.g. fast.ai) redirects to http://www....
 */
async function fetchWithSafeRedirects(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ readonly url: string; readonly response: Response }> {
  let current = url
  for (let hop = 0; ; hop += 1) {
    const response = await fetchImpl(current, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal,
    })
    if (
      !REDIRECT_STATUSES.has(response.status) ||
      hop >= MAX_FETCH_REDIRECTS
    ) {
      return { url: current, response }
    }
    const location = response.headers.get('location')
    if (location === null || location.trim().length === 0) {
      return { url: current, response }
    }
    let next: URL
    try {
      next = new URL(location, current)
    } catch {
      return { url: current, response }
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      return { url: current, response }
    }
    if (new URL(current).protocol === 'https:' && next.protocol === 'http:') {
      next.protocol = 'https:'
    }
    await response.body?.cancel().catch(() => undefined)
    current = next.href
  }
}

function requireHttpUrl(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length === 0) {
    throw new Error('fetch_page requires a non-empty "url" string')
  }

  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    throw new Error(`fetch_page requires an absolute URL, got "${text}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `fetch_page only supports http(s) URLs, got "${parsed.protocol}"`,
    )
  }
  return parsed.href
}

function normalizeHeaders(
  value: unknown,
): Record<string, string> {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('fetch_page "headers" must be an object of string values')
  }

  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > MAX_HEADER_COUNT) {
    throw new Error(`fetch_page accepts at most ${MAX_HEADER_COUNT} headers`)
  }

  const headers: Record<string, string> = {}
  for (const [name, rawValue] of entries) {
    const key = name.trim()
    if (key.length === 0) {
      throw new Error('fetch_page header names must not be empty')
    }
    if (typeof rawValue !== 'string') {
      throw new Error(`fetch_page header "${key}" must be a string`)
    }
    if (rawValue.length > MAX_HEADER_VALUE_LENGTH) {
      throw new Error(`fetch_page header "${key}" is too long`)
    }
    headers[key] = rawValue
  }
  return headers
}

function clampTimeout(value: unknown, maxTimeoutMs: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('fetch_page "timeout" must be a finite number of milliseconds')
  }
  const timeoutMs = Math.trunc(value)
  if (timeoutMs < 1) {
    throw new Error('fetch_page "timeout" must be at least 1 millisecond')
  }
  return Math.min(timeoutMs, maxTimeoutMs)
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`fetch_page option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}

interface ReadBodyResult {
  readonly text: string
  readonly bytes: number
  readonly truncated: boolean
}

/** Read at most `limit` bytes; never buffers more than the configured cap. */
async function readBody(
  response: Response,
  limit: number,
  signal: AbortSignal,
): Promise<ReadBodyResult> {
  if (response.body === null) {
    return { text: '', bytes: 0, truncated: false }
  }

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let bytes = 0
  let truncated = false

  try {
    for (;;) {
      throwIfAborted(signal)
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue

      const remaining = limit - bytes
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(Buffer.from(value.subarray(0, remaining)))
          bytes += remaining
        }
        truncated = true
        await reader.cancel()
        break
      }

      chunks.push(Buffer.from(value))
      bytes += value.byteLength
    }
  } catch (error) {
    if (signal.aborted) throwIfAborted(signal)
    throw new Error(`fetch_page failed while reading the body: ${errorMessage(error)}`)
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // The reader is already released/cancelled; nothing to do.
    }
  }

  return {
    text: Buffer.concat(chunks).toString('utf8'),
    bytes,
    truncated,
  }
}
