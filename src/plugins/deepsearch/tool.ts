/**
 * deep_search: one search followed by one webfetch per result.
 *
 * Reuses the existing websearch and webfetch ToolDefinitions (including their
 * HTTP, timeout, extraction and signal handling) rather than copying any
 * network or parsing logic.
 */

import { defineTool } from '../../core/tools'
import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import { errorMessage, throwIfAborted } from '../../utils'
import {
  createDuckDuckGoBackend,
  createHackerNewsBackend,
  createSo360Backend,
  createTavilyBackend,
  createWebsearchPlugin,
} from '../websearch'
import { createWebfetchPlugin } from '../webfetch'

export const DEEP_SEARCH_TOOL_NAME = 'deep_search'
export const DEFAULT_DEEP_SEARCH_LIMIT = 3
export const MAX_DEEP_SEARCH_LIMIT = 5
export const DEFAULT_PER_RESULT_CHARS = 3000
export const MAX_PER_RESULT_CHARS = 6000
export const DEFAULT_MAX_TOTAL_CHARS = 15000
export const MAX_MAX_TOTAL_CHARS = 20000

export const DEEP_SEARCH_DESCRIPTION =
  'Search once and return the full readable text of each result page. Use ' +
  'this when you need detailed page content, not just titles/snippets; use ' +
  'websearch for a quick title/snippet scan. `limit` (default 3, max 5), ' +
  '`perResultChars` (default 3000, max 6000) and `maxTotalChars` (default ' +
  '15000, max 20000) control information volume and context usage. Per-URL ' +
  'fetch failures are listed in `warnings` and do not stop the remaining ' +
  'results. Tavily results already carry pre-extracted content and are used ' +
  'directly; other sources are opened with webfetch. If search repeatedly ' +
  'returns empty results, tell the user you could not find anything; do not ' +
  'keep retrying different keywords. Returns ' +
  '{ query, results: [{ title, url, source?, text, truncated }], warnings }.'

export interface DeepSearchInput {
  readonly query: string
  readonly limit?: number
  readonly perResultChars?: number
  readonly maxTotalChars?: number
}

export interface DeepSearchResult {
  readonly title: string
  readonly url: string
  readonly source?: string
  readonly text: string
  readonly truncated: boolean
}

export interface DeepSearchOutput {
  readonly query: string
  readonly results: readonly DeepSearchResult[]
  readonly warnings: readonly string[]
}

export interface DeepSearchToolOptions {
  /** Injectable for offline tests; defaults to the real websearch tool. */
  readonly websearch?: ToolDefinition
  /** Injectable for offline tests; defaults to the real webfetch tool. */
  readonly webfetch?: ToolDefinition
  readonly defaultLimit?: number
  readonly defaultPerResultChars?: number
  readonly defaultMaxTotalChars?: number
  /** Hard caps; default to the global MAX_* limits. */
  readonly maxLimit?: number
  readonly maxPerResultChars?: number
  readonly maxMaxTotalChars?: number
  /** When false, return search snippets instead of fetching target pages. */
  readonly allowPageFetch?: boolean
  /**
   * When true (and allowPageFetch is true), also refetch Tavily-sourced hits
   * through webfetch instead of using Tavily's pre-extracted snippet. Used when
   * a host configures a full-page scraper (for example Firecrawl).
   */
  readonly fetchSearchResults?: boolean
}

interface SearchHit {
  readonly title: string
  readonly url: string
  readonly snippet: string
  readonly source?: string
}

export function createDeepSearchTool(
  options: DeepSearchToolOptions = {},
): ToolDefinition {
  const maxLimit = clamp(
    options.maxLimit ?? MAX_DEEP_SEARCH_LIMIT,
    1,
    MAX_DEEP_SEARCH_LIMIT,
  )
  const maxPerResultChars = clamp(
    options.maxPerResultChars ?? MAX_PER_RESULT_CHARS,
    1,
    MAX_PER_RESULT_CHARS,
  )
  const maxMaxTotalChars = clamp(
    options.maxMaxTotalChars ?? MAX_MAX_TOTAL_CHARS,
    1,
    MAX_MAX_TOTAL_CHARS,
  )
  const limit = clamp(
    options.defaultLimit ?? DEFAULT_DEEP_SEARCH_LIMIT,
    1,
    maxLimit,
  )
  const perResultChars = clamp(
    options.defaultPerResultChars ?? DEFAULT_PER_RESULT_CHARS,
    1,
    maxPerResultChars,
  )
  const maxTotalChars = clamp(
    options.defaultMaxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS,
    1,
    maxMaxTotalChars,
  )
  const allowPageFetch = options.allowPageFetch !== false
  const fetchSearchResults = options.fetchSearchResults === true

  const websearch =
    options.websearch ??
    createWebsearchPlugin({
      backends: [
        createTavilyBackend(),
        createSo360Backend(),
        createHackerNewsBackend(),
        createDuckDuckGoBackend(),
      ],
    }).tool
  const webfetch =
    options.webfetch ?? createWebfetchPlugin({ timeoutMs: 9000 }).tool

  return defineTool<DeepSearchInput, DeepSearchOutput>({
    name: DEEP_SEARCH_TOOL_NAME,
    description: DEEP_SEARCH_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search keywords; see the websearch query guidance.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: maxLimit,
          default: limit,
          description: `Results to open (default ${limit}, max ${maxLimit}).`,
        },
        perResultChars: {
          type: 'integer',
          minimum: 1,
          maximum: maxPerResultChars,
          default: perResultChars,
          description: `Max chars per page (default ${perResultChars}, max ${maxPerResultChars}).`,
        },
        maxTotalChars: {
          type: 'integer',
          minimum: 1,
          maximum: maxMaxTotalChars,
          default: maxTotalChars,
          description: `Max chars across all pages (default ${maxTotalChars}, max ${maxMaxTotalChars}).`,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const query = typeof input.query === 'string' ? input.query.trim() : ''
      if (query.length === 0) {
        throw new Error('deep_search requires a non-empty "query" string')
      }

      const requestedLimit = integerOrDefault(input.limit, limit)
      const requestedPerResult = integerOrDefault(
        input.perResultChars,
        perResultChars,
      )
      const requestedMaxTotal = integerOrDefault(
        input.maxTotalChars,
        maxTotalChars,
      )
      const effectiveLimit = clamp(requestedLimit, 1, maxLimit)
      const effectivePerResult = clamp(
        requestedPerResult,
        1,
        maxPerResultChars,
      )
      const effectiveMaxTotal = clamp(
        requestedMaxTotal,
        1,
        maxMaxTotalChars,
      )

      throwIfAborted(ctx.signal)
      let searchOutput: unknown
      try {
        searchOutput = await websearch.execute(
          { query, limit: effectiveLimit },
          ctx,
        )
      } catch (error) {
        throwIfAborted(ctx.signal)
        throw new Error(`deep_search search failed: ${errorMessage(error)}`)
      }
      throwIfAborted(ctx.signal)

      const allHits = parseSearchHits(searchOutput).slice(0, effectiveLimit)
      const fetchLimit = Math.min(
        allHits.length,
        Math.max(
          1,
          Math.ceil(effectiveMaxTotal / effectivePerResult),
        ),
      )
      const hits = allHits.slice(0, fetchLimit)
      const results: DeepSearchResult[] = []
      const warnings: string[] = []
      let totalChars = 0
      let stopped = false

      for (let offset = 0; offset < hits.length && !stopped; offset += 3) {
        throwIfAborted(ctx.signal)
        if (totalChars >= effectiveMaxTotal) break
        const batch = hits.slice(offset, offset + 3)
        const settled = await Promise.allSettled(
          batch.map(async (hit) => {
            if (hit.source === 'tavily-answer') {
              return {
                title: hit.title,
                text: hit.snippet,
                truncated: false,
              }
            }
            if (
              !allowPageFetch ||
              (hit.source === 'tavily' && !fetchSearchResults)
            ) {
              return {
                title: hit.title,
                text: hit.snippet,
                truncated: false,
              }
            }
            const fetched = await webfetch.execute(
              { url: hit.url, maxChars: effectivePerResult },
              ctx,
            )
            return parseWebfetchOutput(fetched)
          }),
        )
        throwIfAborted(ctx.signal)

        for (let index = 0; index < batch.length; index += 1) {
          const hit = batch[index]
          const outcome = settled[index]
          if (hit === undefined || outcome === undefined) continue
          if (totalChars >= effectiveMaxTotal) {
            stopped = true
            break
          }

          if (outcome.status === 'rejected') {
            warnings.push(`${hit.url}: ${errorMessage(outcome.reason)}`)
            continue
          }

          const page: { title?: string; text: string; truncated: boolean } =
            outcome.value

          let text = page.text
          let truncated = page.truncated
          if (text.length > effectivePerResult) {
            text = text.slice(0, effectivePerResult)
            truncated = true
          }

          const remaining = effectiveMaxTotal - totalChars
          if (text.length > remaining) {
            text = text.slice(0, remaining)
            truncated = true
          }

          results.push({
            title: hit.title.length > 0 ? hit.title : (page.title ?? hit.url),
            url: hit.url,
            ...(hit.source === undefined ? {} : { source: hit.source }),
            text,
            truncated,
          })
          totalChars += text.length
          if (totalChars >= effectiveMaxTotal) {
            stopped = true
            break
          }
        }
      }

      return { query, results, warnings }
    },
  })
}

export function createDeepSearchPlugin(options: DeepSearchToolOptions = {}): {
  readonly name: typeof DEEP_SEARCH_TOOL_NAME
  readonly tool: ToolDefinition
  register(registry: ToolRegistry): () => void
} {
  const tool = createDeepSearchTool(options)
  return {
    name: DEEP_SEARCH_TOOL_NAME,
    tool,
    register(registry) {
      return registry.register(tool)
    },
  }
}

function parseSearchHits(value: unknown): SearchHit[] {
  if (!isRecord(value) || !Array.isArray(value['results'])) {
    throw new Error('websearch returned an unexpected output shape')
  }
  const hits: SearchHit[] = []
  for (const item of value['results']) {
    if (!isRecord(item)) continue
    const title = typeof item['title'] === 'string' ? item['title'] : ''
    const url = typeof item['url'] === 'string' ? item['url'].trim() : ''
    const snippet = typeof item['snippet'] === 'string' ? item['snippet'] : ''
    if (url.length === 0) continue
    hits.push({
      title,
      url,
      snippet,
      ...(typeof item['source'] === 'string' ? { source: item['source'] } : {}),
    })
  }
  return hits
}

function parseWebfetchOutput(value: unknown): {
  title?: string
  text: string
  truncated: boolean
} {
  if (!isRecord(value) || typeof value['text'] !== 'string') {
    throw new Error('webfetch returned an unexpected output shape')
  }
  return {
    ...(typeof value['title'] === 'string' ? { title: value['title'] } : {}),
    text: value['text'],
    truncated: value['truncated'] === true,
  }
}

function integerOrDefault(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.trunc(value)
    : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
