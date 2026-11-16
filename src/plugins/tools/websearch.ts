/**
 * Web search tool plugin.
 *
 * The tool returns `{ provider, results: [{ title, url, snippet }] }` and keeps
 * network I/O out of `core/tools/`. The default provider uses Hacker News'
 * public Algolia API: no key, public data, and a small result cap. Keyed
 * providers (Tavily, Serper, ...) plug in by implementing `WebsearchProvider`
 * and passing them through `createWebsearchTool({ providers })`.
 *
 * Parse failures are thrown as ordinary tool errors; `agent-loop/tool-loop`
 * records them as `tool/result` errors so the model can recover.
 */

import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { throwIfAborted } from '../../utils'

const TOOL_NAME = 'websearch'
const DEFAULT_LIMIT = 5
const MAX_LIMIT = 10

const WEBSEARCH_DESCRIPTION =
  'Search public web sources when the answer depends on current or external information ' +
  'not present in the conversation, such as news, releases, documentation, community ' +
  'discussions, or fact-checking. Returns up to `limit` results as ' +
  '[{ title, url, snippet }] plus the provider name. The default provider is a keyless ' +
  'Hacker News search; broader web search needs a configured provider. Do not use this ' +
  'for local file access or code execution.'

export interface WebsearchInput {
  readonly query: string
  readonly limit?: number
  readonly provider?: string
}

export interface WebsearchResultItem {
  readonly title: string
  readonly url: string
  readonly snippet: string
}

export interface WebsearchOutput {
  /** Provider that produced the results; makes tool results attributable. */
  readonly provider: string
  readonly results: readonly WebsearchResultItem[]
}

/** Extension point for keyed search providers (Tavily / Serper / ...). */
export interface WebsearchProvider {
  readonly name: string
  search(
    query: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<readonly WebsearchResultItem[]>
}

export interface WebsearchToolOptions {
  readonly providers?: readonly WebsearchProvider[]
  readonly defaultProvider?: string
}

export interface HackerNewsSearchProviderOptions {
  readonly baseUrl?: string
  /** Minimum delay between requests; keeps the public API polite. */
  readonly minIntervalMs?: number
  readonly fetchImpl?: typeof fetch
}

const HACKER_NEWS_BASE_URL = 'https://hn.algolia.com/api/v1/search'
const HACKER_NEWS_PROVIDER = 'hackernews'

/**
 * Keyless public search provider backed by Hacker News' Algolia API.
 * `AbortSignal` is forwarded to `fetch`, so `cancel()` stops the request.
 */
export function createHackerNewsSearchProvider(
  options: HackerNewsSearchProviderOptions = {},
): WebsearchProvider {
  const baseUrl = options.baseUrl ?? HACKER_NEWS_BASE_URL
  const minIntervalMs = options.minIntervalMs ?? 1000
  const fetchImpl = options.fetchImpl ?? fetch
  let lastRequestAt = 0

  async function waitForRateLimit(signal: AbortSignal): Promise<void> {
    const waitMs = minIntervalMs - (Date.now() - lastRequestAt)
    if (waitMs > 0) await sleep(waitMs, signal)
    lastRequestAt = Date.now()
  }

  return {
    name: HACKER_NEWS_PROVIDER,
    async search(query, limit, signal) {
      throwIfAborted(signal)
      await waitForRateLimit(signal)
      throwIfAborted(signal)

      const url = new URL(baseUrl)
      url.searchParams.set('query', query)
      url.searchParams.set('tags', 'story')
      url.searchParams.set('hitsPerPage', String(limit))

      const response = await fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'agent-harness-websearch/1.0 (educational; low-rate)',
        },
        signal,
      })

      if (!response.ok) {
        throw new Error(`Hacker News search failed: HTTP ${response.status}`)
      }

      const payload = await response.text()
      throwIfAborted(signal)
      return parseHackerNewsSearchResponse(payload)
    },
  }
}

/**
 * Pure parser for a recorded Hacker News Algolia response.
 *
 * Exported for offline fixture tests. Throws a readable error for malformed
 * JSON or an unexpected shape; individual malformed hits are skipped.
 */
export function parseHackerNewsSearchResponse(payload: string): WebsearchResultItem[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new Error('Hacker News search returned malformed JSON')
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.hits)) {
    throw new Error('Hacker News search returned an unexpected response shape')
  }

  const results: WebsearchResultItem[] = []
  for (const hit of parsed.hits) {
    if (!isRecord(hit)) continue

    const title = textOf(hit.title)
    const objectId = textOf(hit.objectID)
    const url =
      textOf(hit.url) ||
      (objectId.length > 0
        ? `https://news.ycombinator.com/item?id=${encodeURIComponent(objectId)}`
        : '')
    const snippet = buildSnippet(hit)

    if (title.length === 0 || url.length === 0 || snippet.length === 0) continue
    results.push({ title, url, snippet })
  }

  return results
}

/**
 * Create the `websearch` tool.
 *
 * Custom providers and a custom default can be injected without touching
 * `core/tools/` or `agent-loop/`.
 */
export function createWebsearchTool(options: WebsearchToolOptions = {}): ToolDefinition {
  const providerList =
    options.providers === undefined || options.providers.length === 0
      ? [createHackerNewsSearchProvider()]
      : options.providers

  const providers = new Map<string, WebsearchProvider>()
  for (const provider of providerList) {
    if (providers.has(provider.name)) {
      throw new Error(`Duplicate websearch provider "${provider.name}"`)
    }
    providers.set(provider.name, provider)
  }

  const defaultProvider = options.defaultProvider ?? providerList[0]?.name
  if (defaultProvider === undefined || !providers.has(defaultProvider)) {
    throw new Error('websearch requires a valid default provider')
  }

  return defineTool<WebsearchInput, WebsearchOutput>({
    name: TOOL_NAME,
    description: WEBSEARCH_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search keywords or a natural-language query.',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results (1-10). Defaults to 5.',
          minimum: 1,
          maximum: MAX_LIMIT,
          default: DEFAULT_LIMIT,
        },
        provider: {
          type: 'string',
          description:
            'Registered search provider. Defaults to the tool default (hackernews).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const query = typeof input.query === 'string' ? input.query.trim() : ''
      if (query.length === 0) {
        throw new Error('websearch requires a non-empty "query" string')
      }

      const requested =
        typeof input.limit === 'number' && Number.isFinite(input.limit)
          ? Math.trunc(input.limit)
          : DEFAULT_LIMIT
      const limit = Math.min(MAX_LIMIT, Math.max(1, requested))

      const requestedProvider =
        typeof input.provider === 'string' ? input.provider.trim() : ''
      const providerName =
        requestedProvider.length > 0 ? requestedProvider : defaultProvider
      const provider = providers.get(providerName)
      if (provider === undefined) {
        const available = [...providers.keys()].join(', ')
        throw new Error(
          `Unknown websearch provider "${providerName}". Available: ${available}`,
        )
      }

      throwIfAborted(ctx.signal)
      const results = await provider.search(query, limit, ctx.signal)
      throwIfAborted(ctx.signal)

      return {
        provider: provider.name,
        results: results.slice(0, limit),
      }
    },
  })
}

function buildSnippet(hit: Record<string, unknown>): string {
  const storyText = stripHtml(textOf(hit.story_text)).slice(0, 240)
  if (storyText.length > 0) return storyText

  const points = typeof hit.points === 'number' ? hit.points : 0
  const author = textOf(hit.author)
  return [
    'Hacker News',
    `${points} points`,
    ...(author.length === 0 ? [] : [`by ${author}`]),
  ].join(' · ')
}

function stripHtml(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 10)),
    )
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error('The operation was aborted')
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal))
      return
    }

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError(signal))
    }

    signal.addEventListener('abort', onAbort, { once: true })
  })
}
