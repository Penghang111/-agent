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
import {
  extractHtmlHeadings,
  extractHtmlLinks,
  DEFAULT_WEBFETCH_HEADING_LIMIT,
  DEFAULT_WEBFETCH_LINK_LIMIT,
} from './discovery'
import type { WebfetchHeading, WebfetchLink } from './discovery'

export const WEBFETCH_TOOL_NAME = 'webfetch'
export const DEFAULT_WEBFETCH_MAX_CHARS = 6000
export const DEFAULT_WEBFETCH_MAX_CHARS_LIMIT = 20000
export const DEFAULT_WEBFETCH_USER_AGENT =
  'agent-harness-crawler/1.0 (educational; single page)'
export const DEFAULT_WEBFETCH_IMAGE_LIMIT = 12

export const WEBFETCH_DESCRIPTION =
  'Open one public web page and return its readable text. Use this after ' +
  'websearch when a result URL needs to be opened and read: websearch finds ' +
  'URLs, webfetch extracts the article body. `url` must be an absolute http(s) ' +
  'URL. `maxChars` caps the returned text (default 6000, hard limit configured ' +
  'by the host) so large pages do not flood the model context. The tool removes ' +
  'script/style/nav/footer/header/aside/form content plus class/id-named ' +
  'navigation/header/footer/sidebar blocks, compresses whitespace, ' +
  'keeps paragraph breaks, and extracts the HTML `<title>` when present. ' +
  'It also returns an `images` list of absolute http(s) image URLs found on ' +
  'the page, a ranked `links` list (pagination, update logs, detail pages and ' +
  'same-site links first), and `headings` with offsets. Long pages support ' +
  'progressive reading: pass `offset` (default 0) with `maxChars` and use the ' +
  'returned `totalChars`/`nextOffset` to continue. It does not execute ' +
  'JavaScript, keep cookies, bypass logins/anti-bot measures, or read local ' +
  'files; do not use it for non-text/binary resources.'

export interface WebfetchInput {
  readonly url: string
  readonly maxChars?: number
  readonly offset?: number
}

export interface WebfetchImage {
  /** Absolute http(s) URL of an image referenced by the page. */
  readonly url: string
  /** Original alt text, when the page provides one. */
  readonly alt?: string
}

export interface WebfetchOutput {
  readonly url: string
  readonly title?: string
  readonly text: string
  readonly truncated: boolean
  /** Image URLs referenced by the page (bounded), for follow-up visual analysis. */
  readonly images: readonly WebfetchImage[]
  /** Ranked links found on the page (pagination/logs/details first). */
  readonly links?: readonly WebfetchLink[]
  /** Headings with character offsets into the extracted plain text. */
  readonly headings?: readonly WebfetchHeading[]
  /** Total characters in the extracted plain text. */
  readonly totalChars?: number
  /** Character offset of this returned text chunk. */
  readonly offset?: number
  /** Offset to pass next to continue reading, when more text exists. */
  readonly nextOffset?: number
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
  /** Maximum number of page image URLs returned; defaults to 12. */
  readonly imageLimit?: number
  /** Maximum ranked links returned; defaults to 24. */
  readonly linkLimit?: number
  /** Maximum headings returned; defaults to 20. */
  readonly headingLimit?: number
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
  const imageLimit = positiveInteger(
    options.imageLimit ?? DEFAULT_WEBFETCH_IMAGE_LIMIT,
    'imageLimit',
  )
  const linkLimit = positiveInteger(
    options.linkLimit ?? DEFAULT_WEBFETCH_LINK_LIMIT,
    'linkLimit',
  )
  const headingLimit = positiveInteger(
    options.headingLimit ?? DEFAULT_WEBFETCH_HEADING_LIMIT,
    'headingLimit',
  )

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
        offset: {
          type: 'integer',
          minimum: 0,
          description:
            'Character offset to start reading from for long pages (default 0). Use nextOffset from a previous call to continue.',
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
      const offset =
        typeof input.offset === 'number' && Number.isFinite(input.offset)
          ? Math.max(0, Math.trunc(input.offset))
          : 0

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

      const effectiveUrl = page.finalUrl.length > 0 ? page.finalUrl : url
      const extracted = contentType.includes('text/plain')
        ? { text: normalizeText(page.body) }
        : extractReadableText(page.body)
      const fullText = extracted.text
      const start = Math.min(offset, fullText.length)
      const clipped = fullText.slice(start, start + maxChars).trimEnd()
      const end = start + clipped.length
      const nextOffset = end < fullText.length ? end : undefined
      const images = contentType.includes('text/plain')
        ? []
        : extractPageImages(page.body, effectiveUrl, imageLimit)
      const links = contentType.includes('text/plain')
        ? []
        : extractHtmlLinks(page.body, effectiveUrl, linkLimit)
      const headings = contentType.includes('text/plain')
        ? []
        : extractHtmlHeadings(page.body, fullText, headingLimit)

      return {
        url: effectiveUrl,
        ...(extracted.title === undefined ? {} : { title: extracted.title }),
        text: clipped,
        truncated: page.truncated || nextOffset !== undefined,
        images,
        links,
        headings,
        totalChars: fullText.length,
        offset: start,
        ...(nextOffset === undefined ? {} : { nextOffset }),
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

  let body = stripBoilerplateElements(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(
        /<(script|style|noscript|template|svg|canvas|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
        ' ',
      )
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, ' '),
  )
    .replace(
      /<(nav|footer|header|aside|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      ' ',
    )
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

/**
 * Extract bounded absolute http(s) image URLs from `<img>` tags.
 *
 * Handles lazy-loading attributes (data-src/data-original), srcset fallback,
 * relative URLs, and HTML entities. Non-http(s) and duplicate URLs are skipped.
 */
export function extractPageImages(
  html: string,
  baseUrl: string,
  limit = DEFAULT_WEBFETCH_IMAGE_LIMIT,
): WebfetchImage[] {
  const images: WebfetchImage[] = []
  const seen = new Set<string>()
  const tagPattern = /<img\b[^>]*>/gi
  for (const match of html.matchAll(tagPattern)) {
    if (images.length >= limit) break
    const tag = match[0]
    const raw =
      attributeValue(tag, 'data-src') ??
      attributeValue(tag, 'data-original') ??
      attributeValue(tag, 'src') ??
      firstSrcsetUrl(attributeValue(tag, 'srcset'))
    if (raw === undefined) continue
    const decoded = decodeHtmlEntities(raw).trim()
    if (decoded.length === 0) continue
    let absolute: string
    try {
      const resolved = new URL(decoded, baseUrl)
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue
      absolute = resolved.href
    } catch {
      continue
    }
    if (seen.has(absolute)) continue
    seen.add(absolute)
    const alt = attributeValue(tag, 'alt')
    const cleanAlt =
      alt === undefined
        ? undefined
        : normalizeText(decodeHtmlEntities(alt)).slice(0, 160)
    images.push({
      url: absolute,
      ...(cleanAlt === undefined || cleanAlt.length === 0 ? {} : { alt: cleanAlt }),
    })
  }
  return images
}

function attributeValue(tag: string, name: string): string | undefined {
  const pattern = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`,
    'i',
  )
  const match = pattern.exec(tag)
  if (match === null) return undefined
  return match[1] ?? match[2] ?? match[3]
}

function firstSrcsetUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const first = value.split(',')[0]?.trim()
  if (first === undefined || first.length === 0) return undefined
  return first.split(/\s+/)[0]
}

const BOILERPLATE_BLOCK_TAGS = new Set([
  'div',
  'ul',
  'ol',
  'nav',
  'header',
  'footer',
  'aside',
  'section',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'form',
  'menu',
])

const BOILERPLATE_CLASS_TOKENS = new Set([
  'nav',
  'navbar',
  'navigation',
  'menu',
  'submenu',
  'menubar',
  'sidebar',
  'side-nav',
  'sidenav',
  'breadcrumb',
  'breadcrumbs',
  'crumb',
  'crumbs',
  'header',
  'footer',
  'masthead',
  'topbar',
  'banner',
])

/**
 * Drop block elements whose class/id names a navigation, header, footer or
 * sidebar region. Pages that build menus from plain `<div>`/`<ul>` elements
 * would otherwise fill the text budget before reaching the article body.
 *
 * Uses a small tag-depth scan (no DOM dependency); nested same-name tags are
 * tracked so the whole boilerplate subtree is removed.
 */
function stripBoilerplateElements(html: string): string {
  const tagPattern = /<(\/?)([a-zA-Z][\w:-]*)([^>]*)>/g
  let output = ''
  let cursor = 0
  let skipping: { readonly tag: string; depth: number } | null = null

  for (const match of html.matchAll(tagPattern)) {
    const index = match.index ?? 0
    const slash = match[1] ?? ''
    const rawTag = match[2] ?? ''
    const attrs = match[3] ?? ''
    const tag = rawTag.toLowerCase()
    const isClose = slash === '/'
    const selfClosing = /\/\s*$/.test(attrs)

    if (skipping !== null) {
      if (tag === skipping.tag) {
        if (isClose) {
          skipping.depth -= 1
          if (skipping.depth <= 0) {
            skipping = null
            cursor = index + match[0].length
          }
        } else if (!selfClosing) {
          skipping.depth += 1
        }
      }
      continue
    }

    if (
      !isClose &&
      !selfClosing &&
      BOILERPLATE_BLOCK_TAGS.has(tag) &&
      isBoilerplateAttrs(attrs)
    ) {
      output += html.slice(cursor, index)
      skipping = { tag, depth: 1 }
      cursor = index + match[0].length
    }
  }

  if (skipping !== null) return output
  return output + html.slice(cursor)
}

function isBoilerplateAttrs(attrs: string): boolean {
  const names: string[] = []
  const classMatch = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/i.exec(
    attrs,
  )
  if (classMatch !== null) {
    names.push(classMatch[1] ?? classMatch[2] ?? classMatch[3] ?? '')
  }
  const idMatch = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/i.exec(attrs)
  if (idMatch !== null) {
    names.push(idMatch[1] ?? idMatch[2] ?? idMatch[3] ?? '')
  }
  if (names.length === 0) return false
  const tokens = names
    .join(' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0)
  if (
    tokens.includes('article') ||
    tokens.includes('post') ||
    tokens.includes('entry')
  ) {
    return false
  }
  return tokens.some((token) => BOILERPLATE_CLASS_TOKENS.has(token))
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
