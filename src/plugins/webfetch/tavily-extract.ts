/**
 * Server-side page extraction fallback using Tavily `/extract`.
 *
 * Used by Harness Bench when Firecrawl is unavailable and a direct fetch
 * returns an empty/login/JS-shell page. Returns the same page shape as
 * webfetch: readable text plus a bounded image URL list.
 */

import { errorMessage, throwIfAborted } from '../../utils'
import { isDecorativeImageUrl } from '../firecrawl'
import {
  extractMarkdownLinks,
  extractTextHeadings,
  stripLeadingMarkdownChrome,
  DEFAULT_WEBFETCH_HEADING_LIMIT,
  DEFAULT_WEBFETCH_LINK_LIMIT,
} from './discovery'
import type { WebfetchHeading, WebfetchLink } from './discovery'

const DEFAULT_BASE_URL = 'https://api.tavily.com'
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_CHARS = 6_000
const DEFAULT_IMAGE_LIMIT = 16

export interface TavilyExtractOptions {
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly imageLimit?: number
}

export interface TavilyExtractedPage {
  readonly url: string
  readonly title?: string
  readonly text: string
  readonly truncated: boolean
  readonly images: readonly { readonly url: string }[]
  readonly links?: readonly WebfetchLink[]
  readonly headings?: readonly WebfetchHeading[]
  readonly totalChars?: number
  readonly offset?: number
  readonly nextOffset?: number
}

export function createTavilyPageExtractor(
  options: TavilyExtractOptions = {},
): (url: string, maxChars: number, signal: AbortSignal) => Promise<TavilyExtractedPage> {
  const apiKey = (options.apiKey ?? process.env.TAVILY_API_KEY ?? '').trim()
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = positiveInteger(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 'timeoutMs')
  const imageLimit = positiveInteger(
    options.imageLimit ?? DEFAULT_IMAGE_LIMIT,
    'imageLimit',
  )

  return async (url, maxChars, signal) => {
    if (apiKey.length === 0) {
      throw new Error('Tavily extract requires TAVILY_API_KEY')
    }
    const limit = positiveInteger(maxChars, 'maxChars')
    const controller = new AbortController()
    const onAbort = (): void => controller.abort(signal.reason)
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(
      () => controller.abort(new Error(`Tavily extract timed out after ${timeoutMs}ms`)),
      timeoutMs,
    )
    try {
      throwIfAborted(signal)
      let response: Response
      try {
        response = await fetchImpl(`${baseUrl}/extract`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            api_key: apiKey,
            urls: [url],
            include_images: true,
            extract_depth: 'basic',
          }),
          signal: controller.signal,
        })
      } catch (error) {
        throwIfAborted(controller.signal)
        throw new Error(`Tavily extract failed: ${errorMessage(error)}`)
      }
      const payload = (await response.json().catch(() => null)) as unknown
      throwIfAborted(controller.signal)
      if (!response.ok) {
        const detail = isRecord(payload) ? JSON.stringify(payload).slice(0, 240) : ''
        throw new Error(`Tavily extract HTTP ${response.status}${detail ? `: ${detail}` : ''}`)
      }
      return parseTavilyExtractPayload(payload, url, limit, imageLimit)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export function parseTavilyExtractPayload(
  payload: unknown,
  requestedUrl: string,
  maxChars = DEFAULT_MAX_CHARS,
  imageLimit = DEFAULT_IMAGE_LIMIT,
): TavilyExtractedPage {
  if (!isRecord(payload)) {
    throw new Error('Tavily extract returned an unexpected response')
  }
  const results = Array.isArray(payload.results) ? payload.results : []
  const first = results[0]
  if (!isRecord(first)) {
    const failed = Array.isArray(payload.failed_results) ? payload.failed_results[0] : undefined
    const detail = isRecord(failed) && typeof failed.error === 'string' ? failed.error : 'no result'
    throw new Error(`Tavily extract failed: ${detail}`)
  }
  const raw = typeof first.raw_content === 'string' ? first.raw_content.trim() : ''
  const title = typeof first.title === 'string' ? first.title.trim() : ''
  const finalUrl =
    typeof first.url === 'string' && /^https?:\/\//i.test(first.url)
      ? first.url
      : requestedUrl

  const images: string[] = []
  const seen = new Set<string>()
  const addImage = (value: unknown): void => {
    if (typeof value !== 'string') return
    const cleaned = value.trim()
    if (!/^https?:\/\//i.test(cleaned) || seen.has(cleaned)) return
    if (isDecorativeImageUrl(cleaned)) return
    seen.add(cleaned)
    images.push(cleaned)
  }
  for (const item of Array.isArray(first.images) ? first.images : []) {
    addImage(item)
  }
  for (const match of raw.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)) {
    addImage(match[1])
  }

  const cleanedText = normalizeExtractText(
    raw
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/<Base64-Image-Removed>/gi, ' '),
  )
  const clipped = cleanedText.slice(0, maxChars).trimEnd()
  const links = extractMarkdownLinks(raw, finalUrl, DEFAULT_WEBFETCH_LINK_LIMIT)
  const headings = extractTextHeadings(
    cleanedText,
    DEFAULT_WEBFETCH_HEADING_LIMIT,
  )
  return {
    url: finalUrl,
    ...(title.length === 0 ? {} : { title }),
    text: clipped,
    truncated: clipped.length < cleanedText.length,
    images: images.slice(0, imageLimit).map((imageUrl) => ({ url: imageUrl })),
    links,
    headings,
    totalChars: cleanedText.length,
    offset: 0,
    ...(clipped.length < cleanedText.length ? { nextOffset: clipped.length } : {}),
  }
}

function normalizeExtractText(value: string): string {
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return stripLeadingMarkdownChrome(cleaned)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`tavily extract option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
