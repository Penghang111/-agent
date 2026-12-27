/**
 * DuckDuckGo HTML search backend (no key).
 *
 * Parsing is a pure regex/string function so recorded HTML can be tested
 * offline. Result hrefs are usually `//duckduckgo.com/l/?uddg=<encoded>`; the
 * parser resolves and decodes `uddg` to return the real destination URL.
 */

import { throwIfAborted } from '../../../utils'
import type {
  SearchBackend,
  SearchContext,
  SearchRequest,
  SearchResult,
} from '../types'

export const DUCKDUCKGO_BACKEND = 'duckduckgo'

const DEFAULT_BASE_URL = 'https://html.duckduckgo.com/html/'
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0 Safari/537.36'

export interface DuckDuckGoBackendOptions {
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly userAgent?: string
  /** Minimum delay between requests; keeps the public page polite. */
  readonly minIntervalMs?: number
}

/** Create the keyless DuckDuckGo HTML backend. */
export function createDuckDuckGoBackend(
  options: DuckDuckGoBackendOptions = {},
): SearchBackend {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT
  const fetchImpl = options.fetchImpl ?? fetch
  const minIntervalMs = options.minIntervalMs ?? 1000
  let lastRequestAt = 0

  async function waitForRateLimit(signal: AbortSignal): Promise<void> {
    const waitMs = minIntervalMs - (Date.now() - lastRequestAt)
    if (waitMs > 0) await sleep(waitMs, signal)
    lastRequestAt = Date.now()
  }

  return {
    name: DUCKDUCKGO_BACKEND,
    async search(request: SearchRequest, context: SearchContext) {
      const { signal } = context
      throwIfAborted(signal)
      await waitForRateLimit(signal)
      throwIfAborted(signal)

      const url = new URL(baseUrl)
      url.searchParams.set('q', request.query)

      const response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'User-Agent': userAgent,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Encoding': 'identity',
          Connection: 'close',
        },
        signal,
      })

      if (!response.ok) {
        throw new Error(`DuckDuckGo search failed: HTTP ${response.status}`)
      }

      const html = await response.text()
      throwIfAborted(signal)
      return parseDuckDuckGoSearchResponse(html).slice(0, request.limit)
    },
  }
}

/**
 * Parse DuckDuckGo HTML results. Returns [] when the page has no result
 * entries; malformed individual entries are skipped rather than crashing.
 */
export function parseDuckDuckGoSearchResponse(html: string): SearchResult[] {
  const anchors: {
    start: number
    end: number
    title: string
    url: string
  }[] = []

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let match: RegExpExecArray | null
  while ((match = anchorRe.exec(html)) !== null) {
    const attrs = match[1] ?? ''
    const className = attrValue(attrs, 'class') ?? ''
    if (!className.includes('result__a')) continue

    const href = attrValue(attrs, 'href')
    if (href === undefined) continue
    const url = resolveDuckDuckGoUrl(href)
    if (url === undefined) continue

    const title = normalizeText(
      decodeHtmlEntities(stripTags(match[2] ?? '')),
    )
    if (title.length === 0) continue

    anchors.push({
      start: match.index,
      end: anchorRe.lastIndex,
      title,
      url,
    })
  }

  return anchors.map((anchor, index) => {
    const next = anchors[index + 1]
    const segment = html.slice(anchor.end, next?.start ?? html.length)
    return {
      title: anchor.title,
      url: anchor.url,
      snippet: extractSnippet(segment),
    }
  })
}

function extractSnippet(segment: string): string {
  const tagRe = /<(a|div)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(segment)) !== null) {
    const className = attrValue(match[2] ?? '', 'class') ?? ''
    if (!className.includes('result__snippet')) continue
    return normalizeText(decodeHtmlEntities(stripTags(match[3] ?? '')))
  }
  return ''
}

/** Resolve `//duckduckgo.com/l/?uddg=...` to the decoded destination URL. */
function resolveDuckDuckGoUrl(rawHref: string): string | undefined {
  const href = decodeHtmlEntities(rawHref).trim()
  const uddg = /(?:[?&])uddg=([^&]+)/i.exec(href)
  if (uddg !== null) {
    try {
      return decodeURIComponent(uddg[1] ?? '')
    } catch {
      return undefined
    }
  }

  try {
    const url = new URL(href, 'https://duckduckgo.com')
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    return url.href
  } catch {
    return undefined
  }
}

function attrValue(attrs: string, name: string): string | undefined {
  const re = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`,
    'i',
  )
  const match = re.exec(attrs)
  if (match === null) return undefined
  return match[1] ?? match[2] ?? match[3] ?? ''
}

function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, ' ')
}

function normalizeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join(' ')
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 10)),
    )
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
