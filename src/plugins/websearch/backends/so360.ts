/**
 * 360 Search (www.so.com) backend.
 *
 * The result page exposes the real destination in `data-mdurl`, so the parser
 * does not need to follow the `so.com/link?m=...` redirect. Pure regex parsing
 * keeps this testable with a recorded HTML fixture.
 */

import { throwIfAborted } from '../../../utils'
import type {
  SearchBackend,
  SearchContext,
  SearchRequest,
  SearchResult,
} from '../types'

export const SO360_BACKEND = 'so360'
const DEFAULT_BASE_URL = 'https://www.so.com/s'
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0 Safari/537.36'

export interface So360BackendOptions {
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly userAgent?: string
  readonly minIntervalMs?: number
}

export function createSo360Backend(
  options: So360BackendOptions = {},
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
    name: SO360_BACKEND,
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
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
        signal,
      })

      if (!response.ok) {
        throw new Error(`360 Search failed: HTTP ${response.status}`)
      }
      const html = await response.text()
      throwIfAborted(signal)
      return parseSo360SearchResponse(html).slice(0, request.limit)
    },
  }
}

/** Parse recorded 360 result HTML. Malformed individual results are skipped. */
export function parseSo360SearchResponse(html: string): SearchResult[] {
  const results: SearchResult[] = []
  const blockRe =
    /<li\b([^>]*\bclass="[^"]*\bres-list\b[^"]*"[^>]*)>([\s\S]*?)<\/li\s*>/gi

  let block: RegExpExecArray | null
  while ((block = blockRe.exec(html)) !== null) {
    const blockAttrs = block[1] ?? ''
    if (!/data-result-type="normal"/i.test(blockAttrs)) continue
    const content = block[2] ?? ''

    const titleMatch =
      /<h3\b[^>]*\bclass="[^"]*\bres-title\b[^"]*"[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a\s*>/i.exec(
        content,
      )
    if (titleMatch === null) continue

    const anchorAttrs = titleMatch[1] ?? ''
    const title = normalizeText(decodeHtmlEntities(stripTags(titleMatch[2] ?? '')))
    if (title.length === 0) continue

    const url = resolveResultUrl(anchorAttrs)
    if (url === undefined) continue

    const snippetMatch =
      /<p\b[^>]*\bclass="[^"]*\bres-desc\b[^"]*"[^>]*>([\s\S]*?)<\/p\s*>/i.exec(
        content,
      )
    const snippet =
      snippetMatch === null
        ? ''
        : normalizeText(
            decodeHtmlEntities(stripTags(snippetMatch[1] ?? '')),
          )

    results.push({ title, url, snippet })
  }

  return results
}

function resolveResultUrl(attrs: string): string | undefined {
  const mdurl = attrValue(attrs, 'data-mdurl')
  const raw =
    mdurl !== undefined && mdurl.trim().length > 0
      ? mdurl
      : attrValue(attrs, 'href')
  if (raw === undefined) return undefined

  const value = decodeHtmlEntities(raw).trim()
  if (value.length === 0 || value.includes('so.com/link')) return undefined
  try {
    const url = new URL(value, 'https://www.so.com')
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
