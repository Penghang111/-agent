/**
 * The `webfetch` tool: open one URL returned by websearch and extract readable
 * text. Network I/O is delegated to the existing crawler `fetch_page` tool so
 * timeout, response-size cap, headers and `ctx.signal` keep the same behavior.
 */

import { createFetchPageTool } from '../crawler'
import type { FetchPageOutput } from '../crawler'
import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { errorMessage, throwIfAborted } from '../../utils'

export const WEBFETCH_TOOL_NAME = 'webfetch'
export const DEFAULT_WEBFETCH_MAX_CHARS = 6000
export const DEFAULT_WEBFETCH_MAX_CHARS_LIMIT = 20000
export const DEFAULT_WEBFETCH_USER_AGENT =
  'agent-harness-crawler/1.0 (educational; single page)'

export const WEBFETCH_DESCRIPTION =
  'Open one public web page and return its readable text. Use this after ' +
  'websearch when a result URL needs to be opened and read: websearch finds ' +
  'URLs, webfetch extracts the article body. `url` must be an absolute http(s) ' +
  'URL. `maxChars` caps the returned text (default 6000, hard limit configured ' +
  'by the host) so large pages do not flood the model context. The tool removes ' +
  'script/style/nav/footer/header/aside/form content, compresses whitespace, ' +
  'keeps paragraph breaks, and extracts the HTML `<title>` when present. It ' +
  'does not execute JavaScript, keep cookies, bypass logins/anti-bot measures, ' +
  'or read local files; do not use it for non-text/binary resources.'

export interface WebfetchInput {
  readonly url: string
  readonly maxChars?: number
}

export interface WebfetchOutput {
  readonly url: string
  readonly title?: string
  readonly text: string
  readonly truncated: boolean
}

export interface WebfetchToolOptions {
  /** Default output cap; defaults to 6000 characters. */
  readonly maxChars?: number
  /** Hard cap for model-supplied maxChars; defaults to 20000. */
  readonly maxCharsLimit?: number
  /** Default timeout passed to fetch_page (crawler caps it at 120000). */
  readonly timeoutMs?: number
  /** fetch_page response-body byte cap. */
  readonly maxResponseBytes?: number
  /** Request UA; defaults to the crawler UA seam. */
  readonly userAgent?: string
  /** Injectable fetch for offline tests. */
  readonly fetchImpl?: typeof fetch
}

export interface ExtractedPage {
  readonly title?: string
  readonly text: string
}

/** Create the `webfetch` tool. */
export function createWebfetchTool(
  options: WebfetchToolOptions = {},
): ToolDefinition {
  const limit = positiveInteger(
    options.maxCharsLimit ?? DEFAULT_WEBFETCH_MAX_CHARS_LIMIT,
    'maxCharsLimit',
  )
  const defaultMaxChars = Math.min(
    limit,
    positiveInteger(options.maxChars ?? DEFAULT_WEBFETCH_MAX_CHARS, 'maxChars'),
  )
  const userAgent = options.userAgent ?? DEFAULT_WEBFETCH_USER_AGENT

  const fetchPage = createFetchPageTool({
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.timeoutMs === undefined
      ? {}
      : { defaultTimeoutMs: options.timeoutMs }),
    ...(options.maxResponseBytes === undefined
      ? {}
      : { maxResponseBytes: options.maxResponseBytes }),
  })

  return defineTool<WebfetchInput, WebfetchOutput>({
    name: WEBFETCH_TOOL_NAME,
    description: WEBFETCH_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Absolute http(s) URL to open; usually from websearch.',
        },
        maxChars: {
          type: 'integer',
          minimum: 1,
          maximum: limit,
          default: defaultMaxChars,
          description: `Maximum readable characters to return (default ${defaultMaxChars}, max ${limit}).`,
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const url = typeof input.url === 'string' ? input.url.trim() : ''
      if (url.length === 0) {
        throw new Error('webfetch requires a non-empty "url" string')
      }

      const requested =
        typeof input.maxChars === 'number' && Number.isFinite(input.maxChars)
          ? Math.trunc(input.maxChars)
          : defaultMaxChars
      const maxChars = Math.min(limit, Math.max(1, requested))

      throwIfAborted(ctx.signal)
      let page: FetchPageOutput
      try {
        page = (await fetchPage.execute(
          {
            url,
            headers: {
              'User-Agent': userAgent,
              Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
              'Accept-Encoding': 'identity',
              Connection: 'close',
            },
          },
          ctx,
        )) as FetchPageOutput
      } catch (error) {
        throw new Error(`webfetch failed: ${errorMessage(error)}`)
      }
      throwIfAborted(ctx.signal)
      if (!page.ok) {
        throw new Error(`webfetch failed: HTTP ${page.status}`)
      }

      const contentType = (page.contentType ?? '').toLowerCase()
      if (
        contentType.length > 0 &&
        !contentType.includes('text/html') &&
        !contentType.includes('application/xhtml+xml') &&
        !contentType.includes('text/plain')
      ) {
        throw new Error(`webfetch unsupported content type: ${contentType}`)
      }

      const extracted = contentType.includes('text/plain')
        ? { text: normalizeText(page.body) }
        : extractReadableText(page.body)
      const clipped =
        extracted.text.length > maxChars
          ? extracted.text.slice(0, maxChars).trimEnd()
          : extracted.text

      return {
        url: page.finalUrl.length > 0 ? page.finalUrl : url,
        ...(extracted.title === undefined ? {} : { title: extracted.title }),
        text: clipped,
        truncated: page.truncated || clipped.length < extracted.text.length,
      }
    },
  })
}

/**
 * Pure HTML -> readable text extraction.
 *
 * Regex-based on purpose (no cheerio/jsdom). Removes non-content blocks,
 * preserves paragraph breaks and compresses whitespace.
 */
export function extractReadableText(html: string): ExtractedPage {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)
  const titleRaw =
    titleMatch === null
      ? ''
      : normalizeText(decodeHtmlEntities(stripTags(titleMatch[1] ?? '')))
  const title = titleRaw.length === 0 ? undefined : titleRaw

  let body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(script|style|noscript|template|svg|canvas|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      ' ',
    )
    .replace(
      /<(nav|footer|header|aside|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      ' ',
    )
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(
      /<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre|table|ul|ol|dd|dt)\s*>/gi,
      '\n',
    )
    .replace(
      /<(p|div|section|article|li|tr|h[1-6]|blockquote|pre|table|ul|ol|dd|dt)\b[^>]*>/gi,
      '\n',
    )
    .replace(/<[^>]+>/g, ' ')

  return {
    ...(title === undefined ? {} : { title }),
    text: normalizeText(decodeHtmlEntities(body)),
  }
}

/** Collapse whitespace while keeping a single blank line between paragraphs. */
export function normalizeText(value: string): string {
  const lines = value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())

  const output: string[] = []
  let previousBlank = false
  for (const line of lines) {
    if (line.length === 0) {
      if (output.length > 0 && !previousBlank) output.push('')
      previousBlank = true
      continue
    }
    output.push(line)
    previousBlank = false
  }

  return output.join('\n').trim()
}

function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, ' ')
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 10)),
    )
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`webfetch option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
