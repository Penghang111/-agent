/**
 * Tavily search backend.
 *
 * Tavily returns long real page content in `content` (the useful field here)
 * and an optional `answer`. The answer is surfaced as a clearly-labelled extra
 * result only; it must never be treated as an authoritative conclusion.
 */

import { throwIfAborted } from '../../../utils'
import type {
  SearchBackend,
  SearchContext,
  SearchRequest,
  SearchResult,
} from '../types'

export const TAVILY_BACKEND = 'tavily'
export const TAVILY_ANSWER_SOURCE = 'tavily-answer'
export const TAVILY_MAX_CONTENT_CHARS = 4000
const DEFAULT_BASE_URL = 'https://api.tavily.com'
const ANSWER_URL = 'tavily://answer'
const ANSWER_MARKER = '（Tavily 自动摘要，仅供参考，以原文为准）'

export interface TavilyBackendOptions {
  /** Defaults to `process.env.TAVILY_API_KEY`; never log or hardcode it. */
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
}

export function createTavilyBackend(
  options: TavilyBackendOptions = {},
): SearchBackend {
  const apiKey = (options.apiKey ?? process.env.TAVILY_API_KEY ?? '').trim()
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? fetch

  return {
    name: TAVILY_BACKEND,
    async search(request: SearchRequest, context: SearchContext) {
      if (apiKey.length === 0) {
        throw new Error(
          'Tavily API key is missing: set TAVILY_API_KEY or pass apiKey to createTavilyBackend().',
        )
      }
      throwIfAborted(context.signal)

      const response = await fetchImpl(`${baseUrl}/search`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          query: request.query,
          search_depth: 'basic',
          max_results: request.limit,
          include_answer: true,
          include_raw_content: true,
          language: 'zh-cn',
        }),
        signal: context.signal,
      })

      if (!response.ok) {
        throw new Error(`Tavily search failed: HTTP ${response.status}`)
      }
      const payload = await response.text()
      throwIfAborted(context.signal)
      return parseTavilySearchResponse(payload)
    },
  }
}

/** Parse a Tavily response; `answer` becomes a labelled first result. */
export function parseTavilySearchResponse(payload: string): SearchResult[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new Error('Tavily search returned malformed JSON')
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['results'])) {
    throw new Error('Tavily search returned an unexpected response shape')
  }

  const results: SearchResult[] = []
  const answer = typeof parsed['answer'] === 'string' ? parsed['answer'].trim() : ''
  if (answer.length > 0) {
    results.push({
      title: 'Tavily 自动摘要（仅供参考）',
      url: ANSWER_URL,
      snippet: truncate(`${ANSWER_MARKER}\n${answer}`, TAVILY_MAX_CONTENT_CHARS),
      source: TAVILY_ANSWER_SOURCE,
    })
  }

  const seen = new Set<string>()
  for (const item of parsed['results']) {
    if (!isRecord(item)) continue
    const title = textOf(item['title'])
    const url = textOf(item['url'])
    if (title.length === 0 || url.length === 0) continue
    if (!isHttpUrl(url) || seen.has(url)) continue
    seen.add(url)

    const content = textOf(item['content'])
    const rawContent = textOf(item['raw_content'])
    const snippet = truncate(
      content.length > 0 ? content : rawContent,
      TAVILY_MAX_CONTENT_CHARS,
    )
    results.push({ title, url, snippet, source: TAVILY_BACKEND })
  }

  return results
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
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
