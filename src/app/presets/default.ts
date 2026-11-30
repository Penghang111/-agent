/**
 * Default preset: the existing websearch + crawler capability set.
 *
 * The factories are the same plugins the runtime used before this refactor;
 * only the mounting location moved from runtime.ts to preset configuration.
 */

import { createCrawlerPlugin } from '../../plugins/crawler'
import {
  createDuckDuckGoBackend,
  createHackerNewsBackend,
  createSo360Backend,
  createTavilyBackend,
  createWebsearchPlugin,
} from '../../plugins/websearch'
import { createDeepSearchPlugin } from '../../plugins/deepsearch'
import { createWebfetchPlugin } from '../../plugins/webfetch'
import type { Preset } from './types'

export const defaultPreset: Preset = {
  id: 'default',
  description: 'Websearch (HN + DuckDuckGo), webfetch and crawler tools.',
  tools: [
    () =>
      createWebsearchPlugin({
        backends: [
          createTavilyBackend(),
          createSo360Backend(),
          createHackerNewsBackend(),
          createDuckDuckGoBackend(),
        ],
      }),
    () => createCrawlerPlugin(),
    () => createWebfetchPlugin(),
    () => createDeepSearchPlugin(),
  ],
}
