/**
 * Hacker News (Algolia) search backend.
 *
 * Public, keyless API. Network I/O forwards `AbortSignal`; parsing is a pure
 * function so fixtures can be tested offline.
 */

import { throwIfAborted } from '../../../utils'
import type {
  SearchBackend,
  SearchContext,
  SearchRequest,
  SearchResult,
} from '../types'

export const HACKER_NEWS_BACKEND = 'hackernews'

const HACKER_NEWS_BASE_URL = 'https://hn.algolia.com/api/v1/search'

export interface HackerNewsBackendOptions {
  readonly baseUrl?: string
  /** Minimum delay between requests; keeps the public API polite. */
  readonly minIntervalMs?: number
  readonly fetchImpl?: typeof fetch
}

/**
 * Keyless public search backend backed by Hacker News' Algolia API.
 * `AbortSignal` is forwarded to `fetch`, so `cancel()` stops the request.
 */
export function createHackerNewsBackend(
  options: HackerNewsBackendOptions = {},
): SearchBackend {
  const baseUrl = options.baseUrl ?? HACKER_NEWS_BASE_URL
  const minIntervalMs = options.minIntervalMs ?? 1000
  const fetchImpl = options.fetchImpl ?? fetch
  let lastRequestAt = 0

  async function waitForRateLimit(signal: AbortSignal): Promise<void> {
    const waitMs = minIntervalMs - (Date.now() - lastRequestAt)
    if (waitMs > 0) await sleep(waitMs, signal)
    lastRequestAt = Date.now()
  }

  return {
    name: HACKER_NEWS_BACKEND,
    async search(request: SearchRequest, context: SearchContext) {
      const { signal } = context
      throwIfAborted(signal)
      await waitForRateLimit(signal)
      throwIfAborted(signal)

      const url = new URL(baseUrl)
      url.searchParams.set('query', request.query)
      url.searchParams.set('tags', 'story')
      url.searchParams.set('hitsPerPage', String(request.limit))

      const response = await fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'agent-harness-websearch/1.0 (educational; low-rate)',
        },
        signal,
      })

      if (!response.ok) {
        throw new Error(`Hacker News search failed: HTTP ${response.status}`)
      }

      const payload = await response.text()
      throwIfAborted(signal)
      return parseHackerNewsSearchResponse(payload)
    },
  }
}

/**
 * Pure parser for a recorded Hacker News Algolia response.
 *
 * Exported for offline fixture tests. Throws a readable error for malformed
 * JSON or an unexpected shape; individual malformed hits are skipped.
 */
export function parseHackerNewsSearchResponse(payload: string): SearchResult[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new Error('Hacker News search returned malformed JSON')
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.hits)) {
    throw new Error('Hacker News search returned an unexpected response shape')
  }

  const results: SearchResult[] = []
  for (const hit of parsed.hits) {
    if (!isRecord(hit)) continue

    const title = textOf(hit.title)
    const objectId = textOf(hit.objectID)
    const url =
      textOf(hit.url) ||
      (objectId.length > 0
        ? `https://news.ycombinator.com/item?id=${encodeURIComponent(objectId)}`
        : '')
    const snippet = buildSnippet(hit)

    if (title.length === 0 || url.length === 0 || snippet.length === 0) continue
    results.push({ title, url, snippet })
  }

  return results
}

function buildSnippet(hit: Record<string, unknown>): string {
  const storyText = stripHtml(textOf(hit.story_text)).slice(0, 240)
  if (storyText.length > 0) return storyText

  const points = typeof hit.points === 'number' ? hit.points : 0
  const author = textOf(hit.author)
  return [
    'Hacker News',
    `${points} points`,
    ...(author.length === 0 ? [] : [`by ${author}`]),
  ].join(' · ')
}

function stripHtml(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 10)),
    )
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error('The operation was aborted')
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal))
      return
    }

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError(signal))
    }

    signal.addEventListener('abort', onAbort, { once: true })
  })
}
