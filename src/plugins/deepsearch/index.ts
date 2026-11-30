/**
 * Deep-search plugin entry: one search + one webfetch per result.
 */

import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import {
  createDeepSearchTool,
  DEFAULT_DEEP_SEARCH_LIMIT,
  DEFAULT_MAX_TOTAL_CHARS,
  DEFAULT_PER_RESULT_CHARS,
  DEEP_SEARCH_DESCRIPTION,
  DEEP_SEARCH_TOOL_NAME,
  MAX_DEEP_SEARCH_LIMIT,
  MAX_MAX_TOTAL_CHARS,
  MAX_PER_RESULT_CHARS,
} from './tool'
import type {
  DeepSearchInput,
  DeepSearchOutput,
  DeepSearchResult,
  DeepSearchToolOptions,
} from './tool'

export interface DeepSearchPlugin {
  readonly name: typeof DEEP_SEARCH_TOOL_NAME
  readonly tool: ToolDefinition
  register(registry: ToolRegistry): () => void
}

export function createDeepSearchPlugin(
  options: DeepSearchToolOptions = {},
): DeepSearchPlugin {
  const tool = createDeepSearchTool(options)
  return {
    name: DEEP_SEARCH_TOOL_NAME,
    tool,
    register(registry) {
      return registry.register(tool)
    },
  }
}

export {
  createDeepSearchTool,
  DEFAULT_DEEP_SEARCH_LIMIT,
  DEFAULT_MAX_TOTAL_CHARS,
  DEFAULT_PER_RESULT_CHARS,
  DEEP_SEARCH_DESCRIPTION,
  DEEP_SEARCH_TOOL_NAME,
  MAX_DEEP_SEARCH_LIMIT,
  MAX_MAX_TOTAL_CHARS,
  MAX_PER_RESULT_CHARS,
} from './tool'
export type {
  DeepSearchInput,
  DeepSearchOutput,
  DeepSearchResult,
  DeepSearchToolOptions,
} from './tool'
