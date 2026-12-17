/**
 * Harness Bench preset: a deliberately small tool surface for one task.
 *
 * Runner starts each task in an isolated temporary working directory. Bench
 * tasks are time- and token-bounded, so this preset exposes only:
 *   - websearch (Tavily only; 360 is intentionally omitted because the Runner
 *     inspection proxy fails TLS verification for www.so.com and aborts tasks)
 *   - deep_search (search content only; never fetches arbitrary third-party pages)
 *   - webfetch (kept for explicit official-page fetches; the precheck requires it)
 *   - write_file (answer files in the task cwd)
 *
 * The Runner's anticheat aborts an entire task when any target HTTPS fetch
 * fails certificate verification. Bench deep_search therefore returns search
 * snippets/content instead of fetching result pages; explicit webfetch remains
 * available because the Runner's precheck prompt asks for it.
 *
 * Raw crawler tools, read_file, DuckDuckGo and Hacker News are intentionally
 * absent: their descriptions and large outputs increase every step's context
 * without helping the Chinese web-search tasks.
 */

import type { ToolDefinition } from '../../core/tools'
import { createDeepSearchPlugin } from '../../plugins/deepsearch'
import { createWriteFileTool } from '../../plugins/file'
import {
  createTavilyBackend,
  createWebsearchPlugin,
} from '../../plugins/websearch'
import { createWebfetchPlugin } from '../../plugins/webfetch'
import type { Preset, ToolPlugin } from './types'

export const BENCH_PRESET_ID = 'bench'

/** Research-tool calls allowed per task; write_file is not counted. */
export const BENCH_TOOL_BUDGET = 8

let pageFetchAllowed = false

/**
 * Allow explicit webfetch only for tasks that ask for a page-fetch tool.
 * Formal tasks otherwise rely on websearch/deep_search content, avoiding the
 * Runner anticheat aborting a whole task on a third-party TLS failure.
 */
export function setBenchPageFetchAllowed(allowed: boolean): void {
  pageFetchAllowed = allowed
}

/** Count registry-level research calls and refuse calls past the budget. */
function withToolBudget(
  tool: ToolDefinition,
  state: { used: number },
  max: number,
): ToolDefinition {
  return {
    ...tool,
    async execute(input, context) {
      state.used += 1
      if (state.used > max) {
        throw new Error(
          `工具调用预算已用完（最多 ${max} 次），请立即根据已有结果作答，不要再调用工具。`,
        )
      }
      return tool.execute(input, context)
    },
  }
}

export const BENCH_WEBSEARCH_LIMIT = 3
export const BENCH_BACKEND_TIMEOUT_MS = 5_000
export const BENCH_TAVILY_MAX_CONTENT_CHARS = 1_200
export const BENCH_DEEP_SEARCH_LIMIT = 2
export const BENCH_DEEP_SEARCH_PER_RESULT_CHARS = 1_500
export const BENCH_DEEP_SEARCH_MAX_TOTAL_CHARS = 4_000
export const BENCH_WEBFETCH_MAX_CHARS = 3_000
export const BENCH_WEBFETCH_MAX_CHARS_LIMIT = 5_000
export const BENCH_WEBFETCH_TIMEOUT_MS = 6_000
export const BENCH_WEBFETCH_MAX_RESPONSE_BYTES = 200_000

/** Text-ish extensions accepted for benchmark answer files. */
export const BENCH_FILE_EXTENSIONS: readonly string[] = [
  '.txt',
  '.md',
  '.json',
  '.csv',
  '.tsv',
  '.html',
  '.htm',
  '.xml',
  '.yml',
  '.yaml',
  '.ts',
  '.js',
  '.py',
  '.log',
  '.svg',
]

export const benchPreset: Preset = {
  id: BENCH_PRESET_ID,
  description:
    'Harness Bench: bounded websearch/deep_search (search content only), explicit webfetch and cwd-scoped write_file.',
  tools: [
    () => createBenchSearchPlugin(),
    () => createBenchWritePlugin(),
  ],
}

/**
 * Share bounded websearch + webfetch instances with deep_search so all three
 * tools use exactly the same network limits and result sizes.
 */
function createBenchSearchPlugin(): ToolPlugin {
  const budget = { used: 0 }
  let pageFetchCalls = 0
  const rawWebfetch = createWebfetchPlugin({
    maxChars: BENCH_WEBFETCH_MAX_CHARS,
    maxCharsLimit: BENCH_WEBFETCH_MAX_CHARS_LIMIT,
    timeoutMs: BENCH_WEBFETCH_TIMEOUT_MS,
    maxResponseBytes: BENCH_WEBFETCH_MAX_RESPONSE_BYTES,
  }).tool
  const budgetedWebfetch = withToolBudget(
    rawWebfetch,
    budget,
    BENCH_TOOL_BUDGET,
  )
  const webfetch: ToolDefinition = {
    ...rawWebfetch,
    async execute(input, context) {
      if (!pageFetchAllowed) {
        throw new Error(
          'webfetch 已禁用：本题没有明确要求抓取原文，请使用 websearch/deep_search 返回的内容',
        )
      }
      if (pageFetchCalls >= 2) {
        throw new Error('webfetch 本题最多执行 2 次，请根据已有内容作答')
      }
      pageFetchCalls += 1
      return budgetedWebfetch.execute(input, context)
    },
  }
  const websearch = createWebsearchPlugin({
    backends: [
      createTavilyBackend({
        maxContentChars: BENCH_TAVILY_MAX_CONTENT_CHARS,
        includeAnswer: true,
      }),
    ],
    defaultLimit: BENCH_WEBSEARCH_LIMIT,
    maxLimit: BENCH_WEBSEARCH_LIMIT,
    backendTimeoutMs: BENCH_BACKEND_TIMEOUT_MS,
  }).tool
  const deepSearch = createDeepSearchPlugin({
    websearch,
    webfetch: rawWebfetch,
    defaultLimit: BENCH_DEEP_SEARCH_LIMIT,
    defaultPerResultChars: BENCH_DEEP_SEARCH_PER_RESULT_CHARS,
    defaultMaxTotalChars: BENCH_DEEP_SEARCH_MAX_TOTAL_CHARS,
    maxLimit: BENCH_DEEP_SEARCH_LIMIT,
    maxPerResultChars: BENCH_DEEP_SEARCH_PER_RESULT_CHARS,
    maxMaxTotalChars: BENCH_DEEP_SEARCH_MAX_TOTAL_CHARS,
    allowPageFetch: false,
  }).tool

  const budgeted = [
    withToolBudget(websearch, budget, BENCH_TOOL_BUDGET),
    withToolBudget(deepSearch, budget, BENCH_TOOL_BUDGET),
    webfetch,
  ]

  return {
    register(registry) {
      const disposers = budgeted.map((tool) => registry.register(tool))
      return () => {
        for (const dispose of [...disposers].reverse()) dispose()
      }
    },
  }
}

function createBenchWritePlugin(): ToolPlugin {
  const writeFile = createWriteFileTool({
    rootDir: process.cwd(),
    allowedExtensions: BENCH_FILE_EXTENSIONS,
  })
  return {
    register(registry) {
      return registry.register(writeFile)
    },
  }
}
