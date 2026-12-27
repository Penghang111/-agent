/**
 * Default (interactive TUI) preset: web-search + web-fetch.
 *
 * The TUI assignment checks for the exact tool names `web-search` and
 * `web-fetch` and multi-round tool calls. The bench preset keeps its own
 * `websearch`/`webfetch` names for the Runner protocol, so this preset wraps
 * the same implementations under the required hyphenated names and exposes
 * only these two tools (no `fetch_page` distraction).
 */

import {
  createDuckDuckGoBackend,
  createHackerNewsBackend,
  createSo360Backend,
  createTavilyBackend,
  createWebsearchPlugin,
} from '../../plugins/websearch'
import { createWebfetchPlugin } from '../../plugins/webfetch'
import type { ToolDefinition } from '../../core/tools'
import type { Preset, ToolPlugin } from './types'

function singleToolPlugin(tool: ToolDefinition): ToolPlugin {
  return {
    register(registry) {
      return registry.register(tool)
    },
  }
}

export const defaultPreset: Preset = {
  id: 'default',
  description: 'Interactive TUI: web-search and web-fetch tools.',
  tools: [
    () => {
      const search = createWebsearchPlugin({
        backends: [
          createTavilyBackend(),
          createSo360Backend(),
          createHackerNewsBackend(),
          createDuckDuckGoBackend(),
        ],
      }).tool
      return singleToolPlugin({
        ...search,
        name: 'web-search',
        description: search.description.replace(/\bwebsearch\b/g, 'web-search'),
      })
    },
    () => {
      const fetch = createWebfetchPlugin().tool
      return singleToolPlugin({
        ...fetch,
        name: 'web-fetch',
        description: fetch.description.replace(/\bwebfetch\b/g, 'web-fetch'),
      })
    },
  ],
}
