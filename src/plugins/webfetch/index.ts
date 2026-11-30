/**
 * Webfetch plugin entry.
 *
 * Plain module export (no Cordis). The tool reuses the crawler fetch_page
 * network layer, so there is only one HTTP implementation in the project.
 */

import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import { createWebfetchTool, WEBFETCH_TOOL_NAME } from './tool'
import type { WebfetchToolOptions } from './tool'

export interface WebfetchPluginOptions extends WebfetchToolOptions {}

export interface WebfetchPlugin {
  readonly name: typeof WEBFETCH_TOOL_NAME
  readonly tool: ToolDefinition
  register(registry: ToolRegistry): () => void
}

export function createWebfetchPlugin(
  options: WebfetchPluginOptions = {},
): WebfetchPlugin {
  const tool = createWebfetchTool(options)
  return {
    name: WEBFETCH_TOOL_NAME,
    tool,
    register(registry) {
      return registry.register(tool)
    },
  }
}

export {
  createWebfetchTool,
  extractReadableText,
  normalizeText,
  DEFAULT_WEBFETCH_MAX_CHARS,
  DEFAULT_WEBFETCH_MAX_CHARS_LIMIT,
  DEFAULT_WEBFETCH_USER_AGENT,
  WEBFETCH_DESCRIPTION,
  WEBFETCH_TOOL_NAME,
} from './tool'
export type {
  ExtractedPage,
  WebfetchInput,
  WebfetchOutput,
  WebfetchToolOptions,
} from './tool'
