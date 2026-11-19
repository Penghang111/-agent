/**
 * `parse_html` tool — simple, regex-based extraction from an HTML string.
 *
 * Deliberately not a DOM parser: no descendant combinators, pseudo-classes or
 * nested same-tag recovery. Selectors are always supplied by the caller, so
 * site-specific field lists never live in this file.
 */

import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { errorMessage, isRecord } from '../../utils'

export const PARSE_HTML_TOOL_NAME = 'parse_html'

export const PARSE_HTML_DESCRIPTION =
  'Extract values from an HTML string using caller-supplied selectors. It is a ' +
  'small regex-based extractor, NOT a DOM engine: it supports only simple ' +
  'selectors — `tag`, `.class`, `#id`, `tag.class#id`, `[attr]`, ' +
  '`[attr=value]`, any combination of those, and an `@attribute` suffix to ' +
  'return an attribute instead of text (for example `a.link@href`). It does ' +
  'NOT support descendant/child combinators (`div p`, `a > b`), pseudo-classes, ' +
  'wildcards, or full DOM tree queries, and nested same-name tags resolve to ' +
  'the first closing tag. `selectors` maps output field names to a selector ' +
  'string or an object { selector, attribute?, pattern?, flags?, group?, ' +
  'all? }; `pattern` is a regex applied to the extracted value (first capture ' +
  'group by default, set `group: 0` for the whole match), and `all: true` ' +
  'returns every match as an array. Returns { fields } where each value is a ' +
  'string, an array of strings, or null when nothing matched.'

const MAX_MATCHES_PER_SELECTOR = 1_000

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

export interface ParseHtmlSelectorObject {
  /** Simple selector: tag / .class / #id / [attr=value], combinable. */
  readonly selector: string
  /** Return this attribute's value instead of the element text. */
  readonly attribute?: string
  /** Regex applied to the extracted value. */
  readonly pattern?: string
  /** Regex flags; `g` and `y` are ignored because each value is matched once. */
  readonly flags?: string
  /** Capture group used from `pattern` (default 1, falling back to the match). */
  readonly group?: number
  /** Return every matching element's value as an array. */
  readonly all?: boolean
}

export type ParseHtmlSelector = string | ParseHtmlSelectorObject

export interface ParseHtmlInput {
  readonly html: string
  readonly selectors: Readonly<Record<string, ParseHtmlSelector>>
}

export type ParseHtmlFieldValue = string | readonly string[] | null

export interface ParseHtmlOutput {
  readonly fields: Readonly<Record<string, ParseHtmlFieldValue>>
}

/** Create the `parse_html` tool. */
export function createParseHtmlTool(): ToolDefinition {
  return defineTool<ParseHtmlInput, ParseHtmlOutput>({
    name: PARSE_HTML_TOOL_NAME,
    description: PARSE_HTML_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        html: {
          type: 'string',
          description: 'HTML source text to extract from.',
        },
        selectors: {
          type: 'object',
          additionalProperties: {
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  selector: { type: 'string' },
                  attribute: { type: 'string' },
                  pattern: { type: 'string' },
                  flags: { type: 'string' },
                  group: { type: 'integer', minimum: 0 },
                  all: { type: 'boolean' },
                },
                required: ['selector'],
                additionalProperties: false,
              },
            ],
          },
          description:
            'Map of output field name to a simple selector or rule object.',
        },
      },
      required: ['html', 'selectors'],
      additionalProperties: false,
    },
    async execute(input) {
      const html = typeof input.html === 'string' ? input.html : ''
      if (html.length === 0) {
        throw new Error('parse_html requires a non-empty "html" string')
      }
      if (!isRecord(input.selectors)) {
        throw new Error('parse_html requires a "selectors" object')
      }

      const entries = Object.entries(input.selectors)
      if (entries.length === 0) {
        throw new Error('parse_html requires at least one selector')
      }

      const fields: Record<string, ParseHtmlFieldValue> = {}
      for (const [field, rule] of entries) {
        if (field.trim().length === 0) {
          throw new Error('parse_html field names must not be empty')
        }
        const normalized = normalizeRule(field, rule)
        const values: string[] = []

        for (const element of findElements(html, normalized.query)) {
          if (values.length >= MAX_MATCHES_PER_SELECTOR) break
          const value = extractValue(element, normalized, html)
          if (value !== null) values.push(value)
          if (!normalized.all) break
        }

        fields[field] = normalized.all ? values : (values[0] ?? null)
      }

      return { fields }
    },
  })
}

interface SelectorQuery {
  readonly tag?: string
  readonly id?: string
  readonly classes: readonly string[]
  readonly attributes: readonly {
    readonly name: string
    readonly value?: string
  }[]
}

interface NormalizedRule {
  readonly query: SelectorQuery
  readonly attribute?: string
  readonly pattern?: RegExp
  readonly group: number
  readonly all: boolean
}

interface ElementMatch {
  readonly tag: string
  readonly attributes: Readonly<Record<string, string>>
  /** Index just after the opening tag. */
  readonly contentStart: number
  /** Index of the closing tag (or end of input if unclosed). */
  readonly contentEnd: number
  readonly selfClosing: boolean
}

const TAG_PATTERN =
  /<([A-Za-z][A-Za-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g
const ATTRIBUTE_PATTERN =
  /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

function normalizeRule(
  field: string,
  rule: unknown,
): NormalizedRule {
  if (typeof rule === 'string') {
    const { selector, attribute } = splitAttributeSuffix(rule)
    return {
      query: parseSelector(field, selector),
      ...(attribute === undefined ? {} : { attribute }),
      group: 1,
      all: false,
    }
  }

  if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
    throw new Error(
      `parse_html selector for "${field}" must be a string or an object`,
    )
  }

  const candidate = rule as Record<string, unknown>
  const selector = requireString(candidate['selector'], `${field}.selector`)
  const attribute =
    candidate['attribute'] === undefined
      ? undefined
      : requireString(candidate['attribute'], `${field}.attribute`).toLowerCase()
  if (attribute !== undefined && attribute.length === 0) {
    throw new Error(`parse_html "${field}.attribute" must not be empty`)
  }

  const all = candidate['all'] === undefined ? false : candidate['all']
  if (typeof all !== 'boolean') {
    throw new Error(`parse_html "${field}.all" must be a boolean`)
  }

  let group = 1
  if (candidate['group'] !== undefined) {
    const rawGroup = candidate['group']
    if (
      typeof rawGroup !== 'number' ||
      !Number.isInteger(rawGroup) ||
      rawGroup < 0
    ) {
      throw new Error(`parse_html "${field}.group" must be a non-negative integer`)
    }
    group = rawGroup
  }

  let pattern: RegExp | undefined
  if (candidate['pattern'] !== undefined) {
    const source = requireString(candidate['pattern'], `${field}.pattern`)
    if (source.length === 0) {
      throw new Error(`parse_html "${field}.pattern" must not be empty`)
    }
    const rawFlags = candidate['flags']
    if (rawFlags !== undefined && typeof rawFlags !== 'string') {
      throw new Error(`parse_html "${field}.flags" must be a string`)
    }
    const flags = (rawFlags ?? '').replace(/[gy]/g, '')

    try {
      pattern = new RegExp(source, flags)
    } catch (error) {
      throw new Error(
        `parse_html invalid pattern for "${field}": ${errorMessage(error)}`,
      )
    }
  }

  return {
    query: parseSelector(field, selector),
    ...(attribute === undefined ? {} : { attribute }),
    ...(pattern === undefined ? {} : { pattern }),
    group,
    all,
  }
}

/**
 * Split the `selector@attribute` shorthand. The `@` must come after the last
 * `]` so values inside `[attr="a@b"]` are not mistaken for an attribute suffix.
 */
function splitAttributeSuffix(
  rule: string,
): { readonly selector: string; readonly attribute?: string } {
  const at = rule.lastIndexOf('@')
  const lastBracket = rule.lastIndexOf(']')
  if (at <= 0 || at < lastBracket) {
    return { selector: rule }
  }

  const selector = rule.slice(0, at).trim()
  const attribute = rule.slice(at + 1).trim()
  if (selector.length === 0 || !/^[A-Za-z_:][-A-Za-z0-9_:.]*$/.test(attribute)) {
    throw new Error(`parse_html invalid selector "${rule}"`)
  }
  return { selector, attribute: attribute.toLowerCase() }
}

function parseSelector(field: string, selector: string): SelectorQuery {
  const text = selector.trim()
  if (text.length === 0) {
    throw new Error(`parse_html selector for "${field}" must not be empty`)
  }
  if (/[\s>+~,:*()]/.test(text)) {
    throw new Error(
      `parse_html does not support selector "${text}" for "${field}": ` +
        'only simple tag/.class/#id/[attr=value] selectors are supported',
    )
  }

  const tagMatch = /^[A-Za-z][A-Za-z0-9-]*/.exec(text)
  const tag = tagMatch === null ? undefined : tagMatch[0].toLowerCase()
  let rest = tagMatch === null ? text : text.slice(tagMatch[0].length)

  let id: string | undefined
  const classes: string[] = []
  const attributes: { name: string; value?: string }[] = []

  while (rest.length > 0) {
    const token =
      /^(?:#([A-Za-z0-9_-]+)|\.([A-Za-z0-9_-]+)|\[([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\])/.exec(
        rest,
      )
    if (token === null) {
      throw new Error(
        `parse_html does not support selector "${text}" for "${field}": ` +
          'unexpected token after simple selector',
      )
    }

    if (token[1] !== undefined) {
      if (id !== undefined) {
        throw new Error(`parse_html selector "${text}" has more than one #id`)
      }
      id = token[1]
    } else if (token[2] !== undefined) {
      classes.push(token[2])
    } else if (token[3] !== undefined) {
      const name = token[3].toLowerCase()
      const rawValue = token[4] ?? token[5] ?? token[6]
      attributes.push(
        rawValue === undefined
          ? { name }
          : { name, value: decodeHtmlEntities(rawValue) },
      )
    }

    rest = rest.slice(token[0].length)
  }

  return {
    ...(tag === undefined ? {} : { tag }),
    ...(id === undefined ? {} : { id }),
    classes,
    attributes,
  }
}

function findElements(html: string, query: SelectorQuery): ElementMatch[] {
  const matches: ElementMatch[] = []
  TAG_PATTERN.lastIndex = 0

  for (;;) {
    const match = TAG_PATTERN.exec(html)
    if (match === null) break
    const rawTag = match[1]
    const rawAttributes = match[2]
    if (rawTag === undefined || rawAttributes === undefined) continue

    const tag = rawTag.toLowerCase()
    const attributes = parseAttributes(rawAttributes)
    if (!matchesQuery(tag, attributes, query)) continue

    const contentStart = TAG_PATTERN.lastIndex
    const selfClosing = /\/\s*$/.test(rawAttributes)
    let contentEnd = contentStart
    if (!selfClosing && !VOID_TAGS.has(tag)) {
      const closePattern = new RegExp(`</${escapeRegExp(tag)}\\s*>`, 'i')
      const closeOffset = html.slice(contentStart).search(closePattern)
      contentEnd =
        closeOffset === -1 ? html.length : contentStart + closeOffset
    }

    matches.push({
      tag,
      attributes,
      contentStart,
      contentEnd,
      selfClosing,
    })
    if (matches.length >= MAX_MATCHES_PER_SELECTOR) break
  }

  return matches
}

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  ATTRIBUTE_PATTERN.lastIndex = 0

  for (;;) {
    const match = ATTRIBUTE_PATTERN.exec(raw)
    if (match === null) break
    const rawName = match[1]
    if (rawName === undefined) continue
    const name = rawName.toLowerCase()
    if (name.length === 0 || name === '/') continue
    const value = match[2] ?? match[3] ?? match[4] ?? ''
    attributes[name] = decodeHtmlEntities(value)
  }

  return attributes
}

function matchesQuery(
  tag: string,
  attributes: Readonly<Record<string, string>>,
  query: SelectorQuery,
): boolean {
  if (query.tag !== undefined && query.tag !== tag) return false
  if (query.id !== undefined && attributes['id'] !== query.id) return false

  if (query.classes.length > 0) {
    const classValue = attributes['class']
    if (classValue === undefined) return false
    const classNames = new Set(classValue.split(/\s+/).filter(Boolean))
    for (const className of query.classes) {
      if (!classNames.has(className)) return false
    }
  }

  for (const expected of query.attributes) {
    if (!(expected.name in attributes)) return false
    if (
      expected.value !== undefined &&
      attributes[expected.name] !== expected.value
    ) {
      return false
    }
  }

  return true
}

function extractValue(
  element: ElementMatch,
  rule: NormalizedRule,
  html: string,
): string | null {
  let value: string

  if (rule.attribute !== undefined) {
    const attributeValue = element.attributes[rule.attribute]
    if (attributeValue === undefined) return null
    value = attributeValue.trim()
  } else if (element.selfClosing || VOID_TAGS.has(element.tag)) {
    value = ''
  } else {
    const inner = html.slice(element.contentStart, element.contentEnd)
    value = collapseText(decodeHtmlEntities(stripTags(inner)))
  }

  if (rule.pattern !== undefined) {
    const match = rule.pattern.exec(value)
    if (match === null) return null
    value = match[rule.group] ?? match[0] ?? ''
  }

  return value
}

function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, ' ')
}

function collapseText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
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

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string') {
    throw new Error(`parse_html "${name}" must be a string`)
  }
  return value.trim()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
