/**
 * Harness Bench preset: a deliberately small tool surface for one task.
 *
 * Runner starts each task in an isolated temporary working directory. Bench
 * tasks are time- and token-bounded, so this preset exposes only:
 *   - websearch (Tavily primary; Firecrawl `/v2/search` fallback)
 *   - deep_search (Tavily hits opened through the same page reader)
 *   - firecrawl (explicit Firecrawl tool: search with full Markdown results,
 *     or scrape a URL with images/links/headings + progressive offset)
 *   - webfetch (Firecrawl primary page reader → Tavily /extract fallback;
 *     no local direct target fetch, avoiding Runner target-TLS aborts; cached
 *     per URL so duplicate opens do not burn the page-call cap)
 *   - analyze_image (host-injected vision read of one image URL)
 *   - write_file (answer files in the task cwd)
 *
 * Firecrawl is primary when its key/quota is available; its 402
 * insufficient_credits/other errors fall through cleanly so a depleted
 * Firecrawl quota never blocks page reading. Raw crawler tools, read_file,
 * DuckDuckGo and Hacker News are absent to keep the context small.
 */

import type { ToolDefinition } from '../../core/tools'
import { errorMessage } from '../../utils'
import { createDeepSearchPlugin } from '../../plugins/deepsearch'
import { createWriteFileTool } from '../../plugins/file'
import {
  createTavilyBackend,
  createWebsearchPlugin,
} from '../../plugins/websearch'
import {
  createFirecrawlSearchBackend,
  createFirecrawlTool,
  createFirecrawlWebfetchTool,
} from '../../plugins/firecrawl'
import { createTavilyPageExtractor } from '../../plugins/webfetch'
import { createImageAnalysisTool } from '../../plugins/vision'
import type { ImageAnalyzer } from '../../plugins/vision'
import type { Preset, ToolPlugin } from './types'

export const BENCH_PRESET_ID = 'bench'

/** Research-tool calls allowed per task; write_file is not counted. */
export const BENCH_TOOL_BUDGET = 24

/** Explicit page opens: formal tasks can follow several pages; precheck stays short. */
export const BENCH_WEBFETCH_MAX_CALLS = 20
export const BENCH_PRECHECK_WEBFETCH_MAX_CALLS = 2

let pageFetchLimit = BENCH_WEBFETCH_MAX_CALLS
let imageAnalyzer: ImageAnalyzer | undefined

/** Per-task webfetch cap (precheck uses 2, formal tasks 4). */
export function setBenchPageFetchLimit(limit: number): void {
  pageFetchLimit =
    Number.isFinite(limit) && limit >= 1
      ? Math.trunc(limit)
      : BENCH_WEBFETCH_MAX_CALLS
}

/**
 * Host-injected vision backend for `analyze_image` (set by Harness Bench;
 * undefined in offline presets/tests, where the tool reports unavailable).
 */
export function setBenchImageAnalyzer(analyzer: ImageAnalyzer | undefined): void {
  imageAnalyzer = analyzer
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
      if (state.used >= max) {
        throw new Error(
          `工具调用预算已用完（最多 ${max} 次），请立即根据已有结果作答，不要再调用工具。`,
        )
      }
      state.used += 1
      try {
        return await tool.execute(input, context)
      } catch (error) {
        // Failed calls (HTTP errors, network failures) should not burn budget.
        state.used -= 1
        throw error
      }
    },
  }
}

/**
 * Report bench tool failures as normal tool output so one unavailable source
 * cannot trigger the core's consecutive-failure turn abort. The model still
 * sees the error text and can retry another source or answer with evidence.
 * Cancellation still propagates as an abort.
 */
function withSoftToolFailures(tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    async execute(input, context) {
      try {
        return await tool.execute(input, context)
      } catch (error) {
        if (context.signal.aborted) throw error
        return {
          error: `工具 ${tool.name} 调用失败：${errorMessage(error)}`,
        }
      }
    },
  }
}

function isUnhelpfulPage(output: unknown): boolean {
  if (typeof output !== 'object' || output === null) return true
  const text = (output as { readonly text?: unknown }).text
  const title = (output as { readonly title?: unknown }).title
  const body = typeof text === 'string' ? text.trim() : ''
  if (body.length < 80) return true
  const heading = typeof title === 'string' ? title : ''
  if (
    /Sina Visitor System|安全验证|访问异常|Before you continue to YouTube|Just a moment|Attention Required/i.test(
      heading,
    )
  ) {
    return true
  }
  return false
}

export const BENCH_WEBSEARCH_LIMIT = 3
export const BENCH_BACKEND_TIMEOUT_MS = 16_000
export const BENCH_TAVILY_MAX_CONTENT_CHARS = 1_200
export const BENCH_FIRECRAWL_SEARCH_MAX_CONTENT_CHARS = 1_500
export const BENCH_DEEP_SEARCH_LIMIT = 2
export const BENCH_DEEP_SEARCH_PER_RESULT_CHARS = 2_500
export const BENCH_DEEP_SEARCH_MAX_TOTAL_CHARS = 5_000
export const BENCH_WEBFETCH_MAX_CHARS = 4_000
export const BENCH_WEBFETCH_MAX_CHARS_LIMIT = 6_000
export const BENCH_WEBFETCH_INTERNAL_MAX_CHARS = 20_000
export const BENCH_FIRECRAWL_TIMEOUT_MS = 18_000

/**
 * Hosts observed to break the Runner's HTTPS inspection proxy (expired certs
 * or HTTPS timeouts). Skipping them in code avoids aborting the whole task;
 * other public hosts remain fetchable.
 */
export const BENCH_WEBFETCH_BLOCKED_HOSTS: readonly string[] = [
  'so.com',
  'qcaptcha.so.com',
  'people.com.cn',
  'zqrb.cn',
  'yeeyi.com',
  'cn.investing.com',
]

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
    'Harness Bench: bounded websearch/deep_search, webfetch with image URLs, analyze_image and cwd-scoped write_file.',
  tools: [
    () => createBenchSearchPlugin(),
    () => createBenchWritePlugin(),
  ],
}

interface PageCacheEntry {
  readonly output: unknown
}

function readInputUrl(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const url = (input as { readonly url?: unknown }).url
  return typeof url === 'string' && url.trim().length > 0 ? url.trim() : undefined
}

function readInputMaxChars(input: unknown): number {
  let requested = BENCH_WEBFETCH_MAX_CHARS
  if (typeof input === 'object' && input !== null) {
    const value = (input as { readonly maxChars?: unknown }).maxChars
    if (typeof value === 'number' && Number.isFinite(value)) {
      requested = Math.max(1, Math.trunc(value))
    }
  }
  return Math.min(BENCH_WEBFETCH_MAX_CHARS_LIMIT, requested)
}

function readInputOffset(input: unknown): number {
  if (typeof input === 'object' && input !== null) {
    const value = (input as { readonly offset?: unknown }).offset
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.max(0, Math.trunc(value))
    }
  }
  return 0
}

function normalizePageUrl(url: string): string {
  try {
    const parsed = new URL(url.trim())
    if (parsed.protocol === 'http:') parsed.protocol = 'https:'
    return parsed.href
  } catch {
    return url
  }
}

function pageCacheKey(url: string): string {
  try {
    const parsed = new URL(normalizePageUrl(url))
    parsed.hash = ''
    return parsed.href
  } catch {
    return url
  }
}

/**
 * Share bounded websearch + webfetch instances with deep_search and
 * analyze_image so all tools use exactly the same network limits and budget.
 */
function createBenchSearchPlugin(): ToolPlugin {
  const budget = { used: 0 }
  let pageFetchCalls = 0
  const pageCache = new Map<string, PageCacheEntry>()
  const sliceCachedOutput = (
    output: unknown,
    maxChars: number,
    offset: number,
  ): unknown => {
    if (typeof output !== 'object' || output === null) return output
    const text = (output as { readonly text?: unknown }).text
    if (typeof text !== 'string') return output
    const start = Math.min(offset, text.length)
    const clipped = text.slice(start, start + maxChars)
    const end = start + clipped.length
    const nextOffset = end < text.length ? end : undefined
    const totalChars = text.length
    const base = output as Record<string, unknown>
    return {
      ...base,
      text: clipped,
      truncated: base['truncated'] === true || nextOffset !== undefined,
      totalChars,
      offset: start,
      ...(nextOffset === undefined ? {} : { nextOffset }),
    }
  }
  const cacheLookup = (input: unknown): unknown | undefined => {
    const url = readInputUrl(input)
    if (url === undefined) return undefined
    const hit = pageCache.get(pageCacheKey(url))
    if (hit === undefined) return undefined
    return sliceCachedOutput(
      hit.output,
      readInputMaxChars(input),
      readInputOffset(input),
    )
  }
  const cacheStore = (input: unknown, output: unknown): void => {
    const url = readInputUrl(input)
    if (url === undefined) return
    const entry: PageCacheEntry = { output }
    pageCache.set(pageCacheKey(url), entry)
    if (typeof output === 'object' && output !== null) {
      const finalUrl = (output as { readonly url?: unknown }).url
      if (typeof finalUrl === 'string' && finalUrl.length > 0) {
        pageCache.set(pageCacheKey(finalUrl), entry)
      }
    }
  }
  const rawFirecrawl = createFirecrawlWebfetchTool({
    maxChars: BENCH_WEBFETCH_MAX_CHARS,
    maxCharsLimit: BENCH_WEBFETCH_INTERNAL_MAX_CHARS,
    timeoutMs: BENCH_FIRECRAWL_TIMEOUT_MS,
    imageLimit: 16,
  })
  const tavilyExtract = createTavilyPageExtractor({
    timeoutMs: 15_000,
    imageLimit: 16,
  })
  let firecrawlCreditsExhausted = false
  const cachedWebfetch: ToolDefinition = {
    ...rawFirecrawl,
    async execute(input, context) {
      const hit = cacheLookup(input)
      if (hit !== undefined) return hit
      // Always fetch up to the hard cap once; later requests for the same page
      // with a smaller maxChars are served from the cached full output.
      const rawUrl = readInputUrl(input)
      const normalizedUrl =
        rawUrl === undefined ? undefined : normalizePageUrl(rawUrl)
      const requestInput =
        typeof input === 'object' && input !== null
          ? {
              ...input,
              ...(normalizedUrl === undefined ? {} : { url: normalizedUrl }),
              // Keep the full internal page (up to 20k) so offset/nextOffset
              // progressive reads work beyond the 6k per-response limit.
              maxChars: BENCH_WEBFETCH_INTERNAL_MAX_CHARS,
            }
          : input
      const fullInput = requestInput
      const url = normalizedUrl
      if (url !== undefined && isBlockedBenchHost(url)) {
        throw new Error(
          'webfetch 已跳过：该域名在当前 Runner 网络环境下无法通过 HTTPS 校验，请改用搜索摘要或其他来源',
        )
      }

      let output: unknown
      let firecrawlError: unknown
      if (url !== undefined && !firecrawlCreditsExhausted) {
        try {
          const fcOutput = await rawFirecrawl.execute(fullInput, context)
          if (!isUnhelpfulPage(fcOutput)) output = fcOutput
          else firecrawlError = new Error('empty/unhelpful firecrawl page')
        } catch (error) {
          if (context.signal.aborted) throw error
          if (/insufficient_credits|HTTP 402/i.test(errorMessage(error))) {
            firecrawlCreditsExhausted = true
          }
          firecrawlError = error
        }
      }

      let tavilyError: unknown
      if (output === undefined && url !== undefined) {
        try {
          const extracted = await tavilyExtract(
            url,
            BENCH_WEBFETCH_INTERNAL_MAX_CHARS,
            context.signal,
          )
          if (!isUnhelpfulPage(extracted)) output = extracted
          else tavilyError = new Error('empty extract')
        } catch (error) {
          if (context.signal.aborted) throw error
          tavilyError = error
        }
      }

      if (output === undefined) {
        if (url !== undefined) {
          throw new Error(
            `firecrawl: ${errorMessage(firecrawlError ?? new Error('skipped'))}; ` +
              `tavily extract: ${errorMessage(tavilyError ?? new Error('unhelpful extract'))}`,
          )
        }
        throw new Error('webfetch requires an absolute http(s) url')
      }
      cacheStore(input, output)
      return sliceCachedOutput(
        output,
        readInputMaxChars(input),
        readInputOffset(input),
      )
    },
  }
  const budgetedWebfetch = withToolBudget(
    cachedWebfetch,
    budget,
    BENCH_TOOL_BUDGET,
  )
  const webfetchParameters = {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'Absolute http(s) URL to open; usually from websearch.',
      },
      maxChars: {
        type: 'integer',
        minimum: 1,
        maximum: BENCH_WEBFETCH_MAX_CHARS_LIMIT,
        default: BENCH_WEBFETCH_MAX_CHARS,
        description: `Maximum characters in this text chunk (default ${BENCH_WEBFETCH_MAX_CHARS}, max ${BENCH_WEBFETCH_MAX_CHARS_LIMIT}).`,
      },
      offset: {
        type: 'integer',
        minimum: 0,
        description:
          'Character offset for progressive reading of long pages; default 0. Use nextOffset from the previous result to continue.',
      },
    },
    required: ['url'],
    additionalProperties: false,
  }
  const webfetch: ToolDefinition = {
    ...rawFirecrawl,
    parameters: webfetchParameters,
    async execute(input, context) {
      if (isBlockedWebfetchTarget(input)) {
        throw new Error(
          'webfetch 已跳过：该域名在当前 Runner 网络环境下无法通过 HTTPS 校验，请改用搜索摘要或其他来源',
        )
      }
      const hit = cacheLookup(input)
      if (hit !== undefined) return hit
      if (pageFetchCalls >= pageFetchLimit) {
        throw new Error(
          `webfetch 本题最多执行 ${pageFetchLimit} 次，请根据已有内容作答`,
        )
      }
      pageFetchCalls += 1
      try {
        return await budgetedWebfetch.execute(input, context)
      } catch (error) {
        // A failed fetch (bad HTTP status/network) should not consume a page slot.
        pageFetchCalls -= 1
        throw error
      }
    },
  }
  const websearch = createWebsearchPlugin({
    backends: [
      createTavilyBackend({
        maxContentChars: BENCH_TAVILY_MAX_CONTENT_CHARS,
        includeAnswer: false,
      }),
      createFirecrawlSearchBackend({
        maxContentChars: BENCH_FIRECRAWL_SEARCH_MAX_CONTENT_CHARS,
      }),
    ],
    defaultLimit: BENCH_WEBSEARCH_LIMIT,
    maxLimit: BENCH_WEBSEARCH_LIMIT,
    backendTimeoutMs: BENCH_BACKEND_TIMEOUT_MS,
  }).tool
  const analyzeImage = withToolBudget(
    createImageAnalysisTool({
      analyze: async (input, signal) => {
        if (imageAnalyzer === undefined) {
          throw new Error('图片分析能力当前不可用')
        }
        return imageAnalyzer(input, signal)
      },
    }),
    budget,
    BENCH_TOOL_BUDGET,
  )
  const rawFirecrawlTool = createFirecrawlTool({
    timeoutMs: BENCH_FIRECRAWL_TIMEOUT_MS,
  })
  const firecrawlTool: ToolDefinition = {
    ...rawFirecrawlTool,
    async execute(input, context) {
      const record =
        typeof input === 'object' && input !== null
          ? (input as { readonly action?: unknown; readonly url?: unknown })
          : {}
      if (
        record.action === 'scrape' &&
        typeof record.url === 'string' &&
        isBlockedBenchHost(record.url)
      ) {
        throw new Error(
          'firecrawl 已跳过：该域名在当前 Runner 网络环境下无法通过 HTTPS 校验，请改用搜索摘要或其他来源',
        )
      }
      if (firecrawlCreditsExhausted) {
        throw new Error('Firecrawl 额度当前不可用，请改用 websearch/webfetch')
      }
      try {
        return await rawFirecrawlTool.execute(input, context)
      } catch (error) {
        if (context.signal.aborted) throw error
        if (/insufficient_credits|HTTP 402/i.test(errorMessage(error))) {
          firecrawlCreditsExhausted = true
        }
        throw error
      }
    },
  }
  const deepSearch = createDeepSearchPlugin({
    websearch,
    webfetch: cachedWebfetch,
    defaultLimit: BENCH_DEEP_SEARCH_LIMIT,
    defaultPerResultChars: BENCH_DEEP_SEARCH_PER_RESULT_CHARS,
    defaultMaxTotalChars: BENCH_DEEP_SEARCH_MAX_TOTAL_CHARS,
    maxLimit: BENCH_DEEP_SEARCH_LIMIT,
    maxPerResultChars: BENCH_DEEP_SEARCH_PER_RESULT_CHARS,
    maxMaxTotalChars: BENCH_DEEP_SEARCH_MAX_TOTAL_CHARS,
    allowPageFetch: true,
    fetchSearchResults: true,
  }).tool

  const budgeted = [
    withSoftToolFailures(
      withToolBudget(websearch, budget, BENCH_TOOL_BUDGET),
    ),
    withSoftToolFailures(
      withToolBudget(firecrawlTool, budget, BENCH_TOOL_BUDGET),
    ),
    withSoftToolFailures(
      withToolBudget(deepSearch, budget, BENCH_TOOL_BUDGET),
    ),
    withSoftToolFailures(webfetch),
    withSoftToolFailures(analyzeImage),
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

export function isBlockedBenchHost(url: string): boolean {
  let host: string
  try {
    host = new URL(url.trim()).hostname.toLowerCase()
  } catch {
    return false
  }
  return BENCH_WEBFETCH_BLOCKED_HOSTS.some(
    (blocked) => host === blocked || host.endsWith(`.${blocked}`),
  )
}

function isBlockedWebfetchTarget(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false
  const url = (input as { readonly url?: unknown }).url
  return typeof url === 'string' && isBlockedBenchHost(url)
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
