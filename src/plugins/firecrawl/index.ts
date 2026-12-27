/**
 * Firecrawl plugin: full-page scrape and optional search backend.
 */

import { createFirecrawlClient } from './client'
import type {
  FirecrawlClient,
  FirecrawlClientOptions,
  FirecrawlScrapeResult,
  FirecrawlSearchResult,
} from './client'
import { createFirecrawlWebfetchTool } from './tool'
import type {
  FirecrawlWebfetchInput,
  FirecrawlWebfetchOutput,
  FirecrawlWebfetchToolOptions,
} from './tool'
import type { SearchBackend, SearchContext, SearchRequest, SearchResult } from '../websearch'

export interface FirecrawlSearchBackendOptions extends FirecrawlClientOptions {
  readonly maxContentChars?: number
}

export function createFirecrawlSearchBackend(
  options: FirecrawlSearchBackendOptions = {},
): SearchBackend {
  const client = createFirecrawlClient(options)
  const maxContentChars = positiveInteger(
    options.maxContentChars ?? 2500,
    'maxContentChars',
  )
  return {
    name: 'firecrawl',
    async search(request: SearchRequest, context: SearchContext) {
      const items = await client.search(
        request.query,
        request.limit,
        context.signal,
      )
      return items.slice(0, request.limit).map((item): SearchResult => {
        const body = item.markdown.length > 0 ? item.markdown : item.description
        return {
          title: item.title,
          url: item.url,
          snippet: body.length > maxContentChars ? body.slice(0, maxContentChars) : body,
          source: 'firecrawl',
        }
      })
    },
  }
}

export {
  createFirecrawlTool,
  FIRECRAWL_TOOL_DESCRIPTION,
  FIRECRAWL_TOOL_NAME,
  FIRECRAWL_DEFAULT_SEARCH_LIMIT,
  FIRECRAWL_MAX_SEARCH_LIMIT,
  FIRECRAWL_DEFAULT_MAX_CHARS,
  FIRECRAWL_MAX_CHARS_LIMIT,
} from './agent-tool'
export type {
  FirecrawlToolInput,
  FirecrawlToolOptions,
  FirecrawlToolSearchResult,
} from './agent-tool'
export {
  createFirecrawlClient,
  parseFirecrawlScrapeResponse,
  parseFirecrawlSearchResponse,
  FIRECRAWL_DEFAULT_BASE_URL,
  FIRECRAWL_DEFAULT_TIMEOUT_MS,
} from './client'
export type {
  FirecrawlClient,
  FirecrawlClientOptions,
  FirecrawlScrapeResult,
  FirecrawlSearchResult,
} from './client'
export {
  createFirecrawlWebfetchTool,
  isDecorativeImageUrl,
  FIRECRAWL_WEBFETCH_DESCRIPTION,
  FIRECRAWL_WEBFETCH_TOOL_NAME,
  DEFAULT_FIRECRAWL_IMAGE_LIMIT,
  DEFAULT_FIRECRAWL_MAX_CHARS,
  DEFAULT_FIRECRAWL_MAX_CHARS_LIMIT,
} from './tool'
export type {
  FirecrawlWebfetchInput,
  FirecrawlWebfetchOutput,
  FirecrawlWebfetchToolOptions,
} from './tool'

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`firecrawl option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
