/**
 * Progressive-disclosure helpers for webfetch results.
 *
 * A fetched page is represented first by a compact overview (headings,
 * ranked links, total length) and only a bounded chunk of body text; callers
 * can request further chunks with `offset`. Pure regex parsing keeps this
 * deterministic and offline-testable.
 */

export interface WebfetchLink {
  readonly url: string
  readonly text?: string
}

export interface WebfetchHeading {
  readonly level: number
  readonly text: string
  /** Character offset in the extracted plain text when known. */
  readonly offset: number
}

export const DEFAULT_WEBFETCH_LINK_LIMIT = 24
export const DEFAULT_WEBFETCH_HEADING_LIMIT = 20

const ASSET_URL = /\.(?:css|js|mjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|mp4|webm|zip|gz)(?:[?#]|$)/i
const HIGH_VALUE_TEXT =
  /(?:更新|日志|详情|更多|全文|原文|查看|下一页|上一页|尾页|首页|next|previous|prev|more|full|log|updates?|details?|page|»|«|^\d+\s*\/?\s*\d*$)/i
const HIGH_VALUE_PATH =
  /(?:\/list\d+|\/page\/|(?:^|[?&])page=|(?:^|[?&])p=\d+|\/updates?(?:\/|\?|$)|\/log(?:\/|\?|$)|\/detail|\/status|\/video|\/answer|\/question|\/people\/|\/user\/|\/article)/i

export function extractHtmlLinks(
  html: string,
  baseUrl: string,
  limit = DEFAULT_WEBFETCH_LINK_LIMIT,
): WebfetchLink[] {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(script|style|noscript|template|svg|canvas|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      ' ',
    )
  const anchors: Array<{ url: string; text: string; index: number }> = []
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let match: RegExpExecArray | null
  while ((match = anchorRe.exec(cleaned)) !== null) {
    const attrs = match[1] ?? ''
    const href = attrValue(attrs, 'href')
    if (href === undefined) continue
    const url = resolveLink(href, baseUrl)
    if (url === undefined) continue
    const text = normalizeText(decodeHtmlEntities(stripTags(match[2] ?? ''))).slice(0, 160)
    anchors.push({ url, text, index: match.index })
  }
  return rankLinks(anchors, baseUrl, limit)
}

export function extractMarkdownLinks(
  markdown: string,
  baseUrl: string,
  limit = DEFAULT_WEBFETCH_LINK_LIMIT,
): WebfetchLink[] {
  const anchors: Array<{ url: string; text: string; index: number }> = []
  const linkRe = /(?<!!)\[([^\]\n]{1,160})\]\((https?:\/\/[^)\s]+)(?:\s+["'][^"']*["'])?\)/gi
  let match: RegExpExecArray | null
  while ((match = linkRe.exec(markdown)) !== null) {
    const url = resolveLink(match[2] ?? '', baseUrl)
    if (url === undefined) continue
    const text = normalizeText(decodeHtmlEntities(match[1] ?? '')).slice(0, 160)
    anchors.push({ url, text, index: match.index })
  }
  return rankLinks(anchors, baseUrl, limit)
}

export function extractHtmlHeadings(
  html: string,
  plainText: string,
  limit = DEFAULT_WEBFETCH_HEADING_LIMIT,
): WebfetchHeading[] {
  const raw: Array<{ level: number; text: string }> = []
  const headingRe = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi
  let match: RegExpExecArray | null
  while ((match = headingRe.exec(html)) !== null) {
    const level = Number.parseInt(match[1] ?? '1', 10)
    const text = normalizeText(decodeHtmlEntities(stripTags(match[2] ?? ''))).slice(0, 160)
    if (text.length > 0) raw.push({ level, text })
  }
  return locateHeadings(raw, plainText, limit)
}

export function extractTextHeadings(
  text: string,
  limit = DEFAULT_WEBFETCH_HEADING_LIMIT,
): WebfetchHeading[] {
  const raw: Array<{ level: number; text: string; offset: number }> = []
  let offset = 0
  for (const line of text.split('\n')) {
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (match !== null) {
      const textValue = match[2]?.trim() ?? ''
      if (textValue.length > 0) {
        raw.push({
          level: match[1]?.length ?? 1,
          text: textValue.slice(0, 160),
          offset,
        })
      }
    }
    offset += line.length + 1
  }
  return raw.slice(0, limit)
}

function locateHeadings(
  raw: ReadonlyArray<{ level: number; text: string }>,
  plainText: string,
  limit: number,
): WebfetchHeading[] {
  const headings: WebfetchHeading[] = []
  let from = 0
  for (const item of raw) {
    if (headings.length >= limit) break
    const found = plainText.indexOf(item.text, from)
    if (found < 0) continue
    headings.push({ level: item.level, text: item.text, offset: found })
    from = found + item.text.length
  }
  return headings
}

function rankLinks(
  anchors: ReadonlyArray<{ url: string; text: string; index: number }>,
  baseUrl: string,
  limit: number,
): WebfetchLink[] {
  let baseOrigin = ''
  let baseKey = ''
  try {
    const parsed = new URL(baseUrl)
    baseOrigin = parsed.origin
    parsed.hash = ''
    baseKey = parsed.href.replace(/\/$/, '')
  } catch {
    // leave empty
  }
  const byUrl = new Map<string, { url: string; text: string; index: number; score: number }>()
  for (const anchor of anchors) {
    const key = anchor.url.replace(/#.*$/, '').replace(/\/$/, '')
    if (key.length === 0 || key === baseKey) continue
    const existing = byUrl.get(anchor.url)
    const score = scoreLink(anchor.url, anchor.text, baseOrigin)
    if (existing === undefined || score > existing.score) {
      byUrl.set(anchor.url, { ...anchor, score })
    }
  }
  return [...byUrl.values()]
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((item) => ({
      url: item.url,
      ...(item.text.length === 0 ? {} : { text: item.text }),
    }))
}

function scoreLink(url: string, text: string, baseOrigin: string): number {
  let score = 0
  try {
    const parsed = new URL(url)
    if (baseOrigin.length > 0 && parsed.origin === baseOrigin) score += 2
    if (HIGH_VALUE_PATH.test(parsed.pathname + parsed.search)) score += 2
  } catch {
    // unreachable after resolveLink
  }
  if (HIGH_VALUE_TEXT.test(text)) score += 4
  if (text.length >= 2 && text.length <= 60) score += 1
  if (text.length > 100) score -= 2
  return score
}

function resolveLink(rawHref: string, baseUrl: string): string | undefined {
  const href = decodeHtmlEntities(rawHref).trim().replace(/^<|>$/g, '')
  if (
    href.length === 0 ||
    href.startsWith('#') ||
    /^(?:javascript|mailto|tel|data):/i.test(href)
  ) {
    return undefined
  }
  let parsed: URL
  try {
    parsed = new URL(href, baseUrl)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (ASSET_URL.test(parsed.pathname + parsed.search)) return undefined
  parsed.hash = ''
  return parsed.href
}

function attrValue(attrs: string, name: string): string | undefined {
  const re = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`,
    'i',
  )
  const match = re.exec(attrs)
  if (match === null) return undefined
  return match[1] ?? match[2] ?? match[3] ?? ''
}

function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, ' ')
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 10)),
    )
}


/**
 * Remove a leading block of navigation/chrome Markdown (logo images, nav link
 * lists, breadcrumb links) before the page's first Markdown heading.
 *
 * Conservative on purpose: only strips when a heading exists and the prefix
 * looks like chrome (mostly short link/image/list lines, no long prose) and is
 * bounded in size. Pure link-list pages without a heading stay untouched.
 */
export function stripLeadingMarkdownChrome(markdown: string): string {
  if (markdown.length === 0) return markdown
  const lines = markdown.split('\n')
  let headingIndex = -1
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? ''
    if (/^#{1,6}\s+\S/.test(line)) {
      headingIndex = i
      break
    }
  }
  if (headingIndex <= 0) return markdown
  const prefixLines = lines.slice(0, headingIndex)
  const prefix = prefixLines.join('\n').trim()
  if (prefix.length === 0 || prefix.length > 1400) return markdown
  const nonEmpty = prefixLines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (nonEmpty.length < 3) return markdown
  if (nonEmpty.some((line) => line.length > 180)) return markdown
  const chromeLike = nonEmpty.filter(
    (line) =>
      /^!\[[^\]]*\]\([^)]*\)$/.test(line) ||
      /^[-*+]\s*$/.test(line) ||
      /^[-*+]\s*(?:\[[^\]]*\]\([^)]*\)|\[[^\]]*\]\([^)]*\)|!\[[^\]]*\]\([^)]*\))/.test(
        line,
      ) ||
      /^\[[^\]]*\]\([^)]*\)$/.test(line) ||
      /^[^\n]{0,40}$/.test(line),
  ).length
  if (chromeLike / nonEmpty.length < 0.75) return markdown
  const rest = lines.slice(headingIndex).join('\n').trim()
  if (rest.length < 60) return markdown
  return rest
}
