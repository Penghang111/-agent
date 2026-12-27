/**
 * Crawler plugin entry.
 *
 * Plain module export (no Cordis in this project). It owns four general-purpose
 * offline/online tools — fetch_page, parse_html, save_csv, load_fixture — and
 * registers them into a ToolRegistry. Site addresses, selectors and field lists
 * stay in tool arguments or host options; nothing target-specific is hardcoded.
 */

import { resolve } from 'node:path'
import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import { createFetchPageTool } from './fetch-page'
import { createLoadFixtureTool } from './load-fixture'
import { createParseHtmlTool } from './parse-html'
import { createSaveCsvTool } from './save-csv'

export const CRAWLER_PLUGIN_NAME = 'crawler'

export interface CrawlerPluginOptions {
  /** Base for relative save_csv paths and fixtureDir. Defaults to process.cwd(). */
  readonly cwd?: string
  /** Fixture root; relative values resolve against `cwd`. Defaults to "fixtures". */
  readonly fixtureDir?: string
  /** Defaults to the global fetch; injectable for offline tests. */
  readonly fetchImpl?: typeof fetch
  readonly defaultTimeoutMs?: number
  readonly maxTimeoutMs?: number
  readonly maxResponseBytes?: number
  readonly maxFixtureBytes?: number
}

export interface CrawlerPlugin {
  readonly name: typeof CRAWLER_PLUGIN_NAME
  readonly tools: readonly ToolDefinition[]
  /** Register all four tools; returns a dispose function for all of them. */
  register(registry: ToolRegistry): () => void
}

/** Create the plugin from host configuration. */
export function createCrawlerPlugin(
  options: CrawlerPluginOptions = {},
): CrawlerPlugin {
  const cwd = options.cwd ?? process.cwd()
  const fixtureDir = resolve(cwd, options.fixtureDir ?? 'fixtures')

  const tools: readonly ToolDefinition[] = [
    createFetchPageTool({
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      ...(options.defaultTimeoutMs === undefined
        ? {}
        : { defaultTimeoutMs: options.defaultTimeoutMs }),
      ...(options.maxTimeoutMs === undefined
        ? {}
        : { maxTimeoutMs: options.maxTimeoutMs }),
      ...(options.maxResponseBytes === undefined
        ? {}
        : { maxResponseBytes: options.maxResponseBytes }),
    }),
    createParseHtmlTool(),
    createSaveCsvTool({ cwd }),
    createLoadFixtureTool({
      cwd,
      fixtureDir,
      ...(options.maxFixtureBytes === undefined
        ? {}
        : { maxFixtureBytes: options.maxFixtureBytes }),
    }),
  ]

  return {
    name: CRAWLER_PLUGIN_NAME,
    tools,
    register(registry) {
      const disposers = tools.map((tool) => registry.register(tool))
      return () => {
        for (const dispose of disposers.reverse()) dispose()
      }
    },
  }
}

export {
  createFetchPageTool,
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  FETCH_PAGE_DESCRIPTION,
  FETCH_PAGE_TOOL_NAME,
  MAX_FETCH_TIMEOUT_MS,
} from './fetch-page'
export type {
  FetchPageInput,
  FetchPageOptions,
  FetchPageOutput,
} from './fetch-page'

export {
  createParseHtmlTool,
  PARSE_HTML_DESCRIPTION,
  PARSE_HTML_TOOL_NAME,
} from './parse-html'
export type {
  ParseHtmlFieldValue,
  ParseHtmlInput,
  ParseHtmlOutput,
  ParseHtmlSelector,
  ParseHtmlSelectorObject,
} from './parse-html'

export {
  createSaveCsvTool,
  DEFAULT_CSV_DELIMITER,
  SAVE_CSV_DESCRIPTION,
  SAVE_CSV_TOOL_NAME,
} from './save-csv'
export type {
  SaveCsvInput,
  SaveCsvOptions,
  SaveCsvOutput,
} from './save-csv'

export {
  createLoadFixtureTool,
  DEFAULT_MAX_FIXTURE_BYTES,
  LOAD_FIXTURE_DESCRIPTION,
  LOAD_FIXTURE_TOOL_NAME,
} from './load-fixture'
export type {
  LoadFixtureInput,
  LoadFixtureOptions,
  LoadFixtureOutput,
} from './load-fixture'
