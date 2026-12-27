/**
 * Explicit `firecrawl` tool: action=search returns full-page Markdown results;
 * action=scrape returns complete page Markdown plus images/links/headings and
 * supports offset/maxChars progressive reading.
 */

import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { errorMessage, throwIfAborted } from '../../utils'
import { createFirecrawlClient } from './client'
import type {
  FirecrawlClient,
  FirecrawlClientOptions,
  FirecrawlSearchResult,
} from './client'
import { createFirecrawlWebfetchTool } from './tool'
import type { FirecrawlWebfetchOutput } from './tool'

export const FIRECRAWL_TOOL_NAME = 'firecrawl'
export const FIRECRAWL_DEFAULT_SEARCH_LIMIT = 3
export const FIRECRAWL_MAX_SEARCH_LIMIT = 5
export const FIRECRAWL_DEFAULT_MAX_CHARS = 4_000
export const FIRECRAWL_MAX_CHARS_LIMIT = 6_000
const FIRECRAWL_MAX_SEARCH_RESULT_CHARS = 3_000
const FIRECRAWL_INTERNAL_MAX_CHARS = 20_000

export const FIRECRAWL_TOOL_DESCRIPTION =
  'Use Firecrawl (managed web search + scrape service) for full web content. ' +
  'action="search" with query/limit returns search results with full-page ' +
  'Markdown text, not just snippets. action="scrape" with url returns the ' +
  'complete page Markdown, filtered image URLs, ranked links, headings, and ' +
  'supports offset/maxChars for progressive reading of long pages. Prefer ' +
  'this for JS-heavy pages, long pages, or when search snippets are not ' +
  'enough; if Firecrawl is rate-limited/out of credits, fall back to ' +
  'websearch/webfetch. Returns { provider:"firecrawl", action, ... }. ' +
  'Do not use for local files or non-http(s) resources.'

export interface FirecrawlToolInput {
  readonly action: 'search' | 'scrape'
  readonly query?: string
  readonly url?: string
  readonly limit?: number
  readonly maxChars?: number
  readonly offset?: number
}

export interface FirecrawlToolSearchResult {
  readonly title: string
  readonly url: string
  readonly text: string
  readonly truncated: boolean
}

export interface FirecrawlToolOptions extends FirecrawlClientOptions {
  readonly client?: FirecrawlClient
}

export function createFirecrawlTool(
  options: FirecrawlToolOptions = {},
): ToolDefinition {
  const client = options.client ?? createFirecrawlClient(options)
  const webReader = createFirecrawlWebfetchTool({
    client,
    maxChars: FIRECRAWL_INTERNAL_MAX_CHARS,
    maxCharsLimit: FIRECRAWL_INTERNAL_MAX_CHARS,
    imageLimit: 16,
  })

  return defineTool<FirecrawlToolInput, unknown>({
    name: FIRECRAWL_TOOL_NAME,
    description: FIRECRAWL_TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['search', 'scrape'],
          description: 'search: query web; scrape: read one URL.',
        },
        query: {
          type: 'string',
          description: 'Search keywords (required for action="search").',
        },
        url: {
          type: 'string',
          description: 'Absolute http(s) URL (required for action="scrape").',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: FIRECRAWL_MAX_SEARCH_LIMIT,
          default: FIRECRAWL_DEFAULT_SEARCH_LIMIT,
          description: 'Search results to return (max 5).',
        },
        maxChars: {
          type: 'integer',
          minimum: 1,
          maximum: FIRECRAWL_MAX_CHARS_LIMIT,
          default: FIRECRAWL_DEFAULT_MAX_CHARS,
          description: 'Max text chars per result/chunk.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'Character offset for progressive scrape reading.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      throwIfAborted(ctx.signal)
      if (input.action === 'search') {
        const query = typeof input.query === 'string' ? input.query.trim() : ''
        if (query.length === 0) {
          throw new Error('firecrawl action="search" requires a non-empty query')
        }
        const limit = clamp(input.limit, 1, FIRECRAWL_MAX_SEARCH_LIMIT, FIRECRAWL_DEFAULT_SEARCH_LIMIT)
        const maxChars = clamp(
          input.maxChars,
          1,
          FIRECRAWL_MAX_CHARS_LIMIT,
          FIRECRAWL_DEFAULT_MAX_CHARS,
        )
        let items: readonly FirecrawlSearchResult[]
        try {
          items = await client.search(query, limit, ctx.signal)
        } catch (error) {
          throwIfAborted(ctx.signal)
          throw new Error(`firecrawl search failed: ${errorMessage(error)}`)
        }
        throwIfAborted(ctx.signal)
        const results = items.slice(0, limit).map((item) => {
          const raw = (item.markdown || item.description || '').trim()
          const text = raw.length > maxChars ? raw.slice(0, maxChars).trimEnd() : raw
          return {
            title: item.title,
            url: item.url,
            text,
            truncated: text.length < raw.length,
          }
        })
        return { provider: FIRECRAWL_TOOL_NAME, action: 'search', query, results }
      }

      if (input.action === 'scrape') {
        const url = typeof input.url === 'string' ? input.url.trim() : ''
        if (url.length === 0) {
          throw new Error('firecrawl action="scrape" requires a non-empty url')
        }
        const maxChars = clamp(
          input.maxChars,
          1,
          FIRECRAWL_MAX_CHARS_LIMIT,
          FIRECRAWL_DEFAULT_MAX_CHARS,
        )
        const offset =
          typeof input.offset === 'number' && Number.isFinite(input.offset)
            ? Math.max(0, Math.trunc(input.offset))
            : 0
        let page: FirecrawlWebfetchOutput
        try {
          page = (await webReader.execute(
            { url, maxChars: FIRECRAWL_INTERNAL_MAX_CHARS },
            ctx,
          )) as FirecrawlWebfetchOutput
        } catch (error) {
          throwIfAborted(ctx.signal)
          throw new Error(`firecrawl scrape failed: ${errorMessage(error)}`)
        }
        throwIfAborted(ctx.signal)
        const fullText = page.text
        const start = Math.min(offset, fullText.length)
        const text = fullText.slice(start, start + maxChars).trimEnd()
        const end = start + text.length
        const nextOffset = end < fullText.length ? end : undefined
        return {
          provider: FIRECRAWL_TOOL_NAME,
          action: 'scrape',
          url: page.url,
          ...(page.title === undefined ? {} : { title: page.title }),
          text,
          truncated: page.truncated || nextOffset !== undefined,
          images: page.images,
          links: page.links ?? [],
          headings: page.headings ?? [],
          totalChars: fullText.length,
          offset: start,
          ...(nextOffset === undefined ? {} : { nextOffset }),
        }
      }

      throw new Error('firecrawl action must be "search" or "scrape"')
    },
  })
}

function clamp(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}
