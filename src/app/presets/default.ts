/**
 * Default preset: the existing websearch + crawler capability set.
 *
 * The factories are the same plugins the runtime used before this refactor;
 * only the mounting location moved from runtime.ts to preset configuration.
 */

import { createCrawlerPlugin } from '../../plugins/crawler'
import { createWebsearchPlugin } from '../../plugins/websearch'
import type { Preset } from './types'

export const defaultPreset: Preset = {
  id: 'default',
  description: 'Websearch plus the general-purpose crawler tools.',
  tools: [
    () => createWebsearchPlugin(),
    () => createCrawlerPlugin(),
  ],
}
