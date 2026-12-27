/**
 * The `websearch` tool.
 *
 * The model can only choose `query` and `limit`. The backend is host
 * configuration passed to `createWebsearchTool()` / `createWebsearchPlugin()`,
 * never a model-selectable parameter.
 */

import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { throwIfAborted } from '../../utils'
import type { SearchBackend, SearchResult } from './types'

export const WEBSEARCH_TOOL_NAME = 'websearch'
export const DEFAULT_WEBSEARCH_LIMIT = 5
export const MAX_WEBSEARCH_LIMIT = 10

/** Description parameterized by the host-configured result cap. */
export function websearchDescription(
  maxLimit: number = MAX_WEBSEARCH_LIMIT,
  defaultLimit: number = DEFAULT_WEBSEARCH_LIMIT,
): string {
  return (
    'Search public web sources when the answer depends on current or external ' +
    'information not present in the conversation, such as news, releases, ' +
    'documentation, community discussions, or fact-checking. The configured ' +
    'backends are public keyword search sources (for example Tavily, 360 Search, ' +
    'Hacker News and DuckDuckGo). Tavily, when configured, returns long ' +
    'pre-extracted page content in snippets and its automatic answer is a ' +
    'clearly-labelled advisory item. When multiple sources are configured, ' +
    'results are merged by relevance and de-duplicated by URL. If search repeatedly ' +
    'returns empty results, tell the user you could not find anything; do not ' +
    'keep retrying different keywords. Pass only search keywords in `query`: ' +
    'do not add a site name, do not use `site:` syntax, and do not write a full ' +
    'sentence. Correct: query: "TypeScript". Incorrect: query: ' +
    '"site:news.ycombinator.com TypeScript popular posts". `limit` is an ' +
    `integer from 1 to ${maxLimit} (default ${defaultLimit}). Returns { provider, results: ` +
    '[{ title, url, snippet, source? }] }. The backend selection is configured ' +
    'by the host and is not selectable by the model. Do not use this for local ' +
    'file access or code execution.'
  )
}

export const WEBSEARCH_DESCRIPTION = websearchDescription()

/** Output contract for consumers/UI renderers; core does not enforce it. */
export const WEBSEARCH_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    provider: { type: 'string' },
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          url: { type: 'string' },
          snippet: { type: 'string' },
          source: { type: 'string' },
        },
        required: ['title', 'url', 'snippet'],
        additionalProperties: false,
      },
    },
  },
  required: ['provider', 'results'],
  additionalProperties: false,
} as const

export interface WebsearchInput {
  readonly query: string
  readonly limit?: number
}

export interface WebsearchOutput {
  /** Backend name, for provenance. */
  readonly provider: string
  readonly results: readonly SearchResult[]
}

export interface WebsearchToolOptions {
  readonly defaultLimit?: number
  /** Host-enforced maximum; defaults to 10 and is never above 10. */
  readonly maxLimit?: number
}

/** Create the tool bound to a concrete backend. */
export function createWebsearchTool(
  backend: SearchBackend,
  options: WebsearchToolOptions = {},
): ToolDefinition {
  const maxLimit = clampLimit(
    Math.min(options.maxLimit ?? MAX_WEBSEARCH_LIMIT, MAX_WEBSEARCH_LIMIT),
  )
  const defaultLimit = Math.min(
    maxLimit,
    clampLimit(options.defaultLimit ?? DEFAULT_WEBSEARCH_LIMIT),
  )

  return defineTool<WebsearchInput, WebsearchOutput>({
    name: WEBSEARCH_TOOL_NAME,
    description: websearchDescription(maxLimit, defaultLimit),
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search keywords or a natural-language query.',
        },
        limit: {
          type: 'integer',
          description: `Maximum number of results (1-${maxLimit}). Defaults to ${defaultLimit}.`,
          minimum: 1,
          maximum: maxLimit,
          default: defaultLimit,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const query = typeof input.query === 'string' ? input.query.trim() : ''
      if (query.length === 0) {
        throw new Error('websearch requires a non-empty "query" string')
      }

      const requested =
        typeof input.limit === 'number' && Number.isFinite(input.limit)
          ? Math.trunc(input.limit)
          : defaultLimit
      const limit = Math.min(maxLimit, Math.max(1, Math.trunc(requested)))

      throwIfAborted(ctx.signal)
      const results = await backend.search(
        { query, limit },
        { signal: ctx.signal },
      )
      throwIfAborted(ctx.signal)

      return {
        provider: backend.name,
        results: results.slice(0, limit).map((result) => ({
          title: result.title,
          url: result.url,
          snippet: result.snippet,
          ...(result.source === undefined ? {} : { source: result.source }),
        })),
      }
    },
  })
}

/** Render a tool output for logs/UI; keeps the backend name visible. */
export function renderWebsearchOutput(output: WebsearchOutput): string {
  const lines = [`[${output.provider}] ${output.results.length} result(s)`]
  output.results.forEach((result, index) => {
    const source = result.source === undefined ? '' : ` [${result.source}]`
    lines.push(`${index + 1}. ${result.title} — ${result.url}${source}`)
    lines.push(`   ${result.snippet}`)
  })
  return lines.join('\n')
}

function clampLimit(value: number): number {
  return Math.min(MAX_WEBSEARCH_LIMIT, Math.max(1, Math.trunc(value)))
}
