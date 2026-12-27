/**
 * Websearch plugin entry.
 *
 * Plain module export (no Cordis in this project). The plugin owns the tool and
 * can register it into a ToolRegistry; the host selects the backend at
 * construction time.
 */

import type { ToolRegistry, ToolDefinition } from '../../core/tools'
import { createAggregateBackend } from './backends/aggregate'
import { createHackerNewsBackend } from './backends/hackernews'
import { createWebsearchTool, WEBSEARCH_TOOL_NAME } from './tool'
import type { WebsearchToolOptions } from './tool'
import type { SearchBackend } from './types'

export interface WebsearchPluginOptions {
  /** Single-backend compatibility; defaults to the keyless Hacker News backend. */
  readonly backend?: SearchBackend
  /** Preferred multi-backend configuration; takes precedence over `backend`. */
  readonly backends?: readonly SearchBackend[]
  readonly defaultLimit?: number
  /** Host-enforced maximum result count; defaults to 10. */
  readonly maxLimit?: number
  /** Per-backend timeout when aggregating; defaults to 9000ms. */
  readonly backendTimeoutMs?: number
}

export interface WebsearchPlugin {
  readonly name: typeof WEBSEARCH_TOOL_NAME
  readonly backend: SearchBackend
  readonly tool: ToolDefinition
  /** Register the tool; returns the registry's dispose function. */
  register(registry: ToolRegistry): () => void
}

/** Create the plugin; backend choice is host configuration, not a tool param. */
export function createWebsearchPlugin(
  options: WebsearchPluginOptions = {},
): WebsearchPlugin {
  const configured =
    options.backends ??
    (options.backend === undefined
      ? [createHackerNewsBackend()]
      : [options.backend])
  if (configured.length === 0) {
    throw new Error('websearch requires at least one backend')
  }
  const backend =
    configured.length === 1
      ? configured[0]
      : createAggregateBackend(
          configured,
          options.backendTimeoutMs === undefined
            ? {}
            : { backendTimeoutMs: options.backendTimeoutMs },
        )
  const toolOptions: WebsearchToolOptions = {
    ...(options.defaultLimit === undefined
      ? {}
      : { defaultLimit: options.defaultLimit }),
    ...(options.maxLimit === undefined ? {} : { maxLimit: options.maxLimit }),
  }
  const tool = createWebsearchTool(backend, toolOptions)

  return {
    name: WEBSEARCH_TOOL_NAME,
    backend,
    tool,
    register(registry) {
      return registry.register(tool)
    },
  }
}

export {
  createWebsearchTool,
  renderWebsearchOutput,
  DEFAULT_WEBSEARCH_LIMIT,
  MAX_WEBSEARCH_LIMIT,
  WEBSEARCH_DESCRIPTION,
  WEBSEARCH_OUTPUT_SCHEMA,
  WEBSEARCH_TOOL_NAME,
} from './tool'
export type {
  WebsearchInput,
  WebsearchOutput,
  WebsearchToolOptions,
} from './tool'
export {
  createHackerNewsBackend,
  parseHackerNewsSearchResponse,
  HACKER_NEWS_BACKEND,
} from './backends/hackernews'
export type { HackerNewsBackendOptions } from './backends/hackernews'
export {
  createDuckDuckGoBackend,
  parseDuckDuckGoSearchResponse,
  DUCKDUCKGO_BACKEND,
} from './backends/duckduckgo'
export type { DuckDuckGoBackendOptions } from './backends/duckduckgo'
export {
  createSo360Backend,
  parseSo360SearchResponse,
  SO360_BACKEND,
} from './backends/so360'
export type { So360BackendOptions } from './backends/so360'
export {
  createSo360MobileBackend,
  parseSo360MobileSearchResponse,
  SO360_MOBILE_BACKEND,
} from './backends/so360-mobile'
export type { So360MobileBackendOptions } from './backends/so360-mobile'
export {
  createTavilyBackend,
  parseTavilySearchResponse,
  TAVILY_ANSWER_SOURCE,
  TAVILY_BACKEND,
  TAVILY_MAX_CONTENT_CHARS,
} from './backends/tavily'
export type {
  TavilyBackendOptions,
  TavilyParseOptions,
} from './backends/tavily'
export { createAggregateBackend } from './backends/aggregate'
export type {
  AggregateBackend,
  AggregateBackendError,
  AggregateBackendOptions,
} from './backends/aggregate'
export type {
  SearchBackend,
  SearchContext,
  SearchRequest,
  SearchResult,
} from './types'
