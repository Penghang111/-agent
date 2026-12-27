/**
 * Minimal Firecrawl v2 client (scrape + search) using Node's global fetch.
 *
 * API key is optional: local/bench evaluation can use the anonymous endpoint,
 * and a key is sent only when FIRECRAWL_API_KEY (or an explicit option) exists.
 * The key is never logged.
 */

import { errorMessage, throwIfAborted } from '../../utils'

export const FIRECRAWL_DEFAULT_BASE_URL = 'https://api.firecrawl.dev'
export const FIRECRAWL_DEFAULT_TIMEOUT_MS = 20_000

export interface FirecrawlClientOptions {
  /** Defaults to process.env.FIRECRAWL_API_KEY when set. */
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export interface FirecrawlScrapeResult {
  readonly url: string
  readonly title?: string
  readonly markdown: string
  readonly images: readonly string[]
  readonly statusCode?: number
}

export interface FirecrawlSearchResult {
  readonly title: string
  readonly url: string
  readonly markdown: string
  readonly description: string
}

export interface FirecrawlClient {
  scrape(
    url: string,
    signal: AbortSignal,
    timeoutMs?: number,
  ): Promise<FirecrawlScrapeResult>
  search(
    query: string,
    limit: number,
    signal: AbortSignal,
    timeoutMs?: number,
  ): Promise<readonly FirecrawlSearchResult[]>
}

const MAX_RETRY_ATTEMPTS = 2
const MAX_RETRY_DELAY_MS = 10_000

export function createFirecrawlClient(
  options: FirecrawlClientOptions = {},
): FirecrawlClient {
  const configuredKey = (options.apiKey ?? process.env.FIRECRAWL_API_KEY ?? '').trim()
  const baseUrl = (options.baseUrl ?? FIRECRAWL_DEFAULT_BASE_URL).replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const defaultTimeoutMs = positiveInteger(
    options.timeoutMs ?? FIRECRAWL_DEFAULT_TIMEOUT_MS,
    'timeoutMs',
  )

  const postJson = async (
    path: string,
    body: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<unknown> => {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort(signal.reason)
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(
      () => controller.abort(new Error(`Firecrawl request timed out after ${timeoutMs}ms`)),
      timeoutMs,
    )
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }
      if (configuredKey.length > 0) {
        headers.Authorization = `Bearer ${configuredKey}`
      }
      const serialized = JSON.stringify(body)
      for (let attempt = 0; ; attempt += 1) {
        let response: Response
        try {
          response = await fetchImpl(`${baseUrl}${path}`, {
            method: 'POST',
            headers,
            body: serialized,
            signal: controller.signal,
          })
        } catch (error) {
          throwIfAborted(controller.signal)
          throw new Error(`Firecrawl request failed: ${errorMessage(error)}`)
        }
        throwIfAborted(controller.signal)
        const text = await response.text()
        throwIfAborted(controller.signal)
        if (response.status === 429 && attempt < MAX_RETRY_ATTEMPTS) {
          const delay = retryDelayMs(response, text)
          if (delay !== undefined && delay <= MAX_RETRY_DELAY_MS) {
            await delayAbortable(delay, controller.signal)
            continue
          }
        }
        if (!response.ok) {
          throw new Error(
            `Firecrawl API error ${response.status}: ${text.trim().slice(0, 300)}`,
          )
        }
        try {
          return JSON.parse(text) as unknown
        } catch {
          throw new Error('Firecrawl returned malformed JSON')
        }
      }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  return {
    async scrape(url, signal, timeoutMs = defaultTimeoutMs) {
      const effectiveTimeout = positiveInteger(timeoutMs, 'timeoutMs')
      throwIfAborted(signal)
      const payload = await postJson(
        '/v2/scrape',
        {
          url,
          formats: ['markdown', 'images'],
          onlyMainContent: true,
          timeout: effectiveTimeout,
        },
        signal,
        effectiveTimeout,
      )
      return parseFirecrawlScrapeResponse(payload, url)
    },
    async search(query, limit, signal, timeoutMs = defaultTimeoutMs) {
      const effectiveTimeout = positiveInteger(timeoutMs, 'timeoutMs')
      throwIfAborted(signal)
      const payload = await postJson(
        '/v2/search',
        {
          query,
          limit,
          scrapeOptions: {
            formats: ['markdown'],
            onlyMainContent: true,
          },
        },
        signal,
        effectiveTimeout,
      )
      return parseFirecrawlSearchResponse(payload, limit)
    },
  }
}

function retryDelayMs(response: Response, text: string): number | undefined {
  const header = response.headers.get('retry-after')
  if (header !== null) {
    const seconds = Number(header)
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  }
  try {
    const payload = JSON.parse(text) as unknown
    if (isRecord(payload)) {
      const seconds = payload.retry_after_seconds
      if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) {
        return Math.round(seconds * 1000)
      }
    }
  } catch {
    // fall through to default
  }
  return 1000
}

function delayAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function parseFirecrawlScrapeResponse(
  payload: unknown,
  requestedUrl: string,
): FirecrawlScrapeResult {
  if (!isRecord(payload) || payload.success !== true) {
    throw new Error(`Firecrawl scrape failed: ${firecrawlError(payload)}`)
  }
  const data = payload.data
  if (!isRecord(data)) {
    throw new Error('Firecrawl scrape returned an unexpected response shape')
  }
  if (typeof data.markdown !== 'string') {
    throw new Error('Firecrawl scrape returned an unexpected response shape')
  }
  const markdown = data.markdown.trim()
  const metadata = isRecord(data.metadata) ? data.metadata : {}
  const title = textOf(metadata.title)
  const finalUrl = httpUrlOr(
    textOf(metadata.url) || textOf(metadata.sourceURL),
    requestedUrl,
  )
  const images: string[] = []
  const seen = new Set<string>()
  for (const candidate of Array.isArray(data.images) ? data.images : []) {
    if (typeof candidate !== 'string') continue
    const cleaned = candidate.trim()
    if (!isHttpUrl(cleaned) || seen.has(cleaned)) continue
    seen.add(cleaned)
    images.push(cleaned)
  }
  const statusCode =
    typeof metadata.statusCode === 'number' && Number.isFinite(metadata.statusCode)
      ? Math.trunc(metadata.statusCode)
      : undefined
  return {
    url: finalUrl,
    ...(title.length === 0 ? {} : { title }),
    markdown,
    images,
    ...(statusCode === undefined ? {} : { statusCode }),
  }
}

export function parseFirecrawlSearchResponse(
  payload: unknown,
  limit: number,
): FirecrawlSearchResult[] {
  if (!isRecord(payload) || payload.success !== true) {
    throw new Error(`Firecrawl search failed: ${firecrawlError(payload)}`)
  }
  const data = payload.data
  if (!isRecord(data) || !Array.isArray(data.web)) {
    throw new Error('Firecrawl search returned an unexpected response shape')
  }
  const results: FirecrawlSearchResult[] = []
  const seen = new Set<string>()
  for (const item of data.web) {
    if (results.length >= limit) break
    if (!isRecord(item)) continue
    const url = textOf(item.url)
    const title = textOf(item.title)
    if (!isHttpUrl(url) || seen.has(url)) continue
    seen.add(url)
    const markdown = textOf(item.markdown)
    const description = textOf(item.description)
    results.push({
      title: title.length > 0 ? title : url,
      url,
      markdown,
      description,
    })
  }
  return results
}

function firecrawlError(payload: unknown): string {
  if (!isRecord(payload)) return 'unknown error'
  const error = payload.error
  if (typeof error === 'string' && error.trim().length > 0) return error.trim()
  const code = typeof payload.code === 'string' ? payload.code : ''
  return code.length > 0 ? code : 'unknown error'
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function httpUrlOr(value: string, fallback: string): string {
  return isHttpUrl(value) ? value : fallback
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`firecrawl option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
