/**
 * Websearch plugin entry.
 *
 * Plain module export (no Cordis in this project). The plugin owns the tool and
 * can register it into a ToolRegistry; the host selects the backend at
 * construction time.
 */

import type { ToolRegistry, ToolDefinition } from '../../core/tools'
import { createHackerNewsBackend } from './backends/hackernews'
import { createWebsearchTool, WEBSEARCH_TOOL_NAME } from './tool'
import type { WebsearchToolOptions } from './tool'
import type { SearchBackend } from './types'

export interface WebsearchPluginOptions {
  /** Defaults to the keyless Hacker News backend. */
  readonly backend?: SearchBackend
  readonly defaultLimit?: number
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
  const backend = options.backend ?? createHackerNewsBackend()
  const toolOptions: WebsearchToolOptions =
    options.defaultLimit === undefined
      ? {}
      : { defaultLimit: options.defaultLimit }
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
export type {
  SearchBackend,
  SearchContext,
  SearchRequest,
  SearchResult,
} from './types'
