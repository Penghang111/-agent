/**
 * Firecrawl-backed `webfetch` tool: return main-content Markdown plus a
 * bounded image URL list. Firecrawl fetches and renders the page server-side,
 * so the agent does not connect to arbitrary target hosts through the Runner
 * proxy and JS-rendered pages still yield readable content.
 */

import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { errorMessage, throwIfAborted } from '../../utils'
import { createFirecrawlClient } from './client'
import type { FirecrawlClient, FirecrawlClientOptions } from './client'
import { DEFAULT_WEBFETCH_MAX_CHARS, DEFAULT_WEBFETCH_MAX_CHARS_LIMIT } from '../webfetch'
import {
  extractMarkdownLinks,
  extractTextHeadings,
  stripLeadingMarkdownChrome,
  DEFAULT_WEBFETCH_HEADING_LIMIT,
  DEFAULT_WEBFETCH_LINK_LIMIT,
} from '../webfetch/discovery'
import type { WebfetchHeading, WebfetchLink } from '../webfetch/discovery'

export const FIRECRAWL_WEBFETCH_TOOL_NAME = 'webfetch'
export const DEFAULT_FIRECRAWL_MAX_CHARS = DEFAULT_WEBFETCH_MAX_CHARS
export const DEFAULT_FIRECRAWL_MAX_CHARS_LIMIT = DEFAULT_WEBFETCH_MAX_CHARS_LIMIT
export const DEFAULT_FIRECRAWL_IMAGE_LIMIT = 16

export const FIRECRAWL_WEBFETCH_DESCRIPTION =
  'Open one public web page and return its full main-content Markdown text ' +
  'plus a bounded list of page image URLs. The page is fetched and rendered ' +
  'server-side (Firecrawl), which handles redirects and JavaScript-rendered ' +
  'pages without the agent connecting to arbitrary target hosts. Use this to ' +
  'read the actual page instead of relying only on search snippets. `url` must ' +
  'be an absolute http(s) URL; `maxChars` caps returned Markdown (default ' +
  '6000, host-configured hard limit). The result is ' +
  '{ url, title?, text, truncated, images: [{ url, alt? }] }. It does not ' +
  'keep cookies, bypass logins/anti-bot measures, or read local files.'

export interface FirecrawlWebfetchInput {
  readonly url: string
  readonly maxChars?: number
}

export interface FirecrawlWebfetchOutput {
  readonly url: string
  readonly title?: string
  readonly text: string
  readonly truncated: boolean
  readonly images: readonly { readonly url: string; readonly alt?: string }[]
  readonly links?: readonly WebfetchLink[]
  readonly headings?: readonly WebfetchHeading[]
  readonly totalChars?: number
}

export interface FirecrawlWebfetchToolOptions extends FirecrawlClientOptions {
  readonly client?: FirecrawlClient
  readonly maxChars?: number
  readonly maxCharsLimit?: number
  readonly imageLimit?: number
}

export function createFirecrawlWebfetchTool(
  options: FirecrawlWebfetchToolOptions = {},
): ToolDefinition {
  const client = options.client ?? createFirecrawlClient(options)
  const limit = positiveInteger(
    options.maxCharsLimit ?? DEFAULT_FIRECRAWL_MAX_CHARS_LIMIT,
    'maxCharsLimit',
  )
  const defaultMaxChars = Math.min(
    limit,
    positiveInteger(options.maxChars ?? DEFAULT_FIRECRAWL_MAX_CHARS, 'maxChars'),
  )
  const imageLimit = positiveInteger(
    options.imageLimit ?? DEFAULT_FIRECRAWL_IMAGE_LIMIT,
    'imageLimit',
  )

  return defineTool<FirecrawlWebfetchInput, FirecrawlWebfetchOutput>({
    name: FIRECRAWL_WEBFETCH_TOOL_NAME,
    description: FIRECRAWL_WEBFETCH_DESCRIPTION,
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
          description: `Maximum Markdown characters to return (default ${defaultMaxChars}, max ${limit}).`,
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const url = requireHttpUrl(input.url)
      const requested =
        typeof input.maxChars === 'number' && Number.isFinite(input.maxChars)
          ? Math.trunc(input.maxChars)
          : defaultMaxChars
      const maxChars = Math.min(limit, Math.max(1, requested))
      throwIfAborted(ctx.signal)
      let page
      try {
        page = await client.scrape(url, ctx.signal)
      } catch (error) {
        throwIfAborted(ctx.signal)
        throw new Error(`webfetch failed: ${errorMessage(error)}`)
      }
      throwIfAborted(ctx.signal)
      if (page.statusCode !== undefined && page.statusCode >= 400) {
        throw new Error(`webfetch failed: target returned HTTP ${page.statusCode}`)
      }
      const enriched = await enrichPage(client, url, page, ctx.signal)
      const text = normalizeMarkdown(enriched.markdown)
      const clipped = truncateText(text, maxChars)
      const images = enriched.images
        .filter((imageUrl) => !isDecorativeImageUrl(imageUrl))
        .slice(0, imageLimit)
        .map((imageUrl) => ({ url: imageUrl }))
      const links = extractMarkdownLinks(
        enriched.markdown,
        enriched.url,
        DEFAULT_WEBFETCH_LINK_LIMIT,
      )
      const headings = extractTextHeadings(text, DEFAULT_WEBFETCH_HEADING_LIMIT)
      return {
        url: enriched.url,
        ...(enriched.title === undefined ? {} : { title: enriched.title }),
        text: clipped,
        truncated: clipped.length < text.length,
        images,
        links,
        headings,
        totalChars: text.length,
      }
    },
  })
}

export function isDecorativeImageUrl(value: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return true
  }
  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname.toLowerCase()
  if (host.endsWith('.t.sinajs.cn') || host === 'face.t.sinajs.cn') return true
  if (/^tvax?\d*\.sinaimg\.cn$/.test(host) && path.includes('/crop.')) return true
  if (host === 'n.sinaimg.cn' && path.includes('/default/')) return true
  if (host === 'h5.sinaimg.cn' && /(vip|badge|logo|icon)/.test(path)) return true
  if (host.endsWith('.douyinstatic.com') && path.includes('/media/')) return true
  if (
    /(^|[\/._-])(avatar|avatars|emoji|emojis|icon|icons|favicon|sprite|sprites|placeholder|loading|default|logo|logos|badge|qrcode|vote|button|btn)([\/._-]|$)/.test(
      path,
    )
  ) {
    return true
  }
  return false
}

function requireHttpUrl(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length === 0) {
    throw new Error('webfetch requires a non-empty "url" string')
  }
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    throw new Error(`webfetch requires an absolute URL, got "${text}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `webfetch only supports http(s) URLs, got "${parsed.protocol}"`,
    )
  }
  return parsed.href
}

function normalizeMarkdown(value: string): string {
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    // Images are returned separately in `images`; inline embeds are noise that
    // can otherwise fill the entire maxChars budget on image-heavy pages.
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<Base64-Image-Removed>/gi, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return stripLeadingMarkdownChrome(cleaned)
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  // For normal-sized budgets keep both the opening and the ending of long
  // pages: key sections (e.g. "Popular videos" or conclusion tables) often sit
  // at the end. Small budgets (e.g. unit tests) keep pure head truncation.
  if (maxChars < 1000) return text.slice(0, maxChars).trimEnd()
  const tailLength = Math.min(1500, Math.floor(maxChars * 0.3))
  const marker = '\n\n[...中间内容已省略...]\n\n'
  const headLength = Math.max(0, maxChars - tailLength - marker.length)
  if (headLength === 0) return text.slice(0, maxChars).trimEnd()
  return (
    text.slice(0, headLength).trimEnd() +
    marker +
    text.slice(text.length - tailLength).trimStart()
  )
}

function pageHasPopularVideos(page: { markdown: string }): boolean {
  return /(?:^|\n)#{1,3}\s*\[?Popular videos/i.test(page.markdown)
}

function extractPopularVideos(markdown: string): string | undefined {
  const match = /(?:^|\n)(#{1,3}\s*\[?Popular videos[^\n]*\n[\s\S]*?)(?=\n#{1,2}\s|$)/i.exec(
    markdown,
  )
  return match?.[1]?.trim()
}

function youtubeChannelBase(url: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== 'youtube.com' && host !== 'www.youtube.com' && host !== 'm.youtube.com') {
    return undefined
  }
  const segments = parsed.pathname.split('/').filter((part) => part.length > 0)
  if (segments.length === 0) return undefined
  const first = segments[0] ?? ''
  if (first.startsWith('@')) {
    return `${parsed.origin}/${first}`
  }
  if (['channel', 'c', 'user'].includes(first) && segments.length >= 2) {
    return `${parsed.origin}/${first}/${segments[1]}`
  }
  return undefined
}

async function enrichPage(
  client: FirecrawlClient,
  requestedUrl: string,
  page: { url: string; title?: string; markdown: string; images: readonly string[] },
  signal: AbortSignal,
): Promise<{ url: string; title?: string; markdown: string; images: readonly string[] }> {
  let chosen = page
  const base = youtubeChannelBase(requestedUrl)
  if (base !== undefined && !pageHasPopularVideos(page)) {
    const candidates = [
      base,
      `${base}/videos?view=0&sort=p&flow=grid`,
    ]
    for (const candidate of candidates) {
      try {
        const alt = await client.scrape(candidate, signal)
        if (pageHasPopularVideos(alt)) {
          chosen = alt
          break
        }
      } catch {
        // Keep the original page if an optional enrichment scrape fails.
      }
    }
  }
  const popular = extractPopularVideos(chosen.markdown)
  if (popular === undefined) return chosen
  return {
    ...chosen,
    markdown: `${popular}\n\n${chosen.markdown}`,
  }
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`firecrawl webfetch option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
