/**
 * `compose_report` tool definition.
 *
 * The model supplies structured facts (cover + sections); the tool validates
 * the shape and delegates formatting to the pure renderer. Cancellation is
 * honoured before and after rendering.
 */

import { throwIfAborted } from '../../utils'
import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { composeReport } from './render'
import type {
  ComposeReportInput,
  ComposeReportOutput,
  ReportBlock,
  ReportCover,
  ReportSection,
} from './types'

export const COMPOSE_REPORT_TOOL_NAME = 'compose_report'

export const COMPOSE_REPORT_DESCRIPTION =
  'Compose a structured midterm lab report from a cover and ordered sections of typed content blocks (paragraph/bullet/command/code/image), producing deterministic Markdown and disclosure statistics.'

export const COMPOSE_REPORT_PARAMETERS: Readonly<Record<string, unknown>> = Object.freeze({
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Report heading; defaults to 中期实验报告.' },
    cover: {
      type: 'object',
      description: 'Cover fields for the report.',
      properties: {
        course: { type: 'string' },
        project: { type: 'string' },
        location: { type: 'string' },
        hours: { type: 'string' },
        type: { type: 'string' },
        instructor: { type: 'string' },
        major: { type: 'string' },
        class: { type: 'string' },
        studentId: { type: 'string' },
        name: { type: 'string' },
        date: { type: 'string' },
      },
      required: [
        'course', 'project', 'location', 'hours', 'type',
        'instructor', 'major', 'class', 'studentId', 'name', 'date',
      ],
      additionalProperties: false,
    },
    sections: {
      type: 'array',
      description: 'Ordered report sections, each with a title and typed blocks.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          blocks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['paragraph', 'bullet', 'command', 'code', 'image'] },
                text: { type: 'string' },
                lines: { type: 'array', items: { type: 'string' } },
                lang: { type: 'string' },
                caption: { type: 'string' },
                placeholder: { type: 'string' },
              },
              required: ['kind'],
              additionalProperties: false,
            },
          },
        },
        required: ['title', 'blocks'],
        additionalProperties: false,
      },
    },
  },
  required: ['cover', 'sections'],
  additionalProperties: false,
})

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(obj: Record<string, unknown>, key: string, where: string): string {
  const v = obj[key]
  if (typeof v !== 'string') {
    throw new Error(`${where}.${key} must be a string`)
  }
  return v
}

function requireStringArray(
  obj: Record<string, unknown>,
  key: string,
  where: string,
): readonly string[] {
  const v = obj[key]
  if (!Array.isArray(v) || v.some((item) => typeof item !== 'string')) {
    throw new Error(`${where}.${key} must be an array of strings`)
  }
  return v as readonly string[]
}

function parseCover(raw: unknown): ReportCover {
  if (!isObject(raw)) throw new Error('cover must be an object')
  const keys = [
    'course', 'project', 'location', 'hours', 'type',
    'instructor', 'major', 'class', 'studentId', 'name', 'date',
  ] as const
  const out: Record<string, string> = {}
  for (const key of keys) out[key] = requireString(raw, key, 'cover')
  return out as unknown as ReportCover
}

function parseBlock(raw: unknown, where: string): ReportBlock {
  if (!isObject(raw)) throw new Error(`${where} must be an object`)
  const kind = raw['kind']
  switch (kind) {
    case 'paragraph':
      return { kind, text: requireString(raw, 'text', where) }
    case 'bullet':
      return { kind, text: requireString(raw, 'text', where) }
    case 'command':
      return { kind, lines: requireStringArray(raw, 'lines', where) }
    case 'code': {
      const lang = raw['lang']
      return {
        kind,
        lines: requireStringArray(raw, 'lines', where),
        ...(typeof lang === 'string' ? { lang } : {}),
      }
    }
    case 'image':
      return {
        kind,
        caption: requireString(raw, 'caption', where),
        placeholder: requireString(raw, 'placeholder', where),
      }
    default:
      throw new Error(`${where}.kind must be one of paragraph/bullet/command/code/image`)
  }
}

function parseSection(raw: unknown, index: number): ReportSection {
  const where = `sections[${index}]`
  if (!isObject(raw)) throw new Error(`${where} must be an object`)
  const title = requireString(raw, 'title', where)
  const rawBlocks = raw['blocks']
  if (!Array.isArray(rawBlocks)) throw new Error(`${where}.blocks must be an array`)
  const blocks = rawBlocks.map((b, bi) => parseBlock(b, `${where}.blocks[${bi}]`))
  return { title, blocks }
}

function parseInput(raw: unknown): ComposeReportInput {
  if (!isObject(raw)) throw new Error('compose_report input must be an object')
  const cover = parseCover(raw['cover'])
  const rawSections = raw['sections']
  if (!Array.isArray(rawSections)) throw new Error('sections must be an array')
  const sections = rawSections.map(parseSection)
  const title = raw['title']
  return {
    cover,
    sections,
    ...(typeof title === 'string' ? { title } : {}),
  }
}

export function createComposeReportTool(): ToolDefinition {
  return defineTool<unknown, ComposeReportOutput>({
    name: COMPOSE_REPORT_TOOL_NAME,
    description: COMPOSE_REPORT_DESCRIPTION,
    parameters: COMPOSE_REPORT_PARAMETERS,
    async execute(input, context) {
      throwIfAborted(context.signal)
      const parsed = parseInput(input)
      const output = composeReport(parsed)
      throwIfAborted(context.signal)
      return output
    },
  })
}
