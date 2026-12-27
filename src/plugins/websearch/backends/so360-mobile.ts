/**
 * Keyless 360 mobile search backend (m.so.com).
 *
 * Used only as a last-resort search fallback when configured API-backed
 * backends (Tavily / Firecrawl) are unavailable. Results expose the real URL in
 * `data-pcurl` or `m.so.com/jump?u=...`; pure regex parsing stays offline
 * testable.
 */

import { throwIfAborted } from '../../../utils'
import type {
  SearchBackend,
  SearchContext,
  SearchRequest,
  SearchResult,
} from '../types'

export const SO360_MOBILE_BACKEND = 'so360-mobile'
const DEFAULT_BASE_URL = 'https://m.so.com/s'
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0 Safari/537.36'

export interface So360MobileBackendOptions {
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly userAgent?: string
  readonly minIntervalMs?: number
}

export function createSo360MobileBackend(
  options: So360MobileBackendOptions = {},
): SearchBackend {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT
  const fetchImpl = options.fetchImpl ?? fetch
  const minIntervalMs = options.minIntervalMs ?? 800
  let lastRequestAt = 0

  async function waitForRateLimit(signal: AbortSignal): Promise<void> {
    const waitMs = minIntervalMs - (Date.now() - lastRequestAt)
    if (waitMs > 0) await sleep(waitMs, signal)
    lastRequestAt = Date.now()
  }

  return {
    name: SO360_MOBILE_BACKEND,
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
        throw new Error(`360 mobile search failed: HTTP ${response.status}`)
      }
      const html = await response.text()
      throwIfAborted(signal)
      return parseSo360MobileSearchResponse(html).slice(0, request.limit)
    },
  }
}

export function parseSo360MobileSearchResponse(html: string): SearchResult[] {
  const results: SearchResult[] = []
  const seen = new Set<string>()
  const openRe = /<div\b([^>]*\bclass="[^"]*\bres-list\b[^"]*"[^>]*)>/gi
  const blocks: Array<{ index: number; attrs: string }> = []
  let match: RegExpExecArray | null
  while ((match = openRe.exec(html)) !== null) {
    blocks.push({ index: match.index, attrs: match[1] ?? '' })
  }
  for (let i = 0; i < blocks.length; i += 1) {
    const current = blocks[i]
    if (current === undefined) continue
    const end = blocks[i + 1]?.index ?? Math.min(html.length, current.index + 12000)
    const block = html.slice(current.index, end)
    const url = resultUrl(current.attrs, block)
    if (url === undefined || seen.has(url)) continue
    const titleMatch =
      /<h3\b[^>]*class="[^"]*\bres-title\b[^"]*"[^>]*>([\s\S]*?)<\/h3\s*>/i.exec(block)
    if (titleMatch === null) continue
    const title = cleanText(titleMatch[1] ?? '')
    if (title.length === 0) continue
    const snippetMatch =
      /<div\b[^>]*class="[^"]*\bsummary\b[^"]*"[^>]*>([\s\S]*?)<\/div\s*>/i.exec(block) ??
      /<p\b[^>]*class="[^"]*\bsummary\b[^"]*"[^>]*>([\s\S]*?)<\/p\s*>/i.exec(block)
    const snippet =
      snippetMatch === null ? '' : cleanText(snippetMatch[1] ?? '').slice(0, 600)
    seen.add(url)
    results.push({ title: title.slice(0, 200), url, snippet })
  }
  return results
}

function resultUrl(attrs: string, block: string): string | undefined {
  const direct = attrValue(attrs, 'data-pcurl')
  if (direct !== undefined && /^https?:\/\//i.test(direct)) return direct
  const jump = /href="https?:\/\/m\.so\.com\/jump\?u=([^"&]+)/i.exec(block)
  if (jump === null) return undefined
  let decoded = jump[1] ?? ''
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // keep raw
  }
  if (/^https?:\/\//i.test(decoded)) return decoded
  return undefined
}

function attrValue(attrs: string, name: string): string | undefined {
  const re = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`,
    'i',
  )
  const match = re.exec(attrs)
  if (match === null) return undefined
  return decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '').trim()
}

function cleanText(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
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
